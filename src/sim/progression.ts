import {
  APPRENTICE_MENTOR_PONDER_BONUS,
  DEFAULT_MAX_NOTIONS,
  DEFAULT_TABLET_DECODE_TICKS
} from '../data/constants';
import { itemHasTag } from '../data/items';
import * as ProgressionData from '../data/progression';
import {
  FACT_CATALOG,
  NOTION_CATALOG,
  NotionDefinition,
  NotionTriggerType
} from '../data/progression';
import { t } from '../data/strings';
import {
  Cave,
  ChamberSlot,
  CognitiveDomain,
  Critter,
  CritterNotion,
  GameState
} from '../types/state';
import {
  addLog,
  sparkNotionForCritter,
  sparkNotionIfMissing,
  unlockFactIfMissing,
  wipeNotionFromAllCritters
} from './factory';
import { sumFoodCount, sumTreasureCount } from './resources';
import { nextId, nextRandom, pickWeighted } from './rng';
import {
  addDomainExperience,
  getEffectiveDomainSkill,
  getEffectiveTrait
} from './stats';

export {
  sparkNotionForCritter,
  sparkNotionIfMissing,
  unlockFactIfMissing,
  wipeNotionFromAllCritters
};

function hasOpenNotionSlot(critter: Critter): boolean {
  return (critter.notions?.length ?? 0) < (critter.maxNotions ?? DEFAULT_MAX_NOTIONS);
}

function critterHoldsNotionDef(critter: Critter, defId: string): boolean {
  return (critter.notions ?? []).some((n) => n.defId === defId);
}

interface TabletDefCompat {
  id: string;
  name: string;
  description: string;
  decodeTicks: number;
  unlocksFactId: string;
}

const FALLBACK_TABLETS: Record<string, TabletDefCompat> = {
  tablet_1: {
    id: 'tablet_1',
    get name() {
      return t('sim.progression.fallbackTablet1.name');
    },
    get description() {
      return t('sim.progression.fallbackTablet1.desc');
    },
    decodeTicks: 420,
    unlocksFactId: 'draconic_lore_1'
  },
  tablet_2: {
    id: 'tablet_2',
    get name() {
      return t('sim.progression.fallbackTablet2.name');
    },
    get description() {
      return t('sim.progression.fallbackTablet2.desc');
    },
    decodeTicks: 520,
    unlocksFactId: 'draconic_lore_2'
  },
  tablet_3: {
    id: 'tablet_3',
    get name() {
      return t('sim.progression.fallbackTablet3.name');
    },
    get description() {
      return t('sim.progression.fallbackTablet3.desc');
    },
    decodeTicks: 640,
    unlocksFactId: 'draconic_incubation'
  }
};

function getTabletCatalog(): Record<string, TabletDefCompat> {
  const exported = (
    ProgressionData as unknown as { TABLET_CATALOG?: Record<string, TabletDefCompat> }
  ).TABLET_CATALOG;
  return exported ?? FALLBACK_TABLETS;
}

export function getNotionDef(defId: string): NotionDefinition | null {
  return NOTION_CATALOG[defId] ?? null;
}

export function getTabletDef(tabletId: string): TabletDefCompat | null {
  const catalog = getTabletCatalog();
  return catalog[tabletId] ?? FALLBACK_TABLETS[tabletId] ?? null;
}

export function hasFact(state: GameState, factId: string): boolean {
  return state.progression.facts.includes(factId);
}

export function isNotionAvailableToSpark(
  state: GameState,
  def: NotionDefinition,
  cave?: Cave | null
): boolean {
  if (!def.isFlawed && def.unlocksFactId && state.progression.facts.includes(def.unlocksFactId)) {
    return false;
  }
  if (def.isFlawed && (state.progression.siftedNotionIds ?? []).includes(def.id)) {
    return false;
  }
  if (def.requiredFacts && def.requiredFacts.length > 0) {
    for (const reqFactId of def.requiredFacts) {
      if (!state.progression.facts.includes(reqFactId)) {
        return false;
      }
    }
  }
  const activeCave = cave ?? state.caves[state.activeCaveId] ?? null;
  if (def.requiredBuiltComponents && def.requiredBuiltComponents.length > 0) {
    if (!activeCave) return false;
    const chambers = Object.values(activeCave.chambers);
    for (const reqComp of def.requiredBuiltComponents) {
      const hasBuilt = chambers.some(
        (ch) =>
          ch.excavated &&
          ch.slots.some((s) => s.component === reqComp && !s.buildingComponent)
      );
      if (!hasBuilt) return false;
    }
  }
  if (def.requiresLargeChamber) {
    if (!activeCave) return false;
    const hasLarge = Object.values(activeCave.chambers).some(
      (ch) => ch.excavated && ch.size === 'large'
    );
    if (!hasLarge) return false;
  }
  if (
    Object.values(state.progression.activeIdeas).some((idea) => {
      if (idea.defId === def.id) return true;
      if (!def.isFlawed && def.unlocksFactId) {
        const queuedDef = NOTION_CATALOG[idea.defId];
        return Boolean(queuedDef && !queuedDef.isFlawed && queuedDef.unlocksFactId === def.unlocksFactId);
      }
      return false;
    })
  ) {
    return false;
  }
  return true;
}

