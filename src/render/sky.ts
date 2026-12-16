import * as THREE from 'three';
import type { BundleAsset, BundleInstance } from '../bundle/validateBundle';
import {
  createFog, resolveBundleLighting, setSkyGradientColors, skyGradient,
  syncAmbientLight,
  type AtmosphereProps, type BundleLightingConfig, type BundleLightingProps,
  type SceneLighting,
} from './lighting';
import { getBoolean, getColor3, getNumber, getString } from './typed';
import {
  canonicalLightingId, canonicalLightingInstance,
} from './post';
import { QUALITY_TIERS, type QualityTier } from './quality';
import type { LoadDecalImage } from './decal';

/**
 * Sky + Atmosphere + benda langit (ADR-0043).
 *
 * Skybox 6 muka hanya dari aset LOKAL bundle (manifest
 * placeholder=false + localPath, dimuat same-origin lewat loader
 * decal yang sama). Muka cloud/placeholder/kosong/gagal muat =
 * gradien prosedural lama sebagai placeholder + warning eksplisit;
 * tidak pernah fetch aset cloud (cut list PRD §3). Keenam muka
 * harus lokal semua — skybox sebagian tidak digambar supaya tidak
 * ada sambungan muka gradien di tengah kubus.
 *
 * Pemetaan muka Roblox -> sumbu dunia (kanan, Y atas, depan -Z):
 * Ft=-Z, Bk=+Z, Lf=-X, Rt=+X, Up=+Y, Dn=-Y. Urutan material
 * BoxGeometry Three [+X,-X,+Y,-Y,+Z,-Z] = [Rt,Lf,Up,Dn,Bk,Ft].
 * Orientasi UV dalam kubus adalah aproksimasi (belum diverifikasi
 * piksel terhadap Studio PC).
 */
export const SKY_FACE_PROPS = [
  'SkyboxRt', 'SkyboxLf', 'SkyboxUp', 'SkyboxDn', 'SkyboxBk', 'SkyboxFt',
] as const;
export type SkyFaceProp = typeof SKY_FACE_PROPS[number];

export interface SkyFaceResolution {
  /** URL lokal per muka urutan BoxGeometry; null bila tidak lokal. */
  urls: (string | null)[];
  /** Prop muka yang tidak lokal (cloud/placeholder/kosong). */
  missing: SkyFaceProp[];
  /** True bila keenam muka lokal dan skybox boleh digambar. */
  complete: boolean;
}

export function resolveSkyFaces(
  sky: BundleInstance | null,
  assetsById: ReadonlyMap<string, BundleAsset>,
  resolveUrl: (localPath: string) => string = (p) => p,
): SkyFaceResolution {
  const urls: (string | null)[] = [];
  const missing: SkyFaceProp[] = [];
  for (const prop of SKY_FACE_PROPS) {
    const assetId = sky ? getString(sky, prop) ?? '' : '';
    const asset = assetId ? assetsById.get(assetId) : undefined;
    if (asset && !asset.placeholder && asset.localPath
      && !asset.localPath.split('?')[0]!.split('/').includes('..')) {
      urls.push(resolveUrl(asset.localPath));
    } else {
      urls.push(null);
      missing.push(prop);
    }
  }
  return { urls, missing, complete: missing.length === 0 };
}

/** URL lokal satu aset gambar (matahari/bulan); null = prosedural. */
export function localAssetUrl(
  assetId: string,
  assetsById: ReadonlyMap<string, BundleAsset>,
  resolveUrl: (localPath: string) => string = (p) => p,
): string | null {
  if (!assetId) return null;
  const asset = assetsById.get(assetId);
  if (!asset || asset.placeholder || !asset.localPath) return null;
  if (asset.localPath.split('?')[0]!.split('/').includes('..')) return null;
  return resolveUrl(asset.localPath);
}

export interface SkyProps {
  sunAngularSize: number;
  moonAngularSize: number;
  celestialBodiesShown: boolean;
  starCount: number;
  sunTextureId: string;
  moonTextureId: string;
}

/** Default terverifikasi Lune Instance.new('Sky') 0.11.2. */
export const SKY_DEFAULTS: SkyProps = {
  sunAngularSize: 21,
  moonAngularSize: 11,
  celestialBodiesShown: true,
  starCount: 3000,
  sunTextureId: 'rbxasset://sky/sun.jpg',
  moonTextureId: 'rbxasset://sky/moon.jpg',
};

export function skyPropsFromInstance(sky: BundleInstance | null): SkyProps {
  if (!sky) return { ...SKY_DEFAULTS };
  const clamp = THREE.MathUtils.clamp;
  const num = (name: string, fallback: number, lo: number, hi: number) => {
    const v = getNumber(sky, name);
    return v === null ? fallback : clamp(v, lo, hi);
  };
  return {
    sunAngularSize: num('SunAngularSize', SKY_DEFAULTS.sunAngularSize, 0, 60),
    moonAngularSize: num('MoonAngularSize', SKY_DEFAULTS.moonAngularSize, 0, 60),
    celestialBodiesShown: getBoolean(sky, 'CelestialBodiesShown') ?? true,
    starCount: Math.floor(num('StarCount', SKY_DEFAULTS.starCount, 0, 10000)),
    sunTextureId: getString(sky, 'SunTextureId') ?? SKY_DEFAULTS.sunTextureId,
    moonTextureId: getString(sky, 'MoonTextureId') ?? SKY_DEFAULTS.moonTextureId,
  };
}

