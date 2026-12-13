/**
 * Read-only .rbx (Roblox Archives) importer -> playtest-bundle v1 (ADR-0011).
 *
 * Reconciled against the real spec (create.roblox.com/docs/format/rbx,
 * read via laptop Chrome 2026-12-13; summary in docs/rbx-archive-format.md):
 *
 * - ZIP, STORE (no compression), ZIP64, UTF-8 names, `/` separator,
 *   max path 128, case-sensitive, `.`/`..` prohibited.
 * - Entries: `manifest.jsonl` at root (required) and content objects
 *   at `objects/<content-digest>`.
 * - Manifest is JSONL, records in order: exactly one `header`
 *   {kind, version: 1, digestAlgorithm} first; one `package`
 *   {kind, type: "place"|"model", place?: "Place.rbxl"}; then
 *   `content` records {kind, path?, objectDigest?, asset?{id, version?,
 *   tag?}, metadata?} with at least objectDigest or asset, paths
 *   unique and relative.
 * - The place itself is an embedded object: a content record with
 *   path "Place.rbxl" and an objectDigest. There is NO property
 *   encoding in the manifest — instances live inside the .rbxl.
 *
 * So importing = validate the archive, extract the embedded Place.rbxl
 * bytes, and feed them to the existing Lune exporter
 * (tools/exporter/export.luau) to produce the same bundle as a plain
 * .rbxl. Script content records are surfaced/logged (the place already
 * carries its scripts); asset-only records become placeholder warnings
 * + placeholder bundle assets (no cloud fetch, per project rules).
 *
 * Remaining uncertainty (documented, fail-loud): the spec page leaves
 * digestAlgorithm values as a placeholder — community reports SHA-256
 * and BLAKE3-128 (unverified), so those spellings are accepted as an
 * explicit assumption and anything else is rejected. Digest encoding
 * is assumed lowercase hex. Model package layout is unknown; model
 * packages are rejected until a real one is inspected.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BundleAsset,
  BundleWarning,
  PlaytestBundle,
} from "../../src/bundle/validateBundle.ts";
import { validateBundleSemantics } from "../../src/bundle/validateBundle.ts";
import { blake3Hex } from "./blake3.ts";
import { assertSafeEntryName, MAX_PATH_LENGTH, readZip } from "./zip.ts";

export type DigestAlgorithm = "sha256" | "blake3-128";

export interface RbxHeader {
  kind: "header";
  version: 1;
  digestAlgorithm: string;
}

export interface RbxPackage {
  kind: "package";
  type: "place" | "model";
  place?: string;
}

export interface RbxAssetRef {
  id: string | number;
  version?: string | number;
  tag?: string;
}

export interface RbxContentRecord {
  kind: "content";
  path?: string;
  objectDigest?: string;
  asset?: RbxAssetRef;
  metadata?: Record<string, unknown>;
}

export interface RbxScriptContent {
  path: string;
  objectDigest: string;
  source: string;
}

/**
 * Manifest processing bounds (untrusted archive guard). The ZIP layer
 * already caps entry/total bytes; these cap the work the manifest can
 * demand on top: record count, manifest text size, and total decoded
 * script text. Hash verification and script decoding are cached per
 * digest, so many content records sharing one object cost one pass.
 */
export interface RbxManifestLimits {
  maxRecords: number;
  maxManifestBytes: number;
  maxScriptTextBytes: number;
}

export const DEFAULT_MANIFEST_LIMITS: RbxManifestLimits = {
  maxRecords: 10_000,
  maxManifestBytes: 16 * 1024 * 1024,
  maxScriptTextBytes: 16 * 1024 * 1024,
};

