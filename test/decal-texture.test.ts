import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/decal-texture-bundle.json';
import { validateBundleSemantics, type PlaytestBundle } from '../src/bundle/validateBundle';
import { DataModelContext, type DirtyEntry } from '../src/luau/DataModel';
import { decalUV, type DecalPlanes } from '../src/render/decal';
import { applyDirtyToScene, buildScene, disposeScene } from '../src/render/scene';
import { surfaceFace } from '../src/render/worldGui';

const bundle = () => structuredClone(fixture) as PlaytestBundle;
const textureEntry = (id: string, props: DirtyEntry['props'], changed = Object.keys(props), more: Partial<DirtyEntry> = {}): DirtyEntry => ({
  id, name: id, className: 'Texture', inWorkspace: true, characterPart: false, destroyed: false,
  parentId: null, gui: false, positionChanged: false, changed, props, ...more,
});
const manager = (scene: THREE.Scene) => scene.userData.decals as DecalPlanes;
const camera = () => {
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  cam.position.set(0, 3, -20); cam.lookAt(0, 3, 0);
  return cam;
};
const mesh = (decals: DecalPlanes, index: number) => decals.group.children[index] as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
const exact = (r: ReturnType<typeof buildScene>['report']) => expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);

describe('Decal dan Texture lokal', () => {
  it.each([
    ['Front', [0, 0, -1], [6, 4], 1], ['Back', [0, 0, 1], [6, 4], 1],
    ['Left', [-1, 0, 0], [2, 4], 3], ['Right', [1, 0, 0], [2, 4], 3],
    ['Top', [0, 1, 0], [6, 2], 2], ['Bottom', [0, -1, 0], [6, 2], 2],
  ] as const)('muka %s memakai dimensi dan normal keluar', (name, normal, dimensions, half) => {
    const face = surfaceFace(name, [6, 4, 2]);
    expect([face.width, face.height]).toEqual(dimensions);
    expect(face.offset.length()).toBeCloseTo(half + 0.002);
    expect(new THREE.Vector3(0, 0, 1).applyQuaternion(face.rotation).distanceTo(new THREE.Vector3(...normal))).toBeLessThan(1e-10);
  });

  it('UV stretch vs repeat dan offset/rotasi dengan fallback finite', () => {
    const p = { StudsPerTileU: 3, StudsPerTileV: 0, OffsetStudsU: 1.5, OffsetStudsV: -1, Rotation: 90 };
    expect(decalUV(true, 6, 8, p)).toEqual({ repeatU: 2, repeatV: 4, offsetU: 0.5, offsetV: -0.5, rotation: Math.PI / 2, wrap: THREE.RepeatWrapping });
    expect(decalUV(false, 6, 8, p)).toEqual({ repeatU: 1, repeatV: 1, offsetU: 0, offsetV: 0, rotation: Math.PI / 2, wrap: THREE.ClampToEdgeWrapping });
    expect(decalUV(true, 6, 8, { StudsPerTileU: Infinity, OffsetStudsU: NaN }).repeatU).toBe(3);
  });

  it('fixture valid, parent boleh muncul belakangan, layer dan opacity menunda load', async () => {
    const input = bundle();
    expect(validateBundleSemantics(input)).toEqual([]);
    input.instances[3]!.properties!.Transparency = 1;
    const load = vi.fn(async (_url: string, _signal: AbortSignal) => new THREE.Texture());
    const built = buildScene(input, { loadDecalImage: load, resolveAssetUrl: (p) => `/served${p}` });
    const decals = manager(built.scene);
    const cam = camera();
    decals.setLayers({ enabled: false }); decals.update(cam); await decals.ready();
    expect(load).not.toHaveBeenCalled();
    expect(decals.stats()).toMatchObject({ total: 2, visible: 0 });
    decals.setLayers({ enabled: true, subtree: new Set(['right']) }); decals.update(cam); await decals.ready();
    expect(load).not.toHaveBeenCalled();
    decals.setLayers({ enabled: true, subtree: new Set(['left']) }); decals.update(cam); await decals.ready();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]?.[0]).toBe('/served/test/fixtures/assets-local/decal-checker.png');
    expect(decals.stats()).toMatchObject({ visible: 1, textures: 1 });
    decals.setLayers({ enabled: true });
    applyDirtyToScene(built.scene, built.objectsById, [textureEntry('tiled', { Transparency: 0.25, Color3: [1, 0.5, 0], ZIndex: 7 })]);
    await decals.ready();
    expect(load).toHaveBeenCalledTimes(1);
    expect(mesh(decals, 1).material.opacity).toBe(0.75);
    expect(mesh(decals, 1).material.color).toEqual(new THREE.Color().setRGB(1, 0.5, 0, THREE.SRGBColorSpace));
    expect(mesh(decals, 1).renderOrder).toBe(7);
    expect(mesh(decals, 1).material.map?.repeat.toArray()).toEqual([3, 2]);
    exact(built.report);
    disposeScene(built.scene);
  });

  it('ready menyeleksi ulang kamera dan layer warm tab tanpa update manual', async () => {
    const load = vi.fn(async () => new THREE.Texture());
    const built = buildScene(bundle(), { loadDecalImage: load });
    const decals = manager(built.scene);
    const front = camera();
    const back = camera(); back.position.z = 20; back.lookAt(0, 3, 0);
    decals.setLayers({ enabled: false });
    await decals.ready(front);
    decals.setLayers({ enabled: true });
    await decals.ready(back);
    expect(load).not.toHaveBeenCalled();
    expect(decals.stats().visible).toBe(0);
    decals.setLayers({ enabled: true, subtree: new Set(['right']) });
    await decals.ready(front);
    expect(load).toHaveBeenCalledTimes(1);
    expect(mesh(decals, 0).visible).toBe(false);
    expect(mesh(decals, 1).visible).toBe(true);
    disposeScene(built.scene);
  });

  it('warning runtime dihitung sekali per transisi ke alasan gagal', () => {
    const built = buildScene(bundle());
    const decals = manager(built.scene);
    const patch = (Texture: string) => applyDirtyToScene(built.scene, built.objectsById, [textureEntry('tiled', { Texture })]);
    patch('missing'); patch('missing');
    expect(decals.stats().warnings).toBe(1);
    patch('rbxassetid://424242');
    patch('missing');
    expect(decals.stats().warnings).toBe(2);
    disposeScene(built.scene);
  });

  it('aset kosong/hilang/placeholder/path tidak aman dan parent bukan part tidak punya plane', () => {
    const b = bundle();
    b.assets.push({ assetId: 'bad', placeholder: false, localPath: '//elsewhere/x.png' }, { assetId: 'placeholder', placeholder: true });
    for (const [i, asset] of ['', 'missing', 'bad', 'placeholder'].entries()) {
      b.instances.push({ id: `bad${i}`, className: 'Decal', name: 'Bad', parentId: 'left', properties: { Texture: asset } });
    }
    b.instances.push({ ...b.instances[2]!, id: 'orphan', parentId: 'game/workspace' });
    const built = buildScene(b);
    expect(manager(built.scene).stats().total).toBe(2);
    expect(built.report.warnings.filter((w) => w.code === 'decal-no-local-asset')).toHaveLength(4);
    expect(built.report.warnings.filter((w) => w.code === 'decal-no-part-parent')).toHaveLength(1);
    expect(built.report.byClass.Decal).toMatchObject({ rendered: 1, nonRendered: 5 });
    exact(built.report);
    disposeScene(built.scene);
  });

  it('dirty merge mengikuti rotasi, resize, pindah parent dan destroy tanpa snapshot basi', async () => {
    const built = buildScene(bundle(), { loadDecalImage: async () => new THREE.Texture() });
    const decals = manager(built.scene);
    const cam = camera(); decals.update(cam); await decals.ready();
    const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(textureEntry('tiled', { Face: 'Back', Transparency: 0.4 }, ['Face', 'Transparency', 'Parent'], { parentId: 'left' }));
    expect(mesh(decals, 1).visible).toBe(false);
    patch(textureEntry('left', {
      Size: [8, 6, 2], CFrame: { position: [-3, 3, 0], rotation: [-1, 0, 0, 0, 1, 0, 0, 0, -1] },
    }, ['Size', 'CFrame'], { className: 'Part' }));
    await decals.ready();
    expect(mesh(decals, 1).position.toArray()).toEqual([-3, 3, -1.002]);
    expect(mesh(decals, 1).scale.toArray()).toEqual([8, 6, 1]);
    patch(textureEntry('tiled', { Face: 'Front', Texture: 'missing', Transparency: 0 }, ['Texture'], { parentId: 'right' }));
    expect(decals.stats().total).toBe(1);
    patch(textureEntry('tiled', { Texture: 'rbxassetid://424242' }));
    await decals.ready();
    expect(mesh(decals, 1).material.opacity).toBe(0.6);
    expect(mesh(decals, 1).position.z).toBeCloseTo(-1.002);
    patch(textureEntry('left', {}, [], { className: 'Part', destroyed: true }));
    expect(decals.stats().visible).toBe(0);
    patch(textureEntry('tiled', {}, [], { destroyed: true }));
    expect(decals.stats().total).toBe(0);
    disposeScene(built.scene);
  });

  it('varian bersama hidup sampai referensi terakhir dan disposeScene idempoten', async () => {
    const b = bundle();
    b.instances.push({ ...b.instances[2]!, id: 'copy', parentId: 'right' });
    const base = new THREE.Texture();
    const baseDispose = vi.spyOn(base, 'dispose');
    const built = buildScene(b, { loadDecalImage: async () => base });
    const decals = manager(built.scene); decals.update(camera()); await decals.ready();
    const shared = mesh(decals, 0).material.map!;
    const dispose = vi.spyOn(shared, 'dispose');
    expect(mesh(decals, 2).material.map).toBe(shared);
    applyDirtyToScene(built.scene, built.objectsById, [textureEntry('copy', {}, [], { className: 'Decal', destroyed: true })]);
    expect(dispose).not.toHaveBeenCalled();
    expect(baseDispose).not.toHaveBeenCalled();
    disposeScene(built.scene); disposeScene(built.scene);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(baseDispose).toHaveBeenCalledTimes(1);
  });

  it('cap 64 menunda load decal terjauh dan load gagal dipindah bucket sekali', async () => {
    const b = bundle();
    b.instances.splice(2, 2);
    const p = b.instances.find((inst) => inst.id === 'left')!;
    for (let i = 0; i < 65; i++) {
      const assetId = `local-${i}`;
      b.assets.push({ assetId, placeholder: false, localPath: `/local-${i}.png` });
      b.instances.push({ ...p, id: `panel-${i}`, properties: { ...p.properties, CFrame: { $type: 'CFrame', value: { position: [0, 3, i], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } } } });
      b.instances.push({ id: `decal-${i}`, className: 'Decal', name: 'Decal', parentId: `panel-${i}`, properties: { Texture: assetId } });
    }
    const load = vi.fn(async (url: string) => {
      if (url === '/local-0.png') throw new Error('gagal');
      return new THREE.Texture();
    });
    const built = buildScene(b, { loadDecalImage: load });
    const decals = manager(built.scene); const cam = camera(); decals.update(cam);
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(64);
    expect(load.mock.calls.some(([url]) => url === '/local-64.png')).toBe(false);
    await decals.ready();
    expect(built.report.byClass.Decal).toMatchObject({ rendered: 64, nonRendered: 1 });
    exact(built.report);
    decals.update(cam); await decals.ready();
    expect(decals.stats().visible).toBe(64);
    expect(built.report.warnings.filter((w) => w.code === 'decal-image-load-failed')).toHaveLength(1);
    exact(built.report);
    disposeScene(built.scene);
  });

  it('Luau drainDirty mengirim Face, Color3 dan properti tile runtime', async () => {
    const ctx = await DataModelContext.create(bundle(), 'server', { hostFunctions: {}, onOutput: () => undefined });
    try {
      await ctx.run(`local t = workspace.RightPanel.Tiled
        t.Face = Enum.NormalId.Top
        t.Color3 = Color3.new(1, 0.5, 0)
        t.OffsetStudsV = -2
        t.Rotation = 30
        t.ZIndex = 3`, 'dirty-texture');
      const entry = (await ctx.drainDirty()).find((e) => e.id === 'tiled');
      expect(entry?.changed).toEqual(expect.arrayContaining(['Face', 'Color3', 'OffsetStudsV', 'Rotation', 'ZIndex']));
      expect(entry?.props).toMatchObject({ Face: 'Top', Color3: [1, 0.5, 0], OffsetStudsV: -2, Rotation: 30, ZIndex: 3, StudsPerTileU: 2 });
    } finally { ctx.destroy(); }
  });
});
