import { describe, expect, it } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import {
  terrainFromBundle, terrainHeightAt, terrainMaterialAt,
  terrainSupportPoint,
} from '../src/character/aabb';
import {
  CharacterController, IDLE_INPUT, type CharacterInput,
} from '../src/character/controller';
import { buildScene } from '../src/render/scene';
import { diffBundles } from '../tools/save-back/bundleDiff.mjs';
import { compareBundles } from '../tools/save-back/rojoProject.mjs';
import { exportBundleDiff } from '../tools/save-back/saveBack.mjs';
import {
  chmodSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';

/**
 * Slice10 (ADR-0047): terrain voxel heights + water.
 * Exporter decode SmoothGrid diuji di tools/exporter/
 * test-exporter.luau case E; di sini kontrak bundle, renderer
 * mesh/air, collision heightfield, dan save-back dirty.
 */

// Grid 5x5 kolom, cellSize 4, pusat kolom x/z -8..8.
// Bukit Grass naik ke tengah, danau Water di (8,0) bed 0
// permukaan 3, kolom Air di (-8,-8).
function terrainBundle(): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'TerrainHeights', exportedAt: '1970-01-01T00:00:00Z',
      exporterVersion: 'test',
    },
    instances: [
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
      {
        id: 'game/workspace/terrain', className: 'Terrain', name: 'Terrain',
        parentId: 'game/workspace',
        properties: {
          WaterColor: { $type: 'Color3', value: [0.1, 0.4, 0.5] },
          WaterTransparency: 0.4, WaterWaveSize: 0.15, WaterWaveSpeed: 10,
        },
      },
      {
        id: 'game/workspace/spawn', className: 'SpawnLocation', name: 'Spawn',
        parentId: 'game/workspace',
        properties: {
          Size: { $type: 'Vector3', value: [4, 1, 4] },
          CFrame: {
            $type: 'CFrame',
            value: { position: [-8, 0.5, 8], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          },
          Neutral: true,
        },
      },
    ],
    scripts: [],
    assets: [],
    terrainProxy: {
      cellSize: 4,
      bounds: { min: [-8, 0, -8], max: [8, 4, 8] },
      heights: [
        [0, 0, 0, 0, 0],
        [0, 1, 2, 1, 0],
        [0, 2, 4, 2, 0],
        [0, 1, 2, 1, 0],
        [1, 1, 1, 1, 1],
      ],
      materials: [
        ['Air', 'Grass', 'Grass', 'Grass', 'Grass'],
        ['Grass', 'Grass', 'Rock', 'Grass', 'Grass'],
        ['Grass', 'Grass', 'Grass', 'Sand', 'Water'],
        ['Grass', 'Grass', 'Grass', 'Grass', 'Grass'],
        ['Grass', 'Grass', 'Grass', 'Grass', 'Grass'],
      ],
      waterHeights: [
        [0, 0, 0, 0, 0],
        [0, 1, 2, 1, 0],
        [0, 2, 4, 2, 3],
        [0, 1, 2, 1, 0],
        [1, 1, 1, 1, 1],
      ],
    },
    warnings: [],
  };
}

const input = (patch: Partial<CharacterInput>): CharacterInput =>
  ({ ...IDLE_INPUT, ...patch });
function run(c: CharacterController, inp: CharacterInput, steps: number): void {
  for (let i = 0; i < steps; i++) c.step(inp);
}

