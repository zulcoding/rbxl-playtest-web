import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { CharacterController } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  applyDirtyToScene, applyShadowTier, buildScene, disposeScene,
  type BuildOptions,
} from '../src/render/scene';
import { EFFECT_CAPS, type Effects } from '../src/render/effects';
import { StudioEditModel } from '../src/studio/editModel';
import particlesBeamsFixture from './fixtures/particles-beams-bundle.json';

type XYZ = [number, number, number];
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const WS = 'ws';
const node = (
  id: string, className: string, parentId: string | null,
  properties?: BundleInstance['properties'],
): BundleInstance => ({
  id, name: id, className, parentId, ...(properties ? { properties } : {}),
});
const cf = (position: XYZ, rotation = IDENTITY) => ({ position, rotation });
const part = (id: string, parentId = WS, position: XYZ = [0, 0, 0], size: XYZ = [4, 4, 4]) =>
  node(id, 'Part', parentId, {
    CFrame: { $type: 'CFrame', value: cf(position) },
    Size: { $type: 'Vector3', value: size },
  });
const attachment = (id: string, parentId: string, position: XYZ) =>
  node(id, 'Attachment', parentId, {
    CFrame: { $type: 'CFrame', value: cf(position) },
  });
const ref = (value: string | null) => ({ $type: 'Ref', value });
const colorSeq = (stops: [number, XYZ][]) => ({
  $type: 'ColorSequence', value: stops,
});
const numberSeq = (stops: [number, number][]) => ({
  $type: 'NumberSequence',
  value: stops.map(([time, value]) => [time, value, 0]),
});
const bundle = (...instances: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1,
  meta: { gameName: 'Efek', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
  instances: [
    node('game', 'DataModel', null), node(WS, 'Workspace', 'game'),
    node('storage', 'ServerStorage', 'game'), ...instances,
  ],
  scripts: [], assets: [],
} as unknown as PlaytestBundle);
const dirty = (
  id: string, className: string, parentId: string | null,
  props: DirtyEntry['props'], changed: string[], destroyed = false,
): DirtyEntry => ({
  id, name: id, className, parentId, props, changed, destroyed,
  characterPart: false, gui: false,
  inWorkspace: !destroyed, positionChanged: changed.includes('CFrame'),
});
const builtScenes: THREE.Scene[] = [];
function build(input: PlaytestBundle, options?: BuildOptions) {
  const built = buildScene(input, options);
  builtScenes.push(built.scene);
  return {
    ...built,
    apply: (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries),
    effects: built.scene.userData.effects as Effects,
  };
}
afterEach(() => {
  for (const scene of builtScenes.splice(0)) disposeScene(scene);
});
function effectMesh(scene: THREE.Scene, id: string): THREE.Mesh | undefined {
  let found: THREE.Mesh | undefined;
  scene.traverse((obj) => {
    if (obj.name === `effect:${id}`) found = obj as THREE.Mesh;
  });
  return found;
}
const emitterProps = (extra: Record<string, unknown> = {}) => ({
  Enabled: true, Rate: 60,
  Lifetime: { $type: 'NumberRange', value: { min: 1, max: 1 } },
  Speed: { $type: 'NumberRange', value: { min: 5, max: 5 } },
  Color: colorSeq([[0, [1, 0.5, 0]], [1, [1, 0, 0]]]),
  Size: numberSeq([[0, 0.8], [1, 0.2]]),
  Transparency: numberSeq([[0, 0], [1, 1]]),
  ...extra,
});

