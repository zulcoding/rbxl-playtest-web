// Di bawah budget capture MCP 120s; timeout CDP sendiri tidak membatalkan promise di tab.
export const SHOT_DEADLINE_MS = 30_000;

export interface ShotContext {
  signal: AbortSignal;
  generation: number;
  assertCurrent(): void;
}

export function serializeShots<Spec, Result>(shot: (spec: Spec, context: ShotContext) => Promise<Result>, deadlineMs = SHOT_DEADLINE_MS) {
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > 0x7fffffff) throw new RangeError('Deadline shot tidak valid');
  let tail = Promise.resolve();
  let generation = 0;
  return (spec: Spec): Promise<Result> => {
    const result = tail.then(async () => {
      const current = ++generation;
      const controller = new AbortController();
      const { signal } = controller;
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (current !== generation) throw new Error('Transaksi shot sudah diganti');
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`Timeout shot capture setelah ${deadlineMs} ms`);
          controller.abort(error);
          reject(error);
        }, deadlineMs);
      });
      try {
        return await Promise.race([deadline, shot(spec, { signal, generation: current, assertCurrent })]);
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    });
    tail = result.then(() => undefined, () => undefined);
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
