import { describe, expect, it } from 'vitest';
import {
  applyGuiDrag, DEFAULT_SNAP, GuiPointerDrag, isGuiLayoutTarget,
  matrixToQuaternion, quaternionToMatrix, readPartTransform,
  snapTransform, snapValue,
} from '../src/studio/gizmo';
import { StudioEditModel } from '../src/studio/editModel';
import { collidersFromBundle } from '../src/character/aabb';
import { buildScene } from '../src/render/scene';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import spikegame from './fixtures/spikegame-bundle.json';

const bundle = () =>
  structuredClone(spikegame) as unknown as PlaytestBundle;
const COIN = 'game/workspace/coinpad';
const LABEL = 'game/startergui/spikehud/scorelabel';

describe('S2 gizmo math (issue #22)', () => {
  it('quaternion <-> matriks CFrame roundtrip tanpa drift', () => {
    // Rotasi 45° sumbu Y + 30° sumbu X (komposisi ortonormal).
    const cy = Math.cos(Math.PI / 4); const sy = Math.sin(Math.PI / 4);
    const cx = Math.cos(Math.PI / 6); const sx = Math.sin(Math.PI / 6);
    const ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
    const rx = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
    const mul = (a: number[], b: number[]) => a.map((_, i) => {
      const r = Math.floor(i / 3); const c = i % 3;
      return a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]!
        + a[r * 3 + 2]! * b[6 + c]!;
    });
    const original = mul(ry, rx);
    const roundtrip = quaternionToMatrix(matrixToQuaternion(original));
    roundtrip.forEach((n, i) => expect(n).toBeCloseTo(original[i]!, 8));
    // Quaternion tidak ternormalisasi tetap ortonormal.
    const scaled = quaternionToMatrix([0, 2, 0, 2]);
    expect(scaled[0]).toBeCloseTo(0, 8);
    expect(scaled[4]).toBeCloseTo(1, 8);
    expect(() => quaternionToMatrix([0, 0, 0, 0])).toThrow();
  });

  it('snap posisi/ukuran deterministik, ukuran tidak nol/negatif', () => {
    expect(snapValue(2.4, 1)).toBe(2);
    expect(snapValue(2.6, 1)).toBe(3);
    expect(snapValue(-0.1, 1)).toBe(0);
    const base = {
      position: [1.3, 2.4, 3.7] as [number, number, number],
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      size: [4.2, 0.3, 2.7] as [number, number, number],
    };
    // Contoh Dot PR#38: Move tidak boleh mengubah Size authored
    // yang bukan kelipatan snap (4.2/0.3/2.7 tetap persis).
    const moved = snapTransform({
      position: [2.6, 0.4, -3.5],
      rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0],
      size: [9, 9, 9],
    }, DEFAULT_SNAP, 'translate', base);
    expect(moved.position).toEqual([3, 0, -3]);
    expect(moved.size).toEqual([4.2, 0.3, 2.7]);
    expect(moved.rotation).toEqual(base.rotation);
    // Rotate hanya rotasi: posisi+ukuran persis base.
    const rotated = snapTransform({
      position: [9, 9, 9],
      rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0],
      size: [9, 9, 9],
    }, DEFAULT_SNAP, 'rotate', base);
    expect(rotated.position).toEqual([1.3, 2.4, 3.7]);
    expect(rotated.size).toEqual([4.2, 0.3, 2.7]);
    expect(rotated.rotation).toEqual([0, 0, 1, 0, 1, 0, -1, 0, 0]);
    // Scale hanya ukuran (negatif -> positif minimum), posisi+
    // rotasi persis base.
    const scaled = snapTransform({
      position: [9, 9, 9], rotation: rotated.rotation,
      size: [4.24, 0.01, -2.26],
    }, DEFAULT_SNAP, 'scale', base);
    expect(scaled.position).toEqual([1.3, 2.4, 3.7]);
    expect(scaled.rotation).toEqual(base.rotation);
    expect(scaled.size).toEqual([4, 0.05, 2.5]);
    const free = snapTransform(moved,
      { ...DEFAULT_SNAP, enabled: false }, 'translate', base);
    expect(free.position).toEqual([3, 0, -3]);
    expect(free.size).toEqual([4.2, 0.3, 2.7]);
    expect(() => snapTransform({
      position: [Number.NaN, 0, 0], rotation: base.rotation,
      size: [1, 1, 1],
    }, DEFAULT_SNAP, 'translate', base)).toThrow();
  });

  it('drag gizmo = satu undo; collider ikut transform baru', () => {
    const model = new StudioEditModel(bundle());
    const before = readPartTransform(model.byId(COIN))!;
    expect(before.size).toEqual([4, 0.5, 4]);
    model.beginTransaction('gizmo:test');
    // Beberapa frame drag dalam satu transaksi.
    for (const x of [1.2, 2.7, 4.4]) {
      model.applyTransform(COIN, {
        position: [x, 2.4, -1.6], rotation: before.rotation,
        size: [6.24, 1, 4],
      }, DEFAULT_SNAP, 'translate');
    }
    model.endTransaction('gizmo:test');
    const after = readPartTransform(model.byId(COIN))!;
    expect(after.position).toEqual([4, 2, -2]);
    // Translate mode-aware: Size authored tidak disentuh.
    expect(after.size).toEqual([4, 0.5, 4]);
    // Collider dari bundle edit = AABB posisi baru persis.
    const collider = collidersFromBundle(model.bundle).colliders
      .find((c) => c.instanceId === COIN)!;
    expect(collider.box.min).toEqual({ x: 2, y: 1.75, z: -4 });
    expect(collider.box.max).toEqual({ x: 6, y: 2.25, z: 0 });
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
    // Satu undo mengembalikan sebelum drag, bukan per-frame.
    expect(model.undo()).toBe(true);
    expect(readPartTransform(model.byId(COIN))!.position)
      .toEqual(before.position);
    expect(model.canUndo).toBe(false);
    expect(model.redo()).toBe(true);
    expect(readPartTransform(model.byId(COIN))!.position)
      .toEqual([4, 2, -2]);
    // Rotasi 90° Y: AABB collider bertukar sumbu X/Z.
    // Scale terpisah: ukuran berubah, posisi persis.
    model.applyTransform(COIN, {
      position: [9, 9, 9], rotation: after.rotation,
      size: [6.24, 1, 4],
    }, DEFAULT_SNAP, 'scale');
    expect(readPartTransform(model.byId(COIN))!.position)
      .toEqual([4, 2, -2]);
    expect(readPartTransform(model.byId(COIN))!.size)
      .toEqual([6, 1, 4]);
    model.applyTransform(COIN, {
      position: [0, 2, 0],
      rotation: quaternionToMatrix([0, Math.SQRT1_2, 0, Math.SQRT1_2]),
      size: [6, 1, 4],
    }, { ...DEFAULT_SNAP, enabled: false }, 'rotate');
    const rotated = collidersFromBundle(model.bundle).colliders
      .find((c) => c.instanceId === COIN)!;
    expect(rotated.box.max.x - rotated.box.min.x).toBeCloseTo(4, 6);
    expect(rotated.box.max.z - rotated.box.min.z).toBeCloseTo(6, 6);
    // Instance non-part tidak bisa digizmo.
    expect(readPartTransform(model.byId(COIN))!.position)
      .toEqual([4, 2, -2]);
    expect(model.applyTransform(LABEL, after, DEFAULT_SNAP,
      'translate')).toBeNull();
    expect(readPartTransform(model.byId(LABEL))).toBeNull();
  });

  it('picking: slot InstancedMesh memetakan balik ke instanceId', () => {
    const built = buildScene(bundle());
    let found: string[] = [];
    built.scene.traverse((obj) => {
      const ids = obj.userData.instanceIds as string[] | undefined;
      if (ids) found = [...found, ...ids];
    });
    expect(found).toContain(COIN);
    expect(found).toContain('game/workspace/baseplate');
    expect(new Set(found).size).toBe(found.length);
  });

  it('transaksi drag berpemilik: konflik ditolak, cancel pulih', () => {
    const model = new StudioEditModel(bundle());
    model.select(COIN);
    const before = readPartTransform(model.byId(COIN))!;
    // Siapkan redo: edit lalu undo.
    model.rename(COIN, 'CoinPad2');
    expect(model.undo()).toBe(true);
    expect(model.canRedo).toBe(true);
    // Drag tanpa perubahan: undo/redo tidak disentuh.
    expect(model.beginTransaction('gizmo:a')).toBe(true);
    expect(model.endTransaction('gizmo:a')).toBe(true);
    expect(model.canUndo).toBe(false);
    expect(model.canRedo).toBe(true);
    // Owner kedua tidak bisa membuka/menutup transaksi orang.
    expect(model.beginTransaction('gizmo:a')).toBe(true);
    expect(model.beginTransaction('gui:b')).toBe(false);
    expect(model.endTransaction('gui:b')).toBe(false);
    expect(model.cancelTransaction('gui:b')).toBe(false);
    expect(model.inTransaction).toBe(true);
    expect(model.transactionOwner).toBe('gizmo:a');
    // Operasi konflik selama drag ditolak semua.
    expect(model.undo()).toBe(false);
    expect(model.redo()).toBe(false);
    expect(model.deleteInstance(COIN)).toBe(false);
    expect(model.duplicateInstance(COIN)).toBeNull();
    expect(model.rename(COIN, 'X')).toBe(false);
    expect(model.setProperty(COIN, 'Anchored', false)).toBe(false);
    expect(model.setProperties(COIN, { Anchored: false })).toBe(false);
    expect(model.select(LABEL)).toBe(false);
    expect(model.selectedId).toBe(COIN);
    expect(() => model.createInstance('Part')).toThrow();
    // Apply drag owner tetap jalan, lalu cancel memulihkan
    // bundle+seleksi persis dan redo tetap hidup.
    model.applyTransform(COIN, {
      position: [8, 8, 8], rotation: before.rotation,
      size: before.size,
    }, DEFAULT_SNAP, 'translate');
    expect(readPartTransform(model.byId(COIN))!.position)
      .toEqual([8, 8, 8]);
    expect(model.cancelTransaction('gizmo:a')).toBe(true);
    expect(readPartTransform(model.byId(COIN))!.position)
      .toEqual(before.position);
    expect(model.selectedId).toBe(COIN);
    expect(model.canUndo).toBe(false);
    expect(model.redo()).toBe(true);
    expect(model.byId(COIN)?.name).toBe('CoinPad2');
    // Commit drag berubah = tepat satu undo.
    expect(model.beginTransaction('gui:b')).toBe(true);
    model.applyGuiLayout(LABEL, [0, 40, 0, 40], [0, 220, 0, 48]);
    expect(model.endTransaction('gui:b')).toBe(true);
    expect(model.undo()).toBe(true);
    expect(model.byId(LABEL)?.properties?.Position)
      .toEqual({ $type: 'UDim2', value: [0, 16, 0, 16] });
  });
});

