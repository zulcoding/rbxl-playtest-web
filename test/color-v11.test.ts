import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { effectiveTint, MATERIAL_PROXIES, materialForInstance } from '../src/render/materials';
import { createLighting } from '../src/render/lighting';
import { applyDirtyToScene, buildScene } from '../src/render/scene';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { DataModelContext, type DirtyEntry } from '../src/luau/DataModel';

/**
 * V11 (issue #44, P2 ss-compare): warna sRGB — atap oranye tidak
 * lagi marun, sungai biru tidak lagi hijau gelap, interior
 * terangkat Lighting.Ambient + PointLight.
 */
const inst = (props: Record<string, unknown>): BundleInstance => ({
  id: 'x', className: 'Part', name: 'X', parentId: null, properties: props,
});
const mat = (name: string) => ({ $type: 'Enum', value: { enum: 'Material', name } });
const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const bundleOf = (instances: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1,
  meta: { gameName: 'V11', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
  instances, scripts: [], assets: [],
} as unknown as PlaytestBundle);
const dirty = (
  id: string, className: string, parentId: string | null,
  props: DirtyEntry['props'], changed: string[], destroyed = false,
): DirtyEntry => ({
  id, className, name: id, parentId, destroyed, characterPart: false,
  inWorkspace: true, positionChanged: changed.includes('CFrame'), changed,
  gui: false, props,
});
const pointLights = (scene: THREE.Scene) => {
  const lights: THREE.PointLight[] = [];
  scene.traverse((o) => { if (o instanceof THREE.PointLight) lights.push(o); });
  return lights;
};

describe('V11 tint efektif', () => {
  it('warna jenuh: luminance hasil ≈ Color authored (atap oranye Slate)', () => {
    // WarungRoofWedgeNormal Desa: Slate + Color (0.804, 0.314, 0.235).
    const srgb: [number, number, number] = [0.804, 0.314, 0.235];
    const m = materialForInstance(inst({
      Material: mat('Slate'),
      Color: { $type: 'Color3', value: srgb },
    })).material;
    const authored = new THREE.Color().setRGB(...srgb, THREE.SRGBColorSpace);
    // Diffuse x meanLinear map = warna dasar; Slate berpola noise.
    // Tanpa mean persis di sini: bandingkan rasio luminance dasar
    // lewat effectiveTint langsung + diffuse dalam 25% authored.
    const base = authored.clone().multiply(
      effectiveTint(new THREE.Color(MATERIAL_PROXIES.Slate!.tint), srgb));
    expect(Math.abs(lum(base) / lum(authored) - 1)).toBeLessThan(0.15);
    expect(lum(m.color)).toBeGreaterThan(lum(authored) * 0.75);
    // Hue tetap oranye-merah: r dominan, bukan marun gelap.
    expect(m.color.r).toBeGreaterThan(m.color.g * 2);
  });

  it('putih tetap tint material penuh (kayu putih = cokelat)', () => {
    const eff = effectiveTint(new THREE.Color(MATERIAL_PROXIES.Wood!.tint), [1, 1, 1]);
    const tint = new THREE.Color(MATERIAL_PROXIES.Wood!.tint);
    expect(eff.r).toBeCloseTo(tint.r, 6);
    expect(eff.g).toBeCloseTo(tint.g, 6);
    expect(eff.b).toBeCloseTo(tint.b, 6);
  });

  it('rumput hijau jenuh tidak digelapkan tint Grass lagi', () => {
    const srgb: [number, number, number] = [0.37, 0.73, 0.31];
    const authored = new THREE.Color().setRGB(...srgb, THREE.SRGBColorSpace);
    const base = authored.clone().multiply(
      effectiveTint(new THREE.Color(MATERIAL_PROXIES.Grass!.tint), srgb));
    expect(lum(base)).toBeGreaterThan(lum(authored) * 0.85);
  });
});

