import { describe, expect, it } from 'vitest';
import { StudioEditModel } from '../src/studio/editModel';
import {
  isScriptClass, runContextFor, studioTransitionBlock,
  SyntaxCheckTracker, tokenizeLuau,
} from '../src/studio/scriptEditor';
import { DataModelContext } from '../src/luau/DataModel';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import spikegame from './fixtures/spikegame-bundle.json';

const bundle = () =>
  structuredClone(spikegame) as unknown as PlaytestBundle;
const SERVER = 'game/serverscriptservice/spikeserver';
const CLIENT = 'game/startergui/spikehud/hudclient';

describe('S3 script editor (issue #23)', () => {
  it('tokenizer: gabungan token = source persis, jenis benar', () => {
    const source = [
      '--!strict',
      '-- komentar --[[ bukan blok ]]',
      'local Players = game:GetService("Players")',
      "local s = 'it\\'s' .. `skor {1 + 2}` .. [[panjang]]",
      'local t = [=[a ]= b]=] --[[blok\nmulti]]',
      'local n = 0xFF + 0b1010 + 1_000 + 1.5e-3',
      'if n >= 10 then print(s) end -- ekor',
      'local rusak = "tidak tertutup',
    ].join('\n');
    const tokens = tokenizeLuau(source);
    expect(tokens.map((t) => t.text).join('')).toBe(source);
    const kinds = (text: string) =>
      tokens.filter((t) => t.text.includes(text)).map((t) => t.kind);
    expect(kinds('--!strict')).toContain('comment');
    expect(kinds('local')).toContain('keyword');
    expect(kinds('game')).toContain('builtin');
    expect(kinds('GetService')).toContain('function');
    expect(kinds('"Players"')).toContain('string');
    expect(kinds('`skor')).toContain('string');
    expect(kinds('[[panjang]]')).toContain('string');
    expect(kinds('0xFF')).toContain('number');
    expect(kinds('1.5e-3')).toContain('number');
    // CRLF + source kosong juga utuh.
    expect(tokenizeLuau('a\r\nb').map((t) => t.text).join(''))
      .toBe('a\r\nb');
    expect(tokenizeLuau('')).toEqual([]);
  });

  it('kelas script + runContext sama exporter', () => {
    expect(isScriptClass('Script')).toBe(true);
    expect(isScriptClass('LocalScript')).toBe(true);
    expect(isScriptClass('ModuleScript')).toBe(true);
    expect(isScriptClass('Part')).toBe(false);
    expect(runContextFor('Script')).toBe('server');
    expect(runContextFor('LocalScript')).toBe('client');
    expect(runContextFor('ModuleScript')).toBe('module');
    expect(runContextFor('Part')).toBeNull();
  });

  it('edit source: satu undo step, no-op tidak kotori, Play clone', () => {
    const model = new StudioEditModel(bundle());
    const before = model.scriptSource(SERVER)!;
    expect(before).toContain('SpikeServer');
    expect(model.scriptSource('game/workspace/coinpad')).toBeNull();
    expect(model.setScriptSource('game/workspace/coinpad', 'x'))
      .toBe('rejected');
    // Source sama = no-op, undo tetap kosong.
    expect(model.setScriptSource(SERVER, before)).toBe('unchanged');
    expect(model.canUndo).toBe(false);
    const edited = `${before}\nprint("[S3] quest diedit")\n`;
    expect(model.setScriptSource(SERVER, edited)).toBe('committed');
    expect(model.scriptSource(SERVER)).toBe(edited);
    // Yang dieksekusi Play = source hasil edit (clone).
    const play = model.playBundle();
    expect(play.scripts.find((s) => s.instanceId === SERVER)?.source)
      .toBe(edited);
    // Mutasi clone Play tidak mengotori Edit.
    play.scripts.find((s) => s.instanceId === SERVER)!.source = 'rusak';
    expect(model.scriptSource(SERVER)).toBe(edited);
    // Undo/redo source persis.
    expect(model.undo()).toBe(true);
    expect(model.scriptSource(SERVER)).toBe(before);
    expect(model.redo()).toBe(true);
    expect(model.scriptSource(SERVER)).toBe(edited);
    // LocalScript juga bisa diedit.
    expect(model.setScriptSource(CLIENT, 'print("ui")'))
      .toBe('committed');
    expect(model.scriptSource(CLIENT)).toBe('print("ui")');
  });

  it('entri scripts hilang dibuat ulang; drag blokir edit source', () => {
    const model = new StudioEditModel(bundle());
    const moduleId = model.createInstance(
      'ModuleScript', 'game/replicatedstorage');
    model.bundle.scripts = model.bundle.scripts
      .filter((s) => s.instanceId !== moduleId);
    expect(model.scriptSource(moduleId)).toBe('');
    expect(model.setScriptSource(moduleId, 'return {}'))
      .toBe('committed');
    const entry = model.bundle.scripts
      .find((s) => s.instanceId === moduleId)!;
    expect(entry.runContext).toBe('module');
    expect(entry.source).toBe('return {}');
    // Selama transaksi drag, edit source ditolak.
    expect(model.beginTransaction('gizmo:x')).toBe(true);
    expect(model.setScriptSource(moduleId, 'return {1}'))
      .toBe('rejected');
    expect(model.cancelTransaction('gizmo:x')).toBe(true);
    expect(model.scriptSource(moduleId)).toBe('return {}');
  });

  it('Play saat drag aktif ditahan; draft rejected bukan unchanged', () => {
    // Regresi Dot PR#39 P2-01: flush rejected (drag) dulu
    // boolean false sama seperti unchanged, Play tetap reload.
    const model = new StudioEditModel(bundle());
    const before = model.scriptSource(SERVER)!;
    const draft = `${before}\nprint("[S3] draft")\n`;
    expect(model.beginTransaction('gizmo:coinpad')).toBe(true);
    // Guard batas bersama: transaksi aktif memblokir sebelum
    // flush/persist/navigasi, apa pun hasil flush-nya.
    expect(studioTransitionBlock(model.inTransaction))
      .toContain('drag');
    const flushResult = model.setScriptSource(SERVER, draft);
    expect(flushResult).toBe('rejected');
    expect(studioTransitionBlock(false, flushResult))
      .toContain('draft script');
    // Model tidak berubah selama ditahan.
    expect(model.scriptSource(SERVER)).toBe(before);
    // Source sama selama drag = unchanged (bukan rejected),
    // tapi transisi tetap ditahan oleh transaksi itu sendiri.
    expect(model.setScriptSource(SERVER, before)).toBe('unchanged');
    expect(studioTransitionBlock(model.inTransaction, 'unchanged'))
      .toContain('drag');
    // Drag selesai: draft yang sama ter-commit, Play boleh.
    expect(model.endTransaction('gizmo:coinpad')).toBe(true);
    expect(model.setScriptSource(SERVER, draft)).toBe('committed');
    expect(studioTransitionBlock(model.inTransaction, 'committed'))
      .toBeNull();
    expect(studioTransitionBlock(false, 'unchanged')).toBeNull();
    expect(studioTransitionBlock(false)).toBeNull();
  });

  it('cek sintaks async: hasil stale source lama dibuang', () => {
    // Regresi Dot PR#39 P2-02: cek source A valid berjalan,
    // user mengetik source B rusak sebelum cek A selesai —
    // hasil A tidak boleh tampil sebagai "sintaks ok" untuk B.
    const tracker = new SyntaxCheckTracker();
    const checkA = tracker.begin(SERVER, 'local x = 1');
    tracker.invalidate(); // input event: source berubah ke B
    expect(tracker.isCurrent(checkA, SERVER, 'local = ='))
      .toBe(false);
    // Bahkan bila teks kembali persis A, revisi sudah pindah.
    expect(tracker.isCurrent(checkA, SERVER, 'local x = 1'))
      .toBe(false);
    // Cek baru untuk B: hanya token B yang berlaku.
    const checkB = tracker.begin(SERVER, 'local = =');
    expect(tracker.isCurrent(checkB, SERVER, 'local = ='))
      .toBe(true);
    expect(tracker.isCurrent(checkA, SERVER, 'local = ='))
      .toBe(false);
    // Ganti script / restore undo: id atau source beda = stale.
    expect(tracker.isCurrent(checkB, CLIENT, 'local = ='))
      .toBe(false);
    tracker.invalidate(); // reloadFromModel restore
    expect(tracker.isCurrent(checkB, SERVER, 'local = ='))
      .toBe(false);
    const restored = tracker.begin(SERVER, 'print("restore")');
    expect(tracker.isCurrent(restored, SERVER, 'print("restore")'))
      .toBe(true);
    expect(tracker.isCurrent(restored, null, 'print("restore")'))
      .toBe(false);
  });

  it('cek sintaks WASM compile-only: valid null, rusak pesan, tidak jalan', async () => {
    const output: string[] = [];
    const ctx = await DataModelContext.create(bundle(), 'server', {
      onOutput: (e) => output.push(`[${e.level}] ${e.message}`),
    });
    try {
      expect(await ctx.checkScriptSyntax(
        'local x: number = 1\nprint(x)', SERVER)).toBeNull();
      // Error runtime bukan error sintaks dan TIDAK dieksekusi.
      expect(await ctx.checkScriptSyntax(
        'error("tidak boleh jalan")', SERVER)).toBeNull();
      expect(output.some((l) => l.includes('tidak boleh jalan')))
        .toBe(false);
      const err = await ctx.checkScriptSyntax(
        'local = = 1', SERVER);
      expect(err).toBeTruthy();
      expect(err).toContain(SERVER);
    } finally {
      ctx.destroy();
    }
  });
});
