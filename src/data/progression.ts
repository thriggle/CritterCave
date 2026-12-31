import { CognitiveDomain, ComponentType } from '../types/state';
import rawProgressionCatalog from './catalog/progression.json';

export type NotionTriggerType =
  | 'low_food'
  | 'has_eggs'
  | 'cold_or_dark'
  | 'high_visibility'
  | 'has_treasure'
  | 'multi_chamber'
  | 'foraged_grubs'
  | 'foraged_wood'
  | 'foraged_vines'
  | 'combat_scratch'
  | 'shaman_succession'
  | 'raid_repelled';

export interface NotionTraitWeights {
  imagination?: number;
  awareness?: number;
  selfReflection?: number;
}

export interface NotionDefinition {
  id: string;
  name: string;
  description: string;
  unlocksFactId: string;
  ponderTicks: number;
  requiredFacts?: string[];
  requiredBuiltComponents?: ComponentType[];
  requiresLargeChamber?: boolean;
  triggers?: NotionTriggerType[];
  witnessTags?: string[];
  primaryDomain?: CognitiveDomain;
  isFlawed?: boolean;
  flawedRefutation?: string;
  baseWeight?: number;
  traitWeights?: NotionTraitWeights;
}

export interface FactDefinition {
  id: string;
  name: string;
  description: string;
  category: 'room' | 'survival' | 'defense' | 'diplomacy' | 'draconic';
}

export interface TabletDefinition {
  id: string;
  name: string;
  description: string;
  decodeTicks: number;
  unlocksFactId: string;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const NOTION_CATALOG: Record<string, NotionDefinition> = cloneJson(
  rawProgressionCatalog.notions as unknown as Record<string, NotionDefinition>
);

export const FACT_CATALOG: Record<string, FactDefinition> = cloneJson(
  rawProgressionCatalog.facts as unknown as Record<string, FactDefinition>
);

export const TABLET_CATALOG: Record<string, TabletDefinition> = cloneJson(
  rawProgressionCatalog.tablets as unknown as Record<string, TabletDefinition>
);

export const BASELINE_DAY1_FACTS: string[] = cloneJson(
  rawProgressionCatalog.baselineDay1Facts
);
