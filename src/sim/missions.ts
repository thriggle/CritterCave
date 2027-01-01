import {
  ENERGY_SLEEP_THRESHOLD,
  MISSION_MAX_DURATION_TICKS,
  MISSION_MAX_SQUAD_SIZE,
  MISSION_SKIP_TICKS,
  MISSION_STEP_TICKS,
  SURFACE_FORAGE_MAX_DURATION_TICKS,
  SURFACE_FORAGE_SKIP_TICKS,
  SURFACE_FORAGE_STEP_TICKS
} from '../data/constants';
import { getItemCategory, getItemDef, getItemSize, itemHasTag } from '../data/items';
import { ForageChallenge, getMissionTable } from '../data/missions';
import { NOTION_CATALOG } from '../data/progression';
import { t } from '../data/strings';
import {
  ActiveMission,
  ALL_FORAGE_CATEGORIES,
  Cave,
  CognitiveDomain,
  Critter,
  ForageCategoryTag,
  GameEventChoice,
  GameState,
  MissionType
} from '../types/state';
import { addLog, sparkNotionIfMissing } from './factory';
import { interruptCritter } from './invariants';
import { trySparkNotionFromObservation } from './progression';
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

export interface MissionTypeMeta {
  type: MissionType;
  icon: string;
  label: string;
  description: string;
  requiredFact: string | null;
  extraRequiredFacts?: string[];
  maxSquadSize: number;
  defaultTargetNodeId: string;
  allowedNodeTypes: Array<'forest' | 'river' | 'village' | 'castle' | 'ruins' | 'outpost_site'>;
  requiresDiscoveredTarget: boolean;
  revealsCaveOnSuccess: boolean;
  revealsCaveOnFail: boolean;
  hostilityOnSuccess: number;
  hostilityOnFail: number;
  visibilityOnSuccess: number;
  reputationOnSuccess: number;
}

export const ALL_MISSION_TYPES: MissionType[] = [
  'gather',
  'fish',
  'hunt',
  'scout',
  'capture',
  'thieve',
  'raid',
  'extort'
];

export const MISSION_TYPE_META: Record<MissionType, MissionTypeMeta> = {
  gather: {
    type: 'gather',
    icon: '🌿',
    get label() {
      return t('sim.missions.meta.gather.label');
    },
    get description() {
      return t('sim.missions.meta.gather.desc');
    },
    requiredFact: 'foraging',
    maxSquadSize: 1,
    defaultTargetNodeId: 'world_nearby_woods',
    allowedNodeTypes: ['forest', 'river', 'ruins'],
    requiresDiscoveredTarget: true,
    revealsCaveOnSuccess: false,
    revealsCaveOnFail: false,
    hostilityOnSuccess: 0,
    hostilityOnFail: 0,
    visibilityOnSuccess: 0,
    reputationOnSuccess: 0
  },
  fish: {
    type: 'fish',
    icon: '🐟',
    get label() {
      return t('sim.missions.meta.fish.label');
    },
    get description() {
      return t('sim.missions.meta.fish.desc');
    },
    requiredFact: 'fishing',
    maxSquadSize: MISSION_MAX_SQUAD_SIZE,
    defaultTargetNodeId: 'world_creek',
    allowedNodeTypes: ['river', 'forest'],
    requiresDiscoveredTarget: false,
    revealsCaveOnSuccess: false,
    revealsCaveOnFail: false,
    hostilityOnSuccess: 0,
    hostilityOnFail: 0,
    visibilityOnSuccess: 0,
    reputationOnSuccess: 0
  },
  hunt: {
    type: 'hunt',
    icon: '🏹',
    get label() {
      return t('sim.missions.meta.hunt.label');
    },
    get description() {
      return t('sim.missions.meta.hunt.desc');
    },
    requiredFact: 'hunting',
    maxSquadSize: MISSION_MAX_SQUAD_SIZE,
    defaultTargetNodeId: 'world_nearby_woods',
    allowedNodeTypes: ['forest', 'ruins'],
    requiresDiscoveredTarget: true,
    revealsCaveOnSuccess: false,
    revealsCaveOnFail: true,
    hostilityOnSuccess: 1,
    hostilityOnFail: 3,
    visibilityOnSuccess: 1,
    reputationOnSuccess: 0
  },
  scout: {
    type: 'scout',
    icon: '👁',
    get label() {
      return t('sim.missions.meta.scout.label');
    },
    get description() {
      return t('sim.missions.meta.scout.desc');
    },
    requiredFact: 'scouting',
    maxSquadSize: MISSION_MAX_SQUAD_SIZE,
    defaultTargetNodeId: 'world_creek',
    allowedNodeTypes: ['forest', 'river', 'village', 'castle', 'ruins', 'outpost_site'],
    requiresDiscoveredTarget: false,
    revealsCaveOnSuccess: false,
    revealsCaveOnFail: true,
    hostilityOnSuccess: 0,
    hostilityOnFail: 6,
    visibilityOnSuccess: 0,
    reputationOnSuccess: 0
  },
  capture: {
    type: 'capture',
    icon: '🪤',
    get label() {
      return t('sim.missions.meta.capture.label');
    },
    get description() {
      return t('sim.missions.meta.capture.desc');
    },
    requiredFact: 'capture',
    maxSquadSize: MISSION_MAX_SQUAD_SIZE,
    defaultTargetNodeId: 'world_nearby_woods',
    allowedNodeTypes: ['forest', 'river'],
    requiresDiscoveredTarget: true,
    revealsCaveOnSuccess: false,
    revealsCaveOnFail: false,
    hostilityOnSuccess: 0,
    hostilityOnFail: 2,
    visibilityOnSuccess: 1,
    reputationOnSuccess: 1
  },
  thieve: {
    type: 'thieve',
    icon: '🐾',
    get label() {
      return t('sim.missions.meta.thieve.label');
    },
    get description() {
      return t('sim.missions.meta.thieve.desc');
    },
    requiredFact: 'thieving',
    maxSquadSize: MISSION_MAX_SQUAD_SIZE,
    defaultTargetNodeId: 'world_burned_ruins',
    allowedNodeTypes: ['ruins', 'village', 'castle'],
    requiresDiscoveredTarget: true,
    revealsCaveOnSuccess: false,
    revealsCaveOnFail: true,
    hostilityOnSuccess: 4,
    hostilityOnFail: 12,
    visibilityOnSuccess: 2,
    reputationOnSuccess: 2
  },
  raid: {
    type: 'raid',
    icon: '⚔',
    get label() {
      return t('sim.missions.meta.raid.label');
    },
    get description() {
      return t('sim.missions.meta.raid.desc');
    },
    requiredFact: 'raiding',
    maxSquadSize: MISSION_MAX_SQUAD_SIZE,
    defaultTargetNodeId: 'world_burned_ruins',
    allowedNodeTypes: ['ruins', 'village', 'castle'],
    requiresDiscoveredTarget: true,
    revealsCaveOnSuccess: true,
    revealsCaveOnFail: true,
    hostilityOnSuccess: 18,
    hostilityOnFail: 14,
    visibilityOnSuccess: 12,
    reputationOnSuccess: 8
  },
  extort: {
    type: 'extort',
    icon: '💬',
    get label() {
      return t('sim.missions.meta.extort.label');
    },
    get description() {
      return t('sim.missions.meta.extort.desc');
    },
    requiredFact: 'extortion',
    extraRequiredFacts: ['crude_language'],
    maxSquadSize: MISSION_MAX_SQUAD_SIZE,
    defaultTargetNodeId: 'world_human_hamlet',
    allowedNodeTypes: ['village', 'castle'],
    requiresDiscoveredTarget: true,
    revealsCaveOnSuccess: true,
    revealsCaveOnFail: true,
    hostilityOnSuccess: 12,
    hostilityOnFail: 16,
    visibilityOnSuccess: 6,
    reputationOnSuccess: 6
  }
};

