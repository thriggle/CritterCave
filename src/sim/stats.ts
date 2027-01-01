import {
  BASE_CRITTER_CARRY_BULK,
  GIFTED_ARCANE_DISCOUNT,
  GIFTED_ARCANE_XP_THRESHOLD,
  GIFTED_BROAD_MENTAL_SUM,
  GIFTED_SAVANT_TRAIT_MIN,
  MAX_WITNESSED_EVENTS
} from '../data/constants';
import { getItemDef, itemHasTag } from '../data/items';
import {
  ALL_COGNITIVE_DOMAINS,
  ALL_JOB_DUTIES,
  Cave,
  CognitiveDomain,
  Critter,
  CritterEquipment,
  EggExposure,
  GameState,
  ItemId,
  JobDuty,
  TraitKey
} from '../types/state';
import { nextId } from './rng';

export function createEmptyDomainExperience(): Record<CognitiveDomain, number> {
  const map = {} as Record<CognitiveDomain, number>;
  for (const d of ALL_COGNITIVE_DOMAINS) {
    map[d] = 0;
  }
  return map;
}

export function createEmptyEggExposure(): EggExposure {
  return {
    heatTicks: 0,
    lightTicks: 0,
    materials: {},
    elemental: {}
  };
}

export function createEmptyEquipment(): CritterEquipment {
  return {
    head: null,
    body: null,
    mainHand: null,
    offHand: null
  };
}

export function createDefaultJobDuties(): Record<JobDuty, boolean> {
  const duties = {} as Record<JobDuty, boolean>;
  for (const d of ALL_JOB_DUTIES) {
    duties[d] = true;
  }
  return duties;
}

export function getEquippedItemIds(critter: Critter): ItemId[] {
  const ids: ItemId[] = [];
  if (critter.equipment.head) ids.push(critter.equipment.head);
  if (critter.equipment.body) ids.push(critter.equipment.body);
  if (critter.equipment.mainHand) ids.push(critter.equipment.mainHand);
  if (critter.equipment.offHand) ids.push(critter.equipment.offHand);
  return ids;
}

export function hasEquippedAuthorityRegalia(critter: Critter): boolean {
  return getEquippedItemIds(critter).some((id) => itemHasTag(id, 'regalia_authority'));
}

export function hasRecognizableAuthority(critter: Critter): boolean {
  return Boolean(critter.isFoundingShaman || hasEquippedAuthorityRegalia(critter));
}

export function hasFullShamanMantle(critter: Critter): boolean {
  const hasHeaddress = Boolean(
    critter.equipment.head && itemHasTag(critter.equipment.head, 'regalia_authority')
  );
  const hasStaff = Boolean(
    (critter.equipment.mainHand && itemHasTag(critter.equipment.mainHand, 'regalia_authority')) ||
      (critter.equipment.offHand && itemHasTag(critter.equipment.offHand, 'regalia_authority'))
  );
  return hasHeaddress && hasStaff;
}

export interface GiftedMindCheck {
  gifted: boolean;
  reason: 'savant' | 'broad' | 'arcane_awakened' | null;
  mentalSum: number;
}

export function isMentallyGifted(critter: Critter): GiftedMindCheck {
  const { imagination, awareness, selfReflection, rationality } = critter.traits;
  const mentalSum = imagination + awareness + selfReflection + rationality;

  if (
    imagination >= GIFTED_SAVANT_TRAIT_MIN ||
    awareness >= GIFTED_SAVANT_TRAIT_MIN ||
    selfReflection >= GIFTED_SAVANT_TRAIT_MIN ||
    rationality >= GIFTED_SAVANT_TRAIT_MIN
  ) {
    return { gifted: true, reason: 'savant', mentalSum };
  }

  if (mentalSum >= GIFTED_BROAD_MENTAL_SUM) {
    return { gifted: true, reason: 'broad', mentalSum };
  }

  if (
    (critter.domainExperience.arcane ?? 0) >= GIFTED_ARCANE_XP_THRESHOLD &&
    mentalSum >= GIFTED_BROAD_MENTAL_SUM - GIFTED_ARCANE_DISCOUNT
  ) {
    return { gifted: true, reason: 'arcane_awakened', mentalSum };
  }

  return { gifted: false, reason: null, mentalSum };
}

export function addDomainExperience(
  critter: Critter,
  domain: CognitiveDomain,
  delta: number
): void {
  if (delta <= 0) return;
  const cur = critter.domainExperience[domain] ?? 0;
  critter.domainExperience[domain] = Math.min(100, Number((cur + delta).toFixed(2)));
}

export function recordWitnessedEvent(
  state: GameState,
  critter: Critter,
  domain: CognitiveDomain,
  tag: string,
  summary: string
): void {
  critter.witnessedEvents.unshift({
    id: nextId(state, 'witness'),
    tick: state.tick,
    domain,
    tag,
    summary,
    reflected: false
  });
  if (critter.witnessedEvents.length > MAX_WITNESSED_EVENTS) {
    critter.witnessedEvents.length = MAX_WITNESSED_EVENTS;
  }
}

