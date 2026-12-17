import { isLocalSoundPath } from '../bundle/localAssets';
import type { BundleAsset, BundleInstance } from '../bundle/validateBundle';
import type { DirtyEntry, SoundDirtyProps } from '../luau/DataModel';
import { getBoolean, getCFrame, getEnumName, getNumber, getString, getVector3 } from '../render/typed';

/**
 * Sound + SoundGroup lokal (slice14, ADR-0051).
 *
 * Aset audio HANYA dari manifest bundle (`kind: "sound"`,
 * `localPath` relatif/same-origin .wav/.mp3/.ogg); SoundId cloud
 * tanpa entri lokal menjadi placeholder ber-warning, tidak pernah
 * di-fetch. Playback WebAudio: satu BufferSource per Sound yang
 * bermain -> GainNode (Volume x SoundGroup.Volume x rolloff) ->
 * StereoPannerNode (pan dari arah kamera) -> master gain (mute
 * capture/proof) -> destination. Rolloff dihitung manual dan
 * deterministik (bukan PannerNode/HRTF yang beda antar-browser):
 * rumus per Enum.RollOffMode di `rolloffGain`.
 *
 * Spasial bila rantai parent mencapai BasePart/Attachment di
 * Workspace; global (gain penuh, pan 0) bila di Workspace langsung,
 * SoundService, PlayerGui/StarterGui, atau Players; di luar itu
 * (storage dsb.) suara ditahan sampai di-reparent masuk. State
 * Playing/Paused dipertahankan lintas reparent.
 *
 * Konteks audio + loader bisa di-inject (tes/proof); tanpa
 * AudioContext (Node) registry tetap melacak spesifikasi dan
 * statistik, hanya tidak berbunyi dan tidak fetch apa pun.
 */

export type RollOffMode = 'Inverse' | 'Linear' | 'LinearSquare' | 'InverseTapered';

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const finite = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(value) ? value : fallback;
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/**
 * Gain rolloff deterministik. `minDistance` = jarak gain penuh,
 * `maxDistance` = jarak gain nol untuk mode linear/tapered.
 * Inverse asimtotik di dalam max, nol di/past max.
 */
export function rolloffGain(
  mode: RollOffMode, distance: number, minDistance: number, maxDistance: number,
): number {
  const d = Math.max(0, finite(distance, 0));
  const min = Math.max(0, finite(minDistance, 10));
  const max = Math.max(min, finite(maxDistance, 10000));
  if (d <= min) return 1;
  if (d >= max) return 0;
  switch (mode) {
    case 'Linear': {
      if (max <= min) return 0;
      return clamp(1 - (d - min) / (max - min), 0, 1);
    }
    case 'LinearSquare': {
      if (max <= min) return 0;
      const linear = clamp(1 - (d - min) / (max - min), 0, 1);
      return linear * linear;
    }
    case 'InverseTapered': {
      // min(inverse, taper linear ke nol di max)
      // ke nol tepat di maxDistance.
      if (d >= max) return 0;
      const inverse = min > 0 ? min / d : 0;
      if (max <= min) return inverse;
      const taper = clamp(1 - (d - min) / (max - min), 0, 1);
      return Math.min(inverse, taper);
    }
    case 'Inverse':
    default:
      return min > 0 ? clamp(min / d, 0, 1) : 0;
  }
}

/** Pan stereo deterministik: dot arah sumber dengan kanan kamera. */
export function stereoPan(
  listener: readonly [number, number, number],
  right: readonly [number, number, number],
  source: readonly [number, number, number],
): number {
  const dx = source[0] - listener[0];
  const dy = source[1] - listener[1];
  const dz = source[2] - listener[2];
  const distance = Math.hypot(dx, dy, dz);
  if (!(distance > 1e-9)) return 0;
  return clamp((dx * right[0] + dy * right[1] + dz * right[2]) / distance, -1, 1);
}

// --- Permukaan WebAudio minimal (struktural, bisa di-fake di tes) ---

export interface SoundBufferLike { duration: number }
export interface SoundParamLike { value: number }
export interface SoundNodeLike {
  connect(destination: SoundNodeLike): void;
  disconnect(): void;
}
export interface SoundSourceLike extends SoundNodeLike {
  buffer: SoundBufferLike | null;
  loop: boolean;
  playbackRate: SoundParamLike;
  onended: (() => void) | null;
  start(when?: number, offset?: number): void;
  stop(): void;
}
export interface SoundGainLike extends SoundNodeLike { gain: SoundParamLike }
export interface SoundPannerLike extends SoundNodeLike { pan: SoundParamLike }
export interface SoundContextLike {
  currentTime: number;
  state: string;
  destination: SoundNodeLike;
  createBufferSource(): SoundSourceLike;
  createGain(): SoundGainLike;
  createStereoPanner(): SoundPannerLike;
  decodeAudioData(data: ArrayBuffer): Promise<SoundBufferLike>;
  resume(): Promise<void>;
  suspend?(): Promise<void>;
  close?(): Promise<void>;
}

export type LoadSoundBuffer = (
  url: string, context: SoundContextLike, signal: AbortSignal,
) => Promise<SoundBufferLike>;

export interface SoundEvent {
  id: string;
  soundId: string;
  kind: 'loaded' | 'ended' | 'didLoop' | 'unloaded';
  /** Generasi source asal event (internal filter basi). */
  sourceSeq?: number;
  endPosition?: number;
  loadGeneration?: number;
  timeLength: number;
  loopCount?: number;
}

export interface SoundStatsEntry {
  id: string;
  name: string;
  loaded: boolean;
  playing: boolean;
  paused: boolean;
  spatial: boolean;
  distance: number | null;
  gain: number;
  pan: number;
  volume: number;
  groupVolume: number;
  playbackSpeed: number;
  looped: boolean;
  timeLength: number;
  timePosition: number;
}

export interface SoundStats {
  total: number;
  loaded: number;
  playing: number;
  paused: number;
  placeholders: number;
  muted: boolean;
  contextState: string;
  sounds: SoundStatsEntry[];
}

export type SoundBucket = 'rendered' | 'fallback' | 'nonRendered';

export interface LocalSoundsOptions {
  resolve?: (localPath: string) => string;
  loadBuffer?: LoadSoundBuffer;
  createContext?: () => SoundContextLike | null;
  /** Posisi dunia handle part (scene objectsById). */
  partPosition?: (id: string) => readonly [number, number, number] | null;
  partQuaternion?: (id: string) => readonly [number, number, number, number] | null;
  onAccount?: (id: string, bucket: SoundBucket | null, warning: string | null) => void;
  onChange?: () => void;
  onWarning?: (id: string, code: string | null) => void;
}

interface SoundSpec {
  soundId: string;
  volume: number;
  playbackSpeed: number;
  looped: boolean;
  playing: boolean;
  paused: boolean;
  timePosition: number;
  rollOffMode: RollOffMode;
  rollOffMinDistance: number;
  rollOffMaxDistance: number;
  soundGroupId: string | null;
}

