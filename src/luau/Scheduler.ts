import schedulerSource from './bootstrap/scheduler.luau?raw';
import type {
  HostFunction,
  LuauCallback,
  OutputSink,
} from './ILuauEngine';
import { LuauWebEngine } from './LuauWebEngine';

/**
 * Scheduler — jembatan JS minimum ke scheduler murni Luau (T02,
 * ADR-0003). Seluruh logika antrean/resume ada di
 * bootstrap/scheduler.luau; JS hanya:
 * - step(dt) tiap frame (jam virtual maju dt detik),
 * - fireRaw(nama, ...args) mengantre event mentah, dikirim ke
 *   handler Luau (Scheduler.onRaw) di awal step berikutnya,
 * - run(source, chunkName) menjalankan script sebagai thread
 *   task.spawn supaya task.wait/Signal:Wait bisa yield.
 *
 * Host function didaftarkan saat create (env luau-web readonly
 * sesudahnya); __outputError internal tidak bisa ditimpa pemanggil.
 */
export interface SchedulerOptions {
  hostFunctions?: Record<string, HostFunction>;
  onOutput?: OutputSink;
}

export interface SchedulerStats {
  now: number;
  timers: number;
  deferred: number;
  rawQueue: number;
  childWaiters: number;
}

export class Scheduler {
  readonly engine: LuauWebEngine;
  readonly #dispatch: LuauCallback;

  private constructor(engine: LuauWebEngine, dispatch: LuauCallback) {
    this.engine = engine;
    this.#dispatch = dispatch;
  }

  static async create(options: SchedulerOptions = {}): Promise<Scheduler> {
    const onOutput: OutputSink = options.onOutput ?? (() => {});
    const engine = await LuauWebEngine.create({
      hostFunctions: {
        ...options.hostFunctions,
        __outputError: (message: string) =>
          onOutput({ level: 'error', message }),
      },
      onOutput,
    });
    const dispatch = await engine.captureCallback(
      schedulerSource,
      'scheduler-bootstrap',
    );
    return new Scheduler(engine, dispatch);
  }

  /** Maju jam virtual dt detik; resume yang jatuh tempo. */
  async step(dt: number): Promise<number> {
    if (!Number.isFinite(dt) || dt < 0) {
      throw new RangeError(`step(dt): dt must be finite and >= 0, got ${dt}`);
    }
    const [now] = await this.#dispatch('step', dt);
    return now as number;
  }

  /** Antre event mentah; handler Luau jalan di awal step berikut. */
  async fireRaw(name: string, ...args: unknown[]): Promise<void> {
    await this.#dispatch('fireRaw', name, ...args);
  }

  async now(): Promise<number> {
    const [now] = await this.#dispatch('now');
    return now as number;
  }

  async stats(): Promise<SchedulerStats> {
    const [now, timers, deferred, rawQueue, childWaiters] =
      await this.#dispatch('stats');
    return {
      now: now as number,
      timers: timers as number,
      deferred: deferred as number,
      rawQueue: rawQueue as number,
      childWaiters: childWaiters as number,
    };
  }

  /**
   * Jalankan script sebagai thread task.spawn (bisa task.wait /
   * Signal:Wait / WaitForChild). Error compile/runtime masuk Output.
   * Catatan: source dibungkus satu baris task.spawn(function() ...),
   * jadi header --!strict tidak didukung di jalur ini (runner script
   * penuh = T07).
   */
  async run(source: string, chunkName: string): Promise<void> {
    await this.engine.runChunk(
      `task.spawn(function() ${source}\nend)`,
      chunkName,
    );
  }

  destroy(): void {
    this.engine.destroy();
  }
}
