import {
  BASELINE_SURVIVAL_GRUBS,
  DEFAULT_AUTO_FORAGE_THRESHOLD_DAYS,
  DEFAULT_MAX_NOTIONS,
  EMBER_JAR_BONUS_WOOD,
  FLOOR_EGG_VIABLE_TICKS,
  GRUB_SPORES_BONUS_GRUBS,
  HATCHLING_START_SIZE,
  SHINY_TRINKETS_COPPER,
  SHINY_TRINKETS_GOLD,
  STARTER_CHAMBER_POS,
  SURFACE_POS
} from '../data/constants';
import { BASELINE_DAY1_FACTS, FACT_CATALOG, NOTION_CATALOG } from '../data/progression';
import { t, tList } from '../data/strings';
import {
  ALL_FORAGE_CATEGORIES,
  Cave,
  Chamber,
  CognitiveSparkSource,
  Critter,
  CritterSex,
  Egg,
  EggLineageImprint,
  ElementalTag,
  GameState,
  GeologicalPocket,
  IntroLootId,
  LineageState,
  LogEntry,
  LogEntryDetails,
  TraitKey,
  WorldState
} from '../types/state';
import { distance2D, isInsideMountain, updatePocketVisibility } from './graph';
import {
  addItemCount,
  createChamberSlot,
  createEmptyInventory,
  syncCaveStockpiles
} from './resources';
import { nextId, nextInt, nextRandom } from './rng';
import {
  createDefaultJobDuties,
  createEmptyDomainExperience,
  createEmptyEggExposure,
  createEmptyEquipment
} from './stats';
import { createInitialTutorialState, stepTutorialMilestones } from './tutorial';

const POCKET_NAME_KEYS: Record<Exclude<ElementalTag, 'none'>, Parameters<typeof tList>[0]> = {
  earth: 'sim.factory.pocketNames.earth',
  water: 'sim.factory.pocketNames.water',
  fire: 'sim.factory.pocketNames.fire',
  arcane: 'sim.factory.pocketNames.arcane'
};

export function addLog(
  state: GameState,
  tone: LogEntry['tone'],
  text: string,
  details?: LogEntryDetails
): void {
  state.eventLog.unshift({
    id: nextId(state, 'log'),
    tick: state.tick,
    day: state.day,
    tone,
    text,
    ...(details ? { details } : {})
  });
  if (state.eventLog.length > 80) {
    state.eventLog.length = 80;
  }
}

