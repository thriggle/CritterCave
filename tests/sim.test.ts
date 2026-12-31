import { describe, expect, it } from 'vitest';

import {
  BASELINE_SURVIVAL_GRUBS,
  EMERGENCY_ESCAPE_SINGE_DAMAGE,
  GRUB_SPORES_BONUS_GRUBS
} from '../src/data/constants';
import { stepSimulationMany } from '../src/sim/engine';
import { getChamberSmokeWorkMultiplier, stepCaveEnvironment } from '../src/sim/environment';
import { createEggEntity, createTitleGameState, sparkNotionIfMissing } from '../src/sim/factory';
import { moveEggToChamber, toggleEggNestAutoGather } from '../src/sim/incubation';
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
  getShamanContemplationCandidates,
  selectShamanContemplationNotion,
  setCaveAutoForageThreshold,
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
import {
  computeFlawedImaginationChance,
  promoteNotionToIdea,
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
    while (!state.progression.notions.some((n) => n.defId === 'grub_farm') && trips < 12) {
      trips += 1;
      const res = dispatchSurfaceForage(state, shaman.id, {
        filterCategories: ['bugs', 'firewood'],
        interactive: false
      });
      expect(res.ok).toBe(true);
      stepSimulationMany(state, 420);
    }

    expect(state.progression.notions.some((n) => n.defId === 'grub_farm')).toBe(true);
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

    stepSimulationMany(state, 350);
    expect(state.phase).toBe('gameover');
    expect(Object.keys(state.critters).length).toBe(0);
    expect(state.eventLog.some((e) => e.text.includes('starving') || e.text.includes('starvation'))).toBe(true);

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

    const promoted = promoteNotionToIdea(state, 'grub_farm');
    expect(promoted.ok).toBe(true);
    expect(Object.keys(state.progression.activeIdeas).length).toBe(1);

    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepSimulationMany(state, 800);

    expect(state.progression.facts).toContain('grub_farm');
    expect(Object.keys(state.progression.activeIdeas).length).toBe(0);
    expect(state.eventLog.some((e) => e.tone === 'discovery' && e.text.includes('Epiphany'))).toBe(true);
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

    for (let i = 0; i < 60 && !state.progression.notions.some((n) => n.defId === 'grub_farm'); i++) {
      stepNotionSparking(state);
    }
    expect(state.progression.notions.some((n) => n.defId === 'grub_farm')).toBe(true);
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
      stepSimulationMany(state, 700);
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

    // 1. Direct Observation from witnessTag ('chamber_dug')
    let observed = false;
    for (let i = 0; i < 20 && !observed; i++) {
      observed = trySparkNotionFromObservation(state, shaman, 'chamber_dug');
    }
    expect(observed).toBe(true);
    expect(state.progression.notions.some((n) => n.source === 'observation')).toBe(true);

    // 2. Downtime Reflection from unreflected witnessedEvent ('foraged_grubs')
    state.progression.notions = state.progression.notions.filter((n) => n.defId !== 'grub_farm');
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
      state.progression.notions.some((n) => n.defId === 'grub_farm' && n.source === 'reflection')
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

    // Low-rationality novice eventually dreams up a flawed misconception
    shaman.traits.rationality = 1;
    shaman.domainExperience.earth = 0;
    let flawedId: string | null = null;
    for (let i = 0; i < 40 && !flawedId; i++) {
      const res = trySparkImaginedNotion(state, shaman, 'earth');
      if (res.sparked && res.isFlawed) {
        flawedId = res.defId;
      }
    }
    expect(flawedId).toBe('flawed_hollow_pillars');

    // Pondering the flawed Notion in the Shaman's Workshop sifts it out without adding bogus Facts
    const ws = makeBuiltChamber(state, 'chamber_starter', { x: 455, y: 315 }, ['shaman_workshop']);
    const factsBefore = [...state.progression.facts];
    const earthXpBefore = shaman.domainExperience.earth;

    const promoted = promoteNotionToIdea(state, flawedId!);
    expect(promoted.ok).toBe(true);
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepSimulationMany(state, 500);

    expect(state.progression.facts).toEqual(factsBefore);
    expect(state.progression.siftedNotionIds).toContain('flawed_hollow_pillars');
    expect(shaman.domainExperience.earth).toBeGreaterThan(earthXpBefore);
    expect(state.eventLog.some((e) => e.text.includes('Workshop Sifting'))).toBe(true);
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
    expect(state.progression.notions.some((n) => n.defId === 'treasure_horde')).toBe(true);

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
    expect(firstEgg.starterProtected).toBe(true);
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
    expect(state.eventLog.some((e) => e.text.includes('Resorption'))).toBe(true);

    // Once no longer fertilized, her 99.9% cycle immediately completes its shift to male!
    stepSimulationMany(state, 20);
    expect(female.sex).toBe('male');
  });

  it('physically hauls laid floor eggs into Auto-Gather Egg Nests and cools neglected floor eggs into edible cold_egg rations', () => {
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

    // Disable Auto-Gather first and lay a short-viability floor egg to verify cooling into cold_egg
    toggleEggNestAutoGather(state, nestChamber.id, 0);
    expect(fertilizeCritterPair(state, female, male)).toBe(true);
    const laidEgg = layFertilizedEggOnFloor(state, cave, female)!;
    expect(laidEgg).toBeTruthy();
    expect(laidEgg.nestedSlotIndex).toBeNull();
    expect(laidEgg.parentNames).toEqual([female.name, male.name]);

    // Remove starter egg so we focus purely on laidEgg cooling
    for (const eid of Object.keys(state.eggs)) {
      if (eid !== laidEgg.id) delete state.eggs[eid];
    }
    laidEgg.viableTicksRemaining = 15;
    stepSimulationMany(state, 40);
    expect(state.eggs[laidEgg.id]).toBeUndefined();
    expect(getItemCount(cave.stockpiles, 'cold_egg')).toBe(1);

    // Eating cold_egg records a morbid ate_cold_egg memory
    delete cave.chambers['chamber_starter'].slots[0].stored.grubs;
    female.carriedRations = ['cold_egg'];
    female.needs.hunger = 25;
    stepSimulationMany(state, 5);
    expect(female.witnessedEvents.some((ev) => ev.tag === 'ate_cold_egg')).toBe(true);

    // Re-enable Auto-Gather: idle sweepers physically pick up and nestle a newly laid floor egg!
    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'grubs', 30);
    toggleEggNestAutoGather(state, nestChamber.id, 0);
    const secondEgg = createEggEntity(state, cave.id, 'chamber_starter', {
      starterProtected: false
    });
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

    stepSimulationMany(state, 640);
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
    expect(state.eventLog.some((e) => e.text.includes('Shaman Ascension'))).toBe(true);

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
    expect(eState.progression.notions.some((n) => n.defId === 'shaman_regalia')).toBe(true);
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
      expect(secondBuild.error).toContain('committed to queued builds/crafts');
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