/** Default terverifikasi Lune Instance.new('Atmosphere') 0.11.2. */
function atmosphereDefaults(): AtmosphereProps {
  return {
    density: 0.395,
    offset: 0,
    color: new THREE.Color().setRGB(
      0.7843, 0.6667, 0.4235, THREE.SRGBColorSpace),
    decay: new THREE.Color().setRGB(
      0.3608, 0.2353, 0.0549, THREE.SRGBColorSpace),
    glare: 0,
    haze: 0,
  };
}

export function atmospherePropsFromInstance(
  inst: BundleInstance | null,
): AtmosphereProps | undefined {
  if (!inst) return undefined;
  const defaults = atmosphereDefaults();
  return {
    density: getNumber(inst, 'Density') ?? defaults.density,
    offset: getNumber(inst, 'Offset') ?? defaults.offset,
    color: getColor3(inst, 'Color') ?? defaults.color,
    decay: getColor3(inst, 'Decay') ?? defaults.decay,
    glare: getNumber(inst, 'Glare') ?? defaults.glare,
    haze: getNumber(inst, 'Haze') ?? defaults.haze,
  };
}

export type SkyAtmosphereClass = 'Sky' | 'Atmosphere';

export interface ResolvedSkyAtmosphere {
  /** Id Sky anak Lighting kanonik terpilih, atau null. */
  skyId: string | null;
  /** Id Atmosphere anak Lighting kanonik terpilih, atau null. */
  atmosphereId: string | null;
  /** Props celestial Sky terpilih (default bila tidak ada). */
  sky: SkyProps;
  /** Props Atmosphere terpilih (undefined = netral persis). */
  atmosphere: AtmosphereProps | undefined;
}

interface SkyAtmosphereEntry {
  id: string;
  className: SkyAtmosphereClass;
  parentId: string | null;
  /** Urutan seleksi deterministik: bundle dulu, runtime sesudah. */
  order: number;
  sky: SkyProps;
  atmosphere: AtmosphereProps;
}

const cloneAtmosphere = (
  props: AtmosphereProps | undefined,
): AtmosphereProps | undefined => props ? {
  ...props,
  color: props.color?.clone(),
  decay: props.decay?.clone(),
} : undefined;

const sameColor = (
  a: THREE.Color | undefined, b: THREE.Color | undefined,
): boolean => a === b || (a !== undefined && b !== undefined
  && a.r === b.r && a.g === b.g && a.b === b.b);

const sameResolved = (
  a: ResolvedSkyAtmosphere, b: ResolvedSkyAtmosphere,
): boolean => a.skyId === b.skyId
  && a.atmosphereId === b.atmosphereId
  && a.sky.sunAngularSize === b.sky.sunAngularSize
  && a.sky.moonAngularSize === b.sky.moonAngularSize
  && a.sky.celestialBodiesShown === b.sky.celestialBodiesShown
  && a.sky.starCount === b.sky.starCount
  && a.sky.sunTextureId === b.sky.sunTextureId
  && a.sky.moonTextureId === b.sky.moonTextureId
  && a.atmosphere?.density === b.atmosphere?.density
  && a.atmosphere?.offset === b.atmosphere?.offset
  && a.atmosphere?.glare === b.atmosphere?.glare
  && a.atmosphere?.haze === b.atmosphere?.haze
  && sameColor(a.atmosphere?.color, b.atmosphere?.color)
  && sameColor(a.atmosphere?.decay, b.atmosphere?.decay);

/**
 * Registry seleksi hidup Sky/Atmosphere satu scene (Dot PR73
 * loop3 P3). Hanya anak langsung Lighting service kanonik
 * DataModel (authored anak DataModel, atau sintetis
 * bebas-tabrakan — identitas GetService yang sama dengan
 * PostEffects) yang boleh menggerakkan environment: per
 * kelas, entri pertama (urutan bundle, lalu runtime) yang
 * terpilih. Duplikat di Lighting, Sky/Atmosphere di
 * Workspace/Folder/unparented, dan anak instance authored
 * ber-id `service:Lighting` tetap dilacak (prop terbarunya
 * tersimpan untuk promosi) tapi dirty-nya tidak diterapkan
 * ke environment. Destroy/reparent keluar pemenang
 * mempromosikan duplikat berikutnya dengan props terakhirnya,
 * atau mengembalikan Sky ke default / Atmosphere ke netral
 * bila tidak ada pengganti. Merge per-property seperti
 * PostEffects: snapshot basi tidak menimpa nilai terbaru,
 * entri runtime baru di-seed snapshot penuh.
 */
export class SkyAtmosphereSelection {
  private entries = new Map<string, SkyAtmosphereEntry>();
  private nextOrder = 0;
  /** Id Lighting kanonik (sama dengan PostEffects.lightingId). */
  readonly lightingId: string;

  constructor(instances: readonly BundleInstance[]) {
    const lighting = canonicalLightingInstance(instances);
    this.lightingId = canonicalLightingId(instances);
    for (const inst of instances) {
      if (inst.className !== 'Sky' && inst.className !== 'Atmosphere') {
        continue;
      }
      this.entries.set(inst.id, {
        id: inst.id,
        className: inst.className,
        // Service sintetis tidak ada di bundle: parentId authored
        // yang sama dengan id sintetis adalah dangling (anak
        // DataModel di bootstrap), bukan anak GetService.
        parentId: !lighting && inst.parentId === this.lightingId
          ? null : inst.parentId,
        order: this.nextOrder++,
        sky: skyPropsFromInstance(inst),
        atmosphere: atmospherePropsFromInstance(inst)!,
      });
    }
  }

