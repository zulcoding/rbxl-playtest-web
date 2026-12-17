import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { applyDirtyToScene, buildScene, disposeScene, sortTransparentInstances, type InstancedRef } from '../src/render/scene';

/**
 * V12 (issue #45): batching drawCalls <=150, bentuk tetap.
 * Parameter material yang dulu memecah grup (opacity persis,
 * emissive, pola, ukuran wedge) kini per-instance.
 */
const mat = (name: string) => ({ $type: 'Enum', value: { enum: 'Material', name } });
const col = (r: number, g: number, b: number) => ({ $type: 'Color3', value: [r, g, b] });

function part(
  id: string, pos: [number, number, number],
  props: Record<string, unknown> = {}, className = 'Part',
  size: [number, number, number] = [4, 2, 6],
): BundleInstance {
  return {
    id, className, name: id, parentId: null,
    properties: {
      Size: { $type: 'Vector3', value: size },
      CFrame: {
        $type: 'CFrame',
        value: { position: pos, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      },
      ...props,
    },
  } as BundleInstance;
}

function bundle(
  instances: BundleInstance[], extra: Record<string, unknown> = {},
): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'V12', exportedAt: '', exporterVersion: 'test',
      sourceRbxl: 'test',
    },
    instances, scripts: [], assets: [],
    ...extra,
  } as unknown as PlaytestBundle;
}

describe('V12 batching drawCalls', () => {
  it('ribuan part beda material/opacity/wedge-size tetap <=150 draw call', () => {
    const materials = ['Grass', 'Wood', 'Slate', 'SmoothPlastic', 'Neon',
      'Glass', 'Brick', 'Metal', 'Fabric', 'Concrete'];
    const instances: BundleInstance[] = [];
    for (let i = 0; i < 3000; i++) {
      const wedge = i % 3 === 0;
      instances.push(part(
        `game/p${i}`,
        [(i % 60) * 8, 10, Math.floor(i / 60) * 8],
        {
          Material: mat(materials[i % materials.length]!),
          Color: col((i % 7) / 6, (i % 5) / 4, (i % 3) / 2),
          CastShadow: i % 4 !== 0,
          ...(i % 6 === 0 ? { Transparency: 0.1 + (i % 40) / 100 } : {}),
        },
        wedge ? 'WedgePart' : 'Part',
        [2 + (i % 13), 1 + (i % 7), 3 + (i % 11)],
      ));
    }
    const built = buildScene(bundle(instances));
    expect(built.report.instancedParts).toBe(3000);
    expect(built.report.drawCallsApprox).toBeLessThanOrEqual(150);
    // Bentuk tetap: slot wedge membawa skala Size persis.
    const ref = built.objectsById.get('game/p0')!.userData
      .instancedRef as InstancedRef;
    expect(ref.shapeScale.toArray()).toEqual([2, 1, 3]);
    // p0 transparan: masuk mesh tergabung, extents vertex = Size.
    const entry = ref.merged!.entry;
    const pos = ref.merged!.state.mesh.geometry
      .getAttribute('position') as THREE.BufferAttribute;
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (let i = 0; i < entry.vertexCount; i++) {
      v.fromBufferAttribute(pos, entry.vertexStart + i);
      box.expandByPoint(v);
    }
    expect(box.getSize(new THREE.Vector3()).toArray())
      .toEqual([2, 1, 3]);
  });

  it('dirty opacity dalam kelas transparan update slot, menyeberang promosi', () => {
    const built = buildScene(bundle([
      part('game/glass', [0, 10, 0],
        { Material: mat('Glass'), Transparency: 0.3 }),
      part('game/solid', [8, 10, 0], { Material: mat('Wood') }),
    ]));
    const glass = built.objectsById.get('game/glass')!;
    const ref = glass.userData.instancedRef as InstancedRef;
    expect(ref.transparent).toBe(true);
    const dirty = (id: string, transparency: number) => ({
      id, className: 'Part', name: id, parentId: null, destroyed: false,
      characterPart: false, inWorkspace: true, positionChanged: false,
      changed: ['Transparency'], gui: false,
      props: { Transparency: transparency },
    });
    // 0.3 -> 0.6 tetap transparan: slot saja, tanpa promosi.
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('game/glass', 0.6)] as never);
    expect(built.objectsById.get('game/glass')).toBe(glass);
    expect(ref.batch!.attributes.params.getZ(ref.index)).toBeCloseTo(0.4);
    // Solid -> transparan menyeberang kelas: promosi Mesh individu.
    applyDirtyToScene(built.scene, built.objectsById,
      [dirty('game/solid', 0.5)] as never);
    const promoted = built.objectsById.get('game/solid')!;
    expect(promoted.parent).toBe(built.scene);
    expect(promoted.userData.instancedRef).toBeUndefined();
    expect(((promoted as THREE.Mesh).material as THREE.MeshStandardMaterial)
      .opacity).toBeCloseTo(0.5);
  });
});

