import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  avatarExtents, buildAvatar, CHARACTER_TRIANGLE_BUDGET,
  characterTriangleCount, rigOf,
} from '../src/character/avatar';
import { animateSceneCharacters, applyDirtyToScene, buildScene } from '../src/render/scene';
import type { DirtyEntry } from '../src/luau/DataModel';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';

const cf = (x: number, y: number, z: number) => ({
  $type: 'CFrame',
  value: { position: [x, y, z], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
});
const v3 = (x: number, y: number, z: number) => ({ $type: 'Vector3', value: [x, y, z] });
const c3 = (r: number, g: number, b: number) => ({ $type: 'Color3', value: [r, g, b] });

function npcBundle(extra: BundleInstance[] = []): PlaytestBundle {
  const limb = (name: string, size: [number, number, number], pos: [number, number, number], color: [number, number, number]): BundleInstance => ({
    id: `game/workspace/npc/${name.toLowerCase()}`,
    className: 'Part', name, parentId: 'game/workspace/npc',
    properties: { Size: v3(...size), CFrame: cf(...pos), Color: c3(...color) },
  });
  return {
    schemaVersion: 1,
    meta: { gameName: 'V6Fixture', exportedAt: '2026-12-14T00:00:00Z', exporterVersion: 'test' },
    instances: [
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
      { id: 'game/workspace/npc', className: 'Model', name: 'Npc', parentId: 'game/workspace' },
      { id: 'game/workspace/npc/humanoid', className: 'Humanoid', name: 'Humanoid', parentId: 'game/workspace/npc' },
      limb('HumanoidRootPart', [2, 2, 1], [0, 3, 0], [0.5, 0.5, 0.5]),
      limb('Torso', [2, 2, 1], [0, 3, 0], [0, 0, 1]),
      limb('Head', [1.2, 1.2, 1.2], [0, 4.6, 0], [1, 0.8, 0.2]),
      limb('LeftArm', [1, 2, 1], [-1.5, 3, 0], [1, 0.8, 0.2]),
      limb('RightArm', [1, 2, 1], [1.5, 3, 0], [1, 0.8, 0.2]),
      limb('LeftLeg', [1, 1, 1], [-0.5, 1.5, 0], [0.2, 0.6, 0.2]),
      limb('RightLeg', [1, 1, 1], [0.5, 1.5, 0], [0.2, 0.6, 0.2]),
      {
        id: 'game/workspace/npc/bodycolors', className: 'BodyColors',
        name: 'Body Colors', parentId: 'game/workspace/npc',
        properties: {
          TorsoColor3: c3(1, 0, 0),
          HeadColor: { $type: 'BrickColor', value: 21 },
        },
      },
      {
        id: 'game/workspace/npc/hat', className: 'Accessory',
        name: 'Hat', parentId: 'game/workspace/npc',
      },
      {
        id: 'game/workspace/npc/hat/handle', className: 'Part',
        name: 'Handle', parentId: 'game/workspace/npc/hat',
        properties: { Size: v3(1.4, 0.6, 1.4), CFrame: cf(0, 5.4, 0), Color: c3(0.1, 0.7, 0.1) },
      },
      ...extra,
    ],
    scripts: [], assets: [], warnings: [],
  };
}

describe('V6 rig R6', () => {
  it('persis 72 segitiga, 6 anggota, siluet 2x5x2 (aksesori tekstur)', () => {
    for (const accessory of ['none', 'cap', 'scarf'] as const) {
      const group = buildAvatar({ accessory });
      expect(characterTriangleCount(group)).toBe(CHARACTER_TRIANGLE_BUDGET);
      const names: string[] = [];
      group.traverse((o) => { if (o instanceof THREE.Mesh) names.push(o.name); });
      expect(names.sort()).toEqual(['Head', 'LeftArm', 'LeftLeg', 'RightArm', 'RightLeg', 'Torso']);
      const ext = avatarExtents(group);
      expect(ext.x).toBeCloseTo(2, 6);
      expect(ext.y).toBeCloseTo(5, 6);
      expect(ext.z).toBeLessThanOrEqual(2);
    }
  });

  it('pose jalan: lengan/kaki berlawanan fase; idle diam; lompat lengan naik', () => {
    const rig = rigOf(buildAvatar())!;
    let maxSwing = 0;
    for (let i = 0; i < 30; i++) {
      rig.update(1 / 60, { speed: 16, grounded: true });
      maxSwing = Math.max(maxSwing, Math.abs(rig.limbRotationX('LeftLeg')));
    }
    expect(rig.pose).toBe('walk');
    expect(maxSwing).toBeGreaterThan(0.5);
    expect(rig.limbRotationX('LeftLeg')).toBeCloseTo(-rig.limbRotationX('RightLeg'), 6);
    expect(rig.limbRotationX('LeftArm')).toBeCloseTo(-rig.limbRotationX('LeftLeg'), 3);

    const idle = rigOf(buildAvatar())!;
    for (let i = 0; i < 60; i++) idle.update(1 / 60, { speed: 0, grounded: true });
    expect(idle.pose).toBe('idle');
    expect(Math.abs(idle.limbRotationX('LeftLeg'))).toBeLessThan(0.01);

    const jump = rigOf(buildAvatar())!;
    for (let i = 0; i < 30; i++) jump.update(1 / 60, { speed: 8, grounded: false, verticalSpeed: 20 });
    expect(jump.pose).toBe('jump');
    expect(jump.limbRotationX('LeftArm')).toBeLessThan(-2);
    expect(jump.limbRotationX('LeftLeg')).not.toBeCloseTo(jump.limbRotationX('RightLeg'), 3);
  });

  it('NPC bundle R6 jadi satu rig: BodyColors menang, Handle nyata, hitungan utuh', () => {
    const built = buildScene(npcBundle());
    expect(built.report.characterRigs).toBe(1);
    expect(built.report.rendered + built.report.fallback + built.report.nonRendered)
      .toBe(built.report.total);
    const torso = built.objectsById.get('game/workspace/npc/torso')!;
    expect(torso.userData.characterRig).toBe(true);
    expect(characterTriangleCount(torso)).toBe(86); // badan 72 + Handle 12 + blob 2
    const rig = rigOf(torso)!;
    const torsoMat = rig.limb('Torso').material as THREE.MeshStandardMaterial;
    // BodyColors TorsoColor3 merah menang atas Color part biru.
    expect(torsoMat.color.r).toBeGreaterThan(0.9);
    expect(torsoMat.color.b).toBeLessThan(0.1);
    // Anggota lain handle dummy, bukan mesh dobel di scene.
    const head = built.objectsById.get('game/workspace/npc/head')!;
    expect(head).not.toBeInstanceOf(THREE.Mesh);
    expect(head.parent).toBeNull();
  });

  it('nama R6 standar berspasi (Left Arm/Right Leg) terdeteksi jadi rig', () => {
    const bundle = npcBundle();
    const spaced: Record<string, string> = {
      LeftArm: 'Left Arm', RightArm: 'Right Arm',
      LeftLeg: 'Left Leg', RightLeg: 'Right Leg',
    };
    for (const inst of bundle.instances) {
      if (spaced[inst.name]) inst.name = spaced[inst.name]!;
    }
    const built = buildScene(bundle);
    expect(built.report.characterRigs).toBe(1);
    const torso = built.objectsById.get('game/workspace/npc/torso')!;
    expect(characterTriangleCount(torso)).toBe(86); // badan 72 + Handle 12 + blob 2
    // Handle anggota berspasi terhubung ke mesh rig kanonisnya.
    const leftArm = built.objectsById.get('game/workspace/npc/leftarm')!;
    expect((leftArm.userData.rigLimbMesh as THREE.Mesh).name).toBe('LeftArm');
  });

  it('Head.Transparency=1 lalu Head:Destroy mengenai mesh rig, anggota lain utuh', () => {
    const built = buildScene(npcBundle());
    const torso = built.objectsById.get('game/workspace/npc/torso')!;
    const rig = rigOf(torso)!;
    const headMesh = rig.limb('Head');
    const dirty = (props: DirtyEntry['props'], changed: string[], destroyed = false): DirtyEntry => ({
      id: 'game/workspace/npc/head', className: 'Part', name: 'Head',
      parentId: 'game/workspace/npc', destroyed, characterPart: false,
      inWorkspace: true, positionChanged: false, changed, gui: false, props,
    });
    // Transparency per-anggota: hanya material Head yang tembus.
    applyDirtyToScene(built.scene, built.objectsById, [dirty({ Transparency: 1 }, ['Transparency'])]);
    const headMats = Array.isArray(headMesh.material) ? headMesh.material : [headMesh.material];
    for (const mat of headMats) expect(mat.opacity).toBe(0);
    const torsoMat = rig.limb('Torso').material as THREE.MeshStandardMaterial;
    expect(torsoMat.opacity).toBe(1);
    expect(headMesh.parent).not.toBeNull(); // masih di rig, hanya tembus
    // Color per-anggota juga ke mesh Head saja.
    applyDirtyToScene(built.scene, built.objectsById, [dirty({ Color: [0, 1, 0] }, ['Color'])]);
    expect((headMats[0] as THREE.MeshStandardMaterial).color.g).toBeGreaterThan(0.9);
    // Destroy terpisah: mesh Head lepas, rig + anggota lain tetap.
    const applied = applyDirtyToScene(built.scene, built.objectsById, [dirty({}, ['Destroyed'], true)]);
    expect(applied).toBe(1);
    expect(headMesh.parent).toBeNull();
    expect(built.objectsById.has('game/workspace/npc/head')).toBe(false);
    expect(torso.parent).toBe(built.scene);
    expect(rig.limb('Torso').parent).not.toBeNull();
    expect(characterTriangleCount(torso)).toBe(74); // 86 dikurangi Head 12
  });

  it('transparansi Torso (awal + dirty) hanya mesh Torso, Head tersembunyi tetap 0', () => {
    // Awal dari bundle: Torso 0.5 tembus sebagian, anggota lain opak.
    const initial = npcBundle();
    initial.instances.find((i) => i.name === 'Torso')!.properties!.Transparency = 0.5;
    const builtInitial = buildScene(initial);
    const rigInitial = rigOf(builtInitial.objectsById.get('game/workspace/npc/torso')!)!;
    expect((rigInitial.limb('Torso').material as THREE.MeshStandardMaterial).opacity).toBe(0.5);
    expect((rigInitial.limb('LeftArm').material as THREE.MeshStandardMaterial).opacity).toBe(1);

    // Urutan Dot PR#33 loop2: Head disembunyikan, Torso 0.5 lalu 0 —
    // opacity Head harus tetap 0, lengan tetap opak di tiap langkah.
    const built = buildScene(npcBundle());
    const rig = rigOf(built.objectsById.get('game/workspace/npc/torso')!)!;
    const opacityOf = (name: 'Head' | 'Torso' | 'LeftArm' | 'RightArm') => {
      const mesh = rig.limb(name);
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      return mats.map((m) => m.opacity);
    };
    const dirty = (id: string, name: string, transparency: number): DirtyEntry => ({
      id, className: 'Part', name, parentId: 'game/workspace/npc',
      destroyed: false, characterPart: false, inWorkspace: true,
      positionChanged: false, changed: ['Transparency'], gui: false,
      props: { Transparency: transparency },
    });
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('game/workspace/npc/head', 'Head', 1)]);
    expect(opacityOf('Head')).toEqual([0, 0, 0, 0, 0, 0]);
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('game/workspace/npc/torso', 'Torso', 0.5)]);
    expect(opacityOf('Torso')).toEqual([0.5]);
    expect(opacityOf('Head')).toEqual([0, 0, 0, 0, 0, 0]);
    expect(opacityOf('LeftArm')).toEqual([1]);
    expect(opacityOf('RightArm')).toEqual([1]);
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('game/workspace/npc/torso', 'Torso', 0)]);
    expect(opacityOf('Torso')).toEqual([1]);
    expect(opacityOf('Head')).toEqual([0, 0, 0, 0, 0, 0]);
    expect(opacityOf('LeftArm')).toEqual([1]);
  });

  it('model part kustom tidak di-rig (siluet asli dipertahankan)', () => {
    const built = buildScene(npcBundle([{
      id: 'game/workspace/npc/cape', className: 'Part', name: 'Cape',
      parentId: 'game/workspace/npc',
      properties: { Size: v3(2, 3, 0.2), CFrame: cf(0, 3, 0.7), Color: c3(0.4, 0, 0.6) },
    }]));
    expect(built.report.characterRigs).toBe(0);
  });

  it('animasi NPC dari delta posisi anchor: bergerak=walk, diam=idle', () => {
    const built = buildScene(npcBundle());
    const torso = built.objectsById.get('game/workspace/npc/torso')!;
    const rig = rigOf(torso)!;
    for (let i = 0; i < 30; i++) {
      torso.position.x += 16 / 60;
      animateSceneCharacters(built.scene, 1 / 60);
    }
    expect(rig.pose).toBe('walk');
    for (let i = 0; i < 30; i++) animateSceneCharacters(built.scene, 1 / 60);
    expect(rig.pose).toBe('idle');
  });
});
