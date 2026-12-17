#!/usr/bin/env node
/** Fixture slice16 (ADR-0053): sembilan constraint physics lokal
 * dalam stasiun terpisah + kontrol jatuh bebas. Capture maju
 * deterministik 1 detik memperlihatkan pose sesudah solve.
 * Jalankan: node tools/fixtures/make-constraints-physics-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({
  $type: 'Enum', value: { enum: enumName, name },
});
const ref = (value) => ({ $type: 'Ref', value });
const cf = (position, rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]) => ({
  $type: 'CFrame', value: { position, rotation },
});
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
function add(parentId, key, className, name, properties) {
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({
    id, className, name, parentId,
    ...(properties && { properties }),
  });
  return id;
}
const world = 'game/workspace';
add(null, 'game', 'DataModel', 'DataModel');
add('game', 'workspace', 'Workspace', 'Workspace', {
  Gravity: 196.2, FallenPartsDestroyHeight: -500,
});
add('game', 'lighting', 'Lighting', 'Lighting', {
  ClockTime: 12, Brightness: 2,
  Ambient: color([0.35, 0.35, 0.38]),
  OutdoorAmbient: color([0.35, 0.35, 0.38]),
  EnvironmentDiffuseScale: 0, EnvironmentSpecularScale: 0,
  GlobalShadows: false,
});
add('game', 'sss', 'ServerScriptService', 'ServerScriptService');

function part(key, name, position, size, tint, anchored = false) {
  return add(world, key, 'Part', name, {
    Anchored: anchored, CFrame: cf(position), Size: vector(size),
    Color: color(tint), Material: enumItem('Material', 'SmoothPlastic'),
  });
}
function attachment(parent, key, name, position = [0, 0, 0]) {
  return add(parent, key, 'Attachment', name, {
    CFrame: cf(position), Visible: false,
  });
}
function constraint(key, className, name, properties) {
  return add(world, key, className, name, {
    Enabled: true,
    ...(className === 'WeldConstraint' ? {} : { Visible: false }),
    ...properties,
  });
}

part('floor', 'Lantai', [0, -0.4, 0], [64, 0.8, 26],
  c255(26, 28, 38), true);
part('back', 'Dinding Belakang', [0, 7, -8], [64, 14, 0.6],
  c255(20, 23, 33), true);
add(world, 'spawn', 'SpawnLocation', 'SpawnLocation', {
  Anchored: true, CFrame: cf([0, 0.5, 9]), Size: vector([6, 1, 6]),
  Color: color(c255(90, 90, 100)),
  Material: enumItem('Material', 'SmoothPlastic'),
});

// Weld: dua kubus jatuh sebagai satu relatif tetap.
const weldA = part('weld-a', 'WeldA', [-27, 5, 0], [2, 2, 2],
  c255(255, 140, 0));
const weldB = part('weld-b', 'WeldB', [-27, 7.2, 0], [2, 2, 2],
  c255(255, 205, 48));
constraint('weld', 'WeldConstraint', 'Weld', {
  Part0: ref(weldA), Part1: ref(weldB),
});

// Hinge servo: lengan berputar ke 60 derajat mengelilingi X.
const hingeBase = part('hinge-base', 'HingeBase', [-21, 6, -2],
  [1, 1, 1], c255(90, 90, 100), true);
const hingeArm = part('hinge-arm', 'HingeArm', [-21, 8, 0],
  [1, 4, 1], c255(0, 210, 255));
const hingeA0 = attachment(hingeBase, 'att', 'HingeAtt0', [0, 0, 2]);
const hingeA1 = attachment(hingeArm, 'att', 'HingeAtt1', [0, -2, 0]);
constraint('hinge', 'HingeConstraint', 'HingeServo', {
  Attachment0: ref(hingeA0), Attachment1: ref(hingeA1),
  ActuatorType: enumItem('ActuatorType', 'Servo'),
  AngularSpeed: 2, ServoMaxTorque: 100000, TargetAngle: 60,
  AngularResponsiveness: 45, LimitsEnabled: true,
  LowerAngle: -90, UpperAngle: 90, Radius: 0.15,
});

// Spring: massa tergantung meregang ke equilibrium.
const springAnchor = part('spring-anchor', 'SpringAnchor',
  [-15, 10, 0], [1, 1, 1], c255(90, 90, 100), true);
const springMass = part('spring-mass', 'SpringMass', [-15, 6, 0],
  [2, 2, 2], c255(0, 200, 140));
const springA0 = attachment(springAnchor, 'att', 'SpringAtt0');
const springA1 = attachment(springMass, 'att', 'SpringAtt1');
constraint('spring', 'SpringConstraint', 'Spring', {
  Attachment0: ref(springA0), Attachment1: ref(springA1),
  FreeLength: 2, Stiffness: 800, Damping: 40, Coils: 6,
  Radius: 0.4, Thickness: 0.1,
});

// Rope: slack lalu tertahan pada Length=5.
const ropeAnchor = part('rope-anchor', 'RopeAnchor', [-9, 10, 0],
  [1, 1, 1], c255(90, 90, 100), true);
const ropeMass = part('rope-mass', 'RopeMass', [-9, 7, 0],
  [2, 2, 2], c255(255, 90, 90));
const ropeA0 = attachment(ropeAnchor, 'att', 'RopeAtt0');
const ropeA1 = attachment(ropeMass, 'att', 'RopeAtt1');
constraint('rope', 'RopeConstraint', 'Rope', {
  Attachment0: ref(ropeA0), Attachment1: ref(ropeA1),
  Length: 5, Thickness: 0.1,
});

// Rod: pendulum jarak tetap.
const rodAnchor = part('rod-anchor', 'RodAnchor', [-3, 10, 0],
  [1, 1, 1], c255(90, 90, 100), true);
const rodMass = part('rod-mass', 'RodMass', [-1, 6.5, 0],
  [2, 2, 2], c255(180, 120, 255));
const rodA0 = attachment(rodAnchor, 'att', 'RodAtt0');
const rodA1 = attachment(rodMass, 'att', 'RodAtt1');
constraint('rod', 'RodConstraint', 'Rod', {
  Attachment0: ref(rodA0), Attachment1: ref(rodA1),
  Length: Math.hypot(2, 3.5), Thickness: 0.1,
});

// BallSocket: ayunan titik tetap, rotasi bebas.
const ballAnchor = part('ball-anchor', 'BallAnchor', [3, 10, 0],
  [1, 1, 1], c255(90, 90, 100), true);
const ballMass = part('ball-mass', 'BallMass', [5, 7, 0],
  [2, 2, 2], c255(255, 160, 200));
const ballA0 = attachment(ballAnchor, 'att', 'BallAtt0');
const ballA1 = attachment(ballMass, 'att', 'BallAtt1', [-2, 3, 0]);
constraint('ballsocket', 'BallSocketConstraint', 'BallSocket', {
  Attachment0: ref(ballA0), Attachment1: ref(ballA1),
  Radius: 0.15,
});

// Prismatic servo: slider bergerak +X ke TargetPosition=4.
const prismBase = part('prism-base', 'PrismaticBase', [9, 6, -2],
  [1, 1, 1], c255(90, 90, 100), true);
const prismSlider = part('prism-slider', 'PrismaticSlider',
  [9, 6, 0], [2, 2, 2], c255(80, 220, 120));
const prismA0 = attachment(prismBase, 'att', 'PrismAtt0', [0, 0, 2]);
const prismA1 = attachment(prismSlider, 'att', 'PrismAtt1');
constraint('prismatic', 'PrismaticConstraint', 'PrismaticServo', {
  Attachment0: ref(prismA0), Attachment1: ref(prismA1),
  ActuatorType: enumItem('ActuatorType', 'Servo'),
  Speed: 5, ServoMaxForce: 100000, TargetPosition: 4,
  LimitsEnabled: true, LowerLimit: -1, UpperLimit: 6, Size: 0.15,
});

// Cylindrical: slide + rotasi independen.
const cylBase = part('cyl-base', 'CylindricalBase', [16, 6, -2],
  [1, 1, 1], c255(90, 90, 100), true);
const cylSlider = part('cyl-slider', 'CylindricalSlider',
  [16, 6, 0], [3, 1.5, 1.5], c255(255, 220, 80));
const cylA0 = attachment(cylBase, 'att', 'CylAtt0', [0, 0, 2]);
const cylA1 = attachment(cylSlider, 'att', 'CylAtt1');
constraint('cylindrical', 'CylindricalConstraint',
  'CylindricalServo', {
    Attachment0: ref(cylA0), Attachment1: ref(cylA1),
    ActuatorType: enumItem('ActuatorType', 'Servo'),
    AngularActuatorType: enumItem('ActuatorType', 'Servo'),
    Speed: 4, ServoMaxForce: 100000, TargetPosition: 3,
    AngularSpeed: 3, ServoMaxTorque: 100000, TargetAngle: 90,
    AngularResponsiveness: 45, LimitsEnabled: true,
    LowerLimit: -1, UpperLimit: 5, AngularLimitsEnabled: true,
    LowerAngle: -180, UpperAngle: 180, Size: 0.15,
  });

// Torque: kubus berputar mengelilingi Z dunia.
const torquePart = part('torque-part', 'TorquePart', [23, 8, 0],
  [2, 2, 2], c255(120, 180, 255));
const torqueA0 = attachment(torquePart, 'att', 'TorqueAtt0');
constraint('torque', 'Torque', 'TorqueZ', {
  Attachment0: ref(torqueA0), Attachment1: ref(null),
  RelativeTo: enumItem('ActuatorRelativeTo', 'World'),
  Torque: vector([0, 0, 250]),
});

// Kontrol jatuh bebas tanpa constraint.
part('free-fall', 'FreeFall', [28, 8, 0], [2, 2, 2],
  c255(200, 200, 210));

const scriptId = add('game/sss', 'report', 'Script',
  'ReportConstraints');
const source = `
local workspace = game:GetService("Workspace")
local hinge = workspace:WaitForChild("HingeServo")
local spring = workspace:WaitForChild("Spring")
local prismatic = workspace:WaitForChild("PrismaticServo")
print("constraints-fixture", hinge.ClassName, spring.ClassName,
  prismatic.ClassName)
`;

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'ConstraintsPhysicsFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl:
      'synthetic (tools/fixtures/make-constraints-physics-fixture.mjs)',
  },
  instances,
  scripts: [{ instanceId: scriptId, runContext: 'server', source }],
  assets: [],
  warnings: [],
};
const root = new URL('../../', import.meta.url);
const out = fileURLToPath(new URL(
  'test/fixtures/constraints-physics-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
