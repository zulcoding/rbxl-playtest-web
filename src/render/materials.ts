import * as THREE from 'three';
import type { BundleInstance } from '../bundle/validateBundle';
import { getBrickColorNumber, getColor3, getEnumName, getNumber } from './typed';

/**
 * Material proxy: Roblox Enum.Material -> flat MeshStandardMaterial params.
 * Deliberately NOT PBR fidelity (cut list): each material gets a distinct
 * flat tint multiplier + roughness/metalness/emissive so >=5 materials are
 * distinguishable at a glance in the proxy. Instance Color3 tints on top;
 * when no Color3 is exported, the material's base tint is used.
 */
export interface MaterialProxy {
  /** Multiplied with instance color (or used alone). */
  tint: number;
  roughness: number;
  metalness: number;
  emissiveIntensity: number;
  /** Extra opacity factor (Glass/Ice/ForceField). */
  opacityFactor: number;
}

export const MATERIAL_PROXIES: Record<string, MaterialProxy> = {
  Plastic: { tint: 0xffffff, roughness: 0.55, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  SmoothPlastic: { tint: 0xf2f2f2, roughness: 0.35, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Wood: { tint: 0xb98a5a, roughness: 0.9, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  WoodPlanks: { tint: 0xa67c52, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Marble: { tint: 0xe8e6df, roughness: 0.25, metalness: 0.05, emissiveIntensity: 0, opacityFactor: 1 },
  Basalt: { tint: 0x4a4a52, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Slate: { tint: 0x6b7280, roughness: 0.85, metalness: 0.05, emissiveIntensity: 0, opacityFactor: 1 },
  CrackedLava: { tint: 0x3a2a28, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0.55, opacityFactor: 1 },
  Concrete: { tint: 0xb8b8b4, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Limestone: { tint: 0xd8d2c0, roughness: 0.9, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Granite: { tint: 0x9a8f8a, roughness: 0.8, metalness: 0.05, emissiveIntensity: 0, opacityFactor: 1 },
  Brick: { tint: 0xb0563a, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Pebble: { tint: 0xa8a29a, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Cobblestone: { tint: 0x8a8578, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Rock: { tint: 0x7d7a72, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Sandstone: { tint: 0xd6bd8f, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  CorrodedMetal: { tint: 0x8a6a4a, roughness: 0.85, metalness: 0.55, emissiveIntensity: 0, opacityFactor: 1 },
  DiamondPlate: { tint: 0xc9ced6, roughness: 0.45, metalness: 0.6, emissiveIntensity: 0, opacityFactor: 1 },
  Foil: { tint: 0xdfe6ee, roughness: 0.22, metalness: 0.7, emissiveIntensity: 0, opacityFactor: 1 },
  Metal: { tint: 0xc7ced8, roughness: 0.38, metalness: 0.62, emissiveIntensity: 0, opacityFactor: 1 },
  Grass: { tint: 0x6fae4e, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  LeafyGrass: { tint: 0x5d9c46, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Sand: { tint: 0xe3d29b, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Fabric: { tint: 0xcbb7d9, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Snow: { tint: 0xf4f8ff, roughness: 0.7, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Mud: { tint: 0x6e5138, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Ground: { tint: 0x8a7355, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Asphalt: { tint: 0x3c3f45, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Salt: { tint: 0xf0ead8, roughness: 0.85, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Ice: { tint: 0xbfe3f2, roughness: 0.15, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 0.75 },
  Glacier: { tint: 0xa8d4ea, roughness: 0.3, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 0.9 },
  Glass: { tint: 0xcfe8f5, roughness: 0.08, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 0.35 },
  ForceField: { tint: 0x7fd4ff, roughness: 0.2, metalness: 0.0, emissiveIntensity: 0.8, opacityFactor: 0.45 },
  Neon: { tint: 0xffffff, roughness: 0.4, metalness: 0.0, emissiveIntensity: 1.6, opacityFactor: 1 },
  Cardboard: { tint: 0xc4a173, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Carpet: { tint: 0x9a5a6e, roughness: 1.0, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  CeramicTiles: { tint: 0xe6e2d8, roughness: 0.3, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  ClayRoofTiles: { tint: 0xa85a44, roughness: 0.9, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  RoofShingles: { tint: 0x6e5a52, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Leather: { tint: 0x7a4a32, roughness: 0.75, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Plaster: { tint: 0xe8dfd2, roughness: 0.9, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
  Rubber: { tint: 0x2e2e33, roughness: 0.95, metalness: 0.0, emissiveIntensity: 0, opacityFactor: 1 },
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
  if (!color) color = new THREE.Color(p.tint);
  else color = color.clone().multiply(new THREE.Color(p.tint));

  const transparency = getNumber(inst, 'Transparency') ?? 0;
  const opacity = THREE.MathUtils.clamp((1 - transparency) * p.opacityFactor, 0, 1);
  const reflectance = getNumber(inst, 'Reflectance') ?? 0;

  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: p.roughness,
    metalness: THREE.MathUtils.clamp(p.metalness + reflectance * 0.5, 0, 1),
    transparent: opacity < 1,
    opacity,
    flatShading: false,
  });
  if (p.emissiveIntensity > 0) {
    material.emissive = color.clone();
    material.emissiveIntensity = p.emissiveIntensity;
  }
  return { material, materialName, warnings };
}
