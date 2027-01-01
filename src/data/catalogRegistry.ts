import { ComponentType, EnhancementType, ItemId } from '../types/state';
import rawComponentsCatalog from './catalog/components.json';
import rawIncubationCatalog from './catalog/incubation.json';
import rawItemsCatalog from './catalog/items.json';
import rawMissionsCatalog from './catalog/missions.json';
import rawProgressionCatalog from './catalog/progression.json';
import rawVisualsCatalog from './catalog/visuals.json';
import {
  COMPONENT_CATALOG,
  ComponentDefinition,
  ENHANCEMENT_CATALOG,
  EnhancementDefinition
} from './components';
import {
  INCUBATION_RULE_DEFS,
  INCUBATION_TUNING,
  IncubationRuleDef,
  IncubationTuning,
  syncIncubationRulesFromDefs
} from './incubation';
import { ITEM_CATALOG, ItemDefinition } from './items';
import {
  ForageChallenge,
  MISSION_TABLES,
  RegionalMissionTableKey,
  SURFACE_FORAGE_TABLE
} from './missions';
import {
  BASELINE_DAY1_FACTS,
  FACT_CATALOG,
  FactDefinition,
  NOTION_CATALOG,
  NotionDefinition,
  TABLET_CATALOG,
  TabletDefinition
} from './progression';
import { EntityVisualSpec, VISUAL_CATALOG } from './visuals';

