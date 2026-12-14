import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  OcclusionGrid, billboardMetrics, distanceFade, faceNormalWorld,
  hasWorldContent, isBackface, offsetAttenuation, pixelsPerStud,
  selectWorldLabels, surfaceMetrics,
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
    expect(close.scale).toBe(1);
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

  it('occlusion grid: dinding memblokir, adornee sendiri + non-collide tidak', () => {
    const grid = new OcclusionGrid([
      collider('wall', [-5, 0, -1], [5, 10, 1]),
      collider('sign', [-1, 2, -11], [1, 4, -9]),
      collider('ghost', [-5, 0, 4], [5, 10, 6], false),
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
});
