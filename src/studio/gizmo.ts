import type { BundleInstance } from '../bundle/validateBundle';

/**
 * S2 gizmo + UI layout math murni (issue #22). Tanpa DOM/Three:
 * transform bundle (CFrame row-major + Size) <-> quaternion,
 * snap deterministik, dan drag UDim2 yang mempertahankan
 * komponen scale (offset saja yang berubah, seperti editor
 * Roblox menggeser kotak tanpa mengubah skala relatifnya).
 */

export type GizmoMode = 'translate' | 'rotate' | 'scale';
export type Vec3Tuple = [number, number, number];
export type UDim2Tuple = [number, number, number, number];

export interface PartTransform {
  position: Vec3Tuple;
  /** Rotasi CFrame row-major 3x3 (9 angka), seperti bundle. */
  rotation: number[];
  size: Vec3Tuple;
}

export interface SnapConfig {
  enabled: boolean;
  move: number;
  rotateDegrees: number;
  scale: number;
  guiPixels: number;
}

export const DEFAULT_SNAP: SnapConfig = {
  enabled: true,
  move: 1,
  rotateDegrees: 15,
  scale: 0.5,
  guiPixels: 4,
};

/** Kelas part yang bisa digizmo (punya CFrame + Size di bundle). */
export const TRANSFORMABLE_CLASSES = new Set([
  'Part', 'WedgePart', 'CornerWedgePart', 'TrussPart', 'MeshPart',
  'SpawnLocation', 'UnionOperation', 'NegateOperation',
  'IntersectOperation', 'Seat', 'VehicleSeat',
]);

export const GUI_OBJECT_CLASSES = new Set([
  'Frame', 'TextLabel', 'TextButton', 'TextBox', 'ImageLabel',
  'ImageButton', 'ScrollingFrame', 'CanvasGroup', 'ViewportFrame',
]);

const finite3 = (v: unknown): v is Vec3Tuple =>
  Array.isArray(v) && v.length === 3
  && v.every((n) => typeof n === 'number' && Number.isFinite(n));

export function readPartTransform(
  inst: BundleInstance | null | undefined,
): PartTransform | null {
  if (!inst || !TRANSFORMABLE_CLASSES.has(inst.className)) return null;
  const cf = inst.properties?.CFrame as
    { $type?: string; value?: { position?: unknown; rotation?: unknown } }
    | undefined;
  const size = inst.properties?.Size as
    { $type?: string; value?: unknown } | undefined;
  if (cf?.$type !== 'CFrame' || !finite3(cf.value?.position)) return null;
  const rotation = cf.value?.rotation;
  if (!Array.isArray(rotation) || rotation.length !== 9
    || !rotation.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return null;
  }
  if (size?.$type !== 'Vector3' || !finite3(size.value)) return null;
  return {
    position: [...cf.value.position] as Vec3Tuple,
    rotation: [...rotation] as number[],
    size: [...size.value] as Vec3Tuple,
  };
}

export function snapValue(value: number, step: number): number {
  if (!Number.isFinite(value)) throw new Error('nilai snap bukan angka');
  if (!(step > 0)) return value;
  // Hindari -0 dan drift biner (0.30000000004) di bundle.
  const snapped = Math.round(value / step) * step;
  return Math.round(snapped * 1e6) / 1e6 + 0;
}

/**
 * Snap MODE-AWARE (fix Dot PR#38 loop1): hanya properti mode
 * aktif yang berubah — translate hanya posisi, rotate hanya
 * rotasi (snap sudut dikerjakan TransformControls.rotationSnap,
 * quaternion ternormalisasi -> matriks ortonormal), scale hanya
 * ukuran. Properti lain disalin PERSIS dari `base` (transform
 * part sebelum drag): memindah part tidak mengubah dimensinya,
 * memutar/menskala tidak menggeser posisinya, walau nilai
 * authored tidak kelipatan snap. Ukuran minimum 0.05 stud dan
 * selalu positif: skala gizmo melewati nol tidak membalik part
 * (bentuk tetap sama, hanya ukurannya).
 */
