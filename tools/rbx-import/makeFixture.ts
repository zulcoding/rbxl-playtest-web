/**
 * Self-made .rbx fixture builder (tests only), REAL spec layout
 * (create.roblox.com/docs/format/rbx): ZIP STORE + ZIP64-capable,
 * manifest.jsonl (header/package/content) + objects/<digest>.
 * The embedded place is a real small .rbxl (fixture/Place.rbxl,
 * built with Rojo from fixture/default.project.json — see
 * fixture/README.md). NOT a Studio-produced archive.
 */
import { deflateRawSync } from "node:zlib";
import { digestHex, type DigestAlgorithm } from "./rbxImport.ts";
import { crc32 } from "./zip.ts";

export interface FixtureEntry {
  name: string;
  data: Uint8Array;
  /** Write deflate instead of STORE (to prove STORE enforcement). */
  deflate?: boolean;
}

export function buildZip(
  entries: FixtureEntry[],
  options: { zip64?: boolean } = {},
): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const encoder = new TextEncoder();
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const method = entry.deflate ? 8 : 0;
    const compressed = entry.deflate ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
    const crc = crc32(entry.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, options.zip64 ? 45 : 20, true);
    local.setUint16(6, 0x800, true); // UTF-8 names
    local.setUint16(8, method, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, entry.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, compressed);

    // ZIP64: sentinel sizes/offset in central directory + 0x0001 extra.
    let extra = new Uint8Array(0);
    if (options.zip64) {
      extra = new Uint8Array(4 + 24);
      const ev = new DataView(extra.buffer);
      ev.setUint16(0, 0x0001, true);
      ev.setUint16(2, 24, true);
      ev.setBigUint64(4, BigInt(entry.data.length), true);
      ev.setBigUint64(12, BigInt(compressed.length), true);
      ev.setBigUint64(20, BigInt(offset), true);
    }
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, options.zip64 ? 45 : 20, true);
    cd.setUint16(6, options.zip64 ? 45 : 20, true);
    cd.setUint16(8, 0x800, true);
    cd.setUint16(10, method, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, options.zip64 ? 0xffffffff : compressed.length, true);
    cd.setUint32(24, options.zip64 ? 0xffffffff : entry.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint16(30, extra.length, true);
    cd.setUint32(42, options.zip64 ? 0xffffffff : offset, true);
    central.push(new Uint8Array(cd.buffer), name, extra);
    offset += 30 + name.length + compressed.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const tail: Uint8Array[] = [];
  if (options.zip64) {
    const eocd64 = new DataView(new ArrayBuffer(56));
    eocd64.setUint32(0, 0x06064b50, true);
    eocd64.setBigUint64(4, 44n, true);
    eocd64.setUint16(12, 45, true);
    eocd64.setUint16(14, 45, true);
    eocd64.setBigUint64(24, BigInt(entries.length), true);
    eocd64.setBigUint64(32, BigInt(entries.length), true);
    eocd64.setBigUint64(40, BigInt(cdSize), true);
    eocd64.setBigUint64(48, BigInt(offset), true);
    const locator = new DataView(new ArrayBuffer(20));
    locator.setUint32(0, 0x07064b50, true);
    locator.setBigUint64(8, BigInt(offset + cdSize), true);
    locator.setUint32(16, 1, true);
    tail.push(new Uint8Array(eocd64.buffer), new Uint8Array(locator.buffer));
  }
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, options.zip64 ? 0xffff : entries.length, true);
  eocd.setUint16(10, options.zip64 ? 0xffff : entries.length, true);
  eocd.setUint32(12, options.zip64 ? 0xffffffff : cdSize, true);
  eocd.setUint32(16, options.zip64 ? 0xffffffff : offset, true);
  tail.push(new Uint8Array(eocd.buffer));
  const all = [...chunks, ...central, ...tail];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let pos = 0;
  for (const c of all) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export const FIXTURE_SCRIPT_SOURCE = 'print("halo dari script content .rbx")\n';
export const FIXTURE_ASSET_ID = 123456789;

export interface RbxFixtureOverrides {
  digestAlgorithm?: string;
  /** Manifest lines override (objects are still built from place+script). */
  manifestLines?: string[];
  /** Tamper with the stored place object bytes (hash mismatch). */
  tamperPlaceObject?: boolean;
  extraEntries?: FixtureEntry[];
  omitManifest?: boolean;
  deflateManifest?: boolean;
  zip64?: boolean;
}

/**
 * Real-spec .rbx embedding `placeBytes` (a real .rbxl) + one script
 * content object + one asset-only content record.
 */
export function buildRbxFixture(
  placeBytes: Uint8Array,
  overrides: RbxFixtureOverrides = {},
): Uint8Array {
  const encoder = new TextEncoder();
  const algorithmName = overrides.digestAlgorithm ?? "sha256";
  const algorithm: DigestAlgorithm =
    algorithmName.toLowerCase().replace(/[-_\s]/g, "") === "blake3128"
      ? "blake3-128"
      : "sha256";
  const scriptBytes = encoder.encode(FIXTURE_SCRIPT_SOURCE);
  const placeDigest = digestHex(algorithm, placeBytes);
  const scriptDigest = digestHex(algorithm, scriptBytes);
  const lines = overrides.manifestLines ?? [
    JSON.stringify({ kind: "header", version: 1, digestAlgorithm: algorithmName }),
    JSON.stringify({ kind: "package", type: "place", place: "Place.rbxl" }),
    JSON.stringify({ kind: "content", path: "Place.rbxl", objectDigest: placeDigest }),
    JSON.stringify({
      kind: "content",
      path: "scripts/Main.server.luau",
      objectDigest: scriptDigest,
      metadata: { role: "script" },
    }),
    JSON.stringify({
      kind: "content",
      path: "assets/poster.png",
      asset: { id: FIXTURE_ASSET_ID, version: 3, tag: "poster" },
    }),
  ];
  const storedPlace = overrides.tamperPlaceObject
    ? Uint8Array.from(placeBytes, (b, i) => (i === 0 ? b ^ 0xff : b))
    : placeBytes;
  const entries: FixtureEntry[] = [
    ...(overrides.omitManifest
      ? []
      : [{
          name: "manifest.jsonl",
          data: encoder.encode(lines.join("\n") + "\n"),
          ...(overrides.deflateManifest ? { deflate: true } : {}),
        }]),
    { name: `objects/${placeDigest}`, data: storedPlace },
    { name: `objects/${scriptDigest}`, data: scriptBytes },
    ...(overrides.extraEntries ?? []),
  ];
  return buildZip(entries, { zip64: overrides.zip64 ?? false });
}