export function isMissionTypeUnlocked(
  state: GameState,
  missionType: MissionType
): { unlocked: true } | { unlocked: false; missingFacts: string[] } {
  const meta = MISSION_TYPE_META[missionType];
  const reqs = [
    ...(meta.requiredFact ? [meta.requiredFact] : []),
    ...(meta.extraRequiredFacts ?? [])
  ];
  const missing = reqs.filter((f) => !state.progression.facts.includes(f));
  if (missing.length > 0) {
    return { unlocked: false, missingFacts: missing };
  }
  return { unlocked: true };
}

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

export interface DispatchRegionalMissionOptions {
  type: MissionType;
  targetNodeId?: string;
  critterIds?: string[];
  filterCategories?: ForageCategoryTag[];
  interactive?: boolean;
}

function getSquadCarryBulk(squad: Critter[]): number {
  return squad.reduce((sum, c) => sum + getEffectiveCarryBulk(c), 0);
}

function getSquadLeader(squad: Critter[]): Critter {
  return squad.find((c) => c.role === 'shaman') ?? squad[0];
}

function getSquadRetreatHp(squad: Critter[], cave?: Cave | null): number {
  return Math.max(...squad.map((c) => getCritterRetreatHealthThreshold(c, cave)));
}

function prepareCritterForDeparture(cave: Cave, state: GameState, c: Critter): void {
  void cave;
  interruptCritter(state, c, {
    dropCargo: true,
    clearHaulTask: true,
    clearSleep: true,
    cancelNotionTransfers: 'both',
    clearRally: true,
    resetActivity: true
  });
}