export function getEffectiveTrait(
  critter: Critter,
  trait: TraitKey,
  cave?: Cave | null
): number {
  const baseTrait = critter.traits[trait] ?? 5;
  const incDelta = critter.incubationTraitDeltas?.[trait] ?? 0;
  let total = Math.max(1, Math.min(10, baseTrait + incDelta));

  for (const itemId of getEquippedItemIds(critter)) {
    const mods = getItemDef(itemId)?.statModifiers;
    if (!mods) continue;
    if (trait === 'bravery' && mods.bravery) total += mods.bravery;
    if (mods.traitBonuses?.[trait]) total += mods.traitBonuses[trait]!;
  }

  for (const buff of critter.activeBuffs) {
    if (buff.traitBonuses?.[trait]) {
      total += buff.traitBonuses[trait]!;
    }
  }

  // "Voice of the Tribe" Full Mantle Set Bonus (Headdress + Staff): +1 effective Rationality
  if (trait === 'rationality' && hasFullShamanMantle(critter)) {
    total += 1;
  }

  if (cave) {
    for (const mod of cave.activeModifiers) {
      if (mod.traitBonuses?.[trait]) {
        total += mod.traitBonuses[trait]!;
      }
    }
  }

  return Math.max(1, Math.min(15, Number(total.toFixed(1))));
}

export function getEffectiveDomainSkill(critter: Critter, domain: CognitiveDomain): number {
  let total = critter.domainExperience[domain] ?? 0;

  for (const itemId of getEquippedItemIds(critter)) {
    const bonus = getItemDef(itemId)?.statModifiers?.domainBonuses?.[domain];
    if (bonus) total += bonus;
  }

  // Larger critters get a mild natural Wrassling edge
  if (domain === 'wrassling') {
    total += Math.round((critter.size - 1.0) * 18);
  }

  return Math.max(0, Math.min(120, Math.round(total)));
}

export function getEffectiveCarryBulk(critter: Critter): number {
  const sizeScaled = Math.round(BASE_CRITTER_CARRY_BULK * (0.65 + 0.35 * critter.size));
  let bonus = 0;
  for (const itemId of getEquippedItemIds(critter)) {
    const c = getItemDef(itemId)?.statModifiers?.carryBulk;
    if (c) bonus += c;
  }
  return Math.max(2, sizeScaled + bonus);
}

export function getCritterArmor(critter: Critter): number {
  let armor = 0;
  for (const itemId of getEquippedItemIds(critter)) {
    const a = getItemDef(itemId)?.statModifiers?.armor;
    if (a) armor += a;
  }
  return Math.max(0, armor);
}

/**
 * Stealth is derived from sneaking expertise + equipment bonuses + size bonus/malus
 * (smaller critters are stealthier) + buff/cave/context modifiers.
 */
export function getDerivedStealth(
  critter: Critter,
  cave?: Cave | null,
  contextBonus = 0
): number {
  const sneakingSkill = getEffectiveDomainSkill(critter, 'sneaking');
  const sneakingTerm = sneakingSkill / 12; // 0..10
  const sizeTerm = (1.0 - critter.size) * 8; // e.g. 0.55 hatchling -> +3.6, 0.86 shadow -> +1.1, 1.2 burrower -> -1.6

  let equipBonus = 0;
  for (const itemId of getEquippedItemIds(critter)) {
    const s = getItemDef(itemId)?.statModifiers?.stealth;
    if (s) equipBonus += s;
  }

  let buffBonus = 0;
  for (const buff of critter.activeBuffs) {
    if (buff.stealthBonus) buffBonus += buff.stealthBonus;
  }

  let caveBonus = 0;
  if (cave) {
    for (const mod of cave.activeModifiers) {
      if (mod.stealthBonus) caveBonus += mod.stealthBonus;
    }
  }

  const raw = 3 + sneakingTerm + sizeTerm + equipBonus + buffBonus + caveBonus + contextBonus;
  return Math.max(1, Math.min(15, Number(raw.toFixed(1))));
}

/**
 * Health threshold below which an autonomous critter retreats from a foraging foray.
 * Timid critters (bravery 1-2) retreat early (~65 HP); bold critters (bravery 9-10) press on to ~20 HP.
 */
export function getCritterRetreatHealthThreshold(critter: Critter, cave?: Cave | null): number {
  const bravery = getEffectiveTrait(critter, 'bravery', cave);
  return Math.max(15, Math.min(72, Math.round(74 - bravery * 5.4)));
}

export function getCritterBedHealMultiplier(critter: Critter, cave?: Cave | null): number {
  let mult = 1;
  for (const buff of critter.activeBuffs) {
    if (buff.bedHealMult && buff.bedHealMult > 1) {
      mult *= buff.bedHealMult;
    }
  }
  if (cave) {
    for (const mod of cave.activeModifiers) {
      if (mod.healingMult && mod.healingMult > 0) {
        mult *= mod.healingMult;
      }
    }
  }
  return mult;
}

export function applyItemFoodBuff(state: GameState, critter: Critter, itemId: ItemId): void {
  const def = getItemDef(itemId);
  if (!def?.buff) return;

  // Refresh existing buff from same source instead of stacking infinitely
  const existing = critter.activeBuffs.find((b) => b.source === itemId);
  if (existing) {
    existing.remainingTicks = Math.max(existing.remainingTicks, def.buff.durationTicks);
    return;
  }

  critter.activeBuffs.push({
    id: nextId(state, 'buff'),
    name: def.buff.name,
    source: itemId,
    remainingTicks: def.buff.durationTicks,
    healPerTick: def.buff.healPerTick,
    bedHealMult: def.buff.bedHealMult,
    traitBonuses: def.buff.traitBonuses ? { ...def.buff.traitBonuses } : undefined,
    stealthBonus: def.buff.stealthBonus
  });
}

export function tickCritterBuffs(critter: Critter): number {
  if (critter.activeBuffs.length === 0) return 0;
  let healTick = 0;
  const remaining: typeof critter.activeBuffs = [];

  for (const buff of critter.activeBuffs) {
    if (buff.healPerTick && buff.healPerTick > 0) {
      healTick += buff.healPerTick;
    }
    buff.remainingTicks -= 1;
    if (buff.remainingTicks > 0) {
      remaining.push(buff);
    }
  }

  critter.activeBuffs = remaining;
  return healTick;
}
