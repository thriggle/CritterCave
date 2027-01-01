import { ENHANCEMENT_CATALOG } from '../data/components';
import {
  NET_TRAP_DURATION_TICKS,
  NET_TRAP_VULNERABILITY_MULT,
  PIT_TRAP_DELAY_TICKS,
  RAID_COMBAT_INTERVAL_TICKS,
  RAID_COOLDOWN_DAYS,
  RAID_MIN_POPULATION,
  RAID_MIN_THREAT,
  RAID_REVEAL_VISIBILITY_THRESHOLD,
  RAID_WARNING_TICKS,
  RAIDER_TRAVEL_PROGRESS_PER_TICK,
  ROCK_FALL_STUN_TICKS
} from '../data/constants';
import { getItemCategory, getItemDef, getItemSize, itemHasTag } from '../data/items';
import { t, tList } from '../data/strings';
import {
  ActiveRaid,
  Cave,
  Egg,
  GameState,
  ItemInventory,
  RaiderFaction,
  RaiderMotive,
  RaiderUnit
} from '../types/state';
import { addLog } from './factory';
import { findShortestPath, getNeighborIds } from './graph';
import { getEntryChamberId, interruptCritter } from './invariants';
import { isTrapEnhancement } from './logistics';
import { trySparkNotionFromObservation } from './progression';
import {
  addInventoryInto,
  addItemCount,
  calculateInventoryWealth,
  createEmptyInventory,
  getItemCount,
  hasAnyItems,
  sumFoodCount,
  sumInventoryBulk,
  sumTreasureCount,
  syncCaveStockpiles
} from './resources';
import { nextId, nextRandom } from './rng';
import {
  addDomainExperience,
  getCritterArmor,
  getCritterRetreatHealthThreshold,
  getEffectiveDomainSkill,
  getEffectiveTrait,
  recordWitnessedEvent
} from './stats';

/**
 * Calculates raid threat rating (0-100) from Cave Visibility & Wealth.
 */
export function calculateCaveRaidThreat(cave: Cave): number {
  return Math.min(100, Math.round(cave.metrics.visibility * 0.6 + cave.metrics.wealth * 0.8));
}

export function canTriggerRandomRaid(state: GameState, cave: Cave): boolean {
  const raids = state.raids ?? {};
  if (Object.values(raids).some((r) => r.caveId === cave.id)) return false;

  const livingCount = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  ).length;
  if (livingCount < RAID_MIN_POPULATION) return false;
  if (!cave.revealedToOutsiders) return false;
  if (calculateCaveRaidThreat(cave) < RAID_MIN_THREAT) return false;
  if (state.day - (cave.lastRaidDay ?? -99) < RAID_COOLDOWN_DAYS) return false;
  return true;
}

export function getDailyRaidChance(state: GameState, cave: Cave): number {
  if (!canTriggerRandomRaid(state, cave)) return 0;
  const threat = calculateCaveRaidThreat(cave);
  const maxHostility = Math.max(
    0,
    ...Object.values(state.world.nodes).map((n) => (n.discovered ? n.hostility : 0))
  );
  // Threat 15 -> ~6% daily, Threat 60 -> ~22%, Threat 100 + high hostility -> ~45%
  return Math.min(0.45, 0.03 + (threat / 100) * 0.28 + (maxHostility / 100) * 0.14);
}

function getActiveRaidForCave(state: GameState, caveId: string): ActiveRaid | null {
  for (const r of Object.values(state.raids ?? {})) {
    if (r.caveId === caveId) return r;
  }
  return null;
}

function pushHitMarker(
  state: GameState,
  raid: ActiveRaid,
  nodeId: string,
  text: string,
  color: string
): void {
  if (!raid.hitMarkers) raid.hitMarkers = [];
  raid.hitMarkers.push({
    id: nextId(state, 'hit'),
    nodeId,
    text,
    color,
    expiresTick: state.tick + 24
  });
  if (raid.hitMarkers.length > 20) {
    raid.hitMarkers.splice(0, raid.hitMarkers.length - 20);
  }
}

const FACTION_UNIT_NAME_KEYS: Record<RaiderFaction, Parameters<typeof tList>[0]> = {
  adventurers: 'sim.raids.units.adventurers',
  bandits: 'sim.raids.units.bandits',
  monsters: 'sim.raids.units.monsters',
  slavers: 'sim.raids.units.slavers',
  villagers: 'sim.raids.units.villagers'
};

export interface SpawnRaidOptions {
  faction?: RaiderFaction;
  motive?: RaiderMotive;
  count?: number;
  immediate?: boolean;
  sourceWorldNodeId?: string | null;
}

