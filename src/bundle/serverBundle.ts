import type { PlaytestBundle } from './validateBundle';

/**
 * Client bundle server RoPlay (issue #25): player fetch bundle
 * siap-main terbaru dari server (exporter Lune sudah jalan di
 * server sebelum player main), lalu dengarkan SSE — file source
 * berubah di server -> bundle baru -> halaman reload dengan
 * bundle baru. Reload penuh disengaja: state quest mulai bersih,
 * sama seperti menekan Play ulang di Studio.
 */

export interface ServerBundleResult {
  bundle: PlaytestBundle;
  bundleId: string | null;
  etag: string | null;
  /** SHA-256 file source asal bundle (optimistic concurrency save-back). */
  sourceSha256: string | null;
}

export interface BundleEvent {
  place: string;
  bundleId: string | null;
  /**
   * Epoch ms (jam server) saat watcher pertama melihat source
   * berubah — awal pipeline hot-reload, sebelum debounce +
   * exporter. Null untuk build trigger/latest biasa.
   */
  sourceChangedAt?: number | null;
  /** Epoch ms jam server saat event dikirim (koreksi beda jam). */
  serverNow?: number | null;
}

/** Catatan reload yang disimpan sebelum location.reload(). */
export interface HotReloadRecord {
  place: string;
  bundleId: string;
  sourceChangedAt: number | null;
  serverNow: number | null;
  /** Epoch ms jam client saat SSE diterima. */
  receivedAt: number;
}

/**
 * Elapsed edit->player-siap dari record hot-reload (fix loop1
 * Dot PR#36 P2-01): dihitung dari source-change di server,
 * jadi debounce + exporter lambat ikut terukur — bukan dari
 * SSE tiba di client. Beda jam server/client dikoreksi lewat
 * serverNow vs receivedAt. Record untuk place/bundle lain atau
 * tanpa timestamp source-change tidak diklaim (null).
 */
export function hotReloadElapsedMs(
  record: HotReloadRecord,
  current: { place: string; bundleId: string; now: number },
): number | null {
  if (record.place !== current.place
    || record.bundleId !== current.bundleId
    || typeof record.sourceChangedAt !== 'number'
    || !Number.isFinite(record.sourceChangedAt)) {
    return null;
  }
  const clockOffset = typeof record.serverNow === 'number'
    && Number.isFinite(record.serverNow)
    ? record.serverNow - record.receivedAt
    : 0;
  const elapsed = current.now - (record.sourceChangedAt - clockOffset);
  return elapsed >= 0 ? elapsed : null;
}

function apiUrl(base: string, path: string, place: string): string {
  const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
  url.searchParams.set('place', place);
  return url.toString();
}

