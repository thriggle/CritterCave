import { COMPONENT_CATALOG, ENHANCEMENT_CATALOG } from '../data/components';
import { TICKS_PER_DAY, CLAYWORKS_INSCRIBE_COST, MAX_TRAPS_PER_TUNNEL } from '../data/constants';
import { INTRO_LOOT_CATALOG } from '../data/introMap';
import { getItemCategory, getItemDef, ItemDefinition } from '../data/items';
import { classifyIncubationQuality, getEggIncubationEvenRatio } from '../data/incubation';
import { FACT_CATALOG, NOTION_CATALOG, TABLET_CATALOG } from '../data/progression';
import { t } from '../data/strings';
import { escapeHtml } from './escapeHtml';
import { DigInteractionTool } from '../render/caveRenderer';
import { getRemainingSexShiftTicks } from '../sim/breeding';
import { findEggNestCaregiver } from '../sim/incubation';
import { canGrabCurrentIntroLoot, canMoveIntroNode, getIntroNeighbors } from '../sim/intro';
import { calculateCaveFoodReserve, ensureCritterJobDuties } from '../sim/jobs';
import {
  canCollapseTunnel,
  countTunnelTraps,
  getChamberCollapseStatus,
  getCraftableItemsForComponent
} from '../sim/logistics';
import {
  formatInventorySummary,
  getAvailableCaveMaterialCount,
  getItemCount,
  getReservedCaveMaterialCount,
  getSlotAllowedCategories,
  hasAnyItems,
  sumFoodCount,
  sumInventoryBulk,
  sumInventoryCount,
  sumMaterialCount,
  sumTreasureCount
} from '../sim/resources';
import {
  getCritterArmor,
  getDerivedStealth,
  getEffectiveCarryBulk,
  getEffectiveDomainSkill,
  getEffectiveTrait,
  hasFullShamanMantle,
  isMentallyGifted
} from '../sim/stats';
import {
  ALL_FORAGE_CATEGORIES,
  ALL_JOB_DUTIES,
  Cave,
  Chamber,
  ChamberSlot,
  COGNITIVE_DOMAIN_GROUPS,
  ComponentType,
  Critter,
  CritterEquipment,
  EnhancementType,
  GameState,
  JOB_DUTY_META
} from '../types/state';

const BUILDABLE_COMPONENTS: ComponentType[] = [
  'den',
  'cache',
  'shaman_workshop',
  'egg_nest',
  'grub_farm',
  'fire_pit',
  'treasure_horde',
  'armory',
  'clayworks'
];

function formatCostIngredientsHtml(
  ingredients: Array<{ name: string; req: number; short: boolean }>
): string {
  return ingredients
    .map(({ name, req, short }) => {
      const label = `${req} ${name}`;
      return short ? `<span class="cost-missing">${label}</span>` : label;
    })
    .join(', ');
}

function summarizeEquipModifiers(def: ItemDefinition): string {
  const parts: string[] = [];
  if (def.equipSlot === 'hand') {
    parts.push(t('inspector.mod.twoOrOneHand', { hands: def.handsRequired ?? 1 }));
  } else if (def.equipSlot) {
    parts.push(def.equipSlot);
  }
  const m = def.statModifiers;
  if (m?.carryBulk) {
    parts.push(t('inspector.mod.carryBulk', { val: `${m.carryBulk > 0 ? '+' : ''}${m.carryBulk}` }));
  }
  if (m?.stealth) {
    parts.push(t('inspector.mod.stealth', { val: `${m.stealth > 0 ? '+' : ''}${m.stealth}` }));
  }
  if (m?.bravery) {
    parts.push(t('inspector.mod.bravery', { val: `${m.bravery > 0 ? '+' : ''}${m.bravery}` }));
  }
  if (m?.armor) parts.push(t('inspector.mod.armor', { val: m.armor }));
  if (m?.domainBonuses) {
    for (const [dom, val] of Object.entries(m.domainBonuses)) {
      if (val) parts.push(t('inspector.mod.domainBonus', { val, domain: dom }));
    }
  }
  return parts.join(' • ');
}

function renderSlotCraftingBenchHtml(
  state: GameState,
  cave: Cave,
  chamber: Chamber,
  slot: ChamberSlot
): string {
  if (!slot.component) return '';
  const recipes = getCraftableItemsForComponent(slot.component);
  if (recipes.length === 0) return '';

  let activeCraftHtml = '';
  if (slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
    const activeDef = getItemDef(slot.craftingItemId);
    const pct = Math.min(100, Math.floor(slot.craftProgress ?? 0));
    const inputParts = Object.entries(activeDef?.craftCost ?? {})
      .filter(([, req]) => req > 0)
      .map(
        ([matId, req]) =>
          `${getItemDef(matId)?.name ?? matId} ${getItemCount(slot.deliveredMaterials, matId)}/${req}`
      );
    activeCraftHtml = `
      <div style="padding:6px 8px;border-radius:7px;background:rgba(240,190,99,0.1);border:1px solid rgba(240,190,99,0.35);margin:6px 0;display:flex;flex-direction:column;gap:4px;">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;">
          <strong>${t('inspector.craft.active', { name: activeDef?.name ?? slot.craftingItemId, count: slot.craftQueueCount ?? 0 })}</strong>
          <span class="badge badge-pos">${t('common.percent', { pct })}</span>
        </div>
        <div class="small-note" style="font-size:11px;">${t('inspector.craft.inputs', { inputs: inputParts.join(' • ') || t('inspector.craft.inputsReady') })}</div>
        <div class="progress-track">
          <div class="progress-fill" style="background:#f0be63;width:${pct}%"></div>
        </div>
        <button
          data-action="cancel-slot-craft"
          data-chamber-id="${chamber.id}"
          data-slot-index="${slot.index}"
          class="btn-danger"
          style="align-self:flex-start;padding:2px 7px;font-size:10.5px;"
        >
          ${t('inspector.craft.cancelBtn')}
        </button>
      </div>
    `;
  }

  const recipeRows = recipes
    .map((def) => {
      const unlocked = !def.requiredFact || state.progression.facts.includes(def.requiredFact);
      const sameRecipe = slot.craftingItemId === def.id && (slot.craftQueueCount ?? 0) > 0;
      const targetQueueCount = (sameRecipe ? slot.craftQueueCount ?? 0 : 0) + 1;
      const excludeSlot = { chamberId: chamber.id, slotIndex: slot.index };
      const ingredientStates = Object.entries(def.craftCost ?? {})
        .filter(([, req]) => req > 0)
        .map(([matId, req]) => {
          const unreserved = getAvailableCaveMaterialCount(cave, matId, excludeSlot);
          const delivered = getItemCount(slot.deliveredMaterials, matId);
          return {
            name: getItemDef(matId)?.name ?? matId,
            req,
            short: unreserved + delivered < req * targetQueueCount
          };
        });
      const canAfford = ingredientStates.every((entry) => !entry.short);
      const costHtml = formatCostIngredientsHtml(ingredientStates);
      const reqFactName = def.requiredFact
        ? FACT_CATALOG[def.requiredFact]?.name ?? def.requiredFact
        : '';
      const modSummary = summarizeEquipModifiers(def);

      return `
        <div class="build-option" style="padding:5px 0;">
          <div class="build-option-info">
            <span class="build-option-name" style="font-size:11.5px;">${def.name}</span>
            <span class="build-option-cost" style="font-size:10.5px;color:#c8f0be;">${modSummary}</span>
            <span class="build-option-cost" style="font-size:10.5px;">
              ${unlocked ? t('common.costFormat', { cost: costHtml || t('common.free') }) : t('common.requiresFact', { fact: reqFactName })}
            </span>
          </div>
          <button
            data-action="craft-slot-item"
            data-chamber-id="${chamber.id}"
            data-slot-index="${slot.index}"
            data-item-id="${def.id}"
            ${!unlocked || !canAfford ? 'disabled' : ''}
            style="padding:4px 8px;font-size:11px;"
          >
            ${t('common.craft')}
          </button>
        </div>
      `;
    })
    .join('');

  return `
    <div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.08);">
      <div class="section-heading">${t('inspector.craft.heading')}</div>
      ${activeCraftHtml}
      ${recipeRows}
    </div>
  `;
}

export type InspectorSheetState = 'closed' | 'peek' | 'expanded';

export interface InspectorRenderOptions {
  compact?: boolean;
  sheetState?: InspectorSheetState;
}

export function renderDigToolBannerHtml(
  state: GameState,
  digTool: DigInteractionTool,
  lastActionError: string | null
): string {
  if (
    state.phase !== 'playing' ||
    state.activeView !== 'cave' ||
    digTool.mode === 'none' ||
    !digTool.originChamberId
  ) {
    return '';
  }

  const canLarge = state.progression.facts.includes('large_chambers');
  const instruction =
    digTool.mode === 'freeform_dig'
      ? t('inspector.digBanner.freeform')
      : t('inspector.digBanner.cross');

  const sizeToggleHtml =
    digTool.mode === 'freeform_dig' && canLarge
      ? `
        <div class="dig-banner-sizes">
          <button
            data-action="set-dig-size"
            data-dig-size="small"
            class="${digTool.digSize === 'small' ? 'btn-active' : ''}"
          >${t('inspector.digBanner.small')}</button>
          <button
            data-action="set-dig-size"
            data-dig-size="large"
            class="${digTool.digSize === 'large' ? 'btn-active' : ''}"
          >${t('inspector.digBanner.large')}</button>
        </div>
      `
      : '';

  const errHtml = lastActionError
    ? `<div class="dig-banner-error">${escapeHtml(lastActionError)}</div>`
    : '';

  return `
    <div class="dig-banner-main">
      <span class="dig-banner-text">${digTool.mode === 'freeform_dig' ? '⛏' : '🔗'} ${instruction}</span>
      ${sizeToggleHtml}
      <button data-action="cancel-dig-tool" class="btn-danger dig-banner-cancel">${t('common.cancel')}</button>
    </div>
    ${errHtml}
  `;
}

