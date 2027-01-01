import { describe, expect, it } from 'vitest';

import { getCatalogBundle } from '../src/data/catalogRegistry';
import {
  calculateComponentEconomy,
  detectDirectedCycles,
  detectIncubationRuleShadowing,
  doesRuleSubsume,
  evaluateIncubationMatrix,
  lintCatalogBundle,
  LintIncubationRuleDef,
  simulateForageMonteCarlo
} from '../src/devtools/linter';

describe('Critter Forge — Progression DAG Linter', () => {
  it('passes cleanly on the shipped catalog bundle with zero errors or warnings', () => {
    const bundle = getCatalogBundle();
    const res = lintCatalogBundle(bundle);

    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(res.valid).toBe(true);
    expect(res.nodes.length).toBeGreaterThan(35);
    expect(res.edges.length).toBeGreaterThan(35);
    expect(bundle.facts.shaman_regalia).toBeDefined();
    expect(bundle.facts.brood_discipline).toBeDefined();
    expect(bundle.facts.shell_heraldry).toBeDefined();
    expect(bundle.items.totem_headdress.requiredFact).toBe('shaman_regalia');
    expect(bundle.items.bone_staff.requiredFact).toBe('shaman_regalia');
    expect(bundle.incubationTuning?.baseIncubationTicks).toBe(2400);
    expect(bundle.incubationTuning?.untendedSpeedMultiplier).toBe(0.25);
  });

  it('validates flawed Notions without MISSING_UNLOCK_FACT and catches broken item craft recipes', () => {
    const bundle = getCatalogBundle();
    expect(bundle.notions.flawed_rock_soup.isFlawed).toBe(true);

    bundle.items.woven_sack.requiredFact = 'nonexistent_craft_fact';
    bundle.items.woven_sack.craftCost = { imaginary_fiber: 2 };

    const res = lintCatalogBundle(bundle);
    expect(res.valid).toBe(false);
    expect(
      res.errors.some((e) => e.code === 'MISSING_REQUIRED_FACT' && e.entityId === 'woven_sack')
    ).toBe(true);
    expect(
      res.errors.some((e) => e.code === 'MISSING_CRAFT_ITEM' && e.entityId === 'woven_sack')
    ).toBe(true);
  });

  it('detects broken requiredFact on components and enhancements', () => {
    const bundle = getCatalogBundle();
    bundle.components.grub_farm.requiredFact = 'nonexistent_fact_xyz';
    bundle.enhancements.pit_trap.requiredFact = 'missing_trap_fact';

    const res = lintCatalogBundle(bundle);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'MISSING_REQUIRED_FACT' && e.entityId === 'grub_farm')).toBe(true);
    expect(res.errors.some((e) => e.code === 'MISSING_REQUIRED_FACT' && e.entityId === 'pit_trap')).toBe(true);
  });

  it('detects missing unlocksFactId on notions and tablets and missing sparksNotionId on forage challenges', () => {
    const bundle = getCatalogBundle();
    bundle.notions.grub_farm.unlocksFactId = 'ghost_fact';
    bundle.tablets.tablet_1.unlocksFactId = 'ghost_tablet_fact';
    bundle.surfaceForageTable[0].sparksNotionId = 'ghost_notion';

    const res = lintCatalogBundle(bundle);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'MISSING_UNLOCK_FACT' && e.entityId === 'grub_farm')).toBe(true);
    expect(res.errors.some((e) => e.code === 'MISSING_UNLOCK_FACT' && e.entityId === 'tablet_1')).toBe(true);
    expect(res.errors.some((e) => e.code === 'MISSING_SPARK_NOTION' && e.entityId === bundle.surfaceForageTable[0].id)).toBe(true);
  });

  it('warns on orphan and dead-end facts', () => {
    const bundle = getCatalogBundle();
    bundle.facts.unused_fact = {
      id: 'unused_fact',
      name: 'Unused Fact',
      description: 'Neither unlocked nor consumed.',
      category: 'room'
    };

    const res = lintCatalogBundle(bundle);
    expect(res.warnings.some((w) => w.code === 'ORPHAN_FACT' && w.entityId === 'unused_fact')).toBe(true);
    expect(res.warnings.some((w) => w.code === 'DEAD_END_FACT' && w.entityId === 'unused_fact')).toBe(true);
  });

  it('detects directed cycles', () => {
    const cycles = detectDirectedCycles(
      ['a', 'b', 'c'],
      [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'c', to: 'a' }
      ]
    );
    expect(cycles.length).toBeGreaterThanOrEqual(1);
    expect(cycles[0]).toEqual(['a', 'b', 'c', 'a']);
  });

  it('validates notion prerequisite facts, components, prerequisite DAG edges, and self-cycles', () => {
    const bundle = getCatalogBundle();
    const clean = lintCatalogBundle(bundle);
    expect(clean.valid).toBe(true);
    expect(clean.edges.some((e) => e.from === 'fact:egg_nest' && e.to === 'notion:brood_discipline' && e.prerequisite)).toBe(true);
    expect(clean.edges.some((e) => e.from === 'trigger:req_built_egg_nest' && e.to === 'notion:brood_discipline' && e.prerequisite)).toBe(true);
    expect(clean.edges.some((e) => e.from === 'trigger:req_built_fire_pit' && e.to === 'notion:clayworks' && e.prerequisite)).toBe(true);
    expect(clean.edges.some((e) => e.from === 'trigger:req_large_chamber' && e.to === 'notion:flawed_hollow_pillars' && e.prerequisite)).toBe(true);

    // Unknown requiredFact / requiredBuiltComponents
    bundle.notions.brood_discipline.requiredFacts = ['missing_req_fact'];
    bundle.notions.clayworks.requiredBuiltComponents = ['missing_room' as never];
    // Self-locking cycle: egg_nest requiring built egg_nest (which requires fact egg_nest)
    bundle.notions.egg_nest.requiredBuiltComponents = ['egg_nest'];
    // Direct fact cycle: large_chambers requiring fact large_chambers
    bundle.notions.large_chambers.requiredFacts = ['large_chambers'];

    const res = lintCatalogBundle(bundle);
    expect(res.valid).toBe(false);
    expect(
      res.errors.some((e) => e.code === 'MISSING_REQUIRED_FACT' && e.entityId === 'brood_discipline')
    ).toBe(true);
    expect(
      res.errors.some((e) => e.code === 'MISSING_REQUIRED_COMPONENT' && e.entityId === 'clayworks')
    ).toBe(true);
    expect(
      res.errors.some((e) => e.code === 'CYCLE_DETECTED' && e.entityId === 'egg_nest')
    ).toBe(true);
    expect(res.errors.some((e) => e.code === 'CYCLE_DETECTED' && e.message.includes('large_chambers'))).toBe(true);
  });
});

