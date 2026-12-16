import {
  effectiveTransparency, raycastAabb, raycastObb, raycastWedge,
  vec3, type Collider,
} from '../character/aabb';

/**
 * worldLabels (V8, ADR-0027) — matematika murni paritas
 * BillboardGui/SurfaceGui hasil ss-compare PC vs player
 * (2026-12-14, P0): label se-map ukuran layar konstan, tembus
 * dinding, kotak kosong ikut tampil, dinding teks TMII.
 *
 * Aturan Roblox yang dihormati:
 * - BillboardGui Size UDim2: scale = stud (mengecil perspektif
 *   sejati), offset = piksel. Offset murni di Roblox konstan,
 *   tapi game kita (Desa) memakai offset+MaxDistance 45-70
 *   sehingga label 60 stud sama besar dengan label dekat dan
 *   layar penuh; offset diatenuasi sesudah jarak referensi
 *   supaya agent-readable (aturan visual Rizky) — label dekat
 *   (<=25 stud) tidak berubah sama sekali.
 * - MaxDistance 0 = tak terbatas; fade di 25% terakhir sebelum
 *   batas, dan soft-cap untuk yang tak terbatas (kecuali
 *   AlwaysOnTop: penanda quest tetap tampil).
 * - AlwaysOnTop=true tembus dinding (paritas Roblox);
 *   false ter-occlude geometri visual (ADR-0046: OBB persis
 *   part, opaque CanCollide=false ikut memblokir, transparan
 *   efektif >0 (Transparency atau LocalTransparencyModifier,
 *   selaras depthWrite renderer)/CanQuery=false tidak;
 *   adornee + ancestor sendiri diabaikan)
 *   lewat grid spasial, bukan scan 8.870 collider x label.
 * - SurfaceGui menempel muka part: ukuran fisik muka (stud)
 *   diproyeksikan perspektif, CanvasSize/PixelsPerStud jadi
 *   ruang layout; muka belakang (backface) tidak dirender.
 * - Label tanpa isi (Text kosong + tanpa Image) dan duplikat
 *   persis di jangkar sama tidak dirender; maks 32 label dunia
 *   terdekat tampil sekaligus.
 */

export type UDim2Tuple = [number, number, number, number];
export type Vec3Tuple = [number, number, number];

/** Piksel per stud referensi ruang layout billboard (scale stud
 *  di-layout pada 50px/stud, lalu di-scale CSS ke proyeksi). */
export const BILLBOARD_REF_PPS = 50;
/** Offset billboard penuh sampai jarak ini, lalu mengecil. */
export const OFFSET_FULL_DISTANCE = 25;
export const MAX_WORLD_LABELS = 32;
/** Soft-cap label MaxDistance=0 (tak terbatas) non-AlwaysOnTop. */
export const SOFT_CAP_START = 160;
export const SOFT_CAP_END = 220;

export function pixelsPerStud(
  distance: number,
  viewportHeight: number,
  fovDeg: number,
): number {
  const dist = Math.max(distance, 0.1);
  const halfFov = (Math.max(fovDeg, 1) * Math.PI) / 360;
  return viewportHeight / (2 * dist * Math.tan(halfFov));
}

export function offsetAttenuation(distance: number): number {
  if (distance <= OFFSET_FULL_DISTANCE) return 1;
  return OFFSET_FULL_DISTANCE / distance;
}

export interface LabelMetrics {
  /** Ruang layout DOM (piksel, sebelum clamp viewport). */
  layoutWidth: number;
  layoutHeight: number;
  /** Skala CSS per sumbu dari ruang layout ke ukuran tampil.
   *  Independen (Dot PR#46 P2-01): dimensi campuran stud/offset
   *  dan CanvasSize tak sebanding muka tidak boleh meminjam
   *  skala sumbu lain — aspek fisik harus persis. */
  scaleX: number;
  scaleY: number;
  displayWidth: number;
  displayHeight: number;
}

