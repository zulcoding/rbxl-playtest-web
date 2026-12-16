import * as THREE from 'three';

/**
 * V2 lighting (issue #14, ADR-0015): Hemisphere + Directional sun
 * whose shadow frustum is TIGHT (±70 stud) and FOLLOWS the avatar
 * (orbit target when not playable), fog matched to the sky horizon,
 * gradient sky. Readability for agent screenshot QA is the goal:
 * depth contrast clear, near field never fogged, shadows crisp
 * around the avatar. Quality may degrade (1024 shadow map, PCFSoft)
 * but object shapes never change (aturan Rizky).
 *
 * three@0.187.0 pinned; API per https://threejs.org/docs/llms.txt
 * (WebGLRenderer default, ES modules). ACES tone mapping + sRGB
 * output are set on the renderer (ProxyRenderer); the sky shader
 * includes the tonemapping/colorspace chunks so sky and lit parts
 * go through the same pipeline (before V2 the sky bypassed both).
 * Sky/fog colors are therefore picked darker than their displayed
 * result (ACES + sRGB brighten them); verified by screenshot.
 *
 * Fix loop 1 Dot PR#29 (87): (1) texel snap must happen in LIGHT
 * camera space (right/up axes), not world XZ — the sun is diagonal,
 * so an XZ grid is rotated against the shadow texel grid and the
 * map still swims. (2) Fog is applied AFTER tonemapping_fragment
 * in three's material shaders (fog_fragment is last), so a fog
 * color equal to the sky horizon hex displays UN-tonemapped while
 * the sky horizon displays ACES-tonemapped: visible seam at fogFar.
 * createFog therefore pre-applies ACES to the horizon color so the
 * FINAL displayed fog == final displayed horizon (pixel-tested).
 */

export const LIGHTING = {
  /** Shadow frustum half-extent (stud). Tight + following beats the
   *  old static ±70..160 around the bundle center: texel density at
   *  1024 map = 140/1024 ≈ 0.14 stud/texel everywhere the avatar
   *  goes, vs up to 0.31 and no shadow at all outside the static
   *  frustum. */
  shadowHalf: 70,
  shadowMapSize: 1024,
  sunDirection: new THREE.Vector3(60, 90, 35).normalize(),
  sunColor: 0xfff2d9,
  sunIntensity: 2.6,
  hemiSky: 0xd6ecff,
  hemiGround: 0x5d7a4a,
  hemiIntensity: 1.15,
  /** Sky gradient stops; horizon == fog color so distant geometry
   *  fades into the sky instead of ending at a visible seam. */
  skyTop: 0x1450a0,
  skyHorizon: 0x6fb3e8,
  skyBottom: 0x8fa8bf,
  /** Fog starts beyond normal play view (camera ~14-40 stud from
   *  avatar, prompt/HUD readability zone) — depth cue only. */
  fogNear: 220,
  fogFar: 950,
  /** ACES exposure; ProxyRenderer reads this so the fog pre-tonemap
   *  below can never drift from the renderer's actual exposure. */
  toneExposure: 1.05,
} as const;

/** World-space size of one shadow texel (for snapping). */
export function shadowTexelSize(mapSize: number = LIGHTING.shadowMapSize): number {
  return (LIGHTING.shadowHalf * 2) / mapSize;
}

/**
 * Light-camera basis, matching THREE's shadow camera lookAt
 * (eye = target + sunDirection*dist, up = world +Y):
 * back = sunDirection, right = normalize(cross(up, back)),
 * upCam = cross(back, right). Orthonormal.
 */
export function shadowLightBasis(direction = LIGHTING.sunDirection): {
  right: THREE.Vector3; up: THREE.Vector3; back: THREE.Vector3;
} {
  const back = direction.clone();
  const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
  const up = back.clone().cross(right);
  return { right, up, back };
}

/**
 * Snap a follow-focus to the shadow texel grid IN LIGHT SPACE:
 * project the focus onto the light camera's right/up axes, round
 * both coordinates to whole texels, keep the depth coordinate
 * (along sunDirection) exact, transform back to world. The shadow
 * texel grid lines then sit at fixed absolute light-space
 * coordinates (multiples of one texel) no matter where the avatar
 * walks — a world-XZ snap cannot do that for a diagonal sun, the
 * grid would stay rotated against the texels and shadows swim.
 * Invariant (tested): for the snapped focus, u/texel and v/texel
 * are integers, i.e. UV*1024 of the grid is integer, while the
 * avatar moves in X/Z staircases.
 */
