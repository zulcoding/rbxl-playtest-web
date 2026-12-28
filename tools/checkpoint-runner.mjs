/**
 * Orchestration checkpoint gameplay (slice93): logika
 * runner yang sebelumnya inline di gameplay-checkpoint.mjs
 * diekstrak dengan dependensi terinjeksi (state/key/sleep/
 * now) supaya regresi P3 slice92 terkunci tes injeksi:
 * observasi prompt intermediate waitFor, scriptErrorsAfter
 * dari snapshot sesudah percobaan, dan baseline walk
 * sesudah interaksi prompt (teleport tidak dihitung WASD).
 * Perilaku identik slice92; judge murni tetap di
 * checkpoint-judge.mjs.
 */
import { holdMsFor, keyEventFor, promptVerdict } from './checkpoint-judge.mjs';

/** Riwayat observasi prompt: setiap snapshot yang diambil
 *  checkpoint dicatat, termasuk intermediate polling
 *  waitFor — prompt pernah terlihat tidak boleh berakhir
 *  none-visible. */
export function createPromptTracker() {
  let sawVisiblePrompt = false;
  return {
    get sawVisiblePrompt() { return sawVisiblePrompt; },
    note(s) {
      if ((s?.prompts?.visibleIds?.length ?? 0) > 0
        || (s?.prompts?.visibleDetails?.length ?? 0) > 0) {
        sawVisiblePrompt = true;
      }
      return s;
    },
  };
}

export async function waitForState({
  state, tracker, sleep, now = Date.now,
  label, predicate, timeoutMs, intervalMs = 500,
}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`timeoutMs ${label} tidak valid: ${timeoutMs}`);
  }
  const deadline = now() + timeoutMs;
  let last = null;
  let errors = 0;
  let lastError = null;
  const maxErrors = 3;
  while (now() < deadline) {
    try {
      last = await state();
      // Null saat boot bukan kegagalan evaluate.
      errors = 0;
      lastError = null;
    } catch (error) {
      if (error?.cdpClosed) throw error;
      lastError = error;
      if (++errors >= maxErrors) {
        throw new Error(`${label}: evaluate gagal ${errors} kali berturut-turut: `
          + `${error?.message ?? error}`, { cause: error });
      }
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    if (errors === 0 && last && predicate(tracker.note(last))) return last;
    await sleep(Math.min(intervalMs, remaining));
  }
  throw new Error(`timeout ${label}: ${JSON.stringify(last)}`
    + (errors ? `; evaluate terakhir: ${lastError?.message ?? lastError}` : ''),
    { cause: lastError });
}

// Dieksekusi di halaman via CDP, bukan di proses Node.
function visibleMainRect() {
  const selector = '[data-rbxl-hud] [data-class-name="ScreenGui"][data-name="DesaHijauUi"]'
    + ' [data-class-name="TextButton"]';
  for (const button of document.querySelectorAll(selector)) {
    if (button.textContent.trim() !== 'MAIN') continue;
    const rect = button.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    let visible = true;
    for (let el = button; el; el = el.parentElement) {
      const css = getComputedStyle(el);
      if (css.display === 'none' || css.visibility !== 'visible'
        || Number(css.opacity) <= 0.05) {
        visible = false;
        break;
      }
    }
    if (visible) return { x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2 };
  }
  return null;
}

