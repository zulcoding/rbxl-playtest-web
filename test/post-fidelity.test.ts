import * as THREE from 'three';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import {
  bloomBlurStep, bloomBrightWeight, bloomStrength, blurRadiusPx,
  canonicalLightingId, canonicalLightingInstance,
  depthOfFieldCoc, exposureFactor, fxaaBlendFactor, gradeColor,
  postEffectAppliedAtTier, PostEffects, PostPipeline,
  sunRaysStrength, SYNTHETIC_LIGHTING_ID, syntheticLightingId,
} from '../src/render/post';
import type {
  SkyAtmosphereSelection, SkyEnvironment,
} from '../src/render/sky';
import { QUALITY_TIERS } from '../src/render/quality';
import { LIGHTING } from '../src/render/lighting';
import {
  applyDirtyToScene, buildScene, disposeScene,
} from '../src/render/scene';
import {
  captureLayers, mergeCaptureOptions, parseCaptureOptions,
} from '../src/character/captureModes';
import { DataModelContext, type DirtyEntry } from '../src/luau/DataModel';
import {
  bundleToRojoProject, compareBundles,
} from '../tools/save-back/rojoProject.mjs';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import fixture from './fixtures/post-fidelity-bundle.json';

const bundle = (): PlaytestBundle =>
  structuredClone(fixture) as unknown as PlaytestBundle;

const dirty = (partial: Partial<DirtyEntry>): DirtyEntry => ({
  id: 'x', className: 'BloomEffect', name: 'Bloom',
  parentId: 'game/lighting', destroyed: false,
  characterPart: false, inWorkspace: false, positionChanged: false,
  changed: [], gui: false, props: {}, ...partial,
});

describe('Math post-processing', () => {
  it('exposure: 0 stop = basis V2, +1 stop = 2x, clamp +-4', () => {
    expect(exposureFactor(0)).toBeCloseTo(LIGHTING.toneExposure, 12);
    expect(exposureFactor(1)).toBeCloseTo(LIGHTING.toneExposure * 2, 12);
    expect(exposureFactor(-1)).toBeCloseTo(LIGHTING.toneExposure / 2, 12);
    expect(exposureFactor(99)).toBeCloseTo(LIGHTING.toneExposure * 16, 10);
    expect(exposureFactor(Number.NaN)).toBeCloseTo(LIGHTING.toneExposure, 12);
  });

  it('grade netral identitas; saturation/contrast/tint monoton', () => {
    const color = new THREE.Color(0.6, 0.3, 0.1);
    const neutral = gradeColor(color, {
      brightness: 0, contrast: 0, saturation: 0,
      tint: new THREE.Color(1, 1, 1),
    });
    expect(neutral.r).toBeCloseTo(0.6, 12);
    expect(neutral.g).toBeCloseTo(0.3, 12);
    expect(neutral.b).toBeCloseTo(0.1, 12);
    expect(gradeColor(color, null).r).toBeCloseTo(0.6, 12);
    const saturated = gradeColor(color, {
      brightness: 0, contrast: 0, saturation: 1,
      tint: new THREE.Color(1, 1, 1),
    });
    expect(saturated.r).toBeGreaterThan(0.6);
    expect(saturated.b).toBeLessThan(0.1);
    const grey = gradeColor(color, {
      brightness: 0, contrast: 0, saturation: -1,
      tint: new THREE.Color(1, 1, 1),
    });
    expect(grey.r).toBeCloseTo(grey.g, 12);
    expect(grey.g).toBeCloseTo(grey.b, 12);
    const tinted = gradeColor(color, {
      brightness: 0, contrast: 0, saturation: 0,
      tint: new THREE.Color(0.5, 1, 1),
    });
    expect(tinted.r).toBeCloseTo(0.3, 12);
  });

  it('bloom selektif neon: kanal maks, bukan luminance', () => {
    // Neon magenta emissive 1,6: luminance rendah tapi kanal maks
    // tinggi -> lolos threshold fixture 1,05.
    const magenta = { r: 1.6, g: 0.24, b: 1.36 };
    expect(bloomBrightWeight(magenta, 1.05)).toBe(1);
    // Permukaan siang biasa di bawah threshold tidak berbloom.
    expect(bloomBrightWeight({ r: 0.8, g: 0.85, b: 0.9 }, 1.05)).toBe(0);
    // Soft-knee monoton di antara threshold dan threshold+0,5.
    const mid = bloomBrightWeight({ r: 1.3, g: 0, b: 0 }, 1.05);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(bloomStrength(0)).toBe(0);
    expect(bloomStrength(0.9)).toBeCloseTo(0.675, 12);
    expect(bloomBlurStep(24)).toBe(1);
    expect(bloomBlurStep(48)).toBe(2);
    expect(bloomBlurStep(0)).toBe(0.25);
  });

  it('blur radius + DOF CoC + SunRays + FXAA', () => {
    expect(blurRadiusPx(0)).toBe(0);
    expect(blurRadiusPx(24, 640)).toBeCloseTo(8.4, 10);
    expect(blurRadiusPx(24, 1280)).toBeCloseTo(16.8, 10);
    const dof = {
      focusDistance: 30, inFocusRadius: 14,
      nearIntensity: 0.5, farIntensity: 0.65,
    };
    expect(depthOfFieldCoc(30, dof)).toBe(0);
    expect(depthOfFieldCoc(16, dof)).toBe(0);
    expect(depthOfFieldCoc(44, dof)).toBe(0);
    expect(depthOfFieldCoc(0, dof)).toBeCloseTo(0.5, 12);
    expect(depthOfFieldCoc(88, dof)).toBeCloseTo(0.65, 12);
    expect(depthOfFieldCoc(66, dof)).toBeGreaterThan(0);
    expect(depthOfFieldCoc(66, dof)).toBeLessThan(0.65);
    expect(sunRaysStrength({ intensity: 0, spread: 1 })).toBe(0);
    expect(sunRaysStrength({ intensity: 0.3, spread: 1.2 }))
      .toBeCloseTo(0.126, 12);
    // Area datar tidak disentuh FXAA; tepi kontras diblend cap 0,5.
    expect(fxaaBlendFactor(0.5, 0.51, 0.49, 0.5, 0.5)).toBe(0);
    expect(fxaaBlendFactor(0, 1, 1, 1, 1)).toBe(0.5);
    expect(fxaaBlendFactor(0.5, 0.7, 0.5, 0.5, 0.5)).toBeGreaterThan(0);
  });

  it('tier: low off, standard color+FXAA, desktop full', () => {
    expect(QUALITY_TIERS.low.post).toBe('off');
    expect(QUALITY_TIERS.standard.post).toBe('color-fxaa');
    expect(QUALITY_TIERS.desktop.post).toBe('full');
    expect(postEffectAppliedAtTier('ColorCorrectionEffect', 'low')).toBe(false);
    expect(postEffectAppliedAtTier('BlurEffect', 'standard')).toBe(true);
    expect(postEffectAppliedAtTier('BloomEffect', 'standard')).toBe(false);
    expect(postEffectAppliedAtTier('BloomEffect', 'desktop')).toBe(true);
    expect(postEffectAppliedAtTier('DepthOfFieldEffect', 'desktop')).toBe(true);
    expect(postEffectAppliedAtTier('SunRaysEffect', 'standard')).toBe(false);
  });
});