export function renderInspectorHtml(
  state: GameState,
  digTool: DigInteractionTool,
  lastActionError: string | null,
  pendingCollapseChamberId: string | null = null,
  options?: InspectorRenderOptions
): string {
  const bodyHtml = renderInspectorInnerHtml(
    state,
    digTool,
    lastActionError,
    pendingCollapseChamberId
  );
  if (!bodyHtml || !options?.compact) return bodyHtml;

  const isExpanded = options.sheetState === 'expanded';
  return `
    <div class="inspector-sheet-bar">
      <button
        type="button"
        class="sheet-handle-btn"
        data-action="toggle-inspector-sheet"
        aria-expanded="${isExpanded}"
        aria-label="${isExpanded ? t('inspector.sheet.collapseAria') : t('inspector.sheet.expandAria')}"
      >
        <span class="sheet-grip" aria-hidden="true"></span>
        <span class="sheet-handle-label">${isExpanded ? t('inspector.sheet.less') : t('inspector.sheet.more')}</span>
      </button>
      <button
        type="button"
        class="sheet-close-btn"
        data-action="close-inspector"
        aria-label="${t('inspector.sheet.closeAria')}"
      >✕</button>
    </div>
    <div class="inspector-sheet-body">
      ${bodyHtml}
    </div>
  `;
}

function renderInspectorInnerHtml(
  state: GameState,
  digTool: DigInteractionTool,
  lastActionError: string | null,
  pendingCollapseChamberId: string | null = null
): string {
  if (state.phase === 'title') return '';

  const errBanner = lastActionError
    ? `<div class="section-card" style="border-color:rgba(235,94,85,0.65);color:#ffc2be;font-size:12px;">
        ${escapeHtml(lastActionError)}
       </div>`
    : '';

  if (state.phase === 'intro' && state.intro) {
    return errBanner + renderIntroInspector(state);
  }

  const cave = state.caves[state.activeCaveId];
  if (!cave) return errBanner;

  if (digTool.mode !== 'none' && digTool.originChamberId) {
    const origin = cave.chambers[digTool.originChamberId];
    const canLarge = state.progression.facts.includes('large_chambers');
    const sizeToggleHtml =
      digTool.mode === 'freeform_dig' && canLarge
        ? `
          <div class="section-heading">${t('inspector.dig.headingSize')}</div>
          <div class="control-row">
            <button
              data-action="set-dig-size"
              data-dig-size="small"
              class="${digTool.digSize === 'small' ? 'btn-active' : ''}"
            >
              ${t('inspector.dig.smallSlots')}
            </button>
            <button
              data-action="set-dig-size"
              data-dig-size="large"
              class="${digTool.digSize === 'large' ? 'btn-active' : ''}"
            >
              ${t('inspector.dig.largeSlots')}
            </button>
          </div>
        `
        : '';

    return (
      errBanner +
      `
      <div class="inspector-header">
        <h3 class="inspector-title">${
          digTool.mode === 'freeform_dig' ? t('inspector.dig.titleFreeform') : t('inspector.dig.titleCross')
        }</h3>
        <div class="inspector-sub">${t('inspector.dig.branching', { name: origin?.name ?? t('common.chamber') })}</div>
      </div>
      <div class="section-card">
        ${sizeToggleHtml}
        <div class="small-note">
          ${
            digTool.mode === 'freeform_dig'
              ? t('inspector.dig.helpFreeform')
              : t('inspector.dig.helpCross')
          }
        </div>
        <button data-action="cancel-dig-tool" class="btn-danger">${t('inspector.dig.cancelMode')}</button>
      </div>
    `
    );
  }

  const sel = state.selectedEntity;
  if (!sel) {
    return errBanner + renderDefaultCaveOverview(state);
  }

  switch (sel.type) {
    case 'chamber': {
      const ch = cave.chambers[sel.id];
      if (!ch) return errBanner + renderDefaultCaveOverview(state);
      return errBanner + renderChamberInspector(state, ch, pendingCollapseChamberId);
    }
    case 'critter': {
      const cr = state.critters[sel.id];
      if (!cr) return errBanner + renderDefaultCaveOverview(state);
      return errBanner + renderCritterInspector(state, cave, cr);
    }
    case 'surface':
      return errBanner + renderSurfaceInspector(state);
    case 'pocket':
      return errBanner + renderPocketInspector(state, sel.id);
    case 'connection':
      return errBanner + renderConnectionInspector(state, sel.id);
    case 'worldNode':
      return errBanner + renderWorldNodeInspector(state, sel.id);
  }
}

function renderIntroInspector(state: GameState): string {
  const intro = state.intro!;
  const isMoving = Boolean(intro.movingToNodeId && intro.nodes[intro.movingToNodeId]);
  const activeNodeId = isMoving ? intro.movingToNodeId! : intro.playerNodeId;
  const node = intro.nodes[activeNodeId];
  const grabCheck = canGrabCurrentIntroLoot(intro);
  const neighbors = getIntroNeighbors(intro, activeNodeId);
  const isFrontier = intro.fireFrontierNodeIds.includes(node.id);

  let lootHtml = `<div class="small-note">${t('inspector.intro.noSalvage')}</div>`;
  if (node.loot && !node.lootClaimed) {
    const def = INTRO_LOOT_CATALOG[node.loot];
    lootHtml = `
      <div style="font-weight:700;color:#ffe29a;">${def.name}</div>
      <div class="small-note">${def.summary}</div>
      <div class="small-note" style="color:#a8f09c;">${def.day1Impact}</div>
      <button
        data-action="intro-grab"
        class="btn-primary"
        ${isMoving || !grabCheck.ok ? 'disabled' : ''}
      >
        ${t('inspector.intro.grabBtn', {
          cost: def.actionCost,
          costS: def.actionCost > 1 ? 's' : '',
          slots: def.slotCost,
          slotsS: def.slotCost !== 1 ? 's' : ''
        })}
      </button>
      ${
        isMoving
          ? `<div class="small-note" style="color:#ffd89c;">${t('inspector.intro.arriving', { name: node.name })}</div>`
          : !grabCheck.ok
            ? `<div class="small-note" style="color:#ffb3ae;">${grabCheck.reason}</div>`
            : ''
      }
    `;
  }

  const moveButtons = neighbors
    .map((nid) => {
      const target = intro.nodes[nid];
      if (!target) return '';
      const burned = intro.burnedNodeIds.includes(nid);
      const allowed = isMoving
        ? nid !== intro.playerNodeId && !burned
        : canMoveIntroNode(intro, nid);
      return `
        <button
          data-action="intro-move"
          data-node-id="${nid}"
          class="${target.isExit ? 'btn-teal' : ''}"
          ${!allowed ? 'disabled' : ''}
        >
          ${target.isExit ? '⛰ ' : '→ '}${target.name} ${burned ? t('inspector.intro.blocked') : t('inspector.intro.oneTurn')}
        </button>
      `;
    })
    .join('');

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">${node.name}</h3>
      <div class="inspector-sub">${node.description}</div>
    </div>
    ${
      isFrontier
        ? `<div class="section-card" style="border-color:#ff8a47;color:#ffd0b0;font-size:12px;">
            🔥 <strong>${t('inspector.intro.warningLabel')}</strong> ${
              intro.turn % 2 === 0
                ? t('inspector.intro.warningNext')
                : t('inspector.intro.warningSoon')
            }
           </div>`
        : ''
    }
    <div class="section-card">
      <div class="section-heading">${t('inspector.intro.salvageHeading')}</div>
      ${lootHtml}
    </div>
    <div class="section-card">
      <div class="section-heading">${t('inspector.intro.pathsHeading')}</div>
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${moveButtons}
      </div>
    </div>
  `;
}

function renderDefaultCaveOverview(state: GameState): string {
  const cave = state.caves[state.activeCaveId];
  const idleAdults = Object.values(state.critters).filter(
    (c) =>
      c.caveId === cave.id &&
      c.needs.health > 0 &&
      c.role !== 'hatchling' &&
      c.assignment.mode === 'idle'
  );
  const knowsBroodDiscipline = state.progression.facts.includes('brood_discipline');
  const breedingBtn = knowsBroodDiscipline
    ? `<button data-action="toggle-cave-breeding" class="${cave.breedingEnabled ? 'btn-active' : 'btn-danger'}">
        ${t('inspector.overview.breedingBtn', {
          state: cave.breedingEnabled ? t('inspector.overview.breedingStateOn') : t('inspector.overview.breedingStateOff')
        })}
       </button>`
    : '';

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">${t('inspector.overview.title')}</h3>
      <div class="inspector-sub">${t('inspector.overview.sub')}</div>
    </div>
    <div class="section-card">
      <div class="section-heading">${t('inspector.overview.heading')}</div>
      <div class="small-note">
        ${t('inspector.overview.note', { count: idleAdults.length })}
      </div>
      <button data-action="dispatch-forage" class="btn-teal">
        ${t('inspector.overview.forageBtn')}
      </button>
      <button data-action="select-starter-chamber">
        ${t('inspector.overview.starterBtn')}
      </button>
      ${breedingBtn}
    </div>
  `;
}

