import { COMPONENT_CATALOG, ENHANCEMENT_CATALOG } from '../data/components';
import {
  CLAYWORKS_INSCRIBE_COST,
  FIRE_PIT_TICKS_PER_WOOD,
  FLOOR_CLUTTER_THRESHOLD,
  FLOOR_MAX_PENALTY,
  FLOOR_SPOIL_TICKS,
  LARGE_CHAMBER_SLOTS,
  MAX_TRAPS_PER_TUNNEL,
  MAX_TUNNEL_LENGTH,
  SMALL_CHAMBER_SLOTS
} from '../data/constants';
import {
  getItemCategory,
  getItemDef,
  getItemSize,
  ITEM_CATALOG,
  ItemDefinition
} from '../data/items';
import { t, tList } from '../data/strings';
import {
  Cave,
  Chamber,
  ComponentType,
  Critter,
  CritterEquipment,
  CritterHaulTask,
  EnhancementType,
  GameState,
  ItemCategory,
  ItemId
} from '../types/state';
import { stepCaveEnvironment } from './environment';
import { promoteCritterToShaman } from './breeding';
import { addLog, sparkNotionIfMissing } from './factory';
import { findOpenEggNestSlotInChamber } from './incubation';
import {
  areNodesConnected,
  canExpandChamberToLarge,
  distance2D,
  findShortestPath,
  getReachableChambers,
  Point2D,
  updatePocketVisibility,
  validateFreeformDig
} from './graph';
import {
  addInventoryInto,
  addItemCount,
  createChamberSlot,
  createEmptyInventory,
  findNearestItemSource,
  findNearestStorageForItem,
  formatInventorySummary,
  getItemCount,
  getReservedCaveMaterialCount,
  getSlotMaxFitCount,
  hasAnyItems,
  sumInventoryBulk,
  sumInventoryCount,
  sumTreasureCount,
  syncCaveStockpiles
} from './resources';
import { nextId } from './rng';
import {
  addDomainExperience,
  getEffectiveCarryBulk,
  hasEquippedAuthorityRegalia,
  isMentallyGifted,
  recordWitnessedEvent
} from './stats';

export function getFloorClutterMultiplier(chamber: Chamber): number {
  const looseBulk = sumInventoryBulk(chamber.floorPile);
  if (looseBulk <= FLOOR_CLUTTER_THRESHOLD) return 1;
  const excess = looseBulk - FLOOR_CLUTTER_THRESHOLD;
  const penalty = Math.min(FLOOR_MAX_PENALTY, excess * 0.02);
  return 1 - penalty;
}

export function planFreeformChamberDig(
  state: GameState,
  fromChamberId: string,
  pos: Point2D,
  size: 'small' | 'large' = 'small'
): { ok: true; chamberId: string } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };

  if (size === 'large' && !state.progression.facts.includes('large_chambers')) {
    return {
      ok: false,
      error: t('sim.logistics.errorLargeFact')
    };
  }

  const check = validateFreeformDig(cave, pos, size, fromChamberId);
  if (!check.valid) return { ok: false, error: check.reason };

  const chamberId = nextId(state, 'chamber');
  const count = Object.keys(cave.chambers).length;
  const chamberNames = tList('sim.logistics.chamberNames');
  const name = chamberNames[count % chamberNames.length];
  const slotCount = size === 'large' ? LARGE_CHAMBER_SLOTS : SMALL_CHAMBER_SLOTS;
  const slots = Array.from({ length: slotCount }, (_, idx) => createChamberSlot(idx, null));

  const newChamber: Chamber = {
    id: chamberId,
    name,
    size,
    pos: { x: Math.round(pos.x), y: Math.round(pos.y) },
    excavated: false,
    digProgress: 0,
    expandingToLarge: false,
    expandProgress: 0,
    slots,
    component: null,
    workProgress: 0,
    floorPile: createEmptyInventory(),
    spoilProgress: 0,
    env: {
      heat: 14,
      light: 8,
      smoke: 0,
      materialInfluence: {},
      elementalTag: 'none'
    }
  };

  const connId = nextId(state, 'conn');
  cave.chambers[chamberId] = newChamber;
  cave.connections[connId] = {
    id: connId,
    fromId: fromChamberId,
    toId: chamberId,
    enhancements: []
  };

  state.selectedEntity = { type: 'chamber', id: chamberId };
  addLog(state, 'info', t('sim.logistics.logPlanDig', { name }));
  return { ok: true, chamberId };
}

export function planPocketChamberDig(
  state: GameState,
  pocketId: string,
  fromChamberId?: string
): { ok: true; chamberId: string } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };

  const pocket = cave.pockets[pocketId];
  if (!pocket || pocket.visibility === 'excavated' || pocket.visibility === 'hidden') {
    return { ok: false, error: t('sim.logistics.errorPocketUnreachable') };
  }

  let origin: Chamber | null = fromChamberId ? cave.chambers[fromChamberId] ?? null : null;
  if (!origin || !origin.excavated || distance2D(origin.pos, pocket.pos) > MAX_TUNNEL_LENGTH * 1.1) {
    let bestDist = Infinity;
    origin = null;
    for (const ch of Object.values(cave.chambers)) {
      if (!ch.excavated) continue;
      const d = distance2D(ch.pos, pocket.pos);
      if (d <= MAX_TUNNEL_LENGTH * 1.1 && d < bestDist) {
        bestDist = d;
        origin = ch;
      }
    }
  }

  if (!origin) {
    return {
      ok: false,
      error: t('sim.logistics.errorPocketTooFar')
    };
  }

  pocket.visibility = 'excavated';
  const chamberId = nextId(state, 'chamber');
  const newChamber: Chamber = {
    id: chamberId,
    name: pocket.name,
    size: 'small',
    pos: { ...pocket.pos },
    excavated: false,
    digProgress: 0,
    expandingToLarge: false,
    expandProgress: 0,
    slots: [createChamberSlot(0, null)],
    component: null,
    workProgress: 0,
    floorPile: createEmptyInventory(),
    spoilProgress: 0,
    env: {
      heat: pocket.elementalTag === 'fire' ? 35 : 14,
      light: pocket.elementalTag === 'arcane' ? 22 : 10,
      smoke: 0,
      materialInfluence: {},
      elementalTag: pocket.elementalTag
    }
  };

  const connId = nextId(state, 'conn');
  cave.chambers[chamberId] = newChamber;
  cave.connections[connId] = {
    id: connId,
    fromId: origin.id,
    toId: chamberId,
    enhancements: []
  };

  state.selectedEntity = { type: 'chamber', id: chamberId };
  addLog(
    state,
    'discovery',
    t('sim.logistics.logDigPocket', { name: pocket.name, elem: pocket.elementalTag.toUpperCase() })
  );
  return { ok: true, chamberId };
}

export function connectExistingChambers(
  state: GameState,
  chamberAId: string,
  chamberBId: string
): { ok: true; connectionId: string } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  if (chamberAId === chamberBId) return { ok: false, error: t('sim.logistics.errorConnectSelf') };

  const a = cave.chambers[chamberAId];
  const b = cave.chambers[chamberBId];
  if (!a || !b) return { ok: false, error: t('sim.logistics.errorInvalidChambers') };
  if (areNodesConnected(cave, chamberAId, chamberBId)) {
    return { ok: false, error: t('sim.logistics.errorAlreadyConnected') };
  }
  if (distance2D(a.pos, b.pos) > MAX_TUNNEL_LENGTH * 1.15) {
    return { ok: false, error: t('sim.logistics.errorCrossTunnelFar') };
  }

  const connId = nextId(state, 'conn');
  cave.connections[connId] = {
    id: connId,
    fromId: chamberAId,
    toId: chamberBId,
    enhancements: []
  };
  addLog(state, 'info', t('sim.logistics.logCrossTunnel', { a: a.name, b: b.name }));
  return { ok: true, connectionId: connId };
}

