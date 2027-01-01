import { describe, expect, it } from 'vitest';

import {
  BASELINE_SURVIVAL_GRUBS,
  DEFAULT_INTRO_QUICKSTART_POINTS,
  EMERGENCY_ESCAPE_SINGE_DAMAGE,
  GRUB_SPORES_BONUS_GRUBS,
  STARVATION_OOSORPTION_HUNGER_RESTORE
} from '../src/data/constants';
import { getIntroLootPointCost, INTRO_LOOT_CATALOG } from '../src/data/introMap';
import { getItemDef } from '../src/data/items';
import { t } from '../src/data/strings';
import { stepSimulationMany } from '../src/sim/engine';
import { moveCritterToward } from '../src/sim/needs';
import { getChamberSmokeWorkMultiplier, stepCaveEnvironment } from '../src/sim/environment';
import {
  createCritterEntity,
  createEggEntity,
  createTitleGameState,
  sparkNotionIfMissing
} from '../src/sim/factory';
import {
  moveEggToChamber,
  stepEggIncubation,
  toggleEggNestAutoGather
} from '../src/sim/incubation';
import {
  fertilizeCritterPair,
  layFertilizedEggOnFloor,
  toggleCaveBreeding
} from '../src/sim/breeding';
import {
  performIntroGrab,
  performIntroMove,
  startBurningVillageIntro,
  startFallenCaveEscapeIntro,
  startQuickStartDay1
} from '../src/sim/intro';
import {
  buildCaveJobBoard,
  calculateCaveFoodReserve,
  cleanupStaleNotionTransfers,
  countModifiedJobPriorities,
  DEFAULT_JOB_PRIORITIES,
  getCaveJobPriority,
  getShamanContemplationCandidates,
  resetCaveJobPriority,
  selectShamanContemplationNotion,
  setCaveAutoForageThreshold,
  setCaveJobPriority,
  stepJobBoardAssignments,
  toggleCritterJobDuty
} from '../src/sim/jobs';
import {
  assignCritterToTarget,
  equipItemOnCritter,
  installConnectionEnhancement,
  planFreeformChamberDig,
  planPocketChamberDig,
  queueSlotComponentBuild,
  queueSlotEquipmentCraft,
  startExpandChamberToLarge,
  toggleFirePitLit,
  toggleSlotAllowedCategory,
  unequipSlotOnCritter
} from '../src/sim/logistics';
import { dispatchSurfaceForage, resolveMissionChoice } from '../src/sim/missions';
import { FACT_CATALOG, NOTION_CATALOG } from '../src/data/progression';
import {
  computeFlawedImaginationChance,
  dismissShamanNotion,
  isNotionAvailableToSpark,
  advanceWorkshopWork,
  cancelActiveIdea,
  promoteNotionToIdea,
  reorderActiveIdea,
  sparkNotionForCritter,
  startTabletDecoding,
  stepCritterReflection,
  stepNotionSparking,
  trySparkImaginedNotion,
  trySparkNotionFromObservation
} from '../src/sim/progression';
import { drawEquippedGearOverlays } from '../src/render/caveRenderer';
import {
  addItemCount,
  canSlotStoreItem,
  chooseBestFoodItemFromInventory,
  createChamberSlot,
  getItemCount,
  sumFoodCount,
  syncCaveStockpiles
} from '../src/sim/resources';
import {
  addDomainExperience,
  getDerivedStealth,
  getEffectiveCarryBulk,
  getEffectiveTrait,
  hasFullShamanMantle,
  isMentallyGifted,
  recordWitnessedEvent
} from '../src/sim/stats';
import {
  dismissActiveTutorialPrompt,
  setTutorialEnabled,
  stepTutorialMilestones
} from '../src/sim/tutorial';
import { ALL_COGNITIVE_DOMAINS, Chamber, ComponentType, GameState } from '../src/types/state';

describe('Burning Village Intro & Generational Lineage Escape', () => {
  it('completes a 3-item Burning Village route and carries exact items into Day 1', () => {
    let state = startBurningVillageIntro(createTitleGameState(12345));
    expect(state.phase).toBe('intro');

    state = performIntroMove(state, 'spore_cellar');
    state = performIntroGrab(state);
    state = performIntroMove(state, 'hatchery_tent');
    state = performIntroGrab(state);
    state = performIntroMove(state, 'chief_den');
    state = performIntroGrab(state);
    state = performIntroMove(state, 'mountain_exit');

    expect(state.phase).toBe('playing');
    const cave = state.caves[state.activeCaveId];
    expect(getItemCount(cave.stockpiles, 'grubs')).toBe(
      BASELINE_SURVIVAL_GRUBS + GRUB_SPORES_BONUS_GRUBS
    );
    expect(getItemCount(cave.stockpiles, 'gold')).toBe(2);
    expect(getItemCount(cave.stockpiles, 'copper')).toBe(6);
    expect(Object.keys(state.eggs).length).toBe(3);
    expect(state.progression.facts).toContain('grub_farm');
    expect(state.progression.facts).toContain('treasure_horde');
  });

  it('rescues the 2-action Trapped Adult Critter plus 2 items within 8 turns', () => {
    let state = startBurningVillageIntro(createTitleGameState(54321));

    state = performIntroMove(state, 'collapsed_hut');
    state = performIntroGrab(state);
    expect(state.intro?.rescuedCritters).toBe(1);
    expect(state.intro?.turn).toBe(3);

    state = performIntroMove(state, 'village_hearth');
    state = performIntroGrab(state);
    state = performIntroMove(state, 'chief_den');
    state = performIntroGrab(state);
    state = performIntroMove(state, 'mountain_exit');

    expect(state.phase).toBe('playing');
    const critters = Object.values(state.critters);
    expect(critters.length).toBe(2);
    expect(critters.some((c) => c.role === 'shaman')).toBe(true);
    expect(critters.some((c) => c.role === 'worker')).toBe(true);
    expect(state.progression.facts).toContain('fire_pit');
  });

  it('allows rescuing the Trapped Critter, grabbing the Draconic Tablet, and escaping cleanly without burning', () => {
    let state = startBurningVillageIntro(createTitleGameState(54322));

    state = performIntroMove(state, 'collapsed_hut'); // Turn 1
    state = performIntroGrab(state); // Turns 2-3 (trapped_critter)
    expect(state.intro?.rescuedCritters).toBe(1);

    state = performIntroMove(state, 'shrine_alcove'); // Turn 4 (direct edge!)
    state = performIntroGrab(state); // Turn 5 (draconic_tablet)
    expect(state.phase).toBe('intro');
    expect(state.intro?.collectedItems).toContain('draconic_tablet');

    state = performIntroMove(state, 'chief_den'); // Turn 6
    state = performIntroMove(state, 'mountain_exit'); // Turn 7

    expect(state.phase).toBe('playing');
    expect(Object.values(state.critters).length).toBe(2);
    expect(state.progression.tablets['tablet_1'].found).toBe(true);
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    expect(shaman.needs.health).toBe(100);
  });

  it('triggers soft-lock emergency escape (dropping last item & singeing Shaman) if turns expire', () => {
    let state = startBurningVillageIntro(createTitleGameState(777));
    state = performIntroGrab(state);
    state = performIntroMove(state, 'shrine_alcove');
    state = performIntroGrab(state);

    while (state.phase === 'intro' && state.intro) {
      const nextId = state.intro.playerNodeId === 'chief_den' ? 'hatchery_tent' : 'chief_den';
      state = performIntroMove(state, nextId);
    }

    expect(state.phase).toBe('playing');
    const shaman = Object.values(state.critters)[0];
    expect(shaman.needs.health).toBe(100 - EMERGENCY_ESCAPE_SINGE_DAMAGE);
    expect(state.progression.facts).toContain('fire_pit');
    expect(state.progression.tablets['tablet_1'].found).toBe(false);
  });

  it('enforces the Quick Start point-buy budget derived from actionCost + slotCost', () => {
    expect(DEFAULT_INTRO_QUICKSTART_POINTS).toBe(6);
    expect(getIntroLootPointCost(INTRO_LOOT_CATALOG.trapped_critter)).toBe(2);
    expect(getIntroLootPointCost(INTRO_LOOT_CATALOG.draconic_tablet)).toBe(3);
    expect(getIntroLootPointCost(INTRO_LOOT_CATALOG.grub_spores)).toBe(2);
    expect(getIntroLootPointCost(INTRO_LOOT_CATALOG.ember_jar)).toBe(2);
    expect(getIntroLootPointCost(INTRO_LOOT_CATALOG.extra_eggs)).toBe(2);
    expect(getIntroLootPointCost(INTRO_LOOT_CATALOG.shiny_trinkets)).toBe(2);
    expect(getIntroLootPointCost(INTRO_LOOT_CATALOG.inscribed_tablet)).toBe(2);

    // 3 standard items = 6 pts (allowed)
    const okSix = startQuickStartDay1(createTitleGameState(111), [
      'grub_spores',
      'ember_jar',
      'trapped_critter'
    ]);
    expect(okSix.ok).toBe(true);

    // Draconic Tablet (3) + 1 standard item (2) = 5 pts (allowed)
    const okTablet = startQuickStartDay1(createTitleGameState(112), [
      'draconic_tablet',
      'trapped_critter'
    ]);
    expect(okTablet.ok).toBe(true);

    // Draconic Tablet (3) + 2 standard items (4) = 7 pts (rejected, even if <= 3 slots)
    const overTablet = startQuickStartDay1(createTitleGameState(113), [
      'draconic_tablet',
      'ember_jar',
      'trapped_critter'
    ]);
    expect(overTablet.ok).toBe(false);
    if (!overTablet.ok) {
      expect(overTablet.error).toBe(t('sim.intro.errorPointsLimit', { points: 7, limit: 6 }));
    }

    // 4 standard items (incl. 0-slot trapped_critter) = 8 pts (rejected)
    const overFour = startQuickStartDay1(createTitleGameState(114), [
      'grub_spores',
      'ember_jar',
      'extra_eggs',
      'trapped_critter'
    ]);
    expect(overFour.ok).toBe(false);
    if (!overFour.ok) {
      expect(overFour.error).toBe(t('sim.intro.errorPointsLimit', { points: 8, limit: 6 }));
    }
  });
});

