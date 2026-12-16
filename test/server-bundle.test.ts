import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync,
  utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBundleServer } from '../tools/server/bundleServer.mjs';
import {
  fetchBundleById,
  fetchLatestBundle,
  subscribeBundleEvents,
} from '../src/bundle/serverBundle';

/**
 * Issue #25: bundle server — exporter pra-run, cache hash/ETag,
 * single-flight, sandbox traversal, auth token, SSE hot-reload,
 * timeout + batas ukuran, latest lama utuh saat build gagal.
 * Exporter palsu menulis bundle dari isi source supaya perubahan
 * file terlihat sebagai hash baru tanpa Lune di CI.
 */

interface Harness {
  base: string;
  root: string;
  sourceDir: string;
  cacheDir: string;
  builds: () => number;
  /** Matikan server saja, cache/source tetap (simulasi restart). */
  stop: () => Promise<void>;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

function bundleJson(gameName: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    meta: { gameName, exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'test' },
    instances: [],
    scripts: [],
    assets: [],
    warnings: [],
  });
}

async function start(options: {
  token?: string;
  maxBundleBytes?: number;
  exporter?: (
    input: string, out: string,
    opts?: { exporterSnapshotPath: string | null },
  ) => Promise<void>;
  exporterVersion?: string;
  exporterPath?: string;
  lunePath?: string;
  defaultExporter?: boolean;
  exporterSnapshotDir?: string;
  watch?: boolean;
  /** Root lama untuk simulasi restart dengan cache yang sama. */
  root?: string;
} = {}): Promise<Harness> {
  const root = options.root
    ?? mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
  const sourceDir = join(root, 'games');
  const cacheDir = join(root, 'cache');
  mkdirSync(sourceDir, { recursive: true });
  if (!existsSync(join(sourceDir, 'Desa.rbxl'))) {
    writeFileSync(join(sourceDir, 'Desa.rbxl'), 'v1');
  }
  let buildCount = 0;
  const exporter = options.exporter ?? (async (input: string, out: string) => {
    buildCount += 1;
    const source = new TextDecoder().decode(readFileSync(input));
    writeFileSync(out, bundleJson(`Desa-${source}`));
  });
  const app = createBundleServer({
    sourceDir,
    cacheDir,
    token: options.token ?? null,
    ...(options.maxBundleBytes ? { maxBundleBytes: options.maxBundleBytes } : {}),
    watchDebounceMs: 20,
    ...(options.exporterVersion
      ? { exporterVersion: options.exporterVersion } : {}),
    ...(options.exporterPath
      ? { exporterPath: options.exporterPath } : {}),
    ...(options.lunePath ? { lunePath: options.lunePath } : {}),
    ...(options.exporterSnapshotDir
      ? { exporterSnapshotDir: options.exporterSnapshotDir } : {}),
    ...(options.defaultExporter ? {} : {
      exporter: async (
        input: string, out: string,
        opts?: { exporterSnapshotPath: string | null },
      ) => {
        if (!options.exporter) return exporter(input, out, opts);
        buildCount += 1;
        return exporter(input, out, opts);
      },
    }),
  });
  const address = await app.listen(0, '127.0.0.1', {
    watchSource: options.watch ?? false,
  });
  const harness: Harness = {
    base: `http://127.0.0.1:${address.port}`,
    root,
    sourceDir,
    cacheDir,
    builds: () => buildCount,
    stop: () => app.close(),
    close: async () => {
      await app.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.close();
});

describe('bundle server (issue #25)', () => {
  it('health publik, latest build pra-run + ETag 304 + by-id immutable', async () => {
    const h = await start();
    const health = await (await fetch(`${h.base}/api/health`)).json();
    expect(health.ok).toBe(true);
    expect(health.places).toEqual(['Desa']);

    const first = await fetch(`${h.base}/api/bundles/latest?place=Desa`);
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    const bundleId = first.headers.get('x-bundle-id');
    expect(etag).toBe(`"${bundleId}"`);
    // Client beda origin harus bisa MEMBACA kedua header ini.
    const expose = first.headers.get('access-control-expose-headers') ?? '';
    expect(expose).toContain('x-bundle-id');
    expect(expose).toContain('etag');
    expect((await first.json()).meta.gameName).toBe('Desa-v1');
    expect(h.builds()).toBe(1);

    // Latest kedua dari cache, tanpa exporter lagi; ETag -> 304.
    const second = await fetch(`${h.base}/api/bundles/latest?place=Desa`, {
      headers: { 'if-none-match': etag! },
    });
    expect(second.status).toBe(304);
    expect(second.headers.get('x-bundle-id')).toBe(bundleId);
    expect(
      second.headers.get('access-control-expose-headers') ?? '',
    ).toContain('x-bundle-id');
    expect(h.builds()).toBe(1);

    const preflight = await fetch(`${h.base}/api/bundles/latest?place=Desa`, {
      method: 'OPTIONS',
    });
    expect(preflight.status).toBe(204);
    expect(
      preflight.headers.get('access-control-expose-headers') ?? '',
    ).toContain('etag');

    const byId = await fetch(
      `${h.base}/api/bundles/${bundleId}?place=Desa`,
    );
    expect(byId.status).toBe(200);
    expect(byId.headers.get('cache-control')).toContain('immutable');
    const badId = await fetch(
      `${h.base}/api/bundles/${'0'.repeat(64)}?place=Desa`,
    );
    expect(badId.status).toBe(404);
  });

  it('client fetchLatestBundle membaca bundleId + etag', async () => {
    const h = await start();
    const result = await fetchLatestBundle(h.base, 'Desa');
    expect(result.bundle.meta.gameName).toBe('Desa-v1');
    expect(result.bundleId).toMatch(/^[a-f0-9]{64}$/);
    expect(result.etag).toBe(`"${result.bundleId}"`);
  });

  it('client fetchBundleById: pin sesi Studio fetch by-id, bukan latest', async () => {
    const h = await start();
    const latest = await fetchLatestBundle(h.base, 'Desa');
    const pinned = await fetchBundleById(h.base, 'Desa', latest.bundleId!);
    expect(pinned.bundleId).toBe(latest.bundleId);
    expect(pinned.bundle.meta.gameName).toBe('Desa-v1');
    // ID bukan SHA-256 ditolak sebelum request.
    await expect(fetchBundleById(h.base, 'Desa', 'latest'))
      .rejects.toThrow('tidak valid');
    // Respons bundleId beda dari pin ditolak: fingerprint
    // state edit tidak boleh diam-diam pindah bundle.
    const lyingFetch = (async () => new Response(
      JSON.stringify(latest.bundle),
      { headers: { 'x-bundle-id': 'b'.repeat(64) } },
    )) as typeof fetch;
    await expect(fetchBundleById(
      h.base, 'Desa', latest.bundleId!, null, lyingFetch))
      .rejects.toThrow('mengembalikan bundleId');
  });

  it('pin ganda: bundleId sama dua revisi source, meta immutable', async () => {
    // Exporter menghasilkan bundle IDENTIK walau source berubah
    // (edit di luar allowlist): bundleId sama, SHA source beda.
    const h = await start({
      exporter: async (_input: string, out: string) => {
        writeFileSync(out, bundleJson('Desa-sama'));
      },
    });
    const first = await fetchLatestBundle(h.base, 'Desa');
    const shaA = first.sourceSha256!;
    expect(shaA).toMatch(/^[a-f0-9]{64}$/);
    writeFileSync(join(h.sourceDir, 'Desa.rbxl'), 'v2-luar-allowlist');
    const trigger = await fetch(`${h.base}/api/build/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ place: 'Desa' }),
    });
    expect(trigger.status).toBe(200);
    const second = await fetchLatestBundle(h.base, 'Desa');
    expect(second.bundleId).toBe(first.bundleId);
    const shaB = second.sourceSha256!;
    expect(shaB).not.toBe(shaA);
    // Sesi lama terpaku (bundleId, shaA) tetap menerima shaA,
    // bukan tertimpa meta revisi B.
    const pinnedA = await fetchBundleById(
      h.base, 'Desa', first.bundleId!, null, fetch, shaA);
    expect(pinnedA.sourceSha256).toBe(shaA);
    const pinnedB = await fetchBundleById(
      h.base, 'Desa', first.bundleId!, null, fetch, shaB);
    expect(pinnedB.sourceSha256).toBe(shaB);
    // Tanpa pin SHA ambigu: server tidak menebak SHA.
    const unpinned = await fetchBundleById(
      h.base, 'Desa', first.bundleId!);
    expect(unpinned.sourceSha256).toBeNull();
    // Pin SHA tak dikenal untuk bundleId ini ditolak 409.
    await expect(fetchBundleById(
      h.base, 'Desa', first.bundleId!, null, fetch, 'c'.repeat(64)))
      .rejects.toThrow('409');
  });

  it('auth token: API 401 tanpa token, lolos dengan Bearer', async () => {
    const h = await start({ token: 'rahasia-internal' });
    expect((await fetch(`${h.base}/api/health`)).status).toBe(200);
    expect(
      (await fetch(`${h.base}/api/bundles/latest?place=Desa`)).status,
    ).toBe(401);
    expect(
      (await fetch(`${h.base}/api/bundles/latest?place=Desa`, {
        headers: { authorization: 'Bearer salah' },
      })).status,
    ).toBe(401);
    const ok = await fetchLatestBundle(h.base, 'Desa', 'rahasia-internal');
    expect(ok.bundle.meta.gameName).toBe('Desa-v1');
  });

  it('trigger single-flight: build bersamaan satu exporter', async () => {
    const h = await start({
      exporter: async (input, out) => {
        await new Promise((r) => setTimeout(r, 80));
        writeFileSync(out, bundleJson('Desa-lambat'));
      },
    });
    const trigger = () => fetch(`${h.base}/api/build/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ place: 'Desa' }),
    }).then((r) => r.json());
    const [a, b, c] = await Promise.all([trigger(), trigger(), trigger()]);
    expect(h.builds()).toBe(1);
    expect(a.bundleId).toBe(b.bundleId);
    expect(b.bundleId).toBe(c.bundleId);
  });

  it('sandbox: traversal dan place tak dikenal ditolak', async () => {
    const h = await start();
    for (const place of ['../Desa', '..%2FDesa', '/etc/passwd', 'TidakAda']) {
      const res = await fetch(
        `${h.base}/api/bundles/latest?place=${encodeURIComponent(place)}`,
      );
      expect([400, 403, 404]).toContain(res.status);
    }
    expect(h.builds()).toBe(0);
  });

  it('build gagal: latest lama tetap dilayani', async () => {
    let fail = false;
    const h = await start({
      exporter: async (input, out) => {
        if (fail) throw new Error('lune meledak');
        writeFileSync(out, bundleJson('Desa-bagus'));
      },
    });
    const first = await fetchLatestBundle(h.base, 'Desa');
    fail = true;
    const trigger = await fetch(`${h.base}/api/build/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ place: 'Desa' }),
    });
    expect(trigger.status).toBe(502);
    const still = await fetchLatestBundle(h.base, 'Desa');
    expect(still.bundleId).toBe(first.bundleId);
  });

  it('bundle melebihi batas ukuran ditolak 413', async () => {
    const h = await start({
      maxBundleBytes: 10,
      exporter: async (_input, out) => {
        writeFileSync(out, bundleJson('Desa-besar'));
      },
    });
    const res = await fetch(`${h.base}/api/bundles/latest?place=Desa`);
    expect(res.status).toBe(413);
  });

  it('watcher: source berubah -> rebuild -> SSE bundle baru', async () => {
    const h = await start({ watch: true });
    const first = await fetchLatestBundle(h.base, 'Desa');

    const events: string[] = [];
    const controller = new AbortController();
    const stream = await fetch(`${h.base}/api/events?place=Desa`, {
      signal: controller.signal,
    });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    const reading = (async () => {
      let buffer = '';
      while (!buffer.includes('event: bundle')) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
      events.push(buffer);
    })();

    writeFileSync(join(h.sourceDir, 'Desa.rbxl'), 'v2');
    await Promise.race([
      reading,
      new Promise((_, reject) => setTimeout(
        () => reject(new Error('SSE bundle tidak datang')), 5000,
      )),
    ]);
    controller.abort();
    expect(events[0]).toContain('event: hello');
    expect(events[0]).toContain('event: bundle');

    const second = await fetchLatestBundle(h.base, 'Desa');
    expect(second.bundle.meta.gameName).toBe('Desa-v2');
    expect(second.bundleId).not.toBe(first.bundleId);
  });

  it('watcher exporter lambat: SSE membawa timestamp source-change + place + bundleId', async () => {
    const h = await start({
      watch: true,
      exporter: async (input, out) => {
        const source = new TextDecoder().decode(readFileSync(input));
        // Pipeline lambat: waktu exporter harus ikut terukur
        // hot-reload, bukan hilang karena timestamp baru dicatat
        // saat SSE tiba di client (P2-01 Dot PR#36).
        await new Promise((r) => setTimeout(r, 900));
        writeFileSync(out, bundleJson(`Desa-${source}`));
      },
    });
    const first = await fetchLatestBundle(h.base, 'Desa');

    const controller = new AbortController();
    const stream = await fetch(`${h.base}/api/events?place=Desa`, {
      signal: controller.signal,
    });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const bundleEvent = (async () => {
      while (!buffer.includes('event: bundle')) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
      const frame = buffer.split('\n\n')
        .find((f) => f.includes('event: bundle'))!;
      return JSON.parse(frame.split('\ndata: ')[1]!);
    })();

    const editedAt = Date.now();
    writeFileSync(join(h.sourceDir, 'Desa.rbxl'), 'v2');
    const event = await Promise.race([
      bundleEvent,
      new Promise((_, reject) => setTimeout(
        () => reject(new Error('SSE bundle tidak datang')), 8000,
      )),
    ]) as {
      place: string; bundleId: string;
      sourceChangedAt: number; serverNow: number;
    };
    const receivedAt = Date.now();
    controller.abort();

    const latest = await fetchLatestBundle(h.base, 'Desa');
    expect(latest.bundle.meta.gameName).toBe('Desa-v2');
    expect(event.place).toBe('Desa');
    expect(event.bundleId).toBe(latest.bundleId);
    expect(event.bundleId).not.toBe(first.bundleId);
    // Timestamp dari saat watcher melihat perubahan source,
    // sebelum debounce + exporter 900ms.
    expect(event.sourceChangedAt).toBeGreaterThanOrEqual(editedAt - 50);
    expect(event.sourceChangedAt).toBeLessThan(editedAt + 500);
    expect(receivedAt - event.sourceChangedAt).toBeGreaterThanOrEqual(850);
    expect(event.serverNow).toBeGreaterThanOrEqual(event.sourceChangedAt + 850);
  });

  it('watcher: source berubah saat build aktif -> build susulan ekspor versi baru', async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => { releaseFirst = r; });
    let calls = 0;
    const h = await start({
      watch: true,
      exporter: async (input, out) => {
        calls += 1;
        // Exporter membaca source saat mulai; perubahan sesudahnya
        // tidak ikut bundle yang sedang dibangun.
        const source = new TextDecoder().decode(readFileSync(input));
        if (calls === 1) await gate;
        writeFileSync(out, bundleJson(`Desa-${source}`));
      },
    });
    const waitFor = async (cond: () => boolean, label: string) => {
      const deadline = Date.now() + 5000;
      while (!cond()) {
        if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    // SSE dipasang sebelum build pertama selesai supaya event
    // bundle susulan ikut tertangkap.
    const controller = new AbortController();
    const stream = await fetch(`${h.base}/api/events?place=Desa`, {
      signal: controller.signal,
    });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
    })().catch(() => {});

    writeFileSync(join(h.sourceDir, 'Desa.rbxl'), 'v2');
    await waitFor(() => h.builds() === 1, 'build pertama mulai');
    // Source berubah lagi selagi exporter pertama masih jalan.
    writeFileSync(join(h.sourceDir, 'Desa.rbxl'), 'v3');
    await new Promise((r) => setTimeout(r, 200));
    releaseFirst();

    // Tanpa edit ketiga, latest harus sampai v3 lewat build susulan.
    let latest = await fetchLatestBundle(h.base, 'Desa');
    const deadline = Date.now() + 5000;
    while (latest.bundle.meta.gameName !== 'Desa-v3'
      && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
      latest = await fetchLatestBundle(h.base, 'Desa');
    }
    expect(latest.bundle.meta.gameName).toBe('Desa-v3');
    expect(h.builds()).toBe(2);
    await waitFor(
      () => sseBuffer.split('event: bundle').length - 1 >= 2,
      'SSE bundle susulan',
    );
    expect(sseBuffer).toContain(latest.bundleId!);
    controller.abort();
    await reading;
  });

  it('restart: source berubah saat server mati -> rebuild; bundle hilang -> rebuild', async () => {
    const first = await start();
    const v1 = await fetchLatestBundle(first.base, 'Desa');
    expect(v1.bundle.meta.gameName).toBe('Desa-v1');
    await first.stop();

    // Source berubah selagi server mati: watcher tidak melihat,
    // cache lama tidak boleh dilayani sebagai latest.
    writeFileSync(join(first.sourceDir, 'Desa.rbxl'), 'v2');
    const second = await start({ root: first.root });
    const v2 = await fetchLatestBundle(second.base, 'Desa');
    expect(v2.bundle.meta.gameName).toBe('Desa-v2');
    expect(v2.bundleId).not.toBe(v1.bundleId);
    expect(second.builds()).toBe(1);
    await second.stop();

    // Restart tanpa perubahan: cache sah, exporter tidak jalan.
    const third = await start({ root: first.root });
    const cached = await fetchLatestBundle(third.base, 'Desa');
    expect(cached.bundleId).toBe(v2.bundleId);
    expect(third.builds()).toBe(0);
    await third.stop();

    // File bundle hilang tapi latest.json tertinggal: rebuild,
    // bukan 404.
    rmSync(join(first.cacheDir, 'Desa', `${v2.bundleId}.json`), {
      recursive: true, force: true,
    });
    const fourth = await start({ root: first.root });
    const rebuilt = await fetchLatestBundle(fourth.base, 'Desa');
    expect(rebuilt.bundle.meta.gameName).toBe('Desa-v2');
    expect(rebuilt.bundleId).toBe(v2.bundleId);
    expect(fourth.builds()).toBe(1);
  });

  it('rename ke cache gagal: error, latest lama utuh; identik tetap dedupe', async () => {
    const h = await start();
    const v1 = await fetchLatestBundle(h.base, 'Desa');
    // Dest bundle v2 ditempati direktori: rename file ke sana
    // gagal dan isinya bukan bundle yang sesuai.
    const v2Id = createHash('sha256')
      .update(new TextEncoder().encode(bundleJson('Desa-v2')))
      .digest('hex');
    mkdirSync(join(h.cacheDir, 'Desa', `${v2Id}.json`), { recursive: true });
    writeFileSync(join(h.sourceDir, 'Desa.rbxl'), 'v2');
    const trigger = await fetch(`${h.base}/api/build/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ place: 'Desa' }),
    });
    expect(trigger.status).toBe(502);
    expect((await trigger.json()).error).toBe('bundle-store-failed');
    // Pointer latest tidak bergerak ke bundle yang gagal disimpan.
    const meta = JSON.parse(new TextDecoder().decode(readFileSync(
      join(h.cacheDir, 'Desa', 'latest.json'),
    )));
    expect(meta.bundleId).toBe(v1.bundleId);
    const still = await fetchLatestBundle(h.base, 'Desa');
    expect(still.bundleId).toBe(v1.bundleId);

    // Penghalang dibuang: build v2 lolos, build identik berikutnya
    // tetap sukses dengan ID sama (dedupe/overwrite hash sama).
    rmSync(join(h.cacheDir, 'Desa', `${v2Id}.json`), {
      recursive: true, force: true,
    });
    const retry = await fetch(`${h.base}/api/build/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ place: 'Desa' }),
    });
    expect(retry.status).toBe(200);
    expect((await retry.json()).bundleId).toBe(v2Id);
    const again = await fetch(`${h.base}/api/build/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ place: 'Desa' }),
    });
    expect(again.status).toBe(200);
    expect((await again.json()).bundleId).toBe(v2Id);
  });

  it('subscribeBundleEvents meneruskan event bundle', async () => {
    const listeners = new Map<string, (e: unknown) => void>();
    class FakeEventSource {
      constructor(public url: string) {}
      addEventListener(name: string, fn: (e: unknown) => void) {
        listeners.set(name, fn);
      }
      close() {}
    }
    const seen: unknown[] = [];
    const close = subscribeBundleEvents(
      'http://127.0.0.1:9', 'Desa', 'tok',
      (e) => seen.push(e),
      FakeEventSource as never,
    );
    listeners.get('bundle')!({
      data: JSON.stringify({ place: 'Desa', bundleId: 'abc' }),
    });
    expect(seen).toEqual([{ place: 'Desa', bundleId: 'abc' }]);
    close();
  });

  it('subscribeBundleEvents: hello beda ID reload, sama/null tidak, tanpa berulang', async () => {
    const listeners = new Map<string, (e: unknown) => void>();
    class FakeEventSource {
      constructor(public url: string) {}
      addEventListener(name: string, fn: (e: unknown) => void) {
        listeners.set(name, fn);
      }
      close() {}
    }
    const emit = (name: string, bundleId: string | null) => {
      listeners.get(name)!({
        data: JSON.stringify({ place: 'Desa', bundleId }),
      });
    };
    const seen: unknown[] = [];
    const close = subscribeBundleEvents(
      'http://127.0.0.1:9', 'Desa', 'tok',
      (e) => seen.push(e),
      FakeEventSource as never,
      'aaa',
    );
    // Versi sama dengan yang ter-fetch: diam. Belum ada bundle: diam.
    emit('hello', 'aaa');
    emit('hello', null);
    expect(seen).toEqual([]);
    // B terbit sebelum SSE tersambung: hello B harus memicu reload.
    emit('hello', 'bbb');
    expect(seen).toEqual([{ place: 'Desa', bundleId: 'bbb' }]);
    // Sambung ulang / event bundle yang sama tidak reload berulang.
    emit('hello', 'bbb');
    emit('bundle', 'bbb');
    expect(seen).toHaveLength(1);
    // Versi berikutnya tetap diteruskan, sekali saja.
    emit('bundle', 'ccc');
    emit('bundle', 'ccc');
    expect(seen).toEqual([
      { place: 'Desa', bundleId: 'bbb' },
      { place: 'Desa', bundleId: 'ccc' },
    ]);
    close();

    // Tanpa ID ter-fetch yang diketahui, hello tidak memicu reload
    // (menghindari loop reload bila header bundleId absen).
    const seenNoCurrent: unknown[] = [];
    const close2 = subscribeBundleEvents(
      'http://127.0.0.1:9', 'Desa', null,
      (e) => seenNoCurrent.push(e),
      FakeEventSource as never,
      null,
    );
    emit('hello', 'bbb');
    expect(seenNoCurrent).toEqual([]);
    close2();
  });
});