export function startExpandChamberToLarge(
  state: GameState,
  chamberId: string
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  if (!state.progression.facts.includes('large_chambers')) {
    return { ok: false, error: t('sim.logistics.errorExpandFact') };
  }

  const check = canExpandChamberToLarge(cave, chamberId);
  if (!check.valid) return { ok: false, error: check.reason };

  const ch = cave.chambers[chamberId];
  ch.expandingToLarge = true;
  ch.expandProgress = 0;
  addLog(state, 'info', t('sim.logistics.logExpand', { name: ch.name }));
  return { ok: true };
}

export function queueSlotComponentBuild(
  state: GameState,
  chamberId: string,
  slotIndex: number,
  componentType: ComponentType
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  const chamber = cave.chambers[chamberId];
  if (!chamber || !chamber.excavated) {
    return { ok: false, error: t('sim.logistics.errorExcavateBeforeBuild') };
  }

  const slot = chamber.slots[slotIndex];
  if (!slot) return { ok: false, error: t('sim.logistics.errorInvalidSlot') };
  if (slot.component || slot.buildingComponent) {
    return { ok: false, error: t('sim.logistics.errorSlotOccupied') };
  }

  const def = COMPONENT_CATALOG[componentType];
  if (!def.buildableByPlayer) {
    return { ok: false, error: t('sim.logistics.errorNotBuildable', { name: def.name }) };
  }
  if (def.requiredFact && !state.progression.facts.includes(def.requiredFact)) {
    return { ok: false, error: t('sim.logistics.errorRequiresDiscover', { name: def.name }) };
  }

  for (const [itemId, reqAmt] of Object.entries(def.cost)) {
    if (reqAmt <= 0) continue;
    const totalStock = getItemCount(cave.stockpiles, itemId);
    const reserved = getReservedCaveMaterialCount(cave, itemId, { chamberId, slotIndex });
    const have = Math.max(0, totalStock - reserved);
    if (have < reqAmt) {
      const itemName = getItemDef(itemId)?.name ?? itemId;
      return {
        ok: false,
        error:
          reserved > 0
            ? t('sim.logistics.errorNeedMatReservedFull', { req: reqAmt, item: itemName, have, total: totalStock, reserved })
            : t('sim.logistics.errorNeedMat', { req: reqAmt, item: itemName, have })
      };
    }
  }

  slot.buildingComponent = componentType;
  slot.buildProgress = 0;
  slot.deliveredMaterials = createEmptyInventory();
  addLog(
    state,
    'info',
    t('sim.logistics.logPlanBuild', { comp: def.name, chamber: chamber.name, slot: slotIndex + 1 })
  );
  return { ok: true };
}

export function cancelOrDismantleSlot(
  state: GameState,
  chamberId: string,
  slotIndex: number
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  const chamber = cave.chambers[chamberId];
  const slot = chamber?.slots[slotIndex];
  if (!chamber || !slot) return { ok: false, error: t('sim.logistics.errorInvalidSlotShort') };

  if (slot.buildingComponent) {
    addInventoryInto(chamber.floorPile, slot.deliveredMaterials);
    slot.buildingComponent = null;
    slot.buildProgress = 0;
    slot.deliveredMaterials = createEmptyInventory();
    syncCaveStockpiles(cave, state.critters);
    return { ok: true };
  }

  if (slot.component) {
    const oldName = COMPONENT_CATALOG[slot.component].name;
    addInventoryInto(chamber.floorPile, slot.stored);
    addInventoryInto(chamber.floorPile, slot.deliveredMaterials);

    for (const c of Object.values(state.critters)) {
      if (
        c.assignment.mode === 'chamber' &&
        c.assignment.targetId === chamberId &&
        c.assignment.slotIndex === slotIndex
      ) {
        c.assignment = { mode: 'idle', targetId: null, slotIndex: null };
      }
    }

    if (Array.isArray(cave.notionTransfers) && cave.notionTransfers.length > 0) {
      const cancelled = cave.notionTransfers.filter(
        (t) => t.workshopChamberId === chamberId && t.workshopSlotIndex === slotIndex
      );
      if (cancelled.length > 0) {
        cave.notionTransfers = cave.notionTransfers.filter(
          (t) => !(t.workshopChamberId === chamberId && t.workshopSlotIndex === slotIndex)
        );
        for (const t of cancelled) {
          const submitter = state.critters[t.submitterId];
          if (submitter && submitter.activity === 'conveying_notion') {
            submitter.activity = 'idle';
          }
          const shaman = state.critters[t.shamanId];
          if (
            shaman &&
            shaman.activity === 'receiving_notion' &&
            !cave.notionTransfers.some((other) => other.shamanId === shaman.id)
          ) {
            shaman.activity = 'idle';
          }
        }
      }
    }

    slot.component = null;
    slot.workProgress = 0;
    slot.craftingItemId = null;
    slot.craftQueueCount = 0;
    slot.craftProgress = 0;
    slot.inscribingFactId = null;
    slot.inscribeProgress = 0;
    slot.deliveredMaterials = createEmptyInventory();
    slot.lit = false;
    slot.fuelBuffer = 0;
    slot.stored = createEmptyInventory();
    slot.allowedCategories = null;
    syncCaveStockpiles(cave, state.critters);
    addLog(state, 'info', t('sim.logistics.logDismantled', { comp: oldName, chamber: chamber.name }));
    return { ok: true };
  }

  return { ok: false, error: t('sim.logistics.errorSlotEmpty') };
}

export function toggleSlotAllowedCategory(
  state: GameState,
  chamberId: string,
  slotIndex: number,
  category: ItemCategory
): boolean {
  const cave = state.caves[state.activeCaveId];
  const slot = cave?.chambers[chamberId]?.slots[slotIndex];
  if (!slot || !slot.component) return false;
  const def = COMPONENT_CATALOG[slot.component];
  if (!def || def.storageCapacity <= 0 || !def.acceptedTags.includes(category)) return false;

  const current = slot.allowedCategories ? [...slot.allowedCategories] : [...def.acceptedTags];
  if (current.includes(category)) {
    slot.allowedCategories = current.filter((c) => c !== category);
  } else {
    slot.allowedCategories = [...current, category];
  }
  return true;
}

export function toggleFirePitLit(
  state: GameState,
  chamberId: string,
  slotIndex: number
): boolean {
  const cave = state.caves[state.activeCaveId];
  const slot = cave?.chambers[chamberId]?.slots[slotIndex];
  if (!slot || slot.component !== 'fire_pit') return false;
  slot.lit = !slot.lit;
  const fireTender = Object.values(state.critters).find(
    (c) => c.caveId === cave.id && c.needs.health > 0 && c.role !== 'hatchling'
  );
  if (fireTender) {
    addDomainExperience(fireTender, 'fire', 0.8);
  }
  addLog(
    state,
    'info',
    t('sim.logistics.logFireToggle', {
      action: slot.lit ? t('sim.logistics.fireActionLit') : t('sim.logistics.fireActionDoused'),
      chamber: cave.chambers[chamberId].name
    })
  );
  return true;
}

function depositItemToCaveStorageOrFloor(
  cave: Cave,
  chamberId: string,
  itemId: ItemId,
  amount = 1
): void {
  const dest = findNearestStorageForItem(cave, chamberId, itemId);
  if (dest) {
    const slot = cave.chambers[dest.chamberId]?.slots[dest.slotIndex];
    if (slot) {
      addItemCount(slot.stored, itemId, amount);
      return;
    }
  }
  const ch = cave.chambers[chamberId] ?? Object.values(cave.chambers).find((c) => c.excavated);
  if (ch) {
    addItemCount(ch.floorPile, itemId, amount);
  }
}