/**
 * Probability that an imaginative leap in `domain` produces a flawed misconception rather than
 * a valid Notion. High innate `rationality` and relevant 10-domain `domainExperience` sharply
 * reduce flawed hunches.
 */
export function computeFlawedImaginationChance(
  critter: Critter,
  domain: CognitiveDomain = 'crafting',
  cave?: Cave | null
): number {
  const rationality = getEffectiveTrait(critter, 'rationality', cave);
  const domainSkill = getEffectiveDomainSkill(critter, domain);
  const grounding = rationality * 6 + domainSkill * 0.55;
  return Number(Math.max(0.03, Math.min(0.65, 0.68 - grounding * 0.0085)).toFixed(4));
}

/**
 * Cognitive Mechanism 1 — Direct Observation (`awareness`):
 * Called immediately when a critter witnesses a live task or challenge (`witnessTag`).
 * Unsparked experiences remain in `critter.witnessedEvents` (`reflected: false`) for Reflection.
 */
export function trySparkNotionFromObservation(
  state: GameState,
  critter: Critter,
  witnessTag: string
): boolean {
  if (critter.needs.health <= 0) return false;
  if (!hasOpenNotionSlot(critter)) return false;
  const cave = state.caves[critter.caveId];

  const matching = Object.values(NOTION_CATALOG).filter((def) => {
    if (def.isFlawed) return false;
    if (!isNotionAvailableToSpark(state, def, cave)) return false;
    if (critterHoldsNotionDef(critter, def.id)) return false;
    const byWitness = def.witnessTags?.includes(witnessTag) ?? false;
    const byTrigger = def.triggers?.includes(witnessTag as NotionTriggerType) ?? false;
    return byWitness || byTrigger;
  });

  if (matching.length === 0) return false;

  const awareness = getEffectiveTrait(critter, 'awareness', cave);
  const obsChance = Math.min(0.85, 0.08 + awareness * 0.052);
  if (nextRandom(state) > obsChance) {
    return false;
  }

  const weighted = matching.map((def) => ({
    def,
    weight: Math.max(
      0.2,
      (def.baseWeight ?? 1) + awareness * (def.traitWeights?.awareness ?? 0.4) * 0.35
    )
  }));

  const picked = pickWeighted(state, weighted);
  if (sparkNotionForCritter(state, critter, picked.def.id, 'observation')) {
    addLog(
      state,
      'discovery',
      t('sim.progression.logObserved', { name: critter.name, notion: picked.def.name }),
      {
        title: t('sim.progression.observedTitle', { notion: picked.def.name }),
        detail: t('sim.progression.observedDetail', {
          desc: picked.def.description,
          domain: picked.def.primaryDomain ?? 'arcane',
          ticks: picked.def.ponderTicks
        }),
        focusEntity: { type: 'critter', id: critter.id, label: critter.name },
        openModal: 'mind'
      }
    );
    return true;
  }
  return false;
}

/**
 * Cognitive Mechanism 2 — Downtime Reflection (`selfReflection`):
 * During idle/resting downtime, a critter reflects on an unreflected `witnessedEvent`
 * for a second chance to crystallize a valid Notion from lived memory.
 */
export function stepCritterReflection(state: GameState, critter: Critter): boolean {
  if (critter.needs.health <= 0) return false;
  if (!hasOpenNotionSlot(critter)) return false;
  const unreflected = critter.witnessedEvents.find((ev) => !ev.reflected);
  if (!unreflected) return false;

  unreflected.reflected = true;
  const cave = state.caves[critter.caveId];
  const selfReflection = getEffectiveTrait(critter, 'selfReflection', cave);
  const domainSkill = getEffectiveDomainSkill(critter, unreflected.domain);

  const matching = Object.values(NOTION_CATALOG).filter((def) => {
    if (def.isFlawed) return false;
    if (!isNotionAvailableToSpark(state, def, cave)) return false;
    if (critterHoldsNotionDef(critter, def.id)) return false;
    const tagMatch =
      (def.witnessTags?.includes(unreflected.tag) ?? false) ||
      (def.triggers?.includes(unreflected.tag as NotionTriggerType) ?? false);
    const domainMatch = def.primaryDomain === unreflected.domain;
    return tagMatch || domainMatch;
  });

  if (matching.length === 0) return false;

  const reflChance = Math.min(0.88, 0.1 + selfReflection * 0.062 + domainSkill * 0.004);
  if (nextRandom(state) > reflChance) {
    return false;
  }

  const weighted = matching.map((def) => {
    const exactTag =
      (def.witnessTags?.includes(unreflected.tag) ?? false) ||
      (def.triggers?.includes(unreflected.tag as NotionTriggerType) ?? false);
    return {
      def,
      weight: Math.max(
        0.2,
        (def.baseWeight ?? 1) * (exactTag ? 2.2 : 0.85) +
          selfReflection * (def.traitWeights?.selfReflection ?? 0.35) * 0.4
      )
    };
  });

  const picked = pickWeighted(state, weighted);
  if (sparkNotionForCritter(state, critter, picked.def.id, 'reflection')) {
    addLog(
      state,
      'discovery',
      t('sim.progression.logReflected', { name: critter.name, notion: picked.def.name }),
      {
        title: t('sim.progression.reflectedTitle', { notion: picked.def.name }),
        detail: t('sim.progression.reflectedDetail', {
          memory: unreflected.summary,
          desc: picked.def.description
        }),
        focusEntity: { type: 'critter', id: critter.id, label: critter.name },
        openModal: 'mind'
      }
    );
    return true;
  }
  return false;
}