describe('Critter Forge — Economy Calculator', () => {
  it('computes accurate build effort, bulk haul trips, and daily food output for Grub Farm', () => {
    const bundle = getCatalogBundle();
    const m = calculateComponentEconomy(bundle.components.grub_farm);

    // grub_farm: 2 stone (4b) + 2 wood (4b) + 2 clay (2b) = 6 items, 10 bulk, 2 trips at carryBulk 6
    expect(m.totalMaterialCost).toBe(6);
    expect(m.totalCostBulk).toBe(10);
    expect(m.estimatedHaulTrips).toBe(2);
    expect(m.critterHoursToBuild).toBe(3.2);
    expect(m.buildSecondsAt1x).toBe(16);

    expect(m.dailyFoodOutputPerWorker).toBe(10);
    expect(m.dailyFoodOutputFullSlot).toBe(20);
    expect(m.crittersSupportedPerWorker).toBeGreaterThan(4);
    expect(m.crittersSupportedPerStaffedSlot).toBeGreaterThan(m.crittersSupportedPerWorker);
    expect(m.netSurplusCrittersFullSlot).toBeGreaterThan(0);
  });

  it('computes daily wood burn for Fire Pit and capacity metrics for Cache / Den / Egg Nest', () => {
    const bundle = getCatalogBundle();

    const fp = calculateComponentEconomy(bundle.components.fire_pit);
    expect(fp.dailyWoodBurnWhenLit).toBe(2);

    const cache = calculateComponentEconomy(bundle.components.cache);
    expect(cache.foodReserveCritterDays).toBeGreaterThan(50);

    const den = calculateComponentEconomy(bundle.components.den);
    expect(den.crittersSupportedPerStaffedSlot).toBe(bundle.components.den.bedCapacity);

    const eggNest = calculateComponentEconomy(bundle.components.egg_nest);
    expect(eggNest.crittersSupportedPerStaffedSlot).toBe(bundle.components.egg_nest.eggCapacity);
  });
});

