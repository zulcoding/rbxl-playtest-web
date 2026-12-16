import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { R15_LIMB_NAMES } from '../src/character/avatar';
import { CharacterController } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import { applyDirtyToScene, applyShadowTier, buildScene, disposeScene, type BuildOptions } from '../src/render/scene';

type XYZ = [number, number, number];
const DIRECTIONAL_KINDS = ['SpotLight', 'SurfaceLight'] as const;
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const Y90 = [0, 0, 1, 0, 1, 0, -1, 0, 0];
const X90 = [1, 0, 0, 0, 0, -1, 0, 1, 0];
const WS = 'ws';
const node = (id: string, className: string, parentId: string | null, properties?: BundleInstance['properties']): BundleInstance =>
  ({ id, name: id, className, parentId, ...(properties ? { properties } : {}) });
const cf = (position: XYZ, rotation = IDENTITY) => ({ position, rotation });
const part = (id: string, parentId = WS, position: XYZ = [0, 0, 0], rotation = IDENTITY, size: XYZ = [4, 6, 8]) =>
  node(id, 'Part', parentId, {
    CFrame: { $type: 'CFrame', value: cf(position, rotation) }, Size: { $type: 'Vector3', value: size },
  });
const attachment = (id: string, parentId: string, position: XYZ, rotation = IDENTITY) =>
  node(id, 'Attachment', parentId, { CFrame: { $type: 'CFrame', value: cf(position, rotation) } });
const face = (name: string) => ({ $type: 'Enum', value: { enum: 'NormalId', name } });
const bundle = (...instances: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1,
  meta: { gameName: 'Lampu', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
  instances: [node('game', 'DataModel', null), node(WS, 'Workspace', 'game'), ...instances],
  scripts: [], assets: [],
} as unknown as PlaytestBundle);
const dirty = (id: string, className: string, parentId: string | null, props: DirtyEntry['props'], changed: string[], destroyed = false): DirtyEntry =>
  ({ id, name: id, className, parentId, props, changed, destroyed, characterPart: false, gui: false,
    inWorkspace: !destroyed, positionChanged: changed.includes('CFrame') });
const builtScenes: THREE.Scene[] = [];
function build(input: PlaytestBundle, options?: BuildOptions) {
  const built = buildScene(input, options);
  builtScenes.push(built.scene);
  return { ...built, apply: (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries) };
}
afterEach(() => { for (const scene of builtScenes.splice(0)) disposeScene(scene); });
const lights = (scene: THREE.Scene) => scene.children.filter((o) => o instanceof THREE.PointLight || o instanceof THREE.SpotLight);
const casters = (scene: THREE.Scene) => lights(scene).filter((light) => light.castShadow);
const ids = (nodes: THREE.Object3D[]) => nodes.map((o) => o.name.split(':')[1]).sort();
function spot(scene: THREE.Scene, id: string): THREE.SpotLight {
  const light = lights(scene).find((o) => o.name.endsWith(`:${id}`));
  expect(light).toBeInstanceOf(THREE.SpotLight);
  return light as THREE.SpotLight;
}
function vector(actual: THREE.Vector3, expected: XYZ) {
  for (let i = 0; i < 3; i++) expect(actual.getComponent(i)).toBeCloseTo(expected[i]!, 5);
}
function expectPose(light: THREE.SpotLight, position: XYZ, target: XYZ, scene: THREE.Scene) {
  vector(light.position, position);
  vector(light.target.position, target);
  expect(light.target.parent).toBe(scene);
}
function mockShadowMap(light: THREE.SpotLight | THREE.PointLight) {
  const target = new THREE.WebGLRenderTarget(light.shadow.mapSize.x, light.shadow.mapSize.y);
  const dispose = vi.spyOn(target, 'dispose');
  light.shadow.map = target;
  return dispose;
}

