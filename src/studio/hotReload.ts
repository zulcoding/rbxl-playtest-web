/**
 * Kebijakan hot-reload SSE saat Studio aktif (fix Dot PR#37
 * loop2): bundle baru dari server TIDAK boleh me-reload halaman
 * selama Studio (Edit maupun Play) aktif — reload akan memuat
 * fingerprint bundle baru, state edit lama tidak ter-restore,
 * dan edit hilang diam. Sebagai gantinya pengguna diberi tahu
 * bundle baru tersedia; memuatnya adalah keputusan eksplisit
 * lewat keluar Studio (discard state project ini).
 */

export type StudioBundleAction = 'ignore' | 'reload' | 'notify';

export function studioBundleAction(
  studioOn: boolean,
  currentBundleId: string | null,
  incomingBundleId: string | null,
): StudioBundleAction {
  if (!incomingBundleId || incomingBundleId === currentBundleId) {
    return 'ignore';
  }
  return studioOn ? 'notify' : 'reload';
}

/**
 * Pin bundle sumber sepanjang sesi Studio (fix Dot PR#37
 * loop3): menahan reload SSE saja tidak cukup — Play/Stop
 * tetap reload halaman dan fetch latest, jadi bundle B yang
 * terbit selama Edit membuat fingerprint berubah dan state
 * edit A tidak ter-restore. Karena itu bundleId sumber
 * dipaku di URL (`?bundleId=<sha256>`) sejak Studio dibuka:
 * setiap reload sesi (Play, Stop, F5) fetch bundle by-id
 * immutable yang sama, bukan latest. Keluar Studio menghapus
 * pin, player kembali fetch latest.
 */
export const STUDIO_PIN_PARAM = 'bundleId';
/**
 * Pin kedua (fix Dot PR#40 loop2): SHA-256 file source asli.
 * bundleId saja tidak cukup — dua revisi source berbeda bisa
 * menghasilkan bundle JSON sama (edit di luar allowlist
 * exporter), dan sesi lama tidak boleh menerima SHA revisi
 * baru sebagai asal sesinya.
 */
export const STUDIO_SOURCE_PIN_PARAM = 'sourceSha';

const BUNDLE_ID_RE = /^[a-f0-9]{64}$/;

export function isBundleId(value: string | null | undefined): boolean {
  return typeof value === 'string' && BUNDLE_ID_RE.test(value);
}

/**
 * Pin yang berlaku untuk load ini: hanya di Studio. Player
 * biasa mengabaikan pin (selalu latest). Pin rusak di Studio
 * error jelas — diam-diam jatuh ke latest akan membuang edit.
 */
export function studioPinnedBundleId(
  studioOn: boolean,
  raw: string | null,
): string | null {
  if (!studioOn || !raw) return null;
  if (!isBundleId(raw)) {
    throw new Error(
      `Pin bundle Studio tidak valid: "${raw}" bukan bundleId `
      + 'SHA-256. Hapus parameter bundleId atau keluar Studio.');
  }
  return raw;
}

/** Pin SHA source yang berlaku: hanya Studio, rusak = error. */
export function studioPinnedSourceSha(
  studioOn: boolean,
  raw: string | null,
): string | null {
  if (!studioOn || !raw) return null;
  if (!isBundleId(raw)) {
    throw new Error(
      `Pin source Studio tidak valid: "${raw}" bukan SHA-256. `
      + 'Hapus parameter sourceSha atau keluar Studio.');
  }
  return raw;
}

/** URL sesi Studio dengan pin bundleId + SHA source terpasang. */
export function studioPinUrl(
  url: string,
  bundleId: string,
  sourceSha?: string | null,
): string {
  const next = new URL(url);
  next.searchParams.set(STUDIO_PIN_PARAM, bundleId);
  if (isBundleId(sourceSha)) {
    next.searchParams.set(STUDIO_SOURCE_PIN_PARAM, sourceSha!);
  } else {
    next.searchParams.delete(STUDIO_SOURCE_PIN_PARAM);
  }
  return next.toString();
}

/** URL keluar Studio: kedua pin dicabut, fetch latest lagi. */
export function studioUnpinUrl(url: string): string {
  const next = new URL(url);
  next.searchParams.delete(STUDIO_PIN_PARAM);
  next.searchParams.delete(STUDIO_SOURCE_PIN_PARAM);
  return next.toString();
}

/** Teks notifikasi toolbar Studio untuk bundle baru tertahan. */
export function studioBundleNotice(bundleId: string): string {
  return `Bundle baru (${bundleId.slice(0, 8)}) tersedia di server; `
    + 'hot-reload ditahan selama Studio aktif supaya edit tidak '
    + 'hilang. Keluar Studio untuk memuatnya — state edit '
    + 'project ini akan dibuang.';
}