function renderCollapseChamberCardHtml(
  state: GameState,
  chamber: Chamber,
  pendingCollapseChamberId: string | null
): string {
  const status = getChamberCollapseStatus(state, chamber.id);
  const heading = chamber.excavated ? t('inspector.collapse.headingExcavated') : t('inspector.collapse.headingPlanned');
  const defaultBtnLabel = chamber.excavated ? t('inspector.collapse.btnExcavated') : t('inspector.collapse.btnPlanned');
  const looseBtnLabel = chamber.excavated
    ? t('inspector.collapse.btnExcavatedEllipsis')
    : t('inspector.collapse.btnPlannedEllipsis');

  if (
    pendingCollapseChamberId === chamber.id &&
    status.canCollapse &&
    status.needsLooseItemConfirm
  ) {
    return `
      <div class="section-card" style="border-color:rgba(242,141,73,0.75);background:rgba(235,94,85,0.12);">
        <div class="section-heading" style="color:#ffd0b0;">${t('inspector.collapse.confirmTitle')}</div>
        <div class="small-note" style="color:#ffe6d1;">
          ${t('inspector.collapse.confirmBody', {
            name: `<strong>${chamber.name}</strong>`,
            summary: `<strong>${status.looseItemsSummary}</strong>`
          })}
        </div>
        <div class="control-row">
          <button data-action="confirm-collapse-chamber" data-chamber-id="${chamber.id}" class="btn-danger">
            ${t('inspector.collapse.confirmBtn')}
          </button>
          <button data-action="cancel-collapse-chamber">${t('common.cancel')}</button>
        </div>
      </div>
    `;
  }

  if (!status.canCollapse) {
    return `
      <div class="section-card">
        <div class="section-heading">${heading}</div>
        <div class="small-note">${status.blocker ?? t('inspector.collapse.fallbackBlocker')}</div>
        <button data-action="collapse-chamber" data-chamber-id="${chamber.id}" class="btn-danger" style="align-self:flex-start;" disabled>
          ${defaultBtnLabel}
        </button>
      </div>
    `;
  }

  if (status.needsLooseItemConfirm) {
    return `
      <div class="section-card">
        <div class="section-heading">${heading}</div>
        <div class="small-note" style="color:#ffd0b0;">
          ${t('inspector.collapse.looseRemain', { summary: `<strong>${status.looseItemsSummary}</strong>` })}
        </div>
        <button data-action="collapse-chamber" data-chamber-id="${chamber.id}" class="btn-danger" style="align-self:flex-start;">
          ${looseBtnLabel}
        </button>
      </div>
    `;
  }

  return `
    <div class="section-card">
      <div class="section-heading">${heading}</div>
      <div class="small-note">
        ${chamber.excavated ? t('inspector.collapse.readyExcavated') : t('inspector.collapse.readyPlanned')}
      </div>
      <button data-action="collapse-chamber" data-chamber-id="${chamber.id}" class="btn-danger" style="align-self:flex-start;">
        ${defaultBtnLabel}
      </button>
    </div>
  `;
}