/**
 * Cognitive Mechanism 3 — Domain-Grounded Imagination (`imagination` tempered by `rationality` + `domainExperience`):
 * Conceptualizes a hypothetical Notion; low rationality and low domain expertise risk sparking
 * a flawed misconception (`isFlawed: true`) that must be sifted in the Shaman's Workshop.
 */
export function trySparkImaginedNotion(
  state: GameState,
  critter: Critter,
  preferredDomain?: CognitiveDomain
): { sparked: boolean; defId: string | null; isFlawed: boolean } {
  if (critter.needs.health <= 0 || !hasOpenNotionSlot(critter)) {
    return { sparked: false, defId: null, isFlawed: false };
  }
  const cave = state.caves[critter.caveId];
  const imagination = getEffectiveTrait(critter, 'imagination', cave);

  const validCandidates = Object.values(NOTION_CATALOG).filter(
    (def) =>
      !def.isFlawed &&
      isNotionAvailableToSpark(state, def, cave) &&
      !critterHoldsNotionDef(critter, def.id) &&
      (!preferredDomain || def.primaryDomain === preferredDomain)
  );
  const flawedCandidates = Object.values(NOTION_CATALOG).filter(
    (def) =>
      Boolean(def.isFlawed) &&
      isNotionAvailableToSpark(state, def, cave) &&
      !critterHoldsNotionDef(critter, def.id) &&
      (!preferredDomain || def.primaryDomain === preferredDomain)
  );

  if (validCandidates.length === 0 && flawedCandidates.length === 0) {
    return { sparked: false, defId: null, isFlawed: false };
  }

  // Pick domain context from a candidate valid notion (or flawed fallback)
  const validPick =
    validCandidates.length > 0
      ? pickWeighted(
          state,
          validCandidates.map((def) => ({
            def,
            weight: Math.max(
              0.2,
              (def.baseWeight ?? 1) + imagination * (def.traitWeights?.imagination ?? 0.5) * 0.45
            )
          }))
        ).def
      : null;

  const domain: CognitiveDomain =
    preferredDomain ??
    validPick?.primaryDomain ??
    flawedCandidates[0]?.primaryDomain ??
    'crafting';

  const flawedChance = computeFlawedImaginationChance(critter, domain, cave);
  const domainFlawedPool = flawedCandidates.filter((d) => d.primaryDomain === domain);
  const activeFlawedPool = domainFlawedPool.length > 0 ? domainFlawedPool : flawedCandidates;

  const rollFlawed =
    activeFlawedPool.length > 0 && (validPick === null || nextRandom(state) <= flawedChance);

  if (rollFlawed) {
    const flawedPick = pickWeighted(
      state,
      activeFlawedPool.map((def) => ({
        def,
        weight: Math.max(0.2, def.baseWeight ?? 0.7)
      }))
    ).def;

    if (sparkNotionForCritter(state, critter, flawedPick.id, 'imagination')) {
      addLog(
        state,
        'discovery',
        t('sim.progression.logWildHunch', { name: critter.name, notion: flawedPick.name }),
        {
          title: t('sim.progression.wildHunchTitle', { notion: flawedPick.name }),
          detail: t('sim.progression.wildHunchDetail', { desc: flawedPick.description }),
          focusEntity: { type: 'critter', id: critter.id, label: critter.name },
          openModal: 'mind'
        }
      );
      return { sparked: true, defId: flawedPick.id, isFlawed: true };
    }
  } else if (validPick) {
    if (sparkNotionForCritter(state, critter, validPick.id, 'imagination')) {
      addLog(
        state,
        'discovery',
        t('sim.progression.logImagined', { name: critter.name, notion: validPick.name }),
        {
          title: t('sim.progression.imaginedTitle', { notion: validPick.name }),
          detail: t('sim.progression.imaginedDetail', {
            desc: validPick.description,
            domain: validPick.primaryDomain ?? 'crafting',
            ticks: validPick.ponderTicks
          }),
          focusEntity: { type: 'critter', id: critter.id, label: critter.name },
          openModal: 'mind'
        }
      );
      return { sparked: true, defId: validPick.id, isFlawed: false };
    }
  }

  return { sparked: false, defId: null, isFlawed: false };
}

/**
 * Promotes a sparked Notion strictly from `state.critters[shamanId].notions` into an active
 * Idea queued for pondering in the Shaman's Workshop.
 * Accepts either the Notion instance `id` (e.g. 'notion_102') or `defId` (e.g. 'grub_farm').
 */
