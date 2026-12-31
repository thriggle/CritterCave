import { describe, expect, it } from 'vitest';

import { COMPONENT_CATALOG, ENHANCEMENT_CATALOG } from '../src/data/components';
import { getItemDef } from '../src/data/items';
import { t } from '../src/data/strings';
import {
  canExpandChamberToLarge,
  findShortestPath,
  getReachableChambers,
  validateFreeformDig
} from '../src/sim/graph';
import { createEggEntity, createTitleGameState } from '../src/sim/factory';
import { startQuickStartDay1 } from '../src/sim/intro';
import {
  canCollapseTunnel,
  cancelOrDismantleSlot,
  collapseChamber,
  collapseTunnel,
  connectExistingChambers,
  getChamberCollapseStatus,
  planFreeformChamberDig
} from '../src/sim/logistics';
import { addItemCount, getItemCount, syncCaveStockpiles } from '../src/sim/resources';
import { Chamber, GameState } from '../src/types/state';

function setupDay1(): GameState {
  const res = startQuickStartDay1(createTitleGameState(777), ['trapped_critter']);
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error);
  const cave = res.state.caves[res.state.activeCaveId];
  cave.pockets = {};
  return res.state;
}

function addExcavatedNeighbor(
  state: GameState,
  fromChamberId: string,
  pos: { x: number; y: number }
): { chamberId: string; chamber: Chamber; connectionId: string } {
  const cave = state.caves[state.activeCaveId];
  const prevConnIds = new Set(Object.keys(cave.connections));
  const digRes = planFreeformChamberDig(state, fromChamberId, pos, 'small');
  expect(digRes.ok).toBe(true);
  if (!digRes.ok) throw new Error(digRes.error);

  const chamber = cave.chambers[digRes.chamberId];
  chamber.excavated = true;
  chamber.digProgress = 100;
  const connectionId = Object.keys(cave.connections).find((id) => !prevConnIds.has(id))!;
  return { chamberId: digRes.chamberId, chamber, connectionId };
}

describe('Tunnel Collapse', () => {
  it('blocks collapsing the sole tunnel linking a chamber to the Cave Mouth', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const entranceId = Object.keys(cave.connections)[0];

    const check = canCollapseTunnel(cave, entranceId);
    expect(check.valid).toBe(false);
    if (!check.valid) {
      expect(check.reason).toContain(t('sim.factory.starterChamber'));
      expect(check.reason).toContain(t('common.caveMouth'));
    }

    const res = collapseTunnel(state, entranceId);
    expect(res.ok).toBe(false);
    expect(cave.connections[entranceId]).toBeDefined();
  });

  it('hints to collapse the chamber instead when targeting the sole tunnel to an unexcavated dig', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const prevConns = new Set(Object.keys(cave.connections));
    const planned = planFreeformChamberDig(state, starterId, { x: 460, y: 310 }, 'small');
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    const connId = Object.keys(cave.connections).find((id) => !prevConns.has(id))!;
    const check = canCollapseTunnel(cave, connId);
    expect(check.valid).toBe(false);
    if (!check.valid) {
      expect(check.reason).toBe(
        t('sim.logistics.errorCollapseCutOffPlanned', {
          name: cave.chambers[planned.chamberId].name
        })
      );
    }
  });

  it('collapses a redundant cross-tunnel, snaps mid-tunnel travelers back, and logs lost enhancements', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const a = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 130,
      y: starter.pos.y - 40
    });
    const b = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 130,
      y: starter.pos.y + 90
    });
    const cross = connectExistingChambers(state, a.chamberId, b.chamberId);
    expect(cross.ok).toBe(true);
    if (!cross.ok) return;

    cave.connections[cross.connectionId].enhancements.push('ladder');
    state.selectedEntity = { type: 'connection', id: cross.connectionId };

    const traveler = Object.values(state.critters)[0];
    traveler.location = {
      chamberId: a.chamberId,
      movingToChamberId: b.chamberId,
      pathQueue: [b.chamberId],
      travelProgress: 0.45
    };

    const conn = cave.connections[cross.connectionId];
    const fromName = conn.fromId === 'SURFACE' ? t('common.caveMouth') : cave.chambers[conn.fromId].name;
    const toName = conn.toId === 'SURFACE' ? t('common.caveMouth') : cave.chambers[conn.toId].name;
    const res = collapseTunnel(state, cross.connectionId);
    expect(res.ok).toBe(true);
    expect(cave.connections[cross.connectionId]).toBeUndefined();
    expect(state.selectedEntity).toBeNull();
    expect(traveler.location.chamberId).toBe(a.chamberId);
    expect(traveler.location.movingToChamberId).toBeNull();
    expect(traveler.location.pathQueue).toEqual([]);
    expect(traveler.location.travelProgress).toBe(0);
    expect(getReachableChambers(cave).size).toBe(3);
    expect(state.eventLog[0].text).toBe(
      t('sim.logistics.logCollapsedTunnel', {
        from: fromName,
        to: toName,
        suffix: t('sim.logistics.lostSuffix', { names: ENHANCEMENT_CATALOG.ladder.name })
      })
    );
  });

  it('allows collapsing an original branch tunnel once an alternate loop keeps all chambers reachable', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const a = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 130,
      y: starter.pos.y - 40
    });
    const b = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 130,
      y: starter.pos.y + 90
    });
    const cross = connectExistingChambers(state, a.chamberId, b.chamberId);
    expect(cross.ok).toBe(true);

    const res = collapseTunnel(state, a.connectionId);
    expect(res.ok).toBe(true);
    expect(findShortestPath(cave, 'SURFACE', a.chamberId)).toEqual([
      starterId,
      b.chamberId,
      a.chamberId
    ]);
  });
});