describe('slice10 terrain heights: validator bundle', () => {
  it('terrainProxy konsisten lolos, bentuk rusak ditolak bernama', () => {
    expect(validateBundleSemantics(terrainBundle())).toEqual([]);
    const badCellType = terrainBundle();
    (badCellType.terrainProxy!.heights![1] as unknown[])[0] = 'tinggi';
    expect(validateBundleSemantics(badCellType).join(' '))
      .toContain('terrainProxy.heights');
    // Grid ragged ditoleransi renderer defensif (Dot PR#32):
    // validator tidak menolaknya.
    const ragged = terrainBundle();
    ragged.terrainProxy!.materials!.push([]);
    expect(validateBundleSemantics(ragged)).toEqual([]);
    const orphanWater = terrainBundle();
    delete orphanWater.terrainProxy!.heights;
    expect(validateBundleSemantics(orphanWater).join(' '))
      .toContain('waterHeights requires heights');
    const nan = terrainBundle();
    nan.terrainProxy!.waterHeights![2]![4] = Number.NaN;
    expect(validateBundleSemantics(nan).join(' '))
      .toContain('terrainProxy.waterHeights');
    const badCell = terrainBundle();
    badCell.terrainProxy!.cellSize = 0;
    expect(validateBundleSemantics(badCell).join(' '))
      .toContain('cellSize');
  });
});

describe('slice10 terrain heights: renderer mesh + air', () => {
  it('quad air di waterHeights, tanah di heights (bed)', () => {
    const built = buildScene(terrainBundle());
    const proxy = built.scene.getObjectByName('__terrainProxy')!;
    expect(proxy).toBeDefined();
    const water = proxy.getObjectByName('__terrainWater') as THREE.Mesh;
    expect(water).toBeDefined();
    expect(built.scene.userData.terrainWaterCells).toBe(1);
    const pos = water.geometry.getAttribute('position');
    // Permukaan air 3 + 0.08 + amplitudo gelombang 0.15*0.4.
    for (let i = 0; i < pos.count; i++) {
      expect(pos.getY(i)).toBeCloseTo(3 + 0.08 + 0.06, 5);
      // Quad menutupi sel kolom (8,0): x 6..10, z -2..2.
      expect(pos.getX(i)).toBeGreaterThanOrEqual(6 - 1e-6);
      expect(pos.getX(i)).toBeLessThanOrEqual(10 + 1e-6);
    }
    const ground = proxy.getObjectByName('__terrainGround') as THREE.Mesh;
    const gpos = ground.geometry.getAttribute('position');
    let maxY = -Infinity;
    for (let i = 0; i < gpos.count; i++) maxY = Math.max(maxY, gpos.getY(i));
    expect(maxY).toBeCloseTo(4, 5); // puncak bukit heights
    const wmat = water.material as THREE.MeshStandardMaterial;
    expect(wmat.transparent).toBe(true);
    expect(wmat.depthWrite).toBe(false);
  });

  it('bundle lama tanpa waterHeights: quad air tetap di heights', () => {
    const bundle = terrainBundle();
    delete bundle.terrainProxy!.waterHeights;
    const built = buildScene(bundle);
    const water = built.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    const pos = water.geometry.getAttribute('position');
    expect(pos.getY(0)).toBeCloseTo(0 + 0.08 + 0.06, 5);
  });
});

