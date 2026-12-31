import {
  ActiveTutorialPrompt,
  Cave,
  GameState,
  TutorialMilestoneId,
  TutorialState
} from '../types/state';
import { getItemCount, sumFoodCount } from './resources';

const TOTAL_TUTORIAL_STEPS = 5;

export function createInitialTutorialState(enabled = true): TutorialState {
  return {
    enabled,
    completedMilestones: [],
    activePrompt: null
  };
}

export function ensureTutorialState(state: GameState): TutorialState {
  if (!state.tutorial) {
    state.tutorial = createInitialTutorialState(state.lineage.generation === 1);
  }
  return state.tutorial;
}

function isDone(tut: TutorialState, id: TutorialMilestoneId): boolean {
  return tut.completedMilestones.includes(id);
}

function markDone(tut: TutorialState, id: TutorialMilestoneId): void {
  if (!tut.completedMilestones.includes(id)) {
    tut.completedMilestones.push(id);
  }
}

function triggerPrompt(tut: TutorialState, prompt: ActiveTutorialPrompt): void {
  markDone(tut, prompt.milestoneId);
  tut.activePrompt = prompt;
}

export function dismissActiveTutorialPrompt(state: GameState): void {
  const tut = ensureTutorialState(state);
  tut.activePrompt = null;
}

export function setTutorialEnabled(state: GameState, enabled: boolean): void {
  const tut = ensureTutorialState(state);
  tut.enabled = enabled;
  if (!enabled) {
    tut.activePrompt = null;
  }
}

function hasAnyPlayerRoomBuiltOrQueued(cave: Cave): boolean {
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    for (const s of ch.slots) {
      if (s.buildingComponent !== null) return true;
      if (s.component !== null && s.component !== 'makeshift_stash') return true;
    }
  }
  return false;
}

/**
 * Pure, zero-RNG evaluation of the 5 condition-triggered onboarding milestones.
 * Automatically skips milestones the player already accomplished on their own.
 */
