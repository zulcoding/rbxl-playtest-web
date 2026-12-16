// Deadline eksekusi per shot aktif. Di bawah budget capture MCP 120s;
// timeout CDP sendiri tidak membatalkan promise di tab.
export const SHOT_DEADLINE_MS = 30_000;
// Deadline absolut sejak submission (waktu antre + eksekusi). Empat shot
// stalled berurutan tidak boleh membuat shot kelima baru mulai setelah
// caller MCP menyerah di 120s lalu tetap mengubah kamera/layer/render:
// job yang kedaluwarsa dalam antrean ditolak sebelum shot-nya dijalankan,
// dan eksekusi yang mulai dekat batas dipotong sisa waktunya. 90s memberi
// margin 30s untuk transport/CDP di dalam budget MCP 120s.
export const SHOT_ABSOLUTE_DEADLINE_MS = 90_000;

export interface ShotContext {
  signal: AbortSignal;
  generation: number;
  assertCurrent(): void;
}

export function serializeShots<Spec, Result>(
  shot: (spec: Spec, context: ShotContext) => Promise<Result>,
  deadlineMs = SHOT_DEADLINE_MS,
  absoluteDeadlineMs = SHOT_ABSOLUTE_DEADLINE_MS,
) {
  for (const value of [deadlineMs, absoluteDeadlineMs]) {
    if (!Number.isFinite(value) || value <= 0 || value > 0x7fffffff) throw new RangeError('Deadline shot tidak valid');
  }
  let tail = Promise.resolve();
  let generation = 0;
  return (spec: Spec): Promise<Result> => {
    const controller = new AbortController();
    const { signal } = controller;
    const absoluteAt = Date.now() + absoluteDeadlineMs;
    const queueError = () => new Error(`Timeout shot capture dalam antrean setelah ${absoluteDeadlineMs} ms`);
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveResult!: (result: Result) => void;
    let rejectResult!: (error: unknown) => void;
    const result = new Promise<Result>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    const expire = (error: Error) => {
      expired = true;
      controller.abort(error);
      rejectResult(error);
    };
    // Timer absolut berjalan sejak submission, termasuk selama antre.
    timer = setTimeout(() => expire(queueError()), absoluteDeadlineMs);
    const run = async (): Promise<void> => {
      clearTimeout(timer);
      // Kedaluwarsa saat antre: tolak tanpa menjalankan shot, jadi
      // applySpec/kamera/layer/render tidak pernah disentuh job ini.
      if (expired) return;
      const remaining = absoluteAt - Date.now();
      if (remaining <= 0) { expire(queueError()); return; }
      const current = ++generation;
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (current !== generation) throw new Error('Transaksi shot sudah diganti');
      };
      const budget = Math.min(deadlineMs, remaining);
      timer = setTimeout(
        () => expire(budget < deadlineMs ? queueError() : new Error(`Timeout shot capture setelah ${deadlineMs} ms`)),
        budget,
      );
      try {
        resolveResult(await waitForShot(shot(spec, { signal, generation: current, assertCurrent }), signal));
      } catch (error) {
        rejectResult(error);
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    };
    const chained = tail.then(run);
    tail = chained.then(() => undefined, () => undefined);
    return result;
  };
}

// Lepas listener baik saat pekerjaan selesai maupun saat transaksi dibatalkan.
export async function waitForShot<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try { return await Promise.race([work, aborted]); }
  finally { signal.removeEventListener('abort', onAbort); }
}
