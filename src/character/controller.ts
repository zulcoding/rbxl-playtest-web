import type { PlaytestBundle } from '../bundle/validateBundle';
import { getBoolean } from '../render/typed';
import {
  avatarBox, colliderBounds, collidersFromBundle, expand, overlaps,
  terrainFromBundle, terrainHeightAt, terrainSupportPoint, vec3,
  wedgeSurfaceY, type Aabb, type Collider, type TerrainHeightfield,
  type Vec3,
} from './aabb';

/**
 * Character controller (T05+T06): procedural block avatar physics on
 * static world AABBs. Pure TypeScript, no THREE, fixed 60 Hz steps —
 * the same input script always produces the same trajectory, which is
 * what the gate tests assert.
 *
 * Roblox constants: Gravity 196.2 studs/s^2, WalkSpeed 16 studs/s,
 * JumpHeight 7.2 studs -> jump velocity sqrt(2*g*h) ~= 53.15 studs/s.
 * Resolution is axis-separated Y first, then X, then Z (Gemini Neon
 * gate). P1 (ADR-0014): step-up assist, wedge slope ground snap,
 * coyote time + jump buffer — movement feel closer to Roblox
 * Humanoid while colliders stay AABB (wedge surface excepted).
 */

export const GRAVITY = 196.2;
export const WALK_SPEED = 16;
export const JUMP_HEIGHT = 7.2;
export const JUMP_VELOCITY = Math.sqrt(2 * GRAVITY * JUMP_HEIGHT);
export const FIXED_DT = 1 / 60;
/** Frame dt clamp: a 250-500 ms hitch advances at most this much sim
 *  time (slow-motion under lag) so fixed steps never tunnel. */
export const MAX_FRAME_DT = 0.1;
/** Terminal fall speed; per-step travel 2.5 studs < avatar height +
 *  thinnest realistic floor, so overlap resolution cannot skip past. */
export const MAX_FALL_SPEED = 150;
export const AVATAR_SIZE: Vec3 = vec3(2, 5, 2);
export const AVATAR_HALF: Vec3 = vec3(AVATAR_SIZE.x / 2, AVATAR_SIZE.y / 2, AVATAR_SIZE.z / 2);
/** Touched hysteresis: enter on slight contact, exit only after a
 *  clear separation — standing on an edge cannot flicker events. */
export const TOUCH_ENTER_EPS = 0.02;
export const TOUCH_EXIT_EPS = 0.12;
/** P1 step-up: 1-stud stairs climb without jump; a 1.5-stud pad
 *  still blocks (no bypassing low barriers taller than a step). */
export const STEP_UP_HEIGHT = 1.25;
/** P1 coyote: jump still fires this long after leaving ground. */
export const COYOTE_TIME = 0.1;
/** P1 jump buffer: a press this long before landing fires on land. */
export const JUMP_BUFFER_TIME = 0.12;

/**
 * Pulsa lompat diskret yang ditangkap satu frame input
 * (Dot PR85 loop4): `pending` hanya mengintip (cancel
 * pemilik/blur sebelum tick membuatnya false), `consume()`
 * dipanggil tepat di fixed step pertama yang benar-benar
 * jalan dan mengembalikan true paling banyak sekali untuk
 * semua pulsa yang tertangkap frame itu (coalesce satu
 * lompat per tick). Frame tanpa step (dt kecil, frame
 * async terbuang) tidak mengonsumsi apa pun.
 */
export interface JumpPulseCapture {
  readonly pending: boolean;
  /** canJump = grounded/coyote di awal step ini. */
  consume(canJump?: boolean): boolean;
  /**
   * Press segar yang disampaikan tick ini sebagai level
   * ditahan (identitas press baru walau level agregat
   * tidak pernah turun antar-press): mempersenjatai jump
   * buffer seperti pulsa. Dibaca sesudah consume().
   */
  readonly edge?: boolean;
}

