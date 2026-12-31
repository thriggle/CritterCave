import { IntroLootId, IntroNode } from '../types/state';
import { t } from './strings';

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
    get name() {
      return t('intro.loot.extra_eggs.name');
    },
    get shortLabel() {
      return t('intro.loot.extra_eggs.shortLabel');
    },
    actionCost: 1,
    slotCost: 1,
    get summary() {
      return t('intro.loot.extra_eggs.summary');
    },
    get day1Impact() {
      return t('intro.loot.extra_eggs.day1Impact');
    }
  },
  trapped_critter: {
    id: 'trapped_critter',
    get name() {
      return t('intro.loot.trapped_critter.name');
    },
    get shortLabel() {
      return t('intro.loot.trapped_critter.shortLabel');
    },
    actionCost: 2,
    slotCost: 0,
    get summary() {
      return t('intro.loot.trapped_critter.summary');
    },
    get day1Impact() {
      return t('intro.loot.trapped_critter.day1Impact');
    }
  },
  draconic_tablet: {
    id: 'draconic_tablet',
    get name() {
      return t('intro.loot.draconic_tablet.name');
    },
    get shortLabel() {
      return t('intro.loot.draconic_tablet.shortLabel');
    },
    actionCost: 1,
    slotCost: 2,
    get summary() {
      return t('intro.loot.draconic_tablet.summary');
    },
    get day1Impact() {
      return t('intro.loot.draconic_tablet.day1Impact');
    }
  },
  inscribed_tablet: {
    id: 'inscribed_tablet',
    get name() {
      return t('intro.loot.inscribed_tablet.name');
    },
    get shortLabel() {
      return t('intro.loot.inscribed_tablet.shortLabel');
    },
    actionCost: 1,
    slotCost: 1,
    get summary() {
      return t('intro.loot.inscribed_tablet.summary');
    },
    get day1Impact() {
      return t('intro.loot.inscribed_tablet.day1Impact');
    }
  },
  grub_spores: {
    id: 'grub_spores',
    get name() {
      return t('intro.loot.grub_spores.name');
    },
    get shortLabel() {
      return t('intro.loot.grub_spores.shortLabel');
    },
    actionCost: 1,
    slotCost: 1,
    get summary() {
      return t('intro.loot.grub_spores.summary');
    },
    get day1Impact() {
      return t('intro.loot.grub_spores.day1Impact');
    }
  },
  ember_jar: {
    id: 'ember_jar',
    get name() {
      return t('intro.loot.ember_jar.name');
    },
    get shortLabel() {
      return t('intro.loot.ember_jar.shortLabel');
    },
    actionCost: 1,
    slotCost: 1,
    get summary() {
      return t('intro.loot.ember_jar.summary');
    },
    get day1Impact() {
      return t('intro.loot.ember_jar.day1Impact');
    }
  },
  shiny_trinkets: {
    id: 'shiny_trinkets',
    get name() {
      return t('intro.loot.shiny_trinkets.name');
    },
    get shortLabel() {
      return t('intro.loot.shiny_trinkets.shortLabel');
    },
    actionCost: 1,
    slotCost: 1,
    get summary() {
      return t('intro.loot.shiny_trinkets.summary');
    },
    get day1Impact() {
      return t('intro.loot.shiny_trinkets.day1Impact');
    }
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
      name: t('intro.node.west_gate.name'),
      description: t('intro.node.west_gate.desc'),
      pos: { x: 130, y: 380 },
      isStart: false,
      isExit: false,
      loot: null,
      lootClaimed: false
    },
    south_watch: {
      id: 'south_watch',
      name: t('intro.node.south_watch.name'),
      description: t('intro.node.south_watch.desc'),
      pos: { x: 260, y: 580 },
      isStart: false,
      isExit: false,
      loot: null,
      lootClaimed: false
    },
    spore_cellar: {
      id: 'spore_cellar',
      name: t('intro.node.spore_cellar.name'),
      description: t('intro.node.spore_cellar.desc'),
      pos: { x: 290, y: 270 },
      isStart: false,
      isExit: false,
      loot: 'grub_spores',
      lootClaimed: false
    },
    collapsed_hut: {
      id: 'collapsed_hut',
      name: t('intro.node.collapsed_hut.name'),
      description: t('intro.node.collapsed_hut.desc'),
      pos: { x: 350, y: 460 },
      isStart: false,
      isExit: false,
      loot: 'trapped_critter',
      lootClaimed: false
    },
    village_hearth: {
      id: 'village_hearth',
      name: t('intro.node.village_hearth.name'),
      description: t('intro.node.village_hearth.desc'),
      pos: { x: 500, y: 350 },
      isStart: true,
      isExit: false,
      loot: 'ember_jar',
      lootClaimed: false
    },
    shrine_alcove: {
      id: 'shrine_alcove',
      name: t('intro.node.shrine_alcove.name'),
      description: t('intro.node.shrine_alcove.desc'),
      pos: { x: 540, y: 540 },
      isStart: false,
      isExit: false,
      loot: 'draconic_tablet',
      lootClaimed: false
    },
    hatchery_tent: {
      id: 'hatchery_tent',
      name: t('intro.node.hatchery_tent.name'),
      description: t('intro.node.hatchery_tent.desc'),
      pos: { x: 560, y: 185 },
      isStart: false,
      isExit: false,
      loot: 'extra_eggs',
      lootClaimed: false
    },
    chief_den: {
      id: 'chief_den',
      name: t('intro.node.chief_den.name'),
      description: t('intro.node.chief_den.desc'),
      pos: { x: 745, y: 385 },
      isStart: false,
      isExit: false,
      loot: 'shiny_trinkets',
      lootClaimed: false
    },
    mountain_exit: {
      id: 'mountain_exit',
      name: t('intro.node.mountain_exit.name'),
      description: t('intro.node.mountain_exit.desc'),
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