  private selectedEntry(
    className: SkyAtmosphereClass,
  ): SkyAtmosphereEntry | null {
    let best: SkyAtmosphereEntry | null = null;
    for (const entry of this.entries.values()) {
      if (entry.className !== className
        || entry.parentId !== this.lightingId) continue;
      if (!best || entry.order < best.order) best = entry;
    }
    return best;
  }

  /** Id terpilih satu kelas (bukti/diagnostik), atau null. */
  selectedId(className: SkyAtmosphereClass): string | null {
    return this.selectedEntry(className)?.id ?? null;
  }

  /** Konfigurasi terpilih saat ini (salinan, aman dimutasi). */
  resolve(): ResolvedSkyAtmosphere {
    const sky = this.selectedEntry('Sky');
    const atmosphere = this.selectedEntry('Atmosphere');
    return {
      skyId: sky?.id ?? null,
      atmosphereId: atmosphere?.id ?? null,
      sky: sky ? { ...sky.sky } : { ...SKY_DEFAULTS },
      atmosphere: atmosphere
        ? cloneAtmosphere(atmosphere.atmosphere) : undefined,
    };
  }

  /**
   * Terapkan dirty entry Sky/Atmosphere. Mengembalikan true
   * hanya bila konfigurasi terpilih (identitas/props) berubah
   * sehingga environment harus diperbarui; dirty duplikat /
   * di luar Lighting kanonik dilacak diam-diam (false).
   */
  applyDirty(entry: {
    id: string; className: string; parentId: string | null;
    destroyed: boolean; changed?: readonly string[];
    props: Record<string, unknown>;
  }): boolean {
    if (entry.className !== 'Sky' && entry.className !== 'Atmosphere') {
      return false;
    }
    // Identitas: id yang sudah dikenal kelas lain bukan
    // instance ini (spare/asing meminjam id pemenang) —
    // dirty/destroy-nya tidak boleh menghapus atau mengubah
    // entri kelas sebelah (issue #68).
    const known = this.entries.get(entry.id);
    if (known && known.className !== entry.className) return false;
    const before = this.resolve();
    if (entry.destroyed) {
      if (!this.entries.delete(entry.id)) return false;
      return !sameResolved(before, this.resolve());
    }
    const changed = (key: string) =>
      !entry.changed || entry.changed.includes(key);
    let state = this.entries.get(entry.id);
    const seeded = !state;
    if (!state) {
      state = {
        id: entry.id,
        className: entry.className,
        parentId: entry.parentId,
        order: this.nextOrder++,
        sky: { ...SKY_DEFAULTS },
        atmosphere: atmosphereDefaults(),
      };
      this.entries.set(entry.id, state);
    }
    if (seeded || changed('Parent')) state.parentId = entry.parentId;
    const num = (key: string): number | undefined => {
      const value = entry.props[key];
      return typeof value === 'number' && Number.isFinite(value)
        ? value : undefined;
    };
    if (entry.className === 'Sky') {
      const clamp = THREE.MathUtils.clamp;
      if (seeded || changed('SunAngularSize')) {
        const value = num('SunAngularSize');
        if (value !== undefined) {
          state.sky.sunAngularSize = clamp(value, 0, 60);
        }
      }
      if (seeded || changed('MoonAngularSize')) {
        const value = num('MoonAngularSize');
        if (value !== undefined) {
          state.sky.moonAngularSize = clamp(value, 0, 60);
        }
      }
      if ((seeded || changed('CelestialBodiesShown'))
        && typeof entry.props.CelestialBodiesShown === 'boolean') {
        state.sky.celestialBodiesShown =
          entry.props.CelestialBodiesShown;
      }
      if (seeded || changed('StarCount')) {
        const value = num('StarCount');
        if (value !== undefined) {
          state.sky.starCount = Math.floor(clamp(value, 0, 10000));
        }
      }
    } else {
      for (const [key, prop] of [
        ['Density', 'density'], ['Offset', 'offset'],
        ['Glare', 'glare'], ['Haze', 'haze'],
      ] as const) {
        if (!seeded && !changed(key)) continue;
        const value = num(key);
        if (value !== undefined) state.atmosphere[prop] = value;
      }
      // Color dikirim AtmosphereColor (props.Color host berarti
      // warna part); Decay apa adanya. Array sRGB [r,g,b].
      for (const [key, prop] of [
        ['AtmosphereColor', 'color'], ['Decay', 'decay'],
      ] as const) {
        if (!seeded && !changed(key === 'AtmosphereColor'
          ? 'Color' : key)) continue;
        const value = entry.props[key];
        if (Array.isArray(value) && value.length === 3
          && value.every((v) => typeof v === 'number'
            && Number.isFinite(v))) {
          state.atmosphere[prop] = new THREE.Color().setRGB(
            value[0]!, value[1]!, value[2]!, THREE.SRGBColorSpace);
        }
      }
    }
    return !sameResolved(before, this.resolve());
  }
}

/**
 * Batas tunggu tekstur cakram matahari/bulan lokal (Dot PR66
 * loop2): cakram hanya peningkatan di atas fallback prosedural,
 * jadi loader yang macet/tidak pernah settle tidak boleh
 * memblokir `ready` (dan kubus skybox yang sehat) selamanya.
 * Lewat batas ini cakram tetap prosedural, load-nya dibatalkan,
 * dan tekstur yang resolve terlambat dibuang + di-dispose,
 * tidak dipasang (capture sesudah ready konsisten prosedural).
 */
