import { describe, expect, it } from 'vitest';
// @ts-expect-error runner .mjs tanpa deklarasi tipe
import { attemptPrompt, checkpointPass, clickMain, createPromptTracker, dismissStartMenuStep, evaluateCheckpoint, readDesaBerryEvent, readDesaQuestProgress, runCheckpointOrchestration, runDesaQuestStep, runWalkJumpStep, runWalkStep, steerKeys, waitForState, walkToPromptStep, walkToTargetStep } from '../tools/checkpoint-runner.mjs';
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
  playableReady: true, grounded: true, scriptErrors: 0, scriptErrorDetails: [],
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

  it('tidak pernah terlihat: none-visible + sensus, tanpa input atau settle', async () => {
    const tracker = createPromptTracker();
    const attempt = await attemptPrompt({
      state: queueState([snap(), snap()]), tracker,
      key: async () => { throw new Error('key tanpa target'); },
      sleep: async () => { throw new Error('sleep tanpa target'); },
    });
    expect(attempt.verdict).toBe('none-visible');
    expect(attempt.census).toEqual(census);
    expect(attempt.scriptErrorsAfter).toBe(0);
  });

  it('slice107: sensus sesudah hilang, kosong bukan none-visible', async () => {
    const after = snap({ prompts: { visibleIds: [], visibleDetails: [], dispatches: 0 } });
    const attempt = await attemptPrompt({
      state: queueState([snap(), after]), tracker: createPromptTracker(),
      key: noSleep, sleep: noSleep,
    });
    expect(attempt).toMatchObject({ census: null, verdict: 'failed' });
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
    // Prompt hanya terlihat di snapshot sebelum input.
    expect(attempt.sawVisiblePrompt).toBe(true);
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

  it.each(['visibleIds', 'visibleDetails'])('slice105: tracker membaca %s sendiri dan menyimpan riwayat', (field) => {
    const tracker = createPromptTracker();
    tracker.note(null);
    expect(tracker.sawVisiblePrompt).toBe(false);
    const entries = field === 'visibleIds' ? ['p1'] : [{ id: 'p1' }];
    const seen = snap({ prompts: { [field]: entries } });
    expect(tracker.note(seen)).toBe(seen);
    tracker.note(snap());
    expect(tracker.sawVisiblePrompt).toBe(true);
  });

  it.each([
    { dispatches: 8, enabled: 2, verdict: 'triggered' },
    { dispatches: 7, enabled: 2, verdict: 'failed' },
    { dispatches: 8, enabled: 1, verdict: 'failed' },
  ])('slice105: prompt pertama, dispatch $dispatches, enabled $enabled -> $verdict', async ({ dispatches, enabled, verdict }) => {
    // Dispatch lama untuk p1 tetap tercatat bila input baru tidak berhasil.
    const before = snap({ prompts: {
      visibleIds: ['p1', 'p2'], dispatches: 7, census: { total: 3, enabled: 3 },
      visibleDetails: [
        { id: 'p1', keyboardKeyCode: 'F5', holdDuration: 1.25 },
        { id: 'p2', keyboardKeyCode: 'E', holdDuration: 0 },
      ],
    } });
    // Hanya sensus sesudah yang boleh memvalidasi visibleIds sesudah.
    const afterCensus = { total: 3, enabled };
    const after = snap({ prompts: {
      visibleIds: ['p2', 'p3'], dispatches, triggers: 9,
      lastDispatchedPromptId: 'p1', census: afterCensus,
    } });
    const events: unknown[] = [];
    const next = queueState([before, after]);
    const attempt = await attemptPrompt({
      state: async () => { events.push('state'); return next(); },
      key: async (...event: [string, string, string, number]) => { events.push(event); },
      sleep: async (ms: number) => { events.push(ms); },
      tracker: createPromptTracker(),
    });
    expect(events).toEqual([
      'state', ['keyDown', 'F5', 'F5', 116], 1_850,
      ['keyUp', 'F5', 'F5', 116], 1_000, 'state',
    ]);
    expect(attempt).toMatchObject({
      pressed: { id: 'p1', keyCode: 'F5', code: 'F5', holdDuration: 1.25 },
      visibleIds: ['p2', 'p3'], census: afterCensus, triggers: 9,
      dispatchesBefore: 7, dispatchesAfter: dispatches, verdict,
    });
  });

  it.each([
    { lastDispatchedPromptId: 'p1', verdict: 'triggered' },
    { lastDispatchedPromptId: 'p2', verdict: 'failed' },
  ])('slice106: target p1, dispatch naik untuk $lastDispatchedPromptId -> $verdict', async ({ lastDispatchedPromptId, verdict }) => {
    const promptCensus = { total: 2, enabled: 2 };
    const before = snap({ prompts: {
      visibleIds: ['p1', 'p2'], dispatches: 0, census: promptCensus,
      visibleDetails: [
        { id: 'p1', keyboardKeyCode: 'E', holdDuration: 0 },
        { id: 'p2', keyboardKeyCode: 'F', holdDuration: 0 },
      ],
    } });
    const after = snap({ prompts: {
      visibleIds: ['p2'], dispatches: 1, lastDispatchedPromptId, census: promptCensus,
    } });
    const attempt = await attemptPrompt({
      state: queueState([before, after]), tracker: createPromptTracker(),
      key: noSleep, sleep: noSleep,
    });
    expect(attempt).toMatchObject({
      pressed: { id: 'p1' }, dispatchesBefore: 0, dispatchesAfter: 1,
      lastDispatchedPromptId, verdict,
    });
  });

  it('slice105: prompt muncul sesudah sampel awal; retry kosong tetap failed', async () => {
    const tracker = createPromptTracker();
    const state = queueState([snap(), visibleSnap(), snap(), snap()]);
    const step = () => attemptPrompt({ state, key: recordKey, sleep: noSleep, tracker });
    expect(await step()).toMatchObject({ verdict: 'failed', pressed: null, visibleIds: ['p1'] });
    expect(await step()).toMatchObject({ verdict: 'failed', pressed: null, sawVisiblePrompt: true });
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

  it('slice105: baseline walk hilang pakai fallback; jarak XZ tanpa Y', async () => {
    const fallbackPosition = { x: 10, y: 5, z: 20 };
    const stopped = snap({ position: { x: 13, y: 17, z: 16 }, stepCount: 42 });
    const holds: number[] = [];
    const walk = await runWalkStep({
      state: async () => null, tracker: createPromptTracker(), key: async () => {},
      sleep: async (ms: number) => { holds.push(ms); }, walkMs: 125,
      waitFor: async (label: string, predicate: (s: Snap) => boolean) => {
        expect(label).toBe('walk stop');
        expect(predicate(snap({ grounded: false }))).toBe(false);
        expect(predicate(stopped)).toBe(true);
        return stopped;
      },
      fallbackPosition,
    });
    expect(holds).toEqual([125]);
    expect(walk).toEqual({ from: fallbackPosition, to: stopped.position, dxz: 5, stepCount: 42 });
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

  it.each([undefined, 125])('slice105: waitFor pulih dari state reject, interval %s', async (intervalMs) => {
    const tracker = createPromptTracker();
    const ready = snap();
    let t = 0;
    let polls = 0;
    const sleeps: number[] = [];
    await expect(waitForState({
      state: async () => {
        if (++polls === 1) throw new Error('CDP sementara gagal');
        return ready;
      },
      tracker, now: () => t,
      sleep: async (ms: number) => { sleeps.push(ms); t += ms; },
      intervalMs, timeoutMs: 1_000, label: 'ready',
      predicate: (s: Snap) => s.grounded,
    })).resolves.toBe(ready);
    expect(sleeps).toEqual([intervalMs ?? 500]);
  });

  it('slice105: waitFor tidak mulai poll baru tepat di deadline', async () => {
    const state = queueState([snap({ grounded: false }), snap()]);
    let t = 0;
    await expect(waitForState({
      state, tracker: createPromptTracker(), label: 'ready',
      now: () => t, sleep: async (ms: number) => { t += ms; },
      timeoutMs: 500, predicate: (s: Snap) => s.grounded,
    })).rejects.toThrow(/timeout ready:.*"grounded":false/);
  });

  it('waitFor timeout membawa snapshot terakhir', async () => {
    const tracker = createPromptTracker();
    let t = 0;
    await expect(waitForState({
      state: queueState([snap({ grounded: false })]),
      tracker, sleep: noSleep, now: () => (t += 400),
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
      tracker, now: () => t, sleep: async (ms: number) => { t += ms; },
      label: 'landed', predicate: (s: Snap) => s.grounded,
      timeoutMs: 1_000, intervalMs: 400,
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
    let t = 0;
    await expect(runWalkJumpStep({
      state: queueState([
        snap(),
        snap({ grounded: false, position: { x: 3, y: 9, z: 0 } }),
      ]),
      now: () => t, jumpTimeoutMs: 1_000,
      key: recordKey,
      // Walk sleep 4000 lolos; polling jump sleep 200 gagal.
      sleep: async (ms: number) => {
        if (ms === 200) throw new Error('jump boom');
        t += ms;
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

  it('slice107: hold berhasil tapi keyUp gagal -> error asli merambat', async () => {
    const releaseError = new Error('keyUp boom');
    await expect(attemptPrompt({
      state: queueState([visibleSnap()]), tracker: createPromptTracker(),
      key: async (type: string) => {
        if (type === 'keyUp') throw releaseError;
      },
      sleep: noSleep,
    })).rejects.toBe(releaseError);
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
        // Poll tepat di deadline: tidak boleh menaikkan peak.
        snap({ position: { x: 3, y: 99, z: 0 } }),
      ]),
      key: async (type: string, code: string) => {
        // Latensi keyDown Space 250ms tidak boleh memakan
        // jendela jump 400ms.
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
      jumpTimeoutMs: 400,
    });
    expect(jump.air).toBe(true);
    expect(jump.peak).toBe(9);
  });

  it.each(['walk baseline', 'walk stop', 'landed', 'jump polling'])(
    'slice108: prompt hanya di %s, percobaan kosong tetap failed', async (visibleAt) => {
      const tracker = createPromptTracker();
      const sample = (phase: string, over?: Snap) => (phase === visibleAt ? visibleSnap : snap)(over);
      const stopPosition = { x: 3, y: 5, z: 0 };
      const state = queueState([
        sample('walk baseline'),
        sample('jump polling', { grounded: false, position: { ...stopPosition, y: 8 } }),
        snap({ position: stopPosition }), // Poll grounded sebelum waitFor landed.
        snap(), snap(), // Snapshot sebelum dan sesudah percobaan prompt.
      ]);
      let t = 0;
      await runWalkJumpStep({
        state, tracker, key: noSleep,
        now: () => t, sleep: async (ms: number) => { t += ms; }, jumpTimeoutMs: 1_000,
        // Stub hanya mengembalikan snapshot, tanpa mencatat ke tracker.
        // waitForState asli juga mencatatnya dan akan menutupi mutasi wrapper.
        waitFor: async (label: string) => sample(label, { position: stopPosition }),
        fallbackPosition: { x: 0, y: 5, z: 0 },
      });
      expect(tracker.sawVisiblePrompt).toBe(true);
      const attempt = await attemptPrompt({ state, tracker, key: noSleep, sleep: noSleep });
      expect(attempt).toMatchObject({ verdict: 'failed', pressed: null, visibleIds: [] });
    },
  );

  it('slice105: jump pulih dari reject, poll sampai grounded pertama sesudah airborne', async () => {
    const tracker = createPromptTracker();
    let t = 0;
    let polls = 0;
    const airborne = visibleSnap({ grounded: false, position: { x: 3, y: 8, z: 0 } });
    const stopped = snap({ position: { x: 3, y: 5, z: 0 } });
    const next = queueState([snap(), stopped, airborne, stopped]);
    const events: string[] = [];
    const { jump } = await runWalkJumpStep({
      state: async () => {
        if (++polls === 2) throw new Error('CDP sementara gagal');
        return next();
      },
      tracker, now: () => t, walkMs: 0, jumpTimeoutMs: 1_000,
      key: async (type: string, code: string) => { events.push(`${t}:${type}:${code}`); },
      sleep: async (ms: number) => { t += ms; },
      waitFor: async (label: string, predicate: (s: Snap) => boolean) => {
        expect(predicate(airborne)).toBe(false);
        expect(predicate(stopped)).toBe(true);
        if (label === 'landed') events.push(`${t}:landed`);
        return stopped;
      },
      fallbackPosition: { x: 0, y: 5, z: 0 },
    });
    expect(jump).toMatchObject({ air: true, peak: 8, grounded: true });
    expect(tracker.sawVisiblePrompt).toBe(true);
    expect(events.slice(-2)).toEqual(['600:keyUp:Space', '600:landed']);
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

  describe('slice105: gate checkpoint per kanal', () => {
    const ok = {
      ready: { spawn: { fallback: false }, scriptErrors: 0 },
      walk: { dxz: 3 }, air: true, peak: 7, baseY: 5,
      landed: { grounded: true, scriptErrors: 0 },
      prompt: { verdict: 'triggered', scriptErrorsAfter: 0 },
    };

    it('walk > 2 dan peak > baseY + 1, tepat di kedua batas', () => {
      for (const delta of [-0.125, 0, 0.125]) {
        expect(checkpointPass({ ...ok, walk: { dxz: 2 + delta } }))
          .toBe(delta > 0);
        expect(checkpointPass({ ...ok, peak: ok.baseY + 1 + delta }))
          .toBe(delta > 0);
      }
    });

    it('fallback wajib false; tiap fase wajib punya scriptErrors numerik nol', () => {
      expect(checkpointPass(ok)).toBe(true);
      for (const fallback of [true, undefined, 0]) {
        expect(checkpointPass({ ...ok, ready: { ...ok.ready, spawn: { fallback } } }))
          .toBe(false);
      }
      for (const bad of [1, '0', undefined]) {
        expect(checkpointPass({ ...ok, ready: { ...ok.ready, scriptErrors: bad } }))
          .toBe(false);
        expect(checkpointPass({ ...ok, landed: { ...ok.landed, scriptErrors: bad } }))
          .toBe(false);
        expect(checkpointPass({ ...ok, prompt: { ...ok.prompt, scriptErrorsAfter: bad } }))
          .toBe(false);
      }
    });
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

  it('slice106/107: ID sibling bukan dispatch untuk target di kedua arah', () => {
    // Exporter memberi suffix -2 pada sibling dengan slug sama.
    const stampId = 'game/workspace/post/stamp';
    const siblingId = `${stampId}-2`;
    const base = {
      census: { total: 2, enabled: 2 }, visibleCount: 1, afterVisibleCount: 1,
      dispatchesBefore: 0, dispatchesAfter: 1,
    };
    for (const [targetId, otherId] of [[stampId, siblingId], [siblingId, stampId]]) {
      expect(promptVerdict({ ...base, targetId, lastDispatchedPromptId: targetId })).toBe('triggered');
      expect(promptVerdict({ ...base, targetId, lastDispatchedPromptId: otherId })).toBe('failed');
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
    // Sensus rusak juga harus gagal di jalur triggered.
    expect(promptVerdict({
      ...triggered, census: { total: 1, enabled: 2 },
    })).toBe('failed');
    // Counter dispatch turun = reset/rusak, termasuk turun ke nonzero.
    const noVisible = {
      census: { total: 0, enabled: 0 }, visibleCount: 0,
      afterVisibleCount: 0, targetId: null,
      lastDispatchedPromptId: null, dispatchesBefore: 5,
    };
    expect(promptVerdict({ ...noVisible, dispatchesAfter: 5 })).toBe('none-visible');
    for (const dispatchesAfter of [0, 3]) {
      expect(promptVerdict({ ...noVisible, dispatchesAfter })).toBe('failed');
    }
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

describe('walk-to-prompt (slice121)', () => {
  it('steerKeys: yaw0 target -Z = W, +X = D, diagonal W+D', () => {
    const pos = { x: 0, y: 0, z: 0 };
    expect(steerKeys({ position: pos, yaw: 0, target: [0, 0, -26] }))
      .toEqual(['KeyW']);
    expect(steerKeys({ position: pos, yaw: 0, target: [26, 0, 0] }))
      .toEqual(['KeyD']);
    expect(steerKeys({ position: pos, yaw: 0, target: [10, 0, -10] }))
      .toEqual(['KeyW', 'KeyD']);
    expect(steerKeys({ position: pos, yaw: Math.PI, target: [0, 0, -26] }))
      .toEqual(['KeyS']);
  });

  it('jalan sampai terlihat, semua tombol dilepas', async () => {
    keys.length = 0;
    const near = (d: number) => snap({
      camera: { yaw: 0 },
      prompts: { visibleIds: [], visibleDetails: [],
        dispatches: 0, triggers: 0, lastDispatchedPromptId: null,
        census: { total: 1, enabled: 1, overlayEnabled: true,
          nearest: { id: 'p1', distance: d,
            maxActivationDistance: 10, position: [0, 5, -26] } } },
    });
    let t = 0;
    const out = await walkToPromptStep({
      state: queueState([near(26), near(15), visibleSnap()]),
      key: recordKey, sleep: noSleep,
      tracker: createPromptTracker(), now: () => (t += 100),
      timeoutMs: 60_000,
    });
    expect(out).toMatchObject({ reached: true, reason: 'visible',
      startDistance: 26, targetId: 'p1' });
    expect(keys).toContain('keyDown:KeyW');
    expect(keys.at(-1)).toBe('keyUp:KeyW');
  });

  it('tanpa nearest: berhenti jujur, bukan timeout', async () => {
    let t = 0;
    const out = await walkToPromptStep({
      state: queueState([snap({ camera: { yaw: 0 } })]),
      key: recordKey, sleep: noSleep,
      tracker: createPromptTracker(), now: () => (t += 100),
      timeoutMs: 60_000,
    });
    expect(out).toMatchObject({ reached: false,
      reason: 'no-nearest-target' });
  });

  it('requireTriggered: none-visible tidak pass', () => {
    const base = {
      ready: { spawn: { fallback: false }, scriptErrors: 0 },
      walk: { dxz: 10 }, air: true, peak: 9, baseY: 5,
      landed: { grounded: true, scriptErrors: 0 },
      prompt: { verdict: 'none-visible', scriptErrorsAfter: 0 },
    };
    expect(checkpointPass(base)).toBe(true);
    expect(checkpointPass({ ...base, requireTriggered: true }))
      .toBe(false);
  });
});

describe('walk-to-prompt Sol R1 regressions', () => {
  const nearSnap = (visibleIds: string[]) => snap({
    camera: { yaw: 0 },
    prompts: { visibleIds, visibleDetails: [],
      dispatches: 0, triggers: 0, lastDispatchedPromptId: null,
      census: { total: 2, enabled: 2, overlayEnabled: true,
        nearest: { id: 'p1', distance: 20,
          maxActivationDistance: 5, position: [0, 5, -20] } } },
  });
  it('prompt lain terlihat tidak dihitung sampai target', async () => {
    let t = 0;
    const out = await walkToPromptStep({
      state: queueState([nearSnap(['p2'])]),
      key: recordKey, sleep: async (ms: number) => { t += ms; },
      tracker: createPromptTracker(), now: () => t,
      timeoutMs: 1_000,
    });
    expect(out).toMatchObject({ reached: false, reason: 'timeout',
      targetId: 'p1' });
  });
  it('keyUp gagal: semua dilepas dicoba, error naik', async () => {
    const attempted: string[] = [];
    const flakyKey = async (type: string, code: string) => {
      attempted.push(`${type}:${code}`);
      if (type === 'keyUp' && code === 'KeyW') {
        throw new Error('release gagal');
      }
    };
    let t = 0;
    const diag = snap({
      camera: { yaw: 0 },
      prompts: { visibleIds: [], visibleDetails: [],
        dispatches: 0, triggers: 0, lastDispatchedPromptId: null,
        census: { total: 1, enabled: 1, overlayEnabled: true,
          nearest: { id: 'p1', distance: 20,
            maxActivationDistance: 5, position: [14, 5, -14] } } },
    });
    await expect(walkToPromptStep({
      state: queueState([diag, visibleSnap({
        prompts: { visibleIds: ['p1'], visibleDetails: [],
          dispatches: 0, triggers: 0,
          lastDispatchedPromptId: null,
          census: { total: 1, enabled: 1, overlayEnabled: true,
            nearest: { id: 'p1', distance: 4,
              maxActivationDistance: 5,
              position: [14, 5, -14] } } },
      })]),
      key: flakyKey, sleep: noSleep,
      tracker: createPromptTracker(), now: () => (t += 100),
      timeoutMs: 60_000,
    })).rejects.toThrow();
    expect(attempted).toContain('keyUp:KeyW');
    expect(attempted).toContain('keyUp:KeyD');
  });
  it('timeoutMs tidak valid ditolak', async () => {
    await expect(walkToPromptStep({
      state: queueState([snap()]), key: recordKey,
      sleep: noSleep, tracker: createPromptTracker(),
      timeoutMs: Number.NaN,
    })).rejects.toThrow(/tidak valid/);
  });
});

describe('attemptPrompt target binding (Sol R2)', () => {
  it('target hilang, prompt lain terlihat: tidak menekan, failed', async () => {
    keys.length = 0;
    const onlyB = snap({
      prompts: { visibleIds: ['p2'],
        visibleDetails: [{ id: 'p2', keyboardKeyCode: 'E',
          holdDuration: 0 }],
        dispatches: 0, triggers: 0, lastDispatchedPromptId: null,
        census },
    });
    const out = await attemptPrompt({
      state: queueState([onlyB]), key: recordKey,
      sleep: noSleep, tracker: createPromptTracker(),
      targetId: 'p1',
    });
    expect(out.pressed).toBeNull();
    expect(out.verdict).toBe('failed');
    expect(keys).toEqual([]);
  });
});

describe('attemptPrompt observe-only (Astra final)', () => {
  it('press:false tidak menekan walau target terlihat', async () => {
    keys.length = 0;
    const out = await attemptPrompt({
      state: queueState([visibleSnap()]), key: recordKey,
      sleep: noSleep, tracker: createPromptTracker(),
      targetId: 'p1', press: false,
    });
    expect(out.pressed).toBeNull();
    expect(out.verdict).toBe('failed');
    expect(keys).toEqual([]);
  });
});

describe('readiness CDP (slice122)', () => {
  it.each([true, false])('evaluate berulang gagal cepat: fatal=%s', async (fatal) => {
    let polls = 0;
    let t = 0;
    const error = Object.assign(new Error('Runtime.evaluate timeout'), { cdpClosed: fatal });
    const result = waitForState({
      state: async () => { polls++; throw error; },
      tracker: createPromptTracker(), now: () => t,
      sleep: async (ms: number) => { t += ms; },
      label: 'playableReady', predicate: () => true, timeoutMs: 600_000,
    });
    if (fatal) await expect(result).rejects.toBe(error);
    else await expect(result).rejects.toThrow(/playableReady.*3 kali.*Runtime\.evaluate timeout/);
    expect(polls).toBe(fatal ? 1 : 3);
    expect(t).toBe(fatal ? 0 : 1_000);
  });

  it.each([false, true])('timeout evaluate tidak menutup socket sehat: closed=%s', async (closed) => {
    let polls = 0;
    let t = 0;
    const ready = snap();
    const socket = {
      closed: false,
      evaluate: async (_expression: string, ms: number, opts: { fatalTimeout: boolean }) => {
        expect(opts.fatalTimeout).toBe(false);
        expect(ms).toBe(polls === 0 ? 30_000 : 9_500);
        if (++polls === 1) {
          if (closed) { socket.closed = true; throw new Error('socket lost'); }
          t += ms;
          throw Object.assign(new Error('slow evaluate'), { cdpTimeout: true });
        }
        return ready;
      },
    };
    const out = waitForState({
      state: (remaining: number) => evaluateCheckpoint(socket, 'ready', remaining),
      tracker: createPromptTracker(), now: () => t,
      sleep: async (ms: number) => { t += ms; },
      label: 'playableReady', predicate: () => true, timeoutMs: 40_000,
    });
    if (closed) await expect(out).rejects.toMatchObject({ cdpClosed: true });
    else await expect(out).resolves.toBe(ready);
    expect(polls).toBe(closed ? 1 : 2);
  });

  it('null saat boot memutus rangkaian error; pulih ke ready', async () => {
    let polls = 0;
    let t = 0;
    const ready = snap();
    await expect(waitForState({
      state: async () => {
        if (++polls === 3) return null;
        if (polls === 6) return ready;
        throw new Error('Execution context was destroyed');
      },
      tracker: createPromptTracker(), now: () => t,
      sleep: async (ms: number) => { t += ms; },
      label: 'playableReady', predicate: (s: Snap) => s.playableReady, timeoutMs: 5_000,
    })).resolves.toBe(ready);
    expect(polls).toBe(6);
  });

  it('snapshot ready yang tiba setelah deadline tidak dikreditkan', async () => {
    let t = 0;
    await expect(waitForState({
      state: async () => { t += 1_001; return snap(); },
      tracker: createPromptTracker(), now: () => t, sleep: noSleep,
      label: 'playableReady', predicate: () => true, timeoutMs: 1_000,
    })).rejects.toThrow(/timeout playableReady/);
  });
});

describe('dismissStartMenuStep (slice122)', () => {
  it('release dikirim sebelum ACK press; kedua ACK tetap ditunggu', async () => {
    const events: string[] = [];
    let ackPress!: () => void;
    let ackRelease!: () => void;
    const press = new Promise<void>((resolve) => { ackPress = resolve; });
    const release = new Promise<void>((resolve) => { ackRelease = resolve; });
    let done = false;
    const click = clickMain(async (method: string, event: { type: string }) => {
      expect(method).toBe('Input.dispatchMouseEvent');
      events.push(event.type);
      await (event.type === 'mousePressed' ? press : release);
    }, { x: 12, y: 15 }, 5_000).then(() => { done = true; });
    expect(events).toEqual(['mousePressed', 'mouseReleased']);
    ackPress();
    await press;
    expect(done).toBe(false);
    ackRelease();
    await click;
    expect(done).toBe(true);
  });

  it('release tetap dikirim saat press gagal; error tidak disembunyikan', async () => {
    const events: string[] = [];
    const error = new Error('press ACK failed');
    await expect(clickMain(async (_method: string, { type }: { type: string }) => {
      events.push(type);
      if (type === 'mousePressed') throw error;
    }, { x: 12, y: 15 }, 1_000)).rejects.toMatchObject({ errors: [error] });
    expect(events).toEqual(['mousePressed', 'mouseReleased']);
  });

  it.each([
    ['missing', false, 'main-missing', 0, 0],
    ['retry', true, 'main-dismissed', 2, 25_000],
    ['slow', true, 'main-dismissed', 1, 25_000],
    ['visible', false, 'main-not-dismissed', 1, 30_000],
    ['stall', false, 'main-frames-stalled', 1, 16_000],
    ['late', false, 'main-not-dismissed', 1, 31_000],
  ] as const)('MAIN %s', async (mode, dismissed, reason, attempts, elapsed) => {
    let t = 0;
    let clicks = 0;
    const points: unknown[] = [];
    const rect = { x: 485, y: 320 };
    const out = await dismissStartMenuStep({
      evaluate: async () => {
        let visible = mode !== 'missing';
        if ((mode === 'retry' || mode === 'slow') && t >= 25_000) visible = false;
        if (mode === 'late' && t === 29_000) { t += 2_000; visible = false; }
        const completedFrame = mode === 'stall' ? 0 : Math.floor(t / 4_000);
        return { rect: visible ? rect : null, clicks, completedFrame, simSeconds: completedFrame / 10 };
      },
      click: async (point: unknown) => {
        points.push(point);
        if (mode !== 'retry' || points.length > 1) clicks++;
      },
      now: () => t, sleep: async (ms: number) => { t += ms; },
      timeoutMs: 30_000,
    });
    expect(out).toEqual({ dismissed, reason, attempts });
    expect(points).toEqual(Array.from({ length: attempts }, () => rect));
    expect(t).toBe(elapsed);
  });

  it('MAIN dengan rect positif tetap dianggap tersembunyi jika ancestor transparan', async () => {
    let t = 0;
    const menu = { parentElement: null };
    const button = { parentElement: menu, textContent: 'MAIN',
      getBoundingClientRect: () => ({ x: 15, y: 20, width: 10, height: 20 }) };
    let opacity = '1';
    const hud = { stats: { clicks: 0 } };
    const out = await dismissStartMenuStep({
      evaluate: async (expression: string) => new Function(
        'document', 'getComputedStyle', 'window', `return ${expression}`,
      )({ querySelectorAll: () => [button] }, (el: unknown) => ({
        display: 'block', visibility: 'visible', opacity: el === menu ? opacity : '1',
      }), { __playtest: { hud, bridge: { checkpointState: () => ({ completedFrame: 3, simSeconds: 0.3 }) } } }),
      click: async (point: unknown) => {
        expect(point).toEqual({ x: 20, y: 30 });
        hud.stats.clicks++;
        opacity = '0';
      },
      now: () => t, sleep: async (ms: number) => { t += ms; },
      timeoutMs: 1_000,
    });
    expect(out).toEqual({ dismissed: true, reason: 'main-dismissed', attempts: 1 });
  });
});

// Controller 16 stud/dtk; state hanya membaca posisi, bukan menggesernya.
function motion(x = 0, z = 0, ignoreWasd = false) {
  const held = new Set<string>();
  const events: string[] = [];
  let t = 0;
  let steps = 10, walkSteps = 0, walkX = 0, walkZ = 0, fraction = 0;
  let teleports = 0, respawns = 0;
  return {
    held, events, now: () => t, position: () => ({ x, y: 5, z }),
    telemetry: () => ({ stepCount: steps, motion: { steps: walkSteps, x: walkX, z: walkZ,
      teleports, respawns, startedFrame: steps, completedFrame: steps } }),
    moveTo: (nextZ: number) => { z = nextZ; },
    bumpTeleport: () => { teleports++; },
    bumpRespawn: () => { respawns++; },
    key: async (type: string, code: string) => {
      events.push(`${type}:${code}`);
      if (type === 'keyDown') held.add(code);
      else held.delete(code);
    },
    sleep: async (ms: number) => {
      t += ms;
      if (ignoreWasd) return;
      fraction += ms * 60 / 1_000;
      const ticks = Math.floor(fraction);
      fraction -= ticks;
      steps += ticks;
      const dx = Number(held.has('KeyD')) - Number(held.has('KeyA'));
      const dz = Number(held.has('KeyS')) - Number(held.has('KeyW'));
      const scale = 16 * ticks / 60 / (Math.hypot(dx, dz) || 1);
      if (dx || dz) walkSteps += ticks;
      walkX += dx * scale;
      walkZ += dz * scale;
      x += dx * scale;
      z += dz * scale;
    },
  };
}

describe('CLI orchestration permanen + Desa quest (slice122)', () => {
  it.each([[0, 3.2], [0, -3.2], [3.2, 3.2], [0, 12]])(
    'walkToTargetStep tidak overshoot dari (%s, %s)', async (x, z) => {
      const sim = motion(x, z);
      const heldAtSample: number[] = [];
      const out = await walkToTargetStep({
        ...sim,
        state: async () => {
          heldAtSample.push(sim.held.size);
          return snap({ camera: { yaw: 0 }, position: sim.position(), ...sim.telemetry() });
        },
        tracker: createPromptTracker(), timeoutMs: 2_000,
        targetPosition: [0, 5, 0], radius: 2.5,
      });
      expect(out).toMatchObject({ reached: true, reason: 'in-radius' });
      expect(out.endDistance).toBeLessThanOrEqual(2.5);
      expect(sim.held.size).toBe(0);
      expect(heldAtSample.every((count) => count === 0)).toBe(true);
    },
  );

  it('walkToTargetStep menolak koordinat tidak lengkap atau tidak finite', async () => {
    for (const targetPosition of [[0, 0], [Number.NaN, 0, 0]]) {
      await expect(walkToTargetStep({
        state: queueState([snap()]), key: recordKey, sleep: noSleep,
        tracker: createPromptTracker(), targetPosition,
      })).rejects.toThrow(/tidak valid/);
    }
  });

  it('walk-to-prompt terlihat sejak spawn: tidak perlu bergerak', async () => {
    const sim = motion();
    await expect(walkToPromptStep({
      ...sim, tracker: createPromptTracker(), requireWalkEvidence: true,
      state: async () => snap({ prompts: { visibleIds: ['p1'], census: {
        nearest: { id: 'p1', position: [0, 5, -4], distance: 4, maxActivationDistance: 10 },
      } } }),
    })).resolves.toMatchObject({ reached: true, reason: 'visible', movementPolls: 0 });
    expect(sim.events).toEqual([]);
  });

  it('ACK keyDown gagal: tetap coba keyUp untuk tombol yang mungkin terkirim', async () => {
    const sim = motion();
    const error = new Error('ACK gagal');
    const result = walkToTargetStep({
      ...sim, tracker: createPromptTracker(),
      state: async () => snap({ position: sim.position() }), targetPosition: [0, 5, -100],
      key: async (type: string, code: string) => {
        await sim.key(type, code);
        if (type === 'keyDown') throw error;
      },
    });
    await expect(result).rejects.toMatchObject({ errors: [error] });
    expect(sim.events).toEqual(['keyDown:KeyW', 'keyUp:KeyW']);
    expect(sim.held.size).toBe(0);
  });

  it('deadline habis selama keyDown: jangan tahan tombol, tetap lepas', async () => {
    const sim = motion();
    const out = await walkToTargetStep({
      ...sim, tracker: createPromptTracker(), timeoutMs: 100,
      state: async () => snap({ position: sim.position() }), targetPosition: [0, 5, -100],
      key: async (type: string, code: string) => {
        if (type === 'keyDown') await sim.sleep(100);
        await sim.key(type, code);
      },
    });
    expect(out).toMatchObject({ reached: false, reason: 'timeout' });
    expect(sim.events).toEqual(['keyDown:KeyW', 'keyUp:KeyW']);
    expect(sim.now()).toBe(100);
  });

  const readySnap = () => snap({
    spawn: { fallback: false, position: { x: 0, y: 5, z: 0 } },
  });
  const waitForStub = async (_l: string, pred: (s: Snap) => boolean) => {
    const s = snap({ position: { x: 0, y: 5, z: -4 } });
    if (!pred(s)) throw new Error('waitFor stub predicate');
    return s;
  };

  it('orchestration walk-mode: unreached tidak dikreditkan interaksi', async () => {
    keys.length = 0; let t = 0;
    // Spawn: nearest p1 tapi tidak terlihat; walk timeout
    // singkat; observasi unreached tanpa tekan; lalu
    // walk/jump stub state grounded.
    const near = snap({ camera: { yaw: 0 }, prompts: {
      visibleIds: [], visibleDetails: [], dispatches: 0, triggers: 0,
      lastDispatchedPromptId: null,
      census: { total: 1, enabled: 1, overlayEnabled: true,
        nearest: { id: 'p1', distance: 20,
          maxActivationDistance: 5, position: [0, 5, -20] } } } });
    const ready = { ...near,
      spawn: { fallback: false, position: { x: 0, y: 5, z: 0 } } };
    const out = await runCheckpointOrchestration({
      state: queueState([near]), key: recordKey, sleep: noSleep,
      tracker: createPromptTracker(), waitFor: waitForStub,
      ready, walkToPrompt: true, walkTimeoutMs: 1,
      now: () => (t += 1000),
    });
    expect(out.prompt.phase).toBe('walk-to-prompt-unreached');
    expect(out.prompt.pressed).toBeNull();
    expect(out.pass).toBe(false);
    expect(keys).not.toContain('keyDown:KeyE');
  });

  it('orchestration non-walk: none-visible lalu landed attempt', async () => {
    let t = 0;
    const out = await runCheckpointOrchestration({
      state: queueState([snap()]), key: recordKey, sleep: noSleep,
      tracker: createPromptTracker(), waitFor: waitForStub,
      ready: readySnap(), walkToPrompt: false,
      now: () => (t += 1000),
    });
    expect(out.prompt.phase).toBe('landed');
    expect(out.prompt.verdict).toBe('none-visible');
  });

  const berryLabel = (text: string, screenGuiName = 'DesaHijauUi') =>
    ({ text, screenGuiName, className: 'TextLabel' });

  it('counter memakai satu label asli Desa, bukan skor HUD lain atau teks rusak', () => {
    const baseline = berryLabel('2. Kasih berry ke kelinci  0/15');
    const advanced = berryLabel('2. Kasih berry ke kelinci  1/15');
    expect(readDesaQuestProgress([baseline])).toEqual({ fed: 0, total: 15 });
    const hidden = { ...advanced, ancestorHidden: true };
    expect(readDesaQuestProgress([hidden], true)).toEqual({ fed: 1, total: 15 });
    expect(readDesaQuestProgress([advanced], true)).toBeNull();
    expect(readDesaQuestProgress([hidden, baseline], true)).toBeNull();
    expect(readDesaQuestProgress([berryLabel('3. Antar kado ke rumah  0/9'),
      berryLabel('2. Kasih berry ke kelinci  5/15', 'HUDLain'), advanced]))
      .toEqual({ fed: 1, total: 15 });
    expect(readDesaQuestProgress([berryLabel('Kasih berry ke kelinci  1/15')]))
      .toEqual({ fed: 1, total: 15 });
    for (const texts of [undefined, [baseline, advanced], [berryLabel('1/15')],
      [berryLabel('2. Kasih berry ke kelinci  1/9')],
      [berryLabel('2. Kasih berry ke kelinci  16/15')]]) {
      expect(readDesaQuestProgress(texts)).toBeNull();
    }
  });

  it('hanya payload print Quest berry terakhir, tanpa memakai ulang event sebelum baris rusak', () => {
    const log = ['[print] Quest berry\t0\t0\tfalse', '[print] Quest berry\t0\t1\tfalse',
      '[print] Quest gift\t1', '[warn] Quest berry\t1\t0\tfalse'];
    expect(readDesaBerryEvent(log)).toEqual({ count: 2, fed: 0, carrying: 1, befriended: false });
    expect(readDesaBerryEvent([...log, '[print] Quest berry\t1\t0\tfalse'])).toEqual(
      { count: 3, fed: 1, carrying: 0, befriended: false });
    expect(readDesaBerryEvent([...log, '[print] Quest berry\t1\t0\tfalse stale'])).toBeNull();
    expect(readDesaBerryEvent(undefined)).toBeNull();
    expect(readDesaBerryEvent([])).toBeNull();
  });

  type QuestMode = 'fed' | 'berry-jump' | 'rabbit-jump' | 'short-rabbit' | 'pickup-in-radius'
    | 'unchanged' | 'missing' | 'missing-baseline' | 'fade' | 'late' | 'other-target'
    | 'prompt-teleport' | 'prompt-teleport-counter' | 'prompt-respawn-counter'
    | 'feed-teleport' | 'feed-teleport-counter' | 'baseline-counters'
    | 'spawn-motion-missing' | 'carry-motion-missing' | 'feed-motion-missing' | 'hidden-hud';
  type CardMode = 'open' | 'hidden' | 'retry' | 'stays-closed' | 'late' | 'teleport' | 'drift'
    | 'advanced' | 'motion-missing';
  type Cleaner = { pinned: boolean; patch?: Partial<Record<'beforeE' | 'carrying' | 'fed', Snap>> };
  const disabledFrame = (active: boolean) => ({ present: true, screenDisplay: 'none',
    display: active ? 'flex' : 'none', visible: false });
  function playQuest(mode: QuestMode, card: CardMode = 'open', timeoutsAfterClick = 0,
    cleaner?: Cleaner) {
    const sim = motion();
    const cardClicks: unknown[] = [];
    let dispatches = 0;
    let rabbitPulses = 0;
    let arrivalSamples = 0;
    const rabbitZ = mode === 'short-rabbit' ? -25.6 : -60;
    const id = mode === 'other-target' ? 'p-lain'
      : 'game/workspace/berrygame/berries/berry7/ball/ambilberryprompt';
    const result = runDesaQuestStep({
      ...sim, tracker: createPromptTracker(),
      isPinnedDesa: cleaner?.pinned ?? false,
      rabbitPosition: [0, 5, rabbitZ], walkTimeoutMs: 10_000,
      cardTimeoutMs: timeoutsAfterClick ? 75_000 : 1_000,
      clickQuest: async (point: unknown) => {
        cardClicks.push(point);
        if (card === 'teleport') sim.bumpTeleport();
        if (card === 'drift') sim.moveTo(-2);
        if (card === 'late') await sim.sleep(1_000);
      },
      state: async (remainingMs = 30_000) => {
        if (cardClicks.length && timeoutsAfterClick > 0) {
          timeoutsAfterClick--;
          await sim.sleep(Math.min(30_000, remainingMs));
          throw Object.assign(new Error('Runtime.evaluate timeout'), { cdpTimeout: true });
        }
        const position = sim.position();
        const distance = Math.abs(position.z + 26);
        const visible = distance <= 10 && dispatches === 0;
        const arrived = rabbitPulses > 0 && Math.abs(position.z - rabbitZ) <= 2.5;
        if (arrived) arrivalSamples++;
        const feed = arrivalSamples >= 2;
        if (feed && mode === 'late') await sim.sleep(16_000);
        const fed = card === 'advanced' || (feed && mode !== 'unchanged' && mode !== 'fade')
          ? 1 : 0;
        const retry = card === 'retry' && cardClicks.length === 1;
        const closed = card !== 'open' && (!cardClicks.length || card === 'stays-closed' || retry);
        const questProgress = closed || mode === 'missing-baseline' || (feed && mode === 'missing')
          ? null : { fed, total: 15 };
        const snapshot = snap({
          questButton: closed && sim.now() >= (retry ? 500 : 250) ? { x: 64, y: 130 } : null,
          camera: { yaw: 0 }, position, questProgress, ...sim.telemetry(),
          ...(mode === 'spawn-motion-missing'
            || (card === 'motion-missing' && cardClicks.length > 0)
            || (mode === 'carry-motion-missing' && dispatches > 0)
            || (mode === 'feed-motion-missing' && arrivalSamples >= 2)
            ? { motion: undefined }
            : mode === 'baseline-counters'
              ? { motion: { ...sim.telemetry().motion, teleports: 3, respawns: 2 } }
              : {}),
          spawn: { fallback: false, position: { x: 0, y: 5, z: 0 } },
          carryDot: mode === 'hidden-hud' && dispatches > 0
            ? { present: true, display: 'flex', screenDisplay: 'none', visible: false }
            : { present: true, visible: dispatches > 0 && !feed },
          progressBar: { present: true, visible: dispatches > 0 && !(feed && mode === 'fade') },
          prompts: {
            visibleIds: visible ? [id] : [],
            visibleDetails: visible ? [{ id, keyboardKeyCode: 'E', holdDuration: 0 }] : [],
            dispatches, triggers: dispatches,
            lastDispatchedPromptId: dispatches ? id : null,
            census: { total: 1, enabled: 1, overlayEnabled: true,
              nearest: { id, distance, maxActivationDistance: 10, position: [0, 5, -26] } },
          },
        });
        if (cleaner) {
          const carrying = dispatches > 0 && !feed;
          const cardHidden = closed || visible || dispatches > 0;
          Object.assign(snapshot, {
            carryDot: disabledFrame(carrying),
            progressBar: disabledFrame(dispatches > 0),
            berryEvent: { count: 1 + dispatches + Number(feed), fed,
              carrying: Number(carrying), befriended: false },
            hiddenQuestProgress: cardHidden ? { fed, total: 15 } : null,
            questProgress: cardHidden ? null : questProgress,
          });
          if (visible || dispatches) {
            Object.assign(snapshot, cleaner.patch?.[feed ? 'fed' : carrying ? 'carrying' : 'beforeE']);
          }
        }
        // Injeksi sesudah snapshot reached kelinci tertangkap:
        // teleport pre-feed tidak boleh tertutup baseline baru.
        if (arrivalSamples === 1 && mode === 'feed-teleport') sim.moveTo(rabbitZ);
        if (arrivalSamples === 1 && mode === 'feed-teleport-counter') sim.bumpTeleport();
        return snapshot;
      },
      key: async (type: string, code: string) => {
        await sim.key(type, code);
        if (type === 'keyDown' && code === 'KeyE' && Math.abs(sim.position().z + 26) <= 10) {
          dispatches++;
          if (mode === 'pickup-in-radius') sim.moveTo(rabbitZ);
          // Handler prompt teleport 10 stud sebelum kelinci:
          // leg pendek sesudahnya tidak boleh mensertifikasi quest.
          if (mode === 'prompt-teleport') sim.moveTo(rabbitZ + 10);
          if (mode === 'prompt-teleport-counter') sim.bumpTeleport();
          if (mode === 'prompt-respawn-counter') sim.bumpRespawn();
        }
      },
      sleep: async (ms: number) => {
        await sim.sleep(ms);
        if (!sim.held.has('KeyW')) return;
        if (mode === 'berry-jump' && !dispatches) sim.moveTo(-24);
        if (dispatches) {
          rabbitPulses++;
          // Dua pulsa sah tidak boleh menyamarkan satu teleport besar.
          if (mode === 'rabbit-jump' && rabbitPulses === 3) sim.moveTo(rabbitZ);
        }
      },
    });
    return { sim, result, cardClicks };
  }

  it('Desa quest penuh: dua leg bergerak hanya saat WASD, E lalu 0/15 -> 1/15', async () => {
    const { sim, result, cardClicks } = playQuest('fed');
    const out = await result;
    expect(cardClicks).toEqual([]);
    expect(out).toMatchObject({ pass: true, reason: 'quest-complete', phases: {
      spawn: { questProgress: { fed: 0, total: 15 } },
      carrying: { questProgress: { fed: 0, total: 15 } },
      fed: { questProgress: { fed: 1, total: 15 } },
    } });
    expect(out.phases.walkToBerry.movementPolls).toBeGreaterThanOrEqual(3);
    const rabbit = out.phases.walkToRabbit;
    expect(rabbit.movementPolls).toBeGreaterThanOrEqual(3);
    expect(rabbit.startDistance).toBeGreaterThan(2.5);
    expect(rabbit.endDistance).toBeLessThanOrEqual(2.5);
    const pickup = sim.events.indexOf('keyDown:KeyE');
    expect(pickup).toBeGreaterThan(0);
    expect(sim.events.slice(pickup + 1)).toContain('keyDown:KeyW');
    expect(sim.held.size).toBe(0);
  });

  it('kartu tersembunyi: tunggu dan klik ! Tugas sebelum WASD, wajib lihat 0/15', async () => {
    const { result, cardClicks } = playQuest('fed', 'hidden');
    await expect(result).resolves.toMatchObject({ pass: true, phases: {
      spawn: { questProgress: null },
      questCard: { attempts: 1, questProgress: { fed: 0, total: 15 } },
      fed: { questProgress: { fed: 1, total: 15 } },
    } });
    expect(cardClicks).toEqual([{ x: 64, y: 130 }]);
  });

  it('retry ! Tugas hanya saat tombol muncul lagi dan baseline belum terlihat', async () => {
    const { result, cardClicks } = playQuest('fed', 'retry');
    await expect(result).resolves.toMatchObject({ pass: true, phases: {
      questCard: { attempts: 2, questProgress: { fed: 0, total: 15 } },
    } });
    expect(cardClicks).toHaveLength(2);
  });

  it('timeout CDP 30 detik setelah klik ! Tugas: lanjut ke 0/15 tanpa klik ulang', async () => {
    const { result, cardClicks } = playQuest('fed', 'hidden', 1);
    await expect(result).resolves.toMatchObject({ pass: true, phases: {
      questCard: { attempts: 1, questProgress: { fed: 0, total: 15 } },
    } });
    expect(cardClicks).toHaveLength(1);
  });

  it('timeout CDP berulang tidak memperpanjang deadline ! Tugas', async () => {
    const { result, sim, cardClicks } = playQuest('fed', 'hidden', 3);
    await expect(result).resolves.toMatchObject({ pass: false, reason: 'quest-progress-unavailable' });
    expect(sim.now()).toBe(75_000);
    expect(cardClicks).toHaveLength(1);
    expect(sim.events).toEqual([]);
  });

  it.each([
    ['motion-missing', 'quest-motion-unavailable'],
    ['drift', 'walk-uncommanded'],
    ['teleport', 'quest-counter-changed'],
  ] as const)('setelah timeout ! Tugas, %s tetap ditolak dari anchor spawn', async (card, detail) => {
    const { result, sim, cardClicks } = playQuest('fed', card, 1);
    await expect(result).resolves.toMatchObject({ pass: false, phases: {
      discontinuity: { phase: 'quest-card', detail },
    } });
    expect(cardClicks).toHaveLength(1);
    expect(sim.events).toEqual([]);
  });

  it('E terkirim tetapi BerryHUD tersembunyi bukan bukti CarryDot terlihat', async () => {
    const { result } = playQuest('hidden-hud', 'hidden');
    const out = await result;
    expect(out).toMatchObject({ pass: false, reason: 'carry-not-visible', phases: {
      prompt: { verdict: 'triggered' },
      carrying: { carryDot: { display: 'flex', screenDisplay: 'none', visible: false } },
    } });
    expect(out.phases.walkToRabbit).toBeUndefined();
  });

  it('cleaner ter-pin: event baru dan label cocok, tanpa mengklaim HUD terlihat', async () => {
    const { result, cardClicks } = playQuest('fed', 'hidden', 0, { pinned: true });
    await expect(result).resolves.toMatchObject({ pass: true, reason: 'quest-complete', phases: {
      berryEvidence: 'pinned-title-cleaner',
      questCard: { questProgress: { fed: 0, total: 15 } },
      beforeE: { carryDot: disabledFrame(false), berryEvent: { count: 1, carrying: 0 },
        questProgressSource: 'hidden-dom-label' },
      carrying: { carryDot: disabledFrame(true), progressBar: disabledFrame(true),
        berryEvent: { count: 2, fed: 0, carrying: 1 }, questProgressSource: 'hidden-dom-label',
        questProgress: { fed: 0, total: 15 } },
      fed: { carryDot: disabledFrame(false), progressBar: disabledFrame(true),
        berryEvent: { count: 3, fed: 1, carrying: 0 }, questProgressSource: 'hidden-dom-label',
        questProgress: { fed: 1, total: 15 } },
    } });
    expect(cardClicks).toHaveLength(1);
  });

  it('event dan label cocok tidak menggantikan HUD terlihat di bundle tak ter-pin', async () => {
    const { result } = playQuest('fed', 'open', 0, { pinned: false });
    await expect(result).resolves.toMatchObject({ pass: false, reason: 'carry-not-visible',
      phases: { berryEvidence: 'visible-hud' } });
  });

  it('label tersembunyi saja tidak bisa menetapkan baseline cleaner ter-pin', async () => {
    const { result, sim } = playQuest('fed', 'stays-closed', 0, { pinned: true });
    await expect(result).resolves.toMatchObject({ pass: false, reason: 'quest-progress-unavailable' });
    expect(sim.events).toEqual([]);
  });

  it('cleaner ter-pin tetap menerima label terlihat saat feed', async () => {
    const { result } = playQuest('fed', 'open', 0, { pinned: true, patch: {
      fed: { hiddenQuestProgress: null, questProgress: { fed: 1, total: 15 } },
    } });
    await expect(result).resolves.toMatchObject({ pass: true,
      phases: { fed: { questProgressSource: 'visible-text' } } });
  });

  it.each([
    ['event awal hilang', { beforeE: { berryEvent: null } }, 'carry-baseline'],
    ['dot sudah aktif', { beforeE: { carryDot: disabledFrame(true) } }, 'carry-baseline'],
    ['pickup basi', { carrying: {
      berryEvent: { count: 1, fed: 0, carrying: 1, befriended: false } } }, 'carry-unconfirmed'],
    ['dispatch saja', { carrying: { berryEvent: null } }, 'carry-unconfirmed'],
    ['dot mati', { carrying: { carryDot: disabledFrame(false) } }, 'carry-unconfirmed'],
    ['layar berubah', { carrying: {
      carryDot: { ...disabledFrame(true), screenDisplay: 'block' } } }, 'carry-unconfirmed'],
    ['pickup tanpa label', { carrying: { hiddenQuestProgress: null } }, 'quest-progress-unavailable'],
    ['feed sebelum NPC', { carrying: { hiddenQuestProgress: { fed: 1, total: 15 } } }, 'quest-progress-baseline'],
    ['feed basi', { fed: {
      berryEvent: { count: 2, fed: 1, carrying: 0, befriended: false } } }, 'feed-not-consumed'],
    ['berry tersisa', { fed: {
      berryEvent: { count: 3, fed: 1, carrying: 1, befriended: false } } }, 'feed-not-consumed'],
    ['fade bar', { fed: { progressBar: disabledFrame(false) } }, 'feed-not-consumed'],
    ['dot tetap aktif', { fed: { carryDot: disabledFrame(true) } }, 'feed-not-consumed'],
    ['label tidak naik', { fed: { hiddenQuestProgress: { fed: 0, total: 15 } } }, 'quest-progress-not-advanced'],
    ['counter bertentangan', { fed: { questProgress: { fed: 0, total: 15 } } }, 'quest-progress-unavailable'],
  ] as const)('cleaner ter-pin menolak %s', async (_case, patch, reason) => {
    const { result } = playQuest('fed', 'open', 0, { pinned: true, patch });
    await expect(result).resolves.toMatchObject({ pass: false, reason });
  });

  it.each([
    ['stays-closed', 'quest-progress-unavailable'],
    ['late', 'quest-progress-unavailable'],
    ['advanced', 'quest-progress-baseline'],
    ['motion-missing', 'quest-motion-unavailable'],
    ['teleport', 'quest-discontinuity'],
    ['drift', 'quest-discontinuity'],
  ] as const)('kartu Tugas %s gagal sebelum WASD', async (card, reason) => {
    const { result, sim, cardClicks } = playQuest('fed', card);
    await expect(result).resolves.toMatchObject({ pass: false, reason });
    expect(cardClicks).toHaveLength(1);
    expect(sim.events).toEqual([]);
  });

  it.each([
    ['berry-jump', 'berry-unreached', 'walkToBerry', 'walk-displacement'],
    ['rabbit-jump', 'rabbit-unreached', 'walkToRabbit', 'walk-displacement'],
    ['short-rabbit', 'rabbit-unreached', 'walkToRabbit', 'walk-insufficient-movement'],
  ] as const)('Desa quest %s bukan bukti perjalanan', async (mode, reason, phase, walkReason) => {
    const { sim, result } = playQuest(mode);
    await expect(result).resolves.toMatchObject({ pass: false, reason,
      phases: { [phase]: { reached: false, reason: walkReason } } });
    expect(sim.held.size).toBe(0);
  });

  // Kontinuitas quest-wide: baseline counter dari spawn, bukan
  // di-reseed tiap leg walk. Teleport handler prompt (E->carry)
  // dan teleport pre-feed (reached->fed) menggugurkan quest
  // meski leg/feed sesudahnya tampak sah.
  it.each([
    ['pickup-in-radius', 'prompt-carry', 'walk-uncommanded'],
    ['prompt-teleport', 'prompt-carry', 'walk-uncommanded'],
    ['prompt-teleport-counter', 'prompt-carry', 'quest-counter-changed'],
    ['prompt-respawn-counter', 'prompt-carry', 'quest-counter-changed'],
    ['feed-teleport', 'feed', 'walk-uncommanded'],
    ['feed-teleport-counter', 'feed', 'quest-counter-changed'],
  ] as const)('Desa quest %s: diskontinuitas %s ditolak', async (mode, phase, detail) => {
    const { sim, result } = playQuest(mode);
    await expect(result).resolves.toMatchObject({ pass: false,
      reason: 'quest-discontinuity',
      phases: { discontinuity: { phase, detail } } });
    expect(sim.held.size).toBe(0);
  });

  it.each([
    'spawn-motion-missing', 'carry-motion-missing', 'feed-motion-missing',
  ] as const)('Desa quest %s: motion tak tersedia gagal tertutup', async (mode) => {
    const { sim, result } = playQuest(mode);
    await expect(result).resolves.toMatchObject({ pass: false,
      reason: 'quest-motion-unavailable' });
    if (mode === 'spawn-motion-missing') expect(sim.events).toEqual([]);
    expect(sim.held.size).toBe(0);
  });

  it('counter teleport/respawn sebelum quest adalah baseline, bukan kegagalan', async () => {
    const { result } = playQuest('baseline-counters');
    await expect(result).resolves.toMatchObject({ pass: true,
      reason: 'quest-complete',
      phases: { continuity: { counterBaseline: { teleports: 3, respawns: 2 } } } });
  });

  it('release WASD terlambat 270ms: jalan asli tetap dikreditkan, konvergen', async () => {
    const sim = motion(0, 3.2);
    const out = await walkToTargetStep({
      ...sim, tracker: createPromptTracker(), requireWalkEvidence: true,
      timeoutMs: 10_000, targetPosition: [0, 5, 0], radius: 2.5,
      state: async () => snap({ camera: { yaw: 0 }, position: sim.position(),
        ...sim.telemetry() }),
      key: async (type: string, code: string) => {
        if (type === 'keyUp') await sim.sleep(270);
        await sim.key(type, code);
      },
    });
    expect(out).toMatchObject({ reached: true, reason: 'in-radius' });
    expect(out.endDistance).toBeLessThanOrEqual(2.5);
    expect(sim.held.size).toBe(0);
  });

  it('gerakan scripted tanpa langkah controller ditolak meski posisi maju', async () => {
    const sim = motion(0, 0, true);
    let z = 0;
    const out = await walkToPromptStep({
      ...sim, tracker: createPromptTracker(), requireWalkEvidence: true,
      timeoutMs: 10_000,
      state: async () => snap({ camera: { yaw: 0 }, position: sim.position(),
        ...sim.telemetry(), prompts: {
          visibleIds: Math.abs(sim.position().z + 26) <= 10 ? ['p1'] : [],
          visibleDetails: [], dispatches: 0, triggers: 0,
          lastDispatchedPromptId: null,
          census: { total: 1, enabled: 1, overlayEnabled: true,
            nearest: { id: 'p1', position: [0, 5, -26],
              distance: Math.abs(sim.position().z + 26),
              maxActivationDistance: 10 } },
        } }),
      sleep: async (ms: number) => {
        await sim.sleep(ms);
        if (sim.held.has('KeyW')) { z -= 3.2; sim.moveTo(z); }
      },
    });
    expect(out).toMatchObject({ reached: false, reason: 'walk-controller-steps' });
  });

  it('prompt dalam jangkauan tapi tak terlihat: lompatan ke terlihat ditolak', async () => {
    const sim = motion(0, 0, true);
    let jumped = false;
    const out = await walkToPromptStep({
      ...sim, tracker: createPromptTracker(), requireWalkEvidence: true,
      timeoutMs: 10_000,
      state: async () => snap({ camera: { yaw: 0 }, position: sim.position(),
        ...sim.telemetry(), prompts: {
          visibleIds: jumped ? ['p1'] : [],
          visibleDetails: [], dispatches: 0, triggers: 0,
          lastDispatchedPromptId: null,
          census: { total: 1, enabled: 1, overlayEnabled: true,
            nearest: { id: 'p1', position: [0, 5, -9],
              distance: Math.abs(sim.position().z + 9),
              maxActivationDistance: 10 } },
        } }),
      sleep: async (ms: number) => {
        await sim.sleep(ms);
        if (sim.held.has('KeyW') && !jumped) { jumped = true; sim.moveTo(-9); }
      },
    });
    expect(out.reached).toBe(false);
  });

  it('error compile Desa ter-pin persis dikenal; varian lain gagal spawn-state', async () => {
    const id = 'game/serverscriptservice/dh-awanserver';
    const known = { instanceId: id, phase: 'compile', context: 'server',
      runContext: 'server',
      message: `chunk "${id}" failed: [string "${id}"]:8: Malformed number` };
    const run = (details: unknown[], pinned: boolean) => runDesaQuestStep({
      state: async () => snap({
        spawn: { fallback: false, position: { x: 0, y: 5, z: 0 } },
        camera: { yaw: 0 },
        motion: { steps: 0, x: 0, z: 0, teleports: 0, respawns: 0,
          startedFrame: 10, completedFrame: 10 },
        carryDot: { present: true, visible: false },
        questProgress: { fed: 0, total: 15 },
        scriptErrors: details.length, scriptErrorDetails: details,
      }),
      key: recordKey, sleep: noSleep, tracker: createPromptTracker(),
      rabbitPosition: [0, 5, -60], walkTimeoutMs: 1, isPinnedDesa: pinned,
    });
    // Lolos spawn-state (gagal di leg berry karena timeout 1ms).
    await expect(run([known], true)).resolves.toMatchObject(
      { pass: false, reason: 'berry-unreached',
        phases: { spawn: { knownScriptError: known } } });
    await expect(run([known], false)).resolves.toMatchObject(
      { pass: false, reason: 'spawn-state' });
    await expect(run([{ ...known, message: 'lain' }], true)).resolves.toMatchObject(
      { pass: false, reason: 'spawn-state' });
    await expect(run([known, known], true)).resolves.toMatchObject(
      { pass: false, reason: 'spawn-state' });
  });

  it.each([
    ['unchanged', 'quest-progress-not-advanced'],
    ['missing', 'quest-progress-unavailable'],
    ['missing-baseline', 'quest-progress-unavailable'],
    ['fade', 'feed-not-consumed'],
    ['late', 'feed-not-consumed'],
    ['other-target', 'berry-target'],
  ] as const)('Desa quest %s gagal tertutup', async (mode, reason) => {
    const { sim, result } = playQuest(mode);
    await expect(result).resolves.toMatchObject({ pass: false, reason });
    expect(sim.held.size).toBe(0);
  });
});
