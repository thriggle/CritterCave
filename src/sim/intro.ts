import {
  DEFAULT_INTRO_CARRY_CAPACITY,
  DEFAULT_INTRO_MAX_TURNS,
  DEFAULT_INTRO_QUICKSTART_POINTS,
  EMERGENCY_ESCAPE_SINGE_DAMAGE,
  INTRO_TRAVEL_PROGRESS_PER_SECOND
} from '../data/constants';
import {
  createBurningVillageGraph,
  getIntroLootPointCost,
  INTRO_LOOT_CATALOG
} from '../data/introMap';
import { BASELINE_DAY1_FACTS } from '../data/progression';
import {
  Cave,
  GameState,
  IntroLootId,
  IntroNode,
  IntroState
} from '../types/state';
import { initializeDay1CaveState } from './factory';
import { Point2D } from './graph';
import { sumFoodCount, sumTreasureCount } from './resources';
import { nextInt } from './rng';

export function getIntroNeighbors(intro: IntroState, nodeId: string): string[] {
  const neighbors: string[] = [];
  for (const edge of intro.edges) {
    if (edge.fromId === nodeId) neighbors.push(edge.toId);
    else if (edge.toId === nodeId) neighbors.push(edge.fromId);
  }
  return neighbors;
}

function getExitNodeId(intro: IntroState): string {
  const exit = Object.values(intro.nodes).find((n) => n.isExit);
  return exit ? exit.id : intro.playerNodeId;
}

function computeNextFireFrontier(intro: IntroState): string[] {
  const burned = new Set(intro.burnedNodeIds);
  const exitId = getExitNodeId(intro);
  const candidates = new Set<string>();

  // Before south_watch ignites on turn 1 in the Burning Village, include it as the immediate spark target
  if (
    intro.setting === 'burning_village' &&
    intro.nodes['south_watch'] &&
    !burned.has('south_watch')
  ) {
    return ['south_watch'];
  }

  for (const burnedId of burned) {
    for (const neighborId of getIntroNeighbors(intro, burnedId)) {
      if (burned.has(neighborId)) continue;
      if (neighborId === exitId) continue;
      candidates.add(neighborId);
    }
  }

  // Sort deterministically by proximity to the initial breach (left-to-right / outer-to-inner)
  // and mark the single most endangered node as the imminent next-turn ignition target.
  const exitPos = intro.nodes[exitId]?.pos ?? { x: 1000, y: 200 };
  const sorted = Array.from(candidates).sort((a, b) => {
    const na = intro.nodes[a];
    const nb = intro.nodes[b];
    const da = Math.hypot(na.pos.x - exitPos.x, na.pos.y - exitPos.y);
    const db = Math.hypot(nb.pos.x - exitPos.x, nb.pos.y - exitPos.y);
    return db - da; // Furthest from exit burns first
  });

  return sorted.slice(0, 1);
}

export function hasSafePathToExit(intro: IntroState, fromNodeId = intro.playerNodeId): boolean {
  const exitId = getExitNodeId(intro);
  if (fromNodeId === exitId) return true;
  const burned = new Set(intro.burnedNodeIds);
  if (burned.has(fromNodeId)) return false;

  const visited = new Set<string>([fromNodeId]);
  const queue: string[] = [fromNodeId];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of getIntroNeighbors(intro, cur)) {
      if (visited.has(next) || burned.has(next)) continue;
      if (next === exitId) return true;
      visited.add(next);
      queue.push(next);
    }
  }
  return false;
}