describe('Lampu lokal bundle', () => {
  const faces: [string, XYZ][] = [
    ['Front', [0, 0, -1]], ['Back', [0, 0, 1]], ['Left', [-1, 0, 0]],
    ['Right', [1, 0, 0]], ['Top', [0, 1, 0]], ['Bottom', [0, -1, 0]],
  ];
  it.each(faces)('Face %s mengarah keluar, SurfaceLight mulai di muka part', (name, normal) => {
    const properties = { Face: face(name), Range: 10, Angle: 60, Brightness: 2 };
    const { scene } = build(bundle(part('p', WS, [10, 20, 30]),
      node('spot', 'SpotLight', 'p', properties), node('surface', 'SurfaceLight', 'p', properties)));
    const center = new THREE.Vector3(10, 20, 30);
    const n = new THREE.Vector3(...normal);
    const surface = center.clone().add(n.clone().multiply(new THREE.Vector3(2, 3, 4)));
    const s = spot(scene, 'spot');
    const t = spot(scene, 'surface');
    expectPose(s, center.toArray(), center.addScaledVector(n, 10).toArray(), scene);
    expectPose(t, surface.toArray(), surface.addScaledVector(n, 10).toArray(), scene);
    expect(s.angle).toBeCloseTo(Math.PI / 6);
    expect(t.angle).toBeGreaterThan(s.angle);
    expect(s.penumbra).toBe(0.35);
    expect(t.penumbra).toBeGreaterThan(s.penumbra);
    expect(s.intensity).toBe(30);
    expect(t.intensity).toBe(s.intensity);
    expect(scene.userData.pointLightCount).toBe(0);
    expect(scene.userData.localLightCount).toBe(2);
  });

  it.each(DIRECTIONAL_KINDS)('%s: clamp Angle 0/180 (dan di luarnya) tidak singular', (kind) => {
    const { scene, apply } = build(bundle(part('p'), node('lamp', kind, 'p', { Angle: 0, Shadows: true })));
    const light = spot(scene, 'lamp');
    const expectAngle = (fullDegrees: number) => {
      expect(light.angle).toBeCloseTo(THREE.MathUtils.degToRad(fullDegrees / 2), 9);
      expect(light.shadow.camera.fov).toBeCloseTo(fullDegrees, 9);
      expect(light.shadow.camera.projectionMatrix.elements.every(Number.isFinite)).toBe(true);
    };
    expectAngle(1);
    for (const [angle, bounded] of [[-50, 1], [180, 179], [1e6, 179]] as const) {
      apply(dirty('lamp', kind, 'p', { Angle: angle }, ['Angle']));
      expectAngle(bounded);
    }
  });

  it('komposisi rotasi part x dua Attachment; SurfaceLight tidak mewarisi offset Size', () => {
    const { scene, objectsById, apply } = build(bundle(
      part('p', WS, [10, 20, 30], Y90),
      attachment('outer', 'p', [0, 0, 2], X90), attachment('inner', 'outer', [0, 2, 0]),
      node('spot', 'SpotLight', 'inner', { Range: 8, Face: face('Top') }),
      node('surface', 'SurfaceLight', 'inner', { Range: 8, Face: face('Top') })));
    expect(objectsById.get('p')?.userData.instancedRef).toBeDefined();
    for (const id of ['spot', 'surface']) expectPose(spot(scene, id), [14, 20, 30], [22, 20, 30], scene);
    apply(
      dirty('p', 'Part', WS, { Size: [40, 60, 80], CFrame: cf([99, 99, 99]) }, ['Size']),
      dirty('inner', 'Attachment', null, { CFrame: cf([0, 3, 0]) }, ['CFrame']),
    );
    for (const id of ['spot', 'surface']) expectPose(spot(scene, id), [15, 20, 30], [23, 20, 30], scene);
    apply(dirty('outer', 'Attachment', 'p', { CFrame: cf([0, 0, 2]) }, ['CFrame']));
    for (const id of ['spot', 'surface']) expectPose(spot(scene, id), [12, 23, 30], [12, 31, 30], scene);
  });

  it('SurfaceLight pada handle instanced memakai Size efektif setelah resize + rotasi', () => {
    const { scene, objectsById, apply } = build(bundle(part('p', WS, [10, 20, 30], Y90),
      node('lamp', 'SurfaceLight', 'p', { Face: face('Right'), Range: 8 })));
    expect(objectsById.get('p')?.userData.instancedRef).toBeDefined();
    const light = spot(scene, 'lamp');
    expectPose(light, [10, 20, 28], [10, 20, 20], scene);
    apply(dirty('p', 'Part', WS, { Size: [20, 6, 8], CFrame: cf([99, 99, 99]) }, ['Size']));
    expectPose(light, [10, 20, 20], [10, 20, 12], scene);
    apply(dirty('p', 'Part', WS, { CFrame: cf([1, 2, 3]) }, ['CFrame']));
    expectPose(light, [11, 2, 3], [19, 2, 3], scene);
  });

  it('SurfaceLight di UpperTorso rig authored memakai CFrame/Size part, bukan origin/skala rig', () => {
    const { scene, report, apply } = build(bundle(node('npc', 'Model', WS), node('hum', 'Humanoid', 'npc'),
      ...R15_LIMB_NAMES.map((name) => part(name, 'npc', [10, 20, 30], IDENTITY, [4, 3, 2])),
      node('lamp', 'SurfaceLight', 'UpperTorso', { Range: 4, Face: face('Top') })));
    expect(report.characterRigs).toBe(1);
    const light = spot(scene, 'lamp');
    expectPose(light, [10, 21.5, 30], [10, 25.5, 30], scene);
    apply(dirty('UpperTorso', 'Part', 'npc', { CFrame: cf([0, 5, 0]), Size: [4, 8, 2] }, ['CFrame', 'Size']));
    expectPose(light, [0, 9, 0], [0, 13, 0], scene);
  });

  it('Model: pakai pusat dan rotasi PrimaryPart, termasuk ganti, keluar Workspace, dan destroy jangkar', () => {
    const { scene, apply } = build(bundle(node('storage', 'ServerStorage', 'game'),
      node('model', 'Model', WS, { PrimaryPart: { $type: 'Ref', value: 'a' } }),
      part('a', 'model', [10, 0, 0], Y90), part('b', 'model', [20, 0, 0]),
      node('lamp', 'SurfaceLight', 'model', { Range: 10 })));
    const updateModel = (primary: string | undefined, parentId = WS, changed = ['PrimaryPart']) =>
      dirty('model', 'Model', parentId, primary ? { PrimaryPartId: primary } : {}, changed);
    expectPose(spot(scene, 'lamp'), [10, 0, 0], [0, 0, 0], scene);
    apply(updateModel('b', 'storage', ['Name']));
    expectPose(spot(scene, 'lamp'), [10, 0, 0], [0, 0, 0], scene);
    apply(updateModel('b'));
    expectPose(spot(scene, 'lamp'), [20, 0, 0], [20, 0, -10], scene);
    apply(dirty('b', 'Part', 'storage', {}, ['Parent']));
    expect(lights(scene)).toEqual([]);
    apply(dirty('b', 'Part', 'model', {}, ['Parent']));
    expect(lights(scene)).toHaveLength(1);
    apply(dirty('b', 'Part', null, {}, ['Destroyed'], true));
    expect(lights(scene)).toEqual([]);
    apply(updateModel('a'));
    expect(lights(scene)).toHaveLength(1);
    apply(updateModel(undefined));
    expect(lights(scene)).toEqual([]);
  });
});

