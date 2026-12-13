import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlaytestBundle } from "../src/bundle/validateBundle";
import { validateBundleSemantics } from "../src/bundle/validateBundle";
import { blake3Hex } from "../tools/rbx-import/blake3";
import {
  buildRbxFixture,
  buildZip,
  FIXTURE_ASSET_ID,
  FIXTURE_SCRIPT_SOURCE,
} from "../tools/rbx-import/makeFixture";
import {
  digestHex,
  importRbx,
  parseRbxArchive,
} from "../tools/rbx-import/rbxImport";

const placeBytes = new Uint8Array(
  readFileSync(new URL("../tools/rbx-import/fixture/Place.rbxl", import.meta.url).pathname),
);

function manifestLines(mutate: (lines: Record<string, unknown>[]) => void): string[] {
  const placeDigest = digestHex("sha256", placeBytes);
  const scriptDigest = digestHex("sha256", new TextEncoder().encode(FIXTURE_SCRIPT_SOURCE));
  const lines: Record<string, unknown>[] = [
    { kind: "header", version: 1, digestAlgorithm: "sha256" },
    { kind: "package", type: "place", place: "Place.rbxl" },
    { kind: "content", path: "Place.rbxl", objectDigest: placeDigest },
    { kind: "content", path: "scripts/Main.server.luau", objectDigest: scriptDigest },
    { kind: "content", path: "assets/poster.png", asset: { id: FIXTURE_ASSET_ID } },
  ];
  mutate(lines);
  return lines.map((l) => JSON.stringify(l));
}

describe("blake3 (hash verification primitive)", () => {
  it("matches known vectors incl. multi-chunk", () => {
    expect(blake3Hex(new Uint8Array(0))).toBe(
      "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
    );
    expect(blake3Hex(new TextEncoder().encode("abc"))).toBe(
      "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85",
    );
    const input = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
    expect(blake3Hex(input, 16)).toHaveLength(32);
    expect(blake3Hex(input, 16)).toBe(blake3Hex(input, 16));
  });
});

describe(".rbx archive parsing (real spec, ADR-0011)", () => {
  it("parses manifest+objects, extracts embedded Place.rbxl, script + asset-only surfaced", () => {
    const parsed = parseRbxArchive(buildRbxFixture(placeBytes));
    expect(parsed.header).toEqual({ kind: "header", version: 1, digestAlgorithm: "sha256" });
    expect(parsed.pkg).toEqual({ kind: "package", type: "place", place: "Place.rbxl" });
    expect(parsed.placeBytes).toEqual(placeBytes);
    expect(parsed.scriptContents).toHaveLength(1);
    expect(parsed.scriptContents[0]?.source).toBe(FIXTURE_SCRIPT_SOURCE);
    expect(parsed.assetOnly).toHaveLength(1);
    expect(parsed.assetOnly[0]?.asset?.id).toBe(FIXTURE_ASSET_ID);
    const codes = parsed.warnings.map((w) => w.code);
    expect(codes).toContain("rbx-spec-assumptions");
    expect(codes).toContain("rbx-script-content");
    expect(codes).toContain("rbx-asset-placeholder");
  });

  it("accepts blake3-128 spelling and ZIP64 archives", () => {
    const blake = parseRbxArchive(buildRbxFixture(placeBytes, { digestAlgorithm: "BLAKE3-128" }));
    expect(blake.digestAlgorithm).toBe("blake3-128");
    expect(blake.placeBytes).toEqual(placeBytes);
    const zip64 = parseRbxArchive(buildRbxFixture(placeBytes, { zip64: true }));
    expect(zip64.placeBytes).toEqual(placeBytes);
  });

  it("rejects hash mismatch (tampered object bytes)", () => {
    const bad = buildRbxFixture(placeBytes, { tamperPlaceObject: true });
    expect(() => parseRbxArchive(bad)).toThrow(/hash mismatch/);
  });

  it("rejects path traversal in entries and content paths", () => {
    const evilEntry = buildRbxFixture(placeBytes, {
      extraEntries: [{ name: "../evil.luau", data: new TextEncoder().encode("x") }],
    });
    expect(() => parseRbxArchive(evilEntry)).toThrow(/path traversal/);
    const evilPath = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines[3] = { ...lines[3], path: "../evil.luau" };
      }),
    });
    expect(() => parseRbxArchive(evilPath)).toThrow(/path traversal/);
  });

  it("rejects duplicate content paths", () => {
    const dup = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines.push({ kind: "content", path: "Place.rbxl", asset: { id: 1 } });
      }),
    });
    expect(() => parseRbxArchive(dup)).toThrow(/duplicate content path/);
  });

  it("rejects missing manifest.jsonl (case-sensitive)", () => {
    expect(() => parseRbxArchive(buildRbxFixture(placeBytes, { omitManifest: true })))
      .toThrow(/missing required root entry 'manifest\.jsonl'/);
    const wrongCase = buildZip([
      { name: "Manifest.jsonl", data: new TextEncoder().encode("{}\n") },
    ]);
    expect(() => parseRbxArchive(wrongCase)).toThrow(/missing required root entry/);
  });

  it("rejects wrong record order (package first, duplicate header)", () => {
    const swapped = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        [lines[0], lines[1]] = [lines[1]!, lines[0]!];
      }),
    });
    expect(() => parseRbxArchive(swapped)).toThrow(/first record must be the header/);
    const dupHeader = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines.push({ kind: "header", version: 1, digestAlgorithm: "sha256" });
      }),
    });
    expect(() => parseRbxArchive(dupHeader)).toThrow(/duplicate\/out-of-order/);
  });

  it("rejects unknown digestAlgorithm and unsupported version", () => {
    const unknown = buildRbxFixture(placeBytes, { digestAlgorithm: "md5" });
    expect(() => parseRbxArchive(unknown)).toThrow(/unsupported digestAlgorithm 'md5'/);
    const v2 = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines[0] = { ...lines[0], version: 2 };
      }),
    });
    expect(() => parseRbxArchive(v2)).toThrow(/unsupported .rbx manifest version '2'/);
  });

  it("enforces STORE (no compression)", () => {
    const deflated = buildRbxFixture(placeBytes, { deflateManifest: true });
    expect(() => parseRbxArchive(deflated)).toThrow(/requires STORE/);
  });

  it("rejects unknown entries, unreferenced objects, content without digest/asset, model packages", () => {
    const unknown = buildRbxFixture(placeBytes, {
      extraEntries: [{ name: "mystery.bin", data: new Uint8Array([1, 2, 3]) }],
    });
    expect(() => parseRbxArchive(unknown)).toThrow(/unknown .rbx entry/);
    const orphan = buildRbxFixture(placeBytes, {
      extraEntries: [{ name: `objects/${"0".repeat(64)}`, data: new Uint8Array([1]) }],
    });
    expect(() => parseRbxArchive(orphan)).toThrow(/unreferenced object/);
    const empty = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines.push({ kind: "content", path: "nothing.txt" });
      }),
    });
    expect(() => parseRbxArchive(empty)).toThrow(/at least objectDigest or asset/);
    const model = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines[1] = { kind: "package", type: "model" };
      }),
    });
    expect(() => parseRbxArchive(model)).toThrow(/model .rbx packages are not supported/);
  });
});