interface SoundState {
  id: string;
  name: string;
  spec: SoundSpec;
  bucket: SoundBucket | null;
  warning: string | null;
  buffer: SoundBufferLike | null;
  bufferUrl: string | null;
  loadGeneration: number;
  status: 'stopped' | 'playing' | 'paused';
  /** Offset detik dalam buffer saat source terakhir dimulai/dijeda. */
  offset: number;
  startedAt: number;
  loopCount: number;
  sourceSeq: number;
  capWarning: boolean;
  startOffset: number;
  wrapped: boolean;
  source: SoundSourceLike | null;
  gainNode: SoundGainLike | null;
  panNode: SoundPannerLike | null;
  /** Playing diminta tapi lokasi tidak eligible / belum termuat. */
  pendingPlay: boolean;
  lastGain: number;
  lastPan: number;
  lastDistance: number | null;
  lastSpatial: boolean;
}

const MAX_CONCURRENT_SOURCES = 64;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const GLOBAL_ANCESTORS = new Set(['SoundService', 'PlayerGui', 'StarterGui', 'Players']);
const PART_CLASSES = new Set([
  'Part', 'MeshPart', 'WedgePart', 'CornerWedgePart', 'TrussPart',
  'SpawnLocation', 'Seat', 'VehicleSeat', 'UnionOperation', 'NegateOperation',
]);

function defaultContext(): SoundContextLike | null {
  const ctor = (globalThis as { AudioContext?: new () => SoundContextLike }).AudioContext
    ?? (globalThis as { webkitAudioContext?: new () => SoundContextLike }).webkitAudioContext;
  if (!ctor) return null;
  try {
    return new ctor();
  } catch {
    return null;
  }
}

async function defaultLoadBuffer(
  url: string, context: SoundContextLike, signal: AbortSignal,
): Promise<SoundBufferLike> {
  // URL hasil resolve wajib same-origin: manifest lokal tidak boleh
  // berubah jadi fetch cloud lewat mapping host.
  const resolved = new URL(url, globalThis.location?.href ?? 'http://localhost/');
  if (globalThis.location && resolved.origin !== globalThis.location.origin) {
    throw new Error('URL audio bukan same-origin');
  }
  const response = await fetch(resolved, {
    credentials: 'same-origin', redirect: 'error', signal,
  });
  if (!response.ok) throw new Error(`audio HTTP ${response.status}`);
  // Cap ditegakkan saat streaming, bukan sesudah body ditampung.
  const reader = response.body?.getReader();
  if (!reader) throw new Error('audio tanpa body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_AUDIO_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('audio melebihi batas ukuran');
    }
    chunks.push(value);
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return context.decodeAudioData(data.buffer);
}

function specFromInstance(inst: BundleInstance): SoundSpec {
  const ref = inst.properties?.SoundGroup as { $type?: unknown; value?: unknown } | undefined;
  const mode = getEnumName(inst, 'RollOffMode');
  return {
    soundId: getString(inst, 'SoundId') ?? '',
    volume: clamp(finite(getNumber(inst, 'Volume') ?? undefined, 0.5), 0, 10),
    playbackSpeed: clamp(finite(getNumber(inst, 'PlaybackSpeed') ?? undefined, 1), 0.01, 20),
    looped: getBoolean(inst, 'Looped') ?? false,
    playing: getBoolean(inst, 'Playing') ?? false,
    paused: false,
    timePosition: Math.max(0, finite(getNumber(inst, 'TimePosition') ?? undefined, 0)),
    rollOffMode: mode === 'Linear' || mode === 'LinearSquare' || mode === 'InverseTapered'
      ? mode : 'Inverse',
    rollOffMinDistance: Math.max(0, finite(getNumber(inst, 'RollOffMinDistance') ?? undefined, 10)),
    rollOffMaxDistance: Math.max(0, finite(getNumber(inst, 'RollOffMaxDistance') ?? undefined, 10000)),
    soundGroupId: ref?.$type === 'Ref' && typeof ref.value === 'string' ? ref.value : null,
  };
}

type Quat = readonly [number, number, number, number];

function quaternionFromRotation(r: number[]): Quat {
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = r as number[];
  const trace = r00! + r11! + r22!;
  let q: Quat;
  if (trace > 0) {
    const scale = Math.sqrt(trace + 1) * 2;
    q = [(r21! - r12!) / scale, (r02! - r20!) / scale, (r10! - r01!) / scale, scale / 4];
  } else if (r00! > r11! && r00! > r22!) {
    const scale = Math.sqrt(1 + r00! - r11! - r22!) * 2;
    q = [scale / 4, (r01! + r10!) / scale, (r02! + r20!) / scale, (r21! - r12!) / scale];
  } else if (r11! > r22!) {
    const scale = Math.sqrt(1 + r11! - r00! - r22!) * 2;
    q = [(r01! + r10!) / scale, scale / 4, (r12! + r21!) / scale, (r02! - r20!) / scale];
  } else {
    const scale = Math.sqrt(1 + r22! - r00! - r11!) * 2;
    q = [(r02! + r20!) / scale, (r12! + r21!) / scale, scale / 4, (r10! - r01!) / scale];
  }
  const length = Math.hypot(...q);
  return length > 1e-9 ? q.map((v) => v / length) as unknown as Quat : [0, 0, 0, 1];
}

function rotateByQuaternion(
  v: readonly [number, number, number], q: Quat,
): [number, number, number] {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x,
  ];
}

export class LocalSounds {
  private readonly assetsById: Map<string, BundleAsset>;
  private readonly options: LocalSoundsOptions;
  private readonly parents = new Map<string, string | null>();
  private readonly classById = new Map<string, string>();
  private readonly attachments = new Map<string, {
    position: [number, number, number];
    quaternion: readonly [number, number, number, number];
  }>();
  private readonly modelPrimaryParts = new Map<string, string>();
  private readonly groups = new Map<string, number>();
  private readonly sounds = new Map<string, SoundState>();
  private readonly bufferCache = new Map<string, Promise<SoundBufferLike>>();
  private readonly loadControllers = new Map<string, AbortController>();
  private activeLoads = 0;
  private activeSources = 0;
  private didLoopCursor = 0;
  private loadedCounter = 0;
  private readonly completedUrls = new Set<string>();
  private readonly bufferBytes = new Map<string, number>();
  private readonly loadQueue: (() => void)[] = [];
  private readonly events: SoundEvent[] = [];
  private context: SoundContextLike | null = null;
  private contextTried = false;
  private master: SoundGainLike | null = null;
  private muted = false;
  private suspendedByMute = false;
  private muteChain: Promise<void> = Promise.resolve();
  private muteRetries = 0;
  private disposed = false;
  private rolloffScale = 1;
  private listener: [number, number, number] = [0, 0, 0];
  private listenerRight: [number, number, number] = [1, 0, 0];
  readonly jobs: Promise<void>[] = [];

