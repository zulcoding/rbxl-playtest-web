import * as THREE from 'three';

/**
 * Rig blok R6 prosedural (V6, issue #18): 6 kotak — Head, Torso,
 * LeftArm, RightArm, LeftLeg, RightLeg — persis 72 segitiga per
 * karakter (6 x BoxGeometry 12). Wajah dan aksesori sederhana
 * (cap/scarf) digambar sebagai tekstur prosedural di muka kotak,
 * bukan geometri tambahan, jadi budget tidak naik dan siluet
 * 2x5x2 (origin di tengah AABB fisika, menghadap -Z) tetap sama
 * seperti avatar T05. Tanpa skinning (cut list v1): tiap anggota
 * berputar di pivot bahu/pinggulnya.
 *
 * Animasi prosedural idle/walk/jump digerakkan kecepatan nyata
 * karakter (player: controller; NPC: delta posisi anchor), bukan
 * AnimationTrack cloud.
 */

export interface BodyColors {
  head: THREE.ColorRepresentation;
  torso: THREE.ColorRepresentation;
  leftArm: THREE.ColorRepresentation;
  rightArm: THREE.ColorRepresentation;
  leftLeg: THREE.ColorRepresentation;
  rightLeg: THREE.ColorRepresentation;
}

/** Warna klasik noob Roblox (kuning/biru/hijau). */
export const DEFAULT_BODY_COLORS: BodyColors = {
  head: 0xf5cd30,
  torso: 0x0d69ac,
  leftArm: 0xf5cd30,
  rightArm: 0xf5cd30,
  leftLeg: 0xa4bd47,
  rightLeg: 0xa4bd47,
};

export type AccessoryKind = 'none' | 'cap' | 'scarf';

export interface AvatarOptions {
  colors?: Partial<BodyColors>;
  accessory?: AccessoryKind;
  accessoryColor?: THREE.ColorRepresentation;
}

export type CharacterPose = 'idle' | 'walk' | 'jump';

export interface CharacterMotion {
  /** Kecepatan horizontal stud/dtk. */
  speed: number;
  grounded: boolean;
  /** Kecepatan vertikal stud/dtk (positif naik). */
  verticalSpeed?: number;
}

/** Budget gate V6: segitiga per karakter. */
export const CHARACTER_TRIANGLE_BUDGET = 72;

const LIMB_NAMES = ['Head', 'Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg'] as const;
export type LimbName = (typeof LIMB_NAMES)[number];

