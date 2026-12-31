import { COMPONENT_CATALOG } from '../data/components';
import {
  SMOKE_MAX_WORK_PENALTY,
  SMOKE_SHALLOW_VENT_CAP,
  SMOKE_WORK_PENALTY_THRESHOLD
} from '../data/constants';
import { getItemDef } from '../data/items';
import { Cave, Chamber, ElementalTag, ItemInventory, MaterialTag } from '../types/state';
import { getHopDistances, getNeighborIds } from './graph';

const POCKET_AMBIENT_INFLUENCE: Record<
  Exclude<ElementalTag, 'none'>,
  Partial<Record<MaterialTag, number>>
> = {
  earth: { stone: 24, mud: 14 },
  water: { water: 28, mud: 16 },
  fire: { stone: 12 },
  arcane: { gemstones: 18 }
};

function addMaterialInfluence(
  target: Partial<Record<MaterialTag, number>>,
  mat: MaterialTag,
  amount: number
): void {
  if (amount <= 0) return;
  target[mat] = Math.min(100, Math.round((target[mat] ?? 0) + amount));
}

function emitLocalInventoryInfluence(
  target: Partial<Record<MaterialTag, number>>,
  inv: ItemInventory,
  scale: number
): void {
  for (const [itemId, amt] of Object.entries(inv)) {
    if (amt <= 0) continue;
    const def = getItemDef(itemId);
    if (!def || def.influencePerUnit <= 0) continue;
    const power = Math.min(60, amt * def.influencePerUnit * scale);
    for (const mat of def.materials) {
      addMaterialInfluence(target, mat, power);
    }
  }
}

/**
 * Work/build speed multiplier from trapped underground smoke:
 * - `smoke < 45` -> `1.0` (no penalty)
 * - `smoke >= 45` -> scales smoothly up to `-35%` (`0.65x`) at `smoke = 100`.
 */
export function getChamberSmokeWorkMultiplier(chamber: Chamber): number {
  if (chamber.env.smoke < SMOKE_WORK_PENALTY_THRESHOLD) {
    return 1;
  }
  const span = Math.max(1, 100 - SMOKE_WORK_PENALTY_THRESHOLD);
  const t = Math.min(1, Math.max(0, (chamber.env.smoke - SMOKE_WORK_PENALTY_THRESHOLD) / span));
  const penalty = 0.1 + t * (SMOKE_MAX_WORK_PENALTY - 0.1);
  return Math.max(1 - SMOKE_MAX_WORK_PENALTY, 1 - penalty);
}

/**
 * 1Hz Environmental Graph Pass:
 * - Lit fueled Fire Pits emit heat, light, and smoke (venting within 1-2 hops of SURFACE).
 * - Built Treasure Hordes radiate stored [Treasure] materialInfluence locally AND 1 hop outward.
 * - Geological pockets, built components, and non-treasure stored/floor items emit local-only
 *   materialInfluence within their own chamber.
 */
