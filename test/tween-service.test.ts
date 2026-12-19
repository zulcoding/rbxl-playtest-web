import { afterEach, describe, expect, it } from 'vitest';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { DataModelContext } from '../src/luau/DataModel';
import type { OutputEntry } from '../src/luau/ILuauEngine';

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length > 0) cleanups.pop()?.(); });
const typed = (type: string, value: unknown) => ({ $type: type, value });
const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  { id: 'game/workspace/pad', className: 'Part', name: 'Pad', parentId: 'game/workspace',
    properties: { Size: typed('Vector3', [4, 1, 4]),
      CFrame: typed('CFrame', { position: [0, 0, 0], rotation: [1,0,0,0,1,0,0,0,1] }),
      Anchored: true } },
  { id: 'game/workspace/img', className: 'ImageLabel', name: 'Img', parentId: 'game/workspace' },
  { id: 'game/workspace/emit', className: 'ParticleEmitter', name: 'Emit', parentId: 'game/workspace' },
];
async function makeContext() {
  const output: OutputEntry[] = []; const records: unknown[][] = [];
  const bundle: PlaytestBundle = { schemaVersion: 1,
    meta: { gameName: 'TweenFixture', exportedAt: '2026-12-19T00:00:00Z', exporterVersion: '0.1.0' },
    instances: root, scripts: [], assets: [] };
  const ctx = await DataModelContext.create(bundle, 'server', {
    hostFunctions: { record: (...a: unknown[]) => records.push(a) },
    onOutput: (e) => output.push(e) });
  cleanups.push(() => ctx.destroy());
  return { ctx, output, records };
}

