import { describe, expect, it } from 'vitest';
// @ts-expect-error runner .mjs tanpa deklarasi tipe
import { attemptPrompt, checkpointPass, createPromptTracker, runWalkJumpStep, runWalkStep, waitForState } from '../tools/checkpoint-runner.mjs';
// @ts-expect-error judge .mjs tanpa deklarasi tipe
import { promptVerdict } from '../tools/checkpoint-judge.mjs';

/**
 * Regresi orchestration runner checkpoint (P3 slice92):
 * observasi prompt intermediate waitFor, scriptErrorsAfter
 * snapshot sesudah percobaan, baseline walk sesudah
 * interaksi prompt. State/key/sleep terinjeksi — tanpa
 * Chromium, urutan snapshot deterministik.
 */

type Snap = Record<string, unknown>;
const census = { total: 1, enabled: 1, overlayEnabled: true, nearest: null };
const snap = (over: Snap = {}): Snap => ({
  playableReady: true, grounded: true, scriptErrors: 0,
  position: { x: 0, y: 5, z: 0 }, stepCount: 10,
  prompts: {
    visibleIds: [], visibleDetails: [], dispatches: 0,
    triggers: 0, lastDispatchedPromptId: null, census,
  },
  ...over,
});
const visibleSnap = (over: Snap = {}): Snap => snap({
  prompts: {
    visibleIds: ['p1'],
    visibleDetails: [{ id: 'p1', keyboardKeyCode: 'E', holdDuration: 0 }],
    dispatches: 0, triggers: 0, lastDispatchedPromptId: null, census,
  },
  ...over,
});
/** state() yang memutar antrean snapshot; habis = terakhir. */
const queueState = (snaps: Snap[]) => {
  let i = 0;
  return async () => snaps[Math.min(i++, snaps.length - 1)];
};
const noSleep = async () => {};
const keys: string[] = [];
const recordKey = async (type: string, code: string) => {
  keys.push(`${type}:${code}`);
};

