#!/usr/bin/env node
/** Fixture slice15 (ADR-0052): NPC R6 memainkan Animation
 * manifest lokal wave.json, NPC R15 memainkan KeyframeSequence
 * authored, Animation placeholder cloud, template storage.
 * Jalankan: node tools/fixtures/make-animation-local-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({ $type: 'Enum', value: { enum: enumName, name } });
const cf = (position, rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]) => ({
  $type: 'CFrame', value: { position, rotation },
});
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
const rotX = (t) => [1, 0, 0, 0, Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t)];
const rotZ = (t) => [Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t), 0, 0, 0, 1];
function add(parentId, key, className, name, properties) {
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({ id, className, name, parentId, ...(properties && { properties }) });
  return id;
}
const world = 'game/workspace';
add(null, 'game', 'DataModel', 'DataModel');
add('game', 'workspace', 'Workspace', 'Workspace');
add('game', 'lighting', 'Lighting', 'Lighting', {
  ClockTime: 12, Brightness: 2, Ambient: color([0.35, 0.35, 0.38]),
  OutdoorAmbient: color([0.35, 0.35, 0.38]),
  EnvironmentDiffuseScale: 0, EnvironmentSpecularScale: 0, GlobalShadows: false,
});
add('game', 'storage', 'ServerStorage', 'ServerStorage');
add('game', 'replicated', 'ReplicatedStorage', 'ReplicatedStorage');
add('game', 'sss', 'ServerScriptService', 'ServerScriptService');

function part(parent, key, name, position, size, tint) {
  return add(parent, key, 'Part', name, {
    Anchored: true, CFrame: cf(position), Size: vector(size),
    Color: color(tint), Material: enumItem('Material', 'SmoothPlastic'),
  });
}
part(world, 'floor', 'Lantai', [0, -0.4, 0], [44, 0.8, 26], c255(26, 28, 38));
part(world, 'back', 'Dinding Belakang', [0, 7, -8], [44, 14, 0.6], c255(20, 23, 33));

// --- NPC R6 kiri: Animation manifest wave.json ---
const r6 = add(world, 'npc-r6', 'Model', 'NpcR6');
const r6Humanoid = add(r6, 'humanoid', 'Humanoid', 'Humanoid', {
  RigType: enumItem('HumanoidRigType', 'R6'),
});
const r6Animator = add(r6Humanoid, 'animator', 'Animator', 'Animator');
add(r6Animator, 'wave', 'Animation', 'Wave', {
  AnimationId: 'rbxassetid://fixture-wave',
});
part(r6, 'hrp', 'HumanoidRootPart', [-6, 3, 0], [2, 2, 1], c255(90, 90, 100));
part(r6, 'torso', 'Torso', [-6, 3, 0], [2, 2, 1], c255(255, 140, 0));
part(r6, 'head', 'Head', [-6, 4.6, 0], [1.2, 1.2, 1.2], c255(245, 205, 48));
part(r6, 'left-arm', 'LeftArm', [-7.5, 3, 0], [1, 2, 1], c255(245, 205, 48));
part(r6, 'right-arm', 'RightArm', [-4.5, 3, 0], [1, 2, 1], c255(245, 205, 48));
part(r6, 'left-leg', 'LeftLeg', [-6.5, 1, 0], [1, 2, 1], c255(40, 120, 220));
part(r6, 'right-leg', 'RightLeg', [-5.5, 1, 0], [1, 2, 1], c255(40, 120, 220));

// --- NPC R15 kanan: KeyframeSequence authored ---
const r15 = add(world, 'npc-r15', 'Model', 'NpcR15');
const r15Humanoid = add(r15, 'humanoid', 'Humanoid', 'Humanoid', {
  RigType: enumItem('HumanoidRigType', 'R15'),
});
add(r15Humanoid, 'animator', 'Animator', 'Animator');
part(r15, 'hrp', 'HumanoidRootPart', [6, 3, 0], [2, 2, 1], c255(90, 90, 100));
part(r15, 'lower-torso', 'LowerTorso', [6, 2.6, 0], [2, 1, 1], c255(0, 180, 140));
part(r15, 'upper-torso', 'UpperTorso', [6, 3.8, 0], [2, 1.4, 1], c255(0, 210, 255));
part(r15, 'head', 'Head', [6, 5.1, 0], [1.2, 1.2, 1.2], c255(245, 205, 48));
for (const side of [-1, 1]) {
  const label = side < 0 ? 'Left' : 'Right';
  part(r15, `${label.toLowerCase()}-upper-arm`, `${label}UpperArm`, [6 + side * 1.6, 4, 0], [0.8, 1, 0.8], c255(245, 205, 48));
  part(r15, `${label.toLowerCase()}-lower-arm`, `${label}LowerArm`, [6 + side * 1.6, 3, 0], [0.8, 1, 0.8], c255(240, 190, 40));
  part(r15, `${label.toLowerCase()}-hand`, `${label}Hand`, [6 + side * 1.6, 2.2, 0], [0.7, 0.6, 0.7], c255(245, 205, 48));
  part(r15, `${label.toLowerCase()}-upper-leg`, `${label}UpperLeg`, [6 + side * 0.5, 1.7, 0], [0.9, 1, 0.9], c255(120, 80, 220));
  part(r15, `${label.toLowerCase()}-lower-leg`, `${label}LowerLeg`, [6 + side * 0.5, 0.8, 0], [0.8, 0.9, 0.8], c255(100, 65, 200));
  part(r15, `${label.toLowerCase()}-foot`, `${label}Foot`, [6 + side * 0.5, 0.2, 0], [0.8, 0.4, 1.1], c255(60, 60, 70));
}

// KeyframeSequence authored di ReplicatedStorage.
const ks = add('game/replicated', 'step', 'KeyframeSequence', 'Step', {
  Loop: true, Priority: enumItem('AnimationPriority', 'Movement'),
  AuthoredHipHeight: 2,
});
function keyframe(parent, key, name, time, poses, markers = []) {
  const kf = add(parent, key, 'Keyframe', name, { Time: time });
  for (const [poseName, rotation] of poses) {
    add(kf, poseName.toLowerCase(), 'Pose', poseName, {
      CFrame: cf([0, 0, 0], rotation), Weight: 1,
      EasingStyle: enumItem('PoseEasingStyle', 'Linear'),
      EasingDirection: enumItem('PoseEasingDirection', 'In'),
    });
  }
  for (const [markerName, value] of markers) {
    add(kf, `marker-${markerName.toLowerCase()}`, 'KeyframeMarker', markerName, { Value: value });
  }
  return kf;
}
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
keyframe(ks, 'kf0', 'Start', 0, [
  ['RightUpperArm', identity], ['RightLowerArm', identity], ['LeftUpperLeg', identity],
]);
keyframe(ks, 'kf1', 'StepPeak', 0.5, [
  ['RightUpperArm', rotX(-1.8)], ['RightLowerArm', rotX(-0.9)],
  ['LeftUpperLeg', rotX(-0.7)],
], [['Step', 'peak']]);
keyframe(ks, 'kf2', 'End', 1, [
  ['RightUpperArm', identity], ['RightLowerArm', identity], ['LeftUpperLeg', identity],
]);

// Placeholder cloud: tidak di-fetch, accounting fallback.
add('game/storage', 'placeholder', 'Animation', 'PlaceholderAnimation', {
  AnimationId: 'rbxassetid://fixture-missing-animation',
});
// Template storage: aset lokal sama (cache), tidak bermain.
add('game/storage', 'template', 'Animation', 'TemplateWave', {
  AnimationId: 'rbxassetid://fixture-wave',
});

const scriptId = add('game/sss', 'play', 'Script', 'PlayAnimations');
const source = `
local workspace = game:GetService("Workspace")
local replicated = game:GetService("ReplicatedStorage")
local r6 = workspace:WaitForChild("NpcR6")
local r15 = workspace:WaitForChild("NpcR15")
local wave = r6.Humanoid.Animator.Wave
local waveTrack = r6.Humanoid.Animator:LoadAnimation(wave)
waveTrack:Play(0, 1, 1)
local stepTrack = r15.Humanoid:LoadAnimation(replicated.Step)
stepTrack:Play(0, 1, 1)
`;

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'AnimationLocalFixture', exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-animation-local-fixture.mjs)',
  },
  instances,
  scripts: [{ instanceId: scriptId, runContext: 'server', source }],
  assets: [
    { assetId: 'rbxassetid://fixture-wave', kind: 'animation', placeholder: false, localPath: '/test/fixtures/assets-local/wave.json' },
    { assetId: 'rbxassetid://fixture-missing-animation', kind: 'animation', placeholder: true },
  ],
  warnings: [],
};

// Klip manifest wave.json: 1 detik loop, puncak di 0,5 detik.
const pose = (name, rotation) => ({
  name, cframe: { position: [0, 0, 0], rotation }, weight: 1,
  easingStyle: 'Linear', easingDirection: 'In',
});
const wave = {
  name: 'Wave', loop: true, priority: 'Action', authoredHipHeight: 2,
  keyframes: [
    { time: 0, name: 'Start', poses: [
      pose('RightArm', identity), pose('LeftArm', identity), pose('Head', identity),
    ] },
    { time: 0.5, name: 'WaveTop', markers: [{ name: 'WaveTop', value: 'peak' }], poses: [
      pose('RightArm', rotX(-2.4)), pose('LeftArm', rotX(0.8)), pose('Head', rotZ(0.3)),
    ] },
    { time: 1, name: 'End', poses: [
      pose('RightArm', identity), pose('LeftArm', identity), pose('Head', identity),
    ] },
  ],
};

const root = new URL('../../', import.meta.url);
writeFileSync(fileURLToPath(new URL('test/fixtures/assets-local/wave.json', root)),
  `${JSON.stringify(wave, null, 2)}\n`);
const out = fileURLToPath(new URL('test/fixtures/animation-local-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance, wave.json ${wave.keyframes.length} keyframe`);