export function equipItemOnCritter(
  state: GameState,
  critterId: string,
  itemId: ItemId,
  preferredHand?: 'mainHand' | 'offHand'
): { ok: true } | { ok: false; error: string } {
  const critter = state.critters[critterId];
  if (!critter || critter.needs.health <= 0) {
    return { ok: false, error: t('sim.common.critterUnavailable') };
  }
  if (critter.role === 'hatchling') {
    return { ok: false, error: t('sim.logistics.errorHatchlingEquip') };
  }
  const def = getItemDef(itemId);
  if (!def || def.category !== 'equipment' || !def.equipSlot) {
    return { ok: false, error: t('sim.logistics.errorNotEquippable') };
  }

  const cave = state.caves[critter.caveId];
  if (!cave) return { ok: false, error: t('sim.common.caveNotFound') };

  const src = findNearestItemSource(cave, critter.location.chamberId, itemId);
  if (!src) {
    return { ok: false, error: t('sim.logistics.errorNoItemInStorage', { name: def.name }) };
  }

  const srcChamber = cave.chambers[src.chamberId];
  const srcBundle =
    src.slotIndex !== null ? srcChamber.slots[src.slotIndex]?.stored : srcChamber.floorPile;
  if (!srcBundle || getItemCount(srcBundle, itemId) <= 0) {
    return { ok: false, error: t('sim.logistics.errorNoItemInStorage', { name: def.name }) };
  }

  // Pull 1 unit from storage
  addItemCount(srcBundle, itemId, -1);

  const dropChamberId =
    critter.location.chamberId === 'SURFACE' ? src.chamberId : critter.location.chamberId;

  if (def.equipSlot === 'head') {
    if (critter.equipment.head) {
      depositItemToCaveStorageOrFloor(cave, dropChamberId, critter.equipment.head, 1);
    }
    critter.equipment.head = itemId;
  } else if (def.equipSlot === 'body') {
    if (critter.equipment.body) {
      depositItemToCaveStorageOrFloor(cave, dropChamberId, critter.equipment.body, 1);
    }
    critter.equipment.body = itemId;
  } else {
    // Hand equipment: enforce 1H vs 2H rules
    const handsNeeded = def.handsRequired ?? 1;
    if (handsNeeded === 2) {
      if (critter.equipment.mainHand) {
        depositItemToCaveStorageOrFloor(cave, dropChamberId, critter.equipment.mainHand, 1);
      }
      if (critter.equipment.offHand) {
        depositItemToCaveStorageOrFloor(cave, dropChamberId, critter.equipment.offHand, 1);
      }
      critter.equipment.mainHand = itemId;
      critter.equipment.offHand = null;
    } else {
      // 1-handed item: if mainHand holds a 2H weapon, unequip it first
      if (
        critter.equipment.mainHand &&
        (getItemDef(critter.equipment.mainHand)?.handsRequired ?? 1) === 2
      ) {
        depositItemToCaveStorageOrFloor(cave, dropChamberId, critter.equipment.mainHand, 1);
        critter.equipment.mainHand = null;
      }

      const targetHand: 'mainHand' | 'offHand' =
        preferredHand ?? (critter.equipment.mainHand === null ? 'mainHand' : 'offHand');

      if (critter.equipment[targetHand]) {
        depositItemToCaveStorageOrFloor(cave, dropChamberId, critter.equipment[targetHand]!, 1);
      }
      critter.equipment[targetHand] = itemId;
    }
  }

  syncCaveStockpiles(cave, state.critters);
  addLog(state, 'info', t('sim.logistics.logEquipped', { critter: critter.name, item: def.name }));

  // Completed Workshop Apprentice wearing Recognizable Authority regalia immediately graduates!
  if (
    critter.role === 'worker' &&
    critter.apprenticeshipProgress >= 100 &&
    hasEquippedAuthorityRegalia(critter)
  ) {
    promoteCritterToShaman(state, critter, 'apprenticeship');
  }

  return { ok: true };
}

export function unequipSlotOnCritter(
  state: GameState,
  critterId: string,
  slotKey: keyof CritterEquipment
): { ok: true } | { ok: false; error: string } {
  const critter = state.critters[critterId];
  if (!critter || critter.needs.health <= 0) {
    return { ok: false, error: t('sim.common.critterUnavailable') };
  }
  const existing = critter.equipment[slotKey];
  if (!existing) {
    return { ok: false, error: t('sim.logistics.errorEquipSlotEmpty') };
  }
  const cave = state.caves[critter.caveId];
  if (!cave) return { ok: false, error: t('sim.common.caveNotFound') };

  critter.equipment[slotKey] = null;
  const chId =
    critter.location.chamberId === 'SURFACE'
      ? Object.keys(cave.chambers)[0]
      : critter.location.chamberId;
  depositItemToCaveStorageOrFloor(cave, chId, existing, 1);
  syncCaveStockpiles(cave, state.critters);
  addLog(state, 'info', t('sim.logistics.logUnequipped', { critter: critter.name, item: getItemDef(existing)?.name ?? existing }));
  return { ok: true };
}

export function assignCritterToTarget(
  state: GameState,
  critterId: string,
  mode: 'idle' | 'chamber',
  chamberId: string | null = null,
  slotIndex: number | null = null,
  options?: { pinned?: boolean; forNotionTransfer?: boolean }
): { ok: true } | { ok: false; error: string } {
  const critter = state.critters[critterId];
  if (!critter || critter.needs.health <= 0) {
    return { ok: false, error: t('sim.common.critterUnavailable') };
  }
  if (critter.role === 'hatchling') {
    return { ok: false, error: t('sim.logistics.errorHatchlingLabor') };
  }
  if (critter.assignment.mode === 'mission') {
    return { ok: false, error: t('sim.logistics.errorOnExpedition', { name: critter.name }) };
  }

  // Drop active carried cargo or carried floor egg cleanly onto current chamber floor if reassigned
  if (hasAnyItems(critter.cargo)) {
    const cave = state.caves[critter.caveId];
    const ch =
      cave?.chambers[critter.location.chamberId] ??
      Object.values(cave?.chambers ?? {}).find((c) => c.excavated);
    if (ch) {
      addInventoryInto(ch.floorPile, critter.cargo);
    }
    critter.cargo = createEmptyInventory();
  }
  if (critter.carryingEggId) {
    const carriedEgg = state.eggs[critter.carryingEggId];
    const cave = state.caves[critter.caveId];
    const dropCh =
      cave?.chambers[critter.location.chamberId] ??
      Object.values(cave?.chambers ?? {}).find((c) => c.excavated);
    if (carriedEgg && dropCh) {
      carriedEgg.chamberId = dropCh.id;
      carriedEgg.nestedSlotIndex = null;
    }
    critter.carryingEggId = null;
  }
  critter.haulTask = null;

  if (!options?.forNotionTransfer) {
    const cave = state.caves[critter.caveId];
    if (cave && Array.isArray(cave.notionTransfers) && cave.notionTransfers.length > 0) {
      const matchingSubmitter = cave.notionTransfers.filter((t) => t.submitterId === critter.id);
      if (matchingSubmitter.length > 0) {
        cave.notionTransfers = cave.notionTransfers.filter((t) => t.submitterId !== critter.id);
        if (critter.activity === 'conveying_notion') {
          critter.activity = 'idle';
        }
      }
    }
  }

  if (mode === 'idle' || !chamberId) {
    critter.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
    return { ok: true };
  }

  const cave = state.caves[critter.caveId];
  const chamber = cave?.chambers[chamberId];
  if (!chamber) return { ok: false, error: t('sim.logistics.errorChamberNotFound') };

  if (slotIndex !== null) {
    const slot = chamber.slots[slotIndex];
    if (!slot) return { ok: false, error: t('sim.logistics.errorInvalidSlotShort') };
    if (slot.component && !slot.buildingComponent && !options?.forNotionTransfer) {
      const def = COMPONENT_CATALOG[slot.component];
      if (slot.component === 'shaman_workshop' && critter.role !== 'shaman') {
        const livingShamans = Object.values(state.critters).filter(
          (c) => c.caveId === cave.id && c.needs.health > 0 && c.role === 'shaman'
        );
        const zeroShamanEmergency = livingShamans.length === 0;
        const hasRegaliaFact = state.progression.facts.includes('shaman_regalia');
        const gifted = isMentallyGifted(critter).gifted;

        if (!zeroShamanEmergency) {
          if (!hasRegaliaFact) {
            return {
              ok: false,
              error: t('sim.logistics.errorWorkshopShamanOnly')
            };
          }
          if (!gifted) {
            return {
              ok: false,
              error: t('sim.logistics.errorNotGifted', { name: critter.name })
            };
          }
          const existingApprentice = Object.values(state.critters).some(
            (c) =>
              c.id !== critter.id &&
              c.needs.health > 0 &&
              c.role === 'worker' &&
              c.assignment.mode === 'chamber' &&
              c.assignment.targetId === chamberId &&
              c.assignment.slotIndex === slotIndex
          );
          if (existingApprentice) {
            return {
              ok: false,
              error: t('sim.logistics.errorWorkshopApprenticeFull')
            };
          }
        }
      }
      if (def.maxWorkers > 0) {
        const currentStaff = Object.values(state.critters).filter(
          (c) =>
            c.id !== critter.id &&
            c.needs.health > 0 &&
            c.assignment.mode === 'chamber' &&
            c.assignment.targetId === chamberId &&
            c.assignment.slotIndex === slotIndex
        ).length;
        if (currentStaff >= def.maxWorkers) {
          return {
            ok: false,
            error: t('sim.logistics.errorSlotMaxWorkers', { name: def.name, max: def.maxWorkers })
          };
        }
      }
    }
  }

  critter.assignment = {
    mode: 'chamber',
    targetId: chamberId,
    slotIndex,
    pinned: options?.pinned ?? true
  };
  syncCaveStockpiles(cave, state.critters);
  return { ok: true };
}

