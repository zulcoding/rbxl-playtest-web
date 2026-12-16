import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ProxyRenderer } from '../src/render/ProxyRenderer';
import { acesFilmic, celestialDirection, createFog, createLighting, resolveAtmosphere, resolveBundleLighting, shadowLightBasis, shadowTexelSize } from '../src/render/lighting';
import { MATERIAL_PROXIES } from '../src/render/materials';
import { PerfStats, validateMeasureFpsOptions } from '../src/render/perfStats';
import { parseQualityParam, QUALITY_TIERS } from '../src/render/quality';

const rgbGrey = (v: number) => new THREE.Color().setRGB(v, v, v, THREE.SRGBColorSpace);

describe('Lighting bundle', () => {
  it('mempertahankan V2 persis untuk properti absen maupun default Roblox', () => {
    const baseline = resolveBundleLighting();
    expect(baseline).toEqual({
      sunDirection: new THREE.Vector3(60, 90, 35).normalize(), sunIntensity: 2.6,
      hemiSky: new THREE.Color(0xd6ecff), hemiGround: 0x5d7a4a, hemiIntensity: 1.15,
      skyTop: new THREE.Color(0x1450a0), skyHorizon: new THREE.Color(0x6fb3e8),
      skyBottom: new THREE.Color(0x8fa8bf), fogNear: 220, fogFar: 950,
      fogColor: acesFilmic(new THREE.Color(0x6fb3e8)), globalShadows: true, environmentIntensity: 0.35,
      clockTime: 14.5, daylight: Math.sin(Math.PI * 8.5 / 12),
      atmosphere: resolveAtmosphere(undefined, 0),
      celestialSun: celestialDirection(14.5), celestialMoon: celestialDirection(2.5),
      shadowSoftness: 0.5,
    });
    expect(resolveBundleLighting({
      clockTime: 14.5, fogColor: rgbGrey(0.75), fogStart: 0, fogEnd: 100000,
      outdoorAmbient: rgbGrey(0.5), globalShadows: true, envDiffuseScale: 1, envSpecularScale: 1,
    })).toEqual(baseline);
  });

  it('fog authored memakai horizon linear dan fog pra-ACES', () => {
    const color = new THREE.Color(0x778899);
    const config = resolveBundleLighting({ fogStart: 100, fogEnd: 40, fogColor: color });
    expect(config).toMatchObject({ fogNear: 39, fogFar: 40, skyHorizon: color, fogColor: acesFilmic(color) });
    expect(createFog(config).color).toEqual(acesFilmic(color));
    expect(resolveBundleLighting({ fogEnd: 10, fogStart: -2 }).fogNear).toBe(0);
    for (const fogEnd of [0, -1, 9, Infinity, NaN, 10000, 100000]) {
      expect(resolveBundleLighting({ fogEnd, fogColor: color })).toEqual(resolveBundleLighting());
    }
  });

  it('waktu membungkus 24 jam dan malam punya batas minimum', () => {
    const baseline = resolveBundleLighting();
    expect(resolveBundleLighting({ clockTime: 38.5 })).toEqual(baseline);
    expect(resolveBundleLighting({ clockTime: NaN })).toEqual(baseline);
    const noon = resolveBundleLighting({ clockTime: 12 });
    expect(noon.sunDirection.y).toBeGreaterThan(baseline.sunDirection.y);
    expect(noon.sunIntensity).toBe(2.6 * 1.15);
    const night = resolveBundleLighting({ clockTime: 0 });
    // ADR-0043: malam cahaya directional mengikuti bulan.
    expect(night.sunDirection.y).toBeCloseTo(night.celestialMoon.y, 12);
    expect(night.sunDirection.y).toBeGreaterThan(0.9);
    expect(night.sunIntensity).toBe(2.6 * 0.35);
    expect(night.hemiIntensity).toBe(1.15 * 0.55);
    expect(resolveBundleLighting({ clockTime: -24 })).toEqual(night);
  });

  it('OutdoorAmbient dan refleksi dibatasi', () => {
    expect(resolveBundleLighting({ outdoorAmbient: rgbGrey(0.500001) })).toEqual(resolveBundleLighting());
    const dark = resolveBundleLighting({ outdoorAmbient: rgbGrey(0) });
    expect(dark.hemiSky).toEqual(new THREE.Color(0xd6ecff).multiplyScalar(0.5));
    expect(dark.hemiIntensity).toBe(1.15 * 0.75);
    expect(resolveBundleLighting({ outdoorAmbient: rgbGrey(1) }).hemiIntensity).toBe(1.15 * 1.25);
    expect(resolveBundleLighting({ envDiffuseScale: 0 }).environmentIntensity).toBe(0.175);
    expect(resolveBundleLighting({ envSpecularScale: 9 }).environmentIntensity).toBe(0.7);
    expect(resolveBundleLighting({ envSpecularScale: -9 }).environmentIntensity).toBe(0);
  });

  it('shadow mengikuti arah aktual dan ukuran map setelah tier berubah', () => {
    const point = new THREE.Vector3(35, 40, -27);
    const lighting = createLighting(point, { clockTime: 4, globalShadows: false }, { shadowMapSize: 512 });
    expect(lighting.sun.castShadow).toBe(false);
    expect(lighting.sun.shadow.mapSize.x).toBe(512);
    const oldMap = new THREE.WebGLRenderTarget();
    let disposed = false;
    oldMap.addEventListener('dispose', () => { disposed = true; });
    lighting.sun.shadow.map = oldMap;
    lighting.setShadowMapSize(2048);
    expect(disposed).toBe(true);
    expect(lighting.sun.shadow.map).toBeNull();
    expect(lighting.sun.shadow.mapSize.toArray()).toEqual([2048, 2048]);
    lighting.follow(point);
    const { right, up } = shadowLightBasis(lighting.sunDirection);
    for (const axis of [right, up]) {
      const texels = lighting.sun.target.position.dot(axis) / shadowTexelSize(2048);
      expect(texels).toBeCloseTo(Math.round(texels), 10);
    }
  });
});