function renderChamberInspector(
  state: GameState,
  chamber: Chamber,
  pendingCollapseChamberId: string | null = null
): string {
  const cave = state.caves[state.activeCaveId];
  const allAdults = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0 && c.role !== 'hatchling'
  );

  const eggsHere = Object.values(state.eggs).filter(
    (e) => e.caveId === cave.id && e.chamberId === chamber.id
  );
  const collapseCardHtml = renderCollapseChamberCardHtml(
    state,
    chamber,
    pendingCollapseChamberId
  );

  if (!chamber.excavated) {
    const diggers = allAdults.filter(
      (c) => c.assignment.mode === 'chamber' && c.assignment.targetId === chamber.id
    );
    return `
      <div class="inspector-header">
        <h3 class="inspector-title">${t('inspector.chamber.excavatingTitle', { name: chamber.name })}</h3>
        <div class="inspector-sub">${t('inspector.chamber.excavatingSub', { size: chamber.size.toUpperCase(), vein: chamber.env.elementalTag })}</div>
      </div>
      <div class="section-card">
        <div class="section-heading">${t('inspector.chamber.excavationProgress', { pct: Math.floor(chamber.digProgress) })}</div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${Math.floor(chamber.digProgress)}%"></div>
        </div>
        <div class="small-note">${t('inspector.chamber.assignedDiggers', { count: `<strong>${diggers.length}</strong>`, names: diggers.map((d) => d.name).join(', ') || t('common.none') })}</div>
        <div class="control-row">
          <button data-action="assign-chamber-worker" data-chamber-id="${chamber.id}" class="btn-primary">${t('inspector.chamber.assignDigger')}</button>
          <button data-action="unassign-chamber-worker" data-chamber-id="${chamber.id}" ${diggers.length === 0 ? 'disabled' : ''}>${t('inspector.chamber.removeDigger')}</button>
        </div>
      </div>
      ${collapseCardHtml}
    `;
  }

  const expandCardHtml = chamber.expandingToLarge
    ? (() => {
        const expandDiggers = allAdults.filter(
          (c) =>
            c.assignment.mode === 'chamber' &&
            c.assignment.targetId === chamber.id &&
            c.assignment.slotIndex === null
        );
        return `
          <div class="section-card">
            <div class="section-heading">${t('inspector.chamber.expanding', { pct: Math.floor(chamber.expandProgress) })}</div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${Math.floor(chamber.expandProgress)}%"></div>
            </div>
            <div class="small-note">${t('inspector.chamber.assignedDiggers', { count: `<strong>${expandDiggers.length}</strong>`, names: expandDiggers.map((d) => d.name).join(', ') || t('common.none') })}</div>
            <div class="control-row">
              <button data-action="assign-chamber-worker" data-chamber-id="${chamber.id}" class="btn-primary">${t('inspector.chamber.assignDigger')}</button>
              <button data-action="unassign-chamber-worker" data-chamber-id="${chamber.id}" ${expandDiggers.length === 0 ? 'disabled' : ''}>${t('inspector.chamber.removeDigger')}</button>
            </div>
          </div>
        `;
      })()
    : '';

  const slotsHtml = chamber.slots
    .map((slot) => {
      const slotWorkers = allAdults.filter(
        (c) =>
          c.assignment.mode === 'chamber' &&
          c.assignment.targetId === chamber.id &&
          c.assignment.slotIndex === slot.index
      );

      if (slot.buildingComponent) {
        const def = COMPONENT_CATALOG[slot.buildingComponent];
        const costParts = Object.entries(def.cost)
          .filter(([, req]) => req > 0)
          .map(
            ([itemId, req]) =>
              `${getItemDef(itemId)?.name ?? itemId} ${getItemCount(slot.deliveredMaterials, itemId)}/${req}`
          );
        const missingParts = Object.entries(def.cost)
          .filter(([, req]) => req > 0)
          .map(([itemId, req]) => {
            const shortfall =
              req -
              (getItemCount(slot.deliveredMaterials, itemId) +
                getItemCount(cave.stockpiles, itemId));
            return shortfall > 0 ? `${shortfall} ${getItemDef(itemId)?.name ?? itemId}` : null;
          })
          .filter((x): x is string => x !== null);
        const missingWarnHtml =
          missingParts.length > 0
            ? `<div class="small-note" style="color:#ffb3ae;">${t('inspector.chamber.waitingMaterials', { items: `<strong>${missingParts.join(', ')}</strong>` })}</div>`
            : '';
        return `
          <div class="section-card">
            <div class="section-heading">${t('inspector.chamber.buildingTitle', { slot: slot.index + 1, name: def.name })}</div>
            <div class="small-note">
              ${t('inspector.chamber.hauledInputs', { inputs: costParts.join(' • ') || t('common.none') })}
            </div>
            ${missingWarnHtml}
            <div class="progress-track">
              <div class="progress-fill" style="width:${Math.floor(slot.buildProgress)}%"></div>
            </div>
            <div class="small-note">${t('inspector.chamber.builders', { names: slotWorkers.map((w) => escapeHtml(w.name)).join(', ') || t('inspector.chamber.buildersNone') })}</div>
            <div class="control-row">
              <button data-action="assign-slot-worker" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-primary">${t('inspector.chamber.addBuilder')}</button>
              <button data-action="unassign-slot-worker" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" ${slotWorkers.length === 0 ? 'disabled' : ''}>${t('inspector.chamber.removeBuilder')}</button>
              <button data-action="dismantle-slot" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-danger">${t('common.cancel')}</button>
            </div>
          </div>
        `;
      }

      if (slot.component) {
        const def = COMPONENT_CATALOG[slot.component];
        let extraHtml = '';

        if (def.storageCapacity > 0) {
          const usedBulk = sumInventoryBulk(slot.stored);
          const allowed = getSlotAllowedCategories(slot);
          const filterBtns =
            def.acceptedTags.length > 1
              ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">
                  ${def.acceptedTags
                    .map((cat) => {
                      const on = allowed.includes(cat);
                      return `<button data-action="toggle-slot-category" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" data-category="${cat}" class="${on ? 'btn-active' : ''}" style="padding:2px 6px;font-size:10.5px;">${on ? '✓ ' : ''}${cat}</button>`;
                    })
                    .join('')}
                 </div>`
              : '';

          extraHtml += `
            <div class="small-note">
              ${t('inspector.chamber.bulkUsed', { val: `<strong>${Math.floor(usedBulk)} / ${def.storageCapacity}</strong>` })}<br/>
              ${t('inspector.chamber.contents', { summary: formatInventorySummary(slot.stored, 5) })}
            </div>
            ${filterBtns}
          `;
        }

        if (slot.component === 'grub_farm') {
          extraHtml += `
            <div class="small-note">${t('inspector.chamber.grubHarvest', { pct: Math.floor(slot.workProgress) })}</div>
            <div class="progress-track">
              <div class="progress-fill" style="background:#88d97b;width:${Math.floor(slot.workProgress)}%"></div>
            </div>
          `;
        }

        if (slot.component === 'fire_pit') {
          const fireStatus = slot.lit
            ? slot.fuelBuffer > 0
              ? t('inspector.chamber.fireBurning')
              : t('inspector.chamber.fireOut')
            : t('inspector.chamber.fireDoused');
          extraHtml += `
            <div class="small-note">
              ${t('inspector.chamber.fireStatus', { status: `<strong>${fireStatus}</strong>`, fuel: Math.floor(slot.fuelBuffer) })}
            </div>
            <button data-action="toggle-fire-pit" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-teal">
              ${slot.lit ? t('inspector.chamber.douseBtn') : t('inspector.chamber.lightBtn')}
            </button>
          `;
        }

        if (slot.component === 'shaman_workshop') {
          const activeIdeas = Object.values(state.progression.activeIdeas);
          const livingShamans = Object.values(state.critters).filter(
            (c) => c.caveId === cave.id && c.needs.health > 0 && c.role === 'shaman'
          );
          const hasRegaliaFact = state.progression.facts.includes('shaman_regalia');
          const slotApprentice = slotWorkers.find((w) => w.role === 'worker');

          if (activeIdeas.length > 0) {
            const lead = activeIdeas[0];
            const ideaDef = NOTION_CATALOG[lead.defId];
            const req = Math.max(1, lead.requiredProgress || ideaDef?.ponderTicks || 100);
            const pct = Math.min(100, Math.floor((lead.progress / req) * 100));
            extraHtml += `
              <div class="small-note">${t('inspector.chamber.pondering', { name: `<strong>${ideaDef?.name ?? lead.defId}</strong>`, pct })}</div>
              <div class="progress-track">
                <div class="progress-fill" style="background:#b88cff;width:${pct}%"></div>
              </div>
            `;
          } else {
            const activeTabId = state.progression.activeTabletId ?? null;
            const foundUndecoded = Object.entries(state.progression.tablets).find(([tid, t]) => {
              if (!t.found || t.decodedProgress >= 100) return false;
              const tDef = TABLET_CATALOG[tid];
              if (tDef && state.progression.facts.includes(tDef.unlocksFactId)) return false;
              return activeTabId ? tid === activeTabId : true;
            });
            if (foundUndecoded) {
              const [tid, tState] = foundUndecoded;
              const tDef = TABLET_CATALOG[tid];
              const pct = Math.min(100, Math.floor(tState.decodedProgress));
              extraHtml += `
                <div class="small-note">${t('inspector.chamber.tablet', { name: `<strong>${tDef?.name ?? tid}</strong>`, pct })}</div>
                <div class="progress-track">
                  <div class="progress-fill" style="background:#72dec2;width:${pct}%"></div>
                </div>
              `;
            } else {
              extraHtml += `<div class="small-note">${t('inspector.chamber.workshopHint')}</div>`;
            }
          }

          if (slotApprentice) {
            const appPct = Math.min(100, Math.floor(slotApprentice.apprenticeshipProgress));
            extraHtml += `
              <div class="small-note" style="color:#ffe29a;">
                ${livingShamans.length === 0 ? t('inspector.chamber.apprenticeSelf') : t('inspector.chamber.apprenticeMentor')}: <strong>${escapeHtml(slotApprentice.name)}</strong> (${t('common.percent', { pct: appPct })})
                ${appPct >= 100 ? t('inspector.chamber.apprenticeReady') : ''}
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="background:#f0be63;width:${appPct}%"></div>
              </div>
            `;
          }

          if ((hasRegaliaFact || livingShamans.length === 0) && !slotApprentice) {
            extraHtml += `
              <button
                data-action="assign-workshop-apprentice"
                data-chamber-id="${chamber.id}"
                data-slot-index="${slot.index}"
                class="btn-primary"
                style="align-self:flex-start;font-size:11px;padding:4px 8px;"
              >
                ${livingShamans.length === 0 ? t('inspector.chamber.assignSelfAwaken') : t('inspector.chamber.assignApprentice')}
              </button>
            `;
          }

          extraHtml += `
            <button data-action="toggle-modal" data-modal="mind" class="btn-teal" style="align-self:flex-start;">
              ${t('inspector.chamber.openMindBtn')}
            </button>
          `;
          extraHtml += renderSlotCraftingBenchHtml(state, cave, chamber, slot);
        }

        if (slot.component === 'armory') {
          extraHtml += renderSlotCraftingBenchHtml(state, cave, chamber, slot);
        }

        if (slot.component === 'clayworks') {
          extraHtml += renderSlotCraftingBenchHtml(state, cave, chamber, slot);
          const inscribed = cave.inscribedTablets ?? [];
          const inscrFactIds = new Set(inscribed.map((t) => t.factId));
          const inscribableFacts = state.progression.facts.filter(
            (fid) => !inscrFactIds.has(fid) && fid !== 'written_records'
          );
          if (slot.inscribingFactId) {
            const pct = Math.min(100, Math.floor(slot.inscribeProgress ?? 0));
            const factName = FACT_CATALOG[slot.inscribingFactId]?.name ?? slot.inscribingFactId;
            extraHtml += `
              <div style="padding:6px 8px;border-radius:7px;background:rgba(114,222,194,0.1);border:1px solid rgba(114,222,194,0.35);margin:6px 0;display:flex;flex-direction:column;gap:4px;">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;">
                  <strong>${t('inspector.chamber.inscribing', { name: factName })}</strong>
                  <span class="badge badge-pos">${t('common.percent', { pct })}</span>
                </div>
                <div class="progress-track"><div class="progress-fill" style="background:#72dec2;width:${pct}%"></div></div>
                <button data-action="cancel-clay-inscribe" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" style="align-self:flex-start;padding:2px 7px;font-size:10.5px;">${t('common.cancel')}</button>
              </div>
            `;
          } else {
            const costStr = Object.entries(CLAYWORKS_INSCRIBE_COST)
              .map(([m, q]) => `${q} ${getItemDef(m)?.name ?? m}`)
              .join(', ');
            const optionsHtml = inscribableFacts
              .slice(0, 6)
              .map(
                (fid) =>
                  `<button data-action="inscribe-clay-tablet" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" data-fact-id="${fid}" style="font-size:10.5px;padding:2px 6px;">📜 ${FACT_CATALOG[fid]?.name ?? fid}</button>`
              )
              .join('');
            extraHtml += `
              <div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.08);">
                <div class="small-note">${t('inspector.chamber.inscribeHeading', { cost: costStr, count: inscribed.length })}</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">
                  ${optionsHtml || `<span class="small-note">${t('inspector.chamber.allFactsInscribed')}</span>`}
                </div>
              </div>
            `;
          }
        }

        if (slot.component === 'egg_nest') {
          const slotNestedCount = eggsHere.filter((e) => e.nestedSlotIndex === slot.index).length;
          const autoOn = slot.autoGatherEggs !== false;
          extraHtml += `
            <div class="small-note">
              ${t('inspector.chamber.nestledEggs', { val: `<strong>${slotNestedCount} / ${def.eggCapacity}</strong>` })}
            </div>
            <div class="control-row">
              <button
                data-action="toggle-nest-autogather"
                data-chamber-id="${chamber.id}"
                data-slot-index="${slot.index}"
                class="${autoOn ? 'btn-active' : ''}"
                style="font-size:11px;padding:3px 7px;"
              >
                ${autoOn ? t('inspector.chamber.autoGatherOn') : t('inspector.chamber.autoGatherOff')}
              </button>
            </div>
          `;
        }

        const staffRoleHint = slot.component === 'shaman_workshop' ? t('inspector.chamber.staffShamanOnly') : '';
        const workerControls =
          def.maxWorkers > 0
            ? `
            <div class="small-note">
              ${t('inspector.chamber.staffLabel', {
                count: slotWorkers.length,
                max: def.maxWorkers,
                hint: staffRoleHint,
                names: slotWorkers.map((w) => escapeHtml(w.name)).join(', ') || t('inspector.chamber.unstaffed')
              })}
            </div>
            <div class="control-row">
              <button
                data-action="assign-slot-worker"
                data-chamber-id="${chamber.id}"
                data-slot-index="${slot.index}"
                class="btn-primary"
                ${slotWorkers.length >= def.maxWorkers ? 'disabled' : ''}
              >${t('inspector.chamber.addWorker')}</button>
              <button
                data-action="unassign-slot-worker"
                data-chamber-id="${chamber.id}"
                data-slot-index="${slot.index}"
                ${slotWorkers.length === 0 ? 'disabled' : ''}
              >${t('inspector.chamber.removeWorker')}</button>
            </div>
          `
            : `<div class="small-note">${t('inspector.chamber.passiveRoom')}</div>`;

        return `
          <div class="section-card">
            <div class="section-heading">${t('inspector.chamber.slotTitle', { slot: slot.index + 1, name: def.name })}</div>
            <div class="small-note">${def.description}</div>
            ${extraHtml}
            ${workerControls}
            <button data-action="dismantle-slot" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-danger" style="align-self:flex-start;margin-top:2px;">
              ${t('common.dismantle')}
            </button>
          </div>
        `;
      }

      // Empty Slot -> Build catalog options
      const buildOptions = BUILDABLE_COMPONENTS.map((compId) => {
        const def = COMPONENT_CATALOG[compId];
        const unlocked = !def.requiredFact || state.progression.facts.includes(def.requiredFact);
        const excludeSlot = { chamberId: chamber.id, slotIndex: slot.index };
        const ingredientStates = Object.entries(def.cost)
          .filter(([, req]) => req > 0)
          .map(([itemId, req]) => {
            const available = getAvailableCaveMaterialCount(cave, itemId, excludeSlot);
            const reserved = getReservedCaveMaterialCount(cave, itemId, excludeSlot);
            return {
              name: getItemDef(itemId)?.name ?? itemId,
              req,
              reserved,
              short: available < req
            };
          });
        const canAfford = ingredientStates.every((entry) => !entry.short);
        const costHtml = formatCostIngredientsHtml(ingredientStates);
        const reservedShortfalls =
          unlocked && !canAfford
            ? ingredientStates
                .filter((entry) => entry.reserved > 0 && entry.short)
                .map((entry) => t('common.reservedSuffix', { count: entry.reserved, name: entry.name }))
            : [];
        const reservedHint =
          reservedShortfalls.length > 0 ? ` (${reservedShortfalls.join(', ')})` : '';

        const reqFactName = def.requiredFact
          ? FACT_CATALOG[def.requiredFact]?.name ?? def.requiredFact
          : '';
        const lockHint =
          compId === 'grub_farm'
            ? t('inspector.chamber.lockGrubFarm')
            : compId === 'fire_pit'
              ? t('inspector.chamber.lockFirePit')
              : compId === 'treasure_horde'
                ? t('inspector.chamber.lockTreasureHorde')
                : compId === 'egg_nest'
                  ? t('inspector.chamber.lockEggNest', { fact: reqFactName || t('inspector.chamber.lockEggNestDefault') })
                  : compId === 'armory'
                    ? t('inspector.chamber.lockArmory', { fact: reqFactName || t('inspector.chamber.lockArmoryDefault') })
                    : t('inspector.chamber.lockDefault', { fact: reqFactName });

        return `
          <div class="build-option">
            <div class="build-option-info">
              <span class="build-option-name">${def.name}</span>
              <span class="build-option-cost">
                ${unlocked ? `${t('common.costFormat', { cost: costHtml || t('common.free') })}${reservedHint}` : t('inspector.chamber.lockedWrap', { hint: lockHint })}
              </span>
            </div>
            <button
              data-action="build-component"
              data-chamber-id="${chamber.id}"
              data-slot-index="${slot.index}"
              data-component="${compId}"
              ${!unlocked || !canAfford ? 'disabled' : ''}
            >
              ${t('common.build')}
            </button>
          </div>
        `;
      }).join('');

      return `
        <div class="section-card">
          <div class="section-heading">${t('inspector.chamber.slotEmpty', { slot: slot.index + 1 })}</div>
          ${buildOptions}
        </div>
      `;
    })
    .join('');

  const looseTotal = sumInventoryCount(chamber.floorPile);
  const canLarge = state.progression.facts.includes('large_chambers');

  const hasBuiltEggNest = chamber.slots.some(
    (s) => s.component === 'egg_nest' && !s.buildingComponent
  );
  const eggNestCap = chamber.slots.reduce(
    (sum, s) =>
      sum +
      (s.component === 'egg_nest' && !s.buildingComponent
        ? COMPONENT_CATALOG.egg_nest.eggCapacity
        : 0),
    0
  );
  const nestedHereCount = eggsHere.filter((e) => e.nestedSlotIndex !== null).length;
  const unNestedCaveEggs = Object.values(state.eggs).filter(
    (e) => e.caveId === cave.id && e.nestedSlotIndex === null
  );
  const knowsShellHeraldry = state.progression.facts.includes('shell_heraldry');

  const eggsListHtml =
    eggsHere.length === 0
      ? `<div class="small-note">${t('inspector.chamber.noEggs')}</div>`
      : eggsHere
          .map((egg, idx) => {
            const pct = Math.max(0, Math.min(100, Math.floor(egg.progress)));
            const isNested = egg.nestedSlotIndex !== null;
            const isTended =
              isNested &&
              Boolean(findEggNestCaregiver(state, cave.id, chamber.id, egg.nestedSlotIndex!));
            const elemParts = Object.entries(egg.exposure.elemental)
              .filter(([, v]) => v > 0)
              .map(([k, v]) => `${k}:${Math.floor(v)}t`)
              .join(' ');
            const matParts = Object.entries(egg.exposure.materials)
              .filter(([, v]) => (v ?? 0) > 0)
              .map(([k, v]) => `${k}:${Math.floor(v ?? 0)}t`)
              .join(' ');
            const statusText = !isNested
              ? t('inspector.chamber.eggFloorStatus')
              : isTended
                ? t('inspector.chamber.eggNestedTended', { slot: egg.nestedSlotIndex! + 1 })
                : t('inspector.chamber.eggNestedUntended', { slot: egg.nestedSlotIndex! + 1 });
            const evenRatio = getEggIncubationEvenRatio(egg);
            const forecastTier = classifyIncubationQuality(evenRatio);
            const forecastLabel =
              forecastTier === 'runt'
                ? t('common.incubationQuality.runt')
                : forecastTier === 'robust'
                  ? t('common.incubationQuality.robust')
                  : t('common.incubationQuality.normal');
            const forecastText = knowsShellHeraldry
              ? t('inspector.chamber.eggQualityForecast', {
                  quality: forecastLabel,
                  pct: Math.round(evenRatio * 100),
                  even: Math.floor(egg.evenIncubationTicks ?? 0),
                  uneven: Math.floor(egg.unevenIncubationTicks ?? 0)
                })
              : t('inspector.chamber.eggQualityUnread');
            const imprintText = knowsShellHeraldry
              ? egg.lineageImprint
                ? t('inspector.chamber.eggMottlingImprint', { arch: egg.lineageImprint.archetype.toUpperCase() })
                : t('inspector.chamber.eggMottlingClean')
              : t('inspector.chamber.eggShellUnread');
            const parentsText = egg.parentNames
              ? t('inspector.chamber.eggParents', { parentA: escapeHtml(egg.parentNames[0]), parentB: escapeHtml(egg.parentNames[1]) })
              : '';
            return `
              <div style="padding:6px 8px;border-radius:7px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.07);display:flex;flex-direction:column;gap:4px;">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;">
                  <strong>${t('inspector.chamber.eggTitle', { num: idx + 1, id: egg.id })}</strong>
                  <span class="badge ${isTended ? 'badge-pos' : ''}">
                    ${statusText} • ${t('common.percent', { pct })}
                  </span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style="background:${isTended ? '#f5c76b' : '#7ec8e3'};width:${pct}%"></div>
                </div>
                <div class="small-note" style="font-size:11px;">
                  ${forecastText}
                </div>
                <div class="small-note" style="font-size:11px;">
                  ${imprintText}${parentsText}
                </div>
                <div class="small-note" style="font-size:11px;">
                  ${t('inspector.chamber.eggExposure', {
                    heat: `<strong>${Math.floor(egg.exposure.heatTicks)}t</strong>`,
                    light: `<strong>${Math.floor(egg.exposure.lightTicks)}t</strong>`,
                    mat: `<strong>${matParts || '0t'}</strong>`,
                    elem: `<strong>${elemParts || '0t'}</strong>`
                  })}
                </div>
              </div>
            `;
          })
          .join('');

  const moveEggBtnHtml = hasBuiltEggNest
    ? `
      <button
        data-action="move-egg-here"
        data-chamber-id="${chamber.id}"
        class="btn-primary"
        ${unNestedCaveEggs.length === 0 || nestedHereCount >= eggNestCap ? 'disabled' : ''}
      >
        ${t('inspector.chamber.moveEggBtn', {
          loose: unNestedCaveEggs.length,
          s: unNestedCaveEggs.length === 1 ? '' : 's',
          nested: nestedHereCount,
          cap: eggNestCap
        })}
      </button>
    `
    : '';

  const matInfParts = Object.entries(chamber.env.materialInfluence)
    .filter(([, v]) => (v ?? 0) > 0)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .slice(0, 5)
    .map(([mat, val]) => `${mat}:${val}`);

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">${chamber.name}</h3>
      <div class="inspector-sub">
        ${t('inspector.chamber.sizeVeinSub', {
          size: chamber.size === 'large' ? t('inspector.chamber.sizeLarge') : t('inspector.chamber.sizeSmall'),
          vein: chamber.env.elementalTag.toUpperCase()
        })}
      </div>
    </div>

    <div class="section-card">
      <div class="section-heading">${t('inspector.chamber.envHeading')}</div>
      <div class="small-note">
        ${t('inspector.chamber.envStats', { heat: chamber.env.heat, light: chamber.env.light, smoke: chamber.env.smoke })}
      </div>
      <div class="small-note">
        ${t('inspector.chamber.matInfluence', { parts: `<strong>${matInfParts.join(', ') || t('common.none')}</strong>` })}
      </div>
      <div class="control-row">
        <button data-action="start-freeform-dig" data-chamber-id="${chamber.id}" class="btn-teal">
          ${t('inspector.chamber.digNewBtn')}
        </button>
        <button data-action="start-cross-tunnel" data-chamber-id="${chamber.id}">
          ${t('inspector.chamber.crossTunnelBtn')}
        </button>
      </div>
      ${
        chamber.size === 'small' && !chamber.expandingToLarge
          ? `<button
              data-action="expand-large"
              data-chamber-id="${chamber.id}"
              ${!canLarge ? 'disabled' : ''}
              title="${canLarge ? t('inspector.chamber.expandTitleOn') : t('inspector.chamber.expandTitleOff')}"
             >
              ${canLarge ? t('inspector.chamber.expandBtnOn') : t('inspector.chamber.expandBtnOff')}
             </button>`
          : ''
      }
    </div>

    ${collapseCardHtml}
    ${expandCardHtml}
    ${slotsHtml}

    <div class="section-card">
      <div class="section-heading">${t('inspector.chamber.floorHeading', { count: eggsHere.length, s: eggsHere.length === 1 ? '' : 's' })}</div>
      <div class="small-note">
        ${t('inspector.chamber.loosePile', { val: `<strong>${t('inspector.chamber.looseCount', { count: looseTotal })}</strong>` })}
        ${
          looseTotal > 0
            ? t('inspector.chamber.looseBreakdown', {
                food: sumFoodCount(chamber.floorPile),
                mat: sumMaterialCount(chamber.floorPile),
                trs: sumTreasureCount(chamber.floorPile)
              })
            : t('inspector.chamber.looseClean')
        }
      </div>
      ${eggsListHtml}
      ${moveEggBtnHtml}
    </div>
  `;
}

function renderCritterInspector(state: GameState, cave: Cave, critter: Critter): string {
  const cargoText = critter.carryingEggId
    ? t('inspector.critter.carryingEgg', { id: critter.carryingEggId })
    : hasAnyItems(critter.cargo)
      ? formatInventorySummary(critter.cargo)
      : t('inspector.critter.emptyHands');
  const rationsText =
    critter.carriedRations.length > 0
      ? critter.carriedRations.map((id) => getItemDef(id)?.name ?? id).join(', ')
      : t('inspector.critter.emptyPouch');

  const stealth = getDerivedStealth(critter, cave);
  const carryBulk = getEffectiveCarryBulk(critter);
  const armor = getCritterArmor(critter);
  const effBravery = getEffectiveTrait(critter, 'bravery', cave);
  const effRationality = getEffectiveTrait(critter, 'rationality', cave);
  const giftedCheck = isMentallyGifted(critter);
  const fullMantle = hasFullShamanMantle(critter);
  const knowsBroodDiscipline = state.progression.facts.includes('brood_discipline');
  const knowsShellHeraldry = state.progression.facts.includes('shell_heraldry');

  const sexBadge =
    critter.sex === 'male'
      ? `<span class="badge" style="color:#9ad0ff;">${t('common.maleLabel')}</span>`
      : `<span class="badge" style="color:#ffb6d9;">${t('common.femaleLabel')}</span>`;
  const giftedBadge =
    critter.role === 'worker' && giftedCheck.gifted
      ? `<span class="badge badge-pos" title="${t('inspector.critter.giftedTitle')}">${t('inspector.critter.giftedBadge')}</span>`
      : critter.isFoundingShaman
        ? `<span class="badge badge-pos">${t('inspector.critter.founderBadge')}</span>`
        : '';

  const remShiftTicks = getRemainingSexShiftTicks(critter);
  const cycleText =
    critter.role === 'hatchling' || critter.archetype === 'dragon_hatchling'
      ? t('inspector.critter.cycleJuvenile')
      : knowsShellHeraldry && remShiftTicks !== null
        ? critter.sex === 'female' && critter.fertilized
          ? t('inspector.critter.cyclePaused', { days: (remShiftTicks / TICKS_PER_DAY).toFixed(1) })
          : t('inspector.critter.cycleRemaining', { days: (remShiftTicks / TICKS_PER_DAY).toFixed(1), pct: Math.floor(critter.sexCycleProgress) })
        : t('inspector.critter.cycleHidden');

  const gestationHtml =
    critter.sex === 'female' && critter.fertilized
      ? `
        <div class="small-note" style="color:#ffe29a;">
          ${t('inspector.critter.gestation', {
            label: `<strong>${t('inspector.critter.gestationLabel')}</strong>`,
            pct: Math.floor(critter.gestationProgress),
            donor: escapeHtml(critter.donorSnapshot?.donorName ?? t('common.unknown'))
          })}
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="background:#ffe29a;width:${Math.floor(critter.gestationProgress)}%"></div>
        </div>
      `
      : critter.postLayCooldownTicks > 0
        ? `<div class="small-note">${t('inspector.critter.postLayCooldown', { days: (critter.postLayCooldownTicks / TICKS_PER_DAY).toFixed(1) })}</div>`
        : '';

  const breedingToggleTitle =
    critter.role === 'hatchling'
      ? critter.allowBreeding
        ? t('common.courtshipTitleHatchlingAllowed')
        : t('common.courtshipTitleHatchlingPaused')
      : critter.allowBreeding
        ? t('common.courtshipTitleAdultAllowed')
        : t('common.courtshipTitleAdultPaused');
  const breedingToggleHtml = knowsBroodDiscipline
    ? `
        <button
          data-action="toggle-critter-breeding"
          data-critter-id="${critter.id}"
          class="${critter.allowBreeding ? 'btn-active' : ''}"
          style="align-self:flex-start;font-size:11px;padding:3px 8px;margin-top:2px;"
          title="${breedingToggleTitle}"
        >
          ${critter.allowBreeding ? t('common.courtshipAllowed') : t('common.courtshipPaused')}
        </button>
      `
    : '';

  const apprenticeHtml =
    critter.role === 'worker' && (critter.apprenticeshipProgress > 0 || giftedCheck.gifted)
      ? `
        <div class="small-note" style="color:#d6b8ff;margin-top:2px;">
          ${t('inspector.critter.training', { label: `<strong>${t('inspector.critter.trainingLabel')}</strong>`, pct: Math.floor(critter.apprenticeshipProgress) })}
          ${
            critter.apprenticeshipProgress >= 100
              ? t('inspector.critter.trainingReady')
              : t('inspector.critter.trainingHint')
          }
        </div>
      `
      : '';

  const domainGroupsHtml = COGNITIVE_DOMAIN_GROUPS.map((grp) => {
    const cells = grp.domains
      .map((dom) => {
        const baseVal = Math.floor(critter.domainExperience[dom] ?? 0);
        const effVal = getEffectiveDomainSkill(critter, dom);
        const boosted = effVal > baseVal;
        return `
          <div style="padding:3px 5px;border-radius:5px;background:rgba(255,255,255,0.04);display:flex;justify-content:space-between;font-size:10.5px;">
            <span style="color:#cfc6b8;">${dom}</span>
            <strong style="color:${boosted ? '#a8f09c' : effVal > 0 ? '#ffe29a' : '#777'};">${effVal}</strong>
          </div>
        `;
      })
      .join('');
    return `
      <div style="margin-top:4px;">
        <div style="font-size:10px;text-transform:uppercase;color:#9eaab8;margin-bottom:2px;">${grp.label}</div>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px;">${cells}</div>
      </div>
    `;
  }).join('');

  const equipSlots: Array<{ key: keyof CritterEquipment; label: string }> = [
    { key: 'head', label: t('common.equipHead') },
    { key: 'body', label: t('common.equipBody') },
    { key: 'mainHand', label: t('common.equipMainHand') },
    { key: 'offHand', label: t('common.equipOffHand') }
  ];

  const equipRows = equipSlots
    .map(({ key, label }) => {
      const equippedId = critter.equipment[key];
      const def = equippedId ? getItemDef(equippedId) : undefined;
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;gap:6px;">
          <span><strong>${label}:</strong> ${def ? def.name : t('common.dash')}</span>
          ${
            equippedId
              ? `<button data-action="unequip-critter-slot" data-critter-id="${critter.id}" data-equip-slot="${key}" style="padding:2px 6px;font-size:10.5px;">${t('common.unequip')}</button>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  const availableGear = Object.entries(cave.stockpiles)
    .filter(([itemId, amt]) => amt > 0 && getItemCategory(itemId) === 'equipment')
    .map(([itemId, amt]) => {
      const def = getItemDef(itemId);
      return `<button data-action="equip-critter-item" data-critter-id="${critter.id}" data-item-id="${itemId}" style="padding:3px 7px;font-size:11px;">${t('inspector.critter.equipBtn', { name: def?.name ?? itemId, count: amt })}</button>`;
    })
    .join('');

  const hatchlingCard =
    critter.role === 'hatchling'
      ? (() => {
          const dietStr = Object.entries(critter.dietExposure)
            .filter(([, n]) => n > 0)
            .map(([tag, n]) => `${tag}:${n}`)
            .join(', ');
          return `
            <div class="section-card">
              <div class="section-heading">${t('inspector.critter.maturation', { pct: Math.floor(critter.growthProgress) })}</div>
              <div class="progress-track">
                <div class="progress-fill" style="background:#ffe29a;width:${Math.floor(critter.growthProgress)}%"></div>
              </div>
              <div class="small-note">${t('inspector.critter.dietHistory', { diet: `<strong>${dietStr || t('inspector.critter.dietNone')}</strong>` })}</div>
            </div>
          `;
        })()
      : '';

  const buffsHtml =
    critter.activeBuffs.length > 0
      ? `<div class="small-note" style="color:#a8f09c;">${t('inspector.critter.activeBuffs', {
          buffs: critter.activeBuffs
            .map((b) => `${b.name} (${Math.ceil(b.remainingTicks / 10)}s)`)
            .join(', ')
        })}</div>`
      : '';

  const incubationQualityHtml = critter.incubationQuality
    ? (() => {
        const qualityLabel =
          critter.incubationQuality === 'runt'
            ? t('common.incubationQuality.runt')
            : critter.incubationQuality === 'robust'
              ? t('common.incubationQuality.robust')
              : t('common.incubationQuality.normal');
        const deltaParts = Object.entries(critter.incubationTraitDeltas ?? {})
          .filter(([, d]) => d !== undefined && d !== 0)
          .map(([k, d]) => `${k} ${d! > 0 ? `+${d}` : d}`);
        const deltasSuffix = deltaParts.length > 0 ? ` (${deltaParts.join(', ')})` : '';
        return `<div class="small-note">${t('inspector.critter.incubationQualityLine', {
          label: `<strong>${t('inspector.critter.incubationQualityLabel')}</strong>`,
          quality: qualityLabel,
          deltas: deltasSuffix
        })}</div>`;
      })()
    : '';

  return `
    <div class="inspector-header">
      <h3 class="inspector-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:${critter.scaleColor};border:1px solid #fff;"></span>
        ${escapeHtml(critter.name)}
        ${sexBadge}
        ${giftedBadge}
      </h3>
      <div class="inspector-sub">
        ${t('inspector.critter.sub', {
          role: critter.role.toUpperCase(),
          arch: critter.archetype,
          size: critter.size.toFixed(2),
          parents: critter.parentNames
            ? t('inspector.chamber.eggParents', { parentA: escapeHtml(critter.parentNames[0]), parentB: escapeHtml(critter.parentNames[1]) })
            : ''
        })}
      </div>
    </div>

    ${hatchlingCard}

    <div class="section-card">
      <div class="section-heading">${t('inspector.critter.bioHeading')}</div>
      <div class="small-note"><strong>${t('inspector.critter.scaleCycleLabel')}</strong> ${cycleText}</div>
      ${incubationQualityHtml}
      ${gestationHtml}
      ${apprenticeHtml}
      ${fullMantle ? `<div class="small-note" style="color:#a8f09c;">${t('inspector.critter.mantleBonus', { label: `<strong>${t('inspector.critter.mantleBonusLabel')}</strong>` })}</div>` : ''}
      ${breedingToggleHtml}
    </div>

    <div class="section-card">
      <div class="section-heading">${t('inspector.critter.needsHeading')}</div>
      <div class="small-note">${t('inspector.critter.hunger', { val: Math.floor(critter.needs.hunger) })}</div>
      <div class="progress-track">
        <div class="progress-fill" style="background:${critter.needs.hunger < 25 ? '#eb5e55' : '#88d97b'};width:${Math.floor(critter.needs.hunger)}%"></div>
      </div>
      <div class="small-note">${t('inspector.critter.energy', { val: Math.floor(critter.needs.energy) })}</div>
      <div class="progress-track">
        <div class="progress-fill" style="background:#72dec2;width:${Math.floor(critter.needs.energy)}%"></div>
      </div>
      <div class="small-note">${t('inspector.critter.health', { val: Math.floor(critter.needs.health) })}</div>
      <div class="progress-track">
        <div class="progress-fill" style="background:#f0be63;width:${Math.floor(critter.needs.health)}%"></div>
      </div>
      ${buffsHtml}
    </div>

    <div class="section-card">
      <div class="section-heading">${t('inspector.critter.logisticsHeading')}</div>
      <div class="small-note">
        ${t('inspector.critter.modeLine', {
          modeLabel: `<strong>${t('inspector.critter.labelMode')}</strong>`,
          mode: critter.role === 'hatchling'
            ? t('inspector.critter.modeJuvenile')
            : critter.assignment.pinned
              ? t('inspector.critter.modePinned')
              : t('inspector.critter.modeAuto'),
          activityLabel: `<strong>${t('inspector.critter.labelActivity')}</strong>`,
          activity: critter.activity.replace('_', ' ')
        })}
      </div>
      <div class="small-note">${t('inspector.critter.derivedStats', {
        stealthLabel: `<strong>${t('inspector.critter.labelStealth')}</strong>`,
        stealth,
        bulkLabel: `<strong>${t('inspector.critter.labelCarryBulk')}</strong>`,
        bulk: carryBulk,
        armorLabel: `<strong>${t('inspector.critter.labelArmor')}</strong>`,
        armor
      })}</div>
      <div class="small-note">${t('inspector.critter.rationPouch', {
        label: `<strong>${t('inspector.critter.labelRationPouch', { count: critter.carriedRations.length })}</strong>`,
        rations: rationsText
      })}</div>
      <div class="small-note">${t('inspector.critter.carrying', {
        label: `<strong>${t('inspector.critter.labelCarrying')}</strong>`,
        cargo: cargoText
      })}</div>
      <div class="control-row">
        <button data-action="set-critter-idle" data-critter-id="${critter.id}" ${critter.assignment.mode === 'mission' || critter.role === 'hatchling' ? 'disabled' : ''}>
          ${t('inspector.critter.setAutoBtn')}
        </button>
        <button data-action="dispatch-forage" data-critter-id="${critter.id}" class="btn-teal" ${critter.assignment.mode === 'mission' || critter.role === 'hatchling' ? 'disabled' : ''}>
          ${t('inspector.critter.sendForagingBtn')}
        </button>
      </div>
      ${
        critter.role !== 'hatchling'
          ? (() => {
              const duties = ensureCritterJobDuties(critter);
              const chips = ALL_JOB_DUTIES.map((duty) => {
                const meta = JOB_DUTY_META[duty];
                const on = duties[duty] !== false;
                return `<button
                  data-action="toggle-critter-duty"
                  data-critter-id="${critter.id}"
                  data-duty="${duty}"
                  class="${on ? 'btn-active' : ''}"
                  style="padding:3px 6px;font-size:10.5px;opacity:${on ? '1' : '0.45'};"
                  title="${meta.label}"
                >${meta.icon} ${meta.shortLabel}</button>`;
              }).join('');
              return `
                <div class="section-heading" style="margin-top:4px;">${t('inspector.critter.dutiesHeading')}</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;">${chips}</div>
              `;
            })()
          : ''
      }
    </div>

    ${
      critter.role !== 'hatchling'
        ? `
          <div class="section-card">
            <div class="section-heading">${t('inspector.critter.equipHeading')}</div>
            <div style="display:flex;flex-direction:column;gap:4px;">${equipRows}</div>
            ${
              availableGear
                ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;">${availableGear}</div>`
                : `<div class="small-note" style="margin-top:4px;">${t('inspector.critter.noGear')}</div>`
            }
          </div>
        `
        : ''
    }

    <div class="section-card">
      <div class="section-heading">${t('inspector.critter.traitsHeading')}</div>
      <div class="small-note">
        ${t('inspector.critter.traitsLine', {
          imag: critter.traits.imagination,
          aware: critter.traits.awareness,
          refl: critter.traits.selfReflection,
          rat: effRationality,
          brav: effBravery
        })}
      </div>
      ${domainGroupsHtml}
      <div class="small-note" style="margin-top:4px;">
        ${t('inspector.critter.memoriesLine', {
          memLabel: `<strong>${t('inspector.critter.labelMemories')}</strong>`,
          mem: critter.witnessedEvents.length,
          notionsLabel: `<strong>${t('inspector.critter.labelNotionsSparked')}</strong>`,
          notions: critter.notionsSparked ?? 0
        })}
      </div>
    </div>
  `;
}

