import {
  FERTILIZATION_CHECK_INTERVAL_TICKS,
  FERTILIZATION_FEMALE_HUNGER_COST,
  FERTILIZATION_MALE_ENERGY_COST,
  FERTILIZATION_MIN_ENERGY,
  FERTILIZATION_MIN_HUNGER,
  FLOOR_EGG_VIABLE_TICKS,
  GESTATION_DURATION_TICKS,
  LINEAGE_IMPRINT_MATCHING_PAIR_CHANCE,
  LINEAGE_IMPRINT_MIXED_EACH_CHANCE,
  LINEAGE_IMPRINT_SINGLE_CHANCE,
  POST_LAY_COOLDOWN_TICKS,
  SEX_CYCLE_DAYS_BY_ARCHETYPE,
  STARVATION_OOSORPTION_HUNGER_RESTORE,
  STARVATION_OOSORPTION_HUNGER_THRESHOLD,
  TICKS_PER_DAY
} from '../data/constants';
import { t } from '../data/strings';
import {
  Cave,
  Critter,
  CritterSex,
  DonorGeneticsSnapshot,
  Egg,
  EggLineageImprint,
  GameState,
  TraitKey
} from '../types/state';
import { addLog, createEggEntity, sparkNotionIfMissing } from './factory';
import { trySparkNotionFromObservation } from './progression';
import { nextInt, nextRandom } from './rng';
import { addDomainExperience, recordWitnessedEvent } from './stats';

const ALL_TRAIT_KEYS: TraitKey[] = [
  'imagination',
  'awareness',
  'selfReflection',
  'rationality',
  'bravery'
];

export function oppositeSex(sex: CritterSex): CritterSex {
  return sex === 'male' ? 'female' : 'male';
}

export function getSexCycleDurationTicks(archetype: Critter['archetype']): number | null {
  if (archetype === 'dragon_hatchling') return null;
  const days = SEX_CYCLE_DAYS_BY_ARCHETYPE[archetype] ?? SEX_CYCLE_DAYS_BY_ARCHETYPE.base;
  return Math.round(days * TICKS_PER_DAY);
}

export function getRemainingSexShiftTicks(critter: Critter): number | null {
  if (critter.role === 'hatchling') return null;
  const totalTicks = getSexCycleDurationTicks(critter.archetype);
  if (totalTicks === null) return null;
  const remainingPct = Math.max(0, 100 - critter.sexCycleProgress) / 100;
  return Math.ceil(totalTicks * remainingPct);
}

export function captureDonorSnapshot(donor: Critter): DonorGeneticsSnapshot {
  return {
    donorId: donor.id,
    donorName: donor.name,
    archetype: donor.archetype,
    scaleColor: donor.scaleColor,
    size: donor.size,
    traits: { ...donor.traits }
  };
}

function isImprintableArchetype(
  arch: Critter['archetype']
): arch is EggLineageImprint['archetype'] {
  return arch === 'ember' || arch === 'shadow' || arch === 'burrower';
}

