import { COMPONENT_CATALOG } from '../data/components';
import {
  CLAYWORKS_INSCRIBE_COST,
  GRUB_FARM_CYCLE_TICKS,
  GRUB_FARM_YIELD_GRUBS,
  HUNGER_DRAIN_PER_TICK_ADULT,
  HUNGER_DRAIN_PER_TICK_HATCHLING,
  RATION_HUNGER_RESTORE,
  TICKS_PER_DAY
} from '../data/constants';
import {
  getItemCategory,
  getItemDef,
  getItemSize,
  ITEM_CATALOG,
  itemHasTag
} from '../data/items';
import {
  Cave,
  Chamber,
  ChamberSlot,
  ComponentType,
  Critter,
  ItemCategory,
  ItemId,
  ItemInventory
} from '../types/state';
import { findShortestPath } from './graph';

export function createEmptyInventory(): ItemInventory {
  return {};
}

export function getItemCount(inv: ItemInventory, itemId: ItemId): number {
  return Math.max(0, inv[itemId] ?? 0);
}

export function addItemCount(inv: ItemInventory, itemId: ItemId, delta: number): void {
  const next = Math.max(0, (inv[itemId] ?? 0) + delta);
  if (next <= 0) {
    delete inv[itemId];
  } else {
    inv[itemId] = next;
  }
}

export function addInventoryInto(target: ItemInventory, source: ItemInventory): void {
  for (const [itemId, amt] of Object.entries(source)) {
    if (amt > 0) {
      addItemCount(target, itemId, amt);
    }
  }
}

export function hasAnyItems(inv: ItemInventory): boolean {
  for (const amt of Object.values(inv)) {
    if (amt > 0) return true;
  }
  return false;
}

export function sumInventoryCount(inv: ItemInventory, category?: ItemCategory): number {
  let total = 0;
  for (const [itemId, amt] of Object.entries(inv)) {
    if (amt <= 0) continue;
    if (!category || getItemCategory(itemId) === category) {
      total += amt;
    }
  }
  return total;
}

export function sumInventoryBulk(inv: ItemInventory, category?: ItemCategory): number {
  let total = 0;
  for (const [itemId, amt] of Object.entries(inv)) {
    if (amt <= 0) continue;
    if (!category || getItemCategory(itemId) === category) {
      total += amt * getItemSize(itemId);
    }
  }
  return Number(total.toFixed(2));
}

export function sumFoodCount(inv: ItemInventory, includeDragonFood = true): number {
  let total = 0;
  for (const [itemId, amt] of Object.entries(inv)) {
    if (amt <= 0) continue;
    if (getItemCategory(itemId) !== 'food') continue;
    if (!includeDragonFood && itemId === 'dragonFood') continue;
    total += amt;
  }
  return total;
}

export function sumMaterialCount(inv: ItemInventory): number {
  return sumInventoryCount(inv, 'material');
}

export function sumTreasureCount(inv: ItemInventory): number {
  return sumInventoryCount(inv, 'treasure');
}

export function sumEquipmentCount(inv: ItemInventory): number {
  return sumInventoryCount(inv, 'equipment');
}

export function calculateInventoryWealth(inv: ItemInventory): number {
  let wealth = 0;
  for (const [itemId, amt] of Object.entries(inv)) {
    if (amt <= 0) continue;
    const def = getItemDef(itemId);
    if (def && def.wealth > 0) {
      wealth += amt * def.wealth;
    }
  }
  return wealth;
}

export function createChamberSlot(
  index: number,
  component: ComponentType | null = null
): ChamberSlot {
  return {
    index,
    component,
    buildingComponent: null,
    buildProgress: 0,
    deliveredMaterials: createEmptyInventory(),
    workProgress: 0,
    craftingItemId: null,
    craftQueueCount: 0,
    craftProgress: 0,
    inscribingFactId: null,
    inscribeProgress: 0,
    lit: component === 'fire_pit',
    fuelBuffer: component === 'fire_pit' ? 100 : 0,
    autoGatherEggs: true,
    stored: createEmptyInventory(),
    allowedCategories: null
  };
}

export function syncChamberMirrors(chamber: Chamber): void {
  chamber.component = chamber.slots[0]?.component ?? null;
  chamber.workProgress = chamber.slots[0]?.workProgress ?? 0;
}