function renderSurfaceInspector(state: GameState): string {
  const cave = state.caves[state.activeCaveId];
  const reserve = cave
    ? calculateCaveFoodReserve(state, cave)
    : { totalEdibleMeals: 0, dailyConsumptionMeals: 0, remainingDays: 0, remainingTicks: 0 };
  const curThresh = cave?.autoForageThresholdDays ?? 1.25;
  const threshBtns = [0, 0.75, 1.25, 2, 3]
    .map(
      (val) =>
        `<button data-action="set-autoforage-threshold" data-threshold-days="${val}" class="${Math.abs(curThresh - val) < 0.05 ? 'btn-active' : ''}" style="padding:2px 6px;font-size:10.5px;">${val === 0 ? t('common.off') : t('inspector.surface.thresholdLimit', { val })}</button>`
    )
    .join('');
  const filterChips = ALL_FORAGE_CATEGORIES.map((cat) => {
    const on = cave?.forageFilter.includes(cat) ?? true;
    return `<button data-action="toggle-forage-category" data-forage-cat="${cat}" class="${on ? 'btn-active' : ''}" style="padding:2px 6px;font-size:11px;">${on ? '✓ ' : ''}${cat}</button>`;
  }).join('');

  const active = Object.values(state.missions).filter((m) => !m.resolved);
  const listHtml =
    active.length === 0
      ? `<div class="small-note">${t('inspector.surface.noForagers')}</div>`
      : active
          .map((m) => {
            const names = m.critterIds.map((id) => escapeHtml(state.critters[id]?.name ?? t('common.critter'))).join(', ');
            const pct = Math.min(
              100,
              Math.floor((m.elapsedTicks / Math.max(1, m.durationTicks)) * 100)
            );
            return `
              <div class="small-note">${t('inspector.surface.foragerLine', {
                names: `<strong>${names}</strong>`,
                pct,
                encounters: m.encountersResolved
              })}</div>
              <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            `;
          })
          .join('');

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">${t('inspector.surface.title')}</h3>
      <div class="inspector-sub">${t('inspector.surface.sub')}</div>
    </div>
    <div class="section-card">
      <div class="section-heading">${t('inspector.surface.forageHeading')}</div>
      <div class="small-note">
        ${t('inspector.surface.forageNote')}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;">${filterChips}</div>
      <div class="control-row" style="margin-top:4px;">
        <button data-action="dispatch-forage" class="btn-primary">
          ${t('inspector.surface.dispatchBtn')}
        </button>
        <button data-action="toggle-shaman-autopilot" class="${cave?.shamanForageAutoPilot ? 'btn-active' : ''}">
          ${cave?.shamanForageAutoPilot ? t('inspector.surface.autopilot') : t('inspector.surface.interactive')}
        </button>
      </div>
    </div>
    <div class="section-card">
      <div class="section-heading">${t('inspector.surface.thresholdHeading')}</div>
      <div class="small-note">
        ${t('inspector.surface.foodReserve', {
          val: `<strong>${reserve.remainingDays >= 25 ? t('common.daysPlusLong') : t('inspector.surface.foodReserveDays', { days: reserve.remainingDays.toFixed(1), ticks: reserve.remainingTicks })}</strong>`
        })}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;">${threshBtns}</div>
    </div>
    <div class="section-card">
      <div class="section-heading">${t('inspector.surface.activeHeading')}</div>
      ${listHtml}
    </div>
  `;
}

function renderPocketInspector(state: GameState, pocketId: string): string {
  const cave = state.caves[state.activeCaveId];
  const pocket = cave?.pockets[pocketId];
  if (!pocket) return '';

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">${
        pocket.visibility === 'revealed' ? pocket.name : t('inspector.pocket.hiddenTitle')
      }</h3>
      <div class="inspector-sub">
        ${
          pocket.visibility === 'revealed'
            ? t('inspector.pocket.revealedSub', { elem: pocket.elementalTag.toUpperCase(), richness: pocket.richness })
            : t('inspector.pocket.hiddenSub')
        }
      </div>
    </div>
    <div class="section-card">
      <div class="small-note">
        ${t('inspector.pocket.note')}
      </div>
      <button data-action="dig-pocket" data-pocket-id="${pocket.id}" class="btn-primary">
        ${t('inspector.pocket.digBtn')}
      </button>
    </div>
  `;
}