describe('V11 opacity authored', () => {
  it('Glass Transparency authored tidak dikali opacityFactor lagi', () => {
    const river = materialForInstance(inst({
      Material: mat('Glass'),
      Color: { $type: 'Color3', value: [0.16, 0.62, 0.82] },
      Transparency: 0.3,
    })).material;
    expect(river.opacity).toBeCloseTo(0.7);
    // Tanpa Transparency authored: transparansi bawaan Glass.
    const plain = materialForInstance(inst({ Material: mat('Glass') })).material;
    expect(plain.opacity).toBeCloseTo(MATERIAL_PROXIES.Glass!.opacityFactor);
  });

  it('opacity Glass konsisten bundle -> dirty Transparency/LTM (Dot PR49)', () => {
    const glass: BundleInstance = {
      id: 'glass', className: 'Part', name: 'Glass', parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [4, 2, 4] },
        CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        Material: mat('Glass'), Transparency: 0,
        Color: { $type: 'Color3', value: [0.2, 0.7, 0.9] },
      },
    };
    const built = buildScene(bundleOf([glass]));
    const opacity = () =>
      ((built.objectsById.get('glass') as THREE.Mesh).material as THREE.MeshStandardMaterial).opacity;
    expect(opacity()).toBeCloseTo(0.35);
    // LTM 0 dari client tidak boleh membuat Glass tiba-tiba opaque.
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('glass', 'Part', null, { Transparency: 0, LocalTransparencyModifier: 0 },
        ['LocalTransparencyModifier']),
    ]);
    expect(opacity()).toBeCloseTo(0.35);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('glass', 'Part', null, { Transparency: 0.3, LocalTransparencyModifier: 0 },
        ['Transparency']),
    ]);
    expect(opacity()).toBeCloseTo(0.7);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('glass', 'Part', null, { Transparency: 0, LocalTransparencyModifier: 0 },
        ['Transparency']),
    ]);
    expect(opacity()).toBeCloseTo(0.35);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('glass', 'Part', null, { Transparency: 0, LocalTransparencyModifier: 0.5 },
        ['LocalTransparencyModifier']),
    ]);
    expect(opacity()).toBeCloseTo(0.175);
    // LTM yang sudah ada di bundle juga berlaku sejak frame pertama.
    const withLtm = materialForInstance(inst({
      Material: mat('Glass'), Transparency: 0, LocalTransparencyModifier: 0.5,
    })).material;
    expect(withLtm.opacity).toBeCloseTo(0.175);
  });
});

