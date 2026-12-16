import * as THREE from 'three';
import { applyClothingUv, clothingMaterial, clothingRect, type ClothingKind } from './clothing';

/**
 * Rig blok R6 prosedural (V6, issue #18): 6 kotak — Head, Torso,
 * LeftArm, RightArm, LeftLeg, RightLeg — persis 72 segitiga per
 * karakter dasar (6 x BoxGeometry 12). Wajah dan aksesori sederhana
 * (cap/scarf) digambar sebagai tekstur prosedural di muka kotak,
 * bukan geometri tambahan. Handle, graphic, dan blob dihitung terpisah; siluet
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

export type ContactShadowTier = 'off' | 'standard' | 'desktop';
export interface AccessoryHandleSpec {
  id: string; size: THREE.Vector3; color: THREE.ColorRepresentation;
  materialName?: string; material?: THREE.MeshStandardMaterial; transparency?: number;
  target: 'Head' | 'Torso'; offset: THREE.Vector3; rotation?: THREE.Quaternion;
  meshObject?: THREE.Object3D;
}
export interface AvatarOptions {
  shirtTexture?: THREE.Texture;
  pantsTexture?: THREE.Texture;
  graphicTexture?: THREE.Texture;
  faceDecalPresent?: boolean;
  contactShadow?: boolean | ContactShadowTier;
  accessories?: AccessoryHandleSpec[];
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

/** Tekstur wajah 64x64: mata + senyum di atas warna kepala. */
function faceTexture(head: THREE.Color): THREE.DataTexture {
  const S = 64;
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
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const eyes = [16, 48].some((cx) => ((x - cx) / 3.5) ** 2 + ((y - 40) / 6) ** 2 <= 1);
    const smile = Math.abs(x - 32) <= 16 && Math.abs(y - (17 + ((x - 32) / 16) ** 2 * 9)) < 1.5;
    if (eyes || smile) px(x, y);
  }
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
export function disposeAvatarTexture(texture: THREE.Texture): void {
  texture.dispose();
  (texture.image as { close?: () => void } | undefined)?.close?.();
}

/** Lepas holder aksesori yang sudah terlepas dari rig (destroy/dispose scene). */
export function disposeAccessoryHolder(root: THREE.Object3D): void {
  disposeMeshTree(root);
}

function disposeMeshTree(root: THREE.Object3D): void {
  const geometry = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    geometry.add(obj.geometry);
    for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) materials.add(mat);
  });
  for (const mat of materials) {
    for (const value of Object.values(mat)) if (value instanceof THREE.Texture && !value.userData.roplaySharedTexture) textures.add(value);
    mat.dispose();
  }
  for (const tex of textures) disposeAvatarTexture(tex);
  for (const geo of geometry) geo.dispose();
}