describe('slice10 terrain heights: collision heightfield', () => {
  it('heightAt bilinear, Air/luar grid null, material terdekat', () => {
    const terrain = terrainFromBundle(terrainBundle())!;
    expect(terrain).not.toBeNull();
    expect(terrainHeightAt(terrain, 0, 0)).toBeCloseTo(4);
    expect(terrainHeightAt(terrain, -4, 0)).toBeCloseTo(2);
    // Di antara kolom (0,0)=4 dan (4,0)=2 sepanjang tepi sel: 3.
    expect(terrainHeightAt(terrain, 2, 0)).toBeCloseTo(3);
    expect(terrainHeightAt(terrain, -8, -8)).toBeNull(); // Air
    expect(terrainHeightAt(terrain, 40, 0)).toBeNull(); // luar grid
    expect(terrainMaterialAt(terrain, 8, 0)).toBe('Water');
    expect(terrainMaterialAt(terrain, 40, 0)).toBeNull();
  });

  it('avatar jatuh dan berdiri di permukaan terrain + Touched Terrain', () => {
    const c = new CharacterController(terrainBundle());
    c.teleport({ x: 0, y: 12, z: 0 });
    run(c, IDLE_INPUT, 90);
    expect(c.grounded).toBe(true);
    expect(c.position.y).toBeCloseTo(4 + 2.5, 4);
    expect(c.touchingIds.has('game/workspace/terrain')).toBe(true);
    const touched = c.drainTouchEvents()
      .filter((e) => e.phase === 'Touched' && e.name === 'Terrain');
    expect(touched).toHaveLength(1);
  });

  it('jalan mendaki lereng terrain mengikuti permukaan', () => {
    const c = new CharacterController(terrainBundle());
    c.teleport({ x: -8, y: 2.5, z: 0 });
    run(c, IDLE_INPUT, 5);
    expect(c.grounded).toBe(true);
    // Jalan +X (right=1, yaw 0) naik lereng ke puncak lalu turun.
    run(c, input({ right: 1 }), 60);
    expect(c.position.x).toBeGreaterThan(2);
    expect(c.grounded).toBe(true);
    const terrain = c.terrain!;
    const groundY = terrainHeightAt(terrain, c.position.x, c.position.z)!;
    expect(c.position.y - 2.5).toBeCloseTo(groundY, 3);
  });

  it('tebing terrain memblokir gerak horizontal', () => {
    const bundle = terrainBundle();
    // Tebing: separuh timur tinggi 12, barat 0.
    bundle.terrainProxy!.heights = bundle.terrainProxy!.heights!
      .map(() => [0, 0, 12, 12, 12]);
    bundle.terrainProxy!.materials = bundle.terrainProxy!.materials!
      .map(() => ['Grass', 'Grass', 'Rock', 'Rock', 'Rock']);
    delete bundle.terrainProxy!.waterHeights;
    const c = new CharacterController(bundle);
    c.teleport({ x: -8, y: 2.5, z: 0 });
    run(c, IDLE_INPUT, 5);
    run(c, input({ right: 1 }), 120);
    // Tidak menembus tebing (pusat kolom tebing x=0, lereng
    // bilinear mulai x=-4; avatar berhenti sebelum permukaan
    // melewati kaki+step).
    expect(c.position.x).toBeLessThan(0);
    expect(c.position.y).toBeLessThan(6);
  });

  it('kolom Water: berdiri di dasar (bed), bukan permukaan air', () => {
    const c = new CharacterController(terrainBundle());
    c.teleport({ x: 8, y: 10, z: 0 });
    run(c, IDLE_INPUT, 90);
    expect(c.grounded).toBe(true);
    expect(c.position.y).toBeCloseTo(0 + 2.5, 4);
  });

  it('spawn tertanam terrain diangkat ke permukaan', () => {
    const bundle = terrainBundle();
    // Spawn di (-8,8) di atas kolom heights baris terakhir = 1,
    // part spawn top y=1: kaki spawn y=1 pas. Naikkan terrain
    // di bawah spawn jadi 5: spawn harus terangkat.
    bundle.terrainProxy!.heights![4]![0] = 5;
    const c = new CharacterController(bundle);
    expect(c.spawn.position.y).toBeCloseTo(5 + 2.5, 4);
  });
});

