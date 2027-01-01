import { COMPONENT_CATALOG } from '../data/components';
import {
  CLAYWORKS_INSCRIBE_COST,
  DEFAULT_MAX_NOTIONS,
  HUNGER_DRAIN_PER_TICK_ADULT,
  HUNGER_DRAIN_PER_TICK_HATCHLING,
  MAX_CONCURRENT_AUTO_FORAGERS,
  RATION_HUNGER_RESTORE,
  TICKS_PER_DAY
} from '../data/constants';
import { NOTION_CATALOG } from '../data/progression';
import { t } from '../data/strings';
import {
  ALL_JOB_DUTIES,
  ALL_JOB_PRIORITY_KEYS,
  Cave,
  ChamberSlot,
  CognitiveDomain,
  Critter,
  CritterNotion,
  ForageCategoryTag,
  GameState,
  JobDuty,
  JobPriorityKey,
  NotionTransfer
} from '../types/state';
import { addLog } from './factory';
import { findShortestPath } from './graph';
import {
  canCritterAdvanceApprenticeship,
  hasRunnableCraftMaterials,
  isShamanEligibleForNotionTransfer,
  removeCritterFromRaidRallies,
  removeNotionTransfers
} from './invariants';
import { assignCritterToTarget } from './logistics';
import { dispatchSurfaceForage } from './missions';
import { hasPendingWorkshopWork, promoteNotionToIdea } from './progression';
import { getItemCount, hasAnyItems, sumFoodCount } from './resources';
import { nextId } from './rng';
import {
  createDefaultJobDuties,
  getEffectiveDomainSkill,
  getEffectiveTrait,
  hasRecognizableAuthority
} from './stats';

export type CaveJobKind =
  | 'auto_forage'
  | 'dig_chamber'
  | 'expand_chamber'
  | 'build_slot'
  | 'craft_slot'
  | 'workshop_study'
  | 'workshop_heal'
  | 'workshop_apprentice'
  | 'convey_notion'
  | 'receive_notion'
  | 'tend_grub_farm'
  | 'tend_egg_nest';

export interface CaveJob {
  id: string;
  kind: CaveJobKind;
  label: string;
  duty: JobDuty;
  domain: CognitiveDomain;
  chamberId: string; // chamberId or 'SURFACE'
  slotIndex: number | null;
  basePriority: number;
  openSeats: number;
  requiresShaman?: boolean;
  requiresAuthoritativeShaman?: boolean;
  requiresGiftedWorker?: boolean;
  targetShamanId?: string;
  requiredCritterId?: string;
}

export interface FoodReserveSummary {
  totalEdibleMeals: number;
  dailyConsumptionMeals: number;
  remainingDays: number;
  remainingTicks: number;
}

const AUTO_FORAGE_FOOD_CATEGORIES: ForageCategoryTag[] = ['bugs', 'fruit', 'meat', 'herbs'];

export function ensureCritterJobDuties(critter: Critter): Record<JobDuty, boolean> {
  if (!critter.jobDuties) {
    critter.jobDuties = createDefaultJobDuties();
  }
  return critter.jobDuties;
}

export function toggleCritterJobDuty(
  state: GameState,
  critterId: string,
  duty: JobDuty
): boolean {
  const critter = state.critters[critterId];
  if (!critter || critter.needs.health <= 0) return false;
  if (!ALL_JOB_DUTIES.includes(duty)) return false;
  const duties = ensureCritterJobDuties(critter);
  duties[duty] = !duties[duty];

  // If defend duty was disabled, immediately drop this critter out of any active raid rally
  if (duty === 'defend' && !duties.defend) {
    removeCritterFromRaidRallies(state, critter.id, critter.caveId);
    if (critter.activity === 'fighting') {
      critter.activity = 'idle';
    }
  }

  // If an Auto-assigned critter just had their active duty disabled, release them back to idle
  if (!duties[duty] && !critter.assignment.pinned && critter.assignment.mode === 'chamber') {
    assignCritterToTarget(state, critter.id, 'idle');
  }
  return true;
}

export const JOB_PRIORITY_MIN = 1;
export const JOB_PRIORITY_MAX = 150;
export const JOB_PRIORITY_STEP = 5;

export const DEFAULT_JOB_PRIORITIES: Record<JobPriorityKey, number> = {
  self_awaken: 95,
  farm_urgent: 92,
  workshop_study: 90,
  auto_forage: 88,
  build_slot: 86,
  receive_notion: 85,
  dig_chamber: 84,
  craft_slot: 82,
  expand_chamber: 80,
  workshop_heal: 78,
  convey_notion: 76,
  tend_grub_farm: 74,
  workshop_apprentice: 68,
  tend_egg_nest: 64
};

export interface JobPriorityMeta {
  duty: JobDuty;
  icon: string;
  label: string;
  hint: string;
}