describe('Seleksi + accounting report per tier', () => {
  it('desktop: semua terpilih rendered kecuali Blur disabled', async () => {
    const built = buildScene(bundle(), { qualityTier: 'desktop' });
    await built.ready;
    const byClass = built.report.byClass;
    expect(byClass.ColorCorrectionEffect).toEqual(
      { rendered: 1, fallback: 0, nonRendered: 0 });
    expect(byClass.BloomEffect?.rendered).toBe(1);
    expect(byClass.DepthOfFieldEffect?.rendered).toBe(1);
    expect(byClass.SunRaysEffect?.rendered).toBe(1);
    expect(byClass.BlurEffect).toEqual(
      { rendered: 0, fallback: 0, nonRendered: 1 });
    // Disabled authored tidak menghasilkan warning.
    expect(built.report.warnings.filter(
      (w) => w.code.startsWith('post-effect'))).toEqual([]);
    const post = built.scene.userData.postEffects as PostEffects;
    const resolved = post.resolve();
    expect(resolved.exposureCompensation).toBeCloseTo(0.3, 12);
    expect(resolved.bloom?.threshold).toBeCloseTo(1.05, 12);
    expect(resolved.colorCorrection?.saturation).toBeCloseTo(0.18, 12);
    expect(resolved.blur).toBeNull();
    disposeScene(built.scene);
  });

  it('standard: Bloom/DOF/SunRays fallback + warning tier', async () => {
    const built = buildScene(bundle(), { qualityTier: 'standard' });
    await built.ready;
    expect(built.report.byClass.ColorCorrectionEffect?.rendered).toBe(1);
    expect(built.report.byClass.BloomEffect?.fallback).toBe(1);
    expect(built.report.byClass.DepthOfFieldEffect?.fallback).toBe(1);
    expect(built.report.byClass.SunRaysEffect?.fallback).toBe(1);
    expect(built.report.warnings.filter(
      (w) => w.code === 'post-effect-tier')).toHaveLength(3);
    disposeScene(built.scene);
  });

  it('low: semua efek terpilih fallback (post off, tanpa multi-pass)', async () => {
    const built = buildScene(bundle(), { qualityTier: 'low' });
    await built.ready;
    expect(built.report.byClass.ColorCorrectionEffect?.fallback).toBe(1);
    expect(built.report.warnings.filter(
      (w) => w.code === 'post-effect-tier')).toHaveLength(4);
    disposeScene(built.scene);
  });

  it('duplikat/di luar Lighting nonRendered + warning; pertama menang', async () => {
    const b = bundle();
    b.instances.push(
      {
        id: 'game/lighting/bloom-2', className: 'BloomEffect',
        name: 'Bloom2', parentId: 'game/lighting',
        properties: { Intensity: 2, Threshold: 0 },
      },
      {
        id: 'game/workspace/bloom-out', className: 'BloomEffect',
        name: 'BloomOut', parentId: 'game/workspace',
        properties: { Intensity: 2 },
      });
    const built = buildScene(b, { qualityTier: 'desktop' });
    await built.ready;
    expect(built.report.byClass.BloomEffect).toEqual(
      { rendered: 1, fallback: 0, nonRendered: 2 });
    expect(built.report.warnings.filter(
      (w) => w.code === 'post-effect-inactive')).toHaveLength(2);
    const post = built.scene.userData.postEffects as PostEffects;
    expect(post.resolve().bloom?.intensity).toBeCloseTo(1.1, 12);
    disposeScene(built.scene);
  });
});

describe('Root PostEffect tanpa Lighting (Dot PR73 P2)', () => {
  it('parentId null bukan anak Lighting: tidak terpilih sebelum/sesudah dirty', async () => {
    // Bundle tanpa instance Lighting sama sekali; kelima efek di
    // root DataModel (parentId null). Null === null tidak boleh
    // dianggap "anak Lighting" oleh seleksi/status accounting.
    const b = bundle();
    b.instances = b.instances.filter((i) => i.className !== 'Lighting');
    for (const inst of b.instances) {
      if (inst.parentId === 'game/lighting') inst.parentId = null;
    }
    const post = new PostEffects(b.instances);
    const rootIds = b.instances
      .filter((i) => i.parentId === null && i.className.endsWith('Effect'))
      .map((i) => i.id);
    expect(rootIds).toHaveLength(5);
    for (const id of rootIds) {
      expect(post.statusOf(id)).toBe('outside-lighting');
    }
    let resolved = post.resolve();
    expect(resolved.selectedIds).toEqual({});
    expect(resolved.colorCorrection).toBeNull();
    expect(resolved.bloom).toBeNull();
    expect(resolved.blur).toBeNull();
    expect(resolved.depthOfField).toBeNull();
    expect(resolved.sunRays).toBeNull();
    expect(resolved.exposureCompensation).toBe(0);

    // Accounting report: semua nonRendered + warning inactive,
    // tidak ada yang rendered/fallback seolah terpilih.
    const built = buildScene(b, { qualityTier: 'desktop' });
    await built.ready;
    for (const cls of ['ColorCorrectionEffect', 'BloomEffect',
      'BlurEffect', 'DepthOfFieldEffect', 'SunRaysEffect']) {
      expect(built.report.byClass[cls]).toEqual(
        { rendered: 0, fallback: 0, nonRendered: 1 });
    }
    expect(built.report.warnings.filter(
      (w) => w.code === 'post-effect-inactive')).toHaveLength(5);
    disposeScene(built.scene);

    // Sesudah dirty: efek runtime baru di root, ubah prop/Enabled,
    // dan Parent keluar-masuk root tetap tidak terpilih.
    post.applyDirty(dirty({
      id: 'runtime-root-rays', className: 'SunRaysEffect',
      name: 'SunRays', parentId: null, changed: ['Parent'],
      props: { Enabled: true, Intensity: 1, Spread: 2 },
    }));
    post.applyDirty(dirty({
      id: 'game/lighting/bloom', parentId: null,
      changed: ['Parent', 'Intensity'],
      props: { Intensity: 2 },
    }));
    post.applyDirty(dirty({
      id: 'game/lighting/blur', parentId: null,
      changed: ['Enabled'], props: { Enabled: true },
    }));
    resolved = post.resolve();
    expect(resolved.selectedIds).toEqual({});
    expect(resolved.bloom).toBeNull();
    expect(resolved.blur).toBeNull();
    expect(resolved.sunRays).toBeNull();
    expect(post.statusOf('runtime-root-rays')).toBe('outside-lighting');
  });
});

