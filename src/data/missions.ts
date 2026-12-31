import { CognitiveDomain, ForageCategoryTag, ItemId, MissionType } from '../types/state';
import rawMissionsCatalog from './catalog/missions.json';

export interface ForageChallenge {
  id: string;
  weight: number;
  title: string;
  categories: ForageCategoryTag[];
  primaryDomain: CognitiveDomain;
  difficulty: number; // 1-10 challenge difficulty
  stealthDifficulty: number; // 1-10 threshold to stay undetected at outset
  awarenessDifficulty: number; // 1-10 threshold to perceive clear rewards & risks
  unavoidableByDefault: boolean;
  riskLevel: 'low' | 'medium' | 'high';
  clearSummary: string;
  vagueSummary: string;
  successLog: string;
  failureLog: string;
  items: Partial<Record<ItemId, [number, number]>>;
  failHealthDelta: [number, number];
  sparksNotionId: string | null;
  witnessTag: string;
}

export type RegionalMissionTableKey = Exclude<MissionType, 'gather'>;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const SURFACE_FORAGE_TABLE: ForageChallenge[] = cloneJson(
  rawMissionsCatalog.surfaceForageTable as unknown as ForageChallenge[]
);

export const MISSION_TABLES: Record<RegionalMissionTableKey, ForageChallenge[]> = cloneJson(
  ((rawMissionsCatalog as unknown as { missionTables?: Record<RegionalMissionTableKey, ForageChallenge[]> })
    .missionTables ?? {
    fish: [],
    hunt: [],
    scout: [],
    thieve: [],
    raid: [],
    extort: [],
    capture: []
  })
);

export function getMissionTable(type: MissionType): ForageChallenge[] {
  if (type === 'gather') return SURFACE_FORAGE_TABLE;
  const table = MISSION_TABLES[type];
  return table && table.length > 0 ? table : SURFACE_FORAGE_TABLE;
}
