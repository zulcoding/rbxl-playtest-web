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
});