export function snapShadowFocus(
  focus: THREE.Vector3, direction = LIGHTING.sunDirection, mapSize: number = LIGHTING.shadowMapSize,
): THREE.Vector3 {
  const texel = shadowTexelSize(mapSize);
  const { right, up, back } = shadowLightBasis(direction);
  const u = Math.round(focus.dot(right) / texel) * texel;
  const v = Math.round(focus.dot(up) / texel) * texel;
  const w = focus.dot(back);
  return right.multiplyScalar(u)
    .addScaledVector(up, v)
    .addScaledVector(back, w);
}

/** Atmosphere di bawah Lighting (ADR-0043). Warna linear dari
 *  getColor3; angka mentah bundle, di-clamp di resolveAtmosphere. */
export interface AtmosphereProps {
  density?: number | undefined;
  offset?: number | undefined;
  color?: THREE.Color | undefined;
  decay?: THREE.Color | undefined;
  glare?: number | undefined;
  haze?: number | undefined;
}

export interface ResolvedAtmosphere {
  density: number;
  offset: number;
  haze: number;
  glare: number;
  /** 0..0,8: seberapa jauh horizon ditarik ke Atmosphere.Color. */
  horizonBlend: number;
  /** Batas atas fogFar dari kepadatan/haze (Infinity = tanpa efek). */
  fogFarCap: number;
  /** Batas atas fogNear (haze mulai lebih dekat saat Offset naik). */
  fogNearCap: number;
  /** Skala halo matahari dari Glare (1 = tanpa glare). */
  glareScale: number;
  /** 0..1: tarikan horizon ke Decay saat matahari rendah. */
  decayBlend: number;
}

/**
 * Aproksimasi Atmosphere Roblox -> fog + blend langit (ADR-0043).
 * Bukan scattering fisik: Density/Haze menaikkan kepadatan kabut
 * (fogFar menyusut monoton), Offset menggeser awal kabut, Color
 * mewarnai horizon, Decay mewarnai horizon saat matahari rendah,
 * Glare memperbesar halo matahari. Tanpa Atmosphere = tanpa efek
 * sama sekali (perilaku V2 persis); Density 0 + Haze 0 juga netral
 * kecuali blend horizon kecil dari Color.
 */
export function resolveAtmosphere(
  props: AtmosphereProps | undefined, daylight01: number,
): ResolvedAtmosphere {
  const clamp = THREE.MathUtils.clamp;
  const finite = (v: number | undefined, fallback: number) =>
    v !== undefined && Number.isFinite(v) ? v : fallback;
  if (!props) {
    return {
      density: 0, offset: 0, haze: 0, glare: 0, horizonBlend: 0,
      fogFarCap: Infinity, fogNearCap: Infinity, glareScale: 1,
      decayBlend: 0,
    };
  }
  const density = clamp(finite(props.density, 0.395), 0, 1);
  const offset = clamp(finite(props.offset, 0), -1, 1);
  const haze = clamp(finite(props.haze, 0), 0, 10);
  const glare = clamp(finite(props.glare, 0), 0, 10);
  // Faktor kabut 0..0,85; default Roblox (0,395/0) -> 0,20 ringan,
  // density penuh + haze penuh -> 0,85 kabut tebal tapi near-field
  // (kamera main 14-40 stud) tetap di bawah fogNear.
  const fogFactor = clamp(density * 0.5 + haze * 0.08, 0, 0.85);
  const fogFarCap = fogFactor <= 0 ? Infinity
    : 950 + (260 - 950) * (fogFactor / 0.85);
  const fogNearCap = fogFactor <= 0 ? Infinity
    : Math.max(30, fogFarCap * clamp(0.32 - offset * 0.18, 0.08, 0.6));
  return {
    density, offset, haze, glare,
    horizonBlend: clamp(density * 0.65 + haze * 0.04, 0, 0.8),
    fogFarCap, fogNearCap,
    glareScale: 1 + glare * 0.35,
    decayBlend: clamp((1 - clamp(daylight01, 0, 1)) * density, 0, 1),
  };
}

