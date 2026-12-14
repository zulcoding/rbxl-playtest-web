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

function bundle(instances: BundleInstance[]): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'V12', exportedAt: '', exporterVersion: 'test',
      sourceRbxl: 'test',
    },
    instances, scripts: [], assets: [],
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
    const m = new THREE.Matrix4();
    ref.mesh.getMatrixAt(ref.index, m);
    expect(new THREE.Vector3().setFromMatrixScale(m).toArray())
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
  it('batch transparan jangkar centroid + slot jauh->dekat dua sisi kamera', () => {
    const built = buildScene(bundle([
      part('game/near', [0, 10, 0], { Material: mat('Glass'), Transparency: 0.3 }),
      part('game/far', [0, 10, 40], { Material: mat('Glass'), Transparency: 0.6 }),
    ]));
    const nearRef = built.objectsById.get('game/near')!.userData
      .instancedRef as InstancedRef;
    const farRef = built.objectsById.get('game/far')!.userData
      .instancedRef as InstancedRef;
    expect(nearRef.mesh).toBe(farRef.mesh);
    // Jangkar centroid, bukan origin: sorting antar-batch Three
    // membaca posisi objek ini.
    expect(nearRef.mesh.position.toArray()).toEqual([0, 10, 20]);
    // Kamera di -Z: far (z40) digambar dulu, near terakhir.
    expect(sortTransparentInstances(
      built.scene, built.objectsById, new THREE.Vector3(0, 10, -50))).toBe(1);
    expect(nearRef.mesh.userData.instanceIds).toEqual(['game/far', 'game/near']);
    expect(farRef.index).toBe(0);
    expect(nearRef.index).toBe(1);
    // Atribut opacity mengikuti slotnya (far 0.4, near 0.7).
    expect(nearRef.batch!.attributes.params.getZ(0)).toBeCloseTo(0.4);
    expect(nearRef.batch!.attributes.params.getZ(1)).toBeCloseTo(0.7);
    // Kamera pindah sisi +Z: urutan berbalik, ref ikut.
    expect(sortTransparentInstances(
      built.scene, built.objectsById, new THREE.Vector3(0, 10, 90))).toBe(1);
    expect(nearRef.mesh.userData.instanceIds).toEqual(['game/near', 'game/far']);
    expect(nearRef.index).toBe(0);
    expect(farRef.index).toBe(1);
    // Urutan sudah benar: no-op.
    expect(sortTransparentInstances(
      built.scene, built.objectsById, new THREE.Vector3(0, 10, 90))).toBe(0);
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