export function promoteNotionToIdea(
  state: GameState,
  shamanId: string,
  notionId: string
): { ok: true; ideaId: string } | { ok: false; error: string } {
  const shaman = state.critters[shamanId];
  if (!shaman || shaman.needs.health <= 0 || shaman.role !== 'shaman') {
    return { ok: false, error: t('sim.progression.errorOnlyShaman') };
  }
  if (!Array.isArray(shaman.notions)) {
    shaman.notions = [];
  }

  let idx = shaman.notions.findIndex((n) => n.id === notionId);
  if (idx < 0) {
    idx = shaman.notions.findIndex((n) => n.defId === notionId);
  }

  if (idx < 0) {
    const existingIdea = Object.entries(state.progression.activeIdeas).find(
      ([id, idea]) => id === notionId || idea.defId === notionId
    );
    if (existingIdea) {
      return { ok: false, error: t('sim.progression.errorAlreadyPondering') };
    }
    return { ok: false, error: t('sim.progression.errorNotionNotFound', { name: shaman.name }) };
  }

  const notion = shaman.notions[idx];
  const def = NOTION_CATALOG[notion.defId];
  if (!def) {
    return { ok: false, error: t('sim.progression.errorUnknownNotionDef', { defId: notion.defId }) };
  }

  if (!def.isFlawed && def.unlocksFactId && state.progression.facts.includes(def.unlocksFactId)) {
    shaman.notions.splice(idx, 1);
    return { ok: false, error: t('sim.progression.errorAlreadyFact', { name: def.name }) };
  }

  if (def.isFlawed && (state.progression.siftedNotionIds ?? []).includes(def.id)) {
    shaman.notions.splice(idx, 1);
    return { ok: false, error: t('sim.progression.errorAlreadySifted', { name: def.name }) };
  }

  const alreadyQueued = Object.values(state.progression.activeIdeas).some((idea) => {
    if (idea.defId === notion.defId) return true;
    if (!def.isFlawed && def.unlocksFactId) {
      const qDef = NOTION_CATALOG[idea.defId];
      return Boolean(qDef && !qDef.isFlawed && qDef.unlocksFactId === def.unlocksFactId);
    }
    return false;
  });
  if (alreadyQueued) {
    shaman.notions.splice(idx, 1);
    return { ok: false, error: t('sim.progression.errorAlreadyQueuedIdea', { name: def.name }) };
  }

  const ideaId = nextId(state, 'idea');

  const [removedNotion] = shaman.notions.splice(idx, 1);
  state.progression.activeIdeas[ideaId] = {
    defId: notion.defId,
    progress: 0,
    requiredProgress: Math.max(1, def.ponderTicks),
    assignedShamanId: shamanId,
    originalNotion: { ...removedNotion }
  };

  addLog(
    state,
    'info',
    t('sim.progression.logQueuedIdea', { shaman: shaman.name, notion: def.name })
  );
  return { ok: true, ideaId };
}

function findShamanForRestoredNotion(
  state: GameState,
  preferredShamanId: string | null
): Critter | null {
  const preferred = preferredShamanId ? state.critters[preferredShamanId] : undefined;
  if (
    preferred &&
    preferred.caveId === state.activeCaveId &&
    preferred.needs.health > 0 &&
    preferred.role === 'shaman' &&
    hasOpenNotionSlot(preferred)
  ) {
    return preferred;
  }
  return (
    Object.values(state.critters).find(
      (c) =>
        c.caveId === state.activeCaveId &&
        c.needs.health > 0 &&
        c.role === 'shaman' &&
        hasOpenNotionSlot(c)
    ) ?? null
  );
}

/**
 * Returns true if a living Shaman in the active cave has an open contemplation slot to receive
 * a cancelled unstarted Idea back.
 */
export function canRestoreCancelledIdea(
  state: GameState,
  preferredShamanId: string | null
): boolean {
  return findShamanForRestoredNotion(state, preferredShamanId) !== null;
}

/**
 * Cancels an Active Idea from the Workshop queue ONLY if no progress has accumulated yet,
 * restoring the Notion back into a living Shaman's contemplation slots.
 */
export function cancelActiveIdea(
  state: GameState,
  ideaId: string
): { ok: true; defId: string; restoredToShamanId: string } | { ok: false; error: string } {
  const idea = state.progression.activeIdeas[ideaId];
  if (!idea) {
    return { ok: false, error: t('sim.progression.errorIdeaNotFound') };
  }
  if (idea.progress > 0) {
    return { ok: false, error: t('sim.progression.errorCancelInProgress') };
  }

  const targetShaman = findShamanForRestoredNotion(state, idea.assignedShamanId);
  if (!targetShaman) {
    return { ok: false, error: t('sim.progression.errorCancelNoSlot') };
  }

  if (!Array.isArray(targetShaman.notions)) {
    targetShaman.notions = [];
  }
  const alreadyHeld = targetShaman.notions.some((n) => n.defId === idea.defId);
  if (!alreadyHeld) {
    const restored: CritterNotion = idea.originalNotion
      ? { ...idea.originalNotion }
      : {
          id: nextId(state, 'notion'),
          defId: idea.defId,
          discoveredTick: state.tick,
          source: 'observation',
          sparkedByCritterId: targetShaman.id
        };
    targetShaman.notions.push(restored);
  }

  delete state.progression.activeIdeas[ideaId];
  const def = NOTION_CATALOG[idea.defId];
  addLog(
    state,
    'info',
    t('sim.progression.logCancelledIdea', {
      shaman: targetShaman.name,
      notion: def?.name ?? idea.defId
    })
  );
  return { ok: true, defId: idea.defId, restoredToShamanId: targetShaman.id };
}

