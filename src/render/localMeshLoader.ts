import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { isLocalAssetPath, isLocalMeshPath } from '../bundle/localAssets';
import { triangleCount } from './geometry';

export const MESH_TRIANGLE_BUDGET = 50_000;
export class MeshOverBudgetError extends Error {
  constructor(readonly triangles: number) { super(`Mesh lokal: ${triangles} segitiga melampaui batas`); }
}

// Cache memiliki tekstur asli; klon memiliki geometri/material sendiri,
// tetapi meminjam tekstur (termasuk ImageBitmap) sampai cache dilepas.
const borrowed = new WeakSet<THREE.Texture>();
const releases = new WeakMap<THREE.Object3D, () => void>();
const additionalScenes = new WeakMap<THREE.Object3D, THREE.Object3D[]>();
export function disposeMeshTexture(texture: THREE.Texture): void {
  texture.dispose();
  (texture.image as { close?: () => void } | undefined)?.close?.();
}
export function releaseMeshObject(root: THREE.Object3D): void {
  root.removeFromParent();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const images = new Set<{ close?: () => void }>();
  for (const scene of [root, ...(additionalScenes.get(root) ?? [])]) scene.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points)) return;
    geometries.add(obj.geometry);
    for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) materials.add(material);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture && !(releases.has(root) && borrowed.has(value)) && !value.userData.roplaySharedTexture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    if (texture.image) images.add(texture.image as { close?: () => void });
  }
  for (const image of images) image.close?.();
  for (const geometry of geometries) geometry.dispose();
  releases.get(root)?.();
  releases.delete(root);
  additionalScenes.delete(root);
}
function cloneMeshObject(source: THREE.Object3D): THREE.Object3D {
  const clone = source.clone(true);
  const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const materials = new Map<THREE.Material, THREE.Material>();
  const cloneMaterial = (material: THREE.Material) => {
    if (!materials.has(material)) materials.set(material, material.clone());
    for (const value of Object.values(material)) if (value instanceof THREE.Texture) borrowed.add(value);
    return materials.get(material)!;
  };
  clone.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points)) return;
    if (!geometries.has(obj.geometry)) geometries.set(obj.geometry, obj.geometry.clone());
    obj.geometry = geometries.get(obj.geometry)!;
    obj.material = Array.isArray(obj.material) ? obj.material.map(cloneMaterial) : cloneMaterial(obj.material);
  });
  return clone;
}

async function fetchLocal(url: URL, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error', signal: signal ?? null });
  if (!response.ok) throw new Error(`Aset lokal tidak tersedia (${response.status})`);
  return response;
}

