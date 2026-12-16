import * as THREE from 'three';
import { waitForShot } from '../character/shotQueue';
import type { DirtyEntry } from '../luau/DataModel';
import type { BundleInstance } from '../bundle/validateBundle';
import { getColor3, getEnumName, getNumber, prop } from './typed';
import { surfaceFace } from './worldGui';

export const MAX_DECAL_PLANES = 64;
export const MAX_CACHED_DECAL_TEXTURES = 32;
export const MAX_CACHED_DECAL_BYTES = 32 * 1024 * 1024;
export type DecalLayers = { enabled: boolean; subtree?: ReadonlySet<string> | undefined };
export type LoadDecalImage = (url: string, signal: AbortSignal) => Promise<THREE.Texture>;
export const loadDecalImage: LoadDecalImage = async (url, signal) => {
  const response = await fetch(new URL(url, location.href), { mode: 'same-origin', redirect: 'error', signal });
  if (!response.ok) throw new Error('Gambar lokal tidak tersedia');
  // ImageBitmap tidak mengikuti Texture.flipY saat upload WebGL.
  const bitmap = await createImageBitmap(await response.blob(), { imageOrientation: 'flipY', premultiplyAlpha: 'none' });
  return new THREE.Texture(bitmap);
};

const finite = (n: number | undefined, fallback = 0) => n !== undefined && Number.isFinite(n) ? n : fallback;
export function decalUV(tiled: boolean, width: number, height: number, props: Props) {
  const u = finite(props.StudsPerTileU, 2), v = finite(props.StudsPerTileV, 2);
  const su = u > 0 ? u : 2, sv = v > 0 ? v : 2;
  return {
    repeatU: tiled ? finite(width / su, 1) : 1, repeatV: tiled ? finite(height / sv, 1) : 1,
    offsetU: tiled ? finite(finite(props.OffsetStudsU) / su) : 0,
    offsetV: tiled ? finite(finite(props.OffsetStudsV) / sv) : 0,
    rotation: THREE.MathUtils.degToRad(finite(props.Rotation) % 360),
    wrap: tiled ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping,
  };
}

const numberKeys = ['Transparency', 'ZIndex', 'Rotation', 'StudsPerTileU', 'StudsPerTileV', 'OffsetStudsU', 'OffsetStudsV'] as const;
type Props = Partial<Record<typeof numberKeys[number], number>> & { Texture?: string; Face?: string; Color3?: number[] };
interface Base { controller: AbortController; promise: Promise<THREE.Texture>; texture?: THREE.Texture; refs: number }
interface Variant { key: string; url: string; base: Base; promise: Promise<void>; texture?: THREE.Texture; refs: number }
interface State {
  id: string; parentId: string | null | undefined; tiled: boolean; props: Props;
  mesh?: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  variant?: Variant; failedUrl?: string; distance: number; url?: string;
  authored?: (warning: string | null) => void;
  warning: string | null;
  destroyed?: boolean;
}

export class DecalPlanes {
  readonly group = new THREE.Group();
  private readonly geometry = new THREE.PlaneGeometry();
  private readonly states = new Map<string, State>();
  private readonly bases = new Map<string, Base>();
  private readonly variants = new Map<string, Variant>();
  private readonly cache = new Map<string, Variant>();
  private readonly candidates: State[] = [];
  private readonly selected = new Set<State>();
  private readonly eye = new THREE.Vector3();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly dimensions: number[] = [0, 0, 0];
  private readonly normal = new THREE.Vector3();
  private readonly frustum = new THREE.Frustum();
  private readonly sphere = new THREE.Sphere();
  private readonly matrix = new THREE.Matrix4();
  private layers: DecalLayers = { enabled: true };
  private camera: THREE.Camera | undefined;
  private disposed = false;
  private warnings = 0;

  constructor(private readonly objects: ReadonlyMap<string, THREE.Object3D>,
    private readonly urls: ReadonlyMap<string, string>, private readonly loader = loadDecalImage,
    private readonly anisotropy = 1) {
    this.group.name = '__decalPlanes';
    // Group order: blend objek dunia, decal, lalu sign dunia.
    this.group.renderOrder = 1;
  }

