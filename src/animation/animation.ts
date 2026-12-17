import * as THREE from 'three';
import { isLocalAnimationPath } from '../bundle/localAssets';
import type { BundleAsset, BundleInstance } from '../bundle/validateBundle';
import type { AnimationDirtyProps, DirtyEntry } from '../luau/DataModel';
import {
  R15_LIMB_NAMES, R6_LIMB_NAMES,
  type AnimationPoseSample, type CharacterRig, type LimbName, type RigType,
} from '../character/avatar';
import { getBoolean, getCFrame, getEnumName, getNumber, getString } from '../render/typed';

/**
 * Animation/Animator/AnimationTrack/KeyframeSequence lokal
 * (slice15, ADR-0052).
 *
 * Sumber klip hanya dua, keduanya lokal:
 * 1. Manifest bundle: `Animation.AnimationId` -> aset
 *    `kind: "animation"` dengan `localPath` relatif/same-origin
 *    `.json` berisi dokumen KeyframeSequence (lihat
 *    `parseAnimationClip`). AnimationId cloud tanpa entri lokal
 *    menjadi placeholder ber-warning, tidak pernah di-fetch.
 * 2. Instance `KeyframeSequence`/`Keyframe`/`Pose`/
 *    `KeyframeMarker` authored di bundle atau dibuat runtime
 *    Luau, dimuat lewat `Animator:LoadAnimation(keyframeSequence)`
 *    (ekstensi lokal; di Studio klip yang sama di-upload lalu
 *    dirujuk AnimationId).
 *
 * Playback deterministik di host: waktu track hanya maju lewat
 * `update(dt)` (render loop) atau tepat sekali 0,5 detik saat
 * capture/proof dibekukan (`advanceCapture`), tidak pernah dari
 * jam dinding. Pose per anggota di-blend dari track yang bermain
 * menurut `Enum.AnimationPriority` (rendah dulu, tinggi menimpa
 * sebanding bobot) lalu menimpa pose prosedural rig sebanding
 * coverage. Nama pose R6 dipetakan ke segmen R15 dan sebaliknya
 * (rantai Upper/Lower/Hand dikomposisikan jadi satu anggota R6).
 * Pose `HumanoidRootPart` diabaikan: root digerakkan controller/
 * anchor NPC, bukan track.
 *
 * Track logis yang sama di konteks server+client (Animator +
 * sumber + ordinal load sama) adalah SATU track host; event host
 * diteruskan WorldBridge ke kedua record Luau-nya. Track hanya
 * maju + berpose bila Animator-nya descendant Workspace (atau
 * karakter lokal); di storage niat Playing ditahan seperti Sound.
 */

export type AnimationPriorityName =
  | 'Idle' | 'Movement' | 'Action' | 'Action2' | 'Action3' | 'Action4' | 'Core';

/** Urutan blend: nilai Enum.AnimationPriority terverifikasi Lune
 * (Idle 0, Movement 1, Action 2, Action2 3, Action3 4, Action4 5,
 * Core 1000); Core prioritas playback terendah. */
export const ANIMATION_PRIORITY_RANK: Record<AnimationPriorityName, number> = {
  // Core (nilai enum 1000) adalah prioritas playback terendah.
  Core: -1, Idle: 0, Movement: 1, Action: 2, Action2: 3, Action3: 4, Action4: 5,
};

export type PoseEasingStyleName =
  | 'Linear' | 'Constant' | 'Elastic' | 'Cubic' | 'Bounce' | 'CubicV2';
export type PoseEasingDirectionName = 'In' | 'Out' | 'InOut';

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const finite = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(value) ? value : fallback;
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

export interface ClipPose {
  name: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  weight: number;
  easingStyle: PoseEasingStyleName;
  easingDirection: PoseEasingDirectionName;
}
export interface ClipMarker { name: string; value: string }
export interface ClipKeyframe {
  time: number;
  name: string;
  poses: ClipPose[];
  markers: ClipMarker[];
}
export interface AnimationClipData {
  name: string;
  loop: boolean;
  priority: AnimationPriorityName;
  authoredHipHeight: number;
  length: number;
  keyframes: ClipKeyframe[];
}

const MAX_KEYFRAMES = 1024;
const MAX_POSES = 8192;
const MAX_MARKERS = 1024;
const MAX_CLIP_BYTES = 4 * 1024 * 1024;
export const MAX_ANIMATION_TRACKS = 256;
/** Maju deterministik sekali saat capture/proof dibekukan. */
export const ANIMATION_CAPTURE_ADVANCE_SECONDS = 0.5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function numArray(value: unknown, length: number): number[] | null {
  if (!Array.isArray(value) || value.length !== length) return null;
  return value.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? value as number[] : null;
}
function priorityName(value: unknown): AnimationPriorityName {
  return typeof value === 'string'
    && Object.hasOwn(ANIMATION_PRIORITY_RANK, value)
    ? value as AnimationPriorityName : 'Action';
}
function easingStyleName(value: unknown): PoseEasingStyleName {
  return value === 'Constant' || value === 'Elastic' || value === 'Cubic'
    || value === 'Bounce' || value === 'CubicV2' ? value : 'Linear';
}
function easingDirectionName(value: unknown): PoseEasingDirectionName {
  return value === 'Out' || value === 'InOut' ? value : 'In';
}

/** Kuaternion dari matriks rotasi row-major CFrame (9 nilai). */
export function quaternionFromRotation(r: readonly number[]): [number, number, number, number] {
  // Normalisasi skala dulu: komponen finite ekstrem (1e308)
  // tidak overflow trace menjadi NaN.
  const maxAbs = Math.max(...r.map((v) => Math.abs(v)), 1e-300);
  // Matriks rotasi valid (komponen <=1) tidak diubah; hanya
  // skala ekstrem invalid yang dinormalisasi anti-overflow.
  const scaled = maxAbs > 2 ? r.map((v) => v / maxAbs) : [...r];
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = scaled as number[];
  const trace = r00! + r11! + r22!;
  let q: [number, number, number, number];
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
  return length > 1e-9
    ? q.map((v) => v / length) as [number, number, number, number]
    : [0, 0, 0, 1];
}

function parsePose(value: unknown): ClipPose | null {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name) return null;
  const cframe = isRecord(value.cframe) ? value.cframe : {};
  const position = numArray(cframe.position ?? value.position ?? [0, 0, 0], 3);
  if (!position || position.some((n) => Math.abs(n) > 100)) return null;
  let quaternion: [number, number, number, number] = [0, 0, 0, 1];
  const rotation = cframe.rotation ?? value.rotation;
  const quat = cframe.quaternion ?? value.quaternion;
  if (rotation !== undefined) {
    const r = numArray(rotation, 9);
    if (!r) return null;
    quaternion = quaternionFromRotation(r);
  } else if (quat !== undefined) {
    const q = numArray(quat, 4);
    if (!q) return null;
    const qMax = Math.max(...q.map((n) => Math.abs(n)));
    if (!(qMax >= 1e-9)) return null;
    const scaledQ = q.map((n) => n / qMax);
    const length = Math.hypot(...scaledQ);
    quaternion = scaledQ.map((n) => n / length) as [number, number, number, number];
  }
  const weight = value.weight === undefined ? 1 : value.weight;
  if (typeof weight !== 'number' || !Number.isFinite(weight)) return null;
  return {
    name: value.name,
    position: position as [number, number, number],
    quaternion,
    weight: clamp(weight, 0, 2),
    easingStyle: easingStyleName(value.easingStyle),
    easingDirection: easingDirectionName(value.easingDirection),
  };
}

/**
 * Parse dokumen KeyframeSequence JSON manifest lokal:
 * `{ name?, loop?, priority?, authoredHipHeight?, keyframes: [
 * { time, name?, markers?: [{name, value?}], poses: [
 * { name, cframe?: {position, rotation[9]} | {position,
 * quaternion[4]}, weight?, easingStyle?, easingDirection?,
 * children?: [pose...] } ] } ] }`.
 * Pose bersarang diratakan (nama duplikat: yang terakhir menang).
 * Null bila struktur/cap tidak valid — pemanggil menjadikannya
 * placeholder ber-warning, bukan crash.
 */
export function parseAnimationClip(input: unknown): AnimationClipData | null {
  if (!isRecord(input) || !Array.isArray(input.keyframes)
    || input.keyframes.length === 0
    || input.keyframes.length > MAX_KEYFRAMES) return null;
  const keyframes: ClipKeyframe[] = [];
  let poseTotal = 0;
  let markerTotal = 0;
  for (const raw of input.keyframes) {
    if (!isRecord(raw) || typeof raw.time !== 'number'
      || !Number.isFinite(raw.time) || raw.time < 0 || raw.time > 3600) return null;
    if (!Array.isArray(raw.poses)) return null;
    const poses = new Map<string, ClipPose>();
    const walk = (list: unknown[]): boolean => {
      for (const entry of list) {
        const pose = parsePose(entry);
        if (!pose) return false;
        poseTotal++;
        if (poseTotal > MAX_POSES) return false;
        poses.set(pose.name, pose);
        if (isRecord(entry) && entry.children !== undefined) {
          if (!Array.isArray(entry.children) || !walk(entry.children)) return false;
        }
      }
      return true;
    };
    if (!walk(raw.poses)) return null;
    const markers: ClipMarker[] = [];
    if (raw.markers !== undefined) {
      if (!Array.isArray(raw.markers)) return null;
      for (const marker of raw.markers) {
        if (!isRecord(marker) || typeof marker.name !== 'string' || !marker.name) return null;
        markerTotal++;
        if (markerTotal > MAX_MARKERS) return null;
        markers.push({
          name: marker.name,
          value: typeof marker.value === 'string' ? marker.value : '',
        });
      }
    }
    keyframes.push({
      time: raw.time,
      name: typeof raw.name === 'string' ? raw.name : '',
      poses: [...poses.values()],
      markers,
    });
  }
  keyframes.sort((a, b) => a.time - b.time);
  return {
    name: typeof input.name === 'string' ? input.name : '',
    loop: input.loop !== false,
    priority: priorityName(input.priority),
    authoredHipHeight: clamp(finite(
      typeof input.authoredHipHeight === 'number' ? input.authoredHipHeight : undefined, 2), 0, 100),
    length: keyframes.at(-1)!.time,
    keyframes,
  };
}