  constructor(bundle: { instances: BundleInstance[]; assets: BundleAsset[] }, options: LocalSoundsOptions = {}) {
    this.assetsById = new Map(bundle.assets.map((a) => [a.assetId, a]));
    this.options = options;
    for (const inst of bundle.instances) {
      this.parents.set(inst.id, inst.parentId ?? null);
      this.classById.set(inst.id, inst.className);
      if (inst.className === 'Attachment') {
        const cf = getCFrame(inst);
        const pos = getVector3(inst, 'Position');
        this.attachments.set(inst.id, {
          position: cf
            ? [cf.position[0], cf.position[1], cf.position[2]]
            : pos ? [pos.x, pos.y, pos.z] : [0, 0, 0],
          quaternion: cf ? quaternionFromRotation(cf.rotation) : [0, 0, 0, 1],
        });
      }
      if (inst.className === 'Model') {
        const ref = inst.properties?.PrimaryPart as { $type?: unknown; value?: unknown } | undefined;
        if (ref?.$type === 'Ref' && typeof ref.value === 'string') {
          this.modelPrimaryParts.set(inst.id, ref.value);
        }
      }
      if (inst.className === 'SoundGroup') {
        this.groups.set(inst.id, clamp(finite(getNumber(inst, 'Volume') ?? undefined, 0.5), 0, 10));
      }
      if (inst.className === 'SoundService') {
        this.rolloffScale = clamp(finite(getNumber(inst, 'RolloffScale') ?? undefined, 1), 0, 100);
      }
    }
    for (const inst of bundle.instances) {
      if (inst.className !== 'Sound') continue;
      const state = this.createState(inst.id, inst.name, specFromInstance(inst));
      this.sounds.set(inst.id, state);
      this.refreshAsset(state, true);
    }
  }

  // --- konteks / master ---

  private ensureContext(): SoundContextLike | null {
    if (this.disposed) return null;
    if (!this.contextTried) {
      this.contextTried = true;
      this.context = this.options.createContext
        ? this.options.createContext() : defaultContext();
      if (this.context) {
        this.master = this.context.createGain();
        this.master.gain.value = this.muted ? 0 : 1;
        this.master.connect(this.context.destination);
        if (this.muted) {
          // Konteks lahir saat capture: bekukan clock juga.
          const context = this.context;
          this.muteChain = this.muteChain.then(async () => {
            if (this.muted && context.state === 'running' && context.suspend) {
              this.suspendedByMute = true;
              await context.suspend().catch(() => {});
                this.enqueueMuteReconcile();
              if (!this.muted && (context.state as string) === 'suspended') {
                this.suspendedByMute = false;
                await context.resume().catch(() => {});
                this.enqueueMuteReconcile();
                if (this.muted && (context.state as string) === 'running'
                  && context.suspend) {
                  this.suspendedByMute = true;
                  await context.suspend().catch(() => {});
                this.enqueueMuteReconcile();
                }
              }
            }
          });
        }
      }
    }
    return this.context;
  }

  /** Gesture pengguna: lepas kebijakan autoplay browser. */
  unlock(): void {
    if (this.muted) return;
    const context = this.ensureContext();
    if (!context) return;
    // Lewat rantai yang sama dengan mute: resume unlock tidak
    // bisa selesai sesudah capture mute mulai.
    this.muteChain = this.muteChain.then(async () => {
      if (!this.muted && (context.state as string) === 'suspended') {
        // resume() pending tidak boleh memblokir gesture berikut.
        await Promise.race([
          context.resume().catch(() => {}).then(async () => {
            // resume lama selesai di tengah capture: bekukan lagi.
            if (this.muted && context.state === 'running' && context.suspend) {
              this.suspendedByMute = true;
              await context.suspend().catch(() => {});
                this.enqueueMuteReconcile();
              if (!this.muted && (context.state as string) === 'suspended') {
                this.suspendedByMute = false;
                await context.resume().catch(() => {});
                this.enqueueMuteReconcile();
                if (this.muted && (context.state as string) === 'running'
                  && context.suspend) {
                  this.suspendedByMute = true;
                  await context.suspend().catch(() => {});
                this.enqueueMuteReconcile();
                }
              }
            }
          }),
          new Promise((resolve) => setTimeout(resolve, 300)),
        ]);
      }
    });
  }

  /** Rekonsiliasi intent mute terbaru sesudah transisi fisik. */
  private enqueueMuteReconcile(): void {
    this.muteChain = this.muteChain.then(async () => {
      const context = this.context;
      if (!context) return;
      if (this.muteRetries >= 3) return;
      if (this.muted && context.state === 'running' && context.suspend) {
        this.suspendedByMute = true;
        this.muteRetries++;
        await context.suspend().catch(() => {});
        if (context.state !== 'running') this.muteRetries = 0;
        this.enqueueMuteReconcile();
      } else if (!this.muted && this.suspendedByMute
        && context.state === 'suspended') {
        this.suspendedByMute = false;
        this.muteRetries++;
        await context.resume().catch(() => {});
        if (context.state !== 'suspended') this.muteRetries = 0;
        this.enqueueMuteReconcile();
      } else {
        this.muteRetries = 0;
      }
    });
  }

  /** Capture/proof deterministik: master gain nol, statistik tetap. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : 1;
    // Capture deterministik: bekukan clock audio juga. Transisi
    // suspend/resume diserialkan supaya mute/unmute cepat tidak
    // meninggalkan konteks suspended sesudah unmute (atau running
    // saat mute) oleh promise yang selesai terlambat.
    this.muteChain = this.muteChain.then(async () => {
      const context = this.context;
      if (!context) return;
      if (this.muted && context.state === 'running' && context.suspend) {
        this.suspendedByMute = true;
        await context.suspend().catch(() => {});
                this.enqueueMuteReconcile();
      } else if (!this.muted && this.suspendedByMute) {
        this.suspendedByMute = false;
        if (context.state === 'suspended') {
          await Promise.race([
            context.resume().catch(() => {}).then(async () => {
              if (this.muted && context.state === 'running' && context.suspend) {
                this.suspendedByMute = true;
                await context.suspend().catch(() => {});
                this.enqueueMuteReconcile();
                if (!this.muted && (context.state as string) === 'suspended') {
                  this.suspendedByMute = false;
                  await context.resume().catch(() => {});
                this.enqueueMuteReconcile();
                }
              }
            }),
            new Promise((resolve) => setTimeout(resolve, 300)),
          ]);
        }
      }
    });
  }

  /** Event masih valid saat akan di-dispatch (callback event
   * sebelumnya bisa meminta Play baru). */
  validateEvent(event: SoundEvent): boolean {
    const state = this.sounds.get(event.id);
    if (!state) return false;
    if (state.spec.soundId !== event.soundId) {
      if (!(event.kind === 'ended' && !state.source
        && state.status === 'stopped' && !state.spec.playing
        && !state.pendingPlay)) return false;
    }
    if (event.kind === 'unloaded') return !state.buffer;
    if (event.kind === 'loaded') {
      if (event.loadGeneration !== undefined
        && event.loadGeneration !== state.loadGeneration) return false;
      event.endPosition = this.currentOffset(state);
      return !!state.buffer;
    }
    if (event.sourceSeq !== undefined && event.sourceSeq !== state.sourceSeq) {
      return false;
    }
    if (event.kind === 'ended') {
      if (!state.source && state.status === 'stopped'
        && !state.spec.playing && !state.pendingPlay) {
        event.endPosition = state.offset;
        return true;
      }
      return false;
    }
    // DidLoop tercatat sebelum Ended source yang sama tetap sah.
    return !!state.source
      || (state.status === 'stopped' && !state.spec.playing);
  }