export function getCraftableItemsForComponent(
  componentType: ComponentType
): ItemDefinition[] {
  return Object.values(ITEM_CATALOG).filter(
    (def) =>
      def.craftCost &&
      Object.keys(def.craftCost).length > 0 &&
      (def.craftedAt ?? []).includes(componentType)
  );
}

export function queueSlotEquipmentCraft(
  state: GameState,
  chamberId: string,
  slotIndex: number,
  itemId: ItemId,
  count = 1
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  const chamber = cave.chambers[chamberId];
  const slot = chamber?.slots[slotIndex];
  if (!chamber || !chamber.excavated || !slot || !slot.component || slot.buildingComponent) {
    return { ok: false, error: t('sim.logistics.errorBuiltStationRequired') };
  }

  const def = getItemDef(itemId);
  if (
    !def ||
    !def.craftCost ||
    !(def.craftedAt ?? []).includes(slot.component)
  ) {
    return { ok: false, error: t('sim.logistics.errorCannotCraftHere', { name: def?.name ?? itemId }) };
  }
  if (slot.inscribingFactId) {
    return { ok: false, error: t('sim.logistics.errorFinishInscriptionFirst') };
  }

  if (def.requiredFact && !state.progression.facts.includes(def.requiredFact)) {
    return { ok: false, error: t('sim.logistics.errorRequiresDiscover', { name: def.requiredFact }) };
  }

  const addCount = Math.max(1, Math.floor(count));
  const sameRecipe = slot.craftingItemId === itemId && (slot.craftQueueCount ?? 0) > 0;
  const targetQueueCount = (sameRecipe ? slot.craftQueueCount ?? 0 : 0) + addCount;

  for (const [matId, reqAmt] of Object.entries(def.craftCost)) {
    if (reqAmt <= 0) continue;
    const totalNeeded = reqAmt * targetQueueCount;
    const totalStock = getItemCount(cave.stockpiles, matId);
    const reservedElsewhere = getReservedCaveMaterialCount(cave, matId, { chamberId, slotIndex });
    const unreservedStock = Math.max(0, totalStock - reservedElsewhere);
    const slotDelivered = getItemCount(slot.deliveredMaterials, matId);
    const have = unreservedStock + slotDelivered;
    if (have < totalNeeded) {
      const itemName = getItemDef(matId)?.name ?? matId;
      return {
        ok: false,
        error:
          reservedElsewhere > 0
            ? t('sim.logistics.errorNeedMatReservedCraft', { req: totalNeeded, item: itemName, have, reserved: reservedElsewhere })
            : t('sim.logistics.errorNeedMat', { req: totalNeeded, item: itemName, have })
      };
    }
  }

  if (slot.craftingItemId && slot.craftingItemId !== itemId) {
    addInventoryInto(chamber.floorPile, slot.deliveredMaterials);
    slot.deliveredMaterials = createEmptyInventory();
    slot.craftProgress = 0;
    slot.craftQueueCount = 0;
  }

  slot.craftingItemId = itemId;
  slot.craftQueueCount = (slot.craftQueueCount ?? 0) + Math.max(1, Math.floor(count));
  slot.craftProgress = slot.craftProgress ?? 0;
  syncCaveStockpiles(cave, state.critters);

  addLog(
    state,
    'info',
    t('sim.logistics.logQueuedCraft', {
      item: def.name,
      count: slot.craftQueueCount,
      station: COMPONENT_CATALOG[slot.component].name,
      chamber: chamber.name
    })
  );
  return { ok: true };
}

export function cancelSlotEquipmentCraft(
  state: GameState,
  chamberId: string,
  slotIndex: number
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  const chamber = cave.chambers[chamberId];
  const slot = chamber?.slots[slotIndex];
  if (!chamber || !slot || !slot.craftingItemId) {
    return { ok: false, error: t('sim.logistics.errorNoActiveCraft') };
  }

  const oldName = getItemDef(slot.craftingItemId)?.name ?? slot.craftingItemId;
  addInventoryInto(chamber.floorPile, slot.deliveredMaterials);
  slot.deliveredMaterials = createEmptyInventory();
  slot.craftingItemId = null;
  slot.craftQueueCount = 0;
  slot.craftProgress = 0;
  slot.workProgress = 0;
  syncCaveStockpiles(cave, state.critters);

  addLog(state, 'info', t('sim.logistics.logCancelledCraft', { item: oldName, chamber: chamber.name }));
  return { ok: true };
}

export function queueClayworksTabletInscription(
  state: GameState,
  chamberId: string,
  slotIndex: number,
  factId: string
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  const chamber = cave.chambers[chamberId];
  const slot = chamber?.slots[slotIndex];
  if (!chamber || !chamber.excavated || !slot || slot.component !== 'clayworks' || slot.buildingComponent) {
    return { ok: false, error: t('sim.logistics.errorClayworksRequired') };
  }
  if (!state.progression.facts.includes(factId)) {
    return { ok: false, error: t('sim.logistics.errorFactUnknown') };
  }
  if ((cave.inscribedTablets ?? []).some((t) => t.factId === factId)) {
    return { ok: false, error: t('sim.logistics.errorFactAlreadyInscribed') };
  }
  if (slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
    return { ok: false, error: t('sim.logistics.errorFinishPotteryFirst') };
  }

  for (const [matId, reqAmt] of Object.entries(CLAYWORKS_INSCRIBE_COST)) {
    const totalStock = getItemCount(cave.stockpiles, matId);
    const reservedElsewhere = getReservedCaveMaterialCount(cave, matId, { chamberId, slotIndex });
    const have = Math.max(0, totalStock - reservedElsewhere) + getItemCount(slot.deliveredMaterials, matId);
    if (have < reqAmt) {
      return {
        ok: false,
        error: t('sim.logistics.errorNeedMatInscribe', {
          req: reqAmt,
          item: getItemDef(matId)?.name ?? matId,
          have
        })
      };
    }
  }

  slot.inscribingFactId = factId;
  slot.inscribeProgress = 0;
  slot.workProgress = 0;
  syncCaveStockpiles(cave, state.critters);
  addLog(state, 'info', t('sim.logistics.logQueuedInscribe', { chamber: chamber.name }));
  return { ok: true };
}

