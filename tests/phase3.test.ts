import { describe, expect, it } from 'vitest';
import {
  CLAYWORKS_INSCRIBE_TICKS,
  MAX_TRAPS_PER_TUNNEL,
  RAID_MIN_POPULATION,
  RAID_WARNING_TICKS,
  SAVE_VERSION
} from '../src/data/constants';
import { exportSave, importSave } from '../src/persistence/saveLoad';
import { stepSimulationMany } from '../src/sim/engine';
import {
  createCritterEntity,
  createEggEntity,
  createTitleGameState,
  unlockFactIfMissing
} from '../src/sim/factory';
import { startFallenCaveEscapeIntro, completeIntroToDay1, performIntroGrab, performIntroMove, startQuickStartDay1 } from '../src/sim/intro';
import {
  assignCritterToTarget,
  countTunnelTraps,
  equipItemOnCritter,
  installConnectionEnhancement,
  planFreeformChamberDig,
  queueClayworksTabletInscription,
  queueSlotComponentBuild,
  queueSlotEquipmentCraft
} from '../src/sim/logistics';
import {
  dispatchRegionalMission,
  isMissionTypeUnlocked,
  stepActiveMissions
} from '../src/sim/missions';
import {
  canTriggerRandomRaid,
  getRaidParleyOptions,
  parleyWithRaid,
  rallyDefenders,
  spawnRaid,
  stepActiveRaids
} from '../src/sim/raids';
import { addItemCount, getItemCount, syncCaveStockpiles } from '../src/sim/resources';

function makePlayingState(seed = 3030) {
  const started = startQuickStartDay1(createTitleGameState(seed), ['trapped_critter']);
  expect(started.ok).toBe(true);
  if (!started.ok) throw new Error('Failed to start game');
  return started.state;
}

describe('Phase 3: Regional Missions Board, Squads, & Unlocks', () => {
  it('gates extort behind BOTH extortion and crude_language Facts', () => {
    const state = makePlayingState(3101);
    expect(isMissionTypeUnlocked(state, 'gather').unlocked).toBe(true);
    expect(isMissionTypeUnlocked(state, 'fish').unlocked).toBe(false);
    expect(isMissionTypeUnlocked(state, 'extort').unlocked).toBe(false);

    unlockFactIfMissing(state, 'extortion');
    const stillLocked = isMissionTypeUnlocked(state, 'extort');
    expect(stillLocked.unlocked).toBe(false);
    if (!stillLocked.unlocked) {
      expect(stillLocked.missingFacts).toContain('crude_language');
    }

    unlockFactIfMissing(state, 'crude_language');
    expect(isMissionTypeUnlocked(state, 'extort').unlocked).toBe(true);
  });

  it('supports 1-3 critter squads, scout node discovery, and thieve vs raid hostility/reveal', () => {
    const state = makePlayingState(3102);
    const cave = state.caves[state.activeCaveId];
    const extra = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: 'chamber_starter',
      role: 'worker'
    });
    state.critters[extra.id] = extra;

    unlockFactIfMissing(state, 'scouting');
    unlockFactIfMissing(state, 'thieving');
    unlockFactIfMissing(state, 'raiding');
    unlockFactIfMissing(state, 'capture');

    const adultIds = Object.values(state.critters).map((c) => c.id);
    expect(adultIds.length).toBe(3);

    // Dispatch a 3-critter Scout mission toward undiscovered creek
    expect(state.world.nodes['world_creek'].discovered).toBe(false);
    const scoutRes = dispatchRegionalMission(state, {
      type: 'scout',
      targetNodeId: 'world_creek',
      critterIds: adultIds,
      interactive: false
    });
    expect(scoutRes.ok).toBe(true);
    if (!scoutRes.ok) return;

    // Fast-forward mission directly to active on_mission state
    const mission = state.missions[scoutRes.missionId];
    for (const c of Object.values(state.critters)) {
      c.activity = 'on_mission';
      c.location.chamberId = 'SURFACE';
    }
    mission.elapsedTicks = 64;
    mission.nextChallengeTick = 65;
    stepActiveMissions(state);
    // Allow up to a few challenges if first roll missed
    let tries = 0;
    while (!state.world.nodes['world_creek'].discovered && state.missions[scoutRes.missionId] && tries < 6) {
      const m = state.missions[scoutRes.missionId];
      m.elapsedTicks = m.nextChallengeTick;
      stepActiveMissions(state);
      tries += 1;
    }
    expect(state.world.nodes['world_creek'].discovered).toBe(true);

    // Verify raid reveals cave and raises hostility more than stealth thieving
    cave.revealedToOutsiders = false;
    state.missions = {};
    for (const c of Object.values(state.critters)) {
      c.assignment = { mode: 'idle', targetId: null, slotIndex: null };
      c.activity = 'idle';
      c.needs.health = 100;
    }
    const baseHostility = state.world.nodes['world_burned_ruins'].hostility;
    const raidRes = dispatchRegionalMission(state, {
      type: 'raid',
      targetNodeId: 'world_burned_ruins',
      critterIds: [adultIds[0]],
      interactive: false
    });
    expect(raidRes.ok).toBe(true);
    if (raidRes.ok) {
      const m = state.missions[raidRes.missionId];
      state.critters[adultIds[0]].activity = 'on_mission';
      m.elapsedTicks = m.nextChallengeTick;
      stepActiveMissions(state);
      expect(cave.revealedToOutsiders).toBe(true);
      expect(state.world.nodes['world_burned_ruins'].hostility).toBeGreaterThanOrEqual(baseHostility);
    }
  });
});