export interface CatalogBundle {
  items: Record<ItemId, ItemDefinition>;
  components: Record<ComponentType, ComponentDefinition>;
  enhancements: Record<EnhancementType, EnhancementDefinition>;
  notions: Record<string, NotionDefinition>;
  facts: Record<string, FactDefinition>;
  tablets: Record<string, TabletDefinition>;
  baselineDay1Facts: string[];
  surfaceForageTable: ForageChallenge[];
  missionTables: Record<RegionalMissionTableKey, ForageChallenge[]>;
  incubationRules: IncubationRuleDef[];
  incubationTuning?: IncubationTuning;
  visuals: Record<string, EntityVisualSpec>;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function mutateObjectPropertiesInPlace<T extends object>(target: T, nextValue: T): void {
  const targetRecord = target as Record<string, unknown>;
  const nextRecord = cloneJson(nextValue) as Record<string, unknown>;

  for (const existingKey of Object.keys(targetRecord)) {
    if (!(existingKey in nextRecord)) {
      delete targetRecord[existingKey];
    }
  }
  for (const [key, val] of Object.entries(nextRecord)) {
    targetRecord[key] = val;
  }
}

function mutateRecordCatalogInPlace<T extends object>(
  target: Record<string, T>,
  incoming: Record<string, T>
): void {
  for (const existingKey of Object.keys(target)) {
    if (!(existingKey in incoming)) {
      delete target[existingKey];
    }
  }

  for (const [key, incomingItem] of Object.entries(incoming)) {
    const existingItem = target[key];
    if (existingItem && typeof existingItem === 'object' && !Array.isArray(existingItem)) {
      mutateObjectPropertiesInPlace(existingItem, incomingItem);
    } else {
      target[key] = cloneJson(incomingItem);
    }
  }
}

export function getCatalogBundle(): CatalogBundle {
  return {
    items: cloneJson(ITEM_CATALOG),
    components: cloneJson(COMPONENT_CATALOG),
    enhancements: cloneJson(ENHANCEMENT_CATALOG),
    notions: cloneJson(NOTION_CATALOG),
    facts: cloneJson(FACT_CATALOG),
    tablets: cloneJson(TABLET_CATALOG),
    baselineDay1Facts: cloneJson(BASELINE_DAY1_FACTS),
    surfaceForageTable: cloneJson(SURFACE_FORAGE_TABLE),
    missionTables: cloneJson(MISSION_TABLES),
    incubationRules: cloneJson(INCUBATION_RULE_DEFS),
    incubationTuning: cloneJson(INCUBATION_TUNING),
    visuals: cloneJson(VISUAL_CATALOG)
  };
}

export function applyCatalogBundleInMemory(partial: Partial<CatalogBundle>): void {
  if (partial.items) {
    mutateRecordCatalogInPlace(
      ITEM_CATALOG as unknown as Record<string, ItemDefinition>,
      partial.items as unknown as Record<string, ItemDefinition>
    );
  }

  if (partial.components) {
    mutateRecordCatalogInPlace(
      COMPONENT_CATALOG as unknown as Record<string, ComponentDefinition>,
      partial.components as unknown as Record<string, ComponentDefinition>
    );
  }

  if (partial.enhancements) {
    mutateRecordCatalogInPlace(
      ENHANCEMENT_CATALOG as unknown as Record<string, EnhancementDefinition>,
      partial.enhancements as unknown as Record<string, EnhancementDefinition>
    );
  }

  if (partial.notions) {
    mutateRecordCatalogInPlace(NOTION_CATALOG, partial.notions);
  }

  if (partial.facts) {
    mutateRecordCatalogInPlace(FACT_CATALOG, partial.facts);
  }

  if (partial.tablets) {
    mutateRecordCatalogInPlace(TABLET_CATALOG, partial.tablets);
  }

  if (partial.baselineDay1Facts) {
    BASELINE_DAY1_FACTS.splice(
      0,
      BASELINE_DAY1_FACTS.length,
      ...cloneJson(partial.baselineDay1Facts)
    );
  }

  if (partial.surfaceForageTable) {
    SURFACE_FORAGE_TABLE.splice(
      0,
      SURFACE_FORAGE_TABLE.length,
      ...cloneJson(partial.surfaceForageTable)
    );
  }

  if (partial.missionTables) {
    mutateRecordCatalogInPlace(
      MISSION_TABLES as unknown as Record<string, object>,
      partial.missionTables as unknown as Record<string, object>
    );
  }

  if (partial.incubationRules) {
    INCUBATION_RULE_DEFS.splice(
      0,
      INCUBATION_RULE_DEFS.length,
      ...cloneJson(partial.incubationRules)
    );
    syncIncubationRulesFromDefs();
  }

  if (partial.incubationTuning) {
    mutateObjectPropertiesInPlace(INCUBATION_TUNING, partial.incubationTuning);
  }

  if (partial.visuals) {
    mutateRecordCatalogInPlace(VISUAL_CATALOG, partial.visuals);
  }
}

export function resetCatalogBundleToDefaults(): CatalogBundle {
  const defaults: CatalogBundle = {
    items: cloneJson(rawItemsCatalog.items as unknown as Record<ItemId, ItemDefinition>),
    components: cloneJson(
      rawComponentsCatalog.components as unknown as Record<ComponentType, ComponentDefinition>
    ),
    enhancements: cloneJson(
      rawComponentsCatalog.enhancements as unknown as Record<
        EnhancementType,
        EnhancementDefinition
      >
    ),
    notions: cloneJson(rawProgressionCatalog.notions as unknown as Record<string, NotionDefinition>),
    facts: cloneJson(rawProgressionCatalog.facts as unknown as Record<string, FactDefinition>),
    tablets: cloneJson(rawProgressionCatalog.tablets as unknown as Record<string, TabletDefinition>),
    baselineDay1Facts: cloneJson(rawProgressionCatalog.baselineDay1Facts),
    surfaceForageTable: cloneJson(
      rawMissionsCatalog.surfaceForageTable as unknown as ForageChallenge[]
    ),
    missionTables: cloneJson(
      ((
        rawMissionsCatalog as unknown as {
          missionTables?: Record<RegionalMissionTableKey, ForageChallenge[]>;
        }
      ).missionTables ?? {
        fish: [],
        hunt: [],
        scout: [],
        thieve: [],
        raid: [],
        extort: [],
        capture: []
      })
    ),
    incubationRules: cloneJson(
      rawIncubationCatalog.incubationRules as unknown as IncubationRuleDef[]
    ),
    incubationTuning: cloneJson(
      (rawIncubationCatalog as unknown as { incubationTuning: IncubationTuning }).incubationTuning
    ),
    visuals: cloneJson(rawVisualsCatalog.visuals as unknown as Record<string, EntityVisualSpec>)
  };
  applyCatalogBundleInMemory(defaults);
  return getCatalogBundle();
}
