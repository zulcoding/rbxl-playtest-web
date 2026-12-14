import type { StudioState } from './editModel';

/**
 * Persist state Edit studio (fix Dot PR#37 loop1): kunci
 * sessionStorage di-namespace per project + fingerprint bundle
 * sumber, jadi state edit project A tidak pernah ter-restore ke
 * project B / konten bundle yang sudah berubah. Gagal simpan
 * (quota bundle raksasa) dilaporkan eksplisit — pemanggil wajib
 * membatalkan reload Play/Stop supaya edit tidak hilang diam.
 */

export interface StudioPersistPayload {
  version: 1;
  project: string;
  fingerprint: string;
  mode: 'edit' | 'play';
  state: StudioState;
}

export type StudioPersistResult =
  | { ok: true }
  | { ok: false; error: string };

export interface StudioStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const STUDIO_STORAGE_PREFIX = 'roplay:studio:';

export function studioStorageKey(
  project: string, fingerprint: string,
): string {
  return `${studioProjectPrefix(project)}${fingerprint}`;
}

/** Awalan kunci semua fingerprint satu project (project ter-encode). */
export function studioProjectPrefix(project: string): string {
  return `${STUDIO_STORAGE_PREFIX}${encodeURIComponent(project)}:`;
}

/**
 * Discard eksplisit saat keluar Studio (fix Dot PR#37 loop2):
 * hapus HANYA state project ini (semua fingerprint-nya); state
 * project lain dan kunci non-studio utuh. Mengembalikan kunci
 * yang terhapus.
 */
export function discardStudioProject(
  storage: StudioStorage,
  keys: Iterable<string>,
  project: string,
): string[] {
  const prefix = studioProjectPrefix(project);
  const removed: string[] = [];
  for (const key of keys) {
    if (key.startsWith(prefix)) {
      storage.removeItem(key);
      removed.push(key);
    }
  }
  return removed;
}

export function saveStudioState(
  storage: StudioStorage,
  key: string,
  payload: StudioPersistPayload,
): StudioPersistResult {
  try {
    storage.setItem(key, JSON.stringify(payload));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: 'State edit gagal disimpan ('
        + (err instanceof Error ? err.message : String(err))
        + '). Reload Play/Stop dibatalkan supaya edit tidak hilang; '
        + 'perkecil bundle / hapus instance lalu coba lagi.',
    };
  }
}

/** Restore hanya bila project + fingerprint persis sama. */
export function loadStudioState(
  storage: StudioStorage,
  key: string,
  project: string,
  fingerprint: string,
): StudioPersistPayload | null {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StudioPersistPayload;
    if (parsed.version !== 1
      || parsed.project !== project
      || parsed.fingerprint !== fingerprint
      || !parsed.state?.bundle?.instances) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