/** Tekstur wajah 16x16: mata + senyum di atas warna kepala. */
function faceTexture(head: THREE.Color): THREE.DataTexture {
  const S = 16;
  const data = new Uint8Array(S * S * 4);
  const srgb = head.clone().convertLinearToSRGB();
  const base = [Math.round(srgb.r * 255), Math.round(srgb.g * 255), Math.round(srgb.b * 255)];
  for (let i = 0; i < S * S; i++) {
    data[i * 4] = base[0]!; data[i * 4 + 1] = base[1]!; data[i * 4 + 2] = base[2]!; data[i * 4 + 3] = 255;
  }
  const px = (x: number, y: number) => {
    if (x < 0 || x >= S || y < 0 || y >= S) return;
    const o = (y * S + x) * 4;
    data[o] = 27; data[o + 1] = 27; data[o + 2] = 27; data[o + 3] = 255;
  };
  // DataTexture baris 0 = bawah (flipY default false untuk DataTexture
  // di three; UV BoxGeometry muka -Z: v=0 bawah). Mata di y~10,
  // senyum melengkung y 4..6 — penanda arah depan yang terbaca agent.
  for (const ex of [4, 10]) for (let dy = 0; dy < 3; dy++) { px(ex, 9 + dy); px(ex + 1, 9 + dy); }
  for (let x = 5; x <= 10; x++) px(x, x === 5 || x === 10 ? 6 : 5);
  const tex = new THREE.DataTexture(data, S, S);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Tekstur aksesori: pita warna di bagian atas (cap) / leher (scarf). */
function bandTexture(base: THREE.Color, band: THREE.Color, bandFromTop: number): THREE.DataTexture {
  const S = 16;
  const data = new Uint8Array(S * S * 4);
  const to255 = (c: THREE.Color) => {
    const s = c.clone().convertLinearToSRGB();
    return [Math.round(s.r * 255), Math.round(s.g * 255), Math.round(s.b * 255)];
  };
  const b = to255(base);
  const a = to255(band);
  for (let y = 0; y < S; y++) {
    const c = y >= S - bandFromTop ? a : b;
    for (let x = 0; x < S; x++) {
      const o = (y * S + x) * 4;
      data[o] = c[0]!; data[o + 1] = c[1]!; data[o + 2] = c[2]!; data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function limbMaterial(color: THREE.ColorRepresentation): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 });
}

/**
 * Rig satu karakter. `group` origin = tengah AABB 2x5x2.
 * update() memajukan fase + blend pose; aman dipanggil dt=0.
 */
export class CharacterRig {
  readonly group = new THREE.Group();
  private pivots = new Map<LimbName, THREE.Group>();
  private phase = 0;
  private time = 0;
  /** Bobot pose ter-blend 0..1 (walk/jump), idle = sisanya. */
  private walkBlend = 0;
  private jumpBlend = 0;
  pose: CharacterPose = 'idle';

  constructor(options: AvatarOptions = {}) {
    const colors: BodyColors = { ...DEFAULT_BODY_COLORS, ...options.colors };
    const accessory = options.accessory ?? 'none';
    const accessoryColor = new THREE.Color(options.accessoryColor ?? 0xc4281c);
    this.group.name = '__character';

    const addLimb = (
      name: LimbName, w: number, h: number, d: number,
      pivotX: number, pivotY: number, meshY: number,
      material: THREE.Material | THREE.Material[],
    ) => {
      const pivot = new THREE.Group();
      pivot.name = `${name}Pivot`;
      pivot.position.set(pivotX, pivotY, 0);
      pivot.userData.baseY = pivotY;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.name = name;
      mesh.position.y = meshY;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      pivot.add(mesh);
      this.group.add(pivot);
      this.pivots.set(name, pivot);
    };

    const headColor = new THREE.Color(colors.head);
    // Material array BoxGeometry: [+x,-x,+y,-y,+z,-z]; wajah di -z.
    const headSide = accessory === 'cap'
      ? new THREE.MeshStandardMaterial({ map: bandTexture(headColor, accessoryColor, 5), roughness: 0.85, metalness: 0 })
      : limbMaterial(colors.head);
    const headTop = accessory === 'cap' ? limbMaterial(accessoryColor) : limbMaterial(colors.head);
    const headFace = new THREE.MeshStandardMaterial({ map: faceTexture(headColor), roughness: 0.85, metalness: 0 });
    addLimb('Head', 1.2, 1.5, 1.1, 0, 1.0, 0.75,
      [headSide, headSide, headTop, limbMaterial(colors.head), headSide, headFace]);

    const torsoColor = new THREE.Color(colors.torso);
    const torsoMat = accessory === 'scarf'
      ? new THREE.MeshStandardMaterial({ map: bandTexture(torsoColor, accessoryColor, 3), roughness: 0.85, metalness: 0 })
      : limbMaterial(colors.torso);
    addLimb('Torso', 1.2, 2.0, 0.9, 0, 0, 0, torsoMat);
    // Bahu di y=1.0 (atas torso), lengan menggantung ke y=-1.0.
    addLimb('LeftArm', 0.4, 2.0, 0.9, -0.8, 1.0, -1.0, limbMaterial(colors.leftArm));
    addLimb('RightArm', 0.4, 2.0, 0.9, 0.8, 1.0, -1.0, limbMaterial(colors.rightArm));
    // Pinggul di y=-1.0, kaki ke y=-2.5.
    addLimb('LeftLeg', 0.55, 1.5, 0.9, -0.3, -1.0, -0.75, limbMaterial(colors.leftLeg));
    addLimb('RightLeg', 0.55, 1.5, 0.9, 0.3, -1.0, -0.75, limbMaterial(colors.rightLeg));

    this.group.userData.rig = this;
    this.group.userData.triangleCount = CHARACTER_TRIANGLE_BUDGET;
    this.applyPose();
  }

  /** Mesh satu anggota (tes/warna runtime). */
  limb(name: LimbName): THREE.Mesh {
    return this.pivots.get(name)!.children[0] as THREE.Mesh;
  }

  /** Rotasi pivot X satu anggota (tes pose). */
  limbRotationX(name: LimbName): number {
    return this.pivots.get(name)!.rotation.x;
  }

  update(dt: number, motion: CharacterMotion): void {
    const step = Math.min(Math.max(dt, 0), 0.25);
    this.time += step;
    const speed = Math.abs(motion.speed);
    const airborne = !motion.grounded;
    this.pose = airborne ? 'jump' : speed > 0.5 ? 'walk' : 'idle';
    // Fase jalan sebanding jarak tempuh: satu siklus ~3.2 stud
    // (langkah R6), jadi kaki tidak selip di WalkSpeed berapa pun.
    if (!airborne && speed > 0.5) this.phase += (speed * step / 3.2) * Math.PI * 2;
    const blend = (current: number, target: number) =>
      current + (target - current) * (1 - Math.exp(-step * 12));
    this.walkBlend = blend(this.walkBlend, this.pose === 'walk' ? 1 : 0);
    this.jumpBlend = blend(this.jumpBlend, airborne ? 1 : 0);
    this.applyPose(motion.verticalSpeed ?? 0);
  }

  private applyPose(verticalSpeed = 0): void {
    const swing = Math.sin(this.phase) * 0.85 * this.walkBlend;
    const idleSway = Math.sin(this.time * 1.6) * 0.05 * (1 - this.walkBlend) * (1 - this.jumpBlend);
    const jump = this.jumpBlend;
    const rising = verticalSpeed > 1 ? 1 : 0;
    const set = (name: LimbName, x: number, z = 0) => {
      const pivot = this.pivots.get(name)!;
      pivot.rotation.x = x;
      pivot.rotation.z = z;
    };
    // Jalan: lengan & kaki berlawanan fase (kiri depan = kanan belakang).
    // Lompat: lengan ke atas-belakang, kaki terbelah depan-belakang.
    set('LeftArm', -swing + idleSway - jump * (2.4 + rising * 0.4), jump * 0.35);
    set('RightArm', swing - idleSway - jump * (2.4 + rising * 0.4), -jump * 0.35);
    set('LeftLeg', swing - jump * 0.55);
    set('RightLeg', -swing + jump * 0.45);
    set('Head', Math.sin(this.phase * 2) * 0.04 * this.walkBlend - jump * 0.12);
    set('Torso', 0.06 * this.walkBlend - jump * 0.08);
    // Bob jalan + napas idle; kaki tetap di dalam AABB saat idle
    // (bob idle hanya torso ke atas lewat grup anak? — grup utuh
    // digeser kecil, siluet tetap, kaki melayang <=0.03 stud).
    const bob = Math.abs(Math.cos(this.phase)) * 0.09 * this.walkBlend
      + Math.sin(this.time * 1.6) * 0.02 * (1 - this.walkBlend) * (1 - jump);
    for (const pivot of this.pivots.values()) {
      pivot.position.y = (pivot.userData.baseY as number) + bob;
    }
  }
}

/** Bangun grup avatar R6 (player/NPC sama). */
export function buildAvatar(options: AvatarOptions = {}): THREE.Group {
  const rig = new CharacterRig(options);
  rig.group.name = '__avatar';
  return rig.group;
}

/** Rig dari grup buildAvatar/CharacterRig, bila ada. */
export function rigOf(group: THREE.Object3D): CharacterRig | null {
  return (group.userData.rig as CharacterRig | undefined) ?? null;
}

/** Majukan animasi grup karakter; no-op bila bukan rig V6. */
export function animateCharacter(group: THREE.Object3D, dt: number, motion: CharacterMotion): void {
  rigOf(group)?.update(dt, motion);
}

/** Hitung segitiga nyata semua mesh di grup (gate <=72). */
export function characterTriangleCount(group: THREE.Object3D): number {
  let tris = 0;
  group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo = obj.geometry as THREE.BufferGeometry;
    const index = geo.getIndex();
    tris += (index ? index.count : geo.getAttribute('position').count) / 3;
  });
  return tris;
}

/** World AABB extents of the avatar group (test: exactly 2x5x2). */
export function avatarExtents(group: THREE.Group): THREE.Vector3 {
  return new THREE.Box3().setFromObject(group).getSize(new THREE.Vector3());
}
