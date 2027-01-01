import {
  JOB_BOARD_POLL_INTERVAL_TICKS,
  NOTION_SPARK_INTERVAL_TICKS,
  TICKS_PER_DAY,
  TICKS_PER_SECOND_1X
} from '../data/constants';
import { GameState } from '../types/state';
import { stepBreedingAndSexCycles } from './breeding';
import { stepCaveEnvironment } from './environment';
import { stepEggIncubation, stepHatchlingMaturation } from './incubation';
import { sanitizeColonyInvariants } from './invariants';
import { stepJobBoardAssignments } from './jobs';
import { stepPassiveCaveLogistics } from './logistics';
import { stepActiveMissions } from './missions';
import { stepCritterNeedsAndWork } from './needs';
import { stepActiveRaids } from './raids';
import { stepNotionSparking } from './progression';
import { syncCaveStockpiles } from './resources';
import { stepTutorialMilestones } from './tutorial';

/**
 * Advances the simulation by exactly 1 fixed tick.
 * Mutates `state` in-place while keeping `state` 100% plain JSON-serializable.
 */
export function stepSimulation(state: GameState): void {
  if (state.phase !== 'playing') return;

  state.tick += 1;

  // Day rollover check
  const nextDay = Math.floor(state.tick / TICKS_PER_DAY) + 1;
  if (nextDay > state.day) {
    state.day = nextDay;
    for (const cave of Object.values(state.caves)) {
      cave.foodLedger.producedToday = 0;
      cave.foodLedger.consumedToday = 0;
      cave.foodLedger.spoiledToday = 0;
    }
  }

  for (const cave of Object.values(state.caves)) {
    stepPassiveCaveLogistics(state, cave);
  }

  // 1Hz Colony Job Board polling for unpinned Free-Agent critters & low-food auto-foraging
  if (state.tick % JOB_BOARD_POLL_INTERVAL_TICKS === 0) {
    sanitizeColonyInvariants(state);
    stepJobBoardAssignments(state);
  }

  stepActiveMissions(state);
  stepActiveRaids(state);
  stepCritterNeedsAndWork(state);
  stepBreedingAndSexCycles(state);
  stepEggIncubation(state);
  stepHatchlingMaturation(state);

  // Periodic contextual Notion sparking pass
  if (state.tick % NOTION_SPARK_INTERVAL_TICKS === 0) {
    stepNotionSparking(state);
  }

  // 1Hz (once every 10 ticks) environmental propagation pass
  if (state.tick % TICKS_PER_SECOND_1X === 0) {
    for (const cave of Object.values(state.caves)) {
      stepCaveEnvironment(cave);
    }
  }

  for (const cave of Object.values(state.caves)) {
    syncCaveStockpiles(cave, state.critters);
  }

  stepTutorialMilestones(state);
}

export function stepSimulationMany(state: GameState, ticks: number): void {
  for (let i = 0; i < ticks; i++) {
    stepSimulation(state);
    if (state.phase !== 'playing') break;
  }
}
