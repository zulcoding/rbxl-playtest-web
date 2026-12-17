import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { CharacterController } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  applyDirtyToScene, buildScene, disposeScene, type BuildOptions,
} from '../src/render/scene';
import { EFFECT_CAPS, type Effects } from '../src/render/effects';
import { StudioEditModel } from '../src/studio/editModel';
import fixture from './fixtures/fire-smoke-sparkles-bundle.json';

type XYZ = [number, number, number];
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const WS = 'ws';
const node = (
  id: string, className: string, parentId: string | null,
  properties?: BundleInstance['properties'],
): BundleInstance => ({
  id, name: id, className, parentId, ...(properties ? { properties } : {}),
});
const part = (id: string, parentId = WS, position: XYZ = [0, 0, 0],
  size: XYZ = [4, 4, 4]) => node(id, 'Part', parentId, {
  CFrame: { $type: 'CFrame', value: { position, rotation: IDENTITY } },
  Size: { $type: 'Vector3', value: size },
});
const color3 = (value: XYZ) => ({ $type: 'Color3', value });
const bundle = (...instances: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1,
  meta: { gameName: 'Preset', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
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
function attr(mesh: THREE.Mesh, name: string) {
  return mesh.geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
}
function step(effects: Effects, seconds: number) {
  for (let t = 0; t < seconds; t += 1 / 60) effects.update(1 / 60);
}

describe('Fire/Smoke/Sparkles preset (ADR-0056)', () => {
  it('fixture: tiga preset rendered, capture deterministik identik antar build', () => {
    const first = build(structuredClone(fixture) as unknown as PlaytestBundle);
    const second = build(structuredClone(fixture) as unknown as PlaytestBundle);
    for (const built of [first, second]) {
      for (const className of ['Fire', 'Smoke', 'Sparkles']) {
        expect(built.report.byClass[className])
          .toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
      }
      expect(built.report.warnings
        .filter((w) => w.code.startsWith('effect-'))).toEqual([]);
      built.effects.advanceCapture(new THREE.PerspectiveCamera());
      const stats = built.effects.stats();
      expect(stats.captureAdvanced).toBe(true);
      expect(stats.simTime).toBeCloseTo(1.5, 6);
      expect([stats.fires, stats.smokes, stats.sparkles]).toEqual([1, 1, 1]);
      expect(stats.particlesAlive).toBeGreaterThan(30);
      // Capture kedua tidak memajukan simulasi lagi.
      built.effects.advanceCapture(new THREE.PerspectiveCamera());
      expect(built.effects.stats().simTime).toBe(stats.simTime);
    }
    // Seed RNG dari id: posisi + warna partikel identik.
    for (const id of [
      'game/workspace/fire-pedestal/fire',
      'game/workspace/smoke-pedestal/smoke',
      'game/workspace/sparkle-pedestal/sparkles',
    ]) {
      const a = effectMesh(first.scene, id)!;
      const b = effectMesh(second.scene, id)!;
      expect(a.visible).toBe(true);
      expect(Array.from(attr(a, 'iPos').array.slice(0, 60)))
        .toEqual(Array.from(attr(b, 'iPos').array.slice(0, 60)));
      expect(Array.from(attr(a, 'iColor').array.slice(0, 40)))
        .toEqual(Array.from(attr(b, 'iColor').array.slice(0, 40)));
    }
  });

  it('Enabled=false authored: bucket rendered tapi tidak spawn; tanpa jangkar nonRendered + warning', () => {
    const built = build(bundle(
      part('p'),
      node('off', 'Fire', 'p', { Enabled: false }),
      node('orphan', 'Smoke', WS, { Enabled: true }),
      node('stored', 'Sparkles', 'storage', { Enabled: true }),
    ));
    expect(built.report.byClass.Fire)
      .toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
    expect(built.report.byClass.Smoke)
      .toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(built.report.byClass.Sparkles)
      .toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(built.report.warnings.filter((w) => w.code === 'effect-no-anchor'))
      .toHaveLength(1);
    built.effects.advanceCapture(new THREE.PerspectiveCamera());
    expect(built.effects.stats().particlesAlive).toBe(0);
  });

  it('cap tier mengurangi jumlah saja: siluet (skala maks) sama low vs desktop', () => {
    const many: BundleInstance[] = [];
    for (let i = 0; i < 40; i++) {
      many.push(part(`p${i}`, WS, [i * 6, 0, 0]));
      many.push(node(`f${i}`, 'Fire', `p${i}`, { Enabled: true, Size: 5, Heat: 9 }));
    }
    const low = build(bundle(...many), { qualityTier: 'low' });
    const desktop = build(bundle(...many), { qualityTier: 'desktop' });
    low.effects.advanceCapture(new THREE.PerspectiveCamera());
    desktop.effects.advanceCapture(new THREE.PerspectiveCamera());
    expect(low.effects.stats().particlesAlive)
      .toBeLessThanOrEqual(EFFECT_CAPS.low.particlesTotal);
    expect(desktop.effects.stats().particlesAlive)
      .toBeGreaterThan(low.effects.stats().particlesAlive);
    const maxScale = (scene: THREE.Scene) => {
      const scale = attr(effectMesh(scene, 'f0')!, 'iScale');
      let max = 0;
      for (let i = 0; i < scale.count; i++) max = Math.max(max, scale.getX(i));
      return max;
    };
    // Envelope ukuran sama (Size*0,55=2,75); sampel maks boleh beda
    // tipis karena spawn yang ditolak cap mengubah umur partikel.
    expect(maxScale(low.scene)).toBeLessThanOrEqual(2.75 + 1e-6);
    expect(maxScale(desktop.scene)).toBeLessThanOrEqual(2.75 + 1e-6);
    expect(maxScale(low.scene) / maxScale(desktop.scene))
      .toBeGreaterThan(0.85);
    // Turun tier memangkas yang hidup ke cap baru.
    desktop.effects.setTier('low');
    expect(desktop.effects.stats().particlesAlive)
      .toBeLessThanOrEqual(EFFECT_CAPS.low.particlesTotal);
  });

  it('properti dirty: Color/SecondaryColor/Size/Heat mengubah warna, skala, arah', () => {
    const built = build(bundle(
      part('p', WS, [0, 10, 0]),
      node('f', 'Fire', 'p', {
        Enabled: true, Heat: 9, Size: 5,
        Color: color3([1, 0, 0]), SecondaryColor: color3([0, 0, 1]),
      }),
    ));
    step(built.effects, 0.5);
    const mesh = effectMesh(built.scene, 'f')!;
    const colors = attr(mesh, 'iColor');
    let red = 0; let blue = 0;
    const count = (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
    for (let i = 0; i < count; i++) {
      if (colors.getX(i) > 0.5 && colors.getZ(i) < 0.1) red++;
      if (colors.getZ(i) > 0.5 && colors.getX(i) < 0.1) blue++;
    }
    // Dua lapis: outer Color merah + inner SecondaryColor biru.
    expect(red).toBeGreaterThan(0);
    expect(blue).toBeGreaterThan(0);
    const maxScaleBefore = Math.max(
      ...Array.from({ length: count }, (_, i) => attr(mesh, 'iScale').getX(i)));
    // Size naik -> skala partikel naik; Heat negatif -> turun.
    built.apply(dirty('f', 'Fire', 'p',
      { Effect: { effectSize: 15, heat: -9 } }, ['Size', 'Heat']));
    step(built.effects, 0.5);
    const count2 = (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
    const maxScaleAfter = Math.max(
      ...Array.from({ length: count2 }, (_, i) => attr(mesh, 'iScale').getX(i)));
    expect(maxScaleAfter).toBeGreaterThan(maxScaleBefore * 1.8);
    const pos = attr(mesh, 'iPos');
    const meanY = Array.from({ length: count2 }, (_, i) => pos.getY(i))
      .reduce((a, b) => a + b, 0) / count2;
    // Heat negatif: lahir di muka bawah (y=8), bergerak turun.
    expect(meanY).toBeLessThan(8);
    // Kohort baru lahir di muka bawah lalu turun di bawahnya.
    expect(Math.min(...Array.from(
      { length: count2 }, (_, i) => pos.getY(i)))).toBeLessThan(7);
  });

  it('Smoke Opacity/RiseVelocity + Sparkles SparkleColor + TimeScale 0 membekukan', () => {
    const built = build(bundle(
      part('p', WS, [0, 10, 0]), part('q', WS, [10, 10, 0]),
      node('s', 'Smoke', 'p', {
        Enabled: true, Opacity: 0, RiseVelocity: -3, Size: 2,
        Color: color3([0.2, 0.4, 0.6]),
      }),
      node('k', 'Sparkles', 'q', {
        Enabled: true, SparkleColor: color3([0, 1, 0]),
      }),
    ));
    step(built.effects, 1);
    const smoke = effectMesh(built.scene, 's')!;
    const smokeCount = (smoke.geometry as THREE.InstancedBufferGeometry)
      .instanceCount;
    expect(smokeCount).toBeGreaterThan(0);
    // Opacity 0 -> alpha semua nol; RiseVelocity negatif -> di bawah jangkar.
    for (let i = 0; i < smokeCount; i++) {
      expect(attr(smoke, 'iColor').getW(i)).toBeCloseTo(0, 5);
    }
    const meanY = Array.from(
      { length: smokeCount }, (_, i) => attr(smoke, 'iPos').getY(i),
    ).reduce((a, b) => a + b, 0) / smokeCount;
    // RiseVelocity negatif: lahir di muka bawah (y=8).
    expect(meanY).toBeLessThan(8);
    // Opacity naik -> alpha terbaca sesudah langkah berikut.
    built.apply(dirty('s', 'Smoke', 'p',
      { Effect: { opacity: 1 } }, ['Opacity']));
    built.effects.sync();
    const alphas = Array.from(
      { length: smokeCount }, (_, i) => attr(smoke, 'iColor').getW(i));
    expect(Math.max(...alphas)).toBeGreaterThan(0.3);
    // SparkleColor hijau terbaca; ganti ke merah lewat dirty.
    const sparkles = effectMesh(built.scene, 'k')!;
    const kCount = (sparkles.geometry as THREE.InstancedBufferGeometry)
      .instanceCount;
    expect(kCount).toBeGreaterThan(0);
    expect(Math.max(...Array.from(
      { length: kCount }, (_, i) => attr(sparkles, 'iColor').getY(i))))
      .toBeGreaterThan(0.3);
    built.apply(dirty('k', 'Sparkles', 'q',
      { Effect: { colorSeq: [[0, 1, 0, 0]] } }, ['SparkleColor']));
    built.effects.sync();
    expect(Math.max(...Array.from(
      { length: kCount }, (_, i) => attr(sparkles, 'iColor').getX(i))))
      .toBeGreaterThan(0.3);
    // TimeScale 0: tidak spawn baru, partikel hidup membeku.
    const aliveBefore = built.effects.stats().particlesAlive;
    built.apply(dirty('k', 'Sparkles', 'q',
      { Effect: { timeScale: 0 } }, ['TimeScale']));
    step(built.effects, 0.5);
    expect(built.effects.stats().sparkles).toBe(1);
    expect(built.effects.stats().particlesAlive)
      .toBeGreaterThanOrEqual(aliveBefore - smokeCount);
  });

  it('Enabled=false berhenti spawn lalu kedaluwarsa; reparent storage membersihkan, kembali spawn lagi', () => {
    const built = build(bundle(
      part('p'), node('f', 'Fire', 'p', { Enabled: true }),
    ));
    step(built.effects, 0.5);
    expect(built.effects.stats().particlesAlive).toBeGreaterThan(0);
    built.apply(dirty('f', 'Fire', 'p',
      { Effect: { enabled: false } }, ['Enabled']));
    step(built.effects, 2);
    expect(built.effects.stats().particlesAlive).toBe(0);
    built.apply(dirty('f', 'Fire', 'p',
      { Effect: { enabled: true } }, ['Enabled']));
    step(built.effects, 0.5);
    expect(built.effects.stats().particlesAlive).toBeGreaterThan(0);
    // Reparent ke storage: partikel langsung hilang (semantik Roblox).
    built.apply(dirty('f', 'Fire', 'storage', {}, ['Parent']));
    expect(built.effects.stats().particlesAlive).toBe(0);
    expect(effectMesh(built.scene, 'f')!.visible).toBe(false);
    step(built.effects, 0.5);
    expect(built.effects.stats().particlesAlive).toBe(0);
    // Kembali ke part: spawn lagi dari nol.
    built.apply(dirty('f', 'Fire', 'p', {}, ['Parent']));
    step(built.effects, 0.5);
    expect(built.effects.stats().particlesAlive).toBeGreaterThan(0);
  });

  it('destroy efek + destroy ancestor membuang state dan mesh (dispose sekali)', () => {
    const built = build(bundle(
      part('p'), part('q', WS, [10, 0, 0]),
      node('f', 'Fire', 'p', { Enabled: true }),
      node('s', 'Smoke', 'q', { Enabled: true }),
    ));
    step(built.effects, 0.5);
    const fireMesh = effectMesh(built.scene, 'f')!;
    let disposed = 0;
    fireMesh.geometry.addEventListener('dispose', () => { disposed++; });
    built.apply(dirty('f', 'Fire', 'p', {}, ['Destroyed'], true));
    expect(built.effects.stats().fires).toBe(0);
    expect(effectMesh(built.scene, 'f')).toBeUndefined();
    expect(disposed).toBe(1);
    // Destroy part ancestor membuang Smoke di bawahnya.
    built.apply(dirty('q', 'Part', WS, {}, ['Destroyed'], true));
    expect(built.effects.stats().smokes).toBe(0);
    expect(built.effects.stats().particlesAlive).toBe(0);
    expect(effectMesh(built.scene, 's')).toBeUndefined();
  });

  it('Studio: buat Fire/Smoke/Sparkles dengan default Roblox', () => {
    const model = new StudioEditModel(bundle(part('p')));
    for (const className of ['Fire', 'Smoke', 'Sparkles']) {
      const created = model.byId(model.createInstance(className, 'p'))!;
      expect(created.className).toBe(className);
      expect(created.properties?.Enabled).toBe(true);
    }
  });
});

it('Sparkles bundle Color+SparkleColor konflik: SparkleColor kanonis terbaca dua alias', async () => {
  const input = bundle(
    part('p'),
    node('k', 'Sparkles', 'p', {
      Color: color3([1, 0, 0]), SparkleColor: color3([0, 0, 1]),
    }),
    node('k2', 'Sparkles', 'p', { Color: color3([0, 1, 0]) }),
  );
  const contexts = await PlaytestContexts.create(input, {});
  try {
    await contexts.server.run(`
      local k = workspace.p.k
      assert(k.SparkleColor.B == 1 and k.Color.B == 1)
      local k2 = workspace.p.k2
      assert(k2.SparkleColor.G == 1 and k2.Color.G == 1)
    `, 'alias-bundle');
  } finally {
    contexts.destroy();
  }
});

it('Luau Instance.new Fire/Smoke/Sparkles → WorldBridge → renderer', async () => {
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
      local fire = Instance.new("Fire", p)
      fire.Name = "Api"
      assert(fire.Heat == 9 and fire.Size == 5 and fire.Enabled == true)
      assert(fire.Color.R > 0.9 and fire.SecondaryColor.R > 0.5)
      fire.Heat = 14
      fire.Color = Color3.fromRGB(255, 80, 0)
      local smoke = Instance.new("Smoke", p)
      smoke.Name = "Asap"
      assert(smoke.Opacity == 0.5 and smoke.RiseVelocity == 1)
      smoke.Opacity = 0.9
      smoke.RiseVelocity = 3
      local sparkles = Instance.new("Sparkles", p)
      sparkles.Name = "Kilau"
      assert(sparkles.SparkleColor.B == 1)
      -- Alias deprecated: penulis terakhir menang.
      sparkles.SparkleColor = Color3.fromRGB(0, 255, 0)
      sparkles.Color = Color3.fromRGB(255, 0, 0)
      sparkles.SparkleColor = Color3.fromRGB(0, 0, 255)
      assert(sparkles.Color.B == 1 and sparkles.Color.R == 0)
      sparkles.Color = Color3.fromRGB(255, 255, 0)
      assert(sparkles.SparkleColor.R == 1
        and sparkles.SparkleColor.G == 1)
      sparkles.SparkleColor = Color3.fromRGB(0, 0, 255)
      local clone = fire:Clone()
      clone.Name = "ApiClone"
      clone.Parent = p
    `, 'preset-create');
    await contexts.syncReplication();
    await bridge.flushDirty();
    const stats = built.effects.stats();
    expect([stats.fires, stats.smokes, stats.sparkles]).toEqual([2, 1, 1]);
    step(built.effects, 0.5);
    expect(built.effects.stats().particlesAlive).toBeGreaterThan(0);
    // Mutasi + Enabled=false + reparent nil + Destroy.
    await contexts.server.run(`
      local p = workspace.FxPart
      p.Api.Enabled = false
      p.Asap.Parent = nil
      p.Kilau:Destroy()
    `, 'preset-mutate');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(built.effects.stats().sparkles).toBe(0);
    step(built.effects, 2);
    // Fire clone masih spawn; Api mati + Asap tanpa parent tidak.
    expect(built.effects.stats().particlesAlive).toBeGreaterThan(0);
    await contexts.server.run(`workspace.FxPart:Destroy()`, 'preset-destroy');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(built.effects.stats().fires).toBe(0);
    expect(built.effects.stats().particlesAlive).toBe(0);
    expect(output).toEqual([]);
  } finally {
    contexts.destroy();
  }
});