export function startBurningVillageIntro(baseState: GameState): GameState {
  const graph = createBurningVillageGraph();
  const intro: IntroState = {
    setting: 'burning_village',
    sourceCaveName: null,
    retainedAncestralFact: null,
    turn: 0,
    maxTurns: DEFAULT_INTRO_MAX_TURNS,
    playerNodeId: graph.playerStartNodeId,
    movingToNodeId: null,
    travelProgress: 0,
    carryCapacity: DEFAULT_INTRO_CARRY_CAPACITY,
    usedSlots: 0,
    collectedItems: [],
    rescuedCritters: 0,
    singeDamage: 0,
    emergencyEscaped: false,
    statusMessage:
      'Raiders have torched the outer palisade! Grab what your tribe needs and flee to the mountain.',
    fireFrontierNodeIds: [],
    burnedNodeIds: [...graph.initialFireNodeIds],
    enemyDistance: DEFAULT_INTRO_MAX_TURNS,
    nodes: graph.nodes,
    edges: graph.edges
  };
  intro.fireFrontierNodeIds = computeNextFireFrontier(intro);

  return {
    ...baseState,
    phase: 'intro',
    intro
  };
}

/**
 * "...or is it?" Generational Escape:
 * Converts the player's fallen cave graph (`chambers` + `connections` + `'SURFACE'`)
 * into a tactical collapse/raider evacuation puzzle seeded directly from what the fallen cave had.
 */
