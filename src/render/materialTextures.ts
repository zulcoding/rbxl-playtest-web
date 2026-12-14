import * as THREE from 'three';

/**
 * V4 (issue #16): tekstur prosedural lokal per keluarga material.
 *
 * Bukan aset cloud dan bukan PBR fidelity: pola grayscale kecil
 * (128x128) digenerate deterministik dari seed tetap, di-cache per
 * (pattern, strength), lalu dipakai sebagai `map` + `bumpMap` di atas
 * tint/roughness/metalness preset. Luminance pola dinormalisasi ke
 * rata-rata byte sRGB ~1,0, dan `mapMeanLinear` mencatat rata-rata
 * sesudah decode ke linear supaya materials.ts bisa mengompensasi
 * warna dasar (dibagi mean linear) — rata-rata warna instance
 * (Color3/BrickColor x tint) tidak bergeser, pola hanya menambah
 * variasi lokal supaya Wood/Brick/Grass/dll terbaca beda dari
 * screenshot agent.
 *
 * DataTexture (bukan canvas) supaya jalur yang sama jalan di browser
 * dan di unit test Node, dan hasilnya bit-identik antar-run.
 * Semua pola tileable (noise periodik, frekuensi integer) karena
 * wrapping-nya RepeatWrapping; UV geometri proxy 0..1 per muka,
 * jadi skala pola mengikuti ukuran part (proxy, dicatat di ADR-0017).
 */

export type MaterialPattern =
  | 'none'
  | 'noise'
  | 'speckle'
  | 'grain'
  | 'planks'
  | 'brick'
  | 'cells'
  | 'veins'
  | 'weave'
  | 'tiles'
  | 'shingles'
  | 'brushed'
  | 'diamond'
  | 'cracks'
  | 'grass';

export interface ProceduralTextures {
  map: THREE.DataTexture;
  bumpMap: THREE.DataTexture;
  /**
   * Rata-rata luminance map sesudah decode sRGB -> linear (ruang
   * kerja renderer). Selalu < 1 untuk pola berkontras: normalisasi
   * byte sRGB ke mean ~1 tidak membuat mean linear 1, karena
   * distribusi lebar dan highlight ter-clamp di 255. Warna dasar
   * material dibagi nilai ini supaya rata-rata diffuse x map
   * kembali ke warna dasar (Dot PR#31 P2: ClayRoofTiles 0,922,
   * Brick 0,929 — tanpa kompensasi diffuse turun 7-8%).
   */
  mapMeanLinear: number;
}

/** Decode sRGB (EOTF) satu kanal 0..1 ke linear. */
export function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const SIZE = 128;

/** Repeat per pola: pola struktural (brick/tiles) lebih rapat. */
const PATTERN_REPEAT: Record<Exclude<MaterialPattern, 'none'>, number> = {
  noise: 2,
  speckle: 3,
  grain: 1,
  planks: 1,
  brick: 2,
  cells: 2,
  veins: 1,
  weave: 4,
  tiles: 2,
  shingles: 2,
  brushed: 2,
  diamond: 3,
  cracks: 1,
  grass: 3,
};

const cache = new Map<string, ProceduralTextures>();
const emissiveCache = new Map<string, THREE.DataTexture>();

/** Jumlah entri cache tekstur (untuk tes/diagnostik). */
export function textureCacheSize(): number {
  return cache.size + emissiveCache.size;
}

/** Kosongkan cache (tes saja; tekstur lama tidak di-dispose di sini). */
export function clearTextureCache(): void {
  cache.clear();
  emissiveCache.clear();
}

// --- PRNG + noise periodik deterministik -----------------------------

function hash2(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Value noise tileable: lattice `period` sel per sumbu, wrap penuh. */
function valueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const wrap = (i: number) => ((i % period) + period) % period;
  const a = hash2(wrap(ix), wrap(iy), seed);
  const b = hash2(wrap(ix + 1), wrap(iy), seed);
  const c = hash2(wrap(ix), wrap(iy + 1), seed);
  const d = hash2(wrap(ix + 1), wrap(iy + 1), seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbm(u: number, v: number, seed: number): number {
  return (
    valueNoise(u, v, 4, seed) * 0.5 +
    valueNoise(u, v, 8, seed + 7) * 0.3 +
    valueNoise(u, v, 16, seed + 13) * 0.2
  );
}

const fract = (x: number) => x - Math.floor(x);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Jarak voronoi tileable (F1, F2) dalam satuan uv untuk grid
 * `cells` x `cells` dengan titik fitur ter-jitter dari hash.
 */
function voronoi(u: number, v: number, cells: number, seed: number): [number, number] {
  const cx = Math.floor(u * cells);
  const cy = Math.floor(v * cells);
  let f1 = Infinity;
  let f2 = Infinity;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cellX = cx + dx;
      const cellY = cy + dy;
      const wrapX = ((cellX % cells) + cells) % cells;
      const wrapY = ((cellY % cells) + cells) % cells;
      const px = (cellX + 0.15 + hash2(wrapX, wrapY, seed) * 0.7) / cells;
      const py = (cellY + 0.15 + hash2(wrapX, wrapY, seed + 31) * 0.7) / cells;
      const d = Math.hypot(u - px, v - py);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
    }
  }
  return [f1, f2];
}

