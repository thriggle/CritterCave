export const SAVE_VERSION = 4;
export const AUTOSAVE_STORAGE_KEY = 'critter_cave_autosave_v4';
export const AUTOSAVE_INTERVAL_MS = 30_000;

// Simulation timing
export const TICKS_PER_SECOND_1X = 10;
export const TICKS_PER_SECOND_2X = 20;
export const TICKS_PER_DAY = 1200; // 2 minutes real-time at 1x

// Tunable Intro parameters
export const DEFAULT_INTRO_MAX_TURNS = 8;
export const DEFAULT_INTRO_CARRY_CAPACITY = 3; // Mandatory starter egg takes 0 slots
export const DEFAULT_INTRO_QUICKSTART_POINTS = 6; // Quick Start point-buy budget (actionCost + slotCost)
export const EMERGENCY_ESCAPE_SINGE_DAMAGE = 30; // Shaman starts Day 1 at 70 HP
export const INTRO_TRAVEL_PROGRESS_PER_SECOND = 1.25; // ~0.8s smooth hop animation between intro nodes

// Day 1 baseline rations & caps
export const BASELINE_SURVIVAL_GRUBS = 6;
export const GRUB_SPORES_BONUS_GRUBS = 15;
export const EMBER_JAR_BONUS_WOOD = 4;
export const SHINY_TRINKETS_COPPER = 6;
export const SHINY_TRINKETS_GOLD = 2;

// Spatial mountain cutaway bounds (logical world units 1200 x 800)
export const WORLD_WIDTH = 1200;
export const WORLD_HEIGHT = 800;
export const SURFACE_POS = { x: 210, y: 250 };
export const STARTER_CHAMBER_POS = { x: 350, y: 310 };

export const MIN_CHAMBER_DISTANCE = 95;
export const MAX_TUNNEL_LENGTH = 185;
export const POCKET_REVEAL_RADIUS = MAX_TUNNEL_LENGTH * 1.05; // ~1 hop
export const POCKET_SENSE_RADIUS = MAX_TUNNEL_LENGTH * 2.05; // ~2 hops

// Chamber slots & excavation effort
export const SMALL_CHAMBER_SLOTS = 1;
export const LARGE_CHAMBER_SLOTS = 3;
export const SMALL_DIG_TICKS = 160; // ~16s for 1 critter at 1x
export const LARGE_DIG_TICKS = 560; // 3.5x small chamber effort
export const EXPAND_TO_LARGE_TICKS = 420;

export const SMALL_DIG_YIELD = { stone: 4, clay: 2 };
export const LARGE_DIG_YIELD = { stone: 12, clay: 6 };
export const EXPAND_DIG_YIELD = { stone: 8, clay: 4 };

// Floor pile & spoilage (measured in item bulk size units)
export const FLOOR_CLUTTER_THRESHOLD = 10;
export const FLOOR_MAX_PENALTY = 0.25;
export const FLOOR_SPOIL_TICKS = 450; // Loose floor food loses 1 unit every 45s at 1x

// Critter needs, carrying capacity, & commuting
export const MAX_PERSONAL_RATIONS = 2;
export const BASE_CRITTER_CARRY_BULK = 6; // At size 1.0: holds e.g. 6 grubs (size 1) or 3 stone (size 2)
export const MAX_WITNESSED_EVENTS = 16;
export const TRAVEL_PROGRESS_PER_TICK = 0.045; // ~2.2s per tunnel hop at 1x

// Hunger: drains ~90 points/day -> ~2 rations/day per adult critter (+48 hunger per base ration)
export const HUNGER_DRAIN_PER_TICK_ADULT = 90 / TICKS_PER_DAY; // 0.075 / tick
export const HUNGER_DRAIN_PER_TICK_HATCHLING = 45 / TICKS_PER_DAY;
export const HUNGER_EAT_THRESHOLD = 40;
export const RATION_HUNGER_RESTORE = 48;
export const PREFERRED_FOOD_NUTRITION_MULT = 1.15;
export const STARVATION_HEALTH_DRAIN_PER_TICK = 0.08; // ~125s from 100 -> 0 HP if starving continuously

