#!/usr/bin/env node
/**
 * Fixture slice10 terrain heights (ADR-0047): pulau bukit Grass/
 * Rock, pantai Sand, danau Water (bed di heights, permukaan di
 * waterHeights), kolom Air di tepi, dermaga part di atas air,
 * SpawnLocation di pantai. Bentuk grid meniru keluaran exporter
 * decode SmoothGrid: cellSize 4, bounds XZ pusat kolom tepi.
 * Deterministik; jalankan: node tools/fixtures/make-terrain-fixture.mjs
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Grid 17x17 kolom, pusat kolom x/z -32..32 langkah 4.
const N = 17;
const heights = [];
const materials = [];
const waterHeights = [];
for (let gz = 0; gz < N; gz++) {
  const hRow = [];
  const mRow = [];
  const wRow = [];
  for (let gx = 0; gx < N; gx++) {
    const x = -32 + gx * 4;
    const z = -32 + gz * 4;
    // Bukit utama barat laut + lembah danau timur.
    const hill = 14 * Math.exp(-(((x + 14) ** 2) + ((z + 10) ** 2)) / 320);
    const lakeDip = -4 * Math.exp(-(((x - 16) ** 2) + ((z - 6) ** 2)) / 180);
    let h = Math.round((1.5 + hill + lakeDip) * 4) / 4;
    const distLake = Math.hypot(x - 16, z - 6);
    let material = 'Grass';
    let water = h;
    if (distLake < 13) {
      material = 'Water';
      h = Math.min(h, 0.5); // bed danau
      water = 2.5; // permukaan air di atas bed
    } else if (distLake < 17 || h < 2) {
      material = 'Sand';
    } else if (h > 10) {
      material = 'Rock';
    }
    if (gx === 0 && gz === 0) material = 'Air';
    hRow.push(h);
    mRow.push(material);
    wRow.push(water);
  }
  heights.push(hRow);
  materials.push(mRow);
  waterHeights.push(wRow);
}

const cf = (x, y, z) => ({
  $type: 'CFrame',
  value: { position: [x, y, z], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
});
const v3 = (x, y, z) => ({ $type: 'Vector3', value: [x, y, z] });
const c3 = (r, g, b) => ({ $type: 'Color3', value: [r, g, b] });
const en = (name) => ({ $type: 'Enum', value: { enum: 'Material', name } });

const instances = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  {
    id: 'game/workspace/terrain', className: 'Terrain', name: 'Terrain',
    parentId: 'game/workspace',
    properties: {
      WaterColor: c3(0.05, 0.35, 0.55),
      WaterTransparency: 0.35,
      WaterWaveSize: 0.15,
      WaterWaveSpeed: 10,
    },
  },
  {
    id: 'game/lighting', className: 'Lighting', name: 'Lighting', parentId: 'game',
    properties: { ClockTime: 13.5, Brightness: 2 },
  },
  {
    id: 'game/workspace/spawn', className: 'SpawnLocation', name: 'Spawn',
    parentId: 'game/workspace',
    properties: {
      Size: v3(6, 1, 6), CFrame: cf(-24, 2, 20), Neutral: true,
      Color: c3(0.9, 0.85, 0.6), Material: en('Sand'),
    },
  },
  {
    // Dermaga kayu di atas danau: objek quest di atas/di balik air
    // harus tetap terbaca (air non-oklusif ADR-0018).
    id: 'game/workspace/dermaga', className: 'Part', name: 'Dermaga',
    parentId: 'game/workspace',
    properties: {
      Size: v3(16, 0.6, 4), CFrame: cf(12, 3.4, 6), Anchored: true,
      Color: c3(0.45, 0.3, 0.16), Material: en('WoodPlanks'),
    },
  },
  {
    id: 'game/workspace/koin', className: 'Part', name: 'KoinDanau',
    parentId: 'game/workspace',
    properties: {
      Size: v3(2, 2, 2), CFrame: cf(20, 1.2, 6), Anchored: true,
      Color: c3(1, 0.85, 0.1), Material: en('Neon'),
    },
  },
  {
    id: 'game/workspace/pohon', className: 'Part', name: 'PohonBukit',
    parentId: 'game/workspace',
    properties: {
      Size: v3(3, 9, 3), CFrame: cf(-14, 17, -10), Anchored: true,
      Color: c3(0.15, 0.45, 0.15), Material: en('Grass'),
    },
  },
];

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'TerrainHeightsFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-terrain-fixture.mjs)',
  },
  instances,
  scripts: [],
  assets: [],
  terrainProxy: {
    cellSize: 4,
    bounds: { min: [-32, 0.5, -32], max: [32, 15.5, 32] },
    heights,
    materials,
    waterHeights,
  },
  warnings: [],
};

const out = join(root, 'test/fixtures/terrain-heights-bundle.json');
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
const waterCells = materials.flat().filter((m) => m === 'Water').length;
console.log(`wrote ${out}: grid ${N}x${N}, water cells ${waterCells}`);
