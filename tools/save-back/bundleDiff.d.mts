/** Tipe publik bundleDiff.mjs (tanpa @types/node, pola ADR-0011). */
import type { PlaytestBundle } from '../../src/bundle/validateBundle';

export interface BundleDiffPlan {
  version: 1;
  /** Status terrainProxy (ADR-0047): berubah ditolak diffBundles. */
  terrainProxy: 'unchanged' | 'absent';
  originalIds: string[];
  originalInstances: {
    id: string; parentId: string | null;
    name: string; className: string;
  }[];
  creates: Record<string, unknown>[];
  updates: Record<string, unknown>[];
  deletes: string[];
  counts: { creates: number; updates: number; deletes: number };
}

export function diffBundles(
  original: PlaytestBundle,
  edited: PlaytestBundle,
): BundleDiffPlan;
