#!/usr/bin/env node
/**
 * Fixture slice 11 (ADR-0048): ruang malam potong-terbuka dengan
 * kerucut SpotLight, dua sisi dinding SurfaceLight dan PointLight
 * pembanding. Dua rig authored sengaja diam untuk ROI piksel stabil;
 * spawn/clone/MoveTo runtime diuji terpisah di runtime-npc.test.ts.
 * Jalankan: node tools/fixtures/make-lights-npc-fixture.mjs
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const game = 'game';
const world = `${game}/workspace`;
const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({ $type: 'Enum', value: { enum: enumName, name } });
const cf = (position, faceCamera = false) => ({
  $type: 'CFrame', value: { position, rotation: faceCamera
    ? [-1, 0, 0, 0, 1, 0, 0, 0, -1] : [1, 0, 0, 0, 1, 0, 0, 0, 1] },
});
function add(parentId, key, className, name, properties) {
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({ id, className, name, parentId, ...(properties && { properties }) });
  return id;
}
function part(key, name, position, size, options = {}) {
  const { parent = world, tint = [0.48, 0.48, 0.48], faceCamera = false, ...props } = options;
  return add(parent, key, 'Part', name, {
    Anchored: true, CFrame: cf(position, faceCamera), Size: vector(size),
    Color: color(tint), Material: enumItem('Material', 'SmoothPlastic'), ...props,
  });
}
function light(parent, name, kind, brightness, range, tint, props = {}) {
  return add(parent, name, kind, name, {
    Enabled: true, Brightness: brightness, Range: range, Color: color(tint), Shadows: false, ...props,
  });
}
add(null, game, 'DataModel', 'DataModel');
add(game, 'workspace', 'Workspace', 'Workspace');
add(game, 'lighting', 'Lighting', 'Lighting', {
  ClockTime: 0, Brightness: 1, Ambient: color([0.025, 0.025, 0.025]),
  OutdoorAmbient: color([0.025, 0.025, 0.025]),
  EnvironmentDiffuseScale: 0, EnvironmentSpecularScale: 0, GlobalShadows: true,
});
part('floor', 'Lantai', [0, -0.4, 0], [28, 0.8, 24]);
part('back', 'Dinding Belakang', [0, 3.6, -11.8], [28, 7.2, 0.4]);
part('west', 'Dinding Kiri', [-13.8, 3.6, 0], [0.4, 7.2, 24]);

// Panel langit-langit lokal; sisa atap dibuka untuk kamera overview.
const ceiling = part('ceiling', 'Panel Langit-langit', [-5, 10, -1], [4, 0.4, 3], { CastShadow: false });
light(ceiling, 'Spot', 'SpotLight', 4.5, 18, [1, 0.89, 0.72], {
  Angle: 70, Face: enumItem('NormalId', 'Bottom'), Shadows: true,
});
part('tabletop', 'Daun Meja', [-6.2, 2.5, -2.6], [2.2, 0.28, 1.8], { tint: [0.32, 0.32, 0.32] });
part('pedestal', 'Kaki Meja', [-6.2, 1.18, -2.6], [0.45, 2.36, 0.45]);

// Back adalah +Z: menghadap lantai ruangan, bukan lorong di balik dinding.
const wall = part('surface-wall', 'Dinding Pemancar', [6, 3, -5], [4, 6, 1]);
light(wall, 'Surface', 'SurfaceLight', 3.8, 13, [0.55, 0.88, 1], {
  Angle: 100, Face: enumItem('NormalId', 'Back'),
});
const point = part('point-mount', 'Lampu Pembanding', [11, 2.6, 3], [0.65, 0.65, 0.65], {
  CastShadow: false, Material: enumItem('Material', 'Neon'), tint: [0.67, 0.28, 0.88],
});
light(point, 'Point', 'PointLight', 2, 6, [0.75, 0.35, 1]);

function npc(type, x, z, torso, legs) {
  const parent = add(world, type.toLowerCase(), 'Model', `NPC ${type}`);
  add(parent, 'humanoid', 'Humanoid', 'Humanoid', { RigType: enumItem('HumanoidRigType', type) });
  const skin = [0.94, 0.76, 0.44];
  const member = (name, dx, y, size, tint, props = {}) =>
    part(name, name, [x + dx, y, z], size, { parent, faceCamera: true, tint, ...props });
  member('HumanoidRootPart', 0, 2.5, [2, 2, 1], torso, { Transparency: 1, CanCollide: false });
  member('Head', 0, 4.4, [1.2, 1.2, 1.1], skin);
  if (type === 'R6') member('Torso', 0, 2.5, [2, 2, 1], torso);
  else {
    member('UpperTorso', 0, 3.025, [1.35, 1.25, 0.9], torso);
    member('LowerTorso', 0, 1.9, [1.2, 0.5, 0.85], legs);
  }
  for (const [side, sign] of [['Left', 1], ['Right', -1]]) {
    if (type === 'R6') {
      member(`${side}Arm`, sign * 1.45, 2.5, [0.9, 2, 0.9], skin);
      member(`${side}Leg`, sign * 0.5, 0.95, [0.95, 1.9, 0.9], legs);
    } else {
      member(`${side}UpperArm`, sign * 0.87, 3.13, [0.38, 0.7, 0.85], torso);
      member(`${side}LowerArm`, sign * 0.87, 2.46, [0.36, 0.65, 0.8], skin);
      member(`${side}Hand`, sign * 0.87, 1.91, [0.36, 0.45, 0.8], skin);
      member(`${side}UpperLeg`, sign * 0.33, 1.52, [0.55, 0.75, 0.85], legs);
      member(`${side}LowerLeg`, sign * 0.33, 0.77, [0.5, 0.75, 0.8], legs);
      member(`${side}Foot`, sign * 0.33, 0.2, [0.52, 0.4, 0.95], legs);
    }
  }
}
npc('R6', -3.1, 0.6, [0.19, 0.91, 0.35], [0.16, 0.32, 0.47]);
npc('R15', 5.6, 0.6, [0.23, 0.46, 1], [0.28, 0.31, 0.52]);

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'LightsNpcFixture', exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-lights-npc-fixture.mjs)',
  },
  instances, scripts: [], assets: [], warnings: [],
};
const out = fileURLToPath(new URL('../../test/fixtures/lights-npc-bundle.json', import.meta.url));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
