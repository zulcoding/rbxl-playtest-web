export const QUALITY_TIERS = {
  low: { pixelRatioCap: 1, shadowMapSize: 512 },
  standard: { pixelRatioCap: 1.5, shadowMapSize: 1024 },
  desktop: { pixelRatioCap: 2, shadowMapSize: 2048 },
} as const;

export type QualityTier = keyof typeof QUALITY_TIERS;

export function parseQualityParam(params: URLSearchParams): { tier: QualityTier; explicit: boolean } {
  const values = params.getAll('quality');
  if (!values.length) return { tier: 'standard', explicit: false };
  const tier = values[0];
  if (values.length !== 1 || (tier !== 'low' && tier !== 'standard' && tier !== 'desktop')) {
    throw new Error('quality harus diberikan sekali: low, standard, atau desktop');
  }
  return { tier, explicit: true };
}
