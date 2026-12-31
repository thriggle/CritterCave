import { GameState } from '../types/state';

/**
 * Deterministic 32-bit LCG/Mulberry-style PRNG advancing `state.rngSeed` in-place
 * so every simulation run and save file remains 100% serializable and reproducible.
 */
export function nextRandom(state: GameState): number {
  let seed = (state.rngSeed + 0x6d2b79f5) | 0;
  state.rngSeed = seed >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function nextInt(state: GameState, minInclusive: number, maxInclusive: number): number {
  if (maxInclusive <= minInclusive) return minInclusive;
  const r = nextRandom(state);
  return minInclusive + Math.floor(r * (maxInclusive - minInclusive + 1));
}

export function nextId(state: GameState, prefix: string): string {
  state.nextIdCounter += 1;
  return `${prefix}_${state.nextIdCounter}`;
}

export function pickWeighted<T extends { weight: number }>(state: GameState, items: T[]): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = nextRandom(state) * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return items[items.length - 1];
}
