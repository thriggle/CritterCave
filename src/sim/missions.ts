import {
  SURFACE_FORAGE_MAX_DURATION_TICKS,
  SURFACE_FORAGE_SKIP_TICKS,
  SURFACE_FORAGE_STEP_TICKS
} from '../data/constants';
import { getItemCategory, getItemDef, getItemSize, itemHasTag } from '../data/items';
import { ForageChallenge, SURFACE_FORAGE_TABLE } from '../data/missions';
import { NOTION_CATALOG } from '../data/progression';
import { trySparkNotionFromObservation } from './progression';
import {
  ActiveMission,
  ALL_FORAGE_CATEGORIES,
  Cave,
  Critter,
  ForageCategoryTag,
  GameEventChoice,
  GameState
} from '../types/state';
import { addLog, sparkNotionIfMissing } from './factory';
import {
  addInventoryInto,
  addItemCount,
  createEmptyInventory,
  findNearestStorageForItem,
  formatInventorySummary,
  hasAnyItems,
  sumInventoryBulk
} from './resources';
import { nextId, nextInt, nextRandom, pickWeighted } from './rng';
import {
  addDomainExperience,
  getCritterArmor,
  getCritterRetreatHealthThreshold,
  getDerivedStealth,
  getEffectiveCarryBulk,
  getEffectiveDomainSkill,
  getEffectiveTrait,
  hasRecognizableAuthority,
  recordWitnessedEvent
} from './stats';

export function toggleCaveForageCategory(
  state: GameState,
  category: ForageCategoryTag
): void {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return;
  if (cave.forageFilter.includes(category)) {
    const next = cave.forageFilter.filter((c) => c !== category);
    cave.forageFilter = next.length > 0 ? next : [category];
  } else {
    cave.forageFilter = [...cave.forageFilter, category];
  }
}

export function toggleShamanForageAutoPilot(state: GameState): void {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return;
  cave.shamanForageAutoPilot = !cave.shamanForageAutoPilot;
}

export interface DispatchForageOptions {
  filterCategories?: ForageCategoryTag[];
  interactive?: boolean;
}

export function dispatchSurfaceForage(
  state: GameState,
  critterId?: string,
  options?: DispatchForageOptions
): { ok: true; missionId: string } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: 'No active cave.' };

  let candidate = critterId ? state.critters[critterId] : undefined;
  if (!candidate) {
    const adults = Object.values(state.critters).filter(
      (c) =>
        c.caveId === cave.id &&
        c.needs.health > 0 &&
        c.role !== 'hatchling' &&
        c.assignment.mode !== 'mission'
    );
    candidate = adults.find((c) => c.assignment.mode === 'idle') ?? adults[0];
  }

  if (!candidate || candidate.needs.health <= 0 || candidate.role === 'hatchling') {
    return { ok: false, error: 'No available adult critter to send foraging.' };
  }
  if (candidate.assignment.mode === 'mission') {
    return { ok: false, error: `${candidate.name} is already on a foraging foray.` };
  }
  if (candidate.needs.health <= 20) {
    return { ok: false, error: `${candidate.name} is too injured for the surface woods.` };
  }

  // Drop any carried cargo or carried floor egg safely before heading out
  if (hasAnyItems(candidate.cargo)) {
    const ch = cave.chambers[candidate.location.chamberId];
    if (ch) {
      addInventoryInto(ch.floorPile, candidate.cargo);
    }
    candidate.cargo = createEmptyInventory();
  }
  if (candidate.carryingEggId) {
    const egg = state.eggs[candidate.carryingEggId];
    const dropCh =
      cave.chambers[candidate.location.chamberId] ??
      Object.values(cave.chambers).find((c) => c.excavated);
    if (egg && dropCh) {
      egg.chamberId = dropCh.id;
      egg.nestedSlotIndex = null;
    }
    candidate.carryingEggId = null;
  }
  candidate.haulTask = null;
  candidate.sleepingChamberId = null;
  candidate.sleepingSlotIndex = null;

  const filterCategories =
    options?.filterCategories && options.filterCategories.length > 0
      ? [...options.filterCategories]
      : cave.forageFilter.length > 0
        ? [...cave.forageFilter]
        : [...ALL_FORAGE_CATEGORIES];

  const interactive =
    options?.interactive !== undefined
      ? options.interactive
      : candidate.role === 'shaman' &&
        hasRecognizableAuthority(candidate) &&
        !cave.shamanForageAutoPilot;

  const missionId = nextId(state, 'mission');
  const mission: ActiveMission = {
    id: missionId,
    type: 'gather',
    originCaveId: cave.id,
    targetNodeId: 'world_nearby_woods',
    critterIds: [candidate.id],
    filterCategories,
    interactive,
    startTick: state.tick,
    durationTicks: SURFACE_FORAGE_MAX_DURATION_TICKS,
    elapsedTicks: 0,
    nextChallengeTick: SURFACE_FORAGE_STEP_TICKS,
    encountersResolved: 0,
    collectedLoot: createEmptyInventory(),
    pendingChallenge: null,
    resolved: false
  };

  state.missions[missionId] = mission;
  candidate.assignment = {
    mode: 'mission',
    targetId: missionId,
    slotIndex: null
  };

  const filterDesc =
    filterCategories.length >= ALL_FORAGE_CATEGORIES.length
      ? 'all supplies'
      : filterCategories.join(', ');
  addLog(
    state,
    'info',
    `${candidate.name} headed toward the cave mouth to forage (${filterDesc}).`
  );
  return { ok: true, missionId };
}

