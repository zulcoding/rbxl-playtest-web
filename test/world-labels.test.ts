import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  OcclusionGrid, OcclusionGridCache, billboardMetrics,
  distanceFade, faceNormalWorld, hasWorldContent, isBackface,
  offsetAttenuation, pixelsPerStud, selectWorldLabels,
  surfaceMetrics, worldVisualIdentity,
} from '../src/gui/worldLabels';
import type { Collider } from '../src/character/aabb';

/**
 * V8 (issue #41): paritas Billboard/Surface ss-compare P0 —
 * skala perspektif, fade MaxDistance, occlusion, backface,
 * skip kosong/duplikat, cap label terdekat.
 */

function collider(
  id: string,
  min: [number, number, number],
  max: [number, number, number],
  canCollide = true,
): Collider {
  return {
    instanceId: id, name: id, className: 'Part', canCollide,
    canTouch: true, rotated: false,
    box: {
      min: { x: min[0], y: min[1], z: min[2] },
      max: { x: max[0], y: max[1], z: max[2] },
    },
  };
}

describe('V8 world labels', () => {
  it('pixelsPerStud perspektif sejati: jarak 2x = setengah', () => {
    const near = pixelsPerStud(20, 600, 60);
    const far = pixelsPerStud(40, 600, 60);
    expect(near).toBeCloseTo(far * 2, 6);
    expect(near).toBeCloseTo(600 / (2 * 20 * Math.tan(Math.PI / 6)), 6);
  });

  it('billboard scale stud mengecil perspektif, offset dekat utuh jauh atenuasi', () => {
    // Size scale 4x1 stud: layout 200x50 @50pps.
    const near = billboardMetrics([4, 0, 1, 0], 10, 600, 60);
    const far = billboardMetrics([4, 0, 1, 0], 40, 600, 60);
    expect(near.layoutWidth).toBe(200);
    expect(far.displayWidth).toBeCloseTo(near.displayWidth / 4, 6);
    // Offset Desa 170x40: dekat (<=25) persis, 50 stud setengah,
    // 70 stud (MaxDistance Desa) jauh lebih kecil dari konstan.
    const close = billboardMetrics([0, 170, 0, 40], 14, 600, 60);
    expect(close.scaleX).toBe(1);
    expect(close.scaleY).toBe(1);
    expect(close.displayWidth).toBe(170);
    const mid = billboardMetrics([0, 170, 0, 40], 50, 600, 60);
    expect(mid.displayWidth).toBeCloseTo(85, 6);
    const edge = billboardMetrics([0, 170, 0, 40], 70, 600, 60);
    expect(edge.displayWidth).toBeLessThan(65);
    expect(offsetAttenuation(25)).toBe(1);
    expect(offsetAttenuation(100)).toBe(0.25);
  });

  it('fade MaxDistance + soft-cap tak terbatas, AlwaysOnTop tetap', () => {
    expect(distanceFade(30, 60, false)).toBe(1);
    expect(distanceFade(45, 60, false)).toBe(1);
    expect(distanceFade(52.5, 60, false)).toBeCloseTo(0.5, 6);
    expect(distanceFade(61, 60, false)).toBe(0);
    expect(distanceFade(100, 0, false)).toBe(1);
    expect(distanceFade(190, 0, false)).toBeCloseTo(0.5, 6);
    expect(distanceFade(500, 0, false)).toBe(0);
    expect(distanceFade(500, 0, true)).toBe(1);
  });

  it('surface: muka fisik perspektif, CanvasSize ruang layout', () => {
    // Papan 6x2 stud, canvas default 800x600.
    const near = surfaceMetrics([6, 2], [800, 600], 50, 12, 600, 60);
    const far = surfaceMetrics([6, 2], [800, 600], 50, 48, 600, 60);
    expect(near.layoutWidth).toBe(800);
    expect(far.displayWidth).toBeCloseTo(near.displayWidth / 4, 6);
    // Tanpa CanvasSize: layout muka x PixelsPerStud.
    const noCanvas = surfaceMetrics([6, 2], null, 50, 12, 600, 60);
    expect(noCanvas.layoutWidth).toBe(300);
    expect(noCanvas.layoutHeight).toBe(100);
  });

  it('backface SurfaceGui: depan tampil, belakang sembunyi, rotasi ikut', () => {
    const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const front = faceNormalWorld('Front', identity);
    expect(front).toEqual([0, 0, -1]);
    expect(isBackface(front, [0, 0, 0], [0, 0, -10])).toBe(false);
    expect(isBackface(front, [0, 0, 0], [0, 0, 10])).toBe(true);
    // Yaw 180 derajat: muka Front kini menghadap +Z.
    const yaw180 = [-1, 0, 0, 0, 1, 0, 0, 0, -1];
    const rotated = faceNormalWorld('Front', yaw180);
    expect(rotated[2]).toBeCloseTo(1, 6);
    expect(isBackface(rotated, [0, 0, 0], [0, 0, 10])).toBe(false);
  });

  it('skip kosong: bubble Text kosong tanpa isi, teks/gambar tampil', () => {
    const bubble = {
      className: 'BillboardGui', props: {},
      children: [{
        className: 'TextLabel', props: { Text: '', Visible: true },
        children: [],
      }],
    };
    expect(hasWorldContent(bubble)).toBe(false);
    const named = {
      className: 'BillboardGui', props: {},
      children: [{
        className: 'Frame', props: { Visible: true },
        children: [{
          className: 'TextLabel',
          props: { Text: 'Warung', Visible: true }, children: [],
        }],
      }],
    };
    expect(hasWorldContent(named)).toBe(true);
    const hiddenText = {
      className: 'BillboardGui', props: {},
      children: [{
        className: 'TextLabel',
        props: { Text: 'Rahasia', Visible: false }, children: [],
      }],
    };
    expect(hasWorldContent(hiddenText)).toBe(false);
  });

  it('cap + duplikat: AlwaysOnTop dulu, terdekat, dup persis satu', () => {
    const candidates = [
      { id: 'far', distance: 90, alwaysOnTop: false, dedupeKey: 'A|0,0,0' },
      { id: 'dup1', distance: 30, alwaysOnTop: false, dedupeKey: 'B|1,2,3' },
      { id: 'dup2', distance: 31, alwaysOnTop: false, dedupeKey: 'B|1,2,3' },
      { id: 'quest', distance: 120, alwaysOnTop: true, dedupeKey: 'Q|9,9,9' },
      { id: 'near', distance: 10, alwaysOnTop: false, dedupeKey: 'C|4,4,4' },
    ];
    const selected = selectWorldLabels(candidates, 3);
    expect(selected.map((c) => c.id)).toEqual(['quest', 'near', 'dup1']);
  });

  it('occlusion grid: dinding memblokir, adornee sendiri + transparan tidak (ADR-0046 visual)', () => {
    const grid = new OcclusionGrid([
      collider('wall', [-5, 0, -1], [5, 10, 1]),
      collider('sign', [-1, 2, -11], [1, 4, -9]),
      // Transparan penuh: tidak memblokir walau di jalur sinar.
      { ...collider('ghost', [-5, 0, 4], [5, 10, 6], false),
        transparency: 1 },
    ]);
    // Kamera z=20 -> sign z=-10 melewati wall z=0: ter-occlude.
    expect(grid.isOccluded([0, 3, 20], [0, 3, -10], 'sign')).toBe(true);
    // Tanpa wall di jalur (x=20): bebas.
    expect(grid.isOccluded([20, 3, 20], [20, 3, -10], 'sign')).toBe(false);
    // Jangkar di permukaan adornee sendiri tidak memblokir dirinya.
    const own = new OcclusionGrid([
      collider('sign', [-1, 2, -11], [1, 4, -9]),
    ]);
    expect(own.isOccluded([0, 3, 20], [0, 3, -9], 'sign')).toBe(false);
    // Collider raksasa tetap dicek.
    const huge = new OcclusionGrid([
      collider('terrain', [-500, -10, -1], [500, 10, 1]),
    ]);
    expect(huge.isOccluded([0, 3, 20], [0, 3, -10])).toBe(true);
  });

  it('kamera THREE: label jauh lebih kecil dari label dekat (proyeksi)', () => {
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);
    camera.updateMatrixWorld();
    const near = billboardMetrics(
      [0, 170, 0, 40],
      camera.position.distanceTo(new THREE.Vector3(0, 0, -15)),
      600, camera.fov,
    );
    const far = billboardMetrics(
      [0, 170, 0, 40],
      camera.position.distanceTo(new THREE.Vector3(0, 0, -60)),
      600, camera.fov,
    );
    expect(near.displayWidth).toBe(170);
    expect(far.displayWidth).toBeCloseTo(170 * 25 / 60, 4);
  });

  it('aspek XY independen: canvas tak sebanding + campuran stud/offset (Dot P2-01)', () => {
    // Papan 6x2 stud, CanvasSize 800x600 (aspek 1,33 vs muka 3):
    // tinggi tampil wajib 2 stud terproyeksi, bukan layout*scaleX.
    const m = surfaceMetrics([6, 2], [800, 600], 50, 12, 600, 60);
    const pps = pixelsPerStud(12, 600, 60);
    expect(m.displayWidth).toBeCloseTo(6 * pps, 6);
    expect(m.displayHeight).toBeCloseTo(2 * pps, 6);
    expect(m.displayWidth / m.displayHeight).toBeCloseTo(3, 6);
    expect(m.scaleX).not.toBeCloseTo(m.scaleY, 3);
    // Billboard campuran: lebar scale-stud, tinggi offset piksel.
    const mixed = billboardMetrics([4, 0, 0, 40], 50, 600, 60);
    expect(mixed.displayWidth)
      .toBeCloseTo(4 * pixelsPerStud(50, 600, 60), 6);
    expect(mixed.displayHeight).toBeCloseTo(40 * 0.5, 6);
    // Sebaliknya: lebar offset, tinggi scale-stud.
    const mixed2 = billboardMetrics([0, 170, 1, 0], 50, 600, 60);
    expect(mixed2.displayWidth).toBeCloseTo(85, 6);
    expect(mixed2.displayHeight)
      .toBeCloseTo(pixelsPerStud(50, 600, 60), 6);
  });

  it('occlusion DDA: diagonal + sudut sel tidak terlewat (Dot P2-03)', () => {
    // Sinar diagonal 45 derajat di bidang XZ melewati sudut sel
    // (32,32) persis; dinding kecil tepat di sudut itu.
    const corner = new OcclusionGrid([
      collider('corner', [31, 0, 31], [33, 10, 33]),
    ], 32);
    expect(corner.isOccluded([0, 5, 0], [64, 5, 64])).toBe(true);
    // Dinding hanya di sel sisi sudut (x>=32, z<32) yang disentuh
    // sinar tepat di titik sudut (32,32): tetap terdeteksi.
    const side = new OcclusionGrid([
      collider('side', [32, 0, 30], [34, 10, 32]),
    ], 32);
    expect(side.isOccluded([0, 5, 0], [64, 5, 64])).toBe(true);
    // Diagonal 3D menembus sel yang tidak dilewati marching kasar.
    const diag = new OcclusionGrid([
      collider('diag', [40, 40, -2], [44, 44, 2]),
    ], 32);
    expect(diag.isOccluded([0, 0, 0], [80, 80, 0])).toBe(true);
    // Jalur diagonal bebas tetap bebas.
    expect(diag.isOccluded([0, 60, 0], [80, 60, 0])).toBe(false);
  });

  it('grid revisi: collider bergerak array+panjang sama (Dot P2-02)', () => {
    const wall = collider('door', [20, 0, -1], [24, 10, 1]);
    const colliders = [wall];
    const cache = new OcclusionGridCache();
    // Pintu di x=20..24, jalur x=0 bebas.
    expect(cache.get(colliders)
      .isOccluded([0, 5, 20], [0, 5, -10])).toBe(false);
    // Pintu geser menutup jalur: elemen diganti in-place,
    // array + panjang sama persis (bridge/studio).
    colliders[0] = collider('door', [-2, 0, -1], [2, 10, 1]);
    expect(cache.get(colliders)
      .isOccluded([0, 5, 20], [0, 5, -10])).toBe(true);
    // Pintu jadi transparan penuh: bebas lagi (opaque
    // CanCollide=false tetap memblokir, ADR-0046).
    colliders[0] = { ...collider('door', [-2, 0, -1], [2, 10, 1], false),
      transparency: 1 };
    expect(cache.get(colliders)
      .isOccluded([0, 5, 20], [0, 5, -10])).toBe(false);
    // Collider hilang dari array: tidak memblokir dari kuburan.
    colliders[0] = collider('door', [-2, 0, -1], [2, 10, 1]);
    expect(cache.get(colliders)
      .isOccluded([0, 5, 20], [0, 5, -10])).toBe(true);
    colliders.length = 0;
    expect(cache.get(colliders)
      .isOccluded([0, 5, 20], [0, 5, -10])).toBe(false);
  });

  it('dedupe identitas visual + prioritas dulu (Dot P2-04)', () => {
    const img = (image: string) => ({
      className: 'BillboardGui', props: {},
      children: [{
        className: 'ImageLabel',
        props: { Image: image, Visible: true }, children: [],
      }],
    });
    // Gambar beda = identitas beda (dulu teks kosong bertabrakan).
    expect(worldVisualIdentity(img('rbxassetid://1')))
      .not.toBe(worldVisualIdentity(img('rbxassetid://2')));
    expect(worldVisualIdentity(img('rbxassetid://1')))
      .toBe(worldVisualIdentity(img('rbxassetid://1')));
    // AlwaysOnTop menang dedupe walau kandidat biasa lebih dulu.
    const selected = selectWorldLabels([
      { id: 'plain', distance: 10, alwaysOnTop: false, dedupeKey: 'K' },
      { id: 'quest', distance: 50, alwaysOnTop: true, dedupeKey: 'K' },
    ]);
    expect(selected.map((c) => c.id)).toEqual(['quest']);
  });

  it('dedupe root: Size/CanvasSize/kelas root beda tidak bertabrakan (Dot loop2 P2-02)', () => {
    const child = {
      className: 'TextLabel',
      props: { Text: 'Warung', Visible: true }, children: [],
    };
    const billboard = (size: unknown) => ({
      className: 'BillboardGui',
      props: { Enabled: true, Size: size },
      children: [child],
    });
    // Anak + jangkar identik, Size root beda = label beda.
    expect(worldVisualIdentity(billboard({ __t: 'UDim2', v: [0, 200, 0, 50] })))
      .not.toBe(worldVisualIdentity(
        billboard({ __t: 'UDim2', v: [0, 400, 0, 50] })));
    expect(worldVisualIdentity(billboard({ __t: 'UDim2', v: [0, 200, 0, 50] })))
      .toBe(worldVisualIdentity(
        billboard({ __t: 'UDim2', v: [0, 200, 0, 50] })));
    const surface = (canvas: unknown) => ({
      className: 'SurfaceGui',
      props: { Enabled: true, CanvasSize: canvas, Face: 'Back' },
      children: [child],
    });
    expect(worldVisualIdentity(surface({ __t: 'Vector2', v: [400, 200] })))
      .not.toBe(worldVisualIdentity(
        surface({ __t: 'Vector2', v: [800, 200] })));
    // Kelas root beda walau props+anak sama persis.
    expect(worldVisualIdentity({
      className: 'BillboardGui', props: {}, children: [child],
    })).not.toBe(worldVisualIdentity({
      className: 'SurfaceGui', props: {}, children: [child],
    }));
  });
});
