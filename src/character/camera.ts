import { raycastAabb, vec3, type Collider, type Vec3 } from './aabb';

/**
 * Third-person orbit camera (T05): drag orbit with pitch clamp,
 * scroll zoom, and collision pullback against CanCollide AABBs.
 * Pure math (no THREE) so pullback is unit-testable deterministically.
 *
 * Pullback: raycast target -> desired camera position; allowed
 * distance = hit - epsilon, floored at minDistance unless the wall
 * is closer than that (no-penetration wins over minDistance).
 * Distance shrinks instantly (never penetrates) and releases
 * smoothly (no flicker when sliding along a wall edge).
 */

export const CAMERA_MIN_DISTANCE = 1.0;
export const CAMERA_EPSILON = 0.25;
export const CAMERA_MIN_ZOOM = 4;
export const CAMERA_MAX_ZOOM = 30;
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
    for (const collider of colliders) {
      if (!collider.canCollide) continue;
      const hit = raycastAabb(target, dir, collider.box, this.distance);
      if (hit !== null && (nearest === null || hit < nearest)) nearest = hit;
    }
    if (nearest === null) return this.distance;
    const pulled = nearest - CAMERA_EPSILON;
    // minDistance floor, but never penetrate: if the wall itself is
    // closer than minDistance + epsilon, epsilon wins.
    return Math.max(0.05, Math.min(CAMERA_MIN_DISTANCE, pulled), Math.min(pulled, this.distance));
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
