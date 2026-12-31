import {
  ComponentType,
  EnhancementType,
  ItemCategory,
  ItemInventory,
  MaterialTag
} from '../types/state';
import rawComponentsCatalog from './catalog/components.json';

export interface ComponentEmissions {
  heat: number;
  light: number;
  smoke: number;
  materialInfluence?: Partial<Record<MaterialTag, number>>;
  treasureInfluenceMultiplier?: number;
}

export interface ComponentDefinition {
  id: ComponentType;
  name: string;
  description: string;
  buildableByPlayer: boolean;
  requiredFact: string | null; // null = always known from Day 1
  cost: ItemInventory;
  buildTicks: number;
  maxWorkers: number; // 0 = passive once built
  bedCapacity: number;
  eggCapacity: number;
  storageCapacity: number; // Total bulk in item size units
  acceptedTags: ItemCategory[];
  phaseAvailable: 1 | 2 | 3;
  emissions?: ComponentEmissions;
}

export interface EnhancementDefinition {
  id: EnhancementType;
  name: string;
  description: string;
  cost: ItemInventory;
  requiredFact: string;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const COMPONENT_CATALOG: Record<ComponentType, ComponentDefinition> = cloneJson(
  rawComponentsCatalog.components as unknown as Record<ComponentType, ComponentDefinition>
);

export const ENHANCEMENT_CATALOG: Record<EnhancementType, EnhancementDefinition> = cloneJson(
  rawComponentsCatalog.enhancements as unknown as Record<EnhancementType, EnhancementDefinition>
);
