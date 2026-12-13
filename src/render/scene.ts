import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  validateBundleSemantics,
  type BundleAsset,
  type BundleInstance,
  type BundleWarning,
  type PlaytestBundle,
} from '../bundle/validateBundle';
import { geometryForShape } from './geometry';
import { materialForInstance } from './materials';
import { cframeToMatrix4, getBoolean, getCFrame, getEnumName, getString, getVector3 } from './typed';
import type { DirtyEntry } from '../luau/DataModel';

/**
 * Bundle -> THREE.Scene proxy (T04).
 *
 * Every instance is counted exactly once:
 * - rendered:      real proxy geometry (Part shapes, SpawnLocation,
 *                  MeshPart with local mesh, Terrain proxy)
 * - fallback:      box stand-in + warning (CornerWedge, MeshPart
 *                  placeholder, unknown BasePart-ish class, missing
 *                  CFrame/Size)
 * - nonRendered:   known non-visual classes (services, scripts, GUI —
 *                  T09, values, prompts, containers) counted by class;
 *                  cut-list effects/constraints also land here WITH a
 *                  warning. Unknown classes: nonRendered + warning.
 * Nothing is silently dropped: report.warnings merges exporter
 * warnings[] with renderer warnings; the demo surfaces both.
 * Async local MeshParts enter a bucket only when their loader
 * settles (rendered on success, fallback on failure), so counts
 * sum to total once `ready` resolves — never before.
 */

export interface RenderReport {
  total: number;
  rendered: number;
  fallback: number;
  nonRendered: number;
  byClass: Record<string, { rendered: number; fallback: number; nonRendered: number }>;
  materialsUsed: string[];
  shapesUsed: string[];
  localMeshesLoaded: number;
  warnings: BundleWarning[];
}

export interface BuildOptions {
  /** Resolve an asset localPath to a loadable URL (demo maps fixtures). */
  resolveAssetUrl?: (localPath: string) => string;
  /** Test hook / custom loader; default OBJ/GLTF by extension. */
  loadMeshObject?: (url: string, asset: BundleAsset) => Promise<THREE.Object3D>;
}

export interface BuiltScene {
  scene: THREE.Scene;
  report: RenderReport;
  /** Resolves when async local meshes settled (loaded or warned). */
  ready: Promise<void>;
  bounds: THREE.Box3;
  /** instanceId -> proxy object (T08 dirty flush target). */
  objectsById: Map<string, THREE.Object3D>;
}

const PART_CLASSES = new Set(['Part', 'WedgePart', 'CornerWedgePart', 'SpawnLocation', 'Seat', 'VehicleSeat']);
const FALLBACK_BOX_CLASSES = new Set(['TrussPart', 'UnionOperation', 'NegateOperation', 'IntersectOperation']);
const NON_RENDERED_KNOWN = new Set([
  'DataModel', 'Workspace', 'Lighting', 'ReplicatedStorage', 'ServerScriptService',
  'ServerStorage', 'StarterGui', 'StarterPack', 'StarterPlayer', 'StarterCharacterScripts',
  'StarterPlayerScripts', 'Players', 'Teams', 'SoundService', 'CollectionService',
  'TweenService', 'Folder', 'Model', 'Configuration', 'Accessory', 'Tool', 'Backpack',
  'PlayerGui', 'Script', 'LocalScript', 'ModuleScript', 'RemoteEvent', 'RemoteFunction',
  'BindableEvent', 'BindableFunction', 'ScreenGui', 'Frame', 'ScrollingFrame', 'CanvasGroup',
  'TextLabel', 'TextButton', 'TextBox', 'ImageLabel', 'ImageButton', 'UICorner', 'UIStroke',
  'UIPadding', 'UIListLayout', 'UIGridLayout', 'ProximityPrompt', 'Humanoid', 'ObjectValue',
  'StringValue', 'NumberValue', 'IntValue', 'BoolValue', 'Color3Value', 'Vector3Value',
  'CFrameValue', 'BrickColorValue', 'Attachment', 'Camera', 'Sound', 'Decal', 'Texture',
  'SpecialMesh', 'BlockMesh', 'CylinderMesh', 'BillboardGui', 'SurfaceGui', 'ClickDetector',
]);
const CUT_LIST_NON_RENDERED = new Set([
  'WeldConstraint', 'Weld', 'Motor6D', 'HingeConstraint', 'ParticleEmitter', 'Beam',
  'Trail', 'Fire', 'Smoke', 'Sparkles', 'Atmosphere', 'Sky',
]);