export function startFallenCaveEscapeIntro(fallenState: GameState): GameState {
  const fallenCave: Cave | undefined = fallenState.caves[fallenState.activeCaveId];
  if (!fallenCave) {
    return startBurningVillageIntro(fallenState);
  }

  // Pick 1 random non-baseline unlocked Fact from the fallen tribe as Ancestral Memory
  const nonBaselineFacts = fallenState.progression.facts.filter(
    (f) => !BASELINE_DAY1_FACTS.includes(f)
  );
  const retainedAncestralFact =
    nonBaselineFacts.length > 0
      ? nonBaselineFacts[nextInt(fallenState, 0, nonBaselineFacts.length - 1)]
      : null;

  // Build IntroNode graph from the fallen cave's excavated chambers + 'SURFACE'
  const excavated = Object.values(fallenCave.chambers).filter((c) => c.excavated);
  const nodes: Record<string, IntroNode> = {};
  const edges: Array<{ fromId: string; toId: string }> = [];

  nodes['SURFACE'] = {
    id: 'SURFACE',
    name: 'Escape Cave Mouth',
    description: 'Slip past the collapsing ridge to found a new sanctuary elsewhere on the mountain!',
    pos: { ...fallenCave.surfacePos },
    isStart: false,
    isExit: true,
    loot: null,
    lootClaimed: false
  };

  for (const ch of excavated) {
    nodes[ch.id] = {
      id: ch.id,
      name: ch.name,
      description: 'Echoing dust and falling gravel shake this abandoned chamber.',
      pos: { ...ch.pos },
      isStart: false,
      isExit: false,
      loot: null,
      lootClaimed: false
    };
  }

  for (const conn of Object.values(fallenCave.connections)) {
    if (nodes[conn.fromId] && nodes[conn.toId]) {
      edges.push({ fromId: conn.fromId, toId: conn.toId });
    }
  }

  // Determine available heirloom loot strictly from what the fallen cave actually possessed
  const candidateLoot: Array<{ loot: IntroLootId; preferredChamberId: string | null }> = [];

  const grubFarmChamber = excavated.find((c) => c.slots.some((s) => s.component === 'grub_farm'));
  if (grubFarmChamber || sumFoodCount(fallenCave.stockpiles) >= 6) {
    candidateLoot.push({
      loot: 'grub_spores',
      preferredChamberId: grubFarmChamber?.id ?? null
    });
  }

  const firePitChamber = excavated.find((c) => c.slots.some((s) => s.component === 'fire_pit'));
  if (firePitChamber) {
    candidateLoot.push({
      loot: 'ember_jar',
      preferredChamberId: firePitChamber.id
    });
  }

  const hordeChamber = excavated.find((c) => c.slots.some((s) => s.component === 'treasure_horde'));
  if (hordeChamber || sumTreasureCount(fallenCave.stockpiles) > 0) {
    candidateLoot.push({
      loot: 'shiny_trinkets',
      preferredChamberId: hordeChamber?.id ?? null
    });
  }

  const caveEggs = Object.values(fallenState.eggs).filter((e) => e.caveId === fallenCave.id);
  const eggNestChamber = excavated.find((c) => c.slots.some((s) => s.component === 'egg_nest'));
  if (caveEggs.length >= 1 || eggNestChamber) {
    candidateLoot.push({
      loot: 'extra_eggs',
      preferredChamberId: eggNestChamber?.id ?? caveEggs[0]?.chamberId ?? null
    });
  }

  const hasTablet = Object.values(fallenState.progression.tablets).some((t) => t.found);
  const workshopChamber = excavated.find((c) =>
    c.slots.some((s) => s.component === 'shaman_workshop')
  );
  if (hasTablet || workshopChamber) {
    candidateLoot.push({
      loot: 'draconic_tablet',
      preferredChamberId: workshopChamber?.id ?? null
    });
  }

  const inscribedTablets = fallenCave.inscribedTablets ?? [];
  const clayworksChamber = excavated.find((c) =>
    c.slots.some((s) => s.component === 'clayworks')
  );
  const retainedInscribedFacts: string[] = [];
  if (inscribedTablets.length > 0) {
    for (const tab of inscribedTablets) {
      if (
        tab.factId &&
        tab.factId !== retainedAncestralFact &&
        !retainedInscribedFacts.includes(tab.factId)
      ) {
        retainedInscribedFacts.push(tab.factId);
      }
    }
    candidateLoot.push({
      loot: 'inscribed_tablet',
      preferredChamberId: clayworksChamber?.id ?? workshopChamber?.id ?? null
    });
  }

  const denChamber = excavated.find((c) => c.slots.some((s) => s.component === 'den'));
  if (denChamber || excavated.length >= 3) {
    candidateLoot.push({
      loot: 'trapped_critter',
      preferredChamberId: denChamber?.id ?? null
    });
  }

  // If the fallen cave died very early with <= 2 excavated chambers, attach crumbling side fissures
  // so the escape graph still offers meaningful tactical movement before reaching SURFACE.
  const baseChamberId = excavated[0]?.id ?? 'chamber_starter';
  if (excavated.length <= 2) {
    const extraNodes: IntroNode[] = [
      {
        id: 'collapse_deep',
        name: 'Collapsing Lower Shaft',
        description: 'Cracking bedrock groans beneath the old hollow!',
        pos: { x: 560, y: 510 },
        isStart: false,
        isExit: false,
        loot: null,
        lootClaimed: false
      },
      {
        id: 'rubble_nook',
        name: 'Dusty Cache Alcove',
        description: 'Scraps from the old warren lie half-buried in scree.',
        pos: { x: 485, y: 375 },
        isStart: true,
        isExit: false,
        loot: null,
        lootClaimed: false
      },
      {
        id: 'upper_ledge',
        name: 'Cracked Chimney Ledge',
        description: 'Daylight glimmers just beyond the shifting boulders.',
        pos: { x: 325, y: 215 },
        isStart: false,
        isExit: false,
        loot: null,
        lootClaimed: false
      }
    ];
    for (const en of extraNodes) nodes[en.id] = en;
    edges.push(
      { fromId: 'collapse_deep', toId: 'rubble_nook' },
      { fromId: 'rubble_nook', toId: baseChamberId },
      { fromId: 'rubble_nook', toId: 'upper_ledge' },
      { fromId: 'upper_ledge', toId: 'SURFACE' }
    );
  }

  // Pick threat origin (furthest node from SURFACE) and survivor start node (mid-way)
  const nonExitNodes = Object.values(nodes).filter((n) => !n.isExit);
  nonExitNodes.sort((a, b) => {
    const da = Math.hypot(a.pos.x - fallenCave.surfacePos.x, a.pos.y - fallenCave.surfacePos.y);
    const db = Math.hypot(b.pos.x - fallenCave.surfacePos.x, b.pos.y - fallenCave.surfacePos.y);
    return db - da;
  });

  const collapseOrigin = nonExitNodes[0];
  const playerStart = nonExitNodes[Math.min(1, nonExitNodes.length - 1)];
  for (const n of Object.values(nodes)) n.isStart = n.id === playerStart.id;

  // Assign heirloom loot to unburned non-exit nodes
  const lootableNodes = nonExitNodes.filter((n) => n.id !== collapseOrigin.id || nonExitNodes.length === 1);
  for (const item of candidateLoot) {
    let targetNode =
      item.preferredChamberId &&
      nodes[item.preferredChamberId] &&
      nodes[item.preferredChamberId].id !== collapseOrigin.id &&
      !nodes[item.preferredChamberId].loot
        ? nodes[item.preferredChamberId]
        : lootableNodes.find((n) => !n.loot);
    if (targetNode) {
      targetNode.loot = item.loot;
    }
  }

  const initialBurned = nonExitNodes.length > 1 ? [collapseOrigin.id] : [];
  const intro: IntroState = {
    setting: 'fallen_cave',
    sourceCaveName: fallenCave.name,
    retainedAncestralFact,
    retainedInscribedFacts,
    turn: 0,
    maxTurns: DEFAULT_INTRO_MAX_TURNS,
    playerNodeId: playerStart.id,
    movingToNodeId: null,
    travelProgress: 0,
    carryCapacity: DEFAULT_INTRO_CARRY_CAPACITY,
    usedSlots: 0,
    collectedItems: [],
    rescuedCritters: 0,
    singeDamage: 0,
    emergencyEscaped: false,
    statusMessage: `From the shadows of ${fallenCave.name}, a lone Shaman emerges clutching one hidden egg as the roof begins to cave in!`,
    fireFrontierNodeIds: [],
    burnedNodeIds: initialBurned,
    enemyDistance: DEFAULT_INTRO_MAX_TURNS,
    nodes,
    edges
  };
  intro.fireFrontierNodeIds = computeNextFireFrontier(intro);

  return {
    ...fallenState,
    phase: 'intro',
    lineage: {
      generation: fallenState.lineage.generation + 1,
      ancestralFacts: [...fallenState.lineage.ancestralFacts],
      previousCaveNames: [...fallenState.lineage.previousCaveNames, fallenCave.name]
    },
    intro
  };
}

