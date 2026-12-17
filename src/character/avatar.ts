import * as THREE from 'three';
import {
  applyClothingUv, clothingMaterial, clothingRect, setClothingBodyColor,
  type ClothingKind,
} from './clothing';

/**
 * Rig blok prosedural R6 (V6, issue #18) dan R15 (ADR-0045).
 * R6: 6 kotak — Head, Torso, LeftArm, RightArm, LeftLeg, RightLeg —
 * persis 72 segitiga. R15: 15 kotak bersendi bersarang
 * (LowerTorso -> UpperTorso -> Head/lengan; LowerTorso -> kaki;
 * bahu-siku-pergelangan dan pinggul-lutut-pergelangan kaki) —
 * persis 180 segitiga. Keduanya tinggi 5 stud, origin di tengah
 * AABB fisika 2x5x2, menghadap -Z, tanpa skinning: tiap segmen
 * berputar di pivot sendinya. Wajah dan aksesori sederhana
 * (cap/scarf) adalah tekstur prosedural di muka kotak, bukan
 * geometri tambahan. Handle, graphic, dan blob dihitung terpisah.
 *
 * Animasi prosedural idle/walk/jump digerakkan kecepatan nyata
 * karakter (player: controller; NPC: delta posisi anchor);
 * AnimationTrack lokal (ADR-0052) menimpa pose prosedural per
 * anggota sebanding coverage bobotnya. R15 menambah tekukan siku/lutut yang
 * berlawanan fase dengan ayunan bahu/pinggul saat jalan, tekukan
 * ringan saat idle, dan pose lompat bersegmen.
 */

export interface BodyColors {
  head: THREE.ColorRepresentation;
  torso: THREE.ColorRepresentation;
  leftArm: THREE.ColorRepresentation;
  rightArm: THREE.ColorRepresentation;
  leftLeg: THREE.ColorRepresentation;
  rightLeg: THREE.ColorRepresentation;
}
export type BodyColorKey = keyof BodyColors;

/** Warna klasik noob Roblox (kuning/biru/hijau). */
export const DEFAULT_BODY_COLORS: BodyColors = {
  head: 0xf5cd30,
  torso: 0x0d69ac,
  leftArm: 0xf5cd30,
  rightArm: 0xf5cd30,
  leftLeg: 0xa4bd47,
  rightLeg: 0xa4bd47,
};

export type RigType = 'R6' | 'R15';
export type AccessoryKind = 'none' | 'cap' | 'scarf';
export type ContactShadowTier = 'off' | 'standard' | 'desktop';

export const R6_LIMB_NAMES = [
  'Head', 'Torso', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg',
] as const;
export const R15_LIMB_NAMES = [
  'Head', 'UpperTorso', 'LowerTorso',
  'LeftUpperArm', 'LeftLowerArm', 'LeftHand',
  'RightUpperArm', 'RightLowerArm', 'RightHand',
  'LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot',
  'RightUpperLeg', 'RightLowerLeg', 'RightFoot',
] as const;
export type LimbName =
  | (typeof R6_LIMB_NAMES)[number] | (typeof R15_LIMB_NAMES)[number];

/** Grup BodyColors tiap anggota: segmen R15 berbagi grup R6-nya. */
export const PART_COLOR_KEY: Record<LimbName, BodyColorKey> = {
  Head: 'head', Torso: 'torso', UpperTorso: 'torso', LowerTorso: 'torso',
  LeftArm: 'leftArm', LeftUpperArm: 'leftArm', LeftLowerArm: 'leftArm',
  LeftHand: 'leftArm',
  RightArm: 'rightArm', RightUpperArm: 'rightArm', RightLowerArm: 'rightArm',
  RightHand: 'rightArm',
  LeftLeg: 'leftLeg', LeftUpperLeg: 'leftLeg', LeftLowerLeg: 'leftLeg',
  LeftFoot: 'leftLeg',
  RightLeg: 'rightLeg', RightUpperLeg: 'rightLeg', RightLowerLeg: 'rightLeg',
  RightFoot: 'rightLeg',
};

/**
 * Proporsi + sendi R15 (ADR-0045): ukuran kotak dan nama sendi
 * pivotnya. Tinggi total persis 5 (kaki -2,5, kepala +2,5);
 * lebar total 2,11 (lengan di luar torso 1,35); kedalaman ~1,0.
 * Fisika controller tetap AABB 2x5x2 untuk kedua rig.
 */
export const R15_PART_SPECS: Record<
  (typeof R15_LIMB_NAMES)[number],
  { size: readonly [number, number, number]; joint: string }
> = {
  Head: { size: [1.2, 1.2, 1.1], joint: 'Neck' },
  UpperTorso: { size: [1.35, 1.25, 0.9], joint: 'Waist' },
  LowerTorso: { size: [1.2, 0.5, 0.85], joint: 'Root' },
  LeftUpperArm: { size: [0.38, 0.7, 0.85], joint: 'LeftShoulder' },
  LeftLowerArm: { size: [0.36, 0.65, 0.8], joint: 'LeftElbow' },
  LeftHand: { size: [0.36, 0.45, 0.8], joint: 'LeftWrist' },
  RightUpperArm: { size: [0.38, 0.7, 0.85], joint: 'RightShoulder' },
  RightLowerArm: { size: [0.36, 0.65, 0.8], joint: 'RightElbow' },
  RightHand: { size: [0.36, 0.45, 0.8], joint: 'RightWrist' },
  LeftUpperLeg: { size: [0.55, 0.75, 0.85], joint: 'LeftHip' },
  LeftLowerLeg: { size: [0.5, 0.75, 0.8], joint: 'LeftKnee' },
  LeftFoot: { size: [0.52, 0.4, 0.95], joint: 'LeftAnkle' },
  RightUpperLeg: { size: [0.55, 0.75, 0.85], joint: 'RightHip' },
  RightLowerLeg: { size: [0.5, 0.75, 0.8], joint: 'RightKnee' },
  RightFoot: { size: [0.52, 0.4, 0.95], joint: 'RightAnkle' },
};

export interface AccessoryHandleSpec {
  id: string; size: THREE.Vector3; color: THREE.ColorRepresentation;
  materialName?: string; material?: THREE.MeshStandardMaterial; transparency?: number;
  target: 'Head' | 'Torso'; offset: THREE.Vector3; rotation?: THREE.Quaternion;
  meshObject?: THREE.Object3D;
}
export interface AvatarOptions {
  rigType?: RigType;
  shirtTexture?: THREE.Texture;
  pantsTexture?: THREE.Texture;
  graphicTexture?: THREE.Texture;
  /** Tekstur wajah lokal langsung di muka Head (player, ADR-0045). */
  faceTexture?: THREE.Texture;
  faceDecalPresent?: boolean;
  contactShadow?: boolean | ContactShadowTier;
  accessories?: AccessoryHandleSpec[];
  colors?: Partial<BodyColors>;
  /** Warna per-anggota authored (menang atas grup BodyColors-nya
   *  hanya bila BodyColors tidak ada; scene yang memutuskan). */
  partColors?: Partial<Record<LimbName, THREE.ColorRepresentation>>;
  /** Warna dasar tanpa BodyColors: tujuan revert saat objek
   *  BodyColors runtime di-Destroy. Default = colors. */
  baseColors?: Partial<BodyColors>;
  /** Warna dasar per-anggota authored: tujuan revert per segmen
   *  saat BodyColors dilepas (bukan warna representatif grup). */
  basePartColors?: Partial<Record<LimbName, THREE.ColorRepresentation>>;
  accessory?: AccessoryKind;
  accessoryColor?: THREE.ColorRepresentation;
}

