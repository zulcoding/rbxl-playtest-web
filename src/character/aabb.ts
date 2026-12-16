import type { PlaytestBundle } from '../bundle/validateBundle';
import { terrainGridSampling } from '../bundle/terrainGrid';
import { getBoolean, getCFrame, getEnumName, getNumber, getVector3 } from '../render/typed';

/**
 * Static world AABBs from bundle parts (T06).
 *
 * A rotated part's collider is its world axis-aligned bounding box:
 * half-extents = |R| * (Size/2) with R the CFrame rotation. That
 * over-bounds rotated geometry (invisible walls at the AABB corners
 * of e.g. a 45-degree part) — accepted v1 limitation, documented in
 * ADR-0006 with a Rapier revisit trigger. No THREE dependency here:
 * plain vectors keep the simulation deterministic and unit-testable.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });

export interface Aabb {
  min: Vec3;
  max: Vec3;
}

export interface Collider {
  instanceId: string;
  name: string;
  className: string;
  box: Aabb;
  /** CanCollide (default true when absent: exporter writes non-defaults). */
  canCollide: boolean;
  /** CanTouch (default true); false excludes Touched/TouchEnded. */
  canTouch: boolean;
  /** CanQuery (default true); false = raycast/kamera occlusion
   *  mengabaikan part ini (paritas Roblox, V10). Absen di
   *  konstruksi tes lama = true. */
  canQuery?: boolean;
  /** Transparency 0..1 (default 0). Kamera occlusion memakai ini
   *  untuk membedakan atap solid CanCollide=false (menghalangi)
   *  dari dekorasi transparan (tidak). */
  transparency?: number;
  /** LocalTransparencyModifier 0..1 (default 0, Dot PR76 P2):
   *  fade visual lokal client. Hanya eligibility occlusion
   *  label/kamera yang membacanya (lewat effectiveTransparency);
   *  fisika collider (box/CanCollide/CanTouch) tidak berubah —
   *  dinding yang di-fade lokal tetap solid untuk avatar. */
  localTransparencyModifier?: number;
  /** Status visual lokal client terpisah dari fisika (Dot
   *  PR76 loop2 P2): true bila salinan client part ini
   *  di-Destroy / di-Parent keluar Workspace oleh script
   *  lokal, walau part server masih ada. Hanya grid
   *  occlusion label + kamera yang membacanya; controller
   *  fisika mengabaikannya — box/CanCollide/CanTouch tetap
   *  otoritas server, jadi dinding yang hilang visualnya
   *  tetap solid untuk avatar. Absen/false = terlihat. */
  clientVisualHidden?: boolean;
  /** True when the CFrame rotation is not axis-aligned (over-bounded). */
  rotated: boolean;
  /** Kotak berorientasi persis part (ADR-0046): occlusion label
   *  memakai ini, bukan AABB yang over-bounds papan rotated
   *  bertumpuk (Banten). Absen di konstruksi tes lama = AABB. */
  oriented?: { center: Vec3; size: Vec3; rotation: readonly number[] };
  /** P1: WedgePart / Part Shape=Wedge slope surface (yaw-only
   *  rotation); absent = plain AABB. Slope rises toward local +Z,
   *  matching the renderer wedge geometry. */
  wedge?: { center: Vec3; size: Vec3; rotation: readonly number[] };
}

/**
 * Transparansi visual efektif collider: opacity renderer =
 * (1-Transparency) * (1-LocalTransparencyModifier), jadi
 * transparansi efektif = 1 - hasil kali itu. Nilai di luar
 * 0..1 di-clamp seperti materialOpacity; NaN terbaca 0
 * (opaque) supaya eligibility occlusion tidak diam-diam
 * berubah oleh nilai rusak. Dipakai grid occlusion label
 * (ADR-0046: >0 = tidak menulis depth = tidak memblokir)
 * dan kamera (atap CanCollide=false yang di-fade lokal
 * tidak menarik kamera).
 */
export function effectiveTransparency(
  collider: Pick<Collider, 'transparency' | 'localTransparencyModifier'>,
): number {
  const clamp01 = (v: number): number =>
    Number.isNaN(v) ? 0 : Math.min(1, Math.max(0, v));
  const transparency = clamp01(collider.transparency ?? 0);
  const modifier = clamp01(collider.localTransparencyModifier ?? 0);
  return 1 - (1 - transparency) * (1 - modifier);
}

