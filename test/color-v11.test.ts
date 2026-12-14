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
