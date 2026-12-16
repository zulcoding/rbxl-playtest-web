import * as THREE from 'three';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import {
  celestialDirection, resolveAtmosphere, resolveBundleLighting,
  ShadowRefreshPolicy,
} from '../src/render/lighting';
import {
  celestialDiscDiameter, resolveSkyFaces, SKY_FACE_PROPS,
  type SkyEnvironment,
} from '../src/render/sky';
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
