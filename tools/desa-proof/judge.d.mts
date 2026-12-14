export interface Position { x: number; y: number; z: number }
export interface Route {
  bundle: { sha256: string };
  spawn: { id: string; position: Position; size: number[]; avatarY: number };
  objective: { position: Position; radiusXZ: number };
  walkSpeed: number;
  gravity: number;
  jumpHeight: number;
  maxFallSpeed: number;
  stepUpHeight: number;
  hz: number;
  maxTicks: number;
  corridor: { label: string; position: Pick<Position, 'x' | 'z'>; radiusXZ: number }[];
  gates: string[];
  captureLabels: string[];
}
export interface Tick {
  tick: number;
  position: Position;
  respawnCount: number;
  teleportCount: number;
  jumpPressed: boolean;
  source: 'spawn' | 'walk-input';
}
export interface Gate { label: string; tick: number }
export interface Run { spawnId: string | null; spawnFallback: boolean; ticks: Tick[]; gates: Gate[] }
export interface Evidence {
  bundleSha256: string;
  runs: Run[];
  screenshots?: (Gate & { artifact: string })[];
}
export function distanceXZ(a: Pick<Position, 'x' | 'z'>, b: Pick<Position, 'x' | 'z'>): number;
export function judgeMovement(route: Route, evidence: Evidence): string[];
export function judgeProof(route: Route, evidence: Evidence): string[];