describe('slice22 TweenService', () => {
  it('GetValue easing + clamp + validasi', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      record("linear", TS:GetValue(0.25, Enum.EasingStyle.Linear, Enum.EasingDirection.In))
      record("quad-in", TS:GetValue(0.5, Enum.EasingStyle.Quad, Enum.EasingDirection.In))
      record("quad-out", TS:GetValue(0.5, Enum.EasingStyle.Quad, Enum.EasingDirection.Out))
      record("quad-inout", TS:GetValue(0.5, Enum.EasingStyle.Quad, Enum.EasingDirection.InOut))
      record("clamp", TS:GetValue(-1, Enum.EasingStyle.Linear, Enum.EasingDirection.In),
        TS:GetValue(2, Enum.EasingStyle.Linear, Enum.EasingDirection.In))
      record("bad", (pcall(function() return TS:GetValue(0/0, Enum.EasingStyle.Linear, Enum.EasingDirection.In) end)),
        (pcall(function() return TS:GetValue(0.5, Enum.EasingDirection.In, Enum.EasingDirection.In) end)),
        (pcall(function() return TS:GetValue(0.5, Enum.EasingStyle.Linear, Enum.EasingStyle.Linear) end)))
    `, 'getvalue');
    expect(records).toContainEqual(['linear', 0.25]);
    expect(records).toContainEqual(['quad-in', 0.25]);
    expect(records).toContainEqual(['quad-out', 0.75]);
    expect(records).toContainEqual(['quad-inout', 0.5]);
    expect(records).toContainEqual(['clamp', 0, 1]);
    expect(records).toContainEqual(['bad', false, false, false]);
  });

  it('Delayed: Pause tidak berpengaruh, countdown jalan -> Playing -> Completed', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      local t = TS:Create(workspace.Pad,
        TweenInfo.new(0.2, Enum.EasingStyle.Linear, Enum.EasingDirection.In, 0, false, 0.3),
        { Transparency = 1 })
      t.Completed:Connect(function(s) record("done", tostring(s)) end)
      t:Play()
      record("delayed", tostring(t.PlaybackState), workspace.Pad.Transparency)
      t:Pause()
      record("pause-noop", tostring(t.PlaybackState))
      task.delay(0.35, function()
        record("playing", tostring(t.PlaybackState)) end)
      record("readonly",
        (pcall(function() t.ClassName = "Part" end)),
        (pcall(function() t.PlaybackState = Enum.PlaybackState.Playing end)),
        (pcall(function() t.Completed = nil end)),
        (pcall(function() t.Name = {} end)),
        (pcall(function() t.Parent = workspace end)),
        (pcall(function() t.Play = nil end)), t.ClassName, t.Name)
    `, 'delay');
    for (let i = 0; i < 8; i++) await ctx.step(0.1);
    await ctx.run('record("final", workspace.Pad.Transparency)', 'final');
    expect(records).toContainEqual(['delayed', 'Enum.PlaybackState.Delayed', 0]);
    expect(records).toContainEqual(['pause-noop', 'Enum.PlaybackState.Delayed']);
    expect(records).toContainEqual(['playing', 'Enum.PlaybackState.Playing']);
    expect(records).toContainEqual(['readonly', false, false, false, false, false, false, 'Tween', 'Tween']);
    expect(records).toContainEqual(['done', 'Enum.PlaybackState.Completed']);
    expect(records).toContainEqual(['final', 1]);
  });

  it('TweenInfo validasi + goal finite', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      record("bad-info",
        (pcall(function() return TweenInfo.new(-1) end)),
        (pcall(function() return TweenInfo.new(0/0) end)),
        (pcall(function() return TweenInfo.new(1, nil, nil, -2) end)),
        (pcall(function() return TweenInfo.new(1, nil, nil, 0.5) end)),
        (pcall(function() return TweenInfo.new(1, nil, nil, 0, "yes") end)),
        (pcall(function() return TweenInfo.new(1, nil, nil, 0, false, -1) end)),
        (pcall(function() return TweenInfo.new(false) end)),
        (pcall(function() return TweenInfo.new(1, nil, nil, false) end)))
      record("ok-info", TweenInfo.new(0).Time, TweenInfo.new(1, nil, nil, -1).RepeatCount)
      record("bad-goal", (pcall(function()
        return TS:Create(workspace.Pad, TweenInfo.new(1), { Transparency = math.huge }) end)))
    `, 'info');
    expect(records).toContainEqual(['bad-info', false, false, false, false, false, false, false, false]);
    expect(records).toContainEqual(['ok-info', 0, -1]);
    expect(records).toContainEqual(['bad-goal', false]);
  });

  it('identitas Tween + Destroy idempoten + Play sesudah Destroy error', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      local t = TS:Create(workspace.Pad, TweenInfo.new(1), { Transparency = 1 })
      record("identity", t.ClassName, t.Name, t:IsA("Tween"), t:IsA("Instance"), t:IsA("Part"), t:IsA("TweenBase"))
      local signal = t.Completed
      local conn = signal:Connect(function(s) record("cancelled", tostring(s)) end)
      t:Play(); t:Destroy(); t:Destroy()
      record("conn", conn.Connected, signal == t.Completed)
      record("after", tostring(t.PlaybackState),
        (pcall(function() t:Play() end)))
    `, 'destroy');
    await ctx.step(0.1);
    expect(records).toContainEqual(['identity', 'Tween', 'Tween', true, true, false, true]);
    expect(records).toContainEqual(['cancelled', 'Enum.PlaybackState.Cancelled']);
    expect(records).toContainEqual(['after', 'Enum.PlaybackState.Cancelled', false]);
    expect(records.filter((r) => r[0] === 'cancelled')).toHaveLength(1);
    expect(records).toContainEqual(['conn', false, true]);
  });

  it('goal Rect + NumberRange terinterpolasi', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      workspace.Img.SliceCenter = Rect.new(0, 0, 10, 20)
      workspace.Emit.Lifetime = NumberRange.new(1, 3)
      local a = TS:Create(workspace.Img, TweenInfo.new(0.2, Enum.EasingStyle.Linear),
        { SliceCenter = Rect.new(10, 20, 30, 60) })
      local b = TS:Create(workspace.Emit, TweenInfo.new(0.2, Enum.EasingStyle.Linear),
        { Lifetime = NumberRange.new(3, 7) })
      a:Play(); b:Play()
    `, 'rect-range');
    await ctx.step(0.1);
    await ctx.run(`
      record("mid", workspace.Img.SliceCenter.Min.X, workspace.Img.SliceCenter.Max.Y,
        workspace.Emit.Lifetime.Min, workspace.Emit.Lifetime.Max)
    `, 'rect-range-mid');
    await ctx.step(0.1); await ctx.step(0.05);
    await ctx.run(`
      record("end", workspace.Img.SliceCenter.Min.X, workspace.Img.SliceCenter.Max.Y,
        workspace.Emit.Lifetime.Min, workspace.Emit.Lifetime.Max)
    `, 'rect-range-end');
    expect(records).toContainEqual(['mid', 5, 40, 2, 5]);
    expect(records).toContainEqual(['end', 10, 60, 3, 7]);
  });

  it('konflik membatalkan tween Delayed lama', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      local old = TS:Create(workspace.Pad,
        TweenInfo.new(1, Enum.EasingStyle.Linear, Enum.EasingDirection.In, 0, false, 5),
        { Transparency = 1 })
      old.Completed:Connect(function(s) record("old", tostring(s)) end)
      old:Play()
      local new = TS:Create(workspace.Pad, TweenInfo.new(0.1, Enum.EasingStyle.Linear),
        { Transparency = 0.5 })
      new:Play()
    `, 'conflict-delayed');
    await ctx.step(0.1); await ctx.step(0.05);
    expect(records).toContainEqual(['old', 'Enum.PlaybackState.Cancelled']);
  });
  it('delay habis tepat di batas step langsung Playing', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      local t = TS:Create(workspace.Pad,
        TweenInfo.new(0.5, Enum.EasingStyle.Linear, Enum.EasingDirection.In, 0, false, 0.125),
        { Transparency = 1 })
      t:Play()
      task.delay(0.125, function() record("state", tostring(t.PlaybackState)) end)
    `, 'exact-delay');
    await ctx.step(0.125); await ctx.step(0.01);
    expect(records).toContainEqual(['state', 'Enum.PlaybackState.Playing']);
  });
  it('durasi nol + delay tepat step langsung Completed', async () => {
    const { ctx, records } = await makeContext();
    await ctx.run(`
      local TS = game:GetService("TweenService")
      local t = TS:Create(workspace.Pad,
        TweenInfo.new(0, Enum.EasingStyle.Linear, Enum.EasingDirection.In, 0, false, 0.125),
        { Transparency = 1 })
      t.Completed:Connect(function(s) record("done", tostring(s)) end)
      t:Play()
    `, 'zero-duration');
    await ctx.step(0.0625);
    await ctx.run('record("mid", workspace.Pad.Transparency)', 'zero-mid');
    await ctx.step(0.0625);
    await ctx.run('record("final", workspace.Pad.Transparency)', 'zero-final');
    await ctx.step(0.01);
    expect(records).toContainEqual(['mid', 0]);
    expect(records).toContainEqual(['done', 'Enum.PlaybackState.Completed']);
    expect(records).toContainEqual(['final', 1]);
  });
});
