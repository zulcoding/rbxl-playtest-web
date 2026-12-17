import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { R6_LIMB_NAMES, R15_LIMB_NAMES, rigOf, type CharacterRig, type RigType } from '../src/character/avatar';
import { CharacterController, IDLE_INPUT } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import { animateSceneCharacters, applyDirtyToScene, buildScene, disposeScene, type BuildOptions, type SceneCharacterRig } from '../src/render/scene';

type XYZ = [number, number, number];
const WS = 'workspace';
const STORAGE = 'storage';
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const X90 = [1, 0, 0, 0, 0, -1, 0, 1, 0];
const cframe = (position: XYZ, rotation = IDENTITY) => ({ position, rotation });
const node = (id: string, className: string, parentId: string | null): BundleInstance => ({ id, className, name: className, parentId });
const bundle = (...extra: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1, meta: { gameName: 'NPC Runtime', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
  instances: [node('game', 'DataModel', null), node(WS, 'Workspace', 'game'), node(STORAGE, 'ServerStorage', 'game'), ...extra],
  scripts: [], assets: [],
});
const dirty = (id: string, className: string, parentId: string | null, props: DirtyEntry['props'] = {},
  changed = ['Parent'], name = id): DirtyEntry => ({
  id, className, name, parentId, props, changed, destroyed: changed.includes('Destroyed'), characterPart: false,
  gui: false, inWorkspace: parentId !== STORAGE && parentId !== null, positionChanged: changed.includes('CFrame'),
});
const member = (id: string, name: string, props: DirtyEntry['props'] = {}, alias = false, className = 'Part') =>
  dirty(`${id}/${name}`, className, id, { CFrame: cframe([2, 6, -4]), Size: [2, 2, 1], Color: [0, 1, 0],
    Transparency: name === 'HumanoidRootPart' ? 1 : 0, ...props }, ['Parent'], alias ? name.replace(/([a-z])([A-Z])/g, '$1 $2') : name);
const death = (id: string, className: string) => dirty(id, className, null, {}, ['Destroyed']);
function npc(id: string, type: RigType = 'R6', parent = WS, alias = false): DirtyEntry[] {
  return [dirty(id, 'Model', parent), dirty(`${id}/hum`, 'Humanoid', id, { RigType: type }),
    ...(type === 'R6' ? R6_LIMB_NAMES : R15_LIMB_NAMES).map((name) => member(id, name, {}, alias, name === 'Head' ? 'MeshPart' : 'Part')),
    member(id, 'HumanoidRootPart')];
}
const scenes: THREE.Scene[] = [];
function world(input = bundle(), options?: BuildOptions) {
  const built = buildScene(input, options);
  scenes.push(built.scene);
  const { scene, objectsById } = built;
  return { ...built, input,
    apply: (...entries: DirtyEntry[]) => applyDirtyToScene(scene, objectsById, entries),
    rigs: () => scene.userData.characterRigs as SceneCharacterRig[],
    rig: (id: string) => scene.userData.avatarAssets.rigs.get(id) as CharacterRig | undefined,
    obj: (id: string) => objectsById.get(id)!,
    boxes: (id: string) => scene.children.filter((o) => o.visible
      && (o.userData.instanceId as string | undefined)?.startsWith(`${id}/`)
      && (o instanceof THREE.Mesh || o.name.startsWith('__mesh:'))),
  };
}
afterEach(() => { for (const scene of scenes.splice(0)) disposeScene(scene); });
const material = (mesh: THREE.Mesh) => mesh.material as THREE.MeshStandardMaterial;
function positionIs(actual: THREE.Vector3, expected: THREE.Vector3) {
  expect(actual.distanceTo(expected)).toBeLessThan(1e-6);
}

