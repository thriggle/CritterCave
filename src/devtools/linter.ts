import { ComponentDefinition, EnhancementDefinition } from '../data/components';
import {
  BASE_CRITTER_CARRY_BULK,
  FIRE_PIT_TICKS_PER_WOOD,
  GRUB_FARM_CYCLE_TICKS,
  GRUB_FARM_YIELD_GRUBS,
  HUNGER_DRAIN_PER_TICK_ADULT,
  HUNGER_DRAIN_PER_TICK_HATCHLING,
  RATION_HUNGER_RESTORE,
  SURFACE_FORAGE_MAX_DURATION_TICKS,
  SURFACE_FORAGE_SKIP_TICKS,
  SURFACE_FORAGE_STEP_TICKS,
  TICKS_PER_DAY,
  TICKS_PER_SECOND_1X
} from '../data/constants';
import { IncubationRuleDef } from '../data/incubation';
import { getItemCategory, getItemSize, ItemDefinition, itemHasTag } from '../data/items';
import { ForageChallenge } from '../data/missions';
import { FactDefinition, NotionDefinition } from '../data/progression';
import {
  ALL_FORAGE_CATEGORIES,
  Critter,
  EggExposure,
  ForageCategoryTag,
  ItemId,
  MaterialTag
} from '../types/state';

// ============================================================================
// Structural Catalog Types
// ============================================================================

export type LintNotionDef = NotionDefinition;

export interface LintTabletDef {
  id: string;
  name: string;
  description: string;
  decodeTicks: number;
  unlocksFactId: string;
}

export type LintIncubationRuleDef = IncubationRuleDef;

// ============================================================================
// 1. Progression DAG Builder & Live Graph Linter
// ============================================================================

export type DagNodeKind =
  | 'trigger'
  | 'notion'
  | 'tablet'
  | 'idea'
  | 'fact'
  | 'unlock';

export interface DagNode {
  id: string;
  rawId: string;
  kind: DagNodeKind;
  subKind?:
    | 'baseline'
    | 'component'
    | 'enhancement'
    | 'archetype'
    | 'equipment'
    | 'flawed_sift'
    | 'system';
  column: 0 | 1 | 2 | 3 | 4;
  label: string;
  subtitle: string;
  hasError: boolean;
  hasWarning: boolean;
}

export interface DagEdge {
  from: string;
  to: string;
  label?: string;
  broken?: boolean;
  prerequisite?: boolean;
}

export interface DagLintIssue {
  severity: 'error' | 'warning';
  code:
    | 'MISSING_REQUIRED_FACT'
    | 'MISSING_REQUIRED_COMPONENT'
    | 'MISSING_UNLOCK_FACT'
    | 'MISSING_SPARK_NOTION'
    | 'MISSING_CRAFT_ITEM'
    | 'ORPHAN_FACT'
    | 'DEAD_END_FACT'
    | 'CYCLE_DETECTED';
  entityType:
    | 'notion'
    | 'fact'
    | 'tablet'
    | 'component'
    | 'enhancement'
    | 'item'
    | 'forage_outcome'
    | 'incubation_rule'
    | 'graph';
  entityId: string;
  referencedId?: string;
  message: string;
}

export interface ProgressionDagLintResult {
  valid: boolean;
  issues: DagLintIssue[];
  errors: DagLintIssue[];
  warnings: DagLintIssue[];
  nodes: DagNode[];
  edges: DagEdge[];
}

export interface ProgressionLintInput {
  items?: Record<ItemId, ItemDefinition>;
  notions: Record<string, LintNotionDef>;
  facts: Record<string, FactDefinition>;
  tablets?: Record<string, LintTabletDef> | LintTabletDef[];
  baselineFacts: string[];
  components: Record<string, ComponentDefinition>;
  enhancements: Record<string, EnhancementDefinition>;
  forageOutcomes?: ForageChallenge[];
  incubationRules?: LintIncubationRuleDef[];
  strictFuturePhaseFacts?: boolean;
}

const SYSTEMIC_FACT_HOOKS: Record<string, string> = {
  den: 'Day 1 Sleeping Den Craft',
  cache: 'Day 1 Stone Cache Craft',
  foraging: 'Multi-Step Surface Foraging',
  brood_discipline: 'Colony & Per-Critter Breeding Toggles',
  job_prioritization: 'Colony Job Priority Controls',
  shell_heraldry: 'Lineage Imprint & Scale-Cycle Reveal',
  shaman_regalia: 'Workshop Apprentice Seat & Totem Regalia',
  large_chambers: '3-Slot Large Chambers & Expansion',
  crude_language: 'Extortion, Raid Parley & Cave Guest Bargaining',
  shaman_workshop: "Shaman's Workshop Sanctum",
  draconic_lore_1: 'Draconic Rite I (Endgame Lore)',
  draconic_lore_2: 'Draconic Rite II (Endgame Lore)',
  fishing: 'Regional Fish Expeditions',
  hunting: 'Regional Hunt Expeditions',
  scouting: 'Regional Scout Expeditions (Fog-of-War)',
  capture: 'Regional Capture Expeditions',
  thieving: 'Regional Stealth Thieve Expeditions',
  raiding: 'Regional Armed Raid Expeditions',
  extortion: 'Regional Tribute Extort Expeditions',
  written_records: 'Clayworks Cuneiform Tablet Records'
};

export function normalizeTabletsMap(
  tablets?: Record<string, LintTabletDef> | LintTabletDef[]
): Record<string, LintTabletDef> {
  if (!tablets) return {};
  if (Array.isArray(tablets)) {
    const out: Record<string, LintTabletDef> = {};
    for (const t of tablets) {
      if (t && t.id) out[t.id] = t;
    }
    return out;
  }
  return tablets;
}

