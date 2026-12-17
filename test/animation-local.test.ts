import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import { CharacterController } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  applyDirtyToScene, buildScene, disposeScene, type BuildOptions,
} from '../src/render/scene';
import {
  blendTrackSamples, parseAnimationClip, poseEasing, sampleClip,
  type LocalAnimations,
} from '../src/animation/animation';
import { StudioEditModel } from '../src/studio/editModel';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import animationFixture from './fixtures/animation-local-bundle.json';
import waveClip from './fixtures/assets-local/wave.json';

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const WS = 'ws';
const rotX = (t: number) => [1, 0, 0, 0, Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t)];
const node = (id: string, className: string, parentId: string | null,
  name = id, properties?: BundleInstance['properties']): BundleInstance => ({
  id, name, className, parentId, ...(properties ? { properties } : {}),
});
const v3 = (value: [number, number, number]) => ({ $type: 'Vector3', value });
const en = (enumName: string, name: string) => ({ $type: 'Enum', value: { enum: enumName, name } });
const partProps = (position: [number, number, number]) => ({
  Anchored: true,
  CFrame: { $type: 'CFrame', value: { position, rotation: IDENTITY } },
  Size: v3([1, 2, 1]), Color: { $type: 'Color3', value: [1, 0.8, 0.2] },
});
const R6_LIMBS = ['Head', 'Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg'];
const R15_LIMBS = ['Head', 'UpperTorso', 'LowerTorso', 'LeftUpperArm',
  'LeftLowerArm', 'LeftHand', 'RightUpperArm', 'RightLowerArm', 'RightHand',
  'LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot', 'RightUpperLeg',
  'RightLowerLeg', 'RightFoot'];
function npc(id: string, rig: 'R6' | 'R15', x = 0): BundleInstance[] {
  const limbs = rig === 'R6' ? R6_LIMBS : R15_LIMBS;
  return [
    node(id, 'Model', WS, id),
    node(`${id}/humanoid`, 'Humanoid', id, 'Humanoid',
      { RigType: en('HumanoidRigType', rig) }),
    node(`${id}/humanoid/animator`, 'Animator', `${id}/humanoid`, 'Animator'),
    node(`${id}/hrp`, 'Part', id, 'HumanoidRootPart', partProps([x, 3, 0])),
    ...limbs.map((limb) => node(`${id}/${limb}`, 'Part', id, limb,
      partProps([x, limb === 'Head' ? 4.6 : 3, 0]))),
  ];
}
const bundle = (...instances: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1,
  meta: { gameName: 'Animation', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
  instances: [node('game', 'DataModel', null), node(WS, 'Workspace', 'game', 'Workspace'),
    node('storage', 'ServerStorage', 'game', 'ServerStorage'),
    node('replicated', 'ReplicatedStorage', 'game', 'ReplicatedStorage'),
    node('sound-service', 'SoundService', 'game', 'SoundService'), ...instances],
  scripts: [],
  assets: [{ assetId: 'rbxassetid://wave', kind: 'animation', placeholder: false, localPath: 'assets/wave.json' }],
} as unknown as PlaytestBundle);
const dirty = (id: string, className: string, parentId: string | null,
  props: DirtyEntry['props'], changed: string[], destroyed = false,
  name = id): DirtyEntry => ({
  id, name, className, parentId, props, changed, destroyed,
  characterPart: false, gui: false, inWorkspace: !destroyed,
  positionChanged: false,
});
const trackDirty = (animatorId: string, sourceId: string,
  commands: string[], extra: Record<string, unknown> = {},
  changed = ['Play'], id = 'runtime:server:1', ordinal = 1) => dirty(
  id, 'AnimationTrack', null, {
    Animation: {
      animatorId, sourceId, sourceKind: 'animation', ordinal,
      isPlaying: true, length: 1, speed: 1, looped: true,
      priority: 'Action', timePosition: 0, weightCurrent: 0,
      weightTarget: 1, commands, ...extra,
    },
  }, changed, false, 'Wave');

const scenes: THREE.Scene[] = [];
function build(input: PlaytestBundle, options?: BuildOptions) {
  const loadedUrls: string[] = [];
  const built = buildScene(input, {
    loadMeshObject: async () => new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()),
    loadDecalImage: async () => new THREE.Texture(),
    loadAnimationClip: async (url) => {
      loadedUrls.push(url);
      return structuredClone(waveClip);
    },
    ...options,
  });
  scenes.push(built.scene);
  return {
    ...built, loadedUrls,
    apply: (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries),
    animations: built.scene.userData.localAnimations as LocalAnimations,
  };
}
afterEach(() => { for (const scene of scenes.splice(0)) disposeScene(scene); });

