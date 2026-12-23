import { afterEach, describe, expect, it } from 'vitest';
import type {
  BundleInstance,
  BundleScript,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import type { OutputEntry } from '../src/luau/ILuauEngine';
import {
  DataModelContext,
  PlaytestContexts,
  type ContextName,
} from '../src/luau/DataModel';
import spikegame from './fixtures/spikegame-bundle.json';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function bundle(
  instances: BundleInstance[],
  scripts: BundleScript[] = [],
): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'T07Fixture',
      exportedAt: '2026-12-13T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts,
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
];

async function makeContext(
  b: PlaytestBundle,
  context: ContextName = 'server',
): Promise<{
  ctx: DataModelContext;
  output: OutputEntry[];
  records: unknown[][];
}> {
  const output: OutputEntry[] = [];
  const records: unknown[][] = [];
  const ctx = await DataModelContext.create(b, context, {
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

describe('T07 hidrasi bundle + Instance tree hidup', () => {
  it('SpikeGame: service, property, attribute, tag, Ref, Enum identity', async () => {
    const { ctx, records } = await makeContext(
      spikegame as unknown as PlaytestBundle,
    );
    const snapshot = await ctx.snapshot();
    expect(snapshot.context).toBe('server');
    expect(snapshot.services).toContain('CollectionService');
    expect(snapshot.workspaceChildren).toBeGreaterThan(0);
    await ctx.run(
      `
      local ws = game:GetService("Workspace")
      record("ws-same", ws == workspace, ws == game.Workspace)
      local pad = ws:WaitForChild("CoinPad")
      record("pad", pad.Name, pad.ClassName, pad:IsA("BasePart"), pad:IsA("Instance"))
      record("attr", pad:GetAttribute("ScoreValue"), pad:GetAttribute("PadName"))
      record("tags", pad:HasTag("SpikeCoin"), table.concat(pad:GetTags(), ","))
      record("material", pad.Material == Enum.Material.Neon, tostring(pad.Material))
      record("size", pad.Size.X, pad.Size.Y, pad.Size.Z)
      record("anchored-default-bundle", pad.Anchored, pad.CanCollide, pad.Transparency)
      local target = ws.TargetRef
      record("objectvalue", target.Value == pad, target.Value.Name)
      local label = game.StarterGui.SpikeHud.ScoreLabel
      record("label", label.Text, label.Position.X.Offset, label.Size.Y.Offset)
      record("children", #ws:GetChildren(), #game:GetDescendants() > #ws:GetChildren())
      record("find", ws:FindFirstChild("CoinPad") == pad, ws:FindFirstChild("CollectPrompt", true).ClassName)
      record("fullname", pad:GetFullName())
      record("runservice", game:GetService("RunService"):IsServer(), game:GetService("RunService"):IsClient())
      `,
      'hydrate',
    );
    expect(records).toContainEqual(['ws-same', true, true]);
    expect(records).toContainEqual(['pad', 'CoinPad', 'Part', true, true]);
    expect(records).toContainEqual(['attr', 10, 'CoinPad']);
    expect(records).toContainEqual(['tags', true, 'Interactable,SpikeCoin']);
    expect(records).toContainEqual(['material', true, 'Enum.Material.Neon']);
    expect(records).toContainEqual(['size', 4, 0.5, 4]);
    expect(records).toContainEqual(['anchored-default-bundle', true, true, 0]);
    expect(records).toContainEqual(['objectvalue', true, 'CoinPad']);
    expect(records).toContainEqual(['label', 'Skor: 0', 16, 48]);
    expect(records).toContainEqual(['find', true, 'ProximityPrompt']);
    expect(records).toContainEqual(['fullname', 'Workspace.CoinPad']);
    expect(records).toContainEqual(['runservice', true, false]);
    expect(ctx.telemetry()).toEqual([]);
  });

  it('property write: Changed + GetPropertyChangedSignal, salah tipe Tier3', async () => {
    const { ctx, records } = await makeContext(
      bundle([
        ...root,
        { id: 'game/workspace/pad', className: 'Part', name: 'Pad', parentId: 'game/workspace' },
        { id: 'game/workspace/score', className: 'IntValue', name: 'Score', parentId: 'game/workspace' },
      ]),
    );
    await ctx.run(
      `
      local pad = workspace.Pad
      pad.Changed:Connect(function(prop) record("changed", prop, pad.Transparency) end)
      pad:GetPropertyChangedSignal("Transparency"):Connect(function() record("prop-signal") end)
      pad.Transparency = 0.5
      pad.Transparency = 0.5
      local ok, err = pcall(function() pad.Transparency = "half" end)
      record("wrong-type", ok, string.find(tostring(err), "Tier3") ~= nil, pad.Transparency)
      local score = workspace.Score
      score.Changed:Connect(function(value) record("value-changed", value) end)
      score.Value = 10
      score.Value += 5
      record("score", score.Value)
      local ok2 = pcall(function() return pad.NoSuchMember end)
      record("unknown-member", ok2)
      local ok3 = pcall(function() pad.NoSuchProperty = 1 end)
      record("unknown-write", ok3)
      `,
      'property-write',
    );
    expect(records).toEqual([
      ['changed', 'Transparency', 0.5],
      ['prop-signal'],
      ['wrong-type', false, true, 0.5],
      ['value-changed', 10],
      ['value-changed', 15],
      ['score', 15],
      ['unknown-member', false],
      ['unknown-write', false],
    ]);
    const apis = ctx.telemetry().map((e) => e.api);
    expect(apis).toContain('Part.Transparency');
    expect(apis).toContain('Part.NoSuchMember');
    expect(apis).toContain('Part.NoSuchProperty');
    expect(ctx.telemetry().every((e) => e.tier === 3 && e.context === 'server')).toBe(true);
  });

  it('child bernama Name/Clone: builtin menang, FindFirstChild tetap dapat', async () => {
    const { ctx, records } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      local folder = Instance.new("Folder", workspace)
      folder.Name = "Box"
      local a = Instance.new("Part", folder); a.Name = "Name"
      local b = Instance.new("Part", folder); b.Name = "Clone"
      record("builtin-name", folder.Name)
      record("builtin-clone", type(folder.Clone))
      record("find-name", folder:FindFirstChild("Name") == a)
      record("find-clone", folder:FindFirstChild("Clone") == b)
      record("proxy-identity", workspace.Box == folder, folder.Name == folder:FindFirstChild("Name").Parent.Name)
      `,
      'collision',
    );
    expect(records).toEqual([
      ['builtin-name', 'Box'],
      ['builtin-clone', 'function'],
      ['find-name', true],
      ['find-clone', true],
      ['proxy-identity', true, true],
    ]);
  });

  it('Instance.new tidak creatable / service asing = Tier3 telemetry', async () => {
    const { ctx, records } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      record("new-service", (pcall(function() return Instance.new("Workspace") end)))
      record("new-unknown", (pcall(function() return Instance.new("NoSuchClass") end)))
      record("getservice-unknown", (pcall(function() return game:GetService("TeleportService") end)))
      record("tween", (pcall(function() return game:GetService("TweenService"):Create() end)))
      record("vector3", Vector3.new(1, 2, 3).Magnitude > 3)
      `,
      'tier3',
    );
    expect(records.map((r) => r[1])).toEqual([false, false, false, false, true]);
    expect(ctx.telemetry().map((e) => e.api)).toEqual([
      'Instance.new("Workspace")',
      'Instance.new("NoSuchClass")',
      'game:GetService("TeleportService")',
    ]);
  });
});

describe('T07 Parent/Clone/Destroy', () => {
  it('reparent, cycle ditolak, ChildAdded/Removed, AncestryChanged', async () => {
    const { ctx, records } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      local a = Instance.new("Folder", workspace); a.Name = "A"
      local b = Instance.new("Folder", workspace); b.Name = "B"
      local kid = Instance.new("Part", a); kid.Name = "Kid"
      workspace.ChildAdded:Connect(function(c) record("ws-added", c.Name) end)
      a.ChildRemoved:Connect(function(c) record("a-removed", c.Name) end)
      kid.AncestryChanged:Connect(function(_, parent) record("ancestry", parent and parent.Name or "nil") end)
      kid.Parent = b
      record("moved", kid.Parent == b, a:FindFirstChild("Kid"), b:FindFirstChild("Kid") == kid)
      record("cycle", (pcall(function() b.Parent = kid end)))
      record("self", (pcall(function() kid.Parent = kid end)))
      kid.Parent = nil
      record("detached", kid.Parent, b:FindFirstChild("Kid"))
      `,
      'reparent',
    );
    expect(records).toEqual([
      ['a-removed', 'Kid'],
      ['ancestry', 'B'],
      ['moved', true, null, true],
      ['cycle', false],
      ['self', false],
      ['ancestry', 'nil'],
      ['detached', null, null],
    ]);
  });

  it('Destroy rekursif: disconnect, tag bersih, Parent terkunci, ObjectValue nil', async () => {
    const { ctx, records, output } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      local cs = game:GetService("CollectionService")
      local model = Instance.new("Model", workspace); model.Name = "M"
      local part = Instance.new("Part", model); part.Name = "P"
      part:AddTag("Quest")
      local ref = Instance.new("ObjectValue", workspace); ref.Name = "Ref"; ref.Value = part
      ref.Changed:Connect(function(v) record("ref-changed", v) end)
      part.Changed:Connect(function() record("part-changed") end)
      model:Destroy()
      record("destroyed", part.Parent, model.Parent, part:HasTag("Quest"), #cs:GetTagged("Quest"))
      record("ref-value", ref.Value)
      record("reparent", (pcall(function() part.Parent = workspace end)))
      record("write", (pcall(function() part.Transparency = 1 end)))
      part.Transparency = 0
      record("still-detached", workspace:FindFirstChild("M"))
      `,
      'destroy',
    );
    // part.Transparency=0 sesudah Destroy error masuk Output, bukan record.
    expect(records).toEqual([
      ['ref-changed', null],
      ['destroyed', null, null, false, 0],
      ['ref-value', null],
      ['reparent', false],
      ['write', false],
    ]);
  });

  it('Clone: subtree id baru, attrs/tags ikut, Parent nil, listener lama tidak ikut, Ref remap', async () => {
    const { ctx, records } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      local model = Instance.new("Model", workspace); model.Name = "M"
      local part = Instance.new("Part", model); part.Name = "P"
      part:SetAttribute("QuestId", "q1")
      part:AddTag("Quest")
      local weld = Instance.new("WeldConstraint", part)
      weld.Part0 = part
      weld.Part1 = workspace
      local ref = Instance.new("ObjectValue", model); ref.Name = "Ref"; ref.Value = part
      part.Changed:Connect(function() record("old-listener") end)
      local copy = model:Clone()
      local copyPart = copy:FindFirstChild("P")
      record("clone", copy ~= model, copy.Parent, copyPart ~= part, copyPart.Parent == copy)
      record("clone-data", copyPart:GetAttribute("QuestId"), copyPart:HasTag("Quest"))
      record("clone-ref-inside", copy:FindFirstChild("Ref").Value == copyPart)
      local copyWeld = copyPart:FindFirstChildOfClass("WeldConstraint")
      record("clone-weld", copyWeld.Part0 == copyPart, copyWeld.Part1 == workspace)
      copyPart.Transparency = 0.25
      record("clone-independent", part.Transparency, copyPart.Transparency)
      local locked = Instance.new("Part", workspace)
      locked.Archivable = false
      record("clone-archivable-false", locked:Clone())
      `,
      'clone',
    );
    expect(records).toEqual([
      ['clone', true, null, true, true],
      ['clone-data', 'q1', true],
      ['clone-ref-inside', true],
      ['clone-weld', true, true],
      ['clone-independent', 0, 0.25],
      ['clone-archivable-false', null],
    ]);
  });
});

describe('T07 Attributes/Tags/CollectionService', () => {
  it('propagasi AttributeChanged + sinyal per-attribute + tag added/removed', async () => {
    const { ctx, records, output } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      local cs = game:GetService("CollectionService")
      local part = Instance.new("Part", workspace); part.Name = "Pad"
      part.AttributeChanged:Connect(function(name) record("attr-changed", name, part:GetAttribute(name)) end)
      part:GetAttributeChangedSignal("Score"):Connect(function(v) record("score-signal", v) end)
      part:SetAttribute("Score", 10)
      part:SetAttribute("Score", 10)
      part:SetAttribute("Score", nil)
      record("attrs", part:GetAttribute("Score"), next(part:GetAttributes()))
      cs:GetInstanceAddedSignal("Quest"):Connect(function(inst) record("tag-added", inst.Name) end)
      cs:GetInstanceRemovedSignal("Quest"):Connect(function(inst) record("tag-removed", inst.Name) end)
      cs:AddTag(part, "Quest")
      record("tagged", #cs:GetTagged("Quest"), cs:HasTag(part, "Quest"), table.concat(cs:GetTags(part), ","))
      part:RemoveTag("Quest")
      record("untagged", #cs:GetTagged("Quest"))
      record("bad-attr", (pcall(function() part:SetAttribute("Bad", {}) end)))
      `,
      'attrs-tags',
    );
    expect(records).toEqual([
      ['attr-changed', 'Score', 10],
      ['score-signal', 10],
      ['attr-changed', 'Score', null],
      ['score-signal', null],
      ['attrs', null, null],
      ['tag-added', 'Pad'],
      ['tagged', 1, true, 'Quest'],
      ['tag-removed', 'Pad'],
      ['untagged', 0],
      ['bad-attr', false],
    ]);
    expect(output).toEqual([]);
    expect(ctx.telemetry().map((e) => e.api)).toContain('SetAttribute("Bad")');
  });
});

