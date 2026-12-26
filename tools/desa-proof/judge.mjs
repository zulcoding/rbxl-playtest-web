import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const finitePosition = (p) => p && [p.x, p.y, p.z].every(Number.isFinite);
export const distanceXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** Validate headless evidence independently of browser capture evidence. */
export function judgeMovement(route, evidence) {
  const errors = new Set();
  const { gravity, jumpHeight, maxFallSpeed, stepUpHeight, hz } = route;
  let maxRise, maxDrop;
  if ([gravity, jumpHeight, maxFallSpeed, stepUpHeight, hz].every((n) => Number.isFinite(n) && n > 0)) {
    const gravityDisplacement = gravity / (2 * hz ** 2);
    // Upward motion is a jump or a step, not both; downward motion can reach terminal fall speed.
    maxRise = Math.max(Math.sqrt(2 * gravity * jumpHeight) / hz - gravityDisplacement, stepUpHeight) + 0.05;
    maxDrop = maxFallSpeed / hz + gravityDisplacement + 0.05;
  }
  if (!Number.isFinite(maxRise) || !Number.isFinite(maxDrop)) errors.add('route-physics');
  if (evidence.bundleSha256 !== route.bundle.sha256) errors.add('bundle-hash');
  const runs = evidence.runs ?? [];
  if (runs.length !== 2) errors.add('repeatability');
  for (const run of runs) {
    const ticks = run.ticks ?? [];
    const gates = run.gates ?? [];
    if (gates.length !== route.gates.length || gates.some((g, i) =>
      g.label !== route.gates[i] || !Number.isInteger(g.tick) || !ticks[g.tick] ||
      (i > 0 && g.tick <= gates[i - 1].tick)) ||
      gates[0]?.tick !== 0 || gates.at(-1)?.tick !== ticks.length - 1) errors.add('gate-order');
    if (run.spawnId !== route.spawn.id || run.spawnFallback !== false ||
      !finitePosition(ticks[0]?.position) ||
      distanceXZ(ticks[0].position, route.spawn.position) > 0.002 ||
      !Number.isFinite(route.spawn.avatarY) || Math.abs(ticks[0].position.y - route.spawn.avatarY) > 0.002) {
      errors.add('spawn');
    }
    for (const { label, position, radiusXZ } of route.corridor) {
      const atGate = ticks[gates.find((g) => g.label === label)?.tick]?.position;
      if (!finitePosition(atGate) || distanceXZ(atGate, position) > radiusXZ) errors.add(`corridor:${label}`);
    }
    const final = ticks.at(-1)?.position;
    if (!finitePosition(final) || distanceXZ(final, route.objective.position) > route.objective.radiusXZ) {
      errors.add('berry7-range');
    }
    if (ticks.length < 2 || ticks.length > route.maxTicks + 1) errors.add('tick-sequence');
    for (const [i, sample] of ticks.entries()) {
      if (sample?.tick !== i || !finitePosition(sample?.position)) {
        errors.add('tick-sequence');
        continue;
      }
      if (sample.respawnCount !== 0) errors.add('respawn');
      if (sample.teleportCount !== 0) errors.add('teleport');
      if (sample.source !== (i === 0 ? 'spawn' : 'walk-input')) errors.add('external-motion');
      const prev = ticks[i - 1]?.position;
      if (finitePosition(prev)) {
        if (distanceXZ(prev, sample.position) > route.walkSpeed / hz + 0.05) errors.add('walk-displacement');
        const dy = sample.position.y - prev.y;
        if (dy > maxRise || -dy > maxDrop) errors.add('vertical-displacement');
      }
      const earlier = ticks[i - 30]?.position;
      if (finitePosition(earlier) && distanceXZ(earlier, sample.position) < 0.25) errors.add('stuck');
    }
  }
  if (runs.length === 2) {
    const [a, b] = runs;
    if (a.ticks?.length !== b.ticks?.length || a.gates?.length !== b.gates?.length ||
      a.gates?.some((gate, i) => gate.tick !== b.gates[i]?.tick) ||
      a.ticks?.some((sample, i) => {
        const p = sample?.position;
        const q = b.ticks?.[i]?.position;
        return sample?.jumpPressed !== b.ticks?.[i]?.jumpPressed || !finitePosition(p) || !finitePosition(q) || Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) > 0.05;
      })) errors.add('repeatability');
  }
  return [...errors];
}

/** Artifact references must be resolved by the caller; judge does no I/O. */
export function judgeProof(route, evidence) {
  const errors = judgeMovement(route, evidence);
  for (const label of route.captureLabels) {
    const gate = evidence.runs?.[0]?.gates?.find((g) => g.label === label);
    if (!gate || !evidence.screenshots?.some((shot) => shot.label === label && shot.tick === gate.tick &&
      typeof shot.artifact === 'string' && shot.artifact.trim())) errors.push(`missing-screenshot:${label}`);
  }
  return errors;
}

