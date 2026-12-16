import * as THREE from 'three';
import type { BundleInstance } from '../bundle/validateBundle';
import { LIGHTING } from './lighting';
import { getBoolean, getColor3, getNumber } from './typed';
import type { QualityTier } from './quality';

/**
 * Post-processing ringan (ADR-0044): efek PostEffect anak Lighting
 * (ColorCorrection/Bloom/Blur/DepthOfField/SunRays) + Lighting
 * ExposureCompensation, dirender satu pipeline WebGLRenderer
 * three@0.187.0 (pin repo, addons ES module, bukan WebGPU).
 *
 * Tier (performance guard):
 * - low: post OFF total. Render langsung ke canvas, TIDAK ada
 *   render target dialokasikan dan tidak ada pass tambahan.
 * - standard: scene -> RT HDR linear -> satu pass composite
 *   (exposure + ACES + ColorCorrection + BlurEffect + FXAA 5-tap).
 * - desktop: standard + selective bloom (bright-pass max-channel
 *   supaya neon jenuh lolos threshold walau luminance-nya rendah,
 *   blur separabel resolusi seperempat) + DepthOfField (depth
 *   texture) + SunRays radial. Target bloom/depth hanya
 *   dialokasikan bila efeknya terpilih+aktif di tier desktop.
 *
 * Scene ke RT tidak di-tonemap/di-sRGB oleh three (itu hanya
 * untuk canvas), jadi composite melakukan ACES + sRGB sendiri
 * dengan exposure yang sama seperti jalur langsung
 * (LIGHTING.toneExposure x 2^ExposureCompensation). Fog harus
 * memakai warna horizon linear mentah saat post aktif (bukan
 * pra-ACES jalur langsung); ProxyRenderer menukarnya per frame.
 *
 * Seleksi efek deterministik: per kelas, anak Lighting pertama
 * (urutan bundle, lalu urutan runtime) yang Enabled terpilih.
 * Lighting yang dimaksud adalah service kanonik DataModel
 * (identitas yang sama dengan game:GetService("Lighting")):
 * anak Lighting pertama DataModel, atau service sintetis
 * ber-id bebas-tabrakan (`service:Lighting`, atau
 * `service:Lighting#synthetic-N` pertama yang tidak dipakai
 * instance authored) bila bundle tidak membawanya. Efek
 * unparented (parentId null), anak Lighting liar di luar
 * DataModel, anak instance authored yang kebetulan ber-id
 * `service:Lighting`, dan parentId arbitrer lain bukan anak
 * service kanonik dan tidak terpilih.
 * Duplikat/di luar Lighting/disabled tidak diterapkan dan
 * ter-account di report buildScene. Registry hidup menerima
 * dirty Luau (prop/Parent/Enabled/Destroy) dengan merge
 * per-property; snapshot basi tidak menimpa nilai terbaru.
 */

export const POST_EFFECT_CLASSES = [
  'ColorCorrectionEffect', 'BloomEffect', 'BlurEffect',
  'DepthOfFieldEffect', 'SunRaysEffect',
] as const;
export type PostEffectClass = typeof POST_EFFECT_CLASSES[number];

export function isPostEffectClass(className: string): className is PostEffectClass {
  return (POST_EFFECT_CLASSES as readonly string[]).includes(className);
}

/** Tier minimum yang menerapkan kelas efek ini. */
export function postEffectMinTier(className: PostEffectClass): QualityTier {
  return className === 'ColorCorrectionEffect' || className === 'BlurEffect'
    ? 'standard' : 'desktop';
}

const TIER_RANK: Record<QualityTier, number> = { low: 0, standard: 1, desktop: 2 };

export function postEffectAppliedAtTier(
  className: PostEffectClass, tier: QualityTier,
): boolean {
  return TIER_RANK[tier] >= TIER_RANK[postEffectMinTier(className)];
}

export interface ColorCorrectionProps {
  brightness: number; contrast: number; saturation: number;
  tint: THREE.Color;
}
export interface BloomProps { intensity: number; size: number; threshold: number }
export interface BlurProps { size: number }
export interface DepthOfFieldProps {
  farIntensity: number; focusDistance: number;
  inFocusRadius: number; nearIntensity: number;
}
export interface SunRaysProps { intensity: number; spread: number }

export interface ResolvedPost {
  /** Lighting.ExposureCompensation ter-clamp (stop). */
  exposureCompensation: number;
  colorCorrection: ColorCorrectionProps | null;
  bloom: BloomProps | null;
  blur: BlurProps | null;
  depthOfField: DepthOfFieldProps | null;
  sunRays: SunRaysProps | null;
  /** Id instance terpilih per kelas (bukti/diagnostik). */
  selectedIds: Partial<Record<PostEffectClass, string>>;
}

/** Default terverifikasi Lune 0.11.2 Instance.new (ADR-0044). */
export const POST_DEFAULTS = {
  colorCorrection: { brightness: 0, contrast: 0, saturation: 0 },
  bloom: { intensity: 0.4, size: 24, threshold: 0.95 },
  blur: { size: 24 },
  depthOfField: {
    farIntensity: 0.75, focusDistance: 0.05,
    inFocusRadius: 10, nearIntensity: 0.75,
  },
  sunRays: { intensity: 0.25, spread: 1 },
} as const;

const clamp = THREE.MathUtils.clamp;
const finiteOr = (v: number | undefined, fallback: number) =>
  v !== undefined && Number.isFinite(v) ? v : fallback;

/** Exposure efektif composite: basis V2 x 2^stop ter-clamp. */
export function exposureFactor(exposureCompensation: number): number {
  return LIGHTING.toneExposure
    * Math.pow(2, clamp(finiteOr(exposureCompensation, 0), -4, 4));
}