export function stepTutorialMilestones(state: GameState): void {
  if (state.phase !== 'playing') return;
  const tut = ensureTutorialState(state);
  if (!tut.enabled || tut.activePrompt !== null) return;

  const cave = state.caves[state.activeCaveId];
  if (!cave) return;

  const chambers = Object.values(cave.chambers);
  const excavatedChambers = chambers.filter((c) => c.excavated);
  const livingCritters = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  );
  const shaman = livingCritters.find((c) => c.role === 'shaman') ?? livingCritters[0];
  const eggCount = Object.values(state.eggs).filter((e) => e.caveId === cave.id).length;
  const foodCount = sumFoodCount(cave.stockpiles, false);
  const woodCount = getItemCount(cave.stockpiles, 'wood');

  // 1. Day 1 Arrival in Sanctuary Hollow -> Prompt digging first chamber
  if (!isDone(tut, 'arrival_dig')) {
    if (chambers.length >= 2) {
      markDone(tut, 'arrival_dig');
    } else {
      const companionCount = Math.max(0, livingCritters.length - 1);
      const companionClause =
        companionCount > 0
          ? ` alongside ${companionCount} rescued tunnel-mate${companionCount > 1 ? 's' : ''}`
          : '';
      triggerPrompt(tut, {
        milestoneId: 'arrival_dig',
        stepNumber: 1,
        totalSteps: TOTAL_TUTORIAL_STEPS,
        title: 'Welcome to Sanctuary Hollow (Game Paused)',
        body: `${shaman?.name ?? 'Your Shaman'} has slipped beneath Craghollow Peak${companionClause}, sheltering ${eggCount} clutch egg${eggCount === 1 ? '' : 's'} and ${foodCount} rations in a Makeshift Stash.\n\nTime is currently paused so you can get your bearings. Your single hollow has no empty floor slots yet—begin by staking out a new chamber in the mountain rock (or tunneling into a glowing geological vein). Once unpaused (1x / Spacebar), Free-Agent critters automatically pick up open jobs!`,
        primaryActionLabel: '⛏ Stake Out First Chamber',
        primaryAction: 'start_first_dig',
        targetEntityId: 'chamber_starter'
      });
      return;
    }
  }

  // 2. First Chamber Excavated -> Prompt foraging Bramblewood for Dry Firewood (if lacking wood)
  if (!isDone(tut, 'first_chamber_forage_wood')) {
    if (hasAnyPlayerRoomBuiltOrQueued(cave) || woodCount >= 2) {
      // Player salvaged Ember Jar (+4 wood) or already foraged wood on their own — auto-complete!
      markDone(tut, 'first_chamber_forage_wood');
    } else if (excavatedChambers.length >= 2) {
      const newCh =
        excavatedChambers.find((c) => c.id !== 'chamber_starter') ?? excavatedChambers[0];
      triggerPrompt(tut, {
        milestoneId: 'first_chamber_forage_wood',
        stepNumber: 2,
        totalSteps: TOTAL_TUTORIAL_STEPS,
        title: `${newCh.name} Excavated — Gathering Timber`,
        body: `Your diggers carved out ${newCh.name}, dropping loose Rough Stone and River Clay that haulers sweep into storage.\n\nHowever, constructing your first rooms—a Shaman's Workshop, Sleeping Den, or Stone Cache—also requires Dry Firewood, which can't be dug from underground rock! Select the Hillside Cave Mouth to send a critter foraging in Bramblewood Fringe for firewood and rations (sending your Shaman lets you make encounter choices directly!).`,
        primaryActionLabel: '🌿 Inspect Cave Mouth (Forage Wood)',
        primaryAction: 'focus_surface_forage',
        targetEntityId: 'SURFACE'
      });
      return;
    }
  }

  // 3. Timber & Materials Ready -> Prompt building first room (Workshop or Sleeping Den)
  if (!isDone(tut, 'wood_gathered_build_room')) {
    if (hasAnyPlayerRoomBuiltOrQueued(cave)) {
      markDone(tut, 'wood_gathered_build_room');
    } else if (excavatedChambers.length >= 2 && woodCount >= 2) {
      const emptyChamber =
        excavatedChambers.find((c) => c.slots.some((s) => !s.component && !s.buildingComponent)) ??
        excavatedChambers[excavatedChambers.length - 1];
      triggerPrompt(tut, {
        milestoneId: 'wood_gathered_build_room',
        stepNumber: 3,
        totalSteps: TOTAL_TUTORIAL_STEPS,
        title: 'Supplies Ready — Construct Your First Room',
        body: `Your warren now holds Stone, Clay, and Dry Firewood (${woodCount} wood)!\n\nSelect an empty chamber slot to construct your first room:\n• Shaman's Workshop: Lets your Shaman ponder sparked Notions into permanent Facts (like Grub Farming, Fire Pits, and Egg Nests) and tend injured critters.\n• Sleeping Den: Gives 2 soft beds that restore energy ~3× faster and heal wounds while sleeping.`,
        primaryActionLabel: `🔨 Build in ${emptyChamber.name}`,
        primaryAction: 'focus_empty_chamber_build',
        targetEntityId: emptyChamber.id
      });
      return;
    }
  }

  // 4. First Shaman's Workshop Built -> Explain Notions -> Ideas -> Facts & Contemplation Badge
  if (!isDone(tut, 'workshop_built_ponder')) {
    const builtWorkshopChamber = excavatedChambers.find((c) =>
      c.slots.some((s) => s.component === 'shaman_workshop' && !s.buildingComponent)
    );
    if (builtWorkshopChamber) {
      triggerPrompt(tut, {
        milestoneId: 'workshop_built_ponder',
        stepNumber: 4,
        totalSteps: TOTAL_TUTORIAL_STEPS,
        title: "The Shaman's Workshop: Notions → Ideas → Facts",
        body: `Your Shaman's Workshop in ${builtWorkshopChamber.name} is ready!\n\nInstead of a fixed tech tree, critters spark Notions from what they observe, reflect on during rest, or imagine (watch out—wild imagination with low rationality can occasionally dream up flawed hunches that your Shaman sifts out for bonus wisdom!).\n\nClick the glowing "💭 Notions Ready" pill in the top bar (or open 🧠 Shaman's Mind below) to pick an Idea for your Shaman to ponder!`,
        primaryActionLabel: "🧠 Open Shaman's Mind",
        primaryAction: 'open_shamans_mind',
        targetEntityId: builtWorkshopChamber.id
      });
      return;
    }
  }

  // 5. First Egg Nest Built -> Explain Floor-Egg Hauling, Two-Stage Nurturing, & Smoke Venting
  if (!isDone(tut, 'egg_nest_built_incubate')) {
    const builtEggNestChamber = excavatedChambers.find((c) =>
      c.slots.some((s) => s.component === 'egg_nest' && !s.buildingComponent)
    );
    if (builtEggNestChamber) {
      triggerPrompt(tut, {
        milestoneId: 'egg_nest_built_incubate',
        stepNumber: 5,
        totalSteps: TOTAL_TUTORIAL_STEPS,
        title: 'Egg Nests, Cavern Climate & Generational Lineage',
        body: `Your first Egg Nest is complete in ${builtEggNestChamber.name}! Idle critters will automatically carry loose floor eggs into open Egg Nests.\n\n• Two-Stage Nurturing: Chamber heat, light, elemental veins, and nearby Treasure Horde aura shape an egg's hatching form & scale color, while the foods a growing hatchling eats finalize its adult archetype.\n• Ventilation Tip: Keep lit Fire Pits within 1–2 tunnel hops of the Cave Mouth so smoke vents outside instead of choking deep caverns!\n\nYour warren's destiny—and the path to awakening a Dragon—is now in your hands!`,
        primaryActionLabel: `🥚 Inspect ${builtEggNestChamber.name}`,
        primaryAction: 'focus_egg_nest',
        targetEntityId: builtEggNestChamber.id
      });
    }
  }
}