  drainEvents(): SoundEvent[] {
    const drained = this.events.splice(0, this.events.length);
    return drained.filter((event) => this.validateEvent(event));
  }

  // --- aset lokal ---

  private assetUrl(soundId: string): string | null {
    if (!soundId) return null;
    const asset = this.assetsById.get(soundId);
    if (!asset || asset.placeholder || (asset.kind !== undefined && asset.kind !== 'sound')) {
      return null;
    }
    if (!isLocalSoundPath(asset.localPath)) return null;
    return this.options.resolve ? this.options.resolve(asset.localPath) : asset.localPath;
  }

  private createState(id: string, name: string, spec: SoundSpec): SoundState {
    return {
      id, name, spec, bucket: null, warning: null,
      buffer: null, bufferUrl: null, loadGeneration: 0,
      status: 'stopped', offset: spec.timePosition, startedAt: 0, loopCount: 0, sourceSeq: 0, capWarning: false, startOffset: spec.timePosition, wrapped: false,
      source: null, gainNode: null, panNode: null, pendingPlay: false,
      lastGain: 0, lastPan: 0, lastDistance: null, lastSpatial: false,
    };
  }

  private emitWarning(state: SoundState): void {
    // Warning efektif tunggal: cap menang atas aset, dan
    // membersihkan cap memunculkan lagi warning aset.
    this.options.onWarning?.(
      state.id, state.capWarning ? 'sound-cap' : state.warning);
  }

  private setBucket(state: SoundState, bucket: SoundBucket, warning: string | null): void {
    if (state.bucket === bucket && state.warning === warning) return;
    state.bucket = bucket;
    state.warning = warning;
    this.options.onAccount?.(state.id, bucket, warning);
    this.emitWarning(state);
  }

  /** Anggaran PCM decoded: hitung cache + state unik; evikt
   * hanya buffer yang semua pemakainya idle. */
  private trimPcm(): void {
    const budget = 256 * 1024 * 1024;
    let total = [...this.bufferBytes.values()].reduce((a, b) => a + b, 0);
    if (total <= budget) return;
    for (const [url, bytes] of [...this.bufferBytes.entries()]) {
      if (total <= budget) break;
      const users = [...this.sounds.values()]
        .filter((state) => state.bufferUrl === url && state.buffer);
      if (users.some((state) => state.status !== 'stopped'
        || state.spec.playing)) continue;
      for (const state of users) {
        this.setBuffer(state, null);
        state.bufferUrl = null;
        this.events.push({
          id: state.id, soundId: state.spec.soundId,
          kind: 'unloaded', timeLength: 0,
        });
        this.options.onChange?.();
      }
      this.bufferCache.delete(url);
      this.completedUrls.delete(url);
      this.bufferBytes.delete(url);
      total -= bytes;
    }
  }

  private trimCache(): void {
    if (this.bufferCache.size <= 32) return;
    for (const key of this.bufferCache.keys()) {
      if (this.bufferCache.size <= 32) break;
      const inUse = [...this.sounds.values()]
        .some((other) => other.bufferUrl === key && other.buffer);
      if (!inUse && this.completedUrls.has(key)) {
        this.bufferCache.delete(key);
        this.completedUrls.delete(key);
      }
    }
  }

  /** Abort load URL bila tidak ada Sound lain yang menunggunya. */
  private releaseLoad(url: string | null, except: SoundState): void {
    if (!url) return;
    for (const other of this.sounds.values()) {
      if (other !== except && other.bufferUrl === url && !other.buffer) return;
    }
    this.loadControllers.get(url)?.abort();
    this.loadControllers.delete(url);
    // Buffer sukses yang masih dipakai Sound lain tidak dievikt;
    // cache unused tetap dibatasi 32.
    if (!this.completedUrls.has(url)) this.bufferCache.delete(url);
    this.trimCache();
  }