/**
 * Grade ColorCorrection pada warna LDR linear sesudah ACES
 * (cermin CPU shader composite): tint -> brightness -> contrast
 * di sekitar 0,5 -> saturation terhadap luminance Rec.709.
 * Netral (0/0/0/putih) = identitas persis.
 */
export function gradeColor(
  color: THREE.Color, cc: ColorCorrectionProps | null,
): THREE.Color {
  const out = color.clone();
  if (!cc) return out;
  out.r *= cc.tint.r; out.g *= cc.tint.g; out.b *= cc.tint.b;
  const brightness = clamp(cc.brightness, -1, 1);
  const contrast = clamp(1 + cc.contrast, 0, 3);
  const saturation = clamp(1 + cc.saturation, 0, 3);
  for (const key of ['r', 'g', 'b'] as const) {
    out[key] = (out[key] + brightness - 0.5) * contrast + 0.5;
  }
  const luma = 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b;
  for (const key of ['r', 'g', 'b'] as const) {
    out[key] = clamp(luma + (out[key] - luma) * saturation, 0, 1);
  }
  return out;
}

/**
 * Bobot bright-pass bloom selektif neon: soft-knee pada kanal
 * maksimum (bukan luminance) supaya neon merah/magenta jenuh
 * (luminance rendah, kanal maks tinggi) tetap lolos threshold
 * authored, sementara permukaan siang biasa di bawah threshold
 * tidak ikut berbloom. 0 di bawah threshold, 1 di threshold+0,5.
 */