/** Easing PoseEasingStyle (aproksimasi kurva Tween yang sama). */
export function poseEasing(
  style: PoseEasingStyleName, direction: PoseEasingDirectionName, t: number,
): number {
  const x = clamp(t, 0, 1);
  if (style === 'Constant') return x >= 1 ? 1 : 0;
  if (style === 'Linear') return x;
  const easeIn = (v: number): number => {
    switch (style) {
      case 'Cubic': case 'CubicV2': return v * v * v;
      case 'Elastic':
        return v === 0 || v === 1 ? v
          : -(2 ** (10 * (v - 1))) * Math.sin((v - 1.1) * 5 * Math.PI);
      case 'Bounce': {
        const out = (u: number): number => {
          if (u < 1 / 2.75) return 7.5625 * u * u;
          if (u < 2 / 2.75) return 7.5625 * (u -= 1.5 / 2.75) * u + 0.75;
          if (u < 2.5 / 2.75) return 7.5625 * (u -= 2.25 / 2.75) * u + 0.9375;
          return 7.5625 * (u -= 2.625 / 2.75) * u + 0.984375;
        };
        return 1 - out(1 - v);
      }
      default: return v;
    }
  };
  if (direction === 'Out') return 1 - easeIn(1 - x);
  if (direction === 'InOut') {
    return x < 0.5 ? easeIn(x * 2) / 2 : 1 - easeIn((1 - x) * 2) / 2;
  }
  return easeIn(x);
}

export interface SampledPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  weight: number;
}

/**
 * Sample klip pada waktu t: per nama pose interpolasi antar
 * keyframe yang memuat pose itu (ujung ditahan), easing dari pose
 * tujuan. Pose yang tidak muncul di keyframe mana pun absen.
 */
export function sampleClip(
  clip: AnimationClipData, time: number,
): Map<string, SampledPose> {
  const byName = new Map<string, { time: number; pose: ClipPose }[]>();
  for (const keyframe of clip.keyframes) {
    for (const pose of keyframe.poses) {
      const list = byName.get(pose.name) ?? [];
      list.push({ time: keyframe.time, pose });
      byName.set(pose.name, list);
    }
  }
  const out = new Map<string, SampledPose>();
  const t = clamp(finite(time, 0), 0, Math.max(clip.length, 0));
  for (const [name, entries] of byName) {
    let before = entries[0]!;
    let after = entries.at(-1)!;
    for (const entry of entries) {
      if (entry.time <= t) before = entry;
      if (entry.time >= t) { after = entry; break; }
    }
    const span = after.time - before.time;
    const raw = span > 1e-9 ? clamp((t - before.time) / span, 0, 1) : 1;
    const alpha = before === after ? 0
      : poseEasing(after.pose.easingStyle, after.pose.easingDirection, raw);
    const quaternion = new THREE.Quaternion(...before.pose.quaternion)
      .slerp(new THREE.Quaternion(...after.pose.quaternion), alpha);
    const position = new THREE.Vector3(...before.pose.position)
      .lerp(new THREE.Vector3(...after.pose.position), alpha);
    out.set(name, {
      position, quaternion,
      weight: before.pose.weight + (after.pose.weight - before.pose.weight) * alpha,
    });
  }
  return out;
}

/** Rantai nama pose sumber per anggota target rig. */
function poseChains(rigType: RigType): Map<LimbName, string[][]> {
  const chains = new Map<LimbName, string[][]>();
  if (rigType === 'R15') {
    for (const name of R15_LIMB_NAMES) chains.set(name, [[name]]);
    chains.set('UpperTorso', [['UpperTorso'], ['Torso']]);
    chains.set('LeftUpperArm', [['LeftUpperArm'], ['LeftArm']]);
    chains.set('RightUpperArm', [['RightUpperArm'], ['RightArm']]);
    chains.set('LeftUpperLeg', [['LeftUpperLeg'], ['LeftLeg']]);
    chains.set('RightUpperLeg', [['RightUpperLeg'], ['RightLeg']]);
  } else {
    for (const name of R6_LIMB_NAMES) chains.set(name, [[name]]);
    chains.set('Torso', [['Torso'], ['LowerTorso', 'UpperTorso']]);
    chains.set('LeftArm', [['LeftArm'], ['LeftUpperArm', 'LeftLowerArm', 'LeftHand']]);
    chains.set('RightArm', [['RightArm'], ['RightUpperArm', 'RightLowerArm', 'RightHand']]);
    chains.set('LeftLeg', [['LeftLeg'], ['LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot']]);
    chains.set('RightLeg', [['RightLeg'], ['RightUpperLeg', 'RightLowerLeg', 'RightFoot']]);
  }
  return chains;
}

export interface TrackSample {
  priority: AnimationPriorityName;
  /** Bobot track saat ini (fade x target), 0..2. */
  weight: number;
  seq: number;
  poses: Map<string, SampledPose>;
}

/**
 * Blend sample beberapa track jadi pose per anggota rig:
 * prioritas rendah diterapkan dulu, yang lebih tinggi menimpa
 * sebanding faktor bobotnya; coverage gabungan menentukan
 * seberapa penuh hasil menggantikan pose prosedural.
 */
export function blendTrackSamples(
  samples: readonly TrackSample[], rigType: RigType,
): Map<LimbName, AnimationPoseSample> {
  const sorted = [...samples].sort((a, b) =>
    ANIMATION_PRIORITY_RANK[a.priority] - ANIMATION_PRIORITY_RANK[b.priority]
    || a.seq - b.seq);
  const chains = poseChains(rigType);
  const out = new Map<LimbName, AnimationPoseSample>();
  for (const [limb, alternatives] of chains) {
    let quaternion = new THREE.Quaternion();
    let position = new THREE.Vector3();
    let coverage = 0;
    for (const sample of sorted) {
      const chain = alternatives.find((names) =>
        names.some((name) => sample.poses.has(name)));
      if (!chain) continue;
      // Komposisi rantai segmen (R15 -> R6): q = q1*q2*q3,
      // p = p1 + q1*p2 + q1*q2*p3; segmen absen = identitas.
      let chainQuat = new THREE.Quaternion();
      let chainPos = new THREE.Vector3();
      let chainWeight = 0;
      for (const name of chain) {
        const pose = sample.poses.get(name);
        if (!pose) continue;
        chainWeight = Math.max(chainWeight, pose.weight);
        chainPos.add(pose.position.clone().applyQuaternion(chainQuat));
        chainQuat.multiply(pose.quaternion);
      }
      const factor = clamp(sample.weight, 0, 1) * clamp(chainWeight, 0, 1);
      if (factor <= 0) continue;
      // Pose gabungan ternormalisasi (bukan pra-diskala bobot):
      // rig men-slerp prosedural -> pose ini sebanding coverage,
      // jadi bobot tidak diterapkan dua kali.
      const nextCoverage = coverage + (1 - coverage) * factor;
      const alpha = factor / nextCoverage;
      quaternion.slerp(chainQuat, alpha);
      position.lerp(chainPos, alpha);
      coverage = nextCoverage;
    }
    if (coverage > 0) out.set(limb, { quaternion, position, coverage });
  }
  return out;
}

export type AnimationBucket = 'rendered' | 'fallback' | 'nonRendered';
export type LoadAnimationClip = (
  url: string, asset: BundleAsset, signal: AbortSignal,
) => Promise<unknown>;

export interface AnimationEvent {
  /** Record Luau tujuan (server+client track logis yang sama,
   * atau Animation untuk 'loaded'). */
  ids: string[];
  animatorId: string | null;
  kind: 'played' | 'stopped' | 'ended' | 'didLoop' | 'rejected'
    | 'keyframeReached' | 'markerReached' | 'sync' | 'loaded';
  name?: string;
  value?: string;
  loopCount?: number;
  generation: number;
  timePosition: number;
  length: number;
  isPlaying: boolean;
  speed: number;
  looped: boolean;
  priority: AnimationPriorityName;
  weightCurrent: number;
  weightTarget: number;
  fadeTime: number;
  fadeTo: number;
  eligible: boolean;
  trackKey: string;
  playSession: number;
  seq: number;
  revision: number;
  ackById: Record<string, number>;
  trackUid: number;
}

export interface AnimationStatsTrack {
  ids: string[];
  name: string;
  animatorId: string;
  sourceKind: 'animation' | 'keyframeSequence';
  playing: boolean;
  timePosition: number;
  length: number;
  speed: number;
  looped: boolean;
  priority: AnimationPriorityName;
  weightCurrent: number;
  weightTarget: number;
  rigType: RigType | null;
}
export interface AnimationStats {
  total: number;
  loaded: number;
  placeholders: number;
  tracks: number;
  playing: number;
  captureFrozen: boolean;
  animations: { id: string; name: string; animationId: string; loaded: boolean }[];
  trackList: AnimationStatsTrack[];
  rigs: {
    rigType: RigType;
    pose: Record<string, {
      coverage: number; rotationX: number;
      quaternion: [number, number, number, number];
      position: [number, number, number];
    }>;
  }[];
}

