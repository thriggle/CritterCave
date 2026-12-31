import { IntroLootId, IntroNode } from '../types/state';

export interface IntroLootDefinition {
  id: IntroLootId;
  name: string;
  shortLabel: string;
  actionCost: number;
  slotCost: number;
  summary: string;
  day1Impact: string;
}

export function getIntroLootPointCost(def: IntroLootDefinition): number {
  return def.actionCost + def.slotCost;
}

export const INTRO_LOOT_CATALOG: Record<IntroLootId, IntroLootDefinition> = {
  extra_eggs: {
    id: 'extra_eggs',
    name: 'Extra Clutch of Eggs',
    shortLabel: 'Clutch of Eggs',
    actionCost: 1,
    slotCost: 1,
    summary: 'Two warm speckled eggs tucked in woven straw.',
    day1Impact: '+2 Eggs in starter cave (faster future growth, higher food demand once hatched).'
  },
  trapped_critter: {
    id: 'trapped_critter',
    name: 'Trapped Adult Critter',
    shortLabel: 'Trapped Critter',
    actionCost: 2,
    slotCost: 0,
    summary: 'A panicked tunnel-mate pinned beneath a smoldering roof timber.',
    day1Impact: 'Walks beside you (0 slots); doubles Day 1 adult labor immediately.'
  },
  draconic_tablet: {
    id: 'draconic_tablet',
    name: "Tribe's Draconic Tablet",
    shortLabel: 'Draconic Tablet',
    actionCost: 1,
    slotCost: 2,
    summary: 'Heavy basalt slab carved with ancient dragon-kin runes.',
    day1Impact: 'Heavy (2 slots); secures 1 Draconic Tablet ready for future decoding.'
  },
  inscribed_tablet: {
    id: 'inscribed_tablet',
    name: 'Inscribed Clay Tablet',
    shortLabel: 'Clay Tablet',
    actionCost: 1,
    slotCost: 1,
    summary: 'Kiln-fired wedge-script slab preserving the fallen warren’s hard-won know-how.',
    day1Impact: 'Compact heirloom (1 slot); carries an extra recorded Fact into the next generation!'
  },
  grub_spores: {
    id: 'grub_spores',
    name: 'Sack of Grub Spores',
    shortLabel: 'Grub Spores',
    actionCost: 1,
    slotCost: 1,
    summary: 'Plump breeding grubs and rich fungal mulch.',
    day1Impact: '+15 starting Grubs and unlocks Grub Farm immediately on Day 1.'
  },
  ember_jar: {
    id: 'ember_jar',
    name: 'Smoldering Ember Jar',
    shortLabel: 'Ember Jar',
    actionCost: 1,
    slotCost: 1,
    summary: 'Vented clay pot cradling live hearth-coals and dry tinder.',
    day1Impact: 'Unlocks Fire Pit immediately (+4 dry Wood) without rediscovering fire.'
  },
  shiny_trinkets: {
    id: 'shiny_trinkets',
    name: "Chief's Shiny Trinkets",
    shortLabel: 'Shiny Trinkets',
    actionCost: 1,
    slotCost: 1,
    summary: 'Jangling pouch of hammered copper rings and bright gold scales.',
    day1Impact: '+6 Copper, +2 Gold, and unlocks Treasure Horde (raises initial Wealth).'
  }
};

export interface StaticIntroGraph {
  nodes: Record<string, IntroNode>;
  edges: Array<{ fromId: string; toId: string }>;
  initialFireNodeIds: string[];
  playerStartNodeId: string;
}

/**
 * Burning Village layout (9 nodes):
 * - Fire begins on the outer southwest/southeast palisade gates (`west_gate`, `south_watch`)
 *   and spreads 1 hop inward each turn.
 * - All 6 loot choices sit on distinct huts at varying risk distances from the advancing flames,
 *   converging toward the upper-right `mountain_path` exit.
 */