export function startQuickStartDay1(
  baseState: GameState,
  selectedLoot: IntroLootId[]
): { ok: true; state: GameState } | { ok: false; error: string } {
  let points = 0;
  let rescued = 0;
  for (const id of selectedLoot) {
    const def = INTRO_LOOT_CATALOG[id];
    points += getIntroLootPointCost(def);
    if (id === 'trapped_critter') rescued += 1;
  }

  if (points > DEFAULT_INTRO_QUICKSTART_POINTS) {
    return {
      ok: false,
      error: `Selected items require ${points} points (limit is ${DEFAULT_INTRO_QUICKSTART_POINTS}).`
    };
  }

  const nextState = initializeDay1CaveState(baseState, {
    collectedItems: selectedLoot,
    rescuedCritters: rescued,
    singeDamage: 0,
    emergencyEscaped: false
  });
  return { ok: true, state: nextState };
}

export function completeIntroToDay1(
  state: GameState,
  emergencyEscaped: boolean
): GameState {
  const intro = state.intro;
  if (!intro) return state;

  const finalItems = [...intro.collectedItems];
  if (emergencyEscaped && finalItems.length > 0) {
    // Drop the last-grabbed non-critter item during the frantic scramble
    for (let i = finalItems.length - 1; i >= 0; i--) {
      if (finalItems[i] !== 'trapped_critter') {
        finalItems.splice(i, 1);
        break;
      }
    }
  }

  const carriedInscribedFacts = finalItems.includes('inscribed_tablet')
    ? [...(intro.retainedInscribedFacts ?? [])]
    : [];

  return initializeDay1CaveState(state, {
    collectedItems: finalItems,
    rescuedCritters: intro.rescuedCritters,
    singeDamage: emergencyEscaped ? EMERGENCY_ESCAPE_SINGE_DAMAGE : 0,
    emergencyEscaped,
    lineage: state.lineage,
    retainedAncestralFact: intro.retainedAncestralFact,
    retainedInscribedFacts: carriedInscribedFacts
  });
}

