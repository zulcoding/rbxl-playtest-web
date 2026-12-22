import { describe, expect, it } from 'vitest';
import type {
  BundleInstance,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import { PlaytestContexts } from '../src/luau/DataModel';

// Slice90: string argumen dispatch >256KB merusak stack
// interop WASM luau-web (VM "memory access out of bounds"
// permanen). Bundle asli (TMII 9120 / Ragunan 5249 instance)
// memicu lewat literal bootstrap multi-MB, replikasi awal
// >1MB, dan payload physics ribuan body. Transfer besar
// wajib dipecah; tes ini membuktikan jalur chunk-nya.
function largeBundle(count: number): PlaytestBundle {
  const instances: BundleInstance[] = [
    {
      id: 'game', className: 'DataModel',
      name: 'DataModel', parentId: null,
    },
    {
      id: 'game/workspace', className: 'Workspace',
      name: 'Workspace', parentId: 'game',
    },
    {
      id: 'game/replicatedstorage', className: 'ReplicatedStorage',
      name: 'ReplicatedStorage', parentId: 'game',
    },
  ];
  for (let i = 0; i < count; i++) {
    instances.push({
      id: `game/workspace/part${i}`,
      className: 'Part',
      name: `Part${i}-${'x'.repeat(80)}`,
      parentId: 'game/workspace',
      properties: {
        Anchored: true,
        Transparency: 0,
        Size: { $type: 'Vector3', value: [1, 1, 1] },
        Color: { $type: 'Color3', value: [0.5, 0.5, 0.5] },
        CFrame: {
          $type: 'CFrame',
          value: {
            position: [i % 50, 2, Math.floor(i / 50)],
            rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          },
        },
      },
    });
  }
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'LargeTransferFixture',
      exportedAt: '2026-12-22T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts: [],
    assets: [],
  };
}