export function wipeNotionFromAllCritters(state: GameState, defId: string): void {
  for (const critter of Object.values(state.critters)) {
    if (Array.isArray(critter.notions) && critter.notions.some((n) => n.defId === defId)) {
      critter.notions = critter.notions.filter((n) => n.defId !== defId);
    }
  }

  state.progression.notions = state.progression.notions.filter((n) => n.defId !== defId);

  for (const cave of Object.values(state.caves)) {
    if (!Array.isArray(cave.notionTransfers) || cave.notionTransfers.length === 0) continue;
    const cancelled = cave.notionTransfers.filter((t) => t.defId === defId);
    if (cancelled.length === 0) continue;

    cave.notionTransfers = cave.notionTransfers.filter((t) => t.defId !== defId);
    for (const transfer of cancelled) {
      const submitter = state.critters[transfer.submitterId];
      if (submitter && submitter.activity === 'conveying_notion') {
        submitter.activity = 'idle';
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
        shaman.activity === 'receiving_notion' &&
        !cave.notionTransfers.some((other) => other.shamanId === shaman.id)
      ) {
        shaman.activity = 'idle';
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
  }
}

export function sparkNotionForCritter(
  state: GameState,
  critter: Critter,
  defId: string,
  source: CognitiveSparkSource = 'observation'
): boolean {
  if (!critter || critter.needs.health <= 0) return false;
  const def = NOTION_CATALOG[defId];
  if (!def) return false;
  if (!def.isFlawed && def.unlocksFactId && state.progression.facts.includes(def.unlocksFactId)) {
    return false;
  }
  if (def.isFlawed && (state.progression.siftedNotionIds ?? []).includes(defId)) {
    return false;
  }
  if (
    Object.values(state.progression.activeIdeas).some((idea) => {
      if (idea.defId === defId) return true;
      if (!def.isFlawed && def.unlocksFactId) {
        const queuedDef = NOTION_CATALOG[idea.defId];
        return Boolean(
          queuedDef && !queuedDef.isFlawed && queuedDef.unlocksFactId === def.unlocksFactId
        );
      }
      return false;
    })
  ) {
    return false;
  }

  if (!Array.isArray(critter.notions)) {
    critter.notions = [];
  }
  const maxNotions = critter.maxNotions ?? DEFAULT_MAX_NOTIONS;
  if (critter.notions.length >= maxNotions) return false;
  if (critter.notions.some((n) => n.defId === defId)) return false;

  critter.notions.push({
    id: nextId(state, 'notion'),
    defId,
    sparkedByCritterId: critter.id,
    discoveredTick: state.tick,
    source
  });

  critter.notionsSparked = (critter.notionsSparked ?? 0) + 1;

  // Rare Prodigy Self-Awakening narrative modal when a savant worker (selfReflection >= 9) sparks a valid Notion
  if (
    !def.isFlawed &&
    critter.role === 'worker' &&
    critter.traits.selfReflection >= 9 &&
    !state.pendingEvents.some((ev) => ev.prodigyCritterId === critter.id)
  ) {
    state.pendingEvents.push({
      id: nextId(state, 'event'),
      tick: state.tick,
      title: t('sim.factory.prodigyTitle', { name: critter.name }),
      body: t('sim.factory.prodigyBody', {
        notion: def.name,
        name: critter.name,
        refl: critter.traits.selfReflection
      }),
      tone: 'discovery',
      prodigyCritterId: critter.id,
      choices: [
        {
          id: 'accept_awakening',
          label: t('sim.factory.prodigyAcceptLabel', { name: critter.name }),
          description: t('sim.factory.prodigyAcceptDesc')
        },
        {
          id: 'decline_awakening',
          label: t('sim.factory.prodigyDeclineLabel'),
          description: t('sim.factory.prodigyDeclineDesc')
        }
      ]
    });
  }

  return true;
}

export function sparkNotionIfMissing(
  state: GameState,
  defId: string,
  sparkedByCritterId: string | null = null,
  source: CognitiveSparkSource = 'observation'
): boolean {
  const target =
    sparkedByCritterId && state.critters[sparkedByCritterId]
      ? state.critters[sparkedByCritterId]
      : Object.values(state.critters).find(
          (c) =>
            c.caveId === state.activeCaveId &&
            c.needs.health > 0 &&
            (c.notions?.length ?? 0) < (c.maxNotions ?? DEFAULT_MAX_NOTIONS) &&
            !(c.notions ?? []).some((n) => n.defId === defId)
        );
  if (!target) return false;
  return sparkNotionForCritter(state, target, defId, source);
}

export function unlockFactIfMissing(state: GameState, factId: string): boolean {
  if (state.progression.facts.includes(factId)) return false;
  state.progression.facts.push(factId);
  for (const def of Object.values(NOTION_CATALOG)) {
    if (!def.isFlawed && def.unlocksFactId === factId) {
      wipeNotionFromAllCritters(state, def.id);
    }
  }
  state.progression.notions = state.progression.notions.filter(
    (n) => NOTION_CATALOG[n.defId]?.unlocksFactId !== factId
  );
  return true;
}

export function createDefaultWorldState(): WorldState {
  return {
    nodes: {
      world_home_cave: {
        id: 'world_home_cave',
        name: t('sim.factory.world.homeCave'),
        type: 'cave',
        pos: { x: 420, y: 340 },
        discovered: true,
        hostility: 0
      },
      world_nearby_woods: {
        id: 'world_nearby_woods',
        name: t('sim.factory.world.woods'),
        type: 'forest',
        pos: { x: 280, y: 410 },
        discovered: true,
        hostility: 15
      },
      world_creek: {
        id: 'world_creek',
        name: t('sim.factory.world.creek'),
        type: 'river',
        pos: { x: 350, y: 520 },
        discovered: false,
        hostility: 10
      },
      world_burned_ruins: {
        id: 'world_burned_ruins',
        name: t('sim.factory.world.ruins'),
        type: 'ruins',
        pos: { x: 165, y: 485 },
        discovered: true,
        hostility: 45
      },
      world_human_hamlet: {
        id: 'world_human_hamlet',
        name: t('sim.factory.world.hamlet'),
        type: 'village',
        pos: { x: 640, y: 490 },
        discovered: false,
        hostility: 60
      },
      world_watch_castle: {
        id: 'world_watch_castle',
        name: t('sim.factory.world.castle'),
        type: 'castle',
        pos: { x: 860, y: 320 },
        discovered: false,
        hostility: 85
      }
    }
  };
}

export function createTitleGameState(seed = 133742): GameState {
  return {
    phase: 'title',
    rngSeed: seed >>> 0,
    nextIdCounter: 100,
    tick: 0,
    day: 1,
    speed: 1,
    activeView: 'cave',
    activeCaveId: 'cave_main',
    selectedEntity: null,
    lineage: {
      generation: 1,
      ancestralFacts: [],
      previousCaveNames: []
    },
    tutorial: createInitialTutorialState(true),
    intro: null,
    caves: {},
    critters: {},
    eggs: {},
    missions: {},
    raids: {},
    progression: {
      notions: [],
      activeIdeas: {},
      facts: [...BASELINE_DAY1_FACTS],
      siftedNotionIds: [],
      tablets: {
        tablet_1: { found: false, decodedProgress: 0 },
        tablet_2: { found: false, decodedProgress: 0 },
        tablet_3: { found: false, decodedProgress: 0 }
      }
    },
    world: createDefaultWorldState(),
    pendingEvents: [],
    eventLog: []
  };
}

function generateGeologicalPockets(state: GameState): Record<string, GeologicalPocket> {
  const pockets: Record<string, GeologicalPocket> = {};
  const placedPositions: Array<{ x: number; y: number }> = [
    SURFACE_POS,
    STARTER_CHAMBER_POS
  ];

  const targetCount = 13;
  let attempts = 0;

  while (Object.keys(pockets).length < targetCount && attempts < 260) {
    attempts += 1;
    const x = nextInt(state, 240, 1080);
    const y = nextInt(state, 115, 705);
    const pos = { x, y };

    if (!isInsideMountain(pos, 58)) continue;
    if (distance2D(STARTER_CHAMBER_POS, pos) < 162) continue;
    if (placedPositions.some((p) => distance2D(p, pos) < 135)) continue;

    let elementalTag: Exclude<ElementalTag, 'none'>;
    const roll = nextRandom(state);
    if (y < 365) {
      if (roll < 0.48) elementalTag = 'earth';
      else if (roll < 0.86) elementalTag = 'water';
      else if (roll < 0.94) elementalTag = 'arcane';
      else elementalTag = 'fire';
    } else if (y < 540) {
      if (roll < 0.32) elementalTag = 'earth';
      else if (roll < 0.58) elementalTag = 'water';
      else if (roll < 0.82) elementalTag = 'fire';
      else elementalTag = 'arcane';
    } else {
      if (roll < 0.48) elementalTag = 'fire';
      else if (roll < 0.86) elementalTag = 'arcane';
      else if (roll < 0.94) elementalTag = 'earth';
      else elementalTag = 'water';
    }

    const names = tList(POCKET_NAME_KEYS[elementalTag]);
    const baseName = names[nextInt(state, 0, names.length - 1)];
    const id = nextId(state, 'pocket');
    pockets[id] = {
      id,
      name: baseName,
      pos,
      elementalTag,
      visibility: 'hidden',
      richness: nextRandom(state) < 0.3 ? 'rich' : 'standard'
    };
    placedPositions.push(pos);
  }

  return pockets;
}

export const MAX_CRITTER_NAME_LENGTH = 40;
const COMPOUND_NAME_CHANCE = 0.6;
const EPITHET_CHANCE = 0.15;
const UNIQUE_NAME_MAX_RETRIES = 5;

export function joinNameSegments(prefix: string, suffix: string): string {
  const trimmedPrefix = prefix.trim();
  const trimmedSuffix = suffix.trim();
  if (!trimmedPrefix) return trimmedSuffix;
  if (!trimmedSuffix) return trimmedPrefix;
  if (trimmedPrefix.toLowerCase() === trimmedSuffix.toLowerCase()) {
    return `${trimmedPrefix}-${trimmedSuffix.toLowerCase()}`;
  }
  return `${trimmedPrefix}${trimmedSuffix.toLowerCase()}`;
}

function rollRawCritterName(
  state: GameState,
  pools: {
    singles: string[];
    prefixes: string[];
    suffixes: string[];
    epithets: string[];
  }
): string {
  const canSingle = pools.singles.length > 0;
  const canCompound = pools.prefixes.length > 0 && pools.suffixes.length > 0;

  let baseName: string;
  if (canSingle && canCompound) {
    if (nextRandom(state) < COMPOUND_NAME_CHANCE) {
      const prefix = pools.prefixes[nextInt(state, 0, pools.prefixes.length - 1)];
      const suffix = pools.suffixes[nextInt(state, 0, pools.suffixes.length - 1)];
      baseName = joinNameSegments(prefix, suffix);
    } else {
      baseName = pools.singles[nextInt(state, 0, pools.singles.length - 1)];
    }
  } else if (canCompound) {
    const prefix = pools.prefixes[nextInt(state, 0, pools.prefixes.length - 1)];
    const suffix = pools.suffixes[nextInt(state, 0, pools.suffixes.length - 1)];
    baseName = joinNameSegments(prefix, suffix);
  } else if (canSingle) {
    baseName = pools.singles[nextInt(state, 0, pools.singles.length - 1)];
  } else if (pools.prefixes.length > 0) {
    baseName = pools.prefixes[nextInt(state, 0, pools.prefixes.length - 1)];
  } else if (pools.suffixes.length > 0) {
    baseName = pools.suffixes[nextInt(state, 0, pools.suffixes.length - 1)];
  } else {
    return t('common.critter');
  }

  if (pools.epithets.length > 0 && nextRandom(state) < EPITHET_CHANCE) {
    const epithet = pools.epithets[nextInt(state, 0, pools.epithets.length - 1)];
    return `${baseName} ${epithet}`;
  }
  return baseName;
}

export function generateCritterName(state: GameState): string {
  const pools = {
    singles: tList('sim.factory.critterNames'),
    prefixes: tList('sim.factory.critterNamePrefixes'),
    suffixes: tList('sim.factory.critterNameSuffixes'),
    epithets: tList('sim.factory.critterNameEpithets')
  };
  const usedNames = new Set(
    Object.values(state.critters)
      .filter((c) => c.needs.health > 0)
      .map((c) => c.name)
  );

  let candidate = rollRawCritterName(state, pools);
  for (
    let attempt = 0;
    attempt < UNIQUE_NAME_MAX_RETRIES && usedNames.has(candidate);
    attempt++
  ) {
    candidate = rollRawCritterName(state, pools);
  }
  return candidate;
}

export function normalizeCritterName(
  rawName: string
): { ok: true; name: string } | { ok: false; error: string } {
  const collapsed = rawName.trim().replace(/\s+/g, ' ');
  if (collapsed.length === 0) {
    return { ok: false, error: t('sim.factory.errorEmptyName') };
  }
  if (Array.from(collapsed).length > MAX_CRITTER_NAME_LENGTH) {
    return {
      ok: false,
      error: t('sim.factory.errorNameTooLong', { max: MAX_CRITTER_NAME_LENGTH })
    };
  }
  return { ok: true, name: collapsed };
}

export function renameCritter(
  state: GameState,
  critterId: string,
  rawName: string
): { ok: true; name: string; changed: boolean } | { ok: false; error: string } {
  const critter = state.critters[critterId];
  if (!critter || critter.needs.health <= 0) {
    return { ok: false, error: t('sim.factory.errorCritterNotFound') };
  }
  const normalized = normalizeCritterName(rawName);
  if (!normalized.ok) {
    return normalized;
  }
  if (critter.name === normalized.name) {
    return { ok: true, name: critter.name, changed: false };
  }
  const oldName = critter.name;
  critter.name = normalized.name;
  addLog(
    state,
    'info',
    t('sim.factory.logRenamed', { oldName, newName: normalized.name }),
    {
      focusEntity: {
        type: 'critter',
        id: critter.id,
        label: normalized.name
      }
    }
  );
  return { ok: true, name: normalized.name, changed: true };
}

export function createCritterEntity(
  state: GameState,
  params: {
    caveId: string;
    chamberId: string;
    role: Critter['role'];
    name?: string;
    health?: number;
    scaleColor?: string;
    size?: number;
    birthTick?: number;
    sex?: CritterSex;
    sexCycleProgress?: number;
    isFoundingShaman?: boolean;
    parentNames?: [string, string] | null;
  }
): Critter {
  const id = nextId(state, 'critter');
  const chosenName = params.name ?? generateCritterName(state);

  const isShaman = params.role === 'shaman';
  const isHatchling = params.role === 'hatchling';
  const domainExp = createEmptyDomainExperience();
  if (isShaman) {
    domainExp.arcane = 12;
    domainExp.herbology = 8;
    domainExp.nursing = 8;
    domainExp.social = 6;
  }

  const sex: CritterSex = params.sex ?? (nextRandom(state) < 0.5 ? 'female' : 'male');
  const sexCycleProgress =
    params.sexCycleProgress ?? (isHatchling ? 0 : nextInt(state, 15, 55));

  return {
    id,
    name: chosenName,
    caveId: params.caveId,
    role: params.role,
    archetype: 'base',
    sex,
    sexCycleProgress,
    fertilized: false,
    donorId: null,
    donorSnapshot: null,
    gestationProgress: 0,
    postLayCooldownTicks: 0,
    allowBreeding: true,
    parentNames: params.parentNames ?? null,
    isFoundingShaman: params.isFoundingShaman ?? false,
    apprenticeshipProgress: isShaman ? 100 : 0,
    notions: [],
    maxNotions: DEFAULT_MAX_NOTIONS,
    notionsSparked: 0,
    size: params.size ?? (isHatchling ? HATCHLING_START_SIZE : 1.0),
    birthTick: params.birthTick ?? state.tick,
    scaleColor: params.scaleColor ?? '#89cf88',
    needs: {
      hunger: 58,
      energy: 92,
      health: params.health ?? 100
    },
    traits: {
      imagination: isShaman ? nextInt(state, 6, 9) : nextInt(state, 3, 7),
      awareness: nextInt(state, 4, 8),
      selfReflection: isShaman ? nextInt(state, 6, 9) : nextInt(state, 2, 6),
      rationality: isShaman ? nextInt(state, 6, 9) : nextInt(state, 3, 7),
      bravery: isShaman ? nextInt(state, 5, 8) : nextInt(state, 3, 8)
    },
    domainExperience: domainExp,
    witnessedEvents: [],
    eggExposure: createEmptyEggExposure(),
    dietExposure: {},
    preferredFoodTags: [],
    requiredFoodTags: [],
    equipment: createEmptyEquipment(),
    activeBuffs: [],
    growthProgress: isHatchling ? 0 : 100,
    carriedRations: [],
    cargo: createEmptyInventory(),
    carryingEggId: null,
    haulTask: null,
    activity: 'idle',
    sleepingChamberId: null,
    sleepingSlotIndex: null,
    starvingAlerted: false,
    jobDuties: createDefaultJobDuties(),
    assignment: {
      mode: 'idle',
      targetId: null,
      slotIndex: null,
      pinned: false
    },
    location: {
      chamberId: params.chamberId,
      movingToChamberId: null,
      pathQueue: [],
      travelProgress: 0
    }
  };
}

export interface CreateEggOptions {
  nestedSlotIndex?: number | null;
  viableTicksRemaining?: number;
  starterProtected?: boolean;
  guaranteedSex?: CritterSex | null;
  lineageImprint?: EggLineageImprint | null;
  inheritedTraits?: Record<TraitKey, number> | null;
  inheritedSizeOffset?: number;
  parentNames?: [string, string] | null;
}

export function createEggEntity(
  state: GameState,
  caveId: string,
  chamberId: string,
  options: CreateEggOptions = {}
): Egg {
  const id = nextId(state, 'egg');
  return {
    id,
    caveId,
    chamberId,
    nestedSlotIndex: options.nestedSlotIndex ?? null,
    targetNestChamberId: null,
    targetNestSlotIndex: null,
    viableTicksRemaining: options.viableTicksRemaining ?? FLOOR_EGG_VIABLE_TICKS,
    starterProtected: options.starterProtected ?? false,
    guaranteedSex: options.guaranteedSex ?? null,
    lineageImprint: options.lineageImprint ?? null,
    inheritedTraits: options.inheritedTraits ? { ...options.inheritedTraits } : null,
    inheritedSizeOffset: options.inheritedSizeOffset ?? 0,
    parentNames: options.parentNames ?? null,
    progress: 0,
    exposure: createEmptyEggExposure()
  };
}

export interface Day1InitOptions {
  collectedItems: IntroLootId[];
  rescuedCritters: number;
  singeDamage: number;
  emergencyEscaped: boolean;
  lineage?: LineageState;
  retainedAncestralFact?: string | null;
  retainedInscribedFacts?: string[];
  enableTutorial?: boolean;
}

export function initializeDay1CaveState(
  baseState: GameState,
  options: Day1InitOptions
): GameState {
  const lineage: LineageState = options.lineage
    ? JSON.parse(JSON.stringify(options.lineage))
    : JSON.parse(JSON.stringify(baseState.lineage));

  if (
    options.retainedAncestralFact &&
    !lineage.ancestralFacts.includes(options.retainedAncestralFact)
  ) {
    lineage.ancestralFacts.push(options.retainedAncestralFact);
  }

  const tutorialEnabled =
    options.enableTutorial !== undefined
      ? options.enableTutorial
      : lineage.generation === 1 && (baseState.tutorial?.enabled ?? true);

  const state: GameState = {
    ...createTitleGameState(baseState.rngSeed),
    phase: 'playing',
    nextIdCounter: baseState.nextIdCounter + 1,
    tick: 0,
    day: 1,
    speed: 0,
    activeView: 'cave',
    activeCaveId: 'cave_main',
    lineage,
    tutorial: createInitialTutorialState(tutorialEnabled)
  };

  for (const ancestralFact of lineage.ancestralFacts) {
    unlockFactIfMissing(state, ancestralFact);
  }
  if (options.retainedInscribedFacts && options.retainedInscribedFacts.length > 0) {
    for (const factId of options.retainedInscribedFacts) {
      if (!lineage.ancestralFacts.includes(factId)) {
        lineage.ancestralFacts.push(factId);
      }
      unlockFactIfMissing(state, factId);
    }
  }

  const caveId = 'cave_main';
  const starterChamberId = 'chamber_starter';
  const starterSlot = createChamberSlot(0, 'makeshift_stash');

  // Baseline Day 1 survival rations & tiny starter stone/clay scraps
  addItemCount(starterSlot.stored, 'grubs', BASELINE_SURVIVAL_GRUBS);
  addItemCount(starterSlot.stored, 'stone', 2);
  addItemCount(starterSlot.stored, 'clay', 1);

  const starterChamber: Chamber = {
    id: starterChamberId,
    name: t('sim.factory.starterChamber'),
    size: 'small',
    pos: { ...STARTER_CHAMBER_POS },
    excavated: true,
    digProgress: 100,
    expandingToLarge: false,
    expandProgress: 0,
    slots: [starterSlot],
    component: 'makeshift_stash',
    workProgress: 0,
    floorPile: createEmptyInventory(),
    spoilProgress: 0,
    env: {
      heat: 15,
      light: 25,
      smoke: 0,
      materialInfluence: {},
      elementalTag: 'none'
    }
  };

  const romanGen =
    lineage.generation > 1 ? t('sim.factory.caveGenSuffix', { gen: lineage.generation }) : '';
  const cave: Cave = {
    id: caveId,
    name: t('sim.factory.caveName', { genSuffix: romanGen }),
    worldNodeId: 'world_home_cave',
    surfacePos: { ...SURFACE_POS },
    metrics: {
      visibility: 12,
      wealth: 0,
      reputation: 0
    },
    stockpiles: createEmptyInventory(),
    safeStockpiles: createEmptyInventory(),
    storageUsedBulk: 0,
    storageCapBulk: 110,
    forageFilter: [...ALL_FORAGE_CATEGORIES],
    shamanForageAutoPilot: false,
    autoForageThresholdDays: DEFAULT_AUTO_FORAGE_THRESHOLD_DAYS,
    foodReserveDays: 3,
    breedingEnabled: true,
    revealedToOutsiders: false,
    lastRaidCheckDay: 0,
    lastRaidDay: -99,
    inscribedTablets: [],
    activeModifiers: [],
    foodLedger: {
      producedToday: 0,
      consumedToday: 0,
      spoiledToday: 0,
      projectedNetPerDay: 0
    },
    chambers: {
      [starterChamberId]: starterChamber
    },
    connections: {
      conn_entrance: {
        id: 'conn_entrance',
        fromId: 'SURFACE',
        toId: starterChamberId,
        enhancements: []
      }
    },
    pockets: generateGeologicalPockets(state),
    guests: [],
    notionTransfers: []
  };

  updatePocketVisibility(cave);
  state.caves[caveId] = cave;

  // Spawn starting Founding Shaman (carrying 1 mandatory egg)
  const shamanHealth = Math.max(25, 100 - options.singeDamage);
  const shaman = createCritterEntity(state, {
    caveId,
    chamberId: starterChamberId,
    role: 'shaman',
    health: shamanHealth,
    isFoundingShaman: true
  });
  state.critters[shaman.id] = shaman;
  const oppositeOfShaman: CritterSex = shaman.sex === 'male' ? 'female' : 'male';

  // Mandatory starting egg (starterProtected + guaranteed opposite sex of Founding Shaman)
  const firstEgg = createEggEntity(state, caveId, starterChamberId, {
    starterProtected: true,
    guaranteedSex: oppositeOfShaman
  });
  state.eggs[firstEgg.id] = firstEgg;

  // Apply rescued critters (from Trapped Adult Critter — guaranteed opposite sex of Founding Shaman)
  let totalRescued = options.rescuedCritters;
  for (const item of options.collectedItems) {
    if (item === 'trapped_critter' && totalRescued === 0) {
      totalRescued += 1;
    }
  }

  for (let i = 0; i < totalRescued; i++) {
    const worker = createCritterEntity(state, {
      caveId,
      chamberId: starterChamberId,
      role: 'worker',
      sex: i === 0 ? oppositeOfShaman : undefined
    });
    state.critters[worker.id] = worker;
  }

  // Apply grabbed loot items
  for (const item of options.collectedItems) {
    switch (item) {
      case 'extra_eggs': {
        const e1 = createEggEntity(state, caveId, starterChamberId, { starterProtected: true });
        const e2 = createEggEntity(state, caveId, starterChamberId, { starterProtected: true });
        state.eggs[e1.id] = e1;
        state.eggs[e2.id] = e2;
        break;
      }
      case 'draconic_tablet': {
        state.progression.tablets['tablet_1'] = { found: true, decodedProgress: 0 };
        break;
      }
      case 'inscribed_tablet': {
        // Inscribed facts are already merged via options.retainedInscribedFacts when carried from a fallen cave
        break;
      }
      case 'grub_spores': {
        addItemCount(starterSlot.stored, 'grubs', GRUB_SPORES_BONUS_GRUBS);
        unlockFactIfMissing(state, 'grub_farm');
        break;
      }
      case 'ember_jar': {
        addItemCount(starterSlot.stored, 'wood', EMBER_JAR_BONUS_WOOD);
        unlockFactIfMissing(state, 'fire_pit');
        break;
      }
      case 'shiny_trinkets': {
        addItemCount(starterSlot.stored, 'copper', SHINY_TRINKETS_COPPER);
        addItemCount(starterSlot.stored, 'gold', SHINY_TRINKETS_GOLD);
        unlockFactIfMissing(state, 'treasure_horde');
        break;
      }
      case 'trapped_critter':
        break;
    }
  }

  // Organic Day 1 opening Notions
  sparkNotionIfMissing(state, 'hide_the_door', shaman.id);
  if (!state.progression.facts.includes('grub_farm')) {
    sparkNotionIfMissing(state, 'foraging_paths', shaman.id);
  } else {
    sparkNotionIfMissing(state, 'tall_folk_noise', shaman.id);
  }

  syncCaveStockpiles(cave, state.critters);
  state.selectedEntity = { type: 'chamber', id: starterChamberId };
  stepTutorialMilestones(state);

  if (options.emergencyEscaped) {
    addLog(
      state,
      'warning',
      t('sim.factory.arrivalEmergency', { shaman: shaman.name })
    );
  } else {
    addLog(
      state,
      'good',
      t('sim.factory.arrivalClean', { shaman: shaman.name })
    );
  }

  if (options.retainedAncestralFact) {
    const factName =
      FACT_CATALOG[options.retainedAncestralFact]?.name ?? options.retainedAncestralFact;
    addLog(
      state,
      'discovery',
      t('sim.factory.ancestralMemory', {
        gen: lineage.generation,
        shaman: shaman.name,
        fact: factName
      })
    );
  }

  return state;
}
