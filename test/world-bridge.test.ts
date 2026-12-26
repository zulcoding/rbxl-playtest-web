import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type {
  BundleInstance,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import { CharacterController, IDLE_INPUT } from '../src/character/controller';
import {
  DataModelContext,
  PlaytestContexts,
  type ContextName,
} from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import { applyDirtyToScene, buildScene } from '../src/render/scene';
import type { OutputEntry } from '../src/luau/ILuauEngine';
import spikegame from './fixtures/spikegame-bundle.json';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function bundle(instances: BundleInstance[]): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'T08Fixture',
      exportedAt: '2026-12-13T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts: [],
    assets: [],
  };
}

const typed = (type: string, value: unknown) => ({ $type: type, value });

const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  {
    id: 'game/replicatedstorage', className: 'ReplicatedStorage',
    name: 'ReplicatedStorage', parentId: 'game',
  },
  {
    id: 'game/replicatedstorage/scorechanged', className: 'RemoteEvent',
    name: 'ScoreChanged', parentId: 'game/replicatedstorage',
  },
  {
    id: 'game/replicatedstorage/getscore', className: 'RemoteFunction',
    name: 'GetScore', parentId: 'game/replicatedstorage',
  },
  {
    id: 'game/workspace/floor', className: 'Part', name: 'Floor',
    parentId: 'game/workspace',
    properties: {
      Size: typed('Vector3', [40, 1, 40]),
      CFrame: typed('CFrame', {
        position: [0, -0.5, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      }),
      Anchored: true,
    },
  },
  {
    id: 'game/workspace/pad', className: 'Part', name: 'CoinPad',
    parentId: 'game/workspace',
    properties: {
      Size: typed('Vector3', [4, 0.5, 4]),
      CFrame: typed('CFrame', {
        position: [0, 0.25, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      }),
      Color: typed('Color3', [1, 0.8, 0]),
      Anchored: true, CanCollide: false,
    },
    attributes: { ScoreValue: 10 },
  },
  {
    id: 'game/workspace/pad/prompt', className: 'ProximityPrompt',
    name: 'CollectPrompt', parentId: 'game/workspace/pad',
  },
  {
    id: 'game/workspace/spawn', className: 'SpawnLocation', name: 'Spawn',
    parentId: 'game/workspace',
    properties: {
      Size: typed('Vector3', [6, 1, 6]),
      CFrame: typed('CFrame', {
        position: [8, 0.5, 8], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      }),
      Neutral: true, Enabled: true, Anchored: true,
    },
  },
];

async function makeContexts(b: PlaytestBundle = bundle(root)) {
  const output: OutputEntry[] = [];
  const records: unknown[][] = [];
  const contexts = await PlaytestContexts.create(b, {
    hostFunctions: {
      record: (...args: unknown[]) => records.push(args),
    },
    onOutput: (entry) => output.push(entry),
  });
  cleanups.push(() => contexts.destroy());
  return { contexts, output, records };
}

async function makeContext(context: ContextName = 'server') {
  const output: OutputEntry[] = [];
  const records: unknown[][] = [];
  const ctx = await DataModelContext.create(bundle(root), context, {
    hostFunctions: {
      record: (...args: unknown[]) => records.push(args),
    },
    onOutput: (entry) => output.push(entry),
  });
  cleanups.push(() => ctx.destroy());
  return { ctx, output, records };
}

describe('T08 datatype', () => {
  it('Vector3/CFrame/Color3/UDim2/Enum operasi + equality', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local a = Vector3.new(1, 2, 3)
      local b = Vector3.new(4, -1, 0.5)
      record("arith", (a + b).X, (a - b).Y, (a * 2).Z, (b / 2).X, (-a).Y)
      record("mag", math.abs(Vector3.new(3, 4, 0).Magnitude - 5) < 1e-9,
        Vector3.new(3, 4, 0).Unit.X, a:Dot(b), a:Cross(Vector3.yAxis).Z)
      record("eq", a == Vector3.new(1, 2, 3), a ~= b, Vector3.zero == Vector3.new())
      local cf = CFrame.new(1, 2, 3) * CFrame.Angles(0, math.pi / 2, 0)
      local p = cf * Vector3.new(0, 0, -2)
      record("cf-point", math.abs(p.X - -1) < 1e-9, p.Y, math.abs(p.Z - 3) < 1e-9)
      record("cf-look", math.abs(cf.LookVector.X - -1) < 1e-9,
        math.abs(cf.LookVector.Z) < 1e-9, cf.Position.Y)
      local inv = cf:Inverse() * cf
      record("cf-inverse", math.abs(inv.X) < 1e-9, math.abs(inv.LookVector.Z - -1) < 1e-9)
      record("cf-components", select("#", cf:GetComponents()))
      local c = Color3.fromRGB(255, 128, 0)
      record("color", c.R, math.abs(c.G - 128 / 255) < 1e-9,
        c:Lerp(Color3.new(0, 0, 1), 0.5).B)
      local u = UDim2.new(0.5, 10, 0, 20) + UDim2.fromOffset(5, -20)
      record("udim2", u.X.Scale, u.X.Offset, u.Y.Offset, u.Width.Offset)
      record("udim", (UDim.new(0.5, 4) - UDim.new(0.5, 1)).Offset)
      record("enum", Enum.Material.Neon.Value, Enum.Material.Neon.Name,
        tostring(Enum.Material.Neon.EnumType),
        Enum.EasingStyle.Quad == Enum.EasingStyle.Quad)
      record("enum-tier3", (pcall(function() return Enum.NoSuchEnum.X end)),
        (pcall(function() return Enum.Material.NoSuchItem end)))
      record("member-tier3", (pcall(function() return a.NoSuchMember end)))
      `,
      'datatype',
    );
    expect(records).toContainEqual(['arith', 5, 3, 6, 2, -2]);
    expect(records).toContainEqual(['mag', true, 0.6, 3.5, 1]);
    expect(records).toContainEqual(['eq', true, true, true]);
    expect(records).toContainEqual(['cf-point', true, 2, true]);
    expect(records).toContainEqual(['cf-look', true, true, 2]);
    expect(records).toContainEqual(['cf-inverse', true, true]);
    expect(records).toContainEqual(['cf-components', 12]);
    expect(records).toContainEqual(['color', 1, true, 0.5]);
    expect(records).toContainEqual(['udim2', 0.5, 15, 0, 15]);
    expect(records).toContainEqual(['udim', 3]);
    expect(records).toContainEqual(['enum', 288, 'Neon', 'Enum.Material', true]);
    expect(records).toContainEqual(['enum-tier3', false, false]);
    expect(records).toContainEqual(['member-tier3', false]);
    expect(ctx.telemetry().map((e) => e.api)).toEqual([
      'Enum.NoSuchEnum', 'Enum.Material.NoSuchItem', 'Vector3.NoSuchMember',
    ]);
  });

  it('CFrame.lookAt: vertikal + same-pos tanpa NaN', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local up = CFrame.lookAt(Vector3.new(0, 0, 0), Vector3.new(0, 10, 0))
      record("look-up", up.LookVector.Y,
        up.LookVector.X == up.LookVector.X, up.RightVector.Magnitude,
        math.abs(up.RightVector:Dot(up.UpVector)) < 1e-9)
      local down = CFrame.lookAt(Vector3.new(1, 5, 1), Vector3.new(1, -5, 1))
      record("look-down", down.LookVector.Y, down.UpVector.Magnitude)
      local same = CFrame.lookAt(Vector3.new(2, 2, 2), Vector3.new(2, 2, 2))
      record("look-same", same.Position.X, same.LookVector.Z)
      local fwd = CFrame.new(Vector3.new(0, 0, 0), Vector3.new(0, 0, -5))
      record("look-fwd", fwd.LookVector.Z, fwd.RightVector.X)
      `,
      'lookat',
    );
    expect(records).toEqual([
      ['look-up', 1, true, 1, true],
      ['look-down', -1, 1],
      ['look-same', 2, -1],
      ['look-fwd', -1, 1],
    ]);
  });

  it('Position<->CFrame sinkron, rotasi dipertahankan', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local pad = workspace.CoinPad
      record("derived-pos", pad.Position.Y)
      pad.CFrame = CFrame.new(5, 6, 7) * CFrame.Angles(0, math.pi / 2, 0)
      record("cf-to-pos", pad.Position.X, pad.Position.Y, pad.Position.Z)
      pad.Position = Vector3.new(10, 6, 7)
      record("pos-keeps-rot", pad.CFrame.Position.X,
        math.abs(pad.CFrame.LookVector.X - -1) < 1e-9)
      local changes = {}
      pad.Changed:Connect(function(prop) table.insert(changes, prop) end)
      pad.Position = Vector3.new(11, 6, 7)
      record("changed-both", table.concat(changes, ","))
      `,
      'pos-cf-sync',
    );
    expect(records).toEqual([
      ['derived-pos', 0.25],
      ['cf-to-pos', 5, 6, 7],
      ['pos-keeps-rot', 10, true],
      ['changed-both', 'CFrame,Position'],
    ]);
  });
});

describe('T08 Player/Character/Humanoid', () => {
  it('LocalPlayer client saja, Character/Humanoid/HRP, PlayerAdded defer', async () => {
    const { contexts, records } = await makeContexts();
    await contexts.client.run(
      `
      local Players = game:GetService("Players")
      local player = Players.LocalPlayer
      record("client-player", player.Name, player.UserId,
        player.Character.Name, player.Character:FindFirstChildOfClass("Humanoid").WalkSpeed,
        player.Character.HumanoidRootPart.ClassName,
        #Players:GetPlayers(), Players:GetPlayerFromCharacter(player.Character) == player)
      Players.PlayerAdded:Connect(function(p) record("player-added", p == player) end)
      player.CharacterAdded:Connect(function(c) record("char-added", c == player.Character) end)
      `,
      'player-client',
    );
    await contexts.server.run(
      `
      local Players = game:GetService("Players")
      record("server-localplayer", Players.LocalPlayer)
      record("server-player", #Players:GetPlayers(), Players:GetPlayers()[1].Character.Humanoid.Health)
      `,
      'player-server',
    );
    await contexts.step(1 / 60);
    expect(records).toContainEqual(
      ['client-player', 'Player', 1, 'Player', 16, 'Part', 1, true]);
    expect(records).toContainEqual(['server-localplayer', null]);
    expect(records).toContainEqual(['server-player', 1, 100]);
    expect(records).toContainEqual(['player-added', true]);
    expect(records).toContainEqual(['char-added', true]);
  });

  it('Humanoid Health/Died/TakeDamage', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local humanoid = game:GetService("Players"):GetPlayers()[1].Character.Humanoid
      local died = 0
      humanoid.Died:Connect(function() died += 1 end)
      humanoid:TakeDamage(30)
      record("hp", humanoid.Health, died)
      humanoid.Health = 0
      humanoid.Health = -5
      record("died-once", died)
      humanoid.Health = 50
      humanoid.Health = 0
      record("died-again", died)
      `,
      'humanoid',
    );
    expect(records).toEqual([
      ['hp', 70, 0],
      ['died-once', 1],
      ['died-again', 2],
    ]);
  });
});

