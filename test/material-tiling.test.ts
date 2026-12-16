import * as THREE from 'three';
import { expect, it } from 'vitest';
import fixture from './fixtures/material-tiling-bundle.json';
import pixelFixture from './fixtures/material-tiling-pixel-bundle.json';
import { validateBundleSemantics, type PlaytestBundle } from '../src/bundle/validateBundle';
import { type DirtyEntry } from '../src/luau/DataModel';
import { MATERIAL_PROXIES } from '../src/render/materials';
import { applyDirtyToScene, buildScene, disposeScene, type InstancedRef } from '../src/render/scene';
import { cornerWedgeGeometry, wedgeGeometry } from '../src/render/geometry';
import { attachMaterialTiling, materialTiling, MATERIAL_STUDS_PER_TILE, setMaterialTilingSize, tilingModeForShape, tilingUvScale, type TilingMode } from '../src/render/tiling';

const bundle = () => structuredClone(fixture) as PlaytestBundle;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const refOf = (built: ReturnType<typeof buildScene>, id: string) => built.objectsById.get(id)!.userData.instancedRef as InstancedRef;
const slot = (ref: InstancedRef) => Array.from(ref.batch!.attributes.tiling.array.slice(ref.index * 4, ref.index * 4 + 4));
const dirty = (id: string, props: DirtyEntry['props']): DirtyEntry => ({
  id, className: 'Part', name: id, parentId: 'game/workspace', destroyed: false, characterPart: false,
  inWorkspace: true, positionChanged: false, changed: Object.keys(props), gui: false, props,
});

it('skala muka mengikuti stud, dengan minimum satu untuk part kecil', () => {
  expect(tilingUvScale(v(32, 4, 1), 4, v(0, 0, -1), 'box')).toEqual([8, 1]);
  expect(tilingUvScale(v(-32, -4, -1), 4, v(0, 0, -1), 'box')).toEqual([8, 1]);
  expect(tilingUvScale(v(32, 4, 1), 4, v(1, 0, 0), 'box')).toEqual([1, 1]);
  expect(tilingUvScale(v(32, 4, 1), 4, v(0, 1, 0), 'box')).toEqual([8, 1]);
  expect(tilingUvScale(v(2, 2, 2), 4, v(0, 0, 1), 'box')).toEqual([1, 1]);
  expect(tilingUvScale(v(32, 8, 1), 0, v(0, 0, 1), 'box')).toEqual([1, 1]);
  expect(tilingUvScale(v(16, 8, 4), 4, v(0, 1, 0), 'cylinder')).toEqual([Math.PI, 4]);
  expect(tilingUvScale(v(16, 8, 4), 4, v(1, 0, 0), 'cylinder')).toEqual([2, 1]);
  expect(tilingUvScale(v(16, 8, 1), 4, v(0, 0, 1), 'box')).toEqual([4, 2]);
  expect(tilingUvScale(v(24, 1, 24), 6, v(0, 1, 0), 'box')).toEqual([4, 4]);
  expect(tilingUvScale(v(16, 8, 1), 8, v(0, 0, 1), 'box')).toEqual([2, 1]);
});

it('semua pola material punya panjang tile dan fixture valid', () => {
  expect(MATERIAL_STUDS_PER_TILE).toMatchObject({ Wood: 4, Grass: 6, Concrete: 8, Brick: 4, WoodPlanks: 6 });
  for (const [name, proxy] of Object.entries(MATERIAL_PROXIES)) {
    if (proxy.pattern !== 'none') expect(MATERIAL_STUDS_PER_TILE[name], name).toBeGreaterThan(0);
  }
  expect(validateBundleSemantics(bundle())).toEqual([]);
  expect(validateBundleSemantics(structuredClone(pixelFixture) as PlaytestBundle)).toEqual([]);
});

