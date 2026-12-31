import { COMPONENT_CATALOG } from '../data/components';
import {
  EGG_EXPOSURE_HEAT_THRESHOLD,
  EGG_EXPOSURE_LIGHT_THRESHOLD,
  EGG_EXPOSURE_MATERIAL_THRESHOLD,
  EGG_INCUBATION_TICKS,
  EGG_NEST_CAREGIVER_SPEED_BONUS,
  HATCHLING_MATURATION_TICKS,
  HATCHLING_START_SIZE
} from '../data/constants';
import { INCUBATION_RULE_DEFS, INCUBATION_RULES, IncubationRuleDef } from '../data/incubation';
import { t } from '../data/strings';
import {
  Cave,
  Chamber,
  CognitiveDomain,
  Critter,
  Egg,
  EggExposure,
  GameState,
  TraitKey
} from '../types/state';
import { addLog, createCritterEntity } from './factory';
import { trySparkNotionFromObservation } from './progression';
import { addItemCount } from './resources';
import { nextInt } from './rng';
import { addDomainExperience, recordWitnessedEvent } from './stats';

export function resolveIncubationRule(
  exposure: EggExposure,
  unlockedFacts: string[],
  dietExposure: Record<string, number> = {},
  stage: 'hatching' | 'maturation' = 'maturation'
): IncubationRuleDef | null {
  for (const rule of INCUBATION_RULES) {
    if (rule.matches(exposure, unlockedFacts, dietExposure, stage)) {
      return rule.def;
    }
  }
  return null;
}

export function resolveEggArchetype(
  egg: Egg,
  unlockedFacts: string[]
): Critter['archetype'] {
  const stage1Rule = resolveIncubationRule(egg.exposure, unlockedFacts, {}, 'hatching');
  if (stage1Rule?.archetype === 'dragon_hatchling') {
    return 'dragon_hatchling';
  }
  if (egg.lineageImprint) {
    return egg.lineageImprint.archetype;
  }
  return stage1Rule?.archetype ?? 'base';
}

export function deriveScaleColorFromExposure(
  exposure: EggExposure,
  ruleColor?: string
): string {
  if (ruleColor) return ruleColor;
  if ((exposure.materials.gold ?? 0) >= 120) return '#e2b95b';
  if ((exposure.materials.diamond ?? 0) >= 60 || (exposure.materials.gemstones ?? 0) >= 80) {
    return '#8ed9e8';
  }
  if ((exposure.materials.water ?? 0) >= 100) return '#58b4c9';
  if ((exposure.materials.bones ?? 0) >= 80) return '#d4ccb8';
  if (exposure.heatTicks >= 180) return '#ef7643';
  if (exposure.lightTicks <= 60 && exposure.heatTicks <= 90) return '#5c6684';
  return '#89cf88';
}

export function countEggsInNestSlot(
  state: GameState,
  caveId: string,
  chamberId: string,
  slotIndex: number,
  excludeEggId?: string
): number {
  let count = 0;
  for (const other of Object.values(state.eggs)) {
    if (other.id === excludeEggId || other.caveId !== caveId) continue;
    if (other.chamberId === chamberId && other.nestedSlotIndex === slotIndex) {
      count += 1;
    }
  }
  // Also count active inbound egg haul tasks targeting this slot so haulers don't overbook
  for (const critter of Object.values(state.critters)) {
    if (
      critter.caveId === caveId &&
      critter.needs.health > 0 &&
      critter.haulTask?.kind === 'haul_egg' &&
      critter.haulTask.eggId !== excludeEggId &&
      critter.haulTask.destChamberId === chamberId &&
      critter.haulTask.destSlotIndex === slotIndex
    ) {
      count += 1;
    }
  }
  return count;
}