describe('slice10 terrain heights: regresi review Sol', () => {
  it('fallback spawn terrain cincin mendarat di support, bukan Air tengah', () => {
    const bundle = terrainBundle();
    bundle.instances = bundle.instances
      .filter((i) => i.className !== 'SpawnLocation');
    bundle.terrainProxy!.materials = bundle.terrainProxy!.materials!
      .map((row, gz) => row.map((_, gx) =>
        (gx === 2 && gz === 2 ? 'Air' : 'Grass')));
    const c = new CharacterController(bundle);
    expect(c.spawn.fallback).toBe(true);
    expect(Math.abs(c.spawn.position.x) + Math.abs(c.spawn.position.z))
      .toBeGreaterThan(0);
    run(c, IDLE_INPUT, 180);
    expect(c.respawnCount).toBe(0);
    expect(c.grounded).toBe(true);
  });

  it('solidMask false (water-over-void) tidak memberi support', () => {
    const bundle = terrainBundle();
    bundle.terrainProxy!.solidMask = bundle.terrainProxy!.heights!
      .map((row) => row.map(() => true));
    bundle.terrainProxy!.solidMask[2]![4] = false; // kolom Water
    const terrain = terrainFromBundle(bundle)!;
    expect(terrainHeightAt(terrain, 8, 0)).toBeNull();
    expect(terrainHeightAt(terrain, 0, 0)).toBeCloseTo(4);
  });

  it('grid ragged legacy: material Air per sel tetap dihormati', () => {
    const bundle = terrainBundle();
    bundle.terrainProxy!.materials!.push([]);
    const terrain = terrainFromBundle(bundle)!;
    expect(terrain).not.toBeNull();
    expect(terrainHeightAt(terrain, -8, -8)).toBeNull(); // Air
    expect(terrainHeightAt(terrain, 0, 0)).toBeCloseTo(4);
    const raggedHeights = terrainBundle();
    raggedHeights.terrainProxy!.heights![0] = [0, 0];
    const terrain2 = terrainFromBundle(raggedHeights)!;
    expect(terrain2).not.toBeNull();
    expect(terrainHeightAt(terrain2, 0, 0)).toBeCloseTo(4);
  });

  it('patch pelana mengikuti triangulasi mesh, bukan bilinear', () => {
    const bundle = terrainBundle();
    bundle.terrainProxy = {
      cellSize: 4,
      bounds: { min: [0, 0, 0], max: [4, 16, 4] },
      heights: [[0, 16], [16, 0]],
      materials: [['Grass', 'Grass'], ['Grass', 'Grass']],
    };
    const terrain = terrainFromBundle(bundle)!;
    // Diagonal mesh (0,4)-(4,0) kedua ujung 16: pusat patch 16,
    // bilinear lama memberi 8 (melayang/tertanam dari mesh).
    expect(terrainHeightAt(terrain, 2, 2)).toBeCloseTo(16);
    expect(terrainHeightAt(terrain, 0, 0)).toBeCloseTo(0);
    expect(terrainHeightAt(terrain, 4, 4)).toBeCloseTo(0);
  });

  it('fallback tanpa support terrain mendarat di platform collider', () => {
    const bundle = terrainBundle();
    bundle.instances = bundle.instances
      .filter((i) => i.className !== 'SpawnLocation');
    bundle.terrainProxy!.materials = bundle.terrainProxy!.materials!
      .map((row) => row.map(() => 'Water'));
    bundle.terrainProxy!.solidMask = bundle.terrainProxy!.heights!
      .map((row) => row.map(() => false));
    bundle.instances.push({
      id: 'game/workspace/platform', className: 'Part', name: 'Platform',
      parentId: 'game/workspace',
      properties: {
        Size: { $type: 'Vector3', value: [6, 1, 6] },
        CFrame: {
          $type: 'CFrame',
          value: {
            position: [24, 0, 24],
            rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          },
        },
        Anchored: true,
      },
    });
    const c = new CharacterController(bundle);
    expect(c.spawn.position.x).toBeGreaterThan(21);
    expect(c.spawn.position.x).toBeLessThan(27);
    expect(c.spawn.position.z).toBeGreaterThan(21);
    expect(c.spawn.position.z).toBeLessThan(27);
    run(c, IDLE_INPUT, 240);
    expect(c.respawnCount).toBe(0);
    expect(c.grounded).toBe(true);
  });

  it('sudut ragged tak terpakai tidak membatalkan segitiga valid', () => {
    const bundle = terrainBundle();
    bundle.terrainProxy = {
      cellSize: 4,
      bounds: { min: [0, 0, 0], max: [4, 16, 4] },
      heights: [[0, 16], [16]],
      materials: [['Grass', 'Grass'], ['Grass']],
    };
    const terrain = terrainFromBundle(bundle)!;
    expect(terrainHeightAt(terrain, 1, 1)).toBeCloseTo(8);
  });

  it('diagonal bersama: vertex berbobot nol tanpa support tidak jatuh ke nearest', () => {
    const bundle = terrainBundle();
    bundle.terrainProxy = {
      cellSize: 4,
      bounds: { min: [0, 0, 0], max: [4, 24, 4] },
      heights: [[0, 16], [0, 24]],
      materials: [['Air', 'Grass'], ['Grass', 'Grass']],
      solidMask: [[false, true], [true, true]],
    };
    const terrain = terrainFromBundle(bundle)!;
    expect(terrainHeightAt(terrain, 3, 1)).toBeCloseTo(12);
  });

  it('fallback mempertahankan titik awal yang sudah ditopang collider', () => {
    const bundle = terrainBundle();
    bundle.instances = bundle.instances
      .filter((i) => i.className !== 'SpawnLocation');
    bundle.terrainProxy = null;
    const platform = (id: string, cx: number, w: number) => ({
      id, className: 'Part', name: id, parentId: 'game/workspace',
      properties: {
        Size: { $type: 'Vector3', value: [w, 1, 6] },
        CFrame: {
          $type: 'CFrame',
          value: {
            position: [cx, 0, 0],
            rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          },
        },
        Anchored: true,
      },
    });
    // Bbox gabungan x -100..100, pusat 0 sudah di platform lebar.
    bundle.instances.push(
      platform('game/workspace/wide', -47.5, 105),
      platform('game/workspace/small', 9, 2),
      platform('game/workspace/far', 99.5, 1),
    );
    const c = new CharacterController(bundle);
    expect(c.spawn.position.x).toBeCloseTo(0);
    run(c, IDLE_INPUT, 240);
    expect(c.respawnCount).toBe(0);
    expect(c.grounded).toBe(true);
  });

  it('spawn terangkat terrain tidak masuk platform di atasnya', () => {
    const bundle = terrainBundle();
    bundle.terrainProxy!.heights![4]![0] = 5;
    bundle.instances.push({
      id: 'game/workspace/platform', className: 'Part', name: 'Platform',
      parentId: 'game/workspace',
      properties: {
        Size: { $type: 'Vector3', value: [6, 2, 6] },
        CFrame: {
          $type: 'CFrame',
          value: {
            position: [-8, 7, 8],
            rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          },
        },
        Anchored: true,
      },
    });
    const c = new CharacterController(bundle);
    // Kaki spawn di atas platform (top y=8), bukan tertanam.
    expect(c.spawn.position.y - 2.5).toBeGreaterThanOrEqual(8 - 1e-9);
  });
});