function shapeForInstance(inst: BundleInstance): string {
  if (inst.className === 'WedgePart') return 'Wedge';
  if (inst.className === 'CornerWedgePart') return 'CornerWedge';
  if (inst.className === 'Part') return getEnumName(inst, 'Shape') ?? 'Block';
  return 'Block'; // SpawnLocation/Seat/VehicleSeat are boxes in proxy
}

async function defaultLoadMesh(url: string): Promise<THREE.Object3D> {
  if (/\.glb($|\?)/i.test(url) || /\.gltf($|\?)/i.test(url)) {
    const gltf = await new GLTFLoader().loadAsync(url);
    return gltf.scene;
  }
  return new OBJLoader().loadAsync(url);
}

/**
 * Scale/center a loaded mesh to the MeshPart Size, tint if untextured.
 * castShadow comes from the instance (Dot T04 P3: the success path
 * used to force true, ignoring CastShadow=false).
 */
function fitMeshToSize(
  obj: THREE.Object3D, size: THREE.Vector3, tint: THREE.Material, castShadow: boolean,
): void {
  const box = new THREE.Box3().setFromObject(obj);
  const dims = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = new THREE.Vector3(
    dims.x > 0 ? size.x / dims.x : 1,
    dims.y > 0 ? size.y / dims.y : 1,
    dims.z > 0 ? size.z / dims.z : 1,
  );
  const uniform = Math.min(scale.x, scale.y, scale.z);
  obj.scale.setScalar(uniform > 0 && Number.isFinite(uniform) ? uniform : 1);
  obj.position.copy(center.multiplyScalar(-obj.scale.x));
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = castShadow;
      child.receiveShadow = true;
      const mat = child.material as THREE.MeshStandardMaterial;
      if (!mat || !('color' in mat) || (mat.map == null && mat.color?.getHex() === 0xffffff)) {
        child.material = tint;
      }
    }
  });
}

function skyGradient(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(800, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color(0x3a7bd5) },
      horizon: { value: new THREE.Color(0xcfe8f7) },
      bottom: { value: new THREE.Color(0x8fa8bf) },
    },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: [
      'varying vec3 vP; uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom;',
      'void main(){ float h = normalize(vP).y;',
      ' vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.65)) : mix(horizon, bottom, pow(-h, 0.8));',
      ' gl_FragColor = vec4(c, 1.0); }',
    ].join('\n'),
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = '__skyGradient';
  return mesh;
}

interface TerrainProxyData {
  cellSize: number;
  bounds: { min: number[]; max: number[] };
  heights?: number[][];
  materials?: string[][];
}

function terrainProxyMesh(data: TerrainProxyData | null): THREE.Group {
  const group = new THREE.Group();
  group.name = '__terrainProxy';
  let minX = -40, maxX = 40, minZ = -40, maxZ = 40, cell = 8;
  let heights: number[][] | null = null;
  if (data && Array.isArray(data.bounds?.min) && Array.isArray(data.bounds?.max)) {
    minX = data.bounds.min[0] ?? minX; maxX = data.bounds.max[0] ?? maxX;
    minZ = data.bounds.min[2] ?? minZ; maxZ = data.bounds.max[2] ?? maxZ;
    if (typeof data.cellSize === 'number' && data.cellSize > 0) cell = data.cellSize;
    if (Array.isArray(data.heights) && data.heights.length > 0) heights = data.heights;
  }
  const width = Math.max(maxX - minX, cell);
  const depth = Math.max(maxZ - minZ, cell);
  const segX = Math.max(1, Math.round(width / cell));
  const segZ = Math.max(1, Math.round(depth / cell));
  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);
  if (heights) {
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const gx = Math.min(segX, Math.max(0, Math.round(((pos.getX(i) + width / 2) / width) * segX)));
      const gz = Math.min(segZ, Math.max(0, Math.round(((pos.getZ(i) + depth / 2) / depth) * segZ)));
      const h = heights[gz]?.[gx];
      if (typeof h === 'number' && Number.isFinite(h)) pos.setY(i, h);
    }
    geo.computeVertexNormals();
  }
  const ground = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({ color: 0x5d9c46, roughness: 1, metalness: 0 }),
  );
  ground.position.set((minX + maxX) / 2, -0.05, (minZ + maxZ) / 2);
  ground.receiveShadow = true;
  group.add(ground);
  const grid = new THREE.GridHelper(Math.max(width, depth), Math.max(segX, segZ), 0x2e5d23, 0x4a7d38);
  grid.scale.set(width / Math.max(width, depth), 1, depth / Math.max(width, depth));
  grid.position.set((minX + maxX) / 2, 0.3, (minZ + maxZ) / 2);
  group.add(grid);
  return group;
}