export function getSlotAllowedCategories(slot: ChamberSlot): ItemCategory[] {
  if (!slot.component) return [];
  const def = COMPONENT_CATALOG[slot.component];
  if (!def || def.storageCapacity <= 0) return [];
  if (slot.allowedCategories !== null) {
    return slot.allowedCategories.filter((cat) => def.acceptedTags.includes(cat));
  }
  return def.acceptedTags;
}

export function canSlotStoreItem(slot: ChamberSlot, itemId: ItemId): boolean {
  if (!slot.component) return false;
  const def = COMPONENT_CATALOG[slot.component];
  if (!def || def.storageCapacity <= 0) return false;
  const cat = getItemCategory(itemId);
  return getSlotAllowedCategories(slot).includes(cat);
}

export function getSlotRemainingBulk(slot: ChamberSlot): number {
  if (!slot.component) return 0;
  const def = COMPONENT_CATALOG[slot.component];
  if (!def || def.storageCapacity <= 0) return 0;
  return Math.max(0, Number((def.storageCapacity - sumInventoryBulk(slot.stored)).toFixed(2)));
}

export function getSlotMaxFitCount(slot: ChamberSlot, itemId: ItemId): number {
  if (!canSlotStoreItem(slot, itemId)) return 0;
  const remBulk = getSlotRemainingBulk(slot);
  const sz = getItemSize(itemId);
  return Math.floor(remBulk / sz);
}

export function countCaveBeds(cave: Cave): number {
  let beds = 0;
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    for (const slot of ch.slots) {
      if (slot.component) {
        beds += COMPONENT_CATALOG[slot.component].bedCapacity;
      }
    }
  }
  return beds;
}

/**
 * Sums remaining undelivered material commitments across all active construction
 * (`slot.buildingComponent`) and equipment crafting (`slot.craftingItemId`) slots in `cave`.
 * Pass `excludeSlot` to omit a specific slot when validating updates to that slot itself.
 */
export function getReservedCaveMaterialCount(
  cave: Cave,
  itemId: ItemId,
  excludeSlot?: { chamberId: string; slotIndex: number }
): number {
  let reserved = 0;
  for (const ch of Object.values(cave.chambers)) {
    for (const slot of ch.slots) {
      if (
        excludeSlot &&
        excludeSlot.chamberId === ch.id &&
        excludeSlot.slotIndex === slot.index
      ) {
        continue;
      }

      if (slot.buildingComponent) {
        const def = COMPONENT_CATALOG[slot.buildingComponent];
        const req = def?.cost[itemId] ?? 0;
        if (req > 0) {
          const delivered = getItemCount(slot.deliveredMaterials, itemId);
          reserved += Math.max(0, req - delivered);
        }
        continue;
      }

      if (slot.component && slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
        const itemDef = getItemDef(slot.craftingItemId);
        const unitReq = itemDef?.craftCost?.[itemId] ?? 0;
        if (unitReq > 0) {
          const totalReq = unitReq * Math.max(0, slot.craftQueueCount ?? 0);
          const delivered = getItemCount(slot.deliveredMaterials, itemId);
          reserved += Math.max(0, totalReq - delivered);
        }
      }

      if (slot.component === 'clayworks' && slot.inscribingFactId) {
        const costMap = CLAYWORKS_INSCRIBE_COST as Record<string, number>;
        const req = costMap[itemId] ?? 0;
        if (req > 0) {
          const delivered = getItemCount(slot.deliveredMaterials, itemId);
          reserved += Math.max(0, req - delivered);
        }
      }
    }
  }
  return reserved;
}

/**
 * Returns the quantity of `itemId` in `cave.stockpiles` not yet committed to other queued
 * construction or crafting orders.
 */
export function getAvailableCaveMaterialCount(
  cave: Cave,
  itemId: ItemId,
  excludeSlot?: { chamberId: string; slotIndex: number }
): number {
  return Math.max(
    0,
    getItemCount(cave.stockpiles, itemId) -
      getReservedCaveMaterialCount(cave, itemId, excludeSlot)
  );
}