export function lintProgressionDag(input: ProgressionLintInput): ProgressionDagLintResult {
  const tabletsMap = normalizeTabletsMap(input.tablets);
  const issues: DagLintIssue[] = [];
  const nodesMap = new Map<string, DagNode>();
  const edges: DagEdge[] = [];

  const addNode = (node: DagNode): void => {
    if (!nodesMap.has(node.id)) {
      nodesMap.set(node.id, node);
    }
  };

  if (input.baselineFacts.length > 0) {
    addNode({
      id: 'trigger:__baseline__',
      rawId: '__baseline__',
      kind: 'trigger',
      subKind: 'baseline',
      column: 0,
      label: 'Day 1 Instincts',
      subtitle: `${input.baselineFacts.length} baseline facts`,
      hasError: false,
      hasWarning: false
    });
  }

  for (const fact of Object.values(input.facts)) {
    addNode({
      id: `fact:${fact.id}`,
      rawId: fact.id,
      kind: 'fact',
      column: 3,
      label: fact.name || fact.id,
      subtitle: `${fact.category} • ${fact.id}`,
      hasError: false,
      hasWarning: false
    });
  }

  for (const baseFactId of input.baselineFacts) {
    if (!input.facts[baseFactId]) {
      issues.push({
        severity: 'error',
        code: 'MISSING_UNLOCK_FACT',
        entityType: 'fact',
        entityId: baseFactId,
        referencedId: baseFactId,
        message: `Baseline Day 1 fact "${baseFactId}" does not exist in FACT_CATALOG.`
      });
    } else {
      edges.push({
        from: 'trigger:__baseline__',
        to: `fact:${baseFactId}`,
        label: 'Day 1'
      });
    }
  }

  for (const notion of Object.values(input.notions)) {
    const notionNodeId = `notion:${notion.id}`;
    const ideaNodeId = `idea:${notion.id}`;

    addNode({
      id: notionNodeId,
      rawId: notion.id,
      kind: 'notion',
      column: 1,
      label: notion.name || notion.id,
      subtitle: `${notion.isFlawed ? 'Flawed Hunch' : 'Notion'} • ${notion.id}`,
      hasError: false,
      hasWarning: false
    });

    addNode({
      id: ideaNodeId,
      rawId: notion.id,
      kind: 'idea',
      column: 2,
      label: `${notion.isFlawed ? 'Sift' : 'Ponder'}: ${notion.name || notion.id}`,
      subtitle: `${notion.ponderTicks} ticks in Workshop`,
      hasError: false,
      hasWarning: false
    });

    edges.push({
      from: notionNodeId,
      to: ideaNodeId,
      label: notion.isFlawed ? 'sift' : 'ponder'
    });

    const triggers = notion.triggers ?? [];
    for (const trig of triggers) {
      const trigNodeId = `trigger:${trig}`;
      addNode({
        id: trigNodeId,
        rawId: trig,
        kind: 'trigger',
        column: 0,
        label: formatTriggerLabel(trig),
        subtitle: `Trigger • ${trig}`,
        hasError: false,
        hasWarning: false
      });
      edges.push({ from: trigNodeId, to: notionNodeId });
    }

    for (const reqFactId of notion.requiredFacts ?? []) {
      if (!input.facts[reqFactId]) {
        issues.push({
          severity: 'error',
          code: 'MISSING_REQUIRED_FACT',
          entityType: 'notion',
          entityId: notion.id,
          referencedId: reqFactId,
          message: `Notion "${notion.id}" requiredFacts references missing Fact "${reqFactId}".`
        });
      } else {
        edges.push({
          from: `fact:${reqFactId}`,
          to: notionNodeId,
          label: 'requires',
          prerequisite: true
        });
      }
    }

    for (const reqCompId of notion.requiredBuiltComponents ?? []) {
      const compDef = input.components[reqCompId];
      if (!compDef) {
        issues.push({
          severity: 'error',
          code: 'MISSING_REQUIRED_COMPONENT',
          entityType: 'notion',
          entityId: notion.id,
          referencedId: reqCompId,
          message: `Notion "${notion.id}" requiredBuiltComponents references missing Component "${reqCompId}".`
        });
      } else {
        const trigNodeId = `trigger:req_built_${reqCompId}`;
        addNode({
          id: trigNodeId,
          rawId: reqCompId,
          kind: 'trigger',
          column: 0,
          label: `Built: ${compDef.name}`,
          subtitle: `Requires built room • ${reqCompId}`,
          hasError: false,
          hasWarning: false
        });
        edges.push({
          from: trigNodeId,
          to: notionNodeId,
          label: 'requires',
          prerequisite: true
        });
        if (
          !notion.isFlawed &&
          compDef.requiredFact &&
          compDef.requiredFact === notion.unlocksFactId
        ) {
          issues.push({
            severity: 'error',
            code: 'CYCLE_DETECTED',
            entityType: 'notion',
            entityId: notion.id,
            referencedId: reqCompId,
            message: `Notion "${notion.id}" requires built "${reqCompId}", which itself requires Fact "${compDef.requiredFact}" unlocked by this Notion.`
          });
        }
      }
    }

    if (notion.requiresLargeChamber) {
      const trigNodeId = 'trigger:req_large_chamber';
      addNode({
        id: trigNodeId,
        rawId: 'large_chamber',
        kind: 'trigger',
        column: 0,
        label: 'Built: Large Chamber',
        subtitle: 'Requires excavated 3-slot chamber',
        hasError: false,
        hasWarning: false
      });
      edges.push({
        from: trigNodeId,
        to: notionNodeId,
        label: 'requires',
        prerequisite: true
      });
      if (!notion.isFlawed && notion.unlocksFactId === 'large_chambers') {
        issues.push({
          severity: 'error',
          code: 'CYCLE_DETECTED',
          entityType: 'notion',
          entityId: notion.id,
          referencedId: 'large_chambers',
          message: `Notion "${notion.id}" requires an excavated Large Chamber, which itself requires Fact "large_chambers" unlocked by this Notion.`
        });
      }
    }

    if (notion.isFlawed) {
      const siftNodeId = `unlock:sift_${notion.id}`;
      addNode({
        id: siftNodeId,
        rawId: notion.id,
        kind: 'unlock',
        subKind: 'flawed_sift',
        column: 4,
        label: `Sifted: ${notion.name || notion.id}`,
        subtitle: `+${notion.primaryDomain ?? 'arcane'} wisdom`,
        hasError: false,
        hasWarning: false
      });
      edges.push({ from: ideaNodeId, to: siftNodeId, label: 'refutes' });
    } else if (!notion.unlocksFactId || !input.facts[notion.unlocksFactId]) {
      issues.push({
        severity: 'error',
        code: 'MISSING_UNLOCK_FACT',
        entityType: 'notion',
        entityId: notion.id,
        referencedId: notion.unlocksFactId,
        message: `Notion "${notion.id}" unlocks missing Fact "${notion.unlocksFactId}".`
      });
      const missingFactNodeId = `fact:__missing_${notion.unlocksFactId || 'empty'}__`;
      addNode({
        id: missingFactNodeId,
        rawId: notion.unlocksFactId || '(none)',
        kind: 'fact',
        column: 3,
        label: `? Missing Fact: ${notion.unlocksFactId || '(empty)'}`,
        subtitle: 'Broken reference',
        hasError: true,
        hasWarning: false
      });
      edges.push({ from: ideaNodeId, to: missingFactNodeId, broken: true });
    } else {
      edges.push({ from: ideaNodeId, to: `fact:${notion.unlocksFactId}`, label: 'unlocks' });
    }
  }

  for (const outcome of input.forageOutcomes ?? []) {
    if (!outcome.sparksNotionId) continue;
    const trigId = `trigger:forage_${outcome.id}`;
    addNode({
      id: trigId,
      rawId: outcome.id,
      kind: 'trigger',
      column: 0,
      label: `Forage: ${outcome.title}`,
      subtitle: `Weight ${outcome.weight}`,
      hasError: false,
      hasWarning: false
    });

    if (!input.notions[outcome.sparksNotionId]) {
      issues.push({
        severity: 'error',
        code: 'MISSING_SPARK_NOTION',
        entityType: 'forage_outcome',
        entityId: outcome.id,
        referencedId: outcome.sparksNotionId,
        message: `Forage challenge "${outcome.id}" sparks missing Notion "${outcome.sparksNotionId}".`
      });
      nodesMap.get(trigId)!.hasError = true;
    } else {
      edges.push({ from: trigId, to: `notion:${outcome.sparksNotionId}`, label: 'sparks' });
    }
  }

  for (const tablet of Object.values(tabletsMap)) {
    const tabNodeId = `tablet:${tablet.id}`;
    const decNodeId = `idea:decode_${tablet.id}`;

    addNode({
      id: tabNodeId,
      rawId: tablet.id,
      kind: 'tablet',
      column: 1,
      label: tablet.name || tablet.id,
      subtitle: `Draconic Tablet • ${tablet.id}`,
      hasError: false,
      hasWarning: false
    });

    addNode({
      id: decNodeId,
      rawId: tablet.id,
      kind: 'idea',
      column: 2,
      label: `Decode: ${tablet.name || tablet.id}`,
      subtitle: `${tablet.decodeTicks} ticks in Workshop`,
      hasError: false,
      hasWarning: false
    });

    edges.push({ from: tabNodeId, to: decNodeId, label: 'decode' });

    if (!tablet.unlocksFactId || !input.facts[tablet.unlocksFactId]) {
      issues.push({
        severity: 'error',
        code: 'MISSING_UNLOCK_FACT',
        entityType: 'tablet',
        entityId: tablet.id,
        referencedId: tablet.unlocksFactId,
        message: `Tablet "${tablet.id}" unlocks missing Fact "${tablet.unlocksFactId}".`
      });
      nodesMap.get(tabNodeId)!.hasError = true;
      nodesMap.get(decNodeId)!.hasError = true;
    } else {
      edges.push({ from: decNodeId, to: `fact:${tablet.unlocksFactId}`, label: 'reveals' });
    }
  }

  const factConsumers = new Map<string, number>();
  for (const factId of Object.keys(input.facts)) {
    factConsumers.set(factId, 0);
  }

  for (const comp of Object.values(input.components)) {
    const compNodeId = `unlock:comp_${comp.id}`;
    addNode({
      id: compNodeId,
      rawId: comp.id,
      kind: 'unlock',
      subKind: 'component',
      column: 4,
      label: comp.name || comp.id,
      subtitle: `Room (P${comp.phaseAvailable}) • ${comp.id}`,
      hasError: false,
      hasWarning: false
    });

    if (comp.requiredFact) {
      if (!input.facts[comp.requiredFact]) {
        const isUnauthoredPhase3Placeholder =
          !input.strictFuturePhaseFacts &&
          comp.phaseAvailable >= 3 &&
          comp.requiredFact === comp.id;

        const severity: 'error' | 'warning' = isUnauthoredPhase3Placeholder ? 'warning' : 'error';
        issues.push({
          severity,
          code: 'MISSING_REQUIRED_FACT',
          entityType: 'component',
          entityId: comp.id,
          referencedId: comp.requiredFact,
          message: `Component "${comp.id}" requires missing Fact "${comp.requiredFact}".`
        });

        const node = nodesMap.get(compNodeId)!;
        if (severity === 'error') node.hasError = true;
        else node.hasWarning = true;
      } else {
        factConsumers.set(comp.requiredFact, (factConsumers.get(comp.requiredFact) ?? 0) + 1);
        edges.push({ from: `fact:${comp.requiredFact}`, to: compNodeId, label: 'unlocks' });
      }
    } else if (input.facts[comp.id]) {
      factConsumers.set(comp.id, (factConsumers.get(comp.id) ?? 0) + 1);
      edges.push({ from: `fact:${comp.id}`, to: compNodeId, label: 'baseline' });
    }
  }

  for (const enh of Object.values(input.enhancements)) {
    const enhNodeId = `unlock:enh_${enh.id}`;
    addNode({
      id: enhNodeId,
      rawId: enh.id,
      kind: 'unlock',
      subKind: 'enhancement',
      column: 4,
      label: enh.name || enh.id,
      subtitle: `Tunnel Mod • ${enh.id}`,
      hasError: false,
      hasWarning: false
    });

    if (enh.requiredFact) {
      if (!input.facts[enh.requiredFact]) {
        issues.push({
          severity: 'error',
          code: 'MISSING_REQUIRED_FACT',
          entityType: 'enhancement',
          entityId: enh.id,
          referencedId: enh.requiredFact,
          message: `Enhancement "${enh.id}" requires missing Fact "${enh.requiredFact}".`
        });
        nodesMap.get(enhNodeId)!.hasError = true;
      } else {
        factConsumers.set(enh.requiredFact, (factConsumers.get(enh.requiredFact) ?? 0) + 1);
        edges.push({ from: `fact:${enh.requiredFact}`, to: enhNodeId, label: 'unlocks' });
      }
    }
  }

  for (const rule of input.incubationRules ?? []) {
    if (!rule.requiredFact) continue;
    const ruleNodeId = `unlock:arch_${rule.id}`;
    addNode({
      id: ruleNodeId,
      rawId: rule.id,
      kind: 'unlock',
      subKind: 'archetype',
      column: 4,
      label: `${rule.name} (${rule.archetype})`,
      subtitle: `Incubation Rite • ${rule.id}`,
      hasError: false,
      hasWarning: false
    });

    if (!input.facts[rule.requiredFact]) {
      issues.push({
        severity: 'error',
        code: 'MISSING_REQUIRED_FACT',
        entityType: 'incubation_rule',
        entityId: rule.id,
        referencedId: rule.requiredFact,
        message: `Incubation rule "${rule.id}" requires missing Fact "${rule.requiredFact}".`
      });
      nodesMap.get(ruleNodeId)!.hasError = true;
    } else {
      factConsumers.set(rule.requiredFact, (factConsumers.get(rule.requiredFact) ?? 0) + 1);
      edges.push({ from: `fact:${rule.requiredFact}`, to: ruleNodeId, label: 'enables' });
    }
  }

  for (const item of Object.values(input.items ?? {})) {
    if (item.category !== 'equipment' && !item.requiredFact && !item.craftCost) {
      continue;
    }
    const itemNodeId = `unlock:item_${item.id}`;
    addNode({
      id: itemNodeId,
      rawId: item.id,
      kind: 'unlock',
      subKind: 'equipment',
      column: 4,
      label: item.name || item.id,
      subtitle: `Gear • ${item.id}`,
      hasError: false,
      hasWarning: false
    });

    if (item.requiredFact) {
      if (!input.facts[item.requiredFact]) {
        issues.push({
          severity: 'error',
          code: 'MISSING_REQUIRED_FACT',
          entityType: 'item',
          entityId: item.id,
          referencedId: item.requiredFact,
          message: `Item "${item.id}" requires missing Fact "${item.requiredFact}".`
        });
        nodesMap.get(itemNodeId)!.hasError = true;
      } else {
        factConsumers.set(item.requiredFact, (factConsumers.get(item.requiredFact) ?? 0) + 1);
        edges.push({ from: `fact:${item.requiredFact}`, to: itemNodeId, label: 'crafts' });
      }
    }

    if (item.craftCost && input.items) {
      for (const [matId, amt] of Object.entries(item.craftCost)) {
        if (amt > 0 && !input.items[matId]) {
          issues.push({
            severity: 'error',
            code: 'MISSING_CRAFT_ITEM',
            entityType: 'item',
            entityId: item.id,
            referencedId: matId,
            message: `Item "${item.id}" craftCost references missing material item "${matId}".`
          });
          nodesMap.get(itemNodeId)!.hasError = true;
        }
      }
    }
  }

  const unlockedBySomething = new Set<string>(input.baselineFacts);
  for (const n of Object.values(input.notions)) {
    if (!n.isFlawed && n.unlocksFactId) unlockedBySomething.add(n.unlocksFactId);
  }
  for (const t of Object.values(tabletsMap)) {
    if (t.unlocksFactId) unlockedBySomething.add(t.unlocksFactId);
  }
  // Clayworks cuneiform tablet inscription unlocks written_records
  if (input.components['clayworks'] && input.facts['written_records']) {
    unlockedBySomething.add('written_records');
  }

  for (const fact of Object.values(input.facts)) {
    const factNode = nodesMap.get(`fact:${fact.id}`);

    if (!unlockedBySomething.has(fact.id)) {
      issues.push({
        severity: 'warning',
        code: 'ORPHAN_FACT',
        entityType: 'fact',
        entityId: fact.id,
        message: `Fact "${fact.id}" is unreachable (not in BASELINE_DAY1_FACTS, NOTION_CATALOG, or TABLET_CATALOG).`
      });
      if (factNode) factNode.hasWarning = true;
    }

    const consumers = factConsumers.get(fact.id) ?? 0;
    if (consumers === 0) {
      const sysHook = SYSTEMIC_FACT_HOOKS[fact.id];
      if (sysHook) {
        const sysNodeId = `unlock:sys_${fact.id}`;
        addNode({
          id: sysNodeId,
          rawId: fact.id,
          kind: 'unlock',
          subKind: 'system',
          column: 4,
          label: sysHook,
          subtitle: 'Systemic Mechanic',
          hasError: false,
          hasWarning: false
        });
        edges.push({ from: `fact:${fact.id}`, to: sysNodeId, label: 'mechanic' });
      } else {
        issues.push({
          severity: 'warning',
          code: 'DEAD_END_FACT',
          entityType: 'fact',
          entityId: fact.id,
          message: `Dead-end Fact "${fact.id}" does not unlock any room, enhancement, incubation rite, or systemic mechanic.`
        });
        if (factNode) factNode.hasWarning = true;
      }
    }
  }

  for (const issue of issues) {
    if (issue.severity === 'error' && issue.entityType === 'notion') {
      const nNode = nodesMap.get(`notion:${issue.entityId}`);
      const iNode = nodesMap.get(`idea:${issue.entityId}`);
      if (nNode) nNode.hasError = true;
      if (iNode) iNode.hasError = true;
    }
  }

  const cyclePaths = detectDirectedCycles(
    Array.from(nodesMap.keys()),
    edges.map((e) => ({ from: e.from, to: e.to }))
  );
  for (const cycle of cyclePaths) {
    issues.push({
      severity: 'error',
      code: 'CYCLE_DETECTED',
      entityType: 'graph',
      entityId: cycle[0],
      message: `Cycle detected in progression graph: ${cycle.join(' -> ')}`
    });
    for (const nid of cycle) {
      const node = nodesMap.get(nid);
      if (node) node.hasError = true;
    }
  }

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return {
    valid: errors.length === 0,
    issues,
    errors,
    warnings,
    nodes: Array.from(nodesMap.values()),
    edges
  };
}

