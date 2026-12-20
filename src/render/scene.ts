import * as THREE from 'three';
import { DATA_MESH_CLASSES, LocalMeshes } from './mesh';
export { clearMeshCache, loadMeshCached, MESH_TRIANGLE_BUDGET, MeshOverBudgetError } from './localMeshLoader';
import {
  validateBundleSemantics,
  type BundleAsset,
  type BundleInstance,
  type BundleWarning,
  type PlaytestBundle,
} from '../bundle/validateBundle';
import { cornerWedgeGeometry, geometryForShape, trussGeometry, wedgeGeometry, type ShapeKind } from './geometry';
import { applyRuntimeColor, BRICK_COLORS, materialColorPolicy, materialForInstance, materialOpacity } from './materials';
import { animateCharacter, buildAvatar, disposeAccessoryHolder, disposeAvatarTexture, rigOf, PART_COLOR_KEY, R15_LIMB_NAMES, R6_LIMB_NAMES, type CharacterRig, type AccessoryHandleSpec, type BodyColorKey, type BodyColors, type LimbName, type RigType } from '../character/avatar';
import { createFog, createLighting } from './lighting';
import {
  SkyAtmosphereSelection, SkyEnvironment,
} from './sky';
import {
  shadowCasterAllowed, shadowCasterClass,
  type QualityTier, type ShadowCasterClass,
} from './quality';
import {
  canonicalLightingInstance, isPostEffectClass,
  postEffectAppliedAtTier, PostEffects,
} from './post';
import { cframeToMatrix4, getBoolean, getBrickColorNumber, getCFrame, getColor3, getEnumName, getNumber, getString, getVector3 } from './typed';
import { buildTerrainProxy, type TerrainProxyData, type TerrainWaterProps } from './terrain';
import type { DirtyEntry } from '../luau/DataModel';
import { DecalPlanes, MAX_DECAL_PLANES, loadDecalImage, type LoadDecalImage } from './decal';
import { EFFECT_CLASSES, Effects } from './effects';
import {
  LocalSounds, type LoadSoundBuffer, type SoundBucket, type SoundContextLike,
} from '../audio/sound';
import {
  LocalAnimations, type AnimationBucket, type LoadAnimationClip,
} from '../animation/animation';
import {
  CONSTRAINT_CLASSES, ConstraintPhysics, MOVER_CLASSES,
} from '../physics/constraints';
import { setClothingBodyColor } from '../character/clothing';
import { localImagePaths, surfaceFaceAxes } from './worldGui';
import { attachMaterialTiling, materialTiling, refreshMeshTiling, TILING_FACE_ATTRIBUTE, TILING_MODE, tilingModeForShape, tilingUvScale, type TilingMode } from './tiling';
import { createBatchContext, writeBatchSlot, type BatchContext, type BatchEntryMaterial, type BatchMaterialSet } from './batching';

/**
 * Bundle -> THREE.Scene proxy (T04, instancing T11).
 *
 * Every instance is counted exactly once:
 * - rendered:      real proxy geometry (Part shapes, SpawnLocation,
 *                  MeshPart with local mesh, Terrain proxy)
 * - fallback:      box stand-in + warning (MeshPart/CSG placeholder,
 *                  unknown BasePart-ish class, missing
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
 *
 * Instancing (T11): bundle parts (incl. fallback boxes and MeshPart
 * placeholders; NOT local-mesh MeshParts) are grouped into
 * THREE.InstancedMesh by (geometry kind, material params, opacity,
 * castShadow). Per-instance color rides instanceColor (group material
 * color is white); emissive color is part of the group key because
 * instanceColor only multiplies diffuse, not emissive. Wedges group
 * by exact Size too: three's instancing normal transform does not
 * inverse-transpose the instance scale, so a unit wedge scaled
 * non-uniformly would light its slope with a skewed normal. Block /
 * Ball / Cylinder unit geometries are safe under their instance scale
 * (box face normals stay axial; ball scale is uniform d; cylinder
 * scale is axial + uniform radial).
 *
 * objectsById keeps one handle per instance: for instanced parts the
 * handle is a Mesh that is NOT added to the scene — it carries the
 * instance's position/quaternion/scale-ratio, name, baseSize and its
 * own resolved material, plus userData.instancedRef pointing at the
 * (InstancedMesh, index) slot. applyDirtyToScene writes through the
 * handle into the instance matrix/color. A dirty change that cannot
 * be expressed per-instance (Transparency change, Color change on an
 * emissive material) PROMOTES the part: the instance slot is hidden
 * (zero scale) and a real individual Mesh takes over in the scene
 * and in objectsById, preserving transform/scale/material.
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
  /** Sound lokal yang buffer-nya selesai decode (ADR-0051). */
  localSoundsLoaded: number;
  /** Animation lokal yang klip JSON-nya selesai dimuat (ADR-0052). */
  localAnimationsLoaded: number;
  /** Constraint physics aktif di solver lokal (ADR-0053). */
  localConstraintsActive: number;
  /** Mover lokal aktif di solver yang sama (ADR-0057). */
  localMoversActive: number;
  /** Body dinamis solver lokal (ADR-0053). */
  dynamicBodies: number;
  /** Triangles of loaded local meshes (V3 budget accounting). */
  localMeshTriangles: number;
  warnings: BundleWarning[];
  /** Approx draw calls = Mesh/LineSegments count in the scene graph
   *  (InstancedMesh counts once; shadow pass not included).
   *  Refreshed when async local meshes settle. */
  drawCallsApprox: number;
  /** Number of InstancedMesh groups built for bundle parts. */
  instancedGroups: number;
  /** Bundle parts rendered through an InstancedMesh slot. */
  instancedParts: number;
  /** Small instanced parts eligible for distance culling (V1). */
  distanceCullCandidates: number;
  /** Model karakter NPC yang digambar sebagai rig prosedural. */
  characterRigs: number;
  /** RigType avatar player (StarterCharacter bundle, default R6). */
  playerRigType: RigType;
}

export interface BuildOptions {
  loadDecalImage?: LoadDecalImage;
  decalAnisotropy?: number;
  /** Resolve an asset localPath to a loadable URL (demo maps fixtures). */
  resolveAssetUrl?: (localPath: string) => string;
  /** Test hook / custom loader; default OBJ/GLTF by extension. */
  loadMeshObject?: (url: string, asset: BundleAsset) => Promise<THREE.Object3D>;
  /** Test hook audio lokal (ADR-0051); default fetch+decode WebAudio. */
  loadSoundBuffer?: LoadSoundBuffer;
  createAudioContext?: () => SoundContextLike | null;
  /** Test hook klip animasi lokal (ADR-0052); default fetch JSON. */
  loadAnimationClip?: LoadAnimationClip;
  /** Batas sumbu tekstur GPU; ProxyRenderer mengisi dari capabilities. */
  maxTextureSize?: number;
  shadowMapSize?: number;
  /** Tier kualitas awal (filter caster + cap bintang, ADR-0043). */
  qualityTier?: QualityTier;
}

/**
 * Satu entri mesh transparan tergabung (fix loop 2 Dot PR#51):
 * semua part transparan dari semua grup kind/castShadow/kuadran
 * masuk SATU Mesh, segmen indeks per entri diurutkan global
 * jauh->dekat dalam ruang pandang kamera tiap render. Batch
 * InstancedMesh per grup tidak bisa mengurutkan global: entri
 * jauh di batch bercentroid dekat selalu digambar sesudah entri
 * dekat di batch lain, blend salah di kamera miring.
 */
export interface MergedTransparentEntry {
  id: string;
  handle: THREE.Object3D;
  vertexStart: number;
  vertexCount: number;
  /** Posisi/normal template unit (non-indexed) untuk dirty move. */
  templatePositions: Float32Array;
  templateNormals: Float32Array;
  /** Kode topologi tilingFace template (0 = tanpa metadata);
   *  diskriminator muka stabil aspek ekstrem (Dot PR#64 loop2). */
  templateFaces: Float32Array;
  shapeScale: THREE.Vector3;
  tilingBaseSize: THREE.Vector3;
  tilingMode: TilingMode;
  castShadow: boolean;
  /** Kelas caster untuk promosi + filter tier (ADR-0043). */
  casterClass: ShadowCasterClass;
  hidden: boolean;
}

export interface MergedTransparent {
  /** Mesh bucket pertama; geometrinya pemilik atribut bersama. */
  mesh: THREE.Mesh;
  /**
   * Pool mesh bucket (fix loop 3 Dot PR#51): entri tergabung
   * dipartisi per interval kedalaman terhadap objek transparan
   * individu (air terrain, MeshPart lokal, part promosi runtime,
   * rig/avatar tembus) dan disisipkan lewat renderOrder, jadi
   * urutan blend global setara sorting per-objek baseline —
   * satu mesh tergabung utuh tidak bisa menyisip di antara
   * far-glass / air / near-glass. Bucket berbagi atribut vertex
   * mesh utama, hanya indeksnya beda; bucket kosong disembunyikan.
   * Jumlah bucket terlihat <= objek transparan lain + 1.
   */
  buckets: THREE.Mesh[];
  entries: MergedTransparentEntry[];
  /** Indeks entri dalam urutan gambar saat ini (jauh->dekat). */
  order: number[];
  /** instanceId per segitiga dalam urutan gambar global. */
  faceIds: string[];
  /** Tanda tangan partisi terakhir (no-op bila tidak berubah). */
  signature?: string;
}

/** Where an instanced part lives: slot `index` of `mesh`. */
export interface InstancedRef {
  mesh: THREE.InstancedMesh | THREE.Mesh;
  index: number;
  /** Terisi hanya untuk part transparan di mesh tergabung. */
  merged?: { state: MergedTransparent; entry: MergedTransparentEntry };
  /** Shape name for rebuilding exact geometry on promotion. */
  shapeName: string;
  /** Instance scale at handle scale 1 (unit-geometry extents). */
  shapeScale: THREE.Vector3;
  tilingBaseSize: THREE.Vector3;
  tilingMode: TilingMode;
  /** V12 batch slot attributes + material class of the group. */
  batch?: BatchMaterialSet;
  transparent?: boolean;
}

/** Tulis ulang vertex satu entri tergabung dari transform handle. */
function writeMergedEntryVertices(
  state: MergedTransparent,
  entry: MergedTransparentEntry,
): void {
  const geometry = state.mesh.geometry;
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const local = entry.handle.position.clone().sub(state.mesh.position);
  if (entry.hidden) {
    for (let i = 0; i < entry.vertexCount; i++) {
      position.setXYZ(entry.vertexStart + i, local.x, local.y, local.z);
      normal.setXYZ(entry.vertexStart + i, 0, 1, 0);
    }
  } else {
    const scale = entry.shapeScale.clone().multiply(entry.handle.scale);
    const matrix = new THREE.Matrix4().compose(
      local, entry.handle.quaternion, scale);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < entry.vertexCount; i++) {
      v.fromArray(entry.templatePositions, i * 3).applyMatrix4(matrix);
      position.setXYZ(entry.vertexStart + i, v.x, v.y, v.z);
      n.fromArray(entry.templateNormals, i * 3)
        .applyMatrix3(normalMatrix).normalize();
      normal.setXYZ(entry.vertexStart + i, n.x, n.y, n.z);
    }
    // Bounding sphere ikut meluas saat dirty move keluar wilayah
    // awal, sama seperti slot instanced (Dot PR#27 P2).
    const sphere = geometry.boundingSphere;
    if (sphere) {
      const base = entry.handle.userData.baseSize as THREE.Vector3 | undefined;
      const r = base
        ? 0.5 * Math.hypot(
          base.x * entry.handle.scale.x,
          base.y * entry.handle.scale.y,
          base.z * entry.handle.scale.z)
        : 0.5 * scale.length();
      const d = sphere.center.distanceTo(local) + r;
      if (d > sphere.radius) sphere.radius = d;
    }
  }
  position.needsUpdate = true;
  normal.needsUpdate = true;
}

/** Isi atribut warna + batch per-vertex satu entri tergabung. */
function fillMergedEntryAttributes(
  state: MergedTransparent,
  entry: MergedTransparentEntry,
  batch: BatchMaterialSet,
  batchIndex: number,
  color: THREE.Color,
): void {
  const geometry = state.mesh.geometry;
  const colorAttr = geometry.getAttribute('color') as THREE.BufferAttribute;
  const params = geometry.getAttribute('instanceBatchParams') as THREE.BufferAttribute;
  const emissive = geometry.getAttribute('instanceBatchEmissive') as THREE.BufferAttribute;
  const pattern = geometry.getAttribute('instanceBatchPattern') as THREE.BufferAttribute;
  // Tanpa atribut vec4 instanceBatchTiling per-vertex: shader
  // merged hanya membaca batchTilingScale vec2 hasil hitung CPU
  // di bawah (Dot PR#64 P3; hemat 16 byte/vertex merged).
  const tilingScale = geometry.getAttribute('batchTilingScale') as THREE.BufferAttribute;
  const envAttr = geometry.getAttribute('instanceBatchEnv') as THREE.BufferAttribute;
  const size = entry.tilingBaseSize.clone().multiply(entry.handle.scale);
  const packed = batch.attributes.tiling.getW(batchIndex);
  const spt = packed - TILING_MODE[entry.tilingMode] * 100;
  const normal = new THREE.Vector3();
  for (let i = 0; i < entry.vertexCount; i++) {
    const at = entry.vertexStart + i;
    colorAttr.setXYZ(at, color.r, color.g, color.b);
    normal.fromArray(entry.templateNormals, i * 3);
    tilingScale.setXY(at, ...tilingUvScale(size, spt, normal, entry.tilingMode, entry.templateFaces[i]));
    params.setXYZW(at,
      batch.attributes.params.getX(batchIndex),
      batch.attributes.params.getY(batchIndex),
      batch.attributes.params.getZ(batchIndex),
      batch.attributes.params.getW(batchIndex));
    emissive.setXYZW(at,
      batch.attributes.emissive.getX(batchIndex),
      batch.attributes.emissive.getY(batchIndex),
      batch.attributes.emissive.getZ(batchIndex),
      batch.attributes.emissive.getW(batchIndex));
    envAttr.setX(at, batch.attributes.env.getX(batchIndex));
    pattern.setXYZW(at,
      batch.attributes.pattern.getX(batchIndex),
      batch.attributes.pattern.getY(batchIndex),
      batch.attributes.pattern.getZ(batchIndex),
      batch.attributes.pattern.getW(batchIndex));
  }
  colorAttr.needsUpdate = true;
  params.needsUpdate = true;
  emissive.needsUpdate = true;
  pattern.needsUpdate = true;
  tilingScale.needsUpdate = true;
  envAttr.needsUpdate = true;
}

export interface BuiltScene {
  scene: THREE.Scene;
  report: RenderReport;
  /**
   * Snapshot job asinkron yang sedang berjalan SAAT properti ini
   * diakses: job awal bundle (termasuk mesh Handle aksesori
   * authored) plus job pengganti pakaian runtime (template
   * berubah / reparent / entri baru) yang sudah dimulai sebelum
   * akses. Job yang dimulai SESUDAH akses tidak ikut — capture
   * yang benar: flush dirty dulu, akses `ready`, await, baru
   * capture (Dot PR65 loop2). Teardown membatalkan race job yang
   * hasilnya pasti dibuang — loader pakaian/wajah awal yang
   * di-abort (loop3) dan mesh aksesori saat scene dispose,
   * Accessory/Handle destroy, Handle pindah keluar atau
   * tergantikan (loop4) — jadi `ready` resolve tanpa menunggu
   * loader yang tidak pernah settle, bucket report ter-account
   * tepat sekali, dan hasil terlambat tetap di-dispose tanpa
   * dipublish. Pindah Parent Accessory saja tidak membatalkan
   * mesh-nya: mesh mengikuti rig tujuan / tersimpan (loop2).
   */
  ready: Promise<void>;
  bounds: THREE.Box3;
  /**
   * instanceId -> proxy object (T08 dirty flush target). Instanced
   * parts map to a handle Mesh that is not in the scene graph (see
   * header); its transform/material mirror the instance slot.
   */
  objectsById: Map<string, THREE.Object3D>;
  /** Handles of small instanced parts for distance culling (V1). */
  distanceCullHandles: THREE.Object3D[];
}

/**
 * Registry lampu lokal bundle + runtime (melanjutkan PointLight V11).
 * Cap cahaya dan shadow dipilih lintas jenis; spesifikasi yang
 * tidak aktif tetap dilacak supaya bisa naik saat slot kosong.
 */
interface AttachmentState {
  localPosition: THREE.Vector3;
  localQuaternion: THREE.Quaternion;
}
type LocalLightKind = 'point' | 'spot' | 'surface';
type LocalLight = THREE.PointLight | THREE.SpotLight;

function localLightKind(className: string): LocalLightKind | null {
  switch (className) {
    case 'PointLight': return 'point';
    case 'SpotLight': return 'spot';
    case 'SurfaceLight': return 'surface';
    default: return null;
  }
}

const localLightDefaultRange = (kind: LocalLightKind) => kind === 'point' ? 8 : 16;
// PointLight mempertahankan clamp lama; lampu terarah dengan Range=0 mati.
const localLightRange = (kind: LocalLightKind, range: number) =>
  Math.max(kind === 'point' ? 1 : 0, range);

interface LocalLightState {
  id: string;
  kind: LocalLightKind;
  name: string;
  brightness: number;
  range: number;
  color: THREE.Color;
  enabled: boolean;
  shadows: boolean;
  angle: number;
  face: string;
  light: LocalLight | null;
}
interface LocalLightRegistry {
  parents: Map<string, string | null>;
  attachments: Map<string, AttachmentState>;
  lights: Map<string, LocalLightState>;
  modelPrimaryParts: Map<string, string>;
  workspaceId: string | null;
}
const LOCAL_LIGHT_CAP = 12;
const LOCAL_SHADOWS = {
  low: { cap: 0, mapSize: 0 },
  standard: { cap: 2, mapSize: 512 },
  desktop: { cap: 4, mapSize: 1024 },
} satisfies Record<QualityTier, { cap: number; mapSize: number }>;

function localLightRegistry(scene: THREE.Scene): LocalLightRegistry {
  const existing = scene.userData.localLightRegistry as LocalLightRegistry | undefined;
  if (existing) return existing;
  const registry: LocalLightRegistry = {
    parents: new Map(), attachments: new Map(), lights: new Map(),
    modelPrimaryParts: new Map(), workspaceId: null,
  };
  scene.userData.localLightRegistry = registry;
  scene.userData.pointLightCount = 0;
  scene.userData.localLightCount = 0;
  return registry;
}

function attachmentStateFromInstance(inst: BundleInstance): AttachmentState {
  const cf = getCFrame(inst);
  if (cf) {
    const matrix = cframeToMatrix4(cf);
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    matrix.decompose(position, quaternion, new THREE.Vector3());
    return { localPosition: position, localQuaternion: quaternion };
  }
  return {
    localPosition: getVector3(inst, 'Position') ?? new THREE.Vector3(),
    localQuaternion: new THREE.Quaternion(),
  };
}

function refTargetId(inst: BundleInstance, name: string): string | null {
  const value = inst.properties?.[name] as
    { $type?: unknown; value?: unknown } | undefined;
  return value?.$type === 'Ref' && typeof value.value === 'string'
    ? value.value : null;
}

/** True bila ancestry mencapai Workspace; bundle fixture tanpa
 * Workspace diperlakukan sebagai dunia playable. */
function registryInWorkspace(
  registry: LocalLightRegistry, id: string | null,
): boolean {
  if (!registry.workspaceId) return true;
  const seen = new Set<string>();
  let cursor = id;
  while (cursor && !seen.has(cursor)) {
    if (cursor === registry.workspaceId) return true;
    seen.add(cursor);
    cursor = registry.parents.get(cursor) ?? null;
  }
  return false;
}

/** Transform part x rantai Attachment. Skala handle tidak ikut:
 * offset Attachment dalam stud, bukan fraksi Size. */
function resolveLocalLightPose(
  registry: LocalLightRegistry,
  objectsById: Map<string, THREE.Object3D>,
  state: LocalLightState,
): { position: THREE.Vector3; direction?: THREE.Vector3 } | null {
  const attachments: AttachmentState[] = [];
  const seen = new Set<string>();
  let cursor = registry.parents.get(state.id) ?? null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const attachment = registry.attachments.get(cursor);
    if (attachment) {
      attachments.push(attachment);
      cursor = registry.parents.get(cursor) ?? null;
      continue;
    }
    const primary = registry.modelPrimaryParts.get(cursor);
    const anchorId = primary ?? cursor;
    const anchor = objectsById.get(anchorId);
    if (!anchor || (primary && !registryInWorkspace(registry, primary))) return null;
    const base = anchor.userData.baseSize as THREE.Vector3 | undefined;
    if (state.kind !== 'point' && !base) return null;
    // Jangkar rig NPC authored punya origin visual yang digeser
    // dari pusat BasePart. Untuk lampu terarah pakai pusat authored.
    const rigAnchor = state.kind === 'point' ? undefined : anchor.userData.rigAnchor as
      { center?: THREE.Vector3; authoredSize?: THREE.Vector3 } | undefined;
    const position = (rigAnchor?.center ?? anchor.position).clone();
    const rotation = anchor.quaternion.clone();
    for (let i = attachments.length - 1; i >= 0; i--) {
      const { localPosition, localQuaternion } = attachments[i]!;
      position.add(localPosition.clone().applyQuaternion(rotation));
      rotation.multiply(localQuaternion);
    }
    if (state.kind === 'point') return { position };
    const [axis, sign] = surfaceFaceAxes(state.face);
    const direction = new THREE.Vector3().setComponent(axis, sign).applyQuaternion(rotation);
    // Attachment/Model tidak punya permukaan sendiri. Hanya
    // parent part langsung memberi offset setengah Size efektif.
    if (state.kind === 'surface' && base && !primary && attachments.length === 0) {
      const extent = rigAnchor
        ? (rigAnchor.authoredSize ?? base).getComponent(axis)
        : base.getComponent(axis) * anchor.scale.getComponent(axis);
      const halfSize = Math.abs(extent) / 2;
      position.addScaledVector(direction, halfSize);
    }
    return { position, direction };
  }
  return null;
}

function releaseLocalShadow(light: LocalLight): void {
  light.shadow.dispose();
  light.shadow.map = null;
  light.shadow.mapPass = null;
}

function detachLocalLight(state: LocalLightState): void {
  const light = state.light;
  if (!light) return;
  if (light instanceof THREE.SpotLight) light.target.removeFromParent();
  light.removeFromParent();
  light.castShadow = false;
  releaseLocalShadow(light);
  state.light = null;
}

function configureLocalShadow(light: LocalLight, mapSize: number): void {
  if (mapSize === 0) {
    if (light.shadow.map || light.shadow.mapPass) releaseLocalShadow(light);
    light.castShadow = false;
    return;
  }
  const { shadow } = light;
  if (shadow.mapSize.x !== mapSize || shadow.mapSize.y !== mapSize) {
    releaseLocalShadow(light);
    shadow.mapSize.set(mapSize, mapSize);
  }
  light.castShadow = true;
  shadow.camera.near = Math.min(0.1, light.distance * 0.1);
  shadow.camera.far = light.distance;
  if (light instanceof THREE.SpotLight) shadow.camera.fov = THREE.MathUtils.radToDeg(2 * light.angle);
  shadow.camera.updateProjectionMatrix();
  shadow.needsUpdate = true;
}

/** Rekonsiliasi shadow setelah seleksi cap cahaya (urutan skor sama). */
function syncLocalLightShadows(scene: THREE.Scene): void {
  const registry = scene.userData.localLightRegistry as LocalLightRegistry | undefined;
  if (!registry) return;
  const { cap, mapSize } = LOCAL_SHADOWS[(scene.userData.qualityTier as QualityTier | undefined) ?? 'standard'];
  const active = [...registry.lights.values()].filter((state) => state.light !== null);
  const eligible = scene.userData.lightingConfig?.globalShadows === false ? []
    : active.filter((state) => state.shadows).sort(compareLocalLightScore).slice(0, cap);
  const casting = new Set(eligible);
  for (const state of active) configureLocalShadow(state.light!, casting.has(state) ? mapSize : 0);
}

function compareLocalLightScore(a: LocalLightState, b: LocalLightState): number {
  return (b.brightness * b.range) - (a.brightness * a.range) || a.id.localeCompare(b.id);
}

function syncLocalLights(scene: THREE.Scene, objectsById: Map<string, THREE.Object3D>): void {
  const registry = localLightRegistry(scene);
  const candidates = [...registry.lights.values()]
    .filter((state) => state.enabled && state.brightness > 0 && state.range > 0
      && registryInWorkspace(registry, state.id))
    .sort(compareLocalLightScore);
  const active = new Set<LocalLightState>();
  let pointCount = 0;
  for (const state of candidates) {
    if (active.size >= LOCAL_LIGHT_CAP) break;
    const pose = resolveLocalLightPose(registry, objectsById, state);
    if (!pose) continue;
    active.add(state);
    if (state.kind === 'point') pointCount++;
    if (!state.light) {
      state.light = state.kind === 'point' ? new THREE.PointLight() : new THREE.SpotLight();
      scene.add(state.light);
      if (state.light instanceof THREE.SpotLight) scene.add(state.light.target);
    }
    const light = state.light;
    light.name = `__${state.kind}Light:${state.name}`;
    light.color.copy(state.color);
    light.intensity = state.brightness * state.range * 1.5;
    light.distance = state.range;
    light.decay = 1.5;
    light.position.copy(pose.position);
    if (light instanceof THREE.SpotLight && pose.direction) {
      light.target.position.copy(pose.position).addScaledVector(pose.direction, state.range);
      // Roblox Angle = sudut penuh dalam derajat; Three memakai separuh
      // dalam radian. Jaga proyeksi shadow + penumbra dari FOV 0/180.
      let fullAngle = THREE.MathUtils.clamp(Number.isFinite(state.angle) ? state.angle : 90, 0, 180);
      if (state.kind === 'surface') fullAngle += Math.min(fullAngle, 180 - fullAngle) / 3;
      light.angle = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(fullAngle, 1, 179) / 2);
      // Surface bukan area emitter: pakai cone lebih lebar/lembut
      // supaya masih mendukung shadow WebGL tanpa uniforms RectAreaLight.
      light.penumbra = state.kind === 'surface' ? 0.7 : 0.35;
    }
  }
  for (const state of registry.lights.values()) {
    if (!active.has(state)) detachLocalLight(state);
  }
  scene.userData.pointLightCount = pointCount;
  scene.userData.localLightCount = active.size;
  syncLocalLightShadows(scene);
}

/** Merge dirty per-key; hanya spesifikasi baru di-seed dari snapshot penuh.
 * Ancestry semua kelas dicatat agar Folder/Model yang pindah juga
 * memindahkan lampu turunannya. Baca Parent akhir sebelum prune destroy. */
function updateLocalLightRegistry(registry: LocalLightRegistry, entries: readonly DirtyEntry[]) {
  const updated = new Set<string>();
  const destroyed = new Set<string>();
  for (const entry of entries) {
    const { id, className, parentId, name, props, changed } = entry;
    if (entry.destroyed) {
      destroyed.add(id);
      continue;
    }
    const known = registry.parents.has(id);
    const applies = (key: string) => !known || !changed || changed.includes(key);
    if (applies('Parent') && registry.parents.get(id) !== parentId) {
      registry.parents.set(id, parentId);
      updated.add(id);
    }
    if (className === 'Workspace' && !registry.workspaceId) {
      registry.workspaceId = id;
      updated.add(id);
    }
    if (className === 'Model' && applies('PrimaryPart')) {
      if (props.PrimaryPartId && registry.modelPrimaryParts.get(id) !== props.PrimaryPartId) {
        registry.modelPrimaryParts.set(id, props.PrimaryPartId);
        updated.add(id);
      } else if (!props.PrimaryPartId && registry.modelPrimaryParts.delete(id)) updated.add(id);
    }
    if (className === 'Attachment') {
      const state = registry.attachments.get(id) ?? {
        localPosition: new THREE.Vector3(), localQuaternion: new THREE.Quaternion(),
      };
      if (props.CFrame && (applies('CFrame') || applies('Position'))) {
        cframeToMatrix4(props.CFrame).decompose(state.localPosition, state.localQuaternion, new THREE.Vector3());
      }
      registry.attachments.set(id, state);
      updated.add(id);
    }
    const kind = localLightKind(className);
    if (kind) {
      const state: LocalLightState = registry.lights.get(id) ?? {
        id, kind, name, brightness: 1, range: localLightDefaultRange(kind),
        color: new THREE.Color(0xffffff), enabled: true, shadows: false,
        angle: 90, face: 'Front', light: null,
      };
      if (applies('Name')) state.name = name;
      if (props.Brightness !== undefined && applies('Brightness')) state.brightness = Math.max(0, props.Brightness);
      if (props.Range !== undefined && applies('Range')) state.range = localLightRange(kind, props.Range);
      if (props.Color && applies('Color')) state.color.setRGB(...props.Color, THREE.SRGBColorSpace);
      if (props.Enabled !== undefined && applies('Enabled')) state.enabled = props.Enabled;
      if (props.Shadows !== undefined && applies('Shadows')) state.shadows = props.Shadows;
      if (props.Angle !== undefined && applies('Angle')) state.angle = props.Angle;
      if (props.Face !== undefined && applies('Face')) state.face = props.Face;
      registry.lights.set(id, state);
      updated.add(id);
    }
  }
  const removed = pruneLocalLightRegistry(registry, destroyed);
  return { updated, removed };
}

/** Cabut spesifikasi subtree hancur, setelah Parent final satu batch diketahui. */
function pruneLocalLightRegistry(registry: LocalLightRegistry, roots: ReadonlySet<string>): boolean {
  if (roots.size === 0) return false;
  const memo = new Map([...roots].map((id) => [id, true]));
  const destroyed = (id: string) => {
    const path = new Set<string>();
    let cursor: string | null = id;
    while (cursor !== null && !memo.has(cursor) && !path.has(cursor)) {
      path.add(cursor);
      cursor = registry.parents.get(cursor) ?? null;
    }
    const removed = cursor !== null && memo.get(cursor) === true;
    for (const visited of path) memo.set(visited, removed);
    return removed;
  };
  // Jangan hapus ancestry sebelum semua descendant telah dinilai.
  const ids = [...registry.parents.keys()].filter(destroyed);
  for (const [id, primary] of registry.modelPrimaryParts) {
    if (destroyed(id) || destroyed(primary)) registry.modelPrimaryParts.delete(id);
  }
  for (const id of ids) {
    const light = registry.lights.get(id);
    if (light) detachLocalLight(light);
    registry.lights.delete(id);
    registry.attachments.delete(id);
    registry.parents.delete(id);
  }
  return ids.length > 0;
}

const PART_CLASSES = new Set(['Part', 'WedgePart', 'CornerWedgePart', 'TrussPart', 'SpawnLocation', 'Seat', 'VehicleSeat']);
const FALLBACK_BOX_CLASSES = new Set(['UnionOperation', 'NegateOperation', 'IntersectOperation']);
/**
 * Kelas yang boleh dapat proxy mesh Three (bundle maupun runtime
 * baru lewat dirty entry). Di luar ini — ProximityPrompt, GUI,
 * Humanoid, value, efek cut-list — dirty entry tidak boleh
 * menciptakan box: toggle Enabled prompt dulu melahirkan box
 * 2x2x2 di origin (Dot PR#26 P2). Terrain sengaja di luar:
 * proxy-nya heightfield terpisah, bukan box per dirty entry.
 */
const MESH_CLASSES = new Set([...PART_CLASSES, ...FALLBACK_BOX_CLASSES, 'MeshPart']);
const MESH_WARNING_DETAILS: Record<string, string> = {
  'mesh-loading': 'Memuat mesh lokal; kotak sementara',
  'mesh-placeholder': 'Mesh lokal OBJ/glTF tidak tersedia atau manifest tidak cocok; kotak pengganti',
  'mesh-texture-placeholder': 'Tekstur mesh bukan gambar lokal yang tersedia',
  'mesh-load-failed': 'Mesh lokal gagal dimuat; kotak pengganti',
  'mesh-texture-load-failed': 'Tekstur lokal gagal dimuat',
  'mesh-over-budget': 'Mesh lokal melampaui batas segitiga per mesh; kotak pengganti',
  'mesh-tier-cap': 'Cap segitiga total tier tercapai; kotak pengganti',
  'mesh-outside-workspace': 'Mesh di luar Workspace tidak dirender',
  'mesh-duplicate': 'Anak mesh sebelumnya memenangkan slot visual BasePart',
  'mesh-invalid-parent': 'DataModelMesh memerlukan parent BasePart',
  'mesh-rig-limb-unsupported': 'Anggota rig prosedural tidak menggunakan DataModelMesh',
  'mesh-abstract-class': 'DataModelMesh/BevelMesh abstrak tidak memiliki geometri',
  'mesh-bevel-bulge-proxy': 'Bevel/Bulge belum direplikasi; bentuk dasar ditampilkan',
  'mesh-primitive-unknown': 'MeshType tidak dikenal; kotak pengganti',
};
const NON_RENDERED_KNOWN = new Set([
  'DataModel', 'Workspace', 'Lighting', 'ReplicatedStorage', 'ServerScriptService',
  'ServerStorage', 'StarterGui', 'StarterPack', 'StarterPlayer', 'StarterCharacterScripts',
  'StarterPlayerScripts', 'Players', 'Teams', 'SoundService', 'CollectionService',
  'TweenService', 'Folder', 'Model', 'Configuration', 'Accessory', 'Tool', 'Backpack',
  'PlayerGui', 'Script', 'LocalScript', 'ModuleScript', 'RemoteEvent', 'RemoteFunction',
  'BindableEvent', 'BindableFunction', 'ScreenGui', 'Frame', 'ScrollingFrame', 'CanvasGroup',
  'TextLabel', 'TextButton', 'TextBox', 'ImageLabel', 'ImageButton', 'UICorner', 'UIStroke',
  'UIPadding', 'UIListLayout', 'UIGridLayout', 'UITableLayout',
  'UIPageLayout', 'UIGradient', 'UIScale',
  'UIAspectRatioConstraint', 'UISizeConstraint', 'UITextSizeConstraint',
  'ViewportFrame', 'WorldModel', 'ProximityPrompt', 'Humanoid', 'ObjectValue',
  'StringValue', 'NumberValue', 'IntValue', 'BoolValue', 'Color3Value', 'Vector3Value',
  'Shirt', 'Pants', 'ShirtGraphic', 'BodyColors', 'CFrameValue', 'BrickColorValue', 'Attachment', 'Camera', 'Sound', 'SoundGroup', 'Decal', 'Texture',
  'BillboardGui', 'SurfaceGui', 'ClickDetector',
  'BodyColors', 'Shirt', 'Pants', 'ShirtGraphic', 'CharacterMesh',
  'PointLight', 'SpotLight', 'SurfaceLight',
  'ParticleEmitter', 'Beam', 'Trail', 'Fire', 'Smoke', 'Sparkles',
  'Animator', 'AnimationController', 'AnimationTrack',
  'KeyframeSequence', 'Keyframe', 'Pose', 'KeyframeMarker',
  'Constraint', 'WeldConstraint', 'HingeConstraint',
  'SpringConstraint', 'RopeConstraint', 'RodConstraint',
  'BallSocketConstraint', 'PrismaticConstraint',
  'CylindricalConstraint', 'Torque',
  'BodyMover', 'BodyVelocity', 'BodyForce', 'BodyGyro',
  'BodyPosition', 'AlignPosition', 'AlignOrientation',
  'LinearVelocity', 'AngularVelocity',
  'PathfindingService', 'PathfindingLink',
  'PathfindingModifier', 'ContextActionService',
  'UserInputService',
]);
const CUT_LIST_NON_RENDERED = new Set([
  'Weld', 'Motor6D',
]);