// Energy: drains during active work, recovers fast in Sleeping Den bed or slow on bare stone
export const ENERGY_DRAIN_WORK_PER_TICK = 75 / TICKS_PER_DAY; // ~0.0625 / tick
export const ENERGY_DRAIN_IDLE_PER_TICK = 20 / TICKS_PER_DAY;
export const ENERGY_SLEEP_THRESHOLD = 18;
export const ENERGY_WAKE_THRESHOLD = 95;
export const ENERGY_RECOVER_BED_PER_TICK = 0.48; // ~16s nap in a Den bed at 1x
export const ENERGY_RECOVER_FLOOR_PER_TICK = 0.17; // ~45s nap on bare stone at 1x

// Three-pillar healing
export const BED_HEAL_PER_TICK = 0.14; // ~22 HP per full Den sleep cycle
export const IDLE_RECUPERATE_HEALTH_THRESHOLD = 85; // Idle injured critters seek free Den beds below 85 HP
export const WORKSHOP_BED_HEAL_BONUS_MULT = 1.75; // Staffed Shaman's Workshop boosts colony Den bed healing
export const WORKSHOP_TEND_HEAL_PER_TICK = 0.05; // Direct poultice tending when staffed Shaman has no Idea/Tablet queued

// Grub Farm production: 1 staffed worker produces 3 grubs every 360 ticks -> 10 grubs/day!
export const GRUB_FARM_CYCLE_TICKS = 360;
export const GRUB_FARM_YIELD_GRUBS = 3;

// Fire Pit wood consumption: 1 wood lasts 600 ticks (2 wood / day while lit)
export const FIRE_PIT_TICKS_PER_WOOD = 600;

// Multi-step Surface Foraging
export const SURFACE_FORAGE_MAX_DURATION_TICKS = 320; // Up to ~32s max foray at 1x
export const SURFACE_FORAGE_STEP_TICKS = 65; // Challenge encounter cadence (~4-5 steps max)
export const SURFACE_FORAGE_SKIP_TICKS = 22; // Brief search delay when skipping an off-filter challenge

// Phase 2: Discovery & Shaman's Workshop
export const DEFAULT_MAX_NOTIONS = 3;
export const NOTION_TRANSFER_TICKS = 20;
export const NOTION_SPARK_INTERVAL_TICKS = 150; // Periodic contextual Notion check (~15s at 1x)
export const DEFAULT_TABLET_DECODE_TICKS = 480;

// Phase 2: Underground Smoke & Ventilation
export const SMOKE_SHALLOW_VENT_CAP = 12; // Chambers within 1-2 hops of SURFACE keep smoke <= 12
export const SMOKE_WORK_PENALTY_THRESHOLD = 45;
export const SMOKE_MAX_WORK_PENALTY = 0.35; // Up to -35% work/build speed in smoky chambers
export const SMOKE_COUGH_THRESHOLD = 75;
export const SMOKE_HEALTH_DRAIN_PER_TICK = 0.015; // Mild coughing HP drain when smoke >= 75

// Phase 2: Egg Nest Incubation & Hatchling Maturation
export const EGG_INCUBATION_TICKS = 600; // ~60s at 1x (0.5 Day)
export const EGG_NEST_CAREGIVER_SPEED_BONUS = 0.35; // +35% faster when tended by a staffed worker
export const EGG_EXPOSURE_HEAT_THRESHOLD = 30;
export const EGG_EXPOSURE_LIGHT_THRESHOLD = 22;
export const EGG_EXPOSURE_MATERIAL_THRESHOLD = 10;
export const HATCHLING_MATURATION_TICKS = 600; // ~60s at 1x from hatchling -> adult worker
export const HATCHLING_START_SIZE = 0.55;