describe('Lighting service kanonik DataModel (Dot PR73 loop2 P2)', () => {
  it('tanpa Lighting authored: unparented/arbitrer ineligible, anak service:Lighting terpilih', () => {
    const b = bundle();
    b.instances = b.instances.filter(
      (i) => i.className !== 'Lighting' && !i.className.endsWith('Effect'));
    expect(canonicalLightingInstance(b.instances)).toBeNull();
    expect(canonicalLightingId(b.instances)).toBe(SYNTHETIC_LIGHTING_ID);
    const post = new PostEffects(b.instances);
    expect(post.lightingId).toBe('service:Lighting');
    // Runtime unparented (Instance.new tanpa Parent) dan parent
    // arbitrer bukan anak service kanonik.
    post.applyDirty(dirty({
      id: 'runtime-loose-bloom', className: 'BloomEffect',
      parentId: null, changed: ['Intensity'],
      props: { Enabled: true, Intensity: 2 },
    }));
    post.applyDirty(dirty({
      id: 'runtime-arbitrary-rays', className: 'SunRaysEffect',
      name: 'SunRays', parentId: 'game/workspace',
      changed: ['Parent'], props: { Enabled: true, Intensity: 1 },
    }));
    post.applyDirty(dirty({
      id: 'runtime-fake-parent-cc', className: 'ColorCorrectionEffect',
      name: 'ColorCorrection', parentId: 'arbitrary-lighting',
      changed: ['Parent'], props: { Enabled: true, Saturation: 1 },
    }));
    let resolved = post.resolve();
    expect(resolved.selectedIds).toEqual({});
    expect(resolved.bloom).toBeNull();
    expect(resolved.sunRays).toBeNull();
    expect(resolved.colorCorrection).toBeNull();
    expect(post.statusOf('runtime-loose-bloom')).toBe('outside-lighting');
    // Anak sungguhan GetService("Lighting") = service:Lighting.
    post.applyDirty(dirty({
      id: 'runtime-genuine-blur', className: 'BlurEffect', name: 'Blur',
      parentId: SYNTHETIC_LIGHTING_ID, changed: ['Parent'],
      props: { Enabled: true, EffectSize: 12 },
    }));
    resolved = post.resolve();
    expect(resolved.blur?.size).toBe(12);
    expect(resolved.selectedIds.BlurEffect).toBe('runtime-genuine-blur');
    expect(post.statusOf('runtime-genuine-blur')).toBe('selected');
    // Reparent keluar ke null mematikan; kembali menghidupkan.
    post.applyDirty(dirty({
      id: 'runtime-genuine-blur', className: 'BlurEffect', name: 'Blur',
      parentId: null, changed: ['Parent'], props: {},
    }));
    expect(post.resolve().blur).toBeNull();
    post.applyDirty(dirty({
      id: 'runtime-genuine-blur', className: 'BlurEffect', name: 'Blur',
      parentId: SYNTHETIC_LIGHTING_ID, changed: ['Parent'], props: {},
    }));
    expect(post.resolve().blur?.size).toBe(12);
    // Exposure: Lighting liar arbitrer diabaikan, service
    // sintetis GetService yang berlaku.
    expect(post.applyDirty(dirty({
      id: 'game/workspace/stray-lighting', className: 'Lighting',
      name: 'Lighting', parentId: 'game/workspace',
      changed: ['ExposureCompensation'],
      props: { ExposureCompensation: -2 },
    }))).toBe(false);
    expect(post.resolve().exposureCompensation).toBe(0);
    expect(post.applyDirty(dirty({
      id: SYNTHETIC_LIGHTING_ID, className: 'Lighting',
      name: 'Lighting', parentId: 'game',
      changed: ['ExposureCompensation'],
      props: { ExposureCompensation: 0.75 },
    }))).toBe(true);
    expect(post.resolve().exposureCompensation).toBeCloseTo(0.75, 12);
  });

  it('Lighting liar pertama di Workspace kalah dari anak DataModel; parentId null authored kanonik', () => {
    const b = bundle();
    // Lighting liar muncul LEBIH DULU di bundle (di Workspace)
    // dengan anak Bloom + exposure sendiri; service kanonik
    // tetap anak DataModel fixture.
    b.instances.splice(2, 0,
      {
        id: 'game/workspace/stray-lighting', className: 'Lighting',
        name: 'Lighting', parentId: 'game/workspace',
        properties: { ExposureCompensation: -2, ClockTime: 0 },
      },
      {
        id: 'game/workspace/stray-bloom', className: 'BloomEffect',
        name: 'Bloom', parentId: 'game/workspace/stray-lighting',
        properties: { Intensity: 2, Threshold: 0 },
      });
    expect(canonicalLightingId(b.instances)).toBe('game/lighting');
    const post = new PostEffects(b.instances);
    expect(post.statusOf('game/workspace/stray-bloom'))
      .toBe('outside-lighting');
    expect(post.resolve().bloom?.intensity).toBeCloseTo(1.1, 12);
    expect(post.resolve().exposureCompensation).toBeCloseTo(0.3, 12);
    // Dirty exposure Lighting liar tidak menimpa service.
    expect(post.applyDirty(dirty({
      id: 'game/workspace/stray-lighting', className: 'Lighting',
      name: 'Lighting', parentId: 'game/workspace',
      changed: ['ExposureCompensation'],
      props: { ExposureCompensation: -2 },
    }))).toBe(false);
    expect(post.resolve().exposureCompensation).toBeCloseTo(0.3, 12);

    // Bundle minimal: Lighting parentId null menjadi anak
    // DataModel di bootstrap, jadi tetap service kanonik.
    const minimal = bundle();
    minimal.instances.find(
      (i) => i.className === 'Lighting')!.parentId = null;
    expect(canonicalLightingId(minimal.instances)).toBe('game/lighting');
    expect(new PostEffects(minimal.instances).resolve().bloom?.intensity)
      .toBeCloseTo(1.1, 12);
  });

  it('efek authored anak instance ber-id service:Lighting bukan anak service sampai reparent runtime', () => {
    const b = bundle();
    b.instances = b.instances.filter(
      (i) => i.className !== 'Lighting' && !i.className.endsWith('Effect'));
    b.instances.push(
      {
        id: SYNTHETIC_LIGHTING_ID, className: 'Folder', name: 'Fake',
        parentId: 'game/workspace', properties: {},
      },
      {
        id: 'game/workspace/fake-bloom', className: 'BloomEffect',
        name: 'Bloom', parentId: SYNTHETIC_LIGHTING_ID,
        properties: { Intensity: 2, Threshold: 0 },
      });
    // Id sintetis bebas tabrakan (Dot PR73 loop3 P2): Folder
    // authored memakai id dasar, service memakai fallback.
    expect(syntheticLightingId(b.instances))
      .toBe('service:Lighting#synthetic-1');
    expect(canonicalLightingId(b.instances))
      .toBe('service:Lighting#synthetic-1');
    const post = new PostEffects(b.instances);
    expect(post.lightingId).toBe('service:Lighting#synthetic-1');
    expect(post.statusOf('game/workspace/fake-bloom'))
      .toBe('outside-lighting');
    expect(post.resolve().bloom).toBeNull();
    // Dirty prop-only anak Folder (parentId id dasar) tetap
    // bukan anak service — celah live-dirty loop2.
    post.applyDirty(dirty({
      id: 'game/workspace/fake-bloom', className: 'BloomEffect',
      parentId: SYNTHETIC_LIGHTING_ID, changed: ['Intensity'],
      props: { Intensity: 2, Threshold: 0 },
    }));
    expect(post.resolve().bloom).toBeNull();
    expect(post.statusOf('game/workspace/fake-bloom'))
      .toBe('outside-lighting');
    // Reparent runtime sungguhan ke GetService Lighting:
    // parentId fallback membuktikan keanggotaan service.
    post.applyDirty(dirty({
      id: 'game/workspace/fake-bloom', className: 'BloomEffect',
      parentId: post.lightingId, changed: ['Parent'], props: {},
    }));
    expect(post.resolve().bloom?.intensity).toBeCloseTo(2, 12);
    expect(post.statusOf('game/workspace/fake-bloom')).toBe('selected');
    // Kembali ke Folder authored: mati lagi.
    post.applyDirty(dirty({
      id: 'game/workspace/fake-bloom', className: 'BloomEffect',
      parentId: SYNTHETIC_LIGHTING_ID, changed: ['Parent'], props: {},
    }));
    expect(post.resolve().bloom).toBeNull();
  });

  it('E2E GetService tanpa Lighting authored: dirty registry unparented vs anak sungguhan', async () => {
    const b = bundle();
    b.instances = b.instances.filter(
      (i) => i.className !== 'Lighting' && !i.className.endsWith('Effect'));
    b.instances.push({
      id: 'game/workspace/script', className: 'Script', name: 'Script',
      parentId: 'game/workspace', properties: {},
    });
    b.scripts = [{
      instanceId: 'game/workspace/script', runContext: 'server',
      source: `
        local lighting = game:GetService("Lighting")
        record("service", lighting.ClassName, lighting.Name,
          lighting.Parent.ClassName)
        local loose = Instance.new("BloomEffect")
        loose.Name = "LooseBloom"
        loose.Intensity = 2
        local stray = Instance.new("SunRaysEffect")
        stray.Name = "StrayRays"
        stray.Intensity = 1
        stray.Parent = workspace
        local genuine = Instance.new("BlurEffect")
        genuine.Name = "GenuineBlur"
        genuine.Size = 12
        genuine.Parent = lighting
        __genuineBlur = genuine
        lighting.ExposureCompensation = 0.75
      `,
    }];
    const built = buildScene(b, { qualityTier: 'desktop' });
    await built.ready;
    const post = built.scene.userData.postEffects as PostEffects;
    expect(post.lightingId).toBe(SYNTHETIC_LIGHTING_ID);
    expect(post.resolve().selectedIds).toEqual({});
    const records: unknown[][] = [];
    const ctx = await DataModelContext.create(b, 'server', {
      hostFunctions: { record: (...args: unknown[]) => records.push(args) },
    });
    try {
      await ctx.runBundleScripts();
      await ctx.step(0.1);
      expect(records).toContainEqual(
        ['service', 'Lighting', 'Lighting', 'DataModel']);
      const entries = await ctx.drainDirty();
      const loose = entries.find((e) => e.name === 'LooseBloom');
      const stray = entries.find((e) => e.name === 'StrayRays');
      const genuine = entries.find((e) => e.name === 'GenuineBlur');
      const lighting = entries.find((e) => e.className === 'Lighting');
      expect(loose?.parentId).toBeNull();
      expect(stray?.parentId).toBe('game/workspace');
      expect(genuine?.parentId).toBe(SYNTHETIC_LIGHTING_ID);
      expect(lighting?.id).toBe(SYNTHETIC_LIGHTING_ID);
      applyDirtyToScene(built.scene, built.objectsById, entries);
      let resolved = post.resolve();
      expect(resolved.bloom).toBeNull();
      expect(resolved.sunRays).toBeNull();
      expect(resolved.blur?.size).toBe(12);
      expect(resolved.selectedIds.BlurEffect).toBe(genuine?.id);
      expect(resolved.exposureCompensation).toBeCloseTo(0.75, 12);
      expect(post.statusOf(loose!.id)).toBe('outside-lighting');
      expect(post.statusOf(genuine!.id)).toBe('selected');

      // Reparent anak sungguhan ke nil: seleksi mati lewat
      // dirty E2E yang sama; parent kembali: hidup lagi.
      await ctx.run('__genuineBlur.Parent = nil', 'genuine-unparent');
      await ctx.step(0.1);
      const unparented = await ctx.drainDirty();
      expect(unparented.find((e) => e.name === 'GenuineBlur')?.parentId)
        .toBeNull();
      applyDirtyToScene(built.scene, built.objectsById, unparented);
      resolved = post.resolve();
      expect(resolved.blur).toBeNull();
      expect(resolved.selectedIds).toEqual({});
      await ctx.run(
        '__genuineBlur.Parent = game:GetService("Lighting")',
        'genuine-reparent');
      await ctx.step(0.1);
      const reparented = await ctx.drainDirty();
      expect(reparented.find((e) => e.name === 'GenuineBlur')?.parentId)
        .toBe(SYNTHETIC_LIGHTING_ID);
      applyDirtyToScene(built.scene, built.objectsById, reparented);
      expect(post.resolve().blur?.size).toBe(12);
      expect(post.statusOf(genuine!.id)).toBe('selected');
    } finally {
      ctx.destroy();
      disposeScene(built.scene);
    }
  });
});


