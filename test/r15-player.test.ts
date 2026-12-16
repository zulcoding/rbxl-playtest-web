import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  CharacterRig, R15_CHARACTER_TRIANGLE_BUDGET, R15_LIMB_NAMES,
  R15_PART_SPECS, avatarExtents, buildAvatar, characterTriangleCount,
  rigOf,
} from '../src/character/avatar';
import { clothingRect, clothingUvRect } from '../src/character/clothing';
import {
  validateBundleSemantics, type PlaytestBundle,
} from '../src/bundle/validateBundle';
import { DataModelContext, type DirtyEntry } from '../src/luau/DataModel';
import { applyDirtyToScene, buildScene, disposeScene } from '../src/render/scene';
import fixture from './fixtures/r15-player-bundle.json';

const bundle = () => structuredClone(fixture) as unknown as PlaytestBundle;
const standard = (mesh: THREE.Mesh) => mesh.material as THREE.MeshStandardMaterial;
const faceMap = (rig: CharacterRig) => {
  const plane = rig.group.getObjectByName('FaceDecal') as
    THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | undefined;
  return plane?.material.map ?? null;
};
const dirty = (
  id: string, className: string, parentId: string | null,
  props: DirtyEntry['props'] = {}, destroyed = false,
  changed?: string[], characterPart = false,
): DirtyEntry => ({
  id, className, parentId, name: id, props, destroyed,
  changed: changed ?? Object.keys(props), characterPart,
  inWorkspace: true, positionChanged: false, gui: false,
});
const flush = async () => {
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
};
function loader() {
  const images = new Map<string, THREE.Texture[]>();
  const load = vi.fn(async (url: string) => {
    const tex = new THREE.Texture();
    const list = images.get(url) ?? [];
    list.push(tex); images.set(url, list);
    return tex;
  });
  return { load, images };
}
const meshLoader = async () => new THREE.Mesh(
  new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());

describe('R15 rig (ADR-0045)', () => {
  it('15 part bersendi bersarang, 180 segitiga, proporsi 5 stud', () => {
    const group = buildAvatar({ rigType: 'R15' });
    const rig = rigOf(group)!;
    expect(rig.rigType).toBe('R15');
    expect(characterTriangleCount(group)).toBe(R15_CHARACTER_TRIANGLE_BUDGET);
    const names: string[] = [];
    group.traverse((o) => { if (o instanceof THREE.Mesh) names.push(o.name); });
    expect(names.sort()).toEqual([...R15_LIMB_NAMES].sort());
    const ext = avatarExtents(group);
    expect(ext.y).toBeCloseTo(5, 1);
    expect(ext.x).toBeCloseTo(2.11, 1);
    expect(ext.z).toBeLessThanOrEqual(1.2);
    // Rantai sendi: pergelangan di bawah siku di bawah bahu, dst.
    const pivotOf = (name: string) => rig.limb(name as never).parent!;
    expect(pivotOf('LeftHand').parent?.name).toBe('LeftLowerArmPivot');
    expect(pivotOf('LeftLowerArm').parent?.name).toBe('LeftUpperArmPivot');
    expect(pivotOf('LeftUpperArm').parent?.name).toBe('UpperTorsoPivot');
    expect(pivotOf('UpperTorso').parent?.name).toBe('LowerTorsoPivot');
    expect(pivotOf('Head').parent?.name).toBe('UpperTorsoPivot');
    expect(pivotOf('LeftFoot').parent?.name).toBe('LeftLowerLegPivot');
    expect(pivotOf('LeftUpperLeg').parent?.name).toBe('LowerTorsoPivot');
    for (const name of R15_LIMB_NAMES) {
      const geo = rig.limb(name).geometry as THREE.BoxGeometry;
      expect([geo.parameters.width, geo.parameters.height, geo.parameters.depth])
        .toEqual([...R15_PART_SPECS[name].size]);
    }
    expect(rig.anchorLimbName).toBe('UpperTorso');
    expect(rig.anchorOffsetY).toBeCloseTo(0.525);
    rig.dispose();
  });

  it('pose jalan/idle/lompat menekuk siku dan lutut berlawanan fase', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    let maxKnee = 0; let maxElbow = 0; let opposite = false;
    for (let i = 0; i < 60; i++) {
      rig.update(1 / 60, { speed: 16, grounded: true });
      maxKnee = Math.max(maxKnee, Math.abs(rig.limbRotationX('LeftLowerLeg')));
      maxElbow = Math.max(maxElbow, rig.limbRotationX('LeftLowerArm'));
      if (Math.sign(rig.limbRotationX('LeftUpperLeg'))
        === -Math.sign(rig.limbRotationX('RightUpperLeg'))
        && Math.abs(rig.limbRotationX('LeftUpperLeg')) > 0.3) opposite = true;
    }
    expect(rig.pose).toBe('walk');
    expect(opposite).toBe(true);
    expect(maxKnee).toBeGreaterThan(0.4);
    expect(maxElbow).toBeGreaterThan(0.3);
    // Lutut menekuk ke belakang (-X), siku ke depan (+X).
    expect(rig.limbRotationX('LeftLowerLeg')).toBeLessThan(0);
    expect(rig.limbRotationX('LeftLowerArm')).toBeGreaterThan(0);

    const idle = new CharacterRig({ rigType: 'R15' });
    for (let i = 0; i < 60; i++) idle.update(1 / 60, { speed: 0, grounded: true });
    expect(idle.pose).toBe('idle');
    expect(Math.abs(idle.limbRotationX('LeftUpperLeg'))).toBeLessThan(0.01);
    expect(idle.limbRotationX('LeftLowerArm')).toBeGreaterThan(0.05);

    const jump = new CharacterRig({ rigType: 'R15' });
    for (let i = 0; i < 30; i++) {
      jump.update(1 / 60, { speed: 8, grounded: false, verticalSpeed: 20 });
    }
    expect(jump.pose).toBe('jump');
    expect(jump.limbRotationX('LeftUpperArm')).toBeLessThan(-2);
    expect(jump.limbRotationX('LeftLowerLeg')).toBeLessThan(-0.5);
    expect(jump.limbRotationX('LeftUpperLeg'))
      .not.toBeCloseTo(jump.limbRotationX('RightUpperLeg'), 3);
    rig.dispose(); idle.dispose(); jump.dispose();
  });

  it('pakaian klasik teriris kontinu ke segmen R15, graphic di dada', () => {
    // Irisan panel torso: UpperTorso atas, LowerTorso bawah.
    const upper = clothingRect('shirt', 'UpperTorso', 'front')!;
    const lower = clothingRect('shirt', 'LowerTorso', 'front')!;
    expect(upper.y).toBe(74);
    expect(lower.y).toBeCloseTo(74 + 128 * 0.72);
    expect(lower.y + lower.h).toBeCloseTo(202);
    expect(clothingRect('pants', 'UpperTorso', 'front')).toBeNull();
    expect(clothingRect('pants', 'LowerTorso', 'front')!.y).toBe(74);
    // Segmen lengan/kaki membagi panel 128px tanpa celah.
    const arm = ['LeftUpperArm', 'LeftLowerArm', 'LeftHand'] as const;
    const armRects = arm.map((n) => clothingRect('shirt', n, 'front')!);
    expect(armRects[0]!.y).toBe(355);
    expect(armRects[1]!.y).toBeCloseTo(armRects[0]!.y + armRects[0]!.h);
    expect(armRects[2]!.y).toBeCloseTo(armRects[1]!.y + armRects[1]!.h);
    expect(armRects[2]!.y + armRects[2]!.h).toBeCloseTo(483);
    const legRects = (['RightUpperLeg', 'RightLowerLeg', 'RightFoot'] as const)
      .map((n) => clothingRect('pants', n, 'front')!);
    expect(legRects[2]!.y + legRects[2]!.h).toBeCloseTo(483);
    expect(clothingUvRect('shirt', 'Head', 'front')).toBeNull();

    const rig = new CharacterRig({ rigType: 'R15' });
    const shirt = new THREE.Texture(); const pants = new THREE.Texture();
    const graphic = new THREE.Texture(); const face = new THREE.Texture();
    rig.setClothing('shirt', shirt);
    rig.setClothing('pants', pants);
    rig.setGraphic(graphic);
    rig.setFaceTexture(face);
    expect(standard(rig.limb('UpperTorso')).map).toBe(shirt);
    expect(standard(rig.limb('LeftHand')).map).toBe(shirt);
    expect(standard(rig.limb('RightFoot')).map).toBe(pants);
    // LowerTorso: Shirt di atas Pants (shader layered).
    const lowerMat = standard(rig.limb('LowerTorso'));
    expect(lowerMat.map).toBe(shirt);
    const shader = { uniforms: {}, fragmentShader: '#include <common>\n#include <map_fragment>' };
    lowerMat.onBeforeCompile(
      shader as Parameters<typeof lowerMat.onBeforeCompile>[0],
      {} as THREE.WebGLRenderer);
    expect(shader.uniforms).toMatchObject({ clothingUnder: { value: pants } });
    const graphicMesh = rig.group.getObjectByName('ShirtGraphic')!;
    expect(graphicMesh.parent?.name).toBe('UpperTorsoPivot');
    expect(faceMap(rig)).toBe(face);
    expect(rig.group.getObjectByName('FaceDecal')?.parent?.name)
      .toBe('HeadPivot');
    rig.setFaceTexture(null);
    expect(faceMap(rig)).toBeNull();
    rig.dispose();
  });

  it('setRigType mempertahankan pakaian, aksesori, wajah, warna, pose', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    const shirt = new THREE.Texture();
    const shirtDispose = vi.spyOn(shirt, 'dispose');
    rig.setClothing('shirt', shirt, true);
    const face = new THREE.Texture();
    rig.setFaceTexture(face, true);
    rig.addAccessory({
      id: 'hat', target: 'Head', color: 0xff0000,
      size: new THREE.Vector3(1, 0.3, 1), offset: new THREE.Vector3(0, 0.8, 0),
    });
    rig.setBodyColorGroup('torso', new THREE.Color(0, 1, 0));
    for (let i = 0; i < 20; i++) rig.update(1 / 60, { speed: 16, grounded: true });
    rig.setRigType('R6');
    expect(rig.rigType).toBe('R6');
    expect(rig.partNames()).toHaveLength(6);
    expect(standard(rig.limb('Torso')).map).toBe(shirt);
    expect(standard(rig.limb('Torso')).color.g).toBeGreaterThan(0.9);
    expect(faceMap(rig)).toBe(face);
    expect(rig.group.getObjectByName('AccessoryHandle:hat')?.parent?.name)
      .toBe('HeadPivot');
    expect(rig.pose).toBe('walk');
    rig.setRigType('R15');
    expect(rig.partNames()).toHaveLength(15);
    expect(standard(rig.limb('UpperTorso')).map).toBe(shirt);
    expect(shirtDispose).not.toHaveBeenCalled();
    rig.dispose();
    // Pinjaman tidak di-dispose rig.
    expect(shirtDispose).not.toHaveBeenCalled();
  });
});