export const JOB_PRIORITY_META: Record<JobPriorityKey, JobPriorityMeta> = {
  self_awaken: {
    duty: 'study_heal',
    icon: '🔥',
    get label() {
      return t('job.priority.self_awaken.label');
    },
    get hint() {
      return t('job.priority.self_awaken.hint');
    }
  },
  farm_urgent: {
    duty: 'farm',
    icon: '🍄',
    get label() {
      return t('job.priority.farm_urgent.label');
    },
    get hint() {
      return t('job.priority.farm_urgent.hint');
    }
  },
  workshop_study: {
    duty: 'study_heal',
    icon: '🧠',
    get label() {
      return t('job.priority.workshop_study.label');
    },
    get hint() {
      return t('job.priority.workshop_study.hint');
    }
  },
  auto_forage: {
    duty: 'forage',
    icon: '🌿',
    get label() {
      return t('job.priority.auto_forage.label');
    },
    get hint() {
      return t('job.priority.auto_forage.hint');
    }
  },
  build_slot: {
    duty: 'build_craft',
    icon: '🔨',
    get label() {
      return t('job.priority.build_slot.label');
    },
    get hint() {
      return t('job.priority.build_slot.hint');
    }
  },
  receive_notion: {
    duty: 'study_heal',
    icon: '💭',
    get label() {
      return t('job.priority.receive_notion.label');
    },
    get hint() {
      return t('job.priority.receive_notion.hint');
    }
  },
  dig_chamber: {
    duty: 'dig',
    icon: '⛏',
    get label() {
      return t('job.priority.dig_chamber.label');
    },
    get hint() {
      return t('job.priority.dig_chamber.hint');
    }
  },
  craft_slot: {
    duty: 'build_craft',
    icon: '⚒',
    get label() {
      return t('job.priority.craft_slot.label');
    },
    get hint() {
      return t('job.priority.craft_slot.hint');
    }
  },
  expand_chamber: {
    duty: 'dig',
    icon: '⬆',
    get label() {
      return t('job.priority.expand_chamber.label');
    },
    get hint() {
      return t('job.priority.expand_chamber.hint');
    }
  },
  workshop_heal: {
    duty: 'study_heal',
    icon: '🩹',
    get label() {
      return t('job.priority.workshop_heal.label');
    },
    get hint() {
      return t('job.priority.workshop_heal.hint');
    }
  },
  convey_notion: {
    duty: 'study_heal',
    icon: '🗣',
    get label() {
      return t('job.priority.convey_notion.label');
    },
    get hint() {
      return t('job.priority.convey_notion.hint');
    }
  },
  tend_grub_farm: {
    duty: 'farm',
    icon: '🍄',
    get label() {
      return t('job.priority.tend_grub_farm.label');
    },
    get hint() {
      return t('job.priority.tend_grub_farm.hint');
    }
  },
  workshop_apprentice: {
    duty: 'study_heal',
    icon: '📖',
    get label() {
      return t('job.priority.workshop_apprentice.label');
    },
    get hint() {
      return t('job.priority.workshop_apprentice.hint');
    }
  },
  tend_egg_nest: {
    duty: 'haul_tend',
    icon: '🥚',
    get label() {
      return t('job.priority.tend_egg_nest.label');
    },
    get hint() {
      return t('job.priority.tend_egg_nest.hint');
    }
  }
};

export function isJobPriorityKey(value: string | undefined): value is JobPriorityKey {
  return value !== undefined && ALL_JOB_PRIORITY_KEYS.includes(value as JobPriorityKey);
}

export function clampJobPriority(value: number): number {
  if (!Number.isFinite(value)) return JOB_PRIORITY_MIN;
  return Math.max(JOB_PRIORITY_MIN, Math.min(JOB_PRIORITY_MAX, Math.round(value)));
}

export function getCaveJobPriority(
  cave: Cave | undefined | null,
  key: JobPriorityKey
): number {
  const override = cave?.jobPriorities?.[key];
  if (typeof override === 'number' && Number.isFinite(override)) {
    return clampJobPriority(override);
  }
  return DEFAULT_JOB_PRIORITIES[key];
}

export function countModifiedJobPriorities(cave: Cave | undefined | null): number {
  let count = 0;
  for (const key of ALL_JOB_PRIORITY_KEYS) {
    if (getCaveJobPriority(cave, key) !== DEFAULT_JOB_PRIORITIES[key]) {
      count += 1;
    }
  }
  return count;
}

export function setCaveJobPriority(
  state: GameState,
  key: JobPriorityKey,
  value: number
): { ok: true; value: number } | { ok: false; error: string } {
  if (!state.progression.facts.includes('job_prioritization')) {
    return { ok: false, error: t('sim.jobs.errorPriorityFactRequired') };
  }
  const cave = state.caves[state.activeCaveId];
  if (!cave) {
    return { ok: false, error: t('sim.common.caveNotFound') };
  }
  if (!isJobPriorityKey(key)) {
    return { ok: false, error: t('sim.jobs.errorInvalidPriorityKey') };
  }
  if (!Number.isFinite(value)) {
    return {
      ok: false,
      error: t('sim.jobs.errorInvalidPriorityValue', {
        min: JOB_PRIORITY_MIN,
        max: JOB_PRIORITY_MAX
      })
    };
  }
  const clamped = clampJobPriority(value);
  if (clamped === DEFAULT_JOB_PRIORITIES[key]) {
    if (cave.jobPriorities) {
      delete cave.jobPriorities[key];
      if (Object.keys(cave.jobPriorities).length === 0) {
        delete cave.jobPriorities;
      }
    }
  } else {
    if (!cave.jobPriorities) {
      cave.jobPriorities = {};
    }
    cave.jobPriorities[key] = clamped;
  }
  return { ok: true, value: clamped };
}