describe('Tabrakan id authored service:Lighting + Sky/Atmosphere hidup (Dot PR73 loop3)', () => {
  it('suffix sintetis melompati semua id authored; Lighting liar ber-id dasar diabaikan', () => {
    // Hanya fallback-1 yang dipakai authored: id dasar bebas.
    expect(syntheticLightingId([{
      id: 'service:Lighting#synthetic-1', className: 'Folder',
      name: 'Fake', parentId: null,
    }])).toBe(SYNTHETIC_LIGHTING_ID);
    const b = bundle();
    b.instances = b.instances.filter(
      (i) => i.className !== 'Lighting' && !i.className.endsWith('Effect'));
    b.instances.push(
      {
        id: SYNTHETIC_LIGHTING_ID, className: 'Lighting',
        name: 'Lighting', parentId: 'game/workspace',
        properties: { ExposureCompensation: -2, ClockTime: 0 },
      },
      {
        id: 'service:Lighting#synthetic-1', className: 'Folder',
        name: 'Fake2', parentId: 'game/workspace', properties: {},
      },
      {
        id: 'game/workspace/stray-bloom', className: 'BloomEffect',
        name: 'Bloom', parentId: SYNTHETIC_LIGHTING_ID,
        properties: { Intensity: 2, Threshold: 0 },
      });
    expect(canonicalLightingId(b.instances))
      .toBe('service:Lighting#synthetic-2');
    const post = new PostEffects(b.instances);
    expect(post.lightingId).toBe('service:Lighting#synthetic-2');
    expect(post.statusOf('game/workspace/stray-bloom'))
      .toBe('outside-lighting');
    expect(post.resolve().bloom).toBeNull();
    // Dirty Lighting liar ber-id dasar bukan dirty service.
    expect(post.applyDirty(dirty({
      id: SYNTHETIC_LIGHTING_ID, className: 'Lighting',
      name: 'Lighting', parentId: 'game/workspace',
      changed: ['ExposureCompensation'],
      props: { ExposureCompensation: -2 },
    }))).toBe(false);
    expect(post.resolve().exposureCompensation).toBe(0);
    expect(post.applyDirty(dirty({
      id: post.lightingId, className: 'Lighting',
      name: 'Lighting', parentId: 'game',
      changed: ['ExposureCompensation'],
      props: { ExposureCompensation: 0.5 },
    }))).toBe(true);
    expect(post.resolve().exposureCompensation).toBeCloseTo(0.5, 12);
  });

  it('E2E Luau: anak Folder service:Lighting vs anak GetService sungguhan', async () => {
    const b = bundle();
    b.instances = b.instances.filter(
      (i) => i.className !== 'Lighting' && !i.className.endsWith('Effect'));
    b.instances.push(
      {
        id: SYNTHETIC_LIGHTING_ID, className: 'Folder', name: 'Fake',
        parentId: 'game/workspace', properties: {},
      },
      {
        id: 'service:Lighting#synthetic-1', className: 'Folder',
        name: 'Fake2', parentId: 'game/workspace', properties: {},
      },
      {
        id: 'game/workspace/fake-bloom', className: 'BloomEffect',
        name: 'FakeBloom', parentId: SYNTHETIC_LIGHTING_ID,
        properties: { Intensity: 1, Threshold: 0 },
      },
      {
        id: 'game/workspace/fake-sky', className: 'Sky',
        name: 'FakeSky', parentId: SYNTHETIC_LIGHTING_ID,
        properties: { SunAngularSize: 5 },
      },
      {
        id: 'game/workspace/fake-atm', className: 'Atmosphere',
        name: 'FakeAtm', parentId: SYNTHETIC_LIGHTING_ID,
        properties: { Density: 0.1, Haze: 0 },
      },
      {
        id: 'game/workspace/script', className: 'Script',
        name: 'Script', parentId: 'game/workspace', properties: {},
      });
    b.scripts = [{
      instanceId: 'game/workspace/script', runContext: 'server',
      source: `
        local fake = workspace:WaitForChild("Fake")
        local fakeBloom = fake:WaitForChild("FakeBloom")
        local fakeSky = fake:WaitForChild("FakeSky")
        local fakeAtm = fake:WaitForChild("FakeAtm")
        local lighting = game:GetService("Lighting")
        record("parents", fake.ClassName, lighting.ClassName,
          fake == lighting, fakeBloom.Parent == fake,
          fakeBloom.Parent == lighting)
        fakeBloom.Intensity = 2
        fakeSky.SunAngularSize = 6
        fakeAtm.Density = 0.2
        local genuine = Instance.new("BlurEffect")
        genuine.Name = "GenuineBlur"
        genuine.Size = 12
        genuine.Parent = lighting
        local genuineSky = Instance.new("Sky")
        genuineSky.Name = "GenuineSky"
        genuineSky.SunAngularSize = 33
        genuineSky.Parent = lighting
        local genuineAtm = Instance.new("Atmosphere")
        genuineAtm.Name = "GenuineAtm"
        genuineAtm.Density = 0.9
        genuineAtm.Haze = 2
        genuineAtm.Parent = lighting
        lighting.ExposureCompensation = 0.75
        __fake = fake
        __fakeBloom = fakeBloom
        __genuineBlur = genuine
        __genuineSky = genuineSky
        __genuineAtm = genuineAtm
      `,
    }];
    const built = buildScene(b, { qualityTier: 'desktop' });
    await built.ready;
    const post = built.scene.userData.postEffects as PostEffects;
    const selection = built.scene.userData
      .skyAtmosphereSelection as SkyAtmosphereSelection;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    // Renderer dan Luau sepakat id fallback yang sama.
    expect(post.lightingId).toBe('service:Lighting#synthetic-2');
    expect(selection.lightingId).toBe(post.lightingId);
    expect(selection.resolve().skyId).toBeNull();
    expect(selection.resolve().atmosphereId).toBeNull();
    expect(env.config.atmosphere.density).toBe(0);
    const records: unknown[][] = [];
    const ctx = await DataModelContext.create(b, 'server', {
      hostFunctions: { record: (...args: unknown[]) => records.push(args) },
    });
    try {
      await ctx.runBundleScripts();
      await ctx.step(0.1);
      expect(records).toContainEqual(
        ['parents', 'Folder', 'Lighting', false, true, false]);
      const entries = await ctx.drainDirty();
      const fakeBloom = entries.find((e) => e.name === 'FakeBloom');
      const genuine = entries.find((e) => e.name === 'GenuineBlur');
      const fakeSky = entries.find((e) => e.name === 'FakeSky');
      const genuineSky = entries.find((e) => e.name === 'GenuineSky');
      const genuineAtm = entries.find((e) => e.name === 'GenuineAtm');
      const lighting = entries.find((e) => e.className === 'Lighting');
      expect(fakeBloom?.parentId).toBe(SYNTHETIC_LIGHTING_ID);
      expect(genuine?.parentId).toBe('service:Lighting#synthetic-2');
      expect(fakeSky?.parentId).toBe(SYNTHETIC_LIGHTING_ID);
      expect(genuineSky?.parentId).toBe('service:Lighting#synthetic-2');
      expect(lighting?.id).toBe('service:Lighting#synthetic-2');
      applyDirtyToScene(built.scene, built.objectsById, entries);
      // Anak Folder tidak terpilih walau dirty prop; anak
      // GetService terpilih untuk post + Sky + Atmosphere.
      expect(post.resolve().bloom).toBeNull();
      expect(post.statusOf(fakeBloom!.id)).toBe('outside-lighting');
      expect(post.resolve().blur?.size).toBe(12);
      expect(post.resolve().exposureCompensation).toBeCloseTo(0.75, 12);
      expect(selection.resolve().skyId).toBe(genuineSky?.id);
      expect(selection.resolve().sky.sunAngularSize).toBe(33);
      expect(selection.resolve().atmosphereId).toBe(genuineAtm?.id);
      expect(env.config.atmosphere.density).toBeCloseTo(0.9, 12);
      expect(env.config.atmosphere.haze).toBeCloseTo(2, 12);

      // Tukar parent sungguhan di Luau: FakeBloom masuk
      // GetService (terpilih), GenuineBlur masuk Folder (mati).
      await ctx.run(
        '__fakeBloom.Parent = game:GetService("Lighting")\n'
        + '__genuineBlur.Parent = __fake',
        'swap-parents');
      await ctx.step(0.1);
      const swapped = await ctx.drainDirty();
      expect(swapped.find((e) => e.name === 'FakeBloom')?.parentId)
        .toBe('service:Lighting#synthetic-2');
      expect(swapped.find((e) => e.name === 'GenuineBlur')?.parentId)
        .toBe(SYNTHETIC_LIGHTING_ID);
      applyDirtyToScene(built.scene, built.objectsById, swapped);
      expect(post.resolve().bloom?.intensity).toBeCloseTo(2, 12);
      expect(post.resolve().blur).toBeNull();

      // Sky terpilih unparent + Atmosphere terpilih destroy:
      // kembali default/netral, bukan props lama tertinggal.
      await ctx.run(
        '__genuineSky.Parent = nil\n__genuineAtm:Destroy()',
        'clear-sky-atm');
      await ctx.step(0.1);
      applyDirtyToScene(
        built.scene, built.objectsById, await ctx.drainDirty());
      expect(selection.resolve().skyId).toBeNull();
      expect(selection.resolve().sky.sunAngularSize).toBe(21);
      expect(selection.resolve().atmosphereId).toBeNull();
      expect(env.config.atmosphere.density).toBe(0);
      expect(env.config.atmosphere.haze).toBe(0);
    } finally {
      ctx.destroy();
      disposeScene(built.scene);
    }
  });

  it('Sky/Atmosphere hidup: duplikat/liar diabaikan, promosi + reset', async () => {
    const b = bundle();
    b.instances.push(
      {
        id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
        parentId: 'game/lighting',
        properties: { SunAngularSize: 30, StarCount: 100 },
      },
      {
        id: 'game/lighting/sky2', className: 'Sky', name: 'Sky2',
        parentId: 'game/lighting',
        properties: { SunAngularSize: 10 },
      },
      {
        id: 'game/workspace/sky-stray', className: 'Sky',
        name: 'SkyStray', parentId: 'game/workspace',
        properties: { SunAngularSize: 5 },
      },
      {
        id: 'game/lighting/atm', className: 'Atmosphere',
        name: 'Atmosphere', parentId: 'game/lighting',
        properties: { Density: 0.35, Haze: 1.2 },
      },
      {
        id: 'game/lighting/atm2', className: 'Atmosphere',
        name: 'Atmosphere2', parentId: 'game/lighting',
        properties: { Density: 0.8, Haze: 3 },
      },
      {
        id: 'game/workspace/atm-stray', className: 'Atmosphere',
        name: 'AtmStray', parentId: 'game/workspace',
        properties: { Density: 1, Haze: 10 },
      });
    const built = buildScene(b, { qualityTier: 'desktop' });
    await built.ready;
    const selection = built.scene.userData
      .skyAtmosphereSelection as SkyAtmosphereSelection;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    expect(selection.resolve().skyId).toBe('game/lighting/sky');
    expect(selection.resolve().atmosphereId).toBe('game/lighting/atm');
    expect(env.config.atmosphere.density).toBeCloseTo(0.35, 12);

    // Dirty duplikat + liar dilacak tapi tidak diterapkan.
    expect(patch(
      dirty({
        id: 'game/lighting/sky2', className: 'Sky', name: 'Sky2',
        changed: ['SunAngularSize'], props: { SunAngularSize: 12 },
      }),
      dirty({
        id: 'game/workspace/sky-stray', className: 'Sky',
        name: 'SkyStray', parentId: 'game/workspace',
        changed: ['SunAngularSize'], props: { SunAngularSize: 7 },
      }),
      dirty({
        id: 'game/lighting/atm2', className: 'Atmosphere',
        name: 'Atmosphere2', changed: ['Density'],
        props: { Density: 0.85 },
      }),
      dirty({
        id: 'game/workspace/atm-stray', className: 'Atmosphere',
        name: 'AtmStray', parentId: 'game/workspace',
        changed: ['Density'], props: { Density: 1 },
      }),
    )).toBe(0);
    expect(selection.resolve().sky.sunAngularSize).toBe(30);
    expect(env.config.atmosphere.density).toBeCloseTo(0.35, 12);
    expect(env.config.atmosphere.haze).toBeCloseTo(1.2, 12);

    // Dirty pemenang: merge per-property (Haze basi diabaikan).
    expect(patch(
      dirty({
        id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
        changed: ['SunAngularSize'], props: { SunAngularSize: 31 },
      }),
      dirty({
        id: 'game/lighting/atm', className: 'Atmosphere',
        name: 'Atmosphere', changed: ['Density'],
        props: { Density: 0.4, Haze: 99 },
      }),
    )).toBe(2);
    expect(selection.resolve().sky.sunAngularSize).toBe(31);
    expect(env.config.atmosphere.density).toBeCloseTo(0.4, 12);
    expect(env.config.atmosphere.haze).toBeCloseTo(1.2, 12);

    // Destroy pemenang Sky mempromosikan duplikat dengan
    // props terakhirnya; reparent keluar reset ke default;
    // Sky liar yang masuk Lighting menjadi terpilih.
    expect(patch(dirty({
      id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
      destroyed: true, changed: ['Destroyed'],
    }))).toBe(1);
    expect(selection.resolve().skyId).toBe('game/lighting/sky2');
    expect(selection.resolve().sky.sunAngularSize).toBe(12);
    expect(patch(dirty({
      id: 'game/lighting/sky2', className: 'Sky', name: 'Sky2',
      parentId: 'game/workspace', changed: ['Parent'], props: {},
    }))).toBe(1);
    expect(selection.resolve().skyId).toBeNull();
    expect(selection.resolve().sky.sunAngularSize).toBe(21);
    expect(patch(dirty({
      id: 'game/workspace/sky-stray', className: 'Sky',
      name: 'SkyStray', parentId: 'game/lighting',
      changed: ['Parent'], props: {},
    }))).toBe(1);
    expect(selection.resolve().skyId).toBe('game/workspace/sky-stray');
    expect(selection.resolve().sky.sunAngularSize).toBe(7);

    // Destroy Atmosphere berurutan: promosi lalu netral persis.
    expect(patch(dirty({
      id: 'game/lighting/atm', className: 'Atmosphere',
      name: 'Atmosphere', destroyed: true, changed: ['Destroyed'],
    }))).toBe(1);
    expect(selection.resolve().atmosphereId).toBe('game/lighting/atm2');
    expect(env.config.atmosphere.density).toBeCloseTo(0.85, 12);
    expect(env.config.atmosphere.haze).toBeCloseTo(3, 12);
    expect(patch(dirty({
      id: 'game/lighting/atm2', className: 'Atmosphere',
      name: 'Atmosphere2', destroyed: true, changed: ['Destroyed'],
    }))).toBe(1);
    expect(selection.resolve().atmosphereId).toBeNull();
    expect(env.config.atmosphere.density).toBe(0);
    expect(env.config.atmosphere.fogFarCap).toBe(Infinity);

    // Runtime baru di luar Lighting diabaikan sampai masuk.
    expect(patch(dirty({
      id: 'runtime-atm', className: 'Atmosphere', name: 'Atmosphere',
      parentId: 'game/workspace', changed: ['Parent'],
      props: { Density: 1, Haze: 5 },
    }))).toBe(0);
    expect(env.config.atmosphere.density).toBe(0);
    // Reparent saja: snapshot basi Density 0,6 tidak menimpa
    // nilai terlacak 1 (merge per-property).
    expect(patch(dirty({
      id: 'runtime-atm', className: 'Atmosphere', name: 'Atmosphere',
      parentId: 'game/lighting', changed: ['Parent'],
      props: { Density: 0.6, Haze: 5 },
    }))).toBe(1);
    expect(selection.resolve().atmosphereId).toBe('runtime-atm');
    expect(env.config.atmosphere.density).toBeCloseTo(1, 12);
    expect(patch(dirty({
      id: 'runtime-atm', className: 'Atmosphere', name: 'Atmosphere',
      parentId: 'game/lighting', changed: ['Density'],
      props: { Density: 0.6 },
    }))).toBe(1);
    expect(env.config.atmosphere.density).toBeCloseTo(0.6, 12);
    disposeScene(built.scene);
  });
});

