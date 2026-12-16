import * as THREE from 'three';

export const MATERIAL_STUDS_PER_TILE: Record<string, number> = {
  Wood: 4, Grass: 6, Concrete: 8, Brick: 4, WoodPlanks: 6,
  LeafyGrass: 6, Marble: 8, Basalt: 6, Slate: 6, CrackedLava: 6, Limestone: 8,
  Granite: 6, Pebble: 4, Cobblestone: 4, Rock: 8, Sandstone: 8, CorrodedMetal: 4,
  DiamondPlate: 4, Foil: 4, Metal: 6, Sand: 6, Fabric: 2, Snow: 8, Mud: 6,
  Ground: 6, Asphalt: 8, Salt: 6, Ice: 6, Glacier: 8, Cardboard: 4, Carpet: 4,
  CeramicTiles: 4, ClayRoofTiles: 4, RoofShingles: 4, Leather: 4, Plaster: 8, Rubber: 4,
};

export type TilingMode = 'box' | 'wedge' | 'cornerWedge' | 'cylinder';
export const TILING_MODE = { box: 0, wedge: 1, cornerWedge: 2, cylinder: 3 } as const;
export function tilingModeForShape(shape: string): TilingMode {
  return shape === 'Wedge' ? 'wedge'
    : shape === 'CornerWedge' ? 'cornerWedge'
    : shape === 'Cylinder' ? 'cylinder' : 'box';
}

type XYZ = { x: number; y: number; z: number };

/**
 * Diskriminator topologi eksplisit per-vertex (atribut
 * `tilingFace`, ditulis geometry.ts untuk wedge/corner wedge):
 * pasangan sumbu UV face-local muka itu sendiri. Klasifikasi
 * dari normal TIDAK stabil di aspek ekstrem — CornerWedge
 * promosi exact-Size 1024x0.05x8 punya lereng XY dengan
 * |nx|~0.000049, di bawah epsilon normal mana pun yang wajar,
 * sehingga jatuh ke pemetaan dominan Y dan sumbu UV tertukar
 * terhadap jalur unit (Dot PR#64 loop2 P2). Kode muka tidak
 * bergantung aspek rasio sama sekali. Geometri tanpa atribut
 * (box/ball/cylinder/truss/mesh authored) membaca 0 di WebGL
 * = dominant, persis perilaku sebelumnya.
 */
export const TILING_FACE_ATTRIBUTE = 'tilingFace';
export const TILING_FACE = {
  dominant: 0, xz: 1, xy: 2, zy: 3, xHypYz: 4, zHypXy: 5,
} as const;
export type TilingFace = typeof TILING_FACE[keyof typeof TILING_FACE];

/**
 * Ekstensi metrik (stud) dua sumbu UV face-local satu muka.
 * Wedge/corner wedge TIDAK memakai proyeksi XZ: muka belakang
 * dan sisi vertikal memakai tinggi Y, lereng memakai panjang
 * hipotenusanya, sesuai UV face-local di geometry.ts
 * (Dot PR#64 P2: wedge tinggi sebelumnya meregang vertikal).
 * `face` (metadata topologi) menang atas normal; fallback
 * tanpa metadata memakai TANDA normal saja (tanpa epsilon):
 * tanda lereng unik di antara muka wedge/corner wedge pada
 * aspek berapa pun, jadi fallback pun tidak menukar sumbu.
 */
export function tilingUvScale(
  size: XYZ, studsPerTile: number, normal: XYZ, mode: TilingMode,
  face: number = TILING_FACE.dominant,
): [number, number] {
  if (studsPerTile <= 0) return [1, 1];
  const x = Math.abs(size.x), y = Math.abs(size.y), z = Math.abs(size.z);
  const { x: nx, y: ny, z: nz } = normal;
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const dominant: [number, number] =
    ax >= ay && ax >= az ? [z, y] : ay >= az ? [x, z] : [x, y];
  const [u, v]: [number, number] =
    face === TILING_FACE.xz ? [x, z]
    : face === TILING_FACE.xy ? [x, y]
    : face === TILING_FACE.zy ? [z, y]
    : face === TILING_FACE.xHypYz ? [x, Math.hypot(y, z)]
    : face === TILING_FACE.zHypXy ? [z, Math.hypot(x, y)]
    : mode === 'wedge'
      ? ny > 0 && nz < 0 ? [x, Math.hypot(y, z)] : dominant
    : mode === 'cornerWedge'
      ? nx < 0 && ny > 0 ? [z, Math.hypot(x, y)]
        : ny > 0 && nz > 0 ? [x, Math.hypot(y, z)] : dominant
    : mode === 'cylinder'
      ? ax > 0.9 ? [y, z] : [Math.PI * Math.min(y, z), x]
    : dominant;
  return [Math.max(1, u / studsPerTile), Math.max(1, v / studsPerTile)];
}

