/**
 * Antrian refresh scene Edit serial yang pulih dari reject
 * (fix Dot PR#37 loop1): refresh yang gagal dilaporkan lewat
 * onError dan TIDAK meracuni rantai — edit berikutnya tetap
 * mencoba refresh lagi, bukan diam selamanya.
 */
export function createSerialRefresh<T>(
  run: (item: T) => Promise<void>,
  onError: (error: unknown, item: T) => void,
): (item: T) => Promise<void> {
  let chain: Promise<void> = Promise.resolve();
  return (item: T) => {
    chain = chain.then(async () => {
      try {
        await run(item);
      } catch (err) {
        onError(err, item);
      }
    });
    return chain;
  };
}

/**
 * Batas dispatch gameplay/konsol Luau (fix Dot PR#37 loop1):
 * mode Edit studio tidak boleh menjalankan Luau konsol maupun
 * dispatch gameplay (klik HUD, prompt, UserInput) — konteks
 * runtime hanya hidup di Play / player biasa.
 */
export function canDispatchGameplay(
  studioOn: boolean, mode: 'edit' | 'play',
): boolean {
  return !studioOn || mode === 'play';
}

export const STUDIO_EDIT_DISPATCH_ERROR =
  'Konsol Luau dan dispatch gameplay nonaktif di mode Edit studio; '
  + 'tekan Play untuk menjalankan script.';
