import { describe, expect, it } from 'vitest';
import {
  StudioEditModel,
  formatPropertyValue,
  parsePropertyInput,
} from '../src/studio/editModel';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import {
  discardStudioProject, loadStudioState, saveStudioState,
  studioStorageKey,
} from '../src/studio/persist';
import {
  studioBundleAction, studioBundleNotice, studioPinUrl,
  studioPinnedBundleId, studioPinnedSourceSha, studioUnpinUrl,
} from '../src/studio/hotReload';
import {
  canDispatchGameplay, createSerialRefresh,
} from '../src/studio/refreshQueue';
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

  it.each(['SpotLight', 'SurfaceLight'])('Explorer membuat %s dengan properti yang bisa diedit', (className) => {
    const model = new StudioEditModel(bundle());
    const id = model.createInstance(className, COIN);
    const defaults = model.byId(id)?.properties;
    expect(defaults).toMatchObject({ Angle: 90, Range: 16, Shadows: false, Enabled: true, Brightness: 1,
      Color: { $type: 'Color3', value: [1, 1, 1] }, Face: { $type: 'Enum', value: { enum: 'NormalId', name: 'Front' } } });
    expect(model.setProperty(id, 'Face', parsePropertyInput(defaults?.Face, 'Bottom'))).toBe(true);
    expect(model.setProperty(id, 'Angle', parsePropertyInput(defaults?.Angle, '45'))).toBe(true);
    expect(model.setProperty(id, 'Shadows', parsePropertyInput(defaults?.Shadows, 'true'))).toBe(true);
    expect(model.playBundle().instances.find((inst) => inst.id === id)?.properties).toMatchObject({
      Angle: 45, Shadows: true, Face: { $type: 'Enum', value: { enum: 'NormalId', name: 'Bottom' } },
    });
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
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

  it('hapus bersihkan Ref dangling jadi null, undo kembalikan Ref', () => {
    const model = new StudioEditModel(bundle());
    const board = 'game/workspace/signpost/signboard';
    // Ref dari luar subtree (CoinPad) ke SignBoard.
    model.setProperty(COIN, 'LinkedBoard', { $type: 'Ref', value: board });
    expect(model.deleteInstance(board)).toBe(true);
    expect(model.byId(COIN)?.properties?.LinkedBoard)
      .toEqual({ $type: 'Ref', value: null });
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
    expect(model.undo()).toBe(true);
    expect(model.byId(COIN)?.properties?.LinkedBoard)
      .toEqual({ $type: 'Ref', value: board });
    expect(model.byId(board)).toBeDefined();
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
    // Hapus induk yang di-Ref dari luar subtree juga bersih.
    model.setProperty(COIN, 'LinkedSign', { $type: 'Ref', value: SIGN });
    expect(model.deleteInstance(SIGN)).toBe(true);
    expect(model.byId(COIN)?.properties?.LinkedSign)
      .toEqual({ $type: 'Ref', value: null });
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
  });

  it('persist namespace project+fingerprint, gagal = error jelas', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const model = new StudioEditModel(bundle());
    const keyA = studioStorageKey('Desa', 'fp-a');
    const keyB = studioStorageKey('Mancing', 'fp-a');
    const keyA2 = studioStorageKey('Desa', 'fp-b');
    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe(keyA2);
    expect(saveStudioState(storage, keyA, {
      version: 1, project: 'Desa', fingerprint: 'fp-a',
      mode: 'edit', state: model.toState(),
    })).toEqual({ ok: true });
    expect(loadStudioState(storage, keyA, 'Desa', 'fp-a')?.project)
      .toBe('Desa');
    // Project/fingerprint lain tidak ter-restore dari kunci sama.
    expect(loadStudioState(storage, keyA, 'Mancing', 'fp-a')).toBeNull();
    expect(loadStudioState(storage, keyA, 'Desa', 'fp-b')).toBeNull();
    expect(loadStudioState(storage, keyB, 'Mancing', 'fp-a')).toBeNull();
    // Quota gagal: ok=false + pesan, pemanggil batalkan reload.
    const full = {
      ...storage,
      setItem: () => { throw new Error('QuotaExceededError'); },
    };
    const failed = saveStudioState(full, keyA, {
      version: 1, project: 'Desa', fingerprint: 'fp-a',
      mode: 'play', state: model.toState(),
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toContain('dibatalkan');
      expect(failed.error).toContain('QuotaExceededError');
    }
  });

  it('SSE bundle baru: Studio aktif notify tanpa reload, player reload', () => {
    // Studio aktif (Edit/Play): reload ditahan, cukup notifikasi.
    expect(studioBundleAction(true, 'aaa', 'bbb')).toBe('notify');
    expect(studioBundleAction(true, null, 'bbb')).toBe('notify');
    // Player biasa: hot-reload seperti sebelumnya.
    expect(studioBundleAction(false, 'aaa', 'bbb')).toBe('reload');
    // ID sama/kosong tidak pernah memicu apa pun.
    expect(studioBundleAction(true, 'aaa', 'aaa')).toBe('ignore');
    expect(studioBundleAction(false, 'aaa', 'aaa')).toBe('ignore');
    expect(studioBundleAction(true, 'aaa', null)).toBe('ignore');
    expect(studioBundleAction(false, null, null)).toBe('ignore');
    const notice = studioBundleNotice('bbb123456789');
    expect(notice).toContain('bbb12345');
    expect(notice).toContain('ditahan selama Studio aktif');
    expect(notice).toContain('Keluar Studio');
  });

  it('pin bundle sesi: Edit A -> SSE B -> Play -> Stop, state A utuh', () => {
    // Skenario Dot PR#37 loop3: bundle B terbit selama Edit A;
    // reload Play/Stop tidak boleh fetch latest B (fingerprint
    // berubah, state edit A tidak ter-restore).
    const A = 'a'.repeat(64);
    const B = 'b'.repeat(64);
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const keyA = studioStorageKey('Desa', A);
    // Edit di bundle A, pin terpasang di URL sesi.
    const model = new StudioEditModel(bundle());
    model.rename(COIN, 'Koin Edit A');
    const editUrl = studioPinUrl(
      'http://localhost/?place=Desa&studio=1', A);
    expect(studioPinnedBundleId(
      true, new URL(editUrl).searchParams.get('bundleId'))).toBe(A);
    // SSE B tiba: notify saja, pin tetap A.
    expect(studioBundleAction(true, A, B)).toBe('notify');
    // Play: persist mode play, reload ke URL terpaku A —
    // load berikutnya fetch by-id A, bukan latest B.
    expect(saveStudioState(storage, keyA, {
      version: 1, project: 'Desa', fingerprint: A,
      mode: 'play', state: model.toState(),
    })).toEqual({ ok: true });
    const playUrl = studioPinUrl(editUrl, A);
    const playPin = studioPinnedBundleId(
      true, new URL(playUrl).searchParams.get('bundleId'));
    expect(playPin).toBe(A);
    const inPlay = loadStudioState(storage, keyA, 'Desa', playPin!);
    expect(inPlay?.mode).toBe('play');
    expect(StudioEditModel.fromState(inPlay!.state).byId(COIN)?.name)
      .toBe('Koin Edit A');
    // Stop: persist mode edit, reload tetap terpaku A, state
    // edit A ter-restore persis.
    expect(saveStudioState(storage, keyA, {
      version: 1, project: 'Desa', fingerprint: A,
      mode: 'edit', state: inPlay!.state,
    })).toEqual({ ok: true });
    const stopPin = studioPinnedBundleId(
      true,
      new URL(studioPinUrl(playUrl, A)).searchParams.get('bundleId'));
    const backInEdit = loadStudioState(storage, keyA, 'Desa', stopPin!);
    expect(backInEdit?.mode).toBe('edit');
    expect(StudioEditModel.fromState(backInEdit!.state).byId(COIN)?.name)
      .toBe('Koin Edit A');
    // Keluar Studio mencabut pin: player fetch latest (B) lagi.
    const exitUrl = studioUnpinUrl(
      'http://localhost/?place=Desa&bundleId=' + A);
    expect(new URL(exitUrl).searchParams.get('bundleId')).toBeNull();
    // Player biasa mengabaikan pin; pin rusak di Studio error
    // jelas, tidak diam-diam jatuh ke latest.
    expect(studioPinnedBundleId(false, A)).toBeNull();
    expect(studioPinnedBundleId(true, null)).toBeNull();
    expect(() => studioPinnedBundleId(true, 'bukan-hash')).toThrow(
      'tidak valid');
    // Pin ganda: SHA source ikut terpaku di URL sesi dan
    // dicabut bersama pin bundleId saat keluar Studio.
    const SHA = 'c'.repeat(64);
    const pinnedBoth = studioPinUrl(
      'http://localhost/?place=Desa&studio=1', A, SHA);
    expect(studioPinnedSourceSha(
      true, new URL(pinnedBoth).searchParams.get('sourceSha')))
      .toBe(SHA);
    expect(new URL(studioUnpinUrl(pinnedBoth))
      .searchParams.get('sourceSha')).toBeNull();
    expect(studioPinnedSourceSha(false, SHA)).toBeNull();
    expect(() => studioPinnedSourceSha(true, 'rusak')).toThrow(
      'tidak valid');
  });

  it('exit Studio discard hanya project ini, project lain utuh', () => {
    const store = new Map<string, string>([
      [studioStorageKey('Desa', 'fp-a'), 'desa-a'],
      [studioStorageKey('Desa', 'fp-b'), 'desa-b'],
      [studioStorageKey('Desa2', 'fp-a'), 'desa2'],
      [studioStorageKey('Mancing', 'fp-a'), 'mancing'],
      [studioStorageKey('A:B/C', 'fp-a'), 'aneh'],
      ['roplay:reloadStart', 'tetap'],
    ]);
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const removed = discardStudioProject(
      storage, [...store.keys()], 'Desa');
    expect(removed.sort()).toEqual([
      studioStorageKey('Desa', 'fp-a'),
      studioStorageKey('Desa', 'fp-b'),
    ].sort());
    expect(store.get(studioStorageKey('Desa2', 'fp-a'))).toBe('desa2');
    expect(store.get(studioStorageKey('Mancing', 'fp-a'))).toBe('mancing');
    expect(store.get('roplay:reloadStart')).toBe('tetap');
    // Nama project berkarakter khusus ter-encode, tidak bocor
    // ke project lain saat di-discard.
    expect(discardStudioProject(storage, [...store.keys()], 'A:B/C'))
      .toEqual([studioStorageKey('A:B/C', 'fp-a')]);
    expect(store.size).toBe(3);
  });

  it('Edit: dispatch gameplay/konsol ditutup, Play/player terbuka', () => {
    expect(canDispatchGameplay(true, 'edit')).toBe(false);
    expect(canDispatchGameplay(true, 'play')).toBe(true);
    expect(canDispatchGameplay(false, 'edit')).toBe(true);
  });

  it('refresh reject pulih: edit berikutnya tetap refresh', async () => {
    const seen: number[] = [];
    const errors: string[] = [];
    let failFirst = true;
    const enqueue = createSerialRefresh<number>(
      async (n) => {
        if (failFirst) { failFirst = false; throw new Error('boom'); }
        seen.push(n);
      },
      (err) => errors.push(err instanceof Error ? err.message : '?'),
    );
    await enqueue(1);
    await enqueue(2);
    await enqueue(3);
    expect(errors).toEqual(['boom']);
    expect(seen).toEqual([2, 3]);
  });
});