export function rollOffspringGenetics(
  state: GameState,
  mother: Critter,
  donor: DonorGeneticsSnapshot
): {
  lineageImprint: EggLineageImprint | null;
  inheritedTraits: Record<TraitKey, number>;
  inheritedSizeOffset: number;
} {
  let lineageImprint: EggLineageImprint | null = null;
  const mSpec = isImprintableArchetype(mother.archetype) ? mother.archetype : null;
  const dSpec = isImprintableArchetype(donor.archetype) ? donor.archetype : null;
  const roll = nextRandom(state);

  if (mSpec && dSpec) {
    if (mSpec === dSpec) {
      if (roll <= LINEAGE_IMPRINT_MATCHING_PAIR_CHANCE) {
        const pickMotherColor = nextRandom(state) < 0.5;
        lineageImprint = {
          archetype: mSpec,
          scaleColor: pickMotherColor ? mother.scaleColor : donor.scaleColor
        };
      }
    } else {
      if (roll <= LINEAGE_IMPRINT_MIXED_EACH_CHANCE) {
        lineageImprint = { archetype: mSpec, scaleColor: mother.scaleColor };
      } else if (roll <= LINEAGE_IMPRINT_MIXED_EACH_CHANCE * 2) {
        lineageImprint = { archetype: dSpec, scaleColor: donor.scaleColor };
      }
    }
  } else if (mSpec) {
    if (roll <= LINEAGE_IMPRINT_SINGLE_CHANCE) {
      lineageImprint = { archetype: mSpec, scaleColor: mother.scaleColor };
    }
  } else if (dSpec) {
    if (roll <= LINEAGE_IMPRINT_SINGLE_CHANCE) {
      lineageImprint = { archetype: dSpec, scaleColor: donor.scaleColor };
    }
  }

  const inheritedTraits = {} as Record<TraitKey, number>;
  for (const key of ALL_TRAIT_KEYS) {
    const blended = Math.round((mother.traits[key] + donor.traits[key]) / 2);
    const mut = nextInt(state, -1, 1);
    inheritedTraits[key] = Math.max(1, Math.min(10, blended + mut));
  }

  const avgParentOffset = ((mother.size - 1.0) + (donor.size - 1.0)) * 0.35;
  const jitter = (nextRandom(state) - 0.5) * 0.06;
  const inheritedSizeOffset = Number(
    Math.max(-0.1, Math.min(0.1, avgParentOffset + jitter)).toFixed(3)
  );

  return {
    lineageImprint,
    inheritedTraits,
    inheritedSizeOffset
  };
}

export function computePairFertilizationChance(
  cave: Cave,
  chamberId: string,
  female: Critter,
  male: Critter
): number {
  const chamber = cave.chambers[chamberId];
  if (!chamber || !chamber.excavated) return 0;

  let chance = 0.03;

  const hasBuiltDen = chamber.slots.some(
    (s) => s.component === 'den' && !s.buildingComponent
  );
  if (hasBuiltDen) {
    chance += 0.18;
  }

  if (female.needs.hunger >= 72) {
    chance += 0.14;
  } else if (female.needs.hunger >= 60) {
    chance += 0.05;
  }

  if (male.needs.health >= 95 && male.needs.energy >= 78) {
    chance += 0.12;
  } else if (male.needs.health >= 85 && male.needs.energy >= 65) {
    chance += 0.05;
  }

  return Number(Math.min(0.65, chance).toFixed(4));
}

export function fertilizeCritterPair(
  state: GameState,
  female: Critter,
  male: Critter
): boolean {
  if (
    female.role === 'hatchling' ||
    male.role === 'hatchling' ||
    female.archetype === 'dragon_hatchling' ||
    male.archetype === 'dragon_hatchling' ||
    female.sex !== 'female' ||
    male.sex !== 'male' ||
    female.fertilized
  ) {
    return false;
  }

  female.fertilized = true;
  female.donorId = male.id;
  female.donorSnapshot = captureDonorSnapshot(male);
  female.gestationProgress = 0;

  male.needs.energy = Math.max(8, male.needs.energy - FERTILIZATION_MALE_ENERGY_COST);
  female.needs.hunger = Math.max(12, female.needs.hunger - FERTILIZATION_FEMALE_HUNGER_COST);

  addDomainExperience(female, 'social', 1.5);
  addDomainExperience(male, 'social', 1.5);

  recordWitnessedEvent(
    state,
    female,
    'social',
    'fertilized',
    t('sim.breeding.witnessFertilized', { male: male.name })
  );
  trySparkNotionFromObservation(state, female, 'fertilized');

  addLog(
    state,
    'good',
    t('sim.breeding.logFertilized', { female: female.name, male: male.name })
  );
  return true;
}