export function createBurningVillageGraph(): StaticIntroGraph {
  const nodes: Record<string, IntroNode> = {
    west_gate: {
      id: 'west_gate',
      name: 'Breached Palisade',
      description: 'Torches and iron boots pour through the shattered timber gate.',
      pos: { x: 130, y: 380 },
      isStart: false,
      isExit: false,
      loot: null,
      lootClaimed: false
    },
    south_watch: {
      id: 'south_watch',
      name: 'Burning Watchpost',
      description: 'Pitch arrows have already set the dry thatch ablaze.',
      pos: { x: 260, y: 580 },
      isStart: false,
      isExit: false,
      loot: null,
      lootClaimed: false
    },
    spore_cellar: {
      id: 'spore_cellar',
      name: 'Root & Spore Shed',
      description: 'Damp baskets of grub mulch sit perilously close to the western breach.',
      pos: { x: 290, y: 270 },
      isStart: false,
      isExit: false,
      loot: 'grub_spores',
      lootClaimed: false
    },
    collapsed_hut: {
      id: 'collapsed_hut',
      name: 'Collapsed Burrow-Hut',
      description: 'Muffled squeaks echo from under a cracked roof beam!',
      pos: { x: 350, y: 460 },
      isStart: false,
      isExit: false,
      loot: 'trapped_critter',
      lootClaimed: false
    },
    village_hearth: {
      id: 'village_hearth',
      name: 'Central Tribal Hearth',
      description: 'You clutch the sacred starter egg as embers swirl through the square.',
      pos: { x: 500, y: 350 },
      isStart: true,
      isExit: false,
      loot: 'ember_jar',
      lootClaimed: false
    },
    shrine_alcove: {
      id: 'shrine_alcove',
      name: 'Elder Stone Shrine',
      description: 'Smoke curls around the heavy ancestral tablet on its altar.',
      pos: { x: 540, y: 540 },
      isStart: false,
      isExit: false,
      loot: 'draconic_tablet',
      lootClaimed: false
    },
    hatchery_tent: {
      id: 'hatchery_tent',
      name: 'Warm Hatchery Dome',
      description: 'Unattended clutches tremble as distant horns sound.',
      pos: { x: 560, y: 185 },
      isStart: false,
      isExit: false,
      loot: 'extra_eggs',
      lootClaimed: false
    },
    chief_den: {
      id: 'chief_den',
      name: "Chief's Hoard Nook",
      description: 'Glinting copper and gold spill across the woven rug.',
      pos: { x: 745, y: 385 },
      isStart: false,
      isExit: false,
      loot: 'shiny_trinkets',
      lootClaimed: false
    },
    mountain_exit: {
      id: 'mountain_exit',
      name: 'Flee to the Mountain',
      description: 'A narrow mossy cleft winds upward into cool mountain shadow and safety.',
      pos: { x: 950, y: 215 },
      isStart: false,
      isExit: true,
      loot: null,
      lootClaimed: false
    }
  };

  const edges: Array<{ fromId: string; toId: string }> = [
    { fromId: 'west_gate', toId: 'spore_cellar' },
    { fromId: 'west_gate', toId: 'collapsed_hut' },
    { fromId: 'south_watch', toId: 'collapsed_hut' },
    { fromId: 'south_watch', toId: 'shrine_alcove' },
    { fromId: 'spore_cellar', toId: 'village_hearth' },
    { fromId: 'spore_cellar', toId: 'hatchery_tent' },
    { fromId: 'collapsed_hut', toId: 'village_hearth' },
    { fromId: 'collapsed_hut', toId: 'shrine_alcove' },
    { fromId: 'village_hearth', toId: 'shrine_alcove' },
    { fromId: 'village_hearth', toId: 'hatchery_tent' },
    { fromId: 'village_hearth', toId: 'chief_den' },
    { fromId: 'shrine_alcove', toId: 'chief_den' },
    { fromId: 'hatchery_tent', toId: 'chief_den' },
    { fromId: 'hatchery_tent', toId: 'mountain_exit' },
    { fromId: 'chief_den', toId: 'mountain_exit' }
  ];

  return {
    nodes,
    edges,
    initialFireNodeIds: ['west_gate'],
    playerStartNodeId: 'village_hearth'
  };
}
