#!/usr/bin/env node
/** Fixture slice13 (ADR-0050): MeshPart OBJ/GLB lokal, SpecialMesh
 * FileMesh + primitif, Block/CylinderMesh, placeholder. Aset di
 * test/fixtures/assets-local (star.obj, tri.glb, wedge.gltf,
 * decal-checker.png). Jalankan:
 * node tools/fixtures/make-meshpart-local-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({ $type: 'Enum', value: { enum: enumName, name } });
const cf = (position) => ({ $type: 'CFrame', value: { position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } });
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
function add(parentId, key, className, name, properties) {
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({ id, className, name, parentId, ...(properties && { properties }) });
  return id;
}
const world = 'game/workspace';
add(null, 'game', 'DataModel', 'DataModel');
add('game', 'workspace', 'Workspace', 'Workspace');
add('game', 'lighting', 'Lighting', 'Lighting', {
  ClockTime: 12, Brightness: 2, Ambient: color([0.35, 0.35, 0.38]),
  OutdoorAmbient: color([0.35, 0.35, 0.38]),
  EnvironmentDiffuseScale: 0, EnvironmentSpecularScale: 0, GlobalShadows: false,
});
function part(key, name, position, size, tint, className = 'Part', extra = {}) {
  return add(world, key, className, name, {
    Anchored: true, CFrame: cf(position), Size: vector(size),
    Color: color(tint), Material: enumItem('Material', 'SmoothPlastic'), ...extra,
  });
}
part('floor', 'Lantai', [0, -0.4, 0], [44, 0.8, 30], c255(26, 28, 38));
part('back', 'Dinding Belakang', [0, 7, -10], [44, 14, 0.6], c255(20, 23, 33));
// MeshPart OBJ oranye.
part('star', 'StarMeshPart', [-13, 5, -2], [5, 5, 1.4], c255(255, 140, 0), 'MeshPart',
  { MeshId: 'rbxassetid://fixture-star' });
// MeshPart GLB cyan, DoubleSided (tri.glb tanpa UV: tekstur di Sphere).
part('tri', 'TriMeshPart', [-6.5, 5, -2], [4.6, 4.6, 1], c255(0, 210, 255), 'MeshPart', {
  MeshId: 'rbxassetid://fixture-tri',
  DoubleSided: true, RenderFidelity: enumItem('RenderFidelity', 'Precise'),
  CollisionFidelity: enumItem('CollisionFidelity', 'Box'),
});
// Part + SpecialMesh FileMesh glTF magenta, Scale/Offset/VertexColor.
const fileHost = part('file-host', 'FileMeshHost', [0, 4.4, -2], [4, 4, 2], c255(255, 255, 255));
add(fileHost, 'file-mesh', 'SpecialMesh', 'FileMesh', {
  MeshType: enumItem('MeshType', 'FileMesh'), MeshId: 'rbxassetid://fixture-wedge',
  Scale: vector([1.15, 1.15, 1]), Offset: vector([0, 0.7, 0]),
  VertexColor: vector([1, 0.15, 0.9]),
});
// Primitif SpecialMesh hijau + Block/CylinderMesh.
const sphereHost = part('sphere-host', 'SphereHost', [6.5, 5, -2], [4, 4, 4], c255(40, 230, 90));
add(sphereHost, 'sphere', 'SpecialMesh', 'SphereMesh', {
  MeshType: enumItem('MeshType', 'Sphere'), Scale: vector([1, 1, 1]),
  TextureId: 'rbxassetid://fixture-checker',
});
const blockHost = part('block-host', 'BlockHost', [11.5, 3.4, -2], [3.4, 2.6, 3], c255(255, 220, 60));
add(blockHost, 'block', 'BlockMesh', 'BlockMesh', { Scale: vector([1, 1, 1]) });
const cylHost = part('cyl-host', 'CylinderHost', [11.5, 7.6, -2], [3, 3.6, 3], c255(150, 120, 255));
add(cylHost, 'cyl', 'CylinderMesh', 'CylinderMesh', { Scale: vector([1, 1, 1]) });
// Placeholder: MeshId tanpa aset lokal.
part('placeholder', 'PlaceholderMeshPart', [16, 5, -2], [3, 3, 3], c255(170, 170, 180), 'MeshPart',
  { MeshId: 'rbxassetid://fixture-missing' });

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'MeshPartLocalFixture', exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-meshpart-local-fixture.mjs)',
  },
  instances, scripts: [],
  assets: [
    { assetId: 'rbxassetid://fixture-star', kind: 'mesh', placeholder: false, localPath: '/test/fixtures/assets-local/star.obj' },
    { assetId: 'rbxassetid://fixture-tri', kind: 'mesh', placeholder: false, localPath: '/test/fixtures/assets-local/tri.glb' },
    { assetId: 'rbxassetid://fixture-wedge', kind: 'mesh', placeholder: false, localPath: '/test/fixtures/assets-local/wedge.gltf' },
    { assetId: 'rbxassetid://fixture-checker', kind: 'image', placeholder: false, localPath: '/test/fixtures/assets-local/decal-checker.png' },
    { assetId: 'rbxassetid://fixture-missing', kind: 'mesh', placeholder: true },
  ],
  warnings: [],
};
// wedge.gltf: prisma segitiga, buffer tertanam data-URI (tanpa fetch eksternal).
const positions = new Float32Array([
  -1, -1, 0.5, 1, -1, 0.5, 0, 1, 0.5, -1, -1, -0.5, 1, -1, -0.5, 0, 1, -0.5,
]);
const indices = new Uint16Array([0, 1, 2, 4, 3, 5, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0]);
const buffer = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
const gltf = {
  asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 6, type: 'VEC3', min: [-1, -1, -0.5], max: [1, 1, 0.5] },
    { bufferView: 1, byteOffset: 0, componentType: 5123, count: 24, type: 'SCALAR' },
  ],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
    { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength },
  ],
  buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${buffer.toString('base64')}` }],
};
const root = new URL('../../', import.meta.url);
writeFileSync(fileURLToPath(new URL('test/fixtures/assets-local/wedge.gltf', root)),
  `${JSON.stringify(gltf, null, 2)}\n`);
const out = fileURLToPath(new URL('test/fixtures/meshpart-local-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