export function resetCaveJobPriority(
  state: GameState,
  key?: JobPriorityKey
): { ok: true } | { ok: false; error: string } {
  if (!state.progression.facts.includes('job_prioritization')) {
    return { ok: false, error: t('sim.jobs.errorPriorityFactRequired') };
  }
  const cave = state.caves[state.activeCaveId];
  if (!cave) {
    return { ok: false, error: t('sim.common.caveNotFound') };
  }
  if (key !== undefined) {
    if (!isJobPriorityKey(key)) {
      return { ok: false, error: t('sim.jobs.errorInvalidPriorityKey') };
    }
    if (cave.jobPriorities) {
      delete cave.jobPriorities[key];
      if (Object.keys(cave.jobPriorities).length === 0) {
        delete cave.jobPriorities;
      }
    }
  } else {
    delete cave.jobPriorities;
  }
  return { ok: true };
}

export function setCaveAutoForageThreshold(
  state: GameState,
  thresholdDays: number
): void {
  const cave = state.caves[state.activeCaveId];
  if (!cave) return;
  cave.autoForageThresholdDays = Math.max(0, Number(thresholdDays.toFixed(2)));
}

export function calculateCaveFoodReserve(
  state: GameState,
  cave: Cave
): FoodReserveSummary {
  const living = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  );

  let totalMeals = sumFoodCount(cave.stockpiles, false);
  for (const c of living) {
    totalMeals += c.carriedRations.length;
  }
  for (const m of Object.values(state.missions)) {
    if (!m.resolved && m.originCaveId === cave.id) {
      totalMeals += sumFoodCount(m.collectedLoot, false);
    }
  }

  let dailyConsumptionMeals = 0;
  for (const c of living) {
    const drain =
      c.role === 'hatchling'
        ? HUNGER_DRAIN_PER_TICK_HATCHLING
        : HUNGER_DRAIN_PER_TICK_ADULT;
    dailyConsumptionMeals += (drain * TICKS_PER_DAY) / RATION_HUNGER_RESTORE;
  }

  if (dailyConsumptionMeals <= 0.0001) {
    return {
      totalEdibleMeals: totalMeals,
      dailyConsumptionMeals: 0,
      remainingDays: 99,
      remainingTicks: 99 * TICKS_PER_DAY
    };
  }

  const remainingDays = Number(Math.min(99, totalMeals / dailyConsumptionMeals).toFixed(2));
  const remainingTicks = Math.floor((totalMeals / dailyConsumptionMeals) * TICKS_PER_DAY);
  return {
    totalEdibleMeals: totalMeals,
    dailyConsumptionMeals: Number(dailyConsumptionMeals.toFixed(2)),
    remainingDays,
    remainingTicks
  };
}

function countStaffOnTarget(
  critters: Critter[],
  chamberId: string,
  slotIndex: number | null
): Critter[] {
  return critters.filter(
    (c) =>
      c.assignment.mode === 'chamber' &&
      c.assignment.targetId === chamberId &&
      c.assignment.slotIndex === slotIndex
  );
}

function slotHasCraftMaterials(cave: Cave, slot: ChamberSlot): boolean {
  return hasRunnableCraftMaterials(cave, slot, CLAYWORKS_INSCRIBE_COST as Record<string, number>);
}

function getCaveNotionTransfers(cave: Cave): NotionTransfer[] {
  if (!Array.isArray(cave.notionTransfers)) {
    cave.notionTransfers = [];
  }
  return cave.notionTransfers;
}

/**
 * Drops any invalid/stale notion transfer reservations and resets affected critters cleanly.
 */
export function cleanupStaleNotionTransfers(state: GameState, cave: Cave): void {
  const transfers = getCaveNotionTransfers(cave);
  if (transfers.length === 0) return;

  removeNotionTransfers(state, cave, (t) => {
    const shaman = state.critters[t.shamanId];
    const submitter = state.critters[t.submitterId];
    const wsChamber = cave.chambers[t.workshopChamberId];
    const wsSlot = wsChamber?.slots[t.workshopSlotIndex];

    const workshopValid = Boolean(
      wsChamber &&
        wsChamber.excavated &&
        wsSlot &&
        wsSlot.component === 'shaman_workshop' &&
        !wsSlot.buildingComponent
    );
    const participantsValid = Boolean(
      shaman &&
        isShamanEligibleForNotionTransfer(cave, shaman, t.workshopChamberId, t.workshopSlotIndex) &&
        submitter &&
        submitter.needs.health > 0 &&
        submitter.caveId === cave.id
    );
    const submitterHasNotion = Boolean(
      submitter && (submitter.notions ?? []).some((n) => n.id === t.notionInstanceId)
    );
    const shamanCanReceive = Boolean(
      shaman &&
        !(shaman.notions ?? []).some((n) => n.defId === t.defId) &&
        (shaman.notions?.length ?? 0) < (shaman.maxNotions ?? DEFAULT_MAX_NOTIONS)
    );

    return !(workshopValid && participantsValid && submitterHasNotion && shamanCanReceive);
  });
}

function findConveyableNotion(
  critter: Critter,
  shaman: Critter,
  transfers: NotionTransfer[]
): CritterNotion | null {
  const notions = critter.notions ?? [];
  if (notions.length === 0) return null;

  for (const n of notions) {
    if ((shaman.notions ?? []).some((sn) => sn.defId === n.defId)) continue;
    if (transfers.some((t) => t.shamanId === shaman.id && t.defId === n.defId)) continue;
    return n;
  }
  return null;
}

/**
 * Builds the live list of open jobs in `cave` for idle Free-Agent critters to poll.
 */