describe('slice10 terrain heights: save-back dirty', () => {
  it('terrainProxy berubah ditolak jelas, tidak berubah tercatat', () => {
    const original = terrainBundle();
    const edited = terrainBundle();
    edited.terrainProxy!.heights![2]![2] = 9;
    expect(() => diffBundles(original, edited))
      .toThrow('terrainProxy berubah');
    const removed = terrainBundle();
    removed.terrainProxy = null;
    expect(() => diffBundles(original, removed))
      .toThrow('terrainProxy berubah');
    // Mutasi hanya waterHeights juga dirty (review Sol).
    const waterOnly = terrainBundle();
    waterOnly.terrainProxy!.waterHeights![2]![4] = 9;
    expect(() => diffBundles(original, waterOnly))
      .toThrow('terrainProxy berubah');
    const maskOnly = terrainBundle();
    maskOnly.terrainProxy!.solidMask =
      maskOnly.terrainProxy!.heights!.map((row) => row.map(() => true));
    expect(() => diffBundles(original, maskOnly))
      .toThrow('terrainProxy berubah');
    const plan = diffBundles(original, terrainBundle());
    expect(plan.terrainProxy).toBe('unchanged');
    expect(plan.counts).toEqual({ creates: 0, updates: 0, deletes: 0 });
    const noTerrain = terrainBundle();
    noTerrain.terrainProxy = null;
    const noTerrainEdit = terrainBundle();
    delete noTerrainEdit.terrainProxy;
    expect(diffBundles(noTerrain, noTerrainEdit).terrainProxy)
      .toBe('absent');
  });
});

