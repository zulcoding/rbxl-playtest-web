import type { PlaytestBundle } from '../bundle/validateBundle';
import type { Collider, Vec3 } from './aabb';
import { vec3 } from './aabb';
import { CharacterController, FIXED_DT } from './controller';

/**
 * Humanoid:MoveTo host simulation (T10, ADR-0010).
 *
 * Luau only records intent (MoveRequest queue in datamodel.luau);
 * the host simulates straight-line flat movement with the same
 * AABB physics as the player: an NPC body is a CharacterController
 * (gravity, axis-separated collision, facing turn, grounded) whose
 * input each fixed step points at the target. Speed is clamped to
 * remaining-distance/dt so the body never overshoots the target;
 * zero distance arrives immediately without NaN direction.
 *
 * Blocked NPCs simply stop against the wall (collision) and the
 * bridge fires MoveToFinished(false) at the 8 s Roblox timeout.
 * Own model parts are excluded from the collider set (an NPC must
 * not collide with itself); other NPCs/players' world parts still
 * collide. NPC Touched events are discarded (player-only Touched
 * in v1, recorded in ADR-0010).
 */

export const MOVE_TO_TIMEOUT = 8;

const EMPTY_BUNDLE = {
  schemaVersion: 1,
  meta: { gameName: 'npc', exportedAt: '', exporterVersion: '' },
  instances: [],
  scripts: [],
  assets: [],
} as unknown as PlaytestBundle;

export class NpcMover {
  readonly controller: CharacterController;
  /** Seconds spent on the current MoveTo (timeout accounting). */
  elapsed = 0;

  constructor(position: Vec3, public facingYaw = 0) {
    this.controller = new CharacterController(EMPTY_BUNDLE, []);
    this.controller.position = { ...position };
    this.controller.facingYaw = facingYaw;
    // NPCs never respawn to the player spawn: falling out of the
    // world just keeps falling until the MoveTo timeout.
    (this.controller as { killY: number }).killY = -Infinity;
  }

  get position(): Vec3 {
    return this.controller.position;
  }

  /**
   * One fixed step toward target (XZ only; Y is gravity/ground).
   * Returns true when arrived (horizontal distance ~0 after the
   * clamped step). `colliders` is the live world set; `excludeIds`
   * are the NPC's own model parts.
   */
  stepFixed(
    target: Vec3,
    walkSpeed: number,
    colliders: readonly Collider[],
    excludeIds: ReadonlySet<string>,
  ): boolean {
    const body = this.controller;
    (body as { colliders: Collider[] }).colliders =
      colliders.filter((c) => !excludeIds.has(c.instanceId));
    const dx = target.x - body.position.x;
    const dz = target.z - body.position.z;
    const dist = Math.hypot(dx, dz);
    this.elapsed += FIXED_DT;
    if (dist <= 1e-6) {
      // Zero distance: settle gravity, arrive, no NaN direction.
      body.walkSpeed = 0;
      body.step({ forward: 0, right: 0, jump: false, yaw: 0 }, FIXED_DT);
      body.drainTouchEvents();
      this.facingYaw = body.facingYaw;
      return true;
    }
    // Clamp speed so this step lands exactly on the target at most.
    body.walkSpeed = Math.max(
      0, Math.min(walkSpeed, dist / FIXED_DT),
    );
    const yaw = Math.atan2(-dx, -dz);
    body.step({ forward: 1, right: 0, jump: false, yaw }, FIXED_DT);
    body.drainTouchEvents();
    this.facingYaw = body.facingYaw;
    const remaining = Math.hypot(
      target.x - body.position.x, target.z - body.position.z,
    );
    return remaining <= 1e-4;
  }
}

/** Horizontal distance helper shared by bridge/player auto-move. */
export function horizontalDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

export { vec3 };
