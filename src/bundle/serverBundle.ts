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
}

export interface BundleEvent {
  place: string;
  bundleId: string | null;
}

function apiUrl(base: string, path: string, place: string): string {
  const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
  url.searchParams.set('place', place);
  return url.toString();
}

export async function fetchLatestBundle(
  base: string,
  place: string,
  token?: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<ServerBundleResult> {
  const response = await fetchFn(apiUrl(base, 'api/bundles/latest', place), {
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
  };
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