describe('Dirty dan lifecycle lampu', () => {
  it.each(DIRECTIONAL_KINDS)('%s: seed penuh, merge per-key, detach dan reparent', (kind) => {
    const { scene, apply } = build(bundle(part('a'), part('b', WS, [20, 0, 0])));
    const update = (parent: string | null, props: DirtyEntry['props'], changed: string[], destroyed = false) =>
      apply(dirty('lamp', kind, parent, props, changed, destroyed));
    update('a', { Enabled: true, Brightness: 2, Range: 10, Shadows: true, Face: 'Left', Angle: 70, Color: [1, 0, 0] }, ['Parent']);
    const light = spot(scene, 'lamp');
    const start = kind === 'SurfaceLight' ? -2 : 0;
    expectPose(light, [start, 0, 0], [start - 10, 0, 0], scene);
    expect(light.castShadow).toBe(true);
    expect(light.color.getHex()).toBe(0xff0000);
    const angle = light.angle;
    const disposed = mockShadowMap(light);
    update('b', { Enabled: false, Brightness: 3, Range: 80, Shadows: false, Face: 'Back', Angle: 0, Color: [0, 0, 1] }, ['Brightness']);
    expectPose(light, [start, 0, 0], [start - 10, 0, 0], scene);
    expect(spot(scene, 'lamp')).toBe(light);
    expect(light.intensity).toBe(45);
    expect(light.angle).toBe(angle);
    expect(light.castShadow).toBe(true);
    expect(light.color.getHex()).toBe(0xff0000);
    expect(disposed).not.toHaveBeenCalled();
    update('a', { Shadows: false, Face: 'Top', Angle: 25, Range: 6 }, ['Shadows', 'Face', 'Angle', 'Range']);
    const y = kind === 'SurfaceLight' ? 3 : 0;
    expectPose(light, [0, y, 0], [0, y + 6, 0], scene);
    expect(light.angle).toBeLessThan(angle);
    expect(light.castShadow).toBe(false);
    expect(light.shadow.map).toBeNull();
    expect(disposed).toHaveBeenCalledTimes(1);
    update('a', { Enabled: false }, ['Enabled']);
    expect(lights(scene)).toEqual([]);
    expect(light.target.parent).toBeNull();
    update('b', { Enabled: true, Color: [0, 0, 1], Shadows: true }, ['Color', 'Shadows']);
    expect(lights(scene)).toEqual([]);
    update('b', { Enabled: true, Color: [1, 0, 0], Shadows: false }, ['Parent', 'Enabled']);
    const revived = spot(scene, 'lamp');
    expectPose(revived, [20, y, 0], [20, y + 6, 0], scene);
    expect(revived.color.getHex()).toBe(0x0000ff);
    expect(revived.castShadow).toBe(true);
    const destroyedMap = mockShadowMap(revived);
    update(null, {}, ['Destroyed'], true);
    expect(lights(scene)).toEqual([]);
    expect(revived.target.parent).toBeNull();
    expect(destroyedMap).toHaveBeenCalledTimes(1);
  });

  it('ancestry Folder -> storage melepas target; kembali memakai state terakhir; destroy ancestor membersihkan subtree', () => {
    const { scene, apply } = build(bundle(node('storage', 'ServerStorage', 'game'), node('folder', 'Folder', WS),
      part('p', 'folder'), attachment('att', 'p', [0, 0, 2]), node('lamp', 'SpotLight', 'att', { Shadows: true })));
    const initial = spot(scene, 'lamp');
    const disposed = mockShadowMap(initial);
    apply(dirty('folder', 'Folder', 'storage', {}, ['Name']));
    expect(lights(scene)).toEqual([initial]);
    apply(dirty('folder', 'Folder', 'storage', {}, ['Parent']));
    expect(lights(scene)).toEqual([]);
    expect(initial.target.parent).toBeNull();
    expect(disposed).toHaveBeenCalledTimes(1);
    apply(dirty('lamp', 'SpotLight', 'att', { Face: 'Right', Range: 10 }, ['Face', 'Range']));
    expect(lights(scene)).toEqual([]);
    apply(dirty('folder', 'Folder', WS, {}, ['Parent']));
    const light = spot(scene, 'lamp');
    expectPose(light, [0, 0, 2], [10, 0, 2], scene);
    apply(dirty('folder', 'Folder', null, {}, ['Destroyed'], true));
    expect(lights(scene)).toEqual([]);
    expect(light.target.parent).toBeNull();
    // Reparent folder dengan id yang sama tidak boleh menghidupkan state subtree lama.
    apply(dirty('folder', 'Folder', WS, {}, ['Parent']));
    expect(lights(scene)).toEqual([]);
  });

  it('Parent dalam batch yang sama menyelamatkan lampu pindahan dari destroy parent lama', () => {
    const { scene, apply } = build(bundle(part('a'), part('b', WS, [9, 0, 0]), node('lamp', 'SpotLight', 'a')));
    const light = spot(scene, 'lamp');
    apply(dirty('a', 'Part', null, {}, ['Destroyed'], true), dirty('lamp', 'SpotLight', 'b', {}, ['Parent']));
    expect(lights(scene)).toEqual([light]);
    expectPose(light, [9, 0, 0], [9, 0, -16], scene);
  });

  it('cap 12 lintas jenis: skor Brightness × Range, tie id, promosi lewat disable, destroy dan ancestry', () => {
    const top = Array.from({ length: 11 }, (_, i) => node(`high${i}`, ['PointLight', 'SpotLight', 'SurfaceLight'][i % 3]!, 'a', { Brightness: 4, Range: 10 }));
    const { scene, apply } = build(bundle(node('storage', 'ServerStorage', 'game'), node('folder', 'Folder', WS),
      part('a', 'folder'), part('b'), ...top,
      node('unresolved', 'SpotLight', 'folder', { Brightness: 1e3, Range: 10 }),
      node('z', 'PointLight', 'b', { Brightness: 1, Range: 10 }),
      node('m', 'SurfaceLight', 'b', { Brightness: 1.5, Range: 3, Shadows: true }),
      node('c', 'SpotLight', 'b', { Brightness: 2, Range: 5, Shadows: true })));
    expect(ids(lights(scene))).toEqual(['c', ...top.map((n) => n.id)].sort());
    expect(ids(casters(scene))).toEqual(['c']); // Shadows=true tak menembus cap cahaya.
    expect(scene.userData.pointLightCount).toBe(4);
    const c = spot(scene, 'c');
    const disposed = mockShadowMap(c);
    apply(dirty('z', 'PointLight', 'b', { Brightness: 2 }, ['Brightness']));
    expect(ids(lights(scene))).toEqual([...top.map((n) => n.id), 'z'].sort());
    expect(c.target.parent).toBeNull();
    expect(disposed).toHaveBeenCalledTimes(1);
    apply(dirty('high0', 'PointLight', 'a', { Enabled: false }, ['Enabled']));
    expect(ids(lights(scene))).toContain('c');
    expect(lights(scene)).toHaveLength(12);
    apply(dirty('high1', 'SpotLight', null, {}, ['Destroyed'], true));
    expect(ids(lights(scene))).toContain('m');
    expect(lights(scene)).toHaveLength(12);
    apply(dirty('folder', 'Folder', 'storage', {}, ['Parent']));
    expect(ids(lights(scene))).toEqual(['c', 'm', 'z']);
    apply(dirty('folder', 'Folder', WS, {}, ['Parent']));
    expect(lights(scene)).toHaveLength(12);
  });
});

