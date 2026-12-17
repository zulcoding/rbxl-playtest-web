#!/usr/bin/env node
/** Fixture slice14 (ADR-0051): Sound spasial kiri/kanan, Sound
 * global SoundService, SoundGroup, placeholder, template storage.
 * Aset tone.wav (sine 440Hz 1 detik) di test/fixtures/assets-local.
 * Jalankan: node tools/fixtures/make-sound-local-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({ $type: 'Enum', value: { enum: enumName, name } });
const cf = (position) => ({ $type: 'CFrame', value: { position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } });
const ref = (value) => ({ $type: 'Ref', value });
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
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
const soundService = add('game', 'sound-service', 'SoundService', 'SoundService', {
  RolloffScale: 1,
});
const group = add(soundService, 'music', 'SoundGroup', 'Music', { Volume: 0.8 });
add('game', 'storage', 'ServerStorage', 'ServerStorage');

function part(key, name, position, size, tint) {
  return add(world, key, 'Part', name, {
    Anchored: true, CFrame: cf(position), Size: vector(size),
    Color: color(tint), Material: enumItem('Material', 'SmoothPlastic'),
  });
}
part('floor', 'Lantai', [0, -0.4, 0], [56, 0.8, 30], c255(26, 28, 38));
part('back', 'Dinding Belakang', [0, 7, -10], [56, 14, 0.6], c255(20, 23, 33));

// Kiri jauh: Inverse min 10, volume 1 x group 0,8.
const left = part('speaker-left', 'SpeakerLeft', [-20, 5, -2], [3, 3, 3], c255(255, 140, 0));
add(left, 'sound', 'Sound', 'LeftSound', {
  SoundId: 'rbxassetid://fixture-tone', Volume: 1, Looped: true, Playing: true,
  RollOffMode: enumItem('RollOffMode', 'Inverse'),
  RollOffMinDistance: 10, RollOffMaxDistance: 100, SoundGroup: ref(group),
});
// Kanan dekat: Linear min 5 max 25, volume 0,5 tanpa group.
const right = part('speaker-right', 'SpeakerRight', [10, 5, -2], [3, 3, 3], c255(0, 210, 255));
add(right, 'sound', 'Sound', 'RightSound', {
  SoundId: 'rbxassetid://fixture-tone', Volume: 0.5, Looped: true, Playing: true,
  PlaybackSpeed: 1.5,
  RollOffMode: enumItem('RollOffMode', 'Linear'),
  RollOffMinDistance: 5, RollOffMaxDistance: 25,
});
// Global di SoundService: gain penuh, pan 0.
add(soundService, 'global', 'Sound', 'GlobalSound', {
  SoundId: 'rbxassetid://fixture-tone', Volume: 0.25, Looped: true, Playing: true,
});
// Placeholder: SoundId cloud tanpa aset lokal, tidak di-fetch.
const placeholder = part('placeholder', 'PlaceholderSpeaker', [0, 9, -2], [3, 3, 3], c255(170, 170, 180));
add(placeholder, 'sound', 'Sound', 'PlaceholderSound', {
  SoundId: 'rbxassetid://fixture-missing-sound', Volume: 1, Playing: true,
});
// Template storage: aset lokal termuat, tidak bermain.
add('game/storage', 'template', 'Sound', 'TemplateSound', {
  SoundId: 'rbxassetid://fixture-tone', Volume: 0.5,
});

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'SoundLocalFixture', exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-sound-local-fixture.mjs)',
  },
  instances, scripts: [],
  assets: [
    { assetId: 'rbxassetid://fixture-tone', kind: 'sound', placeholder: false, localPath: '/test/fixtures/assets-local/tone.wav' },
    { assetId: 'rbxassetid://fixture-missing-sound', kind: 'sound', placeholder: true },
  ],
  warnings: [],
};

// tone.wav: sine 440 Hz, 1 detik, 22050 Hz, mono 16-bit PCM.
const sampleRate = 22050;
const samples = sampleRate;
const wav = Buffer.alloc(44 + samples * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVE', 8);
wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sampleRate, 24);
wav.writeUInt32LE(sampleRate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
for (let i = 0; i < samples; i++) {
  const value = Math.round(Math.sin(2 * Math.PI * 440 * i / sampleRate) * 0.5 * 32767);
  wav.writeInt16LE(value, 44 + i * 2);
}
const root = new URL('../../', import.meta.url);
writeFileSync(fileURLToPath(new URL('test/fixtures/assets-local/tone.wav', root)), wav);
const out = fileURLToPath(new URL('test/fixtures/sound-local-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance, tone.wav ${wav.length} byte`);