describe('Statistik frame', () => {
  it('kosong mengembalikan null dan menolak waktu tidak valid', () => {
    const stats = new PerfStats();
    for (const ms of [0, -1, Infinity, NaN]) stats.push(ms);
    expect(stats.snapshot()).toEqual({
      samples: 0, meanMs: null, p50Ms: null, p95Ms: null, p99Ms: null,
      minMs: null, maxMs: null, fpsMedian: null,
    });
    stats.push(20);
    expect(stats.snapshot()).toEqual({
      samples: 1, meanMs: 20, p50Ms: 20, p95Ms: 20, p99Ms: 20,
      minMs: 20, maxMs: 20, fpsMedian: 50,
    });
  });

  it('interpolasi persentil tahan outlier; ring menyimpan sampel terbaru', () => {
    const stats = new PerfStats(5);
    for (const ms of [10, 10, 20, 20, 100]) stats.push(ms);
    const snapshot = stats.snapshot();
    expect(snapshot).toMatchObject({ samples: 5, meanMs: 32, p50Ms: 20, fpsMedian: 50, minMs: 10, maxMs: 100 });
    expect(snapshot.p95Ms).toBeCloseTo(84);
    expect(snapshot.p99Ms).toBeCloseTo(96.8);
    stats.push(30);
    stats.push(40);
    expect(stats.snapshot()).toMatchObject({ samples: 5, minMs: 20, p50Ms: 30, maxMs: 100 });
  });

  it('cachedSnapshot membatasi hitung persentil per-frame (Dot PR61)', () => {
    const stats = new PerfStats();
    stats.push(20);
    const first = stats.cachedSnapshot(1000);
    stats.push(100);
    // Dalam jendela 250ms: objek sama, tanpa sort ulang per frame.
    expect(stats.cachedSnapshot(1100)).toBe(first);
    expect(stats.cachedSnapshot(1249)).toBe(first);
    // Lewat jendela: dihitung ulang dan memuat sampel baru.
    const refreshed = stats.cachedSnapshot(1250);
    expect(refreshed).not.toBe(first);
    expect(refreshed).toMatchObject({ samples: 2, maxMs: 100 });
    // snapshot() on-demand selalu segar.
    stats.push(50);
    expect(stats.snapshot()).toMatchObject({ samples: 3, maxMs: 100 });
  });

  it('loop tidak menyampel startup atau resume, tetapi mencatat stall aktif', () => {
    const perf = new PerfStats();
    const renderOnce = vi.fn();
    const loopState = {
      raf: 0, scene: {}, captureFrozen: false, proofFrozen: false, measuring: false,
      elapsed: 0, frames: 0, fpsEma: 0, perf, renderOnce, controls: { update() {} },
    };
    let frame: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    try {
      ProxyRenderer.prototype.start.call(loopState as unknown as ProxyRenderer);
      // Basis integer: selisih float performance.now() bisa != 1000 persis (flaky CI).
      const start = 100_000;
      frame!(start + 10);
      expect(perf.snapshot().samples).toBe(0);
      expect(loopState.fpsEma).toBe(0);
      frame!(start + 30);
      expect(perf.snapshot()).toMatchObject({ samples: 1, p50Ms: 20 });
      expect(loopState.fpsEma).toBe(50);
      loopState.captureFrozen = true;
      frame!(start + 1030);
      loopState.captureFrozen = false;
      frame!(start + 1040);
      expect(perf.snapshot().samples).toBe(1);
      expect(loopState.fpsEma).toBe(50);
      expect(loopState.frames).toBe(3);
      frame!(start + 2040);
      expect(perf.snapshot()).toMatchObject({ samples: 2, maxMs: 1000 });
      expect(loopState.fpsEma).toBeCloseTo(1 + 49 * Math.exp(-1));
      expect(renderOnce).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opsi pengukuran default dan batas integer', () => {
    expect(validateMeasureFpsOptions()).toEqual({ warmupFrames: 10, sampleFrames: 60 });
    expect(validateMeasureFpsOptions({ warmupFrames: 0, sampleFrames: 600 })).toEqual({ warmupFrames: 0, sampleFrames: 600 });
    for (const warmupFrames of [-1, 1.5, 301, NaN]) expect(() => validateMeasureFpsOptions({ warmupFrames })).toThrow('warmupFrames');
    for (const sampleFrames of [0, 1.5, 601, Infinity]) expect(() => validateMeasureFpsOptions({ sampleFrames })).toThrow('sampleFrames');
  });
});

it('membaca tier eksplisit tanpa menerima nilai salah atau ganda', () => {
  expect(parseQualityParam(new URLSearchParams())).toEqual({ tier: 'standard', explicit: false });
  for (const tier of ['low', 'standard', 'desktop']) {
    expect(parseQualityParam(new URLSearchParams({ quality: tier }))).toEqual({ tier, explicit: true });
  }
  for (const query of ['quality=', 'quality=high', 'quality=Low', 'quality=low&quality=low']) {
    expect(() => parseQualityParam(new URLSearchParams(query))).toThrow('quality');
  }
  expect(QUALITY_TIERS).toEqual({
    low: { pixelRatioCap: 1, shadowMapSize: 512, shadowType: 'pcf', shadowCasterMinDiagonal: 1.5, starCap: 600, post: 'off' },
    standard: { pixelRatioCap: 1.5, shadowMapSize: 1024, shadowType: 'pcf-soft', shadowCasterMinDiagonal: 0.5, starCap: 1800, post: 'color-fxaa' },
    desktop: { pixelRatioCap: 2, shadowMapSize: 2048, shadowType: 'pcf-soft', shadowCasterMinDiagonal: 0, starCap: 3000, post: 'full' },
  });
});

it('memakai roughness dan metalness dari tabel Astra', () => {
  for (const [name, roughness, metalness] of [
    ['Plastic', 0.52, 0], ['SmoothPlastic', 0.28, 0], ['Wood', 0.82, 0],
    ['WoodPlanks', 0.85, 0], ['Grass', 0.95, 0], ['Concrete', 0.95, 0],
    ['Brick', 0.90, 0], ['Metal', 0.38, 0.80], ['DiamondPlate', 0.48, 0.75], ['Glass', 0.12, 0],
  ] as const) expect(MATERIAL_PROXIES[name]).toMatchObject({ roughness, metalness });
});