  private parent(state: State) {
    const handle = state.parentId ? this.objects.get(state.parentId) : undefined;
    return handle?.userData.baseSize instanceof THREE.Vector3 ? handle : undefined;
  }

  seed(inst: BundleInstance, onFailure: (code: string | null) => void): string | null {
    const texture = prop(inst, 'Texture');
    const color = getColor3(inst, 'Color3');
    const props: Props = { Texture: typeof texture === 'string' ? texture : '', Face: getEnumName(inst, 'Face') ?? 'Front' };
    if (color) {
      const { r, g, b } = color.getRGB(new THREE.Color(), THREE.SRGBColorSpace);
      props.Color3 = [r, g, b];
    }
    for (const key of numberKeys) {
      const n = getNumber(inst, key);
      if (n !== null) props[key] = n;
    }
    const state: State = { id: inst.id, parentId: inst.parentId, tiled: inst.className === 'Texture', props, distance: 0, warning: null };
    this.states.set(state.id, state);
    const warning = this.reconcile(state);
    state.warning = warning;
    state.authored = onFailure;
    return warning;
  }

  dirty(entry: DirtyEntry): void {
    let state = this.states.get(entry.id);
    if (entry.destroyed) {
      if (state?.authored) {
        state.destroyed = true;
        this.syncState(state);
      } else if (state) { this.removeMesh(state); this.states.delete(entry.id); }
      return;
    }
    const fresh = !state || state.destroyed;
    const applies = (key: string) => fresh || !entry.changed || entry.changed.includes(key);
    const parentId = applies('Parent') ? entry.parentId : state?.parentId;
    const props = fresh ? {} : state!.props;
    for (const key of numberKeys) {
      const value = entry.props[key];
      if (applies(key) && value !== undefined) props[key] = value;
    }
    for (const key of ['Texture', 'Face'] as const) {
      const value = entry.props[key];
      if (applies(key) && value !== undefined) props[key] = value;
    }
    if (applies('Color3') && entry.props.Color3) props.Color3 = entry.props.Color3;
    if (!state) {
      state = { id: entry.id, parentId, tiled: entry.className === 'Texture', props, distance: 0, warning: null };
      this.states.set(entry.id, state);
    }
    state.parentId = parentId;
    state.props = props;
    if (state.destroyed) delete state.failedUrl;
    state.destroyed = false;
  }

  private syncState(state: State): void {
    const warning = this.reconcile(state);
    if (warning === state.warning) return;
    if (warning && warning !== 'destroyed') this.warnings++;
    state.warning = warning;
    state.authored?.(warning);
  }

  syncValidity(): void {
    for (const state of this.states.values()) this.syncState(state);
    this.refresh();
  }

  private reconcile(state: State): string | null {
    const url = this.urls.get(state.props.Texture ?? '');
    if (state.url !== url) {
      this.release(state);
      if (url) state.url = url; else delete state.url;
      delete state.failedUrl;
    }
    const parent = this.parent(state);
    const warning = state.destroyed ? 'destroyed' : !url ? 'decal-no-local-asset'
      : !parent || parent.userData.decalOutsideWorkspace ? 'decal-no-part-parent'
      : state.failedUrl === url ? 'decal-image-load-failed' : null;
    if (warning) { this.removeMesh(state); return warning; }
    const mesh = state.mesh ?? new THREE.Mesh(this.geometry, new THREE.MeshStandardMaterial({
      transparent: true, depthWrite: false, alphaTest: 0.005, roughness: 1, metalness: 0, fog: true,
    }));
    if (!state.mesh) {
      state.mesh = mesh; mesh.visible = false;
      mesh.receiveShadow = true; mesh.castShadow = false;
      this.group.add(mesh);
    }
    const [r = 1, g = 1, b = 1] = state.props.Color3 ?? [];
    mesh.material.color.setRGB(r, g, b, THREE.SRGBColorSpace);
    mesh.material.opacity = 1 - THREE.MathUtils.clamp(finite(state.props.Transparency), 0, 1);
    mesh.renderOrder = finite(state.props.ZIndex, 1);
    if (mesh.material.opacity <= 0) this.release(state);
    return null;
  }

