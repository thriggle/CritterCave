import { COMPONENT_CATALOG } from '../data/components';
import {
  APPRENTICE_MENTOR_PONDER_BONUS,
  APPRENTICESHIP_DURATION_TICKS,
  BED_HEAL_PER_TICK,
  CLAYWORKS_INSCRIBE_COST,
  CLAYWORKS_INSCRIBE_TICKS,
  DEFAULT_MAX_NOTIONS,
  ENERGY_DRAIN_IDLE_PER_TICK,
  ENERGY_DRAIN_WORK_PER_TICK,
  ENERGY_RECOVER_BED_PER_TICK,
  ENERGY_RECOVER_FLOOR_PER_TICK,
  ENERGY_SLEEP_THRESHOLD,
  ENERGY_WAKE_THRESHOLD,
  EXPAND_DIG_YIELD,
  EXPAND_TO_LARGE_TICKS,
  GRUB_FARM_CYCLE_TICKS,
  GRUB_FARM_YIELD_GRUBS,
  HUNGER_DRAIN_PER_TICK_ADULT,
  HUNGER_DRAIN_PER_TICK_HATCHLING,
  HUNGER_EAT_THRESHOLD,
  IDLE_RECUPERATE_HEALTH_THRESHOLD,
  LARGE_CHAMBER_SLOTS,
  LARGE_DIG_TICKS,
  LARGE_DIG_YIELD,
  MAX_PERSONAL_RATIONS,
  NOTION_TRANSFER_TICKS,
  PREFERRED_FOOD_NUTRITION_MULT,
  RATION_HUNGER_RESTORE,
  SELF_AWAKENING_DURATION_TICKS,
  SMALL_DIG_TICKS,
  SMALL_DIG_YIELD,
  SMOKE_COUGH_THRESHOLD,
  SMOKE_HEALTH_DRAIN_PER_TICK,
  STARVATION_HEALTH_DRAIN_PER_TICK,
  TRAVEL_PROGRESS_PER_TICK,
  WORKSHOP_BED_HEAL_BONUS_MULT,
  WORKSHOP_TEND_HEAL_PER_TICK
} from '../data/constants';
import { getItemDef, getItemSize, itemHasTag } from '../data/items';
import { FACT_CATALOG, NOTION_CATALOG } from '../data/progression';
import { t } from '../data/strings';
import {
  Cave,
  Chamber,
  ChamberSlot,
  Critter,
  CritterHaulTask,
  GameState
} from '../types/state';
import { promoteCritterToShaman } from './breeding';
import { getChamberSmokeWorkMultiplier } from './environment';
import { addLog, unlockFactIfMissing } from './factory';
import { findShortestPath } from './graph';
import { countEggsInNestSlot } from './incubation';
import {
  canCritterAdvanceApprenticeship,
  dropCritterCargoAndEgg,
  findStoredAuthorityRegaliaId,
  hasRunnableCraftMaterials,
  isShamanEligibleForNotionTransfer,
  removeNotionTransfers
} from './invariants';
import {
  equipItemOnCritter,
  finalizeChamberExcavation,
  findBuildInputHaulTask,
  findCraftInputHaulTask,
  findIdleSweeperHaulTask,
  getFloorClutterMultiplier
} from './logistics';
import {
  advanceWorkshopWork,
  hasPendingWorkshopWork,
  trySparkNotionFromObservation
} from './progression';
import {
  addInventoryInto,
  addItemCount,
  canSlotStoreItem,
  chooseBestFoodItemFromInventory,
  createChamberSlot,
  createEmptyInventory,
  findNearestEdibleFoodSourceForCritter,
  findNearestStorageForItem,
  getItemCount,
  getSlotMaxFitCount,
  hasAnyItems
} from './resources';
import {
  addDomainExperience,
  applyItemFoodBuff,
  getCritterBedHealMultiplier,
  getEffectiveCarryBulk,
  getEffectiveDomainSkill,
  hasEquippedAuthorityRegalia,
  hasFullShamanMantle,
  hasRecognizableAuthority,
  recordWitnessedEvent,
  tickCritterBuffs
} from './stats';

/**
 * Advances a critter 1 tick toward `goalNodeId` along the cave graph.
 * Returns `true` once the critter is physically standing at `goalNodeId`.
 */
export function moveCritterToward(cave: Cave, critter: Critter, goalNodeId: string): boolean {
  if (critter.location.chamberId === goalNodeId && !critter.location.movingToChamberId) {
    critter.location.pathQueue = [];
    critter.location.travelProgress = 0;
    return true;
  }

  if (critter.location.movingToChamberId) {
    const nextNode = critter.location.movingToChamberId;
    const activeConn = Object.values(cave.connections).find(
      (c) =>
        (c.fromId === critter.location.chamberId && c.toId === nextNode) ||
        (c.toId === critter.location.chamberId && c.fromId === nextNode)
    );
    const ladderMult = activeConn?.enhancements.includes('ladder') ? 1.45 : 1;
    critter.location.travelProgress += TRAVEL_PROGRESS_PER_TICK * ladderMult;
    if (critter.location.travelProgress >= 1) {
      critter.location.chamberId = critter.location.movingToChamberId;
      critter.location.movingToChamberId = null;
      critter.location.travelProgress = 0;
      critter.location.pathQueue = [];
      return critter.location.chamberId === goalNodeId;
    } else {
      return false;
    }
  }

  if (critter.location.chamberId === goalNodeId) {
    critter.location.pathQueue = [];
    return true;
  }

  const path = findShortestPath(cave, critter.location.chamberId, goalNodeId);
  if (!path || path.length === 0) {
    critter.location.pathQueue = [];
    return false;
  }

  critter.location.movingToChamberId = path[0];
  critter.location.pathQueue = path.slice(1);
  critter.location.travelProgress = TRAVEL_PROGRESS_PER_TICK;
  return false;
}

function moveOrAbortIfUnreachable(
  cave: Cave,
  critter: Critter,
  goalNodeId: string
): 'arrived' | 'moving' | 'unreachable' {
  if (critter.location.chamberId === goalNodeId && !critter.location.movingToChamberId) {
    critter.location.pathQueue = [];
    critter.location.travelProgress = 0;
    return 'arrived';
  }
  if (critter.location.movingToChamberId) {
    return moveCritterToward(cave, critter, goalNodeId) ? 'arrived' : 'moving';
  }
  const path = findShortestPath(cave, critter.location.chamberId, goalNodeId);
  if (!path || path.length === 0) {
    critter.location.pathQueue = [];
    return 'unreachable';
  }
  return moveCritterToward(cave, critter, goalNodeId) ? 'arrived' : 'moving';
}

function findAvailableDenBed(
  cave: Cave,
  critter: Critter,
  allCritters: Record<string, Critter>,
  options?: { avoidNodeIds?: Set<string>; requireClean?: boolean }
): { chamberId: string; slotIndex: number } | null {
  let bestClean: { chamberId: string; slotIndex: number; distance: number } | null = null;
  let bestAny: { chamberId: string; slotIndex: number; distance: number } | null = null;

  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    if (options?.avoidNodeIds?.has(ch.id)) continue;
    const isClean = ch.env.smoke < SMOKE_COUGH_THRESHOLD;
    if (options?.requireClean && !isClean) continue;
    const path = findShortestPath(cave, critter.location.chamberId, ch.id);
    if (path === null) continue;

    for (const slot of ch.slots) {
      if (slot.component !== 'den' || slot.buildingComponent) continue;
      const cap = COMPONENT_CATALOG['den'].bedCapacity;
      const sleepers = Object.values(allCritters).filter(
        (other) =>
          other.id !== critter.id &&
          other.needs.health > 0 &&
          other.activity === 'sleeping_bed' &&
          other.sleepingChamberId === ch.id &&
          other.sleepingSlotIndex === slot.index
      ).length;

      if (sleepers < cap) {
        if (!bestAny || path.length < bestAny.distance) {
          bestAny = { chamberId: ch.id, slotIndex: slot.index, distance: path.length };
        }
        if (isClean && (!bestClean || path.length < bestClean.distance)) {
          bestClean = { chamberId: ch.id, slotIndex: slot.index, distance: path.length };
        }
      }
    }
  }

  const chosen = bestClean ?? bestAny;
  return chosen ? { chamberId: chosen.chamberId, slotIndex: chosen.slotIndex } : null;
}