describe('Sky/Atmosphere identity + recreate (issue #68)', () => {
  it('dirty kelas lain ber-id sama tidak menghapus/mengubah pemenang', async () => {
    const b = bundle();
    b.instances.push(
      {
        id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
        parentId: 'game/lighting', properties: { SunAngularSize: 30 },
      },
      {
        id: 'game/lighting/atm', className: 'Atmosphere',
        name: 'Atmosphere', parentId: 'game/lighting',
        properties: { Density: 0.35, Haze: 1.2 },
      });
    const built = buildScene(b, { qualityTier: 'desktop' });
    await built.ready;
    const selection = built.scene.userData
      .skyAtmosphereSelection as SkyAtmosphereSelection;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    // Atmosphere "destroyed" yang meminjam id Sky terpilih:
    // identitas tidak cocok, Sky tidak boleh ikut terhapus.
    expect(patch(dirty({
      id: 'game/lighting/sky', className: 'Atmosphere',
      name: 'Atmosphere', destroyed: true, changed: ['Destroyed'],
    }))).toBe(0);
    expect(selection.resolve().skyId).toBe('game/lighting/sky');
    expect(selection.resolve().sky.sunAngularSize).toBe(30);
    // Sky prop yang meminjam id Atmosphere terpilih: ditolak,
    // density/haze aktif tidak berubah.
    expect(patch(dirty({
      id: 'game/lighting/atm', className: 'Sky', name: 'Sky',
      changed: ['SunAngularSize'], props: { SunAngularSize: 5 },
    }))).toBe(0);
    expect(selection.resolve().atmosphereId).toBe('game/lighting/atm');
    expect(env.config.atmosphere.density).toBeCloseTo(0.35, 12);
    disposeScene(built.scene);
  });

  it('destroy lalu recreate id sama: default, bukan warisan authored lama', async () => {
    const b = bundle();
    b.instances.push(
      {
        id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
        parentId: 'game/lighting',
        properties: {
          SunAngularSize: 44, MoonAngularSize: 40,
          CelestialBodiesShown: false, StarCount: 7,
        },
      },
      {
        id: 'game/lighting/atm', className: 'Atmosphere',
        name: 'Atmosphere', parentId: 'game/lighting',
        properties: { Density: 0.9, Haze: 9, Glare: 9, Offset: 0.5 },
      });
    const built = buildScene(b, { qualityTier: 'desktop' });
    await built.ready;
    const selection = built.scene.userData
      .skyAtmosphereSelection as SkyAtmosphereSelection;
    const env = built.scene.userData.skyEnvironment as SkyEnvironment;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    expect(patch(
      dirty({
        id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
        destroyed: true, changed: ['Destroyed'],
      }),
      dirty({
        id: 'game/lighting/atm', className: 'Atmosphere',
        name: 'Atmosphere', destroyed: true, changed: ['Destroyed'],
      }),
    )).toBe(2);
    expect(selection.resolve().skyId).toBeNull();
    expect(env.config.atmosphere.density).toBe(0);
    // Instance.new default di id yang sama, snapshot hanya
    // membawa sebagian prop: sisanya default class, bukan
    // nilai authored lama (merge per-key tidak mewarisi).
    expect(patch(
      dirty({
        id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
        changed: ['Parent'], props: {},
      }),
      dirty({
        id: 'game/lighting/atm', className: 'Atmosphere',
        name: 'Atmosphere', changed: ['Parent'], props: {},
      }),
    )).toBe(2);
    const resolved = selection.resolve();
    expect(resolved.sky.sunAngularSize).toBe(21);
    expect(resolved.sky.moonAngularSize).toBe(11);
    expect(resolved.sky.celestialBodiesShown).toBe(true);
    expect(resolved.sky.starCount).toBe(3000);
    expect(resolved.atmosphere?.density).toBeCloseTo(0.395, 12);
    expect(resolved.atmosphere?.haze).toBe(0);
    expect(resolved.atmosphere?.glare).toBe(0);
    expect(resolved.atmosphere?.offset).toBe(0);
    disposeScene(built.scene);
  });
});