export interface CharacterInput {
  /** -1..1, +1 = forward (away from camera). */
  forward: number;
  /** -1..1, +1 = right. */
  right: number;
  /**
   * Level jump ditahan yang SUDAH disetujui CAS
   * (ButtonA Pass ter-ack poll / Space ack Pass untuk
   * press yang sama, Dot PR85 88 P2-1). Produsen input
   * tidak boleh memasukkan tombol fisik yang ack-nya
   * belum Pass: controller takeoff dari level ini, jadi
   * level belum ter-ack = lompat sebelum keputusan Sink.
   */
  jump: boolean;
  /**
   * Rising edge level disetujui ini mempersenjatai
   * buffer. Produsen renderer kini membuat jump seluruhnya
   * disetujui, jadi jumpApproved = jump; field dipertahankan
   * untuk kontrak buffer + input lama/tes (default = jump).
   */
  jumpApproved?: boolean;
  /** Pulsa diskret Begin+End sebelum tick; lihat di atas. */
  jumpPulse?: JumpPulseCapture;
  /** Camera yaw (rad). 0 = camera behind at +Z, forward = -Z. */
  yaw: number;
}

export const IDLE_INPUT: CharacterInput = { forward: 0, right: 0, jump: false, yaw: 0 };

export type TouchPhase = 'Touched' | 'TouchEnded';
export interface TouchEvent {
  phase: TouchPhase;
  instanceId: string;
  name: string;
}

export interface SpawnInfo {
  position: Vec3;
  /** SpawnLocation instance id, or null for the deterministic fallback. */
  instanceId: string | null;
  fallback: boolean;
}

/**
 * Spawn selection: first SpawnLocation (sorted by id, deterministic)
 * with Enabled (default true) and Neutral true. Spawn center sits on
 * the part's top surface + half avatar height, then lifts clear of
 * overlapping solid boxes. Fallback is already above all collider bounds.
 */