/**
 * Arah benda langit dari ClockTime (ADR-0043): jangkar 14,5 =
 * arah matahari V2 persis (bayangan tidak berubah), azimut berputar
 * 15 derajat/jam mengelilingi +Y, elevasi mengikuti sinus siang
 * TANPA lantai QA — matahari benar-benar di bawah horizon malam
 * hari, bulan adalah arah yang sama +12 jam. GeographicLatitude
 * mengskala elevasi puncak (ekuator lebih tinggi dari lintang
 * default 41,733); hanya cakram langit yang memakainya, arah cahaya
 * bayangan tetap aproksimasi resolveBundleLighting.
 */
export function celestialDirection(
  clockTime: number, geographicLatitude?: number,
): THREE.Vector3 {
  const anchor = 14.5;
  const time = ((clockTime % 24) + 24) % 24;
  const signed = Math.sin(Math.PI * (time - 6) / 12)
    / Math.sin(Math.PI * (anchor - 6) / 12);
  const latScale = geographicLatitude !== undefined
    && Number.isFinite(geographicLatitude)
    ? THREE.MathUtils.clamp(
      Math.cos((geographicLatitude - 41.7333) * Math.PI / 180), 0.45, 1.15)
    : 1;
  const elevation = Math.asin(LIGHTING.sunDirection.y) * signed * latScale;
  const dir = LIGHTING.sunDirection.clone();
  dir.y = 0;
  dir.normalize()
    .applyAxisAngle(new THREE.Vector3(0, 1, 0), (time - anchor) * Math.PI / 12);
  dir.multiplyScalar(Math.cos(elevation));
  dir.y = Math.sin(elevation);
  return dir.normalize();
}

export interface BundleLightingProps {
  /** Lighting.Ambient (linear working-space, dari getColor3). */
  ambient?: THREE.Color | undefined;
  /** Lighting.Brightness (default Roblox 3). */
  brightness?: number | undefined;
  outdoorAmbient?: THREE.Color | undefined;
  fogColor?: THREE.Color | undefined;
  fogStart?: number | undefined;
  fogEnd?: number | undefined;
  clockTime?: number | undefined;
  globalShadows?: boolean | undefined;
  envDiffuseScale?: number | undefined;
  envSpecularScale?: number | undefined;
  /** Lighting.ShadowSoftness 0..1 (default Lune 0,5). */
  shadowSoftness?: number | undefined;
  /** Lighting.GeographicLatitude (default 41,733). */
  geographicLatitude?: number | undefined;
  /** Atmosphere anak Lighting, bila ada. */
  atmosphere?: AtmosphereProps | undefined;
}