export function buildCaveJobBoard(state: GameState, cave: Cave): CaveJob[] {
  const jobs: CaveJob[] = [];
  const living = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  );
  const adults = living.filter((c) => c.role !== 'hatchling');
  if (adults.length === 0) return jobs;

  const livingShamans = adults.filter((c) => c.role === 'shaman');
  const transfers = getCaveNotionTransfers(cave);
  const activeSubmitterIds = new Set(transfers.map((t) => t.submitterId));
  const reserve = calculateCaveFoodReserve(state, cave);
  cave.foodReserveDays = reserve.remainingDays;

  // 1. Low-Food Auto-Foraging Job
  const thresholdDays = cave.autoForageThresholdDays ?? 1.25;
  if (
    thresholdDays > 0 &&
    state.progression.facts.includes('foraging') &&
    reserve.remainingDays < thresholdDays
  ) {
    const activeForagers = Object.values(state.missions).filter(
      (m) => !m.resolved && m.originCaveId === cave.id
    ).length;
    const maxForagers =
      adults.length <= 1
        ? 1
        : Math.min(MAX_CONCURRENT_AUTO_FORAGERS, Math.max(1, adults.length - 1));
    const openForageSeats = Math.max(0, maxForagers - activeForagers);

    if (openForageSeats > 0) {
      const urgencyBoost = reserve.remainingDays < 0.5 ? 18 : 0;
      jobs.push({
        id: `job:auto_forage:${cave.id}`,
        kind: 'auto_forage',
        label: t('sim.jobs.labelAutoForage', { days: reserve.remainingDays.toFixed(1) }),
        duty: 'forage',
        domain: 'herbology',
        chamberId: 'SURFACE',
        slotIndex: null,
        basePriority: getCaveJobPriority(cave, 'auto_forage') + urgencyBoost,
        openSeats: openForageSeats
      });
    }
  }

  const hasPendingStudy = hasPendingWorkshopWork(state);
  const hasInjuredPatients = living.some((c) => c.needs.health < 99);
  const hasRegaliaFact = state.progression.facts.includes('shaman_regalia');

  // 2. Chamber & Slot Jobs
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) {
      const currentDiggers = countStaffOnTarget(adults, ch.id, null).length;
      const openSeats = Math.max(0, 2 - currentDiggers);
      if (openSeats > 0) {
        jobs.push({
          id: `job:dig:${ch.id}`,
          kind: 'dig_chamber',
          label: t('sim.jobs.labelDig', { chamber: ch.name }),
          duty: 'dig',
          domain: 'earth',
          chamberId: ch.id,
          slotIndex: null,
          basePriority: getCaveJobPriority(cave, 'dig_chamber'),
          openSeats
        });
      }
      continue;
    }

    if (ch.expandingToLarge) {
      const currentDiggers = countStaffOnTarget(adults, ch.id, null).length;
      const openSeats = Math.max(0, 2 - currentDiggers);
      if (openSeats > 0) {
        jobs.push({
          id: `job:expand:${ch.id}`,
          kind: 'expand_chamber',
          label: t('sim.jobs.labelExpand', { chamber: ch.name }),
          duty: 'dig',
          domain: 'earth',
          chamberId: ch.id,
          slotIndex: null,
          basePriority: getCaveJobPriority(cave, 'expand_chamber'),
          openSeats
        });
      }
    }

    for (const slot of ch.slots) {
      const slotStaff = countStaffOnTarget(adults, ch.id, slot.index);

      // Active construction site
      if (slot.buildingComponent) {
        const def = COMPONENT_CATALOG[slot.buildingComponent];
        const materialsExist = Object.entries(def.cost).every(
          ([matId, req]) =>
            getItemCount(slot.deliveredMaterials, matId) + getItemCount(cave.stockpiles, matId) >=
            req
        );
        const openSeats = Math.max(0, 2 - slotStaff.length);
        if (materialsExist && openSeats > 0) {
          jobs.push({
            id: `job:build:${ch.id}:${slot.index}`,
            kind: 'build_slot',
            label: t('sim.jobs.labelBuild', { component: def.name, chamber: ch.name }),
            duty: 'build_craft',
            domain: 'crafting',
            chamberId: ch.id,
            slotIndex: slot.index,
            basePriority: getCaveJobPriority(cave, 'build_slot'),
            openSeats
          });
        }
        continue;
      }

      if (!slot.component) continue;
      const compDef = COMPONENT_CATALOG[slot.component];

      // Active equipment / pottery / tablet inscription order at Armory, Workshop, or Clayworks
      if (
        (slot.component === 'armory' ||
          slot.component === 'shaman_workshop' ||
          slot.component === 'clayworks') &&
        ((slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) ||
          (slot.component === 'clayworks' && Boolean(slot.inscribingFactId)))
      ) {
        const openSeats = Math.max(0, compDef.maxWorkers - slotStaff.length);
        if (slotHasCraftMaterials(cave, slot) && openSeats > 0) {
          jobs.push({
            id: `job:craft:${ch.id}:${slot.index}`,
            kind: 'craft_slot',
            label:
              slot.component === 'clayworks' && slot.inscribingFactId
                ? t('sim.jobs.labelInscribe', { chamber: ch.name })
                : t('sim.jobs.labelCraft', { chamber: ch.name }),
            duty: 'build_craft',
            domain: slot.component === 'clayworks' && slot.inscribingFactId ? 'arcane' : 'crafting',
            chamberId: ch.id,
            slotIndex: slot.index,
            basePriority: getCaveJobPriority(cave, 'craft_slot'),
            openSeats,
            requiresShaman: slot.component === 'shaman_workshop' && livingShamans.length > 0
          });
        }
        continue;
      }

      if (slot.component === 'grub_farm') {
        const openSeats = Math.max(0, compDef.maxWorkers - slotStaff.length);
        if (openSeats > 0) {
          jobs.push({
            id: `job:farm:${ch.id}:${slot.index}`,
            kind: 'tend_grub_farm',
            label: t('sim.jobs.labelFarm', { chamber: ch.name }),
            duty: 'farm',
            domain: 'herbology',
            chamberId: ch.id,
            slotIndex: slot.index,
            basePriority:
              reserve.remainingDays < 2.0
                ? getCaveJobPriority(cave, 'farm_urgent')
                : getCaveJobPriority(cave, 'tend_grub_farm'),
            openSeats
          });
        }
      } else if (slot.component === 'shaman_workshop') {
        const workStaff = slotStaff.filter((w) => !activeSubmitterIds.has(w.id));

        if (livingShamans.length === 0) {
          // Emergency 0-Shaman Self-Awakening seat
          if (workStaff.length === 0) {
            jobs.push({
              id: `job:self_awaken:${ch.id}:${slot.index}`,
              kind: 'workshop_study',
              label: t('sim.jobs.labelSelfAwaken', { chamber: ch.name }),
              duty: 'study_heal',
              domain: 'arcane',
              chamberId: ch.id,
              slotIndex: slot.index,
              basePriority: getCaveJobPriority(cave, 'self_awaken'),
              openSeats: 1
            });
          }
        } else {
          const hasShamanHere = workStaff.some((w) => w.role === 'shaman');
          const hasAuthoritativeShamanHere = workStaff.some(
            (w) => w.role === 'shaman' && hasRecognizableAuthority(w)
          );
          const hasApprenticeHere = workStaff.some((w) => w.role === 'worker');
          const hasActiveApprenticeHere = workStaff.some((w) =>
            canCritterAdvanceApprenticeship(cave, w)
          );
          const hasAnyAuthoritativeShaman = livingShamans.some((s) =>
            hasRecognizableAuthority(s)
          );
          const mentorOnlyNeeded =
            !hasPendingStudy &&
            !hasInjuredPatients &&
            hasActiveApprenticeHere &&
            hasAnyAuthoritativeShaman;

          if (!hasShamanHere && (hasPendingStudy || hasInjuredPatients || mentorOnlyNeeded)) {
            jobs.push({
              id: `job:workshop_mentor:${ch.id}:${slot.index}`,
              kind: hasPendingStudy ? 'workshop_study' : 'workshop_heal',
              label: hasPendingStudy
                ? t('sim.jobs.labelPonder', { chamber: ch.name })
                : t('sim.jobs.labelTendWounds', { chamber: ch.name }),
              duty: 'study_heal',
              domain: hasPendingStudy ? 'arcane' : 'nursing',
              chamberId: ch.id,
              slotIndex: slot.index,
              basePriority: hasPendingStudy
                ? getCaveJobPriority(cave, 'workshop_study')
                : getCaveJobPriority(cave, 'workshop_heal'),
              openSeats: 1,
              requiresShaman: true,
              requiresAuthoritativeShaman: mentorOnlyNeeded
            });
          }

          const hasEligibleApprentice = adults.some((w) =>
            canCritterAdvanceApprenticeship(cave, w)
          );
          if (
            hasRegaliaFact &&
            hasAuthoritativeShamanHere &&
            !hasApprenticeHere &&
            hasEligibleApprentice &&
            workStaff.length < compDef.maxWorkers
          ) {
            jobs.push({
              id: `job:workshop_apprentice:${ch.id}:${slot.index}`,
              kind: 'workshop_apprentice',
              label: t('sim.jobs.labelApprentice', { chamber: ch.name }),
              duty: 'study_heal',
              domain: 'arcane',
              chamberId: ch.id,
              slotIndex: slot.index,
              basePriority: getCaveJobPriority(cave, 'workshop_apprentice'),
              openSeats: 1,
              requiresGiftedWorker: true
            });
          }

          // Convey Notion jobs for each eligible living Shaman with open contemplation slots
          for (const shaman of livingShamans) {
            if (!isShamanEligibleForNotionTransfer(cave, shaman, ch.id, slot.index)) continue;
            const activeForShaman = transfers.filter((t) => t.shamanId === shaman.id).length;
            const openSlots =
              (shaman.maxNotions ?? DEFAULT_MAX_NOTIONS) -
              (shaman.notions?.length ?? 0) -
              activeForShaman;
            if (openSlots > 0) {
              jobs.push({
                id: `job:convey_notion:${ch.id}:${slot.index}:${shaman.id}`,
                kind: 'convey_notion',
                label: t('sim.jobs.labelConvey', { shaman: shaman.name, chamber: ch.name }),
                duty: 'study_heal',
                domain: 'social',
                chamberId: ch.id,
                slotIndex: slot.index,
                basePriority: getCaveJobPriority(cave, 'convey_notion'),
                openSeats: openSlots,
                targetShamanId: shaman.id
              });
            }
          }
        }
      } else if (slot.component === 'egg_nest') {
        const hasNestledEggs = Object.values(state.eggs).some(
          (e) =>
            e.caveId === cave.id &&
            e.chamberId === ch.id &&
            e.nestedSlotIndex === slot.index
        );
        const openSeats = Math.max(0, compDef.maxWorkers - slotStaff.length);
        if (hasNestledEggs && openSeats > 0) {
          jobs.push({
            id: `job:egg_nest:${ch.id}:${slot.index}`,
            kind: 'tend_egg_nest',
            label: t('sim.jobs.labelEggNest', { chamber: ch.name }),
            duty: 'haul_tend',
            domain: 'nursing',
            chamberId: ch.id,
            slotIndex: slot.index,
            basePriority: getCaveJobPriority(cave, 'tend_egg_nest'),
            openSeats
          });
        }
      }
    }
  }

  // 3. Receive Notion jobs for active reserved workshop transfers
  for (const transfer of transfers) {
    const shaman = state.critters[transfer.shamanId];
    if (
      !isShamanEligibleForNotionTransfer(
        cave,
        shaman,
        transfer.workshopChamberId,
        transfer.workshopSlotIndex
      )
    ) {
      continue;
    }
    const alreadyAssignedHere =
      shaman.assignment.mode === 'chamber' &&
      shaman.assignment.targetId === transfer.workshopChamberId &&
      shaman.assignment.slotIndex === transfer.workshopSlotIndex;
    if (alreadyAssignedHere) continue;

    const wsChamber = cave.chambers[transfer.workshopChamberId];
    if (!wsChamber) continue;
    jobs.push({
      id: `job:receive_notion:${transfer.id}`,
      kind: 'receive_notion',
      label: t('sim.jobs.labelReceive', { chamber: wsChamber.name }),
      duty: 'study_heal',
      domain: 'social',
      chamberId: transfer.workshopChamberId,
      slotIndex: transfer.workshopSlotIndex,
      basePriority: getCaveJobPriority(cave, 'receive_notion'),
      openSeats: 1,
      requiredCritterId: transfer.shamanId
    });
  }

  jobs.sort((a, b) => b.basePriority - a.basePriority);
  return jobs;
}