describe('ParticleEmitter/Beam/Trail bundle (ADR-0049)', () => {
  it('fixture: tiga efek rendered, capture deterministik mengisi partikel', () => {
    const fixture = structuredClone(
      particlesBeamsFixture) as unknown as PlaytestBundle;
    const first = build(fixture);
    const second = build(structuredClone(fixture));
    for (const built of [first, second]) {
      expect(built.report.byClass.ParticleEmitter)
        .toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
      expect(built.report.byClass.Beam)
        .toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
      expect(built.report.byClass.Trail)
        .toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
      expect(built.report.warnings
        .filter((w) => w.code.startsWith('effect-'))).toEqual([]);
      built.effects.advanceCapture(new THREE.PerspectiveCamera());
      // Render capture berikutnya tidak memajukan lagi.
      const stats = built.effects.stats();
      built.effects.advanceCapture(new THREE.PerspectiveCamera());
      expect(built.effects.stats().simTime).toBe(stats.simTime);
      expect(stats.captureAdvanced).toBe(true);
      expect(stats.simTime).toBeCloseTo(1.5, 6);
      expect(stats.particlesAlive).toBeGreaterThan(40);
      expect(stats.activeRibbons).toBeGreaterThanOrEqual(1);
    }
    // RNG seed id: posisi partikel identik antar build.
    const positions = (scene: THREE.Scene) => {
      const mesh = effectMesh(scene, 'game/workspace/pedestal/emitter-mount/sparks')!;
      const attr = mesh.geometry.getAttribute('iPos');
      return Array.from(attr.array.slice(0, 30));
    };
    expect(positions(first.scene)).toEqual(positions(second.scene));
    const beam = effectMesh(first.scene, 'game/workspace/arc-beam')!;
    expect(beam.visible).toBe(true);
    // Kamera capture pindah: geometri FaceCamera segar, sim tidak maju.
    const beamPosBefore = Array.from(
      beam.geometry.getAttribute('position').array.slice(0, 6));
    const movedCamera = new THREE.PerspectiveCamera();
    movedCamera.position.set(40, 20, -30);
    first.effects.advanceCapture(movedCamera);
    expect(first.effects.stats().simTime).toBeCloseTo(1.5, 6);
    expect(Array.from(beam.geometry.getAttribute('position').array.slice(0, 6)))
      .not.toEqual(beamPosBefore);
    // Segmen authored 24 di-clamp cap tier standard 16.
    expect(beam.geometry.drawRange.count)
      .toBe(EFFECT_CAPS.standard.beamSegments * 6);
  });

  it('accounting: tanpa attachment/anchor, texture kustom, flipbook, di luar Workspace', () => {
    const { report } = build(bundle(
      part('p'),
      node('orphan-beam', 'Beam', WS, { Attachment0: ref(null), Attachment1: ref(null) }),
      node('custom-tex', 'ParticleEmitter', 'p',
        emitterProps({ Texture: 'rbxassetid://12345' })),
      node('flipbook', 'ParticleEmitter', 'p', emitterProps({
        FlipbookLayout: {
          $type: 'Enum',
          value: { enum: 'ParticleFlipbookLayout', name: 'Grid4x4' },
        },
      })),
      node('stored', 'ParticleEmitter', 'storage', emitterProps()),
      node('no-anchor', 'ParticleEmitter', WS, emitterProps()),
    ));
    expect(report.byClass.Beam)
      .toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(report.byClass.ParticleEmitter)
      .toEqual({ rendered: 0, fallback: 2, nonRendered: 2 });
    const codes = report.warnings.map((w) => w.code);
    expect(codes).toContain('effect-no-attachment');
    expect(codes).toContain('effect-texture-placeholder');
    expect(codes).toContain('effect-flipbook-unsupported');
    expect(codes).toContain('effect-no-anchor');
    expect(codes).not.toContain('unsupported-class');
  });

  it('cap tier: per-emitter, total, ribbon, segmen; tier naik/turun', () => {
    const many: BundleInstance[] = [part('p', WS, [0, 0, 0], [2, 2, 2])];
    for (let i = 0; i < 8; i++) {
      many.push(node(`e${i}`, 'ParticleEmitter', 'p',
        emitterProps({ Rate: 1000, Lifetime: { $type: 'NumberRange', value: { min: 10, max: 10 } } })));
    }
    const built = build(bundle(...many), { qualityTier: 'low' });
    built.effects.update(0.25);
    built.effects.update(0.25);
    let stats = built.effects.stats();
    expect(stats.particlesAlive)
      .toBeLessThanOrEqual(EFFECT_CAPS.low.particlesTotal);
    expect(stats.particlesAlive).toBeGreaterThan(0);
    const mesh = effectMesh(built.scene, 'e0')!;
    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount)
      .toBeLessThanOrEqual(EFFECT_CAPS.low.particlesPerEmitter);
    applyShadowTier(built.scene, 'desktop');
    built.effects.update(0.25);
    stats = built.effects.stats();
    expect(stats.tier).toBe('desktop');
    expect(stats.particlesAlive).toBeGreaterThan(EFFECT_CAPS.low.particlesTotal);
    applyShadowTier(built.scene, 'low');
    expect(built.effects.stats().particlesAlive)
      .toBeLessThanOrEqual(EFFECT_CAPS.low.particlesTotal);

    // Ribbon cap + segmen cap pada tier low.
    const ribbons: BundleInstance[] = [part('a', WS, [-10, 0, 0]), part('b', WS, [10, 0, 0]),
      attachment('aa', 'a', [0, 2, 0]), attachment('ab', 'b', [0, 2, 0])];
    for (let i = 0; i < EFFECT_CAPS.low.ribbonsActive + 3; i++) {
      ribbons.push(node(`beam${String(i).padStart(2, '0')}`, 'Beam', WS, {
        Enabled: true, Attachment0: ref('aa'), Attachment1: ref('ab'),
        Segments: 100,
      }));
    }
    const ribbonBuild = build(bundle(...ribbons), { qualityTier: 'low' });
    expect(ribbonBuild.effects.stats().activeRibbons)
      .toBe(EFFECT_CAPS.low.ribbonsActive);
    expect(ribbonBuild.report.byClass.Beam!.fallback).toBe(3);
    expect(ribbonBuild.report.warnings.map((w) => w.code))
      .toContain('effect-tier-cap');
    const beamMesh = effectMesh(ribbonBuild.scene, 'beam00')!;
    expect(beamMesh.geometry.drawRange.count)
      .toBe(EFFECT_CAPS.low.beamSegments * 6);
  });

  it('Enabled=false berhenti spawn, partikel hidup menyelesaikan umur; Emit burst', () => {
    const built = build(bundle(part('p'), node('e', 'ParticleEmitter', 'p', emitterProps())));
    built.effects.update(0.25);
    const alive = built.effects.stats().particlesAlive;
    expect(alive).toBeGreaterThan(0);
    built.apply(dirty('e', 'ParticleEmitter', 'p',
      { Effect: { enabled: false, rate: 999 } }, ['Enabled']));
    built.effects.update(0.25);
    expect(built.effects.stats().particlesAlive).toBeLessThanOrEqual(alive);
    built.effects.update(0.25);
    built.effects.update(0.25);
    built.effects.update(0.25);
    expect(built.effects.stats().particlesAlive).toBe(0);
    // Emit burst lewat dirty, walau Enabled=false (semantik Roblox).
    built.apply(dirty('e', 'ParticleEmitter', 'p',
      { Effect: { emitCount: 12 } }, ['Emit']));
    expect(built.effects.stats().particlesAlive).toBe(12);
  });

  it('Beam: geometri endpoint, taper, warna sequence, FaceCamera', () => {
    const built = build(bundle(
      part('a', WS, [-10, 0, 0]), part('b', WS, [10, 0, 0]),
      attachment('aa', 'a', [0, 2, 0]), attachment('ab', 'b', [0, 2, 0]),
      node('beam', 'Beam', WS, {
        Enabled: true, Attachment0: ref('aa'), Attachment1: ref('ab'),
        Width0: 2, Width1: 0.5, Segments: 4, FaceCamera: true,
        Color: colorSeq([[0, [1, 0, 0]], [1, [0, 0, 1]]]),
        Transparency: numberSeq([[0, 0.25], [1, 0.25]]),
      }),
    ));
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 2, 30);
    built.effects.sync(camera);
    const mesh = effectMesh(built.scene, 'beam')!;
    expect(mesh.visible).toBe(true);
    const pos = mesh.geometry.getAttribute('position');
    const color = mesh.geometry.getAttribute('color');
    // Baris pertama di Attachment0 (-10,2,0), lebar 2 vertikal (FaceCamera).
    expect(pos.getX(0)).toBeCloseTo(-10, 5);
    expect(Math.abs(pos.getY(0) - pos.getY(1))).toBeCloseTo(2, 5);
    expect(color.getX(0)).toBeCloseTo(1, 5);
    expect(color.getW(0)).toBeCloseTo(0.75, 5);
    const last = 4 * 2;
    expect(pos.getX(last)).toBeCloseTo(10, 5);
    expect(Math.abs(pos.getY(last) - pos.getY(last + 1))).toBeCloseTo(0.5, 5);
    expect(color.getZ(last)).toBeCloseTo(1, 5);
  });

  it('Trail: riwayat dari gerak dirty, MinLength, kedaluwarsa, WidthScale', () => {
    const built = build(bundle(
      part('mover', WS, [0, 5, 0], [1, 1, 1]),
      attachment('top', 'mover', [0, 1, 0]),
      attachment('bottom', 'mover', [0, -1, 0]),
      node('trail', 'Trail', 'mover', {
        Enabled: true, Attachment0: ref('top'), Attachment1: ref('bottom'),
        Lifetime: 1, MinLength: 0.5,
        Color: colorSeq([[0, [0, 1, 0]], [1, [1, 1, 0]]]),
        Transparency: numberSeq([[0, 0.1], [1, 1]]),
        WidthScale: numberSeq([[0, 1], [1, 0]]),
      }),
    ));
    // Statis: satu titik, tidak digambar (tidak difabrikasi).
    expect(effectMesh(built.scene, 'trail')?.visible ?? false).toBe(false);
    for (let i = 1; i <= 6; i++) {
      built.apply(dirty('mover', 'Part', WS,
        { CFrame: cf([i, 5, 0]) }, ['CFrame']));
    }
    const mesh = effectMesh(built.scene, 'trail')!;
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBeGreaterThan(0);
    // Gerak di bawah MinLength tidak menambah titik.
    const before = mesh.geometry.drawRange.count;
    built.apply(dirty('mover', 'Part', WS,
      { CFrame: cf([6.1, 5, 0]) }, ['CFrame']));
    expect(mesh.geometry.drawRange.count).toBe(before);
    // Kedaluwarsa Lifetime 1 detik simulasi.
    for (let i = 0; i < 5; i++) built.effects.update(0.25);
    expect(mesh.visible).toBe(false);
  });

  it('dirty lifecycle: segar, merge per-key basi, reparent, attachment hilang/kembali, destroy', () => {
    const built = build(bundle(
      part('p', WS, [0, 0, 0]), part('q', WS, [20, 0, 0]),
      attachment('aa', 'p', [0, 2, 0]), attachment('ab', 'q', [0, 2, 0]),
    ));
    // Beam segar dari dirty snapshot penuh.
    built.apply(dirty('beam', 'Beam', WS, {
      Effect: {
        enabled: true, attachment0Id: 'aa', attachment1Id: 'ab',
        width0: 1, width1: 1, segments: 4,
        colorSeq: [[0, 1, 0, 0], [1, 0, 0, 1]],
        transparencySeq: [[0, 0, 0], [1, 0, 0]],
      },
    }, ['Parent']));
    expect(effectMesh(built.scene, 'beam')!.visible).toBe(true);
    // Snapshot basi: hanya Width0 berubah; warna basi tidak menimpa.
    built.apply(dirty('beam', 'Beam', WS, {
      Effect: {
        width0: 3, colorSeq: [[0, 0, 1, 0], [1, 0, 1, 0]],
      },
    }, ['Width0']));
    const mesh = effectMesh(built.scene, 'beam')!;
    const color = mesh.geometry.getAttribute('color');
    expect(color.getX(0)).toBeCloseTo(1, 5);
    expect(color.getY(0)).toBeCloseTo(0, 5);
    // Ref nil menyembunyikan; ref kembali menghidupkan.
    built.apply(dirty('beam', 'Beam', WS, { Effect: {} }, ['Attachment0']));
    expect(mesh.visible).toBe(false);
    built.apply(dirty('beam', 'Beam', WS,
      { Effect: { attachment0Id: 'aa' } }, ['Attachment0']));
    expect(mesh.visible).toBe(true);
    // Attachment destroy menyembunyikan; attachment baru + ref hidup lagi.
    built.apply(dirty('aa', 'Attachment', 'p', {}, ['Destroyed'], true));
    expect(mesh.visible).toBe(false);
    built.apply(
      dirty('aa2', 'Attachment', 'p', { CFrame: cf([0, 3, 0]) }, ['Parent', 'CFrame']),
      dirty('beam', 'Beam', WS, { Effect: { attachment0Id: 'aa2' } }, ['Attachment0']),
    );
    expect(mesh.visible).toBe(true);
    // Reparent beam keluar Workspace menyembunyikan, kembali tampil.
    built.apply(dirty('beam', 'Beam', 'storage', {}, ['Parent']));
    expect(mesh.visible).toBe(false);
    built.apply(dirty('beam', 'Beam', WS, {}, ['Parent']));
    expect(mesh.visible).toBe(true);
    // Ancestor destroy membuang efek; pindah keluar di batch sama selamat.
    built.apply(dirty('e', 'ParticleEmitter', 'p', {
      Effect: { enabled: true, rate: 60, lifetime: [2, 2], speed: [3, 3] },
    }, ['Parent']));
    built.effects.update(0.25);
    expect(built.effects.stats().particlesAlive).toBeGreaterThan(0);
    built.apply(
      dirty('e', 'ParticleEmitter', 'q', {}, ['Parent']),
      dirty('p', 'Part', WS, {}, ['Destroyed'], true),
    );
    expect(built.effects.stats().emitters).toBe(1);
    built.apply(dirty('q', 'Part', WS, {}, ['Destroyed'], true));
    expect(built.effects.stats().emitters).toBe(0);
    expect(built.effects.stats().particlesAlive).toBe(0);
  });

  it('texture async: generasi basi dibuang, yang terganti/destroy tepat sekali', async () => {
    const input = bundle(
      part('p'),
      node('e', 'ParticleEmitter', 'p',
        emitterProps({ Texture: 'rbxassetid://111' })),
    );
    input.assets = [
      { assetId: 'rbxassetid://111', placeholder: false, localPath: 'assets/a.png' },
      { assetId: 'rbxassetid://222', placeholder: false, localPath: 'assets/b.png' },
    ];
    type Pending = {
      resolve: (texture: THREE.Texture) => void;
      reject: (error: Error) => void;
    };
    const pending = new Map<string, Pending[]>();
    const load = (url: string) => new Promise<THREE.Texture>(
      (resolve, reject) => {
        const list = pending.get(url) ?? [];
        list.push({ resolve, reject });
        pending.set(url, list);
      });
    const built = build(input, { loadDecalImage: load });
    const mesh = effectMesh(built.scene, 'e')!;
    const material = mesh.material as THREE.ShaderMaterial;
    const flush = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };
    const tracked = () => {
      const texture = new THREE.Texture();
      const counter = { disposed: 0 };
      texture.addEventListener('dispose', () => { counter.disposed++; });
      return { texture, counter };
    };
    const setTexture = (texture: string) => built.apply(
      dirty('e', 'ParticleEmitter', 'p', { Effect: { texture } }, ['Texture']));

    // A -> B -> A sebelum ada yang selesai: hanya generasi terakhir
    // yang boleh terpasang, walau texture id generasi pertama sama.
    setTexture('rbxassetid://222');
    setTexture('rbxassetid://111');
    expect(pending.get('assets/a.png')).toHaveLength(2);
    expect(pending.get('assets/b.png')).toHaveLength(1);
    const latestA = tracked();
    pending.get('assets/a.png')![1]!.resolve(latestA.texture);
    await flush();
    expect(material.uniforms.uMap!.value).toBe(latestA.texture);
    const staleA = tracked();
    pending.get('assets/a.png')![0]!.resolve(staleA.texture);
    await flush();
    expect(staleA.counter.disposed).toBe(1);
    expect(latestA.counter.disposed).toBe(0);
    expect(material.uniforms.uMap!.value).toBe(latestA.texture);
    const staleB = tracked();
    pending.get('assets/b.png')![0]!.resolve(staleB.texture);
    await flush();
    expect(staleB.counter.disposed).toBe(1);
    expect(material.uniforms.uMap!.value).toBe(latestA.texture);

    // Texture terpasang yang terganti load baru dibuang tepat sekali.
    setTexture('rbxassetid://222');
    const nextB = tracked();
    pending.get('assets/b.png')![1]!.resolve(nextB.texture);
    await flush();
    expect(material.uniforms.uMap!.value).toBe(nextB.texture);
    expect(latestA.counter.disposed).toBe(1);

    // Ganti ke texture tanpa aset lokal: fallback prosedural bersama
    // terpasang dan texture milik emitter dibuang.
    setTexture('rbxasset://textures/particles/sparkles_main.dds');
    expect(nextB.counter.disposed).toBe(1);
    const procedural = material.uniforms.uMap!.value as THREE.Texture;
    expect(procedural.userData.roplaySharedTexture).toBe(true);

    // Kegagalan generasi basi tidak menurunkan bucket / memasang apa pun.
    setTexture('rbxassetid://111');
    setTexture('rbxassetid://222');
    pending.get('assets/a.png')![2]!.reject(new Error('basi'));
    await flush();
    expect(material.uniforms.uMap!.value).toBe(procedural);
    expect(built.report.warnings.map((w) => w.code))
      .not.toContain('effect-texture-load-failed');

    // Destroy saat load berjalan: hasil terlambat dibuang, bukan bocor.
    built.apply(dirty('e', 'ParticleEmitter', 'p', {}, ['Destroyed'], true));
    const lateB = tracked();
    pending.get('assets/b.png')![2]!.resolve(lateB.texture);
    await flush();
    expect(lateB.counter.disposed).toBe(1);
    expect(latestA.counter.disposed).toBe(1);
    expect(nextB.counter.disposed).toBe(1);
  });

  it('LockedToPart toggle: pos/vel terkonversi dua arah di jangkar terotasi', () => {
    const built = build(bundle(
      part('p', WS, [10, 5, 0], [2, 2, 2]),
      attachment('mount', 'p', [0, 2, 0]),
      node('e', 'ParticleEmitter', 'mount', emitterProps({
        Rate: 0,
        Lifetime: { $type: 'NumberRange', value: { min: 10, max: 10 } },
        Speed: { $type: 'NumberRange', value: { min: 5, max: 5 } },
        LockedToPart: false,
      })),
    ));
    // Rotasi Z 90 derajat: arah Top lokal (0,1,0) menjadi (-1,0,0),
    // attachment di (8,5,0).
    const rotZ90 = [0, -1, 0, 1, 0, 0, 0, 0, 1];
    built.apply(dirty('p', 'Part', WS,
      { CFrame: cf([10, 5, 0], rotZ90) }, ['CFrame']));
    built.apply(dirty('e', 'ParticleEmitter', 'mount',
      { Effect: { emitCount: 1 } }, ['Emit']));
    const mesh = effectMesh(built.scene, 'e')!;
    const pos = () => {
      const attr = mesh.geometry.getAttribute('iPos');
      return [attr.getX(0), attr.getY(0), attr.getZ(0)];
    };
    expect(pos()[0]).toBeCloseTo(8, 5);
    expect(pos()[1]).toBeCloseTo(5, 5);
    built.effects.update(1 / 60);
    expect(pos()[0]).toBeCloseTo(8 - 5 / 60, 5);
    expect(pos()[1]).toBeCloseTo(5, 5);

    // false -> true: posisi dunia tidak melompat.
    built.apply(dirty('e', 'ParticleEmitter', 'mount',
      { Effect: { lockedToPart: true } }, ['LockedToPart']));
    expect(pos()[0]).toBeCloseTo(8 - 5 / 60, 5);
    expect(pos()[1]).toBeCloseTo(5, 5);
    // Jangkar kembali tegak: partikel terkunci mengikuti rotasi,
    // vel lokal (0,5,0) hasil konversi dari vel dunia (-5,0,0).
    built.apply(dirty('p', 'Part', WS,
      { CFrame: cf([10, 5, 0]) }, ['CFrame']));
    expect(pos()[0]).toBeCloseTo(10, 5);
    expect(pos()[1]).toBeCloseTo(7 + 5 / 60, 5);
    built.effects.update(1 / 60);
    expect(pos()[0]).toBeCloseTo(10, 5);
    expect(pos()[1]).toBeCloseTo(7 + 10 / 60, 5);

    // true -> false di jangkar terotasi lagi: tanpa lompatan, lalu
    // vel dunia kembali (-5,0,0).
    built.apply(dirty('p', 'Part', WS,
      { CFrame: cf([10, 5, 0], rotZ90) }, ['CFrame']));
    expect(pos()[0]).toBeCloseTo(8 - 10 / 60, 5);
    expect(pos()[1]).toBeCloseTo(5, 5);
    built.apply(dirty('e', 'ParticleEmitter', 'mount',
      { Effect: { lockedToPart: false } }, ['LockedToPart']));
    expect(pos()[0]).toBeCloseTo(8 - 10 / 60, 5);
    expect(pos()[1]).toBeCloseTo(5, 5);
    built.effects.update(1 / 60);
    expect(pos()[0]).toBeCloseTo(8 - 15 / 60, 5);
    expect(pos()[1]).toBeCloseTo(5, 5);
  });

  it('VelocityInheritance: reattach langsung/hilang/indirect reset sampel kecepatan', () => {
    const inheritProps = () => emitterProps({
      Rate: 0,
      Lifetime: { $type: 'NumberRange', value: { min: 10, max: 10 } },
      Speed: { $type: 'NumberRange', value: { min: 0, max: 0 } },
      VelocityInheritance: 1,
    });
    const particlePos = (scene: THREE.Scene, index = 0) => {
      const attr = effectMesh(scene, 'e')!.geometry.getAttribute('iPos');
      return [attr.getX(index), attr.getY(index), attr.getZ(index)];
    };
    // Sampel kecepatan jangkar lama: part bergerak 1 stud per langkah
    // 1/60, jadi anchorVelocity terwarisi penuh = 60 stud/detik.
    const establishVelocity = (
      built: ReturnType<typeof build>, partId: string, from: XYZ,
    ) => {
      built.effects.update(1 / 60);
      built.apply(dirty(partId, 'Part', WS,
        { CFrame: cf([from[0] + 1, from[1], from[2]]) }, ['CFrame']));
      built.effects.update(1 / 60);
    };

    // Pindah langsung attachment bergerak -> attachment diam jauh,
    // Emit pada batch yang sama: partikel lahir di jangkar baru dan
    // tidak mewarisi kecepatan jangkar lama maupun lompatan posisi.
    const direct = build(bundle(
      part('a', WS, [0, 0, 0]), part('b', WS, [100, 0, 0]),
      part('c', WS, [-100, 0, 0]),
      attachment('aa', 'a', [0, 0, 0]),
      attachment('ab', 'b', [0, 0, 0]),
      attachment('ac', 'c', [0, 0, 0]),
      node('e', 'ParticleEmitter', 'aa', inheritProps()),
    ));
    establishVelocity(direct, 'a', [0, 0, 0]);
    direct.apply(
      dirty('e', 'ParticleEmitter', 'ab', {}, ['Parent']),
      dirty('e', 'ParticleEmitter', 'ab',
        { Effect: { emitCount: 1 } }, ['Emit']),
    );
    expect(direct.effects.stats().particlesAlive).toBe(1);
    expect(particlePos(direct.scene)).toEqual([100, 0, 0]);
    direct.effects.update(1 / 60);
    direct.effects.update(1 / 60);
    expect(particlePos(direct.scene)).toEqual([100, 0, 0]);

    // Jangkar hilang lalu reattach ke part diam lain + Emit batch
    // sama: sampel kecepatan lama tidak boleh hidup lagi.
    establishVelocity(direct, 'b', [100, 0, 0]);
    direct.apply(dirty('e', 'ParticleEmitter', WS, {}, ['Parent']));
    expect(direct.effects.stats().particlesAlive).toBe(0);
    direct.apply(
      dirty('e', 'ParticleEmitter', 'ac', {}, ['Parent']),
      dirty('e', 'ParticleEmitter', 'ac',
        { Effect: { emitCount: 1 } }, ['Emit']),
    );
    expect(particlePos(direct.scene)).toEqual([-100, 0, 0]);
    direct.effects.update(1 / 60);
    expect(particlePos(direct.scene)).toEqual([-100, 0, 0]);

    // Binding berubah indirect: attachment jangkar pindah part,
    // emitter tidak berubah Parent. Emit batch yang sama tetap diam.
    const indirect = build(bundle(
      part('a', WS, [0, 0, 0]), part('b', WS, [100, 0, 0]),
      attachment('mount', 'a', [0, 0, 0]),
      node('e', 'ParticleEmitter', 'mount', inheritProps()),
    ));
    establishVelocity(indirect, 'a', [0, 0, 0]);
    indirect.apply(
      dirty('mount', 'Attachment', 'b', {}, ['Parent']),
      dirty('e', 'ParticleEmitter', 'mount',
        { Effect: { emitCount: 1 } }, ['Emit']),
    );
    expect(particlePos(indirect.scene)).toEqual([100, 0, 0]);
    indirect.effects.update(1 / 60);
    expect(particlePos(indirect.scene)).toEqual([100, 0, 0]);

    // Binding berubah lewat PrimaryPart Model: part akhir berganti
    // walau rantai parent emitter tetap.
    const model = build(bundle(
      part('a', WS, [0, 0, 0], [0, 0, 0]),
      part('b', WS, [100, 0, 0], [0, 0, 0]),
      node('model', 'Model', WS, { PrimaryPart: ref('a') }),
      node('e', 'ParticleEmitter', 'model', inheritProps()),
    ));
    establishVelocity(model, 'a', [0, 0, 0]);
    model.apply(
      dirty('model', 'Model', WS, { PrimaryPartId: 'b' }, ['PrimaryPart']),
      dirty('e', 'ParticleEmitter', 'model',
        { Effect: { emitCount: 1 } }, ['Emit']),
    );
    expect(particlePos(model.scene)).toEqual([100, 0, 0]);
    model.effects.update(1 / 60);
    expect(particlePos(model.scene)).toEqual([100, 0, 0]);
  });

  it('PrimaryPart luar Workspace: emitter/Beam/Trail tanpa jangkar, Emit storage ditolak, kembali reset kecepatan', () => {
    const inheritProps = () => emitterProps({
      Rate: 0,
      Lifetime: { $type: 'NumberRange', value: { min: 10, max: 10 } },
      Speed: { $type: 'NumberRange', value: { min: 0, max: 0 } },
      VelocityInheritance: 1,
    });
    // Authored: Model + attachment + emitter di Workspace, tetapi
    // PrimaryPart yang sama tinggal di ServerStorage. Part akhir
    // jangkar wajib descendant Workspace, jadi accounting
    // nonRendered + warning, dan Emit tidak spawn apa pun.
    const stored = build(bundle(
      part('a', 'storage', [0, 0, 0], [0, 0, 0]),
      part('b', WS, [100, 0, 0], [0, 0, 0]),
      node('model', 'Model', WS, { PrimaryPart: ref('a') }),
      attachment('aa', 'model', [0, 2, 0]),
      attachment('ab', 'b', [0, 2, 0]),
      node('e', 'ParticleEmitter', 'aa', inheritProps()),
      node('beam', 'Beam', WS, {
        Enabled: true, Attachment0: ref('aa'), Attachment1: ref('ab'),
      }),
      node('trail', 'Trail', 'model', {
        Enabled: true, Attachment0: ref('aa'), Attachment1: ref('ab'),
        Lifetime: 10, MinLength: 0.5,
      }),
    ));
    expect(stored.report.byClass.ParticleEmitter)
      .toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(stored.report.byClass.Beam)
      .toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(stored.report.byClass.Trail)
      .toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    const storedCodes = stored.report.warnings.map((w) => w.code);
    expect(storedCodes).toContain('effect-no-anchor');
    expect(storedCodes).toContain('effect-no-attachment');
    stored.apply(dirty('e', 'ParticleEmitter', 'aa',
      { Effect: { emitCount: 3 } }, ['Emit']));
    stored.effects.update(1 / 60);
    expect(stored.effects.stats().particlesAlive).toBe(0);
    expect(stored.effects.stats().activeRibbons).toBe(0);
    expect(effectMesh(stored.scene, 'beam')?.visible ?? false).toBe(false);
    expect(effectMesh(stored.scene, 'trail')?.visible ?? false).toBe(false);

    // Runtime: PrimaryPart yang sama keluar Workspace lalu kembali.
    // Binding rantai+part akhir identik sebelum/sesudah, jadi reset
    // kecepatan hanya terjadi bila masa di storage benar-benar
    // memutus binding (jangkar tidak ter-resolve), bukan sekadar
    // ganti identitas.
    const built = build(bundle(
      part('a', WS, [0, 0, 0], [0, 0, 0]),
      part('b', WS, [100, 0, 0], [0, 0, 0]),
      node('model', 'Model', WS, { PrimaryPart: ref('a') }),
      attachment('aa', 'model', [0, 2, 0]),
      attachment('ab', 'b', [0, 2, 0]),
      node('e', 'ParticleEmitter', 'model', inheritProps()),
      node('beam', 'Beam', WS, {
        Enabled: true, Attachment0: ref('aa'), Attachment1: ref('ab'),
      }),
      node('trail', 'Trail', 'model', {
        Enabled: true, Attachment0: ref('aa'), Attachment1: ref('ab'),
        Lifetime: 10, MinLength: 0.5,
      }),
    ));
    const particlePos = () => {
      const attr = effectMesh(built.scene, 'e')!.geometry.getAttribute('iPos');
      return [attr.getX(0), attr.getY(0), attr.getZ(0)];
    };
    // Sampel kecepatan jangkar: bergerak 1 stud per langkah 1/60
    // (anchorVelocity 60 stud/detik) dan Trail membangun riwayat.
    built.effects.update(1 / 60);
    built.apply(dirty('a', 'Part', WS,
      { CFrame: cf([1, 0, 0]) }, ['CFrame']));
    built.effects.update(1 / 60);
    expect(effectMesh(built.scene, 'beam')!.visible).toBe(true);
    expect(effectMesh(built.scene, 'trail')!.visible).toBe(true);

    // PrimaryPart sama pindah ke storage + Emit batch yang sama:
    // tidak ada spawn di storage, Beam/Trail sembunyi.
    built.apply(
      dirty('a', 'Part', 'storage', {}, ['Parent']),
      dirty('e', 'ParticleEmitter', 'model',
        { Effect: { emitCount: 1 } }, ['Emit']),
    );
    expect(built.effects.stats().particlesAlive).toBe(0);
    expect(effectMesh(built.scene, 'beam')!.visible).toBe(false);
    expect(effectMesh(built.scene, 'trail')!.visible).toBe(false);
    built.effects.update(1 / 60);
    expect(built.effects.stats().particlesAlive).toBe(0);

    // PrimaryPart sama kembali ke Workspace di posisi diam jauh +
    // Emit batch yang sama: partikel lahir di jangkar dan tidak
    // mewarisi kecepatan lama maupun lompatan posisi keluar/masuk.
    built.apply(
      dirty('a', 'Part', WS, { CFrame: cf([50, 0, 0]) },
        ['Parent', 'CFrame']),
      dirty('e', 'ParticleEmitter', 'model',
        { Effect: { emitCount: 1 } }, ['Emit']),
    );
    expect(built.effects.stats().particlesAlive).toBe(1);
    expect(particlePos()).toEqual([50, 0, 0]);
    expect(effectMesh(built.scene, 'beam')!.visible).toBe(true);
    built.effects.update(1 / 60);
    built.effects.update(1 / 60);
    expect(particlePos()).toEqual([50, 0, 0]);
  });

  it('Trail: binding endpoint hilang/berubah mereset strip, teleport binding sama tetap segmen panjang', () => {
    const trailProps = (a0: string, a1: string) => ({
      Enabled: true, Attachment0: ref(a0), Attachment1: ref(a1),
      Lifetime: 10, MinLength: 0.5,
    });
    // Vertex yang benar-benar digambar menurut drawRange (baris
    // kepala dulu): strip lama yang sudah tidak digambar tidak
    // boleh ikut terbaca dari sisa buffer.
    const drawnXs = (scene: THREE.Scene, id = 'trail') => {
      const mesh = effectMesh(scene, id)!;
      const count = mesh.geometry.drawRange.count;
      if (count === 0) return [];
      const rows = count / 6 + 1;
      const pos = mesh.geometry.getAttribute('position');
      return Array.from({ length: rows * 2 }, (_, i) => pos.getX(i));
    };
    const built = build(bundle(
      part('mover', WS, [0, 5, 0], [1, 1, 1]),
      part('other', WS, [100, 5, 0], [1, 1, 1]),
      attachment('top', 'mover', [0, 1, 0]),
      attachment('bottom', 'mover', [0, -1, 0]),
      attachment('top2', 'other', [0, 1, 0]),
      attachment('bottom2', 'other', [0, -1, 0]),
      node('trail', 'Trail', 'mover', trailProps('top', 'bottom')),
    ));
    const mesh = effectMesh(built.scene, 'trail')!;
    const move = (partId: string, x: number) => built.apply(
      dirty(partId, 'Part', WS, { CFrame: cf([x, 5, 0]) }, ['CFrame']));
    move('mover', 1);
    move('mover', 2);
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(12);
    expect(drawnXs(built.scene).every((x) => x >= 0 && x <= 2)).toBe(true);

    // Binding hilang (Ref nil): strip lama dibuang, bukan dibekukan
    // untuk disambung lagi. Jangkar berpindah jauh selama gap.
    built.apply(dirty('trail', 'Trail', 'mover', { Effect: {} }, ['Attachment0']));
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    move('mover', 50);
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    // Reattach binding yang sama sesudah gap: satu titik segar saja,
    // belum ada strip dan tidak ada vertex jembatan ke lokasi lama.
    built.apply(dirty('trail', 'Trail', 'mover',
      { Effect: { attachment0Id: 'top' } }, ['Attachment0']));
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    expect(drawnXs(built.scene)).toEqual([]);
    // Gerak baru membangun strip baru murni di lokasi reattach.
    move('mover', 51);
    move('mover', 52);
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(12);
    const reattached = drawnXs(built.scene);
    expect(reattached.every((x) => x >= 50 && x <= 52)).toBe(true);
    expect(reattached[0]).toBeCloseTo(52, 5);
    expect(reattached[reattached.length - 1]).toBeCloseTo(50, 5);

    // Binding berubah langsung ke pasangan attachment valid lain:
    // strip lama tidak disambung ke endpoint baru.
    built.apply(dirty('trail', 'Trail', 'mover',
      { Effect: { attachment0Id: 'top2', attachment1Id: 'bottom2' } },
      ['Attachment0', 'Attachment1']));
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    move('other', 101);
    move('other', 102);
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(12);
    expect(drawnXs(built.scene).every((x) => x >= 100 && x <= 102)).toBe(true);

    // Teleport sah dengan binding yang sama (tidak pernah invalid):
    // riwayat dipertahankan dan segmen panjang tetap digambar.
    move('other', 200);
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(18);
    const teleported = drawnXs(built.scene);
    expect(teleported[0]).toBeCloseTo(200, 5);
    expect(teleported.some((x) => x <= 102)).toBe(true);

    // Enabled=false lalu gerak lalu Enabled=true: gap yang sama,
    // strip mulai segar di lokasi baru.
    built.apply(dirty('trail', 'Trail', 'mover',
      { Effect: { enabled: false } }, ['Enabled']));
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    move('other', 300);
    built.apply(dirty('trail', 'Trail', 'mover',
      { Effect: { enabled: true } }, ['Enabled']));
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    move('other', 301);
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(6);
    expect(drawnXs(built.scene).every((x) => x >= 300 && x <= 301)).toBe(true);

    // Trail sendiri keluar Workspace lalu kembali sesudah gerak:
    // binding endpoint sama, tetapi masa di luar memutus strip.
    built.apply(dirty('trail', 'Trail', 'storage', {}, ['Parent']));
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    move('other', 400);
    built.apply(dirty('trail', 'Trail', 'mover', {}, ['Parent']));
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    move('other', 401);
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(6);
    expect(drawnXs(built.scene).every((x) => x >= 400 && x <= 401)).toBe(true);

    // Attachment yang sama pindah part (Ref tidak berubah, rantai
    // binding berubah): strip tidak menyambung ke part baru.
    built.apply(
      dirty('top2', 'Attachment', 'mover', {}, ['Parent']),
      dirty('bottom2', 'Attachment', 'mover', {}, ['Parent']),
    );
    expect(mesh.visible).toBe(false);
    expect(mesh.geometry.drawRange.count).toBe(0);
    move('mover', 53);
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(6);
    expect(drawnXs(built.scene).every((x) => x >= 52 && x <= 53)).toBe(true);

    // Jangkar invalid lewat PrimaryPart di storage (jalur loop3):
    // part yang sama kembali jauh tidak menyambung strip lama.
    const model = build(bundle(
      part('a', WS, [0, 5, 0], [1, 1, 1]),
      part('b', WS, [100, 5, 0], [1, 1, 1]),
      node('model', 'Model', WS, { PrimaryPart: ref('a') }),
      attachment('mtop', 'model', [0, 1, 0]),
      attachment('mbottom', 'model', [0, -1, 0]),
      node('trail', 'Trail', 'model', trailProps('mtop', 'mbottom')),
    ));
    const modelMesh = effectMesh(model.scene, 'trail')!;
    const moveA = (x: number) => model.apply(
      dirty('a', 'Part', WS, { CFrame: cf([x, 5, 0]) }, ['CFrame']));
    moveA(1);
    moveA(2);
    expect(modelMesh.visible).toBe(true);
    expect(modelMesh.geometry.drawRange.count).toBe(12);
    model.apply(dirty('a', 'Part', 'storage', {}, ['Parent']));
    expect(modelMesh.visible).toBe(false);
    expect(modelMesh.geometry.drawRange.count).toBe(0);
    model.apply(dirty('a', 'Part', WS, { CFrame: cf([50, 5, 0]) },
      ['Parent', 'CFrame']));
    expect(modelMesh.visible).toBe(false);
    expect(modelMesh.geometry.drawRange.count).toBe(0);
    moveA(51);
    expect(modelMesh.visible).toBe(true);
    expect(modelMesh.geometry.drawRange.count).toBe(6);
    expect(drawnXs(model.scene).every((x) => x >= 50 && x <= 51)).toBe(true);

    // Ganti PrimaryPart ke part valid jauh (attachment/Ref sama,
    // part akhir binding berubah): strip mulai segar lagi.
    model.apply(dirty('model', 'Model', WS,
      { PrimaryPartId: 'b' }, ['PrimaryPart']));
    expect(modelMesh.visible).toBe(false);
    expect(modelMesh.geometry.drawRange.count).toBe(0);
    model.apply(dirty('b', 'Part', WS, { CFrame: cf([101, 5, 0]) },
      ['CFrame']));
    expect(modelMesh.visible).toBe(true);
    expect(modelMesh.geometry.drawRange.count).toBe(6);
    expect(drawnXs(model.scene).every((x) => x >= 100 && x <= 101)).toBe(true);
  });

  it('Trail: rotasi di tempat 90 derajat tersampling endpoint, lalu kedaluwarsa', () => {
    const built = build(bundle(
      part('mover', WS, [0, 5, 0], [1, 1, 1]),
      attachment('top', 'mover', [0, 1, 0]),
      attachment('bottom', 'mover', [0, -1, 0]),
      node('trail', 'Trail', 'mover', {
        Enabled: true, Attachment0: ref('top'), Attachment1: ref('bottom'),
        Lifetime: 1, MinLength: 0.5,
      }),
    ));
    expect(effectMesh(built.scene, 'trail')?.visible ?? false).toBe(false);
    // Rotasi Z 90 derajat: midpoint tetap (0,5,0) tetapi endpoint
    // berpindah (0,6,0)/(0,4,0) -> (-1,5,0)/(1,5,0).
    built.apply(dirty('mover', 'Part', WS,
      { CFrame: cf([0, 5, 0], [0, -1, 0, 1, 0, 0, 0, 0, 1]) }, ['CFrame']));
    const mesh = effectMesh(built.scene, 'trail')!;
    expect(mesh.visible).toBe(true);
    expect(mesh.geometry.drawRange.count).toBe(6);
    const pos = mesh.geometry.getAttribute('position');
    // Baris kepala = endpoint sesudah rotasi, baris ekor = sebelum.
    expect(pos.getX(0)).toBeCloseTo(-1, 5);
    expect(pos.getY(0)).toBeCloseTo(5, 5);
    expect(pos.getX(1)).toBeCloseTo(1, 5);
    expect(pos.getY(1)).toBeCloseTo(5, 5);
    expect(pos.getX(2)).toBeCloseTo(0, 5);
    expect(pos.getY(2)).toBeCloseTo(6, 5);
    expect(pos.getX(3)).toBeCloseTo(0, 5);
    expect(pos.getY(3)).toBeCloseTo(4, 5);
    // Tanpa gerak endpoint baru, riwayat kedaluwarsa Lifetime 1 detik.
    for (let i = 0; i < 5; i++) built.effects.update(0.25);
    expect(mesh.visible).toBe(false);
  });

  it('dispose melepas geometri/material efek tepat sekali', () => {
    const built = build(bundle(
      part('p'), node('e', 'ParticleEmitter', 'p', emitterProps()),
    ));
    built.effects.update(0.25);
    const mesh = effectMesh(built.scene, 'e')!;
    let geometryDisposed = 0;
    let materialDisposed = 0;
    mesh.geometry.addEventListener('dispose', () => { geometryDisposed++; });
    (mesh.material as THREE.Material)
      .addEventListener('dispose', () => { materialDisposed++; });
    disposeScene(built.scene);
    disposeScene(built.scene);
    expect(geometryDisposed).toBe(1);
    expect(materialDisposed).toBe(1);
    builtScenes.splice(builtScenes.indexOf(built.scene), 1);
  });

  it('Studio: buat Attachment/ParticleEmitter/Beam/Trail dengan default', () => {
    const input = bundle(part('p'));
    const model = new StudioEditModel(input);
    for (const className of ['Attachment', 'ParticleEmitter', 'Beam', 'Trail']) {
      const createdId = model.createInstance(className, 'p');
      const created = model.byId(createdId)!;
      expect(created.className).toBe(className);
      expect(Object.keys(created.properties ?? {}).length).toBeGreaterThan(0);
    }
  });
});