export function snapTransform(
  transform: PartTransform, snap: SnapConfig,
  mode: GizmoMode, base: PartTransform = transform,
): PartTransform {
  const all = [...transform.position, ...transform.rotation,
    ...transform.size, ...base.position, ...base.rotation,
    ...base.size];
  if (!all.every((n) => Number.isFinite(n))) {
    throw new Error('transform gizmo mengandung angka tidak valid');
  }
  if (mode === 'translate') {
    return {
      position: snap.enabled
        ? transform.position.map(
          (n) => snapValue(n, snap.move)) as Vec3Tuple
        : [...transform.position] as Vec3Tuple,
      rotation: [...base.rotation],
      size: [...base.size] as Vec3Tuple,
    };
  }
  if (mode === 'rotate') {
    return {
      position: [...base.position] as Vec3Tuple,
      rotation: [...transform.rotation],
      size: [...base.size] as Vec3Tuple,
    };
  }
  return {
    position: [...base.position] as Vec3Tuple,
    rotation: [...base.rotation],
    size: transform.size.map((n) => {
      const v = snap.enabled ? snapValue(Math.abs(n), snap.scale)
        : Math.abs(n);
      return Math.max(0.05, Math.round(v * 1e6) / 1e6);
    }) as Vec3Tuple,
  };
}

/** Matriks rotasi row-major -> quaternion [x,y,z,w] ternormalisasi. */
export function matrixToQuaternion(
  r: readonly number[],
): [number, number, number, number] {
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = r as number[];
  const trace = r00! + r11! + r22!;
  let x: number; let y: number; let z: number; let w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s; x = (r21! - r12!) / s;
    y = (r02! - r20!) / s; z = (r10! - r01!) / s;
  } else if (r00! > r11! && r00! > r22!) {
    const s = Math.sqrt(1 + r00! - r11! - r22!) * 2;
    w = (r21! - r12!) / s; x = 0.25 * s;
    y = (r01! + r10!) / s; z = (r02! + r20!) / s;
  } else if (r11! > r22!) {
    const s = Math.sqrt(1 + r11! - r00! - r22!) * 2;
    w = (r02! - r20!) / s; x = (r01! + r10!) / s;
    y = 0.25 * s; z = (r12! + r21!) / s;
  } else {
    const s = Math.sqrt(1 + r22! - r00! - r11!) * 2;
    w = (r10! - r01!) / s; x = (r02! + r20!) / s;
    y = (r12! + r21!) / s; z = 0.25 * s;
  }
  const len = Math.hypot(x, y, z, w) || 1;
  return [x / len, y / len, z / len, w / len];
}

/** Quaternion [x,y,z,w] -> matriks rotasi row-major ortonormal. */
export function quaternionToMatrix(
  q: readonly [number, number, number, number],
): number[] {
  const len = Math.hypot(...q);
  if (!(len > 0) || !Number.isFinite(len)) {
    throw new Error('quaternion gizmo tidak valid');
  }
  const [x, y, z, w] = q.map((n) => n / len) as
    [number, number, number, number];
  const xx = x * x; const yy = y * y; const zz = z * z;
  const xy = x * y; const xz = x * z; const yz = y * z;
  const wx = w * x; const wy = w * y; const wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy),
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy),
  ].map((n) => Math.round(n * 1e9) / 1e9 + 0);
}

export function readUDim2(
  inst: BundleInstance, key: 'Position' | 'Size',
): UDim2Tuple | null {
  const v = inst.properties?.[key] as
    { $type?: string; value?: unknown } | undefined;
  if (v?.$type !== 'UDim2' || !Array.isArray(v.value)
    || v.value.length !== 4
    || !v.value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return null;
  }
  return [...v.value] as UDim2Tuple;
}