export function billboardMetrics(
  size: UDim2Tuple,
  distance: number,
  viewportHeight: number,
  fovDeg: number,
): LabelMetrics {
  const layoutWidth = Math.max(
    0, size[0] * BILLBOARD_REF_PPS + size[1],
  );
  const layoutHeight = Math.max(
    0, size[2] * BILLBOARD_REF_PPS + size[3],
  );
  const pps = pixelsPerStud(distance, viewportHeight, fovDeg);
  const atten = offsetAttenuation(distance);
  const effectiveWidth = Math.max(0, size[0] * pps + size[1] * atten);
  const effectiveHeight = Math.max(0, size[2] * pps + size[3] * atten);
  return {
    layoutWidth,
    layoutHeight,
    scaleX: layoutWidth > 0 ? effectiveWidth / layoutWidth : 1,
    scaleY: layoutHeight > 0 ? effectiveHeight / layoutHeight : 1,
    displayWidth: effectiveWidth,
    displayHeight: effectiveHeight,
  };
}

export function surfaceMetrics(
  faceStuds: [number, number],
  canvasSize: [number, number] | null,
  pixelsPerStudProp: number,
  distance: number,
  viewportHeight: number,
  fovDeg: number,
): LabelMetrics {
  const ppsProp = pixelsPerStudProp > 0 ? pixelsPerStudProp : 50;
  const layoutWidth = canvasSize && canvasSize[0] > 0
    ? canvasSize[0]
    : Math.max(0, faceStuds[0] * ppsProp);
  const layoutHeight = canvasSize && canvasSize[1] > 0
    ? canvasSize[1]
    : Math.max(0, faceStuds[1] * ppsProp);
  const pps = pixelsPerStud(distance, viewportHeight, fovDeg);
  const displayWidth = Math.max(0, faceStuds[0] * pps);
  const displayHeight = Math.max(0, faceStuds[1] * pps);
  return {
    layoutWidth,
    layoutHeight,
    scaleX: layoutWidth > 0 ? displayWidth / layoutWidth : 1,
    scaleY: layoutHeight > 0 ? displayHeight / layoutHeight : 1,
    displayWidth,
    displayHeight,
  };
}

/** Opacity fade jarak; 0 = sembunyikan. */
export function distanceFade(
  distance: number,
  maxDistance: number,
  alwaysOnTop: boolean,
): number {
  if (maxDistance > 0) {
    if (distance > maxDistance) return 0;
    const fadeStart = maxDistance * 0.75;
    if (distance <= fadeStart) return 1;
    return 1 - (distance - fadeStart) / (maxDistance - fadeStart);
  }
  if (alwaysOnTop) return 1;
  if (distance <= SOFT_CAP_START) return 1;
  if (distance >= SOFT_CAP_END) return 0;
  return 1 - (distance - SOFT_CAP_START) / (SOFT_CAP_END - SOFT_CAP_START);
}

const FACE_LOCAL: Record<string, Vec3Tuple> = {
  Right: [1, 0, 0], Left: [-1, 0, 0],
  Top: [0, 1, 0], Bottom: [0, -1, 0],
  Back: [0, 0, 1], Front: [0, 0, -1],
};

/** Normal muka SurfaceGui di ruang dunia (rotasi row-major). */
export function faceNormalWorld(
  face: string,
  rotation: readonly number[],
): Vec3Tuple {
  const local = FACE_LOCAL[face] ?? FACE_LOCAL.Front!;
  const r = (i: number) => rotation[i] ?? 0;
  return [
    r(0) * local[0] + r(1) * local[1] + r(2) * local[2],
    r(3) * local[0] + r(4) * local[1] + r(5) * local[2],
    r(6) * local[0] + r(7) * local[1] + r(8) * local[2],
  ];
}

/** true bila kamera di belakang muka (sign fisik tidak terbaca). */
export function isBackface(
  normal: Vec3Tuple,
  anchor: Vec3Tuple,
  camera: Vec3Tuple,
): boolean {
  const dot =
    normal[0] * (camera[0] - anchor[0]) +
    normal[1] * (camera[1] - anchor[1]) +
    normal[2] * (camera[2] - anchor[2]);
  return dot <= 0;
}

export interface WorldContentNode {
  className: string;
  props: Record<string, unknown>;
  children: WorldContentNode[];
}

/** Label dunia punya isi terlihat? Text non-kosong / Image.
 *  Bubble NPC Desa yang Enabled tapi Text="" = kotak putih
 *  kosong di screenshot ss-compare; itu yang di-skip. */
export function hasWorldContent(node: WorldContentNode): boolean {
  for (const child of node.children) {
    if (child.props.Visible === false) continue;
    const text = child.props.Text;
    if (typeof text === 'string' && text.trim() !== '') return true;
    const image = child.props.Image;
    if (typeof image === 'string' && image.trim() !== '') return true;
    if (hasWorldContent(child)) return true;
  }
  return false;
}

