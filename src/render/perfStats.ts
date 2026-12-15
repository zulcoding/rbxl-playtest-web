export class PerfStats {
  private readonly values: Float64Array;
  private next = 0;
  private count = 0;
  private cached: ReturnType<PerfStats['snapshot']> | null = null;
  private cachedAt = -Infinity;

  constructor(capacity = 240) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Kapasitas perf harus integer positif');
    this.values = new Float64Array(capacity);
  }

  push(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.values[this.next] = ms;
    this.next = (this.next + 1) % this.values.length;
    this.count = Math.min(this.count + 1, this.values.length);
  }

  snapshot() {
    const samples = this.count;
    const sorted = this.values.slice(0, samples).sort();
    // Persentil dengan interpolasi linear pada indeks (n - 1) * p.
    const percentile = (p: number): number | null => {
      if (!samples) return null;
      const i = (samples - 1) * p;
      const low = sorted[Math.floor(i)]!;
      return low + (sorted[Math.ceil(i)]! - low) * (i % 1);
    };
    const p50Ms = percentile(0.5);
    return {
      samples,
      meanMs: samples ? sorted.reduce((sum, ms) => sum + ms / samples, 0) : null,
      p50Ms, p95Ms: percentile(0.95), p99Ms: percentile(0.99),
      minMs: sorted[0] ?? null, maxMs: sorted[samples - 1] ?? null,
      fpsMedian: p50Ms === null ? null : 1000 / p50Ms,
    };
  }

  /**
   * Snapshot ter-cache untuk jalur per-frame (callback gameplay):
   * persentil dihitung ulang paling sering tiap 250ms, bukan tiap
   * frame. snapshot() tetap selalu segar untuk pemanggil on-demand.
   */
  cachedSnapshot(nowMs = performance.now()) {
    if (!this.cached || nowMs - this.cachedAt >= 250) {
      this.cached = this.snapshot();
      this.cachedAt = nowMs;
    }
    return this.cached;
  }
}

export type PerfSnapshot = ReturnType<PerfStats['snapshot']>;
export interface MeasureFpsOptions { warmupFrames?: number; sampleFrames?: number }

export function validateMeasureFpsOptions(options: MeasureFpsOptions = {}) {
  const warmupFrames = options.warmupFrames === undefined ? 10 : options.warmupFrames;
  const sampleFrames = options.sampleFrames === undefined ? 60 : options.sampleFrames;
  if (!Number.isInteger(warmupFrames) || warmupFrames < 0 || warmupFrames > 300) {
    throw new Error('warmupFrames harus integer 0..300');
  }
  if (!Number.isInteger(sampleFrames) || sampleFrames < 1 || sampleFrames > 600) {
    throw new Error('sampleFrames harus integer 1..600');
  }
  return { warmupFrames, sampleFrames };
}
