import * as THREE from 'three';
import { TILING_FACE_ATTRIBUTE, TILING_GLSL } from './tiling';

/**
 * V12 (issue #45): batching draw call <=150, bentuk tetap.
 *
 * Sebelumnya grup InstancedMesh dipecah per sel XZ, ukuran wedge
 * persis, roughness/metalness, opacity persis, warna emissive, dan
 * tekstur pola — Desa 507 grup, TMII 310 grup. Sekarang satu grup
 * hanya dipecah oleh hal yang memang tidak bisa per-instance:
 * kind geometri, castShadow, dan kelas transparan/opaque (plus
 * kuadran median untuk frustum culling, maks 4 per grup dasar).
 * Semua parameter material lain naik jadi atribut per-instance:
 * roughness/metalness/opacity/emissiveIntensity, warna emissive,
 * dan layer pola prosedural di DataArrayTexture (atlas).
 *
 * Bentuk/siluet tidak berubah: geometri unit yang sama diskala
 * Size part seperti sebelumnya; wedge/corner/truss kini unit juga
 * (normal instancing Three r187 membagi komponen skala kuadrat
 * sebelum rotasi = inverse-transpose untuk rotasi+skala, jadi
 * normal lereng tetap benar tanpa geometri exact-Size).
 */

export interface BatchEntryMaterial {
  roughness: number;
  metalness: number;
  opacity: number;
  emissive: THREE.Color;
  emissiveIntensity: number;
  map: THREE.Texture | null;
  bumpMap: THREE.Texture | null;
  bumpScale: number;
  emissiveMap: THREE.Texture | null;
  tilingSize: THREE.Vector3;
  studsPerTile: number;
  tilingMode: number;
  /** Refleksi lingkungan per-instance (kaca 1,8; ADR-0043). */
  envMapIntensity: number;
}

const TILE = 128;

interface Atlas {
  texture: THREE.DataArrayTexture;
  layerByUuid: Map<string, number>;
}

function buildAtlas(textures: THREE.Texture[], srgb: boolean): Atlas {
  const unique = [...new Map(textures.map((t) => [t.uuid, t])).values()];
  const layers = Math.max(1, unique.length);
  const data = new Uint8Array(TILE * TILE * 4 * layers);
  const layerByUuid = new Map<string, number>();
  unique.forEach((tex, layer) => {
    layerByUuid.set(tex.uuid, layer);
    const src = (tex as THREE.DataTexture).image?.data as Uint8Array | undefined;
    if (src && src.length === TILE * TILE * 4) {
      data.set(src, layer * TILE * TILE * 4);
    } else {
      // Tekstur non-prosedural tak terduga: layer putih netral,
      // pola hilang tapi warna/bentuk utuh (tidak pernah terjadi
      // untuk tekstur V4 yang selalu 128x128).
      data.fill(255, layer * TILE * TILE * 4, (layer + 1) * TILE * TILE * 4);
    }
  });
  const texture = new THREE.DataArrayTexture(data, TILE, TILE, layers);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return { texture, layerByUuid };
}

function makeDummyTexture(): THREE.DataTexture {
  const texture = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255]), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

export interface BatchMaterialSet {
  material: THREE.MeshStandardMaterial;
  /** Atribut per-instance untuk diisi per slot. */
  attributes: {
    params: THREE.InstancedBufferAttribute;
    emissive: THREE.InstancedBufferAttribute;
    pattern: THREE.InstancedBufferAttribute;
    tiling: THREE.InstancedBufferAttribute;
    env: THREE.InstancedBufferAttribute;
  };
  layerOf: (tex: THREE.Texture | null, kind: 'color' | 'bump') => number;
}

/**
 * Material grup batch + atlas bersama untuk semua entri scene.
 * Dummy map/bumpMap/emissiveMap hanya memicu define/uv varying
 * Three; sampling aslinya diganti shader atlas per-instance.
 */
export interface BatchContext {
  material: (transparent: boolean, count: number, vertexColors?: boolean) => BatchMaterialSet;
  /** Tekstur milik konteks scene ini (atlas + dummy), untuk dispose. */
  textures: readonly THREE.Texture[];
  /** Lepas atlas/dummy tepat sekali; aman dipanggil ulang. */
  dispose: () => void;
}

/** Atlas dibangun sekali per scene, dipakai semua grup batch. */
export function createBatchContext(
  allEntries: readonly BatchEntryMaterial[],
): BatchContext {
  const colorTextures: THREE.Texture[] = [];
  const bumpTextures: THREE.Texture[] = [];
  for (const e of allEntries) {
    if (e.map) colorTextures.push(e.map);
    if (e.emissiveMap) colorTextures.push(e.emissiveMap);
    if (e.bumpMap) bumpTextures.push(e.bumpMap);
  }
  const colorAtlas = buildAtlas(colorTextures, true);
  const bumpAtlas = buildAtlas(bumpTextures, false);
  const dummyTexture = makeDummyTexture();
  const textures = [colorAtlas.texture, bumpAtlas.texture, dummyTexture];
  let disposed = false;
  return {
    material: (transparent, count, vertexColors = false) =>
      createBatchMaterial(colorAtlas, bumpAtlas, dummyTexture, transparent, count, vertexColors),
    textures,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const texture of textures) texture.dispose();
    },
  };
}