/**
 * Emissive is only "on" with a non-black emissive color:
 * MeshStandardMaterial defaults emissiveIntensity=1 with black
 * emissive, so intensity alone must never count as glowing.
 */
function emissiveActive(mat: THREE.MeshStandardMaterial): boolean {
  return mat.emissiveIntensity > 0 && mat.emissive.getHex() !== 0;
}

function shapeForInstance(inst: BundleInstance): string {
  if (inst.className === 'WedgePart') return 'Wedge';
  if (inst.className === 'CornerWedgePart') return 'CornerWedge';
  if (inst.className === 'TrussPart') return 'Truss';
  if (inst.className === 'Part') return getEnumName(inst, 'Shape') ?? 'Block';
  return 'Block'; // SpawnLocation/Seat/VehicleSeat are boxes in proxy
}

/**
 * Kind + warning for a shape without building geometry (instancing
 * shares unit geometry). Mirrors geometryForShape's mapping exactly.
 */
function kindForShape(shape: string): { kind: ShapeKind; warning?: string } {
  switch (shape) {
    case 'Block': return { kind: 'Block' };
    case 'Ball': return { kind: 'Ball' };
    case 'Cylinder': return { kind: 'Cylinder' };
    case 'Wedge': return { kind: 'Wedge' };
    case 'CornerWedge': return { kind: 'CornerWedge' };
    case 'Truss': return { kind: 'Truss' };
    default:
      return { kind: 'FallbackBox', warning: `unknown Part Shape '${shape}', fallback box used` };
  }
}

/** Median per axis — robust center ignoring stray far-away parts. */
function medianCenter(positions: THREE.Vector3[]): THREE.Vector3 {
  if (positions.length === 0) return new THREE.Vector3();
  const axis = (get: (p: THREE.Vector3) => number) => {
    const vals = positions.map(get).sort((a, b) => a - b);
    return vals[Math.floor(vals.length / 2)]!;
  };
  return new THREE.Vector3(axis((p) => p.x), axis((p) => p.y), axis((p) => p.z));
}

/** p95 distance from center — robust scene radius. */
function robustRadius(positions: THREE.Vector3[], center: THREE.Vector3): number {
  if (positions.length === 0) return 0;
  const dists = positions.map((p) => p.distanceTo(center)).sort((a, b) => a - b);
  return dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.95))]!;
}

function countDrawCalls(scene: THREE.Scene): number {
  let n = 0;
  scene.traverseVisible((obj) => {
    if ((obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments)
      && obj.parent?.name !== '__decalPlanes') n++;
  });
  const decals = scene.userData.decals as DecalPlanes | undefined;
  return n + Math.min(MAX_DECAL_PLANES, decals?.stats().total ?? 0);
}

interface InstanceEntry {
  handle: THREE.Mesh;
  color: THREE.Color;
  shapeScale: THREE.Vector3;
  shapeName: string;
  batch: BatchEntryMaterial;
  tilingMode: TilingMode;
}

interface InstanceGroup {
  kind: ShapeKind;
  /** Truss saja: geometri lattice exact-Size (siluet utuh). */
  trussSize: THREE.Vector3 | null;
  castShadow: boolean;
  /** Kelas caster grup (filter tier; ADR-0043). */
  casterClass: ShadowCasterClass;
  transparent: boolean;
  entries: InstanceEntry[];
}


/**
 * Nama anggota standar Roblox: R6 memakai spasi ("Left Arm"),
 * R15 tanpa spasi ("LeftUpperArm"). Nama tanpa spasi R6 juga
 * diterima (fixture lama). Keduanya dipetakan ke nama kanonis rig.
 */
const LIMB_ALIASES: Record<string, LimbName> = {
  Head: 'Head', Torso: 'Torso',
  LeftArm: 'LeftArm', 'Left Arm': 'LeftArm',
  RightArm: 'RightArm', 'Right Arm': 'RightArm',
  LeftLeg: 'LeftLeg', 'Left Leg': 'LeftLeg',
  RightLeg: 'RightLeg', 'Right Leg': 'RightLeg',
  UpperTorso: 'UpperTorso', 'Upper Torso': 'UpperTorso', LowerTorso: 'LowerTorso', 'Lower Torso': 'LowerTorso',
  LeftUpperArm: 'LeftUpperArm', 'Left Upper Arm': 'LeftUpperArm', LeftLowerArm: 'LeftLowerArm', 'Left Lower Arm': 'LeftLowerArm',
  LeftHand: 'LeftHand', 'Left Hand': 'LeftHand',
  RightUpperArm: 'RightUpperArm', 'Right Upper Arm': 'RightUpperArm', RightLowerArm: 'RightLowerArm', 'Right Lower Arm': 'RightLowerArm',
  RightHand: 'RightHand', 'Right Hand': 'RightHand',
  LeftUpperLeg: 'LeftUpperLeg', 'Left Upper Leg': 'LeftUpperLeg', LeftLowerLeg: 'LeftLowerLeg', 'Left Lower Leg': 'LeftLowerLeg',
  LeftFoot: 'LeftFoot', 'Left Foot': 'LeftFoot',
  RightUpperLeg: 'RightUpperLeg', 'Right Upper Leg': 'RightUpperLeg', RightLowerLeg: 'RightLowerLeg', 'Right Lower Leg': 'RightLowerLeg',
  RightFoot: 'RightFoot', 'Right Foot': 'RightFoot',
};

interface CharacterModel {
  rigType: RigType;
  /** RigType authored Humanoid, bila ada (kontradiksi = warning). */
  authoredRigType: RigType | null;
  limbs: Map<string, BundleInstance>;
  /** instanceId anggota -> nama kanonis rig. */
  canonicalById: Map<string, LimbName>;
  modelId: string;
  humanoidId: string | null;
  humanoids: { id: string; rigType?: string | undefined }[];
  bodyColorsId: string | null;
  bodyColorsCandidates: {
    id: string; colors: Partial<Record<BodyColorKey, THREE.Color>>;
  }[];
  garments: BundleInstance[];
  face: BundleInstance | undefined;
  /** Decal wajah Front tambahan di Head (player: duplikat inaktif). */
  extraFaces: BundleInstance[];
  accessories: { inst: BundleInstance; handle: BundleInstance; attachments: BundleInstance[] }[];
  colors: Partial<BodyColors>;
  partColors: Partial<Record<LimbName, THREE.Color>>;
  /** Warna part authored per anggota (revert BodyColors per segmen). */
  basePartColors: Partial<Record<LimbName, THREE.Color>>;
  /** Grup yang benar-benar bernilai di BodyColors authored. */
  bodyColorGroups: BodyColorKey[];
  /** Anggota rig lain (mis. LeftHand pada rig R6): tidak diwakili rig. */
  extraLimbs: BundleInstance[];
  baseColors: Partial<BodyColors>;
  /** Part terlihat kustom di StarterCharacter player (tidak digambar). */
  customParts: BundleInstance[];
  isPlayer: boolean;
}

/** Warna part: Color3 `Color` > BrickColor `BrickColor`. */
function partColor(inst: BundleInstance): THREE.Color | null {
  const c = getColor3(inst, 'Color');
  if (c) return c;
  const bc = getBrickColorNumber(inst, 'BrickColor');
  return bc !== null && BRICK_COLORS[bc] !== undefined ? new THREE.Color(BRICK_COLORS[bc]) : null;
}

function childrenMap(bundle: PlaytestBundle): Map<string, BundleInstance[]> {
  const children = new Map<string, BundleInstance[]>();
  for (const inst of bundle.instances) {
    if (inst.parentId === null) continue;
    const list = children.get(inst.parentId) ?? [];
    list.push(inst);
    children.set(inst.parentId, list);
  }
  return children;
}

const LIMB_CLASSES = new Set(['Part', 'MeshPart']);

function canonicalLimbName(inst: BundleInstance): LimbName | undefined {
  const name = inst.name.replace(/ /g, '');
  return LIMB_CLASSES.has(inst.className) && Object.hasOwn(LIMB_ALIASES, name)
    ? LIMB_ALIASES[name] : undefined;
}

/**
 * Analisis satu Model karakter: anggota, pakaian, aksesori, wajah,
 * warna. `requireComplete` (NPC): hanya Model ber-Humanoid dengan
 * set anggota lengkap R6 atau R15 dan tanpa part terlihat kustom
 * yang di-rig — bentuk kustom digambar apa adanya supaya siluet
 * tidak berubah. Player (StarterCharacter): anggota boleh parsial
 * atau tidak ada; RigType Humanoid menentukan rig, part kustom
 * dicatat untuk warning + nonRendered (tidak melayang di origin).
 */
function analyzeCharacterModel(
  model: BundleInstance,
  children: Map<string, BundleInstance[]>,
  opts: { requireComplete: boolean; isPlayer: boolean },
): CharacterModel | null {
  const kids = children.get(model.id) ?? [];
  const humanoid = kids.find((k) => k.className === 'Humanoid');
  if (opts.requireComplete && !humanoid) return null;
  const authoredRigType = humanoid
    ? (getEnumName(humanoid, 'RigType') === 'R15' ? 'R15' as const
      : getEnumName(humanoid, 'RigType') === 'R6' ? 'R6' as const : null)
    : null;
  const limbs = new Map<string, BundleInstance>();
  const canonicalById = new Map<string, LimbName>();
  const accessories: CharacterModel['accessories'] = [];
  const customParts: BundleInstance[] = [];
  for (const kid of kids) {
    const canonical = canonicalLimbName(kid);
    if (canonical) {
      // Duplikat nama anggota: yang pertama menang, sisanya kustom
      // (NPC tidak di-rig; player part duplikat tidak digambar).
      if (limbs.has(canonical)) { customParts.push(kid); continue; }
      limbs.set(canonical, kid);
      canonicalById.set(kid.id, canonical);
    } else if (kid.name === 'HumanoidRootPart' && LIMB_CLASSES.has(kid.className)) {
      if (limbs.has(kid.name)) customParts.push(kid);
      else limbs.set(kid.name, kid);
    } else if (kid.className === 'Accessory') {
      const handle = (children.get(kid.id) ?? []).find((h) => h.name === 'Handle' && MESH_CLASSES.has(h.className));
      if (handle) {
        limbs.set(`Accessory:${handle.id}`, handle);
        accessories.push({ inst: kid, handle, attachments: children.get(handle.id) ?? [] });
      }
    } else if (MESH_CLASSES.has(kid.className) && (getNumber(kid, 'Transparency') ?? 0) < 1) {
      customParts.push(kid);
    }
  }
  // Part terlihat di bawah Folder/subtree lain juga membatalkan
  // rig NPC: siluet authored tidak terwakili rig prosedural.
  const scanDescendants = (parent: BundleInstance) => {
    for (const kid of children.get(parent.id) ?? []) {
      if (MESH_CLASSES.has(kid.className)
        && (getNumber(kid, 'Transparency') ?? 0) < 1) {
        customParts.push(kid);
      }
      scanDescendants(kid);
    }
  };
  const chosenHandles = new Set(
    accessories.map((a) => a.handle.id));
  const scanAccessory = (parent: BundleInstance) => {
    for (const kid of children.get(parent.id) ?? []) {
      if (!chosenHandles.has(kid.id)
        && MESH_CLASSES.has(kid.className)
        && (getNumber(kid, 'Transparency') ?? 0) < 1) {
        customParts.push(kid);
      }
      scanAccessory(kid);
    }
  };
  for (const kid of kids) {
    if (kid.className === 'Accessory') { scanAccessory(kid); continue; }
    // Node anggota dikecualikan, subtreenya tetap ditelusuri.
    scanDescendants(kid);
  }
  const completeR15 = R15_LIMB_NAMES.every((name) => limbs.has(name));
  const completeR6 = R6_LIMB_NAMES.every((name) => limbs.has(name));
  let rigType: RigType;
  if (opts.requireComplete) {
    if (customParts.length > 0) return null;
    if (completeR15) rigType = 'R15';
    else if (completeR6) rigType = 'R6';
    else return null;
    // Anggota rig lain (R6 lengkap + LeftHand, R15 lengkap +
    // Torso): siluet authored tidak terwakili satu rig, gambar
    // apa adanya daripada menghilangkan anggota ekstra diam-diam.
    const otherNames = rigType === 'R15' ? R6_LIMB_NAMES : R15_LIMB_NAMES;
    if (otherNames.some((name) => name !== 'Head'
      && limbs.has(name))) return null;
  } else {
    rigType = authoredRigType ?? (completeR15 ? 'R15' : 'R6');
  }
  const rigPartNames = new Set<string>(
    rigType === 'R15' ? R15_LIMB_NAMES : R6_LIMB_NAMES);
  const extraLimbs = [...limbs.entries()]
    .filter(([key]) => key !== 'HumanoidRootPart'
      && !key.startsWith('Accessory:') && !rigPartNames.has(key))
    .map(([, inst]) => inst);
  const partNames = rigType === 'R15' ? R15_LIMB_NAMES : R6_LIMB_NAMES;
  // Warna: BodyColors menang per grup; tanpa BodyColors warna part
  // per segmen dipakai. baseColors = warna part representatif grup
  // (tujuan revert saat BodyColors runtime di-Destroy).
  const colors: Partial<BodyColors> = {};
  const baseColors: Partial<BodyColors> = {};
  const partColors: Partial<Record<LimbName, THREE.Color>> = {};
  const bodyColorsList = kids.filter((k) => k.className === 'BodyColors');
  const bodyColors = bodyColorsList[0];
  const representative: Record<BodyColorKey, LimbName> = rigType === 'R15'
    ? { head: 'Head', torso: 'UpperTorso', leftArm: 'LeftUpperArm',
        rightArm: 'RightUpperArm', leftLeg: 'LeftUpperLeg',
        rightLeg: 'RightUpperLeg' }
    : { head: 'Head', torso: 'Torso', leftArm: 'LeftArm',
        rightArm: 'RightArm', leftLeg: 'LeftLeg', rightLeg: 'RightLeg' };
  for (const key of Object.keys(representative) as BodyColorKey[]) {
    const rep = limbs.get(representative[key]);
    const repColor = rep ? partColor(rep) : null;
    if (repColor) baseColors[key] = repColor;
    let color: THREE.Color | null = null;
    const prop = `${key[0]!.toUpperCase()}${key.slice(1)}`;
    for (const candidate of bodyColorsList) {
      color = getColor3(candidate, `${prop}Color3`);
      if (!color) {
        const bc = getBrickColorNumber(candidate, `${prop}Color`);
        if (bc !== null && BRICK_COLORS[bc] !== undefined) color = new THREE.Color(BRICK_COLORS[bc]);
      }
      if (color) break;
    }
    if (color) colors[key] = color;
    else if (repColor) colors[key] = repColor;
  }
  const basePartColors: Partial<Record<LimbName, THREE.Color>> = {};
  for (const name of [...R6_LIMB_NAMES, ...R15_LIMB_NAMES]) {
    const inst = limbs.get(name);
    const color = inst ? partColor(inst) : null;
    if (color) basePartColors[name] = color;
  }
  // Prioritas BodyColors per grup yang benar-benar punya nilai:
  // grup tanpa nilai BodyColors mempertahankan warna segmennya.
  const bodyColorGroups = new Set<BodyColorKey>();
  for (const candidate of bodyColorsList) {
    for (const key of Object.keys(representative) as BodyColorKey[]) {
      const prop = `${key[0]!.toUpperCase()}${key.slice(1)}`;
      if (getColor3(candidate, `${prop}Color3`)
        || getBrickColorNumber(candidate, `${prop}Color`) !== null) {
        bodyColorGroups.add(key);
      }
    }
  }
  for (const name of [...R6_LIMB_NAMES, ...R15_LIMB_NAMES]) {
    if (bodyColorGroups.has(PART_COLOR_KEY[name])) continue;
    const color = basePartColors[name];
    if (color) partColors[name] = color;
  }
  const head = limbs.get('Head');
  const faces = head
    ? (children.get(head.id) ?? []).filter(
      (i) => i.className === 'Decal' && (getEnumName(i, 'Face') ?? 'Front') === 'Front')
    : [];
  const bodyColorsCandidates = kids
    .filter((k) => k.className === 'BodyColors')
    .map((inst) => {
      const candidateColors: Partial<Record<BodyColorKey, THREE.Color>> = {};
      for (const key of Object.keys(representative) as BodyColorKey[]) {
        const prop = `${key[0]!.toUpperCase()}${key.slice(1)}`;
        let color = getColor3(inst, `${prop}Color3`);
        if (!color) {
          const bc = getBrickColorNumber(inst, `${prop}Color`);
          if (bc !== null && BRICK_COLORS[bc] !== undefined) {
            color = new THREE.Color(BRICK_COLORS[bc]);
          }
        }
        if (color) candidateColors[key] = color;
      }
      return { id: inst.id, colors: candidateColors };
    });
  const garments = kids.filter((i) => garmentInfo(i.className));
  return {
    rigType, authoredRigType, limbs, canonicalById, modelId: model.id,
    humanoidId: humanoid?.id ?? null,
    humanoids: kids.filter((k) => k.className === 'Humanoid')
      .map((k) => ({ id: k.id,
        rigType: getEnumName(k, 'RigType') ?? undefined })),
    bodyColorsId: bodyColors?.id ?? null, bodyColorsCandidates,
    garments, face: faces[0],
    extraFaces: faces.slice(1), accessories, colors, partColors,
    basePartColors, bodyColorGroups: [...bodyColorGroups], extraLimbs,
    baseColors, customParts, isPlayer: opts.isPlayer,
  };
}

/**
 * Deteksi model karakter NPC R6/R15 di bundle: map instanceId
 * anggota -> model karakternya. Set anggota lengkap menentukan
 * rig; RigType authored yang bertentangan dilaporkan caller
 * sebagai warning (siluet part yang menang).
 */