describe('NPC runtime: binding dan lifecycle', () => {
  it('R6 bertahap + alias spasi: kotak sampai lengkap, lalu hanya rig; warna dan opacity segmen live', () => {
    const w = world();
    const entries = npc('N', 'R6', WS, true);
    const last = entries.splice(entries.findIndex((e) => e.id === 'N/LeftLeg'), 1)[0]!;
    w.apply(...entries.reverse());
    expect(w.rigs()).toHaveLength(0);
    expect(w.boxes('N')).toHaveLength(6);
    w.apply(last);
    const rig = w.rig('N')!;
    expect(rig.rigType).toBe('R6');
    expect(w.rigs().map((e) => e.group)).toEqual([rig.group]);
    expect(w.report.characterRigs).toBe(1);
    expect(w.boxes('N')).toEqual([]);
    expect(w.obj('N/LeftArm').userData.rigLimbMesh).toBe(rig.limb('LeftArm'));
    expect(material(rig.limb('LeftArm')).color.getHex()).toBe(0x00ff00);
    w.apply(dirty('N/LeftArm', 'Part', STORAGE, { Transparency: 0.4, Color: [1, 0, 0], Size: [9, 9, 9] },
      ['Transparency', 'Color'], 'NamaBasi'));
    expect(w.rig('N')).toBe(rig);
    expect(material(rig.limb('LeftArm')).color.getHex()).toBe(0xff0000);
    expect(material(rig.limb('LeftArm')).opacity).toBeCloseTo(0.6);
    expect(material(rig.limb('RightArm')).opacity).toBe(1);
    expect(w.obj('N/LeftArm').scale.toArray()).toEqual([1, 1, 1]);
  });

  it('R15: CFrame + Size anchor akhir batch, termasuk rotasi offset UpperTorso dan snapshot basi', () => {
    const w = world();
    w.apply(...npc('N', 'R15'));
    const rig = w.rig('N')!;
    const center = new THREE.Vector3(20, 7, -3);
    w.apply(dirty('N/UpperTorso', 'Part', 'N', { CFrame: cframe(center.toArray(), X90), Size: [4, rig.anchorHeight * 2, 3] }, ['CFrame', 'Size']));
    expect(rig.rigType).toBe('R15');
    expect(rig.group.scale.toArray()).toEqual([2, 2, 2]);
    expect(rig.group.quaternion.angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2))).toBeCloseTo(0, 6);
    positionIs(rig.group.position, center.clone().add(new THREE.Vector3(0, 0, -rig.anchorOffsetY * 2)));
    const pose = rig.group.position.clone();
    w.apply(dirty('N/UpperTorso', 'Part', STORAGE, { Color: [0, 0, 1], CFrame: cframe([99, 0, 0]), Size: [1, 1, 1] }, ['Color']));
    positionIs(rig.group.position, pose);
    expect(rig.group.scale.y).toBe(2);
  });

  it('part kustom nested hanya membubarkan rig saat terlihat; kembali ke kotak dengan state terakhir', () => {
    const w = world();
    w.apply(...npc('N'));
    const first = w.rig('N')!;
    const folder = dirty('N/sub', 'Folder', 'N');
    const custom = dirty('N/custom', 'WedgePart', folder.id, { Transparency: 1 });
    w.apply(folder, custom);
    expect(w.rig('N')).toBe(first);
    w.apply(dirty('N/Torso', 'Part', 'N', { CFrame: cframe([12, 5, -9]), Color: [1, 0, 0] }, ['CFrame', 'Color']),
      { ...custom, props: { Transparency: 0 }, changed: ['Transparency'] });
    expect(first.disposed).toBe(true);
    expect(w.rig('N')).toBeUndefined();
    expect(w.rigs()).toHaveLength(0);
    expect(w.boxes('N')).toContain(w.obj(custom.id));
    expect(w.boxes('N')).toContain(w.obj('N/Torso'));
    expect(w.obj('N/Torso').position.toArray()).toEqual([12, 5, -9]);
    expect(material(w.obj('N/Torso') as THREE.Mesh).color.getHex()).toBe(0xff0000);
    w.apply({ ...custom, changed: ['Transparency'] });
    expect(w.rig('N')).not.toBe(first);
    expect(w.rigs()).toHaveLength(1);
    expect(w.boxes('N')).not.toContain(w.obj('N/Torso'));
  });

  it('Humanoid Parent keluar dan Destroy: rig lepas, kotak tetap, pengganti dapat masuk', () => {
    const w = world();
    w.apply(...npc('N'));
    const first = w.rig('N')!;
    w.apply(dirty('N/hum', 'Humanoid', STORAGE));
    expect(first.disposed).toBe(true);
    expect(w.rig('N')).toBeUndefined();
    expect(w.boxes('N')).toHaveLength(7);
    w.apply(dirty('N/hum', 'Humanoid', 'N', { RigType: 'R6' }, ['RigType']));
    expect(w.rig('N')).toBeUndefined();
    w.apply(dirty('N/hum', 'Humanoid', 'N'));
    expect(w.rigs()).toHaveLength(1);
    w.apply(death('N/hum', 'Humanoid'));
    expect(w.rig('N')).toBeUndefined();
    expect(w.boxes('N')).toHaveLength(7);
    w.apply(dirty('N/new-hum', 'Humanoid', 'N'));
    expect(w.rigs()).toHaveLength(1);
  });

  it('storage tidak di-rig; pindah ancestor + props-saja dalam satu batch, dua NPC independen', () => {
    const w = world();
    w.apply(dirty('folder', 'Folder', STORAGE), ...npc('N', 'R15', 'folder'), ...npc('Other'));
    const other = w.rig('Other');
    expect(other?.rigType).toBe('R6');
    expect(w.rig('N')).toBeUndefined();
    expect(w.boxes('N')).toEqual([]);
    w.apply(dirty('folder', 'Folder', WS));
    const previous = w.rig('N')!;
    expect(previous.rigType).toBe('R15');
    expect(w.rigs()).toHaveLength(2);
    w.apply(dirty('folder', 'Folder', STORAGE), dirty('N/LeftHand', 'Part', 'N', { Color: [0, 0, 1] }, ['Color']));
    expect(previous.disposed).toBe(true);
    expect(w.rigs()).toHaveLength(1);
    expect(w.boxes('N')).toEqual([]);
    expect(w.rig('Other')).toBe(other);
    w.apply(dirty('folder', 'Folder', WS));
    expect(material(w.rig('N')!.limb('LeftHand')).color.getHex()).toBe(0x0000ff);
    expect(w.boxes('N')).toEqual([]);
  });

  it('Destroy anggota (termasuk anchor): hanya mesh itu hilang, model Destroy membersihkan subtree', () => {
    const w = world();
    w.apply(...npc('N'), dirty('N/colors', 'BodyColors', 'N'), dirty('N/shirt', 'Shirt', 'N'),
      dirty('N/acc', 'Accessory', 'N'), dirty('N/handle', 'Part', 'N/acc', {}, ['Parent'], 'Handle'));
    const rig = w.rig('N')!;
    const head = rig.limb('Head');
    const dispose = vi.spyOn(head.geometry, 'dispose');
    const pos = rig.group.position.clone();
    w.apply(death('N/Head', 'MeshPart'), death('N/Torso', 'Part'));
    expect(w.rig('N')).toBe(rig);
    expect(w.objectsById.has('N/Head')).toBe(false);
    expect(rig.limbMesh('Head')).toBeUndefined();
    expect(rig.limbMesh('Torso')).toBeUndefined();
    expect(rig.limbMesh('RightArm')?.parent).toBeTruthy();
    expect(dispose).toHaveBeenCalledTimes(1);
    positionIs(rig.group.position, pos);
    expect(w.boxes('N').map((o) => o.userData.instanceId)).toEqual(['N/handle']);
    // Pindah eksplisit menyelamatkan part dari Destroy ancestor.
    w.apply(death('N', 'Model'), dirty('N/RightLeg', 'Part', WS));
    const assets = w.scene.userData.avatarAssets;
    expect(rig.disposed).toBe(true);
    expect(w.rigs()).toHaveLength(0);
    expect(w.rig('N')).toBeUndefined();
    expect(w.scene.userData.runtimeNpcs.active.size).toBe(0);
    expect(w.report.characterRigs).toBe(0);
    expect(w.scene.userData.localLightRegistry.parents.has('N/handle')).toBe(false);
    for (const map of [assets.rigs, assets.garments, assets.bodyColors, assets.humanoidOwners, assets.handleParents]) {
      expect([...map.keys()].filter((id) => id === 'N' || id.startsWith('N/'))).toEqual([]);
    }
    expect([...w.objectsById.keys()].filter((id) => id.startsWith('N/'))).toEqual(['N/RightLeg']);
    expect(w.obj('N/RightLeg').visible).toBe(true);
    w.apply(member('N', 'LeftLeg'), dirty('N', 'Model', WS));
    expect(w.objectsById.has('N/LeftLeg')).toBe(false);
  });

  it('anchor Destroy: rig mengikuti offset+rotasi proxy hidup (HRP, lalu Head), bukan beku', () => {
    const w = world();
    w.apply(...npc('N', 'R15'));
    const rig = w.rig('N')!;
    const center = new THREE.Vector3(2, 6, -4);
    w.apply(dirty('N/UpperTorso', 'Part', 'N',
      { CFrame: cframe(center.toArray(), X90), Size: [4, rig.anchorHeight * 2, 3] }, ['CFrame', 'Size']),
      dirty('N/HumanoidRootPart', 'Part', 'N', { CFrame: cframe([0, 5, -4]) }, ['CFrame']));
    const pose = rig.group.position.clone();
    const poseQuat = rig.group.quaternion.clone();
    const hrpOffset = pose.clone().sub(new THREE.Vector3(0, 5, -4));
    // Destroy anchor + HRP bergerak/berputar dalam batch yang sama:
    // offset yang terekam saat anchor hidup harus dipakai, skala tetap.
    const Y90 = [0, 0, 1, 0, 1, 0, -1, 0, 0];
    const qY90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    w.apply(death('N/UpperTorso', 'Part'),
      dirty('N/HumanoidRootPart', 'Part', 'N', { CFrame: cframe([10, 5, -4], Y90) }, ['CFrame']));
    expect(w.rig('N')).toBe(rig);
    expect(rig.limbMesh('UpperTorso')).toBeUndefined();
    expect(rig.limbMesh('RightUpperArm')?.parent).toBeTruthy();
    expect(rig.group.scale.y).toBe(2);
    positionIs(rig.group.position,
      new THREE.Vector3(10, 5, -4).add(hrpOffset.clone().applyQuaternion(qY90)));
    expect(rig.group.quaternion.angleTo(qY90.clone().multiply(poseQuat))).toBeCloseTo(0, 6);
    // HRP ikut Destroy: fallback ke proxy anggota hidup berikutnya
    // (Head) dengan offset terekam terakhir, tetap bergerak.
    const headBefore = w.obj('N/Head').position.clone();
    const headOffset = rig.group.position.clone().sub(headBefore);
    const headQuatBefore = rig.group.quaternion.clone();
    w.apply(death('N/HumanoidRootPart', 'Part'),
      dirty('N/Head', 'MeshPart', 'N', { CFrame: cframe([20, 6, -4], Y90) }, ['CFrame']));
    expect(w.rig('N')).toBe(rig);
    positionIs(rig.group.position,
      new THREE.Vector3(20, 6, -4).add(headOffset.clone().applyQuaternion(qY90)));
    expect(rig.group.quaternion.angleTo(qY90.clone().multiply(headQuatBefore))).toBeCloseTo(0, 6);
    // HRP pengganti (id baru) terikat sebagai pengikut utama tanpa
    // membongkar rig; proxy-nya disembunyikan seperti HRP lama.
    const poseBeforeRoot = rig.group.position.clone();
    w.apply(dirty('N/root2', 'Part', 'N',
      { CFrame: cframe([20, 5, -4]), Size: [2, 2, 1], Transparency: 1 }, ['Parent'], 'HumanoidRootPart'));
    expect(w.rig('N')).toBe(rig);
    positionIs(rig.group.position, poseBeforeRoot);
    expect(w.obj('N/root2').visible).toBe(false);
    const rootOffset = rig.group.position.clone().sub(new THREE.Vector3(20, 5, -4));
    w.apply(dirty('N/root2', 'Part', 'N', { CFrame: cframe([24, 5, -8]) }, ['CFrame'], 'HumanoidRootPart'));
    positionIs(rig.group.position, new THREE.Vector3(24, 5, -8).add(rootOffset));
    // Snapshot basi (CFrame lama, hanya Color berubah) tidak
    // menggerakkan rig pengikut.
    const followed = rig.group.position.clone();
    w.apply(dirty('N/root2', 'Part', 'N',
      { CFrame: cframe([99, 0, 0]), Color: [0, 0, 1] }, ['Color'], 'HumanoidRootPart'));
    positionIs(rig.group.position, followed);
    // Anchor pengganti mengambil alih pose lagi (rig dibangun
    // ulang dengan mesh anchor utuh), lalu Destroy berikutnya
    // kembali mengikuti HRP tanpa lompatan.
    w.apply(dirty('N/UpperTorso2', 'Part', 'N',
      { CFrame: cframe([30, 6, -4]), Size: [2, rig.anchorHeight, 1], Color: [0, 1, 0], Transparency: 0 },
      ['Parent'], 'UpperTorso'));
    const rebuilt = w.rig('N')!;
    expect(rebuilt).not.toBe(rig);
    expect(rebuilt.limbMesh('UpperTorso')?.parent).toBeTruthy();
    positionIs(rebuilt.group.position,
      new THREE.Vector3(30, 6 - rebuilt.anchorOffsetY, -4));
    const rootOffset2 = rebuilt.group.position.clone()
      .sub(w.obj('N/root2').position.clone());
    w.apply(death('N/UpperTorso2', 'Part'),
      dirty('N/root2', 'Part', 'N', { CFrame: cframe([34, 5, -4]) }, ['CFrame'], 'HumanoidRootPart'));
    expect(w.rig('N')).toBe(rebuilt);
    expect(rebuilt.limbMesh('UpperTorso')).toBeUndefined();
    positionIs(rebuilt.group.position, new THREE.Vector3(34, 5, -4).add(rootOffset2));
  });

  it.each(['duplikat', 'campuran'] as const)('anggota %s menolak rig sampai kondisi bersih', (kind) => {
    const w = world();
    const extra = { ...member('N', kind === 'duplikat' ? 'LeftArm' : 'LeftHand', {}, true), id: 'N/extra' };
    w.apply(...npc('N'), extra);
    expect(w.rig('N')).toBeUndefined();
    expect(w.boxes('N')).toContain(w.obj(extra.id));
    w.apply(death(extra.id, 'Part'));
    expect(w.rig('N')?.rigType).toBe('R6');
    expect(w.boxes('N')).toEqual([]);
  });

  it('RigType enum tidak menciptakan anggota fiktif; ganti set lengkap R6 → R15 → R6', () => {
    const w = world();
    w.apply(...npc('N'));
    const first = w.rig('N')!;
    w.apply(dirty('N/hum', 'Humanoid', 'N', { RigType: 'R15' }, ['RigType']));
    expect(w.rig('N')).toBe(first);
    expect(first.rigType).toBe('R6');
    w.apply(...R6_LIMB_NAMES.filter((name) => name !== 'Head').map((name) => dirty(`N/${name}`, 'Part', STORAGE)),
      ...R15_LIMB_NAMES.filter((name) => name !== 'Head').map((name) => member('N', name)));
    const second = w.rig('N')!;
    expect(second.rigType).toBe('R15');
    expect(first.disposed).toBe(true);
    w.apply(dirty('N/hum', 'Humanoid', 'N', { RigType: 'R6' }, ['RigType']));
    expect(w.rig('N')).toBe(second);
    w.apply(...R15_LIMB_NAMES.filter((name) => name !== 'Head').map((name) => dirty(`N/${name}`, 'Part', STORAGE)),
      ...R6_LIMB_NAMES.filter((name) => name !== 'Head').map((name) => member('N', name)));
    expect(w.rig('N')?.rigType).toBe('R6');
    expect(second.disposed).toBe(true);
  });

  it('BodyColors dan pakaian lokal sebelum/sesudah rig, termasuk reattach dan warna dasar terbaru', async () => {
    const asset = { assetId: 'rbxassetid://123', localPath: 'textures/shirt.png', kind: 'image' };
    const input = { ...bundle(), assets: [asset] as unknown as PlaytestBundle['assets'] };
    const texture = new THREE.Texture();
    const loadDecalImage = vi.fn(async () => texture);
    const w = world(input, { loadDecalImage });
    w.apply(dirty('N/colors', 'BodyColors', 'N', { BodyColors: { leftArm: [0, 0, 1] } }, ['Parent', 'LeftArmColor3']),
      dirty('N/shirt', 'Shirt', 'N', { ShirtTemplate: asset.assetId }));
    w.apply(...npc('N'));
    await w.ready;
    const rig = w.rig('N')!;
    expect(w.scene.userData.avatarAssets.garments.get('N/shirt').applied).toBe(true);
    expect(material(rig.limb('LeftArm')).color.getHex()).toBe(0x0000ff);
    w.apply(dirty('N/pants', 'Pants', 'N', { PantsTemplate: asset.assetId }));
    await w.ready;
    expect(w.scene.userData.avatarAssets.garments.get('N/pants').applied).toBe(true);
    w.apply(dirty('N/LeftArm', 'Part', 'N', { Color: [1, 0, 0] }, ['Color']));
    expect(material(rig.limb('LeftArm')).color.getHex()).toBe(0x0000ff);
    w.apply(dirty('N', 'Model', STORAGE));
    expect(w.scene.userData.avatarAssets.garments.get('N/shirt').rig).toBeNull();
    w.apply(dirty('N', 'Model', WS));
    expect(w.scene.userData.avatarAssets.garments.get('N/shirt').rig).toBe(w.rig('N'));
    expect(w.scene.userData.avatarAssets.garments.get('N/shirt').applied).toBe(true);
    expect(material(w.rig('N')!.limb('LeftArm')).color.getHex()).toBe(0x0000ff);
    w.apply(death('N/colors', 'BodyColors'));
    expect(material(w.rig('N')!.limb('LeftArm')).color.getHex()).toBe(0xff0000);
    expect(loadDecalImage).toHaveBeenCalledTimes(2);
  });
});

