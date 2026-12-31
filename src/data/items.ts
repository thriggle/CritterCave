import {
  CognitiveDomain,
  ComponentType,
  EquipSlotKind,
  ItemCategory,
  ItemId,
  ItemInventory,
  MaterialTag,
  TraitKey
} from '../types/state';
import rawItemsCatalog from './catalog/items.json';

export interface ItemFoodBuffDef {
  name: string;
  durationTicks: number;
  healPerTick?: number;
  bedHealMult?: number;
  traitBonuses?: Partial<Record<TraitKey, number>>;
  stealthBonus?: number;
}

export interface ItemStatModifiers {
  carryBulk?: number;
  stealth?: number;
  bravery?: number;
  armor?: number;
  traitBonuses?: Partial<Record<TraitKey, number>>;
  domainBonuses?: Partial<Record<CognitiveDomain, number>>;
}

export interface ItemDefinition {
  id: ItemId;
  name: string;
  description: string;
  category: ItemCategory;
  size: number; // Bulk units consumed in storage & critter carrying capacity
  tags: string[];
  materials: MaterialTag[];
  nutrition?: number;
  healInstant?: number;
  buff?: ItemFoodBuffDef;
  wealth: number;
  influencePerUnit: number;
  equipSlot?: EquipSlotKind;
  handsRequired?: 1 | 2;
  requiredFact?: string | null;
  statModifiers?: ItemStatModifiers;
  craftedAt?: ComponentType[];
  craftCost?: ItemInventory;
  craftTicks?: number;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const ITEM_CATALOG: Record<ItemId, ItemDefinition> = cloneJson(
  rawItemsCatalog.items as unknown as Record<ItemId, ItemDefinition>
);

export function getItemDef(itemId: ItemId): ItemDefinition | undefined {
  return ITEM_CATALOG[itemId];
}

export function getItemSize(itemId: ItemId): number {
  return Math.max(0.5, ITEM_CATALOG[itemId]?.size ?? 1);
}

export function getItemCategory(itemId: ItemId): ItemCategory {
  return ITEM_CATALOG[itemId]?.category ?? 'material';
}

export function itemHasTag(itemId: ItemId, tag: string): boolean {
  const def = ITEM_CATALOG[itemId];
  if (!def) return false;
  return def.tags.includes(tag) || def.materials.includes(tag) || def.category === tag;
}
