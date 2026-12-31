import { Cave } from '../types/state';

/**
 * Calculates raid threat rating from Cave Visibility & Wealth (full inward raid traversal lands in Phase 3).
 */
export function calculateCaveRaidThreat(cave: Cave): number {
  return Math.min(100, Math.round(cave.metrics.visibility * 0.6 + cave.metrics.wealth * 0.8));
}