/** Slope steeper than this is a wall, not walkable ground (P1).
 *  Roblox characters slide/fail on very steep ramps; 50 deg keeps
 *  landai ramps walkable without climbing near-vertical wedges. */
export const MAX_SLOPE_RISE = Math.tan((50 * Math.PI) / 180); // rise/run

/**
 * Walkable wedge surface height (world Y) at world XZ, or null when
 * the point is outside the wedge footprint, the wedge is pitched/
 * rolled (not yaw-only), or the slope is too steep. Yaw-only keeps
 * the surface a heightfield: local z from inverse yaw rotation,
 * height linear in local z. Pitched wedges keep AABB behaviour —
 * recorded AABB-vs-mesh gap (ADR-0014).
 */
export function wedgeSurfaceY(collider: Collider, x: number, z: number): number | null {
  const w = collider.wedge;
  if (!w) return null;
  const r = w.rotation;
  // Yaw-only: middle row [0,1,0] (no pitch/roll).
  if (Math.abs(r[3]!) > 1e-4 || Math.abs(r[4]! - 1) > 1e-4 || Math.abs(r[5]!) > 1e-4) return null;
  if (w.size.z <= 0 || w.size.y / w.size.z > MAX_SLOPE_RISE) return null;
  const dx = x - w.center.x;
  const dz = z - w.center.z;
  // Local = R^T * world offset (rows of R are local axes in world).
  const lx = r[0]! * dx + r[6]! * dz;
  const lz = r[2]! * dx + r[8]! * dz;
  if (Math.abs(lx) > w.size.x / 2 || Math.abs(lz) > w.size.z / 2) return null;
  const t = (lz + w.size.z / 2) / w.size.z; // 0 low edge (-Z) .. 1 high (+Z)
  return w.center.y - w.size.y / 2 + t * w.size.y;
}

export interface ColliderBuild {
  colliders: Collider[];
  warnings: string[];
}

/** BasePart-ish classes that get a static AABB (mirrors renderer set). */
const COLLIDER_CLASSES = new Set([
  'Part', 'WedgePart', 'CornerWedgePart', 'SpawnLocation', 'Seat',
  'VehicleSeat', 'MeshPart', 'TrussPart', 'UnionOperation',
  'NegateOperation', 'IntersectOperation',
]);

const EPS = 1e-6;

/** World AABB of a part: center = CFrame position, half = |R| * Size/2. */
export function worldAabb(
  position: Vec3,
  size: Vec3,
  rotation: readonly number[],
): { box: Aabb; rotated: boolean } {
  const half = vec3(size.x / 2, size.y / 2, size.z / 2);
  const r = rotation;
  const ext = vec3(
    Math.abs(r[0]!) * half.x + Math.abs(r[1]!) * half.y + Math.abs(r[2]!) * half.z,
    Math.abs(r[3]!) * half.x + Math.abs(r[4]!) * half.y + Math.abs(r[5]!) * half.z,
    Math.abs(r[6]!) * half.x + Math.abs(r[7]!) * half.y + Math.abs(r[8]!) * half.z,
  );
  // Axis-aligned iff every row/column has a single ~1 entry.
  const axisAligned = r.every((v) => Math.abs(v) < EPS || Math.abs(Math.abs(v) - 1) < 1e-4);
  return {
    box: {
      min: vec3(position.x - ext.x, position.y - ext.y, position.z - ext.z),
      max: vec3(position.x + ext.x, position.y + ext.y, position.z + ext.z),
    },
    rotated: !axisAligned,
  };
}

/**
 * True iff walking parentId ancestry reaches a Workspace. Parts
 * stored in ReplicatedStorage/ServerStorage (or unparented) are
 * templates, not world geometry: they must not become invisible
 * colliders, shift spawn/bounds, or block the avatar at load
 * (Dot loop 2). Cycle-safe; dangling parents end the walk.
 */
function isWorkspaceDescendant(
  inst: PlaytestBundle['instances'][number],
  byId: Map<string, PlaytestBundle['instances'][number]>,
): boolean {
  const seen = new Set<string>();
  let cursor = inst.parentId !== null ? byId.get(inst.parentId) : undefined;
  while (cursor && !seen.has(cursor.id)) {
    if (cursor.className === 'Workspace') return true;
    seen.add(cursor.id);
    cursor = cursor.parentId !== null ? byId.get(cursor.parentId) : undefined;
  }
  return false;
}

