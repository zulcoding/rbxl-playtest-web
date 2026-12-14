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
