import type { BundleInstance } from '../bundle/validateBundle';

export type CaptureMode = 'clean-geometry' | 'clean-labels' | 'gameplay-hud';
type Billboards = 'on' | 'off' | 'target';
export interface CaptureOptions {
  mode?: CaptureMode;
  hud?: boolean;
  prompts?: boolean;
  avatar?: boolean;
  billboards?: boolean | Billboards; // boolean = kontrak MCP lama
  targetPath?: string;
}

/** Opsi URL tetap sparse: preset dulu, lalu override eksplisit per shot. */
export function parseCaptureOptions(params: URLSearchParams): CaptureOptions {
  const options: CaptureOptions = {};
  for (const key of ['mode', 'hud', 'prompts', 'avatar', 'billboards', 'targetPath'] as const) {
    const values = params.getAll(key);
    if (!values.length) continue;
    const value = values[0]!;
    if (values.length !== 1) throw new Error(`capture: ${key} duplikat`);
    if (key === 'mode') {
      if (value !== 'clean-geometry' && value !== 'clean-labels' && value !== 'gameplay-hud') {
        throw new Error('capture: mode tidak valid');
      }
      options.mode = value;
    } else if (key === 'billboards') {
      if (value !== 'on' && value !== 'off' && value !== 'target') {
        throw new Error('capture: billboards harus on/off/target');
      }
      options.billboards = value;
    } else if (key === 'targetPath') {
      if (!value.trim()) throw new Error('capture: targetPath kosong');
      options.targetPath = value;
    } else {
      if (value !== '0' && value !== '1') throw new Error(`capture: ${key} harus 0/1`);
      options[key] = value === '1';
    }
  }
  return options;
}

/** Selalu dihitung dari URL + shot ini, bukan state warm shot sebelumnya. */
export function captureLayers(options: CaptureOptions, frozen: boolean) {
  const mode = options.mode ?? null;
  const clean = mode === 'clean-geometry' || mode === 'clean-labels';
  const labels = options.billboards ?? (mode !== 'clean-geometry');
  const billboards: Billboards = typeof labels === 'boolean'
    ? (labels ? 'on' : 'off') : labels;
  return {
    mode, hud: options.hud ?? !clean, avatar: options.avatar ?? !clean,
    // Sebelum mode ada, loop frozen tidak pernah memproyeksikan prompt.
    prompts: options.prompts ?? (mode ? !clean : !frozen), billboards,
  };
}

/** Ikuti parentId, bukan awalan string ID (Bali bukan Bali-2). */
export function captureSubtree(instances: readonly BundleInstance[], path?: string) {
  const root = instances.find((i) => i.id === path) ?? instances.find((i) => i.name === path);
  if (!root) throw new Error('capture: billboards=target perlu targetPath yang valid');
  const children = new Map<string, string[]>();
  for (const inst of instances) {
    if (inst.parentId === null) continue;
    const list = children.get(inst.parentId) ?? [];
    list.push(inst.id);
    children.set(inst.parentId, list);
  }
  const ids = new Set([root.id]);
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child);
  }
  return { id: root.id, ids };
}