export function findOpenEggNestSlotInChamber(
  state: GameState,
  caveId: string,
  chamber: Chamber,
  excludeEggId?: string,
  requireAutoGather = false
): number | null {
  if (!chamber.excavated) return null;
  const cap = Math.max(1, COMPONENT_CATALOG.egg_nest.eggCapacity);

  for (const slot of chamber.slots) {
    if (slot.component !== 'egg_nest' || slot.buildingComponent) continue;
    if (requireAutoGather && slot.autoGatherEggs === false) continue;
    const occupied = countEggsInNestSlot(state, caveId, chamber.id, slot.index, excludeEggId);
    if (occupied < cap) {
      return slot.index;
    }
  }
  return null;
}

export function toggleEggNestAutoGather(
  state: GameState,
  chamberId: string,
  slotIndex: number
): boolean {
  const cave = state.caves[state.activeCaveId];
  const slot = cave?.chambers[chamberId]?.slots[slotIndex];
  if (!slot || slot.component !== 'egg_nest') return false;
  slot.autoGatherEggs = slot.autoGatherEggs === false ? true : false;
  return true;
}

/**
 * Queues a loose floor egg for physical critter hauling to a chosen built Egg Nest chamber/slot.
 */
export function queueEggHaulToNest(
  state: GameState,
  eggId: string,
  targetChamberId: string,
  targetSlotIndex?: number
): { ok: true; slotIndex: number } | { ok: false; error: string } {
  const egg = state.eggs[eggId];
  if (!egg) return { ok: false, error: t('sim.incubation.errorEggNotFound') };
  const cave = state.caves[egg.caveId] ?? state.caves[state.activeCaveId];
  if (!cave) return { ok: false, error: t('sim.common.caveNotFound') };

  const targetChamber = cave.chambers[targetChamberId];
  if (!targetChamber || !targetChamber.excavated) {
    return { ok: false, error: t('sim.incubation.errorChamberNotExcavated') };
  }

  let chosenSlotIndex: number | null = null;
  if (targetSlotIndex !== undefined) {
    const slot = targetChamber.slots[targetSlotIndex];
    if (!slot || slot.component !== 'egg_nest' || slot.buildingComponent) {
      return { ok: false, error: t('sim.incubation.errorNotBuiltNest') };
    }
    const used = countEggsInNestSlot(state, cave.id, targetChamberId, targetSlotIndex, egg.id);
    if (used >= COMPONENT_CATALOG.egg_nest.eggCapacity) {
      return { ok: false, error: t('sim.incubation.errorNestSlotFull', { chamber: targetChamber.name }) };
    }
    chosenSlotIndex = targetSlotIndex;
  } else {
    chosenSlotIndex = findOpenEggNestSlotInChamber(state, cave.id, targetChamber, egg.id, false);
    if (chosenSlotIndex === null) {
      return {
        ok: false,
        error: t('sim.incubation.errorNoOpenNest', { chamber: targetChamber.name })
      };
    }
  }

  if (egg.chamberId === targetChamberId && egg.nestedSlotIndex === chosenSlotIndex) {
    return { ok: false, error: t('sim.incubation.errorAlreadyNested') };
  }

  // Un-nest from any prior slot so a hauler can pick it up cleanly
  egg.nestedSlotIndex = null;
  egg.targetNestChamberId = targetChamberId;
  egg.targetNestSlotIndex = chosenSlotIndex;

  addLog(
    state,
    'info',
    t('sim.incubation.logQueuedHaul', { eggId: egg.id, chamber: targetChamber.name })
  );
  return { ok: true, slotIndex: chosenSlotIndex };
}

/**
 * Direct Egg relocation helper (used by programmatic helpers/tests; nestles directly into an open
 * `egg_nest` slot when the target chamber has one).
 */