function renderConnectionInspector(state: GameState, connId: string): string {
  const cave = state.caves[state.activeCaveId];
  const conn = cave?.connections[connId];
  if (!conn) return '';
  const fromName = conn.fromId === 'SURFACE' ? t('common.caveMouth') : cave.chambers[conn.fromId]?.name;
  const toName = conn.toId === 'SURFACE' ? t('common.caveMouth') : cave.chambers[conn.toId]?.name;
  const isSurfaceConn = conn.fromId === 'SURFACE' || conn.toId === 'SURFACE';
  const trapCount = countTunnelTraps(conn.enhancements);

  const enhancementIds = Object.keys(ENHANCEMENT_CATALOG) as EnhancementType[];
  const enhancementOptionsHtml = enhancementIds
    .filter((enhId) => enhId !== 'disguised_entrance' || isSurfaceConn)
    .map((enhId) => {
      const def = ENHANCEMENT_CATALOG[enhId];
      const installed = conn.enhancements.includes(enhId);
      const isTrap = enhId !== 'ladder' && enhId !== 'disguised_entrance';
      const trapCapHit = isTrap && !installed && trapCount >= MAX_TRAPS_PER_TUNNEL;
      const unlocked = !def.requiredFact || state.progression.facts.includes(def.requiredFact);
      const ingredientStates = Object.entries(def.cost)
        .filter(([, req]) => req > 0)
        .map(([matId, req]) => ({
          name: getItemDef(matId)?.name ?? matId,
          req,
          short: getAvailableCaveMaterialCount(cave, matId) < req
        }));
      const canAfford = ingredientStates.every((entry) => !entry.short);
      const costHtml = formatCostIngredientsHtml(ingredientStates);
      const reqFactName = FACT_CATALOG[def.requiredFact]?.name ?? def.requiredFact;

      return `
        <div class="build-option">
          <div class="build-option-info">
            <span class="build-option-name">${def.name}${isTrap ? ` <span class="muted">${t('inspector.connection.trapSuffix')}</span>` : ''}</span>
            <span class="build-option-cost">${def.description}</span>
            <span class="build-option-cost">
              ${
                installed
                  ? t('inspector.connection.installed')
                  : trapCapHit
                    ? t('inspector.connection.trapLimit', { count: trapCount, max: MAX_TRAPS_PER_TUNNEL })
                    : unlocked
                      ? t('common.costFormat', { cost: costHtml || t('common.free') })
                      : t('common.requiresFact', { fact: reqFactName })
              }
            </span>
          </div>
          <button
            data-action="install-connection-enhancement"
            data-connection-id="${conn.id}"
            data-enhancement="${enhId}"
            ${installed || trapCapHit || !unlocked || !canAfford ? 'disabled' : ''}
          >
            ${installed ? t('common.built') : t('common.install')}
          </button>
        </div>
      `;
    })
    .join('');

  const collapseCheck = canCollapseTunnel(cave, conn.id, state);
  const installedNames = conn.enhancements
    .map((id) => ENHANCEMENT_CATALOG[id]?.name ?? id)
    .join(', ');
  const collapseNote = !collapseCheck.valid
    ? collapseCheck.reason
    : installedNames
      ? t('inspector.connection.collapseWithEnh', { names: installedNames })
      : t('inspector.connection.collapsePlain');

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">${t('inspector.connection.title')}</h3>
      <div class="inspector-sub">${t('inspector.connection.sub', { from: fromName ?? '', to: toName ?? '' })}</div>
    </div>
    <div class="section-card">
      <div class="section-heading">${t('inspector.connection.enhHeading')}</div>
      <div class="small-note">
        ${t('inspector.connection.installedLabel', { names: `<strong>${installedNames || t('inspector.connection.bareRock')}</strong>` })}
      </div>
      ${enhancementOptionsHtml}
    </div>
    <div class="section-card">
      <div class="section-heading">${t('inspector.connection.structHeading')}</div>
      <div class="small-note">${collapseNote}</div>
      <button
        data-action="collapse-tunnel"
        data-connection-id="${conn.id}"
        class="btn-danger"
        style="align-self:flex-start;"
        ${!collapseCheck.valid ? 'disabled' : ''}
      >
        ${t('inspector.connection.collapseBtn')}
      </button>
    </div>
  `;
}

function renderWorldNodeInspector(state: GameState, nodeId: string): string {
  const node = state.world.nodes[nodeId];
  if (!node) return '';
  return `
    <div class="inspector-header">
      <h3 class="inspector-title">${node.name}</h3>
      <div class="inspector-sub">${t('inspector.world.sub', { type: node.type.toUpperCase(), hostility: node.hostility })}</div>
    </div>
    <div class="section-card">
      <div class="small-note">
        ${t('inspector.world.note')}
      </div>
      ${
        node.id === 'world_nearby_woods'
          ? `<button data-action="dispatch-forage" class="btn-teal">${t('inspector.world.forageWoodsBtn')}</button>`
          : ''
      }
    </div>
  `;
}