  private refreshAsset(state: SoundState, initial = false): void {
    const url = this.assetUrl(state.spec.soundId);
    if (!state.spec.soundId) {
      state.loadGeneration++;
      const previousUrl = state.bufferUrl;
      state.bufferUrl = null;
      this.stopSource(state);
      state.status = state.spec.paused ? 'paused' : 'stopped';
      state.pendingPlay = state.spec.playing;
      this.setBuffer(state, null);
      state.bufferUrl = null;
      this.releaseLoad(previousUrl, state);
      if (state.capWarning) state.capWarning = false;
      this.setBucket(state, 'nonRendered', null);
      this.emitWarning(state);
      return;
    }
    if (!url) {
      state.loadGeneration++;
      const previousUrl = state.bufferUrl;
      state.bufferUrl = null;
      this.stopSource(state);
      state.status = state.spec.paused ? 'paused' : 'stopped';
      state.pendingPlay = state.spec.playing;
      this.setBuffer(state, null);
      state.bufferUrl = null;
      this.releaseLoad(previousUrl, state);
      if (state.capWarning) state.capWarning = false;
      this.setBucket(state, 'fallback', 'sound-placeholder');
      this.emitWarning(state);
      return;
    }
    this.setBucket(state, 'rendered', null);
    if (state.buffer && state.bufferUrl === url) {
      if (!initial) {
        // Alias SoundId baru ke URL sama: Luau mengosongkan
        // IsLoaded saat SoundId berubah, umumkan lagi.
        state.loadGeneration++;
        this.events.push({
          id: state.id, soundId: state.spec.soundId,
          kind: 'loaded', timeLength: state.buffer.duration,
          loadGeneration: state.loadGeneration,
        });
      }
      this.maybeStart(state);
      return;
    }
    if (state.bufferUrl === url && !initial) return; // load berjalan
    // SoundId berganti: source lama berhenti sekarang, bukan
    // menunggu buffer baru (maybeStart akan melihat source lama).
    this.stopSource(state);
    if (state.status === 'playing') {
      state.status = 'stopped';
      state.pendingPlay = state.spec.playing;
    }
    const previousUrl = state.bufferUrl;
    this.setBuffer(state, null);
    if (state.capWarning) {
      state.capWarning = false;
      this.emitWarning(state);
    }
    state.bufferUrl = url;
    this.options.onChange?.();
    if (previousUrl && previousUrl !== url) this.releaseLoad(previousUrl, state);
    const generation = ++state.loadGeneration;
    const context = this.ensureContext();
    if (!context && !this.options.loadBuffer) {
      // Node/headless tanpa WebAudio: spesifikasi tercatat, tidak
      // ada fetch; bucket tetap rendered (aset lokal valid).
      this.maybeStart(state);
      return;
    }
    const ctx = context ?? this.ensureContext();
    if (!ctx) return;
    let cached = this.bufferCache.get(url);
    if (!cached) {
      const load = this.options.loadBuffer ?? defaultLoadBuffer;
      const controller = new AbortController();
      this.loadControllers.set(url, controller);
      // Cap konkurensi fetch+decode: bundle besar tidak membuka
      // ratusan request/decode sekaligus.
      cached = (async () => {
        // Slot diserahkan langsung ke waiter tertua; pemanggil
        // baru tidak bisa menyalip dan menembus cap.
        if (this.activeLoads >= 4 || this.loadQueue.length > 0) {
          // Deadline sejak enqueue: waiter kedaluwarsa keluar
          // tanpa melepas slot fisik orang lain.
          let grant!: () => void;
          const granted = await Promise.race([
            new Promise<boolean>((resolve) => {
              grant = () => resolve(true);
              this.loadQueue.push(grant);
            }),
            new Promise<boolean>((resolve) =>
              setTimeout(() => resolve(false), 15_000)),
            new Promise<boolean>((resolve) => {
              controller.signal.addEventListener('abort',
                () => resolve(false), { once: true });
            }),
          ]);
          if (!granted) {
            const index = this.loadQueue.indexOf(grant);
            if (index >= 0) this.loadQueue.splice(index, 1);
            else {
              // Slot sempat ditransfer bersamaan timeout: teruskan.
              const waiter = this.loadQueue.shift();
              if (waiter) waiter();
              else this.activeLoads--;
            }
            controller.abort();
            if (this.loadControllers.get(url) === controller) {
              this.loadControllers.delete(url);
            }
            throw new Error('audio load timeout antre');
          }
        } else {
          this.activeLoads++;
        }
        if (controller.signal.aborted) {
          const waiter = this.loadQueue.shift();
          if (waiter) waiter();
          else this.activeLoads--;
          throw new Error('audio load dibatalkan');
        }
        const physical = Promise.resolve().then(() => load(url, ctx, controller.signal));
        let slotReleased = false;
        const releaseSlot = () => {
          if (slotReleased) return;
          slotReleased = true;
          const waiter = this.loadQueue.shift();
          if (waiter) waiter();
          else this.activeLoads--;
          if (this.loadControllers.get(url) === controller) {
            this.loadControllers.delete(url);
          }
        };
        void physical.then(releaseSlot, releaseSlot);
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              physical,
              new Promise<never>((_, reject) => {
                controller.signal.addEventListener('abort',
                  () => reject(new Error('audio load dibatalkan')),
                  { once: true });
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  controller.abort();
                  reject(new Error('audio load timeout'));
                }, 15_000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        } catch (error) {
          // Job logis gagal (abort/timeout); slot fisik lepas
          // saat decode benar-benar settle (releaseSlot di atas).
          throw error;
        }
      })();
      this.bufferCache.set(url, cached);
      // Kegagalan tidak di-cache selamanya: SoundId sama yang
      // di-set ulang boleh mencoba lagi.
      cached.catch(() => {
        if (this.bufferCache.get(url) === cached) this.bufferCache.delete(url);
      });
    }
    const job = cached.then((buffer) => {
      if (this.disposed || state.loadGeneration !== generation
        || this.sounds.get(state.id) !== state) return;
      this.setBuffer(state, buffer);
      this.completedUrls.add(url);
      this.bufferBytes.set(url, buffer.duration * 48000 * 2 * 4);
      this.trimCache();
      this.trimPcm();
      this.events.push({
        id: state.id, soundId: state.spec.soundId,
        kind: 'loaded', timeLength: buffer.duration,
        loadGeneration: generation,
      });
      this.options.onChange?.();
      this.maybeStart(state);
    }).catch(() => {
      if (this.disposed || state.loadGeneration !== generation
        || this.sounds.get(state.id) !== state) return;
      this.setBuffer(state, null);
      state.bufferUrl = null;
      state.status = state.spec.paused ? 'paused' : 'stopped';
      state.pendingPlay = state.spec.playing;
      this.setBucket(state, 'fallback', 'sound-load-failed');
    });
    this.jobs.push(job);
    void job.finally(() => {
      const index = this.jobs.indexOf(job);
      if (index >= 0) this.jobs.splice(index, 1);
    });
  }

  // --- lokasi / spasial ---