describe('NPC R15 + player bundle (ADR-0045)', () => {
  it('fixture: NPC R15/R6 ter-rig, player StarterCharacter lengkap', async () => {
    const b = bundle();
    expect(validateBundleSemantics(b)).toEqual([]);
    const { load, images } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    expect(built.report.playerRigType).toBe('R15');
    expect(built.report.characterRigs).toBe(2);
    expect(built.report.shapesUsed).toContain('CharacterRig(R15)');
    expect(built.report.shapesUsed).toContain('CharacterRig(R6)');
    expect(built.report.rendered + built.report.fallback
      + built.report.nonRendered).toBe(built.report.total);

    // NPC R15 berjangkar UpperTorso: origin grup = tengah AABB.
    const npcGroup = built.objectsById.get('npc-r15-UpperTorso')!;
    expect(npcGroup.position.x).toBeCloseTo(-4);
    expect(npcGroup.position.y).toBeCloseTo(2.5);
    const npc = rigOf(npcGroup)!;
    expect(npc.rigType).toBe('R15');
    expect(standard(npc.limb('UpperTorso')).map).not.toBeNull();
    expect(standard(npc.limb('LeftFoot')).map).not.toBeNull();
    expect(npc.group.getObjectByName('AccessoryHandle:npc-r15-hat')
      ?.parent?.name).toBe('HeadPivot');

    // Player rig dari StarterCharacter, belum masuk scene graph
    // (ProxyRenderer yang mengadopsi), pakaian/wajah/aksesori lokal.
    const playerGroup = built.scene.userData.playerAvatarGroup as THREE.Group;
    expect(playerGroup.parent).toBeNull();
    const player = rigOf(playerGroup)!;
    expect(player.rigType).toBe('R15');
    expect(player.partNames()).toHaveLength(15);
    expect(standard(player.limb('UpperTorso')).map).not.toBeNull();
    expect(standard(player.limb('RightLowerLeg')).map).not.toBeNull();
    expect(player.group.getObjectByName('ShirtGraphic')).toBeTruthy();
    expect(player.group.getObjectByName('AccessoryHandle:starter-character-hat')
      ?.parent?.name).toBe('HeadPivot');
    expect(player.group.getObjectByName(
      'AccessoryHandle:starter-character-backpack')?.parent?.name)
      .toBe('UpperTorsoPivot');
    const faceTex = images.get('/test/fixtures/assets-local/face-decal.png')!;
    expect(faceTex).toContain(faceMap(player));
    // Anggota StarterCharacter tidak digambar dobel di scene.
    expect(built.objectsById.get('starter-character-UpperTorso'))
      .not.toBeInstanceOf(THREE.Mesh);
    disposeScene(built.scene);
    expect(player.disposed).toBe(true);
  });

  it('dirty NPC R15: warna/transparansi segmen, anchor move/scale, destroy segmen', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const group = built.objectsById.get('npc-r15-UpperTorso')!;
    const npc = rigOf(group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-LeftLowerArm', 'Part', 'npc-r15',
      { Color: [0, 1, 0], Transparency: 0.5 }, false, ['Color', 'Transparency']));
    expect(standard(npc.limb('LeftLowerArm')).opacity).toBe(0.5);
    expect(standard(npc.limb('LeftUpperArm')).opacity).toBe(1);
    // Anchor CFrame baru: origin grup tetap offset dari UpperTorso.
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15', {
      CFrame: { position: [-2, 3.025, 1], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    }, false, ['CFrame']));
    expect(group.position.x).toBeCloseTo(-2);
    expect(group.position.y).toBeCloseTo(2.5);
    expect(group.position.z).toBeCloseTo(1);
    // Size anchor = skala uniform rig.
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { Size: [2.7, 2.5, 1.8] }, false, ['Size']));
    expect(group.scale.x).toBeCloseTo(2);
    expect(group.scale.y).toBeCloseTo(2);
    patch(dirty('npc-r15-LeftFoot', 'Part', 'npc-r15', {}, true, ['Destroyed']));
    expect(npc.limbMesh('LeftFoot')).toBeUndefined();
    expect(npc.limbMesh('RightFoot')).toBeTruthy();
    disposeScene(built.scene);
  });

  it('dirty player: pakaian/aksesori/wajah/BodyColors/RigType lifecycle', async () => {
    const { load, images } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const authoredShirt = standard(player.limb('UpperTorso')).map;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);

    // Shirt runtime ber-parent Character lokal menang slot;
    // Destroy-nya memunculkan Shirt authored tanpa reload.
    patch(dirty('runtime-shirt', 'Shirt', 'character:local',
      { ShirtTemplate: 'rbxassetid://fixture-pants' },
      false, ['Parent', 'ShirtTemplate'], true));
    await flush();
    expect(standard(player.limb('UpperTorso')).map)
      .not.toBe(authoredShirt);
    patch(dirty('runtime-shirt', 'Shirt', 'character:local',
      {}, true, ['Destroyed'], true));
    expect(standard(player.limb('UpperTorso')).map).toBe(authoredShirt);

    // Accessory runtime + Handle ber-parent Character lokal.
    patch(
      dirty('runtime-acc', 'Accessory', 'character:local',
        { AccessoryType: 'Hat' }, false, ['Parent', 'AccessoryType'], true),
      { ...dirty('runtime-handle', 'Part', 'runtime-acc',
        { Size: [1.2, 0.3, 1.2], Color: [1, 0, 1], Transparency: 0 },
        false, ['Parent', 'Size', 'Color', 'Transparency'], true),
        name: 'Handle' },
    );
    expect(player.group.getObjectByName('AccessoryHandle:runtime-acc')
      ?.parent?.name).toBe('HeadPivot');
    patch(dirty('runtime-acc', 'Accessory', 'character:local',
      {}, true, ['Destroyed'], true));
    expect(player.group.getObjectByName('AccessoryHandle:runtime-acc'))
      .toBeUndefined();

    // Wajah authored diganti template lalu di-Destroy: prosedural
    // kembali, tekstur entri dilepas tepat sekali.
    const faceTex = faceMap(player)!;
    const faceDispose = vi.spyOn(faceTex, 'dispose');
    patch(dirty('starter-character-face', 'Decal', 'starter-character-Head',
      { Texture: 'rbxassetid://fixture-graphic', Face: 'Front' },
      false, ['Texture']));
    await flush();
    const newFace = faceMap(player)!;
    expect(newFace).not.toBe(faceTex);
    expect(faceDispose).toHaveBeenCalledTimes(1);
    patch(dirty('starter-character-face', 'Decal', 'starter-character-Head',
      {}, true, ['Destroyed']));
    expect(faceMap(player)).toBeNull();

    // BodyColors authored berubah per grup, Destroy revert dasar.
    patch(dirty('starter-character-colors', 'BodyColors', 'starter-character',
      { BodyColors: { torso: [0, 1, 0] } }, false, ['TorsoColor3']));
    expect(standard(player.limb('UpperTorso')).color.g).toBeGreaterThan(0.9);
    expect(standard(player.limb('LowerTorso')).color.g).toBeGreaterThan(0.9);
    patch(dirty('starter-character-colors', 'BodyColors', 'starter-character',
      {}, true, ['Destroyed']));
    expect(standard(player.limb('UpperTorso')).color.g).toBeLessThan(0.9);

    // RigType player hidup R15 -> R6 -> R15, pakaian bertahan.
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R6' }, false, ['RigType'], true));
    expect(player.rigType).toBe('R6');
    expect(player.partNames()).toHaveLength(6);
    expect(standard(player.limb('Torso')).map).toBe(authoredShirt);
    // Humanoid template StarterCharacter tidak mengubah rig aktif.
    patch(dirty('starter-character-humanoid', 'Humanoid', 'starter-character',
      { RigType: 'R15' }, false, ['RigType']));
    expect(player.rigType).toBe('R6');
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R15' }, false, ['RigType'], true));
    expect(player.rigType).toBe('R15');
    expect(standard(player.limb('UpperTorso')).map).toBe(authoredShirt);
    expect(images.size).toBeGreaterThan(0);
    disposeScene(built.scene);
  });

  it('RigType authored kontradiksi/incomplete dilaporkan, bukan diam', async () => {
    const b = bundle();
    // NPC R6 mengaku R15: set anggota menang + warning mismatch.
    b.instances.find((i) => i.id === 'npc-r6-humanoid')!.properties = {
      RigType: { $type: 'Enum', value: { enum: 'HumanoidRigType', name: 'R15' } },
    };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    expect(built.report.warnings).toContainEqual(expect.objectContaining({
      code: 'rigtype-mismatch', instanceId: 'npc-r6-humanoid',
    }));
    disposeScene(built.scene);
  });
});

describe('Luau RigType + dirty player (ADR-0045)', () => {
  it('StarterCharacter menentukan RigType awal; script mengubahnya hidup', async () => {
    const output: string[] = [];
    const ctx = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: (e) => output.push(`${e.level}: ${e.message}`),
    });
    try {
      expect((await ctx.getAvatarState()).rigType).toBe('R15');
      await ctx.run(`
        local player = game:GetService("Players").LocalPlayer
        local character = player.Character
        character.Humanoid.RigType = Enum.HumanoidRigType.R6
        local shirt = Instance.new("Shirt")
        shirt.ShirtTemplate = "rbxassetid://fixture-pants"
        shirt.Parent = character
        local colors = Instance.new("BodyColors")
        colors.TorsoColor3 = Color3.fromRGB(0, 255, 0)
        colors.Parent = character
      `, 'r15-dirty');
      expect(output).toEqual([]);
      const entries = await ctx.drainDirty();
      expect(entries.find((e) => e.className === 'Humanoid')).toMatchObject({
        changed: ['Parent', 'RigType'], props: { RigType: 'R6' },
      });
      expect(entries.find((e) => e.className === 'Shirt')).toMatchObject({
        parentId: 'character:local', characterPart: true,
        props: { ShirtTemplate: 'rbxassetid://fixture-pants' },
      });
      expect(entries.find((e) => e.className === 'BodyColors')?.props
        .BodyColors?.torso).toEqual([0, 1, 0]);
      // Respawn: StarterCharacter R15 authored menang lagi.
      await ctx.respawnCharacter(0, 3, 0);
      expect((await ctx.getAvatarState()).rigType).toBe('R15');
    } finally { ctx.destroy(); }
  });
});