describe('checkpoint runner orchestration (slice93)', () => {
  it('waitFor intermediate terlihat lalu kosong: attempt none-visible jadi failed', async () => {
    const tracker = createPromptTracker();
    let t = 0;
    const ready = await waitForState({
      // Snapshot intermediate polling: prompt terlihat,
      // predicate belum; snapshot akhir: kosong + grounded.
      state: queueState([
        visibleSnap({ grounded: false }),
        snap(),
      ]),
      tracker, sleep: noSleep, now: () => (t += 100),
      label: 'playableReady',
      predicate: (s: Snap) => s.playableReady && s.grounded,
      timeoutMs: 10_000,
    });
    expect(ready.grounded).toBe(true);
    expect(tracker.sawVisiblePrompt).toBe(true);
    const attempt = await attemptPrompt({
      state: queueState([snap(), snap()]),
      key: recordKey, sleep: noSleep, tracker,
    });
    // Pernah terlihat di intermediate tidak boleh
    // berakhir none-visible.
    expect(attempt.verdict).toBe('failed');
    expect(attempt.sawVisiblePrompt).toBe(true);
    expect(attempt.pressed).toBeNull();
  });

  it('tidak pernah terlihat: none-visible + sensus, bukan failed', async () => {
    const tracker = createPromptTracker();
    const attempt = await attemptPrompt({
      state: queueState([snap(), snap()]),
      key: recordKey, sleep: noSleep, tracker,
    });
    expect(attempt.verdict).toBe('none-visible');
    expect(attempt.census).toEqual(census);
    expect(attempt.scriptErrorsAfter).toBe(0);
  });

  it('scriptErrorsAfter dari snapshot sesudah: triggered tapi pass gugur', async () => {
    keys.length = 0;
    const tracker = createPromptTracker();
    const after = snap({
      scriptErrors: 2,
      prompts: {
        visibleIds: [], visibleDetails: [], dispatches: 1,
        triggers: 1, lastDispatchedPromptId: 'p1', census,
      },
    });
    const attempt = await attemptPrompt({
      state: queueState([visibleSnap(), after]),
      key: recordKey, sleep: noSleep, tracker,
    });
    expect(keys).toEqual(['keyDown:KeyE', 'keyUp:KeyE']);
    expect(attempt.verdict).toBe('triggered');
    // Bukan nilai before (0): error muncul sesudah tekan.
    expect(attempt.scriptErrorsAfter).toBe(2);
    const base = {
      ready: { spawn: { fallback: false }, scriptErrors: 0 },
      walk: { dxz: 3 }, air: true, peak: 7, baseY: 5,
      landed: { grounded: true, scriptErrors: 0 },
    };
    expect(checkpointPass({ ...base, prompt: attempt })).toBe(false);
    expect(checkpointPass({
      ...base, prompt: { ...attempt, scriptErrorsAfter: 0 },
    })).toBe(true);
    expect(checkpointPass({
      ...base,
      prompt: { verdict: 'failed', scriptErrorsAfter: 0 },
    })).toBe(false);
  });

  it('baseline walk sesudah prompt: teleport tidak terhitung WASD', async () => {
    keys.length = 0;
    const tracker = createPromptTracker();
    // Posisi saat baseline sudah ter-teleport prompt ke
    // x=100; walk asli hanya 100 -> 103.
    const walk = await runWalkStep({
      state: queueState([snap({ position: { x: 100, y: 5, z: 0 } })]),
      key: recordKey, sleep: noSleep, tracker,
      waitFor: async () => snap({
        position: { x: 103, y: 5, z: 0 }, stepCount: 42,
      }),
      fallbackPosition: { x: 0, y: 5, z: 0 },
    });
    expect(keys).toEqual(['keyDown:KeyW', 'keyUp:KeyW']);
    expect(walk.from).toEqual({ x: 100, y: 5, z: 0 });
    expect(walk.dxz).toBe(3);
    expect(walk.stepCount).toBe(42);
  });

  it('transisi walk->jump: baseY dari posisi akhir walk (Astra R1 P1)', async () => {
    keys.length = 0;
    const tracker = createPromptTracker();
    const events: string[] = [];
    const state = queueState([
      snap({ position: { x: 100, y: 5, z: 0 } }),
      snap({ position: { x: 103, y: 10, z: 0 }, grounded: false }),
      // Polling jump terakhir (break): y=9, scriptErrors=3.
      // Snapshot landed dari waitFor di bawah berbeda
      // (y=8, scriptErrors=0) — P3 Astra R2 slice93:
      // keduanya tidak boleh tertukar.
      snap({
        position: { x: 103, y: 9, z: 0 }, scriptErrors: 3,
      }),
    ]);
    const { walk, jump, landed } = await runWalkJumpStep({
      state: async () => { const v = await state(); events.push('state'); return v; },
      key: async (type: string, code: string) => {
        events.push(`${type}:${code}`); await recordKey(type, code);
      },
      sleep: noSleep, tracker,
      waitFor: async (label: string) => label === 'walk stop'
        ? snap({ position: { x: 103, y: 8, z: 0 }, stepCount: 42 })
        : snap({ position: { x: 103, y: 8, z: 0 } }),
      fallbackPosition: { x: 0, y: 5, z: 0 },
    });
    expect(walk.to).toEqual({ x: 103, y: 8, z: 0 });
    // Bukan y baseline 5, bukan crash .position.y.
    expect(jump.baseY).toBe(8);
    expect(jump.peak).toBe(10);
    expect(jump.air).toBe(true);
    expect(jump.landedY).toBe(8);
    // Dari snapshot landed waitFor, bukan polling jump
    // terakhir (scriptErrors=3, y=9).
    expect(jump.scriptErrors).toBe(0);
    expect(landed.scriptErrors).toBe(0);
    expect(landed.position).toEqual({ x: 103, y: 8, z: 0 });
    expect(landed.grounded).toBe(true);
    expect(keys).toEqual([
      'keyDown:KeyW', 'keyUp:KeyW', 'keyDown:Space', 'keyUp:Space',
    ]);
    // Baseline state diambil sebelum keyDown WASD.
    expect(events[0]).toBe('state');
    expect(events.indexOf('keyDown:KeyW')).toBeGreaterThan(0);
  });

  it('waitFor timeout membawa snapshot terakhir', async () => {
    const tracker = createPromptTracker();
    let t = 0;
    await expect(waitForState({
      state: queueState([snap({ grounded: false })]),
      tracker, sleep: noSleep, now: () => (t += 600),
      label: 'landed', predicate: (s: Snap) => s.grounded,
      timeoutMs: 1_000,
    })).rejects.toThrow(/timeout landed:.*"grounded":false/);
  });

  it('waitFor timeout multi-snapshot: error = snapshot paling akhir', async () => {
    // P3 Astra R2 slice93: fixture satu snapshot tidak
    // membedakan snapshot terakhir dari yang pertama.
    const tracker = createPromptTracker();
    let t = 0;
    const err = await waitForState({
      state: queueState([
        snap({ grounded: false, stepCount: 111 }),
        snap({ grounded: false, stepCount: 222 }),
        snap({ grounded: false, stepCount: 333 }),
      ]),
      tracker, sleep: noSleep, now: () => (t += 300),
      label: 'landed', predicate: (s: Snap) => s.grounded,
      timeoutMs: 1_000,
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('"stepCount":333');
    expect((err as Error).message).not.toContain('"stepCount":111');
    expect((err as Error).message).not.toContain('"stepCount":222');
  });

  it('slice95: sleep prompt melempar -> keyUp tetap terkirim', async () => {
    keys.length = 0;
    const tracker = createPromptTracker();
    await expect(attemptPrompt({
      state: queueState([visibleSnap()]),
      key: recordKey,
      sleep: async () => { throw new Error('sleep boom'); },
      tracker,
    })).rejects.toThrow('sleep boom');
    // Tanpa finally, KeyE nyangkut menekan terus.
    expect(keys).toEqual(['keyDown:KeyE', 'keyUp:KeyE']);
  });

  it('slice95: sleep walk melempar -> KeyW dilepas', async () => {
    keys.length = 0;
    const tracker = createPromptTracker();
    await expect(runWalkStep({
      state: queueState([snap()]),
      key: recordKey,
      sleep: async () => { throw new Error('walk boom'); },
      tracker,
      waitFor: async () => snap(),
      fallbackPosition: { x: 0, y: 5, z: 0 },
    })).rejects.toThrow('walk boom');
    expect(keys).toEqual(['keyDown:KeyW', 'keyUp:KeyW']);
  });

  it('slice95: polling jump melempar -> Space dilepas', async () => {
    keys.length = 0;
    const tracker = createPromptTracker();
    await expect(runWalkJumpStep({
      state: queueState([
        snap(),
        snap({ grounded: false, position: { x: 3, y: 9, z: 0 } }),
      ]),
      key: recordKey,
      // Walk sleep 4000 lolos; polling jump sleep 200 gagal.
      sleep: async (ms: number) => {
        if (ms === 200) throw new Error('jump boom');
      },
      tracker,
      waitFor: async () => snap({
        position: { x: 3, y: 5, z: 0 }, stepCount: 42,
      }),
      fallbackPosition: { x: 0, y: 5, z: 0 },
    })).rejects.toThrow('jump boom');
    expect(keys).toEqual([
      'keyDown:KeyW', 'keyUp:KeyW', 'keyDown:Space', 'keyUp:Space',
    ]);
  });

  it('slice95: hold+keyUp sama-sama gagal -> AggregateError', async () => {
    const tracker = createPromptTracker();
    const err = await attemptPrompt({
      state: queueState([visibleSnap()]),
      key: async (type: string) => {
        if (type === 'keyUp') throw new Error('keyUp boom');
      },
      sleep: async () => { throw new Error('hold boom'); },
      tracker,
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(AggregateError);
    expect((err as AggregateError).errors.map(
      (e: Error) => e.message)).toEqual(['hold boom', 'keyUp boom']);
  });

  it('slice95: deadline jump mulai sesudah keyDown', async () => {
    keys.length = 0;
    const tracker = createPromptTracker();
    let t = 0;
    const { jump } = await runWalkJumpStep({
      state: queueState([
        snap(),
        snap(),
        snap({ grounded: false, position: { x: 3, y: 9, z: 0 } }),
        snap({ position: { x: 3, y: 5, z: 0 } }),
      ]),
      key: async (type: string, code: string) => {
        // Latensi keyDown Space 250ms tidak boleh memakan
        // jendela jump 300ms.
        if (type === 'keyDown' && code === 'Space') t += 250;
        await recordKey(type, code);
      },
      sleep: async (ms: number) => { t += ms; },
      tracker,
      waitFor: async () => snap({
        position: { x: 3, y: 5, z: 0 }, stepCount: 42,
      }),
      fallbackPosition: { x: 0, y: 5, z: 0 },
      walkMs: 0,
      now: () => t,
      jumpTimeoutMs: 300,
    });
    expect(jump.air).toBe(true);
    expect(jump.peak).toBe(9);
  });

  it('slice95: verdict prompt asing/hilang bukan pass', () => {
    const base = {
      ready: { spawn: { fallback: false }, scriptErrors: 0 },
      walk: { dxz: 3 }, air: true, peak: 7, baseY: 5,
      landed: { grounded: true, scriptErrors: 0 },
    };
    expect(checkpointPass({
      ...base, prompt: { verdict: 'triggered', scriptErrorsAfter: 0 },
    })).toBe(true);
    expect(checkpointPass({
      ...base, prompt: { verdict: 'none-visible', scriptErrorsAfter: 0 },
    })).toBe(true);
    expect(checkpointPass({
      ...base, prompt: { verdict: undefined, scriptErrorsAfter: 0 },
    })).toBe(false);
    expect(checkpointPass({
      ...base, prompt: { verdict: 'ok', scriptErrorsAfter: 0 },
    })).toBe(false);
  });

  it('slice96: telemetry rusak = fail, bukan throw/pass koersi', () => {
    const ok = {
      ready: { spawn: { fallback: false }, scriptErrors: 0 },
      walk: { dxz: 3 }, air: true, peak: 7, baseY: 5,
      landed: { grounded: true, scriptErrors: 0 },
      prompt: { verdict: 'triggered', scriptErrorsAfter: 0 },
    };
    expect(checkpointPass(ok)).toBe(true);
    // Kanal hilang/null tidak melempar.
    expect(checkpointPass(null)).toBe(false);
    expect(checkpointPass({ ...ok, walk: null })).toBe(false);
    expect(checkpointPass({ ...ok, landed: undefined })).toBe(false);
    expect(checkpointPass({ ...ok, prompt: null })).toBe(false);
    expect(checkpointPass({ ...ok, ready: null })).toBe(false);
    // String terkoersi / NaN / truthy non-boolean bukan bukti.
    expect(checkpointPass({ ...ok, walk: { dxz: '3' } })).toBe(false);
    expect(checkpointPass({ ...ok, walk: { dxz: NaN } })).toBe(false);
    expect(checkpointPass({ ...ok, peak: '7' })).toBe(false);
    expect(checkpointPass({ ...ok, peak: NaN })).toBe(false);
    expect(checkpointPass({ ...ok, baseY: NaN })).toBe(false);
    expect(checkpointPass({ ...ok, air: 'yes' })).toBe(false);
    expect(checkpointPass({
      ...ok, landed: { grounded: 1, scriptErrors: 0 },
    })).toBe(false);
  });

  it('slice97: Infinity walk/jump bukan bukti (P3 Astra slice96)', () => {
    const ok = {
      ready: { spawn: { fallback: false }, scriptErrors: 0 },
      walk: { dxz: 3 }, air: true, peak: 7, baseY: 5,
      landed: { grounded: true, scriptErrors: 0 },
      prompt: { verdict: 'triggered', scriptErrorsAfter: 0 },
    };
    expect(checkpointPass(ok)).toBe(true);
    // Infinity > ambang walk/jump: tanpa isFinite lolos.
    expect(checkpointPass({ ...ok, walk: { dxz: Infinity } })).toBe(false);
    expect(checkpointPass({ ...ok, walk: { dxz: -Infinity } })).toBe(false);
    expect(checkpointPass({ ...ok, peak: Infinity })).toBe(false);
    expect(checkpointPass({ ...ok, peak: -Infinity })).toBe(false);
    expect(checkpointPass({ ...ok, baseY: Infinity })).toBe(false);
    expect(checkpointPass({ ...ok, baseY: -Infinity })).toBe(false);
  });

  it('slice96: sensus NaN/negatif/enabled>total bukan none-visible', () => {
    const base = {
      visibleCount: 0, afterVisibleCount: 0, targetId: null,
      lastDispatchedPromptId: null,
      dispatchesBefore: 0, dispatchesAfter: 0,
    };
    expect(promptVerdict({
      ...base, census: { total: 0, enabled: 0 },
    })).toBe('none-visible');
    expect(promptVerdict({
      ...base, census: { total: NaN, enabled: 0 },
    })).toBe('failed');
    expect(promptVerdict({
      ...base, census: { total: 1, enabled: NaN },
    })).toBe('failed');
    expect(promptVerdict({
      ...base, census: { total: -1, enabled: 0 },
    })).toBe('failed');
    expect(promptVerdict({
      ...base, census: { total: 1, enabled: 2 },
    })).toBe('failed');
    expect(promptVerdict({
      ...base, census: { total: Infinity, enabled: 0 },
    })).toBe('failed');
  });

  it('slice98: kanal hitungan rusak bukan triggered/none-visible', () => {
    const censusOk = { total: 1, enabled: 1 };
    const triggered = {
      census: censusOk, visibleCount: 1, afterVisibleCount: 0,
      targetId: 'p1', lastDispatchedPromptId: 'p1',
      dispatchesBefore: 0, dispatchesAfter: 1,
    };
    // Positive control: hitungan integer valid tetap lolos.
    expect(promptVerdict(triggered)).toBe('triggered');
    expect(promptVerdict({
      ...triggered, visibleCount: 0, targetId: null,
      lastDispatchedPromptId: null, dispatchesAfter: 0,
    })).toBe('none-visible');
    // String terkoersi / NaN / negatif / pecahan = failed.
    expect(promptVerdict({
      ...triggered, dispatchesAfter: '1',
    })).toBe('failed');
    expect(promptVerdict({
      ...triggered, dispatchesBefore: '0',
    })).toBe('failed');
    expect(promptVerdict({
      ...triggered, visibleCount: NaN, afterVisibleCount: NaN,
    })).toBe('failed');
    expect(promptVerdict({
      ...triggered, visibleCount: '1',
    })).toBe('failed');
    expect(promptVerdict({
      ...triggered, afterVisibleCount: -1,
    })).toBe('failed');
    expect(promptVerdict({
      ...triggered, dispatchesAfter: 1.5,
    })).toBe('failed');
    expect(promptVerdict({
      ...triggered, census: { total: 0.5, enabled: 0.5 },
    })).toBe('failed');
    expect(promptVerdict({
      ...triggered, visibleCount: undefined,
    })).toBe('failed');
  });

  it('slice99: tiap kanal rusak sendirian failed; identitas kosong bukan triggered', () => {
    const triggered = {
      census: { total: 1, enabled: 1 }, visibleCount: 1,
      afterVisibleCount: 0, targetId: 'p1',
      lastDispatchedPromptId: 'p1',
      dispatchesBefore: 0, dispatchesAfter: 1,
    };
    expect(promptVerdict(triggered)).toBe('triggered');
    // Isolasi (P3 Astra slice98): satu kanal rusak,
    // sisanya valid — bukan pasangan NaN/pecahan.
    for (const bad of [NaN, 0.5, -1, Infinity, '1', undefined]) {
      expect(promptVerdict({ ...triggered, visibleCount: bad })).toBe('failed');
      expect(promptVerdict({ ...triggered, afterVisibleCount: bad })).toBe('failed');
      expect(promptVerdict({ ...triggered, dispatchesBefore: bad })).toBe('failed');
      expect(promptVerdict({ ...triggered, dispatchesAfter: bad })).toBe('failed');
      expect(promptVerdict({
        ...triggered, census: { total: bad, enabled: 1 },
      })).toBe('failed');
      expect(promptVerdict({
        ...triggered, census: { total: 1, enabled: bad },
      })).toBe('failed');
    }
    // Identitas wajib string non-kosong yang cocok.
    for (const badId of ['', 0, true, null, undefined]) {
      expect(promptVerdict({
        ...triggered, targetId: badId, lastDispatchedPromptId: badId,
      })).toBe('failed');
    }
    expect(promptVerdict({
      ...triggered, lastDispatchedPromptId: 'lain',
    })).toBe('failed');
  });

  it('slice100: identitas strict, koersi longgar bukan triggered', () => {
    const triggered = {
      census: { total: 1, enabled: 1 }, visibleCount: 1,
      afterVisibleCount: 0, targetId: '1',
      lastDispatchedPromptId: '1',
      dispatchesBefore: 0, dispatchesAfter: 1,
    };
    // Positive control: string identik persis lolos.
    expect(promptVerdict(triggered)).toBe('triggered');
    // Mutasi === -> == akan meloloskan semua ini:
    // 1 == '1', 0 == '0', true == '1',
    // new String('p1') == 'p1'. Identitas telemetry
    // rusak/beda tipe wajib failed, bukan triggered.
    for (const [targetId, lastDispatchedPromptId] of [
      ['1', 1], ['0', 0], ['1', true],
      ['p1', new String('p1')],
    ]) {
      expect(promptVerdict({
        ...triggered, targetId, lastDispatchedPromptId,
      })).toBe('failed');
    }
  });

  it('slice101: delta dispatch baseline nonzero wajib naik', () => {
    const base = {
      census: { total: 1, enabled: 1 }, visibleCount: 1,
      afterVisibleCount: 0, targetId: 'p1',
      lastDispatchedPromptId: 'p1',
      dispatchesBefore: 7,
    };
    // Positive control: naik dari baseline nonzero.
    expect(promptVerdict({
      ...base, dispatchesAfter: 8,
    })).toBe('triggered');
    // Tetap/turun bukan triggered walau after > 0 —
    // mengunci mutasi `after > before` menjadi
    // `after > 0`, `after >= before`, `after !== before`
    // (catatan Astra slice100). Tes lama hanya baseline 0.
    expect(promptVerdict({
      ...base, dispatchesAfter: 7,
    })).toBe('failed');
    expect(promptVerdict({
      ...base, dispatchesAfter: 6,
    })).toBe('failed');
  });

  it('slice102: konsistensi antar-kanal verdict fail-closed', () => {
    const triggered = {
      census: { total: 1, enabled: 1 }, visibleCount: 1,
      afterVisibleCount: 0, targetId: 'p1',
      lastDispatchedPromptId: 'p1',
      dispatchesBefore: 0, dispatchesAfter: 1,
    };
    // Positive controls: afterVisible == enabled sah,
    // visibleCount snapshot-sebelum boleh melebihi
    // census sesudah (prompt hilang di antaranya).
    expect(promptVerdict({
      ...triggered, afterVisibleCount: 1,
    })).toBe('triggered');
    expect(promptVerdict({
      ...triggered, visibleCount: 3,
    })).toBe('triggered');
    // afterVisible > enabled (snapshot sama) = rusak,
    // walau identitas + delta dispatch tampak sah.
    expect(promptVerdict({
      ...triggered, afterVisibleCount: 2,
    })).toBe('failed');
    // Counter dispatch turun = reset/rusak: jalur
    // none-visible tidak boleh lolos karenanya.
    expect(promptVerdict({
      census: { total: 0, enabled: 0 }, visibleCount: 0,
      afterVisibleCount: 0, targetId: null,
      lastDispatchedPromptId: null,
      dispatchesBefore: 5, dispatchesAfter: 0,
    })).toBe('failed');
    // sawVisible wajib boolean persis.
    for (const bad of ['false', 0, 1, null]) {
      expect(promptVerdict({
        ...triggered, sawVisible: bad,
      })).toBe('failed');
    }
    expect(promptVerdict({
      ...triggered, sawVisible: true,
    })).toBe('triggered');
  });

  it('slice103: afterVisible dibatasi enabled, bukan total', () => {
    // Fixture slice102 total == enabled, jadi mutasi
    // `afterVisibleCount > census.enabled` menjadi
    // `> census.total` lolos (P3 Dot+Astra slice102).
    // Di sini total=3 enabled=1: after=1 sah (== enabled),
    // after=2 rusak walau masih <= total.
    const base = {
      census: { total: 3, enabled: 1 }, visibleCount: 1,
      targetId: 'p1', lastDispatchedPromptId: 'p1',
      dispatchesBefore: 0, dispatchesAfter: 1,
    };
    expect(promptVerdict({
      ...base, afterVisibleCount: 1,
    })).toBe('triggered');
    expect(promptVerdict({
      ...base, afterVisibleCount: 2,
    })).toBe('failed');
    expect(promptVerdict({
      ...base, afterVisibleCount: 3,
    })).toBe('failed');
  });

  it('slice104: afterVisible vs enabled sesudah, bukan visible sebelum', () => {
    // Audit mutasi batch slice104: mutasi
    // `afterVisibleCount > census.enabled` menjadi
    // `> visibleCount` SURVIVED suite lama — visibleCount
    // snapshot sebelum, census snapshot sesudah, keduanya
    // independen. Arah 1: prompt baru muncul sesudah tekan
    // (visible 1 -> after 2, enabled 2) sah triggered;
    // mutan menolaknya failed.
    const base = {
      targetId: 'p1', lastDispatchedPromptId: 'p1',
      dispatchesBefore: 0, dispatchesAfter: 1,
    };
    expect(promptVerdict({
      ...base, census: { total: 3, enabled: 2 },
      visibleCount: 1, afterVisibleCount: 2,
    })).toBe('triggered');
    // Arah 2: visible sebelum besar tidak membenarkan
    // after melebihi enabled sesudah; mutan meloloskannya.
    expect(promptVerdict({
      ...base, census: { total: 3, enabled: 1 },
      visibleCount: 3, afterVisibleCount: 2,
    })).toBe('failed');
  });
});