export function findSpawn(
  bundle: PlaytestBundle, colliders: readonly Collider[],
  terrain: TerrainHeightfield | null = terrainFromBundle(bundle),
): SpawnInfo {
  const byId = new Map(colliders.map((c) => [c.instanceId, c]));
  const candidates = bundle.instances
    .filter((i) => i.className === 'SpawnLocation')
    .filter((i) => (getBoolean(i, 'Enabled') ?? true) && (getBoolean(i, 'Neutral') ?? true))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const inst of candidates) {
    const collider = byId.get(inst.id);
    if (!collider) continue;
    const { min, max } = collider.box;
    const position = vec3((min.x + max.x) / 2, max.y + AVATAR_HALF.y, (min.z + max.z) / 2);
    // Each lift clears at least one collider for good: touching its top
    // face is not an overlap, and all subsequent lifts only move up.
    const liftClearOfColliders = () => {
      for (let i = 0; i <= colliders.length; i++) {
        const box = avatarBox(position, AVATAR_HALF);
        let top = -Infinity;
        for (const solid of colliders) {
          // A wedge AABB can intersect an avatar correctly standing on its
          // slope. Leave all wedges to slope snap, even if above the feet.
          if (solid.canCollide && !solid.wedge && overlaps(box, solid.box)) {
            top = Math.max(top, solid.box.max.y);
          }
        }
        if (top === -Infinity) break;
        position.y = top + AVATAR_HALF.y;
      }
    };
    liftClearOfColliders();
    // Terrain di atas SpawnLocation (spawn tertanam di bukit):
    // angkat ke permukaan terrain supaya tidak spawn di dalam
    // tanah, lalu cek clearance part lagi — lift terrain bisa
    // memasukkan avatar ke platform di atasnya (review Sol).
    if (terrain) {
      const groundY = terrainHeightAt(terrain, position.x, position.z);
      if (groundY !== null && groundY > position.y - AVATAR_HALF.y) {
        position.y = groundY + AVATAR_HALF.y;
        liftClearOfColliders();
      }
    }
    return {
      position,
      instanceId: inst.id,
      fallback: false,
    };
  }
  const bounds = colliderBounds(colliders);
  if (bounds || terrain) {
    const minX = Math.min(bounds?.min.x ?? Infinity, terrain?.minX ?? Infinity);
    const maxX = Math.max(bounds?.max.x ?? -Infinity, terrain?.maxX ?? -Infinity);
    const minZ = Math.min(bounds?.min.z ?? Infinity, terrain?.minZ ?? Infinity);
    const maxZ = Math.max(bounds?.max.z ?? -Infinity, terrain?.maxZ ?? -Infinity);
    const maxY = Math.max(bounds?.max.y ?? -Infinity, terrain?.maxY ?? -Infinity);
    let spawnX = (minX + maxX) / 2;
    let spawnZ = (minZ + maxZ) / 2;
    // Pusat bbox bisa kolom Air/void (terrain cincin): fallback
    // harus mendarat di support nyata, bukan respawn tanpa akhir
    // di titik yang sama (review Sol slice10).
    const terrainSupport = terrain
      ? terrainSupportPoint(terrain, spawnX, spawnZ) : null;
    if (terrainSupport) {
      spawnX = terrainSupport.x;
      spawnZ = terrainSupport.z;
    }
    // Terrain tanpa support sama sekali (semua Air/water-over-
    // void): darat di permukaan collider terdekat pusat bbox,
    // bukan pusat bbox di luar platform (review Sol loop2).
    if (!terrainSupport && colliders.length > 0) {
      // Titik awal yang sudah ditopang collider dipertahankan;
      // selain itu titik footprint collider terdekat ke titik
      // awal, bukan pusat collider (review Sol loop3).
      const supportedAtStart = colliders.some((collider) =>
        collider.canCollide
        && spawnX >= collider.box.min.x && spawnX <= collider.box.max.x
        && spawnZ >= collider.box.min.z && spawnZ <= collider.box.max.z);
      if (!supportedAtStart) {
        let bestPoint: { x: number; z: number } | null = null;
        let bestDist = Infinity;
        for (const collider of colliders) {
          if (!collider.canCollide) continue;
          // Inset half avatar bila footprint cukup lebar,
          // supaya tidak mendarat persis di tepi platform.
          const insetX = Math.min(AVATAR_HALF.x,
            (collider.box.max.x - collider.box.min.x) / 2);
          const insetZ = Math.min(AVATAR_HALF.z,
            (collider.box.max.z - collider.box.min.z) / 2);
          const px = Math.min(collider.box.max.x - insetX,
            Math.max(collider.box.min.x + insetX, spawnX));
          const pz = Math.min(collider.box.max.z - insetZ,
            Math.max(collider.box.min.z + insetZ, spawnZ));
          const dist = (px - spawnX) ** 2 + (pz - spawnZ) ** 2;
          if (dist < bestDist) {
            bestDist = dist;
            bestPoint = { x: px, z: pz };
          }
        }
        if (bestPoint) {
          spawnX = bestPoint.x;
          spawnZ = bestPoint.z;
        }
      }
    }
    return {
      position: vec3(spawnX, maxY + AVATAR_HALF.y + 1, spawnZ),
      instanceId: null,
      fallback: true,
    };
  }
  return { position: vec3(0, AVATAR_HALF.y + 1, 0), instanceId: null, fallback: true };
}

export class CharacterController {
  readonly colliders: Collider[];
  /** Heightfield terrain collision (ADR-0047), null tanpa terrainProxy. */
  readonly terrain: TerrainHeightfield | null;
  readonly spawn: SpawnInfo;
  readonly killY: number;
  position: Vec3;
  velocity: Vec3 = vec3();
  grounded = false;
  /** Facing yaw for the avatar mesh (rotation.y). */
  facingYaw = 0;
  respawnCount = 0;
  stepCount = 0;
  /** Humanoid.WalkSpeed/JumpHeight dari Luau (T08 bridge). */
  walkSpeed = WALK_SPEED;
  jumpHeight = JUMP_HEIGHT;
  /** Drained by the host (Tahap 3 forwards these to Luau). */
  touchEvents: TouchEvent[] = [];
  onTouch: ((event: TouchEvent) => void) | null = null;

  private accumulator = 0;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private prevApprovedJump = false;
  private touching = new Set<string>();
  /** Nama part saat Touched, supaya TouchEnded tetap bernama benar
   *  walau collider-nya sudah dicabut (Destroy/reparent). */
  private touchingNames = new Map<string, string>();

