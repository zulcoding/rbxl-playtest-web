/**
 * Tier kualitas render (ADR-0038, diperluas ADR-0043): degradasi
 * hanya resolusi/bayangan/bintang, tidak pernah bentuk objek.
 * - low: shadow map 512 PCF, caster kecil (<1,5 stud diagonal)
 *   dan caster tembus tidak menggambar bayangan, bintang dibatasi.
 * - standard: 1024 PCFSoft, caster >=0,5 stud.
 * - desktop: 2048 PCFSoft, semua caster authored.
 * Caster dengan opacity <0,85 (kaca/air/ForceField) tidak pernah
 * menggambar bayangan solid di tier mana pun: bayangan gelap penuh
 * dari kaca bening lebih salah daripada tidak ada bayangan, dan
 * shadow map Three tidak membawa alpha per-caster.
 *
 * Post-processing (ADR-0044): low = off total (render langsung,
 * tanpa render target/multi-pass), standard = color correction +
 * exposure + FXAA satu composite, desktop = standard + selective
 * bloom neon + DepthOfField + SunRays.
 */
export const QUALITY_TIERS = {
  low: {
    pixelRatioCap: 1, shadowMapSize: 512, shadowType: 'pcf',
    shadowCasterMinDiagonal: 1.5, starCap: 600, post: 'off',
  },
  standard: {
    pixelRatioCap: 1.5, shadowMapSize: 1024, shadowType: 'pcf-soft',
    shadowCasterMinDiagonal: 0.5, starCap: 1800, post: 'color-fxaa',
  },
  desktop: {
    pixelRatioCap: 2, shadowMapSize: 2048, shadowType: 'pcf-soft',
    shadowCasterMinDiagonal: 0, starCap: 3000, post: 'full',
  },
} as const;

export type QualityTier = keyof typeof QUALITY_TIERS;

/** Kelas ukuran caster untuk grup instanced (filter per tier). */
export type ShadowCasterClass = 'tiny' | 'small' | 'large' | 'nocast';

export function shadowCasterClass(
  authored: boolean, opacity: number, diagonal: number,
): ShadowCasterClass {
  if (!authored || !(opacity >= 0.85)) return 'nocast';
  if (!(diagonal >= 0.5)) return 'tiny';
  if (diagonal < 1.5) return 'small';
  return 'large';
}

/** Apakah caster kelas ini menggambar bayangan pada tier tsb. */
export function shadowCasterAllowed(
  casterClass: ShadowCasterClass, tier: QualityTier,
): boolean {
  switch (casterClass) {
    case 'nocast': return false;
    case 'large': return true;
    case 'small': return tier !== 'low';
    case 'tiny': return tier === 'desktop';
  }
}

export function parseQualityParam(params: URLSearchParams): { tier: QualityTier; explicit: boolean } {
  const values = params.getAll('quality');
  if (!values.length) return { tier: 'standard', explicit: false };
  const tier = values[0];
  if (values.length !== 1 || (tier !== 'low' && tier !== 'standard' && tier !== 'desktop')) {
    throw new Error('quality harus diberikan sekali: low, standard, atau desktop');
  }
  return { tier, explicit: true };
}