export function syncCaveStockpiles(cave: Cave, crittersMap: Record<string, Critter>): void {
  const safe = createEmptyInventory();
  const total = createEmptyInventory();
  let capBulk = 0;
  let usedBulk = 0;

  for (const ch of Object.values(cave.chambers)) {
    syncChamberMirrors(ch);
    addInventoryInto(total, ch.floorPile);
    if (!ch.excavated) continue;

    for (const slot of ch.slots) {
      if (slot.component) {
        const def = COMPONENT_CATALOG[slot.component];
        if (def.storageCapacity > 0) {
          capBulk += def.storageCapacity;
          usedBulk += sumInventoryBulk(slot.stored);
        }
        addInventoryInto(safe, slot.stored);
        addInventoryInto(total, slot.stored);
      }
    }
  }

  const caveCritters = Object.values(crittersMap).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  );

  for (const critter of caveCritters) {
    if (hasAnyItems(critter.cargo)) {
      addInventoryInto(total, critter.cargo);
    }
  }

  cave.safeStockpiles = safe;
  cave.stockpiles = total;
  cave.storageUsedBulk = Number(usedBulk.toFixed(1));
  cave.storageCapBulk = capBulk;
  cave.metrics.wealth = calculateInventoryWealth(total);

  // Projected daily food delta: staffed operational Grub Farms minus critter daily ration burn
  let dailyConsumption = 0;
  let staffedGrubFarmWorkers = 0;
  for (const critter of caveCritters) {
    const drainPerTick =
      critter.role === 'hatchling'
        ? HUNGER_DRAIN_PER_TICK_HATCHLING
        : HUNGER_DRAIN_PER_TICK_ADULT;
    dailyConsumption += (drainPerTick * TICKS_PER_DAY) / RATION_HUNGER_RESTORE;

    if (
      critter.assignment.mode === 'chamber' &&
      critter.assignment.targetId &&
      critter.assignment.slotIndex !== null
    ) {
      const ch = cave.chambers[critter.assignment.targetId];
      const slot = ch?.slots[critter.assignment.slotIndex];
      if (ch?.excavated && slot?.component === 'grub_farm') {
        staffedGrubFarmWorkers += 1;
      }
    }
  }

  const dailyFarmProduction =
    staffedGrubFarmWorkers * (TICKS_PER_DAY / GRUB_FARM_CYCLE_TICKS) * GRUB_FARM_YIELD_GRUBS;
  cave.foodLedger.projectedNetPerDay = Number(
    (dailyFarmProduction - dailyConsumption).toFixed(1)
  );

  // Continuously update derived foodReserveDays (stockpiles + personal ration pouches)
  const pouchMeals = caveCritters.reduce((sum, c) => sum + c.carriedRations.length, 0);
  const edibleMeals = sumFoodCount(total, false) + pouchMeals;
  cave.foodReserveDays =
    dailyConsumption > 0.0001
      ? Number(Math.min(99, edibleMeals / dailyConsumption).toFixed(2))
      : 99;
}

export function findNearestStorageForItem(
  cave: Cave,
  fromNodeId: string,
  itemId: ItemId
): { chamberId: string; slotIndex: number; distance: number; maxFit: number } | null {
  let best: { chamberId: string; slotIndex: number; distance: number; maxFit: number } | null =
    null;

  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    for (const slot of ch.slots) {
      const maxFit = getSlotMaxFitCount(slot, itemId);
      if (maxFit <= 0) continue;
      const path = findShortestPath(cave, fromNodeId, ch.id);
      if (path === null) continue;
      if (!best || path.length < best.distance) {
        best = { chamberId: ch.id, slotIndex: slot.index, distance: path.length, maxFit };
      }
    }
  }

  return best;
}

export function findNearestItemSource(
  cave: Cave,
  fromNodeId: string,
  itemId: ItemId
): { chamberId: string; slotIndex: number | null; available: number; distance: number } | null {
  let best: {
    chamberId: string;
    slotIndex: number | null;
    available: number;
    distance: number;
  } | null = null;

  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    const path = findShortestPath(cave, fromNodeId, ch.id);
    if (path === null) continue;

    // Prefer sweeping loose floor items first if available
    const floorAvail = getItemCount(ch.floorPile, itemId);
    if (floorAvail > 0) {
      if (!best || path.length < best.distance) {
        best = {
          chamberId: ch.id,
          slotIndex: null,
          available: floorAvail,
          distance: path.length
        };
      }
    }

    for (const slot of ch.slots) {
      if (!slot.component) continue;
      const slotAvail = getItemCount(slot.stored, itemId);
      if (slotAvail > 0) {
        if (!best || path.length < best.distance) {
          best = {
            chamberId: ch.id,
            slotIndex: slot.index,
            available: slotAvail,
            distance: path.length
          };
        }
      }
    }
  }

  return best;
}

