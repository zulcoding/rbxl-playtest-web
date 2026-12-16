import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TILING_FACE, TILING_FACE_ATTRIBUTE, type TilingFace } from './tiling';

/**
 * Roblox primitive geometry in part-local space (Size = full extents).
 *
 * Orientation facts (verified against Roblox part-shape references,
 * ADR-0005):
 * - Block: box of Size.
 * - Ball: sphere diameter min(Size.X, Size.Y, Size.Z) — leftover Size is
 *   empty space, NOT an ellipsoid.
 * - Cylinder: axis along local X (round faces on ±X), length Size.X,
 *   diameter min(Size.Y, Size.Z). THREE.CylinderGeometry axis is Y, so
 *   the geometry is rotated -90° about Z (Y axis -> X axis).
 * - Wedge: 6 vertices; bottom rectangle full Size, top edge only at
 *   +Z (back). Vertical full-height face at +Z, slope descends toward
 *   -Z (front, LookVector side), triangular sides at ±X.
 * - CornerWedge (V3): 5 vertices, apex (+X,+Y,-Z) above front-right
 *   bottom corner; vertical triangles +X/-Z, slopes to -X/+Z.
 * - Truss (V3): lightweight lattice, 4 corner posts + X braces per
 *   ~2-stud segment along Y, merged into one geometry.
 */

export type ShapeKind = 'Block' | 'Ball' | 'Cylinder' | 'Wedge' | 'CornerWedge' | 'Truss' | 'FallbackBox';

export interface PartGeometry {
  geometry: THREE.BufferGeometry;
  kind: ShapeKind;
  warning?: string;
}

const EPS = 0.01;

function safeSize(size: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(
    Math.max(Math.abs(size.x), EPS),
    Math.max(Math.abs(size.y), EPS),
    Math.max(Math.abs(size.z), EPS),
  );
}

type UvTri = [number, number][];

/**
 * Segitiga non-indexed dengan UV face-local 0..1 per muka.
 * UV lama proyeksi XZ runtuh pada muka vertikal wedge: muka
 * belakang (+Z) v konstan dan sisi (±X) u konstan, sehingga
 * pola material meregang vertikal/horizontal tanpa repeat
 * (Dot PR#64 P2). Sumbu UV tiap muka dipilih searah tepi muka
 * dan tiling.ts memasangkan ekstensi metrik muka yang sama
 * (termasuk panjang lereng hipotenusa), jadi pola isometrik
 * pada jalur opaque instanced, merged transparan, dan promosi.
 * Tiap segitiga juga membawa kode topologi eksplisit
 * `tilingFace` (pasangan sumbu UV mukanya): diskriminator
 * stabil untuk tiling.ts, karena normal lereng exact-Size
 * aspek ekstrem bisa di bawah epsilon mana pun dan dulu
 * menukar sumbu UV promosi CornerWedge pipih (Dot PR#64
 * loop2 P2). Kode konstan per segitiga (non-indexed).
 */
