import type { BundleInstance } from '../bundle/validateBundle';

export type CaptureMode = 'clean-geometry' | 'clean-labels' | 'gameplay-hud';
type Billboards = 'on' | 'off' | 'target';
/** Fog capture (ADR-0046): on = fog bundle persis, off = tanpa
 *  fog, scale = near/far diskala jarak kamera (aerial full-map
 *  tidak blank di fogFar=950). Hanya capture, gameplay tetap. */
export type CaptureFog = 'on' | 'off' | 'scale';
export interface CaptureOptions {
  mode?: CaptureMode;
  hud?: boolean;
  prompts?: boolean;
  avatar?: boolean;
  billboards?: boolean | Billboards; // boolean = kontrak MCP lama
  targetPath?: string;
  /** Post-processing (ADR-0044): default on di semua mode supaya
   *  shot deterministik terhadap bundle+tier; post=0 hanya untuk
   *  perbandingan geometri mentah eksplisit per shot. */
  post?: boolean;
  fog?: CaptureFog;
  /** Preset aerial: hud/prompts/avatar off, billboards on,
   *  fog scale, label overlay on — override eksplisit menang. */
  aerial?: boolean;
  /** Chip nama sign dunia untuk aerial (bypass MaxDistance/
   *  backface/occlusion); default mengikuti aerial. */
  labelOverlay?: boolean;
}

/** Opsi URL tetap sparse: preset dulu, lalu override eksplisit per shot. */
export function parseCaptureOptions(params: URLSearchParams): CaptureOptions {
  const options: CaptureOptions = {};
  for (const key of ['mode', 'hud', 'prompts', 'avatar', 'billboards', 'targetPath', 'post', 'fog', 'aerial', 'labelOverlay'] as const) {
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
    } else if (key === 'fog') {
      if (value !== 'on' && value !== 'off' && value !== 'scale') {
        throw new Error('capture: fog harus on/off/scale');
      }
      options.fog = value;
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
  const aerial = options.aerial ?? false;
  const labels = options.billboards ??
    (aerial ? true : mode !== 'clean-geometry');
  const billboards: Billboards = typeof labels === 'boolean'
    ? (labels ? 'on' : 'off') : labels;
  return {
    mode,
    hud: options.hud ?? (aerial ? false : !clean),
    avatar: options.avatar ?? (aerial ? false : !clean),
    post: options.post ?? true,
    // Sebelum mode ada, loop frozen tidak pernah memproyeksikan prompt.
    prompts: options.prompts ??
      (aerial ? false : mode ? !clean : !frozen),
    billboards,
    fog: options.fog ?? (aerial ? 'scale' : 'on') as CaptureFog,
    aerial,
    labelOverlay: options.labelOverlay ?? aerial,
  };
}

/** Identity target: ID persis selalu menang; nama hanya bila unik.
 *  Nama duplikat tidak boleh diam-diam memilih instance pertama. */
export function resolveCaptureTarget(
  instances: readonly BundleInstance[], path?: string,
) {
  const byId = instances.find((i) => i.id === path);
  if (byId) return byId;
  const byName = instances.filter((i) => i.name === path);
  if (byName.length > 1) {
    throw new Error(
      `capture: targetPath ambigu (${byName.map((i) => i.id).join(', ')})`);
  }
  if (!byName[0]) {
    throw new Error('capture: billboards=target perlu targetPath yang valid');
  }
  return byName[0];
}

/** Override shot: undefined berarti tidak mengubah opsi URL. */
export function mergeCaptureOptions(
  base: CaptureOptions,
  override: { [K in keyof CaptureOptions]?: CaptureOptions[K] | undefined },
): CaptureOptions {
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(override).filter(([, v]) => v !== undefined)),
  };
}

/** Ikuti parentId, bukan awalan string ID (Bali bukan Bali-2). */
export function captureSubtree(instances: readonly BundleInstance[], path?: string) {
  const root = resolveCaptureTarget(instances, path);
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
  // Target bisa TextLabel di dalam Billboard/SurfaceGui: root GUI
  // adalah ancestor, bukan descendant, jadi identitasnya ikut.
  const byId = new Map(instances.map((i) => [i.id, i]));
  const guiAncestorIds = new Set<string>();
  let cursor = root.parentId ? byId.get(root.parentId) : undefined;
  while (cursor) {
    if (cursor.className === 'BillboardGui'
      || cursor.className === 'SurfaceGui') guiAncestorIds.add(cursor.id);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return { id: root.id, ids, guiAncestorIds };
}