function createBatchMaterial(
  colorAtlas: Atlas,
  bumpAtlas: Atlas,
  dummyTexture: THREE.Texture,
  transparent: boolean,
  count: number,
  vertexColors = false,
): BatchMaterialSet {

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1,
    metalness: 0,
    transparent,
    opacity: 1,
    depthWrite: !transparent,
    map: dummyTexture,
    bumpMap: dummyTexture,
    emissiveMap: dummyTexture,
    emissive: 0xffffff,
    emissiveIntensity: 1,
    // Mesh transparan tergabung (fix loop 2): warna per-vertex,
    // bukan instanceColor; atribut batch tetap per-vertex.
    vertexColors,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.batchColorAtlas = { value: colorAtlas.texture };
    shader.uniforms.batchBumpAtlas = { value: bumpAtlas.texture };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 instanceBatchParams;
        attribute vec4 instanceBatchEmissive;
        attribute vec4 instanceBatchPattern;
        ${vertexColors ? 'attribute vec2 batchTilingScale;' : `attribute vec4 instanceBatchTiling; attribute float ${TILING_FACE_ATTRIBUTE}; ${TILING_GLSL}`}
        varying vec2 vTilingScale;
        varying vec4 vBatchParams;
        varying vec4 vBatchEmissive;
        varying vec4 vBatchPattern;
        attribute float instanceBatchEnv;
        varying float vBatchEnv;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vBatchParams = instanceBatchParams;
        vBatchEmissive = instanceBatchEmissive;
        vBatchPattern = instanceBatchPattern;
        vBatchEnv = instanceBatchEnv;
        ${vertexColors ? 'vTilingScale = batchTilingScale;' : `
          float tilingMode = floor(instanceBatchTiling.w / 100.0);
          vTilingScale = roplayTilingScale(instanceBatchTiling.xyz, instanceBatchTiling.w - 100.0 * tilingMode, tilingMode, normal, ${TILING_FACE_ATTRIBUTE});`}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vTilingScale;
        uniform sampler2DArray batchColorAtlas;
        uniform sampler2DArray batchBumpAtlas;
        varying vec4 vBatchParams;
        varying vec4 vBatchEmissive;
        varying vec4 vBatchPattern;
        varying float vBatchEnv;`)
      .replace('#include <map_fragment>', `
        if (vBatchPattern.x >= 0.0) {
          diffuseColor.rgb *= texture(batchColorAtlas,
            vec3(vMapUv * vBatchPattern.z * vTilingScale, vBatchPattern.x)).rgb;
        }
        diffuseColor.a *= vBatchParams.z;`)
      .replace('#include <roughnessmap_fragment>',
        'float roughnessFactor = vBatchParams.x;')
      .replace('#include <metalnessmap_fragment>',
        'float metalnessFactor = vBatchParams.y;')
      .replace('#include <normal_fragment_maps>', `
        if (vBatchPattern.y >= 0.0) {
          vec2 batchUv = vBumpMapUv * vBatchPattern.z * vTilingScale;
          float batchH = texture(batchBumpAtlas,
            vec3(batchUv, vBatchPattern.y)).x;
          vec2 batchDxy = vec2(dFdx(batchH), dFdy(batchH))
            * vBatchPattern.w;
          normal = perturbNormalArb(-vViewPosition, normal,
            batchDxy, faceDirection);
        }`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
          radiance *= vBatchEnv;
        #endif
        #if defined( USE_ENVMAP ) && defined( RE_IndirectDiffuse )
          iblIrradiance *= mix( 1.0, vBatchEnv, 0.5 );
        #endif`)
      .replace('#include <emissivemap_fragment>', `
        totalEmissiveRadiance = vBatchEmissive.rgb * vBatchParams.w;
        if (vBatchEmissive.a >= 0.0) {
          totalEmissiveRadiance *= texture(batchColorAtlas,
            vec3(vEmissiveMapUv * vBatchPattern.z * vTilingScale,
              vBatchEmissive.a)).rgb;
        }`);
  };
  material.customProgramCacheKey = () =>
    vertexColors ? 'roplay-batch-v12-merged-env' : 'roplay-batch-v12-tiling3-env';

  return {
    material,
    attributes: {
      params: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4),
      emissive: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4),
      pattern: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4),
      tiling: new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4),
      env: new THREE.InstancedBufferAttribute(new Float32Array(count), 1),
    },
    layerOf: (tex, kind) => {
      if (!tex) return -1;
      const atlas = kind === 'color' ? colorAtlas : bumpAtlas;
      return atlas.layerByUuid.get(tex.uuid) ?? -1;
    },
  };
}

/** Tulis parameter material satu slot batch. */
export function writeBatchSlot(
  set: BatchMaterialSet,
  index: number,
  entry: BatchEntryMaterial,
): void {
  const { x, y, z } = entry.tilingSize;
  set.attributes.tiling.setXYZW(index, x, y, z, entry.studsPerTile + 100 * entry.tilingMode);
  const repeat = entry.map?.repeat.x ?? entry.bumpMap?.repeat.x ?? 1;
  set.attributes.params.setXYZW(
    index, entry.roughness, entry.metalness, entry.opacity,
    entry.emissiveIntensity);
  set.attributes.emissive.setXYZW(
    index, entry.emissive.r, entry.emissive.g, entry.emissive.b,
    set.layerOf(entry.emissiveMap, 'color'));
  set.attributes.env.setX(index, entry.envMapIntensity);
  set.attributes.pattern.setXYZW(
    index, set.layerOf(entry.map, 'color'),
    set.layerOf(entry.bumpMap, 'bump'), repeat, entry.bumpScale);
}
