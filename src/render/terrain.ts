import * as THREE from 'three';
import { MATERIAL_PROXIES } from './materials';
import { proceduralTextures } from './materialTextures';

/**
 * V5 (issue #17): terrain proxy non-oklusif + bidang air.
 *
 * Heightfield HANYA dari data nyata bundle.terrainProxy.heights
 * (keputusan T11: tanpa heights tidak ada bidang palsu yang menutup
 * kamera). Warna per-vertex dari grid materials (tint preset V4);
 * sel 'Water' menjadi bidang air transparan terpisah di atas dasar
 * (bed) berwarna tanah, digabung satu geometri = 1 draw call.
 * Air: transparent + depthWrite=false + renderOrder di atas tanah,
 * jadi tidak pernah menutup kamera/quest secara oklusif; animasi
 * ringan (naik-turun kecil + offset tekstur) lewat update(t) yang
 * dipanggil ProxyRenderer tiap frame. Bentuk/siluet tanah persis
 * mengikuti heights; degradasi kualitas hanya cap segmen grid
 * raksasa (sampling stride) + tekstur prosedural lokal V4.
 */

export interface TerrainProxyData {
  cellSize: number;
  bounds: { min: number[]; max: number[] };
  heights?: number[][];
  materials?: string[][];
}

export interface TerrainWaterProps {
  /** Warna air (Terrain.WaterColor); default Roblox. */
  color?: THREE.Color | undefined;
  /** Terrain.WaterTransparency 0..1; default 0.3. */
  transparency?: number | undefined;
  /** Terrain.WaterWaveSize; amplitudo naik-turun bidang. */
  waveSize?: number | undefined;
  /** Terrain.WaterWaveSpeed; kecepatan animasi. */
  waveSpeed?: number | undefined;
}

export interface TerrainProxy {
  group: THREE.Group;
  ground: THREE.Mesh;
  water: THREE.Mesh | null;
  waterCells: number;
  /** Animasi air ringan; t = detik berlalu. No-op tanpa air. */
  update: (t: number) => void;
}

/** Cap segmen per sumbu: grid lebih rapat di-sample stride (kualitas turun, bentuk tetap). */
export const TERRAIN_MAX_SEGMENTS = 192;

const DEFAULT_GRASS = 0x5d9c46;
const WATER_BED = 0x77683f;
const ROCK_TINT = MATERIAL_PROXIES.Rock!.tint;

function materialTint(name: string | undefined): number {
  if (!name) return DEFAULT_GRASS;
  if (name === 'Water') return WATER_BED;
  return MATERIAL_PROXIES[name]?.tint ?? DEFAULT_GRASS;
}

