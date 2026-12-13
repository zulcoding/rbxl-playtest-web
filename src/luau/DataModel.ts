import datamodelTemplate from './bootstrap/datamodel.luau?raw';
import {
  validateBundleSemantics,
  type PlaytestBundle,
} from '../bundle/validateBundle';
import type {
  HostFunction,
  LuauCallback,
  OutputSink,
} from './ILuauEngine';
import { Scheduler, type SchedulerStats } from './Scheduler';

/**
 * DataModel — konteks Luau hidup (T07, ADR-0007).
 *
 * Satu DataModelContext = satu Scheduler/LuauState + satu chunk
 * bootstrap DataModel murni Luau (bootstrap/datamodel.luau) yang
 * menghidrasi bundle jadi Instance tree hidup. Server dan client
 * adalah dua konteks terpisah dalam satu proses JS: tree, cache
 * require, dan state script tidak berbagi apa pun; jalur antar
 * konteks satu-satunya nanti RemoteEvent loopback (T08).
 *
 * Kenapa chunk di-generate TS: luau-web tidak menyediakan
 * loadstring di dalam Luau, dan tabel JS yang dilewatkan ke Luau
 * mengindeks array dari 0. Jadi TS menyematkan literal bundle +
 * source ModuleScript/Script sebagai fungsi literal ke template
 * bootstrap. Tiap invokasi script/modul menerima local
 * script/game/workspace/require/Instance/Enum sendiri.
 *
 * Host function __telemetry didaftarkan sekali saat engine dibuat
 * (env luau-web readonly sesudah create, ADR-0002) dan tidak bisa
 * ditimpa pemanggil. Akses API di luar kontrak tercatat di
 * telemetry() dan error jelas di Luau — tidak pernah diam.
 */

export type ContextName = 'server' | 'client';

export interface TelemetryEntry {
  context: ContextName;
  tier: 2 | 3;
  api: string;
  detail: string;
}

export interface DataModelOptions {
  hostFunctions?: Record<string, HostFunction>;
  onOutput?: OutputSink;
  onTelemetry?: (entry: TelemetryEntry) => void;
}

export interface DataModelSnapshot {
  context: ContextName;
  liveInstances: number;
  workspaceChildren: number;
  taggedInstances: number;
  services: string[];
}

/** Escape string jadi literal Luau (UTF-8 dipertahankan). */
function luauString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) {
      out += `\\${String(code).padStart(3, '0')}`;
    } else out += ch;
  }
  return `${out}"`;
}

function luauNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`bundle number must be finite, got ${value}`);
  }
  return String(value).replace('e+', 'e');
}

/** Serialisasi JSON bundle jadi literal tabel Luau. null -> nil. */
export function luauLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'nil';
  if (typeof value === 'string') return luauString(value);
  if (typeof value === 'number') return luauNumber(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return `{${value.map((item) => luauLiteral(item)).join(',')}}`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `[${luauString(k)}]=${luauLiteral(v)}`);
    return `{${entries.join(',')}}`;
  }
  throw new Error(`cannot serialize bundle value of type ${typeof value}`);
}

/**
 * Bungkus source script/modul jadi fungsi literal. Header mode
 * --!strict/--!nonstrict/--!nocheck hanya sah di baris pertama
 * chunk; di dalam fungsi harus dibuang (mode chunk bootstrap yang
 * berlaku). Urutan argumen harus sama dengan pemanggilan di
 * datamodel.luau (runScriptRecord/requireModule).
 */
function scriptFunction(source: string): string {
  const body = source.replace(
    /^--!(?:strict|nonstrict|nocheck)[^\n]*\n?/,
    '',
  );
  return (
    'function(script, game, workspace, require, Instance, Enum, ' +
    `Vector3, CFrame, Color3, UDim, UDim2, BrickColor)\n${body}\nend`
  );
}

function functionsTable(
  bundle: PlaytestBundle,
  runContext: 'module' | 'server' | 'client',
): string {
  const entries = bundle.scripts
    .filter((script) =>
      runContext === 'module'
        ? script.runContext === 'module'
        : script.runContext !== 'module',
    )
    .map(
      (script) =>
        `[${luauString(script.instanceId)}]=${scriptFunction(script.source)}`,
    );
  return `{${entries.join(',\n')}}`;
}

/** Generate chunk bootstrap DataModel untuk satu konteks. */
export function buildDataModelBootstrap(
  bundle: PlaytestBundle,
  context: ContextName,
): string {
  const bundleLiteral = luauLiteral({
    instances: bundle.instances,
    scripts: bundle.scripts.map(({ instanceId, runContext }) => ({
      instanceId,
      runContext,
    })),
  });
  // Token diganti berurutan; source script disisipkan paling akhir
  // supaya isi script tidak pernah ikut ter-scan penggantian token.
  return datamodelTemplate
    .replace('__RBXL_CONTEXT_NAME__', context)
    .replace('__RBXL_BUNDLE_LITERAL__', bundleLiteral)
    .replace(
      '__RBXL_MODULE_FUNCTIONS__',
      functionsTable(bundle, 'module'),
    )
    .replace(
      '__RBXL_SCRIPT_FUNCTIONS__',
      functionsTable(bundle, context),
    );
}