export const TILING_GLSL = `
vec2 roplayTilingScale(vec3 size, float spt, float mode, vec3 n, float face) {
  if (spt <= 0.0) return vec2(1.0);
  size = abs(size);
  vec3 a = abs(n);
  vec2 dims = a.x >= a.y && a.x >= a.z ? size.zy
    : a.y >= a.z ? size.xz : size.xy;
  // Metadata topologi tilingFace menang: stabil di aspek
  // ekstrem tempat komponen normal lereng di bawah epsilon
  // (CornerWedge 1024x0.05x8, |nx|~0.000049; Dot PR#64 loop2).
  if (face > 0.5 && face < 1.5) dims = size.xz;
  else if (face > 1.5 && face < 2.5) dims = size.xy;
  else if (face > 2.5 && face < 3.5) dims = size.zy;
  else if (face > 3.5 && face < 4.5) dims = vec2(size.x, length(size.yz));
  else if (face > 4.5 && face < 5.5) dims = vec2(size.z, length(size.xy));
  else if (mode == 1.0) {
    // Fallback tanpa metadata: tanda normal saja, tanpa epsilon.
    if (n.y > 0.0 && n.z < 0.0)
      dims = vec2(size.x, length(size.yz));
  } else if (mode == 2.0) {
    if (n.x < 0.0 && n.y > 0.0)
      dims = vec2(size.z, length(size.xy));
    else if (n.y > 0.0 && n.z > 0.0)
      dims = vec2(size.x, length(size.yz));
  } else if (mode == 3.0) {
    dims = a.x > 0.9 ? size.yz
      : vec2(PI * min(size.y, size.z), size.x);
  }
  return max(vec2(1.0), dims / spt);
}`;

interface TilingState { size: THREE.Vector3; studsPerTile: number; mode: TilingMode }
export function materialTiling(material: THREE.Material): TilingState | undefined {
  return material.userData.tiling as TilingState | undefined;
}

export function setMaterialTilingSize(material: THREE.Material, size: THREE.Vector3): void {
  // Uniform memakai referensi Vector3 yang sama sesudah compile.
  materialTiling(material)?.size.copy(size);
}

export function attachMaterialTiling(material: THREE.Material, config: TilingState): void {
  material.userData.tiling = { ...config, size: config.size.clone() };
  material.customProgramCacheKey = () => 'roplay-tiling-v3';
  material.onBeforeCompile = (shader) => {
    const state = materialTiling(material)!;
    shader.uniforms.tilingSize = { value: state.size };
    shader.uniforms.tilingSpt = { value: state.studsPerTile };
    shader.uniforms.tilingMode = { value: TILING_MODE[state.mode] };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform vec3 tilingSize;
        uniform float tilingSpt;
        uniform float tilingMode;
        attribute float ${TILING_FACE_ATTRIBUTE};
        varying vec2 vTilingScale;
        ${TILING_GLSL}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vTilingScale = roplayTilingScale(tilingSize, tilingSpt, tilingMode, normal, ${TILING_FACE_ATTRIBUTE});`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vTilingScale;');
    const chunks = [['map_fragment', 'vMapUv'], ['bumpmap_pars_fragment', 'vBumpMapUv'], ['emissivemap_fragment', 'vEmissiveMapUv']] as const;
    for (const [chunk, uv] of chunks) {
      shader.fragmentShader = shader.fragmentShader.replace(`#include <${chunk}>`,
        THREE.ShaderChunk[chunk].replaceAll(uv, `(${uv} * vTilingScale)`));
    }
  };
}

export function refreshMeshTiling(mesh: THREE.Mesh): void {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  if (!materials.some(materialTiling)) return;
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const size = mesh.geometry.boundingBox!.getSize(new THREE.Vector3()).multiply(mesh.getWorldScale(new THREE.Vector3()));
  size.set(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z));
  for (const material of materials) setMaterialTilingSize(material, size);
}
