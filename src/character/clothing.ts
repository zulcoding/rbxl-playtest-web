import * as THREE from 'three';
import type { LimbName } from './avatar';

export const CLOTHING_TEMPLATE = { width: 585, height: 559 } as const;
export type ClothingKind = 'shirt' | 'pants';
export type ClothingFace = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
const FACES = ['right', 'left', 'top', 'bottom', 'back', 'front'] as const;
const torso = [[165,74,64,128],[361,74,64,128],[231,8,128,64],[231,204,128,64],[427,74,128,128],[231,74,128,128]];
const right = [[151,355,64,128],[19,355,64,128],[217,289,64,64],[217,485,64,64],[85,355,64,128],[217,355,64,128]];
const left = [[506,355,64,128],[374,355,64,128],[308,289,64,64],[308,485,64,64],[440,355,64,128],[308,355,64,128]];
export function clothingRect(kind: ClothingKind, limb: LimbName, face: ClothingFace) {
  const panels = limb === 'Torso' ? torso
    : limb.endsWith(kind === 'shirt' ? 'Arm' : 'Leg') ? (limb.startsWith('Left') ? left : right) : null;
  const rect = panels?.[FACES.indexOf(face)];
  if (!rect) return null;
  const [x, y, w, h] = rect;
  return { x: x!, y: y!, w: w!, h: h! };
}

export function clothingUvRect(kind: ClothingKind, limb: LimbName, face: ClothingFace) {
  const r = clothingRect(kind, limb, face);
  if (!r) return null;
  const { width, height } = CLOTHING_TEMPLATE;
  return { u0: r.x / width, u1: (r.x + r.w) / width, v0: 1 - (r.y + r.h) / height, v1: 1 - r.y / height };
}

// BoxGeometry r187: muka -Z memakai u positif menuju -X.
// Kiri template depan dipetakan ke kiri avatar (-X), bukan kiri kamera.
export function applyClothingUv(geometry: THREE.BoxGeometry, kind: ClothingKind, limb: LimbName): void {
  const uv = geometry.getAttribute('uv');
  const index = geometry.getIndex()!;
  geometry.groups.forEach(({ start, count, materialIndex }) => {
    const rect = clothingUvRect(kind, limb, FACES[materialIndex ?? 0]!);
    if (!rect) return;
    const vertices = new Set<number>();
    for (let i = start; i < start + count; i++) vertices.add(index.getX(i));
    for (const i of vertices) {
      const u = materialIndex === 5 ? 1 - uv.getX(i) : uv.getX(i);
      uv.setXY(i, THREE.MathUtils.lerp(rect.u0, rect.u1, u), THREE.MathUtils.lerp(rect.v0, rect.v1, uv.getY(i)));
    }
  });
  uv.needsUpdate = true;
}

export function clothingMaterial(kind: ClothingKind, limb: LimbName, bodyColor: THREE.Color, texture: THREE.Texture, under?: THREE.Texture) {
  const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.85 });
  const state = { kind, limb, bodyColor: bodyColor.clone() };
  material.userData.clothing = state;
  material.customProgramCacheKey = () => under ? 'roplay-clothing-v1-layered' : 'roplay-clothing-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.clothingBodyColor = { value: state.bodyColor };
    if (under) shader.uniforms.clothingUnder = { value: under };
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nuniform vec3 clothingBodyColor;${under ? '\nuniform sampler2D clothingUnder;' : ''}`)
      .replace('#include <map_fragment>', `vec4 cloth = texture2D(map, vMapUv);\n${under ? 'vec4 underCloth = texture2D(clothingUnder, vMapUv);\nvec3 body = mix(clothingBodyColor, underCloth.rgb, underCloth.a);' : 'vec3 body = clothingBodyColor;'}\ndiffuseColor.rgb = mix(body, cloth.rgb, cloth.a);`);
  };
  return material;
}

export function setClothingBodyColor(material: THREE.Material, color: THREE.Color): void {
  (material.userData.clothing?.bodyColor as THREE.Color | undefined)?.copy(color);
}
