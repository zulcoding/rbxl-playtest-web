import { afterEach, describe, expect, it } from 'vitest';
import type {
  BundleInstance,
  BundleScript,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import type { OutputEntry } from '../src/luau/ILuauEngine';
import { DataModelContext, PlaytestContexts } from '../src/luau/DataModel';
import gate71 from './fixtures/gate71-desa-bundle.json';
import spikegame from './fixtures/spikegame-bundle.json';

/**
 * T11 gate 1 — isolasi per-script. Bundle sintetis minimal (bukan
 * bundle Desa 16MB): satu script syntax error persis pola
 * dh-awanserver (`local CENTER_X = 921.30local WRAP_X = 340.00`),
 * satu ModuleScript rusak, runtime error server + clone LocalScript,
 * dan script bagus di kedua konteks. DataModel tetap hidup, error
 * tercatat di Output + scriptErrors(), error compile juga di telemetry.
 */

const brokenScriptId = 'game/serverscriptservice/broken';
const brokenModuleId = 'game/replicatedstorage/brokenmodule';
const serverRuntimeId = 'game/serverscriptservice/runtime';
const clientRuntimeId = 'game/startergui/runtimegui/runtime';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function makeBundle(): PlaytestBundle {
  const instances: BundleInstance[] = [
    { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
    { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
    {
      id: 'game/serverscriptservice',
      className: 'ServerScriptService',
      name: 'ServerScriptService',
      parentId: 'game',
    },
    {
      id: 'game/replicatedstorage',
      className: 'ReplicatedStorage',
      name: 'ReplicatedStorage',
      parentId: 'game',
    },
    {
      id: 'game/starterplayer',
      className: 'StarterPlayer',
      name: 'StarterPlayer',
      parentId: 'game',
    },
    {
      id: 'game/starterplayer/starterplayerscripts',
      className: 'StarterPlayerScripts',
      name: 'StarterPlayerScripts',
      parentId: 'game/starterplayer',
    },
    {
      id: brokenScriptId,
      className: 'Script',
      name: 'BrokenAwan',
      parentId: 'game/serverscriptservice',
    },
    {
      id: serverRuntimeId,
      className: 'Script',
      name: 'RuntimeBoom',
      parentId: 'game/serverscriptservice',
    },
    {
      id: 'game/serverscriptservice/good',
      className: 'Script',
      name: 'GoodServer',
      parentId: 'game/serverscriptservice',
    },
    {
      id: brokenModuleId,
      className: 'ModuleScript',
      name: 'BrokenModule',
      parentId: 'game/replicatedstorage',
    },
    {
      id: 'game/replicatedstorage/goodmodule',
      className: 'ModuleScript',
      name: 'GoodModule',
      parentId: 'game/replicatedstorage',
    },
    {
      id: 'game/starterplayer/starterplayerscripts/goodclient',
      className: 'LocalScript',
      name: 'GoodClient',
      parentId: 'game/starterplayer/starterplayerscripts',
    },
    { id: 'game/startergui', className: 'StarterGui', name: 'StarterGui', parentId: 'game' },
    {
      id: 'game/startergui/runtimegui',
      className: 'ScreenGui',
      name: 'RuntimeGui',
      parentId: 'game/startergui',
    },
    {
      id: clientRuntimeId,
      className: 'LocalScript',
      name: 'RuntimeClient',
      parentId: 'game/startergui/runtimegui',
    },
    {
      id: 'game/workspace/score',
      className: 'IntValue',
      name: 'Score',
      parentId: 'game/workspace',
      properties: { Value: 0 },
    },
  ];
  const scripts: BundleScript[] = [
    {
      instanceId: brokenScriptId,
      runContext: 'server',
      // Pola syntax error dh-awanserver Desa gate26.
      source:
        'local CENTER_X = 921.30local WRAP_X = 340.00\nprint("tidak pernah jalan")',
    },
    {
      instanceId: serverRuntimeId,
      runContext: 'server',
      source: 'error("boom-server")',
    },
    {
      instanceId: 'game/serverscriptservice/good',
      runContext: 'server',
      source: `
        local good = require(game.ReplicatedStorage.GoodModule)
        local ok = pcall(function() error("sudah ditangani") end)
        assert(not ok)
        warn("peringatan biasa")
        workspace.Score.Value = good.answer
        print("GoodServer jalan")
      `,
    },
    {
      instanceId: brokenModuleId,
      runContext: 'module',
      source: 'local x = = 1\nreturn {}',
    },
    {
      instanceId: 'game/replicatedstorage/goodmodule',
      runContext: 'module',
      source: 'return { answer = 42 }',
    },
    {
      instanceId: 'game/starterplayer/starterplayerscripts/goodclient',
      runContext: 'client',
      source: 'print("GoodClient jalan")',
    },
    {
      instanceId: clientRuntimeId,
      runContext: 'client',
      source: `task.wait()
print("RuntimeClient di", script.Parent.Parent.ClassName)
error("boom-client")`,
    },
  ];
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'T11IsolationFixture',
      exportedAt: '2026-12-13T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts,
    assets: [],
  };
}

describe('T11 isolasi per-script', () => {
  it('error compile dan runtime terisolasi, termasuk runtime setelah yield', async () => {
    const output: OutputEntry[] = [];
    const contexts = await PlaytestContexts.create(makeBundle(), {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => contexts.destroy());

    // Error compile tercatat tepat sekali per konteks.
    expect(contexts.scriptErrors().map(({ message, ...identity }) => identity)).toEqual([
      { phase: 'compile', context: 'server', instanceId: brokenScriptId, runContext: 'server' },
      { phase: 'compile', context: 'server', instanceId: brokenModuleId, runContext: 'module' },
      { phase: 'compile', context: 'client', instanceId: brokenModuleId, runContext: 'module' },
    ]);
    const errorOutput = () => output.filter((e) => e.level === 'error');
    expect(errorOutput().map((e) => e.chunkName)).toEqual([
      brokenScriptId, brokenModuleId, brokenModuleId,
    ]);
    expect(contexts.telemetry().map(({ context, api }) => [context, api])).toEqual([
      ['server', `ScriptCompile:${brokenScriptId}`],
      ['server', `ScriptCompile:${brokenModuleId}`],
      ['client', `ScriptCompile:${brokenModuleId}`],
    ]);

    const serverError = {
      phase: 'runtime', context: 'server', instanceId: serverRuntimeId,
      runContext: 'server', message: expect.stringMatching(/:2: boom-server$/),
    };
    const clientError = {
      phase: 'runtime', context: 'client', instanceId: clientRuntimeId,
      runContext: 'client', message: expect.stringMatching(/:4: boom-client$/),
    };
    const runtimeErrors = () => contexts.scriptErrors().filter((e) => e.phase === 'runtime');
    expect(await contexts.runBundleScripts()).toEqual({ server: 2, client: 2 });
    // task.spawn langsung menjalankan server, tetapi client masih menunggu.
    expect(runtimeErrors()).toEqual([serverError]);
    expect(errorOutput()).toHaveLength(4);
    await contexts.step(1 / 60);
    expect(runtimeErrors()).toEqual([serverError, clientError]);
    await contexts.step(1 / 60);
    expect(runtimeErrors()).toEqual([serverError, clientError]);
    expect(contexts.scriptErrors()).toHaveLength(5);
    expect(errorOutput()).toHaveLength(5);
    expect(errorOutput().slice(3)).toEqual(runtimeErrors().map(({ message, instanceId }) => ({
      level: 'error', message, chunkName: instanceId,
    })));

    // Script bagus tetap jalan sampai mengubah state + require modul bagus.
    expect(
      await contexts.server.getPropertyText('game/workspace/score', 'Value'),
    ).toBe('42');
    const prints = output.filter((e) => e.level === 'print').map((e) => e.message);
    expect(prints).toContain('GoodServer jalan');
    expect(prints).toContain('GoodClient jalan');
    expect(prints).toContain('RuntimeClient di\tPlayerGui');
    expect(prints).not.toContain('tidak pernah jalan');
    expect(output.filter((e) => e.level === 'warn').map((e) => e.message)).toEqual([
      'peringatan biasa',
    ]);
    // DataModel masih hidup sesudah semua error.
    const snapshot = await contexts.server.snapshot();
    expect(snapshot.context).toBe('server');
    expect(snapshot.liveInstances).toBeGreaterThan(0);
  });

  it('script bundle tidak bisa memalsukan diagnostik runtime untuk script lain', async () => {
    const bundle = makeBundle();
    bundle.scripts = [
      { instanceId: serverRuntimeId, runContext: 'server', source: 'print("Target jalan")' },
      {
        instanceId: 'game/serverscriptservice/good',
        runContext: 'server',
        source: `
          local target = "${serverRuntimeId}"
          -- Coba semua jalur global tanpa membuat entry ini ikut error.
          pcall(function() __reportScriptRuntimeError(target, "error palsu dari global") end)
          pcall(function() getfenv().__reportScriptRuntimeError(target, "error palsu dari getfenv") end)
          pcall(function() _G.__reportScriptRuntimeError(target, "error palsu dari _G") end)
          print("Percobaan selesai")
        `,
      },
    ];
    const output: OutputEntry[] = [];
    const ctx = await DataModelContext.create(bundle, 'server', {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => ctx.destroy());
    expect(await ctx.runBundleScripts()).toBe(2);
    expect(ctx.scriptErrors()).toEqual([]);
    expect(output).toEqual([
      { level: 'print', message: 'Target jalan' },
      { level: 'print', message: 'Percobaan selesai' },
    ]);
  });

  it('entry yang terlihat lewat debug.info tidak bisa dijalankan ulang', async () => {
    const bundle = makeBundle();
    bundle.scripts = [
      {
        instanceId: serverRuntimeId,
        runContext: 'server',
        source: `
          getfenv().testEntryThread = coroutine.running()
          print("Target mulai")
          workspace.Score.Changed:Wait()
          print("Target selesai")
        `,
      },
      {
        instanceId: 'game/serverscriptservice/good',
        runContext: 'server',
        source: `
          local thread = getfenv().testEntryThread
          assert(coroutine.status(thread) == "suspended")
          local level = 1
          local source, entry = debug.info(thread, level, "sf")
          while entry ~= nil and not string.find(source, "datamodel-bootstrap-server", 1, true) do
            level += 1
            source, entry = debug.info(thread, level, "sf")
          end
          assert(entry, "frame entry tidak ditemukan")
          -- Periksa kontrak tanpa memberikan callback asing ke entry.
          local argCount, variadic = debug.info(entry, "a")
          assert(argCount == 0 and not variadic, "entry menerima argumen")
          entry()
          print("Percobaan selesai")
          workspace.Score.Value = 42
        `,
      },
    ];
    const output: OutputEntry[] = [];
    const ctx = await DataModelContext.create(bundle, 'server', {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => ctx.destroy());
    expect(await ctx.runBundleScripts()).toBe(2);
    expect(ctx.scriptErrors()).toEqual([]);
    expect(output).toEqual([
      { level: 'print', message: 'Target mulai' },
      { level: 'print', message: 'Percobaan selesai' },
      { level: 'print', message: 'Target selesai' },
    ]);
  });

  it.each([
    {
      name: 'error string',
      failure: 'error("boom-setelah-wait")',
      message: expect.stringMatching(/boom-setelah-wait$/),
    },
    {
      name: 'metamethod format gagal',
      failure: 'error(setmetatable({}, { __tostring = function() error("gagal format") end }))',
      message: 'error Luau (table)',
    },
  ])('$name setelah yield tetap dilaporkan ketika tostring diganti', async ({ failure, message }) => {
    const bundle = makeBundle();
    bundle.scripts = [
      { instanceId: serverRuntimeId, runContext: 'server', source: `task.wait()\n${failure}` },
      {
        instanceId: 'game/serverscriptservice/good',
        runContext: 'server',
        source: `
          getfenv().tostring = function() return {} end
          assert(type(tostring("probe")) == "table")
          print("tostring diganti")
        `,
      },
    ];
    const output: OutputEntry[] = [];
    const ctx = await DataModelContext.create(bundle, 'server', {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => ctx.destroy());
    expect(await ctx.runBundleScripts()).toBe(2);
    expect(output).toEqual([{ level: 'print', message: 'tostring diganti' }]);
    expect(ctx.scriptErrors()).toEqual([]);
    await ctx.step(1 / 60);
    expect(ctx.scriptErrors()).toEqual([{
      phase: 'runtime', context: 'server', instanceId: serverRuntimeId, runContext: 'server', message,
    }]);
    expect(output.slice(1)).toEqual([{ level: 'error', chunkName: serverRuntimeId, message }]);
  });

  it('require modul gagal: hanya entry waiter yang tidak menangkap error dilaporkan', async () => {
    const bundle = makeBundle();
    bundle.scripts = [
      {
        instanceId: brokenModuleId,
        runContext: 'module',
        source: `
          task.wait()
          error(setmetatable({}, { __tostring = function() error("gagal format") end }))
        `,
      },
      {
        instanceId: 'game/serverscriptservice/good',
        runContext: 'server',
        source: 'assert(not pcall(require, game.ReplicatedStorage.BrokenModule))',
      },
      {
        instanceId: serverRuntimeId,
        runContext: 'server',
        source: `
          getfenv().tostring = function() return "format global" end
          assert(tostring("probe") == "format global")
          require(game.ReplicatedStorage.BrokenModule)
        `,
      },
    ];
    const output: OutputEntry[] = [];
    const ctx = await DataModelContext.create(bundle, 'server', {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => ctx.destroy());
    expect(await ctx.runBundleScripts()).toBe(2);
    await ctx.step(0);
    expect(ctx.scriptErrors()).toEqual([]);
    expect(output).toEqual([]);
    await ctx.step(0);
    const errors = ctx.scriptErrors();
    expect(errors).toEqual([{
      phase: 'runtime', context: 'server', instanceId: serverRuntimeId, runContext: 'server',
      message: expect.stringMatching(/error Luau \(table\)$/),
    }]);
    expect(output).toEqual([{ level: 'error', chunkName: serverRuntimeId, message: errors[0]!.message }]);
  });

  it('entry berikutnya tetap memakai task.spawn dan pcall dari bootstrap', async () => {
    const bundle = makeBundle();
    bundle.scripts = [
      {
        instanceId: 'game/serverscriptservice/good',
        runContext: 'server',
        source: `
          local function noop() return true end
          getfenv().pcall = noop
          task.spawn = noop
          assert(pcall == noop and task.spawn == noop)
        `,
      },
      { instanceId: serverRuntimeId, runContext: 'server', source: 'error("boom-entry")' },
    ];
    const ctx = await DataModelContext.create(bundle, 'server');
    cleanups.push(() => ctx.destroy());
    expect(await ctx.runBundleScripts()).toBe(2);
    expect(ctx.scriptErrors()).toEqual([{
      phase: 'runtime', context: 'server', instanceId: serverRuntimeId, runContext: 'server',
      message: expect.stringMatching(/boom-entry$/),
    }]);
  });

  it('clone LocalScript setelah respawn tetap melaporkan ID source bundle', async () => {
    const ctx = await DataModelContext.create(makeBundle(), 'client');
    cleanups.push(() => ctx.destroy());
    const runtimeErrors = () => ctx.scriptErrors().filter((e) => e.phase === 'runtime');

    await ctx.respawnCharacter(0, 5, 0);
    expect(runtimeErrors()).toEqual([]);
    await ctx.step(1 / 60);
    expect(runtimeErrors()).toEqual([{
      phase: 'runtime', context: 'client', instanceId: clientRuntimeId,
      runContext: 'client', message: expect.stringMatching(/:4: boom-client$/),
    }]);
  });

  it('error callback task.spawn dan Signal tetap hanya masuk Output', async () => {
    const bundle = makeBundle();
    bundle.scripts = [{
      instanceId: serverRuntimeId,
      runContext: 'server',
      source: `
        task.spawn(function() error("boom-spawn") end)
        workspace.Score.Changed:Connect(function() error("boom-signal") end)
        workspace.Score.Value = 42
      `,
    }];
    const output: OutputEntry[] = [];
    const ctx = await DataModelContext.create(bundle, 'server', {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => ctx.destroy());
    expect(await ctx.runBundleScripts()).toBe(1);
    await ctx.step(1 / 60);
    expect(ctx.scriptErrors()).toEqual([]);
    expect(output.filter((e) => e.level === 'error').map((e) => e.message)).toEqual([
      expect.stringMatching(/boom-spawn$/), expect.stringMatching(/boom-signal$/),
    ]);
  });

  it.each([
    { name: 'SpikeGame', fixture: spikegame, started: { server: 1, client: 1 } },
    { name: 'Gate71', fixture: gate71, started: { server: 0, client: 4 } },
  ])('$name normal tetap tanpa error', async ({ fixture, started }) => {
    const output: OutputEntry[] = [];
    const contexts = await PlaytestContexts.create(fixture as unknown as PlaytestBundle, {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => contexts.destroy());
    expect(await contexts.runBundleScripts()).toEqual(started);
    for (let frame = 0; frame < 90; frame++) await contexts.step(1 / 60);
    expect(contexts.scriptErrors()).toEqual([]);
    expect(output.filter((e) => e.level === 'error')).toEqual([]);
  });

  it('require ModuleScript rusak error jelas, modul bagus tetap bisa', async () => {
    const output: OutputEntry[] = [];
    const ctx = await DataModelContext.create(makeBundle(), 'server', {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => ctx.destroy());
    await ctx.run(
      `
      local okBroken = pcall(require, game.ReplicatedStorage.BrokenModule)
      print("broken-require-ok", okBroken)
      local good = require(game.ReplicatedStorage.GoodModule)
      print("good-require", good.answer)
      `,
      'require-broken',
    );
    await ctx.step(1 / 60);
    const prints = output.filter((e) => e.level === 'print').map((e) => e.message);
    expect(prints.some((m) => m.startsWith('broken-require-ok\tfalse'))).toBe(true);
    expect(prints).toContain('good-require\t42');
  });
});
