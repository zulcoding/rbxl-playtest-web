import type { TelemetryEntry } from '../luau/DataModel';

/**
 * T12/T13 diagnostik (issue #20): ringkasan Missing API Telemetry,
 * kebijakan degradasi, checklist parity Studio PC, dan verdict
 * hot-reload. Murni/deterministik supaya bisa dites tanpa DOM;
 * konsol DOM-nya di src/gui/DiagnosticsConsole.ts.
 *
 * Kebijakan degradasi (aturan Rizky): kualitas boleh turun
 * (shadow/resolusi/material/LOD/snapshot HUD), bentuk/siluet
 * objek dan hasil quest tidak boleh berubah. API di luar kontrak
 * tidak pernah diam: tier2 = stub/mock lokal tercatat, tier3 =
 * di luar scope, error jelas di Luau + tercatat di sini.
 */

export interface TelemetrySummaryRow {
  context: string;
  tier: 2 | 3;
  api: string;
  count: number;
  /** Detail contoh pertama (deterministik: entri pertama grup). */
  detail: string;
}

/** Grup telemetry per konteks+tier+api, urut tier3 dulu lalu
 *  jumlah terbanyak lalu nama api (stabil untuk screenshot). */
export function summarizeTelemetry(
  entries: readonly TelemetryEntry[],
): TelemetrySummaryRow[] {
  const groups = new Map<string, TelemetrySummaryRow>();
  for (const entry of entries) {
    const key = `${entry.context}|${entry.tier}|${entry.api}`;
    const row = groups.get(key);
    if (row) row.count += 1;
    else {
      groups.set(key, {
        context: entry.context,
        tier: entry.tier,
        api: entry.api,
        count: 1,
        detail: entry.detail,
      });
    }
  }
  return [...groups.values()].sort((a, b) =>
    b.tier - a.tier ||
    b.count - a.count ||
    a.api.localeCompare(b.api) ||
    a.context.localeCompare(b.context));
}

export const DEGRADATION_POLICY: readonly string[] = [
  'Kualitas boleh degradasi: shadow, resolusi, material, LOD jauh, snapshot HUD 4x/detik.',
  'Bentuk/siluet/Size objek tidak berubah; culling hanya part kecil jauh.',
  'Physics sama Roblox: WalkSpeed 16, Gravity 196.2, JumpHeight 7.2, tangga/slope.',
  'Tier2 API = stub/mock lokal tercatat; tier3 = error jelas, tidak pernah diam.',
  'Script error terisolasi per-script; script lain dan DataModel tetap jalan.',
];

export interface ParityItem {
  id: string;
  label: string;
}

/** Checklist parity Studio PC (gate akhir, file .rbxl identik).
 *  Rincian + cara cek: docs/parity-gate.md. */
export const PARITY_CHECKLIST: readonly ParityItem[] = [
  { id: 'same-file', label: 'File .rbxl/.rbxlx identik (hash sama) di RoPlay dan Studio PC' },
  { id: 'spawn', label: 'Spawn di titik sama, grounded, tidak tembus lantai' },
  { id: 'walk-jump', label: 'Jalan/lompat/tangga/slope terasa sama (WalkSpeed/gravity/jump)' },
  { id: 'quest', label: 'Quest utama selesai tanpa ubah script (prompt -> state berubah)' },
  { id: 'hud', label: 'HUD/title/tombol terbaca dan bisa diklik, tidak saling tutup' },
  { id: 'npc', label: 'NPC/prompt bergerak dan terpicu di spot yang sama' },
  { id: 'telemetry', label: 'Telemetry tier3 kosong atau semua tercatat sebagai gap disengaja' },
  { id: 'screenshot', label: 'Screenshot spot sama (spawn/warung/jembatan) dibandingkan' },
];

export function parityProgress(checked: ReadonlySet<string>): {
  done: number;
  total: number;
  complete: boolean;
} {
  const valid = new Set(PARITY_CHECKLIST.map((item) => item.id));
  let done = 0;
  for (const id of checked) if (valid.has(id)) done += 1;
  return {
    done,
    total: PARITY_CHECKLIST.length,
    complete: done === PARITY_CHECKLIST.length,
  };
}

/** Gate issue #20: edit -> reload < 15 detik. */
export const HOT_RELOAD_BUDGET_MS = 15_000;

export function hotReloadVerdict(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) {
    return 'hot-reload: belum terukur (edit file source saat ?place= aktif)';
  }
  const seconds = (ms / 1000).toFixed(1);
  return ms < HOT_RELOAD_BUDGET_MS
    ? `hot-reload: ${seconds}s (gate <15s LULUS)`
    : `hot-reload: ${seconds}s (gate <15s GAGAL)`;
}

/** JSON kanonis: key objek terurut rekursif, array apa adanya. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

/**
 * Fingerprint konten bundle lokal (fix loop1 Dot PR#36 P2-03):
 * SHA-256 JSON kanonis seluruh bundle. Dipakai sebagai kunci
 * checklist parity untuk bundle ?bundle=/default yang tidak
 * punya bundleId server — gameName saja tidak cukup, konten
 * berubah dengan nama sama harus mulai checklist baru.
 */
export async function bundleFingerprint(bundle: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(bundle));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface ConsoleCommand {
  context: 'server' | 'client';
  source: string;
}

/**
 * Parse perintah konsol Luau: awalan `s:`/`server:` atau
 * `c:`/`client:` memilih konteks, tanpa awalan = server.
 * Kosong -> null (tidak menjalankan apa pun).
 */
export function parseConsoleCommand(raw: string): ConsoleCommand | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(s|server|c|client)\s*:\s*([\s\S]*)$/i.exec(trimmed);
  if (match) {
    const source = match[2]!.trim();
    if (!source) return null;
    const tag = match[1]!.toLowerCase();
    return {
      context: tag === 'c' || tag === 'client' ? 'client' : 'server',
      source,
    };
  }
  return { context: 'server', source: trimmed };
}