describe('V12 fix Dot PR51', () => {
  it('mesh transparan tergabung: urutan global dua sisi kamera', () => {
    const built = buildScene(bundle([
      part('game/near', [0, 10, 0], { Material: mat('Glass'), Transparency: 0.3 }),
      part('game/far', [0, 10, 40], { Material: mat('Glass'), Transparency: 0.6 }),
    ]));
    const nearRef = built.objectsById.get('game/near')!.userData
      .instancedRef as InstancedRef;
    const farRef = built.objectsById.get('game/far')!.userData
      .instancedRef as InstancedRef;
    expect(nearRef.mesh).toBe(farRef.mesh);
    expect(nearRef.mesh).not.toBeInstanceOf(THREE.InstancedMesh);
    // Jangkar centroid, bukan origin: sorting Three terhadap objek
    // transparan individu membaca posisi objek ini.
    expect(nearRef.mesh.position.toArray()).toEqual([0, 10, 20]);
    const state = nearRef.merged!.state;
    const drawIds = () => state.order.map((i) => state.entries[i]!.id);
    // Kamera di -Z memandang +Z: far digambar dulu, near terakhir.
    expect(sortTransparentInstances(
      built.scene, built.objectsById, new THREE.Vector3(0, 10, -50),
      new THREE.Vector3(0, 0, 1))).toBe(1);
    expect(drawIds()).toEqual(['game/far', 'game/near']);
    expect(state.faceIds[0]).toBe('game/far');
    expect(state.faceIds[state.faceIds.length - 1]).toBe('game/near');
    // Indeks entri stabil (dirty/picking tidak ikut permutasi);
    // opacity per-vertex mengikuti entrinya (far 0.4, near 0.7).
    expect(nearRef.index).toBe(0);
    expect(farRef.index).toBe(1);
    const params = state.mesh.geometry
      .getAttribute('instanceBatchParams') as THREE.BufferAttribute;
    expect(params.getZ(farRef.merged!.entry.vertexStart)).toBeCloseTo(0.4);
    expect(params.getZ(nearRef.merged!.entry.vertexStart)).toBeCloseTo(0.7);
    // Kamera pindah sisi +Z memandang -Z: urutan berbalik.
    expect(sortTransparentInstances(
      built.scene, built.objectsById, new THREE.Vector3(0, 10, 90),
      new THREE.Vector3(0, 0, -1))).toBe(1);
    expect(drawIds()).toEqual(['game/near', 'game/far']);
    // Urutan sudah benar: no-op.
    expect(sortTransparentInstances(
      built.scene, built.objectsById, new THREE.Vector3(0, 10, 90),
      new THREE.Vector3(0, 0, -1))).toBe(0);
  });

  it('urutan transparan global antar-grup di kamera miring + ruang pandang', () => {
    // Empat kind/castShadow berbeda sepanjang sinar kamera miring:
    // batch per grup lama tidak bisa menyisip urutan ini.
    const shape = (name: string) => ({
      Shape: { $type: 'Enum', value: { enum: 'PartType', name } },
    });
    const built = buildScene(bundle([
      part('game/block-near', [21, 10, -29],
        { Material: mat('Glass'), Transparency: 0.3, CastShadow: true }),
      part('game/ball-far', [64, 10, 14],
        { Material: mat('Glass'), Transparency: 0.3, ...shape('Ball') }),
      part('game/cyl-mid', [42, 10, -8],
        { Material: mat('Glass'), Transparency: 0.3, CastShadow: false, ...shape('Cylinder') }),
      part('game/wedge-mid', [32, 10, -18],
        { Material: mat('Glass'), Transparency: 0.3 }, 'WedgePart'),
    ]));
    const ref = built.objectsById.get('game/block-near')!.userData
      .instancedRef as InstancedRef;
    const state = ref.merged!.state;
    expect(state.entries).toHaveLength(4);
    // Satu mesh transparan untuk semua grup.
    let mergedMeshes = 0;
    built.scene.traverse((o) => {
      if (o.userData.transparentMerged) mergedMeshes++;
    });
    expect(mergedMeshes).toBe(1);
    sortTransparentInstances(
      built.scene, built.objectsById, new THREE.Vector3(0, 10, -50),
      new THREE.Vector3(1, 0, 1));
    expect(state.order.map((i) => state.entries[i]!.id)).toEqual([
      'game/ball-far', 'game/cyl-mid', 'game/wedge-mid', 'game/block-near',
    ]);

    // Ruang pandang, bukan Euclidean: A jauh menyamping (Euclidean
    // 100, kedalaman pandang 0) digambar SESUDAH B di depan kamera
    // (Euclidean 30, kedalaman 30).
    const view = buildScene(bundle([
      part('game/side', [100, 10, 0], { Material: mat('Glass'), Transparency: 0.3 }),
      part('game/front', [0, 10, 30], { Material: mat('Glass'), Transparency: 0.3 }),
    ]));
    const viewRef = view.objectsById.get('game/side')!.userData
      .instancedRef as InstancedRef;
    sortTransparentInstances(
      view.scene, view.objectsById, new THREE.Vector3(0, 10, 0),
      new THREE.Vector3(0, 0, 1));
    expect(viewRef.merged!.state.order
      .map((i) => viewRef.merged!.state.entries[i]!.id))
      .toEqual(['game/front', 'game/side']);
  });

  it('dirty move/color/opacity + destroy entri tergabung', () => {
    const built = buildScene(bundle([
      part('game/glass', [0, 10, 0],
        { Material: mat('Glass'), Transparency: 0.3, Color: col(1, 0, 0) }),
      part('game/glass2', [8, 10, 0],
        { Material: mat('Glass'), Transparency: 0.3 }),
    ]));
    const ref = built.objectsById.get('game/glass')!.userData
      .instancedRef as InstancedRef;
    const entry = ref.merged!.entry;
    const dirty = (props: Record<string, unknown>, changed: string[]) => ({
      id: 'game/glass', className: 'Part', name: 'glass', parentId: null,
      destroyed: false, characterPart: false, inWorkspace: true,
      positionChanged: false, changed, gui: false, props,
    });
    applyDirtyToScene(built.scene, built.objectsById, [dirty({
      CFrame: { position: [50, 20, 60], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      Color: [0, 1, 0], Transparency: 0.6,
    }, ['CFrame', 'Color', 'Transparency'])] as never);
    const position = ref.merged!.state.mesh.geometry
      .getAttribute('position') as THREE.BufferAttribute;
    // Vertex pertama ikut pindah (lokal terhadap centroid [4,10,0]).
    expect(position.getX(entry.vertexStart)).toBeGreaterThan(40);
    const color = ref.merged!.state.mesh.geometry
      .getAttribute('color') as THREE.BufferAttribute;
    expect(color.getY(entry.vertexStart))
      .toBeGreaterThan(color.getX(entry.vertexStart));
    const params = ref.merged!.state.mesh.geometry
      .getAttribute('instanceBatchParams') as THREE.BufferAttribute;
    expect(params.getZ(entry.vertexStart)).toBeCloseTo(0.4);
    // Destroy: vertex runtuh ke satu titik, entri lain utuh.
    applyDirtyToScene(built.scene, built.objectsById, [{
      ...dirty({}, ['Destroyed']), destroyed: true,
    }] as never);
    expect(entry.hidden).toBe(true);
    const xs = new Set<number>();
    for (let i = 0; i < entry.vertexCount; i++) {
      xs.add(position.getX(entry.vertexStart + i));
    }
    expect(xs.size).toBe(1);
  });

  it('bucket tergabung menyisip terhadap promosi/air/MeshPart (dua part beda kedalaman)', async () => {
    const glassPair = () => [
      part('game/glass-near', [0, 10, 0],
        { Material: mat('Glass'), Transparency: 0.3 }),
      part('game/glass-far', [0, 10, 40],
        { Material: mat('Glass'), Transparency: 0.3 }),
    ];
    const cam = new THREE.Vector3(0, 10, -50);
    const fwd = new THREE.Vector3(0, 0, 1);
    // Urutan gambar dari renderOrder: bucket far, objek tengah,
    // bucket near — bukan seluruh tergabung di satu sisi.
    const expectInterleaved = (
      state: { buckets: THREE.Mesh[] }, middle: THREE.Object3D,
    ) => {
      const visible = state.buckets.filter((b) => b.visible);
      expect(visible).toHaveLength(2);
      const byOrder = [...visible].sort(
        (a, b) => a.renderOrder - b.renderOrder);
      expect(byOrder[0]!.userData.transparentFaceIds[0]).toBe('game/glass-far');
      expect(byOrder[1]!.userData.transparentFaceIds[0]).toBe('game/glass-near');
      expect(byOrder[0]!.renderOrder).toBeLessThan(middle.renderOrder);
      expect(middle.renderOrder).toBeLessThan(byOrder[1]!.renderOrder);
      return byOrder;
    };

    // 1) Promosi runtime: part solid tengah jadi transparan.
    const promoted = buildScene(bundle([
      ...glassPair(),
      part('game/mid', [0, 10, 20], { Material: mat('Wood') }),
    ]));
    applyDirtyToScene(promoted.scene, promoted.objectsById, [{
      id: 'game/mid', className: 'Part', name: 'mid', parentId: null,
      destroyed: false, characterPart: false, inWorkspace: true,
      positionChanged: false, changed: ['Transparency'], gui: false,
      props: { Transparency: 0.5 },
    }] as never);
    const midMesh = promoted.objectsById.get('game/mid')!;
    expect(midMesh.parent).toBe(promoted.scene);
    const promotedState = (promoted.objectsById.get('game/glass-near')!
      .userData.instancedRef as InstancedRef).merged!.state;
    expect(sortTransparentInstances(
      promoted.scene, promoted.objectsById, cam, fwd)).toBe(1);
    expectInterleaved(promotedState, midMesh);
    // Kamera sisi berlawanan: urutan berbalik penuh.
    expect(sortTransparentInstances(
      promoted.scene, promoted.objectsById,
      new THREE.Vector3(0, 10, 90), new THREE.Vector3(0, 0, -1))).toBe(1);
    const reversed = promotedState.buckets.filter((b) => b.visible)
      .sort((a, b) => a.renderOrder - b.renderOrder);
    expect(reversed[0]!.userData.transparentFaceIds[0]).toBe('game/glass-near');
    expect(reversed[0]!.renderOrder).toBeLessThan(midMesh.renderOrder);
    expect(midMesh.renderOrder).toBeLessThan(reversed[1]!.renderOrder);
    expect(reversed[1]!.userData.transparentFaceIds[0]).toBe('game/glass-far');
    // Partisi sama: no-op.
    expect(sortTransparentInstances(
      promoted.scene, promoted.objectsById,
      new THREE.Vector3(0, 10, 90), new THREE.Vector3(0, 0, -1))).toBe(0);

    // 2) Air terrain di antara dua glass (pusat bbox air z~20,
    //    bukan origin mesh air).
    const waterBuilt = buildScene(bundle(glassPair(), {
      terrainProxy: {
        cellSize: 8,
        bounds: { min: [-16, 0, 4], max: [16, 3, 36] },
        heights: [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]],
        materials: [['Grass', 'Grass', 'Grass', 'Grass', 'Grass'],
          ['Grass', 'Water', 'Water', 'Water', 'Grass'],
          ['Grass', 'Water', 'Water', 'Water', 'Grass'],
          ['Grass', 'Water', 'Water', 'Water', 'Grass'],
          ['Grass', 'Grass', 'Grass', 'Grass', 'Grass']],
      },
    }));
    const water = waterBuilt.scene.getObjectByName('__terrainWater')!;
    const waterState = (waterBuilt.objectsById.get('game/glass-near')!
      .userData.instancedRef as InstancedRef).merged!.state;
    sortTransparentInstances(waterBuilt.scene, waterBuilt.objectsById, cam, fwd);
    expectInterleaved(waterState, water);

    // 3) MeshPart lokal transparan di antara dua glass.
    const meshBuilt = buildScene(bundle([
      ...glassPair(),
      part('game/mesh-mid', [0, 10, 20], {
        Material: mat('Glass'), Transparency: 0.4,
        MeshId: 'rbxassetid://123',
      }, 'MeshPart'),
    ], {
      assets: [{
        assetId: 'rbxassetid://123', kind: 'mesh',
        localPath: 'mesh.obj', placeholder: false,
      }],
    }), {
      loadMeshObject: async () => new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0xffffff })),
    });
    await meshBuilt.ready;
    const holder = meshBuilt.scene.getObjectByName('__mesh:game/mesh-mid')!;
    let meshChild: THREE.Mesh | undefined;
    holder.traverse((o) => {
      if (o instanceof THREE.Mesh) meshChild = o;
    });
    expect(meshChild).toBeDefined();
    expect((meshChild!.material as THREE.MeshStandardMaterial)
      .transparent).toBe(true);
    const meshState = (meshBuilt.objectsById.get('game/glass-near')!
      .userData.instancedRef as InstancedRef).merged!.state;
    sortTransparentInstances(meshBuilt.scene, meshBuilt.objectsById, cam, fwd);
    expectInterleaved(meshState, meshChild!);
  });

  it('disposeScene melepas atlas konteks sekali, tekstur cache bersama hidup', () => {
    const built = buildScene(bundle([
      part('game/wood', [0, 10, 0], { Material: mat('Wood') }),
      part('game/glass', [8, 10, 0], { Material: mat('Glass'), Transparency: 0.3 }),
    ]));
    const context = built.scene.userData.batchContext as {
      textures: readonly THREE.Texture[];
    };
    expect(context.textures).toHaveLength(3);
    const atlasSpies = context.textures.map((t) => vi.spyOn(t, 'dispose'));
    const handleMat = (built.objectsById.get('game/wood') as THREE.Mesh)
      .material as THREE.MeshStandardMaterial;
    const sharedSpy = vi.spyOn(handleMat.map!, 'dispose');
    disposeScene(built.scene);
    disposeScene(built.scene); // reload/dispose ulang aman
    for (const spy of atlasSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(sharedSpy).not.toHaveBeenCalled();
    // Scene baru sesudah reload dapat atlas segar sendiri.
    const rebuilt = buildScene(bundle([
      part('game/wood2', [0, 10, 0], { Material: mat('Wood') }),
    ]));
    const rebuiltContext = rebuilt.scene.userData.batchContext as {
      textures: readonly THREE.Texture[];
    };
    expect(rebuiltContext.textures[0]).not.toBe(context.textures[0]);
    disposeScene(rebuilt.scene);
  });
});
