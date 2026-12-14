import { describe, expect, it } from 'vitest';
import {
  DEGRADATION_POLICY,
  PARITY_CHECKLIST,
  bundleFingerprint,
  hotReloadVerdict,
  parityProgress,
  parseConsoleCommand,
  summarizeTelemetry,
} from '../src/diagnostics/diagnostics';
import { routeConsoleKey } from '../src/gui/keyboardRouting';
import { hotReloadElapsedMs } from '../src/bundle/serverBundle';
import type { TelemetryEntry } from '../src/luau/DataModel';

/**
 * T12/T13 diagnostik (issue #20): telemetry tergrup (API luar
 * kontrak tercatat), parse konsol Luau, parity progress, dan
 * verdict hot-reload <15s. DOM konsol dibuktikan screenshot.
 */

const entry = (
  context: 'server' | 'client', tier: 2 | 3, api: string,
  detail = '',
): TelemetryEntry => ({ context, tier, api, detail });

describe('T13 missing API telemetry summary', () => {
  it('grup per konteks+tier+api, tier3 dulu, jumlah terbanyak dulu', () => {
    const rows = summarizeTelemetry([
      entry('client', 2, 'ContentProvider:PreloadAsync', 'stub'),
      entry('server', 3, 'TeleportService:Teleport'),
      entry('client', 2, 'ContentProvider:PreloadAsync', 'stub lagi'),
      entry('server', 3, 'MarketplaceService:PromptPurchase'),
      entry('server', 3, 'TeleportService:Teleport'),
      entry('client', 3, 'TeleportService:Teleport'),
    ]);
    expect(rows.map((r) => [r.tier, r.context, r.api, r.count])).toEqual([
      [3, 'server', 'TeleportService:Teleport', 2],
      [3, 'server', 'MarketplaceService:PromptPurchase', 1],
      [3, 'client', 'TeleportService:Teleport', 1],
      [2, 'client', 'ContentProvider:PreloadAsync', 2],
    ]);
    // Detail contoh = entri pertama grup (deterministik).
    expect(rows[3]!.detail).toBe('stub');
  });

  it('kosong -> tidak ada baris', () => {
    expect(summarizeTelemetry([])).toEqual([]);
  });
});

describe('T12 konsol Luau parse', () => {
  it('tanpa awalan = server, c:/client: = client, s: = server', () => {
    expect(parseConsoleCommand('print("a")')).toEqual({
      context: 'server', source: 'print("a")',
    });
    expect(parseConsoleCommand('c: print("b")')).toEqual({
      context: 'client', source: 'print("b")',
    });
    expect(parseConsoleCommand('client:print("b")')?.context).toBe('client');
    expect(parseConsoleCommand('s: print("c")')?.context).toBe('server');
  });

  it('kosong/awalan tanpa isi -> null, titik dua di string aman', () => {
    expect(parseConsoleCommand('   ')).toBeNull();
    expect(parseConsoleCommand('c:  ')).toBeNull();
    expect(parseConsoleCommand('print("a:b")')).toEqual({
      context: 'server', source: 'print("a:b")',
    });
  });
});

describe('T13 parity gate + hot-reload', () => {
  it('progress hanya hitung id checklist valid', () => {
    expect(parityProgress(new Set())).toEqual({
      done: 0, total: PARITY_CHECKLIST.length, complete: false,
    });
    const all = new Set(PARITY_CHECKLIST.map((i) => i.id));
    expect(parityProgress(all).complete).toBe(true);
    expect(parityProgress(new Set(['same-file', 'ngawur'])).done).toBe(1);
  });

  it('verdict hot-reload gate <15s', () => {
    expect(hotReloadVerdict(null)).toContain('belum terukur');
    expect(hotReloadVerdict(3_200)).toContain('3.2s');
    expect(hotReloadVerdict(3_200)).toContain('LULUS');
    expect(hotReloadVerdict(15_000)).toContain('GAGAL');
    expect(hotReloadVerdict(-1)).toContain('belum terukur');
  });

  it('kebijakan degradasi menyebut bentuk tetap + tier tercatat', () => {
    const text = DEGRADATION_POLICY.join(' ');
    expect(text).toContain('Bentuk/siluet/Size objek tidak berubah');
    expect(text).toContain('tidak pernah diam');
  });
});

