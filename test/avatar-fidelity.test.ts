import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { CharacterRig, avatarExtents, characterTriangleCount, rigOf } from '../src/character/avatar';
import { applyClothingUv, clothingRect, clothingUvRect } from '../src/character/clothing';
import { validateBundleSemantics, type PlaytestBundle } from '../src/bundle/validateBundle';
import { DataModelContext, type DirtyEntry } from '../src/luau/DataModel';
import { applyDirtyToScene, buildScene, disposeScene } from '../src/render/scene';
import fixture from './fixtures/avatar-fidelity-bundle.json';

const bundle = () => structuredClone(fixture) as PlaytestBundle;
const dirty = (id: string, className: string, parentId: string, props: DirtyEntry['props'] = {}, destroyed = false, changed?: string[]): DirtyEntry => ({
  id, className, parentId, name: id, props, destroyed, changed: changed ?? Object.keys(props), characterPart: false, inWorkspace: true, positionChanged: false, gui: false,
});
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
const standard = (mesh: THREE.Mesh) => mesh.material as THREE.MeshStandardMaterial;

it('template enam muka dan UV depan -Z tidak membalik sisi kiri avatar', () => {
  const faces = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
  const expected = [[231,74],[427,74],[361,74],[165,74],[231,8],[231,204]];
  expect(faces.map((face) => { const r = clothingRect('shirt', 'Torso', face)!; return [r.x, r.y]; })).toEqual(expected);
  for (const [shirt, pants, xs] of [
    ['RightArm', 'RightLeg', [217, 85, 19, 151, 217, 217]], ['LeftArm', 'LeftLeg', [308, 440, 374, 506, 308, 308]],
  ] as const) for (const [i, face] of faces.entries()) {
    const rect = { x: xs[i], y: i < 4 ? 355 : i === 4 ? 289 : 485, w: 64, h: i < 4 ? 128 : 64 };
    expect(clothingRect('shirt', shirt, face)).toEqual(rect);
    expect(clothingRect('pants', pants, face)).toEqual(rect);
  }
  expect(clothingRect('shirt', 'LeftLeg', 'front')).toBeNull();
  expect(clothingRect('pants', 'Head', 'front')).toBeNull();
  const geo = new THREE.BoxGeometry();
  applyClothingUv(geo, 'shirt', 'Torso');
  const uv = geo.getAttribute('uv');
  const front = clothingUvRect('shirt', 'Torso', 'front')!;
  expect(geo.getAttribute('position').getX(20)).toBeGreaterThan(geo.getAttribute('position').getX(21));
  expect(uv.getX(20)).toBeCloseTo(front.u1);
  expect(uv.getX(21)).toBeCloseTo(front.u0);
  expect(uv.getY(20)).toBeCloseTo(front.v1);
  geo.dispose();
});

it('rig mengelola pakaian, graphic, Handle, dan blob tanpa mengubah extents badan', () => {
  const rig = new CharacterRig({ contactShadow: 'standard' });
  const shirt = new THREE.Texture(), pants = new THREE.Texture(), graphic = new THREE.Texture();
  const release = [shirt, pants, graphic].map((tex) => vi.spyOn(tex, 'dispose'));
  rig.setClothing('pants', pants); rig.setClothing('shirt', shirt); rig.setGraphic(graphic);
  const torso = rig.limb('Torso');
  const mat = standard(torso);
  expect(mat.map).toBe(shirt);
  const shader = { uniforms: {}, fragmentShader: '#include <common>\n#include <map_fragment>' };
  mat.onBeforeCompile(shader as Parameters<typeof mat.onBeforeCompile>[0], {} as THREE.WebGLRenderer);
  expect(shader.uniforms).toMatchObject({ clothingUnder: { value: pants } });
  expect(shader.fragmentShader).toContain('mix(body, cloth.rgb, cloth.a)');
  const add = (id: 'Head' | 'Torso') => rig.addAccessory({ id, target: id, color: 0xffffff, size: new THREE.Vector3(1, 1, 1), offset: new THREE.Vector3(0, 1, 0) });
  const hat = add('Head'); const back = add('Torso');
  expect(hat.parent?.name).toBe('HeadPivot'); expect(back.parent?.name).toBe('TorsoPivot');
  expect(hat.position.y).toBe(1.75);
  expect(characterTriangleCount(rig.group)).toBe(100);
  const ext = avatarExtents(rig.group); expect(ext.x).toBeCloseTo(2); expect(ext.y).toBeCloseTo(5); expect(ext.z).toBeLessThanOrEqual(2);
  const blob = () => rig.group.children.find((obj) => obj.userData.contactShadow) as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  expect(blob().material.map!.image).toMatchObject({ width: 64 });
  expect(blob().geometry.parameters).toMatchObject({ width: 2.6, height: 2.6 });
  rig.updateContactShadow(5);
  expect(blob().position.y).toBeCloseTo(-7.47); expect(blob().material.opacity).toBeCloseTo(0.225); expect(blob().scale.x).toBeCloseTo(1.3);
  rig.updateContactShadow(null); expect(blob().visible).toBe(false);
  rig.updateContactShadow(13); expect(blob().visible).toBe(false);
  rig.setContactShadowTier('desktop'); rig.updateContactShadow(0);
  expect(blob().material.map!.image).toMatchObject({ width: 128 }); expect(blob().material.opacity).toBe(0.5);
  rig.setContactShadowTier('off'); expect(blob()).toBeUndefined();
  rig.removeAccessory('Head'); expect(hat.parent).toBeNull();
  rig.setClothing('shirt', null); expect(standard(torso).map).toBe(pants);
  rig.setClothing('pants', null); expect(standard(torso).map).toBeNull();
  rig.dispose(); rig.dispose(); for (const spy of release) expect(spy).toHaveBeenCalledTimes(1);
});