export function resolveBundleLighting(props: BundleLightingProps = {}) {
  const clamp = THREE.MathUtils.clamp;
  const anchor = 14.5;
  const finiteOr = (value: number | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(value) ? value : fallback;
  const clock = finiteOr(props.clockTime, anchor);
  const time = clock >= 0 && clock < 24 ? clock : ((clock % 24) + 24) % 24;
  const daylight = (t: number) => clamp(Math.sin(Math.PI * (t - 6) / 12), 0, 1);
  const dayRatio = daylight(time) / daylight(anchor);
  const sunDirection = LIGHTING.sunDirection.clone();
  // Aproksimasi: putar azimut pada +Y, skala elevasi dengan cahaya
  // siang. Lantai 12° menjaga adegan malam tetap terbaca untuk QA.
  if (time !== anchor) {
    const elevation = clamp(Math.asin(sunDirection.y) * dayRatio, Math.PI / 15, 89 * Math.PI / 180);
    sunDirection.y = 0;
    sunDirection.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), (time - anchor) * Math.PI / 12);
    sunDirection.multiplyScalar(Math.cos(elevation));
    sunDirection.y = Math.sin(elevation);
  }
  // Malam: cahaya directional mengikuti bulan (moonlight), bukan
  // matahari lantai-elevasi yang membuat bayangan pita panjang.
  if (daylight(time) === 0) {
    sunDirection.copy(celestialDirection(time + 12));
  }
  const hemiSky = new THREE.Color(LIGHTING.hemiSky);
  let outdoorScale = 1;
  const outdoor = props.outdoorAmbient;
  const grey = new THREE.Color().setScalar(0.5).convertSRGBToLinear().r;
  if (outdoor && [outdoor.r, outdoor.g, outdoor.b].some((c) => Math.abs(c - grey) > 1e-5)) {
    hemiSky.lerp(outdoor, 0.5);
    outdoorScale = clamp((0.2126 * outdoor.r + 0.7152 * outdoor.g + 0.0722 * outdoor.b) / grey, 0.75, 1.25);
  }
  // Fog jarak jauh/default Roblox tidak mengganti fog keterbacaan V2.
  const end = finiteOr(props.fogEnd, Infinity);
  const authoredFog = end >= 10 && end < 10000;
  const atmosphere = resolveAtmosphere(props.atmosphere, daylight(time));
  const skyHorizon = authoredFog && props.fogColor
    ? props.fogColor.clone() : new THREE.Color(LIGHTING.skyHorizon);
  // Atmosphere mewarnai horizon (fog ikut, jadi tidak ada sambungan):
  // Color dulu, lalu Decay saat matahari rendah. Tanpa Atmosphere
  // blend 0 = horizon lama persis.
  if (props.atmosphere?.color && atmosphere.horizonBlend > 0) {
    skyHorizon.lerp(props.atmosphere.color, atmosphere.horizonBlend);
  }
  if (props.atmosphere?.decay && atmosphere.decayBlend > 0) {
    skyHorizon.lerp(props.atmosphere.decay, atmosphere.decayBlend * 0.6);
  }
  // Warna langit mengikuti waktu: jangkar 14,5 = palet V2 persis,
  // malam top/bawah gelap, senja horizon menghangat. Interpolasi
  // halus dari daylight; horizon dasar di atas sudah termasuk fog
  // authored + Atmosphere, jadi hanya diskala gelap malam.
  const day01 = clamp(daylight(time), 0, 1);
  // Faktor warna relatif jangkar: 14,5 = palet V2 persis, tengah
  // hari sedikit lebih terang dari jangkar tidak menggelapkan.
  const dayFactor = clamp(daylight(time) / daylight(anchor), 0, 1);
  const dusk = clamp(1 - Math.abs(day01 - 0.25) / 0.25, 0, 1);
  const skyTop = new THREE.Color(LIGHTING.skyTop)
    .lerp(new THREE.Color(0x060d24), 1 - dayFactor);
  const skyBottom = new THREE.Color(LIGHTING.skyBottom)
    .lerp(new THREE.Color(0x141c2e), 1 - dayFactor);
  if (time !== anchor) {
    skyHorizon.lerp(new THREE.Color(0x0e1830), (1 - dayFactor) * 0.72);
    skyHorizon.lerp(new THREE.Color(0xe88a4a), dusk * 0.35);
  }
  const fogFar = Math.min(
    authoredFog ? end : LIGHTING.fogFar, atmosphere.fogFarCap);
  const fogNear = Math.min(
    authoredFog ? clamp(finiteOr(props.fogStart, 0), 0, end - 1)
      : LIGHTING.fogNear,
    atmosphere.fogNearCap, Math.max(0, fogFar - 1));
  return {
    sunDirection,
    sunIntensity: LIGHTING.sunIntensity * clamp(dayRatio, 0.35, 1.15),
    hemiSky,
    hemiGround: LIGHTING.hemiGround,
    hemiIntensity: LIGHTING.hemiIntensity * outdoorScale * clamp(dayRatio, 0.55, 1.1),
    skyTop,
    skyHorizon,
    skyBottom,
    fogNear,
    fogFar,
    fogColor: acesFilmic(skyHorizon),
    globalShadows: props.globalShadows !== false,
    clockTime: time,
    daylight: day01,
    atmosphere,
    celestialSun: celestialDirection(time, props.geographicLatitude),
    celestialMoon: celestialDirection(time + 12, props.geographicLatitude),
    shadowSoftness: clamp(finiteOr(props.shadowSoftness, 0.5), 0, 1),
    environmentIntensity: 0.35 * clamp(
      finiteOr(props.envDiffuseScale, 1) / 2 + finiteOr(props.envSpecularScale, 1) / 2, 0, 2),
  };
}

export type BundleLightingConfig = ReturnType<typeof resolveBundleLighting>;