describe('Dirty runtime registry', () => {
  it('merge per-property: snapshot basi tidak menimpa nilai baru', () => {
    const post = new PostEffects(bundle().instances);
    expect(post.applyDirty(dirty({
      id: 'game/lighting/bloom', changed: ['Intensity'],
      props: { Intensity: 1.5, Threshold: 0 },
    }))).toBe(true);
    // Threshold basi (0) tidak ikut karena changed hanya Intensity.
    expect(post.resolve().bloom?.intensity).toBeCloseTo(1.5, 12);
    expect(post.resolve().bloom?.threshold).toBeCloseTo(1.05, 12);
    // Entry tanpa perubahan nyata tidak menaikkan versi.
    const version = post.version;
    expect(post.applyDirty(dirty({
      id: 'game/lighting/bloom', changed: ['Intensity'],
      props: { Intensity: 1.5 },
    }))).toBe(false);
    expect(post.version).toBe(version);
  });

  it('Enabled mati mempromosikan duplikat; Parent keluar mematikan', () => {
    const b = bundle();
    b.instances.push({
      id: 'game/lighting/bloom-2', className: 'BloomEffect',
      name: 'Bloom2', parentId: 'game/lighting',
      properties: { Intensity: 0.2 },
    });
    const post = new PostEffects(b.instances);
    post.applyDirty(dirty({
      id: 'game/lighting/bloom', changed: ['Enabled'],
      props: { Enabled: false },
    }));
    expect(post.resolve().bloom?.intensity).toBeCloseTo(0.2, 12);
    expect(post.resolve().selectedIds.BloomEffect)
      .toBe('game/lighting/bloom-2');
    post.applyDirty(dirty({
      id: 'game/lighting/bloom-2', parentId: 'game/workspace',
      changed: ['Parent'], props: {},
    }));
    expect(post.resolve().bloom).toBeNull();
    post.applyDirty(dirty({
      id: 'game/lighting/bloom-2', parentId: 'game/lighting',
      changed: ['Parent'], props: {},
    }));
    expect(post.resolve().bloom?.intensity).toBeCloseTo(0.2, 12);
  });

  it('Instance.new runtime di-seed snapshot penuh; Destroy melepas', () => {
    const post = new PostEffects(bundle().instances);
    // Blur fixture disabled; efek baru Blur enabled menang seleksi.
    post.applyDirty(dirty({
      id: 'runtime-blur', className: 'BlurEffect', name: 'Blur',
      changed: ['Parent'],
      props: { Enabled: true, EffectSize: 12 },
    }));
    expect(post.resolve().blur?.size).toBe(12);
    post.applyDirty(dirty({
      id: 'runtime-blur', className: 'BlurEffect', destroyed: true,
    }));
    expect(post.resolve().blur).toBeNull();
  });

  it('ExposureCompensation dirty Lighting + applyDirtyToScene', async () => {
    const built = buildScene(bundle(), { qualityTier: 'desktop' });
    await built.ready;
    const applied = applyDirtyToScene(built.scene, built.objectsById, [
      dirty({
        id: 'game/lighting', className: 'Lighting', name: 'Lighting',
        parentId: 'game', changed: ['ExposureCompensation'],
        props: { ExposureCompensation: -0.5 },
      }),
      dirty({
        id: 'game/lighting/bloom', changed: ['Threshold'],
        props: { Threshold: 0.5 },
      }),
    ]);
    expect(applied).toBe(2);
    const post = built.scene.userData.postEffects as PostEffects;
    expect(post.resolve().exposureCompensation).toBeCloseTo(-0.5, 12);
    expect(post.resolve().bloom?.threshold).toBeCloseTo(0.5, 12);
    disposeScene(built.scene);
  });
});

