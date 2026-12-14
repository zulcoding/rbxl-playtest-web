import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { distanceXZ, judgeProof } from './judge.mjs';

const route = JSON.parse(readFileSync(new URL('./route.json', import.meta.url), 'utf8'));
function fixture() {
  const start = { ...route.spawn.position, y: route.spawn.avatarY };
  const ticks = [{ tick: 0, respawnCount: 0, teleportCount: 0, source: 'spawn', jumpPressed: false, position: start }];
  const gates = [{ label: 'spawn', tick: 0 }];
  for (const { label, position: target, radiusXZ } of [...route.corridor, { label: 'berry7-range', ...route.objective }]) {
    const from = ticks.at(-1).position;
    const distance = distanceXZ(from, target);
    const count = Math.ceil((distance - radiusXZ) / 0.25);
    for (let i = 1; i <= count; i++) {
      ticks.push({ tick: ticks.length, respawnCount: 0, teleportCount: 0, source: 'walk-input', jumpPressed: false,
        position: { x: from.x + i * 0.25 * (target.x - from.x) / distance,
          y: start.y, z: from.z + i * 0.25 * (target.z - from.z) / distance } });
    }
    gates.push({ label, tick: ticks.length - 1 });
  }
  const run = { spawnId: route.spawn.id, spawnFallback: false, ticks, gates };
  return { bundleSha256: route.bundle.sha256, runs: [run, structuredClone(run)],
    screenshots: gates.filter((g) => route.captureLabels.includes(g.label)).map((g) => ({ ...g, artifact: `fixture/${g.label}.png` })) };
}

// Keep the offset for subsequent ticks so each replay has exactly one nonzero dy.
function verticalOffset(evidence, dy, tick = 10) {
  for (const run of evidence.runs) {
    for (const sample of run.ticks.slice(tick)) sample.position.y += dy;
  }
}

test('accepts complete synthetic evidence', () => assert.deepEqual(judgeProof(route, fixture()), []));
test('accepts step-up and terminal fall at their physical bounds', () => {
  const terminalDrop = route.maxFallSpeed / route.hz + route.gravity / (2 * route.hz ** 2);
  for (const dy of [route.stepUpHeight, -terminalDrop]) {
    const evidence = fixture();
    verticalOffset(evidence, dy);
    assert.deepEqual(judgeProof(route, evidence), [], `dy=${dy}`);
  }
});
test('rejects missing, non-finite or non-positive route physics', () => {
  for (const field of ['gravity', 'jumpHeight', 'maxFallSpeed', 'stepUpHeight', 'hz']) {
    for (const value of [undefined, NaN, Infinity, 0, -1]) {
      assert.ok(judgeProof({ ...route, [field]: value }, fixture()).includes('route-physics'), `${field}=${value}`);
    }
  }
});
test('rejects missing or non-finite settled spawn height', () => {
  for (const avatarY of [undefined, NaN, Infinity]) {
    assert.ok(judgeProof({ ...route, spawn: { ...route.spawn, avatarY } }, fixture()).includes('spawn'));
  }
});
const cases = [
  ['first-tick spawn pop', (e) => verticalOffset(e, 3.576721, 1), 'vertical-displacement'],
  ['teleport', (e) => { e.runs[0].ticks[10].teleportCount++; }, 'teleport'],
  ['horizontal jump without a teleport event', (e) => { e.runs[0].ticks[10].position.x++; }, 'walk-displacement'],
  ['vertical teleport up without a teleport event', (e) => verticalOffset(e, 10), 'vertical-displacement'],
  ['vertical teleport down without a teleport event', (e) => verticalOffset(e, -10), 'vertical-displacement'],
  ['skipped gate', (e) => { e.runs[0].gates.pop(); }, 'gate-order'],
  ['misplaced corridor gate', (e) => { e.runs[0].gates[1].tick = 1; }, 'corridor:trail-corridor'],
  ['reversed gates', (e) => { e.runs[0].gates.reverse(); }, 'gate-order'],
  ['stuck', (e) => {
    for (const sample of e.runs[0].ticks.slice(1, 31)) sample.position = e.runs[0].ticks[0].position;
  }, 'stuck'],
  ['respawn', (e) => { e.runs[0].ticks[10].respawnCount++; }, 'respawn'],
  ['missing tick', (e) => { e.runs[0].ticks.splice(10, 1); }, 'tick-sequence'],
  ['external motion', (e) => { e.runs[0].ticks[10].source = 'script'; }, 'external-motion'],
  ['divergent replay', (e) => { e.runs[1].ticks[10].position.y += 0.051; }, 'repeatability'],
  ['divergent jump input', (e) => { e.runs[1].ticks[10].jumpPressed = true; }, 'repeatability'],
  ['wrong hash', (e) => { e.bundleSha256 = '0'.repeat(64); }, 'bundle-hash'],
  ['missing screenshot', (e) => { e.screenshots.pop(); }, 'missing-screenshot:berry7-range'],
  ['wrong screenshot tick', (e) => { e.screenshots[1].tick--; }, 'missing-screenshot:berry7-range'],
];
for (const [name, mutate, error] of cases) {
  test(`rejects ${name}`, () => {
    const evidence = fixture();
    mutate(evidence);
    assert.ok(judgeProof(route, evidence).includes(error));
  });
}
