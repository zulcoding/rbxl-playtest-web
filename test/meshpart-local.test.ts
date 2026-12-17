import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import { collidersFromBundle } from '../src/character/aabb';
import { CharacterController } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  applyDirtyToScene, applyShadowTier, buildScene, disposeScene, type BuildOptions,
} from '../src/render/scene';
import { triangleCount } from '../src/render/geometry';
import {
  LocalMeshCache, MeshOverBudgetError, releaseMeshObject,
} from '../src/render/localMeshLoader';
import { MESH_ADMISSION_TRIANGLE_LIMIT, type LocalMeshes } from '../src/render/mesh';
import { StudioEditModel } from '../src/studio/editModel';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import meshFixture from './fixtures/meshpart-local-bundle.json';

type XYZ = [number, number, number];
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const WS = 'ws';
const node = (id: string, className: string, parentId: string | null,
  properties?: BundleInstance['properties']): BundleInstance => ({
  id, name: id, className, parentId, ...(properties ? { properties } : {}),
});
const v3 = (value: XYZ) => ({ $type: 'Vector3', value });
const en = (enumName: string, name: string) => ({ $type: 'Enum', value: { enum: enumName, name } });
const partProps = (position: XYZ, size: XYZ, extra: Record<string, unknown> = {}) => ({
  CFrame: { $type: 'CFrame', value: { position, rotation: IDENTITY } },
  Size: v3(size), Color: { $type: 'Color3', value: [1, 0.5, 0] }, ...extra,
});
const bundle = (...instances: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1,
  meta: { gameName: 'Mesh', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
  instances: [node('game', 'DataModel', null), node(WS, 'Workspace', 'game'),
    node('storage', 'ServerStorage', 'game'), ...instances],
  scripts: [], assets: [],
} as unknown as PlaytestBundle);
const dirty = (id: string, className: string, parentId: string | null,
  props: DirtyEntry['props'], changed: string[], destroyed = false): DirtyEntry => ({
  id, name: id, className, parentId, props, changed, destroyed,
  characterPart: false, gui: false, inWorkspace: !destroyed,
  positionChanged: changed.includes('CFrame'),
});
const boxLoader = async () => new THREE.Mesh(
  new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
const scenes: THREE.Scene[] = [];
function build(input: PlaytestBundle, options?: BuildOptions) {
  const built = buildScene(input, {
    loadMeshObject: boxLoader, loadDecalImage: async () => new THREE.Texture(), ...options,
  });
  scenes.push(built.scene);
  return { ...built,
    apply: (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries),
    meshes: built.scene.userData.localMeshes as LocalMeshes };
}
afterEach(() => { for (const scene of scenes.splice(0)) disposeScene(scene); });
const rootOf = (scene: THREE.Scene, id: string) => scene.getObjectByName(`__mesh:${id}`);
const meshChildren = (root: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => { if (o instanceof THREE.Mesh) out.push(o); });
  return out;
};

