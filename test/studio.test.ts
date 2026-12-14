import { describe, expect, it } from 'vitest';
import {
  StudioEditModel,
  formatPropertyValue,
  parsePropertyInput,
} from '../src/studio/editModel';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import spikegame from './fixtures/spikegame-bundle.json';

const bundle = () =>
  structuredClone(spikegame) as unknown as PlaytestBundle;
const COIN = 'game/workspace/coinpad';
const SIGN = 'game/workspace/signpost';

describe('S1 studio edit model (issue #21)', () => {
  it('Play clone terisolasi: mutasi runtime tidak kotori Edit/undo', () => {
    const model = new StudioEditModel(bundle());
    const play = model.playBundle();
    play.instances.find((i) => i.id === COIN)!.name = 'Rusak';
    play.instances.splice(0, 3);
    play.scripts.length = 0;
    expect(model.byId(COIN)?.name).toBe('CoinPad');
    expect(model.bundle.scripts.length).toBeGreaterThan(0);
    expect(model.canUndo).toBe(false);
    // Bundle asal pemanggil juga tidak ikut berubah.
    const src = bundle();
    const m2 = new StudioEditModel(src);
    m2.deleteInstance(COIN);
    expect(src.instances.some((i) => i.id === COIN)).toBe(true);
  });

  it('Explorer: buat Instance.new, pilih, hapus subtree+script', () => {
    const model = new StudioEditModel(bundle());
    const before = model.bundle.instances.length;
    const id = model.createInstance('Part', 'game/workspace');
    expect(model.selectedId).toBe(id);
    expect(model.byId(id)?.properties?.Size).toEqual(
      { $type: 'Vector3', value: [4, 1, 2] });
    const scriptId = model.createInstance('Script', 'game/workspace');
    expect(model.bundle.scripts.some((s) => s.instanceId === scriptId))
      .toBe(true);
    expect(model.deleteInstance(scriptId)).toBe(true);
    expect(model.bundle.scripts.some((s) => s.instanceId === scriptId))
      .toBe(false);
    // Hapus SignPost ikut anak SignBoard + WeldConstraint.
    expect(model.deleteInstance(SIGN)).toBe(true);
    expect(model.byId('game/workspace/signpost/signboard')).toBeUndefined();
    expect(model.bundle.instances.length).toBe(before - 2);
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
    // Root tidak bisa dihapus/diduplikat; kelas liar ditolak.
    expect(model.deleteInstance('game')).toBe(false);
    expect(model.duplicateInstance('game')).toBeNull();
    expect(() => model.createInstance('DataStoreService')).toThrow();
  });

  it('duplikat: id unik, Ref internal remap, Ref luar tetap asli', () => {
    const model = new StudioEditModel(bundle());
    const copyId = model.duplicateInstance(SIGN)!;
    expect(copyId).not.toBe(SIGN);
    expect(model.byId(copyId)?.name).toBe('SignPost Copy');
    const weld = model.bundle.instances.find(
      (i) => i.className === 'WeldConstraint' && i.id.endsWith('-copy'));
    expect(weld).toBeDefined();
    const part0 = (weld!.properties?.Part0 as { value: string }).value;
    const part1 = (weld!.properties?.Part1 as { value: string }).value;
    expect(part0).toBe(copyId);
    expect(part1).toBe('game/workspace/signpost/signboard-copy');
    expect(model.byId(part1)?.parentId).toBe(copyId);
    // Duplikat kedua tidak tabrakan id.
    const copy2 = model.duplicateInstance(SIGN)!;
    expect(copy2).not.toBe(copyId);
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
    // Script ikut tersalin saat duplikat induknya.
    const scriptsBefore = model.bundle.scripts.length;
    model.duplicateInstance('game/serverscriptservice');
    expect(model.bundle.scripts.length).toBe(scriptsBefore + 1);
    expect(model.bundle.scripts.some(
      (s) => s.instanceId.endsWith('-copy'))).toBe(true);
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
  });

  it('undo/redo konsisten lintas buat/hapus/property, redo gugur edit baru', () => {
    const model = new StudioEditModel(bundle());
    const n0 = model.bundle.instances.length;
    model.createInstance('Part', 'game/workspace');
    model.setProperty(COIN, 'Anchored', false);
    model.deleteInstance(COIN);
    expect(model.byId(COIN)).toBeUndefined();
    expect(model.undo()).toBe(true); // CoinPad balik, Anchored false
    expect(model.byId(COIN)?.properties?.Anchored).toBe(false);
    expect(model.undo()).toBe(true); // Anchored true lagi
    expect(model.byId(COIN)?.properties?.Anchored).toBe(true);
    expect(model.undo()).toBe(true); // Part baru hilang
    expect(model.bundle.instances.length).toBe(n0);
    expect(model.undo()).toBe(false);
    expect(model.redo()).toBe(true);
    expect(model.bundle.instances.length).toBe(n0 + 1);
    model.rename(COIN, 'Koin');
    expect(model.canRedo).toBe(false);
    expect(model.byId(COIN)?.name).toBe('Koin');
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
  });

  it('state serialize/restore: bundle+undo+seleksi utuh', () => {
    const model = new StudioEditModel(bundle());
    model.select(COIN);
    model.setProperty(COIN, 'Anchored', false);
    const restored = StudioEditModel.fromState(
      JSON.parse(JSON.stringify(model.toState())));
    expect(restored.selectedId).toBe(COIN);
    expect(restored.byId(COIN)?.properties?.Anchored).toBe(false);
    expect(restored.undo()).toBe(true);
    expect(restored.byId(COIN)?.properties?.Anchored).toBe(true);
  });

  it('Properties parse/format typed: Vector3 CFrame Color3 Enum bool', () => {
    expect(parsePropertyInput(
      { $type: 'Vector3', value: [4, 0.5, 4] }, '6, 1, 6'))
      .toEqual({ $type: 'Vector3', value: [6, 1, 6] });
    expect(() => parsePropertyInput(
      { $type: 'Vector3', value: [1, 2, 3] }, '1,2')).toThrow();
    const cf = parsePropertyInput(
      { $type: 'CFrame', value: { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      '3, 4, 5') as { value: { position: number[]; rotation: number[] } };
    expect(cf.value.position).toEqual([3, 4, 5]);
    expect(cf.value.rotation).toHaveLength(9);
    expect(parsePropertyInput(
      { $type: 'Enum', value: { enum: 'Material', name: 'Neon' } }, 'Wood'))
      .toEqual({ $type: 'Enum', value: { enum: 'Material', name: 'Wood' } });
    expect(parsePropertyInput(true, 'false')).toBe(false);
    expect(() => parsePropertyInput(true, 'ya')).toThrow();
    expect(parsePropertyInput(10, '2.5')).toBe(2.5);
    expect(formatPropertyValue(
      { $type: 'Color3', value: [1, 0.7490196, 0.1019607] }))
      .toBe('1, 0.749, 0.102');
  });
});