export type CharacterPose = 'idle' | 'walk' | 'jump';

/** Pose AnimationTrack lokal per anggota (ADR-0052): kuaternion +
 * offset posisi pivot sendi, coverage 0..1 = seberapa penuh pose
 * ini menggantikan pose prosedural anggota tersebut. */
export interface AnimationPoseSample {
  quaternion: THREE.Quaternion;
  position: THREE.Vector3;
  coverage: number;
}

export interface CharacterMotion {
  /** Kecepatan horizontal stud/dtk. */
  speed: number;
  grounded: boolean;
  /** Kecepatan vertikal stud/dtk (positif naik). */
  verticalSpeed?: number;
}

/** Budget segitiga badan per rig (tanpa Handle/graphic/blob). */
export const CHARACTER_TRIANGLE_BUDGET = 72;
export const R15_CHARACTER_TRIANGLE_BUDGET = 180;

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
    // Registry mesh scene memiliki visual Handle pengganti, bukan rig.
    if (!(obj instanceof THREE.Mesh) || obj.userData.meshRegistryOwned) return;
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

interface OpacityState { opacity: number; transparent: boolean; depthWrite: boolean }

export class CharacterRig {
  disposed = false;
  rigType: RigType;
  private readonly garments = new Map<ClothingKind, THREE.Texture>();
  /** Tekstur pakaian/graphic/wajah pinjaman: pemiliknya entri scene,
   *  rig tidak men-dispose-nya. */
  private readonly borrowedTextures = new WeakSet<THREE.Texture>();
  private readonly baseMaterials = new Map<LimbName, THREE.Material | THREE.Material[]>();
  private readonly body = new Map<LimbName, THREE.Color>();
  private readonly accessories = new Map<string, THREE.Object3D>();
  private readonly accessorySpecs = new Map<string, AccessoryHandleSpec>();
  private graphic: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private graphicTexture: THREE.Texture | null = null;
  private blob: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  private shadowTier: ContactShadowTier = 'off';
  private shadowHeight: number | null = 0;
  private plainFace!: THREE.MeshStandardMaterial;
  private headFaceMat!: THREE.MeshStandardMaterial;
  private proceduralFace: THREE.DataTexture | null = null;
  private faceTex: THREE.Texture | null = null;
  private facePlane: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private faceOpacity = 1;
  private headOpacity = 1;
  private torsoOpacity = 1;
  private lastVerticalSpeed = 0;
  private headSideMat: THREE.MeshStandardMaterial | null = null;
  private torsoBandMat: THREE.MeshStandardMaterial | null = null;
  private readonly lastGroupOpacity = new Map<BodyColorKey, number>();
  private readonly explicitBaseSegments = new Set<LimbName>();
  private readonly cancelledBaseSegments = new Set<LimbName>();
  private readonly groupFallbackBase = new Map<BodyColorKey, THREE.Color>();
  private suppressFallbackWrite = false;
  private readonly segmentColorCache = new Map<LimbName, THREE.Color>();
  private readonly segmentTransparency = new Map<LimbName, number>();
  private faceTint = new THREE.Color(0xffffff);
  private readonly segmentOpacity = new Map<LimbName, OpacityState>();
  private faceDecalPresentFlag = false;
  private readonly accessoryKind: AccessoryKind;
  private readonly accessoryColor: THREE.Color;
  private groupColors: BodyColors;
  private readonly baseGroupColors: BodyColors;
  private partColorOverrides = new Map<LimbName, THREE.Color>();
  private readonly basePartColors = new Map<LimbName, THREE.Color>();
  private readonly removedLimbs = new Set<LimbName>();
  readonly group = new THREE.Group();
  private pivots = new Map<LimbName, THREE.Group>();
  private phase = 0;
  private time = 0;
  /** Bobot pose ter-blend 0..1 (walk/jump), idle = sisanya. */
  private walkBlend = 0;
  private jumpBlend = 0;
  pose: CharacterPose = 'idle';
  /** Pose AnimationTrack aktif per anggota; null = prosedural murni. */
  private animationPose: Map<LimbName, AnimationPoseSample> | null = null;

  constructor(options: AvatarOptions = {}) {
    this.rigType = options.rigType ?? 'R6';
    this.groupColors = { ...DEFAULT_BODY_COLORS, ...options.colors };
    this.baseGroupColors = {
      ...DEFAULT_BODY_COLORS, ...(options.baseColors ?? options.colors),
    };
    for (const [k, v] of Object.entries(this.baseGroupColors)) {
      this.groupFallbackBase.set(k as BodyColorKey, new THREE.Color(v));
    }
    for (const [name, color] of Object.entries(options.partColors ?? {})) {
      if (color !== undefined) {
        this.partColorOverrides.set(name as LimbName, new THREE.Color(color));
        this.basePartColors.set(name as LimbName, new THREE.Color(color));
        this.explicitBaseSegments.add(name as LimbName);
      }
    }
    for (const [name, color] of Object.entries(options.basePartColors ?? {})) {
      if (color !== undefined) {
        this.basePartColors.set(name as LimbName, new THREE.Color(color));
        this.explicitBaseSegments.add(name as LimbName);
      }
    }
    this.accessoryKind = options.accessory ?? 'none';
    this.accessoryColor = new THREE.Color(options.accessoryColor ?? 0xc4281c);
    this.group.name = '__character';
    this.group.userData.rig = this;
    this.buildBody();
    this.applyPose();
    this.setContactShadowTier(options.contactShadow === true ? 'standard' : options.contactShadow || 'off');
    if (options.shirtTexture) this.setClothing('shirt', options.shirtTexture);
    if (options.pantsTexture) this.setClothing('pants', options.pantsTexture);
    if (options.graphicTexture) this.setGraphic(options.graphicTexture);
    if (options.faceTexture) this.setFaceTexture(options.faceTexture);
    if (options.faceDecalPresent) this.setFaceDecalPresent(true);
    for (const spec of options.accessories ?? []) this.addAccessory(spec);
  }

  /** Anggota rig ini (6 R6 / 15 R15), urutan kanonis. */
  partNames(): readonly LimbName[] {
    return this.rigType === 'R15' ? R15_LIMB_NAMES : R6_LIMB_NAMES;
  }

  /** Anggota jangkar transformasi NPC (Torso R6 / UpperTorso R15). */
  get anchorLimbName(): LimbName {
    return this.rigType === 'R15' ? 'UpperTorso' : 'Torso';
  }

  /** Offset Y pusat anggota jangkar dari origin grup (R6 0, R15 0,525). */
  get anchorOffsetY(): number {
    return this.rigType === 'R15' ? 0.525 : 0;
  }

  /** Tinggi kotak anggota jangkar rig (skala NPC authored). */
  get anchorHeight(): number {
    return this.rigType === 'R15' ? 1.25 : 2;
  }