export interface LocalAnimationsOptions {
  resolve?: (localPath: string) => string;
  loadClip?: LoadAnimationClip;
  /** Rig pemilik Animator (rantai ancestor id dari Animator ke root). */
  resolveRig?: (animatorId: string, ancestorIds: readonly string[]) => CharacterRig | null;
  onAccount?: (id: string, bucket: AnimationBucket | null, warning: string | null) => void;
  onWarning?: (id: string, code: string | null) => void;
  onChange?: () => void;
}

interface AnimNode {
  id: string;
  className: string;
  name: string;
  parentId: string | null;
  spec: AnimationDirtyProps;
}
interface AnimationState {
  id: string;
  name: string;
  animationId: string;
  bucket: AnimationBucket | null;
  warning: string | null;
  clip: AnimationClipData | null;
  status: 'loaded' | 'loading' | 'placeholder' | 'failed';
  generation: number;
}
/** Niat posisi batas awal sesi Play: awal/ujung klip atau detik
 * eksplisit di tengah. Disimpan sebagai niat, bukan detik klip
 * saat Play, supaya swap klip berdurasi beda sebelum eligible
 * resolve ke posisi klip aktual, bukan posisi basi klip lama. */
type StartBoundaryIntent =
  | { kind: 'start' }
  | { kind: 'end' }
  | { kind: 'at'; time: number };
interface TrackState {
  key: string;
  ids: Set<string>;
  name: string;
  animatorId: string;
  sourceId: string;
  sourceKind: 'animation' | 'keyframeSequence';
  ordinal: number;
  seq: number;
  clip: AnimationClipData | null;
  playing: boolean;
  stopping: boolean;
  time: number;
  speed: number;
  looped: boolean;
  priority: AnimationPriorityName;
  weightCurrent: number;
  weightTarget: number;
  fadeFrom: number;
  fadeTo: number;
  fadeTime: number;
  fadeElapsed: number;
  generation: number;
  playSession: number;
  lastEligible: boolean | null;
  pendingReverseStart: boolean;
  pendingStartSpeed: number;
  /** Niat batas awal sesi Play yang ditunda karena Animator
   * belum eligible (held di storage); satu entry per sesi,
   * resolve ke klip aktual dan fire tepat sekali saat
   * eligible. Null = tidak tertunda. */
  pendingStartBoundary: StartBoundaryIntent | null;
  revision: number;
  ackById: Map<string, number>;
  pendingCommands: string[];
  pendingLoopedAtPlay: boolean | null;
  uid: number;
  coldStopped: boolean;
  loopedTouched: boolean;
  priorityTouched: boolean;
  loopCount: number;
  syncAccumulator: number;
  rig: CharacterRig | null;
}

const ANIMATION_CLASSES = new Set([
  'Animation', 'Animator', 'AnimationController', 'AnimationTrack',
  'KeyframeSequence', 'Keyframe', 'Pose', 'KeyframeMarker',
]);

async function defaultLoadClip(
  url: string, signal: AbortSignal,
): Promise<unknown> {
  const resolved = new URL(url, globalThis.location?.href ?? 'http://localhost/');
  if (globalThis.location && resolved.origin !== globalThis.location.origin) {
    throw new Error('URL animasi bukan same-origin');
  }
  const response = await fetch(resolved, {
    credentials: 'same-origin', redirect: 'error', signal,
  });
  if (!response.ok) throw new Error(`animasi HTTP ${response.status}`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('animasi tanpa body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_CLIP_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('animasi melebihi batas ukuran');
    }
    chunks.push(value);
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(data)) as unknown;
}

function specFromInstance(inst: BundleInstance): AnimationDirtyProps {
  const spec: AnimationDirtyProps = {};
  if (inst.className === 'Animation') {
    spec.animationId = getString(inst, 'AnimationId') ?? '';
  } else if (inst.className === 'KeyframeSequence') {
    spec.looped = getBoolean(inst, 'Loop') ?? true;
    spec.priority = getEnumName(inst, 'Priority') ?? 'Action';
    spec.authoredHipHeight = getNumber(inst, 'AuthoredHipHeight') ?? 2;
  } else if (inst.className === 'Keyframe') {
    spec.time = getNumber(inst, 'Time') ?? 0;
  } else if (inst.className === 'Pose') {
    const cf = getCFrame(inst);
    if (cf) spec.cframe = { position: cf.position, rotation: cf.rotation };
    spec.weight = getNumber(inst, 'Weight') ?? 1;
    spec.easingStyle = getEnumName(inst, 'EasingStyle') ?? 'Linear';
    spec.easingDirection = getEnumName(inst, 'EasingDirection') ?? 'In';
  } else if (inst.className === 'KeyframeMarker') {
    spec.value = getString(inst, 'Value') ?? '';
  }
  return spec;
}

export class LocalAnimations {
  private readonly assetsById: Map<string, BundleAsset>;
  private readonly options: LocalAnimationsOptions;
  private readonly nodes = new Map<string, AnimNode>();
  private readonly children = new Map<string, Set<string>>();
  private readonly animations = new Map<string, AnimationState>();
  private readonly tracks = new Map<string, TrackState>();
  private readonly trackKeyById = new Map<string, string>();
  private readonly clipCache = new Map<string, Promise<AnimationClipData | null>>();
  private readonly loadControllers = new Map<string, AbortController>(); // per URL
  private readonly events: AnimationEvent[] = [];
  private readonly appliedRigs = new Set<CharacterRig>();
  private nextSeq = 0;
  private captureFrozen = false;
  private captureAdvanced = false;
  private advanceSignalBudget = 0;
  private readonly playedEventByTrack = new Map<string, AnimationEvent>();
  private readonly coalescedEventByTrack = new Map<string, AnimationEvent>();
  private readonly pendingSyncByTrack = new Map<string, AnimationEvent>();
  private readonly rejectedIds = new Set<string>();
  private eventSeq = 0;
  private nextTrackUid = 0;
  private rejectedEvent: AnimationEvent | null = null;
  private readonly pendingStartReady = new Set<TrackState>();
  private inApplyDirty = false;
  private readonly clampReady = new Set<TrackState>();
  private applyingPendingCommands = false;
  private readonly dirtyKeyframeRoots = new Set<string>();
  private readonly editedKeyframeRoots = new Set<string>();
  private readonly pendingDestroyOwners = new Set<string>();
  private readonly ksClipCache = new Map<string, AnimationClipData | null>();
  private disposed = false;
  readonly jobs: Promise<void>[] = [];

  constructor(
    bundle: { instances: BundleInstance[]; assets: BundleAsset[] },
    options: LocalAnimationsOptions = {},
  ) {
    this.assetsById = new Map(bundle.assets.map((a) => [a.assetId, a]));
    this.options = options;
    for (const inst of bundle.instances) {
      this.storeNode({
        id: inst.id, className: inst.className, name: inst.name,
        parentId: inst.parentId ?? null, spec: specFromInstance(inst),
      });
    }
    for (const inst of bundle.instances) {
      if (inst.className !== 'Animation') continue;
      const state: AnimationState = {
        id: inst.id, name: inst.name,
        animationId: getString(inst, 'AnimationId') ?? '',
        bucket: null, warning: null, clip: null,
        status: 'placeholder', generation: 0,
      };
      this.animations.set(inst.id, state);
      this.refreshAnimationAsset(state);
    }
  }

  // --- node/topologi ---

  private storeNode(node: AnimNode, previousParentId?: string | null): void {
    const old = this.nodes.get(node.id);
    const previous = previousParentId !== undefined
      ? previousParentId : old?.parentId;
    if (previous != null && previous !== node.parentId) {
      this.children.get(previous)?.delete(node.id);
    }
    this.nodes.set(node.id, node);
    if (node.parentId != null) {
      const siblings = this.children.get(node.parentId) ?? new Set<string>();
      siblings.add(node.id);
      this.children.set(node.parentId, siblings);
    }
  }

  private removeNode(id: string): void {
    const node = this.nodes.get(id);
    if (!node) return;
    if (node.parentId != null) this.children.get(node.parentId)?.delete(id);
    this.children.delete(id);
    this.nodes.delete(id);
  }

