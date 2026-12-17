/**
 * ParticleEmitter / Beam / Trail runtime (ADR-0049, slice12) +
 * Fire / Smoke / Sparkles preset lokal (ADR-0056, slice19).
 * Tiga kelas preset memakai mesin partikel yang sama: properti
 * authored Roblox (Color/SecondaryColor/Heat/Size, Opacity/
 * RiseVelocity, SparkleColor, Enabled, TimeScale) diterjemahkan
 * ke parameter partikel prosedural lokal — tanpa aset cloud,
 * sprite prosedural bersama, cap tier hanya mengurangi jumlah
 * partikel (siluet/ukuran/warna tidak berubah per tier).
 *
 * Registry efek terpisah dari scene.ts (pola DecalPlanes): seed dari
 * bundle, merge dirty per properti, lifecycle ancestry/attachment,
 * cap per tier kualitas, simulasi partikel fixed-step dengan RNG
 * deterministik per emitter, dan capture deterministik (maju sekali
 * ke waktu tetap pada render capture pertama).
 *
 * Aproksimasi yang disengaja (detail ADR-0049):
 * - LightEmission: blending aditif bila >= 0,5, normal di bawahnya.
 * - LightInfluence: skala warna oleh kecerahan daylight scene,
 *   bukan pencahayaan per piksel.
 * - Texture bawaan Roblox (rbxasset://textures/particles/*) memakai
 *   sprite prosedural; texture kustom tanpa aset lokal = fallback
 *   prosedural + warning. Tidak ada fetch aset cloud.
 * - FlipbookLayout != None digambar satu frame + fallback warning.
 * - Kurva Beam: Bezier kubik, control point sepanjang LookVector
 *   attachment x CurveSize.
 */
import * as THREE from 'three';
import type { BundleInstance } from '../bundle/validateBundle';
import type { DirtyEntry, EffectDirtyProps } from '../luau/DataModel';
import type { QualityTier } from './quality';

export type EffectClass =
  | 'ParticleEmitter' | 'Beam' | 'Trail'
  | 'Fire' | 'Smoke' | 'Sparkles';

export const EFFECT_CLASSES: ReadonlySet<string> = new Set([
  'ParticleEmitter', 'Beam', 'Trail', 'Fire', 'Smoke', 'Sparkles',
]);

/** Kelas preset partikel Roblox klasik (ADR-0056). */
export const PRESET_EFFECT_CLASSES: ReadonlySet<string> = new Set([
  'Fire', 'Smoke', 'Sparkles',
]);

/** Kelas yang dirender sebagai partikel instanced (bukan ribbon). */
export function isParticleEffectClass(className: string): boolean {
  return className === 'ParticleEmitter'
    || PRESET_EFFECT_CLASSES.has(className);
}

/** Cap efek per tier kualitas (ADR-0049). */
export const EFFECT_CAPS: Record<QualityTier, {
  particlesPerEmitter: number;
  particlesTotal: number;
  /** Beam + Trail aktif gabungan. */
  ribbonsActive: number;
  beamSegments: number;
  trailPoints: number;
}> = {
  low: {
    particlesPerEmitter: 100, particlesTotal: 600,
    ribbonsActive: 24, beamSegments: 8, trailPoints: 32,
  },
  standard: {
    particlesPerEmitter: 250, particlesTotal: 2000,
    ribbonsActive: 64, beamSegments: 16, trailPoints: 64,
  },
  desktop: {
    particlesPerEmitter: 400, particlesTotal: 5000,
    ribbonsActive: 128, beamSegments: 32, trailPoints: 128,
  },
};

/** Langkah simulasi tetap + maju capture deterministik. */
export const EFFECT_STEP_SECONDS = 1 / 60;
export const EFFECT_CAPTURE_SECONDS = 1.5;

type ColorSeq = [number, number, number, number][];
type NumberSeq = [number, number, number][];

interface EffectSpec {
  enabled: boolean;
  texture: string;
  colorSeq: ColorSeq;
  transparencySeq: NumberSeq;
  lightEmission: number;
  lightInfluence: number;
  zOffset: number;
  brightness: number;
  rate: number;
  lifetime: [number, number];
  speed: [number, number];
  spreadAngle: [number, number];
  acceleration: [number, number, number];
  drag: number;
  lockedToPart: boolean;
  velocityInheritance: number;
  emissionDirection: string;
  shape: string;
  shapeStyle: string;
  shapeInOut: string;
  shapePartial: number;
  sizeSeq: NumberSeq;
  squashSeq: NumberSeq;
  rotation: [number, number];
  rotSpeed: [number, number];
  timeScale: number;
  flipbookLayout: string;
  attachment0Id: string | null;
  attachment1Id: string | null;
  width0: number;
  width1: number;
  curveSize0: number;
  curveSize1: number;
  segments: number;
  textureLength: number;
  textureSpeed: number;
  textureMode: string;
  faceCamera: boolean;
  trailLifetime: number;
  minLength: number;
  maxLength: number;
  widthScaleSeq: NumberSeq;
  // Preset Fire/Smoke/Sparkles (ADR-0056): nilai authored Roblox;
  // parameter partikel di atas diturunkan applyPreset().
  secondaryColorSeq: ColorSeq;
  heat: number;
  /** Size skalar Fire/Smoke (bukan NumberSequence ParticleEmitter). */
  effectSize: number;
  opacity: number;
  riseVelocity: number;
}

function defaultSpec(className: EffectClass): EffectSpec {
  return {
    enabled: true,
    texture: className === 'ParticleEmitter'
      ? 'rbxasset://textures/particles/sparkles_main.dds' : '',
    colorSeq: className === 'Fire'
      ? [[0, 0.92549026, 0.54509807, 0.27450982]]
      : className === 'Sparkles'
        ? [[0, 0.5647059, 0.098039225, 1]]
        : [[0, 1, 1, 1], [1, 1, 1, 1]],
    transparencySeq: className === 'ParticleEmitter'
      ? [[0, 0, 0], [1, 0, 0]] : [[0, 0.5, 0], [1, 0.5, 0]],
    lightEmission: 0,
    lightInfluence: 0,
    zOffset: 0,
    brightness: 1,
    rate: 20,
    lifetime: [5, 10],
    speed: [5, 5],
    spreadAngle: [0, 0],
    acceleration: [0, 0, 0],
    drag: 0,
    lockedToPart: false,
    velocityInheritance: 0,
    emissionDirection: 'Top',
    shape: 'Box',
    shapeStyle: 'Volume',
    shapeInOut: 'Outward',
    shapePartial: 1,
    sizeSeq: [[0, 1, 0], [1, 1, 0]],
    squashSeq: [[0, 0, 0], [1, 0, 0]],
    rotation: [0, 0],
    rotSpeed: [0, 0],
    timeScale: 1,
    flipbookLayout: 'None',
    attachment0Id: null,
    attachment1Id: null,
    width0: 1,
    width1: 1,
    curveSize0: 0,
    curveSize1: 0,
    segments: 10,
    textureLength: 1,
    textureSpeed: 1,
    textureMode: 'Stretch',
    faceCamera: false,
    trailLifetime: 2,
    minLength: 0.1,
    maxLength: 0,
    widthScaleSeq: [[0, 1, 0], [1, 1, 0]],
    // Default terverifikasi Lune Instance.new (ADR-0056).
    secondaryColorSeq: [[0, 0.54509807, 0.3137255, 0.21568629]],
    heat: 9,
    effectSize: className === 'Fire' ? 5 : 1,
    opacity: 0.5,
    riseVelocity: 1,
  };
}

/**
 * Turunkan parameter partikel dari properti preset authored.
 * Aproksimasi terdokumentasi ADR-0056 (bukan paritas piksel
 * Roblox): Fire dua lapis (outer Color, inner SecondaryColor
 * lebih kecil/pendek — varian per partikel saat spawn), Heat
 * = kecepatan naik (negatif = turun), Size = skala api;
 * Smoke Opacity = alpha puncak, RiseVelocity = kecepatan naik,
 * Size = skala kepulan yang membesar; Sparkles berkelip
 * (ukuran/alpha naik-turun) di volume part jangkar.
 */
function applyPreset(spec: EffectSpec, className: EffectClass): EffectSpec {
  if (!PRESET_EFFECT_CLASSES.has(className)) return spec;
  spec.texture = '';
  spec.lockedToPart = false;
  spec.velocityInheritance = 0;
  spec.emissionDirection = 'Top';
  spec.shape = 'Box';
  spec.shapeStyle = 'Volume';
  spec.shapeInOut = 'Outward';
  spec.squashSeq = [[0, 0, 0], [1, 0, 0]];
  spec.rotation = [0, 360];
  spec.flipbookLayout = 'None';
  spec.zOffset = 0;
  if (className === 'Fire') {
    const size = clamp(spec.effectSize, 0.05, 100, 5);
    const heat = clamp(spec.heat, -50, 50, 9);
    spec.rate = clamp(18 + size * 6, 16, 120, 48);
    const lifeScale = clamp(Math.sqrt(size / 5), 0.4, 2, 1);
    spec.lifetime = [0.55 * lifeScale, 0.95 * lifeScale];
    spec.speed = [heat * 0.55, heat * 0.95];
    spec.spreadAngle = [14, 14];
    spec.acceleration = [0, heat * 0.45, 0];
    spec.drag = 0.6;
    spec.shapePartial = 0.8;
    spec.sizeSeq = [
      [0, size * 0.55, 0], [0.55, size * 0.38, 0], [1, size * 0.08, 0],
    ];
    spec.transparencySeq = [[0, 0.18, 0], [0.65, 0.38, 0], [1, 1, 0]];
    spec.lightEmission = 1;
    spec.lightInfluence = 0;
    spec.rotSpeed = [-40, 40];
  } else if (className === 'Smoke') {
    const size = clamp(spec.effectSize, 0.05, 100, 1);
    const opacity = clamp(spec.opacity, 0, 1, 0.5);
    const rise = clamp(spec.riseVelocity, -50, 50, 1);
    spec.rate = 14;
    spec.lifetime = [2.4, 4.2];
    spec.speed = [rise * 0.75, rise * 1.15];
    spec.spreadAngle = [16, 16];
    spec.acceleration = [0, rise * 0.18, 0];
    spec.drag = 0.25;
    spec.shapePartial = 0.7;
    spec.sizeSeq = [
      [0, size * 1.1, 0], [0.5, size * 2.2, 0], [1, size * 3.4, 0],
    ];
    spec.transparencySeq = [
      [0, 1, 0], [0.22, 1 - opacity, 0],
      [0.72, 1 - opacity * 0.65, 0], [1, 1, 0],
    ];
    spec.lightEmission = 0;
    spec.lightInfluence = 0.85;
    spec.rotSpeed = [-25, 25];
  } else {
    // Sparkles: berkelip di volume part, melayang naik perlahan.
    spec.rate = 30;
    spec.lifetime = [0.7, 1.4];
    spec.speed = [0.15, 0.7];
    spec.spreadAngle = [180, 180];
    spec.acceleration = [0, 0.35, 0];
    spec.drag = 0.4;
    spec.shapePartial = 1;
    spec.sizeSeq = [
      [0, 0.02, 0], [0.25, 0.65, 0], [0.6, 0.45, 0], [1, 0.02, 0],
    ];
    spec.transparencySeq = [
      [0, 1, 0], [0.2, 0.05, 0], [0.75, 0.15, 0], [1, 1, 0],
    ];
    spec.lightEmission = 1;
    spec.lightInfluence = 0;
    spec.rotSpeed = [-90, 90];
  }
  return spec;
}