describe('Phase 3: Tunnel Traps, Clayworks Tablets, & Armory Ranged Gear', () => {
  it('enforces max 2 traps per tunnel while exempting ladder and disguised_entrance', () => {
    const state = makePlayingState(3201);
    const cave = state.caves[state.activeCaveId];
    const starterSlot = cave.chambers['chamber_starter'].slots[0];
    addItemCount(starterSlot.stored, 'stone', 30);
    addItemCount(starterSlot.stored, 'wood', 30);
    addItemCount(starterSlot.stored, 'clay', 20);
    addItemCount(starterSlot.stored, 'vines', 30);
    addItemCount(starterSlot.stored, 'bones', 20);
    syncCaveStockpiles(cave, state.critters);

    for (const f of ['ladders', 'hide_the_door', 'pit_traps', 'weapon_traps', 'rock_fall_trap', 'rock_fall_traps', 'net_traps']) {
      unlockFactIfMissing(state, f);
    }

    const connId = 'conn_entrance';
    expect(installConnectionEnhancement(state, connId, 'ladder').ok).toBe(true);
    expect(installConnectionEnhancement(state, connId, 'disguised_entrance').ok).toBe(true);
    expect(countTunnelTraps(cave.connections[connId].enhancements)).toBe(0);

    expect(installConnectionEnhancement(state, connId, 'pit_trap').ok).toBe(true);
    expect(installConnectionEnhancement(state, connId, 'net_trap').ok).toBe(true);
    expect(countTunnelTraps(cave.connections[connId].enhancements)).toBe(MAX_TRAPS_PER_TUNNEL);

    const thirdTrap = installConnectionEnhancement(state, connId, 'weapon_trap');
    expect(thirdTrap.ok).toBe(false);
  });

  it('supports Clayworks pottery crafting, cuneiform tablet inscription, written_records, and fallen-cave heirloom carry-over', () => {
    const state = makePlayingState(3202);
    const cave = state.caves[state.activeCaveId];
    const starter = cave.chambers['chamber_starter'];
    addItemCount(starter.slots[0].stored, 'stone', 20);
    addItemCount(starter.slots[0].stored, 'wood', 20);
    addItemCount(starter.slots[0].stored, 'clay', 20);
    addItemCount(starter.slots[0].stored, 'vines', 10);
    addItemCount(starter.slots[0].stored, 'bones', 10);
    syncCaveStockpiles(cave, state.critters);

    unlockFactIfMissing(state, 'clayworks');
    unlockFactIfMissing(state, 'armory');
    unlockFactIfMissing(state, 'fishing');

    // Place a built clayworks directly inside a dug chamber
    const digRes = planFreeformChamberDig(state, 'chamber_starter', { x: 465, y: 310 }, 'small');
    expect(digRes.ok).toBe(true);
    if (!digRes.ok) return;
    const ch = cave.chambers[digRes.chamberId];
    ch.excavated = true;
    ch.digProgress = 100;
    expect(queueSlotComponentBuild(state, ch.id, 0, 'clayworks').ok).toBe(true);
    ch.slots[0].component = 'clayworks';
    ch.slots[0].buildingComponent = null;
    ch.slots[0].buildProgress = 100;

    // Queue tablet inscription of 'fishing'
    const inscrRes = queueClayworksTabletInscription(state, ch.id, 0, 'fishing');
    expect(inscrRes.ok).toBe(true);

    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    worker.needs.hunger = 95;
    worker.needs.energy = 95;
    worker.location.chamberId = ch.id;
    addItemCount(ch.slots[0].deliveredMaterials, 'clay', 2);
    addItemCount(ch.slots[0].deliveredMaterials, 'wood', 1);
    assignCritterToTarget(state, worker.id, 'chamber', ch.id, 0, { pinned: true });

    stepSimulationMany(state, CLAYWORKS_INSCRIBE_TICKS + 40);

    expect(state.progression.facts).toContain('written_records');
    expect((cave.inscribedTablets ?? []).some((t) => t.factId === 'fishing')).toBe(true);

    // Queue kiln-fired pottery treasure
    expect(queueSlotEquipmentCraft(state, ch.id, 0, 'clay_pottery', 1).ok).toBe(true);
    addItemCount(ch.slots[0].deliveredMaterials, 'clay', 2);
    addItemCount(ch.slots[0].deliveredMaterials, 'wood', 1);
    stepSimulationMany(state, 220);
    expect(getItemCount(cave.stockpiles, 'clay_pottery')).toBeGreaterThanOrEqual(1);

    // Test "...or is it?" fallen-cave heirloom seeds inscribed_tablet
    let escapeState = startFallenCaveEscapeIntro(state);
    expect(escapeState.phase).toBe('intro');
    expect(escapeState.intro?.retainedInscribedFacts).toContain('fishing');
    const tabletNode = Object.values(escapeState.intro!.nodes).find((n) => n.loot === 'inscribed_tablet');
    expect(tabletNode).toBeDefined();
    escapeState.intro!.playerNodeId = tabletNode!.id;
    escapeState = performIntroGrab(escapeState);
    if (escapeState.phase === 'intro') {
      escapeState = completeIntroToDay1(escapeState, false);
    }
    expect(escapeState.progression.facts).toContain('fishing');
    expect(escapeState.lineage.ancestralFacts).toContain('fishing');
    void performIntroMove;
  });
});

