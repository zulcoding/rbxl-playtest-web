import * as THREE from 'three';

/**
 * Procedural block avatar (T05): classic blocky proportions inside
 * the exact 2x5x2 physics AABB (origin at AABB center, facing -Z).
 * Legs 1.5 + torso 2.0 + head 1.5 = 5 tall; torso 1.2 wide + arms
 * 0.4 each side = 2 wide. No skinning (cut list v1).
 */
export function buildAvatar(): THREE.Group {
  const group = new THREE.Group();
  group.name = '__avatar';

  const mat = (color: number) =>
    new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 });
  const yellow = mat(0xf5cd30);
  const blue = mat(0x0d69ac);
  const green = mat(0xa4bd47);
  const black = mat(0x1b1b1b);

  const box = (
    name: string, w: number, h: number, d: number,
    x: number, y: number, z: number, material: THREE.Material,
  ) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.name = name;
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  // Legs: y in [-2.5, -1.0]
  box('LeftLeg', 0.55, 1.5, 0.9, -0.3, -1.75, 0, green);
  box('RightLeg', 0.55, 1.5, 0.9, 0.3, -1.75, 0, green);
  // Torso: y in [-1.0, 1.0]
  box('Torso', 1.2, 2.0, 0.9, 0, 0, 0, blue);
  // Arms: x in [-1.0, -0.6] and [0.6, 1.0], y in [-1.0, 1.0]
  box('LeftArm', 0.4, 2.0, 0.9, -0.8, 0, 0, yellow);
  box('RightArm', 0.4, 2.0, 0.9, 0.8, 0, 0, yellow);
  // Head: y in [1.0, 2.5]
  box('Head', 1.2, 1.5, 1.1, 0, 1.75, 0, yellow);
  // Face on -Z side: eyes + smile, slightly proud of the head surface.
  box('LeftEye', 0.14, 0.22, 0.04, -0.28, 1.95, -0.56, black);
  box('RightEye', 0.14, 0.22, 0.04, 0.28, 1.95, -0.56, black);
  box('Smile', 0.5, 0.08, 0.04, 0, 1.55, -0.56, black);

  return group;
}

/** World AABB extents of the avatar group (test: exactly 2x5x2). */
export function avatarExtents(group: THREE.Group): THREE.Vector3 {
  return new THREE.Box3().setFromObject(group).getSize(new THREE.Vector3());
}