function hasActiveStaffedWorkshop(cave: Cave, allCritters: Record<string, Critter>): boolean {
  return Object.values(allCritters).some((c) => {
    if (
      c.caveId !== cave.id ||
      c.needs.health <= 0 ||
      c.role !== 'shaman' ||
      c.assignment.mode !== 'chamber' ||
      !c.assignment.targetId ||
      c.assignment.slotIndex === null ||
      c.activity === 'on_mission'
    ) {
      return false;
    }
    const ch = cave.chambers[c.assignment.targetId];
    const slot = ch?.slots[c.assignment.slotIndex];
    return Boolean(ch?.excavated && slot?.component === 'shaman_workshop' && !slot.buildingComponent);
  });
}

function eatOnePersonalRation(state: GameState, cave: Cave, critter: Critter): void {
  const foodId = critter.carriedRations.shift();
  if (!foodId) return;

  const def = getItemDef(foodId);
  const baseNutrition = def?.nutrition ?? RATION_HUNGER_RESTORE;
  const isPreferred = critter.preferredFoodTags.some((tag) => itemHasTag(foodId, tag));
  const nutritionGain = Math.round(
    baseNutrition * (isPreferred ? PREFERRED_FOOD_NUTRITION_MULT : 1)
  );

  critter.needs.hunger = Math.min(100, critter.needs.hunger + nutritionGain);
  cave.foodLedger.consumedToday += 1;
  critter.starvingAlerted = false;

  // Restorative instant heal + timed food buffs
  if (def?.healInstant && def.healInstant > 0) {
    critter.needs.health = Math.min(100, critter.needs.health + def.healInstant);
  }
  applyItemFoodBuff(state, critter, foodId);

  // Morbid reflection memory when eating a cooled dormant clutch egg
  if (foodId === 'cold_egg') {
    recordWitnessedEvent(
      state,
      critter,
      'nursing',
      'ate_cold_egg',
      t('sim.needs.witnessColdEgg')
    );
    trySparkNotionFromObservation(state, critter, 'ate_cold_egg');
  }

  // Stage 2 Development: record consumed food & material tags onto hatchling dietExposure
  if (critter.role === 'hatchling' && def) {
    const uniqueTags = new Set<string>([...def.tags, ...def.materials]);
    uniqueTags.delete('food');
    for (const tag of uniqueTags) {
      critter.dietExposure[tag] = (critter.dietExposure[tag] ?? 0) + 1;
    }
  }
}

function refillPersonalRationsHere(cave: Cave, critter: Critter): boolean {
  const ch = cave.chambers[critter.location.chamberId];
  if (!ch || !ch.excavated) return false;

  let refilled = false;
  while (critter.carriedRations.length < MAX_PERSONAL_RATIONS) {
    let grabbed = false;

    for (const slot of ch.slots) {
      if (!slot.component) continue;
      const picked = chooseBestFoodItemFromInventory(critter, slot.stored);
      if (picked) {
        addItemCount(slot.stored, picked, -1);
        critter.carriedRations.push(picked);
        grabbed = true;
        refilled = true;
        break;
      }
    }

    if (!grabbed) {
      const picked = chooseBestFoodItemFromInventory(critter, ch.floorPile);
      if (picked) {
        addItemCount(ch.floorPile, picked, -1);
        critter.carriedRations.push(picked);
        grabbed = true;
        refilled = true;
      }
    }

    if (!grabbed) break;
  }

  return refilled;
}

function executeHaulStep(
  state: GameState,
  cave: Cave,
  critter: Critter,
  task: CritterHaulTask
): void {
  critter.activity = 'hauling';

  // Physical floor-egg hauling to an Egg Nest!
  if (task.kind === 'haul_egg') {
    const egg = task.eggId ? state.eggs[task.eggId] : undefined;
    if (!egg) {
      critter.carryingEggId = null;
      critter.haulTask = null;
      return;
    }

    if (!task.pickedUp) {
      if (egg.nestedSlotIndex !== null) {
        critter.haulTask = null;
        return;
      }
      const moveState = moveOrAbortIfUnreachable(cave, critter, egg.chamberId);
      if (moveState === 'moving') return;
      if (moveState === 'unreachable') {
        dropCritterCargoAndEgg(state, cave, critter);
        critter.haulTask = null;
        critter.activity = 'idle';
        return;
      }

      critter.carryingEggId = egg.id;
      task.pickedUp = true;
      return;
    }

    const eggDeliverState = moveOrAbortIfUnreachable(cave, critter, task.destChamberId);
    if (eggDeliverState === 'moving') return;
    if (eggDeliverState === 'unreachable') {
      dropCritterCargoAndEgg(state, cave, critter);
      critter.haulTask = null;
      critter.activity = 'idle';
      return;
    }

    const destChamber = cave.chambers[task.destChamberId];
    const destSlot = destChamber?.slots[task.destSlotIndex];
    const cap = COMPONENT_CATALOG.egg_nest.eggCapacity;
    const currentCount = destChamber
      ? countEggsInNestSlot(state, cave.id, destChamber.id, task.destSlotIndex, egg.id)
      : cap;

    if (
      destChamber &&
      destChamber.excavated &&
      destSlot &&
      destSlot.component === 'egg_nest' &&
      !destSlot.buildingComponent &&
      currentCount < cap
    ) {
      egg.chamberId = destChamber.id;
      egg.nestedSlotIndex = destSlot.index;
      egg.targetNestChamberId = null;
      egg.targetNestSlotIndex = null;
      addDomainExperience(critter, 'nursing', 1.2);
      addLog(
        state,
        'info',
        t('sim.needs.logNestledEgg', {
          critter: critter.name,
          eggId: egg.id,
          chamber: destChamber.name
        })
      );
    } else {
      const fallbackCh =
        destChamber && destChamber.excavated
          ? destChamber
          : cave.chambers[critter.location.chamberId];
      if (fallbackCh) {
        egg.chamberId = fallbackCh.id;
      }
      egg.nestedSlotIndex = null;
      egg.targetNestChamberId = null;
      egg.targetNestSlotIndex = null;
    }

    critter.carryingEggId = null;
    critter.haulTask = null;
    return;
  }

  if (!task.pickedUp) {
    const pickupState = moveOrAbortIfUnreachable(cave, critter, task.sourceChamberId);
    if (pickupState === 'moving') return;
    if (pickupState === 'unreachable') {
      dropCritterCargoAndEgg(state, cave, critter);
      critter.haulTask = null;
      critter.activity = 'idle';
      return;
    }

    const srcChamber = cave.chambers[task.sourceChamberId];
    if (!srcChamber) {
      dropCritterCargoAndEgg(state, cave, critter);
      critter.haulTask = null;
      return;
    }

    const srcBundle =
      task.sourceSlotIndex !== null
        ? srcChamber.slots[task.sourceSlotIndex]?.stored
        : srcChamber.floorPile;
    if (!srcBundle) {
      dropCritterCargoAndEgg(state, cave, critter);
      critter.haulTask = null;
      return;
    }

    const pickedBundle = createEmptyInventory();
    for (const [itemId, wanted] of Object.entries(task.items)) {
      const avail = getItemCount(srcBundle, itemId);
      const take = Math.min(wanted, avail);
      if (take > 0) {
        addItemCount(srcBundle, itemId, -take);
        addItemCount(pickedBundle, itemId, take);
      }
    }

    if (!hasAnyItems(pickedBundle)) {
      critter.haulTask = null;
      return;
    }

    // Never silently overwrite pre-existing cargo during pickup
    if (hasAnyItems(critter.cargo)) {
      dropCritterCargoAndEgg(state, cave, critter);
    }

    critter.cargo = pickedBundle;
    task.items = { ...pickedBundle };
    task.pickedUp = true;
    return;
  }

  // Deliver picked-up mixed cargo to destination
  const deliverState = moveOrAbortIfUnreachable(cave, critter, task.destChamberId);
  if (deliverState === 'moving') return;
  if (deliverState === 'unreachable') {
    dropCritterCargoAndEgg(state, cave, critter);
    critter.haulTask = null;
    critter.activity = 'idle';
    return;
  }

  const destChamber = cave.chambers[task.destChamberId];
  const destSlot = destChamber?.slots[task.destSlotIndex];
  if (!destChamber || !hasAnyItems(critter.cargo)) {
    if (hasAnyItems(critter.cargo)) {
      dropCritterCargoAndEgg(state, cave, critter);
    } else {
      critter.cargo = createEmptyInventory();
    }
    critter.haulTask = null;
    return;
  }

  if (
    (task.kind === 'build_input' && destSlot && destSlot.buildingComponent) ||
    (task.kind === 'craft_input' &&
      destSlot &&
      ((destSlot.craftingItemId && (destSlot.craftQueueCount ?? 0) > 0) ||
        (destSlot.component === 'clayworks' && Boolean(destSlot.inscribingFactId))))
  ) {
    addInventoryInto(destSlot.deliveredMaterials, critter.cargo);
  } else if (task.kind === 'refuel_fire' && destSlot && destSlot.component === 'fire_pit') {
    const woodAmt = getItemCount(critter.cargo, 'wood');
    destSlot.fuelBuffer = Math.min(200, destSlot.fuelBuffer + woodAmt * 100);
    addDomainExperience(critter, 'fire', 1.2);
  } else if (destSlot && destSlot.component) {
    for (const [itemId, amt] of Object.entries(critter.cargo)) {
      if (amt <= 0) continue;
      const maxFit = getSlotMaxFitCount(destSlot, itemId);
      const fit = Math.min(maxFit, amt);
      if (fit > 0) {
        addItemCount(destSlot.stored, itemId, fit);
      }
      const leftover = amt - fit;
      if (leftover > 0) {
        addItemCount(destChamber.floorPile, itemId, leftover);
      }
    }
  } else {
    addInventoryInto(destChamber.floorPile, critter.cargo);
  }

  critter.cargo = createEmptyInventory();
  critter.haulTask = null;
}