  private buildBody(): void {
    const colors = this.groupColors;
    const accessory = this.accessoryKind;
    const accessoryColor = this.accessoryColor;
    const colorOf = (name: LimbName) =>
      this.partColorOverrides.get(name)
      ?? this.segmentColorCache.get(name)
      ?? new THREE.Color(colors[PART_COLOR_KEY[name]]);

    const addLimb = (
      name: LimbName, w: number, h: number, d: number,
      pivotX: number, pivotY: number, meshY: number,
      material: THREE.Material | THREE.Material[],
      parent: THREE.Group = this.group, meshZ = 0,
    ) => {
      const pivot = new THREE.Group();
      pivot.name = `${name}Pivot`;
      pivot.position.set(pivotX, pivotY, 0);
      pivot.userData.baseX = pivotX;
      pivot.userData.baseY = pivotY;
      // Bob hanya di pivot akar: pivot bersarang R15 mengikuti
      // induknya, bob ganda akan menggeser segmen dua kali.
      pivot.userData.bobRoot = parent === this.group;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.name = name;
      this.baseMaterials.set(name, material);
      this.body.set(name, colorOf(name).clone());
      mesh.position.set(0, meshY, meshZ);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      pivot.add(mesh);
      parent.add(pivot);
      this.pivots.set(name, pivot);
      return pivot;
    };

    const headColor = colorOf('Head');
    // Material array BoxGeometry: [+x,-x,+y,-y,+z,-z]; wajah di -z.
    const headSide = accessory === 'cap'
      ? new THREE.MeshStandardMaterial({ map: bandTexture(headColor, accessoryColor, 5), roughness: 0.85, metalness: 0 })
      : limbMaterial(headColor);
    this.headSideMat = accessory === 'cap' ? headSide : null;
    if (this.headSideMat) this.headSideMat.userData.accessoryMaterial = true;
    const headTop = accessory === 'cap' ? limbMaterial(accessoryColor) : limbMaterial(headColor);
    if (accessory === 'cap') headTop.userData.accessoryMaterial = true;
    this.proceduralFace = faceTexture(headColor);
    this.headFaceMat = new THREE.MeshStandardMaterial({
      map: this.proceduralFace, roughness: 0.85, metalness: 0,
    });
    this.plainFace = limbMaterial(headColor);
    const headMats = [
      headSide, headSide, headTop, limbMaterial(headColor), headSide,
      this.faceDecalPresentFlag || this.faceTex ? this.plainFace : this.headFaceMat,
    ];

    if (this.rigType === 'R6') {
      addLimb('Head', 1.2, 1.5, 1.1, 0, 1.0, 0.75, headMats);
      const torsoColor = colorOf('Torso');
      const torsoMat = accessory === 'scarf'
        ? new THREE.MeshStandardMaterial({ map: bandTexture(torsoColor, accessoryColor, 3), roughness: 0.85, metalness: 0 })
        : limbMaterial(torsoColor);
      this.torsoBandMat = accessory === 'scarf' ? torsoMat : null;
      if (this.torsoBandMat) this.torsoBandMat.userData.accessoryMaterial = true;
      addLimb('Torso', 1.2, 2.0, 0.9, 0, 0, 0, torsoMat);
      // Bahu di y=1.0 (atas torso), lengan menggantung ke y=-1.0.
      addLimb('LeftArm', 0.4, 2.0, 0.9, -0.8, 1.0, -1.0, limbMaterial(colorOf('LeftArm')));
      addLimb('RightArm', 0.4, 2.0, 0.9, 0.8, 1.0, -1.0, limbMaterial(colorOf('RightArm')));
      // Pinggul di y=-1.0, kaki ke y=-2.5.
      addLimb('LeftLeg', 0.55, 1.5, 0.9, -0.3, -1.0, -0.75, limbMaterial(colorOf('LeftLeg')));
      addLimb('RightLeg', 0.55, 1.5, 0.9, 0.3, -1.0, -0.75, limbMaterial(colorOf('RightLeg')));
    } else {
      const spec = (name: (typeof R15_LIMB_NAMES)[number]) => R15_PART_SPECS[name].size;
      const lower = addLimb('LowerTorso', ...spec('LowerTorso'), 0, -0.6, 0.25,
        limbMaterial(colorOf('LowerTorso')));
      const upperColor = colorOf('UpperTorso');
      const upperMat = accessory === 'scarf'
        ? new THREE.MeshStandardMaterial({ map: bandTexture(upperColor, accessoryColor, 3), roughness: 0.85, metalness: 0 })
        : limbMaterial(upperColor);
      // Sendi pinggang di y=-0,1; leher di y=1,3 (relatif UpperTorso 1,4).
      this.torsoBandMat = accessory === 'scarf' ? upperMat : null;
      if (this.torsoBandMat) this.torsoBandMat.userData.accessoryMaterial = true;
      const upper = addLimb('UpperTorso', ...spec('UpperTorso'), 0, 0.5, 0.625,
        upperMat, lower);
      addLimb('Head', ...spec('Head'), 0, 1.4, 0.6, headMats, upper);
      for (const side of ['Left', 'Right'] as const) {
        const sign = side === 'Left' ? -1 : 1;
        const upperArm = addLimb(`${side}UpperArm`, ...spec(`${side}UpperArm`),
          sign * 0.865, 1.15, -0.35, limbMaterial(colorOf(`${side}UpperArm`)), upper);
        const lowerArm = addLimb(`${side}LowerArm`, ...spec(`${side}LowerArm`),
          0, -0.7, -0.325, limbMaterial(colorOf(`${side}LowerArm`)), upperArm);
        addLimb(`${side}Hand`, ...spec(`${side}Hand`),
          0, -0.65, -0.225, limbMaterial(colorOf(`${side}Hand`)), lowerArm);
        const upperLeg = addLimb(`${side}UpperLeg`, ...spec(`${side}UpperLeg`),
          sign * 0.32, 0, -0.375, limbMaterial(colorOf(`${side}UpperLeg`)), lower);
        const lowerLeg = addLimb(`${side}LowerLeg`, ...spec(`${side}LowerLeg`),
          0, -0.75, -0.375, limbMaterial(colorOf(`${side}LowerLeg`)), upperLeg);
        // Kaki menjorok ke depan (-Z) seperti telapak.
        addLimb(`${side}Foot`, ...spec(`${side}Foot`),
          0, -0.75, -0.2, limbMaterial(colorOf(`${side}Foot`)), lowerLeg, -0.08);
      }
    }
    if (this.faceTex) this.installFacePlane();
    this.group.userData.rigType = this.rigType;
    this.group.userData.triangleCount = this.rigType === 'R15'
      ? R15_CHARACTER_TRIANGLE_BUDGET : CHARACTER_TRIANGLE_BUDGET;
  }

  /**
   * Ganti RigType hidup (dirty Humanoid.RigType, ADR-0045): badan
   * dibangun ulang di grup yang sama — pakaian, graphic, wajah,
   * aksesori, warna, opacity per grup, anggota ter-Destroy, fase
   * dan blend pose dipertahankan. Tekstur pinjaman tidak
   * di-dispose; geometri/material badan lama dilepas tepat sekali.
   * Anggota ter-Destroy dipetakan per grup warna (mis. LeftHand
   * hilang -> lengan kiri R6 hilang; beralih kembali segmen
   * lengan kiri tetap hilang, bukan bangkit diam-diam).
   */
  /** Edit opacity grup eksplisit (anggota R6): menang atas cache segmen. */
  noteGroupOpacity(group: BodyColorKey, opacity: number,
    allSegments = false, baseTransparency?: number): void {
    const state = {
      opacity, transparent: opacity < 1, depthWrite: opacity >= 1,
    };
    const reps: LimbName[] = allSegments
      ? [...R6_LIMB_NAMES, ...R15_LIMB_NAMES]
      : ['Head', 'Torso', 'UpperTorso',
        'LeftArm', 'LeftUpperArm', 'RightArm', 'RightUpperArm',
        'LeftLeg', 'LeftUpperLeg', 'RightLeg', 'RightUpperLeg'];
    for (const name of reps) {
      if (PART_COLOR_KEY[name] === group) {
        this.segmentOpacity.set(name, { ...state });
        if (allSegments) {
          this.segmentTransparency.set(name,
            baseTransparency ?? 1 - opacity);
        }
      }
    }
    this.lastGroupOpacity.set(group, opacity);
  }

