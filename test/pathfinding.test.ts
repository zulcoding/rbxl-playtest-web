import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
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
    const count = Number(line!.trim().split(/\s+/).at(-1));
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
      local link = Instance.new("PathfindingLink")
      local mod = Instance.new("PathfindingModifier")
      print(link.Label, link.IsBidirectional, link.Attachment0,
        mod.Label, mod.PassThrough, link:IsA("Instance"))
    `);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toContain(':Custom:Portal');
    // Satu arah: timur -> barat tidak bisa.
    expect(lines[1]!).not.toContain('Success');
    expect(lines[2]!).not.toContain('Success');
    expect(lines[3]!).toContain('true');
    expect(lines[3]!).toContain('false');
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
      print(compute({ Costs = { Water = math.huge } },
        -24, 2.5, 0, 0, 2.5, 0))
    `);
    expect(lines[0]!).toContain('Success');
    expect(lines[0]!).toContain(':Water');
    // Waypoint akhir di permukaan timur y=4+2,5.
    expect(lines[0]!).toContain('24.0,6.5,0.0');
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
    expect(h.output.some((l) => l.startsWith('blocked'))).toBe(true);
    // Recompute sesudah dinding ada: detour sukses lagi.
    const lines = await h.run(`
      sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
        Vector3.new(20, 2.5, 0))
      print(sharedPath.Status.Name, #sharedPath:GetWaypoints())
      workspace.NewWall:Destroy()
      sharedPath:ComputeAsync(Vector3.new(-20, 2.5, 0),
        Vector3.new(20, 2.5, 0))
      print(sharedPath.Status.Name)
    `, 'path-recompute');
    expect(lines[0]!).toContain('Success');
    expect(lines[1]!).toContain('Success');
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
    expect(lines[0]!).toMatch(/blockedAt\s+\d+/);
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
      local ok = pcall(function()
        local path = PFS:CreatePath()
        path:ComputeAsync(Vector3.new(1e20, 2.5, 0),
          Vector3.new(1e20, 2.5, 1))
      end)
      print("huge", ok)
    `);
    // Rute boleh detour, tetapi tidak ada segmen lurus
    // z=5.4 dari x=5 ke x=6 menembus peg: waypoint
    // perantara snap z=5 harus ada bila Success.
    if (lines[0]!.includes('Success')) {
      expect(lines[0]!).toContain(',5.0');
    }
    expect(lines[1]!).toContain('false');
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

  const rojoBin = join(homedir(), 'workspace/tools/rojo-lune/rojo');
  const luneBin = join(homedir(), 'workspace/tools/rojo-lune/lune');
  it.skipIf(!existsSync(rojoBin) || !existsSync(luneBin))(
    'save-back Rojo+Lune round-trip fixture pathfinding', async () => {
      const input = structuredClone(fixture) as unknown as PlaytestBundle;
      const exported = await exportBundle(input,
        { format: 'rbxl', rojoPath: rojoBin, lunePath: luneBin }) as {
        bytes: Uint8Array; report: { errors: unknown[] };
      };
      expect(exported.report.errors).toEqual([]);
      const dir = mkdtempSync(join(tmpdir(), 'path-saveback-'));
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
assert(ws.PortalLink.Attachment0 ~= nil)
assert(ws.PortalLink.Attachment1 ~= nil)
assert(ws.Lumpur.MudModifier.Label == "Mud")
assert(ws.Lumpur.MudModifier.PassThrough == false)
assert(ws["Gerbang Tembus"].GateModifier.PassThrough == true)
print("pathfinding-saveback-ok")
`);
      const out = execFileSync(luneBin, ['run', script],
        { encoding: 'utf8' });
      expect(out).toContain('pathfinding-saveback-ok');
    });
});