  constructor(bundle: PlaytestBundle, colliders?: Collider[]) {
    this.colliders = colliders ?? collidersFromBundle(bundle).colliders;
    this.terrain = terrainFromBundle(bundle);
    this.spawn = findSpawn(bundle, this.colliders, this.terrain);
    const bounds = colliderBounds(this.colliders);
    const minY = Math.min(bounds?.min.y ?? Infinity, this.terrain?.minY ?? Infinity);
    this.killY = Number.isFinite(minY) ? minY - 50 : -50;
    this.position = { ...this.spawn.position };
  }

  get box(): Aabb {
    return avatarBox(this.position, AVATAR_HALF);
  }

  /** Ids currently in Touched state (after hysteresis). */
  get touchingIds(): ReadonlySet<string> {
    return this.touching;
  }

  /** Teleport dari Luau (HRP CFrame/Position): posisi persis,
   *  velocity nol, state Touched dibersihkan tanpa event basi —
   *  updateTouched berikutnya menilai kontak baru dari nol. */
  teleport(position: Vec3): void {
    this.touching.clear();
    this.touchingNames.clear();
    this.touchEvents = this.touchEvents.filter(
      (e) => e.phase !== 'TouchEnded',
    );
    this.position = { ...position };
    this.velocity = vec3();
    this.grounded = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
  }

  respawn(): void {
    for (const id of this.touching) this.emitTouch('TouchEnded', id);
    this.touching.clear();
    this.touchingNames.clear();
    this.position = { ...this.spawn.position };
    this.velocity = vec3();
    this.grounded = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.respawnCount++;
  }

  /**
   * Advance by a render-frame dt: clamped, accumulated, consumed in
   * fixed 60 Hz steps. Returns the number of fixed steps run.
   */
  advance(frameDt: number, input: CharacterInput): number {
    const clamped = Math.min(Math.max(frameDt, 0), MAX_FRAME_DT);
    this.accumulator += clamped;
    let steps = 0;
    while (this.accumulator >= FIXED_DT) {
      this.step(input, FIXED_DT);
      this.accumulator -= FIXED_DT;
      steps++;
    }
    return steps;
  }

  /** One fixed step. dt is FIXED_DT in production; tests may pass it too. */
  step(input: CharacterInput, dt: number = FIXED_DT): void {
    this.stepCount++;

    // Camera-relative wish direction on the XZ plane.
    const sin = Math.sin(input.yaw);
    const cos = Math.cos(input.yaw);
    // forward = (-sin, -cos), right = (cos, -sin) in XZ.
    let wishX = -sin * input.forward + cos * input.right;
    let wishZ = -cos * input.forward - sin * input.right;
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }
    this.velocity.x = wishX * this.walkSpeed;
    this.velocity.z = wishZ * this.walkSpeed;

    if (wishLen > 0.01) {
      const targetYaw = Math.atan2(-wishX, -wishZ);
      let delta = targetYaw - this.facingYaw;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const maxTurn = 12 * dt;
      this.facingYaw += Math.max(-maxTurn, Math.min(maxTurn, delta));
    }

    // P1 jump: grounded or coyote window; a fresh press is buffered
    // so pressing just before landing fires on touchdown. Holding
    // jump re-jumps on landing (Roblox-like). Pressing mid-air
    // after the coyote window does nothing (no double jump).
    // Pulsa diskret dikonsumsi di tick ini juga walau jump
    // ditahan sedang true: keduanya coalesce jadi satu
    // lompat tick ini, pulsa tidak bertahan melewati lepas
    // tombol lalu melompat kedua kali (Dot PR85 loop4).
    const pulse = input.jumpPulse?.consume(
      this.grounded || this.coyoteTimer > 0) ?? false;
    const jump = input.jump || pulse;
    // Buffer dipersenjatai tiap pulsa segar atau rising
    // edge level ditahan (Sol PR85 loop4): tap pad lain
    // sesaat sebelum mendarat sesudah jump ditahan dilepas
    // tetap buffer, walau level gabungan tidak pernah
    // turun di antara kedua press.
    const approved = input.jumpApproved ?? input.jump;
    if (pulse || (input.jumpPulse?.edge ?? false)
      || (approved && !this.prevApprovedJump)) {
      this.jumpBufferTimer = JUMP_BUFFER_TIME;
    }
    this.prevApprovedJump = approved;
    const canJump = this.grounded || this.coyoteTimer > 0;
    if (canJump && (jump || this.jumpBufferTimer > 0)) {
      this.velocity.y = Math.sqrt(2 * GRAVITY * Math.max(this.jumpHeight, 0));
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
    }
    // Velocity-Verlet Y integration: dy = vy*dt - g*dt^2/2 keeps the
    // discrete jump apex at JumpHeight 7.2 (semi-implicit Euler
    // overshoots by ~v*dt/2 = 0.44 studs at 60 Hz).
    const dy = this.velocity.y * dt - 0.5 * GRAVITY * dt * dt;
    this.velocity.y = Math.max(this.velocity.y - GRAVITY * dt, -MAX_FALL_SPEED);

