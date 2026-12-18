#!/usr/bin/env node
/** Fixture slice21 (ADR-0058): maze pathfinding lokal.
 * Dinding tengah memaksa detour lewat celah selatan, platform
 * rendah di timur, region modifier "Mud" berbiaya, dan
 * PathfindingLink menyeberangi parit utara. Script server
 * ComputeAsync lalu menanam marker neon di tiap waypoint
 * supaya screenshot proof memperlihatkan rute hasil A*.
 * Jalankan: node tools/fixtures/make-pathfinding-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const vector = (value) => ({ $type: 'Vector3', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({
  $type: 'Enum', value: { enum: enumName, name },
});
const ref = (value) => ({ $type: 'Ref', value });
const cf = (position) => ({
  $type: 'CFrame',
  value: { position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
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
add('game', 'pathfinding', 'PathfindingService', 'PathfindingService', {
  EmptyCutoff: 0.16,
});

function part(key, name, position, size, tint, extra = {}) {
  return add(world, key, 'Part', name, {
    Anchored: true, CFrame: cf(position), Size: vector(size),
    Color: color(tint),
    Material: enumItem('Material', 'SmoothPlastic'),
    ...extra,
  });
}

part('floor', 'Lantai', [0, -0.4, 0], [72, 0.8, 44],
  c255(26, 38, 34));
// Dinding tengah x=0, z dari -20 sampai 4: celah di z > 4.
part('wall', 'Dinding Tengah', [0, 5, -8], [2, 10, 24],
  c255(200, 90, 70));
// Dinding belakang untuk kontras screenshot.
part('back', 'Dinding Belakang', [0, 7, -21], [72, 14, 0.6],
  c255(20, 23, 33));
// Platform rendah timur (lompat/step).
part('platform', 'Platform', [24, 1, 10], [12, 2, 10],
  c255(90, 140, 220));
// Region lumpur: lantai tipis ber-modifier label Mud.
const mud = part('mud', 'Lumpur', [-16, 0.1, 12], [18, 0.2, 12],
  c255(110, 80, 45));
add(mud, 'modifier', 'PathfindingModifier', 'MudModifier', {
  Label: 'Mud', PassThrough: false,
});
// Gerbang tembus di dinding barat: modifier PassThrough.
const gate = part('gate', 'Gerbang Tembus', [-28, 3, -10],
  [2, 6, 8], c255(80, 220, 160),
  { Transparency: 0.4, Material: enumItem('Material', 'Neon') });
add(gate, 'modifier', 'PathfindingModifier', 'GateModifier', {
  Label: 'Gate', PassThrough: true,
});
// Link menyeberangi sudut utara-barat ke platform.
const linkA = part('link-a', 'LinkA', [-24, 0.5, -16], [3, 1, 3],
  c255(255, 205, 48));
const attA = add(linkA, 'att', 'Attachment', 'LinkAttA', {
  CFrame: cf([0, 1, 0]), Visible: false,
});
const linkB = part('link-b', 'LinkB', [24, 2.5, 10], [3, 1, 3],
  c255(255, 205, 48));
const attB = add(linkB, 'att', 'Attachment', 'LinkAttB', {
  CFrame: cf([0, 1, 0]), Visible: false,
});
add(world, 'link', 'PathfindingLink', 'PortalLink', {
  Attachment0: ref(attA), Attachment1: ref(attB),
  Label: 'Portal', IsBidirectional: true,
});
// Tiang start/finish.
part('start-post', 'Start', [-24, 2, -3], [1, 4, 1],
  c255(80, 255, 120), { Material: enumItem('Material', 'Neon') });
part('finish-post', 'Finish', [24, 4, 13], [1, 4, 1],
  c255(255, 90, 90), { Material: enumItem('Material', 'Neon') });
add(world, 'spawn', 'SpawnLocation', 'SpawnLocation', {
  Anchored: true, CFrame: cf([-30, 0.5, 16]), Size: vector([6, 1, 6]),
  Color: color(c255(90, 90, 100)),
  Material: enumItem('Material', 'SmoothPlastic'),
});

const scriptId = add('game/sss', 'report', 'Script', 'ReportPath');
const source = `
local PathfindingService = game:GetService("PathfindingService")
local path = PathfindingService:CreatePath({
\tAgentRadius = 2, AgentHeight = 5, AgentCanJump = true,
\tWaypointSpacing = 4, Costs = { Mud = 8, Portal = 100 },
})
path:ComputeAsync(Vector3.new(-24, 2.5, 0), Vector3.new(24, 4.5, 10))
local waypoints = path:GetWaypoints()
local coords = {}
for _, waypoint in waypoints do
\ttable.insert(coords, string.format("%.4f,%.4f,%.4f",
\t\twaypoint.Position.X, waypoint.Position.Y,
\t\twaypoint.Position.Z))
end
print("pathfinding-fixture", path.Status.Name, #waypoints,
\ttable.concat(coords, " "))
for i, waypoint in waypoints do
\tlocal marker = Instance.new("Part")
\tmarker.Name = "Waypoint" .. i
\tmarker.Shape = Enum.PartType.Ball
\tmarker.Size = Vector3.new(1.4, 1.4, 1.4)
\tmarker.Anchored = true
\tmarker.CanCollide = false
\tmarker.Material = Enum.Material.Neon
\tmarker.Color = waypoint.Action == Enum.PathWaypointAction.Jump
\t\tand Color3.fromRGB(255, 205, 48)
\t\tor Color3.fromRGB(80, 220, 255)
\tmarker.Position = waypoint.Position
\tmarker.Parent = workspace
end
`;

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'PathfindingFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl: 'synthetic (tools/fixtures/make-pathfinding-fixture.mjs)',
  },
  instances,
  scripts: [{ instanceId: scriptId, runContext: 'server', source }],
  assets: [],
  warnings: [],
};
const root = new URL('../../', import.meta.url);
const out = fileURLToPath(new URL(
  'test/fixtures/pathfinding-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