describe('fix loop1 Dot PR#36', () => {
  it('P2-03 parity fingerprint dari konten lokal, bukan gameName', async () => {
    const base = {
      schemaVersion: 1,
      meta: { gameName: 'Desa', exportedAt: 'x' },
      instances: [{ id: 'a', className: 'Part' }],
      scripts: [],
    };
    // Urutan key beda, konten sama -> fingerprint sama.
    const reordered = {
      scripts: [],
      instances: [{ className: 'Part', id: 'a' }],
      meta: { exportedAt: 'x', gameName: 'Desa' },
      schemaVersion: 1,
    };
    // gameName sama, konten beda -> fingerprint beda (checklist
    // parity bundle lama tidak boleh terbawa ke konten baru).
    const changed = {
      ...base,
      instances: [{ id: 'a', className: 'Part' }, { id: 'b', className: 'Part' }],
    };
    const fp = await bundleFingerprint(base);
    expect(fp).toMatch(/^[a-f0-9]{64}$/);
    expect(await bundleFingerprint(reordered)).toBe(fp);
    expect(await bundleFingerprint(changed)).not.toBe(fp);
  });

  it('P2-02 routing keyboard konsol: F2/Escape + ketik tidak ke game', () => {
    // F2 membuka dari body dan menutup dari input konsol yang
    // sedang fokus; dua-duanya melepas tombol aktif game.
    expect(routeConsoleKey({ code: 'F2', consoleOpen: false, formTarget: false }))
      .toEqual({ route: 'toggle-console', releaseActiveKeys: true });
    expect(routeConsoleKey({ code: 'F2', consoleOpen: true, formTarget: true }))
      .toEqual({ route: 'toggle-console', releaseActiveKeys: true });
    expect(routeConsoleKey({ code: 'Escape', consoleOpen: true, formTarget: true }))
      .toEqual({ route: 'close-console', releaseActiveKeys: true });
    // Escape saat konsol tutup tetap input game (UserInputService).
    expect(routeConsoleKey({ code: 'Escape', consoleOpen: false, formTarget: false }))
      .toEqual({ route: 'game', releaseActiveKeys: false });
    // Mengetik WASD/Space/E di konsol tidak menggerakkan avatar,
    // lompat, atau memicu prompt.
    for (const code of ['KeyW', 'KeyA', 'Space', 'KeyE']) {
      expect(routeConsoleKey({ code, consoleOpen: true, formTarget: true }).route)
        .toBe('console');
    }
    // Form lain (HUD) juga bukan input game; body biasa = game.
    expect(routeConsoleKey({ code: 'KeyW', consoleOpen: false, formTarget: true }).route)
      .toBe('console');
    expect(routeConsoleKey({ code: 'KeyW', consoleOpen: false, formTarget: false }).route)
      .toBe('game');
    // F2 ditahan: repeat tidak toggle buka-tutup berosilasi.
    expect(routeConsoleKey({
      code: 'F2', consoleOpen: true, formTarget: true, repeat: true,
    }).route).toBe('console');
    expect(routeConsoleKey({
      code: 'F2', consoleOpen: false, formTarget: false, repeat: true,
    }).route).toBe('console');
  });

  it('P2-01 hot-reload dihitung dari source-change server, bukan SSE tiba', () => {
    // Jam server 5s di depan client. Source berubah t=100_000
    // (jam server), exporter lambat 12s, SSE diterima client
    // t=107_100 (jam client), player siap t=108_000.
    const record = {
      place: 'Desa',
      bundleId: 'abc',
      sourceChangedAt: 100_000,
      serverNow: 112_000,
      receivedAt: 107_100,
    };
    // Pipeline penuh: 12s exporter + 0,9s reload = 12,9s.
    expect(hotReloadElapsedMs(record, {
      place: 'Desa', bundleId: 'abc', now: 108_000,
    })).toBe(12_900);
    // Record basi untuk place/bundle lain tidak diklaim.
    expect(hotReloadElapsedMs(record, {
      place: 'Kebun', bundleId: 'abc', now: 108_000,
    })).toBeNull();
    expect(hotReloadElapsedMs(record, {
      place: 'Desa', bundleId: 'lain', now: 108_000,
    })).toBeNull();
    // Tanpa timestamp source-change tidak ada klaim edit->ready.
    expect(hotReloadElapsedMs(
      { ...record, sourceChangedAt: null },
      { place: 'Desa', bundleId: 'abc', now: 108_000 },
    )).toBeNull();
  });
});