export function layFertilizedEggOnFloor(
  state: GameState,
  cave: Cave,
  female: Critter
): Egg | null {
  if (!female.fertilized || !female.donorSnapshot) return null;

  const currentChamber = cave.chambers[female.location.chamberId];
  const targetChamber =
    currentChamber && currentChamber.excavated
      ? currentChamber
      : Object.values(cave.chambers).find((ch) => ch.excavated);
  if (!targetChamber) return null;

  const donor = female.donorSnapshot;
  const genetics = rollOffspringGenetics(state, female, donor);

  const egg = createEggEntity(state, cave.id, targetChamber.id, {
    starterProtected: false,
    viableTicksRemaining: FLOOR_EGG_VIABLE_TICKS,
    lineageImprint: genetics.lineageImprint,
    inheritedTraits: genetics.inheritedTraits,
    inheritedSizeOffset: genetics.inheritedSizeOffset,
    parentNames: [female.name, donor.donorName]
  });
  state.eggs[egg.id] = egg;

  female.fertilized = false;
  female.donorId = null;
  female.donorSnapshot = null;
  female.gestationProgress = 0;
  female.postLayCooldownTicks = POST_LAY_COOLDOWN_TICKS;

  addDomainExperience(female, 'nursing', 1.6);
  recordWitnessedEvent(
    state,
    female,
    'nursing',
    'egg_laid',
    t('sim.breeding.witnessEggLaid', { chamber: targetChamber.name })
  );
  trySparkNotionFromObservation(state, female, 'egg_laid');

  addLog(
    state,
    'discovery',
    t('sim.breeding.logEggLaid', { female: female.name, chamber: targetChamber.name }),
    {
      title: t('sim.breeding.eggLaidTitle', { id: egg.id }),
      detail: t('sim.breeding.eggLaidDetail', {
        mother: female.name,
        donor: donor.donorName,
        chamber: targetChamber.name
      }),
      focusEntity: { type: 'chamber', id: targetChamber.id, label: targetChamber.name }
    }
  );
  return egg;
}

export function promoteCritterToShaman(
  state: GameState,
  critter: Critter,
  reason: 'apprenticeship' | 'self_awakening' | 'prodigy' | 'godmode'
): void {
  if (critter.role === 'shaman') return;
  critter.role = 'shaman';
  critter.apprenticeshipProgress = 100;
  critter.traits.selfReflection = Math.min(10, critter.traits.selfReflection + 1);
  addDomainExperience(critter, 'arcane', 8);
  addDomainExperience(critter, 'social', 5);

  const reasonMsg =
    reason === 'apprenticeship'
      ? t('sim.breeding.ascendApprenticeship')
      : reason === 'self_awakening'
        ? t('sim.breeding.ascendSelfAwakening')
        : reason === 'prodigy'
          ? t('sim.breeding.ascendProdigy')
          : t('sim.breeding.ascendGodmode');

  addLog(
    state,
    'discovery',
    t('sim.breeding.logAscension', { name: critter.name, reason: reasonMsg }),
    {
      title: t('sim.breeding.ascensionTitle', { name: critter.name }),
      detail: t('sim.breeding.ascensionDetail', { name: critter.name, reason: reasonMsg }),
      focusEntity: { type: 'critter', id: critter.id, label: critter.name }
    }
  );
}

export function resolveProdigyAwakeningChoice(
  state: GameState,
  critterId: string,
  choiceId: string
): void {
  state.pendingEvents = state.pendingEvents.filter((ev) => ev.prodigyCritterId !== critterId);
  const critter = state.critters[critterId];
  if (!critter || critter.needs.health <= 0 || critter.role !== 'worker') return;

  if (choiceId === 'accept_awakening') {
    promoteCritterToShaman(state, critter, 'prodigy');
  } else {
    addDomainExperience(critter, 'arcane', 4);
    addLog(
      state,
      'info',
      t('sim.breeding.logDeclineProdigy', { name: critter.name })
    );
  }
}