export interface ParsedRbx {
  header: RbxHeader;
  digestAlgorithm: DigestAlgorithm;
  pkg: RbxPackage;
  contents: RbxContentRecord[];
  /** Embedded Place.rbxl bytes (content record path = package place). */
  placeBytes: Uint8Array;
  placePath: string;
  /** Content records whose path looks like a script (.lua/.luau). */
  scriptContents: RbxScriptContent[];
  /** Content records with an asset ref but no embedded object. */
  assetOnly: RbxContentRecord[];
  warnings: BundleWarning[];
  /** Per-digest cache evidence: shared objects are hashed/decoded once. */
  processingStats: {
    hashVerifications: number;
    scriptDecodes: number;
    scriptTextBytes: number;
  };
}

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const DIGEST_HEX_LENGTH: Record<DigestAlgorithm, number> = {
  sha256: 64,
  "blake3-128": 32,
};

/**
 * Accepted digestAlgorithm spellings (ASSUMPTION: spec page placeholder,
 * community-reported SHA-256 + BLAKE3-128 unverified). Fail loud otherwise.
 */
export function parseDigestAlgorithm(raw: unknown): DigestAlgorithm {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("manifest header is missing digestAlgorithm");
  }
  const normalized = raw.toLowerCase().replace(/[-_\s]/g, "");
  if (normalized === "sha256") return "sha256";
  if (normalized === "blake3128") return "blake3-128";
  throw new Error(
    `unsupported digestAlgorithm '${raw}' (spec values unconfirmed; accepted assumption: sha256 / blake3-128 spellings)`,
  );
}

export function digestHex(algorithm: DigestAlgorithm, data: Uint8Array): string {
  if (algorithm === "sha256") {
    return createHash("sha256").update(data).digest("hex");
  }
  return blake3Hex(data, 16);
}

function assertContentPath(path: unknown, where: string): string {
  if (typeof path !== "string" || path.length === 0) {
    throw new Error(`${where} path must be a non-empty string`);
  }
  if (path.length > MAX_PATH_LENGTH) {
    throw new Error(`${where} path exceeds spec max path length ${MAX_PATH_LENGTH}: '${path}'`);
  }
  // Same rules as entry names: relative, `/`, no `.`/`..` segments.
  assertSafeEntryName(path);
  return path;
}

function parseAssetRef(raw: unknown, where: string): RbxAssetRef {
  if (!isRec(raw)) throw new Error(`${where} asset must be an object`);
  const { id, version, tag } = raw;
  if (typeof id !== "string" && typeof id !== "number") {
    throw new Error(`${where} asset.id must be a string or number`);
  }
  if (version !== undefined && typeof version !== "string" && typeof version !== "number") {
    throw new Error(`${where} asset.version must be a string or number`);
  }
  if (tag !== undefined && typeof tag !== "string") {
    throw new Error(`${where} asset.tag must be a string`);
  }
  return {
    id,
    ...(version !== undefined ? { version } : {}),
    ...(tag !== undefined ? { tag } : {}),
  };
}

