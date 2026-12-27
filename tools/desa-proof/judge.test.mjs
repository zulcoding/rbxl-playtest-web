import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { distanceXZ, judgeBrowserProof, judgeProof } from './judge.mjs';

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

function browserFixture() {
  const artifacts = new Map();
  const runs = [1, 2].map((pid) => {
    const base = { ready: '1', readyAt: 4, playableReady: true, panel: 'bundle: Desa',
      criteria: Object.fromEntries(['scriptsRun', 'dispatchAllowed', 'hudSnapshotComplete',
        'framesAdvancing', 'groundedFrames', 'finiteCamera'].map((k) => [k, true])),
      respawnCount: 0, bundleId: 'runtime-fingerprint', camera: { yaw: 0.55, pitch: 0.32, distance: 14, currentDistance: 12,
        position: [1, 2, 3], target: { x: 1, y: 2, z: 3 },
        avatar: { ndc: [0, 0, 0.9], behind: false, visible: true } },
      prompts: { visibleIds: [], triggers: 0, dispatches: 0 }, carryDot: { present: true, visible: false }, startMenu: { visible: false, rect: null },
      spawn: { instanceId: route.spawn.id, fallback: false, position: route.spawn.position } };
    const state = (stepCount, p, grounded = true) => ({ ...structuredClone(base), grounded,
      stepCount, ms: stepCount * 20, frames: stepCount + 4, position: { y: 17, ...p },
      proofStamp: { frame: stepCount + 4, text: `G3 F${stepCount + 4}` } });
    const trailPos = route.corridor[0].position;
    const target = route.objective.position;
    const spawn = state(5, route.spawn.position), trail = state(49, trailPos);
    const jump = state(55, { ...trailPos, y: 20 }, false), landing = state(94, trailPos);
    const beforeE = state(161, target), afterE = state(162, target), destination = state(164, target);
    beforeE.prompts.visibleIds = [route.objective.promptId];
    afterE.prompts.triggers = 1;
    afterE.prompts.lastTriggeredPromptId = route.objective.promptId;
    afterE.prompts.lastDispatchedPromptId = route.objective.promptId;
    afterE.prompts.dispatches = 1;
    afterE.carryDot.visible = true;
    const gates = { spawn, trail, jump, landing, destination };
    const samples = [state(4, route.spawn.position), spawn, trail, jump, landing, beforeE, afterE, destination];
    const keys = [['KeyA', 5, 49], ['Space', 49, 55], ['KeyW', 94, 160], ['KeyE', 161, 162]]
      .flatMap(([code, down, up]) => [{ code, type: 'keyDown', acknowledged: true, stepCount: down, ms: down * 20 + 1 },
        { code, type: 'keyUp', acknowledged: true, stepCount: up, ms: up * 20 }]);
    const screenshots = Object.fromEntries(Object.entries(gates).map(([label, s], i) => {
      // Synthetic PNG header fixture; the browser run uses real Chromium PNGs.
      const png = Buffer.alloc(5000, i);
      Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png);
      png.writeUInt32BE(800, 16); png.writeUInt32BE(560, 20);
      const path = `run${pid}/${label}.png`;
      artifacts.set(path, png);
      return [label, { path, state: s, after: s, bytes: png.length, width: 800, height: 560,
        attempts: 1, captureMs: 1000, captureFromSurface: true,
        frameBinding: { gateStep: s.stepCount, gateFrames: s.frames, afterStep: s.stepCount, afterFrames: s.frames,
          gateStampFrame: s.frames, afterStampFrame: s.frames, pausedStampFrame: s.frames },
        sha256: createHash('sha256').update(png).digest('hex') }];
    }));
    return { bundleSha256: route.bundle.sha256, screenshotRole: 'supporting', gate: 'telemetry', source: 'CDP Input.dispatchKeyEvent',
      budget: { journeySeconds: 900, captureMs: 60_000, captureBudgetMs: 300_000, wallMs: 120_000,
        effectiveMs: 60_000, staleSamples: 3, evaluateTimeoutMs: 8_000 },
      cold: { freshProfile: true, browser: 'test', pid, profile: `temp${pid}` },
      samples, keys, gates, jumpBaseline: trail, beforeE, afterE, screenshots,
      retries: { screenshotAttempts: { spawn: 1, trail: 1, jump: 1, landing: 1, destination: 1 }, jumpCaptureAttempts: 1, startMenuAttempts: 1 },
      startMenuClicked: true, mouse: ['mousePressed', 'mouseReleased'].map((type) => (
        { type, purpose: 'start-menu', acknowledged: true, ms: 1, stepCount: 4 })) };
  });
  return { evidence: { bundleSha256: route.bundle.sha256, runs }, load: async (path) => artifacts.get(path) };
}