export function moveEggToChamber(
  state: GameState,
  eggId: string,
  targetChamberId: string
): { ok: true } | { ok: false; error: string } {
  const egg = state.eggs[eggId];
  if (!egg) {
    return { ok: false, error: t('sim.incubation.errorEggNotFound') };
  }

  const cave = state.caves[egg.caveId] ?? state.caves[state.activeCaveId];
  if (!cave) {
    return { ok: false, error: t('sim.common.caveNotFound') };
  }

  const targetChamber = cave.chambers[targetChamberId];
  if (!targetChamber || !targetChamber.excavated) {
    return { ok: false, error: t('sim.incubation.errorMustExcavateFirst') };
  }

  const eggNestSlots = targetChamber.slots.filter(
    (s) => s.component === 'egg_nest' && !s.buildingComponent
  );
  if (egg.chamberId === targetChamberId && (eggNestSlots.length === 0 || egg.nestedSlotIndex !== null)) {
    return { ok: false, error: t('sim.incubation.errorAlreadyInChamber') };
  }

  let nestSlotIndex: number | null = null;
  if (eggNestSlots.length > 0) {
    const openIdx = findOpenEggNestSlotInChamber(state, cave.id, targetChamber, egg.id, false);
    if (openIdx === null) {
      const totalCapacity = eggNestSlots.length * COMPONENT_CATALOG.egg_nest.eggCapacity;
      return {
        ok: false,
        error: t('sim.incubation.errorNestChamberFull', { chamber: targetChamber.name, cap: totalCapacity })
      };
    }
    nestSlotIndex = openIdx;
  }

  egg.chamberId = targetChamberId;
  egg.nestedSlotIndex = nestSlotIndex;
  egg.targetNestChamberId = null;
  egg.targetNestSlotIndex = null;

  addLog(
    state,
    'info',
    t('sim.incubation.logPlacedEgg', {
      chamber: targetChamber.name,
      suffix: nestSlotIndex !== null ? t('sim.incubation.eggNestSuffix') : ''
    })
  );
  return { ok: true };
}

function caveHasBuiltEggNest(cave: Cave): boolean {
  return Object.values(cave.chambers).some(
    (ch) =>
      ch.excavated &&
      ch.slots.some((s) => s.component === 'egg_nest' && !s.buildingComponent)
  );
}

function resolveMaturationRuleWithImprint(
  critter: Critter,
  unlockedFacts: string[]
): IncubationRuleDef | null {
  const normalRule = resolveIncubationRule(
    critter.eggExposure,
    unlockedFacts,
    critter.dietExposure,
    'maturation'
  );

  if (!critter.imprintedArchetype) {
    return normalRule;
  }

  // Draconic rites always take top precedence
  if (normalRule?.archetype === 'dragon_hatchling') {
    return normalRule;
  }

  // If normal environmental + diet matching already produced a variant of the imprinted archetype, use it
  if (normalRule && normalRule.archetype === critter.imprintedArchetype) {
    return normalRule;
  }

  // Check if a Stage-2 diet specialization of the imprinted archetype is satisfied by dietExposure
  for (const def of INCUBATION_RULE_DEFS) {
    if (def.archetype !== critter.imprintedArchetype) continue;
    if (def.requiredFact && !unlockedFacts.includes(def.requiredFact)) continue;
    if (def.minDietTags && Object.keys(def.minDietTags).length > 0) {
      const dietMet = Object.entries(def.minDietTags).every(
        ([tag, minMeals]) => (critter.dietExposure[tag] ?? 0) >= (minMeals ?? 0)
      );
      if (dietMet) {
        return def;
      }
    }
  }

  // Otherwise fall back to the base Stage-1 definition of the imprinted archetype
  return (
    INCUBATION_RULE_DEFS.find(
      (def) =>
        def.archetype === critter.imprintedArchetype &&
        !def.requiredFact &&
        (!def.minDietTags || Object.keys(def.minDietTags).length === 0)
    ) ?? normalRule
  );
}

/**
 * Per-tick Egg Nest incubation, Lineage Imprint hatching, & un-nested floor-egg cooling pass:
 * - Un-nested floor eggs (`nestedSlotIndex === null`) cool over ~3 days into edible `cold_egg`
 *   rations on `floorPile` (Day 1 starter clutch stays `starterProtected` until first Egg Nest is built).
 * - Nestled eggs inside a built `'egg_nest'` slot advance `0 -> 100` and accumulate environmental
 *   & material exposure.
 */