/** Peta key Luau -> field spec (Lifetime beda per kelas). */
function dirtyField(
  className: EffectClass, key: string,
): keyof EffectSpec | null {
  switch (key) {
    case 'Enabled': return 'enabled';
    case 'Texture': return 'texture';
    case 'Color': return 'colorSeq';
    case 'Transparency': return 'transparencySeq';
    case 'LightEmission': return 'lightEmission';
    case 'LightInfluence': return 'lightInfluence';
    case 'ZOffset': return 'zOffset';
    case 'Brightness': return 'brightness';
    case 'Rate': return 'rate';
    case 'Lifetime':
      return className === 'Trail' ? 'trailLifetime' : 'lifetime';
    case 'Speed': return 'speed';
    case 'SpreadAngle': return 'spreadAngle';
    case 'Acceleration': return 'acceleration';
    case 'Drag': return 'drag';
    case 'LockedToPart': return 'lockedToPart';
    case 'VelocityInheritance': return 'velocityInheritance';
    case 'EmissionDirection': return 'emissionDirection';
    case 'Shape': return 'shape';
    case 'ShapeStyle': return 'shapeStyle';
    case 'ShapeInOut': return 'shapeInOut';
    case 'ShapePartial': return 'shapePartial';
    case 'Size':
      return PRESET_EFFECT_CLASSES.has(className)
        ? 'effectSize' : 'sizeSeq';
    case 'SecondaryColor': return 'secondaryColorSeq';
    case 'SparkleColor': return 'colorSeq';
    case 'Heat': return 'heat';
    case 'Opacity': return 'opacity';
    case 'RiseVelocity': return 'riseVelocity';
    case 'Squash': return 'squashSeq';
    case 'Rotation': return 'rotation';
    case 'RotSpeed': return 'rotSpeed';
    case 'TimeScale': return 'timeScale';
    case 'FlipbookLayout': return 'flipbookLayout';
    case 'Attachment0': return 'attachment0Id';
    case 'Attachment1': return 'attachment1Id';
    case 'Width0': return 'width0';
    case 'Width1': return 'width1';
    case 'CurveSize0': return 'curveSize0';
    case 'CurveSize1': return 'curveSize1';
    case 'Segments': return 'segments';
    case 'TextureLength': return 'textureLength';
    case 'TextureSpeed': return 'textureSpeed';
    case 'TextureMode': return 'textureMode';
    case 'FaceCamera': return 'faceCamera';
    case 'MinLength': return 'minLength';
    case 'MaxLength': return 'maxLength';
    case 'WidthScale': return 'widthScaleSeq';
    default: return null;
  }
}

function clamp(value: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(value)
    ? Math.min(hi, Math.max(lo, value)) : fallback;
}

function sanitizeSpec(spec: EffectSpec): EffectSpec {
  const s = { ...spec };
  s.rate = clamp(s.rate, 0, 1000, 0);
  s.lifetime = [
    clamp(s.lifetime[0], 0.01, 60, 5), clamp(s.lifetime[1], 0.01, 60, 10),
  ];
  s.speed = [clamp(s.speed[0], -500, 500, 5), clamp(s.speed[1], -500, 500, 5)];
  s.spreadAngle = [
    clamp(s.spreadAngle[0], 0, 360, 0), clamp(s.spreadAngle[1], 0, 360, 0),
  ];
  s.acceleration = [
    clamp(s.acceleration[0], -1000, 1000, 0),
    clamp(s.acceleration[1], -1000, 1000, 0),
    clamp(s.acceleration[2], -1000, 1000, 0),
  ];
  s.drag = clamp(s.drag, 0, 100, 0);
  s.velocityInheritance = clamp(s.velocityInheritance, 0, 1, 0);
  s.shapePartial = clamp(s.shapePartial, 0, 1, 1);
  s.rotation = [
    clamp(s.rotation[0], -3600, 3600, 0), clamp(s.rotation[1], -3600, 3600, 0),
  ];
  s.rotSpeed = [
    clamp(s.rotSpeed[0], -3600, 3600, 0), clamp(s.rotSpeed[1], -3600, 3600, 0),
  ];
  s.timeScale = clamp(s.timeScale, 0, 10, 1);
  s.lightEmission = clamp(s.lightEmission, 0, 1, 0);
  s.lightInfluence = clamp(s.lightInfluence, 0, 1, 0);
  s.zOffset = clamp(s.zOffset, -100, 100, 0);
  s.brightness = clamp(s.brightness, 0, 100, 1);
  s.width0 = clamp(s.width0, 0, 1000, 1);
  s.width1 = clamp(s.width1, 0, 1000, 1);
  s.curveSize0 = clamp(s.curveSize0, -1000, 1000, 0);
  s.curveSize1 = clamp(s.curveSize1, -1000, 1000, 0);
  s.segments = Math.floor(clamp(s.segments, 1, 1000, 10));
  s.textureLength = clamp(s.textureLength, 0.001, 1000, 1);
  s.textureSpeed = clamp(s.textureSpeed, -100, 100, 1);
  s.trailLifetime = clamp(s.trailLifetime, 0.01, 60, 2);
  s.minLength = clamp(s.minLength, 0, 1000, 0.1);
  s.maxLength = clamp(s.maxLength, 0, 100000, 0);
  s.heat = clamp(s.heat, -50, 50, 9);
  s.effectSize = clamp(s.effectSize, 0, 1000, 1);
  s.opacity = clamp(s.opacity, 0, 1, 0.5);
  s.riseVelocity = clamp(s.riseVelocity, -50, 50, 1);
  return s;
}