/** MAIN wajib terlihat sebelum klik, hilang sesudah klik. */
export async function dismissStartMenuStep({ evaluate, click, sleep,
  now = Date.now, timeoutMs = 15_000, pollMs = 250, retryMs = 1_000 }) {
  const deadline = now() + timeoutMs;
  let attempts = 0;
  let retryAt = -Infinity;
  while (now() < deadline) {
    const rect = await evaluate(`(${visibleMainRect.toString()})()`);
    const observedAt = now();
    if (observedAt >= deadline) break;
    if (rect === null) {
      return attempts > 0
        ? { dismissed: true, reason: 'main-dismissed', attempts }
        : { dismissed: false, reason: 'main-missing', attempts };
    }
    if (!Number.isFinite(rect?.x) || !Number.isFinite(rect?.y)) {
      throw new Error('snapshot posisi MAIN tidak valid');
    }
    if (observedAt >= retryAt) {
      await click(rect);
      attempts++;
      // Tunggu animasi UI sebelum mengulang klik (~0,5 dtk di Desa).
      retryAt = now() + retryMs;
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
  }
  return { dismissed: false, reason: 'main-not-dismissed', attempts };
}

/** getState().hud.visibleTexts memberi teks asli, bukan teks CSS
 *  yang bisa terpotong. DesaHijauStartQuestUi: Progress event
 *  menulis "2. Kasih berry ke kelinci  0/15" (versi awal tanpa 2.). */
export function readDesaQuestProgress(texts) {
  const labels = Array.isArray(texts) ? texts.filter((h) =>
    h?.screenGuiName === 'DesaHijauUi' && h.className === 'TextLabel'
    && typeof h.text === 'string'
    && /^(?:2\.\s+)?Kasih berry ke kelinci\b/.test(h.text.trim())) : [];
  if (labels.length !== 1) return null;
  const match = /^(?:2\.\s+)?Kasih berry ke kelinci\s+(0|[1-9]\d?)\/(15)(?:\s+(OK))?$/
    .exec(labels[0].text.trim());
  if (!match) return null;
  const fed = Number(match[1]);
  const total = Number(match[2]);
  if (fed > total || (match[3] && fed !== total)) return null;
  return { fed, total };
}

async function sampleState(state) {
  try { return await state(); }
  catch (error) {
    if (error?.cdpClosed) throw error;
    return null;
  }
}

/** Tahan tombol selama `hold` berjalan; keyUp wajib
 *  terkirim walau hold melempar (slice95) — tombol yang
 *  nyangkut menekan terus dan mengontaminasi langkah
 *  checkpoint berikutnya. Error asli tetap merambat. */
async function pressKey({ key, code, k, vk, hold }) {
  let holdError;
  try {
    // Coba keyUp juga bila ACK keyDown gagal (input bisa sudah tiba).
    await key('keyDown', code, k, vk);
    await hold();
  } catch (e) {
    holdError = e;
  }
  try {
    await key('keyUp', code, k, vk);
  } catch (upError) {
    // Dua kegagalan: jangan timpa error asli (Astra P3).
    if (holdError) {
      throw new AggregateError(
        [holdError, upError], 'hold dan keyUp sama-sama gagal');
    }
    throw upError;
  }
  if (holdError) throw holdError;
}

/** Satu percobaan prompt: tekan tombol prompt terlihat
 *  pertama (tahan sesuai HoldDuration), verdict dari
 *  snapshot sesudahnya. */
export async function attemptPrompt({ state, key, sleep, tracker,
  targetId = null, press = true }) {
  const before = tracker.note(await state());
  const allVisible = before?.prompts?.visibleDetails ?? [];
  const visible = targetId
    ? allVisible.filter((v) => v.id === targetId) : allVisible;
  const dispatchesBefore = before?.prompts?.dispatches ?? 0;
  let pressed = null;
  if (press && visible.length > 0) {
    const target = visible[0];
    const ev = keyEventFor(target.keyboardKeyCode);
    pressed = { id: target.id, keyCode: target.keyboardKeyCode,
      code: ev.code, holdDuration: target.holdDuration };
    await pressKey({
      key, code: ev.code, k: ev.key, vk: ev.vk,
      hold: () => sleep(holdMsFor(target.holdDuration)),
    });
    await sleep(1_000);
  }
  const after = tracker.note(await state());
  return {
    census: after?.prompts?.census ?? null,
    visibleIds: after?.prompts?.visibleIds ?? [],
    pressed,
    lastDispatchedPromptId:
      after?.prompts?.lastDispatchedPromptId ?? null,
    scriptErrorsAfter: after?.scriptErrors ?? null,
    dispatchesBefore,
    dispatchesAfter: after?.prompts?.dispatches ?? 0,
    triggers: after?.prompts?.triggers ?? null,
    verdict: promptVerdict({
      census: after?.prompts?.census,
      visibleCount: visible.length,
      afterVisibleCount: after?.prompts?.visibleIds?.length ?? 0,
      targetId: pressed?.id ?? null,
      lastDispatchedPromptId:
        after?.prompts?.lastDispatchedPromptId ?? null,
      dispatchesBefore,
      dispatchesAfter: after?.prompts?.dispatches ?? 0,
      // Riwayat sebelum percobaan ini: observasi positif
      // percobaan ini sendiri ditangani visibleCount/
      // afterVisibleCount; sawVisible menangkap yang lama.
      sawVisible: tracker.sawVisiblePrompt
        && visible.length === 0
        && (after?.prompts?.visibleIds?.length ?? 0) === 0,
    }),
    sawVisiblePrompt: tracker.sawVisiblePrompt,
  };
}

/** Langkah walk WASD: baseline diambil tepat sebelum
 *  keyDown (sesudah interaksi prompt spawn), jadi
 *  teleport akibat prompt tidak terhitung displacement. */
export async function runWalkStep({
  state, key, sleep, tracker, waitFor, fallbackPosition,
  walkMs = 4_000,
}) {
  const walkStart = tracker.note(await state())?.position
    ?? fallbackPosition;
  await pressKey({
    key, code: 'KeyW', k: 'w', vk: 87,
    hold: () => sleep(walkMs),
  });
  const walked = tracker.note(
    await waitFor('walk stop', (s) => s.grounded, 60_000));
  return {
    from: walkStart, to: walked.position,
    dxz: Math.hypot(walked.position.x - walkStart.x,
      walked.position.z - walkStart.z),
    stepCount: walked.stepCount,
  };
}

/** Judge akhir checkpoint: semua kanal wajib bersih,
 *  termasuk scriptErrorsAfter percobaan prompt terakhir. */
export function checkpointPass(input) {
  // Telemetry rusak (slice96): kanal hilang/null, angka
  // NaN, atau string yang terkoersi ('3' > 2) adalah
  // fail eksplisit — bukan throw, bukan pass.
  const { ready, walk, air, peak, baseY, landed, prompt,
    requireTriggered } =
    input ?? {};
  return ready?.spawn?.fallback === false
    && ready.scriptErrors === 0
    && Number.isFinite(walk?.dxz) && walk.dxz > 2
    && air === true
    && Number.isFinite(peak) && Number.isFinite(baseY)
    && peak > baseY + 1
    && landed?.grounded === true && landed.scriptErrors === 0
    // Whitelist (slice95): verdict hilang/asing dari
    // telemetry rusak tidak boleh lolos sebagai pass.
    && (prompt?.verdict === 'triggered'
      || (!requireTriggered
        && prompt?.verdict === 'none-visible'))
    && prompt.scriptErrorsAfter === 0;
}

/** Transisi walk -> jump (Astra R1 P1 slice93): baseY
 *  jump wajib dari posisi akhir walk (walk.to.y), bukan
 *  snapshot lama. Satu fungsi production supaya kontrak
 *  return-shape terkunci tes injeksi. */
export async function runWalkJumpStep({
  state, key, sleep, tracker, waitFor, fallbackPosition,
  walkMs = 4_000, now = Date.now, jumpTimeoutMs = 30_000,
}) {
  const walk = await runWalkStep({
    state, key, sleep, tracker, waitFor, fallbackPosition, walkMs,
  });
  const baseY = walk.to.y;
  let peak = baseY;
  let air = false;
  await pressKey({
    key, code: 'Space', k: ' ', vk: 32,
    hold: async () => {
      // Deadline mulai sesudah keyDown terkirim, bukan
      // sebelum (Astra P3): latensi keyDown tidak
      // memakan jendela deteksi airborne.
      const jumpDeadline = now() + jumpTimeoutMs;
      while (now() < jumpDeadline) {
        const s = tracker.note(await sampleState(state));
        const remaining = jumpDeadline - now();
        if (remaining <= 0) break;
        if (s) {
          peak = Math.max(peak, s.position.y);
          if (!s.grounded) air = true;
          if (air && s.grounded) break;
        }
        await sleep(Math.min(200, remaining));
      }
    },
  });
  const landed = tracker.note(
    await waitFor('landed', (s) => s.grounded, 60_000));
  return {
    walk,
    jump: {
      baseY, peak, air, landedY: landed.position.y,
      grounded: landed.grounded, scriptErrors: landed.scriptErrors,
      visiblePrompts: landed.prompts?.visibleIds,
    },
    landed,
  };
}

/** Tombol WASD untuk bergerak dari position ke target
 *  relatif yaw kamera (slice121): forward=(-sin,-cos),
 *  right=(cos,-sin) sama seperti controller. Komponen
 *  ternormalisasi di bawah ambang diabaikan supaya tidak
 *  zigzag; minimal satu tombol selalu dipilih. */
export function steerKeys({ position, yaw, target }) {
  const dx = target[0] - position.x;
  const dz = target[2] - position.z;
  const len = Math.hypot(dx, dz);
  if (!Number.isFinite(len) || len === 0) return [];
  const ux = dx / len;
  const uz = dz / len;
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  const f = ux * -sin + uz * -cos;
  const r = ux * cos + uz * -sin;
  const keys = [];
  if (f > 0.35) keys.push('KeyW');
  else if (f < -0.35) keys.push('KeyS');
  if (r > 0.35) keys.push('KeyD');
  else if (r < -0.35) keys.push('KeyA');
  if (keys.length === 0) {
    keys.push(Math.abs(f) >= Math.abs(r)
      ? (f >= 0 ? 'KeyW' : 'KeyS') : (r >= 0 ? 'KeyD' : 'KeyA'));
  }
  return keys;
}

const KEY_EVENTS = {
  KeyW: ['w', 87], KeyA: ['a', 65], KeyS: ['s', 83],
  KeyD: ['d', 68], Space: [' ', 32],
};

/** Jalan WASD asli menuju prompt Enabled terdekat
 *  (slice121) sampai prompt terlihat — tanpa teleport.
 *  Steering dihitung ulang tiap poll dari census.nearest
 *  .position + yaw kamera; tombol dilepas semua di akhir
 *  apa pun hasilnya. Macet (posisi nyaris diam padahal
 *  tombol ditekan) -> lompat Space sekali per episode.
 *  Di dalam jarak aktivasi tapi belum terlihat (LOS/
 *  kamera) -> strafe bergantian mencari sudut pandang.
 *  Berhenti jujur: timeout / tidak ada nearest / posisi
 *  target rusak, dengan jarak awal-akhir-minimum. */
async function walkStep({
  state, key, sleep, tracker, now = Date.now,
  timeoutMs = 240_000, pollMs = 400, stuckMs = 4_000,
  resolveTarget, initialState, requireWalkEvidence = false,
}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0
    || !Number.isFinite(pollMs) || pollMs <= 0) {
    throw new Error(`timeoutMs/pollMs walk-to-prompt tidak valid: ${timeoutMs}/${pollMs}`);
  }
  // WalkSpeed Desa/default controller: 16 stud/dtk.
  const speed = 16;
  const deadline = now() + timeoutMs;
  let startDistance = null;
  let minDistance = null;
  let endDistance = null;
  let targetId = null;
  let polls = 0;
  let stuckJumps = 0;
  let previousPosition = null;
  let pulseMs = 0;
  let movementPolls = 0;
  let pathXZ = 0;
  let maxDeltaXZ = 0;
  let travelRequired = false;
  let lastMovePos = null;
  let lastMoveAt = null;
  let invisibleSince = null;
  let strafeFlip = 1;
  const result = (reached, reason) => ({ reached, reason, targetId,
    startDistance, endDistance, minDistance, polls, stuckJumps,
    movementPolls, pathXZ, maxDeltaXZ });
  while (now() < deadline) {
    const s = tracker.note(polls === 0 && initialState !== undefined
      ? initialState : await sampleState(state));
    const observedAt = now();
    if (observedAt >= deadline) break;
    polls++;
    if (!finitePosition(s?.position)) {
      if (requireWalkEvidence) return result(false, 'walk-position-unavailable');
      previousPosition = null;
      await sleep(Math.min(pollMs, deadline - observedAt));
      continue;
    }
    const nearest = resolveTarget(s, targetId);
    if (!nearest?.id || !Number.isFinite(nearest.distance)
      || !Array.isArray(nearest.position) || nearest.position.length !== 3
      || !nearest.position.every(Number.isFinite)) {
      return result(false, 'no-nearest-target');
    }
    const activationDistance = nearest.maxActivationDistance;
    if (requireWalkEvidence && (!Number.isFinite(activationDistance)
      || activationDistance <= 0 || nearest.distance < 0)) {
      return result(false, 'walk-distance-unavailable');
    }
    const activation = activationDistance || 10;
    if (startDistance === null) {
      startDistance = nearest.distance;
      travelRequired = startDistance > activation;
    }
    if (requireWalkEvidence && targetId !== null && nearest.id !== targetId) {
      return result(false, 'walk-target-changed');
    }
    targetId = nearest.id;
    endDistance = nearest.distance;
    minDistance = Math.min(minDistance ?? endDistance, endDistance);
    if (previousPosition) {
      const delta = distanceXZ(s.position, previousPosition);
      maxDeltaXZ = Math.max(maxDeltaXZ, delta);
      if (pulseMs > 0 && delta >= 0.1) {
        movementPolls++;
        pathXZ += delta;
      }
      // Durasi pulsa WASD, bukan latensi polling CDP. Toleransi 2
      // stud untuk batas frame controller (0,1 dtk = 1,6 stud)
      // dan input ACK; menolak lompatan posisi seukuran satu leg.
      const maxAllowed = pulseMs > 0 ? speed * pulseMs / 1_000 + 2 : 0.1;
      if (requireWalkEvidence && travelRequired && delta > maxAllowed) {
        return result(false, 'walk-displacement');
      }
    }
    if (nearest.reached) {
      if (requireWalkEvidence && endDistance > activation) {
        return result(false, 'walk-outside-activation');
      }
      if (requireWalkEvidence && travelRequired && movementPolls < 3) {
        return result(false, 'walk-insufficient-movement');
      }
      return result(true, nearest.reason ?? 'visible');
    }
    previousPosition = { ...s.position };
    if (!lastMovePos || distanceXZ(s.position, lastMovePos) > 0.5) {
      lastMovePos = previousPosition;
      lastMoveAt = observedAt;
    }
    const withinActivation = nearest.distance <= activation;
    if (withinActivation) invisibleSince ??= observedAt;
    else invisibleSince = null;
    const strafe = withinActivation && observedAt - invisibleSince > 6_000;
    let wanted;
    if (strafe) {
      // Dekat tapi tak terlihat: strafe cari LOS/kamera.
      strafeFlip = -strafeFlip;
      wanted = [strafeFlip > 0 ? 'KeyD' : 'KeyA'];
      invisibleSince = observedAt;
    } else {
      wanted = steerKeys({ position: s.position,
        yaw: s.camera?.yaw ?? 0, target: nearest.position });
    }
    // Dekat target, tempuh ~65% jarak (minimum 50ms), bukan
    // 6,4 stud penuh yang bisa bolak-balik melewati radius 2,5.
    const pulse = !strafe && nearest.distance <= Math.max(8, 2 * activation)
      ? Math.min(pollMs, Math.max(50, 650 * nearest.distance / speed))
      : pollMs;
    pulseMs = 0;
    if (wanted.length === 0) {
      await sleep(Math.min(pollMs, deadline - observedAt));
      continue;
    }
    if (observedAt - lastMoveAt > stuckMs) {
      stuckJumps++;
      lastMoveAt = observedAt;
      wanted.push('Space');
    }
    const held = [];
    const errors = [];
    try {
      for (const code of wanted) {
        if (now() >= deadline) break;
        const [k, vk] = KEY_EVENTS[code];
        held.push(code); // coba lepas meski ACK keyDown gagal
        await key('keyDown', code, k, vk);
      }
      pulseMs = Math.max(0, Math.min(pulse, deadline - now()));
      if (pulseMs > 0) await sleep(pulseMs);
    } catch (error) {
      errors.push(error);
    } finally {
      // Tidak ada tombol tertahan saat menunggu state CDP berikutnya.
      for (const code of held) {
        const [k, vk] = KEY_EVENTS[code];
        try { await key('keyUp', code, k, vk); }
        catch (error) { errors.push(error); }
      }
    }
    if (errors.length) {
      throw new AggregateError(errors, 'pulsa WASD walk-to-prompt gagal');
    }
  }
  return result(false, 'timeout');
}