function releaseIdleAutoAssignments(state: GameState, cave: Cave, adults: Critter[]): void {
  const living = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  );
  const livingShamans = adults.filter((c) => c.role === 'shaman');
  const hasStudy = hasPendingWorkshopWork(state);
  const hasInjured = living.some((c) => c.needs.health < 99);
  const transfers = getCaveNotionTransfers(cave);
  const activeTransferParticipantIds = new Set<string>();
  const activeSubmitterIds = new Set<string>();
  for (const t of transfers) {
    activeTransferParticipantIds.add(t.submitterId);
    activeTransferParticipantIds.add(t.shamanId);
    activeSubmitterIds.add(t.submitterId);
  }

  for (const critter of adults) {
    if (critter.assignment.mode !== 'chamber' || critter.assignment.pinned) continue;
    if (activeTransferParticipantIds.has(critter.id)) continue;
    const ch = critter.assignment.targetId
      ? cave.chambers[critter.assignment.targetId]
      : undefined;
    if (!ch) {
      assignCritterToTarget(state, critter.id, 'idle');
      continue;
    }

    const slotIdx = critter.assignment.slotIndex;
    if (slotIdx === null) {
      if (ch.excavated && !ch.expandingToLarge) {
        assignCritterToTarget(state, critter.id, 'idle');
      }
      continue;
    }

    const slot = ch.slots[slotIdx];
    if (!slot) {
      assignCritterToTarget(state, critter.id, 'idle');
      continue;
    }

    if (slot.buildingComponent) {
      const def = COMPONENT_CATALOG[slot.buildingComponent];
      const materialsExist = Object.entries(def.cost).every(
        ([matId, req]) =>
          getItemCount(slot.deliveredMaterials, matId) + getItemCount(cave.stockpiles, matId) >=
          req
      );
      if (!materialsExist) {
        assignCritterToTarget(state, critter.id, 'idle');
      }
      continue;
    }

    if (!slot.component) {
      assignCritterToTarget(state, critter.id, 'idle');
      continue;
    }

    if (slot.component === 'armory' || slot.component === 'clayworks') {
      if (!slotHasCraftMaterials(cave, slot)) {
        assignCritterToTarget(state, critter.id, 'idle');
      }
    } else if (slot.component === 'egg_nest') {
      const hasEggs = Object.values(state.eggs).some(
        (e) =>
          e.caveId === cave.id &&
          e.chamberId === ch.id &&
          e.nestedSlotIndex === slot.index
      );
      if (!hasEggs) {
        assignCritterToTarget(state, critter.id, 'idle');
      }
    } else if (slot.component === 'shaman_workshop') {
      const isCrafting = slotHasCraftMaterials(cave, slot);
      const slotStaff = countStaffOnTarget(adults, ch.id, slot.index).filter(
        (w) => !activeSubmitterIds.has(w.id)
      );
      const hasActiveApprentice = slotStaff.some((w) =>
        canCritterAdvanceApprenticeship(cave, w)
      );

      if (critter.role === 'shaman') {
        if (!isCrafting && !hasStudy && !hasInjured && !hasActiveApprentice) {
          assignCritterToTarget(state, critter.id, 'idle');
        }
      } else if (critter.role === 'worker' && livingShamans.length > 0) {
        const hasMentor = slotStaff.some(
          (w) => w.role === 'shaman' && hasRecognizableAuthority(w)
        );
        if (!hasMentor || !canCritterAdvanceApprenticeship(cave, critter)) {
          assignCritterToTarget(state, critter.id, 'idle');
        }
      }
    } else if (COMPONENT_CATALOG[slot.component].maxWorkers === 0) {
      assignCritterToTarget(state, critter.id, 'idle');
    }
  }
}