export function spawnRaid(
  state: GameState,
  cave: Cave,
  options: SpawnRaidOptions = {}
): ActiveRaid {
  if (!state.raids) state.raids = {};

  const threat = calculateCaveRaidThreat(cave);
  const hostileVillage = Object.values(state.world.nodes).find(
    (n) => (n.type === 'village' || n.type === 'castle') && n.hostility >= 65
  );

  let faction: RaiderFaction = options.faction ?? 'bandits';
  if (!options.faction) {
    const roll = nextRandom(state);
    if (hostileVillage && roll < 0.28) faction = 'villagers';
    else if (cave.metrics.wealth >= 15 && roll < 0.56) faction = 'adventurers';
    else if (Object.keys(state.eggs).length >= 2 && roll < 0.74) faction = 'slavers';
    else if (roll < 0.88) faction = 'bandits';
    else faction = 'monsters';
  }

  let motive: RaiderMotive = options.motive ?? 'treasure';
  if (!options.motive) {
    switch (faction) {
      case 'adventurers':
        if (hostileVillage && hostileVillage.hostility >= 75 && nextRandom(state) < 0.45) {
          motive = 'exterminate';
        } else if (getItemCount(cave.stockpiles, 'gold') > 0 && nextRandom(state) < 0.55) {
          motive = 'gold_only';
        } else {
          motive = 'treasure';
        }
        break;
      case 'bandits':
        motive = 'treasure';
        break;
      case 'monsters':
        motive = Object.keys(state.eggs).length >= 1 && nextRandom(state) < 0.45 ? 'eggs' : 'food';
        break;
      case 'slavers':
        motive = 'eggs';
        break;
      case 'villagers':
        motive = 'exterminate';
        break;
    }
  }

  const baseCount = options.count ?? Math.min(4, Math.max(2, 2 + Math.floor(threat / 45)));
  const hpBase = Math.round(38 + threat * 0.35 + state.day * 2.5);
  const atkBase = Math.round(6 + threat * 0.06 + state.day * 0.4);
  const armorBase = faction === 'adventurers' ? 2 : faction === 'villagers' ? 0 : 1;

  const names = tList(FACTION_UNIT_NAME_KEYS[faction]);
  const raiders: RaiderUnit[] = [];
  for (let i = 0; i < baseCount; i++) {
    const hp = faction === 'monsters' ? Math.round(hpBase * 1.2) : hpBase;
    raiders.push({
      id: nextId(state, 'raider'),
      name: `${names[i % names.length]} #${i + 1}`,
      faction,
      hp,
      maxHp: hp,
      attack: faction === 'villagers' ? Math.max(5, atkBase - 1) : atkBase,
      armor: armorBase,
      carryCapacity: faction === 'monsters' ? 6 : 8,
      cargo: createEmptyInventory(),
      stolenEggIds: [],
      stolenEggs: [],
      stunTicks: 0,
      nettedTicks: 0,
      location: {
        nodeId: 'SURFACE',
        movingToNodeId: null,
        pathQueue: [],
        travelProgress: 0
      }
    });
  }

  const initialTotalHp = raiders.reduce((sum, r) => sum + r.maxHp, 0);
  const motiveLabel: Record<RaiderMotive, string> = {
    treasure: t('sim.raids.motive.treasure'),
    gold_only: t('sim.raids.motive.gold_only'),
    exterminate: t('sim.raids.motive.exterminate'),
    food: t('sim.raids.motive.food'),
    eggs: t('sim.raids.motive.eggs')
  };
  const factionLabel: Record<RaiderFaction, string> = {
    adventurers: t('sim.raids.faction.adventurers'),
    bandits: t('sim.raids.faction.bandits'),
    monsters: t('sim.raids.faction.monsters'),
    slavers: t('sim.raids.faction.slavers'),
    villagers: t('sim.raids.faction.villagers')
  };

  const raidId = nextId(state, 'raid');
  const raid: ActiveRaid = {
    id: raidId,
    caveId: cave.id,
    sourceWorldNodeId: options.sourceWorldNodeId ?? hostileVillage?.id ?? null,
    faction,
    motive,
    label: t('sim.raids.raidLabel', { faction: factionLabel[faction], motive: motiveLabel[motive] }),
    phase: options.immediate ? 'invading' : 'warning',
    warningTicksRemaining: options.immediate ? 0 : RAID_WARNING_TICKS,
    startTick: state.tick,
    elapsedTicks: 0,
    initialTotalHp,
    lootQuotaValue: Math.max(8, Math.round(10 + threat * 0.25)),
    triggeredTraps: {},
    raiders,
    smashedEggs: 0,
    raidersDefeated: 0,
    nextCombatTick: state.tick + RAID_COMBAT_INTERVAL_TICKS,
    parleyed: false,
    rallyChamberId: null,
    ralliedCritterIds: [],
    hitMarkers: []
  };

  state.raids[raidId] = raid;
  cave.lastRaidDay = state.day;

  addLog(
    state,
    'danger',
    options.immediate
      ? t('sim.raids.logImmediate', { count: raiders.length, label: raid.label })
      : t('sim.raids.logWarning', { count: raiders.length, label: raid.label, cave: cave.name }),
    {
      title: t('sim.raids.incomingTitle', { faction: factionLabel[faction] }),
      detail: t('sim.raids.incomingDetail', {
        count: raiders.length,
        motive: motiveLabel[motive],
        timing: options.immediate
          ? t('sim.raids.timingImmediate')
          : t('sim.raids.timingWarning', { seconds: Math.round(RAID_WARNING_TICKS / 10) })
      }),
      focusEntity: { type: 'surface', id: 'SURFACE', label: t('common.caveMouth') }
    }
  );
  return raid;
}

