import * as THREE from 'three';
import type { BundleInstance } from '../bundle/validateBundle';
import { getBrickColorNumber, getColor3, getEnumName, getNumber, getVector3 } from './typed';
import { attachMaterialTiling, MATERIAL_STUDS_PER_TILE } from './tiling';
import {
  cracksGlowTexture,
  proceduralTextures,
  type MaterialPattern,
} from './materialTextures';

/**
 * Material proxy: Roblox Enum.Material -> MeshStandardMaterial params
 * + tekstur prosedural lokal (V4, issue #16). Deliberately NOT PBR
 * fidelity (cut list): each of the 42 materials gets a distinct flat
 * tint multiplier + roughness/metalness/emissive and, where the real
 * material has a readable surface structure, a cached procedural
 * pattern (wood grain, brick bond, cobble cells, ...) as map+bumpMap.
 * The base color is divided by the map's LINEAR mean luminance
 * (Dot PR#31 P2) so instance Color3 tints on top without average
 * color shift in the renderer's working space; when no Color3 is
 * exported, the material's base tint is used. No cloud assets.
 */
export interface MaterialProxy {
  /** Multiplied with instance color (or used alone). */
  tint: number;
  roughness: number;
  metalness: number;
  emissiveIntensity: number;
  /** Extra opacity factor (Glass/Ice/ForceField). */
  opacityFactor: number;
  /** Kekuatan refleksi lingkungan (PMREM langit) relatif 1.
   *  Kaca/es/logam memantulkan langit lebih kuat (ADR-0043). */
  envMapIntensity: number;
  /** Keluarga pola prosedural V4 ('none' = permukaan polos). */
  pattern: MaterialPattern;
  /** Kontras pola 0..1 (0 untuk 'none'). */
  patternStrength: number;
}