function sanitizeColorSeq(raw: unknown, fallback: ColorSeq): ColorSeq {
  if (!Array.isArray(raw)) return fallback;
  const out: ColorSeq = [];
  for (const kp of raw.slice(0, 64)) {
    if (!Array.isArray(kp) || kp.length < 4) continue;
    const [t, r, g, b] = kp.map((v) => Number(v));
    if (![t, r, g, b].every(Number.isFinite)) continue;
    out.push([
      clamp(t!, 0, 1, 0), clamp(r!, 0, 10, 1),
      clamp(g!, 0, 10, 1), clamp(b!, 0, 10, 1),
    ]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out.length > 0 ? out : fallback;
}

function sanitizeNumberSeq(raw: unknown, fallback: NumberSeq): NumberSeq {
  if (!Array.isArray(raw)) return fallback;
  const out: NumberSeq = [];
  for (const kp of raw.slice(0, 64)) {
    if (!Array.isArray(kp) || kp.length < 2) continue;
    const t = Number(kp[0]);
    const v = Number(kp[1]);
    const e = Number(kp[2] ?? 0);
    if (![t, v, e].every(Number.isFinite)) continue;
    out.push([clamp(t, 0, 1, 0), clamp(v, -1000, 1000, 0), Math.abs(clamp(e, -1000, 1000, 0))]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out.length > 0 ? out : fallback;
}

/** Evaluasi sequence warna pada t 0..1 (lerp antar keypoint). */
export function evalColorSeq(seq: ColorSeq, t: number): [number, number, number] {
  if (seq.length === 1) return [seq[0]![1], seq[0]![2], seq[0]![3]];
  const x = clamp(t, 0, 1, 0);
  for (let i = 1; i < seq.length; i++) {
    const a = seq[i - 1]!;
    const b = seq[i]!;
    if (x <= b[0] || i === seq.length - 1) {
      const span = Math.max(1e-6, b[0] - a[0]);
      const f = clamp((x - a[0]) / span, 0, 1, 0);
      return [
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
        a[3] + (b[3] - a[3]) * f,
      ];
    }
  }
  const last = seq[seq.length - 1]!;
  return [last[1], last[2], last[3]];
}

export function evalNumberSeq(seq: NumberSeq, t: number): number {
  if (seq.length === 1) return seq[0]![1];
  const x = clamp(t, 0, 1, 0);
  for (let i = 1; i < seq.length; i++) {
    const a = seq[i - 1]!;
    const b = seq[i]!;
    if (x <= b[0] || i === seq.length - 1) {
      const span = Math.max(1e-6, b[0] - a[0]);
      const f = clamp((x - a[0]) / span, 0, 1, 0);
      return a[1] + (b[1] - a[1]) * f;
    }
  }
  return seq[seq.length - 1]![1];
}

function evalNumberEnvelope(seq: NumberSeq, t: number): number {
  if (seq.length === 1) return seq[0]![2];
  const x = clamp(t, 0, 1, 0);
  for (let i = 1; i < seq.length; i++) {
    const a = seq[i - 1]!;
    const b = seq[i]!;
    if (x <= b[0] || i === seq.length - 1) {
      const span = Math.max(1e-6, b[0] - a[0]);
      const f = clamp((x - a[0]) / span, 0, 1, 0);
      return a[2] + (b[2] - a[2]) * f;
    }
  }
  return seq[seq.length - 1]![2];
}

/** RNG deterministik mulberry32, seed dari hash id instance. */
function seededRng(id: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let sharedSprite: THREE.DataTexture | null = null;
/** Sprite prosedural lembut pengganti texture bawaan Roblox. */
function proceduralSprite(): THREE.DataTexture {
  if (sharedSprite) return sharedSprite;
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x / (size - 1)) * 2 - 1;
      const dy = (y / (size - 1)) * 2 - 1;
      const d = Math.sqrt(dx * dx + dy * dy);
      const alpha = Math.max(0, 1 - d);
      const i = (y * size + x) * 4;
      data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
      data[i + 3] = Math.round(255 * alpha * alpha);
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  // Dibagi antar scene; disposeScene tidak boleh membuangnya.
  texture.userData.roplaySharedTexture = true;
  sharedSprite = texture;
  return texture;
}

function isBuiltinParticleTexture(texture: string): boolean {
  return texture.startsWith('rbxasset://textures/particles/');
}

/** Baca typed value bundle menjadi field spec (abaikan yang rusak). */
function applyBundleProps(
  spec: EffectSpec, className: EffectClass,
  properties: Record<string, unknown>,
): void {
  const num = (key: string): number | undefined => {
    const v = properties[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const bool = (key: string): boolean | undefined => {
    const v = properties[key];
    return typeof v === 'boolean' ? v : undefined;
  };
  const str = (key: string): string | undefined => {
    const v = properties[key];
    return typeof v === 'string' ? v : undefined;
  };
  const typed = (key: string): { $type?: string; value?: unknown } | undefined => {
    const v = properties[key];
    return v !== null && typeof v === 'object'
      ? v as { $type?: string; value?: unknown } : undefined;
  };
  const range = (key: string): [number, number] | undefined => {
    const v = typed(key)?.value;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const r = v as { min?: unknown; max?: unknown };
      if (typeof r.min === 'number' && typeof r.max === 'number') {
        return [r.min, r.max];
      }
    }
    return undefined;
  };
  const vec = (key: string, n: number): number[] | undefined => {
    const v = typed(key)?.value;
    if (Array.isArray(v) && v.length >= n
      && v.slice(0, n).every((x) => typeof x === 'number')) {
      return v.slice(0, n) as number[];
    }
    return undefined;
  };
  const enumName = (key: string): string | undefined => {
    const v = typed(key)?.value;
    if (v !== null && typeof v === 'object') {
      const name = (v as { name?: unknown }).name;
      if (typeof name === 'string') return name;
    }
    return undefined;
  };
  const refId = (key: string): string | null | undefined => {
    if (!(key in properties)) return undefined;
    const v = properties[key];
    if (v === null) return null;
    const t = typed(key);
    return t?.$type === 'Ref' && typeof t.value === 'string'
      ? t.value : undefined;
  };
  const colorSeq = (key: string): ColorSeq | undefined => {
    const t = typed(key);
    if (!t) return undefined;
    if (t.$type === 'Color3' && Array.isArray(t.value)) {
      const [r, g, b] = t.value as number[];
      return [[0, r ?? 1, g ?? 1, b ?? 1]];
    }
    if (t.$type === 'ColorSequence' && Array.isArray(t.value)) {
      // Kanonis bundle: [[time,[r,g,b]]]; toleran bentuk objek.
      return sanitizeColorSeq(
        (t.value as unknown[]).map((kp) => Array.isArray(kp)
          ? [kp[0], kp[1]?.[0], kp[1]?.[1], kp[1]?.[2]]
          : [(kp as { time: number }).time,
            (kp as { color: number[] }).color?.[0],
            (kp as { color: number[] }).color?.[1],
            (kp as { color: number[] }).color?.[2]]),
        spec.colorSeq);
    }
    return undefined;
  };
  const numberSeq = (key: string): NumberSeq | undefined => {
    const t = typed(key);
    if (typeof properties[key] === 'number') {
      return [[0, properties[key] as number, 0]];
    }
    if (t?.$type === 'NumberSequence' && Array.isArray(t.value)) {
      // Kanonis bundle: [[time,value,envelope]]; toleran objek.
      return sanitizeNumberSeq(
        (t.value as unknown[]).map((kp) => Array.isArray(kp)
          ? [kp[0], kp[1], kp[2] ?? 0]
          : [(kp as { time: number }).time,
            (kp as { value: number }).value,
            (kp as { envelope?: number }).envelope ?? 0]),
        spec.transparencySeq);
    }
    return undefined;
  };

  spec.enabled = bool('Enabled') ?? spec.enabled;
  if (PRESET_EFFECT_CLASSES.has(className)) {
    // Preset (ADR-0056): hanya properti authored Roblox-nya;
    // Texture/Transparency/Light* karangan bundle diabaikan.
    spec.timeScale = num('TimeScale') ?? spec.timeScale;
    spec.colorSeq = (className === 'Sparkles'
      ? colorSeq('SparkleColor') ?? colorSeq('Color')
      : colorSeq('Color')) ?? spec.colorSeq;
    if (className === 'Fire') {
      spec.secondaryColorSeq = colorSeq('SecondaryColor')
        ?? spec.secondaryColorSeq;
      spec.heat = num('Heat') ?? spec.heat;
      spec.effectSize = num('Size') ?? spec.effectSize;
    } else if (className === 'Smoke') {
      spec.opacity = num('Opacity') ?? spec.opacity;
      spec.riseVelocity = num('RiseVelocity') ?? spec.riseVelocity;
      spec.effectSize = num('Size') ?? spec.effectSize;
    }
    return;
  }
  spec.texture = str('Texture') ?? spec.texture;
  spec.colorSeq = colorSeq('Color') ?? spec.colorSeq;
  spec.transparencySeq = numberSeq('Transparency') ?? spec.transparencySeq;
  spec.lightEmission = num('LightEmission') ?? spec.lightEmission;
  spec.lightInfluence = num('LightInfluence') ?? spec.lightInfluence;
  spec.zOffset = num('ZOffset') ?? spec.zOffset;
  spec.brightness = num('Brightness') ?? spec.brightness;
  if (className === 'ParticleEmitter') {
    spec.rate = num('Rate') ?? spec.rate;
    spec.lifetime = range('Lifetime') ?? spec.lifetime;
    spec.speed = range('Speed') ?? spec.speed;
    const spread = vec('SpreadAngle', 2);
    if (spread) spec.spreadAngle = [spread[0]!, spread[1]!];
    const accel = vec('Acceleration', 3);
    if (accel) spec.acceleration = [accel[0]!, accel[1]!, accel[2]!];
    spec.drag = num('Drag') ?? spec.drag;
    spec.lockedToPart = bool('LockedToPart') ?? spec.lockedToPart;
    spec.velocityInheritance = num('VelocityInheritance')
      ?? spec.velocityInheritance;
    spec.emissionDirection = enumName('EmissionDirection')
      ?? spec.emissionDirection;
    spec.shape = enumName('Shape') ?? spec.shape;
    spec.shapeStyle = enumName('ShapeStyle') ?? spec.shapeStyle;
    spec.shapeInOut = enumName('ShapeInOut') ?? spec.shapeInOut;
    spec.shapePartial = num('ShapePartial') ?? spec.shapePartial;
    spec.sizeSeq = numberSeq('Size') ?? spec.sizeSeq;
    spec.squashSeq = numberSeq('Squash') ?? spec.squashSeq;
    spec.rotation = range('Rotation') ?? spec.rotation;
    spec.rotSpeed = range('RotSpeed') ?? spec.rotSpeed;
    spec.timeScale = num('TimeScale') ?? spec.timeScale;
    spec.flipbookLayout = enumName('FlipbookLayout') ?? spec.flipbookLayout;
  } else {
    spec.attachment0Id = refId('Attachment0') ?? spec.attachment0Id;
    spec.attachment1Id = refId('Attachment1') ?? spec.attachment1Id;
    spec.textureLength = num('TextureLength') ?? spec.textureLength;
    spec.textureMode = enumName('TextureMode') ?? spec.textureMode;
    spec.faceCamera = bool('FaceCamera') ?? spec.faceCamera;
    if (className === 'Beam') {
      spec.width0 = num('Width0') ?? spec.width0;
      spec.width1 = num('Width1') ?? spec.width1;
      spec.curveSize0 = num('CurveSize0') ?? spec.curveSize0;
      spec.curveSize1 = num('CurveSize1') ?? spec.curveSize1;
      spec.segments = num('Segments') ?? spec.segments;
      spec.textureSpeed = num('TextureSpeed') ?? spec.textureSpeed;
    } else {
      spec.trailLifetime = num('Lifetime') ?? spec.trailLifetime;
      spec.minLength = num('MinLength') ?? spec.minLength;
      spec.maxLength = num('MaxLength') ?? spec.maxLength;
      spec.widthScaleSeq = numberSeq('WidthScale') ?? spec.widthScaleSeq;
    }
  }
}

/** Terapkan dirty Effect ke spec, hanya key yang berubah. */
function applyDirtyProps(
  spec: EffectSpec, className: EffectClass,
  changed: string[], fx: EffectDirtyProps, fresh: boolean,
): void {
  const record = fx as Record<string, unknown>;
  const keys = fresh
    ? Object.keys(record)
    : changed.map((key) => dirtyField(className, key))
      .filter((f): f is keyof EffectSpec => f !== null);
  // Ref nil: key berubah tapi field id absen berarti nil.
  if (!fresh) {
    if (changed.includes('Attachment0') && fx.attachment0Id === undefined) {
      spec.attachment0Id = null;
    }
    if (changed.includes('Attachment1') && fx.attachment1Id === undefined) {
      spec.attachment1Id = null;
    }
  }
  for (const field of keys) {
    const value = record[field];
    if (value === undefined) continue;
    if (field === 'colorSeq' || field === 'secondaryColorSeq') {
      spec[field] = sanitizeColorSeq(value, spec[field]);
    } else if (field === 'transparencySeq' || field === 'sizeSeq'
      || field === 'squashSeq' || field === 'widthScaleSeq') {
      spec[field] = sanitizeNumberSeq(value, spec[field]);
    } else {
      (spec as unknown as Record<string, unknown>)[field] = value;
    }
  }
}

interface Particle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  rotationDeg: number;
  rotSpeedDeg: number;
  sizeEnvelope: number;
  /** Fire: 1 = lapis dalam SecondaryColor; selain itu 0. */
  variant: number;
  sizeScale: number;
}

interface TrailPoint {
  a0: THREE.Vector3;
  a1: THREE.Vector3;
  time: number;
}

interface EffectState {
  id: string;
  className: EffectClass;
  name: string;
  spec: EffectSpec;
  mesh: THREE.Mesh | null;
  material: THREE.Material | null;
  geometry: THREE.BufferGeometry | null;
  /** Texture id yang sedang dimuat/dipakai material. */
  textureKey: string;
  /**
   * Generasi permintaan texture: naik tiap ganti texture dan saat
   * state dibuang, sehingga hasil async basi (termasuk id yang sama
   * diminta ulang, atau tiba sesudah Destroy) tidak pernah terpasang.
   */
  textureGeneration: number;
  /** Texture hasil load yang terpasang dan dimiliki state ini. */
  ownedTexture: THREE.Texture | null;
  textureLoaded: boolean;
  authored: boolean;
  // Particle
  particles: Particle[];
  spawnAccumulator: number;
  rng: () => number;
  anchorPrevPos: THREE.Vector3 | null;
  anchorVelocity: THREE.Vector3;
  /**
   * Identitas binding jangkar sampel kecepatan: rantai parent dari
   * emitter/attachment sampai part akhir (+ part akhir, untuk
   * PrimaryPart). Null = tidak ada jangkar/sampel. Binding hilang
   * atau berubah mereset sampel, sehingga kecepatan jangkar lama
   * dan lompatan posisi reattach tidak diwarisi partikel baru.
   */
  anchorBinding: string | null;
  // Trail
  history: TrailPoint[];
  /**
   * Identitas binding kedua endpoint Trail: binding rantai
   * Attachment0 + Attachment1 (rantai parent menuju part akhir +
   * part akhir, termasuk PrimaryPart). Null = strip tidak aktif
   * (Enabled=false, Trail/endpoint di luar Workspace, Ref
   * hilang/tidak ter-resolve). Binding hilang atau berubah
   * mereset riwayat, sehingga strip tidak menyambung lokasi lama
   * ke lokasi reattach sesudah gap invalid; teleport dengan
   * binding yang sama tidak menyentuh riwayat dan tetap membuat
   * segmen panjang.
   */
  trailBinding: string | null;
}

export interface EffectSeedResult {
  bucket: 'rendered' | 'fallback' | 'nonRendered';
  warning?: { code: string; message: string };
}

export interface EffectsStats {
  tier: QualityTier;
  simTime: number;
  captureAdvanced: boolean;
  emitters: number;
  fires: number;
  smokes: number;
  sparkles: number;
  beams: number;
  trails: number;
  activeRibbons: number;
  particlesAlive: number;
  caps: typeof EFFECT_CAPS[QualityTier];
}

interface AttachmentState {
  id: string;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

interface AnchorPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** Ukuran part jangkar; null bila jangkar attachment murni. */
  size: THREE.Vector3 | null;
  partId: string;
  /** Identitas binding: rantai id menuju part akhir + part akhir. */
  binding: string;
}

type TextureLoaderFn = (url: string) => Promise<THREE.Texture>;

export class Effects {
  readonly group = new THREE.Group();
  private readonly states = new Map<string, EffectState>();
  private readonly parents = new Map<string, string | null>();
  private readonly classById = new Map<string, string>();
  private readonly attachments = new Map<string, AttachmentState>();
  private readonly modelPrimaryParts = new Map<string, string | null>();
  private workspaceId: string | null = null;
  private tier: QualityTier;
  private simTime = 0;
  private accumulator = 0;
  private captureAdvanced = false;
  private lastCamera: THREE.Camera | null = null;
  /** Skala daylight untuk aproksimasi LightInfluence (0..1). */
  daylightScale = 1;
  private disposed = false;

  constructor(
    private readonly objectsById: Map<string, THREE.Object3D>,
    private readonly assetUrls: Map<string, string>,
    private readonly loadTexture: TextureLoaderFn,
    tier: QualityTier,
    private readonly onAuthoredBucket: (
      id: string, bucket: 'rendered' | 'fallback',
      warning: { code: string; message: string },
    ) => void,
  ) {
    this.tier = tier;
    this.group.name = '__effects';
  }

  private caps() {
    return EFFECT_CAPS[this.tier];
  }

  /** Seed registry ancestry + efek dari bundle; kembalikan bucket. */
  seedAll(instances: BundleInstance[]): Map<string, EffectSeedResult> {
    for (const inst of instances) {
      this.parents.set(inst.id, inst.parentId ?? null);
      this.classById.set(inst.id, inst.className);
      if (inst.className === 'Workspace') this.workspaceId = inst.id;
      if (inst.className === 'Attachment') {
        this.attachments.set(inst.id, {
          id: inst.id,
          ...attachmentLocalTransform(inst.properties ?? {}),
        });
      }
      if (inst.className === 'Model') {
        const primary = inst.properties?.PrimaryPart as
          { $type?: string; value?: unknown } | undefined;
        this.modelPrimaryParts.set(inst.id,
          primary?.$type === 'Ref' && typeof primary.value === 'string'
            ? primary.value : null);
      }
    }
    const results = new Map<string, EffectSeedResult>();
    for (const inst of instances) {
      if (!EFFECT_CLASSES.has(inst.className)) continue;
      const className = inst.className as EffectClass;
      const spec = defaultSpec(className);
      applyBundleProps(spec, className, inst.properties ?? {});
      const state = this.createState(inst.id, className, inst.name, spec, true);
      results.set(inst.id, this.seedBucket(state));
    }
    this.sync();
    return results;
  }

  private createState(
    id: string, className: EffectClass, name: string,
    spec: EffectSpec, authored: boolean,
  ): EffectState {
    const state: EffectState = {
      id, className, name, spec: sanitizeSpec(applyPreset(spec, className)),
      mesh: null, material: null, geometry: null,
      textureKey: '', textureGeneration: 0, ownedTexture: null,
      textureLoaded: false, authored,
      particles: [], spawnAccumulator: 0, rng: seededRng(id),
      anchorPrevPos: null, anchorVelocity: new THREE.Vector3(),
      anchorBinding: null,
      history: [], trailBinding: null,
    };
    this.states.set(id, state);
    return state;
  }

  /** Bucket laporan build-time + warning jujur. */
  private seedBucket(state: EffectState): EffectSeedResult {
    if (!this.inWorkspace(state.id)) {
      return { bucket: 'nonRendered' };
    }
    if (isParticleEffectClass(state.className)) {
      if (!this.resolveEmitterAnchor(state)) {
        return {
          bucket: 'nonRendered',
          warning: {
            code: 'effect-no-anchor',
            message: `${state.className} "${state.name}" tanpa part/attachment jangkar di Workspace; tidak dirender`,
          },
        };
      }
    } else if (!this.resolveAttachment(state.spec.attachment0Id)
      || !this.resolveAttachment(state.spec.attachment1Id)) {
      return {
        bucket: 'nonRendered',
        warning: {
          code: 'effect-no-attachment',
          message: `${state.className} "${state.name}" tanpa Attachment0/Attachment1 valid di Workspace; tidak dirender`,
        },
      };
    }
    if (state.spec.flipbookLayout !== 'None'
      && state.className === 'ParticleEmitter') {
      return {
        bucket: 'fallback',
        warning: {
          code: 'effect-flipbook-unsupported',
          message: `ParticleEmitter "${state.name}" FlipbookLayout ${state.spec.flipbookLayout} digambar satu frame`,
        },
      };
    }
    const texture = state.spec.texture;
    if (texture && !isBuiltinParticleTexture(texture)
      && !this.assetUrls.has(texture)) {
      return {
        bucket: 'fallback',
        warning: {
          code: 'effect-texture-placeholder',
          message: `${state.className} "${state.name}" texture ${texture} tanpa aset lokal; sprite prosedural dipakai`,
        },
      };
    }
    if ((state.className === 'Beam' || state.className === 'Trail')
      && state.spec.enabled && !this.ribbonSelected(state)) {
      return {
        bucket: 'fallback',
        warning: {
          code: 'effect-tier-cap',
          message: `${state.className} "${state.name}" melebihi cap ribbon tier ${this.tier}; disembunyikan`,
        },
      };
    }
    return { bucket: 'rendered' };
  }

  private inWorkspace(id: string): boolean {
    if (this.workspaceId === null) return true;
    let current: string | null | undefined = id;
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      if (current === this.workspaceId) return true;
      seen.add(current);
      current = this.parents.get(current);
    }
    return false;
  }

  /**
   * Pose part akhir jangkar dari handle scene (rig anchor memakai
   * pusat authored). Part akhir wajib descendant Workspace yang
   * sebenarnya: rantai parent efek/attachment di Workspace tidak
   * cukup, karena lompatan Model -> PrimaryPart bisa menunjuk part
   * di storage (handle scene-nya tetap ada) — part seperti itu
   * bukan jangkar, jadi emitter tidak spawn/Emit dan Beam/Trail
   * tidak ter-resolve sampai part yang sama kembali ke Workspace.
   */
  private partPose(partId: string, binding: string): AnchorPose | null {
    if (!this.inWorkspace(partId)) return null;
    const handle = this.objectsById.get(partId) as THREE.Mesh | undefined;
    if (!handle) return null;
    const rig = handle.userData.rigAnchor as
      { center: THREE.Vector3; authoredSize?: THREE.Vector3 } | undefined;
    const baseSize = handle.userData.baseSize as THREE.Vector3 | undefined;
    const size = rig?.authoredSize
      ? rig.authoredSize.clone()
      : baseSize
        ? new THREE.Vector3(
          Math.abs(baseSize.x * handle.scale.x),
          Math.abs(baseSize.y * handle.scale.y),
          Math.abs(baseSize.z * handle.scale.z))
        : null;
    return {
      position: rig ? rig.center.clone() : handle.position.clone(),
      quaternion: handle.quaternion.clone(),
      size,
      partId,
      binding,
    };
  }

  /**
   * Resolusi rantai parent dari node (attachment/efek) ke part:
   * Attachment -> parent, Model -> PrimaryPart, BasePart -> dirinya.
   * Mengembalikan pose dunia + transform lokal attachment terakumulasi.
   */
  private resolveChain(
    startId: string,
  ): { pose: AnchorPose; localPos: THREE.Vector3; localQuat: THREE.Quaternion } | null {
    let current: string | null | undefined = startId;
    const localPos = new THREE.Vector3();
    const localQuat = new THREE.Quaternion();
    const seen = new Set<string>();
    const chain: string[] = [];
    while (current && !seen.has(current)) {
      seen.add(current);
      chain.push(current);
      const className = this.classById.get(current);
      if (className === 'Attachment' && current !== startId || className === 'Attachment') {
        const att = this.attachments.get(current);
        if (att) {
          // Transform lokal terakumulasi dari dalam ke luar.
          const rotated = localPos.clone().applyQuaternion(att.quaternion);
          localPos.copy(att.position).add(rotated);
          localQuat.premultiply(att.quaternion);
        }
      } else if (className === 'Model') {
        const primary = this.modelPrimaryParts.get(current);
        if (primary) {
          const pose = this.partPose(
            primary, JSON.stringify([...chain, primary]));
          if (!pose) return null;
          return { pose, localPos, localQuat };
        }
      } else if (current !== startId) {
        const pose = this.partPose(
          current, JSON.stringify([...chain, current]));
        if (pose) return { pose, localPos, localQuat };
      }
      current = this.parents.get(current);
    }
    return null;
  }

  /** Jangkar ParticleEmitter: parent part/attachment/model. */
  private resolveEmitterAnchor(state: EffectState): AnchorPose | null {
    if (!this.inWorkspace(state.id)) return null;
    const parentId = this.parents.get(state.id);
    if (!parentId) return null;
    const parentClass = this.classById.get(parentId);
    if (parentClass === 'Attachment') {
      const resolved = this.resolveChain(parentId);
      if (!resolved) return null;
      const position = resolved.localPos.clone()
        .applyQuaternion(resolved.pose.quaternion)
        .add(resolved.pose.position);
      const quaternion = resolved.pose.quaternion.clone()
        .multiply(resolved.localQuat);
      return {
        position, quaternion, size: null,
        partId: resolved.pose.partId, binding: resolved.pose.binding,
      };
    }
    const resolved = this.resolveChain(state.id);
    return resolved?.pose ?? null;
  }

  /** Pose dunia attachment Ref Beam/Trail + identitas binding-nya. */
  private resolveAttachment(
    attachmentId: string | null,
  ): {
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    binding: string;
  } | null {
    if (!attachmentId) return null;
    if (this.classById.get(attachmentId) !== 'Attachment') return null;
    if (!this.inWorkspace(attachmentId)) return null;
    const resolved = this.resolveChain(attachmentId);
    if (!resolved) return null;
    const position = resolved.localPos.clone()
      .applyQuaternion(resolved.pose.quaternion)
      .add(resolved.pose.position);
    const quaternion = resolved.pose.quaternion.clone()
      .multiply(resolved.localQuat);
    return { position, quaternion, binding: resolved.pose.binding };
  }

  /**
   * Identitas strip Trail saat ini, atau null bila strip tidak
   * aktif: Enabled=false, Trail di luar Workspace, atau salah satu
   * endpoint tidak ter-resolve (Ref nil/hilang, attachment/part
   * akhir di luar Workspace termasuk PrimaryPart di storage).
   * Kalah cap ribbon bukan gap binding: endpoint tetap valid dan
   * riwayat terus disampling langkah simulasi.
   */
  private trailBindingOf(
    state: EffectState,
    a0: { binding: string } | null,
    a1: { binding: string } | null,
  ): string | null {
    if (!state.spec.enabled || !a0 || !a1
      || !this.inWorkspace(state.id)) {
      return null;
    }
    return JSON.stringify([a0.binding, a1.binding]);
  }

  /**
   * Samakan riwayat Trail dengan binding endpoint saat ini.
   * Binding hilang (gap invalid/disable/keluar Workspace) atau
   * berubah (ganti Ref, attachment pindah part, ganti
   * PrimaryPart) membuang strip lama: titik segar sesudah
   * reattach memulai strip baru dan tidak pernah disambung ke
   * lokasi sebelum gap, walau binding yang kembali identik.
   * Binding sama tidak disentuh, jadi teleport sah tetap
   * tersampling sebagai segmen panjang.
   */
  private reconcileTrailBinding(
    state: EffectState, binding: string | null,
  ): void {
    if (binding === state.trailBinding) return;
    state.history.length = 0;
    state.trailBinding = binding;
  }

  /**
   * Samakan sampel kecepatan VelocityInheritance dengan binding
   * jangkar saat ini. Binding hilang/berubah (reparent emitter atau
   * attachment, ganti PrimaryPart, keluar Workspace, jangkar
   * Destroy) mereset kecepatan warisan ke nol dan menjadikan posisi
   * jangkar baru baseline sampel berikutnya: kecepatan jangkar lama
   * tidak terbawa dan lompatan posisi reattach tidak terbaca
   * sebagai kecepatan. Binding sama = sampel berjalan tidak disentuh.
   */
  private reconcileAnchorBinding(
    state: EffectState, anchor: AnchorPose | null,
  ): void {
    if ((anchor?.binding ?? null) === state.anchorBinding) return;
    state.anchorVelocity.set(0, 0, 0);
    state.anchorPrevPos = anchor ? anchor.position.clone() : null;
    state.anchorBinding = anchor?.binding ?? null;
  }

  /** Ribbon aktif terpilih cap tier (urutan id deterministik). */
  private ribbonSelected(state: EffectState): boolean {
    if (isParticleEffectClass(state.className) || !state.spec.enabled) {
      return false;
    }
    const eligible = [...this.states.values()]
      .filter((s) => !isParticleEffectClass(s.className) && s.spec.enabled
        && this.inWorkspace(s.id)
        && this.resolveAttachment(s.spec.attachment0Id) !== null
        && this.resolveAttachment(s.spec.attachment1Id) !== null)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    return eligible.indexOf(state) < this.caps().ribbonsActive;
  }

  private ensureMesh(state: EffectState): void {
    if (state.mesh) return;
    if (isParticleEffectClass(state.className)) {
      const cap = EFFECT_CAPS.desktop.particlesPerEmitter;
      const plane = new THREE.PlaneGeometry(1, 1);
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.index = plane.index;
      geometry.setAttribute('position', plane.getAttribute('position'));
      geometry.setAttribute('uv', plane.getAttribute('uv'));
      geometry.setAttribute('iPos', new THREE.InstancedBufferAttribute(
        new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute('iScale', new THREE.InstancedBufferAttribute(
        new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute('iRot', new THREE.InstancedBufferAttribute(
        new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute('iColor', new THREE.InstancedBufferAttribute(
        new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage));
      geometry.instanceCount = 0;
      const material = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: proceduralSprite() },
          uZOffset: { value: 0 },
        },
        vertexShader: `
          attribute vec3 iPos;
          attribute vec2 iScale;
          attribute float iRot;
          attribute vec4 iColor;
          uniform float uZOffset;
          varying vec2 vUv;
          varying vec4 vColor;
          void main() {
            vUv = uv;
            vColor = iColor;
            vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
            vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
            vec3 forward = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
            float c = cos(iRot);
            float s = sin(iRot);
            vec2 corner = vec2(
              position.x * c - position.y * s,
              position.x * s + position.y * c);
            vec3 world = iPos
              + right * corner.x * iScale.x
              + up * corner.y * iScale.y
              - forward * uZOffset;
            gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
          }`,
        fragmentShader: `
          uniform sampler2D uMap;
          varying vec2 vUv;
          varying vec4 vColor;
          void main() {
            vec4 tex = texture2D(uMap, vUv);
            vec4 color = vec4(vColor.rgb * tex.rgb, vColor.a * tex.a);
            if (color.a < 0.003) discard;
            gl_FragColor = color;
          }`,
        transparent: true,
        depthWrite: false,
        depthTest: true,
      });
      state.geometry = geometry;
      state.material = material;
      state.mesh = new THREE.Mesh(geometry, material);
    } else {
      const maxPoints = state.className === 'Beam'
        ? EFFECT_CAPS.desktop.beamSegments + 1
        : EFFECT_CAPS.desktop.trailPoints;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(
        new Float32Array(maxPoints * 2 * 3), 3)
        .setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute('color', new THREE.BufferAttribute(
        new Float32Array(maxPoints * 2 * 4), 4)
        .setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute('uv', new THREE.BufferAttribute(
        new Float32Array(maxPoints * 2 * 2), 2)
        .setUsage(THREE.DynamicDrawUsage));
      const index: number[] = [];
      for (let i = 0; i < maxPoints - 1; i++) {
        const a = i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      geometry.setIndex(index);
      geometry.setDrawRange(0, 0);
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        fog: true,
      });
      state.geometry = geometry;
      state.material = material;
      state.mesh = new THREE.Mesh(geometry, material);
    }
    state.mesh.name = `effect:${state.id}`;
    state.mesh.frustumCulled = false;
    state.mesh.renderOrder = 20;
    state.mesh.visible = false;
    this.group.add(state.mesh);
    this.refreshTexture(state);
  }

  /**
   * Texture lokal async; gagal/kustom-tanpa-aset = prosedural.
   * Kepemilikan: tiap permintaan membawa generasi; hanya generasi
   * terakhir yang boleh terpasang. Hasil basi (diganti, id sama
   * diminta ulang, atau state sudah Destroy) dibuang saat tiba,
   * texture terpasang yang terganti dibuang saat penggantinya
   * terpasang, dan kegagalan basi tidak mengubah bucket/material.
   * Sprite prosedural bersama tidak pernah dimiliki/dibuang state.
   */
  private refreshTexture(state: EffectState): void {
    if (!state.material) return;
    const textureId = state.spec.texture;
    if (state.textureKey === textureId) return;
    state.textureKey = textureId;
    const generation = ++state.textureGeneration;
    state.textureLoaded = false;
    const isCurrent = () => !this.disposed && state.material !== null
      && state.textureGeneration === generation
      && state.textureKey === textureId;
    const disposeUnowned = (texture: THREE.Texture | null) => {
      if (texture && texture !== state.ownedTexture
        && !texture.userData.roplaySharedTexture) {
        texture.dispose();
      }
    };
    const apply = (texture: THREE.Texture | null) => {
      if (!isCurrent()) {
        disposeUnowned(texture);
        return;
      }
      const previous = state.ownedTexture;
      state.ownedTexture = texture
        && !texture.userData.roplaySharedTexture ? texture : null;
      state.textureLoaded = state.ownedTexture !== null;
      if (state.material instanceof THREE.ShaderMaterial) {
        state.material.uniforms.uMap!.value = texture ?? proceduralSprite();
      } else if (state.material instanceof THREE.MeshBasicMaterial) {
        state.material.map = texture;
        state.material.needsUpdate = true;
      }
      if (previous && previous !== texture) previous.dispose();
    };
    const url = textureId ? this.assetUrls.get(textureId) : undefined;
    if (!url) {
      apply(isParticleEffectClass(state.className)
        ? proceduralSprite() : null);
      return;
    }
    let loading: Promise<THREE.Texture>;
    try {
      loading = this.loadTexture(url);
    } catch (error) {
      loading = Promise.reject(error);
    }
    loading.then((texture) => {
      if (!isCurrent()) {
        disposeUnowned(texture);
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      apply(texture);
    }).catch(() => {
      if (!isCurrent()) return;
      if (state.authored) {
        this.onAuthoredBucket(state.id, 'fallback', {
          code: 'effect-texture-load-failed',
          message: `${state.className} "${state.name}" texture lokal gagal dimuat; sprite prosedural dipakai`,
        });
      }
      apply(isParticleEffectClass(state.className)
        ? proceduralSprite() : null);
    });
  }

  private disposeState(state: EffectState): void {
    // Batalkan permintaan texture berjalan: hasil terlambat masuk
    // jalur basi refreshTexture dan dibuang di sana.
    state.textureGeneration++;
    state.textureKey = '';
    state.textureLoaded = false;
    if (state.mesh) this.group.remove(state.mesh);
    state.geometry?.dispose();
    const owned = state.ownedTexture;
    state.ownedTexture = null;
    owned?.dispose();
    // Jaring pengaman: texture non-bersama di material yang bukan
    // ownedTexture (tidak boleh terjadi lewat refreshTexture).
    let current: THREE.Texture | null = null;
    if (state.material instanceof THREE.MeshBasicMaterial) {
      current = state.material.map;
    } else if (state.material instanceof THREE.ShaderMaterial) {
      current = state.material.uniforms.uMap!.value as THREE.Texture;
    }
    if (current && current !== owned
      && !current.userData.roplaySharedTexture) {
      current.dispose();
    }
    state.material?.dispose();
    state.mesh = null;
    state.geometry = null;
    state.material = null;
    this.states.delete(state.id);
  }

  /** Terapkan batch dirty: ancestry, spec per key, Emit, prune. */
  applyDirty(entries: readonly DirtyEntry[]): void {
    if (this.disposed) return;
    const destroyedRoots: string[] = [];
    const emitBursts: { state: EffectState; count: number }[] = [];
    // LockedToPart awal batch per emitter: pos/vel partikel hidup
    // disimpan di ruang dunia (false) atau lokal jangkar (true),
    // jadi toggle harus mengonversi, bukan menafsir ulang.
    const lockedBefore = new Map<string, boolean>();
    for (const entry of entries) {
      this.classById.set(entry.id, entry.className);
      if (entry.className === 'Workspace') this.workspaceId = entry.id;
      if (entry.changed.includes('Parent') || !this.parents.has(entry.id)) {
        this.parents.set(entry.id, entry.parentId ?? null);
      }
      if (entry.className === 'Attachment' && !entry.destroyed) {
        const existing = this.attachments.get(entry.id);
        const local = attachmentLocalTransformFromDirty(entry, existing);
        this.attachments.set(entry.id, { id: entry.id, ...local });
      }
      if (entry.className === 'Model'
        && (entry.changed.includes('PrimaryPart')
          || !this.modelPrimaryParts.has(entry.id))) {
        this.modelPrimaryParts.set(entry.id, entry.props.PrimaryPartId ?? null);
      }
      if (entry.destroyed) destroyedRoots.push(entry.id);
      if (!EFFECT_CLASSES.has(entry.className)) continue;
      const className = entry.className as EffectClass;
      if (entry.destroyed) continue;
      let state = this.states.get(entry.id);
      const fresh = !state;
      if (!state) {
        state = this.createState(
          entry.id, className, entry.name, defaultSpec(className), false);
      }
      state.name = entry.name;
      if (className === 'ParticleEmitter' && !lockedBefore.has(entry.id)) {
        lockedBefore.set(entry.id, state.spec.lockedToPart);
      }
      if (entry.props.Effect) {
        applyDirtyProps(
          state.spec, className, entry.changed, entry.props.Effect, fresh);
        state.spec = sanitizeSpec(applyPreset(state.spec, className));
        const emitCount = entry.props.Effect.emitCount;
        if (entry.changed.includes('Emit') && emitCount
          && emitCount > 0 && state.className === 'ParticleEmitter') {
          emitBursts.push({ state, count: emitCount });
        }
      }
    }
    // Prune subtree destroyed (ancestry final batch menyelamatkan
    // instance yang pindah keluar sebelum parent lama Destroy).
    for (const root of destroyedRoots) {
      const subtree = [root];
      for (let i = 0; i < subtree.length; i++) {
        for (const [id, parentId] of this.parents) {
          if (parentId === subtree[i] && !subtree.includes(id)) {
            subtree.push(id);
          }
        }
      }
      for (const id of subtree) {
        const state = this.states.get(id);
        if (state) this.disposeState(state);
        this.attachments.delete(id);
        this.modelPrimaryParts.delete(id);
        this.parents.delete(id);
        this.classById.delete(id);
      }
    }
    // Binding jangkar final batch: reset sampel kecepatan emitter
    // yang jangkarnya hilang/berubah di batch ini (termasuk indirect
    // lewat attachment/PrimaryPart) sebelum burst Emit batch yang
    // sama spawn, agar Emit tidak mewarisi kecepatan jangkar lama.
    for (const state of this.states.values()) {
      if (!isParticleEffectClass(state.className)) continue;
      this.reconcileAnchorBinding(state, this.resolveEmitterAnchor(state));
    }
    // Konversi ruang partikel hidup bila LockedToPart berubah neto
    // dalam batch ini, memakai pose jangkar final batch: posisi dan
    // kecepatan dunia sesaat toggle dipertahankan dua arah. Tanpa
    // jangkar, sync di bawah menghapus partikelnya. Burst Emit batch
    // yang sama spawn sesudahnya langsung di ruang baru.
    for (const [id, wasLocked] of lockedBefore) {
      const state = this.states.get(id);
      if (!state || state.spec.lockedToPart === wasLocked
        || state.particles.length === 0) continue;
      const anchor = this.resolveEmitterAnchor(state);
      if (!anchor) continue;
      if (state.spec.lockedToPart) {
        const inverse = anchor.quaternion.clone().invert();
        for (const particle of state.particles) {
          particle.pos.sub(anchor.position).applyQuaternion(inverse);
          particle.vel.applyQuaternion(inverse);
        }
      } else {
        for (const particle of state.particles) {
          particle.pos.applyQuaternion(anchor.quaternion)
            .add(anchor.position);
          particle.vel.applyQuaternion(anchor.quaternion);
        }
      }
    }
    for (const burst of emitBursts) {
      if (this.states.has(burst.state.id)) {
        this.spawnParticles(burst.state, burst.count);
      }
    }
    this.sync();
  }

  setTier(tier: QualityTier): void {
    if (this.tier === tier) return;
    this.tier = tier;
    const caps = this.caps();
    for (const state of this.states.values()) {
      if (state.particles.length > caps.particlesPerEmitter) {
        state.particles.splice(
          0, state.particles.length - caps.particlesPerEmitter);
      }
      if (state.history.length > caps.trailPoints) {
        state.history.splice(0, state.history.length - caps.trailPoints);
      }
    }
    this.trimGlobalParticles();
    this.sync();
  }

  private trimGlobalParticles(): void {
    let total = 0;
    for (const state of this.states.values()) total += state.particles.length;
    const excess = total - this.caps().particlesTotal;
    if (excess <= 0) return;
    // Buang tertua dari emitter urutan id terbalik (deterministik).
    let remaining = excess;
    const emitters = [...this.states.values()]
      .filter((s) => isParticleEffectClass(s.className))
      .sort((a, b) => (a.id < b.id ? 1 : -1));
    for (const state of emitters) {
      if (remaining <= 0) break;
      const drop = Math.min(remaining, state.particles.length);
      state.particles.splice(0, drop);
      remaining -= drop;
    }
  }

  stats(): EffectsStats {
    let emitters = 0;
    let fires = 0;
    let smokes = 0;
    let sparkles = 0;
    let beams = 0;
    let trails = 0;
    let activeRibbons = 0;
    let particlesAlive = 0;
    for (const state of this.states.values()) {
      if (isParticleEffectClass(state.className)) {
        if (state.className === 'Fire') fires++;
        else if (state.className === 'Smoke') smokes++;
        else if (state.className === 'Sparkles') sparkles++;
        else emitters++;
        particlesAlive += state.particles.length;
      } else {
        if (state.className === 'Beam') beams++; else trails++;
        if (state.mesh?.visible) activeRibbons++;
      }
    }
    return {
      tier: this.tier,
      simTime: this.simTime,
      captureAdvanced: this.captureAdvanced,
      emitters, fires, smokes, sparkles, beams, trails,
      activeRibbons, particlesAlive,
      caps: this.caps(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const state of [...this.states.values()]) this.disposeState(state);
    this.group.clear();
  }

  /** Sinkronkan visibilitas + geometri ribbon + atribut partikel. */
  sync(camera?: THREE.Camera): void {
    if (camera) this.lastCamera = camera;
    if (this.disposed) return;
    for (const state of this.states.values()) {
      const spec = state.spec;
      if (isParticleEffectClass(state.className)) {
        const anchor = this.resolveEmitterAnchor(state);
        this.reconcileAnchorBinding(state, anchor);
        if (!anchor) {
          state.particles.length = 0;
          state.spawnAccumulator = 0;
          if (state.mesh) state.mesh.visible = false;
          continue;
        }
        this.ensureMesh(state);
        this.refreshTexture(state);
        this.applyBlending(state);
        this.writeParticleAttributes(state, anchor);
        state.mesh!.visible = state.particles.length > 0;
      } else {
        const a0 = this.resolveAttachment(spec.attachment0Id);
        const a1 = this.resolveAttachment(spec.attachment1Id);
        const eligible = spec.enabled && a0 !== null && a1 !== null
          && this.inWorkspace(state.id) && this.ribbonSelected(state);
        if (state.className === 'Trail') {
          // Reset strip sebelum sampling: gap binding tidak boleh
          // disambung titik reattach, teleport binding sama tetap.
          this.reconcileTrailBinding(
            state, this.trailBindingOf(state, a0, a1));
          if (eligible && a0 && a1) this.sampleTrail(state, a0, a1);
        }
        if (!eligible || !a0 || !a1) {
          if (state.mesh) state.mesh.visible = false;
          // DrawRange basi tidak boleh terbaca sebagai strip lama
          // yang masih digambar selama ribbon sembunyi.
          state.geometry?.setDrawRange(0, 0);
          continue;
        }
        this.ensureMesh(state);
        this.refreshTexture(state);
        this.applyBlending(state);
        const drawn = state.className === 'Beam'
          ? this.writeBeamGeometry(state, a0, a1)
          : this.writeTrailGeometry(state);
        state.mesh!.visible = drawn;
      }
    }
  }

  private applyBlending(state: EffectState): void {
    if (!state.material) return;
    const blending = state.spec.lightEmission >= 0.5
      ? THREE.AdditiveBlending : THREE.NormalBlending;
    if (state.material.blending !== blending) {
      state.material.blending = blending;
      state.material.needsUpdate = true;
    }
    if (state.material instanceof THREE.ShaderMaterial) {
      state.material.uniforms.uZOffset!.value = state.spec.zOffset;
    }
  }

  /** Warna sequence Roblox sRGB -> linear renderer. */
  private linearColor(
    rgb: [number, number, number], scale: number,
  ): [number, number, number] {
    const convert = (c: number) => {
      const clamped = clamp(c, 0, 1, 0);
      const linear = clamped <= 0.04045
        ? clamped / 12.92
        : Math.pow((clamped + 0.055) / 1.055, 2.4);
      return linear * scale;
    };
    return [convert(rgb[0]), convert(rgb[1]), convert(rgb[2])];
  }

  /** Skala warna LightInfluence oleh daylight (aproksimasi). */
  private lightScale(spec: EffectSpec): number {
    return 1 - spec.lightInfluence * (1 - this.daylightScale);
  }

  /** Maju capture sekali ke waktu tetap (screenshot deterministik). */
  advanceCapture(camera?: THREE.Camera): void {
    if (this.disposed) return;
    if (this.captureAdvanced) {
      // Kamera capture bisa pindah antar shot: FaceCamera/ZOffset
      // tetap segar tanpa memajukan simulasi lagi.
      this.sync(camera);
      return;
    }
    this.captureAdvanced = true;
    const steps = Math.round(EFFECT_CAPTURE_SECONDS / EFFECT_STEP_SECONDS);
    for (let i = 0; i < steps; i++) this.step(EFFECT_STEP_SECONDS);
    this.sync(camera);
  }

  /** Update per render: fixed-step accumulator, dt dibatasi. */
  update(dtSeconds: number, camera?: THREE.Camera): void {
    if (this.disposed) return;
    const dt = clamp(dtSeconds, 0, 0.25, 0);
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= EFFECT_STEP_SECONDS && steps < 15) {
      this.step(EFFECT_STEP_SECONDS);
      this.accumulator -= EFFECT_STEP_SECONDS;
      steps++;
    }
    if (steps === 15) this.accumulator = 0;
    this.sync(camera);
  }

  private step(dt: number): void {
    this.simTime += dt;
    const emitters = [...this.states.values()]
      .filter((s) => isParticleEffectClass(s.className))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const state of emitters) {
      const anchor = this.resolveEmitterAnchor(state);
      if (!anchor) {
        this.reconcileAnchorBinding(state, null);
        state.particles.length = 0;
        continue;
      }
      if (anchor.binding !== state.anchorBinding) {
        // Reattach tanpa lewat dirty: jangan baca lompatan posisi
        // antar jangkar sebagai kecepatan warisan langkah ini.
        this.reconcileAnchorBinding(state, anchor);
      } else if (state.anchorPrevPos) {
        state.anchorVelocity.copy(anchor.position)
          .sub(state.anchorPrevPos).divideScalar(dt);
      } else {
        state.anchorVelocity.set(0, 0, 0);
      }
      state.anchorPrevPos = anchor.position.clone();
      const spec = state.spec;
      const scaledDt = dt * spec.timeScale;
      if (spec.enabled && scaledDt > 0) {
        state.spawnAccumulator += spec.rate * scaledDt;
        const count = Math.floor(state.spawnAccumulator);
        state.spawnAccumulator -= count;
        if (count > 0) this.spawnParticles(state, count, anchor);
      }
      const dragFactor = Math.exp(-spec.drag * scaledDt);
      const accel = new THREE.Vector3(...spec.acceleration);
      const inverseQuat = anchor.quaternion.clone().invert();
      for (let i = state.particles.length - 1; i >= 0; i--) {
        const particle = state.particles[i]!;
        particle.age += scaledDt;
        if (particle.age >= particle.life) {
          state.particles.splice(i, 1);
          continue;
        }
        const localAccel = spec.lockedToPart
          ? accel.clone().applyQuaternion(inverseQuat) : accel;
        particle.vel.addScaledVector(localAccel, scaledDt);
        particle.vel.multiplyScalar(dragFactor);
        particle.pos.addScaledVector(particle.vel, scaledDt);
        particle.rotationDeg += particle.rotSpeedDeg * scaledDt;
      }
    }
    // Trail: sampling + kedaluwarsa mengikuti simTime. Binding
    // direkonsiliasi juga di sini (termasuk saat disabled/invalid)
    // agar langkah simulasi tidak menyambung strip lama ke titik
    // reattach sebelum sync berikutnya sempat meresetnya.
    for (const state of this.states.values()) {
      if (state.className !== 'Trail') continue;
      const a0 = state.spec.enabled
        ? this.resolveAttachment(state.spec.attachment0Id) : null;
      const a1 = state.spec.enabled
        ? this.resolveAttachment(state.spec.attachment1Id) : null;
      const binding = this.trailBindingOf(state, a0, a1);
      this.reconcileTrailBinding(state, binding);
      if (binding !== null && a0 && a1) {
        this.sampleTrail(state, a0, a1);
      }
      this.expireTrail(state);
    }
  }

  private spawnParticles(
    state: EffectState, count: number, anchorArg?: AnchorPose,
  ): void {
    const anchor = anchorArg ?? this.resolveEmitterAnchor(state);
    if (!anchor || count <= 0) return;
    // Emit sesudah reattach: binding baru tidak mewarisi sampel lama.
    this.reconcileAnchorBinding(state, anchor);
    const spec = state.spec;
    const caps = this.caps();
    let totalAlive = 0;
    for (const s of this.states.values()) totalAlive += s.particles.length;
    const allowed = Math.min(
      count,
      caps.particlesPerEmitter - state.particles.length,
      caps.particlesTotal - totalAlive,
    );
    if (allowed <= 0) return;
    const rng = state.rng;
    const range = (r: [number, number]) =>
      r[0] + rng() * (r[1] - r[0]);
    for (let i = 0; i < allowed; i++) {
      const { localPos, localDir } = this.spawnPoint(state, anchor);
      const worldPos = localPos.clone()
        .applyQuaternion(anchor.quaternion).add(anchor.position);
      const worldDir = localDir.clone().applyQuaternion(anchor.quaternion);
      const speed = range(spec.speed);
      const worldVel = worldDir.multiplyScalar(speed)
        .addScaledVector(state.anchorVelocity, spec.velocityInheritance);
      let pos = worldPos;
      let vel = worldVel;
      if (spec.lockedToPart) {
        const inverse = anchor.quaternion.clone().invert();
        pos = worldPos.clone().sub(anchor.position).applyQuaternion(inverse);
        vel = worldVel.clone().applyQuaternion(inverse);
      }
      // Fire lapis dalam (SecondaryColor): lebih kecil + pendek.
      // RNG hanya ditarik untuk Fire agar urutan deterministik
      // ParticleEmitter lama tidak berubah.
      const variant = state.className === 'Fire' && rng() < 0.45 ? 1 : 0;
      state.particles.push({
        pos, vel,
        age: 0,
        life: Math.max(0.01, range(spec.lifetime))
          * (variant === 1 ? 0.72 : 1),
        rotationDeg: range(spec.rotation),
        rotSpeedDeg: range(spec.rotSpeed),
        sizeEnvelope: rng() * 2 - 1,
        variant,
        sizeScale: variant === 1 ? 0.55 : 1,
      });
    }
  }

  /** Titik + arah spawn lokal jangkar menurut Shape/Style/InOut. */
  private spawnPoint(
    state: EffectState, anchor: AnchorPose,
  ): { localPos: THREE.Vector3; localDir: THREE.Vector3 } {
    const spec = state.spec;
    const rng = state.rng;
    const size = anchor.size ?? new THREE.Vector3(0, 0, 0);
    const half = size.clone().multiplyScalar(0.5);
    const partial = spec.shapePartial;
    let localPos = new THREE.Vector3();
    let localDir: THREE.Vector3;
    const emissionDir = normalIdVector(spec.emissionDirection);
    if (anchor.size && PRESET_EFFECT_CLASSES.has(state.className)) {
      // Preset lahir di permukaan atas part jangkar (Sparkles di
      // sekelilingnya), bukan terkubur volume part: siluet klasik
      // Fire/Smoke/Sparkles terbaca dari luar part.
      const jitter = (h: number, scale: number) =>
        (rng() * 2 - 1) * h * scale;
      if (state.className === 'Sparkles') {
        localPos = new THREE.Vector3(
          jitter(half.x, 1.15), jitter(half.y, 1.4) + half.y * 0.4,
          jitter(half.z, 1.15));
      } else {
        // Kecepatan negatif (Heat/RiseVelocity < 0) lahir di muka
        // bawah agar tidak terkubur menembus part jangkar.
        const downward = state.className === 'Fire'
          ? spec.heat < 0 : spec.riseVelocity < 0;
        localPos = new THREE.Vector3(
          jitter(half.x, 0.7), downward ? -half.y : half.y,
          jitter(half.z, 0.7));
      }
      localDir = new THREE.Vector3(0, 1, 0);
    } else if (!anchor.size) {
      // Jangkar attachment: titik, arah Top lokal attachment.
      localDir = new THREE.Vector3(0, 1, 0);
    } else if (spec.shape === 'Sphere') {
      const dir = randomUnitVector(rng);
      const radius = Math.min(half.x, half.y, half.z);
      const scale = spec.shapeStyle === 'Surface'
        ? 1 : Math.cbrt(rng());
      localPos = dir.clone().multiplyScalar(radius * scale * partial);
      localDir = shapeInOutDir(dir, spec.shapeInOut, rng);
    } else if (spec.shape === 'Cylinder' || spec.shape === 'Disc') {
      const angle = rng() * Math.PI * 2;
      const radial = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      const radius = Math.min(half.x, half.z);
      const radialScale = spec.shape === 'Disc' || spec.shapeStyle === 'Surface'
        ? 1 : Math.sqrt(rng());
      localPos = radial.clone()
        .multiplyScalar(radius * radialScale * partial);
      if (spec.shape === 'Cylinder') {
        localPos.y = (rng() * 2 - 1) * half.y * partial;
      } else {
        localPos.y = half.y * partial;
      }
      localDir = shapeInOutDir(radial, spec.shapeInOut, rng);
    } else {
      // Box (default).
      const axis = (h: number) => (rng() * 2 - 1) * h * partial;
      localPos = new THREE.Vector3(axis(half.x), axis(half.y), axis(half.z));
      if (spec.shapeStyle === 'Surface') {
        // Proyeksikan ke permukaan searah EmissionDirection.
        if (emissionDir.x !== 0) localPos.x = Math.sign(emissionDir.x) * half.x;
        if (emissionDir.y !== 0) localPos.y = Math.sign(emissionDir.y) * half.y;
        if (emissionDir.z !== 0) localPos.z = Math.sign(emissionDir.z) * half.z;
      }
      localDir = shapeInOutDir(emissionDir, spec.shapeInOut, rng);
    }
    // SpreadAngle: acak arah dalam kerucut (derajat, X/Z lokal).
    const spreadX = THREE.MathUtils.degToRad(spec.spreadAngle[0]) / 2;
    const spreadZ = THREE.MathUtils.degToRad(spec.spreadAngle[1]) / 2;
    if (spreadX > 0 || spreadZ > 0) {
      const euler = new THREE.Euler(
        (rng() * 2 - 1) * spreadX, 0, (rng() * 2 - 1) * spreadZ);
      localDir = localDir.clone().applyEuler(euler);
    }
    if (localDir.lengthSq() < 1e-8) localDir.set(0, 1, 0);
    localDir.normalize();
    return { localPos, localDir };
  }

  private writeParticleAttributes(
    state: EffectState, anchor: AnchorPose,
  ): void {
    const geometry = state.geometry as THREE.InstancedBufferGeometry;
    const pos = geometry.getAttribute('iPos') as THREE.InstancedBufferAttribute;
    const scale = geometry.getAttribute('iScale') as THREE.InstancedBufferAttribute;
    const rot = geometry.getAttribute('iRot') as THREE.InstancedBufferAttribute;
    const color = geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute;
    const spec = state.spec;
    const light = this.lightScale(spec);
    const count = Math.min(
      state.particles.length, EFFECT_CAPS.desktop.particlesPerEmitter);
    for (let i = 0; i < count; i++) {
      const particle = state.particles[i]!;
      const world = spec.lockedToPart
        ? particle.pos.clone().applyQuaternion(anchor.quaternion)
          .add(anchor.position)
        : particle.pos;
      pos.setXYZ(i, world.x, world.y, world.z);
      const fraction = clamp(particle.age / particle.life, 0, 1, 0);
      const size = Math.max(0.001,
        (evalNumberSeq(spec.sizeSeq, fraction)
        + particle.sizeEnvelope
          * evalNumberEnvelope(spec.sizeSeq, fraction))
        * particle.sizeScale);
      const squash = clamp(evalNumberSeq(spec.squashSeq, fraction), -1, 10, 0);
      scale.setXY(i, size, size * (1 + squash));
      rot.setX(i, THREE.MathUtils.degToRad(particle.rotationDeg));
      const [r, g, b] = evalColorSeq(
        particle.variant === 1 ? spec.secondaryColorSeq : spec.colorSeq,
        fraction);
      const alpha = clamp(
        1 - evalNumberSeq(spec.transparencySeq, fraction), 0, 1, 1);
      const [lr, lg, lb] = this.linearColor([r, g, b], light);
      color.setXYZW(i, lr, lg, lb, alpha);
    }
    geometry.instanceCount = count;
    pos.needsUpdate = true;
    scale.needsUpdate = true;
    rot.needsUpdate = true;
    color.needsUpdate = true;
  }

  /** Ribbon Beam: Bezier kubik antar attachment. */
  private writeBeamGeometry(
    state: EffectState,
    a0: { position: THREE.Vector3; quaternion: THREE.Quaternion },
    a1: { position: THREE.Vector3; quaternion: THREE.Quaternion },
  ): boolean {
    const spec = state.spec;
    const segments = Math.max(1,
      Math.min(spec.segments, this.caps().beamSegments));
    const p0 = a0.position;
    const p3 = a1.position;
    const look0 = new THREE.Vector3(0, 0, -1).applyQuaternion(a0.quaternion);
    const look1 = new THREE.Vector3(0, 0, -1).applyQuaternion(a1.quaternion);
    const p1 = p0.clone().addScaledVector(look0, spec.curveSize0);
    const p2 = p3.clone().addScaledVector(look1, spec.curveSize1);
    const cameraPos = this.lastCamera?.position ?? new THREE.Vector3(0, 0, 100);
    const up0 = new THREE.Vector3(0, 1, 0).applyQuaternion(a0.quaternion);
    const up1 = new THREE.Vector3(0, 1, 0).applyQuaternion(a1.quaternion);
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      points.push(cubicBezier(p0, p1, p2, p3, t));
    }
    const lengths = cumulativeLengths(points);
    const totalLength = lengths[lengths.length - 1] ?? 0;
    const light = this.lightScale(spec);
    return this.writeRibbon(state, points.map((point, i) => {
      const t = i / segments;
      const tangent = ribbonTangent(points, i);
      let side: THREE.Vector3;
      if (spec.faceCamera) {
        side = new THREE.Vector3().crossVectors(
          tangent, cameraPos.clone().sub(point));
      } else {
        const up = up0.clone().lerp(up1, t);
        side = up.sub(tangent.clone()
          .multiplyScalar(up.dot(tangent)));
      }
      if (side.lengthSq() < 1e-8) {
        side = new THREE.Vector3().crossVectors(
          tangent, new THREE.Vector3(0, 1, 0));
      }
      if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
      side.normalize();
      const width = spec.width0 + (spec.width1 - spec.width0) * t;
      const [r, g, b] = evalColorSeq(spec.colorSeq, t);
      const alpha = clamp(
        1 - evalNumberSeq(spec.transparencySeq, t), 0, 1, 1);
      const u = this.textureU(spec, lengths[i]!, totalLength, t, true);
      return {
        left: point.clone().addScaledVector(side, width / 2),
        right: point.clone().addScaledVector(side, -width / 2),
        color: [
          ...this.linearColor([r, g, b], spec.brightness * light),
          alpha,
        ] as [number, number, number, number],
        u,
      };
    }), cameraPos, spec.zOffset);
  }

  private textureU(
    spec: EffectSpec, arcLength: number, totalLength: number,
    t: number, scroll: boolean,
  ): number {
    const scrollOffset = scroll ? this.simTime * spec.textureSpeed : 0;
    if (spec.textureMode === 'Wrap') {
      return arcLength / spec.textureLength - scrollOffset;
    }
    if (spec.textureMode === 'Static') {
      return arcLength / spec.textureLength;
    }
    // Stretch: satu pengulangan sepanjang ribbon.
    return t - scrollOffset * (totalLength > 0 ? 1 : 0);
  }

  private sampleTrail(
    state: EffectState,
    a0: { position: THREE.Vector3 },
    a1: { position: THREE.Vector3 },
  ): void {
    const last = state.history[state.history.length - 1];
    if (last) {
      // Displacement endpoint, bukan midpoint: rotasi di tempat
      // (mis. 90 derajat) menggerakkan kedua endpoint walau
      // midpoint diam, dan harus tersampling agar ribbon mengikuti.
      const moved = Math.max(
        a0.position.distanceTo(last.a0),
        a1.position.distanceTo(last.a1));
      if (moved < state.spec.minLength) return;
    }
    state.history.push({
      a0: a0.position.clone(), a1: a1.position.clone(), time: this.simTime,
    });
    const cap = this.caps().trailPoints;
    if (state.history.length > cap) {
      state.history.splice(0, state.history.length - cap);
    }
    this.expireTrail(state);
  }

  private expireTrail(state: EffectState): void {
    const spec = state.spec;
    while (state.history.length > 0
      && this.simTime - state.history[0]!.time > spec.trailLifetime) {
      state.history.shift();
    }
    if (spec.maxLength > 0) {
      // Potong dari ekor sampai panjang busur <= MaxLength.
      let total = 0;
      let keepFrom = 0;
      for (let i = state.history.length - 1; i > 0; i--) {
        const a = state.history[i]!;
        const b = state.history[i - 1]!;
        total += midOf(a).distanceTo(midOf(b));
        if (total > spec.maxLength) {
          keepFrom = i;
          break;
        }
      }
      if (keepFrom > 0) state.history.splice(0, keepFrom);
    }
  }

  /** Ribbon Trail dari riwayat titik attachment. */
  private writeTrailGeometry(state: EffectState): boolean {
    const spec = state.spec;
    this.expireTrail(state);
    if (state.history.length < 2) {
      // Strip degenerat (titik segar sesudah reset/kedaluwarsa):
      // drawRange lama tidak boleh tertinggal di geometri.
      state.geometry?.setDrawRange(0, 0);
      return false;
    }
    const cameraPos = this.lastCamera?.position ?? new THREE.Vector3(0, 0, 100);
    const centers = state.history.map(midOf);
    const lengths = cumulativeLengths(centers);
    const totalLength = lengths[lengths.length - 1] ?? 0;
    const light = this.lightScale(spec);
    // Urutan gambar: kepala (terbaru) dulu agar t=0 di kepala.
    const rows = [];
    for (let i = state.history.length - 1; i >= 0; i--) {
      const point = state.history[i]!;
      const ageFraction = clamp(
        (this.simTime - point.time) / spec.trailLifetime, 0, 1, 0);
      const widthScale = Math.max(0,
        evalNumberSeq(spec.widthScaleSeq, ageFraction));
      const center = centers[i]!;
      let left: THREE.Vector3;
      let right: THREE.Vector3;
      if (spec.faceCamera) {
        const tangent = ribbonTangent(centers, i);
        let side = new THREE.Vector3().crossVectors(
          tangent, cameraPos.clone().sub(center));
        if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
        side.normalize();
        const halfWidth = point.a0.distanceTo(point.a1) / 2 * widthScale;
        left = center.clone().addScaledVector(side, halfWidth);
        right = center.clone().addScaledVector(side, -halfWidth);
      } else {
        left = center.clone()
          .add(point.a0.clone().sub(center).multiplyScalar(widthScale));
        right = center.clone()
          .add(point.a1.clone().sub(center).multiplyScalar(widthScale));
      }
      const [r, g, b] = evalColorSeq(spec.colorSeq, ageFraction);
      const alpha = clamp(
        1 - evalNumberSeq(spec.transparencySeq, ageFraction), 0, 1, 1);
      const arcFromHead = totalLength - lengths[i]!;
      rows.push({
        left, right,
        color: [
          ...this.linearColor([r, g, b], spec.brightness * light),
          alpha,
        ] as [number, number, number, number],
        u: this.textureU(
          spec, arcFromHead, totalLength,
          totalLength > 0 ? arcFromHead / totalLength : 0, false),
      });
    }
    return this.writeRibbon(state, rows, cameraPos, 0);
  }

  private writeRibbon(
    state: EffectState,
    rows: {
      left: THREE.Vector3; right: THREE.Vector3;
      color: [number, number, number, number]; u: number;
    }[],
    cameraPos: THREE.Vector3,
    zOffset: number,
  ): boolean {
    const geometry = state.geometry!;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const color = geometry.getAttribute('color') as THREE.BufferAttribute;
    const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
    const maxRows = position.count / 2;
    const count = Math.min(rows.length, maxRows);
    if (count < 2) {
      geometry.setDrawRange(0, 0);
      return false;
    }
    for (let i = 0; i < count; i++) {
      const row = rows[i]!;
      for (const [slot, point, v] of [
        [i * 2, row.left, 0], [i * 2 + 1, row.right, 1],
      ] as const) {
        const shifted = zOffset !== 0
          ? point.clone().add(cameraPos.clone().sub(point)
            .normalize().multiplyScalar(zOffset))
          : point;
        position.setXYZ(slot, shifted.x, shifted.y, shifted.z);
        color.setXYZW(
          slot, row.color[0], row.color[1], row.color[2], row.color[3]);
        uv.setXY(slot, row.u, v);
      }
    }
    geometry.setDrawRange(0, (count - 1) * 6);
    position.needsUpdate = true;
    color.needsUpdate = true;
    uv.needsUpdate = true;
    return true;
  }
}

function midOf(point: TrailPoint): THREE.Vector3 {
  return point.a0.clone().add(point.a1).multiplyScalar(0.5);
}

function cumulativeLengths(points: THREE.Vector3[]): number[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1]! + points[i]!.distanceTo(points[i - 1]!));
  }
  return lengths;
}

function ribbonTangent(points: THREE.Vector3[], i: number): THREE.Vector3 {
  const prev = points[Math.max(0, i - 1)]!;
  const next = points[Math.min(points.length - 1, i + 1)]!;
  const tangent = next.clone().sub(prev);
  if (tangent.lengthSq() < 1e-10) return new THREE.Vector3(1, 0, 0);
  return tangent.normalize();
}

function cubicBezier(
  p0: THREE.Vector3, p1: THREE.Vector3,
  p2: THREE.Vector3, p3: THREE.Vector3, t: number,
): THREE.Vector3 {
  const u = 1 - t;
  return p0.clone().multiplyScalar(u * u * u)
    .addScaledVector(p1, 3 * u * u * t)
    .addScaledVector(p2, 3 * u * t * t)
    .addScaledVector(p3, t * t * t);
}

function normalIdVector(name: string): THREE.Vector3 {
  switch (name) {
    case 'Bottom': return new THREE.Vector3(0, -1, 0);
    case 'Front': return new THREE.Vector3(0, 0, -1);
    case 'Back': return new THREE.Vector3(0, 0, 1);
    case 'Left': return new THREE.Vector3(-1, 0, 0);
    case 'Right': return new THREE.Vector3(1, 0, 0);
    default: return new THREE.Vector3(0, 1, 0); // Top
  }
}

function randomUnitVector(rng: () => number): THREE.Vector3 {
  const z = rng() * 2 - 1;
  const angle = rng() * Math.PI * 2;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return new THREE.Vector3(r * Math.cos(angle), z, r * Math.sin(angle));
}

function shapeInOutDir(
  outward: THREE.Vector3, mode: string, rng: () => number,
): THREE.Vector3 {
  if (mode === 'Inward') return outward.clone().multiplyScalar(-1);
  if (mode === 'InAndOut') {
    return outward.clone().multiplyScalar(rng() < 0.5 ? -1 : 1);
  }
  return outward.clone();
}

/** Transform lokal attachment dari properti bundle. */
function attachmentLocalTransform(
  properties: Record<string, unknown>,
): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
  const cframe = properties.CFrame as
    { $type?: string; value?: { position?: number[]; rotation?: number[] } }
    | undefined;
  if (cframe?.$type === 'CFrame' && cframe.value) {
    const p = cframe.value.position ?? [0, 0, 0];
    const r = cframe.value.rotation;
    const quaternion = new THREE.Quaternion();
    if (Array.isArray(r) && r.length === 9) {
      const matrix = new THREE.Matrix4().set(
        r[0]!, r[1]!, r[2]!, 0,
        r[3]!, r[4]!, r[5]!, 0,
        r[6]!, r[7]!, r[8]!, 0,
        0, 0, 0, 1);
      quaternion.setFromRotationMatrix(matrix);
    }
    return {
      position: new THREE.Vector3(p[0] ?? 0, p[1] ?? 0, p[2] ?? 0),
      quaternion,
    };
  }
  const position = properties.Position as
    { $type?: string; value?: number[] } | undefined;
  const v = position?.value ?? [0, 0, 0];
  return {
    position: new THREE.Vector3(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0),
    quaternion: new THREE.Quaternion(),
  };
}

/** Transform lokal attachment dari dirty (CFrame/Position berubah). */
function attachmentLocalTransformFromDirty(
  entry: DirtyEntry, existing: AttachmentState | undefined,
): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
  const position = existing?.position.clone() ?? new THREE.Vector3();
  const quaternion = existing?.quaternion.clone() ?? new THREE.Quaternion();
  if (entry.changed.includes('CFrame') && entry.props.CFrame) {
    const p = entry.props.CFrame.position;
    position.set(p[0], p[1], p[2]);
    const r = entry.props.CFrame.rotation;
    if (Array.isArray(r) && r.length === 9) {
      const matrix = new THREE.Matrix4().set(
        r[0]!, r[1]!, r[2]!, 0,
        r[3]!, r[4]!, r[5]!, 0,
        r[6]!, r[7]!, r[8]!, 0,
        0, 0, 0, 1);
      quaternion.setFromRotationMatrix(matrix);
    }
  }
  return { position, quaternion };
}
