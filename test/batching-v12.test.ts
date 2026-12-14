import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { applyDirtyToScene, buildScene, type InstancedRef } from '../src/render/scene';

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