describe('Critter Forge — Multi-Step Monte Carlo Forage Simulator', () => {
  it('is deterministic for a given seed and respects category filters over 1,000 runs', () => {
    const bundle = getCatalogBundle();
    const a = simulateForageMonteCarlo(bundle.surfaceForageTable, 1000, 4242);
    const b = simulateForageMonteCarlo(bundle.surfaceForageTable, 1000, 4242);

    expect(a).toEqual(b);
    expect(a.runs).toBe(1000);
    expect(a.totalWeight).toBeGreaterThan(0);
    expect(a.avgFoodPerTrip).toBeGreaterThan(0);
    expect(a.avgEncountersPerTrip).toBeGreaterThan(0);
    expect(a.notionSparkStats.length).toBeGreaterThan(0);

    // Narrowing filter to herbs increases sweetroot yield compared to meat-only filter
    const herbRun = simulateForageMonteCarlo(bundle.surfaceForageTable, 500, 99, {
      filterCategories: ['herbs'],
      awareness: 9
    });
    const meatRun = simulateForageMonteCarlo(bundle.surfaceForageTable, 500, 99, {
      filterCategories: ['meat'],
      awareness: 9,
      bravery: 9
    });
    expect(herbRun.avgItemsById.sweetroot ?? 0).toBeGreaterThan(
      meatRun.avgItemsById.sweetroot ?? 0
    );
  });

  it('handles an empty or zero-weight forage table gracefully', () => {
    const res = simulateForageMonteCarlo([], 1000, 1);
    expect(res.totalWeight).toBe(0);
    expect(res.avgFoodPerTrip).toBe(0);
    expect(res.injuryFrequencyPct).toBe(0);
    expect(res.notionSparkStats).toEqual([]);
  });
});

describe('Critter Forge — Two-Stage Egg & Diet Incubation Matrix', () => {
  it('evaluates the shipped incubation rules cleanly without shadowing warnings', () => {
    const bundle = getCatalogBundle();
    const shadow = detectIncubationRuleShadowing(bundle.incubationRules);
    expect(shadow).toEqual([]);

    const cool = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 10, lightTicks: 10, materials: {}, elemental: {} },
      []
    );
    expect(cool.winningArchetype).toBe('shadow');

    const warm = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 1040, lightTicks: 400, materials: {}, elemental: {} },
      []
    );
    expect(warm.winningArchetype).toBe('ember');
    expect(warm.winningRuleId).toBe('ember');

    const warmMeat = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 1040, lightTicks: 400, materials: {}, elemental: {} },
      [],
      { meat: 2 }
    );
    expect(warmMeat.winningRuleId).toBe('ember_carnivore');

    const earth = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 200, lightTicks: 400, materials: {}, elemental: { earth: 800 } },
      []
    );
    expect(earth.winningArchetype).toBe('burrower');

    const dragon = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 2400, lightTicks: 800, materials: { gold: 2000 }, elemental: {} },
      ['draconic_incubation']
    );
    expect(dragon.winningArchetype).toBe('dragon_hatchling');

    const base = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 480, lightTicks: 480, materials: {}, elemental: {} },
      []
    );
    expect(base.winningArchetype).toBe('base');

    // Phase 2 expanded two-stage combinations
    const creekRunner = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 320, lightTicks: 400, materials: { water: 480 }, elemental: {} },
      [],
      { fish: 2 }
    );
    expect(creekRunner.winningRuleId).toBe('shadow_creekrunner');

    const ironhide = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 320, lightTicks: 400, materials: {}, elemental: { earth: 720 } },
      [],
      { bugs: 3 }
    );
    expect(ironhide.winningRuleId).toBe('burrower_ironhide');

    const herbweaver = evaluateIncubationMatrix(
      bundle.incubationRules,
      { heatTicks: 120, lightTicks: 80, materials: {}, elemental: {} },
      [],
      { herbs: 2 }
    );
    expect(herbweaver.winningRuleId).toBe('shadow_herbweaver');
  });

  it('detects rule shadowing, impossible bounds, and missing fallback rules', () => {
    const broadEmber: LintIncubationRuleDef = {
      id: 'broad_ember',
      archetype: 'ember',
      name: 'Broad Ember',
      description: 'Matches any warm egg.',
      requiredFact: null,
      minHeatTicks: 100
    };
    const narrowDragon: LintIncubationRuleDef = {
      id: 'narrow_dragon',
      archetype: 'dragon_hatchling',
      name: 'Shadowed Dragon',
      description: 'Never reached because broad_ember comes first.',
      requiredFact: 'draconic_incubation',
      minHeatTicks: 500,
      minMaterials: { gold: 400 }
    };
    const impossible: LintIncubationRuleDef = {
      id: 'impossible_rule',
      archetype: 'shadow',
      name: 'Impossible',
      description: 'minHeat > maxHeat.',
      requiredFact: null,
      minHeatTicks: 300,
      maxHeatTicks: 100
    };

    expect(doesRuleSubsume(broadEmber, narrowDragon)).toBe(true);

    const warnings = detectIncubationRuleShadowing([broadEmber, narrowDragon, impossible]);
    expect(warnings.some((w) => w.code === 'SHADOWED_RULE' && w.ruleId === 'narrow_dragon')).toBe(true);
    expect(warnings.some((w) => w.code === 'IMPOSSIBLE_RULE' && w.ruleId === 'impossible_rule')).toBe(true);
    expect(warnings.some((w) => w.code === 'MISSING_FALLBACK')).toBe(true);
  });
});