/** Teks gabungan (diagnostik; bukan kunci duplikat lagi). */
export function worldContentText(node: WorldContentNode): string {
  const parts: string[] = [];
  const walk = (n: WorldContentNode): void => {
    for (const child of n.children) {
      if (typeof child.props.Text === 'string') {
        parts.push(child.props.Text);
      }
      walk(child);
    }
  };
  walk(node);
  return parts.join('\n');
}

function stableValue(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableValue).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(
    ([k, v]) => `${JSON.stringify(k)}:${stableValue(v)}`,
  ).join(',')}}`;
}

/**
 * Identitas visual konservatif untuk duplikat persis (Dot
 * PR#46 P2-04 + loop2 P2-02): root ikut — kelas + semua
 * props root (Size Billboard, CanvasSize/PixelsPerStud/Face
 * Surface, StudsOffset, MaxDistance, AlwaysOnTop) — plus
 * seluruh subtree terlihat, bukan teks/anak saja. Label
 * anak-identik tapi ukuran root beda tidak pernah
 * bertabrakan; label gambar-saja yang beda juga tidak.
 * Props tak relevan yang beda hanya membuat duplikat tidak
 * digabung (aman), tidak pernah menghilangkan label beda.
 * Dimensi tampil efektif (display/layout, turunan muka
 * adornee yang tidak ada di props) ditambahkan pemanggil
 * ke kunci dedupe.
 */
export function worldVisualIdentity(node: WorldContentNode): string {
  const walk = (n: WorldContentNode): string => {
    const children = n.children
      .filter((c) => c.props.Visible !== false)
      .map(walk)
      .join(',');
    return `${n.className}(${stableValue(n.props)})[${children}]`;
  };
  return walk(node);
}

export interface LabelCandidate {
  id: string;
  distance: number;
  alwaysOnTop: boolean;
  /** Kunci duplikat persis (teks + jangkar); kosong = unik. */
  dedupeKey: string;
}

/**
 * Pilih label yang tampil: duplikat persis di jangkar sama
 * digabung satu, lalu maks `cap` — AlwaysOnTop dulu, sisanya
 * terdekat. Deterministik (jarak lalu id).
 */
export function selectWorldLabels<T extends LabelCandidate>(
  candidates: readonly T[],
  cap = MAX_WORLD_LABELS,
): T[] {
  // Prioritas dulu, baru dedupe (Dot PR#46 P2-04): duplikat
  // AlwaysOnTop tidak boleh kalah dari label biasa yang
  // kebetulan lebih dulu di daftar kandidat.
  const sorted = [...candidates].sort((a, b) =>
    Number(b.alwaysOnTop) - Number(a.alwaysOnTop) ||
    a.distance - b.distance ||
    a.id.localeCompare(b.id));
  const seen = new Set<string>();
  const unique = sorted.filter((c) => {
    if (!c.dedupeKey) return true;
    if (seen.has(c.dedupeKey)) return false;
    seen.add(c.dedupeKey);
    return true;
  });
  return unique.slice(0, cap);
}

/**
 * Grid spasial collider untuk occlusion label: ray kamera ->
 * jangkar hanya menguji collider di sel yang dilewati sinar
 * (Desa 8.870 collider; scan penuh per label per frame mahal).
 * Collider raksasa (terrain proxy dsb) masuk daftar selalu-cek.
 */
interface GridEntry {
  collider: Collider;
  /** Kunci sel tempat collider terdaftar; kosong = raksasa. */
  keys: string[];
}

export class OcclusionGrid {
  private readonly cells = new Map<string, Set<Collider>>();
  private readonly huge = new Set<Collider>();
  private readonly entries = new Map<string, GridEntry>();
  private readonly cellSize: number;

  constructor(colliders: readonly Collider[], cellSize = 32) {
    this.cellSize = cellSize;
    for (const collider of colliders) this.upsert(collider);
  }

  /** Masukkan/perbarui satu collider (bergerak, resize,
   *  CanCollide berubah): pendaftaran sel lama dicabut dulu
   *  supaya grid tidak basi (Dot PR#46 P2-02). */
  upsert(collider: Collider): void {
    this.remove(collider.instanceId);
    // Occluder visual (ADR-0046), bukan CanCollide: papan opaque
    // CanCollide=false (Banten) memblokir label di belakangnya
    // seperti depth buffer; dinding tak terlihat / CanQuery=false
    // tidak pernah memblokir.
    if (collider.canQuery === false) return;
    // Salinan client di-Destroy / di-Parent keluar Workspace
    // lokal (Dot PR76 loop2 P2): visualnya hilang dari
    // renderer, jadi tidak meng-occlude label — walau
    // collider fisik server-nya tetap ada untuk avatar.
    if (collider.clientVisualHidden) return;
    // Selaras depthWrite renderer (opacity>=1 saja): part
    // transparan efektif berapa pun — Transparency authored
    // ATAU LocalTransparencyModifier fade lokal client
    // (Dot PR76 P2) — tidak menulis depth, jadi tidak
    // meng-occlude label normal di belakangnya. Collider
    // fisiknya tetap ada; yang berubah hanya eligibility ini.
    if (effectiveTransparency(collider) > 0) return;
    const cs = this.cellSize;
    const { min, max } = collider.box;
    const x0 = Math.floor(min.x / cs), x1 = Math.floor(max.x / cs);
    const y0 = Math.floor(min.y / cs), y1 = Math.floor(max.y / cs);
    const z0 = Math.floor(min.z / cs), z1 = Math.floor(max.z / cs);
    if (x1 - x0 > 8 || y1 - y0 > 8 || z1 - z0 > 8) {
      this.huge.add(collider);
      this.entries.set(collider.instanceId, { collider, keys: [] });
      return;
    }
    const keys: string[] = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          const key = `${x},${y},${z}`;
          keys.push(key);
          const set = this.cells.get(key);
          if (set) set.add(collider);
          else this.cells.set(key, new Set([collider]));
        }
      }
    }
    this.entries.set(collider.instanceId, { collider, keys });
  }

  remove(instanceId: string): void {
    const entry = this.entries.get(instanceId);
    if (!entry) return;
    this.entries.delete(instanceId);
    this.huge.delete(entry.collider);
    for (const key of entry.keys) {
      const set = this.cells.get(key);
      if (!set) continue;
      set.delete(entry.collider);
      if (set.size === 0) this.cells.delete(key);
    }
  }

  /** true bila ada occluder visual (selain adornee + ancestor
   *  sendiri di excludeId) memblokir
   *  garis kamera -> jangkar, toleransi 0.5 stud di ujung.
   *  Traversal voxel DDA eksak (Amanatides & Woo): setiap sel
   *  yang dipotong sinar dikunjungi, termasuk diagonal dan
   *  lewat sudut sel (Dot PR#46 P2-03; marching setengah sel
   *  lama bisa melompati sel sudut). */
  isOccluded(
    origin: Vec3Tuple,
    target: Vec3Tuple,
    excludeId?: string | ReadonlySet<string>,
  ): boolean {
    const dx = target[0] - origin[0];
    const dy = target[1] - origin[1];
    const dz = target[2] - origin[2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-6) return false;
    const dir = vec3(dx / dist, dy / dist, dz / dist);
    const eye = vec3(origin[0], origin[1], origin[2]);
    const tested = new Set<string>();
    const blockedBy = (collider: Collider): boolean => {
      if (typeof excludeId === 'string'
        ? collider.instanceId === excludeId
        : excludeId?.has(collider.instanceId)) return false;
      if (tested.has(collider.instanceId)) return false;
      tested.add(collider.instanceId);
      // OBB persis bila ada: papan rotated bertumpuk hanya
      // memblokir di badan papannya, bukan sudut AABB kosong.
      const hit = collider.wedge
        ? raycastWedge(eye, dir, collider.wedge, dist)
        : collider.oriented
          ? raycastObb(eye, dir, collider.oriented, dist)
          : raycastAabb(eye, dir, collider.box, dist);
      return hit !== null && hit < dist - 0.5;
    };
    for (const collider of this.huge) {
      if (blockedBy(collider)) return true;
    }
    const cs = this.cellSize;
    const cell = [
      Math.floor(origin[0] / cs),
      Math.floor(origin[1] / cs),
      Math.floor(origin[2] / cs),
    ];
    const step = [0, 0, 0];
    const tMax = [Infinity, Infinity, Infinity];
    const tDelta = [Infinity, Infinity, Infinity];
    const dirs = [dir.x, dir.y, dir.z];
    for (let axis = 0; axis < 3; axis++) {
      const d = dirs[axis]!;
      if (Math.abs(d) < 1e-12) continue;
      step[axis] = d > 0 ? 1 : -1;
      const boundary = (cell[axis]! + (d > 0 ? 1 : 0)) * cs;
      tMax[axis] = (boundary - origin[axis]!) / d;
      tDelta[axis] = cs / Math.abs(d);
    }
    const visit = (x: number, y: number, z: number): boolean => {
      const set = this.cells.get(`${x},${y},${z}`);
      if (!set) return false;
      for (const collider of set) {
        if (blockedBy(collider)) return true;
      }
      return false;
    };
    let t = 0;
    // Batas iterasi: sel yang dipotong sinar <= dist/cs per
    // sumbu; +4 untuk sel awal/sudut.
    const maxSteps = Math.ceil(dist / cs) * 3 + 4;
    for (let i = 0; i < maxSteps && t <= dist; i++) {
      if (visit(cell[0]!, cell[1]!, cell[2]!)) return true;
      const next = Math.min(tMax[0]!, tMax[1]!, tMax[2]!);
      if (!Number.isFinite(next) || next > dist) break;
      // Sumbu yang seri (sinar lewat tepi/sudut sel persis):
      // kunjungi juga sel sisi yang hanya disentuh di titik
      // sudut itu sebelum melangkah diagonal.
      const tied = [0, 1, 2].filter(
        (axis) => Math.abs(tMax[axis]! - next) < 1e-9,
      );
      if (tied.length > 1) {
        const subsets = 1 << tied.length;
        for (let mask = 1; mask < subsets - 1; mask++) {
          const side = [...cell];
          tied.forEach((axis, bit) => {
            if (mask & (1 << bit)) side[axis]! += step[axis]!;
          });
          if (visit(side[0]!, side[1]!, side[2]!)) return true;
        }
      }
      for (const axis of tied) {
        cell[axis]! += step[axis]!;
        tMax[axis]! += tDelta[axis]!;
      }
      t = next;
    }
    return false;
  }
}

/**
 * Cache grid occlusion dengan revisi geometri (Dot PR#46
 * P2-02): array collider dimutasi in-place oleh bridge/studio
 * (elemen diganti, pintu/dinding bergerak tanpa panjang
 * berubah), jadi identitas+panjang tidak cukup. Snapshot
 * box+CanCollide per instanceId dibandingkan tiap panggilan;
 * yang berubah di-upsert inkremental, yang hilang di-remove,
 * sisanya tidak disentuh (tanpa rebuild 8.870 collider).
 */
export class OcclusionGridCache {
  private grid: OcclusionGrid | null = null;
  private snapshot = new Map<string, readonly number[]>();

  get(colliders: readonly Collider[]): OcclusionGrid {
    if (!this.grid) {
      this.grid = new OcclusionGrid(colliders);
      this.snapshot = new Map(colliders.map((c) => [
        c.instanceId, OcclusionGridCache.signature(c),
      ]));
      return this.grid;
    }
    // Bandingkan in-place tanpa alokasi signature per
    // collider (Dot PR#46 loop2 P2-01: get() dipanggil
    // sekali per projection, tapi 8.870 array signature per
    // frame tetap tekanan GC yang tidak perlu). Signature
    // baru hanya dialokasi untuk collider baru/berubah.
    let membershipChanged = colliders.length !== this.snapshot.size;
    for (const collider of colliders) {
      const prev = this.snapshot.get(collider.instanceId);
      if (!prev) membershipChanged = true;
      if (prev && OcclusionGridCache.matches(prev, collider)) {
        continue;
      }
      this.grid.upsert(collider);
      this.snapshot.set(
        collider.instanceId,
        OcclusionGridCache.signature(collider),
      );
    }
    if (membershipChanged) {
      const seen = new Set(colliders.map((c) => c.instanceId));
      for (const id of [...this.snapshot.keys()]) {
        if (!seen.has(id)) {
          this.grid.remove(id);
          this.snapshot.delete(id);
        }
      }
    }
    return this.grid;
  }

  private static matches(
    prev: readonly number[],
    c: Collider,
  ): boolean {
    // Signature ADR-0046: box + eligibility visual + OBB persis.
    // Rotasi berubah tanpa box berubah (papan yaw di tempat)
    // tetap harus meng-upsert grid. Slot transparansi menyimpan
    // nilai EFEKTIF (Transparency+LTM): flip LTM saja tanpa
    // CFrame/box berubah tetap terdeteksi (Dot PR76 P2). Slot
    // terakhir status visual client (Destroy/Parent-out lokal,
    // loop2 P2): flip-nya saja juga harus meng-upsert grid.
    const { min, max } = c.box;
    const o = c.oriented;
    const rot = o?.rotation;
    return prev.length === 26 &&
      prev[0] === min.x && prev[1] === min.y && prev[2] === min.z &&
      prev[3] === max.x && prev[4] === max.y && prev[5] === max.z &&
      prev[6] === (c.canCollide ? 1 : 0) &&
      prev[7] === (c.canQuery === false ? 0 : 1) &&
      prev[8] === effectiveTransparency(c) &&
      prev[9] === (o ? 1 : 0) &&
      prev[10] === (o?.center.x ?? 0) &&
      prev[11] === (o?.center.y ?? 0) &&
      prev[12] === (o?.center.z ?? 0) &&
      prev[13] === (o?.size.x ?? 0) &&
      prev[14] === (o?.size.y ?? 0) &&
      prev[15] === (o?.size.z ?? 0) &&
      prev[16] === (rot?.[0] ?? 0) && prev[17] === (rot?.[1] ?? 0) &&
      prev[18] === (rot?.[2] ?? 0) && prev[19] === (rot?.[3] ?? 0) &&
      prev[20] === (rot?.[4] ?? 0) && prev[21] === (rot?.[5] ?? 0) &&
      prev[22] === (rot?.[6] ?? 0) && prev[23] === (rot?.[7] ?? 0) &&
      prev[24] === (rot?.[8] ?? 0) &&
      prev[25] === (c.clientVisualHidden ? 1 : 0);
  }

  private static signature(c: Collider): readonly number[] {
    const { min, max } = c.box;
    const o = c.oriented;
    return [
      min.x, min.y, min.z, max.x, max.y, max.z,
      c.canCollide ? 1 : 0,
      c.canQuery === false ? 0 : 1,
      effectiveTransparency(c),
      o ? 1 : 0,
      o?.center.x ?? 0, o?.center.y ?? 0, o?.center.z ?? 0,
      o?.size.x ?? 0, o?.size.y ?? 0, o?.size.z ?? 0,
      ...(o?.rotation ?? [0, 0, 0, 0, 0, 0, 0, 0, 0]),
      c.clientVisualHidden ? 1 : 0,
    ];
  }
}

/** Kandidat label overlay aerial (ADR-0046): nama sign dunia
 *  terproyeksi layar, bypass MaxDistance/backface/occlusion —
 *  dari top-down SurfaceGui memang tidak terbaca (label 0/217
 *  TMII), overlay ini alat QA capture, bukan paritas Studio. */
export interface AerialLabelCandidate {
  id: string;
  text: string;
  x: number;
  y: number;
}

export const MAX_AERIAL_LABELS = 64;
export const AERIAL_LABEL_MIN_GAP_PX = 48;

/**
 * Pilih label aerial deterministik: urut id stabil, dedupe
 * teks+posisi layar bulat, declutter greedy (jarak layar ke
 * label terpilih >=48px), cap 64. Input sama = output sama
 * persis antar-shot/run (kontrak capture MCP).
 */
export function selectAerialLabels(
  candidates: readonly AerialLabelCandidate[],
  viewport: { width: number; height: number },
  cap = MAX_AERIAL_LABELS,
): AerialLabelCandidate[] {
  const sorted = [...candidates]
    .filter((c) => c.text.trim() !== '' &&
      Number.isFinite(c.x) && Number.isFinite(c.y) &&
      c.x >= 0 && c.x <= viewport.width &&
      c.y >= 0 && c.y <= viewport.height)
    .sort((a, b) => a.id.localeCompare(b.id) ||
      a.text.localeCompare(b.text));
  const seen = new Set<string>();
  const kept: AerialLabelCandidate[] = [];
  for (const candidate of sorted) {
    if (kept.length >= cap) break;
    const key = `${candidate.text.trim()}|${Math.round(candidate.x)},${Math.round(candidate.y)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const tooClose = kept.some((other) =>
      Math.hypot(other.x - candidate.x, other.y - candidate.y) <
        AERIAL_LABEL_MIN_GAP_PX);
    if (!tooClose) kept.push(candidate);
  }
  return kept;
}