describe('T08 Remote loopback', () => {
  it('FireServer/FireClient/FireAllClients + player arg + deep clone', async () => {
    const { contexts, records } = await makeContexts();
    await contexts.server.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      rs.ScoreChanged.OnServerEvent:Connect(function(player, payload)
        record("server-got", player.Name, payload.score, payload.nested[1],
          payload.pad.Name, payload.pos.X)
        payload.score = 999
        rs.ScoreChanged:FireClient(player, payload.score)
        rs.ScoreChanged:FireAllClients("all", 7)
      end)
      `,
      'remote-server',
    );
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      rs.ScoreChanged.OnClientEvent:Connect(function(...)
        record("client-got", ...)
      end)
      local payload = { score = 10, nested = { "a" },
        pad = workspace.CoinPad, pos = Vector3.new(1, 2, 3) }
      rs.ScoreChanged:FireServer(payload)
      payload.score = 555
      payload.nested[1] = "mutated-after-send"
      record("client-after-send", payload.score)
      `,
      'remote-client',
    );
    await contexts.step(1 / 60);
    // Mutasi sesudah kirim tidak terlihat server (deep clone);
    // mutasi server tidak bocor balik ke tabel client.
    expect(records).toEqual([
      ['client-after-send', 555],
      ['server-got', 'Player', 10, 'a', 'CoinPad', 1],
      ['client-got', 999],
      ['client-got', 'all', 7],
    ]);
    expect(contexts.pendingRemote).toBe(0);
  });

  it('payload siklik/function/thread ditolak, tidak bocor', async () => {
    const { contexts, records } = await makeContexts();
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      local cyclic = {}
      cyclic.self = cyclic
      record("cyclic", (pcall(function() rs.ScoreChanged:FireServer(cyclic) end)))
      record("function", (pcall(function()
        rs.ScoreChanged:FireServer({ fn = function() end }) end)))
      record("thread", (pcall(function()
        rs.ScoreChanged:FireServer(coroutine.create(function() end)) end)))
      record("wrong-context", (pcall(function()
        rs.ScoreChanged:FireClient(game:GetService("Players").LocalPlayer, 1) end)))
      local shared = { x = 1 }
      rs.ScoreChanged:FireServer({ a = shared, b = shared })
      `,
      'remote-reject',
    );
    await contexts.server.run(
      `
      game:GetService("ReplicatedStorage").ScoreChanged.OnServerEvent:Connect(
        function(player, payload)
          record("shared-cloned", payload.a.x, payload.a == payload.b)
          payload.a.x = 2
          record("shared-independent", payload.b.x)
        end)
      `,
      'remote-reject-server',
    );
    await contexts.step(1 / 60);
    expect(records).toEqual([
      ['cyclic', false],
      ['function', false],
      ['thread', false],
      ['wrong-context', false],
      ['shared-cloned', 1, false],
      ['shared-independent', 1],
    ]);
  });

  it('InvokeServer: handler yield, missing, throwing', async () => {
    const { contexts, records } = await makeContexts();
    await contexts.server.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      rs.GetScore.OnServerInvoke = function(player, base)
        task.wait(0.05)
        return base + 10, player.Name
      end
      `,
      'invoke-server',
    );
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        local score, name = rs.GetScore:InvokeServer(5)
        record("invoke-yield", score, name)
      end)
      `,
      'invoke-client',
    );
    for (let i = 0; i < 10 && records.length === 0; i++) {
      await contexts.step(1 / 60);
    }
    expect(records).toEqual([['invoke-yield', 15, 'Player']]);

    await contexts.server.run(
      `game:GetService("ReplicatedStorage").GetScore.OnServerInvoke = nil`,
      'invoke-clear',
    );
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        local ok, err = pcall(function() return rs.GetScore:InvokeServer(1) end)
        record("invoke-missing", ok, string.find(tostring(err), "OnServerInvoke") ~= nil)
      end)
      `,
      'invoke-missing-client',
    );
    await contexts.step(1 / 60);
    await contexts.step(1 / 60);
    expect(records).toContainEqual(['invoke-missing', false, true]);

    await contexts.server.run(
      `
      game:GetService("ReplicatedStorage").GetScore.OnServerInvoke = function()
        error("handler meledak")
      end
      `,
      'invoke-throw-server',
    );
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        local ok, err = pcall(function() return rs.GetScore:InvokeServer(1) end)
        record("invoke-throwing", ok, string.find(tostring(err), "handler meledak") ~= nil)
      end)
      `,
      'invoke-throwing-client',
    );
    await contexts.step(1 / 60);
    await contexts.step(1 / 60);
    expect(records).toContainEqual(['invoke-throwing', false, true]);
  });

  it('InvokeServer: error __tostring hostile tidak menggantung caller (slice114)', async () => {
    const { contexts, records } = await makeContexts();
    const cases = [
      { label: 'invoke-tostring-throws', body: 'error("tostring meledak")', custom: false },
      { label: 'invoke-tostring-false', body: 'return false', custom: false },
      { label: 'invoke-tostring-custom', body: 'return "custom invoke error"', custom: true },
    ];
    for (const { label, body, custom } of cases) {
      const start = records.length;
      await contexts.server.run(
        `
        game:GetService("ReplicatedStorage").GetScore.OnServerInvoke = function()
          error(setmetatable({}, {
            __tostring = function()
              ${body}
            end,
          }), 0)
        end
        `,
        `${label}-server`,
      );
      await contexts.client.run(
        `
        local rs = game:GetService("ReplicatedStorage")
        task.spawn(function()
          local ok, err = pcall(function() return rs.GetScore:InvokeServer(1) end)
          local want = ${custom} and "custom invoke error" or "error Luau (table)"
          record("${label}", ok,
            type(err) == "string"
              and string.find(err, want, 1, true) ~= nil)
        end)
        `,
        `${label}-client`,
      );
      for (let i = 0; i < 10 && records.length === start; i++) {
        await contexts.step(1 / 60);
      }
      expect(records.slice(start)).toEqual([[label, false, true]]);
    }
    const start = records.length;
    await contexts.server.run(
      `
      game:GetService("ReplicatedStorage").GetScore.OnServerInvoke = function()
        return 42
      end
      `,
      'invoke-recovery-server',
    );
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        local ok, score = pcall(function() return rs.GetScore:InvokeServer(1) end)
        record("invoke-recovery", ok, score)
      end)
      `,
      'invoke-recovery-client',
    );
    for (let i = 0; i < 10 && records.length === start; i++) {
      await contexts.step(1 / 60);
    }
    expect(records.slice(start)).toEqual([['invoke-recovery', true, 42]]);
  });

  it('InvokeServer: respond nyasar/duplikat tidak mencuri korelasi (slice115)', async () => {
    const { contexts, records } = await makeContexts();
    const getScoreId = 'game/replicatedstorage/getscore';
    const payload = (v: number) => JSON.stringify([{ t: 'number', v }]);
    await contexts.server.run(
      `
      game:GetService("ReplicatedStorage").GetScore.OnServerInvoke =
        function(player, base)
          task.wait(0.05)
          return base + 10
        end
      `,
      'invoke-correlation-server',
    );
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        record("invoke-correlation", rs.GetScore:InvokeServer(5))
      end)
      `,
      'invoke-correlation-client',
    );
    // Antar invoke ke server; handler yield, waiter client pending
    // dengan invokeId deterministik client:1 (invoke pertama).
    await contexts.deliverRemote();
    // Respond remote lain + respond searah konteks: dua-duanya
    // nyasar, tidak boleh me-resume/menghapus waiter asli.
    await contexts.client.deliverRemote({
      from: 'server', kind: 'respond',
      remoteId: 'game/replicatedstorage/scorechanged',
      payloadJson: payload(999), invokeId: 'client:1',
    });
    await contexts.client.deliverRemote({
      from: 'client', kind: 'respond', remoteId: getScoreId,
      payloadJson: payload(888), invokeId: 'client:1',
    });
    expect(records).toEqual([]);
    for (let i = 0; i < 10 && records.length === 0; i++) {
      await contexts.step(1 / 60);
    }
    expect(records).toEqual([['invoke-correlation', 15]]);

    // Payload respond rusak: caller error, bukan hang; respond
    // asli yang datang sesudahnya duplikat dan diabaikan.
    await contexts.server.run(
      `game:GetService("ReplicatedStorage").GetScore.OnServerInvoke =
        function() return 42 end`,
      'invoke-correlation-malformed-server',
    );
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        local ok, err = pcall(function() return rs.GetScore:InvokeServer(1) end)
        record("invoke-malformed", ok, type(err) == "string")
      end)
      `,
      'invoke-correlation-malformed-client',
    );
    await contexts.client.deliverRemote({
      from: 'server', kind: 'respond', remoteId: getScoreId,
      payloadJson: 'bukan-json', invokeId: 'client:2',
    });
    expect(records).toEqual([
      ['invoke-correlation', 15],
      ['invoke-malformed', false, true],
    ]);
    await contexts.step(1 / 60);
    await contexts.step(1 / 60);
    expect(records).toHaveLength(2);

    // Recovery: invoke berikutnya tetap terkorelasi normal.
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        record("invoke-correlation-recovery", rs.GetScore:InvokeServer(1))
      end)
      `,
      'invoke-correlation-recovery-client',
    );
    for (let i = 0; i < 10 && records.length < 3; i++) {
      await contexts.step(1 / 60);
    }
    expect(records[2]).toEqual(['invoke-correlation-recovery', 42]);
  });

  it('InvokeServer: respond dini reentrant tidak menggantung caller (slice115)', async () => {
    const { ctx, records } = await makeContext('client');
    // Transport sinkron: respond diantar balik selagi invokeRemote
    // masih di dalam remoteSend, sebelum waiter yield terdaftar.
    ctx.remoteTransport = (message) => {
      if (message.kind !== 'invoke') return;
      void ctx.deliverRemote({
        from: 'server', kind: 'respond', remoteId: message.remoteId,
        payloadJson: JSON.stringify([{ t: 'number', v: 77 }]),
        invokeId: message.invokeId,
      });
    };
    await ctx.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        record("invoke-early", rs.GetScore:InvokeServer(1))
      end)
      `,
      'invoke-early-client',
    );
    await ctx.step(1 / 60);
    expect(records).toEqual([['invoke-early', 77]]);
  });

  it('Remote masuk: payload rusak/searah tidak macet/menyamar (slice116)', async () => {
    const { contexts, records } = await makeContexts();
    const eventId = 'game/replicatedstorage/scorechanged';
    const invokeId = 'game/replicatedstorage/getscore';
    const payload = (v: number) => JSON.stringify([{ t: 'number', v }]);
    await contexts.server.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      rs.ScoreChanged.OnServerEvent:Connect(function(player, v)
        record("server-event", player.Name, v)
      end)
      rs.GetScore.OnServerInvoke = function(player, base)
        record("server-invoke", base)
        return base + 10
      end
      `,
      'remote-inbound-server',
    );

    // Payload invoke rusak: handler tidak jalan, tapi respondError
    // tetap dikirim supaya caller tidak menggantung selamanya;
    // pengantaran tidak throw memutus antrean Remote.
    await contexts.server.deliverRemote({
      from: 'client', kind: 'invoke', remoteId: invokeId,
      payloadJson: 'bukan-json', invokeId: 'client:99',
    });
    expect(records).toEqual([]);
    expect(contexts.pendingRemote).toBe(1);
    await contexts.deliverRemote();
    expect(contexts.pendingRemote).toBe(0);

    // Payload event rusak dibuang tanpa throw; event sah sesudahnya
    // tetap sampai (antrean tidak macet oleh satu pesan rusak).
    await contexts.server.deliverRemote({
      from: 'client', kind: 'event', remoteId: eventId,
      payloadJson: 'bukan-json', invokeId: '',
    });
    expect(records).toEqual([]);

    // Pesan searah konteks (from == tujuan) adalah penyamaran:
    // event/invoke dari server tidak boleh memicu handler server
    // seolah-olah dari client, dan tidak menghasilkan respond.
    await contexts.server.deliverRemote({
      from: 'server', kind: 'event', remoteId: eventId,
      payloadJson: payload(666), invokeId: '',
    });
    await contexts.server.deliverRemote({
      from: 'server', kind: 'invoke', remoteId: invokeId,
      payloadJson: payload(666), invokeId: 'server:99',
    });
    expect(records).toEqual([]);
    expect(contexts.pendingRemote).toBe(0);

    // Recovery: event + invoke sah dari client tetap normal.
    await contexts.server.deliverRemote({
      from: 'client', kind: 'event', remoteId: eventId,
      payloadJson: payload(7), invokeId: '',
    });
    await contexts.client.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      task.spawn(function()
        record("invoke-recovery", rs.GetScore:InvokeServer(5))
      end)
      `,
      'remote-inbound-recovery-client',
    );
    for (let i = 0; i < 10 && records.length < 3; i++) {
      await contexts.step(1 / 60);
    }
    expect(records[0]?.[0]).toBe('server-event');
    expect(records[0]?.[2]).toBe(7);
    expect(records).toContainEqual(['server-invoke', 5]);
    expect(records).toContainEqual(['invoke-recovery', 15]);
  });

  it('tidak ada shared state: mutasi server tidak terlihat client', async () => {
    const { contexts, records } = await makeContexts();
    await contexts.server.run(
      `workspace.CoinPad.Transparency = 0.9
       workspace.CoinPad:SetAttribute("ScoreValue", 777)`,
      'server-mutate',
    );
    await contexts.client.run(
      `record("client-view", workspace.CoinPad.Transparency,
        workspace.CoinPad:GetAttribute("ScoreValue"))`,
      'client-view',
    );
    expect(records).toEqual([['client-view', 0, 10]]);
  });
});

