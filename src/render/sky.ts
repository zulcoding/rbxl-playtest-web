import * as THREE from 'three';
import type { BundleAsset, BundleInstance } from '../bundle/validateBundle';
import {
  createFog, resolveBundleLighting, setSkyGradientColors, skyGradient,
  type AtmosphereProps, type BundleLightingConfig, type BundleLightingProps,
  type SceneLighting,
} from './lighting';
import { getBoolean, getColor3, getNumber, getString } from './typed';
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
export function atmospherePropsFromInstance(
  inst: BundleInstance | null,
): AtmosphereProps | undefined {
  if (!inst) return undefined;
  return {
    density: getNumber(inst, 'Density') ?? 0.395,
    offset: getNumber(inst, 'Offset') ?? 0,
    color: getColor3(inst, 'Color')
      ?? new THREE.Color().setRGB(0.7843, 0.6667, 0.4235, THREE.SRGBColorSpace),
    decay: getColor3(inst, 'Decay')
      ?? new THREE.Color().setRGB(0.3608, 0.2353, 0.0549, THREE.SRGBColorSpace),
    glare: getNumber(inst, 'Glare') ?? 0,
    haze: getNumber(inst, 'Haze') ?? 0,
  };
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
    this.sunDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 40), discMaterial(0xffe9b0, 0.55));
    this.sunDisc.name = '__sunDisc';
    this.moonDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 40), discMaterial(0xcdd8ee, 0.22));
    this.moonDisc.name = '__moonDisc';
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
      this.skyboxVisible = true;
      this.tintSkybox();
      this.gradient.visible = false;
      this.group.add(this.cube);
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
   * di-dispose tepat sekali, tidak pernah dipasang. Cakram lain
   * dan muka skybox tidak ikut dibatalkan (controller per cakram).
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
        let installed = false;
        try {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.needsUpdate = true;
          const disc = which === 'sun' ? this.sunDisc : this.moonDisc;
          const old = disc.material;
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
          disc.material = material;
          installed = true;
          old.dispose();
          this.refreshCelestial();
        } catch {
          // Pemasangan gagal sebelum terpasang: jangan bocorkan
          // tekstur; prosedural lama tetap tampil.
          if (!installed) texture.dispose();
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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort();
    // Batalkan sibling muka + lepas yang sudah resolve sekarang;
    // yang resolve terlambat dilepas wrapper load-nya (sekali).
    this.faceJobAbort?.abort();
    this.releaseFaceJobTextures();
    this.resolveDisposed();
  }
}