function getChallengeById(id: string): ForageChallenge | undefined {
  return SURFACE_FORAGE_TABLE.find((c) => c.id === id);
}

function addLootRespectingCarryBulk(
  state: GameState,
  mission: ActiveMission,
  critter: Critter,
  challenge: ForageChallenge
): string[] {
  const maxBulk = getEffectiveCarryBulk(critter);
  let usedBulk = sumInventoryBulk(mission.collectedLoot);
  const gainedParts: string[] = [];

  // Sort items so items matching the mission's category filter are packed first
  const itemEntries = Object.entries(challenge.items).sort(([idA], [idB]) => {
    const matchA = mission.filterCategories.some((cat) => itemHasTag(idA, cat)) ? 1 : 0;
    const matchB = mission.filterCategories.some((cat) => itemHasTag(idB, cat)) ? 1 : 0;
    return matchB - matchA;
  });

  for (const [itemId, range] of itemEntries) {
    if (!range) continue;
    const rolled = nextInt(state, range[0], range[1]);
    if (rolled <= 0) continue;

    const unitSize = getItemSize(itemId);
    const maxFit = Math.floor((maxBulk - usedBulk) / unitSize);
    const take = Math.min(rolled, Math.max(0, maxFit));
    if (take <= 0) continue;

    addItemCount(mission.collectedLoot, itemId, take);
    usedBulk += take * unitSize;
    gainedParts.push(`+${take} ${getItemDef(itemId)?.name ?? itemId}`);
  }

  return gainedParts;
}