export function isFoodItemAllowedForCritter(critter: Critter, itemId: ItemId): boolean {
  const def = ITEM_CATALOG[itemId];
  if (!def || def.category !== 'food') return false;

  // Non-dragon critters avoid reserved dragonFood unless explicitly required/preferred
  if (
    itemId === 'dragonFood' &&
    critter.archetype !== 'dragon_hatchling' &&
    !critter.requiredFoodTags.includes('draconic') &&
    !critter.preferredFoodTags.includes('draconic')
  ) {
    return false;
  }

  if (critter.requiredFoodTags.length > 0) {
    return critter.requiredFoodTags.some((tag) => itemHasTag(itemId, tag));
  }

  return true;
}

/**
 * Picks the best available edible food item from `inv` for `critter`:
 * 1. Enforces `requiredFoodTags` strictly.
 * 2. Injured critters (`health < 85`) prioritize `restorative` foods.
 * 3. Healthy critters conserve `restorative` foods for last.
 * 4. Otherwise prioritizes `preferredFoodTags` before standard foods.
 */
export function chooseBestFoodItemFromInventory(
  critter: Critter,
  inv: ItemInventory
): ItemId | null {
  const candidates = Object.entries(inv)
    .filter(([itemId, amt]) => amt > 0 && isFoodItemAllowedForCritter(critter, itemId))
    .map(([itemId]) => itemId);

  if (candidates.length === 0) return null;

  const isInjured = critter.needs.health < 85;
  const scoreFood = (itemId: ItemId): number => {
    let score = 10;
    const isRestorative = itemHasTag(itemId, 'restorative');
    const isPreferred = critter.preferredFoodTags.some((t) => itemHasTag(itemId, t));

    if (isInjured && isRestorative) score += 100;
    if (!isInjured && isRestorative) score -= 50; // Conserve medicine when healthy
    if (isPreferred) score += 25;

    // Slight tie-breaker toward common staples over rare meat if equal
    if (itemId === 'grubs' || itemId === 'berries') score += 2;
    return score;
  };

  candidates.sort((a, b) => scoreFood(b) - scoreFood(a));
  return candidates[0];
}

export function findNearestEdibleFoodSourceForCritter(
  cave: Cave,
  fromNodeId: string,
  critter: Critter
): {
  chamberId: string;
  slotIndex: number | null;
  itemId: ItemId;
  distance: number;
} | null {
  interface BestFoodCandidate {
    chamberId: string;
    slotIndex: number | null;
    itemId: ItemId;
    distance: number;
    score: number;
  }
  let best: BestFoodCandidate | null = null;

  const isInjured = critter.needs.health < 85;

  const evaluateSource = (
    chamberId: string,
    slotIndex: number | null,
    inv: ItemInventory,
    distance: number
  ) => {
    const picked = chooseBestFoodItemFromInventory(critter, inv);
    if (!picked) return;
    let priorityScore = -distance * 3;
    if (slotIndex !== null) priorityScore += 2; // Prefer safe caches over floor
    if (isInjured && itemHasTag(picked, 'restorative')) priorityScore += 40;
    if (!isInjured && itemHasTag(picked, 'restorative')) priorityScore -= 25;
    if (critter.preferredFoodTags.some((t) => itemHasTag(picked, t))) priorityScore += 8;

    if (!best || priorityScore > best.score) {
      best = { chamberId, slotIndex, itemId: picked, distance, score: priorityScore };
    }
  };

  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    const path = findShortestPath(cave, fromNodeId, ch.id);
    if (path === null) continue;

    for (const slot of ch.slots) {
      if (!slot.component) continue;
      evaluateSource(ch.id, slot.index, slot.stored, path.length);
    }

    evaluateSource(ch.id, null, ch.floorPile, path.length);
  }

  const found = best as BestFoodCandidate | null;
  return found
    ? {
        chamberId: found.chamberId,
        slotIndex: found.slotIndex,
        itemId: found.itemId,
        distance: found.distance
      }
    : null;
}

export function formatInventorySummary(inv: ItemInventory, maxItems = 4): string {
  const entries = Object.entries(inv)
    .filter(([, amt]) => amt > 0)
    .sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return 'Empty';
  const shown = entries.slice(0, maxItems).map(([id, amt]) => `${amt} ${getItemDef(id)?.name ?? id}`);
  if (entries.length > maxItems) shown.push(`+${entries.length - maxItems} more`);
  return shown.join(', ');
}