const browserLabels = ['spawn', 'trail', 'jump', 'landing', 'destination'];
const criteria = ['scriptsRun', 'dispatchAllowed', 'hudSnapshotComplete',
  'framesAdvancing', 'groundedFrames', 'finiteCamera'];
const finiteArray = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const ready = (s) => s?.playableReady === true && s.ready === '1' && s.frames >= 4 &&
  s.readyAt >= 4 && s.frames >= s.readyAt && criteria.every((k) => s.criteria?.[k] === true);
const cleanPanel = (s) => typeof s?.panel === 'string' && /^bundle: /i.test(s.panel) &&
  !/^(?:loading\b|error\s*:|memuat\b)/im.test(s.panel);
const saneCamera = (c) => c && [c.yaw, c.pitch, c.distance, c.currentDistance].every(Number.isFinite) &&
  c.currentDistance > 0 && c.currentDistance <= c.distance + 0.1 && finiteArray(c.position) &&
  finitePosition(c.target) && finiteArray(c.avatar?.ndc) && c.avatar.ndc.every((v) => Math.abs(v) <= 1) &&
  c.avatar.behind === false && c.avatar.visible === true;

/** Judge states and verify PNG artifacts on disk, without running the game. */
export async function judgeBrowserProof(route, evidence, loadArtifact = readFile) {
  const errors = new Set(), runs = evidence.runs ?? [], profiles = new Set(), pids = new Set();
  const toleranceXZ = 3;
  const finals = [];
  const check = (ok, reason) => { if (!ok) errors.add(reason); };
  const near = (p, q, max) => finitePosition(p) && distanceXZ(p, q) <= max;
  check(evidence.bundleSha256 === route.bundle.sha256, 'bundle-hash');
  check(runs.length >= 2, 'repeatability');
  check(route.objective.radiusXZ === 8 && route.corridor[0]?.radiusXZ === 1, 'route-radius');
  for (const run of runs) {
    check(!run.error, `journey:${run.error}`);
    // Screenshot hanya bukti pendukung: judge tidak OCR piksel stamp,
    // jadi mismatch visual PNG tidak terverifikasi mesin. Gate G3
    // adalah telemetry (sampel/gate/keyboard/prompt/budget) di bawah.
    check(run.screenshotRole === 'supporting' && run.gate === 'telemetry', 'screenshot-role');
    // Akuntansi budget: hanya waktu capture yang boleh dikeluarkan
    // dari journey wall-clock; efektif harus muat budget dan
    // stepCount ceiling (maxTicks) tetap berlaku di gate lain.
    const budget = run.budget;
    check(budget && Number.isSafeInteger(budget.journeySeconds) &&
      budget.journeySeconds >= 1 && budget.journeySeconds <= 900 &&
      [budget.captureMs, budget.wallMs, budget.effectiveMs].every((n) => Number.isFinite(n) && n >= 0) &&
      Math.abs(budget.wallMs - budget.captureMs - budget.effectiveMs) <= 2 &&
      budget.effectiveMs <= budget.journeySeconds * 1000 + 10_000 &&
      budget.captureBudgetMs === 300_000 && budget.captureMs <= budget.captureBudgetMs &&
      budget.wallMs <= budget.journeySeconds * 1000 + budget.captureBudgetMs + 10_000 &&
      Number.isSafeInteger(budget.staleSamples) && budget.staleSamples >= 0, 'budget-accounting');
    check(run.bundleSha256 === route.bundle.sha256, 'bundle-hash');
    const cold = run.cold;
    check(cold?.freshProfile === true && cold.profile && cold.browser && Number.isInteger(cold.pid) &&
      !profiles.has(cold.profile) && !pids.has(cold.pid), 'cold-start');
    profiles.add(cold?.profile); pids.add(cold?.pid);
    const { spawn, trail, jump, landing, destination } = run.gates ?? {};
    const gates = browserLabels.map((label) => run.gates?.[label]);
    const samples = run.samples ?? [];
    const observed = (s) => s && samples.some((t) => t.ms === s.ms && t.stepCount === s.stepCount &&
      t.grounded === s.grounded && finitePosition(t.position) && finitePosition(s.position) &&
      t.position.y === s.position.y && distanceXZ(t.position, s.position) === 0 &&
      t.carryDot?.present === s.carryDot?.present && t.carryDot?.visible === s.carryDot?.visible &&
      t.prompts?.triggers === s.prompts?.triggers && t.prompts?.dispatches === s.prompts?.dispatches &&
      (t.prompts?.lastTriggeredPromptId ?? null) === (s.prompts?.lastTriggeredPromptId ?? null) &&
      (t.prompts?.lastDispatchedPromptId ?? null) === (s.prompts?.lastDispatchedPromptId ?? null));
    check(gates.every((s, i) => observed(s) && Number.isInteger(s.stepCount) &&
      (i === 0 || s.stepCount > gates[i - 1]?.stepCount)), 'gate-order');
    check(spawn?.spawn?.instanceId === route.spawn.id && spawn.spawn.fallback === false &&
      near(spawn.spawn.position, route.spawn.position, 1) && near(spawn.position, route.spawn.position, 1) && spawn.grounded, 'spawn');
    check(ready(spawn) && samples.some((s) => ready(s) && s.grounded && s.frames < spawn.frames), 'playable-ready');
    // Menu awal harus dilewati klik pemain CDP dan tidak menutupi gate mana pun.
    check(run.startMenuClicked === true && run.mouse?.length >= 2 && run.mouse.some((e) => e.type === 'mousePressed') &&
      run.mouse.every((e) => e.acknowledged === true && e.purpose === 'start-menu' &&
        e.ms < spawn?.ms) && gates.every((s) => s?.startMenu?.visible === false), 'start-menu');
    check(samples.every((s) => s.spawn?.instanceId === route.spawn.id &&
      s.spawn?.fallback === false && s.bundleId === spawn?.bundleId) &&
      typeof spawn?.bundleId === 'string' && spawn.bundleId.length > 0, 'runtime-identity');
    const atTrail = (s) => s?.grounded === true && near(s.position, { ...route.corridor[0].position, y: 0 }, 1);
    const baseline = run.jumpBaseline;
    const rising = (s) => s?.grounded === false && s.position?.y > baseline?.position?.y + 0.15;
    const arrived = (s) => s?.grounded === true && s.stepCount > 103 && s.stepCount <= route.maxTicks &&
      near(s.position, route.objective.position, 8);
    check(atTrail(trail), 'trail');
    check(observed(baseline) && atTrail(baseline) && baseline.stepCount >= trail?.stepCount && rising(jump), 'jump');
    check(landing?.grounded === true && landing.stepCount > (jump?.stepCount ?? Infinity), 'landing');
    check(arrived(destination), 'destination');
    if (arrived(destination)) finals.push(destination.position);
    const held = new Set(), downs = [], keys = run.keys ?? [];
    const allowed = /^(Key[WASDE]|Space)$/;
    check(run.source === 'CDP Input.dispatchKeyEvent' && !run.externalMotion && !run.teleportCount, 'keyboard-only');
    for (const [i, e] of keys.entries()) {
      const down = e.type === 'keyDown';
      check(e.acknowledged === true && allowed.test(e.code) && (down || e.type === 'keyUp') && held.has(e.code) !== down &&
        Number.isFinite(e.ms) && Number.isInteger(e.stepCount) && (!i || (e.ms >= keys[i - 1].ms &&
        e.stepCount >= keys[i - 1].stepCount)), 'keyboard-only');
      if (down) { held.add(e.code); downs.push(e); } else held.delete(e.code);
    }
    check(!held.size && downs.some((e) => /^Key[WASD]$/.test(e.code) && e.ms >= spawn?.ms && e.ms < trail?.ms) &&
      downs.some((e) => e.code === 'Space' && e.ms >= baseline?.ms && e.ms < jump?.ms), 'keyboard-only');
    const { beforeE, afterE } = run;
    check(observed(beforeE) && observed(afterE) && arrived(beforeE) &&
      beforeE.prompts?.visibleIds?.includes(route.objective.promptId) &&
      downs.filter((e) => e.code === 'KeyE').length === 1 &&
      downs.some((e) => e.code === 'KeyE' && e.ms >= beforeE.ms && e.ms <= afterE.ms) &&
      afterE.prompts?.lastTriggeredPromptId === route.objective.promptId &&
      afterE.prompts?.lastDispatchedPromptId === route.objective.promptId &&
      afterE.prompts?.dispatches - beforeE.prompts?.dispatches >= 1 &&
      afterE.prompts?.triggers - beforeE.prompts?.triggers >= 1 && afterE.ms <= destination?.ms, 'prompt');
    // Golden-quest outcome: dispatch saja belum cukup. BerryGameHUD
    // CarryDot harus beralih tersembunyi -> terlihat sesudah E,
    // membuktikan Luau server+client menyelesaikan pickup.
    check(beforeE.carryDot?.present === true && beforeE.carryDot?.visible === false &&
      afterE.carryDot?.present === true && afterE.carryDot?.visible === true, 'quest-outcome');
    for (const [i, s] of samples.entries()) {
      check(s.respawnCount === 0 && !s.teleportCount && !s.externalMotion, 'respawn/external-motion');
      check(finitePosition(s.position) && Number.isFinite(s.ms) && Number.isInteger(s.stepCount), 'discontinuity');
      if (!i || !finitePosition(s.position) || !finitePosition(samples[i - 1].position)) continue;
      const p = samples[i - 1], ticks = s.stepCount - p.stepCount;
      const dt = ticks / route.hz;
      const rise = Math.max(Math.sqrt(2 * route.gravity * route.jumpHeight) / route.hz, route.stepUpHeight);
      check(ticks >= 0 && s.ms >= p.ms && s.frames >= p.frames &&
        distanceXZ(s.position, p.position) <= route.walkSpeed * dt + 0.3 &&
        s.position.y - p.position.y <= ticks * rise + 0.2 &&
        p.position.y - s.position.y <= route.maxFallSpeed * dt + 0.2, 'discontinuity');
    }
    check(run.retries && Number.isInteger(run.retries.jumpCaptureAttempts) &&
      run.retries.jumpCaptureAttempts >= 1 && run.retries.jumpCaptureAttempts <= 3 &&
      Number.isInteger(run.retries.startMenuAttempts) &&
      run.retries.startMenuAttempts >= 1 && run.retries.startMenuAttempts <= 3 &&
      browserLabels.reduce((n, l) => n + (run.screenshots?.[l]?.captureMs ?? 0), 0) <=
        (run.budget?.captureMs ?? -1) + 2, 'retries-accounting');
    const hashes = new Set();
    const stageConditions = [
      (s) => s?.grounded && near(s.position, route.spawn.position, 1), atTrail, rising,
      (s) => s?.grounded === true, arrived,
    ];
    for (const [i, label] of browserLabels.entries()) {
      const shot = run.screenshots?.[label];
      if (!shot) { errors.add(`screenshot:${label}`); continue; }
      check(observed(shot.state) && observed(shot.after) && shot.state?.ms === gates[i]?.ms &&
        shot.after?.ms >= shot.state?.ms && shot.after?.stepCount >= shot.state?.stepCount &&
        (!gates[i + 1] || shot.after?.stepCount < gates[i + 1].stepCount) &&
        [shot.state, shot.after].every(stageConditions[i]), `screenshot-state:${label}`);
      check([shot.state, shot.after].every((s) => ready(s) && cleanPanel(s)), `screenshot-loading:${label}`);
      const fb = shot.frameBinding;
      // PNG harus dari surface terpresentasi dan stamp ter-render di DOM
      // (terbaca di piksel PNG) harus persis counter sampel: counter
      // simulator saja tidak mengikat frame yang terkomposit.
      const stampOk = (s) => s?.proofStamp && s.proofStamp.frame === s.frames &&
        s.proofStamp.text === `G3 F${s.frames}`;
      check(shot.captureFromSurface === true && [shot.state, shot.after].every(stampOk) &&
        fb && fb.gateStep === shot.state?.stepCount && fb.gateFrames === shot.state?.frames &&
        fb.afterStep === shot.after?.stepCount && fb.afterFrames === shot.after?.frames &&
        fb.gateStampFrame === fb.gateFrames && fb.afterStampFrame === fb.afterFrames &&
        Number.isInteger(fb.pausedStampFrame) && fb.pausedStampFrame >= fb.gateFrames &&
        fb.pausedStampFrame <= fb.afterFrames &&
        fb.afterFrames >= fb.gateFrames && fb.afterFrames - fb.gateFrames <= 5 &&
        fb.afterStep - fb.gateStep <= 30, `screenshot-frame-binding:${label}`);
      check(Number.isInteger(shot.attempts) && shot.attempts >= 1 && shot.attempts <= 2 &&
        run.retries?.screenshotAttempts?.[label] === shot.attempts &&
        Number.isFinite(shot.captureMs) && shot.captureMs >= 0 && shot.captureMs <= 65_000,
        `screenshot-retries:${label}`);
      check([shot.state, shot.after].every((s) => saneCamera(s?.camera)), `camera:${label}`);
      try {
        const png = await loadArtifact(shot.path);
        const hash = createHash('sha256').update(png).digest('hex');
        check(png.length >= 4096 && shot.bytes === png.length && shot.sha256 === hash && !hashes.has(hash) &&
          png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && png.toString('ascii', 12, 16) === 'IHDR' &&
          png.readUInt32BE(16) === shot.width && png.readUInt32BE(20) === shot.height &&
          shot.width >= 320 && shot.height >= 240, `screenshot-artifact:${label}`);
        hashes.add(hash);
      } catch { errors.add(`screenshot-artifact:${label}`); }
    }
  }
  check(finals.length === runs.length && finals.every((p, i) => finals.slice(0, i)
    .every((q) => distanceXZ(p, q) <= toleranceXZ)), 'repeatability');
  return { ok: errors.size === 0, errors: [...errors], toleranceXZ };
}