export function bloomBrightWeight(
  color: { r: number; g: number; b: number }, threshold: number,
): number {
  const peak = Math.max(color.r, color.g, color.b);
  const t = clamp(finiteOr(threshold, POST_DEFAULTS.bloom.threshold), 0, 4);
  const x = clamp((peak - t) / 0.5, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Kekuatan additif bloom composite dari Intensity authored. */
export function bloomStrength(intensity: number): number {
  return clamp(finiteOr(intensity, POST_DEFAULTS.bloom.intensity), 0, 2) * 0.75;
}

/** Langkah texel blur separabel bloom dari Size authored. */
export function bloomBlurStep(size: number): number {
  return clamp(finiteOr(size, POST_DEFAULTS.bloom.size) / 24, 0.25, 2);
}

/** Radius blur layar (piksel @ tinggi 640) dari BlurEffect.Size. */
export function blurRadiusPx(size: number, viewportHeight = 640): number {
  return clamp(finiteOr(size, POST_DEFAULTS.blur.size), 0, 56)
    * 0.35 * Math.max(viewportHeight, 1) / 640;
}

/**
 * Circle-of-confusion DOF 0..1: tajam di
 * [FocusDistance-InFocusRadius, FocusDistance+InFocusRadius],
 * blur dekat tumbuh ke arah kamera (NearIntensity), blur jauh
 * mencapai FarIntensity di 2x tepi jauh rentang tajam.
 */
export function depthOfFieldCoc(
  distance: number, dof: DepthOfFieldProps,
): number {
  if (!Number.isFinite(distance) || distance < 0) return 0;
  const focus = Math.max(finiteOr(dof.focusDistance, 0.05), 0);
  const radius = Math.max(finiteOr(dof.inFocusRadius, 10), 0);
  const nearEdge = Math.max(focus - radius, 0);
  const farEdge = focus + radius;
  if (distance < nearEdge) {
    const t = clamp((nearEdge - distance) / Math.max(nearEdge, 1), 0, 1);
    return clamp(finiteOr(dof.nearIntensity, 0.75), 0, 1) * t;
  }
  if (distance > farEdge) {
    const t = clamp((distance - farEdge) / Math.max(farEdge, 1), 0, 1);
    return clamp(finiteOr(dof.farIntensity, 0.75), 0, 1) * t;
  }
  return 0;
}

/** Kekuatan additif SunRays dari Intensity/Spread authored. */
export function sunRaysStrength(props: SunRaysProps): number {
  return clamp(finiteOr(props.intensity, 0.25), 0, 1)
    * clamp(finiteOr(props.spread, 1), 0, 2) * 0.35;
}

/**
 * Faktor blend FXAA 5-tap (cermin CPU shader): 0 bila rentang
 * luminance tetangga di bawah ambang kontras (area datar tidak
 * disentuh), naik monoton dengan kontras tepi, cap 0,5 supaya
 * piksel pusat tidak pernah digantikan penuh oleh tetangga.
 */
export function fxaaBlendFactor(
  center: number, north: number, south: number,
  east: number, west: number,
): number {
  const lo = Math.min(center, north, south, east, west);
  const hi = Math.max(center, north, south, east, west);
  const range = hi - lo;
  if (range < Math.max(0.01, hi * 0.125)) return 0;
  return clamp(range * 1.5, 0, 0.5);
}

interface PostEntry {
  id: string;
  className: PostEffectClass;
  parentId: string | null;
  /** Urutan seleksi deterministik: bundle dulu, runtime sesudah. */
  order: number;
  enabled: boolean;
  /** Prop mentah ter-merge per-property dari bundle/dirty. */
  props: Record<string, number | [number, number, number] | undefined>;
}

/** Prop numerik/warna per kelas (nama Roblox persis). */
const POST_PROPS: Record<PostEffectClass, readonly string[]> = {
  ColorCorrectionEffect: ['Brightness', 'Contrast', 'Saturation', 'TintColor'],
  BloomEffect: ['Intensity', 'Size', 'Threshold'],
  BlurEffect: ['Size'],
  DepthOfFieldEffect: ['FarIntensity', 'FocusDistance', 'InFocusRadius', 'NearIntensity'],
  SunRaysEffect: ['Intensity', 'Spread'],
};

export type PostSelectionStatus =
  | 'selected' | 'disabled' | 'duplicate' | 'outside-lighting';

/**
 * Id dasar service Lighting sintetis DataModel bila bundle
 * tidak membawa anak Lighting DataModel (cermin bootstrap
 * datamodel.luau: `service:{serviceName}`). Id dasar ini
 * hanya dipakai bila tidak ada instance authored yang sudah
 * memakainya; lihat syntheticLightingId.
 */
export const SYNTHETIC_LIGHTING_ID = 'service:Lighting';

/**
 * Id service Lighting sintetis yang bebas tabrakan dengan id
 * authored bundle (Dot PR73 loop3 P2). Algoritme deterministik
 * yang sama persis dengan bootstrap datamodel.luau (yang
 * memeriksa recordsById saat membuat service): kandidat
 * `service:Lighting`, lalu `service:Lighting#synthetic-1`,
 * `#synthetic-2`, ... pertama yang tidak dipakai instance
 * authored mana pun. Tanpa ini, Folder/Lighting liar authored
 * ber-id `service:Lighting` dan service GetService berbagi
 * satu identitas di dirty transport: anak Folder terbaca anak
 * service dan dirty Lighting liar terbaca dirty service.
 * Server/client/renderer menghitung id yang sama dari bundle
 * yang sama, jadi replikasi + dirty tetap konsisten.
 */
export function syntheticLightingId(
  instances: readonly BundleInstance[],
): string {
  const ids = new Set(instances.map((i) => i.id));
  let candidate = SYNTHETIC_LIGHTING_ID;
  for (let suffix = 1; ids.has(candidate); suffix++) {
    candidate = `${SYNTHETIC_LIGHTING_ID}#synthetic-${suffix}`;
  }
  return candidate;
}

/**
 * Instance Lighting authored yang menjadi service kanonik
 * DataModel, atau null bila service-nya sintetis. Cermin
 * persis bootstrap datamodel.luau: gameRecord = DataModel
 * pertama (sintetis id "game" bila tidak ada); instance
 * ber-parentId null / dangling menjadi anak gameRecord;
 * service = anak gameRecord pertama berkelas Lighting.
 * Lighting di Workspace/Folder dan Lighting anak DataModel
 * kedua adalah instance liar, bukan service GetService.
 */
export function canonicalLightingInstance(
  instances: readonly BundleInstance[],
): BundleInstance | null {
  const game = instances.find((i) => i.className === 'DataModel');
  const ids = new Set(instances.map((i) => i.id));
  const isGameChild = (inst: BundleInstance): boolean =>
    inst !== game && (inst.parentId === null
      || !ids.has(inst.parentId)
      || (game !== undefined && inst.parentId === game.id));
  return instances.find(
    (i) => i.className === 'Lighting' && isGameChild(i)) ?? null;
}

/**
 * Id Lighting kanonik: authored anak DataModel, else sintetis
 * bebas-tabrakan (syntheticLightingId).
 */
export function canonicalLightingId(
  instances: readonly BundleInstance[],
): string {
  return canonicalLightingInstance(instances)?.id
    ?? syntheticLightingId(instances);
}

/**
 * Registry efek hidup satu scene: di-seed dari bundle, menerima
 * dirty Luau, dan me-resolve konfigurasi terpilih secara
 * deterministik. Tidak memiliki resource GPU (pipeline yang
 * memiliki target), jadi dispose scene tidak menyisakan target.
 */
export class PostEffects {
  private entries = new Map<string, PostEntry>();
  private nextOrder = 0;
  /**
   * Id Lighting service kanonik DataModel (authored anak
   * DataModel, atau sintetis bebas-tabrakan). Hanya anak
   * langsung id ini yang terpilih; scene memakai id yang sama
   * untuk gate dirty Lighting lingkungan + Sky/Atmosphere.
   */
  readonly lightingId: string;
  exposureCompensation: number;
  /** Naik tiap mutasi nyata; pipeline/stats membaca versi ini. */
  version = 0;

  constructor(instances: readonly BundleInstance[]) {
    const lighting = canonicalLightingInstance(instances);
    this.lightingId = lighting?.id ?? syntheticLightingId(instances);
    this.exposureCompensation = lighting
      ? getNumber(lighting, 'ExposureCompensation') ?? 0 : 0;
    for (const inst of instances) {
      if (!isPostEffectClass(inst.className)) continue;
      const entry: PostEntry = {
        id: inst.id, className: inst.className,
        // Service sintetis tidak ada di bundle: efek authored
        // ber-parentId sama dengan id sintetis adalah dangling
        // (di bootstrap menjadi anak DataModel), bukan anak
        // service GetService. Anak instance authored ber-id
        // `service:Lighting` kini ber-parentId berbeda dari id
        // sintetis bebas-tabrakan, jadi otomatis ineligible
        // termasuk dirty prop-only-nya (Dot PR73 loop3 P2).
        // Normalisasi dangling ke null sampai dirty Parent
        // runtime membuktikan reparent sungguhan ke service.
        parentId: !lighting && inst.parentId === this.lightingId
          ? null : inst.parentId,
        order: this.nextOrder++,
        enabled: getBoolean(inst, 'Enabled') !== false,
        props: {},
      };
      for (const name of POST_PROPS[inst.className]) {
        if (name === 'TintColor') {
          const tint = getColor3(inst, name);
          // Simpan komponen sRGB authored; resolve mengonversi.
          if (tint) {
            const srgb = tint.getRGB(new THREE.Color(), THREE.SRGBColorSpace);
            entry.props[name] = [srgb.r, srgb.g, srgb.b];
          }
        } else {
          const value = getNumber(inst, name);
          if (value !== null) entry.props[name] = value;
        }
      }
      this.entries.set(inst.id, entry);
    }
  }

  /**
   * Anak Lighting service kanonik saja. Efek unparented/root
   * (parentId null), anak Lighting liar, dan parentId arbitrer
   * lain tidak lolos seleksi (Dot PR73 P2 loop1+loop2).
   */
  private isLightingChild(entry: PostEntry): boolean {
    return entry.parentId === this.lightingId;
  }

  /** Status seleksi satu instance bundle (accounting report). */
  statusOf(id: string): PostSelectionStatus {
    const entry = this.entries.get(id);
    if (!entry || !this.isLightingChild(entry)) return 'outside-lighting';
    if (!entry.enabled) return 'disabled';
    const selected = this.selectedEntry(entry.className);
    return selected?.id === id ? 'selected' : 'duplicate';
  }

  private selectedEntry(className: PostEffectClass): PostEntry | null {
    let best: PostEntry | null = null;
    for (const entry of this.entries.values()) {
      if (entry.className !== className || !entry.enabled
        || !this.isLightingChild(entry)) continue;
      if (!best || entry.order < best.order) best = entry;
    }
    return best;
  }

  /**
   * Terapkan dirty entry efek/Lighting. Merge per-property:
   * hanya key di `changed` yang menimpa entri dikenal; entri
   * baru di-seed dari snapshot penuh (Instance.new + Parent
   * satu frame, changed hanya Parent). Mengembalikan true bila
   * konfigurasi terpilih mungkin berubah.
   */
  applyDirty(entry: {
    id: string; className: string; parentId: string | null;
    destroyed: boolean; changed?: readonly string[];
    props: Record<string, unknown>;
  }): boolean {
    if (entry.className === 'Lighting') {
      // Hanya service kanonik yang menggerakkan exposure:
      // Lighting liar (di luar DataModel / duplikat) tidak
      // boleh menimpa ExposureCompensation GetService.
      if (entry.id !== this.lightingId || entry.destroyed) return false;
      const changed = !entry.changed
        || entry.changed.includes('ExposureCompensation');
      const value = entry.props.ExposureCompensation;
      if (changed && typeof value === 'number' && Number.isFinite(value)
        && value !== this.exposureCompensation) {
        this.exposureCompensation = value;
        this.version++;
        return true;
      }
      return false;
    }
    if (!isPostEffectClass(entry.className)) return false;
    if (entry.destroyed) {
      if (!this.entries.delete(entry.id)) return false;
      this.version++;
      return true;
    }
    const changed = (key: string) =>
      !entry.changed || entry.changed.includes(key);
    let state = this.entries.get(entry.id);
    const seeded = !state;
    if (!state) {
      state = {
        id: entry.id, className: entry.className,
        parentId: entry.parentId, order: this.nextOrder++,
        enabled: true, props: {},
      };
      this.entries.set(entry.id, state);
    }
    let mutated = seeded;
    if (seeded || changed('Parent')) {
      if (state.parentId !== entry.parentId) mutated = true;
      state.parentId = entry.parentId;
    }
    if ((seeded || changed('Enabled'))
      && typeof entry.props.Enabled === 'boolean'
      && state.enabled !== entry.props.Enabled) {
      state.enabled = entry.props.Enabled;
      mutated = true;
    }
    for (const name of POST_PROPS[entry.className]) {
      if (!seeded && !changed(name)) continue;
      // Size efek dikirim sebagai EffectSize: DirtyEntry.props.Size
      // sudah berarti Vector3 part (precedent AtmosphereColor).
      const value = entry.props[name === 'Size' ? 'EffectSize' : name];
      if (name === 'TintColor') {
        if (Array.isArray(value) && value.length === 3
          && value.every((v) => typeof v === 'number' && Number.isFinite(v))) {
          state.props[name] = [value[0]!, value[1]!, value[2]!];
          mutated = true;
        }
      } else if (typeof value === 'number' && Number.isFinite(value)
        && state.props[name] !== value) {
        state.props[name] = value;
        mutated = true;
      }
    }
    if (mutated) this.version++;
    return mutated;
  }

  /** Konfigurasi terpilih ter-clamp untuk pipeline/stats. */
  resolve(): ResolvedPost {
    const num = (entry: PostEntry | null, name: string, fallback: number) => {
      const value = entry?.props[name];
      return typeof value === 'number' ? finiteOr(value, fallback) : fallback;
    };
    const cc = this.selectedEntry('ColorCorrectionEffect');
    const bloom = this.selectedEntry('BloomEffect');
    const blur = this.selectedEntry('BlurEffect');
    const dof = this.selectedEntry('DepthOfFieldEffect');
    const rays = this.selectedEntry('SunRaysEffect');
    const selectedIds: ResolvedPost['selectedIds'] = {};
    for (const entry of [cc, bloom, blur, dof, rays]) {
      if (entry) selectedIds[entry.className] = entry.id;
    }
    const tintRaw = cc?.props.TintColor;
    return {
      exposureCompensation: clamp(
        finiteOr(this.exposureCompensation, 0), -4, 4),
      colorCorrection: cc ? {
        brightness: clamp(num(cc, 'Brightness', 0), -1, 1),
        contrast: clamp(num(cc, 'Contrast', -0), -1, 2),
        saturation: clamp(num(cc, 'Saturation', 0), -1, 2),
        tint: Array.isArray(tintRaw)
          ? new THREE.Color().setRGB(
            clamp(tintRaw[0], 0, 4), clamp(tintRaw[1], 0, 4),
            clamp(tintRaw[2], 0, 4), THREE.SRGBColorSpace)
          : new THREE.Color(1, 1, 1),
      } : null,
      bloom: bloom ? {
        intensity: clamp(num(bloom, 'Intensity', POST_DEFAULTS.bloom.intensity), 0, 2),
        size: clamp(num(bloom, 'Size', POST_DEFAULTS.bloom.size), 0, 56),
        threshold: clamp(num(bloom, 'Threshold', POST_DEFAULTS.bloom.threshold), 0, 4),
      } : null,
      blur: blur ? {
        size: clamp(num(blur, 'Size', POST_DEFAULTS.blur.size), 0, 56),
      } : null,
      depthOfField: dof ? {
        farIntensity: clamp(num(dof, 'FarIntensity', POST_DEFAULTS.depthOfField.farIntensity), 0, 1),
        focusDistance: clamp(num(dof, 'FocusDistance', POST_DEFAULTS.depthOfField.focusDistance), 0, 10000),
        inFocusRadius: clamp(num(dof, 'InFocusRadius', POST_DEFAULTS.depthOfField.inFocusRadius), 0, 10000),
        nearIntensity: clamp(num(dof, 'NearIntensity', POST_DEFAULTS.depthOfField.nearIntensity), 0, 1),
      } : null,
      sunRays: rays ? {
        intensity: clamp(num(rays, 'Intensity', POST_DEFAULTS.sunRays.intensity), 0, 1),
        spread: clamp(num(rays, 'Spread', POST_DEFAULTS.sunRays.spread), 0, 2),
      } : null,
      selectedIds,
    };
  }
}

export interface PostStats {
  tier: QualityTier;
  /** True bila frame terakhir lewat composite (bukan langsung). */
  active: boolean;
  /** Pass render frame terakhir (low = 1, tanpa multi-pass). */
  passes: number;
  /** Target GPU teralokasi saat ini (low = 0). */
  targets: number;
  width: number;
  height: number;
  bloom: boolean;
  depth: boolean;
  /** RT HalfFloat HDR; false = fallback UnsignedByte (tanpa EXT float). */
  hdr: boolean;
  effects: string[];
  exposureCompensation: number;
  version: number;
}

const QUAD_VERTEX = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const COMPOSITE_FRAGMENT = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tDepth;
uniform vec2 uTexel;
uniform float uExposure;
uniform vec3 uTint;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uBloomStrength;
uniform float uBlurRadiusPx;
uniform float uDofEnabled;
uniform vec4 uDof; // focus, radius, near, far
uniform vec2 uCamera; // near, far
uniform float uSunRaysStrength;
uniform vec2 uSunUv;
uniform float uSunVisible;

vec3 aces(vec3 color) {
  vec3 c = color * (uExposure / 0.6);
  c = mat3(
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777) * c;
  c = (c * (c + 0.0245786) - 0.000090537)
    / (c * (0.983729 * c + 0.4329510) + 0.238081);
  c = mat3(
    1.60475, -0.10208, -0.00327,
    -0.53108, 1.10813, -0.07276,
    -0.07367, -0.00605, 1.07602) * c;
  return clamp(c, 0.0, 1.0);
}

vec3 grade(vec3 hdr) {
  vec3 c = aces(max(hdr, vec3(0.0))) * uTint;
  c = (c + uBrightness - 0.5) * uContrast + 0.5;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(luma), c, uSaturation), 0.0, 1.0);
}

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
    step(0.0031308, c));
}

float lumaOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// Blur poisson 12-tap deterministik (offset tetap, tanpa noise
// temporal): capture berulang menghasilkan piksel yang sama.
vec3 poissonBlur(vec2 uv, float radiusPx) {
  vec2 r = uTexel * radiusPx;
  vec3 sum = texture2D(tScene, uv).rgb;
  sum += texture2D(tScene, uv + vec2( 0.94,  0.34) * r).rgb;
  sum += texture2D(tScene, uv + vec2(-0.94,  0.34) * r).rgb;
  sum += texture2D(tScene, uv + vec2( 0.34, -0.94) * r).rgb;
  sum += texture2D(tScene, uv + vec2(-0.34, -0.94) * r).rgb;
  sum += texture2D(tScene, uv + vec2( 0.71,  0.71) * r * 0.7).rgb;
  sum += texture2D(tScene, uv + vec2(-0.71,  0.71) * r * 0.7).rgb;
  sum += texture2D(tScene, uv + vec2( 0.71, -0.71) * r * 0.7).rgb;
  sum += texture2D(tScene, uv + vec2(-0.71, -0.71) * r * 0.7).rgb;
  sum += texture2D(tScene, uv + vec2( 1.0,   0.0) * r * 0.45).rgb;
  sum += texture2D(tScene, uv + vec2(-1.0,   0.0) * r * 0.45).rgb;
  sum += texture2D(tScene, uv + vec2( 0.0,   1.0) * r * 0.45).rgb;
  sum += texture2D(tScene, uv + vec2( 0.0,  -1.0) * r * 0.45).rgb;
  return sum / 13.0;
}

