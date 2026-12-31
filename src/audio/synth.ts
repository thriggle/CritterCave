/**
 * Pure Web Audio procedural synthesis primitives for Critter Cave.
 * Zero external audio assets; safe to import in headless/Node environments
 * (functions only touch Web Audio nodes when given a live AudioContext).
 */

/** C Major Pentatonic across two octaves (C4, D4, E4, G4, A4, C5, D5, E5) */
export const C_MAJOR_PENTATONIC_HZ: readonly number[] = [
  261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25
];

/** Sparse lower-register A Minor Pentatonic (A2, C3, D3, E3, G3) */
export const A_MINOR_PENTATONIC_HZ: readonly number[] = [
  110.0, 130.81, 146.83, 164.81, 196.0
];

export interface PluckNoteOptions {
  volume?: number;
  attackSec?: number;
  releaseSec?: number;
  filterCutoffHz?: number;
  addBass?: boolean;
  bassVolume?: number;
  startOffsetSec?: number;
}

export interface AmbientBedHandle {
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  gain: GainNode;
}

/**
 * Generates a procedural stereo cave impulse-response buffer:
 * white noise * (1 - t / duration)^3, lightly one-pole low-passed around ~1800 Hz.
 */
export function createCaveImpulseResponse(
  ctx: AudioContext,
  durationSec = 1.4,
  lowpassHz = 1800
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * Math.max(100, lowpassHz));
  const alpha = dt / (rc + dt);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let prev = 0;
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, 3);
      const raw = (Math.random() * 2 - 1) * env;
      prev = prev + alpha * (raw - prev);
      data[i] = prev;
    }
  }
  return buffer;
}

/**
 * Generates a reusable looping mono white-noise buffer (default 2s).
 */
export function createNoiseLoopBuffer(
  ctx: AudioContext,
  durationSec = 2.0
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/**
 * Starts the continuous low-passed cave air / hearth bed loop.
 */
export function startCaveAirBed(
  ctx: AudioContext,
  destination: AudioNode,
  noiseBuffer: AudioBuffer,
  initialGain = 0.025,
  cutoffHz = 220
): AmbientBedHandle {
  const source = ctx.createBufferSource();
  source.buffer = noiseBuffer;
  source.loop = true;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = cutoffHz;
  filter.Q.value = 0.7;

  const gain = ctx.createGain();
  gain.gain.value = initialGain;

  source.connect(filter);
  filter.connect(gain);
  gain.connect(destination);
  source.start();

  return { source, filter, gain };
}

/**
 * Plays a relaxed pentatonic triangle pluck routed through a warm lowpass filter
 * with soft ADSR envelope and optional quiet sub-octave root/fifth bass pluck.
 */
export function playPluckNote(
  ctx: AudioContext,
  destination: AudioNode,
  freqHz: number,
  options: PluckNoteOptions = {}
): void {
  const now = ctx.currentTime + (options.startOffsetSec ?? 0);
  const volume = options.volume ?? 0.14;
  const attackSec = options.attackSec ?? 0.05;
  const releaseSec = options.releaseSec ?? 1.8 + Math.random() * 0.8;
  const filterCutoffHz = options.filterCutoffHz ?? 800 + Math.random() * 300;

  spawnTrianglePluckVoice(ctx, destination, freqHz, now, volume, attackSec, releaseSec, filterCutoffHz);

  if (options.addBass) {
    const bassFreq = Math.max(55, freqHz * 0.5);
    const bassVol = options.bassVolume ?? volume * 0.42;
    spawnTrianglePluckVoice(
      ctx,
      destination,
      bassFreq,
      now,
      bassVol,
      attackSec + 0.01,
      releaseSec * 1.1,
      Math.min(650, filterCutoffHz * 0.75)
    );
  }
}

function spawnTrianglePluckVoice(
  ctx: AudioContext,
  destination: AudioNode,
  freqHz: number,
  startTime: number,
  peakGain: number,
  attackSec: number,
  releaseSec: number,
  cutoffHz: number
): void {
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(freqHz, startTime);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(cutoffHz, startTime);
  filter.Q.value = 0.6;

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), startTime + attackSec);
  env.gain.exponentialRampToValueAtTime(0.0001, startTime + attackSec + releaseSec);

  osc.connect(filter);
  filter.connect(env);
  env.connect(destination);

  osc.start(startTime);
  osc.stop(startTime + attackSec + releaseSec + 0.04);
}

/**
 * Plays a short bandpass-filtered noise pop (1200-2400 Hz, ~15ms) for hearth/fire crackle.
 */
