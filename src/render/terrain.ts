import * as THREE from 'three';
import {
  TERRAIN_MAX_SEGMENTS, terrainGridSampling,
} from '../bundle/terrainGrid';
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
  /** Permukaan air per kolom Water (ADR-0047); heights kolom itu
   *  adalah dasar (bed). Absen = quad air di heights (bundle lama). */
  waterHeights?: number[][];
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
  /** Batas sumbu tekstur GPU (renderer.capabilities.maxTextureSize). */
  maxTextureSize?: number | undefined;
}

export interface TerrainProxy {
  group: THREE.Group;
  ground: THREE.Mesh;
  water: THREE.Mesh | null;
  waterCells: number;
  /** Animasi air ringan; t = detik berlalu. No-op tanpa air. */
  update: (t: number) => void;
}

/** Cap segmen per sumbu (definisi bersama collision di
 *  src/bundle/terrainGrid.ts): 256 menutupi grid maksimum
 *  exporter; grid lebih rapat di-sample indeks yang sama
 *  persis untuk mesh + collision (fix Dot PR#77 P2). */
export { TERRAIN_MAX_SEGMENTS };

/** Cap quad air: run Water digabung persis; sisa lewat cap di-mask per sel. */
export const TERRAIN_WATER_MAX_QUADS = 8192;

/** Cap texel alphaMap air: mask bbox raksasa di-downsample sebelum alokasi. */
export const TERRAIN_WATER_MAX_MASK_TEXELS = 1_048_576;

/**
 * Cap sumbu alphaMap air: cap texel saja mengizinkan mask 32769x1
 * melewati maxTextureSize GPU. Renderer meneruskan capabilities
 * aslinya; tanpa itu cap ini yang berlaku (Dot PR#32 loop4).
 */
export const TERRAIN_WATER_MAX_MASK_AXIS = 8192;

/** Opacity air maksimum: non-oklusif walau WaterTransparency=0 (ADR-0018). */
export const TERRAIN_WATER_MAX_OPACITY = 0.85;

const DEFAULT_GRASS = 0x5d9c46;
const WATER_BED = 0x77683f;
const ROCK_TINT = MATERIAL_PROXIES.Rock!.tint;