function finitePosition(p) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) && Number.isFinite(p?.z);
}

function distanceXZ(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Jalan WASD ke prompt Enabled terdekat (slice121). */
export function walkToPromptStep(opts) {
  return walkStep({ ...opts, resolveTarget: (s, prevId) => {
    const n = s.prompts?.census?.nearest ?? null;
    if (!n) {
      // Census bisa kosong tepat saat target terlihat.
      return !opts.requireWalkEvidence && prevId
        && (s.prompts?.visibleIds ?? []).includes(prevId)
        ? { id: prevId, distance: 0, position: [0, 0, 0],
          reached: true, reason: 'visible' } : null;
    }
    return { ...n, reached: Boolean(n.id)
      && (s.prompts?.visibleIds ?? []).includes(n.id),
      reason: 'visible' };
  } });
}

/** Jalan WASD ke posisi dunia tetap (slice122, reuse
 *  steering/stuck/strafe walk-to-prompt): sampai bila
 *  jarak XZ <= radius. Tanpa teleport. */
export function walkToTargetStep({ targetPosition, radius = 2.5,
  targetId = 'target', ...opts }) {
  if (!Array.isArray(targetPosition) || targetPosition.length !== 3
    || ![...targetPosition].every(Number.isFinite)
    || !Number.isFinite(radius) || radius <= 0) {
    return Promise.reject(new Error(
      `target walk-to-target tidak valid: ${targetPosition}/${radius}`));
  }
  return walkStep({ ...opts, resolveTarget: (s) => {
    const distance = Math.hypot(s.position.x - targetPosition[0],
      s.position.z - targetPosition[2]);
    return { id: targetId, distance, position: targetPosition,
      maxActivationDistance: radius,
      reached: distance <= radius, reason: 'in-radius' };
  } });
}

/** Orchestration CLI checkpoint (slice122, P3 permanen):
 *  urutan spawn prompt -> walk-to-prompt -> retry ->
 *  walk/jump -> landed prompt -> pass, persis perilaku
 *  gameplay-checkpoint.mjs slice121 tapi terinjeksi dan
 *  terkunci tes, bukan hanya manual CLI. */
export async function runCheckpointOrchestration({
  state, key, sleep, tracker, waitFor, ready,
  walkToPrompt = false, walkTimeoutMs = 240_000,
  now = Date.now,
}) {
  const attempt = (opts = {}) => attemptPrompt({
    state, key, sleep, tracker, ...opts });
  const spawnTargetId = walkToPrompt
    ? ready.prompts?.census?.nearest?.id ?? null : null;
  let prompt = { ...(await attempt(walkToPrompt
    ? { targetId: spawnTargetId, press: Boolean(spawnTargetId) }
    : {})), phase: 'spawn' };
  let walkTo = null;
  if (walkToPrompt && prompt.verdict !== 'triggered') {
    walkTo = await walkToPromptStep({
      state, key, sleep, tracker, now, timeoutMs: walkTimeoutMs });
    if (walkTo.reached) {
      const targetId = walkTo.targetId;
      prompt = { ...(await attempt({ targetId })),
        phase: 'walk-to-prompt' };
      if (prompt.verdict === 'failed' && !prompt.pressed
        && prompt.visibleIds.includes(targetId)) {
        prompt = { ...(await attempt({ targetId })),
          phase: 'walk-to-prompt-retry' };
      }
    } else {
      prompt = { ...(await attempt({
        targetId: walkTo.targetId, press: false })),
        phase: 'walk-to-prompt-unreached' };
    }
  }
  if (!walkToPrompt && prompt.phase === 'spawn'
    && prompt.verdict === 'failed' && !prompt.pressed
    && prompt.visibleIds.length > 0) {
    prompt = { ...(await attempt()), phase: 'spawn-retry' };
  }
  const { walk, jump, landed } = await runWalkJumpStep({
    state, key, sleep, tracker, waitFor, now,
    fallbackPosition: ready.position });
  if (prompt.verdict === 'none-visible' && !walkToPrompt) {
    prompt = { ...(await attempt()), phase: 'landed' };
    if (prompt.verdict === 'failed' && !prompt.pressed
      && prompt.visibleIds.length > 0) {
      prompt = { ...(await attempt()), phase: 'landed-retry' };
    }
  }
  const pass = checkpointPass({
    ready, walk, air: jump.air, peak: jump.peak,
    baseY: jump.baseY, landed, prompt,
    requireTriggered: walkToPrompt });
  return { prompt, walkToPrompt: walkTo, walk, jump, pass };
}

/** Golden quest Desa penuh (slice122): spawn -> jalan
 *  WASD ke prompt berry terdekat (objective) -> E ->
 *  CarryDot terlihat (carrying) -> jalan WASD ke NPC
 *  kelinci -> FeedHitbox Touched mengonsumsi berry ->
 *  CarryDot tersembunyi dan counter 0/15 -> 1/15.
 *  Tanpa teleport; fail-closed tiap fase dengan alasan. */
export async function runDesaQuestStep({
  state, key, sleep, tracker, now = Date.now,
  rabbitPosition, rabbitRadius = 2.5,
  walkTimeoutMs = 240_000, feedTimeoutMs = 15_000,
  pollMs = 400,
}) {
  const phases = {};
  const fail = (reason) => ({ pass: false, reason, phases });
  const spawn = tracker.note(await state());
  const baseline = spawn?.questProgress;
  phases.spawn = { position: spawn?.position ?? null,
    carryDot: spawn?.carryDot ?? null,
    questProgress: baseline ?? null,
    scriptErrors: spawn?.scriptErrors ?? null,
    dispatches: spawn?.prompts?.dispatches ?? null };
  if (spawn?.spawn?.fallback !== false
    || spawn?.scriptErrors !== 0
    || spawn?.carryDot?.present !== true
    || spawn?.carryDot?.visible !== false) {
    return fail('spawn-state');
  }
  if (!validQuestProgress(baseline)) return fail('quest-progress-unavailable');
  if (baseline.fed !== 0) return fail('quest-progress-baseline');
  const walkBerry = await walkToPromptStep({
    state, key, sleep, tracker, now,
    timeoutMs: walkTimeoutMs, pollMs,
    initialState: spawn, requireWalkEvidence: true });
  phases.walkToBerry = walkBerry;
  if (!walkBerry.reached) return fail('berry-unreached');
  if (!String(walkBerry.targetId).includes('ambilberryprompt')) {
    return fail('berry-target');
  }
  const prompt = await attemptPrompt({
    state, key, sleep, tracker, targetId: walkBerry.targetId });
  phases.prompt = prompt;
  if (prompt.verdict !== 'triggered') return fail('berry-prompt');
  const carrying = tracker.note(await state());
  phases.carrying = { carryDot: carrying?.carryDot ?? null,
    position: carrying?.position ?? null,
    questProgress: carrying?.questProgress ?? null };
  if (carrying?.carryDot?.present !== true || carrying.carryDot.visible !== true) {
    return fail('carry-not-visible');
  }
  if (!validQuestProgress(carrying.questProgress)) return fail('quest-progress-unavailable');
  if (carrying.questProgress.fed !== baseline.fed) return fail('quest-progress-baseline');
  const walkRabbit = await walkToTargetStep({
    state, key, sleep, tracker, now,
    timeoutMs: walkTimeoutMs, pollMs,
    targetPosition: rabbitPosition, radius: rabbitRadius,
    targetId: 'kelinciberry', initialState: carrying, requireWalkEvidence: true });
  phases.walkToRabbit = walkRabbit;
  if (!walkRabbit.reached) return fail('rabbit-unreached');
  if (walkRabbit.startDistance <= rabbitRadius) return fail('rabbit-already-in-radius');
  // CarryDot bisa memudar sendiri. Hanya counter dari Progress
  // event yang membuktikan feed; kedua tanda HUD tetap wajib.
  const deadline = now() + feedTimeoutMs;
  let sawFeedHud = false;
  let lastFeedProgress = null;
  phases.fed = null;
  while (now() < deadline) {
    const sample = await sampleState(state);
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const s = tracker.note(sample);
    if (finitePosition(s?.position)
      && Math.hypot(s.position.x - rabbitPosition[0],
        s.position.z - rabbitPosition[2]) <= rabbitRadius
      && s.carryDot?.present === true && s.carryDot.visible === false
      && s.progressBar?.present === true && s.progressBar.visible === true) {
      sawFeedHud = true;
      if (validQuestProgress(s.questProgress)) {
        lastFeedProgress = s.questProgress;
        if (s.questProgress.fed === baseline.fed + 1) {
          phases.fed = { position: s.position, carryDot: s.carryDot,
            progressBar: s.progressBar, questProgress: s.questProgress,
            scriptErrors: s.scriptErrors, dispatches: s.prompts?.dispatches ?? null };
          if (s.scriptErrors !== 0) return fail('script-errors');
          return { pass: true, reason: 'quest-complete', phases };
        }
      }
    }
    await sleep(Math.min(pollMs, remaining));
  }
  if (!sawFeedHud) return fail('feed-not-consumed');
  phases.lastFeedProgress = lastFeedProgress;
  return fail(lastFeedProgress ? 'quest-progress-not-advanced' : 'quest-progress-unavailable');
}

function validQuestProgress(progress) {
  return progress?.total === 15 && Number.isInteger(progress.fed)
    && progress.fed >= 0 && progress.fed <= progress.total;
}