export function dispatchRegionalMission(
  state: GameState,
  options: DispatchRegionalMissionOptions
): { ok: true; missionId: string } | { ok: false; error: string } {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };

  const meta = MISSION_TYPE_META[options.type];
  const unlock = isMissionTypeUnlocked(state, options.type);
  if (!unlock.unlocked) {
    return {
      ok: false,
      error: t('sim.missions.errorLocked', { label: meta.label, facts: unlock.missingFacts.join(', ') })
    };
  }

  // Pick valid target node
  let targetNodeId = options.targetNodeId ?? meta.defaultTargetNodeId;
  let targetNode = state.world.nodes[targetNodeId];
  if (!targetNode || !meta.allowedNodeTypes.includes(targetNode.type as MissionTypeMeta['allowedNodeTypes'][number])) {
    const matching = Object.values(state.world.nodes).find(
      (n) =>
        meta.allowedNodeTypes.includes(n.type as MissionTypeMeta['allowedNodeTypes'][number]) &&
        (!meta.requiresDiscoveredTarget || n.discovered)
    );
    if (!matching) {
      return {
        ok: false,
        error: t('sim.missions.errorNoTarget', { label: meta.label.toLowerCase() })
      };
    }
    targetNode = matching;
    targetNodeId = matching.id;
  }
  if (meta.requiresDiscoveredTarget && !targetNode.discovered) {
    return {
      ok: false,
      error: t('sim.missions.errorUnscouted', { name: targetNode.name })
    };
  }

  // Pick squad (1..maxSquadSize)
  const adults = Object.values(state.critters).filter(
    (c) =>
      c.caveId === cave.id &&
      c.needs.health > 20 &&
      c.needs.energy >= ENERGY_SLEEP_THRESHOLD &&
      c.role !== 'hatchling' &&
      c.assignment.mode !== 'mission'
  );

  let squad: Critter[] = [];
  if (options.critterIds && options.critterIds.length > 0) {
    const uniqueIds = Array.from(new Set(options.critterIds)).slice(0, meta.maxSquadSize);
    for (const cid of uniqueIds) {
      const c = state.critters[cid];
      if (!c || c.caveId !== cave.id || c.needs.health <= 0 || c.role === 'hatchling') {
        return { ok: false, error: t('sim.missions.errorCritterUnavailable') };
      }
      if (c.assignment.mode === 'mission') {
        return { ok: false, error: t('sim.missions.errorAlreadyOut', { name: c.name }) };
      }
      if (c.needs.health <= 20) {
        return { ok: false, error: t('sim.missions.errorTooInjured', { name: c.name }) };
      }
      if (c.needs.energy < ENERGY_SLEEP_THRESHOLD) {
        return { ok: false, error: t('sim.missions.errorTooTired', { name: c.name }) };
      }
      squad.push(c);
    }
  } else {
    const candidate = adults.find((c) => c.assignment.mode === 'idle') ?? adults[0];
    if (candidate) squad = [candidate];
  }

  if (squad.length === 0) {
    return { ok: false, error: t('sim.missions.errorNoAdult') };
  }

  for (const c of squad) {
    prepareCritterForDeparture(cave, state, c);
  }

  const filterCategories =
    options.filterCategories && options.filterCategories.length > 0
      ? [...options.filterCategories]
      : cave.forageFilter.length > 0
        ? [...cave.forageFilter]
        : [...ALL_FORAGE_CATEGORIES];

  const leader = getSquadLeader(squad);
  const interactive =
    options.interactive !== undefined
      ? options.interactive
      : squad.some((c) => c.role === 'shaman' && hasRecognizableAuthority(c)) &&
        !cave.shamanForageAutoPilot;

  const isGather = options.type === 'gather';
  const missionId = nextId(state, 'mission');
  const mission: ActiveMission = {
    id: missionId,
    type: options.type,
    originCaveId: cave.id,
    targetNodeId,
    critterIds: squad.map((c) => c.id),
    filterCategories,
    interactive,
    startTick: state.tick,
    durationTicks: isGather ? SURFACE_FORAGE_MAX_DURATION_TICKS : MISSION_MAX_DURATION_TICKS,
    elapsedTicks: 0,
    nextChallengeTick: isGather ? SURFACE_FORAGE_STEP_TICKS : MISSION_STEP_TICKS,
    encountersResolved: 0,
    collectedLoot: createEmptyInventory(),
    pendingChallenge: null,
    resolved: false
  };

  state.missions[missionId] = mission;
  for (const c of squad) {
    c.assignment = {
      mode: 'mission',
      targetId: missionId,
      slotIndex: null,
      pinned: true
    };
  }

  const names = squad.map((c) => c.name).join(', ');
  const filterDesc =
    isGather && filterCategories.length < ALL_FORAGE_CATEGORIES.length
      ? ` (${filterCategories.join(', ')})`
      : '';
  addLog(
    state,
    'info',
    t('sim.missions.logDeparted', {
      icon: meta.icon,
      names,
      target: targetNode.name,
      label: meta.label,
      filter: filterDesc
    }),
    {
      title: t('sim.missions.departedTitle', { label: meta.label }),
      detail: t('sim.missions.departedDetail', {
        names,
        target: targetNode.name,
        leader: leader.name
      }),
      focusEntity: { type: 'surface', id: 'SURFACE', label: t('common.caveMouth') }
    }
  );
  return { ok: true, missionId };
}

export function dispatchSurfaceForage(
  state: GameState,
  critterId?: string,
  options?: DispatchForageOptions
): { ok: true; missionId: string } | { ok: false; error: string } {
  return dispatchRegionalMission(state, {
    type: 'gather',
    targetNodeId: 'world_nearby_woods',
    critterIds: critterId ? [critterId] : undefined,
    filterCategories: options?.filterCategories,
    interactive: options?.interactive
  });
}

function getChallengeById(missionType: MissionType, id: string): ForageChallenge | undefined {
  return getMissionTable(missionType).find((c) => c.id === id);
}