export interface SceneLighting {
  config: BundleLightingConfig;
  sunDirection: THREE.Vector3;
  setShadowMapSize(size: number): void;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** AmbientLight dari Lighting.Ambient bundle (V11); null bila
   *  bundle tidak membawa Ambient / hitam. */
  ambient: THREE.AmbientLight | null;
  /** Move sun+target so the tight frustum centers on `focus`
   *  (texel-snapped). Cheap: two position writes, no realloc. */
  /** True bila fokus ter-snap berubah (shadow perlu refresh). */
  follow(focus: THREE.Vector3): boolean;
}

/** Intensitas AmbientLight dari Brightness (skala build V11). */
function ambientIntensity(brightness: number | undefined): number {
  const value = brightness !== undefined && Number.isFinite(brightness)
    ? brightness : 3;
  return 4 * THREE.MathUtils.clamp(value / 3, 0.5, 1.5);
}

function ambientLightFromProps(
  props: BundleLightingProps,
): THREE.AmbientLight | null {
  const a = props.ambient;
  if (!a || !(a.r > 0 || a.g > 0 || a.b > 0)) return null;
  return new THREE.AmbientLight(
    a.clone(), ambientIntensity(props.brightness));
}

/**
 * Sinkronkan AmbientLight hidup dengan props Lighting terkini
 * (issue #70): dirty Ambient/Brightness runtime memperbarui
 * warna + intensitas di tempat, membuat AmbientLight (dan
 * memasangnya ke scene) bila build awal hitam/tidak ada, dan
 * melepasnya bila Ambient kembali hitam — persis semantik
 * build, bukan AmbientLight basi yang menetap.
 */
export function syncAmbientLight(
  lighting: SceneLighting,
  scene: THREE.Scene,
  props: BundleLightingProps,
): void {
  const next = ambientLightFromProps(props);
  if (!next) {
    if (lighting.ambient) {
      scene.remove(lighting.ambient);
      lighting.ambient = null;
    }
    return;
  }
  if (!lighting.ambient) {
    lighting.ambient = next;
    scene.add(next);
    return;
  }
  lighting.ambient.color.copy(next.color);
  lighting.ambient.intensity = next.intensity;
  if (lighting.ambient.parent !== scene) scene.add(lighting.ambient);
}

export function createLighting(
  center: THREE.Vector3,
  bundleLighting: BundleLightingProps = {},
  options: { shadowMapSize?: number | undefined } = {},
): SceneLighting {
  const config = resolveBundleLighting(bundleLighting);
  const { sunDirection } = config;
  const hemi = new THREE.HemisphereLight(config.hemiSky, config.hemiGround, config.hemiIntensity);
  // V11 (issue #44): Lighting.Ambient bundle sebelumnya diabaikan
  // total — interior warung + sisi bayangan atap jauh lebih gelap
  // dari PC (Desa Ambient 0,275 abu + Brightness 2,4). Ambient
  // Roblox adalah cahaya tambahan gamma-ish; di three warna
  // linear-nya kecil (0,275 sRGB -> 0,06 linear), jadi intensitas
  // diskala 4x (dibatasi Brightness/3 dalam [0,5..1,5]) supaya
  // angkat bayangan terasa tanpa mencuci warna. Ambient hitam /
  // tidak ada = perilaku lama persis (fixture + fog pixel test
  // V2 tidak berubah).
  const ambient = ambientLightFromProps(bundleLighting);
  const sun = new THREE.DirectionalLight(LIGHTING.sunColor, config.sunIntensity);
  sun.castShadow = config.globalShadows;
  sun.shadow.mapSize.setScalar(options.shadowMapSize ?? LIGHTING.shadowMapSize);
  const half = LIGHTING.shadowHalf;
  sun.shadow.camera.left = -half;
  sun.shadow.camera.right = half;
  sun.shadow.camera.top = half;
  sun.shadow.camera.bottom = -half;
  const sunDist = half * 3 + 120;
  sun.shadow.camera.near = Math.max(1, sunDist - half * 2.5);
  sun.shadow.camera.far = sunDist + half * 2.5;
  sun.shadow.bias = -0.0004;
  // Normal bias kills acne on sloped wedge roofs at 1024 map
  // without peter-panning block shadows visibly at this texel size.
  // ShadowSoftness authored mengskala radius + normalBias; default
  // 0,5 menghasilkan nilai lama persis (0,6).
  sun.shadow.normalBias = 0.35 + config.shadowSoftness * 0.5;
  sun.shadow.radius = 1 + config.shadowSoftness * 6;

  let lastSnapped: THREE.Vector3 | null = null;
  const follow = (focus: THREE.Vector3): boolean => {
    const snapped = snapShadowFocus(focus, sunDirection, sun.shadow.mapSize.x);
    const changed = !lastSnapped || !lastSnapped.equals(snapped);
    lastSnapped = snapped.clone();
    sun.target.position.copy(snapped);
    sun.position.copy(snapped).addScaledVector(sunDirection, sunDist);
    sun.target.updateMatrixWorld();
    return changed;
  };
  follow(center);
  const setShadowMapSize = (size: number): void => {
    if (size === sun.shadow.mapSize.x) return;
    sun.shadow.dispose();
    sun.shadow.map = null;
    sun.shadow.mapPass = null;
    sun.shadow.mapSize.setScalar(size);
    sun.shadow.needsUpdate = true;
  };
  return { config, sunDirection, sun, hemi, ambient, follow, setShadowMapSize };
}