describe('Animation + Animator keyframe lokal (ADR-0052)', () => {
  it('parser klip: valid, nested pose, quaternion, invalid ditolak', () => {
    const clip = parseAnimationClip(waveClip)!;
    expect(clip).toMatchObject({ name: 'Wave', loop: true, priority: 'Action', length: 1 });
    expect(clip.keyframes).toHaveLength(3);
    const nested = parseAnimationClip({
      loop: false, priority: 'Core',
      keyframes: [{ time: 0, poses: [{
        name: 'Torso', quaternion: [0, 0, 0, 1],
        children: [{ name: 'Head', quaternion: [0, 0, 0, 1] }],
      }] }],
    })!;
    expect(nested.loop).toBe(false);
    expect(nested.priority).toBe('Core');
    expect(nested.keyframes[0]!.poses.map((pose) => pose.name)).toEqual(['Torso', 'Head']);
    expect(parseAnimationClip(null)).toBeNull();
    expect(parseAnimationClip({ keyframes: [] })).toBeNull();
    expect(parseAnimationClip({ keyframes: [{ time: -1, poses: [] }] })).toBeNull();
    expect(parseAnimationClip({ keyframes: [{ time: 0, poses: [{ name: 'Head', weight: 'x' }] }] })).toBeNull();
  });

  it('easing + sampling pose + blend priority/weight + mapping R6/R15', () => {
    expect(poseEasing('Linear', 'In', 0.25)).toBe(0.25);
    expect(poseEasing('Constant', 'In', 0.99)).toBe(0);
    expect(poseEasing('Constant', 'In', 1)).toBe(1);
    expect(poseEasing('Cubic', 'In', 0.5)).toBeCloseTo(0.125);
    expect(poseEasing('Cubic', 'Out', 0.5)).toBeCloseTo(0.875);
    expect(poseEasing('Bounce', 'Out', 1)).toBeCloseTo(1);
    const clip = parseAnimationClip(waveClip)!;
    const mid = sampleClip(clip, 0.5);
    const euler = new THREE.Euler().setFromQuaternion(mid.get('RightArm')!.quaternion);
    expect(euler.x).toBeCloseTo(-2.4, 5);
    // Priority tinggi menang penuh; weight 0,5 -> coverage 0,5.
    const low = parseAnimationClip({ keyframes: [
      { time: 0, poses: [{ name: 'RightArm', cframe: { rotation: rotX(1) } }] },
    ] })!;
    const blended = blendTrackSamples([
      { poses: sampleClip(low, 0), priority: 'Idle', weight: 1, seq: 1 },
      { poses: sampleClip(clip, 0.5), priority: 'Action', weight: 0.5, seq: 2 },
    ], 'R6');
    expect(blended.get('RightArm')!.coverage).toBe(1);
    const onlyLow = blendTrackSamples([
      { poses: sampleClip(clip, 0.5), priority: 'Action', weight: 0.5, seq: 1 },
    ], 'R15');
    // Pose R6 RightArm -> R15 RightUpperArm.
    expect(onlyLow.get('RightUpperArm')!.coverage).toBeCloseTo(0.5);
    // Rantai R15 -> R6 RightArm terkomposisi.
    const chain = parseAnimationClip({ keyframes: [{ time: 0, poses: [
      { name: 'RightUpperArm', cframe: { rotation: rotX(-1) } },
      { name: 'RightLowerArm', cframe: { rotation: rotX(-0.5) } },
      { name: 'HumanoidRootPart', cframe: { rotation: rotX(2) } },
    ] }] })!;
    const r6 = blendTrackSamples([
      { poses: sampleClip(chain, 0), priority: 'Action', weight: 1, seq: 1 },
    ], 'R6');
    const chainEuler = new THREE.Euler().setFromQuaternion(r6.get('RightArm')!.quaternion);
    expect(chainEuler.x).toBeCloseTo(-1.5, 5);
    expect(r6.has('HumanoidRootPart' as never)).toBe(false);
  });

  it('fixture: accounting Animation/Animator/KS, cache satu URL, placeholder', async () => {
    const input = structuredClone(animationFixture) as unknown as PlaytestBundle;
    const built = build(input);
    await built.ready;
    const r = built.report;
    expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);
    expect(r.byClass.Animation).toEqual({ rendered: 2, fallback: 1, nonRendered: 0 });
    expect(r.byClass.Animator).toEqual({ rendered: 0, fallback: 0, nonRendered: 2 });
    expect(r.byClass.KeyframeSequence).toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(r.byClass.Pose!.nonRendered).toBe(9);
    expect(r.localAnimationsLoaded).toBe(2);
    expect(r.warnings.map((w) => w.code)).toContain('animation-placeholder');
    expect(built.loadedUrls).toEqual(['/test/fixtures/assets-local/wave.json']);
    expect(built.animations.stats()).toMatchObject({
      total: 3, loaded: 2, placeholders: 1, tracks: 0, playing: 0,
    });
  });

  it('manifest cloud/traversal/ekstensi ditolak validator + registry tanpa load', async () => {
    for (const localPath of [
      'https://example.com/wave.json', '//example.com/wave.json',
      '../wave.json', 'assets/wave.exe', 'assets/wave.json?x=1',
    ]) {
      const input = bundle(...npc('npc', 'R6'),
        node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
          { AnimationId: 'rbxassetid://wave' }));
      input.assets = [{ assetId: 'rbxassetid://wave', kind: 'animation', placeholder: false, localPath }];
      expect(validateBundleSemantics(input).join(' ')).toContain('forbidden localPath');
      const built = build(input);
      await built.ready;
      expect(built.loadedUrls).toEqual([]);
      expect(built.animations.stats().placeholders).toBe(1);
      expect(built.report.byClass.Animation).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    }
  });

  it('dirty Play/loop/marker/keyframe, seek, speed reverse, stop fade, ended', async () => {
    const input = bundle(...npc('npc', 'R6'),
      node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
        { AnimationId: 'rbxassetid://wave' }));
    const built = build(input);
    await built.ready;
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    let stats = built.animations.stats();
    expect(stats).toMatchObject({ tracks: 1, playing: 1 });
    expect(stats.trackList[0]).toMatchObject({
      name: 'Wave', length: 1, looped: true, priority: 'Action', rigType: 'R6',
    });
    built.animations.update(0.5);
    stats = built.animations.stats();
    expect(stats.trackList[0]!.timePosition).toBeCloseTo(0.5);
    expect(stats.rigs[0]!.pose.RightArm!.coverage).toBe(1);
    expect(stats.rigs[0]!.pose.RightArm!.rotationX).toBeCloseTo(-2.4, 3);
    let events = built.animations.drainEvents();
    expect(events.map((e) => e.kind)).toContain('keyframeReached');
    expect(events.map((e) => e.kind)).toContain('markerReached');
    // Loop wrap: DidLoop + marker terlewati lagi.
    built.animations.update(0.6);
    events = built.animations.drainEvents();
    expect(events.filter((e) => e.kind === 'didLoop')).toHaveLength(1);
    expect(built.animations.stats().trackList[0]!.timePosition).toBeCloseTo(0.1);
    // Seek + reverse.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Seek:0.5', 'AdjustSpeed:-1'], { speed: -1 }, ['TimePosition', 'AdjustSpeed']));
    built.animations.update(0.25);
    expect(built.animations.stats().trackList[0]!.timePosition).toBeCloseTo(0.25);
    // Stop fade 0,2: Stopped sesudah fade, pose dilepas.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Stop:0.2'], { isPlaying: false }, ['Stop']));
    built.animations.update(0.1);
    expect(built.animations.stats().rigs[0]!.pose.RightArm!.coverage).toBeCloseTo(0.5);
    built.animations.update(0.1);
    events = built.animations.drainEvents();
    expect(events.map((e) => e.kind)).toContain('stopped');
    expect(built.animations.stats()).toMatchObject({ playing: 0 });
    expect(built.animations.stats().rigs).toHaveLength(0);
    // Non-loop ended.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Play:0:1:1'], { looped: false }, ['Play', 'Looped']));
    built.animations.update(1);
    events = built.animations.drainEvents();
    expect(events.map((e) => e.kind)).toContain('ended');
    expect(built.animations.stats().playing).toBe(0);
  });

  it('capture advance deterministik sekali 0,5 detik', async () => {
    const input = bundle(...npc('npc', 'R15'),
      node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
        { AnimationId: 'rbxassetid://wave' }));
    const built = build(input);
    await built.ready;
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    built.animations.setCaptureMode(true);
    built.animations.update(1);
    expect(built.animations.stats().trackList[0]!.timePosition).toBe(0);
    built.animations.advanceCapture();
    built.animations.advanceCapture();
    const stats = built.animations.stats();
    expect(stats.captureFrozen).toBe(true);
    expect(stats.trackList[0]!.timePosition).toBeCloseTo(0.5);
    expect(stats.rigs[0]!.pose.RightUpperArm!.rotationX).toBeCloseTo(-2.4, 3);
  });

  it('lifecycle: reparent Animator ke storage menahan, destroy melepas pose', async () => {
    const input = bundle(...npc('npc', 'R6'),
      node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
        { AnimationId: 'rbxassetid://wave' }));
    const built = build(input);
    await built.ready;
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    built.animations.update(0.5);
    expect(built.animations.stats().rigs).toHaveLength(1);
    built.apply(dirty('npc/humanoid/animator', 'Animator', 'storage',
      { Animation: {} }, ['Parent'], false, 'Animator'));
    built.animations.update(0.5);
    let stats = built.animations.stats();
    expect(stats.trackList[0]!.timePosition).toBeCloseTo(0.5);
    expect(stats.rigs).toHaveLength(0);
    built.apply(dirty('npc/humanoid/animator', 'Animator', 'npc/humanoid',
      { Animation: {} }, ['Parent'], false, 'Animator'));
    built.animations.update(0.25);
    expect(built.animations.stats().trackList[0]!.timePosition).toBeCloseTo(0.75);
    built.apply(dirty('npc/humanoid/animator', 'Animator', null,
      { Animation: {} }, ['Destroyed'], true, 'Animator'));
    stats = built.animations.stats();
    expect(stats).toMatchObject({ tracks: 0, playing: 0 });
    expect(stats.rigs).toHaveLength(0);
  });

  it('Studio: buat kelas animasi', () => {
    const model = new StudioEditModel(bundle(...npc('npc', 'R6')));
    const animId = model.createInstance('Animation', 'npc/humanoid/animator');
    expect(model.byId(animId)!.properties).toMatchObject({ AnimationId: '' });
    const ksId = model.createInstance('KeyframeSequence', 'replicated');
    expect(model.byId(ksId)!.properties).toMatchObject({ Loop: true, AuthoredHipHeight: 2 });
    const kfId = model.createInstance('Keyframe', ksId);
    const poseId = model.createInstance('Pose', kfId);
    expect(model.byId(poseId)!.properties).toMatchObject({ Weight: 1 });
    expect(model.createInstance('Animator', 'npc/humanoid')).toBeTruthy();
    expect(model.createInstance('KeyframeMarker', kfId)).toBeTruthy();
  });

  it('save-back Rojo+Lune round-trip fixture animasi', async () => {
    const rojo = join(homedir(), 'workspace/tools/rojo-lune/rojo');
    const lune = join(homedir(), 'workspace/tools/rojo-lune/lune');
    if (!existsSync(rojo) || !existsSync(lune)) return;
    const input = structuredClone(animationFixture) as unknown as PlaytestBundle;
    const exported = await exportBundle(input,
      { format: 'rbxl', rojoPath: rojo, lunePath: lune }) as {
      bytes: Uint8Array; report: { errors: unknown[] };
    };
    expect(exported.report.errors).toEqual([]);
    expect(exported.bytes.length).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), 'anim-saveback-'));
    const rbxlPath = join(dir, 'place.rbxl');
    writeFileSync(rbxlPath, exported.bytes as never);
    const script = join(dir, 'check.luau');
    writeFileSync(script, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${rbxlPath}"))
local wave = game.Workspace.NpcR6.Humanoid.Animator.Wave
assert(wave.AnimationId == "rbxassetid://fixture-wave", wave.AnimationId)
local ks = game.ReplicatedStorage.Step
assert(ks.Loop == true and ks.Priority.Name == "Movement", ks.Priority.Name)
assert(ks.AuthoredHipHeight == 2)
local kf = ks.StepPeak
assert(kf.Time == 0.5)
local pose = kf.RightUpperArm
assert(pose.Weight == 1 and pose.EasingStyle.Name == "Linear")
assert(kf.Step.Value == "peak")
print("anim-saveback-ok")
`);
    const out = execFileSync(lune, ['run', script], { encoding: 'utf8' });
    expect(out).toContain('anim-saveback-ok');
  });
});

it('Luau Animation/Animator/Track/KS → WorldBridge → pose rig + event', async () => {
  const input = structuredClone(animationFixture) as unknown as PlaytestBundle;
  const built = build(input);
  await built.ready;
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(input, {
    onOutput: (entry) => { if (entry.level === 'error') output.push(entry.message); },
  });
  const sink = {
    applyWorldDirty: (entries: readonly DirtyEntry[]) => built.apply(...entries),
    drainAnimationEvents: () => built.animations.drainEvents(),
    validateAnimationEvent: (event: never) => built.animations.validateEvent(event),
  };
  const bridge = new WorldBridge(
    contexts, sink as unknown as WorldBridge['renderer'], new CharacterController(input));
  await bridge.syncInitial();
  await contexts.runBundleScripts();
  await bridge.flushDirty();
  let stats = built.animations.stats();
  expect(output).toEqual([]);
  expect(stats).toMatchObject({ loaded: 2, tracks: 2, playing: 2 });
  built.animations.update(0.5);
  stats = built.animations.stats();
  const byName = new Map(stats.trackList.map((t) => [t.name, t]));
  expect(byName.get('Wave')).toMatchObject({ priority: 'Action', rigType: 'R6' });
  expect(byName.get('Step')).toMatchObject({ priority: 'Movement', rigType: 'R15' });
  expect(stats.rigs).toHaveLength(2);
  await bridge.flushDirty();
  await contexts.server.run(`
    local r6 = workspace.NpcR6
    local animator = r6.Humanoid.Animator
    local tracks = animator:GetPlayingAnimationTracks()
    assert(#tracks == 1, "playing tracks")
    local track = tracks[1]
    assert(track.Length == 1 and track.IsPlaying == true)
    assert(track.Looped == true)
    assert(track.Priority == Enum.AnimationPriority.Action)
    assert(track.Animation == animator.Wave)
    local ks = game:GetService("ReplicatedStorage").Step
    assert(#ks:GetKeyframes() == 3)
    local stepTrack = workspace.NpcR15.Humanoid.Animator:GetAnimationTrackByName("Step")
    assert(stepTrack ~= nil and stepTrack.Length == 1)
    assert(stepTrack:GetTimeOfKeyframe("StepPeak") == 0.5)
    track:GetMarkerReachedSignal("WaveTop"):Connect(function(value)
      track:SetAttribute("markerHit", value == "peak")
    end)
    track:AdjustSpeed(2)
    assert(track.Speed == 2)
    track:AdjustWeight(0.5, 0)
    assert(track.WeightTarget == 0.5)
  `, 'anim-check');
  await bridge.flushDirty();
  built.animations.update(0.5);
  await bridge.flushDirty();
  await contexts.server.run(`
    local track = workspace.NpcR6.Humanoid.Animator:GetPlayingAnimationTracks()[1]
    assert(track:GetAttribute("markerHit") == true, "marker signal")
    track:Stop(0)
  `, 'anim-stop');
  await bridge.flushDirty();
  stats = built.animations.stats();
  expect(stats.playing).toBe(1);
  // Instance.new + Humanoid:LoadAnimation KS runtime.
  await contexts.server.run(`
    local ks = Instance.new("KeyframeSequence")
    ks.Name = "Runtime"
    ks.Loop = false
    local kf = Instance.new("Keyframe")
    kf.Name = "Peak"
    kf.Time = 0.25
    kf.Parent = ks
    local pose = Instance.new("Pose")
    pose.Name = "RightArm"
    pose.CFrame = CFrame.Angles(-1, 0, 0)
    pose.Parent = kf
    kf:AddMarker("Hit", "x")
    assert(#kf:GetMarkers() == 1)
    ks.Parent = game:GetService("ReplicatedStorage")
    local track = workspace.NpcR6.Humanoid:LoadAnimation(ks)
    assert(track.Length == 0.25 and track.Looped == false)
    track:Play(0, 1, 1)
  `, 'anim-runtime');
  await bridge.flushDirty();
  stats = built.animations.stats();
  expect(stats.trackList.map((t) => t.name)).toContain('Runtime');
  built.animations.update(0.25);
  await bridge.flushDirty();
  expect(built.animations.stats().trackList
    .find((t) => t.name === 'Runtime')!.playing).toBe(false);
  expect(output).toEqual([]);
});

describe('regresi review Sol slice15', () => {
  it('capture tidak terkonsumsi sebelum klip pending selesai; swap klip berhenti berpose', async () => {
    let resolveClip: (value: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => { resolveClip = resolve; });
    const input = bundle(...npc('npc', 'R6'),
      node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
        { AnimationId: 'rbxassetid://wave' }));
    const built = build(input, { loadAnimationClip: () => pending });
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    built.animations.setCaptureMode(true);
    built.animations.advanceCapture();
    expect(built.animations.stats().trackList[0]!.timePosition).toBe(0);
    resolveClip(structuredClone(waveClip));
    await built.ready;
    built.animations.advanceCapture();
    expect(built.animations.stats().trackList[0]!.timePosition).toBeCloseTo(0.5);
    // Swap AnimationId ke aset placeholder: pose lama lepas.
    built.apply(dirty('anim', 'Animation', 'npc/humanoid/animator',
      { Animation: { animationId: 'rbxassetid://missing' } },
      ['AnimationId'], false, 'Wave'));
    expect(built.animations.stats().rigs).toHaveLength(0);
    expect(built.animations.stats().trackList[0]!.length).toBe(0);
  });

  it('marker wrap di 0, multi-putaran, urutan reverse; ended tidak memotong stop fade', async () => {
    const input = bundle(...npc('npc', 'R6'),
      node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
        { AnimationId: 'rbxassetid://wave' }));
    const built = build(input);
    await built.ready;
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Play:0:1:1', 'Seek:0.9'], {}, ['Play', 'TimePosition']));
    built.animations.drainEvents();
    built.animations.update(0.2);
    let markers = built.animations.drainEvents()
      .filter((e) => e.kind === 'markerReached');
    // Wrap melewati keyframe Start(0) tanpa marker, WaveTop belum.
    expect(markers).toHaveLength(0);
    expect(built.animations.stats().trackList[0]!.timePosition).toBeCloseTo(0.1);
    // Multi-putaran: speed 10, dt 0,25 = 2,5 putaran dari 0,1.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['AdjustSpeed:10'], { speed: 10 }, ['AdjustSpeed']));
    built.animations.drainEvents();
    built.animations.update(0.25);
    markers = built.animations.drainEvents()
      .filter((e) => e.kind === 'markerReached');
    expect(markers.length).toBeGreaterThanOrEqual(2);
    // Reverse urutan: dari 0,9 mundur melewati WaveTop(0,5) lalu Start(0).
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Seek:0.9', 'AdjustSpeed:-1'], { speed: -1 }, ['TimePosition', 'AdjustSpeed']));
    built.animations.drainEvents();
    built.animations.update(1);
    const reached = built.animations.drainEvents()
      .filter((e) => e.kind === 'keyframeReached').map((e) => e.name);
    expect(reached.slice(0, 2)).toEqual(['WaveTop', 'Start']);
    // Stop fade melewati akhir klip non-loop: Stopped tetap fire.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Play:0:1:1', 'Seek:0.9'], { looped: false, speed: 1 },
      ['Play', 'Looped', 'TimePosition']));
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Stop:0.5'], { isPlaying: false }, ['Stop']));
    built.animations.drainEvents();
    built.animations.update(0.2);
    expect(built.animations.drainEvents().map((e) => e.kind))
      .not.toContain('ended');
    built.animations.update(0.3);
    expect(built.animations.drainEvents().map((e) => e.kind))
      .toContain('stopped');
  });

  it('sync basi generasi lama ditolak validateEvent', async () => {
    const input = bundle(...npc('npc', 'R6'),
      node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
        { AnimationId: 'rbxassetid://wave' }));
    const built = build(input);
    await built.ready;
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    const stale = built.animations.drainEvents()
      .find((e) => e.kind === 'played')!;
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Stop:0'], { isPlaying: false }, ['Stop']));
    expect(built.animations.validateEvent({ ...stale, kind: 'sync' })).toBe(false);
  });

  // Dot PR82 P2: marker/keyframe batas awal track yang ditahan
  // (Animator di storage) tidak boleh fire sebelum eligible;
  // ditunda sebagai satu entry dan fire tepat sekali saat masuk.
  const boundaryClip = () => ({
    name: 'Boundary', loop: true, priority: 'Action',
    keyframes: [
      { time: 0, name: 'Start', markers: [{ name: 'Begin', value: 'go' }],
        poses: [{ name: 'RightArm', cframe: { rotation: rotX(0) } }] },
      { time: 0.5, name: 'Mid', markers: [{ name: 'Mid', value: '' }],
        poses: [{ name: 'RightArm', cframe: { rotation: rotX(-1) } }] },
      { time: 1, name: 'End', markers: [{ name: 'Finish', value: '' }],
        poses: [{ name: 'RightArm', cframe: { rotation: rotX(0) } }] },
    ],
  });
  const boundaryInput = () => bundle(...npc('npc', 'R6'),
    node('anim', 'Animation', 'npc/humanoid/animator', 'Wave',
      { AnimationId: 'rbxassetid://wave' }));
  const moveAnimator = (built: ReturnType<typeof build>, parentId: string) =>
    built.apply(dirty('npc/humanoid/animator', 'Animator', parentId,
      { Animation: {} }, ['Parent'], false, 'Animator'));
  const boundaryNames = (built: ReturnType<typeof build>) =>
    built.animations.drainEvents()
      .filter((e) => e.kind === 'markerReached' || e.kind === 'keyframeReached')
      .map((e) => `${e.kind}:${e.name}`);

  it('held track: marker batas awal ditunda, satu entry, fire sekali saat reparent masuk', async () => {
    const built = build(boundaryInput(),
      { loadAnimationClip: async () => boundaryClip() });
    await built.ready;
    // Ancestor Model di storage: Animator held.
    built.apply(dirty('npc', 'Model', 'storage',
      { Animation: {} }, ['Parent'], false, 'npc'));
    // Play berulang saat held tetap satu entry tertunda.
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    built.animations.update(0.5);
    expect(boundaryNames(built)).toEqual([]);
    expect(built.animations.stats().trackList[0]!.timePosition).toBe(0);
    // Satu entry reparent ancestor masuk Workspace: batas awal
    // fire tepat sekali.
    built.apply(dirty('npc', 'Model', WS,
      { Animation: {} }, ['Parent'], false, 'npc'));
    expect(boundaryNames(built)).toEqual(
      ['keyframeReached:Start', 'markerReached:Begin']);
    // Keluar-masuk lagi tanpa Play baru tidak mengulang batas awal.
    moveAnimator(built, 'storage');
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual([]);
    // Seek saat held membatalkan batas awal tertunda.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Stop:0'], { isPlaying: false }, ['Stop']));
    moveAnimator(built, 'storage');
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Seek:0.5'], {}, ['TimePosition']));
    expect(boundaryNames(built)).toEqual([]);
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual([]);
    // Swap klip sebelum eligible tidak menghilangkan batas
    // awal: sesi belum mulai, fire sekali saat klip kembali.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Stop:0'], { isPlaying: false }, ['Stop']));
    moveAnimator(built, 'storage');
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    built.apply(dirty('anim', 'Animation', 'npc/humanoid/animator',
      { Animation: { animationId: 'rbxassetid://missing' } },
      ['AnimationId'], false, 'Wave'));
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual([]);
    built.apply(dirty('anim', 'Animation', 'npc/humanoid/animator',
      { Animation: { animationId: 'rbxassetid://wave' } },
      ['AnimationId'], false, 'Wave'));
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(boundaryNames(built)).toEqual(
      ['keyframeReached:Start', 'markerReached:Begin']);
    built.animations.update(0.1);
    expect(boundaryNames(built)).toEqual([]);
  });

  it('held track: klip selesai load saat held + reverse start ditunda sampai eligible', async () => {
    let resolveClip: (value: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => { resolveClip = resolve; });
    const built = build(boundaryInput(), { loadAnimationClip: () => pending });
    moveAnimator(built, 'storage');
    built.apply(trackDirty('npc/humanoid/animator', 'anim', ['Play:0:1:1']));
    resolveClip(boundaryClip());
    await built.ready;
    built.animations.update(0.5);
    expect(boundaryNames(built)).toEqual([]);
    expect(built.animations.stats().trackList[0]!.timePosition).toBe(0);
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual(
      ['keyframeReached:Start', 'markerReached:Begin']);
    // Reverse non-loop dari ujung: Finish ditunda saat held.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Stop:0'], { isPlaying: false }, ['Stop']));
    moveAnimator(built, 'storage');
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['SetLooped:false', 'Play:0:1:-1'], { looped: false, speed: -1 },
      ['Looped', 'Play']));
    built.animations.update(0.5);
    expect(boundaryNames(built)).toEqual([]);
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual(
      ['keyframeReached:End', 'markerReached:Finish']);
  });

  // Dot PR82 loop2 P2: batas awal tertunda menyimpan niat
  // (ujung klip), bukan detik klip lama; swap ke durasi tidak
  // sama saat held harus resolve ke ujung klip aktual, tepat
  // sekali, tanpa marker basi di posisi lama.
  it('held reverse: swap klip durasi beda resolve ujung aktual, sekali, tanpa basi', async () => {
    const clipAt = (end: number, staleAt: number) => ({
      name: 'Boundary', loop: true, priority: 'Action',
      keyframes: [
        { time: 0, name: 'Start', markers: [{ name: 'Begin', value: 'go' }],
          poses: [{ name: 'RightArm', cframe: { rotation: rotX(0) } }] },
        { time: staleAt, name: 'Stale', markers: [{ name: 'Stale', value: '' }],
          poses: [{ name: 'RightArm', cframe: { rotation: rotX(-1) } }] },
        { time: end, name: 'End', markers: [{ name: 'Finish', value: '' }],
          poses: [{ name: 'RightArm', cframe: { rotation: rotX(0) } }] },
      ],
    });
    const input = boundaryInput();
    (input.assets as unknown[]).push(
      { assetId: 'rbxassetid://long', kind: 'animation',
        placeholder: false, localPath: 'assets/long.json' },
      { assetId: 'rbxassetid://short', kind: 'animation',
        placeholder: false, localPath: 'assets/short.json' });
    const built = build(input, {
      loadAnimationClip: async (url) => url.includes('long')
        ? clipAt(2, 1)
        : url.includes('short') ? clipAt(0.5, 0.25) : boundaryClip(),
    });
    await built.ready;
    const swap = async (animationId: string) => {
      built.apply(dirty('anim', 'Animation', 'npc/humanoid/animator',
        { Animation: { animationId } }, ['AnimationId'], false, 'Wave'));
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    };
    const trackStats = () => built.animations.stats().trackList[0]!;
    // Reverse non-loop held dari ujung klip 1 detik, lalu swap
    // ke klip 2 detik: posisi basi 1 detik adalah Stale di klip
    // baru, bukan batas awal sesi.
    moveAnimator(built, 'storage');
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['SetLooped:false', 'Play:0:1:-1'], { looped: false, speed: -1 },
      ['Looped', 'Play']));
    await swap('rbxassetid://long');
    built.animations.update(0.5);
    expect(boundaryNames(built)).toEqual([]);
    expect(trackStats().length).toBe(2);
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual(
      ['keyframeReached:End', 'markerReached:Finish']);
    expect(trackStats()).toMatchObject({ length: 2, timePosition: 2 });
    built.animations.update(0.1);
    expect(boundaryNames(built)).toEqual([]);
    expect(trackStats().timePosition).toBeCloseTo(1.9);
    moveAnimator(built, 'storage');
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual([]);
    // Arah sebaliknya: reverse held dari ujung 2 detik, swap ke
    // klip 0,5 detik; detik basi 2 tidak ada di klip baru.
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Stop:0'], { isPlaying: false }, ['Stop']));
    moveAnimator(built, 'storage');
    built.apply(trackDirty('npc/humanoid/animator', 'anim',
      ['Play:0:1:-1'], { looped: false, speed: -1 }, ['Play']));
    await swap('rbxassetid://short');
    built.animations.update(0.5);
    expect(boundaryNames(built)).toEqual([]);
    expect(trackStats().length).toBe(0.5);
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual(
      ['keyframeReached:End', 'markerReached:Finish']);
    expect(trackStats()).toMatchObject({ length: 0.5, timePosition: 0.5 });
    built.animations.update(0.1);
    expect(boundaryNames(built)).toEqual([]);
    expect(trackStats().timePosition).toBeCloseTo(0.4);
    moveAnimator(built, 'storage');
    moveAnimator(built, 'npc/humanoid');
    expect(boundaryNames(built)).toEqual([]);
  });

  it('blend bobot 0,5: pose gabungan penuh, coverage 0,5 (tidak dobel)', () => {
    const clip = parseAnimationClip(waveClip)!;
    const blended = blendTrackSamples([
      { poses: sampleClip(clip, 0.5), priority: 'Action', weight: 0.5, seq: 1 },
    ], 'R6');
    const arm = blended.get('RightArm')!;
    expect(arm.coverage).toBeCloseTo(0.5);
    const euler = new THREE.Euler().setFromQuaternion(arm.quaternion);
    expect(euler.x).toBeCloseTo(-2.4, 5);
  });
});

it('Luau fan-out Played ke client + Speed/WeightTarget read-only + RemoveKeyframe', async () => {
  const input = structuredClone(animationFixture) as unknown as PlaytestBundle;
  const built = build(input);
  await built.ready;
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(input, {
    onOutput: (entry) => { if (entry.level === 'error') output.push(entry.message); },
  });
  const sink = {
    applyWorldDirty: (entries: readonly DirtyEntry[]) => built.apply(...entries),
    drainAnimationEvents: () => built.animations.drainEvents(),
    validateAnimationEvent: (event: never) => built.animations.validateEvent(event),
  };
  const bridge = new WorldBridge(
    contexts, sink as unknown as WorldBridge['renderer'], new CharacterController(input));
  await bridge.syncInitial();
  await contexts.syncReplication();
  // Client LoadAnimation tuple authored yang sama, dengarkan Played.
  await contexts.client.run(`
    local animator = workspace.NpcR6.Humanoid.Animator
    local track = animator:LoadAnimation(animator.Wave)
    track.Played:Connect(function()
      track:SetAttribute("playedFanout", true)
    end)
    animator.AnimationPlayed:Connect(function()
      track:SetAttribute("animatorPlayed", true)
    end)
    assert(not pcall(function() track.Speed = 2 end), "Speed read-only")
    assert(not pcall(function() track.WeightTarget = 0.2 end),
      "WeightTarget read-only")
  `, 'anim-client-load');
  await bridge.flushDirty();
  // Server Play saja: client menerima fan-out Played host.
  await contexts.server.run(`
    local animator = workspace.NpcR6.Humanoid.Animator
    local track = animator:LoadAnimation(animator.Wave)
    track:Play(0, 1, 1)
  `, 'anim-server-play');
  await bridge.flushDirty();
  await contexts.client.run(`
    local track = workspace.NpcR6.Humanoid.Animator
      :GetAnimationTrackByName("Wave")
    assert(track:GetAttribute("playedFanout") == true, "Played fan-out")
    assert(track:GetAttribute("animatorPlayed") == true,
      "AnimationPlayed fan-out")
    assert(track.IsPlaying == true)
  `, 'anim-client-check');
  // RemoveKeyframe: klip KS kehilangan keyframe puncak.
  await contexts.server.run(`
    local ks = game:GetService("ReplicatedStorage").Step
    local track = workspace.NpcR15.Humanoid:LoadAnimation(ks)
    track:Play(0, 1, 1)
    ks:RemoveKeyframe(ks.StepPeak)
  `, 'anim-remove-kf');
  await bridge.flushDirty();
  built.animations.update(0.5);
  const step = built.animations.stats().trackList
    .find((t) => t.name === 'Step')!;
  expect(step.length).toBe(1);
  const rig15 = built.animations.stats().rigs
    .find((r) => r.rigType === 'R15');
  expect(rig15?.pose.RightUpperArm?.rotationX ?? 0).toBeCloseTo(0, 3);
  expect(output).toEqual([]);
});