export function stepCaveEnvironment(cave: Cave): void {
  const hopsFromSurface = getHopDistances(cave, 'SURFACE');
  let ventedSmokeVisibility = 0;

  // Reset instantaneous heat/light/materialInfluence while decaying smoke
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    const surfaceHops = hopsFromSurface[ch.id] ?? 99;
    const baseHeat = ch.env.elementalTag === 'fire' ? 34 : 14;
    const baseLight =
      ch.env.elementalTag === 'arcane'
        ? 24
        : surfaceHops <= 1
          ? 28
          : 8;
    ch.env.heat = baseHeat;
    ch.env.light = baseLight;
    ch.env.materialInfluence = {};

    // Ambient geological pocket materialInfluence (local chamber only)
    if (ch.env.elementalTag !== 'none') {
      const ambient = POCKET_AMBIENT_INFLUENCE[ch.env.elementalTag];
      for (const [mat, val] of Object.entries(ambient)) {
        if (val) addMaterialInfluence(ch.env.materialInfluence, mat, val);
      }
    }

    // Loose floor items emit mild local-only materialInfluence
    emitLocalInventoryInfluence(ch.env.materialInfluence, ch.floorPile, 0.4);

    // Near-surface drafts clear residual smoke faster than deep dead-end caverns
    const smokeDecay = surfaceHops <= 2 ? 6 : 4;
    ch.env.smoke = Math.max(0, ch.env.smoke - smokeDecay);
  }

  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;

    for (const slot of ch.slots) {
      if (!slot.component) continue;
      const def = COMPONENT_CATALOG[slot.component];
      const emissions = def?.emissions;

      // Built component local materialInfluence (e.g. Den -> leaves/wood, Grub Farm -> mud)
      if (emissions?.materialInfluence) {
        for (const [mat, val] of Object.entries(emissions.materialInfluence)) {
          if (val) addMaterialInfluence(ch.env.materialInfluence, mat, val);
        }
      }

      // Active lit & fueled Fire Pit
      if (slot.component === 'fire_pit' && slot.lit && slot.fuelBuffer > 0) {
        const heatGain = emissions?.heat ?? 45;
        const lightGain = emissions?.light ?? 65;
        const deepSmokeGain = emissions?.smoke ?? 16;

        ch.env.heat = Math.min(100, ch.env.heat + heatGain);
        ch.env.light = Math.min(100, ch.env.light + lightGain);

        const surfaceHops = hopsFromSurface[ch.id] ?? 99;
        if (surfaceHops <= 2) {
          ventedSmokeVisibility += surfaceHops === 1 ? 18 : 11;
          const shallowTarget = surfaceHops === 1 ? 6 : 10;
          ch.env.smoke = Math.min(
            SMOKE_SHALLOW_VENT_CAP,
            Math.max(ch.env.smoke, Math.min(shallowTarget, ch.env.smoke + 6))
          );
        } else {
          ch.env.smoke = Math.min(100, ch.env.smoke + deepSmokeGain);
        }

        // Radiate warmth & light 1 hop outward; deep fire pits also leak smoke into 1-hop deep neighbors
        const neighborHeat = Math.max(16, Math.round(heatGain * 0.4));
        const neighborLight = Math.max(18, Math.round(lightGain * 0.34));
        const neighborDeepSmoke = Math.max(7, Math.round(deepSmokeGain * 0.55));

        for (const neighborId of getNeighborIds(cave, ch.id)) {
          const nCh = cave.chambers[neighborId];
          if (!nCh || !nCh.excavated) continue;
          nCh.env.heat = Math.min(100, nCh.env.heat + neighborHeat);
          nCh.env.light = Math.min(100, nCh.env.light + neighborLight);

          if (surfaceHops >= 3) {
            const neighborHops = hopsFromSurface[neighborId] ?? 99;
            if (neighborHops >= 3) {
              nCh.env.smoke = Math.min(100, nCh.env.smoke + neighborDeepSmoke);
            } else {
              ventedSmokeVisibility += 4;
              nCh.env.smoke = Math.min(SMOKE_SHALLOW_VENT_CAP, nCh.env.smoke + 4);
            }
          }
        }
      }

      // Built Treasure Horde radiates stored [Treasure] materialInfluence locally + 1 hop outward
      if (slot.component === 'treasure_horde') {
        const mult = emissions?.treasureInfluenceMultiplier ?? 1.6;
        const localTotals: Partial<Record<MaterialTag, number>> = {};

        for (const [itemId, amt] of Object.entries(slot.stored)) {
          if (amt <= 0) continue;
          const itemDef = getItemDef(itemId);
          if (!itemDef || itemDef.category !== 'treasure') continue;
          const power = Math.min(100, 10 + amt * itemDef.influencePerUnit * mult);
          for (const mat of itemDef.materials) {
            addMaterialInfluence(localTotals, mat, power);
          }
        }

        for (const [mat, val] of Object.entries(localTotals)) {
          if (!val) continue;
          addMaterialInfluence(ch.env.materialInfluence, mat, val);
          for (const neighborId of getNeighborIds(cave, ch.id)) {
            const nCh = cave.chambers[neighborId];
            if (!nCh || !nCh.excavated) continue;
            addMaterialInfluence(nCh.env.materialInfluence, mat, Math.round(val * 0.55));
          }
        }
      } else if (def.storageCapacity > 0) {
        // Non-horde storage (Cache / Makeshift Stash / Armory) emits local-only materialInfluence
        emitLocalInventoryInfluence(ch.env.materialInfluence, slot.stored, 0.75);
      }
    }
  }

  // Recompute surface Visibility baseline + smoke plumes (disguised entrances reduce visibility)
  const entranceConns = Object.values(cave.connections).filter(
    (c) => c.fromId === 'SURFACE' || c.toId === 'SURFACE'
  );
  const disguisedCount = entranceConns.filter((c) =>
    c.enhancements.includes('disguised_entrance')
  ).length;
  const baseEntranceVis = Math.max(4, entranceConns.length * 12 - disguisedCount * 8);
  cave.metrics.visibility = Math.min(100, baseEntranceVis + ventedSmokeVisibility);
}
