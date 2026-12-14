/** Tipe publik saveBack.mjs (tanpa @types/node, pola ADR-0011). */
import type { PlaytestBundle } from '../../src/bundle/validateBundle';

export interface SaveBackReport {
  format: string;
  gameName: string;
  instances: number;
  scripts: number;
  warnings: string[];
  errors: string[];
  bytes?: number;
  sha256?: string;
}

export class SaveBackError extends Error {
  status: number;
  code: string;
  report: SaveBackReport | null;
  constructor(
    status: number, code: string, message: string,
    report?: SaveBackReport | null,
  );
}

export function packRbx(
  placeBytes: Uint8Array,
  scriptFiles: { path: string; bytes: Uint8Array }[],
): Uint8Array;

export function exportBundle(
  bundle: PlaytestBundle,
  options?: {
    format?: 'rbxl' | 'rbx';
    rojoPath?: string;
    lunePath?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    projectDir?: string;
  },
): Promise<{ bytes: Uint8Array; report: SaveBackReport }>;

export function saveBackToSource(options: {
  sourceDir: string;
  place: string;
  bytes: Uint8Array;
}): Promise<{
  savedFile: string;
  backups: string[];
  sha256: string;
  bytes: number;
}>;
