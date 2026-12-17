import * as THREE from 'three';
import type { BundleAsset, BundleInstance } from '../bundle/validateBundle';
import { isLocalAssetPath, isLocalMeshPath } from '../bundle/localAssets';
import type { DirtyEntry } from '../luau/DataModel';
import type { LoadDecalImage } from './decal';
import { cornerWedgeGeometry, triangleCount, wedgeGeometry } from './geometry';
import { LocalMeshCache, MeshOverBudgetError, disposeMeshTexture, releaseMeshObject } from './localMeshLoader';
import { materialForInstance } from './materials';
import { shadowCasterAllowed, shadowCasterClass, type QualityTier } from './quality';
import { attachMaterialTiling, materialTiling } from './tiling';
import { cframeToMatrix4, getCFrame } from './typed';

export const DATA_MESH_CLASSES = new Set(['DataModelMesh', 'BevelMesh', 'SpecialMesh', 'BlockMesh', 'CylinderMesh']);
const LIMITS = { low: [15_000, 50_000], standard: [50_000, 200_000], desktop: [100_000, 500_000] } as const;
const PRECISE_MULTIPLIER = 1.25;
/**
 * Plafon admission cache/loader: budget efektif per mesh terbesar yang
 * bisa dirender tier+fidelity mana pun (desktop Precise = 125.000),
 * bukan budget Automatic desktop (100.000). Mesh 100–125k ditahan agar
 * sync() yang memutuskan per tier/RenderFidelity (Automatic desktop
 * placeholder over-budget, Precise desktop rendered) dan ganti
 * fidelity/tier mengevaluasi ulang tanpa reload; di atas plafon ini
 * tidak ada kombinasi yang bisa merendernya, jadi ditolak saat load.
 */
export const MESH_ADMISSION_TRIANGLE_LIMIT = Math.floor(LIMITS.desktop[0] * PRECISE_MULTIPLIER);
type Bucket = 'rendered' | 'fallback' | 'nonRendered';
type Vec = [number, number, number];
interface Node extends BundleInstance { properties: Record<string, unknown>; }
interface Target {
  /** Parent visual, tanpa inheritance Size non-uniform dari handle. */
  anchor: THREE.Object3D | null;
  supported: boolean;
  template?: boolean;
  detached?: boolean;
  accessoryId?: string;
  /** Pending/diganti: slot lama jangan diterbitkan ke holder baru. */
  pending?: boolean;
}
interface Hooks {
  scene: THREE.Scene;
  partClasses: ReadonlySet<string>;
  target(id: string): Target;
  hideBase(id: string, hide: boolean): void;
  removeBase(id: string): void;
  restoreAccount(node: BundleInstance): void;
  account(node: BundleInstance, bucket: Bucket | null, shape?: string): void;
  warning(id: string, code?: string): void;
  changed(): void;
  resolve?: (path: string) => string;
  loadMesh?: (url: string, asset: BundleAsset) => Promise<THREE.Object3D>;
  loadImage: LoadDecalImage;
}
interface Load {
  key: string;
  cancel?: () => void;
  failed?: string;
  settled: boolean;
  object?: THREE.Object3D;
  texture?: THREE.Texture;
  triangles: number;
  dims?: THREE.Vector3;
  center?: THREE.Vector3;
  originalMaterials?: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;
  overrides?: Map<THREE.Material, THREE.MeshStandardMaterial>;
}
interface Visual {
  part: Node;
  mesh?: Node;
  target: Target;
  root: THREE.Group;
  fit: THREE.Group;
  body?: THREE.Object3D;
  primitive?: THREE.Mesh;
  primitiveType?: string;
  material?: THREE.MeshStandardMaterial;
  materialKey?: string;
  load?: Load;
  refresh: boolean;
  lastAnchor: THREE.Object3D | null;
  primitiveMap?: THREE.MeshStandardMaterial;
}
const partKeys = ['CFrame', 'Size', 'Color', 'Transparency', 'LocalTransparencyModifier', 'Material', 'CastShadow'] as const;
const meshKeys = ['MeshId', 'TextureID', 'TextureId', 'DoubleSided', 'CollisionFidelity', 'RenderFidelity', 'MeshType', 'Scale', 'Offset', 'VertexColor', 'Bevel', 'Bulge'] as const;
const vecKeys = new Set(['Size', 'Scale', 'Offset', 'VertexColor', 'Color']);
const enumKeys = new Set(['Material', 'CollisionFidelity', 'RenderFidelity', 'MeshType']);
const dirtyPartKeys: ReadonlySet<string> = new Set([...partKeys, ...meshKeys]);
const v3 = (v: unknown, fallback: Vec): Vec => {
  const raw = (v as { value?: unknown } | undefined)?.value;
  return fallback.map((f, i) => Array.isArray(raw) && Number.isFinite(raw[i]) ? THREE.MathUtils.clamp(raw[i], -1e5, 1e5) : f) as Vec;
};
const str = (n: Node, key: string) => typeof n.properties[key] === 'string' ? n.properties[key] as string : '';
const en = (n: Node, key: string, fallback: string) => (n.properties[key] as { value?: { name?: string } } | undefined)?.value?.name ?? fallback;
const bevel = (n: Node) => Number(n.properties.Bevel) > 0 || Number(n.properties.Bulge) > 0;