export function buildScene(bundle: PlaytestBundle, options: BuildOptions = {}): BuiltScene {
  const errors = validateBundleSemantics(bundle);
  if (errors.length > 0) {
    throw new Error(`bundle semantic validation failed: ${errors.join('; ')}`);
  }

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xcfe8f7, 180, 700);
  scene.add(skyGradient());

  const hemi = new THREE.HemisphereLight(0xd6ecff, 0x5d7a4a, 1.15);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff2d9, 2.6);
  sun.position.set(60, 90, 35);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -70; sun.shadow.camera.right = 70;
  sun.shadow.camera.top = 70; sun.shadow.camera.bottom = -70;
  sun.shadow.camera.near = 10; sun.shadow.camera.far = 260;
  sun.shadow.bias = -0.0004;
  scene.add(sun);
  scene.add(sun.target);

  const report: RenderReport = {
    total: bundle.instances.length,
    rendered: 0, fallback: 0, nonRendered: 0,
    byClass: {}, materialsUsed: [], shapesUsed: [],
    localMeshesLoaded: 0,
    warnings: [...(bundle.warnings ?? [])],
  };
  const warn = (code: string, instanceId: string | null, detail: string) =>
    report.warnings.push({ code, instanceId, detail });
  const count = (inst: BundleInstance, bucket: 'rendered' | 'fallback' | 'nonRendered') => {
    report[bucket]++;
    const entry = (report.byClass[inst.className] ??= { rendered: 0, fallback: 0, nonRendered: 0 });
    entry[bucket]++;
  };

  const assetsById = new Map(bundle.assets.map((a) => [a.assetId, a]));
  const objectsById = new Map<string, THREE.Object3D>();
  const meshJobs: Promise<void>[] = [];
  const bounds = new THREE.Box3();
  let hasTerrainInstance = false;

  const placeMesh = (inst: BundleInstance, mesh: THREE.Object3D, size: THREE.Vector3) => {
    const cf = getCFrame(inst);
    const matrix = cf ? cframeToMatrix4(cf) : new THREE.Matrix4();
    if (cf) {
      matrix.decompose(mesh.position, mesh.quaternion, new THREE.Vector3());
    } else {
      warn('missing-cframe', inst.id, `${inst.className} '${inst.name}' has no CFrame; placed at origin`);
    }
    mesh.name = inst.name;
    mesh.userData.instanceId = inst.id;
    mesh.userData.baseSize = size.clone();
    objectsById.set(inst.id, mesh);
    scene.add(mesh);
    // World AABB of the rotated part: local ±Size/2 box through the
    // full CFrame matrix (position ± Size/2 would ignore rotation).
    const half = size.clone().multiplyScalar(0.5);
    const local = new THREE.Box3(half.clone().negate(), half);
    bounds.union(local.applyMatrix4(matrix));
  };

  for (const inst of bundle.instances) {
    if (inst.className === 'Terrain') {
      hasTerrainInstance = true;
      count(inst, 'rendered');
      warn('terrain-proxy', inst.id, 'Terrain rendered as ground plane/grid proxy (Smooth Terrain cut in v1)');
      continue;
    }

    if (PART_CLASSES.has(inst.className) || FALLBACK_BOX_CLASSES.has(inst.className) || inst.className === 'MeshPart') {
      const size = getVector3(inst, 'Size') ?? new THREE.Vector3(2, 2, 2);
      if (!getVector3(inst, 'Size')) {
        warn('missing-size', inst.id, `${inst.className} '${inst.name}' has no Size; 2x2x2 assumed`);
      }
      const { material, materialName, warnings: matWarnings } = materialForInstance(inst);
      for (const w of matWarnings) warn('material-proxy', inst.id, w);
      if (!report.materialsUsed.includes(materialName)) report.materialsUsed.push(materialName);

      if (inst.className === 'MeshPart') {
        const meshId = getString(inst, 'MeshId');
        const asset = meshId ? assetsById.get(meshId) : undefined;
        if (asset && !asset.placeholder && asset.localPath) {
          // Counted ONLY when the loader settles: rendered +
          // MeshPart(local) on success, fallback + placeholder on
          // failure. Until `ready` resolves this instance is in no
          // bucket yet — the report must never claim a local mesh
          // that has not actually loaded.
          const holder = new THREE.Group();
          placeMesh(inst, holder, size);
          const url = options.resolveAssetUrl ? options.resolveAssetUrl(asset.localPath) : asset.localPath;
          const load = options.loadMeshObject ?? defaultLoadMesh;
          meshJobs.push(
            load(url, asset)
              .then((obj) => {
                fitMeshToSize(obj, size, material, getBoolean(inst, 'CastShadow') ?? true);
                holder.add(obj);
                count(inst, 'rendered');
                if (!report.shapesUsed.includes('MeshPart(local)')) report.shapesUsed.push('MeshPart(local)');
                report.localMeshesLoaded++;
              })
              .catch((err: unknown) => {
                warn('mesh-load-failed', inst.id,
                  `local mesh '${asset.localPath}' failed to load (${err instanceof Error ? err.message : String(err)}); colored box placeholder shown`);
                const box = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), material);
                box.castShadow = getBoolean(inst, 'CastShadow') ?? true;
                box.receiveShadow = true;
                holder.add(box);
                count(inst, 'fallback');
                if (!report.shapesUsed.includes('MeshPart(placeholder)')) report.shapesUsed.push('MeshPart(placeholder)');
              }),
          );
          continue;
        }
        warn('mesh-placeholder', inst.id,
          `MeshPart '${inst.name}' has no local mesh asset (${meshId ?? 'no MeshId'}); colored box placeholder shown`);
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), material);
        mesh.castShadow = getBoolean(inst, 'CastShadow') ?? true;
        mesh.receiveShadow = true;
        placeMesh(inst, mesh, size);
        count(inst, 'fallback');
        if (!report.shapesUsed.includes('MeshPart(placeholder)')) report.shapesUsed.push('MeshPart(placeholder)');
        continue;
      }

      const shape = FALLBACK_BOX_CLASSES.has(inst.className) ? 'FallbackBox' : shapeForInstance(inst);
      const { geometry, kind, warning } = geometryForShape(
        shape === 'FallbackBox' ? '__fallback__' : shape, size);
      if (FALLBACK_BOX_CLASSES.has(inst.className)) {
        warn('fallback-box', inst.id, `${inst.className} '${inst.name}' rendered as fallback box`);
      } else if (warning) {
        warn(kind === 'CornerWedgeFallback' ? 'cornerwedge-fallback' : 'fallback-box', inst.id, warning);
      }
      if (!report.shapesUsed.includes(kind)) report.shapesUsed.push(kind);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = getBoolean(inst, 'CastShadow') ?? true;
      mesh.receiveShadow = true;
      placeMesh(inst, mesh, size);
      count(inst, kind === 'CornerWedgeFallback' || kind === 'FallbackBox' ? 'fallback' : 'rendered');
      continue;
    }

    // Everything else: counted, never silent.
    count(inst, 'nonRendered');
    if (CUT_LIST_NON_RENDERED.has(inst.className)) {
      warn('unsupported-class', inst.id, `${inst.className} '${inst.name}' is cut in v1; counted, not rendered`);
    } else if (!NON_RENDERED_KNOWN.has(inst.className)) {
      warn('unknown-class', inst.id, `unknown class ${inst.className} '${inst.name}'; counted, not rendered`);
    }
  }

  const terrainData = (bundle.terrainProxy ?? null) as TerrainProxyData | null;
  if (hasTerrainInstance || terrainData) {
    scene.add(terrainProxyMesh(terrainData));
    if (!hasTerrainInstance) {
      warn('terrain-proxy', null, 'terrainProxy data rendered as ground plane/grid proxy');
    }
  }

  if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-10, 0, -10), new THREE.Vector3(10, 10, 10));

  return {
    scene,
    report,
    bounds,
    objectsById,
    ready: Promise.all(meshJobs).then(() => undefined),
  };
}

