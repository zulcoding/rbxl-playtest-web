/**
 * Semantic validation for playtest-bundle v1 (T03).
 *
 * JSON Schema (schemas/playtest-bundle.v1.schema.json) checks shape;
 * this checks cross-references schema cannot express. Every error
 * names the offending id. The Lune exporter runs the same rules
 * before writing; this independent implementation is what CI runs
 * (Lune is not installed in CI — see ADR-0004).
 */

import { isLocalAnimationPath, isLocalAssetPath, isLocalMeshPath, isLocalSoundPath } from './localAssets.ts';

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

/**
 * Heightfield terrain (ADR-0047): heights[z][x] permukaan solid
 * (dasar/bed di bawah air), materials[z][x] nama material kolom
 * ('Water'/'Air' termasuk), waterHeights[z][x] permukaan air
 * untuk kolom Water. bounds.min/max XZ = pusat kolom tepi;
 * cellSize = jarak antar kolom (4 stud voxel, lebih besar bila
 * exporter meng-agregasi).
 */
export interface TerrainProxy {
  cellSize: number;
  bounds: { min: number[]; max: number[] };
  heights?: number[][];
  materials?: string[][];
  waterHeights?: number[][];
  /** false = kolom tanpa permukaan solid nyata (Air/air di atas
   *  void/duplikasi tepi): collision tidak memberi support. */
  solidMask?: boolean[][];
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
  terrainProxy?: TerrainProxy | null;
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

/** Returns semantic errors (empty = valid). Assumes schema-valid shape.
 * Runtime dapat mengarantina path aset yang salah jadi placeholder; validasi
 * offline tetap ketat. Struktur manifest rusak bukan error yang recoverable. */
export function validateBundleSemantics(
  bundle: PlaytestBundle, options: { allowAssetFallback?: boolean } = {},
): string[] {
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

  const meshIds = new Set<string>();
  const soundIds = new Set<string>();
  const animationIds = new Set<string>();
  for (const inst of bundle.instances) {
    if (inst.className === 'MeshPart' || inst.className === 'SpecialMesh') {
      const id = inst.properties?.MeshId;
      if (typeof id === 'string' && id) meshIds.add(id);
    }
    if (inst.className === 'Sound') {
      const id = inst.properties?.SoundId;
      if (typeof id === 'string' && id) soundIds.add(id);
    }
    if (inst.className === 'Animation') {
      const id = inst.properties?.AnimationId;
      if (typeof id === 'string' && id) animationIds.add(id);
    }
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
    if (!options.allowAssetFallback && asset.localPath) {
      const mesh = asset.kind === 'mesh' || (asset.kind === undefined && meshIds.has(asset.assetId));
      const sound = asset.kind === 'sound' || (asset.kind === undefined && soundIds.has(asset.assetId));
      const animation = asset.kind === 'animation'
        || (asset.kind === undefined && animationIds.has(asset.assetId));
      const valid = mesh ? isLocalMeshPath(asset.localPath)
        : sound ? isLocalSoundPath(asset.localPath)
          : animation ? isLocalAnimationPath(asset.localPath)
            : isLocalAssetPath(asset.localPath);
      if (!valid) {
        errors.push(`asset '${asset.assetId}' has forbidden localPath${mesh ? ' (requires .obj, .gltf or .glb)' : sound ? ' (requires .wav, .mp3 or .ogg)' : animation ? ' (requires .json)' : ''}`);
      }
    }
    if (asset.placeholder === true && asset.localPath !== undefined) {
      errors.push(
        `asset '${asset.assetId}' placeholder=true must not carry localPath`,
      );
    }
  }

  // terrainProxy: bentuk grid yang tidak konsisten membuat
  // renderer/collision membaca tinggi/material kolom yang salah
  // diam-diam, jadi dimensi + kefinitan dicek di sini (schema
  // hanya mengecek tipe per sel).
  const terrain = bundle.terrainProxy;
  if (terrain !== undefined && terrain !== null) {
    if (!isRecord(terrain)) {
      errors.push('terrainProxy must be an object or null');
    } else {
      if (typeof terrain.cellSize !== 'number'
        || !Number.isFinite(terrain.cellSize) || terrain.cellSize <= 0) {
        errors.push('terrainProxy.cellSize must be a positive finite number');
      }
      const bounds = terrain.bounds;
      const boundOk = isRecord(bounds)
        && Array.isArray(bounds.min) && Array.isArray(bounds.max)
        && bounds.min.length >= 3 && bounds.max.length >= 3
        && [...bounds.min, ...bounds.max]
          .every((n) => typeof n === 'number' && Number.isFinite(n));
      if (!boundOk) {
        errors.push('terrainProxy.bounds must carry finite min/max [x,y,z]');
      } else if (bounds.min[0]! > bounds.max[0]!
        || bounds.min[2]! > bounds.max[2]!) {
        errors.push('terrainProxy.bounds min must not exceed max on x/z');
      }
      // Grid ragged/baris kosong/beda bentuk antar grid
      // ditoleransi renderer secara defensif (cap pemindaian
      // Dot PR#32 loop3/4), jadi validator hanya menolak tipe
      // sel yang salah; exporter selalu menulis grid konsisten.
      const gridShape = (
        grid: unknown, name: string, cellOk: (v: unknown) => boolean,
      ): [number, number] | null => {
        if (grid === undefined) return null;
        if (!Array.isArray(grid)
          || grid.some((row) => !Array.isArray(row))) {
          errors.push(`terrainProxy.${name} must be a grid of rows`);
          return null;
        }
        if (grid.some((row) => (row as unknown[]).some((v) => !cellOk(v)))) {
          errors.push(`terrainProxy.${name} cells must be ${name === 'materials' ? 'strings' : name === 'solidMask' ? 'booleans' : 'finite numbers'}`);
          return null;
        }
        if (grid.length === 0) return null;
        const width = (grid[0] as unknown[]).length;
        if (width === 0
          || grid.some((row) => (row as unknown[]).length !== width)) {
          return null; // ragged: renderer/collision menoleransi
        }
        return [grid.length, width];
      };
      const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
      gridShape(terrain.heights, 'heights', finite);
      gridShape(terrain.materials, 'materials',
        (v) => typeof v === 'string');
      gridShape(terrain.waterHeights, 'waterHeights', finite);
      gridShape(terrain.solidMask, 'solidMask',
        (v) => typeof v === 'boolean');
      if (terrain.waterHeights !== undefined && terrain.heights === undefined) {
        errors.push('terrainProxy.waterHeights requires heights');
      }
    }
  }

  return errors;
}