// Phase 2.5: Sequential Hermaphroditism, Breeding, Floor Eggs, & Shaman Succession
export const SEX_CYCLE_DAYS_BY_ARCHETYPE = {
  shadow: 6,
  base: 7.5,
  ember: 8.5,
  burrower: 10
} as const;

export const FERTILIZATION_CHECK_INTERVAL_TICKS = 60;
export const FERTILIZATION_MIN_HUNGER = 35;
export const FERTILIZATION_MIN_ENERGY = 30;
export const FERTILIZATION_MALE_ENERGY_COST = 16;
export const FERTILIZATION_FEMALE_HUNGER_COST = 14;

export const GESTATION_DURATION_TICKS = 720; // ~0.6 in-game days
export const POST_LAY_COOLDOWN_TICKS = 1800; // ~1.5 in-game days
export const STARVATION_OOSORPTION_HUNGER_THRESHOLD = 8;
export const STARVATION_OOSORPTION_HUNGER_RESTORE = 38;
export const FLOOR_EGG_VIABLE_TICKS = 3600; // ~3 in-game days before cooling into cold_egg ration

export const LINEAGE_IMPRINT_SINGLE_CHANCE = 0.25;
export const LINEAGE_IMPRINT_MATCHING_PAIR_CHANCE = 0.45;
export const LINEAGE_IMPRINT_MIXED_EACH_CHANCE = 0.2;

export const GIFTED_BROAD_MENTAL_SUM = 26;
export const GIFTED_ARCANE_XP_THRESHOLD = 30;
export const GIFTED_ARCANE_DISCOUNT = 4;
export const GIFTED_SAVANT_TRAIT_MIN = 9;

export const APPRENTICESHIP_DURATION_TICKS = 1800; // ~1.5 in-game days with a Mentor
export const SELF_AWAKENING_DURATION_TICKS = 3600; // ~3.0 in-game days (0.5x self-study speed)
export const APPRENTICE_MENTOR_PONDER_BONUS = 0.2; // +20% pondering speed assist to Mentor

// Autonomous Job Board & Low-Food Auto-Foraging
export const JOB_BOARD_POLL_INTERVAL_TICKS = 10; // 1Hz autonomous job polling
export const DEFAULT_AUTO_FORAGE_THRESHOLD_DAYS = 1.25; // ~1500 ticks of remaining food reserve
export const MAX_CONCURRENT_AUTO_FORAGERS = 2;

// Phase 3: Regional Missions, Tunnel Traps, Clayworks Tablets, & Inward Raids
export const MAX_TRAPS_PER_TUNNEL = 2;
export const MISSION_MAX_SQUAD_SIZE = 3;
export const MISSION_MAX_DURATION_TICKS = 360;
export const MISSION_STEP_TICKS = 65;
export const MISSION_SKIP_TICKS = 22;

export const CLAYWORKS_INSCRIBE_TICKS = 320;
export const CLAYWORKS_INSCRIBE_COST = { clay: 2, wood: 1 } as const;

export const RAID_MIN_POPULATION = 4; // Living critters (including hatchlings)
export const RAID_MIN_THREAT = 15;
export const RAID_REVEAL_VISIBILITY_THRESHOLD = 40;
export const RAID_WARNING_TICKS = 300; // ~0.25 day advance warning before raiders enter SURFACE
export const RAID_COOLDOWN_DAYS = 2;
export const RAIDER_TRAVEL_PROGRESS_PER_TICK = 0.036;
export const RAID_COMBAT_INTERVAL_TICKS = 14;
export const NET_TRAP_VULNERABILITY_MULT = 1.35;
export const NET_TRAP_DURATION_TICKS = 240;
export const ROCK_FALL_STUN_TICKS = 90;
export const PIT_TRAP_DELAY_TICKS = 70;
