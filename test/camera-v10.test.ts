import { describe, expect, it } from 'vitest';
import {
  CAMERA_EPSILON, CAMERA_MAX_ZOOM, CAMERA_RADIUS,
  isCameraOccluder, ThirdPersonCamera,
} from '../src/character/camera';
import { vec3, type Collider } from '../src/character/aabb';
import { parseCapture, parseFreeCam } from '../src/character/freecam';

function collider(partial: Partial<Collider> & {
  min: [number, number, number]; max: [number, number, number];
}): Collider {
  const { min, max, ...rest } = partial;
  return {
    instanceId: 'x', name: 'X', className: 'Part',
    box: { min: vec3(...min), max: vec3(...max) },
    canCollide: true, canTouch: true, rotated: false,
    ...rest,
  };
}

function cam(distance = 14): ThirdPersonCamera {
  const c = new ThirdPersonCamera();
  c.yaw = 0; c.pitch = 0; c.distance = distance;
  c.currentDistance = distance;
  return c;
}
const target = vec3(0, 4, 0); // back direction +Z

describe('V10 kamera occlusion (ss-compare P1)', () => {
  it('atap solid CanCollide=false menghalangi kamera (Mancing warung)', () => {
    const roof = collider({
      min: [-10, 2, 6], max: [10, 8, 6.4],
      canCollide: false, transparency: 0,
    });
    expect(isCameraOccluder(roof)).toBe(true);
    const allowed = cam().allowedDistance(target, [roof]);
    expect(allowed).toBeCloseTo(6 - CAMERA_RADIUS - CAMERA_EPSILON, 6);
    expect(allowed).toBeLessThan(6);
  });

  it('dekorasi transparan + CanQuery=false tidak menarik kamera', () => {
    const deco = collider({
      min: [-10, 2, 6], max: [10, 8, 6.4],
      canCollide: false, transparency: 0.95,
    });
    const noQuery = collider({
      min: [-10, 2, 6], max: [10, 8, 6.4], canQuery: false,
    });
    expect(isCameraOccluder(deco)).toBe(false);
    expect(isCameraOccluder(noQuery)).toBe(false);
    expect(cam().allowedDistance(target, [deco, noQuery])).toBe(14);
  });

  it('flag dekorasi tipis non-CanCollide tidak menarik kamera', () => {
    const flag = collider({
      min: [0.5, 2, 0.9], max: [0.66, 8, 3.5], canCollide: false,
    });
    expect(isCameraOccluder(flag)).toBe(false);
    expect(cam().allowedDistance(target, [flag])).toBe(14);
  });

  it('tudung lampu kecil non-CanCollide tidak menarik overview', () => {
    const cap = collider({
      min: [0.1, 7, 3.1], max: [1.9, 7.35, 4.9], canCollide: false,
    });
    expect(isCameraOccluder(cap)).toBe(false);
  });

  it('target di dalam AABB tidak meruntuhkan distance ke 0.05 (plaza Desa)', () => {
    const arch = collider({ min: [-3, 0, -3], max: [3, 9, 3] });
    const wall = collider({ min: [-10, 0, 10], max: [10, 9, 10.4] });
    // Arch memuat target -> diabaikan; dinding berikutnya menentukan.
    expect(cam().allowedDistance(target, [arch, wall]))
      .toBeCloseTo(10 - CAMERA_RADIUS - CAMERA_EPSILON, 6);
    // Hanya arch: distance penuh, bukan 0.05.
    expect(cam().allowedDistance(target, [arch])).toBe(14);
  });

  it('target dalam AABB diperluas: muka masuk membatasi, menjauh diabaikan (Dot PR48)', () => {
    // Dinding di depan dalam radius kamera: target z=0 di dalam
    // box diperluas z[-0.15,1.15] tapi di luar box asli
    // z[0.2,0.8]. Hit expanded = 0; floor lama 0.35 menaruh
    // pusat kamera 0.15 di dalam dinding. Batasnya muka masuk.
    const ahead = collider({ min: [-10, 0, 0.2], max: [10, 9, 0.8] });
    const allowedAhead = cam().allowedDistance(target, [ahead]);
    expect(allowedAhead).toBeLessThan(0.2);
    expect(allowedAhead).toBeCloseTo(0.2, 3);
    // Dinding yang sama di belakang target: kamera bergerak
    // menjauh (+Z), jalur kosong — tidak boleh ditarik ke 0.35.
    const behind = collider({ min: [-10, 0, -0.8], max: [10, 9, -0.2] });
    expect(cam().allowedDistance(target, [behind])).toBe(14);
    // Target persis di muka masuk: tidak ada jarak aman ke depan.
    const touching = collider({ min: [-10, 0, 0], max: [10, 9, 0.6] });
    expect(cam().allowedDistance(target, [touching])).toBe(0);
  });

  it('dinding sangat dekat: floor anti-runtuh tanpa penetrasi', () => {
    const wall = collider({ min: [-10, 0, 0.6], max: [10, 9, 1] });
    const allowed = cam().allowedDistance(target, [wall]);
    expect(allowed).toBeGreaterThanOrEqual(0.35);
    expect(allowed).toBeLessThan(0.6); // di depan muka dinding
    const wall1 = collider({ min: [-10, 0, 1], max: [10, 9, 1.4] });
    expect(cam().allowedDistance(target, [wall1])).toBeCloseTo(0.55, 6);
  });

  it('zoom maks 128 (default Roblox) untuk overview', () => {
    expect(CAMERA_MAX_ZOOM).toBe(128);
    const c = cam(30);
    c.zoom(100000);
    expect(c.distance).toBe(128);
    // Overview tanpa occluder: allowed = jarak penuh.
    expect(c.allowedDistance(target, [])).toBe(128);
  });
});