/**
 * ACES filmic tone mapping, mirroring three r187's
 * tonemapping_pars_fragment ACESFilmicToneMapping exactly
 * (input/output matrices + RRTAndODTFit, exposure/0.6, saturate).
 * Input/output are linear working-space colors.
 */
export function acesFilmic(color: THREE.Color): THREE.Color {
  const s = LIGHTING.toneExposure / 0.6;
  let r = color.r * s, g = color.g * s, b = color.b * s;
  // ACESInputMat (columns as in the shader; mat * vec)
  [r, g, b] = [
    0.59719 * r + 0.35458 * g + 0.04823 * b,
    0.07600 * r + 0.90834 * g + 0.01566 * b,
    0.02840 * r + 0.13383 * g + 0.83777 * b,
  ];
  const fit = (v: number): number =>
    (v * (v + 0.0245786) - 0.000090537) /
    (v * (0.983729 * v + 0.4329510) + 0.238081);
  r = fit(r); g = fit(g); b = fit(b);
  // ACESOutputMat
  [r, g, b] = [
    1.60475 * r - 0.53108 * g - 0.07367 * b,
    -0.10208 * r + 1.10813 * g - 0.00605 * b,
    -0.00327 * r - 0.07276 * g + 1.07602 * b,
  ];
  const sat = (v: number): number => Math.min(1, Math.max(0, v));
  return new THREE.Color(sat(r), sat(g), sat(b));
}

/**
 * Final DISPLAYED sky-horizon color (sRGB components): what the
 * sky shader outputs at h=0 after ACES + colorspace encode.
 */
export function horizonDisplayColor(): THREE.Color {
  const linear = new THREE.Color(LIGHTING.skyHorizon);
  const rgb = acesFilmic(linear).getRGB(new THREE.Color(), THREE.SRGBColorSpace);
  return new THREE.Color(rgb.r, rgb.g, rgb.b);
}

/**
 * Fog whose FINAL displayed color equals the sky horizon's final
 * displayed color. three applies fog_fragment AFTER
 * tonemapping/colorspace, and refreshFogUniforms converts
 * fog.color to the output (sRGB) space — so the displayed fog is
 * sRGB-encode(fog.color) with NO tone mapping, while the sky
 * horizon displays sRGB-encode(ACES(horizon)). Setting
 * fog.color = ACES(horizon) (linear) makes both identical.
 * Near field (play view) stays unfogged.
 */
/** Mode fog capture (ADR-0046); cermin CaptureFog captureModes
 *  tanpa impor sirkular karakter->render. */
export type CaptureFogMode = 'on' | 'off' | 'scale';

/**
 * Rentang fog efektif per shot capture, deterministik dari
 * fog dasar bundle + jarak kamera ke subjek:
 * - on: persis dasar (gameplay/capture lama tidak berubah).
 * - off: near/far sangat jauh; objek Fog dipertahankan supaya
 *   material tidak recompile, faktor fog praktis nol.
 * - scale: near/far diskala jarak kamera — aerial full-map
 *   dari >950 stud tidak blank biru, permukaan peta di sekitar
 *   jarak kamera nyaris tanpa fog, horizon tetap berfog.
 */