function advanceClayworksInscription(
  state: GameState,
  cave: Cave,
  critter: Critter,
  chamber: Chamber,
  slot: ChamberSlot,
  envWorkMult: number
): boolean {
  if (!slot.inscribingFactId) return false;
  const carryBulk = getEffectiveCarryBulk(critter);
  const costEntries = Object.entries(CLAYWORKS_INSCRIBE_COST);
  const needsMaterials = costEntries.some(
    ([matId, req]) => getItemCount(slot.deliveredMaterials, matId) < req
  );

  if (needsMaterials) {
    const inputTask = findCraftInputHaulTask(
      cave,
      critter.location.chamberId,
      chamber.id,
      slot.index,
      carryBulk
    );
    if (inputTask) {
      critter.haulTask = inputTask;
      executeHaulStep(state, cave, critter, inputTask);
      return true;
    }
    return false;
  }

  if (!moveCritterToward(cave, critter, chamber.id)) {
    critter.activity = 'working';
    return true;
  }

  critter.activity = 'working';
  const skillMult = 1 + getEffectiveDomainSkill(critter, 'crafting') * 0.004;
  slot.inscribeProgress = Math.min(
    100,
    (slot.inscribeProgress ?? 0) + (100 / CLAYWORKS_INSCRIBE_TICKS) * envWorkMult * skillMult
  );
  slot.workProgress = slot.inscribeProgress;
  addDomainExperience(critter, 'crafting', 0.04);
  addDomainExperience(critter, 'arcane', 0.03);
  addDomainExperience(critter, 'fire', 0.03);

  if (slot.inscribeProgress >= 100) {
    for (const [matId, req] of costEntries) {
      addItemCount(slot.deliveredMaterials, matId, -req);
    }
    const factId = slot.inscribingFactId;
    slot.inscribingFactId = null;
    slot.inscribeProgress = 0;
    slot.workProgress = 0;

    if (!cave.inscribedTablets) cave.inscribedTablets = [];
    cave.inscribedTablets.push({
      id: `ctab_${state.nextIdCounter++}`,
      factId,
      inscribedDay: state.day,
      inscribedBy: critter.name
    });
    cave.metrics.wealth = Math.max(cave.metrics.wealth, 0);

    const unlockedWritten = unlockFactIfMissing(state, 'written_records');
    const factName = FACT_CATALOG[factId]?.name ?? factId;
    addLog(
      state,
      'discovery',
      t('sim.needs.logTabletInscribed', {
        critter: critter.name,
        fact: factName,
        unlocked: unlockedWritten ? t('sim.needs.unlockedWrittenRecords') : ''
      }),
      {
        title: t('sim.needs.tabletInscribedTitle', { fact: factName }),
        detail: t('sim.needs.tabletInscribedDetail', {
          chamber: chamber.name,
          critter: critter.name
        }),
        focusEntity: { type: 'chamber', id: chamber.id, label: chamber.name }
      }
    );
  }
  return true;
}

function advanceSlotEquipmentCraft(
  state: GameState,
  cave: Cave,
  critter: Critter,
  chamber: Chamber,
  slot: ChamberSlot,
  envWorkMult: number
): boolean {
  if (!slot.craftingItemId || (slot.craftQueueCount ?? 0) <= 0) {
    return false;
  }

  const itemDef = getItemDef(slot.craftingItemId);
  if (!itemDef || !itemDef.craftCost) {
    slot.craftingItemId = null;
    slot.craftQueueCount = 0;
    slot.craftProgress = 0;
    return false;
  }

  const carryBulk = getEffectiveCarryBulk(critter);
  const needsMaterials = Object.entries(itemDef.craftCost).some(
    ([matId, req]) => getItemCount(slot.deliveredMaterials, matId) < req
  );

  if (needsMaterials) {
    const inputTask = findCraftInputHaulTask(
      cave,
      critter.location.chamberId,
      chamber.id,
      slot.index,
      carryBulk
    );
    if (inputTask) {
      critter.haulTask = inputTask;
      executeHaulStep(state, cave, critter, inputTask);
      return true;
    }
    return false;
  }

  if (!moveCritterToward(cave, critter, chamber.id)) {
    critter.activity = 'working';
    return true;
  }

  critter.activity = 'working';
  const craftTicks = Math.max(20, itemDef.craftTicks ?? 150);
  const craftSkillMult = 1 + getEffectiveDomainSkill(critter, 'crafting') * 0.004;
  slot.craftProgress = Math.min(
    100,
    (slot.craftProgress ?? 0) + (100 / craftTicks) * envWorkMult * craftSkillMult
  );
  slot.workProgress = slot.craftProgress;
  addDomainExperience(critter, 'crafting', 0.05);
  if (itemHasTag(itemDef.id, 'weapon')) {
    addDomainExperience(critter, 'smacking', 0.02);
  }

  if (chamber.env.heat >= 30 || chamber.env.smoke >= 20) {
    addDomainExperience(critter, 'fire', 0.02);
  }
  if (slot.craftProgress >= 100) {
    for (const [matId, req] of Object.entries(itemDef.craftCost)) {
      if (req > 0) {
        addItemCount(slot.deliveredMaterials, matId, -req);
      }
    }

    const craftedId = itemDef.id;
    const remainingQueue = Math.max(0, (slot.craftQueueCount ?? 1) - 1);
    slot.craftQueueCount = remainingQueue;
    slot.craftProgress = 0;
    slot.workProgress = 0;
    if (remainingQueue <= 0) {
      slot.craftingItemId = null;
    }

    // Store directly inside Armory rack if space permits, else haul to nearest storage or floor
    if (canSlotStoreItem(slot, craftedId) && getSlotMaxFitCount(slot, craftedId) >= 1) {
      addItemCount(slot.stored, craftedId, 1);
    } else {
      const dest = findNearestStorageForItem(cave, chamber.id, craftedId);
      if (dest) {
        critter.cargo = { [craftedId]: 1 };
        critter.haulTask = {
          kind: 'store_loose',
          sourceChamberId: chamber.id,
          sourceSlotIndex: null,
          destChamberId: dest.chamberId,
          destSlotIndex: dest.slotIndex,
          items: { [craftedId]: 1 },
          pickedUp: true
        };
      } else {
        addItemCount(chamber.floorPile, craftedId, 1);
      }
    }

    recordWitnessedEvent(
      state,
      critter,
      'crafting',
      'crafted_gear',
      t('sim.needs.witnessCrafted', { item: itemDef.name, chamber: chamber.name })
    );
    trySparkNotionFromObservation(state, critter, 'crafted_gear');
    addLog(
      state,
      'good',
      t('sim.needs.logCrafted', {
        critter: critter.name,
        item: itemDef.name,
        chamber: chamber.name
      }),
      {
        title: t('sim.needs.craftedTitle', { item: itemDef.name }),
        detail: t('sim.needs.craftedDetail', {
          desc: itemDef.description,
          critter: critter.name,
          chamber: chamber.name
        }),
        focusEntity: { type: 'chamber', id: chamber.id, label: chamber.name }
      }
    );
  }

  return true;
}

