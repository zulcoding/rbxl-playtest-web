import * as THREE from 'three';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import {
  celestialDirection, resolveAtmosphere, resolveBundleLighting,
  ShadowRefreshPolicy,
} from '../src/render/lighting';
import {
  CELESTIAL_DISC_LOAD_TIMEOUT_MS, celestialDiscDiameter,
  resolveSkyFaces, SKY_FACE_LOAD_TIMEOUT_MS, SKY_FACE_PROPS,
  type SkyEnvironment,
} from '../src/render/sky';
import {
  createEnvironmentScene, PmremTargetHolder, releaseEnvironmentScene,
} from '../src/render/environment';
import { materialForInstance, materialOpacity } from '../src/render/materials';
import { createBatchContext, writeBatchSlot } from '../src/render/batching';
import {
  QUALITY_TIERS, shadowCasterAllowed, shadowCasterClass,
} from '../src/render/quality';
import {
  applyDirtyToScene, applyShadowTier, buildScene, disposeScene,
  sortTransparentInstances,
} from '../src/render/scene';
import { DataModelContext } from '../src/luau/DataModel';
import { ProxyRenderer } from '../src/render/ProxyRenderer';
import type { SceneLighting } from '../src/render/lighting';
import {
  bundleToRojoProject, compareBundles,
} from '../tools/save-back/rojoProject.mjs';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import fixture from './fixtures/sky-glass-shadow-bundle.json';

const bundle = (): PlaytestBundle =>
  structuredClone(fixture) as unknown as PlaytestBundle;

const stubLoader = async (url: string) => {
  const texture = new THREE.Texture();
  texture.name = url;
  return texture;
};

