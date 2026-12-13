import { LuauState } from 'luau-web';
import type {
  ILuauEngine,
  LuauCallback,
  LuauEngineOptions,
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
    try {
      const fn = this.#state.loadstring(source, chunkName, true);
      return asTuple(await fn());
    } catch (err) {
      this.#onOutput({ level: 'error', message: errorMessage(err), chunkName });
      return [];
    }
  }

  async captureCallback(source: string, chunkName: string): Promise<LuauCallback> {
    const [callback] = await this.runChunk(source, chunkName);
    if (typeof callback !== 'function') {
      throw new TypeError(
        `chunk "${chunkName}" did not return a Luau function (got ${typeof callback})`,
      );
    }
    const fn = callback as (...args: unknown[]) => unknown;
    return async (...args: unknown[]): Promise<unknown[]> => {
      try {
        return asTuple(await fn(...args));
      } catch (err) {
        this.#onOutput({ level: 'error', message: errorMessage(err), chunkName });
        return [];
      }
    };
  }

  destroy(): void {
    this.#state.destroy();
  }
}