export const MATERIAL_PROXIES: Record<string, MaterialProxy> = {
  Plastic: { tint: 0xffffff, roughness: 0.52, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'none', patternStrength: 0, envMapIntensity: 1 },
  SmoothPlastic: { tint: 0xf2f2f2, roughness: 0.28, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'none', patternStrength: 0, envMapIntensity: 1.05 },
  Wood: { tint: 0xb98a5a, roughness: 0.82, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'grain', patternStrength: 0.55, envMapIntensity: 1 },
  WoodPlanks: { tint: 0xa67c52, roughness: 0.85, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'planks', patternStrength: 0.55, envMapIntensity: 1 },
  Marble: { tint: 0xe8e6df, roughness: 0.25, metalness: 0.05, emissiveIntensity: 0, opacityFactor: 1, pattern: 'veins', patternStrength: 0.5, envMapIntensity: 1.1 },
  Basalt: { tint: 0x4a4a52, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'speckle', patternStrength: 0.45, envMapIntensity: 1 },
  Slate: { tint: 0x6b7280, roughness: 0.85, metalness: 0.05, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.4, envMapIntensity: 1 },
  CrackedLava: { tint: 0x3a2a28, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0.55, opacityFactor: 1, pattern: 'cracks', patternStrength: 0.6, envMapIntensity: 1 },
  Concrete: { tint: 0xb8b8b4, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.35, envMapIntensity: 1 },
  Limestone: { tint: 0xd8d2c0, roughness: 0.9, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.3, envMapIntensity: 1 },
  Granite: { tint: 0x9a8f8a, roughness: 0.8, metalness: 0.05, emissiveIntensity: 0, opacityFactor: 1, pattern: 'speckle', patternStrength: 0.5, envMapIntensity: 1 },
  Brick: { tint: 0xb0563a, roughness: 0.90, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'brick', patternStrength: 0.55, envMapIntensity: 1 },
  Pebble: { tint: 0xa8a29a, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'cells', patternStrength: 0.5, envMapIntensity: 1 },
  Cobblestone: { tint: 0x8a8578, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'cells', patternStrength: 0.6, envMapIntensity: 1 },
  Rock: { tint: 0x7d7a72, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.5, envMapIntensity: 1 },
  Sandstone: { tint: 0xd6bd8f, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.35, envMapIntensity: 1 },
  CorrodedMetal: { tint: 0x8a6a4a, roughness: 0.85, metalness: 0.55, emissiveIntensity: 0, opacityFactor: 1, pattern: 'speckle', patternStrength: 0.5, envMapIntensity: 1 },
  DiamondPlate: { tint: 0xc9ced6, roughness: 0.48, metalness: 0.75, emissiveIntensity: 0, opacityFactor: 1, pattern: 'diamond', patternStrength: 0.5, envMapIntensity: 1.15 },
  Foil: { tint: 0xdfe6ee, roughness: 0.22, metalness: 0.7, emissiveIntensity: 0, opacityFactor: 1, pattern: 'brushed', patternStrength: 0.25, envMapIntensity: 1.25 },
  Metal: { tint: 0xc7ced8, roughness: 0.38, metalness: 0.80, emissiveIntensity: 0, opacityFactor: 1, pattern: 'brushed', patternStrength: 0.3, envMapIntensity: 1.2 },
  Grass: { tint: 0x6fae4e, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'grass', patternStrength: 0.55, envMapIntensity: 1 },
  LeafyGrass: { tint: 0x5d9c46, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'grass', patternStrength: 0.65, envMapIntensity: 1 },
  Sand: { tint: 0xe3d29b, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'speckle', patternStrength: 0.3, envMapIntensity: 1 },
  Fabric: { tint: 0xcbb7d9, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'weave', patternStrength: 0.45, envMapIntensity: 1 },
  Snow: { tint: 0xf4f8ff, roughness: 0.7, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'speckle', patternStrength: 0.18, envMapIntensity: 1 },
  Mud: { tint: 0x6e5138, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.45, envMapIntensity: 1 },
  Ground: { tint: 0x8a7355, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.45, envMapIntensity: 1 },
  Asphalt: { tint: 0x3c3f45, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'speckle', patternStrength: 0.45, envMapIntensity: 1 },
  Salt: { tint: 0xf0ead8, roughness: 0.85, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'speckle', patternStrength: 0.35, envMapIntensity: 1 },
  Ice: { tint: 0xbfe3f2, roughness: 0.15, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 0.75, pattern: 'cracks', patternStrength: 0.4, envMapIntensity: 1.35 },
  Glacier: { tint: 0xa8d4ea, roughness: 0.3, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 0.9, pattern: 'cracks', patternStrength: 0.3, envMapIntensity: 1.1 },
  Glass: { tint: 0xcfe8f5, roughness: 0.12, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 0.35, pattern: 'none', patternStrength: 0, envMapIntensity: 1.8 },
  ForceField: { tint: 0x7fd4ff, roughness: 0.2, metalness: 0.0, emissiveIntensity: 0.8, opacityFactor: 0.45, pattern: 'none', patternStrength: 0, envMapIntensity: 1.25 },
  Neon: { tint: 0xffffff, roughness: 0.4, metalness: 0.0, emissiveIntensity: 1.6, opacityFactor: 1, pattern: 'none', patternStrength: 0, envMapIntensity: 1 },
  Cardboard: { tint: 0xc4a173, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.25, envMapIntensity: 1 },
  Carpet: { tint: 0x9a5a6e, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'weave', patternStrength: 0.5, envMapIntensity: 1 },
  CeramicTiles: { tint: 0xe6e2d8, roughness: 0.3, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'tiles', patternStrength: 0.45, envMapIntensity: 1 },
  ClayRoofTiles: { tint: 0xa85a44, roughness: 0.9, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'shingles', patternStrength: 0.55, envMapIntensity: 1 },
  RoofShingles: { tint: 0x6e5a52, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'shingles', patternStrength: 0.5, envMapIntensity: 1 },
  Leather: { tint: 0x7a4a32, roughness: 0.75, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.35, envMapIntensity: 1 },
  Plaster: { tint: 0xe8dfd2, roughness: 0.9, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.2, envMapIntensity: 1 },
  Rubber: { tint: 0x2e2e33, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1, pattern: 'noise', patternStrength: 0.2, envMapIntensity: 1 },
};

