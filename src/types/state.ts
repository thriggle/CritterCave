import { t } from '../data/strings';

export interface SaveFile {
  saveVersion: number;
  savedAt: string;
  state: GameState;
}

export type AppPhase = 'title' | 'intro' | 'playing' | 'gameover';

export type ItemId = string;
export type ItemInventory = Record<ItemId, number>;
export type ItemCategory = 'food' | 'material' | 'treasure' | 'equipment';
export type EquipSlotKind = 'head' | 'body' | 'hand';

export type MaterialTag =
  | 'stone'
  | 'wood'
  | 'clay'
  | 'vines'
  | 'bones'
  | 'leaves'
  | 'mud'
  | 'water'
  | 'copper'
  | 'brass'
  | 'iron'
  | 'silver'
  | 'gold'
  | 'glass'
  | 'gemstones'
  | 'diamond'
  | (string & {});

export type ElementalTag = 'none' | 'earth' | 'fire' | 'water' | 'arcane';

export type CognitiveDomain =
  | 'earth'
  | 'water'
  | 'fire'
  | 'arcane'
  | 'wrassling'
  | 'smacking'
  | 'throwing'
  | 'sneaking'
  | 'herbology'
  | 'crafting'
  | 'nursing'
  | 'social';

export const ALL_COGNITIVE_DOMAINS: CognitiveDomain[] = [
  'earth',
  'water',
  'fire',
  'arcane',
  'wrassling',
  'smacking',
  'throwing',
  'sneaking',
  'herbology',
  'crafting',
  'nursing',
  'social'
];

export const COGNITIVE_DOMAIN_GROUPS: Array<{
  label: string;
  domains: [CognitiveDomain, CognitiveDomain, CognitiveDomain, CognitiveDomain];
}> = [
  {
    get label() {
      return t('domain.group.elemental');
    },
    domains: ['earth', 'water', 'fire', 'arcane']
  },
  {
    get label() {
      return t('domain.group.fieldAndFight');
    },
    domains: ['wrassling', 'smacking', 'throwing', 'sneaking']
  },
  {
    get label() {
      return t('domain.group.colonyAndCare');
    },
    domains: ['herbology', 'crafting', 'nursing', 'social']
  }
];

export type CritterSex = 'male' | 'female';

export type JobDuty =
  | 'dig'
  | 'build_craft'
  | 'farm'
  | 'haul_tend'
  | 'forage'
  | 'study_heal'
  | 'defend';

export type JobPriorityKey =
  | 'self_awaken'
  | 'farm_urgent'
  | 'workshop_study'
  | 'auto_forage'
  | 'build_slot'
  | 'receive_notion'
  | 'dig_chamber'
  | 'craft_slot'
  | 'expand_chamber'
  | 'workshop_heal'
  | 'convey_notion'
  | 'tend_grub_farm'
  | 'workshop_apprentice'
  | 'tend_egg_nest';

export const ALL_JOB_PRIORITY_KEYS: JobPriorityKey[] = [
  'self_awaken',
  'farm_urgent',
  'workshop_study',
  'auto_forage',
  'build_slot',
  'receive_notion',
  'dig_chamber',
  'craft_slot',
  'expand_chamber',
  'workshop_heal',
  'convey_notion',
  'tend_grub_farm',
  'workshop_apprentice',
  'tend_egg_nest'
];

export const ALL_JOB_DUTIES: JobDuty[] = [
  'dig',
  'build_craft',
  'farm',
  'haul_tend',
  'forage',
  'study_heal',
  'defend'
];

export const JOB_DUTY_META: Record<
  JobDuty,
  { icon: string; shortLabel: string; label: string; primaryDomain: CognitiveDomain }
