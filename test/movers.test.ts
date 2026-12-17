import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BundleInstance, PlaytestBundle,
} from '../src/bundle/validateBundle';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import { CharacterController } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  ConstraintPhysics, MOVER_CLASSES, primaryAxisError,
} from '../src/physics/constraints';
import {
  applyDirtyToScene, buildScene, disposeScene,
} from '../src/render/scene';
import { StudioEditModel } from '../src/studio/editModel';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import fixture from './fixtures/movers-bundle.json';

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const WS = 'ws';
const node = (
  id: string, className: string, parentId: string | null,
  name = id, properties?: BundleInstance['properties'],
): BundleInstance => ({
  id, name, className, parentId,
  ...(properties ? { properties } : {}),
});
const v3 = (value: [number, number, number]) =>
  ({ $type: 'Vector3', value });
const v2 = (value: [number, number]) => ({ $type: 'Vector2', value });
const en = (enumName: string, name: string) =>
  ({ $type: 'Enum', value: { enum: enumName, name } });
const ref = (value: string | null) => ({ $type: 'Ref', value });
const cf = (position: [number, number, number],
  rotation = IDENTITY) => ({
  $type: 'CFrame', value: { position, rotation },
});
const rotZ = (deg: number) => {
  const a = deg * Math.PI / 180;
  return [Math.cos(a), -Math.sin(a), 0,
    Math.sin(a), Math.cos(a), 0, 0, 0, 1];
};
const rotY = (deg: number) => {
  const a = deg * Math.PI / 180;
  return [Math.cos(a), 0, Math.sin(a),
    0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
};
function part(
  id: string, position: [number, number, number],
  size: [number, number, number] = [2, 2, 2],
  anchored = false, parentId: string = WS,
  rotation = IDENTITY,
): BundleInstance {
  return node(id, 'Part', parentId, id, {
    Anchored: anchored, CFrame: cf(position, rotation),
    Size: v3(size),
    Color: { $type: 'Color3', value: [1, 0.6, 0.2] },
    Material: en('Material', 'SmoothPlastic'),
  });
}
function att(id: string, parentId: string): BundleInstance {
  return node(id, 'Attachment', parentId, id, {
    CFrame: cf([0, 0, 0]), Position: v3([0, 0, 0]),
    Visible: false,
  });
}
function bundle(...instances: BundleInstance[]): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'Movers', exportedAt: '',
      exporterVersion: 'test', sourceRbxl: 'test',
    },
    instances: [
      node('game', 'DataModel', null),
      node(WS, 'Workspace', 'game', 'Workspace', {
        Gravity: 196.2, FallenPartsDestroyHeight: -500,
      }),
      node('storage', 'ServerStorage', 'game', 'ServerStorage'),
      ...instances,
    ],
    scripts: [], assets: [], warnings: [],
  } as unknown as PlaytestBundle;
}
function floor(): BundleInstance {
  return part('floor', [0, -0.4, 0], [80, 0.8, 40], true);
}
function run(physics: ConstraintPhysics, seconds: number): void {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) physics.update(1 / 60);
}
function body(physics: ConstraintPhysics, id: string) {
  return physics.stats().bodyList.find((b) => b.id === id)!;
}
function mover(physics: ConstraintPhysics, id: string) {
  return physics.stats().moverList.find((m) => m.id === id)!;
}
const dirty = (
  id: string, className: string, parentId: string | null,
  props: DirtyEntry['props'], changed: string[],
  destroyed = false, name = id,
): DirtyEntry => ({
  id, name, className, parentId, props, changed, destroyed,
  characterPart: false, gui: false, inWorkspace: !destroyed,
  positionChanged: false,
});

const scenes: THREE.Scene[] = [];
afterEach(() => {
  for (const scene of scenes.splice(0)) disposeScene(scene);
});