describe('V10 free-cam QA deterministik', () => {
  it('parse cam/look/fov persis', () => {
    const p = new URLSearchParams(
      'freecam=1&cam=921,80,-40&look=921,10,-99&fov=60');
    expect(parseFreeCam(p)).toEqual({
      spec: { position: [921, 80, -40], lookAt: [921, 10, -99], fov: 60 },
      error: null,
    });
  });

  it('fov default 70; tidak diminta = null tanpa error', () => {
    expect(parseFreeCam(new URLSearchParams('freecam=1&cam=0,5,10&look=0,2,0'))
      .spec?.fov).toBe(70);
    expect(parseFreeCam(new URLSearchParams(''))).toEqual({
      spec: null, error: null,
    });
  });

  it('parameter rusak fail-loud, bukan kamera salah tempat', () => {
    for (const q of [
      'freecam=1&look=0,0,0',
      'freecam=1&cam=a,b,c&look=0,0,0',
      'freecam=1&cam=1,2&look=0,0,0',
      'freecam=1&cam=1,2,3&look=1,2,3',
      // Komponen kosong/spasi bukan 0 (Dot PR48): Number('')
      // dan Number(' ') sama-sama 0, dulu diterima diam-diam.
      'freecam=1&cam=1,,3&look=0,0,0',
      'freecam=1&cam=1, ,3&look=0,0,0',
      'freecam=1&cam=0,5,10&look=,0,0',
      'freecam=1&cam=0,5,10&look=0, ,0',
      'freecam=1&cam=0,5,10&look=0,2,0&fov=200',
      'freecam=1&cam=0,5,10&look=0,2,0&fov=abc',
    ]) {
      const r = parseFreeCam(new URLSearchParams(q));
      expect(r.spec).toBeNull();
      expect(r.error).toMatch(/^freecam:/);
    }
  });

  it('capture hanya 1', () => {
    expect(parseCapture(new URLSearchParams('capture=1'))).toBe(true);
    expect(parseCapture(new URLSearchParams('capture=0'))).toBe(false);
    expect(parseCapture(new URLSearchParams(''))).toBe(false);
  });
});