describe('Shadow lampu lokal', () => {
  it.each([['low', 0, 0], ['standard', 2, 512], ['desktop', 4, 1024]] as const)(
    'build %s: %i shadow terkuat (%i px), termasuk PointLight', (tier, cap, mapSize) => {
      const { scene } = build(bundle(part('p'),
        node('bright-no-shadow', 'SurfaceLight', 'p', { Brightness: 10, Range: 10 }),
        ...['SpotLight', 'PointLight', 'SurfaceLight', 'SpotLight', 'PointLight'].map((kind, i) =>
          node(`s${i}`, kind, 'p', { Brightness: 5 - i, Range: 9, Shadows: true }))), { qualityTier: tier });
      expect(lights(scene)).toHaveLength(6);
      expect(ids(casters(scene))).toEqual(Array.from({ length: cap }, (_, i) => `s${i}`));
      for (const light of casters(scene)) {
        expect(light.shadow.mapSize.toArray()).toEqual([mapSize, mapSize]);
        expect(light.shadow.camera.far).toBe(9);
        expect(light.shadow.camera.near).toBeGreaterThan(0);
        expect(light.shadow.camera.near).toBeLessThan(light.distance);
      }
    },
  );

  it('rank shadow berubah saat skor/Shadows berubah, tanpa melepas cahaya aktif', () => {
    const { scene, apply } = build(bundle(part('p'),
      node('z', 'PointLight', 'p', { Shadows: true, Brightness: 2, Range: 5 }),
      node('a', 'SpotLight', 'p', { Shadows: true, Brightness: 1, Range: 10 }),
      node('b', 'SurfaceLight', 'p', { Shadows: true, Brightness: 5, Range: 2 })));
    expect(ids(casters(scene))).toEqual(['a', 'b']);
    const all = lights(scene);
    const surface = spot(scene, 'b');
    const map = mockShadowMap(surface);
    apply(dirty('z', 'PointLight', 'p', { Range: 8, Shadows: false }, ['Range']));
    expect(ids(casters(scene))).toEqual(['a', 'z']);
    expect(surface.castShadow).toBe(false);
    expect(surface.shadow.map).toBeNull();
    expect(map).toHaveBeenCalledTimes(1);
    apply(dirty('a', 'SpotLight', 'p', { Shadows: false }, ['Shadows']));
    expect(ids(casters(scene))).toEqual(['b', 'z']);
    expect(lights(scene)).toEqual(all);
  });

  it('tier turun melepas map sekali, tier naik memulihkan prioritas, disposeScene melepas target + registry', () => {
    const { scene } = build(bundle(part('p'), ...['PointLight', 'SpotLight', 'SurfaceLight', 'SpotLight'].map((kind, i) =>
      node(`s${i}`, kind, 'p', { Brightness: 4 - i, Shadows: true }))), { qualityTier: 'desktop' });
    const all = lights(scene);
    const targets = all.flatMap((light) => light instanceof THREE.SpotLight ? [light.target] : []);
    const maps = all.map(mockShadowMap);
    applyShadowTier(scene, 'standard');
    expect(ids(casters(scene))).toEqual(['s0', 's1']);
    for (const [i, light] of all.entries()) {
      expect(maps[i]).toHaveBeenCalledTimes(1); // turun tier mengubah ukuran map yang masih boleh cast.
      expect(light.shadow.map).toBeNull();
    }
    expect(casters(scene).every((light) => light.shadow.mapSize.x === 512)).toBe(true);
    const standardMaps = casters(scene).map(mockShadowMap);
    applyShadowTier(scene, 'low');
    expect(casters(scene)).toEqual([]);
    expect(lights(scene)).toEqual(all);
    for (const map of standardMaps) expect(map).toHaveBeenCalledTimes(1);
    for (const target of targets) expect(target.parent).toBe(scene);
    applyShadowTier(scene, 'desktop');
    expect(casters(scene)).toEqual(all);
    expect(all.every((light) => light.shadow.mapSize.x === 1024)).toBe(true);
    const finalMaps = all.map(mockShadowMap);
    disposeScene(scene);
    disposeScene(scene);
    expect(lights(scene)).toEqual([]);
    for (const target of targets) expect(target.parent).toBeNull();
    for (const map of finalMaps) expect(map).toHaveBeenCalledTimes(1);
    expect(scene.userData.localLightRegistry).toBeUndefined();
    expect(scene.userData.pointLightCount).toBe(0);
    expect(scene.userData.localLightCount).toBe(0);
  });

  it('GlobalShadows bundle dan toggle Lighting kanonik runtime ikut kebijakan sun, bukan snapshot basi', () => {
    const { scene, apply } = build(bundle(node('lighting', 'Lighting', 'game', { GlobalShadows: false }), part('p'),
      node('spot', 'SpotLight', 'p', { Shadows: true }), node('point', 'PointLight', 'p', { Shadows: true })));
    const sun = scene.children.find((o) => o instanceof THREE.DirectionalLight)!;
    expect(sun.castShadow).toBe(false);
    expect(casters(scene)).toEqual([]);
    applyShadowTier(scene, 'desktop');
    expect(casters(scene)).toEqual([]);
    apply(dirty('lighting', 'Lighting', 'game', { GlobalShadows: true }, ['GlobalShadows']));
    expect(sun.castShadow).toBe(true);
    expect(ids(casters(scene))).toEqual(['point', 'spot']);
    const disposed = mockShadowMap(spot(scene, 'spot'));
    apply(dirty('lighting', 'Lighting', 'game', { GlobalShadows: false, ClockTime: 14 }, ['ClockTime']));
    expect(casters(scene)).toHaveLength(2);
    expect(disposed).not.toHaveBeenCalled();
    apply(dirty('lighting', 'Lighting', 'game', { GlobalShadows: false }, ['GlobalShadows']));
    expect(sun.castShadow).toBe(false);
    expect(casters(scene)).toEqual([]);
    expect(disposed).toHaveBeenCalledTimes(1);
  });
});