export function toggleCaveBreeding(
  state: GameState
): { ok: true; enabled: boolean } | { ok: false; error: string } {
  if (!state.progression.facts.includes('brood_discipline')) {
    return {
      ok: false,
      error: t('sim.breeding.errorBroodRequired')
    };
  }
  const cave = state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.noActiveCave') };
  cave.breedingEnabled = !cave.breedingEnabled;
  addLog(
    state,
    'info',
    t('sim.breeding.logCaveBreeding', {
      state: cave.breedingEnabled ? t('inspector.overview.breedingStateOn') : t('inspector.overview.breedingStateOff'),
      cave: cave.name
    })
  );
  return { ok: true, enabled: cave.breedingEnabled };
}

export function toggleCritterBreeding(
  state: GameState,
  critterId: string
): { ok: true; allowBreeding: boolean } | { ok: false; error: string } {
  if (!state.progression.facts.includes('brood_discipline')) {
    return {
      ok: false,
      error: t('sim.breeding.errorBroodRequired')
    };
  }
  const critter = state.critters[critterId];
  if (!critter || critter.needs.health <= 0) {
    return { ok: false, error: t('sim.common.critterUnavailable') };
  }
  critter.allowBreeding = !critter.allowBreeding;
  return { ok: true, allowBreeding: critter.allowBreeding };
}

export function toggleAllCrittersBreeding(
  state: GameState
): { ok: true; allowBreeding: boolean; updatedCount: number } | { ok: false; error: string } {
  if (!state.progression.facts.includes('brood_discipline')) {
    return {
      ok: false,
      error: t('sim.breeding.errorBroodRequired')
    };
  }
  const critters = Object.values(state.critters).filter((c) => c.needs.health > 0);
  if (critters.length === 0) {
    return { ok: false, error: t('sim.breeding.errorNoLivingCritters') };
  }
  const targetAllow = !critters.every((c) => c.allowBreeding);
  for (const critter of critters) {
    critter.allowBreeding = targetAllow;
  }
  return { ok: true, allowBreeding: targetAllow, updatedCount: critters.length };
}

