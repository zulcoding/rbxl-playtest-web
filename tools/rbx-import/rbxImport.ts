/**
 * Read-only .rbx (Roblox Archives) importer -> playtest-bundle v1 (ADR-0011).
 *
 * PROVISIONAL layout: the official Archive File Format spec linked from the
 * DevForum announcement (2026-12-11) was not reachable from this environment
 * (see docs/rbx-archive-format.md), so exact entry names / JSONL field names
 * are NOT confirmed. This importer therefore accepts the documented shape
 * (ZIP + JSONL instance records + separate script/resource entries, SHA-256
 * or BLAKE3-128 content hashes) with tolerant field aliases, and FAILS LOUD
 * on anything it does not recognise instead of guessing silently. Reconcile
 * against a real Studio-saved .rbx before trusting it on production places.
 */
import { createHash } from "node:crypto";
import type {
  BundleAsset,
  BundleInstance,
  BundleScript,
  BundleWarning,
  PlaytestBundle,
} from "../../src/bundle/validateBundle.ts";
import { validateBundleSemantics } from "../../src/bundle/validateBundle.ts";
import { blake3Hex } from "./blake3.ts";
import { assertSafeEntryName, readZip, type ZipEntry } from "./zip.ts";

export interface RbxImportOptions {
  gameName?: string;
  sourceName?: string;
  deterministic?: boolean;
}

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function pick(rec: Rec, keys: string[]): unknown {
  for (const k of keys) if (rec[k] !== undefined) return rec[k];
  return undefined;
}
function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

const SCRIPT_CLASSES: Record<string, BundleScript["runContext"]> = {
  Script: "server",
  LocalScript: "client",
  ModuleScript: "module",
};

interface ResourceRef {
  path?: string | undefined;
  hash?: string | undefined;
  algorithm?: string | undefined;
}

function asResourceRef(v: unknown): ResourceRef | null {
  if (!isRec(v)) return null;
  const type = asString(pick(v, ["$type", "type", "Type"]));
  const path = asString(pick(v, ["path", "Path", "entry", "file"]));
  const hash = asString(pick(v, ["hash", "Hash", "sha256", "digest"]));
  const algorithm = asString(pick(v, ["algorithm", "Algorithm", "hashAlgorithm"]));
  if (type && /resource|content|scriptsource/i.test(type)) {
    return { path, hash, algorithm };
  }
  if ((path || hash) && Object.keys(v).every((k) =>
    ["$type", "type", "Type", "path", "Path", "entry", "file", "hash", "Hash", "sha256", "digest", "algorithm", "Algorithm", "hashAlgorithm"].includes(k))) {
    return { path, hash, algorithm };
  }
  return null;
}

function verifyHash(name: string, data: Uint8Array, ref: ResourceRef): void {
  if (!ref.hash) return;
  const declared = ref.hash.toLowerCase().replace(/^0x/, "");
  const algo = (ref.algorithm ?? (declared.length === 32 ? "blake3-128" : "sha256"))
    .toLowerCase().replace(/[-_]/g, "");
  let actual: string;
  if (algo === "sha256") {
    actual = createHash("sha256").update(data).digest("hex");
  } else if (algo === "blake3128" || algo === "blake3") {
    actual = blake3Hex(data, declared.length / 2);
  } else {
    throw new Error(`resource '${name}' declares unsupported hash algorithm '${ref.algorithm}'`);
  }
  if (actual !== declared) {
    throw new Error(`resource '${name}' hash mismatch (${algo}): declared ${declared}, actual ${actual}`);
  }
}

const TYPED = new Set(["Vector3", "Vector2", "CFrame", "Color3", "UDim2", "UDim", "Enum", "BrickColor", "Ref", "NumberRange", "Rect"]);

/** Convert an archive property value to bundle typedValue; null = drop+warn. */
function convertValue(
  value: unknown,
  ctx: { instanceId: string; key: string; warnings: BundleWarning[]; assets: Map<string, BundleAsset> },
): unknown {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
    if (typeof value === "string") {
      const m = value.match(/^rbxassetid:\/\/(\d+)$/);
      if (m) {
        const assetId = m[1]!;
        if (!ctx.assets.has(assetId)) {
          ctx.assets.set(assetId, { assetId, placeholder: true });
          ctx.warnings.push({
            code: "rbx-cloud-asset-placeholder",
            instanceId: ctx.instanceId,
            detail: `property '${ctx.key}' references cloud asset ${assetId}; placeholder only (no runtime fetch)`,
          });
        }
      }
    }
    return value;
  }
  if (isRec(value)) {
    const type = asString(pick(value, ["$type", "type", "Type"]));
    if (type && TYPED.has(type) && "value" in value) {
      return { $type: type, value: value.value };
    }
    if (type === "Enum" || (type === undefined && asString(value.enum) && asString(value.name))) {
      return { $type: "Enum", value: { enum: value.enum, name: value.name } };
    }
    // Bare compound shapes: {x,y,z} Vector3-like etc. are ambiguous -> warn.
  }
  ctx.warnings.push({
    code: "rbx-unconverted-property",
    instanceId: ctx.instanceId,
    detail: `property '${ctx.key}' has unrecognised archive encoding and was dropped: ${JSON.stringify(value)?.slice(0, 120)}`,
  });
  return null;
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "instance";
}