function advanceOneIntroTurn(intro: IntroState): void {
  intro.turn += 1;
  intro.enemyDistance = Math.max(0, intro.enemyDistance - 1);

  // Fire ignites a new frontier node on odd turns (1, 3, 5, 7); even turns (2, 4, 6, 8)
  // act as an ember-surge warning beat so 2-turn rescues (like Trapped Critter -> Draconic Tablet)
  // have a fair tactical window to escape ahead of the flames.
  if (intro.turn % 2 === 0) {
    intro.fireFrontierNodeIds = computeNextFireFrontier(intro);
    return;
  }

  const exitId = getExitNodeId(intro);
  const newlyBurned = intro.fireFrontierNodeIds.filter((id) => id !== exitId);
  for (const id of newlyBurned) {
    if (!intro.burnedNodeIds.includes(id)) {
      intro.burnedNodeIds.push(id);
    }
  }
  intro.fireFrontierNodeIds = computeNextFireFrontier(intro);
}

export function getIntroAvatarWorldPosition(
  intro: IntroState,
  progressOverride?: number
): Point2D | null {
  const fromNode = intro.nodes[intro.playerNodeId];
  if (!fromNode) return null;

  if (intro.movingToNodeId) {
    const toNode = intro.nodes[intro.movingToNodeId];
    if (toNode) {
      const rawT = progressOverride ?? intro.travelProgress ?? 0;
      const t = Math.max(0, Math.min(1, rawT));
      return {
        x: fromNode.pos.x + (toNode.pos.x - fromNode.pos.x) * t,
        y: fromNode.pos.y + (toNode.pos.y - fromNode.pos.y) * t
      };
    }
  }

  return { x: fromNode.pos.x, y: fromNode.pos.y };
}

export function canMoveIntroNode(intro: IntroState, targetNodeId: string): boolean {
  if (targetNodeId === intro.playerNodeId) return false;
  if (intro.burnedNodeIds.includes(targetNodeId)) return false;
  return getIntroNeighbors(intro, intro.playerNodeId).includes(targetNodeId);
}

export function performIntroMove(state: GameState, targetNodeId: string): GameState {
  const intro = state.intro;
  if (!intro || state.phase !== 'intro') return state;
  if (!canMoveIntroNode(intro, targetNodeId)) return state;

  const targetNode = intro.nodes[targetNodeId];
  intro.movingToNodeId = null;
  intro.travelProgress = 0;
  intro.playerNodeId = targetNodeId;
  advanceOneIntroTurn(intro);

  if (targetNode.isExit) {
    return completeIntroToDay1(state, false);
  }

  const playerEngulfed = intro.burnedNodeIds.includes(intro.playerNodeId);
  const outOfTurns = intro.turn >= intro.maxTurns;
  const pathCutOff = !hasSafePathToExit(intro);

  if (playerEngulfed || outOfTurns || pathCutOff) {
    return completeIntroToDay1(state, true);
  }

  intro.statusMessage = `Moved to ${targetNode.name} (${intro.maxTurns - intro.turn} turns left before cutoff).`;
  return state;
}

export function finishIntroMove(state: GameState): GameState {
  const intro = state.intro;
  if (!intro || state.phase !== 'intro' || !intro.movingToNodeId) return state;

  const targetId = intro.movingToNodeId;
  intro.movingToNodeId = null;
  intro.travelProgress = 0;
  return performIntroMove(state, targetId);
}