describe('Cave Mode Digging, Physical Hauling, Food Loop, Foraging, & Starvation', () => {
  it('consumes food over time, builds & staffs a Grub Farm via physical hauling, and flips food delta positive', () => {
    const start = startQuickStartDay1(createTitleGameState(2026), [
      'grub_spores',
      'ember_jar',
      'trapped_critter'
    ]);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const initialFood = sumFoodCount(cave.stockpiles);

    expect(cave.foodLedger.projectedNetPerDay).toBeLessThan(0);

    const digRes = planFreeformChamberDig(
      state,
      'chamber_starter',
      { x: 495, y: 335 },
      'small'
    );
    expect(digRes.ok).toBe(true);
    if (!digRes.ok) return;

    const [shaman, worker] = Object.values(state.critters);
    assignCritterToTarget(state, worker.id, 'chamber', digRes.chamberId, null);

    stepSimulationMany(state, 240);
    const farmChamber = cave.chambers[digRes.chamberId];
    expect(farmChamber.excavated).toBe(true);
    expect(getItemCount(cave.stockpiles, 'stone')).toBeGreaterThanOrEqual(4);
    expect(getItemCount(cave.stockpiles, 'clay')).toBeGreaterThanOrEqual(2);
    expect(worker.domainExperience.earth).toBeGreaterThan(0);

    stepSimulationMany(state, 400);
    const foodBeforeFarm = sumFoodCount(cave.stockpiles);
    expect(foodBeforeFarm).toBeLessThan(initialFood);

    const buildRes = queueSlotComponentBuild(state, farmChamber.id, 0, 'grub_farm');
    expect(buildRes.ok).toBe(true);
    assignCritterToTarget(state, worker.id, 'chamber', farmChamber.id, 0);
    assignCritterToTarget(state, shaman.id, 'idle');

    stepSimulationMany(state, 480);
    expect(farmChamber.slots[0].component).toBe('grub_farm');
    expect(cave.foodLedger.projectedNetPerDay).toBeGreaterThan(0);

    const foodAtFarmCompletion = sumFoodCount(cave.stockpiles);
    stepSimulationMany(state, 1200);
    const foodAfterOneDay = sumFoodCount(cave.stockpiles);
    expect(foodAfterOneDay).toBeGreaterThan(foodAtFarmCompletion);
  });

  it('supports multi-step Surface Foraging (autonomous filter & interactive Shaman choices) that sparks Notions', () => {
    const start = startQuickStartDay1(createTitleGameState(8080), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    expect(state.progression.facts).not.toContain('grub_farm');

    // Interactive Shaman foray triggers pendingEvents choice modal
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const interactiveRes = dispatchSurfaceForage(state, shaman.id, {
      filterCategories: ['bugs', 'firewood'],
      interactive: true
    });
    expect(interactiveRes.ok).toBe(true);
    stepSimulationMany(state, 160);
    expect(state.pendingEvents.length).toBeGreaterThanOrEqual(1);
    const ev = state.pendingEvents[0];
    expect(ev.missionId).toBeDefined();
    resolveMissionChoice(state, ev.missionId!, 'engage');
    expect(state.pendingEvents.length).toBe(0);
    // Finish remaining foray steps
    while (Object.keys(state.missions).length > 0) {
      stepSimulationMany(state, 40);
      if (state.pendingEvents.length > 0 && state.pendingEvents[0].missionId) {
        resolveMissionChoice(state, state.pendingEvents[0].missionId, 'engage');
      }
    }

    // Autonomous targeted trips targeting bugs & firewood until grub_farm Notion sparks
    let trips = 0;
    while (!shaman.notions.some((n) => n.defId === 'grub_farm') && trips < 12) {
      trips += 1;
      const res = dispatchSurfaceForage(state, shaman.id, {
        filterCategories: ['bugs', 'firewood'],
        interactive: false
      });
      expect(res.ok).toBe(true);
      stepSimulationMany(state, 420);
    }

    expect(shaman.notions.some((n) => n.defId === 'grub_farm')).toBe(true);
    expect(state.progression.facts).not.toContain('grub_farm');
    expect(shaman.witnessedEvents.length).toBeGreaterThan(0);
  });

  it('triggers starvation Game Over when food runs out and launches "...or is it?" fallen-cave escape with Ancestral Fact', () => {
    const start = startQuickStartDay1(createTitleGameState(3333), ['grub_spores']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    let state = start.state;
    const cave = state.caves[state.activeCaveId];

    delete cave.chambers['chamber_starter'].slots[0].stored.grubs;
    for (const c of Object.values(state.critters)) {
      c.carriedRations = [];
      c.needs.hunger = 2;
      c.needs.health = 15;
    }

    const critterNames = Object.values(state.critters).map((c) => c.name);
    stepSimulationMany(state, 350);
    expect(state.phase).toBe('gameover');
    expect(Object.keys(state.critters).length).toBe(0);
    expect(
      state.eventLog.some((e) =>
        critterNames.some(
          (name) =>
            e.text === t('sim.needs.logStarving', { name }) ||
            e.text === t('sim.needs.logStarvedDead', { name })
        )
      )
    ).toBe(true);

    state = startFallenCaveEscapeIntro(state);
    expect(state.phase).toBe('intro');
    expect(state.intro?.setting).toBe('fallen_cave');
    expect(state.lineage.generation).toBe(2);
    expect(state.intro?.retainedAncestralFact).toBe('grub_farm');

    const exitState = performIntroMove(
      {
        ...state,
        intro: {
          ...state.intro!,
          playerNodeId:
            state.intro!.edges.find((e) => e.toId === 'SURFACE')?.fromId ??
            state.intro!.edges.find((e) => e.fromId === 'SURFACE')?.toId ??
            state.intro!.playerNodeId
        }
      },
      'SURFACE'
    );

    expect(exitState.phase).toBe('playing');
    expect(exitState.lineage.generation).toBe(2);
    expect(exitState.progression.facts).toContain('grub_farm');
  });

  it('recovers energy & heals HP faster in a Sleeping Den than bare stone and refills rations at Cache on waking', () => {
    const floorRun = startQuickStartDay1(createTitleGameState(9191), ['grub_spores']);
    const bedRun = startQuickStartDay1(createTitleGameState(9191), ['grub_spores', 'ember_jar']);
    expect(floorRun.ok && bedRun.ok).toBe(true);
    if (!floorRun.ok || !bedRun.ok) return;

    const bedState = bedRun.state;
    const bedCave = bedState.caves[bedState.activeCaveId];
    const dig = planFreeformChamberDig(bedState, 'chamber_starter', { x: 458, y: 325 }, 'small');
    expect(dig.ok).toBe(true);
    if (!dig.ok) return;

    const bedShaman = Object.values(bedState.critters)[0];
    assignCritterToTarget(bedState, bedShaman.id, 'chamber', dig.chamberId, null);
    stepSimulationMany(bedState, 220);
    expect(bedCave.chambers[dig.chamberId].excavated).toBe(true);

    const denBuild = queueSlotComponentBuild(bedState, dig.chamberId, 0, 'den');
    expect(denBuild.ok).toBe(true);
    assignCritterToTarget(bedState, bedShaman.id, 'chamber', dig.chamberId, 0);
    stepSimulationMany(bedState, 320);
    expect(bedCave.chambers[dig.chamberId].slots[0].component).toBe('den');

    const floorShaman = Object.values(floorRun.state.critters)[0];
    floorShaman.needs.energy = 10;
    floorShaman.needs.health = 60;
    floorShaman.carriedRations = [];

    bedShaman.location = {
      chamberId: dig.chamberId,
      movingToChamberId: null,
      pathQueue: [],
      travelProgress: 0
    };
    bedShaman.needs.energy = 10;
    bedShaman.needs.health = 60;
    bedShaman.carriedRations = [];

    stepSimulationMany(floorRun.state, 120);
    stepSimulationMany(bedState, 120);
    expect(bedShaman.needs.energy).toBeGreaterThan(floorShaman.needs.energy + 25);
    expect(bedShaman.needs.health).toBeGreaterThan(floorShaman.needs.health + 10);

    const stashBeforeWake = getItemCount(
      bedCave.chambers['chamber_starter'].slots[0].stored,
      'grubs'
    );
    stepSimulationMany(bedState, 220);
    expect(bedShaman.carriedRations.length).toBeGreaterThan(0);
    expect(
      getItemCount(bedCave.chambers['chamber_starter'].slots[0].stored, 'grubs')
    ).toBeLessThan(stashBeforeWake);
  });

  it('vents Fire Pit smoke near SURFACE (raising Visibility) and excavates Geological Pockets via fog-of-rock', () => {
    const start = startQuickStartDay1(createTitleGameState(6060), ['ember_jar']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const baseVis = cave.metrics.visibility;

    const visCounts = Object.values(cave.pockets).map((p) => p.visibility);
    expect(visCounts.some((v) => v === 'revealed' || v === 'sensed')).toBe(true);

    const reachablePocket = Object.values(cave.pockets).find((p) => p.visibility === 'revealed');
    if (reachablePocket) {
      const pDig = planPocketChamberDig(state, reachablePocket.id, 'chamber_starter');
      if (pDig.ok) {
        const shaman = Object.values(state.critters)[0];
        assignCritterToTarget(state, shaman.id, 'chamber', pDig.chamberId, null);
        stepSimulationMany(state, 220);
        expect(cave.chambers[pDig.chamberId].excavated).toBe(true);
        expect(cave.chambers[pDig.chamberId].env.elementalTag).toBe(reachablePocket.elementalTag);
      }
    }

    const nearDig = planFreeformChamberDig(state, 'chamber_starter', { x: 455, y: 315 }, 'small');
    expect(nearDig.ok).toBe(true);
    if (!nearDig.ok) return;

    const shaman = Object.values(state.critters)[0];
    assignCritterToTarget(state, shaman.id, 'chamber', nearDig.chamberId, null);
    stepSimulationMany(state, 220);

    const fpBuild = queueSlotComponentBuild(state, nearDig.chamberId, 0, 'fire_pit');
    expect(fpBuild.ok).toBe(true);
    assignCritterToTarget(state, shaman.id, 'chamber', nearDig.chamberId, 0);
    stepSimulationMany(state, 320);

    expect(cave.chambers[nearDig.chamberId].slots[0].component).toBe('fire_pit');
    expect(cave.metrics.visibility).toBeGreaterThan(baseVis);

    toggleFirePitLit(state, nearDig.chamberId, 0);
    stepSimulationMany(state, 20);
    expect(cave.metrics.visibility).toBe(baseVis);
  });
});

function makeBuiltChamber(
  state: GameState,
  from: string,
  pos: { x: number; y: number },
  components: Array<ComponentType | null>
): Chamber {
  const offsets = [[0, 0], [0, 30], [0, -30], [25, 45], [25, -45], [-20, 60]];
  let dig: ReturnType<typeof planFreeformChamberDig> = { ok: false, error: 'none' };
  for (const [dx, dy] of offsets) {
    dig = planFreeformChamberDig(state, from, { x: pos.x + dx, y: pos.y + dy }, 'small');
    if (dig.ok) break;
  }
  if (!dig.ok) throw new Error('dig failed: ' + dig.error);
  const cave = state.caves[state.activeCaveId];
  const ch = cave.chambers[dig.chamberId];
  ch.excavated = true;
  ch.digProgress = 100;
  ch.slots = components.map((c, i) => createChamberSlot(i, c));
  return ch;
}

describe('Phase 1.5 Data Model Alignment: Gear, Derived Stealth, Healing, Filters, & Two-Stage Breeding', () => {
  it('enforces 1H/2H equipment rules, boosts carryBulk with woven_sack, and derives Stealth from size + gear', () => {
    const start = startQuickStartDay1(createTitleGameState(9001), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters)[0];
    const stash = cave.chambers['chamber_starter'].slots[0].stored;

    addItemCount(stash, 'woven_sack', 1);
    addItemCount(stash, 'wooden_spear', 1);
    addItemCount(stash, 'heavy_pike', 1);
    addItemCount(stash, 'moss_cloak', 1);
    syncCaveStockpiles(cave, state.critters);

    const baseBulk = getEffectiveCarryBulk(shaman);
    const baseStealth = getDerivedStealth(shaman, cave);

    expect(equipItemOnCritter(state, shaman.id, 'woven_sack').ok).toBe(true);
    expect(equipItemOnCritter(state, shaman.id, 'wooden_spear').ok).toBe(true);
    expect(shaman.equipment.mainHand).toBe('woven_sack');
    expect(shaman.equipment.offHand).toBe('wooden_spear');
    expect(getEffectiveCarryBulk(shaman)).toBe(baseBulk + 6);

    // Equipping a 2H weapon returns both 1H items to cave storage and clears offHand
    expect(equipItemOnCritter(state, shaman.id, 'heavy_pike').ok).toBe(true);
    expect(shaman.equipment.mainHand).toBe('heavy_pike');
    expect(shaman.equipment.offHand).toBeNull();
    expect(getItemCount(cave.stockpiles, 'woven_sack')).toBe(1);
    expect(getItemCount(cave.stockpiles, 'wooden_spear')).toBe(1);

    // Moss cloak boosts derived stealth
    expect(equipItemOnCritter(state, shaman.id, 'moss_cloak').ok).toBe(true);
    expect(getDerivedStealth(shaman, cave)).toBeGreaterThan(baseStealth);

    expect(unequipSlotOnCritter(state, shaman.id, 'mainHand').ok).toBe(true);
    expect(shaman.equipment.mainHand).toBeNull();
  });

  it('supports per-slot storage category toggles and restorative food conservation', () => {
    const start = startQuickStartDay1(createTitleGameState(9002), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterSlot = cave.chambers['chamber_starter'].slots[0];

    expect(canSlotStoreItem(starterSlot, 'stone')).toBe(true);
    expect(toggleSlotAllowedCategory(state, 'chamber_starter', 0, 'material')).toBe(true);
    expect(canSlotStoreItem(starterSlot, 'stone')).toBe(false);
    expect(canSlotStoreItem(starterSlot, 'grubs')).toBe(true);

    // Restorative conservation: healthy critter chooses grubs over sweetroot; injured chooses sweetroot!
    const shaman = Object.values(state.critters)[0];
    const mixedFood = { grubs: 3, sweetroot: 2 };
    shaman.needs.health = 100;
    expect(chooseBestFoodItemFromInventory(shaman, mixedFood)).toBe('grubs');
    shaman.needs.health = 50;
    expect(chooseBestFoodItemFromInventory(shaman, mixedFood)).toBe('sweetroot');
  });

  it('tends injured critters at a staffed Shaman Workshop when no Idea is queued', () => {
    const start = startQuickStartDay1(createTitleGameState(9003), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);

    worker.needs.health = 55;
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepSimulationMany(state, 160);

    expect(worker.needs.health).toBeGreaterThan(58);
    expect(shaman.domainExperience.nursing).toBeGreaterThan(8);
  });

  it("ponders a sparked Notion into an Idea and a permanent Fact in the Shaman's Workshop", () => {
    const start = startQuickStartDay1(createTitleGameState(4141), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;

    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);

    expect(sparkNotionIfMissing(state, 'grub_farm', shaman.id)).toBe(true);
    expect(state.progression.facts).not.toContain('grub_farm');

    const promoted = promoteNotionToIdea(state, shaman.id, 'grub_farm');
    expect(promoted.ok).toBe(true);
    expect(Object.keys(state.progression.activeIdeas).length).toBe(1);

    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepSimulationMany(state, 800);

    expect(state.progression.facts).toContain('grub_farm');
    expect(Object.keys(state.progression.activeIdeas).length).toBe(0);
    expect(
      state.eventLog.some(
        (e) =>
          e.tone === 'discovery' &&
          e.text ===
            t('sim.progression.logEpiphany', {
              shaman: shaman.name,
              notion: NOTION_CATALOG.grub_farm.name,
              fact: FACT_CATALOG.grub_farm.name
            })
      )
    ).toBe(true);
  });

  it('decodes a found Draconic Tablet when no Ideas remain', () => {
    const start = startQuickStartDay1(createTitleGameState(4142), ['draconic_tablet']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);

    expect(startTabletDecoding(state, 'tablet_1').ok).toBe(true);
    expect(startTabletDecoding(state, 'tablet_2').ok).toBe(false);
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepSimulationMany(state, 900);

    expect(state.progression.tablets['tablet_1'].decodedProgress).toBe(100);
    expect(state.progression.facts).toContain('draconic_lore_1');
  });

  it('contextually sparks anti-soft-lock Notions when food is low', () => {
    const start = startQuickStartDay1(createTitleGameState(5151), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    delete cave.chambers['chamber_starter'].slots[0].stored.grubs;
    syncCaveStockpiles(cave, state.critters);

    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const hasGrubFarmNotion = () =>
      Object.values(state.critters).some((c) => c.notions.some((n) => n.defId === 'grub_farm'));
    for (let i = 0; i < 60 && !hasGrubFarmNotion(); i++) {
      // Simulate player dismissing non-urgent notions when starving so the 3-slot cap never blocks re-rolling
      if (shaman.notions.length >= 3) {
        shaman.notions = [];
      }
      stepNotionSparking(state);
    }
    expect(hasGrubFarmNotion()).toBe(true);
  });

  it('vents shallow Fire Pit smoke while deep Fire Pits trap smoke underground', () => {
    const build = (deep: boolean) => {
      const start = startQuickStartDay1(createTitleGameState(6161), []);
      if (!start.ok) throw new Error('start failed');
      const state = start.state;
      const cave = state.caves[state.activeCaveId];
      const a = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, [null]);
      const b = makeBuiltChamber(state, a.id, { x: 560, y: 335 }, [null]);
      const target = deep ? b : a;
      const slot = target.slots[0];
      slot.component = 'fire_pit';
      slot.lit = true;
      slot.fuelBuffer = 100;
      stepCaveEnvironment(cave);
      return { state, cave, a, b };
    };

    const shallow = build(false);
    const noFireVis = (() => {
      const s = startQuickStartDay1(createTitleGameState(6161), []);
      if (!s.ok) throw new Error('x');
      const c = s.state.caves[s.state.activeCaveId];
      stepCaveEnvironment(c);
      return c.metrics.visibility;
    })();
    for (let i = 0; i < 20; i++) stepCaveEnvironment(shallow.cave);
    expect(shallow.cave.metrics.visibility).toBeGreaterThan(noFireVis);
    expect(shallow.a.env.smoke).toBeLessThanOrEqual(12);

    const deep = build(true);
    for (let i = 0; i < 20; i++) stepCaveEnvironment(deep.cave);
    expect(deep.b.env.smoke).toBeGreaterThanOrEqual(75);
    expect(deep.cave.metrics.visibility).toBeLessThanOrEqual(shallow.cave.metrics.visibility);
    expect(getChamberSmokeWorkMultiplier(deep.b)).toBeLessThan(0.9);
    expect(getChamberSmokeWorkMultiplier(deep.b)).toBeGreaterThanOrEqual(0.65);
  });

  it('hatches different archetypes & scaleColors in warm vs cool Egg Nests and matures hatchlings using dietExposure', () => {
    const run = (warm: boolean) => {
      const start = startQuickStartDay1(createTitleGameState(7171), []);
      if (!start.ok) throw new Error('start failed');
      const state = start.state;
      const eggNest = makeBuiltChamber(
        state,
        'chamber_starter',
        { x: 455, y: 315 },
        warm ? ['egg_nest', 'fire_pit'] : ['egg_nest']
      );
      if (warm) {
        const horde = makeBuiltChamber(state, eggNest.id, { x: 560, y: 335 }, ['treasure_horde']);
        addItemCount(horde.slots[0].stored, 'gold', 4);
        addItemCount(horde.slots[0].stored, 'copper', 6);
        eggNest.slots[1].fuelBuffer = 5000;
        // Stock meat in starter stash so the warm hatchling eats meat during growth!
        addItemCount(state.caves[state.activeCaveId].chambers['chamber_starter'].slots[0].stored, 'meat', 8);
      }
      const egg = Object.values(state.eggs)[0];
      expect(moveEggToChamber(state, egg.id, eggNest.id).ok).toBe(true);
      expect(moveEggToChamber(state, egg.id, 'nonexistent').ok).toBe(false);
      stepCaveEnvironment(state.caves[state.activeCaveId]);
      const caregiver = Object.values(state.critters).find((c) => c.needs.health > 0)!;
      caregiver.location.chamberId = eggNest.id;
      caregiver.location.movingToChamberId = null;
      caregiver.activity = 'working';
      caregiver.assignment = { mode: 'chamber', targetId: eggNest.id, slotIndex: 0, pinned: true };
      for (let i = 0; i < 2450 && Object.keys(state.eggs).length > 0; i++) {
        stepEggIncubation(state);
      }
      expect(Object.keys(state.eggs).length).toBe(0);
      const hatchling = Object.values(state.critters).find((c) => c.role === 'hatchling');
      expect(hatchling).toBeDefined();
      return { state, archetype: hatchling!.archetype, scaleColor: hatchling!.scaleColor, id: hatchling!.id };
    };

    const warm = run(true);
    const cool = run(false);
    expect(warm.archetype).toBe('ember');
    expect(cool.archetype).toBe('shadow');
    expect(warm.scaleColor).not.toBe(cool.scaleColor);

    // Hatchling -> adult worker maturation (grows size and evaluates combined eggExposure + dietExposure)
    stepSimulationMany(warm.state, 650);
    const grown = warm.state.critters[warm.id];
    expect(grown.role).toBe('worker');
    expect(grown.growthProgress).toBe(100);
    expect(grown.archetype).toBe('ember');
    expect(grown.size).toBeGreaterThan(1.0);
  });
});

describe('Phase 2: 3-Mechanism Cognitive Progression, Flawed Sifting, Crafting, & Gear Visuals', () => {
  it('sparks Notions via Direct Observation (awareness) and Downtime Reflection (selfReflection)', () => {
    const start = startQuickStartDay1(createTitleGameState(9201), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const shaman = Object.values(state.critters)[0];
    shaman.traits.awareness = 10;
    shaman.traits.selfReflection = 10;
    shaman.notions = [];

    // 1. Direct Observation from witnessTag ('chamber_dug')
    let observed = false;
    for (let i = 0; i < 20 && !observed; i++) {
      observed = trySparkNotionFromObservation(state, shaman, 'chamber_dug');
    }
    expect(observed).toBe(true);
    expect(shaman.notions.some((n) => n.source === 'observation')).toBe(true);

    // 2. Downtime Reflection from unreflected witnessedEvent ('foraged_grubs')
    shaman.notions = shaman.notions.filter((n) => n.defId !== 'grub_farm');
    let reflectedSpark = false;
    for (let i = 0; i < 20 && !reflectedSpark; i++) {
      recordWitnessedEvent(
        state,
        shaman,
        'herbology',
        'foraged_grubs',
        'Pried plump grubs from a rotting oak.'
      );
      reflectedSpark = stepCritterReflection(state, shaman);
    }
    expect(reflectedSpark).toBe(true);
    expect(shaman.witnessedEvents[0].reflected).toBe(true);
    expect(
      shaman.notions.some((n) => n.defId === 'grub_farm' && n.source === 'reflection')
    ).toBe(true);
  });

  it('tempers Imagination with Rationality + Domain XP and sifts flawed Notions in the Shaman Workshop', () => {
    const start = startQuickStartDay1(createTitleGameState(9202), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters)[0];

    shaman.traits.imagination = 10;
    shaman.traits.rationality = 2;
    shaman.domainExperience.earth = 0;
    const lowGroundedFlawChance = computeFlawedImaginationChance(shaman, 'earth', cave);

    shaman.traits.rationality = 10;
    addDomainExperience(shaman, 'earth', 80);
    const highGroundedFlawChance = computeFlawedImaginationChance(shaman, 'earth', cave);

    expect(lowGroundedFlawChance).toBeGreaterThan(0.45);
    expect(highGroundedFlawChance).toBeLessThan(0.1);

    // Low-rationality novice eventually dreams up a flawed misconception once large_chambers is built
    state.progression.facts.push('large_chambers');
    cave.chambers['chamber_starter'].size = 'large';
    shaman.traits.rationality = 1;
    shaman.domainExperience.earth = 0;
    shaman.notions = [];
    let flawedId: string | null = null;
    for (let i = 0; i < 40 && !flawedId; i++) {
      const res = trySparkImaginedNotion(state, shaman, 'earth');
      if (res.sparked && res.isFlawed) {
        flawedId = res.defId;
      } else if (res.sparked) {
        shaman.notions = [];
      }
    }
    expect(flawedId).toBe('flawed_hollow_pillars');

    // Pondering the flawed Notion in the Shaman's Workshop sifts it out without adding bogus Facts
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    const factsBefore = [...state.progression.facts];
    const earthXpBefore = shaman.domainExperience.earth;

    const promoted = promoteNotionToIdea(state, shaman.id, flawedId!);
    expect(promoted.ok).toBe(true);
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepSimulationMany(state, 500);

    expect(state.progression.facts).toEqual(factsBefore);
    expect(state.progression.siftedNotionIds).toContain('flawed_hollow_pillars');
    expect(shaman.domainExperience.earth).toBeGreaterThan(earthXpBefore);
    expect(
      state.eventLog.some(
        (e) =>
          e.text ===
          t('sim.progression.logSifting', {
            shaman: shaman.name,
            notion: NOTION_CATALOG.flawed_hollow_pillars.name,
            refutation:
              NOTION_CATALOG.flawed_hollow_pillars.flawedRefutation ??
              t('sim.progression.siftingDefaultRefutation'),
            domain: 'earth'
          })
      )
    ).toBe(true);
    // Sifted misconception cannot be sparked again
    expect(sparkNotionIfMissing(state, 'flawed_hollow_pillars', shaman.id)).toBe(false);
  });

  it('transitions cave treasure discovery into a Notion and physically crafts gear at Workshop & Armory', () => {
    const start = startQuickStartDay1(createTitleGameState(9203), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const stash = cave.chambers['chamber_starter'].slots[0].stored;

    // Acquiring treasure during gameplay sparks the treasure_horde Notion rather than auto-unlocking the Fact
    addItemCount(stash, 'gold', 2);
    stepSimulationMany(state, 5);
    expect(state.progression.facts).not.toContain('treasure_horde');
    expect(
      Object.values(state.critters).some((c) => c.notions.some((n) => n.defId === 'treasure_horde'))
    ).toBe(true);

    // Build Workshop + Armory and stock raw crafting materials
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    const armory = makeBuiltChamber(state, ws.id, { x: 560, y: 335 }, ['armory']);
    addItemCount(stash, 'vines', 6);
    addItemCount(stash, 'wood', 6);
    addItemCount(stash, 'stone', 6);
    addItemCount(stash, 'grubs', 12);
    syncCaveStockpiles(cave, state.critters);

    // Cannot craft woven_sack until camp_craft Fact is discovered
    expect(queueSlotEquipmentCraft(state, ws.id, 0, 'woven_sack').ok).toBe(false);

    // Discover camp_craft & armory Facts, then physically haul & craft gear at both stations!
    state.progression.facts.push('camp_craft', 'armory');
    expect(queueSlotEquipmentCraft(state, ws.id, 0, 'woven_sack', 1).ok).toBe(true);
    expect(queueSlotEquipmentCraft(state, armory.id, 0, 'wooden_spear', 1).ok).toBe(true);

    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    assignCritterToTarget(state, worker.id, 'chamber', armory.id, 0);
    stepSimulationMany(state, 520);

    expect(getItemCount(cave.stockpiles, 'woven_sack')).toBe(1);
    expect(getItemCount(cave.stockpiles, 'wooden_spear')).toBe(1);
    expect(getItemCount(armory.slots[0].stored, 'wooden_spear')).toBe(1);
    expect(equipItemOnCritter(state, worker.id, 'woven_sack').ok).toBe(true);
    expect(equipItemOnCritter(state, worker.id, 'wooden_spear').ok).toBe(true);
  });

  it('expands Small chambers to 3-slot Large caverns, installs tunnel enhancements, and renders equipped gear overlays', () => {
    const start = startQuickStartDay1(createTitleGameState(9204), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters)[0];
    const stash = cave.chambers['chamber_starter'].slots[0].stored;
    addItemCount(stash, 'wood', 8);
    addItemCount(stash, 'vines', 4);
    addItemCount(stash, 'stone', 4);
    addItemCount(stash, 'clay', 4);
    addItemCount(stash, 'grubs', 10);
    syncCaveStockpiles(cave, state.critters);

    // Locked before Facts are unlocked
    expect(startExpandChamberToLarge(state, 'chamber_starter').ok).toBe(false);
    expect(installConnectionEnhancement(state, 'conn_entrance', 'disguised_entrance').ok).toBe(false);

    state.progression.facts.push('large_chambers', 'hide_the_door', 'ladders');
    const visBefore = cave.metrics.visibility;
    expect(installConnectionEnhancement(state, 'conn_entrance', 'disguised_entrance').ok).toBe(true);
    expect(installConnectionEnhancement(state, 'conn_entrance', 'ladder').ok).toBe(true);
    expect(cave.metrics.visibility).toBeLessThan(visBefore);

    expect(startExpandChamberToLarge(state, 'chamber_starter').ok).toBe(true);
    assignCritterToTarget(state, shaman.id, 'chamber', 'chamber_starter', null);
    stepSimulationMany(state, 550);
    expect(cave.chambers['chamber_starter'].size).toBe('large');
    expect(cave.chambers['chamber_starter'].slots.length).toBe(3);

    // Verify <canvas> equipment overlay drawer handles full head + body + 2-hand loadouts cleanly
    let strokeCalls = 0;
    const mockCtx = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      arc: () => {},
      ellipse: () => {},
      fill: () => {},
      stroke: () => {
        strokeCalls += 1;
      },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'round'
    } as unknown as CanvasRenderingContext2D;

    const drawn = drawEquippedGearOverlays(mockCtx, 100, 100, 10, 1, {
      head: 'totem_headdress',
      body: 'moss_cloak',
      mainHand: 'bone_staff',
      offHand: 'bark_buckler'
    });
    expect(drawn).toBe(4);
    expect(strokeCalls).toBeGreaterThanOrEqual(4);
  });
});

describe('Phase 2.5: 12-Domain Alignment, Sequential Hermaphroditism, Breeding, Genetics, & Shaman Succession', () => {
  it('enforces 12-domain (3x4) structure and guarantees Day 1 starter opposite-sex soft-lock protection', () => {
    expect(ALL_COGNITIVE_DOMAINS).toEqual([
      'earth',
      'water',
      'fire',
      'arcane',
      'wrassling',
      'smacking',
      'throwing',
      'sneaking',
      'herbology',
      'crafting',
      'nursing',
      'social'
    ]);

    const start = startQuickStartDay1(createTitleGameState(9501), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const firstEgg = Object.values(state.eggs)[0];

    expect(shaman.isFoundingShaman).toBe(true);
    expect(worker.sex).not.toBe(shaman.sex);
    expect(firstEgg.guaranteedSex).toBe(worker.sex);
    expect(firstEgg.evenIncubationTicks).toBe(0);
    expect(firstEgg.unevenIncubationTicks).toBe(0);
  });

  it('pauses sequential hermaphroditism while fertilized, supports starvation egg resorption, and shifts sex afterward', () => {
    const start = startQuickStartDay1(createTitleGameState(9502), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const [a, b] = Object.values(state.critters);
    const female = a.sex === 'female' ? a : b;
    const male = a.sex === 'male' ? a : b;

    const maleEnergyBefore = male.needs.energy;
    const femaleHungerBefore = female.needs.hunger;
    expect(fertilizeCritterPair(state, female, male)).toBe(true);
    expect(female.fertilized).toBe(true);
    expect(male.needs.energy).toBeLessThan(maleEnergyBefore);
    expect(female.needs.hunger).toBeLessThan(femaleHungerBefore);

    // Put female at 99.9% sex cycle progress: while fertilized, she MUST NOT flip sex!
    female.sexCycleProgress = 99.9;
    stepSimulationMany(state, 50);
    expect(female.sex).toBe('female');
    expect(female.fertilized).toBe(true);

    // Trigger starvation oosorption (resorption) during a cave famine when female hunger drops <= 8
    const cave = state.caves[state.activeCaveId];
    delete cave.chambers['chamber_starter'].slots[0].stored.grubs;
    female.carriedRations = [];
    female.needs.hunger = 5;
    stepSimulationMany(state, 2);
    expect(female.fertilized).toBe(false);
    expect(female.needs.hunger).toBeGreaterThan(30);
    expect(
      state.eventLog.some(
        (e) =>
          e.text ===
          t('sim.breeding.logResorbed', {
            name: female.name,
            restore: STARVATION_OOSORPTION_HUNGER_RESTORE
          })
      )
    ).toBe(true);

    // Once no longer fertilized, her 99.9% cycle immediately completes its shift to male!
    stepSimulationMany(state, 20);
    expect(female.sex).toBe('male');
  });

  it('physically hauls laid floor eggs into Auto-Gather Egg Nests and slowly incubates neglected floor eggs without cooling', () => {
    const start = startQuickStartDay1(createTitleGameState(9503), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const [a, b] = Object.values(state.critters);
    const female = a.sex === 'female' ? a : b;
    const male = a.sex === 'male' ? a : b;
    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'grubs', 30);

    // Build an Egg Nest chamber
    const nestChamber = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['egg_nest']);

    // Disable Auto-Gather first and verify floor egg does NOT cool away and advances slowly (0.25x)
    toggleEggNestAutoGather(state, nestChamber.id, 0);
    expect(fertilizeCritterPair(state, female, male)).toBe(true);
    const laidEgg = layFertilizedEggOnFloor(state, cave, female)!;
    expect(laidEgg).toBeTruthy();
    expect(laidEgg.nestedSlotIndex).toBeNull();
    expect(laidEgg.parentNames).toEqual([female.name, male.name]);

    // Remove starter egg so we focus purely on laidEgg
    for (const eid of Object.keys(state.eggs)) {
      if (eid !== laidEgg.id) delete state.eggs[eid];
    }
    stepSimulationMany(state, 400);
    expect(state.eggs[laidEgg.id]).toBeDefined();
    expect(laidEgg.unevenIncubationTicks).toBeGreaterThan(0);
    expect(laidEgg.evenIncubationTicks).toBe(0);
    expect(laidEgg.progress).toBeCloseTo((400 * 0.25 * 100) / 2400, 1);

    // Re-enable Auto-Gather: idle sweepers physically pick up and nestle a newly laid floor egg!
    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'grubs', 30);
    toggleEggNestAutoGather(state, nestChamber.id, 0);
    const secondEgg = createEggEntity(state, cave.id, 'chamber_starter');
    state.eggs[secondEgg.id] = secondEgg;
    stepSimulationMany(state, 140);
    expect(secondEgg.chamberId).toBe(nestChamber.id);
    expect(secondEgg.nestedSlotIndex).toBe(0);
    expect(secondEgg.progress).toBeGreaterThan(0);

    // Brood Discipline gates breeding toggles
    expect(toggleCaveBreeding(state).ok).toBe(false);
    state.progression.facts.push('brood_discipline');
    expect(toggleCaveBreeding(state).ok).toBe(true);
    expect(cave.breedingEnabled).toBe(false);
  });

  it('tracks per-slot even vs uneven incubation ticks, scales exposure at 0.25x, and applies non-heritable hatchling tiers', () => {
    const start = startQuickStartDay1(createTitleGameState(9510), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    for (const eid of Object.keys(state.eggs)) delete state.eggs[eid];

    // Large chamber with 2 built Egg Nest slots + warm lit Fire Pit (heat >= 30)
    const nursery = makeBuiltChamber(state, 'chamber_starter', { x: 460, y: 315 }, [
      'egg_nest',
      'egg_nest',
      'fire_pit'
    ]);
    nursery.slots[2].fuelBuffer = 5000;
    stepCaveEnvironment(cave);
    expect(nursery.env.heat).toBeGreaterThanOrEqual(30);

    const tendedEgg = createEggEntity(state, cave.id, nursery.id, {
      nestedSlotIndex: 0,
      inheritedTraits: { imagination: 5, awareness: 5, selfReflection: 5, rationality: 5, bravery: 5 }
    });
    const untendedNestEgg = createEggEntity(state, cave.id, nursery.id, {
      nestedSlotIndex: 1,
      inheritedTraits: { imagination: 5, awareness: 5, selfReflection: 5, rationality: 5, bravery: 5 }
    });
    const floorEgg = createEggEntity(state, cave.id, 'chamber_starter', {
      nestedSlotIndex: null,
      inheritedTraits: { imagination: 5, awareness: 5, selfReflection: 5, rationality: 5, bravery: 5 }
    });
    const mixedEgg = createEggEntity(state, cave.id, nursery.id, {
      nestedSlotIndex: 0,
      inheritedTraits: { imagination: 5, awareness: 5, selfReflection: 5, rationality: 5, bravery: 5 }
    });
    // Pre-seed mixed egg so 1200 even + 4800 uneven ticks -> progress-weighted ratio = 50% (Normal)
    mixedEgg.evenIncubationTicks = 1199;
    mixedEgg.unevenIncubationTicks = 4800;
    mixedEgg.progress = 99.99;

    state.eggs[tendedEgg.id] = tendedEgg;
    state.eggs[untendedNestEgg.id] = untendedNestEgg;
    state.eggs[floorEgg.id] = floorEgg;
    state.eggs[mixedEgg.id] = mixedEgg;

    // Assign caregiver strictly to slot 0
    const caregiver = Object.values(state.critters).find((c) => c.role === 'worker')!;
    caregiver.location.chamberId = nursery.id;
    caregiver.location.movingToChamberId = null;
    caregiver.activity = 'working';
    caregiver.assignment = { mode: 'chamber', targetId: nursery.id, slotIndex: 0, pinned: true };

    // 1 tick verifies per-slot scoping & 0.25x untended speed/exposure
    stepEggIncubation(state);
    expect(tendedEgg.evenIncubationTicks).toBe(1);
    expect(tendedEgg.unevenIncubationTicks).toBe(0);
    expect(tendedEgg.exposure.heatTicks).toBeCloseTo(1, 5);

    // Slot 1 must NOT receive tending from slot 0's caregiver!
    expect(untendedNestEgg.evenIncubationTicks).toBe(0);
    expect(untendedNestEgg.unevenIncubationTicks).toBe(1);
    expect(untendedNestEgg.exposure.heatTicks).toBeCloseTo(0.25, 5);

    // Floor egg advances at 0.25x with uneven ticks
    expect(floorEgg.evenIncubationTicks).toBe(0);
    expect(floorEgg.unevenIncubationTicks).toBe(1);
    expect(floorEgg.progress).toBeCloseTo(tendedEgg.progress * 0.25, 5);

    // Mixed egg hatched as Normal (50% progress-weighted evenness)
    const normalHatchling = Object.values(state.critters).find(
      (c) => c.role === 'hatchling' && c.incubationQuality === 'normal'
    )!;
    expect(normalHatchling).toBeDefined();
    expect(normalHatchling.incubationSizeOffset).toBe(0);
    expect(normalHatchling.size).toBe(0.55);
    expect(normalHatchling.incubationTraitDeltas).toBeUndefined();

    // Run until tendedEgg hatches (at 2400 ticks total)
    for (let i = 0; i < 2450 && state.eggs[tendedEgg.id]; i++) {
      stepEggIncubation(state);
    }
    expect(state.eggs[tendedEgg.id]).toBeUndefined();
    const robustHatchling = Object.values(state.critters).find(
      (c) => c.role === 'hatchling' && c.incubationQuality === 'robust'
    )!;
    expect(robustHatchling).toBeDefined();
    expect(robustHatchling.incubationSizeOffset).toBe(0.1);
    expect(robustHatchling.geneticSizeOffset).toBe(0);
    expect(robustHatchling.size).toBe(0.65);
    const robustDeltas = Object.entries(robustHatchling.incubationTraitDeltas ?? {});
    expect(robustDeltas.length).toBe(2);
    for (const [traitKey, delta] of robustDeltas) {
      expect(delta).toBe(1);
      // Heritable innate trait stays pure (5); effective trait applies +1 -> 6
      expect(robustHatchling.traits[traitKey as keyof typeof robustHatchling.traits]).toBe(5);
      expect(
        getEffectiveTrait(robustHatchling, traitKey as keyof typeof robustHatchling.traits, cave)
      ).toBe(6);
    }

    // Run until floorEgg hatches as Sickly/Runt (~9600 ticks total)
    for (let i = 0; i < 7500 && state.eggs[floorEgg.id]; i++) {
      stepEggIncubation(state);
    }
    expect(state.eggs[floorEgg.id]).toBeUndefined();
    const runtHatchling = Object.values(state.critters).find(
      (c) => c.role === 'hatchling' && c.incubationQuality === 'runt'
    )!;
    expect(runtHatchling).toBeDefined();
    expect(runtHatchling.incubationSizeOffset).toBe(-0.1);
    expect(runtHatchling.geneticSizeOffset).toBe(0);
    expect(runtHatchling.size).toBe(0.45);
    const runtDeltas = Object.entries(runtHatchling.incubationTraitDeltas ?? {});
    expect(runtDeltas.length).toBe(2);
    for (const [traitKey, delta] of runtDeltas) {
      expect(delta).toBe(-1);
      expect(runtHatchling.traits[traitKey as keyof typeof runtHatchling.traits]).toBe(5);
      expect(
        getEffectiveTrait(runtHatchling, traitKey as keyof typeof runtHatchling.traits, cave)
      ).toBe(4);
    }

    // Maturation retains permanent non-heritable incubationSizeOffset
    robustHatchling.growthProgress = 99.9;
    runtHatchling.growthProgress = 99.9;
    stepSimulationMany(state, 5);
    expect(robustHatchling.role).toBe('worker');
    expect(runtHatchling.role).toBe('worker');
    expect(robustHatchling.size).toBeGreaterThan(runtHatchling.size);
    expect(robustHatchling.geneticSizeOffset).toBe(0);
    expect(runtHatchling.geneticSizeOffset).toBe(0);
  });

  it('skips Stage-1 nest requirements on Lineage-Imprinted eggs while preserving Stage-2 diet evolution and inherited traits', () => {
    const start = startQuickStartDay1(createTitleGameState(9504), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const stash = cave.chambers['chamber_starter'].slots[0].stored;
    delete stash.grubs;
    addItemCount(stash, 'meat', 14);

    // Cold, dark Egg Nest (normally hatches 'shadow'), stocked with an Ember-Imprinted egg!
    const coldNest = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['egg_nest']);
    for (const eid of Object.keys(state.eggs)) delete state.eggs[eid];

    const imprintedEgg = createEggEntity(state, cave.id, coldNest.id, {
      nestedSlotIndex: 0,
      lineageImprint: { archetype: 'ember', scaleColor: '#ef7643' },
      inheritedTraits: {
        imagination: 9,
        awareness: 8,
        selfReflection: 8,
        rationality: 9,
        bravery: 7
      },
      parentNames: ['Cinder', 'Flint']
    });
    state.eggs[imprintedEgg.id] = imprintedEgg;

    const caregiver = Object.values(state.critters).find((c) => c.needs.health > 0)!;
    caregiver.location.chamberId = coldNest.id;
    caregiver.location.movingToChamberId = null;
    caregiver.activity = 'working';
    caregiver.assignment = { mode: 'chamber', targetId: coldNest.id, slotIndex: 0, pinned: true };
    stepCaveEnvironment(cave);
    for (let i = 0; i < 2450 && Object.keys(state.eggs).length > 0; i++) {
      stepEggIncubation(state);
    }
    const hatchling = Object.values(state.critters).find((c) => c.role === 'hatchling')!;
    expect(hatchling).toBeDefined();
    expect(hatchling.archetype).toBe('ember'); // Skipped heat threshold via Lineage Imprint!
    expect(hatchling.parentNames).toEqual(['Cinder', 'Flint']);
    expect(hatchling.traits.imagination).toBe(9);

    // Stage 2 maturation with meat diet promotes to ember_carnivore (size >= 1.12, +1 bravery)
    stepSimulationMany(state, 640);
    expect(hatchling.role).toBe('worker');
    expect(hatchling.archetype).toBe('ember');
    expect(hatchling.traits.bravery).toBe(8);
    expect(isMentallyGifted(hatchling).gifted).toBe(true);
  });

  it('supports Gifted Mind apprenticeship + Totem Regalia anointing, Full Mantle bonus, and 0-Shaman Self-Awakening', () => {
    const start = startQuickStartDay1(createTitleGameState(9505), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const stash = cave.chambers['chamber_starter'].slots[0].stored;
    addItemCount(stash, 'grubs', 40);
    addItemCount(stash, 'totem_headdress', 2);
    addItemCount(stash, 'bone_staff', 1);
    syncCaveStockpiles(cave, state.critters);

    // Full Mantle Set Bonus ("Voice of the Tribe"): wearing both Headdress + Staff grants +1 effective Rationality
    const baseRat = getEffectiveTrait(shaman, 'rationality', cave);
    expect(equipItemOnCritter(state, shaman.id, 'totem_headdress').ok).toBe(true);
    expect(equipItemOnCritter(state, shaman.id, 'bone_staff').ok).toBe(true);
    expect(hasFullShamanMantle(shaman)).toBe(true);
    expect(getEffectiveTrait(shaman, 'rationality', cave)).toBe(baseRat + 1);

    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);

    // Non-gifted worker rejected from Apprentice seat even after shaman_regalia is unlocked
    state.progression.facts.push('shaman_regalia');
    worker.traits = { imagination: 4, awareness: 4, selfReflection: 4, rationality: 4, bravery: 5 };
    expect(isMentallyGifted(worker).gifted).toBe(false);
    expect(assignCritterToTarget(state, worker.id, 'chamber', ws.id, 0).ok).toBe(false);

    // Broadly gifted worker qualifies, trains alongside Mentor Shaman, auto-equips regalia, and graduates to Shaman!
    worker.traits = { imagination: 7, awareness: 7, selfReflection: 6, rationality: 7, bravery: 5 };
    expect(isMentallyGifted(worker).gifted).toBe(true);
    expect(assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0).ok).toBe(true);
    expect(assignCritterToTarget(state, worker.id, 'chamber', ws.id, 0).ok).toBe(true);

    worker.apprenticeshipProgress = 96;
    stepSimulationMany(state, 140);
    expect(worker.role).toBe('shaman');
    expect(
      state.eventLog.some(
        (e) =>
          e.text ===
          t('sim.breeding.logAscension', {
            name: worker.name,
            reason: t('sim.breeding.ascendApprenticeship')
          })
      )
    ).toBe(true);

    // Emergency 0-Shaman Self-Awakening safety net
    const emergStart = startQuickStartDay1(createTitleGameState(9506), ['trapped_critter']);
    if (!emergStart.ok) return;
    const eState = emergStart.state;
    const eCave = eState.caves[eState.activeCaveId];
    addItemCount(eCave.chambers['chamber_starter'].slots[0].stored, 'grubs', 40);
    const eWs = makeBuiltChamber(eState, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    const eShaman = Object.values(eState.critters).find((c) => c.role === 'shaman')!;
    const eWorker = Object.values(eState.critters).find((c) => c.role === 'worker')!;
    delete eState.critters[eShaman.id]; // Founding Shaman perished!

    stepSimulationMany(eState, 5);
    expect(
      Object.values(eState.critters).some((c) => c.notions.some((n) => n.defId === 'shaman_regalia'))
    ).toBe(true);
    // Surviving worker (even non-gifted) can claim Workshop in 0-Shaman emergency and self-awaken
    expect(assignCritterToTarget(eState, eWorker.id, 'chamber', eWs.id, 0).ok).toBe(true);
    eWorker.apprenticeshipProgress = 98;
    stepSimulationMany(eState, 160);
    expect(eWorker.role).toBe('shaman');
  });

  it('polls the Colony Job Board autonomously using 6-duty preferences, triggers low-food Auto-Foraging, and ranks Shaman Contemplations', () => {
    const start = startQuickStartDay1(createTitleGameState(9601), [
      'grub_spores',
      'ember_jar',
      'trapped_critter'
    ]);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;

    // 1. Plan a new chamber WITHOUT manually assigning anyone: Free-Agent critters claim the dig automatically!
    addDomainExperience(worker, 'earth', 45);
    expect(toggleCritterJobDuty(state, 'nonexistent_id', 'dig')).toBe(false);
    expect(toggleCritterJobDuty(state, shaman.id, 'dig')).toBe(true);
    expect(shaman.jobDuties.dig).toBe(false);

    const dig = planFreeformChamberDig(state, 'chamber_starter', { x: 458, y: 325 }, 'small');
    expect(dig.ok).toBe(true);
    if (!dig.ok) return;

    expect(buildCaveJobBoard(state, cave).some((j) => j.kind === 'dig_chamber')).toBe(true);
    stepJobBoardAssignments(state);
    // Worker has dig ON (and high earth skill); Shaman has dig OFF -> Worker claims dig unpinned!
    expect(worker.assignment.mode).toBe('chamber');
    expect(worker.assignment.targetId).toBe(dig.chamberId);
    expect(worker.assignment.pinned).toBe(false);
    expect(shaman.assignment.targetId).not.toBe(dig.chamberId);

    // Let worker finish excavating, then queue a Grub Farm without manual assignment -> auto-built & auto-farmed!
    stepSimulationMany(state, 240);
    expect(cave.chambers[dig.chamberId].excavated).toBe(true);
    expect(queueSlotComponentBuild(state, dig.chamberId, 0, 'grub_farm').ok).toBe(true);
    stepSimulationMany(state, 420);
    expect(cave.chambers[dig.chamberId].slots[0].component).toBe('grub_farm');

    // 2. Shaman Contemplation Candidates & Selection
    const ws = makeBuiltChamber(state, dig.chamberId, { x: 560, y: 335 }, ['shaman_workshop']);
    sparkNotionIfMissing(state, 'camp_craft', shaman.id);
    sparkNotionIfMissing(state, 'egg_nest', shaman.id);
    const prompt = getShamanContemplationCandidates(state, 3);
    expect(prompt).not.toBeNull();
    expect(prompt!.candidates.length).toBeGreaterThanOrEqual(2);
    expect(prompt!.candidates.length).toBeLessThanOrEqual(3);

    const chosenNotionId = prompt!.candidates[0].notionInstanceId;
    expect(selectShamanContemplationNotion(state, chosenNotionId).ok).toBe(true);
    expect(Object.keys(state.progression.activeIdeas).length).toBe(1);
    expect(shaman.assignment.targetId).toBe(ws.id);
    // Contemplation badge disappears while an Idea is actively queued
    expect(getShamanContemplationCandidates(state, 3)).toBeNull();

    // 3. Low-Food Reserve Auto-Foraging
    delete cave.chambers['chamber_starter'].slots[0].stored.grubs;
    for (const ch of Object.values(cave.chambers)) {
      delete ch.floorPile.grubs;
      for (const s of ch.slots) delete s.stored.grubs;
    }
    worker.carriedRations = [];
    shaman.carriedRations = [];
    assignCritterToTarget(state, worker.id, 'idle');
    syncCaveStockpiles(cave, state.critters);

    const reserve = calculateCaveFoodReserve(state, cave);
    expect(reserve.remainingDays).toBe(0);
    setCaveAutoForageThreshold(state, 1.5);
    stepJobBoardAssignments(state);

    expect(worker.assignment.mode).toBe('mission');
    expect(Object.keys(state.missions).length).toBe(1);
  });

  it('starts Day 1 paused with the Arrival tutorial modal, advances through wood-foraging/building milestones, and auto-disables on Gen 2+', () => {
    // 1. Standard Day 1 without Ember Jar (0 starting wood)
    const start = startQuickStartDay1(createTitleGameState(9701), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    expect(state.speed).toBe(0);
    expect(state.tutorial?.enabled).toBe(true);
    expect(state.tutorial?.activePrompt?.milestoneId).toBe('arrival_dig');

    // Dismiss Step 1 and finish excavating first new chamber -> prompts foraging for wood (Step 2)!
    dismissActiveTutorialPrompt(state);
    const ch2 = makeBuiltChamber(state, 'chamber_starter', { x: 458, y: 325 }, [null]);
    stepTutorialMilestones(state);
    expect(state.tutorial?.activePrompt?.milestoneId).toBe('first_chamber_forage_wood');

    // Gather 2 wood -> advances to Step 3 (construct first room)
    dismissActiveTutorialPrompt(state);
    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'wood', 2);
    syncCaveStockpiles(cave, state.critters);
    stepTutorialMilestones(state);
    expect(state.tutorial?.activePrompt?.milestoneId).toBe('wood_gathered_build_room');

    // Build Shaman's Workshop -> Step 4; Build Egg Nest -> Step 5
    dismissActiveTutorialPrompt(state);
    ch2.slots[0].component = 'shaman_workshop';
    stepTutorialMilestones(state);
    expect(state.tutorial?.activePrompt?.milestoneId).toBe('workshop_built_ponder');

    dismissActiveTutorialPrompt(state);
    const ch3 = makeBuiltChamber(state, ch2.id, { x: 560, y: 335 }, ['egg_nest']);
    expect(ch3.excavated).toBe(true);
    stepTutorialMilestones(state);
    expect(state.tutorial?.activePrompt?.milestoneId).toBe('egg_nest_built_incubate');

    // Skip Tutorial Tips mutes active & future prompts
    setTutorialEnabled(state, false);
    expect(state.tutorial?.enabled).toBe(false);
    expect(state.tutorial?.activePrompt).toBeNull();

    // 2. Ember Jar loadout (+4 starting wood) auto-skips Step 2 straight to Step 3!
    const emberStart = startQuickStartDay1(createTitleGameState(9702), ['ember_jar']);
    expect(emberStart.ok).toBe(true);
    if (!emberStart.ok) return;
    dismissActiveTutorialPrompt(emberStart.state);
    makeBuiltChamber(emberStart.state, 'chamber_starter', { x: 458, y: 325 }, [null]);
    stepTutorialMilestones(emberStart.state);
    expect(emberStart.state.tutorial?.activePrompt?.milestoneId).toBe('wood_gathered_build_room');

    // 3. Generation 2+ ("...or is it?") auto-defaults tutorial tips OFF while starting paused
    const gen2Title = createTitleGameState(9703);
    gen2Title.lineage.generation = 2;
    const gen2Start = startQuickStartDay1(gen2Title, []);
    expect(gen2Start.ok).toBe(true);
    if (gen2Start.ok) {
      expect(gen2Start.state.speed).toBe(0);
      expect(gen2Start.state.tutorial?.enabled).toBe(false);
      expect(gen2Start.state.tutorial?.activePrompt).toBeNull();
    }
  });
});

describe('Returning Forager Cargo Preservation & Unbuildable Site Release', () => {
  it('preserves carried cargo on an excavated chamber floorPile when assignCritterToTarget is called at SURFACE', () => {
    const start = startQuickStartDay1(createTitleGameState(9801), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;

    worker.location.chamberId = 'SURFACE';
    addItemCount(worker.cargo, 'wood', 3);
    addItemCount(worker.cargo, 'stone', 2);

    const floorWoodBefore = getItemCount(cave.chambers['chamber_starter'].floorPile, 'wood');
    const floorStoneBefore = getItemCount(cave.chambers['chamber_starter'].floorPile, 'stone');

    const res = assignCritterToTarget(state, worker.id, 'chamber', 'chamber_starter', null);
    expect(res.ok).toBe(true);
    expect(getItemCount(worker.cargo, 'wood')).toBe(0);
    expect(getItemCount(worker.cargo, 'stone')).toBe(0);

    const totalExcavatedFloorWood = Object.values(cave.chambers)
      .filter((c) => c.excavated)
      .reduce((sum, c) => sum + getItemCount(c.floorPile, 'wood'), 0);
    const totalExcavatedFloorStone = Object.values(cave.chambers)
      .filter((c) => c.excavated)
      .reduce((sum, c) => sum + getItemCount(c.floorPile, 'stone'), 0);

    expect(totalExcavatedFloorWood).toBe(floorWoodBefore + 3);
    expect(totalExcavatedFloorStone).toBe(floorStoneBefore + 2);
  });

  it('does not assign a critter holding non-empty cargo to a chamber job during stepJobBoardAssignments', () => {
    const start = startQuickStartDay1(createTitleGameState(9802), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;

    // Disable digging on shaman so only worker is eligible to claim the dig job
    toggleCritterJobDuty(state, shaman.id, 'dig');

    const dig = planFreeformChamberDig(state, 'chamber_starter', { x: 458, y: 325 }, 'small');
    expect(dig.ok).toBe(true);
    if (!dig.ok) return;
    expect(buildCaveJobBoard(state, cave).some((j) => j.kind === 'dig_chamber')).toBe(true);

    worker.location.chamberId = 'SURFACE';
    worker.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
    addItemCount(worker.cargo, 'wood', 4);

    stepJobBoardAssignments(state);

    expect(worker.assignment.mode).toBe('idle');
    expect(worker.assignment.targetId).toBeNull();
    expect(getItemCount(worker.cargo, 'wood')).toBe(4);
  });

  it('releases unpinned workers to idle when a buildingComponent lacks required materials in deliveredMaterials + stockpiles', () => {
    const start = startQuickStartDay1(createTitleGameState(9803), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const buildChamber = makeBuiltChamber(state, 'chamber_starter', { x: 458, y: 325 }, [null]);
    const slot = buildChamber.slots[0];

    // Queue a Sleeping Den build, then remove all wood/vines so materials are missing
    const stash = cave.chambers['chamber_starter'].slots[0].stored;
    addItemCount(stash, 'wood', 6);
    addItemCount(stash, 'vines', 6);
    syncCaveStockpiles(cave, state.critters);

    expect(queueSlotComponentBuild(state, buildChamber.id, 0, 'den').ok).toBe(true);
    expect(
      assignCritterToTarget(state, worker.id, 'chamber', buildChamber.id, 0, { pinned: false }).ok
    ).toBe(true);

    // Strip all construction materials from storage & floor piles (leaving deliveredMaterials empty)
    for (const ch of Object.values(cave.chambers)) {
      delete ch.floorPile.wood;
      delete ch.floorPile.vines;
      delete ch.floorPile.stone;
      delete ch.floorPile.clay;
      for (const s of ch.slots) {
        delete s.stored.wood;
        delete s.stored.vines;
        delete s.stored.stone;
        delete s.stored.clay;
      }
    }
    slot.deliveredMaterials = {};
    syncCaveStockpiles(cave, state.critters);

    stepJobBoardAssignments(state);

    expect(worker.assignment.mode).toBe('idle');
    expect(worker.assignment.targetId).toBeNull();
    expect(worker.assignment.slotIndex).toBeNull();
  });

  it('prevents double-booking unreserved materials across queued builds, equipment crafts, and tunnel enhancements', () => {
    const start = startQuickStartDay1(createTitleGameState(9804), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    state.progression.facts.push('fire_pit', 'grub_farm', 'ladders');

    const chA = makeBuiltChamber(state, 'chamber_starter', { x: 409, y: 223 }, [null]);
    const chB = makeBuiltChamber(state, 'chamber_starter', { x: 458, y: 325 }, [null]);
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 388, y: 427 }, ['shaman_workshop']);

    // Stock plenty of stone/clay/vines, and exactly 3 wood (matching the Fire Pit + Grub Farm bug)
    const stash = cave.chambers['chamber_starter'].slots[0].stored;
    addItemCount(stash, 'stone', 12);
    addItemCount(stash, 'clay', 8);
    addItemCount(stash, 'vines', 4);
    addItemCount(stash, 'wood', 3);
    syncCaveStockpiles(cave, state.critters);

    // 1. Queueing Fire Pit (costs 2 wood) succeeds, leaving 1 unreserved wood
    expect(queueSlotComponentBuild(state, chA.id, 0, 'fire_pit').ok).toBe(true);

    // 2. Queueing Grub Farm (costs 2 wood) immediately rejects instead of stranding at 1/2 wood
    const secondBuild = queueSlotComponentBuild(state, chB.id, 0, 'grub_farm');
    expect(secondBuild.ok).toBe(false);
    if (!secondBuild.ok) {
      expect(secondBuild.error).toBe(
        t('sim.logistics.errorNeedMatReservedFull', {
          req: 2,
          item: getItemDef('wood')!.name,
          have: 1,
          total: 3,
          reserved: 2
        })
      );
    }
    expect(chB.slots[0].buildingComponent).toBeNull();

    // 3. Queueing a Grub-Prod Stick craft (costs 2 wood) or Rope Ladder enhancement (costs 3 wood) also rejects
    expect(queueSlotEquipmentCraft(state, ws.id, 0, 'grub_farming_stick', 1).ok).toBe(false);
    expect(installConnectionEnhancement(state, 'conn_entrance', 'ladder').ok).toBe(false);

    // 4. Adding +1 more wood (4 total: 2 reserved for Fire Pit, 2 unreserved) allows queueing either craft or second build
    addItemCount(stash, 'wood', 1);
    syncCaveStockpiles(cave, state.critters);
    expect(queueSlotEquipmentCraft(state, ws.id, 0, 'grub_farming_stick', 1).ok).toBe(true);

    // Now 2 wood reserved by Fire Pit + 2 wood reserved by Grub-Prod Stick = 4 committed -> Grub Farm still rejected!
    const thirdAttempt = queueSlotComponentBuild(state, chB.id, 0, 'grub_farm');
    expect(thirdAttempt.ok).toBe(false);
  });
});

describe('Per-Critter Notion Inventories & Workshop Transfer System', () => {
  it('enforces the 3-notion cap across observation, reflection (preserving unreflected memory), and imagination', () => {
    const start = startQuickStartDay1(createTitleGameState(9801), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    worker.traits.awareness = 10;
    worker.traits.selfReflection = 10;
    worker.traits.imagination = 10;
    worker.notions = [];

    expect(sparkNotionForCritter(state, worker, 'grub_farm', 'observation')).toBe(true);
    expect(sparkNotionForCritter(state, worker, 'fire_pit', 'observation')).toBe(true);
    expect(sparkNotionForCritter(state, worker, 'egg_nest', 'observation')).toBe(true);
    expect(worker.notions.length).toBe(3);
    expect(state.progression.notions.length).toBe(0);

    // 4th notion rejected directly
    expect(sparkNotionForCritter(state, worker, 'camp_craft', 'observation')).toBe(false);
    // Observation short-circuits
    expect(trySparkNotionFromObservation(state, worker, 'chamber_dug')).toBe(false);
    // Reflection short-circuits BEFORE flipping unreflected.reflected = true
    recordWitnessedEvent(
      state,
      worker,
      'herbology',
      'foraged_grubs',
      'Observed plump grubs beneath damp bark.'
    );
    expect(stepCritterReflection(state, worker)).toBe(false);
    expect(worker.witnessedEvents[0].reflected).toBe(false);
    // Imagination short-circuits
    expect(trySparkImaginedNotion(state, worker, 'earth')).toEqual({
      sparked: false,
      defId: null,
      isFlawed: false
    });
    expect(worker.notions.length).toBe(3);
  });

  it('reserves a Shaman slot immediately when Submitter A claims convey_notion so Submitter B cannot also claim it', () => {
    const start = startQuickStartDay1(createTitleGameState(9802), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const submitterA = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const submitterB: typeof submitterA = {
      ...JSON.parse(JSON.stringify(submitterA)),
      id: 'critter_sub_b',
      name: 'BrambleB'
    };
    state.critters[submitterB.id] = submitterB;

    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'grubs', 30);
    syncCaveStockpiles(cave, state.critters);

    // Fill Shaman to 2/3 notions -> exactly 1 open slot out of 3
    // (Day 1 starts with hide_the_door; foraging is already a baseline fact)
    expect(shaman.notions.length).toBe(1);
    expect(sparkNotionForCritter(state, shaman, 'tall_folk_noise', 'observation')).toBe(true);
    expect(shaman.notions.length).toBe(2);
    shaman.needs.hunger = 90;
    shaman.needs.energy = 90;
    submitterA.needs.hunger = 90;
    submitterA.needs.energy = 90;
    submitterB.needs.hunger = 90;
    submitterB.needs.energy = 90;
    submitterA.notions = [];
    submitterB.notions = [];
    // Give both workers conveyable notions while disabling study_heal duty to verify it is not gated
    submitterA.jobDuties.study_heal = false;
    submitterB.jobDuties.study_heal = false;
    expect(sparkNotionForCritter(state, submitterA, 'grub_farm', 'observation')).toBe(true);
    expect(sparkNotionForCritter(state, submitterB, 'fire_pit', 'observation')).toBe(true);

    // Shaman pinned at ws so convey_notion is the only open job
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);

    const beforeJobs = buildCaveJobBoard(state, cave).filter((j) => j.kind === 'convey_notion');
    expect(beforeJobs.length).toBe(1);
    expect(beforeJobs[0].openSeats).toBe(1);

    stepJobBoardAssignments(state);

    expect(cave.notionTransfers?.length).toBe(1);
    const afterJobs = buildCaveJobBoard(state, cave).filter((j) => j.kind === 'convey_notion');
    expect(afterJobs.length).toBe(0);
    const claimingWorkers = [submitterA, submitterB].filter(
      (c) => c.assignment.mode === 'chamber' && c.assignment.targetId === ws.id
    );
    expect(claimingWorkers.length).toBe(1);
    expect(cave.notionTransfers![0].submitterId).toBe(claimingWorkers[0].id);
  });

  it('respects Shaman pondering/sleeping priority before completing the 20-tick workshop rendezvous', () => {
    const start = startQuickStartDay1(createTitleGameState(9803), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const submitter = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);

    shaman.notions = [];
    submitter.notions = [];
    expect(sparkNotionForCritter(state, shaman, 'egg_nest', 'observation')).toBe(true);
    expect(sparkNotionForCritter(state, submitter, 'grub_farm', 'observation')).toBe(true);
    const conveyedInstanceId = submitter.notions[0].id;

    // Queue an active Idea for the Shaman so Shaman is busy pondering
    const promoted = promoteNotionToIdea(state, shaman.id, 'egg_nest');
    expect(promoted.ok).toBe(true);
    const ideaId = promoted.ok ? promoted.ideaId : '';
    state.progression.activeIdeas[ideaId].progress =
      state.progression.activeIdeas[ideaId].requiredProgress - 15;

    // Also make Shaman drowsy first to verify sleep finishes before receiving_notion
    shaman.needs.energy = 10;
    shaman.needs.hunger = 90;
    submitter.needs.energy = 95;
    submitter.needs.hunger = 95;
    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'grubs', 30);
    syncCaveStockpiles(cave, state.critters);

    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepJobBoardAssignments(state);
    expect(cave.notionTransfers?.length).toBe(1);

    // While Shaman is sleeping, transfer must NOT progress even after submitter arrives
    stepSimulationMany(state, 40);
    expect(shaman.activity === 'sleeping_bed' || shaman.activity === 'sleeping_floor').toBe(true);
    expect(cave.notionTransfers?.length).toBe(1);
    expect(cave.notionTransfers![0].progressTicks).toBe(0);

    // Wake Shaman right into the workshop with the Idea still nearly done -> pondering finishes before receiving
    shaman.needs.energy = 98;
    shaman.activity = 'idle';
    shaman.location.chamberId = ws.id;
    shaman.location.movingToChamberId = null;
    shaman.location.pathQueue = [];
    submitter.location.chamberId = ws.id;
    submitter.location.movingToChamberId = null;
    submitter.location.pathQueue = [];

    stepSimulationMany(state, 5);
    expect(Object.keys(state.progression.activeIdeas).length).toBe(1);
    expect(shaman.activity).toBe('working');
    expect(cave.notionTransfers?.length).toBe(1);
    expect(cave.notionTransfers![0].progressTicks).toBe(0);

    // Step until pondering completes and the 20-tick rendezvous transfers the notion
    stepSimulationMany(state, 60);
    expect(state.progression.facts).toContain('egg_nest');
    expect(cave.notionTransfers?.length).toBe(0);
    expect(submitter.notions.length).toBe(0);
    expect(shaman.notions.some((n) => n.id === conveyedInstanceId && n.defId === 'grub_farm')).toBe(
      true
    );
    expect(submitter.assignment.mode).toBe('idle');
    expect(
      state.eventLog.some(
        (e) =>
          e.text ===
          t('sim.needs.logConveyed', {
            submitter: submitter.name,
            notion: NOTION_CATALOG.grub_farm.name,
            shaman: shaman.name,
            chamber: ws.name
          })
      )
    ).toBe(true);
  });

  it('suspends a submitter transfer on sleep/eat so another critter can take the slot, then re-claims afterward', () => {
    const start = startQuickStartDay1(createTitleGameState(9804), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const subA = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const subB: typeof subA = {
      ...JSON.parse(JSON.stringify(subA)),
      id: 'critter_sub_b',
      name: 'MossB'
    };
    state.critters[subB.id] = subB;

    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'grubs', 30);
    syncCaveStockpiles(cave, state.critters);

    // Fill Shaman to 2/3 notions -> 1 open slot
    expect(shaman.notions.length).toBe(1);
    expect(sparkNotionForCritter(state, shaman, 'tall_folk_noise', 'observation')).toBe(true);
    expect(shaman.notions.length).toBe(2);
    shaman.needs.hunger = 95;
    shaman.needs.energy = 95;
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);

    subA.notions = [];
    subB.notions = [];
    expect(sparkNotionForCritter(state, subA, 'grub_farm', 'observation')).toBe(true);
    expect(sparkNotionForCritter(state, subB, 'fire_pit', 'observation')).toBe(true);

    // Submitter A claims the single open slot first (Sub B lacks energy momentarily)
    subA.needs.energy = 90;
    subA.needs.hunger = 90;
    subB.needs.energy = 20;
    subB.needs.hunger = 90;
    stepJobBoardAssignments(state);
    expect(cave.notionTransfers?.length).toBe(1);
    expect(cave.notionTransfers![0].submitterId).toBe(subA.id);

    // Submitter A gets tired -> releases transfer & sleeps; Submitter A keeps its notion!
    subA.needs.energy = 10;
    stepSimulationMany(state, 1);
    expect(cave.notionTransfers?.length).toBe(0);
    expect(subA.assignment.mode).toBe('idle');
    expect(subA.notions.some((n) => n.defId === 'grub_farm')).toBe(true);

    // Now Submitter B wakes with full energy and can claim the freed slot!
    subB.needs.energy = 95;
    subB.activity = 'idle';
    subB.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
    stepJobBoardAssignments(state);
    expect(cave.notionTransfers?.length).toBe(1);
    expect(cave.notionTransfers![0].submitterId).toBe(subB.id);

    // Release B manually (simulating a free slot remaining open), recover A, and confirm A re-claims!
    subB.needs.hunger = 10;
    subB.carriedRations = [];
    stepSimulationMany(state, 1);
    expect(cave.notionTransfers?.length).toBe(0);
    expect(subB.notions.some((n) => n.defId === 'fire_pit')).toBe(true);

    subA.needs.energy = 95;
    subA.needs.hunger = 95;
    subA.activity = 'idle';
    subB.needs.energy = 20;
    stepJobBoardAssignments(state);
    expect(cave.notionTransfers?.length).toBe(1);
    expect(cave.notionTransfers![0].submitterId).toBe(subA.id);
  });

  it('wipes a completed valid Fact or sifted flawed misconception from all critters and cancels in-flight transfers', () => {
    const start = startQuickStartDay1(createTitleGameState(9805), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);

    shaman.notions = [];
    worker.notions = [];
    shaman.needs.hunger = 95;
    shaman.needs.energy = 95;
    worker.needs.hunger = 95;
    worker.needs.energy = 95;

    // 1. Valid Fact completion wipes grub_farm from worker & cancels in-flight transfer
    expect(sparkNotionForCritter(state, shaman, 'grub_farm', 'observation')).toBe(true);
    expect(sparkNotionForCritter(state, worker, 'grub_farm', 'observation')).toBe(true);
    const workerNotionId = worker.notions[0].id;
    cave.notionTransfers = [
      {
        id: 'transfer_valid_1',
        workshopChamberId: ws.id,
        workshopSlotIndex: 0,
        shamanId: shaman.id,
        submitterId: worker.id,
        notionInstanceId: workerNotionId,
        defId: 'grub_farm',
        progressTicks: 5
      }
    ];
    worker.activity = 'conveying_notion';
    worker.assignment = { mode: 'chamber', targetId: ws.id, slotIndex: 0, pinned: false };

    const validIdea = promoteNotionToIdea(state, shaman.id, 'grub_farm');
    expect(validIdea.ok).toBe(true);
    if (!validIdea.ok) return;
    state.progression.activeIdeas[validIdea.ideaId].progress =
      state.progression.activeIdeas[validIdea.ideaId].requiredProgress - 1;
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    shaman.location.chamberId = ws.id;
    shaman.location.movingToChamberId = null;

    stepSimulationMany(state, 5);
    expect(state.progression.facts).toContain('grub_farm');
    expect(worker.notions.some((n) => n.defId === 'grub_farm')).toBe(false);
    expect(shaman.notions.some((n) => n.defId === 'grub_farm')).toBe(false);
    expect(cave.notionTransfers.length).toBe(0);
    expect(worker.activity).toBe('idle');
    expect(worker.assignment.mode).toBe('idle');

    // 2. Flawed misconception sifting wipes flawed_hollow_pillars from worker & cancels in-flight transfer
    expect(sparkNotionForCritter(state, shaman, 'flawed_hollow_pillars', 'imagination')).toBe(true);
    expect(sparkNotionForCritter(state, worker, 'flawed_hollow_pillars', 'imagination')).toBe(true);
    const flawedWorkerId = worker.notions[0].id;
    cave.notionTransfers = [
      {
        id: 'transfer_flawed_1',
        workshopChamberId: ws.id,
        workshopSlotIndex: 0,
        shamanId: shaman.id,
        submitterId: worker.id,
        notionInstanceId: flawedWorkerId,
        defId: 'flawed_hollow_pillars',
        progressTicks: 5
      }
    ];
    worker.activity = 'conveying_notion';
    worker.assignment = { mode: 'chamber', targetId: ws.id, slotIndex: 0, pinned: false };

    const flawedIdea = promoteNotionToIdea(state, shaman.id, 'flawed_hollow_pillars');
    expect(flawedIdea.ok).toBe(true);
    if (!flawedIdea.ok) return;
    state.progression.activeIdeas[flawedIdea.ideaId].progress =
      state.progression.activeIdeas[flawedIdea.ideaId].requiredProgress - 1;

    stepSimulationMany(state, 5);
    expect(state.progression.siftedNotionIds).toContain('flawed_hollow_pillars');
    expect(worker.notions.some((n) => n.defId === 'flawed_hollow_pillars')).toBe(false);
    expect(shaman.notions.some((n) => n.defId === 'flawed_hollow_pillars')).toBe(false);
    expect(cave.notionTransfers.length).toBe(0);
    expect(worker.activity).toBe('idle');
    expect(worker.assignment.mode).toBe('idle');

    cleanupStaleNotionTransfers(state, cave);
  });

  it('dismissShamanNotion frees a slot and immediately re-exposes convey_notion on the job board', () => {
    const start = startQuickStartDay1(createTitleGameState(9806), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    void ws;

    // Fill Shaman to 3/3 notions (Day 1 starts with 1/3: hide_the_door)
    expect(sparkNotionForCritter(state, shaman, 'grub_farm', 'observation')).toBe(true);
    expect(sparkNotionForCritter(state, shaman, 'egg_nest', 'observation')).toBe(true);
    expect(shaman.notions.length).toBe(3);

    expect(buildCaveJobBoard(state, cave).filter((j) => j.kind === 'convey_notion').length).toBe(0);
    expect(getShamanContemplationCandidates(state, 3)?.candidates.length).toBe(3);

    const targetId = shaman.notions[0].id;
    const targetNotionName = NOTION_CATALOG[shaman.notions[0].defId].name;
    const dismissed = dismissShamanNotion(state, shaman.id, targetId);
    expect(dismissed.ok).toBe(true);
    expect(shaman.notions.length).toBe(2);
    expect(
      state.eventLog.some(
        (e) =>
          e.text ===
          t('sim.progression.logDismissed', {
            shaman: shaman.name,
            notion: targetNotionName
          })
      )
    ).toBe(true);

    const conveyJobs = buildCaveJobBoard(state, cave).filter((j) => j.kind === 'convey_notion');
    expect(conveyJobs.length).toBe(1);
    expect(conveyJobs[0].openSeats).toBe(1);

    // Dismiss remaining notions -> Contemplation badge/prompt hides cleanly
    dismissShamanNotion(state, shaman.id, shaman.notions[0].id);
    dismissShamanNotion(state, shaman.id, shaman.notions[0].id);
    expect(shaman.notions.length).toBe(0);
    expect(getShamanContemplationCandidates(state, 3)).toBeNull();
  });

  it('hard-gates brood, clayworks, fire smoke, hollow pillars, and biggest hat notions on required facts and built structures', () => {
    const start = startQuickStartDay1(createTitleGameState(9807), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;

    // Initially none of the gated notions can spark — egg_nest itself remains available
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.egg_nest, cave)).toBe(true);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.brood_discipline, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.shell_heraldry, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_painted_shells, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_croak_serenade, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.clayworks, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_smoke_blanket, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_hollow_pillars, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_biggest_hat, cave)).toBe(false);

    // Observation cannot spark gated brood or clayworks notions before prerequisites are met
    // (even though egg_nest / hide_the_door remain eligible for egg_laid / built_fire_pit)
    shaman.notions = [];
    shaman.traits.awareness = 10;
    shaman.traits.imagination = 10;
    shaman.traits.rationality = 1;
    const gatedIds = new Set([
      'brood_discipline',
      'shell_heraldry',
      'flawed_painted_shells',
      'flawed_croak_serenade',
      'clayworks',
      'flawed_smoke_blanket',
      'flawed_hollow_pillars',
      'flawed_biggest_hat'
    ]);
    for (let i = 0; i < 20; i++) {
      trySparkNotionFromObservation(state, shaman, 'egg_laid');
      trySparkNotionFromObservation(state, shaman, 'built_fire_pit');
      trySparkImaginedNotion(state, shaman);
      expect(shaman.notions.some((n) => gatedIds.has(n.defId))).toBe(false);
      shaman.notions = [];
    }

    // Fact alone is NOT enough for room-gated notions
    state.progression.facts.push('egg_nest', 'fire_pit', 'large_chambers', 'shaman_regalia');
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.brood_discipline, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.clayworks, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_hollow_pillars, cave)).toBe(false);
    // shaman_regalia Fact IS enough for flawed_biggest_hat
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_biggest_hat, cave)).toBe(true);

    // Under-construction slots still do NOT satisfy requiredBuiltComponents
    const room = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, [null, null]);
    room.size = 'large';
    room.excavated = true;
    room.slots[0].buildingComponent = 'egg_nest';
    room.slots[1].buildingComponent = 'fire_pit';
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.brood_discipline, cave)).toBe(false);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.clayworks, cave)).toBe(false);
    // Excavated large chamber satisfies flawed_hollow_pillars
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_hollow_pillars, cave)).toBe(true);

    // Finishing the rooms (even unlit fire_pit) unlocks the gated notions
    room.slots[0].buildingComponent = null;
    room.slots[0].component = 'egg_nest';
    room.slots[1].buildingComponent = null;
    room.slots[1].component = 'fire_pit';
    room.slots[1].lit = false;
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.brood_discipline, cave)).toBe(true);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.shell_heraldry, cave)).toBe(true);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_painted_shells, cave)).toBe(true);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_croak_serenade, cave)).toBe(true);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.clayworks, cave)).toBe(true);
    expect(isNotionAvailableToSpark(state, NOTION_CATALOG.flawed_smoke_blanket, cave)).toBe(true);

    // Direct sparkNotionForCritter remains usable for tests and God Mode
    expect(sparkNotionForCritter(state, shaman, 'clayworks', 'observation')).toBe(true);
  });
});

