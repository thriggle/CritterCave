import { AppPhase, GameState } from '../types/state';
import {
  A_MINOR_PENTATONIC_HZ,
  AmbientBedHandle,
  C_MAJOR_PENTATONIC_HZ,
  createCaveImpulseResponse,
  createNoiseLoopBuffer,
  playCritterChirp,
  playDiscoveryChime,
  playEmberCrackle,
  playGameOverChord,
  playHatchChime,
  playPluckNote,
  playUiTap,
  playWaterDrip,
  startCaveAirBed
} from './synth';

export const AUDIO_PREFS_STORAGE_KEY = 'critter_cave_audio_v1';

export interface AudioPrefs {
  muted: boolean;
  masterVolume: number; // 0..1
  musicVolume: number; // 0..1
  ambientVolume: number; // 0..1
}

export const DEFAULT_AUDIO_PREFS: Readonly<AudioPrefs> = {
  muted: false,
  masterVolume: 0.5,
  musicVolume: 0.65,
  ambientVolume: 0.7
};

export type SoundscapeMode = 'title' | 'intro' | 'cave' | 'gameover';

export interface SoundscapeTarget {
  mode: SoundscapeMode;
  scale: 'major' | 'minor';
  ducked: boolean;
  simSpeed: 0 | 1 | 2;
  masterCutoffHz: number;
  musicActive: boolean;
  musicGainFactor: number;
  ambientGainFactor: number;
  caveAirGain: number;
  emberIntensity: number; // 0..1
  dripRatePerSec: number;
  chirpRatePerSec: number;
  hatchlingChirpChance: number;
  noteIntervalMinSec: number;
  noteIntervalMaxSec: number;
  excavatedChambers: number;
  waterPockets: number;
  litFirePits: number;
  livingCritters: number;
  hatchlings: number;
}

export interface AudioDeltaBaseline {
  lineageGeneration: number;
  day: number;
  phase: AppPhase;
  eggCount: number;
  critterCount: number;
  hatchlingCount: number;
  factCount: number;
  notionCount: number;
  activeIdeaCount: number;
  logCount: number;
}

export interface AudioDeltaEvents {
  baselineReset: boolean;
  discovery: boolean;
  hatch: boolean;
  gameOver: boolean;
}

const POLL_INTERVAL_MS = 250; // ~4 Hz state observation
const RAMP_TIME_CONSTANT_SEC = 0.25;
const NORMAL_CUTOFF_HZ = 18000;
const DUCKED_CUTOFF_HZ = 1200;
const REVERB_SEND_LEVEL = 0.25;
const BASE_CAVE_AIR_GAIN = 0.025;
const DUCKED_AMBIENT_MULT = 0.6; // duck ambientGain by 40%

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function getSafeStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as { localStorage?: Storage }).localStorage;
      return candidate ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function getAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

export function normalizeAudioPrefs(raw: Partial<AudioPrefs> | null | undefined): AudioPrefs {
  return {
    muted: typeof raw?.muted === 'boolean' ? raw.muted : DEFAULT_AUDIO_PREFS.muted,
    masterVolume:
      typeof raw?.masterVolume === 'number' && Number.isFinite(raw.masterVolume)
        ? clamp01(raw.masterVolume)
        : DEFAULT_AUDIO_PREFS.masterVolume,
    musicVolume:
      typeof raw?.musicVolume === 'number' && Number.isFinite(raw.musicVolume)
        ? clamp01(raw.musicVolume)
        : DEFAULT_AUDIO_PREFS.musicVolume,
    ambientVolume:
      typeof raw?.ambientVolume === 'number' && Number.isFinite(raw.ambientVolume)
        ? clamp01(raw.ambientVolume)
        : DEFAULT_AUDIO_PREFS.ambientVolume
  };
}

export function loadAudioPrefs(storage?: Storage | null): AudioPrefs {
  const store = getSafeStorage(storage);
  if (!store) return { ...DEFAULT_AUDIO_PREFS };
  try {
    const raw = store.getItem(AUDIO_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_PREFS };
    const parsed = JSON.parse(raw) as Partial<AudioPrefs>;
    return normalizeAudioPrefs(parsed);
  } catch {
    return { ...DEFAULT_AUDIO_PREFS };
  }
}