describe('Cavern Collapse', () => {
  it('blocks collapsing the last remaining excavated chamber', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    starterId && (cave.chambers[starterId].slots[0].component = null);

    const status = getChamberCollapseStatus(state, starterId);
    expect(status.canCollapse).toBe(false);
    expect(status.blocker).toBe(t('sim.logistics.errorCollapseLastChamber'));

    // Adding an unexcavated planned dig still protects the sole excavated chamber
    const planned = planFreeformChamberDig(state, starterId, { x: 460, y: 310 }, 'small');
    expect(planned.ok).toBe(true);

    const statusWithPlanned = getChamberCollapseStatus(state, starterId);
    expect(statusWithPlanned.canCollapse).toBe(false);
    expect(statusWithPlanned.blocker).toBe(t('sim.logistics.errorCollapseLastExcavated'));
  });

  it('blocks collapsing a chamber with built components or queued construction until dismantled/cancelled', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];
    const a = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 160,
      y: starter.pos.y + 20
    });

    a.chamber.slots[0].buildingComponent = 'den';
    let status = getChamberCollapseStatus(state, a.chamberId);
    expect(status.canCollapse).toBe(false);
    expect(status.blocker).toBe(
      t('sim.logistics.errorCollapseQueuedBuilds', { names: COMPONENT_CATALOG.den.name })
    );

    a.chamber.slots[0].buildingComponent = null;
    a.chamber.slots[0].component = 'cache';
    status = getChamberCollapseStatus(state, a.chamberId);
    expect(status.canCollapse).toBe(false);
    expect(status.blocker).toBe(
      t('sim.logistics.errorCollapseBuiltComponents', { names: COMPONENT_CATALOG.cache.name })
    );

    const dismantle = cancelOrDismantleSlot(state, a.chamberId, 0);
    expect(dismantle.ok).toBe(true);
    status = getChamberCollapseStatus(state, a.chamberId);
    expect(status.canCollapse).toBe(true);
    expect(status.needsLooseItemConfirm).toBe(false);
  });

  it('blocks collapsing a bridge chamber that would disconnect downstream chambers', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const mid = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 160,
      y: starter.pos.y
    });
    const leaf = addExcavatedNeighbor(state, mid.chamberId, {
      x: mid.chamber.pos.x + 160,
      y: mid.chamber.pos.y
    });

    const status = getChamberCollapseStatus(state, mid.chamberId);
    expect(status.canCollapse).toBe(false);
    expect(status.blocker).toContain(leaf.chamber.name);

    // Collapsing the leaf first makes the bridge chamber safe to collapse
    expect(collapseChamber(state, leaf.chamberId).ok).toBe(true);
    expect(collapseChamber(state, mid.chamberId).ok).toBe(true);
    expect(cave.chambers[mid.chamberId]).toBeUndefined();
    expect(cave.chambers[leaf.chamberId]).toBeUndefined();
  });

  it('requires confirmation override when loose floor items or loose eggs remain, destroying them only when overridden', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const a = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 160,
      y: starter.pos.y
    });
    addItemCount(a.chamber.floorPile, 'stone', 5);
    const looseEgg = createEggEntity(state, cave.id, a.chamberId);
    state.eggs[looseEgg.id] = looseEgg;
    syncCaveStockpiles(cave, state.critters);
    const stoneBefore = getItemCount(cave.stockpiles, 'stone');

    const status = getChamberCollapseStatus(state, a.chamberId);
    expect(status.canCollapse).toBe(true);
    expect(status.needsLooseItemConfirm).toBe(true);
    expect(status.looseItemCount).toBe(5);
    expect(status.looseEggCount).toBe(1);
    expect(status.looseItemsSummary).toContain(getItemDef('stone')!.name);
    expect(status.looseItemsSummary).toContain(t('sim.logistics.clutchEggLabel', { count: 1, s: '' }));

    // Without override -> blocked with requiresConfirmation
    const blockedRes = collapseChamber(state, a.chamberId);
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) {
      expect(blockedRes.requiresConfirmation).toBe(true);
    }
    expect(cave.chambers[a.chamberId]).toBeDefined();
    expect(state.eggs[looseEgg.id]).toBeDefined();

    // With override -> collapses and removes buried items & eggs cleanly
    const forcedRes = collapseChamber(state, a.chamberId, { forceDestroyLooseItems: true });
    expect(forcedRes.ok).toBe(true);
    expect(cave.chambers[a.chamberId]).toBeUndefined();
    expect(state.eggs[looseEgg.id]).toBeUndefined();
    expect(getItemCount(cave.stockpiles, 'stone')).toBe(stoneBefore - 5);
    expect(state.eventLog[0].text).toContain(
      t('sim.logistics.buriedDetail', { summary: status.looseItemsSummary })
    );
  });

  it('ignores an egg currently being carried out of the cavern and preserves outbound haul delivery', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const a = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 160,
      y: starter.pos.y
    });
    const carriedEgg = createEggEntity(state, cave.id, a.chamberId);
    state.eggs[carriedEgg.id] = carriedEgg;

    const hauler = Object.values(state.critters)[0];
    hauler.carryingEggId = carriedEgg.id;
    hauler.location = {
      chamberId: a.chamberId,
      movingToChamberId: starterId,
      pathQueue: [],
      travelProgress: 0.5
    };
    hauler.haulTask = {
      kind: 'haul_egg',
      sourceChamberId: a.chamberId,
      sourceSlotIndex: null,
      destChamberId: starterId,
      destSlotIndex: 0,
      items: {},
      eggId: carriedEgg.id,
      pickedUp: true
    };

    const status = getChamberCollapseStatus(state, a.chamberId);
    expect(status.canCollapse).toBe(true);
    expect(status.needsLooseItemConfirm).toBe(false);

    expect(collapseChamber(state, a.chamberId).ok).toBe(true);
    expect(state.eggs[carriedEgg.id]).toBeDefined();
    expect(state.eggs[carriedEgg.id].chamberId).toBe(starterId);
    expect(hauler.carryingEggId).toBe(carriedEgg.id);
    expect(hauler.haulTask).not.toBeNull();
    expect(hauler.location.chamberId).toBe(starterId);
    expect(hauler.location.movingToChamberId).toBeNull();
  });

  it('relocates critters, guests, drops cancelled inbound cargo, and clears selection when collapsing', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const a = addExcavatedNeighbor(state, starterId, {
      x: starter.pos.x + 160,
      y: starter.pos.y
    });
    state.selectedEntity = { type: 'chamber', id: a.chamberId };
    cave.guests.push({
      id: 'guest_1',
      type: 'ogre',
      chamberId: a.chamberId,
      satisfaction: 50,
      ambition: 20,
      nextDemandTick: 500
    });

    const [resident, inbound] = Object.values(state.critters);
    resident.location = {
      chamberId: a.chamberId,
      movingToChamberId: null,
      pathQueue: [],
      travelProgress: 0
    };
    resident.assignment = {
      mode: 'chamber',
      targetId: a.chamberId,
      slotIndex: null,
      pinned: true
    };
    resident.activity = 'digging';

    inbound.location = {
      chamberId: starterId,
      movingToChamberId: a.chamberId,
      pathQueue: [],
      travelProgress: 0.3
    };
    inbound.cargo = { wood: 2 };
    inbound.haulTask = {
      kind: 'build_input',
      sourceChamberId: starterId,
      sourceSlotIndex: 0,
      destChamberId: a.chamberId,
      destSlotIndex: 0,
      items: { wood: 2 },
      pickedUp: true
    };
    inbound.activity = 'hauling';

    expect(collapseChamber(state, a.chamberId).ok).toBe(true);
    expect(state.selectedEntity).toBeNull();
    expect(cave.guests[0].chamberId).toBe(starterId);
    expect(resident.location.chamberId).toBe(starterId);
    expect(resident.assignment.mode).toBe('idle');
    expect(resident.activity).toBe('idle');

    expect(inbound.location.chamberId).toBe(starterId);
    expect(inbound.location.movingToChamberId).toBeNull();
    expect(inbound.haulTask).toBeNull();
    expect(inbound.cargo).toEqual({});
    expect(getItemCount(starter.floorPile, 'wood')).toBe(2);
  });

  it('cancels an unexcavated planned dig and deletes its tunnel', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const planned = planFreeformChamberDig(
      state,
      starterId,
      { x: starter.pos.x + 160, y: starter.pos.y },
      'small'
    );
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    const plannedName = cave.chambers[planned.chamberId].name;
    const connCountBefore = Object.keys(cave.connections).length;
    const res = collapseChamber(state, planned.chamberId);
    expect(res.ok).toBe(true);
    expect(cave.chambers[planned.chamberId]).toBeUndefined();
    expect(Object.keys(cave.connections).length).toBe(connCountBefore - 1);
    expect(state.eventLog[0].text).toBe(
      t('sim.logistics.logCancelledExcavation', { name: plannedName, suffix: '' })
    );
  });

  it('frees rock clearance to enlarge a crowded chamber or reposition a new cavern', () => {
    const state = setupDay1();
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    // Place a neighbor tightly next to Sanctuary Hollow (distance 100: >= MIN_CHAMBER_DISTANCE 95, < 111)
    const neighborPos = { x: starter.pos.x + 100, y: starter.pos.y };
    const neighbor = addExcavatedNeighbor(state, starterId, neighborPos);

    // Expanding starter to Large is blocked, and digging right on neighborPos is blocked
    expect(canExpandChamberToLarge(cave, starterId).valid).toBe(false);
    expect(validateFreeformDig(cave, neighborPos, 'small', starterId).valid).toBe(false);

    // Collapse the crowded neighbor -> both expanding starter and re-digging at that spot unlock!
    expect(collapseChamber(state, neighbor.chamberId).ok).toBe(true);
    expect(canExpandChamberToLarge(cave, starterId).valid).toBe(true);
    expect(validateFreeformDig(cave, neighborPos, 'small', starterId).valid).toBe(true);
  });
});
