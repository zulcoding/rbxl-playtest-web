import { describe, expect, it } from 'vitest';
import {
  existsSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BundleInstance, PlaytestBundle,
} from '../src/bundle/validateBundle';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import { PlaytestContexts } from '../src/luau/DataModel';
import { buildScene, disposeScene } from '../src/render/scene';
import { StudioEditModel } from '../src/studio/editModel';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import fixture from './fixtures/pathfinding-bundle.json';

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
  size: [number, number, number], parentId: string = WS,
  extra: Record<string, unknown> = {},
): BundleInstance {
  return node(id, 'Part', parentId, id, {
    Anchored: true, CFrame: cf(position), Size: v3(size),
    Color: { $type: 'Color3', value: [0.5, 0.5, 0.5] },
    Material: en('Material', 'SmoothPlastic'),
    ...extra,
  } as BundleInstance['properties']);
}
function bundle(
  instances: BundleInstance[],
  terrainProxy?: PlaytestBundle['terrainProxy'],
): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'Pathfinding', exportedAt: '',
      exporterVersion: 'test', sourceRbxl: 'test',
    },
    instances: [
      node('game', 'DataModel', null),
      node(WS, 'Workspace', 'game', 'Workspace', {
        Gravity: 196.2, FallenPartsDestroyHeight: -500,
      }),
      ...instances,
    ],
    scripts: [], assets: [], warnings: [],
    ...(terrainProxy ? { terrainProxy } : {}),
  } as unknown as PlaytestBundle;
}
const floor = () => part('floor', [0, -0.4, 0], [90, 0.8, 60]);
// Pengisi >cap scan watcher di ReplicatedStorage:
// dipindah utuh ke Workspace sesudah ComputeAsync
// supaya scan Blocked jadi multi-chunk (2 tick/scan).
function multiChunkFiller(): BundleInstance[] {
  const filler: BundleInstance[] = [
    node('rs', 'ReplicatedStorage', 'game',
      'ReplicatedStorage'),
    node('filler', 'Folder', 'rs', 'Filler'),
  ];
  for (let i = 0; i < 30001; i += 1) {
    filler.push(node(`f${i}`, 'Folder', 'filler'));
  }
  return filler;
}

interface Harness {
  contexts: PlaytestContexts;
  output: string[];
  errors: string[];
  run: (source: string, name?: string) => Promise<string[]>;
}
async function harness(input: PlaytestBundle): Promise<Harness> {
  const output: string[] = [];
  const errors: string[] = [];
  const contexts = await PlaytestContexts.create(input, {
    onOutput: (entry) => {
      output.push(entry.message);
      if (entry.level === 'error') errors.push(entry.message);
    },
  });
  return {
    contexts, output, errors,
    run: async (source, name = 'path-test') => {
      const before = output.length;
      await contexts.server.run(source, name);
      expect(errors).toEqual([]);
      return output.slice(before);
    },
  };
}
const HELPERS = `
local PFS = game:GetService("PathfindingService")
local function compute(params, sx, sy, sz, fx, fy, fz)
  local path = PFS:CreatePath(params)
  path:ComputeAsync(Vector3.new(sx, sy, sz),
    Vector3.new(fx, fy, fz))
  local parts = { path.Status.Name }
  for _, wp in path:GetWaypoints() do
    table.insert(parts, string.format("%.1f,%.1f,%.1f:%s:%s",
      wp.Position.X, wp.Position.Y, wp.Position.Z,
      wp.Action.Name, wp.Label))
  end
  return table.concat(parts, " ")
end
`;

