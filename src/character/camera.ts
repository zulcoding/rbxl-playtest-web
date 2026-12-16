import {
  effectiveTransparency, expand, vec3,
  type Aabb, type Collider, type Vec3,
} from './aabb';

/**
 * Third-person orbit camera (T05, V10 ADR-0029): drag orbit
 * with pitch clamp, scroll zoom to 128 (Roblox default), and
 * occlusion pullback against camera occluders (CanQuery +
 * CanCollide/solid-visual AABBs, expanded by camera radius).
 * Pure math (no THREE) so pullback is unit-testable deterministically.
 *
 * Pullback: raycast target -> desired camera position; allowed
 * distance = hit - epsilon with an anti-collapse floor capped
 * at the occluder's entry face (center never penetrates);
 * occluders containing the target, or already behind it
 * (camera moving away), are ignored. Distance shrinks
 * instantly and releases smoothly (no flicker when sliding
 * along a wall edge).
 */

export const CAMERA_MIN_DISTANCE = 1.0;
export const CAMERA_EPSILON = 0.25;
export const CAMERA_MIN_ZOOM = 4;
/** V10: default Roblox CameraMaxZoomDistance (128 stud) — zoom
 *  maks lama 30 membuat overview/aerial TMII & Desa tidak
 *  setara PC (ss-compare P1). */
export const CAMERA_MAX_ZOOM = 128;
/** Radius kamera untuk occlusion: AABB occluder diperluas
 *  sebesar ini supaya near-plane/sudut frustum tidak mengiris
 *  tepi atap walau sinar tengah lolos. */
export const CAMERA_RADIUS = 0.35;

/**
 * Part yang menghalangi kamera (V10): CanQuery=false tidak
 * pernah (paritas raycast Roblox). Sisanya menghalangi bila
 * CanCollide ATAU solid visual (transparansi efektif < 0.9,
 * termasuk LocalTransparencyModifier fade lokal) — atap
 * warung Mancing CanCollide=false tapi solid, dulu kamera
 * masuk atap karena hanya CanCollide yang dicek. Dekorasi
 * transparan CanCollide=false tidak menarik kamera.
 */
export function isCameraOccluder(collider: Collider): boolean {
  // Salinan client di-Destroy / di-Parent keluar Workspace
  // lokal (Dot PR76 loop2 P2): tidak ada visual yang
  // menghalangi kamera, walau collider fisik server tetap
  // solid untuk avatar.
  if (collider.clientVisualHidden) return false;
  if (collider.canQuery === false) return false;
  if (collider.canCollide) return true;
  if (effectiveTransparency(collider) >= 0.9) return false;
  // Dekorasi tipis non-CanCollide (umbul-umbul 0.16 stud di
  // warung Mancing) tidak menarik kamera ke <1 stud; atap
  // 1.2 stud tetap menghalangi. Dinding tipis CanCollide
  // tetap occluder (di atas).
  const { min, max } = collider.box;
  const dx = max.x - min.x, dy = max.y - min.y, dz = max.z - min.z;
  if (Math.min(dx, dy, dz) < 0.25) return false;
  // Ornamen kecil non-CanCollide (tudung lampu 1.8 stud di
  // spawn Desa) tidak menarik kamera overview 128 -> 4 stud.
  return Math.hypot(dx, dy, dz) >= 4;
}

/**
 * Interval sinar vs AABB (slab, tanpa clamp ke 0): enter < 0 <
 * exit = origin di dalam box. Dibutuhkan untuk membedakan
 * target yang masuk occluder dari yang keluar/menjauh —
 * raycastAabb mengembalikan 0 untuk keduanya (Dot PR48).
 */