export function importRbx(bytes: Uint8Array, options: RbxImportOptions = {}): PlaytestBundle {
  const entries = readZip(bytes);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const warnings: BundleWarning[] = [{
    code: "rbx-spec-provisional",
    instanceId: null,
    detail: "imported with provisional .rbx layout (official spec unreachable at implementation time; see docs/rbx-archive-format.md)",
  }];

  // Manifest (optional): version gate + game name.
  let gameName = options.gameName;
  const manifestEntry = byName.get("manifest.json") ?? byName.get("archive.json");
  if (manifestEntry) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestEntry.data));
    } catch {
      throw new Error(`'${manifestEntry.name}' is not valid JSON`);
    }
    if (isRec(manifest)) {
      const version = pick(manifest, ["formatVersion", "version", "archiveVersion", "Version"]);
      if (version !== undefined && ![1, "1", "1.0"].includes(version as never)) {
        throw new Error(`unsupported .rbx format version '${String(version)}' (importer supports version 1)`);
      }
      if (version === undefined) {
        warnings.push({ code: "rbx-version-unverified", instanceId: null, detail: "manifest declares no format version" });
      }
      gameName ??= asString(pick(manifest, ["gameName", "name", "Name", "placeName"]));
    }
  } else {
    warnings.push({ code: "rbx-version-unverified", instanceId: null, detail: "no manifest.json/archive.json entry; format version unverified" });
  }

  // Instance records: every .jsonl entry, one JSON object per line.
  const jsonlEntries = entries.filter((e) => e.name.toLowerCase().endsWith(".jsonl"));
  if (jsonlEntries.length === 0) {
    throw new Error("no .jsonl instance entries found in .rbx archive (unknown layout; refusing to guess)");
  }
  const records: Rec[] = [];
  for (const entry of jsonlEntries) {
    const text = new TextDecoder().decode(entry.data);
    text.split("\n").forEach((line, i) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error(`${entry.name}:${i + 1} is not valid JSON`);
      }
      if (!isRec(parsed)) throw new Error(`${entry.name}:${i + 1} is not a JSON object record`);
      // Header/meta lines are allowed only when explicitly typed as such.
      const kind = asString(pick(parsed, ["kind", "recordType", "$kind"]));
      if (kind && /header|meta|manifest/i.test(kind)) {
        const version = pick(parsed, ["formatVersion", "version"]);
        if (version !== undefined && ![1, "1", "1.0"].includes(version as never)) {
          throw new Error(`unsupported .rbx format version '${String(version)}' in ${entry.name}`);
        }
        return;
      }
      records.push(parsed);
    });
  }
  if (records.length === 0) throw new Error(".jsonl entries contain no instance records");

  // First pass: identity. Archive ids are kept; missing ids get path slugs.
  interface Raw {
    rec: Rec;
    id: string;
    className: string;
    name: string;
    parentRef: string | null;
  }
  const raws: Raw[] = [];
  const usedIds = new Set<string>();
  for (const rec of records) {
    const className = asString(pick(rec, ["className", "ClassName", "class", "Class"]));
    if (!className) throw new Error(`instance record missing className: ${JSON.stringify(rec).slice(0, 120)}`);
    const name = asString(pick(rec, ["name", "Name"])) ?? className;
    let id = asString(pick(rec, ["id", "Id", "ID", "guid", "Guid", "ref", "Ref"]));
    if (!id) id = slug(name);
    if (usedIds.has(id)) {
      let n = 2;
      while (usedIds.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    usedIds.add(id);
    const parentRaw = pick(rec, ["parentId", "ParentId", "parent", "Parent"]);
    raws.push({ rec, id, className, name, parentRef: parentRaw == null ? null : String(parentRaw) });
  }
  const byArchiveId = new Map(raws.map((r) => [r.id, r]));

  const assets = new Map<string, BundleAsset>();
  const scripts: BundleScript[] = [];
  const referencedEntries = new Set<string>([
    ...jsonlEntries.map((e) => e.name),
    ...(manifestEntry ? [manifestEntry.name] : []),
  ]);

  const resolveResource = (ref: ResourceRef, what: string): ZipEntry => {
    let entry: ZipEntry | undefined;
    if (ref.path) {
      assertSafeEntryName(ref.path);
      entry = byName.get(ref.path);
      if (!entry) throw new Error(`${what} references missing archive entry '${ref.path}'`);
    } else if (ref.hash) {
      // Content-addressed: entry name contains the hash (common CAS layout).
      const matches = entries.filter((e) => e.name.toLowerCase().includes(ref.hash!.toLowerCase()));
      if (matches.length !== 1) {
        throw new Error(`${what} hash reference '${ref.hash}' matches ${matches.length} entries (need exactly 1)`);
      }
      entry = matches[0];
    } else {
      throw new Error(`${what} resource reference has neither path nor hash`);
    }
    verifyHash(entry!.name, entry!.data, ref);
    referencedEntries.add(entry!.name);
    return entry!;
  };

  const instances: BundleInstance[] = raws.map((raw) => {
    let parentId: string | null = null;
    if (raw.parentRef !== null) {
      if (!byArchiveId.has(raw.parentRef)) {
        throw new Error(`instance '${raw.id}' references missing parent '${raw.parentRef}'`);
      }
      parentId = raw.parentRef;
    }
    const instance: BundleInstance = { id: raw.id, className: raw.className, name: raw.name, parentId };

    const propsRaw = pick(raw.rec, ["properties", "Properties", "props"]);
    const properties: Record<string, unknown> = {};
    if (propsRaw !== undefined) {
      if (!isRec(propsRaw)) throw new Error(`instance '${raw.id}' properties is not an object`);
      for (const [key, value] of Object.entries(propsRaw)) {
        if (key === "Source" && raw.className in SCRIPT_CLASSES) continue; // handled below
        const ref = asResourceRef(value);
        if (ref) {
          const entry = resolveResource(ref, `instance '${raw.id}' property '${key}'`);
          warnings.push({
            code: "rbx-resource-property",
            instanceId: raw.id,
            detail: `property '${key}' is an embedded resource '${entry.name}' (${entry.data.length} bytes); not mapped to a bundle property`,
          });
          continue;
        }
        const converted = convertValue(value, { instanceId: raw.id, key, warnings, assets });
        if (converted !== null) properties[key] = converted;
      }
    }
    if (Object.keys(properties).length > 0) instance.properties = properties;

    const attrsRaw = pick(raw.rec, ["attributes", "Attributes"]);
    if (isRec(attrsRaw)) {
      const attributes: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(attrsRaw)) {
        const converted = convertValue(value, { instanceId: raw.id, key, warnings, assets });
        if (converted !== null) attributes[key] = converted;
      }
      if (Object.keys(attributes).length > 0) instance.attributes = attributes;
    }
    const tagsRaw = pick(raw.rec, ["tags", "Tags"]);
    if (Array.isArray(tagsRaw)) instance.tags = tagsRaw.filter((t): t is string => typeof t === "string");

    // Script source: inline Source string, Source resource ref, or a
    // dedicated source/sourceRef field on the record.
    const runContext = SCRIPT_CLASSES[raw.className];
    if (runContext) {
      const sourceRaw =
        pick(raw.rec, ["source", "Source", "sourceRef", "SourceRef"]) ??
        (isRec(propsRaw) ? propsRaw["Source"] : undefined);
      let source: string | undefined;
      if (typeof sourceRaw === "string") {
        source = sourceRaw;
      } else {
        const ref = asResourceRef(sourceRaw);
        if (ref) {
          const entry = resolveResource(ref, `script '${raw.id}' source`);
          source = new TextDecoder().decode(entry.data);
        }
      }
      if (source === undefined) {
        warnings.push({
          code: "rbx-script-source-missing",
          instanceId: raw.id,
          detail: `script '${raw.name}' has no resolvable source in archive; exported with empty source`,
        });
        source = "";
      }
      scripts.push({ instanceId: raw.id, runContext, source });
    }
    return instance;
  });

  // Fail loud on entries nothing referenced (unknown layout pieces).
  const unknown = entries.filter((e) => !referencedEntries.has(e.name)).map((e) => e.name);
  if (unknown.length > 0) {
    throw new Error(`unknown/unreferenced .rbx entries (refusing to silently drop): ${unknown.join(", ")}`);
  }

  const bundle: PlaytestBundle = {
    schemaVersion: 1,
    meta: {
      gameName: gameName ?? "ImportedRbx",
      exportedAt: options.deterministic ? "1970-01-01T00:00:00.000Z" : new Date().toISOString(),
      exporterVersion: "rbx-import-0.1.0-provisional",
      ...(options.sourceName ? { sourceRbxl: options.sourceName } : {}),
    },
    instances,
    scripts,
    assets: [...assets.values()],
    warnings,
  };
  const errors = validateBundleSemantics(bundle);
  if (errors.length > 0) {
    throw new Error(`imported bundle failed semantic validation: ${errors.join("; ")}`);
  }
  return bundle;
}
