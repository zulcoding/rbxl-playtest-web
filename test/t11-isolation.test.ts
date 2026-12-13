import { afterEach, describe, expect, it } from 'vitest';
import type {
  BundleInstance,
  BundleScript,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import type { OutputEntry } from '../src/luau/ILuauEngine';
import { DataModelContext, PlaytestContexts } from '../src/luau/DataModel';

/**
 * T11 gate 1 — isolasi per-script. Bundle sintetis minimal (bukan
 * bundle Desa 16MB): satu script syntax error persis pola
 * dh-awanserver (`local CENTER_X = 921.30local WRAP_X = 340.00`),
 * satu script runtime error, satu ModuleScript rusak, dan script
 * bagus di server+client. DataModel harus tetap hidup, error
 * tercatat Output + telemetry + scriptErrors(), script bagus jalan.
 */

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
      id: 'game/serverscriptservice/broken',
      className: 'Script',
      name: 'BrokenAwan',
      parentId: 'game/serverscriptservice',
    },
    {
      id: 'game/serverscriptservice/runtime',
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
      id: 'game/replicatedstorage/brokenmodule',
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
      instanceId: 'game/serverscriptservice/broken',
      runContext: 'server',
      // Pola syntax error dh-awanserver Desa gate26.
      source:
        'local CENTER_X = 921.30local WRAP_X = 340.00\nprint("tidak pernah jalan")',
    },
    {
      instanceId: 'game/serverscriptservice/runtime',
      runContext: 'server',
      source: 'error("boom runtime disengaja")',
    },
    {
      instanceId: 'game/serverscriptservice/good',
      runContext: 'server',
      source: `
        local good = require(game.ReplicatedStorage.GoodModule)
        workspace.Score.Value = good.answer
        print("GoodServer jalan")
      `,
    },
    {
      instanceId: 'game/replicatedstorage/brokenmodule',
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
  it('syntax error satu script tidak membunuh DataModel/script lain', async () => {
    const output: OutputEntry[] = [];
    const contexts = await PlaytestContexts.create(makeBundle(), {
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => contexts.destroy());

    // Error compile tercatat per konteks, bukan throw dari create().
    const serverErrors = contexts.server.scriptErrors();
    expect(serverErrors.map((e) => e.instanceId).sort()).toEqual([
      'game/replicatedstorage/brokenmodule',
      'game/serverscriptservice/broken',
    ]);
    expect(contexts.client.scriptErrors().map((e) => e.instanceId)).toEqual([
      'game/replicatedstorage/brokenmodule',
    ]);
    // Output error + telemetry ScriptCompile untuk script rusak.
    expect(
      output.some(
        (e) =>
          e.level === 'error' &&
          e.chunkName === 'game/serverscriptservice/broken',
      ),
    ).toBe(true);
    expect(
      contexts
        .telemetry()
        .some((t) => t.api === 'ScriptCompile:game/serverscriptservice/broken'),
    ).toBe(true);

    const started = await contexts.runBundleScripts();
    // Server: RuntimeBoom + GoodServer mulai (BrokenAwan dilewati).
    expect(started.server).toBe(2);
    expect(started.client).toBe(1);
    await contexts.step(1 / 60);
    await contexts.step(1 / 60);

    // Script bagus tetap jalan sampai mengubah state + require modul bagus.
    expect(
      await contexts.server.getPropertyText('game/workspace/score', 'Value'),
    ).toBe('42');
    const prints = output.filter((e) => e.level === 'print').map((e) => e.message);
    expect(prints).toContain('GoodServer jalan');
    expect(prints).toContain('GoodClient jalan');
    expect(prints).not.toContain('tidak pernah jalan');
    // Runtime error script lain masuk Output, bukan membunuh konteks.
    expect(
      output.some((e) => e.level === 'error' && e.message.includes('boom runtime')),
    ).toBe(true);
    // DataModel masih hidup sesudah semua error.
    const snapshot = await contexts.server.snapshot();
    expect(snapshot.context).toBe('server');
    expect(snapshot.liveInstances).toBeGreaterThan(0);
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