/** Dispose geometries/materials/textures under a scene graph. */
export function disposeScene(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
      obj.geometry?.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        for (const value of Object.values(m)) {
          if (value instanceof THREE.Texture) value.dispose();
        }
        m.dispose();
      }
    }
  });
}

/**
 * Terapkan dirty entries Luau ke proxy Three (T08): CFrame ->
 * position/quaternion, Size -> scale relatif baseSize, Color/
 * Transparency -> material, Destroy -> hapus object, part runtime
 * baru -> box proxy. Character part dilewati (avatar mesh T05).
 * Mengembalikan jumlah entry yang benar-benar diterapkan.
 */
export function applyDirtyToScene(
  scene: THREE.Scene,
  objectsById: Map<string, THREE.Object3D>,
  entries: readonly DirtyEntry[],
): number {
    
    let applied = 0;
    for (const entry of entries) {
      // Entry GUI (T09) dirender DOM, bukan box proxy Three.
      if (entry.gui || entry.characterPart || entry.className === 'Humanoid') continue;
      let obj = objectsById.get(entry.id);
      if (entry.destroyed) {
        if (obj) {
          obj.removeFromParent();
          disposeScene(obj);
          objectsById.delete(entry.id);
          applied++;
        }
        continue;
      }
      // Merge per-property (Dot PR#9 loop 2 B1): props entry
      // membawa nilai penuh konteks asal, tapi hanya key di
      // `changed` yang boleh menimpa mesh — Color client saja
      // tidak boleh mengembalikan posisi server. Mesh baru
      // di-seed dari props penuh (entry Parent part runtime).
      const changed = entry.changed ? new Set(entry.changed) : null;
      const isNew = !obj;
      const applies = (key: string) =>
        changed === null || changed.has(key) || isNew;
      if (!obj) {
        const size = entry.props.Size ?? [2, 2, 2];
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(size[0], size[1], size[2]),
          new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0 }),
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = entry.name;
        mesh.userData.instanceId = entry.id;
        mesh.userData.baseSize = new THREE.Vector3(size[0], size[1], size[2]);
        scene.add(mesh);
        objectsById.set(entry.id, mesh);
        obj = mesh;
      }
      const { CFrame, Size, Color, Transparency } = entry.props;
      if (CFrame && applies('CFrame')) {
        const matrix = cframeToMatrix4({
          position: CFrame.position, rotation: CFrame.rotation,
        });
        const scale = obj.scale.clone();
        matrix.decompose(obj.position, obj.quaternion, new THREE.Vector3());
        obj.scale.copy(scale);
      }
      if (Size && applies('Size')) {
        const base = obj.userData.baseSize as THREE.Vector3 | undefined;
        if (base && base.x > 0 && base.y > 0 && base.z > 0) {
          obj.scale.set(Size[0] / base.x, Size[1] / base.y, Size[2] / base.z);
        }
      }
      if (
        (Color !== undefined && applies('Color')) ||
        (Transparency !== undefined && applies('Transparency'))
      ) {
        obj.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return;
          const mat = child.material as THREE.MeshStandardMaterial;
          if (!mat || !('color' in mat)) return;
          if (Color && applies('Color')) {
            mat.color.setRGB(Color[0], Color[1], Color[2], THREE.SRGBColorSpace);
            if (mat.emissiveIntensity > 0) mat.emissive.copy(mat.color);
          }
          if (Transparency !== undefined && applies('Transparency')) {
            mat.opacity = THREE.MathUtils.clamp(1 - Transparency, 0, 1);
            mat.transparent = mat.opacity < 1;
          }
          mat.needsUpdate = true;
        });
      }
      applied++;
    }
    return applied;
  }
