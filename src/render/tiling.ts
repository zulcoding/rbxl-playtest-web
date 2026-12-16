import * as THREE from 'three';

export const MATERIAL_STUDS_PER_TILE: Record<string, number> = {
  Wood: 4, Grass: 6, Concrete: 8, Brick: 4, WoodPlanks: 6,
  LeafyGrass: 6, Marble: 8, Basalt: 6, Slate: 6, CrackedLava: 6, Limestone: 8,
  Granite: 6, Pebble: 4, Cobblestone: 4, Rock: 8, Sandstone: 8, CorrodedMetal: 4,
  DiamondPlate: 4, Foil: 4, Metal: 6, Sand: 6, Fabric: 2, Snow: 8, Mud: 6,
  Ground: 6, Asphalt: 8, Salt: 6, Ice: 6, Glacier: 8, Cardboard: 4, Carpet: 4,
  CeramicTiles: 4, ClayRoofTiles: 4, RoofShingles: 4, Leather: 4, Plaster: 8, Rubber: 4,
};

export type TilingMode = 'box' | 'planarXZ' | 'cylinder';
export const TILING_MODE = { box: 0, planarXZ: 1, cylinder: 2 } as const;
export function tilingModeForShape(shape: string): TilingMode {
  return shape === 'Wedge' || shape === 'CornerWedge' ? 'planarXZ' : shape === 'Cylinder' ? 'cylinder' : 'box';
}

type XYZ = { x: number; y: number; z: number };
export function tilingUvScale(size: XYZ, studsPerTile: number, normal: XYZ, mode: TilingMode): [number, number] {
  if (studsPerTile <= 0) return [1, 1];
  const x = Math.abs(size.x), y = Math.abs(size.y), z = Math.abs(size.z);
  const nx = Math.abs(normal.x), ny = Math.abs(normal.y), nz = Math.abs(normal.z);
  const [u, v] = mode === 'planarXZ' ? [x, z]
    : mode === 'cylinder' ? (nx > 0.9 ? [y, z] : [Math.PI * Math.min(y, z), x])
    : nx >= ny && nx >= nz ? [z, y] : ny >= nz ? [x, z] : [x, y];
  return [Math.max(1, u / studsPerTile), Math.max(1, v / studsPerTile)];
}

export const TILING_GLSL = `
vec2 roplayTilingScale(vec3 size, float spt, float mode, vec3 n) {
  if (spt <= 0.0) return vec2(1.0);
  size = abs(size);
  n = abs(n);
  vec2 dims;
  if (mode == 1.0) dims = size.xz;
  else if (mode == 2.0) dims = n.x > 0.9 ? size.yz : vec2(PI * min(size.y, size.z), size.x);
  else if (n.x >= n.y && n.x >= n.z) dims = size.zy;
  else if (n.y >= n.z) dims = size.xz;
  else dims = size.xy;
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
  material.customProgramCacheKey = () => 'roplay-tiling-v1';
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
        varying vec2 vTilingScale;
        ${TILING_GLSL}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vTilingScale = roplayTilingScale(tilingSize, tilingSpt, tilingMode, normal);`);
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