describe('regresi review Sol (ADR-0045)', () => {
  it('material kepala aktif/inaktif di-dispose tepat sekali', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    const mats = rig.limb('Head').material as THREE.MeshStandardMaterial[];
    const spies = mats.map((m) => vi.spyOn(m, 'dispose'));
    rig.setRigType('R6');
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    const mats6 = rig.limb('Head').material as THREE.MeshStandardMaterial[];
    const spies6 = [...new Set(mats6)].map((m) => vi.spyOn(m, 'dispose'));
    rig.dispose();
    for (const spy of spies6) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('removeLimb Head mencopot overlay wajah', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    rig.setFaceTexture(new THREE.Texture(), true);
    expect(rig.group.getObjectByName('FaceDecal')).toBeTruthy();
    rig.removeLimb('Head');
    expect(rig.group.getObjectByName('FaceDecal')).toBeUndefined();
    rig.dispose();
  });

  it('dirty sesudah setRigType mengenai mesh baru; resize anchor menjaga pusat', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    const group = built.objectsById.get('npc-r15-UpperTorso')!;
    const npc = rigOf(group)!;
    // Resize anchor saja: pusat UpperTorso authored tetap di y=3,025.
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { Size: [2.7, 2.5, 1.8] }, false, ['Size']));
    expect(group.scale.x).toBeCloseTo(2);
    expect(group.position.y).toBeCloseTo(3.025 - 0.525 * 2);
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { Size: [1.35, 1.25, 0.9] }, false, ['Size']));
    expect(group.position.y).toBeCloseTo(2.5);
    // Round-trip RigType lalu dirty anggota authored.
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    expect(npc.rigType).toBe('R6');
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R15' }, false, ['RigType']));
    expect(npc.rigType).toBe('R15');
    patch(dirty('npc-r15-LeftLowerArm', 'Part', 'npc-r15',
      { Transparency: 0.5 }, false, ['Transparency']));
    expect(standard(npc.limb('LeftLowerArm')).opacity).toBe(0.5);
    // Humanoid kedua bukan pemilik: tidak mengganti rig.
    patch(dirty('humanoid-asing', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    expect(npc.rigType).toBe('R15');
    disposeScene(built.scene);
  });

  it('BodyColors: revert per segmen + pemenang tersisa diterapkan ulang', async () => {
    const b = bundle();
    // Warna segmen berbeda authored, tanpa BodyColors NPC R15.
    b.instances = b.instances.filter((i) => i.id !== 'npc-r15-colors');
    const setColor = (id: string, rgb: number[]) => {
      b.instances.find((i) => i.id === id)!.properties = {
        ...(b.instances.find((i) => i.id === id)!.properties ?? {}),
        Color: { $type: 'Color3', value: rgb },
      };
    };
    setColor('npc-r15-LeftUpperArm', [1, 0, 0]);
    setColor('npc-r15-LeftHand', [0, 0, 1]);
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    const bc = (id: string, rgb: number[]) => dirty(id, 'BodyColors', 'npc-r15',
      { BodyColors: { leftArm: rgb as [number, number, number] } },
      false, ['Parent', 'LeftArmColor3']);
    patch(bc('bc-a', [0, 1, 0]));
    expect(standard(npc.limb('LeftHand')).color.g).toBeGreaterThan(0.9);
    patch(bc('bc-b', [1, 1, 0]));
    expect(standard(npc.limb('LeftHand')).color.r).toBeGreaterThan(0.9);
    // Destroy pemenang: bc-a hijau kembali, bukan dasar.
    patch(dirty('bc-b', 'BodyColors', 'npc-r15', {}, true, ['Destroyed']));
    expect(standard(npc.limb('LeftHand')).color.g).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftHand')).color.r).toBeLessThan(0.1);
    // Destroy terakhir: warna segmen authored masing-masing.
    patch(dirty('bc-a', 'BodyColors', 'npc-r15', {}, true, ['Destroyed']));
    expect(standard(npc.limb('LeftUpperArm')).color.r).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });

  it('wajah duplikat authored terpromosi; pindah ke part Workspace jadi decal', async () => {
    const b = bundle();
    b.instances.push({
      id: 'starter-character-face-2', className: 'Decal', name: 'Face',
      parentId: 'starter-character-Head',
      properties: {
        Texture: 'rbxassetid://fixture-graphic',
        Face: { $type: 'Enum', value: { enum: 'NormalId', name: 'Front' } },
      },
    });
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    expect(built.report.rendered + built.report.fallback
      + built.report.nonRendered).toBe(built.report.total);
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const winner = faceMap(player);
    expect(winner).toBeTruthy();
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('starter-character-face', 'Decal', 'starter-character-Head',
      {}, true, ['Destroyed']));
    expect(faceMap(player)).toBeTruthy();
    expect(faceMap(player)).not.toBe(winner);
    // Pindah wajah tersisa ke Ground Workspace: keluar slot wajah.
    patch(dirty('starter-character-face-2', 'Decal', 'ground',
      { Texture: 'rbxassetid://fixture-graphic', Face: 'Front' },
      false, ['Parent']));
    expect(faceMap(player)).toBeNull();
    disposeScene(built.scene);
  });

  it('Handle datang sebelum Accessory tetap terpasang; Handle Tool tidak diadopsi', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch({ ...dirty('orphan-handle', 'Part', 'orphan-acc',
      { Size: [1.2, 0.3, 1.2], Color: [1, 0, 1], Transparency: 0 },
      false, ['Parent', 'Size', 'Color', 'Transparency'], true),
      name: 'Handle' });
    expect(player.group.getObjectByName('AccessoryHandle:orphan-acc'))
      .toBeUndefined();
    patch(dirty('orphan-acc', 'Accessory', 'character:local',
      { AccessoryType: 'Hat' }, false, ['Parent', 'AccessoryType'], true));
    expect(player.group.getObjectByName('AccessoryHandle:orphan-acc')
      ?.parent?.name).toBe('HeadPivot');
    // Handle Tool: parent Tool tidak pernah jadi Accessory.
    patch({ ...dirty('tool-handle', 'Part', 'tool-1',
      { Size: [1, 1, 1], Color: [1, 0, 0], Transparency: 0 },
      false, ['Parent', 'Size', 'Color', 'Transparency'], true),
      name: 'Handle' });
    patch(dirty('tool-1', 'Tool', 'character:local', {}, false, ['Parent'], true));
    expect(player.group.getObjectByName('AccessoryHandle:tool-1'))
      .toBeUndefined();
    disposeScene(built.scene);
  });

  it('accounting anggota rig lain + nama constructor bukan anggota', async () => {
    const b = bundle();
    // Player R6 authored tapi membawa LeftHand R15.
    b.instances.find((i) => i.id === 'starter-character-humanoid')!
      .properties = {
        RigType: { $type: 'Enum', value: { enum: 'HumanoidRigType', name: 'R6' } },
      };
    // NPC R6 + LeftHand ekstra: tidak di-rig, digambar apa adanya.
    b.instances.push({
      id: 'npc-r6-LeftHand', className: 'Part', name: 'LeftHand',
      parentId: 'npc-r6',
      properties: {
        Size: { $type: 'Vector3', value: [0.36, 0.45, 0.8] },
        CFrame: { $type: 'CFrame', value: {
          position: [3.2, 1.5, 0],
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        Anchored: true,
      },
    }, {
      id: 'constructor-part', className: 'Part', name: 'constructor',
      parentId: 'game/workspace',
      properties: {
        Size: { $type: 'Vector3', value: [1, 1, 1] },
        CFrame: { $type: 'CFrame', value: {
          position: [8, 0.5, 0],
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        Anchored: true,
      },
    });
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    expect(built.report.playerRigType).toBe('R6');
    expect(built.report.warnings).toContainEqual(expect.objectContaining({
      code: 'player-custom-part', instanceId: 'starter-character-LeftHand',
    }));
    expect(built.report.characterRigs).toBe(1);
    expect(built.report.rendered + built.report.fallback
      + built.report.nonRendered).toBe(built.report.total);
    disposeScene(built.scene);
  });

  it('Luau: StarterCharacter 15 part tanpa RigType eksplisit spawn R15', async () => {
    const b = bundle();
    delete b.instances.find((i) => i.id === 'starter-character-humanoid')!
      .properties!.RigType;
    const ctx = await DataModelContext.create(b, 'client', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      expect((await ctx.getAvatarState()).rigType).toBe('R15');
      await ctx.respawnCharacter(0, 3, 0);
      expect((await ctx.getAvatarState()).rigType).toBe('R15');
    } finally { ctx.destroy(); }
  });
});

describe('regresi review Sol ronde 2 (ADR-0045)', () => {
  it('aksesori Torso tetap di UpperTorso sesudah switch dua kali', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    rig.addAccessory({
      id: 'backpack', target: 'Torso', color: 0xffaa00,
      size: new THREE.Vector3(1, 1.2, 0.5),
      offset: new THREE.Vector3(0, 0, 0.75),
    });
    rig.setRigType('R6');
    expect(rig.group.getObjectByName('AccessoryHandle:backpack')
      ?.parent?.name).toBe('TorsoPivot');
    rig.setRigType('R15');
    expect(rig.group.getObjectByName('AccessoryHandle:backpack')
      ?.parent?.name).toBe('UpperTorsoPivot');
    rig.dispose();
  });

  it('removeLimb Head + dispose: material wajah tepat sekali', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    const mats = [...new Set(
      rig.limb('Head').material as THREE.MeshStandardMaterial[])];
    const spies = mats.map((m) => vi.spyOn(m, 'dispose'));
    rig.removeLimb('Head');
    rig.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('BodyColors terpasang menang atas override segmen lama sesudah switch', async () => {
    const b = bundle();
    b.instances = b.instances.filter((i) => i.id !== 'npc-r15-colors');
    const hand = b.instances.find((i) => i.id === 'npc-r15-LeftHand')!;
    hand.properties = { ...(hand.properties ?? {}),
      Color: { $type: 'Color3', value: [0, 0, 1] } };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    patch(dirty('bc-green', 'BodyColors', 'npc-r15',
      { BodyColors: { leftArm: [0, 1, 0] } },
      false, ['Parent', 'LeftArmColor3']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R15' }, false, ['RigType']));
    expect(standard(npc.limb('LeftHand')).color.g).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftHand')).color.b).toBeLessThan(0.1);
    disposeScene(built.scene);
  });

  it('player R6+LeftHand switch R15: dirty LeftHand mengenai mesh baru', async () => {
    const b = bundle();
    b.instances.find((i) => i.id === 'starter-character-humanoid')!
      .properties = {
        RigType: { $type: 'Enum', value: { enum: 'HumanoidRigType', name: 'R6' } },
      };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    expect(player.rigType).toBe('R6');
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R15' }, false, ['RigType'], true));
    patch(dirty('starter-character-LeftHand', 'Part', 'starter-character',
      { Transparency: 0.5 }, false, ['Transparency']));
    expect(standard(player.limb('LeftHand')).opacity).toBe(0.5);
    disposeScene(built.scene);
  });

  it('orphan Handle yang pindah ke Workspace tidak diadopsi snapshot basi', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch({ ...dirty('stale-handle', 'Part', 'stale-acc',
      { Size: [1.2, 0.3, 1.2], Color: [1, 0, 1], Transparency: 0 },
      false, ['Parent', 'Size', 'Color', 'Transparency'], true),
      name: 'Handle' });
    patch({ ...dirty('stale-handle', 'Part', 'game/workspace',
      { Size: [1.2, 0.3, 1.2] }, false, ['Parent']),
      name: 'Handle' });
    patch(dirty('stale-acc', 'Accessory', 'character:local',
      { AccessoryType: 'Hat' }, false, ['Parent', 'AccessoryType'], true));
    expect(player.group.getObjectByName('AccessoryHandle:stale-acc'))
      .toBeUndefined();
    disposeScene(built.scene);
  });

  it('Luau legacy: Head hilang/Folder bukan R15; respawn StarterCharacter menang', async () => {
    const legacy = () => {
      const b = bundle();
      delete b.instances.find((i) => i.id === 'starter-character-humanoid')!
        .properties!.RigType;
      return b;
    };
    const noHead = legacy();
    noHead.instances = noHead.instances.filter(
      (i) => i.id !== 'starter-character-Head'
        && i.id !== 'starter-character-face');
    const ctx1 = await DataModelContext.create(noHead, 'client', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      expect((await ctx1.getAvatarState()).rigType).toBe('R6');
    } finally { ctx1.destroy(); }
    const ctx2 = await DataModelContext.create(legacy(), 'client', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      expect((await ctx2.getAvatarState()).rigType).toBe('R15');
      await ctx2.run(
        'game:GetService("Players").LocalPlayer.Character.Humanoid.RigType'
        + ' = Enum.HumanoidRigType.R6', 'to-r6');
      await ctx2.respawnCharacter(0, 3, 0);
      expect((await ctx2.getAvatarState()).rigType).toBe('R15');
    } finally { ctx2.destroy(); }
  });
});

describe('regresi review Sol ronde 3 (ADR-0045)', () => {
  it('resize anchor lalu switch menjaga skala authored', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const group = built.objectsById.get('npc-r15-UpperTorso')!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { Size: [2.7, 2.5, 1.8] }, false, ['Size']));
    expect(group.scale.x).toBeCloseTo(2);
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    // Skala/telapak dipertahankan lintas rig (ronde 20).
    expect(group.scale.x).toBeCloseTo(2);
    disposeScene(built.scene);
  });

  it('BodyColors destroy saat R6, switch balik R15 warna segmen authored', async () => {
    const b = bundle();
    b.instances = b.instances.filter((i) => i.id !== 'npc-r15-colors');
    const setColor = (id: string, rgb: number[]) => {
      const inst = b.instances.find((i) => i.id === id)!;
      inst.properties = { ...(inst.properties ?? {}),
        Color: { $type: 'Color3', value: rgb } };
    };
    setColor('npc-r15-LeftUpperArm', [1, 0, 0]);
    setColor('npc-r15-LeftHand', [0, 0, 1]);
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('bc-x', 'BodyColors', 'npc-r15',
      { BodyColors: { leftArm: [0, 1, 0] } },
      false, ['Parent', 'LeftArmColor3']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    patch(dirty('bc-x', 'BodyColors', 'npc-r15', {}, true, ['Destroyed']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R15' }, false, ['RigType']));
    expect(standard(npc.limb('LeftUpperArm')).color.r).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });

  it('wajah player Transparency authored + runtime', async () => {
    const b = bundle();
    b.instances.find((i) => i.id === 'starter-character-face')!
      .properties = {
        ...b.instances.find((i) => i.id === 'starter-character-face')!
          .properties,
        Transparency: 1,
      };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const plane = () => player.group.getObjectByName('FaceDecal') as
      THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
    expect(plane().visible).toBe(false);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('starter-character-face', 'Decal', 'starter-character-Head',
        { Transparency: 0.25 }, false, ['Transparency']),
    ]);
    expect(plane().visible).toBe(true);
    expect(plane().material.opacity).toBeCloseTo(0.75);
    disposeScene(built.scene);
  });

  it('orphan Handle rename lalu pindah tidak diadopsi; spec aksesori lintas rig', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch({ ...dirty('grip-handle', 'Part', 'grip-acc',
      { Size: [1, 1, 1], Color: [1, 0, 0], Transparency: 0 },
      false, ['Parent', 'Size', 'Color', 'Transparency'], true),
      name: 'Handle' });
    patch({ ...dirty('grip-handle', 'Part', 'game/workspace',
      {}, false, ['Parent']), name: 'Grip' });
    patch(dirty('grip-acc', 'Accessory', 'character:local',
      { AccessoryType: 'Hat' }, false, ['Parent', 'AccessoryType'], true));
    expect(player.group.getObjectByName('AccessoryHandle:grip-acc'))
      .toBeUndefined();
    disposeScene(built.scene);

    const rigA = new CharacterRig({ rigType: 'R15' });
    const rigB = new CharacterRig({ rigType: 'R15' });
    rigA.addAccessory({
      id: 'pack', target: 'Torso', color: 0xffaa00,
      size: new THREE.Vector3(1, 1.2, 0.5),
      offset: new THREE.Vector3(0, 0, 0.75),
    });
    const holder = rigA.detachAccessory('pack')!;
    rigB.attachAccessory('pack', 'Torso', holder);
    rigB.setRigType('R6');
    rigB.setRigType('R15');
    expect(rigB.group.getObjectByName('AccessoryHandle:pack')
      ?.parent?.name).toBe('UpperTorsoPivot');
    rigA.dispose(); rigB.dispose();
  });

  it('Luau StarterCharacter parsial tanpa RigType respawn tetap R6', async () => {
    const b = bundle();
    b.instances = b.instances.filter((i) =>
      !i.id.startsWith('starter-character-')
      || ['starter-character-humanoid', 'starter-character-Head']
        .includes(i.id));
    delete b.instances.find((i) => i.id === 'starter-character-humanoid')!
      .properties!.RigType;
    const ctx = await DataModelContext.create(b, 'client', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      expect((await ctx.getAvatarState()).rigType).toBe('R6');
      await ctx.run(
        'game:GetService("Players").LocalPlayer.Character.Humanoid.RigType'
        + ' = Enum.HumanoidRigType.R15', 'to-r15');
      await ctx.respawnCharacter(0, 3, 0);
      expect((await ctx.getAvatarState()).rigType).toBe('R6');
    } finally { ctx.destroy(); }
  });
});

