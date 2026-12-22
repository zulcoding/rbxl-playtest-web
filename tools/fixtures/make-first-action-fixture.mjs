#!/usr/bin/env node
/** Fixture slice88 (Astra Max direction 2026-12-22): probe
 * first-action offline — satu ScreenGui + TextButton + counter
 * terlihat + LocalScript asli. Jalur aktivasi pemain normal:
 * bundle -> PlayerGui -> klik DOM -> fireGuiClick -> Activated
 * -> teks/warna counter berubah. Tanpa aset, tanpa API baru.
 * Jalankan: node tools/fixtures/make-first-action-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const v3 = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({
  $type: 'Enum', value: { enum: enumName, name },
});
const udim2 = (xs, xo, ys, yo) => ({
  $type: 'UDim2', value: [xs, xo, ys, yo],
});
const cf = (position) => ({
  $type: 'CFrame',
  value: { position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
});
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
function add(parentId, key, className, name, properties) {
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({
    id, className, name, parentId,
    ...(properties && { properties }),
  });
  return id;
}

add(null, 'game', 'DataModel', 'DataModel');
add('game', 'workspace', 'Workspace', 'Workspace', { Gravity: 196.2 });
add('game', 'lighting', 'Lighting', 'Lighting', {
  ClockTime: 12, Brightness: 2,
});
add('game', 'startergui', 'StarterGui', 'StarterGui');
add('game/workspace', 'baseplate', 'Part', 'Baseplate', {
  Anchored: true, CFrame: cf([0, -0.4, 0]), Size: v3([40, 0.8, 24]),
  Color: color(c255(90, 160, 100)),
  Material: enumItem('Material', 'SmoothPlastic'),
});
add('game/workspace', 'spawn', 'SpawnLocation', 'SpawnLocation', {
  Anchored: true, CFrame: cf([0, 0.5, 6]), Size: v3([6, 1, 6]),
  Color: color(c255(90, 90, 100)),
  Material: enumItem('Material', 'SmoothPlastic'),
});

const screen = add('game/startergui', 'gui', 'ScreenGui',
  'FirstActionGui', { ResetOnSpawn: false, DisplayOrder: 1 });
// Teks authored BOOT: READY 0 hanya muncul bila LocalScript
// benar-benar jalan (bukti inisialisasi Luau, bukan authored).
add(screen, 'counter', 'TextLabel', 'Counter', {
  Position: udim2(0.5, -110, 0, 24), Size: udim2(0, 220, 0, 56),
  Text: 'BOOT', TextSize: 28,
  Font: enumItem('Font', 'GothamBold'),
  BackgroundColor3: color(c255(40, 40, 48)),
  TextColor3: color(c255(255, 255, 255)),
  BorderSizePixel: 0,
});
add(screen, 'action', 'TextButton', 'ActionButton', {
  Position: udim2(0.5, -110, 0, 96), Size: udim2(0, 220, 0, 64),
  Text: 'TAP', TextSize: 28,
  Font: enumItem('Font', 'GothamBold'),
  BackgroundColor3: color(c255(30, 110, 220)),
  TextColor3: color(c255(255, 255, 255)),
  BorderSizePixel: 0, AutoButtonColor: true,
});
const scriptId = add(screen, 'client', 'LocalScript',
  'FirstActionClient');
const source = `
local gui = script.Parent
local counter = gui:WaitForChild("Counter")
local button = gui:WaitForChild("ActionButton")
local count = 0
local function render()
  counter.Text = "READY " .. count
  if count == 0 then
    counter.BackgroundColor3 = Color3.fromRGB(40, 40, 48)
  elseif count == 1 then
    counter.BackgroundColor3 = Color3.fromRGB(30, 160, 80)
  else
    counter.BackgroundColor3 = Color3.fromRGB(220, 140, 30)
  end
end
render()
button.Activated:Connect(function()
  count += 1
  render()
end)
print("first-action-ready")
`;

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'FirstActionFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl:
      'synthetic (tools/fixtures/make-first-action-fixture.mjs)',
  },
  instances,
  scripts: [{ instanceId: scriptId, runContext: 'client', source }],
  assets: [],
  warnings: [],
};
const root = new URL('../../', import.meta.url);
const out = fileURLToPath(new URL(
  'test/fixtures/first-action-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
