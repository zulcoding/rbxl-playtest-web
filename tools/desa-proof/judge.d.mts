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
export type BrowserStage = 'spawn' | 'trail' | 'jump' | 'landing' | 'destination';
export interface BrowserSample {
  ms: number; stepCount: number; frames: number; readyAt: number; ready: string;
  position: Position; grounded: boolean; respawnCount: number;
  playableReady: boolean; criteria: Record<string, boolean>; panel: string; bundleId: string;
  spawn: { instanceId: string | null; fallback: boolean; position: Position };
  camera: { yaw: number; pitch: number; distance: number; currentDistance: number;
    position: number[]; target: Position;
    avatar: { ndc: number[]; behind: boolean; visible: boolean } };
  startMenu: { visible: boolean; rect: unknown };
  prompts: { visibleIds: string[]; triggers: number; lastTriggeredPromptId: string | null;
    dispatches: number; lastDispatchedPromptId: string | null };
}
export interface BrowserEvidence {
  bundleSha256: string;
  runs: {
    bundleSha256: string; source: string; error?: string;
    cold: { freshProfile: boolean; profile: string; pid: number; browser: string };
    samples: BrowserSample[]; gates: Partial<Record<BrowserStage, BrowserSample>>;
    jumpBaseline?: BrowserSample; beforeE?: BrowserSample; afterE?: BrowserSample;
    keys: { type: 'keyDown' | 'keyUp'; code: string; ms: number; stepCount: number; acknowledged?: boolean }[];
    startMenuClicked?: boolean;
    mouse?: { type: string; purpose: string; ms: number; stepCount: number; acknowledged?: boolean }[];
    screenshots: Partial<Record<BrowserStage, { path: string; sha256: string; bytes: number;
      width: number; height: number; state: BrowserSample; after: BrowserSample }>>;
  }[];
}
export function judgeBrowserProof(route: Route & { objective: { promptId: string } },
  evidence: BrowserEvidence): Promise<{ ok: boolean; errors: string[]; toleranceXZ: number }>;
