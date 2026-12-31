import rawVisualsCatalog from './catalog/visuals.json';

export type EntityVisualCategory = 'component' | 'archetype' | 'chamber' | 'cargo';

export interface EntityVisualSpec {
  id: string;
  category: EntityVisualCategory;
  label: string;
  primaryColor: string;
  accentColor: string;
  glowColor: string;
  glowRadius: number;
  scale: number;
  spritePath: string | null;
  anchorX: number;
  anchorY: number;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const VISUAL_CATALOG: Record<string, EntityVisualSpec> = cloneJson(
  rawVisualsCatalog.visuals as unknown as Record<string, EntityVisualSpec>
);

const VISUAL_ID_ALIASES: Record<string, string> = {
  small: 'chamber_small',
  large: 'chamber_large',
  berries: 'food',
  grubs: 'food',
  fish: 'food',
  meat: 'food',
  sweetroot: 'food',
  dragonFood: 'food',
  cold_egg: 'food',
  vines: 'wood',
  leaves: 'wood',
  bones: 'stone',
  mud: 'clay',
  copper: 'treasure',
  brass: 'treasure',
  iron: 'treasure',
  silver: 'treasure',
  gold: 'treasure',
  glass: 'treasure',
  gemstones: 'treasure',
  diamond: 'treasure',
  materials: 'stone',
  material: 'stone',
  equipment: 'stone',
  cargo_food: 'food',
  cargo_stone: 'stone',
  cargo_wood: 'wood',
  cargo_clay: 'clay',
  cargo_treasure: 'treasure'
};

export function getVisualSpec(id: string): EntityVisualSpec | undefined {
  const direct = VISUAL_CATALOG[id];
  if (direct) return direct;
  const alias = VISUAL_ID_ALIASES[id];
  return alias ? VISUAL_CATALOG[alias] : undefined;
}