function materialTint(name: string | undefined): number {
  if (!name) return DEFAULT_GRASS;
  if (name === 'Water') return WATER_BED;
  // Kolom kosong di dalam bbox terrain (ADR-0047): dasar gelap,
  // bukan rumput palsu yang terbaca sebagai daratan.
  if (name === 'Air') return WATER_BED;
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
  // Sampling bersama collision (terrainGrid.ts): vertex mesh
  // dan heightfield collision membaca subgrid yang sama.
  const sampling = terrainGridSampling(minX, maxX, minZ, maxZ, cell);
  const { width, depth, rawSegX, rawSegZ, segX, segZ } = sampling;

  // Fallback 0 murni visual (bidang mesh kontinu di sel
  // heights hilang/ragged); ia bukan support collision —
  // mask support terpisah di terrainFromBundle (Dot PR#77
  // loop2): sampel hilang tanpa support walau tergambar 0.
  const heightAt = (gx: number, gz: number): number => {
    const h = heights[gz]?.[gx];
    return typeof h === 'number' && Number.isFinite(h) ? h : 0;
  };
  // Permukaan air (ADR-0047): waterHeights bila ada dan tidak di
  // bawah dasar; bundle lama tanpa waterHeights memakai heights
  // (semantik V5: quad air tepat di atas dasar).
  const waterHeightAt = (gx: number, gz: number): number => {
    const bed = heightAt(gx, gz);
    const w = data.waterHeights?.[gz]?.[gx];
    return typeof w === 'number' && Number.isFinite(w) ? Math.max(w, bed) : bed;
  };

  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const color = new THREE.Color();
  const rock = new THREE.Color(ROCK_TINT);
  for (let i = 0; i < pos.count; i++) {
    // Ordinal vertex -> indeks grid ter-sample bersama collision.
    const ix = Math.min(segX, Math.max(0, Math.round(((pos.getX(i) + width / 2) / width) * segX)));
    const iz = Math.min(segZ, Math.max(0, Math.round(((pos.getZ(i) + depth / 2) / depth) * segZ)));
    const gx = sampling.indicesX[ix]!;
    const gz = sampling.indicesZ[iz]!;
    const h = heightAt(gx, gz);
    pos.setY(i, h);
    color.setHex(materialTint(data.materials?.[gz]?.[gx]));
    // Lereng curam terbaca sebagai batu (variasi warna saja, bentuk
    // tetap): gradien > 0,7 stud/stud (~35 derajat). Tetangga di
    // luar grid heights diabaikan — dulu terbaca tinggi 0 sehingga
    // tepi dataran tinggi rata jadi batu palsu (Dot PR#32).
    let slope = 0;
    for (const [nx, nz] of [[gx + 1, gz], [gx - 1, gz], [gx, gz + 1], [gx, gz - 1]] as const) {
      const nh = heights[nz]?.[nx];
      if (typeof nh === 'number' && Number.isFinite(nh)) {
        slope = Math.max(slope, Math.abs(nh - h) / cell);
      }
    }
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
  // Pemindaian dibatasi dimensi materials yang tervalidasi (Dot
  // PR#32): tanpa materials tidak dipindai sama sekali. Semua
  // lintasan berjalan per baris sepanjang baris itu sendiri, bukan
  // baris-terlebar x jumlah-baris: grid tak beraturan (satu baris
  // sangat lebar + banyak baris kosong) biayanya sebanding sel
  // nyata, bukan luas persegi panjang pembungkusnya (Dot loop3).
  // Di bawah cap quad persis per sel. Melebihi cap: gabung run
  // Water bersebelahan SETINGGI menjadi persegi panjang persis —
  // run diputus setiap tinggi berubah dan hanya rentang setinggi
  // yang digabung antar-baris, jadi air bertingkat tidak dirata-rata
  // jadi satu bidang melayang/terkubur (Dot loop3: 130x130 penuh
  // Water, 65 baris tinggi 0 sisanya 10, cukup 2 quad). Blok
  // stepxstep lama menutupi daratan di sela air (Dot loop2).
  // Pembuatan rect berhenti begitu jumlahnya lewat cap (jumlah
  // rect hanya bertambah, tidak pernah menyusut). Bila persegi
  // panjang persis pun lewat cap (mis. checkerboard), quad blok
  // stepxstep di-mask alphaMap per sel (uv1) sehingga fragmen
  // daratan alpha 0; mask di-crop ke bbox sel Water dan texelnya
  // di-cap sebelum alokasi (grid raksasa renggang tidak mengalokasi
  // mask sebesar bbox-nya; di atas cap mask di-downsample, any-
  // Water per texel — degradasi kualitas, air tidak hilang).
  const waveSize = Math.min(0.5, Math.max(0, waterProps.waveSize ?? 0.15));
  const waveAmp = waveSize * 0.4;
  const waterQuads: number[] = [];
  const waterUvs: number[] = [];
  const waterMaskUvs: number[] = [];
  let waterCells = 0;
  let waterMask: THREE.DataTexture | null = null;
  const cellW = width / rawSegX;
  const cellD = depth / rawSegZ;
  const materials = Array.isArray(data.materials) ? data.materials : null;
  if (materials) {
    const scanRows = Math.min(rawSegZ + 1, materials.length);
    const rowLen = (gz: number): number => {
      const row = materials[gz];
      return Array.isArray(row) ? Math.min(rawSegX + 1, row.length) : 0;
    };
    const isWater = (gx: number, gz: number): boolean => materials[gz]?.[gx] === 'Water';
    // Lintasan hitung + bbox sel Water, per baris sepanjang barisnya.
    let bboxMinX = Infinity, bboxMaxX = -Infinity, bboxMinZ = Infinity, bboxMaxZ = -Infinity;
    for (let gz = 0; gz < scanRows; gz++) {
      const len = rowLen(gz);
      for (let gx = 0; gx < len; gx++) {
        if (!isWater(gx, gz)) continue;
        waterCells++;
        if (gx < bboxMinX) bboxMinX = gx;
        if (gx > bboxMaxX) bboxMaxX = gx;
        if (gz < bboxMinZ) bboxMinZ = gz;
        if (gz > bboxMaxZ) bboxMaxZ = gz;
      }
    }
    const bboxW = waterCells > 0 ? bboxMaxX - bboxMinX + 1 : 0;
    const bboxH = waterCells > 0 ? bboxMaxZ - bboxMinZ + 1 : 0;
    // Span UV mask dalam sel: tekstur downsample menjangkau
    // maskW*maskStep sel, bukan bboxW — membagi bboxW menggeser
    // sampel di tepi grid ganjil (bbox 1025, maskStep 2: pusat sel
    // 1023 membaca texel 512, bukan 511; Dot loop4). Di-set jalur
    // mask sebelum quad blok di-emit; jalur lain tak memakai uv1.
    let maskSpanW = bboxW;
    let maskSpanH = bboxH;
    // Quad dasar diangkat setinggi amplitudo gelombang: titik
    // terendah animasi tetap 0,08 di atas dasar, tidak pernah
    // tenggelam di bawah tanah datar (Dot PR#32).
    const emitQuad = (gx0: number, gz0: number, gx1: number, gz1: number, y: number) => {
      const x0 = minX + gx0 * cellW - cellW / 2, x1 = minX + gx1 * cellW + cellW / 2;
      const z0 = minZ + gz0 * cellD - cellD / 2, z1 = minZ + gz1 * cellD + cellD / 2;
      // Dua segitiga menghadap atas (+Y).
      waterQuads.push(
        x0, y, z0, x0, y, z1, x1, y, z0,
        x1, y, z0, x0, y, z1, x1, y, z1,
      );
      waterUvs.push(gx0, gz0, gx0, gz1 + 1, gx1 + 1, gz0, gx1 + 1, gz0, gx0, gz1 + 1, gx1 + 1, gz1 + 1);
      const u0 = (gx0 - bboxMinX) / maskSpanW, u1 = (gx1 + 1 - bboxMinX) / maskSpanW;
      const v0 = (gz0 - bboxMinZ) / maskSpanH, v1 = (gz1 + 1 - bboxMinZ) / maskSpanH;
      waterMaskUvs.push(u0, v0, u0, v1, u1, v0, u1, v0, u0, v1, u1, v1);
    };
    if (waterCells > 0 && waterCells <= TERRAIN_WATER_MAX_QUADS) {
      for (let gz = 0; gz < scanRows; gz++) {
        const len = rowLen(gz);
        for (let gx = 0; gx < len; gx++) {
          if (isWater(gx, gz)) emitQuad(gx, gz, gx, gz, waterHeightAt(gx, gz) + 0.08 + waveAmp);
        }
      }
    } else if (waterCells > TERRAIN_WATER_MAX_QUADS) {
      // Run horizontal per baris, diputus saat tinggi berubah;
      // gabung ke baris sebelumnya hanya bila rentang x + tinggi
      // sama persis. Berhenti begitu rect lewat cap -> jalur mask.
      interface Rect { gx0: number; gx1: number; gz0: number; gz1: number; y: number }
      const rects: Rect[] = [];
      let prevRow = new Map<string, Rect>();
      let overCap = false;
      for (let gz = 0; gz < scanRows && !overCap; gz++) {
        const len = rowLen(gz);
        const row = new Map<string, Rect>();
        let gx = 0;
        while (gx < len && !overCap) {
          if (!isWater(gx, gz)) { gx++; continue; }
          const gx0 = gx;
          const y = waterHeightAt(gx, gz);
          while (gx < len && isWater(gx, gz) && waterHeightAt(gx, gz) === y) gx++;
          const gx1 = gx - 1;
          const key = `${gx0}:${gx1}:${y}`;
          const extend = prevRow.get(key);
          if (extend) {
            extend.gz1 = gz;
            row.set(key, extend);
          } else {
            const rect: Rect = { gx0, gx1, gz0: gz, gz1: gz, y };
            rects.push(rect);
            row.set(key, rect);
            if (rects.length > TERRAIN_WATER_MAX_QUADS) overCap = true;
          }
        }
        prevRow = row;
      }
      if (!overCap) {
        for (const r of rects) emitQuad(r.gx0, r.gz0, r.gx1, r.gz1, r.y + 0.08 + waveAmp);
      } else {
        // Mask per sel ter-crop bbox Water, texel di-cap sebelum
        // alokasi: quad blok boleh menimpa daratan secara geometri,
        // tapi alphaMap memotong fragmen bukan-Water. alphaMap
        // three membaca kanal hijau: RGBA, hijau = mask.
        const axisCap = Math.max(1, Math.min(
          TERRAIN_WATER_MAX_MASK_AXIS,
          Math.floor(waterProps.maxTextureSize ?? TERRAIN_WATER_MAX_MASK_AXIS),
        ));
        let maskStep = Math.max(
          1,
          Math.ceil(Math.sqrt((bboxW * bboxH) / TERRAIN_WATER_MAX_MASK_TEXELS)),
          Math.ceil(bboxW / axisCap),
          Math.ceil(bboxH / axisCap),
        );
        while (Math.ceil(bboxW / maskStep) * Math.ceil(bboxH / maskStep) > TERRAIN_WATER_MAX_MASK_TEXELS) maskStep++;
        const maskW = Math.ceil(bboxW / maskStep);
        const maskH = Math.ceil(bboxH / maskStep);
        maskSpanW = maskW * maskStep;
        maskSpanH = maskH * maskStep;
        const maskData = new Uint8Array(maskW * maskH * 4);
        for (let gz = bboxMinZ; gz <= bboxMaxZ; gz++) {
          const len = rowLen(gz);
          const mz = Math.floor((gz - bboxMinZ) / maskStep);
          for (let gx = bboxMinX; gx < len && gx <= bboxMaxX; gx++) {
            if (isWater(gx, gz)) {
              maskData[(mz * maskW + Math.floor((gx - bboxMinX) / maskStep)) * 4 + 1] = 255;
            }
          }
        }
        waterMask = new THREE.DataTexture(maskData, maskW, maskH, THREE.RGBAFormat);
        waterMask.magFilter = THREE.NearestFilter;
        waterMask.minFilter = THREE.NearestFilter;
        waterMask.generateMipmaps = false;
        waterMask.channel = 1;
        waterMask.needsUpdate = true;
        let step = Math.max(1, Math.ceil(Math.sqrt(waterCells / TERRAIN_WATER_MAX_QUADS)));
        while (Math.ceil(bboxW / step) * Math.ceil(bboxH / step) > TERRAIN_WATER_MAX_QUADS) step++;
        const blockCols = Math.ceil(bboxW / step);
        const blocks = new Map<number, { maxY: number }>();
        for (let gz = bboxMinZ; gz <= bboxMaxZ; gz++) {
          const len = rowLen(gz);
          for (let gx = bboxMinX; gx < len && gx <= bboxMaxX; gx++) {
            if (!isWater(gx, gz)) continue;
            const key = Math.floor((gz - bboxMinZ) / step) * blockCols + Math.floor((gx - bboxMinX) / step);
            const y = waterHeightAt(gx, gz);
            const block = blocks.get(key);
            // Tinggi blok = sel tertinggi: quad tidak pernah
            // terkubur di bawah dasar tertinggi bloknya (rata-rata
            // lama menenggelamkan separuh bertingkat); di atas sel
            // rendah ia melayang, tetap terlihat transparan.
            if (block) { if (y > block.maxY) block.maxY = y; }
            else blocks.set(key, { maxY: y });
          }
        }
        for (const [key, block] of blocks) {
          const bx = bboxMinX + (key % blockCols) * step;
          const bz = bboxMinZ + Math.floor(key / blockCols) * step;
          emitQuad(
            bx, bz,
            Math.min(bx + step - 1, bboxMaxX),
            Math.min(bz + step - 1, bboxMaxZ),
            block.maxY + 0.08 + waveAmp,
          );
        }
      }
    }
  }

  let water: THREE.Mesh | null = null;
  let update = (_t: number) => {};
  if (waterCells > 0) {
    const wgeo = new THREE.BufferGeometry();
    wgeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(waterQuads), 3));
    wgeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(waterUvs), 2));
    if (waterMask) {
      wgeo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(waterMaskUvs), 2));
    }
    wgeo.computeVertexNormals();
    const wtex = proceduralTextures('noise', 0.3);
    const wmap = wtex.map.clone();
    wmap.needsUpdate = true;
    const transparency = Math.min(0.95, Math.max(0, waterProps.transparency ?? 0.3));
    // Cap opacity maksimum (Dot PR#32): WaterTransparency=0 tidak
    // boleh membuat air opak menutupi objek di belakangnya;
    // osilasi update() tidak pernah melewati baseOpacity.
    const baseOpacity = Math.min(TERRAIN_WATER_MAX_OPACITY, 1 - transparency);
    const wmat = new THREE.MeshStandardMaterial({
      color: (waterProps.color ?? new THREE.Color(0x0c5460)).clone()
        .multiplyScalar(1 / wtex.mapMeanLinear),
      map: wmap,
      // Hanya jalur blok ter-mask: alphaMap (kanal uv1) memotong
      // fragmen daratan di dalam quad blok (Dot PR#32 loop2).
      ...(waterMask ? { alphaMap: waterMask } : {}),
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
    const waveSpeed = Math.min(30, Math.max(0, waterProps.waveSpeed ?? 10));
    const mesh = water;
    update = (t: number) => {
      const phase = t * (0.4 + waveSpeed * 0.08);
      mesh.position.y = Math.sin(phase) * waveAmp;
      wmap.offset.set((t * 0.015) % 1, (t * 0.01) % 1);
      wmat.opacity = baseOpacity * (0.94 + 0.06 * Math.sin(phase * 0.7));
    };
  }

  return { group, ground, water, waterCells, update };
}