export const CELESTIAL_DISC_LOAD_TIMEOUT_MS = 5_000;

/**
 * Batas tunggu SELURUH job muka skybox (Dot PR66 loop3): satu
 * deadline untuk keenam muka sejak job mulai, bukan per muka —
 * muka yang macet/tidak pernah settle tidak boleh memblokir
 * `ready` selamanya walau lima muka + kedua cakram sehat.
 * Lewat batas ini kubus dibatalkan (hanya job kubus; cakram
 * matahari/bulan tidak ikut batal), gradien prosedural tetap
 * tampil sebagai fallback, tekstur muka yang sudah terkumpul
 * dilepas tepat sekali, dan muka yang resolve terlambat dibuang
 * + di-dispose, tidak dipasang sesudah ready.
 */
export const SKY_FACE_LOAD_TIMEOUT_MS = 5_000;

/** Diameter cakram langit pada jarak `distance` untuk ukuran sudut. */
export function celestialDiscDiameter(
  angularSizeDegrees: number, distance: number,
): number {
  const clamped = THREE.MathUtils.clamp(angularSizeDegrees, 0, 60);
  return 2 * distance * Math.tan(clamped * Math.PI / 360);
}

function discMaterial(color: number, halo: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      color: { value: new THREE.Color(color) },
      halo: { value: halo },
      opacity: { value: 1 },
    },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: [
      'varying vec2 vUv; uniform vec3 color; uniform float halo; uniform float opacity;',
      'void main(){ float d = length(vUv - 0.5) * 2.0;',
      ' float core = smoothstep(1.0, 0.82, d);',
      ' float glow = pow(max(0.0, 1.0 - d), 2.2) * halo;',
      ' float a = clamp(core + glow, 0.0, 1.0) * opacity;',
      ' if (a < 0.003) discard;',
      ' gl_FragColor = vec4(color * (1.0 + core * 1.6), a);',
      ' #include <tonemapping_fragment>',
      ' #include <colorspace_fragment>',
      '}',
    ].join('\n'),
  });
}

/** Bintang deterministik di bola langit; opacity diatur malam. */
function buildStars(count: number, radius: number): THREE.Points {
  const positions = new Float32Array(count * 3);
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = 0; i < count; i++) {
    // Hanya belahan atas + sedikit di bawah horizon.
    const y = rand() * 1.08 - 0.04;
    const theta = rand() * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    positions[i * 3] = Math.cos(theta) * r * radius;
    positions[i * 3 + 1] = y * radius;
    positions[i * 3 + 2] = Math.sin(theta) * r * radius;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0xdfe8ff, size: 2.2, sizeAttenuation: false,
    transparent: true, opacity: 0, depthWrite: false, fog: false,
  });
  const points = new THREE.Points(geometry, material);
  points.name = '__skyStars';
  points.frustumCulled = false;
  points.renderOrder = -998;
  return points;
}

export interface EnvironmentOptions {
  radius: number;
  center: THREE.Vector3;
  lightingProps: BundleLightingProps;
  sky: BundleInstance | null;
  assetsById: ReadonlyMap<string, BundleAsset>;
  resolveUrl?: ((localPath: string) => string) | undefined;
  loadImage: LoadDecalImage;
  qualityTier?: QualityTier | undefined;
  warn: (code: string, instanceId: string | null, detail: string) => void;
}

/**
 * Visual satu cakram matahari/bulan (Dot PR73 loop4 P2):
 * material prosedural selalu ada sebagai fallback; material
 * bertekstur milik Sky build hanya terpasang selama Sky build
 * terpilih hidup. Keduanya dimiliki environment — yang sedang
 * detach tidak terjangkau traversal scene, jadi dispose
 * environment yang melepasnya tepat sekali, sedangkan yang
 * terpasang dilepas traversal disposeScene seperti biasa.
 */
interface DiscVisual {
  disc: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  procedural: THREE.ShaderMaterial;
  textured: THREE.ShaderMaterial | null;
}

/**
 * Keadaan lingkungan hidup: gradien/skybox + matahari/bulan/bintang
 * + fog + cahaya matahari, bisa diperbarui dirty Luau
 * (ClockTime/Sky/Atmosphere berubah runtime) tanpa rebuild scene.
 * `ready` settle saat tekstur skybox lokal selesai/gagal; hasil
 * 'rendered' hanya bila skybox lokal benar-benar tampil.
 */
export class SkyEnvironment {
  readonly group = new THREE.Group();
  readonly ready: Promise<'rendered' | 'fallback' | 'none'>;
  config: BundleLightingConfig;
  private readonly gradient: ReturnType<typeof skyGradient>;
  private cube: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial[]> | null = null;
  private readonly sunDisc: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private readonly moonDisc: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private readonly discVisuals: DiscVisual[];
  private stars: THREE.Points | null = null;
  private skyProps: SkyProps;
  private lightingProps: BundleLightingProps;
  private readonly abort = new AbortController();
  private disposed = false;
  /**
   * Job muka skybox (Dot PR66): controller job membatalkan sibling
   * saat satu muka gagal/dispose; tekstur yang sudah resolve tapi
   * belum terpasang milik job dan dilepas tepat sekali. Tekstur
   * yang resolve sesudah abort dilepas wrapper load-nya sendiri.
   */
  private faceJobAbort: AbortController | null = null;
  private readonly faceJobOwned = new Set<THREE.Texture>();
  /** Hasil muka yang sudah diketahui (untuk ready saat dispose). */
  private faceResult: 'rendered' | 'fallback' | 'none' | null = null;
  private resolveDisposed!: () => void;
  private readonly disposedPromise = new Promise<void>((resolve) => {
    this.resolveDisposed = resolve;
  });
  /** Tekstur muka yang tampil (untuk PMREM refleksi kaca). */
  faceTextures: THREE.Texture[] | null = null;
  skyboxVisible = false;
  /**
   * Sky build masih terpilih hidup (Dot PR73 loop3 P3 + loop4
   * P2): false sesudah Sky terpilih di-destroy/reparent
   * keluar/diganti duplikat — kubus muka build disembunyikan
   * (gradien tampil) dan visual tekstur cakram matahari/bulan
   * build dilepas ke prosedural, karena muka/tekstur Sky
   * pengganti tidak dimuat ulang runtime (batasan ADR-0043),
   * bukan menampilkan visual Sky lama yang basi.
   */
  private buildSkySelected = true;