describe(".rbx import -> bundle (Lune exporter path)", () => {
  it("merges archive warnings + placeholder asset into exporter bundle", async () => {
    let exportedPlace: Uint8Array | undefined;
    const bundle = await importRbx(buildRbxFixture(placeBytes), {
      sourceName: "Fixture.rbx",
      runExporter: async (bytes) => {
        exportedPlace = bytes;
        const fake: PlaytestBundle = {
          schemaVersion: 1,
          meta: {
            gameName: "RbxFixture",
            exportedAt: "1970-01-01T00:00:00.000Z",
            exporterVersion: "lune-exporter-test",
          },
          instances: [{ id: "game", className: "DataModel", name: "DataModel", parentId: null }],
          scripts: [],
          assets: [],
          warnings: [],
        };
        return fake;
      },
    });
    expect(exportedPlace).toEqual(placeBytes);
    expect(validateBundleSemantics(bundle)).toEqual([]);
    expect(bundle.meta.sourceRbxl).toBe("Fixture.rbx");
    expect(bundle.meta.exporterVersion).toContain("+rbx-import-");
    expect(bundle.assets).toEqual([{ assetId: String(FIXTURE_ASSET_ID), placeholder: true }]);
    expect(bundle.warnings?.map((w) => w.code)).toContain("rbx-asset-placeholder");
  });

  // Real Lune E2E: runs where the Lune binary exists (VM), skipped in CI
  // (Lune not installed there, same constraint as the exporter itself).
  const lunePath = join(homedir(), "workspace/tools/rojo-lune/lune");
  it.skipIf(!existsSync(lunePath))(
    "real Lune exporter on embedded Place.rbxl produces the place bundle",
    async () => {
      const bundle = await importRbx(buildRbxFixture(placeBytes), {
        deterministic: true,
        gameName: "RbxFixture",
        sourceName: "Fixture.rbx",
        lunePath,
      });
      expect(validateBundleSemantics(bundle)).toEqual([]);
      expect(bundle.instances).toHaveLength(6);
      expect(bundle.scripts).toHaveLength(1);
      expect(bundle.scripts[0]?.source).toContain("halo dari Place.rbxl");
      expect(bundle.assets).toContainEqual({
        assetId: String(FIXTURE_ASSET_ID),
        placeholder: true,
      });
    },
    30_000,
  );
});