export function cancelClayworksTabletInscription(
  state: GameState,
  chamberId: string,
  slotIndex: number
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  const chamber = cave?.chambers[chamberId];
  const slot = chamber?.slots[slotIndex];
  if (!cave || !chamber || !slot || !slot.inscribingFactId) {
    return { ok: false, error: t('sim.logistics.errorNoActiveInscribe') };
  }
  addInventoryInto(chamber.floorPile, slot.deliveredMaterials);
  slot.deliveredMaterials = createEmptyInventory();
  slot.inscribingFactId = null;
  slot.inscribeProgress = 0;
  slot.workProgress = 0;
  syncCaveStockpiles(cave, state.critters);
  return { ok: true };
}

export const TRAP_ENHANCEMENT_TYPES: EnhancementType[] = [
  'pit_trap',
  'weapon_trap',
  'rock_fall_trap',
  'net_trap'
];

export function isTrapEnhancement(enhancement: EnhancementType): boolean {
  return TRAP_ENHANCEMENT_TYPES.includes(enhancement);
}

export function countTunnelTraps(enhancements: EnhancementType[]): number {
  return enhancements.filter((e) => isTrapEnhancement(e)).length;
}

export function installConnectionEnhancement(
  state: GameState,
  connectionId: string,
  enhancement: EnhancementType
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  const conn = cave.connections[connectionId];
  if (!conn) return { ok: false, error: t('sim.logistics.errorTunnelNotFound') };

  if (conn.enhancements.includes(enhancement)) {
    return { ok: false, error: t('sim.logistics.errorEnhAlreadyInstalled') };
  }

  if (isTrapEnhancement(enhancement) && countTunnelTraps(conn.enhancements) >= MAX_TRAPS_PER_TUNNEL) {
    return {
      ok: false,
      error: t('sim.logistics.errorTrapLimit', { max: MAX_TRAPS_PER_TUNNEL })
    };
  }

  const isSurfaceConn = conn.fromId === 'SURFACE' || conn.toId === 'SURFACE';
  if (enhancement === 'disguised_entrance' && !isSurfaceConn) {
    return {
      ok: false,
      error: t('sim.logistics.errorDisguiseSurfaceOnly')
    };
  }

  const chFrom = conn.fromId === 'SURFACE' ? null : cave.chambers[conn.fromId];
  const chTo = conn.toId === 'SURFACE' ? null : cave.chambers[conn.toId];
  if ((chFrom && !chFrom.excavated) || (chTo && !chTo.excavated)) {
    return { ok: false, error: t('sim.logistics.errorChambersMustExcavate') };
  }

  const def = ENHANCEMENT_CATALOG[enhancement];
  if (!def) return { ok: false, error: t('sim.logistics.errorUnknownEnh') };
  if (def.requiredFact && !state.progression.facts.includes(def.requiredFact)) {
    return { ok: false, error: t('sim.logistics.errorRequiresDiscover', { name: def.name }) };
  }

  for (const [itemId, reqAmt] of Object.entries(def.cost)) {
    if (reqAmt <= 0) continue;
    const totalStock = getItemCount(cave.stockpiles, itemId);
    const reserved = getReservedCaveMaterialCount(cave, itemId);
    const have = Math.max(0, totalStock - reserved);
    if (have < reqAmt) {
      const itemName = getItemDef(itemId)?.name ?? itemId;
      return {
        ok: false,
        error:
          reserved > 0
            ? t('sim.logistics.errorNeedMatReservedFull', { req: reqAmt, item: itemName, have, total: totalStock, reserved })
            : t('sim.logistics.errorNeedMat', { req: reqAmt, item: itemName, have })
      };
    }
  }

  const anchorNode = conn.fromId === 'SURFACE' ? conn.toId : conn.fromId;
  for (const [itemId, reqAmt] of Object.entries(def.cost)) {
    let remaining = reqAmt;
    while (remaining > 0) {
      const src = findNearestItemSource(cave, anchorNode, itemId);
      if (!src) break;
      const srcCh = cave.chambers[src.chamberId];
      const bundle =
        src.slotIndex !== null ? srcCh.slots[src.slotIndex]?.stored : srcCh.floorPile;
      if (!bundle) break;
      const take = Math.min(remaining, getItemCount(bundle, itemId));
      if (take <= 0) break;
      addItemCount(bundle, itemId, -take);
      remaining -= take;
    }
  }

  conn.enhancements.push(enhancement);
  stepCaveEnvironment(cave);
  syncCaveStockpiles(cave, state.critters);
  addLog(state, 'good', t('sim.logistics.logInstalledEnh', { name: def.name }));
  return { ok: true };
}

function getTunnelNodeName(cave: Cave, nodeId: string): string {
  if (nodeId === 'SURFACE') return t('common.caveMouth');
  return cave.chambers[nodeId]?.name ?? nodeId;
}

export function canCollapseTunnel(
  cave: Cave,
  connectionId: string
): { valid: true } | { valid: false; reason: string } {
  const conn = cave.connections[connectionId];
  if (!conn) {
    return { valid: false, reason: t('sim.logistics.errorTunnelNotFound') };
  }

  const before = getReachableChambers(cave);
  const after = getReachableChambers(cave, connectionId);
  const cutOffIds = [...before].filter((id) => !after.has(id));

  if (cutOffIds.length > 0) {
    const names = cutOffIds.map((id) => cave.chambers[id]?.name ?? id);
    if (cutOffIds.length === 1 && !cave.chambers[cutOffIds[0]]?.excavated) {
      return {
        valid: false,
        reason: t('sim.logistics.errorCollapseCutOffPlanned', { name: names[0] })
      };
    }
    return {
      valid: false,
      reason: t('sim.logistics.errorCollapseCutOff', { names: names.join(', ') })
    };
  }

  return { valid: true };
}

export function collapseTunnel(
  state: GameState,
  connectionId: string
): { ok: true } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };

  const check = canCollapseTunnel(cave, connectionId);
  if (!check.valid) return { ok: false, error: check.reason };

  const conn = cave.connections[connectionId];
  const { fromId, toId, enhancements } = conn;
  const fromName = getTunnelNodeName(cave, fromId);
  const toName = getTunnelNodeName(cave, toId);
  const lostEnhancements = enhancements.map((id) => ENHANCEMENT_CATALOG[id]?.name ?? id);

  delete cave.connections[connectionId];

  // Safely snap any critter currently crossing this tunnel back to their origin node
  // and clear cached path queues so travelers re-route along remaining tunnels.
  for (const critter of Object.values(state.critters)) {
    if (critter.caveId !== cave.id) continue;
    const loc = critter.location;
    const onDeletedEdge =
      (loc.chamberId === fromId && loc.movingToChamberId === toId) ||
      (loc.chamberId === toId && loc.movingToChamberId === fromId);
    if (onDeletedEdge) {
      loc.movingToChamberId = null;
      loc.pathQueue = [];
      loc.travelProgress = 0;
    } else if (loc.pathQueue.length > 0) {
      loc.pathQueue = [];
    }
  }

  if (state.selectedEntity?.type === 'connection' && state.selectedEntity.id === connectionId) {
    state.selectedEntity = null;
  }

  stepCaveEnvironment(cave);
  syncCaveStockpiles(cave, state.critters);

  const enhSuffix =
    lostEnhancements.length > 0
      ? t('sim.logistics.lostSuffix', { names: lostEnhancements.join(', ') })
      : '';
  addLog(
    state,
    'info',
    t('sim.logistics.logCollapsedTunnel', { from: fromName, to: toName, suffix: enhSuffix })
  );
  return { ok: true };
}

export interface ChamberCollapseStatus {
  canCollapse: boolean;
  needsLooseItemConfirm: boolean;
  blocker: string | null;
  looseItemCount: number;
  looseEggCount: number;
  looseItemsSummary: string;
}