export function stepEggIncubation(state: GameState): void {
  const eggsList = Object.values(state.eggs);
  if (eggsList.length === 0) return;

  const carriedEggIds = new Set<string>();
  for (const c of Object.values(state.critters)) {
    if (c.needs.health > 0 && c.carryingEggId) {
      carriedEggIds.add(c.carryingEggId);
    }
  }

  // Lift Day 1 starter protection once a cave has built its first Egg Nest
  for (const cave of Object.values(state.caves)) {
    if (caveHasBuiltEggNest(cave)) {
      for (const egg of eggsList) {
        if (egg.caveId === cave.id && egg.starterProtected) {
          egg.starterProtected = false;
        }
      }
    }
  }

  // 1. Step un-nested floor eggs (cooling into cold_egg after ~3 days if neglected)
  for (const egg of eggsList) {
    if (carriedEggIds.has(egg.id)) continue;
    const cave = state.caves[egg.caveId];
    const chamber = cave?.chambers[egg.chamberId];
    if (!cave || !chamber) continue;

    // Validate nestedSlotIndex still points to an active built egg_nest
    if (egg.nestedSlotIndex !== null) {
      const slot = chamber.slots[egg.nestedSlotIndex];
      if (!slot || slot.component !== 'egg_nest' || slot.buildingComponent) {
        egg.nestedSlotIndex = null;
      }
    }

    if (egg.nestedSlotIndex === null) {
      if (!egg.starterProtected) {
        egg.viableTicksRemaining = Math.max(0, (egg.viableTicksRemaining ?? 3600) - 1);
        if (egg.viableTicksRemaining <= 0) {
          delete state.eggs[egg.id];
          addItemCount(chamber.floorPile, 'cold_egg', 1);
          addLog(
            state,
            'warning',
            t('sim.incubation.logCooled', { chamber: chamber.name })
          );
        }
      }
    }
  }

  // 2. Step nestled eggs grouped by chamber
  const nestedByChamber = new Map<string, Egg[]>();
  for (const egg of Object.values(state.eggs)) {
    if (carriedEggIds.has(egg.id) || egg.nestedSlotIndex === null) continue;
    const key = `${egg.caveId}::${egg.chamberId}`;
    const list = nestedByChamber.get(key);
    if (list) list.push(egg);
    else nestedByChamber.set(key, [egg]);
  }

  for (const group of nestedByChamber.values()) {
    const sample = group[0];
    const cave = state.caves[sample.caveId];
    const chamber = cave?.chambers[sample.chamberId];
    if (!cave || !chamber || !chamber.excavated) continue;

    const eggNestSlots = chamber.slots.filter(
      (s) => s.component === 'egg_nest' && !s.buildingComponent
    );
    if (eggNestSlots.length === 0) continue;

    const totalEggCap = eggNestSlots.reduce(
      (sum) => sum + Math.max(1, COMPONENT_CATALOG.egg_nest.eggCapacity),
      0
    );
    const activeEggs = group.slice(0, totalEggCap);

    const caregiver = Object.values(state.critters).find(
      (c) =>
        c.caveId === cave.id &&
        c.needs.health > 0 &&
        c.role !== 'hatchling' &&
        c.location.chamberId === chamber.id &&
        !c.location.movingToChamberId &&
        c.activity === 'working' &&
        c.assignment.mode === 'chamber' &&
        c.assignment.targetId === chamber.id &&
        (c.assignment.slotIndex === null ||
          eggNestSlots.some((s) => s.index === c.assignment.slotIndex))
    );

    const speedMult = caregiver ? 1 + EGG_NEST_CAREGIVER_SPEED_BONUS : 1;
    const progressDelta = (100 / EGG_INCUBATION_TICKS) * speedMult;

    for (const egg of activeEggs) {
      if (chamber.env.heat >= EGG_EXPOSURE_HEAT_THRESHOLD) {
        egg.exposure.heatTicks += 1;
      }
      if (chamber.env.light >= EGG_EXPOSURE_LIGHT_THRESHOLD) {
        egg.exposure.lightTicks += 1;
      }
      for (const [mat, intensity] of Object.entries(chamber.env.materialInfluence)) {
        if (intensity !== undefined && intensity >= EGG_EXPOSURE_MATERIAL_THRESHOLD) {
          egg.exposure.materials[mat] = (egg.exposure.materials[mat] ?? 0) + 1;
        }
      }
      if (chamber.env.elementalTag !== 'none') {
        const tag = chamber.env.elementalTag;
        egg.exposure.elemental[tag] = (egg.exposure.elemental[tag] ?? 0) + 1;
      }

      egg.progress = Math.min(100, egg.progress + progressDelta);

      if (egg.progress >= 100) {
        const envHatchRule = resolveIncubationRule(
          egg.exposure,
          state.progression.facts,
          {},
          'hatching'
        );
        const isDragon = envHatchRule?.archetype === 'dragon_hatchling';
        const usedImprint = !isDragon && egg.lineageImprint !== null;

        const imprintRule = usedImprint
          ? INCUBATION_RULE_DEFS.find(
              (d) =>
                d.archetype === egg.lineageImprint!.archetype &&
                !d.requiredFact &&
                (!d.minDietTags || Object.keys(d.minDietTags).length === 0)
            )
          : null;

        const hatchRule = isDragon ? envHatchRule : usedImprint ? imprintRule : envHatchRule;
        const archetype = isDragon
          ? 'dragon_hatchling'
          : usedImprint
            ? egg.lineageImprint!.archetype
            : hatchRule?.archetype ?? 'base';
        const scaleColor = isDragon
          ? hatchRule?.scaleColor ?? '#d9415d'
          : usedImprint
            ? egg.lineageImprint!.scaleColor
            : deriveScaleColorFromExposure(egg.exposure, hatchRule?.scaleColor);
        const exposureClone: EggExposure = JSON.parse(JSON.stringify(egg.exposure));

        delete state.eggs[egg.id];

        const hatchling = createCritterEntity(state, {
          caveId: cave.id,
          chamberId: chamber.id,
          role: 'hatchling',
          scaleColor,
          size: HATCHLING_START_SIZE,
          sex: egg.guaranteedSex ?? undefined,
          parentNames: egg.parentNames ?? null
        });
        hatchling.archetype = archetype;
        hatchling.imprintedArchetype = usedImprint ? egg.lineageImprint!.archetype : null;
        hatchling.geneticSizeOffset = egg.inheritedSizeOffset ?? 0;
        if (egg.inheritedTraits) {
          hatchling.traits = { ...egg.inheritedTraits };
        }
        hatchling.eggExposure = exposureClone;
        hatchling.dietExposure = {};
        hatchling.preferredFoodTags = [...(hatchRule?.preferredFoodTags ?? [])];
        hatchling.requiredFoodTags = [...(hatchRule?.requiredFoodTags ?? [])];
        hatchling.growthProgress = 0;
        state.critters[hatchling.id] = hatchling;

        if (usedImprint) {
          const observer =
            caregiver ??
            Object.values(state.critters).find(
              (c) => c.caveId === cave.id && c.needs.health > 0 && c.role !== 'hatchling'
            );
          if (observer) {
            recordWitnessedEvent(
              state,
              observer,
              'arcane',
              'imprinted_hatch',
              t('sim.incubation.witnessImprinted', { name: hatchling.name, arch: archetype })
            );
            trySparkNotionFromObservation(state, observer, 'imprinted_hatch');
          }
        }

        addLog(
          state,
          'discovery',
          t('sim.incubation.logHatch', {
            chamber: chamber.name,
            name: hatchling.name,
            sex: hatchling.sex === 'male' ? t('common.maleSymbol') : t('common.femaleSymbol'),
            arch: archetype,
            imprint: usedImprint ? t('sim.incubation.hatchImprintTag') : ''
          }),
          {
            kind: 'hatch',
            title: t('sim.incubation.hatchTitle', { name: hatchling.name }),
            detail: t('sim.incubation.hatchDetail', {
              arch: archetype,
              sex: hatchling.sex === 'male' ? t('common.maleLabel') : t('common.femaleLabel'),
              imprint: usedImprint ? t('sim.incubation.hatchImprintDetail') : '',
              parents: hatchling.parentNames
                ? t('sim.incubation.hatchParentsDetail', {
                    parentA: hatchling.parentNames[0],
                    parentB: hatchling.parentNames[1]
                  })
                : '',
              chamber: chamber.name
            }),
            focusEntity: { type: 'critter', id: hatchling.id, label: hatchling.name }
          }
        );
      }
    }

    for (const slot of eggNestSlots) {
      const slotEggs = Object.values(state.eggs).filter(
        (e) =>
          e.caveId === cave.id &&
          e.chamberId === chamber.id &&
          e.nestedSlotIndex === slot.index
      );
      const maxProg = slotEggs.length > 0 ? Math.max(...slotEggs.map((e) => e.progress)) : 0;
      slot.workProgress = Math.min(100, maxProg);
    }
  }
}

