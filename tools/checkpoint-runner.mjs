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
  const deadline = now() + timeoutMs;
  let last = null;
  while (now() < deadline) {
    last = tracker.note(await state().catch(() => null));
    if (last && predicate(last)) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timeout ${label}: ${JSON.stringify(last)}`);
}

/** Tahan tombol selama `hold` berjalan; keyUp wajib
 *  terkirim walau hold melempar (slice95) — tombol yang
 *  nyangkut menekan terus dan mengontaminasi langkah
 *  checkpoint berikutnya. Error asli tetap merambat. */
async function pressKey({ key, code, k, vk, hold }) {
  await key('keyDown', code, k, vk);
  let holdError;
  try {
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
export async function attemptPrompt({ state, key, sleep, tracker }) {
  const before = tracker.note(await state());
  const visible = before?.prompts?.visibleDetails ?? [];
  const dispatchesBefore = before?.prompts?.dispatches ?? 0;
  let pressed = null;
  if (visible.length > 0) {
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
  const { ready, walk, air, peak, baseY, landed, prompt } =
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
      || prompt?.verdict === 'none-visible')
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
        const s = tracker.note(await state().catch(() => null));
        if (s) {
          peak = Math.max(peak, s.position.y);
          if (!s.grounded) air = true;
          if (air && s.grounded) break;
        }
        await sleep(200);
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