function detectCharacters(bundle: PlaytestBundle): Map<string, CharacterModel> {
  const children = childrenMap(bundle);
  const byId = new Map(bundle.instances.map((i) => [i.id, i]));
  const inWorkspace = (inst: BundleInstance): boolean => {
    let cur: BundleInstance | undefined = inst;
    while (cur) {
      if (cur.className === 'Workspace') return true;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return false;
  };
  const result = new Map<string, CharacterModel>();
  for (const model of bundle.instances) {
    // StarterCharacter di StarterPlayer adalah player (ADR-0045),
    // bukan NPC: jangan di-rig/dihitung dua kali.
    if (model.className !== 'Model' || !inWorkspace(model)) continue;
    const character = analyzeCharacterModel(
      model, children, { requireComplete: true, isPlayer: false });
    if (!character) continue;
    for (const limb of character.limbs.values()) result.set(limb.id, character);
  }
  return result;
}

/**
 * Karakter player dari bundle (ADR-0045): Model `StarterCharacter`
 * di bawah `StarterPlayer` — konvensi Roblox untuk avatar player
 * authored. Membawa RigType Humanoid, BodyColors, Shirt/Pants/
 * ShirtGraphic, Accessory, dan Decal wajah Head dari aset lokal.
 * Tanpa StarterCharacter: null (player default R6, pakaian runtime
 * tetap bisa dipasang lewat dirty ke Character lokal).
 */
function detectPlayerCharacter(bundle: PlaytestBundle): CharacterModel | null {
  const children = childrenMap(bundle);
  const starterPlayer = bundle.instances.find(
    (i) => i.className === 'StarterPlayer');
  if (!starterPlayer) return null;
  const model = (children.get(starterPlayer.id) ?? []).find(
    (i) => i.className === 'Model' && i.name === 'StarterCharacter');
  if (!model) return null;
  return analyzeCharacterModel(
    model, children, { requireComplete: false, isPlayer: true });
}

function garmentInfo(className: string) {
  if (className === 'Shirt') return { kind: 'shirt', property: 'ShirtTemplate' } as const;
  if (className === 'Pants') return { kind: 'pants', property: 'PantsTemplate' } as const;
  if (className === 'ShirtGraphic') return { kind: 'graphic', property: 'Graphic' } as const;
  return null;
}
type GarmentInfo = NonNullable<ReturnType<typeof garmentInfo>>;
/**
 * Kepemilikan slot pakaian (Dot PR65): satu rig hanya menampilkan
 * satu Shirt/Pants/Graphic. Pemenang deterministik = seq terbesar
 * (urutan bundle, lalu runtime/reparent terakhir), BUKAN urutan
 * selesai load. Tekstur SELALU milik entri ini (rig hanya meminjam,
 * `borrowed=true`): entri yang kalah slot, dipindah, atau detach
 * menyimpan teksturnya persis dan tampil lagi tanpa reload saat
 * terpilih kembali (loop2). Tekstur dilepas tepat sekali saat entri
 * dihancurkan, template-nya terganti (pengganti settle), atau scene
 * di-dispose. `assetId` adalah template yang diinginkan,
 * `textureAssetId` template tekstur yang sudah settle (loop3):
 * tag template yang sama dengan yang settle tidak reload, dan
 * pindah Parent saja sesudah load pengganti dibatalkan tetap
 * memuat template yang diinginkan bila berbeda dari yang settle.
 */
interface GarmentEntry {
  id: string;
  rig: CharacterRig | null; modelId: string | null; info: GarmentInfo; assetId: string;
  controller?: AbortController; parentId: string | null;
  seq: number; generation: number;
  texture: THREE.Texture | null; textureAssetId: string | null; applied: boolean;
  /** Job load berjalan milik entri; dibatalkan = keluar dari snapshot ready berikutnya. */
  job: Promise<unknown> | null;
  /** assetId job yang sedang berjalan; tag duplikat tidak restart load yang sama. */
  loadingAssetId: string | null;
  /** Selesaikan job yang terlihat `ready` saat dibatalkan, walau loader mengabaikan abort. */
  cancelJob?: (() => void) | undefined;
}
interface AccessoryEntry {
  /** Rig terakhir/terkini; hanya berarti terpasang bila `attached`. */
  rig: CharacterRig; id: string; holder: THREE.Object3D; size: THREE.Vector3; handleId: string;
  /** Parent Accessory terakhir (model rig bila terpasang, Workspace/lain bila detach). */
  parentId: string | null; attached: boolean;
  /** Spec attach authored/runtime dipertahankan saat pindah rig. */
  spec: AccessoryHandleSpec;
}
/** Accessory runtime yang Handle-nya belum (atau sudah tapi detach) terpasang. */
interface PendingAccessory {
  rig: CharacterRig | null; type: string | undefined; parentId: string | null;
  handle: { id: string; props: DirtyEntry['props'] } | null;
  /**
   * Spec attach yang dipertahankan saat Handle attached pergi /
   * hancur / tergantikan (loop4): target/offset/rotasi authored
   * tetap dipakai Handle pengganti atau Handle yang kembali,
   * sedangkan Size/Color/Transparency datang dari snapshot
   * Handle yang masuk.
   */
  spec?: AccessoryHandleSpec | undefined;
}
interface SceneAvatarAssets {
  urls: Map<string, string>; load: LoadDecalImage; rigs: Map<string, CharacterRig>;
  garments: Map<string, GarmentEntry>; faces: Map<string, CharacterRig>;
  accessories: Map<string, AccessoryEntry>;
  pendingAccessories: Map<string, PendingAccessory>;
  /**
   * Kepemilikan Handle (Dot PR65 loop4): handleId -> accessoryId
   * pemilik tunggalnya, attached maupun pending. Handle yang
   * Parent-nya sendiri pindah keluar Accessory membersihkan
   * pemilik lama (holder attached di-dispose tepat sekali /
   * snapshot pending dihapus) sebelum pemilik tujuan dicatat,
   * jadi tidak pernah ada dua holder untuk satu Handle dan
   * pemilik lama tidak bisa menghidupkannya lagi. Handle tanpa
   * pemilik adalah part biasa (proxy generik di Workspace).
   */
  handleOwners: Map<string, string>;
  /**
   * Parent otoritatif Handle yang sudah dikenal (Dot PR65 loop5):
   * handleId -> parentId terakhir yang benar-benar diketahui,
   * termasuk detach ke Workspace / luar Workspace / nil, Handle
   * yang tergantikan, dan Accessory pemilik yang hancur. Hanya
   * entry Parent yang benar-benar berubah (atau seed pertama
   * Handle yang belum pernah terlihat) yang menulisnya; entry
   * props saja tidak pernah menimpa parent ini dengan snapshot
   * basi, jadi Handle dikenal yang detach tidak men-seed
   * Accessory yang disebut snapshot-nya. Kepemilikan
   * (handleOwners) boleh kosong sementara parent ini tetap ada.
   */
  handleParents: Map<string, string | null>;
  /** Job load pakaian yang sedang berjalan; snapshot `ready` mengambilnya. */
  pendingJobs: Set<Promise<unknown>>;
  nextGarmentSeq: number;
  /** Rig player + alias modelnya (StarterCharacter / character:local). */
  playerRig: CharacterRig;
  playerModelId: string | null;
  /** Wajah player langsung di Head (ADR-0045), bukan decal plane. */
  faceEntries: Map<string, FaceEntry>;
  transferredFaceIds: Set<string>;
  /** Parent sah wajah player: Head StarterCharacter + Head lokal. */
  playerFaceParents: Set<string>;
  /** Objek BodyColors authored/runtime per id -> rig pemiliknya,
   *  urutan slot (seq terbesar menang) + warna grup terakhirnya,
   *  supaya pelepasan pemenang menerapkan ulang yang tersisa. */
  bodyColors: Map<string, {
    rig: CharacterRig | null; parentId: string | null; seq: number;
    colors: Partial<Record<BodyColorKey, THREE.Color>>;
  }>;
  /** Humanoid pemilik rig (authored + Character lokal): hanya
   *  Humanoid ini yang boleh mengganti RigType rig-nya. */
  humanoidOwners: Map<string, { rig: CharacterRig; parentId: string }>;
  formerHumanoidOwners: Map<string, string | undefined>;
  humanoidCandidates: Map<string, { parentId: string; rigType?: string | undefined }>;
  /** Handle Character yang datang sebelum Accessory-nya dikenal:
   *  snapshot dirty disimpan; dipasang saat Accessory menyusul.
   *  Handle Tool tidak pernah menjadi Accessory, jadi tidak
   *  pernah diadopsi dari sini. */
  orphanHandles: Map<string, DirtyEntry>;
}
/** Entri wajah player: kepemilikan tekstur + slot seperti pakaian. */
interface FaceEntry {
  id: string; rig: CharacterRig; parentId: string | null;
  face: string;
  assetId: string; seq: number; generation: number;
  texture: THREE.Texture | null; textureAssetId: string | null;
  applied: boolean;
  transparency: number;
  tint: THREE.Color;
  controller?: AbortController;
  job: Promise<unknown> | null; loadingAssetId: string | null;
  cancelJob?: (() => void) | undefined;
}
function applyGarmentTo(rig: CharacterRig, kind: GarmentInfo['kind'], texture: THREE.Texture | null) {
  if (kind === 'graphic') rig.setGraphic(texture, true);
  else rig.setClothing(kind, texture, true);
}
function garmentWinner(
  assets: SceneAvatarAssets, rig: CharacterRig, kind: GarmentInfo['kind'],
): GarmentEntry | undefined {
  let winner: GarmentEntry | undefined;
  for (const entry of assets.garments.values()) {
    if (entry.rig === rig && entry.info.kind === kind
      && entry.parentId !== null && entry.parentId === entry.modelId
      && (!winner || entry.seq > winner.seq)) winner = entry;
  }
  return winner;
}
function isGarmentWinner(assets: SceneAvatarAssets, entry: GarmentEntry): boolean {
  return entry.rig !== null
    && garmentWinner(assets, entry.rig, entry.info.kind) === entry;
}
/**
 * Tampilkan pemenang slot saat ini di rig. Entri applied lama yang
 * bukan pemenang hanya kehilangan status tampilnya; teksturnya
 * tetap disimpan entri (rig meminjam, tidak men-dispose) supaya
 * tampil lagi persis tanpa reload bila pemenang dihancurkan atau
 * dipindah (Dot PR65 loop2).
 */
function refreshGarmentSlot(
  assets: SceneAvatarAssets, rig: CharacterRig, kind: GarmentInfo['kind'],
) {
  if (rig.disposed) return;
  const winner = garmentWinner(assets, rig, kind);
  for (const entry of assets.garments.values()) {
    if (entry.rig === rig && entry.info.kind === kind
      && entry.applied && entry !== winner) {
      entry.applied = false;
    }
  }
  if (winner?.texture) {
    applyGarmentTo(rig, winner.info.kind, winner.texture);
    winner.applied = true;
  } else {
    if (winner) winner.applied = false;
    applyGarmentTo(rig, kind, null);
  }
}
function cancelGarmentLoad(assets: SceneAvatarAssets | undefined, entry: GarmentEntry) {
  entry.controller?.abort();
  entry.generation++;
  // Hasil job ini akan dibuang; snapshot ready berikutnya tidak
  // perlu menunggunya (loader bisa mengabaikan abort). Job awal
  // juga ikut meshJobs/initialReady, jadi race-nya diselesaikan
  // sekarang (loop3); loader terlambat tetap men-dispose hasilnya
  // lewat jalur stale loadGarment.
  if (entry.job) assets?.pendingJobs.delete(entry.job);
  entry.job = null; entry.loadingAssetId = null;
  entry.cancelJob?.(); entry.cancelJob = undefined;
}
async function loadGarment(assets: SceneAvatarAssets, entry: GarmentEntry): Promise<'ok' | 'missing' | 'failed' | 'cancelled'> {
  entry.controller?.abort();
  const controller = new AbortController(); entry.controller = controller;
  const generation = ++entry.generation;
  const assetId = entry.assetId;
  entry.loadingAssetId = assetId;
  const stale = () => controller.signal.aborted
    || entry.generation !== generation
    || assets.garments.get(entry.id) !== entry
    || (entry.rig?.disposed ?? false);
  const finish = () => {
    if (entry.generation === generation) entry.loadingAssetId = null;
  };
  // Tekstur lama milik entri: dilepas tepat sekali SETELAH slot
  // diperbarui ke keadaan baru, apa pun status tampilnya.
  const settleWithoutTexture = () => {
    const old = entry.texture;
    entry.texture = null; entry.textureAssetId = null; entry.applied = false;
    if (entry.rig) refreshGarmentSlot(assets, entry.rig, entry.info.kind);
    if (old) disposeAvatarTexture(old);
  };
  const url = assets.urls.get(assetId);
  if (!url || !entry.rig || entry.parentId !== entry.modelId) {
    settleWithoutTexture(); finish();
    return 'missing';
  }
  try {
    const tex = await assets.load(url, controller.signal);
    if (stale()) { disposeAvatarTexture(tex); return 'cancelled'; }
    tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
    const old = entry.texture;
    entry.texture = tex; entry.textureAssetId = assetId;
    if (entry.rig) refreshGarmentSlot(assets, entry.rig, entry.info.kind);
    if (old && old !== tex) disposeAvatarTexture(old);
    finish();
    return 'ok';
  } catch {
    if (stale()) return 'cancelled';
    settleWithoutTexture(); finish();
    return 'failed';
  }
}
/**
 * Mulai load pakaian dan catat sebagai job berjalan, supaya
 * snapshot `ready` yang diakses sesudahnya ikut menunggunya
 * (job pengganti runtime, Dot PR65 loop2).
 */
function trackGarmentLoad(
  assets: SceneAvatarAssets, entry: GarmentEntry,
): Promise<'ok' | 'missing' | 'failed' | 'cancelled'> {
  if (entry.job) assets.pendingJobs.delete(entry.job);
  // Job sebelumnya yang digantikan tidak memblokir ready snapshot
  // yang sudah mengambilnya, walau loader-nya mengabaikan abort.
  entry.cancelJob?.();
  let cancel!: () => void;
  const cancelled = new Promise<'cancelled'>((resolve) => { cancel = () => resolve('cancelled'); });
  entry.cancelJob = cancel;
  const job = Promise.race([loadGarment(assets, entry), cancelled]);
  entry.job = job;
  assets.pendingJobs.add(job);
  const done = () => {
    assets.pendingJobs.delete(job);
    if (entry.job === job) { entry.job = null; entry.cancelJob = undefined; }
  };
  void job.then(done, done);
  return job;
}
/**
 * Wajah player (ADR-0045): tekstur lokal langsung di muka Head,
 * slot tunggal pemenang seq terbesar di antara Decal Front yang
 * parent-nya Head player (StarterCharacter/karakter lokal).
 * Kepemilikan tekstur di entri (rig meminjam), persis pakaian:
 * kalah slot/detach menyimpan tekstur, destroy/template terganti
 * melepas tepat sekali, load basi dibuang + di-dispose.
 */
function faceWinner(assets: SceneAvatarAssets): FaceEntry | undefined {
  let winner: FaceEntry | undefined;
  for (const entry of assets.faceEntries.values()) {
    if (entry.parentId !== null && entry.face === 'Front'
    && assets.playerFaceParents.has(entry.parentId)
      && (!winner || entry.seq > winner.seq)) winner = entry;
  }
  return winner;
}
function refreshFaceSlot(assets: SceneAvatarAssets): void {
  const rig = assets.playerRig;
  if (rig.disposed) return;
  const winner = faceWinner(assets);
  for (const entry of assets.faceEntries.values()) {
    if (entry.applied && entry !== winner) entry.applied = false;
  }
  if (winner?.texture) {
    rig.setFaceTexture(winner.texture, true);
    rig.setFaceOpacity(1 - winner.transparency);
    rig.setFaceTint(winner.tint);
    winner.applied = true;
  } else {
    if (winner) winner.applied = false;
    rig.setFaceTexture(null, true);
  }
}
function cancelFaceLoad(assets: SceneAvatarAssets | undefined, entry: FaceEntry) {
  entry.controller?.abort();
  entry.generation++;
  if (entry.job) assets?.pendingJobs.delete(entry.job);
  entry.job = null; entry.loadingAssetId = null;
  entry.cancelJob?.(); entry.cancelJob = undefined;
}
async function loadFace(
  assets: SceneAvatarAssets, entry: FaceEntry,
): Promise<'ok' | 'missing' | 'failed' | 'cancelled'> {
  entry.controller?.abort();
  const controller = new AbortController(); entry.controller = controller;
  const generation = ++entry.generation;
  const assetId = entry.assetId;
  entry.loadingAssetId = assetId;
  const stale = () => controller.signal.aborted
    || entry.generation !== generation
    || assets.faceEntries.get(entry.id) !== entry
    || entry.rig.disposed;
  const finish = () => {
    if (entry.generation === generation) entry.loadingAssetId = null;
  };
  const settleWithoutTexture = () => {
    const old = entry.texture;
    entry.texture = null; entry.textureAssetId = null; entry.applied = false;
    refreshFaceSlot(assets);
    if (old) disposeAvatarTexture(old);
  };
  const url = assets.urls.get(assetId);
  if (!url || entry.parentId === null || entry.face !== 'Front'
    || !assets.playerFaceParents.has(entry.parentId)) {
    settleWithoutTexture(); finish();
    return 'missing';
  }
  try {
    const tex = await assets.load(url, controller.signal);
    if (stale()) { disposeAvatarTexture(tex); return 'cancelled'; }
    tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
    const old = entry.texture;
    entry.texture = tex; entry.textureAssetId = assetId;
    refreshFaceSlot(assets);
    if (old && old !== tex) disposeAvatarTexture(old);
    finish();
    return 'ok';
  } catch {
    if (stale()) return 'cancelled';
    settleWithoutTexture(); finish();
    return 'failed';
  }
}
function trackFaceLoad(
  assets: SceneAvatarAssets, entry: FaceEntry,
): Promise<'ok' | 'missing' | 'failed' | 'cancelled'> {
  if (entry.job) assets.pendingJobs.delete(entry.job);
  entry.cancelJob?.();
  let cancel!: () => void;
  const cancelled = new Promise<'cancelled'>((resolve) => { cancel = () => resolve('cancelled'); });
  entry.cancelJob = cancel;
  const job = Promise.race([loadFace(assets, entry), cancelled]);
  entry.job = job;
  assets.pendingJobs.add(job);
  const done = () => {
    assets.pendingJobs.delete(job);
    if (entry.job === job) { entry.job = null; entry.cancelJob = undefined; }
  };
  void job.then(done, done);
  return job;
}

/**
 * Accessory Parent pindah (Dot PR65 loop2): holder yang sama
 * di-rebind ke rig tujuan tanpa dispose; detach ke Workspace /
 * non-rig melepas holder dari rig dan menyimpannya persis untuk
 * reattach berikutnya (termasuk mesh simpanan yang settle saat
 * detach, dipasang di sini).
 */
function rebindAccessory(
  assets: SceneAvatarAssets, state: AccessoryEntry, parentId: string | null,
): void {
  if (parentId === state.parentId) return;
  if (state.attached) state.rig.detachAccessory(state.id);
  state.parentId = parentId;
  const rig = parentId ? assets.rigs.get(parentId) : undefined;
  if (rig && !rig.disposed && !rig.group.userData.runtimeNpc) {
    state.rig = rig; state.attached = true;
    rig.attachAccessory(state.id, state.spec.target, state.holder);
  } else {
    state.attached = false;
  }
}
function destroyAccessory(
  assets: SceneAvatarAssets, state: AccessoryEntry,
  objectsById: Map<string, THREE.Object3D>,
): void {
  if (state.attached) state.rig.removeAccessory(state.id);
  else disposeAccessoryHolder(state.holder);
  state.attached = false;
  assets.accessories.delete(state.id);
  if (assets.handleOwners.get(state.handleId) === state.id) {
    assets.handleOwners.delete(state.handleId);
  }
  if (objectsById.get(state.id)?.userData.clothingEntry === state) {
    objectsById.delete(state.id);
  }
  if (objectsById.get(state.handleId)?.userData.clothingEntry === state) {
    objectsById.delete(state.handleId);
  }
}
/**
 * Lepas proxy generik Handle tanpa pemilik (part Workspace biasa)
 * saat Handle masuk ke Accessory (loop4): satu Handle hanya boleh
 * tampil sekali — sebagai holder aksesori ATAU proxy generik,
 * tidak dua-duanya. Dummy aksesori/pending bukan proxy generik.
 */
function removeGenericHandleProxy(
  objectsById: Map<string, THREE.Object3D>, handleId: string,
): void {
  const obj = objectsById.get(handleId);
  if (!obj || obj.userData.clothingEntry || obj.userData.pendingAccessory) return;
  // Sever melepas material handle; jangan dispose ulang via traversal.
  if (obj.userData.instancedRef) severInstancedRef(obj);
  else disposeScene(obj);
  obj.removeFromParent();
  objectsById.delete(handleId);
}
/**
 * Handle attached pergi/hancur/tergantikan (loop4): holder +
 * mesh simpanan di-dispose tepat sekali, job mesh tertunda
 * dibatalkan (publish terlambat terinvalidasi), kepemilikan
 * dibersihkan, dan Accessory menjadi pending tanpa Handle —
 * spec attach dipertahankan supaya Handle pengganti / yang
 * kembali menempel persis, tapi Accessory ini tidak lagi bisa
 * menghidupkan Handle yang sudah pergi.
 */
function clearAttachedHandle(
  assets: SceneAvatarAssets, state: AccessoryEntry,
  objectsById: Map<string, THREE.Object3D>,
): PendingAccessory {
  if (state.attached) state.rig.removeAccessory(state.id);
  else disposeAccessoryHolder(state.holder);
  state.attached = false;
  assets.accessories.delete(state.id);
  if (assets.handleOwners.get(state.handleId) === state.id) {
    assets.handleOwners.delete(state.handleId);
  }
  if (objectsById.get(state.handleId)?.userData.clothingEntry === state) {
    objectsById.delete(state.handleId);
  }
  const rig = state.parentId ? assets.rigs.get(state.parentId) : undefined;
  const pending: PendingAccessory = {
    rig: rig && !rig.disposed ? rig : null,
    type: undefined, parentId: state.parentId, handle: null, spec: state.spec,
  };
  assets.pendingAccessories.set(state.id, pending);
  const dummy = new THREE.Object3D();
  dummy.userData.pendingAccessory = pending;
  objectsById.set(state.id, dummy);
  return pending;
}
/**
 * Bersihkan kepemilikan Handle dari pemilik lamanya, attached
 * maupun pending (loop4); Accessory pemilik lama tetap hidup
 * sebagai pending tanpa Handle.
 */
function clearHandleOwnership(
  assets: SceneAvatarAssets, handleId: string, ownerId: string,
  objectsById: Map<string, THREE.Object3D>,
): void {
  const state = assets.accessories.get(ownerId);
  if (state && state.handleId === handleId) {
    clearAttachedHandle(assets, state, objectsById);
    return;
  }
  const pending = assets.pendingAccessories.get(ownerId);
  if (pending?.handle?.id === handleId) pending.handle = null;
  if (assets.handleOwners.get(handleId) === ownerId) {
    assets.handleOwners.delete(handleId);
  }
  const dummy = objectsById.get(handleId);
  if (dummy?.userData.clothingEntry) objectsById.delete(handleId);
}
/**
 * Catat Handle sebagai milik pending accessory tujuan (loop4).
 * Seed pertama / Handle pengganti memakai snapshot penuh walau
 * `changed` hanya Parent (loop3); entry berikutnya dari Handle
 * yang sama merge per-key yang benar-benar berubah.
 */
function seedPendingHandle(
  assets: SceneAvatarAssets, accessoryId: string, pending: PendingAccessory,
  entry: DirtyEntry, objectsById: Map<string, THREE.Object3D>,
): void {
  removeGenericHandleProxy(objectsById, entry.id);
  const seeded = pending.handle?.id !== entry.id;
  const props = seeded ? {} : pending.handle!.props;
  if (seeded || !entry.changed) Object.assign(props, entry.props);
  else for (const key of entry.changed) {
    if (key in entry.props) (props as Record<string, unknown>)[key] =
      (entry.props as Record<string, unknown>)[key];
  }
  pending.handle = { id: entry.id, props };
  assets.handleOwners.set(entry.id, accessoryId);
}
/** Pasang pending accessory yang rig + Handle-nya sudah diketahui. */
function attachPendingAccessory(
  assets: SceneAvatarAssets, id: string, pending: PendingAccessory,
  objectsById: Map<string, THREE.Object3D>,
): boolean {
  const { rig, handle } = pending;
  if (!rig || rig.disposed || rig.group.userData.runtimeNpc || !handle) return false;
  const size = new THREE.Vector3(...(handle.props.Size ?? [1, 1, 1]));
  // Spec yang dipertahankan (Handle sebelumnya pergi) menang atas
  // tebakan AccessoryType; Size/Color/Transparency tetap dari
  // snapshot Handle yang masuk.
  const kept = pending.spec;
  const target = kept?.target
    ?? (/neck|shoulder|front|back|waist/i.test(pending.type ?? '') ? 'Torso' : 'Head');
  const color = handle.props.Color
    ? new THREE.Color().setRGB(...handle.props.Color, THREE.SRGBColorSpace)
    : kept ? new THREE.Color(kept.color)
    : new THREE.Color(0xc4281c);
  const transparency = handle.props.Transparency ?? kept?.transparency;
  const spec: AccessoryHandleSpec = { id, target, size, color,
    offset: kept ? kept.offset.clone()
      : target === 'Head' ? new THREE.Vector3(0, 1.05, 0) : new THREE.Vector3(0, 0, -0.65),
    ...(kept?.rotation ? { rotation: kept.rotation.clone() } : {}),
    ...(transparency === undefined ? {} : { transparency }) };
  const state: AccessoryEntry = { rig, id, holder: rig.addAccessory(spec), size,
    handleId: handle.id, parentId: pending.parentId, attached: true, spec };
  assets.pendingAccessories.delete(id);
  assets.accessories.set(id, state);
  assets.handleOwners.set(handle.id, id);
  for (const key of [id, handle.id]) {
    const dummy = new THREE.Object3D();
    dummy.userData.clothingEntry = state; dummy.userData.rigAccessoryMesh = state.holder;
    objectsById.set(key, dummy);
  }
  return true;
}

function refreshBodyColors(assets: SceneAvatarAssets, rig: CharacterRig | null | undefined, groups?: Set<BodyColorKey>): void {
  if (!rig || rig.disposed) return;
  rig.resetBodyColorsToBase(groups);
  const attached = [...assets.bodyColors.values()].filter((st) => st.rig === rig).sort((a, b) => a.seq - b.seq);
  for (const st of attached) {
    for (const [group, color] of Object.entries(st.colors)) {
      if (color && (!groups || groups.has(group as BodyColorKey))) rig.setBodyColorGroup(group as BodyColorKey, color);
    }
  }
}

function accessorySpec(character: CharacterModel, entry: CharacterModel['accessories'][number]): AccessoryHandleSpec {
  const { inst, handle, attachments } = entry;
  const attachment = attachments.find((i) => i.className === 'Attachment' && /hat|hair|face|waist|back|front|neck|shoulder/i.test(i.name));
  const hint = attachment?.name ?? getEnumName(inst, 'AccessoryType') ?? '';
  const cf = getCFrame(handle);
  const torsoInst = character.limbs.get(
    character.rigType === 'R15' ? 'UpperTorso' : 'Torso');
  const torso = torsoInst ? getCFrame(torsoInst) : null;
  const target = /hat|hair|face/i.test(hint) ? 'Head' : /waist|back|front|neck|shoulder/i.test(hint) ? 'Torso'
    : !cf || (torso && cf.position[1] > torso.position[1]) ? 'Head' : 'Torso';
  const targetInst = character.limbs.get(
    target === 'Torso' && character.rigType === 'R15' ? 'UpperTorso' : target);
  const targetCf = targetInst ? getCFrame(targetInst) : null;
  const offset = new THREE.Vector3(0, target === 'Head' ? 1.05 : 0, target === 'Torso' ? -0.65 : 0);
  const rotation = new THREE.Quaternion();
  if (cf && targetCf) {
    cframeToMatrix4(targetCf).invert().multiply(cframeToMatrix4(cf)).decompose(offset, rotation, new THREE.Vector3());
    offset.clampScalar(-4, 4);
  }
  return { id: inst.id, target, offset, rotation, size: getVector3(handle, 'Size') ?? new THREE.Vector3(1, 1, 1),
    color: partColor(handle) ?? 0xc4281c, transparency: getNumber(handle, 'Transparency') ?? 0 };
}

interface RuntimeNpcChanges {
  entries: DirtyEntry[];
  structural: Set<string>;
  visual: Set<string>;
  appearance: Set<string>;
  destroyed: Set<string>;
}

interface RuntimeNpc {
  rig: CharacterRig;
  animation: SceneCharacterRig;
  anchorId: string;
  /** HumanoidRootPart, proxy pengikut utama bila anchor hancur. */
  rootId: string | undefined;
  humanoidId: string;
  limbs: Map<string, LimbName | undefined>;
  /** Anggota yang dihancurkan setelah rig terbentuk tidak muncul kembali. */
  missing: Map<LimbName, BundleInstance>;
  /** Transform rig relatif tiap proxy anggota/HRP hidup, terekam
   * tiap sinkron visual. Anchor (Torso/UpperTorso) yang di-Destroy
   * tidak membekukan rig: pose diteruskan dari proxy hidup pertama
   * (HRP, lalu anggota lain) dengan offset+rotasi terekam ini,
   * termasuk gerak MoveTo pada batch Destroy yang sama. */
  follow: Map<string, { offset: THREE.Vector3; rotation: THREE.Quaternion }>;
}

/** Topologi + snapshot properti NPC terpisah dari objek Three. Dirty
 * CFrame/Color saja tidak memicu scan subtree atau rebuild rig. */
class RuntimeNpcRegistry {
  readonly active = new Map<string, RuntimeNpc>();
  private readonly nodes = new Map<string, BundleInstance>();
  private readonly children = new Map<string, Set<string>>();
  private readonly authored = new Set<string>();
  private readonly destroyed = new Set<string>();
  private readonly syntheticWorkspaceId: string;

  constructor(instances: BundleInstance[]) {
    for (const inst of instances) {
      this.authored.add(inst.id);
      this.store(inst);
    }
    const base = 'service:Workspace';
    let id = base;
    for (let suffix = 1; this.authored.has(id); suffix++) id = `${base}#synthetic-${suffix}`;
    this.syntheticWorkspaceId = id;
  }

  parentOf(id: string): string | null {
    return this.nodes.get(id)?.parentId ?? null;
  }

  isModel(id: string | null): id is string {
    return id !== null && !this.authored.has(id) && this.nodes.get(id)?.className === 'Model';
  }

  /** Parent akhir valid di Luau, tetapi jika dua node bertukar
   * posisi, urutan entry bisa membentuk siklus sementara. */
  private *ancestors(id: string): Iterable<string> {
    const seen = new Set<string>();
    for (let cursor: string | null = id; cursor !== null && !seen.has(cursor); cursor = this.parentOf(cursor)) {
      seen.add(cursor);
      yield cursor;
    }
  }

  private inNpc(id: string): boolean {
    for (const cursor of this.ancestors(id)) if (this.isModel(cursor)) return true;
    return false;
  }

  inWorkspace(id: string): boolean {
    for (const cursor of this.ancestors(id)) {
      if (cursor === this.syntheticWorkspaceId || this.nodes.get(cursor)?.className === 'Workspace') return true;
    }
    return false;
  }

  private store(inst: BundleInstance): void {
    const old = this.nodes.get(inst.id);
    this.nodes.set(inst.id, inst);
    if (old && old.parentId === inst.parentId) return;
    if (old?.parentId != null) this.unlink(old.parentId, inst.id);
    if (inst.parentId === null) return;
    const siblings = this.children.get(inst.parentId) ?? new Set<string>();
    siblings.add(inst.id);
    this.children.set(inst.parentId, siblings);
  }

  private unlink(parentId: string, childId: string): void {
    const siblings = this.children.get(parentId);
    if (siblings?.delete(childId) && siblings.size === 0) this.children.delete(parentId);
  }

  private *subtree(root: string): Iterable<string> {
    const stack = [root];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      yield id;
      for (const child of this.children.get(id) ?? []) stack.push(child);
    }
  }

  /** Tombstone hanya melengkapi anggota yang sudah pernah tampil.
   * Anggota baru dengan nama yang sama menggantikan tombstone; part
   * yang sekadar pindah/rename tidak mendapat pengecualian ini. */
  analyze(id: string, missing: Map<LimbName, BundleInstance>): CharacterModel | null {
    const children = new Map<string, BundleInstance[]>();
    for (const parent of this.subtree(id)) {
      const kids = [...(this.children.get(parent) ?? [])].map((child) => this.nodes.get(child)!);
      if (parent === id) {
        const present = new Set(kids.map(canonicalLimbName));
        for (const [name, removed] of missing) {
          if (present.has(name)) missing.delete(name);
          else kids.push(removed);
        }
      }
      if (kids.length > 0) children.set(parent, kids);
    }
    return analyzeCharacterModel(this.nodes.get(id)!, children, { requireComplete: true, isPlayer: false });
  }

  update(batch: readonly DirtyEntry[]): RuntimeNpcChanges {
    const entries: DirtyEntry[] = [];
    const structural = new Set<string>();
    const visual = new Set<string>();
    const appearance = new Set<string>();
    const dead = new Map<string, DirtyEntry | undefined>();
    const moved = new Set<string>();
    const affect = (id: string) => {
      for (const cursor of this.ancestors(id)) if (this.isModel(cursor)) structural.add(cursor);
    };
    for (const entry of batch) {
      const { id, className, props, changed } = entry;
      // ID karakter lokal dipakai ulang saat respawn. Remove
      // replika storage bukan Destroy server dan ID bisa kembali.
      if (entry.replicaRemoved) continue;
      if (entry.characterPart || id === 'character:local' || id.startsWith('character:local/')) {
        entries.push(entry); continue;
      }
      if (this.destroyed.has(id)) continue;
      const old = this.nodes.get(id);
      if (entry.destroyed) { dead.set(id, entry); continue; }
      if (!old && this.destroyed.has(entry.parentId ?? '')) continue;
      const wasInNpc = this.inNpc(id);
      const applies = (key: string) => !old || !changed || changed.includes(key);
      const parentId = !old || applies('Parent') ? entry.parentId : old.parentId;
      const name = !old || applies('Name') ? entry.name : old.name;
      const topology = !old || parentId !== old.parentId || name !== old.name;
      if (topology) affect(id);
      if (topology || (MESH_CLASSES.has(className) && props.Transparency !== undefined && applies('Transparency'))) {
        const properties = { ...old?.properties };
        if (MESH_CLASSES.has(className) && props.Transparency !== undefined && applies('Transparency')) {
          properties.Transparency = props.Transparency;
        }
        this.store({ id, className, name, parentId, properties });
      }
      const inNpc = this.inNpc(id);
      if (topology) {
        affect(id);
        if ((old && parentId !== old.parentId) || (!old && inNpc)) moved.add(id);
      } else if (MESH_CLASSES.has(className) && old) {
        // Batas terlihat part kustom mengikuti Transparency server,
        // bukan LTM client yang hanya menyembunyikan objek per pemain.
        const wasVisible = (getNumber(old, 'Transparency') ?? 0) < 1;
        const isVisible = (getNumber(this.nodes.get(id)!, 'Transparency') ?? 0) < 1;
        if (wasVisible !== isVisible) affect(id);
        const npc = parentId ? this.active.get(parentId) : undefined;
        if (npc && parentId) {
          // CFrame anggota/HRP mana pun memicu sinkron visual:
          // anchor hidup menentukan pose, anchor hancur diteruskan
          // proxy hidup; rekaman offset ikut segar tiap flush.
          if (npc.limbs.has(id) && (applies('CFrame')
            || (id === npc.anchorId && applies('Size')))) visual.add(parentId);
          if ((id === npc.anchorId && applies('Size')) || (npc.limbs.has(id)
            && (applies('Color') || applies('Transparency') || applies('LocalTransparencyModifier')))) appearance.add(parentId);
        }
      }
      entries.push(wasInNpc || inNpc ? { ...entry, parentId, name } : entry);
    }
    // Parent final menang: anak yang benar-benar pindah sebelum
    // Model dihancurkan tidak ikut tersapu bersama subtree lama.
    const explicitlyDead = [...dead.keys()];
    const npcDead = new Set<string>();
    for (const root of explicitlyDead) {
      affect(root);
      for (const id of this.subtree(root)) {
        if (!this.inNpc(id)) continue;
        if (!dead.has(id)) dead.set(id, undefined);
        npcDead.add(id);
      }
    }
    const deadNodes = new Map<string, BundleInstance>();
    for (const id of dead.keys()) {
      const node = this.nodes.get(id);
      if (node) deadNodes.set(id, node);
      const parent = node?.parentId;
      const npc = parent ? this.active.get(parent) : undefined;
      const limb = npc?.limbs.get(id);
      if (npc && limb && node && parent && !dead.has(parent)) npc.missing.set(limb, node);
      if (parent) this.unlink(parent, id);
      this.children.delete(id);
      this.nodes.delete(id);
      if (npcDead.has(id) && node?.className === 'Model') this.destroyed.add(id);
    }
    // Luau normalnya mengirim dirty semua descendant saat pindah.
    // Lengkapi batch parsial supaya proxy part, termasuk calon rig
    // belum lengkap, ikut hilang/muncul lewat ancestry yang sama.
    const ancestry = new Set<string>();
    for (const root of moved) {
      if (dead.has(root)) continue;
      for (const id of this.subtree(root)) {
        if (ancestry.has(id) || !this.inNpc(id)) continue;
        ancestry.add(id);
        if (this.isModel(id)) structural.add(id);
      }
    }
    const entryIds = new Set(entries.map((entry) => entry.id));
    const stub = (id: string, node: BundleInstance | undefined, destroyed: boolean): DirtyEntry => ({
      id, className: node?.className ?? '', name: node?.name ?? '', parentId: node?.parentId ?? null,
      destroyed, inWorkspace: !destroyed && this.inWorkspace(id), changed: [destroyed ? 'Destroyed' : 'Parent'],
      characterPart: false, gui: false, positionChanged: false, props: {},
    });
    // Simpan kelas entri destroy asli dan lengkapi descendant yang
    // tak disebut (cleanup BodyColors/pakaian/aksesori juga memakai kelas).
    for (const [id, entry] of dead) entries.push(entry ?? stub(id, deadNodes.get(id), true));
    for (const id of ancestry) {
      const node = this.nodes.get(id)!;
      if (!entryIds.has(id) && !this.authored.has(id) && MESH_CLASSES.has(node.className)) {
        entries.push(stub(id, node, false));
      }
    }
    return {
      structural, visual, appearance, destroyed: new Set(dead.keys()),
      entries: entries.filter((entry) => entry.destroyed || !dead.has(entry.id)).map((entry) => {
        if (entry.destroyed || entry.characterPart || !ancestry.has(entry.id)) return entry;
        // Entry props + pindah ancestor dalam batch yang sama:
        // flag Parent harus ikut walau snapshot awal props-saja.
        const changed = !entry.changed || entry.changed.includes('Parent') ? entry.changed : [...entry.changed, 'Parent'];
        return { ...entry, changed, parentId: this.parentOf(entry.id), inWorkspace: this.inWorkspace(entry.id) };
      }),
    };
  }
}

function toggleNpcProxy(obj: THREE.Object3D, hidden: boolean, limb?: THREE.Mesh): void {
  if (hidden) obj.userData.runtimeNpcProxy = true;
  else delete obj.userData.runtimeNpcProxy;
  if (limb) obj.userData.rigLimbMesh = limb;
  else delete obj.userData.rigLimbMesh;
  const ref = obj.userData.instancedRef as InstancedRef | undefined;
  if (ref) writeInstanceMatrix(ref, obj);
  else obj.visible = !hidden && !obj.userData.outsideWorkspace && !obj.userData.meshRegistryHidden;
}

/** Proxy part tetap sumber transform Roblox (lampu/collider juga
 * memakainya), tetapi tak ikut render selama mesh rig mewakilinya.
 * Update ini selesai dalam flush yang sama dengan setNpcState. */
function syncRuntimeNpcs(
  scene: THREE.Scene, objects: Map<string, THREE.Object3D>, registry: RuntimeNpcRegistry,
  { structural, visual, appearance, destroyed }: RuntimeNpcChanges,
): number {
  const assets = scene.userData.avatarAssets as SceneAvatarAssets;
  const animations = scene.userData.characterRigs as SceneCharacterRig[];
  const runtimeReport = scene.userData.renderReport as RenderReport;
  let applied = 0;
  const release = (id: string, npc: RuntimeNpc) => {
    const { rig } = npc;
    registry.active.delete(id);
    assets.rigs.delete(id);
    assets.humanoidOwners.delete(npc.humanoidId);
    const animationIndex = animations.indexOf(npc.animation);
    if (animationIndex >= 0) animations.splice(animationIndex, 1);
    for (const partId of npc.limbs.keys()) {
      const part = objects.get(partId);
      if (part) toggleNpcProxy(part, false);
    }
    for (const state of assets.bodyColors.values()) if (state.rig === rig) state.rig = null;
    for (const state of assets.garments.values()) {
      if (state.rig !== rig) continue;
      cancelGarmentLoad(assets, state);
      state.rig = null; state.modelId = null; state.applied = false;
    }
    rig.group.removeFromParent();
    rig.dispose();
    runtimeReport.characterRigs--;
    applied++;
  };
  // Lepas seluruh binding lama sebelum memasang pasangan baru:
  // reparent anggota antar-NPC dalam satu batch tidak bergantung urutan.
  const install: CharacterModel[] = [];
  // Rebuild (pengganti anggota/HRP pindah) saat anchor sudah
  // hancur: pose + rekaman offset rig lama diteruskan ke rig baru,
  // kalau tidak rig baru lahir tanpa sumber transform dan beku.
  const carry = new Map<string, {
    position: THREE.Vector3; quaternion: THREE.Quaternion;
    scale: number; follow: RuntimeNpc['follow'];
  }>();
  for (const id of structural) {
    const old = registry.active.get(id);
    const character = registry.isModel(id) && registry.inWorkspace(id)
      ? registry.analyze(id, old?.missing ?? new Map()) : null;
    const anchorId = character?.limbs.get(character.rigType === 'R15' ? 'UpperTorso' : 'Torso')?.id;
    if (!character || !anchorId || (!objects.has(anchorId) && old?.anchorId !== anchorId)) {
      if (old) release(id, old);
      continue;
    }
    // Anggota hancur tetap diwakili sebagai lubang di rig aktif.
    // Pengganti/rename/set rig baru membangun ulang binding bila
    // perlu. HRP bukan anggota kanonis: HRP hancur/pindah/diganti
    // hanya mengganti binding proxy pengikut, bukan membongkar rig
    // (pakaian/warna/pose dan lubang anchor tetap utuh).
    const limbIds = [...character.canonicalById.keys()];
    const oldLimbIds = old ? [...old.limbs].filter(([, name]) => name).map(([partId]) => partId) : [];
    const unchanged = old && old.rig.rigType === character.rigType && old.anchorId === anchorId
      && limbIds.length === oldLimbIds.length && limbIds.every((partId) =>
        old.limbs.get(partId) === character.canonicalById.get(partId));
    if (unchanged) {
      const nextLimbs = new Map<string, LimbName | undefined>();
      for (const [key, inst] of character.limbs) {
        if (!key.startsWith('Accessory:')) nextLimbs.set(inst.id, character.canonicalById.get(inst.id));
      }
      for (const partId of old.limbs.keys()) {
        if (nextLimbs.has(partId)) continue;
        const part = objects.get(partId);
        if (part) toggleNpcProxy(part, false);
        old.follow.delete(partId);
      }
      old.limbs = nextLimbs;
      old.rootId = character.limbs.get('HumanoidRootPart')?.id;
      if (old.humanoidId !== character.humanoidId) {
        assets.humanoidOwners.delete(old.humanoidId);
        old.humanoidId = character.humanoidId!;
        assets.humanoidOwners.set(old.humanoidId, { rig: old.rig, parentId: id });
      }
      for (const [name, removed] of old.missing) {
        if (destroyed.has(removed.id)) {
          old.rig.removeLimb(name);
          applied++;
        }
      }
      visual.add(id);
      appearance.add(id);
    } else {
      if (old) {
        carry.set(id, {
          position: old.rig.group.position.clone(),
          quaternion: old.rig.group.quaternion.clone(),
          scale: old.rig.group.scale.y, follow: old.follow,
        });
        release(id, old);
      }
      install.push(character);
    }
  }
  for (const character of install) {
    const limbs = new Map<string, LimbName | undefined>();
    const partColors: Partial<Record<LimbName, THREE.Color>> = {};
    for (const [key, inst] of character.limbs) {
      if (key.startsWith('Accessory:')) continue;
      const name = character.canonicalById.get(inst.id);
      limbs.set(inst.id, name);
      const obj = objects.get(inst.id);
      if (name && obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
        partColors[name] = obj.material.color.clone();
      }
    }
    const group = buildAvatar({ rigType: character.rigType, partColors, basePartColors: partColors, contactShadow: 'standard' });
    const rig = rigOf(group)!;
    const id = character.modelId;
    group.name = character.limbs.get(rig.anchorLimbName)!.name;
    group.userData.characterRig = true;
    group.userData.runtimeNpc = id;
    const animation = { group, prevPosition: new THREE.Vector3() };
    const npc: RuntimeNpc = { rig, animation, anchorId: character.limbs.get(rig.anchorLimbName)!.id,
      rootId: character.limbs.get('HumanoidRootPart')?.id,
      humanoidId: character.humanoidId!, limbs, missing: new Map<LimbName, BundleInstance>(),
      follow: new Map() };
    const carried = carry.get(id);
    if (carried) {
      group.position.copy(carried.position);
      group.quaternion.copy(carried.quaternion);
      group.scale.setScalar(carried.scale);
      npc.follow = carried.follow;
    }
    for (const inst of character.limbs.values()) {
      const canonical = character.canonicalById.get(inst.id);
      if (canonical && !objects.has(inst.id)) {
        npc.missing.set(canonical, inst);
        rig.removeLimb(canonical);
      }
    }
    registry.active.set(id, npc);
    assets.rigs.set(id, rig);
    assets.humanoidOwners.set(npc.humanoidId, { rig, parentId: id });
    scene.add(group);
    const bodyGroups = new Set<BodyColorKey>();
    for (const state of assets.bodyColors.values()) {
      if (state.parentId !== id) continue;
      state.rig = rig;
      for (const key of Object.keys(state.colors) as BodyColorKey[]) bodyGroups.add(key);
    }
    if (bodyGroups.size > 0) refreshBodyColors(assets, rig, bodyGroups);
    for (const state of assets.garments.values()) {
      if (state.parentId !== id) continue;
      state.rig = rig; state.modelId = id;
      if (!state.texture || state.textureAssetId !== state.assetId) void trackGarmentLoad(assets, state);
    }
    for (const kind of ['shirt', 'pants', 'graphic'] as const) refreshGarmentSlot(assets, rig, kind);
    visual.add(id);
    appearance.add(id);
    runtimeReport.characterRigs++;
    const label = `CharacterRig(${rig.rigType})`;
    if (!runtimeReport.shapesUsed.includes(label)) runtimeReport.shapesUsed.push(label);
    applied++;
  }
  for (const id of visual) {
    const npc = registry.active.get(id);
    if (!npc) continue;
    const { rig } = npc;
    const anchor = objects.get(npc.anchorId);
    if (anchor) {
      const height = (anchor.userData.baseSize as THREE.Vector3).y * anchor.scale.y;
      const scale = THREE.MathUtils.clamp(height / rig.anchorHeight, 0.25, 4);
      rig.group.scale.setScalar(scale);
      rig.group.quaternion.copy(anchor.quaternion);
      rig.group.position.copy(anchor.position).sub(new THREE.Vector3(0, rig.anchorOffsetY * scale, 0)
        .applyQuaternion(anchor.quaternion));
    } else {
      // Anchor di-Destroy: mesh anchor jadi lubang, tetapi rig
      // tetap mengikuti proxy hidup (HRP lebih dulu, lalu Head/
      // LowerTorso/anggota lain) memakai offset+rotasi relatif
      // terekam; skala terakhir dipertahankan. Tanpa proxy hidup
      // tersisa rig memang tidak punya sumber gerak lagi.
      const byName = (name: LimbName) => [...npc.limbs]
        .find(([, limb]) => limb === name)?.[0];
      const followId = [npc.rootId, byName('Head'), byName('LowerTorso'),
        ...npc.limbs.keys()].find((partId) => partId !== undefined
        && partId !== npc.anchorId && objects.has(partId) && npc.follow.has(partId));
      const proxy = followId ? objects.get(followId) : undefined;
      const rel = followId ? npc.follow.get(followId) : undefined;
      if (proxy && rel) {
        rig.group.quaternion.copy(proxy.quaternion).multiply(rel.rotation);
        rig.group.position.copy(rel.offset).applyQuaternion(proxy.quaternion)
          .add(proxy.position);
      }
    }
    // Rekam ulang offset relatif semua proxy hidup dari pose final
    // flush ini (proxy sudah ter-update sebelum syncRuntimeNpcs),
    // dan buang rekaman proxy yang sudah tidak ada.
    for (const partId of npc.limbs.keys()) {
      const part = objects.get(partId);
      if (!part) { npc.follow.delete(partId); continue; }
      const inv = part.quaternion.clone().invert();
      npc.follow.set(partId, {
        offset: rig.group.position.clone().sub(part.position).applyQuaternion(inv),
        rotation: inv.multiply(rig.group.quaternion),
      });
    }
    if (!animations.includes(npc.animation)) {
      npc.animation.prevPosition.copy(rig.group.position);
      animations.push(npc.animation);
    }
  }
  for (const id of appearance) {
    const npc = registry.active.get(id);
    if (!npc) continue;
    const { rig } = npc;
    const colorGroups = new Set<BodyColorKey>();
    for (const [partId, name] of npc.limbs) {
      const obj = objects.get(partId);
      if (!obj) continue;
      const mesh = name ? rig.limbMesh(name) : undefined;
      if (!obj.userData.runtimeNpcProxy || obj.userData.rigLimbMesh !== mesh) toggleNpcProxy(obj, true, mesh);
      if (!name || !mesh) continue;
      const opacity = (1 - (obj.userData.transparency ?? 0)) * (1 - (obj.userData.localTransparencyModifier ?? 0));
      const color = obj.userData.dirtyColor as [number, number, number] | undefined;
      const previous = mesh.userData.npcColor as typeof color;
      if (color && (!previous || color.some((v, i) => v !== previous[i]))) {
        mesh.userData.npcColor = color;
        rig.setBodyColor(name, new THREE.Color().setRGB(...color, THREE.SRGBColorSpace));
        colorGroups.add(PART_COLOR_KEY[name]);
      }
      if (name === 'Head') rig.setHeadOpacity(opacity);
      if (name === rig.anchorLimbName) rig.setTorsoOpacity(opacity);
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (mat.transparent !== (opacity < 1)) mat.needsUpdate = true;
        mat.opacity = opacity; mat.transparent = opacity < 1; mat.depthWrite = opacity >= 1;
      }
      mesh.visible = opacity > 0;
      if (mesh.userData.shadowAuthored === undefined) mesh.userData.shadowAuthored = mesh.castShadow;
      const box = (mesh.geometry as THREE.BoxGeometry).parameters;
      const diagonal = Math.hypot(box.width, box.height, box.depth) * rig.group.scale.y;
      mesh.userData.shadowCasterClass = shadowCasterClass(mesh.userData.shadowAuthored, opacity, diagonal);
      mesh.castShadow = shadowCasterAllowed(mesh.userData.shadowCasterClass, scene.userData.qualityTier ?? 'standard');
    }
    if (colorGroups.size > 0 && [...assets.bodyColors.values()].some((state) => state.rig === rig)) {
      refreshBodyColors(assets, rig, colorGroups);
    }
  }
  for (const id of destroyed) assets.handleParents.delete(id);
  if (applied > 0) runtimeReport.drawCallsApprox = countDrawCalls(scene);
  return applied;
}

