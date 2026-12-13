import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { cframeToMatrix4 } from '../src/render/typed';
import { geometryExtents, geometryForShape, wedgeGeometry } from '../src/render/geometry';
import { MATERIAL_PROXIES, materialForInstance } from '../src/render/materials';
import { buildScene } from '../src/render/scene';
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

  it('CornerWedge is explicit fallback box + warning', () => {
    const r = geometryForShape('CornerWedge', new THREE.Vector3(2, 2, 2));
    expect(r.kind).toBe('CornerWedgeFallback');
    expect(r.warning).toContain('CornerWedge');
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
    expect(materialForInstance(inst({ Material: mat('Metal') })).material.metalness).toBeGreaterThan(0.5) // capped: no env map in proxy (ADR-0005);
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
    expect([r.rendered, r.fallback, r.nonRendered]).toEqual([13, 2, 11]);
    expect(r.byClass.MeshPart).toEqual({ rendered: 1, fallback: 1, nonRendered: 0 });
    expect(r.shapesUsed).toContain('MeshPart(local)');
    expect(r.materialsUsed.length).toBeGreaterThanOrEqual(5);
    for (const shape of ['Block', 'Ball', 'Cylinder', 'Wedge', 'CornerWedgeFallback']) {
      expect(r.shapesUsed).toContain(shape);
    }
    const codes = r.warnings.map((w) => w.code);
    expect(codes).toContain('cornerwedge-fallback');
    expect(codes).toContain('mesh-placeholder');
    expect(codes).toContain('terrain-proxy');
    expect(codes).toContain('unsupported-class'); // WeldConstraint + ParticleEmitter
    // Explicit CFrames: parts are NOT stacked at origin.
    const names = new Map<string, THREE.Vector3>();
    built.scene.traverse((o) => { if (o.userData.instanceId) names.set(o.name, o.position.clone()); });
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
    expect([r.rendered, r.fallback, r.nonRendered]).toEqual([12, 3, 11]);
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
      if (o.name === 'StarMesh') o.traverse((c) => { if (c instanceof THREE.Mesh) box = c; });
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
      if (o.name === 'StarMesh') o.traverse((c) => { if (c instanceof THREE.Mesh) children.push(c); });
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