export function collidersFromBundle(bundle: PlaytestBundle): ColliderBuild {
  const colliders: Collider[] = [];
  const warnings: string[] = [];
  const byId = new Map(bundle.instances.map((inst) => [inst.id, inst]));
  for (const inst of bundle.instances) {
    if (!COLLIDER_CLASSES.has(inst.className)) continue;
    // Ancestry filter runs before spawn/bounds are derived from
    // these colliders in CharacterController.
    if (!isWorkspaceDescendant(inst, byId)) continue;
    const sizeV = getVector3(inst, 'Size');
    const size = sizeV ? vec3(sizeV.x, sizeV.y, sizeV.z) : vec3(2, 2, 2);
    if (!sizeV) warnings.push(`${inst.className} '${inst.name}' has no Size; 2x2x2 collider assumed`);
    const cf = getCFrame(inst);
    if (!cf) warnings.push(`${inst.className} '${inst.name}' has no CFrame; collider at origin`);
    const position = cf ? vec3(cf.position[0], cf.position[1], cf.position[2]) : vec3();
    const rotation = cf ? cf.rotation : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const { box, rotated } = worldAabb(position, size, rotation);
    const isWedge = inst.className === 'WedgePart' ||
      (inst.className === 'Part' && getEnumName(inst, 'Shape') === 'Wedge');
    colliders.push({
      instanceId: inst.id,
      name: inst.name,
      className: inst.className,
      box,
      canCollide: getBoolean(inst, 'CanCollide') ?? true,
      canTouch: getBoolean(inst, 'CanTouch') ?? true,
      canQuery: getBoolean(inst, 'CanQuery') ?? true,
      transparency: getNumber(inst, 'Transparency') ?? 0,
      localTransparencyModifier:
        getNumber(inst, 'LocalTransparencyModifier') ?? 0,
      rotated,
      oriented: { center: position, size, rotation },
      ...(isWedge ? { wedge: { center: position, size, rotation } } : {}),
    });
  }
  return { colliders, warnings };
}

/** Strict overlap (touching faces do not count), shrunk by eps. */
export function overlaps(a: Aabb, b: Aabb, eps = EPS): boolean {
  return (
    a.min.x < b.max.x - eps && a.max.x > b.min.x + eps &&
    a.min.y < b.max.y - eps && a.max.y > b.min.y + eps &&
    a.min.z < b.max.z - eps && a.max.z > b.min.z + eps
  );
}

export function expand(box: Aabb, by: number): Aabb {
  return {
    min: vec3(box.min.x - by, box.min.y - by, box.min.z - by),
    max: vec3(box.max.x + by, box.max.y + by, box.max.z + by),
  };
}

export function avatarBox(center: Vec3, half: Vec3): Aabb {
  return {
    min: vec3(center.x - half.x, center.y - half.y, center.z - half.z),
    max: vec3(center.x + half.x, center.y + half.y, center.z + half.z),
  };
}

/**
 * Ray vs AABB (slab method). Returns nearest hit distance along the
 * normalized direction within [0, maxDist], or null. Origin inside
 * the box returns 0 (camera target inside geometry: pull all the way).
 */