describe('S2 editor layout UI (issue #22)', () => {
  it('move mempertahankan scale, snap delta piksel', () => {
    const moved = applyGuiDrag(
      [0.5, 10, 0, 16], [0, 220, 0, 48], [0.5, 0],
      13, -7, 'move', 4,
    );
    expect(moved.position).toEqual([0.5, 22, 0, 8]);
    expect(moved.size).toEqual([0, 220, 0, 48]);
    const free = applyGuiDrag(
      [0, 16, 0, 16], [0, 220, 0, 48], [0, 0], 3, 3, 'move', 0);
    expect(free.position).toEqual([0, 19, 0, 19]);
  });

  it('resize kompensasi AnchorPoint, tepi kiri-atas tidak meloncat', () => {
    // Anchor tengah: lebar +40 -> offset posisi +20 menjaga
    // tepi kiri tetap (left = pos - anchor*width tidak berubah).
    const resized = applyGuiDrag(
      [0, 100, 0, 50], [0, 200, 0, 40], [0.5, 1],
      40, 20, 'resize', 4,
    );
    expect(resized.size).toEqual([0, 240, 0, 60]);
    expect(resized.position).toEqual([0, 120, 0, 70]);
    const leftBefore = 100 - 0.5 * 200;
    const leftAfter = resized.position[1] - 0.5 * resized.size[1];
    expect(leftAfter).toBe(leftBefore);
    // Scale > 0: offset negatif tetap boleh (authored Roblox).
    const scaled = applyGuiDrag(
      [0, 0, 0, 0], [0.5, 0, 0, 40], [0, 0], -60, 0, 'resize', 4);
    expect(scaled.size).toEqual([0.5, -60, 0, 40]);
    // Scale 0: ukuran minimum 8px, kotak tidak hilang.
    const tiny = applyGuiDrag(
      [0, 0, 0, 0], [0, 20, 0, 20], [0, 0], -100, -100, 'resize', 4);
    expect(tiny.size).toEqual([0, 8, 0, 8]);
  });

  it('dua pointer simultan: pointer lain tidak mutasi/commit/cancel', () => {
    // Skenario Dot PR#38 loop 2: drag pointer 1 membuka
    // transaksi model; semua event pointer 2 harus ignore.
    const model = new StudioEditModel(bundle());
    const session = new GuiPointerDrag(1);
    expect(model.beginTransaction('gui:owner')).toBe(true);
    for (const type of [
      'pointermove', 'pointerup', 'pointercancel',
      'lostpointercapture',
    ] as const) {
      expect(session.handle(type, 2)).toBe('ignore');
    }
    expect(session.active).toBe(true);
    expect(model.inTransaction).toBe(true);
    // Pemilik tetap bisa gerak; pointer 2 up di tengah tidak
    // meng-commit transaksi pemilik.
    expect(session.handle('pointermove', 1)).toBe('move');
    model.applyGuiLayout(LABEL, [0, 40, 0, 40], [0, 220, 0, 48]);
    expect(session.handle('pointerup', 2)).toBe('ignore');
    expect(model.inTransaction).toBe(true);
    expect(session.handle('pointerup', 1)).toBe('commit');
    expect(model.endTransaction('gui:owner')).toBe(true);
    expect(model.byId(LABEL)?.properties?.Position)
      .toEqual({ $type: 'UDim2', value: [0, 40, 0, 40] });
    // Sesudah commit sesi mati: event pemilik pun ignore.
    expect(session.handle('pointermove', 1)).toBe('ignore');
    expect(session.handle('pointercancel', 1)).toBe('ignore');
    expect(session.abort()).toBe(false);
    // Cancel pemilik + capture gagal: rollback tepat sekali.
    const cancelled = new GuiPointerDrag(7);
    expect(cancelled.handle('pointercancel', 8)).toBe('ignore');
    expect(cancelled.handle('lostpointercapture', 7)).toBe('cancel');
    expect(cancelled.active).toBe(false);
    const captureFailed = new GuiPointerDrag(9);
    expect(captureFailed.abort()).toBe(true);
    expect(captureFailed.abort()).toBe(false);
    expect(captureFailed.handle('pointerup', 9)).toBe('ignore');
  });

  it('layout drag di model = satu undo, target GUI terdeteksi', () => {
    const model = new StudioEditModel(bundle());
    expect(isGuiLayoutTarget(model.bundle.instances, LABEL)).toBe(true);
    expect(isGuiLayoutTarget(model.bundle.instances, COIN)).toBe(false);
    model.beginTransaction('gui:test');
    model.applyGuiLayout(LABEL, [0, 28, 0, 24], [0, 260, 0, 56]);
    model.applyGuiLayout(LABEL, [0, 32, 0, 28], [0, 264, 0, 60]);
    model.endTransaction('gui:test');
    expect(model.byId(LABEL)?.properties?.Position)
      .toEqual({ $type: 'UDim2', value: [0, 32, 0, 28] });
    expect(model.byId(LABEL)?.properties?.Size)
      .toEqual({ $type: 'UDim2', value: [0, 264, 0, 60] });
    expect(validateBundleSemantics(model.bundle)).toEqual([]);
    expect(model.undo()).toBe(true);
    expect(model.byId(LABEL)?.properties?.Position)
      .toEqual({ $type: 'UDim2', value: [0, 16, 0, 16] });
    expect(model.canUndo).toBe(false);
  });
});