it('Instance.new/Clone Luau → replikasi + WorldBridge → renderer: update per-key dan lifecycle', async () => {
  const input = bundle(node('storage', 'ServerStorage', 'game'));
  const { scene, apply } = build(input);
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(input, { onOutput: (entry) => { if (entry.level === 'error') output.push(entry.message); } });
  const sink = { applyWorldDirty: (entries: readonly DirtyEntry[]) => apply(...entries) };
  const bridge = new WorldBridge(contexts, sink as WorldBridge['renderer'], new CharacterController(input));
  try {
    await bridge.syncInitial();
    await contexts.server.run(`
      local p = Instance.new("Part", workspace)
      p.Name = "Emitters"
      p.Size = Vector3.new(4, 6, 8)
      p.CFrame = CFrame.new(10, 5, 0)
      local spot = Instance.new("SpotLight", p)
      assert(spot.Range == 16 and spot.Face == Enum.NormalId.Front and spot.Angle == 90)
      spot.Name = "Spot"
      local surface = Instance.new("SurfaceLight", p)
      assert(surface.Range == 16 and not surface.Shadows)
      surface.Name = "Surface"
      local point = Instance.new("PointLight", p)
      assert(point.Range == 8)
      point.Name = "Point"
      local clone = surface:Clone()
      clone.Name = "Clone"
      clone.Parent = p
    `, 'lights-create');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(ids(lights(scene))).toEqual(['Clone', 'Point', 'Spot', 'Surface']);
    expectPose(spot(scene, 'Spot'), [10, 5, 0], [10, 5, -16], scene);
    expectPose(spot(scene, 'Surface'), [10, 5, -4], [10, 5, -20], scene);
    expect(casters(scene)).toEqual([]);

    await contexts.server.run(`
      assert(not pcall(function() workspace.Emitters.Spot.Angle = 0/0 end))
      workspace.Emitters.Spot.Face = Enum.NormalId.Right
      workspace.Emitters.Spot.Angle = 40
      workspace.Emitters.Spot.Shadows = true
      workspace.Emitters.Surface.Enabled = false
      workspace.Emitters.Point.Shadows = true
    `, 'lights-dirty');
    await contexts.syncReplication();
    await contexts.client.run(`
      local spot = workspace.Emitters.Spot
      assert(spot.Face == Enum.NormalId.Right and spot.Angle == 40 and spot.Shadows)
      spot.Brightness = 3
      spot.Color = Color3.new(0.25, 0.5, 1)
    `, 'lights-local');
    await bridge.flushDirty();
    const s = spot(scene, 'Spot');
    expectPose(s, [10, 5, 0], [26, 5, 0], scene);
    expect(s.angle).toBeCloseTo(Math.PI / 9);
    expect(s.intensity).toBe(72);
    expect(s.color.getHex()).toBe(new THREE.Color().setRGB(0.25, 0.5, 1, THREE.SRGBColorSpace).getHex());
    expect(ids(lights(scene))).toEqual(['Clone', 'Point', 'Spot']);
    expect(ids(casters(scene))).toEqual(['Point', 'Spot']);

    await contexts.server.run(`workspace.Emitters.Parent = game:GetService("ServerStorage")`, 'lights-storage');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(lights(scene)).toEqual([]);
    expect(s.target.parent).toBeNull();
    await contexts.server.run(`game:GetService("ServerStorage").Emitters.Parent = workspace`, 'lights-back');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(ids(lights(scene))).toEqual(['Clone', 'Point', 'Spot']);
    await contexts.server.run(`
      workspace.Emitters.Surface.Angle = 50
      workspace.Emitters.Surface.Face = Enum.NormalId.Bottom
      workspace.Emitters.Surface.Shadows = true
      workspace.Emitters.Surface.Parent = workspace.Emitters
      workspace.Emitters.Surface.Enabled = true
    `, 'surface-update');
    await contexts.syncReplication();
    await bridge.flushDirty();
    const surface = spot(scene, 'Surface');
    expectPose(surface, [10, 2, 0], [10, -14, 0], scene);
    expect(surface.angle).toBeCloseTo(THREE.MathUtils.degToRad((50 + 50 / 3) / 2));
    expect(casters(scene)).toContain(surface);
    await contexts.server.run(`workspace.Emitters:Destroy()`, 'lights-destroy');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(lights(scene)).toEqual([]);
    expect(output).toEqual([]);
  } finally { contexts.destroy(); }
});