float viewDistance(vec2 uv) {
  float depth = texture2D(tDepth, uv).x;
  float near = uCamera.x;
  float far = uCamera.y;
  return (near * far) / max(far - depth * (far - near), 0.0001);
}

float dofCoc(float distance) {
  float focus = uDof.x;
  float radius = uDof.y;
  float nearEdge = max(focus - radius, 0.0);
  float farEdge = focus + radius;
  if (distance < nearEdge) {
    return uDof.z * clamp((nearEdge - distance) / max(nearEdge, 1.0), 0.0, 1.0);
  }
  if (distance > farEdge) {
    return uDof.w * clamp((distance - farEdge) / max(farEdge, 1.0), 0.0, 1.0);
  }
  return 0.0;
}

void main() {
  vec3 hdr = texture2D(tScene, vUv).rgb;
  if (uBloomStrength > 0.0) {
    hdr += texture2D(tBloom, vUv).rgb * uBloomStrength;
  }
  if (uBlurRadiusPx > 0.01) {
    hdr = poissonBlur(vUv, uBlurRadiusPx)
      + (uBloomStrength > 0.0
        ? texture2D(tBloom, vUv).rgb * uBloomStrength : vec3(0.0));
  }
  if (uDofEnabled > 0.5) {
    float coc = dofCoc(viewDistance(vUv));
    if (coc > 0.01) {
      vec3 blurred = poissonBlur(vUv, coc * 14.0);
      if (uBloomStrength > 0.0) {
        blurred += texture2D(tBloom, vUv).rgb * uBloomStrength;
      }
      hdr = mix(hdr, blurred, clamp(coc, 0.0, 1.0));
    }
  }
  if (uSunRaysStrength > 0.0 && uSunVisible > 0.5) {
    vec2 delta = (uSunUv - vUv) / 12.0;
    vec2 uv = vUv;
    vec3 rays = vec3(0.0);
    float decay = 1.0;
    for (int i = 0; i < 12; i++) {
      uv += delta;
      rays += texture2D(tScene, uv).rgb * decay;
      decay *= 0.82;
    }
    hdr += rays / 12.0 * uSunRaysStrength;
  }
  vec3 center = grade(hdr);
  // FXAA 5-tap pada warna ter-grade linear (encode sRGB sekali
  // di akhir); tetangga memakai jalur dasar (tanpa blur/bloom)
  // supaya biaya tetap satu composite.
  vec3 n = grade(texture2D(tScene, vUv + vec2(0.0, uTexel.y)).rgb);
  vec3 s = grade(texture2D(tScene, vUv - vec2(0.0, uTexel.y)).rgb);
  vec3 e = grade(texture2D(tScene, vUv + vec2(uTexel.x, 0.0)).rgb);
  vec3 w = grade(texture2D(tScene, vUv - vec2(uTexel.x, 0.0)).rgb);
  float lc = lumaOf(center);
  float ln = lumaOf(n);
  float ls = lumaOf(s);
  float le = lumaOf(e);
  float lw = lumaOf(w);
  float lo = min(lc, min(min(ln, ls), min(le, lw)));
  float hi = max(lc, max(max(ln, ls), max(le, lw)));
  float range = hi - lo;
  float blend = range < max(0.01, hi * 0.125)
    ? 0.0 : clamp(range * 1.5, 0.0, 0.5);
  vec3 color = toSrgb(mix(center, (n + s + e + w) * 0.25, blend));
  gl_FragColor = vec4(color, 1.0);
}`;

const BRIGHT_FRAGMENT = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform float uThreshold;
void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  float peak = max(c.r, max(c.g, c.b));
  float x = clamp((peak - uThreshold) / 0.5, 0.0, 1.0);
  float weight = x * x * (3.0 - 2.0 * x);
  gl_FragColor = vec4(c * weight, 1.0);
}`;