> = {
  dig: {
    icon: '⛏',
    get shortLabel() {
      return t('job.duty.dig.short');
    },
    get label() {
      return t('job.duty.dig.label');
    },
    primaryDomain: 'earth'
  },
  build_craft: {
    icon: '🔨',
    get shortLabel() {
      return t('job.duty.build_craft.short');
    },
    get label() {
      return t('job.duty.build_craft.label');
    },
    primaryDomain: 'crafting'
  },
  farm: {
    icon: '🍄',
    get shortLabel() {
      return t('job.duty.farm.short');
    },
    get label() {
      return t('job.duty.farm.label');
    },
    primaryDomain: 'herbology'
  },
  haul_tend: {
    icon: '📦',
    get shortLabel() {
      return t('job.duty.haul_tend.short');
    },
    get label() {
      return t('job.duty.haul_tend.label');
    },
    primaryDomain: 'nursing'
  },
  forage: {
    icon: '🌿',
    get shortLabel() {
      return t('job.duty.forage.short');
    },
    get label() {
      return t('job.duty.forage.label');
    },
    primaryDomain: 'herbology'
  },
  study_heal: {
    icon: '🧠',
    get shortLabel() {
      return t('job.duty.study_heal.short');
    },
    get label() {
      return t('job.duty.study_heal.label');
    },
    primaryDomain: 'arcane'
  },
  defend: {
    icon: '🛡',
    get shortLabel() {
      return t('job.duty.defend.short');
    },
    get label() {
      return t('job.duty.defend.label');
    },
    primaryDomain: 'smacking'
  }
};

export type ForageCategoryTag =
  | 'meat'
  | 'firewood'
  | 'fruit'
  | 'vines'
  | 'bugs'
  | 'bones'
  | 'clay'
  | 'herbs';

export const ALL_FORAGE_CATEGORIES: ForageCategoryTag[] = [
  'bugs',
  'fruit',
  'firewood',
  'vines',
  'meat',
  'bones',
  'clay',
  'herbs'
];

export type TraitKey =
  | 'imagination'
  | 'awareness'
  | 'selfReflection'
  | 'rationality'
  | 'bravery';

export type SelectableEntityType =
  | 'chamber'
  | 'critter'
  | 'connection'
  | 'worldNode'
  | 'surface'
  | 'pocket';

export interface LineageState {
  generation: number;
  ancestralFacts: string[];
  previousCaveNames: string[];
}

export type TutorialMilestoneId =
  | 'arrival_dig'
  | 'first_chamber_forage_wood'
  | 'wood_gathered_build_room'
  | 'workshop_built_ponder'
  | 'egg_nest_built_incubate';

export type TutorialPrimaryAction =
  | 'start_first_dig'
  | 'focus_surface_forage'
  | 'focus_empty_chamber_build'
  | 'open_shamans_mind'
  | 'focus_egg_nest';

export interface ActiveTutorialPrompt {
  milestoneId: TutorialMilestoneId;
  stepNumber: number;
  totalSteps: number;
  title: string;
  body: string;
  primaryActionLabel: string;
  primaryAction: TutorialPrimaryAction;
  targetEntityId?: string;
}

export interface TutorialState {
  enabled: boolean;
  completedMilestones: TutorialMilestoneId[];
  activePrompt: ActiveTutorialPrompt | null;
}

export interface GameState {
  phase: AppPhase;
  rngSeed: number;
  nextIdCounter: number;
  tick: number;
  day: number;
  speed: 0 | 1 | 2;
  activeView: 'cave' | 'world';
  activeCaveId: string;
  selectedEntity: { type: SelectableEntityType; id: string } | null;

  lineage: LineageState;
  tutorial?: TutorialState;
  intro: IntroState | null;
  caves: Record<string, Cave>;
  critters: Record<string, Critter>;
  eggs: Record<string, Egg>;
  missions: Record<string, ActiveMission>;
  raids?: Record<string, ActiveRaid>;
  progression: ProgressionState;
  world: WorldState;
  pendingEvents: GameEvent[];
  eventLog: LogEntry[];
}

export type IntroLootId =
  | 'extra_eggs'
  | 'trapped_critter'
  | 'draconic_tablet'
  | 'inscribed_tablet'
  | 'grub_spores'
  | 'ember_jar'
  | 'shiny_trinkets';