/**
 * Stage 2 Development:
 * Matures juvenile `role === 'hatchling'` critters (`growthProgress` `0 -> 100`), growing
 * physical `size` smoothly, initializing random adult `sexCycleProgress`, and evaluating
 * combined `eggExposure` (or `imprintedArchetype`) + `dietExposure` rules at 100%.
 */
export function stepHatchlingMaturation(state: GameState): void {
  for (const critter of Object.values(state.critters)) {
    if (critter.needs.health <= 0 || critter.role !== 'hatchling') continue;

    critter.growthProgress = Math.min(
      100,
      critter.growthProgress + 100 / HATCHLING_MATURATION_TICKS
    );

    const previewRule = resolveMaturationRuleWithImprint(critter, state.progression.facts);
    const sizeOffset = critter.geneticSizeOffset ?? 0;
    const targetAdultSize = Math.max(
      0.78,
      Math.min(1.4, (previewRule?.adultSize ?? 1.0) + sizeOffset)
    );
    const progressRatio = critter.growthProgress / 100;
    critter.size = Number(
      (HATCHLING_START_SIZE + (targetAdultSize - HATCHLING_START_SIZE) * progressRatio).toFixed(2)
    );

    if (critter.growthProgress >= 100) {
      critter.growthProgress = 100;
      critter.role = 'worker';
      critter.sexCycleProgress = nextInt(state, 10, 65);

      const finalRule = previewRule;
      if (finalRule) {
        critter.archetype = finalRule.archetype;
        critter.size = Number(targetAdultSize.toFixed(2));
        if (!critter.imprintedArchetype && finalRule.scaleColor) {
          critter.scaleColor = finalRule.scaleColor;
        }
        critter.preferredFoodTags = [...(finalRule.preferredFoodTags ?? [])];
        critter.requiredFoodTags = [...(finalRule.requiredFoodTags ?? [])];

        if (finalRule.traitBonuses) {
          for (const [k, delta] of Object.entries(finalRule.traitBonuses) as Array<
            [TraitKey, number]
          >) {
            if (delta) {
              critter.traits[k] = Math.max(1, Math.min(10, critter.traits[k] + delta));
            }
          }
        }
        if (finalRule.domainBonuses) {
          for (const [dom, xp] of Object.entries(finalRule.domainBonuses) as Array<
            [CognitiveDomain, number]
          >) {
            if (xp) addDomainExperience(critter, dom, xp);
          }
        }
      }

      addLog(
        state,
        'good',
        t('sim.incubation.logMatured', {
          name: critter.name,
          sex: critter.sex === 'male' ? t('common.maleSymbol') : t('common.femaleSymbol'),
          form: finalRule?.name ?? critter.archetype
        }),
        {
          title: t('sim.incubation.maturedTitle', { name: critter.name }),
          detail: t('sim.incubation.maturedDetail', {
            form: finalRule?.name ?? critter.archetype,
            size: critter.size.toFixed(2),
            desc: finalRule?.description ?? t('sim.incubation.maturedDefaultDesc')
          }),
          focusEntity: { type: 'critter', id: critter.id, label: critter.name }
        }
      );
    }
  }
}
