import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { effectiveTint, MATERIAL_PROXIES, materialForInstance } from '../src/render/materials';
import { createLighting } from '../src/render/lighting';
import { buildScene } from '../src/render/scene';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';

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
});