/**
 * Polls the Colony Job Board for all unpinned idle adult critters whose vital needs are satisfied,
 * matching critters to the best open tasks by priority, domain expertise, role, and travel hops.
 */
export function stepJobBoardAssignments(state: GameState): void {
  for (const cave of Object.values(state.caves)) {
    const adults = Object.values(state.critters).filter(
      (c) => c.caveId === cave.id && c.needs.health > 0 && c.role !== 'hatchling'
    );
    if (adults.length === 0) continue;

    cleanupStaleNotionTransfers(state, cave);
    releaseIdleAutoAssignments(state, cave, adults);

    const jobs = buildCaveJobBoard(state, cave);
    if (jobs.length === 0) continue;

    const transfers = getCaveNotionTransfers(cave);
    const activeSubmitterIds = new Set(transfers.map((t) => t.submitterId));

    const freeAgents = adults.filter((c) => {
      if (c.assignment.mode !== 'idle' || c.assignment.pinned) return false;
      if (activeSubmitterIds.has(c.id)) return false;
      if (c.haulTask || c.carryingEggId || hasAnyItems(c.cargo)) return false;
      if (
        c.activity === 'sleeping_bed' ||
        c.activity === 'sleeping_floor' ||
        c.activity === 'fetching_rations' ||
        c.activity === 'on_mission'
      ) {
        return false;
      }
      // Only take jobs when basic vital needs are satisfied
      if (c.needs.hunger < 32 || c.needs.energy < 26 || c.needs.health < 45) {
        return false;
      }
      return true;
    });

    if (freeAgents.length === 0) continue;

    const claimedCritterIds = new Set<string>();

    for (const job of jobs) {
      while (job.openSeats > 0) {
        let bestCritter: Critter | null = null;
        let bestNotion: CritterNotion | null = null;
        let bestScore = -Infinity;

        if (job.kind === 'convey_notion') {
          const targetShaman = job.targetShamanId
            ? state.critters[job.targetShamanId]
            : undefined;
          if (
            !targetShaman ||
            job.slotIndex === null ||
            !isShamanEligibleForNotionTransfer(cave, targetShaman, job.chamberId, job.slotIndex)
          ) {
            break;
          }
          const activeForShaman = transfers.filter((t) => t.shamanId === targetShaman.id).length;
          if (
            (targetShaman.notions?.length ?? 0) + activeForShaman >=
            (targetShaman.maxNotions ?? DEFAULT_MAX_NOTIONS)
          ) {
            break;
          }
        }

        for (const c of freeAgents) {
          if (claimedCritterIds.has(c.id)) continue;

          if (job.kind === 'receive_notion') {
            if (c.id !== job.requiredCritterId) continue;
          } else if (job.kind === 'convey_notion') {
            if (c.id === job.targetShamanId) continue;
            if (transfers.some((t) => t.submitterId === c.id)) continue;
            const targetShaman = job.targetShamanId
              ? state.critters[job.targetShamanId]
              : undefined;
            if (!targetShaman) continue;
            const conveyable = findConveyableNotion(c, targetShaman, transfers);
            if (!conveyable) continue;

            const path = findShortestPath(cave, c.location.chamberId, job.chamberId);
            if (path === null) continue;

            const score =
              job.basePriority +
              getEffectiveDomainSkill(c, job.domain) * 0.45 -
              path.length * 3.5;

            if (score > bestScore) {
              bestScore = score;
              bestCritter = c;
              bestNotion = conveyable;
            }
            continue;
          } else {
            if (
              c.role === 'shaman' &&
              transfers.some((t) => t.shamanId === c.id)
            ) {
              continue;
            }
            const duties = ensureCritterJobDuties(c);
            if (!duties[job.duty]) continue;

            if (job.requiresShaman && c.role !== 'shaman') continue;
            if (job.requiresAuthoritativeShaman && !hasRecognizableAuthority(c)) continue;
            if (job.requiresGiftedWorker && !canCritterAdvanceApprenticeship(cave, c)) {
              continue;
            }
            if (job.kind === 'auto_forage' && c.needs.health < 70) {
              continue;
            }
          }

          const path = findShortestPath(cave, c.location.chamberId, job.chamberId);
          if (path === null) continue;

          let score =
            job.basePriority +
            getEffectiveDomainSkill(c, job.domain) * 0.45 -
            path.length * 3.5;

          // Keep workers slightly preferred over Shamans for routine foraging/farming when both free
          if (c.role === 'shaman' && (job.kind === 'auto_forage' || job.kind === 'tend_grub_farm')) {
            score -= 10;
          }
          if (c.role === 'shaman' && job.duty === 'study_heal') {
            score += 18;
          }

          if (score > bestScore) {
            bestScore = score;
            bestCritter = c;
            bestNotion = null;
          }
        }

        if (!bestCritter) break;

        if (job.kind === 'auto_forage') {
          const res = dispatchSurfaceForage(state, bestCritter.id, {
            filterCategories: AUTO_FORAGE_FOOD_CATEGORIES,
            interactive: false
          });
          if (res.ok) {
            claimedCritterIds.add(bestCritter.id);
            job.openSeats -= 1;
            addLog(
              state,
              'info',
              t('sim.jobs.logAutoForage', {
                days: cave.foodReserveDays.toFixed(1),
                name: bestCritter.name
              })
            );
          } else {
            claimedCritterIds.add(bestCritter.id);
          }
        } else if (job.kind === 'convey_notion' && bestNotion && job.targetShamanId && job.slotIndex !== null) {
          const newTransfer: NotionTransfer = {
            id: nextId(state, 'transfer'),
            workshopChamberId: job.chamberId,
            workshopSlotIndex: job.slotIndex,
            shamanId: job.targetShamanId,
            submitterId: bestCritter.id,
            notionInstanceId: bestNotion.id,
            defId: bestNotion.defId,
            progressTicks: 0
          };
          transfers.push(newTransfer);
          const res = assignCritterToTarget(
            state,
            bestCritter.id,
            'chamber',
            job.chamberId,
            job.slotIndex,
            { pinned: false, forNotionTransfer: true }
          );
          if (res.ok) {
            claimedCritterIds.add(bestCritter.id);
            job.openSeats -= 1;
          } else {
            const rollbackIdx = transfers.findIndex((t) => t.id === newTransfer.id);
            if (rollbackIdx >= 0) transfers.splice(rollbackIdx, 1);
            claimedCritterIds.add(bestCritter.id);
          }
        } else {
          const res = assignCritterToTarget(
            state,
            bestCritter.id,
            'chamber',
            job.chamberId,
            job.slotIndex,
            {
              pinned: false,
              forNotionTransfer: job.kind === 'receive_notion'
            }
          );
          if (res.ok) {
            claimedCritterIds.add(bestCritter.id);
            job.openSeats -= 1;
          } else {
            claimedCritterIds.add(bestCritter.id);
          }
        }
      }
    }
  }
}

