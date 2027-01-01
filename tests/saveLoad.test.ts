import { describe, expect, it } from 'vitest';

import { SAVE_VERSION } from '../src/data/constants';
import { t } from '../src/data/strings';
import {
  exportSave,
  hasAutosave,
  importSave,
  loadAutosave,
  saveAutosave
} from '../src/persistence/saveLoad';
import { stepSimulationMany } from '../src/sim/engine';
import { createTitleGameState } from '../src/sim/factory';
import { startQuickStartDay1 } from '../src/sim/intro';
import {
  assignCritterToTarget,
  planFreeformChamberDig,
  queueSlotEquipmentCraft
} from '../src/sim/logistics';
import { fertilizeCritterPair } from '../src/sim/breeding';
import { addItemCount, createChamberSlot, getItemCount, syncCaveStockpiles } from '../src/sim/resources';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe('Save/Load Persistence & Schema Validation', () => {
  it('round-trips active mid-commute GameState with exact deterministic replay', () => {
    const title = createTitleGameState(987654);
    const started = startQuickStartDay1(title, [
      'grub_spores',
      'ember_jar',
      'trapped_critter'
    ]);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const dig = planFreeformChamberDig(state, 'chamber_starter', { x: 458, y: 325 }, 'small');
    expect(dig.ok).toBe(true);
    if (!dig.ok) return;

    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    assignCritterToTarget(state, worker.id, 'chamber', dig.chamberId, null);

    // Step 45 ticks so worker is mid-dig/commute and needs have partially drained
    stepSimulationMany(state, 45);

    const exportedJson = exportSave(state, '2026-12-29T22:30:00.000Z');
    const imported = importSave(exportedJson);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    expect(imported.saveFile.saveVersion).toBe(SAVE_VERSION);
    expect(imported.saveFile.state).toEqual(state);

    // Verify deterministic continuation: stepping both original and restored 150 ticks yields identical state
    stepSimulationMany(state, 150);
    stepSimulationMany(imported.saveFile.state, 150);
    expect(imported.saveFile.state).toEqual(state);
  });

  it('rejects malformed JSON, unsupported saveVersion, and corrupted entities', () => {
    expect(importSave('{not-valid-json').ok).toBe(false);
    expect(importSave('null').ok).toBe(false);

    const title = createTitleGameState(111);
    const raw = JSON.parse(exportSave(title));

    raw.saveVersion = SAVE_VERSION + 99;
    const wrongVer = importSave(JSON.stringify(raw));
    expect(wrongVer.ok).toBe(false);
    if (!wrongVer.ok) {
      expect(wrongVer.error).toContain(
        t('save.error.unsupportedVersion', { version: raw.saveVersion, expected: SAVE_VERSION })
      );
    }

    const badSpeed = JSON.parse(exportSave(title));
    badSpeed.state.speed = 5;
    expect(importSave(JSON.stringify(badSpeed)).ok).toBe(false);

    const missingActiveCave = JSON.parse(exportSave(title));
    missingActiveCave.state.phase = 'playing';
    missingActiveCave.state.caves = {};
    expect(importSave(JSON.stringify(missingActiveCave)).ok).toBe(false);
  });

  it('persists and restores 30s localStorage autosaves', () => {
    const store = new MemoryStorage();
    expect(hasAutosave(store)).toBe(false);

    const title = createTitleGameState(4242);
    const started = startQuickStartDay1(title, ['shiny_trinkets']);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    stepSimulationMany(started.state, 20);
    const ts = saveAutosave(started.state, store);
    expect(ts).toBeTruthy();
    expect(hasAutosave(store)).toBe(true);

    const loaded = loadAutosave(store);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.saveFile.state.tick).toBe(20);
      expect(getItemCount(loaded.saveFile.state.caves['cave_main'].stockpiles, 'gold')).toBe(2);
    }
  });

  it('round-trips Phase 2 siftedNotionIds and mid-craft Workshop queues accurately', () => {
    const started = startQuickStartDay1(createTitleGameState(7788), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const cave = state.caves[state.activeCaveId];
    state.progression.facts.push('camp_craft');
    state.progression.siftedNotionIds = ['flawed_rock_soup'];

    const dig = planFreeformChamberDig(state, 'chamber_starter', { x: 458, y: 325 }, 'small');
    expect(dig.ok).toBe(true);
    if (!dig.ok) return;
    const ws = cave.chambers[dig.chamberId];
    ws.excavated = true;
    ws.digProgress = 100;
    ws.slots = [createChamberSlot(0, 'shaman_workshop')];

    addItemCount(cave.chambers['chamber_starter'].slots[0].stored, 'vines', 4);
    syncCaveStockpiles(cave, state.critters);
    expect(queueSlotEquipmentCraft(state, ws.id, 0, 'woven_sack', 1).ok).toBe(true);

    const shaman = Object.values(state.critters)[0];
    assignCritterToTarget(state, shaman.id, 'chamber', ws.id, 0);
    stepSimulationMany(state, 55);

    const imported = importSave(exportSave(state));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.saveFile.state).toEqual(state);
    expect(imported.saveFile.state.progression.siftedNotionIds).toEqual(['flawed_rock_soup']);
  });

  it('round-trips SAVE_VERSION = 4 gravid females, donorSnapshots, and 12-domain maps', () => {
    expect(SAVE_VERSION).toBe(4);
    const started = startQuickStartDay1(createTitleGameState(8899), ['trapped_critter']);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const [a, b] = Object.values(state.critters);
    const female = a.sex === 'female' ? a : b;
    const male = a.sex === 'male' ? a : b;
    expect(fertilizeCritterPair(state, female, male)).toBe(true);
    stepSimulationMany(state, 40);

    const imported = importSave(exportSave(state));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.saveFile.saveVersion).toBe(4);
    expect(imported.saveFile.state).toEqual(state);
  });

  it('round-trips per-critter notions and active notionTransfers and defaults missing legacy fields', () => {
    const started = startQuickStartDay1(createTitleGameState(9899), ['trapped_critter']);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;

    worker.notions = [
      {
        id: 'notion_worker_1',
        defId: 'grub_farm',
        discoveredTick: 12,
        source: 'observation',
        sparkedByCritterId: worker.id
      }
    ];
    worker.maxNotions = 3;
    cave.notionTransfers = [
      {
        id: 'transfer_rt_1',
        workshopChamberId: 'chamber_ws_test',
        workshopSlotIndex: 0,
        shamanId: shaman.id,
        submitterId: worker.id,
        notionInstanceId: 'notion_worker_1',
        defId: 'grub_farm',
        progressTicks: 7
      }
    ];

    const imported = importSave(exportSave(state));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.saveFile.state).toEqual(state);
    expect(imported.saveFile.state.critters[worker.id].notions).toEqual(worker.notions);
    expect(imported.saveFile.state.caves[cave.id].notionTransfers).toEqual(cave.notionTransfers);

    // Verify legacy saves missing notions, maxNotions, birthTick, and notionTransfers default cleanly
    const legacyRaw = JSON.parse(exportSave(state));
    delete legacyRaw.state.caves[cave.id].notionTransfers;
    for (const critter of Object.values(legacyRaw.state.critters) as Array<Record<string, unknown>>) {
      delete critter.notions;
      delete critter.maxNotions;
      delete critter.birthTick;
    }
    const legacyImported = importSave(JSON.stringify(legacyRaw));
    expect(legacyImported.ok).toBe(true);
    if (!legacyImported.ok) return;
    expect(legacyImported.saveFile.state.caves[cave.id].notionTransfers).toEqual([]);
    for (const critter of Object.values(legacyImported.saveFile.state.critters)) {
      expect(critter.notions).toEqual([]);
      expect(critter.maxNotions).toBe(3);
      expect(critter.birthTick).toBe(0);
    }

    // Invalid negative birthTick is rejected
    legacyRaw.state.critters[worker.id].birthTick = -5;
    const badBirth = importSave(JSON.stringify(legacyRaw));
    expect(badBirth.ok).toBe(false);
  });

  it('migrates legacy v4 eggs without incubation tick counters and strips removed cooldown fields', () => {
    const started = startQuickStartDay1(createTitleGameState(9901), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const egg = Object.values(state.eggs)[0];
    egg.progress = 55;
    egg.evenIncubationTicks = 0;
    egg.unevenIncubationTicks = 0;

    const legacyRaw = JSON.parse(exportSave(state));
    const rawEgg = legacyRaw.state.eggs[egg.id] as Record<string, unknown>;
    delete rawEgg.evenIncubationTicks;
    delete rawEgg.unevenIncubationTicks;
    rawEgg.viableTicksRemaining = 1234;
    rawEgg.starterProtected = true;

    const migrated = importSave(JSON.stringify(legacyRaw));
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    const migratedEgg = migrated.saveFile.state.eggs[egg.id];
    expect(migratedEgg.progress).toBe(55);
    expect(migratedEgg.evenIncubationTicks).toBe(0);
    expect(migratedEgg.unevenIncubationTicks).toBe(0);
    expect('viableTicksRemaining' in migratedEgg).toBe(false);
    expect('starterProtected' in migratedEgg).toBe(false);

    // Stepping forward advances from 55% instead of snapping back to 0%
    stepSimulationMany(migrated.saveFile.state, 40);
    expect(migrated.saveFile.state.eggs[egg.id].progress).toBeGreaterThan(55);
    expect(migrated.saveFile.state.eggs[egg.id].unevenIncubationTicks).toBe(40);

    // Negative egg incubation counters are rejected
    rawEgg.evenIncubationTicks = -10;
    expect(importSave(JSON.stringify(legacyRaw)).ok).toBe(false);
  });

  it('round-trips cave jobPriorities, clamps out-of-range overrides, and rejects malformed maps', () => {
    const started = startQuickStartDay1(createTitleGameState(9955), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const cave = state.caves[state.activeCaveId];
    cave.jobPriorities = { tend_egg_nest: 112, dig_chamber: 40 };

    const imported = importSave(exportSave(state));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.saveFile.state.caves[cave.id].jobPriorities).toEqual({
      tend_egg_nest: 112,
      dig_chamber: 40
    });

    // Out-of-range numbers clamp cleanly and unknown keys are stripped
    const raw = JSON.parse(exportSave(state));
    raw.state.caves[cave.id].jobPriorities = {
      tend_egg_nest: 999,
      dig_chamber: -20,
      not_a_real_key: 50
    };
    const clamped = importSave(JSON.stringify(raw));
    expect(clamped.ok).toBe(true);
    if (!clamped.ok) return;
    expect(clamped.saveFile.state.caves[cave.id].jobPriorities).toEqual({
      tend_egg_nest: 150,
      dig_chamber: 1
    });

    // Non-object or non-numeric value fails validation
    raw.state.caves[cave.id].jobPriorities = { tend_egg_nest: 'high' };
    expect(importSave(JSON.stringify(raw)).ok).toBe(false);
    raw.state.caves[cave.id].jobPriorities = ['tend_egg_nest'];
    expect(importSave(JSON.stringify(raw)).ok).toBe(false);
  });
});