function addLootRespectingCarryBulk(
  state: GameState,
  mission: ActiveMission,
  squad: Critter[],
  challenge: ForageChallenge
): string[] {
  const maxBulk = getSquadCarryBulk(squad);
  let usedBulk = sumInventoryBulk(mission.collectedLoot);
  const gainedParts: string[] = [];

  const itemEntries = Object.entries(challenge.items).sort(([idA], [idB]) => {
    const matchA = mission.filterCategories.some((cat) => itemHasTag(idA, cat)) ? 1 : 0;
    const matchB = mission.filterCategories.some((cat) => itemHasTag(idB, cat)) ? 1 : 0;
    return matchB - matchA;
  });

  // Slight yield bonus when sending larger non-gather squads (up to +30% at 3 critters)
  const squadYieldMult = squad.length > 1 ? 1 + (squad.length - 1) * 0.15 : 1;

  for (const [itemId, range] of itemEntries) {
    if (!range) continue;
    const baseRoll = nextInt(state, range[0], range[1]);
    const rolled = Math.max(0, Math.round(baseRoll * squadYieldMult));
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

export interface MissionOutcomeSparkedNotion {
  id: string;
  name: string;
  description: string;
}

export interface MissionOutcomeSquadHp {
  name: string;
  hp: number;
  damage: number;
}

export interface MissionChoiceOutcome {
  kind: 'attempt' | 'return';
  missionId: string;
  missionType: MissionType;
  missionIcon: string;
  missionLabel: string;
  targetName: string;
  leaderName: string;
  squadNames: string;
  challengeTitle?: string;
  succeeded?: boolean;
  narrative: string;
  domain?: CognitiveDomain;
  difficulty?: number;
  successChancePct?: number;
  gainedLootParts: string[];
  handsFull: boolean;
  totalLootSummary: string;
  usedBulk: number;
  maxBulk: number;
  damageTaken: number;
  squadHp: MissionOutcomeSquadHp[];
  discoveredNodeName: string | null;
  hostilityDelta: number;
  reputationDelta: number;
  visibilityDelta: number;
  caveNewlyRevealed: boolean;
  sparkedNotion: MissionOutcomeSparkedNotion | null;
  endedReason: 'full' | 'retreat' | 'player' | null;
  encountersResolved: number;
  canReturnNow: boolean;
}

interface AttemptOutcomeDetails {
  challengeTitle: string;
  succeeded: boolean;
  narrative: string;
  domain: CognitiveDomain;
  difficulty: number;
  successChancePct: number;
  gainedLootParts: string[];
  handsFull: boolean;
  damageTaken: number;
  damageByCritter: Record<string, number>;
  discoveredNodeName: string | null;
  hostilityDelta: number;
  reputationDelta: number;
  visibilityDelta: number;
  caveNewlyRevealed: boolean;
  sparkedNotion: MissionOutcomeSparkedNotion | null;
}

function buildSparkedNotionOutcome(
  defId: string,
  fallbackDetailKey: 'sim.missions.sparkedDefaultDetail' | 'sim.missions.sparkedDangerDefaultDetail'
): MissionOutcomeSparkedNotion {
  const notionDef = NOTION_CATALOG[defId];
  return {
    id: defId,
    name: notionDef?.name ?? defId,
    description: notionDef?.description ?? t(fallbackDetailKey)
  };
}

function resolveChallengeAttempt(
  state: GameState,
  cave: Cave,
  mission: ActiveMission,
  squad: Critter[],
  challenge: ForageChallenge
): AttemptOutcomeDetails {
  mission.encountersResolved += 1;
  const leader = getSquadLeader(squad);
  const meta = MISSION_TYPE_META[mission.type];
  const targetNode = state.world.nodes[mission.targetNodeId];

  const hasMeleeWeapon = squad.some(
    (c) =>
      (c.equipment.mainHand && itemHasTag(c.equipment.mainHand, 'weapon') && !itemHasTag(c.equipment.mainHand, 'ranged')) ||
      (c.equipment.offHand && itemHasTag(c.equipment.offHand, 'weapon') && !itemHasTag(c.equipment.offHand, 'ranged'))
  );
  const hasRangedWeapon = squad.some(
    (c) =>
      (c.equipment.mainHand && itemHasTag(c.equipment.mainHand, 'ranged')) ||
      (c.equipment.offHand && itemHasTag(c.equipment.offHand, 'ranged'))
  );

  let activeDomain = challenge.primaryDomain;
  if (activeDomain === 'wrassling' && hasMeleeWeapon) {
    activeDomain = 'smacking';
  } else if (mission.type === 'hunt' && hasRangedWeapon && activeDomain === 'smacking') {
    activeDomain = 'throwing';
  }

  // Squad scoring: strongest member skill + 18% assist from each companion
  const skills = squad
    .map((c) => getEffectiveDomainSkill(c, activeDomain))
    .sort((a, b) => b - a);
  const combinedSkill =
    (skills[0] ?? 0) + skills.slice(1).reduce((s, val) => s + val * 0.18, 0);

  const awareness = Math.max(...squad.map((c) => getEffectiveTrait(c, 'awareness', cave)));
  const bravery = Math.max(...squad.map((c) => getEffectiveTrait(c, 'bravery', cave)));
  const squadPowerBonus = (squad.length - 1) * (mission.type === 'thieve' || mission.type === 'scout' ? 3 : 6);
  const repBonus = mission.type === 'extort' ? Math.min(18, cave.metrics.reputation * 0.45) : 0;

  const rawScore =
    52 +
    combinedSkill * 0.65 +
    (awareness + bravery) * 2.2 +
    squadPowerBonus +
    repBonus -
    challenge.difficulty * 6.5;
  const successChance = Math.max(0.2, Math.min(0.95, rawScore / 100));
  const successChancePct = Math.round(successChance * 100);
  const succeeded = nextRandom(state) <= successChance;

  for (const c of squad) {
    addDomainExperience(c, activeDomain, succeeded ? 2.4 : 1.2);
    recordWitnessedEvent(
      state,
      c,
      activeDomain,
      challenge.witnessTag,
      t('sim.missions.witnessAttempt', {
        outcome: succeeded ? t('sim.missions.outcomeSucceeded') : t('sim.missions.outcomeStruggled'),
        title: challenge.title,
        label: meta.label
      })
    );
  }

  const names = squad.map((c) => c.name).join(', ');
  const placeName = targetNode?.name ?? t('sim.missions.fallbackPlace');
  const beforeHostility = targetNode?.hostility ?? 0;
  const beforeReputation = cave.metrics.reputation;
  const beforeVisibility = cave.metrics.visibility;
  const wasRevealed = Boolean(cave.revealedToOutsiders);
  let discoveredNodeName: string | null = null;
  let gainedParts: string[] = [];
  let handsFull = false;
  let totalDamage = 0;
  const damageByCritter: Record<string, number> = {};
  let sparkedNotion: MissionOutcomeSparkedNotion | null = null;

  if (succeeded) {
    const extraParts: string[] = [];

    // Scout reveals fog-of-war world landmarks!
    if (mission.type === 'scout') {
      const preferredUndiscovered = targetNode && !targetNode.discovered ? targetNode : undefined;
      const nextUndiscovered =
        preferredUndiscovered ??
        Object.values(state.world.nodes).find((n) => !n.discovered);
      if (nextUndiscovered) {
        nextUndiscovered.discovered = true;
        discoveredNodeName = nextUndiscovered.name;
        extraParts.push(t('sim.missions.discoveredNode', { name: nextUndiscovered.name }));
      }
    }

    // Apply regional consequence metrics on success
    if (meta.revealsCaveOnSuccess) cave.revealedToOutsiders = true;
    if (targetNode && meta.hostilityOnSuccess > 0) {
      targetNode.hostility = Math.min(100, targetNode.hostility + meta.hostilityOnSuccess);
      if (mission.type === 'raid') targetNode.lastRaidedDay = state.day;
      if (mission.type === 'extort') targetNode.extortedUntilDay = state.day + 3;
    }
    if (meta.reputationOnSuccess > 0) {
      cave.metrics.reputation = Math.min(100, cave.metrics.reputation + meta.reputationOnSuccess);
    }
    if (meta.visibilityOnSuccess > 0) {
      cave.metrics.visibility = Math.min(100, cave.metrics.visibility + meta.visibilityOnSuccess);
    }

    gainedParts = addLootRespectingCarryBulk(state, mission, squad, challenge);
    handsFull = gainedParts.length === 0 && Object.keys(challenge.items).length > 0;
    const lootSummary = [...extraParts, ...gainedParts].join(', ') || t('sim.missions.handsFull');
    addLog(
      state,
      'good',
      t('sim.missions.logChallengeSuccess', {
        names,
        successLog: challenge.successLog,
        loot: lootSummary
      }),
      {
        title: t('sim.missions.challengeTitle', { label: meta.label, title: challenge.title }),
        detail: t('sim.missions.challengeSuccessDetail', {
          place: placeName,
          domain: activeDomain,
          diff: challenge.difficulty,
          names,
          successLog: challenge.successLog,
          loot: lootSummary
        }),
        focusEntity: { type: 'critter', id: leader.id, label: leader.name }
      }
    );

    if (challenge.sparksNotionId) {
      if (sparkNotionIfMissing(state, challenge.sparksNotionId, leader.id, 'observation')) {
        sparkedNotion = buildSparkedNotionOutcome(
          challenge.sparksNotionId,
          'sim.missions.sparkedDefaultDetail'
        );
        addLog(
          state,
          'discovery',
          t('sim.missions.logSparked', {
            label: meta.label,
            leader: leader.name,
            notion: sparkedNotion.name
          }),
          {
            title: t('sim.missions.sparkedTitle', {
              notion: sparkedNotion.name
            }),
            detail: sparkedNotion.description,
            focusEntity: { type: 'critter', id: leader.id, label: leader.name },
            openModal: 'mind'
          }
        );
      }
    } else {
      const beforeIds = new Set(leader.notions.map((n) => n.id));
      trySparkNotionFromObservation(state, leader, challenge.witnessTag);
      const added = leader.notions.find((n) => !beforeIds.has(n.id));
      if (added) {
        sparkedNotion = buildSparkedNotionOutcome(
          added.defId,
          'sim.missions.sparkedDefaultDetail'
        );
      }
    }
  } else {
    // Apply failure reveal/hostility
    if (meta.revealsCaveOnFail && targetNode && targetNode.hostility >= 20) {
      cave.revealedToOutsiders = true;
    }
    if (targetNode && meta.hostilityOnFail > 0) {
      targetNode.hostility = Math.min(100, targetNode.hostility + meta.hostilityOnFail);
    }

    if (challenge.failHealthDelta[0] < 0 || challenge.failHealthDelta[1] < 0) {
      const rolledDelta = nextInt(state, challenge.failHealthDelta[0], challenge.failHealthDelta[1]);
      // Spread damage across squad members (larger squads soften per-critter hits!)
      const rawPerCritter = Math.ceil(Math.abs(rolledDelta) / Math.max(1, squad.length * 0.72));
      for (const c of squad) {
        const armor = getCritterArmor(c);
        const dmg = Math.max(0, rawPerCritter - armor * 2);
        if (dmg > 0) {
          c.needs.health = Math.max(8, c.needs.health - dmg);
          damageByCritter[c.id] = dmg;
          totalDamage += dmg;
        }
      }
    }

    addLog(
      state,
      totalDamage > 0 ? 'warning' : 'info',
      t('sim.missions.logChallengeFail', {
        names,
        failLog: challenge.failureLog,
        dmgSuffix: totalDamage > 0 ? t('sim.missions.failDmgSuffix', { dmg: totalDamage }) : ''
      }),
      {
        title: t('sim.missions.challengeTitle', { label: meta.label, title: challenge.title }),
        detail: t('sim.missions.challengeFailDetail', {
          place: placeName,
          domain: activeDomain,
          diff: challenge.difficulty,
          names,
          failLog: challenge.failureLog,
          dmgDetail: totalDamage > 0 ? t('sim.missions.failDmgDetail', { dmg: totalDamage }) : ''
        }),
        focusEntity: { type: 'critter', id: leader.id, label: leader.name }
      }
    );

    if (challenge.sparksNotionId && totalDamage > 0) {
      if (sparkNotionIfMissing(state, challenge.sparksNotionId, leader.id, 'observation')) {
        sparkedNotion = buildSparkedNotionOutcome(
          challenge.sparksNotionId,
          'sim.missions.sparkedDangerDefaultDetail'
        );
        addLog(
          state,
          'discovery',
          t('sim.missions.logSparkedDanger', {
            leader: leader.name,
            notion: sparkedNotion.name
          }),
          {
            title: t('sim.missions.sparkedTitle', {
              notion: sparkedNotion.name
            }),
            detail: sparkedNotion.description,
            focusEntity: { type: 'critter', id: leader.id, label: leader.name },
            openModal: 'mind'
          }
        );
      }
    } else {
      const beforeIds = new Set(leader.notions.map((n) => n.id));
      trySparkNotionFromObservation(state, leader, challenge.witnessTag);
      const added = leader.notions.find((n) => !beforeIds.has(n.id));
      if (added) {
        sparkedNotion = buildSparkedNotionOutcome(
          added.defId,
          'sim.missions.sparkedDangerDefaultDetail'
        );
      }
    }
  }

  return {
    challengeTitle: challenge.title,
    succeeded,
    narrative: t('modal.missionOutcome.attemptNarrative', {
      names,
      log: succeeded ? challenge.successLog : challenge.failureLog
    }),
    domain: activeDomain,
    difficulty: challenge.difficulty,
    successChancePct,
    gainedLootParts: gainedParts,
    handsFull,
    damageTaken: totalDamage,
    damageByCritter,
    discoveredNodeName,
    hostilityDelta: (targetNode?.hostility ?? 0) - beforeHostility,
    reputationDelta: cave.metrics.reputation - beforeReputation,
    visibilityDelta: cave.metrics.visibility - beforeVisibility,
    caveNewlyRevealed: !wasRevealed && Boolean(cave.revealedToOutsiders),
    sparkedNotion
  };
}

function distributeLootToReturningSquad(
  cave: Cave,
  dropChamberId: string,
  squad: Critter[],
  collectedLoot: Record<string, number>
): void {
  const dropChamber = cave.chambers[dropChamberId];
  const entries = Object.entries(collectedLoot).filter(([, amt]) => amt > 0);
  if (entries.length === 0) return;

  // Give each returning squad member up to their carryBulk; any overflow lands on dropChamber floor
  const remaining: Record<string, number> = {};
  for (const [id, amt] of entries) remaining[id] = amt;

  for (const c of squad) {
    const cap = getEffectiveCarryBulk(c);
    let used = 0;
    const load: Record<string, number> = {};
    for (const [itemId] of entries) {
      const rem = remaining[itemId] ?? 0;
      if (rem <= 0) continue;
      const sz = getItemSize(itemId);
      const fit = Math.floor((cap - used) / sz);
      const take = Math.min(rem, Math.max(0, fit));
      if (take > 0) {
        load[itemId] = take;
        remaining[itemId] = rem - take;
        used += take * sz;
      }
    }

    if (hasAnyItems(load)) {
      const primaryItemId = Object.keys(load)[0];
      const dest = findNearestStorageForItem(cave, 'SURFACE', primaryItemId);
      if (dest) {
        c.cargo = load;
        c.haulTask = {
          kind: 'store_loose',
          sourceChamberId: dropChamberId,
          sourceSlotIndex: null,
          destChamberId: dest.chamberId,
          destSlotIndex: dest.slotIndex,
          items: { ...load },
          pickedUp: true
        };
      } else if (dropChamber) {
        addInventoryInto(dropChamber.floorPile, load);
      }
    }
  }

  if (dropChamber && hasAnyItems(remaining)) {
    addInventoryInto(dropChamber.floorPile, remaining);
  }
}

function completeMission(
  state: GameState,
  cave: Cave | undefined,
  mission: ActiveMission,
  activeCritters: Critter[],
  reason: 'full' | 'retreat' | 'time' | 'player'
): void {
  mission.resolved = true;
  mission.pendingChallenge = null;

  const meta = MISSION_TYPE_META[mission.type];
  const targetName = state.world.nodes[mission.targetNodeId]?.name ?? t('sim.missions.fallbackPlace');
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

  if (cave) {
    for (const [itemId, amt] of Object.entries(mission.collectedLoot)) {
      if (amt > 0 && getItemCategory(itemId) === 'food') {
        cave.foodLedger.producedToday += amt;
      }
    }
  }

  for (const c of activeCritters) {
    interruptCritter(state, c, {
      clearSleep: true,
      clearHaulTask: true,
      clearAssignment: true,
      resetActivity: true
    });
    c.location = {
      chamberId: 'SURFACE',
      movingToChamberId: null,
      pathQueue: [],
      travelProgress: 0
    };
  }

  if (cave && hasAnyItems(mission.collectedLoot) && entryChamberId) {
    distributeLootToReturningSquad(cave, entryChamberId, activeCritters, mission.collectedLoot);
  }

  const names = activeCritters.map((c) => c.name).join(', ');
  const lootText = hasAnyItems(mission.collectedLoot)
    ? formatInventorySummary(mission.collectedLoot)
    : t('sim.missions.emptyHanded');
  const reasonLabel =
    reason === 'full'
      ? t('sim.missions.reasonFull')
      : reason === 'retreat'
        ? t('sim.missions.reasonRetreat')
        : reason === 'player'
          ? t('sim.missions.reasonPlayer')
          : t('sim.missions.reasonTime');

  addLog(
    state,
    reason === 'retreat' ? 'warning' : 'info',
    t('sim.missions.logReturned', {
      names,
      target: targetName,
      label: meta.label,
      reason: reasonLabel,
      loot: lootText
    }),
    {
      title: t('sim.missions.returnedTitle', { label: meta.label }),
      detail: t('sim.missions.returnedDetail', {
        names,
        encounters: mission.encountersResolved,
        loot: lootText
      }),
      focusEntity: { type: 'surface', id: 'SURFACE', label: t('common.caveMouth') }
    }
  );

  state.pendingEvents = state.pendingEvents.filter((ev) => ev.missionId !== mission.id);
  delete state.missions[mission.id];
}

export function recallMission(state: GameState, missionId: string): boolean {
  const mission = state.missions[missionId];
  if (!mission || mission.resolved) return false;

  const cave = state.caves[mission.originCaveId];
  const activeCritters = mission.critterIds
    .map((id) => state.critters[id])
    .filter((c): c is Critter => Boolean(c && c.needs.health > 0));
  if (!cave || activeCritters.length === 0) {
    state.pendingEvents = state.pendingEvents.filter((ev) => ev.missionId !== missionId);
    delete state.missions[missionId];
    return false;
  }

  completeMission(state, cave, mission, activeCritters, 'player');
  return true;
}

export function resolveMissionChoice(
  state: GameState,
  missionId: string,
  choiceId: string
): MissionChoiceOutcome | null {
  state.pendingEvents = state.pendingEvents.filter((ev) => ev.missionId !== missionId);

  const mission = state.missions[missionId];
  if (!mission || mission.resolved || !mission.pendingChallenge) return null;

  const cave = state.caves[mission.originCaveId];
  const activeCritters = mission.critterIds
    .map((id) => state.critters[id])
    .filter((c): c is Critter => Boolean(c && c.needs.health > 0));
  if (!cave || activeCritters.length === 0) {
    delete state.missions[missionId];
    return null;
  }

  const meta = MISSION_TYPE_META[mission.type];
  const targetName = state.world.nodes[mission.targetNodeId]?.name ?? t('sim.missions.fallbackPlace');
  const squadNames = activeCritters.map((c) => c.name).join(', ');
  const leader = getSquadLeader(activeCritters);
  const maxBulk = getSquadCarryBulk(activeCritters);
  const challenge = getChallengeById(mission.type, mission.pendingChallenge.challengeId);
  mission.pendingChallenge = null;
  addDomainExperience(leader, 'social', 1.2);

  if (choiceId === 'return') {
    const usedBulk = sumInventoryBulk(mission.collectedLoot);
    const totalLootSummary = hasAnyItems(mission.collectedLoot)
      ? formatInventorySummary(mission.collectedLoot)
      : t('sim.missions.emptyHanded');
    const squadHp: MissionOutcomeSquadHp[] = activeCritters.map((c) => ({
      name: c.name,
      hp: Math.floor(c.needs.health),
      damage: 0
    }));
    completeMission(state, cave, mission, activeCritters, 'player');
    return {
      kind: 'return',
      missionId: mission.id,
      missionType: mission.type,
      missionIcon: meta.icon,
      missionLabel: meta.label,
      targetName,
      leaderName: leader.name,
      squadNames,
      narrative: t('modal.missionOutcome.returnNarrative', {
        names: squadNames,
        target: targetName,
        encounters: mission.encountersResolved,
        s: mission.encountersResolved === 1 ? '' : 's'
      }),
      gainedLootParts: [],
      handsFull: false,
      totalLootSummary,
      usedBulk,
      maxBulk,
      damageTaken: 0,
      squadHp,
      discoveredNodeName: null,
      hostilityDelta: 0,
      reputationDelta: 0,
      visibilityDelta: 0,
      caveNewlyRevealed: false,
      sparkedNotion: null,
      endedReason: 'player',
      encountersResolved: mission.encountersResolved,
      canReturnNow: false
    };
  }

  if (choiceId === 'skip') {
    addDomainExperience(leader, 'sneaking', 1.0);
    mission.nextChallengeTick =
      mission.elapsedTicks + (mission.type === 'gather' ? SURFACE_FORAGE_SKIP_TICKS : MISSION_SKIP_TICKS);
    addLog(
      state,
      'info',
      t('sim.missions.logSkipped', {
        leader: leader.name,
        title: challenge?.title ?? t('sim.missions.fallbackHazard')
      })
    );
    return null;
  }

  const attemptDetails = challenge
    ? resolveChallengeAttempt(state, cave, mission, activeCritters, challenge)
    : null;
  mission.nextChallengeTick =
    mission.elapsedTicks + (mission.type === 'gather' ? SURFACE_FORAGE_STEP_TICKS : MISSION_STEP_TICKS);

  const usedBulk = sumInventoryBulk(mission.collectedLoot);
  let endedReason: 'full' | 'retreat' | null = null;
  if (usedBulk >= maxBulk) {
    completeMission(state, cave, mission, activeCritters, 'full');
    endedReason = 'full';
  } else if (leader.needs.health <= getSquadRetreatHp(activeCritters, cave)) {
    completeMission(state, cave, mission, activeCritters, 'retreat');
    endedReason = 'retreat';
  }

  if (!attemptDetails) return null;

  const isWounded =
    attemptDetails.damageTaken > 0 || activeCritters.some((c) => c.needs.health <= 75);
  const canReturnNow =
    endedReason === null && (hasAnyItems(mission.collectedLoot) || isWounded);

  return {
    kind: 'attempt',
    missionId: mission.id,
    missionType: mission.type,
    missionIcon: meta.icon,
    missionLabel: meta.label,
    targetName,
    leaderName: leader.name,
    squadNames,
    challengeTitle: attemptDetails.challengeTitle,
    succeeded: attemptDetails.succeeded,
    narrative: attemptDetails.narrative,
    domain: attemptDetails.domain,
    difficulty: attemptDetails.difficulty,
    successChancePct: attemptDetails.successChancePct,
    gainedLootParts: attemptDetails.gainedLootParts,
    handsFull: attemptDetails.handsFull,
    totalLootSummary: hasAnyItems(mission.collectedLoot)
      ? formatInventorySummary(mission.collectedLoot)
      : t('sim.missions.emptyHanded'),
    usedBulk,
    maxBulk,
    damageTaken: attemptDetails.damageTaken,
    squadHp: activeCritters.map((c) => ({
      name: c.name,
      hp: Math.floor(c.needs.health),
      damage: attemptDetails.damageByCritter[c.id] ?? 0
    })),
    discoveredNodeName: attemptDetails.discoveredNodeName,
    hostilityDelta: attemptDetails.hostilityDelta,
    reputationDelta: attemptDetails.reputationDelta,
    visibilityDelta: attemptDetails.visibilityDelta,
    caveNewlyRevealed: attemptDetails.caveNewlyRevealed,
    sparkedNotion: attemptDetails.sparkedNotion,
    endedReason,
    encountersResolved: mission.encountersResolved,
    canReturnNow
  };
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

    if (mission.pendingChallenge) {
      const hasMatchingEvent = state.pendingEvents.some((ev) => ev.missionId === mission.id);
      if (hasMatchingEvent) {
        continue;
      }
      mission.pendingChallenge = null;
    }

    const cave = state.caves[mission.originCaveId];
    const leader = getSquadLeader(activeCritters);
    if (!cave) {
      completeMission(state, undefined, mission, activeCritters, 'time');
      continue;
    }

    mission.elapsedTicks += 1;

    const maxBulk = getSquadCarryBulk(activeCritters);
    const usedBulk = sumInventoryBulk(mission.collectedLoot);
    if (usedBulk >= maxBulk) {
      completeMission(state, cave, mission, activeCritters, 'full');
      continue;
    }

    const retreatHp = getSquadRetreatHp(activeCritters, cave);
    const lowestHp = Math.min(...activeCritters.map((c) => c.needs.health));
    if (lowestHp <= retreatHp && !mission.interactive) {
      completeMission(state, cave, mission, activeCritters, 'retreat');
      continue;
    }

    if (mission.elapsedTicks >= mission.durationTicks) {
      completeMission(state, cave, mission, activeCritters, 'time');
      continue;
    }

    if (mission.elapsedTicks < mission.nextChallengeTick) continue;

    const table = getMissionTable(mission.type);
    if (table.length === 0) {
      completeMission(state, cave, mission, activeCritters, 'time');
      continue;
    }

    const challenge = pickWeighted(state, table);
    const awareness = Math.max(...activeCritters.map((c) => getEffectiveTrait(c, 'awareness', cave)));
    const stealth =
      mission.type === 'thieve' || mission.type === 'scout'
        ? Math.min(...activeCritters.map((c) => getDerivedStealth(c, cave)))
        : Math.max(...activeCritters.map((c) => getDerivedStealth(c, cave)));
    const bravery = Math.max(...activeCritters.map((c) => getEffectiveTrait(c, 'bravery', cave)));
    const rationality = Math.min(...activeCritters.map((c) => getEffectiveTrait(c, 'rationality', cave)));

    const spottedClearly = awareness + nextInt(state, 0, 3) >= challenge.awarenessDifficulty;
    const stayedHidden = stealth + nextInt(state, 0, 3) >= challenge.stealthDifficulty;
    const unavoidable =
      challenge.unavoidableByDefault || (challenge.riskLevel === 'high' && !stayedHidden);

    if (stayedHidden) {
      for (const c of activeCritters) addDomainExperience(c, 'sneaking', 0.8);
    }

    if (mission.interactive) {
      const meta = MISSION_TYPE_META[mission.type];
      mission.pendingChallenge = {
        challengeId: challenge.id,
        spottedClearly,
        stayedHidden,
        unavoidable
      };

      const rewardHint = spottedClearly
        ? t('sim.missions.rewardHintClear', {
            cats: challenge.categories.join(', '),
            risk: challenge.riskLevel.toUpperCase()
          })
        : t('sim.missions.rewardHintVague');

      const choices: GameEventChoice[] = [
        {
          id: 'engage',
          label: unavoidable
            ? t('sim.missions.choiceEngageAmbush', { title: challenge.title })
            : t('sim.missions.choiceEngage', { icon: meta.icon, title: challenge.title }),
          description: t('sim.missions.choiceEngageDesc', { domain: challenge.primaryDomain })
        }
      ];

      if (!unavoidable) {
        choices.push({
          id: 'skip',
          label: t('sim.missions.choiceSkip'),
          description: t('sim.missions.choiceSkipDesc')
        });
        if (hasAnyItems(mission.collectedLoot)) {
          choices.push({
            id: 'return',
            label: t('sim.missions.choiceReturn', {
              loot: formatInventorySummary(mission.collectedLoot, 2)
            }),
            description: t('sim.missions.choiceReturnDesc')
          });
        }
      }

      state.pendingEvents.push({
        id: nextId(state, 'event'),
        tick: state.tick,
        title: t('sim.missions.encounterTitle', {
          label: meta.label,
          title: spottedClearly ? challenge.title : t('sim.missions.movementAhead')
        }),
        body: t('sim.missions.encounterBody', {
          leader: leader.name,
          hp: Math.floor(leader.needs.health),
          used: usedBulk,
          max: maxBulk,
          summary: spottedClearly ? challenge.clearSummary : challenge.vagueSummary,
          hint: rewardHint
        }),
        tone: unavoidable ? 'warning' : 'info',
        missionId: mission.id,
        choices
      });
      continue;
    }

    // Autonomous category filter applies primarily to Gather foraging runs
    if (mission.type === 'gather') {
      const matchesFilter = challenge.categories.some((cat) =>
        mission.filterCategories.includes(cat)
      );
      if (!unavoidable && spottedClearly && !matchesFilter) {
        mission.nextChallengeTick = mission.elapsedTicks + SURFACE_FORAGE_SKIP_TICKS;
        continue;
      }
    }

    if (!unavoidable && challenge.riskLevel === 'high') {
      const recklessDrive = bravery - rationality * 0.4;
      const healthyEnough = lowestHp > retreatHp + 20;
      const willingToFight = (bravery >= 6 && healthyEnough) || recklessDrive >= 5;
      if (!willingToFight) {
        for (const c of activeCritters) addDomainExperience(c, 'sneaking', 0.8);
        mission.nextChallengeTick =
          mission.elapsedTicks + (mission.type === 'gather' ? SURFACE_FORAGE_SKIP_TICKS : MISSION_SKIP_TICKS);
        continue;
      }
    }

    resolveChallengeAttempt(state, cave, mission, activeCritters, challenge);
    mission.nextChallengeTick =
      mission.elapsedTicks + (mission.type === 'gather' ? SURFACE_FORAGE_STEP_TICKS : MISSION_STEP_TICKS);
  }
}
