import { describe, expect, it } from 'vitest';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { collidersFromBundle, overlaps, worldAabb } from '../src/character/aabb';
import {
  CharacterController, GRAVITY, IDLE_INPUT, JUMP_HEIGHT, JUMP_VELOCITY,
  MAX_FRAME_DT, STEP_UP_HEIGHT, WALK_SPEED, type CharacterInput,
} from '../src/character/controller';
import {
  CAMERA_EPSILON, CAMERA_MAX_PITCH, CAMERA_MAX_ZOOM, CAMERA_MIN_PITCH,
  CAMERA_MIN_ZOOM, CAMERA_RADIUS, ThirdPersonCamera,
} from '../src/character/camera';
import { avatarExtents, buildAvatar } from '../src/character/avatar';
import fixture from './fixtures/renderer-fixture-bundle.json';

const fixtureBundle = fixture as unknown as PlaytestBundle;

interface PartSpec {
  name: string;
  className?: string;
  size: [number, number, number];
  pos: [number, number, number];
  rotation?: number[];
  props?: Record<string, unknown>;
}

function makeBundle(parts: PartSpec[]): PlaytestBundle {
  const instances: BundleInstance[] = [
    { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
    { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  ];
  for (const p of parts) {
    instances.push({
      id: `game/workspace/${p.name.toLowerCase()}`,
      className: p.className ?? 'Part',
      name: p.name,
      parentId: 'game/workspace',
      properties: {
        Size: { $type: 'Vector3', value: p.size },
        CFrame: {
          $type: 'CFrame',
          value: { position: p.pos, rotation: p.rotation ?? [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        },
        ...(p.props ?? {}),
      },
    });
  }
  return {
    schemaVersion: 1,
    meta: { gameName: 'Synthetic', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'test' },
    instances, scripts: [], assets: [],
  };
}

const FLOOR: PartSpec = { name: 'Floor', size: [80, 1, 80], pos: [0, -0.5, 0] }; // top y=0
const SPAWN: PartSpec = {
  name: 'Spawn', className: 'SpawnLocation', size: [6, 1, 6], pos: [0, -0.5, 12],
  props: { Neutral: true },
}; // top y=0, spawn center (0, 2.5, 12)

function world(parts: PartSpec[] = []): CharacterController {
  return new CharacterController(makeBundle([FLOOR, SPAWN, ...parts]));
}

const input = (patch: Partial<CharacterInput>): CharacterInput => ({ ...IDLE_INPUT, ...patch });
function run(c: CharacterController, inp: CharacterInput, steps: number): void {
  for (let i = 0; i < steps; i++) c.step(inp);
}
function settle(c: CharacterController): void {
  run(c, IDLE_INPUT, 5);
}

describe('constants + avatar', () => {
  it('Roblox constants: gravity 196.2, walk 16, jump v0 = sqrt(2gh) ~53.15', () => {
    expect(GRAVITY).toBe(196.2);
    expect(WALK_SPEED).toBe(16);
    expect(JUMP_HEIGHT).toBe(7.2);
    expect(JUMP_VELOCITY).toBeCloseTo(53.15, 2);
  });

  it('procedural avatar fits the 2x5x2 AABB', () => {
    const ext = avatarExtents(buildAvatar());
    expect(ext.x).toBeCloseTo(2, 6);
    expect(ext.y).toBeCloseTo(5, 6);
    expect(ext.z).toBeLessThanOrEqual(2);
  });

  it('jump apex ~7.2 studs (discrete 60Hz), lands grounded', () => {
    const c = world();
    settle(c);
    expect(c.grounded).toBe(true);
    c.step(input({ jump: true }));
    let apex = c.position.y;
    for (let i = 0; i < 120 && !c.grounded; i++) {
      c.step(IDLE_INPUT);
      apex = Math.max(apex, c.position.y);
    }
    expect(apex - 2.5).toBeGreaterThan(6.4);
    expect(apex - 2.5).toBeLessThan(7.3);
    expect(c.grounded).toBe(true);
    expect(c.position.y).toBeCloseTo(2.5, 9);
  });
});

describe('spawn', () => {
  it('Enabled+Neutral only, deterministic by id, feet on top surface not inside floor', () => {
    const bundle = makeBundle([
      FLOOR,
      { name: 'ZSpawn', className: 'SpawnLocation', size: [6, 1, 6], pos: [20, -0.5, 0], props: { Neutral: true } },
      { name: 'ASpawn', className: 'SpawnLocation', size: [6, 2, 6], pos: [-20, 0, 0], props: { Neutral: true } },
      { name: 'DisabledSpawn', className: 'SpawnLocation', size: [6, 1, 6], pos: [0, -0.5, -20], props: { Neutral: true, Enabled: false } },
      { name: 'TeamSpawn', className: 'SpawnLocation', size: [6, 1, 6], pos: [0, -0.5, 20], props: { Neutral: false } },
    ]);
    const c = new CharacterController(bundle);
    expect(c.spawn.fallback).toBe(false);
    expect(c.spawn.instanceId).toContain('aspawn');
    // ASpawn top y=1 -> center 1 + 2.5
    expect(c.position).toEqual({ x: -20, y: 3.5, z: 0 });
    for (const collider of c.colliders) {
      if (collider.canCollide) expect(overlaps(c.box, collider.box)).toBe(false);
    }
  });

  it('starts and respawns above a solid intersecting the selected spawn volume', () => {
    const c = world([
      { name: 'UpperSpawn', className: 'SpawnLocation', size: [4, 1, 4], pos: [0, 3.5, 12] },
      { name: 'NonSolid', size: [4, 1, 4], pos: [0, 7, 12], props: { CanCollide: false } },
    ]);
    expect(c.spawn.instanceId).toBe('game/workspace/spawn');
    const settled = { x: 0, y: 6.5, z: 12 };
    expect(c.position).toEqual(settled);
    expect(c.colliders.some((solid) => solid.canCollide && overlaps(c.box, solid.box))).toBe(false);
    c.step(IDLE_INPUT);
    expect(c.grounded).toBe(true);
    expect(Math.abs(c.position.y - settled.y)).toBeLessThanOrEqual(STEP_UP_HEIGHT);
    c.respawn();
    expect(c.position).toEqual(settled);
  });

  it('deterministic fallback above bounds when no eligible spawn', () => {
    const c = new CharacterController(makeBundle([FLOOR]));
    expect(c.spawn.fallback).toBe(true);
    expect(c.spawn.instanceId).toBeNull();
    expect(c.position.x).toBe(0);
    expect(c.position.z).toBe(0);
    expect(c.position.y).toBeGreaterThan(2.5);
    settle(c);
    run(c, IDLE_INPUT, 120);
    expect(c.grounded).toBe(true);
    expect(c.position.y).toBeCloseTo(2.5, 9);
  });

  it('fixture spawn: (2, 3.5, -12), standing stable with zero jitter', () => {
    const c = new CharacterController(fixtureBundle);
    expect(c.position).toEqual({ x: 2, y: 3.5, z: -12 });
    const ys = new Set<number>();
    for (let i = 0; i < 120; i++) {
      c.step(IDLE_INPUT);
      ys.add(c.position.y);
    }
    expect(ys.size).toBe(1);
    expect(c.grounded).toBe(true);
  });
});

describe('movement + collision', () => {
  it('WASD camera-relative: yaw 0 forward = -Z, yaw 90deg forward = -X, diagonal normalized', () => {
    const a = world(); settle(a);
    run(a, input({ forward: 1, yaw: 0 }), 60);
    expect(a.position.z).toBeCloseTo(12 - 16, 6);
    expect(a.position.x).toBeCloseTo(0, 6);

    const b = world(); settle(b);
    run(b, input({ forward: 1, yaw: Math.PI / 2 }), 60);
    expect(b.position.x).toBeCloseTo(-16, 6);
    expect(b.position.z).toBeCloseTo(12, 6);

    const d = world(); settle(d);
    const start = { ...d.position };
    run(d, input({ forward: 1, right: 1, yaw: 0 }), 60);
    const dist = Math.hypot(d.position.x - start.x, d.position.z - start.z);
    expect(dist).toBeCloseTo(16, 4);
  });

  it('full flow: spawn -> walk -> blocked by pad -> jump onto pad -> wall blocked -> camera pullback -> fall respawn', () => {
    const c = world([
      { name: 'Pad', size: [6, 1.5, 6], pos: [0, 0.75, -2] }, // top 1.5, z in [-5, 1]
      { name: 'Wall', size: [20, 10, 1], pos: [0, 5, -12] }, // z in [-12.5, -11.5]
    ]);
    settle(c);
    expect(c.position).toEqual({ x: 0, y: 2.5, z: 12 });

    // Walk forward: pad side blocks (no auto step-up), center stops z=2.
    run(c, input({ forward: 1 }), 90);
    expect(c.position.z).toBeCloseTo(2, 6);
    expect(c.position.y).toBeCloseTo(2.5, 9);
    expect(c.grounded).toBe(true);

    // Jump + forward onto the pad.
    c.step(input({ forward: 1, jump: true }));
    run(c, input({ forward: 1 }), 12); // over the pad, then stop and land
    run(c, IDLE_INPUT, 60);
    expect(c.position.y).toBeCloseTo(4, 6); // pad top 1.5 + half 2.5
    expect(c.position.z).toBeLessThan(1);
    expect(c.position.z).toBeGreaterThan(-5);
    expect(c.grounded).toBe(true);

    // Walk off pad, fall to floor, wall blocks at z = -10.5.
    run(c, input({ forward: 1 }), 180);
    expect(c.position.z).toBeCloseTo(-10.5, 6);
    expect(c.position.y).toBeCloseTo(2.5, 9);

    // Camera behind avatar pointing into the wall pulls back, no penetration.
    const cam = new ThirdPersonCamera();
    cam.yaw = Math.PI; // back direction = -Z, toward the wall
    cam.pitch = 0;
    cam.distance = 14;
    cam.currentDistance = 14;
    const camPos = cam.update(c.position, c.colliders, 1 / 60);
    const wall = c.colliders.find((x) => x.name === 'Wall')!;
    expect(camPos.z).toBeGreaterThan(wall.box.max.z); // in front of wall face
    expect(cam.currentDistance).toBeLessThan(2);
    expect(cam.currentDistance).toBeGreaterThan(0);

    // Fall off the world -> respawn at spawn, velocity reset.
    c.position = { x: 100, y: 2.5, z: 100 };
    c.velocity = { x: 0, y: -10, z: 0 };
    run(c, IDLE_INPUT, 300);
    expect(c.respawnCount).toBe(1);
    expect(c.position.x).toBe(0);
    expect(c.position.z).toBe(12);
    expect(c.position.y).toBeCloseTo(2.5, 9);
  });

  it('fixture flow: walk west, step-up climbs CoinPad (0.5 stud, P1); east terrain supports (ADR-0047)', () => {
    const c = new CharacterController(fixtureBundle);
    settle(c);
    // Spawn x=2, CoinPad x in [-22,-18] top 1.5 vs baseplate top 1:
    // 0.5-stud lip is a step, not a wall (P1 step-up).
    run(c, input({ forward: 1, yaw: Math.PI / 2 }), 82);
    expect(c.position.x).toBeLessThan(-18);
    expect(c.position.y).toBeCloseTo(4, 6); // CoinPad top 1.5 + 2.5
    expect(c.grounded).toBe(true);

    const d = new CharacterController(fixtureBundle);
    settle(d);
    // Timur dari spawn: dulu terrain visual-only sehingga avatar
    // jatuh dari baseplate lalu respawn; sejak ADR-0047 heightfield
    // terrain adalah permukaan collision, avatar mendarat dan
    // berdiri di terrain (tidak respawn).
    run(d, input({ right: 1, yaw: 0 }), 300);
    expect(d.respawnCount).toBe(0);
    expect(d.grounded).toBe(true);
    expect(d.position.x).toBeGreaterThan(2);
  });

  it('diagonal into corner slides along wall, then both walls block without snag/jitter', () => {
    const c = world([
      { name: 'EastWall', size: [1, 10, 40], pos: [3.5, 5, 0] }, // x in [3, 4]
      { name: 'NorthWall', size: [40, 10, 1], pos: [0, 5, -8.5] }, // z in [-9, -8]
    ]);
    c.position = { x: 0, y: 2.5, z: 0 };
    settle(c);
    // Diagonal forward+right: x blocks at 2, z keeps sliding.
    run(c, input({ forward: 1, right: 1 }), 30);
    expect(c.position.x).toBeCloseTo(2, 6);
    expect(c.position.z).toBeLessThan(-4);
    // Continue into the corner: both blocked, stable.
    run(c, input({ forward: 1, right: 1 }), 120);
    expect(c.position.x).toBeCloseTo(2, 6);
    expect(c.position.z).toBeCloseTo(-7, 6);
    const settled = { ...c.position };
    run(c, input({ forward: 1, right: 1 }), 60);
    expect(c.position).toEqual(settled);
  });

  it('ceiling hit zeroes vy and caps head at ceiling bottom', () => {
    const c = world([{ name: 'Ceiling', size: [20, 2, 20], pos: [0, 9, 12] }]); // bottom y=8
    settle(c);
    c.step(input({ jump: true }));
    let maxY = 0;
    let sawZeroVyAtCeiling = false;
    for (let i = 0; i < 30; i++) {
      c.step(IDLE_INPUT);
      maxY = Math.max(maxY, c.position.y);
      if (Math.abs(c.position.y - 5.5) < 1e-9 && c.velocity.y === 0) sawZeroVyAtCeiling = true;
    }
    expect(maxY).toBeCloseTo(5.5, 6); // head 5.5+2.5 = 8
    expect(sawZeroVyAtCeiling).toBe(true);
    run(c, IDLE_INPUT, 120);
    expect(c.grounded).toBe(true);
    expect(c.position.y).toBeCloseTo(2.5, 9);
  });

  it('walking off edge: grounded drops the tick support ends, coyote jump fires (P1)', () => {
    const c = world([{ name: 'Ledge', size: [6, 3, 6], pos: [0, 1.5, 0] }]); // x in [-3, 3], top 3
    // Dot repro: center x=3.9 still overlaps the ledge (box minX 2.9 < 3).
    c.position = { x: 3.9, y: 5.5, z: 0 };
    settle(c);
    expect(c.grounded).toBe(true);
    // One step right: center 4.1667, box minX 3.1667 — fully past the
    // edge. Grounded must drop THIS tick, not one tick later: Y runs
    // before X, so without post-horizontal revalidation the stale
    // grounded flag would allow a jump on the next tick (air jump).
    c.step(input({ right: 1 }));
    expect(c.box.min.x).toBeGreaterThan(3);
    expect(c.grounded).toBe(false);
    c.step(input({ jump: true }));
    expect(c.velocity.y).toBeGreaterThan(40); // coyote window jump
  });

  it('CanCollide=false passes through; absent CanCollide defaults to collide', () => {
    const ghost = world([
      { name: 'GhostWall', size: [10, 10, 1], pos: [0, 5, 6], props: { CanCollide: false } },
    ]);
    settle(ghost);
    run(ghost, input({ forward: 1 }), 60);
    expect(ghost.position.z).toBeLessThan(5); // through the ghost wall

    const solid = world([{ name: 'SolidWall', size: [10, 10, 1], pos: [0, 5, 6] }]);
    settle(solid);
    run(solid, input({ forward: 1 }), 60);
    expect(solid.position.z).toBeCloseTo(7.5, 6); // wall max z 6.5 + half 1
  });
});

describe('risk gates (Gemini Neon)', () => {
  it('dt spike 250-500ms clamped: no tunneling through thin floor or wall', () => {
    const c = new CharacterController(makeBundle([
      { name: 'ThinFloor', size: [40, 0.5, 40], pos: [0, -0.25, 0] }, // top 0
      SPAWN,
    ]));
    c.position = { x: 0, y: 30, z: 0 };
    c.velocity = { x: 0, y: -150, z: 0 };
    let minY = Infinity;
    for (let i = 0; i < 40; i++) {
      const steps = c.advance(0.5, IDLE_INPUT);
      expect(steps).toBeLessThanOrEqual(Math.ceil(MAX_FRAME_DT / (1 / 60)));
      minY = Math.min(minY, c.position.y);
    }
    expect(minY).toBeGreaterThanOrEqual(2.5 - 1e-9);
    expect(c.position.y).toBeCloseTo(2.5, 9);
    expect(c.grounded).toBe(true);
    expect(c.advance(0.25, IDLE_INPUT)).toBe(6); // clamp 0.1s = 6 fixed steps

    const w = world([{ name: 'ThinWall', size: [10, 10, 0.4], pos: [0, 5, 6] }]);
    settle(w);
    for (let i = 0; i < 20; i++) w.advance(0.5, input({ forward: 1 }));
    expect(w.position.z).toBeCloseTo(7.2, 6); // wall max 6.2 + half 1, never past
  });

  it('rotated 45deg part: world AABB over-bounds, invisible wall at corners (documented)', () => {
    const c45 = Math.SQRT1_2;
    const { box, rotated } = worldAabb(
      { x: 0, y: 1, z: 0 }, { x: 10, y: 2, z: 2 },
      [c45, 0, c45, 0, 1, 0, -c45, 0, c45],
    );
    expect(rotated).toBe(true);
    // Half extent (5+1)*cos45 = 4.243 on both X and Z.
    expect(box.max.x).toBeCloseTo(4.2426, 3);
    expect(box.max.z).toBeCloseTo(4.2426, 3);

    const c = world([{
      name: 'DiagonalBar', size: [10, 2, 2], pos: [0, 1, 0],
      rotation: [c45, 0, c45, 0, 1, 0, -c45, 0, c45],
    }]);
    // At x=3.5 the real bar only reaches z~2.1; the AABB corner blocks at z=5.243.
    c.position = { x: 3.5, y: 2.5, z: 8 };
    settle(c);
    run(c, input({ forward: 1 }), 60);
    expect(c.position.z).toBeCloseTo(5.2426, 3);
    expect(c.colliders.find((x) => x.name === 'DiagonalBar')!.rotated).toBe(true);
  });

  it('stairs auto-climb via step-up; wedge back face still blocks (P1)', () => {
    const stairs = world([
      { name: 'Step1', size: [6, 1, 2], pos: [0, 0.5, 4] }, // top 1
      { name: 'Step2', size: [6, 2, 2], pos: [0, 1, 2] }, // top 2
      { name: 'Step3', size: [6, 3, 2], pos: [0, 1.5, 0] }, // top 3
    ]);
    settle(stairs);
    // 45 steps = 12 studs: spawn z=12 -> z=0 on Step3 top, no jump.
    run(stairs, input({ forward: 1 }), 45);
    expect(stairs.position.z).toBeCloseTo(0, 6);
    expect(stairs.position.y).toBeCloseTo(5.5, 6); // top 3 + half 2.5
    expect(stairs.grounded).toBe(true);

    // Wedge identity rotation: slope rises toward +Z, so walking
    // -Z meets the vertical back face (top 3) — a wall, not a ramp.
    const slope = world([
      { name: 'Ramp', className: 'WedgePart', size: [6, 3, 8], pos: [0, 1.5, 2] },
    ]);
    settle(slope);
    run(slope, input({ forward: 1 }), 90);
    expect(slope.position.z).toBeCloseTo(7, 6); // wedge max z 6 + half 1
    expect(slope.position.y).toBeCloseTo(2.5, 9);
  });

  it('camera back to thin wall: pullback with epsilon, no penetration, no flicker on release', () => {
    const c = world([{ name: 'ThinWall', size: [20, 12, 0.4], pos: [0, 6, 16] }]); // z in [15.8, 16.2]
    settle(c); // avatar (0,2.5,12), target (0,4,12)
    const cam = new ThirdPersonCamera();
    cam.yaw = 0; // back = +Z toward wall
    cam.pitch = 0;
    cam.distance = 14;
    cam.currentDistance = 14;
    const pos = cam.update(c.position, c.colliders, 1 / 60);
    // Hit at z=15.8, occluder diperluas CAMERA_RADIUS (V10)
    // -> distance 3.8 - radius - epsilon.
    expect(cam.currentDistance).toBeCloseTo(
      3.8 - CAMERA_RADIUS - CAMERA_EPSILON, 6);
    expect(pos.z).toBeLessThan(15.8);
    // Repeated updates identical (no flicker).
    const again = cam.update(c.position, c.colliders, 1 / 60);
    expect(again).toEqual(pos);
    // Turn away: release is smooth/monotonic, never overshoots desired.
    cam.yaw = Math.PI;
    let prev = cam.currentDistance;
    for (let i = 0; i < 120; i++) {
      cam.update(c.position, c.colliders, 1 / 60);
      expect(cam.currentDistance).toBeGreaterThanOrEqual(prev - 1e-9);
      expect(cam.currentDistance).toBeLessThanOrEqual(14);
      prev = cam.currentDistance;
    }
    expect(cam.currentDistance).toBeCloseTo(14, 3);
  });

  it('camera pitch and zoom clamp', () => {
    const cam = new ThirdPersonCamera();
    cam.orbit(0, 100);
    expect(cam.pitch).toBe(CAMERA_MAX_PITCH);
    cam.orbit(0, -100);
    expect(cam.pitch).toBe(CAMERA_MIN_PITCH);
    cam.zoom(100000);
    expect(cam.distance).toBe(CAMERA_MAX_ZOOM);
    cam.zoom(-100000);
    expect(cam.distance).toBe(CAMERA_MIN_ZOOM);
  });
});

describe('Touched / TouchEnded', () => {
  it('CanCollide=false zone: exactly one enter and one exit walking through', () => {
    const c = world([
      { name: 'Zone', size: [8, 6, 4], pos: [0, 3, 4], props: { CanCollide: false } },
    ]);
    settle(c);
    c.drainTouchEvents();
    run(c, input({ forward: 1 }), 120); // z 12 -> -4, through zone z in [2,6]
    const zoneEvents = c.drainTouchEvents().filter((e) => e.name === 'Zone');
    expect(zoneEvents.map((e) => e.phase)).toEqual(['Touched', 'TouchEnded']);
  });

  it('standing on zone edge: 1 enter, 0 exit over 120 steps; clear exit fires once', () => {
    const c = world([
      { name: 'Zone', size: [8, 6, 4], pos: [0, 3, 4], props: { CanCollide: false } },
    ]);
    // Avatar front face exactly at zone max z=6 (center z=7): contact edge.
    c.position = { x: 0, y: 2.5, z: 7 };
    run(c, IDLE_INPUT, 120);
    let events = c.drainTouchEvents().filter((e) => e.name === 'Zone');
    expect(events.map((e) => e.phase)).toEqual(['Touched']);
    // Small oscillation inside hysteresis band: no flicker.
    for (let i = 0; i < 20; i++) {
      c.position.z = i % 2 === 0 ? 7.05 : 7.0;
      c.step(IDLE_INPUT);
    }
    events = c.drainTouchEvents().filter((e) => e.name === 'Zone');
    expect(events).toEqual([]);
    // Walk away clearly: exactly one exit.
    run(c, input({ forward: -1 }), 60);
    events = c.drainTouchEvents().filter((e) => e.name === 'Zone');
    expect(events.map((e) => e.phase)).toEqual(['TouchEnded']);
  });

  it('solid floor Touched once standing, TouchEnded on jump, Touched on land; CanTouch=false silent', () => {
    const c = world([
      { name: 'Silent', size: [8, 6, 8], pos: [0, 3, 12], props: { CanCollide: false, CanTouch: false } },
    ]);
    run(c, IDLE_INPUT, 60);
    let events = c.drainTouchEvents();
    expect(events.filter((e) => e.name === 'Floor').map((e) => e.phase)).toEqual(['Touched']);
    expect(events.filter((e) => e.name === 'Silent')).toEqual([]);
    c.step(input({ jump: true }));
    run(c, IDLE_INPUT, 180);
    events = c.drainTouchEvents();
    expect(events.filter((e) => e.name === 'Floor').map((e) => e.phase))
      .toEqual(['TouchEnded', 'Touched']);
  });
});

describe('bundle colliders + determinism', () => {
  it('fixture colliders: defaults, rotated flags, spawn collidable', () => {
    const { colliders, warnings } = collidersFromBundle(fixtureBundle);
    expect(warnings).toEqual([]);
    const spawn = colliders.find((c) => c.className === 'SpawnLocation')!;
    expect(spawn.canCollide).toBe(true);
    expect(colliders.find((c) => c.name === 'TiltedBlock')!.rotated).toBe(true);
    expect(colliders.find((c) => c.name === 'StarMesh')!.rotated).toBe(true);
    expect(colliders.find((c) => c.name === 'Baseplate')!.rotated).toBe(false);
    // Non-part classes get no collider.
    expect(colliders.some((c) => c.className === 'Script')).toBe(false);
    expect(colliders.some((c) => c.className === 'Terrain')).toBe(false);
  });

  it('same input script twice = identical trajectory', () => {
    const script = (c: CharacterController): string => {
      const trace: string[] = [];
      const phases: CharacterInput[] = [
        input({ forward: 1 }), input({ forward: 1, jump: true }),
        input({ forward: 1, right: 1, yaw: 0.7 }), input({ right: -1, yaw: -1.2 }),
        IDLE_INPUT,
      ];
      for (const phase of phases) {
        for (let i = 0; i < 45; i++) {
          c.step(phase);
          trace.push(`${c.position.x.toFixed(6)},${c.position.y.toFixed(6)},${c.position.z.toFixed(6)}`);
        }
      }
      return trace.join(';');
    };
    const a = script(new CharacterController(fixtureBundle));
    const b = script(new CharacterController(fixtureBundle));
    expect(a).toBe(b);
  });
});

describe('P1 physics parity (issue #13)', () => {
  const YAW_PI = [-1, 0, 0, 0, 1, 0, 0, 0, -1];

  it('measured: walk speed exactly 16 studs in 60 steps, jump apex 7.2', () => {
    const c = world();
    settle(c);
    const z0 = c.position.z;
    run(c, input({ forward: 1 }), 60);
    expect(z0 - c.position.z).toBeCloseTo(16, 6);
    const j = world();
    settle(j);
    j.step(input({ jump: true }));
    let apex = j.position.y;
    for (let i = 0; i < 120 && !j.grounded; i++) {
      j.step(IDLE_INPUT);
      apex = Math.max(apex, j.position.y);
    }
    expect(apex - 2.5).toBeGreaterThan(7.0);
    expect(apex - 2.5).toBeLessThan(7.25);
  });

  it('step-up climbs 1-stud stairs and descends grounded; 1.5 pad blocks', () => {
    const c = world([
      { name: 'Step1', size: [6, 1, 2], pos: [0, 0.5, 4] },
      { name: 'Step2', size: [6, 2, 2], pos: [0, 1, 2] },
      { name: 'Step3', size: [6, 3, 2], pos: [0, 1.5, 0] },
    ]);
    settle(c);
    run(c, input({ forward: 1 }), 45); // to Step3 top
    expect(c.position.y).toBeCloseTo(5.5, 6);
    // Walk back down: ground snap keeps grounded, no bounce/fall.
    let airborne = 0;
    for (let i = 0; i < 45; i++) {
      c.step(input({ forward: -1 }));
      if (!c.grounded) airborne++;
    }
    expect(airborne).toBe(0);
    expect(c.position.y).toBeCloseTo(2.5, 6);
    expect(c.position.z).toBeCloseTo(12, 6);

    const pad = world([{ name: 'Pad', size: [6, 1.5, 6], pos: [0, 0.75, -2] }]);
    settle(pad);
    run(pad, input({ forward: 1 }), 90);
    expect(pad.position.z).toBeCloseTo(2, 6); // 1.5 > step 1.25: wall
    expect(pad.position.y).toBeCloseTo(2.5, 9);
  });

  it('wedge slope landai climbs grounded, descends grounded; steep wedge blocks', () => {
    // Yaw PI: low edge faces spawn (+Z side), top at z=-2, height 3
    // over run 8 (20.6 deg).
    const c = world([{
      name: 'Ramp', className: 'WedgePart', size: [6, 3, 8],
      pos: [0, 1.5, 2], rotation: YAW_PI,
    }]);
    settle(c);
    let airborne = 0;
    for (let i = 0; i < 52; i++) {
      c.step(input({ forward: 1 }));
      if (i > 20 && !c.grounded) airborne++; // on the ramp proper
    }
    expect(c.position.z).toBeLessThan(-1.7); // ~52 steps at 16/s, ramp entry tick partial
    expect(c.position.y).toBeGreaterThan(5.2); // near top surface 3
    expect(c.grounded).toBe(true);
    expect(airborne).toBe(0);
    // Descend back down the slope.
    airborne = 0;
    for (let i = 0; i < 52; i++) {
      c.step(input({ forward: -1 }));
      if (!c.grounded) airborne++;
    }
    expect(airborne).toBe(0);
    expect(c.position.y).toBeCloseTo(2.5, 4);

    // Steep wedge 6 rise / 4 run = 56 deg > 50: wall.
    const steep = world([{
      name: 'Steep', className: 'WedgePart', size: [6, 6, 4],
      pos: [0, 3, 4], rotation: YAW_PI,
    }]);
    settle(steep);
    run(steep, input({ forward: 1 }), 60);
    expect(steep.position.z).toBeCloseTo(7, 6);
    expect(steep.position.y).toBeCloseTo(2.5, 9);
  });

  it('Dot PR#28: ramp 48.37deg 8x9x8 yaw pi climbs to top grounded', () => {
    // 9 rise / 8 run = 48.37 deg < 50 walkable, but the footprint
    // front sample reads ~1 stud ahead: mid-climb it crossed the
    // step limit and the AABB threw the avatar back to the entry.
    // Center rise old->new per tick is only 9/8 * 16/60 = 0.3.
    const c = world([{
      name: 'Ramp', className: 'WedgePart', size: [8, 9, 8],
      pos: [0, 4.5, 2], rotation: YAW_PI,
    }]);
    settle(c);
    let airborne = 0;
    for (let i = 0; i < 50; i++) {
      c.step(input({ forward: 1 }));
      if (i > 20 && !c.grounded) airborne++; // on the ramp proper
    }
    expect(airborne).toBe(0);
    expect(c.position.z).toBeLessThan(-1); // near top edge z=-2
    expect(c.position.y).toBeGreaterThan(10); // feet ~8.25 on slope
    expect(c.grounded).toBe(true);
  });

  it('Dot PR#28: upper-floor ramp does not block the lower ramp', () => {
    // Same XZ footprint, upper ramp 10 studs above: the global
    // footprint max used to pick the upper surface and block the
    // lower ramp like a wall at its entry.
    const c = world([
      {
        name: 'Ramp', className: 'WedgePart', size: [6, 3, 8],
        pos: [0, 1.5, 2], rotation: YAW_PI,
      },
      {
        name: 'UpperRamp', className: 'WedgePart', size: [6, 3, 8],
        pos: [0, 11.5, 2], rotation: YAW_PI,
      },
    ]);
    settle(c);
    run(c, input({ forward: 1 }), 52);
    expect(c.position.z).toBeLessThan(-1.7);
    expect(c.position.y).toBeGreaterThan(5.2);
    expect(c.grounded).toBe(true);
  });

  it('Dot PR#28: standing on steep wedge AABB top stays grounded', () => {
    // Slope 56 deg > 50: no walkable surface, Y resolution lands
    // on the AABB top (y=6); support must accept that same top or
    // grounded is revoked every tick (no jump from the top).
    const c = world([{
      name: 'Steep', className: 'WedgePart', size: [6, 6, 4],
      pos: [0, 3, 4], rotation: YAW_PI,
    }]);
    c.position = { x: 0, y: 8.5, z: 4 }; // feet exactly on top y=6
    run(c, IDLE_INPUT, 10);
    expect(c.position.y).toBeCloseTo(8.5, 9);
    expect(c.grounded).toBe(true);
    c.step(input({ jump: true }));
    expect(c.velocity.y).toBeGreaterThan(40); // jump fires from top
  });

  it('wall-slide: diagonal speed along wall = 16/sqrt(2), no snag', () => {
    const c = world([{ name: 'EastWall', size: [1, 10, 60], pos: [3.5, 5, 0] }]);
    c.position = { x: 2, y: 2.5, z: 12 }; // already touching wall x=3
    settle(c);
    run(c, input({ forward: 1, right: 1 }), 60);
    expect(c.position.x).toBeCloseTo(2, 6);
    expect(12 - c.position.z).toBeCloseTo(16 / Math.SQRT2, 4);
    expect(c.grounded).toBe(true);
  });

  it('coyote expires: press 12 ticks after ledge = no jump', () => {
    const c = world([{ name: 'Ledge', size: [6, 9, 6], pos: [0, 4.5, 0] }]); // top 9
    c.position = { x: 3.9, y: 11.5, z: 0 };
    settle(c);
    c.step(input({ right: 1 })); // off the edge, floor 9 studs below
    expect(c.grounded).toBe(false);
    run(c, IDLE_INPUT, 12); // 0.2s > coyote 0.1s, still airborne
    c.step(input({ jump: true }));
    expect(c.velocity.y).toBeLessThan(0);
  });

  it('jump buffer: press shortly before landing fires on touchdown', () => {
    const c = world();
    c.position = { x: 0, y: 10, z: 12 }; // falls 7.5 studs ~17 ticks
    run(c, IDLE_INPUT, 12);
    c.step(input({ jump: true })); // press + release before landing
    let maxVyAfter = -Infinity;
    for (let i = 0; i < 20; i++) {
      c.step(IDLE_INPUT);
      maxVyAfter = Math.max(maxVyAfter, c.velocity.y);
    }
    expect(maxVyAfter).toBeGreaterThan(40); // buffered jump fired
  });

  it('camera follow smoothing lags then converges; zoom eases', () => {
    const c = world();
    settle(c);
    const cam = new ThirdPersonCamera();
    cam.pitch = 0;
    const p0 = cam.update(c.position, c.colliders, 1 / 60);
    // Avatar teleports 10 studs forward; camera target must lag
    // (not rigid) yet converge, pullback never penetrates.
    c.position = { x: 0, y: 2.5, z: 2 };
    const p1 = cam.update(c.position, c.colliders, 1 / 60);
    expect(p0.z - p1.z).toBeGreaterThan(0);
    expect(p0.z - p1.z).toBeLessThan(10);
    let p = p1;
    for (let i = 0; i < 180; i++) p = cam.update(c.position, c.colliders, 1 / 60);
    expect(p.z).toBeCloseTo(2 + 14, 2); // behind avatar at distance
    cam.zoom(600); // desired grows, eased not instant
    const before = cam.currentDistance;
    cam.update(c.position, c.colliders, 1 / 60);
    expect(cam.currentDistance).toBeGreaterThan(before);
    expect(cam.currentDistance).toBeLessThan(cam.distance);
  });
});