/** Common BrickColor numbers -> sRGB hex (subset; unknown -> warning). */
export const BRICK_COLORS: Record<number, number> = {
  1: 0xf2f3f3, // White
  5: 0xd7c599, // Brick yellow
  9: 0xe8bac8, // Light reddish violet
  11: 0x80bbdb, // Pastel Blue
  18: 0xcc8e69, // Nougat
  21: 0xc4281c, // Bright red
  23: 0x0d69ac, // Bright blue
  24: 0xf5cd30, // Bright yellow
  26: 0x1b2a35, // Black
  28: 0x287f47, // Dark green
  37: 0x4b974b, // Bright green
  38: 0xa05f35, // Dark orange
  45: 0xb4d2e4, // Light blue
  101: 0xda867a, // Medium red
  102: 0x6e99c9, // Medium blue
  104: 0x6b327c, // Bright violet
  105: 0xe29b40, // Br. yellowish orange
  106: 0xda8541, // Bright orange
  107: 0x008f9c, // Bright bluish green
  119: 0xa4bd47, // Bright yellowish green
  125: 0xeab892, // Light orange
  141: 0x27462c, // Earth green
  151: 0x789082, // Sand green
  153: 0x957977, // Sand red
  154: 0x7c5c46, // Dark red (brownish)
  192: 0x694028, // Reddish brown
  194: 0xa3a2a5, // Medium stone grey
  199: 0x635f62, // Dark stone grey
  208: 0xe5e4df, // Light stone grey
  217: 0x7c5c46, // Brown
  226: 0xfdeaa8, // Cool yellow
  1001: 0xf8f8f8, // Institutional white
  1002: 0xcdcdcd, // Mid gray
  1003: 0x111111, // Really black
  1004: 0xff0000, // Really red
  1005: 0xaa5500, // Deep orange
  1006: 0xaa00aa, // Alder
  1010: 0x002060, // Navy blue
  1011: 0x00ff00, // Lime green
  1012: 0xaa6600, // Bronze
  1013: 0xffcc66, // Gold
  1014: 0xcccccc, // Silver
  1015: 0x00ffff, // Cyan
  1016: 0xff00ff, // Magenta
  1017: 0xffff00, // New Yeller
};

export interface ResolvedMaterial {
  material: THREE.MeshStandardMaterial;
  materialName: string;
  warnings: string[];
}

/**
 * Kebijakan warna runtime yang menempel di `material.userData`,
 * supaya update Color dari Luau (applyDirtyToScene) menghasilkan
 * diffuse + emissive yang sama seperti materialForInstance:
 * - diffuse = Color3(linear) x tint / mapMeanLinear (kompensasi
 *   mean linear map, Dot PR#31 P2; 1 bila tanpa pola).
 * - emissive 'fixed' (CrackedLava): oranye lava tetap, tidak
 *   ditimpa Color part; 'follow-color' (Neon/ForceField): emissive
 *   mengikuti Color x tint, termasuk dari hitam (glow menyala
 *   lagi); 'none': tidak emissive.
 */
export interface MaterialColorPolicy {
  /** Tint preset penuh (linear) — identitas material. */
  tint: THREE.Color;
  mapMeanLinear: number;
  /** Transparansi bawaan Glass/Ice/ForceField saat Transparency=0. */
  opacityFactor: number;
  emissiveMode: 'none' | 'follow-color' | 'fixed';
  fixedEmissive: THREE.Color | null;
}

/**
 * Satu formula opacity untuk bundle + dirty runtime (Dot PR49):
 * Transparency authored >0 adalah keputusan final; Glass/Ice/
 * ForceField dengan Transparency=0 memakai opacityFactor material.
 * LocalTransparencyModifier selalu mengalikan hasil akhirnya.
 */
export function materialOpacity(
  transparency: number,
  opacityFactor: number,
  localTransparencyModifier = 0,
): number {
  const base = transparency > 0 ? 1 - transparency : opacityFactor;
  return THREE.MathUtils.clamp(
    base * (1 - localTransparencyModifier), 0, 1);
}

/**
 * V11 (issue #44, P2 ss-compare): tint efektif untuk part yang
 * PUNYA Color3/BrickColor. Di Roblox Color adalah diffuse final
 * dan tekstur material kebanyakan luminance; mengalikan Color
 * jenuh dengan tint preset penuh menggelapkan + menggeser hue
 * dua kali (atap oranye Slate Desa -> marun, rumput hijau Grass
 * -> hijau jenuh gelap, sungai biru Glass -> hijau gelap).
 * Model: warna putih/abu (saturasi ~0, default part) tetap
 * menampilkan tint material penuh (kayu putih = cokelat);
 * makin jenuh Color authored, makin tint dinormalisasi ke
 * luminance 1 + didesaturasi ke putih (sisa 35% hue material),
 * sehingga luminance hasil ≈ luminance Color authored.
 * Tanpa Color sama sekali tint penuh dipakai apa adanya
 * (materialForInstance), bukan fungsi ini.
 */
