#!/usr/bin/env node
/**
 * Fixture slice 12 (ADR-0049): panggung gelap dengan ParticleEmitter
 * oranye di pedestal, Beam cyan-magenta melengkung antar pilar, dan
 * Trail hijau pada part yang digerakkan script Heartbeat (akumulasi
 * dt, deterministik saat proof melangkah bridge). Kontrol proof
 * mematikan satu efek per varian bundle, kamera/geometri sama.
 * Jalankan: node tools/fixtures/make-particles-beams-fixture.mjs
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const game = 'game';
const world = `${game}/workspace`;
const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const vector2 = (value) => ({ $type: 'Vector2', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => (
  { $type: 'Enum', value: { enum: enumName, name } });
const range = (min, max) => ({ $type: 'NumberRange', value: { min, max } });
// Format bundle kanonis sequence = tuple (exporter/schema).
const colorSeq = (stops) => ({ $type: 'ColorSequence', value: stops });
const numberSeq = (stops) => ({
  $type: 'NumberSequence',
  value: stops.map(([time, value, envelope = 0]) => [time, value, envelope]),
});
// Warna part terkuantisasi /255 di .rbxl; pakai nilai persis agar
// round-trip save-back bersih.
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
const ref = (value) => ({ $type: 'Ref', value });
const cf = (position) => ({
  $type: 'CFrame',
  value: { position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
});
function add(parentId, key, className, name, properties) {
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({
    id, className, name, parentId, ...(properties && { properties }),
  });
  return id;
}
function part(key, name, position, size, options = {}) {
  const { parent = world, tint = c255(41, 43, 56), ...props } = options;
  return add(parent, key, 'Part', name, {
    Anchored: true, CFrame: cf(position), Size: vector(size),
    Color: color(tint), Material: enumItem('Material', 'SmoothPlastic'),
    ...props,
  });
}
function attachment(parent, key, name, position) {
  return add(parent, key, 'Attachment', name, { CFrame: cf(position) });
}

add(null, game, 'DataModel', 'DataModel');
add(game, 'workspace', 'Workspace', 'Workspace');
add(game, 'lighting', 'Lighting', 'Lighting', {
  ClockTime: 0, Brightness: 1, Ambient: color([0.06, 0.06, 0.08]),
  OutdoorAmbient: color([0.06, 0.06, 0.08]),
  EnvironmentDiffuseScale: 0, EnvironmentSpecularScale: 0,
  GlobalShadows: false,
});
add(game, 'serverscriptservice', 'ServerScriptService', 'ServerScriptService');

part('floor', 'Lantai', [0, -0.4, 0], [56, 0.8, 40], { tint: c255(26, 28, 38) });
part('back', 'Dinding Belakang', [0, 7, -14], [56, 14, 0.6], { tint: c255(20, 23, 33) });

// ParticleEmitter di atas pedestal kiri.
const pedestal = part('pedestal', 'Pedestal Partikel', [-13, 1.5, -4], [3.4, 3, 3.4],
  { tint: c255(61, 51, 46) });
const emitterMount = attachment(pedestal, 'emitter-mount', 'EmitterMount', [0, 1.8, 0]);
add(emitterMount, 'sparks', 'ParticleEmitter', 'Sparks', {
  Enabled: true, Rate: 70,
  Lifetime: range(1.1, 1.7), Speed: range(4.5, 7),
  SpreadAngle: vector2([38, 38]),
  Acceleration: vector([0, 1.5, 0]), Drag: 0.4,
  Color: colorSeq([[0, [1, 0.8, 0.25]], [0.6, [1, 0.45, 0.1]], [1, [0.9, 0.15, 0.05]]]),
  Size: numberSeq([[0, 0.75], [1, 0.12]]),
  Transparency: numberSeq([[0, 0.05], [1, 1]]),
  Rotation: range(0, 360), RotSpeed: range(-120, 120),
  LightEmission: 1, LightInfluence: 0,
});

// Beam melengkung antar dua pilar tengah-kanan.
const pillarA = part('pillar-a', 'Pilar A', [-2, 3, -7], [1.6, 6, 1.6],
  { tint: c255(51, 61, 77) });
const pillarB = part('pillar-b', 'Pilar B', [13, 5, 2], [1.6, 10, 1.6],
  { tint: c255(51, 61, 77) });
const beamA = attachment(pillarA, 'beam-a', 'BeamA', [0, 3.4, 0]);
const beamB = attachment(pillarB, 'beam-b', 'BeamB', [0, 5.4, 0]);
add(world, 'arc-beam', 'Beam', 'ArcBeam', {
  Enabled: true, Attachment0: ref(beamA), Attachment1: ref(beamB),
  Width0: 1.4, Width1: 0.35, CurveSize0: 7, CurveSize1: -7,
  Segments: 24, FaceCamera: true,
  Color: colorSeq([[0, [0.2, 0.85, 1]], [1, [0.85, 0.3, 1]]]),
  Transparency: numberSeq([[0, 0.12], [1, 0.12]]),
  TextureMode: enumItem('TextureMode', 'Stretch'),
  TextureLength: 1, TextureSpeed: 1,
  LightEmission: 1, LightInfluence: 0, Brightness: 1,
});

// Trail pada part bergerak (script server, akumulasi dt).
const mover = part('mover', 'TrailMover', [-16, 7, 8], [1.4, 1.4, 1.4],
  { tint: c255(64, 230, 102), Material: enumItem('Material', 'Neon') });
const trailTop = attachment(mover, 'trail-top', 'TrailTop', [0, 1.3, 0]);
const trailBottom = attachment(mover, 'trail-bottom', 'TrailBottom', [0, -1.3, 0]);
add(mover, 'comet-trail', 'Trail', 'CometTrail', {
  Enabled: true, Attachment0: ref(trailTop), Attachment1: ref(trailBottom),
  Lifetime: 2, MinLength: 0.2, MaxLength: 0,
  Color: colorSeq([[0, [0.45, 1, 0.35]], [1, [1, 0.85, 0.2]]]),
  Transparency: numberSeq([[0, 0.08], [1, 1]]),
  WidthScale: numberSeq([[0, 1], [1, 0]]),
  FaceCamera: false, LightEmission: 1, LightInfluence: 0, Brightness: 1,
});

const scriptId = add(`${game}/serverscriptservice`, 'trail-mover', 'Script', 'TrailMoverScript');
const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'ParticlesBeamsFixture', exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-particles-beams-fixture.mjs)',
  },
  instances,
  scripts: [{
    instanceId: scriptId,
    runContext: 'server',
    source: [
      '-- Gerak deterministik dari akumulasi dt Heartbeat (ADR-0049).',
      'local RunService = game:GetService("RunService")',
      'local mover = workspace:WaitForChild("TrailMover")',
      'local t = 0',
      'RunService.Heartbeat:Connect(function(dt)',
      '\tt += dt',
      '\tmover.CFrame = CFrame.new(-16 + t * 5, 7 + math.sin(t * 3) * 1.6, 8)',
      'end)',
      '',
    ].join('\n'),
  }],
  assets: [], warnings: [],
};
const out = fileURLToPath(
  new URL('../../test/fixtures/particles-beams-bundle.json', import.meta.url));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