export function playEmberCrackle(
  ctx: AudioContext,
  destination: AudioNode,
  noiseBuffer: AudioBuffer,
  intensity = 0.5
): void {
  const now = ctx.currentTime;
  const durationSec = 0.015;
  const offset = Math.random() * Math.max(0.05, noiseBuffer.duration - 0.05);

  const source = ctx.createBufferSource();
  source.buffer = noiseBuffer;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1200 + Math.random() * 1200, now);
  filter.Q.value = 2.6 + Math.random() * 1.4;

  const env = ctx.createGain();
  const peak = Math.max(0.005, Math.min(0.22, 0.04 + intensity * 0.14));
  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(peak, now + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  source.connect(filter);
  filter.connect(env);
  env.connect(destination);

  source.start(now, offset, durationSec + 0.01);
}

/**
 * Plays a delicate cavern water drip: upward sine sweep (350-550 Hz -> 2.4x over 0.08s),
 * fast decay (0.12s).
 */
export function playWaterDrip(
  ctx: AudioContext,
  destination: AudioNode,
  volume = 0.055
): void {
  const now = ctx.currentTime;
  const baseFreq = 350 + Math.random() * 200;

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(baseFreq, now);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 2.4, now + 0.08);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, volume), now + 0.006);
  env.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

  osc.connect(env);
  env.connect(destination);

  osc.start(now);
  osc.stop(now + 0.14);
}

/**
 * Plays a quick sine pitch-bend critter chirp (base -> 1.45x -> 1.1x over 0.12s).
 * Adults chirp around 650-850 Hz; hatchlings chirp around 1050-1350 Hz.
 */
export function playCritterChirp(
  ctx: AudioContext,
  destination: AudioNode,
  isHatchling: boolean,
  volume = 0.05
): void {
  const now = ctx.currentTime;
  const baseFreq = isHatchling
    ? 1050 + Math.random() * 300
    : 650 + Math.random() * 200;

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(baseFreq, now);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.45, now + 0.055);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.1, now + 0.12);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, volume), now + 0.014);
  env.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

  osc.connect(env);
  env.connect(destination);

  osc.start(now);
  osc.stop(now + 0.15);
}

/**
 * Warm two-note ascending fifth chime (C5 -> G5, soft sine) for Notions/Ideas/Facts.
 */
export function playDiscoveryChime(
  ctx: AudioContext,
  destination: AudioNode,
  volume = 0.14,
  startOffsetSec = 0
): void {
  const notes = [523.25, 783.99]; // C5, G5
  notes.forEach((freq, idx) => {
    const start = ctx.currentTime + startOffsetSec + idx * 0.14;
    spawnChimeTone(ctx, destination, freq, start, volume, 0.02, 0.65);
  });
}

/**
 * Cute three-note arpeggio (E5 -> G5 -> C6) for egg hatching.
 */
export function playHatchChime(
  ctx: AudioContext,
  destination: AudioNode,
  volume = 0.15,
  startOffsetSec = 0
): void {
  const notes = [659.25, 783.99, 1046.5]; // E5, G5, C6
  notes.forEach((freq, idx) => {
    const start = ctx.currentTime + startOffsetSec + idx * 0.1;
    spawnChimeTone(ctx, destination, freq, start, volume, 0.015, 0.55);
  });
}

/**
 * Subtle wooden marimba tap (sine 300 Hz -> 180 Hz, 0.04s) for UI clicks and dig confirms.
 */
export function playUiTap(
  ctx: AudioContext,
  destination: AudioNode,
  volume = 0.09
): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(300, now);
  osc.frequency.exponentialRampToValueAtTime(180, now + 0.04);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, volume), now + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);

  osc.connect(env);
  env.connect(destination);

  osc.start(now);
  osc.stop(now + 0.065);
}

/**
 * Single gentle descending resolving chord for Game Over.
 */
export function playGameOverChord(
  ctx: AudioContext,
  destination: AudioNode,
  volume = 0.13
): void {
  const now = ctx.currentTime;
  const notes = [329.63, 261.63, 220.0, 110.0]; // E4 -> C4 -> A3 -> A2
  notes.forEach((freq, idx) => {
    const start = now + idx * 0.16;
    spawnTrianglePluckVoice(ctx, destination, freq, start, volume * (idx === 3 ? 0.65 : 0.8), 0.06, 3.2, 900);
  });
}

function spawnChimeTone(
  ctx: AudioContext,
  destination: AudioNode,
  freqHz: number,
  startTime: number,
  peakGain: number,
  attackSec: number,
  releaseSec: number
): void {
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freqHz, startTime);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), startTime + attackSec);
  env.gain.exponentialRampToValueAtTime(0.0001, startTime + attackSec + releaseSec);

  osc.connect(env);
  env.connect(destination);

  osc.start(startTime);
  osc.stop(startTime + attackSec + releaseSec + 0.04);
}