describe('bundle cache invalidasi exporter (issue #71)', () => {
  const skyBundle = (gameName: string, skyboxFt?: string) => JSON.stringify({
    schemaVersion: 1,
    meta: { gameName, exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'test' },
    instances: skyboxFt ? [{
      id: 'game/lighting/sky', className: 'Sky', name: 'Sky',
      parentId: 'game/lighting', properties: { SkyboxFt: skyboxFt },
    }] : [],
    scripts: [], assets: [], warnings: [],
  });
  const sha = (text: string) => createHash('sha256')
    .update(new TextEncoder().encode(text)).digest('hex');

  it('cache lama tanpa fingerprint exporter: rebuild walau source sama', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const sourceDir = join(root, 'games');
    const cachePlace = join(root, 'cache', 'Desa');
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(cachePlace, { recursive: true });
    writeFileSync(join(sourceDir, 'Desa.rbxl'), 'v1');
    // Cache ala exporter lama: Sky tanpa SkyboxFt, meta tanpa
    // versi/fingerprint exporter, fingerprint source cocok.
    const oldBundle = skyBundle('Desa-v1');
    const oldId = sha(oldBundle);
    writeFileSync(join(cachePlace, `${oldId}.json`), oldBundle);
    writeFileSync(join(cachePlace, 'latest.json'), JSON.stringify({
      place: 'Desa', bundleId: oldId, etag: `"${oldId}"`,
      sourceFingerprint: sha('v1'), bytes: oldBundle.length,
      gameName: 'Desa-v1', instances: 0, scripts: 0,
      builtAt: '1970-01-01T00:00:00Z', sourceChangedAt: null,
    }));
    const h = await start({
      root,
      exporter: async (_input, out) => {
        writeFileSync(out, skyBundle('Desa-v1', 'rbxassetid://sky-ft'));
      },
    });
    const res = await fetch(`${h.base}/api/bundles/latest?place=Desa`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(h.builds()).toBe(1);
    expect(body).toContain('SkyboxFt');
    const meta = JSON.parse(new TextDecoder().decode(readFileSync(
      join(h.cacheDir, 'Desa', 'latest.json'))));
    expect(meta.exporterFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(meta.exporterVersion).toBe('test');
    // Request berikutnya: cache baru sah, exporter tidak jalan lagi.
    const again = await fetch(`${h.base}/api/bundles/latest?place=Desa`);
    expect(again.status).toBe(200);
    expect(h.builds()).toBe(1);
  });

  it('upgrade exporterVersion source sama: rebuild sekali, pin lama tetap dilayani', async () => {
    const first = await start({
      exporterVersion: 'exp-1',
      exporter: async (_input, out) => {
        writeFileSync(out, skyBundle('Desa-exp1'));
      },
    });
    const v1 = await fetchLatestBundle(first.base, 'Desa');
    expect(first.builds()).toBe(1);
    await first.stop();

    // Exporter upgrade, source tidak berubah: bundle lama
    // tidak boleh terus dilayani sebagai latest.
    const second = await start({
      root: first.root,
      exporterVersion: 'exp-2',
      exporter: async (_input, out) => {
        writeFileSync(out, skyBundle('Desa-exp2', 'rbxassetid://sky-ft'));
      },
    });
    const v2 = await fetchLatestBundle(second.base, 'Desa');
    expect(second.builds()).toBe(1);
    expect(v2.bundle.meta.gameName).toBe('Desa-exp2');
    expect(v2.bundleId).not.toBe(v1.bundleId);
    // Sesi Studio terpaku bundle lama (pin bundleId+source,
    // jalur save-back) tetap bisa membaca revisi asalnya.
    const pinned = await fetch(
      `${second.base}/api/bundles/${v1.bundleId}`
      + `?place=Desa&source=${sha('v1')}`);
    expect(pinned.status).toBe(200);
    expect((await pinned.json()).meta.gameName).toBe('Desa-exp1');
    await second.stop();

    // Restart exporter sama: cache sah, nol rebuild.
    const third = await start({
      root: first.root,
      exporterVersion: 'exp-2',
      exporter: async (_input, out) => {
        writeFileSync(out, skyBundle('Desa-exp2', 'rbxassetid://sky-ft'));
      },
    });
    const cached = await fetchLatestBundle(third.base, 'Desa');
    expect(cached.bundleId).toBe(v2.bundleId);
    expect(third.builds()).toBe(0);
  });

  it('isi export.luau berubah: fingerprint berubah walau versi sama', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const exporterPath = join(root, 'export.luau');
    writeFileSync(exporterPath, '-- exporter v1\n');
    const first = await start({
      root, exporterPath, exporterVersion: 'exp-1',
      exporter: async (_input, out) => {
        writeFileSync(out, skyBundle('Desa-a'));
      },
    });
    await fetchLatestBundle(first.base, 'Desa');
    expect(first.builds()).toBe(1);
    await first.stop();

    // Allowlist exporter berubah (isi file), versi string sama.
    writeFileSync(exporterPath, '-- exporter v2 allowlist Sky\n');
    const second = await start({
      root, exporterPath, exporterVersion: 'exp-1',
      exporter: async (_input, out) => {
        writeFileSync(out, skyBundle('Desa-b', 'rbxassetid://sky-ft'));
      },
    });
    const v2 = await fetchLatestBundle(second.base, 'Desa');
    expect(second.builds()).toBe(1);
    expect(v2.bundle.meta.gameName).toBe('Desa-b');
  });
});