function rayAabbInterval(
  origin: Vec3, dir: Vec3, box: Aabb,
): { enter: number; exit: number } | null {
  let enter = -Infinity;
  let exit = Infinity;
  for (const axis of ['x', 'y', 'z'] as const) {
    const o = origin[axis];
    const d = dir[axis];
    if (Math.abs(d) < 1e-9) {
      if (o < box.min[axis] || o > box.max[axis]) return null;
      continue;
    }
    let t1 = (box.min[axis] - o) / d;
    let t2 = (box.max[axis] - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    enter = Math.max(enter, t1);
    exit = Math.min(exit, t2);
    if (enter > exit) return null;
  }
  return { enter, exit };
}

export const CAMERA_MIN_PITCH = -0.35;
export const CAMERA_MAX_PITCH = 1.35;

export class ThirdPersonCamera {
  yaw = 0;
  pitch = 0.35;
  /** Desired zoom distance (scroll), before collision pullback. */
  distance = 14;
  /** Actual distance after pullback/smoothing. */
  currentDistance = 14;
  /** Eye target height above avatar center. */
  targetHeight = 1.5;
  /** P1 camera feel: smoothed follow target (Roblox-like lag
   *  instead of rigid lock); null until first update / teleport. */
  private smoothedTarget: Vec3 | null = null;
  /** P1 zoom smoothing state (desired distance eased). */
  private smoothedZoom: number | null = null;

  orbit(dYaw: number, dPitch: number): void {
    this.yaw += dYaw;
    this.pitch = Math.max(CAMERA_MIN_PITCH, Math.min(CAMERA_MAX_PITCH, this.pitch + dPitch));
  }

  zoom(deltaY: number): void {
    const factor = Math.exp(deltaY * 0.001);
    this.distance = Math.max(CAMERA_MIN_ZOOM, Math.min(CAMERA_MAX_ZOOM, this.distance * factor));
  }

  targetFor(avatarPosition: Vec3): Vec3 {
    return vec3(avatarPosition.x, avatarPosition.y + this.targetHeight, avatarPosition.z);
  }

  /** Unit vector from target toward the desired camera position. */
  backDirection(): Vec3 {
    const cp = Math.cos(this.pitch);
    return vec3(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
  }

  /** Collision-limited distance for this frame (no smoothing). */
  allowedDistance(target: Vec3, colliders: readonly Collider[]): number {
    const dir = this.backDirection();
    let nearest: number | null = null;
    // Batas keras muka masuk box asli: pusat kamera tidak
    // pernah masuk occluder, floor anti-runtuh pun tidak.
    let entryCap: number | null = null;
    for (const collider of colliders) {
      if (!isCameraOccluder(collider)) continue;
      const { box } = collider;
      const expanded = rayAabbInterval(
        target, dir, expand(box, CAMERA_RADIUS));
      if (!expanded || expanded.exit <= 0) continue;
      const raw = rayAabbInterval(target, dir, box);
      if (raw) {
        // Target di dalam AABB asli (arch/sign over-bounded di
        // atas kepala, plaza Desa): kamera sudah di dalam
        // volume itu; menarik ke nol tidak menolong — abaikan
        // occluder ini, occluder berikutnya yang menentukan.
        if (raw.enter < 0 && raw.exit > 0) continue;
        // Box asli sudah dilewati / kamera bergerak menjauh:
        // jalur ke depan kosong walau target masih di dalam
        // AABB diperluas (dinding 0.2 stud di belakang target
        // dulu menarik distance ke floor 0.35 — Dot PR48).
        if (raw.exit <= 0) continue;
        // Muka masuk di depan: batasi di muka itu. Ini juga
        // menutup target di dalam AABB diperluas tapi di luar
        // box asli (dinding z[0.2,0.8], target z=0): hit
        // expanded 0 + floor 0.35 dulu menaruh pusat kamera
        // 0.15 di dalam dinding.
        if (raw.enter >= 0) {
          const cap = Math.max(0, raw.enter - 1e-6);
          if (entryCap === null || cap < entryCap) entryCap = cap;
        }
      }
      // Hit expanded hanya bila target di luar AABB diperluas;
      // di dalam (enter < 0) yang menentukan entryCap di atas
      // (masuk) atau tidak ada batas sama sekali (keluar/
      // sejajar di samping dinding, pusat tidak masuk box).
      if (expanded.enter >= 0 && expanded.enter <= this.distance
        && (nearest === null || expanded.enter < nearest)) {
        nearest = expanded.enter;
      }
    }
    const cap = entryCap === null
      ? this.distance
      : Math.min(entryCap, this.distance);
    if (nearest === null) return cap;
    const pulled = nearest - CAMERA_EPSILON;
    // Floor anti-runtuh (ss-compare: jangan <1 kecuali
    // benar-benar terjepit): floor 1 stud, tapi tidak pernah
    // menembus muka occluder — dinding 1 stud di belakang
    // target memberi floor ~0.55 (avatar fade jarak dekat),
    // bukan 0.05 di dalam kepala dan bukan penetrasi.
    const floor = Math.min(
      CAMERA_MIN_DISTANCE, Math.max(0.35, nearest - 0.1));
    return Math.min(cap, Math.max(
      Math.min(floor, this.distance),
      Math.min(pulled, this.distance),
    ));
  }

  /**
   * Advance smoothing and return the camera position. Pull-in is
   * instant; release eases out at ~8/s exponential.
   */
  update(avatarPosition: Vec3, colliders: readonly Collider[], dt: number): Vec3 {
    const rawTarget = this.targetFor(avatarPosition);
    // Follow smoothing ~12/s; teleport-sized jumps snap instantly
    // so respawn/teleport never leaves the camera behind.
    if (!this.smoothedTarget ||
        Math.hypot(
          rawTarget.x - this.smoothedTarget.x,
          rawTarget.y - this.smoothedTarget.y,
          rawTarget.z - this.smoothedTarget.z,
        ) > 30) {
      this.smoothedTarget = { ...rawTarget };
    } else {
      const k = 1 - Math.exp(-12 * Math.max(dt, 0));
      this.smoothedTarget.x += (rawTarget.x - this.smoothedTarget.x) * k;
      this.smoothedTarget.y += (rawTarget.y - this.smoothedTarget.y) * k;
      this.smoothedTarget.z += (rawTarget.z - this.smoothedTarget.z) * k;
    }
    const target = this.smoothedTarget;
    // Zoom eases toward desired; pullback still wins instantly.
    if (this.smoothedZoom === null) this.smoothedZoom = this.distance;
    const zk = 1 - Math.exp(-10 * Math.max(dt, 0));
    this.smoothedZoom += (this.distance - this.smoothedZoom) * zk;
    if (Math.abs(this.distance - this.smoothedZoom) < 1e-4) {
      this.smoothedZoom = this.distance;
    }
    const desired = this.distance;
    this.distance = this.smoothedZoom;
    const allowed = this.allowedDistance(target, colliders);
    this.distance = desired;
    if (allowed < this.currentDistance) {
      this.currentDistance = allowed;
    } else {
      const k = 1 - Math.exp(-8 * Math.max(dt, 0));
      this.currentDistance += (allowed - this.currentDistance) * k;
      if (allowed - this.currentDistance < 1e-4) this.currentDistance = allowed;
    }
    const dir = this.backDirection();
    return vec3(
      target.x + dir.x * this.currentDistance,
      target.y + dir.y * this.currentDistance,
      target.z + dir.z * this.currentDistance,
    );
  }
}