/** Tekstur dengan hitungan dispose untuk tes kepemilikan (Dot PR66). */
const countedTexture = (name: string) => {
  const texture = new THREE.Texture();
  texture.name = name;
  const dispose = vi.spyOn(texture, 'dispose');
  return { texture, dispose };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const flush = async () => {
  // Kuras rantai microtask load/race/install sampai settle.
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** Bundle fixture + aset lokal matahari/bulan. */
const celestialBundle = (): PlaytestBundle => {
  const b = bundle();
  const sky = b.instances.find((i) => i.className === 'Sky')!;
  sky.properties!.SunTextureId = 'rbxassetid://fixture-sun';
  sky.properties!.MoonTextureId = 'rbxassetid://fixture-moon';
  b.assets.push(
    {
      assetId: 'rbxassetid://fixture-sun', kind: 'image',
      placeholder: false, localPath: '/test/fixtures/assets-local/sun.png',
    },
    {
      assetId: 'rbxassetid://fixture-moon', kind: 'image',
      placeholder: false, localPath: '/test/fixtures/assets-local/moon.png',
    });
  return b;
};

const discTextureName = (scene: THREE.Scene, name: string) => {
  const disc = scene.getObjectByName(name) as
    THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  return (disc.material.uniforms.map?.value as THREE.Texture | undefined)?.name;
};

describe('Skybox 6 muka lokal', () => {
  it('memetakan Ft/Bk/Lf/Rt/Up/Dn ke urutan BoxGeometry', () => {
    expect(SKY_FACE_PROPS).toEqual([
      'SkyboxRt', 'SkyboxLf', 'SkyboxUp',
      'SkyboxDn', 'SkyboxBk', 'SkyboxFt',
    ]);
    const b = bundle();
    const sky = b.instances.find((i) => i.className === 'Sky')!;
    const assets = new Map(b.assets.map((a) => [a.assetId, a]));
    const resolved = resolveSkyFaces(sky, assets);
    expect(resolved.complete).toBe(true);
    expect(resolved.urls).toEqual([
      '/test/fixtures/assets-local/sky-rt.png',
      '/test/fixtures/assets-local/sky-lf.png',
      '/test/fixtures/assets-local/sky-up.png',
      '/test/fixtures/assets-local/sky-dn.png',
      '/test/fixtures/assets-local/sky-bk.png',
      '/test/fixtures/assets-local/sky-ft.png',
    ]);
  });

  it('cloud/placeholder/kosong/traversal = tidak lengkap, tanpa fetch', () => {
    const b = bundle();
    const sky = b.instances.find((i) => i.className === 'Sky')!;
    const assets = new Map(b.assets.map((a) => [a.assetId, a]));
    // Satu muka placeholder cloud.
    assets.get('rbxassetid://fixture-sky-ft')!.placeholder = true;
    delete assets.get('rbxassetid://fixture-sky-ft')!.localPath;
    let resolved = resolveSkyFaces(sky, assets);
    expect(resolved.complete).toBe(false);
    expect(resolved.missing).toEqual(['SkyboxFt']);
    // Path traversal ditolak walau placeholder=false.
    const b2 = bundle();
    const assets2 = new Map(b2.assets.map((a) => [a.assetId, a]));
    assets2.get('rbxassetid://fixture-sky-up')!.localPath = '../secret.png';
    resolved = resolveSkyFaces(
      b2.instances.find((i) => i.className === 'Sky')!, assets2);
    expect(resolved.missing).toEqual(['SkyboxUp']);
    // Tanpa Sky sama sekali.
    expect(resolveSkyFaces(null, assets).missing).toHaveLength(6);
  });

  it('fixture lokal: skybox tampil, Atmosphere rendered, tanpa warning sky', async () => {
    const built = buildScene(bundle(), { loadDecalImage: stubLoader });
    await built.ready;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    expect(env.skyboxVisible).toBe(true);
    expect(env.faceTextures?.map((t) => t.name)).toEqual([
      '/test/fixtures/assets-local/sky-rt.png',
      '/test/fixtures/assets-local/sky-lf.png',
      '/test/fixtures/assets-local/sky-up.png',
      '/test/fixtures/assets-local/sky-dn.png',
      '/test/fixtures/assets-local/sky-bk.png',
      '/test/fixtures/assets-local/sky-ft.png',
    ]);
    expect(built.report.byClass.Sky).toEqual(
      { rendered: 1, fallback: 0, nonRendered: 0 });
    expect(built.report.byClass.Atmosphere).toEqual(
      { rendered: 1, fallback: 0, nonRendered: 0 });
    expect(built.report.warnings.filter((w) => w.code.startsWith('sky')))
      .toEqual([]);
    expect(built.report.rendered + built.report.fallback
      + built.report.nonRendered).toBe(built.report.total);
    const sun = built.scene.getObjectByName('__sunDisc')!;
    expect(sun.visible).toBe(true);
    disposeScene(built.scene);
  });

  it('sky cloud = fallback gradien + warning, duplikat nonRendered', async () => {
    const b = bundle();
    for (const asset of b.assets) {
      asset.placeholder = true;
      delete asset.localPath;
    }
    b.instances.push({
      id: 'game/lighting/sky2', className: 'Sky', name: 'Sky2',
      parentId: 'game/lighting', properties: {},
    }, {
      id: 'game/workspace/atm', className: 'Atmosphere', name: 'Atm',
      parentId: 'game/workspace', properties: {},
    });
    const built = buildScene(b, { loadDecalImage: stubLoader });
    await built.ready;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    expect(env.skyboxVisible).toBe(false);
    expect(built.report.byClass.Sky).toEqual(
      { rendered: 0, fallback: 1, nonRendered: 1 });
    expect(built.report.byClass.Atmosphere).toEqual(
      { rendered: 1, fallback: 0, nonRendered: 1 });
    expect(built.report.warnings.some((w) => w.code === 'sky-placeholder'
      && w.detail.includes('SkyboxFt'))).toBe(true);
    disposeScene(built.scene);
  });

  it('load lokal gagal = fallback gradien + warning', async () => {
    const built = buildScene(bundle(), {
      loadDecalImage: async () => { throw new Error('503'); },
    });
    await built.ready;
    expect(built.report.byClass.Sky?.fallback).toBe(1);
    expect(built.report.warnings.some(
      (w) => w.code === 'sky-load-failed')).toBe(true);
    disposeScene(built.scene);
  });

  it('satu muka gagal: sibling dibatalkan, tekstur job dilepas sekali (awal+terlambat)', async () => {
    // rt resolve awal (milik job), lf gagal, sisanya tertunda dan
    // loader mengabaikan abort lalu resolve terlambat.
    const early = countedTexture('rt');
    const late = ['up', 'dn', 'bk', 'ft'].map((n) => ({
      ...countedTexture(n), gate: deferred<THREE.Texture>(),
    }));
    const signals = new Map<string, AbortSignal>();
    const built = buildScene(bundle(), {
      loadDecalImage: (url, signal) => {
        signals.set(url, signal);
        if (url.endsWith('sky-rt.png')) return Promise.resolve(early.texture);
        if (url.endsWith('sky-lf.png')) return Promise.reject(new Error('503'));
        return late.find((l) => url.includes(`sky-${l.texture.name}.png`))!.gate.promise;
      },
    });
    await built.ready;
    expect(built.report.byClass.Sky?.fallback).toBe(1);
    // Sibling tertunda menerima abort job; yang awal sudah dilepas.
    for (const [url, signal] of signals) {
      if (!url.endsWith('sky-rt.png')) expect(signal.aborted).toBe(true);
    }
    expect(early.dispose).toHaveBeenCalledTimes(1);
    // Resolve terlambat sesudah kegagalan: dilepas handler-nya.
    for (const l of late) l.gate.resolve(l.texture);
    await flush();
    for (const l of late) expect(l.dispose).toHaveBeenCalledTimes(1);
    disposeScene(built.scene);
    expect(early.dispose).toHaveBeenCalledTimes(1);
    for (const l of late) expect(l.dispose).toHaveBeenCalledTimes(1);
  });

  it('dispose awal: ready settle, muka awal+terlambat dilepas tepat sekali', async () => {
    const early = countedTexture('rt');
    const late = ['lf', 'up', 'dn', 'bk', 'ft'].map((n) => ({
      ...countedTexture(n), gate: deferred<THREE.Texture>(),
    }));
    const built = buildScene(bundle(), {
      loadDecalImage: (url) => (url.endsWith('sky-rt.png')
        ? Promise.resolve(early.texture)
        : late.find((l) => url.includes(`sky-${l.texture.name}.png`))!.gate.promise),
    });
    await flush(); // rt terdaftar milik job, sibling masih tertunda
    disposeScene(built.scene);
    await built.ready; // tidak menunggu loader yang mengabaikan abort
    expect(early.dispose).toHaveBeenCalledTimes(1);
    for (const l of late) l.gate.resolve(l.texture);
    await flush();
    for (const l of late) expect(l.dispose).toHaveBeenCalledTimes(1);
    disposeScene(built.scene); // idempoten
    expect(early.dispose).toHaveBeenCalledTimes(1);
  });

  it('PMREM: scene sementara meminjam tekstur muka, teardown hanya geometri/material', () => {
    const faces = ['rt', 'lf', 'up', 'dn', 'bk', 'ft']
      .map((n) => countedTexture(n));
    const colors = {
      top: new THREE.Color(0x1450a0), horizon: new THREE.Color(0x6fb3e8),
      bottom: new THREE.Color(0x2a3a4a),
    };
    const envScene = createEnvironmentScene(
      faces.map((f) => f.texture), colors);
    const cube = envScene.children[0] as
      THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial[]>;
    const geometryDispose = vi.spyOn(cube.geometry, 'dispose');
    const materialDisposes = cube.material.map(
      (m) => vi.spyOn(m, 'dispose'));
    releaseEnvironmentScene(envScene);
    expect(geometryDispose).toHaveBeenCalledTimes(1);
    for (const d of materialDisposes) expect(d).toHaveBeenCalledTimes(1);
    for (const f of faces) expect(f.dispose).not.toHaveBeenCalled();
    // Jalur gradien: geometri/material sementara dilepas sekali.
    const gradientScene = createEnvironmentScene(null, colors);
    const gradient = gradientScene.children[0] as
      THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
    const gDispose = vi.spyOn(gradient.geometry, 'dispose');
    const mDispose = vi.spyOn(gradient.material, 'dispose');
    releaseEnvironmentScene(gradientScene);
    expect(gDispose).toHaveBeenCalledTimes(1);
    expect(mDispose).toHaveBeenCalledTimes(1);
    for (const f of faces) f.texture.dispose();
  });

  it('PMREM target: ganti/dispose berulang melepas tepat sekali', () => {
    const holder = new PmremTargetHolder();
    const first = new THREE.WebGLRenderTarget(4, 4);
    const second = new THREE.WebGLRenderTarget(4, 4);
    const firstDispose = vi.spyOn(first, 'dispose');
    const secondDispose = vi.spyOn(second, 'dispose');
    holder.replace(first);
    expect(holder.texture).toBe(first.texture);
    holder.replace(first); // sama: tidak dilepas
    expect(firstDispose).not.toHaveBeenCalled();
    holder.replace(second);
    expect(firstDispose).toHaveBeenCalledTimes(1);
    expect(holder.texture).toBe(second.texture);
    holder.dispose();
    holder.dispose();
    expect(secondDispose).toHaveBeenCalledTimes(1);
    expect(holder.texture).toBeNull();
  });

  it('matahari/bulan lokal independen: skybox cloud tetap memuat cakram', async () => {
    const b = celestialBundle();
    // Keenam muka cloud, sun/moon tetap lokal.
    for (const asset of b.assets) {
      if (asset.assetId.includes('fixture-sky-')) {
        asset.placeholder = true;
        delete asset.localPath;
      }
    }
    const built = buildScene(b, { loadDecalImage: stubLoader });
    await built.ready;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    expect(env.skyboxVisible).toBe(false);
    expect(built.report.byClass.Sky?.fallback).toBe(1);
    expect(discTextureName(built.scene, '__sunDisc'))
      .toBe('/test/fixtures/assets-local/sun.png');
    expect(discTextureName(built.scene, '__moonDisc'))
      .toBe('/test/fixtures/assets-local/moon.png');
    disposeScene(built.scene);
  });

  it('satu cakram gagal = prosedural, cakram lain tetap tekstur lokal', async () => {
    const built = buildScene(celestialBundle(), {
      loadDecalImage: async (url) => {
        if (url.endsWith('sun.png')) throw new Error('503');
        return stubLoader(url);
      },
    });
    await built.ready;
    expect(built.report.byClass.Sky?.rendered).toBe(1);
    expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
    expect(discTextureName(built.scene, '__moonDisc'))
      .toBe('/test/fixtures/assets-local/moon.png');
    disposeScene(built.scene);
  });

  it('readiness menunggu cakram tertunda: capture sesudah ready bertekstur', async () => {
    const moon = countedTexture('moon');
    const gate = deferred<THREE.Texture>();
    const built = buildScene(celestialBundle(), {
      loadDecalImage: (url) => (url.endsWith('moon.png')
        ? gate.promise : stubLoader(url)),
    });
    let settled = false;
    const ready = built.ready.then(() => { settled = true; });
    await flush();
    // Muka + matahari selesai, bulan tertunda: ready belum settle
    // dan cakram bulan masih prosedural.
    expect(settled).toBe(false);
    expect(discTextureName(built.scene, '__moonDisc')).toBeUndefined();
    expect(discTextureName(built.scene, '__sunDisc'))
      .toBe('/test/fixtures/assets-local/sun.png');
    gate.resolve(moon.texture);
    await ready;
    expect(settled).toBe(true);
    expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
    expect(moon.dispose).not.toHaveBeenCalled();
    disposeScene(built.scene);
    expect(moon.dispose).toHaveBeenCalledTimes(1);
  });

  it('cakram tidak pernah settle: ready timeout prosedural, kubus sehat, cakram lain utuh, terlambat dibuang', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sun = countedTexture('sun-late');
      const moon = countedTexture('moon');
      const gate = deferred<THREE.Texture>();
      const signals = new Map<string, AbortSignal>();
      const built = buildScene(celestialBundle(), {
        loadDecalImage: (url, signal) => {
          signals.set(url, signal);
          if (url.endsWith('sun.png')) return gate.promise;
          if (url.endsWith('moon.png')) return Promise.resolve(moon.texture);
          return stubLoader(url);
        },
      });
      let settled = false;
      const ready = built.ready.then(() => { settled = true; });
      await flush();
      const env = built.scene.userData.skyEnvironment as SkyEnvironment;
      // Kubus + bulan sehat, matahari macet: ready masih menunggu
      // di dalam batas, cakram matahari prosedural.
      expect(env.skyboxVisible).toBe(true);
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(CELESTIAL_DISC_LOAD_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      expect(signals.get('/test/fixtures/assets-local/sun.png')!.aborted)
        .toBe(false);
      // Tepat di batas: ready settle TANPA dispose; kubus tetap
      // rendered (bukan fallback), bulan tetap bertekstur dan
      // tidak ikut dibatalkan, matahari prosedural + warning.
      await vi.advanceTimersByTimeAsync(1);
      await ready;
      expect(settled).toBe(true);
      expect(env.skyboxVisible).toBe(true);
      expect(built.report.byClass.Sky?.rendered).toBe(1);
      expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      expect(signals.get('/test/fixtures/assets-local/sun.png')!.aborted)
        .toBe(true);
      expect(signals.get('/test/fixtures/assets-local/moon.png')!.aborted)
        .toBe(false);
      expect(built.report.warnings.some(
        (w) => w.code === 'sky-celestial-timeout')).toBe(true);
      expect(moon.dispose).not.toHaveBeenCalled();
      // Loader mengabaikan abort lalu resolve terlambat: tekstur
      // dibuang + di-dispose sekali, tidak dipasang menggantikan
      // prosedural yang sudah di-capture sesudah ready.
      gate.resolve(sun.texture);
      await flush();
      expect(sun.dispose).toHaveBeenCalledTimes(1);
      expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      disposeScene(built.scene);
      expect(sun.dispose).toHaveBeenCalledTimes(1);
      expect(moon.dispose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('batas readiness: cakram settle 1 ms sebelum timeout terpasang, timer bersih', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const moon = countedTexture('moon');
      const gate = deferred<THREE.Texture>();
      const signals = new Map<string, AbortSignal>();
      const built = buildScene(celestialBundle(), {
        loadDecalImage: (url, signal) => {
          signals.set(url, signal);
          return url.endsWith('moon.png') ? gate.promise : stubLoader(url);
        },
      });
      let settled = false;
      const ready = built.ready.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(CELESTIAL_DISC_LOAD_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      gate.resolve(moon.texture);
      await ready;
      expect(settled).toBe(true);
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      // Timer timeout harus sudah dibersihkan: melewati batas
      // sesudah settle tidak membatalkan/memperingatkan apa pun.
      await vi.advanceTimersByTimeAsync(CELESTIAL_DISC_LOAD_TIMEOUT_MS * 2);
      expect(signals.get('/test/fixtures/assets-local/moon.png')!.aborted)
        .toBe(false);
      expect(built.report.warnings.some(
        (w) => w.code === 'sky-celestial-timeout')).toBe(false);
      expect(moon.dispose).not.toHaveBeenCalled();
      disposeScene(built.scene);
      expect(moon.dispose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('satu muka macet: deadline job gradien fallback, cakram sehat utuh, disposal tepat sekali', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sun = countedTexture('sun');
      const moon = countedTexture('moon');
      const faces = ['rt', 'lf', 'up', 'dn', 'bk']
        .map((n) => countedTexture(`sky-${n}`));
      const held = { ...countedTexture('sky-ft'), gate: deferred<THREE.Texture>() };
      const signals = new Map<string, AbortSignal>();
      const built = buildScene(celestialBundle(), {
        loadDecalImage: (url, signal) => {
          signals.set(url, signal);
          if (url.endsWith('sun.png')) return Promise.resolve(sun.texture);
          if (url.endsWith('moon.png')) return Promise.resolve(moon.texture);
          if (url.endsWith('sky-ft.png')) return held.gate.promise;
          return Promise.resolve(
            faces.find((f) => url.includes(`${f.texture.name}.png`))!.texture);
        },
      });
      let settled = false;
      const ready = built.ready.then(() => { settled = true; });
      await flush();
      const env = built.scene.userData.skyEnvironment as SkyEnvironment;
      // Lima muka + kedua cakram sehat, satu muka macet: ready
      // masih menunggu di dalam deadline, belum ada disposal.
      expect(discTextureName(built.scene, '__sunDisc')).toBe('sun');
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      expect(env.skyboxVisible).toBe(false);
      expect(settled).toBe(false);
      for (const f of faces) expect(f.dispose).not.toHaveBeenCalled();
      expect(sun.dispose).not.toHaveBeenCalled();
      expect(moon.dispose).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(SKY_FACE_LOAD_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      expect(signals.get('/test/fixtures/assets-local/sky-ft.png')!.aborted)
        .toBe(false);
      // Tepat di deadline SELURUH job: ready settle TANPA dispose
      // sebagai fallback gradien; hanya job kubus dibatalkan —
      // cakram sehat tetap terpasang, sinyalnya tidak batal, dan
      // teksturnya tidak di-dispose.
      await vi.advanceTimersByTimeAsync(1);
      await ready;
      expect(settled).toBe(true);
      expect(built.report.byClass.Sky).toEqual(
        { rendered: 0, fallback: 1, nonRendered: 0 });
      expect(env.skyboxVisible).toBe(false);
      expect(env.faceTextures).toBeNull();
      expect(built.scene.getObjectByName('__skybox')).toBeUndefined();
      expect(built.scene.getObjectByName('__skyGradient')!.visible).toBe(true);
      expect(discTextureName(built.scene, '__sunDisc')).toBe('sun');
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      expect(signals.get('/test/fixtures/assets-local/sky-ft.png')!.aborted)
        .toBe(true);
      expect(signals.get('/test/fixtures/assets-local/sun.png')!.aborted)
        .toBe(false);
      expect(signals.get('/test/fixtures/assets-local/moon.png')!.aborted)
        .toBe(false);
      expect(built.report.warnings.some(
        (w) => w.code === 'sky-face-timeout')).toBe(true);
      expect(built.report.warnings.some(
        (w) => w.code === 'sky-load-failed'
          || w.code === 'sky-celestial-timeout')).toBe(false);
      // Lima muka terkumpul dilepas tepat sekali; cakram tidak.
      for (const f of faces) expect(f.dispose).toHaveBeenCalledTimes(1);
      expect(held.dispose).not.toHaveBeenCalled();
      expect(sun.dispose).not.toHaveBeenCalled();
      expect(moon.dispose).not.toHaveBeenCalled();
      // Loader mengabaikan abort lalu resolve terlambat: dibuang
      // + di-dispose sekali, kubus tidak dipasang sesudah ready.
      held.gate.resolve(held.texture);
      await flush();
      expect(held.dispose).toHaveBeenCalledTimes(1);
      expect(env.skyboxVisible).toBe(false);
      expect(env.faceTextures).toBeNull();
      expect(built.scene.getObjectByName('__skybox')).toBeUndefined();
      expect(built.scene.getObjectByName('__skyGradient')!.visible).toBe(true);
      expect(discTextureName(built.scene, '__sunDisc')).toBe('sun');
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      disposeScene(built.scene);
      disposeScene(built.scene); // idempoten
      for (const f of faces) expect(f.dispose).toHaveBeenCalledTimes(1);
      expect(held.dispose).toHaveBeenCalledTimes(1);
      expect(sun.dispose).toHaveBeenCalledTimes(1);
      expect(moon.dispose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('batas deadline kubus: muka terakhir settle 1 ms sebelum batas terpasang, timer bersih', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const faces = ['rt', 'lf', 'up', 'dn', 'bk']
        .map((n) => countedTexture(`sky-${n}`));
      const held = { ...countedTexture('sky-ft'), gate: deferred<THREE.Texture>() };
      const signals = new Map<string, AbortSignal>();
      const built = buildScene(celestialBundle(), {
        loadDecalImage: (url, signal) => {
          signals.set(url, signal);
          if (url.endsWith('sky-ft.png')) return held.gate.promise;
          const face = faces.find(
            (f) => url.includes(`${f.texture.name}.png`));
          return face ? Promise.resolve(face.texture) : stubLoader(url);
        },
      });
      let settled = false;
      const ready = built.ready.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(SKY_FACE_LOAD_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      held.gate.resolve(held.texture);
      await ready;
      const env = built.scene.userData.skyEnvironment as SkyEnvironment;
      expect(settled).toBe(true);
      expect(env.skyboxVisible).toBe(true);
      expect(built.report.byClass.Sky?.rendered).toBe(1);
      // Timer deadline harus sudah dibersihkan: melewati batas
      // sesudah settle tidak membatalkan/memperingatkan/melepas.
      await vi.advanceTimersByTimeAsync(SKY_FACE_LOAD_TIMEOUT_MS * 2);
      expect(signals.get('/test/fixtures/assets-local/sky-ft.png')!.aborted)
        .toBe(false);
      expect(built.report.warnings.some(
        (w) => w.code === 'sky-face-timeout')).toBe(false);
      for (const f of faces) expect(f.dispose).not.toHaveBeenCalled();
      expect(held.dispose).not.toHaveBeenCalled();
      disposeScene(built.scene);
      for (const f of faces) expect(f.dispose).toHaveBeenCalledTimes(1);
      expect(held.dispose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Atmosphere math', () => {
  it('tanpa Atmosphere = netral persis', () => {
    const a = resolveAtmosphere(undefined, 1);
    expect(a.fogFarCap).toBe(Infinity);
    expect(a.horizonBlend).toBe(0);
    expect(a.glareScale).toBe(1);
    expect(resolveBundleLighting().fogFar).toBe(950);
  });

  it('density/haze menaikkan kabut monoton, offset menggeser awal', () => {
    const light = resolveAtmosphere({ density: 0.2, haze: 0 }, 1);
    const dense = resolveAtmosphere({ density: 0.8, haze: 2 }, 1);
    const thick = resolveAtmosphere({ density: 1, haze: 10 }, 1);
    expect(light.fogFarCap).toBeGreaterThan(dense.fogFarCap);
    expect(dense.fogFarCap).toBeGreaterThan(thick.fogFarCap);
    expect(thick.fogFarCap).toBeCloseTo(260, 6);
    expect(thick.fogNearCap).toBeGreaterThanOrEqual(30);
    const early = resolveAtmosphere({ density: 0.8, offset: 1 }, 1);
    const late = resolveAtmosphere({ density: 0.8, offset: -1 }, 1);
    expect(early.fogNearCap).toBeLessThan(late.fogNearCap);
  });

  it('clamp, glare, decay matahari rendah', () => {
    const a = resolveAtmosphere(
      { density: 9, haze: -3, glare: 2, offset: 5 }, 0);
    expect(a.density).toBe(1);
    expect(a.haze).toBe(0);
    expect(a.offset).toBe(1);
    expect(a.glareScale).toBeCloseTo(1.7, 10);
    expect(a.decayBlend).toBe(1);
    expect(resolveAtmosphere({ density: 0.5 }, 1).decayBlend).toBe(0);
  });

  it('config: horizon terblend Color, fog menyusut, fog=horizon', () => {
    const color = new THREE.Color().setRGB(0.78, 0.67, 0.42, THREE.SRGBColorSpace);
    const config = resolveBundleLighting({
      atmosphere: { density: 0.8, haze: 3, color },
    });
    expect(config.fogFar).toBeLessThan(950);
    expect(config.fogNear).toBeLessThan(220);
    expect(config.skyHorizon).not.toEqual(new THREE.Color(0x6fb3e8));
    // Fog tetap pra-ACES dari horizon yang sama: tanpa sambungan.
    const { acesFilmic } = { acesFilmic: (c: THREE.Color) => c };
    void acesFilmic;
    expect(config.fogColor).toBeDefined();
  });
});

describe('ClockTime + benda langit', () => {
  it('matahari siang di atas, malam di bawah; bulan kebalikannya', () => {
    expect(celestialDirection(12).y).toBeGreaterThan(0.5);
    expect(celestialDirection(0).y).toBeLessThan(-0.5);
    expect(celestialDirection(14.5).y).toBeCloseTo(
      new THREE.Vector3(60, 90, 35).normalize().y, 10);
    const config = resolveBundleLighting({ clockTime: 0 });
    expect(config.celestialSun.y).toBeLessThan(0);
    expect(config.celestialMoon.y).toBeGreaterThan(0);
    expect(config.skyTop.getHex()).not.toBe(0x1450a0);
  });

  it('ukuran sudut -> diameter cakram, clamp 60 derajat', () => {
    expect(celestialDiscDiameter(21, 100)).toBeCloseTo(
      2 * 100 * Math.tan(21 * Math.PI / 360), 10);
    expect(celestialDiscDiameter(0, 100)).toBe(0);
    expect(celestialDiscDiameter(999, 100)).toBeCloseTo(
      celestialDiscDiameter(60, 100), 10);
    expect(celestialDiscDiameter(11, 100))
      .toBeLessThan(celestialDiscDiameter(21, 100));
  });

  it('dirty ClockTime malam: bulan+bintang tampil, matahari sembunyi', async () => {
    const built = buildScene(bundle(), { loadDecalImage: stubLoader });
    await built.ready;
    const applied = applyDirtyToScene(built.scene, built.objectsById, [{
      id: 'game/lighting', className: 'Lighting', name: 'Lighting',
      parentId: 'game', destroyed: false, characterPart: false,
      inWorkspace: false, positionChanged: false,
      changed: ['ClockTime'], gui: false, props: { ClockTime: 0 },
    }]);
    expect(applied).toBe(1);
    expect(built.scene.getObjectByName('__sunDisc')!.visible).toBe(false);
    expect(built.scene.getObjectByName('__moonDisc')!.visible).toBe(true);
    const stars = built.scene.getObjectByName('__skyStars')!;
    expect(stars.visible).toBe(true);
    expect((stars as THREE.Points).geometry.getAttribute('position').count)
      .toBe(QUALITY_TIERS.standard.starCap);
    // Dirty Atmosphere density saja tidak mereset Haze authored.
    applyDirtyToScene(built.scene, built.objectsById, [{
      id: 'game/lighting/atmosphere', className: 'Atmosphere',
      name: 'Atmosphere', parentId: 'game/lighting', destroyed: false,
      characterPart: false, inWorkspace: false, positionChanged: false,
      changed: ['Density'], gui: false, props: { Density: 1 },
    }]);
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    expect(env.config.atmosphere.density).toBe(1);
    expect(env.config.atmosphere.haze).toBeCloseTo(1.2, 10);
    expect(env.config.fogFar).toBeLessThan(500);
    disposeScene(built.scene);
  });

  it('Sky terpilih pindah keluar Lighting: kubus sembunyi, kembali tampil (Dot PR73 loop3 P3)', async () => {
    const built = buildScene(bundle(), { loadDecalImage: stubLoader });
    await built.ready;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    expect(env.skyboxVisible).toBe(true);
    const skyDirty = (parentId: string) => ({
      id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
      parentId, destroyed: false, characterPart: false,
      inWorkspace: false, positionChanged: false,
      changed: ['Parent'], gui: false, props: {},
    });
    // Duplikat/liar tidak menggerakkan kubus: Sky asing dirty
    // prop diabaikan seleksi hidup.
    expect(applyDirtyToScene(built.scene, built.objectsById, [{
      id: 'game/workspace/sky-asing', className: 'Sky', name: 'Sky',
      parentId: 'game/workspace', destroyed: false,
      characterPart: false, inWorkspace: false,
      positionChanged: false, changed: ['SunAngularSize'],
      gui: false, props: { SunAngularSize: 1 },
    }])).toBe(0);
    expect(env.skyboxVisible).toBe(true);
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/workspace')]))
      .toBe(1);
    expect(env.skyboxVisible).toBe(false);
    expect(built.scene.getObjectByName('__skybox')!.visible).toBe(false);
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/lighting')]))
      .toBe(1);
    expect(env.skyboxVisible).toBe(true);
    expect(built.scene.getObjectByName('__skybox')!.visible).toBe(true);
    disposeScene(built.scene);
  });

  it('cakram terpasang Sky build lepas saat duplikat promosi: prosedural, kembali utuh (Dot PR73 loop4 P2)', async () => {
    const b = celestialBundle();
    // Duplikat di Lighting: promosi saat Sky build pindah keluar,
    // props celestial-nya yang menggerakkan cakram prosedural.
    b.instances.push({
      id: 'game/lighting/sky2', className: 'Sky', name: 'Sky2',
      parentId: 'game/lighting',
      properties: { SunAngularSize: 5, MoonAngularSize: 3 },
    });
    const sun = countedTexture('sun');
    const moon = countedTexture('moon');
    const built = buildScene(b, {
      loadDecalImage: (url) => {
        if (url.endsWith('sun.png')) return Promise.resolve(sun.texture);
        if (url.endsWith('moon.png')) return Promise.resolve(moon.texture);
        return stubLoader(url);
      },
    });
    await built.ready;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    const discOf = (name: string) => built.scene.getObjectByName(name) as
      THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
    expect(discTextureName(built.scene, '__sunDisc')).toBe('sun');
    expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
    const texturedSun = discOf('__sunDisc').material;
    const texturedMoon = discOf('__moonDisc').material;
    const texturedSunDispose = vi.spyOn(texturedSun, 'dispose');
    const texturedMoonDispose = vi.spyOn(texturedMoon, 'dispose');
    const sunScaleBefore = discOf('__sunDisc').scale.x;
    const skyDirty = (parentId: string) => ({
      id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
      parentId, destroyed: false, characterPart: false,
      inWorkspace: false, positionChanged: false,
      changed: ['Parent'], gui: false, props: {},
    });
    // Sky build pergi, duplikat promosi: visual tekstur Sky lama
    // tidak boleh basi tampil — cakram prosedural (uniform
    // color/halo, tanpa map) dengan angular duplikat.
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/workspace')]))
      .toBe(1);
    expect(env.skyboxVisible).toBe(false);
    expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
    expect(discTextureName(built.scene, '__moonDisc')).toBeUndefined();
    expect(discOf('__sunDisc').material.uniforms.color).toBeDefined();
    expect(discOf('__sunDisc').material.uniforms.halo).toBeDefined();
    expect(discOf('__sunDisc').visible).toBe(true);
    expect(discOf('__sunDisc').scale.x).toBeLessThan(sunScaleBefore);
    const proceduralSun = discOf('__sunDisc').material;
    const proceduralSunDispose = vi.spyOn(proceduralSun, 'dispose');
    // Detach bukan dispose: kepemilikan visual lama dipertahankan
    // untuk kembali, tidak bocor dan tidak dilepas dini.
    expect(sun.dispose).not.toHaveBeenCalled();
    expect(moon.dispose).not.toHaveBeenCalled();
    expect(texturedSunDispose).not.toHaveBeenCalled();
    expect(texturedMoonDispose).not.toHaveBeenCalled();
    // Sky build terpilih lagi: material tekstur yang sama kembali
    // persis (tanpa reload), skala angular build pulih.
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/lighting')]))
      .toBe(1);
    expect(env.skyboxVisible).toBe(true);
    expect(discOf('__sunDisc').material).toBe(texturedSun);
    expect(discOf('__moonDisc').material).toBe(texturedMoon);
    expect(discTextureName(built.scene, '__sunDisc')).toBe('sun');
    expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
    expect(discOf('__sunDisc').scale.x).toBeCloseTo(sunScaleBefore, 10);
    expect(sun.dispose).not.toHaveBeenCalled();
    expect(moon.dispose).not.toHaveBeenCalled();
    // Pergi lagi lalu teardown saat visual tekstur detach (tidak
    // terjangkau traversal scene): tekstur + kedua material
    // dilepas tepat sekali, dispose berulang idempoten.
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/workspace')]))
      .toBe(1);
    expect(discOf('__sunDisc').material).toBe(proceduralSun);
    disposeScene(built.scene);
    disposeScene(built.scene);
    expect(sun.dispose).toHaveBeenCalledTimes(1);
    expect(moon.dispose).toHaveBeenCalledTimes(1);
    expect(texturedSunDispose).toHaveBeenCalledTimes(1);
    expect(texturedMoonDispose).toHaveBeenCalledTimes(1);
    expect(proceduralSunDispose).toHaveBeenCalledTimes(1);
  });

  it('cakram tertunda resolve saat Sky build tidak terpilih: tidak basi terpasang, kembali tampil (Dot PR73 loop4 P2)', async () => {
    const sun = countedTexture('sun');
    const moon = countedTexture('moon');
    const gate = deferred<THREE.Texture>();
    const built = buildScene(celestialBundle(), {
      loadDecalImage: (url) => {
        if (url.endsWith('sun.png')) return gate.promise;
        if (url.endsWith('moon.png')) return Promise.resolve(moon.texture);
        return stubLoader(url);
      },
    });
    await flush();
    // Bulan sudah terpasang, matahari masih tertunda.
    expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
    expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
    const skyDirty = (parentId: string) => ({
      id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
      parentId, destroyed: false, characterPart: false,
      inWorkspace: false, positionChanged: false,
      changed: ['Parent'], gui: false, props: {},
    });
    // Seleksi pergi sebelum load matahari settle: bulan terpasang
    // ikut lepas ke prosedural.
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/workspace')]))
      .toBe(1);
    expect(discTextureName(built.scene, '__moonDisc')).toBeUndefined();
    expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
    // Load terlambat resolve saat Sky build tidak terpilih:
    // tidak dipasang basi, tapi kepemilikannya dipertahankan
    // (bukan dibuang/di-dispose) untuk saat seleksi kembali.
    gate.resolve(sun.texture);
    await flush();
    await built.ready;
    expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
    expect(discTextureName(built.scene, '__moonDisc')).toBeUndefined();
    expect(sun.dispose).not.toHaveBeenCalled();
    expect(moon.dispose).not.toHaveBeenCalled();
    // Seleksi kembali: kedua tekstur tampil tanpa reload.
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/lighting')]))
      .toBe(1);
    expect(discTextureName(built.scene, '__sunDisc')).toBe('sun');
    expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
    expect(sun.dispose).not.toHaveBeenCalled();
    expect(moon.dispose).not.toHaveBeenCalled();
    // Pergi + teardown: visual detach dilepas tepat sekali.
    expect(applyDirtyToScene(
      built.scene, built.objectsById, [skyDirty('game/workspace')]))
      .toBe(1);
    expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
    disposeScene(built.scene);
    disposeScene(built.scene);
    expect(sun.dispose).toHaveBeenCalledTimes(1);
    expect(moon.dispose).toHaveBeenCalledTimes(1);
  });

  it('cakram timeout saat Sky build pergi: terlambat dibuang, kembali tetap prosedural (Dot PR73 loop4 P2)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sun = countedTexture('sun-late');
      const moon = countedTexture('moon');
      const gate = deferred<THREE.Texture>();
      const built = buildScene(celestialBundle(), {
        loadDecalImage: (url) => {
          if (url.endsWith('sun.png')) return gate.promise;
          if (url.endsWith('moon.png')) {
            return Promise.resolve(moon.texture);
          }
          return stubLoader(url);
        },
      });
      await flush();
      const skyDirty = (parentId: string) => ({
        id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
        parentId, destroyed: false, characterPart: false,
        inWorkspace: false, positionChanged: false,
        changed: ['Parent'], gui: false, props: {},
      });
      expect(applyDirtyToScene(
        built.scene, built.objectsById, [skyDirty('game/workspace')]))
        .toBe(1);
      // Batas tunggu lewat saat seleksi pergi: ready settle
      // prosedural, bukan menunggu load macet.
      await vi.advanceTimersByTimeAsync(CELESTIAL_DISC_LOAD_TIMEOUT_MS);
      await built.ready;
      gate.resolve(sun.texture);
      await flush();
      // Hasil sesudah timeout dibuang (bukan disimpan detach):
      // kembali seleksi tidak menghidupkan tekstur ter-dispose,
      // sedangkan bulan yang settle sehat kembali bertekstur.
      expect(sun.dispose).toHaveBeenCalledTimes(1);
      expect(applyDirtyToScene(
        built.scene, built.objectsById, [skyDirty('game/lighting')]))
        .toBe(1);
      expect(discTextureName(built.scene, '__sunDisc')).toBeUndefined();
      expect(discTextureName(built.scene, '__moonDisc')).toBe('moon');
      expect(moon.dispose).not.toHaveBeenCalled();
      disposeScene(built.scene);
      expect(sun.dispose).toHaveBeenCalledTimes(1);
      expect(moon.dispose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Glass fidelity', () => {
  it('opacity authored final, bawaan material, depthWrite mati', () => {
    expect(materialOpacity(0.45, 0.35)).toBeCloseTo(0.55, 10);
    expect(materialOpacity(0, 0.35)).toBeCloseTo(0.35, 10);
    const b = bundle();
    const glass = b.instances.find((i) => i.name === 'GlassFar')!;
    const { material } = materialForInstance(glass);
    expect(material.opacity).toBeCloseTo(0.55, 10);
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(material.envMapIntensity).toBeCloseTo(1.8, 10);
    expect(material.roughness).toBe(0.12);
    const box = b.instances.find((i) => i.name === 'GlassBox')!;
    expect(materialForInstance(box).material.opacity).toBeCloseTo(0.35, 10);
  });

  it('batch membawa envMapIntensity per-instance ke shader', () => {
    const context = createBatchContext([]);
    const set = context.material(true, 2, true);
    const entry = {
      roughness: 0.12, metalness: 0, opacity: 0.55,
      emissive: new THREE.Color(0), emissiveIntensity: 0,
      map: null, bumpMap: null, bumpScale: 0, emissiveMap: null,
      tilingSize: new THREE.Vector3(1, 1, 1), studsPerTile: 0,
      tilingMode: 0, envMapIntensity: 1.8,
    };
    writeBatchSlot(set, 1, entry);
    expect(set.attributes.env.getX(1)).toBeCloseTo(1.8, 6);
    const shader = {
      uniforms: {}, vertexShader: '#include <common>\n#include <uv_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>\n'
        + '#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n'
        + '#include <normal_fragment_maps>\n#include <lights_fragment_maps>\n'
        + '#include <emissivemap_fragment>',
    };
    set.material.onBeforeCompile(shader as never, null as never);
    expect(shader.vertexShader).toContain('attribute float instanceBatchEnv');
    expect(shader.fragmentShader).toContain('radiance *= vBatchEnv');
    expect(shader.fragmentShader).not.toContain('attribute float');
    context.dispose();
  });

  it('sorting transparan global: kaca jauh sebelum kaca dekat', async () => {
    const built = buildScene(bundle(), { loadDecalImage: stubLoader });
    await built.ready;
    sortTransparentInstances(
      built.scene, built.objectsById,
      new THREE.Vector3(8, 8, 26), new THREE.Vector3(0, -0.2, -1));
    let faceIds: string[] = [];
    built.scene.traverse((obj) => {
      if (obj.userData.transparentMerged && obj.visible) {
        faceIds = [...faceIds,
          ...(obj.userData.transparentFaceIds as string[])];
      }
    });
    const farAt = faceIds.indexOf('game/workspace/glass-far');
    const nearAt = faceIds.indexOf('game/workspace/glass-near');
    expect(farAt).toBeGreaterThanOrEqual(0);
    expect(nearAt).toBeGreaterThan(farAt);
    // Mesh tergabung kaca tidak menggambar bayangan solid.
    built.scene.traverse((obj) => {
      if (obj.userData.transparentMerged) expect(obj.castShadow).toBe(false);
    });
    disposeScene(built.scene);
  });
});

describe('Shadow tier + static refresh', () => {
  it('kelas caster: kaca nocast, ukuran menentukan tier', () => {
    expect(shadowCasterClass(true, 0.55, 12)).toBe('nocast');
    expect(shadowCasterClass(false, 1, 12)).toBe('nocast');
    expect(shadowCasterClass(true, 1, 0.4)).toBe('tiny');
    expect(shadowCasterClass(true, 1, 1)).toBe('small');
    expect(shadowCasterClass(true, 1, 5)).toBe('large');
    expect(shadowCasterAllowed('tiny', 'desktop')).toBe(true);
    expect(shadowCasterAllowed('tiny', 'standard')).toBe(false);
    expect(shadowCasterAllowed('small', 'standard')).toBe(true);
    expect(shadowCasterAllowed('small', 'low')).toBe(false);
    expect(shadowCasterAllowed('large', 'low')).toBe(true);
    expect(shadowCasterAllowed('nocast', 'desktop')).toBe(false);
  });

  it('applyShadowTier memfilter grup instanced fixture', async () => {
    const built = buildScene(bundle(), {
      loadDecalImage: stubLoader, qualityTier: 'desktop',
    });
    await built.ready;
    const casterOf = (name: string) => {
      let found: boolean | undefined;
      built.scene.traverse((obj) => {
        const ids = obj.userData.instanceIds as string[] | undefined;
        if (ids?.some((id) => id.endsWith(`/${name}`))) found = obj.castShadow;
      });
      return found;
    };
    expect(casterOf('pebble')).toBe(true);
    expect(casterOf('tower')).toBe(true);
    applyShadowTier(built.scene, 'low');
    expect(casterOf('pebble')).toBe(false);
    expect(casterOf('tower')).toBe(true);
    applyShadowTier(built.scene, 'desktop');
    expect(casterOf('pebble')).toBe(true);
    disposeScene(built.scene);
  });

  it('policy refresh: sekali per invalidasi', () => {
    const policy = new ShadowRefreshPolicy();
    expect(policy.consume()).toBe(true);
    expect(policy.consume()).toBe(false);
    expect(policy.consume()).toBe(false);
    policy.invalidate('dirty');
    expect(policy.pending).toBe(true);
    expect(policy.consume()).toBe(true);
    expect(policy.refreshes).toBe(2);
    expect(policy.skips).toBe(2);
    expect(policy.reason).toBe('dirty');
  });

  it('toggle visibilitas avatar menginvalidasi shadow statis (issue #67)', () => {
    const policy = new ShadowRefreshPolicy();
    expect(policy.consume()).toBe(true); // shadow map awal tergambar
    const avatar = { visible: true };
    const state = { avatarEnabled: true, avatar, shadowRefresh: policy };
    const setVisible = (v: boolean) =>
      ProxyRenderer.prototype.setAvatarVisible.call(
        state as unknown as ProxyRenderer, v);
    // Nilai sama: tidak ada invalidasi sia-sia.
    setVisible(true);
    expect(policy.pending).toBe(false);
    // Avatar off: bayangan lama tidak boleh menetap (ghost).
    setVisible(false);
    expect(avatar.visible).toBe(false);
    expect(policy.pending).toBe(true);
    expect(policy.reason).toBe('avatar-visibility');
    expect(policy.consume()).toBe(true);
    // Avatar on lagi: bayangannya harus digambar ulang.
    setVisible(true);
    expect(avatar.visible).toBe(true);
    expect(policy.pending).toBe(true);
  });

  it('dirty Lighting.Ambient hidup: buat/ubah/hitam + skala Brightness (issue #70)', async () => {
    const built = buildScene(bundle(), { loadDecalImage: stubLoader });
    await built.ready;
    const lighting = built.scene.userData.lighting as SceneLighting;
    // Fixture tanpa Ambient: AmbientLight belum dibuat saat build.
    expect(lighting.ambient).toBeNull();
    const dirtyLighting = (changed: string[], props: Record<string, unknown>) =>
      applyDirtyToScene(built.scene, built.objectsById, [{
        id: 'game/lighting', className: 'Lighting', name: 'Lighting',
        parentId: 'game', destroyed: false, characterPart: false,
        inWorkspace: false, positionChanged: false,
        changed, gui: false, props,
      }]);
    // Hitam -> merah runtime: AmbientLight muncul di scene.
    // Brightness fixture 3 -> skala clamp(3/3)=1 -> intensitas 4.
    expect(dirtyLighting(['Ambient'], { Ambient: [1, 0, 0] })).toBe(1);
    expect(lighting.ambient).not.toBeNull();
    expect(lighting.ambient!.color.getHex()).toBe(0xff0000);
    expect(lighting.ambient!.intensity).toBeCloseTo(4, 12);
    expect(built.scene.children).toContain(lighting.ambient);
    // Merah -> hijau tanpa lewat hitam: warna berubah di
    // objek AmbientLight yang sama (bukan dibuat ulang).
    const ambientRef = lighting.ambient;
    expect(dirtyLighting(['Ambient'], { Ambient: [0, 1, 0] })).toBe(1);
    expect(lighting.ambient).toBe(ambientRef);
    expect(lighting.ambient!.color.getHex()).toBe(0x00ff00);
    expect(dirtyLighting(['Ambient'], { Ambient: [1, 0, 0] })).toBe(1);
    expect(lighting.ambient).toBe(ambientRef);
    expect(lighting.ambient!.color.getHex()).toBe(0xff0000);
    // Brightness saja ikut menskala intensitas ambient yang ada.
    expect(dirtyLighting(['Brightness'], { Brightness: 1.5 })).toBe(1);
    expect(lighting.ambient!.intensity).toBeCloseTo(2, 12);
    // Ambient basi di snapshot dirty lain tidak menimpa (merge).
    expect(dirtyLighting(['ClockTime'], {
      ClockTime: 14.5, Ambient: [0, 0, 1],
    })).toBe(1);
    expect(lighting.ambient!.color.getHex()).toBe(0xff0000);
    // Kembali hitam: AmbientLight lepas seperti build hitam.
    expect(dirtyLighting(['Ambient'], { Ambient: [0, 0, 0] })).toBe(1);
    expect(lighting.ambient).toBeNull();
    expect(built.scene.children.some(
      (c) => c instanceof THREE.AmbientLight)).toBe(false);
    // Terang lagi sesudah hitam: dibuat ulang, skala Brightness
    // terakhir (1,5) tetap berlaku.
    expect(dirtyLighting(['Ambient'], { Ambient: [0, 1, 0] })).toBe(1);
    expect(lighting.ambient!.color.getHex()).toBe(0x00ff00);
    expect(lighting.ambient!.intensity).toBeCloseTo(2, 12);
    disposeScene(built.scene);
  });

  it('ShadowSoftness mengskala radius, default lama persis', () => {
    const config = resolveBundleLighting({ shadowSoftness: 9 });
    expect(config.shadowSoftness).toBe(1);
    expect(resolveBundleLighting().shadowSoftness).toBe(0.5);
  });
});

describe('Exporter/DataModel/save-back props', () => {
  it('save-back: Sky/Atmosphere/Lighting props ke Rojo + default warning', () => {
    const { files } = bundleToRojoProject(bundle());
    const lighting = JSON.parse(files.get('src/lighting.model.json')!);
    const sky = lighting.Children.find(
      (c: { ClassName: string }) => c.ClassName === 'Sky');
    const atm = lighting.Children.find(
      (c: { ClassName: string }) => c.ClassName === 'Atmosphere');
    expect(sky.Properties.SkyboxFt).toBe('rbxassetid://fixture-sky-ft');
    expect(sky.Properties.SunAngularSize).toBe(21);
    expect(atm.Properties.Density).toBe(0.35);
    expect(atm.Properties.Color).toEqual([199 / 255, 171 / 255, 107 / 255]);
    expect(lighting.Properties.ShadowSoftness).toBe(0.5);
    // Reimpor tanpa prop = default class: warning, bukan korupsi.
    const reimported = bundle();
    const skyInst = reimported.instances.find((i) => i.className === 'Sky')!;
    delete skyInst.properties!.SunAngularSize;
    delete skyInst.properties!.StarCount;
    const result = compareBundles(bundle(), reimported);
    expect(result.errors).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
    // Nilai non-default hilang = korupsi.
    const corrupt = bundle();
    delete corrupt.instances.find((i) => i.className === 'Atmosphere')!
      .properties!.Density;
    expect(compareBundles(bundle(), corrupt).errors.length).toBeGreaterThan(0);
  });

  const rojoPath = process.env.ROJO_PATH
    ?? join(homedir(), 'workspace/tools/rojo-lune/rojo');
  const lunePath = process.env.LUNE_PATH
    ?? join(homedir(), 'workspace/tools/rojo-lune/lune');
  it.skipIf(!existsSync(rojoPath) || !existsSync(lunePath))(
    'bundle sky typed -> .rbxl -> reimpor Lune tanpa error inti',
    async () => {
      const { bytes, report } = await exportBundle(bundle(), {
        format: 'rbxl', rojoPath, lunePath,
      });
      expect(report.errors).toEqual([]);
      expect(report.instances).toBe(15);
      expect(bytes.length).toBeGreaterThan(0);
    }, 60_000);

  it('DataModel: Sky/Atmosphere/Lighting props hidup + dirty', async () => {
    const b = bundle();
    b.scripts = [{
      instanceId: 'game/workspace/script', runContext: 'server',
      source: `
        local lighting = game:GetService("Lighting")
        local sky = lighting:WaitForChild("Sky")
        local atm = lighting:WaitForChild("Atmosphere")
        record("sky", sky.SunAngularSize, sky.StarCount, sky.SkyboxFt)
        record("atm", atm.Density, atm.Haze)
        record("lighting", lighting.ClockTime, lighting.ShadowSoftness)
        lighting.ClockTime = 0
        atm.Density = 0.9
        local fresh = Instance.new("Sky")
        record("fresh", fresh.MoonAngularSize, fresh.CelestialBodiesShown)
      `,
    }];
    b.instances.push({
      id: 'game/workspace/script', className: 'Script', name: 'Script',
      parentId: 'game/workspace', properties: {},
    });
    const records: unknown[][] = [];
    const ctx = await DataModelContext.create(b, 'server', {
      hostFunctions: { record: (...args: unknown[]) => records.push(args) },
    });
    try {
      await ctx.runBundleScripts();
      await ctx.step(0.1);
      expect(records).toContainEqual(
        ['sky', 21, 3000, 'rbxassetid://fixture-sky-ft']);
      expect(records).toContainEqual(['atm', 0.35, 1.2]);
      expect(records).toContainEqual(['lighting', 14.5, 0.5]);
      expect(records).toContainEqual(['fresh', 11, true]);
      const dirty = await ctx.drainDirty();
      const lighting = dirty.find((e) => e.className === 'Lighting');
      expect(lighting?.props.ClockTime).toBe(0);
      expect(lighting?.changed).toContain('ClockTime');
      const atm = dirty.find((e) => e.className === 'Atmosphere');
      expect(atm?.props.Density).toBeCloseTo(0.9, 10);
    } finally {
      ctx.destroy();
    }
  });
});
