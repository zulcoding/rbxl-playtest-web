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