/** Validate a .rbx archive against the spec and extract its place + contents. */
export function parseRbxArchive(
  bytes: Uint8Array,
  limits: Partial<RbxManifestLimits> = {},
): ParsedRbx {
  const manifestLimits: RbxManifestLimits = { ...DEFAULT_MANIFEST_LIMITS, ...limits };
  const entries = readZip(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));

  // Entries: manifest.jsonl at root + objects/<content-digest> only.
  const manifestEntry = byName.get("manifest.jsonl");
  if (!manifestEntry) {
    throw new Error("missing required root entry 'manifest.jsonl' (names are case-sensitive)");
  }
  for (const entry of entries) {
    if (entry.name === "manifest.jsonl") continue;
    if (!/^objects\/[^/]+$/.test(entry.name)) {
      throw new Error(
        `unknown .rbx entry '${entry.name}' (spec allows only manifest.jsonl and objects/<content-digest>)`,
      );
    }
  }

  // Manifest JSONL: sequential header, package, content...
  if (manifestEntry.data.length > manifestLimits.maxManifestBytes) {
    throw new Error(
      `manifest.jsonl size ${manifestEntry.data.length} exceeds limit ${manifestLimits.maxManifestBytes} bytes`,
    );
  }
  let manifestText: string;
  try {
    manifestText = new TextDecoder("utf-8", { fatal: true }).decode(manifestEntry.data);
  } catch {
    throw new Error("manifest.jsonl is not valid UTF-8");
  }
  const lines = manifestText.split("\n");
  if (lines[lines.length - 1] === "") lines.pop(); // trailing newline
  if (lines.length === 0) throw new Error("manifest.jsonl is empty");
  if (lines.length > manifestLimits.maxRecords) {
    throw new Error(
      `manifest.jsonl record count ${lines.length} exceeds limit ${manifestLimits.maxRecords}`,
    );
  }
  const records: Rec[] = lines.map((line, i) => {
    if (line.trim() === "") throw new Error(`manifest.jsonl:${i + 1} is a blank line`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`manifest.jsonl:${i + 1} is not valid JSON`);
    }
    if (!isRec(parsed)) throw new Error(`manifest.jsonl:${i + 1} is not a JSON object record`);
    return parsed;
  });

  // 1. Header: exactly once, first.
  const first = records[0]!;
  if (first.kind !== "header") {
    throw new Error(
      `manifest.jsonl first record must be the header (kind:"header"), got kind '${String(first.kind)}'`,
    );
  }
  if (first.version !== 1) {
    throw new Error(`unsupported .rbx manifest version '${String(first.version)}' (importer supports version 1)`);
  }
  const digestAlgorithm = parseDigestAlgorithm(first.digestAlgorithm);
  const header: RbxHeader = {
    kind: "header",
    version: 1,
    digestAlgorithm: first.digestAlgorithm as string,
  };

  // 2. Package: exactly once, second.
  const second = records[1];
  if (!second || second.kind !== "package") {
    throw new Error(
      `manifest.jsonl second record must be the package (kind:"package"), got kind '${String(second?.kind)}'`,
    );
  }
  if (second.type !== "place" && second.type !== "model") {
    throw new Error(`package type must be "place" or "model", got '${String(second.type)}'`);
  }
  const pkg: RbxPackage = {
    kind: "package",
    type: second.type,
    ...(second.place !== undefined
      ? { place: assertContentPath(second.place, "package") }
      : {}),
  };
  if (pkg.type === "model") {
    throw new Error(
      "model .rbx packages are not supported yet (model package layout unconfirmed in spec; refusing to guess)",
    );
  }

  // 3. Content records.
  const contents: RbxContentRecord[] = [];
  const seenPaths = new Set<string>();
  const referencedDigests = new Set<string>();
  const warnings: BundleWarning[] = [{
    code: "rbx-spec-assumptions",
    instanceId: null,
    detail:
      `digestAlgorithm '${header.digestAlgorithm}' accepted under documented assumption ` +
      "(spec page placeholder; community-reported SHA-256/BLAKE3-128 unverified; digest assumed hex)",
  }];
  const scriptContents: RbxScriptContent[] = [];
  const assetOnly: RbxContentRecord[] = [];
  // Per-digest caches: N records sharing one object = 1 hash + 1 decode.
  const verifiedDigests = new Set<string>();
  const decodedScripts = new Map<string, string>();
  const processingStats = { hashVerifications: 0, scriptDecodes: 0, scriptTextBytes: 0 };

  for (let i = 2; i < records.length; i++) {
    const rec = records[i]!;
    const where = `manifest.jsonl:${i + 1}`;
    if (rec.kind === "header" || rec.kind === "package") {
      throw new Error(
        `${where} duplicate/out-of-order '${String(rec.kind)}' record (header first, package second, then content)`,
      );
    }
    if (rec.kind !== "content") {
      throw new Error(`${where} unknown record kind '${String(rec.kind)}'`);
    }
    const content: RbxContentRecord = { kind: "content" };
    if (rec.path !== undefined) {
      content.path = assertContentPath(rec.path, where);
      if (seenPaths.has(content.path)) {
        throw new Error(`${where} duplicate content path '${content.path}' (paths must be unique)`);
      }
      seenPaths.add(content.path);
    }
    if (rec.objectDigest !== undefined) {
      if (typeof rec.objectDigest !== "string") {
        throw new Error(`${where} objectDigest must be a string`);
      }
      const digest = rec.objectDigest.toLowerCase();
      const expectedLength = DIGEST_HEX_LENGTH[digestAlgorithm];
      if (!new RegExp(`^[0-9a-f]{${expectedLength}}$`).test(digest)) {
        throw new Error(
          `${where} objectDigest '${rec.objectDigest}' is not ${expectedLength}-char hex for ${digestAlgorithm} (hex encoding assumed)`,
        );
      }
      content.objectDigest = digest;
    }
    if (rec.asset !== undefined) content.asset = parseAssetRef(rec.asset, where);
    if (rec.metadata !== undefined) {
      if (!isRec(rec.metadata)) throw new Error(`${where} metadata must be an object`);
      content.metadata = rec.metadata;
    }
    if (!content.objectDigest && !content.asset) {
      throw new Error(`${where} content record needs at least objectDigest or asset`);
    }
    contents.push(content);

    if (content.objectDigest) {
      referencedDigests.add(content.objectDigest);
      const objectEntry = byName.get(`objects/${content.objectDigest}`);
      if (!objectEntry) {
        throw new Error(
          `${where} content '${content.path ?? content.objectDigest}' references missing object 'objects/${content.objectDigest}'`,
        );
      }
      if (!verifiedDigests.has(content.objectDigest)) {
        const actual = digestHex(digestAlgorithm, objectEntry.data);
        processingStats.hashVerifications++;
        if (actual !== content.objectDigest) {
          throw new Error(
            `object 'objects/${content.objectDigest}' hash mismatch (${digestAlgorithm}): declared ${content.objectDigest}, actual ${actual}`,
          );
        }
        verifiedDigests.add(content.objectDigest);
      }
      if (content.path && /\.luau?$/i.test(content.path)) {
        let source = decodedScripts.get(content.objectDigest);
        if (source === undefined) {
          processingStats.scriptTextBytes += objectEntry.data.length;
          if (processingStats.scriptTextBytes > manifestLimits.maxScriptTextBytes) {
            throw new Error(
              `total script text ${processingStats.scriptTextBytes} bytes exceeds limit ${manifestLimits.maxScriptTextBytes} bytes`,
            );
          }
          try {
            source = new TextDecoder("utf-8", { fatal: true }).decode(objectEntry.data);
          } catch {
            throw new Error(`script content '${content.path}' is not valid UTF-8`);
          }
          processingStats.scriptDecodes++;
          decodedScripts.set(content.objectDigest, source);
        }
        scriptContents.push({ path: content.path, objectDigest: content.objectDigest, source });
        warnings.push({
          code: "rbx-script-content",
          instanceId: null,
          detail:
            `script content record '${content.path}' (${objectEntry.data.length} bytes) available in archive; ` +
            "bundle scripts come from the embedded place (not merged, to avoid double-applying)",
        });
      }
    } else if (content.asset) {
      assetOnly.push(content);
      warnings.push({
        code: "rbx-asset-placeholder",
        instanceId: null,
        detail:
          `asset-only content '${content.path ?? "(no path)"}' asset id ${String(content.asset.id)}` +
          `${content.asset.version !== undefined ? ` version ${String(content.asset.version)}` : ""}` +
          `${content.asset.tag ? ` tag ${content.asset.tag}` : ""}; placeholder only (no runtime fetch)`,
      });
    }
  }

  // Unreferenced objects: fail loud rather than silently ignore pieces.
  for (const entry of entries) {
    if (entry.name === "manifest.jsonl") continue;
    const digest = entry.name.slice("objects/".length).toLowerCase();
    if (!referencedDigests.has(digest)) {
      throw new Error(`unreferenced object entry '${entry.name}' (no content record declares its digest)`);
    }
  }

  // The place: embedded object content record (default path Place.rbxl).
  const placePath = pkg.place ?? "Place.rbxl";
  const placeRecord = contents.find((c) => c.path === placePath);
  if (!placeRecord) {
    throw new Error(`no content record with path '${placePath}' (embedded place object missing)`);
  }
  if (!placeRecord.objectDigest) {
    throw new Error(`place content record '${placePath}' has no objectDigest (place must be an embedded object)`);
  }
  const placeBytes = byName.get(`objects/${placeRecord.objectDigest}`)!.data;

  return {
    header,
    digestAlgorithm,
    pkg,
    contents,
    placeBytes,
    placePath,
    scriptContents,
    assetOnly,
    warnings,
    processingStats,
  };
}