export function getRaidEntryChamberId(cave: Cave): string | null {
  return getEntryChamberId(cave);
}

export function cleanupRaidDefenders(
  state: GameState,
  caveId: string,
  raid?: ActiveRaid
): void {
  if (raid) {
    raid.rallyChamberId = null;
    raid.ralliedCritterIds = [];
  }

  const otherRaids = Object.values(state.raids ?? {}).filter(
    (r) => r.caveId === caveId && r.id !== raid?.id
  );
  const otherInvadingExists = otherRaids.some((r) => r.phase === 'invading');

  for (const c of Object.values(state.critters)) {
    if (c.caveId !== caveId) continue;
    if (c.activity !== 'fighting' && c.activity !== 'fleeing') continue;
    const ralliedElsewhere = otherRaids.some(
      (r) =>
        (r.phase === 'warning' || r.phase === 'invading') &&
        Array.isArray(r.ralliedCritterIds) &&
        r.ralliedCritterIds.includes(c.id)
    );
    if (!otherInvadingExists && !ralliedElsewhere) {
      c.activity = 'idle';
    }
  }
}

export function rallyDefenders(
  state: GameState,
  caveId = state.activeCaveId
): { ok: true; ralliedCount: number } | { ok: false; error: string } {
  const cave = state.caves[caveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  const raid = getActiveRaidForCave(state, caveId);
  if (!raid || raid.phase === 'retreating') {
    return { ok: false, error: t('sim.raids.errorNoActiveRaid') };
  }
  const entryId = getRaidEntryChamberId(cave);
  if (!entryId) return { ok: false, error: t('sim.raids.errorNoExcavated') };

  // Target the deepest chamber raiders currently occupy, or the entrance during warning/transit
  let rallyChamberId = entryId;
  if (raid.phase === 'invading') {
    const firstActive = raid.raiders.find((r) => r.hp > 0 && r.location.nodeId !== 'SURFACE');
    if (firstActive && cave.chambers[firstActive.location.nodeId]) {
      rallyChamberId = firstActive.location.nodeId;
    }
  }

  const ralliedIds: string[] = [];
  for (const c of Object.values(state.critters)) {
    if (c.caveId !== caveId || c.needs.health <= 0 || c.role === 'hatchling') continue;
    if (c.assignment.mode === 'mission') continue;
    if (c.jobDuties && c.jobDuties.defend === false) continue;
    if (c.needs.health <= getCritterRetreatHealthThreshold(c, cave)) continue;

    interruptCritter(state, c, {
      dropCargo: true,
      clearHaulTask: true,
      clearSleep: true,
      cancelNotionTransfers: 'both'
    });
    c.activity = 'fighting';
    ralliedIds.push(c.id);
  }

  if (ralliedIds.length === 0) {
    return { ok: false, error: t('sim.raids.errorNoDefenders') };
  }

  raid.rallyChamberId = rallyChamberId;
  raid.ralliedCritterIds = ralliedIds;

  const ralliedCount = ralliedIds.length;
  addLog(
    state,
    'warning',
    t('sim.raids.logRallied', {
      count: ralliedCount,
      s: ralliedCount === 1 ? '' : 's',
      target: cave.chambers[rallyChamberId]?.name ?? t('sim.raids.fallbackChokepoint')
    })
  );
  return { ok: true, ralliedCount };
}

export interface ParleyOption {
  id: 'pay_treasure' | 'pay_food' | 'intimidate';
  label: string;
  costSummary: string;
  available: boolean;
}

export function getRaidParleyOptions(state: GameState, raid: ActiveRaid): ParleyOption[] {
  const cave = state.caves[raid.caveId];
  if (!cave || !state.progression.facts.includes('crude_language') || raid.parleyed) {
    return [];
  }

  const treasureTotal = sumTreasureCount(cave.stockpiles);
  const foodTotal = sumFoodCount(cave.stockpiles, false);
  const hasHighRep = cave.metrics.reputation >= 12;

  return [
    {
      id: 'pay_treasure',
      label: t('sim.raids.parley.treasureLabel'),
      costSummary: t('sim.raids.parley.treasureCost', { count: treasureTotal }),
      available: treasureTotal >= 3
    },
    {
      id: 'pay_food',
      label: t('sim.raids.parley.foodLabel'),
      costSummary: t('sim.raids.parley.foodCost', { count: foodTotal }),
      available: foodTotal >= 6
    },
    {
      id: 'intimidate',
      label: t('sim.raids.parley.intimidateLabel'),
      costSummary: t('sim.raids.parley.intimidateCost', { rep: cave.metrics.reputation }),
      available: hasHighRep
    }
  ];
}

function deductCategoryItems(
  cave: Cave,
  category: 'treasure' | 'food',
  amount: number
): number {
  let remaining = amount;
  for (const ch of Object.values(cave.chambers)) {
    const bundles: ItemInventory[] = [ch.floorPile, ...ch.slots.map((s) => s.stored)];
    for (const bundle of bundles) {
      for (const [itemId, count] of Object.entries(bundle)) {
        if (remaining <= 0) return amount;
        if (count <= 0 || getItemCategory(itemId) !== category || itemId === 'dragonFood') continue;
        const take = Math.min(remaining, count);
        addItemCount(bundle, itemId, -take);
        remaining -= take;
      }
    }
  }
  return amount - remaining;
}

export function parleyWithRaid(
  state: GameState,
  raidId: string,
  optionId: ParleyOption['id']
): { ok: true } | { ok: false; error: string } {
  const raid = state.raids?.[raidId];
  if (!raid) return { ok: false, error: t('sim.raids.errorRaidInactive') };
  if (!state.progression.facts.includes('crude_language')) {
    return { ok: false, error: t('sim.raids.errorCrudeLanguage') };
  }
  const cave = state.caves[raid.caveId];
  if (!cave) return { ok: false, error: t('sim.common.caveNotFound') };

  const opts = getRaidParleyOptions(state, raid);
  const chosen = opts.find((o) => o.id === optionId);
  if (!chosen || !chosen.available) {
    return { ok: false, error: t('sim.raids.errorParleyUnavailable') };
  }

  if (optionId === 'pay_treasure') {
    deductCategoryItems(cave, 'treasure', 3);
  } else if (optionId === 'pay_food') {
    deductCategoryItems(cave, 'food', 6);
  }

  raid.parleyed = true;
  if (raid.phase === 'warning') {
    cleanupRaidDefenders(state, cave.id, raid);
    delete state.raids![raidId];
    addLog(
      state,
      'good',
      t('sim.raids.logParleyWarning', { label: raid.label })
    );
  } else {
    raid.phase = 'retreating';
    cleanupRaidDefenders(state, cave.id, raid);
    for (const r of raid.raiders) {
      if (r.hp <= 0) continue;
      const back = findShortestPath(cave, r.location.nodeId, 'SURFACE');
      r.location.pathQueue = back ?? [];
    }
    addLog(
      state,
      'good',
      t('sim.raids.logParleyInvading', { label: raid.label })
    );
  }

  for (const c of Object.values(state.critters)) {
    if (c.caveId === cave.id && c.needs.health > 0 && c.role !== 'hatchling') {
      addDomainExperience(c, 'social', 1.5);
    }
  }
  syncCaveStockpiles(cave, state.critters);
  return { ok: true };
}

function chooseTargetNodeForRaider(state: GameState, cave: Cave, raid: ActiveRaid): string | null {
  const excavated = Object.values(cave.chambers).filter((c) => c.excavated);
  if (excavated.length === 0) return null;

  if (raid.motive === 'gold_only') {
    const withGold = excavated.find(
      (ch) =>
        getItemCount(ch.floorPile, 'gold') > 0 ||
        ch.slots.some((s) => getItemCount(s.stored, 'gold') > 0)
    );
    if (withGold) return withGold.id;
  }

  if (raid.motive === 'treasure' || raid.motive === 'gold_only') {
    const best = [...excavated].sort((a, b) => {
      const wa =
        calculateInventoryWealth(a.floorPile) +
        a.slots.reduce((s, sl) => s + calculateInventoryWealth(sl.stored), 0);
      const wb =
        calculateInventoryWealth(b.floorPile) +
        b.slots.reduce((s, sl) => s + calculateInventoryWealth(sl.stored), 0);
      return wb - wa;
    })[0];
    if (best) return best.id;
  }

  if (raid.motive === 'food') {
    const withFood = [...excavated].sort((a, b) => {
      const fa =
        sumFoodCount(a.floorPile, false) +
        a.slots.reduce((s, sl) => s + sumFoodCount(sl.stored, false), 0);
      const fb =
        sumFoodCount(b.floorPile, false) +
        b.slots.reduce((s, sl) => s + sumFoodCount(sl.stored, false), 0);
      return fb - fa;
    })[0];
    if (withFood) return withFood.id;
  }

  if (raid.motive === 'eggs' || raid.motive === 'exterminate') {
    const eggChamberId = Object.values(state.eggs).find((e) => e.caveId === cave.id)?.chamberId;
    if (eggChamberId && cave.chambers[eggChamberId]?.excavated) {
      return eggChamberId;
    }
  }

  return getRaidEntryChamberId(cave);
}

function getRaiderCargoValue(raider: RaiderUnit): number {
  let val = calculateInventoryWealth(raider.cargo);
  for (const [id, count] of Object.entries(raider.cargo)) {
    if (count > 0 && getItemCategory(id) === 'food') val += count * 2;
  }
  val += raider.stolenEggIds.length * 10;
  return val;
}

function executeRaiderLootOrSmash(
  state: GameState,
  cave: Cave,
  raid: ActiveRaid,
  raider: RaiderUnit,
  chamberId: string
): void {
  const ch = cave.chambers[chamberId];
  if (!ch) return;

  const carryLeft = () => Math.max(0, raider.carryCapacity - sumInventoryBulk(raider.cargo));

  const tryStealCategory = (filterFn: (itemId: string) => boolean) => {
    const bundles: ItemInventory[] = [ch.floorPile, ...ch.slots.map((s) => s.stored)];
    for (const bundle of bundles) {
      for (const [itemId, amt] of Object.entries(bundle)) {
        if (amt <= 0 || !filterFn(itemId)) continue;
        const sz = getItemSize(itemId);
        const fit = Math.floor(carryLeft() / sz);
        const take = Math.min(amt, fit);
        if (take > 0) {
          addItemCount(bundle, itemId, -take);
          addItemCount(raider.cargo, itemId, take);
          pushHitMarker(
            state,
            raid,
            chamberId,
            `-${take} ${getItemDef(itemId)?.name ?? itemId}`,
            '#ffd166'
          );
        }
      }
    }
  };

  const carriedEggIds = new Set<string>();
  for (const c of Object.values(state.critters)) {
    if (c.caveId === cave.id && c.needs.health > 0 && c.carryingEggId) {
      carriedEggIds.add(c.carryingEggId);
    }
  }

  if (raid.motive === 'gold_only') {
    tryStealCategory((id) => id === 'gold');
  } else if (raid.motive === 'treasure') {
    tryStealCategory((id) => getItemCategory(id) === 'treasure');
  } else if (raid.motive === 'food') {
    tryStealCategory((id) => getItemCategory(id) === 'food' && id !== 'dragonFood');
  } else if (raid.motive === 'eggs') {
    for (const egg of Object.values(state.eggs)) {
      if (egg.caveId !== cave.id || egg.chamberId !== chamberId) continue;
      if (carriedEggIds.has(egg.id)) continue;
      if (raider.stolenEggIds.length >= 1) break;
      if (!Array.isArray(raider.stolenEggs)) raider.stolenEggs = [];
      raider.stolenEggs.push(JSON.parse(JSON.stringify(egg)) as Egg);
      raider.stolenEggIds.push(egg.id);
      delete state.eggs[egg.id];
      pushHitMarker(state, raid, chamberId, t('sim.raids.hitEggStolen'), '#ff8fa3');
    }
    if (raid.faction === 'slavers') {
      tryStealCategory((id) => getItemCategory(id) === 'treasure');
    }
  } else if (raid.motive === 'exterminate') {
    for (const egg of Object.values(state.eggs)) {
      if (egg.caveId !== cave.id || egg.chamberId !== chamberId) continue;
      if (carriedEggIds.has(egg.id)) continue;
      delete state.eggs[egg.id];
      raid.smashedEggs += 1;
      pushHitMarker(state, raid, chamberId, t('sim.raids.hitEggSmashed'), '#ff595e');
      addLog(state, 'danger', t('sim.raids.logEggSmashed', { raider: raider.name, chamber: ch.name }));
    }
    tryStealCategory((id) => getItemCategory(id) === 'treasure');
  }
}

function triggerTunnelTraps(
  state: GameState,
  cave: Cave,
  raid: ActiveRaid,
  fromNodeId: string,
  toNodeId: string,
  leadRaider: RaiderUnit
): void {
  const conn = Object.values(cave.connections).find(
    (c) =>
      (c.fromId === fromNodeId && c.toId === toNodeId) ||
      (c.fromId === toNodeId && c.toId === fromNodeId)
  );
  if (!conn) return;

  const traps = conn.enhancements.filter((e) => isTrapEnhancement(e));
  if (traps.length === 0) return;

  if (!raid.triggeredTraps[conn.id]) raid.triggeredTraps[conn.id] = [];
  const fired = raid.triggeredTraps[conn.id];

  for (const trap of traps) {
    if (fired.includes(trap)) continue;
    fired.push(trap);

    const trapName = ENHANCEMENT_CATALOG[trap]?.name ?? trap;
    const vuln = (r: RaiderUnit) => (r.nettedTicks > 0 ? NET_TRAP_VULNERABILITY_MULT : 1);

    if (trap === 'pit_trap') {
      const dmg = Math.round(16 * vuln(leadRaider));
      leadRaider.hp = Math.max(0, leadRaider.hp - dmg);
      leadRaider.stunTicks = Math.max(leadRaider.stunTicks, PIT_TRAP_DELAY_TICKS);
      pushHitMarker(state, raid, toNodeId, t('sim.raids.hitPit', { dmg }), '#ff9f43');
      addLog(state, 'good', t('sim.raids.logPit', { trap: trapName, raider: leadRaider.name, dmg }));
    } else if (trap === 'weapon_trap') {
      const dmg = Math.max(1, Math.round(26 * vuln(leadRaider) - Math.floor(leadRaider.armor * 0.5)));
      leadRaider.hp = Math.max(0, leadRaider.hp - dmg);
      pushHitMarker(state, raid, toNodeId, t('sim.raids.hitSpear', { dmg }), '#ff6b6b');
      addLog(state, 'good', t('sim.raids.logSpear', { trap: trapName, raider: leadRaider.name, dmg }));
    } else if (trap === 'rock_fall_trap') {
      let total = 0;
      for (const r of raid.raiders) {
        if (r.hp <= 0) continue;
        const dmg = Math.round(18 * vuln(r));
        r.hp = Math.max(0, r.hp - dmg);
        r.stunTicks = Math.max(r.stunTicks, ROCK_FALL_STUN_TICKS);
        total += dmg;
      }
      pushHitMarker(state, raid, toNodeId, t('sim.raids.hitRockfall', { dmg: total }), '#f0be63');
      addLog(state, 'good', t('sim.raids.logRockfall', { trap: trapName, dmg: total }));
    } else if (trap === 'net_trap') {
      for (const r of raid.raiders) {
        if (r.hp <= 0) continue;
        r.nettedTicks = Math.max(r.nettedTicks, NET_TRAP_DURATION_TICKS);
        r.stunTicks = Math.max(r.stunTicks, 55);
      }
      pushHitMarker(state, raid, toNodeId, t('sim.raids.hitNetted'), '#72dec2');
      addLog(state, 'good', t('sim.raids.logNetted', { trap: trapName }));
    }
  }
  raid.raidersDefeated = raid.raiders.filter((r) => r.hp <= 0).length;
}

function handleDeadRaiderDrops(
  state: GameState,
  cave: Cave,
  raid: ActiveRaid,
  raider: RaiderUnit
): void {
  const dropCh =
    cave.chambers[raider.location.nodeId] ??
    cave.chambers[getRaidEntryChamberId(cave) ?? ''];
  if (dropCh) {
    if (hasAnyItems(raider.cargo)) {
      addInventoryInto(dropCh.floorPile, raider.cargo);
      raider.cargo = createEmptyInventory();
    }
    // Restore stolen eggs back onto chamber floor safely (preserving genetics, progress & exposure)
    const savedEggsById = new Map<string, Egg>();
    for (const savedEgg of raider.stolenEggs ?? []) {
      savedEggsById.set(savedEgg.id, savedEgg);
    }
    for (const eggId of raider.stolenEggIds) {
      if (!state.eggs[eggId]) {
        const savedEgg = savedEggsById.get(eggId);
        if (savedEgg) {
          const restored: Egg = JSON.parse(JSON.stringify(savedEgg));
          restored.caveId = cave.id;
          restored.chamberId = dropCh.id;
          restored.nestedSlotIndex = null;
          restored.targetNestChamberId = null;
          restored.targetNestSlotIndex = null;
          state.eggs[eggId] = restored;
        } else {
          state.eggs[eggId] = {
            id: eggId,
            caveId: cave.id,
            chamberId: dropCh.id,
            nestedSlotIndex: null,
            viableTicksRemaining: 2400,
            starterProtected: false,
            lineageImprint: null,
            inheritedTraits: null,
            inheritedSizeOffset: 0,
            parentNames: null,
            progress: 0,
            exposure: { heatTicks: 0, lightTicks: 0, materials: {}, elemental: {} }
          };
        }
      }
    }
    raider.stolenEggIds = [];
    raider.stolenEggs = [];
  }
  raid.raidersDefeated = raid.raiders.filter((r) => r.hp <= 0).length;
}

export function stepActiveRaids(state: GameState): void {
  if (!state.raids) state.raids = {};

  for (const cave of Object.values(state.caves)) {
    // High sustained smoke/visibility reveals cave existence to outsiders
    if (!cave.revealedToOutsiders && cave.metrics.visibility >= RAID_REVEAL_VISIBILITY_THRESHOLD) {
      cave.revealedToOutsiders = true;
      addLog(
        state,
        'warning',
        t('sim.raids.logRevealed', { cave: cave.name })
      );
    }

    // Pure periodic roll once per in-game day
    if (cave.lastRaidCheckDay !== state.day) {
      cave.lastRaidCheckDay = state.day;
      const chance = getDailyRaidChance(state, cave);
      if (chance > 0 && nextRandom(state) <= chance) {
        spawnRaid(state, cave);
      }
    }
  }

  const finishedIds: string[] = [];

  for (const raid of Object.values(state.raids)) {
    const cave = state.caves[raid.caveId];
    if (!cave) {
      cleanupRaidDefenders(state, raid.caveId, raid);
      finishedIds.push(raid.id);
      continue;
    }

    // Expire floating hit markers
    if (raid.hitMarkers) {
      raid.hitMarkers = raid.hitMarkers.filter((m) => m.expiresTick > state.tick);
    }

    if (raid.phase === 'warning') {
      raid.warningTicksRemaining -= 1;
      if (raid.warningTicksRemaining <= 0) {
        raid.phase = 'invading';
        addLog(state, 'danger', t('sim.raids.logBreach', { label: raid.label, cave: cave.name }));
      }
      continue;
    }

    raid.elapsedTicks += 1;

    // 1. Check time-decaying morale / retreat threshold & loot quota
    const livingRaiders = raid.raiders.filter((r) => r.hp > 0);
    if (livingRaiders.length === 0) {
      cleanupRaidDefenders(state, cave.id, raid);
      finishedIds.push(raid.id);
      continue;
    }

    const curTotalHp = livingRaiders.reduce((s, r) => s + r.hp, 0);
    const lossFrac = (raid.initialTotalHp - curTotalHp) / Math.max(1, raid.initialTotalHp);
    const timeDecay = Math.min(0.45, raid.elapsedTicks / 1200);
    const requiredLossToRetreat = Math.max(0.22, 0.65 - timeDecay);

    const totalCargoVal = livingRaiders.reduce((s, r) => s + getRaiderCargoValue(r), 0);
    const allFull = livingRaiders.every(
      (r) =>
        sumInventoryBulk(r.cargo) >= r.carryCapacity - 1 ||
        (raid.motive === 'eggs' && r.stolenEggIds.length >= 1)
    );
    const quotaMet =
      raid.motive !== 'exterminate' && (totalCargoVal >= raid.lootQuotaValue || allFull);

    if (raid.phase === 'invading' && (lossFrac >= requiredLossToRetreat || quotaMet)) {
      raid.phase = 'retreating';
      cleanupRaidDefenders(state, cave.id, raid);
      addLog(
        state,
        quotaMet ? 'warning' : 'good',
        quotaMet
          ? t('sim.raids.logRetreatQuota', { label: raid.label })
          : t('sim.raids.logRetreatMorale', { label: raid.label })
      );
      for (const r of livingRaiders) {
        r.location.pathQueue = findShortestPath(cave, r.location.nodeId, 'SURFACE') ?? [];
      }
    }

    // 2. Step raider movement & trap triggers
    for (const r of livingRaiders) {
      if (r.nettedTicks > 0) r.nettedTicks -= 1;
      if (r.stunTicks > 0) {
        r.stunTicks -= 1;
        continue;
      }

      const speedMult = r.nettedTicks > 0 ? 0.5 : 1.0;

      if (r.location.movingToNodeId) {
        r.location.travelProgress += RAIDER_TRAVEL_PROGRESS_PER_TICK * speedMult;
        if (r.location.travelProgress >= 1) {
          const fromId = r.location.nodeId;
          const destId = r.location.movingToNodeId;
          r.location.nodeId = destId;
          r.location.movingToNodeId = null;
          r.location.travelProgress = 0;

          if (raid.phase === 'invading') {
            triggerTunnelTraps(state, cave, raid, fromId, destId, r);
            if (r.hp <= 0) {
              handleDeadRaiderDrops(state, cave, raid, r);
              continue;
            }
            if (destId !== 'SURFACE') {
              executeRaiderLootOrSmash(state, cave, raid, r, destId);
            }
          }
        }
        continue;
      }

      if (r.location.pathQueue.length === 0) {
        const goal =
          raid.phase === 'retreating'
            ? 'SURFACE'
            : chooseTargetNodeForRaider(state, cave, raid);
        if (goal && goal !== r.location.nodeId) {
          r.location.pathQueue = findShortestPath(cave, r.location.nodeId, goal) ?? [];
        }
      }

      if (r.location.pathQueue.length > 0) {
        r.location.movingToNodeId = r.location.pathQueue.shift()!;
        r.location.travelProgress = 0;
      } else if (raid.phase === 'invading' && r.location.nodeId !== 'SURFACE') {
        executeRaiderLootOrSmash(state, cave, raid, r, r.location.nodeId);
      }
    }

    // Remove newly trap-killed raiders and check retreat completion
    for (const r of raid.raiders) {
      if (r.hp <= 0 && (hasAnyItems(r.cargo) || r.stolenEggIds.length > 0 || (r.stolenEggs?.length ?? 0) > 0)) {
        handleDeadRaiderDrops(state, cave, raid, r);
      }
    }

    // Check active defender clashes (skip combat when raiders have been parleyed off)
    const livingAfterTraps = raid.raiders.filter((r) => r.hp > 0);
    if (livingAfterTraps.length === 0 || raid.parleyed) {
      // Fall straight through to raid end condition
    } else if (state.tick >= raid.nextCombatTick) {
      raid.nextCombatTick = state.tick + RAID_COMBAT_INTERVAL_TICKS;
      const defenders = Object.values(state.critters).filter(
        (c) =>
          c.caveId === cave.id &&
          c.needs.health > 0 &&
          c.role !== 'hatchling' &&
          c.assignment.mode !== 'mission' &&
          (c.jobDuties ? c.jobDuties.defend !== false : true)
      );

      for (const def of defenders) {
        const retreatHp = getCritterRetreatHealthThreshold(def, cave);
        if (def.needs.health <= retreatHp) {
          if (def.activity !== 'fleeing' || def.sleepingChamberId !== null) {
            interruptCritter(state, def, {
              clearSleep: true,
              cancelNotionTransfers: 'both',
              clearRally: true
            });
          } else if (Array.isArray(raid.ralliedCritterIds)) {
            raid.ralliedCritterIds = raid.ralliedCritterIds.filter((id) => id !== def.id);
          }
          def.activity = 'fleeing';
          continue;
        }

        const hasRanged =
          (def.equipment.mainHand && itemHasTag(def.equipment.mainHand, 'ranged')) ||
          (def.equipment.offHand && itemHasTag(def.equipment.offHand, 'ranged'));
        const hasMelee =
          (def.equipment.mainHand && itemHasTag(def.equipment.mainHand, 'weapon') && !itemHasTag(def.equipment.mainHand, 'ranged')) ||
          (def.equipment.offHand && itemHasTag(def.equipment.offHand, 'weapon') && !itemHasTag(def.equipment.offHand, 'ranged'));

        const adjNodes = hasRanged
          ? new Set([def.location.chamberId, ...getNeighborIds(cave, def.location.chamberId)])
          : new Set([def.location.chamberId]);

        const targetRaider = raid.raiders.find(
          (r) => r.hp > 0 && adjNodes.has(r.location.nodeId)
        );
        if (!targetRaider) {
          const isRalliedForActiveRaid =
            raid.phase === 'invading' &&
            Array.isArray(raid.ralliedCritterIds) &&
            raid.ralliedCritterIds.includes(def.id);
          if (def.activity === 'fighting' && !isRalliedForActiveRaid) {
            def.activity = 'idle';
          }
          continue;
        }

        if (def.activity !== 'fighting' || def.sleepingChamberId !== null) {
          interruptCritter(state, def, {
            clearSleep: true,
            cancelNotionTransfers: 'both'
          });
        }
        def.activity = 'fighting';
        const domain = hasRanged ? 'throwing' : hasMelee ? 'smacking' : 'wrassling';
        const skill = getEffectiveDomainSkill(def, domain);
        const bravery = getEffectiveTrait(def, 'bravery', cave);
        const rawAtk = 5 + skill * 0.16 + bravery * 0.45 + (hasMelee ? 5 : hasRanged ? 4 : 0);
        const vulnMult = targetRaider.nettedTicks > 0 ? NET_TRAP_VULNERABILITY_MULT : 1;
        const dmg = Math.max(2, Math.round(rawAtk * vulnMult) - targetRaider.armor);

        targetRaider.hp = Math.max(0, targetRaider.hp - dmg);
        addDomainExperience(def, domain, 0.9);
        pushHitMarker(state, raid, targetRaider.location.nodeId, `-${dmg}`, '#88f09c');

        if (targetRaider.hp <= 0) {
          handleDeadRaiderDrops(state, cave, raid, targetRaider);
          addLog(state, 'good', t('sim.raids.logDefenderKo', { defender: def.name, raider: targetRaider.name }));
        } else if (targetRaider.location.nodeId === def.location.chamberId && targetRaider.stunTicks <= 0) {
          // Melee counter-blow from raider (ranged defenders shooting from 1 hop away avoid counter-hits!)
          const cArmor = getCritterArmor(def);
          const incoming = Math.max(1, targetRaider.attack - cArmor * 2);
          def.needs.health = Math.max(0, def.needs.health - incoming);
          pushHitMarker(state, raid, def.location.chamberId, `-${incoming}`, '#ff6b6b');
          if (def.needs.health <= 0) {
            addLog(state, 'danger', t('sim.raids.logDefenderFell', { defender: def.name, cave: cave.name, raider: targetRaider.name }));
          }
        }
      }
    }

    // 4. Check raid end conditions (all dead or retreated back to 'SURFACE')
    const alive = raid.raiders.filter((r) => r.hp > 0);
    const allEscaped =
      raid.phase === 'retreating' &&
      alive.every((r) => r.location.nodeId === 'SURFACE' && !r.location.movingToNodeId);

    if (alive.length === 0 || allEscaped) {
      finishedIds.push(raid.id);
      if (alive.length === 0) {
        addLog(
          state,
          'good',
          t('sim.raids.logVictory', {
            cave: cave.name,
            label: raid.label,
            defeated: raid.raidersDefeated
          })
        );
        const survivor = Object.values(state.critters).find(
          (c) => c.caveId === cave.id && c.needs.health > 0 && c.role !== 'hatchling'
        );
        if (survivor) {
          recordWitnessedEvent(
            state,
            survivor,
            'smacking',
            'raid_repelled',
            t('sim.raids.witnessRepelled', { label: raid.label, cave: cave.name })
          );
          trySparkNotionFromObservation(state, survivor, 'raid_repelled');
        }
      } else {
        const escapedLoot = alive.reduce((s, r) => s + getRaiderCargoValue(r), 0);
        addLog(
          state,
          'warning',
          t('sim.raids.logWithdrew', {
            label: raid.label,
            spoils: escapedLoot > 0 ? t('sim.raids.withdrewSpoils') : ''
          })
        );
      }
      // Reset defenders back to idle cleanly
      cleanupRaidDefenders(state, cave.id, raid);
      syncCaveStockpiles(cave, state.critters);
    }
  }

  for (const id of finishedIds) {
    delete state.raids[id];
  }
}

export function triggerForcedRaidForDev(
  state: GameState,
  options: SpawnRaidOptions = {}
): { ok: true; raidId: string } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  cave.revealedToOutsiders = true;
  const raid = spawnRaid(state, cave, { ...options, immediate: options.immediate ?? false });
  return { ok: true, raidId: raid.id };
}
