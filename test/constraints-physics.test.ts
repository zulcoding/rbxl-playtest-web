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
  CONSTRAINT_CLASSES, ConstraintPhysics,
} from '../src/physics/constraints';
import {
  applyDirtyToScene, buildScene, disposeScene,
} from '../src/render/scene';
import { StudioEditModel } from '../src/studio/editModel';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import fixture from './fixtures/constraints-physics-bundle.json';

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
const en = (enumName: string, name: string) =>
  ({ $type: 'Enum', value: { enum: enumName, name } });
const ref = (value: string | null) => ({ $type: 'Ref', value });
const cf = (position: [number, number, number]) => ({
  $type: 'CFrame', value: { position, rotation: IDENTITY },
});
function part(
  id: string, position: [number, number, number],
  size: [number, number, number] = [2, 2, 2],
  anchored = false, parentId: string = WS,
  extra: Record<string, unknown> = {},
): BundleInstance {
  return node(id, 'Part', parentId, id, {
    Anchored: anchored, CFrame: cf(position), Size: v3(size),
    Color: { $type: 'Color3', value: [1, 0.6, 0.2] },
    Material: en('Material', 'SmoothPlastic'), ...extra,
  });
}
function att(
  id: string, parentId: string,
  position: [number, number, number] = [0, 0, 0],
): BundleInstance {
  return node(id, 'Attachment', parentId, id, {
    CFrame: cf(position), Position: v3(position), Visible: false,
  });
}
function bundle(...instances: BundleInstance[]): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'Constraints', exportedAt: '',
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
function cons(physics: ConstraintPhysics, id: string) {
  return physics.stats().constraintList.find((c) => c.id === id)!;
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

describe('Constraint physics lokal (ADR-0053)', () => {
  it('fixture: sembilan constraint aktif, capture 1 detik deterministik', () => {
    const input = structuredClone(fixture) as unknown as PlaytestBundle;
    expect(validateBundleSemantics(input)).toEqual([]);
    const physics = new ConstraintPhysics(input);
    let stats = physics.stats();
    expect(stats.constraints).toBe(9);
    expect(stats.activeConstraints).toBe(9);
    expect(stats.invalidConstraints).toBe(0);
    expect(stats.dynamicBodies).toBe(11);
    physics.setCaptureMode(true);
    physics.update(1); // frozen: tidak maju dari update render
    expect(physics.stats().steps).toBe(0);
    physics.advanceCapture();
    physics.advanceCapture(); // tepat sekali
    stats = physics.stats();
    expect(stats.steps).toBe(60);
    expect(stats.simTime).toBeCloseTo(1);
    expect(stats.captureAdvanced).toBe(true);
    const byName = new Map(
      stats.constraintList.map((c) => [c.name, c]));
    expect(byName.get('Weld')!.currentLength).toBeCloseTo(2.2, 2);
    expect(byName.get('HingeServo')!.currentAngle)
      .toBeGreaterThan(50);
    expect(byName.get('HingeServo')!.currentAngle)
      .toBeLessThan(75);
    expect(byName.get('HingeServo')!.currentLength)
      .toBeLessThan(0.01);
    expect(byName.get('Spring')!.currentLength)
      .toBeGreaterThan(3.1);
    expect(byName.get('Spring')!.currentLength)
      .toBeLessThan(3.7);
    expect(byName.get('Rope')!.currentLength).toBeCloseTo(5, 3);
    expect(byName.get('Rod')!.currentLength)
      .toBeCloseTo(Math.hypot(2, 3.5), 3);
    expect(byName.get('BallSocket')!.currentLength)
      .toBeLessThan(0.05);
    expect(byName.get('PrismaticServo')!.currentPosition)
      .toBeGreaterThan(3.5);
    expect(byName.get('CylindricalServo')!.currentPosition)
      .toBeGreaterThan(2.6);
    expect(byName.get('CylindricalServo')!.currentAngle)
      .toBeGreaterThan(80);
    const bodies = new Map(stats.bodyList.map((b) => [b.name, b]));
    expect(bodies.get('WeldA')!.position[1]).toBeCloseTo(1, 2);
    expect(bodies.get('WeldB')!.position[1]).toBeCloseTo(3.2, 2);
    expect(bodies.get('FreeFall')!.position[1]).toBeCloseTo(1, 2);
    expect(Math.abs(bodies.get('TorquePart')!.angularVelocity[2]))
      .toBeGreaterThan(1);
    // Determinisme: registry kedua, langkah sama, hasil sama persis.
    const again = new ConstraintPhysics(
      structuredClone(fixture) as unknown as PlaytestBundle);
    again.setCaptureMode(true);
    again.advanceCapture();
    expect(again.stats()).toEqual(stats);
  });

  it('scene accounting: constraint nonRendered tepat sekali + warning invalid', async () => {
    const input = structuredClone(fixture) as unknown as PlaytestBundle;
    const built = buildScene(input);
    scenes.push(built.scene);
    await built.ready;
    const report = built.report;
    expect(report.rendered + report.fallback + report.nonRendered)
      .toBe(report.total);
    for (const className of CONSTRAINT_CLASSES) {
      expect(report.byClass[className]).toEqual({
        rendered: 0, fallback: 0, nonRendered: 1,
      });
    }
    expect(report.localConstraintsActive).toBe(9);
    expect(report.dynamicBodies).toBe(11);
    expect(report.warnings.map((w) => w.code))
      .not.toContain('unsupported-class');
    const physics = built.scene.userData
      .constraintPhysics as ConstraintPhysics;
    physics.setCaptureMode(true);
    physics.advanceCapture();
    const hingeArm = built.objectsById.get('game/workspace/hinge-arm')!;
    expect(hingeArm.position.z).toBeGreaterThan(1);
    const prism = built.objectsById.get('game/workspace/prism-slider')!;
    expect(prism.position.x).toBeGreaterThan(12.5);
    // Runtime constraint invalid: total naik sekali, warning muncul,
    // destroy menurunkan lagi.
    const totalBefore = report.total;
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('runtime-hinge', 'HingeConstraint', 'game/workspace', {
        Constraint: { enabled: true },
      }, ['Parent', 'Enabled'], false, 'RuntimeHinge'),
    ]);
    expect(report.total).toBe(totalBefore + 1);
    expect(report.byClass.HingeConstraint!.nonRendered).toBe(2);
    expect(report.warnings.some((w) =>
      w.code === 'constraint-invalid-endpoint'
      && w.instanceId === 'runtime-hinge')).toBe(true);
    applyDirtyToScene(built.scene, built.objectsById, [
      dirty('runtime-hinge', 'HingeConstraint', null, {},
        ['Destroyed'], true, 'RuntimeHinge'),
    ]);
    expect(report.total).toBe(totalBefore);
    expect(report.byClass.HingeConstraint!.nonRendered).toBe(1);
    expect(report.warnings.some((w) =>
      w.instanceId === 'runtime-hinge')).toBe(false);
  });

  it('gravitasi, lantai AABB, anchored diam, fallen', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('fall', [0, 8, 0]),
      part('anchored', [5, 8, 0], [2, 2, 2], true),
      part('pit', [20, -600, 0]),
    ));
    run(physics, 1);
    expect(body(physics, 'fall').position[1]).toBeCloseTo(1, 2);
    expect(Math.abs(body(physics, 'fall').velocity[1]))
      .toBeLessThan(0.5);
    const sync = physics.drainSync();
    expect(sync.bodies.find((b) => b.id === 'pit')!.fallen).toBe(true);
    expect(physics.drainSync().bodies).toEqual([]);
  });

  it('weld: relatif tetap, anchored mem-pin, disable memisah, assembly mass', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('a', [0, 6, 0]),
      part('b', [0, 8.2, 0]),
      node('weld', 'WeldConstraint', WS, 'weld', {
        Enabled: true, Part0: ref('a'), Part1: ref('b'),
      }),
    ));
    run(physics, 1);
    expect(body(physics, 'a').position[1]).toBeCloseTo(1, 2);
    expect(body(physics, 'b').position[1]).toBeCloseTo(3.2, 2);
    expect(body(physics, 'a').assemblyMass).toBeCloseTo(11.2);
    physics.applyDirty([dirty('weld', 'WeldConstraint', WS, {
      Constraint: { enabled: false },
    }, ['Enabled'])]);
    expect(cons(physics, 'weld').active).toBe(false);
    expect(cons(physics, 'weld').warning).toBe('constraint-disabled');
    run(physics, 0.5);
    expect(body(physics, 'b').position[1]).toBeLessThan(3.1);
  });

  it('metadata assembly: antre pose-independent old/new/split/anchored (Dot PR83)', () => {
    // Semua anchored: tidak ada langkah/pose yang bisa menyeret
    // readback; Mass/AssemblyMass/AssemblyRootPart harus tetap
    // diterbitkan ulang tiap topologi/massa berubah.
    const physics = new ConstraintPhysics(bundle(
      part('a', [0, 6, 0], [2, 2, 2], true),
      part('b', [0, 9, 0], [2, 2, 4], true),
      part('c', [5, 6, 0], [2, 2, 2], true),
      node('weld', 'WeldConstraint', WS, 'weld', {
        Enabled: true, Part0: ref('a'), Part1: ref('b'),
      }),
    ));
    const byId = (sync: ReturnType<ConstraintPhysics['drainSync']>) =>
      new Map(sync.bodies.map((entry) => [entry.id, entry]));
    let sync = byId(physics.drainSync());
    expect(sync.get('a')!.assemblyMass).toBeCloseTo(16.8);
    expect(sync.get('a')!.assemblyRootId).toBe('a');
    expect(sync.get('b')!.assemblyMass).toBeCloseTo(16.8);
    expect(sync.get('c')!.assemblyMass).toBeCloseTo(5.6);
    expect(physics.drainSync().bodies).toEqual([]);
    // Endpoint diganti b -> c: member lama (b) DAN baru (a,c)
    // sama-sama antre, tanpa pose (position absen).
    physics.applyDirty([dirty('weld', 'WeldConstraint', WS, {
      Constraint: { part1Id: 'c' },
    }, ['Part1'])]);
    sync = byId(physics.drainSync());
    expect([...sync.keys()].sort()).toEqual(['a', 'b', 'c']);
    for (const entry of sync.values()) {
      expect(entry.position).toBeUndefined();
      expect(entry.rotation).toBeUndefined();
    }
    expect(sync.get('a')!.assemblyMass).toBeCloseTo(11.2);
    expect(sync.get('a')!.assemblyRootId).toBe('a');
    expect(sync.get('b')!.mass).toBeCloseTo(11.2);
    expect(sync.get('b')!.assemblyMass).toBeCloseTo(11.2);
    expect(sync.get('b')!.assemblyRootId).toBe('b');
    expect(sync.get('c')!.assemblyMass).toBeCloseTo(11.2);
    expect(sync.get('c')!.assemblyRootId).toBe('a');
    // Split saat keduanya anchored: tidak ada pose dinamis,
    // metadata tetap harus sampai.
    physics.applyDirty([dirty('weld', 'WeldConstraint', WS, {
      Constraint: { enabled: false },
    }, ['Enabled'])]);
    sync = byId(physics.drainSync());
    expect([...sync.keys()].sort()).toEqual(['a', 'c']);
    expect(sync.get('a')!.assemblyMass).toBeCloseTo(5.6);
    expect(sync.get('a')!.assemblyRootId).toBe('a');
    expect(sync.get('c')!.assemblyMass).toBeCloseTo(5.6);
    expect(sync.get('c')!.assemblyRootId).toBe('c');
    // Weld hidup lagi + a unanchor satu batch: root pindah ke
    // member anchored (c) untuk kedua member, sebelum langkah.
    physics.applyDirty([
      dirty('weld', 'WeldConstraint', WS, {
        Constraint: { enabled: true },
      }, ['Enabled']),
      dirty('a', 'Part', WS, {
        Physics: { anchored: false },
      }, ['Anchored']),
    ]);
    sync = byId(physics.drainSync());
    expect([...sync.keys()].sort()).toEqual(['a', 'c']);
    expect(sync.get('a')!.assemblyRootId).toBe('c');
    expect(sync.get('c')!.assemblyRootId).toBe('c');
    expect(sync.get('a')!.assemblyMass).toBeCloseTo(11.2);
    // Re-anchor + split satu batch: kembali assembly sendiri.
    physics.applyDirty([
      dirty('a', 'Part', WS, {
        Physics: { anchored: true },
      }, ['Anchored']),
      dirty('weld', 'WeldConstraint', WS, {
        Constraint: { enabled: false },
      }, ['Enabled']),
    ]);
    sync = byId(physics.drainSync());
    expect([...sync.keys()].sort()).toEqual(['a', 'c']);
    expect(sync.get('a')!.assemblyMass).toBeCloseTo(5.6);
    expect(sync.get('a')!.assemblyRootId).toBe('a');
    expect(sync.get('c')!.assemblyRootId).toBe('c');
    // Body anchored runtime baru: metadata terbit tanpa pose.
    physics.applyDirty([dirty('d', 'Part', WS, {
      CFrame: { position: [9, 6, 0], rotation: IDENTITY },
      Size: [2, 2, 2], Physics: { anchored: true },
    }, ['Parent', 'CFrame', 'Size', 'Anchored'])]);
    sync = byId(physics.drainSync());
    expect([...sync.keys()]).toEqual(['d']);
    expect(sync.get('d')!.position).toBeUndefined();
    expect(sync.get('d')!.mass).toBeCloseTo(5.6);
    expect(sync.get('d')!.assemblyRootId).toBe('d');
    // Massa berubah (Size): member sendiri antre ulang.
    physics.applyDirty([dirty('b', 'Part', WS, {
      Size: [4, 2, 4],
    }, ['Size'])]);
    sync = byId(physics.drainSync());
    expect([...sync.keys()]).toEqual(['b']);
    expect(sync.get('b')!.mass).toBeCloseTo(22.4);
    expect(sync.get('b')!.assemblyMass).toBeCloseTo(22.4);
    // Destroy weld aktif: kedua member lama antre sebagai split.
    physics.applyDirty([dirty('weld', 'WeldConstraint', WS, {
      Constraint: { enabled: true },
    }, ['Enabled'])]);
    physics.drainSync();
    physics.applyDirty([dirty('weld', 'WeldConstraint', null, {},
      ['Destroyed'], true)]);
    sync = byId(physics.drainSync());
    expect([...sync.keys()].sort()).toEqual(['a', 'c']);
    expect(sync.get('a')!.assemblyMass).toBeCloseTo(5.6);
    expect(sync.get('c')!.assemblyRootId).toBe('c');
  });

  it('hinge motor + limit, spring cap/limit, rope slack+winch, rod limit', () => {
    const hinge = new ConstraintPhysics(bundle(
      part('base', [0, 6, -2], [1, 1, 1], true),
      att('base/att', 'base', [0, 0, 2]),
      part('arm', [0, 8, 0], [1, 4, 1]),
      att('arm/att', 'arm', [0, -2, 0]),
      node('hinge', 'HingeConstraint', WS, 'hinge', {
        Enabled: true,
        Attachment0: ref('base/att'), Attachment1: ref('arm/att'),
        ActuatorType: en('ActuatorType', 'Motor'),
        AngularSpeed: 1, MotorMaxTorque: 100000,
        LimitsEnabled: true, LowerAngle: -30, UpperAngle: 30,
      }),
    ));
    run(hinge, 1);
    expect(cons(hinge, 'hinge').currentAngle).toBeLessThanOrEqual(31);
    expect(cons(hinge, 'hinge').currentAngle).toBeGreaterThan(20);
    expect(cons(hinge, 'hinge').currentLength).toBeLessThan(0.05);

    const spring = new ConstraintPhysics(bundle(
      part('anchor', [0, 10, 0], [1, 1, 1], true),
      att('anchor/att', 'anchor'),
      part('mass', [0, 6, 0]),
      att('mass/att', 'mass'),
      node('spring', 'SpringConstraint', WS, 'spring', {
        Enabled: true,
        Attachment0: ref('anchor/att'),
        Attachment1: ref('mass/att'),
        FreeLength: 2, Stiffness: 100000, Damping: 100,
        LimitsEnabled: true, MinLength: 1, MaxLength: 3,
      }),
    ));
    run(spring, 1);
    expect(cons(spring, 'spring').currentLength)
      .toBeLessThanOrEqual(3.05);

    const rope = new ConstraintPhysics(bundle(
      part('anchor', [0, 10, 0], [1, 1, 1], true),
      att('anchor/att', 'anchor'),
      part('mass', [0, 8, 0]),
      att('mass/att', 'mass'),
      node('rope', 'RopeConstraint', WS, 'rope', {
        Enabled: true,
        Attachment0: ref('anchor/att'),
        Attachment1: ref('mass/att'),
        Length: 6, WinchEnabled: true, WinchTarget: 2,
        WinchSpeed: 4, WinchForce: 100000,
        WinchResponsiveness: 45,
      }),
    ));
    run(rope, 1.5);
    expect(cons(rope, 'rope').currentLength).toBeLessThan(3.2);
    expect(cons(rope, 'rope').currentLength).toBeGreaterThan(1.5);
  });

  it('ballsocket swing/twist limit, prismatic motor, cylindrical inclination, torque RelativeTo', () => {
    const ball = new ConstraintPhysics(bundle(
      part('anchor', [0, 10, 0], [1, 1, 1], true),
      att('anchor/att', 'anchor'),
      part('mass', [3, 7, 0]),
      att('mass/att', 'mass', [-3, 3, 0]),
      node('ball', 'BallSocketConstraint', WS, 'ball', {
        Enabled: true,
        Attachment0: ref('anchor/att'),
        Attachment1: ref('mass/att'),
        LimitsEnabled: true, UpperAngle: 20,
        TwistLimitsEnabled: true,
        TwistLowerAngle: -10, TwistUpperAngle: 10,
        MaxFrictionTorque: 1000,
      }),
    ));
    run(ball, 1);
    expect(cons(ball, 'ball').currentLength).toBeLessThan(0.05);
    expect(cons(ball, 'ball').currentAngle).toBeLessThanOrEqual(25);

    const prism = new ConstraintPhysics(bundle(
      part('base', [0, 6, -2], [1, 1, 1], true),
      att('base/att', 'base', [0, 0, 2]),
      part('slider', [0, 6, 0]),
      att('slider/att', 'slider'),
      node('prism', 'PrismaticConstraint', WS, 'prism', {
        Enabled: true,
        Attachment0: ref('base/att'),
        Attachment1: ref('slider/att'),
        ActuatorType: en('ActuatorType', 'Motor'),
        Speed: 2, MotorMaxForce: 100000,
        LimitsEnabled: true, LowerLimit: -1, UpperLimit: 3,
      }),
    ));
    run(prism, 2);
    expect(cons(prism, 'prism').currentPosition)
      .toBeLessThanOrEqual(3.05);
    expect(body(prism, 'slider').position[1]).toBeCloseTo(6, 1);

    const torque = new ConstraintPhysics(bundle(
      part('spinner', [0, 20, 0]),
      att('spinner/att', 'spinner'),
      node('torque', 'Torque', WS, 'torque', {
        Enabled: true, Attachment0: ref('spinner/att'),
        RelativeTo: en('ActuatorRelativeTo', 'Attachment0'),
        Torque: v3([0, 0, 100]),
      }),
    ));
    run(torque, 0.25);
    expect(body(torque, 'spinner').angularVelocity[2])
      .toBeGreaterThan(1);
    // RelativeTo Attachment1 tanpa Attachment1 = invalid jujur.
    torque.applyDirty([dirty('torque', 'Torque', WS, {
      Constraint: { relativeTo: 'Attachment1' },
    }, ['RelativeTo'])]);
    expect(cons(torque, 'torque').warning)
      .toBe('constraint-invalid-endpoint');
  });

  it('lifecycle dirty: late ref, reparent storage, destroy endpoint, per-property merge', () => {
    const physics = new ConstraintPhysics(bundle(
      floor(),
      part('a', [0, 6, 0]),
      part('b', [0, 8.2, 0]),
      node('weld', 'WeldConstraint', WS, 'weld', {
        Enabled: true, Part0: ref('a'),
      }),
    ));
    expect(cons(physics, 'weld').warning)
      .toBe('constraint-invalid-endpoint');
    // Entry Color saja dengan props basi tidak menimpa apa pun.
    physics.applyDirty([dirty('weld', 'WeldConstraint', WS, {
      Constraint: { enabled: false, part0Id: 'b' },
    }, ['Color'])]);
    expect(cons(physics, 'weld').warning)
      .toBe('constraint-invalid-endpoint');
    physics.applyDirty([dirty('weld', 'WeldConstraint', WS, {
      Constraint: { part1Id: 'b' },
    }, ['Part1'])]);
    expect(cons(physics, 'weld').active).toBe(true);
    physics.applyDirty([dirty('weld', 'WeldConstraint', 'storage', {
      Constraint: {},
    }, ['Parent'])]);
    expect(cons(physics, 'weld').warning)
      .toBe('constraint-outside-workspace');
    physics.applyDirty([dirty('weld', 'WeldConstraint', WS, {
      Constraint: {},
    }, ['Parent'])]);
    expect(cons(physics, 'weld').active).toBe(true);
    physics.applyDirty([dirty('b', 'Part', null, {}, ['Destroyed'], true)]);
    expect(cons(physics, 'weld').warning)
      .toBe('constraint-invalid-endpoint');
    physics.applyDirty([dirty('weld', 'WeldConstraint', null, {},
      ['Destroyed'], true)]);
    expect(physics.stats().constraints).toBe(0);
  });

  it('karakter/NPC dan storage dikecualikan; cap body/constraint', () => {
    const npc = [
      node('npc', 'Model', WS, 'npc'),
      node('npc/humanoid', 'Humanoid', 'npc', 'Humanoid'),
      part('npc/torso', [0, 6, 0], [2, 2, 1], false, 'npc'),
      att('npc/torso/att', 'npc/torso'),
    ];
    const physics = new ConstraintPhysics(bundle(
      floor(), ...npc,
      part('anchor', [5, 10, 0], [1, 1, 1], true),
      att('anchor/att', 'anchor'),
      node('rope', 'RopeConstraint', WS, 'rope', {
        Enabled: true, Attachment0: ref('anchor/att'),
        Attachment1: ref('npc/torso/att'), Length: 5,
      }),
      part('stored', [10, 6, 0], [2, 2, 2], false, 'storage'),
    ));
    run(physics, 0.5);
    expect(cons(physics, 'rope').warning)
      .toBe('constraint-character-endpoint');
    expect(physics.stats().bodyList
      .find((b) => b.id === 'stored')).toBeUndefined();
    expect(physics.stats().dynamicBodies).toBe(0);

    const many: BundleInstance[] = [floor()];
    for (let i = 0; i < 520; i++) {
      many.push(part(`p${i}`, [i * 3, 6, 0]));
    }
    const capped = new ConstraintPhysics(bundle(...many));
    expect(capped.stats().dynamicBodies).toBe(512);
    expect(capped.stats().cappedBodies).toBe(8);
  });

  it('regresi Sol: rod raksasa, capped endpoint, prismatic rotasi, restitusi, velocity topologi', () => {
    // Rod Length 1e20 tidak hang broadphase (clamp + grid guard).
    const huge = new ConstraintPhysics(bundle(
      part('anchor', [0, 10, 0], [2, 2, 2], true),
      part('mass', [5, 10, 0]),
      att('ha0', 'anchor'), att('ha1', 'mass'),
      node('rod', 'RodConstraint', WS, 'rod', {
        Enabled: true, Attachment0: ref('ha0'),
        Attachment1: ref('ha1'), Length: 1e20,
      }),
    ));
    run(huge, 0.25);
    expect(Number.isFinite(body(huge, 'mass').position[0])).toBe(true);
    expect(Math.abs(body(huge, 'mass').position[0]))
      .toBeLessThan(20000);
    // Endpoint capped: joint nonaktif eksplisit, bukan anchor diam.
    const many: BundleInstance[] = [
      part('first', [0, 10, 0]),
    ];
    for (let i = 0; i < 512; i++) {
      many.push(part(`fill${i}`, [i * 3, 30, 20]));
    }
    many.push(node('capweld', 'WeldConstraint', WS, 'capweld', {
      Enabled: true, Part0: ref('first'), Part1: ref('fill511'),
    }));
    const capped = new ConstraintPhysics(bundle(...many));
    expect(cons(capped, 'capweld').active).toBe(false);
    expect(cons(capped, 'capweld').warning).toBe('constraint-cap');
    // Prismatic attachment1 lokal rotasi 90deg: body tidak ikut
    // berputar dua kali; slider tetap di sumbu.
    const rotCf = {
      $type: 'CFrame',
      value: { position: [0, 0, 0], rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0] },
    };
    const prism = new ConstraintPhysics(bundle(
      part('base', [0, 10, -2], [2, 2, 2], true),
      part('slider', [0, 10, 0]),
      att('pa0', 'base', [0, 0, 2]),
      node('pa1', 'Attachment', 'slider', 'pa1', {
        CFrame: rotCf, Visible: false,
      }),
      node('prism', 'PrismaticConstraint', WS, 'prism', {
        Enabled: true, Attachment0: ref('pa0'),
        Attachment1: ref('pa1'), ActuatorType: en('ActuatorType', 'Motor'),
        Speed: 3, MotorMaxForce: 100000,
        LimitsEnabled: true, LowerLimit: -1, UpperLimit: 4,
        Restitution: 0,
      }),
    ));
    run(prism, 0.5);
    expect(cons(prism, 'prism').currentPosition).toBeGreaterThan(1);
    expect(Math.abs(body(prism, 'slider').position[1] - 10))
      .toBeLessThan(0.5);
    // Restitusi limit: slider di limit atas, velocity keluar,
    // harus memantul masuk (velocity negatif sesudah langkah).
    const bounce = new ConstraintPhysics(bundle(
      part('bbase', [0, 10, -2], [2, 2, 2], true),
      part('bslider', [3, 10, 0], [2, 2, 2], false, WS, {
        Velocity: v3([10, 0, 0]),
      }),
      att('ba0', 'bbase', [0, 0, 2]), att('ba1', 'bslider'),
      node('bprism', 'PrismaticConstraint', WS, 'bprism', {
        Enabled: true, Attachment0: ref('ba0'),
        Attachment1: ref('ba1'), LimitsEnabled: true,
        LowerLimit: -5, UpperLimit: 3, Restitution: 1,
      }),
    ));
    run(bounce, 1 / 60);
    expect(body(bounce, 'bslider').velocity[0]).toBeLessThan(-1);
    // Velocity assembly sesudah topologi batch yang sama:
    // weld disable + velocity write satu flush tidak menyeret B.
    const topo = new ConstraintPhysics(bundle(
      floor(),
      part('ta', [0, 10, 0]), part('tb', [0, 12.2, 0]),
      node('tweld', 'WeldConstraint', WS, 'tweld', {
        Enabled: true, Part0: ref('ta'), Part1: ref('tb'),
      }),
    ));
    topo.applyDirty([
      dirty('tweld', 'WeldConstraint', WS,
        { Constraint: { enabled: false } }, ['Enabled']),
      dirty('ta', 'Part', WS,
        { Physics: { velocity: [7, 0, 0] } },
        ['AssemblyLinearVelocity']),
    ]);
    expect(body(topo, 'ta').velocity[0]).toBeCloseTo(7);
    expect(body(topo, 'tb').velocity[0]).toBeCloseTo(0);
  });

  it('benchmark solver CPU: fixture + contact-heavy + dirty churn', () => {
    const measure = (label: string, fn: () => void, samples = 30) => {
      const times: number[] = [];
      for (let i = 0; i < samples; i++) {
        const start = performance.now();
        fn();
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      const median = times[Math.floor(times.length / 2)]!;
      const p95 = times[Math.min(times.length - 1,
        Math.floor(times.length * 0.95))]!;
      console.log(
        `benchmark ${label}: median ${median.toFixed(3)}ms `
        + `p95 ${p95.toFixed(3)}ms per fixed-step`);
      return { median, p95 };
    };
    const fixturePhysics = new ConstraintPhysics(
      structuredClone(fixture) as unknown as PlaytestBundle);
    const fixtureBench = measure('fixture-9-constraint',
      () => fixturePhysics.update(1 / 60));
    expect(fixtureBench.p95).toBeLessThan(50);
    const many: BundleInstance[] = [floor()];
    for (let i = 0; i < 200; i++) {
      many.push(part(`stack${i}`,
        [(i % 20) * 2.1 - 20, 1 + Math.floor(i / 20) * 2.1, 0]));
    }
    const contactPhysics = new ConstraintPhysics(bundle(...many));
    const contactBench = measure('contact-200-body',
      () => contactPhysics.update(1 / 60));
    expect(contactBench.p95).toBeLessThan(500); // bound longgar: timing shared-machine
    let enabled = false;
    const churnBench = measure('dirty-toggle-weld', () => {
      enabled = !enabled;
      fixturePhysics.applyDirty([dirty(
        'game/workspace/weld', 'WeldConstraint', 'game/workspace',
        { Constraint: { enabled } }, ['Enabled'])]);
    });
    expect(churnBench.p95).toBeLessThan(50);
  });

  it('Studio: buat sembilan kelas constraint dengan default', () => {
    const model = new StudioEditModel(bundle(floor()));
    for (const className of CONSTRAINT_CLASSES) {
      const id = model.createInstance(className, WS);
      const inst = model.byId(id)!;
      expect(inst.className).toBe(className);
      expect(inst.properties).toMatchObject({ Enabled: true });
    }
    const torque = model.bundle.instances
      .find((i) => i.className === 'Torque')!;
    expect(torque.properties).toMatchObject({
      Torque: { $type: 'Vector3', value: [0, 0, 0] },
    });
  });

  const rojoBin = join(homedir(), 'workspace/tools/rojo-lune/rojo');
  const luneBin = join(homedir(), 'workspace/tools/rojo-lune/lune');
  it.skipIf(!existsSync(rojoBin) || !existsSync(luneBin))(
    'save-back Rojo+Lune round-trip fixture constraint', async () => {
    const rojo = rojoBin;
    const lune = luneBin;
    const input = structuredClone(fixture) as unknown as PlaytestBundle;
    const exported = await exportBundle(input,
      { format: 'rbxl', rojoPath: rojo, lunePath: lune }) as {
      bytes: Uint8Array; report: { errors: unknown[] };
    };
    expect(exported.report.errors).toEqual([]);
    expect(exported.bytes.length).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), 'constraint-saveback-'));
    const rbxlPath = join(dir, 'place.rbxl');
    writeFileSync(rbxlPath, exported.bytes as never);
    const script = join(dir, 'check.luau');
    writeFileSync(script, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${rbxlPath}"))
local ws = game.Workspace
assert(ws.HingeServo.ActuatorType.Name == "Servo")
assert(ws.HingeServo.TargetAngle == 60)
assert(ws.Spring.Stiffness == 800)
assert(ws.Rope.Length == 5)
assert(ws.PrismaticServo.TargetPosition == 4)
assert(ws.CylindricalServo.AngularActuatorType.Name == "Servo")
assert(ws.TorqueZ.RelativeTo.Name == "World")
assert(ws.TorqueZ.Torque.Z == 250)
print("constraint-saveback-ok")
`);
    const out = execFileSync(lune, ['run', script],
      { encoding: 'utf8' });
    expect(out).toContain('constraint-saveback-ok');
  });
});

it('Luau constraint runtime → WorldBridge → solver → readback Current*/velocity', async () => {
  const input = structuredClone(fixture) as unknown as PlaytestBundle;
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
  await contexts.runBundleScripts();
  await bridge.flushDirty();
  await contexts.server.run(`
    local hinge = workspace.HingeServo
    assert(hinge:IsA("Constraint"), "IsA Constraint")
    assert(hinge.ActuatorType == Enum.ActuatorType.Servo)
    assert(not pcall(function() hinge.CurrentAngle = 5 end),
      "CurrentAngle read-only")
    local part = Instance.new("Part")
    part.Name = "RuntimeBall"
    part.Size = Vector3.new(2, 2, 2)
    part.CFrame = CFrame.new(0, 12, 12)
    part.Anchored = false
    part.Parent = workspace
    part.AssemblyLinearVelocity = Vector3.new(3, 0, 0)
    assert(part.Velocity.X == 3, "Velocity alias")
    part.Velocity = Vector3.new(0, 5, 0)
    assert(part.AssemblyLinearVelocity.Y == 5, "Assembly alias")
    assert(not pcall(function() part.Mass = 1 end), "Mass read-only")
    local att = Instance.new("Attachment")
    att.Parent = part
    assert(att.WorldPosition.Y == 12, "Attachment WorldPosition")
    assert(math.abs(att.Axis.X - 1) < 0.001, "Attachment Axis")
    local torque = Instance.new("Torque")
    torque.Name = "RuntimeTorque"
    torque.Attachment0 = att
    torque.RelativeTo = Enum.ActuatorRelativeTo.World
    torque.Torque = Vector3.new(0, 0, 200)
    torque.Parent = workspace
    local clone = hinge:Clone()
    assert(clone.Attachment0 == hinge.Attachment0, "Clone ref luar")
    clone:Destroy()
  `, 'constraint-runtime');
  await bridge.flushDirty();
  expect(physics.stats().constraints).toBe(10);
  expect(physics.stats().activeConstraints).toBe(10);
  for (let i = 0; i < 30; i++) {
    await bridge.frame(1 / 60, {
      move: { x: 0, z: 0 }, jump: false,
    } as never);
  }
  expect(output).toEqual([]);
  await contexts.server.run(`
    local hinge = workspace.HingeServo
    assert(hinge.CurrentAngle > 10, "CurrentAngle readback "
      .. tostring(hinge.CurrentAngle))
    local spring = workspace.Spring
    assert(spring.CurrentLength > 2, "CurrentLength readback")
    local prism = workspace.PrismaticServo
    assert(prism.CurrentPosition > 0.5, "CurrentPosition readback")
    local ball = workspace.RuntimeBall
    assert(ball.AssemblyMass > 0, "AssemblyMass readback")
    assert(ball.AssemblyRootPart == ball, "AssemblyRootPart")
    assert(ball.Position.Y < 12, "CFrame readback jatuh")
  `, 'constraint-readback');
  expect(output).toEqual([]);
});

it('Luau assembly readback dua konteks + SecondaryAxis preserve (Dot PR83)', async () => {
  const input = bundle(
    part('a', [0, 6, 0], [2, 2, 2], true),
    part('b', [0, 8.2, 0], [2, 2, 2], true),
    node('a/att', 'Attachment', 'a', 'att', {
      CFrame: cf([0, 0, 0]), Position: v3([0, 0, 0]),
      Visible: false,
    }),
    node('weld', 'WeldConstraint', WS, 'weld', {
      Enabled: true, Part0: ref('a'), Part1: ref('b'),
    }),
  );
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
  const frame = () => bridge.frame(1 / 60, {
    move: { x: 0, z: 0 }, jump: false,
  } as never);
  const assertBoth = async (source: string, label: string) => {
    await contexts.server.run(source, `${label}-server`);
    await contexts.client.run(source, `${label}-client`);
    expect(output).toEqual([]);
  };
  await frame();
  await assertBoth(`
    local a, b = workspace.a, workspace.b
    assert(math.abs(a.Mass - 5.6) < 0.001, "Mass a")
    assert(math.abs(a.AssemblyMass - 11.2) < 0.001,
      "AssemblyMass weld a " .. tostring(a.AssemblyMass))
    assert(math.abs(b.AssemblyMass - 11.2) < 0.001,
      "AssemblyMass weld b")
    assert(a.AssemblyRootPart == a, "root weld a")
    assert(b.AssemblyRootPart == a, "root weld b")
  `, 'assembly-welded');
  // Split saat keduanya anchored: tanpa pose dinamis, readback
  // kedua konteks tetap harus segar sesudah satu frame.
  await contexts.server.run(
    'workspace.weld.Enabled = false', 'assembly-split');
  await frame();
  await assertBoth(`
    local a, b = workspace.a, workspace.b
    assert(math.abs(a.AssemblyMass - 5.6) < 0.001,
      "AssemblyMass split a " .. tostring(a.AssemblyMass))
    assert(math.abs(b.AssemblyMass - 5.6) < 0.001,
      "AssemblyMass split b " .. tostring(b.AssemblyMass))
    assert(a.AssemblyRootPart == a, "root split a")
    assert(b.AssemblyRootPart == b, "root split b")
  `, 'assembly-split-check');
  // Weld lagi + a unanchor: root pindah ke member anchored b.
  await contexts.server.run(`
    workspace.weld.Enabled = true
    workspace.a.Anchored = false
  `, 'assembly-anchor');
  await frame();
  await assertBoth(`
    local a, b = workspace.a, workspace.b
    assert(math.abs(a.AssemblyMass - 11.2) < 0.001,
      "AssemblyMass anchor a")
    assert(a.AssemblyRootPart == b, "root anchor a")
    assert(b.AssemblyRootPart == b, "root anchor b")
  `, 'assembly-anchor-check');
  // Re-anchor + split satu batch: kembali sendiri-sendiri.
  await contexts.server.run(`
    workspace.a.Anchored = true
    workspace.weld.Enabled = false
  `, 'assembly-resplit');
  await frame();
  await assertBoth(`
    local a, b = workspace.a, workspace.b
    assert(math.abs(a.AssemblyMass - 5.6) < 0.001,
      "AssemblyMass resplit a")
    assert(math.abs(b.AssemblyMass - 5.6) < 0.001,
      "AssemblyMass resplit b")
    assert(a.AssemblyRootPart == a, "root resplit a")
    assert(b.AssemblyRootPart == b, "root resplit b")
  `, 'assembly-resplit-check');
  // SecondaryAxis: sumbu tertulis dipertahankan persis
  // (oblique), sumbu lain dibangun ulang ortonormal, translasi
  // CFrame tetap; parallel tidak degenerat; invalid ditolak
  // tanpa mutasi.
  await contexts.server.run(`
    local att = workspace.a.att
    att.CFrame = CFrame.new(1, 2, 3)
    att.SecondaryAxis = Vector3.new(1, 1, 0)
    local s = att.SecondaryAxis
    assert(math.abs(s.X - 0.707107) < 0.0001
      and math.abs(s.Y - 0.707107) < 0.0001
      and math.abs(s.Z) < 0.0001,
      "SecondaryAxis oblique dipertahankan " .. tostring(s))
    local x = att.Axis
    assert(math.abs(x.X - 0.707107) < 0.0001
      and math.abs(x.Y + 0.707107) < 0.0001
      and math.abs(x.Z) < 0.0001,
      "Axis dibangun ulang " .. tostring(x))
    assert(math.abs(x:Dot(s)) < 0.0001, "basis ortonormal")
    assert(att.CFrame.Position == Vector3.new(1, 2, 3),
      "translasi tetap")
    -- Parallel dengan Axis saat ini: SecondaryAxis tertulis
    -- menang, Axis dibangun ulang tegak lurus.
    local before = att.Axis
    att.SecondaryAxis = before
    assert(att.SecondaryAxis == before,
      "SecondaryAxis parallel dipertahankan")
    assert(math.abs(att.Axis:Dot(att.SecondaryAxis)) < 0.0001,
      "Axis parallel ortonormal")
    assert(math.abs(att.Axis.Magnitude - 1) < 0.0001,
      "Axis parallel unit")
    assert(att.CFrame.Position == Vector3.new(1, 2, 3),
      "translasi parallel tetap")
    -- Axis oblique juga dipertahankan, Secondary dibangun ulang.
    att.Axis = Vector3.new(0, 1, 1)
    local ax = att.Axis
    assert(math.abs(ax.X) < 0.0001
      and math.abs(ax.Y - 0.707107) < 0.0001
      and math.abs(ax.Z - 0.707107) < 0.0001,
      "Axis oblique dipertahankan " .. tostring(ax))
    assert(math.abs(ax:Dot(att.SecondaryAxis)) < 0.0001,
      "Secondary dibangun ulang ortonormal")
    -- Invalid: ditolak tanpa mutasi CFrame.
    local cfBefore = att.CFrame
    assert(not pcall(function()
      att.SecondaryAxis = Vector3.zero end), "nol ditolak")
    assert(not pcall(function()
      att.SecondaryAxis = Vector3.new(math.huge, 0, 0) end),
      "inf ditolak")
    assert(not pcall(function()
      att.SecondaryAxis = Vector3.new(0 / 0, 0, 0) end),
      "nan ditolak")
    assert(not pcall(function()
      att.SecondaryAxis = CFrame.new() end), "CFrame ditolak")
    assert(not pcall(function()
      att.Axis = "x" end), "string ditolak")
    assert(att.CFrame == cfBefore, "invalid tanpa mutasi")
  `, 'secondary-axis');
  // Tulis sumbu masuk dirty CFrame ke host (bukan hanya lokal).
  const dirtyEntries = await contexts.server.drainDirty();
  const attEntry = dirtyEntries.find(
    (entry) => entry.id === 'a/att');
  expect(attEntry).toBeDefined();
  expect(attEntry!.changed).toContain('CFrame');
  expect(output).toEqual([]);
});
