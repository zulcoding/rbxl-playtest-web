#!/usr/bin/env node
/**
 * Fixture slice 19 (ADR-0056): panggung gelap dengan Fire oranye,
 * Smoke abu terang, dan Sparkles cyan di tiga pedestal. Kontrol
 * proof mematikan satu preset per varian bundle (Enabled=false),
 * kamera/geometri sama. Tanpa aset cloud: sprite prosedural.
 * Jalankan: node tools/fixtures/make-fire-smoke-sparkles-fixture.mjs
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const game = 'game';
const world = `${game}/workspace`;
const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => (
  { $type: 'Enum', value: { enum: enumName, name } });
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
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
function part(key, name, position, size, tint = c255(41, 43, 56)) {
  return add(world, key, 'Part', name, {
    Anchored: true, CFrame: cf(position), Size: vector(size),
    Color: color(tint), Material: enumItem('Material', 'SmoothPlastic'),
  });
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

part('floor', 'Lantai', [0, -0.4, 0], [56, 0.8, 40], c255(26, 28, 38));
part('back', 'Dinding Belakang', [0, 7, -14], [56, 14, 0.6], c255(20, 23, 33));

// Fire default Roblox (Color/SecondaryColor/Heat/Size authored).
const firePedestal = part('fire-pedestal', 'Pedestal Api', [-12, 1.5, -4],
  [3.4, 3, 3.4], c255(61, 51, 46));
add(firePedestal, 'fire', 'Fire', 'Api', {
  Enabled: true, Heat: 9, Size: 5, TimeScale: 1,
  Color: color([0.92549026, 0.54509807, 0.27450982]),
  SecondaryColor: color([0.54509807, 0.3137255, 0.21568629]),
});

// Smoke terang pekat agar terbaca di panggung gelap.
const smokePedestal = part('smoke-pedestal', 'Pedestal Asap', [0, 1.5, -4],
  [3.4, 3, 3.4], c255(51, 56, 64));
add(smokePedestal, 'smoke', 'Smoke', 'Asap', {
  Enabled: true, Opacity: 0.85, RiseVelocity: 2, Size: 1.6,
  TimeScale: 1, Color: color([0.9, 0.92, 0.95]),
});

// Sparkles cyan (SparkleColor authored, bukan default ungu).
const sparklePedestal = part('sparkle-pedestal', 'Pedestal Kilau',
  [12, 1.5, -4], [3.4, 3, 3.4], c255(46, 54, 61));
add(sparklePedestal, 'sparkles', 'Sparkles', 'Kilau', {
  Enabled: true, TimeScale: 1, SparkleColor: color([0.2, 0.9, 1]),
});

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'FireSmokeSparklesFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-fire-smoke-sparkles-fixture.mjs)',
  },
  instances,
  scripts: [],
  assets: [], warnings: [],
};
const out = fileURLToPath(new URL(
  '../../test/fixtures/fire-smoke-sparkles-bundle.json', import.meta.url));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