describe('MeshPart + SpecialMesh lokal (ADR-0050)', () => {
  it('fixture: accounting OBJ/GLB/FileMesh/primitif/placeholder tepat sekali', async () => {
    const input = structuredClone(meshFixture) as unknown as PlaytestBundle;
    const urls: string[] = [];
    const built = build(input, {
      loadMeshObject: async (url) => { urls.push(url); return boxLoader(); },
    });
    await built.ready;
    const r = built.report;
    expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);
    expect(r.byClass.MeshPart).toEqual({ rendered: 2, fallback: 1, nonRendered: 0 });
    expect(r.byClass.SpecialMesh).toEqual({ rendered: 2, fallback: 0, nonRendered: 0 });
    expect(r.byClass.BlockMesh).toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
    expect(r.byClass.CylinderMesh).toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
    expect(r.localMeshesLoaded).toBe(3);
    expect(r.localMeshTriangles).toBe(36);
    expect(r.shapesUsed).toEqual(expect.arrayContaining([
      'MeshPart(local)', 'MeshPart(placeholder)', 'SpecialMesh(FileMesh)',
      'SpecialMesh(Sphere)', 'BlockMesh', 'CylinderMesh',
    ]));
    expect(urls.sort()).toEqual([
      '/test/fixtures/assets-local/star.obj',
      '/test/fixtures/assets-local/tri.glb',
      '/test/fixtures/assets-local/wedge.gltf',
    ]);
    expect(r.warnings.map((w) => w.code)).toContain('mesh-placeholder');
    expect(built.meshes.stats()).toEqual({
      localMeshesLoaded: 3, localMeshTriangles: 36, placeholders: 1, primitives: 3,
    });
  });

  it('aset fixture nyata ter-parse: OBJ, GLB, glTF tertanam', async () => {
    const dir = join(process.cwd(), 'test/fixtures/assets-local');
    const obj = new OBJLoader().parse(new TextDecoder().decode(readFileSync(join(dir, 'star.obj'))));
    expect(triangleCount(obj)).toBeGreaterThan(10);
    const parseGltf = (data: ArrayBuffer | string) =>
      (new GLTFLoader() as unknown as {
        parseAsync(d: ArrayBuffer | string, p: string): Promise<{ scene: THREE.Object3D }>;
      }).parseAsync(data, '');
    const glb = await parseGltf(
      Uint8Array.from(readFileSync(join(dir, 'tri.glb'))).buffer);
    expect(triangleCount(glb.scene)).toBe(1);
    // GLTFLoader memakai ProgressEvent browser untuk data-URI.
    (globalThis as Record<string, unknown>).ProgressEvent ??= class extends Event {};
    const gltf = await parseGltf(new TextDecoder().decode(readFileSync(join(dir, 'wedge.gltf'))));
    expect(triangleCount(gltf.scene)).toBe(8);
  });

  it('primitif: Scale/Offset/VertexColor, duplikat, parent invalid, luar Workspace', () => {
    const host = node('host', 'Part', WS, partProps([0, 5, 0], [4, 2, 2]));
    const built = build(bundle(
      host,
      node('sphere', 'SpecialMesh', 'host', {
        MeshType: en('MeshType', 'Sphere'), Scale: v3([2, 1, 1]),
        Offset: v3([0, 3, 0]), VertexColor: v3([0, 1, 0]),
      }),
      node('dupe', 'BlockMesh', 'host', {}),
      node('orphan', 'SpecialMesh', 'storage', { MeshType: en('MeshType', 'Brick') }),
      node('stored', 'Part', 'storage', partProps([9, 5, 0], [2, 2, 2])),
      node('stored-mesh', 'SpecialMesh', 'stored', { MeshType: en('MeshType', 'Brick') }),
    ));
    const root = rootOf(built.scene, 'host')!;
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(8, 5); // Size 4 x Scale 2
    expect(size.y).toBeCloseTo(2, 5);
    expect(box.getCenter(new THREE.Vector3()).y).toBeCloseTo(8, 5); // 5 + Offset 3
    const mat = meshChildren(root)[0]!.material as THREE.MeshStandardMaterial;
    expect(mat.color.r).toBe(0); expect(mat.color.g).toBeGreaterThan(0); // VertexColor
    const codes = built.report.warnings.map((w) => w.code);
    expect(codes).toContain('mesh-duplicate');
    expect(codes).toContain('mesh-invalid-parent');
    expect(codes).toContain('mesh-outside-workspace');
    expect(built.report.byClass.SpecialMesh)
      .toEqual({ rendered: 1, fallback: 0, nonRendered: 2 });
    expect(built.report.byClass.BlockMesh)
      .toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
  });

  it('dirty MeshId: swap generasi, hasil basi dibuang, Size refit tanpa reload', async () => {
    const input = bundle(node('mp', 'MeshPart', WS, partProps([0, 5, 0], [4, 4, 4],
      { MeshId: 'rbxassetid://a', DoubleSided: true })));
    input.assets = [
      { assetId: 'rbxassetid://a', kind: 'mesh', placeholder: false, localPath: 'a.obj' },
      { assetId: 'rbxassetid://b', kind: 'mesh', placeholder: false, localPath: 'b.glb' },
    ];
    const resolvers: ((o: THREE.Object3D) => void)[] = [];
    let loads = 0;
    const built = build(input, {
      loadMeshObject: () => { loads++; return new Promise((r) => resolvers.push(r)); },
    });
    await Promise.resolve();
    built.apply(dirty('mp', 'MeshPart', WS,
      { Mesh: { MeshId: 'rbxassetid://b' } }, ['MeshId']));
    await Promise.resolve();
    expect(loads).toBe(2);
    const stale = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial());
    const staleGeo = viSpy(stale.geometry);
    resolvers[0]!(stale);
    await flush();
    expect(stale.parent).toBeNull();
    expect(staleGeo()).toBe(1);
    const fresh = await boxLoader();
    resolvers[1]!(fresh);
    await built.ready;
    await flush();
    expect(built.report.localMeshesLoaded).toBe(1);
    expect(rootOf(built.scene, 'mp')!.getObjectById(fresh.id)).toBe(fresh);
    const mat = (fresh as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(mat.side).toBe(THREE.DoubleSide);
    built.apply(dirty('mp', 'MeshPart', WS, { Size: [8, 2, 4] }, ['Size']));
    expect(loads).toBe(2); // refit, bukan reload
    const size = new THREE.Box3().setFromObject(rootOf(built.scene, 'mp')!)
      .getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(2, 5); // uniform min(8,2,4)/2 * 2
    expect(size.y).toBeCloseTo(2, 5);
  });

  it('tier: budget per mesh + cap total, naik/turun tier tanpa reload', async () => {
    const big = () => {
      const geo = new THREE.BufferGeometry();
      const tris = 20_000;
      geo.setAttribute('position', new THREE.Float32BufferAttribute(
        new Float32Array(tris * 9).map((_, i) => (i % 3) * 0.5), 3));
      return new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    };
    const input = bundle(node('mp', 'MeshPart', WS, partProps([0, 5, 0], [4, 4, 4],
      { MeshId: 'rbxassetid://a' })));
    input.assets = [{ assetId: 'rbxassetid://a', kind: 'mesh', placeholder: false, localPath: 'a.obj' }];
    let loads = 0;
    const built = build(input, {
      qualityTier: 'low',
      loadMeshObject: async () => { loads++; return big(); },
    });
    await built.ready;
    expect(built.report.byClass.MeshPart).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    expect(built.report.warnings.map((w) => w.code)).toContain('mesh-over-budget');
    applyShadowTier(built.scene, 'standard');
    expect(built.report.byClass.MeshPart).toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
    expect(built.report.localMeshTriangles).toBe(20_000);
    applyShadowTier(built.scene, 'low');
    expect(built.report.byClass.MeshPart).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    expect(loads).toBe(1);

  });

  it('boundary desktop 105k: Automatic over-budget, Precise rendered tanpa reload (Dot PR#80 P2)', async () => {
    const sized = (tris: number) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(
        new Float32Array(tris * 9).map((_, i) => (i % 3) * 0.5), 3));
      return new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    };
    // Admission = budget efektif terbesar (desktop Precise 100k x 1,25),
    // bukan budget Automatic desktop: cache menahan 105k dan 125k,
    // menolak 125.001 sebagai penolakan ringan tanpa load ulang.
    expect(MESH_ADMISSION_TRIANGLE_LIMIT).toBe(125_000);
    const cache = new LocalMeshCache(MESH_ADMISSION_TRIANGLE_LIMIT);
    const admitted = await cache.load('a.obj', async () => sized(105_000));
    expect(triangleCount(admitted)).toBe(105_000);
    releaseMeshObject(admitted);
    const atLimit = await cache.load('b.obj', async () => sized(125_000));
    expect(triangleCount(atLimit)).toBe(125_000);
    releaseMeshObject(atLimit);
    let overLoads = 0;
    await expect(cache.load('c.obj', async () => { overLoads++; return sized(125_001); }))
      .rejects.toBeInstanceOf(MeshOverBudgetError);
    await expect(cache.load('c.obj', async () => { overLoads++; return sized(1); }))
      .rejects.toBeInstanceOf(MeshOverBudgetError);
    expect(overLoads).toBe(1);
    cache.clear();

    const input = bundle(node('mp', 'MeshPart', WS, partProps([0, 5, 0], [4, 4, 4],
      { MeshId: 'rbxassetid://a', RenderFidelity: en('RenderFidelity', 'Automatic') })));
    input.assets = [{ assetId: 'rbxassetid://a', kind: 'mesh', placeholder: false, localPath: 'a.obj' }];
    let loads = 0;
    const built = build(input, {
      qualityTier: 'desktop',
      loadMeshObject: async () => { loads++; return sized(105_000); },
    });
    await built.ready;
    // Automatic desktop = 100k: 105k placeholder, tetapi objek ditahan.
    expect(built.report.byClass.MeshPart).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    expect(built.report.warnings.map((w) => w.code)).toContain('mesh-over-budget');
    expect(built.report.localMeshTriangles).toBe(0);
    built.apply(dirty('mp', 'MeshPart', WS,
      { Mesh: { RenderFidelity: 'Precise' } }, ['RenderFidelity']));
    // Precise desktop = 125k: mesh yang sama kini rendered, tanpa reload.
    expect(built.report.byClass.MeshPart).toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
    expect(built.report.warnings.map((w) => w.code)).not.toContain('mesh-over-budget');
    expect(built.report.localMeshTriangles).toBe(105_000);
    built.apply(dirty('mp', 'MeshPart', WS,
      { Mesh: { RenderFidelity: 'Automatic' } }, ['RenderFidelity']));
    expect(built.report.byClass.MeshPart).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    expect(loads).toBe(1);
    // Jalur produksi tanpa hook loader: fetch OBJ 105k -> cache per
    // scene asli -> Precise desktop rendered (wiring plafon cache).
    const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\n' + 'f 1 2 3\n'.repeat(105_000);
    let fetches = 0;
    vi.stubGlobal('location', { href: 'http://localhost/' });
    vi.stubGlobal('fetch', async () => {
      fetches++;
      return { ok: true, status: 200, text: async () => obj } as Response;
    });
    try {
      const prodInput = structuredClone(input);
      prodInput.instances.find((n) => n.id === 'mp')!.properties!.RenderFidelity =
        en('RenderFidelity', 'Precise');
      const prod = buildScene(prodInput, {
        qualityTier: 'desktop', loadDecalImage: async () => new THREE.Texture(),
      });
      scenes.push(prod.scene);
      await prod.ready;
      expect(fetches).toBe(1);
      expect(prod.report.byClass.MeshPart).toEqual({ rendered: 1, fallback: 0, nonRendered: 0 });
      expect(prod.report.localMeshTriangles).toBe(105_000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('manifest: path cloud/traversal/ekstensi salah ditolak validator + placeholder renderer', async () => {
    const input = bundle(node('mp', 'MeshPart', WS, partProps([0, 5, 0], [4, 4, 4],
      { MeshId: 'rbxassetid://a' })));
    for (const localPath of ['https://example.com/a.obj', '//example.com/a.obj',
      '../a.obj', 'a.mesh', 'a.obj?x=1', 'a\\b.obj']) {
      input.assets = [{ assetId: 'rbxassetid://a', kind: 'mesh', placeholder: false, localPath }];
      expect(validateBundleSemantics(input).join()).toContain('forbidden localPath');
      const built = build(structuredClone(input));
      await built.ready;
      expect(built.report.byClass.MeshPart).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    }
    input.assets = [{ assetId: 'rbxassetid://a', kind: 'mesh', placeholder: false, localPath: 'assets/a.gltf' }];
    expect(validateBundleSemantics(input)).toEqual([]);
  });

  it('collision: Size box MeshPart; Scale/Offset SpecialMesh visual saja', () => {
    const input = bundle(
      node('mp', 'MeshPart', WS, partProps([0, 5, 0], [4, 2, 6],
        { CollisionFidelity: en('CollisionFidelity', 'PreciseConvexDecomposition') })),
      node('host', 'Part', WS, partProps([10, 5, 0], [2, 2, 2])),
      node('sm', 'SpecialMesh', 'host', {
        MeshType: en('MeshType', 'Wedge'), Scale: v3([5, 5, 5]), Offset: v3([0, 9, 0]),
      }),
    );
    const { colliders } = collidersFromBundle(input);
    const mp = colliders.find((c) => c.instanceId === 'mp')!;
    expect(mp.box.max.x - mp.box.min.x).toBeCloseTo(4, 6);
    expect(mp.box.max.z - mp.box.min.z).toBeCloseTo(6, 6);
    const host = colliders.find((c) => c.instanceId === 'host')!;
    expect(host.box.max.y).toBeCloseTo(6, 6); // bukan 5+9+5
    expect(host.wedge).toBeUndefined();
  });

  it('Studio: buat MeshPart/SpecialMesh/BlockMesh/CylinderMesh', () => {
    const model = new StudioEditModel(bundle(node('p', 'Part', WS, partProps([0, 0, 0], [2, 2, 2]))));
    for (const className of ['MeshPart', 'SpecialMesh', 'BlockMesh', 'CylinderMesh']) {
      const id = model.createInstance(className, className === 'MeshPart' ? WS : 'p');
      expect(model.byId(id)!.className).toBe(className);
      expect(Object.keys(model.byId(id)!.properties ?? {}).length).toBeGreaterThan(0);
    }
  });
});

function viSpy(geometry: THREE.BufferGeometry) {
  let calls = 0;
  geometry.addEventListener('dispose', () => { calls++; });
  return () => calls;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

it('Luau Instance.new/Clone mesh → WorldBridge → renderer, destroy ancestor', async () => {
  const input = bundle(node('base', 'Part', WS, partProps([0, 0, 0], [8, 1, 8])));
  const built = build(input);
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(input, {
    onOutput: (entry) => { if (entry.level === 'error') output.push(entry.message); },
  });
  const sink = { applyWorldDirty: (entries: readonly DirtyEntry[]) => built.apply(...entries) };
  const bridge = new WorldBridge(
    contexts, sink as WorldBridge['renderer'], new CharacterController(input));
  try {
    await bridge.syncInitial();
    await contexts.server.run(`
      local mp = Instance.new("MeshPart", workspace)
      mp.Name = "RuntimeMesh"
      assert(mp.Size == Vector3.new(4, 1.2, 2) and mp.TextureID == "")
      assert(mp.DoubleSided == false)
      assert(mp.CollisionFidelity == Enum.CollisionFidelity.Default)
      assert(mp.RenderFidelity == Enum.RenderFidelity.Automatic)
      mp.Anchored = true
      mp.CFrame = CFrame.new(0, 5, 0)
      local host = Instance.new("Part", workspace)
      host.Name = "Host"
      host.Anchored = true
      host.CFrame = CFrame.new(6, 5, 0)
      host.Size = Vector3.new(3, 3, 3)
      local sm = Instance.new("SpecialMesh", host)
      assert(sm.MeshType == Enum.MeshType.Head and sm:IsA("DataModelMesh"))
      sm.MeshType = Enum.MeshType.Sphere
      sm.Scale = Vector3.new(1.5, 1, 1)
      local block = Instance.new("BlockMesh", workspace)
      assert(block:IsA("BevelMesh") and block.Bevel == 0)
      block.Parent = nil
      local clone = host:Clone()
      clone.Name = "HostClone"
      clone.CFrame = CFrame.new(-6, 5, 0)
      clone.Parent = workspace
    `, 'mesh-create');
    await contexts.syncReplication();
    await bridge.flushDirty();
    await built.ready;
    expect(built.meshes.stats().primitives).toBe(2); // host + clone sphere
    expect(built.meshes.stats().placeholders).toBe(1); // MeshPart tanpa MeshId
    await contexts.server.run(`workspace.Host:Destroy()`, 'mesh-destroy');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(built.meshes.stats().primitives).toBe(1);
    expect(output).toEqual([]);
  } finally {
    contexts.destroy();
  }
});

const rojoPath = process.env.ROJO_PATH ?? join(homedir(), 'workspace/tools/rojo-lune/rojo');
const lunePath = process.env.LUNE_PATH ?? join(homedir(), 'workspace/tools/rojo-lune/lune');
it.skipIf(!existsSync(rojoPath) || !existsSync(lunePath))(
  'save-back Rojo+Lune round-trip fixture mesh', async () => {
    const input = structuredClone(meshFixture) as unknown as PlaytestBundle;
    const { report } = await exportBundle(input, { format: 'rbxl', rojoPath, lunePath });
    expect(report.errors).toEqual([]);
    expect(report.instances).toBe(input.instances.length);
  }, 60_000);
