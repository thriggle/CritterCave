import {
  CognitiveDomain,
  Critter,
  Egg,
  EggExposure,
  IncubationQuality,
  MaterialTag,
  TraitKey
} from '../types/state';
import rawIncubationCatalog from './catalog/incubation.json';

export interface IncubationTierTuning {
  minRatio?: number;
  maxRatioExclusive?: number;
  sizeOffset: number;
  traitDelta: number;
  traitCount: number;
}

export interface IncubationTuning {
  baseIncubationTicks: number;
  untendedSpeedMultiplier: number;
  tiers: Record<IncubationQuality, IncubationTierTuning>;
}

export const INCUBATION_TUNING: IncubationTuning = cloneJson(
  (rawIncubationCatalog as unknown as { incubationTuning: IncubationTuning }).incubationTuning
);

export function getEggIncubationEvenRatio(
  egg: Pick<Egg, 'evenIncubationTicks' | 'unevenIncubationTicks'>
): number {
  const even = Math.max(0, egg.evenIncubationTicks ?? 0);
  const uneven = Math.max(0, egg.unevenIncubationTicks ?? 0);
  const mult = INCUBATION_TUNING.untendedSpeedMultiplier;
  const totalWeighted = even + uneven * mult;
  if (totalWeighted <= 0) return 0;
  return even / totalWeighted;
}

export function classifyIncubationQuality(evenRatio: number): IncubationQuality {
  const runtMax = INCUBATION_TUNING.tiers.runt.maxRatioExclusive ?? 0.3;
  const robustMin = INCUBATION_TUNING.tiers.robust.minRatio ?? 0.8;
  if (evenRatio < runtMax) return 'runt';
  if (evenRatio >= robustMin) return 'robust';
  return 'normal';
}

export interface IncubationRuleDef {
  id: string;
  archetype: Critter['archetype'];
  name: string;
  description: string;
  requiredFact: string | null;
  minHeatTicks?: number;
  maxHeatTicks?: number;
  minLightTicks?: number;
  maxLightTicks?: number;
  minMaterials?: Partial<Record<MaterialTag, number>>;
  minElemental?: Partial<Record<'earth' | 'fire' | 'water' | 'arcane', number>>;
  minDietTags?: Record<string, number>;
  scaleColor?: string;
  adultSize?: number;
  preferredFoodTags?: string[];
  requiredFoodTags?: string[];
  traitBonuses?: Partial<Record<TraitKey, number>>;
  domainBonuses?: Partial<Record<CognitiveDomain, number>>;
}

export interface IncubationRule {
  def: IncubationRuleDef;
  archetype: Critter['archetype'];
  name: string;
  description: string;
  matches: (
    exposure: EggExposure,
    facts: string[],
    dietExposure?: Record<string, number>,
    stage?: 'hatching' | 'maturation'
  ) => boolean;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const INCUBATION_RULE_DEFS: IncubationRuleDef[] = cloneJson(
  rawIncubationCatalog.incubationRules as unknown as IncubationRuleDef[]
);

export function matchesIncubationRuleDef(
  def: IncubationRuleDef,
  exposure: EggExposure,
  facts: string[],
  dietExposure: Record<string, number> = {},
  stage: 'hatching' | 'maturation' = 'maturation'
): boolean {
  if (def.requiredFact !== null && !facts.includes(def.requiredFact)) {
    return false;
  }
  if (def.minHeatTicks !== undefined && exposure.heatTicks < def.minHeatTicks) {
    return false;
  }
  if (def.maxHeatTicks !== undefined && exposure.heatTicks > def.maxHeatTicks) {
    return false;
  }
  if (def.minLightTicks !== undefined && exposure.lightTicks < def.minLightTicks) {
    return false;
  }
  if (def.maxLightTicks !== undefined && exposure.lightTicks > def.maxLightTicks) {
    return false;
  }
  if (def.minMaterials) {
    for (const [matKey, minTicks] of Object.entries(def.minMaterials)) {
      if (minTicks !== undefined && (exposure.materials[matKey] ?? 0) < minTicks) {
        return false;
      }
    }
  }
  if (def.minElemental) {
    for (const [elemKey, minTicks] of Object.entries(def.minElemental)) {
      if (minTicks !== undefined && (exposure.elemental[elemKey] ?? 0) < minTicks) {
        return false;
      }
    }
  }
  if (stage === 'maturation' && def.minDietTags) {
    for (const [tag, minMeals] of Object.entries(def.minDietTags)) {
      if (minMeals !== undefined && (dietExposure[tag] ?? 0) < minMeals) {
        return false;
      }
    }
  } else if (stage === 'hatching' && def.minDietTags && Object.keys(def.minDietTags).length > 0) {
    // Diet-gated rules only trigger upon maturation (stage 2)
    return false;
  }
  return true;
}

function createDynamicIncubationRule(def: IncubationRuleDef): IncubationRule {
  return {
    get def() {
      return def;
    },
    get archetype() {
      return def.archetype;
    },
    get name() {
      return def.name;
    },
    get description() {
      return def.description;
    },
    matches: (
      exposure: EggExposure,
      facts: string[],
      dietExposure: Record<string, number> = {},
      stage: 'hatching' | 'maturation' = 'maturation'
    ) => matchesIncubationRuleDef(def, exposure, facts, dietExposure, stage)
  };
}

const backingIncubationRules: IncubationRule[] = [];
let syncedDefsSnapshot: IncubationRuleDef[] = [];

export function syncIncubationRulesFromDefs(): void {
  syncedDefsSnapshot = INCUBATION_RULE_DEFS.slice();
  backingIncubationRules.splice(
    0,
    backingIncubationRules.length,
    ...INCUBATION_RULE_DEFS.map((def) => createDynamicIncubationRule(def))
  );
}

function ensureIncubationRulesSynced(): void {
  if (syncedDefsSnapshot.length !== INCUBATION_RULE_DEFS.length) {
    syncIncubationRulesFromDefs();
    return;
  }
  for (let i = 0; i < syncedDefsSnapshot.length; i++) {
    if (syncedDefsSnapshot[i] !== INCUBATION_RULE_DEFS[i]) {
      syncIncubationRulesFromDefs();
      return;
    }
  }
}

syncIncubationRulesFromDefs();

export const INCUBATION_RULES: IncubationRule[] = new Proxy(backingIncubationRules, {
  get(target, prop, receiver) {
    ensureIncubationRulesSynced();
    return Reflect.get(target, prop, receiver);
  },
  has(target, prop) {
    ensureIncubationRulesSynced();
    return Reflect.has(target, prop);
  },
  ownKeys(target) {
    ensureIncubationRulesSynced();
    return Reflect.ownKeys(target);
  },
  getOwnPropertyDescriptor(target, prop) {
    ensureIncubationRulesSynced();
    return Reflect.getOwnPropertyDescriptor(target, prop);
  }
});