describe('PostPipeline tier/dispose/resize', () => {
  const mockRenderer = () => ({
    setRenderTarget: vi.fn(),
    render: vi.fn(),
  });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 2000);
  camera.position.set(0, 5, 20);
  camera.lookAt(0, 4, -10);
  const resolved = () => new PostEffects(bundle().instances).resolve();

  it('low: satu pass langsung, nol target dialokasikan', () => {
    const pipeline = new PostPipeline();
    pipeline.setSize(960, 640);
    const renderer = mockRenderer();
    const stats = pipeline.render(
      renderer as never, scene, camera, 'low', resolved(), 0, null);
    expect(stats.active).toBe(false);
    expect(stats.passes).toBe(1);
    expect(stats.targets).toBe(0);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.setRenderTarget).toHaveBeenCalledWith(null);
    pipeline.dispose();
  });

  it('standard: composite 2 pass 1 target, tanpa bloom/depth', () => {
    const pipeline = new PostPipeline();
    pipeline.setSize(960, 640);
    const renderer = mockRenderer();
    const stats = pipeline.render(
      renderer as never, scene, camera, 'standard', resolved(), 0, null);
    expect(stats.active).toBe(true);
    expect(stats.passes).toBe(2);
    expect(stats.targets).toBe(1);
    expect(stats.bloom).toBe(false);
    expect(stats.depth).toBe(false);
    expect(stats.effects).toContain('ColorCorrectionEffect');
    expect(stats.effects).toContain('FXAA');
    expect(stats.effects).not.toContain('BloomEffect');
    pipeline.dispose();
  });

  it('desktop: bloom chain + depth; turun tier melepas target', () => {
    const pipeline = new PostPipeline();
    pipeline.setSize(960, 640);
    const renderer = mockRenderer();
    const sun = new THREE.Vector3(0.2, 0.5, -1).normalize();
    let stats = pipeline.render(
      renderer as never, scene, camera, 'desktop', resolved(), 0, sun);
    // scene + bright + blurH + blurV + composite.
    expect(stats.passes).toBe(5);
    expect(stats.targets).toBe(3);
    expect(stats.bloom).toBe(true);
    expect(stats.depth).toBe(true);
    expect(stats.effects).toContain('BloomEffect');
    expect(stats.effects).toContain('DepthOfFieldEffect');
    expect(stats.effects).toContain('SunRaysEffect');
    // Resize mengikuti ukuran baru tanpa target baru.
    pipeline.setSize(480, 320);
    stats = pipeline.render(
      renderer as never, scene, camera, 'desktop', resolved(), 0, sun);
    expect(stats.width).toBe(480);
    expect(stats.height).toBe(320);
    expect(stats.targets).toBe(3);
    // Turun ke standard melepas bloom+depth; low melepas semua.
    pipeline.setTier('standard');
    expect(pipeline.stats().targets).toBe(1);
    expect(pipeline.stats().bloom).toBe(false);
    expect(pipeline.stats().depth).toBe(false);
    pipeline.setTier('low');
    expect(pipeline.stats().targets).toBe(0);
    pipeline.dispose();
  });

  it('bloom mati di desktop melepas target bloom', () => {
    const pipeline = new PostPipeline();
    pipeline.setSize(640, 480);
    const renderer = mockRenderer();
    pipeline.render(
      renderer as never, scene, camera, 'desktop', resolved(), 0, null);
    expect(pipeline.stats().targets).toBe(3);
    const off = resolved();
    off.bloom = { intensity: 0, size: 36, threshold: 1.05 };
    const stats = pipeline.render(
      renderer as never, scene, camera, 'desktop', off, 1, null);
    expect(stats.passes).toBe(2);
    expect(stats.bloom).toBe(false);
    expect(stats.targets).toBe(1);
    pipeline.dispose();
  });

  it('DOF mati melepas depth; fallback byte tanpa float RT', () => {
    const pipeline = new PostPipeline({ hdr: false });
    pipeline.setSize(640, 480);
    const renderer = mockRenderer();
    let stats = pipeline.render(
      renderer as never, scene, camera, 'desktop', resolved(), 0, null);
    expect(stats.hdr).toBe(false);
    expect(stats.depth).toBe(true);
    const off = resolved();
    off.depthOfField = null;
    stats = pipeline.render(
      renderer as never, scene, camera, 'desktop', off, 1, null);
    expect(stats.depth).toBe(false);
    expect(stats.effects).not.toContain('DepthOfFieldEffect');
    pipeline.dispose();
  });

  it('dispose idempoten; render sesudah dispose error', () => {
    const pipeline = new PostPipeline();
    pipeline.setSize(320, 240);
    const renderer = mockRenderer();
    pipeline.render(
      renderer as never, scene, camera, 'standard', resolved(), 0, null);
    pipeline.dispose();
    pipeline.dispose();
    expect(pipeline.stats().targets).toBe(0);
    expect(() => pipeline.render(
      renderer as never, scene, camera, 'standard', resolved(), 0, null),
    ).toThrow(/dispose/);
  });
});

