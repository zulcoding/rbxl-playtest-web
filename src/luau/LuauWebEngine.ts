import { LuauState } from 'luau-web';
import type {
  ILuauEngine,
  LuauCallback,
  LuauEngineOptions,
  LuauFunction,
  OutputSink,
} from './ILuauEngine';

function formatArgs(args: unknown[]): string {
  return args.map((a) => String(a)).join('\t');
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** luau-web mengembalikan tuple sebagai array; normalisasi defensif. */
function asTuple(result: unknown): unknown[] {
  if (result === undefined) return [];
  return Array.isArray(result) ? result : [result];
}

export class LuauWebEngine implements ILuauEngine {
  readonly #state: LuauState;
  readonly #onOutput: OutputSink;
  // Satu VM Luau tidak dimasuki bersamaan dari host: frame
  // bridge (step+drainDirty), refresh HUD/prompt, dan input
  // dispatch berjalan sebagai task async terpisah di main.ts.
  // Semua entry host ke VM ini antre satu-satu; urutan
  // panggilan yang sudah ter-await pemanggil tidak berubah.
  #queue: Promise<void> = Promise.resolve();

  #enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(run, run);
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private constructor(state: LuauState, onOutput: OutputSink) {
    this.#state = state;
    this.#onOutput = onOutput;
  }

  static async create(options: LuauEngineOptions = {}): Promise<LuauWebEngine> {
    const onOutput: OutputSink = options.onOutput ?? (() => {});
    const env: Record<string, unknown> = {
      print: (...args: unknown[]) =>
        onOutput({ level: 'print', message: formatArgs(args) }),
      warn: (...args: unknown[]) =>
        onOutput({ level: 'warn', message: formatArgs(args) }),
      ...options.hostFunctions,
    };
    const state = await LuauState.createAsync(env);
    return new LuauWebEngine(state, onOutput);
  }

  get destroyed(): boolean {
    return this.#state.destroyed;
  }

  async runChunk(source: string, chunkName: string): Promise<unknown[]> {
    return this.#enqueue(() => this.#runChunk(source, chunkName));
  }

  async #runChunk(source: string, chunkName: string): Promise<unknown[]> {
    try {
      const fn = this.#state.loadstring(source, chunkName, true);
      return asTuple(await fn());
    } catch (err) {
      this.#onOutput({ level: 'error', message: errorMessage(err), chunkName });
      return [];
    }
  }

  async captureCallback(source: string, chunkName: string): Promise<LuauCallback> {
    return this.#enqueue(() => this.#captureCallback(source, chunkName));
  }

  async #captureCallback(source: string, chunkName: string): Promise<LuauCallback> {
    let result: unknown[];
    try {
      const fn = this.#state.loadstring(source, chunkName, true);
      result = asTuple(await fn());
    } catch (err) {
      const message = errorMessage(err);
      this.#onOutput({ level: 'error', message, chunkName });
      throw new TypeError(`chunk "${chunkName}" failed: ${message}`);
    }
    const [callback] = result;
    if (typeof callback !== 'function') {
      // Kontrak captureCallback: chunk wajib mengembalikan function.
      // Pelanggaran dicatat ke Output sekali, lalu TypeError jelas
      // (Dot P2 PR #2: sebelumnya TypeError tanpa entri Output).
      const message =
        `captureCallback contract violated: chunk "${chunkName}" ` +
        `must return a Luau function, got ${typeof callback}` +
        (callback !== undefined ? ` (${String(callback)})` : '');
      this.#onOutput({ level: 'error', message, chunkName });
      throw new TypeError(message);
    }
    const fn = callback as (...args: unknown[]) => unknown;
    return (...args: unknown[]): Promise<unknown[]> =>
      this.#enqueue(async () => {
        try {
          return asTuple(await fn(...args));
        } catch (err) {
          this.#onOutput({ level: 'error', message: errorMessage(err), chunkName });
          return [];
        }
      });
  }

  async compileFunction(
    source: string,
    chunkName: string,
  ): Promise<LuauFunction> {
    return this.#enqueue(() => this.#compileFunction(source, chunkName));
  }

  async #compileFunction(
    source: string,
    chunkName: string,
  ): Promise<LuauFunction> {
    let result: unknown[];
    try {
      const fn = this.#state.loadstring(source, chunkName, true);
      result = asTuple(await fn());
    } catch (err) {
      const message = errorMessage(err);
      this.#onOutput({ level: 'error', message, chunkName });
      throw new TypeError(`chunk "${chunkName}" failed: ${message}`);
    }
    const [callback] = result;
    if (typeof callback !== 'function') {
      const message =
        `compileFunction contract violated: chunk "${chunkName}" ` +
        `must return a Luau function, got ${typeof callback}`;
      this.#onOutput({ level: 'error', message, chunkName });
      throw new TypeError(message);
    }
    return callback as LuauFunction;
  }

  destroy(): void {
    if (!this.#state.destroyed) {
      this.#state.destroy();
    }
  }
}