/**
 * Moves an Active Idea one position up or down in the Workshop queue while preserving
 * accumulated progress across all queued Ideas.
 */
export function reorderActiveIdea(
  state: GameState,
  ideaId: string,
  direction: 'up' | 'down'
): { ok: true } | { ok: false; error: string } {
  const entries = Object.entries(state.progression.activeIdeas);
  const idx = entries.findIndex(([id]) => id === ideaId);
  if (idx < 0) {
    return { ok: false, error: t('sim.progression.errorIdeaNotFound') };
  }

  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= entries.length) {
    return { ok: true };
  }

  [entries[idx], entries[targetIdx]] = [entries[targetIdx], entries[idx]];
  const reordered: typeof state.progression.activeIdeas = {};
  for (const [id, idea] of entries) {
    reordered[id] = idea;
  }
  state.progression.activeIdeas = reordered;
  return { ok: true };
}

/**
 * Dismisses a Notion from a Shaman's contemplation slots without pondering it,
 * immediately freeing that slot for new notions or transfers.
 */
export function dismissShamanNotion(
  state: GameState,
  shamanId: string,
  notionId: string
): { ok: true; defId: string } | { ok: false; error: string } {
  const shaman = state.critters[shamanId];
  if (!shaman || shaman.needs.health <= 0 || shaman.role !== 'shaman') {
    return { ok: false, error: t('sim.progression.errorShamanUnavailable') };
  }
  if (!Array.isArray(shaman.notions)) {
    shaman.notions = [];
  }

  let idx = shaman.notions.findIndex((n) => n.id === notionId);
  if (idx < 0) {
    idx = shaman.notions.findIndex((n) => n.defId === notionId);
  }
  if (idx < 0) {
    return { ok: false, error: t('sim.progression.errorDismissNotFound', { name: shaman.name }) };
  }

  const [removed] = shaman.notions.splice(idx, 1);
  const def = NOTION_CATALOG[removed.defId];
  addLog(
    state,
    'info',
    t('sim.progression.logDismissed', {
      shaman: shaman.name,
      notion: def?.name ?? removed.defId
    }),
    {
      title: t('sim.progression.dismissedTitle', { notion: def?.name ?? removed.defId }),
      detail: t('sim.progression.dismissedDetail', {
        shaman: shaman.name,
        notion: def?.name ?? removed.defId
      }),
      focusEntity: { type: 'critter', id: shaman.id, label: shaman.name },
      openModal: 'mind'
    }
  );
  return { ok: true, defId: removed.defId };
}

/**
 * Selects a recovered Draconic Tablet as the active translation target in the Shaman's Workshop.
 */
export function startTabletDecoding(
  state: GameState,
  tabletId: string
): { ok: true } | { ok: false; error: string } {
  const tabletState = state.progression.tablets[tabletId];
  const tabletDef = getTabletDef(tabletId);

  if (!tabletState || !tabletDef) {
    return { ok: false, error: t('sim.progression.errorUnknownTablet') };
  }
  if (!tabletState.found) {
    return { ok: false, error: t('sim.progression.errorTabletNotFound', { name: tabletDef.name }) };
  }
  if (
    tabletState.decodedProgress >= 100 ||
    state.progression.facts.includes(tabletDef.unlocksFactId)
  ) {
    return { ok: false, error: t('sim.progression.errorTabletDecoded', { name: tabletDef.name }) };
  }

  state.progression.activeTabletId = tabletId;
  addLog(
    state,
    'info',
    t('sim.progression.logTabletSet', { name: tabletDef.name })
  );
  return { ok: true };
}

function selectUndecodedFoundTabletId(state: GameState): string | null {
  const preferred = state.progression.activeTabletId;
  if (preferred) {
    const prefState = state.progression.tablets[preferred];
    if (prefState && prefState.found && prefState.decodedProgress < 100) {
      return preferred;
    }
  }

  for (const [tabId, tab] of Object.entries(state.progression.tablets)) {
    if (tab.found && tab.decodedProgress < 100) {
      return tabId;
    }
  }
  return null;
}

function pruneAlreadyUnlockedActiveIdeas(state: GameState): void {
  const sifted = state.progression.siftedNotionIds ?? [];
  for (const [ideaId, idea] of Object.entries(state.progression.activeIdeas)) {
    const def = NOTION_CATALOG[idea.defId];
    if (!def) continue;
    if (!def.isFlawed && def.unlocksFactId && state.progression.facts.includes(def.unlocksFactId)) {
      delete state.progression.activeIdeas[ideaId];
    } else if (def.isFlawed && sifted.includes(def.id)) {
      delete state.progression.activeIdeas[ideaId];
    }
  }
}

export function hasPendingWorkshopWork(state: GameState): boolean {
  pruneAlreadyUnlockedActiveIdeas(state);
  if (Object.keys(state.progression.activeIdeas).length > 0) {
    return true;
  }
  return selectUndecodedFoundTabletId(state) !== null;
}

