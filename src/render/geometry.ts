import * as THREE from 'three';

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
 * - CornerWedge: explicit fallback box + warning (Gemini T04 gate:
 *   fallback must be visible in the report, never silent).
 */

export type ShapeKind = 'Block' | 'Ball' | 'Cylinder' | 'Wedge' | 'CornerWedgeFallback' | 'FallbackBox';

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

export function wedgeGeometry(size: THREE.Vector3): THREE.BufferGeometry {
  const s = safeSize(size);
  const x = s.x / 2, y = s.y / 2, z = s.z / 2;
  // Vertices: bottom 4, top-back 2 (+Z only).
  const v = {
    bfl: [-x, -y, -z], bfr: [x, -y, -z], // bottom front (-Z) left/right
    bbl: [-x, -y, z], bbr: [x, -y, z],   // bottom back (+Z)
    tbl: [-x, y, z], tbr: [x, y, z],     // top back edge
  } as const;
  // Non-indexed triangles with explicit winding (CCW from outside).
  const tris: (keyof typeof v)[][] = [
    // bottom, normal -Y
    ['bfl', 'bfr', 'bbr'], ['bfl', 'bbr', 'bbl'],
    // back, normal +Z
    ['bbl', 'bbr', 'tbr'], ['bbl', 'tbr', 'tbl'],
    // slope: from front-bottom edge up to top-back edge, normal -Z/+Y
    ['bfl', 'tbl', 'tbr'], ['bfl', 'tbr', 'bfr'],
    // left side (-X) triangle
    ['bfl', 'bbl', 'tbl'],
    // right side (+X) triangle
    ['bfr', 'tbr', 'bbr'],
  ];
  const positions: number[] = [];
  for (const tri of tris) {
    for (const key of tri) positions.push(...v[key]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals(); // non-indexed => flat face normals
  return geo;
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
      return {
        geometry: new THREE.BoxGeometry(s.x, s.y, s.z),
        kind: 'CornerWedgeFallback',
        warning: 'CornerWedge rendered as fallback box (explicit T04 fallback)',
      };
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