test('browser judge accepts two complete cold journeys', async () => {
  const { evidence, load } = browserFixture();
  assert.deepEqual(await judgeBrowserProof(route, evidence, load), { ok: true, errors: [], toleranceXZ: 3 });
});
for (const [reason, mutate] of Object.entries({
  'screenshot-loading:spawn': (r) => { r.gates.spawn.panel = 'Loading…'; },
  'screenshot-artifact:trail': (r) => { r.screenshots.trail.sha256 = 'bad'; },
  'playable-ready': (r) => { r.gates.spawn.criteria.hudSnapshotComplete = false; },
  destination: (r) => { r.gates.destination.grounded = false; },
  trail: (r) => { r.gates.trail.position.x += 2; },
  spawn: (r) => { r.gates.spawn.spawn.instanceId = 'duplicate-spawn'; },
  jump: (r) => { delete r.gates.jump; },
  landing: (r) => { delete r.gates.landing; },
  prompt: (r) => { r.beforeE.prompts.visibleIds = []; },
  'bundle-hash': (r) => { r.bundleSha256 = 'wrong'; },
  discontinuity: (r) => { r.samples[3].position.x += 50; },
  'camera:jump': (r) => { r.gates.jump.camera.avatar.behind = true; },
  'camera:landing': (r) => { r.gates.landing.camera.currentDistance = Infinity; },
  'keyboard-only': (r) => { r.source = 'controller.step'; },
  'respawn/external-motion': (r) => { r.samples[0].respawnCount = 1; },
  'cold-start': (r) => { r.cold.freshProfile = false; },
  'start-menu': (r) => { r.gates.spawn.startMenu.visible = true; },
  'budget-accounting': (r) => { r.budget.effectiveMs = 901_000; },
  'screenshot-frame-binding:trail': (r) => { r.screenshots.trail.frameBinding.afterFrames += 9; },
  'screenshot-frame-binding:jump': (r) => { r.screenshots.jump.captureFromSurface = false; },
  'screenshot-frame-binding:landing': (r) => { r.screenshots.landing.state.proofStamp.frame -= 1; },
  'screenshot-frame-binding:destination': (r) => { r.screenshots.destination.frameBinding.pausedStampFrame += 9; },
  'screenshot-retries:jump': (r) => { r.screenshots.jump.attempts = 3; },
  'retries-accounting': (r) => { r.retries.jumpCaptureAttempts = 4; },
  'screenshot-role': (r) => { r.screenshotRole = 'visual-gate'; },
})) test(`browser judge rejects ${reason}`, async () => {
  const { evidence, load } = browserFixture();
  mutate(evidence.runs[0]);
  assert.ok((await judgeBrowserProof(route, evidence, load)).errors.includes(reason));
});
for (const [label, reason, mutate] of [
  ['missed radius', 'destination', (e) => { e.runs[0].gates.destination.position.x += 8.01; }],
  ['widened radius', 'route-radius', (_e, r) => { r.objective.radiusXZ = 9; }],
  ['no trigger', 'prompt', (e) => { e.runs[0].afterE.prompts.triggers = 0; }],
  ['overlay trigger without dispatch', 'prompt', (e) => { e.runs[0].afterE.prompts.dispatches = 0; }],
  ['dispatch without quest outcome', 'quest-outcome', (e) => { e.runs[0].afterE.carryDot.visible = false; }],
  ['carry already visible before E', 'quest-outcome', (e) => { e.runs[0].beforeE.carryDot.visible = true; }],
  ['single run', 'repeatability', (e) => { e.runs.pop(); }],
]) test(`browser judge rejects ${label}`, async () => {
  const { evidence, load } = browserFixture(), modifiedRoute = structuredClone(route);
  mutate(evidence, modifiedRoute);
  assert.ok((await judgeBrowserProof(modifiedRoute, evidence, load)).errors.includes(reason));
});
for (const checkpoint of ['beforeE', 'afterE']) {
  test(`browser judge returns a structured rejection when ${checkpoint} is missing`, async () => {
    const { evidence, load } = browserFixture();
    delete evidence.runs[0][checkpoint];
    assert.deepEqual(await judgeBrowserProof(route, evidence, load), {
      ok: false, errors: ['prompt', 'quest-outcome'], toleranceXZ: 3,
    });
  });
}
test('browser judge rejects JSON summary/sample outcome disagreement', async () => {
  const { evidence, load } = browserFixture();
  const roundTripped = JSON.parse(JSON.stringify(evidence));
  const sample = roundTripped.runs[0].samples.find((s) => s.ms === roundTripped.runs[0].afterE.ms);
  sample.carryDot.visible = false; // summary afterE tetap true
  assert.ok((await judgeBrowserProof(route, roundTripped, load)).errors.includes('prompt'));
});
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