export function stepBreedingAndSexCycles(state: GameState): void {
  for (const cave of Object.values(state.caves)) {
    const caveCritters = Object.values(state.critters).filter(
      (c) => c.caveId === cave.id && c.needs.health > 0
    );
    if (caveCritters.length === 0) continue;

    // Emergency 0-Shaman safety net: immediately spark shaman_regalia Notion if no Shamans live
    const livingShamans = caveCritters.filter((c) => c.role === 'shaman');
    const livingAdults = caveCritters.filter((c) => c.role !== 'hatchling');
    if (livingShamans.length === 0 && livingAdults.length > 0) {
      const sharpest = [...livingAdults].sort(
        (a, b) =>
          b.traits.imagination +
          b.traits.awareness +
          b.traits.selfReflection +
          b.traits.rationality -
          (a.traits.imagination +
            a.traits.awareness +
            a.traits.selfReflection +
            a.traits.rationality)
      )[0];
      if (sparkNotionIfMissing(state, 'shaman_regalia', sharpest.id, 'reflection')) {
        addLog(
          state,
          'warning',
          t('sim.breeding.logZeroShaman', { name: sharpest.name })
        );
      }
    }

    // 1. Sequential Hermaphroditism & Gestation / Starvation Resorption / Post-Lay Cooldown
    for (const critter of livingAdults) {
      if (critter.postLayCooldownTicks > 0) {
        critter.postLayCooldownTicks = Math.max(0, critter.postLayCooldownTicks - 1);
      }

      // Sequential hermaphroditism (paused while a female is fertilized!)
      const cycleTicks = getSexCycleDurationTicks(critter.archetype);
      const sexPaused = critter.sex === 'female' && critter.fertilized;
      if (cycleTicks !== null && !sexPaused) {
        critter.sexCycleProgress += 100 / cycleTicks;
        if (critter.sexCycleProgress >= 100) {
          const prevSex = critter.sex;
          critter.sex = oppositeSex(prevSex);
          critter.sexCycleProgress = 0;

          recordWitnessedEvent(
            state,
            critter,
            'arcane',
            'sex_shifted',
            t('sim.breeding.witnessSexShifted', { prev: prevSex, next: critter.sex })
          );
          trySparkNotionFromObservation(state, critter, 'sex_shifted');

          addLog(
            state,
            'info',
            t('sim.breeding.logSexShifted', {
              name: critter.name,
              prev: prevSex === 'male' ? t('common.maleLower') : t('common.femaleLower'),
              next: critter.sex === 'male' ? t('common.maleLower') : t('common.femaleLower')
            }),
            {
              title: t('sim.breeding.sexShiftTitle', { name: critter.name }),
              detail: t('sim.breeding.sexShiftDetail', {
                name: critter.name,
                arch: critter.archetype,
                sex: critter.sex === 'male' ? t('common.maleLabel') : t('common.femaleLabel')
              }),
              focusEntity: { type: 'critter', id: critter.id, label: critter.name }
            }
          );
        }
      }

      // Active Gestation & Starvation Oosorption (Resorption)
      if (critter.sex === 'female' && critter.fertilized) {
        if (critter.needs.hunger <= STARVATION_OOSORPTION_HUNGER_THRESHOLD) {
          critter.needs.hunger = Math.min(
            100,
            critter.needs.hunger + STARVATION_OOSORPTION_HUNGER_RESTORE
          );
          critter.fertilized = false;
          critter.donorId = null;
          critter.donorSnapshot = null;
          critter.gestationProgress = 0;
          critter.starvingAlerted = false;

          recordWitnessedEvent(
            state,
            critter,
            'nursing',
            'egg_resorbed',
            t('sim.breeding.witnessResorbed')
          );
          trySparkNotionFromObservation(state, critter, 'egg_resorbed');

          addLog(
            state,
            'warning',
            t('sim.breeding.logResorbed', {
              name: critter.name,
              restore: STARVATION_OOSORPTION_HUNGER_RESTORE
            })
          );
          continue;
        }

        critter.gestationProgress = Math.min(
          100,
          critter.gestationProgress + 100 / GESTATION_DURATION_TICKS
        );
        if (critter.gestationProgress >= 100) {
          layFertilizedEggOnFloor(state, cave, critter);
        }
      }
    }

    // 2. Periodic Co-Location Fertilization Pass
    if (!cave.breedingEnabled) continue;
    if (state.tick % FERTILIZATION_CHECK_INTERVAL_TICKS !== 0) continue;

    const byChamber = new Map<string, Critter[]>();
    for (const c of livingAdults) {
      if (
        c.archetype === 'dragon_hatchling' ||
        !c.allowBreeding ||
        c.activity === 'on_mission' ||
        c.location.movingToChamberId !== null ||
        c.location.chamberId === 'SURFACE'
      ) {
        continue;
      }
      if (
        c.needs.hunger <= FERTILIZATION_MIN_HUNGER ||
        c.needs.energy <= FERTILIZATION_MIN_ENERGY
      ) {
        continue;
      }
      const list = byChamber.get(c.location.chamberId);
      if (list) list.push(c);
      else byChamber.set(c.location.chamberId, [c]);
    }

    for (const [chamberId, group] of byChamber.entries()) {
      if (group.length < 2) continue;
      const eligibleFemales = group.filter(
        (c) => c.sex === 'female' && !c.fertilized && c.postLayCooldownTicks <= 0
      );
      const eligibleMales = group.filter((c) => c.sex === 'male');
      if (eligibleFemales.length === 0 || eligibleMales.length === 0) continue;

      for (const female of eligibleFemales) {
        // Re-check eligible males whose energy is still above threshold
        const partnerPool = eligibleMales.filter(
          (m) => m.needs.energy > FERTILIZATION_MIN_ENERGY
        );
        if (partnerPool.length === 0) break;

        const male = partnerPool[nextInt(state, 0, partnerPool.length - 1)];
        const chance = computePairFertilizationChance(cave, chamberId, female, male);
        if (nextRandom(state) <= chance) {
          fertilizeCritterPair(state, female, male);
        }
      }
    }
  }
}