export interface SceneCharacterRig {
  group: THREE.Group;
  prevPosition: THREE.Vector3;
}

/**
 * Majukan animasi semua rig NPC di scene dari delta posisi anchor
 * (Torso): jalan saat bergerak, idle saat diam, pose lompat saat
 * jatuh/naik cepat. Dipanggil ProxyRenderer tiap frame.
 */
export function animateSceneCharacters(scene: THREE.Scene, dt: number): boolean {
  const rigs = scene.userData.characterRigs as SceneCharacterRig[] | undefined;
  if (!rigs || dt <= 0) return false;
  let moved = false;
  for (const entry of rigs) {
    const pos = entry.group.position;
    const vx = (pos.x - entry.prevPosition.x) / dt;
    const vy = (pos.y - entry.prevPosition.y) / dt;
    const vz = (pos.z - entry.prevPosition.z) / dt;
    if (Math.abs(vx) > 0.01 || Math.abs(vy) > 0.01 || Math.abs(vz) > 0.01) moved = true;
    entry.prevPosition.copy(pos);
    animateCharacter(entry.group, dt, {
      speed: Math.hypot(vx, vz),
      grounded: Math.abs(vy) < 2,
      verticalSpeed: vy,
    });
  }
  return moved;
}

export function buildScene(bundle: PlaytestBundle, options: BuildOptions = {}): BuiltScene {
  const errors = validateBundleSemantics(bundle, { allowAssetFallback: true });
  if (errors.length > 0) {
    throw new Error(`bundle semantic validation failed: ${errors.join('; ')}`);
  }

  const scene = new THREE.Scene();
  scene.userData.runtimeNpcs = new RuntimeNpcRegistry(bundle.instances);

  const report: RenderReport = {
    total: bundle.instances.length,
    rendered: 0, fallback: 0, nonRendered: 0,
    byClass: {}, materialsUsed: [], shapesUsed: [],
    localMeshesLoaded: 0, localMeshTriangles: 0, localSoundsLoaded: 0,
    localAnimationsLoaded: 0, localConstraintsActive: 0,
    localMoversActive: 0,
    dynamicBodies: 0,
    warnings: [...(bundle.warnings ?? [])],
    drawCallsApprox: 0, instancedGroups: 0, instancedParts: 0, distanceCullCandidates: 0, characterRigs: 0,
    playerRigType: 'R6',
  };
  scene.userData.renderReport = report;
  const warn = (code: string, instanceId: string | null, detail: string) =>
    report.warnings.push({ code, instanceId, detail });
  type Bucket = 'rendered' | 'fallback' | 'nonRendered';
  const baseMeshBuckets = new Map<string, Bucket>();
  const meshBuckets = new Map<string, Bucket | null>();
  const meshShapes = new Map<string, string>();
  let activeMeshShapes = new Set<string>();
  const meshWarnings = new Map<string, BundleWarning>();
  const count = (inst: BundleInstance, bucket: Bucket) => {
    report[bucket]++;
    const entry = (report.byClass[inst.className] ??= { rendered: 0, fallback: 0, nonRendered: 0 });
    entry[bucket]++;
  };
  const accountMesh = (inst: BundleInstance, bucket: Bucket | null, shape?: string) => {
    const previous = meshBuckets.has(inst.id) ? meshBuckets.get(inst.id) : baseMeshBuckets.get(inst.id);
    if (previous !== bucket) {
      if (previous) { report[previous]--; report.byClass[inst.className]![previous]--; }
      if (bucket) count(inst, bucket);
      if (previous && !bucket) report.total--;
      else if (!previous && bucket && (!authoredIds.has(inst.id) || meshBuckets.get(inst.id) === null)) report.total++;
      meshBuckets.set(inst.id, bucket);
    }
    if (shape) meshShapes.set(inst.id, shape); else meshShapes.delete(inst.id);
  };
  const authoredIds = new Set(bundle.instances.map((i) => i.id));

  const assetsById = new Map(bundle.assets.map((a) => [a.assetId, a]));
  const objectsById = new Map<string, THREE.Object3D>();
  const meshJobs: Promise<void>[] = [];
  const bounds = new THREE.Box3();
  const partPositions: THREE.Vector3[] = [];
  const terrainIds: string[] = [];
  let terrainWaterProps: TerrainWaterProps = {};
  const groups = new Map<string, InstanceGroup>();
  const distanceCullHandles: THREE.Object3D[] = [];
  const characters = detectCharacters(bundle);
  const playerCharacter = detectPlayerCharacter(bundle);
  report.playerRigType = playerCharacter?.rigType ?? 'R6';
  // Rig dibangun di muka per model: urutan anggota di bundle tidak
  // dijamin (Head bisa sebelum Torso), dan handle dummy tiap
  // anggota harus terhubung ke mesh rig-nya sejak awal supaya
  // dirty Transparency/Color/Destroy per-anggota mengenai mesh
  // yang tampil, bukan objek kosong (Dot PR#33 P2).
  const rigGroupByModel = new Map<CharacterModel, THREE.Group>();
  for (const character of new Set(characters.values())) {
    const group = buildAvatar({
      rigType: character.rigType,
      colors: character.colors,
      partColors: character.partColors,
      baseColors: character.baseColors,
      basePartColors: character.basePartColors,
      contactShadow: 'standard',
    });
    group.userData.characterRig = true;
    rigGroupByModel.set(character, group);
    if (character.authoredRigType
      && character.authoredRigType !== character.rigType) {
      warn('rigtype-mismatch', character.humanoidId,
        `Humanoid.RigType ${character.authoredRigType} bertentangan dengan set anggota ${character.rigType}; siluet part yang dipakai`);
    }
  }
  // Humanoid RigType=R15 authored tapi set anggota tidak lengkap /
  // part kustom: model tidak di-rig, part digambar apa adanya —
  // jangan diam-diam terlihat seperti R15 yang berhasil.
  {
    const riggedModels = new Set(
      [...characters.values()].map((c) => c.modelId));
    const kidsByParent = childrenMap(bundle);
    const byId = new Map(bundle.instances.map((i) => [i.id, i]));
    const inWorkspace = (inst: BundleInstance): boolean => {
      let cur: BundleInstance | undefined = inst;
      while (cur) {
        if (cur.className === 'Workspace') return true;
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
      return false;
    };
    for (const model of bundle.instances) {
      if (model.className !== 'Model' || riggedModels.has(model.id)
        || model.id === playerCharacter?.modelId
        || !inWorkspace(model)) continue;
      const humanoid = (kidsByParent.get(model.id) ?? [])
        .find((k) => k.className === 'Humanoid');
      if (humanoid && getEnumName(humanoid, 'RigType') === 'R15') {
        warn('r15-incomplete', humanoid.id,
          'Humanoid.RigType R15 tapi set 15 anggota tidak lengkap atau ada part kustom; part digambar apa adanya, bukan rig R15');
      }
    }
  }
  // Rig player selalu dibangun (ADR-0045): dari StarterCharacter
  // bundle bila ada, selain itu default R6. Grupnya TIDAK masuk
  // scene di sini — ProxyRenderer.enablePlayable mengadopsinya
  // sebagai avatar player; registry pakaian/aksesori/wajah di
  // bawah sudah terikat ke rig ini sejak build supaya `ready`
  // menunggu aset lokal player dan dirty runtime mengenai rig
  // yang sama.
  const playerGroup = buildAvatar({
    rigType: report.playerRigType,
    ...(playerCharacter ? {
      colors: playerCharacter.colors,
      partColors: playerCharacter.partColors,
      baseColors: playerCharacter.baseColors,
      basePartColors: playerCharacter.basePartColors,
    } : {}),
    contactShadow: 'standard',
  });
  playerGroup.name = '__avatar';
  playerGroup.userData.playerAvatar = true;
  scene.userData.playerAvatarGroup = playerGroup;
  scene.userData.playerModelId = playerCharacter?.modelId ?? null;
  if (playerCharacter) rigGroupByModel.set(playerCharacter, playerGroup);
  const playerLabel = `CharacterRig(${report.playerRigType})`;
  if (!report.shapesUsed.includes(playerLabel)) {
    report.shapesUsed.push(playerLabel);
  }
  const characterRigs: SceneCharacterRig[] = [];
  scene.userData.characterRigs = characterRigs;

  const avatarUrls = localImagePaths(bundle.assets);
  for (const [id, path] of avatarUrls) {
    if (path.split('?')[0]!.split('/').includes('..')) avatarUrls.delete(id);
    else if (options.resolveAssetUrl) avatarUrls.set(id, options.resolveAssetUrl(path));
  }
  const avatarAssets: SceneAvatarAssets = { urls: avatarUrls, load: options.loadDecalImage ?? loadDecalImage,
    rigs: new Map(), garments: new Map(), faces: new Map(),
    accessories: new Map(), pendingAccessories: new Map(), handleOwners: new Map(),
    handleParents: new Map(),
    pendingJobs: new Set(),
    nextGarmentSeq: 0,
    playerRig: rigOf(playerGroup)!,
    playerModelId: playerCharacter?.modelId ?? null,
    faceEntries: new Map(), transferredFaceIds: new Set(),
    playerFaceParents: new Set(['character:local/head']),
    bodyColors: new Map(), humanoidOwners: new Map(),
    formerHumanoidOwners: new Map(), humanoidCandidates: new Map(),
    orphanHandles: new Map() };
  // Alias rig player: pakaian/aksesori/BodyColors/Humanoid dirty
  // boleh ber-parent StarterCharacter maupun Character lokal
  // runtime (character:local) — keduanya rig yang sama.
  avatarAssets.rigs.set('character:local', avatarAssets.playerRig);
  avatarAssets.humanoidOwners.set('character:local/humanoid',
    { rig: avatarAssets.playerRig, parentId: 'character:local' });
  if (playerCharacter) {
    avatarAssets.rigs.set(playerCharacter.modelId, avatarAssets.playerRig);
    const head = playerCharacter.limbs.get('Head');
    if (head) avatarAssets.playerFaceParents.add(head.id);
  }
  scene.userData.avatarAssets = avatarAssets;
  const avatarHandled = new Set<string>();
  const preloadedFaces = new Map<string, THREE.Texture[]>();
  const faceLoad = new AbortController();
  scene.userData.disposeAvatarImages = () => {
    faceLoad.abort();
    for (const textures of preloadedFaces.values()) for (const tex of textures) disposeAvatarTexture(tex);
    preloadedFaces.clear();
  };
  // BodyColors authored di luar rig: seed warna tersetel supaya
  // reparent ke rig tanpa tulis ulang tetap menerapkan warnanya.
  for (const inst of bundle.instances) {
    if (inst.className !== 'BodyColors'
      || avatarAssets.bodyColors.has(inst.id)) continue;
    const colors: Partial<Record<BodyColorKey, THREE.Color>> = {};
    for (const key of ['head', 'torso', 'leftArm', 'rightArm',
      'leftLeg', 'rightLeg'] as BodyColorKey[]) {
      const prop = `${key[0]!.toUpperCase()}${key.slice(1)}`;
      let color = getColor3(inst, `${prop}Color3`);
      if (!color) {
        const bc = getBrickColorNumber(inst, `${prop}Color`);
        if (bc !== null && BRICK_COLORS[bc] !== undefined) {
          color = new THREE.Color(BRICK_COLORS[bc]);
        }
      }
      if (color) colors[key] = color;
    }
    avatarAssets.bodyColors.set(inst.id, {
      rig: null, parentId: inst.parentId,
      seq: ++avatarAssets.nextGarmentSeq, colors,
    });
  }
  for (const [character, group] of rigGroupByModel) {
    const rig = rigOf(group)!;
    avatarAssets.rigs.set(character.modelId, rig);
    if (character.humanoidId && !character.isPlayer) {
      // Humanoid StarterCharacter adalah template spawn, bukan
      // rig aktif: hanya Humanoid Character lokal yang mengubah
      // avatar hidup (konsisten dengan record Luau terpisah).
      avatarAssets.humanoidOwners.set(character.humanoidId,
        { rig, parentId: character.modelId });
      for (const h of character.humanoids) {
        avatarAssets.humanoidCandidates.set(h.id, {
          parentId: character.modelId, rigType: h.rigType,
        });
      }
    }
    // Semua kandidat authored terdaftar; pemenang awal (pertama)
    // seq tertinggi, duplikat terpromosi saat pemenang hilang.
    for (const candidate of [...character.bodyColorsCandidates].reverse()) {
      avatarAssets.bodyColors.set(candidate.id, {
        rig, parentId: character.modelId,
        seq: ++avatarAssets.nextGarmentSeq,
        colors: Object.fromEntries(Object.entries(candidate.colors)
          .map(([k, v]) => [k, new THREE.Color(v)])),
      });
    }
    if (character.isPlayer) {
      // Anggota StarterCharacter diwakili rig player: hitung
      // rendered + handle dummy per anggota (dirty warna/
      // transparansi/destroy mengenai mesh rig), jangan digambar
      // dobel sebagai kotak di posisi authored-nya.
      for (const [key, inst] of character.limbs) {
        if (key.startsWith('Accessory:')) continue;
        avatarHandled.add(inst.id);
        const canonical = character.canonicalById.get(inst.id);
        const dummy = new THREE.Object3D();
        if (canonical) {
          // Metadata selalu: sesudah switch RigType anggota ini
          // bisa punya mesh, binding harus bisa diperbarui.
          dummy.userData.avatarRig = rig;
          dummy.userData.rigLimbName = canonical;
        }
        const authoredTransparency = getNumber(inst, 'Transparency') ?? 0;
        dummy.userData.transparency = authoredTransparency;
        if (canonical === 'Head') {
          rig.setHeadOpacity(1 - authoredTransparency);
        }
        if (canonical === rig.anchorLimbName) {
          rig.setTorsoOpacity(1 - authoredTransparency);
        }
        if (canonical && rig.limbMesh(canonical)) {
          dummy.userData.rigLimbMesh = rig.limbMesh(canonical);
          const transparency = authoredTransparency;
          if (transparency > 0) {
            dummy.userData.transparency = transparency;
            const mesh = rig.limbMesh(canonical)!;
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const mat of mats) {
              mat.opacity = 1 - transparency;
              mat.transparent = mat.opacity < 1;
              mat.depthWrite = mat.opacity >= 1;
            }
          }
        }
        objectsById.set(inst.id, dummy);
        if (!canonical && authoredTransparency < 1) {
          count(inst, 'nonRendered'); baseMeshBuckets.set(inst.id, 'nonRendered');
          warn('player-custom-part', inst.id,
            'HumanoidRootPart StarterCharacter terlihat tidak digambar di rig player prosedural');
        } else if (canonical && !rig.partNames().includes(canonical)) {
          // Anggota rig lain tidak diwakili rig player ini.
          count(inst, 'nonRendered'); baseMeshBuckets.set(inst.id, 'nonRendered');
          warn('player-custom-part', inst.id,
            `Anggota ${canonical} bukan bagian rig ${rig.rigType} player; tidak digambar`);
        } else {
          count(inst, 'rendered'); baseMeshBuckets.set(inst.id, 'rendered');
        }
      }
      for (const inst of character.customParts) {
        avatarHandled.add(inst.id);
        count(inst, 'nonRendered'); baseMeshBuckets.set(inst.id, 'nonRendered');
        warn('player-custom-part', inst.id,
          'Part kustom StarterCharacter tidak digambar di rig player prosedural');
      }
      for (const inst of character.extraFaces) {
        avatarHandled.add(inst.id);
        count(inst, 'nonRendered');
        warn('face-duplicate-inactive', inst.id,
          'Decal wajah Front lain memenangkan slot wajah player; yang ini tidak ditampilkan');
        // Tetap masuk lifecycle slot (seq lebih rendah dari
        // pemenang authored): destroy pemenang memunculkan wajah
        // ini dari tekstur simpanannya, bukan prosedural.
        const entry: FaceEntry = {
          id: inst.id, rig, parentId: inst.parentId, face: 'Front',
          assetId: getString(inst, 'Texture') ?? '',
          seq: ++avatarAssets.nextGarmentSeq, generation: 0,
          texture: null, textureAssetId: null, applied: false,
          transparency: getNumber(inst, 'Transparency') ?? 0,
          tint: getColor3(inst, 'Color3') ?? new THREE.Color(0xffffff),
          job: null, loadingAssetId: null,
        };
        avatarAssets.faceEntries.set(inst.id, entry);
        const dummy = new THREE.Object3D();
        dummy.userData.faceEntry = entry;
        objectsById.set(inst.id, dummy);
        meshJobs.push(trackFaceLoad(avatarAssets, entry).then(() => undefined));
      }
      if (character.face) {
        const face = character.face;
        avatarHandled.add(face.id);
        const entry: FaceEntry = {
          id: face.id, rig, parentId: face.parentId, face: 'Front',
          assetId: getString(face, 'Texture') ?? '',
          seq: ++avatarAssets.nextGarmentSeq, generation: 0,
          texture: null, textureAssetId: null, applied: false,
          transparency: getNumber(face, 'Transparency') ?? 0,
          tint: getColor3(face, 'Color3') ?? new THREE.Color(0xffffff),
          job: null, loadingAssetId: null,
        };
        avatarAssets.faceEntries.set(face.id, entry);
        const dummy = new THREE.Object3D();
        dummy.userData.faceEntry = entry;
        objectsById.set(face.id, dummy);
        meshJobs.push(trackFaceLoad(avatarAssets, entry).then((result) => {
          if (result !== 'cancelled' && faceWinner(avatarAssets) !== entry) {
            count(face, 'nonRendered');
            warn('face-duplicate-inactive', face.id,
              'Decal wajah Front lain memenangkan slot wajah player; yang ini tidak ditampilkan');
            return;
          }
          count(face, result === 'ok' ? 'rendered' : 'fallback');
          if (result === 'missing' || result === 'failed') {
            warn(result === 'missing' ? 'face-placeholder' : 'face-load-failed',
              face.id,
              'Wajah lokal player tidak tersedia atau gagal dimuat; memakai wajah prosedural, tidak mengambil aset cloud');
          }
        }));
      }
    } else if (character.face) {
      const image = getString(character.face, 'Texture') ?? '';
      if (avatarUrls.has(image)) {
        avatarAssets.faces.set(character.face.id, rig);
        const url = avatarUrls.get(image)!;
        const face = character.face;
        // Race terhadap abort (loop3): loader awal yang mengabaikan
        // AbortSignal tidak memblokir `ready` sesudah dispose;
        // handler load-nya sendiri tetap men-dispose hasil terlambat.
        const faceJob = Promise.resolve().then(() => avatarAssets.load(url, faceLoad.signal)).then((texture) => {
          if (faceLoad.signal.aborted || rig.disposed) { disposeAvatarTexture(texture); return; }
          const available = preloadedFaces.get(url) ?? [];
          available.push(texture); preloadedFaces.set(url, available);
          rig.setFaceDecalPresent(true);
        }).catch(() => {
          if (!faceLoad.signal.aborted) warn('face-load-failed', face.id, 'Wajah lokal gagal dimuat; memakai wajah prosedural');
        });
        meshJobs.push(Promise.race([faceJob, new Promise<void>((resolve) => {
          faceLoad.signal.addEventListener('abort', () => resolve(), { once: true });
        })]));
      } else warn('face-placeholder', character.face.id, 'Wajah lokal tidak tersedia; tidak mengambil aset cloud');
    }
    for (const inst of character.garments) {
      avatarHandled.add(inst.id);
      const info = garmentInfo(inst.className)!;
      const entry: GarmentEntry = { id: inst.id, rig, info, modelId: character.modelId, parentId: character.modelId,
        assetId: getString(inst, info.property) ?? '',
        seq: ++avatarAssets.nextGarmentSeq, generation: 0, texture: null, textureAssetId: null, applied: false, job: null, loadingAssetId: null };
      avatarAssets.garments.set(inst.id, entry);
      const dummy = new THREE.Object3D(); dummy.userData.clothingEntry = entry; objectsById.set(inst.id, dummy);
      meshJobs.push(trackGarmentLoad(avatarAssets, entry).then((result) => {
        // Duplikat sejenis yang bukan pemenang slot tidak tampil:
        // nonRendered + warning, bukan rendered diam-diam.
        if (result !== 'cancelled' && !isGarmentWinner(avatarAssets, entry)) {
          count(inst, 'nonRendered');
          warn(`${info.kind === 'graphic' ? 'graphic' : 'clothing'}-duplicate-inactive`, inst.id,
            'Pakaian sejenis lain memenangkan slot rig ini; yang ini tidak ditampilkan');
          return;
        }
        count(inst, result === 'ok' ? 'rendered' : 'fallback');
        if (result === 'missing' || result === 'failed') warn(`${info.kind === 'graphic' ? 'graphic' : 'clothing'}-${result === 'missing' ? 'placeholder' : 'load-failed'}`, inst.id,
          'Pakaian lokal tidak tersedia atau gagal dimuat; tidak mengambil aset cloud');
      }));
    }
    for (const accessory of character.accessories) {
      const { inst, handle } = accessory;
      avatarHandled.add(inst.id); avatarHandled.add(handle.id);
      const spec = accessorySpec(character, accessory);
      const material = materialForInstance(handle).material;
      const state: AccessoryEntry = { rig, id: inst.id, holder: rig.addAccessory({ ...spec, material }), size: spec.size, handleId: handle.id,
        parentId: character.modelId, attached: true, spec };
      avatarAssets.accessories.set(inst.id, state);
      avatarAssets.handleOwners.set(handle.id, inst.id);
      avatarAssets.handleParents.set(handle.id, inst.id);
      for (const id of [inst.id, handle.id]) {
        const dummy = new THREE.Object3D(); dummy.userData.clothingEntry = state;
        dummy.userData.rigAccessoryMesh = state.holder; objectsById.set(id, dummy);
      }
      for (const node of [inst, handle]) { count(node, 'rendered'); baseMeshBuckets.set(node.id, 'rendered'); }
    }
  }

  const expandBounds = (size: THREE.Vector3, matrix: THREE.Matrix4) => {
    // World AABB of the rotated part: local ±Size/2 box through the
    // full CFrame matrix (position ± Size/2 would ignore rotation).
    const half = size.clone().multiplyScalar(0.5);
    const local = new THREE.Box3(half.clone().negate(), half);
    bounds.union(local.applyMatrix4(matrix));
  };

  /** Position a proxy object (real mesh or instanced handle) + bookkeeping. */
  const placeObject = (inst: BundleInstance, obj: THREE.Object3D, size: THREE.Vector3) => {
    const cf = getCFrame(inst);
    const matrix = cf ? cframeToMatrix4(cf) : new THREE.Matrix4();
    if (cf) {
      matrix.decompose(obj.position, obj.quaternion, new THREE.Vector3());
    } else {
      warn('missing-cframe', inst.id, `${inst.className} '${inst.name}' has no CFrame; placed at origin`);
    }
    obj.name = inst.name;
    obj.userData.instanceId = inst.id;
    obj.userData.baseSize = size.clone();
    // Seed opacity authored: dirty client-only (LTM) membawa
    // Transparency basi konteks client; nilai bundle/server yang
    // sudah diketahui tidak boleh hilang (merge per-property).
    const transparency = getNumber(inst, 'Transparency');
    if (transparency !== null) obj.userData.transparency = transparency;
    const localTransparencyModifier = getNumber(inst, 'LocalTransparencyModifier');
    if (localTransparencyModifier !== null) {
      obj.userData.localTransparencyModifier = localTransparencyModifier;
    }
    objectsById.set(inst.id, obj);
    partPositions.push(obj.position.clone());
    expandBounds(size, matrix);
  };


  /**
   * Queue a part into an InstancedMesh group. The handle Mesh (not
   * added to the scene) carries transform + its own resolved material
   * for objectsById/dirty semantics; the group material is rebuilt
   * from params with white color (instanceColor carries the tint).
   * Transparency: exact opacity is part of the key, so transparent
   * parts form their own groups (per-instance opacity does not
   * exist); a dirty Transparency change promotes to a real Mesh.
   * castShadow is part of the key (no per-instance shadow flag).
   */
  const placeInstanced = (
    inst: BundleInstance, kind: ShapeKind, size: THREE.Vector3,
    material: THREE.MeshStandardMaterial,
  ) => {
    const castShadow = getBoolean(inst, 'CastShadow') ?? true;
    const safe = new THREE.Vector3(
      Math.max(Math.abs(size.x), 0.01), Math.max(Math.abs(size.y), 0.01), Math.max(Math.abs(size.z), 0.01));
    let shapeScale: THREE.Vector3;
    let shapeName: string;
    switch (kind) {
      case 'Ball': {
        const d = Math.min(safe.x, safe.y, safe.z);
        shapeScale = new THREE.Vector3(d, d, d); shapeName = 'Ball'; break;
      }
      case 'Cylinder': {
        const d = Math.min(safe.y, safe.z);
        shapeScale = new THREE.Vector3(safe.x, d, d); shapeName = 'Cylinder'; break;
      }
      case 'Wedge':
      case 'CornerWedge':
        // V12 unit wedge diskala Size: siluet sama, normal
        // instancing r187 inverse-transpose-equivalent.
        shapeScale = safe.clone(); shapeName = kind; break;
      case 'Truss':
        shapeScale = new THREE.Vector3(1, 1, 1); shapeName = kind; break;
      default:
        shapeScale = safe.clone(); shapeName = 'Block'; break;
    }
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    // V12: kunci grup hanya kind + kelas caster + kelas transparan
    // (+ ukuran Truss persis). Parameter material lain per-instance.
    // Kelas caster (ADR-0043) memisahkan tiny/small/large/nocast
    // supaya filter tier low/standard bisa mematikan bayangan
    // caster kecil/kaca tanpa memecah grup per part.
    const transparent = material.opacity < 1;
    const diagonal = Math.hypot(safe.x, safe.y, safe.z);
    const casterClass = shadowCasterClass(castShadow, material.opacity, diagonal);
    const trussKey = kind === 'Truss'
      ? `${r3(safe.x)},${r3(safe.y)},${r3(safe.z)}` : '-';
    const key = [kind, trussKey, casterClass,
      transparent ? 'transparent' : 'opaque'].join('|');
    let group = groups.get(key);
    if (!group) {
      group = {
        kind, trussSize: kind === 'Truss' ? safe.clone() : null,
        castShadow, casterClass, transparent, entries: [],
      };
      groups.set(key, group);
    }
    const handle = new THREE.Mesh(undefined, material);
    handle.castShadow = castShadow;
    handle.userData.shadowCasterClass = casterClass;
    handle.userData.shadowAuthored = castShadow;
    handle.userData.shadowDiagonal = diagonal;
    handle.receiveShadow = true;
    placeObject(inst, handle, size);
    const tilingSize = kind === 'Truss' ? safe : shapeScale;
    const tilingMode = tilingModeForShape(kind);
    const tiling = materialTiling(material);
    if (tiling) { tiling.mode = tilingMode; tiling.size.copy(tilingSize); }
    group.entries.push({
      tilingMode, handle, color: material.color.clone(), shapeScale, shapeName,
      batch: {
        roughness: material.roughness, metalness: material.metalness,
        opacity: material.opacity, emissive: material.emissive.clone(),
        emissiveIntensity: emissiveActive(material)
          ? material.emissiveIntensity : 0,
        map: material.map, bumpMap: material.bumpMap,
        bumpScale: material.bumpScale, emissiveMap: material.emissiveMap,
        tilingSize, tilingMode: TILING_MODE[tilingMode], studsPerTile: tiling?.studsPerTile ?? 0,
        envMapIntensity: material.envMapIntensity,
      },
    });
    report.instancedParts++;
    // Kandidat distance culling: part kecil (dimensi maks < 2 stud).
    if (Math.max(safe.x, safe.y, safe.z) < 2) {
      handle.userData.distanceCullCandidate = true;
      distanceCullHandles.push(handle);
      report.distanceCullCandidates++;
    }
  };

  // Sky/Atmosphere terpilih: anak Lighting service kanonik
  // DataModel pertama masing-masing (ADR-0043/0044), dilacak
  // registry hidup SkyAtmosphereSelection (Dot PR73 loop3 P3)
  // supaya dirty duplikat/di luar Lighting kanonik tidak
  // menggerakkan environment dan destroy/reparent pemenang
  // mempromosikan pengganti. Lighting liar di luar DataModel
  // bukan service GetService: props dan anaknya tidak dipakai.
  // Duplikat / di luar Lighting = nonRendered+warning, sama
  // seperti Roblox yang hanya memakai satu di Lighting.
  const lightingInstEarly = canonicalLightingInstance(bundle.instances);
  const skyAtmosphere = new SkyAtmosphereSelection(bundle.instances);
  scene.userData.skyAtmosphereSelection = skyAtmosphere;
  const selectedSky = bundle.instances.find(
    (i) => i.id === skyAtmosphere.selectedId('Sky')) ?? null;
  const selectedAtmosphere = bundle.instances.find(
    (i) => i.id === skyAtmosphere.selectedId('Atmosphere')) ?? null;
  // Id Sky build pemilik kubus muka + tekstur cakram: seleksi
  // hidup yang pindah dari id ini menyembunyikan kubus (gradien
  // tampil) dan melepas cakram ke prosedural (loop4 P2).
  scene.userData.buildSkyId = selectedSky?.id ?? null;
  // PostEffect anak Lighting (ADR-0044): registry hidup untuk
  // dirty runtime; seleksi per kelas deterministik (pertama yang
  // Enabled). Accounting report mengikuti tier build: efek
  // terpilih di bawah tier minimumnya = fallback + warning,
  // bukan rendered diam-diam.
  const postEffects = new PostEffects(bundle.instances);
  scene.userData.postEffects = postEffects;
  const buildTier = options.qualityTier ?? 'standard';

  for (const inst of bundle.instances) {
    if (avatarHandled.has(inst.id) || inst.className === 'Decal' || inst.className === 'Texture') continue;
    if (inst.className === 'Sky' || inst.className === 'Atmosphere') {
      const selected = inst.className === 'Sky' ? selectedSky : selectedAtmosphere;
      if (inst !== selected) {
        count(inst, 'nonRendered');
        warn('sky-atmosphere-inactive', inst.id,
          `${inst.className} '${inst.name}' bukan anak Lighting terpilih; tidak dipakai`);
      } else if (inst.className === 'Atmosphere') {
        // Aproksimasi fog/blend langit diterapkan di environment.
        count(inst, 'rendered');
      }
      // Sky terpilih dihitung saat tekstur lokal settle (atau
      // fallback gradien) di environment di bawah.
      continue;
    }
    if (isPostEffectClass(inst.className)) {
      const status = postEffects.statusOf(inst.id);
      if (status === 'selected') {
        if (postEffectAppliedAtTier(inst.className, buildTier)) {
          count(inst, 'rendered');
        } else {
          count(inst, 'fallback');
          warn('post-effect-tier', inst.id,
            `${inst.className} '${inst.name}' tidak diterapkan di tier ${buildTier} (performance guard ADR-0044)`);
        }
      } else {
        count(inst, 'nonRendered');
        if (status !== 'disabled') {
          warn('post-effect-inactive', inst.id,
            `${inst.className} '${inst.name}' ${status === 'duplicate'
              ? 'duplikat kelas yang sama di Lighting'
              : 'bukan anak Lighting'}; tidak dipakai`);
        }
      }
      continue;
    }
    const character = characters.get(inst.id);
    if (character) {
      // Anggota karakter NPC digambar satu rig prosedural
      // (R6 72 / R15 180 tris) yang berjangkar di Torso (R6) atau
      // UpperTorso (R15); anggota lain jadi handle dummy supaya
      // dirty MoveTo per-part tetap aman tanpa menggambar dobel.
      const size = getVector3(inst, 'Size') ?? new THREE.Vector3(2, 2, 2);
      const canonical = character.canonicalById.get(inst.id);
      const group = rigGroupByModel.get(character)!;
      const rig = rigOf(group)!;
      if (canonical === rig.anchorLimbName) {
        group.name = inst.name;
        const scale = THREE.MathUtils.clamp(size.y / rig.anchorHeight, 0.25, 4);
        group.scale.setScalar(scale);
        group.userData.rigAnchor = {
          offsetY: rig.anchorOffsetY, rigHeight: rig.anchorHeight,
          authoredHeight: size.y, authoredAnchorHeight: rig.anchorHeight,
          authoredSize: size.clone(), authoredOffsetY: rig.anchorOffsetY,
        };
        // Transparansi awal anggota jangkar hanya ke mesh itu; grup
        // tetap jangkar transformasi saja (Dot PR#33 loop2: cabang
        // Torso dulu menulis opacity ke seluruh mesh rig, jadi
        // Head yang disembunyikan muncul lagi).
        const transparency = getNumber(inst, 'Transparency') ?? 0;
        group.userData.avatarRig = rig;
        group.userData.rigLimbName = canonical;
        group.userData.transparency = transparency;
        rig.setTorsoOpacity(1 - transparency);
        if (transparency > 0) {
          const anchorMesh = rig.limb(rig.anchorLimbName);
          const mats = Array.isArray(anchorMesh.material) ? anchorMesh.material : [anchorMesh.material];
          for (const mat of mats) {
            mat.opacity = 1 - transparency;
            mat.transparent = mat.opacity < 1;
            mat.depthWrite = mat.opacity >= 1;
          }
        }
        placeObject(inst, group, size);
        (group.userData.rigAnchor as { center?: THREE.Vector3 }).center =
          group.position.clone();
        // Origin grup = tengah AABB; pusat UpperTorso R15 berada
        // 0,525 stud di atas origin, jadi grup digeser turun dari
        // CFrame authored anggota jangkar (R6 offset 0).
        if (rig.anchorOffsetY !== 0) {
          group.position.sub(new THREE.Vector3(
            0, rig.anchorOffsetY * scale, 0).applyQuaternion(group.quaternion));
        }
        group.userData.decalRigLimb = rig.limb(rig.anchorLimbName);
        scene.add(group);
        characterRigs.push({ group, prevPosition: group.position.clone() });
        report.characterRigs++;
        const label = `CharacterRig(${rig.rigType})`;
        if (!report.shapesUsed.includes(label)) report.shapesUsed.push(label);
      } else {
        const dummy = new THREE.Object3D();
        // Hubungkan ID anggota ke mesh rig yang tampil: transformasi
        // tetap milik rig (dummy menyerap CFrame/Size dirty), tapi
        // visual (Transparency/Color) + Destroy mengenai mesh ini.
        if (canonical) {
          const limbMesh = rigOf(group)!.limb(canonical);
          dummy.userData.rigLimbMesh = limbMesh;
          dummy.userData.avatarRig = rigOf(group);
          dummy.userData.rigLimbName = canonical;
          const transparency = getNumber(inst, 'Transparency') ?? 0;
          if (transparency > 0) {
            dummy.userData.transparency = transparency;
            const mats = Array.isArray(limbMesh.material) ? limbMesh.material : [limbMesh.material];
            for (const mat of mats) {
              mat.opacity = 1 - transparency;
              mat.transparent = mat.opacity < 1;
              mat.depthWrite = mat.opacity >= 1;
            }
          }
        }
        placeObject(inst, dummy, size);
      }
      count(inst, 'rendered'); baseMeshBuckets.set(inst.id, 'rendered');
      continue;
    }
    if (inst.className === 'Terrain') {
      terrainIds.push(inst.id);
      // V5: properti air Terrain ikut ke bidang air proxy.
      terrainWaterProps = {
        color: getColor3(inst, 'WaterColor') ?? undefined,
        transparency: getNumber(inst, 'WaterTransparency') ?? undefined,
        waveSize: getNumber(inst, 'WaterWaveSize') ?? undefined,
        waveSpeed: getNumber(inst, 'WaterWaveSpeed') ?? undefined,
      };
      count(inst, 'rendered');
      continue;
    }

    if (MESH_CLASSES.has(inst.className)) {
      const size = getVector3(inst, 'Size') ?? new THREE.Vector3(2, 2, 2);
      if (!getVector3(inst, 'Size')) {
        warn('missing-size', inst.id, `${inst.className} '${inst.name}' has no Size; 2x2x2 assumed`);
      }
      const { material, materialName, warnings: matWarnings } = materialForInstance(inst);
      for (const w of matWarnings) warn('material-proxy', inst.id, w);
      if (!report.materialsUsed.includes(materialName)) report.materialsUsed.push(materialName);

      if (inst.className === 'MeshPart') {
        // Handle transformasi untuk dirty/Decal/Studio; visual milik registry.
        material.dispose();
        const holder = new THREE.Group();
        holder.userData.meshRegistryPart = true;
        placeObject(inst, holder, size);
        scene.add(holder);
        continue;
      }
      const shape = FALLBACK_BOX_CLASSES.has(inst.className) ? 'FallbackBox' : shapeForInstance(inst);
      const { kind, warning } = FALLBACK_BOX_CLASSES.has(inst.className)
        ? { kind: 'FallbackBox' as ShapeKind, warning: undefined }
        : kindForShape(shape);
      if (FALLBACK_BOX_CLASSES.has(inst.className)) {
        warn('csg-fallback', inst.id, `${inst.className} '${inst.name}' CSG nonlokal; colored box placeholder shown`);
        const label = `${inst.className}(placeholder)`;
        if (!report.shapesUsed.includes(label)) report.shapesUsed.push(label);
      } else if (warning) {
        warn('fallback-box', inst.id, warning);
      }
      if (!report.shapesUsed.includes(kind)) report.shapesUsed.push(kind);
      placeInstanced(inst, kind, size, material);
      const bucket = kind === 'FallbackBox' ? 'fallback' : 'rendered';
      count(inst, bucket);
      baseMeshBuckets.set(inst.id, bucket);
      continue;
    }

    // Efek (ADR-0049) dihitung registry Effects sesudah objects
    // lengkap (jangkar/attachment harus ter-resolve dulu).
    if (EFFECT_CLASSES.has(inst.className) || DATA_MESH_CLASSES.has(inst.className)
      || inst.className === 'Sound' || inst.className === 'Animation'
      || CONSTRAINT_CLASSES.has(inst.className)
      || MOVER_CLASSES.has(inst.className)) continue;
    // Everything else: counted, never silent.
    count(inst, 'nonRendered');
    if (CUT_LIST_NON_RENDERED.has(inst.className)) {
      warn('unsupported-class', inst.id, `${inst.className} '${inst.name}' is cut in v1; counted, not rendered`);
    } else if (!NON_RENDERED_KNOWN.has(inst.className)) {
      warn('unknown-class', inst.id, `unknown class ${inst.className} '${inst.name}'; counted, not rendered`);
    }
  }

  // --- Finalize instanced groups -----------------------------------
  // Shared unit geometries per build. Ball/Cylinder segment counts
  // are lower than geometryForShape's single-mesh ones: thousands of
  // instanced balls at 32x20 would be millions of triangles for
  // ~3-stud parts; 12x9 / 12-seg (V1) is visually equivalent at playtest
  // distance. Wedges keep exact-Size geometry (see header).
  const unitGeometries = new Map<string, THREE.BufferGeometry>();
  const geometryForGroup = (group: InstanceGroup): THREE.BufferGeometry => {
    const key = group.trussSize
      ? `${group.kind}:${group.trussSize.x},${group.trussSize.y},${group.trussSize.z}`
      : group.kind;
    let geo = unitGeometries.get(key);
    if (geo) return geo;
    switch (group.kind) {
      case 'Ball': geo = new THREE.SphereGeometry(0.5, 12, 9); break; // V1 LOD segmen
      case 'Cylinder': {
        geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 12); // V1 LOD segmen
        geo.rotateZ(-Math.PI / 2); // Three Y axis -> Roblox X axis
        break;
      }
      case 'Wedge': geo = wedgeGeometry(new THREE.Vector3(1, 1, 1)); break;
      case 'CornerWedge': geo = cornerWedgeGeometry(new THREE.Vector3(1, 1, 1)); break;
      case 'Truss': geo = trussGeometry(group.trussSize!); break;
      default: geo = new THREE.BoxGeometry(1, 1, 1); break;
    }
    unitGeometries.set(key, geo);
    return geo;
  };

  const tmpMatrix = new THREE.Matrix4();
  const tmpScale = new THREE.Vector3();
  const batchContext = createBatchContext(
    [...groups.values()].flatMap((g) => g.entries.map((e) => e.batch)));
  // Atlas/dummy milik scene ini; disposeScene melepasnya tepat
  // sekali lewat konteks (shader uniform tidak terjangkau dari
  // properti material, jadi traversal biasa akan membocorkannya).
  scene.userData.batchContext = batchContext;
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  };
  // Part transparan TIDAK dibatch per grup (fix loop 2 Dot
  // PR#51): urutan blend global antar-grup tidak bisa dinyatakan
  // InstancedMesh per kind/kuadran. Semua entri transparan masuk
  // satu mesh tergabung di bawah; grup opaque tetap instanced.
  const transparentEntries: { group: InstanceGroup; entry: InstanceEntry }[] = [];
  for (const group of groups.values()) {
    if (group.transparent) {
      for (const entry of group.entries) transparentEntries.push({ group, entry });
      continue;
    }
    // V12 frustum culling tanpa ledakan grup: split kuadran median
    // XZ maks 4 submesh per grup dasar (dulu sel 384 stud).
    const midX = median(group.entries.map((e) => e.handle.position.x));
    const midZ = median(group.entries.map((e) => e.handle.position.z));
    const quadrants = new Map<string, InstanceEntry[]>();
    for (const entry of group.entries) {
      const q = group.entries.length > 64
        ? `${entry.handle.position.x < midX ? 0 : 1},${entry.handle.position.z < midZ ? 0 : 1}`
        : '0,0';
      const list = quadrants.get(q) ?? [];
      list.push(entry);
      quadrants.set(q, list);
    }
    for (const entries of quadrants.values()) {
      const batch = batchContext.material(false, entries.length);
      const geometry = geometryForGroup(group).clone();
      geometry.setAttribute('instanceBatchParams', batch.attributes.params);
      geometry.setAttribute('instanceBatchEmissive', batch.attributes.emissive);
      geometry.setAttribute('instanceBatchPattern', batch.attributes.pattern);
      geometry.setAttribute('instanceBatchTiling', batch.attributes.tiling);
      geometry.setAttribute('instanceBatchEnv', batch.attributes.env);
      const mesh = new THREE.InstancedMesh(geometry, batch.material, entries.length);
      mesh.name = `__instanced:${group.kind}`;
      mesh.userData.shadowCasterClass = group.casterClass;
      mesh.castShadow = shadowCasterAllowed(
        group.casterClass, options.qualityTier ?? 'standard');
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.userData.instanceIds = entries.map(
        (entry) => entry.handle.userData.instanceId as string);
      entries.forEach((entry, index) => {
        tmpScale.copy(entry.shapeScale).multiply(entry.handle.scale);
        tmpMatrix.compose(
          entry.handle.position, entry.handle.quaternion, tmpScale);
        mesh.setMatrixAt(index, tmpMatrix);
        mesh.setColorAt(index, entry.color);
        writeBatchSlot(batch, index, entry.batch);
        entry.handle.userData.instancedRef = {
          mesh, index, shapeName: entry.shapeName,
          shapeScale: entry.shapeScale, batch,
          tilingBaseSize: entry.batch.tilingSize, tilingMode: entry.tilingMode,
          transparent: false,
        } satisfies InstancedRef;
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      scene.add(mesh);
      report.instancedGroups++;
    }
  }

  if (transparentEntries.length > 0) {
    // Satu mesh tergabung untuk SEMUA part transparan: segmen
    // indeks per entri diurutkan global jauh->dekat ruang pandang
    // oleh sortTransparentInstances sebelum render, jadi blend
    // benar walau kind/kuadran/castShadow berbeda dan kamera
    // miring. Jangkar centroid: sorting Three terhadap objek
    // transparan individu (air/promosi) membaca posisi nyata.
    // castShadow mati untuk mesh tergabung (degradasi kualitas
    // bayangan kaca; bentuk/warna/urutan utuh) — nilai per-entri
    // disimpan untuk promosi.
    const centroid = new THREE.Vector3();
    for (const { entry } of transparentEntries) {
      centroid.add(entry.handle.position);
    }
    centroid.multiplyScalar(1 / transparentEntries.length);
    const templates = transparentEntries.map(({ group }) => {
      const base = geometryForGroup(group);
      const geo = base.index ? base.toNonIndexed() : base.clone();
      return geo;
    });
    const totalVertices = templates.reduce(
      (n, geo) => n + geo.getAttribute('position').count, 0);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',
      new THREE.BufferAttribute(new Float32Array(totalVertices * 3), 3));
    geometry.setAttribute('normal',
      new THREE.BufferAttribute(new Float32Array(totalVertices * 3), 3));
    geometry.setAttribute('uv',
      new THREE.BufferAttribute(new Float32Array(totalVertices * 2), 2));
    geometry.setAttribute('color',
      new THREE.BufferAttribute(new Float32Array(totalVertices * 3), 3));
    geometry.setAttribute('batchTilingScale', new THREE.BufferAttribute(new Float32Array(totalVertices * 2), 2));
    for (const name of ['instanceBatchParams', 'instanceBatchEmissive',
      'instanceBatchPattern']) {
      geometry.setAttribute(name,
        new THREE.BufferAttribute(new Float32Array(totalVertices * 4), 4));
    }
    geometry.setAttribute('instanceBatchEnv',
      new THREE.BufferAttribute(new Float32Array(totalVertices), 1));
    const index = new Uint32Array(totalVertices);
    for (let i = 0; i < totalVertices; i++) index[i] = i;
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const batch = batchContext.material(true, transparentEntries.length, true);
    const mesh = new THREE.Mesh(geometry, batch.material);
    mesh.name = '__transparent_merged';
    mesh.position.copy(centroid);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;
    const state: MergedTransparent = {
      mesh, buckets: [mesh], entries: [], order: [], faceIds: [],
    };
    let vertexStart = 0;
    transparentEntries.forEach(({ group, entry }, entryIndex) => {
      const template = templates[entryIndex]!;
      const vertexCount = template.getAttribute('position').count;
      const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
      const templateUv = template.getAttribute('uv');
      for (let i = 0; i < vertexCount; i++) {
        uv.setXY(vertexStart + i,
          templateUv ? templateUv.getX(i) : 0,
          templateUv ? templateUv.getY(i) : 0);
      }
      const mergedEntry: MergedTransparentEntry = {
        id: entry.handle.userData.instanceId as string,
        handle: entry.handle,
        vertexStart, vertexCount,
        templatePositions: Float32Array.from(
          template.getAttribute('position').array as Float32Array),
        templateNormals: Float32Array.from(
          template.getAttribute('normal').array as Float32Array),
        templateFaces: template.getAttribute(TILING_FACE_ATTRIBUTE)
          ? Float32Array.from(
            template.getAttribute(TILING_FACE_ATTRIBUTE).array as Float32Array)
          : new Float32Array(vertexCount),
        shapeScale: entry.shapeScale,
        tilingBaseSize: entry.batch.tilingSize, tilingMode: entry.tilingMode,
        castShadow: group.castShadow,
        casterClass: group.casterClass,
        hidden: false,
      };
      state.entries.push(mergedEntry);
      writeBatchSlot(batch, entryIndex, entry.batch);
      entry.handle.userData.instancedRef = {
        mesh, index: entryIndex, shapeName: entry.shapeName,
        shapeScale: entry.shapeScale, batch,
        tilingBaseSize: entry.batch.tilingSize, tilingMode: entry.tilingMode,
        transparent: true,
        merged: { state, entry: mergedEntry },
      } satisfies InstancedRef;
      vertexStart += vertexCount;
      template.dispose();
    });
    state.order = state.entries.map((_, i) => i);
    state.faceIds = state.entries.flatMap(
      (e) => Array.from({ length: e.vertexCount / 3 }, () => e.id));
    mesh.userData.transparentMerged = state;
    mesh.userData.transparentFaceIds = state.faceIds;
    mesh.userData.instanceIds = state.entries.map((e) => e.id);
    geometry.computeBoundingSphere();
    for (const mergedEntry of state.entries) {
      writeMergedEntryVertices(state, mergedEntry);
    }
    // Atribut per-vertex sesudah vertex: fill membaca slot batch.
    transparentEntries.forEach(({ entry }, entryIndex) => {
      fillMergedEntryAttributes(
        state, state.entries[entryIndex]!, batch, entryIndex, entry.color);
    });
    scene.add(mesh);
    report.instancedGroups++;
  }

  if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-10, 0, -10), new THREE.Vector3(10, 10, 10));

  // --- Sky / fog / sun centered on the bundle (T11) -----------------
  // Robust (median/p95) center+radius: stray parts hundreds of studs
  // away and clouds at y~155 must not drag the shadow camera or sky
  // off the playable village. Bounds still report the true union.
  const center = partPositions.length > 0
    ? medianCenter(partPositions)
    : bounds.getCenter(new THREE.Vector3());
  const radius = Math.max(robustRadius(partPositions, center), 10);
  const boundsSize = bounds.getSize(new THREE.Vector3());
  const skyRadius = Math.min(6000, Math.max(800, boundsSize.length() * 1.2, radius * 4));
  scene.userData.skyRadius = skyRadius;
  scene.userData.sceneCenter = center.clone();

  // Pertahankan bayangan yang mengikuti avatar dan fog tanpa sambungan V2.
  const lightingInst = lightingInstEarly;
  const lightingProps = {
    ambient: lightingInst ? getColor3(lightingInst, 'Ambient') ?? undefined : undefined,
    brightness: lightingInst ? getNumber(lightingInst, 'Brightness') ?? undefined : undefined,
    outdoorAmbient: lightingInst ? getColor3(lightingInst, 'OutdoorAmbient') ?? undefined : undefined,
    fogColor: lightingInst ? getColor3(lightingInst, 'FogColor') ?? undefined : undefined,
    fogStart: lightingInst ? getNumber(lightingInst, 'FogStart') ?? undefined : undefined,
    fogEnd: lightingInst ? getNumber(lightingInst, 'FogEnd') ?? undefined : undefined,
    clockTime: lightingInst ? getNumber(lightingInst, 'ClockTime') ?? undefined : undefined,
    globalShadows: lightingInst ? getBoolean(lightingInst, 'GlobalShadows') ?? undefined : undefined,
    envDiffuseScale: lightingInst ? getNumber(lightingInst, 'EnvironmentDiffuseScale') ?? undefined : undefined,
    envSpecularScale: lightingInst ? getNumber(lightingInst, 'EnvironmentSpecularScale') ?? undefined : undefined,
    shadowSoftness: lightingInst ? getNumber(lightingInst, 'ShadowSoftness') ?? undefined : undefined,
    geographicLatitude: lightingInst ? getNumber(lightingInst, 'GeographicLatitude') ?? undefined : undefined,
    atmosphere: skyAtmosphere.resolve().atmosphere,
  };
  const lighting = createLighting(center, lightingProps,
    { shadowMapSize: options.shadowMapSize });
  scene.userData.lightingConfig = lighting.config;
  scene.userData.qualityTier = options.qualityTier ?? 'standard';
  const skyEnvironment = new SkyEnvironment({
    radius: skyRadius, center, lightingProps, sky: selectedSky,
    assetsById,
    resolveUrl: options.resolveAssetUrl,
    loadImage: options.loadDecalImage ?? loadDecalImage,
    qualityTier: options.qualityTier ?? 'standard',
    warn,
  }, scene, lighting);
  scene.add(skyEnvironment.group);
  scene.userData.skyEnvironment = skyEnvironment;
  if (selectedSky) {
    meshJobs.push(skyEnvironment.ready.then((result) => {
      count(selectedSky, result === 'rendered' ? 'rendered' : 'fallback');
      report.drawCallsApprox = countDrawCalls(scene);
    }));
  }
  scene.fog = createFog(lighting.config);
  scene.add(lighting.hemi);
  if (lighting.ambient) scene.add(lighting.ambient);
  scene.add(lighting.sun);
  scene.add(lighting.sun.target);
  scene.userData.lighting = lighting;

  // Seed ancestry dan spesifikasi sebelum memilih lampu aktif.
  const registry = localLightRegistry(scene);
  for (const inst of bundle.instances) {
    registry.parents.set(inst.id, inst.parentId);
    // Handle authored di luar rig karakter (part Workspace biasa)
    // juga Handle dikenal: parent bundle-nya otoritatif (loop5).
    if (inst.name === 'Handle' && MESH_CLASSES.has(inst.className)
      && !avatarAssets.handleParents.has(inst.id)) {
      avatarAssets.handleParents.set(inst.id, inst.parentId);
    }
    if (inst.className === 'Workspace') registry.workspaceId = inst.id;
    if (inst.className === 'Attachment') {
      registry.attachments.set(inst.id, attachmentStateFromInstance(inst));
    } else if (inst.className === 'Model') {
      const primary = refTargetId(inst, 'PrimaryPart');
      if (primary) registry.modelPrimaryParts.set(inst.id, primary);
    }
    const kind = localLightKind(inst.className);
    if (kind) {
      registry.lights.set(inst.id, {
        id: inst.id, kind, name: inst.name,
        brightness: Math.max(0, getNumber(inst, 'Brightness') ?? 1),
        range: localLightRange(kind, getNumber(inst, 'Range') ?? localLightDefaultRange(kind)),
        color: getColor3(inst, 'Color') ?? new THREE.Color(0xffffff),
        enabled: getBoolean(inst, 'Enabled') !== false,
        shadows: getBoolean(inst, 'Shadows') === true,
        angle: getNumber(inst, 'Angle') ?? 90,
        face: getEnumName(inst, 'Face') ?? 'Front',
        light: null,
      });
    }
  }
  syncLocalLights(scene, objectsById);

  // --- Terrain proxy V5 (terrain.ts: vertex color material + air) --
  const terrainData = (bundle.terrainProxy ?? null) as TerrainProxyData | null;
  const hasHeights = !!terrainData && Array.isArray(terrainData.heights) && terrainData.heights.length > 0;
  if (hasHeights) {
    const terrain = buildTerrainProxy(terrainData, {
      ...terrainWaterProps, maxTextureSize: options.maxTextureSize,
    });
    scene.add(terrain.group);
    scene.userData.terrainUpdate = terrain.update;
    scene.userData.terrainWaterCells = terrain.waterCells;
    if (terrainIds.length > 0) {
      for (const id of terrainIds) {
        warn('terrain-proxy', id, 'Terrain rendered as heightfield mesh from terrainProxy heights/materials/water (SmoothGrid voxel decode ADR-0047; caves/overhangs not represented)');
      }
    } else {
      warn('terrain-proxy', null, 'terrainProxy heights rendered as heightfield proxy plane');
    }
  } else if (terrainIds.length > 0 || terrainData) {
    // No height data: no fake plane/grid (it covered the camera at
    // origin spawns and sat 900 studs from offset villages). Terrain
    // still counts as rendered per T04 accounting; the warning says
    // plainly that nothing was drawn for it.
    const detail = 'Terrain has no height data in bundle; no fake ground plane rendered (no SmoothGrid voxels decoded)';
    if (terrainIds.length > 0) {
      for (const id of terrainIds) warn('terrain-proxy', id, detail);
    } else {
      warn('terrain-proxy', null, detail);
    }
  }

  const urls = localImagePaths(bundle.assets);
  for (const [id, path] of urls) {
    if (path.split('?')[0]!.split('/').includes('..')) urls.delete(id);
    else if (options.resolveAssetUrl) urls.set(id, options.resolveAssetUrl(path));
  }
  for (const [id, handle] of objectsById) {
    if (handle.userData.baseSize && !registryInWorkspace(registry, id)) handle.userData.decalOutsideWorkspace = true;
  }
  const decals = new DecalPlanes(objectsById, urls, (url, signal) => {
    const preloaded = preloadedFaces.get(url)?.pop();
    return preloaded ? Promise.resolve(preloaded) : avatarAssets.load(url, signal);
  }, options.decalAnisotropy);
  scene.userData.decals = decals;
  scene.add(decals.group);
  for (const inst of bundle.instances) {
    if (inst.className !== 'Decal' && inst.className !== 'Texture') continue;
    // Wajah player dihitung lifecycle FaceEntry (ADR-0045), bukan
    // DecalPlanes Workspace.
    if (avatarAssets.faceEntries.has(inst.id) || avatarHandled.has(inst.id)) continue;
    // Bucket live hanya untuk instance authored; layer/cap tidak mengubah renderability.
    let bucket: 'rendered' | 'nonRendered';
    const warnDecal = (code: string | null) => {
      if (code && code !== 'destroyed') warn(code, inst.id, 'Decal perlu gambar lokal yang dapat dimuat dan parent BasePart di Workspace');
    };
    const warning = decals.seed(inst, (code) => {
      const next = code ? 'nonRendered' : 'rendered';
      if (next !== bucket) {
        report[bucket]--;
        report.byClass[inst.className]![bucket]--;
        count(inst, next);
        bucket = next;
        report.drawCallsApprox = countDrawCalls(scene);
      }
      if (code) avatarAssets.faces.get(inst.id)?.setFaceDecalPresent(false);
      else avatarAssets.faces.get(inst.id)?.setFaceDecalPresent(true);
      warnDecal(code);
    });
    bucket = warning ? 'nonRendered' : 'rendered';
    count(inst, bucket);
    if (warning) avatarAssets.faces.get(inst.id)?.setFaceDecalPresent(false);
    warnDecal(warning);
  }
  // Efek visual (ADR-0049): registry terpisah, bucket build-time;
  // texture lokal yang gagal dimuat menurunkan rendered->fallback.
  const effectBuckets = new Map<string, 'rendered' | 'fallback' | 'nonRendered'>();
  const effects = new Effects(
    objectsById, urls,
    (url) => (options.loadDecalImage ?? loadDecalImage)(
      url, new AbortController().signal),
    options.qualityTier ?? 'standard',
    (id, bucket, warning) => {
      const inst = bundle.instances.find((i) => i.id === id);
      const previous = effectBuckets.get(id);
      if (!inst || !previous || previous === bucket) return;
      report[previous]--;
      report.byClass[inst.className]![previous]--;
      count(inst, bucket);
      effectBuckets.set(id, bucket);
      warn(warning.code, id, warning.message);
      report.drawCallsApprox = countDrawCalls(scene);
    });
  scene.userData.effects = effects;
  scene.add(effects.group);
  for (const [id, result] of effects.seedAll(bundle.instances)) {
    const inst = bundle.instances.find((i) => i.id === id)!;
    effectBuckets.set(id, result.bucket);
    count(inst, result.bucket);
    if (result.warning) warn(result.warning.code, id, result.warning.message);
  }
  const meshes = new LocalMeshes(bundle, buildTier, {
    scene, partClasses: MESH_CLASSES,
    target: (id) => {
      const obj = objectsById.get(id);
      const state = obj?.userData.clothingEntry as AccessoryEntry | undefined;
      if (state?.holder && state.handleId === id) {
        return { anchor: state.holder, supported: true, accessoryId: state.id, detached: !state.attached,
          template: state.rig.group === playerGroup && state.attached };
      }
      const pending = !obj && avatarAssets.handleOwners.has(id);
      const supported = (!avatarHandled.has(id) || avatarAssets.handleParents.has(id)) && !characters.has(id)
        && !obj?.userData.avatarRig && !obj?.userData.runtimeNpcProxy;
      return { anchor: obj ?? null, supported, pending };
    },
    hideBase: (id, hide) => {
      const obj = objectsById.get(id);
      if (!obj || obj.userData.avatarRig || obj.userData.runtimeNpcProxy) return;
      const holder = obj.userData.rigAccessoryMesh as THREE.Object3D | undefined;
      if (holder) {
        for (const child of holder.children) if (!child.name.startsWith('__mesh:')) child.visible = !hide;
      } else if (!obj.userData.meshRegistryPart) {
        if (!!obj.userData.meshRegistryHidden === hide) return;
        obj.userData.meshRegistryHidden = hide;
        const ref = obj.userData.instancedRef as InstancedRef | undefined;
        if (ref) writeInstanceMatrix(ref, obj);
        else obj.visible = !hide && !obj.userData.outsideWorkspace;
      }
    },
    removeBase: (id) => {
      const obj = objectsById.get(id);
      if (!obj || obj.userData.clothingEntry || obj.userData.avatarRig || obj.userData.runtimeNpcProxy) return;
      removeGenericHandleProxy(objectsById, id);
    },
    account: accountMesh,
    restoreAccount: (inst) => accountMesh(inst, baseMeshBuckets.get(inst.id) ?? 'rendered'),
    warning: (id, code) => {
      const previous = meshWarnings.get(id);
      if (previous?.code === code) return;
      if (previous) { report.warnings.splice(report.warnings.indexOf(previous), 1); meshWarnings.delete(id); }
      if (code) {
        const warning = { code, instanceId: id, detail: MESH_WARNING_DETAILS[code] ?? code };
        meshWarnings.set(id, warning); report.warnings.push(warning);
      }
    },
    changed: () => {
      const stats = meshes.stats();
      report.localMeshesLoaded = stats.localMeshesLoaded;
      report.localMeshTriangles = stats.localMeshTriangles;
      const next = new Set(meshShapes.values());
      report.shapesUsed = report.shapesUsed.filter((s) => !activeMeshShapes.has(s) || next.has(s));
      for (const shape of next) if (!report.shapesUsed.includes(shape)) report.shapesUsed.push(shape);
      activeMeshShapes = next;
      report.drawCallsApprox = countDrawCalls(scene);
    },
    ...(options.resolveAssetUrl ? { resolve: options.resolveAssetUrl } : {}),
    ...(options.loadMeshObject ? { loadMesh: options.loadMeshObject } : {}),
    loadImage: options.loadDecalImage ?? loadDecalImage,
  });
  scene.userData.localMeshes = meshes;
  meshes.sync();
  // Audio lokal (ADR-0051): registry terpisah, bucket build-time
  // dari manifest; decode gagal menurunkan rendered->fallback.
  const soundBuckets = new Map<string, SoundBucket>();
  const soundWarnings = new Map<string, BundleWarning>();
  const setSoundWarning = (id: string, code: string | null) => {
    const previous = soundWarnings.get(id);
    if (previous?.code === code) return;
    if (previous) {
      report.warnings.splice(report.warnings.indexOf(previous), 1);
      soundWarnings.delete(id);
    }
    if (code) {
      const warning = {
        code, instanceId: id,
        detail: code === 'sound-load-failed'
          ? 'Audio lokal gagal dimuat/decode; Sound tidak berbunyi'
          : code === 'sound-cap'
            ? 'Cap sumber audio bersamaan tercapai; Sound ditahan'
            : code === 'sound-over-budget'
              ? 'PCM audio decoded melewati budget retained; Sound tidak ditahan'
              : 'SoundId tanpa aset audio lokal di manifest; tidak di-fetch dari cloud',
      };
      soundWarnings.set(id, warning);
      report.warnings.push(warning);
    }
  };
  const soundInstanceIndex = new Map(bundle.instances.map((i) => [i.id, i]));
  let sounds: LocalSounds | undefined;
  sounds = new LocalSounds(bundle, {
    ...(options.resolveAssetUrl ? { resolve: options.resolveAssetUrl } : {}),
    ...(options.loadSoundBuffer ? { loadBuffer: options.loadSoundBuffer } : {}),
    ...(options.createAudioContext ? { createContext: options.createAudioContext } : {}),
    partPosition: (id) => {
      const obj = objectsById.get(id);
      return obj ? [obj.position.x, obj.position.y, obj.position.z] : null;
    },
    partQuaternion: (id) => {
      const obj = objectsById.get(id);
      return obj
        ? [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w]
        : null;
    },
    onAccount: (id, bucket, warning) => {
      const authored = soundInstanceIndex.get(id);
      // Sound runtime ikut accounting (total naik saat pertama
      // muncul, turun saat destroy), sama seperti mesh runtime.
      const inst = authored ?? { id, className: 'Sound', name: id, parentId: null };
      const previous = soundBuckets.get(id);
      if (previous !== bucket) {
        if (previous) {
          report[previous]--;
          report.byClass[inst.className]![previous]--;
        }
        if (bucket) {
          if (!authored && !previous) report.total++;
          count(inst, bucket);
          soundBuckets.set(id, bucket);
        } else {
          soundBuckets.delete(id);
          report.total--;
        }
      }
      setSoundWarning(id, warning);
      report.localSoundsLoaded = sounds?.loadedCount() ?? report.localSoundsLoaded;
    },
    onChange: () => {
      report.localSoundsLoaded = sounds?.loadedCount() ?? report.localSoundsLoaded;
    },
    onWarning: (id, code) => setSoundWarning(id, code),
  });
  scene.userData.localSounds = sounds;
  report.localSoundsLoaded = sounds!.stats().loaded;
  // Animasi lokal (ADR-0052): registry terpisah seperti audio;
  // Animation authored/runtime dihitung rendered bila klip
  // manifest lokal valid, fallback placeholder bila tidak.
  const animationBuckets = new Map<string, AnimationBucket>();
  const animationWarnings = new Map<string, BundleWarning>();
  const setAnimationWarning = (id: string, code: string | null) => {
    const previous = animationWarnings.get(id);
    if (previous?.code === code) return;
    if (previous) {
      report.warnings.splice(report.warnings.indexOf(previous), 1);
      animationWarnings.delete(id);
    }
    if (code) {
      const warning = {
        code, instanceId: id,
        detail: code === 'animation-load-failed'
          ? 'Klip animasi lokal gagal dimuat/parse; Animation tidak berpose'
          : code === 'animation-cap'
            ? 'Cap AnimationTrack bersamaan tercapai; track ditahan'
            : 'AnimationId tanpa klip KeyframeSequence lokal di manifest; tidak di-fetch dari cloud',
      };
      animationWarnings.set(id, warning);
      report.warnings.push(warning);
    }
  };
  let animations: LocalAnimations | undefined;
  animations = new LocalAnimations(bundle, {
    ...(options.resolveAssetUrl ? { resolve: options.resolveAssetUrl } : {}),
    ...(options.loadAnimationClip ? { loadClip: options.loadAnimationClip } : {}),
    resolveRig: (_animatorId, ancestorIds) => {
      for (const id of ancestorIds) {
        const rig = avatarAssets.rigs.get(id)
          ?? avatarAssets.humanoidOwners.get(id)?.rig;
        if (rig && !rig.disposed) return rig;
      }
      return null;
    },
    onAccount: (id, bucket, warning) => {
      const authored = soundInstanceIndex.get(id);
      const inst = authored
        ?? { id, className: 'Animation', name: id, parentId: null };
      const previous = animationBuckets.get(id);
      if (previous !== bucket) {
        if (previous) {
          report[previous]--;
          report.byClass[inst.className]![previous]--;
        }
        if (bucket) {
          if (!authored && !previous) report.total++;
          count(inst, bucket);
          animationBuckets.set(id, bucket);
        } else {
          animationBuckets.delete(id);
          report.total--;
        }
      }
      setAnimationWarning(id, warning);
      report.localAnimationsLoaded = animations?.loadedCount()
        ?? report.localAnimationsLoaded;
    },
    onWarning: (id, code) => setAnimationWarning(id, code),
    onChange: () => {
      report.localAnimationsLoaded = animations?.loadedCount()
        ?? report.localAnimationsLoaded;
    },
  });
  scene.userData.localAnimations = animations;
  report.localAnimationsLoaded = animations!.stats().loaded;
  // Constraint physics lokal (ADR-0053): solver host tunggal;
  // constraint authored/runtime dihitung nonRendered tepat
  // sekali, warning mengikuti validitas endpoint/cap/disabled.
  const constraintBuckets = new Map<string, 'nonRendered'>();
  const constraintWarnings = new Map<string, BundleWarning>();
  const constraintDetails: Record<string, string> = {
    'constraint-disabled': 'Constraint Enabled=false; tidak disimulasikan',
    'constraint-outside-workspace':
      'Constraint di luar Workspace; tidak disimulasikan',
    'constraint-invalid-endpoint':
      'Endpoint constraint hilang/bukan Attachment-BasePart; tidak disimulasikan',
    'constraint-same-body':
      'Kedua endpoint constraint di body yang sama; tidak disimulasikan',
    'constraint-character-endpoint':
      'Endpoint constraint part karakter/NPC; tidak masuk solver lokal',
    'constraint-endpoint-outside-workspace':
      'Endpoint constraint di luar Workspace; tidak disimulasikan',
    'constraint-endpoint-fallen':
      'Endpoint constraint sudah jatuh/dihancurkan; tidak disimulasikan',
    'constraint-cap': 'Cap constraint aktif tercapai; constraint ditahan',
    'mover-disabled': 'Mover Enabled=false; tidak disimulasikan',
    'mover-outside-workspace':
      'Mover di luar Workspace; tidak disimulasikan',
    'mover-invalid-parent':
      'BodyMover legacy memerlukan parent BasePart langsung; tidak disimulasikan',
    'mover-invalid-endpoint':
      'Attachment0/1 mover hilang/bukan Attachment-BasePart; tidak disimulasikan',
    'mover-character-endpoint':
      'Endpoint mover part karakter/NPC; tidak masuk solver lokal',
    'mover-endpoint-outside-workspace':
      'Endpoint mover di luar Workspace; tidak disimulasikan',
    'mover-endpoint-fallen':
      'Endpoint mover sudah jatuh/dihancurkan; tidak disimulasikan',
    'mover-cap': 'Cap mover aktif tercapai; mover ditahan',
  };
  let constraintPhysics: ConstraintPhysics | undefined;
  constraintPhysics = new ConstraintPhysics(bundle, {
    onAccount: (id, className, bucket, warning) => {
      const authored = soundInstanceIndex.get(id);
      const inst = authored
        ?? { id, className, name: id, parentId: null };
      const previous = constraintBuckets.get(id);
      if (previous !== bucket) {
        if (previous) {
          report[previous]--;
          report.byClass[inst.className]![previous]--;
          constraintBuckets.delete(id);
        }
        if (bucket) {
          if (!authored && !previous) report.total++;
          count(inst, bucket);
          constraintBuckets.set(id, bucket);
        } else {
          report.total--;
        }
      }
      const oldWarning = constraintWarnings.get(id);
      if (oldWarning?.code !== warning) {
        if (oldWarning) {
          report.warnings.splice(
            report.warnings.indexOf(oldWarning), 1);
          constraintWarnings.delete(id);
        }
        if (warning && warning !== 'constraint-disabled'
          && warning !== 'mover-disabled') {
          const entry = {
            code: warning, instanceId: id,
            detail: constraintDetails[warning] ?? warning,
          };
          constraintWarnings.set(id, entry);
          report.warnings.push(entry);
        }
      }
      const stats = constraintPhysics?.stats();
      if (stats) {
        report.localConstraintsActive = stats.activeConstraints;
        report.localMoversActive = stats.activeMovers;
        report.dynamicBodies = stats.dynamicBodies;
      }
    },
    onTransform: (id, position, quaternion) => {
      const obj = objectsById.get(id);
      if (!obj || obj.userData.avatarRig
        || obj.userData.runtimeNpcProxy
        || obj.userData.clothingEntry) return;
      obj.position.copy(position);
      obj.quaternion.copy(quaternion);
      const ref = obj.userData.instancedRef as
        InstancedRef | undefined;
      if (ref) writeInstanceMatrix(ref, obj);
    },
  });
  scene.userData.constraintPhysics = constraintPhysics;
  scene.userData.renderReport = report;
  {
    const stats = constraintPhysics.stats();
    report.localConstraintsActive = stats.activeConstraints;
        report.localMoversActive = stats.activeMovers;
    report.dynamicBodies = stats.dynamicBodies;
  }
  const initialReady = Promise.all(meshJobs);

  return {
    scene,
    report,
    bounds,
    objectsById,
    distanceCullHandles,
    // Snapshot saat akses (lihat BuiltScene.ready): job awal +
    // job pengganti pakaian yang sudah berjalan; job yang dimulai
    // sesudah akses ini tidak ikut menunggu.
    get ready(): Promise<void> {
      const jobs = [...avatarAssets.pendingJobs, ...meshes.jobs,
        ...sounds!.jobs, ...animations!.jobs];
      return Promise.all([initialReady, ...jobs]).then(() => {
        if (!scene.userData.roplayDisposed) {
          report.drawCallsApprox = countDrawCalls(scene);
          report.localSoundsLoaded = sounds!.stats().loaded;
          report.localAnimationsLoaded = animations!.stats().loaded;
        }
      });
    },
  };
}