it('slot batch mempertahankan repeat shared dan mengikuti resize, warna, promosi', () => {
  const b = bundle();
  b.instances.find((i) => i.id === 'brick')!.properties!.Size = { $type: 'Vector3', value: [32, 8, 1] };
  b.instances.find((i) => i.id === 'concrete')!.properties!.Size = { $type: 'Vector3', value: [32, 8, 1] };
  const built = buildScene(b);
  const wood = refOf(built, 'wood');
  expect(slot(wood)).toEqual([32, 8, 1, 4]);
  expect(slot(refOf(built, 'brick'))).toEqual([32, 8, 1, 8]);
  expect(slot(refOf(built, 'concrete'))).toEqual([32, 8, 1, 16]);
  expect(slot(refOf(built, 'grass'))).toEqual([24, 1, 24, 18]);
  expect(slot(refOf(built, 'small'))).toEqual([2, 2, 2, 4]);
  const src = (built.objectsById.get('wood') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material;
  const small = (built.objectsById.get('small') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material;
  expect(src.map).toBe(small.map);
  const repeat = src.map!.repeat.toArray();
  expect(wood.batch!.attributes.pattern.getZ(wood.index)).toBe(repeat[0]);
  const patch = (props: DirtyEntry['props']) => applyDirtyToScene(built.scene, built.objectsById, [dirty('wood', props)]);
  patch({ Size: [48, 12, 1] });
  patch({ Color: [0.7, 0.4, 0.2] });
  expect(slot(wood)).toEqual([48, 12, 1, 4]);
  patch({ Transparency: 0.5 });
  const promoted = built.objectsById.get('wood') as THREE.Mesh;
  expect(promoted.userData.instancedRef).toBeUndefined();
  expect(materialTiling(promoted.material as THREE.Material)).toMatchObject({ size: v(48, 12, 1), mode: 'box', studsPerTile: 4 });
  patch({ Size: [64, 16, 2] });
  expect(materialTiling(promoted.material as THREE.Material)?.size).toEqual(v(64, 16, 2));
  expect(src.map!.repeat.toArray()).toEqual(repeat);
  disposeScene(built.scene);
});

it('panjang literal mengalibrasi total repeat pada muka fixture', () => {
  const built = buildScene(bundle());
  for (const [id, normal, expected] of [
    ['brick', v(0, 0, 1), [6, 3]], ['grass', v(0, 1, 0), [4, 4]],
    ['concrete', v(0, 0, 1), [2, 2]], ['wood', v(0, 0, 1), [8, 2]],
  ] as const) {
    const ref = refOf(built, id);
    const [x, y, z, effective] = slot(ref);
    const repeat = ref.batch!.attributes.pattern.getZ(ref.index);
    expect(tilingUvScale(v(x!, y!, z!), effective!, normal, 'box').map((scale) => scale * repeat)).toEqual(expected);
  }
  disposeScene(built.scene);
});

it('merged Ice menggunakan normal template meski CFrame terotasi; resize memperbarui skala', () => {
  const b = bundle();
  const part = b.instances.find((i) => i.id === 'wood')!;
  part.properties!.Material = { $type: 'Enum', value: { name: 'Ice', enum: 'Material' } };
  part.properties!.CFrame = { $type: 'CFrame', value: { position: [0, 4, 0], rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0] } };
  const built = buildScene(b);
  const ref = refOf(built, 'wood');
  const { entry, state } = ref.merged!;
  const attr = state.mesh.geometry.getAttribute('batchTilingScale');
  const i = Array.from({ length: entry.vertexCount }, (_, i) => i).find((i) => Math.abs(entry.templateNormals[i * 3 + 2]!) > 0.9)!;
  const repeat = ref.batch!.attributes.pattern.getZ(ref.index);
  expect(attr.getX(entry.vertexStart + i)).toBeCloseTo(32 / (6 * repeat));
  applyDirtyToScene(built.scene, built.objectsById, [dirty('wood', { Size: [48, 8, 1] })]);
  expect(attr.getX(entry.vertexStart + i)).toBeCloseTo(48 / (6 * repeat));
  disposeScene(built.scene);
});

it('shader batch memakai skala UV pada ketiga atlas tanpa fract dan khusus merged memakai atribut vertex', () => {
  const b = bundle();
  b.instances.find((i) => i.id === 'brick')!.properties!.Transparency = 0.5;
  const built = buildScene(b);
  for (const [id, merged] of [['wood', false], ['brick', true]] as const) {
    const mat = refOf(built, id).batch!.material;
    const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
    mat.onBeforeCompile(shader as Parameters<typeof mat.onBeforeCompile>[0], {} as THREE.WebGLRenderer);
    expect(shader.vertexShader).toContain(merged ? 'vTilingScale = batchTilingScale;' : 'vTilingScale = roplayTilingScale(');
    for (const uv of ['vMapUv', 'vBumpMapUv', 'vEmissiveMapUv']) expect(shader.fragmentShader).toContain(`${uv} * vBatchPattern.z * vTilingScale`);
    expect(shader.fragmentShader).not.toContain('fract(');
  }
  disposeScene(built.scene);
});

it('uniform individu membaca ukuran terbaru sebelum dan sesudah compile', () => {
  const mat = new THREE.MeshStandardMaterial();
  attachMaterialTiling(mat, { size: v(4, 4, 4), studsPerTile: 4, mode: 'cylinder' });
  const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
  setMaterialTilingSize(mat, v(12, 4, 4));
  mat.onBeforeCompile(shader as Parameters<typeof mat.onBeforeCompile>[0], {} as THREE.WebGLRenderer);
  expect(shader.uniforms).toMatchObject({ tilingSize: { value: v(12, 4, 4) }, tilingMode: { value: 3 } });
  setMaterialTilingSize(mat, v(24, 4, 4));
  expect(shader.uniforms).toMatchObject({ tilingSize: { value: v(24, 4, 4) } });
  for (const uv of ['vMapUv', 'vBumpMapUv', 'vEmissiveMapUv']) expect(shader.fragmentShader).toContain(`${uv} * vTilingScale`);
  mat.dispose();
});

it('mesh lokal mempertahankan UV authored tanpa skala tiling tambahan', async () => {
  const b = bundle();
  const part = b.instances.find((i) => i.id === 'wood')!;
  part.className = 'MeshPart'; part.properties!.MeshId = 'local-mesh';
  b.assets.push({ assetId: 'local-mesh', localPath: '/local.glb', placeholder: false });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  const uv = mesh.geometry.getAttribute('uv').array.slice();
  const built = buildScene(b, { loadMeshObject: async () => mesh });
  await built.ready;
  expect(mesh.geometry.getAttribute('uv').array).toEqual(uv);
  expect(materialTiling(mesh.material)).toMatchObject({ studsPerTile: 0, size: v(32, 8, 1) });
  expect(mesh.material.customProgramCacheKey()).toBe('roplay-tiling-v2');
  expect(mesh.material.map).not.toBeNull();
  disposeScene(built.scene);
});

it('decal Standard menerima lighting, fog, bayangan, tanpa mengubah opacity dan ZIndex', () => {
  const day = buildScene(bundle());
  const b = bundle(); b.instances.find((i) => i.className === 'Lighting')!.properties!.ClockTime = 0;
  const night = buildScene(b);
  expect(day.scene.userData.lightingConfig.sunIntensity).toBeGreaterThan(night.scene.userData.lightingConfig.sunIntensity);
  for (const { scene } of [day, night]) {
    const decal = scene.getObjectByName('__decalPlanes')!.children[0] as THREE.Mesh;
    expect(decal.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(decal.material).toMatchObject({ fog: true, toneMapped: true, roughness: 1, metalness: 0, alphaTest: 0.005, opacity: 0.75, depthWrite: false, transparent: true });
    expect(decal).toMatchObject({ receiveShadow: true, castShadow: false, renderOrder: 7 });
    disposeScene(scene);
  }
});

it('wedge tinggi: muka belakang/sisi/lereng memakai ekstensi metrik, bukan proyeksi XZ', () => {
  const size = v(8, 32, 4); // tall wedge Dot PR#64 P2
  expect(tilingModeForShape('Wedge')).toBe('wedge');
  expect(tilingModeForShape('CornerWedge')).toBe('cornerWedge');
  // Belakang +Z: lebar x tinggi (dulu v konstan -> stretch vertikal).
  expect(tilingUvScale(size, 4, v(0, 0, 1), 'wedge')).toEqual([2, 8]);
  // Sisi ±X: kedalaman x tinggi (dulu u konstan).
  expect(tilingUvScale(size, 4, v(1, 0, 0), 'wedge')).toEqual([1, 8]);
  expect(tilingUvScale(size, 4, v(-1, 0, 0), 'wedge')).toEqual([1, 8]);
  // Lereng: lebar x hipotenusa YZ, normal unit maupun exact-Size.
  const slope = v(0, 4, -32).normalize();
  expect(tilingUvScale(size, 4, slope, 'wedge')).toEqual([2, Math.hypot(32, 4) / 4]);
  expect(tilingUvScale(size, 4, v(0, Math.SQRT1_2, -Math.SQRT1_2), 'wedge'))
    .toEqual([2, Math.hypot(32, 4) / 4]);
  // Bawah tetap XZ.
  expect(tilingUvScale(size, 4, v(0, -1, 0), 'wedge')).toEqual([2, 1]);
  // CornerWedge: depan/kanan vertikal + dua lereng hipotenusa.
  expect(tilingUvScale(size, 4, v(0, 0, -1), 'cornerWedge')).toEqual([2, 8]);
  expect(tilingUvScale(size, 4, v(1, 0, 0), 'cornerWedge')).toEqual([1, 8]);
  expect(tilingUvScale(size, 4, v(-32, 4, 0).normalize(), 'cornerWedge'))
    .toEqual([1, Math.hypot(8, 32) / 4]);
  expect(tilingUvScale(size, 4, v(0, 4, 32).normalize(), 'cornerWedge'))
    .toEqual([2, Math.hypot(32, 4) / 4]);
});

it('UV face-local wedge/corner isometrik: panjang tepi UV x ekstensi = panjang tepi 3D', () => {
  const size = v(8, 32, 4);
  for (const [geo, mode] of [
    [wedgeGeometry(size), 'wedge'],
    [cornerWedgeGeometry(size), 'cornerWedge'],
  ] as [THREE.BufferGeometry, TilingMode][]) {
    const pos = geo.getAttribute('position');
    const nor = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const faces = new Map<string, { u: [number, number]; v: [number, number] }>();
    for (let t = 0; t < pos.count; t += 3) {
      const normal = v(nor.getX(t), nor.getY(t), nor.getZ(t));
      const [eu, ev] = tilingUvScale(size, 1, normal, mode);
      const key = normal.toArray().map((n) => n.toFixed(3)).join(',');
      const range = faces.get(key) ?? { u: [1, 0], v: [1, 0] };
      for (let a = 0; a < 3; a++) {
        range.u = [Math.min(range.u[0], uv.getX(t + a)), Math.max(range.u[1], uv.getX(t + a))];
        range.v = [Math.min(range.v[0], uv.getY(t + a)), Math.max(range.v[1], uv.getY(t + a))];
        const b = (a + 1) % 3;
        const edge3d = Math.hypot(
          pos.getX(t + a) - pos.getX(t + b),
          pos.getY(t + a) - pos.getY(t + b),
          pos.getZ(t + a) - pos.getZ(t + b));
        const edgeUv = Math.hypot(
          (uv.getX(t + a) - uv.getX(t + b)) * eu,
          (uv.getY(t + a) - uv.getY(t + b)) * ev);
        expect(edgeUv, `${mode} face ${key}`).toBeCloseTo(edge3d, 5);
      }
      faces.set(key, range);
    }
    // Tidak ada muka yang runtuh pada sumbu UV mana pun.
    for (const [key, range] of faces) {
      expect(range.u[1] - range.u[0], `${mode} ${key} u`).toBeGreaterThan(0.9);
      expect(range.v[1] - range.v[0], `${mode} ${key} v`).toBeGreaterThan(0.9);
    }
    geo.dispose();
  }
});

it('wedge tinggi utuh di jalur opaque, merged transparan, dan promosi; merged tanpa vec4 tiling', () => {
  const b = bundle();
  const wedge = (id: string, x: number, transparency?: number) => ({
    id, name: id, className: 'Part', parentId: 'game/workspace',
    properties: {
      Shape: { $type: 'Enum', value: { enum: 'PartType', name: 'Wedge' } },
      Size: { $type: 'Vector3', value: [8, 32, 4] },
      Material: { $type: 'Enum', value: { enum: 'Material', name: 'Brick' } },
      CFrame: { $type: 'CFrame', value: { position: [x, 16, 20], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      Anchored: true,
      ...(transparency === undefined ? {} : { Transparency: transparency }),
    },
  });
  b.instances.push(wedge('tall-wedge', 0) as never, wedge('glass-wedge', 16, 0.5) as never);
  const built = buildScene(b);
  // Opaque instanced: mode wedge (1) terkemas di slot vec4.
  const opaque = refOf(built, 'tall-wedge');
  expect(opaque.tilingMode).toBe('wedge');
  expect(slot(opaque).slice(0, 3)).toEqual([8, 32, 4]);
  expect(slot(opaque)[3]! - 100).toBeGreaterThan(0); // spt efektif Brick
  expect(Math.floor(slot(opaque)[3]! / 100)).toBe(1);
  // Merged transparan: hanya batchTilingScale vec2, tanpa vec4
  // per-vertex yang tidak dibaca shader (Dot PR#64 P3).
  const merged = refOf(built, 'glass-wedge');
  const { entry, state } = merged.merged!;
  expect(state.mesh.geometry.getAttribute('instanceBatchTiling')).toBeUndefined();
  const scaleAttr = state.mesh.geometry.getAttribute('batchTilingScale');
  expect(scaleAttr.itemSize).toBe(2);
  const spt = slot(merged)[3]! - 100;
  const seen = new Map<string, [number, number]>();
  for (let i = 0; i < entry.vertexCount; i++) {
    const n = v(entry.templateNormals[i * 3]!, entry.templateNormals[i * 3 + 1]!, entry.templateNormals[i * 3 + 2]!);
    seen.set(n.toArray().map((c) => c.toFixed(2)).join(','),
      [scaleAttr.getX(entry.vertexStart + i), scaleAttr.getY(entry.vertexStart + i)]);
    const expected = tilingUvScale(v(8, 32, 4), spt, n, 'wedge');
    expect(scaleAttr.getX(entry.vertexStart + i)).toBeCloseTo(expected[0], 6);
    expect(scaleAttr.getY(entry.vertexStart + i)).toBeCloseTo(expected[1], 6);
  }
  // Belakang dan sisi benar-benar membawa repeat vertikal 32/spt.
  expect(seen.get('0.00,0.00,1.00')![1]).toBeCloseTo(32 / spt);
  expect(seen.get('1.00,0.00,0.00')![1]).toBeCloseTo(32 / spt);
  // Promosi opaque -> mesh individu mempertahankan mode wedge.
  applyDirtyToScene(built.scene, built.objectsById, [dirty('tall-wedge', { Transparency: 0.5 })]);
  const promoted = built.objectsById.get('tall-wedge') as THREE.Mesh;
  expect(promoted.userData.instancedRef).toBeUndefined();
  expect(materialTiling(promoted.material as THREE.Material))
    .toMatchObject({ size: v(8, 32, 4), mode: 'wedge' });
  const uv = promoted.geometry.getAttribute('uv');
  const nor = promoted.geometry.getAttribute('normal');
  const backVs = Array.from({ length: uv.count }, (_, i) => i)
    .filter((i) => nor.getZ(i) > 0.9).map((i) => uv.getY(i));
  expect(Math.min(...backVs)).toBe(0);
  expect(Math.max(...backVs)).toBe(1);
  disposeScene(built.scene);
});
