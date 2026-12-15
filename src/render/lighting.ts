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
  const skyHorizon = authoredFog && props.fogColor
    ? props.fogColor.clone() : new THREE.Color(LIGHTING.skyHorizon);
  return {
    sunDirection,
    sunIntensity: LIGHTING.sunIntensity * clamp(dayRatio, 0.35, 1.15),
    hemiSky,
    hemiGround: LIGHTING.hemiGround,
    hemiIntensity: LIGHTING.hemiIntensity * outdoorScale * clamp(dayRatio, 0.55, 1.1),
    skyHorizon,
    fogNear: authoredFog ? clamp(finiteOr(props.fogStart, 0), 0, end - 1) : LIGHTING.fogNear,
    fogFar: authoredFog ? end : LIGHTING.fogFar,
    fogColor: acesFilmic(skyHorizon),
    globalShadows: props.globalShadows !== false,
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
  follow(focus: THREE.Vector3): void;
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
  let ambient: THREE.AmbientLight | null = null;
  const a = bundleLighting.ambient;
  if (a && (a.r > 0 || a.g > 0 || a.b > 0)) {
    const scale = THREE.MathUtils.clamp((bundleLighting.brightness ?? 3) / 3, 0.5, 1.5);
    ambient = new THREE.AmbientLight(a.clone(), 4 * scale);
  }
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
  sun.shadow.normalBias = 0.6;

  const follow = (focus: THREE.Vector3): void => {
    const snapped = snapShadowFocus(focus, sunDirection, sun.shadow.mapSize.x);
    sun.target.position.copy(snapped);
    sun.position.copy(snapped).addScaledVector(sunDirection, sunDist);
    sun.target.updateMatrixWorld();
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
export function createFog(config = resolveBundleLighting()): THREE.Fog {
  const fog = new THREE.Fog(0xffffff, config.fogNear, config.fogFar);
  fog.color.copy(config.fogColor);
  return fog;
}

export function skyGradient(
  radius: number, center: THREE.Vector3, horizon = new THREE.Color(LIGHTING.skyHorizon),
): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const geo = new THREE.SphereGeometry(radius, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(LIGHTING.skyTop) },
      horizon: { value: horizon.clone() },
      bottom: { value: new THREE.Color(LIGHTING.skyBottom) },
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
