import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { GuiNode, GuiWorldOverride } from '../src/luau/DataModel';
import { authoredWorldGuiOptions, billboardStuds, localImagePaths, parseWorldGuiParam, signInLayer, signOpacity, signPaint, signTextureKey, surfaceFace, WorldGui } from '../src/render/worldGui';

const sign = (id = 'sign', distance = 10): GuiNode => ({
  id, className: 'BillboardGui', name: 'Sign', props: {},
  adorneeId: `part-${id}`, adorneePosition: [0, 0, -distance], adorneeSize: [6, 4, 2],
  children: [{ id: `${id}-text`, name: 'Text', className: 'TextLabel', props: { Text: 'Papan nama', TextScaled: true }, children: [] }],
});
const camera = () => new THREE.PerspectiveCamera(90, 800 / 450, 0.1, 1000);
const mesh = (gui: WorldGui, index = 0) => gui.group.children[index] as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
const noOverrides = new Map<string, GuiWorldOverride>();
const noImages = new Map<string, string>();

function fixture() {
  const textureDisposed = vi.fn();
  const close = vi.fn();
  const raster = vi.fn(() => {
    const texture = new THREE.Texture();
    texture.addEventListener('dispose', textureDisposed);
    return { texture, close };
  });
  return { gui: new WorldGui(noImages, 1, raster), raster, close, textureDisposed };
}

