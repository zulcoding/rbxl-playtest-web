import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/decal-texture-bundle.json';
import { validateBundleSemantics, type PlaytestBundle } from '../src/bundle/validateBundle';
import { DataModelContext, type DirtyEntry } from '../src/luau/DataModel';
import { createCaptureEntrypoints, type CameraSpec } from '../src/character/captureShot';
import { decalUV, MAX_CACHED_DECAL_TEXTURES, MAX_CACHED_DECAL_BYTES, type DecalPlanes } from '../src/render/decal';
import { applyDirtyToScene, buildScene, disposeScene } from '../src/render/scene';
import { surfaceFace } from '../src/render/worldGui';

const bundle = () => structuredClone(fixture) as PlaytestBundle;
const textureEntry = (id: string, props: DirtyEntry['props'], changed = Object.keys(props), more: Partial<DirtyEntry> = {}): DirtyEntry => ({
  id, name: id, className: 'Texture', inWorkspace: true, characterPart: false, destroyed: false,
  parentId: null, gui: false, positionChanged: false, changed, props, ...more,
});
const manager = (scene: THREE.Scene) => scene.userData.decals as DecalPlanes;
const camera = () => {
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  cam.position.set(0, 3, -20); cam.lookAt(0, 3, 0);
  return cam;
};
const mesh = (decals: DecalPlanes, index: number) => decals.group.children[index] as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
const exact = (r: ReturnType<typeof buildScene>['report']) => expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);