describe('Mover lokal (ADR-0057)', () => {
  it('fixture: delapan mover aktif, capture 1 detik deterministik', () => {
    const input = structuredClone(fixture) as unknown as PlaytestBundle;
    expect(validateBundleSemantics(input)).toEqual([]);
    const physics = new ConstraintPhysics(input);
    let stats = physics.stats();
    expect(stats.movers).toBe(8);
    expect(stats.activeMovers).toBe(8);
    expect(stats.invalidMovers).toBe(0);
    physics.setCaptureMode(true);
    physics.update(1); // frozen
    expect(physics.stats().steps).toBe(0);
    physics.advanceCapture();
    physics.advanceCapture(); // tepat sekali
    stats = physics.stats();
    expect(stats.steps).toBe(60);
    expect(stats.simTime).toBeCloseTo(1);
    const bodies = new Map(stats.bodyList.map((b) => [b.name, b]));
    // Naik/hover jauh di atas kontrol jatuh bebas (y=1 di lantai).
    expect(bodies.get('BodyVelocityPart')!.position[1])
      .toBeGreaterThan(6);
    expect(bodies.get('BodyForcePart')!.position[1])
      .toBeGreaterThan(3);
    expect(bodies.get('BodyForcePart')!.position[0])
      .toBeGreaterThan(-21);
    expect(bodies.get('BodyPositionPart')!.position[1])
      .toBeCloseTo(8, 0);
    expect(bodies.get('AlignPositionPart')!.position[1])
      .toBeCloseTo(8, 0);
    expect(bodies.get('LinearVelocityPart')!.position[1])
      .toBeGreaterThan(6);
    expect(bodies.get('LinearVelocityPart')!.velocity[1])
      .toBeCloseTo(5, 0);
    expect(Math.abs(
      bodies.get('AngularVelocityPart')!.angularVelocity[2]))
      .toBeGreaterThan(0.5);
    expect(bodies.get('FreeFall')!.position[1]).toBeCloseTo(1, 2);
    const again = new ConstraintPhysics(
      structuredClone(fixture) as unknown as PlaytestBundle);
    again.setCaptureMode(true);
    again.advanceCapture();
    expect(again.stats()).toEqual(stats);
  });

  it('scene accounting: mover nonRendered tepat sekali + warning', async () => {
    const input = structuredClone(fixture) as unknown as PlaytestBundle;
    const built = buildScene(input);
    scenes.push(built.scene);
    await built.ready;
    const report = built.report;
    expect(report.rendered + report.fallback + report.nonRendered)
      .toBe(report.total);
    for (const className of MOVER_CLASSES) {
      expect(report.byClass[className]).toEqual({
        rendered: 0, fallback: 0, nonRendered: 1,
      });
    }
    expect(report.localMoversActive).toBe(8);
    expect(report.warnings.map((w) => w.code))
      .not.toContain('unsupported-class');
    expect(report.warnings.map((w) => w.code))
      .not.toContain('unknown-class');
    const physics = built.scene.userData
      .constraintPhysics as ConstraintPhysics;
    physics.setCaptureMode(true);
    physics.advanceCapture();
    const hover = built.objectsById.get(
      'game/workspace/bp-part')!;
    expect(hover.position.y).toBeGreaterThan(6);
    // Runtime mover invalid: total naik sekali, destroy turun lagi.
    const totalBefore = report.total;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('runtime-align', 'AlignPosition', 'game/workspace', {
        Mover: { enabled: true },
      }, ['Parent', 'Enabled'], false, 'RuntimeAlign'),
    ]);
    expect(report.total).toBe(totalBefore + 1);
    expect(report.byClass.AlignPosition!.nonRendered).toBe(2);
    expect(report.warnings.some((w) =>
      w.code === 'mover-invalid-endpoint'
      && w.instanceId === 'runtime-align')).toBe(true);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('runtime-align', 'AlignPosition', null, {},
        ['Destroyed'], true, 'RuntimeAlign'),
    ]);
    expect(report.total).toBe(totalBefore);
    expect(report.byClass.AlignPosition!.nonRendered).toBe(1);
    expect(report.warnings.some((w) =>
      w.instanceId === 'runtime-align')).toBe(false);
  });

  it('legacy: BodyForce persis, BodyVelocity cap MaxForce per sumbu', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('force-part', [0, 10, 0]),
      node('force-part/mover', 'BodyForce', 'force-part', 'bf', {
        Force: v3([0, 1098.72, 0]), // = m*g part 2^3: hover
      }),
      part('vel-part', [10, 10, 0]),
      node('vel-part/mover', 'BodyVelocity', 'vel-part', 'bv', {
        Velocity: v3([100, 100, 0]),
        MaxForce: v3([100, 200, 0]), P: 100000,
      }),
    ));
    run(physics, 0.5);
    expect(body(physics, 'force-part').position[1])
      .toBeCloseTo(10, 1);
    expect(Math.abs(body(physics, 'force-part').velocity[1]))
      .toBeLessThan(0.5);
    const bv = mover(physics, 'vel-part/mover');
    expect(Math.abs(bv.force[0])).toBeLessThanOrEqual(100);
    expect(Math.abs(bv.force[1])).toBeLessThanOrEqual(200);
    expect(bv.force[2]).toBe(0);
    // Cap kecil: kecepatan jauh dari target 100.
    expect(body(physics, 'vel-part').velocity[0]).toBeLessThan(20);
  });

  it('legacy: BodyPosition hover + BodyGyro level, MaxTorque Y=0 blok yaw', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('pos-part', [0, 3, 0]),
      node('pos-part/mover', 'BodyPosition', 'pos-part', 'bp', {
        Position: v3([0, 8, 0]),
        MaxForce: v3([4000, 4000, 4000]), P: 10000, D: 1250,
      }),
      part('gyro-part', [10, 20, 0], [4, 1, 1], false, WS, rotZ(60)),
      node('gyro-part/mover', 'BodyGyro', 'gyro-part', 'bg', {
        CFrame: cf([0, 0, 0]),
        MaxTorque: v3([400000, 400000, 400000]),
        P: 3000, D: 500,
      }),
      part('yaw-part', [20, 20, 0], [4, 1, 1], false, WS, rotY(60)),
      node('yaw-part/mover', 'BodyGyro', 'yaw-part', 'bg-yaw', {
        CFrame: cf([0, 0, 0]),
        // Default Roblox: komponen Y nol = tanpa torsi yaw.
        MaxTorque: v3([400000, 0, 400000]), P: 3000, D: 500,
      }),
    ));
    run(physics, 1);
    expect(body(physics, 'pos-part').position[1]).toBeCloseTo(8, 0);
    expect(Math.abs(body(physics, 'gyro-part')
      .angularVelocity[2])).toBeLessThan(0.5);
    const sync = physics.drainSync();
    const gyro = sync.bodies.find((b) => b.id === 'gyro-part')!;
    // Rotasi mendekati identitas (r00 ~ 1).
    expect(gyro.rotation![0]).toBeGreaterThan(0.95);
    const yaw = sync.bodies.find((b) => b.id === 'yaw-part')!;
    // Yaw 60 derajat bertahan: r00 ~ cos60 = 0,5.
    expect(yaw.rotation![0]).toBeCloseTo(0.5, 1);
  });

  it('AlignPosition: TwoAttachment reaction + MaxVelocity/MaxForce + rigidity', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('anchor', [4, 10, 0], [2, 2, 2], true),
      node('anchor/att', 'Attachment', 'anchor', 'att', {
        CFrame: cf([-4, 0, 0]), Position: v3([-4, 0, 0]),
        Visible: false,
      }),
      part('load', [0, 4, 0]),
      att('load/att', 'load'),
      node('align', 'AlignPosition', WS, 'align', {
        Enabled: true, Visible: false,
        Attachment0: ref('load/att'),
        Attachment1: ref('anchor/att'),
        Mode: en('PositionAlignmentMode', 'TwoAttachment'),
        Position: v3([0, 0, 0]), MaxForce: 10000,
        MaxVelocity: 3, Responsiveness: 10,
        RigidityEnabled: false, ReactionForceEnabled: false,
        ApplyAtCenterOfMass: false,
      }),
      part('weak', [10, 4, 0]),
      att('weak/att', 'weak'),
      node('align-weak', 'AlignPosition', WS, 'align-weak', {
        Enabled: true, Visible: false,
        Attachment0: ref('weak/att'), Attachment1: ref(null),
        Mode: en('PositionAlignmentMode', 'OneAttachment'),
        Position: v3([10, 12, 0]),
        MaxForce: 500, // < m*g: tidak bisa naik
        Responsiveness: 10, RigidityEnabled: false,
        ReactionForceEnabled: false, ApplyAtCenterOfMass: false,
      }),
    ));
    let maxSpeed = 0;
    for (let i = 0; i < 120; i++) {
      physics.update(1 / 60);
      maxSpeed = Math.max(maxSpeed,
        Math.abs(body(physics, 'load').velocity[1]));
    }
    expect(body(physics, 'load').position[1]).toBeCloseTo(10, 0);
    // MaxVelocity 3 membatasi pendekatan (toleransi gravitasi).
    expect(maxSpeed).toBeLessThan(4.5);
    expect(body(physics, 'weak').position[1]).toBeLessThan(4);
    expect(Math.abs(mover(physics, 'align-weak').force[1]))
      .toBeLessThanOrEqual(500);
  });

  it('AlignOrientation: TwoAttachment + MaxAngularVelocity + PrimaryAxisOnly', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('anchor', [0, 20, 0], [2, 2, 2], true),
      att('anchor/att', 'anchor'),
      part('load', [0, 14, 0], [4, 1, 1], false, WS, rotZ(90)),
      att('load/att', 'load'),
      node('align', 'AlignOrientation', WS, 'align', {
        Enabled: true, Visible: false,
        Attachment0: ref('load/att'),
        Attachment1: ref('anchor/att'),
        Mode: en('OrientationAlignmentMode', 'TwoAttachment'),
        CFrame: cf([0, 0, 0]), MaxTorque: 10000,
        MaxAngularVelocity: 0.5, Responsiveness: 10,
        RigidityEnabled: false, ReactionTorqueEnabled: false,
        PrimaryAxisOnly: false,
        AlignType: en('AlignType', 'AllAxes'),
      }),
    ));
    let maxOmega = 0;
    for (let i = 0; i < 60; i++) {
      physics.update(1 / 60);
      const w = body(physics, 'load').angularVelocity;
      maxOmega = Math.max(maxOmega, Math.hypot(...w));
    }
    expect(maxOmega).toBeLessThan(0.9);
    run(physics, 3);
    const sync = physics.drainSync();
    const load = sync.bodies.find((b) => b.id === 'load')!;
    expect(load.rotation![0]).toBeGreaterThan(0.9);
  });

  it('AlignOrientation PrimaryAxisOnly: setengah putaran persis tidak stall', () => {
    const mkAlign = (id: string, x: number, rotation: number[],
      targetRotation = IDENTITY) => [
      part(id, [x, 500, 0], [4, 1, 1], false, WS, rotation),
      att(`${id}/att`, id),
      node(`${id}-align`, 'AlignOrientation', WS, `${id}-align`, {
        Enabled: true, Visible: false,
        Attachment0: ref(`${id}/att`), Attachment1: ref(null),
        Mode: en('OrientationAlignmentMode', 'OneAttachment'),
        CFrame: cf([0, 0, 0], targetRotation), MaxTorque: 10000,
        MaxAngularVelocity: 100, Responsiveness: 10,
        RigidityEnabled: false, ReactionTorqueEnabled: false,
        PrimaryAxisOnly: true,
        AlignType: en('AlignType', 'AllAxes'),
      }),
    ];
    // Regresi numerik langsung di batas helper: cross
    // persis nol tiap sumbu, kanselasi adversarial, dan
    // underflow subnormal dua tanda.
    const v = (x: number, y: number, z: number) =>
      new THREE.Vector3(x, y, z);
    expect(primaryAxisError(v(1, 0, 0), v(1, 0, 0))
      .length()).toBe(0);
    for (const axis of [v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)]) {
      const err = primaryAxisError(
        axis, axis.clone().negate());
      expect(err.length()).toBeCloseTo(Math.PI, 12);
      expect(Math.abs(err.clone().normalize().dot(axis)))
        .toBeLessThan(1e-12);
    }
    const cCancel = v(0.5, 0.5, Math.SQRT1_2);
    const errCancel = primaryAxisError(cCancel,
      v(-0.5 + 2 ** -54, -0.5, -Math.SQRT1_2));
    expect(Math.abs(errCancel.clone().normalize()
      .dot(cCancel.clone().normalize()))).toBeLessThan(1e-12);
    expect(errCancel.y).toBeGreaterThan(0);
    expect(errCancel.z).toBeLessThan(0);
    // Bidang busur analitik, bukan sekadar tanda/dot.
    const analytic = v(0, Math.SQRT1_2, -0.5).normalize();
    const cancelDir = errCancel.clone().normalize();
    expect(cancelDir.distanceTo(analytic)).toBeLessThan(1e-12);
    // Normalisasi per sumbu tidak boleh membalik busur:
    // cross mentah Z = -2^-94, hasil harus sekitar -Z*pi.
    const a = 1.25 * 2 ** -40;
    const errNorm = primaryAxisError(
      v(1, a, 0), v(-1 + 2 ** -52, -a + 2 ** -92, 0));
    expect(errNorm.z).toBeCloseTo(-Math.PI, 12);
    expect(Math.abs(errNorm.x)).toBeLessThan(1e-12);
    expect(Math.abs(errNorm.y)).toBeLessThan(1e-12);
    for (const sign of [1, -1]) {
      const err = primaryAxisError(
        v(1, 0, 0), v(-1, 0, sign * 1e-310));
      expect(Number.isFinite(err.x)).toBe(true);
      expect(Number.isFinite(err.y)).toBe(true);
      expect(Number.isFinite(err.z)).toBe(true);
      // cross (1,0,0)x(-1,0,sign*eps) = (0,-sign*eps,0)
      expect(err.y * sign).toBeLessThan(0);
      expect(Math.abs(err.y)).toBeCloseTo(Math.PI, 12);
      expect(Math.abs(err.x)).toBeLessThan(1e-12);
      expect(Math.abs(err.z)).toBeLessThan(1e-12);
    }
    const build = () => new ConstraintPhysics(bundle(
      floor(),
      ...mkAlign('opposed', -20, rotZ(180)),
      ...mkAlign('near-pos', -10, rotZ(179)),
      ...mkAlign('near-neg', 10, rotZ(-179)),
      // pi - 5e-10 rad: di dalam ambang lama 1e-9, tanda
      // busur harus tetap mengikuti cross geometri.
      ...mkAlign('near-exact-pos', -30,
        rotZ(180 - 5e-10 * 180 / Math.PI)),
      ...mkAlign('near-exact-neg', 30,
        rotZ(-180 + 5e-10 * 180 / Math.PI)),
      ...mkAlign('aligned', 20, IDENTITY),
      // Target rotY +/-(pi-5e-13): cross ~5e-13 sepanjang
      // +/-Y, tegak lurus sumbu fallback +Z; arah busur
      // harus mengikuti cross, bukan fallback.
      ...mkAlign('below-pos', -40, IDENTITY,
        rotY(180 - 5e-13 * 180 / Math.PI)),
      ...mkAlign('below-neg', 40, IDENTITY,
        rotY(-180 + 5e-13 * 180 / Math.PI)),
      // Cross persis nol sumbu primer Z dan Y (matriks
      // entri 0/+/-1 eksak): fallback harus tegak lurus
      // sumbu itu, bukan sumbu tetap -Z (yang akan spin
      // mengelilingi sumbu primer Z dan stall).
      ...mkAlign('exact-z', -50,
        [0, 0, -1, 0, 1, 0, 1, 0, 0],
        [0, 0, 1, 0, 1, 0, -1, 0, 0]),
      ...mkAlign('exact-y', 50,
        [0, -1, 0, 1, 0, 0, 0, 0, 1],
        [0, 1, 0, -1, 0, 0, 0, 0, 1]),
    ));
    const physics = build();
    physics.update(1 / 60);
    // Cross sumbu berlawanan persis = 0: torsi harus tetap
    // muncul dari sumbu tegak lurus deterministik (di sini
    // -Z), searah busur terpendek kasus nyaris berlawanan.
    // Torsi substep terakhir adalah damping servo; arah
    // gerak dibaca dari kecepatan sudut yang dihasilkan.
    const opposedW = body(physics, 'opposed').angularVelocity;
    expect(opposedW[2]).toBeLessThan(-10);
    expect(Math.abs(opposedW[0])).toBeLessThan(1e-6);
    expect(Math.abs(opposedW[1])).toBeLessThan(1e-6);
    expect(body(physics, 'near-pos').angularVelocity[2])
      .toBeLessThan(-10);
    expect(body(physics, 'near-neg').angularVelocity[2])
      .toBeGreaterThan(10);
    expect(body(physics, 'near-exact-pos').angularVelocity[2])
      .toBeLessThan(-10);
    expect(body(physics, 'near-exact-neg').angularVelocity[2])
      .toBeGreaterThan(10);
    expect(body(physics, 'below-pos').angularVelocity[1])
      .toBeGreaterThan(10);
    expect(body(physics, 'below-neg').angularVelocity[1])
      .toBeLessThan(-10);
    const exactZW = body(physics, 'exact-z').angularVelocity;
    expect(Math.abs(exactZW[2])).toBeLessThan(1e-6);
    expect(Math.hypot(...exactZW)).toBeGreaterThan(10);
    const exactYW = body(physics, 'exact-y').angularVelocity;
    expect(Math.abs(exactYW[1])).toBeLessThan(1e-6);
    expect(Math.hypot(...exactYW)).toBeGreaterThan(10);
    // Sejajar persis: tanpa torsi sama sekali.
    expect(mover(physics, 'aligned-align').torque)
      .toEqual([0, 0, 0]);
    expect(body(physics, 'aligned').angularVelocity)
      .toEqual([0, 0, 0]);
    // Deterministik: dua registry sama persis.
    const again = build();
    run(physics, 0.5);
    run(again, 0.5);
    // Samakan langkah pertama physics di atas.
    again.update(1 / 60);
    expect(again.stats()).toEqual(physics.stats());
    // Opposed konvergen ke sejajar, bukan stall di pi.
    run(physics, 1.5);
    const sync = physics.drainSync();
    const load = sync.bodies.find((b) => b.id === 'opposed')!;
    expect(load.rotation![0]).toBeGreaterThan(0.9);
    expect(Math.hypot(...body(physics, 'opposed')
      .angularVelocity)).toBeLessThan(0.5);
    // Sumbu primer exact-z/y konvergen ke sumbu target
    // (kolom X matriks rotasi row-major = r0,r3,r6).
    const exactZ = sync.bodies.find((b) => b.id === 'exact-z')!;
    expect(exactZ.rotation![0]).toBeCloseTo(0, 1);
    expect(exactZ.rotation![3]).toBeCloseTo(0, 1);
    expect(exactZ.rotation![6]).toBeCloseTo(-1, 1);
    const exactY = sync.bodies.find((b) => b.id === 'exact-y')!;
    expect(exactY.rotation![0]).toBeCloseTo(0, 1);
    expect(exactY.rotation![3]).toBeCloseTo(-1, 1);
    expect(exactY.rotation![6]).toBeCloseTo(0, 1);
  });

  it('LinearVelocity: Vector/Plane/Line + PerAxis + RelativeTo attachment', () => {
    const mk = (id: string, x: number,
      props: Record<string, unknown>) => [
      part(id, [x, 60, 0]),
      att(`${id}/att`, id),
      node(`${id}-lv`, 'LinearVelocity', WS, `${id}-lv`, {
        Enabled: true, Visible: false,
        Attachment0: ref(`${id}/att`), Attachment1: ref(null),
        VectorVelocity: v3([0, 0, 0]), PlaneVelocity: v2([0, 0]),
        LineVelocity: 0,
        VelocityConstraintMode: en('VelocityConstraintMode', 'Vector'),
        MaxForce: 100000, ForceLimitsEnabled: true,
        ForceLimitMode: en('ForceLimitMode', 'Magnitude'),
        RelativeTo: en('ActuatorRelativeTo', 'World'),
        LineDirection: v3([1, 0, 0]),
        PrimaryTangentAxis: v3([1, 0, 0]),
        SecondaryTangentAxis: v3([0, 1, 0]),
        ReactionForceEnabled: false,
        ...props,
      }),
    ];
    const physics = new ConstraintPhysics(bundle(
      floor(),
      ...mk('vec', -20, { VectorVelocity: v3([4, 0, 0]) }),
      ...mk('plane', -10, {
        VelocityConstraintMode: en('VelocityConstraintMode', 'Plane'),
        PlaneVelocity: v2([0, 3]),
        PrimaryTangentAxis: v3([1, 0, 0]),
        SecondaryTangentAxis: v3([0, 0, 1]),
      }),
      ...mk('line', 0, {
        VelocityConstraintMode: en('VelocityConstraintMode', 'Line'),
        LineVelocity: 4, LineDirection: v3([0, 1, 0]),
      }),
      ...mk('peraxis', 10, {
        // PerAxis+Vector memakai MaxAxesForce authored;
        // scalar MaxForce kecil harus diabaikan mode ini.
        VectorVelocity: v3([100, 100, 0]), MaxForce: 1,
        MaxAxesForce: v3([300, 300, 0]),
        ForceLimitMode: en('ForceLimitMode', 'PerAxis'),
      }),
    ));
    run(physics, 0.5);
    expect(body(physics, 'vec').velocity[0]).toBeCloseTo(4, 0);
    expect(Math.abs(body(physics, 'vec').velocity[1]))
      .toBeLessThan(1);
    // Plane XZ: Y bebas jatuh, Z mendekati 3.
    expect(body(physics, 'plane').velocity[2]).toBeCloseTo(3, 0);
    expect(body(physics, 'plane').velocity[1]).toBeLessThan(-5);
    // Line Y: X bebas (tetap ~0), Y mendekati 4.
    expect(body(physics, 'line').velocity[1]).toBeCloseTo(4, 0);
    expect(Math.abs(body(physics, 'line').velocity[0]))
      .toBeLessThan(0.5);
    const pa = mover(physics, 'peraxis-lv');
    expect(pa.force[0]).toBeCloseTo(300, 0);
    expect(pa.force[1]).toBeCloseTo(300, 0);
    expect(pa.force[2]).toBe(0);
  });

  it('LinearVelocity PerAxis: limit authored per basis, nol diam, bidang miring tanpa normal', () => {
    const lvNode = (id: string, attId: string,
      props: Record<string, unknown>) => node(
      id, 'LinearVelocity', WS, id, {
        Enabled: true, Visible: false,
        Attachment0: ref(attId), Attachment1: ref(null),
        VectorVelocity: v3([0, 0, 0]), PlaneVelocity: v2([0, 0]),
        LineVelocity: 0,
        VelocityConstraintMode: en('VelocityConstraintMode', 'Vector'),
        // Scalar kecil: harus diabaikan PerAxis Vector/Plane.
        MaxForce: 1, ForceLimitsEnabled: true,
        ForceLimitMode: en('ForceLimitMode', 'PerAxis'),
        RelativeTo: en('ActuatorRelativeTo', 'World'),
        LineDirection: v3([1, 0, 0]),
        PrimaryTangentAxis: v3([1, 0, 0]),
        SecondaryTangentAxis: v3([0, 1, 0]),
        ReactionForceEnabled: false,
        ...props,
      });
    // Basis bidang miring yang sama dengan solver:
    // a1 ternormalisasi, a2 ortogonalisasi Gram-Schmidt.
    const a1 = new THREE.Vector3(1, 1, 0).normalize();
    const a2raw = new THREE.Vector3(0, 1, 1);
    const a2 = a2raw.clone()
      .addScaledVector(a1, -a2raw.dot(a1)).normalize();
    const normal = a1.clone().cross(a2).normalize();
    const planeProps = {
      VelocityConstraintMode: en('VelocityConstraintMode', 'Plane'),
      PlaneVelocity: v2([100, 100]),
      PrimaryTangentAxis: v3([1, 1, 0]),
      SecondaryTangentAxis: v3([0, 1, 1]),
      MaxAxesForce: v3([1, 1, 1]),
    };
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('mixed', [-30, 60, 0]), att('mixed/att', 'mixed'),
      lvNode('mixed-lv', 'mixed/att', {
        VectorVelocity: v3([100, 100, 100]),
        MaxAxesForce: v3([300, 0, 120]),
      }),
      part('basis', [-15, 60, 0]),
      node('basis/att', 'Attachment', 'basis', 'att', {
        CFrame: cf([0, 0, 0], rotZ(90)),
        Position: v3([0, 0, 0]), Visible: false,
      }),
      lvNode('basis-lv', 'basis/att', {
        RelativeTo: en('ActuatorRelativeTo', 'Attachment0'),
        VectorVelocity: v3([100, 100, 0]),
        MaxAxesForce: v3([300, 0, 0]),
      }),
      part('basis1', [-45, 60, 0]), att('basis1/att', 'basis1'),
      part('basis1-anchor', [-45, 70, 0], [2, 2, 2], true),
      node('basis1-anchor/att', 'Attachment', 'basis1-anchor',
        'att', {
          CFrame: cf([0, 0, 0], rotZ(90)),
          Position: v3([0, 0, 0]), Visible: false,
        }),
      lvNode('basis1-lv', 'basis1/att', {
        Attachment1: ref('basis1-anchor/att'),
        RelativeTo: en('ActuatorRelativeTo', 'Attachment1'),
        VectorVelocity: v3([100, 100, 0]),
        MaxAxesForce: v3([300, 0, 0]),
      }),
      part('plane', [0, 60, 0]), att('plane/att', 'plane'),
      lvNode('plane-lv', 'plane/att', {
        ...planeProps, MaxPlanarAxesForce: v2([200, 50]),
      }),
      part('plane-zero', [15, 60, 0]),
      att('plane-zero/att', 'plane-zero'),
      lvNode('plane-zero-lv', 'plane-zero/att', {
        ...planeProps, MaxPlanarAxesForce: v2([0, 180]),
      }),
      part('line-diag', [30, 60, 0]),
      att('line-diag/att', 'line-diag'),
      lvNode('line-diag-lv', 'line-diag/att', {
        VelocityConstraintMode: en('VelocityConstraintMode', 'Line'),
        LineVelocity: 100, LineDirection: v3([1, 1, 0]),
        // Line+PerAxis: scalar MaxForce membatasi magnitudo
        // sepanjang garis diagonal, bukan komponen frame.
        MaxForce: 100, MaxAxesForce: v3([10000, 10000, 10000]),
      }),
    ));
    run(physics, 0.25);
    // Campuran Vector dunia: X/Z jenuh cap authored, Y nol
    // persis (tanpa gaya vertikal, body tetap jatuh).
    const mixed = mover(physics, 'mixed-lv').force;
    expect(mixed[0]).toBeCloseTo(300, 0);
    expect(mixed[1]).toBe(0);
    expect(mixed[2]).toBeCloseTo(120, 0);
    expect(body(physics, 'mixed').velocity[1]).toBeLessThan(-5);
    // Basis Attachment0 rotZ90: cap sumbu lokal X menjadi
    // gaya dunia +Y murni, sumbu lokal Y nol tidak bocor
    // ke dunia X.
    const basis = mover(physics, 'basis-lv').force;
    expect(Math.abs(basis[0])).toBeLessThan(1e-6);
    expect(basis[1]).toBeCloseTo(300, 0);
    expect(Math.abs(basis[2])).toBeLessThan(1e-6);
    // Basis Attachment1 rotZ90 sama: cap lokal X = +Y dunia.
    const basis1 = mover(physics, 'basis1-lv').force;
    expect(Math.abs(basis1[0])).toBeLessThan(1e-6);
    expect(basis1[1]).toBeCloseTo(300, 0);
    expect(Math.abs(basis1[2])).toBeLessThan(1e-6);
    // Bidang miring: komponen tangen jenuh MaxPlanarAxesForce,
    // komponen normal persis nol.
    const plane = new THREE.Vector3(
      ...mover(physics, 'plane-lv').force);
    expect(plane.dot(a1)).toBeCloseTo(200, 0);
    expect(plane.dot(a2)).toBeCloseTo(50, 0);
    expect(Math.abs(plane.dot(normal))).toBeLessThan(1e-4);
    const planeZero = new THREE.Vector3(
      ...mover(physics, 'plane-zero-lv').force);
    expect(Math.abs(planeZero.dot(a1))).toBeLessThan(1e-4);
    expect(planeZero.dot(a2)).toBeCloseTo(180, 0);
    expect(Math.abs(planeZero.dot(normal))).toBeLessThan(1e-4);
    const lineDiag = mover(physics, 'line-diag-lv').force;
    expect(Math.hypot(...lineDiag)).toBeCloseTo(100, 0);
    expect(lineDiag[0]).toBeCloseTo(100 / Math.SQRT2, 0);
    expect(lineDiag[1]).toBeCloseTo(100 / Math.SQRT2, 0);
    expect(lineDiag[2]).toBe(0);
    // Dirty per properti: limit authored baru langsung cap.
    physics.applyDirty([
      dirty('mixed-lv', 'LinearVelocity', WS,
        { Mover: { maxAxesForce: [0, 400, 0] } },
        ['MaxAxesForce'], false, 'mixed-lv'),
      dirty('plane-lv', 'LinearVelocity', WS,
        { Mover: { maxPlanarAxesForce: [0, 90] } },
        ['MaxPlanarAxesForce'], false, 'plane-lv'),
    ]);
    run(physics, 0.1);
    const mixed2 = mover(physics, 'mixed-lv').force;
    expect(mixed2[0]).toBe(0);
    expect(mixed2[1]).toBeCloseTo(400, 0);
    expect(mixed2[2]).toBe(0);
    const plane2 = new THREE.Vector3(
      ...mover(physics, 'plane-lv').force);
    expect(Math.abs(plane2.dot(a1))).toBeLessThan(1e-4);
    expect(plane2.dot(a2)).toBeCloseTo(90, 0);
    expect(Math.abs(plane2.dot(normal))).toBeLessThan(1e-4);
  });

  it('AngularVelocity: target tercapai, MaxTorque 0 = diam, cap torsi', () => {
    const mk = (id: string, x: number, maxTorque: number) => [
      part(id, [x, 60, 0]),
      att(`${id}/att`, id),
      node(`${id}-av`, 'AngularVelocity', WS, `${id}-av`, {
        Enabled: true, Visible: false,
        Attachment0: ref(`${id}/att`), Attachment1: ref(null),
        AngularVelocity: v3([0, 0, 2]), MaxTorque: maxTorque,
        RelativeTo: en('ActuatorRelativeTo', 'World'),
        ReactionTorqueEnabled: false,
      }),
    ];
    const physics = new ConstraintPhysics(bundle(
      floor(),
      ...mk('spin', -10, 10000),
      ...mk('zero', 0, 0),
      ...mk('weak', 10, 10),
    ));
    run(physics, 1);
    expect(body(physics, 'spin').angularVelocity[2])
      .toBeCloseTo(2, 0);
    expect(Math.abs(body(physics, 'zero').angularVelocity[2]))
      .toBeLessThan(0.1);
    expect(Math.abs(mover(physics, 'weak-av').torque[2]))
      .toBeLessThanOrEqual(10);
    expect(body(physics, 'weak').angularVelocity[2])
      .toBeLessThan(1);
  });

  it('lifecycle: anchored diam, reparent storage berhenti, destroy, invalid', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('anchored', [0, 5, 0], [2, 2, 2], true),
      node('anchored/mover', 'BodyVelocity', 'anchored', 'bv', {
        Velocity: v3([0, 10, 0]),
        MaxForce: v3([4000, 4000, 4000]), P: 1250,
      }),
      part('mover-part', [10, 5, 0]),
      node('mover-part/mover', 'BodyPosition', 'mover-part', 'bp', {
        Position: v3([10, 10, 0]),
        MaxForce: v3([4000, 4000, 4000]), P: 10000, D: 1250,
      }),
      // Legacy parent bukan BasePart: invalid + warning.
      node('orphan', 'BodyForce', WS, 'orphan', {
        Force: v3([0, 5000, 0]),
      }),
      part('modern', [20, 5, 0]),
      att('modern/att', 'modern'),
      node('modern-lv', 'LinearVelocity', WS, 'modern-lv', {
        Enabled: false, Visible: false,
        Attachment0: ref('modern/att'), Attachment1: ref(null),
        VectorVelocity: v3([0, 10, 0]), MaxForce: 100000,
        ForceLimitsEnabled: true,
        ForceLimitMode: en('ForceLimitMode', 'Magnitude'),
        RelativeTo: en('ActuatorRelativeTo', 'World'),
        ReactionForceEnabled: false,
      }),
    ));
    let stats = physics.stats();
    expect(mover(physics, 'orphan').warning)
      .toBe('mover-invalid-parent');
    expect(mover(physics, 'modern-lv').warning)
      .toBe('mover-disabled');
    expect(stats.invalidMovers).toBe(1);
    run(physics, 1);
    expect(body(physics, 'anchored').position[1]).toBe(5);
    expect(body(physics, 'mover-part').position[1])
      .toBeGreaterThan(8);
    expect(body(physics, 'modern').position[1]).toBeLessThan(5);
    // Reparent mover ke storage: gaya berhenti, part jatuh.
    physics.applyDirty([dirty(
      'mover-part/mover', 'BodyPosition', 'storage',
      { Mover: {} }, ['Parent'], false, 'bp')]);
    expect(mover(physics, 'mover-part/mover').warning)
      .toBe('mover-outside-workspace');
    const yBefore = body(physics, 'mover-part').position[1];
    run(physics, 0.5);
    expect(body(physics, 'mover-part').position[1])
      .toBeLessThan(yBefore - 1);
    // Kembali ke part: aktif lagi.
    physics.applyDirty([dirty(
      'mover-part/mover', 'BodyPosition', 'mover-part',
      { Mover: {} }, ['Parent'], false, 'bp')]);
    expect(mover(physics, 'mover-part/mover').active).toBe(true);
    // Destroy ancestor part: mover ikut hilang dari registry.
    const moversBefore = physics.stats().movers;
    physics.applyDirty([dirty(
      'mover-part', 'Part', null, {}, ['Destroyed'], true)]);
    expect(physics.stats().movers).toBe(moversBefore - 1);
    expect(physics.stats().moverList
      .some((m) => m.id === 'mover-part/mover')).toBe(false);
    stats = physics.stats();
    expect(stats.movers).toBe(3);
  });

  it('dirty per-property merge: ubah Velocity saja, MaxForce lama bertahan', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('p', [0, 10, 0]),
      node('p/mover', 'BodyVelocity', 'p', 'bv', {
        Velocity: v3([0, 0, 0]),
        MaxForce: v3([10, 10, 10]), P: 1250,
      }),
    ));
    physics.applyDirty([dirty(
      'p/mover', 'BodyVelocity', 'p',
      { Mover: { velocity: [0, 50, 0] } }, ['Velocity'],
      false, 'bv')]);
    run(physics, 0.25);
    // MaxForce 10 lama tetap cap walau Velocity baru besar.
    expect(Math.abs(mover(physics, 'p/mover').force[1]))
      .toBeLessThanOrEqual(10);
    expect(body(physics, 'p').velocity[1]).toBeLessThan(0);
  });

  it('cap mover aktif + karakter endpoint ditolak', () => {
    const instances: BundleInstance[] = [floor(),
      part('p', [0, 10, 0])];
    for (let i = 0; i < 1025; i++) {
      instances.push(node(`p/m${i}`, 'BodyForce', 'p', `m${i}`, {
        Force: v3([0, 1, 0]),
      }));
    }
    const physics = new ConstraintPhysics(bundle(...instances));
    const stats = physics.stats();
    expect(stats.activeMovers).toBe(1024);
    expect(stats.moverList.filter(
      (m) => m.warning === 'mover-cap')).toHaveLength(1);
    // Karakter: Model ber-Humanoid, mover di part-nya invalid.
    const charPhysics = new ConstraintPhysics(bundle(
      floor(),
      node('npc', 'Model', WS, 'npc'),
      node('npc/humanoid', 'Humanoid', 'npc', 'Humanoid', {
        Health: 100, MaxHealth: 100, WalkSpeed: 16,
      }),
      part('npc/hrp', [0, 5, 0], [2, 2, 2], false, 'npc'),
      node('npc/hrp/mover', 'BodyVelocity', 'npc/hrp', 'bv', {
        Velocity: v3([0, 10, 0]),
        MaxForce: v3([4000, 4000, 4000]), P: 1250,
      }),
    ));
    expect(mover(charPhysics, 'npc/hrp/mover').warning)
      .toBe('mover-character-endpoint');
    expect(charPhysics.stats().activeMovers).toBe(0);
  });

  it('Studio: buat delapan kelas mover dengan default Lune', () => {
    const model = new StudioEditModel(bundle(floor()));
    for (const className of MOVER_CLASSES) {
      const id = model.createInstance(className, WS);
      const inst = model.byId(id)!;
      expect(inst.className).toBe(className);
      expect(Object.keys(inst.properties ?? {}).length)
        .toBeGreaterThan(0);
    }
    const bv = model.bundle.instances
      .find((i) => i.className === 'BodyVelocity')!;
    expect(bv.properties).toMatchObject({
      Velocity: { $type: 'Vector3', value: [0, 2, 0] }, P: 1250,
    });
    expect(bv.properties).not.toHaveProperty('Enabled');
    const lv = model.bundle.instances
      .find((i) => i.className === 'LinearVelocity')!;
    expect(lv.properties).toMatchObject({
      MaxAxesForce: { $type: 'Vector3', value: [1000, 1000, 1000] },
      MaxPlanarAxesForce: { $type: 'Vector2', value: [1000, 1000] },
    });
    const align = model.bundle.instances
      .find((i) => i.className === 'AlignPosition')!;
    expect(align.properties).toMatchObject({
      Enabled: true, MaxForce: 10000, Responsiveness: 10,
    });
  });

  const rojoBin = join(homedir(), 'workspace/tools/rojo-lune/rojo');
  const luneBin = join(homedir(), 'workspace/tools/rojo-lune/lune');
  it.skipIf(!existsSync(rojoBin) || !existsSync(luneBin))(
    'save-back Rojo+Lune round-trip fixture mover', async () => {
      const input = structuredClone(fixture) as unknown as PlaytestBundle;
      const exported = await exportBundle(input,
        { format: 'rbxl', rojoPath: rojoBin, lunePath: luneBin }) as {
        bytes: Uint8Array; report: { errors: unknown[] };
      };
      expect(exported.report.errors).toEqual([]);
      expect(exported.bytes.length).toBeGreaterThan(0);
      const dir = mkdtempSync(join(tmpdir(), 'mover-saveback-'));
      const rbxlPath = join(dir, 'place.rbxl');
      writeFileSync(rbxlPath, exported.bytes as never);
      const script = join(dir, 'check.luau');
      writeFileSync(script, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${rbxlPath}"))
local ws = game.Workspace
assert(ws.BodyVelocityPart.BodyVelocityUp.Velocity.Y == 6)
assert(ws.BodyForcePart.BodyForceLift.Force.Y == 1150)
assert(ws.BodyGyroPart.BodyGyroLevel.P == 3000)
assert(ws.BodyPositionPart.BodyPositionHover.Position.Y == 8)
assert(ws.AlignPositionHover.Mode.Name == "OneAttachment")
assert(ws.AlignPositionHover.MaxVelocity == 6)
assert(ws.AlignOrientationLevel.AlignType.Name == "AllAxes")
assert(ws.LinearVelocityUp.VectorVelocity.Y == 5)
assert(ws.LinearVelocityUp.MaxAxesForce == roblox.Vector3.new(111, 222, 333))
assert(ws.LinearVelocityUp.MaxPlanarAxesForce == roblox.Vector2.new(44, 55))
assert(ws.AngularVelocitySpin.AngularVelocity.Z == 3)
assert(ws.AngularVelocitySpin.MaxTorque == 10000)
print("mover-saveback-ok")
`);
      const out = execFileSync(luneBin, ['run', script],
        { encoding: 'utf8' });
      expect(out).toContain('mover-saveback-ok');
    });

  it('Luau mover runtime → WorldBridge → solver, mutasi + destroy', async () => {
    const input = bundle(floor(), part('base', [0, 3, 0]));
    const built = buildScene(input);
    scenes.push(built.scene);
    await built.ready;
    const physics = built.scene.userData
      .constraintPhysics as ConstraintPhysics;
    const output: string[] = [];
    const contexts = await PlaytestContexts.create(input, {
      onOutput: (entry) => {
        if (entry.level === 'error') output.push(entry.message);
      },
    });
    const sink = {
      applyWorldDirty: (entries: readonly DirtyEntry[]) =>
        applyDirtyToScene(built.scene, built.objectsById, entries),
      stepPhysics: (dt: number) => physics.update(dt),
      drainPhysicsSync: () => physics.drainSync(),
    };
    const bridge = new WorldBridge(
      contexts,
      sink as unknown as WorldBridge['renderer'],
      new CharacterController(input));
    await bridge.syncInitial();
    await contexts.server.run(`
      local part = workspace.base
      local bv = Instance.new("BodyVelocity")
      assert(bv:IsA("BodyMover"), "IsA BodyMover")
      assert(bv.Velocity == Vector3.new(0, 2, 0), "default Velocity")
      assert(bv.P == 1250, "default P")
      assert(not pcall(function() return bv.Enabled end),
        "legacy tanpa Enabled")
      bv.Name = "RuntimeBV"
      bv.Velocity = Vector3.new(0, 8, 0)
      bv.MaxForce = Vector3.new(4000, 4000, 4000)
      bv.Parent = part
      local att = Instance.new("Attachment")
      att.Parent = part
      local align = Instance.new("AlignPosition")
      assert(align:IsA("Constraint"), "Align IsA Constraint")
      assert(align.Mode == Enum.PositionAlignmentMode.TwoAttachment,
        "default Mode")
      assert(align.MaxForce == 10000, "default MaxForce")
      align.Name = "RuntimeAlign"
      align.Mode = Enum.PositionAlignmentMode.OneAttachment
      align.Position = Vector3.new(0, 9, 0)
      align.Attachment0 = att
      align.Enabled = false
      align.Parent = workspace
      local lv = Instance.new("LinearVelocity")
      assert(lv.VelocityConstraintMode
        == Enum.VelocityConstraintMode.Vector, "default LV mode")
      assert(lv.ForceLimitMode == Enum.ForceLimitMode.Magnitude,
        "default ForceLimitMode")
      assert(lv.MaxAxesForce == Vector3.new(1000, 1000, 1000),
        "default MaxAxesForce")
      assert(lv.MaxPlanarAxesForce == Vector2.new(1000, 1000),
        "default MaxPlanarAxesForce")
      lv.Name = "RuntimeLV"
      lv.VectorVelocity = Vector3.new(0, 100, 0)
      lv.ForceLimitMode = Enum.ForceLimitMode.PerAxis
      lv.MaxAxesForce = Vector3.new(0, 10, 0)
      lv.MaxPlanarAxesForce = Vector2.new(7, 9)
      lv.Attachment0 = att
      lv.Parent = workspace
      local lvClone = lv:Clone()
      assert(lvClone.MaxAxesForce == lv.MaxAxesForce,
        "Clone MaxAxesForce")
      assert(lvClone.MaxPlanarAxesForce == lv.MaxPlanarAxesForce,
        "Clone MaxPlanarAxesForce")
      lvClone:Destroy()
      local clone = bv:Clone()
      assert(clone.Velocity == bv.Velocity, "Clone Velocity")
      clone:Destroy()
    `, 'mover-runtime');
    await bridge.flushDirty();
    expect(output).toEqual([]);
    expect(physics.stats().movers).toBe(3);
    expect(physics.stats().activeMovers).toBe(2);
    for (let i = 0; i < 60; i++) {
      await bridge.frame(1 / 60, {
        move: { x: 0, z: 0 }, jump: false,
      } as never);
    }
    expect(output).toEqual([]);
    // PerAxis authored dari Luau: gaya Y ter-cap 10 walau
    // target 100, X/Z nol persis.
    const runtimeLv = physics.stats().moverList
      .find((m) => m.name === 'RuntimeLV')!;
    expect(runtimeLv.force[0]).toBe(0);
    expect(runtimeLv.force[1]).toBeCloseTo(10, 0);
    expect(runtimeLv.force[2]).toBe(0);
    await contexts.server.run(`
      workspace.RuntimeLV.MaxAxesForce = Vector3.new(0, 20, 0)
    `, 'mover-lv-mutate');
    for (let i = 0; i < 2; i++) {
      await bridge.frame(1 / 60, {
        move: { x: 0, z: 0 }, jump: false,
      } as never);
    }
    expect(output).toEqual([]);
    expect(physics.stats().moverList
      .find((m) => m.name === 'RuntimeLV')!.force[1])
      .toBeCloseTo(20, 0);
    // Dirty MaxPlanarAxesForce hidup lewat encode Luau:
    // Plane XZ, cap tangen (30,0) lalu mutasi (0,40).
    await contexts.server.run(`
      local lv = workspace.RuntimeLV
      lv.VelocityConstraintMode = Enum.VelocityConstraintMode.Plane
      lv.PlaneVelocity = Vector2.new(100, 100)
      lv.PrimaryTangentAxis = Vector3.new(1, 0, 0)
      lv.SecondaryTangentAxis = Vector3.new(0, 0, 1)
      lv.MaxPlanarAxesForce = Vector2.new(30, 0)
    `, 'mover-lv-plane');
    for (let i = 0; i < 2; i++) {
      await bridge.frame(1 / 60, {
        move: { x: 0, z: 0 }, jump: false,
      } as never);
    }
    expect(output).toEqual([]);
    let planeForce = physics.stats().moverList
      .find((m) => m.name === 'RuntimeLV')!.force;
    expect(planeForce[0]).toBeCloseTo(30, 0);
    expect(planeForce[1]).toBe(0);
    expect(planeForce[2]).toBe(0);
    await contexts.server.run(`
      workspace.RuntimeLV.MaxPlanarAxesForce = Vector2.new(0, 40)
    `, 'mover-lv-plane-mutate');
    for (let i = 0; i < 2; i++) {
      await bridge.frame(1 / 60, {
        move: { x: 0, z: 0 }, jump: false,
      } as never);
    }
    expect(output).toEqual([]);
    planeForce = physics.stats().moverList
      .find((m) => m.name === 'RuntimeLV')!.force;
    expect(planeForce[0]).toBe(0);
    expect(planeForce[1]).toBe(0);
    expect(planeForce[2]).toBeCloseTo(40, 0);
    await contexts.server.run(`
      local part = workspace.base
      assert(part.Position.Y > 6,
        "BodyVelocity mengangkat " .. tostring(part.Position.Y))
      -- Matikan legacy lewat MaxForce nol, nyalakan Align.
      part.RuntimeBV.MaxForce = Vector3.zero
      workspace.RuntimeLV:Destroy()
      workspace.RuntimeAlign.Enabled = true
    `, 'mover-mutate');
    for (let i = 0; i < 60; i++) {
      await bridge.frame(1 / 60, {
        move: { x: 0, z: 0 }, jump: false,
      } as never);
    }
    expect(output).toEqual([]);
    expect(physics.stats().activeMovers).toBe(2);
    await contexts.server.run(`
      local part = workspace.base
      assert(part.Position.Y > 7.5,
        "AlignPosition menahan " .. tostring(part.Position.Y))
      workspace.RuntimeAlign:Destroy()
      part.RuntimeBV:Destroy()
    `, 'mover-destroy');
    await bridge.flushDirty();
    expect(output).toEqual([]);
    expect(physics.stats().movers).toBe(0);
  });
});