  private acquire(state: State, width: number, height: number): void {
    const url = state.url!;
    const uv = decalUV(state.tiled, width, height, state.props);
    const key = JSON.stringify([url, uv]);
    if (state.variant?.key === key) return;
    // Ambil varian baru sebelum lepas yang lama agar gambar dasar tetap hidup.
    let variant = this.variants.get(key);
    if (!variant) {
      let base = this.bases.get(url);
      if (!base) {
        const controller = new AbortController();
        const created: Base = { controller, refs: 0, promise: Promise.resolve().then(() => {
          if (controller.signal.aborted) throw new Error('Load decal dibatalkan');
          return this.loader(url, controller.signal);
        }).then((texture) => {
          if (controller.signal.aborted) { this.disposeBase(texture); throw new Error('Load decal dibatalkan'); }
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.anisotropy = this.anisotropy;
          created.texture = texture;
          return texture;
        }) };
        this.bases.set(url, created);
        base = created;
      }
      base.refs++;
      const created: Variant = { key, url, base, refs: 0, promise: base.promise.then((texture) => {
        if (!created.refs) return;
        const clone = texture.clone();
        clone.wrapS = clone.wrapT = uv.wrap;
        clone.repeat.set(uv.repeatU, uv.repeatV); clone.offset.set(uv.offsetU, uv.offsetV);
        clone.center.set(0.5, 0.5); clone.rotation = uv.rotation;
        clone.needsUpdate = true;
        created.texture = clone;
      }) };
      this.variants.set(key, created);
      variant = created;
    }
    this.cache.delete(key);
    variant.refs++;
    this.release(state);
    state.variant = variant;
    if (variant.texture) {
      state.mesh!.material.map = variant.texture;
      state.mesh!.material.needsUpdate = true;
      return;
    }
    const current = variant;
    void current.promise.then(() => {
      if (state.variant === current && state.mesh && current.texture) {
        state.mesh.material.map = current.texture;
        state.mesh.material.needsUpdate = true;
        state.mesh.visible = this.selected.has(state);
      }
    }, () => {
      if (state.variant !== current) return;
      state.failedUrl = url;
      this.syncState(state);
    });
  }

  private disposeBase(texture: THREE.Texture): void {
    texture.dispose();
    const image = texture.image as { close?: () => void } | undefined;
    image?.close?.();
  }

  private release(state: State): void {
    const variant = state.variant;
    if (state.mesh) {
      state.mesh.visible = false;
      if (state.mesh.material.map) { state.mesh.material.map = null; state.mesh.material.needsUpdate = true; }
    }
    if (!variant) return;
    delete state.variant;
    if (--variant.refs !== 0) return;
    if (variant.texture && !this.disposed) {
      this.cache.set(variant.key, variant);
      this.trimCache();
    } else this.evict(variant);
  }

  private cachedBytes(): number {
    const bases = new Set<Base>();
    let bytes = 0;
    for (const variant of this.cache.values()) {
      const image = variant.texture?.image as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | undefined;
      const w = image?.width || image?.naturalWidth || 0, h = image?.height || image?.naturalHeight || 0;
      const size = Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w * h * 4 : 0;
      bytes += size;
      if (!bases.has(variant.base)) { bases.add(variant.base); bytes += size; }
    }
    return bytes;
  }

  private trimCache(): void {
    while (this.cache.size > MAX_CACHED_DECAL_TEXTURES || this.cachedBytes() > MAX_CACHED_DECAL_BYTES) {
      this.evict(this.cache.values().next().value!);
    }
  }

  private evict(variant: Variant): void {
    this.cache.delete(variant.key);
    variant.texture?.dispose();
    this.variants.delete(variant.key);
    if (--variant.base.refs !== 0) return;
    variant.base.controller.abort();
    if (variant.base.texture) this.disposeBase(variant.base.texture);
    this.bases.delete(variant.url);
  }

  private removeMesh(state: State): void {
    this.release(state);
    state.mesh?.removeFromParent(); state.mesh?.material.dispose();
    delete state.mesh;
  }

  setLayers(layers: DecalLayers): void { this.layers = layers; }
  refresh(): void { if (this.camera) this.update(this.camera); }