export interface LintableCatalogBundle {
  items?: Record<ItemId, ItemDefinition>;
  components: Record<string, ComponentDefinition>;
  enhancements: Record<string, EnhancementDefinition>;
  notions: Record<string, LintNotionDef>;
  facts: Record<string, FactDefinition>;
  tablets: Record<string, LintTabletDef>;
  baselineDay1Facts: string[];
  surfaceForageTable: ForageChallenge[];
  incubationRules: LintIncubationRuleDef[];
}

export function lintCatalogBundle(
  bundle: LintableCatalogBundle,
  options: { strictFuturePhaseFacts?: boolean } = {}
): ProgressionDagLintResult {
  return lintProgressionDag({
    items: bundle.items,
    notions: bundle.notions,
    facts: bundle.facts,
    tablets: bundle.tablets,
    baselineFacts: bundle.baselineDay1Facts,
    components: bundle.components,
    enhancements: bundle.enhancements,
    forageOutcomes: bundle.surfaceForageTable,
    incubationRules: bundle.incubationRules,
    strictFuturePhaseFacts: options.strictFuturePhaseFacts
  });
}

export function detectDirectedCycles(
  nodeIds: string[],
  edges: Array<{ from: string; to: string }>
): string[][] {
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) adj.set(id, []);
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const dfs = (u: string): void => {
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const st = state.get(v) ?? 0;
      if (st === 0) dfs(v);
      else if (st === 1) {
        const idx = stack.indexOf(v);
        if (idx >= 0) cycles.push([...stack.slice(idx), v]);
      }
    }
    stack.pop();
    state.set(u, 2);
  };

  for (const id of adj.keys()) {
    if ((state.get(id) ?? 0) === 0) dfs(id);
  }
  return cycles;
}