export interface IntroNode {
  id: string;
  name: string;
  description: string;
  pos: { x: number; y: number };
  isStart: boolean;
  isExit: boolean;
  loot: IntroLootId | null;
  lootClaimed: boolean;
}

export interface IntroState {
  setting: 'burning_village' | 'fallen_cave';
  sourceCaveName: string | null;
  retainedAncestralFact: string | null;
  retainedInscribedFacts?: string[];
  turn: number;
  maxTurns: number;
  playerNodeId: string;
  movingToNodeId?: string | null;
  travelProgress?: number;
  carryCapacity: number;
  usedSlots: number;
  collectedItems: IntroLootId[];
  rescuedCritters: number;
  singeDamage: number;
  emergencyEscaped: boolean;
  statusMessage: string;
  fireFrontierNodeIds: string[];
  burnedNodeIds: string[];
  enemyDistance: number;
  nodes: Record<string, IntroNode>;
  edges: Array<{ fromId: string; toId: string }>;
}

export type ComponentType =
  | 'makeshift_stash'
  | 'fire_pit'
  | 'grub_farm'
  | 'den'
  | 'egg_nest'
  | 'shaman_workshop'
  | 'armory'
  | 'treasure_horde'
  | 'clayworks'
  | 'cache';

export type EnhancementType =
  | 'ladder'
  | 'pit_trap'
  | 'disguised_entrance'
  | 'weapon_trap'
  | 'rock_fall_trap'
  | 'net_trap';

export interface InscribedTabletRecord {
  id: string;
  factId: string;
  inscribedDay: number;
  inscribedBy: string;
}

export interface ChamberSlot {
  index: number;
  component: ComponentType | null;
  buildingComponent: ComponentType | null;
  buildProgress: number; // 0-100
  deliveredMaterials: ItemInventory;
  workProgress: number; // 0-100 operational progress
  craftingItemId?: ItemId | null; // Active equipment/pottery recipe queued at shaman_workshop / armory / clayworks
  craftQueueCount?: number; // Remaining units to craft in current batch
  craftProgress?: number; // 0-100 crafting progress for current unit
  inscribingFactId?: string | null; // Active cuneiform Fact inscription queued at clayworks
  inscribeProgress?: number; // 0-100 inscription progress
  lit: boolean; // Used by fire_pit
  fuelBuffer: number; // Wood fuel remaining inside fire_pit (0-100 = 1 wood unit)
  autoGatherEggs?: boolean; // Used by egg_nest (defaults true)
  stored: ItemInventory; // Physical inventory for makeshift_stash / cache / treasure_horde / armory
  allowedCategories: ItemCategory[] | null; // Optional per-slot storage filter override
}

export interface Chamber {
  id: string;
  name: string;
  size: 'small' | 'large';
  pos: { x: number; y: number };
  excavated: boolean;
  digProgress: number; // 0-100
  expandingToLarge: boolean;
  expandProgress: number; // 0-100
  slots: ChamberSlot[];
  component: ComponentType | null; // Mirror of slots[0].component for convenience
  workProgress: number; // Mirror of slots[0].workProgress for convenience
  floorPile: ItemInventory;
  spoilProgress: number; // 0-100 loose food spoilage timer
  env: {
    heat: number;
    light: number;
    smoke: number;
    materialInfluence: Partial<Record<MaterialTag, number>>;
    elementalTag: ElementalTag;
  };
}

export type PocketVisibility = 'hidden' | 'sensed' | 'revealed' | 'excavated';

export interface GeologicalPocket {
  id: string;
  name: string;
  pos: { x: number; y: number };
  elementalTag: Exclude<ElementalTag, 'none'>;
  visibility: PocketVisibility;
  richness: 'standard' | 'rich';
}

export interface Connection {
  id: string;
  fromId: string; // 'SURFACE' or chamberId
  toId: string;
  enhancements: EnhancementType[];
}

export interface CaveModifier {
  id: string;
  name: string;
  source: string;
  traitBonuses?: Partial<Record<TraitKey, number>>;
  stealthBonus?: number;
  healingMult?: number;
  expiresTick: number | null;
}