function stepAssignedChamberWork(
  state: GameState,
  cave: Cave,
  critter: Critter,
  chamber: Chamber,
  slotIndex: number | null
): boolean {
  const carryBulk = getEffectiveCarryBulk(critter);

  // 1. Unexcavated chamber -> Digging!
  if (!chamber.excavated) {
    if (!moveCritterToward(cave, critter, chamber.id)) {
      critter.activity = 'digging';
      return true;
    }
    critter.activity = 'digging';
    const earthSkillBonus = 1 + getEffectiveDomainSkill(critter, 'earth') * 0.004;
    const totalTicks = chamber.size === 'large' ? LARGE_DIG_TICKS : SMALL_DIG_TICKS;
    chamber.digProgress = Math.min(100, chamber.digProgress + (100 / totalTicks) * earthSkillBonus);
    addDomainExperience(critter, 'earth', 0.04);

    if (chamber.digProgress >= 100) {
      const baseYield = chamber.size === 'large' ? LARGE_DIG_YIELD : SMALL_DIG_YIELD;
      const pocketBonus = chamber.env.elementalTag !== 'none' ? 2 : 0;
      finalizeChamberExcavation(
        state,
        cave,
        chamber,
        baseYield.stone + pocketBonus,
        baseYield.clay + (pocketBonus > 0 ? 1 : 0)
      );
      recordWitnessedEvent(
        state,
        critter,
        'earth',
        'chamber_dug',
        t('sim.needs.witnessDug', { chamber: chamber.name, elem: chamber.env.elementalTag })
      );
      trySparkNotionFromObservation(state, critter, 'chamber_dug');
      const dest = findNearestStorageForItem(cave, chamber.id, 'stone');
      const looseStone = getItemCount(chamber.floorPile, 'stone');
      if (dest && looseStone > 0) {
        const maxCarry = Math.max(1, Math.floor(carryBulk / getItemSize('stone')));
        critter.haulTask = {
          kind: 'store_loose',
          sourceChamberId: chamber.id,
          sourceSlotIndex: null,
          destChamberId: dest.chamberId,
          destSlotIndex: dest.slotIndex,
          items: { stone: Math.min(looseStone, dest.maxFit, maxCarry) },
          pickedUp: false
        };
      }
      for (const assigned of Object.values(state.critters)) {
        if (
          assigned.caveId === cave.id &&
          assigned.assignment.mode === 'chamber' &&
          assigned.assignment.targetId === chamber.id &&
          assigned.assignment.slotIndex === null
        ) {
          assigned.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
        }
      }
    }
    return true;
  }

  // 2. Expanding Small -> Large chamber
  if (chamber.expandingToLarge && slotIndex === null) {
    if (!moveCritterToward(cave, critter, chamber.id)) {
      critter.activity = 'digging';
      return true;
    }
    critter.activity = 'digging';
    const expandWorkMult =
      getFloorClutterMultiplier(chamber) * getChamberSmokeWorkMultiplier(chamber);
    chamber.expandProgress = Math.min(
      100,
      chamber.expandProgress + (100 / EXPAND_TO_LARGE_TICKS) * expandWorkMult
    );
    addDomainExperience(critter, 'earth', 0.04);

    if (chamber.expandProgress >= 100) {
      chamber.expandingToLarge = false;
      chamber.expandProgress = 100;
      chamber.size = 'large';
      while (chamber.slots.length < LARGE_CHAMBER_SLOTS) {
        chamber.slots.push(createChamberSlot(chamber.slots.length, null));
      }
      addItemCount(chamber.floorPile, 'stone', EXPAND_DIG_YIELD.stone);
      addItemCount(chamber.floorPile, 'clay', EXPAND_DIG_YIELD.clay);
      for (const assigned of Object.values(state.critters)) {
        if (
          assigned.caveId === cave.id &&
          assigned.assignment.mode === 'chamber' &&
          assigned.assignment.targetId === chamber.id &&
          assigned.assignment.slotIndex === null
        ) {
          assigned.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
        }
      }
      addLog(
        state,
        'good',
        t('sim.needs.logExpanded', {
          chamber: chamber.name,
          stone: EXPAND_DIG_YIELD.stone,
          clay: EXPAND_DIG_YIELD.clay
        }),
        {
          title: t('sim.needs.expandedTitle', { chamber: chamber.name }),
          detail: t('sim.needs.expandedDetail', {
            stone: EXPAND_DIG_YIELD.stone,
            clay: EXPAND_DIG_YIELD.clay
          }),
          focusEntity: { type: 'chamber', id: chamber.id, label: chamber.name }
        }
      );
    }
    return true;
  }

  // Resolve target slot
  const slot: ChamberSlot | undefined =
    slotIndex !== null
      ? chamber.slots[slotIndex]
      : chamber.slots.find((s) => s.buildingComponent !== null) ??
        chamber.slots.find(
          (s) =>
            s.component !== null &&
            COMPONENT_CATALOG[s.component].maxWorkers > 0 &&
            (s.component !== 'shaman_workshop' || critter.role === 'shaman')
        );

  if (!slot) {
    critter.activity = 'idle';
    return false;
  }

  // 3. Slot under construction -> Fetch required materials first, then hammer buildProgress!
  if (slot.buildingComponent) {
    const def = COMPONENT_CATALOG[slot.buildingComponent];
    const needsMaterials = Object.entries(def.cost).some(
      ([itemId, req]) => getItemCount(slot.deliveredMaterials, itemId) < req
    );

    if (needsMaterials) {
      const inputTask = findBuildInputHaulTask(
        cave,
        critter.location.chamberId,
        chamber.id,
        slot.index,
        carryBulk
      );
      if (inputTask) {
        critter.haulTask = inputTask;
        executeHaulStep(state, cave, critter, inputTask);
        return true;
      }
      critter.activity = 'idle';
      return false;
    }

    if (!moveCritterToward(cave, critter, chamber.id)) {
      critter.activity = 'building';
      return true;
    }

    critter.activity = 'building';
    const buildWorkMult =
      getFloorClutterMultiplier(chamber) *
      getChamberSmokeWorkMultiplier(chamber) *
      (1 + getEffectiveDomainSkill(critter, 'crafting') * 0.003);
    slot.buildProgress = Math.min(
      100,
      slot.buildProgress + (100 / def.buildTicks) * buildWorkMult
    );
    addDomainExperience(critter, 'crafting', 0.04);
    if (chamber.env.heat >= 30 || chamber.env.smoke >= 20) {
      addDomainExperience(critter, 'fire', 0.02);
    }

    if (slot.buildProgress >= 100) {
      const finishedType = slot.buildingComponent;
      slot.component = finishedType;
      slot.buildingComponent = null;
      slot.buildProgress = 100;
      slot.deliveredMaterials = createEmptyInventory();
      slot.workProgress = 0;
      if (finishedType === 'fire_pit') {
        slot.lit = true;
        slot.fuelBuffer = 100;
      }
      recordWitnessedEvent(
        state,
        critter,
        'crafting',
        `built_${finishedType}`,
        t('sim.needs.witnessBuilt', { comp: def.name, chamber: chamber.name })
      );
      trySparkNotionFromObservation(state, critter, `built_${finishedType}`);
      addLog(
        state,
        'good',
        t('sim.needs.logCompleted', { comp: def.name, chamber: chamber.name }),
        {
          title: t('sim.needs.completedTitle', { comp: def.name }),
          detail: t('sim.needs.completedDetail', {
            desc: def.description,
            critter: critter.name,
            chamber: chamber.name
          }),
          focusEntity: { type: 'chamber', id: chamber.id, label: chamber.name }
        }
      );

      if (def.maxWorkers === 0) {
        for (const assigned of Object.values(state.critters)) {
          if (
            assigned.caveId === cave.id &&
            assigned.assignment.mode === 'chamber' &&
            assigned.assignment.targetId === chamber.id &&
            (assigned.assignment.slotIndex === slot.index || assigned.id === critter.id)
          ) {
            assigned.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
          }
        }
      } else {
        const builders = Object.values(state.critters).filter(
          (assigned) =>
            assigned.caveId === cave.id &&
            assigned.needs.health > 0 &&
            assigned.assignment.mode === 'chamber' &&
            assigned.assignment.targetId === chamber.id &&
            (assigned.assignment.slotIndex === slot.index || assigned.id === critter.id)
        );
        const livingShamansCount = Object.values(state.critters).filter(
          (c) => c.caveId === cave.id && c.needs.health > 0 && c.role === 'shaman'
        ).length;
        const isEligibleForBuiltSlot = (candidate: Critter): boolean => {
          if (finishedType !== 'shaman_workshop') return candidate.role !== 'hatchling';
          if (candidate.role === 'shaman') return true;
          if (candidate.role !== 'worker') return false;
          if (livingShamansCount === 0) return true;
          return (
            state.progression.facts.includes('shaman_regalia') &&
            canCritterAdvanceApprenticeship(cave, candidate)
          );
        };
        const ordered = [...builders].sort((a, b) => {
          if (finishedType === 'shaman_workshop') {
            if (a.role === 'shaman' && b.role !== 'shaman') return -1;
            if (b.role === 'shaman' && a.role !== 'shaman') return 1;
          }
          if (a.id === critter.id && b.id !== critter.id) return -1;
          if (b.id === critter.id && a.id !== critter.id) return 1;
          return 0;
        });
        let kept = 0;
        for (const builder of ordered) {
          if (isEligibleForBuiltSlot(builder) && kept < def.maxWorkers) {
            builder.assignment.slotIndex = slot.index;
            kept += 1;
          } else {
            builder.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
          }
        }
      }
    }
    return true;
  }

  // 4. Operational productive slot (Grub Farm, Shaman's Workshop, Egg Nest)
  const envWorkMult =
    getFloorClutterMultiplier(chamber) * getChamberSmokeWorkMultiplier(chamber);

  if (chamber.env.heat >= 30 || chamber.env.smoke >= 20) {
    addDomainExperience(critter, 'fire', 0.02);
  }

  if (slot.component === 'grub_farm') {
    if (!moveCritterToward(cave, critter, chamber.id)) {
      critter.activity = 'working';
      return true;
    }
    critter.activity = 'working';
    const herbBonus = 1 + getEffectiveDomainSkill(critter, 'herbology') * 0.004;
    slot.workProgress += (100 / GRUB_FARM_CYCLE_TICKS) * envWorkMult * herbBonus;
    addDomainExperience(critter, 'herbology', 0.03);

    if (slot.workProgress >= 100) {
      slot.workProgress -= 100;
      cave.foodLedger.producedToday += GRUB_FARM_YIELD_GRUBS;

      const dest = findNearestStorageForItem(cave, chamber.id, 'grubs');
      if (dest) {
        critter.cargo = { grubs: GRUB_FARM_YIELD_GRUBS };
        critter.haulTask = {
          kind: 'store_loose',
          sourceChamberId: chamber.id,
          sourceSlotIndex: null,
          destChamberId: dest.chamberId,
          destSlotIndex: dest.slotIndex,
          items: { grubs: GRUB_FARM_YIELD_GRUBS },
          pickedUp: true
        };
      } else {
        addItemCount(chamber.floorPile, 'grubs', GRUB_FARM_YIELD_GRUBS);
      }
    }
    return true;
  }

  if (slot.component === 'shaman_workshop') {
    const activeSubmitterIds = new Set(
      (cave.notionTransfers ?? []).map((t) => t.submitterId)
    );
    const slotStaff = Object.values(state.critters).filter(
      (c) =>
        c.caveId === cave.id &&
        c.needs.health > 0 &&
        c.assignment.mode === 'chamber' &&
        c.assignment.targetId === chamber.id &&
        c.assignment.slotIndex === slot.index &&
        !activeSubmitterIds.has(c.id)
    );

    if (critter.role === 'worker') {
      // Allow worker in emergency 0-Shaman cave to craft queued regalia too
      const livingShamans = Object.values(state.critters).filter(
        (c) => c.caveId === cave.id && c.needs.health > 0 && c.role === 'shaman'
      );
      if (
        livingShamans.length === 0 &&
        slot.craftingItemId &&
        (slot.craftQueueCount ?? 0) > 0
      ) {
        if (advanceSlotEquipmentCraft(state, cave, critter, chamber, slot, envWorkMult)) {
          return true;
        }
      }

      const mentor = slotStaff.find(
        (c) => c.role === 'shaman' && hasRecognizableAuthority(c)
      );

      if (!mentor && livingShamans.length > 0) {
        critter.activity = 'idle';
        return false;
      }

      if (!moveCritterToward(cave, critter, chamber.id)) {
        critter.activity = 'working';
        return true;
      }

      critter.activity = 'working';
      addDomainExperience(critter, 'arcane', 0.04);
      addDomainExperience(critter, 'social', 0.03);
      addDomainExperience(critter, 'nursing', 0.02);

      if (mentor) {
        // Path 1: Mentored Apprenticeship
        const mantleMult = hasFullShamanMantle(mentor) ? 1.25 : 1;
        critter.apprenticeshipProgress = Math.min(
          100,
          critter.apprenticeshipProgress +
            (100 / APPRENTICESHIP_DURATION_TICKS) * envWorkMult * mantleMult
        );

        if (critter.apprenticeshipProgress >= 100) {
          if (hasEquippedAuthorityRegalia(critter)) {
            promoteCritterToShaman(state, critter, 'apprenticeship');
          } else {
            // Auto-equip an available stored/floor Totem Headdress or Bone Staff (never cargo)
            const regaliaId = findStoredAuthorityRegaliaId(cave);
            if (regaliaId) {
              equipItemOnCritter(state, critter.id, regaliaId);
            } else {
              critter.activity = 'idle';
              return false;
            }
          }
        }
      } else {
        // Path 2: Emergency 0-Shaman Self-Awakening (0.5x speed, no regalia gate)
        critter.apprenticeshipProgress = Math.min(
          100,
          critter.apprenticeshipProgress +
            (100 / SELF_AWAKENING_DURATION_TICKS) * envWorkMult
        );
        slot.workProgress = critter.apprenticeshipProgress;
        if (critter.apprenticeshipProgress >= 100) {
          promoteCritterToShaman(state, critter, 'self_awakening');
        }
      }
      return true;
    }

    if (critter.role !== 'shaman') {
      critter.activity = 'idle';
      return false;
    }

    if (slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
      if (advanceSlotEquipmentCraft(state, cave, critter, chamber, slot, envWorkMult)) {
        return true;
      }
    }

    const hasCoApprentice = slotStaff.some(
      (c) =>
        c.id !== critter.id &&
        c.role === 'worker' &&
        c.location.chamberId === chamber.id &&
        !c.location.movingToChamberId
    );
    const hasCoShaman = slotStaff.some(
      (c) =>
        c.id !== critter.id &&
        c.role === 'shaman' &&
        c.location.chamberId === chamber.id &&
        !c.location.movingToChamberId
    );
    const coWorkerBonusMult = hasCoApprentice
      ? 1 + APPRENTICE_MENTOR_PONDER_BONUS
      : hasCoShaman
        ? 0.75 // 2 Shamans x 0.75 = 1.5x combined diminishing returns
        : 1;

    const hasIdeasOrTablets = hasPendingWorkshopWork(state);
    const injuredTargets = Object.values(state.critters)
      .filter((c) => c.caveId === cave.id && c.needs.health > 0 && c.needs.health < 100)
      .sort((a, b) => a.needs.health - b.needs.health);

    if (!hasIdeasOrTablets && injuredTargets.length === 0) {
      // Stay active at the dais if mentoring a co-assigned Apprentice who can still advance!
      if (slotStaff.some((c) => canCritterAdvanceApprenticeship(cave, c))) {
        if (!moveCritterToward(cave, critter, chamber.id)) {
          critter.activity = 'working';
          return true;
        }
        critter.activity = 'working';
        addDomainExperience(critter, 'social', 0.03);
        return true;
      }
      slot.workProgress = 0;
      critter.activity = 'idle';
      return false;
    }

    if (!moveCritterToward(cave, critter, chamber.id)) {
      critter.activity = hasIdeasOrTablets ? 'working' : 'tending_wounds';
      return true;
    }

    if (hasIdeasOrTablets) {
      critter.activity = 'working';
      return advanceWorkshopWork(state, critter, slot, envWorkMult, coWorkerBonusMult);
    }

    // Active wound-tending when staffed Shaman has no Idea/Tablet queued
    critter.activity = 'tending_wounds';
    const patient = injuredTargets[0];
    const prevHp = patient.needs.health;
    const nursingScale = 1 + getEffectiveDomainSkill(critter, 'nursing') * 0.01;
    patient.needs.health = Math.min(
      100,
      patient.needs.health + WORKSHOP_TEND_HEAL_PER_TICK * nursingScale * envWorkMult
    );
    addDomainExperience(critter, 'nursing', 0.04);
    addDomainExperience(critter, 'herbology', 0.02);
    if (prevHp < 100 && patient.needs.health >= 100) {
      recordWitnessedEvent(
        state,
        critter,
        'nursing',
        'tended_wounds',
        t('sim.needs.witnessTended', { patient: patient.name })
      );
      trySparkNotionFromObservation(state, critter, 'tended_wounds');
    }
    slot.workProgress = Math.floor(patient.needs.health);
    return true;
  }

  if (slot.component === 'armory') {
    if (slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
      if (advanceSlotEquipmentCraft(state, cave, critter, chamber, slot, envWorkMult)) {
        return true;
      }
    }
    slot.workProgress = 0;
    critter.activity = 'idle';
    return false;
  }

  if (slot.component === 'clayworks') {
    if (slot.inscribingFactId) {
      if (advanceClayworksInscription(state, cave, critter, chamber, slot, envWorkMult)) {
        return true;
      }
    }
    if (slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
      if (advanceSlotEquipmentCraft(state, cave, critter, chamber, slot, envWorkMult)) {
        return true;
      }
    }
    slot.workProgress = 0;
    critter.activity = 'idle';
    return false;
  }

  if (slot.component === 'egg_nest') {
    const eggsHere = Object.values(state.eggs).filter(
      (e) => e.caveId === cave.id && e.chamberId === chamber.id
    );
    if (eggsHere.length === 0) {
      slot.workProgress = 0;
      critter.activity = 'idle';
      return false;
    }
    if (!moveCritterToward(cave, critter, chamber.id)) {
      critter.activity = 'working';
      return true;
    }
    critter.activity = 'working';
    addDomainExperience(critter, 'nursing', 0.03);
    const leadProgress = Math.max(...eggsHere.map((e) => e.progress));
    slot.workProgress = Math.min(100, leadProgress);
    return true;
  }

  critter.activity = 'idle';
  return false;
}