it('Luau: R6 Instance.new dan R15 Clone berjalan tiga waypoint, CFrame anchor dan fase sinkron per frame', async () => {
  const w = world(bundle({ ...node('floor', 'Part', WS), properties: {
    CFrame: { $type: 'CFrame', value: cframe([0, -0.5, 0]) }, Size: { $type: 'Vector3', value: [64, 1, 64] },
  } }));
  const errors: string[] = [];
  const records: unknown[][] = [];
  const contexts = await PlaytestContexts.create(w.input, {
    hostFunctions: { record: (...args: unknown[]) => { records.push(args); } },
    onOutput: (entry) => { if (entry.level === 'error') errors.push(entry.message); },
  });
  const sink = { applyWorldDirty: (entries: readonly DirtyEntry[]) => w.apply(...entries) };
  const bridge = new WorldBridge(contexts, sink as WorldBridge['renderer'], new CharacterController(w.input));
  try {
    await bridge.syncInitial();
    await contexts.server.run(`
      local function spawn(name, rig, names, x, clone)
        local model = Instance.new('Model', game:GetService('ServerStorage'))
        model.Name = name
        local h = Instance.new('Humanoid', model)
        h.RigType = rig
        h.WalkSpeed = 8
        for _, name in names do
          local p = Instance.new('Part', model)
          p.Name = name
          p.Size = Vector3.new(2, 2, 1)
          p.CFrame = CFrame.new(x, if name == 'HumanoidRootPart' then 2.5 else 3, -5)
          p.CanCollide = false
          if name == 'HumanoidRootPart' then p.Transparency = 1 end
        end
        model.PrimaryPart = model.HumanoidRootPart
        if clone then
          local template = model
          model = template:Clone()
          template:Destroy()
        end
        model.Parent = workspace
        local waypoints = {Vector3.new(x+3, 2.5, -5), Vector3.new(x+3, 2.5, -9), Vector3.new(x+6, 2.5, -9)}
        task.spawn(function()
          for i, waypoint in waypoints do
            model.Humanoid:MoveTo(waypoint)
            local reached = model.Humanoid.MoveToFinished:Wait()
            record(name, i, reached, (model.HumanoidRootPart.Position - waypoint).Magnitude)
          end
        end)
      end
      spawn('NpcR6', Enum.HumanoidRigType.R6, {${[...R6_LIMB_NAMES, 'HumanoidRootPart'].map((n) => `'${n}'`).join(',')}}, -10, false)
      spawn('NpcR15', Enum.HumanoidRigType.R15, {${[...R15_LIMB_NAMES, 'HumanoidRootPart'].map((n) => `'${n}'`).join(',')}}, 10, true)
    `, 'npc-runtime-waypoints');
    const dt = 1 / 60;
    const samples = new Map<RigType, Set<string>>();
    for (let i = 0; i < 112; i++) {
      await bridge.frame(dt, IDLE_INPUT);
      expect(w.rigs()).toHaveLength(2);
      animateSceneCharacters(w.scene, dt);
      for (const { group } of w.rigs()) {
        const id = group.userData.runtimeNpc as string;
        const rig = rigOf(group)!;
        const root = [...w.objectsById.values()].find((obj) => obj.name === 'HumanoidRootPart'
          && w.scene.userData.runtimeNpcs.parentOf(obj.userData.instanceId) === id)!;
        const owner = [...(w.scene.userData.avatarAssets.humanoidOwners as Map<string, { parentId: string }>)].find(([, v]) => v.parentId === id)!;
        const active = bridge.npcPosition(owner[0]);
        if (active) positionIs(root.position, new THREE.Vector3(active.x, active.y, active.z));
        const anchor = [...w.objectsById.values()].find((obj) => obj.userData.rigLimbMesh === rig.limb(rig.anchorLimbName))!;
        positionIs(anchor.position, root.position.clone().add(new THREE.Vector3(0, 0.5, 0)));
        positionIs(group.position, anchor.position.clone().sub(new THREE.Vector3(0, rig.anchorOffsetY * group.scale.y, 0).applyQuaternion(anchor.quaternion)));
        expect(group.quaternion.angleTo(anchor.quaternion)).toBeCloseTo(0, 6);
        expect(root.visible).toBe(false);
        expect(anchor.visible).toBe(false);
        expect(w.scene.children.filter((obj) => obj instanceof THREE.Mesh && obj.visible
          && w.scene.userData.runtimeNpcs.parentOf(obj.userData.instanceId) === id)).toEqual([]);
        if (active && rig.pose === 'walk') {
          const set = samples.get(rig.rigType) ?? new Set<string>();
          set.add(rig.limbRotationX(rig.rigType === 'R6' ? 'LeftLeg' : 'LeftUpperLeg').toFixed(4));
          samples.set(rig.rigType, set);
        }
      }
    }
    for (const [type, x] of [['R6', -4], ['R15', 16]] as const) {
      const group = w.rigs().find((entry) => rigOf(entry.group)!.rigType === type)!.group;
      expect(group.position.x).toBeCloseTo(x, 5);
      expect(group.position.z).toBeCloseTo(-9, 5);
      expect(rigOf(group)!.pose).toBe('idle');
      expect(samples.get(type)!.size).toBeGreaterThan(20);
      const waypoints = records.filter((row) => row[0] === `Npc${type}`);
      expect(waypoints.map((row) => row.slice(1, 3))).toEqual([[1, true], [2, true], [3, true]]);
      for (const row of waypoints) expect(row[3]).toBeCloseTo(0, 5);
    }
    expect(bridge.stats.moveFinishedTrue).toBe(6);
    expect(bridge.stats.moveFinishedFalse).toBe(0);
    expect(bridge.activeMoveCount).toBe(0);
    // Replikasi menghapus replica client saat keluar scope, bukan
    // menghapus snapshot server atau menghalangi model kembali.
    const r15 = w.rigs().find((entry) => rigOf(entry.group)!.rigType === 'R15')!.group;
    const r15Id = r15.userData.runtimeNpc as string;
    await contexts.server.run(`workspace.NpcR15.Parent = game:GetService('ServerStorage')`, 'npc-runtime-out');
    await bridge.frame(dt, IDLE_INPUT);
    expect(r15.parent).toBeNull();
    expect(w.rig(r15Id)).toBeUndefined();
    expect(w.rigs()).toHaveLength(1);
    await contexts.server.run(`game:GetService('ServerStorage').NpcR15.Parent = workspace`, 'npc-runtime-back');
    await bridge.frame(dt, IDLE_INPUT);
    expect(w.rig(r15Id)?.rigType).toBe('R15');
    expect(w.rigs()).toHaveLength(2);
    await contexts.server.run(`workspace.NpcR15:Destroy()`, 'npc-runtime-destroy');
    await bridge.frame(dt, IDLE_INPUT);
    expect(w.rig(r15Id)).toBeUndefined();
    expect(w.rigs()).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { contexts.destroy(); }
}, 20_000);

it('Luau: Torso Destroy di tengah rute, rig tetap mengikuti HRP sampai MoveToFinished', async () => {
  const w = world(bundle({ ...node('floor', 'Part', WS), properties: {
    CFrame: { $type: 'CFrame', value: cframe([0, -0.5, 0]) }, Size: { $type: 'Vector3', value: [64, 1, 64] },
  } }));
  const errors: string[] = [];
  const records: unknown[][] = [];
  const contexts = await PlaytestContexts.create(w.input, {
    hostFunctions: { record: (...args: unknown[]) => { records.push(args); } },
    onOutput: (entry) => { if (entry.level === 'error') errors.push(entry.message); },
  });
  const sink = { applyWorldDirty: (entries: readonly DirtyEntry[]) => w.apply(...entries) };
  const bridge = new WorldBridge(contexts, sink as WorldBridge['renderer'], new CharacterController(w.input));
  try {
    await bridge.syncInitial();
    await contexts.server.run(`
      local model = Instance.new('Model', workspace)
      model.Name = 'NpcAnchorGone'
      local h = Instance.new('Humanoid', model)
      h.RigType = Enum.HumanoidRigType.R6
      h.WalkSpeed = 8
      for _, name in {${[...R6_LIMB_NAMES, 'HumanoidRootPart'].map((n) => `'${n}'`).join(',')}} do
        local p = Instance.new('Part', model)
        p.Name = name
        p.Size = Vector3.new(2, 2, 1)
        -- Anggota bergeser (1, 0.5, 0) dari HRP: offset horizontal
        -- membuktikan rotasi yaw ikut terbawa, bukan hanya translasi.
        p.CFrame = CFrame.new(if name == 'HumanoidRootPart' then 0 else 1,
          if name == 'HumanoidRootPart' then 2.5 else 3, 0)
        p.CanCollide = false
        if name == 'HumanoidRootPart' then p.Transparency = 1 end
      end
      model.PrimaryPart = model.HumanoidRootPart
      task.spawn(function()
        model.Humanoid:MoveTo(Vector3.new(4, 2.5, 0))
        record('first', model.Humanoid.MoveToFinished:Wait())
        model.Torso:Destroy()
        model.Humanoid:MoveTo(Vector3.new(4, 2.5, -4))
        record('second', model.Humanoid.MoveToFinished:Wait(),
          model.HumanoidRootPart.Position.X, model.HumanoidRootPart.Position.Z)
      end)
    `, 'npc-anchor-destroyed-moveto');
    const dt = 1 / 60;
    const offset = new THREE.Vector3(1, 0.5, 0);
    let walkSamplesAfterDestroy = 0;
    let frames = 0;
    while (records.length < 2 && frames < 300) {
      await bridge.frame(dt, IDLE_INPUT);
      frames++;
      animateSceneCharacters(w.scene, dt);
      expect(w.rigs()).toHaveLength(1);
      const rig = rigOf(w.rigs()[0]!.group)!;
      const group = rig.group;
      const hrp = [...w.objectsById.values()].find((obj) => obj.name === 'HumanoidRootPart'
        && w.scene.userData.runtimeNpcs.parentOf(obj.userData.instanceId) === group.userData.runtimeNpc)!;
      // Setiap frame (sebelum dan sesudah Torso Destroy) mesh rig
      // berada di HRP + offset terotasi yaw HRP, orientasi sama.
      positionIs(group.position,
        hrp.position.clone().add(offset.clone().applyQuaternion(hrp.quaternion)));
      expect(group.quaternion.angleTo(hrp.quaternion)).toBeCloseTo(0, 6);
      expect(hrp.visible).toBe(false);
      if (!rig.limbMesh('Torso') && bridge.activeMoveCount > 0 && rig.pose === 'walk') {
        walkSamplesAfterDestroy++;
      }
    }
    expect(frames).toBeLessThan(300);
    const rig = rigOf(w.rigs()[0]!.group)!;
    expect(records.map((row) => row.slice(0, 2))).toEqual([['first', true], ['second', true]]);
    expect(records[1]![2]).toBeCloseTo(4, 5);
    expect(records[1]![3]).toBeCloseTo(-4, 5);
    expect(bridge.stats.moveFinishedTrue).toBe(2);
    expect(bridge.stats.moveFinishedFalse).toBe(0);
    expect(bridge.activeMoveCount).toBe(0);
    expect(rig.limbMesh('Torso')).toBeUndefined();
    expect(rig.limbMesh('RightArm')?.parent).toBeTruthy();
    expect(walkSamplesAfterDestroy).toBeGreaterThan(5);
    // Yaw akhir kembali 0 (jalan ke -Z): offset pulih ke (1, .5, 0).
    positionIs(rig.group.position, new THREE.Vector3(5, 3, -4));
    expect(errors).toEqual([]);
  } finally { contexts.destroy(); }
}, 20_000);