describe('T08 TweenService', () => {
  it('Play interpolasi scheduler, Completed, Cancel, Pause', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local TweenService = game:GetService("TweenService")
      local pad = workspace.CoinPad
      local tween = TweenService:Create(pad,
        TweenInfo.new(0.1, Enum.EasingStyle.Linear), { Transparency = 1 })
      tween.Completed:Connect(function(state)
        record("completed", tostring(state), pad.Transparency)
      end)
      record("state-begin", tostring(tween.PlaybackState))
      tween:Play()
      tween:Play()
      record("state-playing", tostring(tween.PlaybackState))
      `,
      'tween-play',
    );
    await ctx.step(0.05);
    await ctx.run(`record("mid", workspace.CoinPad.Transparency)`, 'tween-mid');
    await ctx.step(0.05);
    await ctx.step(0.05);
    const mid = records.find((r) => r[0] === 'mid');
    expect(mid?.[1] as number).toBeGreaterThan(0.4);
    expect(mid?.[1] as number).toBeLessThan(0.6);
    expect(records).toContainEqual(['state-begin', 'Enum.PlaybackState.Begin']);
    expect(records).toContainEqual(['state-playing', 'Enum.PlaybackState.Playing']);
    expect(records).toContainEqual(
      ['completed', 'Enum.PlaybackState.Completed', 1]);

    await ctx.run(
      `
      local TweenService = game:GetService("TweenService")
      local pad = workspace.CoinPad
      pad.Transparency = 0
      local t2 = TweenService:Create(pad,
        TweenInfo.new(1, Enum.EasingStyle.Linear), { Transparency = 1 })
      t2.Completed:Connect(function(state) record("t2", tostring(state)) end)
      t2:Play()
      `,
      'tween-cancel-setup',
    );
    await ctx.step(0.1);
    await ctx.run(
      `
      -- Play ulang sesudah Completed mulai segar dari nilai sekarang.
      local TweenService = game:GetService("TweenService")
      local pad = workspace.CoinPad
      local t3 = TweenService:Create(pad,
        TweenInfo.new(0.1, Enum.EasingStyle.Linear), { Transparency = 0.5 })
      t3:Play()
      `,
      'tween-conflict',
    );
    // t3 Play membatalkan t2 (property sama, terbaru menang).
    expect(records).toContainEqual(['t2', 'Enum.PlaybackState.Cancelled']);
    await ctx.step(0.1);
    await ctx.run(
      `record("t3-done", workspace.CoinPad.Transparency)`, 'tween-t3-done');
    expect(records).toContainEqual(['t3-done', 0.5]);
  });

  it('Destroy mid-tween tanpa error, goal salah tipe ditolak', async () => {
    const { ctx, records, output } = await makeContext();
    await ctx.run(
      `
      local TweenService = game:GetService("TweenService")
      local part = Instance.new("Part", workspace)
      local tween = TweenService:Create(part,
        TweenInfo.new(1, Enum.EasingStyle.Linear),
        { Position = Vector3.new(10, 0, 0), Color = Color3.new(1, 0, 0) })
      tween.Completed:Connect(function(state) record("destroyed-tween", tostring(state)) end)
      tween:Play()
      part:Destroy()
      record("bad-goal", (pcall(function()
        return TweenService:Create(workspace.CoinPad, TweenInfo.new(1),
          { Transparency = "half" })
      end)))
      record("bad-info", (pcall(function()
        return TweenService:Create(workspace.CoinPad, {}, { Transparency = 1 })
      end)))
      `,
      'tween-destroy',
    );
    await ctx.step(0.1);
    expect(records).toContainEqual(
      ['destroyed-tween', 'Enum.PlaybackState.Cancelled']);
    expect(records).toContainEqual(['bad-goal', false]);
    expect(records).toContainEqual(['bad-info', false]);
    expect(output.filter((e) => e.level === 'error')).toEqual([]);
  });
});

describe('T08 dirty queue + world bridge', () => {
  it('coalesce sekali per flush, Three + AABB terupdate', async () => {
    const b = bundle(root);
    const { contexts } = await makeContexts(b);
    const built = buildScene(b);
    await built.ready;
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();

    await contexts.server.run(
      `
      local pad = workspace.CoinPad
      pad.Position = Vector3.new(3, 1, 0)
      pad.Position = Vector3.new(6, 2, 0)
      pad.Color = Color3.new(0, 1, 0)
      pad.Transparency = 0.25
      pad.Size = Vector3.new(8, 1, 8)
      pad.CanCollide = true
      `,
      'dirty-mutate',
    );
    const entries = await contexts.server.drainDirty();
    const padEntries = entries.filter((e) => e.id === 'game/workspace/pad');
    expect(padEntries).toHaveLength(1);
    expect(padEntries[0]?.props.CFrame?.position).toEqual([6, 2, 0]);
    expect(padEntries[0]?.props.Color).toEqual([0, 1, 0]);
    expect(padEntries[0]?.props.Transparency).toBe(0.25);
    // Drain kedua tanpa mutasi = kosong (tepat sekali).
    expect(await contexts.server.drainDirty()).toEqual([]);

    const applied = applyDirtyToScene(built.scene, built.objectsById, entries);
    expect(applied).toBe(1);
    const obj = built.objectsById.get('game/workspace/pad')!;
    expect(obj.position.toArray()).toEqual([6, 2, 0]);
    expect(obj.scale.toArray()).toEqual([2, 2, 2]);
    const mat = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(mat.opacity).toBeCloseTo(0.75);
    expect(mat.color.g).toBeGreaterThan(mat.color.r);

    // Lewat bridge: AABB collider ikut mutasi berikutnya.
    await contexts.server.run(
      `workspace.CoinPad.Position = Vector3.new(20, 5, 0)`,
      'dirty-move-2',
    );
    await bridge.flushDirty();
    const collider = controller.colliders.find(
      (c) => c.instanceId === 'game/workspace/pad');
    expect(collider?.canCollide).toBe(true);
    expect(collider?.box.min.x).toBeCloseTo(16);
    expect(collider?.box.max.y).toBeCloseTo(5.5);
    expect(bridge.stats.flushes).toBe(1);
    await bridge.flushDirty();
    expect(bridge.stats.lastFlushEntries).toBe(0);
  });

  it('WalkSpeed/JumpHeight/teleport Luau -> controller, origin flag', async () => {
    const b = bundle(root);
    const { contexts, records } = await makeContexts(b);
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    const spawnPos = { ...controller.position };

    await contexts.server.run(
      `
      local player = game:GetService("Players"):GetPlayers()[1]
      player.Character.Humanoid.WalkSpeed = 32
      player.Character.Humanoid.JumpHeight = 14.4
      player.Character.HumanoidRootPart.CFrame = CFrame.new(-10, 3, -10)
      `,
      'luau-avatar-mutate',
    );
    await bridge.flushDirty();
    expect(controller.walkSpeed).toBe(32);
    expect(controller.jumpHeight).toBe(14.4);
    expect(controller.position).toEqual({ x: -10, y: 3, z: -10 });
    expect(bridge.stats.teleports).toBe(1);
    // Flush lagi: teleport tidak diterapkan dua kali.
    await bridge.flushDirty();
    expect(bridge.stats.teleports).toBe(1);
    expect(controller.position).toEqual({ x: -10, y: 3, z: -10 });
    expect(spawnPos.x).not.toBe(-10);

    // Tulis avatar dari controller tidak menghasilkan dirty echo.
    await bridge.frame(1 / 60, IDLE_INPUT);
    expect(bridge.stats.lastFlushEntries).toBe(0);
    await contexts.server.run(
      `
      local hrp = game:GetService("Players"):GetPlayers()[1].Character.HumanoidRootPart
      record("hrp-synced", hrp.Position.X, hrp.Position.Z)
      `,
      'hrp-synced',
    );
    expect(records).toContainEqual(['hrp-synced', -10, -10]);
  });

  it('B1: Transparency HRP saat airborne bukan teleport; Position+Color tepat sekali', async () => {
    const b = bundle(root);
    const { contexts } = await makeContexts(b);
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    controller.position = { x: 1, y: 10, z: 2 };
    controller.velocity.y = 20;
    controller.grounded = false;
    await contexts.server.run(
      `game:GetService("Players"):GetPlayers()[1].Character.HumanoidRootPart.Transparency = 0.5`,
      'hrp-transparency-only',
    );
    await bridge.flushDirty();
    expect(bridge.stats.teleports).toBe(0);
    expect(controller.velocity.y).toBe(20);
    expect(controller.grounded).toBe(false);
    expect(controller.position).toEqual({ x: 1, y: 10, z: 2 });

    await contexts.server.run(
      `
      local hrp = game:GetService("Players"):GetPlayers()[1].Character.HumanoidRootPart
      hrp.Position = Vector3.new(-4, 6, -4)
      hrp.Color = Color3.new(0, 1, 0)
      `,
      'hrp-position-color',
    );
    await bridge.flushDirty();
    expect(bridge.stats.teleports).toBe(1);
    expect(controller.position).toEqual({ x: -4, y: 6, z: -4 });
    expect(controller.velocity.y).toBe(0);
  });

  it('B2: collider hanya untuk part descendant Workspace, termasuk pindah ancestor', async () => {
    const b = bundle(root);
    const { contexts } = await makeContexts(b);
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    const count = (name: string) =>
      controller.colliders.filter((c) => c.name === name).length;

    await contexts.server.run(
      `
      local wall = Instance.new("Part")
      wall.Name = "WallTest"
      wall.Size = Vector3.new(10, 10, 1)
      wall.Position = Vector3.new(0, 5, 20)
      wall.Anchored = true
      __wall = wall
      `,
      'wall-unparented',
    );
    await bridge.flushDirty();
    expect(count('WallTest')).toBe(0);
    await contexts.server.run(
      `__wall.Parent = game:GetService("ReplicatedStorage")`,
      'wall-rs',
    );
    await bridge.flushDirty();
    expect(count('WallTest')).toBe(0);
    await contexts.server.run(`__wall.Parent = workspace`, 'wall-ws');
    await bridge.flushDirty();
    expect(count('WallTest')).toBe(1);
    await contexts.server.run(`__wall.Parent = nil`, 'wall-nil');
    await bridge.flushDirty();
    expect(count('WallTest')).toBe(0);

    // Pindah ancestor Model: part anak ikut masuk/keluar Workspace.
    await contexts.server.run(
      `
      local model = Instance.new("Model")
      model.Name = "WallModel"
      local inner = Instance.new("Part", model)
      inner.Name = "InnerWall"
      inner.Size = Vector3.new(4, 4, 1)
      inner.Position = Vector3.new(0, 2, 30)
      inner.Anchored = true
      model.Parent = game:GetService("ReplicatedStorage")
      __wallModel = model
      `,
      'wall-model-rs',
    );
    await bridge.flushDirty();
    expect(count('InnerWall')).toBe(0);
    await contexts.server.run(`__wallModel.Parent = workspace`, 'wall-model-ws');
    await bridge.flushDirty();
    expect(count('InnerWall')).toBe(1);
    await contexts.server.run(`__wallModel.Parent = nil`, 'wall-model-nil');
    await bridge.flushDirty();
    expect(count('InnerWall')).toBe(0);
  });

  it('B2 initial load: Part + Model lama di ReplicatedStorage bukan collider', async () => {
    const partProps = (
      size: [number, number, number],
      position: [number, number, number],
    ) => ({
      Size: typed('Vector3', size),
      CFrame: typed('CFrame', {
        position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      }),
      Anchored: true,
    });
    const b = bundle([
      ...root,
      {
        // Tepat menimpa spawn: sebelum fix avatar terblokir dinding
        // tak terlihat sejak load, sebelum mutasi Luau apa pun.
        id: 'game/replicatedstorage/storedwall', className: 'Part',
        name: 'StoredWall', parentId: 'game/replicatedstorage',
        properties: partProps([10, 10, 1], [8, 5, 8]),
      },
      {
        id: 'game/replicatedstorage/storedmodel', className: 'Model',
        name: 'StoredModel', parentId: 'game/replicatedstorage',
      },
      {
        // Jauh di luar world: bounds/killY/spawn tidak boleh bergeser.
        id: 'game/replicatedstorage/storedmodel/innerwall',
        className: 'Part', name: 'StoredInnerWall',
        parentId: 'game/replicatedstorage/storedmodel',
        properties: partProps([4, 4, 1], [1000, 1000, 1000]),
      },
    ]);
    const { contexts } = await makeContexts(b);
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    const count = (name: string) =>
      controller.colliders.filter((c) => c.name === name).length;

    expect(count('StoredWall')).toBe(0);
    expect(count('StoredInnerWall')).toBe(0);
    expect(controller.spawn.instanceId).toBe('game/workspace/spawn');
    expect(controller.spawn.position).toEqual({ x: 8, y: 3.5, z: 8 });
    expect(controller.position).toEqual({ x: 8, y: 3.5, z: 8 });
    expect(controller.killY).toBe(-51);
    const bounds = controller.colliders.reduce(
      (acc, c) => ({
        min: {
          x: Math.min(acc.min.x, c.box.min.x),
          y: Math.min(acc.min.y, c.box.min.y),
          z: Math.min(acc.min.z, c.box.min.z),
        },
        max: {
          x: Math.max(acc.max.x, c.box.max.x),
          y: Math.max(acc.max.y, c.box.max.y),
          z: Math.max(acc.max.z, c.box.max.z),
        },
      }),
      {
        min: { x: Infinity, y: Infinity, z: Infinity },
        max: { x: -Infinity, y: -Infinity, z: -Infinity },
      },
    );
    expect(bounds).toEqual({
      min: { x: -20, y: -1, z: -20 },
      max: { x: 20, y: 1, z: 20 },
    });

    await contexts.server.run(
      `game:GetService("ReplicatedStorage").StoredWall.Parent = workspace`,
      'stored-wall-ws',
    );
    await bridge.flushDirty();
    expect(count('StoredWall')).toBe(1);
    await contexts.server.run(
      `game:GetService("ReplicatedStorage").StoredModel.Parent = workspace`,
      'stored-model-ws',
    );
    await bridge.flushDirty();
    expect(count('StoredInnerWall')).toBe(1);
  });

  it('P2 origin: flush sesudah setAvatarState frame sama tanpa echo', async () => {
    const b = bundle(root);
    const { contexts } = await makeContexts(b);
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    const p = controller.position;
    await contexts.server.setAvatarState(p.x + 1, p.y, p.z, 0);
    await contexts.client.setAvatarState(p.x + 1, p.y, p.z, 0);
    await bridge.flushDirty();
    expect(bridge.stats.lastFlushEntries).toBe(0);
    expect(bridge.stats.teleports).toBe(0);
  });

  it('respawn: Character baru, Touched basi tidak diteruskan', async () => {
    const b = bundle(root);
    const { contexts, records } = await makeContexts(b);
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    await contexts.server.run(
      `
      local player = game:GetService("Players"):GetPlayers()[1]
      local oldCharacter = player.Character
      player.CharacterRemoving:Connect(function(c) record("removing", c.Name) end)
      player.CharacterAdded:Connect(function(c)
        record("added", c == player.Character, c.Humanoid.Health,
          c ~= oldCharacter)
      end)
      workspace.Spawn.Touched:Connect(function(hit) record("touched", hit.Name) end)
      workspace.Spawn.TouchEnded:Connect(function(hit) record("touch-ended", hit.Name) end)
      `,
      'respawn-setup',
    );
    // Berdiri di spawn sampai Touched floor/spawn tercatat.
    for (let i = 0; i < 30; i++) await bridge.frame(1 / 60, IDLE_INPUT);
    const touchedBefore = records.filter((r) => r[0] === 'touched').length;
    expect(touchedBefore).toBeGreaterThan(0);
    controller.respawn();
    await bridge.frame(1 / 60, IDLE_INPUT);
    expect(bridge.stats.respawns).toBe(1);
    expect(records).toContainEqual(['removing', 'Player']);
    expect(records).toContainEqual(['added', true, 100, true]);
    // TouchEnded dari respawn dibuang, bukan diteruskan ke Luau.
    expect(records.filter((r) => r[0] === 'touch-ended')).toEqual([]);
    const avatar = await contexts.server.getAvatarState();
    expect(avatar.health).toBe(100);
  });
});

describe('T08 E2E SpikeGame: prompt -> server skor -> Remote -> client', () => {
  it('script bundle asli jalan lewat bridge', async () => {
    const b = spikegame as unknown as PlaytestBundle;
    const { contexts, records, output } = await makeContexts(b);
    const controller = new CharacterController(b);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    const started = await contexts.runBundleScripts();
    expect(started).toEqual({ server: 1, client: 1 });
    await bridge.frame(1 / 60, IDLE_INPUT);

    const prompt = b.instances.find((i) => i.className === 'ProximityPrompt')!;
    const pad = b.instances.find((i) => i.name === 'CoinPad')!;
    // Sentuh pad dulu (Touched), lalu prompt: server ubah skor +
    // dunia (tween pad naik), Remote ke client, label berubah.
    await contexts.server.run(
      `
      local pad = workspace.CoinPad
      pad.Touched:Connect(function(hit) record("pad-touched", hit.Name) end)
      local TweenService = game:GetService("TweenService")
      pad:FindFirstChildOfClass("ProximityPrompt").Triggered:Connect(function()
        TweenService:Create(pad, TweenInfo.new(0.1, Enum.EasingStyle.Linear),
          { Position = pad.Position + Vector3.new(0, 2, 0),
            Color = Color3.new(0, 1, 0) }):Play()
      end)
      `,
      'e2e-server-extra',
    );
    await contexts.server.fireTouched(pad.id, 'Touched');
    await contexts.server.firePrompt(prompt.id);
    for (let i = 0; i < 12; i++) await bridge.frame(1 / 60, IDLE_INPUT);

    expect(records).toContainEqual(['pad-touched', 'HumanoidRootPart']);
    const label = b.instances.find((i) => i.name === 'ScoreLabel')!;
    // T09: HudClient jalan di clone PlayerGui; label StarterGui asli
    // tetap "Skor: 0", clone yang berubah jadi "Skor: 10".
    expect(await contexts.client.getPropertyText(label.id, 'Text')).toBe('Skor: 0');
    const gui = await contexts.client.guiSnapshot();
    const findText = (nodes: typeof gui.screen): string => {
      for (const node of nodes) {
        if (node.name === 'ScoreLabel') return String(node.props.Text ?? '');
        const inner = findText(node.children);
        if (inner) return inner;
      }
      return '';
    };
    expect(findText(gui.screen)).toBe('Skor: 10');
    expect(output.some((e) => e.message.includes('skor=10'))).toBe(true);
    const collider = controller.colliders.find((c) => c.instanceId === pad.id);
    expect(collider).toBeDefined();
    // Pad naik 2 stud lewat tween -> AABB ikut (flush per frame).
    expect(collider!.box.max.y).toBeGreaterThan(2);
    expect(contexts.telemetry()).toEqual([]);
  });
});