export function captureFogRange(
  baseNear: number,
  baseFar: number,
  mode: CaptureFogMode,
  cameraDistance: number,
): { near: number; far: number } {
  if (mode === 'off') return { near: 1_000_000, far: 2_000_000 };
  if (mode === 'scale') {
    const d = Number.isFinite(cameraDistance)
      ? Math.max(0, cameraDistance) : 0;
    const near = Math.max(baseNear, d * 0.85);
    const far = Math.max(baseFar, d * 2.2, near + 1);
    return { near, far };
  }
  return { near: baseNear, far: baseFar };
}

/**
 * Jarak kamera untuk fog scale: terbesar dari jarak ke pusat
 * bounds dan ke lookAt. lookAt dekat kamera dengan arah pandang
 * ke peta jauh tidak boleh mengecilkan scale (review Sol).
 */
export function captureCameraDistance(
  camera: readonly [number, number, number],
  lookAt: readonly [number, number, number] | null,
  center: readonly [number, number, number],
): number {
  const dist = (p: readonly [number, number, number]) => Math.hypot(
    camera[0] - p[0], camera[1] - p[1], camera[2] - p[2]);
  return Math.max(dist(center), lookAt ? dist(lookAt) : 0);
}

export function createFog(config = resolveBundleLighting()): THREE.Fog {
  const fog = new THREE.Fog(0xffffff, config.fogNear, config.fogFar);
  fog.color.copy(config.fogColor);
  return fog;
}

export interface SkyGradientColors {
  top: THREE.Color;
  horizon: THREE.Color;
  bottom: THREE.Color;
}

export function skyGradient(
  radius: number, center: THREE.Vector3,
  horizon: THREE.Color | SkyGradientColors = new THREE.Color(LIGHTING.skyHorizon),
): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const colors: SkyGradientColors = horizon instanceof THREE.Color
    ? {
      top: new THREE.Color(LIGHTING.skyTop), horizon,
      bottom: new THREE.Color(LIGHTING.skyBottom),
    }
    : horizon;
  const geo = new THREE.SphereGeometry(radius, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: colors.top.clone() },
      horizon: { value: colors.horizon.clone() },
      bottom: { value: colors.bottom.clone() },
    },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: [
      'varying vec3 vP; uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom;',
      'void main(){ float h = normalize(vP).y;',
      ' vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.65)) : mix(horizon, bottom, pow(-h, 0.8));',
      ' gl_FragColor = vec4(c, 1.0);',
      // Same output pipeline as lit geometry (V2): without these
      // chunks the sky skipped ACES + sRGB.
      ' #include <tonemapping_fragment>',
      ' #include <colorspace_fragment>',
      '}',
    ].join('\n'),
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = '__skyGradient';
  // Centered on the bundle's robust center with radius beyond the
  // bundle bounds (T11): a village at x~900 used to sit OUTSIDE the
  // old origin-centered r800 sphere, so the sky was backface-culled.
  mesh.position.copy(center);
  mesh.frustumCulled = false;
  mesh.renderOrder = -999;
  return mesh;
}

/** Perbarui warna gradien langit di tempat (dirty ClockTime dll). */
export function setSkyGradientColors(
  mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>,
  colors: SkyGradientColors,
): void {
  const uniforms = mesh.material.uniforms;
  (uniforms.top!.value as THREE.Color).copy(colors.top);
  (uniforms.horizon!.value as THREE.Color).copy(colors.horizon);
  (uniforms.bottom!.value as THREE.Color).copy(colors.bottom);
}

/**
 * Kebijakan refresh shadow map statis (ADR-0043): shadow map hanya
 * digambar ulang bila ada invalidasi nyata (bundle baru, dirty
 * dunia, fokus shadow berpindah texel, avatar/NPC bergerak, tier
 * berubah). Kamera orbit saja tidak menginvalidasi — bayangan
 * tidak bergantung kamera. ProxyRenderer memasang
 * shadowMap.autoUpdate=false dan mengonsumsi policy ini per frame;
 * consume() mengembalikan true tepat sekali per invalidasi.
 */
export class ShadowRefreshPolicy {
  private dirty = true;
  private lastReason = 'init';
  refreshes = 0;
  skips = 0;

  invalidate(reason: string): void {
    this.dirty = true;
    this.lastReason = reason;
  }

  get pending(): boolean { return this.dirty; }
  get reason(): string { return this.lastReason; }

  consume(): boolean {
    if (this.dirty) {
      this.dirty = false;
      this.refreshes++;
      return true;
    }
    this.skips++;
    return false;
  }
}
