import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { cframeToMatrix4 } from '../src/render/typed';
import { cornerWedgeGeometry, geometryExtents, geometryForShape, triangleCount, trussGeometry, wedgeGeometry } from '../src/render/geometry';
import { effectiveTint, MATERIAL_PROXIES, materialForInstance } from '../src/render/materials';
import { clearTextureCache, proceduralTextures, textureCacheSize } from '../src/render/materialTextures';
import { applyDirtyToScene, buildScene, clearMeshCache, loadMeshCached, MESH_TRIANGLE_BUDGET, updateDistanceCulling, type InstancedRef } from '../src/render/scene';
import type { DirtyEntry } from '../src/luau/DataModel';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import fixture from './fixtures/renderer-fixture-bundle.json';
import spikegame from './fixtures/spikegame-bundle.json';

const bundle = fixture as unknown as PlaytestBundle;
const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

function applyTo(cf: Parameters<typeof cframeToMatrix4>[0], v: THREE.Vector3): THREE.Vector3 {
  return v.clone().applyMatrix4(cframeToMatrix4(cf));
}

describe('CFrame -> Matrix4', () => {
  it('position only', () => {
    const m = cframeToMatrix4({ position: [3, 4, 5], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    const p = new THREE.Vector3().setFromMatrixPosition(m);
    expect([p.x, p.y, p.z]).toEqual([3, 4, 5]);
    expect(applyTo({ position: [3, 4, 5], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, new THREE.Vector3(1, 0, 0)).toArray())
      .toEqual([4, 4, 5]);
  });

  it('rotation Y 90°: local -Z (LookVector) points to world -X', () => {
    // CFrame.Angles(0, pi/2, 0) components (row-major).
    const cf = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0] };
    const look = applyTo(cf, new THREE.Vector3(0, 0, -1));
    expect(approx(look.x, -1) && approx(look.y, 0) && approx(look.z, 0)).toBe(true);
    const right = applyTo(cf, new THREE.Vector3(1, 0, 0));
    expect(approx(right.x, 0) && approx(right.z, -1)).toBe(true);
  });

  it('rotation X 90°: local +Y points to world +Z', () => {
    const cf = { position: [1, 2, 3] as [number, number, number], rotation: [1, 0, 0, 0, 0, -1, 0, 1, 0] };
    const up = applyTo(cf, new THREE.Vector3(0, 1, 0));
    expect(approx(up.x, 1) && approx(up.y, 2) && approx(up.z, 4)).toBe(true);
  });

  it('rotation Z 90°: local +X points to world +Y', () => {
    const cf = { position: [0, 0, 0] as [number, number, number], rotation: [0, -1, 0, 1, 0, 0, 0, 0, 1] };
    const right = applyTo(cf, new THREE.Vector3(1, 0, 0));
    expect(approx(right.x, 0) && approx(right.y, 1) && approx(right.z, 0)).toBe(true);
  });
});

describe('primitive orientation mapping', () => {
  it('Cylinder axis along X: extents = (Size.X, d, d), d=min(Y,Z)', () => {
    const { geometry, kind } = geometryForShape('Cylinder', new THREE.Vector3(8, 4, 6));
    expect(kind).toBe('Cylinder');
    const e = geometryExtents(geometry);
    expect(approx(e.x, 8, 1e-4) && approx(e.y, 4, 1e-4) && approx(e.z, 4, 1e-4)).toBe(true);
  });

  it('Ball diameter = min(Size), not ellipsoid', () => {
    const e = geometryExtents(geometryForShape('Ball', new THREE.Vector3(6, 2, 4)).geometry);
    expect(approx(e.x, 2, 1e-4) && approx(e.y, 2, 1e-4) && approx(e.z, 2, 1e-4)).toBe(true);
  });

  it('Wedge: top vertices only at +Z, full bottom, slope to -Z', () => {
    const geo = wedgeGeometry(new THREE.Vector3(4, 2, 6));
    const pos = geo.getAttribute('position');
    let topCount = 0;
    for (let i = 0; i < pos.count; i++) {
      if (approx(pos.getY(i), 1)) {
        topCount++;
        expect(approx(pos.getZ(i), 3)).toBe(true); // high edge at +Z (back)
      }
      if (approx(pos.getZ(i), -3)) expect(approx(pos.getY(i), -1)).toBe(true); // front low
    }
    expect(topCount).toBeGreaterThan(0);
    const e = geometryExtents(geo);
    expect(approx(e.x, 4) && approx(e.y, 2) && approx(e.z, 6)).toBe(true);
    // Slope normal points up/front (-Z, +Y): find a face normal with nz<0, ny>0.
    const normals = geo.getAttribute('normal');
    let slope = false;
    for (let i = 0; i < normals.count; i++) {
      if (normals.getZ(i) < -0.1 && normals.getY(i) > 0.1) slope = true;
    }
    expect(slope).toBe(true);
  });

  it('CornerWedge V3: apex (+X,+Y,-Z), 5 vertices, extents=Size', () => {
    const r = geometryForShape('CornerWedge', new THREE.Vector3(4, 2, 6));
    expect(r.kind).toBe('CornerWedge'); expect(r.warning).toBeUndefined();
    const pos = cornerWedgeGeometry(new THREE.Vector3(4,2,6)).getAttribute('position');
    const verts = new Set<string>();
    for (let i=0;i<pos.count;i++) verts.add([pos.getX(i),pos.getY(i),pos.getZ(i)].join(','));
    expect(verts.size).toBe(5);
    expect(verts.has('2,1,-3')).toBe(true); // apex
    const e = geometryExtents(r.geometry);
    expect(approx(e.x,4)&&approx(e.y,2)&&approx(e.z,6)).toBe(true);
  });

  it('Truss V3: lattice extents=Size, hollow center, light triangles', () => {
    const geo = trussGeometry(new THREE.Vector3(2, 6, 2));
    const e = geometryExtents(geo);
    expect(approx(e.x,2,1e-4)&&approx(e.y,6,1e-4)&&approx(e.z,2,1e-4)).toBe(true);
    const tris = triangleCount(new THREE.Mesh(geo));
    expect(tris).toBeGreaterThan(50); expect(tris).toBeLessThan(2000);
    expect(geometryForShape('Truss', new THREE.Vector3(2,6,2)).kind).toBe('Truss');
  });
});

describe('material proxy', () => {
  const inst = (props: Record<string, unknown>): BundleInstance => ({
    id: 'x', className: 'Part', name: 'X', parentId: null, properties: props,
  });
  const mat = (name: string) => ({ $type: 'Enum', value: { enum: 'Material', name } });

  it('>=5 materials distinguishable by roughness/metalness/emissive/opacity', () => {
    const names = ['Wood', 'Metal', 'Neon', 'Glass', 'Grass', 'Brick', 'Marble'];
    const sigs = new Set(names.map((n) => {
      const p = MATERIAL_PROXIES[n]!;
      return `${p.tint}/${p.roughness}/${p.metalness}/${p.emissiveIntensity}/${p.opacityFactor}`;
    }));
    expect(sigs.size).toBe(names.length);
    expect(materialForInstance(inst({ Material: mat('Metal') })).material.metalness).toBeGreaterThan(0.5);
    expect(materialForInstance(inst({ Material: mat('Neon') })).material.emissiveIntensity).toBeGreaterThan(1);
    expect(materialForInstance(inst({ Material: mat('Glass') })).material.opacity).toBeLessThan(0.5);
    expect(materialForInstance(inst({ Material: mat('Wood') })).material.roughness).toBeGreaterThan(0.8);
  });

  it('Color3 tint, BrickColor, transparency, unknown material warning', () => {
    const red = materialForInstance(inst({
      Material: mat('Plastic'),
      Color: { $type: 'Color3', value: [1, 0, 0] },
      Transparency: 0.5,
    }));
    expect(red.material.color.r).toBeGreaterThan(red.material.color.g);
    expect(red.material.opacity).toBeCloseTo(0.5);
    expect(red.material.transparent).toBe(true);

    const bc = materialForInstance(inst({
      Material: mat('Plastic'),
      BrickColor: { $type: 'BrickColor', value: 21 }, // Bright red
    }));
    expect(bc.material.color.r).toBeGreaterThan(bc.material.color.b);

    const unknown = materialForInstance(inst({ Material: mat('Unobtainium') }));
    expect(unknown.warnings.join(' ')).toContain('Unobtainium');
    const unknownBc = materialForInstance(inst({ BrickColor: { $type: 'BrickColor', value: 424242 } }));
    expect(unknownBc.warnings.join(' ')).toContain('424242');
  });

  it('V4: 42 preset, pola prosedural ter-cache, rata-rata warna tetap', () => {
    const names = Object.keys(MATERIAL_PROXIES);
    expect(names.length).toBe(42);
    for (const n of names) {
      const p = MATERIAL_PROXIES[n]!;
      if (p.pattern === 'none') expect(p.patternStrength).toBe(0);
      else expect(p.patternStrength).toBeGreaterThan(0);
    }
    // Permukaan polos tetap polos; material berstruktur dapat pola.
    expect(materialForInstance(inst({ Material: mat('Plastic') })).material.map).toBeNull();
    expect(materialForInstance(inst({ Material: mat('Neon') })).material.map).toBeNull();
    const wood = materialForInstance(inst({ Material: mat('Wood') })).material;
    expect(wood.map).not.toBeNull();
    expect(wood.bumpMap).not.toBeNull();
    // Cache: material sama -> objek tekstur yang sama persis.
    const wood2 = materialForInstance(inst({ Material: mat('Wood') })).material;
    expect(wood2.map).toBe(wood.map);
    expect(wood2.bumpMap).toBe(wood.bumpMap);
    // Pola beda -> tekstur beda.
    const brick = materialForInstance(inst({ Material: mat('Brick') })).material;
    expect(brick.map).not.toBe(wood.map);
    // Mean byte map < 1 (highlight ter-clamp); yang menjaga warna
    // instance tidak bergeser adalah kompensasi mean LINEAR di
    // diffuse (tes Dot PR#31 di bawah), bukan mean byte ini.
    // Varians nyata: pola terbaca, bukan flat.
    const data = (wood.map!.image as { data: Uint8Array }).data;
    let sum = 0;
    let min = 255;
    let max = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += data[i]!;
      min = Math.min(min, data[i]!);
      max = Math.max(max, data[i]!);
    }
    const mean = sum / (data.length / 4) / 255;
    expect(mean).toBeGreaterThan(0.9);
    expect(mean).toBeLessThan(1.0);
    expect(max - min).toBeGreaterThan(40);
    // Deterministik: cache dibersihkan, generate ulang bit-identik.
    const before = Array.from(data.slice(0, 256));
    clearTextureCache();
    expect(textureCacheSize()).toBe(0);
    const regen = proceduralTextures('grain', MATERIAL_PROXIES.Wood!.patternStrength);
    expect(Array.from((regen.map.image as { data: Uint8Array }).data.slice(0, 256))).toEqual(before);
    // CrackedLava: retakan menyala lewat emissiveMap.
    const lava = materialForInstance(inst({ Material: mat('CrackedLava') })).material;
    expect(lava.emissiveMap).not.toBeNull();
    expect(lava.map).not.toBeNull();
  });

  it('V12: pola beda satu grup batch, layer atlas beda per slot', () => {
    const part = (id: string, material: string, x: number): BundleInstance => ({
      id, className: 'Part', name: id, parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [4, 4, 4] },
        CFrame: { $type: 'CFrame', value: { position: [x, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        Material: mat(material),
        Color: { $type: 'Color3', value: [1, 1, 1] },
      },
    });
    const mini = {
      schemaVersion: 1,
      meta: { gameName: 'V4Tex', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
      instances: [part('w1', 'Wood', 0), part('w2', 'Wood', 6), part('b1', 'Brick', 12), part('p1', 'Plastic', 18)],
      scripts: [],
      assets: [],
    } as unknown as PlaytestBundle;
    const built = buildScene(mini);
    const instanced: THREE.InstancedMesh[] = [];
    built.scene.traverse((o) => { if (o instanceof THREE.InstancedMesh) instanced.push(o); });
    // V12: Wood/Brick/Plastic satu grup; pola per slot via layer atlas.
    expect(instanced.length).toBe(1);
    const mesh = instanced[0]!;
    expect(mesh.count).toBe(4);
    const pattern = mesh.geometry.getAttribute('instanceBatchPattern');
    const layers = [0, 1, 2, 3].map((i) => pattern.getX(i));
    expect(layers[0]).toBe(layers[1]); // Wood sama
    expect(layers[2]).not.toBe(layers[0]); // Brick beda
    expect(layers[3]).toBe(-1); // Plastic polos
  });

  it('V4 fix Dot PR#31 P2: rata-rata linear map terkompensasi di semua 42 preset', () => {
    // Renderer mengalikan diffuse (linear) dengan map yang di-decode
    // sRGB -> linear. Mean byte sRGB ~0,98 BUKAN mean linear ~1:
    // distribusi lebar + highlight ter-clamp membuat mean linear
    // turun (ClayRoofTiles 0,922, Brick 0,929 menurut Dot). Diffuse
    // harus dibagi mean linear map supaya rata-rata hasil kali
    // kembali ke warna dasar, kontras pola tidak disentuh.
    const srgbToLinear = (c: number) =>
      c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    const meanLinearOf = (m: THREE.MeshStandardMaterial): number => {
      if (!m.map) return 1;
      const data = (m.map.image as { data: Uint8Array }).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += srgbToLinear(data[i]! / 255);
      return sum / (data.length / 4);
    };
    let textured = 0;
    let below97 = 0;
    for (const name of Object.keys(MATERIAL_PROXIES)) {
      const p = MATERIAL_PROXIES[name]!;
      const m = materialForInstance(inst({
        Material: mat(name),
        Color: { $type: 'Color3', value: [1, 1, 1] },
      })).material;
      const meanLin = meanLinearOf(m);
      if (m.map) {
        textured++;
        expect(meanLin, name).toBeLessThanOrEqual(1);
        if (meanLin < 0.97) below97++;
        const data = (m.map.image as { data: Uint8Array }).data;
        let min = 255;
        let max = 0;
        for (let i = 0; i < data.length; i += 4) {
          min = Math.min(min, data[i]!);
          max = Math.max(max, data[i]!);
        }
        // Kontras pola dipertahankan; pola terhalus DiamondPlate
        // rentangnya 6/255 (dulu 0: rescale mean byte menelannya
        // jadi putih polos), Slate noise 16/255.
        expect(max - min, `${name} kontras`).toBeGreaterThan(5);
      }
      const tintLin = new THREE.Color(p.tint);
      // Rata-rata diffuse x map (linear) = tint dasar, bukan 7-8% gelap.
      expect(m.color.r * meanLin, `${name}.r`).toBeCloseTo(tintLin.r, 6);
      expect(m.color.g * meanLin, `${name}.g`).toBeCloseTo(tintLin.g, 6);
      expect(m.color.b * meanLin, `${name}.b`).toBeCloseTo(tintLin.b, 6);
    }
    expect(textured).toBe(37);
    // Dot: 13 dari 37 mean linear < 0,97 (tekstur rescale lama);
    // tanpa rescale 26 dari 37 — semuanya terkompensasi di atas.
    expect(below97).toBe(26);
  });

  it('V4 fix Dot PR#31 P2: update Color runtime ikut terkompensasi (instanced)', () => {
    const part = (id: string, x: number): BundleInstance => ({
      id, className: 'Part', name: id, parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [4, 4, 4] },
        CFrame: { $type: 'CFrame', value: { position: [x, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        Material: mat('Brick'),
        Color: { $type: 'Color3', value: [1, 1, 1] },
      },
    });
    const mini = {
      schemaVersion: 1,
      meta: { gameName: 'V4Color', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
      instances: [part('b1', 0)],
      scripts: [],
      assets: [],
    } as unknown as PlaytestBundle;
    const built = buildScene(mini);
    const handle = built.objectsById.get('b1') as THREE.Mesh;
    const ref = handle.userData.instancedRef as InstancedRef;
    applyDirtyToScene(built.scene, built.objectsById, [{
      id: 'b1', className: 'Part', name: 'b1', parentId: null, destroyed: false,
      characterPart: false, inWorkspace: true, positionChanged: false,
      changed: ['Color'], gui: false,
      props: { Color: [0.5, 0.25, 0.125] },
    }]);
    // Brick non-emissive: tetap instanced, instanceColor + handle
    // sama-sama raw x tint EFEKTIF (V11) / meanLinear.
    expect(built.objectsById.get('b1')).toBe(handle);
    const srgbToLinear = (c: number) =>
      c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    const data = ((handle.material as THREE.MeshStandardMaterial).map!.image as
      { data: Uint8Array }).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += srgbToLinear(data[i]! / 255);
    const meanLin = sum / (data.length / 4);
    // Dot mengukur 0,929 dengan rescale lama; tanpa rescale mean
    // linear Brick 0,912 — kompensasi memakai angka final ini.
    expect(meanLin).toBeCloseTo(0.912, 2);
    const rawLin = new THREE.Color().setRGB(0.5, 0.25, 0.125, THREE.SRGBColorSpace);
    const tintLin = effectiveTint(
      new THREE.Color(MATERIAL_PROXIES.Brick!.tint), [0.5, 0.25, 0.125]);
    const expected = rawLin.clone().multiply(tintLin).multiplyScalar(1 / meanLin);
    const slot = new THREE.Color();
    (ref.mesh as THREE.InstancedMesh).getColorAt(ref.index, slot);
    expect(slot.r).toBeCloseTo(expected.r, 6);
    expect(slot.g).toBeCloseTo(expected.g, 6);
    expect(slot.b).toBeCloseTo(expected.b, 6);
    const handleMat = handle.material as THREE.MeshStandardMaterial;
    expect(handleMat.color.r).toBeCloseTo(expected.r, 6);
    expect(handleMat.color.g).toBeCloseTo(expected.g, 6);
    expect(handleMat.color.b).toBeCloseTo(expected.b, 6);
  });

  it('V4 fix Dot PR#31 P2: glow CrackedLava tetap oranye, Neon ikut Color (hitam -> putih)', () => {
    const part = (id: string, material: string, x: number): BundleInstance => ({
      id, className: 'Part', name: id, parentId: null,
      properties: {
        Size: { $type: 'Vector3', value: [4, 4, 4] },
        CFrame: { $type: 'CFrame', value: { position: [x, 2, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        Material: mat(material),
        Color: { $type: 'Color3', value: [0, 0, 0] },
      },
    });
    const mini = {
      schemaVersion: 1,
      meta: { gameName: 'V4Glow', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
      instances: [part('lava', 'CrackedLava', 0), part('neon', 'Neon', 8)],
      scripts: [],
      assets: [],
    } as unknown as PlaytestBundle;
    const built = buildScene(mini);
    const setColor = (id: string, rgb: [number, number, number]) =>
      applyDirtyToScene(built.scene, built.objectsById, [{
        id, className: 'Part', name: id, parentId: null, destroyed: false,
        characterPart: false, inWorkspace: true, positionChanged: false,
        changed: ['Color'], gui: false, props: { Color: rgb },
      }]);
    setColor('lava', [1, 1, 1]);
    setColor('neon', [1, 1, 1]);
    // V12: emissive per slot batch, tanpa promosi.
    const lavaObj = built.objectsById.get('lava') as THREE.Mesh;
    const neonObj = built.objectsById.get('neon') as THREE.Mesh;
    expect(lavaObj.userData.instancedRef).toBeDefined();
    expect(neonObj.userData.instancedRef).toBeDefined();
    const lavaMat = lavaObj.material as THREE.MeshStandardMaterial;
    const neonMat = neonObj.material as THREE.MeshStandardMaterial;
    // Lava: emissive oranye tetap + emissiveMap retakan bertahan,
    // tidak ditimpa warna part putih.
    expect(lavaMat.emissive.getHex()).toBe(0xff6a22);
    expect(lavaMat.emissiveMap).not.toBeNull();
    expect(lavaMat.emissiveIntensity).toBeCloseTo(0.55);
    // Neon hitam -> putih: glow menyala putih (dulu mati karena
    // emissiveActive false saat emissive masih hitam).
    expect(neonMat.emissive.getHex()).toBe(0xffffff);
    expect(neonMat.emissiveIntensity).toBeGreaterThan(1);
    // Update berikutnya: lava tetap oranye walau Color merah,
    // Neon mengikuti Color hijau.
    setColor('lava', [1, 0, 0]);
    setColor('neon', [0, 1, 0]);
    expect(lavaMat.emissive.getHex()).toBe(0xff6a22);
    expect(lavaMat.emissiveMap).not.toBeNull();
    expect(neonMat.emissive.getHex()).toBe(0x00ff00);
    // Slot batch membawa emissive yang sama.
    const neonRef = neonObj.userData.instancedRef as InstancedRef;
    const emissive = neonRef.batch!.attributes.emissive;
    expect(emissive.getY(neonRef.index)).toBeCloseTo(1);
    expect(emissive.getX(neonRef.index)).toBeCloseTo(0);
  });
});

describe('buildScene counting + warnings (fixture)', () => {
  it('counts every instance exactly once, warnings recorded', async () => {
    const built = buildScene(bundle, {
      loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)),
    });
    await built.ready;
    const r = built.report;
    expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);
    expect(r.total).toBe(bundle.instances.length);
    expect(r.localMeshesLoaded).toBe(1);
    expect([r.rendered, r.fallback, r.nonRendered]).toEqual([15, 1, 10]); // V3 CornerWedge + ParticleEmitter rendered (ADR-0049)
    expect(r.byClass.MeshPart).toEqual({ rendered: 1, fallback: 1, nonRendered: 0 });
    expect(r.shapesUsed).toContain('MeshPart(local)');
    expect(r.materialsUsed.length).toBeGreaterThanOrEqual(5);
    for (const shape of ['Block', 'Ball', 'Cylinder', 'Wedge', 'CornerWedge']) {
      expect(r.shapesUsed).toContain(shape);
    }
    const codes = r.warnings.map((w) => w.code);
    expect(codes).not.toContain('cornerwedge-fallback');
    expect(codes).toContain('mesh-placeholder');
    expect(codes).toContain('terrain-proxy');
    expect(codes).toContain('unsupported-class'); // WeldConstraint (ParticleEmitter dirender ADR-0049)
    // Explicit CFrames: parts are NOT stacked at origin. Instanced
    // parts live in objectsById as handles (not scene children, T11).
    const names = new Map<string, THREE.Vector3>();
    for (const o of built.objectsById.values()) names.set(o.name, o.position.clone());
    expect(names.get('CoinPad')!.x).toBe(-20);
    expect(names.get('ShapeBall')!.x).toBe(-17);
    expect(names.get('StarMesh')!.x).toBe(23);
    const origins = [...names.values()].filter((p) => p.length() === 0);
    expect(origins.length).toBe(0);
  });

  it('mesh load failure -> fallback counted only after settle, no local claim', async () => {
    const built = buildScene(bundle, {
      loadMeshObject: async () => { throw new Error('boom'); },
    });
    await built.ready;
    const r = built.report;
    expect(r.total).toBe(26);
    expect([r.rendered, r.fallback, r.nonRendered]).toEqual([14, 2, 10]);
    expect(r.localMeshesLoaded).toBe(0);
    expect(r.byClass.MeshPart).toEqual({ rendered: 0, fallback: 2, nonRendered: 0 });
    expect(r.shapesUsed).not.toContain('MeshPart(local)');
    expect(r.shapesUsed).toContain('MeshPart(placeholder)');
    expect(r.warnings.map((w) => w.code)).toContain('mesh-load-failed');
  });

  it('mesh load failure box respects CastShadow=false', async () => {
    const noShadow = structuredClone(bundle);
    const star = noShadow.instances.find((i) => i.name === 'StarMesh')!;
    star.properties = { ...star.properties, CastShadow: false };
    const built = buildScene(noShadow, {
      loadMeshObject: async () => { throw new Error('boom'); },
    });
    await built.ready;
    let box: THREE.Mesh | undefined;
    built.scene.traverse((o) => {
      if (o.name === `__mesh:${star.id}`) o.traverse((c) => { if (c instanceof THREE.Mesh) box = c; });
    });
    expect(box).toBeDefined();
    expect(box!.castShadow).toBe(false);
    expect(box!.receiveShadow).toBe(true);
  });

  it('local mesh success path respects CastShadow=false on all children (Dot T04 P3)', async () => {
    const noShadow = structuredClone(bundle);
    const star = noShadow.instances.find((i) => i.name === 'StarMesh')!;
    star.properties = { ...star.properties, CastShadow: false };
    const built = buildScene(noShadow, {
      loadMeshObject: async () => {
        const group = new THREE.Group();
        group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
        const nested = new THREE.Group();
        nested.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5)));
        group.add(nested);
        return group;
      },
    });
    await built.ready;
    expect(built.report.localMeshesLoaded).toBe(1);
    const children: THREE.Mesh[] = [];
    built.scene.traverse((o) => {
      if (o.name === `__mesh:${star.id}`) o.traverse((c) => { if (c instanceof THREE.Mesh) children.push(c); });
    });
    expect(children.length).toBe(2);
    for (const child of children) {
      expect(child.castShadow).toBe(false);
      expect(child.receiveShadow).toBe(true);
    }
  });

  it('bounds respect CFrame rotation: long beam rotated 90° Y swaps X/Z extents', () => {
    const beam = (rotation: number[]): PlaytestBundle => ({
      schemaVersion: 1,
      meta: { gameName: 'B', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 't' },
      instances: [
        { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
        {
          id: 'game/beam', className: 'Part', name: 'Beam', parentId: 'game',
          properties: {
            Size: { $type: 'Vector3', value: [20, 2, 2] },
            CFrame: { $type: 'CFrame', value: { position: [0, 1, 0], rotation } },
          },
        },
      ],
      scripts: [], assets: [],
    });
    const flat = buildScene(beam([1, 0, 0, 0, 1, 0, 0, 0, 1])).bounds.getSize(new THREE.Vector3());
    expect(approx(flat.x, 20, 1e-4) && approx(flat.z, 2, 1e-4)).toBe(true);
    const turned = buildScene(beam([0, 0, 1, 0, 1, 0, -1, 0, 0])).bounds.getSize(new THREE.Vector3());
    expect(approx(turned.x, 2, 1e-4) && approx(turned.y, 2, 1e-4) && approx(turned.z, 20, 1e-4)).toBe(true);
  });

  it('unknown class counted non-rendered + warning; invalid bundle throws', () => {
    const weird: PlaytestBundle = {
      schemaVersion: 1,
      meta: { gameName: 'W', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 't' },
      instances: [
        { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
        { id: 'game/x', className: 'Frobnicate', name: 'X', parentId: 'game' },
      ],
      scripts: [], assets: [],
    };
    const built = buildScene(weird);
    expect(built.report.nonRendered).toBe(2);
    expect(built.report.warnings.map((w) => w.code)).toContain('unknown-class');

    const invalid = structuredClone(weird);
    invalid.instances.push({ id: 'game/x', className: 'Part', name: 'dup', parentId: 'game' });
    expect(() => buildScene(invalid)).toThrow(/duplicate instance id/);
  });

  it('SpikeGame bundle (origin CFrames) still builds, exporter warnings carried', async () => {
    const built = buildScene(spikegame as unknown as PlaytestBundle);
    await built.ready;
    const r = built.report;
    expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);
    expect(r.warnings.map((w) => w.code)).toContain('cframe-position-unverified');
    expect(r.warnings.map((w) => w.code)).toContain('unsupported-class');
  });
});

describe('T11 instancing + offset-bundle centering', () => {
  const part = (
    id: string, name: string, pos: [number, number, number],
    extra: Record<string, unknown> = {}, className = 'Part',
  ): BundleInstance => ({
    id, className, name, parentId: 'game',
    properties: {
      Size: { $type: 'Vector3', value: [2, 2, 2] },
      CFrame: { $type: 'CFrame', value: { position: pos, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      ...extra,
    },
  });
  const mkBundle = (instances: BundleInstance[], extra: Partial<PlaytestBundle> = {}): PlaytestBundle => ({
    schemaVersion: 1,
    meta: { gameName: 'T11', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 't' },
    instances: [
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      ...instances,
    ],
    scripts: [], assets: [], ...extra,
  });
  const dirty = (id: string, props: DirtyEntry['props'], changed: string[]): DirtyEntry => ({
    id, className: 'Part', name: id, parentId: 'game', destroyed: false,
    characterPart: false, inWorkspace: true, positionChanged: changed.includes('CFrame'),
    changed, gui: false, props,
  });
  const mat = (name: string) => ({ $type: 'Enum', value: { enum: 'Material', name } });
  const col = (r: number, g: number, b: number) => ({ $type: 'Color3', value: [r, g, b] });

  it('many-part bundle: draw calls << part count, counts still sum', () => {
    const instances: BundleInstance[] = [];
    const materials = ['Grass', 'Wood', 'Slate', 'SmoothPlastic', 'Neon'];
    for (let i = 0; i < 600; i++) {
      const kind = i % 4;
      instances.push(part(`game/p${i}`, `P${i}`,
        [900 + (i % 30) * 4, 10 + (i % 5), -110 + Math.floor(i / 30) * 4],
        {
          Material: mat(materials[i % materials.length]!),
          Color: col([1, 0.2, 0.4, 0.9][i % 4]!, [0.3, 0.8, 0.4, 0.9][i % 4]!, [0.2, 0.3, 0.9, 0.1][i % 4]!),
          CastShadow: i % 3 !== 0,
          ...(kind === 1 ? { Shape: { $type: 'Enum', value: { enum: 'PartType', name: 'Ball' } } } : {}),
          ...(kind === 2 ? { Shape: { $type: 'Enum', value: { enum: 'PartType', name: 'Cylinder' } } } : {}),
          ...(i % 11 === 0 ? { Transparency: 0.5 } : {}),
        },
        kind === 3 ? 'WedgePart' : 'Part'));
    }
    const built = buildScene(mkBundle(instances));
    const r = built.report;
    expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);
    expect(r.instancedParts).toBe(600);
    expect(r.instancedGroups).toBeGreaterThan(0);
    // V12 target issue #45: drawCalls <=150 bentuk tetap.
    expect(r.instancedGroups).toBeLessThanOrEqual(150);
    expect(r.drawCallsApprox).toBeLessThanOrEqual(150);
    expect(r.drawCallsApprox).toBeLessThan(r.instancedParts / 4);
    let instancedMeshes = 0;
    let slots = 0;
    built.scene.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) { instancedMeshes++; slots += o.count; }
      // Part transparan: satu mesh tergabung (urutan global),
      // dihitung sebagai satu grup + entri-entrinya.
      const merged = o.userData.transparentMerged as
        { entries: unknown[] } | undefined;
      if (merged) { instancedMeshes++; slots += merged.entries.length; }
    });
    expect(instancedMeshes).toBe(r.instancedGroups);
    expect(slots).toBe(600);
    // Every part still addressable by id with its own position.
    expect(built.objectsById.size).toBe(600);
    expect(built.objectsById.get('game/p0')!.position.x).toBe(900);
  });

  it('dirty move/color/destroy on an instanced part writes its slot', () => {
    const built = buildScene(mkBundle([
      part('game/a', 'A', [900, 10, -100], { Material: mat('Wood'), Color: col(1, 0, 0) }),
      part('game/b', 'B', [904, 10, -100], { Material: mat('Wood'), Color: col(0, 0, 1) }),
    ]));
    const handle = built.objectsById.get('game/a')!;
    const ref = handle.userData.instancedRef as InstancedRef;
    expect(ref).toBeDefined();
    expect(handle.parent).toBeNull(); // handle, not a scene child

    const applied = applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/a', {
        CFrame: { position: [950, 30, -60], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        Color: [0, 1, 0],
      }, ['CFrame', 'Color']),
    ]);
    expect(applied).toBe(1);
    expect(handle.position.toArray()).toEqual([950, 30, -60]);
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([950, 30, -60]);
    const c = new THREE.Color();
    (ref.mesh as THREE.InstancedMesh).getColorAt(ref.index, c);
    expect(c.g).toBeGreaterThan(c.r);
    expect(c.g).toBeGreaterThan(c.b);
    // Sibling slot untouched.
    const other = built.objectsById.get('game/b')!.userData.instancedRef as InstancedRef;
    const m2 = new THREE.Matrix4();
    (other.mesh as THREE.InstancedMesh).getMatrixAt(other.index, m2);
    expect(new THREE.Vector3().setFromMatrixPosition(m2).x).toBe(904);

    const appliedDestroy = applyDirtyToScene(built.scene, built.objectsById, [
      { ...dirty('game/a', {}, ['Destroyed']), destroyed: true },
    ]);
    expect(appliedDestroy).toBe(1);
    expect(built.objectsById.has('game/a')).toBe(false);
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).length()).toBe(0); // hidden slot
    expect(ref.mesh.parent).toBe(built.scene); // group survives for siblings
  });

  it('dirty Transparency promotes instanced part to a real Mesh, transform preserved', () => {
    const built = buildScene(mkBundle([
      part('game/a', 'A', [900, 10, -100], { Material: mat('Wood') }),
      part('game/b', 'B', [904, 10, -100], { Material: mat('Wood') }),
    ]));
    const ref = built.objectsById.get('game/a')!.userData.instancedRef as InstancedRef;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/a', {
        CFrame: { position: [910, 12, -90], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        Size: [4, 2, 6],
        Transparency: 0.25,
      }, ['CFrame', 'Size', 'Transparency']),
    ]);
    const obj = built.objectsById.get('game/a')!;
    expect(obj).toBeInstanceOf(THREE.Mesh);
    expect(obj.parent).toBe(built.scene);
    expect(obj.userData.instancedRef).toBeUndefined();
    expect(obj.position.toArray()).toEqual([910, 12, -90]);
    expect(obj.scale.toArray()).toEqual([2, 1, 3]); // Size/baseSize ratio kept
    const material = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(material.opacity).toBeCloseTo(0.75);
    expect(material.transparent).toBe(true);
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).length()).toBe(0); // slot hidden
  });

  it('promosi instanced menyalin Transparency + LocalTransparencyModifier (Dot PR#26 B1, dua urutan)', () => {
    // Server Transparency=0.5 dan client LocalTransparencyModifier=0.5
    // datang sebagai entry terpisah (merge per-property): opacity
    // efektif akhir harus (1-0.5)*(1-0.5)=0.25 di kedua urutan.
    // Entry pertama mempromosikan part instanced jadi Mesh individu;
    // nilai yang sudah tersimpan di handle tidak boleh hilang saat
    // promosi, kalau tidak entry kedua menghitung dari 0.
    const orders: Array<Array<DirtyEntry>> = [
      [
        // Server dulu: props client sesudahnya membawa Transparency
        // basi 0 (tidak tereplikasi), hanya LTM yang berubah.
        dirty('game/a', { Transparency: 0.5, LocalTransparencyModifier: 0 }, ['Transparency']),
        dirty('game/a', { Transparency: 0, LocalTransparencyModifier: 0.5 }, ['LocalTransparencyModifier']),
      ],
      [
        // Client dulu: props server sesudahnya membawa LTM basi 0.
        dirty('game/a', { Transparency: 0, LocalTransparencyModifier: 0.5 }, ['LocalTransparencyModifier']),
        dirty('game/a', { Transparency: 0.5, LocalTransparencyModifier: 0 }, ['Transparency']),
      ],
    ];
    for (const entries of orders) {
      const built = buildScene(mkBundle([
        part('game/a', 'A', [900, 10, -100], { Material: mat('Wood') }),
        part('game/b', 'B', [904, 10, -100], { Material: mat('Wood') }),
      ]));
      expect(built.objectsById.get('game/a')!.userData.instancedRef).toBeDefined();
      applyDirtyToScene(built.scene, built.objectsById, [entries[0]!]);
      const promoted = built.objectsById.get('game/a')!;
      expect(promoted).toBeInstanceOf(THREE.Mesh);
      expect(promoted.parent).toBe(built.scene);
      expect(promoted.userData.instancedRef).toBeUndefined();
      const midMat = (promoted as THREE.Mesh).material as THREE.MeshStandardMaterial;
      expect(midMat.opacity).toBeCloseTo(0.5);
      applyDirtyToScene(built.scene, built.objectsById, [entries[1]!]);
      const obj = built.objectsById.get('game/a')!;
      expect(obj).toBe(promoted);
      expect(obj.userData.transparency).toBe(0.5);
      expect(obj.userData.localTransparencyModifier).toBe(0.5);
      const material = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
      expect(material.opacity).toBeCloseTo(0.25);
      expect(material.transparent).toBe(true);
      expect(material.depthWrite).toBe(false);
    }
  });

  it('toggle Enabled ProximityPrompt tanpa mesh tidak membuat box di origin (Dot PR#26 P2)', () => {
    const built = buildScene(mkBundle([
      part('game/pad', 'Pad', [900, 10, -100], { Material: mat('Wood') }),
      {
        id: 'game/pad/prompt', className: 'ProximityPrompt', name: 'Prompt',
        parentId: 'game/pad',
        properties: { Enabled: true, ActionText: 'Ambil' },
      },
    ]));
    expect(built.objectsById.has('game/pad/prompt')).toBe(false);
    const countSceneObjects = () => {
      let n = 0;
      built.scene.traverse(() => { n++; });
      return n;
    };
    const before = countSceneObjects();
    const objectsBefore = built.objectsById.size;
    for (const changed of [['Enabled'], ['Enabled'], ['ActionText']]) {
      const applied = applyDirtyToScene(built.scene, built.objectsById, [{
        id: 'game/pad/prompt', className: 'ProximityPrompt', name: 'Prompt',
        parentId: 'game/pad', destroyed: false, characterPart: false,
        inWorkspace: true, positionChanged: false, changed, gui: false,
        props: {},
      }]);
      expect(applied).toBe(0);
    }
    expect(countSceneObjects()).toBe(before);
    expect(built.objectsById.size).toBe(objectsBefore);
    expect(built.objectsById.has('game/pad/prompt')).toBe(false);
    expect(built.scene.getObjectByName('Prompt')).toBeUndefined();
    // Kelas Part yang didukung tetap dapat box proxy runtime.
    const appliedPart = applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/runtime', {
        CFrame: { position: [920, 10, -100], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        Size: [2, 2, 2],
      }, ['Parent', 'CFrame', 'Size']),
    ]);
    expect(appliedPart).toBe(1);
    expect(built.objectsById.get('game/runtime')!.position.x).toBe(920);
  });

  it('terrain without height data: no fake plane/grid, warning + counts intact', () => {
    const built = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
      part('game/a', 'A', [900, 10, -100]),
    ]));
    const r = built.report;
    expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);
    expect(r.warnings.map((w) => w.code)).toContain('terrain-proxy');
    expect(built.scene.getObjectByName('__terrainProxy')).toBeUndefined();
    let lineSegments = 0;
    built.scene.traverse((o) => { if (o instanceof THREE.LineSegments) lineSegments++; });
    expect(lineSegments).toBe(0);
  });

  it('terrain with heights: plane at data bounds, no grid above ground', async () => {
    const built = buildScene(bundle, {
      loadMeshObject: async () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)),
    });
    await built.ready;
    const proxy = built.scene.getObjectByName('__terrainProxy');
    expect(proxy).toBeDefined();
    let lineSegments = 0;
    built.scene.traverse((o) => { if (o instanceof THREE.LineSegments) lineSegments++; });
    expect(lineSegments).toBe(0); // grid removed
    const ground = proxy!.children[0] as THREE.Mesh;
    expect(ground.position.x).toBeCloseTo(0); // fixture bounds -34..34
    expect(ground.position.y).toBeLessThanOrEqual(0);
    expect((ground.material as THREE.MeshStandardMaterial).depthWrite).toBe(true);
  });

  it('V5 terrain: vertex color per material + bidang air transparan non-oklusif', () => {
    const heights = [
      [3, 3, 3, 3, 3],
      [2, 1, 0.5, 1, 2],
      [2, 0.5, 0, 0.5, 2],
      [2, 1, 0.5, 1, 2],
      [3, 3, 3, 3, 3],
    ];
    const materials = [
      ['Grass', 'Grass', 'Grass', 'Grass', 'Grass'],
      ['Grass', 'Sand', 'Water', 'Sand', 'Grass'],
      ['Grass', 'Water', 'Water', 'Water', 'Grass'],
      ['Grass', 'Sand', 'Water', 'Sand', 'Grass'],
      ['Grass', 'Grass', 'Grass', 'Grass', 'Grass'],
    ];
    const built = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game',
        properties: {
          WaterColor: { $type: 'Color3', value: [0.1, 0.4, 0.5] },
          WaterTransparency: 0.4, WaterWaveSize: 0.2, WaterWaveSpeed: 10,
        } },
      part('game/a', 'A', [0, 6, 0]),
    ], { terrainProxy: { cellSize: 8, bounds: { min: [-16, 0, -16], max: [16, 3, 16] }, heights, materials } }));
    const proxy = built.scene.getObjectByName('__terrainProxy')!;
    const ground = proxy.getObjectByName('__terrainGround') as THREE.Mesh;
    const water = proxy.getObjectByName('__terrainWater') as THREE.Mesh;
    expect(water).toBeDefined();
    expect(built.scene.userData.terrainWaterCells).toBe(5);
    // 1 draw call air (merged), transparan, tidak menulis depth.
    const wmat = water.material as THREE.MeshStandardMaterial;
    expect(wmat.transparent).toBe(true);
    expect(wmat.depthWrite).toBe(false);
    expect(wmat.opacity).toBeCloseTo(0.6, 5);
    expect(water.renderOrder).toBeGreaterThan(ground.renderOrder);
    expect(water.geometry.getAttribute('position').count).toBe(5 * 6);
    // Vertex color: rumput, pasir, dasar air berbeda.
    const colorAttr = ground.geometry.getAttribute('color');
    expect(colorAttr).toBeDefined();
    const seen = new Set<string>();
    for (let i = 0; i < colorAttr.count; i++) {
      seen.add([colorAttr.getX(i), colorAttr.getY(i), colorAttr.getZ(i)].map((v) => v.toFixed(3)).join(','));
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
    expect((ground.material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
    // Animasi ringan: update menggerakkan bidang terbatas amplitudo.
    const update = built.scene.userData.terrainUpdate as (t: number) => void;
    update(1.0);
    expect(Math.abs(water.position.y)).toBeLessThanOrEqual(0.2 * 0.4 + 1e-9);
    expect(wmat.opacity).toBeGreaterThan(0.5);
    expect(wmat.opacity).toBeLessThanOrEqual(0.6 + 1e-9);
  });

  it('V5 terrain tanpa sel Water: tidak ada bidang air; grid raksasa di-cap', () => {
    const n = 300;
    const heights = Array.from({ length: n + 1 }, () => Array(n + 1).fill(1));
    const built = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: { cellSize: 4, bounds: { min: [0, 0, 0], max: [n * 4, 1, n * 4] }, heights } }));
    const proxy = built.scene.getObjectByName('__terrainProxy')!;
    expect(proxy.getObjectByName('__terrainWater')).toBeUndefined();
    expect(built.scene.userData.terrainWaterCells).toBe(0);
    const ground = proxy.getObjectByName('__terrainGround') as THREE.Mesh;
    // Segmen ter-cap 256/sumbu (ADR-0047 fix Dot PR#77: cap
    // menutupi grid maksimum exporter 256 kolom; di atas cap
    // mesh + collision di-sample indeks yang sama).
    expect(ground.geometry.getAttribute('position').count).toBe(257 * 257);
  });

  it('V5 fix Dot: air padat 301x301 ter-cap, renggang tetap ketemu, tanpa materials tak dipindai', () => {
    const n = 301;
    const heights = Array.from({ length: n }, () => Array(n).fill(1));
    const dense = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 4, bounds: { min: [0, 0, 0], max: [1200, 1, 1200] }, heights,
      materials: Array.from({ length: n }, () => Array(n).fill('Water')),
    } }));
    const denseWater = dense.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    expect(dense.scene.userData.terrainWaterCells).toBe(n * n);
    // Geometri ter-cap (bukan 543.606 vertex), cakupan tetap sebidang penuh.
    expect(denseWater.geometry.getAttribute('position').count).toBeLessThanOrEqual(8192 * 6);
    denseWater.geometry.computeBoundingBox();
    const bb = denseWater.geometry.boundingBox!;
    expect(bb.min.x).toBeLessThanOrEqual(0);
    expect(bb.max.x).toBeGreaterThanOrEqual(1200);
    expect(bb.min.z).toBeLessThanOrEqual(0);
    expect(bb.max.z).toBeGreaterThanOrEqual(1200);

    // Renggang: satu sel Water di grid 301x301 tetap jadi satu quad persis selnya.
    const sparseMats = Array.from({ length: n }, () => Array(n).fill('Grass'));
    sparseMats[150]![200] = 'Water';
    const sparse = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 4, bounds: { min: [0, 0, 0], max: [1200, 1, 1200] }, heights, materials: sparseMats,
    } }));
    const sparseWater = sparse.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    expect(sparse.scene.userData.terrainWaterCells).toBe(1);
    const spos = sparseWater.geometry.getAttribute('position');
    expect(spos.count).toBe(6);
    let cx = 0, cz = 0;
    for (let i = 0; i < spos.count; i++) { cx += spos.getX(i); cz += spos.getZ(i); }
    expect(cx / spos.count).toBeCloseTo(800, 5);
    expect(cz / spos.count).toBeCloseTo(600, 5);

    // Tanpa materials: tidak ada pemindaian sama sekali walau bounds raksasa.
    const noMats = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 1, bounds: { min: [0, 0, 0], max: [10_000_000, 1, 10_000_000] },
      heights: [[1, 1], [1, 1]],
    } }));
    expect(noMats.scene.getObjectByName('__terrainWater')).toBeUndefined();
    expect(noMats.scene.userData.terrainWaterCells).toBe(0);

    // Materials lebih kecil dari bounds: pindai dibatasi dimensi materials.
    const smallMats = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 4, bounds: { min: [0, 0, 0], max: [4000, 1, 4000] },
      heights: [[1, 1], [1, 1]], materials: [['Grass', 'Grass'], ['Grass', 'Water']],
    } }));
    expect(smallMats.scene.userData.terrainWaterCells).toBe(1);
  });

  it('V5 fix Dot loop2: stripes Water/Grass tak menutup daratan, checkerboard ter-mask', () => {
    const n = 130;
    const heights = Array.from({ length: n }, () => Array(n).fill(1));
    const mk = (materials: string[][]) => buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 4, bounds: { min: [0, 0, 0], max: [(n - 1) * 4, 1, (n - 1) * 4] }, heights, materials,
    } }));
    // Stripes kolom selang-seling: 8.450 sel Water > cap 8.192.
    // Run vertikal digabung dulu -> 65 quad persis, luas total =
    // luas sel Water saja, nol quad menimpa kolom Grass.
    const stripes = Array.from({ length: n }, () =>
      Array.from({ length: n }, (_, gx) => (gx % 2 === 0 ? 'Water' : 'Grass')));
    const built = mk(stripes);
    expect(built.scene.userData.terrainWaterCells).toBe(8450);
    const water = built.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    const pos = water.geometry.getAttribute('position');
    expect(pos.count).toBe(65 * 6);
    let area = 0;
    for (let q = 0; q < pos.count; q += 6) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = q; i < q + 6; i++) {
        x0 = Math.min(x0, pos.getX(i)); x1 = Math.max(x1, pos.getX(i));
        z0 = Math.min(z0, pos.getZ(i)); z1 = Math.max(z1, pos.getZ(i));
      }
      area += (x1 - x0) * (z1 - z0);
      // Lebar quad tepat satu sel (4 stud): tidak melebar ke Grass.
      expect(x1 - x0).toBeCloseTo(4, 5);
    }
    expect(area).toBeCloseTo(8450 * 16, 3);
    expect((water.material as THREE.MeshStandardMaterial).alphaMap).toBeNull();

    // Checkerboard: persegi panjang persis pun lewat cap -> quad
    // blok ter-cap + alphaMap per sel (hijau 255 = Water, 0 = darat).
    const checker = Array.from({ length: n }, (_, gz) =>
      Array.from({ length: n }, (_, gx) => ((gx + gz) % 2 === 0 ? 'Water' : 'Grass')));
    const built2 = mk(checker);
    expect(built2.scene.userData.terrainWaterCells).toBe(8450);
    const water2 = built2.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    expect(water2.geometry.getAttribute('position').count).toBeLessThanOrEqual(8192 * 6);
    expect(water2.geometry.getAttribute('uv1')).toBeDefined();
    const mask = (water2.material as THREE.MeshStandardMaterial).alphaMap!;
    expect(mask).not.toBeNull();
    expect(mask.channel).toBe(1);
    const data = (mask.image as { data: Uint8Array }).data;
    let maskedWater = 0;
    for (let gz = 0; gz < n; gz++) {
      for (let gx = 0; gx < n; gx++) {
        const g = data[(gz * n + gx) * 4 + 1]!;
        if ((gx + gz) % 2 === 0) { expect(g).toBe(255); maskedWater++; }
        else expect(g).toBe(0);
      }
    }
    expect(maskedWater).toBe(8450);
  });

  it('V5 fix Dot loop3: air bertingkat dua quad setinggi, grid ragged tak meledak', () => {
    const n = 130;
    // Bertingkat: 130x130 penuh Water (>cap), 65 baris tinggi 0,
    // sisanya 10, WaveSize maksimum. Run diputus saat tinggi
    // berubah -> tepat 2 quad, masing-masing di tinggi tingkatnya;
    // titik terendah gelombang tetap di atas dasar tingkatnya.
    const tierHeights = Array.from({ length: n }, (_, gz) => Array(n).fill(gz < 65 ? 0 : 10));
    const tiered = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game',
        properties: { WaterWaveSize: 0.5, WaterWaveSpeed: 10 } },
    ], { terrainProxy: {
      cellSize: 4, bounds: { min: [0, 0, 0], max: [(n - 1) * 4, 10, (n - 1) * 4] },
      heights: tierHeights,
      materials: Array.from({ length: n }, () => Array(n).fill('Water')),
    } }));
    expect(tiered.scene.userData.terrainWaterCells).toBe(n * n);
    const tierWater = tiered.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    const tpos = tierWater.geometry.getAttribute('position');
    expect(tpos.count).toBe(2 * 6);
    const quadYs = [tpos.getY(0), tpos.getY(6)].sort((a, b) => a - b);
    // Dasar quad = tinggi tingkat + 0,08 + amplitudo (0,5*0,4=0,2).
    expect(quadYs[0]).toBeCloseTo(0.28, 5);
    expect(quadYs[1]).toBeCloseTo(10.28, 5);
    const update = tiered.scene.userData.terrainUpdate as (t: number) => void;
    let minClearLow = Infinity, minClearHigh = Infinity;
    for (let t = 0; t <= 20; t += 0.01) {
      update(t);
      minClearLow = Math.min(minClearLow, quadYs[0]! + tierWater.position.y - 0);
      minClearHigh = Math.min(minClearHigh, quadYs[1]! + tierWater.position.y - 10);
    }
    expect(minClearLow).toBeGreaterThan(0);
    expect(minClearHigh).toBeGreaterThan(0);

    // Ragged: checkerboard 130x130 (jalur mask) + satu baris
    // 200.000 sel Grass + 200.000 baris kosong. Pemindaian per
    // baris sepanjang barisnya + rect berhenti lewat cap + mask
    // ter-crop bbox Water: selesai cepat, mask tetap 130x130
    // (bukan 200.000 x 200.130), quad tetap ter-cap.
    const ragged: string[][] = Array.from({ length: n }, (_, gz) =>
      Array.from({ length: n }, (_, gx) => ((gx + gz) % 2 === 0 ? 'Water' : 'Grass')));
    ragged.push(Array(200_000).fill('Grass'));
    for (let i = 0; i < 200_000; i++) ragged.push([]);
    const built = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 4, bounds: { min: [0, 0, 0], max: [200_000 * 4, 1, 200_130 * 4] },
      heights: Array.from({ length: n }, () => Array(n).fill(1)),
      materials: ragged,
    } }));
    expect(built.scene.userData.terrainWaterCells).toBe(8450);
    const water = built.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    expect(water.geometry.getAttribute('position').count).toBeLessThanOrEqual(8192 * 6);
    const mask = (water.material as THREE.MeshStandardMaterial).alphaMap!;
    expect(mask).not.toBeNull();
    expect((mask.image as { width: number }).width).toBe(n);
    expect((mask.image as { height: number }).height).toBe(n);
  });

  it('V5 fix Dot loop4: UV mask downsample tak geser, sumbu mask ter-cap', () => {
    // Bbox Water 1025x1025 (ganjil): checkerboard 130x130 memaksa
    // jalur mask, sel Water sudut memperluas bbox. Texel cap membuat
    // maskStep=2, mask 513x513. UV lama membagi bboxW (1025) padahal
    // tekstur menjangkau maskW*maskStep=1026 sel: pusat sel isolasi
    // (1023,0) membaca texel 512 (0) bukan 511 (255) -> air hilang.
    const N = 1025;
    const materials: string[][] = Array.from({ length: N }, () => []);
    for (let gz = 0; gz < 130; gz++) {
      materials[gz] = Array.from({ length: 130 }, (_, gx) =>
        ((gx + gz) % 2 === 0 ? 'Water' : 'Grass'));
    }
    const setWater = (gx: number, gz: number) => {
      const row = materials[gz]!;
      while (row.length <= gx) row.push('Grass');
      row[gx] = 'Water';
    };
    setWater(1023, 0); setWater(0, 1023);
    setWater(1024, 1024); setWater(0, 1024);
    const built = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 4, bounds: { min: [0, 0, 0], max: [(N - 1) * 4, 1, (N - 1) * 4] },
      heights: [[1, 1], [1, 1]], materials,
    } }));
    const water = built.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    const mask = (water.material as THREE.MeshStandardMaterial).alphaMap!;
    expect(mask).not.toBeNull();
    const img = mask.image as { data: Uint8Array; width: number; height: number };
    expect(img.width).toBe(513);
    expect(img.height).toBe(513);
    // Sampel mask seperti fragmen di pusat sel: cari quad yang
    // menampung pusat dunia sel (cellSize 4, pusat = gx*4, gz*4),
    // interpolasi uv1, texel Nearest = floor(u*maskW).
    const pos = water.geometry.getAttribute('position');
    const uv1 = water.geometry.getAttribute('uv1');
    const sampleCell = (gx: number, gz: number): number => {
      const cx = gx * 4, cz = gz * 4;
      for (let q = 0; q < pos.count; q += 6) {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (let i = q; i < q + 6; i++) {
          x0 = Math.min(x0, pos.getX(i)); x1 = Math.max(x1, pos.getX(i));
          z0 = Math.min(z0, pos.getZ(i)); z1 = Math.max(z1, pos.getZ(i));
          u0 = Math.min(u0, uv1.getX(i)); u1 = Math.max(u1, uv1.getX(i));
          v0 = Math.min(v0, uv1.getY(i)); v1 = Math.max(v1, uv1.getY(i));
        }
        if (cx < x0 || cx > x1 || cz < z0 || cz > z1) continue;
        const u = u0 + ((cx - x0) / (x1 - x0)) * (u1 - u0);
        const v = v0 + ((cz - z0) / (z1 - z0)) * (v1 - v0);
        const tx = Math.min(img.width - 1, Math.floor(u * img.width));
        const tz = Math.min(img.height - 1, Math.floor(v * img.height));
        return img.data[(tz * img.width + tx) * 4 + 1]!;
      }
      return -1;
    };
    // Sel Water tepi/sudut grid ganjil: pusatnya harus membaca 255.
    for (const [gx, gz] of [[1023, 0], [0, 1023], [1024, 1024], [0, 1024], [0, 0]] as const) {
      expect(sampleCell(gx, gz)).toBe(255);
    }

    // Sumbu mask: 32769x1 checkerboard, texel cap saja mengizinkan
    // mask 32769x1 melewati maxTextureSize. Sumbu harus ter-cap
    // (default 8192; renderer meneruskan capabilities aslinya).
    const row = Array.from({ length: 32769 }, (_, gx) => (gx % 2 === 0 ? 'Water' : 'Grass'));
    const mkRow = (options?: { maxTextureSize: number }) => buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: {
      cellSize: 1, bounds: { min: [0, 0, 0], max: [32768, 1, 0] },
      heights: [[1, 1], [1, 1]], materials: [row],
    } }), options);
    const rowMask = (mkRow().scene.getObjectByName('__terrainWater') as THREE.Mesh)
      .material as THREE.MeshStandardMaterial;
    expect((rowMask.alphaMap!.image as { width: number }).width).toBeLessThanOrEqual(8192);
    const smallMask = (mkRow({ maxTextureSize: 4096 }).scene
      .getObjectByName('__terrainWater') as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect((smallMask.alphaMap!.image as { width: number }).width).toBeLessThanOrEqual(4096);
  });

  it('V5 fix Dot: air tak tenggelam di titik terendah + opacity puncak ter-cap', () => {
    const heights = [[2, 2, 2], [2, 2, 2], [2, 2, 2]];
    const materials = [['Grass', 'Grass', 'Grass'], ['Grass', 'Water', 'Grass'], ['Grass', 'Grass', 'Grass']];
    const built = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game',
        properties: { WaterTransparency: 0, WaterWaveSize: 0.5, WaterWaveSpeed: 10 } },
    ], { terrainProxy: { cellSize: 8, bounds: { min: [-8, 0, -8], max: [8, 2, 8] }, heights, materials } }));
    const water = built.scene.getObjectByName('__terrainWater') as THREE.Mesh;
    const wmat = water.material as THREE.MeshStandardMaterial;
    const quadY = water.geometry.getAttribute('position').getY(0);
    const update = built.scene.userData.terrainUpdate as (t: number) => void;
    let minY = Infinity, peakOpacity = 0;
    for (let t = 0; t <= 20; t += 0.01) {
      update(t);
      minY = Math.min(minY, quadY + water.position.y);
      peakOpacity = Math.max(peakOpacity, wmat.opacity);
    }
    // Permukaan tanah datar di y=2-0,05; air selalu di atasnya.
    expect(minY).toBeGreaterThan(2 - 0.05);
    // Non-oklusif walau WaterTransparency=0: puncak osilasi tetap tembus pandang.
    expect(peakOpacity).toBeLessThanOrEqual(0.85);
    expect(wmat.opacity).toBeLessThanOrEqual(0.85);
  });

  it('V5 fix Dot: tepi dataran tinggi rata tidak jadi batu palsu', () => {
    const heights = Array.from({ length: 5 }, () => Array(5).fill(10));
    const materials = Array.from({ length: 5 }, () => Array(5).fill('Grass'));
    const built = buildScene(mkBundle([
      { id: 'game/terrain', className: 'Terrain', name: 'Terrain', parentId: 'game' },
    ], { terrainProxy: { cellSize: 8, bounds: { min: [-16, 0, -16], max: [16, 10, 16] }, heights, materials } }));
    const ground = built.scene.getObjectByName('__terrainGround') as THREE.Mesh;
    const colorAttr = ground.geometry.getAttribute('color');
    const seen = new Set<string>();
    for (let i = 0; i < colorAttr.count; i++) {
      seen.add([colorAttr.getX(i), colorAttr.getY(i), colorAttr.getZ(i)].map((v) => v.toFixed(3)).join(','));
    }
    expect(seen.size).toBe(1); // semua rumput, termasuk vertex tepi
  });

  it('sky/fog/shadow centered on offset bundle, shadow frustum capped', () => {
    const instances: BundleInstance[] = [];
    for (let i = 0; i < 40; i++) {
      instances.push(part(`game/p${i}`, `P${i}`,
        [900 + (i % 8) * 10, 10, -110 + Math.floor(i / 8) * 10]));
    }
    // Stray far part must not drag the center away from the village.
    instances.push(part('game/stray', 'Stray', [881, 0, -567]));
    const built = buildScene(mkBundle(instances));
    const sky = built.scene.getObjectByName('__skyGradient') as THREE.Mesh;
    expect(sky).toBeDefined();
    expect(Math.abs(sky.position.x - 935)).toBeLessThan(30);
    expect(Math.abs(sky.position.z - (-90))).toBeLessThan(30);
    const skyRadius = (sky.geometry as THREE.SphereGeometry).parameters.radius;
    expect(skyRadius).toBeGreaterThanOrEqual(800);
    // Village camera is inside the sky sphere.
    expect(sky.position.distanceTo(new THREE.Vector3(921, 12, -99))).toBeLessThan(skyRadius);
    expect(built.scene.userData.skyRadius).toBe(skyRadius);

    let sun: THREE.DirectionalLight | undefined;
    built.scene.traverse((o) => { if (o instanceof THREE.DirectionalLight) sun = o; });
    expect(sun).toBeDefined();
    expect(Math.abs(sun!.target.position.x - sky.position.x)).toBeLessThan(1);
    expect(sun!.shadow.camera.right).toBeLessThanOrEqual(160);
    expect(sun!.shadow.camera.right).toBeGreaterThanOrEqual(70);
    const fog = built.scene.fog as THREE.Fog;
    expect(fog.near).toBeGreaterThanOrEqual(180);
    expect(fog.far).toBeGreaterThan(fog.near);
  });

  it('V12: kuadran median terpisah untuk grup besar + frustumCulled aktif', () => {
    const instances = [part('game/a', 'A', [0, 10, 0]), part('game/b', 'B', [500, 10, 500])];
    for (let i = 0; i < 70; i++) {
      instances.push(part(`game/p${i}`, `P${i}`,
        [i < 35 ? i : 500 + i, 10, i < 35 ? i : 500 + i]));
    }
    const built = buildScene(mkBundle(instances));
    const refA = built.objectsById.get('game/a')!.userData.instancedRef as InstancedRef;
    const refB = built.objectsById.get('game/b')!.userData.instancedRef as InstancedRef;
    expect(refA.mesh).not.toBe(refB.mesh);
    expect(refA.mesh.frustumCulled).toBe(true);
    expect((refA.mesh as THREE.InstancedMesh).boundingSphere).not.toBeNull();
  });

  it('V1: dirty move jauh memperluas boundingSphere chunk', () => {
    const built = buildScene(mkBundle([part('game/a', 'A', [0, 10, 0])]));
    const ref = built.objectsById.get('game/a')!.userData.instancedRef as InstancedRef;
    const before = (ref.mesh as THREE.InstancedMesh).boundingSphere!.radius;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/a', { CFrame: { position: [800, 10, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, ['CFrame']),
    ]);
    expect((ref.mesh as THREE.InstancedMesh).boundingSphere!.radius).toBeGreaterThan(before + 700);
  });

  it('V1: distance culling part kecil >150, histeresis, bentuk utuh saat kembali', () => {
    const small = { Size: { $type: 'Vector3', value: [1, 1, 1] } };
    const built = buildScene(mkBundle([
      part('game/small', 'Small', [200, 10, 0], small),
      part('game/big', 'Big', [200, 10, 10]),
    ]));
    expect(built.report.distanceCullCandidates).toBe(1);
    const cam = new THREE.Vector3(0, 10, 0);
    expect(updateDistanceCulling(built.distanceCullHandles, cam)).toBe(1);
    const handle = built.objectsById.get('game/small')!;
    const ref = handle.userData.instancedRef as InstancedRef;
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).length()).toBe(0);
    // Histeresis: 145 stud masih culled, 100 tampil lagi skala utuh.
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(55, 10, 0))).toBe(1);
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(100, 10, 0))).toBe(0);
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).toArray()).toEqual([1, 1, 1]);
    // Part besar tidak pernah jadi kandidat.
    expect(built.objectsById.get('game/big')!.userData.distanceCullCandidate).toBeUndefined();
  });

  it('V1: dirty move saat culled tetap tersembunyi, tampil di posisi baru', () => {
    const small = { Size: { $type: 'Vector3', value: [1, 1, 1] } };
    const built = buildScene(mkBundle([part('game/s', 'S', [200, 10, 0], small)]));
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(0, 10, 0))).toBe(1);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/s', { CFrame: { position: [210, 12, 5], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, ['CFrame']),
    ]);
    const handle = built.objectsById.get('game/s')!;
    const ref = handle.userData.instancedRef as InstancedRef;
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).length()).toBe(0);
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(200, 10, 0))).toBe(0);
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([210, 12, 5]);
  });

  it('V1 fix Dot PR#27 P1: destroy saat ter-cull, slot lama tetap skala nol saat kamera dekat', () => {
    const small = { Size: { $type: 'Vector3', value: [1, 1, 1] } };
    const built = buildScene(mkBundle([part('game/s', 'S', [200, 10, 0], small)]));
    const handle = built.objectsById.get('game/s')!;
    const ref = handle.userData.instancedRef as InstancedRef;
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(0, 10, 0))).toBe(1);
    applyDirtyToScene(built.scene, built.objectsById, [
      { ...dirty('game/s', {}, ['Destroyed']), destroyed: true },
    ]);
    expect(built.objectsById.has('game/s')).toBe(false);
    expect(handle.userData.instancedRef).toBeUndefined();
    // Kamera mendekat ke posisi lama: slot tidak boleh hidup lagi.
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(200, 10, 0))).toBe(0);
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).length()).toBe(0);
  });

  it('V1 fix Dot PR#27 P1: promosi saat ter-cull, slot lama tetap skala nol saat kamera dekat', () => {
    const small = { Size: { $type: 'Vector3', value: [1, 1, 1] } };
    const built = buildScene(mkBundle([part('game/s', 'S', [200, 10, 0], small)]));
    const handle = built.objectsById.get('game/s')!;
    const ref = handle.userData.instancedRef as InstancedRef;
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(0, 10, 0))).toBe(1);
    // Transparency berubah -> promosi jadi Mesh individu.
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/s', { Transparency: 0.5 }, ['Transparency']),
    ]);
    const promoted = built.objectsById.get('game/s')!;
    expect(promoted).not.toBe(handle);
    expect(promoted.parent).toBe(built.scene);
    expect(handle.userData.instancedRef).toBeUndefined();
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(200, 10, 0))).toBe(0);
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).length()).toBe(0);
  });

  it('V1 fix Dot PR#27 P2: kamera diam, part pindah 200 -> 10 tampil lagi tanpa cek kamera', () => {
    const small = { Size: { $type: 'Vector3', value: [1, 1, 1] } };
    const built = buildScene(mkBundle([part('game/s', 'S', [200, 10, 0], small)]));
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(0, 10, 0))).toBe(1);
    // Kamera tidak bergerak: tidak ada updateDistanceCulling lagi,
    // dirty CFrame sendiri yang mengevaluasi ulang.
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/s', { CFrame: { position: [10, 10, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, ['CFrame']),
    ]);
    const handle = built.objectsById.get('game/s')!;
    expect(handle.userData.distanceCulled).toBe(false);
    const ref = handle.userData.instancedRef as InstancedRef;
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray()).toEqual([10, 10, 0]);
    expect(new THREE.Vector3().setFromMatrixScale(m).toArray()).toEqual([1, 1, 1]);
  });

  it('V1 fix Dot PR#27 P2: part kecil membesar >= 2 stud keluar kandidat dan tampil', () => {
    const small = { Size: { $type: 'Vector3', value: [1, 1, 1] } };
    const built = buildScene(mkBundle([part('game/s', 'S', [200, 10, 0], small)]));
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(0, 10, 0))).toBe(1);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/s', { Size: [4, 4, 4] }, ['Size']),
    ]);
    const handle = built.objectsById.get('game/s')!;
    expect(handle.userData.distanceCullCandidate).toBeUndefined();
    expect(handle.userData.distanceCulled).toBe(false);
    const ref = handle.userData.instancedRef as InstancedRef;
    const m = new THREE.Matrix4();
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).toArray()).toEqual([4, 4, 4]);
    // Kamera jauh pun tidak men-cull lagi: bukan part kecil.
    expect(updateDistanceCulling(built.distanceCullHandles, new THREE.Vector3(0, 10, 0))).toBe(0);
    (ref.mesh as THREE.InstancedMesh).getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).toArray()).toEqual([4, 4, 4]);
  });

  it('V1 fix Dot PR#27 P2: wedge besar dirty move, sphere chunk menampung sudut wedge di tepi frustum', () => {
    const big = { Size: { $type: 'Vector3', value: [100, 20, 100] } };
    const built = buildScene(mkBundle([
      part('game/w', 'W', [0, 10, 0], big, 'WedgePart'),
    ]));
    const ref = built.objectsById.get('game/w')!.userData.instancedRef as InstancedRef;
    const sphere = (ref.mesh as THREE.InstancedMesh).boundingSphere!;
    // Sphere awal dari geometri exact-Size menampung sudut wedge.
    expect(sphere.center.distanceTo(new THREE.Vector3(50, 20, 50)))
      .toBeLessThanOrEqual(sphere.radius + 1e-3);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('game/w', { CFrame: { position: [500, 10, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, ['CFrame']),
    ]);
    // Sesudah pindah, sphere harus tetap menampung sudut terjauh
    // wedge (550,20,50) — dulu hanya meluas +1 (shapeScale wedge).
    expect(sphere.center.distanceTo(new THREE.Vector3(550, 20, 50)))
      .toBeLessThanOrEqual(sphere.radius + 1e-3);
    // Tepi frustum: kamera melihat -Z, pusat wedge (x=500) di luar
    // frustum sempit, tepi wedge (x=450) masuk — chunk tidak boleh
    // ter-cull.
    const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 2000);
    cam.position.set(400, 10, 200);
    cam.lookAt(400, 10, 0);
    cam.updateMatrixWorld();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    ref.mesh.updateMatrixWorld();
    expect(frustum.intersectsObject(ref.mesh)).toBe(true);
  });
});