/**
 * Dispose geometries/materials/textures under a scene graph.
 * Kepemilikan: geometri/material/tekstur non-shared milik scene
 * dilepas tepat sekali walau dipakai banyak mesh; tekstur cache
 * prosedural (roplaySharedTexture) milik cache global dan tetap
 * hidup lintas reload; atlas/dummy batch milik BatchContext scene
 * (uniform shader, tidak terjangkau traversal material).
 */
export function disposeScene(root: THREE.Object3D): void {
  if (root.userData.roplayDisposed) return;
  root.userData.roplayDisposed = true;
  (root.userData.localMeshes as LocalMeshes | undefined)?.dispose();
  const localLights = root.userData.localLightRegistry as LocalLightRegistry | undefined;
  if (localLights) {
    for (const state of localLights.lights.values()) detachLocalLight(state);
    delete root.userData.localLightRegistry;
    root.userData.localLightCount = 0;
    root.userData.pointLightCount = 0;
  }
  (root.userData.disposeAvatarImages as (() => void) | undefined)?.();
  const avatarAssets = root.userData.avatarAssets as SceneAvatarAssets | undefined;
  // Tekstur pakaian milik entri (rig meminjam): kumpulkan semua —
  // tampil, kalah slot, maupun detach — lepas tepat sekali di bawah
  // sesudah rig melepas referensinya.
  const garmentTextures = new Set<THREE.Texture>();
  for (const entry of avatarAssets?.garments.values() ?? []) {
    cancelGarmentLoad(avatarAssets, entry);
    if (entry.texture) garmentTextures.add(entry.texture);
    entry.texture = null; entry.textureAssetId = null; entry.applied = false;
  }
  // Holder aksesori detach + mesh simpanan tidak terjangkau
  // traversal scene; yang terpasang dilepas rig.dispose di bawah.
  for (const state of avatarAssets?.accessories.values() ?? []) {
    if (!state.attached) disposeAccessoryHolder(state.holder);
  }
  // Wajah player milik entri wajah (rig meminjam), sama seperti
  // pakaian: batalkan load, kumpulkan tekstur untuk dilepas
  // tepat sekali sesudah rig melepas referensinya.
  for (const entry of avatarAssets?.faceEntries.values() ?? []) {
    cancelFaceLoad(avatarAssets, entry);
    if (entry.texture) garmentTextures.add(entry.texture);
    entry.texture = null; entry.textureAssetId = null; entry.applied = false;
  }
  avatarAssets?.pendingAccessories.clear();
  avatarAssets?.handleOwners.clear();
  avatarAssets?.handleParents.clear();
  avatarAssets?.bodyColors.clear();
  // Lepas rig lebih dulu; texture pakaian dapat dibagi antar anggota.
  // Rig player bisa belum diadopsi ProxyRenderer (di luar scene
  // graph) — tetap wajib di-dispose, bukan bocor antar-reload.
  const rigs: THREE.Object3D[] = [];
  root.traverse((obj) => { if (rigOf(obj)) rigs.push(obj); });
  const playerGroup = root.userData.playerAvatarGroup as
    THREE.Group | undefined;
  if (playerGroup && !rigs.includes(playerGroup)) rigs.push(playerGroup);
  for (const group of rigs) { rigOf(group)!.dispose(); group.removeFromParent(); }
  for (const texture of garmentTextures) disposeAvatarTexture(texture);
  (root.userData.decals as DecalPlanes | undefined)?.dispose();
  (root.userData.effects as Effects | undefined)?.dispose();
  (root.userData.localSounds as LocalSounds | undefined)?.dispose();
  (root.userData.localAnimations as LocalAnimations | undefined)?.dispose();
  (root.userData.constraintPhysics as ConstraintPhysics | undefined)?.dispose();
  (root.userData.skyEnvironment as SkyEnvironment | undefined)?.dispose();
  delete root.userData.runtimeNpcs;
  const batchContext = root.userData.batchContext as BatchContext | undefined;
  const ownedByContext = new Set(batchContext?.textures ?? []);
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    if (obj.userData.meshRegistryOwned) return;
    if (obj instanceof THREE.DirectionalLight) obj.dispose();
    if (obj instanceof THREE.InstancedMesh) obj.dispose(); // instance buffers
    if (obj instanceof THREE.Points) {
      geometries.add(obj.geometry);
      materials.add(obj.material as THREE.Material);
    }
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
      if (obj.geometry) geometries.add(obj.geometry);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        materials.add(m);
        for (const value of Object.values(m)) {
          if (value instanceof THREE.Texture
            && !value.userData.roplaySharedTexture
            && !ownedByContext.has(value)) {
            textures.add(value);
          }
        }
        // Tekstur cakram matahari/bulan hidup di uniform shader.
        if (m instanceof THREE.ShaderMaterial) {
          for (const uniform of Object.values(m.uniforms)) {
            const value = uniform?.value;
            if (value instanceof THREE.Texture
              && !value.userData.roplaySharedTexture
              && !ownedByContext.has(value)) {
              textures.add(value);
            }
          }
        }
      }
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  // Konteks tetap tercatat: dispose ulang tetap tahu tekstur
  // mana milik konteks (dispose-nya sendiri idempoten).
  batchContext?.dispose();
}

