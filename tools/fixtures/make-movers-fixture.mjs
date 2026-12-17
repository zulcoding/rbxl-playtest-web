#!/usr/bin/env node
/** Fixture slice20 (ADR-0057): delapan mover lokal dalam stasiun
 * terpisah + kontrol jatuh bebas. Capture maju deterministik
 * 1 detik memperlihatkan pose sesudah solve.
 * Jalankan: node tools/fixtures/make-movers-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const vector2 = (value) => ({ $type: 'Vector2', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({
  $type: 'Enum', value: { enum: enumName, name },
});
const ref = (value) => ({ $type: 'Ref', value });
const cf = (position, rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]) => ({
  $type: 'CFrame', value: { position, rotation },
});
const rotZ = (deg) => {
  const a = deg * Math.PI / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};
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

function part(key, name, position, size, tint, rotation) {
  return add(world, key, 'Part', name, {
    Anchored: false, CFrame: cf(position, rotation),
    Size: vector(size), Color: color(tint),
    Material: enumItem('Material', 'SmoothPlastic'),
  });
}
function attachment(parent, key, name) {
  return add(parent, key, 'Attachment', name, {
    CFrame: cf([0, 0, 0]), Visible: false,
  });
}

add(world, 'floor', 'Part', 'Lantai', {
  Anchored: true, CFrame: cf([0, -0.4, 0]), Size: vector([72, 0.8, 26]),
  Color: color(c255(26, 28, 38)),
  Material: enumItem('Material', 'SmoothPlastic'),
});
add(world, 'back', 'Part', 'Dinding Belakang', {
  Anchored: true, CFrame: cf([0, 7, -8]), Size: vector([72, 14, 0.6]),
  Color: color(c255(20, 23, 33)),
  Material: enumItem('Material', 'SmoothPlastic'),
});
add(world, 'spawn', 'SpawnLocation', 'SpawnLocation', {
  Anchored: true, CFrame: cf([0, 0.5, 9]), Size: vector([6, 1, 6]),
  Color: color(c255(90, 90, 100)),
  Material: enumItem('Material', 'SmoothPlastic'),
});

// BodyVelocity: naik mendekati Velocity Y=6 (sag gravitasi P).
const bvPart = part('bv-part', 'BodyVelocityPart', [-28, 3, 0],
  [2, 2, 2], c255(255, 140, 0));
add(bvPart, 'mover', 'BodyVelocity', 'BodyVelocityUp', {
  Velocity: vector([0, 6, 0]),
  MaxForce: vector([4000, 4000, 4000]), P: 1250,
});

// BodyForce: gaya konstan miring, melayang naik + geser +X.
const bfPart = part('bf-part', 'BodyForcePart', [-21, 3, 0],
  [2, 2, 2], c255(255, 205, 48));
add(bfPart, 'mover', 'BodyForce', 'BodyForceLift', {
  Force: vector([60, 1150, 0]),
});

// BodyGyro: balok miring 60 derajat diluruskan ke identitas.
const bgPart = part('bg-part', 'BodyGyroPart', [-14, 8, 0],
  [4, 1, 1], c255(0, 210, 255), rotZ(60));
add(bgPart, 'mover', 'BodyGyro', 'BodyGyroLevel', {
  CFrame: cf([0, 0, 0]),
  MaxTorque: vector([400000, 400000, 400000]), P: 3000, D: 500,
});

// BodyPosition: servo PD ke titik hover Y=8.
const bpPart = part('bp-part', 'BodyPositionPart', [-7, 3, 0],
  [2, 2, 2], c255(0, 200, 140));
add(bpPart, 'mover', 'BodyPosition', 'BodyPositionHover', {
  Position: vector([-7, 8, 0]),
  MaxForce: vector([4000, 4000, 4000]), P: 10000, D: 1250,
});

// AlignPosition OneAttachment: servo responsivitas ke Y=8,
// MaxVelocity membatasi kecepatan pendekatan.
const apPart = part('ap-part', 'AlignPositionPart', [0, 3, 0],
  [2, 2, 2], c255(255, 90, 90));
const apAtt = attachment(apPart, 'att', 'AlignPositionAtt');
add(world, 'align-position', 'AlignPosition', 'AlignPositionHover', {
  Enabled: true, Visible: false,
  Attachment0: ref(apAtt), Attachment1: ref(null),
  Mode: enumItem('PositionAlignmentMode', 'OneAttachment'),
  Position: vector([0, 8, 0]), MaxForce: 10000, MaxVelocity: 6,
  Responsiveness: 10, RigidityEnabled: false,
  ReactionForceEnabled: false, ApplyAtCenterOfMass: false,
});

// AlignOrientation OneAttachment: balok miring diluruskan.
const aoPart = part('ao-part', 'AlignOrientationPart', [7, 8, 0],
  [4, 1, 1], c255(180, 120, 255), rotZ(60));
const aoAtt = attachment(aoPart, 'att', 'AlignOrientationAtt');
add(world, 'align-orientation', 'AlignOrientation',
  'AlignOrientationLevel', {
    Enabled: true, Visible: false,
    Attachment0: ref(aoAtt), Attachment1: ref(null),
    Mode: enumItem('OrientationAlignmentMode', 'OneAttachment'),
    CFrame: cf([0, 0, 0]), MaxTorque: 10000,
    Responsiveness: 10, RigidityEnabled: false,
    ReactionTorqueEnabled: false, PrimaryAxisOnly: false,
    AlignType: enumItem('AlignType', 'AllAxes'),
  });

// LinearVelocity Vector: kecepatan target naik 5 stud/dtk.
const lvPart = part('lv-part', 'LinearVelocityPart', [14, 3, 0],
  [2, 2, 2], c255(80, 220, 120));
const lvAtt = attachment(lvPart, 'att', 'LinearVelocityAtt');
add(world, 'linear-velocity', 'LinearVelocity', 'LinearVelocityUp', {
  Enabled: true, Visible: false,
  Attachment0: ref(lvAtt), Attachment1: ref(null),
  VectorVelocity: vector([0, 5, 0]), PlaneVelocity: vector2([0, 0]),
  LineVelocity: 0,
  VelocityConstraintMode: enumItem('VelocityConstraintMode', 'Vector'),
  MaxForce: 10000, MaxAxesForce: vector([111, 222, 333]),
  MaxPlanarAxesForce: vector2([44, 55]),
  ForceLimitsEnabled: true,
  ForceLimitMode: enumItem('ForceLimitMode', 'Magnitude'),
  RelativeTo: enumItem('ActuatorRelativeTo', 'World'),
  LineDirection: vector([1, 0, 0]),
  PrimaryTangentAxis: vector([1, 0, 0]),
  SecondaryTangentAxis: vector([0, 1, 0]),
  ReactionForceEnabled: true,
});

// AngularVelocity: putaran target mengelilingi Z.
const avPart = part('av-part', 'AngularVelocityPart', [21, 8, 0],
  [3, 1.5, 1.5], c255(255, 220, 80));
const avAtt = attachment(avPart, 'att', 'AngularVelocityAtt');
add(world, 'angular-velocity', 'AngularVelocity',
  'AngularVelocitySpin', {
    Enabled: true, Visible: false,
    Attachment0: ref(avAtt), Attachment1: ref(null),
    AngularVelocity: vector([0, 0, 3]), MaxTorque: 10000,
    RelativeTo: enumItem('ActuatorRelativeTo', 'World'),
    ReactionTorqueEnabled: false,
  });

// Kontrol jatuh bebas tanpa mover.
part('free-fall', 'FreeFall', [28, 8, 0], [2, 2, 2],
  c255(200, 200, 210));

const scriptId = add('game/sss', 'report', 'Script', 'ReportMovers');
const source = `
local workspace = game:GetService("Workspace")
local align = workspace:WaitForChild("AlignPositionHover")
local linear = workspace:WaitForChild("LinearVelocityUp")
print("movers-fixture", align.ClassName, linear.ClassName)
`;

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'MoversFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-movers-fixture.mjs)',
  },
  instances,
  scripts: [{ instanceId: scriptId, runContext: 'server', source }],
  assets: [],
  warnings: [],
};
const root = new URL('../../', import.meta.url);
const out = fileURLToPath(new URL(
  'test/fixtures/movers-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
