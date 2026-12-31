import { CognitiveDomain, ForageCategoryTag, ItemId } from '../types/state';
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

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const SURFACE_FORAGE_TABLE: ForageChallenge[] = cloneJson(
  rawMissionsCatalog.surfaceForageTable as unknown as ForageChallenge[]
);
