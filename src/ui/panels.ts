import { DEFAULT_MAX_NOTIONS, NOTION_TRANSFER_TICKS, TICKS_PER_DAY } from '../data/constants';
import { INCUBATION_RULE_DEFS, IncubationRuleDef } from '../data/incubation';
import { getItemDef } from '../data/items';
import { FACT_CATALOG, NOTION_CATALOG, TABLET_CATALOG } from '../data/progression';
import { getVisualSpec } from '../data/visuals';
import { t } from '../data/strings';
import { escapeHtml } from './escapeHtml';
import {
  buildCaveJobBoard,
  calculateCaveFoodReserve,
  countModifiedJobPriorities,
  DEFAULT_JOB_PRIORITIES,
  ensureCritterJobDuties,
  getCaveJobPriority,
  JOB_PRIORITY_MAX,
  JOB_PRIORITY_META,
  JOB_PRIORITY_MIN,
  JOB_PRIORITY_STEP
} from '../sim/jobs';
import {
  ALL_MISSION_TYPES,
  isMissionTypeUnlocked,
  MISSION_TYPE_META
} from '../sim/missions';
import { canRestoreCancelledIdea } from '../sim/progression';
import {
  getEffectiveDomainSkill,
  getEquippedItemIds,
  isMentallyGifted
} from '../sim/stats';
import {
  ALL_COGNITIVE_DOMAINS,
  ALL_FORAGE_CATEGORIES,
  ALL_JOB_DUTIES,
  ALL_JOB_PRIORITY_KEYS,
  COGNITIVE_DOMAIN_GROUPS,
  CognitiveDomain,
  Critter,
  CritterEquipment,
  GameState,
  JOB_DUTY_META,
  MissionType
} from '../types/state';

export interface MissionBoardSelection {
  type: MissionType;
  targetNodeId: string;
  squadIds: string[];
}

export type ActiveBottomModal = 'none' | 'mind' | 'missions' | 'roster' | 'log';

export function isModalBlockingSimulation(activeModal: ActiveBottomModal): boolean {
  return activeModal !== 'none' && activeModal !== 'mind';
}

export function transitionModalSpeed(
  prevModal: ActiveBottomModal,
  nextModal: ActiveBottomModal,
  currentSpeed: GameState['speed'],
  savedMindSpeed: GameState['speed'] | null
): { speed: GameState['speed']; savedMindSpeed: GameState['speed'] | null } {
  if (prevModal === nextModal) {
    return { speed: currentSpeed, savedMindSpeed };
  }
  if (nextModal === 'mind') {
    return {
      speed: 0,
      savedMindSpeed: savedMindSpeed === null ? currentSpeed : savedMindSpeed
    };
  }
  if (prevModal === 'mind' && savedMindSpeed !== null) {
    return {
      speed: savedMindSpeed,
      savedMindSpeed: null
    };
  }
  return { speed: currentSpeed, savedMindSpeed };
}

export type RosterDomainSortColumn = `domain:${CognitiveDomain}`;

export type RosterSortColumn =
  | 'name'
  | 'role'
  | 'age'
  | 'size'
  | 'mode'
  | 'duties'
  | 'courtship'
  | 'equipment'
  | 'activity'
  | 'hunger'
  | 'energy'
  | 'health'
  | RosterDomainSortColumn;

export type RosterSortDirection = 'asc' | 'desc';

export interface RosterSortState {
  column: RosterSortColumn;
  direction: RosterSortDirection;
}

export interface RosterColumnPrefs {
  visibleDomains: CognitiveDomain[];
  pickerOpen: boolean;
}

export interface RosterRenameState {
  critterId: string | null;
  draft: string;
}

export const DEFAULT_ROSTER_SORT: RosterSortState = {
  column: 'hunger',
  direction: 'asc'
};

export const DEFAULT_ROSTER_COLUMN_PREFS: RosterColumnPrefs = {
  visibleDomains: [],
  pickerOpen: false
};

type BaseRosterSortColumn = Exclude<RosterSortColumn, RosterDomainSortColumn>;

const DEFAULT_ROSTER_SORT_DIRECTION: Record<BaseRosterSortColumn, RosterSortDirection> = {
  name: 'asc',
  role: 'asc',
  age: 'desc',
  size: 'desc',
  mode: 'asc',
  duties: 'desc',
  courtship: 'desc',
  equipment: 'desc',
  activity: 'asc',
  hunger: 'asc',
  energy: 'asc',
  health: 'asc'
};

const EQUIP_SLOT_LABELS: Array<[keyof CritterEquipment, string]> = [
  ['head', 'common.equipHead'],
  ['body', 'common.equipBody'],
  ['mainHand', 'common.equipMainHand'],
  ['offHand', 'common.equipOffHand']
];

function formatDomainLabel(domain: CognitiveDomain): string {
  return domain.charAt(0).toUpperCase() + domain.slice(1);
}

export function isCognitiveDomain(value: string | undefined): value is CognitiveDomain {
  return value !== undefined && ALL_COGNITIVE_DOMAINS.includes(value as CognitiveDomain);
}

export function toggleRosterDomainColumn(
  prefs: RosterColumnPrefs,
  domain: CognitiveDomain
): RosterColumnPrefs {
  const nextSet = new Set(prefs.visibleDomains);
  if (nextSet.has(domain)) nextSet.delete(domain);
  else nextSet.add(domain);
  return {
    ...prefs,
    visibleDomains: ALL_COGNITIVE_DOMAINS.filter((d) => nextSet.has(d))
  };
}

export function isRosterSortColumn(value: string | undefined): value is RosterSortColumn {
  if (!value) return false;
  if (Object.prototype.hasOwnProperty.call(DEFAULT_ROSTER_SORT_DIRECTION, value)) {
    return true;
  }
  if (value.startsWith('domain:')) {
    return isCognitiveDomain(value.slice('domain:'.length));
  }
  return false;
}

export function toggleRosterSort(
  current: RosterSortState,
  column: RosterSortColumn
): RosterSortState {
  if (current.column === column) {
    return {
      column,
      direction: current.direction === 'asc' ? 'desc' : 'asc'
    };
  }
  const defaultDirection: RosterSortDirection = column.startsWith('domain:')
    ? 'desc'
    : DEFAULT_ROSTER_SORT_DIRECTION[column as BaseRosterSortColumn];
  return {
    column,
    direction: defaultDirection
  };
}

