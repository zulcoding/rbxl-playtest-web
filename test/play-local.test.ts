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
    expect(validateBundle({
      schemaVersion: 1, instances: [{}, {}], scripts: [{}],
      meta: { gameName: 'Desa' },
    })).toEqual({ instances: 2, scripts: 1, gameName: 'Desa' });
    expect(() => validateBundle(null)).toThrow(/objek/);
    expect(() => validateBundle({ schemaVersion: 2, instances: [{}], scripts: [] }))
      .toThrow(/schemaVersion/);
    expect(() => validateBundle({ schemaVersion: 1, instances: [], scripts: [] }))
      .toThrow(/instances/);
    expect(() => validateBundle({ schemaVersion: 1, instances: [{}] }))
      .toThrow(/scripts/);
  });
});
