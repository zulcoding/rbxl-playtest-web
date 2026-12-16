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
const dirty = (id: string, className: string, parentId: string, props: DirtyEntry['props'] = {}, destroyed = false): DirtyEntry => ({
  id, className, parentId, name: id, props, destroyed, changed: Object.keys(props), characterPart: false, inWorkspace: true, positionChanged: false, gui: false,
});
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
  } finally { ctx.destroy(); }
});