describe('bundle cache fingerprint Lune + race (Sol review #71)', () => {
  const skyBundle = (gameName: string) => JSON.stringify({
    schemaVersion: 1,
    meta: { gameName, exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'test' },
    instances: [], scripts: [], assets: [], warnings: [],
  });

  it('lune non-executable di PATH awal dilewati; isi biner executable di-hash', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const bin1 = join(root, 'bin1');
    const bin2 = join(root, 'bin2');
    mkdirSync(bin1, { recursive: true });
    mkdirSync(bin2, { recursive: true });
    // File lune non-executable lebih awal di PATH: spawn
    // melewatinya, fingerprint harus mengukur bin2.
    writeFileSync(join(bin1, 'lune'), 'bukan-executable');
    chmodSync(join(bin1, 'lune'), 0o644);
    writeFileSync(join(bin2, 'lune'), 'lune-AAAA');
    chmodSync(join(bin2, 'lune'), 0o755);
    const when = new Date('2026-01-01T00:00:00Z');
    utimesSync(join(bin2, 'lune'), when, when);
    const statA = statSync(join(bin2, 'lune'));
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin1}:${bin2}`;
    try {
      const first = await start({
        root, lunePath: 'lune',
        exporter: async (_input, out) => {
          writeFileSync(out, skyBundle('Desa-lune-a'));
        },
      });
      await fetchLatestBundle(first.base, 'Desa');
      expect(first.builds()).toBe(1);
      await first.stop();
      // Upgrade biner executable: ukuran + mtime sama persis,
      // isi beda. Hash isi wajib mendeteksi.
      writeFileSync(join(bin2, 'lune'), 'lune-BBBB');
      chmodSync(join(bin2, 'lune'), 0o755);
      utimesSync(join(bin2, 'lune'), when, when);
      const statB = statSync(join(bin2, 'lune'));
      expect(statB.size).toBe(statA.size);
      expect(statB.mtimeMs).toBe(statA.mtimeMs);
      const second = await start({
        root, lunePath: 'lune',
        exporter: async (_input, out) => {
          writeFileSync(out, skyBundle('Desa-lune-b'));
        },
      });
      const v2 = await fetchLatestBundle(second.base, 'Desa');
      expect(second.builds()).toBe(1);
      expect(v2.bundle.meta.gameName).toBe('Desa-lune-b');
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it('exporter berubah di tengah build: snapshot immutable yang jalan', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const exporterPath = join(root, 'export.luau');
    writeFileSync(exporterPath, '-- exporter A\n');
    const h = await start({
      root, exporterPath,
      exporter: async (_input, out, opts) => {
        // Deploy B di tengah build: artefak yang dijalankan
        // adalah snapshot A, bukan file yang baru berubah.
        writeFileSync(exporterPath, '-- exporter B\n');
        const snapshot = new TextDecoder().decode(readFileSync(
          (opts as { exporterSnapshotPath: string })
            .exporterSnapshotPath));
        writeFileSync(out, skyBundle(
          snapshot.includes('exporter A')
            ? 'Desa-dari-A' : 'Desa-dari-B'));
        // Rollback ke A sebelum validasi latest berikutnya:
        // output A + fingerprint A konsisten, tanpa rebuild.
        writeFileSync(exporterPath, '-- exporter A\n');
      },
    });
    const first = await fetchLatestBundle(h.base, 'Desa');
    expect(first.bundle.meta.gameName).toBe('Desa-dari-A');
    const second = await fetchLatestBundle(h.base, 'Desa');
    expect(second.bundleId).toBe(first.bundleId);
    expect(h.builds()).toBe(1);
  });

  it('dua latest paralel sesudah upgrade exporter: satu build, respons konsisten', async () => {
    const first = await start({
      exporterVersion: 'exp-1',
      exporter: async (_input, out) => {
        writeFileSync(out, skyBundle('Desa-par1'));
      },
    });
    await fetchLatestBundle(first.base, 'Desa');
    await first.stop();
    const second = await start({
      root: first.root, exporterVersion: 'exp-2',
      exporter: async (_input, out) => {
        await new Promise((r) => setTimeout(r, 50));
        writeFileSync(out, skyBundle('Desa-par2'));
      },
    });
    const [a, b] = await Promise.all([
      fetchLatestBundle(second.base, 'Desa'),
      fetchLatestBundle(second.base, 'Desa'),
    ]);
    expect(second.builds()).toBe(1);
    expect(a.bundleId).toBe(b.bundleId);
    expect(a.bundle.meta.gameName).toBe('Desa-par2');
  });
});

describe('bundle cache PATH segmen kosong (Sol loop2 #71)', () => {
  it('PATH=:/opt/bin mengukur ./lune dari direktori kerja', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const bin2 = join(root, 'bin2');
    mkdirSync(bin2, { recursive: true });
    writeFileSync(join(root, 'lune'), 'lune-AAAA');
    chmodSync(join(root, 'lune'), 0o755);
    writeFileSync(join(bin2, 'lune'), 'lune-XXXX');
    chmodSync(join(bin2, 'lune'), 0o755);
    const oldPath = process.env.PATH;
    const oldCwd = process.cwd();
    process.env.PATH = `:${bin2}`;
    process.chdir(root);
    try {
      const skyBundle = (gameName: string) => JSON.stringify({
        schemaVersion: 1,
        meta: { gameName, exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'test' },
        instances: [], scripts: [], assets: [], warnings: [],
      });
      const first = await start({
        root, lunePath: 'lune',
        exporter: async (_input, out) => {
          writeFileSync(out, skyBundle('Desa-cwd-a'));
        },
      });
      await fetchLatestBundle(first.base, 'Desa');
      expect(first.builds()).toBe(1);
      await first.stop();
      // Upgrade ./lune (yang dipilih spawn): rebuild wajib.
      writeFileSync(join(root, 'lune'), 'lune-BBBB');
      chmodSync(join(root, 'lune'), 0o755);
      const second = await start({
        root, lunePath: 'lune',
        exporter: async (_input, out) => {
          writeFileSync(out, skyBundle('Desa-cwd-b'));
        },
      });
      const v2 = await fetchLatestBundle(second.base, 'Desa');
      expect(second.builds()).toBe(1);
      expect(v2.bundle.meta.gameName).toBe('Desa-cwd-b');
    } finally {
      process.env.PATH = oldPath;
      process.chdir(oldCwd);
    }
  });
});

describe('exporter default snapshot Lune (Sol loop3 #71)', () => {
  const stubLune = (gameName: string) => [
    '#!/bin/sh',
    `cat > "$5" <<'JSON'`,
    JSON.stringify({
      schemaVersion: 1,
      meta: { gameName, exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
      instances: [], scripts: [], assets: [], warnings: [],
    }),
    'JSON',
    '',
  ].join('\n');

  it('symlink relatif Lune: snapshot copy tetap spawn biner yang benar', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    mkdirSync(join(root, 'bin'), { recursive: true });
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'lune'), stubLune('Desa-symlink'));
    chmodSync(join(root, 'lib', 'lune'), 0o755);
    symlinkSync('../lib/lune', join(root, 'bin', 'lune'));
    const h = await start({
      root, defaultExporter: true,
      lunePath: join(root, 'bin', 'lune'),
    });
    const bundle = await fetchLatestBundle(h.base, 'Desa');
    expect(bundle.bundle.meta.gameName).toBe('Desa-symlink');
  });

  it.skipIf(existsSync('/usr/bin/lune') || existsSync('/bin/lune'))(
    'PATH unset tanpa Lune bawaan: build gagal, bukan spawn command hidup',
    async () => {
      const oldPath = process.env.PATH;
      delete process.env.PATH;
      try {
        const h = await start({ defaultExporter: true, lunePath: 'lune' });
        const res = await fetch(`${h.base}/api/bundles/latest?place=Desa`);
        expect(res.status).toBe(502);
        expect((await res.json()).error).toBe('exporter-snapshot-failed');
      } finally {
        process.env.PATH = oldPath;
      }
    });
});

describe('snapshot exporter tmp privat + file hilang (Sol loop4 #71)', () => {
  it('export.luau hilang + exporter default: 502 sebelum spawn Lune', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const marker = join(root, 'lune-ran');
    writeFileSync(join(root, 'lune'), [
      '#!/bin/sh', `touch "${marker}"`, '',
    ].join('\n'));
    chmodSync(join(root, 'lune'), 0o755);
    const h = await start({
      root, defaultExporter: true,
      lunePath: join(root, 'lune'),
      exporterPath: join(root, 'tidak-ada.luau'),
    });
    const res = await fetch(`${h.base}/api/bundles/latest?place=Desa`);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('exporter-snapshot-failed');
    expect(existsSync(marker)).toBe(false);
  });

  it('snapshot tidak tinggal di direktori cache (noexec-safe)', async () => {
    let snapshotPath: string | null = null;
    const h = await start({
      exporter: async (_input, out, opts) => {
        snapshotPath = opts?.exporterSnapshotPath ?? null;
        writeFileSync(out, JSON.stringify({
          schemaVersion: 1,
          meta: { gameName: 'Desa', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'test' },
          instances: [], scripts: [], assets: [], warnings: [],
        }));
      },
    });
    await fetchLatestBundle(h.base, 'Desa');
    expect(snapshotPath).not.toBeNull();
    expect(snapshotPath!.startsWith(h.cacheDir)).toBe(false);
  });
});

describe('exporter dua file + snapshot dir konfigurable (Sol loop5 #71)', () => {
  it('require relatif helper ikut snapshot+fingerprint; helper berubah rebuild', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const exporterDir = join(root, 'exporter');
    const snapshotBase = join(root, 'snapshots');
    mkdirSync(exporterDir, { recursive: true });
    mkdirSync(snapshotBase, { recursive: true });
    writeFileSync(join(exporterDir, 'export.luau'),
      'local helper = require("./helper")\nreturn helper\n');
    writeFileSync(join(exporterDir, 'helper.luau'), '-- marker-A\n');
    // Stub Lune membaca helper di sebelah snapshot script.
    writeFileSync(join(root, 'lune'), [
      '#!/bin/sh',
      'helper="$(dirname "$2")/helper.luau"',
      'if grep -q marker-A "$helper"; then name=Desa-helper-A; else name=Desa-helper-B; fi',
      `cat > "$5" <<JSON`,
      '{"schemaVersion":1,"meta":{"gameName":"$name","exportedAt":"1970-01-01T00:00:00Z","exporterVersion":"stub"},"instances":[],"scripts":[],"assets":[],"warnings":[]}',
      'JSON',
      '',
    ].join('\n'));
    chmodSync(join(root, 'lune'), 0o755);
    const startDefault = () => start({
      root, defaultExporter: true,
      lunePath: join(root, 'lune'),
      exporterPath: join(exporterDir, 'export.luau'),
      exporterSnapshotDir: snapshotBase,
    });
    const first = await startDefault();
    const v1 = await fetchLatestBundle(first.base, 'Desa');
    expect(v1.bundle.meta.gameName).toBe('Desa-helper-A');
    await first.stop();
    // Helper berubah, entrypoint+source sama: cache invalid.
    writeFileSync(join(exporterDir, 'helper.luau'), '-- marker-B\n');
    const second = await startDefault();
    const v2 = await fetchLatestBundle(second.base, 'Desa');
    expect(v2.bundle.meta.gameName).toBe('Desa-helper-B');
    expect(v2.bundleId).not.toBe(v1.bundleId);
  });
});

describe('scanner require + wrapper Lune (Sol loop6 #71)', () => {
  it('require ("./helper") dikenali, require di komentar diabaikan', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const exporterDir = join(root, 'exporter');
    mkdirSync(exporterDir, { recursive: true });
    writeFileSync(join(exporterDir, 'export.luau'), [
      '-- require("./old-helper") sudah tidak dipakai',
      '--[[ require("./block-helper") ]]',
      'local helper = require ("./helper")',
      'return helper',
      '',
    ].join('\n'));
    writeFileSync(join(exporterDir, 'helper.luau'), '-- marker-A\n');
    writeFileSync(join(root, 'lune'), [
      '#!/bin/sh',
      'helper="$(dirname "$2")/helper.luau"',
      'grep -q marker-A "$helper" || exit 3',
      `cat > "$5" <<'JSON'`,
      JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Desa-helper', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
        instances: [], scripts: [], assets: [], warnings: [],
      }),
      'JSON', '',
    ].join('\n'));
    chmodSync(join(root, 'lune'), 0o755);
    const h = await start({
      root, defaultExporter: true,
      lunePath: join(root, 'lune'),
      exporterPath: join(exporterDir, 'export.luau'),
    });
    const bundle = await fetchLatestBundle(h.base, 'Desa');
    expect(bundle.bundle.meta.gameName).toBe('Desa-helper');
  });

  it('wrapper Lune + lune-real pendamping ikut snapshot', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'lune'), [
      '#!/bin/sh',
      'exec "$(dirname "$0")/lune-real" "$@"',
      '',
    ].join('\n'));
    chmodSync(join(bin, 'lune'), 0o755);
    writeFileSync(join(bin, 'lune-real'), [
      '#!/bin/sh',
      `cat > "$5" <<'JSON'`,
      JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Desa-wrapper', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
        instances: [], scripts: [], assets: [], warnings: [],
      }),
      'JSON', '',
    ].join('\n'));
    chmodSync(join(bin, 'lune-real'), 0o755);
    const h = await start({
      root, defaultExporter: true, lunePath: join(bin, 'lune'),
    });
    const bundle = await fetchLatestBundle(h.base, 'Desa');
    expect(bundle.bundle.meta.gameName).toBe('Desa-wrapper');
  });
});

describe('tokenizer require + wrapper cache self-invalidasi (Sol loop7)', () => {
  it('string require bukan dependensi; komentar blok berlevel diabaikan', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const exporterDir = join(root, 'exporter');
    mkdirSync(exporterDir, { recursive: true });
    writeFileSync(join(exporterDir, 'export.luau'), [
      '--[=[ require("./block-helper") ]=]',
      `local example = 'require("./retired")'`,
      'local helper = require ("./helper")',
      'return helper',
      '',
    ].join('\n'));
    writeFileSync(join(exporterDir, 'helper.luau'), '-- marker-A\n');
    writeFileSync(join(root, 'lune'), [
      '#!/bin/sh',
      `cat > "$5" <<'JSON'`,
      JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Desa-token', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
        instances: [], scripts: [], assets: [], warnings: [],
      }),
      'JSON', '',
    ].join('\n'));
    chmodSync(join(root, 'lune'), 0o755);
    const h = await start({
      root, defaultExporter: true,
      lunePath: join(root, 'lune'),
      exporterPath: join(exporterDir, 'export.luau'),
    });
    const bundle = await fetchLatestBundle(h.base, 'Desa');
    expect(bundle.bundle.meta.gameName).toBe('Desa-token');
  });

  it('cache di bawah direktori wrapper tidak menginvalidasi dirinya', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const counterDir = mkdtempSync(join(tmpdir(), 'roplay-counter-'));
    const counter = join(counterDir, 'count');
    writeFileSync(counter, '');
    // Wrapper di root harness: cache (root/cache) dan source
    // (root/games) berada di bawah direktori wrapper.
    writeFileSync(join(root, 'lune'), [
      '#!/bin/sh',
      'exec "$(dirname "$0")/lune-real" "$@"',
      '',
    ].join('\n'));
    chmodSync(join(root, 'lune'), 0o755);
    const luneReal = (marker: string) => [
      '#!/bin/sh',
      `echo x >> "${counter}"`,
      `cat > "$5" <<'JSON'`,
      JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: `Desa-${marker}`, exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
        instances: [], scripts: [], assets: [], warnings: [],
      }),
      'JSON', '',
    ].join('\n');
    writeFileSync(join(root, 'lune-real'), luneReal('A'));
    chmodSync(join(root, 'lune-real'), 0o755);
    const h = await start({
      root, defaultExporter: true, lunePath: join(root, 'lune'),
    });
    const builds = () => new TextDecoder()
      .decode(readFileSync(counter)).split('\n').filter(Boolean).length;
    const first = await fetchLatestBundle(h.base, 'Desa');
    expect(first.bundle.meta.gameName).toBe('Desa-A');
    const second = await fetchLatestBundle(h.base, 'Desa');
    expect(second.bundleId).toBe(first.bundleId);
    expect(builds()).toBe(1);
    writeFileSync(join(root, 'lune-real'), luneReal('B'));
    chmodSync(join(root, 'lune-real'), 0o755);
    const third = await fetchLatestBundle(h.base, 'Desa');
    expect(third.bundle.meta.gameName).toBe('Desa-B');
    expect(builds()).toBe(2);
    rmSync(counterDir, { recursive: true, force: true });
  });
});

describe('method require + wrapper di sourceDir (Sol loop8)', () => {
  it('hooks.require bukan dependensi; wrapper di sourceDir tetap snapshot', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const exporterDir = join(root, 'exporter');
    mkdirSync(exporterDir, { recursive: true });
    writeFileSync(join(exporterDir, 'export.luau'), [
      'local hooks = {}',
      'hooks.require("./retired")',
      'local helper = require("./helper")',
      'return helper',
      '',
    ].join('\n'));
    writeFileSync(join(exporterDir, 'helper.luau'), '-- marker-A\n');
    // Wrapper + lune-real tinggal di sourceDir (root/games).
    const games = join(root, 'games');
    mkdirSync(games, { recursive: true });
    writeFileSync(join(games, 'lune'), [
      '#!/bin/sh', 'exec "$(dirname "$0")/lune-real" "$@"', '',
    ].join('\n'));
    chmodSync(join(games, 'lune'), 0o755);
    writeFileSync(join(games, 'lune-real'), [
      '#!/bin/sh',
      'helper="$(dirname "$2")/helper.luau"',
      'grep -q marker-A "$helper" || exit 3',
      `cat > "$5" <<'JSON'`,
      JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Desa-method', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
        instances: [], scripts: [], assets: [], warnings: [],
      }),
      'JSON', '',
    ].join('\n'));
    chmodSync(join(games, 'lune-real'), 0o755);
    const h = await start({
      root, defaultExporter: true,
      lunePath: join(games, 'lune'),
      exporterPath: join(exporterDir, 'export.luau'),
    });
    const first = await fetchLatestBundle(h.base, 'Desa');
    expect(first.bundle.meta.gameName).toBe('Desa-method');
    const second = await fetchLatestBundle(h.base, 'Desa');
    expect(second.bundleId).toBe(first.bundleId);
  });
});

describe('snapshot di bawah wrapper + operator concat (Sol loop9)', () => {
  it('snapshot-dir di bawah wrapper tidak menginvalidasi cache sendiri', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const counterDir = mkdtempSync(join(tmpdir(), 'roplay-counter-'));
    const counter = join(counterDir, 'count');
    writeFileSync(counter, '');
    writeFileSync(join(root, 'lune'), [
      '#!/bin/sh', 'exec "$(dirname "$0")/lune-real" "$@"', '',
    ].join('\n'));
    chmodSync(join(root, 'lune'), 0o755);
    writeFileSync(join(root, 'lune-real'), [
      '#!/bin/sh',
      `echo x >> "${counter}"`,
      `cat > "$5" <<'JSON'`,
      JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Desa-snap', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
        instances: [], scripts: [], assets: [], warnings: [],
      }),
      'JSON', '',
    ].join('\n'));
    chmodSync(join(root, 'lune-real'), 0o755);
    const snapshotBase = join(root, 'snapshots');
    mkdirSync(snapshotBase, { recursive: true });
    const h = await start({
      root, defaultExporter: true, lunePath: join(root, 'lune'),
      exporterSnapshotDir: snapshotBase,
    });
    const builds = () => new TextDecoder()
      .decode(readFileSync(counter)).split('\n').filter(Boolean).length;
    const first = await fetchLatestBundle(h.base, 'Desa');
    const second = await fetchLatestBundle(h.base, 'Desa');
    expect(second.bundleId).toBe(first.bundleId);
    expect(builds()).toBe(1);
    rmSync(counterDir, { recursive: true, force: true });
  });

  it('"prefix" .. require("./helper") tetap dependensi nyata', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const exporterDir = join(root, 'exporter');
    mkdirSync(exporterDir, { recursive: true });
    writeFileSync(join(exporterDir, 'export.luau'), [
      'local label = "prefix" .. require("./helper")',
      'return label',
      '',
    ].join('\n'));
    writeFileSync(join(exporterDir, 'helper.luau'), '-- marker-A\n');
    writeFileSync(join(root, 'lune'), [
      '#!/bin/sh',
      'grep -q marker-A "$(dirname "$2")/helper.luau" || exit 3',
      `cat > "$5" <<'JSON'`,
      JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Desa-concat', exportedAt: '1970-01-01T00:00:00Z', exporterVersion: 'stub' },
        instances: [], scripts: [], assets: [], warnings: [],
      }),
      'JSON', '',
    ].join('\n'));
    chmodSync(join(root, 'lune'), 0o755);
    const h = await start({
      root, defaultExporter: true,
      lunePath: join(root, 'lune'),
      exporterPath: join(exporterDir, 'export.luau'),
    });
    const bundle = await fetchLatestBundle(h.base, 'Desa');
    expect(bundle.bundle.meta.gameName).toBe('Desa-concat');
  });
});

describe('snapshot source immutable (Dot PR74 P2)', () => {
  it('source hidup berubah sesudah boundary: ekspor + digest sepakat', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
    const games = join(root, 'games');
    mkdirSync(games, { recursive: true });
    const livePath = join(games, 'Desa.rbxl');
    writeFileSync(livePath, 'v1');
    const sha = (text: string) => createHash('sha256')
      .update(text).digest('hex');
    let mode: 'aba' | 'to-v3' | 'plain' = 'aba';
    let inputPath = '';
    const h = await start({
      root,
      exporter: async (input, out, opts) => {
        inputPath = input;
        // Exporter hanya menerima snapshot immutable dengan
        // basename asli, bukan path source hidup.
        expect(input).not.toBe(livePath);
        expect(input.endsWith(join('source', 'Desa.rbxl'))).toBe(true);
        expect(
          (opts as { sourceSnapshotPath?: string } | undefined)
            ?.sourceSnapshotPath,
        ).toBe(input);
        if (mode === 'aba') {
          // A->B sesudah boundary, sebelum exporter membaca;
          // rollback B->A sesudah membaca. Bundle lama: B
          // tercatat fingerprint A dan lolos validasi latest.
          writeFileSync(livePath, 'v2');
          const source = new TextDecoder().decode(readFileSync(input));
          writeFileSync(livePath, 'v1');
          writeFileSync(out, bundleJson(`Desa-${source}`));
          return;
        }
        if (mode === 'to-v3') {
          writeFileSync(livePath, 'v3');
        }
        const source = new TextDecoder().decode(readFileSync(input));
        writeFileSync(out, bundleJson(`Desa-${source}`));
      },
    });

    const first = await fetchLatestBundle(h.base, 'Desa');
    expect(first.bundle.meta.gameName).toBe('Desa-v1');
    expect(first.sourceSha256).toBe(sha('v1'));
    // Snapshot dibersihkan sesudah build.
    expect(existsSync(inputPath)).toBe(false);
    const second = await fetchLatestBundle(h.base, 'Desa');
    expect(second.bundleId).toBe(first.bundleId);
    expect(second.sourceSha256).toBe(sha('v1'));
    expect(h.builds()).toBe(1);

    // Trigger mengembalikan meta build langsung (tanpa loop
    // validasi latest): live pindah v2->v3 di tengah build,
    // yang diekspor + fingerprint harus sama-sama v2.
    writeFileSync(livePath, 'v2');
    mode = 'to-v3';
    const trigger = await fetch(`${h.base}/api/build/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ place: 'Desa' }),
    });
    expect(trigger.status).toBe(200);
    const meta = await trigger.json();
    expect(meta.sourceFingerprint).toBe(sha('v2'));
    // Latest berikutnya melihat live v3 != meta v2: rebuild
    // dan kini ekspor + digest sama-sama v3.
    mode = 'plain';
    const third = await fetchLatestBundle(h.base, 'Desa');
    expect(third.bundle.meta.gameName).toBe('Desa-v3');
    expect(third.sourceSha256).toBe(sha('v3'));
    expect(h.builds()).toBe(3);
  });
});