describe('regresi review Sol ronde 4 (ADR-0045)', () => {
  it('opasitas wajah + warna prosedural selamat switch/reset', () => {
    const rig = new CharacterRig({
      rigType: 'R15', colors: { head: new THREE.Color(1, 0, 0) },
    });
    rig.setFaceTexture(new THREE.Texture(), true);
    rig.setFaceOpacity(0);
    rig.setRigType('R6');
    const plane = rig.group.getObjectByName('FaceDecal') as THREE.Mesh;
    expect(plane.visible).toBe(false);
    rig.setFaceTexture(null);
    rig.setBodyColorGroup('head', new THREE.Color(0, 0, 1));
    rig.resetBodyColorsToBase();
    const mats = rig.limb('Head').material as THREE.MeshStandardMaterial[];
    const img = mats[5]!.map!.image as { data: Uint8ClampedArray };
    // Piksel dasar wajah prosedural kembali merah, bukan tint gelap.
    expect(img.data[0]).toBeGreaterThan(200);
    expect(img.data[2]).toBeLessThan(60);
    rig.dispose();
  });

  it('warna dirty anggota ikut lintas rig; Humanoid pindah lepas kendali', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { Color: [1, 0, 1] }, false, ['Color']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    expect(npc.rigType).toBe('R6');
    expect(standard(npc.limb('Torso')).color.r).toBeGreaterThan(0.9);
    expect(standard(npc.limb('Torso')).color.b).toBeGreaterThan(0.9);
    // Humanoid pindah keluar: RigType berikutnya tidak mengendalikan.
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'game/workspace',
      {}, false, ['Parent']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'game/workspace',
      { RigType: 'R15' }, false, ['RigType']));
    expect(npc.rigType).toBe('R6');
    disposeScene(built.scene);
  });

  it('orphan rename tanpa pindah parent tidak diadopsi', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch({ ...dirty('grip2-handle', 'Part', 'grip2-acc',
      { Size: [1, 1, 1], Color: [1, 0, 0], Transparency: 0 },
      false, ['Parent', 'Size', 'Color', 'Transparency'], true),
      name: 'Handle' });
    patch({ ...dirty('grip2-handle', 'Part', 'grip2-acc',
      { Size: [2, 1, 1] }, false, ['Size'], true), name: 'Grip' });
    patch(dirty('grip2-acc', 'Accessory', 'character:local',
      { AccessoryType: 'Hat' }, false, ['Parent', 'AccessoryType'], true));
    expect(player.group.getObjectByName('AccessoryHandle:grip2-acc'))
      .toBeUndefined();
    disposeScene(built.scene);
  });

  it('Luau dua Humanoid StarterCharacter: yang pertama menang', async () => {
    const b = bundle();
    b.instances.push({
      id: 'starter-character-humanoid-2', className: 'Humanoid',
      name: 'Humanoid', parentId: 'starter-character',
      properties: {
        RigType: { $type: 'Enum', value: { enum: 'HumanoidRigType', name: 'R6' } },
      },
    });
    const ctx = await DataModelContext.create(b, 'client', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      expect((await ctx.getAvatarState()).rigType).toBe('R15');
    } finally { ctx.destroy(); }
  });
});

describe('regresi review Sol ronde 5 (ADR-0045)', () => {
  it('tint wajah prosedural putih + plainFace ikut warna kepala', () => {
    const rig = new CharacterRig({
      rigType: 'R15', colors: { head: new THREE.Color(0.5, 0.25, 0.1) },
    });
    rig.setBodyColorGroup('head', new THREE.Color(0.2, 0.4, 0.6));
    const mats = rig.limb('Head').material as THREE.MeshStandardMaterial[];
    expect(mats[5]!.color.r).toBeCloseTo(1);
    rig.setFaceTexture(new THREE.Texture(), true);
    const mats2 = rig.limb('Head').material as THREE.MeshStandardMaterial[];
    expect(mats2[5]!.color.b).toBeCloseTo(0.6);
    rig.dispose();
  });

  it('warna part runtime adalah dasar revert BodyColors', async () => {
    const b = bundle();
    b.instances = b.instances.filter((i) => i.id !== 'npc-r15-colors');
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-LeftHand', 'Part', 'npc-r15',
      { Color: [1, 0, 1] }, false, ['Color']));
    patch(dirty('bc-y', 'BodyColors', 'npc-r15',
      { BodyColors: { leftArm: [0, 1, 0] } },
      false, ['Parent', 'LeftArmColor3']));
    patch(dirty('bc-y', 'BodyColors', 'npc-r15', {}, true, ['Destroyed']));
    expect(standard(npc.limb('LeftHand')).color.r).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });

  it('Luau dua StarterCharacter: model pertama menang', async () => {
    const b = bundle();
    b.instances.push({
      id: 'starter-character-2', className: 'Model',
      name: 'StarterCharacter', parentId: 'game/starterplayer',
      properties: {},
    }, {
      id: 'starter-character-2-humanoid', className: 'Humanoid',
      name: 'Humanoid', parentId: 'starter-character-2',
      properties: {
        RigType: { $type: 'Enum', value: { enum: 'HumanoidRigType', name: 'R6' } },
      },
    });
    const ctx = await DataModelContext.create(b, 'client', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      expect((await ctx.getAvatarState()).rigType).toBe('R15');
    } finally { ctx.destroy(); }
  });
});

describe('regresi review Sol ronde 6 (ADR-0045)', () => {
  it('BodyColors parsial tidak menimpa grup tanpa nilai', async () => {
    const b = bundle();
    const colors = b.instances.find((i) => i.id === 'npc-r15-colors')!;
    colors.properties = {
      TorsoColor3: { $type: 'Color3', value: [0, 1, 0] },
    };
    const setColor = (id: string, rgb: number[]) => {
      const inst = b.instances.find((i) => i.id === id)!;
      inst.properties = { ...(inst.properties ?? {}),
        Color: { $type: 'Color3', value: rgb } };
    };
    setColor('npc-r15-LeftUpperArm', [1, 0, 0]);
    setColor('npc-r15-LeftHand', [0, 0, 1]);
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    expect(standard(npc.limb('UpperTorso')).color.g).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftUpperArm')).color.r).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });

  it('revert warna Head runtime segera tanpa switch', () => {
    const rig = new CharacterRig({
      rigType: 'R15', colors: { head: new THREE.Color(1, 0, 0) },
    });
    rig.setBodyColor('Head', new THREE.Color(0, 0, 1));
    rig.setBodyColorGroup('head', new THREE.Color(0, 1, 0));
    rig.resetBodyColorsToBase();
    const mats = rig.limb('Head').material as THREE.MeshStandardMaterial[];
    const img = mats[5]!.map!.image as { data: Uint8ClampedArray };
    expect(img.data[2]).toBeGreaterThan(200);
    expect(mats[0]!.color.b).toBeGreaterThan(0.9);
    rig.dispose();
  });
});

describe('regresi review Sol ronde 7 (ADR-0045)', () => {
  it('destroy segmen tidak aktif tetap hilang sesudah switch balik', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    rig.setRigType('R6');
    rig.removeLimb('LeftHand');
    rig.setRigType('R15');
    expect(rig.limbMesh('LeftHand')).toBeUndefined();
    expect(rig.limbMesh('LeftUpperArm')).toBeTruthy();
    rig.dispose();
  });

  it('BodyColors parsial dirty tidak menimpa grup tanpa nilai', async () => {
    const b = bundle();
    const colors = b.instances.find((i) => i.id === 'npc-r15-colors')!;
    colors.properties = {
      TorsoColor3: { $type: 'Color3', value: [0, 1, 0] },
    };
    const setColor = (id: string, rgb: number[]) => {
      const inst = b.instances.find((i) => i.id === id)!;
      inst.properties = { ...(inst.properties ?? {}),
        Color: { $type: 'Color3', value: rgb } };
    };
    setColor('npc-r15-LeftUpperArm', [1, 0, 0]);
    setColor('npc-r15-LeftHand', [0, 0, 1]);
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('npc-r15-colors', 'BodyColors', 'npc-r15',
        { BodyColors: { torso: [1, 1, 0] } }, false, ['TorsoColor3']),
    ]);
    expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    expect(standard(npc.limb('LeftUpperArm')).color.r).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });

  it('respawn mengumumkan dirty RigType ke renderer', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const ctx = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      await ctx.drainDirty();
      await ctx.run(
        'game:GetService("Players").LocalPlayer.Character.Humanoid.RigType'
        + ' = Enum.HumanoidRigType.R6', 'to-r6');
      applyDirtyToScene(built.scene, built.objectsById,
        await ctx.drainDirty());
      expect(player.rigType).toBe('R6');
      await ctx.respawnCharacter(0, 3, 0);
      const entries = await ctx.drainDirty();
      expect(entries.find((e) => e.className === 'Humanoid' && e.props.RigType)?.props.RigType)
        .toBe('R15');
      applyDirtyToScene(built.scene, built.objectsById, entries);
      expect(player.rigType).toBe('R15');
      expect((await ctx.getAvatarState()).rigType).toBe('R15');
    } finally { ctx.destroy(); disposeScene(built.scene); }
  });
});