    const wasGrounded = this.grounded;
    const prevFeet = this.position.y - AVATAR_HALF.y;
    // Axis-separated resolution: Y, then X, then Z.
    this.moveAxis('y', dy);
    // Landing on a wedge slope: Y resolution skips walkable wedges
    // (their AABB top would float the avatar); snap feet to the
    // surface when falling onto it from above.
    if (!this.grounded && this.velocity.y <= 0) {
      const wedgeSurface = this.wedgeGroundY(prevFeet);
      const terrainSurface = this.terrain
        ? terrainHeightAt(this.terrain, this.position.x, this.position.z)
        : null;
      const surface = wedgeSurface === null ? terrainSurface
        : terrainSurface === null ? wedgeSurface
        : Math.max(wedgeSurface, terrainSurface);
      const feet = this.position.y - AVATAR_HALF.y;
      if (surface !== null && feet <= surface + 1e-4 && prevFeet >= surface - STEP_UP_HEIGHT) {
        this.position.y = surface + AVATAR_HALF.y;
        this.velocity.y = 0;
        this.grounded = true;
      }
    }
    // Standing at a tread edge: Y probe can miss support for one
    // tick (footprint exactly at the edge); still grounded for
    // horizontal + snap unless actually jumping upward.
    const groundedBeforeHorizontal =
      this.grounded || (wasGrounded && this.velocity.y <= 0);
    this.moveHorizontal('x', this.velocity.x * dt, groundedBeforeHorizontal);
    this.moveHorizontal('z', this.velocity.z * dt, groundedBeforeHorizontal);
    // Ground snap (P1): while grounded, follow stairs down and
    // wedge slopes up/down within step range instead of bouncing
    // airborne each tread. Snap only to a support that leaves the
    // avatar overlap-free (headroom checked).
    if (groundedBeforeHorizontal && this.velocity.y <= 0) {
      this.snapToGround(prevFeet);
    }
    // Y sets grounded before horizontal movement, so walking off a
    // ledge this tick would leave a stale grounded=true. Revalidate:
    // grounded stands only if support still overlaps under the
    // avatar after the X/Z move (wedge surface counts).
    if (this.grounded && !this.hasSupport()) this.grounded = false;
    // Coyote starts the tick ground is lost without jumping.
    if (wasGrounded && !this.grounded && this.velocity.y <= 0) {
      this.coyoteTimer = COYOTE_TIME;
    } else if (this.grounded) {
      this.coyoteTimer = COYOTE_TIME;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);