export function raycastAabb(origin: Vec3, dir: Vec3, box: Aabb, maxDist: number): number | null {
  let tMin = 0;
  let tMax = maxDist;
  const axes = ['x', 'y', 'z'] as const;
  for (const axis of axes) {
    const o = origin[axis];
    const d = dir[axis];
    if (Math.abs(d) < 1e-9) {
      if (o < box.min[axis] || o > box.max[axis]) return null;
      continue;
    }
    let t1 = (box.min[axis] - o) / d;
    let t2 = (box.max[axis] - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  return tMin;
}

/**
 * Ray vs kotak berorientasi (OBB, ADR-0046): transformasi sinar ke
 * ruang lokal part (local = R^T * world, konvensi rotasi row-major
 * repo — sama dengan faceNormalWorld/wedgeSurfaceY), lalu slab
 * terhadap half-extents Size/2. Rotasi ortonormal sehingga jarak t
 * tidak berubah. Origin di dalam box = 0 seperti raycastAabb.
 * Papan tipis rotated hanya memblokir di tempat papannya benar-benar
 * berada, bukan di sudut AABB kosongnya (Banten bertumpuk).
 */
export function raycastObb(
  origin: Vec3,
  dir: Vec3,
  oriented: NonNullable<Collider['oriented']>,
  maxDist: number,
): number | null {
  const { o, d, half } = toOrientedLocal(origin, dir, oriented);
  return raycastAabb(o, d, {
    min: vec3(-half.x, -half.y, -half.z),
    max: half,
  }, maxDist);
}

function toOrientedLocal(
  origin: Vec3,
  dir: Vec3,
  oriented: NonNullable<Collider['oriented']>,
): { o: Vec3; d: Vec3; half: Vec3 } {
  const r = oriented.rotation;
  const rel = vec3(
    origin.x - oriented.center.x,
    origin.y - oriented.center.y,
    origin.z - oriented.center.z,
  );
  // local_i = kolom i dari R dot v (R^T * v).
  const toLocal = (v: Vec3): Vec3 => vec3(
    (r[0] ?? 0) * v.x + (r[3] ?? 0) * v.y + (r[6] ?? 0) * v.z,
    (r[1] ?? 0) * v.x + (r[4] ?? 0) * v.y + (r[7] ?? 0) * v.z,
    (r[2] ?? 0) * v.x + (r[5] ?? 0) * v.y + (r[8] ?? 0) * v.z,
  );
  return {
    o: toLocal(rel),
    d: toLocal(dir),
    half: vec3(
      Math.abs(oriented.size.x) / 2,
      Math.abs(oriented.size.y) / 2,
      Math.abs(oriented.size.z) / 2,
    ),
  };
}

/**
 * Ray vs prisma wedge persis (ADR-0046, review Sol): OBB wedge
 * mencakup volume kosong di atas slope; sinar yang lewat di atas
 * slope tidak boleh meng-occlude label. Solid lokal: di dalam
 * OBB dan y <= hy * (z / hz) (slope naik ke +Z lokal, sama
 * dengan wedgeSurfaceY/renderer). Interval OBB di-clip bidang
 * slope; origin di dalam solid = 0.
 */
export function raycastWedge(
  origin: Vec3,
  dir: Vec3,
  wedge: NonNullable<Collider['wedge']>,
  maxDist: number,
): number | null {
  const { o, d, half } = toOrientedLocal(origin, dir, wedge);
  if (half.z <= 0 || half.y <= 0) {
    return raycastAabb(o, d, {
      min: vec3(-half.x, -half.y, -half.z), max: half,
    }, maxDist);
  }
  // Interval slab OBB tanpa clamp awal (enter bisa negatif).
  let enter = -Infinity;
  let exit = Infinity;
  const axes = ['x', 'y', 'z'] as const;
  for (const axis of axes) {
    if (Math.abs(d[axis]) < 1e-9) {
      if (o[axis] < -half[axis] || o[axis] > half[axis]) return null;
      continue;
    }
    let t1 = (-half[axis] - o[axis]) / d[axis];
    let t2 = (half[axis] - o[axis]) / d[axis];
    if (t1 > t2) [t1, t2] = [t2, t1];
    enter = Math.max(enter, t1);
    exit = Math.min(exit, t2);
    if (enter > exit) return null;
  }
  // Bidang slope: y - (hy/hz) z <= 0.
  const slope = half.y / half.z;
  const f0 = o.y - slope * o.z;
  const fd = d.y - slope * d.z;
  if (Math.abs(fd) < 1e-12) {
    if (f0 > 0) return null;
  } else {
    const t = -f0 / fd;
    if (fd > 0) exit = Math.min(exit, t);
    else enter = Math.max(enter, t);
    if (enter > exit) return null;
  }
  if (exit < 0 || enter > maxDist) return null;
  return Math.max(0, enter);
}

/**
 * Heightfield terrain sebagai permukaan collision (ADR-0047):
 * bundle.terrainProxy heights/materials hasil decode voxel.
 * heights = permukaan solid (dasar di bawah air — avatar berdiri
 * di dasar, renang/buoyancy tetap cut), kolom material 'Air'
 * dan solidMask=false tidak memberi support. Interpolasi
 * segitiga antar pusat kolom mengikuti triangulasi PlaneGeometry
 * renderer (diagonal anti: (x0,z1)-(x1,z0)); di luar grid
 * sejauh setengah sel tidak ada terrain. Grid ragged legacy
 * dipertahankan per sel (sel hilang = tanpa support), bukan
 * membuang seluruh collider. Grid di atas cap segmen mesh
 * di-sample dengan indeks yang sama persis seperti vertex mesh
 * (src/bundle/terrainGrid.ts, fix Dot PR#77 P2): collision dan
 * mesh satu permukaan ter-sample, kolom terlewat (termasuk
 * puncak) hilang dari keduanya — bukan lantai tak terlihat.
 * Sampel yang sel heights-nya hilang (ragged) tetap tanpa
 * support (loop2): fallback 0 hanya visual mesh, mask support
 * collision diturunkan terpisah per sampel.
 */
export interface TerrainHeightfield {
  /** Id instance Terrain untuk event Touched, atau null. */
  instanceId: string | null;
  /** cellSize bundle asli (sebelum sampling). */
  cellSize: number;
  /** Jarak antar vertex heightfield efektif per sumbu (sesudah
   *  sampling mesh; sama dengan cellSize bila tidak ter-sample). */
  cellSizeX: number;
  cellSizeZ: number;
  /** True bila grid di-sample mengikuti cap segmen mesh. */
  sampled: boolean;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  minY: number;
  maxY: number;
  /** Grid ter-sample: sel heights hilang/non-finite tetap NaN
   *  (tanpa support), BUKAN fallback visual mesh 0 — keduanya
   *  terpisah (Dot PR#77 loop2). Grid tidak ter-sample apa
   *  adanya dari bundle (ragged per sel). */
  heights: readonly (readonly number[])[];
  materials: readonly (readonly string[])[] | null;
  /** Mask support. Grid ter-sample selalu eksplisit (diturunkan
   *  per sampel: heights finite + material bukan Air +
   *  solidMask bundle bukan false), walau bundle tanpa
   *  solidMask; grid tidak ter-sample apa adanya (null = tidak
   *  ada mask, sel hilang tetap tanpa support lewat heights). */
  solidMask: readonly (readonly boolean[])[] | null;
  rows: number;
  cols: number;
}

export function terrainFromBundle(
  bundle: PlaytestBundle,
): TerrainHeightfield | null {
  const data = bundle.terrainProxy;
  if (!data || !Array.isArray(data.heights) || data.heights.length === 0) {
    return null;
  }
  const rows = data.heights.length;
  // Ragged ditoleransi per sel: cols = baris terlebar, sel yang
  // hilang/NaN tidak memberi support (review Sol slice10).
  let cols = 0;
  for (const row of data.heights) {
    if (Array.isArray(row) && row.length > cols) cols = row.length;
  }
  if (cols === 0) return null;
  if (typeof data.cellSize !== 'number' || !(data.cellSize > 0)) return null;
  const min = data.bounds?.min;
  const max = data.bounds?.max;
  if (!Array.isArray(min) || !Array.isArray(max)
    || ![min[0], min[2], max[0], max[2]]
      .every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return null;
  }
  const rawMaterials = Array.isArray(data.materials)
    && data.materials.every((row) => Array.isArray(row))
    ? data.materials
    : null;
  const rawSolidMask = Array.isArray(data.solidMask)
    && data.solidMask.every((row) => Array.isArray(row))
    ? data.solidMask
    : null;
  // Sampling bersama mesh (fix Dot PR#77 P2): grid di atas cap
  // segmen memakai subgrid vertex mesh yang sama persis —
  // heights/materials di indeks ter-sample, jarak vertex
  // efektif width/segX x depth/segZ. Fallback visual dan mask
  // support terpisah (loop2): sel heights hilang/non-finite
  // (baris pendek ragged) di mesh tergambar 0 supaya bidang
  // kontinu, tapi di collision ia BUKAN lantai y=0 — heights
  // ter-sample mempertahankannya NaN dan mask support
  // diturunkan eksplisit per sampel (finite + bukan Air +
  // solidMask bundle bukan false), jadi sampel hilang tanpa
  // support walau bundle tidak membawa solidMask sama sekali,
  // persis perilaku ragged grid tidak ter-sample. Entri
  // solidMask bundle yang hilang tapi heights-nya ada tetap
  // support (paritas ragged lama: hanya false eksplisit yang
  // mencabut support). Grid tidak ter-sample: perilaku lama utuh.
  const sampling = terrainGridSampling(
    min[0]!, max[0]!, min[2]!, max[2]!, data.cellSize);
  let heights: readonly (readonly number[])[] = data.heights;
  let materials = rawMaterials;
  let solidMask = rawSolidMask;
  let effRows = rows;
  let effCols = cols;
  let cellSizeX = data.cellSize;
  let cellSizeZ = data.cellSize;
  if (sampling.sampled) {
    heights = sampling.indicesZ.map((gz) => sampling.indicesX.map((gx) => {
      const h = data.heights![gz]?.[gx];
      return typeof h === 'number' && Number.isFinite(h) ? h : Number.NaN;
    }));
    materials = rawMaterials
      ? sampling.indicesZ.map((gz) => sampling.indicesX.map(
        (gx) => rawMaterials[gz]?.[gx] as string))
      : null;
    solidMask = sampling.indicesZ.map((gz, iz) =>
      sampling.indicesX.map((gx, ix) =>
        Number.isFinite(heights[iz]![ix]!)
        && materials?.[iz]?.[ix] !== 'Air'
        && rawSolidMask?.[gz]?.[gx] !== false));
    effRows = sampling.indicesZ.length;
    effCols = sampling.indicesX.length;
    cellSizeX = sampling.width / sampling.segX;
    cellSizeZ = sampling.depth / sampling.segZ;
  }
  let minY = Infinity;
  let maxY = -Infinity;
  for (const row of heights) {
    if (!Array.isArray(row)) continue;
    for (const h of row) {
      if (typeof h !== 'number' || !Number.isFinite(h)) continue;
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
  }
  if (!Number.isFinite(minY)) return null;
  const terrainInst = bundle.instances.find((i) => i.className === 'Terrain');
  return {
    instanceId: terrainInst?.id ?? null,
    cellSize: data.cellSize,
    cellSizeX,
    cellSizeZ,
    sampled: sampling.sampled,
    minX: min[0]!, minZ: min[2]!, maxX: max[0]!, maxZ: max[2]!,
    minY, maxY,
    heights,
    materials,
    solidMask,
    rows: effRows,
    cols: effCols,
  };
}

/**
 * Tinggi permukaan terrain di (x,z) atau null bila di luar grid
 * (>setengah sel dari pusat kolom tepi), kolom terdekat 'Air',
 * solidMask=false, atau sel heights hilang. Interpolasi segitiga
 * mengikuti triangulasi mesh renderer: sel antar empat pusat
 * kolom dibagi diagonal (x0,z1)-(x1,z0) (PlaneGeometry three
 * r187 sesudah rotateX(-90deg): muka a,b,d dan b,c,d).
 */
export function terrainHeightAt(
  terrain: TerrainHeightfield, x: number, z: number,
): number | null {
  const { rows, cols } = terrain;
  const fx = (x - terrain.minX) / (terrain.cellSizeX ?? terrain.cellSize);
  const fz = (z - terrain.minZ) / (terrain.cellSizeZ ?? terrain.cellSize);
  if (fx < -0.5 || fz < -0.5 || fx > cols - 0.5 || fz > rows - 0.5) {
    return null;
  }
  const cx = Math.min(cols - 1, Math.max(0, Math.round(fx)));
  const cz = Math.min(rows - 1, Math.max(0, Math.round(fz)));
  if (terrain.materials?.[cz]?.[cx] === 'Air') return null;
  if (terrain.solidMask?.[cz]?.[cx] === false) return null;
  const cell = (gx: number, gz: number): number | null => {
    const h = terrain.heights[gz]?.[gx];
    return typeof h === 'number' && Number.isFinite(h) ? h : null;
  };
  const nearest = cell(cx, cz);
  if (nearest === null) return null;
  const x0 = Math.min(cols - 1, Math.max(0, Math.floor(fx)));
  const z0 = Math.min(rows - 1, Math.max(0, Math.floor(fz)));
  const x1 = Math.min(cols - 1, x0 + 1);
  const z1 = Math.min(rows - 1, z0 + 1);
  const tx = Math.min(1, Math.max(0, fx - x0));
  const tz = Math.min(1, Math.max(0, fz - z0));
  const h00 = cell(x0, z0);
  const h10 = cell(x1, z0);
  const h01 = cell(x0, z1);
  const h11 = cell(x1, z1);
  // Pilih segitiga dulu: sudut ragged yang tidak dipakai
  // segitiga terpilih tidak membatalkan interpolasi valid;
  // vertex berbobot nol (tepat di diagonal/tepi) juga tidak
  // perlu support (review Sol loop3).
  if (tx + tz <= 1) {
    if ((h00 === null && tx + tz < 1)
      || (h10 === null && tx > 0)
      || (h01 === null && tz > 0)) return nearest;
    return (h00 ?? 0) + tx * ((h10 ?? h00 ?? 0) - (h00 ?? 0))
      + tz * ((h01 ?? h00 ?? 0) - (h00 ?? 0));
  }
  if ((h11 === null && tx + tz > 1)
    || (h01 === null && tx < 1)
    || (h10 === null && tz < 1)) return nearest;
  return (h11 ?? 0) + (1 - tx) * ((h01 ?? h11 ?? 0) - (h11 ?? 0))
    + (1 - tz) * ((h10 ?? h11 ?? 0) - (h11 ?? 0));
}

/**
 * Titik support terrain terdekat ke (x,z) untuk fallback spawn:
 * kolom non-Air solidMask!=false dengan heights finite, dipilih
 * yang pusatnya paling dekat. Null bila tidak ada kolom support.
 */
export function terrainSupportPoint(
  terrain: TerrainHeightfield, x: number, z: number,
): { x: number; z: number; y: number } | null {
  let best: { x: number; z: number; y: number } | null = null;
  let bestDist = Infinity;
  for (let gz = 0; gz < terrain.rows; gz++) {
    for (let gx = 0; gx < terrain.cols; gx++) {
      if (terrain.materials?.[gz]?.[gx] === 'Air') continue;
      if (terrain.solidMask?.[gz]?.[gx] === false) continue;
      const h = terrain.heights[gz]?.[gx];
      if (typeof h !== 'number' || !Number.isFinite(h)) continue;
      const px = terrain.minX + gx * (terrain.cellSizeX ?? terrain.cellSize);
      const pz = terrain.minZ + gz * (terrain.cellSizeZ ?? terrain.cellSize);
      const dist = (px - x) ** 2 + (pz - z) ** 2;
      // Kolom Water bed tetap support, tapi daratan sama dekat
      // lebih dipilih (spawn tidak di danau bila ada pilihan).
      const penalty = terrain.materials?.[gz]?.[gx] === 'Water'
        ? (terrain.cellSizeX ?? terrain.cellSize)
          * (terrain.cellSizeZ ?? terrain.cellSize) : 0;
      if (dist + penalty < bestDist) {
        bestDist = dist + penalty;
        best = { x: px, z: pz, y: h };
      }
    }
  }
  return best;
}

/** Material kolom terdekat di (x,z), atau null di luar grid. */
export function terrainMaterialAt(
  terrain: TerrainHeightfield, x: number, z: number,
): string | null {
  if (!terrain.materials) return null;
  const { rows, cols } = terrain;
  const cx = Math.round((x - terrain.minX)
    / (terrain.cellSizeX ?? terrain.cellSize));
  const cz = Math.round((z - terrain.minZ)
    / (terrain.cellSizeZ ?? terrain.cellSize));
  if (cx < 0 || cz < 0 || cx >= cols || cz >= rows) return null;
  return terrain.materials[cz]?.[cx] ?? null;
}

export function colliderBounds(colliders: readonly Collider[]): Aabb | null {
  if (colliders.length === 0) return null;
  const min = vec3(Infinity, Infinity, Infinity);
  const max = vec3(-Infinity, -Infinity, -Infinity);
  for (const c of colliders) {
    min.x = Math.min(min.x, c.box.min.x);
    min.y = Math.min(min.y, c.box.min.y);
    min.z = Math.min(min.z, c.box.min.z);
    max.x = Math.max(max.x, c.box.max.x);
    max.y = Math.max(max.y, c.box.max.y);
    max.z = Math.max(max.z, c.box.max.z);
  }
  return { min, max };
}