export class DataModelContext {
  readonly context: ContextName;
  readonly scheduler: Scheduler;
  readonly #dispatch: LuauCallback;
  readonly #telemetry: TelemetryEntry[] = [];

  private constructor(
    context: ContextName,
    scheduler: Scheduler,
    dispatch: LuauCallback,
    telemetry: TelemetryEntry[],
  ) {
    this.context = context;
    this.scheduler = scheduler;
    this.#dispatch = dispatch;
    this.#telemetry = telemetry;
  }

  static async create(
    bundle: PlaytestBundle,
    context: ContextName,
    options: DataModelOptions = {},
  ): Promise<DataModelContext> {
    const errors = validateBundleSemantics(bundle);
    if (errors.length > 0) {
      throw new Error(
        `invalid bundle for DataModel (${context}): ${errors.join('; ')}`,
      );
    }
    const telemetry: TelemetryEntry[] = [];
    const scheduler = await Scheduler.create({
      hostFunctions: {
        ...options.hostFunctions,
        __telemetry: (tier: number, api: string, detail: string) => {
          const entry: TelemetryEntry = {
            context,
            tier: tier === 2 ? 2 : 3,
            api: String(api),
            detail: String(detail),
          };
          telemetry.push(entry);
          options.onTelemetry?.(entry);
        },
      },
      ...(options.onOutput ? { onOutput: options.onOutput } : {}),
    });
    try {
      const dispatch = await scheduler.engine.captureCallback(
        buildDataModelBootstrap(bundle, context),
        `datamodel-bootstrap-${context}`,
      );
      return new DataModelContext(context, scheduler, dispatch, telemetry);
    } catch (err) {
      scheduler.destroy();
      throw err;
    }
  }

  /** Jalankan script bundle yang runContext-nya cocok konteks ini. */
  async runBundleScripts(): Promise<number> {
    const [started] = await this.#dispatch('runBundleScripts');
    return started as number;
  }

  /** Jalankan satu Script/LocalScript bundle berdasarkan id. */
  async runScript(instanceId: string): Promise<boolean> {
    const [started] = await this.#dispatch('runScript', instanceId);
    return started as boolean;
  }

  async snapshot(): Promise<DataModelSnapshot> {
    const [context, live, workspaceChildren, tagged, services] =
      await this.#dispatch('snapshot');
    return {
      context: context as ContextName,
      liveInstances: live as number,
      workspaceChildren: workspaceChildren as number,
      taggedInstances: tagged as number,
      services: String(services).split(','),
    };
  }

  /** Maju jam virtual konteks ini (scheduler T02). */
  step(dt: number): Promise<number> {
    return this.scheduler.step(dt);
  }

  stats(): Promise<SchedulerStats> {
    return this.scheduler.stats();
  }

  /**
   * Jalankan source Luau sebagai thread task.spawn di konteks ini
   * (global game/workspace/Instance/require/Enum tersedia; local
   * `script` hanya ada di script bundle). Untuk tes/demo host.
   */
  run(source: string, chunkName: string): Promise<void> {
    return this.scheduler.run(source, chunkName);
  }

  /** Salinan daftar Missing API Telemetry konteks ini. */
  telemetry(): TelemetryEntry[] {
    return [...this.#telemetry];
  }

  destroy(): void {
    this.scheduler.destroy();
  }
}

/**
 * Pasangan konteks server+client satu proses. step() memajukan
 * server dulu lalu client (urutan deterministik, dicatat ADR-0007).
 */
export class PlaytestContexts {
  readonly server: DataModelContext;
  readonly client: DataModelContext;

  private constructor(server: DataModelContext, client: DataModelContext) {
    this.server = server;
    this.client = client;
  }

  static async create(
    bundle: PlaytestBundle,
    options: DataModelOptions = {},
  ): Promise<PlaytestContexts> {
    const server = await DataModelContext.create(bundle, 'server', options);
    try {
      const client = await DataModelContext.create(bundle, 'client', options);
      return new PlaytestContexts(server, client);
    } catch (err) {
      server.destroy();
      throw err;
    }
  }

  async runBundleScripts(): Promise<{ server: number; client: number }> {
    const server = await this.server.runBundleScripts();
    const client = await this.client.runBundleScripts();
    return { server, client };
  }

  async step(dt: number): Promise<void> {
    await this.server.step(dt);
    await this.client.step(dt);
  }

  telemetry(): TelemetryEntry[] {
    return [...this.server.telemetry(), ...this.client.telemetry()];
  }

  destroy(): void {
    this.server.destroy();
    this.client.destroy();
  }
}