    if (this.position.y < this.killY) {
      this.respawn();
    }
    this.updateTouched();
  }

  /** Highest walkable wedge surface under the avatar center within
   *  step reach of the feet before this tick's fall. The vertical
   *  filter keeps an upper-floor ramp over the same XZ from
   *  shadowing the lower ramp the avatar is actually landing on
   *  (Dot PR#28 loop 1). */
  private wedgeGroundY(prevFeet: number): number | null {
    let best: number | null = null;
    for (const collider of this.colliders) {
      if (!collider.canCollide || !collider.wedge) continue;
      const y = wedgeSurfaceY(collider, this.position.x, this.position.z);
      if (y === null || y > prevFeet + STEP_UP_HEIGHT + 1e-4) continue;
      if (best === null || y > best) best = y;
    }
    return best;
  }

  /** Wedge surface sampled across the footprint of one collider
   *  (entering a ramp: the front edge is on the slope before the
   *  center is), vertically filtered to step reach of the feet so
   *  an upper ramp never poisons the lower one. Returns null when
   *  any sampled surface is above reach: that part of the slope
   *  is a wall in front of the avatar (back face / flank). */
  private wedgeFootprintY(collider: Collider, feet: number): number | null {
    let best: number | null = null;
    for (const dx of [-0.9, 0, 0.9]) {
      for (const dz of [-0.9, 0, 0.9]) {
        const y = wedgeSurfaceY(
          collider, this.position.x + dx, this.position.z + dz,
        );
        if (y === null) continue;
        if (y > feet + STEP_UP_HEIGHT + 1e-4) return null;
        if (best === null || y > best) best = y;
      }
    }
    return best;
  }

  /** True when this collider's wedge surface is walkable from the
   *  current feet: AABB blocking is skipped and ground snap puts
   *  feet on the slope. Judged per collider, never globally — an
   *  upper-floor ramp must not block the lower ramp (Dot PR#28).
   *
   *  Center inside the footprint: the center surface decides.
   *  Continuing up the same ramp, the center rise old->new per
   *  tick is slope * walk delta (48 deg ramp: ~0.3 stud), far
   *  under the step limit; sampling the footprint front edge
   *  instead reads ~1 stud ahead, so a 48.37 deg ramp (8x9x8)
   *  crossed the step limit mid-climb and the AABB threw the
   *  avatar back (Dot PR#28 loop 1). Center surface far above
   *  the feet (back face, flank) still blocks like a wall.
   *  Center outside: footprint entry, vertically filtered. */
  private wedgeWalkable(collider: Collider, feet: number): boolean {
    if (!collider.wedge) return false;
    const center = wedgeSurfaceY(collider, this.position.x, this.position.z);
    if (center !== null) return center <= feet + STEP_UP_HEIGHT + 1e-4;
    return this.wedgeFootprintY(collider, feet) !== null;
  }

  private overlapsAnyCollider(): boolean {
    const feet = this.position.y - AVATAR_HALF.y;
    for (const collider of this.colliders) {
      if (!collider.canCollide) continue;
      if (!overlaps(this.box, collider.box)) continue;
      // Standing on a walkable slope: AABB overlap is expected.
      if (this.wedgeWalkable(collider, feet)) continue;
      return true;
    }
    return false;
  }

  /**
   * Horizontal move with P1 step-up: if blocked while grounded,
   * retry lifted by STEP_UP_HEIGHT and settle onto the step top.
   * Failure restores the plain blocked result (wall-slide on the
   * other axis is unaffected: axes resolve independently).
   */
  private moveHorizontal(axis: 'x' | 'z', delta: number, grounded: boolean): void {
    if (delta === 0) return;
    const start = { ...this.position };
    this.moveAxis(axis, delta);
    // Tebing terrain (ADR-0047): permukaan di posisi baru jauh di
    // atas kaki = dinding, gerak sumbu ini dibatalkan. Lereng yang
    // naik <= STEP_UP per tick tetap bisa didaki lewat snap.
    // Avatar yang sudah tertanam (spawn di dalam bukit) tidak
    // dikunci: hanya blokir bila titik awal tidak tertanam.
    if (this.terrain) {
      const startFeet = start.y - AVATAR_HALF.y;
      const beforeY = terrainHeightAt(this.terrain, start.x, start.z);
      const afterY = terrainHeightAt(
        this.terrain, this.position.x, this.position.z);
      if (afterY !== null && afterY > startFeet + STEP_UP_HEIGHT + 1e-4
        && (beforeY === null || beforeY <= startFeet + STEP_UP_HEIGHT + 1e-4)) {
        this.position[axis] = start[axis];
        return;
      }
    }
    const moved = Math.abs(this.position[axis] - start[axis]);
    if (!grounded || moved >= Math.abs(delta) - 1e-9) return;
    const blocked = { ...this.position };
    // Retry from start, lifted.
    this.position = { ...start, y: start.y + STEP_UP_HEIGHT };
    if (this.overlapsAnyCollider()) {
      this.position = blocked;
      return;
    }
    this.moveAxis(axis, delta);
    if (Math.abs(this.position[axis] - start[axis]) <= moved + 1e-9) {
      this.position = blocked;
      return;
    }
    // Settle: highest support top in (startFeet, startFeet+step].
    const startFeet = start.y - AVATAR_HALF.y;
    const support = this.highestSupport(startFeet + 1e-4, startFeet + STEP_UP_HEIGHT + 1e-4);
    if (support === null) {
      this.position = blocked;
      return;
    }
    this.position.y = support + AVATAR_HALF.y;
    if (this.overlapsAnyCollider()) {
      this.position = blocked;
      return;
    }
    this.grounded = true;
    this.velocity.y = 0;
  }

  /** Highest ground top (box top or wedge surface) under the
   *  avatar footprint within [minY, maxY]. */
  groundHeightBelow(): number | null {
    const feet = this.position.y - AVATAR_HALF.y;
    const support = this.highestSupport(feet - 12, feet + STEP_UP_HEIGHT);
    return support === null ? null : Math.max(0, feet - support);
  }

  private highestSupport(minY: number, maxY: number): number | null {
    const b = this.box;
    let best: number | null = null;
    const consider = (y: number) => {
      if (y >= minY && y <= maxY && (best === null || y > best)) best = y;
    };
    for (const collider of this.colliders) {
      if (!collider.canCollide) continue;
      if (collider.wedge) {
        const y = wedgeSurfaceY(collider, this.position.x, this.position.z);
        if (y !== null) {
          consider(y);
          continue;
        }
        // No walkable surface (steep/pitched wedge): fall through
        // to the AABB top, same fallback Y resolution uses, so
        // step-up/snap can settle on it (Dot PR#28 loop 1).
      }
      const inside = b.min.x < collider.box.max.x && b.max.x > collider.box.min.x &&
        b.min.z < collider.box.max.z && b.max.z > collider.box.min.z;
      if (inside) consider(collider.box.max.y);
    }
    if (this.terrain) {
      const y = terrainHeightAt(this.terrain, this.position.x, this.position.z);
      if (y !== null) consider(y);
    }
    return best;
  }

  private snapToGround(prevFeet: number): void {
    const support = this.highestSupport(
      prevFeet - STEP_UP_HEIGHT - 1e-4,
      prevFeet + STEP_UP_HEIGHT + 1e-4,
    );
    if (support === null) return;
    const feet = this.position.y - AVATAR_HALF.y;
    if (Math.abs(support - feet) < 1e-9) {
      this.grounded = true;
      return;
    }
    const before = { ...this.position };
    this.position.y = support + AVATAR_HALF.y;
    if (this.overlapsAnyCollider()) {
      this.position = before;
      return;
    }
    this.grounded = true;
    if (this.velocity.y < 0) this.velocity.y = 0;
  }

  private moveAxis(axis: 'x' | 'y' | 'z', delta: number): void {
    if (axis === 'y') this.grounded = false;
    if (delta === 0) {
      if (axis === 'y') this.probeGrounded();
      return;
    }
    this.position[axis] += delta;
    for (const collider of this.colliders) {
      if (!collider.canCollide) continue;
      if (!overlaps(this.box, collider.box)) continue;
      // P1 slope: walkable wedge surface replaces its AABB for
      // collision (ground snap / landing snap handle the feet).
      if (this.wedgeWalkable(collider, this.position.y - AVATAR_HALF.y)) continue;
      if (delta > 0) {
        // Moving positive: stop at the collider's min face.
        this.position[axis] = collider.box.min[axis] - AVATAR_HALF[axis];
        if (axis === 'y') this.velocity.y = 0; // ceiling hit
      } else {
        this.position[axis] = collider.box.max[axis] + AVATAR_HALF[axis];
        if (axis === 'y') {
          this.velocity.y = 0;
          this.grounded = true;
        }
      }
    }
    if (axis === 'y' && delta < 0 && !this.grounded) this.probeGrounded();
  }

  /** Support = a collidable top face exactly at feet level with XZ
   *  overlap under the avatar box. */
  private hasSupport(): boolean {
    const feet = this.position.y - AVATAR_HALF.y;
    const b = this.box;
    for (const collider of this.colliders) {
      if (!collider.canCollide) continue;
      if (collider.wedge) {
        const y = wedgeSurfaceY(collider, this.position.x, this.position.z);
        if (y !== null) {
          if (Math.abs(y - feet) <= 1e-4) return true;
          continue;
        }
        // Steep/pitched wedge: Y resolution lands the avatar on
        // the AABB top, so support must accept that same top —
        // otherwise grounded is revoked every tick while standing
        // on it (Dot PR#28 loop 1). Fall through to the box check.
      }
      if (Math.abs(collider.box.max.y - feet) > 1e-4) continue;
      if (b.min.x < collider.box.max.x && b.max.x > collider.box.min.x &&
          b.min.z < collider.box.max.z && b.max.z > collider.box.min.z) {
        return true;
      }
    }
    if (this.terrain) {
      const y = terrainHeightAt(this.terrain, this.position.x, this.position.z);
      if (y !== null && Math.abs(y - feet) <= 1e-4) return true;
    }
    return false;
  }

  /** Standing exactly on a top face counts as grounded (no jitter:
   *  position is snapped to top + half height by Y resolution). */
  private probeGrounded(): void {
    if (this.hasSupport()) {
      this.grounded = true;
      if (this.velocity.y < 0) this.velocity.y = 0;
    }
  }

  private updateTouched(): void {
    const box = this.box;
    // Collider yang hilang (Destroy/reparent keluar Workspace) atau
    // CanTouch dimatikan saat sedang disentuh: TouchEnded tepat
    // sekali, bukan state basi yang meledak saat respawn (T10).
    for (const id of [...this.touching]) {
      if (this.terrain?.instanceId === id) continue;
      const collider = this.colliders.find((c) => c.instanceId === id);
      if (!collider || !collider.canTouch) {
        this.touching.delete(id);
        this.emitTouch('TouchEnded', id, collider?.name ?? this.touchingNames.get(id));
        this.touchingNames.delete(id);
      }
    }
    for (const collider of this.colliders) {
      if (!collider.canTouch) continue;
      const id = collider.instanceId;
      if (this.touching.has(id)) {
        if (!overlaps(box, expand(collider.box, TOUCH_EXIT_EPS), 0)) {
          this.touching.delete(id);
          this.emitTouch('TouchEnded', id, collider.name);
          this.touchingNames.delete(id);
        }
      } else if (overlaps(box, expand(collider.box, TOUCH_ENTER_EPS), 0)) {
        this.touching.add(id);
        this.touchingNames.set(id, collider.name);
        this.emitTouch('Touched', id, collider.name);
      }
    }
    // Touched Terrain (ADR-0047): kaki menyentuh permukaan
    // heightfield, hysteresis sama seperti part.
    const terrainId = this.terrain?.instanceId;
    if (this.terrain && terrainId) {
      const feet = this.position.y - AVATAR_HALF.y;
      const groundY = terrainHeightAt(
        this.terrain, this.position.x, this.position.z);
      const gap = groundY === null ? Infinity : Math.abs(feet - groundY);
      if (this.touching.has(terrainId)) {
        if (gap > TOUCH_EXIT_EPS) {
          this.touching.delete(terrainId);
          this.emitTouch('TouchEnded', terrainId, 'Terrain');
          this.touchingNames.delete(terrainId);
        }
      } else if (gap <= TOUCH_ENTER_EPS) {
        this.touching.add(terrainId);
        this.touchingNames.set(terrainId, 'Terrain');
        this.emitTouch('Touched', terrainId, 'Terrain');
      }
    }
  }

  private emitTouch(phase: TouchPhase, instanceId: string, name?: string): void {
    const event: TouchEvent = {
      phase,
      instanceId,
      name: name ?? this.colliders.find((c) => c.instanceId === instanceId)?.name ?? instanceId,
    };
    this.touchEvents.push(event);
    this.onTouch?.(event);
  }

  drainTouchEvents(): TouchEvent[] {
    const events = this.touchEvents;
    this.touchEvents = [];
    return events;
  }
}