export function saveAudioPrefs(prefs: AudioPrefs, storage?: Storage | null): void {
  const store = getSafeStorage(storage);
  if (!store) return;
  try {
    store.setItem(AUDIO_PREFS_STORAGE_KEY, JSON.stringify(normalizeAudioPrefs(prefs)));
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

/**
 * Pure read-only derivation from GameState -> target audio mix parameters.
 * Exported so unit tests can assert mix behavior in Node without AudioContext.
 */
export function deriveSoundscapeTarget(
  state: GameState,
  modalOpen = false
): SoundscapeTarget {
  const hasBlockingModal =
    modalOpen ||
    state.pendingEvents.length > 0 ||
    Boolean(state.tutorial?.activePrompt);

  if (state.phase === 'title') {
    return {
      mode: 'title',
      scale: 'major',
      ducked: false,
      simSpeed: state.speed,
      masterCutoffHz: NORMAL_CUTOFF_HZ,
      musicActive: true,
      musicGainFactor: 0.72,
      ambientGainFactor: 0.85,
      caveAirGain: BASE_CAVE_AIR_GAIN * 0.9,
      emberIntensity: 0,
      dripRatePerSec: 0,
      chirpRatePerSec: 0,
      hatchlingChirpChance: 0,
      noteIntervalMinSec: 3.0,
      noteIntervalMaxSec: 5.2,
      excavatedChambers: 0,
      waterPockets: 0,
      litFirePits: 0,
      livingCritters: 0,
      hatchlings: 0
    };
  }

  if (state.phase === 'gameover') {
    return {
      mode: 'gameover',
      scale: 'minor',
      ducked: false,
      simSpeed: 0,
      masterCutoffHz: NORMAL_CUTOFF_HZ,
      musicActive: false,
      musicGainFactor: 0.25,
      ambientGainFactor: 0,
      caveAirGain: 0,
      emberIntensity: 0,
      dripRatePerSec: 0,
      chirpRatePerSec: 0,
      hatchlingChirpChance: 0,
      noteIntervalMinSec: 4.0,
      noteIntervalMaxSec: 6.0,
      excavatedChambers: 0,
      waterPockets: 0,
      litFirePits: 0,
      livingCritters: 0,
      hatchlings: 0
    };
  }

  if (state.phase === 'intro' && state.intro) {
    const intro = state.intro;
    const totalNodes = Math.max(1, Object.keys(intro.nodes).length);
    const turnProgress = clamp01(intro.turn / Math.max(1, intro.maxTurns));
    const burnProgress = clamp01(intro.burnedNodeIds.length / totalNodes);
    const fireProgress = Math.max(turnProgress, burnProgress);
    const emberIntensity = clamp01(0.32 + fireProgress * 0.68);
    const ducked = hasBlockingModal;

    return {
      mode: 'intro',
      scale: 'minor',
      ducked,
      simSpeed: state.speed,
      masterCutoffHz: ducked ? DUCKED_CUTOFF_HZ : NORMAL_CUTOFF_HZ,
      musicActive: true,
      musicGainFactor: 0.85,
      ambientGainFactor: ducked ? DUCKED_AMBIENT_MULT : 1,
      caveAirGain: BASE_CAVE_AIR_GAIN * (0.95 + fireProgress * 0.45),
      emberIntensity,
      dripRatePerSec: 0,
      chirpRatePerSec: 0,
      hatchlingChirpChance: 0,
      noteIntervalMinSec: 2.3,
      noteIntervalMaxSec: 4.2,
      excavatedChambers: 0,
      waterPockets: 0,
      litFirePits: 0,
      livingCritters: intro.rescuedCritters + 1,
      hatchlings: 0
    };
  }

  // Active Cave Mode ('playing')
  const ducked = state.speed === 0 || hasBlockingModal;
  const cave = state.caves[state.activeCaveId];
  const speedRateMult = state.speed === 2 ? 1 / 0.85 : 1;

  let excavatedChambers = 0;
  let waterPockets = 0;
  let litFirePits = 0;
  let livingCritters = 0;
  let hatchlings = 0;

  if (cave) {
    for (const ch of Object.values(cave.chambers)) {
      if (!ch.excavated) continue;
      excavatedChambers += 1;
      if (ch.env.elementalTag === 'water') {
        waterPockets += 1;
      }
      for (const slot of ch.slots) {
        if (
          slot.component === 'fire_pit' &&
          !slot.buildingComponent &&
          slot.lit &&
          slot.fuelBuffer > 0
        ) {
          litFirePits += 1;
        }
      }
    }

    for (const pocket of Object.values(cave.pockets)) {
      if (pocket.elementalTag === 'water' && pocket.visibility !== 'hidden') {
        waterPockets += 1;
      }
    }

    for (const critter of Object.values(state.critters)) {
      if (critter.caveId !== cave.id || critter.needs.health <= 0) continue;
      livingCritters += 1;
      if (critter.role === 'hatchling') {
        hatchlings += 1;
      }
    }
  }

  const dripBase =
    excavatedChambers > 0 || waterPockets > 0
      ? Math.min(0.45, 0.06 + excavatedChambers * 0.032 + waterPockets * 0.065)
      : 0;
  const chirpBase =
    livingCritters > 0 ? Math.min(0.32, 0.035 + livingCritters * 0.028) : 0;
  const emberIntensity =
    litFirePits > 0 ? clamp01(0.28 + Math.min(3, litFirePits) * 0.22) : 0;
  const hatchlingChirpChance =
    hatchlings > 0 && livingCritters > 0
      ? clamp01(0.25 + (hatchlings / livingCritters) * 0.5)
      : 0;

  return {
    mode: 'cave',
    scale: 'major',
    ducked,
    simSpeed: state.speed,
    masterCutoffHz: ducked ? DUCKED_CUTOFF_HZ : NORMAL_CUTOFF_HZ,
    musicActive: true,
    musicGainFactor: 1.0,
    ambientGainFactor: ducked ? DUCKED_AMBIENT_MULT : 1.0,
    caveAirGain: BASE_CAVE_AIR_GAIN,
    emberIntensity,
    dripRatePerSec: dripBase * speedRateMult,
    chirpRatePerSec: chirpBase * speedRateMult,
    hatchlingChirpChance,
    noteIntervalMinSec: 1.4,
    noteIntervalMaxSec: 3.0,
    excavatedChambers,
    waterPockets,
    litFirePits,
    livingCritters,
    hatchlings
  };
}

export function createDeltaBaseline(state: GameState): AudioDeltaBaseline {
  const living = Object.values(state.critters).filter((c) => c.needs.health > 0);
  return {
    lineageGeneration: state.lineage.generation,
    day: state.day,
    phase: state.phase,
    eggCount: Object.keys(state.eggs).length,
    critterCount: living.length,
    hatchlingCount: living.filter((c) => c.role === 'hatchling').length,
    factCount: state.progression.facts.length,
    notionCount: Object.values(state.critters).reduce(
      (sum, c) => sum + (c.notions?.length ?? 0),
      0
    ),
    activeIdeaCount: Object.keys(state.progression.activeIdeas).length,
    logCount: state.eventLog.length
  };
}

/**
 * Compares the current GameState against a prior baseline and detects positive
 * one-shot milestone deltas. Automatically treats lineage jumps, multi-day jumps,
 * or transitions into active play from title/intro as baseline resets (no chime spam).
 */
export function evaluateAudioDeltas(
  prev: AudioDeltaBaseline | null,
  state: GameState
): { events: AudioDeltaEvents; nextBaseline: AudioDeltaBaseline } {
  const nextBaseline = createDeltaBaseline(state);

  if (!prev) {
    return {
      events: { baselineReset: true, discovery: false, hatch: false, gameOver: false },
      nextBaseline
    };
  }

  const gameOver = prev.phase !== 'gameover' && state.phase === 'gameover';
  if (gameOver) {
    return {
      events: { baselineReset: false, discovery: false, hatch: false, gameOver: true },
      nextBaseline
    };
  }

  const jumpedLineage = nextBaseline.lineageGeneration !== prev.lineageGeneration;
  const jumpedDay = nextBaseline.day < prev.day || nextBaseline.day - prev.day > 1;
  const enteredPlay = prev.phase !== 'playing' && nextBaseline.phase === 'playing';
  if (jumpedLineage || jumpedDay || enteredPlay) {
    return {
      events: { baselineReset: true, discovery: false, hatch: false, gameOver: false },
      nextBaseline
    };
  }

  if (state.phase !== 'playing') {
    return {
      events: { baselineReset: false, discovery: false, hatch: false, gameOver: false },
      nextBaseline
    };
  }

  const hatched =
    nextBaseline.hatchlingCount > prev.hatchlingCount ||
    (nextBaseline.eggCount < prev.eggCount && nextBaseline.critterCount > prev.critterCount);

  const discoveryCountIncreased =
    nextBaseline.factCount > prev.factCount ||
    nextBaseline.notionCount > prev.notionCount ||
    nextBaseline.activeIdeaCount > prev.activeIdeaCount;

  const newLogDelta = nextBaseline.logCount - prev.logCount;
  let chronicleDiscovery = false;
  if (newLogDelta > 0) {
    const newEntries = state.eventLog.slice(0, Math.min(newLogDelta, 5));
    chronicleDiscovery = newEntries.some(
      (entry) =>
        entry.tone === 'discovery' && !(entry.details?.title?.startsWith('Egg Hatched:') ?? false)
    );
  }

  return {
    events: {
      baselineReset: false,
      discovery: discoveryCountIncreased || chronicleDiscovery,
      hatch: hatched,
      gameOver: false
    },
    nextBaseline
  };
}

export class AudioManager {
  private prefs: AudioPrefs;
  private ctx: AudioContext | null = null;
  private unlocked = false;
  private tabHidden = false;

  private masterGain: GainNode | null = null;
  private masterFilter: BiquadFilterNode | null = null;
  private musicGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private caveAirBed: AmbientBedHandle | null = null;

  private target: SoundscapeTarget | null = null;
  private deltaBaseline: AudioDeltaBaseline | null = null;
  private lastPollMs = -Infinity;
  private lastSchedulerMs = 0;

  // Procedural timers (in seconds, real wall-clock unaffected by sim 1x/2x)
  private musicCountdownSec = 0.6;
  private emberCountdownSec = 0.8;
  private dripCountdownSec = 2.0;
  private chirpCountdownSec = 3.5;

  // Random-walk music state
  private majorWalkIndex = 2; // E4
  private minorWalkIndex = 1; // C3

  constructor() {
    this.prefs = loadAudioPrefs();
  }

  public getPrefs(): AudioPrefs {
    return { ...this.prefs };
  }

  public isUnlocked(): boolean {
    return this.unlocked;
  }

  public setPrefs(partial: Partial<AudioPrefs>): AudioPrefs {
    this.prefs = normalizeAudioPrefs({ ...this.prefs, ...partial });
    saveAudioPrefs(this.prefs);
    this.applyBusGains(true);
    return { ...this.prefs };
  }

  public toggleMute(): AudioPrefs {
    const nextMuted = !this.prefs.muted;
    this.setPrefs({ muted: nextMuted });
    if (!nextMuted) {
      this.unlock();
      this.playUiTap();
    }
    return { ...this.prefs };
  }

  public unlock(): void {
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
        this.buildAudioGraph(this.ctx);
      } catch {
        this.ctx = null;
        return;
      }
    }

    this.unlocked = true;
    if (!this.tabHidden && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    this.applyBusGains(true);
  }

  public setTabHidden(hidden: boolean): void {
    this.tabHidden = hidden;
    if (!this.ctx || !this.unlocked) return;

    if (hidden) {
      if (this.ctx.state === 'running') {
        void this.ctx.suspend().catch(() => {});
      }
    } else if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  public resetDeltas(state: GameState): void {
    this.deltaBaseline = createDeltaBaseline(state);
    this.lastPollMs = -Infinity;
  }

  public playUiTap(): void {
    if (!this.canPlayAudio() || !this.ctx || !this.sfxGain) return;
    playUiTap(this.ctx, this.sfxGain);
  }

  public playDiscoveryChime(): void {
    if (!this.canPlayAudio() || !this.ctx || !this.sfxGain) return;
    playDiscoveryChime(this.ctx, this.sfxGain);
  }

  public playHatchChime(): void {
    if (!this.canPlayAudio() || !this.ctx || !this.sfxGain) return;
    playHatchChime(this.ctx, this.sfxGain);
  }

  /**
   * Read-only GameState observer called from requestAnimationFrame in main.ts.
   * State evaluation is throttled to ~4 Hz; procedural audio scheduling runs on real dt.
   */
  public update(state: GameState, nowMs = Date.now(), modalOpen = false): void {
    if (this.lastSchedulerMs === 0) {
      this.lastSchedulerMs = nowMs;
    }
    const dtSec = Math.min(0.25, Math.max(0, (nowMs - this.lastSchedulerMs) / 1000));
    this.lastSchedulerMs = nowMs;

    if (nowMs - this.lastPollMs >= POLL_INTERVAL_MS || !this.target) {
      this.lastPollMs = nowMs;
      this.target = deriveSoundscapeTarget(state, modalOpen);
      this.applyBusGains(false);

      const { events, nextBaseline } = evaluateAudioDeltas(this.deltaBaseline, state);
      this.deltaBaseline = nextBaseline;

      if (this.canPlayAudio() && this.ctx && this.sfxGain) {
        if (events.gameOver) {
          playGameOverChord(this.ctx, this.sfxGain);
        } else {
          if (events.hatch) {
            playHatchChime(this.ctx, this.sfxGain);
          }
          if (events.discovery) {
            // Offset slightly if both hatch and discovery occur together
            playDiscoveryChime(this.ctx, this.sfxGain, 0.14, events.hatch ? 0.28 : 0);
          }
        }
      }
    }

    if (!this.canPlayAudio() || !this.target) return;
    this.stepSchedulers(dtSec, this.target);
  }

  private buildAudioGraph(ctx: AudioContext): void {
    const masterGain = ctx.createGain();
    const masterFilter = ctx.createBiquadFilter();
    masterFilter.type = 'lowpass';
    masterFilter.frequency.value = NORMAL_CUTOFF_HZ;
    masterFilter.Q.value = 0.7;

    const musicGain = ctx.createGain();
    const ambientGain = ctx.createGain();
    const sfxGain = ctx.createGain();
    const reverbSend = ctx.createGain();
    reverbSend.gain.value = REVERB_SEND_LEVEL;

    const convolver = ctx.createConvolver();
    convolver.buffer = createCaveImpulseResponse(ctx, 1.4, 1800);

    // Dry mix routing
    musicGain.connect(masterGain);
    ambientGain.connect(masterGain);
    sfxGain.connect(masterGain);

    // Warm cave reverb send for music + ambience
    musicGain.connect(reverbSend);
    ambientGain.connect(reverbSend);
    reverbSend.connect(convolver);
    convolver.connect(masterGain);

    // Master focus/pause lowpass filter into destination
    masterGain.connect(masterFilter);
    masterFilter.connect(ctx.destination);

    const noiseBuffer = createNoiseLoopBuffer(ctx, 2.0);
    const caveAirBed = startCaveAirBed(ctx, ambientGain, noiseBuffer, BASE_CAVE_AIR_GAIN, 220);

    this.masterGain = masterGain;
    this.masterFilter = masterFilter;
    this.musicGain = musicGain;
    this.ambientGain = ambientGain;
    this.sfxGain = sfxGain;
    this.reverbSend = reverbSend;
    this.convolver = convolver;
    this.noiseBuffer = noiseBuffer;
    this.caveAirBed = caveAirBed;

    this.applyBusGains(true);
  }

  private canPlayAudio(): boolean {
    return Boolean(
      this.ctx &&
        this.unlocked &&
        !this.tabHidden &&
        !this.prefs.muted &&
        this.ctx.state === 'running'
    );
  }

  private applyBusGains(immediate: boolean): void {
    if (
      !this.ctx ||
      !this.masterGain ||
      !this.masterFilter ||
      !this.musicGain ||
      !this.ambientGain ||
      !this.sfxGain
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const t = this.target;
    const masterVal = this.prefs.muted ? 0 : this.prefs.masterVolume;
    const musicVal = this.prefs.musicVolume * (t?.musicGainFactor ?? 1);
    const ambientVal = this.prefs.ambientVolume * (t?.ambientGainFactor ?? 1);
    const sfxVal = this.prefs.muted ? 0 : 0.85;
    const cutoffVal = t?.masterCutoffHz ?? NORMAL_CUTOFF_HZ;
    const airVal = t?.caveAirGain ?? BASE_CAVE_AIR_GAIN;

    if (immediate) {
      this.masterGain.gain.setValueAtTime(masterVal, now);
      this.musicGain.gain.setValueAtTime(musicVal, now);
      this.ambientGain.gain.setValueAtTime(ambientVal, now);
      this.sfxGain.gain.setValueAtTime(sfxVal, now);
      this.masterFilter.frequency.setValueAtTime(cutoffVal, now);
      if (this.caveAirBed) {
        this.caveAirBed.gain.gain.setValueAtTime(airVal, now);
      }
      return;
    }

    this.masterGain.gain.setTargetAtTime(masterVal, now, RAMP_TIME_CONSTANT_SEC);
    this.musicGain.gain.setTargetAtTime(musicVal, now, RAMP_TIME_CONSTANT_SEC);
    this.ambientGain.gain.setTargetAtTime(ambientVal, now, RAMP_TIME_CONSTANT_SEC);
    this.sfxGain.gain.setTargetAtTime(sfxVal, now, RAMP_TIME_CONSTANT_SEC);
    this.masterFilter.frequency.setTargetAtTime(cutoffVal, now, RAMP_TIME_CONSTANT_SEC);
    if (this.caveAirBed) {
      this.caveAirBed.gain.gain.setTargetAtTime(airVal, now, RAMP_TIME_CONSTANT_SEC);
    }
    if (this.reverbSend && this.convolver) {
      this.reverbSend.gain.setTargetAtTime(REVERB_SEND_LEVEL, now, RAMP_TIME_CONSTANT_SEC);
    }
  }

  private stepSchedulers(dtSec: number, target: SoundscapeTarget): void {
    if (!this.ctx || !this.musicGain || !this.ambientGain) return;

    // 1. Procedural pentatonic music engine (constant real-time tempo regardless of 1x/2x)
    if (target.musicActive) {
      this.musicCountdownSec -= dtSec;
      if (this.musicCountdownSec <= 0) {
        this.playNextPentatonicNote(target);
        const span = Math.max(0.1, target.noteIntervalMaxSec - target.noteIntervalMinSec);
        this.musicCountdownSec = target.noteIntervalMinSec + Math.random() * span;
      }
    }

    // 2. Ember crackle pops (lit fire_pits in cave, or advancing fire in intro)
    if (target.emberIntensity > 0 && this.noiseBuffer) {
      this.emberCountdownSec -= dtSec;
      if (this.emberCountdownSec <= 0) {
        playEmberCrackle(this.ctx, this.ambientGain, this.noiseBuffer, target.emberIntensity);
        const baseCooldown = 0.65 - target.emberIntensity * 0.42; // ~0.65s -> ~0.23s
        const jitter = 0.4 + Math.random() * 1.4;
        this.emberCountdownSec = Math.max(0.08, baseCooldown * jitter);
      }
    }

    // 3. Water drips (excavated chambers + water pockets)
    if (target.dripRatePerSec > 0) {
      this.dripCountdownSec -= dtSec;
      if (this.dripCountdownSec <= 0) {
        playWaterDrip(this.ctx, this.ambientGain, 0.045 + Math.random() * 0.025);
        const meanSec = 1 / target.dripRatePerSec;
        this.dripCountdownSec = Math.max(0.7, meanSec * (0.55 + Math.random() * 0.9));
      }
    }

    // 4. Critter / hatchling chirps
    if (target.chirpRatePerSec > 0) {
      this.chirpCountdownSec -= dtSec;
      if (this.chirpCountdownSec <= 0) {
        const isHatchling = Math.random() < target.hatchlingChirpChance;
        playCritterChirp(this.ctx, this.ambientGain, isHatchling, isHatchling ? 0.048 : 0.04);
        const meanSec = 1 / target.chirpRatePerSec;
        this.chirpCountdownSec = Math.max(1.2, meanSec * (0.6 + Math.random() * 0.85));
      }
    }
  }

  private playNextPentatonicNote(target: SoundscapeTarget): void {
    if (!this.ctx || !this.musicGain) return;

    const isMinor = target.scale === 'minor';
    const scale = isMinor ? A_MINOR_PENTATONIC_HZ : C_MAJOR_PENTATONIC_HZ;
    const stepChoices = [-2, -1, 1, 2];
    const delta = stepChoices[Math.floor(Math.random() * stepChoices.length)];

    let idx = isMinor ? this.minorWalkIndex : this.majorWalkIndex;
    idx += delta;
    if (idx < 0) idx = Math.min(scale.length - 1, Math.abs(idx));
    if (idx >= scale.length) idx = Math.max(0, scale.length - 2 - (idx - scale.length));

    if (isMinor) {
      this.minorWalkIndex = idx;
    } else {
      this.majorWalkIndex = idx;
    }

    const freq = scale[idx];
    const addBass = Math.random() < 0.3;
    const volume = target.mode === 'title' ? 0.1 : isMinor ? 0.12 : 0.135;

    playPluckNote(this.ctx, this.musicGain, freq, {
      volume,
      attackSec: 0.05,
      releaseSec: 1.8 + Math.random() * 0.8,
      filterCutoffHz: isMinor ? 760 + Math.random() * 200 : 820 + Math.random() * 280,
      addBass
    });
  }
}

export const audioManager = new AudioManager();
