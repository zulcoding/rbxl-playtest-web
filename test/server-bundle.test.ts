import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBundleServer } from '../tools/server/bundleServer.mjs';
import {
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
  sourceDir: string;
  cacheDir: string;
  builds: () => number;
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
} = {}): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'roplay-server-test-'));
  const sourceDir = join(root, 'games');
  const cacheDir = join(root, 'cache');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, 'Desa.rbxl'), 'v1');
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
    sourceDir,
    cacheDir,
    builds: () => buildCount,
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
    expect((await first.json()).meta.gameName).toBe('Desa-v1');
    expect(h.builds()).toBe(1);

    // Latest kedua dari cache, tanpa exporter lagi; ETag -> 304.
    const second = await fetch(`${h.base}/api/bundles/latest?place=Desa`, {
      headers: { 'if-none-match': etag! },
    });
    expect(second.status).toBe(304);
    expect(h.builds()).toBe(1);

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
});