function getCarriedEggIds(state: GameState, caveId: string): Set<string> {
  const carried = new Set<string>();
  for (const c of Object.values(state.critters)) {
    if (c.caveId === caveId && c.needs.health > 0 && c.carryingEggId) {
      carried.add(c.carryingEggId);
    }
  }
  return carried;
}

function formatLooseChamberContents(chamber: Chamber, looseEggCount: number): string {
  const parts: string[] = [];
  if (sumInventoryCount(chamber.floorPile) > 0) {
    parts.push(formatInventorySummary(chamber.floorPile, 6));
  }
  if (looseEggCount > 0) {
    parts.push(
      t('sim.logistics.clutchEggLabel', {
        count: looseEggCount,
        s: looseEggCount === 1 ? '' : 's'
      })
    );
  }
  return parts.join(', ');
}

export function getChamberCollapseStatus(
  state: GameState,
  chamberId: string
): ChamberCollapseStatus {
  const emptyStatus = (blocker: string): ChamberCollapseStatus => ({
    canCollapse: false,
    needsLooseItemConfirm: false,
    blocker,
    looseItemCount: 0,
    looseEggCount: 0,
    looseItemsSummary: ''
  });

  const cave = state.caves[state.activeCaveId];
  if (!cave) return emptyStatus(t('sim.common.noActiveCave'));

  const chamber = cave.chambers[chamberId];
  if (!chamber) return emptyStatus(t('sim.logistics.errorChamberNotFound'));

  if (Object.keys(cave.chambers).length <= 1) {
    return emptyStatus(t('sim.logistics.errorCollapseLastChamber'));
  }

  const excavatedCount = Object.values(cave.chambers).filter((c) => c.excavated).length;
  if (chamber.excavated && excavatedCount <= 1) {
    return emptyStatus(t('sim.logistics.errorCollapseLastExcavated'));
  }

  const builtComponents = chamber.slots
    .filter((s) => s.component !== null)
    .map((s) => COMPONENT_CATALOG[s.component!]?.name ?? s.component!);
  if (builtComponents.length > 0) {
    return emptyStatus(
      t('sim.logistics.errorCollapseBuiltComponents', { names: builtComponents.join(', ') })
    );
  }

  const queuedBuilds = chamber.slots
    .filter((s) => s.buildingComponent !== null)
    .map((s) => COMPONENT_CATALOG[s.buildingComponent!]?.name ?? s.buildingComponent!);
  if (queuedBuilds.length > 0) {
    return emptyStatus(
      t('sim.logistics.errorCollapseQueuedBuilds', { names: queuedBuilds.join(', ') })
    );
  }

  const before = getReachableChambers(cave);
  const after = getReachableChambers(cave, undefined, chamberId);
  const cutOffIds = [...before].filter((id) => id !== chamberId && !after.has(id));
  if (cutOffIds.length > 0) {
    const names = cutOffIds.map((id) => cave.chambers[id]?.name ?? id);
    return emptyStatus(
      t('sim.logistics.errorCollapseChamberCutOff', { names: names.join(', ') })
    );
  }

  const carriedEggIds = getCarriedEggIds(state, cave.id);
  const looseItemCount = sumInventoryCount(chamber.floorPile);
  const looseEggCount = Object.values(state.eggs).filter(
    (e) => e.caveId === cave.id && e.chamberId === chamberId && !carriedEggIds.has(e.id)
  ).length;
  const looseItemsSummary = formatLooseChamberContents(chamber, looseEggCount);

  return {
    canCollapse: true,
    needsLooseItemConfirm: looseItemCount > 0 || looseEggCount > 0,
    blocker: null,
    looseItemCount,
    looseEggCount,
    looseItemsSummary
  };
}

export function collapseChamber(
  state: GameState,
  chamberId: string,
  options?: { forceDestroyLooseItems?: boolean }
):
  | { ok: true }
  | { ok: false; error: string; requiresConfirmation?: boolean } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };

  const status = getChamberCollapseStatus(state, chamberId);
  if (!status.canCollapse) {
    return { ok: false, error: status.blocker ?? t('sim.logistics.errorCollapseDefault') };
  }

  if (status.needsLooseItemConfirm && !options?.forceDestroyLooseItems) {
    return {
      ok: false,
      error: t('sim.logistics.errorCollapseLooseConfirm', { summary: status.looseItemsSummary }),
      requiresConfirmation: true
    };
  }

  const chamber = cave.chambers[chamberId];
  const chamberName = chamber.name;
  const wasExcavated = chamber.excavated;

  // Find incident connections and prefer an adjacent surviving excavated chamber as fallback
  const removedConnIds: string[] = [];
  const lostEnhancements: string[] = [];
  let fallbackChamberId: string | null = null;

  for (const conn of Object.values(cave.connections)) {
    if (conn.fromId !== chamberId && conn.toId !== chamberId) continue;
    removedConnIds.push(conn.id);
    for (const enhId of conn.enhancements) {
      lostEnhancements.push(ENHANCEMENT_CATALOG[enhId]?.name ?? enhId);
    }
    const otherId = conn.fromId === chamberId ? conn.toId : conn.fromId;
    if (
      !fallbackChamberId &&
      otherId !== 'SURFACE' &&
      otherId !== chamberId &&
      cave.chambers[otherId]?.excavated
    ) {
      fallbackChamberId = otherId;
    }
  }

  if (!fallbackChamberId) {
    fallbackChamberId =
      Object.values(cave.chambers).find((c) => c.id !== chamberId && c.excavated)?.id ?? null;
  }
  if (!fallbackChamberId) {
    return { ok: false, error: t('sim.logistics.errorNoSurvivingChamber') };
  }

  for (const connId of removedConnIds) {
    delete cave.connections[connId];
  }

  // Handle eggs: delete loose eggs left in the collapsed chamber, clear dangling targets,
  // and update any in-transit carried egg whose previous chamberId was this chamber.
  const carriedEggIds = getCarriedEggIds(state, cave.id);
  for (const egg of Object.values(state.eggs)) {
    if (egg.caveId !== cave.id) continue;
    if (egg.targetNestChamberId === chamberId) {
      egg.targetNestChamberId = null;
      egg.targetNestSlotIndex = null;
    }
    if (egg.chamberId === chamberId) {
      if (carriedEggIds.has(egg.id)) {
        egg.chamberId = fallbackChamberId;
        egg.nestedSlotIndex = null;
      } else {
        delete state.eggs[egg.id];
      }
    }
  }

  // Clean up any stale notion transfers referencing this chamber
  if (Array.isArray(cave.notionTransfers) && cave.notionTransfers.length > 0) {
    const cancelled = cave.notionTransfers.filter((t) => t.workshopChamberId === chamberId);
    if (cancelled.length > 0) {
      cave.notionTransfers = cave.notionTransfers.filter(
        (t) => t.workshopChamberId !== chamberId
      );
      for (const t of cancelled) {
        const submitter = state.critters[t.submitterId];
        if (submitter && submitter.activity === 'conveying_notion') {
          submitter.activity = 'idle';
        }
        const shaman = state.critters[t.shamanId];
        if (
          shaman &&
          shaman.activity === 'receiving_notion' &&
          !cave.notionTransfers.some((other) => other.shamanId === shaman.id)
        ) {
          shaman.activity = 'idle';
        }
      }
    }
  }

  // Relocate any cave guests staying in this chamber
  for (const guest of cave.guests) {
    if (guest.chamberId === chamberId) {
      guest.chamberId = fallbackChamberId;
    }
  }

  // Safely relocate critters and clear references to the collapsed chamber
  for (const critter of Object.values(state.critters)) {
    if (critter.caveId !== cave.id) continue;
    const loc = critter.location;

    if (loc.chamberId === chamberId) {
      if (
        loc.movingToChamberId &&
        loc.movingToChamberId !== chamberId &&
        (loc.movingToChamberId === 'SURFACE' || Boolean(cave.chambers[loc.movingToChamberId]))
      ) {
        loc.chamberId = loc.movingToChamberId;
      } else {
        loc.chamberId = fallbackChamberId;
      }
      loc.movingToChamberId = null;
      loc.pathQueue = [];
      loc.travelProgress = 0;
    } else if (loc.movingToChamberId === chamberId) {
      loc.movingToChamberId = null;
      loc.pathQueue = [];
      loc.travelProgress = 0;
    } else if (loc.pathQueue.length > 0) {
      loc.pathQueue = [];
    }

    if (critter.sleepingChamberId === chamberId) {
      critter.sleepingChamberId = null;
      critter.sleepingSlotIndex = null;
      if (critter.activity === 'sleeping_bed') {
        critter.activity = 'idle';
      }
    }

    if (critter.assignment.mode === 'chamber' && critter.assignment.targetId === chamberId) {
      critter.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
      if (
        critter.activity === 'digging' ||
        critter.activity === 'building' ||
        critter.activity === 'working'
      ) {
        critter.activity = 'idle';
      }
    }

    const task = critter.haulTask;
    if (task) {
      const involvesDest = task.destChamberId === chamberId;
      const involvesSourceBeforePickup = task.sourceChamberId === chamberId && !task.pickedUp;

      if (involvesDest || involvesSourceBeforePickup) {
        const dropCh =
          (loc.chamberId !== chamberId && cave.chambers[loc.chamberId]?.excavated
            ? cave.chambers[loc.chamberId]
            : cave.chambers[fallbackChamberId]) ?? null;

        if (dropCh && hasAnyItems(critter.cargo)) {
          addInventoryInto(dropCh.floorPile, critter.cargo);
        }
        critter.cargo = createEmptyInventory();

        if (critter.carryingEggId && state.eggs[critter.carryingEggId] && dropCh) {
          state.eggs[critter.carryingEggId].chamberId = dropCh.id;
          state.eggs[critter.carryingEggId].nestedSlotIndex = null;
        }
        critter.carryingEggId = null;
        critter.haulTask = null;
        if (critter.activity === 'hauling') {
          critter.activity = 'idle';
        }
      } else if (task.sourceChamberId === chamberId && task.pickedUp) {
        // Critter is already carrying items/egg away from the collapsed chamber; keep delivery intact.
        task.sourceChamberId = fallbackChamberId;
      }
    }
  }

  delete cave.chambers[chamberId];

  if (
    (state.selectedEntity?.type === 'chamber' && state.selectedEntity.id === chamberId) ||
    (state.selectedEntity?.type === 'connection' &&
      removedConnIds.includes(state.selectedEntity.id))
  ) {
    state.selectedEntity = null;
  }

  stepCaveEnvironment(cave);
  syncCaveStockpiles(cave, state.critters);

  const details: string[] = [];
  if (status.needsLooseItemConfirm && status.looseItemsSummary) {
    details.push(t('sim.logistics.buriedDetail', { summary: status.looseItemsSummary }));
  }
  if (lostEnhancements.length > 0) {
    details.push(t('sim.logistics.lostTunnelGearDetail', { names: lostEnhancements.join(', ') }));
  }
  const detailSuffix = details.length > 0 ? ` (${details.join('; ')})` : '';

  if (wasExcavated) {
    addLog(
      state,
      status.needsLooseItemConfirm ? 'warning' : 'info',
      t('sim.logistics.logCollapsedChamber', { name: chamberName, suffix: detailSuffix })
    );
  } else {
    addLog(
      state,
      status.needsLooseItemConfirm ? 'warning' : 'info',
      t('sim.logistics.logCancelledExcavation', { name: chamberName, suffix: detailSuffix })
    );
  }

  return { ok: true };
}