function faceUvGeometry(
  v: Record<string, number[]>,
  tris: string[][],
  uvTris: UvTri[],
  faceTris: TilingFace[],
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const faces: number[] = [];
  tris.forEach((tri, t) => {
    for (const key of tri) positions.push(...v[key]!);
    for (const uv of uvTris[t]!) uvs.push(...uv);
    faces.push(faceTris[t]!, faceTris[t]!, faceTris[t]!);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute(TILING_FACE_ATTRIBUTE, new THREE.Float32BufferAttribute(faces, 1));
  geo.computeVertexNormals(); // non-indexed => flat face normals
  return geo;
}

export function wedgeGeometry(size: THREE.Vector3): THREE.BufferGeometry {
  const s = safeSize(size);
  const x = s.x / 2, y = s.y / 2, z = s.z / 2;
  // Vertices: bottom 4, top-back 2 (+Z only).
  const v = {
    bfl: [-x, -y, -z], bfr: [x, -y, -z], // bottom front (-Z) left/right
    bbl: [-x, -y, z], bbr: [x, -y, z],   // bottom back (+Z)
    tbl: [-x, y, z], tbr: [x, y, z],     // top back edge
  };
  // Non-indexed triangles with explicit winding (CCW from outside).
  // UV face-local: bawah (x,z), belakang (x,y), lereng (x, sepanjang
  // lereng), sisi (z,y).
  return faceUvGeometry(v, [
    ['bfl', 'bfr', 'bbr'], ['bfl', 'bbr', 'bbl'], // bottom, -Y
    ['bbl', 'bbr', 'tbr'], ['bbl', 'tbr', 'tbl'], // back, +Z
    ['bfl', 'tbl', 'tbr'], ['bfl', 'tbr', 'bfr'], // slope, -Z/+Y
    ['bfl', 'bbl', 'tbl'],                        // left side, -X
    ['bfr', 'tbr', 'bbr'],                        // right side, +X
  ], [
    [[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]],
    [[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]],
    [[0, 0], [0, 1], [1, 1]], [[0, 0], [1, 1], [1, 0]],
    [[0, 0], [1, 0], [1, 1]],
    [[0, 0], [1, 1], [1, 0]],
  ], [
    TILING_FACE.xz, TILING_FACE.xz,
    TILING_FACE.xy, TILING_FACE.xy,
    TILING_FACE.xHypYz, TILING_FACE.xHypYz,
    TILING_FACE.zy,
    TILING_FACE.zy,
  ]);
}

export function cornerWedgeGeometry(size: THREE.Vector3): THREE.BufferGeometry {
  const s = safeSize(size); const x = s.x / 2, y = s.y / 2, z = s.z / 2;
  const v = { bfl: [-x, -y, -z], bfr: [x, -y, -z], bbl: [-x, -y, z], bbr: [x, -y, z], apex: [x, y, -z] };
  // UV face-local: bawah (x,z), depan (x,y), kanan (z,y),
  // lereng -X (z, hipotenusa XY), lereng +Z (x, hipotenusa YZ).
  return faceUvGeometry(v, [
    ['bfl', 'bfr', 'bbr'], ['bfl', 'bbr', 'bbl'], // bottom -Y
    ['bfl', 'apex', 'bfr'],                       // front -Z vertical
    ['bfr', 'apex', 'bbr'],                       // right +X vertical
    ['bfl', 'bbl', 'apex'],                       // slope to -X
    ['bbl', 'bbr', 'apex'],                       // slope to +Z
  ], [
    [[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]],
    [[0, 0], [1, 1], [1, 0]],
    [[0, 0], [0, 1], [1, 0]],
    [[0, 0], [1, 0], [0, 1]],
    [[0, 0], [1, 0], [1, 1]],
  ], [
    TILING_FACE.xz, TILING_FACE.xz,
    TILING_FACE.xy,
    TILING_FACE.zy,
    TILING_FACE.zHypXy,
    TILING_FACE.xHypYz,
  ]);
}

/** TrussPart lattice: posts + X braces, one merged geometry. */
export function trussGeometry(size: THREE.Vector3): THREE.BufferGeometry {
  const s=safeSize(size);
  const t=Math.min(0.22, s.x/4, s.z/4); // member thickness
  const parts: THREE.BufferGeometry[]=[];
  const beam=(cx:number,cy:number,cz:number,sx:number,sy:number,sz:number,rz=0,rx=0)=>{
    const g=new THREE.BoxGeometry(sx,sy,sz);
    if(rx) g.rotateX(rx); if(rz) g.rotateZ(rz);
    g.translate(cx,cy,cz); parts.push(g);
  };
  const px=s.x/2-t/2, pz=s.z/2-t/2;
  for(const sx of [-1,1]) for(const sz of [-1,1]) beam(sx*px,0,sz*pz,t,s.y,t);
  const segs=Math.max(1,Math.round(s.y/2)); const segH=s.y/segs;
  for(let i=0;i<segs;i++){
    const cy=-s.y/2+segH*(i+0.5);
    // horizontal rings at segment ends
    for(const ey of [cy-segH/2+t/2, cy+segH/2-t/2]){
      beam(0,ey,-pz,s.x,t,t); beam(0,ey,pz,s.x,t,t);
      beam(-px,ey,0,t,t,s.z); beam(px,ey,0,t,t,s.z);
    }
    // X braces front/back (rotate about Z) and sides (about X)
    const diagF=Math.hypot(s.x- t, segH), angF=Math.atan2(segH, s.x-t);
    const diagS=Math.hypot(s.z- t, segH), angS=Math.atan2(segH, s.z-t);
    for(const sz of [-1,1]){ beam(0,cy,sz*pz,diagF,t,t,angF); beam(0,cy,sz*pz,diagF,t,t,-angF); }
    for(const sx of [-1,1]){ beam(sx*px,cy,0,t,t,diagS,0,angS); beam(sx*px,cy,0,t,t,diagS,0,-angS); }
  }
  const merged=mergeGeometries(parts,false);
  parts.forEach(g=>g.dispose());
  if (!merged) return new THREE.BoxGeometry(s.x,s.y,s.z);
  // Brace thickness pokes past Size: rescale bbox to exact Size
  // (silhouette stays inside the part box, shape unchanged).
  merged.computeBoundingBox();
  const bb=merged.boundingBox!.getSize(new THREE.Vector3());
  merged.scale(s.x/bb.x, s.y/bb.y, s.z/bb.z);
  return merged;
}

export function triangleCount(obj: THREE.Object3D): number {
  let n=0;
  obj.traverse(c=>{
    if(c instanceof THREE.Mesh){
      const g=c.geometry;
      const base=(g.index?g.index.count:g.getAttribute('position')?.count??0)/3;
      // GLB EXT_mesh_gpu_instancing -> InstancedMesh: segitiga
      // tergambar = geometri dasar x instance aktif (count),
      // bukan geometri dasar sekali (Dot PR#30 P1: 5.000 kubus
      // = 60.000 segitiga, bukan 12).
      const instances=c instanceof THREE.InstancedMesh ? Math.max(0,c.count) : 1;
      n+=base*instances;
    }
  });
  return Math.round(n);
}

export function geometryForShape(shape: string, size: THREE.Vector3): PartGeometry {
  const s = safeSize(size);
  switch (shape) {
    case 'Block':
      return { geometry: new THREE.BoxGeometry(s.x, s.y, s.z), kind: 'Block' };
    case 'Ball': {
      const d = Math.min(s.x, s.y, s.z);
      return { geometry: new THREE.SphereGeometry(d / 2, 32, 20), kind: 'Ball' };
    }
    case 'Cylinder': {
      const d = Math.min(s.y, s.z);
      const geo = new THREE.CylinderGeometry(d / 2, d / 2, s.x, 32);
      geo.rotateZ(-Math.PI / 2); // Three Y axis -> Roblox X axis
      return { geometry: geo, kind: 'Cylinder' };
    }
    case 'Wedge':
      return { geometry: wedgeGeometry(s), kind: 'Wedge' };
    case 'CornerWedge':
      return { geometry: cornerWedgeGeometry(s), kind: 'CornerWedge' };
    case 'Truss':
      return { geometry: trussGeometry(s), kind: 'Truss' };
    default:
      return {
        geometry: new THREE.BoxGeometry(s.x, s.y, s.z),
        kind: 'FallbackBox',
        warning: `unknown Part Shape '${shape}', fallback box used`,
      };
  }
}

/** Bounding-box extents of a geometry (for orientation tests). */
export function geometryExtents(geo: THREE.BufferGeometry): THREE.Vector3 {
  geo.computeBoundingBox();
  const size = new THREE.Vector3();
  geo.boundingBox!.getSize(size);
  return size;
}