describe('V2 lighting (issue #14)', () => {
  it('shadow frustum tight ±70, follows focus, texel-snapped in light space', async () => {
    const { createLighting, LIGHTING, shadowTexelSize, snapShadowFocus, shadowLightBasis } =
      await import('../src/render/lighting');
    const lighting = createLighting(new THREE.Vector3(921, 14, -99));
    const cam = lighting.sun.shadow.camera;
    expect(cam.right).toBe(LIGHTING.shadowHalf);
    expect(cam.left).toBe(-LIGHTING.shadowHalf);
    expect(LIGHTING.shadowHalf).toBeLessThanOrEqual(70);
    expect(lighting.sun.castShadow).toBe(true);
    expect(lighting.sun.shadow.mapSize.x).toBe(1024);
    const texel = shadowTexelSize();
    const { right, up, back } = shadowLightBasis();
    // Basis = shadow camera lookAt basis: orthonormal, back = sun dir.
    expect(back.dot(LIGHTING.sunDirection)).toBeCloseTo(1, 12);
    expect(right.length()).toBeCloseTo(1, 12);
    expect(up.length()).toBeCloseTo(1, 12);
    expect(Math.abs(right.dot(up))).toBeLessThan(1e-12);
    expect(Math.abs(right.dot(back))).toBeLessThan(1e-12);
    // Fix loop1 Dot PR#29: snap on light right/up, not world XZ.
    // Avatar walks X then Z in a staircase (0.01 stud steps); at
    // every step the snapped focus must sit on the absolute texel
    // grid: u/texel and v/texel integers => UV*1024 integer
    // (half/texel = 512), depth coordinate exact, and the snapped
    // focus only ever jumps by whole texels in u/v.
    const nearInt = (x: number): boolean => Math.abs(x - Math.round(x)) < 1e-6;
    for (const axis of ['x', 'z'] as const) {
      let prev: THREE.Vector3 | null = null;
      for (let i = 0; i <= 200; i++) {
        const focus = new THREE.Vector3(921, 14, -99);
        focus[axis] += i * 0.01;
        const snapped = snapShadowFocus(focus);
        const u = snapped.dot(right) / texel;
        const v = snapped.dot(up) / texel;
        expect(nearInt(u)).toBe(true);
        expect(nearInt(v)).toBe(true);
        expect(nearInt(u + 512)).toBe(true); // UV.x * 1024
        expect(nearInt(v + 512)).toBe(true); // UV.y * 1024
        expect(snapped.dot(back)).toBeCloseTo(focus.dot(back), 9);
        if (prev) {
          const du = (snapped.dot(right) - prev.dot(right)) / texel;
          const dv = (snapped.dot(up) - prev.dot(up)) / texel;
          expect(nearInt(du)).toBe(true);
          expect(nearInt(dv)).toBe(true);
        }
        prev = snapped;
      }
    }
    // Sub-texel move along light-right: frustum does not move in
    // u/v; 0.6 texel: jumps exactly one texel in u, v unchanged.
    const a = snapShadowFocus(new THREE.Vector3(10, 0, 10));
    const b = snapShadowFocus(a.clone().addScaledVector(right, texel * 0.4));
    const c = snapShadowFocus(a.clone().addScaledVector(right, texel * 0.6));
    expect(b.dot(right)).toBeCloseTo(a.dot(right), 9);
    expect(b.dot(up)).toBeCloseTo(a.dot(up), 9);
    expect((c.dot(right) - a.dot(right)) / texel).toBeCloseTo(1, 9);
    expect(c.dot(up)).toBeCloseTo(a.dot(up), 9);
    lighting.follow(new THREE.Vector3(100.03, 5, -50.02));
    expect(nearInt(lighting.sun.target.position.dot(right) / texel)).toBe(true);
    expect(nearInt(lighting.sun.target.position.dot(up) / texel)).toBe(true);
    const dir = lighting.sun.position.clone().sub(lighting.sun.target.position).normalize();
    expect(dir.dot(LIGHTING.sunDirection)).toBeGreaterThan(0.999);
  });

  it('fog final displayed color == sky horizon final, near field unfogged', async () => {
    const { LIGHTING, horizonDisplayColor } = await import('../src/render/lighting');
    const { scene } = buildScene(bundle);
    const fog = scene.fog as THREE.Fog;
    expect(fog).toBeInstanceOf(THREE.Fog);
    expect(fog.near).toBeGreaterThanOrEqual(200);
    expect(fog.far).toBeGreaterThan(fog.near);
    expect(scene.userData.lighting).toBeDefined();
    const sky = scene.getObjectByName('__skyGradient') as THREE.Mesh;
    const mat = sky.material as THREE.ShaderMaterial;
    expect(mat.fragmentShader).toContain('tonemapping_fragment');
    expect(mat.fragmentShader).toContain('colorspace_fragment');
    expect(mat.uniforms.horizon!.value.getHex()).toBe(LIGHTING.skyHorizon);
    // Fix loop1 Dot PR#29: fog_fragment runs AFTER tonemapping in
    // three, and the fog uniform is converted to output sRGB — so
    // displayed fog = sRGB-encode(fog.color), no ACES. The sky
    // horizon displays sRGB-encode(ACES(horizon)). Equality must
    // hold at the FINAL output stage, not at the raw hex (the old
    // fog.color == horizon hex left a seam beyond fogFar).
    const fogDisplayed = fog.color.getRGB(new THREE.Color(), THREE.SRGBColorSpace);
    const horizonDisplayed = horizonDisplayColor();
    for (const ch of ['r', 'g', 'b'] as const) {
      expect(Math.abs(fogDisplayed[ch] - horizonDisplayed[ch]) * 255)
        .toBeLessThanOrEqual(1);
    }
    // Regression guard: pre-tonemapped fog is NOT the raw horizon,
    // and the displayed horizon is visibly not the raw hex either
    // (ACES shifts it), so the old equality really was a seam.
    expect(fog.color.getHex()).not.toBe(LIGHTING.skyHorizon);
    const raw = new THREE.Color(LIGHTING.skyHorizon)
      .getRGB(new THREE.Color(), THREE.SRGBColorSpace);
    const shift = Math.max(
      Math.abs(raw.r - horizonDisplayed.r),
      Math.abs(raw.g - horizonDisplayed.g),
      Math.abs(raw.b - horizonDisplayed.b),
    ) * 255;
    expect(shift).toBeGreaterThan(4);
  });
});