export interface Cave {
  id: string;
  name: string;
  worldNodeId: string;
  surfacePos: { x: number; y: number };
  metrics: {
    visibility: number;
    wealth: number;
    reputation: number;
  };
  stockpiles: ItemInventory;
  safeStockpiles: ItemInventory;
  storageUsedBulk: number;
  storageCapBulk: number;
  forageFilter: ForageCategoryTag[];
  shamanForageAutoPilot: boolean;
  autoForageThresholdDays: number; // 0 = disabled, e.g. 1.25 = auto-forage below 1.25 days of food
  foodReserveDays: number; // Derived remaining days of edible food at current colony burn
  jobPriorities?: Partial<Record<JobPriorityKey, number>>; // Optional player overrides (1-150)
  breedingEnabled: boolean;
  revealedToOutsiders?: boolean;
  lastRaidCheckDay?: number;
  lastRaidDay?: number;
  inscribedTablets?: InscribedTabletRecord[];
  activeModifiers: CaveModifier[];
  foodLedger: {
    producedToday: number;
    consumedToday: number;
    spoiledToday: number;
    projectedNetPerDay: number;
  };
  chambers: Record<string, Chamber>;
  connections: Record<string, Connection>;
  pockets: Record<string, GeologicalPocket>;
  guests: CaveGuest[];
  notionTransfers?: NotionTransfer[];
}

export interface CritterHaulTask {
  kind: 'build_input' | 'craft_input' | 'store_loose' | 'refuel_fire' | 'haul_egg';
  sourceChamberId: string;
  sourceSlotIndex: number | null; // null = floorPile / floor egg
  destChamberId: string;
  destSlotIndex: number;
  items: ItemInventory;
  eggId?: string;
  pickedUp: boolean;
}

export type CritterActivity =
  | 'idle'
  | 'working'
  | 'digging'
  | 'building'
  | 'hauling'
  | 'fetching_rations'
  | 'sleeping_bed'
  | 'sleeping_floor'
  | 'tending_wounds'
  | 'conveying_notion'
  | 'receiving_notion'
  | 'fighting'
  | 'fleeing'
  | 'on_mission';

export interface WitnessedEvent {
  id: string;
  tick: number;
  domain: CognitiveDomain;
  tag: string;
  summary: string;
  reflected: boolean;
}

export interface CritterBuff {
  id: string;
  name: string;
  source: string;
  remainingTicks: number;
  healPerTick?: number;
  bedHealMult?: number;
  traitBonuses?: Partial<Record<TraitKey, number>>;
  stealthBonus?: number;
}

export interface CritterEquipment {
  head: ItemId | null;
  body: ItemId | null;
  mainHand: ItemId | null;
  offHand: ItemId | null;
}

export type IncubationQuality = 'runt' | 'normal' | 'robust';

export interface EggExposure {
  heatTicks: number;
  lightTicks: number;
  materials: Partial<Record<MaterialTag, number>>;
  elemental: Record<string, number>;
}

export interface DonorGeneticsSnapshot {
  donorId: string;
  donorName: string;
  archetype: Critter['archetype'];
  scaleColor: string;
  size: number;
  traits: Record<TraitKey, number>;
}

export interface EggLineageImprint {
  archetype: Exclude<Critter['archetype'], 'base' | 'dragon_hatchling'>;
  scaleColor: string;
}