export interface RbxImportOptions {
  gameName?: string;
  sourceName?: string;
  deterministic?: boolean;
  /** Lune binary (default: env RBXL_LUNE, else "lune" on PATH). */
  lunePath?: string;
  /** Exporter script (default: tools/exporter/export.luau next to this tool). */
  exporterPath?: string;
  /** Injection point for tests; default runs the real Lune exporter. */
  runExporter?: (
    placeBytes: Uint8Array,
    opts: { gameName?: string; deterministic?: boolean },
  ) => Promise<PlaytestBundle>;
}

async function runLuneExporter(
  placeBytes: Uint8Array,
  options: RbxImportOptions,
): Promise<PlaytestBundle> {
  const lune = options.lunePath ?? process.env.RBXL_LUNE ?? "lune";
  const exporter =
    options.exporterPath ??
    join(dirname(fileURLToPath(import.meta.url)), "..", "exporter", "export.luau");
  const dir = await mkdtemp(join(tmpdir(), "rbx-import-"));
  try {
    const placeFile = join(dir, "Place.rbxl");
    const outFile = join(dir, "playtest-bundle.json");
    await writeFile(placeFile, placeBytes);
    const args = ["run", exporter, "--", placeFile, outFile];
    if (options.deterministic) args.push("--deterministic");
    if (options.gameName) args.push("--game-name", options.gameName);
    await new Promise<void>((resolve, reject) => {
      execFile(lune, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(
            `Lune exporter failed (${lune} run ${exporter}): ${stderr || stdout || error.message}`,
          ));
        } else {
          resolve();
        }
      });
    });
    return JSON.parse(await readFile(outFile, "utf8")) as PlaytestBundle;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Import a place .rbx: validate + extract embedded Place.rbxl, run the
 * existing Lune exporter on it, merge archive warnings/placeholder assets.
 */
