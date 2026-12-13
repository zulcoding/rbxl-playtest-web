/**
 * Semantic validation for playtest-bundle v1 (T03).
 *
 * JSON Schema (schemas/playtest-bundle.v1.schema.json) checks shape;
 * this checks cross-references schema cannot express. Every error
 * names the offending id. The Lune exporter runs the same rules
 * before writing; this independent implementation is what CI runs
 * (Lune is not installed in CI — see ADR-0004).
 */

export interface BundleInstance {
  id: string;
  className: string;
  name: string;
  parentId: string | null;
  properties?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  tags?: string[];
}

export interface BundleScript {
  instanceId: string;
  runContext: "server" | "client" | "module";
  source: string;
}

export interface BundleAsset {
  assetId: string;
  kind?: string;
  placeholder: boolean;
  localPath?: string;
}

export interface BundleWarning {
  code: string;
  instanceId: string | null;
  detail: string;
}

export interface PlaytestBundle {
  schemaVersion: 1;
  meta: {
    gameName: string;
    exportedAt: string;
    exporterVersion: string;
    sourceRbxl?: string;
  };
  instances: BundleInstance[];
  scripts: BundleScript[];
  assets: BundleAsset[];
  terrainProxy?: unknown;
  warnings?: BundleWarning[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkRefs(
  errors: string[],
  instanceId: string,
  where: string,
  map: Record<string, unknown> | undefined,
  byId: Map<string, BundleInstance>,
): void {
  if (!map) return;
  for (const [key, value] of Object.entries(map)) {
    if (
      isRecord(value) &&
      value.$type === "Ref" &&
      value.value !== null &&
      value.value !== undefined
    ) {
      if (typeof value.value !== "string" || !byId.has(value.value)) {
        errors.push(
          `${where} '${key}' of instance '${instanceId}' references missing instance '${String(value.value)}'`,
        );
      }
    }
  }
}

/** Returns semantic errors (empty = valid). Assumes schema-valid shape. */
export function validateBundleSemantics(bundle: PlaytestBundle): string[] {
  const errors: string[] = [];
  const byId = new Map<string, BundleInstance>();

  for (const instance of bundle.instances) {
    if (byId.has(instance.id)) {
      errors.push(`duplicate instance id '${instance.id}'`);
    } else {
      byId.set(instance.id, instance);
    }
  }

  for (const instance of bundle.instances) {
    if (instance.parentId !== null && !byId.has(instance.parentId)) {
      errors.push(
        `instance '${instance.id}' has dangling parentId '${instance.parentId}'`,
      );
    }
    // Parent cycle walk (covers self-parent).
    const seen = new Set<string>();
    let cursor: BundleInstance | undefined = instance;
    while (cursor) {
      if (seen.has(cursor.id)) {
        errors.push(`parent cycle detected at instance '${cursor.id}'`);
        break;
      }
      seen.add(cursor.id);
      cursor =
        cursor.parentId !== null ? byId.get(cursor.parentId) : undefined;
    }
    checkRefs(errors, instance.id, "property", instance.properties, byId);
    checkRefs(errors, instance.id, "attribute", instance.attributes, byId);
  }

  const scriptTargets = new Set<string>();
  for (const script of bundle.scripts) {
    if (!byId.has(script.instanceId)) {
      errors.push(
        `scripts[].instanceId '${script.instanceId}' has no target instance`,
      );
    }
    if (scriptTargets.has(script.instanceId)) {
      errors.push(`duplicate script entry for instance '${script.instanceId}'`);
    }
    scriptTargets.add(script.instanceId);
  }

  const assetIds = new Set<string>();
  for (const asset of bundle.assets) {
    if (assetIds.has(asset.assetId)) {
      errors.push(`duplicate asset id '${asset.assetId}'`);
    }
    assetIds.add(asset.assetId);
    if (
      asset.placeholder === false &&
      (typeof asset.localPath !== "string" || asset.localPath.length === 0)
    ) {
      errors.push(
        `asset '${asset.assetId}' placeholder=false requires non-empty localPath`,
      );
    }
    if (asset.placeholder === true && asset.localPath !== undefined) {
      errors.push(
        `asset '${asset.assetId}' placeholder=true must not carry localPath`,
      );
    }
  }

  return errors;
}