describe('V3 geometry scene', () => {
  const inst = (id: string, className: string, x: number): BundleInstance => ({
    id, className, name: id, parentId: 'ws',
    properties: {
      Size: { $type: 'Vector3', value: [2, 4, 2] },
      CFrame: { $type: 'CFrame', value: { position: [x, 2, 0], rotation: [1,0,0,0,1,0,0,0,1] } },
      Color: { $type: 'Color3', value: [1, 0, 0] },
    },
  } as unknown as BundleInstance);
  const mk = (instances: BundleInstance[], assets: PlaytestBundle['assets'] = []): PlaytestBundle => ({
    schemaVersion: 1, meta: { gameName: 'V3', exportedAt: 'x', exporterVersion: 'x' },
    instances: [{ id: 'ws', className: 'Workspace', name: 'Workspace', parentId: null, properties: {} } as BundleInstance, ...instances],
    assets, scripts: [], warnings: [],
  } as unknown as PlaytestBundle);

  it('TrussPart rendered, Union CSG placeholder + csg-fallback warning', async () => {
    const built = buildScene(mk([inst('t','TrussPart',0), inst('u','UnionOperation',4), inst('c','CornerWedgePart',8)]));
    await built.ready; const r = built.report;
    expect(r.byClass.TrussPart).toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
    expect(r.byClass.UnionOperation).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    expect(r.byClass.CornerWedgePart!.rendered).toBe(1);
    expect(r.shapesUsed).toContain('Truss');
    expect(r.shapesUsed).toContain('UnionOperation(placeholder)');
    expect(r.warnings.map(w=>w.code)).toContain('csg-fallback');
  });

  it('local mesh over triangle budget -> placeholder + warning', async () => {
    const meshInst = inst('m','MeshPart',0);
    (meshInst.properties as Record<string, unknown>).MeshId = 'rbxassetid://1';
    const big = new THREE.Mesh(new THREE.SphereGeometry(1, 400, 200));
    expect(triangleCount(big)).toBeGreaterThan(MESH_TRIANGLE_BUDGET);
    const built = buildScene(mk([meshInst],[{ assetId: 'rbxassetid://1', placeholder: false, localPath: 'big.glb' }]),
      { loadMeshObject: async () => big });
    await built.ready;
    expect(built.report.fallback).toBe(1);
    expect(built.report.localMeshesLoaded).toBe(0);
    expect(built.report.warnings.map(w=>w.code)).toContain('mesh-over-budget');
  });

  it('GLB InstancedMesh budget counts active instances (Dot PR#30 P1)', async () => {
    const meshInst = inst('m','MeshPart',0);
    (meshInst.properties as Record<string, unknown>).MeshId = 'rbxassetid://1';
    // EXT_mesh_gpu_instancing: 5.000 kubus x 12 segitiga = 60.000
    // segitiga tergambar, bukan 12 segitiga geometri dasar.
    const instanced = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 5_000);
    expect(triangleCount(instanced)).toBe(60_000);
    const built = buildScene(mk([meshInst],[{ assetId: 'rbxassetid://1', placeholder: false, localPath: 'instanced.glb' }]),
      { loadMeshObject: async () => instanced });
    await built.ready;
    expect(built.report.fallback).toBe(1);
    expect(built.report.localMeshesLoaded).toBe(0);
    expect(built.report.localMeshTriangles).toBe(0);
    expect(built.report.warnings.map(w=>w.code)).toContain('mesh-over-budget');
  });
});

describe('V3 mesh cache', () => {
  it('same URL loaded once, clones independent', async () => {
    clearMeshCache(); let calls = 0;
    const loader = async () => { calls++; return new THREE.Mesh(new THREE.BoxGeometry(1,1,1)); };
    const a = await loadMeshCached('x.glb', loader);
    const b = await loadMeshCached('x.glb', loader);
    expect(calls).toBe(1); expect(a).not.toBe(b);
    a.position.x = 9; expect(b.position.x).toBe(0);
  });

  it('over-budget asset cached as lightweight rejection, heavy object released (Dot PR#30 P2)', async () => {
    clearMeshCache(); let calls = 0;
    const loader = async () => {
      calls++;
      return new THREE.InstancedMesh(
        new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 5_000);
    };
    await expect(loadMeshCached('big-instanced.glb', loader)).rejects.toThrow(/60000/);
    // Penolakan ringan: URL sama ditolak lagi tanpa load ulang
    // (objek berat tidak disimpan di cache global).
    await expect(loadMeshCached('big-instanced.glb', loader)).rejects.toThrow(/60000/);
    expect(calls).toBe(1);
  });
});