/**
 * Releases any active NotionTransfer reservation held by a submitter (e.g., when
 * pausing conveyance to sleep or fetch rations), leaving the notion safely in
 * `critter.notions` so they can re-claim later if a Shaman slot remains open.
 */
export function releaseSubmitterNotionTransfer(
  cave: Cave,
  critter: Critter,
  state?: GameState
): void {
  if (state) {
    removeNotionTransfers(state, cave, (t) => t.submitterId === critter.id);
    return;
  }
  if (!Array.isArray(cave.notionTransfers) || cave.notionTransfers.length === 0) return;
  const released = cave.notionTransfers.filter((t) => t.submitterId === critter.id);
  if (released.length === 0) return;

  cave.notionTransfers = cave.notionTransfers.filter((t) => t.submitterId !== critter.id);
  if (
    critter.activity === 'conveying_notion' ||
    (critter.assignment.mode === 'chamber' &&
      !critter.assignment.pinned &&
      released.some(
        (t) =>
          t.workshopChamberId === critter.assignment.targetId &&
          t.workshopSlotIndex === critter.assignment.slotIndex
      ))
  ) {
    critter.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
    if (critter.activity === 'conveying_notion') {
      critter.activity = 'idle';
    }
  }
}

export function stepCritterNeedsAndWork(state: GameState): void {
  const deadIds: string[] = [];

  for (const critter of Object.values(state.critters)) {
    if (critter.needs.health <= 0) {
      deadIds.push(critter.id);
      continue;
    }

    const cave = state.caves[critter.caveId];
    if (!cave) continue;

    // 0. Tick active food/poultice buffs (restorative regen, bravery boosts, etc.)
    const buffHeal = tickCritterBuffs(critter);
    if (buffHeal > 0) {
      critter.needs.health = Math.min(100, critter.needs.health + buffHeal);
    }

    // 1. Continuous hunger decay
    const hungerDrain =
      critter.role === 'hatchling'
        ? HUNGER_DRAIN_PER_TICK_HATCHLING
        : HUNGER_DRAIN_PER_TICK_ADULT;
    critter.needs.hunger = Math.max(0, critter.needs.hunger - hungerDrain);

    // Quick in-place meal from personal ration pouch when hungry (< 40)
    if (critter.needs.hunger < HUNGER_EAT_THRESHOLD && critter.carriedRations.length > 0) {
      eatOnePersonalRation(state, cave, critter);
    }

    // Starvation health drain at 0 hunger
    if (critter.needs.hunger <= 0) {
      critter.needs.health = Math.max(
        0,
        critter.needs.health - STARVATION_HEALTH_DRAIN_PER_TICK
      );
      if (!critter.starvingAlerted) {
        critter.starvingAlerted = true;
        addLog(
          state,
          'danger',
          t('sim.needs.logStarving', { name: critter.name })
        );
      }
      if (critter.needs.health <= 0) {
        addLog(state, 'danger', t('sim.needs.logStarvedDead', { name: critter.name }));
        deadIds.push(critter.id);
        continue;
      }
    }

    // Off-map foraging / mission critters are stepped by missions.ts
    if (critter.activity === 'on_mission') {
      continue;
    }

    // Active raid defense / fleeing overrides normal idle chores temporarily (never stalls mission commuters)
    if (critter.assignment.mode !== 'mission') {
      const caveRaids = Object.values(state.raids ?? {}).filter((r) => r.caveId === cave.id);
      const hasLiveRaid = caveRaids.some((r) => r.phase !== 'warning');
      if (hasLiveRaid && critter.activity === 'fleeing') {
        const raiderNodes = new Set<string>();
        for (const r of caveRaids) {
          if (r.phase !== 'invading') continue;
          for (const unit of r.raiders) {
            if (unit.hp > 0 && unit.location.nodeId !== 'SURFACE') {
              raiderNodes.add(unit.location.nodeId);
            }
          }
        }
        const denBed = findAvailableDenBed(cave, critter, state.critters, {
          avoidNodeIds: raiderNodes
        });
        if (denBed) {
          moveCritterToward(cave, critter, denBed.chamberId);
        } else {
          const safeExcavated = Object.values(cave.chambers)
            .filter((c) => c.excavated && !raiderNodes.has(c.id))
            .sort((a, b) => b.pos.x - a.pos.x)[0];
          const fallback =
            safeExcavated ??
            Object.values(cave.chambers)
              .filter((c) => c.excavated)
              .sort((a, b) => b.pos.x - a.pos.x)[0];
          if (fallback) moveCritterToward(cave, critter, fallback.id);
        }
        continue;
      }

      const ralliedRaid = caveRaids.find(
        (r) =>
          (r.phase === 'warning' || r.phase === 'invading') &&
          Array.isArray(r.ralliedCritterIds) &&
          r.ralliedCritterIds.includes(critter.id)
      );
      if (ralliedRaid) {
        const targetRaider =
          ralliedRaid.phase === 'invading'
            ? ralliedRaid.raiders.find(
                (r) => r.hp > 0 && r.location.nodeId !== 'SURFACE' && Boolean(cave.chambers[r.location.nodeId])
              )
            : undefined;
        const targetChamberId = targetRaider
          ? targetRaider.location.nodeId
          : ralliedRaid.rallyChamberId ?? null;
        critter.activity = 'fighting';
        if (targetChamberId && cave.chambers[targetChamberId]) {
          moveCritterToward(cave, critter, targetChamberId);
        }
        continue;
      }

      if (hasLiveRaid && critter.activity === 'fighting') {
        const invadingRaid = caveRaids.find((r) => r.phase === 'invading');
        if (!invadingRaid) {
          critter.activity = 'idle';
        } else {
          const targetRaider = invadingRaid.raiders.find(
            (r) => r.hp > 0 && r.location.nodeId !== 'SURFACE' && Boolean(cave.chambers[r.location.nodeId])
          );
          if (targetRaider) {
            moveCritterToward(cave, critter, targetRaider.location.nodeId);
            continue;
          }
        }
      }
    }

    // Mild coughing health drain in heavy underground smoke (smoke >= 75)
    const currentChamber = cave.chambers[critter.location.chamberId];
    if (
      currentChamber &&
      currentChamber.excavated &&
      currentChamber.env.smoke >= SMOKE_COUGH_THRESHOLD
    ) {
      critter.needs.health = Math.max(0, critter.needs.health - SMOKE_HEALTH_DRAIN_PER_TICK);
      if (critter.needs.health <= 0) {
        addLog(state, 'danger', t('sim.needs.logSmokeDead', { name: critter.name }));
        deadIds.push(critter.id);
        continue;
      }
    }

    // 2. Sleeping & Recuperation cycle (Sleeping Den beds heal steadily; bare stone heals 0)
    if (critter.sleepingChamberId !== null) {
      const sCh = cave.chambers[critter.sleepingChamberId];
      const sSlot =
        critter.sleepingSlotIndex !== null ? sCh?.slots[critter.sleepingSlotIndex] : undefined;
      if (!sCh?.excavated || !sSlot || sSlot.component !== 'den' || sSlot.buildingComponent) {
        critter.sleepingChamberId = null;
        critter.sleepingSlotIndex = null;
        if (critter.activity === 'sleeping_bed') {
          critter.activity = 'idle';
        }
      }
    }

    const pendingSleepOrigin = critter.location.movingToChamberId;
    const sleepFoodSearchOrigin =
      pendingSleepOrigin && (pendingSleepOrigin === 'SURFACE' || cave.chambers[pendingSleepOrigin])
        ? pendingSleepOrigin
        : critter.location.chamberId;
    const shouldWakeForHunger =
      critter.carriedRations.length === 0 &&
      critter.needs.hunger < HUNGER_EAT_THRESHOLD &&
      (critter.needs.energy >= ENERGY_SLEEP_THRESHOLD || critter.needs.hunger <= 10) &&
      findNearestEdibleFoodSourceForCritter(cave, sleepFoodSearchOrigin, critter) !== null;

    const isSleeping =
      critter.activity === 'sleeping_bed' || critter.activity === 'sleeping_floor';
    const needsEnergySleep = critter.needs.energy < ENERGY_SLEEP_THRESHOLD;
    const wantsIdleRecuperation =
      critter.assignment.mode === 'idle' &&
      !critter.haulTask &&
      critter.activity !== 'fetching_rations' &&
      critter.needs.health < IDLE_RECUPERATE_HEALTH_THRESHOLD &&
      findAvailableDenBed(cave, critter, state.critters) !== null;

    if (shouldWakeForHunger && (isSleeping || critter.sleepingChamberId !== null)) {
      critter.sleepingChamberId = null;
      critter.sleepingSlotIndex = null;
      critter.activity = 'idle';
    }

    if (!shouldWakeForHunger && (isSleeping || needsEnergySleep || wantsIdleRecuperation)) {
      // Suspend-on-needs: submitters release their workshop reservation when going to sleep
      releaseSubmitterNotionTransfer(cave, critter, state);

      // Relocate out of a heavily smoky Den only if a cleaner Den bed exists (prevents wake/sleep ping-pong)
      if (
        critter.sleepingChamberId !== null &&
        (cave.chambers[critter.sleepingChamberId]?.env.smoke ?? 0) >= SMOKE_COUGH_THRESHOLD
      ) {
        const cleanerBed = findAvailableDenBed(cave, critter, state.critters, {
          requireClean: true
        });
        if (
          cleanerBed &&
          (cleanerBed.chamberId !== critter.sleepingChamberId ||
            cleanerBed.slotIndex !== critter.sleepingSlotIndex)
        ) {
          critter.sleepingChamberId = cleanerBed.chamberId;
          critter.sleepingSlotIndex = cleanerBed.slotIndex;
        }
      }

      if (critter.sleepingChamberId === null) {
        const bed = findAvailableDenBed(cave, critter, state.critters);
        if (bed) {
          critter.sleepingChamberId = bed.chamberId;
          critter.sleepingSlotIndex = bed.slotIndex;
        }
      }

      if (critter.sleepingChamberId !== null) {
        const arrivedAtBed = moveCritterToward(cave, critter, critter.sleepingChamberId);
        critter.activity = 'sleeping_bed';
        if (arrivedAtBed) {
          critter.needs.energy = Math.min(100, critter.needs.energy + ENERGY_RECOVER_BED_PER_TICK);
          const workshopMult = hasActiveStaffedWorkshop(cave, state.critters)
            ? WORKSHOP_BED_HEAL_BONUS_MULT
            : 1;
          const buffMult = getCritterBedHealMultiplier(critter, cave);
          critter.needs.health = Math.min(
            100,
            critter.needs.health + BED_HEAL_PER_TICK * workshopMult * buffMult
          );
          const hasDenRoommate = Object.values(state.critters).some(
            (other) =>
              other.id !== critter.id &&
              other.caveId === cave.id &&
              other.needs.health > 0 &&
              other.sleepingChamberId === critter.sleepingChamberId
          );
          if (hasDenRoommate) {
            addDomainExperience(critter, 'social', 0.02);
          }
        }
      } else {
        // Nap in-place on bare cave stone (slow energy, zero HP healing)
        critter.activity = 'sleeping_floor';
        critter.needs.energy = Math.min(100, critter.needs.energy + ENERGY_RECOVER_FLOOR_PER_TICK);
      }

      const doneHealing =
        critter.assignment.mode !== 'idle' ||
        critter.sleepingChamberId === null ||
        critter.needs.health >= 98;
      if (critter.needs.energy >= ENERGY_WAKE_THRESHOLD && doneHealing) {
        critter.sleepingChamberId = null;
        critter.sleepingSlotIndex = null;
        critter.activity = 'fetching_rations';
      }
      continue;
    }

    // 3. Refill personal ration pouch at nearest stocked Cache / Makeshift Stash
    const wantsWakeRefill =
      critter.activity === 'fetching_rations' &&
      critter.carriedRations.length < MAX_PERSONAL_RATIONS;
    const urgentHungryFetch =
      critter.needs.hunger < HUNGER_EAT_THRESHOLD && critter.carriedRations.length === 0;

    if (wantsWakeRefill || urgentHungryFetch) {
      const pendingNodeId = critter.location.movingToChamberId;
      const foodSearchOrigin =
        pendingNodeId && (pendingNodeId === 'SURFACE' || cave.chambers[pendingNodeId])
          ? pendingNodeId
          : critter.location.chamberId;
      const foodSrc = findNearestEdibleFoodSourceForCritter(
        cave,
        foodSearchOrigin,
        critter
      );
      if (foodSrc) {
        // Suspend-on-needs: submitters release their workshop reservation when going to eat
        releaseSubmitterNotionTransfer(cave, critter, state);

        critter.activity = 'fetching_rations';
        if (moveCritterToward(cave, critter, foodSrc.chamberId)) {
          refillPersonalRationsHere(cave, critter);
          if (critter.needs.hunger < HUNGER_EAT_THRESHOLD && critter.carriedRations.length > 0) {
            eatOnePersonalRation(state, cave, critter);
          }
          critter.activity = 'idle';
        }
        critter.needs.energy = Math.max(0, critter.needs.energy - ENERGY_DRAIN_IDLE_PER_TICK);
        continue;
      } else {
        if (critter.activity === 'fetching_rations') {
          critter.activity = 'idle';
        }
      }
    }

    // Hatchlings don't perform labor
    if (critter.role === 'hatchling') {
      critter.activity = 'idle';
      critter.needs.energy = Math.max(0, critter.needs.energy - ENERGY_DRAIN_IDLE_PER_TICK);
      continue;
    }

    // 4. Finish any active physical haul trip currently in progress (self-heal orphaned cargo/egg first)
    if (!critter.haulTask && (hasAnyItems(critter.cargo) || critter.carryingEggId)) {
      dropCritterCargoAndEgg(state, cave, critter);
    }
    if (critter.haulTask) {
      executeHaulStep(state, cave, critter, critter.haulTask);
      critter.needs.energy = Math.max(0, critter.needs.energy - ENERGY_DRAIN_WORK_PER_TICK);
      continue;
    }

    // 5. Mission commute (walking to 'SURFACE' before stepping off-map)
    if (critter.assignment.mode === 'mission') {
      if (moveCritterToward(cave, critter, 'SURFACE')) {
        critter.activity = 'on_mission';
      } else {
        critter.activity = 'working';
      }
      critter.needs.energy = Math.max(0, critter.needs.energy - ENERGY_DRAIN_WORK_PER_TICK);
      continue;
    }

    // 5b. Workshop Notion transfer rendezvous (runs before stepAssignedChamberWork so
    // submitters never trigger shaman_workshop apprenticeship logic)
    if (Array.isArray(cave.notionTransfers) && cave.notionTransfers.length > 0) {
      const submitterTransfer = cave.notionTransfers.find((t) => t.submitterId === critter.id);
      if (submitterTransfer) {
        const shaman = state.critters[submitterTransfer.shamanId];
        const wsChamber = cave.chambers[submitterTransfer.workshopChamberId];
        const wsSlot = wsChamber?.slots[submitterTransfer.workshopSlotIndex];
        const submitterHasNotion = (critter.notions ?? []).some(
          (n) => n.id === submitterTransfer.notionInstanceId
        );
        const validTransfer = Boolean(
          shaman &&
            isShamanEligibleForNotionTransfer(
              cave,
              shaman,
              submitterTransfer.workshopChamberId,
              submitterTransfer.workshopSlotIndex
            ) &&
            wsChamber &&
            wsChamber.excavated &&
            wsSlot &&
            wsSlot.component === 'shaman_workshop' &&
            !wsSlot.buildingComponent &&
            submitterHasNotion &&
            !(shaman.notions ?? []).some((n) => n.defId === submitterTransfer.defId) &&
            (shaman.notions?.length ?? 0) < (shaman.maxNotions ?? DEFAULT_MAX_NOTIONS)
        );

        if (!validTransfer) {
          releaseSubmitterNotionTransfer(cave, critter, state);
        } else if (shaman && wsChamber) {
          const arrived = moveCritterToward(
            cave,
            critter,
            submitterTransfer.workshopChamberId
          );
          critter.activity = 'conveying_notion';

          if (arrived) {
            const shamanAtWorkshop =
              shaman.location.chamberId === submitterTransfer.workshopChamberId &&
              !shaman.location.movingToChamberId &&
              shaman.activity === 'receiving_notion';

            if (shamanAtWorkshop) {
              submitterTransfer.progressTicks += 1;
              if (submitterTransfer.progressTicks >= NOTION_TRANSFER_TICKS) {
                if (!Array.isArray(critter.notions)) critter.notions = [];
                if (!Array.isArray(shaman.notions)) shaman.notions = [];
                const idx = critter.notions.findIndex(
                  (n) => n.id === submitterTransfer.notionInstanceId
                );
                const [moved] = idx >= 0 ? critter.notions.splice(idx, 1) : [];
                cave.notionTransfers = cave.notionTransfers.filter(
                  (t) => t.id !== submitterTransfer.id
                );

                if (moved) {
                  shaman.notions.push(moved);
                  const notionDef = NOTION_CATALOG[moved.defId];
                  addLog(
                    state,
                    'discovery',
                    t('sim.needs.logConveyed', {
                      submitter: critter.name,
                      notion: notionDef?.name ?? moved.defId,
                      shaman: shaman.name,
                      chamber: wsChamber.name
                    }),
                    {
                      title: t('sim.needs.conveyedTitle', {
                        notion: notionDef?.name ?? moved.defId
                      }),
                      detail: t('sim.needs.conveyedDetail', {
                        submitter: critter.name,
                        notion: notionDef?.name ?? moved.defId,
                        shaman: shaman.name,
                        chamber: wsChamber.name
                      }),
                      focusEntity: { type: 'critter', id: shaman.id, label: shaman.name },
                      openModal: 'mind'
                    }
                  );
                }

                critter.assignment = {
                  mode: 'idle',
                  targetId: null,
                  slotIndex: null,
                  pinned: false
                };
                critter.activity = 'idle';

                const hasOtherTransfersForShaman = cave.notionTransfers.some(
                  (t) => t.shamanId === shaman.id
                );
                if (!hasOtherTransfersForShaman) {
                  if (shaman.activity === 'receiving_notion') {
                    shaman.activity = 'idle';
                  }
                  if (
                    !shaman.assignment.pinned &&
                    shaman.assignment.mode === 'chamber' &&
                    shaman.assignment.targetId === submitterTransfer.workshopChamberId &&
                    shaman.assignment.slotIndex === submitterTransfer.workshopSlotIndex
                  ) {
                    shaman.assignment = {
                      mode: 'idle',
                      targetId: null,
                      slotIndex: null,
                      pinned: false
                    };
                  }
                }
              }
            }
          }

          const drain = arrived ? ENERGY_DRAIN_IDLE_PER_TICK : ENERGY_DRAIN_WORK_PER_TICK;
          critter.needs.energy = Math.max(0, critter.needs.energy - drain);
          continue;
        }
      }

      if (critter.role === 'shaman') {
        const incoming = cave.notionTransfers.filter((t) => t.shamanId === critter.id);
        if (incoming.length > 0) {
          // Prefer a transfer whose submitter is already waiting at the workshop
          const shamanTransfer =
            incoming.find((t) => {
              const sub = state.critters[t.submitterId];
              return (
                sub &&
                sub.needs.health > 0 &&
                sub.location.chamberId === t.workshopChamberId &&
                !sub.location.movingToChamberId
              );
            }) ?? incoming[0];
          const wsChamber = cave.chambers[shamanTransfer.workshopChamberId];
          const wsSlot = wsChamber?.slots[shamanTransfer.workshopSlotIndex];
          const hasActiveCraftAtSlot = Boolean(
            wsSlot &&
              wsSlot.craftingItemId &&
              (wsSlot.craftQueueCount ?? 0) > 0 &&
              hasRunnableCraftMaterials(
                cave,
                wsSlot,
                CLAYWORKS_INSCRIBE_COST as Record<string, number>
              )
          );

          if (
            isShamanEligibleForNotionTransfer(
              cave,
              critter,
              shamanTransfer.workshopChamberId,
              shamanTransfer.workshopSlotIndex
            ) &&
            wsChamber &&
            wsChamber.excavated &&
            wsSlot &&
            wsSlot.component === 'shaman_workshop' &&
            !wsSlot.buildingComponent &&
            !hasPendingWorkshopWork(state) &&
            !hasActiveCraftAtSlot
          ) {
            moveCritterToward(cave, critter, shamanTransfer.workshopChamberId);
            critter.activity = 'receiving_notion';
            critter.needs.energy = Math.max(
              0,
              critter.needs.energy - ENERGY_DRAIN_IDLE_PER_TICK
            );
            continue;
          }
        }
      }
    }

    // 6. Assigned chamber / slot work
    let worked = false;
    if (critter.assignment.mode === 'chamber' && critter.assignment.targetId) {
      const targetChamber = cave.chambers[critter.assignment.targetId];
      if (targetChamber) {
        worked = stepAssignedChamberWork(
          state,
          cave,
          critter,
          targetChamber,
          critter.assignment.slotIndex
        );
      } else {
        critter.assignment = { mode: 'idle', targetId: null, slotIndex: null };
      }
    }

    // 7. Idle sweepers (with haul_tend duty enabled) automatically haul loose floor piles, floor eggs, refuel Fire Pits, and supply builds!
    if (!worked) {
      const canHaul = critter.jobDuties ? critter.jobDuties.haul_tend !== false : true;
      const sweepTask = canHaul
        ? findIdleSweeperHaulTask(state, cave, critter, state.critters)
        : null;
      if (sweepTask) {
        critter.haulTask = sweepTask;
        executeHaulStep(state, cave, critter, sweepTask);
        worked = true;
      } else {
        critter.activity = 'idle';
      }
    }

    const drain = worked ? ENERGY_DRAIN_WORK_PER_TICK : ENERGY_DRAIN_IDLE_PER_TICK;
    critter.needs.energy = Math.max(0, critter.needs.energy - drain);
  }

  // Remove dead critters (dropping carried cargo/eggs safely) and check Colony Loss / Game Over
  if (deadIds.length > 0) {
    for (const id of deadIds) {
      const dead = state.critters[id];
      if (dead) {
        const cave = state.caves[dead.caveId];
        const dropCh =
          cave?.chambers[dead.location.chamberId] ??
          Object.values(cave?.chambers ?? {}).find((c) => c.excavated);
        if (dropCh && hasAnyItems(dead.cargo)) {
          addInventoryInto(dropCh.floorPile, dead.cargo);
        }
        if (dead.carryingEggId && state.eggs[dead.carryingEggId] && dropCh) {
          state.eggs[dead.carryingEggId].chamberId = dropCh.id;
          state.eggs[dead.carryingEggId].nestedSlotIndex = null;
        }
      }
      delete state.critters[id];
      if (state.selectedEntity?.type === 'critter' && state.selectedEntity.id === id) {
        state.selectedEntity = null;
      }
    }
  }

  if (state.phase === 'playing' && Object.keys(state.critters).length === 0) {
    state.phase = 'gameover';
    state.speed = 0;
    addLog(
      state,
      'danger',
      t('sim.needs.logGameOver')
    );
  }
}