export function findBuildInputHaulTask(
  cave: Cave,
  fromNodeId: string,
  chamberId: string,
  slotIndex: number,
  carryBulk: number
): CritterHaulTask | null {
  const ch = cave.chambers[chamberId];
  const slot = ch?.slots[slotIndex];
  if (!ch || !slot || !slot.buildingComponent) return null;

  const def = COMPONENT_CATALOG[slot.buildingComponent];
  for (const [itemId, reqAmt] of Object.entries(def.cost)) {
    const missing = reqAmt - getItemCount(slot.deliveredMaterials, itemId);
    if (missing <= 0) continue;

    const src = findNearestItemSource(cave, fromNodeId, itemId);
    if (!src) continue;

    const itemSize = getItemSize(itemId);
    const maxCarryCount = Math.max(1, Math.floor(carryBulk / itemSize));
    const take = Math.min(missing, src.available, maxCarryCount);
    if (take <= 0) continue;

    return {
      kind: 'build_input',
      sourceChamberId: src.chamberId,
      sourceSlotIndex: src.slotIndex,
      destChamberId: chamberId,
      destSlotIndex: slotIndex,
      items: { [itemId]: take },
      pickedUp: false
    };
  }
  return null;
}

export function findCraftInputHaulTask(
  cave: Cave,
  fromNodeId: string,
  chamberId: string,
  slotIndex: number,
  carryBulk: number
): CritterHaulTask | null {
  const ch = cave.chambers[chamberId];
  const slot = ch?.slots[slotIndex];
  if (!ch || !slot || !slot.component || slot.buildingComponent) {
    return null;
  }

  let requiredCost: Record<string, number> | undefined;
  if (slot.component === 'clayworks' && slot.inscribingFactId) {
    requiredCost = CLAYWORKS_INSCRIBE_COST as Record<string, number>;
  } else if (slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
    requiredCost = getItemDef(slot.craftingItemId)?.craftCost;
  }
  if (!requiredCost) return null;

  for (const [itemId, reqAmt] of Object.entries(requiredCost)) {
    const missing = reqAmt - getItemCount(slot.deliveredMaterials, itemId);
    if (missing <= 0) continue;

    const src = findNearestItemSource(cave, fromNodeId, itemId);
    if (!src) continue;

    const itemSize = getItemSize(itemId);
    const maxCarryCount = Math.max(1, Math.floor(carryBulk / itemSize));
    const take = Math.min(missing, src.available, maxCarryCount);
    if (take <= 0) continue;

    return {
      kind: 'craft_input',
      sourceChamberId: src.chamberId,
      sourceSlotIndex: src.slotIndex,
      destChamberId: chamberId,
      destSlotIndex: slotIndex,
      items: { [itemId]: take },
      pickedUp: false
    };
  }
  return null;
}