/**
 * Advances active Idea pondering (including sifting out flawed Notions!) or Draconic Tablet
 * decoding when no activeIdeas remain, for a `role === 'shaman'` critter working at `shaman_workshop`.
 */
export function advanceWorkshopWork(
  state: GameState,
  shaman: Critter,
  slot: ChamberSlot,
  envWorkMult: number,
  coWorkerBonusMult = 1
): boolean {
  if (shaman.role !== 'shaman') return false;
  pruneAlreadyUnlockedActiveIdeas(state);

  const cave = state.caves[shaman.caveId];
  const imag = getEffectiveTrait(shaman, 'imagination', cave);
  const refl = getEffectiveTrait(shaman, 'selfReflection', cave);
  const rat = getEffectiveTrait(shaman, 'rationality', cave);

  const holdsStaff = Boolean(
    (shaman.equipment.mainHand && itemHasTag(shaman.equipment.mainHand, 'staff')) ||
      (shaman.equipment.offHand && itemHasTag(shaman.equipment.offHand, 'staff'))
  );
  const staffMult = holdsStaff ? 1.15 : 1;

  const mentalScale = 0.45 + (imag + refl + rat * 0.5) / 22;
  let effectiveDelta = Math.max(0.1, mentalScale * envWorkMult * staffMult * coWorkerBonusMult);
  addDomainExperience(shaman, 'arcane', 0.04);

  const ideaEntries = Object.entries(state.progression.activeIdeas);
  if (ideaEntries.length > 0) {
    const [ideaId, idea] = ideaEntries[0];
    const notionDef = NOTION_CATALOG[idea.defId];

    // High-rationality Shamans sift flawed misconceptions noticeably faster
    if (notionDef?.isFlawed) {
      effectiveDelta *= 1 + rat * 0.05;
    }

    idea.assignedShamanId = shaman.id;
    idea.progress = Math.min(idea.requiredProgress, idea.progress + effectiveDelta);
    slot.workProgress = Math.min(
      100,
      (idea.progress / Math.max(1, idea.requiredProgress)) * 100
    );

    if (idea.progress >= idea.requiredProgress) {
      delete state.progression.activeIdeas[ideaId];
      slot.workProgress = 0;

      if (notionDef?.isFlawed) {
        if (!state.progression.siftedNotionIds) {
          state.progression.siftedNotionIds = [];
        }
        if (!state.progression.siftedNotionIds.includes(notionDef.id)) {
          state.progression.siftedNotionIds.push(notionDef.id);
        }
        // Wipe matching misconception from all critters and cancel in-flight transfers
        wipeNotionFromAllCritters(state, notionDef.id);

        const targetDomain = notionDef.primaryDomain ?? 'arcane';
        addDomainExperience(shaman, targetDomain, 4.5);
        addDomainExperience(shaman, 'arcane', 2.0);
        pruneAlreadyUnlockedActiveIdeas(state);

        addLog(
          state,
          'discovery',
          t('sim.progression.logSifting', {
            shaman: shaman.name,
            notion: notionDef.name,
            refutation: notionDef.flawedRefutation ?? t('sim.progression.siftingDefaultRefutation'),
            domain: targetDomain
          }),
          {
            title: t('sim.progression.siftingTitle', { notion: notionDef.name }),
            detail: t('sim.progression.siftingDetail', {
              desc: notionDef.description,
              refutation: notionDef.flawedRefutation ?? t('sim.progression.siftingDetailFallback')
            }),
            focusEntity: { type: 'critter', id: shaman.id, label: shaman.name },
            openModal: 'mind'
          }
        );
      } else {
        const factId = notionDef?.unlocksFactId ?? idea.defId;
        pruneAlreadyUnlockedActiveIdeas(state);
        wipeNotionFromAllCritters(state, notionDef?.id ?? idea.defId);
        unlockFactIfMissing(state, factId);
        if (notionDef?.primaryDomain) {
          addDomainExperience(shaman, notionDef.primaryDomain, 3.0);
        }
        const factDef = FACT_CATALOG[factId];
        addLog(
          state,
          'discovery',
          t('sim.progression.logEpiphany', {
            shaman: shaman.name,
            notion: notionDef?.name ?? idea.defId,
            fact: factDef?.name ?? factId
          }),
          {
            title: t('sim.progression.epiphanyTitle', { fact: factDef?.name ?? factId }),
            detail:
              factDef?.description ??
              notionDef?.description ??
              t('sim.progression.epiphanyDefaultDetail'),
            focusEntity: { type: 'critter', id: shaman.id, label: shaman.name },
            openModal: 'mind'
          }
        );
      }
    }
    return true;
  }

  // No activeIdeas remain -> decode a found undecoded Draconic Tablet (preferring activeTabletId)
  const tabletId = selectUndecodedFoundTabletId(state);
  if (!tabletId) {
    slot.workProgress = 0;
    return false;
  }

  state.progression.activeTabletId = tabletId;
  const tabletState = state.progression.tablets[tabletId];
  const tabletDef = getTabletDef(tabletId);
  const decodeTicks = Math.max(1, tabletDef?.decodeTicks ?? DEFAULT_TABLET_DECODE_TICKS);

  tabletState.decodedProgress = Math.min(
    100,
    tabletState.decodedProgress + (100 / decodeTicks) * effectiveDelta
  );
  slot.workProgress = tabletState.decodedProgress;

  if (tabletState.decodedProgress >= 100) {
    tabletState.decodedProgress = 100;
    slot.workProgress = 0;
    if (state.progression.activeTabletId === tabletId) {
      state.progression.activeTabletId = null;
    }

    if (tabletDef?.unlocksFactId) {
      unlockFactIfMissing(state, tabletDef.unlocksFactId);
    }
    const factName =
      (tabletDef && FACT_CATALOG[tabletDef.unlocksFactId]?.name) ??
      tabletDef?.unlocksFactId ??
      t('panels.mind.tabletFallbackLore');
    addLog(
      state,
      'discovery',
      t('sim.progression.logTabletDecoded', {
        shaman: shaman.name,
        tablet: tabletDef?.name ?? tabletId,
        fact: factName
      }),
      {
        title: t('sim.progression.tabletDecodedTitle', { tablet: tabletDef?.name ?? tabletId }),
        detail: t('sim.progression.tabletDecodedDetail', {
          desc: tabletDef?.description ?? '',
          fact: factName
        }),
        focusEntity: { type: 'critter', id: shaman.id, label: shaman.name },
        openModal: 'mind'
      }
    );
  }

  return true;
}