export interface ShamanContemplationCandidate {
  notionInstanceId: string;
  defId: string;
  score: number;
}

export interface ShamanContemplationPrompt {
  shamanId: string;
  shamanName: string;
  workshopChamberId: string;
  workshopChamberName: string;
  workshopSlotIndex: number;
  candidates: ShamanContemplationCandidate[];
}

/**
 * Returns 1 to 3 candidate Notions that an available Shaman is ready to ponder at a built
 * `shaman_workshop` whenever no Idea is currently queued—powering the HUD notification badge
 * and player-facing Contemplation picker dialog.
 */
export function getShamanContemplationCandidates(
  state: GameState,
  maxCount = 3
): ShamanContemplationPrompt | null {
  if (state.phase !== 'playing') return null;
  const cave = state.caves[state.activeCaveId];
  if (!cave) return null;

  if (Object.keys(state.progression.activeIdeas).length > 0) return null;

  // Find a built Shaman's Workshop in the active cave
  let wsChamberId: string | null = null;
  let wsChamberName = '';
  let wsSlotIndex = 0;
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    const slot = ch.slots.find((s) => s.component === 'shaman_workshop' && !s.buildingComponent);
    if (slot) {
      wsChamberId = ch.id;
      wsChamberName = ch.name;
      wsSlotIndex = slot.index;
      break;
    }
  }
  if (!wsChamberId) return null;

  // Only consider living Shamans who currently hold at least 1 notion in their own inventory
  const shamans = Object.values(state.critters).filter(
    (c) =>
      c.caveId === cave.id &&
      c.needs.health > 0 &&
      c.role === 'shaman' &&
      (c.notions?.length ?? 0) > 0
  );
  if (shamans.length === 0) return null;

  const shaman =
    shamans.find(
      (s) =>
        s.assignment.mode === 'chamber' &&
        s.assignment.targetId === wsChamberId &&
        s.assignment.slotIndex === wsSlotIndex
    ) ??
    shamans.find((s) => s.assignment.mode === 'idle') ??
    shamans[0];

  const shamanNotions = shaman.notions ?? [];
  const scored: ShamanContemplationCandidate[] = shamanNotions
    .map((n) => {
      const def = NOTION_CATALOG[n.defId];
      const domain = def?.primaryDomain ?? 'arcane';
      const domainXp = getEffectiveDomainSkill(shaman, domain);
      const tw = def?.traitWeights;
      const traitFit =
        getEffectiveTrait(shaman, 'imagination', cave) * (tw?.imagination ?? 0.35) +
        getEffectiveTrait(shaman, 'awareness', cave) * (tw?.awareness ?? 0.35) +
        getEffectiveTrait(shaman, 'selfReflection', cave) * (tw?.selfReflection ?? 0.3);
      const base = (def?.baseWeight ?? 1) * 8 + domainXp * 0.35 + traitFit;
      return {
        notionInstanceId: n.id,
        defId: n.defId,
        score: Number(base.toFixed(2))
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, maxCount));

  if (scored.length === 0) return null;

  return {
    shamanId: shaman.id,
    shamanName: shaman.name,
    workshopChamberId: wsChamberId,
    workshopChamberName: wsChamberName,
    workshopSlotIndex: wsSlotIndex,
    candidates: scored
  };
}

/**
 * Player-confirmed selection from the Shaman Contemplation Dialog:
 * promotes the chosen Notion into an Active Idea and staffs the Shaman at the Workshop.
 */
export function selectShamanContemplationNotion(
  state: GameState,
  notionId: string
): { ok: true; ideaId: string } | { ok: false; error: string } {
  const prompt = getShamanContemplationCandidates(state, 10);
  if (!prompt) {
    return { ok: false, error: t('sim.jobs.errorNoCandidates') };
  }
  const promoted = promoteNotionToIdea(state, prompt.shamanId, notionId);
  if (!promoted.ok) return promoted;

  const shaman = state.critters[prompt.shamanId];
  if (shaman && shaman.assignment.mode !== 'mission') {
    assignCritterToTarget(
      state,
      shaman.id,
      'chamber',
      prompt.workshopChamberId,
      prompt.workshopSlotIndex,
      { pinned: false }
    );
  }
  return promoted;
}