/** Luminance pola 0..1 (1 = terang) di titik uv. */
function patternLuminance(pattern: Exclude<MaterialPattern, 'none'>, u: number, v: number): number {
  switch (pattern) {
    case 'noise':
      return 0.55 + fbm(u, v, 101) * 0.45;
    case 'speckle': {
      const grain = hash2(Math.floor(u * SIZE), Math.floor(v * SIZE), 202);
      return 0.5 + fbm(u, v, 203) * 0.3 + grain * 0.35;
    }
    case 'grain': {
      // Serat kayu: pita vertikal ter-warp noise.
      const warp = fbm(u, v, 303) * 1.6;
      const band = fract(u * 5 + warp);
      const ring = 1 - Math.abs(band * 2 - 1);
      return 0.42 + ring * 0.48 + valueNoise(u, v, 32, 304) * 0.14;
    }
    case 'planks': {
      const rows = 4;
      const row = Math.floor(v * rows);
      const rowFrac = fract(v * rows);
      const seam = rowFrac < 0.045 ? 0.35 : 1;
      const jointU = fract(u + (row % 2) * 0.5);
      const joint = jointU < 0.012 ? 0.45 : 1;
      const grainBand = 1 - Math.abs(fract(u * 7 + fbm(u, v, 401) * 1.2) * 2 - 1);
      const rowShade = 0.9 + hash2(row, 0, 402) * 0.18;
      return seam * joint * rowShade * (0.72 + grainBand * 0.26);
    }
    case 'brick': {
      const rows = 6;
      const row = Math.floor(v * rows);
      const rowFrac = fract(v * rows);
      const offset = (row % 2) * 0.5;
      const colFrac = fract(u * 3 + offset);
      const mortar = rowFrac < 0.09 || colFrac < 0.035 ? 0.42 : 1;
      const brickShade = 0.86 + hash2(Math.floor(u * 3 + offset) % 3, row, 501) * 0.22;
      return mortar * brickShade * (0.82 + fbm(u, v, 502) * 0.24);
    }
    case 'cells': {
      // Cobblestone/pebble: batu membulat, celah gelap di tepi sel.
      const [f1, f2] = voronoi(u, v, 5, 601);
      const edge = clamp01((f2 - f1) * 14);
      return 0.45 + edge * 0.5 + fbm(u, v, 602) * 0.14;
    }
    case 'veins': {
      const vein = Math.abs(Math.sin((u + v) * Math.PI * 3 + fbm(u, v, 701) * 9));
      const line = clamp01(vein * 3.2);
      return 0.58 + line * 0.42;
    }
    case 'weave': {
      const warp = Math.sin(u * Math.PI * 2 * 16);
      const weft = Math.sin(v * Math.PI * 2 * 16);
      return 0.78 + (warp * weft) * 0.16 + fbm(u, v, 801) * 0.1;
    }
    case 'tiles': {
      const n = 4;
      const fx = fract(u * n);
      const fy = fract(v * n);
      const grout = fx < 0.05 || fy < 0.05 ? 0.5 : 1;
      const shade = 0.93 + hash2(Math.floor(u * n), Math.floor(v * n), 901) * 0.12;
      return grout * shade * (0.94 + fbm(u, v, 902) * 0.1);
    }
    case 'shingles': {
      const rows = 5;
      const row = Math.floor(v * rows);
      const rowFrac = fract(v * rows);
      const colFrac = fract(u * 4 + (row % 2) * 0.5);
      const seam = colFrac < 0.03 ? 0.5 : 1;
      const lip = rowFrac > 0.88 ? 0.45 : 1;
      // Gradasi per baris: atas terang, bawah (bibir) gelap.
      return seam * lip * (1.02 - rowFrac * 0.34) * (0.88 + fbm(u, v, 1001) * 0.18);
    }
    case 'brushed': {
      // Goresan horizontal halus (metal/foil): noise teregang sumbu u.
      const streak = valueNoise(u * 0.25, v, 64, 1101);
      return 0.82 + streak * 0.2;
    }
    case 'diamond': {
      // Diamond plate: titik timbul diagonal.
      const gx = fract((u + v) * 6) - 0.5;
      const gy = fract((u - v) * 6) - 0.5;
      const dot = clamp01(1 - Math.hypot(gx, gy) * 3.4);
      return 0.72 + dot * 0.34;
    }
    case 'cracks': {
      const [f1, f2] = voronoi(u, v, 4, 1201);
      const line = clamp01((f2 - f1) * 22);
      return 0.4 + line * 0.55 + fbm(u, v, 1202) * 0.12;
    }
    case 'grass': {
      // Bilah rumput: streak vertikal per kolom + noise dasar.
      const blade = hash2(Math.floor(u * 96), Math.floor(v * 6), 1301);
      return 0.58 + blade * 0.3 + fbm(u, v, 1302) * 0.22;
    }
  }
}

