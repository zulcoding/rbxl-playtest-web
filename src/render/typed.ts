import * as THREE from 'three';
import type { BundleInstance } from '../bundle/validateBundle';

/** Readers for bundle typed values ({$type, value} — schema v1). */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function prop(inst: BundleInstance, name: string): unknown {
  return inst.properties?.[name];
}

export function getVector3(inst: BundleInstance, name: string): THREE.Vector3 | null {
  const v = prop(inst, name);
  if (isRecord(v) && v.$type === 'Vector3' && Array.isArray(v.value) && v.value.length === 3) {
    const [x, y, z] = v.value as number[];
    if ([x, y, z].every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return new THREE.Vector3(x, y, z);
    }
  }
  return null;
}

export function getColor3(inst: BundleInstance, name: string): THREE.Color | null {
  const v = prop(inst, name);
  if (isRecord(v) && v.$type === 'Color3' && Array.isArray(v.value) && v.value.length === 3) {
    const [r, g, b] = v.value as number[];
    if ([r, g, b].every((n) => typeof n === 'number' && Number.isFinite(n))) {
      // Bundle Color3 is sRGB-ish 0..1 as authored; THREE.ColorManagement
      // (default on) treats setRGB components as working-space unless told.
      return new THREE.Color().setRGB(r!, g!, b!, THREE.SRGBColorSpace);
    }
  }
  return null;
}

export function getEnumName(inst: BundleInstance, name: string): string | null {
  const v = prop(inst, name);
  if (isRecord(v) && v.$type === 'Enum' && isRecord(v.value) && typeof v.value.name === 'string') {
    return v.value.name;
  }
  return null;
}

export function getNumber(inst: BundleInstance, name: string): number | null {
  const v = prop(inst, name);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function getBoolean(inst: BundleInstance, name: string): boolean | null {
  const v = prop(inst, name);
  return typeof v === 'boolean' ? v : null;
}

export function getString(inst: BundleInstance, name: string): string | null {
  const v = prop(inst, name);
  return typeof v === 'string' ? v : null;
}

export function getBrickColorNumber(inst: BundleInstance, name: string): number | null {
  const v = prop(inst, name);
  if (isRecord(v) && v.$type === 'BrickColor' && typeof v.value === 'number') return v.value;
  return null;
}

export interface CFrameValue {
  position: [number, number, number];
  /** Row-major rotation r00,r01,r02,r10,... as CFrame:GetComponents(). */
  rotation: number[];
}

export function getCFrame(inst: BundleInstance, name = 'CFrame'): CFrameValue | null {
  const v = prop(inst, name);
  if (!isRecord(v) || v.$type !== 'CFrame' || !isRecord(v.value)) return null;
  const pos = v.value.position;
  const rot = v.value.rotation;
  if (!Array.isArray(pos) || pos.length !== 3 || !Array.isArray(rot) || rot.length !== 9) return null;
  if (![...pos, ...rot].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return { position: pos as [number, number, number], rotation: rot as number[] };
}

/**
 * Roblox CFrame -> THREE.Matrix4.
 *
 * Both spaces are right-handed, Y-up, forward = -Z (Roblox LookVector is
 * local -Z; Three cameras/objects likewise), so this is a direct mapping
 * with NO axis flip. GetComponents() rotation is row-major
 * (r00 r01 r02 / r10 r11 r12 / r20 r21 r22); its COLUMNS are the local
 * axes in world space (Right=(r00,r10,r20), Up=(r01,r11,r21),
 * Back=(r02,r12,r22)). Matrix4.set() takes row-major arguments, so the
 * 9 values go in unchanged order with position in the last column.
 */
export function cframeToMatrix4(cf: CFrameValue): THREE.Matrix4 {
  const r = cf.rotation;
  const [px, py, pz] = cf.position;
  return new THREE.Matrix4().set(
    r[0]!, r[1]!, r[2]!, px,
    r[3]!, r[4]!, r[5]!, py,
    r[6]!, r[7]!, r[8]!, pz,
    0, 0, 0, 1,
  );
}
