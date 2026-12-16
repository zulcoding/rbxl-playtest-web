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

// Satu jam monotonik yang sama mengukur submission, start, readiness,
// render, dan return. Timer saja tidak cukup: callback timer bisa tertunda
// di belakang continuation readiness yang resolve setelah deadline, dan
// stall sinkron (mis. render) menahan callback timer sampai blok selesai.
// Karena itu elapsed diperiksa ulang pada setiap batas transaksi, bukan
// hanya saat timer akhirnya sempat berjalan. Interupsi keras hanya
// dijanjikan selama event loop responsif: JavaScript sinkron tidak bisa
// dipreempt, tetapi pekerjaan sesudah stall tidak boleh merender (bila
// belum render) atau mengembalikan sukses/metadata setelah deadline.
export function serializeShots<Spec, Result>(
  shot: (spec: Spec, context: ShotContext) => Promise<Result>,
  deadlineMs = SHOT_DEADLINE_MS,
  absoluteDeadlineMs = SHOT_ABSOLUTE_DEADLINE_MS,
  now: () => number = () => performance.now(),
) {
  for (const value of [deadlineMs, absoluteDeadlineMs]) {
    if (!Number.isFinite(value) || value <= 0 || value > 0x7fffffff) throw new RangeError('Deadline shot tidak valid');
  }
  let tail = Promise.resolve();
  let generation = 0;
  return (spec: Spec): Promise<Result> => {
    const controller = new AbortController();
    const { signal } = controller;
    const absoluteAt = now() + absoluteDeadlineMs;
    const queueError = () => new Error(`Timeout shot capture dalam antrean setelah ${absoluteDeadlineMs} ms`);
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveResult!: (result: Result) => void;
    let rejectResult!: (error: unknown) => void;
    const result = new Promise<Result>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    const expire = (error: Error) => {
      if (expired) return;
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
      // Periksa jam juga, bukan hanya flag timer: callback timer antre
      // bisa tertunda melewati deadline absolut.
      if (expired) return;
      const startedAt = now();
      if (startedAt >= absoluteAt) { expire(queueError()); return; }
      const current = ++generation;
      const activeAt = startedAt + deadlineMs;
      const deadlineAt = Math.min(activeAt, absoluteAt);
      const timeoutError = () => absoluteAt < activeAt
        ? queueError()
        : new Error(`Timeout shot capture setelah ${deadlineMs} ms`);
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (current !== generation) throw new Error('Transaksi shot sudah diganti');
        if (now() >= deadlineAt) {
          const error = timeoutError();
          expire(error);
          throw error;
        }
      };
      timer = setTimeout(() => expire(timeoutError()), deadlineAt - startedAt);
      try {
        const value = await waitForShot(shot(spec, { signal, generation: current, assertCurrent }), signal);
        // Sukses yang baru tiba setelah deadline (timer tertunda atau
        // stall sinkron di dalam shot) bukan sukses: metadata tidak
        // dikembalikan ke caller yang budgetnya sudah habis.
        if (expired) return;
        if (now() >= deadlineAt) { expire(timeoutError()); return; }
        resolveResult(value);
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
