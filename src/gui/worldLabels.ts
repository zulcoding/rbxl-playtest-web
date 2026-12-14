import { raycastAabb, vec3, type Collider } from '../character/aabb';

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
 *   false ter-occlude AABB collider (grid spasial, bukan scan
 *   8.870 collider x label tiap frame).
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
  /** Skala CSS dari ruang layout ke ukuran tampil. */
  scale: number;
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
  const scale = layoutWidth > 0
    ? effectiveWidth / layoutWidth
    : layoutHeight > 0
      ? effectiveHeight / layoutHeight
      : 1;
  return {
    layoutWidth,
    layoutHeight,
    scale,
    displayWidth: layoutWidth * scale,
    displayHeight: layoutHeight * scale,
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
  const scale = layoutWidth > 0 ? displayWidth / layoutWidth : 1;
  return {
    layoutWidth,
    layoutHeight,
    scale,
    displayWidth,
    displayHeight: layoutHeight * scale,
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

/** Teks gabungan untuk kunci duplikat persis. */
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
  const seen = new Set<string>();
  const unique = candidates.filter((c) => {
    if (!c.dedupeKey) return true;
    if (seen.has(c.dedupeKey)) return false;
    seen.add(c.dedupeKey);
    return true;
  });
  unique.sort((a, b) =>
    Number(b.alwaysOnTop) - Number(a.alwaysOnTop) ||
    a.distance - b.distance ||
    a.id.localeCompare(b.id));
  return unique.slice(0, cap);
}

/**
 * Grid spasial collider untuk occlusion label: ray kamera ->
 * jangkar hanya menguji collider di sel yang dilewati sinar
 * (Desa 8.870 collider; scan penuh per label per frame mahal).
 * Collider raksasa (terrain proxy dsb) masuk daftar selalu-cek.
 */
export class OcclusionGrid {
  private readonly cells = new Map<string, Collider[]>();
  private readonly huge: Collider[] = [];
  private readonly cellSize: number;

  constructor(colliders: readonly Collider[], cellSize = 32) {
    this.cellSize = cellSize;
    for (const collider of colliders) {
      if (!collider.canCollide) continue;
      const { min, max } = collider.box;
      const spanX = Math.floor(max.x / cellSize) - Math.floor(min.x / cellSize);
      const spanY = Math.floor(max.y / cellSize) - Math.floor(min.y / cellSize);
      const spanZ = Math.floor(max.z / cellSize) - Math.floor(min.z / cellSize);
      if (spanX > 8 || spanY > 8 || spanZ > 8) {
        this.huge.push(collider);
        continue;
      }
      for (let x = Math.floor(min.x / cellSize); x <= Math.floor(max.x / cellSize); x++) {
        for (let y = Math.floor(min.y / cellSize); y <= Math.floor(max.y / cellSize); y++) {
          for (let z = Math.floor(min.z / cellSize); z <= Math.floor(max.z / cellSize); z++) {
            const key = `${x},${y},${z}`;
            const list = this.cells.get(key);
            if (list) list.push(collider);
            else this.cells.set(key, [collider]);
          }
        }
      }
    }
  }

  /** true bila ada collider (selain adornee sendiri) memblokir
   *  garis kamera -> jangkar, toleransi 0.5 stud di ujung. */
  isOccluded(
    origin: Vec3Tuple,
    target: Vec3Tuple,
    excludeId?: string,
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
      if (collider.instanceId === excludeId) return false;
      if (tested.has(collider.instanceId)) return false;
      tested.add(collider.instanceId);
      const hit = raycastAabb(eye, dir, collider.box, dist);
      return hit !== null && hit < dist - 0.5;
    };
    for (const collider of this.huge) {
      if (blockedBy(collider)) return true;
    }
    // Marching sel sepanjang sinar (langkah setengah sel).
    const steps = Math.max(1, Math.ceil(dist / (this.cellSize / 2)));
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * dist;
      const x = Math.floor((origin[0] + dir.x * t) / this.cellSize);
      const y = Math.floor((origin[1] + dir.y * t) / this.cellSize);
      const z = Math.floor((origin[2] + dir.z * t) / this.cellSize);
      const list = this.cells.get(`${x},${y},${z}`);
      if (!list) continue;
      for (const collider of list) {
        if (blockedBy(collider)) return true;
      }
    }
    return false;
  }
}