  constructor(
    private readonly options: EnvironmentOptions,
    private readonly scene: THREE.Scene,
    private readonly lighting: SceneLighting,
  ) {
    this.group.name = '__sky';
    this.lightingProps = { ...options.lightingProps };
    this.config = lighting.config;
    this.skyProps = skyPropsFromInstance(options.sky);
    const { radius, center } = options;
    this.gradient = skyGradient(radius, center, {
      top: this.config.skyTop,
      horizon: this.config.skyHorizon,
      bottom: this.config.skyBottom,
    });
    this.group.add(this.gradient);
    const discDistance = radius * 0.92;
    const sunProcedural = discMaterial(0xffe9b0, 0.55);
    const moonProcedural = discMaterial(0xcdd8ee, 0.22);
    this.sunDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 40), sunProcedural);
    this.sunDisc.name = '__sunDisc';
    this.moonDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 40), moonProcedural);
    this.moonDisc.name = '__moonDisc';
    this.discVisuals = [
      { disc: this.sunDisc, procedural: sunProcedural, textured: null },
      { disc: this.moonDisc, procedural: moonProcedural, textured: null },
    ];
    for (const disc of [this.sunDisc, this.moonDisc]) {
      disc.frustumCulled = false;
      disc.renderOrder = -997;
      disc.position.copy(center);
      this.group.add(disc);
    }
    void discDistance;
    this.refreshCelestial();
    // Matahari/bulan lokal independen dari skybox (Dot PR66): mulai
    // paralel sejak konstruksi — muka cloud/gagal tidak menghalangi
    // tekstur cakram lokal, dan kegagalan satu cakram tidak
    // membatalkan cakram lain (fallback prosedural per cakram).
    // `ready` menunggu ketiganya settle supaya capture sesudah
    // ready tidak memotret cakram prosedural yang belum terganti,
    // tetapi tunggu cakram dibatasi CELESTIAL_DISC_LOAD_TIMEOUT_MS
    // (loop2) dan tunggu seluruh job muka dibatasi
    // SKY_FACE_LOAD_TIMEOUT_MS (loop3): cakram macet tetap
    // prosedural dan tidak memblokir kubus sehat, muka macet
    // jatuh ke gradien dan tidak memblokir cakram sehat; dispose
    // menyelesaikan ready tanpa menunggu loader yang mengabaikan
    // abort (hasil terlambat dilepas handler-nya).
    const faceReady = this.loadSkybox().then((result) => {
      this.faceResult = result;
      return result;
    });
    const celestialReady = options.sky
      ? Promise.all([
        this.loadCelestialTexture('sun'),
        this.loadCelestialTexture('moon'),
      ])
      : Promise.resolve([]);
    this.ready = Promise.race([
      Promise.all([faceReady, celestialReady]).then(([result]) => result),
      this.disposedPromise.then(() => this.faceResult ?? 'fallback' as const),
    ]);
  }

  /** Lepas tekstur muka milik job yang belum terpasang, sekali. */
  private releaseFaceJobTextures(): void {
    for (const texture of this.faceJobOwned) texture.dispose();
    this.faceJobOwned.clear();
  }

  private async loadSkybox(): Promise<'rendered' | 'fallback' | 'none'> {
    const { sky, assetsById, warn } = this.options;
    if (!sky) return 'none';
    const resolve = resolveSkyFaces(sky, assetsById, this.options.resolveUrl);
    if (!resolve.complete) {
      warn('sky-placeholder', sky.id,
        `Skybox muka tidak lokal (${resolve.missing.join(', ')}); `
        + 'gradien prosedural dipakai, aset cloud tidak diambil');
      return 'fallback';
    }
    // Job-owned (Dot PR66): satu muka gagal membatalkan sibling;
    // sibling yang sudah resolve dilepas dari set job, yang resolve
    // sesudah abort (loader mengabaikan signal) dilepas wrapper-nya.
    // Seluruh job juga dibatasi satu deadline (loop3): muka yang
    // macet tidak memblokir ready/cakram sehat selamanya.
    const job = new AbortController();
    this.faceJobAbort = job;
    const onEnvAbort = () => job.abort();
    if (this.abort.signal.aborted) job.abort();
    else this.abort.signal.addEventListener('abort', onEnvAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timeout'>((resolveDeadline) => {
      timer = setTimeout(
        () => resolveDeadline('timeout'), SKY_FACE_LOAD_TIMEOUT_MS);
    });
    const loads = Promise.all(resolve.urls.map(async (url) => {
      const texture = await this.options.loadImage(url!, job.signal);
      if (job.signal.aborted || this.disposed) {
        texture.dispose();
        throw new Error('sky face load aborted');
      }
      this.faceJobOwned.add(texture);
      texture.colorSpace = THREE.SRGBColorSpace;
      // BoxGeometry BackSide mencerminkan muka secara horizontal
      // dari dalam; flip U supaya gambar tampil seperti authored.
      texture.wrapS = THREE.RepeatWrapping;
      texture.repeat.x = -1;
      texture.needsUpdate = true;
      return texture;
    }));
    let outcome: { kind: 'loaded'; textures: THREE.Texture[] }
      | { kind: 'failed' } | 'timeout' | 'disposed';
    try {
      outcome = await Promise.race([
        loads.then(
          (textures) => ({ kind: 'loaded' as const, textures }),
          () => ({ kind: 'failed' as const })),
        deadline,
        this.disposedPromise.then(() => 'disposed' as const),
      ]);
    } finally {
      // Hasil apa pun yang menang, deadline tidak boleh menembak
      // belakangan dan membatalkan kubus/cakram yang sudah sehat.
      clearTimeout(timer);
      this.abort.signal.removeEventListener('abort', onEnvAbort);
      if (this.faceJobAbort === job) this.faceJobAbort = null;
    }
    if (outcome === 'timeout') {
      // Batalkan HANYA job kubus (controller cakram terpisah):
      // gradien tetap tampil, muka terkumpul dilepas sekali, dan
      // muka terlambat dilepas wrapper-nya, tidak dipasang.
      job.abort();
      this.releaseFaceJobTextures();
      if (!this.disposed) {
        warn('sky-face-timeout', sky.id,
          `Tekstur skybox lokal melewati batas `
          + `${SKY_FACE_LOAD_TIMEOUT_MS} ms; gradien prosedural `
          + 'dipakai, hasil terlambat dibuang');
      }
      return 'fallback';
    }
    if (outcome === 'disposed' || this.disposed) {
      job.abort();
      this.releaseFaceJobTextures();
      return 'fallback';
    }
    if (outcome.kind === 'failed') {
      job.abort();
      this.releaseFaceJobTextures();
      warn('sky-load-failed', sky.id,
        'Tekstur skybox lokal gagal dimuat; gradien prosedural dipakai');
      return 'fallback';
    }
    const textures = outcome.textures;
    if (job.signal.aborted) {
      this.releaseFaceJobTextures();
      return 'fallback';
    }
    try {
      const { radius, center } = this.options;
      const materials = textures.map((map) => new THREE.MeshBasicMaterial({
        map, side: THREE.BackSide, depthWrite: false, fog: false,
      }));
      this.cube = new THREE.Mesh(
        new THREE.BoxGeometry(radius * 1.4, radius * 1.4, radius * 1.4),
        materials);
      this.cube.name = '__skybox';
      this.cube.position.copy(center);
      this.cube.frustumCulled = false;
      this.cube.renderOrder = -999;
      this.faceTextures = textures;
      // Kepemilikan berpindah ke kubus scene (disposeScene melepas
      // lewat material); job tidak lagi melepasnya.
      this.faceJobOwned.clear();
      this.tintSkybox();
      this.group.add(this.cube);
      // Seleksi hidup bisa sudah pindah sebelum muka settle:
      // kubus hanya tampil bila Sky build masih terpilih.
      this.syncSkyboxVisibility();
      return 'rendered';
    } catch {
      this.releaseFaceJobTextures();
      if (!this.disposed) {
        warn('sky-load-failed', sky.id,
          'Tekstur skybox lokal gagal dimuat; gradien prosedural dipakai');
      }
      return 'fallback';
    }
  }

  /**
   * Muat tekstur satu cakram dengan tunggu terbatas (loop2).
   * Promise yang dikembalikan settle saat load settle, saat
   * timeout, atau saat environment di-dispose — mana yang duluan.
   * Sesudah timeout/dispose cakram tetap prosedural; tekstur yang
   * resolve terlambat (loader mengabaikan abort) dibuang dan
   * di-dispose tepat sekali, tidak pernah dipasang. Resolve
   * sebelum batas tapi sesudah seleksi Sky build pergi disimpan
   * detach (loop4 P2), bukan dipasang basi. Cakram lain dan
   * muka skybox tidak ikut dibatalkan (controller per cakram).
   */
  private loadCelestialTexture(which: 'sun' | 'moon'): Promise<void> {
    const assetId = which === 'sun'
      ? this.skyProps.sunTextureId : this.skyProps.moonTextureId;
    const url = localAssetUrl(assetId, this.options.assetsById, this.options.resolveUrl);
    if (!url) return Promise.resolve();
    const controller = new AbortController();
    let expired = false;
    return new Promise<void>((resolveWait) => {
      let waitDone = false;
      const finishWait = () => {
        if (waitDone) return;
        waitDone = true;
        clearTimeout(timer);
        this.abort.signal.removeEventListener('abort', onEnvAbort);
        resolveWait();
      };
      const onEnvAbort = () => {
        controller.abort();
        finishWait();
      };
      const timer = setTimeout(() => {
        expired = true;
        controller.abort();
        // Selesaikan tunggu dulu; warning sesudahnya tetap sinkron
        // di callback ini, jadi terlihat sebelum observer ready.
        finishWait();
        if (!this.disposed) {
          this.options.warn('sky-celestial-timeout',
            this.options.sky?.id ?? null,
            `Tekstur ${which === 'sun' ? 'matahari' : 'bulan'} lokal `
            + `melewati batas ${CELESTIAL_DISC_LOAD_TIMEOUT_MS} ms; `
            + 'cakram prosedural dipakai, hasil terlambat dibuang');
        }
      }, CELESTIAL_DISC_LOAD_TIMEOUT_MS);
      if (this.abort.signal.aborted) onEnvAbort();
      else {
        this.abort.signal.addEventListener('abort', onEnvAbort, { once: true });
      }
      let load: Promise<THREE.Texture>;
      try {
        load = this.options.loadImage(url, controller.signal);
      } catch {
        // Loader melempar sinkron: prosedural, bukan kegagalan skybox.
        finishWait();
        return;
      }
      load.then((texture) => {
        if (expired || this.disposed || controller.signal.aborted) {
          texture.dispose();
          return;
        }
        const visual = which === 'sun'
          ? this.discVisuals[0]! : this.discVisuals[1]!;
        if (visual.textured) {
          // Satu load per cakram; hasil kedua tidak menimpa visual
          // yang sudah dimiliki (yang lama akan bocor).
          texture.dispose();
          return;
        }
        let stored = false;
        try {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.needsUpdate = true;
          const material = new THREE.ShaderMaterial({
            transparent: true, depthWrite: false, fog: false,
            uniforms: { map: { value: texture }, opacity: { value: 1 } },
            vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
            fragmentShader: [
              'varying vec2 vUv; uniform sampler2D map; uniform float opacity;',
              'void main(){ vec4 c = texture2D(map, vUv);',
              ' gl_FragColor = vec4(c.rgb, c.a * opacity);',
              ' #include <tonemapping_fragment>',
              ' #include <colorspace_fragment>',
              '}',
            ].join('\n'),
          });
          // Kepemilikan berpindah ke visual cakram (loop4 P2):
          // terpasang hanya bila Sky build masih terpilih; bila
          // seleksi sudah pergi, tekstur disimpan detach (tidak
          // basi tampil, tidak dibuang) dan tampil lagi persis
          // saat Sky build terpilih kembali, tanpa reload.
          visual.textured = material;
          stored = true;
          this.syncDiscVisuals();
        } catch {
          // Pembuatan visual gagal sebelum tersimpan: jangan
          // bocorkan tekstur; prosedural lama tetap tampil.
          if (!stored) texture.dispose();
        }
      }, () => {
        // Gagal/abort: cakram prosedural tetap tampil; bukan
        // kegagalan skybox (timeout sudah warning di timer).
      }).then(finishWait, finishWait);
    });
  }

  /** Skybox unlit digelapkan mengikuti daylight (malam tidak
   *  tetap biru siang); jangkar 14,5 = warna tekstur persis. */
  private tintSkybox(): void {
    if (!this.cube) return;
    const factor = THREE.MathUtils.clamp(
      this.config.daylight / Math.sin(Math.PI * 8.5 / 12), 0, 1);
    const scale = 0.08 + 0.92 * factor;
    for (const mat of this.cube.material) {
      mat.color.setRGB(scale, scale, Math.min(1, scale * 1.08));
    }
  }

  /** Posisi/skala/opacity matahari, bulan, bintang dari config. */
  refreshCelestial(): void {
    const { radius, center } = this.options;
    const distance = radius * 0.92;
    const shown = this.skyProps.celestialBodiesShown;
    const place = (
      disc: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>,
      direction: THREE.Vector3, angular: number, halo: number,
    ) => {
      const diameter = celestialDiscDiameter(angular, distance)
        * (disc === this.sunDisc ? this.config.atmosphere.glareScale : 1);
      disc.visible = shown && angular > 0 && direction.y > -0.08;
      disc.position.copy(center).addScaledVector(direction, distance);
      disc.lookAt(center);
      disc.scale.setScalar(Math.max(diameter, 0.001));
      const uniforms = disc.material.uniforms;
      if (uniforms.halo) uniforms.halo.value = halo;
      if (uniforms.opacity) {
        uniforms.opacity.value = THREE.MathUtils.clamp(
          (direction.y + 0.08) / 0.18, 0, 1);
      }
    };
    place(this.sunDisc, this.config.celestialSun,
      this.skyProps.sunAngularSize, 0.35 + this.config.atmosphere.glare * 0.09);
    place(this.moonDisc, this.config.celestialMoon,
      this.skyProps.moonAngularSize, 0.22);
    // Bintang hanya malam; jumlah dibatasi tier kualitas.
    const cap = QUALITY_TIERS[this.options.qualityTier ?? 'standard'].starCap;
    const wanted = Math.min(this.skyProps.starCount, cap);
    const night = 1 - this.config.daylight;
    if (wanted > 0 && night > 0.35) {
      if (!this.stars || (this.stars.geometry.getAttribute('position').count !== wanted)) {
        if (this.stars) {
          this.group.remove(this.stars);
          this.stars.geometry.dispose();
          (this.stars.material as THREE.Material).dispose();
        }
        this.stars = buildStars(wanted, radius * 0.95);
        this.stars.position.copy(center);
        this.group.add(this.stars);
      }
      (this.stars.material as THREE.PointsMaterial).opacity = night * 0.9;
      this.stars.visible = true;
    } else if (this.stars) {
      this.stars.visible = false;
    }
  }

  /**
   * Terapkan props Lighting/Atmosphere/Sky baru (dirty runtime):
   * config di-resolve ulang, fog/gradien/cahaya/cakram diperbarui
   * di tempat. Skybox muka tidak dimuat ulang di sini (perubahan
   * Skybox* runtime = rebuild scene berikutnya; dicatat ADR).
   */
  updateLighting(props: BundleLightingProps): void {
    this.lightingProps = {
      ...this.lightingProps, ...props,
      // Atmosphere merge per-key: dirty Density saja tidak boleh
      // mengembalikan Haze/Color authored ke default.
      atmosphere: props.atmosphere
        ? { ...this.lightingProps.atmosphere, ...props.atmosphere }
        : this.lightingProps.atmosphere,
    };
    this.config = resolveBundleLighting(this.lightingProps);
    const { lighting, scene } = this;
    lighting.config = this.config;
    lighting.sunDirection.copy(this.config.sunDirection);
    lighting.sun.intensity = this.config.sunIntensity;
    lighting.sun.castShadow = this.config.globalShadows;
    lighting.sun.shadow.normalBias = 0.35 + this.config.shadowSoftness * 0.5;
    lighting.sun.shadow.radius = 1 + this.config.shadowSoftness * 6;
    lighting.sun.shadow.needsUpdate = true;
    lighting.hemi.color.copy(this.config.hemiSky);
    lighting.hemi.intensity = this.config.hemiIntensity;
    // Ambient hidup (issue #70): dirty Ambient/Brightness
    // memperbarui AmbientLight di tempat — dibuat bila build
    // hitam, dilepas bila kembali hitam.
    syncAmbientLight(lighting, scene, this.lightingProps);
    scene.fog = createFog(this.config);
    scene.userData.lightingConfig = this.config;
    setSkyGradientColors(this.gradient, {
      top: this.config.skyTop,
      horizon: this.config.skyHorizon,
      bottom: this.config.skyBottom,
    });
    this.tintSkybox();
    this.refreshCelestial();
  }

  updateSkyProps(props: Partial<SkyProps>): void {
    this.skyProps = { ...this.skyProps, ...props };
    this.refreshCelestial();
  }

  /**
   * Ganti Atmosphere terpilih secara utuh (registry seleksi
   * hidup): undefined membersihkan Atmosphere ke netral persis
   * saat pemenang di-destroy/reparent keluar tanpa pengganti —
   * updateLighting merge per-key tidak bisa membersihkan.
   */
  setAtmosphere(atmosphere: AtmosphereProps | undefined): void {
    this.lightingProps = {
      ...this.lightingProps,
      atmosphere: cloneAtmosphere(atmosphere),
    };
    this.updateLighting({});
  }

  private syncSkyboxVisibility(): void {
    const showCube = this.cube !== null && this.buildSkySelected;
    if (this.cube) this.cube.visible = showCube;
    this.skyboxVisible = showCube;
    this.gradient.visible = !showCube;
  }

  /**
   * Pasang visual cakram sesuai seleksi Sky build (loop4 P2):
   * terpilih = material bertekstur build (bila sudah settle),
   * tidak terpilih = prosedural. Swap saja, tanpa dispose —
   * kedua material dipertahankan supaya pergi/kembali berulang
   * tampil persis tanpa reload. Sesudah dispose tidak memasang
   * lagi visual detach yang sudah dilepas.
   */
  private syncDiscVisuals(): void {
    if (this.disposed) return;
    for (const visual of this.discVisuals) {
      const desired = this.buildSkySelected && visual.textured
        ? visual.textured : visual.procedural;
      if (visual.disc.material !== desired) {
        visual.disc.material = desired;
      }
    }
    // Halo/opacity material yang baru terpasang mengikuti config
    // + props Sky terpilih terkini, bukan nilai saat detach.
    this.refreshCelestial();
  }

  /**
   * Sky build masih/tidak lagi terpilih hidup. Tidak terpilih =
   * kubus muka build disembunyikan (gradien prosedural tampil)
   * dan visual tekstur cakram build dilepas ke prosedural
   * (muka/tekstur Sky pengganti tidak dimuat ulang runtime);
   * terpilih lagi = kubus + visual cakram yang sama tampil
   * kembali persis.
   */
  setBuildSkySelected(selected: boolean): void {
    this.buildSkySelected = selected;
    this.syncSkyboxVisibility();
    this.syncDiscVisuals();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort();
    // Batalkan sibling muka + lepas yang sudah resolve sekarang;
    // yang resolve terlambat dilepas wrapper load-nya (sekali).
    this.faceJobAbort?.abort();
    this.releaseFaceJobTextures();
    // Visual cakram yang detach tidak terjangkau traversal
    // disposeScene: lepas material + teksturnya di sini tepat
    // sekali. Yang sedang terpasang milik traversal scene
    // (tidak dilepas dua kali di sini).
    const activeTextures = new Set<THREE.Texture>();
    for (const visual of this.discVisuals) {
      const texture = visual.disc.material.uniforms.map?.value as
        THREE.Texture | undefined;
      if (texture) activeTextures.add(texture);
    }
    const detachedMaterials = new Set<THREE.ShaderMaterial>();
    const detachedTextures = new Set<THREE.Texture>();
    for (const visual of this.discVisuals) {
      for (const material of [visual.procedural, visual.textured]) {
        if (!material || material === visual.disc.material) continue;
        detachedMaterials.add(material);
        const texture = material.uniforms.map?.value as
          THREE.Texture | undefined;
        if (texture && !activeTextures.has(texture)) {
          detachedTextures.add(texture);
        }
      }
      visual.textured = null;
    }
    for (const texture of detachedTextures) texture.dispose();
    for (const material of detachedMaterials) material.dispose();
    this.resolveDisposed();
  }
}
