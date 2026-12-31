import { describe, expect, it } from 'vitest';

import {
  AUDIO_PREFS_STORAGE_KEY,
  AudioManager,
  createDeltaBaseline,
  DEFAULT_AUDIO_PREFS,
  deriveSoundscapeTarget,
  evaluateAudioDeltas,
  loadAudioPrefs,
  normalizeAudioPrefs,
  saveAudioPrefs
} from '../src/audio/audioManager';
import { exportSave } from '../src/persistence/saveLoad';
import { createTitleGameState } from '../src/sim/factory';
import {
  startBurningVillageIntro,
  startFallenCaveEscapeIntro,
  startQuickStartDay1
} from '../src/sim/intro';
import { addItemCount, createChamberSlot } from '../src/sim/resources';
import { GameState } from '../src/types/state';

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

function makePlayingState(seed = 12345): GameState {
  const title = createTitleGameState(seed);
  const res = startQuickStartDay1(title, ['grub_spores', 'ember_jar']);
  if (!res.ok) {
    throw new Error(`Failed to create quick start state: ${res.error}`);
  }
  const state = res.state;
  state.speed = 1;
  if (state.tutorial) {
    state.tutorial.activePrompt = null;
  }
  state.pendingEvents = [];
  return state;
}

describe('Procedural Web Audio (headless safety, derivation & deltas)', () => {
  it('safely no-ops AudioManager lifecycle methods in Node without AudioContext', () => {
    const manager = new AudioManager();
    const state = makePlayingState();

    expect(() => manager.unlock()).not.toThrow();
    expect(() => manager.setTabHidden(true)).not.toThrow();
    expect(() => manager.setTabHidden(false)).not.toThrow();
    expect(() => manager.resetDeltas(state)).not.toThrow();
    expect(() => manager.update(state, 1000, false)).not.toThrow();
    expect(() => manager.update(state, 1500, true)).not.toThrow();
    expect(() => manager.playUiTap()).not.toThrow();
    expect(() => manager.playDiscoveryChime()).not.toThrow();
    expect(() => manager.playHatchChime()).not.toThrow();
    expect(() => manager.setPrefs({ masterVolume: 0.8 })).not.toThrow();
    expect(() => manager.toggleMute()).not.toThrow();
    expect(manager.isUnlocked()).toBe(false);
  });

  it('persists and normalizes audio prefs separately from GameState and save files', () => {
    const store = new MemoryStorage();
    expect(loadAudioPrefs(store)).toEqual(DEFAULT_AUDIO_PREFS);

    saveAudioPrefs(
      { muted: true, masterVolume: 1.5, musicVolume: -0.2, ambientVolume: 0.42 },
      store
    );
    expect(store.getItem(AUDIO_PREFS_STORAGE_KEY)).toBeTruthy();

    expect(loadAudioPrefs(store)).toEqual({
      muted: true,
      masterVolume: 1,
      musicVolume: 0,
      ambientVolume: 0.42
    });

    expect(normalizeAudioPrefs({ masterVolume: Number.NaN })).toEqual(DEFAULT_AUDIO_PREFS);

    const state = makePlayingState();
    const rawSave = exportSave(state);
    expect(rawSave).not.toContain(AUDIO_PREFS_STORAGE_KEY);
    expect(rawSave).not.toContain('masterVolume');
    expect(rawSave).not.toContain('AudioContext');
  });

  it('derives distinct soundscape targets for Title, Intro/Escape, and Game Over', () => {
    const title = createTitleGameState(101);
    const titleTarget = deriveSoundscapeTarget(title, false);
    expect(titleTarget.mode).toBe('title');
    expect(titleTarget.scale).toBe('major');
    expect(titleTarget.musicActive).toBe(true);
    expect(titleTarget.ducked).toBe(false);
    expect(titleTarget.noteIntervalMinSec).toBeGreaterThan(2.5);
    expect(titleTarget.emberIntensity).toBe(0);
    expect(titleTarget.dripRatePerSec).toBe(0);
    expect(titleTarget.chirpRatePerSec).toBe(0);

    const intro = startBurningVillageIntro(title);
    const introStart = deriveSoundscapeTarget(intro, false);
    expect(introStart.mode).toBe('intro');
    expect(introStart.scale).toBe('minor');
    expect(introStart.emberIntensity).toBeGreaterThan(0.25);

    if (!intro.intro) throw new Error('Expected intro state');
    intro.intro.turn = intro.intro.maxTurns;
    intro.intro.burnedNodeIds = Object.keys(intro.intro.nodes).slice(0, 4);
    const introLate = deriveSoundscapeTarget(intro, false);
    expect(introLate.emberIntensity).toBeGreaterThan(introStart.emberIntensity);

    // Fallen-cave escape also uses sparse minor scale & embers
    const caveForFall = makePlayingState(202);
    const fallenIntro = startFallenCaveEscapeIntro(caveForFall);
    const fallenTarget = deriveSoundscapeTarget(fallenIntro, false);
    expect(fallenTarget.mode).toBe('intro');
    expect(fallenTarget.scale).toBe('minor');
    expect(fallenTarget.emberIntensity).toBeGreaterThan(0);

    // Game Over fades out ambient layers and halts music loop
    const gameOver = makePlayingState(303);
    gameOver.phase = 'gameover';
    const goTarget = deriveSoundscapeTarget(gameOver, false);
    expect(goTarget.mode).toBe('gameover');
    expect(goTarget.musicActive).toBe(false);
    expect(goTarget.ambientGainFactor).toBe(0);
    expect(goTarget.caveAirGain).toBe(0);
    expect(goTarget.emberIntensity).toBe(0);
    expect(goTarget.dripRatePerSec).toBe(0);
  });

  it('scales drips, embers, chirps, hatchlings, 2x cooldowns, and pause ducking in Cave Mode', () => {
    const state = makePlayingState(555);
    const cave = state.caves[state.activeCaveId];

    const base = deriveSoundscapeTarget(state, false);
    expect(base.mode).toBe('cave');
    expect(base.scale).toBe('major');
    expect(base.ducked).toBe(false);
    expect(base.masterCutoffHz).toBe(18000);
    expect(base.ambientGainFactor).toBe(1);
    expect(base.emberIntensity).toBe(0);
    expect(base.hatchlingChirpChance).toBe(0);

    // Add a lit, fueled fire_pit -> enables hearth crackle
    const starter = Object.values(cave.chambers)[0];
    const fireSlot = createChamberSlot(0);
    fireSlot.component = 'fire_pit';
    fireSlot.lit = true;
    fireSlot.fuelBuffer = 80;
    starter.slots[0] = fireSlot;
    addItemCount(starter.floorPile, 'wood', 1);

    // Reveal a water pocket and excavate an extra chamber -> increases drip rate
    cave.pockets['pocket_test_water'] = {
      id: 'pocket_test_water',
      name: 'Dripping Cistern',
      pos: { x: 520, y: 400 },
      elementalTag: 'water',
      visibility: 'revealed',
      richness: 'standard'
    };
    cave.chambers['chamber_extra'] = {
      ...starter,
      id: 'chamber_extra',
      name: 'Cistern Hall',
      excavated: true,
      env: { ...starter.env, elementalTag: 'water' },
      slots: [createChamberSlot(0)]
    };

    // Promote one critter to hatchling -> raises hatchlingChirpChance > 0
    const anyCritter = Object.values(state.critters)[0];
    anyCritter.role = 'hatchling';

    const rich = deriveSoundscapeTarget(state, false);
    expect(rich.litFirePits).toBe(1);
    expect(rich.emberIntensity).toBeGreaterThan(0);
    expect(rich.dripRatePerSec).toBeGreaterThan(base.dripRatePerSec);
    expect(rich.hatchlings).toBe(1);
    expect(rich.hatchlingChirpChance).toBeGreaterThan(0);

    // 2x speed keeps music interval constant while tightening ambient cooldowns (~0.85x)
    state.speed = 2;
    const fast = deriveSoundscapeTarget(state, false);
    expect(fast.noteIntervalMinSec).toBe(rich.noteIntervalMinSec);
    expect(fast.noteIntervalMaxSec).toBe(rich.noteIntervalMaxSec);
    expect(fast.dripRatePerSec).toBeCloseTo(rich.dripRatePerSec / 0.85, 5);
    expect(fast.chirpRatePerSec).toBeCloseTo(rich.chirpRatePerSec / 0.85, 5);

    // Pause (speed === 0) ducks ambient by 40%, drops master cutoff to 1200 Hz, keeps music running
    state.speed = 0;
    const paused = deriveSoundscapeTarget(state, false);
    expect(paused.ducked).toBe(true);
    expect(paused.masterCutoffHz).toBe(1200);
    expect(paused.ambientGainFactor).toBeCloseTo(0.6, 5);
    expect(paused.musicActive).toBe(true);

    // Modal open also ducks even while speed === 1
    state.speed = 1;
    const modalDucked = deriveSoundscapeTarget(state, true);
    expect(modalDucked.ducked).toBe(true);
    expect(modalDucked.masterCutoffHz).toBe(1200);
    expect(modalDucked.ambientGainFactor).toBeCloseTo(0.6, 5);
    expect(modalDucked.musicActive).toBe(true);

    // Pending event modal or active tutorial prompt ducks automatically
    state.tutorial = {
      enabled: true,
      completedMilestones: [],
      activePrompt: {
        milestoneId: 'arrival_dig',
        stepNumber: 1,
        totalSteps: 5,
        title: 'Test',
        body: 'Test',
        primaryActionLabel: 'Go',
        primaryAction: 'start_first_dig'
      }
    };
    const tutorialDucked = deriveSoundscapeTarget(state, false);
    expect(tutorialDucked.ducked).toBe(true);
    expect(tutorialDucked.masterCutoffHz).toBe(1200);
  });

  it('detects discovery & hatch deltas and suppresses chimes on resets/jumps', () => {
    const state = makePlayingState(777);

    // First sample resets baseline silently
    const init = evaluateAudioDeltas(null, state);
    expect(init.events.baselineReset).toBe(true);
    expect(init.events.discovery).toBe(false);
    expect(init.events.hatch).toBe(false);

    let baseline = init.nextBaseline;

    // Routine info log does not trigger a chime
    state.eventLog.unshift({
      id: 'log_routine',
      tick: state.tick,
      day: state.day,
      tone: 'info',
      text: 'A critter nibbled a grub.'
    });
    const routine = evaluateAudioDeltas(baseline, state);
    expect(routine.events.discovery).toBe(false);
    expect(routine.events.hatch).toBe(false);
    baseline = routine.nextBaseline;

    // Unlocking a Notion triggers discovery chime
    const critter = Object.values(state.critters)[0];
    critter.notions.push({
      id: 'notion_test_1',
      defId: 'fire_cooking',
      sparkedByCritterId: critter.id,
      discoveredTick: state.tick
    });
    const notionEv = evaluateAudioDeltas(baseline, state);
    expect(notionEv.events.discovery).toBe(true);
    expect(notionEv.events.hatch).toBe(false);
    baseline = notionEv.nextBaseline;

    // Unlocking a Fact triggers discovery chime
    state.progression.facts.push('test_new_fact');
    const factEv = evaluateAudioDeltas(baseline, state);
    expect(factEv.events.discovery).toBe(true);
    baseline = factEv.nextBaseline;

    // Hatching an egg triggers hatch chime without falsely firing discovery for the hatch log
    const eggIds = Object.keys(state.eggs);
    if (eggIds.length > 0) {
      delete state.eggs[eggIds[0]];
    }
    const existingCritter = Object.values(state.critters)[0];
    state.critters['critter_new_hatchling'] = {
      ...existingCritter,
      id: 'critter_new_hatchling',
      name: 'Pip',
      role: 'hatchling',
      notions: [],
      needs: { hunger: 90, energy: 90, health: 100 }
    };
    state.eventLog.unshift({
      id: 'log_hatch',
      tick: state.tick,
      day: state.day,
      tone: 'discovery',
      text: 'Crack! An egg hatched.',
      details: { kind: 'hatch', title: 'Localized Hatch: Pip' }
    });
    const hatchEv = evaluateAudioDeltas(baseline, state);
    expect(hatchEv.events.hatch).toBe(true);
    expect(hatchEv.events.discovery).toBe(false);
    baseline = hatchEv.nextBaseline;

    // Day jump or lineage jump resets baseline cleanly without chimes (simulates save/load jump)
    state.day += 5;
    state.progression.facts.push('bulk_loaded_fact_1', 'bulk_loaded_fact_2');
    const jumped = evaluateAudioDeltas(baseline, state);
    expect(jumped.events.baselineReset).toBe(true);
    expect(jumped.events.discovery).toBe(false);
    expect(jumped.events.hatch).toBe(false);

    // Explicit resetDeltas baseline suppresses bulk deltas even on same day
    const postLoad = makePlayingState(888);
    const resetBaseline = createDeltaBaseline(postLoad);
    const quietAfterReset = evaluateAudioDeltas(resetBaseline, postLoad);
    expect(quietAfterReset.events.discovery).toBe(false);
    expect(quietAfterReset.events.hatch).toBe(false);

    // Transition to gameover triggers gameOver cue
    postLoad.phase = 'gameover';
    const goEv = evaluateAudioDeltas(resetBaseline, postLoad);
    expect(goEv.events.gameOver).toBe(true);
  });
});