describe('T07 WaitForChild empat jalur', () => {
  it('existing tanpa yield; ditambah step berikut resume sekali', async () => {
    const { ctx, records } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      local here = Instance.new("Part", workspace); here.Name = "Here"
      record("existing", workspace:WaitForChild("Here") == here)
      task.spawn(function()
        local kid = workspace:WaitForChild("Later")
        record("later", kid.Name, kid.Parent == workspace)
      end)
      task.defer(function()
        local kid = Instance.new("Part")
        kid.Name = "Later"
        kid.Parent = workspace
        kid.Parent = nil
        local kid2 = Instance.new("Part", workspace)
        kid2.Name = "Later"
      end)
      `,
      'wait-existing',
    );
    expect(records).toEqual([['existing', true]]);
    await ctx.step(1 / 60);
    expect(records).toEqual([
      ['existing', true],
      ['later', 'Later', true],
    ]);
    await ctx.step(1 / 60);
    expect(records).toHaveLength(2);
    expect((await ctx.stats()).childWaiters).toBe(0);
  });

  it('timeout nil + warn; parent Destroy saat menunggu tidak bocor thread', async () => {
    const { ctx, records, output } = await makeContext(bundle([...root]));
    await ctx.run(
      `
      task.spawn(function()
        record("timeout", workspace:WaitForChild("Missing", 0.2))
      end)
      local folder = Instance.new("Folder", workspace); folder.Name = "Box"
      __box = folder
      task.spawn(function()
        record("destroyed-wait", folder:WaitForChild("Never"))
      end)
      `,
      'wait-timeout-setup',
    );
    await ctx.step(0.1);
    expect(records).toEqual([]);
    await ctx.step(0.1);
    expect(records).toEqual([['timeout', null]]);
    expect(
      output.some((e) => e.level === 'warn' && e.message.includes('Missing')),
    ).toBe(true);
    expect((await ctx.stats()).childWaiters).toBe(1);
    await ctx.run('__box:Destroy()', 'wait-destroy');
    expect(records).toEqual([
      ['timeout', null],
      ['destroyed-wait', null],
    ]);
    expect((await ctx.stats()).childWaiters).toBe(0);
    expect(
      output.some((e) => e.level === 'warn' && e.message.includes('Never')),
    ).toBe(true);
  });
});

const moduleBundle = bundle(
  [
    ...root,
    { id: 'game/replicatedstorage/counter', className: 'ModuleScript', name: 'Counter', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/nested', className: 'ModuleScript', name: 'Nested', parentId: 'game/replicatedstorage' },
    { id: 'game/serverscriptservice/secret', className: 'ModuleScript', name: 'Secret', parentId: 'game/serverscriptservice' },
    { id: 'game/replicatedstorage/circa', className: 'ModuleScript', name: 'CircA', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/circb', className: 'ModuleScript', name: 'CircB', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/broken', className: 'ModuleScript', name: 'Broken', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/slow', className: 'ModuleScript', name: 'Slow', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/crossa', className: 'ModuleScript', name: 'CrossA', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/crossb', className: 'ModuleScript', name: 'CrossB', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/marker', className: 'ModuleScript', name: 'Marker', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/gatea', className: 'ModuleScript', name: 'GateA', parentId: 'game/replicatedstorage' },
    { id: 'game/replicatedstorage/gateb', className: 'ModuleScript', name: 'GateB', parentId: 'game/replicatedstorage' },
  ],
  [
    {
      instanceId: 'game/replicatedstorage/counter',
      runContext: 'module',
      source: `
        local count = 0
        local module = {}
        function module.bump()
          count += 1
          return count
        end
        function module.get()
          return count
        end
        module.scriptName = script.Name
        return module
      `,
    },
    {
      instanceId: 'game/replicatedstorage/nested',
      runContext: 'module',
      source: `
        local Counter = require(game.ReplicatedStorage.Counter)
        local localOnly = "nested-local"
        return { counter = Counter, localOnly = localOnly, scriptName = script.Name }
      `,
    },
    {
      instanceId: 'game/serverscriptservice/secret',
      runContext: 'module',
      source: 'return { secret = true }',
    },
    {
      instanceId: 'game/replicatedstorage/circa',
      runContext: 'module',
      source: 'local B = require(game.ReplicatedStorage.CircB) return { b = B }',
    },
    {
      instanceId: 'game/replicatedstorage/circb',
      runContext: 'module',
      source: 'local A = require(game.ReplicatedStorage.CircA) return { a = A }',
    },
    {
      instanceId: 'game/replicatedstorage/broken',
      runContext: 'module',
      source: `
        script:SetAttribute("Executions", (script:GetAttribute("Executions") or 0) + 1)
        error("broken module")
      `,
    },
    {
      instanceId: 'game/replicatedstorage/slow',
      runContext: 'module',
      source: `
        script:SetAttribute("Executions", (script:GetAttribute("Executions") or 0) + 1)
        task.wait(0.1)
        return { slow = true }
      `,
    },
    {
      instanceId: 'game/replicatedstorage/crossa',
      runContext: 'module',
      source: `
        script:SetAttribute("Executions", (script:GetAttribute("Executions") or 0) + 1)
        task.wait(0)
        return { b = require(game.ReplicatedStorage.CrossB) }
      `,
    },
    {
      instanceId: 'game/replicatedstorage/crossb',
      runContext: 'module',
      source: `
        script:SetAttribute("Executions", (script:GetAttribute("Executions") or 0) + 1)
        task.wait(0)
        return { a = require(game.ReplicatedStorage.CrossA) }
      `,
    },
    {
      instanceId: 'game/replicatedstorage/marker',
      runContext: 'module',
      source: `
        task.wait(0)
        return { __requireError = "data" }
      `,
    },
    {
      instanceId: 'game/replicatedstorage/gatea',
      runContext: 'module',
      source: `
        task.wait(0)
        local ok, err = pcall(function()
          return require(game.ReplicatedStorage.CircA)
        end)
        return { ok = ok, err = tostring(err) }
      `,
    },
    {
      instanceId: 'game/replicatedstorage/gateb',
      runContext: 'module',
      source: `
        task.wait(0.1)
        return { name = "GateB" }
      `,
    },
  ],
);

describe('T07 require + isolasi konteks', () => {
  it('require dua kali referensi sama; nested require closure terpisah', async () => {
    const { ctx, records } = await makeContext(moduleBundle);
    await ctx.run(
      `
      local rs = game:GetService("ReplicatedStorage")
      local a = require(rs.Counter)
      local b = require(rs:WaitForChild("Counter"))
      record("same-ref", a == b, a.scriptName)
      record("bump", a.bump(), b.get())
      local nested = require(rs.Nested)
      record("nested", nested.counter == a, nested.localOnly, nested.scriptName)
      record("secret-server", require(game.ServerScriptService.Secret).secret)
      `,
      'require-same',
    );
    expect(records).toEqual([
      ['same-ref', true, 'Counter'],
      ['bump', 1, 1],
      ['nested', true, 'nested-local', 'Nested'],
      ['secret-server', true],
    ]);
  });

  it('circular error jelas tanpa stack overflow; modul error tidak mengotori cache', async () => {
    const { ctx, records } = await makeContext(moduleBundle);
    await ctx.run(
      `
      local rs = game.ReplicatedStorage
      local ok, err = pcall(function() return require(rs.CircA) end)
      record("circular", ok, string.find(tostring(err), "circular require") ~= nil,
        string.find(tostring(err), "CircA") ~= nil, string.find(tostring(err), "CircB") ~= nil)
      local ok2, err2 = pcall(function() return require(rs.CircA) end)
      record("circular-again", ok2, string.find(tostring(err2), "circular require") ~= nil)
      local ok3 = pcall(function() return require(rs.Broken) end)
      local ok4 = pcall(function() return require(rs.Broken) end)
      record("broken", ok3, ok4, rs.Broken:GetAttribute("Executions"))
      record("require-nonmodule", (pcall(function() return require(workspace) end)))
      record("require-string", (pcall(function() return require("Counter") end)))
      `,
      'require-errors',
    );
    expect(records).toEqual([
      ['circular', false, true, true, true],
      ['circular-again', false, true],
      ['broken', false, false, 2],
      ['require-nonmodule', false],
      ['require-string', false],
    ]);
  });

  it('require konkuren saat modul yield: eksekusi sekali, hasil sama', async () => {
    const { ctx, records } = await makeContext(moduleBundle);
    await ctx.run(
      `
      local rs = game.ReplicatedStorage
      local first
      task.spawn(function()
        first = require(rs.Slow)
        record("first", first.slow)
      end)
      task.spawn(function()
        local second = require(rs.Slow)
        record("second", second == first, rs.Slow:GetAttribute("Executions"))
      end)
      `,
      'require-concurrent',
    );
    expect(records).toEqual([]);
    await ctx.step(0.1);
    expect(records).toEqual([['first', true]]);
    await ctx.step(0);
    expect(records).toEqual([
      ['first', true],
      ['second', true, 1],
    ]);
  });

  it.each([
    {
      name: 'pesan biasa',
      failure: 'error("modul gagal")',
      message: /modul gagal$/,
    },
    {
      name: 'metamethod format gagal',
      failure: 'error(setmetatable({}, { __tostring = function() error("gagal format") end }))',
      message: /error Luau \(table\)$/,
    },
    {
      name: 'metamethod format berhasil',
      failure: 'error(setmetatable({}, { __tostring = function() return "modul gagal dengan pesan khusus" end }))',
      message: /modul gagal dengan pesan khusus$/,
    },
  ])('require konkuren gagal ($name): owner dan waiter lanjut, retry tersimpan', async ({ failure, message }) => {
    const moduleId = 'game/replicatedstorage/retry';
    const { ctx, records, output } = await makeContext(bundle([
      ...root,
      { id: moduleId, className: 'ModuleScript', name: 'Retry', parentId: 'game/replicatedstorage' },
    ], [{
      instanceId: moduleId,
      runContext: 'module',
      source: `
        local executions = (script:GetAttribute("Executions") or 0) + 1
        script:SetAttribute("Executions", executions)
        if executions == 1 then
          task.wait()
          ${failure}
        end
        return { answer = 42 }
      `,
    }]));
    await ctx.run(`
      local target = game.ReplicatedStorage.Retry
      local function attempt(role)
        task.spawn(function()
          local ok, err = pcall(require, target)
          record(role, ok, err)
        end)
      end
      attempt("owner")
      attempt("waiter")
      record("loading", target:GetAttribute("Executions"))
    `, 'require-failure-concurrent');
    const loading = ['loading', 1];
    const owner = ['owner', false, expect.stringMatching(message)];
    expect(records).toEqual([loading]);
    // Langkah tetap terbatas: owner menyelesaikan wait, lalu waiter di-resume lewat defer.
    await ctx.step(0);
    expect(records).toEqual([loading, owner]);
    await ctx.step(0);
    await ctx.run(`
      task.spawn(function()
        local target = game.ReplicatedStorage.Retry
        local result = require(target)
        record("retry", result.answer, require(target) == result, target:GetAttribute("Executions"))
      end)
    `, 'require-failure-retry');
    expect(records).toEqual([
      loading,
      owner,
      ['waiter', false, expect.stringMatching(message)],
      ['retry', 42, true, 2],
    ]);
    expect(ctx.scriptErrors()).toEqual([]);
    expect(output).toEqual([]);
  });

  it('circular lintas coroutine: tidak deadlock, dua caller error, cache bisa retry', async () => {
    const { ctx, records } = await makeContext(moduleBundle);
    await ctx.run(
      `
      local rs = game.ReplicatedStorage
      local function attempt(tag)
        task.spawn(function()
          local ok, err = pcall(function() return require(rs.CrossA) end)
          record(tag .. "-a", ok,
            string.find(tostring(err), "circular require") ~= nil,
            string.find(tostring(err), "CrossA") ~= nil,
            string.find(tostring(err), "CrossB") ~= nil)
        end)
        task.spawn(function()
          local ok, err = pcall(function() return require(rs.CrossB) end)
          record(tag .. "-b", ok,
            string.find(tostring(err), "circular require") ~= nil,
            string.find(tostring(err), "CrossA") ~= nil,
            string.find(tostring(err), "CrossB") ~= nil)
        end)
      end
      attempt("first")
      __attempt = attempt
      `,
      'require-cross-coroutine',
    );
    // Bounded steps: deadlock = records tidak pernah lengkap.
    for (let i = 0; i < 4 && records.length < 2; i++) await ctx.step(0);
    expect(records).toHaveLength(2);
    expect(records).toEqual(
      expect.arrayContaining([
        ['first-a', false, true, true, true],
        ['first-b', false, true, true, true],
      ]),
    );
    // Cache tidak macet di state loading: retry mengeksekusi ulang.
    await ctx.run('__attempt("retry")', 'require-cross-retry');
    for (let i = 0; i < 4 && records.length < 4; i++) await ctx.step(0);
    expect(records).toHaveLength(4);
    await ctx.run(
      'record("executions", game.ReplicatedStorage.CrossA:GetAttribute("Executions"), game.ReplicatedStorage.CrossB:GetAttribute("Executions"))',
      'require-cross-executions',
    );
    expect(records[4]).toEqual(['executions', 2, 2]);
  });

  it('hasil modul berbentuk {__requireError=...} adalah data valid untuk owner+waiter+cache', async () => {
    const { ctx, records } = await makeContext(moduleBundle);
    await ctx.run(
      `
      local rs = game.ReplicatedStorage
      local ownerValue
      task.spawn(function()
        local ok, value = pcall(function() return require(rs.Marker) end)
        ownerValue = value
        record("owner", ok, value and value.__requireError)
      end)
      task.spawn(function()
        local ok, value = pcall(function() return require(rs.Marker) end)
        local cached = require(rs.Marker)
        record("waiter", ok, value and value.__requireError,
          value == ownerValue, cached == ownerValue)
      end)
      `,
      'require-marker-data',
    );
    for (let i = 0; i < 4 && records.length < 2; i++) await ctx.step(0);
    expect(records).toEqual([
      ['owner', true, 'data'],
      ['waiter', true, 'data', true, true],
    ]);
  });

  it('rantai circular per-coroutine: modul coroutine lain yang belum selesai tidak ikut', async () => {
    const { ctx, records } = await makeContext(moduleBundle);
    await ctx.run(
      `
      local rs = game.ReplicatedStorage
      task.spawn(function()
        local gate = require(rs.GateA)
        record("gate-a", gate.ok,
          string.find(gate.err, "GateA") ~= nil,
          string.find(gate.err, "GateB") ~= nil,
          string.find(gate.err, "CircA") ~= nil,
          string.find(gate.err, "CircB") ~= nil)
      end)
      task.spawn(function()
        record("gate-b", require(rs.GateB).name)
      end)
      `,
      'require-stack-per-coroutine',
    );
    await ctx.step(0);
    expect(records).toEqual([['gate-a', false, true, false, true, true]]);
    await ctx.step(0.1);
    expect(records).toEqual([
      ['gate-a', false, true, false, true, true],
      ['gate-b', 'GateB'],
    ]);
  });

  it('server/client terisolasi: tree + state modul + secret tidak terlihat client', async () => {
    const output: OutputEntry[] = [];
    const records: unknown[][] = [];
    const contexts = await PlaytestContexts.create(moduleBundle, {
      hostFunctions: {
        record: (...args: unknown[]) => {
          records.push(args);
        },
      },
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => contexts.destroy());
    await contexts.server.run(
      `
      local counter = require(game.ReplicatedStorage.Counter)
      counter.bump(); counter.bump()
      local part = Instance.new("Part", workspace); part.Name = "ServerOnly"
      record("server", counter.get(), workspace:FindFirstChild("ServerOnly") ~= nil)
      `,
      'server-mutate',
    );
    await contexts.client.run(
      `
      local counter = require(game.ReplicatedStorage.Counter)
      record("client", counter.get(), workspace:FindFirstChild("ServerOnly"))
      record("client-runservice",
        game:GetService("RunService"):IsClient(),
        game:GetService("RunService"):IsServer())
      record("client-secret",
        (pcall(function() return require(game.ServerScriptService.Secret) end)))
      `,
      'client-read',
    );
    expect(records).toEqual([
      ['server', 2, true],
      ['client', 0, null],
      ['client-runservice', true, false],
      ['client-secret', false],
    ]);
    const telemetry = contexts.telemetry();
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0]?.context).toBe('client');
    expect(telemetry[0]?.api).toContain('require(ServerScriptService.Secret)');
    expect(output.filter((e) => e.level === 'error')).toEqual([]);
  });
});

describe('T07 script bundle jalan per konteks', () => {
  it('server/client script: local script benar, require dari script, FireClient tanpa player error', async () => {
    const b = bundle(
      [
        ...root,
        { id: 'game/replicatedstorage/counter', className: 'ModuleScript', name: 'Counter', parentId: 'game/replicatedstorage' },
        { id: 'game/replicatedstorage/scorechanged', className: 'RemoteEvent', name: 'ScoreChanged', parentId: 'game/replicatedstorage' },
        { id: 'game/serverscriptservice/main', className: 'Script', name: 'Main', parentId: 'game/serverscriptservice' },
        { id: 'game/workspace/clientmain', className: 'LocalScript', name: 'ClientMain', parentId: 'game/workspace' },
      ],
      [
        {
          instanceId: 'game/replicatedstorage/counter',
          runContext: 'module',
          source: 'return { value = 42 }',
        },
        {
          instanceId: 'game/serverscriptservice/main',
          runContext: 'server',
          source: `
            --!strict
            local counter = require(game.ReplicatedStorage.Counter)
            record("server-script", script.Name, script.Parent.Name, counter.value)
            local ok = pcall(function()
              game.ReplicatedStorage.ScoreChanged:FireClient()
            end)
            record("remote-no-player", ok)
          `,
        },
        {
          instanceId: 'game/workspace/clientmain',
          runContext: 'client',
          source: `
            record("client-script", script.Name, game:GetService("RunService"):IsClient())
          `,
        },
      ],
    );
    const records: unknown[][] = [];
    const contexts = await PlaytestContexts.create(b, {
      hostFunctions: {
        record: (...args: unknown[]) => {
          records.push(args);
        },
      },
    });
    cleanups.push(() => contexts.destroy());
    const started = await contexts.runBundleScripts();
    expect(started).toEqual({ server: 1, client: 1 });
    expect(records).toEqual([
      ['server-script', 'Main', 'ServerScriptService', 42],
      ['remote-no-player', false],
      ['client-script', 'ClientMain', true],
    ]);
    expect(contexts.telemetry()).toEqual([]);
  });
});