  private ancestry(id: string): string[] {
    const chain: string[] = [];
    const seen = new Set<string>();
    let cursor: string | null = id;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      chain.push(cursor);
      cursor = this.parents.get(cursor) ?? null;
    }
    return chain;
  }

  private inWorkspace(id: string): boolean {
    return this.ancestry(id).some((node) => this.classById.get(node) === 'Workspace');
  }

  /** Jangkar spasial + posisi, atau global, atau tidak eligible. */
  private locate(state: SoundState): { spatial: boolean; position: [number, number, number] | null; eligible: boolean } {
    const chain = this.ancestry(state.id).slice(1);
    const workspace = chain.some((node) => this.classById.get(node) === 'Workspace');
    // Attachment/part terdekat di Workspace = jangkar spasial.
    // Offset Attachment dikomposisi dengan rotasi part + rantai
    // Attachment (offset dalam stud lokal, bukan fraksi Size).
    const chainAttachments: { position: [number, number, number]; quaternion: readonly [number, number, number, number] }[] = [];
    for (const node of chain) {
      const className = this.classById.get(node);
      if (className === 'Attachment') {
        chainAttachments.push(this.attachments.get(node)
          ?? { position: [0, 0, 0], quaternion: [0, 0, 0, 1] });
        continue;
      }
      const primary = className === 'Model' ? this.modelPrimaryParts.get(node) : undefined;
      const anchorId = primary && this.inWorkspace(primary) ? primary
        : className && PART_CLASSES.has(className) ? node : null;
      if (anchorId && workspace) {
        const base = this.options.partPosition?.(anchorId) ?? null;
        if (!base) return { spatial: true, eligible: true, position: null };
        let offset: [number, number, number] = [0, 0, 0];
        for (const attachment of chainAttachments) {
          const rotated = rotateByQuaternion(offset, attachment.quaternion);
          offset = [
            attachment.position[0] + rotated[0],
            attachment.position[1] + rotated[1],
            attachment.position[2] + rotated[2],
          ];
        }
        const partQuat = this.options.partQuaternion?.(anchorId) ?? [0, 0, 0, 1];
        const world = rotateByQuaternion(offset, partQuat);
        return {
          spatial: true, eligible: true,
          position: [base[0] + world[0], base[1] + world[1], base[2] + world[2]],
        };
      }
      if (className && GLOBAL_ANCESTORS.has(className)) {
        return { spatial: false, position: null, eligible: true };
      }
      if (className === 'Workspace') {
        return { spatial: false, position: null, eligible: true };
      }
    }
    return { spatial: false, position: null, eligible: false };
  }

  private groupVolume(state: SoundState): number {
    if (!state.spec.soundGroupId) return 1;
    return this.groups.get(state.spec.soundGroupId) ?? 1;
  }

  private computeGainPan(state: SoundState): { gain: number; pan: number; distance: number | null; spatial: boolean } {
    const located = this.locate(state);
    const base = state.spec.volume * this.groupVolume(state);
    if (!located.spatial || !located.position) {
      return { gain: located.eligible ? base : 0, pan: 0, distance: null, spatial: located.spatial };
    }
    const [x, y, z] = located.position;
    const distance = Math.hypot(x - this.listener[0], y - this.listener[1], z - this.listener[2]);
    const rolloff = rolloffGain(
      state.spec.rollOffMode, distance * this.rolloffScale,
      state.spec.rollOffMinDistance,
      state.spec.rollOffMaxDistance,
    );
    return {
      gain: base * rolloff,
      pan: stereoPan(this.listener, this.listenerRight, located.position),
      distance, spatial: true,
    };
  }

  private applyGainPan(state: SoundState): void {
    const { gain, pan, distance, spatial } = this.computeGainPan(state);
    state.lastGain = gain;
    state.lastPan = pan;
    state.lastDistance = distance;
    state.lastSpatial = spatial;
    if (state.gainNode) state.gainNode.gain.value = gain;
    if (state.panNode) state.panNode.pan.value = pan;
  }

  // --- playback ---

  private stopSource(state: SoundState): void {
    const source = state.source;
    state.source = null;
    if (source) {
      state.sourceSeq++;
      this.activeSources = Math.max(0, this.activeSources - 1);
      source.onended = null;
      try { source.stop(); } catch { /* sudah berhenti */ }
      source.disconnect();
    }
    state.gainNode?.disconnect();
    state.panNode?.disconnect();
    state.gainNode = null;
    state.panNode = null;
  }

  /** Posisi mentah (boleh melewati durasi saat loop). */
  private rawOffset(state: SoundState): number {
    if (!state.source || !state.buffer || !this.context) return state.offset;
    const elapsed = Math.max(0, this.context.currentTime - state.startedAt)
      * state.spec.playbackSpeed;
    return state.offset + elapsed;
  }

  private currentOffset(state: SoundState): number {
    const position = this.rawOffset(state);
    const duration = state.buffer?.duration ?? 0;
    // Sesudah wrap, posisi tetap modulo walau Looped baru dimatikan
    // (source berhenti di batas loop berikutnya).
    if (duration > 0 && (state.spec.looped || state.wrapped)) {
      return position % duration;
    }
    return duration > 0 ? Math.min(position, duration) : position;
  }

  private maybeStart(state: SoundState): void {
    if (this.disposed) return;
    const wantsPlay = state.spec.playing && !state.spec.paused;
    if (!wantsPlay) {
      state.pendingPlay = false;
      return;
    }
    const located = this.locate(state);
    if (!located.eligible) {
      if (state.capWarning) {
        state.capWarning = false;
        this.emitWarning(state);
      }
      state.pendingPlay = true;
      state.offset = this.currentOffset(state);
      state.loopCount = 0;
      this.stopSource(state);
      state.status = 'stopped';
      return;
    }
    const context = this.ensureContext();
    if (!context || !state.buffer) {
      if (state.capWarning) {
        state.capWarning = false;
        this.emitWarning(state);
      }
      // Belum termuat / tanpa WebAudio: niat Playing tercatat,
      // source mulai saat buffer siap (refreshAsset memanggil lagi).
      state.pendingPlay = true;
      state.status = 'stopped';
      this.applyGainPan(state);
      return;
    }
    if (state.source) {
      this.applyGainPan(state);
      return;
    }
    if (this.activeSources >= MAX_CONCURRENT_SOURCES) {
      state.pendingPlay = true;
      state.status = 'stopped';
      state.capWarning = true;
      this.emitWarning(state);
      return;
    }
    state.pendingPlay = false;
    if (state.capWarning) {
      state.capWarning = false;
      this.emitWarning(state);
    }
    const source = context.createBufferSource();
    source.buffer = state.buffer;
    source.loop = state.spec.looped;
    source.playbackRate.value = state.spec.playbackSpeed;
    const gainNode = context.createGain();
    const panNode = context.createStereoPanner();
    source.connect(gainNode);
    gainNode.connect(panNode);
    panNode.connect(this.master ?? context.destination);
    state.source = source;
    state.sourceSeq++;
    this.activeSources++;
    state.gainNode = gainNode;
    state.panNode = panNode;
    const duration = state.buffer.duration;
    let offset = state.offset;
    if (duration > 0) offset = state.spec.looped ? offset % duration : Math.min(offset, duration);
    state.offset = offset;
    state.startedAt = context.currentTime;
    state.status = 'playing';
    source.onended = () => {
      if (state.source !== source) return;
      state.source = null;
      this.activeSources = Math.max(0, this.activeSources - 1);
      state.gainNode?.disconnect();
      state.panNode?.disconnect();
      state.gainNode = null;
      state.panNode = null;
      state.status = 'stopped';
      state.offset = 0;
      state.startOffset = 0;
      state.loopCount = 0;
      state.spec.playing = false;
      state.spec.paused = false;
      this.events.push({
        id: state.id, soundId: state.spec.soundId,
        kind: 'ended', timeLength: duration, sourceSeq: state.sourceSeq,
      });
      // Slot cap bebas: suara pending lain boleh mulai.
      for (const other of this.sounds.values()) {
        if (this.activeSources >= MAX_CONCURRENT_SOURCES) break;
        if (other.pendingPlay) this.maybeStart(other);
      }
    };
    this.applyGainPan(state);
    source.start(0, offset);
  }

  private pause(state: SoundState): void {
    state.offset = this.currentOffset(state);
    state.loopCount = 0;
    this.stopSource(state);
    state.status = 'paused';
    state.pendingPlay = false;
    if (state.capWarning) {
      state.capWarning = false;
      this.emitWarning(state);
    }
  }

  private stop(state: SoundState): void {
    this.stopSource(state);
    state.status = 'stopped';
    state.offset = 0;
    state.startOffset = 0;
    state.wrapped = false;
    state.loopCount = 0;
    state.pendingPlay = false;
    if (state.capWarning) {
      state.capWarning = false;
      this.emitWarning(state);
    }
  }

  // --- dirty lifecycle ---

  applyDirty(entries: readonly DirtyEntry[]): void {
    if (this.disposed) return;
    // Ancestry/kelas/attachment/group dulu supaya locate() memakai
    // rantai final batch ini.
    for (const entry of entries) {
      if (entry.changed.includes('Parent') || !this.parents.has(entry.id)) {
        this.parents.set(entry.id, entry.parentId ?? null);
      }
      this.classById.set(entry.id, entry.className);
      if (entry.className === 'Attachment' && entry.props.CFrame) {
        this.attachments.set(entry.id, {
          position: [...entry.props.CFrame.position] as [number, number, number],
          quaternion: quaternionFromRotation(entry.props.CFrame.rotation),
        });
      }
      if (entry.className === 'Model' && entry.changed.includes('PrimaryPart')) {
        if (entry.props.PrimaryPartId) this.modelPrimaryParts.set(entry.id, entry.props.PrimaryPartId);
        else this.modelPrimaryParts.delete(entry.id);
      }
      if (entry.className === 'SoundGroup' && entry.props.Sound) {
        this.groups.set(entry.id, clamp(finite(entry.props.Sound.volume, 0.5), 0, 10));
      }
      if (entry.className === 'SoundService' && entry.props.Sound?.rolloffScale !== undefined) {
        this.rolloffScale = clamp(finite(entry.props.Sound.rolloffScale, 1), 0, 100);
      }
    }
    for (const entry of entries) {
      if (entry.destroyed) {
        this.destroySubtree(entry.id);
        continue;
      }
      if (entry.className === 'Sound' && entry.props.Sound) {
        this.applySoundDirty(entry, entry.props.Sound);
      }
    }
    // Reparent ancestor / group volume / rolloff scale bisa mengubah
    // eligibility + gain semua suara: rekonsiliasi sekali per batch.
    for (const state of this.sounds.values()) {
      if (state.spec.playing && !state.spec.paused
        && (state.source || this.activeSources < MAX_CONCURRENT_SOURCES)) {
        this.maybeStart(state);
      } else if (state.spec.playing && !state.spec.paused && !state.source
        && state.buffer && this.locate(state).eligible) {
        state.pendingPlay = true;
        if (!state.capWarning) {
          state.capWarning = true;
          this.emitWarning(state);
        }
      }
      else if (!this.locate(state).eligible) {
        if (state.capWarning) {
          state.capWarning = false;
          this.emitWarning(state);
        }
        if (state.source) {
          state.offset = this.currentOffset(state);
          this.stopSource(state);
          state.status = state.spec.paused ? 'paused' : 'stopped';
          state.pendingPlay = state.spec.playing;
        }
      }
      this.applyGainPan(state);
    }
  }

  private applyOps(
    state: SoundState, ops: string[], props: SoundDirtyProps,
    assetChanged: boolean,
  ): boolean {
    const spec = state.spec;
    for (const op of ops) {
      if (op.startsWith('Seek:')) {
        const target = Math.max(0, finite(Number(op.slice(5)), 0));
        const wasPlaying = state.status === 'playing' && !!state.source;
        if (wasPlaying) this.stopSource(state);
        state.offset = target;
        state.startOffset = target;
        state.wrapped = false;
        state.loopCount = 0;
        if (wasPlaying) {
          state.status = 'stopped';
          this.maybeStart(state);
        }
      } else if (op === 'PlayingFalse'
        && !(ops.length === 1 && props.paused)) {
        // Playing=false mempertahankan TimePosition (beda Stop).
        spec.playing = false;
        spec.paused = false;
        state.offset = this.currentOffset(state);
        this.stopSource(state);
        state.status = 'stopped';
        state.pendingPlay = false;
        if (state.capWarning) {
          state.capWarning = false;
          this.emitWarning(state);
        }
      } else if (op === 'Stop' || op === 'PlayingFalse') {
        if (op === 'PlayingFalse' && props.paused && ops.length === 1) {
          // Echo replikasi Pause: offset dipertahankan.
          spec.playing = false;
          spec.paused = true;
          if (state.status === 'playing') this.pause(state);
          else state.status = 'paused';
          continue;
        }
        spec.playing = false;
        spec.paused = false;
        this.stop(state);
      } else if (op === 'Pause') {
        spec.playing = false;
        spec.paused = true;
        this.pause(state);
      } else if (op === 'Play' || op === 'Resume' || op === 'PlayingTrue') {
        const resume = op === 'Resume';
        if (op === 'Play' && state.source) {
          this.stopSource(state);
          state.status = 'stopped';
          state.offset = props.commands?.length
            ? state.startOffset
            : Math.max(0, finite(props.timePosition, 0));
          state.loopCount = 0;
        } else if (op === 'Play'
          && (state.status === 'stopped' || state.status === 'paused')) {
          state.offset = props.commands?.length
            ? state.startOffset
            : Math.max(0, finite(props.timePosition, state.offset));
        }
        spec.playing = true;
        spec.paused = false;
        if (assetChanged || !state.buffer) {
          this.refreshAsset(state);
          assetChanged = false;
        }
        this.maybeStart(state);
      }
    }
    return assetChanged;
  }

  private applySoundDirty(entry: DirtyEntry, props: SoundDirtyProps): void {
    let state = this.sounds.get(entry.id);
    if (!state) {
      state = this.createState(entry.id, entry.name, {
        soundId: props.soundId ?? '',
        volume: clamp(finite(props.volume, 0.5), 0, 10),
        playbackSpeed: clamp(finite(props.playbackSpeed, 1), 0.01, 20),
        looped: props.looped ?? false,
        playing: props.playing ?? false,
        paused: props.paused ?? false,
        timePosition: Math.max(0, finite(props.timePosition, 0)),
        rollOffMode: props.rollOffMode ?? 'Inverse',
        rollOffMinDistance: Math.max(0, finite(props.rollOffMinDistance, 10)),
        rollOffMaxDistance: Math.max(0, finite(props.rollOffMaxDistance, 10000)),
        soundGroupId: props.soundGroupId ?? null,
      });
      this.sounds.set(entry.id, state);
      this.refreshAsset(state, true);
      // Sound runtime Play->Pause dalam flush pertama: replay ops
      // supaya status host sama dengan Luau.
      if (props.commands && props.commands.length > 0) {
        this.applyOps(state, props.commands, props, false);
      }
      return;
    }
    state.name = entry.name;
    const changed = new Set(entry.changed);
    const spec = state.spec;
    let assetChanged = false;
    if (changed.has('SoundId') && props.soundId !== undefined) {
      if (props.soundId !== spec.soundId) {
        spec.soundId = props.soundId;
        // Alias ke URL sama mempertahankan source + timeline.
        if (this.assetUrl(props.soundId) !== state.bufferUrl) {
          state.offset = 0;
          state.startOffset = 0;
          state.loopCount = 0;
        }
      }
      // Set ulang ID sama = retry/announce ulang.
      assetChanged = true;
      if (this.assetUrl(spec.soundId) !== state.bufferUrl) {
        // Lepas source/buffer lama sebelum pitch/seek batch
        // menyentuh offset aset baru.
        this.refreshAsset(state);
        assetChanged = false;
      }
    }
    if (changed.has('Volume') && props.volume !== undefined) {
      spec.volume = clamp(finite(props.volume, spec.volume), 0, 10);
    }
    if (changed.has('PlaybackSpeed') && props.playbackSpeed !== undefined) {
      // Rebase offset mentah supaya posisi + hitungan loop kontinu.
      state.offset = this.rawOffset(state);
      if (this.context) state.startedAt = this.context.currentTime;
      spec.playbackSpeed = clamp(finite(props.playbackSpeed, spec.playbackSpeed), 0.01, 20);
      if (state.source) state.source.playbackRate.value = spec.playbackSpeed;
    }
    if (changed.has('Looped') && props.looped !== undefined) {
      if (spec.looped && !props.looped && state.buffer && state.source
        && state.buffer.duration > 0) {
        const loops = Math.floor(
          this.rawOffset(state) / state.buffer.duration);
        if (loops > 0) {
          state.wrapped = true;
          let emitted = 0;
          while (state.loopCount < loops && emitted < 16) {
            emitted++;
            state.loopCount++;
            this.events.push({
              id: state.id, soundId: state.spec.soundId, kind: 'didLoop',
              timeLength: state.buffer.duration,
              loopCount: state.loopCount, sourceSeq: state.sourceSeq,
            });
          }
        }
      }
      spec.looped = props.looped;
      if (state.source) state.source.loop = props.looped;
    }
    if (changed.has('RollOffMode') && props.rollOffMode) spec.rollOffMode = props.rollOffMode;
    if (changed.has('RollOffMinDistance') && props.rollOffMinDistance !== undefined) {
      spec.rollOffMinDistance = Math.max(0, finite(props.rollOffMinDistance, spec.rollOffMinDistance));
    }
    if (changed.has('RollOffMaxDistance') && props.rollOffMaxDistance !== undefined) {
      spec.rollOffMaxDistance = Math.max(0, finite(props.rollOffMaxDistance, spec.rollOffMaxDistance));
    }
    if (changed.has('SoundGroup')) {
      spec.soundGroupId = props.soundGroupId ?? null;
    }
    if (changed.has('TimePosition') && props.timePosition !== undefined
      && !(props.commands && props.commands.length > 0)) {
      const target = Math.max(0, finite(props.timePosition, 0));
      if (Math.abs(target - this.currentOffset(state)) > 1e-6) {
        const wasPlaying = state.status === 'playing' && !!state.source;
        if (wasPlaying) this.stopSource(state);
        state.offset = target;
        state.startOffset = target;
        state.wrapped = false;
        state.loopCount = 0;
        if (wasPlaying) {
          state.status = 'stopped';
          this.maybeStart(state);
        }
      }
    }
    // Operasi berurutan satu flush di-replay apa adanya
    // (Stop->Play restart, Play->Playing=false berhenti,
    // Stop->Play->Pause jeda di nol). Tanpa ops (replikasi /
    // dirty manual), transisi Playing generik yang berlaku.
    const hasOpKey = changed.has('Stop') || changed.has('Pause')
      || changed.has('Play') || changed.has('Resume') || changed.has('Playing')
      || changed.has('TimePosition');
    const ops = hasOpKey && props.commands && props.commands.length > 0
      ? props.commands
      : changed.has('Stop') ? ['Stop']
      : changed.has('Pause') ? ['Pause']
      : changed.has('Play') ? ['Play']
      : changed.has('Resume') ? ['Resume']
      : changed.has('Playing') && props.playing !== undefined
        ? [props.playing ? 'PlayingTrue' : 'PlayingFalse']
        : [];
    assetChanged = this.applyOps(state, ops, props, assetChanged);
    if (assetChanged) this.refreshAsset(state);
    this.applyGainPan(state);
  }

  private destroySubtree(rootId: string): void {
    const doomed = new Set<string>([rootId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [id, parentId] of this.parents) {
        if (parentId && doomed.has(parentId) && !doomed.has(id)) {
          doomed.add(id);
          grew = true;
        }
      }
    }
    for (const id of doomed) {
      const state = this.sounds.get(id);
      if (state) {
        state.loadGeneration++;
        this.stopSource(state);
        this.setBuffer(state, null);
        this.sounds.delete(id);
        this.releaseLoad(state.bufferUrl, state);
        if (state.bucket) this.options.onAccount?.(id, null, null);
        this.options.onWarning?.(id, null);
        this.options.onChange?.();
      }
      this.groups.delete(id);
      this.attachments.delete(id);
      this.modelPrimaryParts.delete(id);
      this.parents.delete(id);
      this.classById.delete(id);
    }
  }

  // --- frame update / statistik ---

  /**
   * Perbarui listener dari kamera; hitung ulang gain/pan semua
   * suara dan deteksi loop yang terlewati (DidLoop).
   */
  update(
    listener: readonly [number, number, number],
    right: readonly [number, number, number],
  ): void {
    if (this.disposed) return;
    this.listener = [...listener] as [number, number, number];
    const length = Math.hypot(right[0], right[1], right[2]);
    this.listenerRight = length > 1e-9
      ? [right[0] / length, right[1] / length, right[2] / length]
      : [1, 0, 0];
    // Voice pending (cap/storage) dicoba lagi tiap update supaya
    // slot yang bebas tidak menunggu dirty baru.
    if (this.activeSources < MAX_CONCURRENT_SOURCES) {
      for (const state of this.sounds.values()) {
        if (this.activeSources >= MAX_CONCURRENT_SOURCES) break;
        if (state.pendingPlay && state.spec.playing && !state.source
          && state.status !== 'paused') {
          this.maybeStart(state);
        }
      }
    }
    for (const state of this.sounds.values()) this.applyGainPan(state);
    // DidLoop: budget global 16/update dibagi round-robin antar
    // Sound supaya satu buffer sangat pendek tidak memonopoli.
    let didLoopBudget = 16;
    const looping = [...this.sounds.values()].filter((state) =>
      state.source && state.spec.looped && state.buffer
      && state.buffer.duration > 0);
    const start = looping.length > 0 ? this.didLoopCursor % looping.length : 0;
    const rotated = [...looping.slice(start), ...looping.slice(0, start)];
    let progressed = true;
    while (didLoopBudget > 0 && progressed) {
      progressed = false;
      for (const state of rotated) {
        if (didLoopBudget <= 0) break;
        const loops = Math.floor(this.rawOffset(state) / state.buffer!.duration);
        if (loops > 0) state.wrapped = true;
        if (state.loopCount < loops) {
          progressed = true;
          didLoopBudget--;
          state.loopCount++;
          this.events.push({
            id: state.id, soundId: state.spec.soundId, kind: 'didLoop',
            timeLength: state.buffer!.duration,
            loopCount: state.loopCount, sourceSeq: state.sourceSeq,
          });
        }
      }
    }
    this.didLoopCursor = start + 16;
  }

  loadedCount(): number {
    return this.loadedCounter;
  }

  private setBuffer(state: SoundState, buffer: SoundBufferLike | null): void {
    if (!!state.buffer !== !!buffer) {
      this.loadedCounter += buffer ? 1 : -1;
    }
    state.buffer = buffer;
  }

  stats(): SoundStats {
    const sounds = [...this.sounds.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((state): SoundStatsEntry => {
        // Snapshot murni: membaca statistik tidak menulis node.
        const { gain, pan, distance, spatial } = this.computeGainPan(state);
        return {
          id: state.id,
          name: state.name,
          loaded: !!state.buffer,
          playing: state.status === 'playing',
          paused: state.status === 'paused',
          spatial,
          distance: distance === null ? null : round6(distance),
          gain: round6(gain),
          pan: round6(pan),
          volume: state.spec.volume,
          groupVolume: this.groupVolume(state),
          playbackSpeed: state.spec.playbackSpeed,
          looped: state.spec.looped,
          timeLength: state.buffer ? round6(state.buffer.duration) : 0,
          timePosition: round6(this.currentOffset(state)),
        };
      });
    return {
      total: sounds.length,
      loaded: sounds.filter((s) => s.loaded).length,
      playing: sounds.filter((s) => s.playing).length,
      paused: sounds.filter((s) => s.paused).length,
      placeholders: [...this.sounds.values()].filter((s) => s.bucket === 'fallback').length,
      muted: this.muted,
      contextState: this.context?.state ?? 'unavailable',
      sounds,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const state of this.sounds.values()) {
      state.loadGeneration++;
      this.stopSource(state);
    }
    this.sounds.clear();
    this.loadedCounter = 0;
    this.bufferCache.clear();
    for (const controller of this.loadControllers.values()) controller.abort();
    this.loadControllers.clear();
    this.master?.disconnect();
    this.master = null;
    if (this.context?.close) void this.context.close().catch(() => {});
    this.context = null;
  }
}