export function effectiveTint(tint: THREE.Color, srgb: readonly [number, number, number]): THREE.Color {
  const max = Math.max(srgb[0], srgb[1], srgb[2]);
  const min = Math.min(srgb[0], srgb[1], srgb[2]);
  const saturation = max > 0 ? (max - min) / max : 0;
  const blend = Math.min(1, saturation * 1.6);
  if (blend <= 0) return tint.clone();
  const lum = 0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b;
  const mild = new THREE.Color(1, 1, 1);
  if (lum > 0) {
    const cap = (v: number) => Math.min(1.6, v / lum);
    mild.setRGB(
      1 + (cap(tint.r) - 1) * 0.35,
      1 + (cap(tint.g) - 1) * 0.35,
      1 + (cap(tint.b) - 1) * 0.35,
    );
  }
  return tint.clone().lerp(mild, blend);
}

export function materialColorPolicy(
  mat: THREE.MeshStandardMaterial,
): MaterialColorPolicy | null {
  const p = mat.userData.colorPolicy as MaterialColorPolicy | undefined;
  return p ?? null;
}

/**
 * Terapkan Color runtime (sRGB 0..1 dari Luau) ke material proxy:
 * diffuse terkompensasi + emissive sesuai kebijakan. Mengembalikan
 * diffuse final (linear) untuk instanceColor jalur instanced.
 * Material tanpa kebijakan (part runtime polos) = perilaku lama:
 * diffuse raw, emissive mengikuti bila sedang aktif.
 */
export function applyRuntimeColor(
  mat: THREE.MeshStandardMaterial,
  srgb: readonly [number, number, number],
): THREE.Color {
  const raw = new THREE.Color().setRGB(srgb[0], srgb[1], srgb[2], THREE.SRGBColorSpace);
  const policy = materialColorPolicy(mat);
  if (!policy) {
    mat.color.copy(raw);
    if (mat.emissiveIntensity > 0 && mat.emissive.getHex() !== 0) {
      mat.emissive.copy(raw);
    }
    return mat.color.clone();
  }
  const base = raw.clone().multiply(effectiveTint(policy.tint, srgb));
  mat.color.copy(base).multiplyScalar(1 / policy.mapMeanLinear);
  if (policy.emissiveMode === 'fixed' && policy.fixedEmissive) {
    mat.emissive.copy(policy.fixedEmissive);
    if (!mat.emissiveMap) mat.emissiveMap = cracksGlowTexture();
  } else if (policy.emissiveMode === 'follow-color') {
    mat.emissive.copy(base);
  }
  return mat.color.clone();
}

/**
 * Build the flat proxy material for a BasePart instance.
 * Color precedence: Color3 `Color` > BrickColor `BrickColor` >
 * material base tint. Transparency (0 opaque..1 invisible) and the
 * material opacity factor combine; Reflectance nudges metalness.
 */
