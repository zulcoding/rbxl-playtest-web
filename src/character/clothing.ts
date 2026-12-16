import * as THREE from 'three';
import type { LimbName } from './avatar';

export const CLOTHING_TEMPLATE = { width: 585, height: 559 } as const;
export type ClothingKind = 'shirt' | 'pants';
export type ClothingFace = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
const FACES = ['right', 'left', 'top', 'bottom', 'back', 'front'] as const;
const torso = [[165,74,64,128],[361,74,64,128],[231,8,128,64],[231,204,128,64],[427,74,128,128],[231,74,128,128]];
const right = [[151,355,64,128],[19,355,64,128],[217,289,64,64],[217,485,64,64],[85,355,64,128],[217,355,64,128]];
const left = [[506,355,64,128],[374,355,64,128],[308,289,64,64],[308,485,64,64],[440,355,64,128],[308,355,64,128]];
/**
 * Panel sumber + irisan vertikal panel itu untuk satu anggota.
 * R6 memakai panel utuh. R15 (ADR-0045) membagi panel klasik yang
 * sama ke segmen-segmennya supaya gambar pakaian kontinu melewati
 * sendi: Shirt menutup UpperTorso (irisan atas panel torso),
 * LowerTorso (irisan bawah, di atas Pants), dan ketiga segmen
 * lengan (panel lengan); Pants menutup LowerTorso (irisan atas
 * panel torso pants = ban pinggang, di bawah Shirt) dan ketiga
 * segmen kaki (panel kaki). Irisan [dariAtas, sampaiAtas] adalah
 * fraksi tinggi panel tegak; muka cap atas/bawah tetap memakai
 * rect cap panel sumbernya.
 */
interface PanelSlice { panels: number[][]; from: number; to: number }
function panelSlice(kind: ClothingKind, limb: LimbName): PanelSlice | null {
  const side = limb.startsWith('Left') ? left : right;
  if (limb === 'Torso') return { panels: torso, from: 0, to: 1 };
  if (limb === 'UpperTorso') {
    return kind === 'shirt' ? { panels: torso, from: 0, to: 0.72 } : null;
  }
  if (limb === 'LowerTorso') {
    return kind === 'shirt'
      ? { panels: torso, from: 0.72, to: 1 }
      : { panels: torso, from: 0, to: 0.28 };
  }
  if (kind === 'shirt') {
    if (limb === 'LeftArm' || limb === 'RightArm') {
      return { panels: side, from: 0, to: 1 };
    }
    if (limb.endsWith('UpperArm')) return { panels: side, from: 0, to: 0.39 };
    if (limb.endsWith('LowerArm')) return { panels: side, from: 0.39, to: 0.75 };
    if (limb.endsWith('Hand')) return { panels: side, from: 0.75, to: 1 };
    return null;
  }
  if (limb === 'LeftLeg' || limb === 'RightLeg') {
    return { panels: side, from: 0, to: 1 };
  }
  if (limb.endsWith('UpperLeg')) return { panels: side, from: 0, to: 0.39 };
  if (limb.endsWith('LowerLeg')) return { panels: side, from: 0.39, to: 0.79 };
  if (limb.endsWith('Foot')) return { panels: side, from: 0.79, to: 1 };
  return null;
}

export function clothingRect(kind: ClothingKind, limb: LimbName, face: ClothingFace) {
  const slice = panelSlice(kind, limb);
  const rect = slice?.panels[FACES.indexOf(face)];
  if (!slice || !rect) return null;
  const [x, y, w, h] = rect;
  // Cap atas/bawah tidak diiris: rect cap panel sumber dipakai
  // utuh, sama seperti R6.
  if (face === 'top' || face === 'bottom') {
    return { x: x!, y: y!, w: w!, h: h! };
  }
  return {
    x: x!, y: y! + h! * slice.from, w: w!, h: h! * (slice.to - slice.from),
  };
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