  noteSegmentOpacity(name: LimbName, opacity: number): void {
    const state = {
      opacity, transparent: opacity < 1, depthWrite: opacity >= 1,
    };
    this.segmentOpacity.set(name, { ...state });
    const counterparts: Partial<Record<LimbName, LimbName>> = {
      Torso: 'UpperTorso', UpperTorso: 'Torso',
      LeftArm: 'LeftUpperArm', LeftUpperArm: 'LeftArm',
      RightArm: 'RightUpperArm', RightUpperArm: 'RightArm',
      LeftLeg: 'LeftUpperLeg', LeftUpperLeg: 'LeftLeg',
      RightLeg: 'RightUpperLeg', RightUpperLeg: 'RightLeg',
    };
    const counterpart = counterparts[name];
    if (counterpart) this.segmentOpacity.set(counterpart, { ...state });
  }

  noteGroupLtm(group: BodyColorKey, ltm: number,
    transparencyBySegment: Partial<Record<LimbName, number>>): void {
    for (const name of [...R6_LIMB_NAMES, ...R15_LIMB_NAMES]) {
      if (PART_COLOR_KEY[name] !== group) continue;
      const reps: LimbName[] = ['Head', 'Torso', 'UpperTorso',
        'LeftArm', 'LeftUpperArm', 'RightArm', 'RightUpperArm',
        'LeftLeg', 'LeftUpperLeg', 'RightLeg', 'RightUpperLeg'];
      const groupTransparency = reps
        .filter((rep) => PART_COLOR_KEY[rep] === group)
        .map((rep) => transparencyBySegment[rep])
        .find((v) => v !== undefined) ?? 0;
      const transparency = transparencyBySegment[name]
        ?? (transparencyBySegment[
          reps.find((rep) => PART_COLOR_KEY[rep] === group)!]
          !== undefined
          ? groupTransparency
          : this.segmentTransparency.get(name) ?? groupTransparency);
      this.segmentTransparency.set(name, transparency);
      const opacity = (1 - transparency) * (1 - ltm);
      this.segmentOpacity.set(name, {
        opacity, transparent: opacity < 1, depthWrite: opacity >= 1,
      });
    }
  }

  setRigType(next: RigType): void {
    if (this.disposed || next === this.rigType) return;
    const opacityByGroup = new Map<BodyColorKey, OpacityState>();
    const opacityBySegment = this.segmentOpacity;
    const removedGroups = new Set<BodyColorKey>();
    for (const [name, color] of this.body) {
      if (this.explicitBaseSegments.has(name)
        || !this.segmentColorCache.has(name)) {
        this.segmentColorCache.set(name, color.clone());
      }
    }
    const priorSegmentOpacity = new Map(
      [...this.segmentOpacity].map(([k, v]) => [k, v.opacity]));
    for (const name of this.partNames()) {
      const mesh = this.limbMesh(name);
      if (!mesh) { removedGroups.add(PART_COLOR_KEY[name]); continue; }
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)!;
      opacityBySegment.set(name, {
        opacity: mat.opacity, transparent: mat.transparent,
        depthWrite: mat.depthWrite,
      });
      if (!opacityByGroup.has(PART_COLOR_KEY[name])) {
        opacityByGroup.set(PART_COLOR_KEY[name], {
          opacity: mat.opacity, transparent: mat.transparent,
          depthWrite: mat.depthWrite,
        });
      }
    }
    for (const [group, state] of opacityByGroup) {
      this.lastGroupOpacity.set(group, state.opacity);
    }
    // Lepas tambahan yang harus selamat dari pembongkaran badan.
    const holders = [...this.accessories.entries()];
    for (const [, holder] of holders) holder.removeFromParent();
    this.accessories.clear();
    if (this.graphic) {
      this.graphic.removeFromParent();
      this.graphic.geometry.dispose();
      this.graphic.material.dispose();
      this.graphic = null;
    }
    this.stripHeadFaceMaterials();
    // Bongkar badan lama: material pakaian diganti material dasar
    // dulu supaya tekstur pinjaman tidak ikut ter-dispose pohon.
    for (const name of this.partNames()) {
      const mesh = this.limbMesh(name);
      if (!mesh) continue;
      const base = this.baseMaterials.get(name)!;
      const current = mesh.material as THREE.Material;
      if (current !== base && !Array.isArray(current)) current.dispose();
      mesh.material = base;
      mesh.removeFromParent();
      disposeMeshTree(mesh);
    }
    this.removeFacePlane();
    this.plainFace.dispose();
    this.headFaceMat.dispose();
    this.proceduralFace?.dispose();
    for (const pivot of this.pivots.values()) pivot.removeFromParent();
    this.pivots.clear();
    this.baseMaterials.clear();
    this.body.clear();

