import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import { collidersFromBundle, overlaps } from '../src/character/aabb';
import {
  CharacterController, FIXED_DT, GRAVITY, JUMP_HEIGHT, MAX_FALL_SPEED, STEP_UP_HEIGHT, WALK_SPEED,
} from '../src/character/controller';
import { getBoolean, getCFrame, getVector3 } from '../src/render/typed';
import { distanceXZ, judgeMovement, type Run } from '../tools/desa-proof/judge.mjs';
import route from '../tools/desa-proof/route.json';

const path = join(homedir(), route.bundle.pathFromHome);
function readBundle() {
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw error;
  }
}
const bytes = readBundle();

test.skipIf(bytes === undefined)('Desa movement proof: walk and jump from normal spawn to Berry7 twice', () => {
  const bundleSha256 = createHash('sha256').update(bytes!).digest('hex');
  expect(bundleSha256).toBe(route.bundle.sha256);
  const bundle: PlaytestBundle = JSON.parse(new TextDecoder().decode(bytes!));
  expect(bundle.instances).toHaveLength(route.bundle.instances);
  expect(WALK_SPEED).toBe(route.walkSpeed);
  expect(GRAVITY).toBe(route.gravity);
  expect(JUMP_HEIGHT).toBe(route.jumpHeight);
  expect(MAX_FALL_SPEED).toBe(route.maxFallSpeed);
  expect(STEP_UP_HEIGHT).toBe(route.stepUpHeight);
  expect(FIXED_DT).toBe(1 / route.hz);
  const position = ({ x, y, z }: typeof route.spawn.position) => [x, y, z];
  const spawn = bundle.instances.find((i) => i.id === route.spawn.id)!;
  const ball = bundle.instances.find((i) => i.id === route.objective.ballId)!;
  const prompt = bundle.instances.find((i) => i.id === route.objective.promptId);
  expect(spawn.className).toBe('SpawnLocation');
  expect(getBoolean(spawn, 'Enabled') ?? true).toBe(route.spawn.enabled);
  expect(getBoolean(spawn, 'Neutral') ?? true).toBe(route.spawn.neutral);
  expect(getVector3(spawn, 'Size')?.toArray()).toEqual(route.spawn.size);
  for (const [instance, expected] of [[spawn, route.spawn.position], [ball, route.objective.position]] as const) {
    expect(getCFrame(instance)?.position.map((n) => Number(n.toFixed(3)))).toEqual(position(expected));
  }
  expect(prompt).toMatchObject({ className: 'ProximityPrompt', parentId: ball.id });

  function drive(legacyStart = false): Run {
    const controller = new CharacterController(bundle, collidersFromBundle(bundle).colliders);
    expect(Math.abs(controller.spawn.position.y - route.spawn.avatarY)).toBeLessThanOrEqual(0.002);
    expect(controller.colliders.filter((solid) => solid.canCollide && !solid.wedge &&
      overlaps(controller.box, solid.box))).toEqual([]);
    const run: Run = { spawnId: controller.spawn.instanceId, spawnFallback: controller.spawn.fallback, ticks: [], gates: [] };
    let teleportCount = 0;
    const teleport = controller.teleport.bind(controller);
    controller.teleport = (target) => { teleportCount++; teleport(target); };
    const sample = (source: Run['ticks'][number]['source'], jumpPressed = false) => run.ticks.push({
      tick: controller.stepCount, position: { ...controller.position },
      respawnCount: controller.respawnCount, teleportCount, source, jumpPressed,
    });
    if (legacyStart) {
      controller.position.y = getCFrame(spawn)!.position[1]! + route.spawn.size[1]! / 2 + 2.5;
    }
    sample('spawn');
    if (controller.spawn.instanceId === route.spawn.id && !controller.spawn.fallback) {
      run.gates.push({ label: 'spawn', tick: controller.stepCount });
    }
    const stages = [...route.corridor, { label: 'berry7-range', ...route.objective }];
    for (const { label, position: target, radiusXZ } of stages) {
      while (controller.stepCount < route.maxTicks && distanceXZ(controller.position, target) > radiusXZ) {
        const distance = distanceXZ(controller.position, target);
        // One Space pulse per 12-tick checkpoint if net XZ travel was under 0.25 studs.
        const earlier = run.ticks.at(-13);
        const jump = !!earlier && controller.stepCount % 12 === 0 &&
          distanceXZ(earlier.position, controller.position) < 0.25;
        // Fixed yaw 0: world +X is right and world -Z is forward.
        controller.step({ yaw: 0, jump,
          forward: (controller.position.z - target.z) / distance,
          right: (target.x - controller.position.x) / distance });
        sample('walk-input', jump);
      }
      if (distanceXZ(controller.position, target) > radiusXZ) break;
      run.gates.push({ label, tick: controller.stepCount });
    }
    return run;
  }
  const runs = [drive(), drive()];
  // Recreate the old tick 0 only for comparison; it is not judged as evidence.
  const legacy = drive(true);
  expect(runs[0]!.ticks.slice(1)).toEqual(legacy.ticks.slice(1));
  expect(runs[0]!.gates).toEqual(legacy.gates);
  const summaries = runs.map((run) => {
    const final = run.ticks.at(-1)!;
    const firstStuck = run.ticks.find(({ tick, position }) =>
      tick >= 30 && distanceXZ(position, run.ticks[tick - 30]!.position) < 0.25);
    return { spawnId: run.spawnId, start: run.ticks[0]!.position, tick: final.tick,
      position: final.position, distanceXZ: distanceXZ(final.position, route.objective.position),
      firstStuckTick: firstStuck?.tick, respawnCount: final.respawnCount, teleportCount: final.teleportCount,
      jumpTicks: run.ticks.filter((sample) => sample.jumpPressed).map((sample) => sample.tick),
      waypoints: run.gates.filter((gate) => route.corridor.some(({ label }) => label === gate.label)).length,
      gates: run.gates };
  });
  console.info('Desa movement evidence:', JSON.stringify(summaries));
  expect(judgeMovement(route, { bundleSha256, runs }), JSON.stringify(summaries)).toEqual([]);
}, 30_000);
