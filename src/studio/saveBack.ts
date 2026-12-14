import type { PlaytestBundle } from '../bundle/validateBundle';

/**
 * S4 client save-back (issue #24): bundle edit Studio dikirim ke
 * bundle server lokal, diekspor Rojo+Lune + verifikasi round-trip
 * di server, hasilnya download .rbxl/.rbx atau save-back
 * file-first ke source dir (backup source lama). Tanpa
 * auto-publish: hanya file lokal, klik eksplisit pengguna.
 */

export type SaveBackFormat = 'rbxl' | 'rbx';
export type SaveBackMode = 'download' | 'save';

export interface SaveBackReport {
  format: string;
  gameName: string;
  instances: number;
  scripts: number;
  warnings: string[];
  errors: string[];
  bytes?: number;
  sha256?: string;
  savedFile?: string;
  backups?: string[];
}

export interface SaveBackDownload {
  kind: 'download';
  filename: string;
  bytes: ArrayBuffer;
  instances: number;
  scripts: number;
  warnings: number;
}

export interface SaveBackSaved {
  kind: 'save';
  report: SaveBackReport;
}

export function saveBackFilename(
  place: string, format: SaveBackFormat,
): string {
  const safe = place.replace(/[^A-Za-z0-9 _.-]+/g, '-')
    .replace(/^\.+/, '') || 'place';
  return `${safe}.${format}`;
}

export async function requestSaveBack(options: {
  serverBase: string;
  place: string;
  token?: string | null;
  format: SaveBackFormat;
  mode: SaveBackMode;
  bundle: PlaytestBundle;
  fetchFn?: typeof fetch;
}): Promise<SaveBackDownload | SaveBackSaved> {
  const fetchFn = options.fetchFn ?? fetch;
  const res = await fetchFn(
    `${options.serverBase.replace(/\/$/, '')}/api/save-back`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(options.token
          ? { authorization: `Bearer ${options.token}` } : {}),
      },
      body: JSON.stringify({
        place: options.place,
        format: options.format,
        mode: options.mode,
        bundle: options.bundle,
      }),
    },
  );
  if (!res.ok) {
    let detail = `save-back gagal (${res.status})`;
    try {
      const body = await res.json() as {
        message?: string; errors?: string[];
      };
      if (body.message) detail = body.message;
      if (body.errors?.length) {
        detail += `: ${body.errors.slice(0, 3).join('; ')}`;
      }
    } catch { /* body bukan JSON: pakai status */ }
    throw new Error(detail);
  }
  if (options.mode === 'save') {
    return { kind: 'save', report: await res.json() as SaveBackReport };
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/);
  return {
    kind: 'download',
    filename: match?.[1]
      ?? saveBackFilename(options.place, options.format),
    bytes: await res.arrayBuffer(),
    instances: Number(res.headers.get('x-roundtrip-instances') ?? 0),
    scripts: Number(res.headers.get('x-roundtrip-scripts') ?? 0),
    warnings: Number(res.headers.get('x-roundtrip-warnings') ?? 0),
  };
}