export async function importRbx(
  bytes: Uint8Array,
  options: RbxImportOptions = {},
): Promise<PlaytestBundle> {
  const parsed = parseRbxArchive(bytes);
  const bundle = options.runExporter
    ? await options.runExporter(parsed.placeBytes, {
        ...(options.gameName ? { gameName: options.gameName } : {}),
        ...(options.deterministic ? { deterministic: true } : {}),
      })
    : await runLuneExporter(parsed.placeBytes, options);

  const assets = new Map<string, BundleAsset>(
    bundle.assets.map((a) => [a.assetId, a]),
  );
  for (const content of parsed.assetOnly) {
    const assetId = String(content.asset!.id);
    if (!assets.has(assetId)) {
      assets.set(assetId, { assetId, placeholder: true });
    }
  }
  bundle.assets = [...assets.values()];
  bundle.warnings = [...(bundle.warnings ?? []), ...parsed.warnings];
  bundle.meta.exporterVersion = `${bundle.meta.exporterVersion}+rbx-import-0.2.0`;
  if (options.sourceName) bundle.meta.sourceRbxl = options.sourceName;

  const errors = validateBundleSemantics(bundle);
  if (errors.length > 0) {
    throw new Error(`imported bundle failed semantic validation: ${errors.join("; ")}`);
  }
  return bundle;
}