  private ancestorIds(id: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    let cursor: string | null = id;
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor);
      out.push(cursor);
      cursor = this.nodes.get(cursor)?.parentId ?? null;
    }
    return out;
  }

  /** Animator eligible: descendant Workspace / karakter lokal. */
  private eligible(animatorId: string): boolean {
    for (const id of this.ancestorIds(animatorId)) {
      if (id === 'character:local' || id.startsWith('character:local/')) return true;
      if (this.nodes.get(id)?.className === 'Workspace') return true;
    }
    return false;
  }

  // --- klip manifest ---

  private account(state: AnimationState, bucket: AnimationBucket | null,
    warning: string | null): void {
    if (state.bucket === bucket && state.warning === warning) return;
    state.bucket = bucket;
    state.warning = warning;
    this.options.onAccount?.(state.id, bucket, warning);
    this.options.onChange?.();
  }

  loadedCount(): number {
    return [...this.animations.values()].filter((s) => s.status === 'loaded').length;
  }

  private refreshAnimationAsset(state: AnimationState): void {
    const generation = ++state.generation;
    // Load URL bersama tidak di-abort per-Animation (Animation
    // lain bisa menunggu promise cache yang sama); hasil basi
    // dibuang guard generasi, abort hanya saat dispose.
    state.clip = null;
    const asset = state.animationId ? this.assetsById.get(state.animationId) : undefined;
    const valid = asset !== undefined && !asset.placeholder
      && (asset.kind === 'animation' || asset.kind === undefined)
      && isLocalAnimationPath(asset.localPath);
    if (!valid) {
      state.status = 'placeholder';
      this.account(state, 'fallback', 'animation-placeholder');
      this.syncTracksForAnimation(state, true);
      this.refreshPose();
      return;
    }
    state.status = 'loading';
    this.account(state, 'rendered', null);
    // Swap AnimationId: klip lama berhenti berpose selama load
    // klip baru pending, bukan menunggu settle.
    this.syncTracksForAnimation(state, true);
    this.refreshPose();
    const url = this.options.resolve
      ? this.options.resolve(asset.localPath!) : asset.localPath!;
    let cached = this.clipCache.get(url);
    if (!cached) {
      const controller = new AbortController();
      this.loadControllers.set(url, controller);
      const load = this.options.loadClip
        ? this.options.loadClip(url, asset, controller.signal)
        : defaultLoadClip(url, controller.signal);
      cached = Promise.resolve(load).then((raw) => {
        const clip = parseAnimationClip(raw);
        if (!clip) throw new Error('dokumen KeyframeSequence tidak valid');
        return clip;
      });
      this.clipCache.set(url, cached);
      // Kegagalan tidak di-cache selamanya: AnimationId sama yang
      // di-set ulang boleh mencoba lagi.
      void cached.catch(() => {
        if (this.clipCache.get(url) === cached) this.clipCache.delete(url);
      });
      void cached.then(
        () => this.loadControllers.delete(url),
        () => this.loadControllers.delete(url));
    }
    const job = cached.then((clip) => {
      if (this.disposed || state.generation !== generation
        || this.animations.get(state.id) !== state) return;
      state.clip = clip;
      state.status = 'loaded';
      this.account(state, 'rendered', null);
      this.options.onChange?.();
      this.syncTracksForAnimation(state);
      this.refreshPose();
    }).catch(() => {
      if (this.disposed || state.generation !== generation
        || this.animations.get(state.id) !== state) return;
      state.clip = null;
      state.status = 'failed';
      this.account(state, 'fallback', 'animation-load-failed');
      this.options.onChange?.();
      this.syncTracksForAnimation(state);
      this.refreshPose();
    });
    this.jobs.push(job);
  }

  /** Posisi awal cold-load (manifest/KS kosong) diselesaikan
   * saat klip pertama tiba, sama seperti warm Play. */
  private applyPendingStart(track: TrackState): void {
    if (!track.pendingReverseStart || !track.clip) return;
    if (track.playing) {
      const loopedAtPlay = track.pendingLoopedAtPlay ?? track.clip.loop;
      if (!loopedAtPlay && track.clip.length > 0) {
        if (track.pendingStartSpeed < 0 && track.time <= 0) {
          track.time = track.clip.length;
        } else if (track.pendingStartSpeed > 0
          && track.time >= track.clip.length) {
          track.time = 0;
        }
      }
      // Klip tiba saat Animator held: batas awal tetap ditunda
      // sampai eligible, bukan fire saat load selesai.
      this.startBoundary(track, track.time);
    }
    track.pendingReverseStart = false;
    this.emit(track, 'sync');
  }

  private syncTracksForAnimation(state: AnimationState, invalidate = false): void {
    for (const track of this.tracks.values()) {
      if (track.sourceKind !== 'animation' || track.sourceId !== state.id) continue;
      if (invalidate && track.clip !== state.clip) track.generation++;
      // Niat batas awal tertunda dipertahankan melewati
      // swap/load klip: sesi belum pernah eligible, jadi tetap
      // fire tepat sekali saat eligible, resolve ke posisi
      // klip aktual (durasi boleh beda dari klip saat Play).
      track.clip = state.clip;
      if (track.clip) {
        // Klip manifest baru termuat: Loop/Priority klip menjadi
        // nilai track kecuali script sudah mengubahnya eksplisit.
        if (!track.loopedTouched) track.looped = track.clip.loop;
        if (!track.priorityTouched) track.priority = track.clip.priority;
        track.time = clamp(track.time, 0, Math.max(track.clip.length, 0));
        this.applyPendingStart(track);
        // Load selesai sesudah Animator eligible (reparent saat
        // pending): batas awal tertunda fire sekarang, sekali.
        this.flushStartBoundary(track);
      }
      this.emit(track, 'sync');
    }
  }

  // --- klip KeyframeSequence authored/runtime ---

  private clipFromKeyframeSequence(id: string): AnimationClipData | null {
    if (this.inApplyDirty && this.ksClipCache.has(id)) {
      return this.ksClipCache.get(id) ?? null;
    }
    const clip = this.parseKeyframeSequence(id);
    if (this.inApplyDirty) this.ksClipCache.set(id, clip);
    return clip;
  }

  private parseKeyframeSequence(id: string): AnimationClipData | null {
    const root = this.nodes.get(id);
    if (!root || root.className !== 'KeyframeSequence') return null;
    const keyframes: ClipKeyframe[] = [];
    let poseTotal = 0;
    let markerTotal = 0;
    const collectPoses = (parentId: string, into: Map<string, ClipPose>): boolean => {
      for (const childId of this.children.get(parentId) ?? []) {
        const child = this.nodes.get(childId);
        if (!child || child.className !== 'Pose') continue;
        poseTotal++;
        if (poseTotal > MAX_POSES) return false;
        const cf = child.spec.cframe;
        into.set(child.name, {
          name: child.name,
          position: cf?.position ?? [0, 0, 0],
          quaternion: cf ? quaternionFromRotation(cf.rotation) : [0, 0, 0, 1],
          weight: clamp(finite(child.spec.weight, 1), 0, 2),
          easingStyle: easingStyleName(child.spec.easingStyle),
          easingDirection: easingDirectionName(child.spec.easingDirection),
        });
        if (!collectPoses(childId, into)) return false;
      }
      return true;
    };
    for (const childId of this.children.get(id) ?? []) {
      const child = this.nodes.get(childId);
      if (!child || child.className !== 'Keyframe') continue;
      const time = finite(child.spec.time, 0);
      if (time < 0 || time > 3600) return null;
      const poses = new Map<string, ClipPose>();
      if (!collectPoses(childId, poses)) return null;
      const markers: ClipMarker[] = [];
      for (const markerId of this.children.get(childId) ?? []) {
        const marker = this.nodes.get(markerId);
        if (marker?.className === 'KeyframeMarker') {
          markerTotal++;
          if (markerTotal > MAX_MARKERS) return null;
          markers.push({ name: marker.name, value: marker.spec.value ?? '' });
        }
      }
      keyframes.push({ time, name: child.name, poses: [...poses.values()], markers });
      if (keyframes.length > MAX_KEYFRAMES) return null;
    }
    if (keyframes.length === 0) return null;
    keyframes.sort((a, b) => a.time - b.time);
    return {
      name: root.name,
      loop: root.spec.looped !== false,
      priority: priorityName(root.spec.priority),
      authoredHipHeight: clamp(finite(root.spec.authoredHipHeight, 2), 0, 100),
      length: keyframes.at(-1)!.time,
      keyframes,
    };
  }

  private rebuildKeyframeTracks(
    changedId: string, previousAncestors: readonly string[] = [],
    changedKeys: readonly string[] | undefined = undefined,
  ): void {
    // KS yang subtree-nya berubah: ancestor KeyframeSequence dari
    // node berubah (atau node itu sendiri), termasuk rantai lama
    // sebelum reparent (RemoveKeyframe/pindah antar-sequence).
    const roots = new Set<string>();
    for (const id of [...this.ancestorIds(changedId), ...previousAncestors]) {
      if (this.nodes.get(id)?.className === 'KeyframeSequence') roots.add(id);
    }
    if (roots.size === 0) return;
    // Parse klip sekali per root di akhir batch, bukan per
    // entry x track.
    // Reparent/rename root KS sendiri tidak mengubah isi klip:
    // jangan invalidasi event track yang sedang antre.
    const rootOnlyMove = roots.has(changedId)
      && changedKeys !== undefined
      && changedKeys.every((key) => key === 'Parent' || key === 'Name');
    for (const root of roots) {
      this.dirtyKeyframeRoots.add(root);
      if (!rootOnlyMove) this.editedKeyframeRoots.add(root);
      this.ksClipCache.delete(root);
    }
    for (const track of this.tracks.values()) {
      if (track.sourceKind !== 'keyframeSequence'
        || !roots.has(track.sourceId)) continue;
      this.clampReady.add(track);
      if (track.pendingReverseStart) this.pendingStartReady.add(track);
    }
    if (!this.inApplyDirty) this.finalizeKeyframeRoots();
  }

  private finalizeKeyframeRoots(): void {
    if (this.dirtyKeyframeRoots.size === 0) return;
    const roots = [...this.dirtyKeyframeRoots];
    const edited = new Set(this.editedKeyframeRoots);
    this.dirtyKeyframeRoots.clear();
    this.editedKeyframeRoots.clear();
    for (const root of roots) {
      const hasTrack = [...this.tracks.values()].some((track) =>
        track.sourceKind === 'keyframeSequence'
        && track.sourceId === root);
      if (!hasTrack) continue;
      const clip = this.clipFromKeyframeSequence(root);
      for (const track of this.tracks.values()) {
        if (track.sourceKind !== 'keyframeSequence'
          || track.sourceId !== root) continue;
        const initializing = track.clip === null && clip !== null;
        if (edited.has(root) && !initializing) track.generation++;
        track.clip = clip;
        this.emit(track, 'sync');
      }
    }
  }

  // --- event host -> Luau ---

  private emit(track: TrackState, kind: AnimationEvent['kind'],
    extra: Partial<AnimationEvent> = {}): void {
    // Budget antrean global: banjir marker/keyframe (Play berulang
    // di t=0) tidak mengantrekan jutaan event ke bridge.
    if ((kind === 'markerReached' || kind === 'keyframeReached')
      && this.events.length >= 4096) return;
    const event: AnimationEvent = {
      ids: [...track.ids],
      animatorId: track.animatorId,
      kind,
      generation: track.generation,
      timePosition: track.time,
      length: track.clip?.length ?? 0,
      isPlaying: track.playing && !track.stopping,
      speed: track.speed,
      looped: track.looped,
      priority: track.priority,
      weightCurrent: round6(track.weightCurrent),
      weightTarget: round6(track.weightTarget),
      fadeTime: round6(Math.max(track.fadeTime - track.fadeElapsed, 0)),
      fadeTo: round6(track.stopping ? 0 : track.weightTarget),
      eligible: this.eligible(track.animatorId),
      trackKey: track.key,
      playSession: track.playSession,
      seq: ++this.eventSeq,
      revision: track.revision,
      ackById: Object.fromEntries(track.ackById),
      trackUid: track.uid,
      ...extra,
    };
    if (kind === 'didLoop' && this.events.length >= 4096) return;
    if (kind === 'played' || kind === 'stopped' || kind === 'ended'
      || kind === 'sync') {
      // Koaleskan event state berulang per track O(1) lewat
      // indeks: antrean diperbarui ke snapshot terakhir di tempat.
      const index = kind === 'played'
        ? this.playedEventByTrack : this.coalescedEventByTrack;
      const indexKey = kind === 'stopped' || kind === 'ended'
        ? `${kind}|${track.uid}|${track.playSession}`
        : `${kind}|${track.uid}`;
      const existing = index.get(indexKey);
      if (existing && (kind !== 'sync'
        || this.events.at(-1) === existing)) {
        Object.assign(existing, event);
        return;
      }
      if (kind === 'sync' && this.events.length >= 4096) {
        // Snapshot state tidak hilang saat antrean marker penuh:
        // dikirim sesudah drain berikutnya.
        this.pendingSyncByTrack.set(String(track.uid), event);
        return;
      }
      index.set(indexKey, event);
    }
    this.events.push(event);
  }

  drainEvents(): AnimationEvent[] {
    // Id tujuan diperluas saat drain: record pasangan yang baru
    // terdaftar dalam flush yang sama tetap menerima fan-out.
    this.playedEventByTrack.clear();
    this.coalescedEventByTrack.clear();
    this.rejectedEvent = null;
    const pendingSync = [...this.pendingSyncByTrack.values()];
    this.pendingSyncByTrack.clear();
    return [...this.events.splice(0), ...pendingSync].map((event) => {
      const track = this.tracks.get(event.trackKey);
      return track && track.uid === event.trackUid
        ? { ...event, ids: [...track.ids] } : event;
    });
  }

  /** Event basi (generasi berubah oleh Play/Stop/Seek baru, atau
   * track sudah hilang) tidak diteruskan ke Luau. */
  validateEvent(event: AnimationEvent): boolean {
    if (event.kind === 'loaded' || event.kind === 'rejected') return true;
    const track = this.tracks.get(event.trackKey);
    if (!track || track.uid !== event.trackUid
      || !event.ids.some((id) => track.ids.has(id))) return false;
    if (track.generation === event.generation) return true;
    // Event terminal sesi yang sama tidak dibatalkan edit klip
    // dari callback marker; sesi lama sesudah Play baru dibuang.
    if ((event.kind === 'stopped' || event.kind === 'ended')
      && event.playSession === track.playSession) return true;
    // Played fan-out ke konteks pasangan tidak boleh hilang
    // karena Seek sesudah Play dalam flush yang sama; tapi
    // Played basi sesudah Stop tetap dibuang.
    return event.kind === 'played' && track.playing && !track.stopping
      && event.playSession === track.playSession;
  }

  // --- perintah track ---

  private startFade(track: TrackState, to: number, fadeTime: number): void {
    track.fadeFrom = track.weightCurrent;
    track.fadeTo = to;
    track.fadeTime = clamp(finite(fadeTime, 0.1), 0, 10);
    track.fadeElapsed = 0;
    if (track.fadeTime <= 0) track.weightCurrent = to;
  }

  private fireAtTime(track: TrackState, time: number): void {
    if (!track.clip || this.events.length >= 4096) return;
    for (const keyframe of track.clip.keyframes) {
      if (keyframe.time !== time) continue;
      if (keyframe.name && keyframe.name !== 'Keyframe') {
        this.emit(track, 'keyframeReached', { name: keyframe.name });
      }
      for (const marker of keyframe.markers) {
        this.emit(track, 'markerReached', { name: marker.name, value: marker.value });
      }
    }
  }

  /** Tangkap niat batas awal dari posisi mulai terhadap klip
   * saat Play: 0 = awal, length = ujung (mis. reverse
   * non-loop), di antaranya detik eksplisit. */
  private startBoundaryIntent(
    track: TrackState, time: number,
  ): StartBoundaryIntent {
    const length = track.clip?.length ?? 0;
    if (time <= 0) return { kind: 'start' };
    if (length > 0 && time >= length) return { kind: 'end' };
    return { kind: 'at', time };
  }

  /** Resolve niat ke posisi klip aktual saat fire dan pindahkan
   * track ke posisi itu: swap durasi beda saat held tidak
   * meninggalkan posisi/marker basi klip lama. Posisi tengah
   * eksplisit tetap detik absolut, di-clamp ke klip aktual. */
  private resolveStartBoundary(
    track: TrackState, intent: StartBoundaryIntent,
  ): number {
    const length = Math.max(track.clip?.length ?? 0, 0);
    const time = intent.kind === 'start' ? 0
      : intent.kind === 'end' ? length
        : clamp(intent.time, 0, length);
    track.time = time;
    return time;
  }

  /** Batas awal sesi Play (keyframe/marker di posisi mulai):
   * fire langsung hanya bila Animator eligible; saat held
   * ditunda sebagai satu entry niat — Play berulang tidak
   * menumpuk dan tidak menggeser posisi awal sesi. */
  private startBoundary(track: TrackState, time: number): void {
    if (this.eligible(track.animatorId)) {
      const pending = track.pendingStartBoundary;
      if (pending === null) {
        this.fireAtTime(track, time);
      } else if (track.clip) {
        track.pendingStartBoundary = null;
        this.fireAtTime(track, this.resolveStartBoundary(track, pending));
      }
      // Klip sedang swap/load: niat tetap tertunda sampai klip
      // aktual tiba, bukan dibuang atau fire di detik basi.
    } else if (track.pendingStartBoundary === null) {
      track.pendingStartBoundary = this.startBoundaryIntent(track, time);
    }
  }

  /** Fire batas awal tertunda tepat sekali saat eligible,
   * resolve niat terhadap klip aktual saat itu. */
  private flushStartBoundary(track: TrackState): void {
    if (track.pendingStartBoundary === null || !track.clip
      || !track.playing || track.stopping
      || !this.eligible(track.animatorId)) return;
    const intent = track.pendingStartBoundary;
    track.pendingStartBoundary = null;
    this.fireAtTime(track, this.resolveStartBoundary(track, intent));
  }

  private play(track: TrackState, fadeTime: number, weight: number, speed: number): void {
    track.revision++;
    track.generation++;
    const length = track.clip?.length ?? 0;
    if (!track.playing || track.stopping) {
      track.playSession++;
      if (this.events.length > 4096) {
        // Kompaksi terminal sesi lama supaya antrean berbatas.
        for (let i = this.events.length - 1; i >= 0; i--) {
          const event = this.events[i]!;
          if ((event.kind === 'stopped' || event.kind === 'ended')
            && event.trackUid === track.uid
            && event.playSession < track.playSession) {
            this.events.splice(i, 1);
            this.coalescedEventByTrack.delete(
              `${event.kind}|${event.trackUid}|${event.playSession}`);
          }
        }
      }
      // KS dalam batch dirty: klip bisa parsial; posisi awal
      // difinalisasi akhir batch, tanpa koreksi parsial.
      const deferStart = !track.clip
        || (track.sourceKind === 'keyframeSequence' && this.inApplyDirty
          && !this.applyingPendingCommands);
      if (!deferStart && length > 0 && !track.looped) {
        if (speed > 0 && track.time >= length) track.time = 0;
        if (speed < 0 && track.time <= 0) track.time = length;
      }
      track.pendingReverseStart = deferStart;
      track.pendingStartSpeed = speed;
      track.pendingLoopedAtPlay = track.sourceKind === 'keyframeSequence'
        || track.loopedTouched ? track.looped : null;
      if (deferStart && track.clip) this.pendingStartReady.add(track);
      track.pendingStartBoundary = null;
      track.loopCount = 0;
    }
    track.playing = true;
    track.stopping = false;
    track.coldStopped = false;
    track.speed = clamp(finite(speed, 1), -10, 10);
    track.weightTarget = clamp(finite(weight, 1), 0, 2);
    this.startFade(track, track.weightTarget, fadeTime);
    this.emit(track, 'played');
    if (!track.pendingReverseStart) this.startBoundary(track, track.time);
  }

  private stop(track: TrackState, fadeTime: number): void {
    track.revision++;
    if (track.pendingReverseStart || !track.clip) {
      track.coldStopped = true;
    }
    track.pendingReverseStart = false;
    track.pendingStartBoundary = null;
    this.pendingStartReady.delete(track);
    if (!track.playing && !track.stopping) {
      track.weightCurrent = 0;
      this.emit(track, 'sync');
      return;
    }
    track.generation++;
    track.stopping = true;
    this.startFade(track, 0, fadeTime);
    if (track.fadeTime <= 0) this.finishStop(track);
    else this.emit(track, 'sync');
  }

  private finishStop(track: TrackState): void {
    track.pendingStartBoundary = null;
    track.playing = false;
    track.stopping = false;
    track.weightCurrent = 0;
    track.fadeTime = 0; track.fadeElapsed = 0; track.fadeTo = 0;
    track.time = 0;
    this.emit(track, 'stopped');
    this.emit(track, 'ended');
  }

  private applyCommand(track: TrackState, command: string): void {
    const parts = command.split(':');
    const arg = (index: number, fallback: number) =>
      finite(Number(parts[index]), fallback);
    switch (parts[0]) {
      case 'Play': this.play(track, arg(1, 0.1), arg(2, 1), arg(3, 1)); break;
      case 'Stop': this.stop(track, arg(1, 0.1)); break;
      case 'AdjustSpeed':
        track.revision++;
        track.speed = clamp(arg(1, 1), -10, 10);
        this.emit(track, 'sync');
        break;
      case 'AdjustWeight': {
        track.revision++;
        track.weightTarget = clamp(arg(1, 1), 0, 2);
        if (track.playing && !track.stopping) {
          this.startFade(track, track.weightTarget, arg(2, 0.1));
        }
        this.emit(track, 'sync');
        break;
      }
      case 'Seek': {
        track.revision++;
        track.generation++;
        track.pendingReverseStart = false;
        // Seek memindahkan posisi: batas awal sesi tidak lagi
        // di posisi mulai, jangan fire saat eligible nanti.
        track.pendingStartBoundary = null;
        track.time = track.clip
          ? clamp(arg(1, 0), 0, track.clip.length)
          : Math.max(0, arg(1, 0));
        this.emit(track, 'sync');
        break;
      }
      case 'SetLooped':
        track.revision++;
        track.looped = parts[1] === 'true';
        track.loopedTouched = true;
        this.emit(track, 'sync');
        break;
      case 'SetPriority':
        track.revision++;
        track.priority = priorityName(parts[1]);
        track.priorityTouched = true;
        this.emit(track, 'sync');
        break;
      default: break;
    }
  }

  // --- dirty Luau ---

  applyDirty(entries: readonly DirtyEntry[]): void {
    if (this.disposed) return;
    this.inApplyDirty = true;
    this.ksClipCache.clear();
    try {
      this.applyDirtyInner(entries);
    } finally {
      this.inApplyDirty = false;
      this.ksClipCache.clear();
    }
  }

  private applyDirtyInner(entries: readonly DirtyEntry[]): void {
    let poseDirty = false;
    for (const entry of entries) {
      const spec = entry.props.Animation;
      if (entry.destroyed) {
        this.destroyEntry(entry.id, entry.className);
        poseDirty = true;
        continue;
      }
      const old = this.nodes.get(entry.id);
      const previousParentId = old?.parentId;
      const previousAncestors = old ? this.ancestorIds(entry.id) : [];
      const applies = (key: string) =>
        !old || !entry.changed || entry.changed.includes(key);
      const node: AnimNode = old ?? {
        id: entry.id, className: entry.className, name: entry.name,
        parentId: entry.parentId, spec: {},
      };
      node.className = entry.className;
      if (applies('Name')) node.name = entry.name;
      if (applies('Parent')) node.parentId = entry.parentId;
      if (spec && ANIMATION_CLASSES.has(entry.className)) {
        // Merge per-property: hanya key yang benar-benar ditulis.
        const keyMap: Record<string, keyof AnimationDirtyProps> = {
          AnimationId: 'animationId', Loop: 'looped', Looped: 'looped',
          Priority: 'priority', AuthoredHipHeight: 'authoredHipHeight',
          Time: 'time', CFrame: 'cframe', Weight: 'weight',
          EasingStyle: 'easingStyle', EasingDirection: 'easingDirection',
          Value: 'value',
        };
        for (const [changedKey, specKey] of Object.entries(keyMap)) {
          if (applies(changedKey) && spec[specKey] !== undefined) {
            (node.spec as Record<string, unknown>)[specKey] = spec[specKey];
          }
        }
        if (!old) Object.assign(node.spec, spec);
      }
      this.storeNode(node, previousParentId);

      if (entry.className === 'Animation') {
        let state = this.animations.get(entry.id);
        if (!state) {
          state = {
            id: entry.id, name: entry.name,
            animationId: spec?.animationId ?? '',
            bucket: null, warning: null, clip: null,
            status: 'placeholder', generation: 0,
          };
          this.animations.set(entry.id, state);
          this.refreshAnimationAsset(state);
        } else {
          state.name = node.name;
          if (spec?.animationId !== undefined && applies('AnimationId')
            && (spec.animationId !== state.animationId
              || state.status === 'failed'
              || state.status === 'placeholder')) {
            state.animationId = spec.animationId;
            this.refreshAnimationAsset(state);
          }
        }
      } else if (entry.className === 'AnimationTrack' && spec) {
        this.applyTrackDirty(entry, spec, applies);
        poseDirty = true;
      } else if (entry.className === 'KeyframeSequence'
        || entry.className === 'Keyframe' || entry.className === 'Pose'
        || entry.className === 'KeyframeMarker') {
        this.rebuildKeyframeTracks(entry.id, previousAncestors, entry.changed);
        poseDirty = true;
      } else if (applies('Parent')) {
        // Ancestor pindah masuk/keluar Workspace mengubah
        // eligibility Animator di subtree-nya.
        poseDirty = true;
      }
    }
    // Cold start KS difinalisasi sesudah seluruh batch subtree
    // diterapkan, bukan pada klip parsial entry pertama.
    for (const ownerId of this.pendingDestroyOwners) {
      this.cleanupDestroyOwner(ownerId);
    }
    this.pendingDestroyOwners.clear();
    this.finalizeKeyframeRoots();
    for (const track of this.clampReady) {
      if (track.clip) {
        track.time = clamp(track.time, 0, Math.max(track.clip.length, 0));
      }
      this.emit(track, 'sync');
      if (track.pendingCommands.length > 0) {
        const commands = track.pendingCommands.splice(0);
        this.applyingPendingCommands = true;
        try {
          for (const command of commands) {
            this.applyCommand(track, command);
          }
        } finally {
          this.applyingPendingCommands = false;
        }
      }
    }
    this.clampReady.clear();
    for (const track of this.pendingStartReady) {
      this.applyPendingStart(track);
    }
    this.pendingStartReady.clear();
    for (const track of this.tracks.values()) {
      const eligible = this.eligible(track.animatorId);
      // Reparent masuk (satu entry ancestor pun) memulai sesi
      // held: batas awal tertunda fire sekali, sebelum sync
      // transisi eligibility.
      if (eligible) this.flushStartBoundary(track);
      if (track.lastEligible !== null && track.lastEligible !== eligible) {
        this.emit(track, 'sync');
      }
      track.lastEligible = eligible;
    }
    if (poseDirty) this.refreshPose();
  }

  private applyTrackDirty(
    entry: DirtyEntry, spec: AnimationDirtyProps,
    applies: (key: string) => boolean,
  ): void {
    if (this.rejectedIds.has(entry.id)) return;
    let key = this.trackKeyById.get(entry.id);
    let track = key ? this.tracks.get(key) : undefined;
    let existed = track !== undefined;
    if (!track) {
      if (!spec.animatorId || !spec.sourceId || !spec.sourceKind) return;
      key = `${spec.animatorId}|${spec.sourceKind}|${spec.sourceId}|${spec.ordinal ?? 0}`;
      track = this.tracks.get(key);
      existed = track !== undefined;
      if (!track) {
        if (this.tracks.size >= MAX_ANIMATION_TRACKS) {
          this.options.onWarning?.(spec.animatorId, 'animation-cap');
          this.rejectedIds.add(entry.id);
          // Rekonsiliasi record Luau optimistis: satu event
          // batch untuk semua penolakan dalam antrean ini.
          if (this.rejectedEvent) {
            this.rejectedEvent.ids.push(entry.id);
          } else {
            this.rejectedEvent = {
              ids: [entry.id], animatorId: spec.animatorId,
              kind: 'rejected', generation: 0, timePosition: 0,
              length: 0, isPlaying: false, speed: 1, looped: true,
              priority: 'Action', weightCurrent: 0, weightTarget: 0,
              fadeTime: 0, fadeTo: 0, eligible: false,
              trackKey: '', playSession: 0, seq: ++this.eventSeq, revision: 0,
              ackById: {}, trackUid: 0,
            };
            this.events.push(this.rejectedEvent);
          }
          return;
        }
        const clip = spec.sourceKind === 'animation'
          ? this.animations.get(spec.sourceId)?.clip ?? null
          : null;
        if (spec.sourceKind === 'keyframeSequence') {
          this.dirtyKeyframeRoots.add(spec.sourceId);
        }
        track = {
          key, ids: new Set(), name: entry.name,
          animatorId: spec.animatorId, sourceId: spec.sourceId,
          sourceKind: spec.sourceKind, ordinal: spec.ordinal ?? 0,
          seq: this.nextSeq++, clip,
          playing: false, stopping: false, time: 0,
          speed: spec.speed ?? 1,
          // Sumber Animation: Loop/Priority klip manifest menang
          // atas default Luau; sumber KeyframeSequence: snapshot
          // Luau sudah membawa Loop/Priority KS-nya.
          looped: spec.commands?.some((c) => c.startsWith('SetLooped:'))
            ? spec.sourceLoop ?? clip?.loop ?? true
            : spec.sourceKind === 'animation'
              ? clip?.loop ?? spec.looped ?? true
              : spec.looped ?? clip?.loop ?? true,
          priority: priorityName(
            spec.commands?.some((c) => c.startsWith('SetPriority:'))
              ? spec.sourcePriority ?? clip?.priority
              : spec.sourceKind === 'animation'
                ? clip?.priority ?? spec.priority
                : spec.priority ?? clip?.priority),
          weightCurrent: 0, weightTarget: spec.weightTarget ?? 1,
          fadeFrom: 0, fadeTo: 0, fadeTime: 0, fadeElapsed: 0,
          generation: 0, playSession: 0, lastEligible: null,
          pendingReverseStart: false, pendingStartSpeed: 1,
          pendingStartBoundary: null, revision: 0,
          ackById: new Map(), pendingCommands: [], pendingLoopedAtPlay: null,
          uid: ++this.nextTrackUid, coldStopped: false,
          loopedTouched: false, priorityTouched: false,
          loopCount: 0, syncAccumulator: 0, rig: null,
        };
        this.tracks.set(key, track);
      }
      const isNewId = !track.ids.has(entry.id);
      track.ids.add(entry.id);
      this.trackKeyById.set(entry.id, key);
      if (spec.commandRevision !== undefined) {
        track.ackById.set(entry.id, Math.max(
          track.ackById.get(entry.id) ?? 0, spec.commandRevision));
      }
      if (isNewId) this.emit(track, 'sync');
    }
    if (spec.commandRevision !== undefined) {
      track.ackById.set(entry.id, Math.max(
        track.ackById.get(entry.id) ?? 0, spec.commandRevision));
    }
    track.name = entry.name;
    // Snapshot awal track baru membawa default Luau; hanya tulis
    // eksplisit script (ada di changed) yang menimpa klip.
    if (spec.looped !== undefined && entry.changed?.includes('Looped')
      && !(spec.commands?.some((c) => c.startsWith('SetLooped:')))) {
      track.looped = spec.looped;
      track.loopedTouched = true;
    }
    if (spec.priority !== undefined && entry.changed?.includes('Priority')
      && !(spec.commands?.some((c) => c.startsWith('SetPriority:')))) {
      track.priority = priorityName(spec.priority);
      track.priorityTouched = true;
    }
    if (!existed && spec.speed !== undefined && applies('Speed')
      && !(spec.commands?.some((c) => c.startsWith('Play:')
        || c.startsWith('AdjustSpeed:')))) {
      track.speed = clamp(spec.speed, -10, 10);
    }
    if (this.inApplyDirty && !this.applyingPendingCommands
      && track.sourceKind === 'keyframeSequence'
      && (spec.commands?.length ?? 0) > 0) {
      // Command KS dijalankan akhir batch sesudah subtree final,
      // urutan asli dipertahankan.
      track.pendingCommands.push(...(spec.commands ?? []));
      this.clampReady.add(track);
    } else {
      for (const command of spec.commands ?? []) {
        this.applyCommand(track, command);
      }
    }
    if (entry.changed?.includes('Looped')
      || entry.changed?.includes('Priority')) {
      this.emit(track, 'sync');
    }
  }

  private cleanupDestroyOwner(id: string): void {
    for (const track of [...this.tracks.values()]) {
      const chain = this.ancestorIds(track.animatorId);
      if (track.animatorId === id || chain.includes(id)) {
        this.removeTrack(track);
      }
    }
  }

  private destroyEntry(id: string, className: string): void {
    this.rejectedIds.delete(id);
    if (className === 'Animation') {
      const state = this.animations.get(id);
      if (state) {
        state.generation++;
        this.animations.delete(id);
        this.account(state, null, null);
      }
    }
    if (className === 'Animator' || className === 'AnimationController'
      || className === 'Humanoid') {
      // Cleanup ancestor ditunda akhir batch: Animator bisa
      // dipindah keluar owner lama dalam batch yang sama.
      if (this.inApplyDirty) this.pendingDestroyOwners.add(id);
      else this.cleanupDestroyOwner(id);
    }
    const key = this.trackKeyById.get(id);
    if (key) {
      const track = this.tracks.get(key);
      this.trackKeyById.delete(id);
      if (track) {
        track.ids.delete(id);
        if (track.ids.size === 0) this.removeTrack(track);
      }
    }
    if (className === 'KeyframeSequence' || className === 'Keyframe'
      || className === 'Pose' || className === 'KeyframeMarker') {
      // Rebuild sesudah node hilang: track sumber KS ini kehilangan
      // klip/pose yang hancur, bukan mempertahankan salinan basi.
      const roots = new Set<string>();
      for (const ancestor of this.ancestorIds(id)) {
        if (this.nodes.get(ancestor)?.className === 'KeyframeSequence') {
          roots.add(ancestor);
        }
      }
      this.removeNode(id);
      for (const root of roots) {
      this.dirtyKeyframeRoots.add(root);
      this.editedKeyframeRoots.add(root);
      this.ksClipCache.delete(root);
    }
      for (const track of this.tracks.values()) {
        if (track.sourceKind === 'keyframeSequence'
          && roots.has(track.sourceId)) {
          this.clampReady.add(track);
          if (track.pendingReverseStart) this.pendingStartReady.add(track);
        }
      }
      if (!this.inApplyDirty) this.finalizeKeyframeRoots();
      return;
    }
    this.removeNode(id);
  }

  private removeTrack(track: TrackState): void {
    track.generation++;
    this.tracks.delete(track.key);
    for (const id of track.ids) this.trackKeyById.delete(id);
  }

  // --- playback ---

  setCaptureMode(frozen: boolean): void {
    if (this.captureFrozen === frozen) return;
    this.captureFrozen = frozen;
    if (!frozen) this.captureAdvanced = false;
  }

  /** Capture/proof: maju tepat sekali 0,5 detik, lalu beku.
   * Render sebelum script LoadAnimation+Play ter-flush tidak
   * mengonsumsi jatah advance-nya. */
  advanceCapture(): void {
    if (!this.captureFrozen || this.captureAdvanced || this.disposed) return;
    const playing = [...this.tracks.values()].filter(
      (track) => track.playing && !track.coldStopped
        && this.eligible(track.animatorId));
    if (!playing.some((track) => track.clip)) return;
    // Track manifest yang masih loading menahan jatah advance
    // (pose proof tidak bergantung urutan I/O); placeholder/
    // gagal tidak memblokir track lain yang siap.
    const pending = playing.some((track) => !track.clip
      && track.sourceKind === 'animation'
      && this.animations.get(track.sourceId)?.status === 'loading');
    if (pending) return;
    this.captureAdvanced = true;
    this.advance(ANIMATION_CAPTURE_ADVANCE_SECONDS);
  }

  update(dt: number): void {
    if (this.disposed || this.captureFrozen) return;
    this.advance(clamp(finite(dt, 0), 0, 1));
  }

  private advance(dt: number): void {
    if (dt <= 0) { this.refreshPose(); return; }
    this.advanceSignalBudget = 4096;
    for (const track of [...this.tracks.values()]) {
      if (!track.playing) continue;
      if (!this.eligible(track.animatorId)) continue;
      // Jaring pengaman jalur eligibility di luar dirty:
      // batas awal sebelum gerak tick ini, tepat sekali.
      this.flushStartBoundary(track);
      // Fade bobot linear deterministik. Fade stop yang selesai
      // di tick ini tetap memproses gerak sampai batas fade,
      // supaya marker tidak bergantung pembagian tick.
      let moveDt = track.coldStopped ? 0 : dt;
      let finishAfterMove = false;
      if (track.fadeTime > 0 && track.fadeElapsed < track.fadeTime) {
        const remaining = track.fadeTime - track.fadeElapsed;
        track.fadeElapsed = Math.min(track.fadeTime, track.fadeElapsed + dt);
        const alpha = track.fadeElapsed / track.fadeTime;
        track.weightCurrent = track.fadeFrom
          + (track.fadeTo - track.fadeFrom) * alpha;
        if (alpha >= 1 && track.stopping) {
          moveDt = remaining;
          finishAfterMove = true;
        }
      }
      if (track.coldStopped) {
        if (finishAfterMove) this.finishStop(track);
        continue;
      }
      const length = track.clip?.length ?? 0;
      if (!(length >= 1e-9)) {
        if (finishAfterMove) this.finishStop(track);
        else if (track.clip && !track.looped && !track.stopping) {
          track.playing = false;
          track.weightCurrent = 0;
          track.fadeTime = 0; track.fadeElapsed = 0; track.fadeTo = 0;
          this.emit(track, 'stopped');
          this.emit(track, 'ended');
        }
        continue;
      }
      const from = track.time;
      let to = from + track.speed * moveDt;
      let ended = false;
      let wraps = 0;
      let boundaryIndex: number | null = null;
      const rawTo = to;
      if (track.looped && length > 0) {
        const index = Math.round(to / length);
        const boundary = index * length;
        if (Math.abs(to - boundary) < length * 1e-12
          && from !== boundary
          && (from - boundary) * (to - boundary) <= 0) {
          boundaryIndex = index;
          to = boundary;
        }
      }
      if (track.looped) {
        if (track.speed >= 0) {
          if (boundaryIndex !== null) {
            wraps = boundaryIndex - Math.floor(from / length)
              + (from === length && to > from ? 1 : 0);
          } else {
            let kStart = Math.floor(from / length) + 1;
            while (kStart * length <= from) kStart++;
            let kEnd = Math.floor(to / length);
            while (kEnd * length > to) kEnd--;
            wraps = Math.max(0, kEnd - kStart + 1)
              + (from === length && to > from ? 1 : 0);
          }
        } else {
          const kMin = boundaryIndex !== null
            ? (rawTo < boundaryIndex * length
              ? boundaryIndex : boundaryIndex + 1)
            : Number.isInteger(to / length)
              ? to / length + 1 : Math.ceil(to / length);
          const kMax = from === length
            ? 0 : Math.floor(from / length);
          wraps = Math.max(0, kMax - kMin + 1);
        }
        if (boundaryIndex !== null) {
          const boundary = boundaryIndex * length;
          const crossed = track.speed >= 0
            ? rawTo >= boundary : rawTo <= boundary;
          if (!crossed || rawTo === boundary) {
            to = 0;
          } else {
            const remainder = rawTo - boundary;
            to = remainder >= 0
              ? remainder % length
              : length + remainder;
            if (to >= length) to = length * (1 - Number.EPSILON);
          }
        }
        else if (track.speed !== 0 && rawTo !== from
          && (wraps > 0 || to < 0 || to >= length)) {
          const remainder = to % length;
          to = remainder >= 0 ? remainder : length + remainder;
          if (to >= length) to = length * (1 - Number.EPSILON);
        }
      } else if (to >= length && track.speed > 0) {
        to = length; ended = true;
      } else if (to <= 0 && track.speed < 0) {
        to = 0; ended = true;
      }
      const fireTo = !track.looped && ended ? to
        : boundaryIndex === null ? rawTo
        : track.speed >= 0
          ? Math.max(rawTo, boundaryIndex * length)
          : Math.min(rawTo, boundaryIndex * length);
      const eventsBefore = this.events.length;
      let wrapsEmitted = 0;
      this.fireCrossed(track, from, fireTo, wraps > 0 ? () => {
        if (wrapsEmitted >= wraps) return;
        wrapsEmitted++;
        track.loopCount++;
        this.emit(track, 'didLoop',
          { loopCount: track.loopCount, timePosition: 0 });
      } : undefined);
      const signaled = this.events.length > eventsBefore;
      track.time = to;
      while (wrapsEmitted < wraps
        && this.events.length < 4096) {
        wrapsEmitted++;
        track.loopCount++;
        this.emit(track, 'didLoop',
          { loopCount: track.loopCount, timePosition: 0 });
      }
      if (wrapsEmitted < wraps) {
        track.loopCount += wraps - wrapsEmitted;
        wrapsEmitted = wraps;
      }
      if (finishAfterMove) {
        this.finishStop(track);
      } else if (ended && !track.stopping) {
        track.playing = false;
        track.weightCurrent = 0;
        track.fadeTime = 0; track.fadeElapsed = 0; track.fadeTo = 0;
        this.emit(track, 'stopped');
        this.emit(track, 'ended');
      } else {
        track.syncAccumulator += dt;
        if (signaled || wraps > 0 || track.syncAccumulator >= 0.25) {
          track.syncAccumulator = 0;
          this.emit(track, 'sync');
        }
      }
    }
    this.refreshPose();
  }

  /** Marker/keyframe bernama yang dilewati interval gerak,
   * termasuk wrap loop, multi-putaran, dan urutan mundur.
   * Posisi kejadian dihitung tanpa wrap (from + speed*dt) lalu
   * diurutkan searah gerak; total event per tick dibatasi. */
  private fireCrossed(
    track: TrackState, from: number, rawTo: number,
    onWrap?: () => void,
  ): void {
    if (!track.clip || track.speed === 0 || rawTo === from) return;
    if (this.advanceSignalBudget <= 0) return;
    const length = track.clip.length;
    if (!(length >= 1e-9)) return;
    const forward = track.speed > 0;
    const occurrences: { at: number; keyframe: ClipKeyframe }[] = [];
    const signalKeyframes = track.clip.keyframes.filter((keyframe) =>
      (keyframe.name && keyframe.name !== 'Keyframe')
      || keyframe.markers.length > 0);
    if (track.looped) {
      // Traversal searah playback (putaran luar, keyframe dalam)
      // supaya budget memotong prefix kejadian yang benar.
      const ordered = [...signalKeyframes].sort((a, b) =>
        forward ? a.time - b.time : b.time - a.time);
      let kStart = forward
        ? Math.floor((from - length) / length)
        : Math.ceil((from + length) / length);
      let kEnd = forward
        ? Math.ceil(rawTo / length)
        : Math.floor(rawTo / length);
      if (!Number.isFinite(kStart) || !Number.isFinite(kEnd)) return;
      if (Math.abs(kEnd - kStart) > 8192) {
        kEnd = kStart + (forward ? 8192 : -8192);
      }
      const step = forward ? 1 : -1;
      outer: for (let k = kStart; forward ? k <= kEnd : k >= kEnd; k += step) {
        for (const keyframe of ordered) {
          const at = keyframe.time === 0 ? k * length
            : keyframe.time === length ? (k + 1) * length
            : keyframe.time + k * length;
          const crossed = forward
            ? (at > from
              || (at === from && keyframe.time === 0
                && from === length))
              && at <= rawTo
            : (at < from
              || (at === from && keyframe.time === length
                && from !== length
                && Number.isInteger(from / length)))
              && at >= rawTo
              && !(keyframe.time === length && at === rawTo
                && at !== from);
          if (!crossed) continue;
          occurrences.push({ at, keyframe });
          if (occurrences.length >= 4096) break outer;
        }
      }
    } else {
      for (const keyframe of signalKeyframes) {
        const crossed = forward
          ? keyframe.time > from && keyframe.time <= rawTo
          : keyframe.time < from && keyframe.time >= rawTo;
        if (crossed) occurrences.push({ at: keyframe.time, keyframe });
      }
      occurrences.sort((a, b) => forward ? a.at - b.at : b.at - a.at);
    }
    let nextBoundaryIndex = track.looped
      ? (forward
        ? (from === length ? 1 : Math.floor(from / length) + 1)
        : from === length ? 0
          : Number.isInteger(from / length)
            ? from / length : Math.ceil(from / length) - 1)
      : null;
    let nextBoundary = nextBoundaryIndex === null
      ? null : nextBoundaryIndex * length;
    for (const { at, keyframe } of occurrences) {
      if (this.advanceSignalBudget <= 0) break;
      while (onWrap && nextBoundary !== null
        && (forward
          ? at > nextBoundary
            || (at === nextBoundary && keyframe.time === 0)
          : at < nextBoundary
            || (at === nextBoundary && keyframe.time === length))) {
        onWrap();
        nextBoundaryIndex! += forward ? 1 : -1;
        nextBoundary = nextBoundaryIndex! * length;
      }
      const eventTime = track.looped
        ? (keyframe.time === length ? 0 : keyframe.time)
        : keyframe.time;
      if (keyframe.name && keyframe.name !== 'Keyframe') {
        this.emit(track, 'keyframeReached',
          { name: keyframe.name, timePosition: eventTime });
        this.advanceSignalBudget--;
      }
      for (const marker of keyframe.markers) {
        if (this.advanceSignalBudget <= 0) break;
        this.emit(track, 'markerReached',
          { name: marker.name, value: marker.value, timePosition: eventTime });
        this.advanceSignalBudget--;
      }
    }
  }

  /** Hitung ulang pose semua rig dari state track saat ini. */
  refreshPose(): void {
    if (this.disposed) return;
    const byRig = new Map<CharacterRig, TrackSample[]>();
    for (const track of this.tracks.values()) {
      track.rig = null;
      if (!track.playing || track.coldStopped || !track.clip
        || track.weightCurrent <= 0) continue;
      if (!this.eligible(track.animatorId)) continue;
      const rig = this.options.resolveRig?.(
        track.animatorId, this.ancestorIds(track.animatorId)) ?? null;
      if (!rig || rig.disposed) continue;
      track.rig = rig;
      const list = byRig.get(rig) ?? [];
      list.push({
        priority: track.priority,
        weight: track.weightCurrent,
        seq: track.seq,
        poses: sampleClip(track.clip, track.time),
      });
      byRig.set(rig, list);
    }
    for (const rig of [...this.appliedRigs]) {
      if (!byRig.has(rig)) {
        if (!rig.disposed) rig.setAnimationPose(null);
        this.appliedRigs.delete(rig);
      }
    }
    for (const [rig, samples] of byRig) {
      rig.setAnimationPose(blendTrackSamples(samples, rig.rigType));
      this.appliedRigs.add(rig);
    }
  }

  stats(): AnimationStats {
    const rigs: AnimationStats['rigs'] = [];
    const seenRigs = new Set<CharacterRig>();
    for (const track of this.tracks.values()) {
      if (!track.rig || seenRigs.has(track.rig)) continue;
      seenRigs.add(track.rig);
      const samples: TrackSample[] = [];
      for (const other of this.tracks.values()) {
        if (other.rig === track.rig && other.clip && other.playing) {
          samples.push({
            priority: other.priority, weight: other.weightCurrent,
            seq: other.seq, poses: sampleClip(other.clip, other.time),
          });
        }
      }
      const pose: AnimationStats['rigs'][number]['pose'] = {};
      for (const [limb, sample] of blendTrackSamples(samples, track.rig.rigType)) {
        const euler = new THREE.Euler().setFromQuaternion(sample.quaternion);
        pose[limb] = {
          coverage: round6(sample.coverage),
          rotationX: round6(euler.x),
          quaternion: sample.quaternion.toArray().map(round6) as
            [number, number, number, number],
          position: sample.position.toArray().map(round6) as [number, number, number],
        };
      }
      rigs.push({ rigType: track.rig.rigType, pose });
    }
    return {
      total: this.animations.size,
      loaded: this.loadedCount(),
      placeholders: [...this.animations.values()]
        .filter((s) => s.status === 'placeholder' || s.status === 'failed').length,
      tracks: this.tracks.size,
      playing: [...this.tracks.values()].filter((t) => t.playing).length,
      captureFrozen: this.captureFrozen,
      animations: [...this.animations.values()].map((s) => ({
        id: s.id, name: s.name, animationId: s.animationId,
        loaded: s.status === 'loaded',
      })),
      trackList: [...this.tracks.values()].map((t) => ({
        ids: [...t.ids], name: t.name, animatorId: t.animatorId,
        sourceKind: t.sourceKind,
        playing: t.playing && !t.stopping,
        timePosition: round6(t.time),
        length: round6(t.clip?.length ?? 0),
        speed: t.speed, looped: t.looped, priority: t.priority,
        weightCurrent: round6(t.weightCurrent),
        weightTarget: round6(t.weightTarget),
        rigType: t.rig?.rigType ?? null,
      })),
      rigs,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const controller of this.loadControllers.values()) controller.abort();
    this.loadControllers.clear();
    for (const rig of this.appliedRigs) {
      if (!rig.disposed) rig.setAnimationPose(null);
    }
    this.appliedRigs.clear();
    this.tracks.clear();
    this.events.length = 0;
  }
}