/** Primitif unit; muka convex diorientasikan ke luar, UV lokal per muka. */
function polyhedron(points: Vec[], faces: number[][]): THREE.BufferGeometry {
  const vs = points.map((p) => new THREE.Vector3(...p));
  const center = vs.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(vs.length);
  const positions: number[] = [], uvs: number[] = [];
  for (const list of faces) {
    const vertices = list.map((i) => vs[i]!);
    const a = vertices[0]!;
    const axis = vertices[1]!.clone().sub(a).normalize();
    const normal = axis.clone().cross(vertices[2]!.clone().sub(a)).normalize();
    const up = normal.clone().cross(axis);
    const uv = vertices.map((p) => { const rel = p.clone().sub(a); return [rel.dot(axis), rel.dot(up)]; });
    const lo = [0, 1].map((i) => Math.min(...uv.map((c) => c[i]!)));
    const hi = [0, 1].map((i) => Math.max(...uv.map((c) => c[i]!)));
    for (let i = 1; i < vertices.length - 1; i++) {
      for (const k of normal.dot(center.clone().sub(a)) > 0 ? [0, i + 1, i] : [0, i, i + 1]) {
        positions.push(...vertices[k]!.toArray());
        uvs.push(...uv[k]!.map((c, j) => (c - lo[j]!) / (hi[j]! - lo[j]! || 1)));
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}
const corners: Vec[] = [[-.5,-.5,-.5],[.5,-.5,-.5],[.5,-.5,.5],[-.5,-.5,.5]];
const primitiveNames = new Set(['Head','Torso','Wedge','Sphere','Cylinder','Brick','Prism','Pyramid','ParallelRamp','RightAngleRamp','CornerWedge']);
function geometry(type: string): THREE.BufferGeometry {
  const unit = new THREE.Vector3(1, 1, 1);
  switch (type) {
    case 'Head': return new THREE.CylinderGeometry(.5, .46, 1, 16, 1);
    case 'Sphere': return new THREE.SphereGeometry(.5, 16, 12);
    case 'Cylinder': return new THREE.CylinderGeometry(.5, .5, 1, 16, 1);
    case 'Wedge': return wedgeGeometry(unit);
    case 'CornerWedge': return cornerWedgeGeometry(unit);
    case 'Prism': return polyhedron([...corners, [0,.5,-.5], [0,.5,.5]], [[0,1,2,3],[0,1,4],[3,2,5],[0,3,5,4],[1,2,5,4]]);
    case 'Pyramid': return polyhedron([...corners, [0,.5,0]], [[0,1,2,3],[0,1,4],[1,2,4],[2,3,4],[3,0,4]]);
    case 'ParallelRamp': return polyhedron([...corners, [.5,.5,-.5],[.5,.5,.5],[-.5,0,-.5],[-.5,0,.5]], [[0,1,2,3],[0,1,4,6],[3,2,5,7],[0,3,7,6],[1,2,5,4],[6,4,5,7]]);
    case 'RightAngleRamp': return polyhedron([...corners, [.5,.5,-.5],[.5,.5,.5]], [[0,1,2,3],[0,1,4],[3,2,5],[1,2,5,4],[0,3,5,4]]);
    default: return new THREE.BoxGeometry(1, 1, 1);
  }
}

/** Lifecycle visual terpisah dari collider dan batch part; satu slot per BasePart. */
export class LocalMeshes {
  private nodes = new Map<string, Node>();
  private meshParts = new Set<string>();
  private children = new Set<string>();
  private dead = new Set<string>();
  private managed = new Set<string>();
  private visuals = new Map<string, Visual>();
  private assets = new Map<string, BundleAsset>();
  private workspace: string | undefined;
  private cache = new LocalMeshCache(MESH_ADMISSION_TRIANGLE_LIMIT);
  private disposed = false;
  readonly jobs = new Set<Promise<void>>();
  private current = { localMeshesLoaded: 0, localMeshTriangles: 0, placeholders: 0, primitives: 0 };

  constructor(bundle: { instances: readonly BundleInstance[]; assets: readonly BundleAsset[] }, private tier: QualityTier, private readonly hooks: Hooks) {
    this.assets = new Map(bundle.assets.map((a) => [a.assetId, a]));
    this.workspace = bundle.instances.find((n) => n.className === 'Workspace')?.id;
    for (const inst of bundle.instances) this.seed(inst);
  }
  private seed(inst: BundleInstance): Node {
    const node = { ...inst, properties: { ...inst.properties } };
    this.nodes.set(node.id, node);
    if (node.className === 'MeshPart') this.meshParts.add(node.id);
    if (DATA_MESH_CLASSES.has(node.className)) this.children.add(node.id);
    return node;
  }
  stats() { return { ...this.current }; }
  setTier(tier: QualityTier): void { if (tier !== this.tier) { this.tier = tier; this.sync(); } }

  applyDirty(entries: readonly DirtyEntry[]): void {
    let sync = false;
    const destroyed = new Set<string>();
    for (const entry of entries) {
      const { id, className, changed } = entry;
      if (entry.destroyed) { if (this.nodes.has(id)) destroyed.add(id); else this.dead.add(id); continue; }
      if (this.dead.has(id)) continue;
      const prev = this.nodes.get(id);
      const node = prev ?? this.seed(entry);
      const all = !prev || !changed;
      const applies = (key: string) => all || changed.includes(key);
      if (applies('Name')) node.name = entry.name;
      if (applies('Parent') && (!prev || node.parentId !== entry.parentId)) { node.parentId = entry.parentId; sync = true; }
      if (className === 'Accessory' || className === 'Humanoid') sync = true; // holder bisa diganti atau dipindah
      if (!this.hooks.partClasses.has(className) && !DATA_MESH_CLASSES.has(className)) continue;
      const props = entry.props;
      for (const key of [...partKeys, ...meshKeys]) {
        const mesh = (meshKeys as readonly string[]).includes(key);
        if (mesh && className !== 'MeshPart' && !DATA_MESH_CLASSES.has(className)) continue;
        const value = mesh ? props.Mesh?.[key as keyof NonNullable<typeof props.Mesh>] : props[key as typeof partKeys[number]];
        if (value === undefined || (!applies(key) && !(key === 'TextureID' && applies('TextureId')))) continue;
        node.properties[key] = vecKeys.has(key) ? { $type: key === 'Color' ? 'Color3' : 'Vector3', value }
          : enumKeys.has(key) ? { $type: 'Enum', value: { name: value } }
          : key === 'CFrame' ? { $type: 'CFrame', value } : value;
      }
      if (applies('Parent') || all || changed.some((key) => dirtyPartKeys.has(key))) {
        if (className === 'MeshPart' || this.children.has(id) || this.visuals.has(id)) sync = true;
        const visual = this.visuals.get(DATA_MESH_CLASSES.has(className) ? node.parentId ?? '' : id);
        if (visual) visual.refresh = true;
      }
    }
    if (destroyed.size) {
      // Status sesudah semua Parent akhir diketahui: anak yang diselamatkan
      // di batch yang sama tidak ikut terhapus bersama parent lamanya.
      const memo = new Map([...destroyed].map((id) => [id, true]));
      for (const id of this.nodes.keys()) {
        const chain = new Set<string>();
        let walk: string | null = id;
        while (walk !== null && !memo.has(walk) && !chain.has(walk)) {
          chain.add(walk); walk = this.nodes.get(walk)?.parentId ?? null;
        }
        for (const next of chain) memo.set(next, walk !== null && memo.get(walk) === true);
      }
      for (const [id, gone] of memo) if (gone) {
        const node = this.nodes.get(id);
        if (node && (this.meshParts.has(id) || this.children.has(id) || this.managed.has(id))) {
          this.hooks.account(node, null);
          if (!this.children.has(id)) this.hooks.removeBase(id);
        } else if (node?.className === 'Accessory' && [...this.visuals.values()].some((v) => v.target.accessoryId === id)) {
          this.hooks.account(node, null);
        }
        this.dead.add(id); this.nodes.delete(id); this.meshParts.delete(id); this.children.delete(id); this.managed.delete(id);
        this.hooks.warning(id);
      }
      sync = true;
    }
    if (sync) this.sync();
  }

  private inWorkspace(node: Node): boolean {
    const seen = new Set<string>();
    let cursor: Node | undefined = node;
    while (cursor) {
      if (cursor.id === this.workspace) return true;
      if (seen.has(cursor.id)) return false;
      seen.add(cursor.id);
      if (!cursor.parentId) return !this.workspace;
      cursor = this.nodes.get(cursor.parentId);
    }
    return !this.workspace;
  }

  private asset(id: string, kind: 'mesh' | 'image'): { url: string; asset: BundleAsset } | undefined {
    const asset = this.assets.get(id);
    if (!asset || asset.placeholder || (asset.kind !== undefined && asset.kind !== kind)) return;
    const valid = kind === 'mesh' ? isLocalMeshPath : isLocalAssetPath;
    if (!valid(asset.localPath)) return;
    const url = this.hooks.resolve?.(asset.localPath) ?? asset.localPath;
    if (valid(url)) return { url, asset };
  }

  private dropLoad(visual: Visual): void {
    const load = visual.load;
    delete visual.load;
    if (!load) return;
    load.cancel?.();
    if (load.object) {
      if (visual.body === load.object) delete visual.body;
      for (const [node, material] of load.originalMaterials ?? []) node.material = material;
      for (const material of load.overrides?.values() ?? []) material.dispose();
      releaseMeshObject(load.object);
    }
    if (load.texture) disposeMeshTexture(load.texture);
  }

  private start(visual: Visual, key: string, isFile: boolean, meshId: string, imageId: string): Load {
    this.dropLoad(visual);
    const load: Load = { key, settled: false, triangles: 0 };
    visual.load = load;
    const mesh = isFile ? this.asset(meshId, 'mesh') : undefined;
    const image = imageId ? this.asset(imageId, 'image') : undefined;
    if (isFile && !mesh) { load.failed = 'mesh-placeholder'; return load; }
    if (imageId && !image) { load.failed = 'mesh-texture-placeholder'; if (isFile) return load; }
    if (!mesh && !image) { load.settled = true; return load; }
    const controller = new AbortController();
    let resolve!: () => void;
    const job = new Promise<void>((done) => { resolve = done; });
    this.jobs.add(job);
    load.cancel = () => { controller.abort(); this.jobs.delete(job); resolve(); };
    const active = () => !this.disposed && visual.load === load && !controller.signal.aborted;
    let left = Number(!!mesh) + Number(!!image);
    const done = () => {
      if (--left > 0) return;
      load.settled = true;
      delete load.cancel; this.jobs.delete(job); resolve();
      visual.refresh = true;
      this.sync();
    };
    const fail = (code: string) => {
      if (!active()) return;
      this.dropLoad(visual);
      visual.load = { key, settled: true, triangles: 0, failed: code };
      visual.refresh = true; this.sync();
    };
    if (mesh) void Promise.resolve().then(() => {
      if (!active()) return undefined;
      return this.hooks.loadMesh ? this.hooks.loadMesh(mesh.url, mesh.asset) : this.cache.load(mesh.url);
    }).then((object) => {
      if (!object) return;
      if (!active()) { releaseMeshObject(object); return; }
      load.object = object;
      const tris = triangleCount(object);
      if (tris > MESH_ADMISSION_TRIANGLE_LIMIT) { fail('mesh-over-budget'); return; }
      if (!tris) { fail('mesh-load-failed'); return; }
      const box = new THREE.Box3().setFromObject(object);
      load.center = box.getCenter(new THREE.Vector3());
      load.dims = box.getSize(new THREE.Vector3());
      if (![...load.center.toArray(), ...load.dims.toArray()].every(Number.isFinite)) { fail('mesh-load-failed'); return; }
      load.triangles = tris;
      done();
    }).catch((error: unknown) => fail(error instanceof MeshOverBudgetError ? 'mesh-over-budget' : 'mesh-load-failed'));
    if (image) void Promise.resolve().then(() => active() ? this.hooks.loadImage(image.url, controller.signal) : undefined).then((texture) => {
      if (!texture) return;
      if (!active()) { disposeMeshTexture(texture); return; }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
      load.texture = texture;
      done();
    }).catch(() => fail('mesh-texture-load-failed'));
    return load;
  }

  private unmount(visual: Visual): void {
    this.dropLoad(visual);
    visual.root.removeFromParent();
    visual.primitive?.geometry.dispose();
    visual.material?.dispose();
    visual.primitiveMap?.dispose();
    this.hooks.hideBase(visual.part.id, false);
  }

  sync(): void {
    if (this.disposed) return;
    const winners = new Map<string, Node>();
    for (const id of this.children) {
      const child = this.nodes.get(id)!;
      const part = child.parentId ? this.nodes.get(child.parentId) : undefined;
      const target = part && this.hooks.target(part.id);
      const code = !part || !target || !this.hooks.partClasses.has(part.className) ? 'mesh-invalid-parent'
        : !target.template && !this.inWorkspace(child) ? 'mesh-outside-workspace'
        : !target.supported ? 'mesh-rig-limb-unsupported'
        : child.className === 'DataModelMesh' || child.className === 'BevelMesh' ? 'mesh-abstract-class'
        : winners.has(part.id) ? 'mesh-duplicate' : null;
      if (code) { this.hooks.account(child, 'nonRendered'); this.hooks.warning(id, code); }
      else winners.set(part!.id, child);
    }
    const ids = new Set([...this.meshParts, ...winners.keys()]);
    for (const [id, visual] of this.visuals) if (!ids.has(id)) {
      this.unmount(visual); this.visuals.delete(id);
      if (this.nodes.has(id)) {
        if (visual.target.template || this.inWorkspace(visual.part)) this.hooks.restoreAccount(visual.part);
        else { this.hooks.account(visual.part, 'nonRendered'); this.hooks.hideBase(id, true); }
      }
      const accessory = this.nodes.get(visual.target.accessoryId ?? '');
      if (accessory) this.hooks.restoreAccount(accessory);
      this.hooks.warning(id);
    }
    let used = 0, loaded = 0, placeholders = 0, primitives = 0;
    const [limit, cap] = LIMITS[this.tier];
    // Id final, bukan urutan settle async: hasil stabil lintas reload.
    for (const id of [...ids].sort()) {
      const part = this.nodes.get(id)!;
      const mesh = winners.get(id);
      const target = this.hooks.target(id);
      let visual = this.visuals.get(id);
      const inside = target.template || this.inWorkspace(part);
      this.managed.add(id);
      if (!inside || !target.supported || target.pending) {
        if (visual) {
          this.unmount(visual); this.visuals.delete(id);
          const accessory = this.nodes.get(visual.target.accessoryId ?? '');
          if (accessory) this.hooks.account(accessory, 'nonRendered');
        }
        if (target.supported || !inside || target.pending) {
          this.hooks.account(part, 'nonRendered'); this.hooks.warning(id, 'mesh-outside-workspace');
          this.hooks.hideBase(id, true);
        } else this.hooks.restoreAccount(part);
        continue; // anggota rig prosedural bukan slot mesh lokal
      }
      if (!visual) {
        const root = new THREE.Group(), fit = new THREE.Group();
        root.name = `__mesh:${id}`; root.userData.instanceId = id;
        root.add(fit);
        visual = { part, target, root, fit, refresh: true, lastAnchor: null };
        this.visuals.set(id, visual);
      }
      if (visual.mesh !== mesh || visual.lastAnchor !== target.anchor || visual.target.detached !== target.detached) visual.refresh = true;
      if (visual.lastAnchor && visual.lastAnchor !== target.anchor && visual.target.accessoryId) this.dropLoad(visual);
      const oldAccessory = visual.target.accessoryId;
      if (oldAccessory && oldAccessory !== target.accessoryId && this.nodes.has(oldAccessory)) {
        this.hooks.account(this.nodes.get(oldAccessory)!, 'nonRendered');
      }
      if (mesh) visual.mesh = mesh; else delete visual.mesh;
      visual.target = target;
      visual.lastAnchor = target.anchor;
      this.hooks.hideBase(id, true);
      const spec = mesh ?? part;
      const type = mesh ? (mesh.className === 'BlockMesh' ? 'Brick' : mesh.className === 'CylinderMesh' ? 'Cylinder' : en(mesh, 'MeshType', 'Head')) : 'FileMesh';
      const file = type === 'FileMesh';
      const meshId = file ? str(spec, 'MeshId') : '';
      const imageId = mesh ? str(spec, 'TextureId') : (typeof spec.properties.TextureID === 'string' ? str(spec, 'TextureID') : str(spec, 'TextureId'));
      const double = part.properties.DoubleSided === true;
      const key = JSON.stringify([spec.id, file, meshId, imageId, double]);
      const load = visual.load?.key === key ? visual.load : this.start(visual, key, file, meshId, imageId);
      const fidelity = en(part, 'RenderFidelity', 'Automatic');
      const budget = Math.floor(limit * (fidelity === 'Performance' ? .5 : fidelity === 'Precise' ? PRECISE_MULTIPLIER : 1));
      const local = file && load.settled && !!load.object;
      const code = load.failed ?? (!load.settled ? 'mesh-loading'
        : local && load.triangles > budget ? 'mesh-over-budget'
        : local && used + load.triangles > cap ? 'mesh-tier-cap'
        : mesh && bevel(mesh) ? 'mesh-bevel-bulge-proxy'
        : !file && !primitiveNames.has(type) ? 'mesh-primitive-unknown' : undefined);
      const showLocal = local && !code && !target.detached;
      const shape = mesh ? `${mesh.className}${mesh.className === 'SpecialMesh' ? `(${type})` : ''}` : 'MeshPart(local)';
      const label = file && !showLocal ? (mesh ? 'SpecialMesh(placeholder)' : 'MeshPart(placeholder)') : shape;
      if (showLocal) { used += load.triangles; loaded++; }
      else if (file && !target.detached) placeholders++;
      else if (!target.detached) primitives++;
      const bucket = code ? 'fallback' : 'rendered';
      this.hooks.account(part, target.detached ? 'nonRendered' : bucket, target.detached ? undefined : label);
      if (mesh) this.hooks.account(mesh, target.detached ? 'nonRendered' : bucket, target.detached ? undefined : label);
      const accessory = target.accessoryId && this.nodes.get(target.accessoryId);
      if (accessory) this.hooks.account(accessory, target.detached ? 'nonRendered' : bucket);
      this.hooks.warning(spec.id, code);
      if (mesh) this.hooks.warning(part.id);
      this.display(visual, showLocal ? load.object : undefined, file ? 'Brick' : type, load, double, file);
    }
    this.current = { localMeshesLoaded: loaded, localMeshTriangles: used, placeholders, primitives };
    this.hooks.changed();
  }

  private display(visual: Visual, object: THREE.Object3D | undefined, type: string, load: Load, double: boolean, file: boolean): void {
    const { part, mesh, root, fit, target } = visual;
    const anchor = target.anchor;
    // Holder aksesori ikut pivot rig. Part biasa memakai CFrame sendiri,
    // tanpa skala dari proxy/batch, supaya Offset tetap dalam stud.
    const accessory = anchor?.userData.accessoryId;
    // Holder MeshPart hanya handle transformasi: skala dirty-nya
    // Size/baseSize, sedangkan fit registry sudah absolut dalam
    // stud. Root di scene + pose anchor menghindari distorsi
    // non-uniform ganda saat Size berubah.
    const parent = accessory ? anchor! : this.hooks.scene;
    if (root.parent !== parent) parent.add(root);
    if (accessory) {
      root.position.set(0, 0, 0); root.quaternion.identity();
      root.scale.set(1 / (anchor!.scale.x || 1), 1 / (anchor!.scale.y || 1), 1 / (anchor!.scale.z || 1));
    } else {
      root.scale.setScalar(1);
      const cf = getCFrame(part, 'CFrame');
      if (anchor) { root.position.copy(anchor.position); root.quaternion.copy(anchor.quaternion); }
      else if (cf) cframeToMatrix4(cf).decompose(root.position, root.quaternion, new THREE.Vector3());
    }
    if (!object && visual.primitiveType !== type) {
      visual.primitive?.removeFromParent(); visual.primitive?.geometry.dispose();
      visual.primitive = new THREE.Mesh(geometry(type), []);
      visual.primitiveType = type;
      visual.refresh = true;
    }
    const body = object ?? visual.primitive!;
    if (visual.body !== body) {
      visual.body?.removeFromParent();
      fit.add(body); visual.body = body;
      visual.refresh = true;
    }
    // Tier bisa berubah tanpa menyentuh material/fit.
    if (!visual.refresh) {
      body.traverse((node) => { if (node instanceof THREE.Mesh) node.castShadow = shadowCasterAllowed(node.userData.shadowCasterClass, this.tier); });
      return;
    }
    visual.refresh = false;
    const size = new THREE.Vector3(...v3(part.properties.Size, part.className === 'MeshPart' ? [4, 1.2, 2] : [2, 2, 2]));
    if (mesh) size.multiply(new THREE.Vector3(...v3(mesh.properties.Scale, [1, 1, 1])));
    size.set(...size.toArray().map((n) => Math.sign(n || 1) * Math.max(.0001, Math.abs(n))) as Vec);
    fit.position.set(...v3(mesh?.properties.Offset, [0, 0, 0]));
    fit.scale.copy(size);
    if (object && load.dims && load.center) {
      fit.scale.set(...size.toArray().map((n, i) => load.dims!.getComponent(i) > 0 ? n / load.dims!.getComponent(i) : 1) as Vec);
      if (!mesh) {
        const ratios = fit.scale.toArray().filter((_, i) => load.dims!.getComponent(i) > 0);
        fit.scale.setScalar(ratios.length ? Math.min(...ratios) : 1);
      }
      fit.position.sub(load.center.clone().multiply(fit.scale));
    }
    const materialKey = JSON.stringify([part.properties.Color, part.properties.BrickColor, part.properties.Material, part.properties.Transparency, part.properties.LocalTransparencyModifier, part.properties.Reflectance, mesh?.properties.VertexColor, double, !!object, load.texture?.uuid]);
    if (visual.materialKey !== materialKey || !visual.material) {
      const { material } = materialForInstance(part);
      const tint = new THREE.Color().setRGB(...v3(mesh?.properties.VertexColor, [1, 1, 1]).map((n) => Math.max(0, n)) as Vec);
      material.color.multiply(tint);
      if (material.userData.colorPolicy?.emissiveMode === 'follow-color') material.emissive.multiply(tint);
      material.side = double ? THREE.DoubleSide : THREE.FrontSide;
      const tiling = materialTiling(material);
      if (tiling) attachMaterialTiling(material, { ...tiling, size, studsPerTile: 0 });
      visual.material?.dispose(); visual.material = material; visual.materialKey = materialKey;
    }
    const mat = visual.material;
    const caster = shadowCasterClass(part.properties.CastShadow !== false, mat.opacity, size.length());
    // Pertahankan peta glTF internal saat tidak ada TextureID override.
    // Satu material per map agar multi-material OBJ/glTF tidak kehilangan grup.
    body.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) { if (node instanceof THREE.Line || node instanceof THREE.Points) node.visible = false; return; }
      node.userData.meshRegistryOwned = true;
      node.userData.shadowCasterClass = caster;
      node.castShadow = shadowCasterAllowed(caster, this.tier);
      node.receiveShadow = true;
    });
    // Peta internal glTF dipertahankan kecuali TextureID override.
    // Material sumber dipasang kembali sebelum release graph milik loader.
    const mapped = (override: THREE.MeshStandardMaterial, map: THREE.Texture, vertexColors = false) => {
      override.copy(mat);
      override.map = map;
      override.vertexColors = vertexColors;
      const { mapMeanLinear } = mat.userData.colorPolicy ?? {};
      if (mapMeanLinear) override.color.multiplyScalar(mapMeanLinear);
      override.needsUpdate = true;
      return override;
    };
    if (!object) {
      const texture = !file && load.settled ? load.texture : undefined;
      if (visual.primitive) visual.primitive.material = texture
        ? mapped(visual.primitiveMap ??= new THREE.MeshStandardMaterial(), texture) : mat;
      return;
    }
    const originals = load.originalMaterials ??= new Map();
    const overrides = load.overrides ??= new Map();
    const replace = (source: THREE.Material) => {
      const map = load.texture ?? (source as THREE.MeshStandardMaterial).map;
      if (!map && !source.vertexColors) return mat;
      const override = overrides.get(source) ?? new THREE.MeshStandardMaterial();
      overrides.set(source, override);
      if (map) return mapped(override, map, source.vertexColors);
      override.copy(mat); override.vertexColors = true; override.needsUpdate = true;
      return override;
    };
    body.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      if (!originals.has(node)) originals.set(node, node.material);
      const source = originals.get(node)!;
      node.material = Array.isArray(source) ? source.map(replace) : replace(source);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const visual of this.visuals.values()) this.unmount(visual);
    this.visuals.clear(); this.cache.clear();
  }
}
