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
  let fresh = false;
  while (now() < deadline) {
    try {
      last = await state(deadline - now());
      // Null saat boot bukan kegagalan evaluate.
      fresh = true;
      errors = 0;
      lastError = null;
    } catch (error) {
      if (error?.cdpClosed) throw error;
      fresh = false;
      lastError = error;
      if (error?.cdpTimeout) errors = 0; // renderer lambat, socket sehat
      else if (++errors >= maxErrors) {
        throw new Error(`${label}: evaluate gagal ${errors} kali berturut-turut: `
          + `${error?.message ?? error}`, { cause: error });
      }
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    if (fresh && last && predicate(tracker.note(last))) return last;
    await sleep(Math.min(intervalMs, remaining));
  }
  throw new Error(`timeout ${label}: ${JSON.stringify(last)}`
    + (lastError ? `; evaluate terakhir: ${lastError?.message ?? lastError}` : ''),
    { cause: lastError });
}

// Dieksekusi di halaman via CDP, bukan di proses Node.
export function visibleDesaButtonRect(text) {
  const selector = '[data-rbxl-hud] [data-class-name="ScreenGui"][data-name="DesaHijauUi"]'
    + ' [data-class-name="TextButton"]';
  for (const button of document.querySelectorAll(selector)) {
    if (button.textContent.trim() !== text) continue;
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

/** Polling CDP yang dibatasi deadline tanpa mematikan socket sehat. */
export async function evaluateCheckpoint(cdp, expression, remainingMs) {
  try {
    return await cdp.evaluate(expression,
      Math.min(30_000, remainingMs ?? 30_000), { fatalTimeout: false });
  } catch (cause) {
    if (!cdp.closed) throw cause;
    const error = new Error(`CDP checkpoint tertutup: ${cause.message}`, { cause });
    error.cdpClosed = true;
    throw error;
  }
}

/** Kirim kedua event sebelum menunggu ACK pertama: elemen HUD bisa
 *  diganti renderer di antara ACK press dan dispatch release. */
export async function clickDesaButton(send, { x, y }, budgetMs, label = 'MAIN') {
  const results = await Promise.allSettled(['mousePressed', 'mouseReleased'].map(
    async (type) => send('Input.dispatchMouseEvent', {
      type, x, y, button: 'left', clickCount: 1,
    }, budgetMs, { fatalTimeout: false })));
  const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
  if (errors.length) throw new AggregateError(errors, `klik ${label} gagal`);
}

export { clickDesaButton as clickMain };

/** MAIN visible -> CDP click -> hidden. Animasi Desa 0,5 detik sim
 *  mengambil >=20 detik wall pada frame 4 detik (cap sim 0,1/frame).
 *  Beri ruang untuk HUD flush, tetapi jangan tunggu renderer macet. */
export async function dismissStartMenuStep({ evaluate, click, sleep,
  now = Date.now, timeoutMs = 75_000, stallMs = 16_000, pollMs = 250 }) {
  const deadline = now() + timeoutMs;
  let attempts = 0;
  let lastSim = -1;
  let lastProgressAt = now();
  let clickedAtFrame = null;
  let clicksBefore = null;
  let activatedAtSim = null;
  const result = (dismissed, reason) => ({ dismissed, reason, attempts });
  while (now() < deadline && now() < lastProgressAt + stallMs) {
    let sample;
    try {
      sample = await evaluate(`({ rect: (${visibleDesaButtonRect.toString()})('MAIN'),
        clicks: window.__playtest?.hud?.stats?.clicks,
        ...window.__playtest?.bridge?.checkpointState() })`,
      Math.min(deadline, lastProgressAt + stallMs) - now());
    } catch (error) {
      if (error?.cdpClosed || !error?.cdpTimeout) throw error;
    }
    const observedAt = now();
    if (observedAt >= deadline) break;
    if (observedAt >= lastProgressAt + stallMs) return result(false, 'main-frames-stalled');
    if (sample) {
      const { rect, clicks, completedFrame, simSeconds } = sample;
      if (!Number.isSafeInteger(clicks) || !Number.isSafeInteger(completedFrame)
        || !Number.isFinite(simSeconds) || simSeconds < lastSim) {
        throw new Error('snapshot MAIN tidak valid');
      }
      if (simSeconds > lastSim) lastProgressAt = observedAt;
      lastSim = simSeconds;
      if (clicksBefore !== null && clicks > clicksBefore) activatedAtSim ??= simSeconds;
      if (rect === null) {
        if (!attempts) return result(false, 'main-missing');
        return activatedAtSim !== null ? result(true, 'main-dismissed')
          : result(false, 'main-not-activated');
      }
      if (!Number.isFinite(rect?.x) || !Number.isFinite(rect?.y)) {
        throw new Error('snapshot posisi MAIN tidak valid');
      }
      if (activatedAtSim !== null && simSeconds - activatedAtSim >= 1.5) break;
      // Satu retry hanya bila HUD belum menerima klik, setelah beberapa
      // frame sempat memproses input. Klik yang diterima tidak diulang.
      if (activatedAtSim === null && attempts < 2
        && (clickedAtFrame === null || completedFrame - clickedAtFrame >= 3)) {
        clicksBefore ??= clicks;
        clickedAtFrame = completedFrame;
        await click(rect, Math.min(deadline, lastProgressAt + stallMs) - now());
        attempts++;
      }
    }
    const remaining = Math.min(deadline, lastProgressAt + stallMs) - now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
  }
  return result(false, now() < deadline && now() >= lastProgressAt + stallMs
    ? 'main-frames-stalled' : 'main-not-dismissed');
}

/** getState().hud.visibleTexts memberi teks asli, bukan teks CSS
 *  yang bisa terpotong. DesaHijauStartQuestUi: Progress event
 *  menulis "2. Kasih berry ke kelinci  0/15" (versi awal tanpa 2.). */
export function readDesaQuestProgress(texts, hiddenOnly = false) {
  const labels = Array.isArray(texts) ? texts.filter((h) =>
    h?.screenGuiName === 'DesaHijauUi' && h.className === 'TextLabel'
    && typeof h.text === 'string'
    && /^(?:2\.\s+)?Kasih berry ke kelinci\b/.test(h.text.trim())) : [];
  if (labels.length !== 1 || (hiddenOnly && labels[0].ancestorHidden !== true)) return null;
  const match = /^(?:2\.\s+)?Kasih berry ke kelinci\s+(0|[1-9]\d?)\/(15)(?:\s+(OK))?$/
    .exec(labels[0].text.trim());
  if (!match) return null;
  const fed = Number(match[1]);
  const total = Number(match[2]);
  if (fed > total || (match[3] && fed !== total)) return null;
  return { fed, total };
}

/** Dieksekusi di halaman. DesaHijauStartQuestUi mencetak payload
 *  Progress setelah menulis counter. Jangan cari kecocokan lama
 *  bila event terakhir rusak atau berbeda. */
export function readDesaBerryEvent(output) {
  if (!Array.isArray(output)) return null;
  const events = output.filter((line) => typeof line === 'string'
    && line.startsWith('[print] Quest berry'));
  const match = /^\[print\] Quest berry\t(0|[1-9]\d*)\t(0|[1-9]\d*)\t(true|false)$/.exec(events.at(-1));
  return match ? { count: events.length, fed: Number(match[1]),
    carrying: Number(match[2]), befriended: match[3] === 'true' } : null;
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
export async function attemptPrompt(opts) {
  const { state, tracker } = opts;
  const before = tracker.note(await state());
  return attemptPromptFrom(before, opts);
}

async function attemptPromptFrom(before, { state, key, sleep, tracker,
  targetId = null, press = true }) {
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
const WALK_SPEED = 16;
const STEP_HZ = 60;
const POSITION_EPS = 0.05;
const MIN_PULSE_MS = 20;

function motionSample(s) {
  const m = s?.motion;
  return finitePosition(s?.position) && Number.isFinite(s.camera?.yaw)
    && [s.stepCount, m?.steps, m?.teleports, m?.respawns, m?.startedFrame, m?.completedFrame]
      .every((v) => Number.isSafeInteger(v) && v >= 0)
    && m.steps <= s.stepCount && m.completedFrame <= m.startedFrame
    && Number.isFinite(m.x) && Number.isFinite(m.z);
}

function movementEvidence(before, after, pulse) {
  const a = before.motion, b = after.motion;
  const steps = after.stepCount - before.stepCount;
  const manualSteps = b.steps - a.steps;
  const dx = after.position.x - before.position.x;
  const dz = after.position.z - before.position.z;
  const delta = Math.hypot(dx, dz);
  if (steps < 0 || manualSteps < 0 || manualSteps > steps) return 'walk-controller-steps';
  if (b.teleports !== a.teleports || b.respawns !== a.respawns) return 'walk-displacement';
  if (!pulse) return delta > POSITION_EPS || manualSteps > 0 ? 'walk-uncommanded' : null;
  if (delta > POSITION_EPS && manualSteps === 0) return 'walk-controller-steps';
  if (Math.hypot(dx - (b.x - a.x), dz - (b.z - a.z)) > POSITION_EPS) {
    return 'walk-displacement';
  }
  // ACK release bounds the wall-time the keys could actually have
  // been held. One captured bridge frame (cap 0.1s) can drain after
  // release. Neither slack nor ACK latency can grant manual steps.
  const maxDelta = WALK_SPEED * Math.min(manualSteps / STEP_HZ, pulse.heldMs / 1_000 + 0.1);
  if (delta > maxDelta + POSITION_EPS) return 'walk-displacement';
  const sin = Math.sin(before.camera.yaw), cos = Math.cos(before.camera.yaw);
  const forward = Number(pulse.keys.includes('KeyW')) - Number(pulse.keys.includes('KeyS'));
  const right = Number(pulse.keys.includes('KeyD')) - Number(pulse.keys.includes('KeyA'));
  const vectors = [[-sin * forward, -cos * forward], [cos * right, -sin * right]];
  // A collision can block one world axis; an edge of a chord can
  // be captured alone. Bound each axis by all those possibilities.
  const seconds = maxDelta / WALK_SPEED;
  const axisFits = (deltaAxis, axis) => {
    const [a, b] = vectors.map((v) => v[axis]);
    const chord = (a + b) / (forward && right ? Math.SQRT2 : 1);
    return deltaAxis >= Math.min(a, b, chord, 0) * WALK_SPEED * seconds - POSITION_EPS
      && deltaAxis <= Math.max(a, b, chord, 0) * WALK_SPEED * seconds + POSITION_EPS;
  };
  if (!axisFits(dx, 0) || !axisFits(dz, 1)) return 'walk-direction';
  return null;
}

/** Snapshot motion minimal yang bisa dibandingkan lintas fase
 *  quest; null bila telemetry motion tidak tersedia/rusak. */
function motionSnapshot(s) {
  if (!motionSample(s)) return null;
  return { position: { ...s.position }, camera: { yaw: s.camera.yaw },
    stepCount: s.stepCount, motion: { ...s.motion } };
}

/** Counter teleport/respawn wajib sama dengan baseline spawn
 *  quest (bukan di-reseed tiap leg walk): handler prompt yang
 *  menulis CFrame sesudah E menaikkan counter walau posisi
 *  akhirnya kembali, dan leg walk berikutnya tidak boleh
 *  mensertifikasinya sebagai perjalanan WASD. */
function counterFailure(counterBaseline, sample) {
  const snap = motionSnapshot(sample);
  if (!snap) return 'quest-motion-unavailable';
  return snap.motion.teleports !== counterBaseline.teleports
    || snap.motion.respawns !== counterBaseline.respawns
    ? 'quest-counter-changed' : null;
}

/** Kontinuitas tanpa perintah WASD dari anchor fase sebelumnya:
 *  counter baseline quest + displacement/manual-steps nol.
 *  Dipakai menyeberangi prompt->carry dan reached->feed, di
 *  mana tidak ada tombol gerak yang sah. */
function continuityFailure(counterBaseline, anchor, sample) {
  const counter = counterFailure(counterBaseline, sample);
  if (counter) return counter;
  return movementEvidence(anchor, motionSnapshot(sample), null);
}

async function dispatchWalkPulse({ key, keys, sleep, now, deadline, dwellMs }) {
  const startedAt = now();
  const send = (type) => Promise.allSettled(keys.map(async (code) => {
    const [k, vk] = KEY_EVENTS[code];
    await key(type, code, k, vk);
  }));
  // Queue both chord edges without waiting on individual ACKs. The
  // planned dwell starts at dispatch, not at the last keyDown ACK.
  const down = send('keyDown');
  const errors = [];
  try {
    const hold = Math.min(startedAt + dwellMs, deadline) - now();
    if (hold > 0) await sleep(hold);
  } catch (error) {
    errors.push(error);
  }
  const releaseAt = now();
  const [downs, ups] = await Promise.all([down, send('keyUp').then((out) => ({ out, at: now() }))]);
  for (const ack of [...downs, ...ups.out]) {
    if (ack.status === 'rejected') errors.push(ack.reason);
  }
  if (errors.length) throw new AggregateError(errors, 'pulsa WASD walk-to-prompt gagal');
  return { keys, heldMs: ups.at - startedAt, releaseLagMs: ups.at - releaseAt };
}

async function settledWalkSample({ state, sleep, now, deadline }) {
  let drainFrame = null;
  while (now() < deadline) {
    const s = await sampleState(() => state(deadline - now()));
    if (now() >= deadline) break;
    if (!motionSample(s)) return s;
    // The first read after release can see a frame whose inputs were
    // captured before release but whose controller hasn't run yet.
    drainFrame ??= s.motion.startedFrame;
    if (s.motion.completedFrame >= drainFrame) return s;
    const remaining = deadline - now();
    if (remaining > 0) await sleep(Math.min(100, remaining));
  }
  return null;
}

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
  const deadline = now() + timeoutMs;
  let startDistance = null;
  let minDistance = null;
  let endDistance = null;
  let targetId = null;
  let polls = 0;
  let stuckJumps = 0;
  let previous = null;
  let pendingPulse = null;
  let movementPolls = 0;
  let movementSteps = 0;
  let pathXZ = 0;
  let maxDeltaXZ = 0;
  let travelRequired = false;
  let releaseLagMs = 0;
  let captureDwellMs = 0;
  let correctionLimit = Infinity;
  let reversals = 0;
  let lastMovePos = null;
  let lastMoveAt = null;
  let invisibleSince = null;
  let strafeFlip = 1;
  // Anchor kontinuitas fase berikutnya (quest): snapshot motion
  // poll terakhir, bukan baseline baru yang menelan teleport
  // di antara leg walk dan fase sesudahnya.
  let finalSample = null;
  const result = (reached, reason) => ({ reached, reason, targetId,
    startDistance, endDistance, minDistance, polls, stuckJumps,
    movementPolls, movementSteps, pathXZ, maxDeltaXZ, finalSample });
  while (now() < deadline) {
    const s = tracker.note(polls === 0 && initialState !== undefined ? initialState
      : pendingPulse && requireWalkEvidence ? await settledWalkSample({ state, sleep, now, deadline })
        : await sampleState(() => state(deadline - now())));
    const observedAt = now();
    if (observedAt >= deadline) break;
    polls++;
    finalSample = motionSnapshot(s);
    if (!finitePosition(s?.position)) {
      if (requireWalkEvidence) return result(false, 'walk-position-unavailable');
      previous = null;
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
    if (requireWalkEvidence && nearest.reason === 'visible') {
      // The overlay census is cached; bind distance to this avatar sample.
      nearest.distance = Math.hypot(s.position.x - nearest.position[0],
        s.position.y - nearest.position[1], s.position.z - nearest.position[2]);
    }
    if (startDistance === null) {
      startDistance = nearest.distance;
      travelRequired = !nearest.reached;
    }
    if (requireWalkEvidence && targetId !== null && nearest.id !== targetId) {
      return result(false, 'walk-target-changed');
    }
    targetId = nearest.id;
    endDistance = nearest.distance;
    minDistance = Math.min(minDistance ?? endDistance, endDistance);
    if (requireWalkEvidence && travelRequired && !motionSample(s)) {
      return result(false, 'walk-evidence-unavailable');
    }
    if (previous) {
      const delta = distanceXZ(s.position, previous.position);
      maxDeltaXZ = Math.max(maxDeltaXZ, delta);
      if (requireWalkEvidence) {
        const failure = movementEvidence(previous, s, pendingPulse);
        if (failure) return result(false, failure);
        if (pendingPulse) {
          const { dwellMs, heldMs } = pendingPulse;
          const manualSteps = s.motion.steps - previous.motion.steps;
          // Observe release tail, but don't mistake ACK transport time
          // with no walking for motion. Grow dwell only when no bridge
          // frame caught the chord (e.g. slow SwiftShader frames).
          releaseLagMs = Math.min(pendingPulse.releaseLagMs,
            Math.max(0, manualSteps * 1_000 / STEP_HZ - (heldMs - pendingPulse.releaseLagMs)));
          captureDwellMs = manualSteps === 0
            ? Math.min(12_000, Math.max(2 * dwellMs, 2 * captureDwellMs)) : 0;
          const [x, , z] = nearest.position;
          if (!nearest.reached && (x - previous.position.x) * (x - s.position.x)
            + (z - previous.position.z) * (z - s.position.z) < 0) {
            if (++reversals > 3) return result(false, 'walk-overshoot');
            // A correction must not mirror the full overshooting pulse.
            correctionLimit = Math.max(MIN_PULSE_MS, dwellMs / 2);
          } else {
            correctionLimit = Infinity;
            if (nearest.distance < Math.max(activation, startDistance) && delta >= 0.1) {
              reversals = 0;
            }
          }
        }
      }
      if (pendingPulse && delta >= 0.1) {
        movementPolls++;
        if (requireWalkEvidence) {
          movementSteps += s.motion.steps - previous.motion.steps;
        }
        pathXZ += delta;
      }
    }
    if (nearest.reached) {
      if (requireWalkEvidence && endDistance > activation) {
        return result(false, 'walk-outside-activation');
      }
      // Delayed key release can cover a short leg in two genuine
      // pulses; sustained manual steps are equivalent evidence.
      if (requireWalkEvidence && travelRequired && movementPolls < 3
        && movementSteps < 36) {
        return result(false, 'walk-insufficient-movement');
      }
      return result(true, nearest.reason ?? 'visible');
    }
    previous = s;
    if (!lastMovePos || distanceXZ(s.position, lastMovePos) > 0.5) {
      lastMovePos = s.position;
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
      ? Math.min(pollMs, Math.max(50, 650 * nearest.distance / WALK_SPEED))
      : pollMs;
    pendingPulse = null;
    if (wanted.length === 0) {
      await sleep(Math.min(pollMs, deadline - observedAt));
      continue;
    }
    if (observedAt - lastMoveAt > stuckMs) {
      stuckJumps++;
      lastMoveAt = observedAt;
      wanted.push('Space');
    }
    if (requireWalkEvidence) {
      const dwellMs = Math.min(correctionLimit, Math.max(MIN_PULSE_MS,
        pulse - releaseLagMs, captureDwellMs));
      pendingPulse = { ...await dispatchWalkPulse({ key, keys: wanted, sleep, now,
        deadline, dwellMs }), dwellMs };
      continue;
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
      const dwellMs = Math.max(0, Math.min(pulse, deadline - now()));
      if (dwellMs > 0) {
        pendingPulse = { dwellMs };
        await sleep(dwellMs);
      }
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

// ADR-0012: one isolated non-quest script in the byte-exact Desa export.
const CLOUD_ID = 'game/serverscriptservice/dh-awanserver';
const CLOUD_ERROR = `chunk "${CLOUD_ID}" failed: [string "${CLOUD_ID}"]:8: Malformed number`;
function desaScriptEvidence(s, isPinnedDesa) {
  const details = s?.scriptErrorDetails;
  if (!Array.isArray(details) || s.scriptErrors !== details.length) {
    return { ok: false, details: details ?? null, knownError: null };
  }
  const [error] = details;
  const knownError = isPinnedDesa && details.length === 1
    && error?.instanceId === CLOUD_ID && error.phase === 'compile'
    && error.context === 'server' && error.runContext === 'server'
    && error.message === CLOUD_ERROR ? error : null;
  return { ok: details.length === 0 || knownError !== null, details, knownError };
}

// DH_TitleHudCleaner pada ekspor ter-pin tetap mematikan BerryHUD
// setelah MAIN. display anak merekam Visible lokal, BUKAN visibilitas
// efektif. Wajib cocok dengan event baru dan label tugas terpisah.
function disabledBerryHud(s, dot, bar) {
  const matches = (el, active) => el?.present === true && el.visible === false
    && el.screenDisplay === 'none' && el.display === (active ? 'flex' : 'none');
  return matches(s?.carryDot, dot) && matches(s?.progressBar, bar);
}

function matchesBerryEvent(event, count, fed, carrying) {
  return Number.isSafeInteger(count) && count > 0 && event?.count === count
    && event.fed === fed && event.carrying === carrying && event.befriended === false;
}

function questHud(s, cleaned) {
  const hud = { carryDot: s?.carryDot ?? null, progressBar: s?.progressBar ?? null,
    questProgress: s?.questProgress ?? null };
  if (!cleaned) return hud;
  const hidden = s?.hiddenQuestProgress;
  hud.berryEvent = s?.berryEvent ?? null;
  hud.questProgressSource = hud.questProgress == null ? null : 'visible-text';
  if (hidden != null) {
    const ambiguous = hud.questProgress != null;
    hud.questProgressSource = ambiguous ? 'ambiguous' : 'hidden-dom-label';
    hud.questProgress = ambiguous ? null : hidden;
  }
  return hud;
}

/** Golden quest Desa penuh: spawn -> jalan WASD ke prompt berry
 *  -> E -> carrying -> jalan WASD ke NPC kelinci -> FeedHitbox
 *  Touched mengonsumsi berry dan counter 0/15 -> 1/15.
 *  Tanpa teleport: baseline counter teleport/respawn
 *  quest-wide dari spawn plus kontinuitas posisi tanpa
 *  WASD menyeberangi prompt/carry/feed; motion tak
 *  tersedia gagal. Fail-closed tiap fase dengan alasan. */
export async function runDesaQuestStep({
  state, key, sleep, tracker, now = Date.now, clickQuest,
  rabbitPosition, rabbitRadius = 2.5, isPinnedDesa = false,
  walkTimeoutMs = 240_000, feedTimeoutMs = 15_000, cardTimeoutMs = 75_000,
  pollMs = 400,
}) {
  const phases = {};
  const fail = (reason) => ({ pass: false, reason, phases });
  const spawn = tracker.note(await state());
  const scriptEvidence = desaScriptEvidence(spawn, isPinnedDesa);
  const spawnMotion = motionSnapshot(spawn);
  const cleaned = isPinnedDesa === true && spawn?.carryDot?.screenDisplay === 'none';
  phases.berryEvidence = cleaned ? 'pinned-title-cleaner' : 'visible-hud';
  phases.spawn = { position: spawn?.position ?? null,
    carryDot: spawn?.carryDot ?? null,
    progressBar: spawn?.progressBar ?? null,
    questProgress: spawn?.questProgress ?? null,
    scriptErrors: spawn?.scriptErrors ?? null,
    scriptErrorDetails: scriptEvidence.details, knownScriptError: scriptEvidence.knownError,
    dispatches: spawn?.prompts?.dispatches ?? null, motion: spawnMotion };
  const validSpawn = (s, scripts) => s?.spawn?.fallback === false
    && scripts.ok && s.carryDot?.present === true && s.carryDot.visible === false
    && (!cleaned || disabledBerryHud(s, false, false));
  if (!validSpawn(spawn, scriptEvidence)) return fail('spawn-state');
  // Baseline counter quest-wide dari spawn: teleport/respawn
  // sebelum quest bukan kegagalan, perubahan sesudahnya iya.
  // Motion tak tersedia = kontinuitas tak bisa dibuktikan.
  if (!spawnMotion) return fail('quest-motion-unavailable');
  const counterBaseline = { teleports: spawnMotion.motion.teleports,
    respawns: spawnMotion.motion.respawns };
  phases.continuity = { counterBaseline };
  // anchor null = akhir leg WASD (displacement sah sudah
  // dibuktikan walkStep; yang dicek counter + motion ada).
  // anchor terisi = transisi tanpa WASD: displacement dan
  // manual-steps wajib nol dari anchor fase sebelumnya.
  const checkContinuity = (phase, anchor, sample) => {
    const detail = anchor
      ? continuityFailure(counterBaseline, anchor, sample)
      : counterFailure(counterBaseline, sample);
    if (!detail) return null;
    phases.discontinuity = { phase, detail };
    return fail(detail === 'quest-motion-unavailable'
      ? detail : 'quest-discontinuity');
  };
  // Kartu awal bisa disembunyikan sebelum MAIN hilang. Buka lagi lewat
  // tombol pemain; baseline wajib terlihat dan anchor tetap spawn.
  let start = spawn;
  if (start.questProgress == null && clickQuest) {
    const card = { attempts: 0, questProgress: null };
    phases.questCard = card;
    const deadline = now() + cardTimeoutMs;
    let clicked = false;
    while (now() < deadline) {
      const rect = start.questButton;
      // Satu retry hanya jika tombol sempat hilang lalu muncul lagi.
      if (rect && !clicked && card.attempts < 2) {
        if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y)) {
          return fail('quest-button-invalid');
        }
        await clickQuest(rect, deadline - now());
        card.attempts++;
        clicked = true;
      } else {
        if (!rect) clicked = false;
        await sleep(Math.min(250, deadline - now()));
      }
      if (now() >= deadline) break;
      let sample;
      try {
        sample = await state(deadline - now());
      } catch (error) {
        if (error?.cdpClosed || !error?.cdpTimeout) throw error;
        // Timeout bukan snapshot tanpa motion. Pertahankan klik dan anchor spawn.
        continue;
      }
      if (now() >= deadline) break;
      tracker.note(sample);
      const failure = checkContinuity('quest-card', spawnMotion, sample);
      if (failure) return failure;
      if (!validSpawn(sample, desaScriptEvidence(sample, isPinnedDesa))) {
        return fail('spawn-state');
      }
      start = sample;
      if (start.questProgress != null) {
        card.questProgress = start.questProgress;
        break;
      }
    }
  }
  const baseline = start.questProgress;
  if (!validQuestProgress(baseline)) return fail('quest-progress-unavailable');
  if (baseline.fed !== 0) return fail('quest-progress-baseline');
  const walkBerry = await walkToPromptStep({
    state, key, sleep, tracker, now,
    timeoutMs: walkTimeoutMs, pollMs,
    initialState: start, requireWalkEvidence: true });
  phases.walkToBerry = walkBerry;
  if (!walkBerry.reached) return fail('berry-unreached');
  if (!String(walkBerry.targetId).includes('ambilberryprompt')) {
    return fail('berry-target');
  }
  const berryContinuity = checkContinuity('berry-walk', null, walkBerry.finalSample);
  if (berryContinuity) return berryContinuity;
  const beforeE = tracker.note(await state());
  const eventCount = beforeE?.berryEvent?.count;
  if (cleaned) {
    phases.beforeE = { ...questHud(beforeE, true), motion: motionSnapshot(beforeE) };
    const beforeContinuity = checkContinuity('before-prompt', walkBerry.finalSample, beforeE);
    if (beforeContinuity) return beforeContinuity;
    if (!disabledBerryHud(beforeE, false, false)
      || !matchesBerryEvent(beforeE?.berryEvent, eventCount, 0, 0)
      || !validQuestProgress(phases.beforeE.questProgress)
      || phases.beforeE.questProgress.fed !== baseline.fed) return fail('carry-baseline');
  }
  const prompt = await attemptPromptFrom(beforeE, {
    state, key, sleep, tracker, targetId: walkBerry.targetId });
  phases.prompt = prompt;
  if (prompt.verdict !== 'triggered') return fail('berry-prompt');
  const carrying = tracker.note(await state());
  const carryScripts = desaScriptEvidence(carrying, isPinnedDesa);
  phases.carrying = { ...questHud(carrying, cleaned),
    position: carrying?.position ?? null,
    scriptErrorDetails: carryScripts.details,
    motion: motionSnapshot(carrying) };
  // E->carry tanpa WASD: teleport handler prompt (counter
  // naik dan/atau posisi melompat dari anchor berry) gugur
  // di sini, bukan tertelan baseline leg kelinci.
  const carryContinuity = checkContinuity(
    'prompt-carry', walkBerry.finalSample, carrying);
  if (carryContinuity) return carryContinuity;
  if (!carryScripts.ok) return fail('script-errors');
  if (cleaned) {
    if (!disabledBerryHud(carrying, true, true)
      || !matchesBerryEvent(carrying.berryEvent, eventCount + 1, 0, 1)) {
      return fail('carry-unconfirmed');
    }
  } else if (carrying?.carryDot?.present !== true || carrying.carryDot.visible !== true) {
    return fail('carry-not-visible');
  }
  const carryProgress = phases.carrying.questProgress;
  if (!validQuestProgress(carryProgress)) return fail('quest-progress-unavailable');
  if (carryProgress.fed !== baseline.fed) return fail('quest-progress-baseline');
  // Sample segar tepat sebelum leg kelinci: initialState basi
  // dari carrying akan menelan teleport tertunda handler
  // prompt ke dalam pulsa WASD pertama leg berikutnya.
  const preRabbit = tracker.note(await state());
  phases.preRabbit = { position: preRabbit?.position ?? null,
    motion: motionSnapshot(preRabbit) };
  const preRabbitContinuity = checkContinuity(
    'carry-rabbit', motionSnapshot(carrying), preRabbit);
  if (preRabbitContinuity) return preRabbitContinuity;
  if (cleaned) {
    phases.preRabbit.berryEvent = preRabbit.berryEvent ?? null;
    if (!matchesBerryEvent(preRabbit.berryEvent, eventCount + 1, 0, 1)) return fail('carry-unconfirmed');
  }
  const walkRabbit = await walkToTargetStep({
    state, key, sleep, tracker, now,
    timeoutMs: walkTimeoutMs, pollMs,
    targetPosition: rabbitPosition, radius: rabbitRadius,
    targetId: 'kelinciberry', initialState: preRabbit, requireWalkEvidence: true });
  phases.walkToRabbit = walkRabbit;
  if (!walkRabbit.reached) return fail('rabbit-unreached');
  if (walkRabbit.startDistance <= rabbitRadius) return fail('rabbit-already-in-radius');
  const rabbitContinuity = checkContinuity('rabbit-walk', null, walkRabbit.finalSample);
  if (rabbitContinuity) return rabbitContinuity;
  // CarryDot bisa memudar sendiri. Counter dan ProgressBar tetap wajib.
  const deadline = now() + feedTimeoutMs;
  let sawFeedHud = false;
  let lastFeedProgress = null;
  let lastFeedHud = null;
  phases.fed = null;
  while (now() < deadline) {
    const sample = await sampleState(() => state(deadline - now()));
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const s = tracker.note(sample);
    // Reached->fed tanpa WASD: tiap sample feed dibandingkan
    // ke anchor reached yang tetap (drift kumulatif pun
    // tertangkap), bukan baseline baru per poll. Sample null
    // (evaluate transient) dilewati; sample valid berikutnya
    // tetap dibandingkan ke anchor yang sama.
    if (s) {
      const feedContinuity = checkContinuity(
        'feed', walkRabbit.finalSample, s);
      if (feedContinuity) return feedContinuity;
    }
    const hud = questHud(s, cleaned);
    if (s) lastFeedHud = hud;
    const consumed = cleaned
      ? disabledBerryHud(s, false, true) && matchesBerryEvent(s.berryEvent, eventCount + 2, 1, 0)
      : s?.carryDot?.present === true && s.carryDot.visible === false
        && s.progressBar?.present === true && s.progressBar.visible === true;
    if (finitePosition(s?.position)
      && Math.hypot(s.position.x - rabbitPosition[0],
        s.position.z - rabbitPosition[2]) <= rabbitRadius
      && consumed) {
      sawFeedHud = true;
      if (validQuestProgress(hud.questProgress)) {
        lastFeedProgress = hud.questProgress;
        if (hud.questProgress.fed === baseline.fed + 1) {
          const feedScripts = desaScriptEvidence(s, isPinnedDesa);
          phases.fed = { position: s.position, ...hud,
            scriptErrors: s.scriptErrors, scriptErrorDetails: feedScripts.details,
            knownScriptError: feedScripts.knownError, dispatches: s.prompts?.dispatches ?? null,
            motion: motionSnapshot(s) };
          if (!feedScripts.ok) return fail('script-errors');
          return { pass: true, reason: 'quest-complete', phases };
        }
      }
    }
    await sleep(Math.min(pollMs, remaining));
  }
  phases.lastFeedHud = lastFeedHud;
  if (!sawFeedHud) return fail('feed-not-consumed');
  phases.lastFeedProgress = lastFeedProgress;
  return fail(lastFeedProgress ? 'quest-progress-not-advanced' : 'quest-progress-unavailable');
}

function validQuestProgress(progress) {
  return progress?.total === 15 && Number.isInteger(progress.fed)
    && progress.fed >= 0 && progress.fed <= progress.total;
}
