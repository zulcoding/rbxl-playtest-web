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

/** Teks notifikasi toolbar Studio untuk bundle baru tertahan. */
export function studioBundleNotice(bundleId: string): string {
  return `Bundle baru (${bundleId.slice(0, 8)}) tersedia di server; `
    + 'hot-reload ditahan selama Studio aktif supaya edit tidak '
    + 'hilang. Keluar Studio untuk memuatnya — state edit '
    + 'project ini akan dibuang.';
}