function makeTexture(data: Uint8Array, repeat: number, srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  // Cache global lintas scene/reload: disposeScene tidak boleh
  // melepas tekstur ini, pemiliknya cache modul ini.
  tex.userData.roplaySharedTexture = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Tekstur map+bump untuk pola+strength, dari cache. `strength`
 * 0..1 mengontrol kontras pola; luminance map dinormalisasi supaya
 * rata-rata byte sRGB-nya ~1,0 dan `mapMeanLinear` dihitung dari
 * byte final untuk kompensasi warna dasar di materials.ts. Bump
 * memakai luminance mentah (linear, tanpa colorspace).
 */
export function proceduralTextures(
  pattern: Exclude<MaterialPattern, 'none'>,
  strength: number,
): ProceduralTextures {
  const key = `${pattern}:${strength}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const lum = new Float32Array(SIZE * SIZE);
  let sum = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const l = patternLuminance(pattern, x / SIZE, y / SIZE);
      lum[y * SIZE + x] = l;
      sum += l;
    }
  }
  const mean = sum / lum.length;
  // Deviasi dari rata-rata di sekitar 1,0. Dulu ada rescale dua
  // tahap supaya mean byte akhir ~1,0, tapi itu mendorong pola
  // berdeviasi kecil (DiamondPlate) seluruhnya ter-clamp putih —
  // kontras map 0. Sekarang mean linear map dihitung apa adanya
  // dan warna dasar yang mengompensasi (materials.ts), jadi
  // kontras pola utuh dan rata-rata warna tetap.
  const scaled = new Float32Array(lum.length);
  for (let i = 0; i < lum.length; i++) {
    // Faktor 1,5: deviasi luminance pola umumnya < 0,35, tanpa ini
    // kontras akhir < 30/255 dan pola tidak terbaca di screenshot.
    scaled[i] = clamp01(1 + (lum[i]! - mean) * strength * 1.5);
  }
  const mapData = new Uint8Array(SIZE * SIZE * 4);
  const bumpData = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < lum.length; i++) {
    const l = lum[i]!;
    const v = Math.round(scaled[i]! * 255);
    mapData[i * 4] = v;
    mapData[i * 4 + 1] = v;
    mapData[i * 4 + 2] = v;
    mapData[i * 4 + 3] = 255;
    const b = Math.round(clamp01(l) * 255);
    bumpData[i * 4] = b;
    bumpData[i * 4 + 1] = b;
    bumpData[i * 4 + 2] = b;
    bumpData[i * 4 + 3] = 255;
  }
  // Mean linear dari byte final (sesudah clamp + kuantisasi 8-bit),
  // persis yang di-decode renderer dari tekstur sRGB ini.
  let linearSum = 0;
  for (let i = 0; i < lum.length; i++) {
    linearSum += srgbChannelToLinear(mapData[i * 4]! / 255);
  }
  const repeat = PATTERN_REPEAT[pattern];
  const textures: ProceduralTextures = {
    map: makeTexture(mapData, repeat, true),
    bumpMap: makeTexture(bumpData, repeat, false),
    mapMeanLinear: linearSum / lum.length,
  };
  cache.set(key, textures);
  return textures;
}

/**
 * Emissive map retakan menyala (CrackedLava): garis retak terang di
 * atas hitam, dikalikan warna emissive material. Di-cache terpisah.
 */
export function cracksGlowTexture(): THREE.DataTexture {
  const hit = emissiveCache.get('cracksGlow');
  if (hit) return hit;
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [f1, f2] = voronoi(x / SIZE, y / SIZE, 4, 1201);
      const glow = clamp01(1 - (f2 - f1) * 18);
      const v = Math.round(glow * glow * 255);
      const i = (y * SIZE + x) * 4;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  const tex = makeTexture(data, PATTERN_REPEAT.cracks, true);
  emissiveCache.set('cracksGlow', tex);
  return tex;
}
