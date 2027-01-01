import { getItemDef, itemHasTag } from '../data/items';
import { ActiveRaid, Cave, Chamber, ChamberSlot, Critter, GameState, NotionTransfer } from '../types/state';
import { findShortestPath } from './graph';
import { addInventoryInto, createEmptyInventory, getItemCount, hasAnyItems } from './resources';
import { hasEquippedAuthorityRegalia, isMentallyGifted } from './stats';

export function getEntryChamberId(cave: Cave): string | null {
  const entryConn = Object.values(cave.connections).find(
    (c) => c.fromId === 'SURFACE' || c.toId === 'SURFACE'
  );
  if (entryConn) {
    const targetId = entryConn.fromId === 'SURFACE' ? entryConn.toId : entryConn.fromId;
    if (cave.chambers[targetId]?.excavated) {
      return targetId;
    }
  }
  return Object.values(cave.chambers).find((c) => c.excavated)?.id ?? null;
}

export function getFallbackExcavatedChamber(
  cave: Cave,
  preferredChamberId?: string | null
): Chamber | null {
  if (preferredChamberId && cave.chambers[preferredChamberId]?.excavated) {
    return cave.chambers[preferredChamberId];
  }
  const entryId = getEntryChamberId(cave);
  if (entryId && cave.chambers[entryId]?.excavated) {
    return cave.chambers[entryId];
  }
  return Object.values(cave.chambers).find((c) => c.excavated) ?? null;
}

export function dropCritterCargoAndEgg(
  state: GameState,
  cave: Cave,
  critter: Critter,
  preferredChamberId?: string | null
): void {
  const dropCh = getFallbackExcavatedChamber(
    cave,
    preferredChamberId ?? critter.location.chamberId
  );

  if (hasAnyItems(critter.cargo)) {
    if (dropCh) {
      addInventoryInto(dropCh.floorPile, critter.cargo);
    }
    critter.cargo = createEmptyInventory();
  }

  if (critter.carryingEggId) {
    const egg = state.eggs[critter.carryingEggId];
    if (egg && dropCh) {
      egg.chamberId = dropCh.id;
      egg.nestedSlotIndex = null;
    }
    critter.carryingEggId = null;
  }
}

export function removeNotionTransfers(
  state: GameState,
  cave: Cave,
  predicate: (transfer: NotionTransfer) => boolean
): NotionTransfer[] {
  if (!Array.isArray(cave.notionTransfers) || cave.notionTransfers.length === 0) {
    return [];
  }

  const kept: NotionTransfer[] = [];
  const dropped: NotionTransfer[] = [];

  for (const transfer of cave.notionTransfers) {
    if (predicate(transfer)) {
      dropped.push(transfer);
    } else {
      kept.push(transfer);
    }
  }

  if (dropped.length === 0) return [];
  cave.notionTransfers = kept;

  for (const transfer of dropped) {
    const submitter = state.critters[transfer.submitterId];
    if (
      submitter &&
      submitter.needs.health > 0 &&
      !kept.some((other) => other.submitterId === submitter.id)
    ) {
      if (submitter.activity === 'conveying_notion') {
        submitter.activity = 'idle';
      }
      if (
        submitter.assignment.mode === 'chamber' &&
        !submitter.assignment.pinned &&
        submitter.assignment.targetId === transfer.workshopChamberId &&
        submitter.assignment.slotIndex === transfer.workshopSlotIndex
      ) {
        submitter.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
      }
    }

    const shaman = state.critters[transfer.shamanId];
    if (
      shaman &&
      shaman.needs.health > 0 &&
      !kept.some((other) => other.shamanId === shaman.id)
    ) {
      if (shaman.activity === 'receiving_notion') {
        shaman.activity = 'idle';
      }
      if (
        shaman.assignment.mode === 'chamber' &&
        !shaman.assignment.pinned &&
        shaman.assignment.targetId === transfer.workshopChamberId &&
        shaman.assignment.slotIndex === transfer.workshopSlotIndex
      ) {
        shaman.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
      }
    }
  }

  return dropped;
}

export function removeCritterFromRaidRallies(
  state: GameState,
  critterId: string,
  caveId?: string
): void {
  for (const raid of Object.values(state.raids ?? {})) {
    if (caveId && raid.caveId !== caveId) continue;
    if (Array.isArray(raid.ralliedCritterIds) && raid.ralliedCritterIds.includes(critterId)) {
      raid.ralliedCritterIds = raid.ralliedCritterIds.filter((id) => id !== critterId);
    }
  }
}

export interface InterruptCritterOptions {
  dropCargo?: boolean;
  clearHaulTask?: boolean;
  clearSleep?: boolean;
  cancelNotionTransfers?: 'submitter' | 'both' | false;
  keepTransferForTarget?: { chamberId: string; slotIndex: number | null } | null;
  clearRally?: boolean;
  clearAssignment?: boolean;
  resetActivity?: boolean;
}

