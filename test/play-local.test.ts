import { describe, expect, it } from 'vitest';
// @ts-expect-error tool .mjs tanpa deklarasi tipe
import { parseArgs, validateBundle } from '../tools/play-local.mjs';

describe('play:local launcher (slice118)', () => {
  it('parse path + port + check', () => {
    expect(parseArgs(['game/playtest-bundle.json']))
      .toEqual({ bundlePath: 'game/playtest-bundle.json', port: 5173, checkOnly: false });
    expect(parseArgs(['b.json', '--port', '0', '--check']))
      .toEqual({ bundlePath: 'b.json', port: 0, checkOnly: true });
  });
  it('tolak tanpa path, port rusak, opsi asing, argumen berlebih', () => {
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs(['b.json', '--port', 'abc'])).toThrow(/--port/);
    expect(() => parseArgs(['b.json', '--port', '70000'])).toThrow(/--port/);
    expect(() => parseArgs(['b.json', '--host', '0.0.0.0'])).toThrow(/tidak dikenal/);
    expect(() => parseArgs(['a.json', 'b.json'])).toThrow(/berlebih/);
  });
  it('validasi bundle: schema/instances/scripts fail-closed', () => {
    const inst = (id: string) => ({
      id, className: 'Part', name: id, parentId: null,
    });
    expect(validateBundle({
      schemaVersion: 1, instances: [inst('a'), inst('b')],
      scripts: [{ instanceId: 'a', source: '', runContext: 'client' }],
      assets: [], meta: { gameName: 'Desa' },
    })).toEqual({ instances: 2, scripts: 1, gameName: 'Desa' });
    // Sol PR191 P2: bundle tanpa assets lolos --check lama tapi
    // gagal di player; sekarang fail-closed.
    expect(() => validateBundle({
      schemaVersion: 1, instances: [inst('a')], scripts: [],
      meta: { gameName: 'Desa' },
    })).toThrow(/assets/);
    expect(() => validateBundle({
      schemaVersion: 1, instances: [inst('a'), inst('a')],
      scripts: [], assets: [], meta: { gameName: 'Desa' },
    })).toThrow(/duplicate/);
    expect(() => validateBundle({
      schemaVersion: 1, instances: [inst('a')],
      scripts: [{ instanceId: 'zzz', source: '', runContext: 'client' }],
      assets: [], meta: { gameName: 'Desa' },
    })).toThrow(/missing instance/);
    expect(() => validateBundle({
      schemaVersion: 1,
      instances: [{ ...inst('a'), parentId: 'zzz' }],
      scripts: [], assets: [], meta: { gameName: 'Desa' },
    })).toThrow(/missing parent/);
    expect(() => validateBundle({
      schemaVersion: 1,
      instances: [{ ...inst('a'), parentId: 'a' }],
      scripts: [], assets: [], meta: { gameName: 'Desa' },
    })).toThrow(/cycle/);
    expect(() => validateBundle({
      schemaVersion: 1, instances: [inst('a')],
      scripts: [], assets: [null], meta: { gameName: 'Desa' },
    })).toThrow(/asset/);
    expect(() => validateBundle({
      schemaVersion: 1, instances: [inst('a')],
      scripts: [
        { instanceId: 'a', source: '', runContext: 'client' },
        { instanceId: 'a', source: '', runContext: 'client' },
      ],
      assets: [], meta: { gameName: 'Desa' },
    })).toThrow(/ditolak player/);
    expect(() => validateBundle({
      schemaVersion: 1, instances: [inst('a')],
      scripts: [], assets: [], warnings: {},
      meta: { gameName: 'Desa' },
    })).toThrow(/warnings/);
    expect(() => validateBundle(null)).toThrow(/objek/);
    expect(() => validateBundle({ schemaVersion: 2, instances: [{ id: 'a', className: 'Part', name: 'a', parentId: null }], scripts: [], assets: [], meta: { gameName: 'x' } }))
      .toThrow(/schemaVersion/);
    expect(() => validateBundle({ schemaVersion: 1, instances: [], scripts: [], assets: [], meta: { gameName: 'x' } }))
      .toThrow(/instances/);
    expect(() => validateBundle({ schemaVersion: 1, instances: [{ id: 'a', className: 'Part', name: 'a', parentId: null }], assets: [], meta: { gameName: 'x' } }))
      .toThrow(/scripts/);
  });
});
