/**
 * Grid terrain ter-sample bersama mesh + collision (ADR-0047,
 * fix Dot PR#77 P2): renderer dan collision WAJIB membaca
 * permukaan yang sama. Dulu mesh di-cap 192 segmen/sumbu
 * (stride sampling melewati kolom, mis. puncak grid 256 kolom
 * hasil agregasi exporter tidak tergambar) sedangkan collision
 * membaca grid penuh — avatar berdiri di puncak tak terlihat.
 *
 * Sekarang satu definisi sampling di sini: cap 256 segmen
 * menutupi grid maksimum exporter (256 kolom = 255 segmen,
 * puncak tidak terlewat); grid legacy/manual di atas cap
 * di-sample dengan indeks yang sama persis untuk vertex mesh
 * dan heightfield collision, jadi kolom yang terlewat hilang
 * dari keduanya (tidak ada lantai tak terlihat, tidak ada
 * mesh tanpa collision). Indeks yang sama bukan berarti nilai
 * fallback yang sama (Dot PR#77 loop2): sampel yang sel
 * heights-nya hilang (ragged) tergambar fallback visual 0 di
 * mesh, tapi mask support collision-nya false — tanpa lantai.
 */

/** Cap segmen mesh per sumbu; >= segmen grid maksimum exporter. */
export const TERRAIN_MAX_SEGMENTS = 256;

export interface TerrainGridSampling {
  /** Lebar/depth bidang mesh (stud), minimal satu sel. */
  width: number;
  depth: number;
  /** Segmen grid asli per sumbu (kolom - 1 untuk grid konsisten). */
  rawSegX: number;
  rawSegZ: number;
  /** Segmen sesudah cap. */
  segX: number;
  segZ: number;
  /** Indeks kolom/baris grid asli per vertex (panjang seg+1). */
  indicesX: number[];
  indicesZ: number[];
  /** True bila ada sumbu yang ter-sample (rawSeg > cap). */
  sampled: boolean;
}

/** Indeks grid asli per vertex untuk satu sumbu. */
export function terrainSampleIndices(rawSeg: number): number[] {
  const seg = Math.min(Math.max(1, rawSeg), TERRAIN_MAX_SEGMENTS);
  return Array.from(
    { length: seg + 1 },
    (_, i) => Math.round((i / seg) * rawSeg),
  );
}

/**
 * Sampling grid dari bounds + cellSize bundle — rumus yang sama
 * untuk renderer (src/render/terrain.ts) dan collision
 * (terrainFromBundle di src/character/aabb.ts).
 */
export function terrainGridSampling(
  minX: number, maxX: number,
  minZ: number, maxZ: number,
  cellSize: number,
): TerrainGridSampling {
  const width = Math.max(maxX - minX, cellSize);
  const depth = Math.max(maxZ - minZ, cellSize);
  const rawSegX = Math.max(1, Math.round(width / cellSize));
  const rawSegZ = Math.max(1, Math.round(depth / cellSize));
  const segX = Math.min(rawSegX, TERRAIN_MAX_SEGMENTS);
  const segZ = Math.min(rawSegZ, TERRAIN_MAX_SEGMENTS);
  return {
    width,
    depth,
    rawSegX,
    rawSegZ,
    segX,
    segZ,
    indicesX: terrainSampleIndices(rawSegX),
    indicesZ: terrainSampleIndices(rawSegZ),
    sampled: segX < rawSegX || segZ < rawSegZ,
  };
}