function resolveChallengeAttempt(
  state: GameState,
  cave: Cave,
  mission: ActiveMission,
  leader: Critter,
  challenge: ForageChallenge
): void {
  mission.encountersResolved += 1;

  // Use smacking if armed with a melee weapon during a wrassling challenge
  const hasMeleeWeapon =
    (leader.equipment.mainHand && itemHasTag(leader.equipment.mainHand, 'weapon')) ||
    (leader.equipment.offHand && itemHasTag(leader.equipment.offHand, 'weapon'));
  const activeDomain =
    challenge.primaryDomain === 'wrassling' && hasMeleeWeapon
      ? 'smacking'
      : challenge.primaryDomain;

  const domainSkill = getEffectiveDomainSkill(leader, activeDomain);
  const awareness = getEffectiveTrait(leader, 'awareness', cave);
  const bravery = getEffectiveTrait(leader, 'bravery', cave);

  // Success probability scales smoothly with domain XP, awareness, and bravery vs difficulty
  const rawScore = 52 + domainSkill * 0.65 + (awareness + bravery) * 2.2 - challenge.difficulty * 6.5;
  const successChance = Math.max(0.2, Math.min(0.95, rawScore / 100));
  const succeeded = nextRandom(state) <= successChance;

  addDomainExperience(leader, activeDomain, succeeded ? 2.4 : 1.2);
  recordWitnessedEvent(
    state,
    leader,
    activeDomain,
    challenge.witnessTag,
    `${succeeded ? 'Succeeded' : 'Struggled'} at ${challenge.title} in Bramblewood.`
  );

  if (succeeded) {
    const gainedParts = addLootRespectingCarryBulk(state, mission, leader, challenge);
    const lootSummary = gainedParts.length > 0 ? gainedParts.join(', ') : 'hands already full';
    addLog(state, 'good', `${leader.name} ${challenge.successLog} (${lootSummary})`, {
      title: `Foraging Encounter: ${challenge.title}`,
      detail: `Prompt: ${challenge.clearSummary}\nTested: ${activeDomain} (Difficulty ${challenge.difficulty})\nOutcome: ${leader.name} ${challenge.successLog}\nLoot: ${lootSummary}`,
      focusEntity: { type: 'critter', id: leader.id, label: leader.name }
    });

    if (challenge.sparksNotionId) {
      if (sparkNotionIfMissing(state, challenge.sparksNotionId, leader.id, 'observation')) {
        const notionDef = NOTION_CATALOG[challenge.sparksNotionId];
        addLog(
          state,
          'discovery',
          `Notion Sparked! Foraging inspired ${leader.name} with "${notionDef?.name ?? challenge.sparksNotionId}" — ponder it in a Shaman's Workshop!`,
          {
            title: `Notion Sparked: ${notionDef?.name ?? challenge.sparksNotionId}`,
            detail: notionDef?.description ?? 'Sparked during a surface foraging encounter.',
            focusEntity: { type: 'critter', id: leader.id, label: leader.name },
            openModal: 'mind'
          }
        );
      }
    } else {
      trySparkNotionFromObservation(state, leader, challenge.witnessTag);
    }
  } else {
    let damage = 0;
    if (challenge.failHealthDelta[0] < 0 || challenge.failHealthDelta[1] < 0) {
      const rolledDelta = nextInt(state, challenge.failHealthDelta[0], challenge.failHealthDelta[1]);
      const armor = getCritterArmor(leader);
      damage = Math.max(0, Math.abs(rolledDelta) - armor * 2);
      if (damage > 0) {
        leader.needs.health = Math.max(8, leader.needs.health - damage);
      }
    }

    addLog(
      state,
      damage > 0 ? 'warning' : 'info',
      `${leader.name} ${challenge.failureLog}${damage > 0 ? ` (-${damage} HP)` : ''}`,
      {
        title: `Foraging Encounter: ${challenge.title}`,
        detail: `Prompt: ${challenge.clearSummary}\nTested: ${activeDomain} (Difficulty ${challenge.difficulty})\nOutcome: ${leader.name} ${challenge.failureLog}${damage > 0 ? ` (Took ${damage} damage)` : ''}`,
        focusEntity: { type: 'critter', id: leader.id, label: leader.name }
      }
    );

    if (challenge.sparksNotionId && damage > 0) {
      if (sparkNotionIfMissing(state, challenge.sparksNotionId, leader.id, 'observation')) {
        const notionDef = NOTION_CATALOG[challenge.sparksNotionId];
        addLog(
          state,
          'discovery',
          `Notion Sparked! A close brush inspired ${leader.name} with "${notionDef?.name ?? challenge.sparksNotionId}"!`,
          {
            title: `Notion Sparked: ${notionDef?.name ?? challenge.sparksNotionId}`,
            detail: notionDef?.description ?? 'Sparked after a hazardous surface encounter.',
            focusEntity: { type: 'critter', id: leader.id, label: leader.name },
            openModal: 'mind'
          }
        );
      }
    } else {
      trySparkNotionFromObservation(state, leader, challenge.witnessTag);
    }
  }
}

function completeForageMission(
  state: GameState,
  cave: Cave | undefined,
  mission: ActiveMission,
  activeCritters: Critter[],
  reason: 'full' | 'retreat' | 'time' | 'player'
): void {
  mission.resolved = true;
  mission.pendingChallenge = null;

  const leader = activeCritters[0];
  const entryConn =
    cave &&
    Object.values(cave.connections).find(
      (conn) => conn.fromId === 'SURFACE' || conn.toId === 'SURFACE'
    );
  const entryChamberId = entryConn
    ? entryConn.fromId === 'SURFACE'
      ? entryConn.toId
      : entryConn.fromId
    : Object.keys(cave?.chambers ?? {})[0];
  const dropChamber = cave?.chambers[entryChamberId];

  // Track daily food produced for HUD food ledger
  if (cave) {
    for (const [itemId, amt] of Object.entries(mission.collectedLoot)) {
      if (amt > 0 && getItemCategory(itemId) === 'food') {
        cave.foodLedger.producedToday += amt;
      }
    }
  }

  for (const c of activeCritters) {
    c.location = {
      chamberId: 'SURFACE',
      movingToChamberId: null,
      pathQueue: [],
      travelProgress: 0
    };
    c.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
    c.activity = 'idle';
  }

  // Physically carry the entire mixed-item load in `leader.cargo` into nearest storage!
  if (cave && hasAnyItems(mission.collectedLoot) && dropChamber) {
    const primaryItemId = Object.keys(mission.collectedLoot)[0];
    const dest = findNearestStorageForItem(cave, 'SURFACE', primaryItemId);
    if (dest) {
      leader.cargo = { ...mission.collectedLoot };
      leader.haulTask = {
        kind: 'store_loose',
        sourceChamberId: dropChamber.id,
        sourceSlotIndex: null,
        destChamberId: dest.chamberId,
        destSlotIndex: dest.slotIndex,
        items: { ...mission.collectedLoot },
        pickedUp: true
      };
    } else {
      addInventoryInto(dropChamber.floorPile, mission.collectedLoot);
    }
  }

  const lootText = hasAnyItems(mission.collectedLoot)
    ? formatInventorySummary(mission.collectedLoot)
    : 'empty-handed';
  const reasonLabel =
    reason === 'full'
      ? 'with full arms'
      : reason === 'retreat'
        ? 'nursing wounds'
        : reason === 'player'
          ? 'as ordered'
          : 'as dusk gathered';

  addLog(
    state,
    reason === 'retreat' ? 'warning' : 'info',
    `${leader.name} returned from Bramblewood ${reasonLabel} (${lootText}).`,
    {
      title: `Foraging Expedition Returned`,
      detail: `Forager: ${leader.name} • Encounters resolved: ${mission.encountersResolved}\nLoot carried home: ${lootText}`,
      focusEntity: { type: 'surface', id: 'SURFACE', label: 'Cave Mouth' }
    }
  );

  // Clear any dangling event modal tied to this mission
  state.pendingEvents = state.pendingEvents.filter((ev) => ev.missionId !== mission.id);
  delete state.missions[mission.id];
}