it('fixture NPC: aset lokal, placeholder cloud, Handle nyata, serta dirty pakaian dan Handle', async () => {
  const b = bundle(); expect(validateBundleSemantics(b)).toEqual([]);
  const images = new Map<string, THREE.Texture>();
  const load = vi.fn(async (url: string) => { const tex = new THREE.Texture(); images.set(url, tex); return tex; });
  const imported = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  const built = buildScene(b, { loadDecalImage: load, loadMeshObject: async () => imported });
  await built.ready;
  expect(built.report.characterRigs).toBe(2);
  expect(built.report.rendered + built.report.fallback + built.report.nonRendered).toBe(built.report.total);
  expect(load.mock.calls.map(([url]) => url).sort()).toEqual(['face-decal', 'graphic', 'pants-template', 'shirt-template'].map((file) => `/test/fixtures/assets-local/${file}.png`));
  const npc = rigOf(built.objectsById.get('npc1Torso')!)!;
  const other = rigOf(built.objectsById.get('npc2Torso')!)!;
  expect(standard(other.limb('Torso')).map).toBeNull();
  expect(built.report.warnings).toContainEqual(expect.objectContaining({ code: 'clothing-placeholder', instanceId: 'npc2shirt' }));
  const head = npc.limb('Head').material as THREE.MeshStandardMaterial[];
  expect(head[0]!.map).toBeNull(); expect(head[5]!.map).toBeNull();
  expect(npc.group.getObjectByName('AccessoryHandle:hat')?.parent?.name).toBe('HeadPivot');
  expect(npc.group.getObjectByName('AccessoryHandle:backpack')?.parent?.name).toBe('TorsoPivot');
  expect(imported.parent).not.toBeNull();
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const shirt = images.get('/test/fixtures/assets-local/shirt-template.png')!;
  const release = vi.spyOn(shirt, 'dispose');
  patch(dirty('npc1shirt', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://fixture-pants' }));
  await Promise.resolve();
  expect(standard(npc.limb('LeftArm')).map).toBe(images.get('/test/fixtures/assets-local/pants-template.png'));
  expect(release).toHaveBeenCalledTimes(1);
  patch(dirty('npc1shirt', 'Shirt', 'npc1', {}, true)); expect(standard(npc.limb('LeftArm')).map).toBeNull();
  const hat = npc.group.getObjectByName('AccessoryHandle:hat')!;
  const hatMesh = hat.children[0] as THREE.Mesh;
  const dispose = vi.spyOn(hatMesh.geometry, 'dispose');
  patch(dirty('hat-handle', 'Part', 'hat', { Transparency: 0.5, Color: [0, 1, 0], Size: [2.9, .32, 1.35] }));
  expect(standard(hatMesh).opacity).toBe(0.5); expect(standard(hatMesh).color.g).toBe(1); expect(hat.scale.x).toBe(2);
  patch(dirty('hat', 'Accessory', 'npc1', {}, true)); expect(hat.parent).toBeNull(); expect(dispose).toHaveBeenCalledTimes(1);
  patch(dirty('runtime', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://fixture-shirt' }));
  await Promise.resolve(); expect(standard(npc.limb('LeftArm')).map).not.toBeNull();
  disposeScene(built.scene);
});

it('aset pakaian yang resolve setelah dispose tidak terpasang dan dilepas', async () => {
  const pending: Array<(texture: THREE.Texture) => void> = [];
  const built = buildScene(bundle(), { loadDecalImage: () => new Promise((resolve) => pending.push(resolve)), loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry()) });
  await Promise.resolve();
  disposeScene(built.scene);
  const releases = pending.map((resolve) => { const tex = new THREE.Texture(); const spy = vi.spyOn(tex, 'dispose'); resolve(tex); return spy; });
  await built.ready;
  expect(releases).toHaveLength(4);
  for (const spy of releases) expect(spy).toHaveBeenCalledTimes(1);
});

it('kontrak exporter, DataModel dan save-back mencakup kelas avatar; dirty Luau membawa assetId', async () => {
  for (const file of ['tools/exporter/export.luau', 'src/luau/bootstrap/datamodel.luau', 'tools/save-back/rojoProject.mjs']) {
    const source = readFileSync(file).toString();
    for (const prop of ['ShirtTemplate', 'PantsTemplate', 'Graphic', 'AccessoryType', 'TorsoColor3', 'LeftLegColor']) expect(source).toContain(prop);
  }
  const ctx = await DataModelContext.create(bundle(), 'server', { hostFunctions: {}, onOutput: () => undefined });
  try {
    await ctx.run('workspace.npc1.Shirt.ShirtTemplate = "rbxassetid://fixture-pants"', 'shirt-dirty');
    expect((await ctx.drainDirty()).find((entry) => entry.id === 'npc1shirt')).toMatchObject({ changed: ['ShirtTemplate'], props: { ShirtTemplate: 'rbxassetid://fixture-pants' } });
    await ctx.run('workspace.npc1.Shirt.Parent = workspace.npc2', 'shirt-transfer');
    const transfer = (await ctx.drainDirty()).find((entry) => entry.id === 'npc1shirt');
    expect(transfer?.parentId).toBe('npc2');
    expect(transfer?.changed).toContain('Parent');
  } finally { ctx.destroy(); }
});

it('transfer Shirt A->B membatalkan load tertunda A dan memasang di B (Dot PR65)', async () => {
  const calls: { signal: AbortSignal; resolve: (tex: THREE.Texture) => void }[] = [];
  const built = buildScene(bundle(), {
    loadDecalImage: (url, signal) => url.includes('shirt-template')
      ? new Promise<THREE.Texture>((resolve) => calls.push({ signal, resolve }))
      : Promise.resolve(new THREE.Texture()),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  expect(calls).toHaveLength(1);
  // Reparent saat load A masih tertunda.
  patch(dirty('npc1shirt', 'Shirt', 'npc2', {}, false, ['Parent']));
  expect(calls).toHaveLength(2);
  expect(calls[0]!.signal.aborted).toBe(true);
  expect(standard(npc1.limb('LeftArm')).map).toBeNull();
  expect(standard(npc2.limb('LeftArm')).map).toBeNull();
  // Hasil terlambat load A dibuang + di-dispose, tidak tampil di mana pun.
  // (`ready` tidak di-await di sini: snapshot-nya ikut menunggu job B.)
  const texA = new THREE.Texture(); const releaseA = vi.spyOn(texA, 'dispose');
  calls[0]!.resolve(texA);
  await flush();
  expect(releaseA).toHaveBeenCalledTimes(1);
  expect(standard(npc1.limb('LeftArm')).map).toBeNull();
  expect(standard(npc2.limb('LeftArm')).map).toBeNull();
  // Load B yang menang tampil hanya di B.
  const texB = new THREE.Texture(); const releaseB = vi.spyOn(texB, 'dispose');
  calls[1]!.resolve(texB);
  await flush(); await built.ready;
  expect(standard(npc2.limb('LeftArm')).map).toBe(texB);
  expect(standard(npc1.limb('LeftArm')).map).toBeNull();
  // Lepas ke non-rig: slot B kosong, tekstur disimpan entri (loop2).
  patch(dirty('npc1shirt', 'Shirt', 'game/workspace', {}, false, ['Parent']));
  expect(standard(npc2.limb('LeftArm')).map).toBeNull();
  expect(releaseB).not.toHaveBeenCalled();
  expect(calls).toHaveLength(2);
  // Pasang lagi ke A: tekstur yang sama tampil lagi tanpa reload.
  patch(dirty('npc1shirt', 'Shirt', 'npc1', {}, false, ['Parent']));
  expect(calls).toHaveLength(2);
  expect(standard(npc1.limb('LeftArm')).map).toBe(texB);
  disposeScene(built.scene);
  expect(releaseB).toHaveBeenCalledTimes(1);
});

it('slot sejenis: pemenang deterministik walau load terbalik, destroy inaktif aman (Dot PR65)', async () => {
  const b = bundle();
  for (const suffix of ['a', 'b', 'c']) {
    b.assets.push({ assetId: `rbxassetid://shirt-${suffix}`, placeholder: false, localPath: `/shirt-${suffix}.png` });
  }
  b.instances.find((i) => i.id === 'npc1shirt')!.properties = { ShirtTemplate: 'rbxassetid://shirt-a' };
  b.instances.push(
    { id: 'shirt2', className: 'Shirt', name: 'Shirt', parentId: 'npc1', properties: { ShirtTemplate: 'rbxassetid://shirt-b' } },
    { id: 'shirt3', className: 'Shirt', name: 'Shirt', parentId: 'npc1', properties: { ShirtTemplate: 'rbxassetid://shirt-c' } },
  );
  const calls = new Map<string, (tex: THREE.Texture) => void>();
  const built = buildScene(b, {
    loadDecalImage: (url) => url.startsWith('/shirt-')
      ? new Promise<THREE.Texture>((resolve) => calls.set(url, resolve))
      : Promise.resolve(new THREE.Texture()),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  const npc = rigOf(built.objectsById.get('npc1Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  expect([...calls.keys()].sort()).toEqual(['/shirt-a.png', '/shirt-b.png', '/shirt-c.png']);
  const texA = new THREE.Texture(), texB = new THREE.Texture(), texC = new THREE.Texture();
  const release = [texA, texB, texC].map((tex) => vi.spyOn(tex, 'dispose'));
  // Pemenang (terakhir di bundle) selesai duluan, lalu yang kalah:
  // urutan selesai load tidak boleh mengganti pemenang.
  calls.get('/shirt-c.png')!(texC); await flush();
  expect(standard(npc.limb('LeftArm')).map).toBe(texC);
  calls.get('/shirt-a.png')!(texA); await flush();
  calls.get('/shirt-b.png')!(texB); await flush();
  expect(standard(npc.limb('LeftArm')).map).toBe(texC);
  await built.ready;
  expect(built.report.rendered + built.report.fallback + built.report.nonRendered).toBe(built.report.total);
  expect(built.report.byClass.Shirt).toEqual({ rendered: 1, fallback: 1, nonRendered: 2 });
  expect(built.report.warnings.filter((w) => w.code === 'clothing-duplicate-inactive').map((w) => w.instanceId).sort())
    .toEqual(['npc1shirt', 'shirt2']);
  // Destroy inaktif: pemenang utuh, tekstur inaktif dilepas sekali.
  patch(dirty('shirt2', 'Shirt', 'npc1', {}, true));
  expect(standard(npc.limb('LeftArm')).map).toBe(texC);
  expect(release[1]).toHaveBeenCalledTimes(1);
  expect(release[2]).not.toHaveBeenCalled();
  // Destroy pemenang: pemenang berikutnya (simpanan) tampil.
  patch(dirty('shirt3', 'Shirt', 'npc1', {}, true));
  expect(standard(npc.limb('LeftArm')).map).toBe(texA);
  expect(release[2]).toHaveBeenCalledTimes(1);
  disposeScene(built.scene);
  expect(release[0]).toHaveBeenCalledTimes(1);
});

it('publish MeshPart aksesori tertunda memakai dirty Color/Transparency/Size terakhir persis (Dot PR65)', async () => {
  let resolveMesh!: (obj: THREE.Object3D) => void;
  const built = buildScene(bundle(), {
    loadDecalImage: async () => new THREE.Texture(),
    loadMeshObject: () => new Promise<THREE.Object3D>((resolve) => { resolveMesh = resolve; }),
  });
  await flush();
  const npc = rigOf(built.objectsById.get('npc1Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  // Dua dirty selama mesh dimuat; yang terakhir yang berlaku.
  patch(dirty('back-handle', 'MeshPart', 'backpack',
    { Color: [0.1, 0.2, 0.3], Transparency: 0.25, Size: [0.9, 1.3, 0.5] }));
  patch(dirty('back-handle', 'MeshPart', 'backpack',
    { Color: [0.25, 0.5, 0.75], Transparency: 0.625, Size: [1.8, 0.65, 1.5] }));
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.3, 0.5),
    new THREE.MeshStandardMaterial({ color: 0xffffff }));
  resolveMesh(mesh);
  await built.ready;
  const holder = npc.group.getObjectByName('AccessoryHandle:backpack')!;
  expect(holder.getObjectById(mesh.id)).toBe(mesh);
  // Anchor mempertahankan skala Handle untuk rig, mesh refit uniform sendiri.
  expect(holder.scale.x).toBeCloseTo(2, 12);
  expect(holder.scale.y).toBeCloseTo(0.5, 12);
  expect(holder.scale.z).toBeCloseTo(3, 12);
  const mat = standard(mesh);
  expect(mat.opacity).toBe(0.375);
  expect(mat.transparent).toBe(true);
  expect(mat.depthWrite).toBe(false);
  const expected = new THREE.Color().setRGB(0.25, 0.5, 0.75, THREE.SRGBColorSpace);
  expect(mat.color.r).toBe(expected.r);
  expect(mat.color.g).toBe(expected.g);
  expect(mat.color.b).toBe(expected.b);
  disposeScene(built.scene);
});

it('publish MeshPart umum tertunda memakai dirty terakhir; destroy saat tertunda tidak bangkit (Dot PR65)', async () => {
  const b = bundle();
  b.instances = b.instances.filter((i) => i.id !== 'backpack' && i.id !== 'back-handle');
  const meshInst = (id: string, x: number) => ({
    id, className: 'MeshPart', name: id, parentId: 'game/workspace',
    properties: {
      Size: { $type: 'Vector3', value: [2, 2, 2] },
      CFrame: { $type: 'CFrame', value: { position: [x, 5, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      Anchored: true, MeshId: 'rbxassetid://fixture-mesh',
      Color: { $type: 'Color3', value: [1, 0, 0] },
    },
  });
  b.instances.push(meshInst('delayed-mesh', 0) as never, meshInst('delayed-gone', 4) as never);
  const resolvers: ((obj: THREE.Object3D) => void)[] = [];
  const built = buildScene(b, {
    loadDecalImage: async () => new THREE.Texture(),
    loadMeshObject: () => new Promise<THREE.Object3D>((resolve) => resolvers.push(resolve)),
  });
  await flush();
  expect(resolvers).toHaveLength(2);
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  patch(dirty('delayed-mesh', 'MeshPart', 'game/workspace',
    { Color: [0.25, 0.5, 0.75], Transparency: 0.625, Size: [4, 1, 6] }));
  patch(dirty('delayed-gone', 'MeshPart', 'game/workspace', {}, true));
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshStandardMaterial({ color: 0xffffff }));
  const gone = new THREE.Mesh(new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial());
  const goneGeo = vi.spyOn(gone.geometry, 'dispose');
  const goneMat = vi.spyOn(standard(gone), 'dispose');
  // Registry memulai job berdasarkan id: delayed-gone sebelum delayed-mesh.
  resolvers[0]!(gone);
  resolvers[1]!(mesh);
  await built.ready;
  const holder = built.objectsById.get('delayed-mesh')!;
  expect(holder.scale.x).toBeCloseTo(2, 12);
  expect(holder.scale.y).toBeCloseTo(0.5, 12);
  expect(holder.scale.z).toBeCloseTo(3, 12);
  expect(built.scene.getObjectById(mesh.id)).toBe(mesh);
  const mat = standard(mesh);
  expect(mat.opacity).toBe(0.375);
  expect(mat.transparent).toBe(true);
  const expected = new THREE.Color().setRGB(0.25, 0.5, 0.75, THREE.SRGBColorSpace);
  expect(mat.color.r).toBeCloseTo(expected.r, 12);
  expect(mat.color.g).toBeCloseTo(expected.g, 12);
  expect(mat.color.b).toBeCloseTo(expected.b, 12);
  expect(built.objectsById.has('delayed-gone')).toBe(false);
  expect(gone.parent).toBeNull();
  expect(goneGeo).toHaveBeenCalledTimes(1);
  expect(goneMat).toHaveBeenCalledTimes(1);
  disposeScene(built.scene);
});

it('Shirt tampil A kalah dari B: destroy/pindah B mengembalikan A persis tanpa reload (Dot PR65 loop2)', async () => {
  const loaded: { url: string; tex: THREE.Texture; release: ReturnType<typeof vi.spyOn> }[] = [];
  const built = buildScene(bundle(), {
    loadDecalImage: async (url) => {
      const tex = new THREE.Texture();
      loaded.push({ url, tex, release: vi.spyOn(tex, 'dispose') });
      return tex;
    },
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  await built.ready;
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const map1 = () => standard(npc1.limb('LeftArm')).map;
  const map2 = () => standard(npc2.limb('LeftArm')).map;
  const texA = loaded.find((l) => l.url.includes('shirt-template'))!;
  expect(map1()).toBe(texA.tex);
  // B runtime menang atas A yang sedang tampil: A disimpan, tidak di-dispose.
  patch(dirty('shirtB', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://fixture-pants' }));
  await flush();
  const texB = loaded.at(-1)!;
  expect(map1()).toBe(texB.tex);
  expect(texA.release).not.toHaveBeenCalled();
  // Destroy B: A terpilih lagi persis, B dilepas tepat sekali.
  patch(dirty('shirtB', 'Shirt', 'npc1', {}, true));
  expect(map1()).toBe(texA.tex);
  expect(texB.release).toHaveBeenCalledTimes(1);
  expect(texA.release).not.toHaveBeenCalled();
  // C menang, lalu pindah ke npc2: A kembali di npc1, C tampil di npc2.
  patch(dirty('shirtC', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://fixture-shirt' }));
  await flush();
  const texC = loaded.at(-1)!;
  expect(map1()).toBe(texC.tex);
  patch(dirty('shirtC', 'Shirt', 'npc2', {}, false, ['Parent']));
  expect(map1()).toBe(texA.tex);
  expect(map2()).toBe(texC.tex);
  expect(texA.release).not.toHaveBeenCalled();
  expect(texC.release).not.toHaveBeenCalled();
  // Detach C ke Workspace lalu pasang lagi: tekstur sama, tanpa reload.
  const callsBefore = loaded.length;
  patch(dirty('shirtC', 'Shirt', 'game/workspace', {}, false, ['Parent']));
  expect(map2()).toBeNull();
  expect(texC.release).not.toHaveBeenCalled();
  patch(dirty('shirtC', 'Shirt', 'npc1', {}, false, ['Parent']));
  expect(loaded).toHaveLength(callsBefore);
  expect(map1()).toBe(texC.tex);
  patch(dirty('shirtC', 'Shirt', 'npc1', {}, true));
  expect(map1()).toBe(texA.tex);
  expect(texC.release).toHaveBeenCalledTimes(1);
  // Graphic memakai kepemilikan yang sama.
  const graphicMap = () => (npc1.group.getObjectByName('ShirtGraphic') as THREE.Mesh).material as THREE.MeshStandardMaterial;
  const texG = loaded.find((l) => l.url.includes('graphic'))!;
  expect(graphicMap().map).toBe(texG.tex);
  patch(dirty('graphicB', 'ShirtGraphic', 'npc1', { Graphic: 'rbxassetid://fixture-graphic' }));
  await flush();
  const texG2 = loaded.at(-1)!;
  expect(graphicMap().map).toBe(texG2.tex);
  expect(texG.release).not.toHaveBeenCalled();
  patch(dirty('graphicB', 'ShirtGraphic', 'npc1', {}, true));
  expect(graphicMap().map).toBe(texG.tex);
  expect(texG2.release).toHaveBeenCalledTimes(1);
  disposeScene(built.scene);
  for (const l of loaded) expect(l.release).toHaveBeenCalledTimes(1);
});

it('Accessory Parent pindah/detach: pending terinvalidasi, attached di-rebind persis (Dot PR65 loop2)', async () => {
  const built = buildScene(bundle(), {
    loadDecalImage: async () => new THREE.Texture(),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  await built.ready;
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const handle = (id: string, parentId: string, props: DirtyEntry['props'] = {}) =>
    ({ ...dirty(id, 'Part', parentId, props), name: 'Handle' });
  // Attached authored: holder yang sama pindah npc1 -> npc2 -> Workspace -> npc1.
  const hat = npc1.group.getObjectByName('AccessoryHandle:hat')!;
  const hatGeo = vi.spyOn((hat.children[0] as THREE.Mesh).geometry, 'dispose');
  patch(dirty('hat', 'Accessory', 'npc2', {}, false, ['Parent']));
  expect(npc2.group.getObjectByName('AccessoryHandle:hat')).toBe(hat);
  expect(npc1.group.getObjectByName('AccessoryHandle:hat')).toBeUndefined();
  expect(hat.parent?.name).toBe('HeadPivot');
  expect(hatGeo).not.toHaveBeenCalled();
  patch(dirty('hat', 'Accessory', 'game/workspace', {}, false, ['Parent']));
  expect(hat.parent).toBeNull();
  expect(npc2.group.getObjectByName('AccessoryHandle:hat')).toBeUndefined();
  expect(hatGeo).not.toHaveBeenCalled();
  // Dirty Handle saat detach tetap tercatat dan ikut reattach.
  patch(dirty('hat-handle', 'Part', 'hat', { Size: [2.9, 0.32, 1.35], Color: [0, 1, 0] }));
  patch(dirty('hat', 'Accessory', 'npc1', {}, false, ['Parent']));
  expect(npc1.group.getObjectByName('AccessoryHandle:hat')).toBe(hat);
  expect(hat.scale.x).toBe(2);
  expect(standard(hat.children[0] as THREE.Mesh).color.g).toBe(1);
  // Pending runtime pindah sebelum Handle tiba: Handle menempel di rig tujuan.
  patch(dirty('acc1', 'Accessory', 'npc1', { AccessoryType: 'Hat' }));
  patch(dirty('acc1', 'Accessory', 'npc2', {}, false, ['Parent']));
  patch(handle('acc1-handle', 'acc1', { Size: [1, 1, 1], Color: [1, 0, 0] }));
  const acc1 = npc2.group.getObjectByName('AccessoryHandle:acc1')!;
  expect(acc1).toBeDefined();
  expect(npc1.group.getObjectByName('AccessoryHandle:acc1')).toBeUndefined();
  patch(dirty('acc1', 'Accessory', 'game/workspace', {}, false, ['Parent']));
  expect(acc1.parent).toBeNull();
  patch(dirty('acc1', 'Accessory', 'npc1', {}, false, ['Parent']));
  expect(npc1.group.getObjectByName('AccessoryHandle:acc1')).toBe(acc1);
  // Pending detach sebelum Handle tiba: Handle tidak menempel di rig lama;
  // reattach memasangnya dengan snapshot Handle terakhir.
  patch(dirty('acc2', 'Accessory', 'npc1', { AccessoryType: 'Hat' }));
  patch(dirty('acc2', 'Accessory', 'game/workspace', {}, false, ['Parent']));
  patch(handle('acc2-handle', 'acc2', { Size: [2, 1, 1], Color: [1, 0, 0] }));
  expect(npc1.group.getObjectByName('AccessoryHandle:acc2')).toBeUndefined();
  expect(npc2.group.getObjectByName('AccessoryHandle:acc2')).toBeUndefined();
  patch(handle('acc2-handle', 'acc2', { Color: [0, 1, 0] }));
  patch(dirty('acc2', 'Accessory', 'npc2', {}, false, ['Parent']));
  const acc2 = npc2.group.getObjectByName('AccessoryHandle:acc2')!;
  expect(acc2).toBeDefined();
  expect(standard(acc2.children[0] as THREE.Mesh).color.g).toBe(1);
  expect((acc2.children[0] as THREE.Mesh).geometry).toBeInstanceOf(THREE.BoxGeometry);
  // Destroy sesudah rebind melepas geometri tepat sekali.
  patch(dirty('hat', 'Accessory', 'npc1', {}, true));
  expect(hat.parent).toBeNull();
  expect(hatGeo).toHaveBeenCalledTimes(1);
  patch(dirty('acc1', 'Accessory', 'npc1', {}, true));
  patch(dirty('acc2', 'Accessory', 'npc2', {}, true));
  expect(acc1.parent).toBeNull();
  expect(acc2.parent).toBeNull();
  disposeScene(built.scene);
  expect(hatGeo).toHaveBeenCalledTimes(1);
});

it('mesh aksesori tertunda mengikuti Parent: pindah B dan detach-reattach (Dot PR65 loop2)', async () => {
  const build = () => {
    const resolvers: ((obj: THREE.Object3D) => void)[] = [];
    const built = buildScene(bundle(), {
      loadDecalImage: async () => new THREE.Texture(),
      loadMeshObject: () => new Promise<THREE.Object3D>((resolve) => { resolvers.push(resolve); }),
    });
    // Antrean per generasi load: resolver lama tidak boleh
    // ikut menunjuk load tujuan sesudah Handle pindah.
    return { built, resolveMesh: (obj: THREE.Object3D) => resolvers.shift()!(obj) };
  };
  // Pindah A->B selama mesh dimuat: publish di B, bukan A.
  {
    const { built, resolveMesh } = build();
    await flush();
    const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
    const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('backpack', 'Accessory', 'npc2', {}, false, ['Parent'])]);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.3, 0.5),
      new THREE.MeshStandardMaterial());
    resolveMesh(mesh);
    await built.ready;
    expect(npc2.group.getObjectByName('AccessoryHandle:backpack')!.getObjectById(mesh.id)).toBe(mesh);
    expect(npc1.group.getObjectByName('AccessoryHandle:backpack')).toBeUndefined();
    disposeScene(built.scene);
  }
  // Detach selama mesh dimuat: mesh disimpan, reattach memasangnya
  // dengan dirty terakhir persis.
  {
    const { built, resolveMesh } = build();
    await flush();
    const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
    const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
    const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('backpack', 'Accessory', 'game/workspace', {}, false, ['Parent']));
    patch(dirty('back-handle', 'MeshPart', 'backpack',
      { Color: [0.25, 0.5, 0.75], Transparency: 0.625, Size: [1.8, 0.65, 1.5] }));
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.3, 0.5),
      new THREE.MeshStandardMaterial({ color: 0xffffff }));
    const meshGeo = vi.spyOn(mesh.geometry, 'dispose');
    resolveMesh(mesh);
    await built.ready;
    expect(npc1.group.getObjectByName('AccessoryHandle:backpack')).toBeUndefined();
    expect(npc2.group.getObjectByName('AccessoryHandle:backpack')).toBeUndefined();
    expect(mesh.parent).toBeNull();
    patch(dirty('backpack', 'Accessory', 'npc2', {}, false, ['Parent']));
    const holder = npc2.group.getObjectByName('AccessoryHandle:backpack')!;
    expect(holder.getObjectById(mesh.id)).toBe(mesh);
    expect(holder.scale.x).toBeCloseTo(2, 12);
    expect(holder.scale.y).toBeCloseTo(0.5, 12);
    expect(holder.scale.z).toBeCloseTo(3, 12);
    expect(standard(mesh).opacity).toBe(0.375);
    const expected = new THREE.Color().setRGB(0.25, 0.5, 0.75, THREE.SRGBColorSpace);
    expect(standard(mesh).color.r).toBeCloseTo(expected.r, 12);
    expect(standard(mesh).color.g).toBeCloseTo(expected.g, 12);
    expect(standard(mesh).color.b).toBeCloseTo(expected.b, 12);
    patch(dirty('backpack', 'Accessory', 'npc2', {}, true));
    expect(meshGeo).toHaveBeenCalledTimes(1);
    disposeScene(built.scene);
    expect(meshGeo).toHaveBeenCalledTimes(1);
  }
});

it('ready mencakup job pengganti yang berjalan saat diakses; capture sesudahnya melihat hasil (Dot PR65 loop2)', async () => {
  const b = bundle();
  b.assets.push({ assetId: 'rbxassetid://fixture-shirt-b', placeholder: false, localPath: '/shirt-b.png' });
  const calls: ((tex: THREE.Texture) => void)[] = [];
  const built = buildScene(b, {
    loadDecalImage: (url) => url.includes('shirt-template') || url.includes('shirt-b')
      ? new Promise<THREE.Texture>((resolve) => calls.push(resolve))
      : Promise.resolve(new THREE.Texture()),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  const npc = rigOf(built.objectsById.get('npc1Torso')!)!;
  const map = () => standard(npc.limb('LeftArm')).map;
  const texA = new THREE.Texture(); const releaseA = vi.spyOn(texA, 'dispose');
  calls[0]!(texA);
  await built.ready;
  expect(map()).toBe(texA);
  // Boundary: snapshot yang diakses SEBELUM job pengganti dimulai
  // tidak ikut menunggunya.
  const staleReady = built.ready;
  applyDirtyToScene(built.scene, built.objectsById,
    [dirty('npc1shirt', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://fixture-shirt-b' })]);
  expect(calls).toHaveLength(2);
  await staleReady;
  expect(map()).toBe(texA);
  // Akses sesudah dirty flush: ready menunggu job pengganti, dan
  // capture sesudah await melihat tekstur baru.
  let settled = false;
  const freshReady = built.ready.then(() => { settled = true; });
  await flush();
  expect(settled).toBe(false);
  expect(map()).toBe(texA);
  const texB = new THREE.Texture(); const releaseB = vi.spyOn(texB, 'dispose');
  calls[1]!(texB);
  await freshReady;
  expect(settled).toBe(true);
  expect(map()).toBe(texB);
  expect(releaseA).toHaveBeenCalledTimes(1);
  // Job yang dibatalkan destroy tidak memblokir snapshot berikutnya;
  // hasil terlambatnya tetap dibuang + di-dispose.
  applyDirtyToScene(built.scene, built.objectsById,
    [dirty('npc1shirt', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://fixture-shirt' })]);
  expect(calls).toHaveLength(3);
  applyDirtyToScene(built.scene, built.objectsById,
    [dirty('npc1shirt', 'Shirt', 'npc1', {}, true)]);
  await built.ready;
  expect(map()).toBeNull();
  expect(releaseB).toHaveBeenCalledTimes(1);
  const texC = new THREE.Texture(); const releaseC = vi.spyOn(texC, 'dispose');
  calls[2]!(texC);
  await flush();
  expect(releaseC).toHaveBeenCalledTimes(1);
  expect(map()).toBeNull();
  disposeScene(built.scene);
  expect(releaseB).toHaveBeenCalledTimes(1);
});

it('template settle tidak reload; Parent saja sesudah load pengganti batal tetap memuat yang diinginkan (Dot PR65 loop3)', async () => {
  const b = bundle();
  b.assets.push({ assetId: 'rbxassetid://shirt-b', placeholder: false, localPath: '/shirt-b.png' });
  const calls: { url: string; signal: AbortSignal; resolve: (tex: THREE.Texture) => void }[] = [];
  const built = buildScene(b, {
    loadDecalImage: (url, signal) => url.includes('shirt-template') || url.includes('shirt-b')
      ? new Promise<THREE.Texture>((resolve) => calls.push({ url, signal, resolve }))
      : Promise.resolve(new THREE.Texture()),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const map1 = () => standard(npc1.limb('LeftArm')).map;
  const map2 = () => standard(npc2.limb('LeftArm')).map;
  const tex = () => { const t = new THREE.Texture(); return { t, release: vi.spyOn(t, 'dispose') }; };
  const a = tex(); calls[0]!.resolve(a.t);
  await built.ready;
  expect(map1()).toBe(a.t);
  // Tag template assetId yang sudah settle: tidak reload.
  patch(dirty('npc1shirt', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://fixture-shirt' }));
  expect(calls).toHaveLength(1);
  expect(map1()).toBe(a.t);
  // Ganti ke B (tertunda, A tetap tampil), lalu pindah Parent saja
  // ke npc2: load B lama dibatalkan, load B baru dimulai di npc2,
  // A tampil sementara di npc2.
  patch(dirty('npc1shirt', 'Shirt', 'npc1', { ShirtTemplate: 'rbxassetid://shirt-b' }));
  expect(calls).toHaveLength(2);
  expect(map1()).toBe(a.t);
  patch(dirty('npc1shirt', 'Shirt', 'npc2', {}, false, ['Parent']));
  expect(calls).toHaveLength(3);
  expect(calls[2]!.url).toContain('shirt-b');
  expect(calls[1]!.signal.aborted).toBe(true);
  expect(map1()).toBeNull();
  expect(map2()).toBe(a.t);
  // Hasil terlambat load B yang dibatalkan dibuang + di-dispose.
  const lateB = tex(); calls[1]!.resolve(lateB.t);
  await flush();
  expect(lateB.release).toHaveBeenCalledTimes(1);
  expect(map2()).toBe(a.t);
  expect(a.release).not.toHaveBeenCalled();
  // B settle di npc2: A dilepas tepat sekali.
  const bTex = tex(); calls[2]!.resolve(bTex.t);
  await flush();
  expect(map2()).toBe(bTex.t);
  expect(a.release).toHaveBeenCalledTimes(1);
  // Ganti ke A tertunda lalu tag kembali ke B yang settle: load A
  // dibatalkan, B tetap tampil tanpa reload.
  patch(dirty('npc1shirt', 'Shirt', 'npc2', { ShirtTemplate: 'rbxassetid://fixture-shirt' }));
  expect(calls).toHaveLength(4);
  patch(dirty('npc1shirt', 'Shirt', 'npc2', { ShirtTemplate: 'rbxassetid://shirt-b' }));
  expect(calls).toHaveLength(4);
  expect(calls[3]!.signal.aborted).toBe(true);
  expect(map2()).toBe(bTex.t);
  const lateA = tex(); calls[3]!.resolve(lateA.t);
  await flush();
  expect(lateA.release).toHaveBeenCalledTimes(1);
  expect(map2()).toBe(bTex.t);
  expect(bTex.release).not.toHaveBeenCalled();
  // Interleave detach: ganti ke A tertunda, detach Parent saja
  // (load batal, B disimpan), reattach Parent saja memuat A lagi
  // dengan B tampil sementara; A settle melepas B tepat sekali.
  patch(dirty('npc1shirt', 'Shirt', 'npc2', { ShirtTemplate: 'rbxassetid://fixture-shirt' }));
  expect(calls).toHaveLength(5);
  patch(dirty('npc1shirt', 'Shirt', 'game/workspace', {}, false, ['Parent']));
  expect(calls[4]!.signal.aborted).toBe(true);
  expect(map2()).toBeNull();
  expect(bTex.release).not.toHaveBeenCalled();
  patch(dirty('npc1shirt', 'Shirt', 'npc1', {}, false, ['Parent']));
  expect(calls).toHaveLength(6);
  expect(map1()).toBe(bTex.t);
  const lateA2 = tex(); calls[4]!.resolve(lateA2.t);
  await flush();
  expect(lateA2.release).toHaveBeenCalledTimes(1);
  expect(map1()).toBe(bTex.t);
  const a2 = tex(); calls[5]!.resolve(a2.t);
  await flush();
  expect(map1()).toBe(a2.t);
  expect(bTex.release).toHaveBeenCalledTimes(1);
  disposeScene(built.scene);
  expect(a2.release).toHaveBeenCalledTimes(1);
  expect(a.release).toHaveBeenCalledTimes(1);
});

it('pending Handle seed pertama snapshot penuh Parent saja, partial berikutnya merge per-key (Dot PR65 loop3)', async () => {
  const built = buildScene(bundle(), {
    loadDecalImage: async () => new THREE.Texture(),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  await built.ready;
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const handle = (props: DirtyEntry['props'], changed: string[]) =>
    ({ ...dirty('acc3-handle', 'Part', 'acc3', props, false, changed), name: 'Handle' });
  // Pending detach; Handle pertama hanya Parent yang berubah, tapi
  // snapshot-nya membawa Size/Color/Transparency nondefault.
  patch(dirty('acc3', 'Accessory', 'game/workspace', { AccessoryType: 'Hat' }));
  patch(handle({ Size: [2, 3, 4], Color: [0, 1, 0], Transparency: 0.5 }, ['Parent']));
  expect(npc1.group.getObjectByName('AccessoryHandle:acc3')).toBeUndefined();
  // Partial saat pending: hanya Transparency berubah, snapshot basi
  // Size/Color tidak menimpa seed.
  patch(handle({ Size: [1, 1, 1], Color: [1, 0, 0], Transparency: 0.25 }, ['Transparency']));
  patch(dirty('acc3', 'Accessory', 'npc1', {}, false, ['Parent']));
  const holder = npc1.group.getObjectByName('AccessoryHandle:acc3')!;
  expect(holder).toBeDefined();
  const mesh = holder.children[0] as THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  expect(mesh.geometry.parameters).toMatchObject({ width: 2, height: 3, depth: 4 });
  expect(holder.scale.toArray()).toEqual([1, 1, 1]);
  expect(mesh.material.color.g).toBe(1);
  expect(mesh.material.color.r).toBe(0);
  expect(mesh.material.opacity).toBe(0.75);
  // Partial sesudah attach: Color saja, lalu Size saja; key lain
  // dari snapshot basi tidak ikut berubah.
  patch(handle({ Size: [1, 1, 1], Color: [0, 0, 1], Transparency: 0 }, ['Color']));
  expect(mesh.material.color.b).toBe(1);
  expect(mesh.material.color.g).toBe(0);
  expect(mesh.material.opacity).toBe(0.75);
  expect(holder.scale.toArray()).toEqual([1, 1, 1]);
  patch(handle({ Size: [4, 3, 4], Color: [1, 0, 0], Transparency: 0 }, ['Size']));
  expect(holder.scale.toArray()).toEqual([2, 1, 1]);
  expect(mesh.material.color.b).toBe(1);
  expect(mesh.material.opacity).toBe(0.75);
  patch(dirty('acc3', 'Accessory', 'npc1', {}, true));
  expect(holder.parent).toBeNull();
  disposeScene(built.scene);
});

it('loader awal yang dibatalkan dan mengabaikan AbortSignal tidak memblokir ready; hasil terlambat di-dispose (Dot PR65 loop3)', async () => {
  // Garment awal dibatalkan destroy sebelum settle.
  {
    const calls: { signal: AbortSignal; resolve: (tex: THREE.Texture) => void }[] = [];
    const built = buildScene(bundle(), {
      loadDecalImage: (url, signal) => url.includes('shirt-template')
        ? new Promise<THREE.Texture>((resolve) => calls.push({ signal, resolve }))
        : Promise.resolve(new THREE.Texture()),
      loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
    });
    const npc = rigOf(built.objectsById.get('npc1Torso')!)!;
    expect(calls).toHaveLength(1);
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('npc1shirt', 'Shirt', 'npc1', {}, true)]);
    expect(calls[0]!.signal.aborted).toBe(true);
    // Ready selesai tanpa menunggu loader yang mengabaikan abort.
    await built.ready;
    expect(standard(npc.limb('LeftArm')).map).toBeNull();
    expect(built.report.rendered + built.report.fallback + built.report.nonRendered)
      .toBe(built.report.total);
    const late = new THREE.Texture(); const release = vi.spyOn(late, 'dispose');
    calls[0]!.resolve(late);
    await flush();
    expect(release).toHaveBeenCalledTimes(1);
    expect(standard(npc.limb('LeftArm')).map).toBeNull();
    disposeScene(built.scene);
    expect(release).toHaveBeenCalledTimes(1);
  }
  // Wajah + garment awal dibatalkan disposeScene sebelum settle.
  {
    const pending: ((tex: THREE.Texture) => void)[] = [];
    const built = buildScene(bundle(), {
      loadDecalImage: () => new Promise<THREE.Texture>((resolve) => pending.push(resolve)),
      loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
    });
    await Promise.resolve();
    expect(pending).toHaveLength(4);
    disposeScene(built.scene);
    await built.ready;
    const releases = pending.map((resolve) => {
      const tex = new THREE.Texture(); const spy = vi.spyOn(tex, 'dispose');
      resolve(tex); return spy;
    });
    await flush();
    for (const spy of releases) expect(spy).toHaveBeenCalledTimes(1);
  }
});

it('Handle sendiri pindah: pemilik lama bersih, tujuan pending satu holder, pengganti + detach persis (Dot PR65 loop4)', async () => {
  const built = buildScene(bundle(), {
    loadDecalImage: async () => new THREE.Texture(),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  await built.ready;
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const handle = (id: string, parentId: string, props: DirtyEntry['props'] = {}, changed = ['Parent']) =>
    ({ ...dirty(id, 'Part', parentId, props, false, changed), name: 'Handle' });
  const holders = (name: string) => [npc1, npc2]
    .map((npc) => npc.group.getObjectByName(name)).filter(Boolean);
  // Attached authored -> pending tujuan di rig lain, hanya entry
  // Handle yang datang: holder lama hilang + di-dispose tepat
  // sekali, tujuan memasang satu-satunya holder Handle itu.
  const hat = npc1.group.getObjectByName('AccessoryHandle:hat')!;
  const hatGeo = vi.spyOn((hat.children[0] as THREE.Mesh).geometry, 'dispose');
  patch(dirty('accDest', 'Accessory', 'npc2', { AccessoryType: 'Hat' }));
  patch(handle('hat-handle', 'accDest',
    { Size: [1.45, 0.32, 1.35], Color: [0, 0, 1], Transparency: 0.25 }));
  expect(holders('AccessoryHandle:hat')).toEqual([]);
  expect(hat.parent).toBeNull();
  expect(hatGeo).toHaveBeenCalledTimes(1);
  const dest = npc2.group.getObjectByName('AccessoryHandle:accDest')!;
  expect(dest).toBeDefined();
  expect(dest).not.toBe(hat);
  expect(holders('AccessoryHandle:accDest')).toEqual([dest]);
  expect(standard(dest.children[0] as THREE.Mesh).color.b).toBe(1);
  expect(standard(dest.children[0] as THREE.Mesh).opacity).toBe(0.75);
  // Accessory lama pindah rig sesudah Handle pergi: tidak
  // menghidupkan Handle itu lagi.
  patch(dirty('hat', 'Accessory', 'npc2', {}, false, ['Parent']));
  expect(holders('AccessoryHandle:hat')).toEqual([]);
  expect(holders('AccessoryHandle:accDest')).toEqual([dest]);
  // Handle pengganti masuk Accessory lama: menempel di rig
  // Accessory itu sekarang, holder tujuan tidak tersentuh.
  patch(handle('hat-handle-2', 'hat', { Size: [2, 1, 1], Color: [0, 1, 0] }));
  const replacement = npc2.group.getObjectByName('AccessoryHandle:hat')!;
  expect(replacement).toBeDefined();
  expect(replacement).not.toBe(hat);
  expect(standard(replacement.children[0] as THREE.Mesh).color.g).toBe(1);
  expect(holders('AccessoryHandle:accDest')).toEqual([dest]);
  expect(hatGeo).toHaveBeenCalledTimes(1);
  // Handle pengganti detach sendiri ke Workspace: holder aksesori
  // hilang + dispose tepat sekali, Handle tampil sekali sebagai
  // part generik biasa.
  const replacementGeo = vi.spyOn((replacement.children[0] as THREE.Mesh).geometry, 'dispose');
  patch(handle('hat-handle-2', 'game/workspace', {
    Size: [2, 1, 1], Color: [0, 1, 0],
    CFrame: { position: [10, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  }));
  expect(holders('AccessoryHandle:hat')).toEqual([]);
  expect(replacement.parent).toBeNull();
  expect(replacementGeo).toHaveBeenCalledTimes(1);
  const generic = built.objectsById.get('hat-handle-2') as THREE.Mesh;
  expect(generic).toBeInstanceOf(THREE.Mesh);
  expect(generic.parent).toBe(built.scene);
  expect(generic.position.x).toBe(10);
  // Kembali ke Accessory lama: proxy generik dibersihkan tepat
  // sekali, holder aksesori satu-satunya tampilan lagi.
  const genericGeo = vi.spyOn(generic.geometry, 'dispose');
  patch(handle('hat-handle-2', 'hat', { Size: [2, 1, 1], Color: [0, 1, 0] }));
  expect(generic.parent).toBeNull();
  expect(genericGeo).toHaveBeenCalledTimes(1);
  const returned = npc2.group.getObjectByName('AccessoryHandle:hat')!;
  expect(returned).toBeDefined();
  expect(returned).not.toBe(replacement);
  expect(holders('AccessoryHandle:hat')).toEqual([returned]);
  // Destroy Handle saja: holder bersih tepat sekali, Accessory
  // hidup pending dan menerima pengganti berikutnya.
  const returnedGeo = vi.spyOn((returned.children[0] as THREE.Mesh).geometry, 'dispose');
  patch({ ...dirty('hat-handle-2', 'Part', 'hat', {}, true, ['Destroyed']), name: 'Handle' });
  expect(holders('AccessoryHandle:hat')).toEqual([]);
  expect(returnedGeo).toHaveBeenCalledTimes(1);
  patch(handle('hat-handle-3', 'hat', { Size: [1, 1, 1], Color: [1, 0, 0] }));
  const third = npc2.group.getObjectByName('AccessoryHandle:hat')!;
  expect(third).toBeDefined();
  expect(standard(third.children[0] as THREE.Mesh).color.r).toBe(1);
  // Destroy Accessory sesudahnya tetap tepat sekali; entry
  // destroy Handle susulan tidak men-dispose lagi.
  const thirdGeo = vi.spyOn((third.children[0] as THREE.Mesh).geometry, 'dispose');
  patch(dirty('hat', 'Accessory', 'npc2', {}, true));
  patch({ ...dirty('hat-handle-3', 'Part', 'hat', {}, true, ['Destroyed']), name: 'Handle' });
  expect(holders('AccessoryHandle:hat')).toEqual([]);
  expect(thirdGeo).toHaveBeenCalledTimes(1);
  patch(dirty('accDest', 'Accessory', 'npc2', {}, true));
  disposeScene(built.scene);
  expect(hatGeo).toHaveBeenCalledTimes(1);
  expect(replacementGeo).toHaveBeenCalledTimes(1);
  expect(returnedGeo).toHaveBeenCalledTimes(1);
  expect(thirdGeo).toHaveBeenCalledTimes(1);
});

it('Handle pending pindah/detach dan penggantian attached: satu pemilik, yang tergantikan tidak bangkit (Dot PR65 loop4)', async () => {
  const built = buildScene(bundle(), {
    loadDecalImage: async () => new THREE.Texture(),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  await built.ready;
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const handle = (id: string, parentId: string, props: DirtyEntry['props'] = {}, changed = ['Parent']) =>
    ({ ...dirty(id, 'Part', parentId, props, false, changed), name: 'Handle' });
  const holders = (name: string) => [npc1, npc2]
    .map((npc) => npc.group.getObjectByName(name)).filter(Boolean);
  // Pending detach ber-Handle -> pending tujuan di rig: snapshot
  // lama dibersihkan, reattach Accessory lama tidak memasangnya.
  patch(dirty('accP1', 'Accessory', 'game/workspace', { AccessoryType: 'Hat' }));
  patch(handle('p-handle', 'accP1', { Size: [1, 2, 1], Color: [0, 0, 1] }));
  expect(holders('AccessoryHandle:accP1')).toEqual([]);
  patch(dirty('accP2', 'Accessory', 'npc1', { AccessoryType: 'Hat' }));
  patch(handle('p-handle', 'accP2', { Size: [1, 2, 1], Color: [0, 0, 1] }));
  const p2 = npc1.group.getObjectByName('AccessoryHandle:accP2')!;
  expect(p2).toBeDefined();
  expect(holders('AccessoryHandle:accP2')).toEqual([p2]);
  patch(dirty('accP1', 'Accessory', 'npc2', {}, false, ['Parent']));
  expect(holders('AccessoryHandle:accP1')).toEqual([]);
  expect(holders('AccessoryHandle:accP2')).toEqual([p2]);
  // Handle pending/attached itu detach ke Workspace, lalu
  // Accessory tujuan pindah rig: tetap tidak ada holder.
  const p2Geo = vi.spyOn((p2.children[0] as THREE.Mesh).geometry, 'dispose');
  patch(handle('p-handle', 'game/workspace', {
    Size: [1, 2, 1], Color: [0, 0, 1],
    CFrame: { position: [-10, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  }));
  expect(holders('AccessoryHandle:accP2')).toEqual([]);
  expect(p2Geo).toHaveBeenCalledTimes(1);
  patch(dirty('accP2', 'Accessory', 'npc2', {}, false, ['Parent']));
  expect(holders('AccessoryHandle:accP2')).toEqual([]);
  // Kembali ke Accessory pending pertama (sekarang di npc2):
  // proxy generik bersih, satu holder di rig yang benar.
  const generic = built.objectsById.get('p-handle') as THREE.Mesh;
  const genericGeo = vi.spyOn(generic.geometry, 'dispose');
  patch(handle('p-handle', 'accP1', { Size: [1, 2, 1], Color: [0, 0, 1] }));
  expect(generic.parent).toBeNull();
  expect(genericGeo).toHaveBeenCalledTimes(1);
  expect(holders('AccessoryHandle:accP1')).toHaveLength(1);
  expect(npc2.group.getObjectByName('AccessoryHandle:accP1')).toBeDefined();
  // Penggantian langsung di attached authored: Handle baru
  // Parent-masuk menggantikan yang lama tepat sekali; Handle
  // lama yang kemudian pindah keluar adalah no-op untuk holder
  // pengganti, dan props-nya tidak menyentuh pengganti.
  const hat = npc1.group.getObjectByName('AccessoryHandle:hat')!;
  const hatGeo = vi.spyOn((hat.children[0] as THREE.Mesh).geometry, 'dispose');
  patch(handle('new-handle', 'hat', { Size: [1, 1, 1], Color: [0, 1, 0] }));
  const swapped = npc1.group.getObjectByName('AccessoryHandle:hat')!;
  expect(swapped).toBeDefined();
  expect(swapped).not.toBe(hat);
  expect(hat.parent).toBeNull();
  expect(hatGeo).toHaveBeenCalledTimes(1);
  expect(standard(swapped.children[0] as THREE.Mesh).color.g).toBe(1);
  const swappedGeo = vi.spyOn((swapped.children[0] as THREE.Mesh).geometry, 'dispose');
  patch(handle('hat-handle', 'game/workspace', {
    Size: [1.45, 0.32, 1.35], Color: [1, 0, 0],
    CFrame: { position: [5, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  }));
  expect(npc1.group.getObjectByName('AccessoryHandle:hat')).toBe(swapped);
  expect(swappedGeo).not.toHaveBeenCalled();
  patch(handle('hat-handle', 'game/workspace', { Color: [1, 0, 0] }, ['Color']));
  expect(standard(swapped.children[0] as THREE.Mesh).color.g).toBe(1);
  expect(standard(swapped.children[0] as THREE.Mesh).color.r).toBe(0);
  // Handle kedua props-saja (Parent tidak berubah) bukan pemilik
  // dan tidak menggantikan; snapshot parent basi pemilik terkini
  // juga tidak memindahkan kepemilikan.
  patch(handle('sneaky-handle', 'hat', { Size: [9, 9, 9], Color: [1, 0, 0] }, ['Color']));
  expect(npc1.group.getObjectByName('AccessoryHandle:hat')).toBe(swapped);
  expect(swappedGeo).not.toHaveBeenCalled();
  patch(handle('new-handle', 'accP2', { Color: [0, 0, 1] }, ['Color']));
  expect(npc1.group.getObjectByName('AccessoryHandle:hat')).toBe(swapped);
  expect(standard(swapped.children[0] as THREE.Mesh).color.b).toBe(1);
  expect(holders('AccessoryHandle:accP2')).toEqual([]);
  disposeScene(built.scene);
  expect(hatGeo).toHaveBeenCalledTimes(1);
  expect(p2Geo).toHaveBeenCalledTimes(1);
});

it('Handle dikenal yang detach: snapshot parent basi props-saja tidak men-seed Accessory, proxy generik tetap ter-update (Dot PR65 loop5)', async () => {
  const built = buildScene(bundle(), {
    loadDecalImage: async () => new THREE.Texture(),
    loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
  });
  await built.ready;
  const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
  const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
  const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
  const handle = (id: string, parentId: string, props: DirtyEntry['props'] = {}, changed = ['Parent']) =>
    ({ ...dirty(id, 'Part', parentId, props, false, changed), name: 'Handle' });
  const holders = (name: string) => [npc1, npc2]
    .map((npc) => npc.group.getObjectByName(name)).filter(Boolean);
  // Detach eksplisit ke Workspace: Handle tampil sekali sebagai
  // proxy generik; Accessory A pending masih kosong.
  patch(dirty('accA', 'Accessory', 'npc2', { AccessoryType: 'Hat' }));
  patch(handle('hat-handle', 'game/workspace', {
    Size: [2, 1, 1], Color: [0, 1, 0], Transparency: 0.25,
    CFrame: { position: [10, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  }));
  expect(holders('AccessoryHandle:hat')).toEqual([]);
  expect(holders('AccessoryHandle:accA')).toEqual([]);
  const generic = built.objectsById.get('hat-handle') as THREE.Mesh;
  expect(generic).toBeInstanceOf(THREE.Mesh);
  expect(generic.parent).toBe(built.scene);
  expect(generic.position.x).toBe(10);
  expect(standard(generic).color.g).toBe(1);
  expect(standard(generic).opacity).toBe(0.75);
  // Snapshot basi props-saja menyebut A: parent dikenal
  // (Workspace) menang — proxy yang sama tetap tampil dan hanya
  // Color yang benar-benar berubah yang ter-update; Size/
  // Transparency/CFrame basi tidak ikut, A tetap kosong.
  patch(handle('hat-handle', 'accA', {
    Size: [9, 9, 9], Color: [0, 0, 1], Transparency: 0.5,
    CFrame: { position: [-99, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  }, ['Color']));
  expect(built.objectsById.get('hat-handle')).toBe(generic);
  expect(generic.parent).toBe(built.scene);
  expect(generic.position.x).toBe(10);
  expect(generic.scale.toArray()).toEqual([1, 1, 1]);
  expect(standard(generic).color.b).toBe(1);
  expect(standard(generic).color.g).toBe(0);
  expect(standard(generic).opacity).toBe(0.75);
  expect(holders('AccessoryHandle:accA')).toEqual([]);
  patch(dirty('accA', 'Accessory', 'npc1', {}, false, ['Parent']));
  expect(holders('AccessoryHandle:accA')).toEqual([]);
  expect(generic.parent).toBe(built.scene);
  // Parent yang benar-benar berubah tetap memindahkan Handle
  // dikenal itu ke A: proxy bersih tepat sekali, satu holder.
  const genericGeo = vi.spyOn(generic.geometry, 'dispose');
  patch(handle('hat-handle', 'accA', { Size: [2, 1, 1], Color: [0, 0, 1], Transparency: 0.25 }));
  expect(generic.parent).toBeNull();
  expect(genericGeo).toHaveBeenCalledTimes(1);
  const holderA = npc1.group.getObjectByName('AccessoryHandle:accA')!;
  expect(holderA).toBeDefined();
  expect(holders('AccessoryHandle:accA')).toEqual([holderA]);
  expect(standard(holderA.children[0] as THREE.Mesh).color.b).toBe(1);
  // Detach eksplisit keluar Workspace: tidak ada proxy; snapshot
  // basi props-saja menyebut pending B tidak menghidupkannya.
  patch(dirty('accB', 'Accessory', 'npc2', { AccessoryType: 'Back' }));
  patch({ ...handle('back-handle', 'server-storage', {
    Size: [0.9, 1.3, 0.5], Color: [0, 1, 0],
    CFrame: { position: [-10, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  }), className: 'MeshPart', inWorkspace: false });
  expect(holders('AccessoryHandle:backpack')).toEqual([]);
  expect(built.objectsById.get('back-handle')).toBeUndefined();
  patch({ ...handle('back-handle', 'accB', { Color: [1, 0, 0] }, ['Color']),
    className: 'MeshPart' });
  expect(holders('AccessoryHandle:accB')).toEqual([]);
  expect(built.objectsById.get('back-handle')).toBeUndefined();
  // Handle yang belum pernah terlihat tetap boleh seed parent
  // dari entry props-saja ke pending kosong.
  patch(dirty('accC', 'Accessory', 'npc2', { AccessoryType: 'Hat' }));
  patch(handle('unseen-handle', 'accC',
    { Size: [1, 2, 1], Color: [1, 0, 0] }, ['Color']));
  const holderC = npc2.group.getObjectByName('AccessoryHandle:accC')!;
  expect(holderC).toBeDefined();
  expect(holders('AccessoryHandle:accC')).toEqual([holderC]);
  expect(standard(holderC.children[0] as THREE.Mesh).color.r).toBe(1);
  disposeScene(built.scene);
  expect(genericGeo).toHaveBeenCalledTimes(1);
});

it('mesh aksesori tertunda: Handle pindah/teardown membatalkan race ready, publish terlambat dibuang tepat sekali (Dot PR65 loop4)', async () => {
  const build = () => {
    const resolvers: ((obj: THREE.Object3D) => void)[] = [];
    const built = buildScene(bundle(), {
      loadDecalImage: async () => new THREE.Texture(),
      loadMeshObject: () => new Promise<THREE.Object3D>((resolve) => { resolvers.push(resolve); }),
    });
    // Antrean per generasi load: resolver lama tidak boleh
    // ikut menunjuk load tujuan sesudah Handle pindah.
    return { built, resolveMesh: (obj: THREE.Object3D) => resolvers.shift()!(obj) };
  };
  const lateMesh = () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.3, 0.5),
      new THREE.MeshStandardMaterial());
    return { mesh, geo: vi.spyOn(mesh.geometry, 'dispose') };
  };
  // Pindah Handle mengganti holder: ready generasi lama bebas,
  // hasil lama dibuang; tujuan dapat menyelesaikan generasinya sendiri.
  {
    const { built, resolveMesh } = build();
    await flush();
    const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
    const npc2 = rigOf(built.objectsById.get('npc2Torso')!)!;
    const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
    const box = npc1.group.getObjectByName('AccessoryHandle:backpack')!;
    const boxGeo = vi.spyOn((box.children[0] as THREE.Mesh).geometry, 'dispose');
    const initialReady = built.ready;
    const resolveOld = resolveMesh;
    patch(dirty('accDest', 'Accessory', 'npc2', { AccessoryType: 'Back' }));
    patch({ ...dirty('back-handle', 'MeshPart', 'accDest',
      { Size: [0.9, 1.3, 0.5], Color: [0, 1, 0] }, false, ['Parent']), name: 'Handle' });
    expect(npc1.group.getObjectByName('AccessoryHandle:backpack')).toBeUndefined();
    expect(boxGeo).toHaveBeenCalledTimes(1);
    const dest = npc2.group.getObjectByName('AccessoryHandle:accDest')!;
    expect(dest).toBeDefined();
    // Callback load pertama tidak boleh ditimpa oleh load tujuan.
    await initialReady;
    expect(built.report.rendered + built.report.fallback + built.report.nonRendered)
      .toBe(built.report.total);
    const { mesh, geo } = lateMesh();
    resolveOld(mesh);
    await flush();
    expect(mesh.parent).toBeNull();
    expect(dest.getObjectById(mesh.id)).toBeUndefined();
    expect(geo).toHaveBeenCalledTimes(1);
    const replacement = lateMesh();
    resolveMesh(replacement.mesh);
    await built.ready;
    expect(dest.getObjectById(replacement.mesh.id)).toBe(replacement.mesh);
    expect(built.report.rendered + built.report.fallback + built.report.nonRendered)
      .toBe(built.report.total);
    disposeScene(built.scene);
    expect(geo).toHaveBeenCalledTimes(1);
    expect(boxGeo).toHaveBeenCalledTimes(1);
  }
  // Teardown scene dispose sebelum loader settle: ready tidak
  // memblokir, hasil terlambat di-dispose tepat sekali.
  {
    const { built, resolveMesh } = build();
    await flush();
    disposeScene(built.scene);
    await built.ready;
    expect(built.report.rendered + built.report.fallback + built.report.nonRendered)
      .toBe(built.report.total);
    const { mesh, geo } = lateMesh();
    resolveMesh(mesh);
    await flush();
    expect(mesh.parent).toBeNull();
    expect(geo).toHaveBeenCalledTimes(1);
    await built.ready;
  }
  // Teardown Accessory destroy sebelum loader settle: sama —
  // ready bebas loader, publish terlambat dibuang tepat sekali.
  {
    const { built, resolveMesh } = build();
    await flush();
    const npc1 = rigOf(built.objectsById.get('npc1Torso')!)!;
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('backpack', 'Accessory', 'npc1', {}, true)]);
    expect(npc1.group.getObjectByName('AccessoryHandle:backpack')).toBeUndefined();
    await built.ready;
    expect(built.report.rendered + built.report.fallback + built.report.nonRendered)
      .toBe(built.report.total);
    const { mesh, geo } = lateMesh();
    resolveMesh(mesh);
    await flush();
    expect(mesh.parent).toBeNull();
    expect(geo).toHaveBeenCalledTimes(1);
    disposeScene(built.scene);
    expect(geo).toHaveBeenCalledTimes(1);
  }
});
