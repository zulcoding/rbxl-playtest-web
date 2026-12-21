import { afterEach, describe, expect, it } from 'vitest';
import type {
  BundleInstance,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import type { OutputEntry } from '../src/luau/ILuauEngine';
import {
  DataModelContext,
  PlaytestContexts,
  type ContextName,
  type GuiNode,
} from '../src/luau/DataModel';

/**
 * T11 API shim: permukaan API hasil audit 18 script Desa gate26
 * (services DataStore/Http/ContentProvider/UserInput, PivotTo,
 * Heartbeat/RenderStepped, Bindable, Raycast AABB, sequence,
 * UIGradient/CanvasGroup/UIScale) + stub Tier 2 kosmetik.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function bundle(instances: BundleInstance[]): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'T11Fixture',
      exportedAt: '2026-12-13T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts: [],
    assets: [],
  };
}

const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  {
    id: 'game/replicatedstorage',
    className: 'ReplicatedStorage',
    name: 'ReplicatedStorage',
    parentId: 'game',
  },
  {
    id: 'game/serverscriptservice',
    className: 'ServerScriptService',
    name: 'ServerScriptService',
    parentId: 'game',
  },
  { id: 'game/startergui', className: 'StarterGui', name: 'StarterGui', parentId: 'game' },
];

async function makeContext(
  context: ContextName = 'server',
): Promise<{
  ctx: DataModelContext;
  output: OutputEntry[];
  records: unknown[][];
}> {
  const output: OutputEntry[] = [];
  const records: unknown[][] = [];
  const ctx = await DataModelContext.create(bundle([...root]), context, {
    hostFunctions: {
      record: (...args: unknown[]) => {
        records.push(args);
      },
    },
    onOutput: (entry) => output.push(entry),
  });
  cleanups.push(() => ctx.destroy());
  return { ctx, output, records };
}

function findNode(nodes: GuiNode[], name: string): GuiNode | undefined {
  for (const n of nodes) {
    if (n.name === name) return n;
    const inner = findNode(n.children, name);
    if (inner) return inner;
  }
  return undefined;
}

describe('T11 service audit Desa', () => {
  it('DataStoreService mock: Get/Set/Update/Remove + deepcopy + tier2 sekali', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local DSS = game:GetService("DataStoreService")
      local store = DSS:GetDataStore("DesaHijauAsri")
      record("same-store", DSS:GetDataStore("DesaHijauAsri") == store)
      record("empty", store:GetAsync("k1"))
      store:SetAsync("k1", { coins = 5, nested = { fase = "cari" } })
      local got = store:GetAsync("k1")
      record("roundtrip", got.coins, got.nested.fase)
      got.coins = 999
      record("deepcopy-out", store:GetAsync("k1").coins)
      local updated = store:UpdateAsync("k1", function(old)
        old.coins += 10
        return old
      end)
      record("update", updated.coins, store:GetAsync("k1").coins)
      local kept = store:UpdateAsync("k1", function(old) return nil end)
      record("update-cancel", kept.coins, store:GetAsync("k1").coins)
      record("increment", store:IncrementAsync("counter", 3),
        store:IncrementAsync("counter", 2))
      record("remove", store:RemoveAsync("k1").coins, store:GetAsync("k1"))
      game:BindToClose(function() end)
      record("place", game.PlaceId, game.PlaceVersion, game.JobId)
      `,
      'datastore',
    );
    expect(records).toEqual([
      ['same-store', true],
      ['empty', null],
      ['roundtrip', 5, 'cari'],
      ['deepcopy-out', 5],
      ['update', 15, 15],
      ['update-cancel', 15, 15],
      ['increment', 3, 5],
      ['remove', 15, null],
      ['place', 0, 0, ''],
    ]);
    const telemetry = ctx.telemetry();
    expect(telemetry.filter((e) => e.tier === 3)).toEqual([]);
    expect(
      telemetry.filter((e) => e.api === 'DataStoreService:GetDataStore'),
    ).toHaveLength(1);
    expect(telemetry.map((e) => e.api)).toContain('game:BindToClose');
  });

  it('HttpService JSON roundtrip + GUID; ContentProvider stub; StarterGui core', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local Http = game:GetService("HttpService")
      local data = { v = 1, name = "ikan", flags = { true, false },
        nested = { fase = "jual", skor = 2.5 } }
      local encoded = Http:JSONEncode(data)
      local decoded = Http:JSONDecode(encoded)
      record("json", decoded.v, decoded.name, decoded.flags[1],
        decoded.flags[2], decoded.nested.fase, decoded.nested.skor)
      record("json-array", Http:JSONEncode({ 1, 2, 3 }),
        Http:JSONDecode("[4,5]")[2])
      record("json-empty", Http:JSONEncode({}))
      local guid = Http:GenerateGUID(false)
      record("guid", #guid, string.sub(guid, 9, 9),
        Http:GenerateGUID(true) ~= guid)
      local CP = game:GetService("ContentProvider")
      local sound = Instance.new("Sound")
      local calls = 0
      CP:PreloadAsync({ sound }, function(asset, status)
        calls += 1
        record("preload-cb", asset == sound, tostring(status))
      end)
      record("preload", calls)
      local StarterGui = game:GetService("StarterGui")
      StarterGui:SetCoreGuiEnabled(Enum.CoreGuiType.PlayerList, false)
      record("core", StarterGui:GetCoreGuiEnabled(Enum.CoreGuiType.All),
        tostring(Enum.CoreGuiType.PlayerList),
        tostring(Enum.Font.FredokaOne),
        tostring(Enum.UserInputType.Touch),
        tostring(Enum.RaycastFilterType.Exclude))
      `,
      'http-content-core',
    );
    expect(records).toEqual([
      ['json', 1, 'ikan', true, false, 'jual', 2.5],
      ['json-array', '[1,2,3]', 5],
      ['json-empty', '[]'],
      ['guid', 36, '-', true],
      ['preload-cb', true, 'Enum.AssetFetchStatus.Success'],
      ['preload', 1],
      [
        // slice74: Get(All) = AND tipe individual;
        // PlayerList false di atas -> All false.
        'core', false, 'Enum.CoreGuiType.PlayerList',
        'Enum.Font.FredokaOne', 'Enum.UserInputType.Touch',
        'Enum.RaycastFilterType.Exclude',
      ],
    ]);
    expect(ctx.telemetry().filter((e) => e.tier === 3)).toEqual([]);
    expect(ctx.telemetry().map((e) => e.api)).toEqual(
      expect.arrayContaining([
        'ContentProvider:PreloadAsync',
        'StarterGui:SetCoreGuiEnabled',
      ]),
    );
  });

  it('UserInputService: sinyal connectable + props + IsKeyDown', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local UIS = game:GetService("UserInputService")
      record("props", UIS.TouchEnabled, UIS.KeyboardEnabled,
        UIS.MouseEnabled, UIS.GamepadEnabled)
      record("methods", UIS:IsKeyDown(Enum.KeyCode.E),
        UIS:IsMouseButtonPressed(Enum.UserInputType.MouseButton1),
        UIS:GetMouseLocation().X, #UIS:GetKeysPressed())
      UIS.InputBegan:Connect(function() end)
      UIS.InputEnded:Connect(function() end)
      UIS.InputChanged:Connect(function() end)
      local button = Instance.new("TextButton")
      button.InputBegan:Connect(function() end)
      button.InputEnded:Connect(function() end)
      record("connected", true)
      `,
      'uis',
    );
    expect(records).toEqual([
      ['props', false, true, true, false],
      ['methods', false, false, 0, 0],
      ['connected', true],
    ]);
    expect(ctx.telemetry()).toEqual([]);
  });
});

describe('T11 frame signals + jam virtual', () => {
  it('Heartbeat/RenderStepped/Stepped fire per step, GetServerTimeNow maju', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local RunService = game:GetService("RunService")
      record("studio", RunService:IsStudio(), RunService:IsServer())
      RunService.Heartbeat:Connect(function(dt)
        record("heartbeat", dt, workspace:GetServerTimeNow())
      end)
      RunService.RenderStepped:Connect(function(dt)
        record("render", dt)
      end)
      RunService.Stepped:Connect(function(t, dt)
        record("stepped", t, dt)
      end)
      RunService:BindToRenderStep("probe", 100, function(dt)
        record("bindstep", dt)
      end)
      record("t0", workspace:GetServerTimeNow())
      `,
      'frame-connect',
    );
    await ctx.step(0.5);
    await ctx.step(0.25);
    await ctx.run(
      `
      game:GetService("RunService"):UnbindFromRenderStep("probe")
      record("t-end", workspace:GetServerTimeNow())
      `,
      'frame-end',
    );
    await ctx.step(0.25);
    expect(records).toEqual([
      ['studio', false, true],
      ['t0', 0],
      ['stepped', 0.5, 0.5],
      ['heartbeat', 0.5, 0.5],
      ['render', 0.5],
      ['bindstep', 0.5],
      ['stepped', 0.75, 0.25],
      ['heartbeat', 0.25, 0.75],
      ['render', 0.25],
      ['bindstep', 0.25],
      ['t-end', 0.75],
      ['stepped', 1, 0.25],
      ['heartbeat', 0.25, 1],
      ['render', 0.25],
    ]);
    expect(ctx.telemetry()).toEqual([]);
  });
});

describe('T11 PivotTo/GetPivot/WorldPivot', () => {
  it('Model PrimaryPart + centroid + BasePart; PivotTo berulang tidak spin', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local model = Instance.new("Model", workspace)
      local a = Instance.new("Part", model)
      a.Size = Vector3.new(2, 2, 2)
      a.CFrame = CFrame.new(0, 1, 0)
      local b = Instance.new("Part", model)
      b.Size = Vector3.new(2, 2, 2)
      b.CFrame = CFrame.new(4, 1, 0)
      model.PrimaryPart = a
      record("pivot-primary", model:GetPivot().Position.X,
        model.WorldPivot.Position.Y)
      model:PivotTo(CFrame.new(10, 5, 0))
      record("moved", a.Position.X, a.Position.Y, b.Position.X,
        model:GetPivot().Position.X)
      -- Centroid model tanpa PrimaryPart + rotasi: target sama
      -- dua kali harus idempoten (pivot tersimpan).
      local m2 = Instance.new("Model", workspace)
      local c = Instance.new("Part", m2)
      c.CFrame = CFrame.new(0, 0, 0)
      local d = Instance.new("Part", m2)
      d.CFrame = CFrame.new(2, 0, 0)
      record("centroid", m2:GetPivot().Position.X)
      local target = CFrame.new(10, 0, 0) * CFrame.Angles(0, math.rad(90), 0)
      m2:PivotTo(target)
      local firstC = c.Position
      local firstD = d.Position
      m2:PivotTo(target)
      record("idempotent",
        math.abs(c.Position.X - firstC.X) < 1e-9,
        math.abs(c.Position.Z - firstC.Z) < 1e-9,
        math.abs(d.Position.X - firstD.X) < 1e-9,
        m2:GetPivot().Position.X)
      record("rotated", math.abs(firstC.X - 10) < 1e-6,
        math.abs(math.abs(firstC.Z) - 1) < 1e-6)
      -- BasePart pivot = CFrame sendiri
      a:PivotTo(CFrame.new(1, 2, 3))
      record("part-pivot", a:GetPivot().Position.Z, a.Position.X)
      -- WorldPivot write = PivotTo; GetBoundingBox AABB
      model.WorldPivot = CFrame.new(0, 0, 0)
      local cf, size = model:GetBoundingBox()
      record("bbox", cf.Position.X, size.X, size.Y)
      `,
      'pivot',
    );
    expect(records).toEqual([
      ['pivot-primary', 0, 1],
      ['moved', 10, 5, 14, 10],
      ['centroid', 1],
      ['idempotent', true, true, true, 10],
      ['rotated', true, true],
      ['part-pivot', 3, 1],
      // Pivot tersimpan (10,5,0); WorldPivot=(0,0,0) delta
      // (-10,-5,0): a (1,2,3)->(-9,-3,3), b (14,5,0)->(4,0,0);
      // bbox X -10..5 = 15 pusat -2.5, Y -4..1 = 5.
      ['bbox', -2.5, 15, 5],
    ]);
    expect(ctx.telemetry()).toEqual([]);
  });
});

describe('T11 Bindable + DescendantAdded', () => {
  it('BindableEvent Fire/Event, BindableFunction Invoke/OnInvoke', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local ev = Instance.new("BindableEvent", game.ServerScriptService)
      ev.Name = "DH_AddCoins"
      ev.Event:Connect(function(player, amount)
        record("event", amount)
      end)
      ev:Fire(nil, 3)
      local fn = Instance.new("BindableFunction", game.ServerScriptService)
      fn.OnInvoke = function(player, kind)
        return true, kind .. "-tier"
      end
      local ok, tier = fn:Invoke(nil, "rod")
      record("invoke", ok, tier, type(fn.OnInvoke))
      local bare = Instance.new("BindableFunction")
      record("invoke-bare", (pcall(function() return bare:Invoke() end)))
      `,
      'bindable',
    );
    expect(records).toEqual([
      ['event', 3],
      ['invoke', true, 'rod-tier', 'function'],
      ['invoke-bare', false],
    ]);
  });

  it('DescendantAdded/ChildAdded fire untuk subtree yang di-parent', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local rootFolder = Instance.new("Folder", workspace)
      rootFolder.Name = "Root"
      workspace.DescendantAdded:Connect(function(d)
        record("ws-desc", d.Name)
      end)
      rootFolder.ChildAdded:Connect(function(c)
        record("root-child", c.Name)
      end)
      rootFolder.DescendantAdded:Connect(function(d)
        record("root-desc", d.Name)
      end)
      local model = Instance.new("Model")
      model.Name = "Shelf"
      local part = Instance.new("Part", model)
      part.Name = "ShelfPart"
      model.Parent = rootFolder
      local loose = Instance.new("Part")
      loose.Name = "Loose"
      loose.Parent = rootFolder
      `,
      'descendant-added',
    );
    expect(records).toEqual([
      ['root-child', 'Shelf'],
      ['root-desc', 'Shelf'],
      ['ws-desc', 'Shelf'],
      ['root-desc', 'ShelfPart'],
      ['ws-desc', 'ShelfPart'],
      ['root-child', 'Loose'],
      ['root-desc', 'Loose'],
      ['ws-desc', 'Loose'],
    ]);
  });
});

describe('T11 Workspace:Raycast AABB', () => {
  it('hit part di bawah, Exclude/Include, CanQuery skip, miss nil', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local ground = Instance.new("Part", workspace)
      ground.Name = "Ground"
      ground.Size = Vector3.new(20, 1, 20)
      ground.CFrame = CFrame.new(50, 0, 0)
      ground.Material = Enum.Material.Grass
      local blocker = Instance.new("Part", workspace)
      blocker.Name = "Blocker"
      blocker.Size = Vector3.new(4, 1, 4)
      blocker.CFrame = CFrame.new(50, 5, 0)
      local ghost = Instance.new("Part", workspace)
      ghost.Name = "Ghost"
      ghost.Size = Vector3.new(4, 1, 4)
      ghost.CFrame = CFrame.new(50, 8, 0)
      ghost.CanQuery = false
      -- Tanpa params: Ghost CanQuery=false dilewati, Blocker kena.
      local hit = workspace:Raycast(Vector3.new(50, 300, 0),
        Vector3.new(0, -600, 0))
      record("hit", hit.Instance.Name, hit.Position.Y,
        hit.Normal.Y, hit.Distance, tostring(hit.Material))
      -- Exclude subtree Blocker (groundY berry): Ground kena.
      local params = RaycastParams.new()
      params.FilterType = Enum.RaycastFilterType.Exclude
      params.FilterDescendantsInstances = { blocker }
      local hit2 = workspace:Raycast(Vector3.new(50, 300, 0),
        Vector3.new(0, -600, 0), params)
      record("exclude", hit2.Instance.Name, hit2.Position.Y)
      -- Include hanya Ground.
      params.FilterType = Enum.RaycastFilterType.Include
      params.FilterDescendantsInstances = { ground }
      local hit3 = workspace:Raycast(Vector3.new(50, 300, 0),
        Vector3.new(0, -600, 0), params)
      record("include", hit3.Instance.Name, hit3.Position.Y)
      -- Jarak maksimum = |direction|: 10 stud tidak sampai Blocker.
      record("short", workspace:Raycast(Vector3.new(50, 300, 0),
        Vector3.new(0, -10, 0)))
      -- Di luar footprint: miss.
      record("miss", workspace:Raycast(Vector3.new(100, 300, 0),
        Vector3.new(0, -600, 0)))
      record("params-props", tostring(params.FilterType),
        params.IgnoreWater, params.CollisionGroup)
      -- slice24 RespectCanCollide memakai CanCollide
      -- sebagai pengganti CanQuery (Dot PR91): on skip iff
      -- CanCollide=false. Ghost collidable+CanQuery=false
      -- KENA saat on; Soft non-collidable+CanQuery=true
      -- DILEWATI saat on ke Blocker, kena saat off.
      local soft = Instance.new("Part", workspace)
      soft.Name = "Soft"
      soft.Size = Vector3.new(4, 1, 4)
      soft.CFrame = CFrame.new(50, 7, 0)
      soft.CanCollide = false
      local blocker2 = Instance.new("Part", workspace)
      blocker2.Name = "Blocker2"
      blocker2.Size = Vector3.new(4, 1, 4)
      blocker2.CFrame = CFrame.new(60, 5, 0)
      local softGhost = Instance.new("Part", workspace)
      softGhost.Name = "SoftGhost"
      softGhost.Size = Vector3.new(4, 1, 4)
      softGhost.CFrame = CFrame.new(60, 7, 0)
      softGhost.CanCollide = false
      softGhost.CanQuery = false
      local rp = RaycastParams.new()
      record("rcc-default", rp.RespectCanCollide,
        workspace:Raycast(Vector3.new(50, 300, 0),
          Vector3.new(0, -600, 0), rp).Instance.Name)
      rp.RespectCanCollide = true
      local hitRcc = workspace:Raycast(Vector3.new(50, 300, 0),
        Vector3.new(0, -600, 0), rp)
      record("rcc-on-collidable-noquery", hitRcc.Instance.Name,
        hitRcc.Position.Y)
      record("rcc-on-both-false",
        workspace:Raycast(Vector3.new(60, 300, 0),
          Vector3.new(0, -600, 0), rp).Instance.Name)
      ghost.CanCollide = false
      record("rcc-on-soft-skipped",
        workspace:Raycast(Vector3.new(50, 300, 0),
          Vector3.new(0, -600, 0), rp).Instance.Name)
      rp.RespectCanCollide = false
      record("rcc-off-again",
        workspace:Raycast(Vector3.new(50, 300, 0),
          Vector3.new(0, -600, 0), rp).Instance.Name)
      `,
      'raycast',
    );
    expect(records).toEqual([
      ['hit', 'Blocker', 5.5, 1, 294.5, 'Enum.Material.Plastic'],
      ['exclude', 'Ground', 0.5],
      ['include', 'Ground', 0.5],
      ['short', null],
      ['miss', null],
      ['params-props', 'Enum.RaycastFilterType.Include', false, 'Default'],
      ['rcc-default', false, 'Soft'],
      ['rcc-on-collidable-noquery', 'Ghost', 8.5],
      ['rcc-on-both-false', 'Blocker2'],
      ['rcc-on-soft-skipped', 'Blocker'],
      ['rcc-off-again', 'Soft'],
    ]);
    expect(ctx.telemetry()).toEqual([]);
  });
});

describe('T11 stub kosmetik + class baru', () => {
  it('Sound/ParticleEmitter/Beam/Attachment/UnequipTools/LocalTransparencyModifier', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local sound = Instance.new("Sound", workspace)
      sound.SoundId = "rbxasset://sounds/electronicpingshort.wav"
      record("sound-props", sound.IsLoaded, sound.TimeLength)
      sound:Play()
      record("sound-playing", sound.Playing)
      sound:Stop()
      record("sound-stopped", sound.Playing)
      local emitter = Instance.new("ParticleEmitter", workspace)
      emitter.Color = ColorSequence.new(Color3.fromRGB(255, 220, 80))
      emitter.Size = NumberSequence.new(0.55)
      emitter.Rate = 0
      emitter.Lifetime = NumberRange.new(0.8, 1.5)
      emitter.Speed = NumberRange.new(7, 13)
      emitter.SpreadAngle = Vector2.new(180, 180)
      emitter:Emit(60)
      record("emitter", emitter.Rate, emitter.Lifetime.Min,
        emitter.Speed.Max, emitter.SpreadAngle.X,
        emitter.Color.Keypoints[1].Value.R,
        emitter.Size.Keypoints[1].Value)
      local part = Instance.new("Part", workspace)
      part.CFrame = CFrame.new(10, 0, 0)
      local att = Instance.new("Attachment", part)
      att.Position = Vector3.new(0, 3, 0)
      record("att-world", att.WorldPosition.X, att.WorldPosition.Y)
      local beam = Instance.new("Beam", part)
      beam.Attachment0 = att
      beam.Attachment1 = att
      beam.Width0 = 0.6
      beam.Width1 = 0.6
      beam.Transparency = NumberSequence.new(0.25)
      beam.Color = ColorSequence.new({
        ColorSequenceKeypoint.new(0, Color3.fromRGB(80, 200, 235)),
        ColorSequenceKeypoint.new(1, Color3.fromRGB(250, 225, 130)),
      })
      beam.FaceCamera = true
      record("beam", beam.Width0, beam.FaceCamera,
        beam.Attachment1.WorldPosition.Y,
        #beam.Color.Keypoints, beam.Color.Keypoints[2].Time,
        beam.Transparency.Keypoints[1].Value)
      local player = game:GetService("Players"):GetPlayers()[1]
      local hum = player.Character:FindFirstChildOfClass("Humanoid")
      hum:UnequipTools()
      player:UnequipTools()
      part.LocalTransparencyModifier = 0.75
      record("ltm", part.LocalTransparencyModifier)
      local tool = Instance.new("Tool")
      tool.ToolTip = "Ikan Gurame"
      tool.CanBeDropped = false
      tool.Grip = CFrame.new(0, -0.1, -0.3)
      record("tool", tool.ToolTip, tool.CanBeDropped, tool.Grip.Position.Z)
      `,
      'cosmetic',
    );
    expect(records).toEqual([
      ['sound-props', false, 0],
      ['sound-playing', true],
      ['sound-stopped', false],
      ['emitter', 0, 0.8, 13, 180, 1, 0.55],
      ['att-world', 10, 3],
      ['beam', 0.6, true, 3, 2, 1, 0.25],
      ['ltm', 0.75],
      ['tool', 'Ikan Gurame', false, -0.3],
    ]);
    const telemetry = ctx.telemetry();
    expect(telemetry.filter((e) => e.tier === 3)).toEqual([]);
    expect(telemetry.map((e) => e.api)).toEqual(
      expect.arrayContaining(['Humanoid:UnequipTools']),
    );
    // Emit nyata sejak ADR-0049 dan Sound lokal sejak ADR-0051:
    // keduanya bukan lagi stub Tier 2.
    expect(telemetry.map((e) => e.api))
      .not.toContain('ParticleEmitter:Emit');
    expect(telemetry.map((e) => e.api)).not.toContain('Sound:Play');
    expect(telemetry.map((e) => e.api)).not.toContain('Sound:Stop');
    // LocalTransparencyModifier masuk dirty queue untuk renderer host.
    const dirty = await ctx.drainDirty();
    const partEntry = dirty.find((e) => e.changed.includes('LocalTransparencyModifier'));
    expect(partEntry).toBeDefined();
    expect(
      (partEntry?.props as Record<string, unknown>).LocalTransparencyModifier,
    ).toBe(0.75);
  });

  it('UIGradient/CanvasGroup/UIScale masuk snapshot GUI + AbsoluteSize', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local player = game:GetService("Players").LocalPlayer
      local gui = Instance.new("ScreenGui")
      gui.Name = "Hud"
      gui.IgnoreGuiInset = false
      gui.Parent = player:WaitForChild("PlayerGui")
      local frame = Instance.new("Frame", gui)
      frame.Name = "StartFrame"
      frame.Size = UDim2.new(1, 0, 1, 0)
      local grad = Instance.new("UIGradient", frame)
      grad.Name = "Grad"
      grad.Color = ColorSequence.new({
        ColorSequenceKeypoint.new(0, Color3.fromRGB(80, 200, 235)),
        ColorSequenceKeypoint.new(0.55, Color3.fromRGB(110, 215, 140)),
        ColorSequenceKeypoint.new(1, Color3.fromRGB(250, 225, 130)),
      })
      grad.Rotation = 90
      local group = Instance.new("CanvasGroup", gui)
      group.Name = "Group"
      group.Size = UDim2.new(0, 150, 0, 52)
      group.GroupTransparency = 0.25
      local label = Instance.new("TextLabel", group)
      label.Name = "Label"
      label.Text = "Desa"
      label.Font = Enum.Font.FredokaOne
      label.TextScaled = true
      label.TextStrokeTransparency = 0.55
      local scale = Instance.new("UIScale", label)
      scale.Name = "Scale"
      scale.Scale = 0.8
      record("absolute", frame.AbsoluteSize.X, frame.AbsoluteSize.Y,
        group.AbsoluteSize.X)
      frame:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
        record("absolute-changed", frame.AbsoluteSize.X)
      end)
      frame.Size = UDim2.new(0.5, 0, 1, 0)
      `,
      'gui-new-classes',
    );
    expect(records).toEqual([
      ['absolute', 1280, 720, 150],
      ['absolute-changed', 640],
    ]);
    const snapshot = await ctx.guiSnapshot();
    const grad = findNode(snapshot.screen, 'Grad');
    expect(grad?.className).toBe('UIGradient');
    expect(grad?.props.Rotation).toBe(90);
    const color = grad?.props.Color as { __t: string; v: number[] };
    expect(color.__t).toBe('ColorSequence');
    expect(color.v).toHaveLength(12);
    expect(color.v[0]).toBe(0);
    expect(color.v[4]).toBeCloseTo(0.55);
    const group = findNode(snapshot.screen, 'Group');
    expect(group?.className).toBe('CanvasGroup');
    expect(group?.props.GroupTransparency).toBe(0.25);
    expect(findNode(snapshot.screen, 'Label')?.props.Font).toEqual({
      __enum: 'FredokaOne',
    });
    const scale = findNode(snapshot.screen, 'Scale');
    expect(scale?.className).toBe('UIScale');
    expect(scale?.props.Scale).toBe(0.8);
    expect(ctx.telemetry()).toEqual([]);
  });

  it('UIScale mengalikan AbsoluteSize/Position parent+anak (slice36)', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local player = game:GetService("Players").LocalPlayer
      local gui = Instance.new("ScreenGui", player:WaitForChild("PlayerGui"))
      local frame = Instance.new("Frame", gui)
      frame.Size = UDim2.new(0, 200, 0, 100)
      frame.Position = UDim2.new(0, 100, 0, 50)
      frame.AnchorPoint = Vector2.new(0.5, 0.5)
      local scale = Instance.new("UIScale", frame)
      scale.Scale = 2
      local label = Instance.new("TextLabel", frame)
      label.Size = UDim2.new(0, 50, 0, 20)
      label.Position = UDim2.new(0, 10, 0, 10)
      label.Text = "abcd"
      label.TextSize = 10
      record("frame", frame.AbsoluteSize.X, frame.AbsoluteSize.Y,
        frame.AbsolutePosition.X, frame.AbsolutePosition.Y)
      record("label", label.AbsoluteSize.X, label.AbsoluteSize.Y,
        label.AbsolutePosition.X, label.AbsolutePosition.Y,
        label.TextBounds.X, label.TextBounds.Y)
      local inner = Instance.new("UIScale", label)
      inner.Scale = 0.5
      record("nested", label.AbsoluteSize.X, label.AbsoluteSize.Y)
      frame:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
        record("frame-resized", frame.AbsoluteSize.X)
      end)
      scale.Scale = 3
      record("after", frame.AbsoluteSize.X, label.AbsoluteSize.X)
      `,
      'uiscale-absolute',
    );
    expect(records).toEqual([
      ['frame', 400, 200, -100, -50],
      ['label', 100, 40, -80, -30, 48, 24],
      ['nested', 50, 20],
      ['frame-resized', 600],
      ['after', 600, 75],
    ]);
    expect(ctx.telemetry()).toEqual([]);
  });

  it('UIScale notifikasi turunan subtree + attach/detach/reparent (Dot PR103)', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local gui = Instance.new("ScreenGui",
        game:GetService("Players").LocalPlayer.PlayerGui)
      local frameA = Instance.new("Frame", gui)
      frameA.Size = UDim2.new(0, 200, 0, 100)
      local label = Instance.new("TextLabel", frameA)
      label.Size = UDim2.new(0, 50, 0, 20)
      label.Text = "abcd"
      label.TextSize = 10
      local inner = Instance.new("Frame", frameA)
      inner.Size = UDim2.new(0, 90, 0, 60)
      local deep = Instance.new("TextLabel", inner)
      deep.Size = UDim2.new(0, 50, 0, 20)
      deep.Text = "abcd"
      deep.TextSize = 10
      local scroll = Instance.new("ScrollingFrame", frameA)
      scroll.Size = UDim2.new(0, 100, 0, 50)
      scroll.CanvasSize = UDim2.new(0, 300, 0, 200)
      scroll.ScrollBarThickness = 0
      local list = Instance.new("UIListLayout", scroll)
      local item = Instance.new("Frame", scroll)
      item.Size = UDim2.new(0, 40, 0, 30)
      local scale = Instance.new("UIScale", frameA)
      scale.Scale = 2
      local n = {}
      local function watch(obj, prop, name)
        n[name] = 0
        obj:GetPropertyChangedSignal(prop):Connect(function()
          n[name] += 1
        end)
      end
      watch(label, "TextBounds", "labelBounds")
      watch(deep, "TextBounds", "deepBounds")
      watch(list, "AbsoluteContentSize", "content")
      watch(scroll, "AbsoluteCanvasSize", "canvas")
      watch(scroll, "AbsoluteWindowSize", "window")
      scale.Scale = 3
      record("derived", n.labelBounds, n.deepBounds, n.content,
        n.canvas, n.window, label.TextBounds.X, deep.TextBounds.Y,
        list.AbsoluteContentSize.X, list.AbsoluteContentSize.Y,
        scroll.AbsoluteCanvasSize.X, scroll.AbsoluteCanvasSize.Y,
        scroll.AbsoluteWindowSize.X, scroll.AbsoluteWindowSize.Y)
      -- Reparent asimetris: A 200x100 kehilangan skala 3,
      -- B 80x40 mendapatkannya; kedua subtree ternotifikasi.
      local frameB = Instance.new("Frame", gui)
      frameB.Size = UDim2.new(0, 80, 0, 40)
      frameB.Position = UDim2.new(0, 500, 0, 300)
      local labelB = Instance.new("TextLabel", frameB)
      labelB.Size = UDim2.new(0, 10, 0, 10)
      watch(frameA, "AbsoluteSize", "aSize")
      watch(label, "AbsoluteSize", "labelSize")
      watch(frameB, "AbsoluteSize", "bSize")
      watch(labelB, "AbsoluteSize", "labelBSize")
      watch(frameB, "AbsolutePosition", "bPos")
      watch(labelB, "AbsolutePosition", "labelBPos")
      labelB.Text = "abcd"
      labelB.TextSize = 10
      watch(labelB, "TextBounds", "labelBBounds")
      scale.Parent = frameB
      record("reparent", n.aSize, n.labelSize, n.bSize,
        n.labelBSize, n.bPos, n.labelBPos,
        frameA.AbsoluteSize.X, label.AbsoluteSize.X,
        frameB.AbsoluteSize.X, labelB.AbsoluteSize.X)
      -- Tepat satu event turunan per node+properti (Dot R2 P2):
      -- jalur generik sibling + jalur subtree UIScale tidak
      -- boleh mengirim TextBounds/Canvas/Content dua kali.
      record("reparentDerived", n.labelBounds, n.deepBounds,
        n.content, n.canvas, n.window, n.labelBBounds,
        label.TextBounds.X, labelB.TextBounds.X)
      scale.Parent = nil
      record("detach", n.aSize, n.bSize, n.labelBSize,
        frameB.AbsoluteSize.X, labelB.AbsoluteSize.X)
      record("detachDerived", n.labelBounds, n.content,
        n.canvas, n.labelBBounds, labelB.TextBounds.X)
      scale.Parent = frameA
      record("attach", n.aSize, n.labelSize, n.bSize,
        frameA.AbsoluteSize.X, label.AbsoluteSize.X,
        frameB.AbsoluteSize.X)
      record("attachDerived", n.labelBounds, n.deepBounds,
        n.content, n.canvas, n.window, n.labelBBounds,
        label.TextBounds.X)
      -- Destroy UIScale (Dot R3 P2): parent+child hidup
      -- ternotifikasi tepat sekali, nilai tanpa skala.
      scale:Destroy()
      record("destroyScale", n.aSize, n.labelSize,
        n.labelBounds, n.deepBounds, n.content, n.canvas,
        n.window, frameA.AbsoluteSize.X, label.AbsoluteSize.X,
        label.TextBounds.X)
      -- Subtree ikut hancur: callback tidak jalan sama sekali.
      local frameC = Instance.new("Frame", gui)
      frameC.Size = UDim2.new(0, 100, 0, 50)
      local labelC = Instance.new("TextLabel", frameC)
      labelC.Size = UDim2.new(0, 50, 0, 20)
      labelC.Text = "abcd"
      labelC.TextSize = 10
      local scaleC = Instance.new("UIScale", frameC)
      scaleC.Scale = 2
      watch(frameC, "AbsoluteSize", "cSize")
      watch(labelC, "AbsoluteSize", "labelCSize")
      watch(labelC, "TextBounds", "labelCBounds")
      frameC:Destroy()
      record("destroySubtree", n.cSize, n.labelCSize,
        n.labelCBounds)
      `,
      'uiscale-notify',
    );
    expect(records).toEqual([
      ['derived', 1, 1, 1, 1, 1, 72, 36, 120, 90, 900, 600, 300, 150],
      ['reparent', 1, 1, 1, 1, 1, 1, 200, 50, 240, 30],
      ['reparentDerived', 2, 2, 2, 2, 2, 1, 24, 72],
      ['detach', 1, 2, 2, 80, 10],
      ['detachDerived', 2, 2, 2, 2, 24],
      ['attach', 2, 2, 2, 600, 150, 80],
      ['attachDerived', 3, 3, 3, 3, 3, 2, 72],
      ['destroyScale', 3, 3, 4, 4, 4, 4, 4, 200, 50, 24],
      ['destroySubtree', 0, 0, 0],
    ]);
    expect(ctx.telemetry()).toEqual([]);
  });

  it('Destroy reentrant idempotent: satu destroy, liveCount benar, notify sekali (Dot PR103 R4)', async () => {
    const { ctx, records } = await makeContext('client');
    const baseline = (await ctx.snapshot()).liveInstances;
    await ctx.run(
      `
      local gui = Instance.new("ScreenGui",
        game:GetService("Players").LocalPlayer.PlayerGui)
      local frame = Instance.new("Frame", gui)
      frame.Size = UDim2.new(0, 200, 0, 100)
      local label = Instance.new("TextLabel", frame)
      label.Size = UDim2.new(0, 50, 0, 20)
      label.Text = "abcd"
      label.TextSize = 10
      local scale = Instance.new("UIScale", frame)
      scale.Scale = 2
      local n = { childRemoved = 0, aSize = 0, labelSize = 0,
        labelBounds = 0 }
      -- Callback di tengah destroy (ChildRemoved + notify
      -- turunan) memanggil Destroy lagi pada record yang
      -- sama: harus no-op, bukan destroy kedua.
      frame.ChildRemoved:Connect(function(child)
        if child == scale then
          n.childRemoved += 1
          scale:Destroy()
        end
      end)
      frame:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
        n.aSize += 1
        scale:Destroy()
      end)
      label:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
        n.labelSize += 1
      end)
      label:GetPropertyChangedSignal("TextBounds"):Connect(function()
        n.labelBounds += 1
      end)
      scale:Destroy()
      scale:Destroy()
      record("reentrantScale", n.childRemoved, n.aSize,
        n.labelSize, n.labelBounds, frame.AbsoluteSize.X,
        label.TextBounds.X, #frame:GetChildren())
      -- Parent reentrant: ChildRemoved child memanggil
      -- Destroy parent yang sedang in-flight; kaskade luar
      -- yang menyelesaikan, tepat satu ChildRemoved di gui.
      local frameP = Instance.new("Frame", gui)
      local labelP = Instance.new("TextLabel", frameP)
      local m = { guiRemoved = 0, childRemoved = 0 }
      gui.ChildRemoved:Connect(function(child)
        if child == frameP then m.guiRemoved += 1 end
      end)
      frameP.ChildRemoved:Connect(function(child)
        if child == labelP then
          m.childRemoved += 1
          frameP:Destroy()
          labelP:Destroy()
        end
      end)
      frameP:Destroy()
      frameP:Destroy()
      record("reentrantParent", m.guiRemoved, m.childRemoved,
        #gui:GetChildren())
      frame:Destroy()
      gui:Destroy()
      `,
      'destroy-reentrant',
    );
    expect(records).toEqual([
      ['reentrantScale', 1, 1, 1, 1, 200, 24, 1],
      ['reentrantParent', 1, 1, 1],
    ]);
    // Semua yang dibuat di tes ini sudah hancur: liveCount
    // kembali persis baseline (destroy ganda tidak boleh
    // mengurangi liveCount dua kali).
    expect((await ctx.snapshot()).liveInstances).toBe(baseline);
    expect(ctx.telemetry()).toEqual([]);
  });

  it('UIFlexItem grow/shrink/fill + ItemLineAlignment (slice37)', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local player = game:GetService("Players").LocalPlayer
      local gui = Instance.new("ScreenGui", player:WaitForChild("PlayerGui"))
      local function listFrame(w, h, dir)
        local frame = Instance.new("Frame", gui)
        frame.Size = UDim2.new(0, w, 0, h)
        local list = Instance.new("UIListLayout", frame)
        list.FillDirection = dir
        list.SortOrder = Enum.SortOrder.LayoutOrder
        return frame, list
      end
      local function item(frame, order, w, h, mode, grow, shrink)
        local f = Instance.new("Frame", frame)
        f.LayoutOrder = order
        f.Size = UDim2.new(0, w, 0, h)
        if mode ~= nil then
          local flex = Instance.new("UIFlexItem", f)
          flex.FlexMode = mode
          if grow ~= nil then flex.GrowRatio = grow end
          if shrink ~= nil then flex.ShrinkRatio = shrink end
          return f, flex
        end
        return f, nil
      end
      -- Nilai resmi Enum.UIFlexMode (Dot PR104 P2).
      record("enum", Enum.UIFlexMode.None.Value,
        Enum.UIFlexMode.Grow.Value, Enum.UIFlexMode.Shrink.Value,
        Enum.UIFlexMode.Fill.Value, Enum.UIFlexMode.Custom.Value)
      -- Custom: free 100 dibagi rasio authored 1:3 ->
      -- A 75, B 125, C tetap (Dot PR104 R2 P2: hanya
      -- Custom memakai GrowRatio/ShrinkRatio authored).
      local frame, list = listFrame(300, 100, Enum.FillDirection.Horizontal)
      local a, flexA = item(frame, 1, 50, 20, Enum.UIFlexMode.Custom, 1, 0)
      flexA.ItemLineAlignment = Enum.ItemLineAlignment.End
      local b = item(frame, 2, 50, 20, Enum.UIFlexMode.Custom, 3, 0)
      local c = item(frame, 3, 100, 20, nil)
      record("grow", a.AbsoluteSize.X, b.AbsoluteSize.X, c.AbsoluteSize.X,
        b.AbsolutePosition.X, c.AbsolutePosition.X, a.AbsolutePosition.Y,
        list.AbsoluteContentSize.X)
      -- Shrink resmi 0:1, rasio authored 3 vs 1 diabaikan:
      -- overflow 150, basis sama -> D/E 75.
      local frame2 = listFrame(200, 100, Enum.FillDirection.Horizontal)
      local d = item(frame2, 1, 150, 20, Enum.UIFlexMode.Shrink, nil, 3)
      local e = item(frame2, 2, 150, 20, Enum.UIFlexMode.Shrink, nil, 1)
      local f = item(frame2, 3, 50, 20, nil)
      record("shrink", d.AbsoluteSize.X, e.AbsoluteSize.X, f.AbsoluteSize.X,
        e.AbsolutePosition.X)
      -- Fill vertikal mengisi sisa; Custom shrink lantai 0.
      local frame3 = listFrame(100, 200, Enum.FillDirection.Vertical)
      local g = item(frame3, 1, 20, 50, Enum.UIFlexMode.Fill)
      local h = item(frame3, 2, 20, 50, nil)
      record("fill", g.AbsoluteSize.Y, h.AbsolutePosition.Y)
      local frame4 = listFrame(100, 100, Enum.FillDirection.Horizontal)
      local i1 = item(frame4, 1, 80, 20, Enum.UIFlexMode.Custom, 0, 1)
      local i2 = item(frame4, 2, 80, 20, nil)
      record("floor", i1.AbsoluteSize.X, i2.AbsolutePosition.X)
      -- Grow resmi 1:0 + Fill resmi 1:1: rasio authored
      -- diabaikan. Grow authored 3 vs 1, free 100 ->
      -- sama rata 100/100 (bukan 125/75).
      local frame5 = listFrame(300, 100, Enum.FillDirection.Horizontal)
      local j1 = item(frame5, 1, 50, 20, Enum.UIFlexMode.Grow, 3, 3)
      local j2 = item(frame5, 2, 50, 20, Enum.UIFlexMode.Grow, 1, 1)
      local j3 = item(frame5, 3, 100, 20, nil)
      record("growignore", j1.AbsoluteSize.X, j2.AbsoluteSize.X)
      -- Fill authored 3:3 vs Fill 1:1, free 100 -> 100/100.
      local frame6 = listFrame(300, 100, Enum.FillDirection.Horizontal)
      local k1 = item(frame6, 1, 50, 20, Enum.UIFlexMode.Fill, 3, 3)
      local k2 = item(frame6, 2, 50, 20, Enum.UIFlexMode.Fill, 1, 1)
      local k3 = item(frame6, 3, 100, 20, nil)
      record("fillignore", k1.AbsoluteSize.X, k2.AbsoluteSize.X)
      -- Ubah GrowRatio -> notifikasi AbsoluteSize turunan.
      local fired = 0
      a:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
        fired += 1
      end)
      flexA.GrowRatio = 3
      record("notify", fired, a.AbsoluteSize.X, b.AbsoluteSize.X)
      -- Nested sibling (Dot PR104 P2): TextLabel wrapped di
      -- dalam item sibling B; ubah GrowRatio A menggeser
      -- lebar B, listener TextBounds label tepat 1 event.
      local label = Instance.new("TextLabel", b)
      label.Size = UDim2.new(1, 0, 1, 0)
      label.Text = "hello world wrap"
      label.TextSize = 10
      label.TextWrapped = true
      local boundsFired, boundsBefore = 0, label.TextBounds.X
      local widthBefore = b.AbsoluteSize.X
      label:GetPropertyChangedSignal("TextBounds"):Connect(function()
        boundsFired += 1
      end)
      flexA.GrowRatio = 1
      record("nested", boundsFired, widthBefore, b.AbsoluteSize.X,
        boundsBefore, label.TextBounds.X)
      -- Detach flexA: A kembali 50, B grow penuh 150;
      -- sibling B ternotifikasi tepat sekali. Destroy flex
      -- B: B kembali 50, A ternotifikasi tepat sekali.
      local firedB = 0
      b:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
        firedB += 1
      end)
      flexA.Parent = nil
      record("detach", firedB, a.AbsoluteSize.X, b.AbsoluteSize.X)
      local flexB = b:FindFirstChildOfClass("UIFlexItem")
      fired = 0
      flexB:Destroy()
      record("destroy", fired, a.AbsoluteSize.X, b.AbsoluteSize.X)
      -- Wraps + shrink partisi sama measure/placement
      -- (Dot PR104 R3 P2): A authored 250 > limit 200
      -- shrink ke 200, B lebar 50 sudah wrap ke garis
      -- kedua dari partisi pra-flex (limit authored
      -- parent 200, bukan grandparent). Measure tidak
      -- boleh partisi ulang sesudah shrink:
      -- tinggi parent AutomaticSize Y = 2 garis = 40,
      -- B di y 20, bukan parent 20 dengan B di luar.
      local frame7, list7 = listFrame(200, 20,
        Enum.FillDirection.Horizontal)
      frame7.AutomaticSize = Enum.AutomaticSize.Y
      list7.Wraps = true
      local wa = item(frame7, 1, 250, 20, Enum.UIFlexMode.Shrink)
      local wb = item(frame7, 2, 50, 20, nil)
      record("wrapsshrink", wa.AbsoluteSize.X,
        frame7.AbsoluteSize.Y, wb.AbsolutePosition.X,
        wb.AbsolutePosition.Y)
      -- Clamped main axis (Dot PR104 R4 P2): parent
      -- authored 200 tapi UISizeConstraint MaxSize.X
      -- 150. Placement limit = 150 (ter-clamp), jadi
      -- A 120 + B 50 wrap: B garis kedua (0,20).
      -- Measure AutomaticSize harus memakai basis
      -- ter-clamp yang sama, bukan authored 200 (satu
      -- garis, tinggi 20, B di luar parent).
      local frame8, list8 = listFrame(200, 20,
        Enum.FillDirection.Horizontal)
      frame8.AutomaticSize = Enum.AutomaticSize.Y
      list8.Wraps = true
      local clamp8 = Instance.new("UISizeConstraint", frame8)
      clamp8.MaxSize = Vector2.new(150, 1000)
      local ca = item(frame8, 1, 120, 20, Enum.UIFlexMode.Shrink)
      local cb = item(frame8, 2, 50, 20, nil)
      record("wrapsclamp", frame8.AbsoluteSize.X,
        frame8.AbsoluteSize.Y, ca.AbsoluteSize.X,
        cb.AbsolutePosition.X, cb.AbsolutePosition.Y)
      -- Nested flex auto axis (new brief Rizky
      -- 2026-12-20): A authored 150 AutomaticSize Y
      -- berisi list Wraps 60+60 (satu garis, h 20
      -- pra-flex). Overflow outer 50 shrink A ke 100,
      -- inner wrap jadi 2 garis: A h final 40, tinggi
      -- parent AutomaticSize Y 40, inner kedua
      -- (0,20), B outer x 100. Measure silang harus
      -- dari lebar flex final, bukan authored 150.
      local frame9, list9 = listFrame(200, 20,
        Enum.FillDirection.Horizontal)
      frame9.AutomaticSize = Enum.AutomaticSize.Y
      local na = item(frame9, 1, 150, 20, Enum.UIFlexMode.Shrink)
      na.AutomaticSize = Enum.AutomaticSize.Y
      local nlist = Instance.new("UIListLayout", na)
      nlist.FillDirection = Enum.FillDirection.Horizontal
      nlist.SortOrder = Enum.SortOrder.LayoutOrder
      nlist.Wraps = true
      local n1 = item(na, 1, 60, 20, nil)
      local n2 = item(na, 2, 60, 20, nil)
      local nb = item(frame9, 2, 100, 20, nil)
      record("nestedflex", na.AbsoluteSize.X,
        na.AbsoluteSize.Y, frame9.AbsoluteSize.Y,
        n2.AbsolutePosition.X, n2.AbsolutePosition.Y,
        nb.AbsolutePosition.X, nb.AbsolutePosition.Y)
      -- Grow reclamp MaxSize (Dot newbrief R1 P2):
      -- parent 300, A 100 Grow cap MaxSize.X 120,
      -- B 50 Grow, C 50. Free 100 sama rata +50:
      -- A mentok 120, sisa 30 ke B -> B 130, C x 250.
      local frame10 = listFrame(300, 20,
        Enum.FillDirection.Horizontal)
      local ga = item(frame10, 1, 100, 20, Enum.UIFlexMode.Grow)
      local gcap = Instance.new("UISizeConstraint", ga)
      gcap.MaxSize = Vector2.new(120, 1000)
      local gb = item(frame10, 2, 50, 20, Enum.UIFlexMode.Grow)
      local gc = item(frame10, 3, 50, 20, nil)
      record("growcap", ga.AbsoluteSize.X, gb.AbsoluteSize.X,
        gc.AbsolutePosition.X)
      -- Nested Grow depth 10 (Dot newbrief R2 P2):
      -- measure silang sekali sesudah flex, bukan
      -- pra+pasca tiap level (eksponensial). Tiap level
      -- Grow AutoY + leaf 10: lebar menyusut 10/level
      -- dari 400, tinggi tetap 20 satu garis.
      local frame11, list11 = listFrame(400, 20,
        Enum.FillDirection.Horizontal)
      frame11.AutomaticSize = Enum.AutomaticSize.Y
      local parent11 = frame11
      local first11, last11 = nil, nil
      for depth = 1, 10 do
        local lvl = item(parent11, 1, 50, 20,
          Enum.UIFlexMode.Grow)
        lvl.AutomaticSize = Enum.AutomaticSize.Y
        local ll = Instance.new("UIListLayout", lvl)
        ll.FillDirection = Enum.FillDirection.Horizontal
        ll.SortOrder = Enum.SortOrder.LayoutOrder
        ll.Wraps = true
        item(lvl, 2, 10, 20, nil)
        if first11 == nil then first11 = lvl end
        last11 = lvl
        parent11 = lvl
      end
      record("deepgrow", first11.AbsoluteSize.X,
        first11.AbsoluteSize.Y, last11.AbsoluteSize.X,
        last11.AbsoluteSize.Y, frame11.AbsoluteSize.Y)
      -- Shrink lantai MinSize (slice38): parent 200,
      -- A 100 Shrink MinSize.X 80, B 100 Shrink, C 50.
      -- Overflow 50 bobot sama: A mentok lantai 80
      -- (cut 20), sisa 30 ke B -> B 70, C x 150.
      local frame12 = listFrame(200, 20,
        Enum.FillDirection.Horizontal)
      local sa = item(frame12, 1, 100, 20, Enum.UIFlexMode.Shrink)
      local smin = Instance.new("UISizeConstraint", sa)
      smin.MinSize = Vector2.new(80, 0)
      local sb = item(frame12, 2, 100, 20, Enum.UIFlexMode.Shrink)
      local sc = item(frame12, 3, 50, 20, nil)
      record("shrinkmin", sa.AbsoluteSize.X, sb.AbsoluteSize.X,
        sc.AbsolutePosition.X)
      -- UIFlexAlignment (slice39): nilai enum resmi +
      -- SpaceBetween/Around/Evenly, Fill main, Fill
      -- cross, notify tepat sekali.
      -- Pin resmi Dot PR106 R1: SpaceAround=2,
      -- SpaceBetween=3 (bukan tertukar).
      record("flexalign", Enum.UIFlexAlignment.None.Value,
        Enum.UIFlexAlignment.Fill.Value,
        Enum.UIFlexAlignment.SpaceAround.Value,
        Enum.UIFlexAlignment.SpaceBetween.Value,
        Enum.UIFlexAlignment.SpaceEvenly.Value)
      -- Counter privat harness: layout biasa tidak
      -- menulis attribute Instance apa pun.
      record("noattr",
        game:GetAttribute("__rbxlFlexMeasureVisits"),
        game:GetAttribute("__rbxlFlexRemeasureVisits"))
      local frame14, list14 = listFrame(300, 20,
        Enum.FillDirection.Horizontal)
      list14.HorizontalFlex = Enum.UIFlexAlignment.SpaceBetween
      local s1 = item(frame14, 1, 50, 20, nil)
      local s2 = item(frame14, 2, 50, 20, nil)
      local s3 = item(frame14, 3, 50, 20, nil)
      local notifyCount = 0
      s2:GetPropertyChangedSignal("AbsolutePosition")
        :Connect(function() notifyCount += 1 end)
      record("spacebetween", s1.AbsolutePosition.X,
        s2.AbsolutePosition.X, s3.AbsolutePosition.X)
      list14.HorizontalFlex = Enum.UIFlexAlignment.SpaceAround
      record("spacearound", s1.AbsolutePosition.X,
        s2.AbsolutePosition.X, s3.AbsolutePosition.X,
        notifyCount)
      list14.HorizontalFlex = Enum.UIFlexAlignment.SpaceEvenly
      record("spaceevenly",
        math.floor(s1.AbsolutePosition.X * 100) / 100,
        math.floor(s2.AbsolutePosition.X * 100) / 100,
        math.floor(s3.AbsolutePosition.X * 100) / 100)
      local frame15, list15 = listFrame(300, 100,
        Enum.FillDirection.Horizontal)
      list15.HorizontalFlex = Enum.UIFlexAlignment.Fill
      list15.VerticalFlex = Enum.UIFlexAlignment.Fill
      local f1 = item(frame15, 1, 50, 20, nil)
      local f2 = item(frame15, 2, 100, 20, nil)
      record("fillalign", f1.AbsoluteSize.X, f2.AbsoluteSize.X,
        f1.AbsoluteSize.Y, f2.AbsolutePosition.X,
        list15.AbsoluteContentSize.X)
      -- UITableLayout (slice40): sibling baris, anak sel;
      -- colW maks sekolom (70/80), rowH maks sebaris
      -- (30/25), Padding 10/5 -> total 160x60.
      record("tablemajor", Enum.TableMajorAxis.RowMajor.Value,
        Enum.TableMajorAxis.ColumnMajor.Value)
      local tframe = listFrame(300, 100,
        Enum.FillDirection.Vertical)
      local tlayout = Instance.new("UITableLayout", tframe)
      tlayout.SortOrder = Enum.SortOrder.LayoutOrder
      tlayout.Padding = UDim2.new(0, 10, 0, 5)
      local trow1 = item(tframe, 1, 10, 10, nil)
      local tc11 = item(trow1, 1, 50, 20, nil)
      local tc12 = item(trow1, 2, 80, 30, nil)
      local trow2 = item(tframe, 2, 10, 10, nil)
      local tc21 = item(trow2, 1, 70, 10, nil)
      local tc22 = item(trow2, 2, 40, 25, nil)
      local tNotify = 0
      tc12:GetPropertyChangedSignal("AbsolutePosition")
        :Connect(function() tNotify += 1 end)
      record("table", tc11.AbsoluteSize.X, tc11.AbsoluteSize.Y,
        tc12.AbsolutePosition.X, trow2.AbsolutePosition.Y,
        tc21.AbsoluteSize.Y, tlayout.AbsoluteContentSize.X,
        tlayout.AbsoluteContentSize.Y)
      -- FillEmptySpaceColumns: track sama rata mengisi
      -- 290 (300 - gap 10) walau authored 70/80 -> 145/145
      -- (Dot PR107 R1 P2 equal tracks).
      tlayout.FillEmptySpaceColumns = true
      record("tablefill", math.floor(tc11.AbsoluteSize.X),
        math.floor(tc12.AbsoluteSize.X), tNotify)
      -- ColumnMajor: sibling kolom, sel vertikal;
      -- colW 60/30 (sel 60 terlebar), rowH 40/20,
      -- total 90x60.
      local cframe = listFrame(300, 100,
        Enum.FillDirection.Vertical)
      local clayout = Instance.new("UITableLayout", cframe)
      clayout.SortOrder = Enum.SortOrder.LayoutOrder
      clayout.MajorAxis = Enum.TableMajorAxis.ColumnMajor
      local ccol1 = item(cframe, 1, 10, 10, nil)
      local cc11 = item(ccol1, 1, 50, 20, nil)
      local cc12 = item(ccol1, 2, 60, 10, nil)
      local ccol2 = item(cframe, 2, 10, 10, nil)
      local cc21 = item(ccol2, 1, 30, 40, nil)
      local cc22 = item(ccol2, 2, 20, 20, nil)
      record("tablecol", ccol2.AbsolutePosition.X,
        cc12.AbsolutePosition.Y, cc12.AbsoluteSize.X,
        cc12.AbsoluteSize.Y, clayout.AbsoluteContentSize.X,
        clayout.AbsoluteContentSize.Y)
      -- Fill + floor MinSize sebelum origin: frame 200,
      -- jatah sama 100, kolom1 floor 160 dikunci,
      -- kolom2 sisa 40, origin kolom2 x=160.
      local fframe = listFrame(200, 100,
        Enum.FillDirection.Vertical)
      local flayout = Instance.new("UITableLayout", fframe)
      flayout.SortOrder = Enum.SortOrder.LayoutOrder
      flayout.FillEmptySpaceColumns = true
      local frow = item(fframe, 1, 10, 10, nil)
      local fc1 = item(frow, 1, 50, 20, nil)
      local fcon = Instance.new("UISizeConstraint", fc1)
      fcon.MinSize = Vector2.new(160, 0)
      local fc2 = item(frow, 2, 50, 20, nil)
      record("tablefloor", fc1.AbsoluteSize.X,
        fc2.AbsoluteSize.X, fc2.AbsolutePosition.X,
        flayout.AbsoluteContentSize.X)
      -- Overflow: floor 160+80 > 200, track tetap floor,
      -- origin kolom2 sesudah 160, content 240.
      local fcon2 = Instance.new("UISizeConstraint", fc2)
      fcon2.MinSize = Vector2.new(80, 0)
      record("tableoverflow", fc1.AbsoluteSize.X,
        fc2.AbsoluteSize.X, fc2.AbsolutePosition.X,
        flayout.AbsoluteContentSize.X)
      -- Padding negatif signed dipertahankan (P3):
      -- sel 50/50 gap -10 -> x kedua 40; baris h20
      -- gapY -5 -> baris2 y=15.
      local nframe = listFrame(300, 100,
        Enum.FillDirection.Vertical)
      local nlayout = Instance.new("UITableLayout", nframe)
      nlayout.SortOrder = Enum.SortOrder.LayoutOrder
      nlayout.Padding = UDim2.new(0, -10, 0, -5)
      local nrow1 = item(nframe, 1, 10, 10, nil)
      local nc1 = item(nrow1, 1, 50, 20, nil)
      local nc2 = item(nrow1, 2, 50, 20, nil)
      local nrow2 = item(nframe, 2, 10, 10, nil)
      local nc3 = item(nrow2, 1, 50, 20, nil)
      record("tablenegpad", nc2.AbsolutePosition.X,
        nrow2.AbsolutePosition.Y,
        nlayout.AbsoluteContentSize.X,
        nlayout.AbsoluteContentSize.Y)
      -- Dot PR107 R2 P2: padding negatif + track tidak
      -- sama = AbsoluteContentSize/parent extent
      -- aktual (bounding), bukan sum+gap. Kolom
      -- 100/20 gap -30 -> x 0/70 edge 100/90 lebar
      -- 100 (lama 90); baris 80/10 gap -50 -> y 0/30
      -- edge 80/40 tinggi 80 (lama 40).
      local uframe = listFrame(300, 100,
        Enum.FillDirection.Vertical)
      uframe.AutomaticSize = Enum.AutomaticSize.XY
      local ulayout = Instance.new("UITableLayout", uframe)
      ulayout.SortOrder = Enum.SortOrder.LayoutOrder
      ulayout.Padding = UDim2.new(0, -30, 0, -50)
      local urow1 = item(uframe, 1, 10, 10, nil)
      local uc1 = item(urow1, 1, 100, 80, nil)
      local uc2 = item(urow1, 2, 20, 10, nil)
      local urow2 = item(uframe, 2, 10, 10, nil)
      local uc3 = item(urow2, 1, 10, 10, nil)
      local uc4 = item(urow2, 2, 10, 10, nil)
      record("tablenegunequal", uc2.AbsolutePosition.X,
        urow2.AbsolutePosition.Y,
        ulayout.AbsoluteContentSize.X,
        ulayout.AbsoluteContentSize.Y,
        uframe.AbsoluteSize.X, uframe.AbsoluteSize.Y)
      -- Terbalik: kolom 20/100 gap -50 start mentah
      -- 0/-30, baris 10/80 gap -50 start 0/-40;
      -- bounding 100x80, posisi dinormalisasi
      -- offset +30/+40 mulai di origin parent.
      local vframe = listFrame(300, 100,
        Enum.FillDirection.Vertical)
      vframe.AutomaticSize = Enum.AutomaticSize.XY
      local vlayout = Instance.new("UITableLayout", vframe)
      vlayout.SortOrder = Enum.SortOrder.LayoutOrder
      vlayout.Padding = UDim2.new(0, -50, 0, -50)
      local vrow1 = item(vframe, 1, 10, 10, nil)
      local vc1 = item(vrow1, 1, 20, 10, nil)
      local vc2 = item(vrow1, 2, 100, 10, nil)
      local vrow2 = item(vframe, 2, 10, 10, nil)
      local vc3 = item(vrow2, 1, 10, 80, nil)
      local vc4 = item(vrow2, 2, 10, 10, nil)
      record("tablenegreverse", vc1.AbsolutePosition.X,
        vc2.AbsolutePosition.X, vrow1.AbsolutePosition.Y,
        vrow2.AbsolutePosition.Y,
        vlayout.AbsoluteContentSize.X,
        vlayout.AbsoluteContentSize.Y,
        vframe.AbsoluteSize.X, vframe.AbsoluteSize.Y)
      -- ColumnMajor cermin: kolom 20/100, baris
      -- 10/80, gap -50/-50 -> bounding sama 100x80,
      -- kolom x 30/0, sel baris y 40/0.
      local wframe = listFrame(300, 100,
        Enum.FillDirection.Vertical)
      local wlayout = Instance.new("UITableLayout", wframe)
      wlayout.SortOrder = Enum.SortOrder.LayoutOrder
      wlayout.MajorAxis = Enum.TableMajorAxis.ColumnMajor
      wlayout.Padding = UDim2.new(0, -50, 0, -50)
      local wcol1 = item(wframe, 1, 10, 10, nil)
      local wc1 = item(wcol1, 1, 20, 10, nil)
      local wc2 = item(wcol1, 2, 10, 80, nil)
      local wcol2 = item(wframe, 2, 10, 10, nil)
      local wc3 = item(wcol2, 1, 100, 10, nil)
      local wc4 = item(wcol2, 2, 10, 10, nil)
      record("tablenegcolmajor", wcol1.AbsolutePosition.X,
        wcol2.AbsolutePosition.X, wc1.AbsolutePosition.Y,
        wc2.AbsolutePosition.Y,
        wlayout.AbsoluteContentSize.X,
        wlayout.AbsoluteContentSize.Y)
      -- P3 Dot PR107: baris kosong sebelum baris
      -- h20, Padding gapY=12: track kosong tinggi 0
      -- tapi gap tetap dihitung -> baris2 y=12,
      -- AbsoluteContentSize 50x32.
      local eframe = listFrame(300, 100,
        Enum.FillDirection.Vertical)
      local elayout = Instance.new("UITableLayout", eframe)
      elayout.SortOrder = Enum.SortOrder.LayoutOrder
      elayout.Padding = UDim2.new(0, 0, 0, 12)
      local erow1 = item(eframe, 1, 10, 10, nil)
      local erow2 = item(eframe, 2, 10, 10, nil)
      local ec1 = item(erow2, 1, 50, 20, nil)
      record("tableemptyrow", erow1.AbsoluteSize.Y,
        erow2.AbsolutePosition.Y,
        elayout.AbsoluteContentSize.X,
        elayout.AbsoluteContentSize.Y)
      -- UIPageLayout (slice41): 3 halaman container
      -- 200x100 Padding 10; halaman full-size container
      -- (authored 50x50/posisi diabaikan), aktif di
      -- origin, lain x=210/420, content 620x100.
      local pframe = Instance.new("Frame", gui)
      pframe.Size = UDim2.new(0, 200, 0, 100)
      local play = Instance.new("UIPageLayout", pframe)
      record("pagedefaults", play.Animated, play.Circular,
        play.FillDirection.Name, play.Padding.Offset,
        play.TweenTime, play.CurrentPage,
        play.SortOrder.Name)
      play.Padding = UDim.new(0, 10)
      local p1 = item(pframe, 1, 50, 50, nil)
      p1.Name = "Page1"
      local p2 = item(pframe, 2, 50, 50, nil)
      p2.Name = "Page2"
      local p2label = Instance.new("TextLabel", p2)
      p2label.Size = UDim2.new(0, 40, 0, 20)
      local p3 = item(pframe, 3, 50, 50, nil)
      p3.Name = "Page3"
      record("pageinit", play.CurrentPage == p1,
        p1.AbsolutePosition.X, p2.AbsolutePosition.X,
        p3.AbsolutePosition.X, p1.AbsoluteSize.X,
        p1.AbsoluteSize.Y, play.AbsoluteContentSize.X,
        play.AbsoluteContentSize.Y)
      local pageEvents = {}
      play.PageLeave:Connect(function(page)
        table.insert(pageEvents, "leave:" .. page.Name)
      end)
      play.PageEnter:Connect(function(page)
        table.insert(pageEvents, "enter:" .. page.Name)
      end)
      play.Stopped:Connect(function(page)
        table.insert(pageEvents, "stopped:" .. page.Name)
      end)
      local pNotify, p2Notify = 0, 0
      p1:GetPropertyChangedSignal("AbsolutePosition")
        :Connect(function() pNotify += 1 end)
      p2label:GetPropertyChangedSignal("AbsolutePosition")
        :Connect(function() p2Notify += 1 end)
      play:Next()
      record("pagenext", play.CurrentPage == p2,
        p1.AbsolutePosition.X, p2.AbsolutePosition.X,
        p3.AbsolutePosition.X, pNotify, p2Notify,
        table.concat(pageEvents, ","))
      play:Previous()
      play:Previous()
      record("pageprevclamp", play.CurrentPage == p1,
        p1.AbsolutePosition.X, #pageEvents)
      -- JumpToIndex 0-based; Next mentok ujung clamp,
      -- Circular wrap ke pertama, Previous wrap balik.
      play:JumpToIndex(2)
      play:Next()
      record("pageendclamp", play.CurrentPage == p3,
        p3.AbsolutePosition.X, p1.AbsolutePosition.X)
      play.Circular = true
      play:Next()
      record("pagewrapnext", play.CurrentPage == p1,
        p1.AbsolutePosition.X, p3.AbsolutePosition.X)
      play:Previous()
      record("pagewrapprev", play.CurrentPage == p3,
        p3.AbsolutePosition.X)
      play.Circular = false
      -- JumpToIndex di luar rentang wrap modulo:
      -- 4 % 3 = 1 -> Page2, -1 -> Page3.
      play:JumpToIndex(4)
      local jumpMod = play.CurrentPage == p2
      play:JumpToIndex(-1)
      record("pagejumpindex", jumpMod,
        play.CurrentPage == p3)
      play:JumpTo(p1)
      play:JumpTo(eframe)
      play:JumpTo(nil)
      record("pagejumpinvalid", play.CurrentPage == p1,
        p1.AbsolutePosition.X)
      -- Vertical: y 0/110/220, content 200x320.
      play.FillDirection = Enum.FillDirection.Vertical
      record("pagevertical", p1.AbsolutePosition.Y,
        p2.AbsolutePosition.Y, p3.AbsolutePosition.Y,
        p2.AbsolutePosition.X,
        play.AbsoluteContentSize.X,
        play.AbsoluteContentSize.Y)
      -- CurrentPage read-only script.
      local writeOk = pcall(function()
        play.CurrentPage = p2
      end)
      record("pagereadonly", writeOk,
        play.CurrentPage == p1)
      -- Destroy halaman aktif: CurrentPage betulkan ke
      -- halaman pertama tersisa, sibling ternotifikasi
      -- Absolute tepat sekali.
      play:JumpTo(p2)
      local p3Notify = 0
      p3:GetPropertyChangedSignal("AbsolutePosition")
        :Connect(function() p3Notify += 1 end)
      p2:Destroy()
      record("pagedestroy", play.CurrentPage == p1,
        p3.AbsolutePosition.Y, p3Notify,
        play.AbsoluteContentSize.Y)
      -- Detach layout: halaman kembali authored,
      -- CurrentPage nil; reattach: halaman pertama.
      play.Parent = nil
      local detached = { p1.AbsoluteSize.X, play.CurrentPage }
      play.Parent = pframe
      record("pagedetach", detached[1], detached[2],
        play.CurrentPage == p1, p1.AbsoluteSize.X,
        p1.AbsoluteSize.Y)
      -- Sibling Visible (Dot PR109 P3): flex Fill
      -- sibling+pager 200/200; hide sibling -> pager
      -- 400, CanvasPosition halaman2 210->410 signal
      -- tepat sekali; show lagi -> 210 sekali.
      local sroot = Instance.new("Frame", gui)
      sroot.Size = UDim2.new(0, 400, 0, 100)
      local slist = Instance.new("UIListLayout", sroot)
      slist.FillDirection = Enum.FillDirection.Horizontal
      slist.HorizontalFlex = Enum.UIFlexAlignment.Fill
      slist.SortOrder = Enum.SortOrder.LayoutOrder
      local sib = item(sroot, 1, 100, 100, nil)
      local pager = Instance.new("ScrollingFrame", sroot)
      pager.LayoutOrder = 2
      pager.Size = UDim2.new(0, 100, 0, 100)
      local spage = Instance.new("UIPageLayout", pager)
      spage.Padding = UDim.new(0, 10)
      local sp1 = item(pager, 1, 50, 50, nil)
      local sp2 = item(pager, 2, 50, 50, nil)
      spage:JumpToIndex(1)
      local canvasSignals = 0
      pager:GetPropertyChangedSignal("CanvasPosition")
        :Connect(function() canvasSignals += 1 end)
      local beforeW = pager.AbsoluteSize.X
      local beforeC = pager.CanvasPosition.X
      sib.Visible = false
      record("pagesiblinghide", beforeW, beforeC,
        pager.AbsoluteSize.X, pager.CanvasPosition.X,
        canvasSignals, sp2.AbsolutePosition.X)
      sib.Visible = true
      record("pagesiblingshow", pager.AbsoluteSize.X,
        pager.CanvasPosition.X, canvasSignals)
      -- SizeConstraint pager (Dot PR126 R1 adjacent):
      -- parent 400x200, pager Size scale .25/.5 XY =
      -- 100x100, halaman2 CanvasPosition 110; switch
      -- RelativeYY lebar basis tinggi = 50, offset
      -- derive ulang 60 + signal sekali. Ancestor
      -- sizing sama: bungkus scale .5/.5 XY 200x100
      -- -> XX 200x200, pager scale .5/.5 ikut 100->100
      -- lebar tetap, tinggi window 50->100.
      local croot = Instance.new("Frame", gui)
      croot.Size = UDim2.new(0, 400, 0, 200)
      local cpager = Instance.new("ScrollingFrame", croot)
      cpager.Size = UDim2.new(0.25, 0, 0.5, 0)
      local cpage = Instance.new("UIPageLayout", cpager)
      cpage.Padding = UDim.new(0, 10)
      item(cpager, 1, 50, 50, nil)
      item(cpager, 2, 50, 50, nil)
      cpage:JumpToIndex(1)
      local cSignals = 0
      cpager:GetPropertyChangedSignal("CanvasPosition")
        :Connect(function() cSignals += 1 end)
      local cBeforeW = cpager.AbsoluteSize.X
      local cBeforeC = cpager.CanvasPosition.X
      cpager.SizeConstraint = Enum.SizeConstraint.RelativeYY
      record("pageconstraint", cBeforeW, cBeforeC,
        cpager.AbsoluteSize.X, cpager.CanvasPosition.X,
        cSignals)
      local aroot = Instance.new("Frame", gui)
      aroot.Size = UDim2.new(0, 400, 0, 200)
      local awrap = Instance.new("Frame", aroot)
      awrap.Size = UDim2.new(0.5, 0, 0.5, 0)
      local apager = Instance.new("ScrollingFrame", awrap)
      apager.Size = UDim2.new(0.5, 0, 0.5, 0)
      local apage = Instance.new("UIPageLayout", apager)
      apage.Padding = UDim.new(0, 10)
      item(apager, 1, 50, 50, nil)
      item(apager, 2, 50, 50, nil)
      apage:JumpToIndex(1)
      local aSignals = 0
      apager:GetPropertyChangedSignal("CanvasPosition")
        :Connect(function() aSignals += 1 end)
      local aBeforeW = apager.AbsoluteSize.X
      local aBeforeC = apager.CanvasPosition.X
      awrap.SizeConstraint = Enum.SizeConstraint.RelativeYY
      record("pageconstraintancestor", aBeforeW, aBeforeC,
        apager.AbsoluteSize.X, apager.CanvasPosition.X,
        aSignals)
      `,
      'uiflexitem',
    );
    expect(records).toEqual([
      ['enum', 0, 1, 2, 3, 4],
      ['grow', 75, 125, 100, 75, 200, 80, 300],
      ['shrink', 75, 75, 50, 75],
      ['fill', 150, 150],
      ['floor', 20, 20],
      ['growignore', 100, 100],
      ['fillignore', 100, 100],
      ['notify', 1, 100, 100],
      ['nested', 1, 100, 125, 93, 93],
      ['detach', 1, 50, 150],
      ['destroy', 1, 50, 50],
      ['wrapsshrink', 200, 40, 0, 20],
      ['wrapsclamp', 150, 40, 120, 0, 20],
      ['nestedflex', 100, 40, 40, 0, 20, 100, 0],
      ['growcap', 120, 130, 250],
      ['deepgrow', 400, 20, 310, 20, 20],
      ['shrinkmin', 80, 70, 150],
      ['flexalign', 0, 1, 2, 3, 4],
      ['noattr', null, null],
      ['spacebetween', 0, 125, 250],
      ['spacearound', 25, 125, 225, 1],
      ['spaceevenly', 37.5, 125, 212.5],
      ['fillalign', 125, 175, 100, 125, 300],
      ['tablemajor', 0, 1],
      ['table', 70, 30, 80, 35, 25, 160, 60],
      ['tablefill', 145, 145, 1],
      ['tablecol', 60, 40, 60, 20, 90, 60],
      ['tablefloor', 160, 40, 160, 200],
      ['tableoverflow', 160, 80, 160, 240],
      ['tablenegpad', 40, 15, 90, 35],
      ['tablenegunequal', 70, 30, 100, 80, 100, 80],
      ['tablenegreverse', 30, 0, 40, 0, 100, 80, 100, 80],
      ['tablenegcolmajor', 30, 0, 40, 0, 100, 80],
      ['tableemptyrow', 0, 12, 50, 32],
      ['pagedefaults', true, false, 'Horizontal', 0, 1,
        null, 'LayoutOrder'],
      ['pageinit', true, 0, 210, 420, 200, 100, 620, 100],
      ['pagenext', true, -210, 0, 210, 1, 1,
        'leave:Page1,enter:Page2,stopped:Page2'],
      ['pageprevclamp', true, 0, 6],
      ['pageendclamp', true, 0, -420],
      ['pagewrapnext', true, 0, 420],
      ['pagewrapprev', true, 0],
      ['pagejumpindex', true, true],
      ['pagejumpinvalid', true, 0],
      ['pagevertical', 0, 110, 220, 0, 200, 320],
      ['pagereadonly', false, true],
      ['pagedestroy', true, 110, 1, 210],
      ['pagedetach', 50, null, true, 200, 100],
      ['pagesiblinghide', 200, 210, 400, 410, 1, 0],
      ['pagesiblingshow', 200, 210, 2],
      ['pageconstraint', 100, 110, 50, 60, 1],
      ['pageconstraintancestor', 100, 110, 50, 60, 1],
    ]);
    // Bound traversal (P3 + Dot PR106 R1): counter
    // privat harness via dispatch, reset per run.
    // deepGrow eksplisit + implicit Fill (tanpa
    // UIFlexItem, HorizontalFlex=Fill) depth 24:
    // geometri sama, kunjungan kuadratik bukan 2^24,
    // di measure (contentSize) dan placement (box).
    const deepScript = (implicit: boolean) => `
      local player = game:GetService("Players").LocalPlayer
      local gui = Instance.new("ScreenGui",
        player:WaitForChild("PlayerGui"))
      local frame = Instance.new("Frame", gui)
      frame.Size = UDim2.new(0, 500, 0, 20)
      frame.AutomaticSize = Enum.AutomaticSize.Y
      local fl = Instance.new("UIListLayout", frame)
      fl.FillDirection = Enum.FillDirection.Horizontal
      fl.SortOrder = Enum.SortOrder.LayoutOrder
      ${implicit
        ? 'fl.HorizontalFlex = Enum.UIFlexAlignment.Fill'
        : ''}
      local parent, first, last = frame, nil, nil
      for depth = 1, 24 do
        local lvl = Instance.new("Frame", parent)
        lvl.LayoutOrder = 1
        lvl.Size = UDim2.new(0, 50, 0, 20)
        lvl.AutomaticSize = Enum.AutomaticSize.Y
        ${implicit ? '' : `
        local flex = Instance.new("UIFlexItem", lvl)
        flex.FlexMode = Enum.UIFlexMode.Grow`}
        local ll = Instance.new("UIListLayout", lvl)
        ll.FillDirection = Enum.FillDirection.Horizontal
        ll.SortOrder = Enum.SortOrder.LayoutOrder
        ll.Wraps = true
        ${implicit
          ? 'll.HorizontalFlex = Enum.UIFlexAlignment.Fill'
          : ''}
        local leaf = Instance.new("Frame", lvl)
        leaf.LayoutOrder = 2
        leaf.Size = UDim2.new(0, 10, 0, 20)
        ${implicit ? `
        local leafFlex = Instance.new("UIFlexItem", leaf)
        leafFlex.FlexMode = Enum.UIFlexMode.None` : ''}
        if first == nil then first = lvl end
        last, parent = lvl, lvl
      end
      record(${implicit ? '"deepfill24"' : '"deepgrow24"'},
        first.AbsoluteSize.X, first.AbsoluteSize.Y,
        last.AbsoluteSize.X, last.AbsoluteSize.Y,
        frame.AbsoluteSize.Y)
    `;
    for (const implicit of [false, true]) {
      await ctx.flexStats(true);
      await ctx.run(deepScript(implicit), 'uiflexdeep');
      const stats = await ctx.flexStats();
      expect(stats.measure).toBeGreaterThan(0);
      expect(stats.measure).toBeLessThanOrEqual(2 * 24 * 24 + 128);
      // P3 Dot PR106 R2: remeasure positif juga dipin
      // (bukan hanya ceiling) di kedua fixture.
      expect(stats.remeasure).toBeGreaterThan(0);
      expect(stats.remeasure).toBeLessThanOrEqual(2 * 24 * 24 + 128);
    }
    expect(records.slice(-2)).toEqual([
      ['deepgrow24', 500, 20, 270, 20, 20],
      ['deepfill24', 500, 20, 270, 20, 20],
    ]);
    const snapshot = await ctx.guiSnapshot();
    const flexNodes: unknown[] = [];
    const walk = (node: { className: string; props: unknown;
      children: unknown[] }): void => {
      if (node.className === 'UIFlexItem') flexNodes.push(node.props);
      for (const child of node.children as typeof node[]) walk(child);
    };
    for (const root of snapshot.screen) walk(root as never);
    expect(flexNodes.length).toBeGreaterThan(0);
    expect(flexNodes).toContainEqual(expect.objectContaining({
      FlexMode: { __enum: 'Shrink' }, ShrinkRatio: 1,
    }));
    expect(ctx.telemetry()).toEqual([]);
  });

  it('stdlib Luau: os.clock/math/string/table tersedia untuk script Desa', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      record("os", type(os), type(os and os.clock),
        os and type(os.clock()) or "none")
      record("math", math.clamp(5, 0, 3), math.floor(1.9))
      record("string", string.format("%s %.1f", "ikan", 1.25),
        string.sub("Desa", 1, 2))
      local t = { 3, 1, 2 }
      table.sort(t)
      record("table", t[1], t[3], table.concat(t, ","))
      record("typeof", typeof(Vector3.new()), type(task), type(coroutine))
      `,
      'stdlib',
    );
    expect(records[0]).toEqual(['os', 'table', 'function', 'number']);
    expect(records.slice(1)).toEqual([
      ['math', 3, 1],
      ['string', 'ikan 1.2', 'De'],
      ['table', 1, 3, '1,2,3'],
      // typeof datatype = 'table' (keterbatasan luau-web, ADR-0007).
      ['typeof', 'table', 'table', 'table'],
    ]);
  });
});

describe('T11 regresi E2E Desa', () => {
  it('CFrame +/- Vector3 dan Color3 equality tidak error', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(
      `
      local cf = CFrame.new(10, 5, -2) + Vector3.new(1, 2, 3)
      record("cf-add", cf.Position.X, cf.Position.Y, cf.Position.Z)
      local back = cf - Vector3.new(1, 2, 3)
      record("cf-sub", back.Position.X, back.Position.Y, back.Position.Z)
      local swapped = Vector3.new(0, 1, 0) + CFrame.new(1, 1, 1)
      record("vec-add-cf", swapped.Position.Y)
      record("color-eq",
        Color3.fromRGB(255, 0, 0) == Color3.fromRGB(255, 0, 0),
        Color3.fromRGB(255, 0, 0) == Color3.fromRGB(0, 255, 0))
      `,
      'cf-arith',
    );
    expect(records).toEqual([
      ['cf-add', 11, 7, 1],
      ['cf-sub', 10, 5, -2],
      ['vec-add-cf', 2],
      ['color-eq', true, false],
    ]);
  });
});

describe('Gate71 Desa HUD di RoPlay', () => {
  it('GuiService:GetGuiInset + ScreenInsets + ViewportSize signal', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local gs = game:GetService("GuiService")
      local tl, br = gs:GetGuiInset()
      record("inset", tl.X, tl.Y, br.X, br.Y)
      local gui = Instance.new("ScreenGui")
      record("insets-default", gui.ScreenInsets == Enum.ScreenInsets.CoreUISafeInsets)
      local function pair(tag)
        record(tag, gui.IgnoreGuiInset,
          gui.ScreenInsets == Enum.ScreenInsets.DeviceSafeInsets,
          gui.ScreenInsets == Enum.ScreenInsets.CoreUISafeInsets)
      end
      gui:GetPropertyChangedSignal("ScreenInsets"):Connect(function() pair("notify-insets") end)
      gui:GetPropertyChangedSignal("IgnoreGuiInset"):Connect(function() pair("notify-ignore") end)
      gui.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets
      record("insets-set", gui.ScreenInsets == Enum.ScreenInsets.DeviceSafeInsets,
        gui.IgnoreGuiInset)
      gui.IgnoreGuiInset = false
      record("insets-coupled", gui.ScreenInsets == Enum.ScreenInsets.CoreUISafeInsets)
      record("scrolldir", Enum.ScrollingDirection.X.Value,
        Enum.ScrollingDirection.Y.Value, Enum.ScrollingDirection.XY.Value)
      local cam = workspace.CurrentCamera
      cam:GetPropertyChangedSignal("ViewportSize"):Connect(function()
        record("vp-resized", cam.ViewportSize.X, cam.ViewportSize.Y)
      end)
      record("vp-signal", type(cam.ViewportSize.X))
      `,
      'gate71-hud',
    );
    expect(records).toEqual([
      ['inset', 0, 0, 0, 0],
      ['insets-default', true],
      ['notify-insets', true, true, false],
      ['notify-ignore', true, true, false],
      ['insets-set', true, true],
      ['notify-ignore', false, false, true],
      ['notify-insets', false, false, true],
      ['insets-coupled', true],
      ['scrolldir', 1, 2, 4],
      ['vp-signal', 'number'],
    ]);
    const beforeResize = records.length;
    await ctx.setGuiViewport(800, 400);
    await ctx.step(1 / 60);
    expect(records.slice(beforeResize)).toEqual([
      ['vp-resized', 800, 400],
    ]);
    const beforeSame = records.length;
    await ctx.setGuiViewport(800, 400);
    await ctx.step(1 / 60);
    expect(records.slice(beforeSame)).toEqual([]);
  });

  it('coupling None + callback reentrant tidak fire notifikasi basi', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local gui = Instance.new("ScreenGui")
      gui:GetPropertyChangedSignal("ScreenInsets"):Connect(function()
        record("insets", gui.ScreenInsets.Name, gui.IgnoreGuiInset)
      end)
      gui:GetPropertyChangedSignal("IgnoreGuiInset"):Connect(function()
        record("ignore", gui.ScreenInsets.Name, gui.IgnoreGuiInset)
      end)
      gui.ScreenInsets = Enum.ScreenInsets.None
      gui.IgnoreGuiInset = true
      gui.IgnoreGuiInset = false
      record("none-kept", gui.ScreenInsets.Name)
      gui.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets
      record("none-exit", gui.ScreenInsets.Name, gui.IgnoreGuiInset)
      gui.ScreenInsets = Enum.ScreenInsets.None
      record("none-from-true", gui.ScreenInsets.Name, gui.IgnoreGuiInset)
      local gui2 = Instance.new("ScreenGui")
      local reentered = false
      gui2:GetPropertyChangedSignal("ScreenInsets"):Connect(function()
        record("g2-insets", gui2.ScreenInsets.Name, gui2.IgnoreGuiInset)
      end)
      gui2:GetPropertyChangedSignal("IgnoreGuiInset"):Connect(function()
        record("g2-ignore", gui2.ScreenInsets.Name, gui2.IgnoreGuiInset)
        if gui2.IgnoreGuiInset and not reentered then
          reentered = true
          gui2.ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets
        end
      end)
      gui2.IgnoreGuiInset = true
      record("g2-final", gui2.ScreenInsets.Name, gui2.IgnoreGuiInset)
      local gui3 = Instance.new("ScreenGui")
      local reentered3 = false
      gui3:GetPropertyChangedSignal("IgnoreGuiInset"):Connect(function()
        record("g3-ignore", gui3.ScreenInsets.Name, gui3.IgnoreGuiInset)
      end)
      gui3:GetPropertyChangedSignal("ScreenInsets"):Connect(function()
        record("g3-insets", gui3.ScreenInsets.Name, gui3.IgnoreGuiInset)
        if gui3.ScreenInsets.Name == "DeviceSafeInsets"
          and not reentered3 then
          reentered3 = true
          gui3.ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets
          gui3.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets
        end
      end)
      gui3.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets
      record("g3-final", gui3.ScreenInsets.Name, gui3.IgnoreGuiInset)
      -- Dot PR90 P2: EnumItem salah jenis ditolak sebelum
      -- mutasi; pasangan + listener tidak berubah.
      local gui4 = Instance.new("ScreenGui")
      gui4:GetPropertyChangedSignal("ScreenInsets"):Connect(function()
        record("g4-insets", gui4.ScreenInsets.Name, gui4.IgnoreGuiInset)
      end)
      gui4:GetPropertyChangedSignal("IgnoreGuiInset"):Connect(function()
        record("g4-ignore", gui4.ScreenInsets.Name, gui4.IgnoreGuiInset)
      end)
      local okWrong = pcall(function()
        gui4.ScreenInsets = Enum.ScrollingDirection.X
      end)
      record("g4-wrong-enum", okWrong, gui4.ScreenInsets.Name,
        gui4.IgnoreGuiInset)
      -- None dua arah: masuk dari Core/false dan Device/true,
      -- keluar ke Device/true dan Core/false; toggle
      -- IgnoreGuiInset saat None tidak meng-coupling.
      gui4.ScreenInsets = Enum.ScreenInsets.None
      gui4.IgnoreGuiInset = true
      gui4.IgnoreGuiInset = false
      record("g4-none-kept", gui4.ScreenInsets.Name, gui4.IgnoreGuiInset)
      gui4.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets
      gui4.ScreenInsets = Enum.ScreenInsets.None
      record("g4-none-from-true", gui4.ScreenInsets.Name,
        gui4.IgnoreGuiInset)
      gui4.ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets
      record("g4-none-exit-core", gui4.ScreenInsets.Name,
        gui4.IgnoreGuiInset)
      -- Dot PR90 P3: enum salah dari state Device/true.
      -- Drain awal (set Device) selesai dulu; assignment
      -- enum salah sesudahnya ditolak tanpa sinyal/patch/
      -- dirty baru, pasangan Device/true tetap.
      local gui5 = Instance.new("ScreenGui")
      gui5:GetPropertyChangedSignal("ScreenInsets"):Connect(function()
        record("g5-insets", gui5.ScreenInsets.Name, gui5.IgnoreGuiInset)
      end)
      gui5:GetPropertyChangedSignal("IgnoreGuiInset"):Connect(function()
        record("g5-ignore", gui5.ScreenInsets.Name, gui5.IgnoreGuiInset)
      end)
      gui5.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets
      record("g5-drained", gui5.ScreenInsets.Name, gui5.IgnoreGuiInset)
      local okWrong5 = pcall(function()
        gui5.ScreenInsets = Enum.ScrollingDirection.Y
      end)
      record("g5-wrong-enum", okWrong5, gui5.ScreenInsets.Name,
        gui5.IgnoreGuiInset)
      `,
      'gate71-reentrant',
    );
    expect(records).toEqual([
      ['insets', 'None', false],
      ['ignore', 'None', true],
      ['ignore', 'None', false],
      ['none-kept', 'None'],
      ['insets', 'DeviceSafeInsets', true],
      ['ignore', 'DeviceSafeInsets', true],
      ['none-exit', 'DeviceSafeInsets', true],
      ['insets', 'None', true],
      ['none-from-true', 'None', true],
      ['g2-ignore', 'DeviceSafeInsets', true],
      ['g2-insets', 'CoreUISafeInsets', false],
      ['g2-ignore', 'CoreUISafeInsets', false],
      ['g2-final', 'CoreUISafeInsets', false],
      ['g3-insets', 'DeviceSafeInsets', true],
      ['g3-insets', 'CoreUISafeInsets', false],
      ['g3-ignore', 'CoreUISafeInsets', false],
      ['g3-insets', 'DeviceSafeInsets', true],
      ['g3-ignore', 'DeviceSafeInsets', true],
      ['g3-final', 'DeviceSafeInsets', true],
      ['g4-wrong-enum', false, 'CoreUISafeInsets', false],
      ['g4-insets', 'None', false],
      ['g4-ignore', 'None', true],
      ['g4-ignore', 'None', false],
      ['g4-none-kept', 'None', false],
      ['g4-insets', 'DeviceSafeInsets', true],
      ['g4-ignore', 'DeviceSafeInsets', true],
      ['g4-insets', 'None', true],
      ['g4-none-from-true', 'None', true],
      ['g4-insets', 'CoreUISafeInsets', false],
      ['g4-ignore', 'CoreUISafeInsets', false],
      ['g4-none-exit-core', 'CoreUISafeInsets', false],
      ['g5-insets', 'DeviceSafeInsets', true],
      ['g5-ignore', 'DeviceSafeInsets', true],
      ['g5-drained', 'DeviceSafeInsets', true],
      ['g5-wrong-enum', false, 'DeviceSafeInsets', true],
    ]);
  });
});

describe('slice43 TextTruncate', () => {
  it('enum resmi, default None, set + snapshot', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      record("values", Enum.TextTruncate.None.Value,
        Enum.TextTruncate.AtEnd.Value,
        Enum.TextTruncate.SplitWord.Value)
      local gui = Instance.new("ScreenGui", game:GetService("Players").LocalPlayer.PlayerGui)
      local label = Instance.new("TextLabel", gui)
      label.Name = "TruncLabel"
      record("default", label.TextTruncate.Name)
      label.TextTruncate = Enum.TextTruncate.SplitWord
      record("set", label.TextTruncate.Name)
      local button = Instance.new("TextButton", gui)
      local box = Instance.new("TextBox", gui)
      record("defaults", button.TextTruncate.Name,
        box.TextTruncate.Name)
      `,
      'texttruncate',
    );
    expect(records).toEqual([
      ['values', 0, 1, 2],
      ['default', 'None'],
      ['set', 'SplitWord'],
      ['defaults', 'None', 'None'],
    ]);
    const snap = await ctx.guiSnapshot();
    const label = findNode(snap.screen, 'TruncLabel');
    expect(label?.props.TextTruncate).toEqual({ __enum: 'SplitWord' });
  });
});

describe('slice48 MaxVisibleGraphemes wiring', () => {
  it('default -1, set + sinyal + tolak tipe salah + snapshot', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local gui = Instance.new("ScreenGui", game:GetService("Players").LocalPlayer.PlayerGui)
      local label = Instance.new("TextLabel", gui)
      label.Name = "MvgLabel"
      local button = Instance.new("TextButton", gui)
      local box = Instance.new("TextBox", gui)
      record("defaults", label.MaxVisibleGraphemes,
        button.MaxVisibleGraphemes, box.MaxVisibleGraphemes)
      label:GetPropertyChangedSignal("MaxVisibleGraphemes")
        :Connect(function()
          record("signal", label.MaxVisibleGraphemes)
        end)
      label.MaxVisibleGraphemes = 5
      record("set", label.MaxVisibleGraphemes)
      local ok = pcall(function()
        label.MaxVisibleGraphemes = "5"
      end)
      record("wrong-type", ok, label.MaxVisibleGraphemes)
      label.MaxVisibleGraphemes = -1
      record("reset", label.MaxVisibleGraphemes)
      label.MaxVisibleGraphemes = 0
      `,
      'maxvisiblegraphemes',
    );
    expect(records).toEqual([
      ['defaults', -1, -1, -1],
      ['signal', 5],
      ['set', 5],
      ['wrong-type', false, 5],
      ['signal', -1],
      ['reset', -1],
      ['signal', 0],
    ]);
    // Snapshot GUI membawa nilai (DomHud slice27 memotong).
    const snap = await ctx.guiSnapshot();
    const label = findNode(snap.screen, 'MvgLabel');
    expect(label?.props.MaxVisibleGraphemes).toBe(0);
  });

  it('replikasi MaxVisibleGraphemes server -> client', async () => {
    const records: unknown[][] = [];
    const contexts = await PlaytestContexts.create(bundle([...root]), {
      hostFunctions: {
        record: (...args: unknown[]) => records.push(args),
      },
    });
    cleanups.push(() => contexts.destroy());
    await contexts.server.run(
      `
      local label = Instance.new("TextLabel")
      label.Name = "MvgRepl"
      label.Text = "halo dunia"
      label.MaxVisibleGraphemes = 4
      label.Parent = game:GetService("ReplicatedStorage")
      `,
      'mvg-server',
    );
    await contexts.syncReplication();
    await contexts.client.run(
      `
      local label = game:GetService("ReplicatedStorage").MvgRepl
      record("client", label.MaxVisibleGraphemes)
      label.Changed:Connect(function(key)
        record("changed", key, label.MaxVisibleGraphemes)
      end)
      `,
      'mvg-client',
    );
    await contexts.server.run(
      `
      local label = game:GetService("ReplicatedStorage").MvgRepl
      label.MaxVisibleGraphemes = 7
      `,
      'mvg-server-2',
    );
    await contexts.syncReplication();
    expect(records).toEqual([
      ['client', 4],
      ['changed', 'MaxVisibleGraphemes', 7],
    ]);
  });
});

describe('slice44 FontFace', () => {
  it('Font datatype + sync Font/FontFace + sinyal tepat sekali', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local label = Instance.new("TextLabel")
      record("default", label.Font.Name, label.FontFace.Family,
        label.FontFace.Weight.Name, label.FontFace.Style.Name,
        label.FontFace.Bold)
      local face = Font.fromName("FredokaOne",
        Enum.FontWeight.Bold, Enum.FontStyle.Italic)
      record("fromName", face.Family, face.Weight.Name,
        face.Weight.Value, face.Style.Name, face.Style.Value,
        face.Bold, tostring(face),
        face == Font.new(
          "rbxasset://fonts/families/FredokaOne.json",
          Enum.FontWeight.Bold, Enum.FontStyle.Italic),
        Enum.FontWeight.Heavy.Value, Enum.Font.GothamBold.Value)
      record("fromEnum", Font.fromEnum(Enum.Font.GothamBold).Family,
        Font.fromEnum(Enum.Font.Code).Family,
        Font.fromEnum(Enum.Font.SourceSansItalic).Style.Name,
        Font.fromId(12345).Family)
      local changed = {}
      label.Changed:Connect(function(key)
        table.insert(changed, key)
      end)
      local faceSignals, fontSignals = 0, 0
      label:GetPropertyChangedSignal("FontFace"):Connect(function()
        faceSignals += 1
      end)
      label:GetPropertyChangedSignal("Font"):Connect(function()
        fontSignals += 1
      end)
      label.FontFace = Font.fromName("Montserrat",
        Enum.FontWeight.SemiBold, Enum.FontStyle.Italic)
      record("set-face", label.Font.Name, label.FontFace.Weight.Name,
        table.concat(changed, ","), faceSignals, fontSignals)
      -- Nilai sama (objek Font baru) = no-op murni.
      label.FontFace = Font.fromName("Montserrat",
        Enum.FontWeight.SemiBold, Enum.FontStyle.Italic)
      record("same-face", #changed, faceSignals, fontSignals)
      label.Font = Enum.Font.GothamBold
      record("set-font", label.Font.Name, label.FontFace.Family,
        label.FontFace.Weight.Name, label.FontFace.Style.Name,
        table.concat(changed, ","), faceSignals, fontSignals)
      label.Font = Enum.Font.GothamBold
      record("same-font", #changed, faceSignals, fontSignals)
      -- Callback penulis terakhir: handler FontFace sekali
      -- menulis Font lain, pasangan akhir milik callback.
      local once = false
      label:GetPropertyChangedSignal("FontFace"):Connect(function()
        if not once then
          once = true
          label.Font = Enum.Font.FredokaOne
        end
      end)
      label.FontFace = Font.fromName("Nunito", Enum.FontWeight.Light)
      record("callback-last", label.Font.Name, label.FontFace.Family,
        label.FontFace.Weight.Name)
      local button = Instance.new("TextButton")
      button.FontFace = Font.fromName("BuilderSans",
        Enum.FontWeight.ExtraBold)
      local box = Instance.new("TextBox")
      box.Font = Enum.Font.ArimoBold
      record("button-box", button.Font.Name,
        button.FontFace.Weight.Name, box.FontFace.Family,
        box.FontFace.Weight.Name)
      label:SetAttribute("JudulFont", face)
      record("attribute", label:GetAttribute("JudulFont").Family,
        label:GetAttribute("JudulFont") == face)
      local errors = {}
      local function try(name, fn)
        local ok = pcall(fn)
        table.insert(errors, name .. "=" .. tostring(ok))
      end
      try("unknown", function() label.Font = Enum.Font.Unknown end)
      try("wrong-enum", function()
        label.Font = Enum.FontWeight.Bold end)
      try("face-string", function() label.FontFace = "Nunito" end)
      try("new-empty", function() return Font.new() end)
      try("new-number", function() return Font.new(123) end)
      try("fromName-bad", function()
        return Font.fromName("bad name") end)
      try("fromId-neg", function() return Font.fromId(-1) end)
      try("fromEnum-unknown", function()
        return Font.fromEnum(Enum.Font.Unknown) end)
      try("weight-wrong", function()
        return Font.fromName("Nunito", Enum.FontStyle.Italic) end)
      record("errors", table.concat(errors, ","),
        label.Font.Name, label.FontFace.Family)
      local player = game:GetService("Players").LocalPlayer
      local gui = Instance.new("ScreenGui", player.PlayerGui)
      gui.Name = "FontGui"
      label.Name = "Judul"
      label.Parent = gui
      `,
      'fontface',
    );
    expect(records).toEqual([
      ['default', 'Legacy',
        'rbxasset://fonts/families/LegacyArial.json',
        'Regular', 'Normal', false],
      ['fromName', 'rbxasset://fonts/families/FredokaOne.json',
        'Bold', 700, 'Italic', 1, true,
        'rbxasset://fonts/families/FredokaOne.json, Bold, Italic',
        true, 900, 19],
      ['fromEnum', 'rbxasset://fonts/families/GothamSSm.json',
        'rbxasset://fonts/families/Inconsolata.json', 'Italic',
        'rbxassetid://12345'],
      ['set-face', 'Unknown', 'SemiBold', 'Font,FontFace', 1, 1],
      ['same-face', 2, 1, 1],
      ['set-font', 'GothamBold',
        'rbxasset://fonts/families/GothamSSm.json', 'Bold', 'Normal',
        'Font,FontFace,FontFace,Font', 2, 2],
      ['same-font', 4, 2, 2],
      ['callback-last', 'FredokaOne',
        'rbxasset://fonts/families/FredokaOne.json', 'Regular'],
      ['button-box', 'BuilderSansExtraBold', 'ExtraBold',
        'rbxasset://fonts/families/Arimo.json', 'Bold'],
      ['attribute', 'rbxasset://fonts/families/FredokaOne.json', true],
      ['errors',
        'unknown=false,wrong-enum=false,face-string=false,'
        + 'new-empty=false,new-number=false,fromName-bad=false,'
        + 'fromId-neg=false,fromEnum-unknown=false,'
        + 'weight-wrong=false',
        'FredokaOne', 'rbxasset://fonts/families/FredokaOne.json'],
    ]);
    const snapshot = await ctx.guiSnapshot();
    const judul = findNode(snapshot.screen, 'Judul');
    expect(judul?.props.Font).toEqual({ __enum: 'FredokaOne' });
    expect(judul?.props.FontFace).toEqual({
      __t: 'Font',
      v: {
        family: 'rbxasset://fonts/families/FredokaOne.json',
        weight: 'Regular', style: 'Normal',
      },
    });
    // Satu-satunya tier3: tulis FontFace string yang ditolak.
    expect(ctx.telemetry().map((e) => e.api))
      .toEqual(['TextLabel.FontFace']);
  });

  it('bundle Font saja / FontFace saja: sisi pasangan diturunkan', async () => {
    const records: unknown[][] = [];
    const ctx = await DataModelContext.create(bundle([
      ...root,
      {
        id: 'game/startergui/legacy', className: 'TextLabel',
        name: 'Legacy', parentId: 'game/startergui',
        properties: {
          Font: {
            $type: 'Enum', value: { enum: 'Font', name: 'GothamBold' },
          },
        },
      },
      {
        id: 'game/startergui/modern', className: 'TextLabel',
        name: 'Modern', parentId: 'game/startergui',
        properties: {
          FontFace: {
            $type: 'Font',
            value: {
              family: 'rbxassetid://777', weight: 'Heavy',
              style: 'Italic',
            },
          },
        },
      },
    ]), 'client', {
      hostFunctions: {
        record: (...args: unknown[]) => records.push(args),
      },
    });
    cleanups.push(() => ctx.destroy());
    await ctx.run(
      `
      local gui = game:GetService("StarterGui")
      record("legacy", gui.Legacy.Font.Name,
        gui.Legacy.FontFace.Family, gui.Legacy.FontFace.Weight.Name)
      record("modern", gui.Modern.Font.Name,
        gui.Modern.FontFace.Family, gui.Modern.FontFace.Weight.Name,
        gui.Modern.FontFace.Style.Name, gui.Modern.FontFace.Bold)
      `,
      'fontface-bundle',
    );
    expect(records).toEqual([
      ['legacy', 'GothamBold',
        'rbxasset://fonts/families/GothamSSm.json', 'Bold'],
      ['modern', 'Unknown', 'rbxassetid://777', 'Heavy', 'Italic', true],
    ]);
  });

  it('replikasi pasangan Font/FontFace atomik server->client', async () => {
    const records: unknown[][] = [];
    const contexts = await PlaytestContexts.create(bundle([...root]), {
      hostFunctions: {
        record: (...args: unknown[]) => records.push(args),
      },
    });
    cleanups.push(() => contexts.destroy());
    await contexts.server.run(
      `
      local label = Instance.new("TextLabel")
      label.Name = "ReplLabel"
      label.Font = Enum.Font.Gotham
      label.Parent = game:GetService("ReplicatedStorage")
      `,
      'fontface-repl-server',
    );
    await contexts.syncReplication();
    await contexts.client.run(
      `
      local label = game:GetService("ReplicatedStorage").ReplLabel
      record("create", label.Font.Name, label.FontFace.Family,
        label.FontFace.Weight.Name)
      label.Changed:Connect(function(key)
        record("delta-changed", key, label.Font.Name,
          label.FontFace.Family)
      end)
      `,
      'fontface-repl-client',
    );
    await contexts.server.run(
      `
      local label = game:GetService("ReplicatedStorage").ReplLabel
      label.FontFace = Font.fromName("Montserrat",
        Enum.FontWeight.Regular)
      `,
      'fontface-repl-server-2',
    );
    await contexts.syncReplication();
    await contexts.client.run(
      `
      local label = game:GetService("ReplicatedStorage").ReplLabel
      record("delta", label.Font.Name, label.FontFace.Family)
      `,
      'fontface-repl-client-2',
    );
    // Gotham (server) tidak berubah jadi Montserrat di client
    // walau FontFace-nya GothamSSm; delta Montserrat Regular
    // membawa pasangan persis server (Font=Montserrat alias).
    expect(records).toEqual([
      ['create', 'Gotham',
        'rbxasset://fonts/families/GothamSSm.json', 'Regular'],
      ['delta-changed', 'Font', 'Montserrat',
        'rbxasset://fonts/families/Montserrat.json'],
      ['delta-changed', 'FontFace', 'Montserrat',
        'rbxasset://fonts/families/Montserrat.json'],
      ['delta', 'Montserrat',
        'rbxasset://fonts/families/Montserrat.json'],
    ]);
  });

  it('nested write: notifikasi ekor Font/FontFace basi ditekan', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local label = Instance.new("TextLabel")
      local events = {}
      label.Changed:Connect(function(key)
        table.insert(events, key .. "|" .. label.Font.Name
          .. "|" .. label.FontFace.Family)
      end)
      local faceSignals, fontSignals = 0, 0
      label:GetPropertyChangedSignal("FontFace"):Connect(function()
        faceSignals += 1
      end)
      label:GetPropertyChangedSignal("Font"):Connect(function()
        fontSignals += 1
      end)
      -- Listener Font menulis FontFace lain sebelum ekor
      -- FontFace luar: ekor luar basi, tidak boleh fire lagi.
      local onceFace = false
      label:GetPropertyChangedSignal("Font"):Connect(function()
        if not onceFace then
          onceFace = true
          label.FontFace = Font.fromName("Nunito",
            Enum.FontWeight.Light)
        end
      end)
      label.FontFace = Font.fromName("Arial")
      record("nested-face", table.concat(events, ";"),
        faceSignals, fontSignals, label.Font.Name,
        label.FontFace.Family)
      -- Arah sebaliknya: listener FontFace menulis Font
      -- lain sebelum ekor Font luar.
      events = {}
      faceSignals, fontSignals = 0, 0
      local onceFont = false
      label:GetPropertyChangedSignal("FontFace"):Connect(function()
        if not onceFont then
          onceFont = true
          label.Font = Enum.Font.FredokaOne
        end
      end)
      label.Font = Enum.Font.GothamBold
      record("nested-font", table.concat(events, ";"),
        faceSignals, fontSignals, label.Font.Name,
        label.FontFace.Family)
      -- Reverse mapping hanya URI Content kanonis:
      -- basename sama di namespace lain bukan Arial.
      label.FontFace = Font.new(
        "rbxasset://custom/fonts/Arial.json")
      record("custom-uri", label.Font.Name, label.FontFace.Family)
      label.FontFace = Font.new("Arial")
      record("bare-name", label.Font.Name, label.FontFace.Family)
      label.FontFace = Font.new(
        "rbxasset://fonts/families/Arial.json")
      record("canonical-uri", label.Font.Name,
        label.FontFace.Family)
      `,
      'fontface-nested',
    );
    expect(records).toEqual([
      ['nested-face',
        'Font|Arial|rbxasset://fonts/families/Arial.json;'
        + 'Font|Unknown|rbxasset://fonts/families/Nunito.json;'
        + 'FontFace|Unknown|rbxasset://fonts/families/Nunito.json',
        1, 2, 'Unknown',
        'rbxasset://fonts/families/Nunito.json'],
      ['nested-font',
        'FontFace|GothamBold|rbxasset://fonts/families/GothamSSm.json;'
        + 'FontFace|FredokaOne|rbxasset://fonts/families/FredokaOne.json;'
        + 'Font|FredokaOne|rbxasset://fonts/families/FredokaOne.json',
        2, 1, 'FredokaOne',
        'rbxasset://fonts/families/FredokaOne.json'],
      ['custom-uri', 'Unknown', 'rbxasset://custom/fonts/Arial.json'],
      ['bare-name', 'Unknown', 'Arial'],
      ['canonical-uri', 'Arial',
        'rbxasset://fonts/families/Arial.json'],
    ]);
  });

  it('receiver delta: ekor FontFace basi ditekan nested write',
    async () => {
      const records: unknown[][] = [];
      const contexts = await PlaytestContexts.create(bundle([...root]), {
        hostFunctions: {
          record: (...args: unknown[]) => records.push(args),
        },
      });
      cleanups.push(() => contexts.destroy());
      await contexts.server.run(
        `
        local label = Instance.new("TextLabel")
        label.Name = "ReplNested"
        label.Font = Enum.Font.Gotham
        label.Parent = game:GetService("ReplicatedStorage")
        `,
        'fontface-repl-nested-server',
      );
      await contexts.syncReplication();
      await contexts.client.run(
        `
        local label = game:GetService("ReplicatedStorage").ReplNested
        label.Changed:Connect(function(key)
          record("changed", key, label.Font.Name,
            label.FontFace.Family)
        end)
        local once = false
        label:GetPropertyChangedSignal("Font"):Connect(function()
          if not once then
            once = true
            label.FontFace = Font.fromName("Nunito",
              Enum.FontWeight.Light)
          end
        end)
        `,
        'fontface-repl-nested-client',
      );
      await contexts.server.run(
        `
        local label = game:GetService("ReplicatedStorage").ReplNested
        label.FontFace = Font.fromName("Montserrat",
          Enum.FontWeight.Regular)
        `,
        'fontface-repl-nested-server-2',
      );
      await contexts.syncReplication();
      await contexts.client.run(
        `
        local label = game:GetService("ReplicatedStorage").ReplNested
        record("final", label.Font.Name, label.FontFace.Family)
        `,
        'fontface-repl-nested-client-2',
      );
      expect(records).toEqual([
        ['changed', 'Font', 'Montserrat',
          'rbxasset://fonts/families/Montserrat.json'],
        ['changed', 'Font', 'Unknown',
          'rbxasset://fonts/families/Nunito.json'],
        ['changed', 'FontFace', 'Unknown',
          'rbxasset://fonts/families/Nunito.json'],
        ['final', 'Unknown',
          'rbxasset://fonts/families/Nunito.json'],
      ]);
    });

  it('receiver delta: ekor FontFace dipertahankan nested '
    + 'hanya-ubah-Font (Dot PR112 R2)', async () => {
      const records: unknown[][] = [];
      const contexts = await PlaytestContexts.create(bundle([...root]), {
        hostFunctions: {
          record: (...args: unknown[]) => records.push(args),
        },
      });
      cleanups.push(() => contexts.destroy());
      await contexts.server.run(
        `
        local label = Instance.new("TextLabel")
        label.Name = "ReplPreserved"
        label.Parent = game:GetService("ReplicatedStorage")
        `,
        'fontface-repl-preserved-server',
      );
      await contexts.syncReplication();
      await contexts.client.run(
        `
        local label = game:GetService("ReplicatedStorage")
          .ReplPreserved
        record("start", label.Font.Name, label.FontFace.Family)
        local faceSignals, fontSignals = 0, 0
        local function syncCounts()
          label:SetAttribute("FaceSignals", faceSignals)
          label:SetAttribute("FontSignals", fontSignals)
        end
        label:GetPropertyChangedSignal("FontFace"):Connect(function()
          faceSignals += 1
          syncCounts()
        end)
        label:GetPropertyChangedSignal("Font"):Connect(function()
          fontSignals += 1
          syncCounts()
        end)
        label.Changed:Connect(function(key)
          record("changed", key, label.Font.Name,
            label.FontFace.Family)
        end)
        -- Nested hanya mengubah Font: FontFace GothamSSm
        -- sudah tersimpan dari pasangan delta, alias tidak
        -- berubah, jadi notifikasi FontFace receiver yang
        -- tertunda adalah satu-satunya publikasi
        -- LegacyArial -> GothamSSm dan tidak boleh ditelan
        -- revisi FontFace yang naik tanpa perubahan.
        local once = false
        label:GetPropertyChangedSignal("Font"):Connect(function()
          if not once then
            once = true
            label.Font = Enum.Font.Gotham
            record("signals-after-nested", faceSignals, fontSignals)
          end
        end)
        `,
        'fontface-repl-preserved-client',
      );
      await contexts.server.run(
        `
        local label = game:GetService("ReplicatedStorage")
          .ReplPreserved
        label.FontFace = Font.fromName("Montserrat",
          Enum.FontWeight.Regular)
        `,
        'fontface-repl-preserved-server-2',
      );
      // Pasangan exact-pair well-typed (Montserrat,
      // GothamSSm Regular): delta server dimutasi family-nya
      // saja, bentuk encoding tetap hasil drain asli.
      const delta = (await contexts.server.drainReplication())
        .replace('rbxasset://fonts/families/Montserrat.json',
          'rbxasset://fonts/families/GothamSSm.json');
      await contexts.client.applyReplication(delta);
      await contexts.client.run(
        `
        local label = game:GetService("ReplicatedStorage")
          .ReplPreserved
        record("final", label.Font.Name, label.FontFace.Family,
          label:GetAttribute("FaceSignals"),
          label:GetAttribute("FontSignals"))
        `,
        'fontface-repl-preserved-client-2',
      );
      expect(records).toEqual([
        ['start', 'Legacy',
          'rbxasset://fonts/families/LegacyArial.json'],
        ['changed', 'Font', 'Montserrat',
          'rbxasset://fonts/families/GothamSSm.json'],
        ['changed', 'Font', 'Gotham',
          'rbxasset://fonts/families/GothamSSm.json'],
        ['signals-after-nested', 0, 2],
        ['changed', 'FontFace', 'Gotham',
          'rbxasset://fonts/families/GothamSSm.json'],
        ['final', 'Gotham',
          'rbxasset://fonts/families/GothamSSm.json', 1, 2],
      ]);
    });

  // P3 Dot PR112: nested listener mengganti pasangan lalu
  // mengembalikan (restore) ke nilai outer persis. Ekor
  // outer tetap basi walau nilai akhir == nilai outer:
  // deteksi harus berbasis revisi, bukan perbandingan
  // nilai. Mutant value-based (fire ekor bila nilai
  // sekarang == nilai outer) menambah satu notifikasi
  // ekor duplikat di kedua arah + receiver, jadi pin
  // urutan+counts persis ini membunuhnya.
  it('nested replace+restore: ekor Font/FontFace outer '
    + 'tetap ditekan (P3 Dot PR112)', async () => {
      const { ctx, records } = await makeContext('client');
      await ctx.run(
        `
        local label = Instance.new("TextLabel")
        local events = {}
        label.Changed:Connect(function(key)
          table.insert(events, key .. "|" .. label.Font.Name
            .. "|" .. label.FontFace.Family)
        end)
        local faceSignals, fontSignals = 0, 0
        label:GetPropertyChangedSignal("FontFace"):Connect(function()
          faceSignals += 1
        end)
        label:GetPropertyChangedSignal("Font"):Connect(function()
          fontSignals += 1
        end)
        -- Arah FontFace: listener Font mengganti ke Nunito
        -- lalu restore Arial persis nilai outer.
        local onceFace = false
        label:GetPropertyChangedSignal("Font"):Connect(function()
          if not onceFace then
            onceFace = true
            label.FontFace = Font.fromName("Nunito",
              Enum.FontWeight.Light)
            label.FontFace = Font.fromName("Arial")
          end
        end)
        label.FontFace = Font.fromName("Arial")
        record("restore-face", table.concat(events, ";"),
          faceSignals, fontSignals, label.Font.Name,
          label.FontFace.Family)
        -- Arah Font: listener FontFace mengganti ke
        -- FredokaOne lalu restore GothamBold persis.
        events = {}
        faceSignals, fontSignals = 0, 0
        local onceFont = false
        label:GetPropertyChangedSignal("FontFace"):Connect(function()
          if not onceFont then
            onceFont = true
            label.Font = Enum.Font.FredokaOne
            label.Font = Enum.Font.GothamBold
          end
        end)
        label.Font = Enum.Font.GothamBold
        record("restore-font", table.concat(events, ";"),
          faceSignals, fontSignals, label.Font.Name,
          label.FontFace.Family)
        `,
        'fontface-nested-restore',
      );
      expect(records).toEqual([
        ['restore-face',
          'Font|Arial|rbxasset://fonts/families/Arial.json;'
          + 'Font|Unknown|rbxasset://fonts/families/Nunito.json;'
          + 'FontFace|Unknown|rbxasset://fonts/families/Nunito.json;'
          + 'Font|Arial|rbxasset://fonts/families/Arial.json;'
          + 'FontFace|Arial|rbxasset://fonts/families/Arial.json',
          2, 3, 'Arial',
          'rbxasset://fonts/families/Arial.json'],
        ['restore-font',
          'FontFace|GothamBold|rbxasset://fonts/families/GothamSSm.json;'
          + 'FontFace|FredokaOne|rbxasset://fonts/families/FredokaOne.json;'
          + 'Font|FredokaOne|rbxasset://fonts/families/FredokaOne.json;'
          + 'FontFace|GothamBold|rbxasset://fonts/families/GothamSSm.json;'
          + 'Font|GothamBold|rbxasset://fonts/families/GothamSSm.json',
          3, 2, 'GothamBold',
          'rbxasset://fonts/families/GothamSSm.json'],
      ]);
    });

  it('receiver delta: nested replace+restore ekor '
    + 'FontFace tetap ditekan (P3 Dot PR112)', async () => {
      const records: unknown[][] = [];
      const contexts = await PlaytestContexts.create(bundle([...root]), {
        hostFunctions: {
          record: (...args: unknown[]) => records.push(args),
        },
      });
      cleanups.push(() => contexts.destroy());
      await contexts.server.run(
        `
        local label = Instance.new("TextLabel")
        label.Name = "ReplRestore"
        label.Font = Enum.Font.Gotham
        label.Parent = game:GetService("ReplicatedStorage")
        `,
        'fontface-repl-restore-server',
      );
      await contexts.syncReplication();
      await contexts.client.run(
        `
        local label = game:GetService("ReplicatedStorage").ReplRestore
        local faceSignals, fontSignals = 0, 0
        label:GetPropertyChangedSignal("FontFace"):Connect(function()
          faceSignals += 1
          label:SetAttribute("FaceSignals", faceSignals)
        end)
        label:GetPropertyChangedSignal("Font"):Connect(function()
          fontSignals += 1
          label:SetAttribute("FontSignals", fontSignals)
        end)
        label.Changed:Connect(function(key)
          record("changed", key, label.Font.Name,
            label.FontFace.Family)
        end)
        -- Listener Font mengganti ke Nunito lalu restore
        -- pasangan delta persis (Montserrat Regular).
        local once = false
        label:GetPropertyChangedSignal("Font"):Connect(function()
          if not once then
            once = true
            label.FontFace = Font.fromName("Nunito",
              Enum.FontWeight.Light)
            label.FontFace = Font.fromName("Montserrat",
              Enum.FontWeight.Regular)
          end
        end)
        `,
        'fontface-repl-restore-client',
      );
      await contexts.server.run(
        `
        local label = game:GetService("ReplicatedStorage").ReplRestore
        label.FontFace = Font.fromName("Montserrat",
          Enum.FontWeight.Regular)
        `,
        'fontface-repl-restore-server-2',
      );
      await contexts.syncReplication();
      await contexts.client.run(
        `
        local label = game:GetService("ReplicatedStorage").ReplRestore
        record("final", label.Font.Name, label.FontFace.Family,
          label:GetAttribute("FaceSignals"),
          label:GetAttribute("FontSignals"))
        `,
        'fontface-repl-restore-client-2',
      );
      expect(records).toEqual([
        ['changed', 'Font', 'Montserrat',
          'rbxasset://fonts/families/Montserrat.json'],
        ['changed', 'Font', 'Unknown',
          'rbxasset://fonts/families/Nunito.json'],
        ['changed', 'FontFace', 'Unknown',
          'rbxasset://fonts/families/Nunito.json'],
        ['changed', 'Font', 'Montserrat',
          'rbxasset://fonts/families/Montserrat.json'],
        ['changed', 'FontFace', 'Montserrat',
          'rbxasset://fonts/families/Montserrat.json'],
        ['final', 'Montserrat',
          'rbxasset://fonts/families/Montserrat.json', 2, 3],
      ]);
    });
});

describe('slice45 TextDirection', () => {
  it('default Auto tiga class teks, set + Changed + nilai enum', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      for _, className in {"TextLabel", "TextButton", "TextBox"} do
        local obj = Instance.new(className)
        record("default", className, obj.TextDirection.Name,
          obj.TextDirection.Value)
      end
      local label = Instance.new("TextLabel")
      local changed = {}
      label.Changed:Connect(function(key)
        table.insert(changed, key .. "=" .. label.TextDirection.Name)
      end)
      label.TextDirection = Enum.TextDirection.RightToLeft
      label.TextDirection = Enum.TextDirection.LeftToRight
      label.TextDirection = Enum.TextDirection.Auto
      record("changed", table.concat(changed, ";"),
        Enum.TextDirection.Auto.Value,
        Enum.TextDirection.LeftToRight.Value,
        Enum.TextDirection.RightToLeft.Value)
      -- Enum lain ditolak, nilai tidak berubah.
      local ok = pcall(function()
        label.TextDirection = Enum.TextXAlignment.Left
      end)
      record("wrong-enum", ok, label.TextDirection.Name)
      `,
      'textdirection-basic',
    );
    expect(records).toEqual([
      ['default', 'TextLabel', 'Auto', 0],
      ['default', 'TextButton', 'Auto', 0],
      ['default', 'TextBox', 'Auto', 0],
      ['changed',
        'TextDirection=RightToLeft;TextDirection=LeftToRight;'
        + 'TextDirection=Auto', 0, 1, 2],
      ['wrong-enum', false, 'Auto'],
    ]);
  });

  it('replikasi TextDirection server -> client + snapshot GUI', async () => {
    const records: unknown[][] = [];
    const contexts = await PlaytestContexts.create(bundle([...root]), {
      hostFunctions: {
        record: (...args: unknown[]) => records.push(args),
      },
    });
    cleanups.push(() => contexts.destroy());
    await contexts.server.run(
      `
      local label = Instance.new("TextLabel")
      label.Name = "DirLabel"
      label.Text = "halo"
      label.TextDirection = Enum.TextDirection.RightToLeft
      label.Parent = game:GetService("ReplicatedStorage")
      `,
      'textdirection-server',
    );
    await contexts.syncReplication();
    await contexts.client.run(
      `
      local label = game:GetService("ReplicatedStorage").DirLabel
      record("client", label.TextDirection.Name)
      label.Changed:Connect(function(key)
        record("changed", key, label.TextDirection.Name)
      end)
      `,
      'textdirection-client',
    );
    await contexts.server.run(
      `
      local label = game:GetService("ReplicatedStorage").DirLabel
      label.TextDirection = Enum.TextDirection.LeftToRight
      `,
      'textdirection-server-2',
    );
    await contexts.syncReplication();
    expect(records).toEqual([
      ['client', 'RightToLeft'],
      ['changed', 'TextDirection', 'LeftToRight'],
    ]);
    // Snapshot GUI client membawa TextDirection (DomHud).
    await contexts.client.run(
      `
      local player = game:GetService("Players").LocalPlayer
      local gui = Instance.new("ScreenGui")
      gui.Name = "DirGui"
      gui.Parent = player.PlayerGui
      local label = Instance.new("TextLabel")
      label.Name = "DirHudLabel"
      label.TextDirection = Enum.TextDirection.RightToLeft
      label.Parent = gui
      `,
      'textdirection-client-snapshot',
    );
    const snapshot = await contexts.client.guiSnapshot();
    const node = findNode(snapshot.screen, 'DirHudLabel');
    expect(node?.props.TextDirection).toEqual({ __enum: 'RightToLeft' });
  });
});

describe('slice49 BorderMode wiring', () => {
  it('default Outline, enum set + sinyal + snapshot', async () => {
    const { ctx, records } = await makeContext('client');
    await ctx.run(
      `
      local gui = Instance.new("ScreenGui", game:GetService("Players").LocalPlayer.PlayerGui)
      local frame = Instance.new("Frame", gui)
      frame.Name = "BorderFrame"
      local label = Instance.new("TextLabel", gui)
      record("defaults", frame.BorderMode.Name,
        frame.BorderMode.Value, label.BorderMode.Name)
      frame:GetPropertyChangedSignal("BorderMode")
        :Connect(function()
          record("signal", frame.BorderMode.Name)
        end)
      frame.BorderMode = Enum.BorderMode.Middle
      record("set", frame.BorderMode.Name, frame.BorderMode.Value)
      local ok = pcall(function()
        frame.BorderMode = Enum.BorderMode.Bogus
      end)
      record("bogus", ok, frame.BorderMode.Name)
      frame.BorderMode = Enum.BorderMode.Inset
      `,
      'bordermode',
    );
    expect(records).toEqual([
      ['defaults', 'Outline', 0, 'Outline'],
      ['signal', 'Middle'],
      ['set', 'Middle', 1],
      ['bogus', false, 'Middle'],
      ['signal', 'Inset'],
    ]);
    const snap = await ctx.guiSnapshot();
    const frame = findNode(snap.screen, 'BorderFrame');
    expect(frame?.props.BorderMode).toEqual({ __enum: 'Inset' });
  });
});