it('Luau Instance.new/Clone/Emit/Trail gerak → WorldBridge → renderer', async () => {
  const input = bundle(part('base', WS, [0, 0, 0], [8, 1, 8]));
  const built = build(input);
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(input, {
    onOutput: (entry) => {
      if (entry.level === 'error') output.push(entry.message);
    },
  });
  const sink = {
    applyWorldDirty: (entries: readonly DirtyEntry[]) => built.apply(...entries),
  };
  const bridge = new WorldBridge(
    contexts, sink as WorldBridge['renderer'], new CharacterController(input));
  try {
    await bridge.syncInitial();
    await contexts.server.run(`
      local p = Instance.new("Part", workspace)
      p.Name = "FxPart"
      p.Anchored = true
      p.CFrame = CFrame.new(0, 4, 0)
      p.Size = Vector3.new(2, 2, 2)
      local emitter = Instance.new("ParticleEmitter", p)
      emitter.Name = "Sparks"
      assert(emitter.Rate == 20 and emitter.LightInfluence == 0)
      assert(emitter.Texture == "rbxasset://textures/particles/sparkles_main.dds")
      emitter.Rate = 0
      emitter.Lifetime = NumberRange.new(2, 2)
      emitter:Emit(15)
      local a0 = Instance.new("Attachment", p)
      a0.Name = "A0"
      a0.Position = Vector3.new(0, 2, 0)
      local a1 = Instance.new("Attachment", p)
      a1.Name = "A1"
      a1.Position = Vector3.new(6, 2, 0)
      local beam = Instance.new("Beam", workspace)
      beam.Name = "FxBeam"
      assert(beam.Transparency.Keypoints[1].Value == 0.5)
      beam.Attachment0 = a0
      beam.Attachment1 = a1
      beam.Width0 = 0.8
      beam.Color = ColorSequence.new(Color3.fromRGB(255, 0, 0))
      local trail = Instance.new("Trail", p)
      trail.Name = "FxTrail"
      assert(trail.Lifetime == 2 and trail.MinLength > 0.09)
      trail.Attachment0 = a0
      trail.Attachment1 = a1
      local clone = emitter:Clone()
      clone.Name = "SparksClone"
      clone.Parent = p
    `, 'fx-create');
    await contexts.syncReplication();
    await bridge.flushDirty();
    // Emit server tepat sekali (tidak dobel replikasi client).
    expect(built.effects.stats().particlesAlive).toBe(15);
    expect(built.effects.stats().emitters).toBe(2);
    expect(built.effects.stats().beams).toBe(1);
    expect(built.effects.stats().trails).toBe(1);
    expect(built.effects.stats().activeRibbons).toBe(1);

    // Gerakkan part: trail membangun riwayat dari dirty sync.
    await contexts.server.run(`
      local p = workspace.FxPart
      for i = 1, 6 do
        p.CFrame = CFrame.new(i * 1.5, 4, 0)
      end
    `, 'fx-move');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(built.effects.stats().activeRibbons).toBe(2);

    // Client Emit lokal + ubah properti beam.
    await contexts.client.run(`
      workspace.FxPart.Sparks:Emit(5)
      workspace.FxBeam.Width0 = 2
    `, 'fx-client');
    await bridge.flushDirty();
    expect(built.effects.stats().particlesAlive).toBe(20);

    // Destroy ancestor membuang semua efek di bawahnya.
    await contexts.server.run(`workspace.FxPart:Destroy()`, 'fx-destroy');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(built.effects.stats().emitters).toBe(0);
    expect(built.effects.stats().trails).toBe(0);
    expect(built.effects.stats().particlesAlive).toBe(0);
    // Beam di Workspace tetap ada tapi attachment hilang -> sembunyi.
    expect(built.effects.stats().activeRibbons).toBe(0);
    expect(output).toEqual([]);
    expect(contexts.server.telemetry()
      .filter((e) => e.api === 'ParticleEmitter:Emit')).toEqual([]);
  } finally {
    contexts.destroy();
  }
});