export function findIdleSweeperHaulTask(
  state: GameState,
  cave: Cave,
  critter: Critter,
  allCritters: Record<string, Critter>
): CritterHaulTask | null {
  const fromNode = critter.location.chamberId;
  const carryBulk = getEffectiveCarryBulk(critter);

  const claimedDestSlots = new Set<string>();
  const claimedEggIds = new Set<string>();
  for (const other of Object.values(allCritters)) {
    if (other.carryingEggId) {
      claimedEggIds.add(other.carryingEggId);
    }
    if (other.id === critter.id || !other.haulTask) continue;
    if (other.haulTask.eggId) {
      claimedEggIds.add(other.haulTask.eggId);
    }
    if (other.haulTask.kind !== 'haul_egg') {
      claimedDestSlots.add(
        `${other.haulTask.kind}:${other.haulTask.destChamberId}:${other.haulTask.destSlotIndex}`
      );
    }
  }

  // Priority 1: Refuel lit Fire Pits whose fuelBuffer < 40 (needs 1 wood)
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    for (const slot of ch.slots) {
      if (slot.component === 'fire_pit' && slot.lit && slot.fuelBuffer < 40) {
        const key = `refuel_fire:${ch.id}:${slot.index}`;
        if (claimedDestSlots.has(key)) continue;
        if (findShortestPath(cave, fromNode, ch.id) === null) continue;
        const woodSrc = findNearestItemSource(cave, fromNode, 'wood');
        if (woodSrc) {
          return {
            kind: 'refuel_fire',
            sourceChamberId: woodSrc.chamberId,
            sourceSlotIndex: woodSrc.slotIndex,
            destChamberId: ch.id,
            destSlotIndex: slot.index,
            items: { wood: 1 },
            pickedUp: false
          };
        }
      }
    }
  }

  // Priority 1b: Physically haul un-nested floor eggs into open Egg Nests!
  const looseEggs = Object.values(state.eggs).filter(
    (e) =>
      e.caveId === cave.id &&
      e.nestedSlotIndex === null &&
      !claimedEggIds.has(e.id) &&
      cave.chambers[e.chamberId]?.excavated
  );
  for (const egg of looseEggs) {
    if (findShortestPath(cave, fromNode, egg.chamberId) === null) continue;

    // 1) Explicit player-queued target Egg Nest
    if (egg.targetNestChamberId) {
      const targetCh = cave.chambers[egg.targetNestChamberId];
      if (targetCh && targetCh.excavated && findShortestPath(cave, egg.chamberId, targetCh.id) !== null) {
        const openSlot =
          egg.targetNestSlotIndex !== null && egg.targetNestSlotIndex !== undefined
            ? egg.targetNestSlotIndex
            : findOpenEggNestSlotInChamber(state, cave.id, targetCh, egg.id, false);
        if (openSlot !== null) {
          return {
            kind: 'haul_egg',
            sourceChamberId: egg.chamberId,
            sourceSlotIndex: null,
            destChamberId: targetCh.id,
            destSlotIndex: openSlot,
            items: {},
            eggId: egg.id,
            pickedUp: false
          };
        }
      }
    }

    // 2) Nearest built Egg Nest with "Auto-Gather Floor Eggs" enabled
    let bestNest: { chamberId: string; slotIndex: number; dist: number } | null = null;
    for (const ch of Object.values(cave.chambers)) {
      if (!ch.excavated) continue;
      const openSlot = findOpenEggNestSlotInChamber(state, cave.id, ch, egg.id, true);
      if (openSlot === null) continue;
      const path = findShortestPath(cave, egg.chamberId, ch.id);
      if (path === null) continue;
      if (!bestNest || path.length < bestNest.dist) {
        bestNest = { chamberId: ch.id, slotIndex: openSlot, dist: path.length };
      }
    }

    if (bestNest) {
      return {
        kind: 'haul_egg',
        sourceChamberId: egg.chamberId,
        sourceSlotIndex: null,
        destChamberId: bestNest.chamberId,
        destSlotIndex: bestNest.slotIndex,
        items: {},
        eggId: egg.id,
        pickedUp: false
      };
    }
  }

  // Priority 2: Help supply active construction sites & equipment crafting benches
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    for (const slot of ch.slots) {
      if (slot.buildingComponent) {
        const key = `build_input:${ch.id}:${slot.index}`;
        if (claimedDestSlots.has(key)) continue;
        const task = findBuildInputHaulTask(cave, fromNode, ch.id, slot.index, carryBulk);
        if (task) return task;
      }
      if (slot.component && slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
        const key = `craft_input:${ch.id}:${slot.index}`;
        if (claimedDestSlots.has(key)) continue;
        const craftTask = findCraftInputHaulTask(cave, fromNode, ch.id, slot.index, carryBulk);
        if (craftTask) return craftTask;
      }
    }
  }

  // Priority 3: Sweep loose floor piles into safe storage (food first since it spoils!)
  const categoryOrder: ItemCategory[] = ['food', 'material', 'equipment', 'treasure'];

  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    if (!hasAnyItems(ch.floorPile)) continue;
    if (findShortestPath(cave, fromNode, ch.id) === null) continue;

    for (const cat of categoryOrder) {
      for (const [itemId, amt] of Object.entries(ch.floorPile)) {
        if (amt <= 0 || getItemCategory(itemId) !== cat) continue;
        const dest = findNearestStorageForItem(cave, ch.id, itemId);
        if (!dest) continue;

        const destSlot = cave.chambers[dest.chamberId].slots[dest.slotIndex];
        const maxFit = getSlotMaxFitCount(destSlot, itemId);
        const maxCarry = Math.max(1, Math.floor(carryBulk / getItemSize(itemId)));
        const take = Math.min(amt, maxFit, maxCarry);
        if (take <= 0) continue;

        return {
          kind: 'store_loose',
          sourceChamberId: ch.id,
          sourceSlotIndex: null,
          destChamberId: dest.chamberId,
          destSlotIndex: dest.slotIndex,
          items: { [itemId]: take },
          pickedUp: false
        };
      }
    }
  }

  return null;
}

export function stepPassiveCaveLogistics(state: GameState, cave: Cave): void {
  if (sumTreasureCount(cave.stockpiles) > 0) {
    const observer = Object.values(state.critters).find(
      (c) => c.caveId === cave.id && c.needs.health > 0
    );
    if (sparkNotionIfMissing(state, 'treasure_horde', observer?.id ?? null, 'observation')) {
      if (observer) {
        recordWitnessedEvent(
          state,
          observer,
          'arcane',
          'spotted_treasure',
          t('sim.logistics.witnessSpottedTreasure')
        );
      }
      addLog(
        state,
        'discovery',
        t('sim.logistics.logTreasureNotion'),
        {
          title: t('sim.logistics.treasureNotionTitle'),
          detail: t('sim.logistics.treasureNotionDetail'),
          openModal: 'mind'
        }
      );
    }
  }

  for (const ch of Object.values(cave.chambers)) {
    if (ch.excavated) {
      for (const slot of ch.slots) {
        if (slot.component === 'fire_pit' && slot.lit) {
          const burnPerTick = 100 / FIRE_PIT_TICKS_PER_WOOD;
          if (slot.fuelBuffer > 0) {
            slot.fuelBuffer = Math.max(0, slot.fuelBuffer - burnPerTick);
          } else if (getItemCount(ch.floorPile, 'wood') > 0) {
            addItemCount(ch.floorPile, 'wood', -1);
            slot.fuelBuffer = 100;
          }
        }
      }
    }

    // Loose floor food spoilage
    const looseFoodKey = Object.keys(ch.floorPile).find(
      (id) => getItemCount(ch.floorPile, id) > 0 && getItemCategory(id) === 'food' && id !== 'dragonFood'
    );
    if (looseFoodKey) {
      ch.spoilProgress += 100 / FLOOR_SPOIL_TICKS;
      if (ch.spoilProgress >= 100) {
        ch.spoilProgress = 0;
        addItemCount(ch.floorPile, looseFoodKey, -1);
        cave.foodLedger.spoiledToday += 1;
        addLog(
          state,
          'warning',
          t('sim.logistics.logSpoiled', {
            item: getItemDef(looseFoodKey)?.name ?? looseFoodKey,
            chamber: ch.name
          })
        );
      }
    } else {
      ch.spoilProgress = 0;
    }
  }
}

export function finalizeChamberExcavation(
  state: GameState,
  cave: Cave,
  chamber: Chamber,
  stoneYield: number,
  clayYield: number
): void {
  chamber.excavated = true;
  chamber.digProgress = 100;
  addItemCount(chamber.floorPile, 'stone', stoneYield);
  addItemCount(chamber.floorPile, 'clay', clayYield);
  updatePocketVisibility(cave);
  addLog(
    state,
    'good',
    t('sim.logistics.logExcavated', {
      name: chamber.name,
      stone: stoneYield,
      clay: clayYield
    }),
    {
      title: t('sim.logistics.excavatedTitle', { name: chamber.name }),
      detail: t('sim.logistics.excavatedDetail', {
        size: chamber.size.toUpperCase(),
        slots: chamber.slots.length,
        s: chamber.slots.length > 1 ? 's' : '',
        elem: chamber.env.elementalTag.toUpperCase(),
        stone: stoneYield,
        clay: clayYield
      }),
      focusEntity: { type: 'chamber', id: chamber.id, label: chamber.name }
    }
  );
}