export function interruptCritter(
  state: GameState,
  critter: Critter,
  opts: InterruptCritterOptions = {}
): void {
  const cave = state.caves[critter.caveId];

  if (opts.dropCargo && cave) {
    dropCritterCargoAndEgg(state, cave, critter);
  }
  if (opts.clearHaulTask) {
    critter.haulTask = null;
  }
  if (opts.clearSleep) {
    critter.sleepingChamberId = null;
    critter.sleepingSlotIndex = null;
  }
  if (opts.cancelNotionTransfers && cave) {
    const keepTarget = opts.keepTransferForTarget;
    if (opts.cancelNotionTransfers === 'submitter') {
      removeNotionTransfers(state, cave, (t) => t.submitterId === critter.id);
    } else {
      removeNotionTransfers(state, cave, (t) => {
        if (t.submitterId === critter.id) return true;
        if (t.shamanId === critter.id) {
          if (
            keepTarget &&
            keepTarget.chamberId === t.workshopChamberId &&
            keepTarget.slotIndex === t.workshopSlotIndex
          ) {
            return false;
          }
          return true;
        }
        return false;
      });
    }
  }
  if (opts.clearRally) {
    removeCritterFromRaidRallies(state, critter.id, critter.caveId);
  }
  if (opts.clearAssignment) {
    critter.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
  }
  if (opts.resetActivity) {
    critter.activity = 'idle';
  }
}

export function hasBlockingActiveRaid(state: GameState, caveId: string): boolean {
  return Object.values(state.raids ?? {}).some(
    (r) => r.caveId === caveId && (r.phase === 'invading' || r.phase === 'retreating')
  );
}

export function findStoredAuthorityRegaliaId(cave: Cave): string | null {
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    for (const [id, amt] of Object.entries(ch.floorPile)) {
      if (amt > 0 && itemHasTag(id, 'regalia_authority')) return id;
    }
    for (const slot of ch.slots) {
      if (!slot.component) continue;
      for (const [id, amt] of Object.entries(slot.stored)) {
        if (amt > 0 && itemHasTag(id, 'regalia_authority')) return id;
      }
    }
  }
  return null;
}

export function hasStoredAuthorityRegalia(cave: Cave): boolean {
  return findStoredAuthorityRegaliaId(cave) !== null;
}

/**
 * Checks whether a worker can productively occupy a mentored apprenticeship seat.
 * Only invoke when `livingShamans.length > 0` — emergency 0-Shaman Self-Awakening
 * intentionally allows any worker with no giftedness or regalia gate.
 */
export function canCritterAdvanceApprenticeship(cave: Cave, critter: Critter): boolean {
  if (critter.role !== 'worker' || !isMentallyGifted(critter).gifted) {
    return false;
  }
  if (critter.apprenticeshipProgress < 100) {
    return true;
  }
  return hasEquippedAuthorityRegalia(critter) || hasStoredAuthorityRegalia(cave);
}

export function isShamanEligibleForNotionTransfer(
  cave: Cave,
  shaman: Critter | undefined,
  wsChamberId: string,
  wsSlotIndex: number
): boolean {
  if (
    !shaman ||
    shaman.needs.health <= 0 ||
    shaman.role !== 'shaman' ||
    shaman.caveId !== cave.id
  ) {
    return false;
  }
  if (shaman.assignment.mode === 'mission' || shaman.activity === 'on_mission') {
    return false;
  }
  if (
    shaman.assignment.mode === 'chamber' &&
    shaman.assignment.pinned &&
    (shaman.assignment.targetId !== wsChamberId || shaman.assignment.slotIndex !== wsSlotIndex)
  ) {
    return false;
  }
  if (findShortestPath(cave, shaman.location.chamberId, wsChamberId) === null) {
    return false;
  }
  return true;
}

export function hasRunnableCraftMaterials(
  cave: Cave,
  slot: ChamberSlot,
  inscribeCost: Record<string, number>
): boolean {
  if (slot.component === 'clayworks' && slot.inscribingFactId) {
    return Object.entries(inscribeCost).every(
      ([matId, req]) =>
        getItemCount(slot.deliveredMaterials, matId) + getItemCount(cave.stockpiles, matId) >= req
    );
  }
  if (!slot.craftingItemId || (slot.craftQueueCount ?? 0) <= 0) return false;
  const itemDef = getItemDef(slot.craftingItemId);
  if (!itemDef?.craftCost) return false;
  return Object.entries(itemDef.craftCost).every(
    ([matId, req]) =>
      getItemCount(slot.deliveredMaterials, matId) + getItemCount(cave.stockpiles, matId) >= req
  );
}

/**
 * 1Hz self-healing invariant pass catching invalid overlapping critter, mission, and raid states
 * (including legacy saves and interrupted transitions).
 */