function formatTriggerLabel(trigger: string): string {
  return trigger
    .split('_')
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

// ============================================================================
// 2. Component & Colony Economy Calculator
// ============================================================================

export const TICKS_PER_CRITTER_HOUR = TICKS_PER_DAY / 24;

export interface ComponentEconomyMetrics {
  componentId: string;
  totalMaterialCost: number;
  totalCostBulk: number;
  estimatedHaulTrips: number;
  critterHoursToBuild: number;
  critterDaysToBuild: number;
  buildSecondsAt1x: number;
  adultRationsPerDay: number;
  hatchlingRationsPerDay: number;
  dailyFoodOutputPerWorker: number;
  dailyFoodOutputFullSlot: number;
  dailyWoodBurnWhenLit: number;
  crittersSupportedPerWorker: number;
  crittersSupportedPerStaffedSlot: number;
  netSurplusCrittersFullSlot: number;
  foodReserveCritterDays: number;
}

export function calculateComponentEconomy(
  comp: ComponentDefinition
): ComponentEconomyMetrics {
  let totalMaterialCost = 0;
  let totalCostBulk = 0;
  for (const [itemId, amt] of Object.entries(comp.cost)) {
    if (amt <= 0) continue;
    totalMaterialCost += amt;
    totalCostBulk += amt * getItemSize(itemId);
  }
  const estimatedHaulTrips =
    totalCostBulk > 0 ? Math.ceil(totalCostBulk / BASE_CRITTER_CARRY_BULK) : 0;

  const critterHoursToBuild = Number((comp.buildTicks / TICKS_PER_CRITTER_HOUR).toFixed(2));
  const critterDaysToBuild = Number((comp.buildTicks / TICKS_PER_DAY).toFixed(3));
  const buildSecondsAt1x = Number((comp.buildTicks / TICKS_PER_SECOND_1X).toFixed(1));

  const adultRationsPerDay = Number(
    ((HUNGER_DRAIN_PER_TICK_ADULT * TICKS_PER_DAY) / RATION_HUNGER_RESTORE).toFixed(4)
  );
  const hatchlingRationsPerDay = Number(
    ((HUNGER_DRAIN_PER_TICK_HATCHLING * TICKS_PER_DAY) / RATION_HUNGER_RESTORE).toFixed(4)
  );

  const isFoodProducer = comp.id === 'grub_farm';
  const dailyFoodOutputPerWorker = isFoodProducer
    ? Number(((TICKS_PER_DAY / GRUB_FARM_CYCLE_TICKS) * GRUB_FARM_YIELD_GRUBS).toFixed(2))
    : 0;
  const dailyFoodOutputFullSlot = Number(
    (dailyFoodOutputPerWorker * Math.max(0, comp.maxWorkers)).toFixed(2)
  );

  const dailyWoodBurnWhenLit =
    comp.id === 'fire_pit'
      ? Number((TICKS_PER_DAY / FIRE_PIT_TICKS_PER_WOOD).toFixed(2))
      : 0;

  const crittersSupportedPerWorker =
    dailyFoodOutputPerWorker > 0
      ? Number((dailyFoodOutputPerWorker / adultRationsPerDay).toFixed(2))
      : 0;

  let crittersSupportedPerStaffedSlot = 0;
  if (dailyFoodOutputFullSlot > 0) {
    crittersSupportedPerStaffedSlot = Number(
      (dailyFoodOutputFullSlot / adultRationsPerDay).toFixed(2)
    );
  } else if (comp.bedCapacity > 0) {
    crittersSupportedPerStaffedSlot = comp.bedCapacity;
  } else if (comp.eggCapacity > 0) {
    crittersSupportedPerStaffedSlot = comp.eggCapacity;
  }

  const netSurplusCrittersFullSlot =
    dailyFoodOutputFullSlot > 0
      ? Number((crittersSupportedPerStaffedSlot - comp.maxWorkers).toFixed(2))
      : 0;

  const foodReserveCritterDays =
    comp.storageCapacity > 0 && comp.acceptedTags.includes('food')
      ? Number((comp.storageCapacity / adultRationsPerDay).toFixed(2))
      : 0;

  return {
    componentId: comp.id,
    totalMaterialCost,
    totalCostBulk,
    estimatedHaulTrips,
    critterHoursToBuild,
    critterDaysToBuild,
    buildSecondsAt1x,
    adultRationsPerDay,
    hatchlingRationsPerDay,
    dailyFoodOutputPerWorker,
    dailyFoodOutputFullSlot,
    dailyWoodBurnWhenLit,
    crittersSupportedPerWorker,
    crittersSupportedPerStaffedSlot,
    netSurplusCrittersFullSlot,
    foodReserveCritterDays
  };
}

// ============================================================================
// 3. Multi-Step 1,000-Run Monte Carlo Foraging Simulator
// ============================================================================

export interface ForageMonteCarloOptions {
  filterCategories?: ForageCategoryTag[];
  awareness?: number;
  stealth?: number;
  bravery?: number;
  rationality?: number;
  carryBulk?: number;
  domainSkill?: number;
}

export interface MonteCarloOutcomeStat {
  id: string;
  title: string;
  weight: number;
  theoreticalPct: number;
  hits: number;
  empiricalPct: number;
}

export interface MonteCarloNotionSparkStat {
  notionId: string;
  triggerProbabilityPct: number;
  theoreticalAvgTrips: number;
  empiricalAvgTrips: number;
}

export interface ForageMonteCarloResult {
  runs: number;
  totalWeight: number;
  outcomeStats: MonteCarloOutcomeStat[];
  avgFoodPerTrip: number;
  avgItemsById: Record<ItemId, number>;
  avgWoodPerTrip: number;
  avgClayPerTrip: number;
  avgMaterialsPerTrip: number;
  avgEncountersPerTrip: number;
  injuryTrips: number;
  injuryFrequencyPct: number;
  avgHealthDeltaPerTrip: number;
  avgDamageWhenInjured: number;
  notionSparkStats: MonteCarloNotionSparkStat[];
}

class LocalRng {
  private seed: number;
  constructor(seed: number) {
    this.seed = seed >>> 0;
  }
  nextFloat(): number {
    const s = (this.seed + 0x6d2b79f5) | 0;
    this.seed = s >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  nextInt(minInclusive: number, maxInclusive: number): number {
    const lo = Math.min(minInclusive, maxInclusive);
    const hi = Math.max(minInclusive, maxInclusive);
    if (hi <= lo) return lo;
    return lo + Math.floor(this.nextFloat() * (hi - lo + 1));
  }
  pickWeighted<T extends { weight: number }>(items: T[], totalWeight: number): T {
    let roll = this.nextFloat() * totalWeight;
    for (const item of items) {
      if (item.weight <= 0) continue;
      roll -= item.weight;
      if (roll <= 0) return item;
    }
    return items[items.length - 1];
  }
}

export function simulateForageMonteCarlo(
  challenges: ForageChallenge[],
  runs = 1000,
  seed = 1337,
  options: ForageMonteCarloOptions = {}
): ForageMonteCarloResult {
  const safeRuns = Math.max(1, Math.floor(runs));
  const active = challenges.filter((c) => c.weight > 0);
  const totalWeight = active.reduce((sum, c) => sum + c.weight, 0);

  if (active.length === 0 || totalWeight <= 0) {
    return {
      runs: safeRuns,
      totalWeight: 0,
      outcomeStats: challenges.map((o) => ({
        id: o.id,
        title: o.title,
        weight: o.weight,
        theoreticalPct: 0,
        hits: 0,
        empiricalPct: 0
      })),
      avgFoodPerTrip: 0,
      avgItemsById: {},
      avgWoodPerTrip: 0,
      avgClayPerTrip: 0,
      avgMaterialsPerTrip: 0,
      avgEncountersPerTrip: 0,
      injuryTrips: 0,
      injuryFrequencyPct: 0,
      avgHealthDeltaPerTrip: 0,
      avgDamageWhenInjured: 0,
      notionSparkStats: []
    };
  }

  const filter =
    options.filterCategories && options.filterCategories.length > 0
      ? options.filterCategories
      : ALL_FORAGE_CATEGORIES;
  const awareness = options.awareness ?? 6;
  const stealth = options.stealth ?? 5;
  const bravery = options.bravery ?? 6;
  const rationality = options.rationality ?? 6;
  const carryBulk = options.carryBulk ?? BASE_CRITTER_CARRY_BULK;
  const domainSkill = options.domainSkill ?? 10;
  const retreatHp = Math.max(15, Math.min(72, Math.round(74 - bravery * 5.4)));

  const rng = new LocalRng(seed);
  const hitsById = new Map<string, number>();
  for (const c of challenges) hitsById.set(c.id, 0);

  const itemTotals: Record<ItemId, number> = {};
  const notionHitsPerTrip = new Map<string, number>();
  let totalFoodAll = 0;
  let totalMatAll = 0;
  let totalEncounters = 0;
  let injuryTrips = 0;
  let totalHealthDelta = 0;
  let totalInjuryDamage = 0;

  for (let i = 0; i < safeRuns; i++) {
    let hp = 100;
    let elapsed = SURFACE_FORAGE_STEP_TICKS;
    let usedBulk = 0;
    let tripDamaged = false;
    const sparkedThisTrip = new Set<string>();

    while (elapsed <= SURFACE_FORAGE_MAX_DURATION_TICKS && usedBulk < carryBulk && hp > retreatHp) {
      const ch = rng.pickWeighted(active, totalWeight);
      const spottedClearly = awareness + rng.nextInt(0, 3) >= ch.awarenessDifficulty;
      const stayedHidden = stealth + rng.nextInt(0, 3) >= ch.stealthDifficulty;
      const unavoidable = ch.unavoidableByDefault || (ch.riskLevel === 'high' && !stayedHidden);
      const matchesFilter = ch.categories.some((cat) => filter.includes(cat));

      if (!unavoidable && spottedClearly && !matchesFilter) {
        elapsed += SURFACE_FORAGE_SKIP_TICKS;
        continue;
      }

      if (!unavoidable && ch.riskLevel === 'high') {
        const recklessDrive = bravery - rationality * 0.4;
        const willing = (bravery >= 6 && hp > retreatHp + 20) || recklessDrive >= 5;
        if (!willing) {
          elapsed += SURFACE_FORAGE_SKIP_TICKS;
          continue;
        }
      }

      hitsById.set(ch.id, (hitsById.get(ch.id) ?? 0) + 1);
      totalEncounters += 1;

      const rawScore = 52 + domainSkill * 0.65 + (awareness + bravery) * 2.2 - ch.difficulty * 6.5;
      const successChance = Math.max(0.2, Math.min(0.95, rawScore / 100));

      if (rng.nextFloat() <= successChance) {
        const entries = Object.entries(ch.items).sort(([a], [b]) => {
          const ma = filter.some((cat) => itemHasTag(a, cat)) ? 1 : 0;
          const mb = filter.some((cat) => itemHasTag(b, cat)) ? 1 : 0;
          return mb - ma;
        });

        for (const [itemId, range] of entries) {
          if (!range) continue;
          const rolled = rng.nextInt(range[0], range[1]);
          const sz = getItemSize(itemId);
          const fit = Math.floor((carryBulk - usedBulk) / sz);
          const take = Math.min(rolled, Math.max(0, fit));
          if (take <= 0) continue;
          itemTotals[itemId] = (itemTotals[itemId] ?? 0) + take;
          usedBulk += take * sz;
          const cat = getItemCategory(itemId);
          if (cat === 'food') totalFoodAll += take;
          else if (cat === 'material') totalMatAll += take;
        }
        if (ch.sparksNotionId) sparkedThisTrip.add(ch.sparksNotionId);
      } else if (ch.failHealthDelta[0] < 0 || ch.failHealthDelta[1] < 0) {
        const delta = rng.nextInt(ch.failHealthDelta[0], ch.failHealthDelta[1]);
        const dmg = Math.max(0, Math.abs(delta));
        if (dmg > 0) {
          hp = Math.max(8, hp - dmg);
          tripDamaged = true;
          totalHealthDelta -= dmg;
          totalInjuryDamage += dmg;
          if (ch.sparksNotionId) sparkedThisTrip.add(ch.sparksNotionId);
        }
      }

      elapsed += SURFACE_FORAGE_STEP_TICKS;
    }

    if (tripDamaged) injuryTrips += 1;
    for (const nid of sparkedThisTrip) {
      notionHitsPerTrip.set(nid, (notionHitsPerTrip.get(nid) ?? 0) + 1);
    }
  }

  const totalHits = Math.max(1, totalEncounters);
  const outcomeStats: MonteCarloOutcomeStat[] = challenges.map((o) => {
    const hits = hitsById.get(o.id) ?? 0;
    const theoreticalPct =
      o.weight > 0 ? Number(((o.weight / totalWeight) * 100).toFixed(2)) : 0;
    const empiricalPct = Number(((hits / totalHits) * 100).toFixed(2));
    return {
      id: o.id,
      title: o.title,
      weight: o.weight,
      theoreticalPct,
      hits,
      empiricalPct
    };
  });

  const avgItemsById: Record<ItemId, number> = {};
  for (const [id, sum] of Object.entries(itemTotals)) {
    avgItemsById[id] = Number((sum / safeRuns).toFixed(2));
  }

  const notionSparkStats: MonteCarloNotionSparkStat[] = [];
  for (const [notionId, tripHits] of notionHitsPerTrip.entries()) {
    const prob = tripHits / safeRuns;
    if (prob <= 0) continue;
    notionSparkStats.push({
      notionId,
      triggerProbabilityPct: Number((prob * 100).toFixed(2)),
      theoreticalAvgTrips: Number((1 / prob).toFixed(2)),
      empiricalAvgTrips: Number((1 / prob).toFixed(2))
    });
  }

  return {
    runs: safeRuns,
    totalWeight,
    outcomeStats,
    avgFoodPerTrip: Number((totalFoodAll / safeRuns).toFixed(2)),
    avgItemsById,
    avgWoodPerTrip: avgItemsById.wood ?? 0,
    avgClayPerTrip: avgItemsById.clay ?? 0,
    avgMaterialsPerTrip: Number((totalMatAll / safeRuns).toFixed(2)),
    avgEncountersPerTrip: Number((totalEncounters / safeRuns).toFixed(2)),
    injuryTrips,
    injuryFrequencyPct: Number(((injuryTrips / safeRuns) * 100).toFixed(2)),
    avgHealthDeltaPerTrip: Number((totalHealthDelta / safeRuns).toFixed(2)),
    avgDamageWhenInjured:
      injuryTrips > 0 ? Number((totalInjuryDamage / injuryTrips).toFixed(2)) : 0,
    notionSparkStats
  };
}

// ============================================================================
// 4. Two-Stage Egg Incubation & Diet Rule Evaluator + Rule-Shadowing Linter
// ============================================================================

export interface IncubationRuleMatchBreakdown {
  rule: LintIncubationRuleDef;
  index: number;
  matches: boolean;
  isWinner: boolean;
  failedReasons: string[];
}

export interface IncubationShadowWarning {
  severity: 'error' | 'warning';
  code: 'SHADOWED_RULE' | 'IMPOSSIBLE_RULE' | 'MISSING_FALLBACK';
  ruleId: string;
  ruleIndex: number;
  shadowedByRuleIds: string[];
  message: string;
}

export interface IncubationEvaluationResult {
  winningArchetype: Critter['archetype'];
  winningRuleId: string | null;
  winningScaleColor: string;
  breakdown: IncubationRuleMatchBreakdown[];
  shadowWarnings: IncubationShadowWarning[];
}

export function doesIncubationRuleDefMatch(
  rule: LintIncubationRuleDef,
  exposure: EggExposure,
  unlockedFacts: string[],
  dietExposure: Record<string, number> = {}
): { matches: boolean; failedReasons: string[] } {
  const failed: string[] = [];

  if (rule.requiredFact && !unlockedFacts.includes(rule.requiredFact)) {
    failed.push(`Requires Fact "${rule.requiredFact}"`);
  }
  if (rule.minHeatTicks !== undefined && exposure.heatTicks < rule.minHeatTicks) {
    failed.push(`Heat ${exposure.heatTicks} < min ${rule.minHeatTicks}`);
  }
  if (rule.maxHeatTicks !== undefined && exposure.heatTicks > rule.maxHeatTicks) {
    failed.push(`Heat ${exposure.heatTicks} > max ${rule.maxHeatTicks}`);
  }
  if (rule.minLightTicks !== undefined && exposure.lightTicks < rule.minLightTicks) {
    failed.push(`Light ${exposure.lightTicks} < min ${rule.minLightTicks}`);
  }
  if (rule.maxLightTicks !== undefined && exposure.lightTicks > rule.maxLightTicks) {
    failed.push(`Light ${exposure.lightTicks} > max ${rule.maxLightTicks}`);
  }

  if (rule.minMaterials) {
    for (const [mat, req] of Object.entries(rule.minMaterials)) {
      if (req !== undefined && (exposure.materials[mat] ?? 0) < req) {
        failed.push(`Mat:${mat} ${exposure.materials[mat] ?? 0} < min ${req}`);
      }
    }
  }

  if (rule.minElemental) {
    for (const elem of ['earth', 'fire', 'water', 'arcane'] as const) {
      const req = rule.minElemental[elem];
      if (req !== undefined && (exposure.elemental[elem] ?? 0) < req) {
        failed.push(`${elem} ${exposure.elemental[elem] ?? 0} < min ${req}`);
      }
    }
  }

  if (rule.minDietTags) {
    for (const [tag, req] of Object.entries(rule.minDietTags)) {
      if (req !== undefined && (dietExposure[tag] ?? 0) < req) {
        failed.push(`Diet:${tag} ${dietExposure[tag] ?? 0} < min ${req}`);
      }
    }
  }

  return { matches: failed.length === 0, failedReasons: failed };
}

function isRuleImpossible(r: LintIncubationRuleDef): boolean {
  const minHeat = r.minHeatTicks ?? 0;
  const maxHeat = r.maxHeatTicks ?? Number.POSITIVE_INFINITY;
  const minLight = r.minLightTicks ?? 0;
  const maxLight = r.maxLightTicks ?? Number.POSITIVE_INFINITY;
  return minHeat > maxHeat || minLight > maxLight;
}

export function doesRuleSubsume(
  earlier: LintIncubationRuleDef,
  later: LintIncubationRuleDef
): boolean {
  if (isRuleImpossible(earlier) || isRuleImpossible(later)) return false;

  if (earlier.requiredFact !== null && earlier.requiredFact !== later.requiredFact) {
    return false;
  }

  const contains = (outer: [number, number], inner: [number, number]): boolean =>
    outer[0] <= inner[0] && outer[1] >= inner[1];

  if (
    !contains(
      [earlier.minHeatTicks ?? 0, earlier.maxHeatTicks ?? Number.POSITIVE_INFINITY],
      [later.minHeatTicks ?? 0, later.maxHeatTicks ?? Number.POSITIVE_INFINITY]
    )
  ) {
    return false;
  }
  if (
    !contains(
      [earlier.minLightTicks ?? 0, earlier.maxLightTicks ?? Number.POSITIVE_INFINITY],
      [later.minLightTicks ?? 0, later.maxLightTicks ?? Number.POSITIVE_INFINITY]
    )
  ) {
    return false;
  }

  for (const [mat, req] of Object.entries(earlier.minMaterials ?? {})) {
    if ((req ?? 0) > (later.minMaterials?.[mat as MaterialTag] ?? 0)) return false;
  }

  for (const elem of ['earth', 'fire', 'water', 'arcane'] as const) {
    if ((earlier.minElemental?.[elem] ?? 0) > (later.minElemental?.[elem] ?? 0)) return false;
  }

  for (const [tag, req] of Object.entries(earlier.minDietTags ?? {})) {
    if ((req ?? 0) > (later.minDietTags?.[tag] ?? 0)) return false;
  }

  return true;
}

export function detectIncubationRuleShadowing(
  rules: LintIncubationRuleDef[]
): IncubationShadowWarning[] {
  const warnings: IncubationShadowWarning[] = [];

  for (let j = 0; j < rules.length; j++) {
    const rule = rules[j];
    if (isRuleImpossible(rule)) {
      warnings.push({
        severity: 'error',
        code: 'IMPOSSIBLE_RULE',
        ruleId: rule.id,
        ruleIndex: j,
        shadowedByRuleIds: [],
        message: `Rule "${rule.name}" (${rule.id}) has contradictory min/max thresholds and can never match.`
      });
      continue;
    }

    const directSubsumers: string[] = [];
    for (let i = 0; i < j; i++) {
      if (doesRuleSubsume(rules[i], rule)) {
        directSubsumers.push(rules[i].id);
      }
    }

    if (directSubsumers.length > 0) {
      warnings.push({
        severity: 'error',
        code: 'SHADOWED_RULE',
        ruleId: rule.id,
        ruleIndex: j,
        shadowedByRuleIds: directSubsumers,
        message: `Rule #${j + 1} "${rule.name}" (${rule.id}) is 100% shadowed by earlier rule(s): ${directSubsumers.join(', ')}.`
      });
    }
  }

  const hasUnconditionalFallback = rules.some(
    (r) =>
      r.requiredFact === null &&
      (r.minHeatTicks ?? 0) === 0 &&
      r.maxHeatTicks === undefined &&
      (r.minLightTicks ?? 0) === 0 &&
      r.maxLightTicks === undefined &&
      Object.keys(r.minMaterials ?? {}).length === 0 &&
      Object.keys(r.minElemental ?? {}).length === 0 &&
      Object.keys(r.minDietTags ?? {}).length === 0
  );

  if (rules.length > 0 && !hasUnconditionalFallback) {
    warnings.push({
      severity: 'warning',
      code: 'MISSING_FALLBACK',
      ruleId: rules[rules.length - 1].id,
      ruleIndex: rules.length - 1,
      shadowedByRuleIds: [],
      message:
        'No unconditional fallback rule (e.g. Base Cave Critter with no thresholds) exists at the end of the rule table.'
    });
  }

  return warnings;
}

export function evaluateIncubationMatrix(
  rules: LintIncubationRuleDef[],
  exposure: EggExposure,
  unlockedFacts: string[],
  dietExposure: Record<string, number> = {}
): IncubationEvaluationResult {
  let winningArchetype: Critter['archetype'] = 'base';
  let winningRuleId: string | null = null;
  let winningScaleColor = '#89cf88';
  const breakdown: IncubationRuleMatchBreakdown[] = [];

  rules.forEach((rule, index) => {
    const res = doesIncubationRuleDefMatch(rule, exposure, unlockedFacts, dietExposure);
    const isWinner = res.matches && winningRuleId === null;
    if (isWinner) {
      winningArchetype = rule.archetype;
      winningRuleId = rule.id;
      if (rule.scaleColor) winningScaleColor = rule.scaleColor;
    }
    breakdown.push({
      rule,
      index,
      matches: res.matches,
      isWinner,
      failedReasons: res.failedReasons
    });
  });

  return {
    winningArchetype,
    winningRuleId,
    winningScaleColor,
    breakdown,
    shadowWarnings: detectIncubationRuleShadowing(rules)
  };
}
