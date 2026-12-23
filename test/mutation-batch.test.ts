import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
// @ts-expect-error tool .mjs tanpa deklarasi tipe
import { applyMutant, resolveTargetPath, validateManifest } from '../tools/mutation-batch.mjs';

const mutant = { label: 'contoh', file: 'tools/checkpoint-runner.mjs', find: 'aba', replace: '$&' };

describe('mutation batch', () => {
  it('mengganti teks literal tepat sekali tanpa mengubah byte di sekelilingnya', () => {
    const source = '\uFEFFawal\r\naba\r\nakhir\n';
    expect(applyMutant(source, mutant)).toBe('\uFEFFawal\r\n$&\r\nakhir\n');
    expect(applyMutant(source, { ...mutant, replace: '' })).toBe('\uFEFFawal\r\n\r\nakhir\n');
  });

  it.each(['tanpa kecocokan', 'aba aba', 'ababa'])(
    'menolak find yang tidak unik: %s', (source) => {
      expect(() => applyMutant(source, mutant)).toThrow(/contoh: find wajib muncul tepat sekali/);
    },
  );

  it('menerima manifest valid; menolak label duplikat, find kosong, dan no-op', () => {
    expect(() => validateManifest([mutant])).not.toThrow();
    expect(() => validateManifest([mutant, { ...mutant, find: 'lain' }])).toThrow(/entri manifest/);
    expect(() => validateManifest([{ ...mutant, find: '' }])).toThrow(/entri manifest/);
    expect(() => validateManifest([{ ...mutant, replace: mutant.find }])).toThrow(/entri manifest/);
  });

  it('menghasilkan path absolut untuk target relatif di dalam repo', () => {
    const root = resolve('contoh-repo');
    expect(resolveTargetPath(root, mutant.file)).toBe(resolve(root, mutant.file));
  });

  it.each(['../luar.mjs', 'tools/../../luar.mjs', '/luar.mjs', 'C:/luar.mjs', '..\\luar.mjs'])(
    'menolak path tidak aman %s', (file) => {
      expect(() => resolveTargetPath(resolve('contoh-repo'), file)).toThrow(/path target tidak aman/);
    },
  );
});
