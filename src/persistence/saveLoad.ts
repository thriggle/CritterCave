import { AUTOSAVE_STORAGE_KEY, DEFAULT_MAX_NOTIONS, SAVE_VERSION } from '../data/constants';
import { AppPhase, GameState, SaveFile } from '../types/state';

export type SaveValidationResult =
  | { ok: true; saveFile: SaveFile }
  | { ok: false; error: string };

const VALID_PHASES: AppPhase[] = ['title', 'intro', 'playing', 'gameover'];

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

export function createSaveFile(state: GameState, nowIso?: string): SaveFile {
  const clonedState: GameState = JSON.parse(JSON.stringify(state));
  return {
    saveVersion: SAVE_VERSION,
    savedAt: nowIso ?? new Date().toISOString(),
    state: clonedState
  };
}

export function serializeSave(state: GameState, nowIso?: string): string {
  return JSON.stringify(createSaveFile(state, nowIso), null, 2);
}

export function validateSaveObject(raw: unknown): SaveValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Save data must be a JSON object.' };
  }

  if (!isFiniteNumber(raw.saveVersion)) {
    return { ok: false, error: 'Missing or invalid saveVersion.' };
  }

  if (raw.saveVersion !== SAVE_VERSION) {
    return {
      ok: false,
      error: `Unsupported saveVersion ${raw.saveVersion} (expected ${SAVE_VERSION}).`
    };
  }

  if (typeof raw.savedAt !== 'string' || raw.savedAt.length === 0) {
    return { ok: false, error: 'Missing or invalid savedAt timestamp.' };
  }

  const state = raw.state;
  if (!isPlainObject(state)) {
    return { ok: false, error: 'Save file is missing state object.' };
  }

  if (typeof state.phase !== 'string' || !VALID_PHASES.includes(state.phase as AppPhase)) {
    return { ok: false, error: `Invalid game phase: ${String(state.phase)}` };
  }

  if (!isFiniteNumber(state.tick) || state.tick < 0) {
    return { ok: false, error: 'Invalid state.tick.' };
  }

  if (!isFiniteNumber(state.day) || state.day < 1) {
    return { ok: false, error: 'Invalid state.day.' };
  }

  if (state.speed !== 0 && state.speed !== 1 && state.speed !== 2) {
    return { ok: false, error: 'Invalid state.speed (expected 0, 1, or 2).' };
  }

  if (state.activeView !== 'cave' && state.activeView !== 'world') {
    return { ok: false, error: 'Invalid state.activeView.' };
  }

  if (typeof state.activeCaveId !== 'string') {
    return { ok: false, error: 'Invalid state.activeCaveId.' };
  }

  if (
    !isPlainObject(state.caves) ||
    !isPlainObject(state.critters) ||
    !isPlainObject(state.eggs) ||
    !isPlainObject(state.missions) ||
    !isPlainObject(state.progression) ||
    !isPlainObject(state.world) ||
    !isPlainObject(state.lineage)
  ) {
    return { ok: false, error: 'Corrupted or missing core GameState entity maps.' };
  }

  if (state.raids !== undefined && !isPlainObject(state.raids)) {
    return { ok: false, error: 'Corrupted state.raids entity map.' };
  }

  if (!Array.isArray(state.pendingEvents) || !Array.isArray(state.eventLog)) {
    return { ok: false, error: 'Invalid pendingEvents or eventLog arrays.' };
  }

  if (state.phase === 'playing' && !isPlainObject(state.caves[state.activeCaveId])) {
    return {
      ok: false,
      error: `Active cave '${state.activeCaveId}' does not exist in state.caves.`
    };
  }

  for (const [caveId, cave] of Object.entries(state.caves)) {
    if (!isPlainObject(cave)) {
      return { ok: false, error: `Cave '${caveId}' is malformed.` };
    }
    if (
      !isPlainObject(cave.chambers) ||
      !isPlainObject(cave.connections) ||
      !isPlainObject(cave.pockets) ||
      !isPlainObject(cave.stockpiles)
    ) {
      return { ok: false, error: `Cave '${caveId}' is missing chambers, connections, or stockpiles.` };
    }
    for (const [chamberId, chamber] of Object.entries(cave.chambers)) {
      if (
        !isPlainObject(chamber) ||
        !isPlainObject(chamber.pos) ||
        !isFiniteNumber(chamber.pos.x) ||
        !isFiniteNumber(chamber.pos.y) ||
        !Array.isArray(chamber.slots)
      ) {
        return { ok: false, error: `Chamber '${chamberId}' is malformed.` };
      }
    }
    if (cave.notionTransfers !== undefined) {
      if (!Array.isArray(cave.notionTransfers)) {
        return { ok: false, error: `Cave '${caveId}' has malformed notionTransfers.` };
      }
      for (const transfer of cave.notionTransfers) {
        if (
          !isPlainObject(transfer) ||
          typeof transfer.id !== 'string' ||
          typeof transfer.workshopChamberId !== 'string' ||
          !isFiniteNumber(transfer.workshopSlotIndex) ||
          typeof transfer.shamanId !== 'string' ||
          typeof transfer.submitterId !== 'string' ||
          typeof transfer.notionInstanceId !== 'string' ||
          typeof transfer.defId !== 'string' ||
          !isFiniteNumber(transfer.progressTicks)
        ) {
          return { ok: false, error: `Cave '${caveId}' contains a malformed notionTransfer.` };
        }
      }
    }
  }

  for (const [critterId, critter] of Object.entries(state.critters)) {
    if (
      !isPlainObject(critter) ||
      (critter.sex !== 'male' && critter.sex !== 'female') ||
      !isPlainObject(critter.needs) ||
      !isFiniteNumber(critter.needs.hunger) ||
      !isFiniteNumber(critter.needs.energy) ||
      !isFiniteNumber(critter.needs.health) ||
      !isFiniteNumber(critter.size) ||
      !isPlainObject(critter.traits) ||
      !isPlainObject(critter.domainExperience) ||
      !isPlainObject(critter.equipment) ||
      !isPlainObject(critter.location) ||
      !isPlainObject(critter.assignment)
    ) {
      return { ok: false, error: `Critter '${critterId}' is malformed.` };
    }
    if (critter.notions !== undefined) {
      if (!Array.isArray(critter.notions)) {
        return { ok: false, error: `Critter '${critterId}' has malformed notions.` };
      }
      for (const notion of critter.notions) {
        if (
          !isPlainObject(notion) ||
          typeof notion.id !== 'string' ||
          typeof notion.defId !== 'string' ||
          !isFiniteNumber(notion.discoveredTick)
        ) {
          return { ok: false, error: `Critter '${critterId}' contains a malformed notion.` };
        }
      }
    }
    if (critter.maxNotions !== undefined && (!isFiniteNumber(critter.maxNotions) || critter.maxNotions < 1)) {
      return { ok: false, error: `Critter '${critterId}' has invalid maxNotions.` };
    }
    if (critter.birthTick !== undefined && (!isFiniteNumber(critter.birthTick) || critter.birthTick < 0)) {
      return { ok: false, error: `Critter '${critterId}' has invalid birthTick.` };
    }
  }

  const cleanClone: SaveFile = JSON.parse(JSON.stringify(raw));
  if (!isPlainObject(cleanClone.state.raids)) {
    cleanClone.state.raids = {};
  }
  for (const cave of Object.values(cleanClone.state.caves)) {
    if (!Array.isArray(cave.notionTransfers)) {
      cave.notionTransfers = [];
    }
    if (!Array.isArray(cave.inscribedTablets)) {
      cave.inscribedTablets = [];
    }
    if (typeof cave.revealedToOutsiders !== 'boolean') {
      cave.revealedToOutsiders = false;
    }
  }
  for (const critter of Object.values(cleanClone.state.critters)) {
    if (!Array.isArray(critter.notions)) {
      critter.notions = [];
    }
    if (typeof critter.maxNotions !== 'number' || !Number.isFinite(critter.maxNotions) || critter.maxNotions < 1) {
      critter.maxNotions = DEFAULT_MAX_NOTIONS;
    }
    if (typeof critter.birthTick !== 'number' || !Number.isFinite(critter.birthTick) || critter.birthTick < 0) {
      critter.birthTick = 0;
    }
  }
  return { ok: true, saveFile: cleanClone };
}

export function importSave(jsonText: string): SaveValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return { ok: false, error: `Failed to parse JSON: ${msg}` };
  }
  return validateSaveObject(parsed);
}

export function exportSave(state: GameState, nowIso?: string): string {
  return serializeSave(state, nowIso);
}

export function downloadSaveFile(state: GameState): void {
  const json = exportSave(state);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `critter-cave-gen${state.lineage.generation}-day${state.day}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function saveAutosave(state: GameState, storage?: Storage): string | null {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return null;
  try {
    const saveFile = createSaveFile(state);
    store.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(saveFile));
    return saveFile.savedAt;
  } catch {
    return null;
  }
}

export function loadAutosave(storage?: Storage): SaveValidationResult {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) {
    return { ok: false, error: 'Local storage is unavailable.' };
  }
  const raw = store.getItem(AUTOSAVE_STORAGE_KEY);
  if (!raw) {
    return { ok: false, error: 'No autosave found.' };
  }
  return importSave(raw);
}

export function hasAutosave(storage?: Storage): boolean {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return false;
  return Boolean(store.getItem(AUTOSAVE_STORAGE_KEY));
}