export interface Critter {
  id: string;
  name: string;
  caveId: string;
  role: 'shaman' | 'worker' | 'hatchling';
  archetype: 'base' | 'ember' | 'shadow' | 'burrower' | 'dragon_hatchling';
  sex: CritterSex;
  sexCycleProgress: number; // 0-100 along sequential hermaphroditism arc
  fertilized: boolean;
  donorId: string | null;
  donorSnapshot: DonorGeneticsSnapshot | null;
  gestationProgress: number; // 0-100
  postLayCooldownTicks: number;
  allowBreeding: boolean;
  parentNames: [string, string] | null;
  imprintedArchetype?: EggLineageImprint['archetype'] | null;
  geneticSizeOffset?: number;
  incubationQuality?: IncubationQuality;
  incubationSizeOffset?: number;
  incubationTraitDeltas?: Partial<Record<TraitKey, number>>;
  isFoundingShaman: boolean;
  apprenticeshipProgress: number; // 0-100
  notions: CritterNotion[];
  maxNotions?: number;
  notionsSparked: number;
  size: number; // ~0.55 as hatchling growing to ~0.85-1.25 as adult
  birthTick: number; // Simulation tick when this critter spawned or hatched
  scaleColor: string; // Hex color established at hatching from eggExposure / lineageImprint
  needs: { hunger: number; energy: number; health: number }; // 0-100
  traits: Record<TraitKey, number>; // 1-10 innate traits
  domainExperience: Record<CognitiveDomain, number>; // 0-100 per domain
  witnessedEvents: WitnessedEvent[];
  eggExposure: EggExposure;
  dietExposure: Record<string, number>; // Food/material tags consumed while growing
  preferredFoodTags: string[];
  requiredFoodTags: string[];
  equipment: CritterEquipment;
  activeBuffs: CritterBuff[];
  growthProgress: number; // 0-100 (100 for adult critters)
  carriedRations: ItemId[]; // Up to 2 meal rations carried in personal waist pouch
  cargo: ItemInventory; // Physically carried mixed-item load up to derived carryBulk
  carryingEggId: string | null; // Physically carried floor Egg en route to an Egg Nest
  haulTask: CritterHaulTask | null;
  activity: CritterActivity;
  sleepingChamberId: string | null;
  sleepingSlotIndex: number | null;
  starvingAlerted: boolean;
  jobDuties: Record<JobDuty, boolean>;
  assignment: {
    mode: 'idle' | 'chamber' | 'mission';
    targetId: string | null;
    slotIndex: number | null; // null = chamber dig/expand, 0..2 = specific slot
    pinned?: boolean; // true = manual player pin; false/undefined = Free-Agent Job Board claim
  };
  location: {
    chamberId: string; // chamberId or 'SURFACE'
    movingToChamberId: string | null;
    pathQueue: string[];
    travelProgress: number; // 0..1
  };
}

export interface Egg {
  id: string;
  caveId: string;
  chamberId: string;
  nestedSlotIndex: number | null; // null = loose on chamber floor; 0..2 = nestled in an egg_nest slot
  targetNestChamberId?: string | null;
  targetNestSlotIndex?: number | null;
  evenIncubationTicks: number; // Ticks spent actively tended in an Egg Nest (1.0x speed)
  unevenIncubationTicks: number; // Ticks spent untended on floor or in an untended nest (0.25x speed)
  guaranteedSex?: CritterSex | null; // Day 1 soft-lock protection on mandatory starter egg
  lineageImprint: EggLineageImprint | null;
  inheritedTraits: Record<TraitKey, number> | null;
  inheritedSizeOffset: number;
  parentNames: [string, string] | null;
  progress: number; // 0-100
  exposure: EggExposure;
}

export type CognitiveSparkSource = 'observation' | 'reflection' | 'imagination';

export interface CritterNotion {
  id: string;
  defId: string;
  discoveredTick: number;
  source?: CognitiveSparkSource;
  sparkedByCritterId?: string | null;
}

export interface NotionTransfer {
  id: string;
  workshopChamberId: string;
  workshopSlotIndex: number;
  shamanId: string;
  submitterId: string;
  notionInstanceId: string;
  defId: string;
  progressTicks: number;
}

export interface ProgressionState {
  /** @deprecated Single source of truth is now per-critter `critter.notions`. */
  notions: CritterNotion[];
  activeIdeas: Record<
    string,
    {
      defId: string;
      progress: number;
      requiredProgress: number;
      assignedShamanId: string | null;
      originalNotion?: CritterNotion;
    }
  >;
  facts: string[];
  siftedNotionIds?: string[];
  tablets: Record<string, { found: boolean; decodedProgress: number }>;
  activeTabletId?: string | null;
}