describe('World GUI 3D', () => {
  it.each([
    ['Front', [0, 0, -1], [6, 4]], ['Back', [0, 0, 1], [6, 4]],
    ['Left', [-1, 0, 0], [2, 4]], ['Right', [1, 0, 0], [2, 4]],
    ['Top', [0, 1, 0], [6, 2]], ['Bottom', [0, -1, 0], [6, 2]],
  ] as const)('muka %s memiliki dimensi fisik dan normal keluar', (name, normal, dimensions) => {
    const { width, height, offset, rotation } = surfaceFace(name, [6, 4, 2]);
    expect([width, height]).toEqual(dimensions);
    const n = new THREE.Vector3(...normal);
    expect(new THREE.Vector3(0, 0, 1).applyQuaternion(rotation).distanceTo(n)).toBeLessThan(1e-10);
    expect(offset.clone().normalize().distanceTo(n)).toBeLessThan(1e-10);
    expect(offset.length()).toBeCloseTo(new THREE.Vector3(3, 2, 1).dot(n.clone().set(Math.abs(n.x), Math.abs(n.y), Math.abs(n.z))) + 0.002);
  });

  it('SurfaceGui mengikuti rotasi part dan tidak tampil dari belakang', () => {
    const { gui } = fixture();
    const node = sign();
    node.className = 'SurfaceGui';
    node.adorneeRotation = [-1, 0, 0, 0, 1, 0, 0, 0, -1];
    gui.sync([node], noOverrides);
    const cam = camera();
    gui.update(cam, 450);
    expect(mesh(gui).position.z).toBeCloseTo(-8.998);
    expect(mesh(gui).scale.toArray()).toEqual([6, 4, 1]);
    expect(gui.stats().visible).toBe(1);
    cam.position.z = -20;
    cam.lookAt(0, 0, -10);
    gui.update(cam, 450);
    expect(gui.stats().visible).toBe(0);
    gui.dispose();
  });

  it('Billboard UDim2 mencampur skala stud dengan offset piksel pada kedalaman kamera', () => {
    expect(billboardStuds([2, 45, 1, 90], 10, 450, 90).toArray()).toEqual([4, 5, 1]);
    expect(billboardStuds([2, 45, 1, 90], 20, 450, 90).toArray()).toEqual([6, 9, 1]);
  });

  it('membaca offset dunia authored tanpa perubahan snapshot Luau', () => {
    const node = sign();
    const options = authoredWorldGuiOptions([{
      id: node.id, parentId: 'part-sign', className: 'BillboardGui', name: node.name,
      properties: { StudsOffsetWorldSpace: { $type: 'Vector3', value: [1, 2, 0] } },
    }]);
    const gui = new WorldGui(noImages, 1, () => ({ texture: new THREE.Texture() }), options);
    node.props.StudsOffset = { __t: 'Vector3', v: [1, 0, 0] };
    gui.sync([node], noOverrides);
    const cam = camera();
    cam.rotateZ(Math.PI / 2);
    gui.update(cam, 450);
    expect(mesh(gui).position.distanceTo(new THREE.Vector3(1, 3, -10))).toBeLessThan(1e-10);
    expect(mesh(gui).quaternion.angleTo(cam.quaternion)).toBeLessThan(1e-10);
    gui.dispose();
  });

  it('MaxDistance mengatur fade; AlwaysOnTop mengubah depth test, bukan batas jarak', () => {
    expect([signOpacity(1000, 0), signOpacity(75, 100), signOpacity(87.5, 100), signOpacity(100, 100)]).toEqual([1, 1, 0.5, 0]);
    const { gui } = fixture();
    const normal = sign('normal', 7), top = sign('top', 7);
    top.props.AlwaysOnTop = true;
    top.props.MaxDistance = 8;
    gui.sync([normal, top], noOverrides);
    const cam = camera();
    gui.update(cam, 450);
    expect(mesh(gui).material.depthTest).toBe(true);
    expect(mesh(gui, 1).material.depthTest).toBe(false);
    expect(mesh(gui, 1).renderOrder).toBeGreaterThan(mesh(gui).renderOrder);
    expect(mesh(gui, 1).material.opacity).toBe(0.5);
    cam.position.z = 2;
    gui.update(cam, 450);
    expect(mesh(gui, 1).visible).toBe(false);
    gui.dispose();
  });

  it('cache didasarkan pada hasil layout, bukan identitas; raster ulang hanya bila berubah', () => {
    const { gui, raster, close, textureDisposed } = fixture();
    const a = sign('a'), b = sign('b');
    const key = (node: GuiNode, width: number) => signTextureKey(width, 50, signPaint(node, width, 50, noImages));
    expect(key(a, 200)).toEqual(key(b, 200));
    expect(key(a, 200)).not.toEqual(key(a, 201));
    gui.sync([a, b], noOverrides);
    gui.update(camera(), 450);
    gui.sync([a, b], noOverrides);
    expect(raster).toHaveBeenCalledTimes(1);
    expect(mesh(gui).material.map).toBe(mesh(gui, 1).material.map);
    expect(gui.overlapReport(camera(), 800, 450)).toMatchObject({ visible: 2, total: 2, moved: 0, overlaps: [{ a: 'a', b: 'b' }] });
    b.children[0]!.props.TextColor3 = { __t: 'Color3', v: [1, 0, 0] };
    gui.sync([a, b], noOverrides);
    // Raster ditunda sampai terlihat (Dot PR62), bukan saat sync.
    expect(raster).toHaveBeenCalledTimes(1);
    gui.update(camera(), 450);
    expect(raster).toHaveBeenCalledTimes(2);
    gui.sync([b], noOverrides);
    expect(textureDisposed).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    const geometryDisposed = vi.fn(), materialDisposed = vi.fn();
    mesh(gui).geometry.addEventListener('dispose', geometryDisposed);
    mesh(gui).material.addEventListener('dispose', materialDisposed);
    gui.dispose(); gui.dispose();
    expect(geometryDisposed).toHaveBeenCalledTimes(1);
    expect(materialDisposed).toHaveBeenCalledTimes(1);
    expect(textureDisposed).toHaveBeenCalledTimes(2);
    expect(gui.stats()).toEqual({ visible: 0, total: 0, textures: 0, degraded: 0 });
  });

  it('TextDirection ikut paint + cache key sign (slice45)', () => {
    const node = sign();
    // Snapshot lama tanpa prop = Auto.
    expect(signPaint(node, 100, 50, noImages))
      .toMatchObject([{ direction: 'Auto' }]);
    const autoKey = signTextureKey(100, 50,
      signPaint(node, 100, 50, noImages));
    node.children[0]!.props.TextDirection = { __enum: 'RightToLeft' };
    expect(signPaint(node, 100, 50, noImages))
      .toMatchObject([{ direction: 'RightToLeft' }]);
    // Arah berubah = raster ulang (key beda).
    expect(signTextureKey(100, 50, signPaint(node, 100, 50, noImages)))
      .not.toEqual(autoKey);
  });

  it('MaxVisibleGraphemes memotong paint sign grapheme-utuh (slice48)', () => {
    const node = sign();
    const props = node.children[0]!.props;
    // Tanpa batas / -1: teks utuh seperti sebelumnya.
    expect(signPaint(node, 100, 50, noImages))
      .toMatchObject([{ text: 'Papan nama' }]);
    props.MaxVisibleGraphemes = -1;
    expect(signPaint(node, 100, 50, noImages))
      .toMatchObject([{ text: 'Papan nama' }]);
    // Emoji ZWJ satu grapheme: batas 3 = a + keluarga + b.
    props.Text = 'a\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}bc';
    props.MaxVisibleGraphemes = 3;
    expect(signPaint(node, 100, 50, noImages)).toMatchObject([{
      text: 'a\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}b',
    }]);
    // RichText: markup bukan grapheme terlihat.
    props.Text = '<b>halo</b> dunia';
    props.RichText = true;
    props.MaxVisibleGraphemes = 6;
    expect(signPaint(node, 100, 50, noImages))
      .toMatchObject([{ text: 'halo d' }]);
    // 0: tidak ada teks, tidak ada paint teks.
    props.MaxVisibleGraphemes = 0;
    expect(signPaint(node, 100, 50, noImages)).toEqual([]);
    // P3 Dot PR120: cap 4096 code unit tidak membelah
    // grapheme ZWJ yang melintasi batas — dibuang utuh.
    props.RichText = false;
    props.MaxVisibleGraphemes = -1;
    const family = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';
    props.Text = `${'a'.repeat(4093)}${family}b`;
    const painted = signPaint(node, 100, 50, noImages);
    expect(painted).toMatchObject([{ text: 'a'.repeat(4093) }]);
    // ZWJ utuh tepat di dalam batas tetap tampil.
    props.Text = `${'a'.repeat(4096 - family.length)}${family}`;
    expect(signPaint(node, 100, 50, noImages)).toMatchObject([{
      text: `${'a'.repeat(4096 - family.length)}${family}`,
    }]);
  });

  it('fallback tanpa Intl.Segmenter: cluster grapheme utuh '
    + '(ZWJ/flag/combining/CRLF, P3 Dot PR120 R2)', () => {
    const node = sign();
    const props = node.children[0]!.props;
    const intlAny = Intl as unknown as { Segmenter?: unknown };
    const savedSegmenter = intlAny.Segmenter;
    intlAny.Segmenter = undefined;
    try {
      const family = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';
      // Cap 4096 code unit: ZWJ melintasi batas dibuang utuh
      // juga di fallback (bukan terpotong per code point).
      props.MaxVisibleGraphemes = -1;
      props.Text = `${'a'.repeat(4093)}${family}b`;
      expect(signPaint(node, 100, 50, noImages))
        .toMatchObject([{ text: 'a'.repeat(4093) }]);
      props.Text = `${'a'.repeat(4096 - family.length)}${family}`;
      expect(signPaint(node, 100, 50, noImages)).toMatchObject([{
        text: `${'a'.repeat(4096 - family.length)}${family}`,
      }]);
      // MaxVisibleGraphemes fallback menghitung cluster:
      // ZWJ keluarga, flag RI pair, combining mark, skin
      // tone, keycap, dan CRLF masing-masing SATU grapheme.
      const flag = '\u{1F1EE}\u{1F1E9}';
      const accented = 'e\u{301}';
      const thumb = '\u{1F44D}\u{1F3FD}';
      const keycap = '1\u{FE0F}\u{20E3}';
      props.Text = `a${family}${flag}${accented}${thumb}`
        + `${keycap}\r\nz`;
      const cases: Array<[number, string]> = [
        [1, 'a'],
        [2, `a${family}`],
        [3, `a${family}${flag}`],
        [4, `a${family}${flag}${accented}`],
        [5, `a${family}${flag}${accented}${thumb}`],
        [6, `a${family}${flag}${accented}${thumb}${keycap}`],
        // CRLF = 1 grapheme: max 8 mencapai z (bukan berhenti
        // di break); trailing CRLF sendiri ke-trim signPaint.
        [8, `a${family}${flag}${accented}${thumb}${keycap}\r\nz`],
      ];
      for (const [max, text] of cases) {
        props.MaxVisibleGraphemes = max;
        expect(signPaint(node, 100, 50, noImages))
          .toMatchObject([{ text }]);
      }
      // Dua flag berurutan = dua grapheme (RI berpasangan,
      // bukan satu cluster empat RI).
      props.Text = `${flag}${flag}x`;
      props.MaxVisibleGraphemes = 1;
      expect(signPaint(node, 100, 50, noImages))
        .toMatchObject([{ text: flag }]);
      props.MaxVisibleGraphemes = 2;
      expect(signPaint(node, 100, 50, noImages))
        .toMatchObject([{ text: `${flag}${flag}` }]);
    } finally {
      intlAny.Segmenter = savedSegmenter;
    }
  });

  it('hanya menerima ImageLabel dengan aset lokal yang terdaftar', () => {
    const images = localImagePaths([
      { assetId: 'rbxassetid://1', placeholder: false, localPath: 'local/a.png' },
      { assetId: 'rbxassetid://2', placeholder: false, localPath: 'https://example.com/a.png' },
      { assetId: 'rbxassetid://3', placeholder: false, localPath: '//example.com/a.png' },
      { assetId: 'rbxassetid://4', placeholder: true, localPath: 'local/b.png' },
    ]);
    const node = sign();
    node.children[0]!.className = 'ImageLabel';
    node.children[0]!.props.Image = 'rbxassetid://1';
    expect(signPaint(node, 100, 50, images)).toMatchObject([{ image: 'local/a.png' }]);
    for (const id of [2, 3, 4, 5]) {
      node.children[0]!.props.Image = `rbxassetid://${id}`;
      expect(signPaint(node, 100, 50, images)).toEqual([]);
    }
  });

  it('memilih 32 sign terdekat setelah filter layer, frustum dan Enabled', () => {
    const { gui } = fixture();
    const nodes = Array.from({ length: 35 }, (_, i) => sign(`sign-${i}`, 50 - i));
    nodes[34]!.props.Enabled = false;
    nodes[33]!.adorneePosition = [10000, 0, -17];
    gui.sync(nodes, noOverrides);
    const cam = camera();
    gui.update(cam, 450);
    expect(gui.stats()).toEqual({ total: 35, visible: 32, textures: 1, degraded: 0 });
    expect(mesh(gui, 0).visible).toBe(false);
    expect(mesh(gui, 1).visible).toBe(true);
    expect(mesh(gui, 33).visible).toBe(false);
    expect(mesh(gui, 34).visible).toBe(false);
    gui.setLayers({ enabled: true, subtree: new Set(['part-sign-0']), guiAncestors: new Set(['sign-1']) });
    gui.update(cam, 450);
    expect(gui.stats().visible).toBe(2);
    expect(signInLayer(nodes[0]!, { enabled: true, subtree: new Set(['sign-0']) })).toBe(true);
    gui.setLayers({ enabled: false });
    gui.update(cam, 450);
    expect(gui.stats().visible).toBe(0);
    gui.dispose();
  });

  it('capture layer off/target tidak meraster sign terlarang (Dot PR62)', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const raster = vi.fn(() => ({ texture: new THREE.Texture(), ready: pending }));
    const gui = new WorldGui(noImages, 1, raster);
    const a = sign('a'), b = sign('b');
    b.children[0]!.props.Text = 'Sign lain';
    gui.setLayers({ enabled: false });
    gui.sync([a, b], noOverrides);
    await gui.ready(); // tidak menunggu gambar pending sign terlarang
    expect(raster).not.toHaveBeenCalled();
    gui.setLayers({ enabled: true, subtree: new Set(['a']) });
    const readyA = gui.ready();
    expect(raster).toHaveBeenCalledTimes(1); // hanya target a
    let settled = false;
    void readyA.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false); // decode tertunda belum selesai
    release();
    await readyA;
    expect(settled).toBe(true);
    // Ganti target A -> B di warm tab: hanya B yang diraster baru.
    gui.setLayers({ enabled: true, subtree: new Set(['b']) });
    await gui.ready();
    expect(raster).toHaveBeenCalledTimes(2);
    gui.dispose();
  });

  it('raster stalled yang waiter terakhirnya abort diinvalidasi; retry key sama meraster ulang (Dot PR63)', async () => {
    let releaseStale!: () => void;
    const stale = new Promise<void>((resolve) => { releaseStale = resolve; });
    const closes = [vi.fn(), vi.fn()];
    const textures = [new THREE.Texture(), new THREE.Texture()];
    const disposed = vi.fn();
    textures[0]!.addEventListener('dispose', disposed);
    let call = 0;
    const raster = vi.fn(() => {
      const index = call++;
      return { texture: textures[index]!, close: closes[index]!, ready: index === 0 ? stale : Promise.resolve() };
    });
    const gui = new WorldGui(noImages, 1, raster);
    gui.sync([sign()], noOverrides);
    const controller = new AbortController();
    const first = gui.ready(controller.signal);
    const failure = expect(first).rejects.toThrow('Timeout shot capture');
    expect(raster).toHaveBeenCalledTimes(1);
    expect(mesh(gui).material.map).toBe(textures[0]);
    controller.abort(new Error('Timeout shot capture'));
    await failure;
    // Entry stalled tidak diwariskan: ditutup, dibuang, dilepas dari mesh.
    expect(closes[0]).toHaveBeenCalledTimes(1);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(mesh(gui).material.map).toBeNull();
    expect(gui.stats().textures).toBe(0);
    // Retry sign yang sama di warm tab meraster ulang dan berhasil.
    await gui.ready();
    expect(raster).toHaveBeenCalledTimes(2);
    expect(mesh(gui).material.map).toBe(textures[1]);
    expect(gui.stats().textures).toBe(1);
    // Raster lama yang akhirnya selesai tidak repaint/mengganti entry baru.
    releaseStale();
    await Promise.resolve(); await Promise.resolve();
    expect(mesh(gui).material.map).toBe(textures[1]);
    expect(closes[1]).not.toHaveBeenCalled();
    gui.dispose();
  });

  it('entry bersama tidak dibatalkan selama waiter lain masih aktif (Dot PR63)', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const close = vi.fn();
    const raster = vi.fn(() => ({ texture: new THREE.Texture(), close, ready: pending }));
    const gui = new WorldGui(noImages, 1, raster);
    gui.sync([sign('a'), sign('b')], noOverrides); // layout sama, satu key bersama
    const first = new AbortController();
    const readyFirst = gui.ready(first.signal);
    const readySecond = gui.ready(new AbortController().signal);
    const failFirst = expect(readyFirst).rejects.toThrow('shot pertama timeout');
    expect(raster).toHaveBeenCalledTimes(1);
    first.abort(new Error('shot pertama timeout'));
    await failFirst;
    // Shot kedua masih menunggu entry yang sama: jangan batalkan pekerjaannya.
    expect(close).not.toHaveBeenCalled();
    expect(gui.stats().textures).toBe(1);
    expect(mesh(gui).material.map).not.toBeNull();
    release();
    await readySecond;
    expect(raster).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(gui.stats().textures).toBe(1);
    expect(mesh(gui, 1).material.map).toBe(mesh(gui).material.map);
    gui.dispose();
  });

  it('raster yang gagal tidak diwariskan ke retry berikutnya', async () => {
    const close = vi.fn();
    let call = 0;
    const raster = vi.fn(() => ({
      texture: new THREE.Texture(), close,
      ready: call++ === 0 ? Promise.reject(new Error('decode gagal')) : Promise.resolve(),
    }));
    const gui = new WorldGui(noImages, 1, raster);
    gui.sync([sign()], noOverrides);
    await expect(gui.ready()).rejects.toThrow('decode gagal');
    expect(close).toHaveBeenCalledTimes(1);
    expect(gui.stats().textures).toBe(0);
    await gui.ready();
    expect(raster).toHaveBeenCalledTimes(2);
    expect(gui.stats().textures).toBe(1);
    gui.dispose();
  });

  it('entry gagal tanpa waiter dari update diraster ulang oleh ready berikutnya', async () => {
    const close = vi.fn();
    let call = 0;
    const raster = vi.fn(() => ({
      texture: new THREE.Texture(), close,
      ready: call++ === 0 ? Promise.reject(new Error('decode gagal')) : Promise.resolve(),
    }));
    const gui = new WorldGui(noImages, 1, raster);
    gui.sync([sign()], noOverrides);
    gui.update(camera(), 450); // raster dimulai tanpa waiter shot
    await Promise.resolve(); await Promise.resolve();
    await gui.ready(); // tidak mewarisi kegagalan lama
    expect(raster).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(gui.stats().textures).toBe(1);
    gui.dispose();
  });

  // Raster produksi (tanpa injeksi): stub hanya permukaan browser
  // canvas/fetch/decode, logika WorldGui + rasterize asli yang berjalan.
  function productionImageGui(fetchImpl: unknown) {
    const drawImage = vi.fn();
    const ctx = {
      scale: vi.fn(), clearRect: vi.fn(), save: vi.fn(), beginPath: vi.fn(),
      rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn(), drawImage,
      restore: vi.fn(), measureText: () => ({ width: 0 }), fillText: vi.fn(),
      fillStyle: '', font: '', textAlign: '', textBaseline: '', globalAlpha: 1,
    };
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
    });
    vi.stubGlobal('location', { href: 'http://localhost/' });
    vi.stubGlobal('fetch', fetchImpl);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })));
    const node = sign();
    node.children[0]!.className = 'ImageLabel';
    node.children[0]!.props.Image = 'rbxassetid://1';
    const gui = new WorldGui(new Map([['rbxassetid://1', 'local/a.png']]));
    gui.sync([node], noOverrides);
    return { gui, drawImage };
  }

  it('503 sementara: fallback transparan sukses untuk shot ini, ready berikutnya retry (Dot PR63)', async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => (call++ === 0
      ? { ok: false, status: 503, blob: async () => new Blob() }
      : { ok: true, status: 200, blob: async () => new Blob(['png']) }));
    const { gui, drawImage } = productionImageGui(fetchImpl);
    try {
      // Bukan reject: sign tetap tampil transparan, shot tidak gagal.
      await gui.ready();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(drawImage).not.toHaveBeenCalled();
      expect(gui.stats().textures).toBe(1);
      const fallback = mesh(gui).material.map;
      expect(fallback).not.toBeNull();
      // update() per frame tidak menghujani fetch ulang.
      gui.update(camera(), 450);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(gui.stats()).toMatchObject({ visible: 1, degraded: 1 });
      // Ready capture berikutnya retry eksplisit dan kini berhasil.
      await gui.ready();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(mesh(gui).material.map).not.toBe(fallback);
      expect(gui.stats().textures).toBe(1);
      expect(gui.stats()).toMatchObject({ visible: 1, degraded: 0 });
      // Sukses penuh dicache: tidak fetch lagi.
      await gui.ready();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      gui.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('abort raster produksi bukan fallback sukses: entry diinvalidasi dan retry berhasil (Dot PR63)', async () => {
    let call = 0;
    const fetchImpl = vi.fn((_url: unknown, opts: { signal: AbortSignal }) => {
      if (call++ > 0) {
        return Promise.resolve({ ok: true, status: 200, blob: async () => new Blob(['png']) });
      }
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        }, { once: true });
      });
    });
    const { gui, drawImage } = productionImageGui(fetchImpl);
    try {
      const controller = new AbortController();
      const first = gui.ready(controller.signal);
      const failure = expect(first).rejects.toThrow('Timeout shot capture');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      controller.abort(new Error('Timeout shot capture'));
      await failure;
      await Promise.resolve(); await Promise.resolve();
      expect(gui.stats().textures).toBe(0);
      expect(mesh(gui).material.map).toBeNull();
      await gui.ready();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(gui.stats().textures).toBe(1);
    } finally {
      gui.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('fallback DOM hanya diaktifkan oleh parameter eksplisit tunggal', () => {
    for (const query of ['', 'worldGui=3d', 'worldGui=bad', 'worldGui=dom&worldGui=3d']) {
      expect(parseWorldGuiParam(new URLSearchParams(query))).toBe('3d');
    }
    expect(parseWorldGuiParam(new URLSearchParams('worldGui=dom'))).toBe('dom');
  });
});