/** GLB JSON chunk atau dokumen glTF teks, guna memeriksa URI sebelum parse. */
function documentFrom(bytes: ArrayBuffer): { buffers?: { uri?: unknown }[]; images?: { uri?: unknown }[] } {
  const view = new DataView(bytes);
  if (bytes.byteLength >= 20 && view.getUint32(0, true) === 0x46546c67) {
    const length = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a || length > bytes.byteLength - 20) throw new Error('Chunk JSON GLB tidak valid');
    return JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)));
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function loadLocalMesh(url: string, signal?: AbortSignal): Promise<THREE.Object3D> {
  if (!isLocalMeshPath(url)) throw new Error('Path mesh bukan path lokal');
  const model = new URL(url, location.href);
  const response = await fetchLocal(model, signal);
  if (/\.obj$/i.test(url)) return new OBJLoader().parse(await response.text()); // mtllib hanya metadata OBJLoader.
  const bytes = await response.arrayBuffer();
  const doc = documentFrom(bytes);
  const dependencies = new Map<string, string>();
  const manager = new THREE.LoadingManager();
  // Loader tidak boleh mengambil URL authored langsung, termasuk blob:
  // URI mentah diperiksa di bawah; blob sisa hanya buatan GLTFLoader
  // untuk image bufferView. Relatif dipra-fetch tanpa redirect.
  manager.setURLModifier((uri) => {
    if (dependencies.has(uri)) return dependencies.get(uri)!;
    if (/^data:/i.test(uri) || uri.startsWith(`blob:${model.origin}/`)) return uri;
    throw new Error('URI glTF tidak lokal');
  });
  try {
    for (const { uri } of [...(doc.buffers ?? []), ...(doc.images ?? [])]) {
      if (uri === undefined || (typeof uri === 'string' && /^data:/i.test(uri))) continue;
      if (!isLocalAssetPath(uri) || uri.startsWith('/')) throw new Error('URI glTF harus relatif terhadap berkas mesh');
      if (!dependencies.has(uri)) {
        const content = await (await fetchLocal(new URL(uri, model), signal)).blob();
        dependencies.set(uri, URL.createObjectURL(content));
      }
    }
    if (signal?.aborted) throw new Error('Load mesh dibatalkan');
    const gltf = await new GLTFLoader(manager).parseAsync(bytes, '');
    // Hanya scene aktif dipakai; hindari resource scene alternatif tertinggal.
    additionalScenes.set(gltf.scene, gltf.scenes.filter((scene) => scene !== gltf.scene));
    return gltf.scene;
  } finally {
    for (const blob of dependencies.values()) URL.revokeObjectURL(blob);
  }
}

type Entry = { disposed: boolean; refs: number; job: Promise<THREE.Object3D>; source?: THREE.Object3D }; 
function releaseSource(entry: Entry): void {
  if (!entry.disposed || entry.refs || !entry.source) return;
  releaseMeshObject(entry.source);
  delete entry.source;
}
export class LocalMeshCache {
  private readonly entries = new Map<string, Entry>();
  private controller = new AbortController();
  // Plafon admission wajib dari pemanggil (registry: budget efektif
  // terbesar desktop Precise; API legacy V3: MESH_TRIANGLE_BUDGET).
  // Tanpa default agar plafon tidak diam-diam menyimpang dari budget
  // yang benar-benar bisa dirender (Dot PR#80 P2).
  constructor(private readonly limit: number) {}

  async load(url: string, loader?: (url: string) => Promise<THREE.Object3D>): Promise<THREE.Object3D> {
    let entry = this.entries.get(url);
    if (!entry) {
      const signal = this.controller.signal;
      const next: Entry = { disposed: false, refs: 0, job: Promise.resolve().then(async () => {
        const source = await (loader ? loader(url) : loadLocalMesh(url, signal));
        const tris = triangleCount(source);
        if (next.disposed || tris > this.limit) {
          releaseMeshObject(source);
          if (next.disposed) throw new Error('Cache mesh dilepas');
          throw new MeshOverBudgetError(tris); // simpan penolakan ringan, bukan geometri
        }
        next.source = source;
        return source;
      }) };
      this.entries.set(url, next);
      void next.job.catch((error: unknown) => {
        if (!(error instanceof MeshOverBudgetError) && this.entries.get(url) === next) this.entries.delete(url);
      });
      entry = next;
    }
    const source = await entry.job;
    if (entry.disposed) throw new Error('Cache mesh dilepas');
    const clone = cloneMeshObject(source);
    const held = entry;
    held.refs++;
    releases.set(clone, () => { held.refs--; releaseSource(held); });
    return clone;
  }

  clear(): void {
    this.controller.abort();
    this.controller = new AbortController();
    for (const entry of this.entries.values()) {
      entry.disposed = true;
      releaseSource(entry);
    }
    this.entries.clear();
  }
}

// API kompatibel untuk tes cache V3; registry memakai cache per scene.
const legacyCache = new LocalMeshCache(MESH_TRIANGLE_BUDGET);
export const clearMeshCache = () => legacyCache.clear();
export const loadMeshCached = (url: string, loader?: (url: string) => Promise<THREE.Object3D>) => legacyCache.load(url, loader);