export type MissionType =
  | 'gather'
  | 'fish'
  | 'hunt'
  | 'scout'
  | 'thieve'
  | 'raid'
  | 'extort'
  | 'capture';

export type RaiderFaction = 'adventurers' | 'bandits' | 'monsters' | 'slavers' | 'villagers';
export type RaiderMotive = 'treasure' | 'gold_only' | 'exterminate' | 'food' | 'eggs';
export type RaidPhase = 'warning' | 'invading' | 'retreating';

export interface RaiderUnit {
  id: string;
  name: string;
  faction: RaiderFaction;
  hp: number;
  maxHp: number;
  attack: number;
  armor: number;
  carryCapacity: number;
  cargo: ItemInventory;
  stolenEggIds: string[];
  stolenEggs?: Egg[];
  stunTicks: number;
  nettedTicks: number;
  location: {
    nodeId: string; // 'SURFACE' or chamberId
    movingToNodeId: string | null;
    pathQueue: string[];
    travelProgress: number;
  };
}

export interface RaidHitMarker {
  id: string;
  nodeId: string;
  text: string;
  color: string;
  expiresTick: number;
}

export interface ActiveRaid {
  id: string;
  caveId: string;
  sourceWorldNodeId: string | null;
  faction: RaiderFaction;
  motive: RaiderMotive;
  label: string;
  phase: RaidPhase;
  warningTicksRemaining: number;
  startTick: number;
  elapsedTicks: number;
  initialTotalHp: number;
  lootQuotaValue: number;
  triggeredTraps: Record<string, EnhancementType[]>;
  raiders: RaiderUnit[];
  smashedEggs: number;
  raidersDefeated: number;
  nextCombatTick: number;
  parleyed: boolean;
  rallyChamberId?: string | null;
  ralliedCritterIds?: string[];
  hitMarkers?: RaidHitMarker[];
}

export interface PendingMissionChallenge {
  challengeId: string;
  spottedClearly: boolean;
  stayedHidden: boolean;
  unavoidable: boolean;
}

export interface ActiveMission {
  id: string;
  type: MissionType;
  originCaveId: string;
  targetNodeId: string;
  critterIds: string[];
  filterCategories: ForageCategoryTag[];
  interactive: boolean;
  startTick: number;
  durationTicks: number; // Max foray duration before heading home
  elapsedTicks: number;
  nextChallengeTick: number;
  encountersResolved: number;
  collectedLoot: ItemInventory;
  pendingChallenge: PendingMissionChallenge | null;
  resolved: boolean;
}

export interface CaveGuest {
  id: string;
  type: 'ogre' | 'necromancer';
  chamberId: string;
  satisfaction: number;
  ambition: number;
  nextDemandTick: number;
}

export interface WorldState {
  nodes: Record<
    string,
    {
      id: string;
      name: string;
      type: 'cave' | 'outpost_site' | 'forest' | 'river' | 'village' | 'castle' | 'ruins';
      pos: { x: number; y: number };
      discovered: boolean;
      hostility: number;
      lastRaidedDay?: number;
      extortedUntilDay?: number;
    }
  >;
}

export interface GameEventChoice {
  id: string;
  label: string;
  description: string;
}

export interface GameEvent {
  id: string;
  tick: number;
  title: string;
  body: string;
  tone: 'info' | 'warning' | 'danger' | 'discovery';
  missionId?: string;
  raidId?: string;
  prodigyCritterId?: string;
  choices: GameEventChoice[];
}

export interface LogEntryDetails {
  kind?: 'hatch';
  title?: string;
  detail?: string;
  focusEntity?: {
    type: SelectableEntityType;
    id: string;
    label: string;
  };
  openModal?: 'mind' | 'missions' | 'roster';
}

export interface LogEntry {
  id: string;
  tick: number;
  day: number;
  tone: 'info' | 'good' | 'warning' | 'danger' | 'discovery';
  text: string;
  details?: LogEntryDetails;
}