describe('Ration Fetching & Tunnel Movement', () => {
  it('stops cleanly at intermediate nodes instead of ping-ponging mid-tunnel while fetching rations', () => {
    const start = startQuickStartDay1(createTitleGameState(9970), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starter = cave.chambers['chamber_starter'];
    starter.slots[0].component = 'cache';
    starter.slots[0].stored = { grubs: 20, meat: 10 };

    // Topology: starter (food) -- middle (empty) -- warren (food) -- quartz (food)
    const middle = makeBuiltChamber(state, 'chamber_starter', { x: 460, y: 310 }, [null]);
    const warren = makeBuiltChamber(state, middle.id, { x: 570, y: 310 }, ['cache']);
    warren.slots[0].stored = { grubs: 10, meat: 5 };
    const quartz = makeBuiltChamber(state, warren.id, { x: 680, y: 310 }, ['cache']);
    quartz.slots[0].stored = { grubs: 10 };

    const workers = Object.values(state.critters);
    const critterA = workers[0];
    const critterB = workers[1];

    // Direct moveCritterToward check: landing on an intermediate node yields movingToChamberId === null
    // so callers can re-evaluate goals before starting the next hop.
    critterA.location = {
      chamberId: warren.id,
      movingToChamberId: quartz.id,
      pathQueue: [],
      travelProgress: 0.99
    };
    expect(moveCritterToward(cave, critterA, warren.id)).toBe(false);
    expect(critterA.location.chamberId).toBe(quartz.id);
    expect(critterA.location.movingToChamberId).toBeNull();
    expect(critterA.location.pathQueue).toEqual([]);
    expect(critterA.location.travelProgress).toBe(0);
    expect(moveCritterToward(cave, critterA, quartz.id)).toBe(true);

    // Case 1: Starving critter mid-tunnel between two stocked chambers (warren <-> quartz)
    critterA.location = {
      chamberId: warren.id,
      movingToChamberId: quartz.id,
      pathQueue: [],
      travelProgress: 0.315
    };
    critterA.needs.hunger = 0;
    critterA.needs.energy = 60;
    critterA.needs.health = 78;
    critterA.carriedRations = [];
    critterA.preferredFoodTags = ['fruit', 'herbs'];
    critterA.requiredFoodTags = [];
    critterA.activity = 'fetching_rations';
    critterA.starvingAlerted = true;

    // Case 2: Starving critter leaving a stocked chamber toward an empty connector with a
    // tied preferred-food cache 2 hops away (starter -- middle -- warren)
    critterB.location = {
      chamberId: warren.id,
      movingToChamberId: middle.id,
      pathQueue: [starter.id],
      travelProgress: 0.045
    };
    critterB.needs.hunger = 0;
    critterB.needs.energy = 60;
    critterB.needs.health = 84;
    critterB.carriedRations = [];
    critterB.preferredFoodTags = ['meat', 'bugs'];
    critterB.requiredFoodTags = [];
    critterB.activity = 'fetching_rations';
    critterB.starvingAlerted = true;

    stepSimulationMany(state, 60);

    expect(critterA.needs.hunger).toBeGreaterThan(30);
    expect(critterA.starvingAlerted).toBe(false);
    expect(critterA.activity).not.toBe('fetching_rations');
    expect(critterA.location.chamberId).toBe(quartz.id);

    expect(critterB.needs.hunger).toBeGreaterThan(30);
    expect(critterB.starvingAlerted).toBe(false);
    expect(critterB.activity).not.toBe('fetching_rations');
    expect(critterB.location.chamberId).toBe(starter.id);
  });

  it('gates custom job priorities behind job_prioritization Fact and re-orders live Job Board assignments', () => {
    const start = startQuickStartDay1(createTitleGameState(9912), ['trapped_critter']);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;

    // Gated before unlocking Fact
    expect(setCaveJobPriority(state, 'tend_egg_nest', 120).ok).toBe(false);
    expect(resetCaveJobPriority(state).ok).toBe(false);

    // Unlock Fact -> clamp, modify, reset one, reset all
    state.progression.facts.push('job_prioritization');
    expect(setCaveJobPriority(state, 'tend_egg_nest', 999)).toEqual({ ok: true, value: 150 });
    expect(setCaveJobPriority(state, 'dig_chamber', -5)).toEqual({ ok: true, value: 1 });
    expect(countModifiedJobPriorities(cave)).toBe(2);
    expect(resetCaveJobPriority(state, 'dig_chamber').ok).toBe(true);
    expect(getCaveJobPriority(cave, 'dig_chamber')).toBe(DEFAULT_JOB_PRIORITIES.dig_chamber);
    expect(countModifiedJobPriorities(cave)).toBe(1);
    expect(setCaveJobPriority(state, 'tend_egg_nest', DEFAULT_JOB_PRIORITIES.tend_egg_nest).ok).toBe(
      true
    );
    expect(cave.jobPriorities).toBeUndefined();

    // Live Job Board reordering: raising tend_egg_nest above dig_chamber prioritizes egg tending!
    const nestChamber = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['egg_nest']);
    const digPlan = planFreeformChamberDig(state, 'chamber_starter', { x: 350, y: 425 }, 'small');
    expect(digPlan.ok).toBe(true);
    if (!digPlan.ok) return;

    const egg = Object.values(state.eggs)[0];
    egg.chamberId = nestChamber.id;
    egg.nestedSlotIndex = 0;

    // Default order: dig_chamber (84) > tend_egg_nest (64)
    const defaultBoard = buildCaveJobBoard(state, cave);
    const defaultDigIdx = defaultBoard.findIndex((j) => j.kind === 'dig_chamber');
    const defaultNestIdx = defaultBoard.findIndex((j) => j.kind === 'tend_egg_nest');
    expect(defaultDigIdx).toBeGreaterThan(-1);
    expect(defaultNestIdx).toBeGreaterThan(defaultDigIdx);

    // Override tend_egg_nest to 110 -> moves ahead of dig_chamber and claims idle worker first
    expect(setCaveJobPriority(state, 'tend_egg_nest', 110).ok).toBe(true);
    const customBoard = buildCaveJobBoard(state, cave);
    expect(customBoard[0].kind).toBe('tend_egg_nest');
    expect(customBoard[0].basePriority).toBe(110);

    // Busy shaman so only worker polls the board
    shaman.assignment = { mode: 'chamber', targetId: digPlan.chamberId, slotIndex: null, pinned: true };
    worker.assignment = { mode: 'idle', targetId: null, slotIndex: null, pinned: false };
    worker.activity = 'idle';
    worker.needs.hunger = 95;
    worker.needs.energy = 95;
    stepJobBoardAssignments(state);
    expect(worker.assignment.targetId).toBe(nestChamber.id);
    expect(worker.assignment.slotIndex).toBe(0);
  });

  it('cancels unstarted ideas back to a Shaman, blocks canceling once progress exists, and reorders while retaining progress', () => {
    const start = startQuickStartDay1(createTitleGameState(8877), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    const wsSlot = ws.slots[0];

    shaman.notions = [];
    shaman.maxNotions = 3;
    expect(sparkNotionForCritter(state, shaman, 'grub_farm', 'reflection')).toBe(true);
    expect(sparkNotionForCritter(state, shaman, 'egg_nest', 'observation')).toBe(true);

    const p1 = promoteNotionToIdea(state, shaman.id, 'grub_farm');
    const p2 = promoteNotionToIdea(state, shaman.id, 'egg_nest');
    expect(p1.ok && p2.ok).toBe(true);
    if (!p1.ok || !p2.ok) return;

    // Boundary reorders are safe no-ops; swapping updates Object.keys order
    expect(reorderActiveIdea(state, p1.ideaId, 'up').ok).toBe(true);
    expect(Object.keys(state.progression.activeIdeas)).toEqual([p1.ideaId, p2.ideaId]);
    expect(reorderActiveIdea(state, p2.ideaId, 'up').ok).toBe(true);
    expect(Object.keys(state.progression.activeIdeas)).toEqual([p2.ideaId, p1.ideaId]);

    // Advance top idea (egg_nest) slightly -> cannot cancel once it has any progress
    expect(advanceWorkshopWork(state, shaman, wsSlot, 1)).toBe(true);
    const eggProgress = state.progression.activeIdeas[p2.ideaId].progress;
    expect(eggProgress).toBeGreaterThan(0);
    expect(cancelActiveIdea(state, p2.ideaId).ok).toBe(false);
    expect(state.progression.activeIdeas[p2.ideaId]).toBeDefined();

    // Shift egg_nest below grub_farm -> retains accumulated progress, and workshop switches to grub_farm
    expect(reorderActiveIdea(state, p2.ideaId, 'down').ok).toBe(true);
    expect(Object.keys(state.progression.activeIdeas)).toEqual([p1.ideaId, p2.ideaId]);
    expect(state.progression.activeIdeas[p2.ideaId].progress).toBe(eggProgress);

    // Even if promoted by a different shaman, the workshop follows the new queue leader
    state.progression.activeIdeas[p1.ideaId].assignedShamanId = 'other_shaman';
    expect(advanceWorkshopWork(state, shaman, wsSlot, 1)).toBe(true);
    expect(state.progression.activeIdeas[p1.ideaId].progress).toBeGreaterThan(0);
    expect(state.progression.activeIdeas[p2.ideaId].progress).toBe(eggProgress);

    // Unstarted idea can be cancelled back with original metadata; full slots block cancel unless another shaman has room
    expect(sparkNotionForCritter(state, shaman, 'fire_pit', 'imagination')).toBe(true);
    const p3 = promoteNotionToIdea(state, shaman.id, 'fire_pit');
    expect(p3.ok).toBe(true);
    if (!p3.ok) return;

    // Fill shaman's contemplation slots -> cancel blocked
    shaman.notions = [
      { id: 'n_fill_1', defId: 'ladders', discoveredTick: 0 },
      { id: 'n_fill_2', defId: 'pit_traps', discoveredTick: 0 },
      { id: 'n_fill_3', defId: 'clayworks', discoveredTick: 0 }
    ];
    expect(cancelActiveIdea(state, p3.ideaId).ok).toBe(false);

    // Second living shaman with an open slot receives the cancelled notion as fallback
    const secondShaman = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: ws.id,
      name: 'BackupShaman',
      role: 'shaman'
    });
    secondShaman.notions = [];
    secondShaman.maxNotions = 3;
    state.critters[secondShaman.id] = secondShaman;

    const cancelledFallback = cancelActiveIdea(state, p3.ideaId);
    expect(cancelledFallback).toEqual({
      ok: true,
      defId: 'fire_pit',
      restoredToShamanId: secondShaman.id
    });
    expect(state.progression.activeIdeas[p3.ideaId]).toBeUndefined();
    expect(secondShaman.notions.some((n) => n.defId === 'fire_pit')).toBe(true);

    // Restore original metadata check directly on primary shaman when slots are open
    shaman.notions = [];
    delete state.critters[secondShaman.id];
    expect(sparkNotionForCritter(state, shaman, 'treasure_horde', 'reflection')).toBe(true);
    const origTreasure = { ...shaman.notions[0] };
    const p4 = promoteNotionToIdea(state, shaman.id, origTreasure.id);
    expect(p4.ok).toBe(true);
    if (!p4.ok) return;
    const cancelPrimary = cancelActiveIdea(state, p4.ideaId);
    expect(cancelPrimary).toEqual({
      ok: true,
      defId: 'treasure_horde',
      restoredToShamanId: shaman.id
    });
    expect(shaman.notions).toEqual([origTreasure]);
  });
});