describe('Decal dan Texture lokal', () => {
  it.each([
    ['Front', [0, 0, -1], [6, 4], 1], ['Back', [0, 0, 1], [6, 4], 1],
    ['Left', [-1, 0, 0], [2, 4], 3], ['Right', [1, 0, 0], [2, 4], 3],
    ['Top', [0, 1, 0], [6, 2], 2], ['Bottom', [0, -1, 0], [6, 2], 2],
  ] as const)('muka %s memakai dimensi dan normal keluar', (name, normal, dimensions, half) => {
    const face = surfaceFace(name, [6, 4, 2]);
    expect([face.width, face.height]).toEqual(dimensions);
    expect(face.offset.length()).toBeCloseTo(half + 0.002);
    expect(new THREE.Vector3(0, 0, 1).applyQuaternion(face.rotation).distanceTo(new THREE.Vector3(...normal))).toBeLessThan(1e-10);
  });

  it('UV stretch vs repeat dan offset/rotasi dengan fallback finite', () => {
    const p = { StudsPerTileU: 3, StudsPerTileV: 0, OffsetStudsU: 1.5, OffsetStudsV: -1, Rotation: 90 };
    expect(decalUV(true, 6, 8, p)).toEqual({ repeatU: 2, repeatV: 4, offsetU: 0.5, offsetV: -0.5, rotation: Math.PI / 2, wrap: THREE.RepeatWrapping });
    expect(decalUV(false, 6, 8, p)).toEqual({ repeatU: 1, repeatV: 1, offsetU: 0, offsetV: 0, rotation: Math.PI / 2, wrap: THREE.ClampToEdgeWrapping });
    expect(decalUV(true, 6, 8, { StudsPerTileU: Infinity, OffsetStudsU: NaN }).repeatU).toBe(3);
  });

  it('fixture valid, parent boleh muncul belakangan, layer dan opacity menunda load', async () => {
    const input = bundle();
    expect(validateBundleSemantics(input)).toEqual([]);
    input.instances[3]!.properties!.Transparency = 1;
    const load = vi.fn(async (_url: string, _signal: AbortSignal) => new THREE.Texture());
    const built = buildScene(input, { loadDecalImage: load, resolveAssetUrl: (p) => `/served${p}` });
    const decals = manager(built.scene);
    const cam = camera();
    decals.setLayers({ enabled: false }); decals.update(cam); await decals.ready();
    expect(load).not.toHaveBeenCalled();
    expect(decals.stats()).toMatchObject({ total: 2, visible: 0 });
    decals.setLayers({ enabled: true, subtree: new Set(['right']) }); decals.update(cam); await decals.ready();
    expect(load).not.toHaveBeenCalled();
    decals.setLayers({ enabled: true, subtree: new Set(['left']) }); decals.update(cam); await decals.ready();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]?.[0]).toBe('/served/test/fixtures/assets-local/decal-checker.png');
    expect(decals.stats()).toMatchObject({ visible: 1, textures: 1 });
    decals.setLayers({ enabled: true });
    applyDirtyToScene(built.scene, built.objectsById, [textureEntry('tiled', { Transparency: 0.25, Color3: [1, 0.5, 0], ZIndex: 7 })]);
    await decals.ready();
    expect(load).toHaveBeenCalledTimes(1);
    expect(mesh(decals, 1).material.opacity).toBe(0.75);
    expect(mesh(decals, 1).material.color).toEqual(new THREE.Color().setRGB(1, 0.5, 0, THREE.SRGBColorSpace));
    expect(mesh(decals, 1).renderOrder).toBe(7);
    expect(mesh(decals, 1).material.map?.repeat.toArray()).toEqual([3, 2]);
    exact(built.report);
    disposeScene(built.scene);
  });

  it('ready menyeleksi ulang kamera dan layer warm tab tanpa update manual', async () => {
    const load = vi.fn(async () => new THREE.Texture());
    const built = buildScene(bundle(), { loadDecalImage: load });
    const decals = manager(built.scene);
    const front = camera();
    const back = camera(); back.position.z = 20; back.lookAt(0, 3, 0);
    decals.setLayers({ enabled: false });
    await decals.ready(front);
    decals.setLayers({ enabled: true });
    await decals.ready(back);
    expect(load).not.toHaveBeenCalled();
    expect(decals.stats().visible).toBe(0);
    decals.setLayers({ enabled: true, subtree: new Set(['right']) });
    await decals.ready(front);
    expect(load).toHaveBeenCalledTimes(1);
    expect(mesh(decals, 0).visible).toBe(false);
    expect(mesh(decals, 1).visible).toBe(true);
    disposeScene(built.scene);
  });

  it('warning runtime dihitung sekali per transisi ke alasan gagal', () => {
    const built = buildScene(bundle());
    const decals = manager(built.scene);
    const patch = (Texture: string) => applyDirtyToScene(built.scene, built.objectsById, [textureEntry('tiled', { Texture })]);
    patch('missing'); patch('missing');
    expect(decals.stats().warnings).toBe(1);
    patch('rbxassetid://424242');
    patch('missing');
    expect(decals.stats().warnings).toBe(2);
    disposeScene(built.scene);
  });

  it('aset kosong/hilang/placeholder/path tidak aman dan parent bukan part tidak punya plane', () => {
    const b = bundle();
    b.assets.push({ assetId: 'bad', placeholder: false, localPath: '//elsewhere/x.png' }, { assetId: 'placeholder', placeholder: true });
    for (const [i, asset] of ['', 'missing', 'bad', 'placeholder'].entries()) {
      b.instances.push({ id: `bad${i}`, className: 'Decal', name: 'Bad', parentId: 'left', properties: { Texture: asset } });
    }
    b.instances.push({ ...b.instances[2]!, id: 'orphan', parentId: 'game/workspace' });
    const built = buildScene(b);
    expect(manager(built.scene).stats().total).toBe(2);
    expect(built.report.warnings.filter((w) => w.code === 'decal-no-local-asset')).toHaveLength(4);
    expect(built.report.warnings.filter((w) => w.code === 'decal-no-part-parent')).toHaveLength(1);
    expect(built.report.byClass.Decal).toMatchObject({ rendered: 1, nonRendered: 5 });
    exact(built.report);
    disposeScene(built.scene);
  });

  it('dirty merge mengikuti rotasi, resize, pindah parent dan destroy tanpa snapshot basi', async () => {
    const built = buildScene(bundle(), { loadDecalImage: async () => new THREE.Texture() });
    const decals = manager(built.scene);
    const cam = camera(); decals.update(cam); await decals.ready();
    const patch = (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries);
    patch(textureEntry('tiled', { Face: 'Back', Transparency: 0.4 }, ['Face', 'Transparency', 'Parent'], { parentId: 'left' }));
    expect(mesh(decals, 1).visible).toBe(false);
    patch(textureEntry('left', {
      Size: [8, 6, 2], CFrame: { position: [-3, 3, 0], rotation: [-1, 0, 0, 0, 1, 0, 0, 0, -1] },
    }, ['Size', 'CFrame'], { className: 'Part' }));
    await decals.ready();
    expect(mesh(decals, 1).position.toArray()).toEqual([-3, 3, -1.002]);
    expect(mesh(decals, 1).scale.toArray()).toEqual([8, 6, 1]);
    patch(textureEntry('tiled', { Face: 'Front', Texture: 'missing', Transparency: 0 }, ['Texture'], { parentId: 'right' }));
    expect(decals.stats().total).toBe(1);
    patch(textureEntry('tiled', { Texture: 'rbxassetid://424242' }));
    await decals.ready();
    expect(mesh(decals, 1).material.opacity).toBe(0.6);
    expect(mesh(decals, 1).position.z).toBeCloseTo(-1.002);
    patch(textureEntry('left', {}, [], { className: 'Part', destroyed: true }));
    expect(decals.stats().visible).toBe(0);
    patch(textureEntry('tiled', {}, [], { destroyed: true }));
    expect(decals.stats().total).toBe(0);
    disposeScene(built.scene);
  });

  it('varian bersama hidup sampai referensi terakhir dan disposeScene idempoten', async () => {
    const b = bundle();
    b.instances.push({ ...b.instances[2]!, id: 'copy', parentId: 'right' });
    const base = new THREE.Texture();
    const baseDispose = vi.spyOn(base, 'dispose');
    const built = buildScene(b, { loadDecalImage: async () => base });
    const decals = manager(built.scene); decals.update(camera()); await decals.ready();
    const shared = mesh(decals, 0).material.map!;
    const dispose = vi.spyOn(shared, 'dispose');
    expect(mesh(decals, 2).material.map).toBe(shared);
    applyDirtyToScene(built.scene, built.objectsById, [textureEntry('copy', {}, [], { className: 'Decal', destroyed: true })]);
    expect(dispose).not.toHaveBeenCalled();
    expect(baseDispose).not.toHaveBeenCalled();
    disposeScene(built.scene); disposeScene(built.scene);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(baseDispose).toHaveBeenCalledTimes(1);
  });

  it('cap 64 menunda load decal terjauh dan load gagal dipindah bucket sekali', async () => {
    const b = bundle();
    b.instances.splice(2, 2);
    const p = b.instances.find((inst) => inst.id === 'left')!;
    for (let i = 0; i < 65; i++) {
      const assetId = `local-${i}`;
      b.assets.push({ assetId, placeholder: false, localPath: `/local-${i}.png` });
      b.instances.push({ ...p, id: `panel-${i}`, properties: { ...p.properties, CFrame: { $type: 'CFrame', value: { position: [0, 3, i], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } } } });
      b.instances.push({ id: `decal-${i}`, className: 'Decal', name: 'Decal', parentId: `panel-${i}`, properties: { Texture: assetId } });
    }
    const load = vi.fn(async (url: string) => {
      if (url === '/local-0.png') throw new Error('gagal');
      return new THREE.Texture();
    });
    const built = buildScene(b, { loadDecalImage: load });
    const decals = manager(built.scene); const cam = camera(); decals.update(cam);
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(64);
    expect(load.mock.calls.some(([url]) => url === '/local-64.png')).toBe(false);
    await decals.ready();
    expect(built.report.byClass.Decal).toMatchObject({ rendered: 64, nonRendered: 1 });
    exact(built.report);
    decals.update(cam); await decals.ready();
    expect(decals.stats().visible).toBe(64);
    expect(built.report.warnings.filter((w) => w.code === 'decal-image-load-failed')).toHaveLength(1);
    exact(built.report);
    disposeScene(built.scene);
  });

  function captureFixture(deadlineMs?: number, absoluteDeadlineMs?: number) {
    const input = bundle();
    input.assets.push({ assetId: 'other', placeholder: false, localPath: '/other.png' });
    input.instances[3]!.properties!.Texture = 'other';
    const pending = new Map<string, { resolve: (texture: THREE.Texture) => void; signal: AbortSignal }>();
    const built = buildScene(input, { loadDecalImage: (url, signal) => new Promise((resolve) => {
      pending.set(url, { resolve, signal });
    }) });
    const decals = manager(built.scene);
    const cam = camera();
    let spec: CameraSpec;
    const captureState = vi.fn(() => ({ targetPath: spec.targetPath, position: cam.position.toArray(), visible: decals.stats().visible }));
    const render = vi.fn(() => decals.update(cam));
    const applySpec = vi.fn((next: CameraSpec) => {
      spec = next;
      cam.position.fromArray(next.position);
      cam.lookAt(...next.lookAt);
      decals.setLayers({ enabled: true, subtree: new Set([next.targetPath!]) });
    });
    const api = createCaptureEntrypoints({ instances: input.instances, applySpec, render, captureState,
      waitReady: (signal) => decals.ready(cam, signal),
      ...(deadlineMs === undefined ? {} : { deadlineMs }),
      ...(absoluteDeadlineMs === undefined ? {} : { absoluteDeadlineMs }) });
    const shot = (targetPath: string): CameraSpec => ({ targetPath, position: [targetPath === 'left' ? -4 : 4, 3, -20], lookAt: [0, 3, 0] });
    return { api, built, decals, pending, captureState, render, applySpec, shot, leftUrl: input.assets[0]!.localPath! };
  }

  it('setCamera overlapping dan frameNode berbagi antrean FIFO', async () => {
    const f = captureFixture();
    const left = f.api.setCamera(f.shot('left'));
    const right = f.api.setCamera(f.shot('right'));
    const framed = f.api.frameNode('right', { azimuthDeg: 180, elevationDeg: 0 });
    await Promise.resolve(); await Promise.resolve();
    expect(f.applySpec.mock.calls.map(([spec]) => spec.targetPath)).toEqual(['left']);
    f.pending.get(f.leftUrl)!.resolve(new THREE.Texture());
    await expect(left).resolves.toEqual({ targetPath: 'left', position: [-4, 3, -20], visible: 1 });
    await Promise.resolve(); await Promise.resolve();
    expect(f.applySpec.mock.calls.map(([spec]) => spec.targetPath)).toEqual(['left', 'right']);
    f.pending.get('/other.png')!.resolve(new THREE.Texture());
    await expect(right).resolves.toEqual({ targetPath: 'right', position: [4, 3, -20], visible: 1 });
    await expect(framed).resolves.toMatchObject({ targetPath: 'right', framed: { id: 'right' }, visible: 1 });
    expect(f.render).toHaveBeenCalledTimes(3);
    expect(f.captureState.mock.results.map((result) => result.value.targetPath)).toEqual(['left', 'right', 'right']);
    disposeScene(f.built.scene);
  });

  it('shot stalled dibatalkan dan resolve terlambat tidak merender atau membaca state shot berikut', async () => {
    vi.useFakeTimers();
    const f = captureFixture(40);
    try {
      const left = f.api.setCamera(f.shot('left'));
      const failure = expect(left).rejects.toThrow('Timeout shot capture setelah 40 ms');
      const right = f.api.setCamera(f.shot('right'));
      await vi.advanceTimersByTimeAsync(39);
      const stale = f.pending.get(f.leftUrl)!;
      expect(stale.signal.aborted).toBe(false);
      expect(f.applySpec).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await failure;
      expect(stale.signal.aborted).toBe(true);
      f.pending.get('/other.png')!.resolve(new THREE.Texture());
      await expect(right).resolves.toEqual({ targetPath: 'right', position: [4, 3, -20], visible: 1 });
      const close = vi.fn();
      stale.resolve(new THREE.Texture({ close }));
      await vi.advanceTimersByTimeAsync(100);
      expect(close).toHaveBeenCalledTimes(1);
      expect(f.applySpec).toHaveBeenCalledTimes(2);
      expect(f.render).toHaveBeenCalledTimes(1);
      expect(f.captureState).toHaveBeenCalledTimes(1);
      expect(f.captureState.mock.results[0]?.value.targetPath).toBe('right');
      expect(mesh(f.decals, 0).visible).toBe(false);
      expect(mesh(f.decals, 1).visible).toBe(true);
    } finally {
      disposeScene(f.built.scene);
      vi.useRealTimers();
    }
  });

  it('deadline absolut sejak submission: job kedaluwarsa dalam antrean ditolak sebelum applySpec (Dot PR63)', async () => {
    vi.useFakeTimers();
    // Skala kecil skenario Dot: eksekusi 40 ms, absolut antre+eksekusi 100 ms
    // (produksi 30s/90s di bawah budget MCP 120s). Lima shot stalled disubmit
    // bersamaan; dua pertama timeout eksekusi, ketiga mulai di 80 ms dan
    // dipotong sisa absolutnya, keempat/kelima kedaluwarsa selagi antre.
    const f = captureFixture(40, 100);
    try {
      const shots = ['left', 'right', 'left', 'right', 'left'].map((target) => f.api.setCamera(f.shot(target)));
      const failures = shots.map((shot) => expect(shot).rejects.toThrow(/Timeout shot capture/));
      await vi.advanceTimersByTimeAsync(100);
      await Promise.all(failures);
      await expect(shots[0]).rejects.toThrow('Timeout shot capture setelah 40 ms');
      await expect(shots[1]).rejects.toThrow('Timeout shot capture setelah 40 ms');
      for (const shot of shots.slice(2)) {
        await expect(shot).rejects.toThrow('Timeout shot capture dalam antrean setelah 100 ms');
      }
      // Job kedaluwarsa dalam antrean tidak pernah menyentuh kamera/layer,
      // dan tidak ada shot stalled yang merender/membaca state.
      expect(f.applySpec.mock.calls.map(([spec]) => spec.targetPath)).toEqual(['left', 'right', 'left']);
      expect(f.render).not.toHaveBeenCalled();
      expect(f.captureState).not.toHaveBeenCalled();
      // Antrean pulih: shot baru sesudahnya berjalan normal.
      const retry = f.api.setCamera(f.shot('right'));
      await Promise.resolve(); await Promise.resolve();
      expect(f.applySpec).toHaveBeenCalledTimes(4);
      f.pending.get('/other.png')!.resolve(new THREE.Texture());
      await expect(retry).resolves.toEqual({ targetPath: 'right', position: [4, 3, -20], visible: 1 });
      expect(f.render).toHaveBeenCalledTimes(1);
    } finally {
      disposeScene(f.built.scene);
      vi.useRealTimers();
    }
  });

  // Jam manual + fake timer: waktu dimajukan TANPA mendispatch callback
  // timer, persis skenario timer tertunda di belakang continuation
  // readiness (Dot PR63 loop4). Deadline harus tetap ditegakkan oleh
  // pemeriksaan elapsed monotonik, bukan oleh timer yang belum jalan.
  function manualCapture(deadlineMs = 40, absoluteDeadlineMs = 100) {
    const clock = { now: 0 };
    const releases: Array<() => void> = [];
    const signals: AbortSignal[] = [];
    const applySpec = vi.fn();
    const render = vi.fn();
    const captureState = vi.fn(() => ({ ok: true }));
    const api = createCaptureEntrypoints({
      instances: [], applySpec, render, captureState,
      waitReady: (signal) => {
        signals.push(signal);
        return new Promise<void>((resolve) => releases.push(resolve));
      },
      deadlineMs, absoluteDeadlineMs, now: () => clock.now,
    });
    const spec: CameraSpec = { position: [0, 3, -20], lookAt: [0, 3, 0] };
    return { api, clock, releases, signals, applySpec, render, captureState, spec };
  }

  it('readiness resolve tepat di deadline saat timer tertunda tidak merender/sukses (Dot PR63)', async () => {
    vi.useFakeTimers();
    try {
      const f = manualCapture();
      const shot = f.api.setCamera(f.spec);
      await Promise.resolve();
      expect(f.applySpec).toHaveBeenCalledTimes(1);
      f.clock.now = 40; // tepat deadline aktif; timer belum didispatch
      const failure = expect(shot).rejects.toThrow('Timeout shot capture setelah 40 ms');
      f.releases[0]!();
      await failure;
      expect(f.signals[0]!.aborted).toBe(true);
      expect(f.render).not.toHaveBeenCalled();
      expect(f.captureState).not.toHaveBeenCalled();
      // Tepat sebelum deadline masih sukses dengan jam yang sama.
      const g = manualCapture();
      const ok = g.api.setCamera(g.spec);
      await Promise.resolve();
      g.clock.now = 39;
      g.releases[0]!();
      await expect(ok).resolves.toEqual({ ok: true });
      expect(g.render).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stall sinkron applySpec/render/captureState melewati deadline tidak mengembalikan sukses (Dot PR63)', async () => {
    vi.useFakeTimers();
    try {
      const applied = manualCapture();
      applied.applySpec.mockImplementation(() => { applied.clock.now = 1000; });
      await expect(applied.api.setCamera(applied.spec))
        .rejects.toThrow('Timeout shot capture setelah 40 ms');
      expect(applied.releases).toHaveLength(0); // readiness tidak dimulai
      expect(applied.render).not.toHaveBeenCalled();

      const rendered = manualCapture();
      rendered.render.mockImplementation(() => { rendered.clock.now = 1000; });
      const shot = rendered.api.setCamera(rendered.spec);
      await Promise.resolve();
      const failure = expect(shot).rejects.toThrow('Timeout shot capture setelah 40 ms');
      rendered.releases[0]!();
      await failure;
      expect(rendered.render).toHaveBeenCalledTimes(1);
      expect(rendered.captureState).not.toHaveBeenCalled(); // metadata ditahan

      const captured = manualCapture();
      captured.captureState.mockImplementation(() => {
        captured.clock.now = 1000;
        return { ok: true };
      });
      const late = captured.api.setCamera(captured.spec);
      await Promise.resolve();
      const lateFailure = expect(late).rejects.toThrow('Timeout shot capture setelah 40 ms');
      captured.releases[0]!();
      await lateFailure;
      expect(captured.captureState).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deadline absolut submission->start ditegakkan jam walau timer antre tertunda (Dot PR63)', async () => {
    vi.useFakeTimers();
    try {
      const f = manualCapture(1000, 100);
      const first = f.api.setCamera(f.spec);
      await Promise.resolve();
      f.clock.now = 90;
      const second = f.api.setCamera(f.spec); // absolutnya 190
      f.clock.now = 200; // keduanya lewat; timer belum didispatch
      const failures = [first, second].map((shot) => expect(shot)
        .rejects.toThrow('Timeout shot capture dalam antrean setelah 100 ms'));
      f.releases[0]!();
      await Promise.all(failures);
      // Shot kedua kedaluwarsa selagi antre: applySpec hanya shot pertama.
      expect(f.applySpec).toHaveBeenCalledTimes(1);
      expect(f.render).not.toHaveBeenCalled();
      expect(f.captureState).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ready mengikuti seleksi baru walau batch awal sukses', async () => {
    const input = bundle();
    input.assets.push({ assetId: 'other', placeholder: false, localPath: '/other.png' });
    input.instances[3]!.properties!.Texture = 'other';
    const pending = new Map<string, (texture: THREE.Texture) => void>();
    const built = buildScene(input, { loadDecalImage: (url) => new Promise((resolve) => pending.set(url, resolve)) });
    const decals = manager(built.scene);
    const cam = camera();
    decals.setLayers({ enabled: true, subtree: new Set(['left']) });
    let settled = false;
    const ready = decals.ready(cam).then(() => { settled = true; });
    await Promise.resolve();
    pending.get(input.assets[0]!.localPath!)!(new THREE.Texture());
    decals.setLayers({ enabled: true });
    decals.update(cam);
    // Tunggu satu putaran event loop agar batch pertama beserta microtask selesai.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    pending.get('/other.png')!(new THREE.Texture());
    await ready;
    expect(decals.stats().visible).toBe(2);
    disposeScene(built.scene);
  });

  it('cache inaktif LRU membatasi tur kamera dan menutup bitmap saat eviction', async () => {
    const input = bundle();
    input.instances.splice(2, 2);
    const count = MAX_CACHED_DECAL_TEXTURES + 3;
    const close = new Map<string, ReturnType<typeof vi.fn>>();
    const load = vi.fn(async (url: string) => {
      const fn = vi.fn(); close.set(url, fn);
      return new THREE.Texture({ width: 32, height: 32, close: fn });
    });
    for (let i = 0; i < count; i++) {
      const id = `p${i}`;
      input.assets.push({ assetId: id, placeholder: false, localPath: `/${id}.png` });
      input.instances.push({ id, name: id, className: 'Part', parentId: 'game/workspace', properties: {
        CFrame: { $type: 'CFrame', value: { position: [i * 100, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
      } }, { id: `d${i}`, name: id, className: 'Decal', parentId: id, properties: { Texture: id } });
    }
    const built = buildScene(input, { loadDecalImage: load });
    const decals = manager(built.scene);
    const view = (i: number) => {
      const cam = camera(); cam.position.x = i * 100; cam.lookAt(i * 100, 3, 0); return cam;
    };
    await decals.ready(view(0));
    const cloneDispose = vi.spyOn(mesh(decals, 0).material.map!, 'dispose');
    for (let i = 1; i < count; i++) {
      await decals.ready(view(i));
      expect(decals.stats().visible).toBe(1);
      expect(decals.stats().textures).toBeLessThanOrEqual(MAX_CACHED_DECAL_TEXTURES + 1);
    }
    expect(close.get('/p0.png')).toHaveBeenCalledTimes(1);
    expect(cloneDispose).toHaveBeenCalledTimes(1);
    expect(close.get(`/p${count - 2}.png`)).not.toHaveBeenCalled();
    decals.update(view(count - 2));
    expect(mesh(decals, count - 2).visible).toBe(true);
    expect(load).toHaveBeenCalledTimes(count);
    await decals.ready(view(0));
    expect(load).toHaveBeenCalledTimes(count + 1);
    const last = close.get('/p0.png');
    disposeScene(built.scene);
    expect(last).toHaveBeenCalledTimes(1);
    expect(decals.stats().textures).toBe(0);
  });

  it('varian oversized tidak tinggal di cache inaktif', async () => {
    const close = vi.fn();
    const built = buildScene(bundle(), { loadDecalImage: async () => new THREE.Texture({ naturalWidth: 4096, naturalHeight: 4096, close }) });
    const decals = manager(built.scene);
    expect(MAX_CACHED_DECAL_BYTES).toBeLessThan(4096 * 4096 * 4 * 2);
    decals.setLayers({ enabled: true, subtree: new Set(['left']) });
    await decals.ready(camera());
    expect(decals.stats().textures).toBe(1);
    decals.setLayers({ enabled: false });
    await decals.ready(camera());
    expect(decals.stats()).toMatchObject({ textures: 0, cachedTextures: 0, cachedBytes: 0 });
    expect(close).toHaveBeenCalledTimes(1);
    disposeScene(built.scene);
  });

  it('bucket authored live pulih tanpa kamera, lalu decal benar-benar tampil', async () => {
    const input = bundle();
    input.instances[3]!.parentId = 'game/workspace';
    input.instances[3]!.properties!.Texture = 'missing';
    input.assets.push({ assetId: 'broken', placeholder: false, localPath: '/broken.png' });
    const built = buildScene(input, { loadDecalImage: async (url) => {
      if (url === '/broken.png') throw new Error('gagal decode');
      return new THREE.Texture();
    } });
    const decals = manager(built.scene);
    const patch = (entry: DirtyEntry) => applyDirtyToScene(built.scene, built.objectsById, [entry]);
    const bucket = (rendered: number) => {
      expect(built.report.byClass.Texture).toEqual({ rendered, fallback: 0, nonRendered: 1 - rendered });
      exact(built.report);
    };
    bucket(0);
    patch(textureEntry('tiled', { Texture: 'broken' }, ['Texture', 'Parent'], { parentId: 'right' })); bucket(1);
    await decals.ready(camera()); bucket(0);
    expect(built.report.warnings.filter((w) => w.code === 'decal-image-load-failed')).toHaveLength(1);
    patch(textureEntry('tiled', { Texture: 'rbxassetid://424242' })); bucket(1);
    await decals.ready(camera()); expect(decals.stats().visible).toBe(2);
    patch(textureEntry('tiled', {}, ['Parent'], { parentId: 'game/workspace' })); bucket(0);
    patch(textureEntry('tiled', {}, ['Parent'], { parentId: 'right' })); bucket(1);
    patch(textureEntry('right', {}, ['Parent'], { className: 'Part', inWorkspace: false })); bucket(0);
    patch(textureEntry('right', {}, ['Parent'], { className: 'Part', parentId: 'game/workspace' })); bucket(1);
    patch(textureEntry('right', {}, [], { className: 'Part', destroyed: true })); bucket(0);
    patch(textureEntry('right', { Size: [6, 4, 1] }, ['Parent'], { className: 'Part', parentId: 'game/workspace' })); bucket(1);
    patch(textureEntry('tiled', {}, [], { destroyed: true })); bucket(0);
    patch(textureEntry('tiled', { Texture: 'rbxassetid://424242' }, ['Parent'], { parentId: 'right' })); bucket(1);
    disposeScene(built.scene);
  });

  it('promosi part instanced di luar Workspace tidak menghidupkan decal', async () => {
    const built = buildScene(bundle(), { loadDecalImage: async () => new THREE.Texture() });
    const decals = manager(built.scene);
    const cam = camera();
    decals.setLayers({ enabled: true, subtree: new Set(['left']) });
    await decals.ready(cam);
    expect(decals.stats().visible).toBe(1);
    const initial = built.objectsById.get('left')!;
    expect(initial.userData.instancedRef).toBeDefined();
    const patch = (entry: DirtyEntry) => applyDirtyToScene(built.scene, built.objectsById, [entry]);
    patch(textureEntry('left', {}, ['Parent'], { className: 'Part', inWorkspace: false }));
    expect(built.report.byClass.Decal).toMatchObject({ rendered: 0, nonRendered: 1 });
    exact(built.report);
    patch(textureEntry('left', { Transparency: 0.5 }, ['Transparency'], { className: 'Part', inWorkspace: false }));
    const promoted = built.objectsById.get('left')!;
    expect(promoted).not.toBe(initial);
    expect(promoted.userData.instancedRef).toBeUndefined();
    expect(built.report.byClass.Decal).toMatchObject({ rendered: 0, nonRendered: 1 });
    exact(built.report);
    await decals.ready(cam);
    expect(decals.stats().visible).toBe(0);
    disposeScene(built.scene);
  });

  it('update kamera mencatat parent handle yang hilang tanpa warning berulang', async () => {
    const built = buildScene(bundle(), { loadDecalImage: async () => new THREE.Texture() });
    const decals = manager(built.scene);
    const cam = camera();
    await decals.ready(cam);
    expect(decals.stats().visible).toBe(2);
    built.objectsById.delete('left');
    decals.update(cam);
    expect(decals.stats().visible).toBe(1);
    expect(built.report.byClass.Decal).toMatchObject({ rendered: 0, nonRendered: 1 });
    exact(built.report);
    decals.update(cam);
    decals.syncValidity();
    expect(built.report.warnings.filter((w) => w.code === 'decal-no-part-parent' && w.instanceId === 'stretched')).toHaveLength(1);
    exact(built.report);
    disposeScene(built.scene);
  });

  it('Luau drainDirty mengirim Face, Color3 dan properti tile runtime', async () => {
    const ctx = await DataModelContext.create(bundle(), 'server', { hostFunctions: {}, onOutput: () => undefined });
    try {
      await ctx.run(`local t = workspace.RightPanel.Tiled
        t.Face = Enum.NormalId.Top
        t.Color3 = Color3.new(1, 0.5, 0)
        t.OffsetStudsV = -2
        t.Rotation = 30
        t.ZIndex = 3`, 'dirty-texture');
      const entry = (await ctx.drainDirty()).find((e) => e.id === 'tiled');
      expect(entry?.changed).toEqual(expect.arrayContaining(['Face', 'Color3', 'OffsetStudsV', 'Rotation', 'ZIndex']));
      expect(entry?.props).toMatchObject({ Face: 'Top', Color3: [1, 0.5, 0], OffsetStudsV: -2, Rotation: 30, ZIndex: 3, StudsPerTileU: 2 });
    } finally { ctx.destroy(); }
  });
});