async function fetchBundlePath(
  base: string,
  place: string,
  path: string,
  token?: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<ServerBundleResult> {
  const response = await fetchFn(apiUrl(base, path, place), {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    cache: 'no-cache',
  });
  if (!response.ok) {
    let detail = '';
    try {
      const body = (await response.json()) as { message?: string };
      detail = body.message ?? '';
    } catch { /* body bukan JSON */ }
    throw new Error(
      `bundle server ${response.status} untuk place ${place}${detail ? `: ${detail}` : ''}`,
    );
  }
  return {
    bundle: (await response.json()) as PlaytestBundle,
    bundleId: response.headers.get('x-bundle-id'),
    etag: response.headers.get('etag'),
    sourceSha256: response.headers.get('x-source-sha256'),
  };
}

export function fetchLatestBundle(
  base: string,
  place: string,
  token?: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<ServerBundleResult> {
  return fetchBundlePath(base, place, 'api/bundles/latest', token, fetchFn);
}

/**
 * Fetch bundle per hash (immutable di server): sesi Studio
 * memaku bundleId sumbernya (fix Dot PR#37 loop3) supaya
 * reload Play/Stop tidak pindah ke latest yang terbit selama
 * Edit. ID bukan SHA-256 ditolak sebelum request; respons
 * dengan bundleId beda dari yang diminta juga ditolak —
 * fingerprint state edit tidak boleh diam-diam berubah.
 */
export async function fetchBundleById(
  base: string,
  place: string,
  bundleId: string,
  token?: string | null,
  fetchFn: typeof fetch = fetch,
  sourceSha256?: string | null,
): Promise<ServerBundleResult> {
  if (!/^[a-f0-9]{64}$/.test(bundleId)) {
    throw new Error(`bundleId tidak valid: "${bundleId}" bukan SHA-256`);
  }
  if (sourceSha256 && !/^[a-f0-9]{64}$/.test(sourceSha256)) {
    throw new Error(
      `sourceSha tidak valid: "${sourceSha256}" bukan SHA-256`);
  }
  // Pin ganda (fix Dot PR#40 loop2): SHA source ikut dikirim,
  // server memilih meta revisi persis itu — bundleId sama dari
  // revisi source lain tidak boleh mengganti asal sesi.
  const path = sourceSha256
    ? `api/bundles/${bundleId}?source=${sourceSha256}`
    : `api/bundles/${bundleId}`;
  const result = await fetchBundlePath(base, place, path, token, fetchFn);
  if (result.bundleId !== bundleId) {
    throw new Error(
      `bundle server mengembalikan bundleId ${result.bundleId ?? '(kosong)'} `
      + `untuk pin ${bundleId}; sesi Studio dibatalkan supaya `
      + 'state edit tidak menempel ke bundle lain');
  }
  if (sourceSha256 && result.sourceSha256 !== sourceSha256) {
    throw new Error(
      `bundle server mengembalikan sourceSha `
      + `${result.sourceSha256 ?? '(kosong)'} untuk pin source `
      + `${sourceSha256}; sesi Studio dibatalkan supaya save-back `
      + 'tidak menimpa revisi source lain');
  }
  return result;
}

/**
 * Subscribe SSE hot-reload. EventSource tidak bisa kirim header,
 * jadi token (bila ada) lewat query — server internal saja.
 * Mengembalikan fungsi tutup.
 *
 * `currentBundleId` = ID bundle yang sedang dimainkan (hasil
 * fetchLatestBundle). Event `hello` saat (sambung ulang) SSE
 * membawa ID latest server: bila beda dari yang dimainkan, versi
 * baru terbit sebelum SSE tersambung — diteruskan ke onBundle
 * supaya client reload, tidak tertinggal di versi lama. ID sama
 * atau null diam saja, dan ID yang sama tidak pernah diteruskan
 * dua kali (sambung ulang tidak reload berulang).
 */
export function subscribeBundleEvents(
  base: string,
  place: string,
  token: string | null | undefined,
  onBundle: (event: BundleEvent) => void,
  EventSourceCtor: typeof EventSource = EventSource,
  currentBundleId?: string | null,
): () => void {
  const url = new URL(apiUrl(base, 'api/events', place));
  if (token) url.searchParams.set('token', token);
  const source = new EventSourceCtor(url.toString());
  let lastNotified: string | null = null;
  // Hello adalah snapshot awal koneksi; bundle event yang sudah
  // tiba di koneksi yang sama membuatnya basi. Sambung ulang
  // (open baru) mengaktifkan hello lagi.
  let bundleSeenThisConnection = false;
  const notify = (data: BundleEvent) => {
    if (!data.bundleId || data.bundleId === lastNotified) return;
    lastNotified = data.bundleId;
    onBundle(data);
  };
  const parse = (event: Event): BundleEvent | null => {
    try {
      return JSON.parse((event as MessageEvent).data) as BundleEvent;
    } catch {
      return null; /* frame rusak diabaikan, hello berikutnya menyusul */
    }
  };
  source.addEventListener('open', () => {
    bundleSeenThisConnection = false;
  });
  source.addEventListener('hello', (event) => {
    if (bundleSeenThisConnection || !currentBundleId) return;
    const data = parse(event);
    if (data?.bundleId && data.bundleId !== currentBundleId) notify(data);
  });
  source.addEventListener('bundle', (event) => {
    bundleSeenThisConnection = true;
    const data = parse(event);
    if (data) notify(data);
  });
  return () => source.close();
}