/**
 * Periodic Cognitive Progression Pass:
 * 1. Downtime Reflection (`selfReflection`) over unreflected `witnessedEvents` for resting/idle critters.
 * 2. Contextual observation & anti-soft-lock nudging (`awareness`) + Domain-Grounded Imagination
 *    (`imagination` tempered by `rationality` + 10-domain `domainExperience`, capable of sparking
 *    both valid Notions and flawed misconceptions).
 */
export function stepNotionSparking(state: GameState): void {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return;

  const livingCritters = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  );
  if (livingCritters.length === 0) return;

  const eligibleCritters = livingCritters.filter((c) => hasOpenNotionSlot(c));
  if (eligibleCritters.length === 0) return;

  // 1. Downtime Reflection pass for eligible critters currently resting, sleeping, or idle
  for (const critter of eligibleCritters) {
    const inDowntime =
      critter.activity === 'idle' ||
      critter.activity === 'sleeping_bed' ||
      critter.activity === 'sleeping_floor';
    if (inDowntime && critter.witnessedEvents.some((ev) => !ev.reflected)) {
      if (stepCritterReflection(state, critter)) {
        return;
      }
    }
  }

  // 2. Contextual awareness & imaginative conceptualization pass
  const edibleFood = sumFoodCount(cave.stockpiles, false);
  const isLowFood = edibleFood < 10;
  const unhatchedEggs = Object.values(state.eggs).filter((e) => e.caveId === cave.id).length;
  const hasEggs = unhatchedEggs > 0;
  const hasLitFire = Object.values(cave.chambers).some(
    (ch) =>
      ch.excavated &&
      ch.slots.some((s) => s.component === 'fire_pit' && s.lit && s.fuelBuffer > 0)
  );
  const noLitFire = !hasLitFire;
  const excavatedCount = Object.values(cave.chambers).filter((ch) => ch.excavated).length;
  const hasMultiChamber = excavatedCount >= 2;
  const isHighVisibility = cave.metrics.visibility > 20;
  const hasTreasure = sumTreasureCount(cave.stockpiles) > 0;
  const livingAdults = livingCritters.filter((c) => c.role !== 'hatchling');
  const livingShamans = livingAdults.filter((c) => c.role === 'shaman');
  const needsShamanSuccession =
    livingAdults.length >= 4 ||
    livingShamans.length === 0 ||
    livingShamans.some((s) => s.needs.health < 50) ||
    livingAdults.some((c) => c.role === 'worker' && (c.notionsSparked ?? 0) >= 2);
  void APPRENTICE_MENTOR_PONDER_BONUS;

  const weightedCandidates: Array<{
    def: NotionDefinition;
    weight: number;
    bestCritter: Critter;
    urgent: boolean;
  }> = [];

  for (const def of Object.values(NOTION_CATALOG)) {
    if (def.isFlawed) continue;
    if (!isNotionAvailableToSpark(state, def, cave)) continue;

    const triggers = def.triggers ?? [];
    let contextBoost = 0;
    let urgent = false;

    if (isLowFood && (def.id === 'grub_farm' || triggers.includes('low_food'))) {
      contextBoost += edibleFood <= 4 ? 80 : 50;
      urgent = true;
    }
    if (hasEggs && (def.id === 'egg_nest' || triggers.includes('has_eggs'))) {
      contextBoost += 30;
      urgent = true;
    }
    if (noLitFire && (def.id === 'fire_pit' || triggers.includes('cold_or_dark'))) {
      contextBoost += 24;
    }
    if (
      hasMultiChamber &&
      (def.id === 'large_chambers' || def.id === 'ladders' || triggers.includes('multi_chamber'))
    ) {
      contextBoost += 26;
    }
    if (isHighVisibility && (def.id === 'hide_the_door' || triggers.includes('high_visibility'))) {
      contextBoost += 26;
    }
    if (hasTreasure && (def.id === 'treasure_horde' || triggers.includes('has_treasure'))) {
      contextBoost += 36;
      urgent = true;
    }
    if (
      needsShamanSuccession &&
      (def.id === 'shaman_regalia' || triggers.includes('shaman_succession'))
    ) {
      contextBoost += livingShamans.length === 0 ? 90 : 34;
      urgent = livingShamans.length === 0 || livingShamans.some((s) => s.needs.health < 50);
    }

    if (
      (def.id === 'shaman_regalia' ||
        (triggers.length === 1 && triggers[0] === 'shaman_succession')) &&
      !needsShamanSuccession
    ) {
      continue;
    }

    if (
      (def.id === 'treasure_horde' || (triggers.length === 1 && triggers[0] === 'has_treasure')) &&
      !hasTreasure
    ) {
      continue;
    }
    if ((def.id === 'large_chambers' || def.id === 'ladders') && !hasMultiChamber) {
      continue;
    }

    const tw = {
      imagination: def.traitWeights?.imagination ?? 1,
      awareness: def.traitWeights?.awareness ?? 1,
      selfReflection: def.traitWeights?.selfReflection ?? 1
    };

    let bestCritter: Critter | null = null;
    let bestScore = -1;
    let totalTraitScore = 0;
    let candidateThinkerCount = 0;

    for (const c of eligibleCritters) {
      if (critterHoldsNotionDef(c, def.id)) continue;
      const score =
        getEffectiveTrait(c, 'imagination', cave) * tw.imagination +
        getEffectiveTrait(c, 'awareness', cave) * tw.awareness +
        getEffectiveTrait(c, 'selfReflection', cave) * tw.selfReflection;
      totalTraitScore += score;
      candidateThinkerCount += 1;
      if (score > bestScore) {
        bestScore = score;
        bestCritter = c;
      }
    }

    if (!bestCritter || candidateThinkerCount === 0) continue;

    const avgTraitBoost = (totalTraitScore / candidateThinkerCount) * 0.45;
    const baseWeight = def.baseWeight ?? 3;
    const weight = Math.max(0.5, baseWeight + avgTraitBoost + contextBoost);

    weightedCandidates.push({
      def,
      weight,
      bestCritter,
      urgent
    });
  }

  if (weightedCandidates.length === 0) return;

  const avgMentalSum =
    eligibleCritters.reduce(
      (acc, c) =>
        acc +
        getEffectiveTrait(c, 'imagination', cave) +
        getEffectiveTrait(c, 'awareness', cave) +
        getEffectiveTrait(c, 'selfReflection', cave),
      0
    ) / eligibleCritters.length;
  const mentalFactor = Math.max(0.5, avgMentalSum / 18);
  const hasUrgentNeed = weightedCandidates.some((c) => c.urgent);
  const sparkProbability = Math.min(
    0.9,
    (hasUrgentNeed ? 0.55 : 0.25) * mentalFactor
  );

  if (nextRandom(state) > sparkProbability) return;

  const picked = pickWeighted(state, weightedCandidates);
  const thinker = picked.bestCritter;
  const targetDomain = picked.def.primaryDomain ?? 'crafting';

  // Non-urgent imaginative leaps are tempered by thinker's rationality + domain expertise
  const imagWeight = picked.def.traitWeights?.imagination ?? 0.5;
  if (!picked.urgent && imagWeight >= 0.4) {
    const flawedPool = Object.values(NOTION_CATALOG).filter(
      (d) =>
        d.isFlawed &&
        isNotionAvailableToSpark(state, d, cave) &&
        !critterHoldsNotionDef(thinker, d.id)
    );
    if (flawedPool.length > 0) {
      const flawedChance = computeFlawedImaginationChance(thinker, targetDomain, cave);
      if (nextRandom(state) <= flawedChance) {
        const domainFlawed = flawedPool.filter((d) => d.primaryDomain === targetDomain);
        const chosenFlawed = pickWeighted(
          state,
          (domainFlawed.length > 0 ? domainFlawed : flawedPool).map((d) => ({
            def: d,
            weight: Math.max(0.2, d.baseWeight ?? 0.7)
          }))
        ).def;

        if (sparkNotionForCritter(state, thinker, chosenFlawed.id, 'imagination')) {
          addLog(
            state,
            'discovery',
            t('sim.progression.logWildHunch', { name: thinker.name, notion: chosenFlawed.name })
          );
          return;
        }
      }
    }
  }

  const source = picked.urgent ? 'observation' : 'imagination';
  if (sparkNotionForCritter(state, thinker, picked.def.id, source)) {
    addLog(
      state,
      'discovery',
      t('sim.progression.logSparked', { name: thinker.name, notion: picked.def.name }),
      {
        title: t('sim.progression.observedTitle', { notion: picked.def.name }),
        detail: t('sim.progression.imaginedDetail', {
          desc: picked.def.description,
          domain: picked.def.primaryDomain ?? 'crafting',
          ticks: picked.def.ponderTicks
        }),
        focusEntity: { type: 'critter', id: thinker.id, label: thinker.name },
        openModal: 'mind'
      }
    );
  }
}
