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
} as const;

/** World-space size of one shadow texel (for snapping). */
export function shadowTexelSize(): number {
  return (LIGHTING.shadowHalf * 2) / LIGHTING.shadowMapSize;
}

/**
 * Snap a follow-focus to the shadow texel grid (XZ) so the shadow
 * map does not shimmer/swim as the avatar walks: the frustum only
 * moves in whole-texel steps. Y is kept exact.
 */
export function snapShadowFocus(focus: THREE.Vector3): THREE.Vector3 {
  const texel = shadowTexelSize();
  return new THREE.Vector3(
    Math.round(focus.x / texel) * texel,
    focus.y,
    Math.round(focus.z / texel) * texel,
  );
}

export interface SceneLighting {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** Move sun+target so the tight frustum centers on `focus`
   *  (texel-snapped). Cheap: two position writes, no realloc. */
  follow(focus: THREE.Vector3): void;
}

export function createLighting(center: THREE.Vector3): SceneLighting {
  const hemi = new THREE.HemisphereLight(
    LIGHTING.hemiSky, LIGHTING.hemiGround, LIGHTING.hemiIntensity,
  );
  const sun = new THREE.DirectionalLight(LIGHTING.sunColor, LIGHTING.sunIntensity);
  sun.castShadow = true;
  sun.shadow.mapSize.set(LIGHTING.shadowMapSize, LIGHTING.shadowMapSize);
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
    const snapped = snapShadowFocus(focus);
    sun.target.position.copy(snapped);
    sun.position.copy(snapped).addScaledVector(LIGHTING.sunDirection, sunDist);
    sun.target.updateMatrixWorld();
  };
  follow(center);
  return { sun, hemi, follow };
}

/** Fog matched to sky horizon; near field (play view) unfogged. */
export function createFog(): THREE.Fog {
  return new THREE.Fog(LIGHTING.skyHorizon, LIGHTING.fogNear, LIGHTING.fogFar);
}

export function skyGradient(radius: number, center: THREE.Vector3): THREE.Mesh {
  const geo = new THREE.SphereGeometry(radius, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(LIGHTING.skyTop) },
      horizon: { value: new THREE.Color(LIGHTING.skyHorizon) },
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