export class CharacterRig {
  disposed = false;
  private readonly garments = new Map<ClothingKind, THREE.Texture>();
  /** Tekstur pakaian/graphic pinjaman: pemiliknya entri scene, rig tidak men-dispose-nya. */
  private readonly borrowedTextures = new WeakSet<THREE.Texture>();
  private readonly baseMaterials = new Map<LimbName, THREE.Material | THREE.Material[]>();
  private readonly body = new Map<LimbName, THREE.Color>();
  private readonly accessories = new Map<string, THREE.Object3D>();
  private graphic: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private blob: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  private shadowTier: ContactShadowTier = 'off';
  private shadowHeight: number | null = 0;
  private plainFace: THREE.MeshStandardMaterial;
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
      this.baseMaterials.set(name, material);
      const key = name[0]!.toLowerCase() + name.slice(1) as keyof BodyColors;
      this.body.set(name, new THREE.Color(colors[key]));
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
    this.plainFace = limbMaterial(headColor);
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
    this.setContactShadowTier(options.contactShadow === true ? 'standard' : options.contactShadow || 'off');
    if (options.shirtTexture) this.setClothing('shirt', options.shirtTexture);
    if (options.pantsTexture) this.setClothing('pants', options.pantsTexture);
    if (options.graphicTexture) this.setGraphic(options.graphicTexture);
    if (options.faceDecalPresent) this.setFaceDecalPresent(true);
    for (const spec of options.accessories ?? []) this.addAccessory(spec);
  }

  /**
   * Pasang tekstur pakaian. `borrowed=true`: kepemilikan tetap di
   * pemanggil (entri pakaian scene) — tekstur yang kalah slot,
   * dipindah, atau dilepas dari rig TIDAK di-dispose rig, supaya
   * bisa tampil lagi saat terpilih kembali (Dot PR65 loop2).
   * Tanpa flag, rig pemiliknya dan men-dispose saat diganti/dikosongkan.
   */
  setClothing(kind: ClothingKind, texture: THREE.Texture | null, borrowed = false): void {
    const old = this.garments.get(kind);
    if (texture) {
      if (borrowed) this.borrowedTextures.add(texture); else this.borrowedTextures.delete(texture);
    }
    if (texture === old || (!texture && !old)) return;
    if (texture) this.garments.set(kind, texture); else this.garments.delete(kind);
    for (const name of LIMB_NAMES) if (clothingRect(kind, name, 'front') && this.pivots.get(name)!.children[0]?.name === name) this.refreshClothing(name);
    if (old && !this.borrowedTextures.has(old)
      && ![...this.garments.values()].includes(old) && this.graphic?.material.map !== old) disposeAvatarTexture(old);
  }

  private refreshClothing(name: LimbName): void {
    const mesh = this.limb(name);
    const old = mesh.geometry as THREE.BoxGeometry;
    const { width, height, depth } = old.parameters;
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const base = this.baseMaterials.get(name)! as THREE.MeshStandardMaterial;
    const prior = mesh.material as THREE.MeshStandardMaterial;
    const color = this.body.get(name)!;
    const kind = (['shirt', 'pants'] as const).find((kind) => this.garments.has(kind) && clothingRect(kind, name, 'front'));
    let material = base;
    if (kind) {
      applyClothingUv(geometry, kind, name);
      material = clothingMaterial(kind, name, color, this.garments.get(kind)!,
        kind === 'shirt' && name === 'Torso' ? this.garments.get('pants') : undefined);
    }
    material.opacity = prior.opacity; material.transparent = prior.transparent; material.depthWrite = prior.depthWrite;
    if (prior !== base) prior.dispose();
    old.dispose(); mesh.geometry = geometry; mesh.material = material;
  }

  /** Sama seperti setClothing: `borrowed=true` berarti rig tidak men-dispose teksturnya. */
  setGraphic(texture: THREE.Texture | null, borrowed = false): void {
    if (texture) {
      if (borrowed) this.borrowedTextures.add(texture); else this.borrowedTextures.delete(texture);
    }
    const old = this.graphic;
    if (old?.material.map === texture) return;
    if (old) {
      const map = old.material.map;
      old.removeFromParent(); old.geometry.dispose(); old.material.dispose();
      if (map && !this.borrowedTextures.has(map)
        && ![...this.garments.values()].includes(map)) disposeAvatarTexture(map);
      this.graphic = null;
    }
    if (!texture) return;
    const graphic = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), new THREE.MeshStandardMaterial({
      map: texture, transparent: true, depthWrite: false, alphaTest: 0.005, roughness: 1,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    graphic.rotation.y = Math.PI; graphic.position.set(0, 0.38, -0.453);
    graphic.receiveShadow = true;
    graphic.name = 'ShirtGraphic'; graphic.userData.baseOpacity = 1;
    this.pivots.get('Torso')!.add(graphic); this.graphic = graphic;
  }

  setBodyColor(name: LimbName, color: THREE.Color): void {
    this.body.get(name)?.copy(color);
    const base = this.baseMaterials.get(name);
    if (base && !Array.isArray(base) && base instanceof THREE.MeshStandardMaterial) base.color.copy(color);
  }

  setFaceDecalPresent(present: boolean): void {
    const mesh = this.pivots.get('Head')!.children.find((child) => child.name === 'Head') as THREE.Mesh | undefined;
    if (!mesh) return;
    const mats = [...this.baseMaterials.get('Head')! as THREE.Material[]];
    mats[5] = present ? this.plainFace : mats[5]!;
    mesh.material = mats;
  }

  addAccessory(spec: AccessoryHandleSpec): THREE.Object3D {
    this.removeAccessory(spec.id);
    const holder = new THREE.Group();
    holder.name = `AccessoryHandle:${spec.id}`;
    holder.userData.accessoryId = spec.id;
    holder.position.copy(this.limb(spec.target).position).add(spec.offset);
    if (spec.rotation) holder.quaternion.copy(spec.rotation);
    holder.add(spec.meshObject ?? new THREE.Mesh(new THREE.BoxGeometry(...spec.size.toArray()), spec.material ?? limbMaterial(spec.color)));
    holder.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = obj.receiveShadow = true;
      if (spec.transparency !== undefined) for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        mat.opacity = 1 - THREE.MathUtils.clamp(spec.transparency, 0, 1);
        mat.transparent = mat.opacity < 1; mat.depthWrite = !mat.transparent;
      }
    });
    this.pivots.get(spec.target)!.add(holder); this.accessories.set(spec.id, holder);
    return holder;
  }

  removeAccessory(id: string): void {
    const obj = this.accessories.get(id);
    if (!obj) return;
    obj.removeFromParent(); disposeMeshTree(obj); this.accessories.delete(id);
  }

  /**
   * Lepas holder dari rig TANPA dispose (Accessory pindah rig /
   * detach ke Workspace, Dot PR65 loop2): geometri/material/mesh
   * tetap milik entri aksesori dan bisa dipasang lagi persis.
   */
  detachAccessory(id: string): THREE.Object3D | undefined {
    const obj = this.accessories.get(id);
    if (!obj) return undefined;
    obj.removeFromParent(); this.accessories.delete(id);
    return obj;
  }

  /** Pasang holder yang sudah ada (hasil detachAccessory) ke pivot rig ini. */
  attachAccessory(id: string, target: 'Head' | 'Torso', holder: THREE.Object3D): THREE.Object3D {
    if (this.accessories.get(id) === holder) return holder;
    this.removeAccessory(id);
    holder.removeFromParent();
    this.pivots.get(target)!.add(holder); this.accessories.set(id, holder);
    return holder;
  }

  setContactShadowTier(tier: ContactShadowTier): void {
    if (tier === this.shadowTier) return;
    this.shadowTier = tier;
    if (this.blob) { this.blob.removeFromParent(); disposeMeshTree(this.blob); this.blob = null; }
    if (tier === 'off') return;
    const size = tier === 'desktop' ? 128 : 64;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const d = Math.hypot((2 * x + 1) / size - 1, (2 * y + 1) / size - 1);
      data[(y * size + x) * 4 + 3] = Math.round(255 * Math.max(0, 1 - d * d) ** 0.8);
    }
    const map = new THREE.DataTexture(data, size, size); map.magFilter = THREE.LinearFilter; map.needsUpdate = true;
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }));
    blob.rotation.x = -Math.PI / 2;
    blob.renderOrder = 1;
    blob.userData.contactShadow = true; blob.userData.baseOpacity = tier === 'desktop' ? 0.5 : 0.45;
    this.group.add(blob); this.blob = blob;
    this.updateContactShadow(this.shadowHeight);
  }

  updateContactShadow(height: number | null): void {
    this.shadowHeight = height;
    if (!this.blob) return;
    this.blob.visible = height !== null && height <= 12;
    if (height === null) return;
    const h = Math.max(0, height);
    this.blob.position.y = -2.5 - h + 0.03;
    this.blob.material.opacity = this.blob.userData.baseOpacity * Math.max(0, 1 - h / 10);
    this.blob.scale.setScalar(1 + Math.min(h, 6) * 0.06);
  }

  removeLimb(name: LimbName): void {
    const pivot = this.pivots.get(name)!;
    const mesh = pivot.children.find((child) => child.name === name) as THREE.Mesh | undefined;
    if (!mesh) return;
    const base = this.baseMaterials.get(name)!;
    const current = mesh.material as THREE.Material;
    if (name === 'Head') {
      mesh.material = base;
      this.plainFace.dispose();
    } else if (current !== base) {
      current.dispose(); // Map pakaian milik rig, bukan anggota ini.
      mesh.material = base;
    }
    mesh.removeFromParent();
    disposeMeshTree(mesh);
    this.baseMaterials.delete(name);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.setGraphic(null); this.setClothing('shirt', null); this.setClothing('pants', null);
    const head = this.pivots.get('Head')!.children.find((child) => child.name === 'Head');
    if (head) { this.setFaceDecalPresent(false); this.plainFace.dispose(); }
    disposeMeshTree(this.group);
    this.group.clear(); this.accessories.clear();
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

/** Hitung segitiga nyata semua mesh di grup (badan 72, tambahan dihitung). */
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
  const rig = rigOf(group);
  if (!rig || rig.disposed) return new THREE.Box3().setFromObject(group).getSize(new THREE.Vector3());
  const bounds = new THREE.Box3();
  group.updateWorldMatrix(true, true);
  for (const limb of LIMB_NAMES) {
    const mesh = rig.limb(limb);
    if (mesh?.name === limb) bounds.expandByObject(mesh);
  }
  return bounds.getSize(new THREE.Vector3());
}
