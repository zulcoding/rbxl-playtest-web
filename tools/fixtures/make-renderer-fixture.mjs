#!/usr/bin/env node
/**
 * Generates the T04 renderer fixture (deterministic, license-clean):
 *   test/fixtures/renderer-fixture-bundle.json
 *   test/fixtures/assets-local/star.obj   (self-made extruded star)
 *
 * This is the explicit-CFrame migration of the SpikeGame layout
 * (ADR-0004: Rojo authoring must use CFrame, not Position — the old
 * spikegame-bundle.json parts sit at origin). Every BasePart here has
 * an explicit CFrame; the shape row additionally covers
 * Block/Ball/Cylinder/Wedge/CornerWedge-fallback, >=5 materials,
 * a local MeshPart mesh, a placeholder MeshPart, Terrain proxy,
 * and cut-list/non-rendered instances for warning accounting.
 *
 * Run: node tools/fixtures/make-renderer-fixture.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const cf = (x, y, z, rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]) => ({
  $type: 'CFrame',
  value: { position: [x, y, z], rotation },
});
const v3 = (x, y, z) => ({ $type: 'Vector3', value: [x, y, z] });
const c3 = (r, g, b) => ({ $type: 'Color3', value: [r, g, b] });
const en = (enumName, name) => ({ $type: 'Enum', value: { enum: enumName, name } });
const rotY = (deg) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};
const rotZ = (deg) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};

const instances = [];
const add = (id, className, name, parentId, properties) =>
  instances.push({ id, className, name, parentId, ...(properties ? { properties } : {}) });
const part = (id, name, props) => add(`game/workspace/${id}`, 'Part', name, 'game/workspace', props);

add('game', 'DataModel', 'DataModel', null);
add('game/workspace', 'Workspace', 'Workspace', 'game');
add('game/lighting', 'Lighting', 'Lighting', 'game', { Brightness: 2, ClockTime: 14.5 });
add('game/workspace/terrain', 'Terrain', 'Terrain', 'game/workspace');
add('game/startergui', 'StarterGui', 'StarterGui', 'game');
add('game/startergui/spikehud', 'ScreenGui', 'SpikeHud', 'game/startergui');
add('game/serverscriptservice', 'ServerScriptService', 'ServerScriptService', 'game');
add('game/serverscriptservice/spikeserver', 'Script', 'SpikeServer', 'game/serverscriptservice');

// SpikeGame layout, explicit CFrames (was: all at origin).
part('baseplate', 'Baseplate', {
  Anchored: true, CFrame: cf(-14, 0.5, -12), Size: v3(30, 1, 18),
  Color: c3(0.35, 0.75, 0.4), Material: en('Material', 'Grass'),
});
part('coinpad', 'CoinPad', {
  Anchored: true, CFrame: cf(-20, 1.25, -12), Size: v3(4, 0.5, 4),
  Color: c3(1, 0.75, 0.1), Material: en('Material', 'Neon'),
});
add('game/workspace/coinpad/collectprompt', 'ProximityPrompt', 'CollectPrompt', 'game/workspace/coinpad',
  { ActionText: 'Ambil koin', ObjectText: 'CoinPad' });
part('signpost', 'SignPost', {
  Anchored: true, CFrame: cf(-8, 4, -14), Size: v3(1, 6, 1),
  Color: c3(0.55, 0.35, 0.2), Material: en('Material', 'Wood'),
});
part('signboard', 'SignBoard', {
  Anchored: true, CFrame: cf(-8, 6.5, -14), Size: v3(6, 2, 0.4),
  Color: c3(1, 0.85, 0.3), Material: en('Material', 'WoodPlanks'),
});
add('game/workspace/signboard/boardweld', 'WeldConstraint', 'BoardWeld', 'game/workspace/signboard', {
  Part0: { $type: 'Ref', value: 'game/workspace/signpost' },
  Part1: { $type: 'Ref', value: 'game/workspace/signboard' },
});
add('game/workspace/spawnlocation', 'SpawnLocation', 'SpawnLocation', 'game/workspace', {
  Anchored: true, CFrame: cf(2, 0.5, -12), Size: v3(6, 1, 6),
  Color: c3(0.2, 0.6, 1), Material: en('Material', 'Plastic'), Neutral: true,
});

// Shape row (front, z=8): Block / Ball / Cylinder / Wedge /
// CornerWedge-fallback / Glass, each a different material.
part('shapeblock', 'ShapeBlock', {
  Anchored: true, CFrame: cf(-25, 2.5, 8), Size: v3(5, 5, 5),
  Color: c3(0.85, 0.6, 0.35), Material: en('Material', 'Wood'),
});
part('shapeball', 'ShapeBall', {
  Anchored: true, CFrame: cf(-17, 2.5, 8), Size: v3(5, 5, 5),
  Shape: en('PartType', 'Ball'), Color: c3(1, 0.85, 0.2), Material: en('Material', 'Neon'),
});
part('shapecylinder', 'ShapeCylinder', {
  Anchored: true, CFrame: cf(-8.5, 2.2, 8), Size: v3(8, 4.4, 4.4),
  Shape: en('PartType', 'Cylinder'), Color: c3(0.75, 0.8, 0.85), Material: en('Material', 'Metal'),
});
// Wedge rotated 180° about Y so the slope faces the demo camera (+Z);
// unrotated Roblox wedge: high edge +Z, slope descends to -Z.
part('shapewedge', 'ShapeWedge', {
  Anchored: true, CFrame: cf(0, 2.5, 8, rotY(180)), Size: v3(6, 5, 7),
  Shape: en('PartType', 'Wedge'), Color: c3(0.9, 0.45, 0.35), Material: en('Material', 'Brick'),
});
add('game/workspace/shapecornerwedge', 'CornerWedgePart', 'ShapeCornerWedge', 'game/workspace', {
  Anchored: true, CFrame: cf(8, 2.5, 8), Size: v3(5, 5, 5),
  Color: c3(0.95, 0.93, 0.9), Material: en('Material', 'Marble'),
});
part('shapeglass', 'ShapeGlass', {
  Anchored: true, CFrame: cf(15, 3, 8), Size: v3(4, 6, 4),
  Color: c3(0.6, 0.85, 1), Material: en('Material', 'Glass'), Transparency: 0.25,
});
// Rotated concrete block: proves CFrame rotation, not just position.
part('tiltedblock', 'TiltedBlock', {
  Anchored: true, CFrame: cf(22, 3.2, -2, rotZ(30)), Size: v3(6, 2, 4),
  Color: c3(0.8, 0.8, 0.78), Material: en('Material', 'Concrete'),
});

// MeshPart with local mesh (star.obj) + MeshPart placeholder.
add('game/workspace/starmesh', 'MeshPart', 'StarMesh', 'game/workspace', {
  Anchored: true, CFrame: cf(23, 3.5, 9, rotY(-20)), Size: v3(6, 6, 2),
  Color: c3(1, 0.8, 0.25), Material: en('Material', 'Metal'),
  MeshId: 'rbxassetid://fixture-star',
});
add('game/workspace/placeholdermesh', 'MeshPart', 'PlaceholderMesh', 'game/workspace', {
  Anchored: true, CFrame: cf(12, 2, -11), Size: v3(4, 4, 4),
  Color: c3(1, 0.3, 0.9), Material: en('Material', 'SmoothPlastic'),
  MeshId: 'rbxassetid://fixture-missing',
});
add('game/workspace/coinpad/sparkles', 'ParticleEmitter', 'Sparkles', 'game/workspace/coinpad');
add('game/workspace/targetref', 'ObjectValue', 'TargetRef', 'game/workspace', {
  Value: { $type: 'Ref', value: 'game/workspace/coinpad' },
});

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'RendererFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'explicit-CFrame fixture (tools/fixtures/make-renderer-fixture.mjs)',
  },
  instances,
  scripts: [{
    instanceId: 'game/serverscriptservice/spikeserver',
    runContext: 'server',
    source: '-- fixture script (not run by renderer)\nprint("halo")\n',
  }],
  assets: [
    { assetId: 'rbxassetid://fixture-star', kind: 'mesh', placeholder: false, localPath: 'assets-local/star.obj' },
    { assetId: 'rbxassetid://fixture-missing', kind: 'mesh', placeholder: true },
  ],
  terrainProxy: {
    cellSize: 8.5,
    bounds: { min: [-34, 0, -25.5], max: [34, 3, 25.5] },
    heights: [
      [2.5, 2, 1.5, 1, 1, 1.5, 2, 2.5, 2.5],
      [1.2, 0.8, 0.4, 0, 0, 0, 0.4, 0.8, 1.2],
      [0.6, 0.3, 0, 0, 0, 0, 0, 0.3, 0.6],
      [0.4, 0.2, 0, 0, 0, 0, 0, 0.2, 0.4],
      [0.6, 0.3, 0, 0, 0, 0, 0, 0.3, 0.6],
      [1.2, 0.8, 0.4, 0, 0, 0, 0.4, 0.8, 1.2],
      [2.5, 2, 1.5, 1, 1, 1.5, 2, 2.5, 2.5],
    ],
    materials: Array.from({ length: 7 }, () => Array(9).fill('Grass')),
  },
  warnings: [],
};

// Self-made extruded 5-point star OBJ (license-clean, generated here).
function starObj() {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 1 : 0.45;
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  const lines = ['# rbxl-playtest-web fixture star (self-made, MIT repo)'];
  for (const [x, y] of pts) lines.push(`v ${x.toFixed(6)} ${y.toFixed(6)} 0.18`);
  for (const [x, y] of pts) lines.push(`v ${x.toFixed(6)} ${y.toFixed(6)} -0.18`);
  lines.push('v 0 0 0.18', 'v 0 0 -0.18'); // centers: 21, 22
  for (let i = 0; i < 10; i++) {
    const a = i + 1, b = ((i + 1) % 10) + 1;
    lines.push(`f 21 ${a} ${b}`);            // front fan
    lines.push(`f 22 ${b + 10} ${a + 10}`);  // back fan
    lines.push(`f ${a} ${a + 10} ${b + 10}`, `f ${a} ${b + 10} ${b}`); // sides
  }
  return lines.join('\n') + '\n';
}

mkdirSync(join(root, 'test/fixtures/assets-local'), { recursive: true });
writeFileSync(join(root, 'test/fixtures/renderer-fixture-bundle.json'), JSON.stringify(bundle, null, 2) + '\n');
writeFileSync(join(root, 'test/fixtures/assets-local/star.obj'), starObj());
console.log(`renderer fixture: ${instances.length} instances`);