    this.rigType = next;
    this.buildBody();
    for (const name of this.partNames()) {
      if (removedGroups.has(PART_COLOR_KEY[name])
        || this.removedLimbs.has(name)) this.removeLimb(name);
    }
    for (const name of this.partNames()) {
      if (clothingRect('shirt', name, 'front')
        || clothingRect('pants', name, 'front')) this.refreshClothing(name);
      const mesh = this.limbMesh(name);
      const state = opacityBySegment.get(name)
        ?? opacityByGroup.get(PART_COLOR_KEY[name]);
      if (mesh && state) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) Object.assign(mat, state);
      }
    }
    if (this.graphicTexture) {
      const tex = this.graphicTexture;
      this.graphicTexture = null;
      this.setGraphic(tex, this.borrowedTextures.has(tex));
    }
    for (const [id, holder] of holders) {
      const spec = this.accessorySpecs.get(id);
      this.attachAccessory(id, spec?.target ?? 'Head', holder);
      if (spec) {
        const target = this.resolveTarget(spec.target);
        holder.position.copy(this.limbMesh(target)?.position ?? new THREE.Vector3()).add(spec.offset);
      }
    }
    this.applyPose(this.lastVerticalSpeed);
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
    for (const name of this.partNames()) {
      if (clothingRect(kind, name, 'front') && this.limbMesh(name)) {
        this.refreshClothing(name);
      }
    }
    if (old && !this.borrowedTextures.has(old)
      && ![...this.garments.values()].includes(old)
      && this.graphicTexture !== old && this.faceTex !== old) {
      disposeAvatarTexture(old);
    }
  }

  private refreshClothing(name: LimbName): void {
    const mesh = this.limbMesh(name);
    if (!mesh) return;
    const old = mesh.geometry as THREE.BoxGeometry;
    const { width, height, depth } = old.parameters;
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const base = this.baseMaterials.get(name)! as THREE.MeshStandardMaterial;
    const prior = mesh.material as THREE.MeshStandardMaterial;
    const color = this.body.get(name)!;
    const kind = (['shirt', 'pants'] as const).find(
      (k) => this.garments.has(k) && clothingRect(k, name, 'front'));
    let material = base;
    if (kind) {
      applyClothingUv(geometry, kind, name);
      // Shirt di atas Pants di anggota yang sama (Torso R6,
      // LowerTorso R15): alpha Shirt membuka Pants di bawahnya.
      const under = kind === 'shirt' && clothingRect('pants', name, 'front')
        ? this.garments.get('pants') : undefined;
      material = clothingMaterial(kind, name, color, this.garments.get(kind)!, under);
      material.color.copy(color);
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
    const oldTex = this.graphicTexture;
    if (oldTex === texture && (texture === null || this.graphic)) return;
    if (this.graphic) {
      this.graphic.removeFromParent();
      this.graphic.geometry.dispose();
      this.graphic.material.dispose();
      this.graphic = null;
    }
    this.graphicTexture = texture;
    if (oldTex && oldTex !== texture && !this.borrowedTextures.has(oldTex)
      && ![...this.garments.values()].includes(oldTex) && this.faceTex !== oldTex) {
      disposeAvatarTexture(oldTex);
    }
    if (!texture) return;
    const graphic = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), new THREE.MeshStandardMaterial({
      map: texture, transparent: true, depthWrite: false, alphaTest: 0.005, roughness: 1,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    graphic.rotation.y = Math.PI;
    // Dada: R6 Torso pivot y=0,38; R15 UpperTorso pivot (pinggang
    // y=-0,1) y=0,85 — pusat graphic sama-sama di dada atas.
    graphic.position.set(0, this.rigType === 'R15' ? 0.75 : 0.38, -0.453);
    graphic.receiveShadow = true;
    graphic.visible = !!this.limbMesh(this.anchorLimbName)
      && this.torsoOpacity > 0;
    graphic.material.opacity = this.torsoOpacity;
    graphic.name = 'ShirtGraphic'; graphic.userData.baseOpacity = 1;
    this.pivots.get(this.anchorLimbName)!.add(graphic);
    this.graphic = graphic;
  }

  /**
   * Tekstur wajah lokal langsung di muka Head (player bundle,
   * ADR-0045): ikut pivot kepala, tidak bergantung layer decal/
   * billboard capture. Null = wajah prosedural kembali.
   */
  setFaceTexture(texture: THREE.Texture | null, borrowed = false): void {
    if (texture) {
      if (borrowed) this.borrowedTextures.add(texture); else this.borrowedTextures.delete(texture);
    }
    const old = this.faceTex;
    if (old === texture) return;
    this.faceTex = texture;
    this.removeFacePlane();
    if (texture) this.installFacePlane();
    this.refreshHeadFaceMaterial();
    if (old && !this.borrowedTextures.has(old)
      && ![...this.garments.values()].includes(old)
      && this.graphicTexture !== old) {
      disposeAvatarTexture(old);
    }
  }

  // Overlay transparan di depan muka Head: alpha decal membiarkan
  // warna kepala tampil (tekstur langsung di material muka membuat
  // piksel transparan jadi hitam). Ikut pivot kepala.
  private installFacePlane(): void {
    const head = this.limbMesh('Head');
    const pivot = this.pivots.get('Head');
    if (!head || !pivot || !this.faceTex) return;
    const geo = head.geometry as THREE.BoxGeometry;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(geo.parameters.width * 0.92,
        geo.parameters.height * 0.92),
      new THREE.MeshStandardMaterial({
        map: this.faceTex, transparent: true, alphaTest: 0.01,
        roughness: 0.85, metalness: 0,
        polygonOffset: true, polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }));
    plane.rotation.y = Math.PI;
    plane.position.set(0, head.position.y,
      -(geo.parameters.depth / 2 + 0.006));
    plane.name = 'FaceDecal';
    plane.material.opacity = this.faceOpacity * this.headOpacity;
    plane.material.color.copy(this.faceTint);
    plane.visible = this.faceOpacity * this.headOpacity > 0;
    pivot.add(plane);
    this.facePlane = plane;
  }

  // Lepas plainFace/headFaceMat dari array material Head sebelum
  // traversal disposal, supaya keduanya hanya di-dispose eksplisit
  // tepat sekali (bukan sekali oleh traversal + sekali eksplisit).
  private stripHeadFaceMaterials(): void {
    const mesh = this.limbMesh('Head');
    if (!mesh || !Array.isArray(mesh.material)) return;
    const mats = [...mesh.material];
    if (mats[5] === this.plainFace || mats[5] === this.headFaceMat) {
      mats[5] = mats[0]!;
      mesh.material = mats;
    }
    const base = this.baseMaterials.get('Head');
    if (Array.isArray(base)
      && (base[5] === this.plainFace || base[5] === this.headFaceMat)) {
      base[5] = base[0]!;
    }
  }

  /** Opasitas overlay wajah (Decal.Transparency player). */
  setFaceTint(color: THREE.Color): void {
    this.faceTint.copy(color);
    if (this.facePlane) this.facePlane.material.color.copy(color);
  }

  setFaceOpacity(opacity: number): void {
    this.faceOpacity = THREE.MathUtils.clamp(opacity, 0, 1);
    this.syncFacePlaneOpacity();
  }

  setTorsoOpacity(opacity: number): void {
    this.torsoOpacity = THREE.MathUtils.clamp(opacity, 0, 1);
    if (this.graphic) {
      this.graphic.material.opacity = this.torsoOpacity;
      this.graphic.visible = this.torsoOpacity > 0
        && !!this.limbMesh(this.anchorLimbName);
    }
  }

  setHeadOpacity(opacity: number): void {
    this.headOpacity = THREE.MathUtils.clamp(opacity, 0, 1);
    this.syncFacePlaneOpacity();
  }

  private syncFacePlaneOpacity(): void {
    if (!this.facePlane) return;
    this.facePlane.material.opacity =
      this.faceOpacity * this.headOpacity;
    this.facePlane.visible =
      this.faceOpacity * this.headOpacity > 0;
  }

  private removeFacePlane(): void {
    if (!this.facePlane) return;
    this.facePlane.removeFromParent();
    this.facePlane.geometry.dispose();
    this.facePlane.material.dispose();
    this.facePlane = null;
  }

  private refreshHeadFaceMaterial(): void {
    const mesh = this.limbMesh('Head');
    if (!mesh) return;
    const mats = [...this.baseMaterials.get('Head')! as THREE.Material[]];
    const prior = (Array.isArray(mesh.material) ? mesh.material[5] : mesh.material)!;
    mats[5] = this.faceDecalPresentFlag || this.faceTex
      ? this.plainFace : this.headFaceMat;
    mats[5]!.opacity = prior.opacity;
    mats[5]!.transparent = prior.transparent;
    mats[5]!.depthWrite = prior.depthWrite;
    mesh.material = mats;
  }

  /** Edit segmen nonaktif: tanpa mengubah fallback grup. */
  setSegmentColor(name: LimbName, color: THREE.Color): void {
    this.partColorOverrides.set(name, color.clone());
    this.basePartColors.set(name, color.clone());
    this.explicitBaseSegments.add(name);
    this.cancelledBaseSegments.delete(name);
    this.segmentColorCache.set(name, color.clone());
  }

  setBodyColor(name: LimbName, color: THREE.Color): void {
    this.partColorOverrides.set(name, color.clone());
    this.segmentColorCache.set(name, color.clone());
    // Warna part terbaru adalah dasar revert BodyColors,
    // bukan warna bundle awal.
    this.basePartColors.set(name, color.clone());
    this.explicitBaseSegments.add(name);
    this.cancelledBaseSegments.delete(name);
    // Warna anggota ikut ke rig tujuan lewat warna grupnya
    // (UpperTorso magenta -> Torso R6 magenta).
    // Hanya segmen representatif yang menulis fallback grup:
    // edit LeftHand tidak mewarnai seluruh lengan sesudah switch.
    const representative = ['Head', 'Torso', 'UpperTorso',
      'LeftArm', 'LeftUpperArm', 'RightArm', 'RightUpperArm',
      'LeftLeg', 'LeftUpperLeg', 'RightLeg', 'RightUpperLeg'];
    if (representative.includes(name)) {
      this.groupColors[PART_COLOR_KEY[name]] = color.clone();
      for (const rep of representative as LimbName[]) {
        if (PART_COLOR_KEY[rep] === PART_COLOR_KEY[name]) {
          this.segmentColorCache.set(rep, color.clone());
          for (const other of [...R6_LIMB_NAMES, ...R15_LIMB_NAMES]) {
            if (PART_COLOR_KEY[other] === PART_COLOR_KEY[name]
              && !this.explicitBaseSegments.has(other)) {
              this.segmentColorCache.set(other, color.clone());
            }
          }
          if (rep !== name && !this.suppressFallbackWrite) {
            this.partColorOverrides.delete(rep);
            this.explicitBaseSegments.delete(rep);
            this.cancelledBaseSegments.add(rep);
          }
        }
      }
      if (this.limbMesh(name) && !this.suppressFallbackWrite) {
        this.groupFallbackBase.set(PART_COLOR_KEY[name], color.clone());
      }
    }
    this.body.get(name)?.copy(color);
    const base = this.baseMaterials.get(name);
    if (base && !Array.isArray(base) && base instanceof THREE.MeshStandardMaterial) {
      base.color.copy(color);
    }
    if (name === this.anchorLimbName && this.torsoBandMat) {
      const oldBand = this.torsoBandMat.map;
      this.torsoBandMat.map = bandTexture(color, this.accessoryColor, 3);
      this.torsoBandMat.color.set(0xffffff);
      this.torsoBandMat.needsUpdate = true;
      oldBand?.dispose();
    }
    const mesh = this.limbMesh(name);
    if (mesh && Array.isArray(mesh.material)) {
      // Head: material array + tekstur prosedural ikut warna.
      for (const mat of mesh.material) {
        if (mat instanceof THREE.MeshStandardMaterial
          && mat !== this.headFaceMat
          && !mat.userData.accessoryMaterial) mat.color.copy(color);
      }
      if (this.plainFace) this.plainFace.color.copy(color);
      if (this.headSideMat) {
        const oldBand = this.headSideMat.map;
        this.headSideMat.map = bandTexture(
          color, this.accessoryColor, 5);
        this.headSideMat.color.set(0xffffff);
        this.headSideMat.needsUpdate = true;
        oldBand?.dispose();
      }
      if (this.headFaceMat) {
        const old = this.proceduralFace;
        this.proceduralFace = faceTexture(color);
        this.headFaceMat.map = this.proceduralFace;
        this.headFaceMat.color.set(0xffffff);
        this.headFaceMat.needsUpdate = true;
        old?.dispose();
      }
    } else if (mesh) {
      if (mesh.material instanceof THREE.MeshStandardMaterial
        && !mesh.material.userData.accessoryMaterial) {
        mesh.material.color.copy(color);
      }
      setClothingBodyColor(mesh.material as THREE.Material, color);
    }
  }

  /** Warna satu grup BodyColors ke semua segmennya (dirty objek
   *  BodyColors): material dasar + warna dasar shader pakaian. */
  setBodyColorGroup(key: BodyColorKey, color: THREE.Color): void {
    this.groupColors[key] = color.clone();
    if (key === 'torso' && this.torsoBandMat) {
      const oldBand = this.torsoBandMat.map;
      this.torsoBandMat.map = bandTexture(color, this.accessoryColor, 3);
      this.torsoBandMat.color.set(0xffffff);
      this.torsoBandMat.needsUpdate = true;
      oldBand?.dispose();
    }
    if (key === 'head' && this.headSideMat) {
      const oldBand = this.headSideMat.map;
      this.headSideMat.map = bandTexture(color, this.accessoryColor, 5);
      this.headSideMat.color.set(0xffffff);
      this.headSideMat.needsUpdate = true;
      oldBand?.dispose();
    }
    if (key === 'head' && this.headFaceMat) {
      // Tekstur wajah prosedural dibuat dari warna kepala:
      // regenerasi supaya reset BodyColors benar-benar kembali,
      // bukan tint di atas dasar warna lama.
      const old = this.proceduralFace;
      this.proceduralFace = faceTexture(color);
      this.headFaceMat.map = this.proceduralFace;
      this.headFaceMat.color.set(0xffffff);
      this.headFaceMat.needsUpdate = true;
      if (this.plainFace) this.plainFace.color.copy(color);
      old?.dispose();
    }
    // Override segmen rig lain ikut dibersihkan: warna grup yang
    // terpasang tidak boleh dikalahkan override lama sesudah
    // switch RigType kembali.
    for (const name of [...R6_LIMB_NAMES, ...R15_LIMB_NAMES]) {
      if (PART_COLOR_KEY[name] === key) {
        this.partColorOverrides.delete(name);
        this.segmentColorCache.set(name, color.clone());
        this.body.get(name)?.copy(color);
      }
    }
    for (const name of this.partNames()) {
      if (PART_COLOR_KEY[name] !== key) continue;
      this.body.get(name)?.copy(color);
      const base = this.baseMaterials.get(name);
      if (base && !Array.isArray(base)
        && base instanceof THREE.MeshStandardMaterial
        && !base.userData.accessoryMaterial) {
        base.color.copy(color);
      }
      const mesh = this.limbMesh(name);
      if (mesh) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (mat instanceof THREE.MeshStandardMaterial) {
            // Material wajah prosedural: tekstur sudah berwarna
            // kepala, tint harus putih (tidak kali dua).
            if (mat !== this.headFaceMat
              && !mat.userData.accessoryMaterial) mat.color.copy(color);
            setClothingBodyColor(mat, color);
          }
        }
      }
    }
  }

  /** Revert ke warna dasar authored per segmen (BodyColors
   *  dilepas): tiap anggota kembali ke warna part-nya sendiri,
   *  bukan warna representatif grupnya. */
  resetBodyColorsToBase(groups?: Set<BodyColorKey>): void {
    const preOverrides = new Map(this.partColorOverrides);
    for (const key of Object.keys(this.baseGroupColors) as BodyColorKey[]) {
      if (groups && !groups.has(key)) continue;
      this.setBodyColorGroup(key, new THREE.Color(this.baseGroupColors[key]));
    }
    // Semua nama kedua rig: revert saat rig lain aktif tetap
    // memulihkan override segmen rig ini sesudah switch balik.
    this.suppressFallbackWrite = true;
    for (const [name, base] of this.basePartColors) {
      if (groups && !groups.has(PART_COLOR_KEY[name])) continue;
      if (this.cancelledBaseSegments.has(name)) continue;
      this.setBodyColor(name, base);
    }
    this.suppressFallbackWrite = false;
    // Override segmen tidak menimpa warna representatif grup:
    // segmen terakhir yang diproses tidak boleh menang.
    const representative: Record<BodyColorKey, LimbName[]> = {
      head: ['Head'], torso: ['UpperTorso', 'Torso'],
      leftArm: ['LeftUpperArm', 'LeftArm'],
      rightArm: ['RightUpperArm', 'RightArm'],
      leftLeg: ['LeftUpperLeg', 'LeftLeg'],
      rightLeg: ['RightUpperLeg', 'RightLeg'],
    };
    for (const key of Object.keys(this.baseGroupColors) as BodyColorKey[]) {
      if (groups && !groups.has(key)) continue;
      this.groupColors[key] = new THREE.Color(
        this.groupFallbackBase.get(key) ?? this.baseGroupColors[key]);
      // Semua segmen aktif: override segmen lama ?? fallback grup.
      for (const name of this.partNames()) {
        if (PART_COLOR_KEY[name] !== key) continue;
        const mesh = this.limbMesh(name);
        if (!mesh) continue;
        const segmentBase = this.basePartColors.get(name);
        const final = preOverrides.get(name)
          ?? (segmentBase && this.explicitBaseSegments.has(name)
            ? segmentBase : this.groupColors[key]);
        this.body.get(name)?.copy(final);
        this.segmentColorCache.set(name, final.clone());
        for (const other of [...R6_LIMB_NAMES, ...R15_LIMB_NAMES]) {
          if (PART_COLOR_KEY[other] === key
            && !this.explicitBaseSegments.has(other)) {
            this.segmentColorCache.set(other, this.groupColors[key].clone());
          }
        }
        if (representative[key].includes(name)) {
          for (const rep of representative[key]) {
            this.segmentColorCache.set(rep, final.clone());
          }
        }
        const base = this.baseMaterials.get(name);
        if (base && !Array.isArray(base)
          && base instanceof THREE.MeshStandardMaterial
          && !base.userData.accessoryMaterial) {
          base.color.copy(final);
        }
        const mats = Array.isArray(mesh.material)
          ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (mat instanceof THREE.MeshStandardMaterial
            && mat !== this.headFaceMat
            && !mat.userData.accessoryMaterial) {
            mat.color.copy(final);
            setClothingBodyColor(mat, final);
          }
        }
      }
    }
    if (this.torsoBandMat && (!groups || groups.has('torso'))) {
      const final = this.body.get(this.anchorLimbName)?.clone()
        ?? new THREE.Color(this.groupColors.torso);
      const oldBand = this.torsoBandMat.map;
      this.torsoBandMat.map = bandTexture(
        final, this.accessoryColor, 3);
      this.torsoBandMat.color.set(0xffffff);
      this.torsoBandMat.needsUpdate = true;
      oldBand?.dispose();
    }
  }

  setFaceDecalPresent(present: boolean): void {
    this.faceDecalPresentFlag = present;
    this.refreshHeadFaceMaterial();
  }

  private resolveTarget(target: 'Head' | 'Torso'): LimbName {
    return target === 'Head' ? 'Head' : this.anchorLimbName;
  }

  addAccessory(spec: AccessoryHandleSpec): THREE.Object3D {
    this.removeAccessory(spec.id);
    this.accessorySpecs.set(spec.id, {
      ...spec, size: spec.size.clone(), offset: spec.offset.clone(),
      ...(spec.rotation ? { rotation: spec.rotation.clone() } : {}),
    });
    const holder = new THREE.Group();
    holder.name = `AccessoryHandle:${spec.id}`;
    holder.userData.accessoryId = spec.id;
    holder.userData.accessorySpec = this.accessorySpecs.get(spec.id);
    const target = this.resolveTarget(spec.target);
    holder.position.copy(this.limbMesh(target)?.position ?? new THREE.Vector3()).add(spec.offset);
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
    this.pivots.get(target)!.add(holder); this.accessories.set(spec.id, holder);
    return holder;
  }

  removeAccessory(id: string): void {
    const obj = this.accessories.get(id);
    this.accessorySpecs.delete(id);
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
    // Spec dipertahankan: removeAccessory menghapusnya, padahal
    // switch RigType berikutnya masih membutuhkannya (target
    // Torso tidak boleh jatuh ke fallback Head).
    const spec = this.accessorySpecs.get(id)
      ?? holder.userData.accessorySpec as AccessoryHandleSpec | undefined;
    this.removeAccessory(id);
    if (spec) {
      spec.target = target;
      this.accessorySpecs.set(id, spec);
      holder.userData.accessorySpec = spec;
    }
    holder.removeFromParent();
    const limb = this.resolveTarget(target);
    if (spec) {
      holder.position.copy(
        this.limbMesh(limb)?.position ?? new THREE.Vector3())
        .add(spec.offset);
    }
    this.pivots.get(limb)!.add(holder);
    this.accessories.set(id, holder);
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
    // Tercatat walau segmen tidak aktif di rig saat ini:
    // destroy LeftHand saat R6 tetap hilang saat kembali R15.
    this.removedLimbs.add(name);
    if (name === this.anchorLimbName && this.graphic) {
      this.graphic.visible = false;
    }
    if (name === 'Head') {
      this.removeFacePlane();
      this.stripHeadFaceMaterials();
    }
    const pivot = this.pivots.get(name);
    const mesh = this.limbMesh(name);
    if (!pivot || !mesh) return;
    const base = this.baseMaterials.get(name)!;
    const current = mesh.material as THREE.Material;
    if (current !== base && !Array.isArray(current)) {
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
    this.setFaceTexture(null);
    this.stripHeadFaceMaterials();
    disposeMeshTree(this.group);
    this.plainFace.dispose();
    this.headFaceMat.dispose();
    this.proceduralFace?.dispose();
    this.group.clear(); this.accessories.clear(); this.accessorySpecs.clear();
  }

  /** Mesh satu anggota, atau undefined bila ter-Destroy / rig lain. */
  limbMesh(name: LimbName): THREE.Mesh | undefined {
    const pivot = this.pivots.get(name);
    const mesh = pivot?.children.find((child) => child.name === name);
    return mesh instanceof THREE.Mesh ? mesh : undefined;
  }

  /** Mesh satu anggota (tes/warna runtime). */
  limb(name: LimbName): THREE.Mesh {
    return this.pivots.get(name)!.children[0] as THREE.Mesh;
  }

  /** Rotasi pivot X satu anggota/sendinya (tes pose). */
  limbRotationX(name: LimbName): number {
    return this.pivots.get(name)!.rotation.x;
  }

  /** Rotasi pivot Z satu anggota/sendinya (tes pose). */
  limbRotationZ(name: LimbName): number {
    return this.pivots.get(name)!.rotation.z;
  }

  /**
   * Pasang pose AnimationTrack lokal (ADR-0052) di atas pose
   * prosedural terakhir; null mengembalikan prosedural murni.
   * Dipanggil registry animasi tiap update/capture; anggota yang
   * tidak ada di map tetap prosedural.
   */
  setAnimationPose(
    pose: ReadonlyMap<LimbName, AnimationPoseSample> | null,
  ): void {
    if (this.disposed) return;
    this.animationPose = pose && pose.size > 0
      ? new Map(pose) : null;
    this.applyPose(this.lastVerticalSpeed);
  }

  /** Coverage pose animasi satu anggota (tes/statistik), 0 bila tidak ada. */
  animationCoverage(name: LimbName): number {
    return this.animationPose?.get(name)?.coverage ?? 0;
  }

  update(dt: number, motion: CharacterMotion): void {
    const step = Math.min(Math.max(dt, 0), 0.25);
    this.time += step;
    const speed = Math.abs(motion.speed);
    const airborne = !motion.grounded;
    this.pose = airborne ? 'jump' : speed > 0.5 ? 'walk' : 'idle';
    // Fase jalan sebanding jarak tempuh: satu siklus ~3,2 stud R6,
    // ~3,6 stud R15 (langkah bersegmen lebih panjang), jadi kaki
    // tidak selip di WalkSpeed berapa pun.
    if (!airborne && speed > 0.5) {
      this.phase += (speed * step / (this.rigType === 'R15' ? 3.6 : 3.2)) * Math.PI * 2;
    }
    const blend = (current: number, target: number) =>
      current + (target - current) * (1 - Math.exp(-step * 12));
    this.walkBlend = blend(this.walkBlend, this.pose === 'walk' ? 1 : 0);
    this.jumpBlend = blend(this.jumpBlend, airborne ? 1 : 0);
    this.lastVerticalSpeed = motion.verticalSpeed ?? 0;
    this.applyPose(this.lastVerticalSpeed);
  }

  private applyPose(verticalSpeed = 0): void {
    const swing = Math.sin(this.phase) * 0.85 * this.walkBlend;
    const idleSway = Math.sin(this.time * 1.6) * 0.05 * (1 - this.walkBlend) * (1 - this.jumpBlend);
    const jump = this.jumpBlend;
    const rising = verticalSpeed > 1 ? 1 : 0;
    const set = (name: LimbName, x: number, z = 0) => {
      const pivot = this.pivots.get(name);
      if (!pivot) return;
      pivot.rotation.set(x, 0, z);
    };
    if (this.rigType === 'R6') {
      // Jalan: lengan & kaki berlawanan fase (kiri depan = kanan belakang).
      // Lompat: lengan ke atas-belakang, kaki terbelah depan-belakang.
      set('LeftArm', -swing + idleSway - jump * (2.4 + rising * 0.4), jump * 0.35);
      set('RightArm', swing - idleSway - jump * (2.4 + rising * 0.4), -jump * 0.35);
      set('LeftLeg', swing - jump * 0.55);
      set('RightLeg', -swing + jump * 0.45);
      set('Head', Math.sin(this.phase * 2) * 0.04 * this.walkBlend - jump * 0.12);
      set('Torso', 0.06 * this.walkBlend - jump * 0.08);
    } else {
      // R15: bahu/pinggul berlawanan fase seperti R6, siku menekuk
      // ke depan (+X) dan lutut ke belakang (-X) paling dalam di
      // tengah ayunan kaki/lengan yang sama; pergelangan kaki
      // mengompensasi supaya telapak relatif datar. Idle: siku
      // menekuk ringan + napas pinggang/kepala. Lompat: lengan ke
      // atas dengan siku menekuk, kaki terbelah dengan lutut menekuk.
      const walk = this.walkBlend;
      const idle = (1 - walk) * (1 - jump);
      const knee = (phase: number) =>
        -(0.08 * walk + 0.95 * walk * Math.max(0, Math.cos(phase)) ** 1.5)
        - 0.04 * idle;
      const elbow = (phase: number) =>
        0.25 * walk + 0.55 * walk * Math.max(0, Math.cos(phase)) ** 1.5
        + 0.14 * idle;
      const hipL = swing - jump * 0.55;
      const hipR = -swing + jump * 0.45;
      const kneeL = knee(this.phase) - jump * 0.7;
      const kneeR = knee(this.phase + Math.PI) - jump * 0.35;
      set('LowerTorso', 0.03 * walk - jump * 0.05);
      set('UpperTorso', 0.06 * walk - jump * 0.1 + Math.sin(this.time * 1.6) * 0.02 * idle);
      set('Head', Math.sin(this.phase * 2) * 0.04 * walk - jump * 0.12
        + Math.sin(this.time * 1.6 + 0.4) * 0.03 * idle);
      set('LeftUpperArm', -swing * 0.9 + idleSway - jump * (2.3 + rising * 0.4),
        0.06 * idle + jump * 0.35);
      set('RightUpperArm', swing * 0.9 - idleSway - jump * (2.3 + rising * 0.4),
        -0.06 * idle - jump * 0.35);
      set('LeftLowerArm', elbow(this.phase + Math.PI) + jump * 0.5);
      set('RightLowerArm', elbow(this.phase) + jump * 0.5);
      set('LeftHand', 0.1 * walk + jump * 0.2);
      set('RightHand', 0.1 * walk + jump * 0.2);
      set('LeftUpperLeg', hipL);
      set('RightUpperLeg', hipR);
      set('LeftLowerLeg', kneeL);
      set('RightLowerLeg', kneeR);
      set('LeftFoot', -(hipL + kneeL) * 0.65 + jump * 0.3);
      set('RightFoot', -(hipR + kneeR) * 0.65 + jump * 0.3);
    }
    // Bob jalan + napas idle; kaki tetap di dalam AABB saat idle
    // (grup utuh digeser kecil, siluet tetap, kaki melayang
    // <=0,03 stud). Hanya pivot akar yang menerima bob.
    const bob = Math.abs(Math.cos(this.phase)) * 0.09 * this.walkBlend
      + Math.sin(this.time * 1.6) * 0.02 * (1 - this.walkBlend) * (1 - jump);
    for (const pivot of this.pivots.values()) {
      if (pivot.userData.bobRoot) {
        pivot.position.y = (pivot.userData.baseY as number) + bob;
      }
      // Reset offset pivot non-bob/animasi sebelum override di
      // bawah: pose animasi yang dilepas tidak meninggalkan
      // geseran sisa pada pivot mana pun.
      pivot.position.x = pivot.userData.baseX as number;
      pivot.position.z = 0;
      if (!pivot.userData.bobRoot) {
        pivot.position.y = pivot.userData.baseY as number;
      }
    }
    // AnimationTrack lokal (ADR-0052): blend kuaternion prosedural
    // -> pose track sebanding coverage; offset posisi pivot
    // diskalakan coverage yang sama.
    if (this.animationPose) {
      for (const [name, sample] of this.animationPose) {
        const pivot = this.pivots.get(name);
        if (!pivot) continue;
        const coverage = Math.min(1, Math.max(0, sample.coverage));
        if (coverage <= 0) continue;
        pivot.quaternion.slerp(sample.quaternion, coverage);
        pivot.position.x += sample.position.x * coverage;
        pivot.position.y += sample.position.y * coverage;
        pivot.position.z += sample.position.z * coverage;
      }
    }
  }
}