function compareCrittersForRoster(
  a: Critter,
  b: Critter,
  sort: RosterSortState
): number {
  const dir = sort.direction === 'asc' ? 1 : -1;
  let cmp = 0;

  switch (sort.column) {
    case 'name':
      cmp = a.name.localeCompare(b.name) * dir;
      break;
    case 'role':
      cmp = (a.role.localeCompare(b.role) || a.archetype.localeCompare(b.archetype)) * dir;
      break;
    case 'age':
      // Larger birthTick = younger; smaller birthTick = older
      cmp = (b.birthTick - a.birthTick) * dir;
      break;
    case 'size':
      cmp = (a.size - b.size) * dir;
      break;
    case 'mode': {
      const aHatch = a.role === 'hatchling';
      const bHatch = b.role === 'hatchling';
      if (aHatch !== bHatch) return aHatch ? 1 : -1;
      if (aHatch && bHatch) {
        cmp = (a.growthProgress - b.growthProgress) * dir;
      } else {
        cmp = (Number(a.assignment.pinned) - Number(b.assignment.pinned)) * dir;
      }
      break;
    }
    case 'duties': {
      const aHatch = a.role === 'hatchling';
      const bHatch = b.role === 'hatchling';
      if (aHatch !== bHatch) return aHatch ? 1 : -1;
      if (!aHatch && !bHatch) {
        const aDuties = ensureCritterJobDuties(a);
        const bDuties = ensureCritterJobDuties(b);
        const aCount = ALL_JOB_DUTIES.filter((d) => aDuties[d] !== false).length;
        const bCount = ALL_JOB_DUTIES.filter((d) => bDuties[d] !== false).length;
        cmp = (aCount - bCount) * dir;
      }
      break;
    }
    case 'courtship': {
      cmp = (Number(a.allowBreeding) - Number(b.allowBreeding)) * dir;
      break;
    }
    case 'equipment': {
      const aNames = getEquippedItemIds(a).map((id) => getItemDef(id)?.name ?? id);
      const bNames = getEquippedItemIds(b).map((id) => getItemDef(id)?.name ?? id);
      cmp =
        (aNames.length - bNames.length) * dir ||
        aNames.join(', ').localeCompare(bNames.join(', ')) * dir;
      break;
    }
    case 'activity':
      cmp = a.activity.replace('_', ' ').localeCompare(b.activity.replace('_', ' ')) * dir;
      break;
    case 'hunger':
      cmp = (a.needs.hunger - b.needs.hunger) * dir;
      break;
    case 'energy':
      cmp = (a.needs.energy - b.needs.energy) * dir;
      break;
    case 'health':
      cmp = (a.needs.health - b.needs.health) * dir;
      break;
    default:
      if (sort.column.startsWith('domain:')) {
        const dom = sort.column.slice('domain:'.length) as CognitiveDomain;
        cmp = (getEffectiveDomainSkill(a, dom) - getEffectiveDomainSkill(b, dom)) * dir;
      }
      break;
  }

  if (cmp !== 0) return cmp;
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function formatIncubationRuleHints(rule: IncubationRuleDef, unlockedFacts: string[]): string[] {
  const hints: string[] = [];
  if (rule.requiredFact && unlockedFacts.includes(rule.requiredFact)) {
    const factName = FACT_CATALOG[rule.requiredFact]?.name ?? rule.requiredFact;
    hints.push(`✓ ${factName}`);
  }
  if (rule.minHeatTicks !== undefined) {
    hints.push(t('panels.rule.heatMin', { val: rule.minHeatTicks }));
  }
  if (rule.maxHeatTicks !== undefined) {
    hints.push(t('panels.rule.heatMax', { val: rule.maxHeatTicks }));
  }
  if (rule.maxLightTicks !== undefined) {
    hints.push(t('panels.rule.lightMax', { val: rule.maxLightTicks }));
  }
  if (rule.minMaterials) {
    for (const [mat, ticks] of Object.entries(rule.minMaterials)) {
      if (ticks !== undefined && ticks > 0) {
        hints.push(t('panels.rule.matMin', { mat, val: ticks }));
      }
    }
  }
  if (rule.minElemental) {
    for (const [elem, ticks] of Object.entries(rule.minElemental)) {
      if (ticks !== undefined && ticks > 0) {
        hints.push(t('panels.rule.elemMin', { elem: elem.toUpperCase(), val: ticks }));
      }
    }
  }
  if (rule.minDietTags) {
    for (const [tag, meals] of Object.entries(rule.minDietTags)) {
      if (meals !== undefined && meals > 0) {
        hints.push(t('panels.rule.dietMin', { tag, val: meals }));
      }
    }
  }
  if (hints.length === 0) {
    hints.push(t('panels.rule.default'));
  }
  return hints;
}

export function renderBottomBarHtml(
  state: GameState,
  activeModal: ActiveBottomModal
): string {
  if (state.phase !== 'playing') return '';

  const latestLog = state.eventLog[0];
  const livingCaveCritters = Object.values(state.critters).filter(
    (c) => c.caveId === state.activeCaveId && c.needs.health > 0
  );
  const notionCount = livingCaveCritters.reduce(
    (sum, c) => sum + (c.notions?.length ?? 0),
    0
  );
  const ideaCount = Object.keys(state.progression.activeIdeas).length;
  const missionCount = Object.values(state.missions).filter((m) => !m.resolved).length;
  const critterCount = Object.values(state.critters).filter((c) => c.needs.health > 0).length;

  return `
    <div class="bottom-tabs">
      <button data-action="toggle-modal" data-modal="mind" class="${activeModal === 'mind' ? 'btn-active' : ''}">
        <span class="tab-label-long">${t('panels.bottom.mindLong', {
          notions: notionCount,
          ideas: ideaCount > 0 ? t('panels.bottom.mindIdeasPart', { ideas: ideaCount }) : '',
          facts: state.progression.facts.length
        })}</span>
        <span class="tab-label-short">${t('panels.bottom.mindShort', { notions: notionCount })}</span>
      </button>
      <button data-action="toggle-modal" data-modal="missions" class="${activeModal === 'missions' ? 'btn-active' : ''}">
        <span class="tab-label-long">${t('panels.bottom.missionsLong', { count: missionCount })}</span>
        <span class="tab-label-short">${t('panels.bottom.missionsShort', { count: missionCount })}</span>
      </button>
      <button data-action="toggle-modal" data-modal="roster" class="${activeModal === 'roster' ? 'btn-active' : ''}">
        <span class="tab-label-long">${t('panels.bottom.rosterLong', { count: critterCount })}</span>
        <span class="tab-label-short">${t('panels.bottom.rosterShort', { count: critterCount })}</span>
      </button>
      <button data-action="toggle-modal" data-modal="log" class="${activeModal === 'log' ? 'btn-active' : ''}">
        <span class="tab-label-long">${t('panels.bottom.logLong')}</span>
        <span class="tab-label-short">${t('panels.bottom.logShort')}</span>
      </button>
    </div>
    <div
      class="log-ticker"
      ${latestLog ? `data-action="open-latest-log" data-log-id="${latestLog.id}" style="cursor:pointer;" title="${t('panels.bottom.logTitle')}"` : ''}
    >
      ${latestLog ? t('panels.bottom.ticker', { day: latestLog.day, text: escapeHtml(latestLog.text) }) : ''}
    </div>
  `;
}

export function renderSystemModalHtml(
  state: GameState,
  activeModal: ActiveBottomModal,
  lastActionError: string | null = null,
  selectedLogId: string | null = null,
  missionBoardSelection?: MissionBoardSelection,
  rosterSort: RosterSortState = DEFAULT_ROSTER_SORT,
  rosterColumns: RosterColumnPrefs = DEFAULT_ROSTER_COLUMN_PREFS,
  rosterRename?: RosterRenameState | null,
  rosterPrioritiesOpen = false
): string {
  if (state.phase !== 'playing' || activeModal === 'none') return '';

  const closeBtn = `<button data-action="toggle-modal" data-modal="none">${t('common.close')}</button>`;
  const errorBanner = lastActionError
    ? `<div class="section-card" style="border-color:rgba(235,94,85,0.65);color:#ffc2be;font-size:12px;margin-bottom:10px;">
        ${escapeHtml(lastActionError)}
       </div>`
    : '';

  if (activeModal === 'mind') {
    const cave = state.caves[state.activeCaveId];
    const hasBuiltWorkshop = Boolean(
      cave &&
        Object.values(cave.chambers).some(
          (ch) =>
            ch.excavated &&
            ch.slots.some((s) => s.component === 'shaman_workshop' && !s.buildingComponent)
        )
    );
    const staffedShaman = Object.values(state.critters).find((c) => {
      if (
        c.caveId !== state.activeCaveId ||
        c.needs.health <= 0 ||
        c.role !== 'shaman' ||
        c.assignment.mode !== 'chamber' ||
        !c.assignment.targetId ||
        c.assignment.slotIndex === null
      ) {
        return false;
      }
      const slot = cave?.chambers[c.assignment.targetId]?.slots[c.assignment.slotIndex];
      return Boolean(slot && slot.component === 'shaman_workshop' && !slot.buildingComponent);
    });

    // Column 1: Per-Shaman Contemplation Slots & Unreported Critter Notions
    const livingShamans = Object.values(state.critters).filter(
      (c) => c.caveId === state.activeCaveId && c.needs.health > 0 && c.role === 'shaman'
    );
    const totalShamanNotions = livingShamans.reduce(
      (sum, s) => sum + (s.notions?.length ?? 0),
      0
    );
    const activeTransfers = cave?.notionTransfers ?? [];

    const renderSourceBadge = (source?: string): string =>
      source === 'reflection'
        ? t('common.sourceReflected')
        : source === 'imagination'
          ? t('common.sourceImagined')
          : t('common.sourceObserved');

    const shamanNotionsHtml =
      livingShamans.length === 0
        ? `<div class="section-card"><div class="small-note">${t('panels.mind.noShaman')}</div></div>`
        : livingShamans
            .map((shaman) => {
              const sNotions = shaman.notions ?? [];
              const maxSlots = shaman.maxNotions ?? DEFAULT_MAX_NOTIONS;
              const cardsHtml =
                sNotions.length === 0
                  ? `<div class="small-note">${t('panels.mind.shamanEmpty')}</div>`
                  : sNotions
                      .map((n) => {
                        const def = NOTION_CATALOG[n.defId];
                        const targetFact =
                          def && !def.isFlawed && def.unlocksFactId
                            ? FACT_CATALOG[def.unlocksFactId]
                            : undefined;
                        const sparker = n.sparkedByCritterId
                          ? state.critters[n.sparkedByCritterId]
                          : undefined;
                        const sourceBadge = renderSourceBadge(n.source);
                        const outcomeText = targetFact
                          ? t('panels.mind.unlocksFact', { fact: `<strong>${targetFact.name}</strong>` })
                          : t('panels.mind.unlocksHunch', { hunch: `<strong>${t('common.untestedHunch')}</strong>` });
                        return `
                          <div class="section-card" style="margin-top:6px;">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                              <span style="font-weight:700;color:#ffe29a;">${def?.name ?? n.defId}</span>
                              <span class="badge">${sourceBadge} • ${t('common.ticksSuffix', { ticks: def?.ponderTicks ?? 300 })}</span>
                            </div>
                            <div class="small-note">${def?.description ?? ''}</div>
                            <div class="small-note" style="color:#c8f0be;">
                              ${outcomeText}${sparker && sparker.id !== shaman.id ? ` • ${escapeHtml(sparker.name)}` : ''}
                            </div>
                            <div class="control-row" style="margin-top:2px;gap:6px;">
                              <button
                                data-action="ponder-notion"
                                data-shaman-id="${shaman.id}"
                                data-notion-id="${n.id}"
                                class="btn-primary"
                              >
                                ${t('panels.mind.ponderBtn')}
                              </button>
                              <button
                                data-action="dismiss-notion"
                                data-shaman-id="${shaman.id}"
                                data-notion-id="${n.id}"
                              >
                                ${t('common.dismiss')}
                              </button>
                            </div>
                          </div>
                        `;
                      })
                      .join('');
              return `
                <div class="section-card" style="border-color:rgba(240,190,99,0.35);">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span style="font-weight:700;color:#ffdca3;">${escapeHtml(shaman.name)}</span>
                    <span class="badge ${sNotions.length >= maxSlots ? 'badge-neg' : 'badge-pos'}">${t('panels.mind.slotsBadge', { count: sNotions.length, max: maxSlots })}</span>
                  </div>
                  ${cardsHtml}
                </div>
              `;
            })
            .join('');

    const unreportedCritters = Object.values(state.critters).filter(
      (c) =>
        c.caveId === state.activeCaveId &&
        c.needs.health > 0 &&
        c.role !== 'shaman' &&
        (c.notions?.length ?? 0) > 0
    );
    const totalUnreportedNotions = unreportedCritters.reduce(
      (sum, c) => sum + (c.notions?.length ?? 0),
      0
    );
    const unreportedHtml =
      unreportedCritters.length === 0
        ? `<div class="section-card"><div class="small-note">${t('panels.mind.noUnreported')}</div></div>`
        : unreportedCritters
            .map((critter) => {
              const maxSlots = critter.maxNotions ?? DEFAULT_MAX_NOTIONS;
              const itemsHtml = (critter.notions ?? [])
                .map((n) => {
                  const def = NOTION_CATALOG[n.defId];
                  const transfer = activeTransfers.find(
                    (t) => t.submitterId === critter.id && t.notionInstanceId === n.id
                  );
                  const targetShaman = transfer ? state.critters[transfer.shamanId] : undefined;
                  const statusBadge = transfer
                    ? `<span class="badge badge-pos" style="font-size:10px;">${t('panels.mind.enRoute', {
                        name: escapeHtml(targetShaman?.name ?? t('common.shaman')),
                        progress: transfer.progressTicks > 0
                          ? t('panels.mind.enRouteProgress', { cur: transfer.progressTicks, total: NOTION_TRANSFER_TICKS })
                          : ''
                      })}</span>`
                    : `<span class="badge" style="font-size:10px;">${renderSourceBadge(n.source)}</span>`;
                  return `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;">
                      <span style="color:#e6dfd3;">• ${def?.name ?? n.defId}</span>
                      ${statusBadge}
                    </div>
                  `;
                })
                .join('');
              return `
                <div class="section-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span style="font-weight:700;color:#cfe0f5;">${escapeHtml(critter.name)}</span>
                    <span class="muted" style="font-size:11px;">${(critter.notions ?? []).length} / ${maxSlots}</span>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:4px;">${itemsHtml}</div>
                </div>
              `;
            })
            .join('');

    // Column 2: Active Ideas & Draconic Tablets
    const workshopWarningHtml = !staffedShaman
      ? `
        <div class="section-card" style="border-color:rgba(242,141,73,0.65);background:rgba(242,141,73,0.1);margin-bottom:8px;">
          <div style="font-weight:700;color:#ffb884;font-size:12px;">
            ⚠ ${
              hasBuiltWorkshop
                ? t('panels.mind.noShamanStaffed')
                : t('panels.mind.noWorkshopBuilt')
            }
          </div>
          <div class="small-note" style="color:#ffdcc0;">
            ${
              hasBuiltWorkshop
                ? t('panels.mind.warnStaffHint')
                : t('panels.mind.warnBuildHint')
            }
          </div>
        </div>
      `
      : `
        <div class="section-card" style="border-color:rgba(136,217,123,0.4);margin-bottom:8px;">
          <div class="small-note" style="color:#a8f09c;">
            ${t('panels.mind.staffedNote', { name: `<strong>${escapeHtml(staffedShaman.name)}</strong>` })}
          </div>
        </div>
      `;

    const activeIdeaEntries = Object.entries(state.progression.activeIdeas);
    const activeIdeasHtml =
      activeIdeaEntries.length === 0
        ? `<div class="section-card"><div class="small-note">${t('panels.mind.noIdeas')}</div></div>`
        : activeIdeaEntries
            .map(([ideaId, idea], idx) => {
              const def = NOTION_CATALOG[idea.defId];
              const targetFact =
                def && !def.isFlawed && def.unlocksFactId
                  ? FACT_CATALOG[def.unlocksFactId]
                  : undefined;
              const req = Math.max(1, idea.requiredProgress || def?.ponderTicks || 100);
              const pct = Math.min(100, Math.floor((idea.progress / req) * 100));
              const hasProgress = idea.progress > 0;
              const canRestore = canRestoreCancelledIdea(state, idea.assignedShamanId);
              const canCancel = !hasProgress && canRestore;
              const cancelTitle = hasProgress
                ? t('panels.mind.ideaCancelStartedTitle')
                : !canRestore
                  ? t('panels.mind.ideaCancelNoSlotTitle')
                  : t('panels.mind.ideaCancelTitle');
              const isFirst = idx === 0;
              const isLast = idx === activeIdeaEntries.length - 1;
              const unlockLabel = targetFact
                ? t('panels.mind.unlocksShort', { fact: `<strong>${targetFact.name}</strong>` })
                : t('panels.mind.testingHunch', { domain: def?.primaryDomain ?? 'arcane' });
              const reorderBtns =
                activeIdeaEntries.length > 1
                  ? `
                    <button
                      data-action="move-idea-up"
                      data-idea-id="${ideaId}"
                      title="${t('panels.mind.ideaMoveUpTitle')}"
                      style="padding:3px 7px;font-size:11px;"
                      ${isFirst ? 'disabled' : ''}
                    >${t('panels.mind.ideaMoveUp')}</button>
                    <button
                      data-action="move-idea-down"
                      data-idea-id="${ideaId}"
                      title="${t('panels.mind.ideaMoveDownTitle')}"
                      style="padding:3px 7px;font-size:11px;"
                      ${isLast ? 'disabled' : ''}
                    >${t('panels.mind.ideaMoveDown')}</button>
                  `
                  : '';
              return `
                <div class="section-card"${isFirst ? ' style="border-color:rgba(240,190,99,0.5);"' : ''}>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span style="font-weight:700;color:#ffe29a;">${def?.name ?? idea.defId}</span>
                    <div style="display:flex;align-items:center;gap:4px;">
                      <span class="badge">${t('panels.mind.ideaQueuePos', { pos: idx + 1 })}</span>
                      <span class="badge ${staffedShaman && isFirst ? 'badge-pos' : 'badge-neg'}">${t('common.percent', { pct })}</span>
                    </div>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill" style="width:${pct}%"></div>
                  </div>
                  <div class="small-note">
                    ${t('panels.mind.ideaProgress', { cur: Math.floor(idea.progress), req, unlock: unlockLabel, id: ideaId })}
                  </div>
                  <div class="control-row" style="margin-top:2px;gap:6px;">
                    ${reorderBtns}
                    <button
                      data-action="cancel-active-idea"
                      data-idea-id="${ideaId}"
                      class="btn-danger"
                      title="${cancelTitle}"
                      style="padding:3px 8px;font-size:11px;"
                      ${canCancel ? '' : 'disabled'}
                    >
                      ${t('common.cancel')}
                    </button>
                  </div>
                </div>
              `;
            })
            .join('');

    const totalTabletCount = Math.max(3, Object.keys(TABLET_CATALOG).length);
    const foundTablets = Object.entries(state.progression.tablets).filter(([, t]) => t.found);
    const activeTabletId =
      (state.progression as { activeTabletId?: string | null }).activeTabletId ?? null;

    const tabletsHtml =
      foundTablets.length === 0
        ? `<div class="section-card"><div class="small-note">${t('panels.mind.noTablets')}</div></div>`
        : foundTablets
            .map(([tabletId, tabState]) => {
              const tabDef = TABLET_CATALOG[tabletId];
              const unlockedFact = tabDef ? FACT_CATALOG[tabDef.unlocksFactId] : undefined;
              const pct = Math.max(0, Math.min(100, Math.floor(tabState.decodedProgress)));
              const isDecoded =
                pct >= 100 ||
                Boolean(tabDef && state.progression.facts.includes(tabDef.unlocksFactId));
              const isDecodingSelected = activeTabletId === tabletId && !isDecoded;

              return `
                <div class="section-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span style="font-weight:700;color:#9ef2e0;">${tabDef?.name ?? tabletId}</span>
                    <span class="badge ${isDecoded ? 'badge-pos' : ''}">
                      ${isDecoded ? t('panels.mind.tabletDecoded') : t('common.percent', { pct })}
                    </span>
                  </div>
                  <div class="small-note">${tabDef?.description ?? t('panels.mind.tabletDefaultDesc')}</div>
                  <div class="progress-track">
                    <div class="progress-fill" style="background:#72dec2;width:${isDecoded ? 100 : pct}%"></div>
                  </div>
                  <div class="small-note">
                    ${t('panels.mind.tabletReveals', {
                      fact: `<strong>${unlockedFact?.name ?? tabDef?.unlocksFactId ?? t('panels.mind.tabletFallbackLore')}</strong>`
                    })}
                  </div>
                  ${
                    isDecoded
                      ? ''
                      : `<button
                          data-action="decode-tablet"
                          data-tablet-id="${tabletId}"
                          class="${isDecodingSelected ? 'btn-active' : 'btn-teal'}"
                          style="align-self:flex-start;margin-top:2px;"
                        >
                          ${isDecodingSelected ? t('panels.mind.tabletDecodingBtn') : t('panels.mind.tabletDecodeBtn')}
                        </button>`
                  }
                </div>
              `;
            })
            .join('');

    // Column 3: Known Facts & Hatchery Lore
    const factsHtml = state.progression.facts
      .map((fid) => {
        const def = FACT_CATALOG[fid];
        const isAncestral = state.lineage.ancestralFacts.includes(fid);
        return `
          <div class="section-card" style="${isAncestral ? 'border-color:rgba(240,190,99,0.55);' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span style="font-weight:700;color:#a8f09c;">${def?.name ?? fid}</span>
              ${isAncestral ? `<span class="badge badge-pos">${t('panels.mind.ancestralBadge')}</span>` : ''}
            </div>
            <div class="small-note">${def?.description ?? ''}</div>
          </div>
        `;
      })
      .join('');

    const hatcheryLoreHtml = INCUBATION_RULE_DEFS.filter(
      (rule) => !rule.requiredFact || state.progression.facts.includes(rule.requiredFact)
    )
      .map((rule) => {
        const spec = getVisualSpec(rule.archetype);
        const swatchColor = spec?.primaryColor ?? '#e0c68c';
        const hints = formatIncubationRuleHints(rule, state.progression.facts);
        return `
          <div class="section-card">
            <div style="display:flex;align-items:center;gap:7px;">
              <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${swatchColor};border:1px solid rgba(255,255,255,0.4);"></span>
              <span style="font-weight:700;color:#ffe7b3;">${rule.name}</span>
              <span class="muted" style="font-size:11px;">(${rule.archetype})</span>
            </div>
            <div class="small-note">${rule.description}</div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;">
              ${hints.map((h) => `<span class="badge" style="font-size:10.5px;">${h}</span>`).join('')}
            </div>
          </div>
        `;
      })
      .join('');

    const siftedIds = state.progression.siftedNotionIds ?? [];
    const siftedHtml =
      siftedIds.length === 0
        ? ''
        : `
          <div class="section-heading" style="margin:14px 0 8px;">${t('panels.mind.siftedHeading', { count: siftedIds.length })}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${siftedIds
              .map((nid) => {
                const nDef = NOTION_CATALOG[nid];
                return `
                  <div class="section-card" style="border-color:rgba(197,139,255,0.35);">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <span style="font-weight:700;color:#d6b8ff;">✗ ${nDef?.name ?? nid}</span>
                      <span class="badge">${nDef?.primaryDomain ?? 'wisdom'}</span>
                    </div>
                    <div class="small-note">${nDef?.flawedRefutation ?? t('panels.mind.siftedFallback')}</div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <h3 style="margin:0;color:var(--accent-gold);">${t('panels.mind.title')}</h3>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:4px;">
            <button data-action="set-speed" data-speed="0" class="${state.speed === 0 ? 'btn-active' : ''}" style="padding:4px 8px;font-size:12px;" aria-label="${t('hud.time.pauseAria')}">⏸</button>
            <button data-action="set-speed" data-speed="1" class="${state.speed === 1 ? 'btn-active' : ''}" style="padding:4px 8px;font-size:12px;" aria-label="${t('hud.time.speed1Aria')}">${t('hud.time.speed1Label')}</button>
            <button data-action="set-speed" data-speed="2" class="${state.speed === 2 ? 'btn-active' : ''}" style="padding:4px 8px;font-size:12px;" aria-label="${t('hud.time.speed2Aria')}">${t('hud.time.speed2Label')}</button>
          </div>
          ${closeBtn}
        </div>
      </div>
      ${errorBanner}
      <div class="three-col">
        <div>
          <div class="section-heading" style="margin-bottom:8px;">${t('panels.mind.shamanNotionsHeading', { count: totalShamanNotions })}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${shamanNotionsHtml}</div>
          <div class="section-heading" style="margin:14px 0 8px;">${t('panels.mind.unreportedHeading', { count: totalUnreportedNotions })}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${unreportedHtml}</div>
          ${siftedHtml}
        </div>
        <div>
          <div class="section-heading" style="margin-bottom:8px;">${t('panels.mind.activeIdeasHeading', { count: activeIdeaEntries.length })}</div>
          ${workshopWarningHtml}
          <div style="display:flex;flex-direction:column;gap:8px;">${activeIdeasHtml}</div>
          <div class="section-heading" style="margin:14px 0 8px;">${t('panels.mind.tabletsHeading', { found: foundTablets.length, total: totalTabletCount })}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${tabletsHtml}</div>
        </div>
        <div>
          <div class="section-heading" style="margin-bottom:8px;">${t('panels.mind.knownFactsHeading', { count: state.progression.facts.length })}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${factsHtml}</div>
          <div class="section-heading" style="margin:14px 0 8px;">${t('panels.mind.hatcheryLoreHeading')}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${hatcheryLoreHtml}</div>
        </div>
      </div>
    `;
  }

  if (activeModal === 'missions') {
    const cave = state.caves[state.activeCaveId];
    const reserve = cave
      ? calculateCaveFoodReserve(state, cave)
      : { totalEdibleMeals: 0, dailyConsumptionMeals: 0, remainingDays: 0, remainingTicks: 0 };
    const curThresh = cave?.autoForageThresholdDays ?? 1.25;
    const threshOptions = [
      { val: 0, label: t('common.off') },
      { val: 0.75, label: t('panels.missions.thresh075') },
      { val: 1.25, label: t('panels.missions.thresh125') },
      { val: 2, label: t('panels.missions.thresh20') },
      { val: 3, label: t('panels.missions.thresh30') }
    ];
    const threshBtns = threshOptions
      .map(
        (opt) =>
          `<button data-action="set-autoforage-threshold" data-threshold-days="${opt.val}" class="${Math.abs(curThresh - opt.val) < 0.05 ? 'btn-active' : ''}" style="padding:3px 7px;font-size:11px;">${opt.label}</button>`
      )
      .join('');

    const filterChips = ALL_FORAGE_CATEGORIES.map((cat) => {
      const on = cave?.forageFilter.includes(cat) ?? true;
      return `<button data-action="toggle-forage-category" data-forage-cat="${cat}" class="${on ? 'btn-active' : ''}" style="padding:3px 7px;font-size:11px;">${on ? '✓ ' : ''}${cat}</button>`;
    }).join('');

    const unlockedMissionTypes = ALL_MISSION_TYPES.filter(
      (mt) => isMissionTypeUnlocked(state, mt).unlocked
    );

    const missionCardHtml =
      unlockedMissionTypes.length === 0
        ? ''
        : (() => {
            const requestedType: MissionType = missionBoardSelection?.type ?? 'gather';
            const selType: MissionType = unlockedMissionTypes.includes(requestedType)
              ? requestedType
              : unlockedMissionTypes[0];
            const selMeta = MISSION_TYPE_META[selType];

            const missionTabsHtml = unlockedMissionTypes
              .map((mt) => {
                const mMeta = MISSION_TYPE_META[mt];
                return `<button
                  data-action="select-mission-type"
                  data-mission-type="${mt}"
                  class="${selType === mt ? 'btn-active' : ''}"
                  style="padding:4px 8px;font-size:11.5px;"
                  title="${mMeta.description}"
                >${mMeta.icon} ${mMeta.label}</button>`;
              })
              .join('');

            const validNodes = Object.values(state.world.nodes).filter(
              (n) =>
                selMeta.allowedNodeTypes.includes(n.type as typeof selMeta.allowedNodeTypes[number]) &&
                (!selMeta.requiresDiscoveredTarget || n.discovered)
            );
            const activeTargetId =
              validNodes.find((n) => n.id === missionBoardSelection?.targetNodeId)?.id ??
              validNodes[0]?.id ??
              selMeta.defaultTargetNodeId;

            const targetBtnsHtml =
              validNodes.length > 0
                ? validNodes
                    .map(
                      (n) => `<button
                        data-action="select-mission-target"
                        data-node-id="${n.id}"
                        class="${n.id === activeTargetId ? 'btn-active' : ''}"
                        style="padding:3px 8px;font-size:11px;"
                      >${t('panels.missions.nodeOption', {
                        label: n.discovered ? n.name : t('panels.missions.nodeUncharted', { name: n.name }),
                        hostility: n.hostility
                      })}</button>`
                    )
                    .join('')
                : `<span class="small-note" style="color:#ffb884;">${t('panels.missions.noTargets', { label: selMeta.label.toLowerCase() })}</span>`;

            const availAdults = Object.values(state.critters).filter(
              (c) =>
                c.caveId === state.activeCaveId &&
                c.needs.health > 20 &&
                c.role !== 'hatchling' &&
                c.assignment.mode !== 'mission'
            );
            const selectedIds = (missionBoardSelection?.squadIds ?? []).filter((id) =>
              availAdults.some((c) => c.id === id)
            );
            const squadChipsHtml = availAdults
              .map((c) => {
                const picked = selectedIds.includes(c.id);
                return `<button
                  data-action="toggle-mission-squad"
                  data-critter-id="${c.id}"
                  class="${picked ? 'btn-active' : ''}"
                  style="padding:3px 8px;font-size:11px;"
                >${picked ? '✓ ' : ''}${escapeHtml(c.name)} (${c.role === 'shaman' ? t('common.shaman') : t('panels.missions.squadHp', { hp: Math.floor(c.needs.health) })})</button>`;
              })
              .join('');

            const gatherFilterSection =
              selType === 'gather'
                ? `<div class="section-heading" style="margin-top:4px;">${t('panels.missions.forageFilterHeading')}</div>
                   <div style="display:flex;flex-wrap:wrap;gap:4px;">${filterChips}</div>`
                : '';

            return `
              <div class="section-card" style="margin-bottom:12px;">
                <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;">${missionTabsHtml}</div>
                <div style="font-weight:700;color:#ffe29a;">${t('panels.missions.expeditionTitle', {
                  icon: selMeta.icon,
                  label: selMeta.label,
                  max: selMeta.maxSquadSize,
                  s: selMeta.maxSquadSize === 1 ? '' : 's'
                })}</div>
                <div class="small-note">${selMeta.description}</div>
                <div class="section-heading" style="margin-top:4px;">${t('panels.missions.targetHeading')}</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;">${targetBtnsHtml}</div>
                <div class="section-heading" style="margin-top:4px;">${t('panels.missions.squadHeading', { count: selectedIds.length, max: selMeta.maxSquadSize })}</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;">${squadChipsHtml || `<span class="small-note">${t('panels.missions.noSquad')}</span>`}</div>
                ${gatherFilterSection}
                <div class="control-row" style="margin-top:6px;">
                  <button
                    data-action="dispatch-regional-mission"
                    data-mission-type="${selType}"
                    data-target-node-id="${activeTargetId}"
                    class="btn-primary"
                    ${validNodes.length === 0 || availAdults.length === 0 ? 'disabled' : ''}
                  >
                    ${t('panels.missions.dispatchBtn', { icon: selMeta.icon, label: selMeta.label })}
                  </button>
                  <button data-action="toggle-shaman-autopilot" class="${cave?.shamanForageAutoPilot ? 'btn-active' : ''}">
                    ${cave?.shamanForageAutoPilot ? t('panels.missions.autopilotOn') : t('panels.missions.interactiveOn')}
                  </button>
                </div>
              </div>
            `;
          })();

    const activeList = Object.values(state.missions)
      .filter((m) => !m.resolved)
      .map((m) => {
        const mMeta = MISSION_TYPE_META[m.type];
        const targetName = state.world.nodes[m.targetNodeId]?.name ?? m.targetNodeId;
        const names = m.critterIds.map((id) => escapeHtml(state.critters[id]?.name ?? id)).join(', ');
        const pct = Math.min(
          100,
          Math.floor((m.elapsedTicks / Math.max(1, m.durationTicks)) * 100)
        );
        return `
          <div class="section-card">
            <div style="font-weight:700;">${t('panels.missions.activeLine', {
              icon: mMeta.icon,
              names,
              label: mMeta.label,
              target: targetName,
              pct,
              encounters: m.encountersResolved
            })}</div>
            <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join('');

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3 style="margin:0;color:var(--accent-gold);">${t('panels.missions.title')}</h3>
        ${closeBtn}
      </div>
      ${errorBanner}
      <div class="section-card" style="margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
          <div style="font-weight:700;">${t('panels.missions.foodReserveTitle', {
            val: reserve.remainingDays >= 25
              ? t('panels.missions.foodReserveDaysPlus')
              : t('panels.missions.foodReserveDays', { days: reserve.remainingDays.toFixed(2), ticks: reserve.remainingTicks })
          })}</div>
          <span class="badge">${t('panels.missions.foodReserveBadge', { meals: reserve.totalEdibleMeals, burn: reserve.dailyConsumptionMeals })}</span>
        </div>
        <div class="small-note">
          ${t('panels.missions.foodReserveNote', { duty: `<strong>${t('panels.missions.forageDutyLabel')}</strong>` })}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">${threshBtns}</div>
      </div>
      ${missionCardHtml}
      <div class="section-heading" style="margin-bottom:6px;">${t('panels.missions.activeHeading')}</div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${activeList || `<div class="small-note">${t('panels.missions.noActive')}</div>`}
      </div>
    `;
  }

  if (activeModal === 'roster') {
    const cave = state.caves[state.activeCaveId];
    const knowsBroodDiscipline = state.progression.facts.includes('brood_discipline');
    const knowsJobPrioritization = state.progression.facts.includes('job_prioritization');
    const visibleDomains = ALL_COGNITIVE_DOMAINS.filter((d) =>
      rosterColumns.visibleDomains.includes(d)
    );
    const sortDomainHidden =
      rosterSort.column.startsWith('domain:') &&
      !visibleDomains.includes(rosterSort.column.slice('domain:'.length) as CognitiveDomain);
    const activeSort: RosterSortState =
      (rosterSort.column === 'courtship' && !knowsBroodDiscipline) || sortDomainHidden
        ? DEFAULT_ROSTER_SORT
        : rosterSort;
    const openJobs = cave ? buildCaveJobBoard(state, cave) : [];
    const jobSummary =
      openJobs.length === 0
        ? t('panels.roster.noOpenJobs')
        : openJobs
            .slice(0, 5)
            .map((j) => t('panels.roster.jobSummaryItem', { label: j.label, seats: j.openSeats }))
            .join(' • ');

    const livingCritters = Object.values(state.critters).filter((c) => c.needs.health > 0);
    const allowedCount = livingCritters.filter((c) => c.allowBreeding).length;
    const allAllowed = livingCritters.length > 0 && allowedCount === livingCritters.length;
    const courtshipAllControlHtml =
      knowsBroodDiscipline && livingCritters.length > 0
        ? `<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
             <span class="small-note">${t('panels.roster.courtshipCount', { allowed: allowedCount, total: livingCritters.length })}</span>
             <button
               data-action="toggle-all-critter-breeding"
               class="${allAllowed ? '' : 'btn-active'}"
               style="padding:3px 8px;font-size:11px;white-space:nowrap;"
               title="${allAllowed ? t('panels.roster.pauseAllTitle') : t('panels.roster.allowAllTitle')}"
             >${allAllowed ? t('panels.roster.pauseAllBtn') : t('panels.roster.allowAllBtn')}</button>
           </div>`
        : '';

    const modifiedPriorityCount = knowsJobPrioritization ? countModifiedJobPriorities(cave) : 0;
    const prioritiesBtnHtml = knowsJobPrioritization
      ? `<button
          type="button"
          data-action="toggle-roster-priorities-picker"
          class="${rosterPrioritiesOpen ? 'btn-active' : ''}"
          style="padding:3px 8px;font-size:11px;white-space:nowrap;"
          title="${escapeHtml(t('panels.roster.prioritiesBtnTitle'))}"
        >${
          modifiedPriorityCount > 0
            ? t('panels.roster.prioritiesBtnModified', { count: modifiedPriorityCount })
            : t('panels.roster.prioritiesBtn')
        }</button>`
      : '';

    const prioritiesPanelHtml =
      knowsJobPrioritization && rosterPrioritiesOpen
        ? (() => {
            const topOrder = [...ALL_JOB_PRIORITY_KEYS]
              .sort(
                (a, b) =>
                  getCaveJobPriority(cave, b) - getCaveJobPriority(cave, a) ||
                  DEFAULT_JOB_PRIORITIES[b] - DEFAULT_JOB_PRIORITIES[a]
              )
              .slice(0, 6)
              .map((key, idx) => {
                const meta = JOB_PRIORITY_META[key];
                const val = getCaveJobPriority(cave, key);
                const modified = val !== DEFAULT_JOB_PRIORITIES[key];
                return `<span class="badge ${modified ? 'badge-pos' : ''}" style="font-size:10.5px;">#${idx + 1} ${meta.icon} ${escapeHtml(meta.label)} (${val})</span>`;
              })
              .join('');

            const cardsHtml = ALL_JOB_PRIORITY_KEYS.map((key) => {
              const meta = JOB_PRIORITY_META[key];
              const defaultVal = DEFAULT_JOB_PRIORITIES[key];
              const currentVal = getCaveJobPriority(cave, key);
              const isModified = currentVal !== defaultVal;
              const dutyMeta = JOB_DUTY_META[meta.duty];
              const escapedLabel = escapeHtml(meta.label);

              return `
                <div class="job-priority-card${isModified ? ' is-modified' : ''}">
                  <div class="job-priority-card-head">
                    <div class="job-priority-title">
                      <span aria-hidden="true">${meta.icon}</span>
                      <strong>${escapedLabel}</strong>
                      <span class="job-priority-duty">${dutyMeta.icon} ${dutyMeta.shortLabel}</span>
                    </div>
                    <div class="job-priority-head-right">
                      <span
                        class="badge ${isModified ? 'badge-pos' : ''}"
                        data-job-priority-val="${key}"
                      >${currentVal}</span>
                      <button
                        type="button"
                        class="job-priority-reset-btn"
                        data-action="reset-job-priority"
                        data-priority-key="${key}"
                        ${isModified ? '' : 'disabled'}
                      >${isModified ? t('panels.roster.prioritiesResetOne', { val: defaultVal }) : t('panels.roster.prioritiesDefault', { val: defaultVal })}</button>
                    </div>
                  </div>
                  <div class="job-priority-hint">${escapeHtml(meta.hint)}</div>
                  <div class="job-priority-controls">
                    <button
                      type="button"
                      class="job-priority-step-btn"
                      data-action="step-job-priority"
                      data-priority-key="${key}"
                      data-delta="-${JOB_PRIORITY_STEP}"
                      aria-label="${escapeHtml(t('panels.roster.prioritiesStepDownAria', { label: meta.label, step: JOB_PRIORITY_STEP }))}"
                      ${currentVal <= JOB_PRIORITY_MIN ? 'disabled' : ''}
                    >−</button>
                    <input
                      type="range"
                      class="job-priority-slider"
                      min="${JOB_PRIORITY_MIN}"
                      max="${JOB_PRIORITY_MAX}"
                      step="1"
                      value="${currentVal}"
                      data-job-priority-slider="${key}"
                      aria-label="${escapeHtml(t('panels.roster.prioritiesSliderAria', { label: meta.label }))}"
                    />
                    <button
                      type="button"
                      class="job-priority-step-btn"
                      data-action="step-job-priority"
                      data-priority-key="${key}"
                      data-delta="${JOB_PRIORITY_STEP}"
                      aria-label="${escapeHtml(t('panels.roster.prioritiesStepUpAria', { label: meta.label, step: JOB_PRIORITY_STEP }))}"
                      ${currentVal >= JOB_PRIORITY_MAX ? 'disabled' : ''}
                    >+</button>
                    <input
                      type="number"
                      class="job-priority-num-input"
                      min="${JOB_PRIORITY_MIN}"
                      max="${JOB_PRIORITY_MAX}"
                      step="1"
                      inputmode="numeric"
                      value="${currentVal}"
                      data-job-priority-input="${key}"
                      aria-label="${escapeHtml(t('panels.roster.prioritiesInputAria', { label: meta.label }))}"
                    />
                  </div>
                </div>
              `;
            }).join('');

            return `
              <div class="section-card job-priorities-panel">
                <div class="job-priorities-header">
                  <div class="job-priorities-header-copy">
                    <div class="section-heading">${t('panels.roster.prioritiesHeading')}</div>
                    <span class="small-note">${t('panels.roster.prioritiesNote', { min: JOB_PRIORITY_MIN, max: JOB_PRIORITY_MAX })}</span>
                  </div>
                  <button
                    type="button"
                    data-action="reset-all-job-priorities"
                    class="job-priorities-reset-all"
                    ${modifiedPriorityCount === 0 ? 'disabled' : ''}
                  >${t('panels.roster.prioritiesResetAll')}</button>
                </div>
                <div class="job-priorities-order">
                  <span class="small-note"><strong>${t('panels.roster.prioritiesTopOrder')}</strong></span>
                  <div class="job-priorities-order-chips">${topOrder}</div>
                </div>
                <div class="job-priorities-grid">${cardsHtml}</div>
              </div>
            `;
          })()
        : '';

    const columnsBtnHtml = `<button
      type="button"
      data-action="toggle-roster-columns-picker"
      class="${rosterColumns.pickerOpen ? 'btn-active' : ''}"
      style="padding:3px 8px;font-size:11px;white-space:nowrap;"
      title="${t('panels.roster.columnsBtnTitle')}"
    >${t('panels.roster.columnsBtn', { count: visibleDomains.length })}</button>`;

    const columnPickerHtml = rosterColumns.pickerOpen
      ? `<div class="section-card" style="margin-bottom:10px;gap:8px;">
           <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
             <span class="small-note"><strong>${t('panels.roster.columnsPickerHeading')}</strong> ${t('panels.roster.columnsPickerNote')}</span>
             <div style="display:flex;gap:4px;">
               <button type="button" data-action="set-all-roster-domain-cols" data-enabled="true" style="padding:2px 7px;font-size:10.5px;">${t('panels.roster.showAll')}</button>
               <button type="button" data-action="set-all-roster-domain-cols" data-enabled="false" style="padding:2px 7px;font-size:10.5px;">${t('panels.roster.clear')}</button>
             </div>
           </div>
           <div style="display:flex;flex-wrap:wrap;gap:10px 16px;">
             ${COGNITIVE_DOMAIN_GROUPS.map(
               (grp) => `<div style="display:flex;flex-direction:column;gap:4px;">
                 <div style="font-size:10px;text-transform:uppercase;color:#9eaab8;">${grp.label}</div>
                 <div style="display:flex;flex-wrap:wrap;gap:4px;">
                   ${grp.domains
                     .map((dom) => {
                       const on = visibleDomains.includes(dom);
                       const label = formatDomainLabel(dom);
                       return `<button
                         type="button"
                         data-action="toggle-roster-domain-col"
                         data-domain="${dom}"
                         class="${on ? 'btn-active' : ''}"
                         style="padding:2px 6px;font-size:10.5px;opacity:${on ? '1' : '0.6'};"
                       >${on ? '✓ ' : ''}${label}</button>`;
                     })
                     .join('')}
                 </div>
               </div>`
             ).join('')}
           </div>
         </div>`
      : '';

    const renderSortTh = (column: RosterSortColumn, label: string): string => {
      const isSorted = activeSort.column === column;
      const ariaSort = isSorted
        ? activeSort.direction === 'asc'
          ? 'ascending'
          : 'descending'
        : 'none';
      const arrow = isSorted ? (activeSort.direction === 'asc' ? ' ▲' : ' ▼') : '';
      return `<th class="${isSorted ? 'sorted' : ''}" aria-sort="${ariaSort}">
        <button
          type="button"
          class="roster-sort-btn"
          data-action="sort-roster"
          data-sort-col="${column}"
          title="${t('panels.roster.sortTitle', { label })}"
        >${label}${arrow}</button>
      </th>`;
    };

    const rows = livingCritters
      .sort((a, b) => compareCrittersForRoster(a, b, activeSort))
      .map((c) => {
        const sexIcon = c.sex === 'male' ? t('common.maleSymbol') : t('common.femaleSymbol');
        const giftedTag =
          c.role === 'worker' && isMentallyGifted(c).gifted
            ? ' ✨'
            : c.fertilized
              ? ' 🥚'
              : '';
        const ageTicks = Math.max(0, state.tick - c.birthTick);
        const ageDays = Math.floor(ageTicks / TICKS_PER_DAY);
        const birthDay = Math.floor(c.birthTick / TICKS_PER_DAY) + 1;
        const duties = ensureCritterJobDuties(c);
        const modeHtml =
          c.role === 'hatchling'
            ? `<span class="muted" style="font-size:11px;">${t('panels.roster.growing', { pct: Math.floor(c.growthProgress) })}</span>`
            : c.assignment.pinned
              ? `<button data-action="set-critter-idle" data-critter-id="${c.id}" style="padding:2px 6px;font-size:10.5px;" title="${t('panels.roster.pinnedTitle')}">${t('panels.roster.pinnedBtn')}</button>`
              : `<span class="badge badge-pos" style="font-size:10.5px;" title="${t('panels.roster.autoTitle')}">${t('panels.roster.autoBadge')}</span>`;

        const dutiesHtml =
          c.role === 'hatchling'
            ? `<span class="muted" style="font-size:11px;">${t('panels.roster.juvenile')}</span>`
            : `<div style="display:flex;flex-wrap:wrap;gap:3px;">
                ${ALL_JOB_DUTIES.map((duty) => {
                  const meta = JOB_DUTY_META[duty];
                  const on = duties[duty] !== false;
                  return `<button
                    data-action="toggle-critter-duty"
                    data-critter-id="${c.id}"
                    data-duty="${duty}"
                    class="${on ? 'btn-active' : ''}"
                    style="padding:2px 5px;font-size:10px;opacity:${on ? '1' : '0.45'};"
                    title="${t('panels.roster.dutyTitle', { label: meta.label, domain: meta.primaryDomain, state: on ? t('common.on') : t('common.offUpper') })}"
                  >${meta.icon} ${meta.shortLabel}</button>`;
                }).join('')}
               </div>`;

        const courtshipTitle =
          c.role === 'hatchling'
            ? c.allowBreeding
              ? t('common.courtshipTitleHatchlingAllowed')
              : t('common.courtshipTitleHatchlingPaused')
            : c.allowBreeding
              ? t('common.courtshipTitleAdultAllowed')
              : t('common.courtshipTitleAdultPaused');
        const courtshipCellHtml = knowsBroodDiscipline
          ? `<td><button
              data-action="toggle-critter-breeding"
              data-critter-id="${c.id}"
              class="${c.allowBreeding ? 'btn-active' : ''}"
              style="padding:2px 6px;font-size:10.5px;"
              title="${courtshipTitle}"
            >${c.allowBreeding ? t('common.courtshipAllowed') : t('common.courtshipPaused')}</button></td>`
          : '';

        const equipEntries: Array<{ label: string; name: string }> = [];
        for (const [slotKey, slotLabelKey] of EQUIP_SLOT_LABELS) {
          const itemId = c.equipment[slotKey];
          if (!itemId) continue;
          equipEntries.push({
            label: t(slotLabelKey as Parameters<typeof t>[0]),
            name: getItemDef(itemId)?.name ?? itemId
          });
        }
        const equippedHtml =
          equipEntries.length === 0
            ? `<span class="muted">${t('common.dash')}</span>`
            : `<span class="small-note" style="color:var(--text-main);" title="${equipEntries
                .map((e) => `${e.label}: ${e.name}`)
                .join(' • ')}">${equipEntries.map((e) => e.name).join(', ')}</span>`;

        const domainCellsHtml = visibleDomains
          .map((dom) => {
            const baseVal = Math.floor(c.domainExperience[dom] ?? 0);
            const effVal = getEffectiveDomainSkill(c, dom);
            const boosted = effVal > baseVal;
            const label = formatDomainLabel(dom);
            return `<td style="color:${boosted ? '#a8f09c' : effVal > 0 ? '#ffe29a' : '#777'};font-weight:${effVal > 0 ? '600' : '400'};" title="${t('panels.roster.domainTitle', {
              label,
              val: effVal,
              bonus: boosted ? t('panels.roster.domainBonus', { base: baseVal }) : ''
            })}">${effVal}</td>`;
          })
          .join('');

        const isEditingName = rosterRename?.critterId === c.id;
        const renameTitle = escapeHtml(t('panels.roster.renameBtnTitle', { name: c.name }));
        const nameCellHtml = isEditingName
          ? `<div class="roster-rename-form">
               <input
                 id="roster-rename-input"
                 type="text"
                 class="roster-rename-input"
                 data-critter-id="${c.id}"
                 value="${escapeHtml(rosterRename.draft)}"
                 maxlength="80"
                 placeholder="${escapeHtml(t('panels.roster.renameInputPlaceholder'))}"
                 aria-label="${renameTitle}"
               />
               <button
                 type="button"
                 class="roster-rename-action"
                 data-action="randomize-critter-name"
                 data-critter-id="${c.id}"
                 title="${escapeHtml(t('panels.roster.renameRandomTitle'))}"
               >${t('panels.roster.renameRandomBtn')}</button>
               <button
                 type="button"
                 class="btn-primary roster-rename-action"
                 data-action="save-critter-name"
                 data-critter-id="${c.id}"
                 title="${escapeHtml(t('panels.roster.renameSaveTitle'))}"
               >${t('panels.roster.renameSaveBtn')}</button>
               <button
                 type="button"
                 class="roster-rename-action"
                 data-action="cancel-critter-rename"
                 title="${escapeHtml(t('panels.roster.renameCancelTitle'))}"
               >${t('panels.roster.renameCancelBtn')}</button>
             </div>`
          : `<div class="roster-name-cell">
               <strong>${escapeHtml(c.name)}</strong>
               <span class="muted">${sexIcon}${giftedTag}</span>
               <button
                 type="button"
                 class="roster-rename-btn"
                 data-action="start-critter-rename"
                 data-critter-id="${c.id}"
                 title="${renameTitle}"
                 aria-label="${renameTitle}"
               >✎</button>
             </div>`;

        return `
        <tr>
          <td>${nameCellHtml}</td>
          <td>${c.role} (${c.archetype})</td>
          <td title="${t('panels.roster.ageTitle', { days: ageDays, s: ageDays === 1 ? '' : 's', birthDay, birthTick: c.birthTick })}">${t('common.daysFormat', { days: ageDays })}</td>
          <td>${c.size.toFixed(2)}</td>
          <td>${modeHtml}</td>
          <td>${dutiesHtml}</td>
          ${courtshipCellHtml}
          <td>${equippedHtml}</td>
          <td>${c.activity.replace('_', ' ')}</td>
          <td style="color:${c.needs.hunger < 25 ? '#ff7b73' : '#a8f09c'}">${t('common.percent', { pct: Math.floor(c.needs.hunger) })}</td>
          <td>${t('common.percent', { pct: Math.floor(c.needs.energy) })}</td>
          <td>${t('common.percent', { pct: Math.floor(c.needs.health) })}</td>
          ${domainCellsHtml}
          <td>
            <button data-action="focus-critter" data-critter-id="${c.id}">${t('common.inspect')}</button>
          </td>
        </tr>
      `;
      })
      .join('');

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;color:var(--accent-gold);">${t('panels.roster.title')}</h3>
        ${closeBtn}
      </div>
      ${errorBanner}
      <div class="section-card" style="margin-bottom:10px;display:flex;flex-direction:row;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
        <div class="small-note" style="flex:1;min-width:220px;">
          <strong>${t('panels.roster.jobBoardLabel')}</strong> ${jobSummary}
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${courtshipAllControlHtml}
          ${prioritiesBtnHtml}
          ${columnsBtnHtml}
        </div>
      </div>
      ${prioritiesPanelHtml}
      ${columnPickerHtml}
      <div class="roster-table-wrap">
        <table class="roster-table">
          <thead>
            <tr>
              ${renderSortTh('name', t('panels.roster.col.name'))}
              ${renderSortTh('role', t('panels.roster.col.role'))}
              ${renderSortTh('age', t('panels.roster.col.age'))}
              ${renderSortTh('size', t('panels.roster.col.size'))}
              ${renderSortTh('mode', t('panels.roster.col.mode'))}
              ${renderSortTh('duties', t('panels.roster.col.duties'))}
              ${knowsBroodDiscipline ? renderSortTh('courtship', t('panels.roster.col.courtship')) : ''}
              ${renderSortTh('equipment', t('panels.roster.col.equipment'))}
              ${renderSortTh('activity', t('panels.roster.col.activity'))}
              ${renderSortTh('hunger', t('panels.roster.col.hunger'))}
              ${renderSortTh('energy', t('panels.roster.col.energy'))}
              ${renderSortTh('health', t('panels.roster.col.health'))}
              ${visibleDomains.map((dom) => renderSortTh(`domain:${dom}`, formatDomainLabel(dom))).join('')}
              <th></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  // Chronicle Log (Clickable rows with inline details & location/entity hotlinks)
  const toneColors: Record<string, string> = {
    discovery: '#f0be63',
    good: '#88d97b',
    warning: '#f28d49',
    danger: '#eb5e55',
    info: '#8fa4bf'
  };

  const logRows = state.eventLog
    .map((entry) => {
      const isExpanded = selectedLogId === entry.id;
      const dotColor = toneColors[entry.tone] ?? '#8fa4bf';
      const det = entry.details;
      const hasLink = Boolean(det?.focusEntity);
      const detailLines = (det?.detail ?? t('panels.log.fallbackDetail', { day: entry.day, tick: entry.tick }))
        .split('\n')
        .map((line) => `<div>${escapeHtml(line)}</div>`)
        .join('');

      const focusBtn = det?.focusEntity
        ? `<button
            data-action="focus-log-entity"
            data-entity-type="${det.focusEntity.type}"
            data-entity-id="${det.focusEntity.id}"
            class="btn-teal"
            style="padding:3px 9px;font-size:11px;"
          >${t('panels.log.focusBtn', { label: escapeHtml(det.focusEntity.label) })}</button>`
        : '';

      const modalBtn = det?.openModal
        ? `<button
            data-action="toggle-modal"
            data-modal="${det.openModal}"
            class="btn-primary"
            style="padding:3px 9px;font-size:11px;"
          >${
            det.openModal === 'mind'
              ? t('panels.log.openMind')
              : det.openModal === 'missions'
                ? t('panels.log.openMissions')
                : t('panels.log.openRoster')
          }</button>`
        : '';

      const expandedHtml = isExpanded
        ? `
          <div
            class="section-card"
            style="margin:6px 0 4px 14px;border-color:rgba(240,190,99,0.4);background:rgba(255,255,255,0.035);"
          >
            ${det?.title ? `<div style="font-weight:700;color:#ffe29a;font-size:12.5px;">${escapeHtml(det.title)}</div>` : ''}
            <div class="small-note" style="display:flex;flex-direction:column;gap:3px;color:#e6dfd3;">
              ${detailLines}
            </div>
            ${
              focusBtn || modalBtn
                ? `<div class="control-row" style="margin-top:4px;">${focusBtn}${modalBtn}</div>`
                : ''
            }
          </div>
        `
        : '';

      return `
        <div style="border-bottom:1px solid rgba(255,255,255,0.06);padding:5px 0;">
          <div
            data-action="select-log-entry"
            data-log-id="${entry.id}"
            style="display:flex;align-items:flex-start;gap:7px;cursor:pointer;font-size:12.5px;padding:3px 4px;border-radius:6px;background:${isExpanded ? 'rgba(240,190,99,0.09)' : 'transparent'};"
            title="${t('panels.log.toggleTitle', { action: isExpanded ? t('panels.log.actionCollapse') : t('panels.log.actionExpand') })}"
          >
            <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${dotColor};margin-top:5px;flex-shrink:0;"></span>
            <span style="flex:1;">
              <span class="muted">${t('panels.log.dayTag', { day: entry.day })}</span> ${escapeHtml(entry.text)}
            </span>
            ${hasLink ? `<span class="badge" style="font-size:10px;flex-shrink:0;">📍</span>` : ''}
            <span class="muted" style="font-size:11px;flex-shrink:0;">${isExpanded ? '▾' : '▸'}</span>
          </div>
          ${expandedHtml}
        </div>
      `;
    })
    .join('');

  return `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
      <h3 style="margin:0;color:var(--accent-gold);">${t('panels.log.title')}</h3>
      ${closeBtn}
    </div>
    ${errorBanner}
    <div>${logRows || `<div class="small-note">${t('panels.log.empty')}</div>`}</div>
  `;
}