  update(camera: THREE.Camera): void {
    if (this.disposed) return;
    this.camera = camera;
    camera.updateWorldMatrix(true, false);
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.candidates.length = 0;
    this.selected.clear();
    const { enabled, subtree } = this.layers;
    for (const state of this.states.values()) {
      const mesh = state.mesh;
      if (!mesh) continue;
      mesh.visible = false;
      const handle = this.parent(state);
      if (!handle) { this.syncState(state); continue; }
      if (!enabled || (subtree && !subtree.has(state.id) && !subtree.has(state.parentId!)) || mesh.material.opacity <= 0) continue;
      if (handle.userData.distanceCulled || handle.userData.decalOutsideWorkspace) continue;
      const limb = (handle.userData.rigLimbMesh ?? handle.userData.decalRigLimb) as THREE.Mesh<THREE.BoxGeometry> | undefined;
      const anchor = limb ?? handle;
      anchor.updateWorldMatrix(true, false);
      anchor.matrixWorld.decompose(this.position, this.rotation, this.scale);
      const base = handle.userData.baseSize as THREE.Vector3;
      // Dimensi rig berasal dari kotak proxy yang benar-benar dirender.
      const box = limb?.geometry.parameters;
      this.dimensions[0] = Math.abs((box?.width ?? base.x) * this.scale.x);
      this.dimensions[1] = Math.abs((box?.height ?? base.y) * this.scale.y);
      this.dimensions[2] = Math.abs((box?.depth ?? base.z) * this.scale.z);
      if (!this.dimensions.every((n) => Number.isFinite(n) && n > 0)) continue;
      const face = surfaceFace(state.props.Face ?? 'Front', this.dimensions);
      mesh.position.copy(face.offset).applyQuaternion(this.rotation).add(this.position);
      mesh.quaternion.copy(this.rotation).multiply(face.rotation);
      mesh.scale.set(face.width, face.height, 1);
      this.normal.set(0, 0, 1).applyQuaternion(mesh.quaternion);
      if (this.normal.dot(this.position.subVectors(this.eye, mesh.position)) <= 0) continue;
      this.sphere.center.copy(mesh.position);
      this.sphere.radius = Math.hypot(face.width, face.height) / 2;
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      state.distance = this.eye.distanceToSquared(mesh.position);
      this.candidates.push(state);
    }
    this.candidates.sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id));
    for (let i = 0; i < Math.min(MAX_DECAL_PLANES, this.candidates.length); i++) {
      const state = this.candidates[i]!;
      this.selected.add(state);
      const mesh = state.mesh!;
      this.acquire(state, mesh.scale.x, mesh.scale.y);
      mesh.visible = mesh.material.map !== null;
    }
    for (const state of this.states.values()) if (state.variant && !this.selected.has(state)) this.release(state);
  }

  async ready(camera?: THREE.Camera, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (camera) this.update(camera);
    const cancelPending = () => {
      for (const state of this.selected) {
        if (state.variant && !state.variant.texture) this.release(state);
      }
    };
    signal?.addEventListener('abort', cancelPending, { once: true });
    try {
      // Jika kandidat gagal, isi slot dengan kandidat berikutnya pada kamera/layer yang sama.
      while (!this.disposed) {
        signal?.throwIfAborted();
        const pending = [...this.selected].flatMap((state) =>
          state.variant && !state.variant.texture ? [state.variant.promise] : []);
        if (!pending.length) return;
        const results = await waitForShot(Promise.allSettled(pending), signal);
        signal?.throwIfAborted();
        if (results.some((result) => result.status === 'rejected')) this.refresh();
      }
    } finally {
      signal?.removeEventListener('abort', cancelPending);
    }
  }

  stats() {
    let total = 0, visible = 0;
    for (const { mesh } of this.states.values()) if (mesh) { total++; if (mesh.visible) visible++; }
    return { total, visible, textures: this.variants.size, warnings: this.warnings, cachedTextures: this.cache.size, cachedBytes: this.cachedBytes() };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    for (const state of this.states.values()) this.removeMesh(state);
    for (const variant of this.cache.values()) this.evict(variant);
    this.states.clear(); this.selected.clear(); this.candidates.length = 0;
    this.geometry.dispose();
  }
}