describe('V11 Lighting bundle', () => {
  it('Ambient bundle jadi AmbientLight; hitam/absen = lama', () => {
    const ambient = new THREE.Color().setRGB(0.275, 0.275, 0.275, THREE.SRGBColorSpace);
    const lit = createLighting(new THREE.Vector3(), { ambient, brightness: 2.4 });
    expect(lit.ambient).not.toBeNull();
    expect(lit.ambient!.intensity).toBeCloseTo(4 * 0.8);
    expect(createLighting(new THREE.Vector3()).ambient).toBeNull();
    expect(createLighting(new THREE.Vector3(), {
      ambient: new THREE.Color(0, 0, 0),
    }).ambient).toBeNull();
  });

  it('PointLight bundle jadi cahaya nyata, cap 12, Enabled=false dilewati', () => {
    const part = (id: string, x: number): BundleInstance => ({
      id, className: 'Part', name: id, parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [2, 2, 2] },
        CFrame: { $type: 'CFrame', value: { position: [x, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      },
    });
    const instances: BundleInstance[] = [part('p0', 0)];
    for (let i = 0; i < 15; i++) {
      instances.push({
        id: `l${i}`, className: 'PointLight', name: `L${i}`, parentId: 'p0',
        properties: {
          Brightness: 1, Range: 10 + i,
          Color: { $type: 'Color3', value: [1, 0.8, 0.6] },
          ...(i === 14 ? { Enabled: false } : {}),
        },
      });
    }
    instances.push({
      id: 'lighting', className: 'Lighting', name: 'Lighting', parentId: null,
      properties: {
        Ambient: { $type: 'Color3', value: [0.275, 0.275, 0.275] },
        Brightness: 2.4,
      },
    });
    const mini = {
      schemaVersion: 1,
      meta: { gameName: 'V11', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
      instances, scripts: [], assets: [],
    } as unknown as PlaytestBundle;
    const built = buildScene(mini);
    let points = 0;
    let ambients = 0;
    built.scene.traverse((o) => {
      if (o instanceof THREE.PointLight) points++;
      if (o instanceof THREE.AmbientLight) ambients++;
    });
    expect(points).toBe(12);
    expect(ambients).toBe(1);
    expect(built.scene.userData.pointLightCount).toBe(12);
  });

  it('PointLight bawah Attachment: posisi dunia, ikut parent move, hilang saat parent destroy (Dot PR49)', () => {
    const built = buildScene(bundleOf([
      {
        id: 'lamp-part', className: 'Part', name: 'LampPart', parentId: null,
        properties: {
          Size: { $type: 'Vector3', value: [2, 2, 2] },
          // Yaw 90°: sumbu X lokal part menunjuk -Z dunia.
          CFrame: { $type: 'CFrame', value: { position: [10, 5, 0], rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0] } },
        },
      },
      {
        id: 'lamp-att', className: 'Attachment', name: 'LampAtt', parentId: 'lamp-part',
        properties: {
          CFrame: { $type: 'CFrame', value: { position: [2, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
          Position: { $type: 'Vector3', value: [2, 3, 0] },
        },
      },
      {
        id: 'lamp', className: 'PointLight', name: 'Lamp', parentId: 'lamp-att',
        properties: {
          Brightness: 2, Range: 20, Enabled: true,
          Color: { $type: 'Color3', value: [1, 0.8, 0.5] },
        },
      },
    ]));
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([10, 8, -2]);

    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('lamp-part', 'Part', null, {
        CFrame: { position: [20, 5, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      }, ['CFrame']),
    ]);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([22, 8, 0]);

    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('lamp-part', 'Part', null, {}, ['Destroyed'], true),
    ]);
    expect(pointLights(built.scene)).toHaveLength(0);
    expect(built.scene.userData.pointLightCount).toBe(0);
  });

  it('PointLight/Attachment runtime: create, move attachment+parent, update, destroy', () => {
    const built = buildScene(bundleOf([{
      id: 'base', className: 'Part', name: 'Base', parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [2, 2, 2] },
        CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      },
    }]));
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('att', 'Attachment', 'base', {
        CFrame: { position: [1, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      }, ['Parent', 'CFrame']),
      dirty('light', 'PointLight', 'att', {
        Brightness: 1, Range: 12, Color: [1, 0.5, 0.25], Enabled: true,
      }, ['Parent', 'Brightness', 'Range', 'Color', 'Enabled']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([1, 4, 0]);

    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('att', 'Attachment', 'base', {
        CFrame: { position: [3, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      }, ['CFrame']),
      dirty('base', 'Part', null, {
        CFrame: { position: [10, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      }, ['CFrame']),
      dirty('light', 'PointLight', 'att', {
        Brightness: 3, Range: 20, Color: [0.25, 0.5, 1], Enabled: true,
      }, ['Brightness', 'Range', 'Color']),
    ]);
    const light = pointLights(built.scene)[0]!;
    expect(light.position.toArray()).toEqual([13, 4, 0]);
    expect(light.distance).toBe(20);
    expect(light.intensity).toBeCloseTo(3 * 20 * 1.5);

    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('att', 'Attachment', 'base', {}, ['Destroyed'], true),
    ]);
    expect(pointLights(built.scene)).toHaveLength(0);
  });

  it('snapshot basi tidak menimpa registry: hanya key changed yang berlaku (Dot PR49 loop2)', () => {
    // Attachment/PointLight tidak punya mesh di objectsById, jadi
    // isNew berbasis mesh selalu true dan dulu semua key snapshot
    // konteks asal (Enabled/Color/Parent/CFrame/Name basi) ikut
    // menimpa registry walau tidak ada di `changed`.
    const part = (id: string, x: number): BundleInstance => ({
      id, className: 'Part', name: id, parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [2, 2, 2] },
        CFrame: { $type: 'CFrame', value: { position: [x, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      },
    });
    const built = buildScene(bundleOf([
      part('base-a', 0), part('base-b', 100),
      {
        id: 'att-a', className: 'Attachment', name: 'AttA', parentId: 'base-a',
        properties: {
          CFrame: { $type: 'CFrame', value: { position: [1, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'att-b', className: 'Attachment', name: 'AttB', parentId: 'base-b',
        properties: {
          CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'lamp', className: 'PointLight', name: 'Lamp', parentId: 'att-a',
        properties: {
          Brightness: 1, Range: 12, Enabled: true,
          Color: { $type: 'Color3', value: [1, 0, 0] },
        },
      },
    ]));
    const red = new THREE.Color().setRGB(1, 0, 0, THREE.SRGBColorSpace);
    const blue = new THREE.Color().setRGB(0, 0, 1, THREE.SRGBColorSpace);
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([1, 4, 0]);
    expect(pointLights(built.scene)[0]!.color.getHex()).toBe(red.getHex());

    // Brightness saja yang berubah; snapshot membawa Enabled=false,
    // Color biru, Parent att-b, Name basi — semua harus diabaikan.
    const staleLamp = dirty('lamp', 'PointLight', 'att-b', {
      Brightness: 3, Range: 99, Color: [0, 0, 1], Enabled: false,
    }, ['Brightness']);
    staleLamp.name = 'NamaBasi';
    applyDirtyToScene(built.scene, built.objectsById, [staleLamp]);
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([1, 4, 0]);
    expect(pointLights(built.scene)[0]!.color.getHex()).toBe(red.getHex());
    expect(pointLights(built.scene)[0]!.distance).toBe(12);
    expect(pointLights(built.scene)[0]!.intensity).toBeCloseTo(3 * 12 * 1.5);
    expect(pointLights(built.scene)[0]!.name).toBe('__pointLight:Lamp');

    // Attachment: Name saja berubah, snapshot CFrame/Parent basi
    // tidak boleh menggeser lampu.
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('att-a', 'Attachment', 'base-b', {
        CFrame: { position: [50, 50, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      }, ['Name']),
    ]);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([1, 4, 0]);

    // Enabled=false benar-benar berubah -> mati; Color berubah saat
    // mati (snapshot Enabled=true basi) -> tetap mati, warna baru
    // tersimpan; Enabled=true (snapshot Color merah basi) -> nyala
    // biru di posisi lama.
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('lamp', 'PointLight', 'att-a', {
        Brightness: 3, Range: 12, Color: [1, 0, 0], Enabled: false,
      }, ['Enabled']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(0);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('lamp', 'PointLight', 'att-a', {
        Brightness: 3, Range: 12, Color: [0, 0, 1], Enabled: true,
      }, ['Color']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(0);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('lamp', 'PointLight', 'att-b', {
        Brightness: 3, Range: 12, Color: [1, 0, 0], Enabled: true,
      }, ['Enabled']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.color.getHex()).toBe(blue.getHex());
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([1, 4, 0]);

    // Parent benar-benar berubah -> pindah ke att-b; Name berubah
    // -> nama ikut.
    const moved = dirty('lamp', 'PointLight', 'att-b', {
      Brightness: 3, Range: 12, Color: [0, 0, 1], Enabled: true,
    }, ['Parent', 'Name']);
    moved.name = 'LampPindah';
    applyDirtyToScene(built.scene, built.objectsById, [moved]);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([100, 4, 0]);
    expect(pointLights(built.scene)[0]!.name).toBe('__pointLight:LampPindah');
  });

  it('registry baru di-seed snapshot penuh walau changed hanya Parent (Dot PR49 loop2)', () => {
    const built = buildScene(bundleOf([{
      id: 'base', className: 'Part', name: 'Base', parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [2, 2, 2] },
        CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      },
    }]));
    // Instance.new + Parent dalam satu frame: changed hanya Parent,
    // tapi props snapshot membawa nilai awal lengkap.
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('att', 'Attachment', 'base', {
        CFrame: { position: [2, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      }, ['Parent']),
      dirty('lamp', 'PointLight', 'att', {
        Brightness: 2, Range: 20, Color: [0, 1, 0], Enabled: true,
      }, ['Parent']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([2, 5, 0]);
    expect(pointLights(built.scene)[0]!.distance).toBe(20);
    expect(pointLights(built.scene)[0]!.intensity).toBeCloseTo(2 * 20 * 1.5);
  });

  it('ancestry ancestor berubah: Folder/Model keluar Workspace mematikan lampu (Dot PR49 loop2)', () => {
    const built = buildScene(bundleOf([
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      { id: 'ws', className: 'Workspace', name: 'Workspace', parentId: 'game' },
      { id: 'storage', className: 'ServerStorage', name: 'ServerStorage', parentId: 'game' },
      { id: 'folder', className: 'Folder', name: 'Folder', parentId: 'ws' },
      {
        id: 'base', className: 'Part', name: 'Base', parentId: 'folder',
        properties: {
          Size: { $type: 'Vector3', value: [2, 2, 2] },
          CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'att', className: 'Attachment', name: 'Att', parentId: 'base',
        properties: {
          CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'lamp', className: 'PointLight', name: 'Lamp', parentId: 'att',
        properties: { Brightness: 1, Range: 12, Enabled: true },
      },
    ]));
    expect(pointLights(built.scene)).toHaveLength(1);

    // Snapshot basi ancestor (Parent tidak di changed) tidak boleh
    // memindahkan folder; Parent asli ke ServerStorage mematikan.
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('folder', 'Folder', 'storage', {}, ['Name']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(1);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('folder', 'Folder', 'storage', {}, ['Parent']),
      // Entry descendant ala Luau: Parent langsung tidak berubah.
      dirty('base', 'Part', 'folder', {
        CFrame: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      }, ['Parent']),
      dirty('lamp', 'PointLight', 'att', {
        Brightness: 1, Range: 12, Enabled: true,
      }, ['Parent']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(0);

    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('folder', 'Folder', 'ws', {}, ['Parent']),
    ]);
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([0, 4, 0]);
  });

  it('dirty Luau membawa ancestry Folder + PrimaryPart Model (Dot PR49 loop2)', async () => {
    const bundle = bundleOf([
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
      { id: 'game/serverstorage', className: 'ServerStorage', name: 'ServerStorage', parentId: 'game' },
      { id: 'folder', className: 'Folder', name: 'LampFolder', parentId: 'game/workspace' },
      {
        id: 'base', className: 'Part', name: 'Base', parentId: 'folder',
        properties: {
          Size: { $type: 'Vector3', value: [2, 2, 2] },
          CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'att', className: 'Attachment', name: 'Att', parentId: 'base',
        properties: {
          CFrame: { $type: 'CFrame', value: { position: [0, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'lamp', className: 'PointLight', name: 'Lamp', parentId: 'att',
        properties: { Brightness: 1, Range: 12, Enabled: true },
      },
      { id: 'model', className: 'Model', name: 'LampModel', parentId: 'game/workspace' },
      {
        id: 'model-base', className: 'Part', name: 'ModelBase', parentId: 'model',
        properties: {
          Size: { $type: 'Vector3', value: [2, 2, 2] },
          CFrame: { $type: 'CFrame', value: { position: [30, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'model-lamp', className: 'PointLight', name: 'ModelLamp', parentId: 'model',
        properties: { Brightness: 1, Range: 12, Enabled: true },
      },
    ]);
    const built = buildScene(bundle);
    // ModelLamp belum punya PrimaryPart: hanya lampu folder menyala.
    expect(pointLights(built.scene)).toHaveLength(1);

    const ctx = await DataModelContext.create(bundle, 'server', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      await ctx.run(`
        local model = workspace.LampModel
        model.PrimaryPart = model.ModelBase
        workspace.LampFolder.Parent = game:GetService("ServerStorage")
      `, 'v11-ancestry');
      const entries = await ctx.drainDirty();
      const folderEntry = entries.find((e) => e.id === 'folder');
      expect(folderEntry?.changed).toContain('Parent');
      expect(folderEntry?.parentId).toBe('game/serverstorage');
      const modelEntry = entries.find((e) => e.id === 'model');
      expect(modelEntry?.changed).toContain('PrimaryPart');
      expect(modelEntry?.props.PrimaryPartId).toBe('model-base');

      applyDirtyToScene(built.scene, built.objectsById, entries);
      // Lampu folder mati (keluar Workspace), lampu model menyala
      // di PrimaryPart-nya.
      expect(pointLights(built.scene)).toHaveLength(1);
      expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([30, 2, 0]);

      await ctx.run(`
        game:GetService("ServerStorage").LampFolder.Parent = workspace
        workspace.LampModel.PrimaryPart = nil
      `, 'v11-ancestry-back');
      const back = await ctx.drainDirty();
      applyDirtyToScene(built.scene, built.objectsById, back);
      expect(pointLights(built.scene)).toHaveLength(1);
      expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([0, 4, 0]);
    } finally {
      ctx.destroy();
    }
  });

  it('Parent + PrimaryPart nil Model satu batch menghapus jangkar lama (Dot PR49 loop3)', async () => {
    const bundle = bundleOf([
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
      {
        id: 'model', className: 'Model', name: 'LampModel', parentId: 'game/workspace',
        properties: { PrimaryPart: { $type: 'Ref', value: 'model-base' } },
      },
      {
        id: 'model-base', className: 'Part', name: 'ModelBase', parentId: 'model',
        properties: {
          Size: { $type: 'Vector3', value: [2, 2, 2] },
          CFrame: { $type: 'CFrame', value: { position: [30, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
      },
      {
        id: 'model-lamp', className: 'PointLight', name: 'ModelLamp', parentId: 'model',
        properties: { Brightness: 1, Range: 12, Enabled: true },
      },
    ]);
    const built = buildScene(bundle);
    expect(pointLights(built.scene)).toHaveLength(1);
    expect(pointLights(built.scene)[0]!.position.toArray()).toEqual([30, 2, 0]);

    const ctx = await DataModelContext.create(bundle, 'server', {
      hostFunctions: {}, onOutput: () => undefined,
    });
    try {
      await ctx.run(`
        local model = workspace.LampModel
        model.Parent = nil
        model.PrimaryPart = nil
      `, 'v11-parent-primary-nil');
      const entries = await ctx.drainDirty();
      const modelEntry = entries.find((e) => e.id === 'model');
      expect(modelEntry?.changed).toContain('Parent');
      expect(modelEntry?.changed).toContain('PrimaryPart');
      expect(modelEntry?.parentId ?? null).toBeNull();
      expect(modelEntry?.props.PrimaryPartId).toBeUndefined();
      applyDirtyToScene(built.scene, built.objectsById, entries);
      expect(pointLights(built.scene)).toHaveLength(0);

      // Model kembali ke Workspace tanpa PrimaryPart: jangkar lama
      // tidak boleh menghidupkan lampu lagi.
      applyDirtyToScene(built.scene, built.objectsById, [
        dirty('model', 'Model', 'game/workspace', {}, ['Parent']),
      ]);
      expect(pointLights(built.scene)).toHaveLength(0);
    } finally {
      ctx.destroy();
    }
  });

  it('dirty Luau membawa Attachment/PointLight runtime + destroy parent', async () => {
    const ctx = await DataModelContext.create(bundleOf([
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
    ]), 'server', { hostFunctions: {}, onOutput: () => undefined });
    try {
      await ctx.run(`
        local part = Instance.new("Part")
        part.Name = "LampPart"
        part.CFrame = CFrame.new(10, 5, 0)
        part.Parent = workspace
        local att = Instance.new("Attachment")
        att.Name = "LampAtt"
        att.CFrame = CFrame.new(2, 3, 0)
        att.Parent = part
        local light = Instance.new("PointLight")
        light.Name = "Lamp"
        light.Brightness = 2
        light.Range = 20
        light.Color = Color3.new(1, 0.8, 0.5)
        light.Parent = att
      `, "v11-light-create");
      const created = await ctx.drainDirty();
      const attEntry = created.find((e) => e.className === 'Attachment');
      const lightEntry = created.find((e) => e.className === 'PointLight');
      expect(attEntry?.props.CFrame?.position).toEqual([2, 3, 0]);
      expect(lightEntry?.parentId).toBe(attEntry?.id);
      expect(lightEntry?.props).toMatchObject({
        Brightness: 2, Range: 20, Enabled: true,
      });
      expect(lightEntry?.props.Color).toEqual([1, 0.8, 0.5]);

      await ctx.run(`
        local part = workspace.LampPart
        part.CFrame = CFrame.new(20, 5, 0)
        part:Destroy()
      `, "v11-light-destroy");
      const destroyed = await ctx.drainDirty();
      expect(destroyed.some((e) =>
        e.className === 'PointLight' && e.destroyed)).toBe(true);
      expect(destroyed.some((e) =>
        e.className === 'Attachment' && e.destroyed)).toBe(true);
    } finally {
      ctx.destroy();
    }
  });
});