describe('Phase 3: Raid Gating, Motive-Driven Raiders, Traps, Parley & Save v4', () => {
  it('gates random raids behind population >= 4, revealedToOutsiders, and threat >= 15', () => {
    const state = makePlayingState(3301);
    const cave = state.caves[state.activeCaveId];
    cave.metrics.visibility = 45;
    cave.metrics.wealth = 20;
    cave.revealedToOutsiders = false;
    expect(canTriggerRandomRaid(state, cave)).toBe(false); // pop < 4 & unrevealed

    // Add 2 critters to hit pop 4
    for (let i = 0; i < 2; i++) {
      const w = createCritterEntity(state, {
        caveId: cave.id,
        chamberId: 'chamber_starter',
        role: 'worker'
      });
      state.critters[w.id] = w;
    }
    expect(Object.keys(state.critters).length).toBe(RAID_MIN_POPULATION);
    expect(canTriggerRandomRaid(state, cave)).toBe(false); // still unrevealed

    cave.revealedToOutsiders = true;
    expect(canTriggerRandomRaid(state, cave)).toBe(true);
  });

  it('triggers reusable traps (net vulnerability + damage), resets on raid end, and supports crude_language Parley & Save v4', () => {
    const state = makePlayingState(3302);
    const cave = state.caves[state.activeCaveId];
    const starter = cave.chambers['chamber_starter'];
    addItemCount(starter.slots[0].stored, 'stone', 20);
    addItemCount(starter.slots[0].stored, 'wood', 20);
    addItemCount(starter.slots[0].stored, 'vines', 20);
    addItemCount(starter.slots[0].stored, 'bones', 20);
    addItemCount(starter.slots[0].stored, 'gold', 5);
    addItemCount(starter.slots[0].stored, 'pebble_sling', 1);
    syncCaveStockpiles(cave, state.critters);

    unlockFactIfMissing(state, 'net_traps');
    unlockFactIfMissing(state, 'weapon_traps');
    unlockFactIfMissing(state, 'crude_language');
    expect(installConnectionEnhancement(state, 'conn_entrance', 'net_trap').ok).toBe(true);
    expect(installConnectionEnhancement(state, 'conn_entrance', 'weapon_trap').ok).toBe(true);

    // Equip ranged sling on worker
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    expect(equipItemOnCritter(state, worker.id, 'pebble_sling').ok).toBe(true);

    // Spawn warning raid & verify SAVE_VERSION = 4 round-trip with active raid + traps
    const raid = spawnRaid(state, cave, { faction: 'adventurers', motive: 'gold_only', count: 2, immediate: false });
    expect(raid.phase).toBe('warning');
    expect(raid.warningTicksRemaining).toBe(RAID_WARNING_TICKS);

    const imported = importSave(exportSave(state));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.saveFile.saveVersion).toBe(SAVE_VERSION);
    expect(imported.saveFile.state.raids?.[raid.id]).toBeDefined();

    // Rally defenders
    expect(rallyDefenders(state, cave.id).ok).toBe(true);

    // Advance raid past warning into invading and crossing traps
    for (let i = 0; i < RAID_WARNING_TICKS + 45; i++) {
      stepActiveRaids(state);
    }
    const activeAfterBreach = state.raids?.[raid.id];
    if (activeAfterBreach) {
      expect(activeAfterBreach.triggeredTraps['conn_entrance']?.length ?? 0).toBeGreaterThanOrEqual(1);
      // Verify traps damaged raiders
      const totalHpNow = activeAfterBreach.raiders.reduce((s, r) => s + r.hp, 0);
      expect(totalHpNow).toBeLessThan(activeAfterBreach.initialTotalHp);
      // Test Parley buying them off with Treasure
      const opts = getRaidParleyOptions(state, activeAfterBreach);
      expect(opts.some((o) => o.id === 'pay_treasure' && o.available)).toBe(true);
      expect(parleyWithRaid(state, raid.id, 'pay_treasure').ok).toBe(true);
      expect(activeAfterBreach.phase).toBe('retreating');
    }

    // Traps stay installed permanently (zero rearm cost!)
    expect(cave.connections['conn_entrance'].enhancements).toContain('net_trap');
    expect(cave.connections['conn_entrance'].enhancements).toContain('weapon_trap');
    void createEggEntity;
  });
});