/** Bangun grup avatar R6/R15 (player/NPC sama). */
export function buildAvatar(options: AvatarOptions = {}): THREE.Group {
  const rig = new CharacterRig(options);
  rig.group.name = '__avatar';
  return rig.group;
}

/** Rig dari grup buildAvatar/CharacterRig, bila ada. */
export function rigOf(group: THREE.Object3D): CharacterRig | null {
  return (group.userData.rig as CharacterRig | undefined) ?? null;
}

/** Majukan animasi grup karakter; no-op bila bukan rig prosedural. */
export function animateCharacter(group: THREE.Object3D, dt: number, motion: CharacterMotion): void {
  rigOf(group)?.update(dt, motion);
}

/** Hitung segitiga nyata semua mesh di grup (badan + tambahan). */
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

/** World AABB extents anggota badan saja (R6 persis 2x5x<=2). */
export function avatarExtents(group: THREE.Group): THREE.Vector3 {
  const rig = rigOf(group);
  if (!rig || rig.disposed) return new THREE.Box3().setFromObject(group).getSize(new THREE.Vector3());
  const bounds = new THREE.Box3();
  group.updateWorldMatrix(true, true);
  for (const limb of rig.partNames()) {
    const mesh = rig.limbMesh(limb);
    if (mesh) bounds.expandByObject(mesh);
  }
  return bounds.getSize(new THREE.Vector3());
}
