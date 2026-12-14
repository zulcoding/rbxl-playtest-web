import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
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
  exporter?: (input: string, out: string) => Promise<void>;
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
    exporter: async (input: string, out: string) => {
      if (!options.exporter) return exporter(input, out);
      buildCount += 1;
      return exporter(input, out);
    },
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