export function materialForInstance(inst: BundleInstance): ResolvedMaterial {
  const warnings: string[] = [];
  const materialName = getEnumName(inst, 'Material') ?? 'Plastic';
  const proxy = MATERIAL_PROXIES[materialName];
  if (!proxy) warnings.push(`unknown Material '${materialName}', Plastic proxy used`);
  const p = proxy ?? MATERIAL_PROXIES.Plastic!;

  let color = getColor3(inst, 'Color');
  if (!color) {
    const bc = getBrickColorNumber(inst, 'BrickColor');
    if (bc !== null) {
      const hex = BRICK_COLORS[bc];
      if (hex === undefined) {
        warnings.push(`unknown BrickColor ${bc}, grey used`);
        color = new THREE.Color(0x9a9a9a);
      } else {
        color = new THREE.Color(hex);
      }
    }
  }
  // Warna dasar tanpa kompensasi: Color3/BrickColor x tint
  // EFEKTIF (V11: tidak menggelapkan warna jenuh dua kali), atau
  // tint penuh bila tidak ada Color. Diffuse final membaginya
  // dengan mean linear map; emissive memakai warna dasar apa
  // adanya.
  const tint = new THREE.Color(p.tint);
  const srgbOf = color?.getRGB(new THREE.Color(), THREE.SRGBColorSpace);
  const baseColor = color && srgbOf
    ? color.clone().multiply(effectiveTint(tint, [srgbOf.r, srgbOf.g, srgbOf.b]))
    : tint.clone();

  const transparency = getNumber(inst, 'Transparency') ?? 0;
  const localTransparencyModifier =
    getNumber(inst, 'LocalTransparencyModifier') ?? 0;
  // V11: Transparency authored sudah keputusan final pembuat game
  // (sungai Glass transp 0,3 di PC biru terang); mengalikannya
  // lagi dengan opacityFactor Glass 0,35 membuatnya nyaris tak
  // terlihat di atas dasar gelap. opacityFactor hanya untuk part
  // Glass/Ice/ForceField yang Transparency-nya 0 (transparansi
  // bawaan material Roblox). Formula yang sama dipakai dirty
  // runtime lewat materialOpacity + policy di bawah.
  const opacity = materialOpacity(
    transparency, p.opacityFactor, localTransparencyModifier);
  const reflectance = getNumber(inst, 'Reflectance') ?? 0;

  // V4: pola prosedural ter-cache sebagai map+bumpMap. Tekstur yang
  // sama dipakai bersama semua part material ini (dan grup instanced
  // di scene.ts mengunci grup per tekstur), jadi 9 ribu part Desa
  // tidak menggandakan tekstur.
  const textures = p.pattern !== 'none' && p.patternStrength > 0
    ? proceduralTextures(p.pattern, p.patternStrength)
    : null;
  const mapMeanLinear = textures?.mapMeanLinear ?? 1;

  const material = new THREE.MeshStandardMaterial({
    // Kompensasi mean linear (Dot PR#31 P2): renderer mengalikan
    // diffuse dengan map ter-decode linear yang rata-ratanya < 1,
    // jadi diffuse dinaikkan 1/mean supaya rata-rata hasil kali
    // tetap warna dasar. Kontras pola tidak berubah.
    color: baseColor.clone().multiplyScalar(1 / mapMeanLinear),
    roughness: p.roughness,
    metalness: THREE.MathUtils.clamp(p.metalness + reflectance * 0.5, 0, 1),
    transparent: opacity < 1,
    opacity,
    // Kaca tembus tidak menulis depth (ADR-0043): part di
    // belakangnya tetap ter-blend urutan jauh->dekat global;
    // depthWrite true pada mesh individu/promosi dulu memotong
    // kaca lain di belakangnya.
    depthWrite: opacity >= 1,
    // Refleksi langit PMREM: kaca/es/logam lebih kuat, Reflectance
    // authored menambah. Jalur batch membawa nilai ini per-instance
    // (instanceBatchEnv), mesh individu lewat properti material.
    envMapIntensity: THREE.MathUtils.clamp(
      p.envMapIntensity + reflectance, 0, 3),
    flatShading: false,
  });
  if (textures) {
    material.map = textures.map;
    material.bumpMap = textures.bumpMap;
    material.bumpScale = 0.6 * p.patternStrength;
  }
  const isLava = materialName === 'CrackedLava';
  if (p.emissiveIntensity > 0) {
    material.emissiveIntensity = p.emissiveIntensity;
    if (isLava) {
      // Retakan lava menyala hanya di garis retak, bukan seluruh
      // muka. Warna emissive dipaksa oranye lava: tint dasar
      // CrackedLava gelap (0x3a2a28) akan menelan glow kalau
      // dipakai apa adanya. Kebijakan 'fixed': update Color
      // runtime tidak menimpanya (Dot PR#31 P2).
      material.emissive = new THREE.Color(0xff6a22);
      material.emissiveMap = cracksGlowTexture();
    } else {
      // Neon/ForceField: emissive mengikuti warna dasar part.
      material.emissive = baseColor.clone();
    }
  }
  material.userData.colorPolicy = {
    tint,
    mapMeanLinear,
    opacityFactor: p.opacityFactor,
    emissiveMode: p.emissiveIntensity > 0
      ? (isLava ? 'fixed' : 'follow-color')
      : 'none',
    fixedEmissive: isLava ? new THREE.Color(0xff6a22) : null,
  } satisfies MaterialColorPolicy;
  if (textures) attachMaterialTiling(material, {
    size: getVector3(inst, 'Size') ?? new THREE.Vector3(2, 2, 2),
    // Repeat pola adalah jumlah sub-tile; ambang UV harus mencakup semuanya.
    studsPerTile: (MATERIAL_STUDS_PER_TILE[materialName] ?? 0) * textures.map.repeat.x,
    mode: 'box',
  });
  return { material, materialName, warnings };
}