/**
 * Terapkan filter caster tier kualitas ke scene yang sudah dibangun
 * (ADR-0043): grup instanced + mesh individu dengan kelas caster
 * tercatat mengikuti policy; mesh tanpa catatan (rig avatar,
 * MeshPart lokal) dinilai dari diagonal geometri x skala dan
 * opacity materialnya, dengan castShadow authored pertama kali
 * dicatat supaya tier naik bisa mengembalikannya.
 */
export function applyShadowTier(scene: THREE.Scene, tier: QualityTier): void {
  scene.userData.qualityTier = tier;
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.transparentMerged || obj.userData.contactShadow || obj.userData.meshRegistryOwned) return;
    if (obj.parent?.name === '__sky' || obj.parent?.name === '__decalPlanes'
      || obj.parent?.name === '__effects'
      || obj.parent?.name === '__worldGui' || obj.name.startsWith('__studio_')) return;
    let casterClass = obj.userData.shadowCasterClass as ShadowCasterClass | undefined;
    if (!casterClass) {
      if (obj.userData.shadowAuthored === undefined) {
        obj.userData.shadowAuthored = obj.castShadow;
      }
      const authored = obj.userData.shadowAuthored as boolean;
      if (!authored) { obj.castShadow = false; return; }
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      const size = obj.geometry.boundingBox!.getSize(new THREE.Vector3());
      const scale = obj.getWorldScale(new THREE.Vector3());
      const diagonal = Math.hypot(
        size.x * Math.abs(scale.x), size.y * Math.abs(scale.y),
        size.z * Math.abs(scale.z));
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const opacity = Math.min(...mats.map((m) => m?.opacity ?? 1));
      casterClass = shadowCasterClass(authored, opacity, diagonal);
      obj.userData.shadowCasterClass = casterClass;
      obj.userData.shadowDiagonal = diagonal;
    }
    obj.castShadow = shadowCasterAllowed(casterClass, tier);
  });
  syncLocalLightShadows(scene);
  (scene.userData.effects as Effects | undefined)?.setTier(tier);
  (scene.userData.localMeshes as LocalMeshes | undefined)?.setTier(tier);
}

/**
 * Urutkan SEMUA entri transparan global jauh->dekat dalam RUANG
 * PANDANG kamera (kedalaman = dot(posisi-kamera, arah pandang),
 * paritas sorting transparan Three/Roblox), bukan jarak Euclidean
 * dan bukan per batch: di kamera miring urutan Euclidean beda dari
 * urutan pandang, dan batch per kind/kuadran tidak bisa menyisip
 * antar-grup.
 *
 * Fix loop 3 Dot PR#51: mesh tergabung utuh juga tidak bisa
 * menyisip terhadap objek transparan INDIVIDU (air terrain
 * renderOrder tetap, MeshPart lokal, part promosi runtime) —
 * far-glass/air/near-glass selalu salah satu sisi. Sekarang entri
 * dipartisi jadi bucket per interval kedalaman terhadap objek
 * individu itu dan seluruh urutan (bucket + objek) diberi
 * renderOrder berurutan jauh->dekat, jadi blend global setara
 * sorting per-objek baseline. Kedalaman objek individu dari
 * pusat bounding box dunia (air: geometri koordinat dunia di
 * mesh origin, posisi objeknya bukan pusat air). Bucket berbagi
 * atribut vertex mesh utama; hanya indeks + faceIds picking per
 * bucket yang ditulis ulang, dan hanya bila partisi berubah.
 * Mengembalikan 1 bila partisi/urutan berubah, 0 bila sudah benar.
 */
export function sortTransparentInstances(
  scene: THREE.Scene,
  _objectsById: Map<string, THREE.Object3D>,
  cameraPosition: THREE.Vector3,
  cameraForward?: THREE.Vector3,
): number {
  let state: MergedTransparent | undefined;
  scene.traverse((obj) => {
    if (!state && obj.userData.transparentMerged) {
      state = obj.userData.transparentMerged as MergedTransparent;
    }
  });
  if (!state || state.entries.length === 0) return 0;
  const forward = cameraForward && cameraForward.lengthSq() > 0
    ? cameraForward.clone().normalize() : null;
  const depthOf = (worldPos: THREE.Vector3): number => {
    const rel = worldPos.clone().sub(cameraPosition);
    // Tanpa arah pandang (pemanggil lama/tes): jarak Euclidean
    // kuadrat sebagai fallback terdokumentasi.
    return forward ? rel.dot(forward) : rel.lengthSq();
  };
  const depths = state.entries.map((entry) => depthOf(entry.handle.position));
  const order = state.entries.map((_, i) => i)
    .sort((a, b) => (depths[b]! - depths[a]!) || (a - b));

  // Objek transparan individu di scene: air, MeshPart lokal,
  // promosi runtime, rig/avatar tembus. Bucket tergabung, gizmo
  // Studio (highlight depthTest mati renderOrder 999 tetap di
  // atas), dan material tak terlihat (opacity ~0) dikecualikan.
  interface Other { obj: THREE.Mesh; depth: number; seq: number }
  const others: Other[] = [];
  let seq = 0;
  scene.traverse((obj) => {
    seq++;
    if (!(obj instanceof THREE.Mesh) || obj instanceof THREE.InstancedMesh) return;
    if (obj.userData.transparentMerged) return;
    if (obj.userData.contactShadow || obj.name.startsWith('__studio_') || obj.parent?.name === '__decalPlanes' || obj.parent?.name === '__worldGui' || obj.parent?.name === '__sky') return;
    // Overlay editor (gizmo renderOrder Infinity, highlight 999)
    // selalu di atas, bukan peserta urutan blend dunia.
    if (obj.renderOrder >= 999) return;
    for (let p: THREE.Object3D | null = obj; p; p = p.parent) {
      if (!p.visible) return;
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const seeThrough = mats.some((m) => m && m.transparent
      && m.depthTest !== false
      && typeof m.opacity === 'number' && m.opacity > 0.001);
    if (!seeThrough) return;
    if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
    const center = obj.geometry.boundingBox!.getCenter(new THREE.Vector3());
    obj.localToWorld(center);
    others.push({ obj, depth: depthOf(center), seq });
  });
  others.sort((a, b) => (b.depth - a.depth) || (a.seq - b.seq));

  // Urutan gambar global: bucket entri lebih jauh dari objek
  // berikutnya, lalu objek itu, dan seterusnya jauh->dekat.
  // Kedalaman sama: objek individu dulu, entri sesudahnya.
  type Item = { bucket: number[] } | { other: THREE.Mesh };
  const items: Item[] = [];
  let at = 0;
  for (const other of others) {
    const bucket: number[] = [];
    while (at < order.length && depths[order[at]!]! > other.depth) {
      bucket.push(order[at++]!);
    }
    if (bucket.length > 0) items.push({ bucket });
    items.push({ other: other.obj });
  }
  if (at < order.length) items.push({ bucket: order.slice(at) });

  const signature = items.map((item) => 'bucket' in item
    ? `b:${item.bucket.join(',')}` : `o:${item.other.uuid}`).join('|');
  if (signature === state.signature) return 0;
  state.signature = signature;
  state.order = order;
  state.faceIds = order.flatMap((entryIndex) => {
    const entry = state!.entries[entryIndex]!;
    return Array.from({ length: entry.vertexCount / 3 }, () => entry.id);
  });

  // Pool bucket: buat seperlunya, sembunyikan sisa. Bucket baru
  // berbagi atribut + boundingSphere mesh utama (dirty vertex
  // cukup menulis atribut bersama sekali).
  const bucketCount = items.filter((i) => 'bucket' in i).length;
  const parent = state.mesh.parent ?? scene;
  while (state.buckets.length < bucketCount) {
    const geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'uv', 'color',
      'instanceBatchParams', 'instanceBatchEmissive',
      'instanceBatchPattern', 'batchTilingScale', 'instanceBatchEnv']) {
      geometry.setAttribute(name,
        state.mesh.geometry.getAttribute(name));
    }
    geometry.boundingSphere = state.mesh.geometry.boundingSphere;
    const bucket = new THREE.Mesh(geometry, state.mesh.material);
    bucket.name = '__transparent_merged';
    bucket.position.copy(state.mesh.position);
    bucket.castShadow = false;
    bucket.receiveShadow = true;
    bucket.frustumCulled = true;
    bucket.userData.transparentMerged = state;
    bucket.userData.instanceIds = state.mesh.userData.instanceIds;
    parent.add(bucket);
    state.buckets.push(bucket);
  }

  let bucketIndex = 0;
  items.forEach((item, itemIndex) => {
    // Basis 10: di atas air lama (2)/promosi (0), di bawah
    // highlight gizmo Studio (999).
    const renderOrder = 10 + itemIndex;
    if ('other' in item) {
      item.other.renderOrder = renderOrder;
      return;
    }
    const bucket = state!.buckets[bucketIndex++]!;
    bucket.visible = true;
    bucket.renderOrder = renderOrder;
    const index: number[] = [];
    const faceIds: string[] = [];
    for (const entryIndex of item.bucket) {
      const entry = state!.entries[entryIndex]!;
      for (let i = 0; i < entry.vertexCount; i++) {
        index.push(entry.vertexStart + i);
      }
      for (let f = 0; f < entry.vertexCount / 3; f++) faceIds.push(entry.id);
    }
    // Pakai ulang buffer indeks bucket bila kapasitas cukup:
    // partisi berubah saat kamera bergerak, alokasi per frame
    // tidak perlu. drawRange membatasi segmen aktif.
    const existing = bucket.geometry.getIndex();
    if (existing && existing.array.length >= index.length) {
      (existing.array as Uint32Array).set(index);
      existing.needsUpdate = true;
      bucket.geometry.setDrawRange(0, index.length);
    } else {
      bucket.geometry.setIndex(index);
      bucket.geometry.setDrawRange(0, index.length);
    }
    bucket.userData.transparentFaceIds = faceIds;
  });
  for (; bucketIndex < state.buckets.length; bucketIndex++) {
    const bucket = state.buckets[bucketIndex]!;
    bucket.visible = false;
    bucket.geometry.setDrawRange(0, 0);
    bucket.userData.transparentFaceIds = [];
  }
  return 1;
}

/** Write a handle's transform into its instance slot / merged entry. */
function writeInstanceMatrix(ref: InstancedRef, handle: THREE.Object3D): void {
  if (handle.userData.outsideWorkspace || handle.userData.runtimeNpcProxy || handle.userData.meshRegistryHidden) {
    // Parent keluar Workspace (loop2 P2): gerak CFrame /
    // distance-culling tidak boleh menghidupkan slot part
    // yang visualnya sudah keluar Workspace.
    hideInstance(ref);
    return;
  }
  if (handle.userData.distanceCulled) {
    // Tetap tersembunyi sampai updateDistanceCulling menampilkannya
    // lagi di posisi handle terbaru.
    hideInstance(ref);
    return;
  }
  if (ref.merged) {
    ref.merged.entry.hidden = false;
    writeMergedEntryVertices(ref.merged.state, ref.merged.entry);
    return;
  }
  const mesh = ref.mesh as THREE.InstancedMesh;
  const scale = ref.shapeScale.clone().multiply(handle.scale);
  const matrix = new THREE.Matrix4().compose(
    handle.position, handle.quaternion, scale);
  mesh.setMatrixAt(ref.index, matrix);
  mesh.instanceMatrix.needsUpdate = true;
  // Perluas boundingSphere chunk agar frustum culling tidak membuang
  // part yang dirty-move keluar sel asalnya (V1). Radius dari
  // setengah diagonal ukuran efektif part, BUKAN shapeScale: wedge
  // shapeScale-nya (1,1,1) karena geometrinya exact-Size, jadi
  // wedge besar dulu hanya memperluas sphere +1 stud dan chunk-nya
  // bisa ter-cull padahal badan wedge masih di tepi frustum
  // (Dot PR#27 P2).
  const sphere = mesh.boundingSphere;
  if (sphere) {
    const base = handle.userData.baseSize as THREE.Vector3 | undefined;
    const r = base
      ? 0.5 * Math.hypot(base.x * handle.scale.x, base.y * handle.scale.y, base.z * handle.scale.z)
      : Math.max(scale.x, scale.y, scale.z);
    const d = sphere.center.distanceTo(handle.position) + r;
    if (d > sphere.radius) sphere.radius = d;
  }
}

/**
 * V1 distance culling: part kecil (<2 stud) lebih jauh dari 150 stud
 * dari kamera disembunyikan (slot skala nol), tampil lagi di <140
 * (histeresis anti-kedip). Bentuk objek tidak berubah — degradasi
 * kualitas jarak jauh saja, sesuai aturan Rizky. Part yang sudah
 * dipromosikan/destroy (tanpa instancedRef) dilewati.
 * Mengembalikan jumlah part yang sedang ter-cull.
 */
export function updateDistanceCulling(
  handles: readonly THREE.Object3D[],
  cameraPosition: THREE.Vector3,
  farDistance = 150,
  nearDistance = 140,
): number {
  let culled = 0;
  for (const handle of handles) {
    const ref = handle.userData.instancedRef as InstancedRef | undefined;
    // Tanpa ref = slot sudah diputus (destroy/promosi); tanpa flag
    // kandidat = part membesar >= 2 stud, bukan part kecil lagi.
    if (!ref || !handle.userData.distanceCullCandidate) continue;
    // Posisi kamera cek terakhir disimpan per handle: dirty
    // CFrame/Size mengevaluasi ulang kandidat terhadap kamera ini
    // walau kamera diam (cek berkala hanya saat kamera bergerak).
    const lastCam = (handle.userData.lastCullCameraPosition ??=
      new THREE.Vector3()) as THREE.Vector3;
    lastCam.copy(cameraPosition);
    const dist = handle.position.distanceTo(cameraPosition);
    if (!handle.userData.distanceCulled && dist > farDistance) {
      handle.userData.distanceCulled = true;
      hideInstance(ref);
    } else if (handle.userData.distanceCulled && dist < nearDistance) {
      handle.userData.distanceCulled = false;
      writeInstanceMatrix(ref, handle);
    }
    if (handle.userData.distanceCulled) culled++;
  }
  return culled;
}

/** Hide an instance slot / merged entry (destroy / promotion). */
function hideInstance(ref: InstancedRef): void {
  if (ref.merged) {
    ref.merged.entry.hidden = true;
    writeMergedEntryVertices(ref.merged.state, ref.merged.entry);
    return;
  }
  const mesh = ref.mesh as THREE.InstancedMesh;
  mesh.setMatrixAt(ref.index, new THREE.Matrix4().makeScale(0, 0, 0));
  mesh.instanceMatrix.needsUpdate = true;
}

/**
 * Putuskan handle dari slot instanced-nya selamanya (destroy /
 * promosi): slot diskala-nol DAN referensi di handle dihapus.
 * Handle lama masih ada di distanceCullHandles; tanpa pemutusan
 * ini, part kecil yang ter-cull lalu di-destroy/dipromosikan akan
 * MUNCUL LAGI sebagai duplikat saat kamera mendekat dan
 * updateDistanceCulling menulis ulang slot lamanya (Dot PR#27 P1).
 */
function severInstancedRef(handle: THREE.Object3D): void {
  const ref = handle.userData.instancedRef as InstancedRef | undefined;
  if (ref) hideInstance(ref);
  delete handle.userData.instancedRef;
  delete handle.userData.distanceCulled;
  delete handle.userData.distanceCullCandidate;
  delete handle.userData.lastCullCameraPosition;
}

/**
 * Promote an instanced part to a real individual Mesh (dirty change
 * that instance slots cannot express). Preserves transform, scale
 * ratio, baseSize and the handle's own material; the slot is hidden
 * and objectsById now points at the scene Mesh.
 */
function promoteInstanced(
  scene: THREE.Scene,
  objectsById: Map<string, THREE.Object3D>,
  id: string,
  handle: THREE.Mesh,
): THREE.Mesh {
  const ref = handle.userData.instancedRef as InstancedRef;
  severInstancedRef(handle);
  const baseSize = handle.userData.baseSize as THREE.Vector3;
  const mesh = new THREE.Mesh(geometryForShape(ref.shapeName, baseSize).geometry, handle.material);
  const tiling = materialTiling(handle.material as THREE.Material);
  if (tiling) tiling.mode = ref.tilingMode;
  mesh.position.copy(handle.position);
  mesh.quaternion.copy(handle.quaternion);
  mesh.scale.copy(handle.scale);
  refreshMeshTiling(mesh);
  mesh.userData.shadowCasterClass = ref.merged?.entry.casterClass
    ?? handle.userData.shadowCasterClass ?? 'large';
  mesh.userData.shadowDiagonal = handle.userData.shadowDiagonal;
  mesh.userData.shadowAuthored = handle.userData.shadowAuthored;
  mesh.castShadow = shadowCasterAllowed(
    mesh.userData.shadowCasterClass as ShadowCasterClass,
    (scene.userData.qualityTier as QualityTier | undefined) ?? 'standard');
  mesh.receiveShadow = true;
  mesh.name = handle.name;
  mesh.userData.instanceId = id;
  mesh.userData.baseSize = baseSize.clone();
  // Transparansi yang sudah dilacak di handle ikut pindah (Dot
  // PR#26 B1): Transparency server dan LocalTransparencyModifier
  // client datang sebagai entry terpisah, jadi nilai pertama yang
  // mempromosikan part harus tetap terbaca entry kedua — kalau
  // tidak opacity efektif dihitung ulang dari 0 (0.5 bukan 0.25).
  if (handle.userData.transparency !== undefined) {
    mesh.userData.transparency = handle.userData.transparency;
  }
  if (handle.userData.decalOutsideWorkspace !== undefined) {
    mesh.userData.decalOutsideWorkspace = handle.userData.decalOutsideWorkspace;
  }
  // Ancestry visual ikut pindah (loop2 P2): promosi saat part
  // di luar Workspace tidak boleh menampilkannya lagi.
  if (handle.userData.meshRegistryHidden) {
    mesh.userData.meshRegistryHidden = true;
    mesh.visible = false;
  }
  if (handle.userData.outsideWorkspace !== undefined) {
    mesh.userData.outsideWorkspace = handle.userData.outsideWorkspace;
    mesh.visible = !handle.userData.outsideWorkspace && !handle.userData.meshRegistryHidden;
  }
  if (handle.userData.runtimeNpcProxy) {
    mesh.userData.runtimeNpcProxy = true;
    mesh.visible = false;
  }
  if (handle.userData.localTransparencyModifier !== undefined) {
    mesh.userData.localTransparencyModifier = handle.userData.localTransparencyModifier;
  }
  scene.add(mesh);
  objectsById.set(id, mesh);
  return mesh;
}

/**
 * Terapkan dirty entries Luau ke proxy Three (T08): CFrame ->
 * position/quaternion, Size -> scale relatif baseSize, Color/
 * Transparency -> material, Destroy -> hapus object, part runtime
 * baru -> proxy; rekonsiliasi NPC lengkap sebelum flush selesai.
 * Part Character lokal dilewati (avatar mesh T05).
 * Part instanced (T11) ditulis ke slot InstancedMesh-nya; perubahan
 * Transparency / Color emissive mempromosikannya jadi Mesh individu.
 * Mengembalikan jumlah entry yang benar-benar diterapkan.
 */
