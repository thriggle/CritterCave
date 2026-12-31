import { COMPONENT_CATALOG, ENHANCEMENT_CATALOG } from '../data/components';
import { TICKS_PER_DAY, CLAYWORKS_INSCRIBE_COST, MAX_TRAPS_PER_TUNNEL } from '../data/constants';
import { INTRO_LOOT_CATALOG } from '../data/introMap';
import { getItemCategory, getItemDef, ItemDefinition } from '../data/items';
import { FACT_CATALOG, NOTION_CATALOG, TABLET_CATALOG } from '../data/progression';
import { DigInteractionTool } from '../render/caveRenderer';
import { getRemainingSexShiftTicks } from '../sim/breeding';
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
    parts.push(`${def.handsRequired ?? 1}H`);
  } else if (def.equipSlot) {
    parts.push(def.equipSlot);
  }
  const m = def.statModifiers;
  if (m?.carryBulk) parts.push(`${m.carryBulk > 0 ? '+' : ''}${m.carryBulk} Bulk`);
  if (m?.stealth) parts.push(`${m.stealth > 0 ? '+' : ''}${m.stealth} Stealth`);
  if (m?.bravery) parts.push(`${m.bravery > 0 ? '+' : ''}${m.bravery} Bravery`);
  if (m?.armor) parts.push(`+${m.armor} Armor`);
  if (m?.domainBonuses) {
    for (const [dom, val] of Object.entries(m.domainBonuses)) {
      if (val) parts.push(`+${val} ${dom}`);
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
          <strong>🔨 Crafting ${activeDef?.name ?? slot.craftingItemId} (×${slot.craftQueueCount})</strong>
          <span class="badge badge-pos">${pct}%</span>
        </div>
        <div class="small-note" style="font-size:11px;">Inputs: ${inputParts.join(' • ') || 'Ready'}</div>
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
          Cancel Craft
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
              ${unlocked ? `Cost: ${costHtml || 'Free'}` : `🔒 Requires ${reqFactName}`}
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
            Craft
          </button>
        </div>
      `;
    })
    .join('');

  return `
    <div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.08);">
      <div class="section-heading">Equipment Crafting Bench</div>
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
      ? 'Tap cave to place chamber'
      : 'Tap target chamber';

  const sizeToggleHtml =
    digTool.mode === 'freeform_dig' && canLarge
      ? `
        <div class="dig-banner-sizes">
          <button
            data-action="set-dig-size"
            data-dig-size="small"
            class="${digTool.digSize === 'small' ? 'btn-active' : ''}"
          >Small</button>
          <button
            data-action="set-dig-size"
            data-dig-size="large"
            class="${digTool.digSize === 'large' ? 'btn-active' : ''}"
          >Large</button>
        </div>
      `
      : '';

  const errHtml = lastActionError
    ? `<div class="dig-banner-error">${lastActionError}</div>`
    : '';

  return `
    <div class="dig-banner-main">
      <span class="dig-banner-text">${digTool.mode === 'freeform_dig' ? '⛏' : '🔗'} ${instruction}</span>
      ${sizeToggleHtml}
      <button data-action="cancel-dig-tool" class="btn-danger dig-banner-cancel">Cancel</button>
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
        aria-label="${isExpanded ? 'Collapse inspector sheet' : 'Expand inspector sheet'}"
      >
        <span class="sheet-grip" aria-hidden="true"></span>
        <span class="sheet-handle-label">${isExpanded ? '▾ Less' : '▴ More'}</span>
      </button>
      <button
        type="button"
        class="sheet-close-btn"
        data-action="close-inspector"
        aria-label="Close inspector"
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
        ${lastActionError}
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
          <div class="section-heading">Chamber Size</div>
          <div class="control-row">
            <button
              data-action="set-dig-size"
              data-dig-size="small"
              class="${digTool.digSize === 'small' ? 'btn-active' : ''}"
            >
              Small (1 Slot)
            </button>
            <button
              data-action="set-dig-size"
              data-dig-size="large"
              class="${digTool.digSize === 'large' ? 'btn-active' : ''}"
            >
              Large (3 Slots)
            </button>
          </div>
        `
        : '';

    return (
      errBanner +
      `
      <div class="inspector-header">
        <h3 class="inspector-title">${
          digTool.mode === 'freeform_dig' ? '⛏ Plan New Chamber' : '🔗 Carve Cross-Tunnel'
        }</h3>
        <div class="inspector-sub">Branching from ${origin?.name ?? 'chamber'}</div>
      </div>
      <div class="section-card">
        ${sizeToggleHtml}
        <div class="small-note">
          ${
            digTool.mode === 'freeform_dig'
              ? 'Click anywhere inside the dashed green tunnel ring on the mountain cutaway (or click a glowing geological pocket) to stake out a new chamber.'
              : 'Click another highlighted chamber within range to connect a direct cross-tunnel.'
          }
        </div>
        <button data-action="cancel-dig-tool" class="btn-danger">Cancel Dig Mode (Right-Click)</button>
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

  let lootHtml = `<div class="small-note">No unclaimed salvage at this spot.</div>`;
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
        Grab (${def.actionCost} Turn${def.actionCost > 1 ? 's' : ''}, ${def.slotCost} Slot${def.slotCost !== 1 ? 's' : ''})
      </button>
      ${
        isMoving
          ? `<div class="small-note" style="color:#ffd89c;">Arriving at ${node.name}...</div>`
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
          ${target.isExit ? '⛰ ' : '→ '}${target.name} ${burned ? '(Blocked)' : '(1 Turn)'}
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
            🔥 <strong>Warning:</strong> ${
              intro.turn % 2 === 0
                ? 'Flames engulf this spot at the end of your next action!'
                : 'Embers are surging here — flames will engulf this spot in 2 turns!'
            }
           </div>`
        : ''
    }
    <div class="section-card">
      <div class="section-heading">Salvage Here</div>
      ${lootHtml}
    </div>
    <div class="section-card">
      <div class="section-heading">Connected Paths (Click Node or Button)</div>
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
        🥚 Colony Breeding: ${cave.breedingEnabled ? 'ENABLED' : 'PAUSED'}
       </button>`
    : '';

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">Colony Inspector</h3>
      <div class="inspector-sub">Click any chamber, critter, pocket, or the cave mouth</div>
    </div>
    <div class="section-card">
      <div class="section-heading">Quick Survival Actions</div>
      <div class="small-note">
        Idle adult critters (${idleAdults.length}) automatically sweep floor clutter into Caches, haul floor eggs into Egg Nests, supply build sites, refuel lit Fire Pits, and rest in Sleeping Dens when injured.
      </div>
      <button data-action="dispatch-forage" class="btn-teal">
        🌿 Send Critter Foraging (Woods)
      </button>
      <button data-action="select-starter-chamber">
        🏠 Inspect Sanctuary Hollow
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
  const heading = chamber.excavated ? 'Cavern Structure' : 'Planned Excavation';
  const defaultBtnLabel = chamber.excavated ? 'Collapse Cavern' : 'Cancel Excavation';

  if (
    pendingCollapseChamberId === chamber.id &&
    status.canCollapse &&
    status.needsLooseItemConfirm
  ) {
    return `
      <div class="section-card" style="border-color:rgba(242,141,73,0.75);background:rgba(235,94,85,0.12);">
        <div class="section-heading" style="color:#ffd0b0;">⚠ Are you sure?</div>
        <div class="small-note" style="color:#ffe6d1;">
          <strong>${chamber.name}</strong> still contains loose items: <strong>${status.looseItemsSummary}</strong>.
          Collapsing now will permanently bury and destroy them. Wait for haulers to clear them, or override to collapse anyway.
        </div>
        <div class="control-row">
          <button data-action="confirm-collapse-chamber" data-chamber-id="${chamber.id}" class="btn-danger">
            Yes, Collapse &amp; Lose Items
          </button>
          <button data-action="cancel-collapse-chamber">Cancel</button>
        </div>
      </div>
    `;
  }

  if (!status.canCollapse) {
    return `
      <div class="section-card">
        <div class="section-heading">${heading}</div>
        <div class="small-note">${status.blocker ?? 'Cannot collapse right now.'}</div>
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
          Loose items remain here: <strong>${status.looseItemsSummary}</strong>. Remove them before collapsing, or click below to override.
        </div>
        <button data-action="collapse-chamber" data-chamber-id="${chamber.id}" class="btn-danger" style="align-self:flex-start;">
          ${defaultBtnLabel}...
        </button>
      </div>
    `;
  }

  return `
    <div class="section-card">
      <div class="section-heading">${heading}</div>
      <div class="small-note">
        ${
          chamber.excavated
            ? 'Clear of components and loose items. Collapse to seal this cavern and free rock space.'
            : 'Cancel this planned dig and remove its connecting tunnel.'
        }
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
        <h3 class="inspector-title">${chamber.name} (Excavating)</h3>
        <div class="inspector-sub">${chamber.size.toUpperCase()} • Vein: ${chamber.env.elementalTag}</div>
      </div>
      <div class="section-card">
        <div class="section-heading">Excavation Progress (${Math.floor(chamber.digProgress)}%)</div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${Math.floor(chamber.digProgress)}%"></div>
        </div>
        <div class="small-note">Assigned Diggers: <strong>${diggers.length}</strong> (${diggers.map((d) => d.name).join(', ') || 'None'})</div>
        <div class="control-row">
          <button data-action="assign-chamber-worker" data-chamber-id="${chamber.id}" class="btn-primary">+ Assign Digger</button>
          <button data-action="unassign-chamber-worker" data-chamber-id="${chamber.id}" ${diggers.length === 0 ? 'disabled' : ''}>- Remove</button>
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
            <div class="section-heading">Expanding to Large (${Math.floor(chamber.expandProgress)}%)</div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${Math.floor(chamber.expandProgress)}%"></div>
            </div>
            <div class="small-note">Assigned Diggers: <strong>${expandDiggers.length}</strong> (${expandDiggers.map((d) => d.name).join(', ') || 'None'})</div>
            <div class="control-row">
              <button data-action="assign-chamber-worker" data-chamber-id="${chamber.id}" class="btn-primary">+ Assign Digger</button>
              <button data-action="unassign-chamber-worker" data-chamber-id="${chamber.id}" ${expandDiggers.length === 0 ? 'disabled' : ''}>- Remove</button>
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
            ? `<div class="small-note" style="color:#ffb3ae;">⚠ Waiting for materials: <strong>${missingParts.join(', ')}</strong></div>`
            : '';
        return `
          <div class="section-card">
            <div class="section-heading">Slot ${slot.index + 1} • Building ${def.name}</div>
            <div class="small-note">
              Hauled Inputs: ${costParts.join(' • ') || 'None'}
            </div>
            ${missingWarnHtml}
            <div class="progress-track">
              <div class="progress-fill" style="width:${Math.floor(slot.buildProgress)}%"></div>
            </div>
            <div class="small-note">Builders: ${slotWorkers.map((w) => w.name).join(', ') || 'Idle haulers / none'}</div>
            <div class="control-row">
              <button data-action="assign-slot-worker" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-primary">+ Builder</button>
              <button data-action="unassign-slot-worker" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" ${slotWorkers.length === 0 ? 'disabled' : ''}>- Builder</button>
              <button data-action="dismantle-slot" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-danger">Cancel</button>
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
              Bulk Used: <strong>${Math.floor(usedBulk)} / ${def.storageCapacity}</strong><br/>
              Contents: ${formatInventorySummary(slot.stored, 5)}
            </div>
            ${filterBtns}
          `;
        }

        if (slot.component === 'grub_farm') {
          extraHtml += `
            <div class="small-note">Harvest Cycle: ${Math.floor(slot.workProgress)}% (+3 Grubs/batch)</div>
            <div class="progress-track">
              <div class="progress-fill" style="background:#88d97b;width:${Math.floor(slot.workProgress)}%"></div>
            </div>
          `;
        }

        if (slot.component === 'fire_pit') {
          extraHtml += `
            <div class="small-note">
              Status: <strong>${slot.lit ? (slot.fuelBuffer > 0 ? 'Burning Warmly' : 'Out of Wood Fuel') : 'Doused'}</strong>
              • Fuel: ${Math.floor(slot.fuelBuffer)}%
            </div>
            <button data-action="toggle-fire-pit" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-teal">
              ${slot.lit ? '💧 Douse Fire' : '🔥 Light Fire'}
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
              <div class="small-note">Pondering: <strong>${ideaDef?.name ?? lead.defId}</strong> (${pct}%)</div>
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
                <div class="small-note">Tablet: <strong>${tDef?.name ?? tid}</strong> (${pct}%)</div>
                <div class="progress-track">
                  <div class="progress-fill" style="background:#72dec2;width:${pct}%"></div>
                </div>
              `;
            } else {
              extraHtml += `<div class="small-note">Boosts colony Sleeping Den healing, mentors Apprentices, & tends wounds when idle.</div>`;
            }
          }

          if (slotApprentice) {
            const appPct = Math.min(100, Math.floor(slotApprentice.apprenticeshipProgress));
            extraHtml += `
              <div class="small-note" style="color:#ffe29a;">
                ${livingShamans.length === 0 ? '🔥 Self-Awakening' : '📖 Apprentice'}: <strong>${slotApprentice.name}</strong> (${appPct}%)
                ${appPct >= 100 ? ' — Equip Totem Headdress or Bone Staff to anoint!' : ''}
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
                ${livingShamans.length === 0 ? '🔥 Assign Worker to Self-Awaken' : '✨ Assign Gifted Apprentice (+20% Ponder)'}
              </button>
            `;
          }

          extraHtml += `
            <button data-action="toggle-modal" data-modal="mind" class="btn-teal" style="align-self:flex-start;">
              🧠 Open Shaman's Mind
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
                  <strong>📜 Inscribing: ${factName}</strong>
                  <span class="badge badge-pos">${pct}%</span>
                </div>
                <div class="progress-track"><div class="progress-fill" style="background:#72dec2;width:${pct}%"></div></div>
                <button data-action="cancel-clay-inscribe" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" style="align-self:flex-start;padding:2px 7px;font-size:10.5px;">Cancel</button>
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
                <div class="small-note"><strong>Inscribe Cuneiform Tablet</strong> (${costStr}) — heirloom Fact record (${inscribed.length} stored):</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">
                  ${optionsHtml || '<span class="small-note">All known Facts are already inscribed!</span>'}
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
              Nestled Eggs: <strong>${slotNestedCount} / ${def.eggCapacity}</strong>
              (staffing a caregiver speeds incubation +35%)
            </div>
            <div class="control-row">
              <button
                data-action="toggle-nest-autogather"
                data-chamber-id="${chamber.id}"
                data-slot-index="${slot.index}"
                class="${autoOn ? 'btn-active' : ''}"
                style="font-size:11px;padding:3px 7px;"
              >
                ${autoOn ? '✓ Auto-Gather Floor Eggs' : 'Auto-Gather: OFF'}
              </button>
            </div>
          `;
        }

        const staffRoleHint = slot.component === 'shaman_workshop' ? ' (Shaman only)' : '';
        const workerControls =
          def.maxWorkers > 0
            ? `
            <div class="small-note">
              Staff (${slotWorkers.length}/${def.maxWorkers})${staffRoleHint}: ${slotWorkers.map((w) => w.name).join(', ') || 'Unstaffed'}
            </div>
            <div class="control-row">
              <button
                data-action="assign-slot-worker"
                data-chamber-id="${chamber.id}"
                data-slot-index="${slot.index}"
                class="btn-primary"
                ${slotWorkers.length >= def.maxWorkers ? 'disabled' : ''}
              >+ Worker</button>
              <button
                data-action="unassign-slot-worker"
                data-chamber-id="${chamber.id}"
                data-slot-index="${slot.index}"
                ${slotWorkers.length === 0 ? 'disabled' : ''}
              >- Worker</button>
            </div>
          `
            : `<div class="small-note">Passive room (no staffed worker needed).</div>`;

        return `
          <div class="section-card">
            <div class="section-heading">Slot ${slot.index + 1} • ${def.name}</div>
            <div class="small-note">${def.description}</div>
            ${extraHtml}
            ${workerControls}
            <button data-action="dismantle-slot" data-chamber-id="${chamber.id}" data-slot-index="${slot.index}" class="btn-danger" style="align-self:flex-start;margin-top:2px;">
              Dismantle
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
                .map((entry) => `${entry.reserved} ${entry.name} reserved`)
            : [];
        const reservedHint =
          reservedShortfalls.length > 0 ? ` (${reservedShortfalls.join(', ')})` : '';

        const reqFactName = def.requiredFact
          ? FACT_CATALOG[def.requiredFact]?.name ?? def.requiredFact
          : '';
        const lockHint =
          compId === 'grub_farm'
            ? 'Forage wild grubs & ponder in Workshop'
            : compId === 'fire_pit'
              ? 'Forage dry wood & ponder in Workshop'
              : compId === 'treasure_horde'
                ? 'Acquire shiny trinkets & ponder in Workshop'
                : compId === 'egg_nest'
                  ? `Ponder ${reqFactName || 'Egg Nests'} in Workshop`
                  : compId === 'armory'
                    ? `Ponder ${reqFactName || 'Guard Armories'} in Workshop`
                    : `Requires ${reqFactName}`;

        return `
          <div class="build-option">
            <div class="build-option-info">
              <span class="build-option-name">${def.name}</span>
              <span class="build-option-cost">
                ${unlocked ? `Cost: ${costHtml || 'Free'}${reservedHint}` : `🔒 Locked (${lockHint})`}
              </span>
            </div>
            <button
              data-action="build-component"
              data-chamber-id="${chamber.id}"
              data-slot-index="${slot.index}"
              data-component="${compId}"
              ${!unlocked || !canAfford ? 'disabled' : ''}
            >
              Build
            </button>
          </div>
        `;
      }).join('');

      return `
        <div class="section-card">
          <div class="section-heading">Slot ${slot.index + 1} • Empty Cavern Floor</div>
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
      ? `<div class="small-note">No eggs resting in this chamber.</div>`
      : eggsHere
          .map((egg, idx) => {
            const pct = Math.max(0, Math.min(100, Math.floor(egg.progress)));
            const isNested = egg.nestedSlotIndex !== null;
            const elemParts = Object.entries(egg.exposure.elemental)
              .filter(([, v]) => v > 0)
              .map(([k, v]) => `${k}:${Math.floor(v)}t`)
              .join(' ');
            const matParts = Object.entries(egg.exposure.materials)
              .filter(([, v]) => (v ?? 0) > 0)
              .map(([k, v]) => `${k}:${Math.floor(v ?? 0)}t`)
              .join(' ');
            const viabilityText = isNested
              ? `Nestled (Slot ${egg.nestedSlotIndex! + 1})`
              : egg.starterProtected
                ? 'Floor • Starter Protected'
                : `Floor • ${((egg.viableTicksRemaining ?? 0) / TICKS_PER_DAY).toFixed(1)}d before cooling`;
            const imprintText = knowsShellHeraldry
              ? egg.lineageImprint
                ? `Mottling: ${egg.lineageImprint.archetype.toUpperCase()} imprint`
                : 'Mottling: Clean Slate'
              : 'Shell: Unread';
            const parentsText = egg.parentNames
              ? ` • Parents: ${egg.parentNames[0]} × ${egg.parentNames[1]}`
              : '';
            return `
              <div style="padding:6px 8px;border-radius:7px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.07);display:flex;flex-direction:column;gap:4px;">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;">
                  <strong>🥚 Egg #${idx + 1} (${egg.id})</strong>
                  <span class="badge ${isNested ? 'badge-pos' : ''}">
                    ${isNested ? `${pct}%` : viabilityText}
                  </span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style="background:${isNested ? '#f5c76b' : '#7ec8e3'};width:${pct}%"></div>
                </div>
                <div class="small-note" style="font-size:11px;">
                  ${imprintText}${parentsText}
                </div>
                <div class="small-note" style="font-size:11px;">
                  Heat <strong>${Math.floor(egg.exposure.heatTicks)}t</strong> •
                  Light <strong>${Math.floor(egg.exposure.lightTicks)}t</strong> •
                  Mat <strong>${matParts || '0t'}</strong> •
                  Elem <strong>${elemParts || '0t'}</strong>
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
        🥚 Queue Egg Haul Here (${unNestedCaveEggs.length} floor egg${unNestedCaveEggs.length === 1 ? '' : 's'} • ${nestedHereCount}/${eggNestCap} nestled)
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
        ${chamber.size === 'large' ? 'Large Cavern (3 Slots)' : 'Small Chamber (1 Slot)'} • Vein: ${chamber.env.elementalTag.toUpperCase()}
      </div>
    </div>

    <div class="section-card">
      <div class="section-heading">Environment & Tunneling</div>
      <div class="small-note">
        Heat ${chamber.env.heat} • Light ${chamber.env.light} • Smoke ${chamber.env.smoke}
      </div>
      <div class="small-note">
        Material Influence: <strong>${matInfParts.join(', ') || 'None'}</strong>
      </div>
      <div class="control-row">
        <button data-action="start-freeform-dig" data-chamber-id="${chamber.id}" class="btn-teal">
          ⛏ Dig New Chamber
        </button>
        <button data-action="start-cross-tunnel" data-chamber-id="${chamber.id}">
          🔗 Cross-Tunnel
        </button>
      </div>
      ${
        chamber.size === 'small' && !chamber.expandingToLarge
          ? `<button
              data-action="expand-large"
              data-chamber-id="${chamber.id}"
              ${!canLarge ? 'disabled' : ''}
              title="${canLarge ? 'Expand to 3 slots' : "Locked: Ponder Vaulted Pillars in Shaman's Workshop"}"
             >
              ${canLarge ? '⬆ Expand to Large (3 Slots)' : '🔒 Large Cavern (Undiscovered)'}
             </button>`
          : ''
      }
    </div>

    ${collapseCardHtml}
    ${expandCardHtml}
    ${slotsHtml}

    <div class="section-card">
      <div class="section-heading">Floor Clutter & Clutch (${eggsHere.length} Egg${eggsHere.length === 1 ? '' : 's'})</div>
      <div class="small-note">
        Loose Floor Pile: <strong>${looseTotal} items</strong>
        ${
          looseTotal > 0
            ? `(Food ${sumFoodCount(chamber.floorPile)}, Mat ${sumMaterialCount(chamber.floorPile)}, Trs ${sumTreasureCount(chamber.floorPile)})`
            : '(Clean)'
        }
      </div>
      ${eggsListHtml}
      ${moveEggBtnHtml}
    </div>
  `;
}

function renderCritterInspector(state: GameState, cave: Cave, critter: Critter): string {
  const cargoText = critter.carryingEggId
    ? `Floor Egg (${critter.carryingEggId})`
    : hasAnyItems(critter.cargo)
      ? formatInventorySummary(critter.cargo)
      : 'Empty hands';
  const rationsText =
    critter.carriedRations.length > 0
      ? critter.carriedRations.map((id) => getItemDef(id)?.name ?? id).join(', ')
      : 'Empty pouch';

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
      ? `<span class="badge" style="color:#9ad0ff;">♂ Male</span>`
      : `<span class="badge" style="color:#ffb6d9;">♀ Female</span>`;
  const giftedBadge =
    critter.role === 'worker' && giftedCheck.gifted
      ? `<span class="badge badge-pos" title="Qualifies for Shaman Apprenticeship">✨ Gifted Mind</span>`
      : critter.isFoundingShaman
        ? `<span class="badge badge-pos">👑 Founder</span>`
        : '';

  const remShiftTicks = getRemainingSexShiftTicks(critter);
  const cycleText =
    critter.role === 'hatchling' || critter.archetype === 'dragon_hatchling'
      ? 'Juvenile / Non-cycling'
      : knowsShellHeraldry && remShiftTicks !== null
        ? critter.sex === 'female' && critter.fertilized
          ? `Paused while gravid (${(remShiftTicks / TICKS_PER_DAY).toFixed(1)}d remaining)`
          : `~${(remShiftTicks / TICKS_PER_DAY).toFixed(1)}d until shift (${Math.floor(critter.sexCycleProgress)}%)`
        : 'Seasonal cycle (discover Shell Mottling to read)';

  const gestationHtml =
    critter.sex === 'female' && critter.fertilized
      ? `
        <div class="small-note" style="color:#ffe29a;">
          🥚 <strong>Carrying Fertilized Egg</strong> (${Math.floor(critter.gestationProgress)}% • Donor: ${critter.donorSnapshot?.donorName ?? 'Unknown'})
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="background:#ffe29a;width:${Math.floor(critter.gestationProgress)}%"></div>
        </div>
      `
      : critter.postLayCooldownTicks > 0
        ? `<div class="small-note">Post-lay recovery: ${(critter.postLayCooldownTicks / TICKS_PER_DAY).toFixed(1)}d remaining</div>`
        : '';

  const breedingToggleTitle =
    critter.role === 'hatchling'
      ? critter.allowBreeding
        ? 'Juveniles cannot breed yet — click to pause courtship upon maturing'
        : 'Juveniles cannot breed yet — courtship will remain paused upon maturing'
      : critter.allowBreeding
        ? 'Courtship allowed — click to pause'
        : 'Courtship paused — click to allow';
  const breedingToggleHtml = knowsBroodDiscipline
    ? `
        <button
          data-action="toggle-critter-breeding"
          data-critter-id="${critter.id}"
          class="${critter.allowBreeding ? 'btn-active' : ''}"
          style="align-self:flex-start;font-size:11px;padding:3px 8px;margin-top:2px;"
          title="${breedingToggleTitle}"
        >
          ${critter.allowBreeding ? '✓ Courtship Allowed' : '✗ Courtship Paused'}
        </button>
      `
    : '';

  const apprenticeHtml =
    critter.role === 'worker' && (critter.apprenticeshipProgress > 0 || giftedCheck.gifted)
      ? `
        <div class="small-note" style="color:#d6b8ff;margin-top:2px;">
          📖 <strong>Shaman Training:</strong> ${Math.floor(critter.apprenticeshipProgress)}%
          ${
            critter.apprenticeshipProgress >= 100
              ? ' — Equip Totem Headdress or Bone Staff to graduate!'
              : '(Staff alongside Mentor in Shaman\'s Workshop)'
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
    { key: 'head', label: 'Head' },
    { key: 'body', label: 'Body' },
    { key: 'mainHand', label: 'Main Hand' },
    { key: 'offHand', label: 'Off Hand' }
  ];

  const equipRows = equipSlots
    .map(({ key, label }) => {
      const equippedId = critter.equipment[key];
      const def = equippedId ? getItemDef(equippedId) : undefined;
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;gap:6px;">
          <span><strong>${label}:</strong> ${def ? def.name : '—'}</span>
          ${
            equippedId
              ? `<button data-action="unequip-critter-slot" data-critter-id="${critter.id}" data-equip-slot="${key}" style="padding:2px 6px;font-size:10.5px;">Unequip</button>`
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
      return `<button data-action="equip-critter-item" data-critter-id="${critter.id}" data-item-id="${itemId}" style="padding:3px 7px;font-size:11px;">+ Equip ${def?.name ?? itemId} (${amt})</button>`;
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
              <div class="section-heading">Juvenile Maturation (${Math.floor(critter.growthProgress)}%)</div>
              <div class="progress-track">
                <div class="progress-fill" style="background:#ffe29a;width:${Math.floor(critter.growthProgress)}%"></div>
              </div>
              <div class="small-note">Diet History: <strong>${dietStr || 'None yet'}</strong></div>
            </div>
          `;
        })()
      : '';

  const buffsHtml =
    critter.activeBuffs.length > 0
      ? `<div class="small-note" style="color:#a8f09c;">Active Buffs: ${critter.activeBuffs
          .map((b) => `${b.name} (${Math.ceil(b.remainingTicks / 10)}s)`)
          .join(', ')}</div>`
      : '';

  return `
    <div class="inspector-header">
      <h3 class="inspector-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:${critter.scaleColor};border:1px solid #fff;"></span>
        ${critter.name}
        ${sexBadge}
        ${giftedBadge}
      </h3>
      <div class="inspector-sub">
        ${critter.role.toUpperCase()} • ${critter.archetype} • Size ${critter.size.toFixed(2)}${
          critter.parentNames ? ` • Parents: ${critter.parentNames[0]} × ${critter.parentNames[1]}` : ''
        }
      </div>
    </div>

    ${hatchlingCard}

    <div class="section-card">
      <div class="section-heading">Biology, Lineage & Ascension</div>
      <div class="small-note"><strong>Scale-Cycle:</strong> ${cycleText}</div>
      ${gestationHtml}
      ${apprenticeHtml}
      ${fullMantle ? `<div class="small-note" style="color:#a8f09c;">🪶 <strong>Voice of the Tribe Set Bonus:</strong> +1 Rationality & +25% Mentoring</div>` : ''}
      ${breedingToggleHtml}
    </div>

    <div class="section-card">
      <div class="section-heading">Vital Needs</div>
      <div class="small-note">Hunger: ${Math.floor(critter.needs.hunger)} / 100</div>
      <div class="progress-track">
        <div class="progress-fill" style="background:${critter.needs.hunger < 25 ? '#eb5e55' : '#88d97b'};width:${Math.floor(critter.needs.hunger)}%"></div>
      </div>
      <div class="small-note">Energy: ${Math.floor(critter.needs.energy)} / 100</div>
      <div class="progress-track">
        <div class="progress-fill" style="background:#72dec2;width:${Math.floor(critter.needs.energy)}%"></div>
      </div>
      <div class="small-note">Health: ${Math.floor(critter.needs.health)} / 100</div>
      <div class="progress-track">
        <div class="progress-fill" style="background:#f0be63;width:${Math.floor(critter.needs.health)}%"></div>
      </div>
      ${buffsHtml}
    </div>

    <div class="section-card">
      <div class="section-heading">Current Logistics & Job Mode</div>
      <div class="small-note">
        <strong>Mode:</strong> ${
          critter.role === 'hatchling'
            ? 'Juvenile'
            : critter.assignment.pinned
              ? '📌 Pinned Assignment'
              : '⚙ Auto (Polling Job Board)'
        } • <strong>Activity:</strong> ${critter.activity.replace('_', ' ')}
      </div>
      <div class="small-note"><strong>Stealth:</strong> ${stealth} • <strong>Carry Bulk:</strong> ${carryBulk} • <strong>Armor:</strong> ${armor}</div>
      <div class="small-note"><strong>Ration Pouch (${critter.carriedRations.length}/2):</strong> ${rationsText}</div>
      <div class="small-note"><strong>Carrying:</strong> ${cargoText}</div>
      <div class="control-row">
        <button data-action="set-critter-idle" data-critter-id="${critter.id}" ${critter.assignment.mode === 'mission' || critter.role === 'hatchling' ? 'disabled' : ''}>
          ⚙ Set Auto (Job Board)
        </button>
        <button data-action="dispatch-forage" data-critter-id="${critter.id}" class="btn-teal" ${critter.assignment.mode === 'mission' || critter.role === 'hatchling' ? 'disabled' : ''}>
          🌿 Send Foraging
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
                <div class="section-heading" style="margin-top:4px;">Allowed Job Duties</div>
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
            <div class="section-heading">Equipment (2 Hands, Head, Body)</div>
            <div style="display:flex;flex-direction:column;gap:4px;">${equipRows}</div>
            ${
              availableGear
                ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;">${availableGear}</div>`
                : `<div class="small-note" style="margin-top:4px;">No unequipped gear in cave storage.</div>`
            }
          </div>
        `
        : ''
    }

    <div class="section-card">
      <div class="section-heading">Traits & 12-Domain Expertise (3×4)</div>
      <div class="small-note">
        Imagination ${critter.traits.imagination} • Awareness ${critter.traits.awareness} • Reflection ${critter.traits.selfReflection} • Rationality ${effRationality} • Bravery ${effBravery}
      </div>
      ${domainGroupsHtml}
      <div class="small-note" style="margin-top:4px;">
        <strong>Memories:</strong> ${critter.witnessedEvents.length} recent • <strong>Notions Sparked:</strong> ${critter.notionsSparked ?? 0}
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
        `<button data-action="set-autoforage-threshold" data-threshold-days="${val}" class="${Math.abs(curThresh - val) < 0.05 ? 'btn-active' : ''}" style="padding:2px 6px;font-size:10.5px;">${val === 0 ? 'Off' : `< ${val}d`}</button>`
    )
    .join('');
  const filterChips = ALL_FORAGE_CATEGORIES.map((cat) => {
    const on = cave?.forageFilter.includes(cat) ?? true;
    return `<button data-action="toggle-forage-category" data-forage-cat="${cat}" class="${on ? 'btn-active' : ''}" style="padding:2px 6px;font-size:11px;">${on ? '✓ ' : ''}${cat}</button>`;
  }).join('');

  const active = Object.values(state.missions).filter((m) => !m.resolved);
  const listHtml =
    active.length === 0
      ? `<div class="small-note">No critters currently outside the cave mouth.</div>`
      : active
          .map((m) => {
            const names = m.critterIds.map((id) => state.critters[id]?.name ?? 'Critter').join(', ');
            const pct = Math.min(
              100,
              Math.floor((m.elapsedTicks / Math.max(1, m.durationTicks)) * 100)
            );
            return `
              <div class="small-note"><strong>${names}</strong> foraging (${pct}% • ${m.encountersResolved} encounters)</div>
              <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            `;
          })
          .join('');

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">Hillside Cave Mouth</h3>
      <div class="inspector-sub">Gateway to Bramblewood Fringe</div>
    </div>
    <div class="section-card">
      <div class="section-heading">Targeted Surface Foraging</div>
      <div class="small-note">
        Select categories to seek. Observant critters skip irrelevant encounters; sending your Shaman lets you decide each encounter!
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;">${filterChips}</div>
      <div class="control-row" style="margin-top:4px;">
        <button data-action="dispatch-forage" class="btn-primary">
          🌿 Dispatch Forager
        </button>
        <button data-action="toggle-shaman-autopilot" class="${cave?.shamanForageAutoPilot ? 'btn-active' : ''}">
          ${cave?.shamanForageAutoPilot ? '🤖 Auto-Pilot' : '🧭 Interactive'}
        </button>
      </div>
    </div>
    <div class="section-card">
      <div class="section-heading">Auto-Forage Food Threshold</div>
      <div class="small-note">
        Food Reserve: <strong>${reserve.remainingDays >= 25 ? '25+ days' : `${reserve.remainingDays.toFixed(1)}d (${reserve.remainingTicks}t)`}</strong>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;">${threshBtns}</div>
    </div>
    <div class="section-card">
      <div class="section-heading">Active Surface Forays</div>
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
        pocket.visibility === 'revealed' ? pocket.name : 'Mysterious Rock Anomaly'
      }</h3>
      <div class="inspector-sub">
        ${
          pocket.visibility === 'revealed'
            ? `Elemental Vein: ${pocket.elementalTag.toUpperCase()} (${pocket.richness})`
            : 'Sensed dimly through 2 hops of rock—dig closer to reveal its element!'
        }
      </div>
    </div>
    <div class="section-card">
      <div class="small-note">
        Excavating geological pockets yields bonus stone & clay and preserves the pocket's natural elemental and material aura for future Egg Nest incubation.
      </div>
      <button data-action="dig-pocket" data-pocket-id="${pocket.id}" class="btn-primary">
        ⛏ Tunnel & Excavate Pocket
      </button>
    </div>
  `;
}