describe('regresi review Sol ronde 8 (ADR-0045)', () => {
  it('reparent BodyColors parsial tidak menimpa grup lain; Humanoid kembali berkuasa', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    const handBefore = standard(npc.limb('LeftHand')).color.clone();
    patch(dirty('bc-partial', 'BodyColors', 'game/workspace',
      { BodyColors: { torso: [1, 1, 0], leftArm: [1, 0, 0] } },
      false, ['TorsoColor3']));
    patch(dirty('bc-partial', 'BodyColors', 'npc-r15',
      { BodyColors: { torso: [1, 1, 0], leftArm: [1, 0, 0] } },
      false, ['Parent']));
    expect(standard(npc.limb('LeftHand')).color.equals(handBefore))
      .toBe(true);
    // Humanoid pindah lalu kembali: kendali pulih.
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'game/workspace',
      {}, false, ['Parent']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'game/workspace',
      { RigType: 'R6' }, false, ['RigType']));
    expect(npc.rigType).toBe('R15');
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      {}, false, ['Parent']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    expect(npc.rigType).toBe('R6');
    disposeScene(built.scene);
  });

  it('transparansi segmen player tidak aktif diterapkan saat aktif', async () => {
    const b = bundle();
    b.instances.find((i) => i.id === 'starter-character-humanoid')!
      .properties = {
        RigType: { $type: 'Enum', value: { enum: 'HumanoidRigType', name: 'R6' } },
      };
    const hand = b.instances.find((i) => i.id === 'starter-character-LeftHand')!;
    hand.properties = { ...(hand.properties ?? {}), Transparency: 1 };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('character:local/humanoid', 'Humanoid', 'character:local',
        { RigType: 'R15' }, false, ['RigType'], true),
    ]);
    expect(standard(player.limb('LeftHand')).opacity).toBe(0);
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 9 (ADR-0045)', () => {
  it('opasitas per segmen tidak menular sesudah switch bolak-balik', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (rigType: string) => applyDirtyToScene(
      built.scene, built.objectsById, [
        dirty('character:local/humanoid', 'Humanoid', 'character:local',
          { RigType: rigType }, false, ['RigType'], true),
      ]);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('starter-character-LeftUpperArm', 'Part', 'starter-character',
        { Transparency: 1 }, false, ['Transparency']),
    ]);
    patch('R6'); patch('R15');
    expect(standard(player.limb('LeftUpperArm')).opacity).toBe(0);
    expect(standard(player.limb('LeftHand')).opacity).toBe(1);
    disposeScene(built.scene);
  });

  it('Humanoid kembali menerapkan RigType terakhir tanpa tulis ulang', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'game/workspace',
      { RigType: 'R15' }, false, ['Parent']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'game/workspace',
      { RigType: 'R6' }, false, ['RigType']));
    expect(npc.rigType).toBe('R15');
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['Parent']));
    expect(npc.rigType).toBe('R6');
    disposeScene(built.scene);
  });

  it('refresh BodyColors torso tidak mengubah representatif lengan', () => {
    const rig = new CharacterRig({
      rigType: 'R15',
      colors: { leftArm: new THREE.Color(1, 0, 0) },
      partColors: {
        LeftUpperArm: new THREE.Color(1, 0, 0),
        LeftHand: new THREE.Color(0, 0, 1),
      },
    });
    rig.resetBodyColorsToBase();
    rig.setRigType('R6');
    expect(standard(rig.limb('LeftArm')).color.r).toBeGreaterThan(0.9);
    rig.dispose();
  });
});