describe('slice90 transfer besar chunked', () => {
  it('bundle besar + replikasi + physics tidak merusak VM', async () => {
    const output: string[] = [];
    const ctx = await PlaytestContexts.create(largeBundle(5000), {
      onOutput: (entry) => output.push(entry.message),
    });
    try {
      // Ubah banyak property server -> replikasi awal besar.
      await ctx.server.run(
        'for _, part in workspace:GetChildren() do '
        + 'part.Transparency = 0.5 end',
        'slice90-large-replication',
      );
      const replication = await ctx.server.drainReplication();
      expect(replication.length).toBeGreaterThan(256_000);
      const applied = await ctx.client.applyReplication(replication);
      expect(applied).toBeGreaterThan(0);
      // Payload physics ribuan body dipecah per 200.
      const bodies = Array.from({ length: 2500 }, (_, i) => ({
        id: `game/workspace/part${i}`,
        position: [i % 50, 3, Math.floor(i / 50)],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        velocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        mass: 1,
      }));
      const payload = JSON.stringify({ bodies, constraints: [] });
      expect(payload.length).toBeGreaterThan(256_000);
      expect(await ctx.server.setPhysicsState(payload)).toBe(true);
      expect(await ctx.client.setPhysicsState(payload)).toBe(true);
      // VM masih hidup sesudah semua transfer besar.
      await ctx.step(0.1);
      const dirty = await ctx.server.drainDirty();
      expect(Array.isArray(dirty)).toBe(true);
      expect(output.join('\n')).not.toContain('memory access');
    } finally {
      ctx.destroy();
    }
  }, 120_000);

  it('satu nilai unicode oversize utuh + VM hidup', async () => {
    const output: string[] = [];
    const ctx = await PlaytestContexts.create(largeBundle(10), {
      onOutput: (entry) => output.push(entry.message),
    });
    try {
      await ctx.server.run(
        'local v = Instance.new("StringValue", '
        + 'game:GetService("ReplicatedStorage")) '
        + 'v.Name = "BigText" '
        // Pola bervariasi per posisi: korupsi di tengah
        // payload tidak bisa lolos dari cek length/first/last.
        + 'local parts = {} '
        + 'for i = 1, 600 do parts[i] = string.rep('
        + '"\\u{6f22}\\u{5b57}\\u{1f389}", 100) .. i .. ";" end '
        + 'v.Value = table.concat(parts)',
        'slice90-bigtext-server',
      );
      const replication = await ctx.server.drainReplication();
      expect(new TextEncoder().encode(replication).length)
        .toBeGreaterThan(256_000);
      await ctx.client.applyReplication(replication);
      await ctx.client.run(
        'local v = game:GetService("ReplicatedStorage").BigText '
        + 'local parts = {} '
        + 'for i = 1, 600 do parts[i] = string.rep('
        + '"\\u{6f22}\\u{5b57}\\u{1f389}", 100) .. i .. ";" end '
        + 'print("bigtext", #v.Value, '
        + 'v.Value == table.concat(parts))',
        'slice90-bigtext-client',
      );
      // 600 * (100*(3+3+4) + digit i + 1) byte UTF-8,
      // dan seluruh payload identik byte-per-byte.
      const expectedBytes = Array.from({ length: 600 },
        (_, i) => 1000 + String(i + 1).length + 1)
        .reduce((a, b) => a + b, 0);
      expect(output.join('\n'))
        .toContain(`bigtext\t${expectedBytes}\ttrue`);
      expect(output.join('\n')).not.toContain('memory access');
      await ctx.step(0.1);
    } finally {
      ctx.destroy();
    }
  }, 120_000);

  it('escape-child reparent lintas batch besar tidak hilang', async () => {
    const output: string[] = [];
    const ctx = await PlaytestContexts.create(largeBundle(10), {
      onOutput: (entry) => output.push(entry.message),
    });
    try {
      await ctx.server.run(
        'local rs = game:GetService("ReplicatedStorage") '
        + 'local old = Instance.new("Folder", rs) old.Name = "OldParent" '
        + 'local child = Instance.new("Folder", old) '
        + 'child.Name = "Escapee" '
        + 'for i = 1, 250 do '
        + 'local f = Instance.new("Folder", rs) '
        + 'f.Name = "Filler" .. i end',
        'slice90-escape-setup',
      );
      await ctx.client.applyReplication(
        await ctx.server.drainReplication());
      await ctx.server.run(
        'local rs = game:GetService("ReplicatedStorage") '
        + 'rs.OldParent.Escapee.Parent = rs '
        + 'rs.OldParent:Destroy() '
        + 'for i = 1, 250 do '
        + 'rs["Filler" .. i].Name = "Renamed" .. i end',
        'slice90-escape-move',
      );
      const replication = await ctx.server.drainReplication();
      const entries = JSON.parse(replication) as Array<
        Record<string, unknown>>;
      expect(entries.length).toBeGreaterThan(200);
      // Urutan dirty dari VM hash-random, jadi straddle
      // batas 200 dipaksa deterministik di sini: remove
      // OldParent di indeks 0, reparent Escapee di
      // indeks 201, rename filler mengisi antaranya.
      // Ini membuktikan jalur apply tidak kehilangan
      // escapee saat remove/reparent beda chunk 200.
      const remove = entries.find((e) => e.remove === true)!;
      const reparent = entries.find(
        (e) => e.parentChanged === true)!;
      const rest = entries.filter(
        (e) => e !== remove && e !== reparent);
      const straddled = [remove, ...rest.slice(0, 200),
        reparent, ...rest.slice(200)];
      expect(straddled.indexOf(remove)).toBeLessThan(200);
      expect(straddled.indexOf(reparent))
        .toBeGreaterThanOrEqual(200);
      const straddledJson = JSON.stringify(straddled);
      await ctx.client.run(
        'local rs = game:GetService("ReplicatedStorage") '
        + 'local ref = Instance.new("ObjectValue", rs) '
        + 'ref.Name = "EscapeeRef" ref.Value = rs.OldParent.Escapee',
        'slice90-escape-ref',
      );
      await ctx.client.applyReplication(straddledJson);
      await ctx.client.run(
        'local rs = game:GetService("ReplicatedStorage") '
        + 'print("escapee", rs:FindFirstChild("Escapee") ~= nil, '
        + 'rs:FindFirstChild("OldParent") == nil, '
        + 'rs:FindFirstChild("Renamed250") ~= nil, '
        + 'rs.Escapee == rs.EscapeeRef.Value)',
        'slice90-escape-check',
      );
      expect(output.join('\n'))
        .toContain('escapee\ttrue\ttrue\ttrue\ttrue');
    } finally {
      ctx.destroy();
    }
  }, 120_000);

  it('operasi staged konkuren tidak saling merusak buffer', async () => {
    const output: string[] = [];
    const ctx = await PlaytestContexts.create(largeBundle(10), {
      onOutput: (entry) => output.push(entry.message),
    });
    try {
      await ctx.server.run(
        'local v = Instance.new("StringValue", '
        + 'game:GetService("ReplicatedStorage")) '
        + 'v.Name = "BigText" '
        + 'v.Value = string.rep("\\u{6f22}\\u{1f389}", 50000)',
        'slice90-concurrent-server',
      );
      const [replication] = await Promise.all([
        ctx.server.drainReplication(),
        ctx.server.drainDirty(),
      ]);
      const physics = JSON.stringify({
        bodies: Array.from({ length: 3000 }, (_, i) => ({
          id: `missing-${i}`, cframe: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
          velocity: [0, 0, 0], angularVelocity: [0, 0, 0], mass: 1,
        })),
        constraints: [],
      });
      const [applied, physicsOk] = await Promise.all([
        ctx.client.applyReplication(replication),
        ctx.client.setPhysicsState(physics),
        ctx.client.drainDirty(),
      ]);
      expect(applied).toBeGreaterThan(0);
      expect(physicsOk).toBe(true);
      await ctx.client.run(
        'local v = game:GetService("ReplicatedStorage").BigText '
        + 'print("concurrent", #v.Value)',
        'slice90-concurrent-client',
      );
      // 50000 * (3+4) byte UTF-8.
      expect(output.join('\n')).toContain('concurrent\t350000');
      expect(output.join('\n')).not.toContain('memory access');
    } finally {
      ctx.destroy();
    }
  }, 120_000);
});