function renderConnectionInspector(state: GameState, connId: string): string {
  const cave = state.caves[state.activeCaveId];
  const conn = cave?.connections[connId];
  if (!conn) return '';
  const fromName = conn.fromId === 'SURFACE' ? 'Cave Mouth' : cave.chambers[conn.fromId]?.name;
  const toName = conn.toId === 'SURFACE' ? 'Cave Mouth' : cave.chambers[conn.toId]?.name;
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
            <span class="build-option-name">${def.name}${isTrap ? ' <span class="muted">(Trap)</span>' : ''}</span>
            <span class="build-option-cost">${def.description}</span>
            <span class="build-option-cost">
              ${
                installed
                  ? '✓ Installed (Reusable)'
                  : trapCapHit
                    ? `Trap limit reached (${trapCount}/${MAX_TRAPS_PER_TUNNEL})`
                    : unlocked
                      ? `Cost: ${costHtml || 'Free'}`
                      : `🔒 Requires ${reqFactName}`
              }
            </span>
          </div>
          <button
            data-action="install-connection-enhancement"
            data-connection-id="${conn.id}"
            data-enhancement="${enhId}"
            ${installed || trapCapHit || !unlocked || !canAfford ? 'disabled' : ''}
          >
            ${installed ? 'Built' : 'Install'}
          </button>
        </div>
      `;
    })
    .join('');

  const collapseCheck = canCollapseTunnel(cave, conn.id);
  const installedNames = conn.enhancements
    .map((id) => ENHANCEMENT_CATALOG[id]?.name ?? id)
    .join(', ');
  const collapseNote = !collapseCheck.valid
    ? collapseCheck.reason
    : installedNames
      ? `Collapsing seals this tunnel and destroys installed enhancements (${installedNames}).`
      : 'Collapsing permanently removes this tunnel passage.';

  return `
    <div class="inspector-header">
      <h3 class="inspector-title">Carved Tunnel</h3>
      <div class="inspector-sub">${fromName} ↔ ${toName}</div>
    </div>
    <div class="section-card">
      <div class="section-heading">Tunnel Enhancements</div>
      <div class="small-note">
        Installed: <strong>${installedNames || 'Bare rock floor'}</strong>
      </div>
      ${enhancementOptionsHtml}
    </div>
    <div class="section-card">
      <div class="section-heading">Tunnel Structure</div>
      <div class="small-note">${collapseNote}</div>
      <button
        data-action="collapse-tunnel"
        data-connection-id="${conn.id}"
        class="btn-danger"
        style="align-self:flex-start;"
        ${!collapseCheck.valid ? 'disabled' : ''}
      >
        Collapse Tunnel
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
      <div class="inspector-sub">${node.type.toUpperCase()} • Hostility ${node.hostility}</div>
    </div>
    <div class="section-card">
      <div class="small-note">
        Regional scouting missions and secondary outposts expand across World Mode in Phases 3–4.
      </div>
      ${
        node.id === 'world_nearby_woods'
          ? `<button data-action="dispatch-forage" class="btn-teal">🌿 Forage Bramblewood Fringe</button>`
          : ''
      }
    </div>
  `;
}