export function resolveMissionChoice(
  state: GameState,
  missionId: string,
  choiceId: string
): void {
  state.pendingEvents = state.pendingEvents.filter((ev) => ev.missionId !== missionId);

  const mission = state.missions[missionId];
  if (!mission || mission.resolved || !mission.pendingChallenge) return;

  const cave = state.caves[mission.originCaveId];
  const activeCritters = mission.critterIds
    .map((id) => state.critters[id])
    .filter((c): c is Critter => Boolean(c && c.needs.health > 0));
  if (!cave || activeCritters.length === 0) {
    delete state.missions[missionId];
    return;
  }

  const leader = activeCritters[0];
  const challenge = getChallengeById(mission.pendingChallenge.challengeId);
  mission.pendingChallenge = null;
  addDomainExperience(leader, 'social', 1.2);

  if (choiceId === 'return') {
    completeForageMission(state, cave, mission, activeCritters, 'player');
    return;
  }

  if (choiceId === 'skip') {
    addDomainExperience(leader, 'sneaking', 1.0);
    mission.nextChallengeTick = mission.elapsedTicks + SURFACE_FORAGE_SKIP_TICKS;
    addLog(
      state,
      'info',
      `${leader.name} slipped past ${challenge?.title ?? 'a woods hazard'} and kept searching.`
    );
    return;
  }

  if (challenge) {
    resolveChallengeAttempt(state, cave, mission, leader, challenge);
  }
  mission.nextChallengeTick = mission.elapsedTicks + SURFACE_FORAGE_STEP_TICKS;

  // Check if foray should immediately conclude after resolving the challenge
  const usedBulk = sumInventoryBulk(mission.collectedLoot);
  if (usedBulk >= getEffectiveCarryBulk(leader)) {
    completeForageMission(state, cave, mission, activeCritters, 'full');
  } else if (leader.needs.health <= getCritterRetreatHealthThreshold(leader, cave)) {
    completeForageMission(state, cave, mission, activeCritters, 'retreat');
  }
}