describe('regresi review Sol ronde 10 (ADR-0045)', () => {
  it('opasitas segmen prosedural parsial tidak menular', async () => {
    const b = bundle();
    b.instances = b.instances.filter((i) =>
      !['starter-character-LeftLowerArm', 'starter-character-LeftHand']
        .includes(i.id));
    const upper = b.instances.find(
      (i) => i.id === 'starter-character-LeftUpperArm')!;
    upper.properties = { ...(upper.properties ?? {}), Transparency: 1 };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (rigType: string) => applyDirtyToScene(
      built.scene, built.objectsById, [
        dirty('character:local/humanoid', 'Humanoid', 'character:local',
          { RigType: rigType }, false, ['RigType'], true),
      ]);
    patch('R6'); patch('R15');
    expect(standard(player.limb('LeftUpperArm')).opacity).toBe(0);
    expect(standard(player.limb('LeftHand')).opacity).toBe(1);
    disposeScene(built.scene);
  });

  it('representatif grup mengikuti warna dasar terkini', () => {
    const rig = new CharacterRig({
      rigType: 'R15',
      colors: { leftArm: new THREE.Color(1, 0, 0) },
      partColors: { LeftUpperArm: new THREE.Color(1, 0, 0) },
    });
    rig.setBodyColor('LeftUpperArm', new THREE.Color(0, 0, 1));
    rig.resetBodyColorsToBase();
    rig.setRigType('R6');
    expect(standard(rig.limb('LeftArm')).color.b).toBeGreaterThan(0.9);
    rig.dispose();
  });

  it('tint Color3 wajah player diterapkan dirty', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('starter-character-face', 'Decal', 'starter-character-head',
        { Color3: [0, 0, 0], Face: 'Front', Transparency: 0 },
        false, ['Color3']),
    ]);
    const plane = player.group.getObjectByName('FaceDecal') as THREE.Mesh;
    const mat = plane.material as THREE.MeshStandardMaterial;
    expect(mat.color.r).toBe(0);
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 11 (ADR-0045)', () => {
  it('dirty warna/transparansi segmen tidak aktif tersimpan', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R6' }, false, ['RigType'], true));
    patch(dirty('starter-character-LeftHand', 'Part', 'starter-character',
      { Color: [0, 0, 1], Transparency: 0.5 }, false,
      ['Color', 'Transparency']));
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R15' }, false, ['RigType'], true));
    expect(standard(player.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    expect(standard(player.limb('LeftHand')).opacity).toBeCloseTo(0.5);
    disposeScene(built.scene);
  });

  it('BodyColors authored kedua terpromosi saat pemenang dihapus', async () => {
    const b = bundle();
    const first = b.instances.find((i) => i.id === 'npc-r15-colors')!;
    first.properties = {
      TorsoColor3: { $type: 'Color3', value: [1, 0, 0] },
    };
    b.instances.push({
      id: 'npc-r15-colors-2', className: 'BodyColors', name: 'BodyColors',
      parentId: 'npc-r15',
      properties: {
        TorsoColor3: { $type: 'Color3', value: [0, 0, 1] },
      },
    } as never);
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    expect(standard(npc.limb('UpperTorso')).color.r).toBeGreaterThan(0.9);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('npc-r15-colors', 'BodyColors', 'npc-r15', {}, true, ['Destroyed']),
    ]);
    expect(standard(npc.limb('UpperTorso')).color.b).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 12 (ADR-0045)', () => {
  it('edit jangkar NPC nonaktif + segmen nonaktif tidak bocor grup', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    patch(dirty('npc-r15-UpperTorso', 'Part', 'npc-r15',
      { Transparency: 0.5 }, false, ['Transparency']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R15' }, false, ['RigType']));
    expect(standard(npc.limb('UpperTorso')).opacity).toBeCloseTo(0.5);
    const upperBefore = standard(player.limb('LeftUpperArm')).color.clone();
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R6' }, false, ['RigType'], true));
    patch(dirty('starter-character-LeftHand', 'Part', 'starter-character',
      { Color: [0, 0, 1] }, false, ['Color']));
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R15' }, false, ['RigType'], true));
    expect(standard(player.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    expect(standard(player.limb('LeftUpperArm')).color.equals(upperBefore))
      .toBe(true);
    disposeScene(built.scene);
  });

  it('kandidat BodyColors grup disjoint konsisten build vs dirty', async () => {
    const b = bundle();
    const first = b.instances.find((i) => i.id === 'npc-r15-colors')!;
    first.properties = {
      TorsoColor3: { $type: 'Color3', value: [1, 0, 0] },
    };
    b.instances.push({
      id: 'npc-r15-colors-2', className: 'BodyColors', name: 'BodyColors',
      parentId: 'npc-r15',
      properties: {
        LeftArmColor3: { $type: 'Color3', value: [0, 0, 1] },
      },
    } as never);
    const hand = b.instances.find((i) => i.id === 'npc-r15-LeftHand')!;
    hand.properties = { ...(hand.properties ?? {}),
      Color: { $type: 'Color3', value: [0, 1, 0] } };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('npc-r15-colors', 'BodyColors', 'npc-r15',
        { BodyColors: { torso: [1, 1, 0] } }, false, ['TorsoColor3']),
    ]);
    expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 13 (ADR-0045)', () => {
  it('warna segmen rig lain authored + LTM + grup BodyColors lain utuh', async () => {
    const b = bundle();
    b.instances.find((i) => i.id === 'starter-character-humanoid')!
      .properties = {
        RigType: { $type: 'Enum', value: { enum: 'HumanoidRigType', name: 'R6' } },
      };
    const hand = b.instances.find((i) => i.id === 'starter-character-LeftHand')!;
    hand.properties = { ...(hand.properties ?? {}),
      Color: { $type: 'Color3', value: [0, 0, 1] } };
    const colors = b.instances.find((i) => i.id === 'starter-character-colors');
    if (colors) colors.properties = {
      TorsoColor3: { $type: 'Color3', value: [1, 0, 0] },
    };
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R15' }, false, ['RigType'], true));
    expect(standard(player.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    // LTM NPC jangkar lintas switch.
    patch(dirty('npc-r15-UpperTorso', 'Part', 'npc-r15',
      { Transparency: 0, LocalTransparencyModifier: 0.5 }, false,
      ['LocalTransparencyModifier']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R15' }, false, ['RigType']));
    expect(standard(npc.limb('UpperTorso')).opacity).toBeCloseTo(0.5);
    disposeScene(built.scene);
  });

  it('ubah TorsoColor3 tidak menghapus edit tangan', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const player = rigOf(
      built.scene.userData.playerAvatarGroup as THREE.Group)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R6' }, false, ['RigType'], true));
    patch(dirty('starter-character-LeftHand', 'Part', 'starter-character',
      { Color: [0, 0, 1] }, false, ['Color']));
    patch(dirty('character:local/humanoid', 'Humanoid', 'character:local',
      { RigType: 'R15' }, false, ['RigType'], true));
    patch(dirty('starter-character-colors', 'BodyColors',
      'starter-character',
      { BodyColors: { torso: [1, 1, 0] } }, false, ['TorsoColor3']));
    expect(standard(player.limb('UpperTorso')).color.g)
      .toBeGreaterThan(0.9);
    expect(standard(player.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 14 (ADR-0045)', () => {
  it('BodyColors authored luar rig + aksesori antar-rig + graphic torso hilang', async () => {
    const b = bundle();
    b.instances.push({
      id: 'bc-outside', className: 'BodyColors', name: 'BodyColors',
      parentId: 'game/workspace',
      properties: {
        TorsoColor3: { $type: 'Color3', value: [1, 0, 1] },
      },
    } as never);
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('bc-outside', 'BodyColors', 'npc-r15',
        { BodyColors: { torso: [1, 0, 1] } }, false, ['Parent']),
    ]);
    expect(standard(npc.limb('UpperTorso')).color.r).toBeGreaterThan(0.9);
    expect(standard(npc.limb('UpperTorso')).color.b).toBeGreaterThan(0.9);
    const rig6 = new CharacterRig({ rigType: 'R6' });
    const holder = rig6.addAccessory({
      id: 'pack', target: 'Torso', size: new THREE.Vector3(1, 1, 1),
      offset: new THREE.Vector3(0, 0, 0.8), color: 0xff0000,
    });
    const y6 = holder.position.y;
    rig6.detachAccessory('pack');
    const rig15 = new CharacterRig({ rigType: 'R15' });
    rig15.attachAccessory('pack', 'Torso', holder);
    expect(holder.position.y).toBeGreaterThan(y6);
    rig15.setGraphic(new THREE.Texture());
    rig15.removeLimb('UpperTorso');
    const graphic = rig15.group.getObjectByName('ShirtGraphic');
    expect(graphic?.visible).toBe(false);
    rig6.dispose(); rig15.dispose();
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 15 (ADR-0045)', () => {
  it('warna tangan tidak bocor; target aksesori bertahan rebuild', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    const upperBefore = standard(rig.limb('LeftUpperArm')).color.clone();
    rig.setBodyColor('LeftHand', new THREE.Color(0, 0, 1));
    rig.setRigType('R6'); rig.setRigType('R15');
    expect(standard(rig.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
    expect(standard(rig.limb('LeftUpperArm')).color.equals(upperBefore))
      .toBe(true);
    const holder = rig.addAccessory({
      id: 'hat', target: 'Head', size: new THREE.Vector3(1, 1, 1),
      offset: new THREE.Vector3(0, 0.8, 0), color: 0xff0000,
    });
    rig.detachAccessory('hat');
    rig.attachAccessory('hat', 'Torso', holder);
    const y = holder.position.y;
    rig.setRigType('R6');
    expect(holder.parent?.name).toBe('TorsoPivot');
    rig.setRigType('R15');
    expect(holder.parent?.name).toBe('UpperTorsoPivot');
    rig.dispose();
  });
});

describe('regresi review Sol ronde 16 (ADR-0045)', () => {
  it('part kustom di Folder membatalkan rig NPC', async () => {
    const b = bundle();
    b.instances.push(
      { id: 'npc-folder', className: 'Folder', name: 'Folder',
        parentId: 'npc-r15' } as never,
      { id: 'npc-custom', className: 'Part', name: 'Custom',
        parentId: 'npc-folder',
        properties: {
          Size: { $type: 'Vector3', value: [1, 1, 1] },
          CFrame: { $type: 'CFrame', value: {
            position: [-4, 5, 0],
            rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          } },
        } } as never,
    );
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    expect(built.objectsById.get('npc-r15-UpperTorso')?.userData.avatarRig)
      .toBeUndefined();
    expect(built.objectsById.has('npc-custom')).toBe(true);
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 17 (ADR-0045)', () => {
  it('part kustom di bawah Head membatalkan rig; warning luar Workspace tidak', async () => {
    const b = bundle();
    b.instances.push(
      { id: 'head-folder', className: 'Folder', name: 'Folder',
        parentId: 'npc-r15-Head' } as never,
      { id: 'head-custom', className: 'Part', name: 'Custom',
        parentId: 'head-folder' } as never,
    );
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    expect(built.objectsById.get('npc-r15-UpperTorso')?.userData.avatarRig)
      .toBeUndefined();
    disposeScene(built.scene);
    const b2 = bundle();
    b2.instances.push({ id: 'server-storage',
      className: 'ServerStorage', name: 'ServerStorage',
      parentId: null } as never);
    b2.instances.find((i) => i.id === 'npc-r15')!.parentId =
      'server-storage';
    const built2 = buildScene(b2, {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built2.ready;
    expect(built2.report.warnings.some(
      (w) => w.code === 'r15-incomplete')).toBe(false);
    disposeScene(built2.scene);
  });
});

describe('regresi review Sol ronde 18 (ADR-0045)', () => {
  it('part ekstra di Accessory membatalkan rig NPC', async () => {
    const b = bundle();
    const acc = b.instances.find((i) => i.className === 'Accessory'
      && i.parentId === 'npc-r15')!;
    b.instances.push({ id: 'acc-extra', className: 'Part',
      name: 'ExtraShell', parentId: acc.id } as never);
    const { load } = loader();
    const built = buildScene(b, { loadDecalImage: load, loadMeshObject: meshLoader });
    await built.ready;
    expect(built.objectsById.get('npc-r15-UpperTorso')?.userData.avatarRig)
      .toBeUndefined();
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 19 (ADR-0045)', () => {
  it('pose lompat naik langsung sesudah switch; topi tidak ikut BodyColors', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    rig.update(0.1, { speed: 0, grounded: false, verticalSpeed: 20 });
    rig.setRigType('R6');
    const pivot = rig.group.getObjectByName('LeftArmPivot');
    expect(Math.abs(pivot!.rotation.x)).toBeGreaterThan(0.1);
    rig.dispose();
    const cap = new CharacterRig({
      rigType: 'R15', accessory: 'cap',
      accessoryColor: new THREE.Color(1, 0, 0),
    } as never);
    cap.setBodyColorGroup('head', new THREE.Color(0, 0, 1));
    const mats = cap.limb('Head').material as THREE.MeshStandardMaterial[];
    expect(mats[2]!.color.r).toBeGreaterThan(0.9);
    cap.dispose();
  });
});

describe('regresi review Sol ronde 20 (ADR-0045)', () => {
  it('switch rig NPC mempertahankan telapak; HRP terlihat nonRendered', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r6-Torso')!)!;
    const yBefore = npc.group.position.y;
    const scaleBefore = npc.group.scale.y;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('npc-r6-humanoid', 'Humanoid', 'npc-r6',
        { RigType: 'R15' }, false, ['RigType']),
    ]);
    expect(npc.group.position.y).toBeCloseTo(yBefore);
    expect(npc.group.scale.y).toBeCloseTo(scaleBefore);
    disposeScene(built.scene);
    const b = bundle();
    const hrp = b.instances.find((i) => i.id === 'starter-character-hrp')!;
    hrp.properties = { ...(hrp.properties ?? {}), Transparency: 0 };
    const built2 = buildScene(b, {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built2.ready;
    expect(built2.report.warnings.some(
      (w) => w.instanceId === 'starter-character-hrp')).toBe(true);
    disposeScene(built2.scene);
  });
});

describe('regresi review Sol ronde 21 (ADR-0045)', () => {
  it('dirty CFrame/Size jangkar sesudah switch memakai basis authored', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    const y0 = npc.group.position.y;
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { CFrame: { position: [-4, 3.125, 0],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, false, ['CFrame']));
    expect(npc.group.position.y).toBeCloseTo(y0 + 0.1);
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { Size: [2.7, 2.5, 1.8] }, false, ['Size']));
    expect(npc.group.scale.y).toBeCloseTo(2);
    disposeScene(built.scene);
  });
});

describe('regresi review Sol ronde 22 (ADR-0045)', () => {
  it('Size-only sesudah switch mempertahankan posisi; scarf tint putih', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(dirty('npc-r15-humanoid', 'Humanoid', 'npc-r15',
      { RigType: 'R6' }, false, ['RigType']));
    patch(dirty('npc-r15-UpperTorso', 'MeshPart', 'npc-r15',
      { Size: [2.7, 2.5, 1.8] }, false, ['Size']));
    expect(npc.group.scale.y).toBeCloseTo(2);
    expect(npc.group.position.y).toBeCloseTo(1.975);
    disposeScene(built.scene);
    const scarf = new CharacterRig({
      rigType: 'R15', accessory: 'scarf',
      accessoryColor: new THREE.Color(1, 0, 0),
    } as never);
    scarf.setBodyColorGroup('torso', new THREE.Color(0, 1, 0));
    expect(standard(scarf.limb('UpperTorso')).color.r).toBe(1);
    scarf.dispose();
  });
});

describe('regresi review Sol ronde 23 (ADR-0045)', () => {
  it('opacity grup terbaru + revert lintas rig + scarf setBodyColor', () => {
    const rig = new CharacterRig({ rigType: 'R6' });
    const setOpacity = (name: string, opacity: number) => {
      const mat = standard(rig.limb(name as never));
      mat.opacity = opacity; mat.transparent = opacity < 1;
    };
    setOpacity('LeftArm', 0.75);
    rig.setRigType('R15'); rig.setRigType('R6');
    setOpacity('LeftArm', 0.2);
    rig.noteGroupOpacity('leftArm', 0.2);
    rig.setRigType('R15');
    expect(standard(rig.limb('LeftUpperArm')).opacity).toBeCloseTo(0.2);
    rig.dispose();
    const rig2 = new CharacterRig({
      rigType: 'R15',
      partColors: { LeftUpperArm: new THREE.Color(1, 0, 0) },
    });
    rig2.setBodyColor('LeftUpperArm', new THREE.Color(0, 0, 1));
    rig2.setRigType('R6');
    rig2.setBodyColorGroup('leftArm', new THREE.Color(0, 1, 0));
    rig2.resetBodyColorsToBase();
    expect(standard(rig2.limb('LeftArm')).color.b).toBeGreaterThan(0.9);
    rig2.dispose();
    const scarf = new CharacterRig({
      rigType: 'R15', accessory: 'scarf',
      accessoryColor: new THREE.Color(1, 0, 0),
    } as never);
    scarf.setBodyColor('UpperTorso', new THREE.Color(0, 1, 0));
    expect(standard(scarf.limb('UpperTorso')).color.r).toBe(1);
    scarf.dispose();
  });
});

describe('regresi review Sol ronde 31 (ADR-0045)', () => {
  it('warna representatif terbaru menang cache fallback', () => {
    const rig = new CharacterRig({ rigType: 'R15' });
    rig.setBodyColor('UpperTorso', new THREE.Color(1, 0, 0));
    rig.setRigType('R6');
    expect(standard(rig.limb('Torso')).color.r).toBeGreaterThan(0.9);
    rig.setRigType('R15');
    rig.setBodyColor('UpperTorso', new THREE.Color(0, 0, 1));
    rig.setRigType('R6');
    expect(standard(rig.limb('Torso')).color.b).toBeGreaterThan(0.9);
    rig.dispose();
  });
});

describe('regresi Dot PR75: alias BodyColors last-writer (ADR-0045)', () => {
  it('Luau A/B/A + B/A/B satu flush: drain+renderer penulis terakhir, grup lain utuh', async () => {
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    const output: string[] = [];
    const ctx = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: (e) => output.push(`${e.level}: ${e.message}`),
    });
    try {
      // Flush 1 (A/B/A): Color3 hijau -> BrickColor biru ->
      // Color3 merah eksak. Penulis terakhir Color3 harus menang
      // di drain (urutan changed) dan renderer; grup lain yang
      // disetel di flush sama + grup tak disentuh tetap utuh.
      await ctx.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc.LeftArmColor3 = Color3.fromRGB(255, 0, 255)
        bc.TorsoColor3 = Color3.fromRGB(0, 255, 0)
        bc.TorsoColor = BrickColor.new(23)
        bc.TorsoColor3 = Color3.fromRGB(255, 0, 0)
        print("alias1", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-aba');
      expect(output).toEqual(['print: alias1\t1004\t1\t0\t0']);
      const entries1 = await ctx.drainDirty();
      const bcEntry1 = entries1.find((e) => e.className === 'BodyColors')!;
      expect(bcEntry1.props.BodyColors?.torso).toEqual([1, 0, 0]);
      expect(bcEntry1.props.BodyColorsBrick?.torso).toBe(1004);
      expect(bcEntry1.props.BodyColors?.leftArm).toEqual([1, 0, 1]);
      const torsoKeys1 = (bcEntry1.changed ?? [])
        .filter((k) => k.startsWith('TorsoColor'));
      expect(torsoKeys1[torsoKeys1.length - 1]).toBe('TorsoColor3');
      patch(...entries1);
      expect(standard(npc.limb('UpperTorso')).color.r).toBeGreaterThan(0.9);
      expect(standard(npc.limb('UpperTorso')).color.g).toBeLessThan(0.1);
      expect(standard(npc.limb('LeftHand')).color.r).toBeGreaterThan(0.9);
      expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
      // Grup tak disentuh: kaki kiri authored biru tetap.
      expect(standard(npc.limb('LeftFoot')).color.b)
        .toBeGreaterThan(standard(npc.limb('LeftFoot')).color.r);

      // Flush 2 (B/A/B): BrickColor hijau -> Color3 biru ->
      // BrickColor merah terang. Penulis terakhir BrickColor
      // menang; Color3 kanonis mengikuti RGB BrickColor-nya.
      output.length = 0;
      await ctx.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc.TorsoColor = BrickColor.new(37)
        bc.TorsoColor3 = Color3.fromRGB(0, 0, 255)
        bc.TorsoColor = BrickColor.new(21)
        print("alias2", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-bab');
      expect(output).toEqual([
        `print: alias2\t21\t${196 / 255}\t${40 / 255}\t${28 / 255}`,
      ]);
      const entries2 = await ctx.drainDirty();
      const bcEntry2 = entries2.find((e) => e.className === 'BodyColors')!;
      expect(bcEntry2.props.BodyColors?.torso)
        .toEqual([196 / 255, 40 / 255, 28 / 255]);
      expect(bcEntry2.props.BodyColorsBrick?.torso).toBe(21);
      const torsoKeys2 = (bcEntry2.changed ?? [])
        .filter((k) => k.startsWith('TorsoColor'));
      expect(torsoKeys2[torsoKeys2.length - 1]).toBe('TorsoColor');
      patch(...entries2);
      const torso = standard(npc.limb('UpperTorso')).color;
      expect(torso.r).toBeGreaterThan(0.5);
      expect(torso.g).toBeLessThan(0.1);
      expect(torso.b).toBeLessThan(0.1);
      // Grup lain dari flush 1 + authored tetap utuh.
      expect(standard(npc.limb('LeftHand')).color.b).toBeGreaterThan(0.9);
      expect(standard(npc.limb('LeftFoot')).color.b)
        .toBeGreaterThan(standard(npc.limb('LeftFoot')).color.r);
    } finally { ctx.destroy(); }

    // Renderer murni: changed A/B/A dan B/A/B (duplikat kunci)
    // dalam satu entry — penulis terakhir yang menang.
    patch(dirty('bc-alias', 'BodyColors', 'npc-r15', {
      BodyColors: { torso: [0, 1, 0] }, BodyColorsBrick: { torso: 23 },
    }, false, ['Parent', 'TorsoColor3', 'TorsoColor', 'TorsoColor3']));
    expect(standard(npc.limb('UpperTorso')).color.g).toBeGreaterThan(0.9);
    patch(dirty('bc-alias', 'BodyColors', 'npc-r15', {
      BodyColors: { torso: [0, 1, 0] }, BodyColorsBrick: { torso: 23 },
    }, false, ['TorsoColor', 'TorsoColor3', 'TorsoColor']));
    const torsoBlue = standard(npc.limb('UpperTorso')).color;
    expect(torsoBlue.b).toBeGreaterThan(torsoBlue.g);
    expect(torsoBlue.g).toBeLessThan(0.5);
    disposeScene(built.scene);
  });

  it('replikasi server->client alias konvergen ke Color3 eksak penulis terakhir', async () => {
    const serverOut: string[] = [];
    const clientOut: string[] = [];
    const server = await DataModelContext.create(bundle(), 'server', {
      hostFunctions: {}, onOutput: (e) => serverOut.push(e.message),
    });
    const client = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: (e) => clientOut.push(e.message),
    });
    try {
      await server.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc.TorsoColor3 = Color3.new(1, 0, 0)
        bc.TorsoColor = BrickColor.new(23)
        bc.TorsoColor3 = Color3.new(0.2, 0.4, 0.6)
      `, 'bodycolors-repl-server');
      await client.applyReplication(await server.drainReplication());
      await client.run(`
        local bc = workspace["npc-r15"].BodyColors
        print("repl", bc.TorsoColor3.R, bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-repl-client');
      expect(clientOut).toEqual(['repl\t0.2\t0.4\t0.6']);
      const entries = await client.drainDirty();
      const bcEntry = entries.find((e) => e.className === 'BodyColors')!;
      expect(bcEntry.props.BodyColors?.torso).toEqual([0.2, 0.4, 0.6]);
      const torsoKeys = (bcEntry.changed ?? [])
        .filter((k) => k.startsWith('TorsoColor'));
      expect(torsoKeys[torsoKeys.length - 1]).toBe('TorsoColor3');
    } finally { server.destroy(); client.destroy(); }
  });

  it('alias nilai sama: Color3 off-palette -> BrickColor sama penulis terakhir', async () => {
    // Color3 eksak (0.2,0.4,0.6) di luar palet memetakan ke
    // BrickColor 23 (RGB palet 13,105,172). Menulis BrickColor 23
    // yang nilainya sama dengan turunan itu tetap penulis
    // terakhir: Color3 harus dikanonisasi ke RGB palet, bukan
    // no-op yang mempertahankan warna eksak off-palette. No-op
    // hanya bila alias tertulis DAN pasangannya tidak berubah.
    const palette = [13 / 255, 105 / 255, 172 / 255];
    const exact = [0.2, 0.4, 0.6];
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    const torsoIs = (rgb: number[]) => {
      const want = new THREE.Color().setRGB(
        rgb[0]!, rgb[1]!, rgb[2]!, THREE.SRGBColorSpace);
      const got = standard(npc.limb('UpperTorso')).color;
      expect(got.r).toBeCloseTo(want.r, 6);
      expect(got.g).toBeCloseTo(want.g, 6);
      expect(got.b).toBeCloseTo(want.b, 6);
    };
    const torsoTail = (entries: DirtyEntry[]) => {
      const entry = entries.find((e) => e.className === 'BodyColors')!;
      const keys = (entry.changed ?? [])
        .filter((k) => k.startsWith('TorsoColor'));
      return { entry, tail: keys[keys.length - 1] };
    };

    const output: string[] = [];
    const ctx = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: (e) => output.push(e.message),
    });
    try {
      await ctx.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc:GetPropertyChangedSignal("TorsoColor"):Connect(function()
          print("sig-brick") end)
        bc:GetPropertyChangedSignal("TorsoColor3"):Connect(function()
          print("sig-color3") end)
        bc.TorsoColor3 = Color3.new(0.2, 0.4, 0.6)
        print("off", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-same-off');
      expect(output[output.length - 1]).toBe('off\t23\t0.2\t0.4\t0.6');
      const offEntries = await ctx.drainDirty();
      const off = torsoTail(offEntries);
      expect(off.entry.props.BodyColors?.torso).toEqual(exact);
      expect(off.entry.props.BodyColorsBrick?.torso).toBe(23);
      expect(off.tail).toBe('TorsoColor3');
      patch(...offEntries);
      torsoIs(exact);

      // Tulis ulang Color3 yang sama: pasangan BrickColor juga
      // tidak berubah -> no-op murni (tanpa sinyal/dirty).
      output.length = 0;
      await ctx.run(`
        workspace["npc-r15"].BodyColors.TorsoColor3 =
          Color3.new(0.2, 0.4, 0.6)
      `, 'bodycolors-same-color3-noop');
      expect(output).toEqual([]);
      expect((await ctx.drainDirty())
        .find((e) => e.className === 'BodyColors')).toBeUndefined();
      torsoIs(exact);

      // BrickColor 23 yang sama adalah penulis terakhir baru:
      // pasangan Color3 berubah ke RGB palet, sinyal pasangan
      // lalu alias tertulis, dirty berakhir di TorsoColor.
      await ctx.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc.TorsoColor = BrickColor.new(23)
        print("same-brick", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-same-brick');
      expect(output).toEqual([
        'sig-color3', 'sig-brick',
        `same-brick\t23\t${palette[0]}\t${palette[1]}\t${palette[2]}`,
      ]);
      const brickEntries = await ctx.drainDirty();
      const brick = torsoTail(brickEntries);
      expect(brick.entry.props.BodyColors?.torso).toEqual(palette);
      expect(brick.entry.props.BodyColorsBrick?.torso).toBe(23);
      expect(brick.tail).toBe('TorsoColor');
      patch(...brickEntries);
      torsoIs(palette);

      // Sekarang kedua alias sama dan pasangan tidak berubah:
      // no-op murni untuk keduanya.
      output.length = 0;
      await ctx.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc.TorsoColor = BrickColor.new(23)
        bc.TorsoColor3 = Color3.fromRGB(13, 105, 172)
      `, 'bodycolors-same-pair-noop');
      expect(output).toEqual([]);
      expect((await ctx.drainDirty())
        .find((e) => e.className === 'BodyColors')).toBeUndefined();
      torsoIs(palette);
    } finally { ctx.destroy(); }

    // Renderer murni: snapshot pasangan yang sama (Color3
    // off-palette + BrickColor turunannya), ekor `changed`
    // menentukan penulis terakhir.
    patch(dirty('npc-r15-colors', 'BodyColors', 'npc-r15', {
      BodyColors: { torso: exact as [number, number, number] },
      BodyColorsBrick: { torso: 23 },
    }, false, ['TorsoColor3', 'TorsoColor']));
    torsoIs(palette);
    patch(dirty('npc-r15-colors', 'BodyColors', 'npc-r15', {
      BodyColors: { torso: exact as [number, number, number] },
      BodyColorsBrick: { torso: 23 },
    }, false, ['TorsoColor', 'TorsoColor3']));
    torsoIs(exact);

    // Replikasi server->client: urutan yang sama harus
    // konvergen di client (BrickColor sama tidak boleh
    // ditelan same-value check replikasi), lalu dirty client
    // menggerakkan renderer ke RGB palet.
    const clientOut: string[] = [];
    const server = await DataModelContext.create(bundle(), 'server', {
      hostFunctions: {}, onOutput: () => {},
    });
    const client = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: (e) => clientOut.push(e.message),
    });
    try {
      await server.run(`
        workspace["npc-r15"].BodyColors.TorsoColor3 =
          Color3.new(0.2, 0.4, 0.6)
      `, 'bodycolors-same-repl-off');
      await client.applyReplication(await server.drainReplication());
      await client.run(`
        local bc = workspace["npc-r15"].BodyColors
        print("client-off", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-same-repl-client-off');
      expect(clientOut).toEqual(['client-off\t23\t0.2\t0.4\t0.6']);
      const clientOff = await client.drainDirty();
      expect(torsoTail(clientOff).tail).toBe('TorsoColor3');
      patch(...clientOff);
      torsoIs(exact);

      await server.run(`
        workspace["npc-r15"].BodyColors.TorsoColor =
          BrickColor.new(23)
      `, 'bodycolors-same-repl-brick');
      const repl = await server.drainReplication();
      expect(repl).not.toBe('[]');
      await client.applyReplication(repl);
      clientOut.length = 0;
      await client.run(`
        local bc = workspace["npc-r15"].BodyColors
        print("client-brick", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-same-repl-client-brick');
      expect(clientOut).toEqual([
        `client-brick\t23\t${palette[0]}\t${palette[1]}\t${palette[2]}`,
      ]);
      const clientBrick = await client.drainDirty();
      const clientTail = torsoTail(clientBrick);
      expect(clientTail.entry.props.BodyColors?.torso).toEqual(palette);
      expect(clientTail.entry.props.BodyColorsBrick?.torso).toBe(23);
      expect(clientTail.tail).toBe('TorsoColor');
      patch(...clientBrick);
      torsoIs(palette);

      // No-op murni di server tidak mereplikasi apa pun.
      await server.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc.TorsoColor = BrickColor.new(23)
        bc.TorsoColor3 = Color3.fromRGB(13, 105, 172)
      `, 'bodycolors-same-repl-noop');
      expect(await server.drainReplication()).toBe('[]');
    } finally { server.destroy(); client.destroy(); }
    disposeScene(built.scene);
  });

  it('callback tulis sekali atomik: dirty tail + renderer + replikasi client', async () => {
    // Dot PR75 loop3 P2: pasangan alias adalah satu commit.
    // Kedua prop tercatat dirty/replikasi sebelum notifikasi
    // pertama, dan apply replikasi client meng-commit pasangan
    // satu grup sekali — callback yang menulis sekali saat
    // notifikasi pertama adalah penulis terakhir (nilai, ekor
    // `changed`, dan warna renderer mengikuti callback, bukan
    // ditulis ulang oleh separuh pasangan yang belum diterapkan
    // atau oleh penandaan dirty penulis luar sesudah callback).
    const palette = [13 / 255, 105 / 255, 172 / 255];
    const exact = [0.2, 0.4, 0.6];
    const redPalette = [196 / 255, 40 / 255, 28 / 255];
    const { load } = loader();
    const built = buildScene(bundle(), {
      loadDecalImage: load, loadMeshObject: meshLoader,
    });
    await built.ready;
    const npc = rigOf(built.objectsById.get('npc-r15-UpperTorso')!)!;
    const patch = (...entries: DirtyEntry[]) =>
      applyDirtyToScene(built.scene, built.objectsById, entries);
    const torsoIs = (rgb: number[]) => {
      const want = new THREE.Color().setRGB(
        rgb[0]!, rgb[1]!, rgb[2]!, THREE.SRGBColorSpace);
      const got = standard(npc.limb('UpperTorso')).color;
      expect(got.r).toBeCloseTo(want.r, 6);
      expect(got.g).toBeCloseTo(want.g, 6);
      expect(got.b).toBeCloseTo(want.b, 6);
    };
    const torsoTail = (entries: DirtyEntry[]) => {
      const entry = entries.find((e) => e.className === 'BodyColors')!;
      const keys = (entry.changed ?? [])
        .filter((k) => k.startsWith('TorsoColor'));
      return { entry, tail: keys[keys.length - 1] };
    };

    // Luau lokal, arah BrickColor -> callback Color3 eksak:
    // tulis TorsoColor=23 mengkanonisasi Color3 ke palet dan
    // mem-fire sinyal Color3 pertama; callback menulis Color3
    // eksak sekali. Ekor dirty harus TorsoColor3 (callback
    // penulis terakhir) dan renderer warna eksak, bukan palet.
    const output: string[] = [];
    const ctx = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: (e) => output.push(e.message),
    });
    try {
      await ctx.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc:SetAttribute("cbColor3", true)
        bc:SetAttribute("cbBrick", false)
        bc:GetPropertyChangedSignal("TorsoColor3"):Connect(function()
          print("sig-color3", bc.TorsoColor.Number, bc.TorsoColor3.R,
            bc.TorsoColor3.G, bc.TorsoColor3.B)
          if bc:GetAttribute("cbColor3") then
            bc:SetAttribute("cbColor3", false)
            bc.TorsoColor3 = Color3.new(0.2, 0.4, 0.6)
          end
        end)
        bc:GetPropertyChangedSignal("TorsoColor"):Connect(function()
          print("sig-brick", bc.TorsoColor.Number, bc.TorsoColor3.R,
            bc.TorsoColor3.G, bc.TorsoColor3.B)
          if bc:GetAttribute("cbBrick") then
            bc:SetAttribute("cbBrick", false)
            bc.TorsoColor = BrickColor.new(21)
          end
        end)
        bc.TorsoColor = BrickColor.new(23)
        print("local-brick", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-callback-local-brick');
      expect(output).toEqual([
        `sig-color3\t23\t${palette[0]}\t${palette[1]}\t${palette[2]}`,
        'sig-color3\t23\t0.2\t0.4\t0.6',
        'sig-brick\t23\t0.2\t0.4\t0.6',
        'local-brick\t23\t0.2\t0.4\t0.6',
      ]);
      const localBrick = torsoTail(await ctx.drainDirty());
      expect(localBrick.entry.props.BodyColors?.torso).toEqual(exact);
      expect(localBrick.entry.props.BodyColorsBrick?.torso).toBe(23);
      expect(localBrick.tail).toBe('TorsoColor3');
      patch(localBrick.entry);
      torsoIs(exact);

      // Arah sebaliknya: tulis Color3 hijau mem-fire sinyal
      // BrickColor pertama; callback menulis BrickColor 21
      // sekali. Ekor dirty harus TorsoColor.
      output.length = 0;
      await ctx.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc:SetAttribute("cbBrick", true)
        bc.TorsoColor3 = Color3.fromRGB(0, 255, 0)
        print("local-color3", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-callback-local-color3');
      expect(output[output.length - 1]).toBe(
        `local-color3\t21\t${redPalette[0]}\t${redPalette[1]}`
        + `\t${redPalette[2]}`);
      const localColor3 = torsoTail(await ctx.drainDirty());
      expect(localColor3.entry.props.BodyColors?.torso)
        .toEqual(redPalette);
      expect(localColor3.entry.props.BodyColorsBrick?.torso).toBe(21);
      expect(localColor3.tail).toBe('TorsoColor');
      patch(localColor3.entry);
      torsoIs(redPalette);
    } finally { ctx.destroy(); }

    // Replikasi client: pasangan satu grup satu commit.
    // Fase 1 server menulis Color3 eksak (delta kedua prop);
    // callback client pada notifikasi pertama (Changed
    // TorsoColor) harus sudah melihat pasangan akhir eksak/23,
    // lalu menulis BrickColor 21 sekali — separuh pasangan
    // replikasi tidak boleh menimpanya sesudah callback.
    const clientOut: string[] = [];
    const server = await DataModelContext.create(bundle(), 'server', {
      hostFunctions: {}, onOutput: () => {},
    });
    const client = await DataModelContext.create(bundle(), 'client', {
      hostFunctions: {}, onOutput: (e) => clientOut.push(e.message),
    });
    try {
      await client.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc:SetAttribute("cbBrick", true)
        bc:SetAttribute("cbColor3", false)
        bc.Changed:Connect(function(prop)
          if prop == "TorsoColor" and bc:GetAttribute("cbBrick") then
            bc:SetAttribute("cbBrick", false)
            print("client-cb-brick", bc.TorsoColor.Number,
              bc.TorsoColor3.R, bc.TorsoColor3.G, bc.TorsoColor3.B)
            bc.TorsoColor = BrickColor.new(21)
          end
        end)
        bc:GetPropertyChangedSignal("TorsoColor3"):Connect(function()
          if bc:GetAttribute("cbColor3") then
            bc:SetAttribute("cbColor3", false)
            print("client-cb-color3", bc.TorsoColor.Number,
              bc.TorsoColor3.R, bc.TorsoColor3.G, bc.TorsoColor3.B)
            bc.TorsoColor3 = Color3.new(0.2, 0.4, 0.6)
          end
        end)
      `, 'bodycolors-callback-client-connect');
      await server.run(`
        workspace["npc-r15"].BodyColors.TorsoColor3 =
          Color3.new(0.2, 0.4, 0.6)
      `, 'bodycolors-callback-repl-exact');
      await client.applyReplication(await server.drainReplication());
      await client.run(`
        local bc = workspace["npc-r15"].BodyColors
        print("client-exact", bc.TorsoColor.Number, bc.TorsoColor3.R,
          bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-callback-client-exact');
      expect(clientOut).toEqual([
        'client-cb-brick\t23\t0.2\t0.4\t0.6',
        `client-exact\t21\t${redPalette[0]}\t${redPalette[1]}`
        + `\t${redPalette[2]}`,
      ]);
      const clientExact = torsoTail(await client.drainDirty());
      expect(clientExact.entry.props.BodyColors?.torso)
        .toEqual(redPalette);
      expect(clientExact.entry.props.BodyColorsBrick?.torso).toBe(21);
      expect(clientExact.tail).toBe('TorsoColor');
      patch(clientExact.entry);
      torsoIs(redPalette);

      // Fase 2 arah sebaliknya: server menulis BrickColor 23
      // yang sama (Color3 eksak server dikanonisasi ke palet,
      // delta kedua prop); callback client pada sinyal Color3
      // pertama menulis Color3 eksak sekali dan harus menang
      // atas commit pasangan replikasi.
      clientOut.length = 0;
      await client.run(
        'workspace["npc-r15"].BodyColors:SetAttribute("cbColor3", true)',
        'bodycolors-callback-client-arm');
      await server.run(`
        workspace["npc-r15"].BodyColors.TorsoColor =
          BrickColor.new(23)
      `, 'bodycolors-callback-repl-palette');
      await client.applyReplication(await server.drainReplication());
      await client.run(`
        local bc = workspace["npc-r15"].BodyColors
        print("client-palette", bc.TorsoColor.Number,
          bc.TorsoColor3.R, bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-callback-client-palette');
      expect(clientOut).toEqual([
        `client-cb-color3\t23\t${palette[0]}\t${palette[1]}`
        + `\t${palette[2]}`,
        'client-palette\t23\t0.2\t0.4\t0.6',
      ]);
      const clientPalette = torsoTail(await client.drainDirty());
      expect(clientPalette.entry.props.BodyColors?.torso)
        .toEqual(exact);
      expect(clientPalette.entry.props.BodyColorsBrick?.torso).toBe(23);
      expect(clientPalette.tail).toBe('TorsoColor3');
      patch(clientPalette.entry);
      torsoIs(exact);

      // Callback di server: kedua prop tercatat replikasi
      // sebelum notifikasi pertama, callback menulis Color3
      // eksak sekali, dan client menerima pasangan akhir
      // callback sebagai satu commit (ekor TorsoColor3).
      const serverExact = [1, 0.5, 0.25];
      await server.run(`
        local bc = workspace["npc-r15"].BodyColors
        bc:SetAttribute("cbColor3", true)
        bc:GetPropertyChangedSignal("TorsoColor3"):Connect(function()
          if bc:GetAttribute("cbColor3") then
            bc:SetAttribute("cbColor3", false)
            bc.TorsoColor3 = Color3.new(1, 0.5, 0.25)
          end
        end)
        bc.TorsoColor = BrickColor.new(37)
      `, 'bodycolors-callback-server');
      await client.applyReplication(await server.drainReplication());
      clientOut.length = 0;
      await client.run(`
        local bc = workspace["npc-r15"].BodyColors
        print("client-server-cb", bc.TorsoColor.Number,
          bc.TorsoColor3.R, bc.TorsoColor3.G, bc.TorsoColor3.B)
      `, 'bodycolors-callback-client-server-cb');
      expect(clientOut).toEqual(['client-server-cb\t106\t1\t0.5\t0.25']);
      const clientServerCb = torsoTail(await client.drainDirty());
      expect(clientServerCb.entry.props.BodyColors?.torso)
        .toEqual(serverExact);
      expect(clientServerCb.entry.props.BodyColorsBrick?.torso).toBe(106);
      expect(clientServerCb.tail).toBe('TorsoColor3');
      patch(clientServerCb.entry);
      torsoIs(serverExact);
    } finally { server.destroy(); client.destroy(); }
    disposeScene(built.scene);
  });
});