export function buildTerrainProxy(
  data: TerrainProxyData,
  waterProps: TerrainWaterProps = {},
): TerrainProxy {
  const group = new THREE.Group();
  group.name = '__terrainProxy';
  const heights = data.heights!;
  let minX = -40, maxX = 40, minZ = -40, maxZ = 40, cell = 8;
  if (Array.isArray(data.bounds?.min) && Array.isArray(data.bounds?.max)) {
    minX = data.bounds.min[0] ?? minX; maxX = data.bounds.max[0] ?? maxX;
    minZ = data.bounds.min[2] ?? minZ; maxZ = data.bounds.max[2] ?? maxZ;
    if (typeof data.cellSize === 'number' && data.cellSize > 0) cell = data.cellSize;
  }
  const width = Math.max(maxX - minX, cell);
  const depth = Math.max(maxZ - minZ, cell);
  const rawSegX = Math.max(1, Math.round(width / cell));
  const rawSegZ = Math.max(1, Math.round(depth / cell));
  const segX = Math.min(rawSegX, TERRAIN_MAX_SEGMENTS);
  const segZ = Math.min(rawSegZ, TERRAIN_MAX_SEGMENTS);

  const heightAt = (gx: number, gz: number): number => {
    const h = heights[gz]?.[gx];
    return typeof h === 'number' && Number.isFinite(h) ? h : 0;
  };
  // Grid heights bisa lebih rapat dari segmen ter-cap: petakan vertex
  // ke indeks grid proporsional (stride sampling).
  const gridX = (i: number) => Math.round((i / segX) * rawSegX);
  const gridZ = (j: number) => Math.round((j / segZ) * rawSegZ);

  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const color = new THREE.Color();
  const rock = new THREE.Color(ROCK_TINT);
  for (let i = 0; i < pos.count; i++) {
    const gx = Math.min(rawSegX, Math.max(0, Math.round(((pos.getX(i) + width / 2) / width) * rawSegX)));
    const gz = Math.min(rawSegZ, Math.max(0, Math.round(((pos.getZ(i) + depth / 2) / depth) * rawSegZ)));
    const h = heightAt(gx, gz);
    pos.setY(i, h);
    color.setHex(materialTint(data.materials?.[gz]?.[gx]));
    // Lereng curam terbaca sebagai batu (variasi warna saja, bentuk
    // tetap): gradien > 0,7 stud/stud (~35 derajat).
    const slope = Math.max(
      Math.abs(heightAt(gx + 1, gz) - h), Math.abs(heightAt(gx - 1, gz) - h),
      Math.abs(heightAt(gx, gz + 1) - h), Math.abs(heightAt(gx, gz - 1) - h),
    ) / cell;
    if (slope > 0.7 && data.materials?.[gz]?.[gx] !== 'Water') {
      color.lerp(rock, Math.min(0.65, (slope - 0.7) / 1.5));
    }
    colors[i * 3] = color.r; colors[i * 3 + 1] = color.g; colors[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  // Tekstur rumput prosedural V4 diulang per sel; warna material
  // dikompensasi mean linear map supaya tint vertex tidak bergeser.
  const tex = proceduralTextures('grass', 0.35);
  const map = tex.map.clone();
  map.repeat.set(Math.max(1, segX / 2), Math.max(1, segZ / 2));
  map.needsUpdate = true;
  const bumpMap = tex.bumpMap.clone();
  bumpMap.repeat.copy(map.repeat);
  bumpMap.needsUpdate = true;
  const ground = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 1, metalness: 0,
      map, bumpMap, bumpScale: 0.6,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    }),
  );
  (ground.material as THREE.MeshStandardMaterial).color.setScalar(1 / tex.mapMeanLinear);
  ground.name = '__terrainGround';
  ground.position.set((minX + maxX) / 2, -0.05, (minZ + maxZ) / 2);
  ground.receiveShadow = true;
  ground.renderOrder = -1;
  group.add(ground);

  // --- Bidang air: quad per sel Water, satu geometri merged -------
  const waterQuads: number[] = [];
  const waterUvs: number[] = [];
  let waterCells = 0;
  const cellW = width / rawSegX;
  const cellD = depth / rawSegZ;
  for (let gz = 0; gz <= rawSegZ; gz++) {
    for (let gx = 0; gx <= rawSegX; gx++) {
      if (data.materials?.[gz]?.[gx] !== 'Water') continue;
      waterCells++;
      const cx = minX + gx * cellW;
      const cz = minZ + gz * cellD;
      const y = heightAt(gx, gz) + 0.08;
      const x0 = cx - cellW / 2, x1 = cx + cellW / 2;
      const z0 = cz - cellD / 2, z1 = cz + cellD / 2;
      // Dua segitiga menghadap atas (+Y).
      waterQuads.push(
        x0, y, z0, x0, y, z1, x1, y, z0,
        x1, y, z0, x0, y, z1, x1, y, z1,
      );
      waterUvs.push(gx, gz, gx, gz + 1, gx + 1, gz, gx + 1, gz, gx, gz + 1, gx + 1, gz + 1);
    }
  }

  let water: THREE.Mesh | null = null;
  let update = (_t: number) => {};
  if (waterCells > 0) {
    const wgeo = new THREE.BufferGeometry();
    wgeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(waterQuads), 3));
    wgeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(waterUvs), 2));
    wgeo.computeVertexNormals();
    const wtex = proceduralTextures('noise', 0.3);
    const wmap = wtex.map.clone();
    wmap.needsUpdate = true;
    const transparency = Math.min(0.95, Math.max(0, waterProps.transparency ?? 0.3));
    const baseOpacity = 1 - transparency;
    const wmat = new THREE.MeshStandardMaterial({
      color: (waterProps.color ?? new THREE.Color(0x0c5460)).clone()
        .multiplyScalar(1 / wtex.mapMeanLinear),
      map: wmap,
      transparent: true,
      opacity: baseOpacity,
      roughness: 0.15,
      metalness: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    water = new THREE.Mesh(wgeo, wmat);
    water.name = '__terrainWater';
    // Di atas tanah (renderOrder -1) tapi transparan tanpa depthWrite:
    // objek quest di bawah/di belakang air tetap terbaca.
    water.renderOrder = 2;
    water.receiveShadow = false;
    group.add(water);
    const waveSize = Math.min(0.5, Math.max(0, waterProps.waveSize ?? 0.15));
    const waveSpeed = Math.min(30, Math.max(0, waterProps.waveSpeed ?? 10));
    const mesh = water;
    update = (t: number) => {
      const phase = t * (0.4 + waveSpeed * 0.08);
      mesh.position.y = Math.sin(phase) * waveSize * 0.4;
      wmap.offset.set((t * 0.015) % 1, (t * 0.01) % 1);
      wmat.opacity = baseOpacity * (0.94 + 0.06 * Math.sin(phase * 0.7));
    };
  }

  return { group, ground, water, waterCells, update };
}