describe('PathfindingService lokal (ADR-0058)', () => {
  it('fixture valid, accounting nonRendered, script rute sukses', async () => {
    const input = structuredClone(fixture) as unknown as PlaytestBundle;
    expect(validateBundleSemantics(input)).toEqual([]);
    const built = buildScene(input);
    await built.ready;
    const report = built.report;
    expect(report.byClass.PathfindingService!.nonRendered).toBe(1);
    expect(report.byClass.PathfindingLink!.nonRendered).toBe(1);
    expect(report.byClass.PathfindingModifier!.nonRendered).toBe(2);
    expect(report.warnings.filter((w) => /Pathfinding/.test(
      JSON.stringify(w)))).toEqual([]);
    disposeScene(built.scene);
    const h = await harness(input);
    await h.contexts.runBundleScripts();
    await h.contexts.step(1 / 60);
    expect(h.errors).toEqual([]);
    const line = h.output.find(
      (l) => l.includes('pathfinding-fixture'));
    expect(line).toBeDefined();
    expect(line).toContain('Success');
    const count = Number(line!.trim().split(/\s+/)[2]);
    expect(count).toBeGreaterThan(4);
    h.contexts.destroy();
  });

  it('obstacle: detour mengelilingi dinding, deterministik', async () => {
    const input = bundle([
      floor(),
      // Dinding x=0 z -20..4, celah selatan z>4.
      part('wall', [0, 5, -8], [2, 10, 24]),
    ]);
    const h = await harness(input);
    const source = `${HELPERS}
      print(compute(nil, -16, 2.5, -8, 16, 2.5, -8))
      print(compute(nil, -16, 2.5, -8, 16, 2.5, -8))
      -- Radius besar tidak muat celah sempit di utara dinding
      -- lain: status bukan Success.
      print(PFS.EmptyCutoff)
    `;
    const lines = await h.run(source);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toBe(lines[1]!);
    // Ada waypoint di selatan ujung dinding (z > 4).
    const zs = [...lines[0]!.matchAll(/-?\d+\.\d+,-?\d+\.\d+,(-?\d+\.\d+):/g)]
      .map((m) => Number(m[1]));
    expect(Math.min(...zs) < -20 || Math.max(...zs) > 4)
      .toBe(true);
    // Tidak ada waypoint menembus volume dinding.
    for (const m of lines[0]!.matchAll(
      /(-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+):/g)) {
      const x = Number(m[1]); const z = Number(m[3]);
      expect(Math.abs(x) > 1 || z > 4 || z < -20).toBe(true);
    }
    expect(Number(lines[2]!)).toBeCloseTo(0.16);
    h.contexts.destroy();
  });

  it('jump: platform 4 stud perlu AgentCanJump', async () => {
    const input = bundle([
      floor(),
      part('platform', [14, 2, 0], [16, 4, 20]),
    ]);
    const h = await harness(input);
    const lines = await h.run(`${HELPERS}
      print(compute({ AgentCanJump = true },
        -16, 2.5, 0, 14, 6.5, 0))
      print(compute({ AgentCanJump = false },
        -16, 2.5, 0, 14, 6.5, 0))
      print(compute({ AgentCanJump = false, AgentCanClimb = true },
        -16, 2.5, 0, 14, 6.5, 0))
    `);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toContain(':Jump:');
    expect(lines[1]!).not.toContain('Success');
    expect(lines[2]!).toContain('Success');
    h.contexts.destroy();
  });

  it('blocked/unreachable: status jujur + ClosestNoPath', async () => {
    const input = bundle([
      floor(),
      // Kotak tertutup mengelilingi finish.
      part('w1', [10, 5, -8], [18, 10, 2]),
      part('w2', [10, 5, 8], [18, 10, 2]),
      part('w3', [1, 5, 0], [2, 10, 18]),
      part('w4', [19, 5, 0], [2, 10, 18]),
      part('solid', [-20, 5, 16], [8, 10, 8]),
    ]);
    const h = await harness(input);
    const lines = await h.run(`${HELPERS}
      print(compute(nil, -20, 2.5, 0, 10, 2.5, 0))
      print(compute(nil, -20, 2.5, 16, 30, 2.5, 16))
      print(compute(nil, -30, 2.5, 16, -20, 2.5, 16))
      print(compute(nil, -30, 2.5, -24, 3000, 2.5, -24))
      local path = PFS:CreatePath()
      print(path.Status.Name, #path:GetWaypoints())
      print(pcall(function()
        return PFS:CreatePath({ AgentRadius = -1 }) end))
      print(pcall(function()
        return PFS:CreatePath({ Costs = { Mud = -2 } }) end))
      print(pcall(function()
        path:ComputeAsync("x", Vector3.new(0, 0, 0)) end))
    `);
    expect(lines[0]!).toContain('ClosestNoPath');
    expect(lines[0]!.split(' ').length).toBeGreaterThan(2);
    expect(lines[1]!).toContain('FailStartNotEmpty');
    expect(lines[2]!).toContain('FailFinishNotEmpty');
    expect(lines[3]!).toContain('ClosestOutOfRange');
    expect(lines[4]!).toContain('NoPath');
    expect(lines[5]!).toContain('false');
    expect(lines[6]!).toContain('false');
    expect(lines[7]!).toContain('false');
    h.contexts.destroy();
  });

  it('cost modifier: Mud mahal dihindari, inf terlarang, '
    + 'PassThrough tembus', async () => {
    const mud = part('mud', [0, 0.1, 0], [24, 0.2, 16]);
    const gate = part('gate', [0, 3, -18], [2, 6, 10]);
    const input = bundle([
      floor(), mud, gate,
      part('wallN', [0, 5, -24], [2, 10, 4]),
      part('wallS', [0, 5, -12], [2, 10, 4]),
      node('mud-mod', 'PathfindingModifier', 'mud', 'MudMod', {
        Label: 'Mud', PassThrough: false,
      }),
      node('gate-mod', 'PathfindingModifier', 'gate', 'GateMod', {
        Label: 'Gate', PassThrough: true,
      }),
    ]);
    const h = await harness(input);
    const lines = await h.run(`${HELPERS}
      print(compute(nil, -20, 2.5, 0, 20, 2.5, 0))
      print(compute({ Costs = { Mud = 50 } },
        -20, 2.5, 0, 20, 2.5, 0))
      print(compute({ Costs = { Mud = math.huge } },
        -20, 2.5, 0, 20, 2.5, 0))
      -- Lewat gerbang PassThrough di z=-18 (dinding lain
      -- menutup utara/selatan gerbang).
      print(compute(nil, -16, 2.5, -18, 16, 2.5, -18))
      -- Spacing besar: region berlabel yang dilalui tetap
      -- muncul sebagai waypoint, tidak di-shortcut diam.
      print(compute({ WaypointSpacing = 100 },
        -20, 2.5, 0, 20, 2.5, 0))
    `);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toContain(':Mud');
    expect(lines[1]!).toContain('Success');
    expect(lines[1]!).not.toContain(':Mud');
    expect(lines[2]!).toContain('Success');
    expect(lines[2]!).not.toContain(':Mud');
    expect(lines[3]!).toContain('Success');
    const zs = [...lines[3]!.matchAll(
      /-?\d+\.\d+,-?\d+\.\d+,(-?\d+\.\d+):/g)]
      .map((m) => Number(m[1]));
    // Rute gerbang tetap dekat z=-18, tidak detour jauh.
    expect(Math.max(...zs.map((z) => Math.abs(z + 18))))
      .toBeLessThan(8);
    // Rute Mud=50: tidak ada segmen Walk yang memotong
    // footprint Mud x[-12,12] z[-8,8] (bukan hanya label).
    const mudPts = [...lines[1]!.matchAll(
      /(-?\d+\.\d+),-?\d+\.\d+,(-?\d+\.\d+):/g)]
      .map((m) => [Number(m[1]), Number(m[2])] as const);
    for (let i = 1; i < mudPts.length; i += 1) {
      const [ax, az] = mudPts[i - 1]!;
      const [bx, bz] = mudPts[i]!;
      let t0 = 0; let t1 = 1; let hit = true;
      for (const [a, d, mn, mx] of [
        [ax, bx - ax, -12, 12], [az, bz - az, -8, 8],
      ] as const) {
        if (d === 0) { if (a < mn || a > mx) hit = false; }
        else {
          let ta = (mn - a) / d; let tb = (mx - a) / d;
          if (ta > tb) [ta, tb] = [tb, ta];
          t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        }
      }
      expect(hit && t0 < t1).toBe(false);
    }
    expect(lines[4]!).toContain('Success');
    expect(lines[4]!).toContain(':Mud');
    h.contexts.destroy();
  });

  it('link: Custom label, bidirectional, biaya label', async () => {
    const a = part('a', [-24, 0.5, 0], [4, 1, 4]);
    const b = part('b', [24, 0.5, 0], [4, 1, 4]);
    const input = bundle([
      floor(),
      // Dinding penuh memisahkan barat-timur.
      part('wall', [0, 6, 0], [2, 12, 60]),
      a, b,
      node('att-a', 'Attachment', 'a', 'AttA', {
        CFrame: cf([0, 1, 0]), Visible: false,
      }),
      node('att-b', 'Attachment', 'b', 'AttB', {
        CFrame: cf([0, 1, 0]), Visible: false,
      }),
      node('link', 'PathfindingLink', WS, 'Portal', {
        Attachment0: ref('att-a'), Attachment1: ref('att-b'),
        Label: 'Portal', IsBidirectional: false,
      }),
    ]);
    const h = await harness(input);
    const lines = await h.run(`${HELPERS}
      print(compute(nil, -24, 2.5, 0, 24, 2.5, 0))
      print(compute(nil, 24, 2.5, 0, -24, 2.5, 0))
      print(compute({ Costs = { Portal = math.huge } },
        -24, 2.5, 0, 24, 2.5, 0))
      -- Biaya finite sangat besar tetap usable (bukan huge).
      print(compute({ Costs = { Portal = 1e8 } },
        -24, 2.5, 0, 24, 2.5, 0))
      -- Destroy link wajib mengubah recompute Path yang sama.
      local samePath = PFS:CreatePath()
      samePath:ComputeAsync(Vector3.new(-24, 2.5, 0),
        Vector3.new(24, 2.5, 0))
      print("before-destroy", samePath.Status.Name)
      workspace.Portal:Destroy()
      samePath:ComputeAsync(Vector3.new(-24, 2.5, 0),
        Vector3.new(24, 2.5, 0))
      print("after-destroy", samePath.Status.Name)
      local link = Instance.new("PathfindingLink")
      local mod = Instance.new("PathfindingModifier")
      print(link.Label, link.IsBidirectional, link.Attachment0,
        mod.Label, mod.PassThrough, link:IsA("Instance"))
    `);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toContain(':Custom:Portal');
    // Konektor attachment eksplisit sebelum/sesudah Custom.
    expect(lines[0]!).toContain('-24.0,1.5,0.0:Walk:');
    expect(lines[0]!).toContain('24.0,1.5,0.0:Custom:Portal');
    // Satu arah: timur -> barat tidak bisa.
    expect(lines[1]!).not.toContain('Success');
    expect(lines[2]!).not.toContain('Success');
    expect(lines[3]!).toContain('Success');
    expect(lines[3]!).toContain(':Custom:Portal');
    expect(lines[4]!).toContain('Success');
    expect(lines[5]!).not.toContain('Success');
    expect(lines[6]!).toContain('true');
    expect(lines[6]!).toContain('false');
    h.contexts.destroy();
  });

  it('terrain: heightfield support + Water label', async () => {
    // Grid 4 stud: barat y=0, timur y=4 (step), strip Water.
    const heights: number[][] = [];
    const materials: string[][] = [];
    const waterHeights: number[][] = [];
    for (let gz = 0; gz < 11; gz++) {
      heights.push([]); materials.push([]); waterHeights.push([]);
      for (let gx = 0; gx < 16; gx++) {
        const east = gx >= 10;
        heights[gz]!.push(east ? 4 : 0);
        const water = gx >= 5 && gx <= 6;
        materials[gz]!.push(water ? 'Water' : 'Grass');
        waterHeights[gz]!.push(water ? 0.5 : 0);
      }
    }
    const input = bundle([], {
      cellSize: 4,
      bounds: { min: [-30, 0, -20], max: [30, 4, 20] },
      heights, materials, waterHeights,
    });
    const h = await harness(input);
    const lines = await h.run(`${HELPERS}
      print(compute({ AgentCanJump = true },
        -24, 2.5, 0, 24, 6.5, 0))
      print(compute(nil, -24, 2.5, 0, 0, 2.5, 0))
      print(compute({ Costs = { Water = math.huge } },
        -24, 2.5, 0, 0, 2.5, 0))
    `);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toContain(':Water');
    // Strip Water yang sama: tanpa override sukses
    // menyeberang, Costs huge tidak bisa menyeberang.
    expect(lines[1]!).toContain('Success');
    expect(lines[2]!).not.toContain('Success');
    // Waypoint akhir di permukaan timur y=4+2,5.
    expect(lines[0]!).toContain('24.0,6.5,0.0');
    expect(lines).toHaveLength(3);
    h.contexts.destroy();
  });

  it('lifecycle: Blocked fire saat obstacle baru, recompute, '
    + 'destroy modifier/link mengubah rute', async () => {
    const input = bundle([floor()]);
    const h = await harness(input);
    await h.run(`${HELPERS}
      sharedPath = PFS:CreatePath()
      sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
        Vector3.new(20, 2.5, 0))
      print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
      sharedBlockedAt = nil
      sharedPath.Blocked:Connect(function(index)
        sharedBlockedAt = index
        print("blocked", index)
      end)
    `);
    expect(h.output.at(-1)).toContain('Success');
    const waypointCount = Number(
      h.output.at(-1)!.trim().split(/\s+/).at(-1));
    const midIndex = Math.ceil(waypointCount / 2);
    // Belum ada obstacle: Blocked tidak boleh fire.
    await h.contexts.step(0.3);
    expect(h.output.some((l) => l.startsWith('blocked')))
      .toBe(false);
    // Obstacle baru tepat di waypoint tengah.
    await h.run(`
      local wps = sharedPath:GetWaypoints()
      local mid = wps[math.ceil(#wps / 2)]
      local wall = Instance.new("Part")
      wall.Name = "NewWall"
      wall.Anchored = true
      wall.Size = Vector3.new(4, 10, 4)
      wall.Position = Vector3.new(
        mid.Position.X, 5, mid.Position.Z)
      wall.Parent = workspace
    `, 'path-block');
    await h.contexts.step(0.3);
    await h.contexts.step(0.3);
    expect(h.errors).toEqual([]);
    // Indeks Blocked persis waypoint tengah (1-based).
    expect(h.output).toContain(`blocked\t${midIndex}`);
    // Recompute sesudah dinding ada: detour sukses dan
    // tidak ada waypoint di volume dinding yang diperluas
    // clearance; sesudah dinding Destroy rute lurus lagi.
    const lines = await h.run(`
      local function dump()
        local parts = { sharedPath.Status.Name }
        for _, wp in sharedPath:GetWaypoints() do
          table.insert(parts, string.format("%.1f,%.1f",
            wp.Position.X, wp.Position.Z))
        end
        return table.concat(parts, " ")
      end
      sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
        Vector3.new(20, 2.5, 0))
      print(dump())
      workspace.NewWall:Destroy()
      sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
        Vector3.new(20, 2.5, 0))
      print(dump())
    `, 'path-recompute');
    expect(lines[0]!).toContain('Success');
    const wallX = [...lines[0]!.matchAll(/(-?\d+\.\d+),(-?\d+\.\d+)/g)]
      .map((m) => [Number(m[1]), Number(m[2])] as const);
    // Dinding 4x4 di waypoint tengah rute lurus (z=0):
    // detour harus keluar dari pita z -3,8..3,8 di x tengah.
    expect(wallX.some(([, z]) => Math.abs(z) > 3.8)).toBe(true);
    expect(lines[1]!).toContain('Success');
    const straightZ = [...lines[1]!.matchAll(
      /-?\d+\.\d+,(-?\d+\.\d+)/g)].map((m) => Number(m[1]));
    expect(Math.max(...straightZ.map(Math.abs))).toBeLessThan(1);
    h.contexts.destroy();
  });

  it('regresi Sol: dinding tipis, finish luar lantai, boolean', async () => {
    const h = await harness(bundle([
      part('floor', [10, -0.4, 0], [20, 0.8, 10]),
      part('thin', [10.5, 5, 0], [0.2, 10, 10]),
    ]));
    const lines = await h.run(HELPERS + `
      print(compute({ AgentRadius = 0.1 },
        1, 2.5, 0, 19, 2.5, 0))
      print(compute(nil, 1, 2.5, 0, 22, 2.5, 0))
      local ok = pcall(function()
        return PFS:CreatePath({ AgentCanJump = "true" })
      end)
      print("bool", ok)
    `);
    expect(lines[0]!).not.toContain('Success');
    expect(lines[1]!).toContain('ClosestNoPath');
    expect(lines[1]!).not.toContain('22.0');
    expect(lines[2]!).toContain('false');
    h.contexts.destroy();
  });

  it('regresi Sol: Custom tidak di-resample, link murah dipakai', async () => {
    const att = (id: string, parent: string,
      pos: [number, number, number]) => node(
      id, 'Attachment', parent, id, { CFrame: cf(pos) });
    const h = await harness(bundle([
      part('isleA', [-20, -0.4, 0], [20, 0.8, 20]),
      part('isleB', [25, -0.4, 0], [20, 0.8, 20]),
      att('attA', 'isleA', [0, 2.5, 0]),
      att('attB', 'isleB', [0, 2.5, 0]),
      node('link', 'PathfindingLink', WS, 'link', {
        Label: 'Portal', IsBidirectional: true,
        Attachment0: ref('attA'), Attachment1: ref('attB'),
      }),
    ]));
    const lines = await h.run(HELPERS + `
      print(compute({ Costs = { Portal = 0.1 } },
        -20, 2.5, 0, 25, 2.5, 0))
    `);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toContain('Custom:Portal');
    // Tidak ada waypoint Walk di jurang x -9..14.
    for (const token of lines[0]!.split(' ').slice(1)) {
      const x = Number(token.split(',')[0]);
      if (token.includes(':Walk:')) {
        expect(x < -9 || x > 14).toBe(true);
      }
    }
    h.contexts.destroy();
  });

  it('regresi Sol: Blocked dinding tengah segmen', async () => {
    const h = await harness(bundle([floor()]));
    await h.run(HELPERS + `
      sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
      sharedBlockedAt = nil
      sharedPath.Blocked:Connect(function(index)
        sharedBlockedAt = index
      end)
      sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
        Vector3.new(20, 2.5, 0))
      print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
      local wall = Instance.new("Part")
      wall.Name = "MidWall"
      wall.Anchored = true
      wall.Size = Vector3.new(0.2, 10, 20)
      wall.CFrame = CFrame.new(1, 5, 0)
      wall.Parent = workspace
    `, 'path-blocked-mid');
    for (let i = 0; i < 30; i += 1) {
      await h.contexts.step(1 / 60);
    }
    const lines = await h.run(
      'print("blockedAt", sharedBlockedAt)', 'path-blocked-mid2');
    // WaypointSpacing 100: waypoint 1 start, 2 finish;
    // dinding x=1 tidak menyentuh waypoint, segmen 1->2
    // yang terblokir harus melapor indeks 2 persis.
    expect(lines[0]!).toMatch(/blockedAt\s+2\s*$/);
    h.contexts.destroy();
  });

  it('regresi Sol2: endpoint dinding tipis + strip Mud huge', async () => {
    const h = await harness(bundle([
      part('floor', [10, -0.4, 0], [20, 0.8, 10]),
      part('thin', [10.25, 5, 0], [0.02, 10, 10]),
    ]));
    const lines = await h.run(HELPERS + `
      print(compute({ AgentRadius = 0.1 },
        1, 2.5, 0, 10.4, 2.5, 0))
    `);
    expect(lines[0]!).not.toContain('Success');
    h.contexts.destroy();
    const mod = node('mudMod', 'PathfindingModifier', 'mud',
      'mudMod', { Label: 'Mud', PassThrough: false });
    const h2 = await harness(bundle([
      floor(),
      part('mud', [0, 0.1, 0], [4, 0.2, 60]),
      mod,
    ]));
    const lines2 = await h2.run(HELPERS + `
      print(compute({ Costs = { Mud = math.huge } },
        -20, 2.5, 0, 20, 2.5, 0))
    `);
    expect(lines2[0]!).not.toContain('Success');
    h2.contexts.destroy();
  });

  it('regresi Sol3: segmen endpoint, koordinat raksasa, strip tipis', async () => {
    const h = await harness(bundle([
      part('floor', [10, -0.4, 10], [20, 0.8, 20]),
      part('peg', [5.5, 5, 5.4], [0.1, 10, 0.1]),
    ]));
    const lines = await h.run(HELPERS + `
      local line = compute({ AgentRadius = 0.1 },
        5, 2.5, 5.4, 6, 2.5, 5.4)
      print(line)
      -- Kontrol tanpa peg di jalur: query sama harus sukses
      -- lurus (regresi tidak boleh menolak semua query).
      print(compute({ AgentRadius = 0.1 },
        5, 2.5, 8, 6, 2.5, 8))
      local ok = pcall(function()
        local path = PFS:CreatePath()
        path:ComputeAsync(Vector3.new(1e20, 2.5, 0),
          Vector3.new(1e20, 2.5, 1))
      end)
      print("huge", ok)
    `);
    // Setiap segmen rute tidak boleh menembus peg yang
    // diperluas clearance radius 0,1*0,9.
    const pts = [...lines[0]!.matchAll(
      /(-?\d+\.\d+),-?\d+\.\d+,(-?\d+\.\d+):/g)]
      .map((m) => [Number(m[1]), Number(m[2])] as const);
    for (let i = 1; i < pts.length; i += 1) {
      const [ax, az] = pts[i - 1]!; const [bx, bz] = pts[i]!;
      const lo = 5.5 - 0.05 - 0.09; const hi = 5.5 + 0.05 + 0.09;
      const zlo = 5.4 - 0.05 - 0.09; const zhi = 5.4 + 0.05 + 0.09;
      let t0 = 0; let t1 = 1; let hit = true;
      for (const [a, d, mn, mx] of [
        [ax, bx - ax, lo, hi], [az, bz - az, zlo, zhi],
      ] as const) {
        if (d === 0) { if (a < mn || a > mx) hit = false; }
        else {
          let ta = (mn - a) / d; let tb = (mx - a) / d;
          if (ta > tb) [ta, tb] = [tb, ta];
          t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        }
      }
      expect(hit && t0 <= t1).toBe(false);
    }
    expect(lines[1]!).toContain('Success');
    expect(lines[2]!).toContain('false');
    h.contexts.destroy();
    const mod = node('mudMod', 'PathfindingModifier', 'mud',
      'mudMod', { Label: 'Mud', PassThrough: false });
    const h2 = await harness(bundle([
      part('floor', [10, -0.4, 5], [20, 0.8, 10]),
      part('mud', [5.5, 0.1, 5], [0.1, 0.2, 10]),
      mod,
    ]));
    const lines2 = await h2.run(HELPERS + `
      print(compute({ AgentRadius = 0.1,
        Costs = { Mud = math.huge } }, 1, 2.5, 5, 19, 2.5, 5))
    `);
    expect(lines2[0]!).not.toContain('Success');
    h2.contexts.destroy();
  });


  it('regresi Sol4: slab+ceiling, terrain ridge, model modifier',
    async () => {
      // Slab tipis y1..1,5 melintasi koridor, ceiling
      // underside 5,1: agen tinggi 5 tidak bisa step slab.
      const h = await harness(bundle([
        part('floor', [0, -0.4, 0], [60, 0.8, 20]),
        part('slab', [1, 1.25, 0], [0.2, 0.5, 20]),
        part('ceiling', [1, 5.6, 0], [1, 1, 20]),
      ]));
      const lines = await h.run(HELPERS + `
        print(compute(nil, -16, 2.5, 0, 16, 2.5, 0))
        -- Kontrol: agen pendek muat di atas slab.
        print(compute({ AgentHeight = 3 },
          -16, 1.5, 0, 16, 1.5, 0))
      `);
      expect(lines[0]!).not.toContain('Success');
      expect(lines[1]!).toContain('Success');
      h.contexts.destroy();

      // Ridge terrain sempit di antara pusat sel di atas
      // lantai box kontinu tidak boleh ditembus.
      const heights: number[][] = [];
      const materials: string[][] = [];
      for (let gz = 0; gz < 11; gz += 1) {
        heights.push([]); materials.push([]);
        for (let gx = 0; gx < 16; gx += 1) {
          heights[gz]!.push(gx === 8 ? 12 : -4);
          materials[gz]!.push('Grass');
        }
      }
      const h2 = await harness(bundle([
        part('floor', [0, -0.4, 0], [90, 0.8, 36]),
      ], {
        cellSize: 4,
        bounds: { min: [-30, 0, -20], max: [30, 12, 20] },
        heights, materials,
      }));
      const lines2 = await h2.run(HELPERS + `
        print(compute(nil, -24, 2.5, 0, 24, 2.5, 0))
      `);
      expect(lines2[0]!).not.toContain('Success');
      h2.contexts.destroy();

      // Modifier di Model berlaku ke part turunannya.
      const h3 = await harness(bundle([
        floor(),
        node('mud-model', 'Model', WS, 'MudModel'),
        part('mud-part', [0, 0.1, 0], [24, 0.2, 16], 'mud-model'),
        node('mud-mod', 'PathfindingModifier', 'mud-model',
          'MudMod', { Label: 'Mud', PassThrough: false }),
      ]));
      const lines3 = await h3.run(HELPERS + `
        print(compute(nil, -20, 2.5, 0, 20, 2.5, 0))
        print(compute({ Costs = { Mud = math.huge } },
          -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(lines3[0]!).toContain(':Mud');
      expect(lines3[1]!).toContain('Success');
      expect(lines3[1]!).not.toContain(':Mud');
      h3.contexts.destroy();
    });

  it('regresi Sol4: budget platform bertumpuk gagal tertutup',
    async () => {
      const instances: BundleInstance[] = [floor()];
      for (let i = 0; i < 1200; i += 1) {
        instances.push(part(
          `stack${String(i).padStart(4, '0')}`,
          [0, 1 + i * 6, 0], [20, 1, 20]));
      }
      instances.push(part('zzz-blocker', [3, 3600, 0],
        [2, 7200, 2]));
      const h = await harness(bundle(instances));
      const started = Date.now();
      const lines = await h.run(HELPERS + `
        print(compute(nil, -16, 2.5, 0, 16, 2.5, 0))
      `);
      // Budget kandidat x box terlampaui: NoPath persis
      // dengan nol waypoint, bukan ClosestNoPath/hang.
      expect(lines[0]!).toBe('NoPath');
      expect(Date.now() - started).toBeLessThan(20000);
      h.contexts.destroy();
      // Kontrol di bawah cap yang sama tetap Success.
      const control: BundleInstance[] = [floor()];
      for (let i = 0; i < 10; i += 1) {
        control.push(part(`ctl${i}`, [0, 1 + i * 6, 0],
          [20, 1, 20]));
      }
      const hc = await harness(bundle(control));
      const linesC = await hc.run(HELPERS + `
        print(compute(nil, -16, 2.5, 0, 16, 2.5, 0))
      `);
      expect(linesC[0]!).toContain('Success');
      hc.contexts.destroy();
    }, 20000);

  it('regresi Sol4: link endpoint keluar Workspace + cap urutan',
    async () => {
      const mkLink = (id: string, a: string | null,
        b: string | null) => node(
        id, 'PathfindingLink', WS, id, {
          Attachment0: ref(a), Attachment1: ref(b),
          Label: 'Portal', IsBidirectional: true,
        });
      const base: BundleInstance[] = [
        floor(),
        part('wall', [0, 6, 0], [2, 12, 60]),
        part('a', [-24, 0.5, 0], [4, 1, 4]),
        part('b', [24, 0.5, 0], [4, 1, 4]),
        node('att-a', 'Attachment', 'a', 'AttA',
          { CFrame: cf([0, 1, 0]) }),
        node('att-b', 'Attachment', 'b', 'AttB',
          { CFrame: cf([0, 1, 0]) }),
      ];
      // 1 link dangling + 256 valid: dangling tidak
      // menghitung cap, urutan tidak mengubah hasil.
      const many: BundleInstance[] = [
        mkLink('link-dangling', null, null),
      ];
      for (let i = 0; i < 256; i += 1) {
        many.push(mkLink(`link${i}`, 'att-a', 'att-b'));
      }
      const h = await harness(bundle([...base, ...many]));
      const lines = await h.run(HELPERS + `
        print(compute(nil, -24, 2.5, 0, 24, 2.5, 0))
        -- Endpoint keluar Workspace: link tidak usable lagi.
        workspace.a.Parent = game:GetService(
          "ReplicatedStorage")
        print(compute(nil, -24, 2.5, 0, 24, 2.5, 0))
      `);
      expect(lines[0]!).toContain('Success');
      expect(lines[1]!).not.toContain('Success');
      h.contexts.destroy();
      // Dangling di akhir juga tidak menghitung cap.
      const manyLast: BundleInstance[] = [];
      for (let i = 0; i < 256; i += 1) {
        manyLast.push(mkLink(`link${i}`, 'att-a', 'att-b'));
      }
      manyLast.push(mkLink('link-dangling', null, null));
      const hLast = await harness(bundle([...base, ...manyLast]));
      const linesLast = await hLast.run(HELPERS + `
        print(compute(nil, -24, 2.5, 0, 24, 2.5, 0))
      `);
      expect(linesLast[0]!).toContain('Success');
      hLast.contexts.destroy();
      // 257 link usable: gagal tertutup NoPath, bukan
      // truncasi diam ke 256 pertama.
      const tooMany: BundleInstance[] = [];
      for (let i = 0; i < 257; i += 1) {
        tooMany.push(mkLink(`link${i}`, 'att-a', 'att-b'));
      }
      const hToo = await harness(bundle([...base, ...tooMany]));
      const linesToo = await hToo.run(HELPERS + `
        print(compute(nil, -24, 2.5, 0, 24, 2.5, 0))
      `);
      expect(linesToo[0]!).toBe('NoPath');
      hToo.contexts.destroy();
    });

  it('regresi Sol4: pilihan rute link murah/mahal + reverse',
    async () => {
      const h = await harness(bundle([
        floor(),
        // Dinding dengan celah jauh di selatan (z > 20).
        part('wall', [0, 6, -10], [2, 12, 40]),
        part('a', [-24, 0.5, 0], [4, 1, 4]),
        part('b', [24, 0.5, 0], [4, 1, 4]),
        node('att-a', 'Attachment', 'a', 'AttA',
          { CFrame: cf([0, 1, 0]) }),
        node('att-b', 'Attachment', 'b', 'AttB',
          { CFrame: cf([0, 1, 0]) }),
        node('link', 'PathfindingLink', WS, 'Portal', {
          Attachment0: ref('att-a'), Attachment1: ref('att-b'),
          Label: 'Portal', IsBidirectional: true,
        }),
      ]));
      const lines = await h.run(HELPERS + `
        print(compute({ Costs = { Portal = 0.1 } },
          -24, 2.5, 0, 24, 2.5, 0))
        print(compute({ Costs = { Portal = 100 } },
          -24, 2.5, 0, 24, 2.5, 0))
        print(compute({ Costs = { Portal = 0.1 } },
          24, 2.5, 0, -24, 2.5, 0))
      `);
      expect(lines[0]!).toContain(':Custom:Portal');
      expect(lines[1]!).toContain('Success');
      expect(lines[1]!).not.toContain(':Custom:Portal');
      expect(lines[2]!).toContain(':Custom:Portal');
      h.contexts.destroy();
    });

  it('regresi Sol4: Path Destroy idempoten + Blocked tunggal',
    async () => {
      const h = await harness(bundle([floor()]));
      await h.run(HELPERS + `
        sharedPath = PFS:CreatePath()
        sharedPath:ComputeAsync(Vector3.new(-10, 2.5, 0),
          Vector3.new(-10, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        local wall = Instance.new("Part")
        wall.Name = "SoloWall"
        wall.Anchored = true
        wall.Size = Vector3.new(4, 10, 4)
        wall.Position = Vector3.new(-10, 5, 0)
        wall.Parent = workspace
      `, 'path-solo');
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const lines = await h.run(`
        print("blockedAt", sharedBlockedAt)
        print("destroy1", pcall(function()
          sharedPath:Destroy() end))
        print("destroy2", pcall(function()
          sharedPath:Destroy() end))
        print("compute-after", pcall(function()
          sharedPath:ComputeAsync(Vector3.new(0, 2.5, 0),
            Vector3.new(4, 2.5, 0)) end))
        print("waypoints-after", pcall(function()
          return sharedPath:GetWaypoints() end))
        print("isa", sharedPath:IsA("Path"),
          sharedPath:IsA("Instance"), sharedPath.ClassName)
      `, 'path-destroy');
      // Path satu waypoint tetap diawasi Blocked indeks 1.
      expect(lines[0]!).toMatch(/blockedAt\s+1\s*$/);
      expect(lines[1]!).toContain('true');
      expect(lines[2]!).toContain('true');
      expect(lines[3]!).toContain('false');
      expect(lines[4]!).toContain('false');
      expect(lines[5]!).toContain('true');
      expect(lines[5]!).toContain('Path');
      h.contexts.destroy();
    });

  it('regresi Sol5: modifier Folder, overflow biaya, strip, koridor',
    async () => {
      // Modifier PassThrough di Folder tidak mewarisi ke
      // part; di Model mewarisi.
      const wall = part('wall', [0, 6, 0], [2, 12, 60], 'holder');
      const hFolder = await harness(bundle([
        floor(),
        node('holder', 'Folder', WS, 'Holder'),
        wall,
        node('gate-mod', 'PathfindingModifier', 'holder',
          'GateMod', { Label: 'Gate', PassThrough: true }),
      ]));
      const linesFolder = await hFolder.run(HELPERS + `
        print(compute(nil, -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(linesFolder[0]!).not.toContain('Success');
      hFolder.contexts.destroy();
      const hModel = await harness(bundle([
        floor(),
        node('holder', 'Model', WS, 'Holder'),
        part('wall', [0, 6, 0], [2, 12, 60], 'holder'),
        node('gate-mod', 'PathfindingModifier', 'holder',
          'GateMod', { Label: 'Gate', PassThrough: true }),
      ]));
      const linesModel = await hModel.run(HELPERS + `
        print(compute(nil, -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(linesModel[0]!).toContain('Success');
      hModel.contexts.destroy();

      // Dua label finite besar berurutan tidak overflow
      // menjadi terlarang: Support=2 x Region=1e308.
      const hCost = await harness(bundle([
        part('floor', [0, -0.4, 0], [60, 0.8, 12]),
        node('support-mod', 'PathfindingModifier', 'floor',
          'SupportMod', { Label: 'Support', PassThrough: false }),
        part('region', [0, 2.5, 0], [8, 5, 12]),
        node('region-mod', 'PathfindingModifier', 'region',
          'RegionMod', { Label: 'Region', PassThrough: true }),
      ]));
      const linesCost = await hCost.run(HELPERS + `
        print(compute({ Costs = { Support = 2, Region = 1e308 } },
          -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(linesCost[0]!).toContain('Success');
      hCost.contexts.destroy();

      // Strip Mud finite di antara pusat sel tidak gratis.
      const hStrip = await harness(bundle([
        part('floor', [0, -0.4, 0], [60, 0.8, 24]),
        part('mud', [1, 0.02, 0], [1, 0.04, 16]),
        node('mud-mod', 'PathfindingModifier', 'mud',
          'MudMod', { Label: 'Mud', PassThrough: false }),
      ]));
      const linesStrip = await hStrip.run(HELPERS + `
        print(compute({ Costs = { Mud = 50 } },
          -20, 2.5, 0, 20, 2.5, 0))
        print(compute(nil, -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(linesStrip[0]!).toContain('Success');
      const stripPts = [...linesStrip[0]!.matchAll(
        /(-?\d+\.\d+),-?\d+\.\d+,(-?\d+\.\d+):/g)]
        .map((m) => [Number(m[1]), Number(m[2])] as const);
      expect(stripPts.some(([, z]) => Math.abs(z) > 8)).toBe(true);
      const segHitsStrip = (
        pts: readonly (readonly [number, number])[],
      ) => pts.some(([ax, az], i) => {
        if (i === 0) return false;
        const [bx, bz] = pts[i - 1]!;
        let t0 = 0; let t1 = 1; let hit = true;
        for (const [a, d, mn, mx] of [
          [ax, bx - ax, 0.5, 1.5], [az, bz - az, -8, 8],
        ] as const) {
          if (d === 0) { if (a < mn || a > mx) hit = false; }
          else {
            let ta = (mn - a) / d; let tb = (mx - a) / d;
            if (ta > tb) [ta, tb] = [tb, ta];
            t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
          }
        }
        return hit && t0 < t1;
      });
      expect(segHitsStrip(stripPts)).toBe(false);
      // Kontrol biaya default menyeberangi strip yang sama.
      const stripDefault = [...linesStrip[1]!.matchAll(
        /(-?\d+\.\d+),-?\d+\.\d+,(-?\d+\.\d+):/g)]
        .map((m) => [Number(m[1]), Number(m[2])] as const);
      expect(linesStrip[1]!).toContain('Success');
      expect(segHitsStrip(stripDefault)).toBe(true);
      hStrip.contexts.destroy();

      // Koridor 3,92 stud tidak muat AgentRadius 2;
      // koridor 4,2 muat.
      const corridor = (half: number) => bundle([
        floor(),
        part('wallN', [0, 5, half + 8], [60, 10, 16]),
        part('wallS', [0, 5, -half - 8], [60, 10, 16]),
      ]);
      const hNarrow = await harness(corridor(1.96));
      const linesNarrow = await hNarrow.run(HELPERS + `
        print(compute({ AgentRadius = 2 },
          -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(linesNarrow[0]!).not.toContain('Success');
      hNarrow.contexts.destroy();
      const hWide = await harness(corridor(2.1));
      const linesWide = await hWide.run(HELPERS + `
        print(compute({ AgentRadius = 2 },
          -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(linesWide[0]!).toContain('Success');
      hWide.contexts.destroy();
    });

  it('regresi Sol5: terrain sudut diagonal + watch lama dipertahankan',
    async () => {
      // Satu kolom terrain tinggi di origin: rute diagonal
      // harus mengelilingi footprint+clearance kolom.
      const heights: number[][] = [];
      const materials: string[][] = [];
      for (let gz = 0; gz < 11; gz += 1) {
        heights.push([]); materials.push([]);
        for (let gx = 0; gx < 16; gx += 1) {
          heights[gz]!.push(gx === 7 && gz === 5 ? 12 : -4);
          materials[gz]!.push('Grass');
        }
      }
      const h = await harness(bundle([
        part('floor', [0, -0.4, 0], [90, 0.8, 36]),
      ], {
        cellSize: 4,
        bounds: { min: [-30, 0, -20], max: [30, 12, 20] },
        heights, materials,
      }));
      const lines = await h.run(HELPERS + `
        print(compute(nil, -24, 2.5, -16, 24, 2.5, 16))
      `);
      expect(lines[0]!).toContain('Success');
      const pts = [...lines[0]!.matchAll(
        /(-?\d+\.\d+),-?\d+\.\d+,(-?\d+\.\d+):/g)]
        .map((m) => [Number(m[1]), Number(m[2])] as const);
      // Kolom terrain tinggi footprint x[-4,0] z[-2,2]:
      // jarak segmen-rect harus >= radius agen 2.
      const pointRect = (px: number, pz: number) => Math.hypot(
        Math.max(-4 - px, 0, px - 0),
        Math.max(-2 - pz, 0, pz - 2));
      const pointSeg = (px: number, pz: number,
        ax: number, az: number, bx: number, bz: number) => {
        const dx = bx - ax; const dz = bz - az;
        const t = Math.max(0, Math.min(1,
          ((px - ax) * dx + (pz - az) * dz)
            / (dx * dx + dz * dz || 1)));
        return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
      };
      for (let i = 1; i < pts.length; i += 1) {
        const [ax, az] = pts[i - 1]!;
        const [bx, bz] = pts[i]!;
        let t0 = 0; let t1 = 1; let hit = true;
        for (const [a, d, mn, mx] of [
          [ax, bx - ax, -4, 0], [az, bz - az, -2, 2],
        ] as const) {
          if (d === 0) { if (a < mn || a > mx) hit = false; }
          else {
            let ta = (mn - a) / d; let tb = (mx - a) / d;
            if (ta > tb) [ta, tb] = [tb, ta];
            t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
          }
        }
        const dist = hit && t0 <= t1 ? 0 : Math.min(
          pointRect(ax, az), pointRect(bx, bz),
          pointSeg(-4, -2, ax, az, bx, bz),
          pointSeg(-4, 2, ax, az, bx, bz),
          pointSeg(0, -2, ax, az, bx, bz),
          pointSeg(0, 2, ax, az, bx, bz));
        expect(dist).toBeGreaterThan(1.89);
      }
      h.contexts.destroy();

      // Cap watch: path ke-33 tidak meng-evict path pertama.
      const h2 = await harness(bundle([floor()]));
      await h2.run(HELPERS + `
        watchPaths = {}
        watchBlocked = {}
        for i = 1, 33 do
          local path = PFS:CreatePath()
          path:ComputeAsync(Vector3.new(-20, 2.5, 0),
            Vector3.new(20, 2.5, 0))
          local at = i
          path.Blocked:Connect(function(index)
            watchBlocked[at] = index
          end)
          watchPaths[i] = path
        end
        print(watchPaths[1].Status.Name,
          watchPaths[33].Status.Name)
        local wall = Instance.new("Part")
        wall.Name = "WatchWall"
        wall.Anchored = true
        wall.Size = Vector3.new(0.2, 10, 20)
        wall.Position = Vector3.new(1, 5, 0)
        wall.Parent = workspace
      `, 'path-watch-cap');
      for (let i = 0; i < 10; i += 1) {
        await h2.contexts.step(0.3);
      }
      const lines2 = await h2.run(
        'print("first", watchBlocked[1], watchBlocked[32], '
        + 'watchBlocked[33], watchPaths[33].Status.Name)',
        'path-watch-cap2');
      // 32 watch pertama fire, path 33 Success tapi
      // tidak diawasi (cap), bukan evict yang lama.
      expect(lines2[0]!).toMatch(
        /first\s+\d+\s+\d+\s+null\s+Success/);
      h2.contexts.destroy();
    });

  it('regresi Sol5: Blocked resume di tengah segmen padat',
    async () => {
      // Slab/overhead bundle CanCollide=false saat compute
      // (grid murah), diaktifkan sesudahnya untuk Blocked.
      const instances: BundleInstance[] = [
        part('floor', [0, -0.4, 0], [120, 0.8, 40]),
      ];
      for (let i = 0; i < 500; i += 1) {
        instances.push(part(`Slab${i}`,
          [i * 0.001, 0.1, 0], [40, 0.2, 4], WS,
          { CanCollide: false }));
        // Overhead z3..7: relevan bbox rute watcher
        // (radius+2) sehingga tetap dipertahankan scan
        // geometri relevan, tetapi di luar footprint
        // clearance segmen z-2..2 sehingga tidak
        // memblokir headroom sendiri.
        instances.push(part(`Over${i}`,
          [i * 0.001, 3, 5], [40, 1, 4], WS,
          { CanCollide: false }));
      }
      const h = await harness(bundle(instances));
      await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-40, 2.5, 0),
          Vector3.new(40, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        for _, wp in sharedPath:GetWaypoints() do
          print("wp", wp.Position.X, wp.Position.Z)
        end
        -- Aktifkan slab + overhead: scan headroom tiap
        -- slab mahal; dinding asli di ujung segmen.
        for _, child in workspace:GetChildren() do
          local prefix = string.sub(child.Name, 1, 4)
          if prefix == "Slab" or prefix == "Over" then
            child.CanCollide = true
          end
        end
        local wall = Instance.new("Part")
        wall.Name = "LateWall"
        wall.Anchored = true
        wall.Size = Vector3.new(0.2, 10, 20)
        wall.Position = Vector3.new(24, 5, 0)
        wall.Parent = workspace
      `, 'path-blocked-resume');
      await h.contexts.step(0.3);
      const early = await h.run(
        'print("early", sharedBlockedAt)', 'path-blocked-resume2');
      // Budget tick pertama habis di scan headroom:
      // belum fire, resume tick berikutnya.
      expect(early[0]!).toContain('null');
      for (let i = 0; i < 40; i += 1) {
        await h.contexts.step(0.3);
      }
      const lines = await h.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-blocked-resume3');
      expect(lines[0]!).toMatch(/blockedAt\s+2\s*$/);
      // Geometri: waypoint -40 -> 26 -> 40; slab padat
      // x[-20,20] dan LateWall x=24 sama-sama di segmen
      // 1->2, jadi resume tengah segmen yang terbukti.
      expect(h.output).toContain('wp\t-40\t0');
      expect(h.output).toContain('wp\t26\t0');
      expect(h.output).toContain('wp\t40\t0');
      h.contexts.destroy();
      // Kontrol dinding saja (tanpa slab padat) fire
      // pada step pertama yang sama.
      const hc = await harness(bundle([
        part('floor', [0, -0.4, 0], [120, 0.8, 40]),
      ]));
      await hc.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-40, 2.5, 0),
          Vector3.new(40, 2.5, 0))
        local wall = Instance.new("Part")
        wall.Name = "LateWall"
        wall.Anchored = true
        wall.Size = Vector3.new(0.2, 10, 20)
        wall.Position = Vector3.new(24, 5, 0)
        wall.Parent = workspace
      `, 'path-blocked-control');
      await hc.contexts.step(0.3);
      const control = await hc.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-blocked-control2');
      expect(control[0]!).toMatch(/blockedAt\s+2\s*$/);
      hc.contexts.destroy();
      // Kontrol padat tanpa dinding: scan selesai tanpa
      // fire, jadi event di atas memang dari LateWall.
      const denseInstances: BundleInstance[] = [
        part('floor', [0, -0.4, 0], [120, 0.8, 40]),
      ];
      for (let i = 0; i < 500; i += 1) {
        denseInstances.push(part(`Slab${i}`,
          [i * 0.001, 0.1, 0], [40, 0.2, 4], WS,
          { CanCollide: false }));
        denseInstances.push(part(`Over${i}`,
          [i * 0.001, 3, 10], [40, 1, 4], WS,
          { CanCollide: false }));
      }
      const hd = await harness(bundle(denseInstances));
      await hd.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-40, 2.5, 0),
          Vector3.new(40, 2.5, 0))
        for _, child in workspace:GetChildren() do
          local prefix = string.sub(child.Name, 1, 4)
          if prefix == "Slab" or prefix == "Over" then
            child.CanCollide = true
          end
        end
      `, 'path-blocked-dense-control');
      for (let i = 0; i < 40; i += 1) {
        await hd.contexts.step(0.3);
      }
      const denseControl = await hd.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-blocked-dense-control2');
      expect(denseControl[0]!).toContain('null');
      hd.contexts.destroy();
    }, 60000);

  it('regresi Sol6: terrain swept, ceiling naik, crest, lantai hilang',
    async () => {
      // Ridge terrain 1 stud z[0.5,1.5) di dalam footprint
      // agen radius 2 sepanjang z=0 tidak boleh ditembus.
      const heights: number[][] = [];
      const materials: string[][] = [];
      for (let gz = 0; gz < 41; gz += 1) {
        heights.push([]); materials.push([]);
        for (let gx = 0; gx < 61; gx += 1) {
          const ridge = gz === 21 && gx >= 25 && gx <= 35;
          heights[gz]!.push(ridge ? 12 : -4);
          materials[gz]!.push('Grass');
        }
      }
      const h = await harness(bundle([
        part('floor', [0, -0.4, 0], [90, 0.8, 36]),
      ], {
        cellSize: 1,
        bounds: { min: [-30, 0, -20], max: [30, 12, 20] },
        heights, materials,
      }));
      const lines = await h.run(HELPERS + `
        print(compute(nil, -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(lines[0]!).toContain('Success');
      const pts = [...lines[0]!.matchAll(
        /(-?\d+\.\d+),-?\d+\.\d+,(-?\d+\.\d+):/g)]
        .map((m) => [Number(m[1]), Number(m[2])] as const);
      expect(pts.some(([, z]) => Math.abs(z) > 1.5)).toBe(true);
      // Setiap segmen membersihkan ridge x[-5,5] z[0.5,1.5]
      // sejauh radius agen 2 (jarak segmen-rect capsule).
      const pointRect = (px: number, pz: number) => Math.hypot(
        Math.max(-5.5 - px, 0, px - 5.5),
        Math.max(0.5 - pz, 0, pz - 1.5));
      const pointSeg = (px: number, pz: number,
        ax: number, az: number, bx: number, bz: number) => {
        const dx = bx - ax; const dz = bz - az;
        const t = Math.max(0, Math.min(1,
          ((px - ax) * dx + (pz - az) * dz)
            / (dx * dx + dz * dz || 1)));
        return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
      };
      for (let i = 1; i < pts.length; i += 1) {
        const [ax, az] = pts[i - 1]!;
        const [bx, bz] = pts[i]!;
        let t0 = 0; let t1 = 1; let hit = true;
        for (const [a, d, mn, mx] of [
          [ax, bx - ax, -5.5, 5.5], [az, bz - az, 0.5, 1.5],
        ] as const) {
          if (d === 0) { if (a < mn || a > mx) hit = false; }
          else {
            let ta = (mn - a) / d; let tb = (mx - a) / d;
            if (ta > tb) [ta, tb] = [tb, ta];
            t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
          }
        }
        const dist = hit && t0 <= t1 ? 0 : Math.min(
          pointRect(ax, az), pointRect(bx, bz),
          pointSeg(-5.5, 0.5, ax, az, bx, bz),
          pointSeg(-5.5, 1.5, ax, az, bx, bz),
          pointSeg(5.5, 0.5, ax, az, bx, bz),
          pointSeg(5.5, 1.5, ax, az, bx, bz));
        expect(dist).toBeGreaterThan(1.99);
      }
      h.contexts.destroy();

      // Ceiling hanya overlap bagian rendah edge naik.
      const h2 = await harness(bundle([
        part('floor', [0, -0.4, 0], [40, 0.8, 20]),
        part('platform', [6, 0.75, 0], [9, 1.5, 20]),
        part('ceiling', [0.75, 6.3, 0], [0.3, 1, 20]),
      ]));
      const lines2 = await h2.run(HELPERS + `
        print(compute({ AgentRadius = 0.5 },
          -10, 2.5, 0, 10, 4, 0))
      `);
      expect(lines2[0]!).toContain('Success');
      h2.contexts.destroy();

      // Crest terrain: shortcut spacing besar tidak
      // meninggalkan waypoint di dalam ridge.
      const crestHeights: number[][] = [];
      const crestMaterials: string[][] = [];
      const profile = [0, 0, 0, 1, 2, 3, 4, 5, 4, 3,
        2, 1, 0, 0, 0, 0];
      for (let gz = 0; gz < 11; gz += 1) {
        crestHeights.push([...profile]);
        crestMaterials.push(profile.map(() => 'Grass'));
      }
      const h3 = await harness(bundle([], {
        cellSize: 4,
        bounds: { min: [-30, 0, -20], max: [30, 5, 20] },
        heights: crestHeights, materials: crestMaterials,
      }));
      const lines3 = await h3.run(HELPERS + `
        print(compute({ WaypointSpacing = 100 },
          -24, 2.5, 0, 24, 2.5, 0))
      `);
      expect(lines3[0]!).toContain('Success');
      const crestPts = [...lines3[0]!.matchAll(
        /(-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+):/g)]
        .map((m) => [Number(m[1]), Number(m[2]),
          Number(m[3])] as const);
      expect(Math.max(...crestPts.map(([, y]) => y)))
        .toBeGreaterThan(6);
      // Segmen yang overlap kolom crest x[-4,0] height 5:
      // kaki minimum overlap + STEP_UP 2 harus >= 5.
      for (let i = 1; i < crestPts.length; i += 1) {
        const [ax, ay] = crestPts[i - 1]!;
        const [bx, by] = crestPts[i]!;
        if (bx === ax) continue;
        const ta = (-4 - ax) / (bx - ax);
        const tb = (0 - ax) / (bx - ax);
        const lo = Math.max(0, Math.min(ta, tb));
        const hi = Math.min(1, Math.max(ta, tb));
        if (lo >= hi) continue;
        const feetLo = ay - 2.5 + (by - ay) * lo;
        const feetHi = ay - 2.5 + (by - ay) * hi;
        expect(Math.min(feetLo, feetHi) + 2)
          .toBeGreaterThanOrEqual(5 - 0.11);
      }
      h3.contexts.destroy();

      // Strip lantai sempit hilang di tengah segmen Walk
      // terdeteksi Blocked (support kontinu).
      const h4 = await harness(bundle([
        part('floorW', [-10, -0.4, 0], [20, 0.8, 20]),
        part('tile', [0.5, -0.4, 0], [1, 0.8, 20]),
        part('floorE', [10.5, -0.4, 0], [19, 0.8, 20]),
      ]));
      await h4.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-16, 2.5, 0),
          Vector3.new(16, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        workspace.tile:Destroy()
      `, 'path-floor-strip');
      await h4.contexts.step(0.3);
      await h4.contexts.step(0.3);
      const lines4 = await h4.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-floor-strip2');
      expect(lines4[0]!).toMatch(/blockedAt\s+2\s*$/);
      h4.contexts.destroy();
    }, 20000);

  it('regresi Sol7: slab rendah di atas step + forbidden di bawah',
    async () => {
      // Slab y2,6-2,9 di atas step 1,5: agen tinggi 2,5
      // lolos pendekatan, menabrak sesudah step up.
      const h = await harness(bundle([
        part('floor', [0, -0.4, 0], [40, 0.8, 20]),
        part('step', [10, 0.75, 0], [20, 1.5, 20]),
        part('slab', [5, 2.75, 0], [10, 0.3, 20]),
      ]));
      const lines = await h.run(HELPERS + `
        print(compute({ AgentRadius = 0.5, AgentHeight = 2.5,
          AgentCanJump = false }, -10, 1.25, 0, 15, 2.75, 0))
        workspace.slab:Destroy()
        print(compute({ AgentRadius = 0.5, AgentHeight = 2.5,
          AgentCanJump = false }, -10, 1.25, 0, 15, 2.75, 0))
      `);
      expect(lines[0]!).not.toContain('Success');
      expect(lines[1]!).toContain('Success');
      h.contexts.destroy();

      // Volume forbidden PassThrough di bawah kaki
      // sepanjang penyeberangan XZ mentah edge naik
      // tidak memblokir (x2..6 top1, center-footprint
      // Dot88 P2-1 di bawah).
      const h2 = await harness(bundle([
        part('floor', [0, -0.4, 0], [40, 0.8, 20]),
        part('platform', [10, 1, 0], [20, 2, 20]),
        part('buried', [4, 0.5, 0], [4, 1, 20]),
        node('buried-mod', 'PathfindingModifier', 'buried',
          'BuriedMod', { Label: 'Mud', PassThrough: true }),
      ]));
      const lines2 = await h2.run(HELPERS + `
        print(compute({ Costs = { Mud = math.huge } },
          -10, 2.5, 0, 10, 4.5, 0))
      `);
      expect(lines2[0]!).toContain('Success');
      h2.contexts.destroy();
    });

  it('regresi Dot88 P2-1: forbidden PassThrough '
    + 'center-footprint search/LOS/Blocked/titik', async () => {
      // Semantik Dot: forbidden PassThrough hanya
      // terlarang bila pusat agen menyeberangi XZ mentah
      // volume + overlap vertikal. Pusat di luar XZ
      // mentah tetapi dalam AgentRadius tetap boleh;
      // clearance radius hanya obstacle fisik.
      const parsePts = (line: string) => [...line.matchAll(
        /(-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+):/g)]
        .map((m) => [Number(m[1]), Number(m[2]),
          Number(m[3])] as const);
      const expectRawClear = (
        line: string,
        bounds: readonly [number, number, number, number],
        top: number,
      ) => {
        const pts = parsePts(line);
        for (let i = 1; i < pts.length; i += 1) {
          const [ax, ay, az] = pts[i - 1]!;
          const [bx, by, bz] = pts[i]!;
          // Interval t segmen vs XZ mentah volume saja,
          // tanpa perluasan clearance radius.
          let t0 = 0; let t1 = 1; let hit = true;
          for (const [a, d, mn, mx] of [
            [ax, bx - ax, bounds[0], bounds[1]],
            [az, bz - az, bounds[2], bounds[3]],
          ] as const) {
            if (d === 0) { if (a < mn || a > mx) hit = false; }
            else {
              let ta = (mn - a) / d; let tb = (mx - a) / d;
              if (ta > tb) [ta, tb] = [tb, ta];
              t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
            }
          }
          if (hit && t0 <= t1) {
            const feet0 = ay - 2.5 + (by - ay) * t0;
            const feet1 = ay - 2.5 + (by - ay) * t1;
            expect(Math.min(feet0, feet1))
              .toBeGreaterThanOrEqual(top - 0.051);
          }
        }
        return pts;
      };

      // Lereng bertangga top 4->0, volume forbidden
      // PassThrough di batas band x-11..-9 top 3,4:
      // edge sel x-10 (kaki 4) -> x-8 (kaki 3) menyeberangi
      // XZ mentah pada kaki 4..3,5 di atas top, walau
      // interval radius-expanded mencapai kaki 3 < 3,4
      // dan pusat sel tetangga dalam radius volume.
      // Center-footprint: rute lurus z=0 boleh. Volume
      // dinaikkan ke top 3,9 sehingga kaki sepanjang
      // interval mentah di bawah top: edge itu terlarang,
      // rute detour Success tanpa segmen menembus
      // interval mentah di bawah top (slope vertical
      // raw interval di search/LOS).
      const bands = [
        part('band4', [-20, 2, 0], [20, 4, 40]),
        part('band3', [-5, 1.5, 0], [10, 3, 40]),
        part('band2', [5, 1, 0], [10, 2, 40]),
        part('band1', [15, 0.5, 0], [10, 1, 40]),
        part('band0', [25, -0.4, 0], [10, 0.8, 40]),
      ];
      const forbidden = part(
        'forbidden', [-10, 1.7, 0], [2, 3.4, 20]);
      const forbiddenMod = node(
        'forbidden-mod', 'PathfindingModifier', 'forbidden',
        'ForbiddenMod', { Label: 'Mud', PassThrough: true });
      const h = await harness(bundle(
        [...bands, forbidden, forbiddenMod]));
      const lines = await h.run(HELPERS + `
        print(compute({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } },
          -20, 6.5, 0, 25, 2.5, 0))
        workspace.forbidden.Size = Vector3.new(2, 3.9, 20)
        workspace.forbidden.CFrame =
          CFrame.new(-10, 1.95, 0)
        print(compute({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } },
          -20, 6.5, 0, 25, 2.5, 0))
      `);
      expect(lines[0]!).toContain('Success');
      const slopePts = expectRawClear(
        lines[0]!, [-11, -9, -10, 10], 3.4);
      expect(slopePts.every((pt) => pt[2] === 0)).toBe(true);
      expect(lines[1]!).toContain('Success');
      const slopeCrossPts = expectRawClear(
        lines[1]!, [-11, -9, -10, 10], 3.9);
      expect(slopeCrossPts.some((pt) => pt[2] !== 0))
        .toBe(true);
      h.contexts.destroy();

      // Blocked occupancy waypoint: volume forbidden
      // di samping waypoint finish (pusat di luar XZ
      // mentah, dalam radius) tidak mem-fire; volume
      // yang menutup pusat finish sesudahnya fire 2.
      const h2 = await harness(bundle([floor()]));
      await h2.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        local box = Instance.new("Part")
        box.Name = "ForbiddenBesideFinish"
        box.Anchored = true
        box.Size = Vector3.new(4, 2, 2)
        box.CFrame = CFrame.new(20, 0, 2)
        box.Parent = workspace
        local mod = Instance.new("PathfindingModifier")
        mod.Label = "Mud"
        mod.PassThrough = true
        mod.Parent = box
      `, 'path-dot88-blocked-point');
      await h2.contexts.step(0.3);
      await h2.contexts.step(0.3);
      const lines2 = await h2.run(`
        print("blockedAt", sharedBlockedAt)
        local box = Instance.new("Part")
        box.Name = "ForbiddenOnFinish"
        box.Anchored = true
        box.Size = Vector3.new(2, 2, 2)
        box.CFrame = CFrame.new(20, 0, 0)
        box.Parent = workspace
        local mod = Instance.new("PathfindingModifier")
        mod.Label = "Mud"
        mod.PassThrough = true
        mod.Parent = box
      `, 'path-dot88-blocked-point2');
      expect(lines2[0]!).toMatch(/blockedAt\s+(nil|null)\s*$/);
      await h2.contexts.step(0.3);
      await h2.contexts.step(0.3);
      const lines2b = await h2.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-dot88-blocked-point3');
      expect(lines2b[0]!).toMatch(/blockedAt\s+2\s*$/);
      h2.contexts.destroy();

      // Blocked non-cross: pusat segmen z=0 tidak
      // menyeberangi XZ mentah volume z1..3 walau dalam
      // radius 2 di atas kaki: tidak fire. Volume yang
      // menyeberangi pusat z-1..1 sesudahnya fire 2.
      const h3 = await harness(bundle([floor()]));
      await h3.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        local box = Instance.new("Part")
        box.Name = "ForbiddenSide"
        box.Anchored = true
        box.Size = Vector3.new(2, 2, 2)
        box.CFrame = CFrame.new(0, 0, 2)
        box.Parent = workspace
        local mod = Instance.new("PathfindingModifier")
        mod.Label = "Mud"
        mod.PassThrough = true
        mod.Parent = box
      `, 'path-dot88-blocked-noncross');
      await h3.contexts.step(0.3);
      await h3.contexts.step(0.3);
      const lines3 = await h3.run(`
        print("blockedAt", sharedBlockedAt)
        local box = Instance.new("Part")
        box.Name = "ForbiddenCross"
        box.Anchored = true
        box.Size = Vector3.new(2, 2, 2)
        box.CFrame = CFrame.new(0, 0, 0)
        box.Parent = workspace
        local mod = Instance.new("PathfindingModifier")
        mod.Label = "Mud"
        mod.PassThrough = true
        mod.Parent = box
      `, 'path-dot88-blocked-noncross2');
      expect(lines3[0]!).toMatch(/blockedAt\s+(nil|null)\s*$/);
      await h3.contexts.step(0.3);
      await h3.contexts.step(0.3);
      const lines3b = await h3.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-dot88-blocked-noncross3');
      expect(lines3b[0]!).toMatch(/blockedAt\s+2\s*$/);
      h3.contexts.destroy();

      // Titik start/finish di luar XZ mentah volume
      // forbidden (x1,5..3,5) tetapi dalam radius:
      // bukan FailStart/FailFinishNotEmpty, rute detour
      // Success tanpa menyeberangi XZ mentah. Titik di
      // dalam XZ mentah tetap Fail*NotEmpty.
      const h4 = await harness(bundle([
        floor(),
        part('forbidden', [2.5, 1.5, 0], [2, 3, 10]),
        node('forbidden-mod', 'PathfindingModifier',
          'forbidden', 'ForbiddenMod',
          { Label: 'Mud', PassThrough: true }),
      ]));
      const lines4 = await h4.run(HELPERS + `
        print(compute({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } },
          0, 2.5, 0, 20, 2.5, 0))
        print(compute({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } },
          20, 2.5, 0, 0, 2.5, 0))
        print(compute({ Costs = { Mud = math.huge } },
          2.5, 2.5, 0, 20, 2.5, 0))
        print(compute({ Costs = { Mud = math.huge } },
          20, 2.5, 0, 2.5, 2.5, 0))
      `);
      expect(lines4[0]!).toContain('Success');
      expectRawClear(lines4[0]!, [1.5, 3.5, -5, 5], 3);
      expect(lines4[1]!).toContain('Success');
      expectRawClear(lines4[1]!, [1.5, 3.5, -5, 5], 3);
      expect(lines4[2]!).toContain('FailStartNotEmpty');
      expect(lines4[3]!).toContain('FailFinishNotEmpty');
      h4.contexts.destroy();

      // Search/LOS non-cross lurus vs obstacle fisik
      // geometri sama: volume forbidden PassThrough
      // z1..3 di samping pusat z=0 (dalam radius 2)
      // tidak menghalangi garis lurus; part fisik yang
      // sama tanpa PassThrough memakai clearance radius
      // sehingga rute harus detour.
      const h5 = await harness(bundle([floor()]));
      const lines5 = await h5.run(HELPERS + `
        local box = Instance.new("Part")
        box.Name = "ForbiddenSide"
        box.Anchored = true
        box.Size = Vector3.new(2, 10, 2)
        box.CFrame = CFrame.new(0, 5, 2)
        box.Parent = workspace
        local mod = Instance.new("PathfindingModifier")
        mod.Label = "Mud"
        mod.PassThrough = true
        mod.Parent = box
        print(compute({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } },
          -20, 2.5, 0, 20, 2.5, 0))
        box:Destroy()
        local wall = Instance.new("Part")
        wall.Name = "PhysicalSide"
        wall.Anchored = true
        wall.Size = Vector3.new(2, 10, 2)
        wall.CFrame = CFrame.new(0, 5, 2)
        wall.Parent = workspace
        print(compute({ WaypointSpacing = 100,
          Costs = { Mud = math.huge } },
          -20, 2.5, 0, 20, 2.5, 0))
      `);
      expect(lines5[0]!).toContain('Success');
      expect(parsePts(lines5[0]!)).toHaveLength(2);
      expect(lines5[1]!).toContain('Success');
      expect(parsePts(lines5[1]!).length).toBeGreaterThan(2);
      h5.contexts.destroy();
    }, 30000);

  it('regresi Dot88: watcher >30000 descendant degraded '
    + 'lalu Blocked', async () => {
      // Compute saat dunia di bawah cap, lalu dinding
      // menyeberangi rute + >30000 descendant pengisi
      // ditambah. Watcher tidak boleh berhenti diam:
      // warn degraded sekali, scan relevan dilanjutkan
      // tick berikutnya, Blocked tetap fire indeks 2.
      // Pengisi awal di ReplicatedStorage (tidak dihitung
      // scan Workspace ComputeAsync), dipindah utuh ke
      // Workspace sesudah compute: satu reparent subtree,
      // bukan 30001 Instance.new yang O(n^2) di harness.
      const filler: BundleInstance[] = [
        node('rs', 'ReplicatedStorage', 'game',
          'ReplicatedStorage'),
        node('filler', 'Folder', 'rs', 'Filler'),
      ];
      for (let i = 0; i < 30001; i += 1) {
        filler.push(node(`f${i}`, 'Folder', 'filler'));
      }
      const h = await harness(bundle([floor(), ...filler]));
      const lines = await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        local wall = Instance.new("Part")
        wall.Name = "CrossWall"
        wall.Anchored = true
        wall.Size = Vector3.new(0.2, 10, 20)
        wall.CFrame = CFrame.new(0, 5, 0)
        wall.Parent = workspace
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
        print("filler", #workspace.Filler:GetChildren())
      `, 'path-dot88-watcher');
      expect(lines[0]!).toContain('Success');
      expect(lines[1]!).toMatch(/filler\s+30001\s*$/);
      for (let i = 0; i < 4; i += 1) {
        await h.contexts.step(0.3);
      }
      const lines2 = await h.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-dot88-watcher2');
      expect(lines2[0]!).toMatch(/blockedAt\s+2\s*$/);
      const degraded = h.output.filter(
        (line) => line.includes('Blocked watcher degraded'));
      expect(degraded).toHaveLength(1);
      h.contexts.destroy();
    }, 30000);

  it('regresi Dot88 P2-02: dekorasi noncollidable '
    + 'overlap >30000 tidak membuang scan watcher',
    async () => {
      // >30000 part CanCollide=false tanpa label overlap
      // rute + dinding nyata: cap kandidat hanya menghitung
      // collision/modifier/support, jadi scan multi-chunk
      // selesai dan Blocked dinding tetap fire. Sebelum
      // fix cap AABB mentah membuang tiap scan.
      const filler: BundleInstance[] = [
        node('rs', 'ReplicatedStorage', 'game',
          'ReplicatedStorage'),
        node('deco', 'Folder', 'rs', 'Deco'),
      ];
      for (let i = 0; i < 30001; i += 1) {
        filler.push(part(`d${i}`, [0, 1, 0], [2, 2, 2],
          'deco', { CanCollide: false }));
      }
      const h = await harness(bundle([floor(), ...filler]));
      const lines = await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        local wall = Instance.new("Part")
        wall.Name = "CrossWall"
        wall.Anchored = true
        wall.Size = Vector3.new(0.2, 10, 20)
        wall.CFrame = CFrame.new(0, 5, 0)
        wall.Parent = workspace
        game:GetService("ReplicatedStorage").Deco.Parent =
          workspace
        print("deco", #workspace.Deco:GetChildren())
      `, 'path-dot88-deco');
      expect(lines[0]!).toContain('Success');
      expect(lines[1]!).toMatch(/deco\s+30001\s*$/);
      for (let i = 0; i < 5; i += 1) {
        await h.contexts.step(0.3);
      }
      const lines2 = await h.run(
        'print("blockedAt", sharedBlockedAt)',
        'path-dot88-deco2');
      expect(lines2[0]!).toMatch(/blockedAt\s+2\s*$/);
      const degraded = h.output.filter(
        (line) => line.includes('Blocked watcher degraded'));
      expect(degraded).toHaveLength(1);
      h.contexts.destroy();
    }, 60000);

  it('regresi Dot88 P2: seamless floor replacement '
    + 'lintas chunk scan tidak false Blocked, '
    + 'removal asli fire sekali', async () => {
      // Lantai A awalnya di luar bounds (chunk awal
      // melewatkannya), lantai B menopang rute. Sesudah
      // chunk pertama scan multi-tick, A pindah persis ke
      // posisi B dan B dihapus di tick yang sama: rute
      // tetap tertopang, tidak boleh Blocked. Lalu A
      // benar-benar dihapus: Blocked fire tepat sekali.
      const filler: BundleInstance[] = [
        node('rs', 'ReplicatedStorage', 'game',
          'ReplicatedStorage'),
        node('filler', 'Folder', 'rs', 'Filler'),
      ];
      for (let i = 0; i < 30001; i += 1) {
        filler.push(node(`f${i}`, 'Folder', 'filler'));
      }
      const h = await harness(bundle([
        part('floorA', [0, -0.4, 1000], [90, 0.8, 60]),
        floor(),
        ...filler,
      ]));
      const lines = await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedCount = 0
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedCount += 1
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
      `, 'path-dot88-seamless');
      expect(lines[0]!).toContain('Success');
      // Chunk pertama scan (budget habis di filler).
      await h.contexts.step(0.3);
      await h.run(`
        workspace.floorA.CFrame = CFrame.new(0, -0.4, 0)
        workspace.floor:Destroy()
      `, 'path-dot88-seamless-swap');
      // Scan selesai: missing-support hasil membership
      // basi belum terkonfirmasi (warn diagnostik, belum
      // fire); scan konfirmasi berikutnya menemukan
      // lantai A dan membersihkan klaim pending, jadi
      // tidak pernah fire walau dilewati dua siklus
      // konfirmasi penuh (6 tick).
      for (let i = 0; i < 6; i += 1) {
        await h.contexts.step(0.3);
      }
      const lines2 = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot88-seamless2');
      expect(lines2[0]!).toMatch(/blocked\s+0\s+(nil|null)\s*$/);
      // Removal asli terjadi di tengah scan berjalan
      // (chunk pertama scan berikutnya sudah lewat saat
      // floorA di-Destroy): revisi route-local berubah
      // di tengah scan, jadi scan itu tidak dihitung
      // (nonterminal uncertain), lalu hilang pada scan
      // deteksi stabil + dua scan konfirmasi resumable
      // (2 chunk/scan = fire pada tick ke-8, bukan
      // sinkron pada tick evaluasi pertama), fire tepat
      // sekali (indeks 1: support waypoint pertama
      // hilang).
      await h.run('workspace.floorA:Destroy()',
        'path-dot88-seamless-remove');
      for (let i = 0; i < 4; i += 1) {
        await h.contexts.step(0.3);
      }
      const linesMid = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot88-seamless-mid');
      expect(linesMid[0]!).toMatch(/blocked\s+0\s+(nil|null)\s*$/);
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const linesStill = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot88-seamless-still');
      expect(linesStill[0]!).toMatch(
        /blocked\s+0\s+(nil|null)\s*$/);
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const lines3 = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot88-seamless3');
      expect(lines3[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      // Diagnostik membedakan belum terkonfirmasi dari
      // terkonfirmasi: satu warn per episode pending
      // (swap + removal), lengkap hitungan chunk/kandidat.
      const unconfirmed = h.output.filter(
        (line) => line.includes('missing-support belum '
          + 'terkonfirmasi'));
      expect(unconfirmed).toHaveLength(2);
      expect(unconfirmed[0]!).toMatch(
        /scan 2 chunk, kandidat \d+/);
      h.contexts.destroy();
    }, 60000);

  it('regresi Dot89 P2: validasi missing-support '
    + 'resumable berbagi budget, fairness path lain, '
    + 'deteksi eventual terhitung tick', async () => {
      // Dunia multi-chunk (>30000 descendant): path A
      // kehilangan lantai, path B kehilangan lantai +
      // dinding nyata menyeberangi segmennya. Validasi
      // missing-support A tidak boleh memindai 300000
      // record sinkron / mengecek daftar semua rute:
      // B fire pada tick evaluasi pertama (fairness,
      // obstacle terkonfirmasi geometri final), A baru
      // fire sesudah dua scan konfirmasi resumable
      // (2 chunk/scan: tick 2 pending, 4 konfirmasi 1,
      // 6 konfirmasi 2) tepat sekali.
      const filler: BundleInstance[] = [
        node('rs', 'ReplicatedStorage', 'game',
          'ReplicatedStorage'),
        node('filler', 'Folder', 'rs', 'Filler'),
      ];
      for (let i = 0; i < 30001; i += 1) {
        filler.push(node(`f${i}`, 'Folder', 'filler'));
      }
      const h = await harness(bundle([
        part('floor', [0, -0.4, 50], [90, 0.8, 160]),
        ...filler,
      ]));
      const lines = await h.run(HELPERS + `
        pathA = PFS:CreatePath({ WaypointSpacing = 100 })
        pathB = PFS:CreatePath({ WaypointSpacing = 100 })
        blockedA = nil
        blockedB = nil
        countA = 0
        pathA.Blocked:Connect(function(index)
          countA += 1
          blockedA = index
        end)
        pathB.Blocked:Connect(function(index)
          blockedB = index
        end)
        pathA:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        pathB:ComputeAsync(Vector3.new(-20, 2.5, 100),
          Vector3.new(20, 2.5, 100))
        print(pathA.Status.Name, pathB.Status.Name)
        workspace.floor:Destroy()
        local wall = Instance.new("Part")
        wall.Name = "WallB"
        wall.Anchored = true
        wall.Size = Vector3.new(0.2, 10, 20)
        wall.CFrame = CFrame.new(0, 5, 100)
        wall.Parent = workspace
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
      `, 'path-dot89-fairness');
      expect(lines[0]!).toContain('Success');
      // Tick 1 chunk scan pertama, tick 2 evaluasi:
      // B fire dinding, A belum terkonfirmasi.
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const early = await h.run(
        'print("early", blockedA, blockedB)',
        'path-dot89-fairness2');
      expect(early[0]!).toMatch(
        /early\s+(nil|null)\s+2\s*$/);
      // Tick 3-4 konfirmasi pertama: A belum fire.
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const mid = await h.run(
        'print("mid", blockedA, countA)',
        'path-dot89-fairness3');
      expect(mid[0]!).toMatch(/mid\s+(nil|null)\s+0\s*$/);
      // Tick 5-6 konfirmasi kedua: A fire tepat sekali.
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const late = await h.run(
        'print("late", blockedA, countA)',
        'path-dot89-fairness4');
      expect(late[0]!).toMatch(/late\s+1\s+1\s*$/);
      const unconfirmed = h.output.filter(
        (line) => line.includes('missing-support belum '
          + 'terkonfirmasi'));
      expect(unconfirmed).toHaveLength(1);
      expect(unconfirmed[0]!).toMatch(
        /scan 2 chunk, kandidat \d+/);
      h.contexts.destroy();
    }, 60000);

  it('regresi Dot89 P2: swap lantai pada scan '
    + 'konfirmasi terakhir tidak false Blocked, '
    + 'removal asli fire sekali', async () => {
      // Lantai B dihapus sebelum scan pertama: klaim
      // missing-support pending + satu konfirmasi stabil.
      // Pada scan konfirmasi terakhir (chunk pertama
      // sudah lewat, lantai A masih di luar bounds saat
      // chunk-nya), A pindah persis menggantikan B:
      // membership kandidat scan itu melewatkan A, tetapi
      // revisi route-local berubah di tengah scan jadi
      // hitungan konfirmasi scan itu dibatalkan
      // (nonterminal uncertain), bukan fire palsu.
      // Scan stabil berikutnya menemukan A. Lalu A
      // benar-benar dihapus sebelum scan berikutnya:
      // deteksi + dua konfirmasi stabil fire tepat
      // sekali.
      const filler: BundleInstance[] = [
        node('rs', 'ReplicatedStorage', 'game',
          'ReplicatedStorage'),
        node('filler', 'Folder', 'rs', 'Filler'),
      ];
      for (let i = 0; i < 30001; i += 1) {
        filler.push(node(`f${i}`, 'Folder', 'filler'));
      }
      const h = await harness(bundle([
        part('floorA', [0, -0.4, 1000], [90, 0.8, 60]),
        floor(),
        ...filler,
      ]));
      const lines = await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedCount = 0
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedCount += 1
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
        workspace.floor:Destroy()
      `, 'path-dot89-final-swap');
      expect(lines[0]!).toContain('Success');
      // Tick 1-2 scan deteksi (pending), 3-4 konfirmasi
      // pertama, 5 chunk pertama konfirmasi terakhir.
      for (let i = 0; i < 5; i += 1) {
        await h.contexts.step(0.3);
      }
      await h.run(
        'workspace.floorA.CFrame = CFrame.new(0, -0.4, 0)',
        'path-dot89-final-swap-in');
      // Tick 6 scan konfirmasi terakhir selesai tanpa
      // A di kandidat: tidak fire. Tick 7-12 scan stabil
      // menemukan A dan membersihkan klaim; tetap 0.
      for (let i = 0; i < 7; i += 1) {
        await h.contexts.step(0.3);
      }
      const lines2 = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot89-final-swap2');
      expect(lines2[0]!).toMatch(/blocked\s+0\s+(nil|null)\s*$/);
      // Removal asli sebelum scan berikutnya mulai:
      // tick 1-2 deteksi, 3-4 konfirmasi pertama (belum
      // fire), 5-6 konfirmasi kedua fire tepat sekali.
      await h.run('workspace.floorA:Destroy()',
        'path-dot89-final-remove');
      for (let i = 0; i < 4; i += 1) {
        await h.contexts.step(0.3);
      }
      const linesMid = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot89-final-mid');
      expect(linesMid[0]!).toMatch(/blocked\s+0\s+(nil|null)\s*$/);
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const lines3 = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot89-final3');
      expect(lines3[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const lines4 = await h.run(
        'print("blocked", sharedBlockedCount, sharedBlockedAt)',
        'path-dot89-final4');
      expect(lines4[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      const unconfirmed = h.output.filter(
        (line) => line.includes('missing-support belum '
          + 'terkonfirmasi'));
      expect(unconfirmed).toHaveLength(2);
      h.contexts.destroy();
    }, 60000);

  it('regresi Dot89 P3: revalidasi blocker resumed '
    + 'berbagi budget tick, bukan 100000 terpisah',
    async () => {
      // Segmen padat 600 slab x 600 overhead: scan
      // headroom resumed menemukan LateWall di akhir
      // segmen. Budget revalidasi blocker dicadangkan
      // di dalam budget tick bersama sebelum scan
      // resumed jalan dan maks langkahnya di-pin ke
      // sisa budget bersama aktual, jadi scan resumed
      // yield satu tick lebih awal daripada memakai
      // budget terpisah 100000 yang baru di-debit
      // sesudah melampaui budget bersama: belum fire
      // pada tick ke-2, fire tepat sekali tick ke-3.
      const instances: BundleInstance[] = [
        part('floor', [0, -0.4, 0], [120, 0.8, 40]),
      ];
      for (let i = 0; i < 600; i += 1) {
        instances.push(part(`Slab${i}`,
          [i * 0.001, 0.1, 0], [40, 0.2, 4], WS,
          { CanCollide: false }));
        instances.push(part(`Over${i}`,
          [i * 0.001, 3, 5], [40, 1, 4], WS,
          { CanCollide: false }));
      }
      const h = await harness(bundle(instances));
      await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedCount = 0
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedCount += 1
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-40, 2.5, 0),
          Vector3.new(40, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        for _, child in workspace:GetChildren() do
          local prefix = string.sub(child.Name, 1, 4)
          if prefix == "Slab" or prefix == "Over" then
            child.CanCollide = true
          end
        end
        local wall = Instance.new("Part")
        wall.Name = "LateWall"
        wall.Anchored = true
        wall.Size = Vector3.new(0.2, 10, 20)
        wall.Position = Vector3.new(24, 5, 0)
        wall.Parent = workspace
      `, 'path-dot89-rebudget');
      await h.contexts.step(0.3);
      await h.contexts.step(0.3);
      const early = await h.run(
        'print("early", sharedBlockedCount, sharedBlockedAt)',
        'path-dot89-rebudget2');
      expect(early[0]!).toMatch(/early\s+0\s+(nil|null)\s*$/);
      await h.contexts.step(0.3);
      const late = await h.run(
        'print("late", sharedBlockedCount, sharedBlockedAt)',
        'path-dot89-rebudget3');
      expect(late[0]!).toMatch(/late\s+1\s+2\s*$/);
      h.contexts.destroy();
    }, 60000);

  it('regresi Dot88 P2: insert subtree BasePart '
    + 'beranak lantai pada scan konfirmasi terakhir '
    + 'tidak false Blocked, removal asli fire sekali',
    async () => {
      // Carrier adalah BasePart jauh dari rute, lantai
      // pengganti adalah anaknya. Insert carrier ke
      // Holder yang chunk-nya sudah lewat pada scan
      // konfirmasi terakhir: membership scan itu
      // melewatkan lantai anak, jadi revisi route-local
      // wajib naik dari traversal descendant subtree
      // (bukan hanya box carrier sendiri). Varian cap:
      // subtree >2048 record dengan lantai sesudah cap
      // diperlakukan relevan konservatif untuk semua
      // entry. Removal subtree asli lalu fire sekali.
      for (const capped of [false, true]) {
        const carrierChildren: BundleInstance[] = [];
        if (capped) {
          for (let i = 0; i < 2049; i += 1) {
            carrierChildren.push(
              node(`c${i}`, 'Folder', 'carrier'));
          }
        }
        const h = await harness(bundle([
          node('holder', 'Folder', WS, 'Holder'),
          floor(),
          ...multiChunkFiller(),
          part('carrier', [0, 10, 1000], [2, 2, 2], 'rs'),
          ...carrierChildren,
          part('floorA', [0, -0.4, 0], [90, 0.8, 60],
            'carrier'),
        ]));
        const lines = await h.run(HELPERS + `
          sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
          sharedBlockedCount = 0
          sharedBlockedAt = nil
          sharedPath.Blocked:Connect(function(index)
            sharedBlockedCount += 1
            sharedBlockedAt = index
          end)
          sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
            Vector3.new(20, 2.5, 0))
          print(sharedPath.Status.Name,
            #sharedPath:GetWaypoints())
          game:GetService("ReplicatedStorage").Filler.Parent =
            workspace
          workspace.floor:Destroy()
        `, 'path-dot88-subtree-insert');
        expect(lines[0]!).toContain('Success');
        // Tick 1-2 deteksi, 3-4 konfirmasi pertama,
        // 5 chunk pertama konfirmasi terakhir (Holder
        // sudah ter-scan, masih kosong).
        for (let i = 0; i < 5; i += 1) {
          await h.contexts.step(0.3);
        }
        await h.run(
          'game:GetService("ReplicatedStorage")'
            + '.carrier.Parent = workspace.Holder',
          'path-dot88-subtree-insert-in');
        // Tick 6 konfirmasi terakhir selesai tanpa
        // lantai anak di kandidat: tidak fire. Scan
        // stabil berikutnya menemukannya; tetap 0.
        for (let i = 0; i < 7; i += 1) {
          await h.contexts.step(0.3);
        }
        const lines2 = await h.run(
          'print("blocked", sharedBlockedCount, '
            + 'sharedBlockedAt)',
          'path-dot88-subtree-insert2');
        expect(lines2[0]!).toMatch(
          /blocked\s+0\s+(nil|null)\s*$/);
        // Removal asli subtree: deteksi + dua
        // konfirmasi stabil, fire tepat sekali.
        await h.run('workspace.Holder.carrier:Destroy()',
          'path-dot88-subtree-remove');
        for (let i = 0; i < 4; i += 1) {
          await h.contexts.step(0.3);
        }
        const linesMid = await h.run(
          'print("blocked", sharedBlockedCount, '
            + 'sharedBlockedAt)',
          'path-dot88-subtree-mid');
        expect(linesMid[0]!).toMatch(
          /blocked\s+0\s+(nil|null)\s*$/);
        await h.contexts.step(0.3);
        await h.contexts.step(0.3);
        const lines3 = await h.run(
          'print("blocked", sharedBlockedCount, '
            + 'sharedBlockedAt)',
          'path-dot88-subtree3');
        expect(lines3[0]!).toMatch(/blocked\s+1\s+1\s*$/);
        await h.contexts.step(0.3);
        await h.contexts.step(0.3);
        const lines4 = await h.run(
          'print("blocked", sharedBlockedCount, '
            + 'sharedBlockedAt)',
          'path-dot88-subtree4');
        expect(lines4[0]!).toMatch(/blocked\s+1\s+1\s*$/);
        const unconfirmed = h.output.filter(
          (line) => line.includes(
            'missing-support belum terkonfirmasi'));
        expect(unconfirmed).toHaveLength(2);
        h.contexts.destroy();
      }
    }, 60000);

  it('regresi Dot88 P2: animasi dekorasi '
    + 'noncollidable tanpa label tidak menunda '
    + 'konfirmasi, flip CanCollide tetap invalidasi',
    async () => {
      // Dekorasi CanCollide=false tanpa label overlap
      // rute dianimasikan tiap tick sesudah lantai
      // asli hilang: klasifikasinya terbukti tidak
      // relevan sebelum+sesudah mutasi geometri, jadi
      // revisi route-local tidak boleh naik dan
      // konfirmasi missing-support tidak starve --
      // fire tepat sekali pada tick ke-6 walau animasi
      // berlanjut.
      const h = await harness(bundle([
        floor(),
        part('deco', [0, 1, 0], [2, 2, 2], WS,
          { CanCollide: false }),
        ...multiChunkFiller(),
      ]));
      const lines = await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedCount = 0
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedCount += 1
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
        workspace.floor:Destroy()
      `, 'path-dot88-deco-anim');
      expect(lines[0]!).toContain('Success');
      const animateStep = async (tick: number) => {
        await h.run(
          `workspace.deco.CFrame = CFrame.new(${
            tick % 2 === 0 ? -1 : 1}, 1, 0)`,
          'path-dot88-deco-anim-step');
        await h.contexts.step(0.3);
      };
      for (let i = 0; i < 4; i += 1) await animateStep(i);
      const early = await h.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot88-deco-anim2');
      expect(early[0]!).toMatch(
        /blocked\s+0\s+(nil|null)\s*$/);
      await animateStep(4);
      await animateStep(5);
      const late = await h.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot88-deco-anim3');
      expect(late[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      await animateStep(6);
      await animateStep(7);
      const still = await h.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot88-deco-anim4');
      expect(still[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      h.contexts.destroy();

      // Perubahan eligibilitas dipertahankan: lantai
      // pengganti awalnya CanCollide=false tanpa label
      // (tidak relevan, terlewat kandidat chunk awal),
      // flip CanCollide=true pada scan konfirmasi
      // terakhir wajib menaikkan revisi sehingga tidak
      // false Blocked; scan stabil berikutnya
      // menemukannya. Removal asli fire sekali.
      const h2 = await harness(bundle([
        part('floorA', [0, -0.4, 0], [90, 0.8, 60], WS,
          { CanCollide: false }),
        floor(),
        ...multiChunkFiller(),
      ]));
      const linesB = await h2.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedCount = 0
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedCount += 1
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
        workspace.floor:Destroy()
      `, 'path-dot88-deco-flip');
      expect(linesB[0]!).toContain('Success');
      for (let i = 0; i < 5; i += 1) {
        await h2.contexts.step(0.3);
      }
      await h2.run('workspace.floorA.CanCollide = true',
        'path-dot88-deco-flip-in');
      for (let i = 0; i < 7; i += 1) {
        await h2.contexts.step(0.3);
      }
      const linesB2 = await h2.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot88-deco-flip2');
      expect(linesB2[0]!).toMatch(
        /blocked\s+0\s+(nil|null)\s*$/);
      await h2.run('workspace.floorA:Destroy()',
        'path-dot88-deco-flip-remove');
      for (let i = 0; i < 4; i += 1) {
        await h2.contexts.step(0.3);
      }
      const linesBMid = await h2.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot88-deco-flip-mid');
      expect(linesBMid[0]!).toMatch(
        /blocked\s+0\s+(nil|null)\s*$/);
      await h2.contexts.step(0.3);
      await h2.contexts.step(0.3);
      const linesB3 = await h2.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot88-deco-flip3');
      expect(linesB3[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      const unconfirmedB = h2.output.filter(
        (line) => line.includes(
          'missing-support belum terkonfirmasi'));
      expect(unconfirmedB).toHaveLength(2);
      h2.contexts.destroy();
    }, 60000);

  it('regresi Dot89 P2: cache klasifikasi ancestor '
    + 'dibagi antar tulis geometri sibling banyak, '
    + 'invalidasi modifier/Humanoid, removal sekali',
    async () => {
      // 5000 sibling dekorasi noncollidable tanpa label
      // di satu Model overlap rute, dianimasikan sesudah
      // lantai hilang (batch 500 tulis di tengah konfirmasi). Daftar anak
      // Model (5000) melebihi budget bukti per tulis
      // (4096), jadi tulis geometri hanya terbukti tidak
      // relevan bila info ancestor Model di-cache sekali
      // (scan watcher pertama) dan dibagi semua tulis
      // berikutnya: kunjungan anak Model sekali pindai
      // + cache-hit per tulis, bukan pindai sibling per
      // tulis (4000x4000). Tanpa cache bersama tiap
      // tulis tidak terbukti -> revisi naik -> konfirmasi
      // missing-support starve. Dengan cache: fire tepat
      // sekali tick ke-6 walau animasi berlanjut.
      const instances: BundleInstance[] = [
        floor(),
        node('decoModel', 'Model', WS, 'DecoModel'),
        ...multiChunkFiller(),
      ];
      for (let i = 0; i < 5000; i += 1) {
        instances.push(part(`d${i}`, [0, 1, 0], [2, 2, 2],
          'decoModel', { CanCollide: false }));
      }
      const h = await harness(bundle(instances));
      const lines = await h.run(HELPERS + `
        sharedPath = PFS:CreatePath({ WaypointSpacing = 100 })
        sharedBlockedCount = 0
        sharedBlockedAt = nil
        sharedPath.Blocked:Connect(function(index)
          sharedBlockedCount += 1
          sharedBlockedAt = index
        end)
        sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        print(sharedPath.Status.Name,
          #sharedPath:GetWaypoints())
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
        workspace.floor:Destroy()
      `, 'path-dot89-sibling-cache');
      expect(lines[0]!).toContain('Success');
      // Satu batch animasi 500 sibling di tengah scan
      // konfirmasi (tick ke-3) + satu sibling tiap tick
      // lain: batch membuktikan bound dibagi antar
      // banyak tulis (cache-hit per tulis, bukan pindai
      // 5000 anak per tulis), tick tunggal menjaga
      // urutan konfirmasi deterministik.
      const animateAll = async (tick: number) => {
        await h.run(
          'local kids = workspace.DecoModel:GetChildren()\n'
            + 'for i = 1, 500 do kids[i].CFrame = '
            + `CFrame.new(${tick % 2 === 0 ? -1 : 1}, 1, 0) end`,
          'path-dot89-sibling-anim');
        await h.contexts.step(0.3);
      };
      const animateOne = async (tick: number) => {
        await h.run(
          'workspace.DecoModel.d0.CFrame = '
            + `CFrame.new(${tick % 2 === 0 ? -1 : 1}, 1, 0)`,
          'path-dot89-sibling-anim-one');
        await h.contexts.step(0.3);
      };
      await animateOne(0);
      await animateOne(1);
      await animateAll(2);
      await animateOne(3);
      const early = await h.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot89-sibling-early');
      expect(early[0]!).toMatch(
        /blocked\s+0\s+(nil|null)\s*$/);
      await animateOne(4);
      await animateOne(5);
      const late = await h.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot89-sibling-late');
      expect(late[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      await animateAll(6);
      await animateOne(7);
      const still = await h.run(
        'print("blocked", sharedBlockedCount, '
          + 'sharedBlockedAt)',
        'path-dot89-sibling-still');
      expect(still[0]!).toMatch(/blocked\s+1\s+1\s*$/);
      h.contexts.destroy();

      // Invalidasi dua arah Label modifier: cache diisi
      // tulis geometri sebelum mutasi. Rute A label
      // Mud->"" (relevan->tidak relevan: animasi tidak
      // lagi menaikkan revisi, fire tick ke-6), rute B
      // label ""->Mud (tidak relevan->relevan: animasi
      // menaikkan revisi, starve selama animasi lalu
      // fire sekali sesudah animasi berhenti). Cache
      // basi membalik kedua hasil.
      const h2 = await harness(bundle([
        part('floor', [0, -0.4, 50], [90, 0.8, 160]),
        node('modelA', 'Model', WS, 'ModelA'),
        node('modA', 'PathfindingModifier', 'modelA',
          'ModA', { Label: 'Mud', PassThrough: false }),
        part('decoA', [0, 1, 0], [2, 2, 2], 'modelA',
          { CanCollide: false }),
        node('modelB', 'Model', WS, 'ModelB'),
        node('modB', 'PathfindingModifier', 'modelB',
          'ModB', { Label: '', PassThrough: false }),
        part('decoB', [0, 1, 100], [2, 2, 2], 'modelB',
          { CanCollide: false }),
        ...multiChunkFiller(),
      ]));
      await h2.run(HELPERS + `
        pathA = PFS:CreatePath({ WaypointSpacing = 100 })
        pathB = PFS:CreatePath({ WaypointSpacing = 100 })
        countA = 0
        countB = 0
        pathA.Blocked:Connect(function() countA += 1 end)
        pathB.Blocked:Connect(function() countB += 1 end)
        pathA:ComputeAsync(Vector3.new(-20, 2.5, 0),
          Vector3.new(20, 2.5, 0))
        pathB:ComputeAsync(Vector3.new(-20, 2.5, 100),
          Vector3.new(20, 2.5, 100))
        print(pathA.Status.Name, pathB.Status.Name)
        game:GetService("ReplicatedStorage").Filler.Parent =
          workspace
        workspace.floor:Destroy()
        workspace.ModelA.decoA.CFrame = CFrame.new(1, 1, 0)
        workspace.ModelB.decoB.CFrame =
          CFrame.new(1, 1, 100)
        workspace.ModelA.ModA.Label = ""
        workspace.ModelB.ModB.Label = "Mud"
      `, 'path-dot89-label-flip');
      const animateBoth = async (tick: number) => {
        const x = tick % 2 === 0 ? -1 : 1;
        await h2.run(
          `workspace.ModelA.decoA.CFrame = `
            + `CFrame.new(${x}, 1, 0)\n`
            + `workspace.ModelB.decoB.CFrame = `
            + `CFrame.new(${x}, 1, 100)`,
          'path-dot89-label-anim');
        await h2.contexts.step(0.3);
      };
      for (let i = 0; i < 6; i += 1) await animateBoth(i);
      const flip = await h2.run(
        'print("counts", countA, countB)',
        'path-dot89-label-flip2');
      expect(flip[0]!).toMatch(/counts\s+1\s+0\s*$/);
      for (let i = 0; i < 6; i += 1) {
        await h2.contexts.step(0.3);
      }
      const flipLate = await h2.run(
        'print("counts", countA, countB)',
        'path-dot89-label-flip3');
      expect(flipLate[0]!).toMatch(/counts\s+1\s+1\s*$/);
      h2.contexts.destroy();

      // Invalidasi topologi Humanoid/Modifier: cache
      // terisi label Mud sebelum mutasi; sesudah
      // Humanoid masuk Model (rig) atau modifier
      // di-Destroy, animasi dekorasi tidak relevan lagi
      // dan konfirmasi fire tepat sekali tick ke-6.
      // Cache basi tetap berlabel relevan -> starve.
      for (const mutate of [
        'local hum = Instance.new("Humanoid")\n'
          + 'hum.Parent = workspace.DecoModel',
        'workspace.DecoModel.Mod:Destroy()',
      ]) {
        const h3 = await harness(bundle([
          floor(),
          node('decoModel', 'Model', WS, 'DecoModel'),
          node('mod', 'PathfindingModifier', 'decoModel',
            'Mod', { Label: 'Mud', PassThrough: false }),
          part('deco', [0, 1, 0], [2, 2, 2], 'decoModel',
            { CanCollide: false }),
          ...multiChunkFiller(),
        ]));
        await h3.run(HELPERS + `
          sharedPath = PFS:CreatePath(
            { WaypointSpacing = 100 })
          sharedBlockedCount = 0
          sharedPath.Blocked:Connect(function()
            sharedBlockedCount += 1
          end)
          sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
            Vector3.new(20, 2.5, 0))
          print(sharedPath.Status.Name)
          game:GetService("ReplicatedStorage")
            .Filler.Parent = workspace
          workspace.floor:Destroy()
          workspace.DecoModel.deco.CFrame =
            CFrame.new(1, 1, 0)
        ` + mutate, 'path-dot89-topology-flip');
        for (let i = 0; i < 6; i += 1) {
          await h3.run(
            'workspace.DecoModel.deco.CFrame = '
              + `CFrame.new(${i % 2 === 0 ? -1 : 1}, 1, 0)`,
            'path-dot89-topology-anim');
          await h3.contexts.step(0.3);
        }
        const topo = await h3.run(
          'print("blocked", sharedBlockedCount)',
          'path-dot89-topology-flip2');
        expect(topo[0]!).toMatch(/blocked\s+1\s*$/);
        h3.contexts.destroy();
      }
    }, 60000);

  it('Studio: buat Link/Modifier default Lune', () => {
    const model = new StudioEditModel(bundle([floor()]));
    const linkId = model.createInstance('PathfindingLink', WS);
    expect(model.byId(linkId)!.properties).toMatchObject({
      Label: '', IsBidirectional: true,
      Attachment0: { $type: 'Ref', value: null },
    });
    const modId = model.createInstance('PathfindingModifier', WS);
    expect(model.byId(modId)!.properties).toMatchObject({
      Label: '', PassThrough: false,
    });
  });

  // CI memasang rojo/lune di path yang sama dan mengekspor
  // ROJO_PATH/LUNE_PATH (lihat .github/workflows/ci.yml).
  const rojoBin = process.env.ROJO_PATH
    ?? join(homedir(), 'workspace/tools/rojo-lune/rojo');
  const luneBin = process.env.LUNE_PATH
    ?? join(homedir(), 'workspace/tools/rojo-lune/lune');
  it.skipIf(!existsSync(rojoBin) || !existsSync(luneBin))(
    'save-back Rojo+Lune round-trip fixture pathfinding', async () => {
      const input = structuredClone(fixture) as unknown as PlaytestBundle;
      const exported = await exportBundle(input,
        { format: 'rbxl', rojoPath: rojoBin, lunePath: luneBin }) as {
        bytes: Uint8Array; report: { errors: unknown[] };
      };
      expect(exported.report.errors).toEqual([]);
      const dir = mkdtempSync(join(tmpdir(), 'path-saveback-'));
      try {
      const rbxlPath = join(dir, 'place.rbxl');
      writeFileSync(rbxlPath, exported.bytes as never);
      const script = join(dir, 'check.luau');
      writeFileSync(script, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${rbxlPath}"))
local ws = game.Workspace
assert(ws.PortalLink.ClassName == "PathfindingLink")
assert(ws.PortalLink.Label == "Portal")
assert(ws.PortalLink.IsBidirectional == true)
assert(ws.PortalLink.Attachment0.Name == "LinkAttA")
assert(ws.PortalLink.Attachment0.Parent.Name == "LinkA")
assert(ws.PortalLink.Attachment1.Name == "LinkAttB")
assert(ws.PortalLink.Attachment1.Parent.Name == "LinkB")
assert(ws.Lumpur.MudModifier.Label == "Mud")
assert(ws.Lumpur.MudModifier.PassThrough == false)
assert(ws["Gerbang Tembus"].GateModifier.PassThrough == true)
print("pathfinding-saveback-ok")
`);
      const out = execFileSync(luneBin, ['run', script],
        { encoding: 'utf8' });
      expect(out).toContain('pathfinding-saveback-ok');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
});