const BLUR_FRAGMENT = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tInput;
uniform vec2 uDirection;
void main() {
  vec3 sum = texture2D(tInput, vUv).rgb * 0.227027;
  sum += texture2D(tInput, vUv + uDirection * 1.384615).rgb * 0.316216;
  sum += texture2D(tInput, vUv - uDirection * 1.384615).rgb * 0.316216;
  sum += texture2D(tInput, vUv + uDirection * 3.230769).rgb * 0.070270;
  sum += texture2D(tInput, vUv - uDirection * 3.230769).rgb * 0.070270;
  gl_FragColor = vec4(sum, 1.0);
}`;

type RendererLike = Pick<THREE.WebGLRenderer, 'setRenderTarget' | 'render'>;

/**
 * Pipeline composite pemilik target GPU. Alokasi malas per tier:
 * low tidak pernah mengalokasi; standard hanya RT scene; desktop
 * menambah target bloom/depth hanya bila efek aktif. Resize
 * memakai setSize target yang sama (tanpa bocor), dispose
 * idempoten dan melepas tiap target/material tepat sekali.
 */
export class PostPipeline {
  private readonly hdr: boolean;
  private sceneTarget: THREE.WebGLRenderTarget | null = null;
  private bloomA: THREE.WebGLRenderTarget | null = null;
  private bloomB: THREE.WebGLRenderTarget | null = null;
  private depthTexture: THREE.DepthTexture | null = null;
  private width = 1;
  private height = 1;
  private disposed = false;
  private lastPasses = 1;
  private lastActive = false;
  private lastEffects: string[] = [];
  private lastExposure = 0;
  private lastVersion = 0;
  private tier: QualityTier = 'low';

  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quadGeometry = new THREE.PlaneGeometry(2, 2);
  private readonly compositeMaterial: THREE.ShaderMaterial;
  private readonly brightMaterial: THREE.ShaderMaterial;
  private readonly blurMaterial: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;

  constructor(options: { hdr?: boolean } = {}) {
    this.hdr = options.hdr !== false;
    const material = (
      fragmentShader: string,
      uniforms: Record<string, THREE.IUniform>,
    ) => new THREE.ShaderMaterial({
      vertexShader: QUAD_VERTEX, fragmentShader, uniforms,
      depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.compositeMaterial = material(COMPOSITE_FRAGMENT, {
      tScene: { value: null }, tBloom: { value: null },
      tDepth: { value: null },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uExposure: { value: LIGHTING.toneExposure },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uBrightness: { value: 0 }, uContrast: { value: 1 },
      uSaturation: { value: 1 }, uBloomStrength: { value: 0 },
      uBlurRadiusPx: { value: 0 }, uDofEnabled: { value: 0 },
      uDof: { value: new THREE.Vector4(0.05, 10, 0.75, 0.75) },
      uCamera: { value: new THREE.Vector2(0.1, 2000) },
      uSunRaysStrength: { value: 0 },
      uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
      uSunVisible: { value: 0 },
    });
    this.brightMaterial = material(BRIGHT_FRAGMENT, {
      tScene: { value: null }, uThreshold: { value: 0.95 },
    });
    this.blurMaterial = material(BLUR_FRAGMENT, {
      tInput: { value: null },
      uDirection: { value: new THREE.Vector2(1 / 256, 0) },
    });
    this.quad = new THREE.Mesh(this.quadGeometry, this.compositeMaterial);
    this.quad.frustumCulled = false;
  }

  /** Catat tier + lepas target di atasnya sekarang (bukan frame berikut). */
  setTier(tier: QualityTier): void {
    this.tier = tier;
    this.releaseAboveTier(tier);
    if (tier === 'low') {
      this.lastActive = false;
      this.lastPasses = 1;
      this.lastEffects = [];
    }
  }

  /** Ukuran drawing buffer (piksel fisik) untuk target scene. */
  setSize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.sceneTarget?.setSize(this.width, this.height);
    if (this.depthTexture
      && (this.depthTexture.image.width !== this.width
        || this.depthTexture.image.height !== this.height)) {
      // RT.setSize tidak mengubah image depth texture; samakan
      // eksplisit supaya sampling DOF tidak memakai ukuran lama.
      this.depthTexture.image.width = this.width;
      this.depthTexture.image.height = this.height;
      this.depthTexture.dispose();
    }
    const bloomW = Math.max(1, Math.floor(this.width / 4));
    const bloomH = Math.max(1, Math.floor(this.height / 4));
    this.bloomA?.setSize(bloomW, bloomH);
    this.bloomB?.setSize(bloomW, bloomH);
    (this.compositeMaterial.uniforms.uTexel!.value as THREE.Vector2)
      .set(1 / this.width, 1 / this.height);
  }

  private ensureSceneTarget(withDepth: boolean): THREE.WebGLRenderTarget {
    if (this.sceneTarget && withDepth && !this.depthTexture) {
      // Depth hanya desktop+DOF: pasang sekali, lepas saat tier
      // turun/dispose supaya standard tidak membayar depth texture.
      this.depthTexture = new THREE.DepthTexture(this.width, this.height);
      this.sceneTarget.depthTexture = this.depthTexture;
      this.sceneTarget.dispose();
    }
    if (!this.sceneTarget) {
      if (withDepth && !this.depthTexture) {
        this.depthTexture = new THREE.DepthTexture(this.width, this.height);
      }
      this.sceneTarget = new THREE.WebGLRenderTarget(this.width, this.height, {
        type: this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
        colorSpace: THREE.LinearSRGBColorSpace,
        depthBuffer: true,
        ...(this.depthTexture ? { depthTexture: this.depthTexture } : {}),
      });
    }
    if (this.sceneTarget.width !== this.width
      || this.sceneTarget.height !== this.height) {
      this.sceneTarget.setSize(this.width, this.height);
    }
    return this.sceneTarget;
  }

  private ensureBloomTargets(): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    const w = Math.max(1, Math.floor(this.width / 4));
    const h = Math.max(1, Math.floor(this.height / 4));
    const make = () => new THREE.WebGLRenderTarget(w, h, {
      type: this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      colorSpace: THREE.LinearSRGBColorSpace,
      depthBuffer: false,
    });
    this.bloomA ??= make();
    this.bloomB ??= make();
    if (this.bloomA.width !== w || this.bloomA.height !== h) {
      this.bloomA.setSize(w, h);
      this.bloomB.setSize(w, h);
    }
    return [this.bloomA, this.bloomB];
  }

  /** Lepas target di atas tier ini (low = semua, standard = bloom/depth). */
  private releaseAboveTier(tier: QualityTier): void {
    if (tier !== 'desktop') {
      this.bloomA?.dispose(); this.bloomA = null;
      this.bloomB?.dispose(); this.bloomB = null;
      if (this.depthTexture) {
        if (this.sceneTarget) {
          this.sceneTarget.depthTexture = null;
          this.sceneTarget.dispose();
        }
        this.depthTexture.dispose();
        this.depthTexture = null;
      }
    }
    if (tier === 'low' && this.sceneTarget) {
      this.sceneTarget.dispose();
      this.sceneTarget = null;
    }
  }

  private drawQuad(
    renderer: RendererLike,
    material: THREE.ShaderMaterial,
    target: THREE.WebGLRenderTarget | null,
  ): void {
    this.quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(this.quadScene(), this.quadCamera);
  }

  private quadSceneCache: THREE.Scene | null = null;
  private quadScene(): THREE.Scene {
    if (!this.quadSceneCache) {
      this.quadSceneCache = new THREE.Scene();
      this.quadSceneCache.add(this.quad);
    }
    return this.quadSceneCache;
  }

  /**
   * Render satu frame. Low = langsung ke canvas satu pass tanpa
   * alokasi. Mengembalikan statistik frame untuk renderStats.
   * `sunDirection` arah dunia ke matahari (celestial) untuk
   * SunRays; null = rays mati frame ini.
   */
  render(
    renderer: RendererLike,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    tier: QualityTier,
    post: ResolvedPost,
    version: number,
    sunDirection: THREE.Vector3 | null,
  ): PostStats {
    if (this.disposed) throw new Error('PostPipeline sudah di-dispose');
    this.tier = tier;
    this.lastExposure = post.exposureCompensation;
    this.lastVersion = version;
    this.releaseAboveTier(tier);
    if (tier === 'low') {
      this.lastActive = false;
      this.lastPasses = 1;
      this.lastEffects = [];
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return this.stats();
    }

    const desktop = tier === 'desktop';
    const bloom = desktop ? post.bloom : null;
    const bloomActive = !!bloom && bloom.intensity > 0 && bloom.size > 0;
    const dof = desktop ? post.depthOfField : null;
    if (!dof && this.depthTexture) {
      // DOF mati/dihancurkan: depth texture dilepas, bukan
      // dibiarkan teralokasi di tier desktop.
      if (this.sceneTarget) {
        this.sceneTarget.depthTexture = null;
        this.sceneTarget.dispose();
      }
      this.depthTexture.dispose();
      this.depthTexture = null;
    }
    const rays = desktop ? post.sunRays : null;
    const target = this.ensureSceneTarget(!!dof);
    let passes = 0;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    passes++;

    let bloomTexture: THREE.Texture | null = null;
    if (bloomActive && bloom) {
      const [a, b] = this.ensureBloomTargets();
      this.brightMaterial.uniforms.tScene!.value = target.texture;
      this.brightMaterial.uniforms.uThreshold!.value = bloom.threshold;
      this.drawQuad(renderer, this.brightMaterial, a);
      passes++;
      const step = bloomBlurStep(bloom.size);
      this.blurMaterial.uniforms.tInput!.value = a.texture;
      (this.blurMaterial.uniforms.uDirection!.value as THREE.Vector2)
        .set(step / a.width, 0);
      this.drawQuad(renderer, this.blurMaterial, b);
      passes++;
      this.blurMaterial.uniforms.tInput!.value = b.texture;
      (this.blurMaterial.uniforms.uDirection!.value as THREE.Vector2)
        .set(0, step / a.height);
      this.drawQuad(renderer, this.blurMaterial, a);
      passes++;
      bloomTexture = a.texture;
    } else if (desktop) {
      // Bloom mati: target lama dilepas, bukan dibiarkan teralokasi.
      this.bloomA?.dispose(); this.bloomA = null;
      this.bloomB?.dispose(); this.bloomB = null;
    }

    const u = this.compositeMaterial.uniforms;
    u.tScene!.value = target.texture;
    u.tBloom!.value = bloomTexture;
    u.tDepth!.value = dof ? this.depthTexture : null;
    u.uExposure!.value = exposureFactor(post.exposureCompensation);
    const cc = post.colorCorrection;
    (u.uTint!.value as THREE.Color).copy(cc?.tint ?? new THREE.Color(1, 1, 1));
    u.uBrightness!.value = cc ? clamp(cc.brightness, -1, 1) : 0;
    u.uContrast!.value = cc ? clamp(1 + cc.contrast, 0, 3) : 1;
    u.uSaturation!.value = cc ? clamp(1 + cc.saturation, 0, 3) : 1;
    u.uBloomStrength!.value = bloomActive && bloom
      ? bloomStrength(bloom.intensity) : 0;
    u.uBlurRadiusPx!.value = post.blur
      ? blurRadiusPx(post.blur.size, this.height) : 0;
    u.uDofEnabled!.value = dof ? 1 : 0;
    if (dof) {
      (u.uDof!.value as THREE.Vector4).set(
        dof.focusDistance, dof.inFocusRadius,
        dof.nearIntensity, dof.farIntensity);
    }
    (u.uCamera!.value as THREE.Vector2).set(camera.near, camera.far);
    // SunRays: proyeksi arah matahari ke UV layar; di belakang
    // kamera / jauh di luar layar = mati (deterministik per kamera).
    let sunVisible = 0;
    if (rays && sunDirection && rays.intensity > 0) {
      const point = camera.position.clone()
        .addScaledVector(sunDirection, 100).project(camera);
      if (point.z < 1 && Math.abs(point.x) <= 1.4 && Math.abs(point.y) <= 1.4) {
        (u.uSunUv!.value as THREE.Vector2)
          .set(point.x * 0.5 + 0.5, point.y * 0.5 + 0.5);
        sunVisible = 1;
      }
    }
    u.uSunVisible!.value = sunVisible;
    u.uSunRaysStrength!.value = rays && sunVisible
      ? sunRaysStrength(rays) : 0;

    this.drawQuad(renderer, this.compositeMaterial, null);
    passes++;
    this.lastActive = true;
    this.lastPasses = passes;
    this.lastEffects = [
      ...(cc ? ['ColorCorrectionEffect'] : []),
      ...(post.blur && post.blur.size > 0 ? ['BlurEffect'] : []),
      ...(bloomActive ? ['BloomEffect'] : []),
      ...(dof ? ['DepthOfFieldEffect'] : []),
      ...(rays && sunVisible ? ['SunRaysEffect'] : []),
      'FXAA',
    ];
    return this.stats();
  }

  stats(): PostStats {
    return {
      tier: this.tier,
      active: this.lastActive,
      passes: this.lastPasses,
      targets: (this.sceneTarget ? 1 : 0)
        + (this.bloomA ? 1 : 0) + (this.bloomB ? 1 : 0),
      width: this.sceneTarget?.width ?? 0,
      height: this.sceneTarget?.height ?? 0,
      bloom: !!this.bloomA,
      depth: !!this.depthTexture,
      hdr: this.hdr,
      effects: [...this.lastEffects],
      exposureCompensation: this.lastExposure,
      version: this.lastVersion,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sceneTarget?.dispose(); this.sceneTarget = null;
    this.bloomA?.dispose(); this.bloomA = null;
    this.bloomB?.dispose(); this.bloomB = null;
    this.depthTexture?.dispose(); this.depthTexture = null;
    this.compositeMaterial.dispose();
    this.brightMaterial.dispose();
    this.blurMaterial.dispose();
    this.quadGeometry.dispose();
    this.lastActive = false;
    this.lastEffects = [];
  }
}