export function applyDirtyToScene(
  scene: THREE.Scene,
  objectsById: Map<string, THREE.Object3D>,
  entries: readonly DirtyEntry[],
): number {
    if (scene.userData.roplayDisposed || entries.length === 0) return 0;
    let applied = 0;
    const npcs = scene.userData.runtimeNpcs as RuntimeNpcRegistry | undefined;
    const npcChanges = npcs?.update(entries);
    if (npcChanges) entries = npcChanges.entries;
    const registry = localLightRegistry(scene);
    const hadLights = registry.lights.size > 0;
    const { updated: lightUpdates, removed } = updateLocalLightRegistry(registry, entries);
    let syncLights = lightUpdates.size > 0 || removed;
    let syncShadows = false;
    const decals = scene.userData.decals as DecalPlanes | undefined;
    // Lepas slot Humanoid dulu: urutan batch tidak menentukan
    // apakah pengganti bisa terdaftar.
    {
      const assets0 = scene.userData.avatarAssets as
        SceneAvatarAssets | undefined;
      if (assets0) {
        for (const entry of entries) {
          if (entry.className !== 'Humanoid') continue;
          if (entry.destroyed) {
            assets0.humanoidCandidates.delete(entry.id);
            assets0.formerHumanoidOwners.delete(entry.id);
          }
          const candidate = assets0.humanoidCandidates.get(entry.id);
          if (candidate && (!entry.changed
            || entry.changed.includes('RigType'))) {
            candidate.rigType = entry.props.RigType;
          }
          if (candidate && (!entry.changed
            || entry.changed.includes('Parent'))
            && entry.parentId !== candidate.parentId) {
            assets0.humanoidCandidates.delete(entry.id);
          }
          const owner = assets0.humanoidOwners.get(entry.id) as
            { parentId: string; pendingRigType?: string } | undefined;
          if (owner && (entry.destroyed
            || ((!entry.changed || entry.changed.includes('Parent'))
              && entry.parentId !== owner.parentId))) {
            assets0.humanoidOwners.delete(entry.id);
            if (entry.destroyed) {
              assets0.formerHumanoidOwners.delete(entry.id);
            } else assets0.formerHumanoidOwners.set(entry.id,
              entry.changed?.includes('RigType')
                ? entry.props.RigType
                : owner.pendingRigType
                  ?? (owner as { appliedRigType?: string })
                    .appliedRigType);
          }
        }
      }
    }
    {
      const assets0 = scene.userData.avatarAssets as
        SceneAvatarAssets | undefined;
      if (assets0) {
        for (const [id, candidate] of assets0.humanoidCandidates) {
          if ([...assets0.humanoidOwners.values()]
            .some((o) => o.parentId === candidate.parentId)) continue;
          const rig = assets0.rigs.get(candidate.parentId);
          if (!rig || rig.group.userData.runtimeNpc) continue;
          assets0.humanoidOwners.set(id, {
            rig, parentId: candidate.parentId,
            pendingRigType: candidate.rigType,
          } as never);
          {
            rig.setRigType(candidate.rigType === 'R15' ? 'R15' : 'R6');
            const anchor = rig.group.userData.rigAnchor as
              { offsetY: number; rigHeight: number } | undefined;
            if (anchor) {
              anchor.offsetY = rig.anchorOffsetY;
              anchor.rigHeight = rig.anchorHeight;
            }
            rig.group.userData.decalRigLimb =
              rig.limbMesh(rig.anchorLimbName);
            for (const obj of objectsById.values()) {
              if (obj.userData.avatarRig !== rig) continue;
              const name = obj.userData.rigLimbName as
                LimbName | undefined;
              if (!name) continue;
              const mesh = rig.limbMesh(name);
              if (mesh) {
                obj.userData.rigLimbMesh = mesh;
                const transparency = obj.userData.transparency as
                  number | undefined;
                if (transparency !== undefined) {
                  const ltm = obj.userData.localTransparencyModifier as
                    number | undefined;
                  const mats = Array.isArray(mesh.material)
                    ? mesh.material : [mesh.material];
                  for (const mat of mats) {
                    mat.opacity = (1 - transparency) * (1 - (ltm ?? 0));
                    mat.transparent = mat.opacity < 1;
                    mat.depthWrite = mat.opacity >= 1;
                  }
                  if (name === rig.anchorLimbName) {
                    rig.setTorsoOpacity(
                      (1 - transparency) * (1 - (ltm ?? 0)));
                  }
                  if (name === 'Head') {
                    rig.setHeadOpacity(
                      (1 - transparency) * (1 - (ltm ?? 0)));
                  }
                }
              } else delete obj.userData.rigLimbMesh;
            }
          }
        }
      }
    }
    for (const entry of entries) {
      if (isPostEffectClass(entry.className)) {
        // PostEffect hidup (ADR-0044): prop/Parent/Enabled/Destroy
        // memperbarui registry seleksi; pipeline membaca resolve()
        // berikutnya. Entry basi per-property tidak menimpa.
        const post = scene.userData.postEffects as PostEffects | undefined;
        if (post?.applyDirty(entry)) applied++;
        continue;
      }
      if (entry.className === 'Sky' || entry.className === 'Atmosphere') {
        // Seleksi hidup (Dot PR73 loop3 P3): hanya Sky/Atmosphere
        // anak Lighting kanonik terpilih yang menggerakkan
        // environment. Duplikat/di luar Lighting/unparented/anak
        // instance authored ber-id `service:Lighting` dilacak
        // registry untuk promosi, tapi dirty-nya tidak diterapkan
        // dan tidak dihitung applied. Destroy/reparent pemenang
        // mempromosikan pengganti atau reset default/netral.
        const selection = scene.userData.skyAtmosphereSelection as
          SkyAtmosphereSelection | undefined;
        if (!selection?.applyDirty(entry)) continue;
        const env = scene.userData.skyEnvironment as
          SkyEnvironment | undefined;
        const resolved = selection.resolve();
        if (env && entry.className === 'Sky') {
          env.updateSkyProps(resolved.sky);
          // Visual milik Sky build (kubus muka + tekstur cakram
          // matahari/bulan, loop4 P2): seleksi yang pindah
          // menyembunyikan kubus (gradien) dan melepas cakram ke
          // prosedural, kembali menampilkannya persis.
          env.setBuildSkySelected(
            resolved.skyId !== null
            && resolved.skyId === scene.userData.buildSkyId);
        } else if (env) {
          env.setAtmosphere(resolved.atmosphere);
        }
        applied++;
        continue;
      }
      if (entry.className === 'Lighting') {
        // Hanya Lighting service kanonik (authored anak DataModel
        // atau sintetis bebas-tabrakan dari GetService) yang
        // menggerakkan exposure + lingkungan; Lighting liar
        // arbitrer — termasuk yang ber-id `service:Lighting`
        // saat service sintetis memakai id fallback — diabaikan,
        // bukan menimpa service.
        if (entry.id !== (scene.userData.postEffects as
            PostEffects | undefined)?.lightingId) {
          continue;
        }
        if (!entry.destroyed) {
          // ExposureCompensation hidup di registry post, bukan
          // config langit; terapkan walau environment tidak ada.
          (scene.userData.postEffects as PostEffects | undefined)
            ?.applyDirty(entry);
        }
        // Lingkungan hidup (ADR-0043): ClockTime/Fog berubah
        // runtime memperbarui fog, gradien, cahaya, cakram
        // matahari/bulan di tempat. Hanya key yang berubah yang
        // menimpa (merge per-property seperti jalur lain).
        const env = scene.userData.skyEnvironment as SkyEnvironment | undefined;
        if (!env || entry.destroyed) continue;
        const changed = (key: string) =>
          !entry.changed || entry.changed.includes(key);
        const props = entry.props;
        const color = (v: [number, number, number] | undefined) => v
          ? new THREE.Color().setRGB(v[0], v[1], v[2], THREE.SRGBColorSpace)
          : undefined;
        env.updateLighting({
          ...(changed('ClockTime') ? { clockTime: props.ClockTime } : {}),
          ...(changed('Brightness') ? { brightness: props.Brightness } : {}),
          ...(changed('FogStart') ? { fogStart: props.FogStart } : {}),
          ...(changed('FogEnd') ? { fogEnd: props.FogEnd } : {}),
          ...(changed('GlobalShadows') ? { globalShadows: props.GlobalShadows } : {}),
          ...(changed('ShadowSoftness') ? { shadowSoftness: props.ShadowSoftness } : {}),
          ...(changed('GeographicLatitude') ? { geographicLatitude: props.GeographicLatitude } : {}),
          ...(changed('EnvironmentDiffuseScale') ? { envDiffuseScale: props.EnvironmentDiffuseScale } : {}),
          ...(changed('EnvironmentSpecularScale') ? { envSpecularScale: props.EnvironmentSpecularScale } : {}),
          ...(changed('Ambient') && props.Ambient ? { ambient: color(props.Ambient) } : {}),
          ...(changed('OutdoorAmbient') && props.OutdoorAmbient ? { outdoorAmbient: color(props.OutdoorAmbient) } : {}),
          ...(changed('FogColor') && props.FogColor ? { fogColor: color(props.FogColor) } : {}),
        });
        if (changed('GlobalShadows')) syncShadows = true;
        applied++;
        continue;
      }
      const assets = scene.userData.avatarAssets as SceneAvatarAssets | undefined;
      // Untuk NPC runtime, set anggota yang lengkap menang atas enum
      // RigType (seperti deteksi authored). Jangan memaksa rebuild yang
      // akan menggambar anggota fiktif atau menyembunyikan part asli.
      if (entry.className === 'Humanoid' && npcs?.isModel(npcs.parentOf(entry.id))) {
        assets?.humanoidCandidates.delete(entry.id);
        assets?.formerHumanoidOwners.delete(entry.id);
        continue;
      }
      // Humanoid.RigType hidup (ADR-0045): rig pemilik parent
      // Humanoid (model NPC / StarterCharacter / Character lokal)
      // dibangun ulang R6<->R15 di grup yang sama; pakaian,
      // aksesori, wajah, warna, pose dipertahankan rig.
      if (assets && entry.className === 'Humanoid' && entry.destroyed) {
        assets.humanoidOwners.delete(entry.id);
        continue;
      }
      if (assets && entry.className === 'Humanoid' && !entry.destroyed
        && entry.parentId && assets.rigs.has(entry.parentId)
        && entry.parentId !== scene.userData.playerModelId
        && (assets.humanoidCandidates.has(entry.id)
          || assets.humanoidOwners.has(entry.id)
          || !entry.changed || entry.changed.includes('Parent'))) {
        const existingCandidate = assets.humanoidCandidates.get(entry.id);
        assets.humanoidCandidates.set(entry.id, {
          parentId: existingCandidate
            && !entry.changed?.includes('Parent')
            ? existingCandidate.parentId : entry.parentId,
          rigType: (!existingCandidate
            && (!entry.changed || entry.changed.includes('Parent')
              || entry.changed.includes('RigType')))
            || !entry.changed
            || entry.changed?.includes('RigType')
            ? entry.props.RigType : existingCandidate?.rigType,
        });
      }
      if (assets && entry.className === 'Humanoid' && entry.destroyed) {
        assets.humanoidCandidates.delete(entry.id);
      }
      if (assets && entry.className === 'Humanoid' && !entry.destroyed
        && (!entry.changed || entry.changed.includes('Parent')
          || assets.humanoidCandidates.has(entry.id))
        && entry.parentId && entry.parentId !== scene.userData.playerModelId
        && assets.rigs.has(
          assets.humanoidCandidates.get(entry.id)?.parentId
            ?? entry.parentId)
        && ![...assets.humanoidOwners.values()]
          .some((o) => o.parentId
            === (assets.humanoidCandidates.get(entry.id)?.parentId
              ?? entry.parentId))) {
        const candidateParent =
          assets.humanoidCandidates.get(entry.id)?.parentId
          ?? entry.parentId;
        assets.humanoidOwners.set(entry.id, {
          rig: assets.rigs.get(candidateParent)!,
          parentId: candidateParent,
          pendingRigType: assets.formerHumanoidOwners.get(entry.id)
            ?? entry.props.RigType,
        } as never);
      }
      if (assets && entry.className === 'Humanoid' && !entry.destroyed
        && entry.props.RigType
        && (!entry.changed || entry.changed.includes('RigType')
          || entry.changed.includes('Parent'))) {
        // Hanya Humanoid pemilik rig (authored/Character lokal)
        // yang masih ber-parent modelnya: Humanoid kedua atau
        // yang sudah pindah tidak mengganti rig lama.
        if (!assets.humanoidOwners.has(entry.id)
          && assets.formerHumanoidOwners.has(entry.id)
          && entry.changed?.includes('RigType')) {
          assets.formerHumanoidOwners.set(entry.id, entry.props.RigType);
        }
        const owner = assets.humanoidOwners.get(entry.id) as
          { rig: CharacterRig; parentId: string;
            pendingRigType?: string } | undefined;
        if (owner && entry.parentId !== owner.parentId) {
          if (entry.changed?.includes('Parent')) {
            assets.humanoidOwners.delete(entry.id);
            assets.formerHumanoidOwners.set(entry.id,
              entry.changed?.includes('RigType')
                ? entry.props.RigType : owner.pendingRigType);
          } else if (entry.changed?.includes('RigType')) {
            owner.pendingRigType = entry.props.RigType;
          }
        }
        const parentOnly = entry.changed
          && entry.changed.includes('Parent')
          && !entry.changed.includes('RigType');
        const effectiveParent = entry.changed?.includes('Parent')
          || !entry.changed ? entry.parentId : owner?.parentId;
        const rig = owner && effectiveParent === owner.parentId
          && (!parentOnly || owner.pendingRigType !== undefined)
          ? owner.rig : undefined;
        const rigTypeToApply = parentOnly && owner?.pendingRigType
          ? owner.pendingRigType : entry.props.RigType;
        if (rig && owner) {
          (owner as { appliedRigType?: string }).appliedRigType =
            rigTypeToApply;
          delete owner.pendingRigType;
        }
        if (rig && !rig.disposed && !rig.group.userData.runtimeNpc
          && (entry.props.RigType === 'R6' || entry.props.RigType === 'R15')) {
          rig.setRigType(rigTypeToApply as 'R6' | 'R15');
          const anchor = rig.group.userData.rigAnchor as
            { offsetY: number; rigHeight: number;
              authoredHeight?: number; authoredAnchorHeight?: number;
              center?: THREE.Vector3 } | undefined;
          if (anchor) {
            // Skala + origin (telapak) dipertahankan lintas rig:
            // tinggi jangkar lama bukan tinggi jangkar baru.
            const scale = anchor.authoredHeight
              && anchor.authoredAnchorHeight
              ? THREE.MathUtils.clamp(
                anchor.authoredHeight / anchor.authoredAnchorHeight,
                0.25, 4)
              : rig.group.scale.y;
            rig.group.scale.setScalar(scale);
            anchor.offsetY = rig.anchorOffsetY;
            anchor.rigHeight = rig.anchorHeight;
            rig.group.userData.decalRigLimb = rig.limbMesh(rig.anchorLimbName);
            // anchor.center tetap pusat jangkar authored.
          }
          // Binding dummy anggota menunjuk mesh badan baru, bukan
          // mesh lama yang sudah di-dispose rebuild.
          for (const obj of objectsById.values()) {
            if (obj.userData.avatarRig !== rig) continue;
            const name = obj.userData.rigLimbName as LimbName | undefined;
            if (!name) continue;
            const mesh = rig.limbMesh(name);
            if (mesh) {
              obj.userData.rigLimbMesh = mesh;
              const transparency = obj.userData.transparency as
                number | undefined;
              if (transparency !== undefined) {
                const mats = Array.isArray(mesh.material)
                  ? mesh.material : [mesh.material];
                const ltm = obj.userData.localTransparencyModifier as
                  number | undefined;
                for (const mat of mats) {
                  mat.opacity = (1 - transparency) * (1 - (ltm ?? 0));
                  mat.transparent = mat.opacity < 1;
                  mat.depthWrite = mat.opacity >= 1;
                }
                if (name === rig.anchorLimbName) {
                  rig.setTorsoOpacity(
                    (1 - transparency) * (1 - (ltm ?? 0)));
                }
                if (name === 'Head') {
                  rig.setHeadOpacity(
                    (1 - transparency) * (1 - (ltm ?? 0)));
                }
              }
            } else delete obj.userData.rigLimbMesh;
          }
          applied++;
        }
        continue;
      }
      // Objek BodyColors hidup (ADR-0045): warna grup ke semua
      // segmen rig pemilik; pindah parent me-revert rig lama ke
      // warna dasar authored-nya; Destroy revert juga.
      if (assets && entry.className === 'BodyColors') {
        const state = assets.bodyColors.get(entry.id);
        if (entry.destroyed) {
          if (state) {
            const oldRig = state.rig;
            assets.bodyColors.delete(entry.id);
            refreshBodyColors(assets, oldRig, new Set(Object.keys(state.colors) as BodyColorKey[]));
            applied++;
          }
          continue;
        }
        const parentChanged = !entry.changed
          || entry.changed.includes('Parent');
        const rig = !parentChanged && state
          ? state.rig
          : entry.parentId ? assets.rigs.get(entry.parentId) : undefined;
        const nextRig = rig && !rig.disposed ? rig : null;
        const seeded = !state;
        const oldRig = state?.rig;
        const colors = state?.colors ?? {};
        const recordKey = (prop: string) => {
          const match = /^(Head|Torso|LeftArm|RightArm|LeftLeg|RightLeg)(Color3|Color)$/
            .exec(prop);
          if (!match) return;
          const group = (match[1]![0]!.toLowerCase()
            + match[1]!.slice(1)) as BodyColorKey;
          if (match[2] === 'Color3') {
            const c = entry.props.BodyColors?.[group];
            if (c) {
              colors[group] = new THREE.Color().setRGB(
                c[0], c[1], c[2], THREE.SRGBColorSpace);
            }
          } else {
            const brick = entry.props.BodyColorsBrick?.[group];
            if (brick !== undefined && BRICK_COLORS[brick] !== undefined) {
              colors[group] = new THREE.Color(BRICK_COLORS[brick]);
            }
          }
        };
        // Hanya grup yang benar-benar diubah: snapshot Luau memuat
        // default keenam grup, reparent tidak boleh menimpa grup
        // yang tidak pernah disetel objek ini. Urutan `changed`
        // adalah urutan penulis terakhir alias *Color/*Color3
        // (Luau memindah kunci yang ditulis ulang ke ekor dan
        // mengkanonisasi pasangannya, Dot PR75 P2): iterasi apa
        // adanya, termasuk duplikat kunci, supaya A/B/A dan
        // B/A/B satu flush berakhir di penulis terakhirnya.
        if (!entry.changed) {
          for (const prop of ['HeadColor3', 'TorsoColor3', 'LeftArmColor3',
            'RightArmColor3', 'LeftLegColor3', 'RightLegColor3']) {
            recordKey(prop);
          }
        } else {
          for (const prop of entry.changed) recordKey(prop);
        }
        assets.bodyColors.set(entry.id, {
          rig: nextRig,
          parentId: parentChanged || !state
            ? entry.parentId : state.parentId,
          seq: seeded || parentChanged
            ? ++assets.nextGarmentSeq : state.seq,
          colors,
        });
        const affected = new Set<BodyColorKey>();
        if (!entry.changed || parentChanged || seeded) {
          for (const group of Object.keys(colors)) {
            affected.add(group as BodyColorKey);
          }
        } else {
          for (const prop of entry.changed) {
            const match = /^(Head|Torso|LeftArm|RightArm|LeftLeg|RightLeg)(Color3|Color)$/
              .exec(prop);
            if (match) {
              affected.add((match[1]![0]!.toLowerCase()
                + match[1]!.slice(1)) as BodyColorKey);
            }
          }
        }
        if (oldRig && oldRig !== nextRig) refreshBodyColors(assets, oldRig, affected);
        refreshBodyColors(assets, nextRig, affected);
        applied++;
        continue;
      }
      // Wajah player (ADR-0045): Decal Front ber-parent Head player
      // adalah tekstur wajah langsung, bukan decal plane. Entry
      // yang sudah dikenal tetap di jalur ini walau parent-nya
      // pindah keluar (detach/destroy membersihkan slot).
      if (assets && entry.className === 'Decal'
        && (assets.faceEntries.has(entry.id)
          || ((entry.changed?.includes('Parent')
            || (entry.changed?.includes('Face')
              && entry.props.Face === 'Front')
            || !assets.transferredFaceIds.has(entry.id))
            && entry.parentId !== null
            && assets.playerFaceParents.has(entry.parentId)
            && (entry.props.Face ?? 'Front') === 'Front'))) {
        let state = assets.faceEntries.get(entry.id);
        if (entry.destroyed) {
          if (state) {
            cancelFaceLoad(assets, state);
            const texture = state.texture;
            state.applied = false;
            state.texture = null; state.textureAssetId = null;
            assets.faceEntries.delete(entry.id);
            assets.transferredFaceIds.add(entry.id);
            objectsById.delete(entry.id);
            refreshFaceSlot(assets);
            if (texture) disposeAvatarTexture(texture);
            if (decals) decals.dirty({
              ...entry, parentId: state.parentId,
              props: { ...entry.props, Texture: state.assetId,
                Face: state.face,
                Transparency: state.transparency,
                Color3: (() => {
                  const c = state.tint.clone()
                    .convertLinearToSRGB();
                  return [c.r, c.g, c.b];
                })() },
            });
            applied++;
          }
          continue;
        }
        const parentChanged = !entry.changed
          || entry.changed.includes('Parent');
        const templateChanged = !entry.changed
          || entry.changed.includes('Texture');
        const faceChanged = !entry.changed || entry.changed.includes('Face');
        if (!state) {
          state = {
            id: entry.id, rig: assets.playerRig, parentId: entry.parentId,
            face: entry.props.Face ?? 'Front',
            assetId: entry.props.Texture ?? '',
            seq: ++assets.nextGarmentSeq, generation: 0,
            texture: null, textureAssetId: null, applied: false,
            transparency: entry.props.Transparency ?? 0,
            tint: entry.props.Color3
              ? new THREE.Color().setRGB(...entry.props.Color3, THREE.SRGBColorSpace)
              : new THREE.Color(0xffffff),
            job: null, loadingAssetId: null,
          };
          assets.faceEntries.set(entry.id, state);
          const dummy = new THREE.Object3D();
          dummy.userData.faceEntry = state;
          objectsById.set(entry.id, dummy);
          // Representasi DecalPlanes lama (pernah pindah ke part
          // Workspace) dicopot: satu representasi saja.
          if (decals) decals.dirty({ ...entry, destroyed: true });
          void trackFaceLoad(assets, state);
          applied++;
          continue;
        }
        const transparencyChanged = !entry.changed
          || entry.changed.includes('Transparency');
        if ((!entry.changed || entry.changed.includes('Color3'))
          && entry.props.Color3) {
          state.tint.setRGB(...entry.props.Color3, THREE.SRGBColorSpace);
          if (faceWinner(assets) === state) {
            assets.playerRig.setFaceTint(state.tint);
          }
        }
        if (transparencyChanged && entry.props.Transparency !== undefined) {
          state.transparency = entry.props.Transparency;
          // Terapkan sekarang ke plane aktif, jangan tunggu load
          // tekstur pengganti dalam batch yang sama.
          if (faceWinner(assets) === state) {
            assets.playerRig.setFaceOpacity(1 - state.transparency);
          }
        }
        if (!parentChanged && !templateChanged && !faceChanged) {
          if (transparencyChanged
            || !entry.changed || entry.changed.includes('Color3')) {
            refreshFaceSlot(assets);
            applied++;
          }
          continue;
        }
        const transferred = (parentChanged
          && entry.parentId !== state.parentId)
          || (faceChanged && (entry.props.Face ?? state.face) !== state.face);
        const desiredAssetId = templateChanged
          ? entry.props.Texture ?? '' : state.assetId;
        const assetChanged = desiredAssetId !== state.assetId;
        state.assetId = desiredAssetId;
        if (faceChanged && entry.props.Face) state.face = entry.props.Face;
        const settled = state.texture !== null
          && state.textureAssetId === state.assetId;
        if (transferred) {
          cancelFaceLoad(assets, state);
          state.applied = false;
          if (parentChanged) state.parentId = entry.parentId;
          state.seq = ++assets.nextGarmentSeq;
          if (state.parentId !== null && state.face === 'Front'
            && assets.playerFaceParents.has(state.parentId)) {
            refreshFaceSlot(assets);
            if (!settled) void trackFaceLoad(assets, state);
          } else {
            // Pindah keluar Head player: keluar dari lifecycle
            // wajah, masuk jalur DecalPlanes biasa (part Workspace
            // menampilkan decal-nya); tekstur entri dilepas.
            const texture = state.texture;
            state.texture = null; state.textureAssetId = null;
            assets.faceEntries.delete(entry.id);
            assets.transferredFaceIds.add(entry.id);
            objectsById.delete(entry.id);
            refreshFaceSlot(assets);
            if (texture) disposeAvatarTexture(texture);
            if (decals) decals.dirty({
              ...entry, parentId: state.parentId,
              props: { ...entry.props, Texture: state.assetId,
                Face: state.face,
                Transparency: state.transparency,
                Color3: (() => {
                  const c = state.tint.clone()
                    .convertLinearToSRGB();
                  return [c.r, c.g, c.b];
                })() },
            });
          }
        } else if (settled) {
          cancelFaceLoad(assets, state);
          refreshFaceSlot(assets);
        } else if (!(state.job && state.loadingAssetId === state.assetId)) {
          void trackFaceLoad(assets, state);
        }
        applied++;
        continue;
      }
      if (entry.className === 'Decal' || entry.className === 'Texture') {
        if (decals) { decals.dirty(entry); applied++; }
        continue;
      }
      // Merge per-property (Dot PR#9 loop 2 B1): props entry
      // membawa nilai penuh konteks asal, tapi hanya key di
      // `changed` yang boleh menimpa keadaan host — snapshot basi
      // konteks lain tidak boleh mengembalikan nilai yang sudah
      // berubah. Entry yang belum dikenal host di-seed dari
      // snapshot penuh (Instance.new + Parent satu frame).
      const info = garmentInfo(entry.className);
      // Pakaian ber-parent Character lokal player (characterPart)
      // sah sejak ADR-0045: rig player terdaftar sebagai alias
      // character:local / StarterCharacter.
      if (assets && info) {
        let state = assets.garments.get(entry.id);
        if (entry.destroyed) {
          if (state) {
            cancelGarmentLoad(assets, state);
            const oldRig = state.rig;
            const texture = state.texture;
            state.applied = false; state.texture = null; state.textureAssetId = null;
            assets.garments.delete(entry.id);
            objectsById.delete(entry.id);
            // Destroy entri inaktif tidak menyentuh pemenang;
            // destroy pemenang memunculkan pemenang berikutnya
            // dari tekstur simpanannya, tanpa reload. Tekstur entri
            // yang dihancurkan dilepas tepat sekali sesudah refresh.
            if (oldRig) refreshGarmentSlot(assets, oldRig, info.kind);
            if (texture) disposeAvatarTexture(texture);
            applied++;
          }
          continue;
        }
        const parentChanged = !entry.changed || entry.changed.includes('Parent');
        const templateChanged = !entry.changed || entry.changed.includes(info.property);
        if (!state) {
          // Entri pertama di-seed snapshot penuh, termasuk bila
          // parent-nya belum rig: kepemilikan tetap tercatat
          // supaya reparent berikutnya ke rig bekerja.
          const rig = entry.parentId ? assets.rigs.get(entry.parentId) : undefined;
          if (rig?.disposed) continue;
          state = { id: entry.id, rig: rig ?? null,
            modelId: rig ? entry.parentId : null, info,
            assetId: entry.props[info.property] ?? '', parentId: entry.parentId,
            seq: ++assets.nextGarmentSeq, generation: 0, texture: null, textureAssetId: null, applied: false, job: null, loadingAssetId: null };
          assets.garments.set(entry.id, state);
          const dummy = new THREE.Object3D(); dummy.userData.clothingEntry = state; objectsById.set(entry.id, dummy);
          if (state.rig) void trackGarmentLoad(assets, state);
          applied++;
          continue;
        }
        if (!parentChanged && !templateChanged) continue;
        const transferred = parentChanged && entry.parentId !== state.parentId;
        if (!transferred && !templateChanged) continue;
        // Loop3: bandingkan template yang diinginkan dengan yang
        // sudah settle, bukan sekadar tag `changed`. Tag template
        // yang assetId-nya sama dengan tekstur settle tidak reload
        // (dan membatalkan load pengganti yang sedang berjalan
        // menuju assetId lain); sebaliknya pindah Parent saja
        // sesudah load pengganti dibatalkan tetap memuat template
        // yang diinginkan bila berbeda dari yang settle, dengan
        // tekstur lama tampil sementara dan dilepas tepat sekali
        // saat penggantinya settle.
        const desiredAssetId = templateChanged
          ? entry.props[info.property] ?? '' : state.assetId;
        const assetChanged = desiredAssetId !== state.assetId;
        state.assetId = desiredAssetId;
        const settled = state.texture !== null
          && state.textureAssetId === state.assetId;
        if (transferred) {
          // Transfer kepemilikan A->B (Dot PR65): load tertunda
          // untuk A dibatalkan (hasil terlambatnya di-dispose,
          // tidak pernah tampil di A maupun B), slot A diganti
          // pemenang berikutnya dari simpanannya, dan entri menjadi
          // pemenang terbaru di B. Tekstur yang sudah settle ikut
          // pindah persis tanpa reload (loop2), termasuk detach ke
          // non-rig: disimpan sampai dipasang lagi. Bila template
          // yang diinginkan belum settle (load-nya baru saja
          // dibatalkan transfer ini), load dimulai lagi di B.
          cancelGarmentLoad(assets, state);
          const oldRig = state.rig;
          state.applied = false;
          if (parentChanged) state.parentId = entry.parentId;
          const rig = entry.parentId ? assets.rigs.get(entry.parentId) : undefined;
          state.rig = rig && !rig.disposed ? rig : null;
          state.modelId = state.rig ? entry.parentId : null;
          state.seq = ++assets.nextGarmentSeq;
          if (oldRig && oldRig !== state.rig) {
            refreshGarmentSlot(assets, oldRig, info.kind);
          }
          if (state.rig) {
            refreshGarmentSlot(assets, state.rig, info.kind);
            if (!settled) void trackGarmentLoad(assets, state);
          } else if (assetChanged && state.texture) {
            // Detach + template baru: tekstur lama tidak berlaku
            // lagi; load baru menunggu reattach.
            disposeAvatarTexture(state.texture);
            state.texture = null; state.textureAssetId = null;
          }
        } else if (state.rig) {
          // Template di parent yang sama: tekstur lama (tampil
          // maupun simpanan) bertahan sampai penggantinya settle,
          // lalu dilepas loadGarment tepat sekali. Sudah settle
          // untuk assetId ini: batalkan pengganti yang berjalan,
          // tampilkan lagi yang settle, tanpa reload. Load menuju
          // assetId yang sama yang sudah berjalan tidak di-restart.
          if (settled) {
            cancelGarmentLoad(assets, state);
            refreshGarmentSlot(assets, state.rig, info.kind);
          } else if (!(state.job && state.loadingAssetId === state.assetId)) {
            void trackGarmentLoad(assets, state);
          }
        } else {
          // Detach: tidak ada load. Template yang benar-benar baru
          // melepas tekstur lama sekarang; tag yang sama dengan
          // yang diinginkan/settle menyimpannya untuk reattach.
          cancelGarmentLoad(assets, state);
          if (assetChanged && state.texture) {
            disposeAvatarTexture(state.texture);
            state.texture = null; state.textureAssetId = null;
          }
        }
        applied++;
        continue;
      }
      // Orphan Handle yang pindah parent/destroy sebelum
      // Accessory-nya muncul: snapshot basi dibuang, apa pun
      // klasifikasi parent terbarunya.
      if (assets && assets.orphanHandles.has(entry.id)
        && (entry.destroyed || entry.name !== 'Handle'
          || entry.parentId !== assets.orphanHandles.get(entry.id)!.parentId)) {
        assets.orphanHandles.delete(entry.id);
      }
      // Handle Character yang datang sebelum Accessory-nya dikenal
      // (urutan dirty terbalik): simpan snapshot-nya; dipasang saat
      // dirty Accessory menyusul. Handle Tool tidak pernah menjadi
      // Accessory, jadi snapshot-nya tidak pernah diadopsi.
      if (assets && entry.name === 'Handle' && MESH_CLASSES.has(entry.className)
        && entry.characterPart && entry.parentId !== null
        && !assets.accessories.has(entry.parentId)
        && !assets.pendingAccessories.has(entry.parentId)
        && !assets.handleOwners.has(entry.id)) {
        if (entry.destroyed) assets.orphanHandles.delete(entry.id);
        else assets.orphanHandles.set(entry.id, entry);
        applied++;
        continue;
      }
      // Accessory (authored/runtime/pending): Parent pindah me-rebind
      // holder ke rig tujuan atau detach ke Workspace/non-rig;
      // pending yang detach terinvalidasi dari rig lama (Handle
      // berikutnya tidak menempel di rig lama) tapi Handle-nya
      // dicatat supaya reattach memasangnya (Dot PR65 loop2).
      if (assets && entry.className === 'Accessory') {
        // NPC runtime belum memasang Handle prosedural: Handle baru
        // tetap proxy BasePart di posisi Luau, juga saat rig bubar.
        // Aksesori milik player/NPC authored tetap lewat jalur lama.
        if (npcs?.isModel(npcs.parentOf(entry.id))
          && !assets.accessories.has(entry.id) && !assets.pendingAccessories.has(entry.id)) continue;
        const parentChanged = !entry.changed || entry.changed.includes('Parent');
        const state = assets.accessories.get(entry.id);
        if (state) {
          if (entry.destroyed) destroyAccessory(assets, state, objectsById);
          else if (parentChanged) rebindAccessory(assets, state, entry.parentId);
          applied++; continue;
        }
        const existing = assets.pendingAccessories.get(entry.id);
        if (entry.destroyed) {
          if (existing) {
            // Kepemilikan Handle pending ikut dibersihkan (loop4):
            // Handle yang selamat tidak menempel lagi ke Accessory
            // yang sudah hancur.
            if (existing.handle
              && assets.handleOwners.get(existing.handle.id) === entry.id) {
              assets.handleOwners.delete(existing.handle.id);
            }
            assets.pendingAccessories.delete(entry.id);
            objectsById.delete(entry.id);
            applied++;
          }
          continue;
        }
        const seeded = !existing;
        const pending: PendingAccessory = existing ?? { rig: null,
          type: entry.props.AccessoryType, parentId: entry.parentId, handle: null };
        if (seeded) {
          assets.pendingAccessories.set(entry.id, pending);
          const dummy = new THREE.Object3D();
          dummy.userData.pendingAccessory = pending;
          objectsById.set(entry.id, dummy);
        }
        if (!entry.changed || entry.changed.includes('AccessoryType')) {
          pending.type = entry.props.AccessoryType ?? pending.type;
        }
        if (parentChanged || seeded) {
          pending.parentId = entry.parentId;
          const rig = entry.parentId ? assets.rigs.get(entry.parentId) : undefined;
          pending.rig = rig && !rig.disposed && !rig.group.userData.runtimeNpc ? rig : null;
        }
        for (const [handleId, orphan] of assets.orphanHandles) {
          if (orphan.parentId !== entry.id) continue;
          assets.orphanHandles.delete(handleId);
          assets.handleParents.set(handleId, entry.id);
          seedPendingHandle(assets, entry.id, pending, orphan, objectsById);
        }
        attachPendingAccessory(assets, entry.id, pending, objectsById);
        applied++; continue;
      }
      // Handle sendiri (Dot PR65 loop4): kepemilikan tunggal
      // dilacak di handleOwners. Parent Handle yang benar-benar
      // berubah keluar Accessory pemiliknya membersihkan pemilik
      // lama dulu — holder attached di-dispose tepat sekali dan
      // Accessory lama jadi pending tanpa Handle, snapshot
      // pending lama dihapus, job mesh tertunda dibatalkan —
      // baru tujuan dicatat: pending tujuan memasang holder
      // tunggalnya, attached tujuan menggantikan Handle lamanya
      // (pengganti menang, yang tergantikan kehilangan pemilik),
      // dan tujuan non-Accessory di Workspace merender Handle
      // sebagai part biasa lewat jalur generik di bawah (di luar
      // Workspace: tidak dirender). Entry props saja (Parent
      // tidak berubah) selalu mengenai pemilik terkini; parentId
      // snapshot basi tidak memindahkan kepemilikan, dan Handle
      // kedua props-saja di Accessory yang sudah ber-Handle bukan
      // pemilik. Destroy Handle membersihkan kepemilikan saja;
      // Accessory-nya hidup sebagai pending untuk pengganti.
      // Parent otoritatif Handle dikenal (loop5) dipertahankan
      // termasuk saat detach tanpa pemilik: entry props saja
      // hanya boleh men-seed parent untuk Handle yang belum
      // pernah terlihat; Handle dikenal yang detach ke Workspace
      // meng-update proxy generiknya (material dari key yang
      // benar-benar berubah), yang detach keluar Workspace /
      // tergantikan / pemiliknya hancur tidak menghidupkan
      // Accessory yang disebut snapshot basi.
      if (assets
        && (entry.name === 'Handle' || assets.handleOwners.has(entry.id)
          || assets.handleParents.has(entry.id))
        && MESH_CLASSES.has(entry.className)
        // Handle Tool di Character lokal bukan aksesori: hanya
        // Handle yang pemilik/tujuan Accessory-nya dikenal yang
        // masuk jalur ini bila characterPart.
        && (!entry.characterPart || assets.handleOwners.has(entry.id)
          || (entry.parentId !== null
            && (assets.accessories.has(entry.parentId)
              || assets.pendingAccessories.has(entry.parentId))))) {
        const parentChanged = !entry.changed || entry.changed.includes('Parent');
        const seenHandle = assets.handleParents.has(entry.id);
        if (!entry.destroyed && (parentChanged || !seenHandle)) {
          // Parent benar-benar berubah = otoritatif; seed pertama
          // Handle belum terlihat memakai parent snapshot-nya.
          // Entry props saja Handle dikenal tidak menulis apa pun.
          assets.handleParents.set(entry.id, entry.parentId);
        } else if (!seenHandle) {
          // Destroy pertama: catat sebagai dikenal supaya entry
          // props saja susulan tidak menghidupkannya lagi.
          assets.handleParents.set(entry.id, entry.parentId);
        }
        let ownerId = assets.handleOwners.get(entry.id);
        if (ownerId
          && assets.accessories.get(ownerId)?.handleId !== entry.id
          && assets.pendingAccessories.get(ownerId)?.handle?.id !== entry.id) {
          assets.handleOwners.delete(entry.id);
          ownerId = undefined;
        }
        if (entry.destroyed) {
          if (ownerId) {
            clearHandleOwnership(assets, entry.id, ownerId, objectsById);
            applied++; continue;
          }
          // Handle tanpa pemilik: destroy proxy generik di bawah.
        } else if (ownerId && (!parentChanged || entry.parentId === ownerId)) {
          const accessory = assets.accessories.get(ownerId);
          if (accessory) {
            const changed = (key: string) => !entry.changed || entry.changed.includes(key);
            const { Size, Color, Transparency } = entry.props;
            if (Size && changed('Size')) {
              accessory.holder.scale.set(
                Size[0] / Math.max(0.01, accessory.size.x), Size[1] / Math.max(0.01, accessory.size.y), Size[2] / Math.max(0.01, accessory.size.z));
            }
            accessory.holder.traverse((obj) => {
              if (!(obj instanceof THREE.Mesh) || obj.userData.meshRegistryOwned) return;
              for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
                if (Color && changed('Color') && mat instanceof THREE.MeshStandardMaterial) mat.color.setRGB(...Color, THREE.SRGBColorSpace);
                if (Transparency !== undefined && changed('Transparency')) {
                  mat.opacity = 1 - THREE.MathUtils.clamp(Transparency, 0, 1);
                  mat.transparent = mat.opacity < 1; mat.depthWrite = !mat.transparent; mat.needsUpdate = true;
                }
              }
            });
          } else {
            const pending = assets.pendingAccessories.get(ownerId)!;
            seedPendingHandle(assets, ownerId, pending, entry, objectsById);
            attachPendingAccessory(assets, ownerId, pending, objectsById);
          }
          applied++; continue;
        } else if (!parentChanged && seenHandle && !ownerId) {
          // Handle dikenal tanpa pemilik (detach / tergantikan /
          // Accessory pemilik hancur): snapshot parent entry
          // props saja basi dan tidak pernah men-seed Accessory
          // yang disebutnya (loop5). Proxy generik yang tampil
          // (detach Workspace) tetap menerima update key yang
          // benar-benar berubah lewat jalur generik di bawah;
          // tanpa proxy tidak ada yang dirender / dihidupkan.
          const obj = objectsById.get(entry.id);
          if (!obj || obj.userData.clothingEntry || obj.userData.pendingAccessory) {
            applied++; continue;
          }
        } else {
          const destId = entry.parentId;
          const destState = destId ? assets.accessories.get(destId) : undefined;
          const destPending = destId ? assets.pendingAccessories.get(destId) : undefined;
          if (destId && (destState || destPending)) {
            const destHandleId = destState?.handleId ?? destPending?.handle?.id;
            if (!parentChanged && destHandleId && destHandleId !== entry.id) {
              applied++; continue;
            }
            if (ownerId && ownerId !== destId) {
              clearHandleOwnership(assets, entry.id, ownerId, objectsById);
            }
            let pending = destPending;
            if (destState) {
              // Penggantian di tujuan attached: Handle lama
              // tujuan kehilangan pemilik, holder-nya di-dispose
              // tepat sekali, spec attach dipertahankan.
              pending = clearAttachedHandle(assets, destState, objectsById);
            } else if (pending?.handle && pending.handle.id !== entry.id) {
              if (assets.handleOwners.get(pending.handle.id) === destId) {
                assets.handleOwners.delete(pending.handle.id);
              }
              pending.handle = null;
            }
            seedPendingHandle(assets, destId, pending!, entry, objectsById);
            attachPendingAccessory(assets, destId, pending!, objectsById);
            applied++; continue;
          }
          if (ownerId) {
            clearHandleOwnership(assets, entry.id, ownerId, objectsById);
            if (!entry.inWorkspace) { applied++; continue; }
            // Pindah ke Workspace/non-Accessory: jatuh ke jalur
            // generik sebagai part biasa, satu-satunya tampilan.
          }
        }
      }
      // Attachment/lampu/efek hanya punya state registry, tidak
      // punya mesh generik (efek diterapkan registry di akhir batch).
      if (entry.className === 'Attachment' || localLightKind(entry.className)
        || EFFECT_CLASSES.has(entry.className) || DATA_MESH_CLASSES.has(entry.className)) {
        applied++;
        continue;
      }
      // Entry GUI dirender DOM; part karakter lokal milik rig avatar.
      if (entry.gui || entry.className === 'Humanoid' || entry.characterPart) continue;
      const changed = entry.changed ? new Set(entry.changed) : null;
      let obj = objectsById.get(entry.id);
      if (entry.destroyed) {
        if (obj) {
          const rigLimbMesh = !obj.userData.runtimeNpcProxy
            ? obj.userData.rigLimbMesh as THREE.Mesh | undefined : undefined;
          const ref = obj.userData.instancedRef as InstancedRef | undefined;
          if (rigLimbMesh) {
            // Anggota rig (mis. Head:Destroy): lepas mesh anggota itu
            // saja dari rig; anggota lain + transformasi rig utuh.
            const rig = obj.userData.avatarRig as CharacterRig | undefined;
            if (rig) rig.removeLimb(rigLimbMesh.name as LimbName);
            else { rigLimbMesh.removeFromParent(); disposeScene(rigLimbMesh); }
            delete obj.userData.rigLimbMesh;
          } else if (ref) {
            // Slot disembunyikan + referensi diputus (handle lama di
            // distanceCullHandles tidak boleh menghidupkannya lagi);
            // geometry/material grup tetap dipakai instance lain,
            // jangan di-dispose.
            severInstancedRef(obj);
          } else {
            obj.removeFromParent();
            disposeScene(obj);
          }
          objectsById.delete(entry.id);
          applied++;
        }
        continue;
      }
      const isNew = !obj;
      const applies = (key: string) =>
        changed === null || changed.has(key) || isNew;
      if (!obj && !MESH_CLASSES.has(entry.className)) {
        if (lightUpdates.has(entry.id) && registry.lights.size > 0) applied++;
        continue;
      }
      if (!obj) {
        const size = entry.props.Size ?? [2, 2, 2];
        const runtimeShape = entry.className === 'WedgePart' ? 'Wedge'
          : entry.className === 'CornerWedgePart' ? 'CornerWedge'
          : entry.className === 'TrussPart' ? 'Truss' : 'Block';
        const mesh = entry.className === 'MeshPart' ? new THREE.Group() : new THREE.Mesh(
          geometryForShape(runtimeShape, new THREE.Vector3(size[0], size[1], size[2])).geometry,
          new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0 }),
        );
        if (entry.className === 'MeshPart') mesh.userData.meshRegistryPart = true;
        mesh.userData.shadowCasterClass = shadowCasterClass(
          true, 1, Math.hypot(size[0], size[1], size[2]));
        mesh.castShadow = shadowCasterAllowed(
          mesh.userData.shadowCasterClass,
          (scene.userData.qualityTier as QualityTier | undefined) ?? 'standard');
        mesh.receiveShadow = true;
        mesh.name = entry.name;
        mesh.userData.instanceId = entry.id;
        mesh.userData.baseSize = new THREE.Vector3(size[0], size[1], size[2]);
        scene.add(mesh);
        objectsById.set(entry.id, mesh);
        obj = mesh;
      }
      if (entry.inWorkspace !== undefined && applies('Parent')) {
        obj.userData.decalOutsideWorkspace = !entry.inWorkspace;
        // Lifecycle visual ancestry (Dot PR76 loop2 P2): part
        // yang di-Parent keluar Workspace (server atau lokal
        // client) hilang dari renderer — mesh individu
        // visible=false, slot instanced/merged disembunyikan —
        // dan Parent kembali masuk menampilkannya lagi di
        // transform terakhirnya. Anggota rig dikecualikan:
        // visibilitasnya milik rig, bukan proxy generik ini.
        obj.userData.outsideWorkspace = !entry.inWorkspace;
        if (!obj.userData.avatarRig && !obj.userData.rigLimbName) {
          obj.visible = entry.inWorkspace && !obj.userData.runtimeNpcProxy && !obj.userData.meshRegistryHidden;
        }
        const parentRef = obj.userData.instancedRef as
          InstancedRef | undefined;
        if (parentRef) {
          if (entry.inWorkspace) writeInstanceMatrix(parentRef, obj);
          else hideInstance(parentRef);
        }
      }
      const { CFrame, Size, Color, Transparency, LocalTransparencyModifier } = entry.props;
      // Opacity efektif Roblox: (1-Transparency) *
      // (1-LocalTransparencyModifier). Keduanya dilacak per-object
      // dan hanya diperbarui bila key-nya benar-benar berubah di
      // entry ini, supaya LTM client tidak menimpa Transparency
      // server dengan salinan basi (merge per-property Dot PR#9).
      const opacityChanged =
        (Transparency !== undefined && applies('Transparency')) ||
        (LocalTransparencyModifier !== undefined &&
          applies('LocalTransparencyModifier'));
      if (Transparency !== undefined && applies('Transparency')) {
        obj.userData.transparency = Transparency;
      }
      if (
        LocalTransparencyModifier !== undefined &&
        applies('LocalTransparencyModifier')
      ) {
        obj.userData.localTransparencyModifier = LocalTransparencyModifier;
      }
      // Warna/opacity dirty terakhir dicatat: sinkronisasi
      // penampilan rig NPC runtime membacanya dari proxy anggota
      // (kotak generik tersembunyi saat rig mewakili anggota).
      if (Color !== undefined && applies('Color')) {
        obj.userData.dirtyColor = [...Color];
      }
      if (opacityChanged) obj.userData.dirtyOpacity = true;
      // Formula sama dengan materialForInstance (Dot PR49): Glass
      // Transparency=0 tetap opacityFactor 0,35 saat dirty LTM
      // datang, bukan melonjak opaque; Transparency authored >0
      // tetap final tanpa faktor material.
      const opacityFactor = obj instanceof THREE.Mesh
        ? materialColorPolicy(obj.material as THREE.MeshStandardMaterial)?.opacityFactor ?? 1
        : 1;
      const effectiveOpacity = materialOpacity(
        (obj.userData.transparency as number | undefined) ?? Transparency ?? 0,
        opacityFactor,
        (obj.userData.localTransparencyModifier as number | undefined) ??
          LocalTransparencyModifier ??
          0,
      );
      // V12: opacity + emissive per-instance, jadi promosi hanya
      // bila menyeberang kelas transparan/opaque grup (material
      // opaque tidak blending; grup transparan depthWrite mati).
      const instancedRef = obj.userData.instancedRef as InstancedRef | undefined;
      if (instancedRef && obj instanceof THREE.Mesh && opacityChanged) {
        const crossesClass = (effectiveOpacity < 1) !== !!instancedRef.transparent;
        if (crossesClass) {
          const handleMat = obj.material as THREE.MeshStandardMaterial;
          handleMat.opacity = effectiveOpacity;
          handleMat.transparent = effectiveOpacity < 1;
          handleMat.depthWrite = effectiveOpacity >= 1;
          obj = promoteInstanced(scene, objectsById, entry.id, obj);
        }
      }
      // Opacity menyeberang ambang kaca (0,85) mengubah kelas
      // caster: kaca tidak boleh mulai/berhenti membayangi solid.
      if (opacityChanged && obj instanceof THREE.Mesh
        && !obj.userData.instancedRef) {
        const authored = obj.userData.shadowAuthored as boolean | undefined
          ?? obj.userData.shadowCasterClass !== 'nocast';
        const diagonal = obj.userData.shadowDiagonal as number | undefined
          ?? (obj.userData.baseSize as THREE.Vector3 | undefined)?.length()
          ?? 2;
        obj.userData.shadowCasterClass = shadowCasterClass(
          authored, effectiveOpacity, diagonal);
        obj.castShadow = shadowCasterAllowed(
          obj.userData.shadowCasterClass as ShadowCasterClass,
          (scene.userData.qualityTier as QualityTier | undefined) ?? 'standard');
      }
      const ref = obj.userData.instancedRef as InstancedRef | undefined;
      // Jangkar rig NPC (ADR-0045): CFrame anggota jangkar bukan
      // origin grup (UpperTorso R15 +0,525) dan Size-nya skala
      // uniform rig, bukan distorsi per sumbu grup.
      const rigAnchor = obj.userData.characterRig
        ? obj.userData.rigAnchor as
          { offsetY: number; rigHeight: number; authoredHeight: number;
            authoredSize?: THREE.Vector3; center?: THREE.Vector3 }
          | undefined
        : undefined;
      const poseChanged = CFrame && applies('CFrame');
      if (poseChanged) {
        cframeToMatrix4(CFrame).decompose(obj.position, obj.quaternion, new THREE.Vector3());
        if (rigAnchor) rigAnchor.center = obj.position.clone();
        const authoredOffset = (rigAnchor as
          { authoredOffsetY?: number } | undefined)?.authoredOffsetY
          ?? rigAnchor?.offsetY ?? 0;
        if (rigAnchor && authoredOffset !== 0) {
          obj.position.sub(new THREE.Vector3(
            0, authoredOffset * obj.scale.y, 0)
            .applyQuaternion(obj.quaternion));
        }
      }
      if (Size && applies('Size')) {
        const base = obj.userData.baseSize as THREE.Vector3 | undefined;
        if (rigAnchor) {
          const basis = (rigAnchor as
            { authoredAnchorHeight?: number }).authoredAnchorHeight
            ?? rigAnchor.rigHeight;
          const scale = THREE.MathUtils.clamp(
            Size[1] / basis, 0.25, 4);
          rigAnchor.authoredHeight = Size[1];
          rigAnchor.authoredSize?.fromArray(Size);
          obj.scale.setScalar(scale);
          // Pusat anggota jangkar authored tetap: origin grup
          // digeser ulang mengikuti skala baru.
          if (rigAnchor.center) {
            const authoredOffset = (rigAnchor as
              { authoredOffsetY?: number }).authoredOffsetY
              ?? rigAnchor.offsetY;
            obj.position.copy(rigAnchor.center).sub(
              new THREE.Vector3(0, authoredOffset * scale, 0)
                .applyQuaternion(obj.quaternion));
          }
        } else if (base && base.x > 0 && base.y > 0 && base.z > 0) {
          obj.scale.set(Size[0] / base.x, Size[1] / base.y, Size[2] / base.z);
        }
      }
      if (ref && (poseChanged || (Size && applies('Size')))) {
        // Evaluasi ulang kandidat distance culling saat CFrame/Size
        // berubah (Dot PR#27 P2): cek berkala hanya jalan bila
        // kamera bergerak, jadi part yang pindah 200 -> 10 stud
        // saat kamera diam dulu tetap tersembunyi. Ukuran efektif
        // membesar >= 2 stud = bukan part kecil lagi, tampilkan
        // permanen; selain itu nilai jarak ke kamera cek terakhir
        // dengan histeresis yang sama.
        if (obj.userData.distanceCullCandidate) {
          const base = obj.userData.baseSize as THREE.Vector3 | undefined;
          const maxDim = base
            ? Math.max(
              Math.abs(base.x * obj.scale.x),
              Math.abs(base.y * obj.scale.y),
              Math.abs(base.z * obj.scale.z))
            : 0;
          if (maxDim >= 2) {
            delete obj.userData.distanceCullCandidate;
            obj.userData.distanceCulled = false;
          } else {
            const lastCam = obj.userData.lastCullCameraPosition as
              THREE.Vector3 | undefined;
            if (!lastCam) {
              obj.userData.distanceCulled = false;
            } else {
              const dist = obj.position.distanceTo(lastCam);
              if (dist > 150) obj.userData.distanceCulled = true;
              else if (dist < 140) obj.userData.distanceCulled = false;
            }
          }
        }
        writeInstanceMatrix(ref, obj);
      }
      if (!ref && Size && applies('Size')) obj.traverse((child) => {
        if (child instanceof THREE.Mesh) refreshMeshTiling(child);
      });
      if (
        (Color !== undefined && applies('Color')) ||
        opacityChanged || (ref && Size !== undefined && applies('Size'))
      ) {
        if (ref && obj instanceof THREE.Mesh) {
          // Warna per-instance terkompensasi mean linear map +
          // tint (Dot PR#31 P2); emissive + opacity slot batch
          // ikut diperbarui (V12, tanpa promosi).
          const handleMat = obj.material as THREE.MeshStandardMaterial;
          let slotColor: THREE.Color | null = null;
          if (Color && applies('Color')) {
            slotColor = applyRuntimeColor(handleMat, Color);
            if (!ref.merged) {
              const mesh = ref.mesh as THREE.InstancedMesh;
              mesh.setColorAt(ref.index, slotColor);
              if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
            }
          }
          if (opacityChanged) {
            handleMat.opacity = effectiveOpacity;
            handleMat.transparent = effectiveOpacity < 1;
            handleMat.depthWrite = effectiveOpacity >= 1;
          }
          if (ref.batch) {
            const mode = materialColorPolicy(handleMat)?.emissiveMode;
            writeBatchSlot(ref.batch, ref.index, {
              roughness: handleMat.roughness,
              metalness: handleMat.metalness,
              opacity: effectiveOpacity,
              emissive: handleMat.emissive.clone(),
              emissiveIntensity: mode === 'follow-color' || mode === 'fixed'
                ? handleMat.emissiveIntensity : 0,
              map: handleMat.map, bumpMap: handleMat.bumpMap,
              bumpScale: handleMat.bumpScale,
              emissiveMap: handleMat.emissiveMap,
              tilingSize: ref.tilingBaseSize.clone().multiply(obj.scale),
              tilingMode: TILING_MODE[ref.tilingMode],
              studsPerTile: materialTiling(handleMat)?.studsPerTile ?? 0,
              envMapIntensity: handleMat.envMapIntensity,
            });
            ref.batch.attributes.params.needsUpdate = true;
            ref.batch.attributes.emissive.needsUpdate = true;
            ref.batch.attributes.env.needsUpdate = true;
            ref.batch.attributes.pattern.needsUpdate = true;
            ref.batch.attributes.tiling.needsUpdate = true;
            if (ref.merged) {
              // Warna slot: warna baru bila Color berubah, selain
              // itu warna vertex yang sudah ada dibaca ulang.
              const colorAttr = ref.merged.state.mesh.geometry
                .getAttribute('color') as THREE.BufferAttribute;
              const at = ref.merged.entry.vertexStart;
              const color = slotColor ?? new THREE.Color(
                colorAttr.getX(at), colorAttr.getY(at), colorAttr.getZ(at));
              fillMergedEntryAttributes(
                ref.merged.state, ref.merged.entry, ref.batch,
                ref.index, color);
            }
          } else if (ref.merged && slotColor) {
            fillMergedEntryAttributes(
              ref.merged.state, ref.merged.entry,
              ref.batch!, ref.index, slotColor);
          }
        } else if (obj.userData.avatarRig && obj.userData.rigLimbName
          && !obj.userData.rigLimbMesh && !obj.userData.characterRig) {
          // Segmen tidak aktif di rig saat ini: simpan edit visual
          // untuk diterapkan saat segmen dibangun lagi.
          if (Transparency !== undefined && applies('Transparency')) {
            obj.userData.transparency = Transparency;
            const counterparts: Record<string, string> = {
              Torso: 'UpperTorso', UpperTorso: 'Torso',
              LeftArm: 'LeftUpperArm', LeftUpperArm: 'LeftArm',
              RightArm: 'RightUpperArm', RightUpperArm: 'RightArm',
              LeftLeg: 'LeftUpperLeg', LeftUpperLeg: 'LeftLeg',
              RightLeg: 'RightUpperLeg', RightUpperLeg: 'RightLeg',
            };
            const counterpart = counterparts[
              obj.userData.rigLimbName as string];
            if (counterpart) {
              for (const other of objectsById.values()) {
                if (other.userData.avatarRig === obj.userData.avatarRig
                  && other.userData.rigLimbName === counterpart) {
                  other.userData.transparency = Transparency;
                }
              }
              const rig = obj.userData.avatarRig as CharacterRig;
              const ltm = (obj.userData.localTransparencyModifier as
                number | undefined) ?? 0;
              if (R6_LIMB_NAMES.includes(
                obj.userData.rigLimbName as never)) {
                for (const other of objectsById.values()) {
                  if (other.userData.avatarRig === rig
                    && other.userData.rigLimbName
                    && PART_COLOR_KEY[other.userData.rigLimbName as LimbName]
                      === PART_COLOR_KEY[obj.userData.rigLimbName as LimbName]) {
                    other.userData.transparency = Transparency;
                  }
                }
                rig.noteGroupOpacity(
                  PART_COLOR_KEY[obj.userData.rigLimbName as LimbName],
                  (1 - Transparency) * (1 - ltm), true, Transparency);
                if (PART_COLOR_KEY[obj.userData.rigLimbName as LimbName]
                  === 'torso') {
                  rig.setTorsoOpacity((1 - Transparency) * (1 - ltm));
                }
                for (const name of rig.partNames()) {
                  if (PART_COLOR_KEY[name] !== PART_COLOR_KEY[
                    obj.userData.rigLimbName as LimbName]) continue;
                  const mesh = rig.limbMesh(name);
                  if (!mesh) continue;
                  const dummy = [...objectsById.values()].find((o) =>
                    o.userData.avatarRig === rig
                    && o.userData.rigLimbName === name);
                  const segmentLtm = (dummy?.userData
                    .localTransparencyModifier as number | undefined) ?? ltm;
                  const mats = Array.isArray(mesh.material)
                    ? mesh.material : [mesh.material];
                  for (const mat of mats) {
                    mat.opacity = (1 - Transparency) * (1 - segmentLtm);
                    mat.transparent = mat.opacity < 1;
                    mat.depthWrite = mat.opacity >= 1;
                  }
                }
              } else {
                const mesh = rig.limbMesh(counterpart as LimbName);
                if (mesh) {
                  const mats = Array.isArray(mesh.material)
                    ? mesh.material : [mesh.material];
                  for (const mat of mats) {
                    mat.opacity = (1 - Transparency) * (1 - ltm);
                    mat.transparent = mat.opacity < 1;
                    mat.depthWrite = mat.opacity >= 1;
                  }
                  if (counterpart === rig.anchorLimbName) {
                    rig.setTorsoOpacity((1 - Transparency) * (1 - ltm));
                  }
                  if (counterpart === 'Head') {
                    rig.setHeadOpacity((1 - Transparency) * (1 - ltm));
                  }
                }
              }
            }
          }
          if (LocalTransparencyModifier !== undefined
            && applies('LocalTransparencyModifier')) {
            const oldLtm = (obj.userData.localTransparencyModifier as
              number | undefined) ?? 0;
            obj.userData.localTransparencyModifier =
              LocalTransparencyModifier;
            const counterparts: Record<string, string> = {
              Torso: 'UpperTorso', UpperTorso: 'Torso',
              LeftArm: 'LeftUpperArm', LeftUpperArm: 'LeftArm',
              RightArm: 'RightUpperArm', RightUpperArm: 'RightArm',
              LeftLeg: 'LeftUpperLeg', LeftUpperLeg: 'LeftLeg',
              RightLeg: 'RightUpperLeg', RightUpperLeg: 'RightLeg',
            };
            const counterpart = counterparts[
              obj.userData.rigLimbName as string];
            if (counterpart) {
              for (const other of objectsById.values()) {
                if (other.userData.avatarRig === obj.userData.avatarRig
                  && other.userData.rigLimbName === counterpart) {
                  other.userData.localTransparencyModifier =
                    LocalTransparencyModifier;
                }
              }
              const rig = obj.userData.avatarRig as CharacterRig;
              const mesh = rig.limbMesh(counterpart as LimbName);
              if (R6_LIMB_NAMES.includes(
                obj.userData.rigLimbName as never)) {
                for (const other of objectsById.values()) {
                  if (other.userData.avatarRig === rig
                    && other.userData.rigLimbName
                    && PART_COLOR_KEY[other.userData.rigLimbName as LimbName]
                      === PART_COLOR_KEY[obj.userData.rigLimbName as LimbName]) {
                    other.userData.localTransparencyModifier =
                      LocalTransparencyModifier;
                  }
                }
                const transparency = (obj.userData.transparency as
                  number | undefined) ?? 0;
                for (const name of rig.partNames()) {
                  if (PART_COLOR_KEY[name] !== PART_COLOR_KEY[
                    obj.userData.rigLimbName as LimbName]) continue;
                  const groupMesh = rig.limbMesh(name);
                  if (!groupMesh) continue;
                  const dummy = [...objectsById.values()].find((o) =>
                    o.userData.avatarRig === rig
                    && o.userData.rigLimbName === name);
                  const segmentTransparency = (dummy?.userData
                    .transparency as number | undefined) ?? transparency;
                  const mats = Array.isArray(groupMesh.material)
                    ? groupMesh.material : [groupMesh.material];
                  for (const mat of mats) {
                    mat.opacity = (1 - segmentTransparency)
                      * (1 - LocalTransparencyModifier);
                    mat.transparent = mat.opacity < 1;
                    mat.depthWrite = mat.opacity >= 1;
                  }
                  if (name === rig.anchorLimbName) {
                    rig.setTorsoOpacity((1 - segmentTransparency)
                      * (1 - LocalTransparencyModifier));
                  }
                }
              } else if (mesh) {
                const dummyTransparency = (objectsById.get(
                  [...objectsById.entries()].find(([, o]) =>
                    o.userData.avatarRig === rig
                    && o.userData.rigLimbName === counterpart)?.[0]
                  ?? '')?.userData.transparency as number | undefined);
                const currentMat = Array.isArray(mesh.material)
                  ? mesh.material[0] : mesh.material;
                const transparency = dummyTransparency
                  ?? (obj.userData.transparency as number | undefined)
                  ?? (oldLtm >= 1 ? 0
                    : 1 - (currentMat?.opacity ?? 1)
                      / Math.max(0.0001, 1 - oldLtm));
                const mats = Array.isArray(mesh.material)
                  ? mesh.material : [mesh.material];
                for (const mat of mats) {
                  mat.opacity = (1 - transparency)
                    * (1 - LocalTransparencyModifier);
                  mat.transparent = mat.opacity < 1;
                  mat.depthWrite = mat.opacity >= 1;
                }
                if (counterpart === rig.anchorLimbName) {
                  rig.setTorsoOpacity((1 - transparency)
                    * (1 - LocalTransparencyModifier));
                }
                if (counterpart === 'Head') {
                  rig.setHeadOpacity((1 - transparency)
                    * (1 - LocalTransparencyModifier));
                }
              }
            }
          }
          if (Color && applies('Color')) {
            const color = new THREE.Color()
              .setRGB(Color[0], Color[1], Color[2], THREE.SRGBColorSpace);
            (obj.userData.avatarRig as CharacterRig)
              .setSegmentColor(obj.userData.rigLimbName as LimbName, color);
          }
        } else if (obj.userData.rigLimbMesh && !obj.userData.runtimeNpcProxy) {
          // Anggota rig non-Torso: visual ke mesh anggota itu saja;
          // transformasi dummy tidak menggerakkan rig.
          if (Transparency !== undefined && applies('Transparency')) {
            obj.userData.transparency = Transparency;
            // Edit grup lewat anggota rig lain memperbarui snapshot
            // semua dummy grup yang sama supaya rebind tidak basi.
            const rig = obj.userData.avatarRig as CharacterRig | undefined;
            const limbName = obj.userData.rigLimbName as LimbName | undefined;
            if (rig && limbName) {
              const counterparts: Record<string, string> = {
                Torso: 'UpperTorso', UpperTorso: 'Torso',
                LeftArm: 'LeftUpperArm', LeftUpperArm: 'LeftArm',
                RightArm: 'RightUpperArm', RightUpperArm: 'RightArm',
                LeftLeg: 'LeftUpperLeg', LeftUpperLeg: 'LeftLeg',
                RightLeg: 'RightUpperLeg', RightUpperLeg: 'RightLeg',
              };
              const counterpart = counterparts[limbName];
              if (counterpart) {
                for (const other of objectsById.values()) {
                  if (other.userData.avatarRig === rig
                    && other.userData.rigLimbName === counterpart) {
                    other.userData.transparency = Transparency;
                  }
                }
                rig.noteSegmentOpacity(limbName,
                  (1 - Transparency)
                  * (1 - ((obj.userData.localTransparencyModifier as
                    number | undefined) ?? 0)));
              }
            }
            if (rig && limbName && R6_LIMB_NAMES.includes(limbName as never)) {
              if (!(LocalTransparencyModifier !== undefined
                && applies('LocalTransparencyModifier'))) {
                rig.noteGroupOpacity(PART_COLOR_KEY[limbName],
                  (1 - Transparency)
                  * (1 - ((obj.userData.localTransparencyModifier as
                    number | undefined) ?? 0)), true, Transparency);
              }
              for (const other of objectsById.values()) {
                if (other.userData.avatarRig === rig
                  && other.userData.rigLimbName
                  && PART_COLOR_KEY[other.userData.rigLimbName as LimbName]
                    === PART_COLOR_KEY[limbName]) {
                  other.userData.transparency = Transparency;
                }
              }
            }
          }
          if (LocalTransparencyModifier !== undefined
            && applies('LocalTransparencyModifier')
            && obj.userData.avatarRig && obj.userData.rigLimbName) {
            const counterparts: Record<string, string> = {
              Torso: 'UpperTorso', UpperTorso: 'Torso',
              LeftArm: 'LeftUpperArm', LeftUpperArm: 'LeftArm',
              RightArm: 'RightUpperArm', RightUpperArm: 'RightArm',
              LeftLeg: 'LeftUpperLeg', LeftUpperLeg: 'LeftLeg',
              RightLeg: 'RightUpperLeg', RightUpperLeg: 'RightLeg',
            };
            const counterpart = counterparts[
              obj.userData.rigLimbName as string];
            if (counterpart) {
              for (const other of objectsById.values()) {
                if (other.userData.avatarRig === obj.userData.avatarRig
                  && other.userData.rigLimbName === counterpart) {
                  other.userData.localTransparencyModifier =
                    LocalTransparencyModifier;
                }
              }
              (obj.userData.avatarRig as CharacterRig)
                .noteSegmentOpacity(
                  obj.userData.rigLimbName as LimbName,
                  (1 - ((obj.userData.transparency as number | undefined)
                    ?? 0)) * (1 - LocalTransparencyModifier));
            }
          }
          if (LocalTransparencyModifier !== undefined
            && applies('LocalTransparencyModifier')
            && obj.userData.avatarRig && obj.userData.rigLimbName
            && R6_LIMB_NAMES.includes(
              obj.userData.rigLimbName as never)) {
            for (const other of objectsById.values()) {
              if (other.userData.avatarRig === obj.userData.avatarRig
                && other.userData.rigLimbName
                && PART_COLOR_KEY[other.userData.rigLimbName as LimbName]
                  === PART_COLOR_KEY[obj.userData.rigLimbName as LimbName]) {
                other.userData.localTransparencyModifier =
                  LocalTransparencyModifier;
              }
            }
            const rig = obj.userData.avatarRig as CharacterRig;
            const limbName = obj.userData.rigLimbName as LimbName;
            const transparencyBySegment: Partial<
              Record<LimbName, number>> = {};
            for (const other of objectsById.values()) {
              if (other.userData.avatarRig === rig
                && other.userData.rigLimbName) {
                transparencyBySegment[
                  other.userData.rigLimbName as LimbName] =
                  other.userData.transparency as number;
              }
            }
            transparencyBySegment[limbName] =
              (obj.userData.transparency as number | undefined) ?? 0;
            rig.noteGroupLtm(PART_COLOR_KEY[limbName],
              LocalTransparencyModifier, transparencyBySegment);
          }
          const limbMesh = obj.userData.rigLimbMesh as THREE.Mesh;
          if (opacityChanged && limbMesh.name === 'Head') {
            (obj.userData.avatarRig as CharacterRig | undefined)
              ?.setHeadOpacity(effectiveOpacity);
          }
          if (opacityChanged && (limbMesh.name === 'UpperTorso'
            || limbMesh.name === 'Torso')) {
            (obj.userData.avatarRig as CharacterRig | undefined)
              ?.setTorsoOpacity(effectiveOpacity);
          }
          const mats = Array.isArray(limbMesh.material) ? limbMesh.material : [limbMesh.material];
          for (const mat of mats) {
            const std = mat as THREE.MeshStandardMaterial;
            if (Color && applies('Color')) {
              std.color.setRGB(Color[0], Color[1], Color[2], THREE.SRGBColorSpace);
              setClothingBodyColor(std, std.color);
              (obj.userData.avatarRig as CharacterRig | undefined)?.setBodyColor(limbMesh.name as LimbName, std.color);
            }
            if (opacityChanged) {
              std.opacity = effectiveOpacity;
              std.transparent = std.opacity < 1;
              std.depthWrite = std.opacity >= 1;
            }
            std.needsUpdate = true;
          }
        } else if (obj.userData.characterRig) {
          // Warna + opacity Torso hanya ke mesh Torso rig; grup
          // jangkar transformasi saja. Menulis opacity ke seluruh
          // rig memunculkan lagi anggota yang disembunyikan
          // per-anggota (Head.Transparency=1, Dot PR#33 loop2).
          const anchorRig = rigOf(obj);
          const authoredLimb = obj.userData.rigLimbName as
            LimbName | undefined;
          if (anchorRig && authoredLimb
            && authoredLimb !== anchorRig.anchorLimbName) {
            if (Transparency !== undefined && applies('Transparency')) {
              obj.userData.transparency = Transparency;
            }
            if (Color && applies('Color')) {
              anchorRig.setSegmentColor(authoredLimb, new THREE.Color()
                .setRGB(Color[0], Color[1], Color[2],
                  THREE.SRGBColorSpace));
            }
            if (opacityChanged) {
              if (authoredLimb === 'Torso') {
                anchorRig.noteGroupOpacity('torso', effectiveOpacity, true, Transparency);
                anchorRig.setTorsoOpacity(effectiveOpacity);
                for (const other of objectsById.values()) {
                  if (other.userData.avatarRig === anchorRig
                    && other.userData.rigLimbName
                    && PART_COLOR_KEY[other.userData.rigLimbName as LimbName]
                      === 'torso') {
                    if (Transparency !== undefined
                      && applies('Transparency')) {
                      other.userData.transparency = Transparency;
                    }
                    if (LocalTransparencyModifier !== undefined
                      && applies('LocalTransparencyModifier')) {
                      other.userData.localTransparencyModifier =
                        LocalTransparencyModifier;
                    }
                  }
                }
                for (const name of anchorRig.partNames()) {
                  if (PART_COLOR_KEY[name] !== 'torso') continue;
                  const mesh = anchorRig.limbMesh(name);
                  if (!mesh) continue;
                  const mats = Array.isArray(mesh.material)
                    ? mesh.material : [mesh.material];
                  for (const mat of mats) {
                    mat.opacity = effectiveOpacity;
                    mat.transparent = mat.opacity < 1;
                    mat.depthWrite = mat.opacity >= 1;
                  }
                }
              } else {
                anchorRig.setTorsoOpacity(effectiveOpacity);
                const mesh = anchorRig.limbMesh(anchorRig.anchorLimbName);
                if (mesh) {
                  const mats = Array.isArray(mesh.material)
                    ? mesh.material : [mesh.material];
                  for (const mat of mats) {
                    mat.opacity = effectiveOpacity;
                    mat.transparent = mat.opacity < 1;
                    mat.depthWrite = mat.opacity >= 1;
                  }
                }
              }
            }
          }
          const torsoMesh = anchorRig && (!authoredLimb
            || authoredLimb === anchorRig.anchorLimbName)
            ? anchorRig.limbMesh(anchorRig.anchorLimbName) : undefined;
          if (torsoMesh) {
            const mats = Array.isArray(torsoMesh.material) ? torsoMesh.material : [torsoMesh.material];
            for (const mat of mats) {
              if (Color && applies('Color')) {
                const std = mat as THREE.MeshStandardMaterial;
                std.color.setRGB(Color[0], Color[1], Color[2], THREE.SRGBColorSpace);
                setClothingBodyColor(std, std.color);
                if (anchorRig) {
                  anchorRig.setBodyColor(anchorRig.anchorLimbName, std.color);
                }
              }
              if (opacityChanged) {
                mat.opacity = effectiveOpacity;
                mat.transparent = mat.opacity < 1;
                mat.depthWrite = mat.opacity >= 1;
                anchorRig?.setTorsoOpacity(effectiveOpacity);
              }
              mat.needsUpdate = true;
            }
          }
        } else {
          obj.traverse((child) => {
            if (!(child instanceof THREE.Mesh) || child.userData.meshRegistryOwned) return;
            const mat = child.material as THREE.MeshStandardMaterial;
            if (!mat || !('color' in mat)) return;
            if (Color && applies('Color')) {
              // Diffuse terkompensasi; emissive per kebijakan:
              // CrackedLava oranye tetap, Neon ikut Color.
              applyRuntimeColor(mat, Color);
            }
            if (opacityChanged) {
              mat.opacity = effectiveOpacity;
              mat.transparent = mat.opacity < 1;
              mat.depthWrite = mat.opacity >= 1;
            }
            mat.needsUpdate = true;
          });
        }
      }
      if (isNew || poseChanged || (Size && applies('Size'))) syncLights = true;
      applied++;
    }
    if (npcChanges && npcs) {
      const npcApplied = syncRuntimeNpcs(scene, objectsById, npcs, npcChanges);
      applied += npcApplied;
      syncLights ||= npcApplied > 0;
    }
    // Sekali per batch: transform/Size proxy dan ancestry sudah final;
    // tidak membuat target atau shadow map untuk kandidat sementara.
    if (syncLights && (hadLights || registry.lights.size > 0)) {
      syncLocalLights(scene, objectsById);
      // Invalidasi shadow ProxyRenderer walau hanya ancestor dihapus.
      if (applied === 0) applied++;
    } else if (syncShadows) syncLocalLightShadows(scene);
    decals?.syncValidity();
    // Efek sesudah transform part final batch ini (ADR-0049).
    (scene.userData.effects as Effects | undefined)?.applyDirty(entries);
    (scene.userData.localMeshes as LocalMeshes | undefined)?.applyDirty(entries);
    (scene.userData.localSounds as LocalSounds | undefined)?.applyDirty(entries);
    (scene.userData.localAnimations as LocalAnimations | undefined)?.applyDirty(entries);
    // Fisika sesudah transform authored batch ini final: teleport
    // Luau masuk solver, lalu solver menulis balik pose dinamis.
    const physics = scene.userData.constraintPhysics as
      ConstraintPhysics | undefined;
    physics?.applyDirty(entries);
    const renderReport = scene.userData.renderReport as
      RenderReport | undefined;
    if (physics && renderReport) {
      const stats = physics.stats();
      renderReport.localConstraintsActive = stats.activeConstraints;
      renderReport.localMoversActive = stats.activeMovers;
      renderReport.dynamicBodies = stats.dynamicBodies;
    }
    return applied;
  }