export function beginIntroMove(state: GameState, targetNodeId: string): GameState {
  const intro = state.intro;
  if (!intro || state.phase !== 'intro') return state;

  if (intro.movingToNodeId) {
    const inFlightTargetId = intro.movingToNodeId;
    const originId = intro.playerNodeId;

    if (targetNodeId === inFlightTargetId) {
      return finishIntroMove(state);
    }

    if (
      targetNodeId !== originId &&
      !intro.burnedNodeIds.includes(targetNodeId) &&
      getIntroNeighbors(intro, inFlightTargetId).includes(targetNodeId)
    ) {
      const arrivedState = finishIntroMove(state);
      if (arrivedState.phase !== 'intro' || !arrivedState.intro) {
        return arrivedState;
      }
      return beginIntroMove(arrivedState, targetNodeId);
    }

    return state;
  }

  if (!canMoveIntroNode(intro, targetNodeId)) return state;

  const targetNode = intro.nodes[targetNodeId];
  intro.movingToNodeId = targetNodeId;
  intro.travelProgress = 0;
  intro.statusMessage = `Moving to ${targetNode.name}...`;
  return state;
}

export function stepIntroTravel(
  state: GameState,
  dtSec: number
): { arrived: boolean; state: GameState } {
  const intro = state.intro;
  if (!intro || state.phase !== 'intro' || !intro.movingToNodeId) {
    return { arrived: false, state };
  }

  const nextProgress =
    (intro.travelProgress ?? 0) + Math.max(0, dtSec) * INTRO_TRAVEL_PROGRESS_PER_SECOND;
  if (nextProgress >= 1) {
    return { arrived: true, state: finishIntroMove(state) };
  }

  intro.travelProgress = nextProgress;
  return { arrived: false, state };
}

export function canGrabCurrentIntroLoot(
  intro: IntroState
): { ok: true; lootId: IntroLootId } | { ok: false; reason: string } {
  if (intro.movingToNodeId) {
    return { ok: false, reason: 'Moving along path...' };
  }
  const node = intro.nodes[intro.playerNodeId];
  if (!node || !node.loot || node.lootClaimed) {
    return { ok: false, reason: 'Nothing left to salvage here.' };
  }
  const def = INTRO_LOOT_CATALOG[node.loot];
  if (intro.usedSlots + def.slotCost > intro.carryCapacity) {
    return {
      ok: false,
      reason: `Needs ${def.slotCost} slot(s), only ${intro.carryCapacity - intro.usedSlots} free.`
    };
  }
  return { ok: true, lootId: node.loot };
}

export function performIntroGrab(state: GameState): GameState {
  const intro = state.intro;
  if (!intro || state.phase !== 'intro') return state;

  const check = canGrabCurrentIntroLoot(intro);
  if (!check.ok) {
    intro.statusMessage = check.reason;
    return state;
  }

  const node = intro.nodes[intro.playerNodeId];
  const def = INTRO_LOOT_CATALOG[check.lootId];

  node.lootClaimed = true;
  intro.usedSlots += def.slotCost;
  intro.collectedItems.push(check.lootId);
  if (check.lootId === 'trapped_critter') {
    intro.rescuedCritters += 1;
  }

  for (let step = 0; step < def.actionCost; step++) {
    advanceOneIntroTurn(intro);
    const playerEngulfed = intro.burnedNodeIds.includes(intro.playerNodeId);
    const outOfTurns = intro.turn >= intro.maxTurns;
    const pathCutOff = !hasSafePathToExit(intro);
    if (playerEngulfed || outOfTurns || pathCutOff) {
      return completeIntroToDay1(state, true);
    }
  }

  intro.statusMessage = `Grabbed ${def.name}! (${intro.maxTurns - intro.turn} turns left).`;
  return state;
}