export function sanitizeColonyInvariants(state: GameState): void {
  // 1. Reconcile orphaned mission pendingChallenge pointers against pendingEvents
  for (const mission of Object.values(state.missions)) {
    if (
      !mission.resolved &&
      mission.pendingChallenge !== null &&
      !state.pendingEvents.some((ev) => ev.missionId === mission.id)
    ) {
      mission.pendingChallenge = null;
    }
  }

  // 2. Reconcile active raid node pointers & ralliedCritterIds
  const activeRaidsByCave = new Map<string, ActiveRaid[]>();
  for (const raid of Object.values(state.raids ?? {})) {
    const cave = state.caves[raid.caveId];
    if (!cave) continue;

    const list = activeRaidsByCave.get(raid.caveId) ?? [];
    list.push(raid);
    activeRaidsByCave.set(raid.caveId, list);

    const entryId = getEntryChamberId(cave);
    if (raid.rallyChamberId && !cave.chambers[raid.rallyChamberId]) {
      raid.rallyChamberId = entryId;
    }

    for (const r of raid.raiders) {
      const nodeInvalid = r.location.nodeId !== 'SURFACE' && !cave.chambers[r.location.nodeId];
      if (nodeInvalid) {
        r.location = {
          nodeId: entryId ?? 'SURFACE',
          movingToNodeId: null,
          pathQueue: [],
          travelProgress: 0
        };
      } else if (
        r.location.movingToNodeId &&
        r.location.movingToNodeId !== 'SURFACE' &&
        !cave.chambers[r.location.movingToNodeId]
      ) {
        r.location.movingToNodeId = null;
        r.location.pathQueue = [];
        r.location.travelProgress = 0;
      }
    }

    if (Array.isArray(raid.ralliedCritterIds) && raid.ralliedCritterIds.length > 0) {
      raid.ralliedCritterIds = raid.ralliedCritterIds.filter((cid) => {
        const c = state.critters[cid];
        return Boolean(
          c &&
            c.caveId === raid.caveId &&
            c.needs.health > 0 &&
            c.role !== 'hatchling' &&
            c.assignment.mode !== 'mission' &&
            (!c.jobDuties || c.jobDuties.defend !== false)
        );
      });
    }
  }

  // 3. Self-heal living critter invariants
  for (const critter of Object.values(state.critters)) {
    if (critter.needs.health <= 0) continue;
    const cave = state.caves[critter.caveId];
    if (!cave) continue;

    // Dangling carried egg pointer
    if (critter.carryingEggId && !state.eggs[critter.carryingEggId]) {
      if (critter.haulTask?.kind === 'haul_egg' && critter.haulTask.eggId === critter.carryingEggId) {
        critter.haulTask = null;
      }
      critter.carryingEggId = null;
    }

    // Orphaned haulTask for a deleted egg
    if (critter.haulTask?.kind === 'haul_egg' && (!critter.haulTask.eggId || !state.eggs[critter.haulTask.eggId])) {
      critter.haulTask = null;
    }

    // Orphaned cargo or carried egg with no haulTask
    if (!critter.haulTask && (hasAnyItems(critter.cargo) || critter.carryingEggId)) {
      dropCritterCargoAndEgg(state, cave, critter);
    }

    // Stale or invalid Den bed lock
    if (critter.sleepingChamberId !== null) {
      const sleepCh = cave.chambers[critter.sleepingChamberId];
      const sleepSlot =
        critter.sleepingSlotIndex !== null ? sleepCh?.slots[critter.sleepingSlotIndex] : undefined;
      const bedValid = Boolean(
        critter.activity === 'sleeping_bed' &&
          sleepCh &&
          sleepCh.excavated &&
          sleepSlot &&
          sleepSlot.component === 'den' &&
          !sleepSlot.buildingComponent
      );
      if (!bedValid) {
        critter.sleepingChamberId = null;
        critter.sleepingSlotIndex = null;
        if (critter.activity === 'sleeping_bed') {
          critter.activity = 'idle';
        }
      }
    }

    // Orphaned mission state
    if (critter.activity === 'on_mission' || critter.assignment.mode === 'mission') {
      const hasActiveMission = Object.values(state.missions).some(
        (m) => !m.resolved && m.critterIds.includes(critter.id)
      );
      if (!hasActiveMission) {
        critter.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
        critter.activity = 'idle';
        if (critter.location.chamberId === 'SURFACE') {
          const entryId = getEntryChamberId(cave);
          if (entryId) {
            critter.location = {
              chamberId: entryId,
              movingToChamberId: null,
              pathQueue: [],
              travelProgress: 0
            };
          }
        }
      }
    }

    // Orphaned combat/fleeing state
    if (critter.activity === 'fighting' || critter.activity === 'fleeing') {
      const caveRaids = activeRaidsByCave.get(critter.caveId) ?? [];
      const hasLive = caveRaids.some((r) => r.phase !== 'warning');
      const isRalliedForWarning = caveRaids.some(
        (r) =>
          r.phase === 'warning' &&
          Array.isArray(r.ralliedCritterIds) &&
          r.ralliedCritterIds.includes(critter.id)
      );
      if (!hasLive && !isRalliedForWarning) {
        critter.activity = 'idle';
      }
    }
  }
}