describe('slice10 terrain heights: regresi Dot PR#77 (88, 2 P2)', () => {
  it('satu grid ter-sample mesh+collision: puncak 256 kolom tidak terlewat, di atas cap hilang dari keduanya', () => {
    // P2-1: mesh dulu ter-cap 192 segmen sehingga puncak grid
    // 256 kolom (maksimum agregasi exporter) di gx=2 terlewat
    // sampling vertex, tapi collision grid penuh memberi lantai
    // tak terlihat setinggi puncak. Sekarang cap 256 + sampling
    // bersama (terrainGrid.ts): 256 kolom utuh di mesh dan
    // collision; grid di atas cap ter-sample identik di keduanya.
    const gridBundle = (cols: number, peakGx: number) => {
      const bundle = terrainBundle();
      const heights = Array.from(
        { length: 3 }, () => Array<number>(cols).fill(0));
      heights[1]![peakGx] = 40;
      bundle.terrainProxy = {
        cellSize: 4,
        bounds: { min: [0, 0, 0], max: [(cols - 1) * 4, 40, 8] },
        heights,
        materials: Array.from(
          { length: 3 }, () => Array<string>(cols).fill('Grass')),
      };
      return bundle;
    };
    const meshMaxY = (bundle: PlaytestBundle): number => {
      const built = buildScene(bundle);
      const ground = built.scene.getObjectByName('__terrainProxy')!
        .getObjectByName('__terrainGround') as THREE.Mesh;
      const pos = ground.geometry.getAttribute('position');
      let max = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        max = Math.max(max, pos.getY(i));
      }
      return max;
    };
    // 256 kolom, puncak gx=2 (terlewat cap 192 lama): tergambar
    // dan ter-collision sama persis.
    const full = gridBundle(256, 2);
    expect(meshMaxY(full)).toBeCloseTo(40);
    const fullTerrain = terrainFromBundle(full)!;
    expect(fullTerrain.sampled).toBe(false);
    expect(terrainHeightAt(fullTerrain, 8, 4)).toBeCloseTo(40);
    // 512 kolom di atas cap: puncak gx=3 terlewat sampling
    // bersama — hilang dari mesh DAN collision (bukan lantai
    // tak terlihat).
    const sampled = gridBundle(512, 3);
    expect(meshMaxY(sampled)).toBeCloseTo(0);
    const sampledTerrain = terrainFromBundle(sampled)!;
    expect(sampledTerrain.sampled).toBe(true);
    expect(terrainHeightAt(sampledTerrain, 12, 4)).toBeCloseTo(0);
    expect(sampledTerrain.maxY).toBeCloseTo(0);
  });

  it('loop2: sampel ragged di atas cap tanpa solidMask = tanpa support, tetangga tetap support', () => {
    // P2 loop2 (Dot 89): jalur ter-sample dulu mengubah sel
    // heights hilang (baris pendek ragged) menjadi 0 — fallback
    // visual mesh — lalu collision memberi lantai palsu y=0 di
    // sel yang tidak punya data, apalagi tanpa solidMask yang
    // menandainya false. Fallback visual dan mask support kini
    // terpisah: vertex mesh tetap 0, sampel hilang tanpa support.
    const bundle = terrainBundle();
    const cols = 512; // rawSegX 511 > cap 256 -> ter-sample
    const heights = Array.from(
      { length: 3 }, () => Array<number>(cols).fill(6));
    // Baris tengah pendek: gx >= 10 hilang. Indeks ter-sample
    // ix=4 -> gx=8 (ada), ix=5 -> gx=10 (hilang pertama).
    heights[1] = Array<number>(10).fill(6);
    bundle.terrainProxy = {
      cellSize: 4,
      bounds: { min: [0, 0, 0], max: [(cols - 1) * 4, 6, 8] },
      heights,
      materials: Array.from(
        { length: 3 }, () => Array<string>(cols).fill('Grass')),
      // Sengaja tanpa solidMask: mask support harus diturunkan
      // dari keberadaan sampel, bukan mengandalkan field bundle.
    };
    const terrain = terrainFromBundle(bundle)!;
    expect(terrain.sampled).toBe(true);
    // Jarak vertex efektif 2044/256; ix=5 -> x sampel hilang,
    // ix=4 -> tetangga kiri yang ada; z tengah = 4.
    const missingX = 5 * (2044 / 256);
    const adjacentX = 4 * (2044 / 256);
    expect(terrainHeightAt(terrain, missingX, 4)).toBeNull();
    expect(terrainHeightAt(terrain, adjacentX, 4)).toBeCloseTo(6);
    // Interpolasi menuju sel hilang tidak meluncur ke fallback
    // visual 0: sudut hilang berbobot -> tinggi tetangga
    // terdekat, persis ragged tidak ter-sample. Bounds Y juga
    // tidak memuat 0 palsu.
    expect(terrainHeightAt(
      terrain, adjacentX + 0.4 * (2044 / 256), 4)).toBeCloseTo(6);
    expect(terrain.minY).toBeCloseTo(6);
    expect(terrain.maxY).toBeCloseTo(6);
    // Tetangga baris atas/bawah pada x yang sama tetap support.
    expect(terrainHeightAt(terrain, missingX, 0)).toBeCloseTo(6);
    expect(terrainHeightAt(terrain, missingX, 8)).toBeCloseTo(6);
    // Mask support ter-sample eksplisit walau bundle tanpa
    // solidMask; heights hilang tidak menyamar jadi 0 finite.
    expect(terrain.solidMask?.[1]?.[5]).toBe(false);
    expect(terrain.solidMask?.[1]?.[4]).toBe(true);
    expect(Number.isFinite(terrain.heights[1]![5])).toBe(false);
    // Fallback spawn tidak memilih sel hilang sebagai support.
    const support = terrainSupportPoint(terrain, missingX, 4)!;
    expect(support).not.toBeNull();
    expect(support.y).toBeCloseTo(6);
    expect(support.x === missingX && support.z === 4).toBe(false);
    // Visual mesh tetap fallback 0 di vertex sampel hilang
    // (bidang kontinu), terpisah dari support collision.
    const built = buildScene(bundle);
    const ground = built.scene.getObjectByName('__terrainProxy')!
      .getObjectByName('__terrainGround') as THREE.Mesh;
    const pos = ground.geometry.getAttribute('position');
    let visualY: number | null = null;
    for (let i = 0; i < pos.count; i++) {
      // Lokal mesh: x digeser -width/2, z -depth/2 dari dunia.
      if (Math.abs(pos.getX(i) - (missingX - 2044 / 2)) < 1e-3
        && Math.abs(pos.getZ(i)) < 1e-3) {
        visualY = pos.getY(i);
      }
    }
    expect(visualY).toBeCloseTo(0);
  });

  it('save-back: Terrain dihapus/diduplikat/di-reparent walau terrainProxy disalin utuh ditolak', () => {
    // P2-2: terrainProxy salinan utuh tidak menyelamatkan voxel
    // bila instance Terrain-nya sendiri dihapus dari bundle edit.
    const deleted = terrainBundle();
    deleted.instances = deleted.instances
      .filter((i) => i.className !== 'Terrain');
    expect(deleted.terrainProxy).toEqual(terrainBundle().terrainProxy);
    expect(() => diffBundles(terrainBundle(), deleted))
      .toThrow('instance Terrain berubah');
    const copied = terrainBundle();
    copied.instances.push({
      id: 'game/workspace/terrain-2', className: 'Terrain',
      name: 'Terrain', parentId: 'game/workspace',
    });
    expect(() => diffBundles(terrainBundle(), copied))
      .toThrow('instance Terrain berubah');
    const reparented = terrainBundle();
    reparented.instances
      .find((i) => i.className === 'Terrain')!.parentId = 'game';
    expect(() => diffBundles(terrainBundle(), reparented))
      .toThrow('instance Terrain berubah');
    // Property air Terrain tetap boleh berubah (voxel utuh).
    const waterProps = terrainBundle();
    waterProps.instances
      .find((i) => i.className === 'Terrain')!
      .properties!.WaterTransparency = 0.9;
    expect(diffBundles(terrainBundle(), waterProps).terrainProxy)
      .toBe('unchanged');
  });

  it('compare strict (save file asli) mismatch terrainProxy = error, lossy (Rojo) = warning terpisah', () => {
    const lost = terrainBundle();
    lost.terrainProxy = null;
    const lossy = compareBundles(terrainBundle(), lost);
    expect(lossy.errors).toEqual([]);
    expect(lossy.warnings.join(' ')).toContain('terrainProxy');
    const strict = compareBundles(
      terrainBundle(), lost, { terrainProxy: 'strict' });
    expect(strict.errors.join(' ')).toContain('terrainProxy');
    expect(strict.errors.join(' ')).toContain('mode save');
    expect(strict.warnings.join(' ')).not.toContain('terrainProxy');
    const intact = compareBundles(
      terrainBundle(), terrainBundle(), { terrainProxy: 'strict' });
    expect(intact.errors).toEqual([]);
  });

  it('mode save strict: reimpor kehilangan terrainProxy menggagalkan exportBundleDiff, utuh lolos', async () => {
    // Lune palsu: apply menyalin place asli, exporter menulis
    // reimpor dari file FAKE_REIMPORT — membuktikan wiring
    // strict di pipeline save (bukan hanya compareBundles).
    const root = mkdtempSync(join(tmpdir(), 'roplay-terrain-strict-'));
    try {
      const fakeLune = join(root, 'fake-lune');
      writeFileSync(fakeLune, [
        '#!/usr/bin/env node',
        "const fs = require('node:fs');",
        "if (process.argv[3].includes('apply-bundle-diff')) {",
        '  fs.copyFileSync(process.argv[5], process.argv[7]);',
        '} else {',
        '  fs.copyFileSync(process.env.FAKE_REIMPORT, process.argv[6]);',
        '}',
        '',
      ].join('\n'));
      chmodSync(fakeLune, 0o755);
      const originalPlacePath = join(root, 'Place.rbxl');
      writeFileSync(originalPlacePath, 'place-asli');
      const lost = terrainBundle();
      lost.terrainProxy = null;
      const lostPath = join(root, 'reimport-lost.json');
      writeFileSync(lostPath, JSON.stringify(lost));
      process.env.FAKE_REIMPORT = lostPath;
      await expect(exportBundleDiff(terrainBundle(), {
        originalBundle: terrainBundle(),
        originalPlacePath,
        lunePath: fakeLune,
      })).rejects.toMatchObject({
        status: 422,
        code: 'saveback-roundtrip',
        report: {
          errors: [expect.stringContaining('terrainProxy')],
        },
      });
      const intactPath = join(root, 'reimport-intact.json');
      writeFileSync(intactPath, JSON.stringify(terrainBundle()));
      process.env.FAKE_REIMPORT = intactPath;
      const result = await exportBundleDiff(terrainBundle(), {
        originalBundle: terrainBundle(),
        originalPlacePath,
        lunePath: fakeLune,
      });
      expect(result.report.errors).toEqual([]);
      expect(result.report.terrainProxy).toBe('unchanged');
      expect(result.report.preservedOriginalData).toBe(true);
    } finally {
      delete process.env.FAKE_REIMPORT;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