export function stepActiveMissions(state: GameState): void {
  for (const mission of Object.values(state.missions)) {
    if (mission.resolved) continue;

    const activeCritters = mission.critterIds
      .map((id) => state.critters[id])
      .filter((c): c is Critter => Boolean(c && c.needs.health > 0));

    if (activeCritters.length === 0) {
      mission.resolved = true;
      state.pendingEvents = state.pendingEvents.filter((ev) => ev.missionId !== mission.id);
      delete state.missions[mission.id];
      continue;
    }

    const allExited = activeCritters.every((c) => c.activity === 'on_mission');
    if (!allExited) {
      mission.startTick = state.tick;
      continue;
    }

    // Waiting for player decision on an interactive Shaman challenge
    if (mission.pendingChallenge) {
      continue;
    }

    const cave = state.caves[mission.originCaveId];
    const leader = activeCritters[0];
    if (!cave) {
      completeForageMission(state, undefined, mission, activeCritters, 'time');
      continue;
    }

    mission.elapsedTicks += 1;

    const maxBulk = getEffectiveCarryBulk(leader);
    const usedBulk = sumInventoryBulk(mission.collectedLoot);
    if (usedBulk >= maxBulk) {
      completeForageMission(state, cave, mission, activeCritters, 'full');
      continue;
    }

    const retreatHp = getCritterRetreatHealthThreshold(leader, cave);
    if (leader.needs.health <= retreatHp && !mission.interactive) {
      completeForageMission(state, cave, mission, activeCritters, 'retreat');
      continue;
    }

    if (mission.elapsedTicks >= mission.durationTicks) {
      completeForageMission(state, cave, mission, activeCritters, 'time');
      continue;
    }

    if (mission.elapsedTicks < mission.nextChallengeTick) {
      continue;
    }

    // Trigger next encounter from SURFACE_FORAGE_TABLE
    if (SURFACE_FORAGE_TABLE.length === 0) {
      completeForageMission(state, cave, mission, activeCritters, 'time');
      continue;
    }

    const challenge = pickWeighted(state, SURFACE_FORAGE_TABLE);
    const awareness = getEffectiveTrait(leader, 'awareness', cave);
    const stealth = getDerivedStealth(leader, cave);
    const bravery = getEffectiveTrait(leader, 'bravery', cave);
    const rationality = getEffectiveTrait(leader, 'rationality', cave);

    const spottedClearly = awareness + nextInt(state, 0, 3) >= challenge.awarenessDifficulty;
    const stayedHidden = stealth + nextInt(state, 0, 3) >= challenge.stealthDifficulty;
    const unavoidable =
      challenge.unavoidableByDefault || (challenge.riskLevel === 'high' && !stayedHidden);

    if (stayedHidden) {
      addDomainExperience(leader, 'sneaking', 0.8);
    }

    // Interactive Shaman choice modal!
    if (mission.interactive) {
      mission.pendingChallenge = {
        challengeId: challenge.id,
        spottedClearly,
        stayedHidden,
        unavoidable
      };

      const rewardHint = spottedClearly
        ? `Rewards: ${challenge.categories.join(', ')} • Risk: ${challenge.riskLevel.toUpperCase()}`
        : `Unclear rewards (low Awareness) • Approach with caution`;

      const choices: GameEventChoice[] = [
        {
          id: 'engage',
          label: unavoidable
            ? `⚔ Confront ${challenge.title} (Ambush!)`
            : `🌿 Attempt ${challenge.title}`,
          description: `Test ${challenge.primaryDomain}`
        }
      ];

      if (!unavoidable) {
        choices.push({
          id: 'skip',
          label: '🐾 Slip Past & Keep Searching',
          description: 'Avoid this spot and look for better foraging.'
        });
        if (hasAnyItems(mission.collectedLoot)) {
          choices.push({
            id: 'return',
            label: `⛰ Head Home (${formatInventorySummary(mission.collectedLoot, 2)})`,
            description: 'Return to the cave safely with your current haul.'
          });
        }
      }

      state.pendingEvents.push({
        id: nextId(state, 'event'),
        tick: state.tick,
        title: `Foraging Encounter: ${spottedClearly ? challenge.title : 'Rustling in the Woods'}`,
        body: `${leader.name} (${Math.floor(leader.needs.health)} HP • Bulk ${usedBulk}/${maxBulk}): ${
          spottedClearly ? challenge.clearSummary : challenge.vagueSummary
        } [${rewardHint}]`,
        tone: unavoidable ? 'warning' : 'info',
        missionId: mission.id,
        choices
      });
      continue;
    }

    // Autonomous critter decision logic
    const matchesFilter = challenge.categories.some((cat) =>
      mission.filterCategories.includes(cat)
    );

    if (!unavoidable && spottedClearly && !matchesFilter) {
      // Observant critter skips obviously irrelevant off-filter challenge!
      mission.nextChallengeTick = mission.elapsedTicks + SURFACE_FORAGE_SKIP_TICKS;
      continue;
    }

    if (!unavoidable && challenge.riskLevel === 'high') {
      // Bravery tempered by rationality governs autonomous willingness to tackle risky fights
      const recklessDrive = bravery - rationality * 0.4;
      const healthyEnough = leader.needs.health > retreatHp + 20;
      const willingToFight = (bravery >= 6 && healthyEnough) || recklessDrive >= 5;
      if (!willingToFight) {
        addDomainExperience(leader, 'sneaking', 0.8);
        mission.nextChallengeTick = mission.elapsedTicks + SURFACE_FORAGE_SKIP_TICKS;
        continue;
      }
    }

    resolveChallengeAttempt(state, cave, mission, leader, challenge);
    mission.nextChallengeTick = mission.elapsedTicks + SURFACE_FORAGE_STEP_TICKS;
  }
}