describe('Capture modes deterministik', () => {
  it('post default on semua mode; post=0 eksplisit; override per shot', () => {
    for (const mode of ['clean-geometry', 'clean-labels', 'gameplay-hud']) {
      const layers = captureLayers(
        parseCaptureOptions(new URLSearchParams(`mode=${mode}`)), true);
      expect(layers.post).toBe(true);
    }
    const off = captureLayers(
      parseCaptureOptions(new URLSearchParams('post=0')), true);
    expect(off.post).toBe(false);
    // Override shot menang; shot berikutnya kembali ke URL (tidak
    // bocor dari warm shot sebelumnya).
    const base = parseCaptureOptions(new URLSearchParams(''));
    expect(captureLayers(mergeCaptureOptions(base, { post: false }), true).post)
      .toBe(false);
    expect(captureLayers(mergeCaptureOptions(base, {}), true).post).toBe(true);
    expect(() => parseCaptureOptions(new URLSearchParams('post=2')))
      .toThrow(/post/);
    expect(() => parseCaptureOptions(new URLSearchParams('post=0&post=1')))
      .toThrow(/duplikat/);
  });
});

describe('Exporter/DataModel/save-back props', () => {
  it('save-back: props efek ke Rojo + default warning vs korupsi', () => {
    const { files } = bundleToRojoProject(bundle());
    const lighting = JSON.parse(files.get('src/lighting.model.json')!);
    const child = (cls: string) => lighting.Children.find(
      (c: { ClassName: string }) => c.ClassName === cls);
    expect(child('BloomEffect').Properties.Threshold).toBe(1.05);
    expect(child('BloomEffect').Properties.Intensity).toBe(1.1);
    expect(child('BlurEffect').Properties.Enabled).toBe(false);
    expect(child('ColorCorrectionEffect').Properties.Saturation).toBe(0.18);
    expect(child('ColorCorrectionEffect').Properties.TintColor)
      .toEqual([1, 245 / 255, 230 / 255]);
    expect(child('DepthOfFieldEffect').Properties.FocusDistance).toBe(30);
    expect(child('SunRaysEffect').Properties.Spread).toBe(1.2);
    expect(lighting.Properties.ExposureCompensation).toBe(0.3);
    // Reimpor tanpa prop default = warning, bukan korupsi.
    const reimported = bundle();
    delete reimported.instances.find(
      (i) => i.className === 'SunRaysEffect')!.properties!.Intensity;
    // Intensity fixture 0,3 bukan default 0,25: itu korupsi.
    expect(compareBundles(bundle(), reimported).errors.length)
      .toBeGreaterThan(0);
    const withDefault = bundle();
    withDefault.instances.find(
      (i) => i.className === 'SunRaysEffect')!.properties!.Intensity = 0.25;
    const missingDefault = structuredClone(withDefault);
    delete missingDefault.instances.find(
      (i) => i.className === 'SunRaysEffect')!.properties!.Intensity;
    const result = compareBundles(withDefault, missingDefault);
    expect(result.errors).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  const rojoPath = process.env.ROJO_PATH
    ?? join(homedir(), 'workspace/tools/rojo-lune/rojo');
  const lunePath = process.env.LUNE_PATH
    ?? join(homedir(), 'workspace/tools/rojo-lune/lune');
  it.skipIf(!existsSync(rojoPath) || !existsSync(lunePath))(
    'bundle post typed -> .rbxl -> reimpor Lune tanpa error inti',
    async () => {
      const { bytes, report } = await exportBundle(bundle(), {
        format: 'rbxl', rojoPath, lunePath,
      });
      expect(report.errors).toEqual([]);
      expect(report.instances).toBe(16);
      expect(bytes.length).toBeGreaterThan(0);
    }, 60_000);

  it('DataModel: props hidup, IsA PostEffect, dirty EffectSize/TintColor', async () => {
    const b = bundle();
    b.scripts = [{
      instanceId: 'game/workspace/script', runContext: 'server',
      source: `
        local lighting = game:GetService("Lighting")
        local bloom = lighting:WaitForChild("Bloom")
        local cc = lighting:WaitForChild("ColorCorrection")
        record("bloom", bloom.Intensity, bloom.Size, bloom.Threshold,
          bloom.Enabled, bloom:IsA("PostEffect"))
        record("cc", cc.Saturation, cc.TintColor)
        record("exposure", lighting.ExposureCompensation)
        local fresh = Instance.new("DepthOfFieldEffect")
        record("fresh", fresh.FarIntensity, fresh.InFocusRadius,
          fresh.Enabled, fresh:IsA("PostEffect"))
        bloom.Intensity = 1.4
        bloom.Size = 40
        cc.TintColor = Color3.new(1, 0.5, 0.5)
        lighting.ExposureCompensation = -0.25
        local blur = Instance.new("BlurEffect")
        blur.Size = 10
        blur.Parent = lighting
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
      expect(records).toContainEqual(['bloom', 1.1, 36, 1.05, true, true]);
      expect(records).toContainEqual(['exposure', 0.3]);
      expect(records).toContainEqual(['fresh', 0.75, 10, true, true]);
      const dirtyEntries = await ctx.drainDirty();
      const bloom = dirtyEntries.find((e) => e.className === 'BloomEffect');
      expect(bloom?.props.Intensity).toBeCloseTo(1.4, 10);
      expect(bloom?.props.EffectSize).toBe(40);
      expect(bloom?.changed).toContain('Size');
      const cc = dirtyEntries.find(
        (e) => e.className === 'ColorCorrectionEffect');
      expect(cc?.props.TintColor).toEqual([1, 0.5, 0.5]);
      const lighting = dirtyEntries.find((e) => e.className === 'Lighting');
      expect(lighting?.props.ExposureCompensation).toBeCloseTo(-0.25, 10);
      const blur = dirtyEntries.find((e) => e.className === 'BlurEffect'
        && e.props.EffectSize === 10);
      expect(blur?.parentId).toBe('game/lighting');
    } finally {
      ctx.destroy();
    }
  });
});