export function readAnchor(inst: BundleInstance): [number, number] {
  const v = inst.properties?.AnchorPoint as
    { $type?: string; value?: unknown } | undefined;
  if (v?.$type === 'Vector2' && Array.isArray(v.value)
    && v.value.length === 2
    && v.value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return [v.value[0] as number, v.value[1] as number];
  }
  return [0, 0];
}

/**
 * Drag kotak UI: 'move' menggeser offset Position; 'resize'
 * mengubah offset Size dan mengompensasi Position sebesar
 * anchor*delta supaya tepi kiri-atas kotak tidak meloncat
 * (AnchorPoint Roblox). Komponen scale tidak pernah berubah.
 * Snap piksel diterapkan ke delta, bukan ke nilai absolut,
 * jadi kotak scale-based tidak drift dari posisi authored-nya.
 */
export function applyGuiDrag(
  position: UDim2Tuple,
  size: UDim2Tuple,
  anchor: readonly [number, number],
  dx: number,
  dy: number,
  mode: 'move' | 'resize',
  snapPixels: number,
): { position: UDim2Tuple; size: UDim2Tuple } {
  if (![dx, dy, ...position, ...size, ...anchor]
    .every((n) => Number.isFinite(n))) {
    throw new Error('drag UI mengandung angka tidak valid');
  }
  const sx = snapPixels > 0 ? snapValue(dx, snapPixels) : dx;
  const sy = snapPixels > 0 ? snapValue(dy, snapPixels) : dy;
  if (mode === 'move') {
    return {
      position: [position[0], position[1] + sx,
        position[2], position[3] + sy],
      size: [...size] as UDim2Tuple,
    };
  }
  // Ukuran piksel minimum 8 bila scale 0 (kotak tidak hilang);
  // bila scale > 0 offset boleh negatif seperti authored Roblox.
  const nextSize: UDim2Tuple = [
    size[0], size[0] === 0 ? Math.max(8, size[1] + sx) : size[1] + sx,
    size[2], size[2] === 0 ? Math.max(8, size[3] + sy) : size[3] + sy,
  ];
  const actualDx = nextSize[1] - size[1];
  const actualDy = nextSize[3] - size[3];
  return {
    position: [
      position[0], position[1] + anchor[0] * actualDx,
      position[2], position[3] + anchor[1] * actualDy,
    ],
    size: nextSize,
  };
}

export type GuiDragEventType =
  'pointermove' | 'pointerup' | 'pointercancel'
  | 'lostpointercapture';
export type GuiDragAction = 'move' | 'commit' | 'cancel' | 'ignore';

/**
 * Kepemilikan pointer satu drag editor UI (Dot PR#38 loop 2):
 * hanya pointer yang memulai drag boleh menggerakkan, commit,
 * atau cancel transaksi. Event pointer lain (sentuhan kedua)
 * selalu 'ignore' — tidak memutasi dan tidak mengakhiri drag.
 * Sesudah commit/cancel/abort sesi selesai permanen.
 */
export class GuiPointerDrag {
  private finished = false;

  constructor(readonly pointerId: number) {}

  get active(): boolean {
    return !this.finished;
  }

  handle(type: GuiDragEventType, pointerId: number): GuiDragAction {
    if (this.finished || pointerId !== this.pointerId) return 'ignore';
    if (type === 'pointermove') return 'move';
    this.finished = true;
    return type === 'pointerup' ? 'commit' : 'cancel';
  }

  /** setPointerCapture gagal: rollback sekali, lalu selesai. */
  abort(): boolean {
    if (this.finished) return false;
    this.finished = true;
    return true;
  }
}

/** Instance ini GuiObject di bawah ScreenGui (bisa di-layout)? */
export function isGuiLayoutTarget(
  instances: readonly BundleInstance[], id: string,
): boolean {
  const byId = new Map(instances.map((i) => [i.id, i]));
  let cur = byId.get(id);
  if (!cur || !GUI_OBJECT_CLASSES.has(cur.className)) return false;
  while (cur?.parentId) {
    cur = byId.get(cur.parentId);
    if (cur?.className === 'ScreenGui') return true;
  }
  return false;
}
