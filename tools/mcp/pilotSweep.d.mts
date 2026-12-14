interface Instance {
  id: string;
  name: string;
  className: string;
  parentId?: string | null;
  properties?: Record<string, unknown>;
}
interface Bundle { instances: readonly Instance[] }
interface Target {
  key: string;
  id: string;
  name: string;
  className: 'Folder';
  parentId: string;
  descendantCount: number;
  labelRoots: { id: string; className: string; adorneeId: string | null }[];
  bounds: { min: number[]; max: number[] } | null;
  stationAnchor?: number[] | null;
}
interface Manifest { targets: Target[] }
interface SweepManifest extends Manifest { expectedCount: number; count: number }
type FrozenManifest = { schemaVersion: 1; bundleSha256: string; instanceCount: number; pilot: Manifest }
  & ({ sweep: SweepManifest; sweepError?: never } | { sweep?: never; sweepError: string });
interface Shot {
  name: string;
  targetPath: string;
  mode: 'clean-labels' | 'clean-geometry';
  billboards: 'target' | 'off';
  camera?: number[];
  lookAt?: number[];
  fov?: number;
}
interface Verdict {
  pass: boolean;
  reasons: string[];
  targets: { key: string; id: string; pass: boolean;
    shots: { name: string; pass: boolean; reasons: string[] }[] }[];
}
export const PILOT_TARGETS: Readonly<Record<'Bali' | 'SumateraBarat' | 'KeretaGantung'
  | 'Aceh' | 'SumateraUtara', string>>;
export function buildManifest(bundle: Bundle, targets: Readonly<Record<string, string>>): Manifest;
export function pilotShots(manifest: Manifest): Shot[];
export function sweepManifest(bundle: Bundle): SweepManifest;
export function buildFrozenManifest(bundle: Bundle, bundleSha256: string): FrozenManifest;
export function verifyFrozenManifest(manifest: unknown, bundle: Bundle, bundleSha256: string): void;
export function evaluatePilot(index: unknown, manifest: Manifest): Verdict;
