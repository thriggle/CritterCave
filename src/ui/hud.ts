import { AudioPrefs, DEFAULT_AUDIO_PREFS } from '../audio/audioManager';
import { TICKS_PER_DAY } from '../data/constants';
import { INTRO_LOOT_CATALOG } from '../data/introMap';
import { NOTION_CATALOG, TABLET_CATALOG } from '../data/progression';
import { t } from '../data/strings';
import { getShamanContemplationCandidates } from '../sim/jobs';
import { calculateCaveRaidThreat, getRaidParleyOptions } from '../sim/raids';
import {
  countCaveBeds,
  getItemCount,
  sumFoodCount,
  sumMaterialCount,
  sumTreasureCount
} from '../sim/resources';
import { Cave, Critter, GameState } from '../types/state';

function isShamanStaffedInWorkshop(cave: Cave, critters: Critter[]): boolean {
  return critters.some((c) => {
    if (
      c.role !== 'shaman' ||
      c.assignment.mode !== 'chamber' ||
      !c.assignment.targetId ||
      c.assignment.slotIndex === null
    ) {
      return false;
    }
    const slot = cave.chambers[c.assignment.targetId]?.slots[c.assignment.slotIndex];
    return Boolean(slot && slot.component === 'shaman_workshop' && !slot.buildingComponent);
  });
}

export interface TopLeftHudOptions {
  compact?: boolean;
  resourcePopoverOpen?: boolean;
}

export interface TopRightHudOptions {
  compact?: boolean;
  mobileMenuOpen?: boolean;
}

export function renderTopLeftHudHtml(
  state: GameState,
  options?: TopLeftHudOptions
): string {
  if (state.phase === 'title') return '';

  const compact = options?.compact ?? false;
  const resourcePopoverOpen = options?.resourcePopoverOpen ?? false;

  if (state.phase === 'intro' && state.intro) {
    const intro = state.intro;
    const turnsLeft = Math.max(0, intro.maxTurns - intro.turn);
    const itemsText =
      intro.collectedItems.length > 0
        ? intro.collectedItems.map((id) => INTRO_LOOT_CATALOG[id].shortLabel).join(', ')
        : t('hud.intro.starterEgg');
    const title =
      intro.setting === 'fallen_cave'
        ? t('hud.intro.titleFallen', { gen: state.lineage.generation })
        : t('hud.intro.titleVillage');

    if (compact) {
      const shortTitle =
        intro.setting === 'fallen_cave'
          ? t('hud.intro.shortFallen', { gen: state.lineage.generation })
          : t('hud.intro.shortVillage');
      return `
        <button
          type="button"
          class="resource-summary-bar"
          data-action="toggle-resource-popover"
          aria-expanded="${resourcePopoverOpen}"
          aria-label="${t('hud.intro.toggleDetailsAria')}"
        >
          <span class="resource-chip cave-title">${shortTitle}</span>
          <span class="badge ${turnsLeft <= 2 ? 'badge-danger' : 'badge-neg'}">${t('hud.intro.turnsShort', { left: turnsLeft, max: intro.maxTurns })}</span>
          <span class="badge">${t('hud.intro.slotsShort', { used: intro.usedSlots, cap: intro.carryCapacity })}</span>
          ${
            intro.rescuedCritters > 0
              ? `<span class="badge badge-pos">+${intro.rescuedCritters}</span>`
              : ''
          }
          <span class="resource-chevron" aria-hidden="true">${resourcePopoverOpen ? '▴' : '▾'}</span>
        </button>
        ${
          resourcePopoverOpen
            ? `
              <div class="resource-popover" role="region" aria-label="${t('hud.intro.detailsAria')}">
                <div class="hud-title-row">
                  <span class="cave-title">${title}</span>
                  <span class="badge ${turnsLeft <= 2 ? 'badge-danger' : 'badge-neg'}">
                    ${t('hud.intro.turnsLeft', { left: turnsLeft, max: intro.maxTurns })}
                  </span>
                  <span class="badge">
                    ${t('hud.intro.carrySlots', { used: intro.usedSlots, cap: intro.carryCapacity })}
                  </span>
                  ${
                    intro.rescuedCritters > 0
                      ? `<span class="badge badge-pos">${t('hud.intro.rescuedCompanion', { count: intro.rescuedCritters })}</span>`
                      : ''
                  }
                </div>
                <div class="small-note" style="margin-bottom:4px;">
                  <strong>${t('hud.intro.carrying')}</strong> ${itemsText}
                </div>
                <div class="small-note" style="color:#ffd89c;">
                  ${intro.statusMessage}
                </div>
              </div>
            `
            : `<div class="intro-status-line">${intro.statusMessage}</div>`
        }
      `;
    }

    return `
      <div class="hud-title-row">
        <span class="cave-title">${title}</span>
        <span class="badge ${turnsLeft <= 2 ? 'badge-danger' : 'badge-neg'}">
          ${t('hud.intro.turnsLeft', { left: turnsLeft, max: intro.maxTurns })}
        </span>
        <span class="badge">
          ${t('hud.intro.carrySlots', { used: intro.usedSlots, cap: intro.carryCapacity })}
        </span>
        ${
          intro.rescuedCritters > 0
            ? `<span class="badge badge-pos">${t('hud.intro.rescuedCompanion', { count: intro.rescuedCritters })}</span>`
            : ''
        }
      </div>
      <div class="small-note" style="margin-bottom:4px;">
        <strong>${t('hud.intro.carrying')}</strong> ${itemsText}
      </div>
      <div class="small-note" style="color:#ffd89c;">
        ${intro.statusMessage}
      </div>
    `;
  }

  const cave = state.caves[state.activeCaveId];
  if (!cave) return '';

  const critters = Object.values(state.critters).filter(
    (c) => c.caveId === cave.id && c.needs.health > 0
  );
  const starvingCount = critters.filter((c) => c.needs.hunger <= 0).length;
  const eggCount = Object.values(state.eggs).filter((e) => e.caveId === cave.id).length;
  const beds = countCaveBeds(cave);

  const totalFood = sumFoodCount(cave.stockpiles);
  const looseFood = Math.max(0, totalFood - sumFoodCount(cave.safeStockpiles));
  const netDelta = cave.foodLedger.projectedNetPerDay;
  const deltaSign = netDelta > 0 ? `+${netDelta.toFixed(1)}` : netDelta.toFixed(1);

  const totalMat = sumMaterialCount(cave.stockpiles);
  const totalTrs = sumTreasureCount(cave.stockpiles);
  const grubs = getItemCount(cave.stockpiles, 'grubs');
  const berries = getItemCount(cave.stockpiles, 'berries');
  const meat = getItemCount(cave.stockpiles, 'meat');
  const sweetroot = getItemCount(cave.stockpiles, 'sweetroot');
  const stone = getItemCount(cave.stockpiles, 'stone');
  const wood = getItemCount(cave.stockpiles, 'wood');
  const clay = getItemCount(cave.stockpiles, 'clay');
  const vines = getItemCount(cave.stockpiles, 'vines');
  const copper = getItemCount(cave.stockpiles, 'copper');
  const gold = getItemCount(cave.stockpiles, 'gold');

  const workshopStaffed = isShamanStaffedInWorkshop(cave, critters);
  const activeIdeas = Object.values(state.progression.activeIdeas);
  let ponderingBadgeHtml = '';

  if (activeIdeas.length > 0) {
    const leadIdea = [...activeIdeas].sort((a, b) => b.progress - a.progress)[0];
    const ideaDef = NOTION_CATALOG[leadIdea.defId];
    const req = Math.max(1, leadIdea.requiredProgress || ideaDef?.ponderTicks || 100);
    const ideaPct = Math.min(100, Math.floor((leadIdea.progress / req) * 100));
    const isProgressing = workshopStaffed || leadIdea.progress > 0;
    const extraCount = activeIdeas.length > 1 ? ` +${activeIdeas.length - 1}` : '';
    ponderingBadgeHtml = `
      <span
        class="badge ${workshopStaffed ? 'badge-pos' : 'badge-neg'}"
        data-action="toggle-modal"
        data-modal="mind"
        style="cursor:pointer;"
        title="${
          workshopStaffed
            ? t('hud.pondering.activeTitle')
            : t('hud.pondering.queuedTitle')
        }"
      >
        ${t('hud.pondering.badge', {
          state: isProgressing ? t('hud.pondering.statePondering') : t('hud.pondering.stateQueued'),
          name: ideaDef?.name ?? leadIdea.defId,
          pct: ideaPct,
          extra: extraCount
        })}
      </span>
    `;
  } else {
    const activeTabletId =
      (state.progression as { activeTabletId?: string | null }).activeTabletId ?? null;
    const decodingEntry = Object.entries(state.progression.tablets).find(([tid, t]) => {
      if (!t.found || t.decodedProgress >= 100) return false;
      const tDef = TABLET_CATALOG[tid];
      if (tDef && state.progression.facts.includes(tDef.unlocksFactId)) return false;
      return tid === activeTabletId || t.decodedProgress > 0;
    });
    if (decodingEntry) {
      const [tid, tState] = decodingEntry;
      const tDef = TABLET_CATALOG[tid];
      const pct = Math.min(100, Math.floor(tState.decodedProgress));
      ponderingBadgeHtml = `
        <span
          class="badge ${workshopStaffed ? 'badge-pos' : 'badge-neg'}"
          data-action="toggle-modal"
          data-modal="mind"
          style="cursor:pointer;"
          title="${t('hud.decoding.title')}"
        >
          ${t('hud.decoding.badge', { name: tDef?.name ?? tid, pct })}
        </span>
      `;
    } else {
      const contemplation = getShamanContemplationCandidates(state, 3);
      if (contemplation) {
        const count = contemplation.candidates.length;
        ponderingBadgeHtml = `
          <button
            data-action="open-shaman-contemplation"
            class="btn-primary"
            style="padding:2px 9px;font-size:11.5px;box-shadow:0 0 12px rgba(240,190,99,0.42);"
            title="${t('hud.contemplation.title')}"
          >
            ${t('hud.contemplation.badge', { name: contemplation.shamanName, count, s: count === 1 ? '' : 's' })}
          </button>
        `;
      }
    }
  }

  const reserveDays = cave.foodReserveDays ?? 0;
  const reserveLabel = reserveDays >= 25 ? t('common.daysPlus') : t('common.daysFormat', { days: reserveDays.toFixed(1) });
  const raidThreat = calculateCaveRaidThreat(cave);
  const activeRaid = Object.values(state.raids ?? {}).find((r) => r.caveId === cave.id);
  let raidBannerHtml = '';
  if (activeRaid) {
    const canParley = getRaidParleyOptions(state, activeRaid).length > 0;
    const aliveCount = activeRaid.raiders.filter((r) => r.hp > 0).length;
    const countdown =
      activeRaid.phase === 'warning'
        ? t('hud.raid.countdownSeconds', { seconds: Math.max(1, Math.ceil(activeRaid.warningTicksRemaining / 10)) })
        : t('hud.raid.countdownPhase', { phase: activeRaid.phase.toUpperCase() });
    raidBannerHtml = `
      <div class="section-card" style="margin-top:6px;border-color:rgba(235,94,85,0.75);background:rgba(130,35,30,0.38);padding:6px 8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-weight:700;color:#ffd0cc;font-size:12px;">
            ${t('hud.raid.banner', {
              state: activeRaid.phase === 'warning' ? t('hud.raid.phaseIncoming') : t('hud.raid.phaseRaid'),
              count: aliveCount,
              label: activeRaid.label,
              countdown
            })}
          </span>
          <div style="display:flex;gap:4px;">
            <button data-action="rally-defenders" class="btn-danger" style="padding:2px 8px;font-size:11px;">${t('hud.raid.rallyBtn')}</button>
            ${
              canParley
                ? `<button data-action="open-raid-parley" data-raid-id="${activeRaid.id}" class="btn-primary" style="padding:2px 8px;font-size:11px;">${t('hud.raid.parleyBtn')}</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  const foodBreakdown = t('hud.food.breakdown', {
    grubs,
    berries,
    meat,
    sweetroot: sweetroot > 0 ? t('hud.food.sweetrootPart', { sweetroot }) : ''
  });
  const matBreakdown = t('hud.mat.breakdown', {
    stone,
    wood,
    clay,
    vines: vines > 0 ? t('hud.mat.vinesPart', { vines }) : ''
  });
  const treasureBreakdown = t('hud.treasure.breakdown', { copper, gold });

  if (compact) {
    const hasAlert = starvingCount > 0 || looseFood > 0 || Boolean(ponderingBadgeHtml);
    const compactDelta = netDelta > 0 ? `+${netDelta.toFixed(1)}` : netDelta.toFixed(1);
    const threatColor = cave.revealedToOutsiders && raidThreat >= 15 ? '#ff9f80' : '#a8e6c1';
    return `
      <button
        type="button"
        class="resource-summary-bar"
        data-action="toggle-resource-popover"
        aria-expanded="${resourcePopoverOpen}"
        aria-label="${t('hud.summary.toggleAria')}"
      >
        <span class="resource-chip">
          <span class="stat-label">${t('hud.food.labelShort')}</span>
          <span class="stat-val">${totalFood}</span>
          <span class="badge ${netDelta >= 0 ? 'badge-pos' : 'badge-neg'} resource-delta">${t('hud.food.deltaPerDay', { delta: compactDelta })}</span>
        </span>
        <span class="resource-chip">
          <span class="stat-label">${t('hud.pop.labelShort')}</span>
          <span class="stat-val">${critters.length}/${beds}</span>
        </span>
        <span class="resource-chip">
          <span class="stat-label">${t('hud.mat.labelShort')}</span>
          <span class="stat-val">${totalMat}</span>
        </span>
        <span class="resource-chip">
          <span class="stat-label">${t('hud.threat.labelShort')}</span>
          <span class="stat-val" style="color:${threatColor}">${raidThreat}</span>
        </span>
        ${hasAlert ? `<span class="resource-alert-dot ${starvingCount > 0 ? 'danger' : ''}" aria-hidden="true"></span>` : ''}
        <span class="resource-chevron" aria-hidden="true">${resourcePopoverOpen ? '▴' : '▾'}</span>
      </button>
      ${
        resourcePopoverOpen
          ? `
            <div class="resource-popover" role="region" aria-label="${t('hud.summary.regionAria')}">
              <div class="hud-title-row">
                <span class="cave-title">${cave.name}</span>
                <span class="badge ${netDelta >= 0 ? 'badge-pos' : 'badge-neg'}">
                  ${t('hud.food.reserveBadge', { delta: deltaSign, reserve: reserveLabel })}
                </span>
                ${ponderingBadgeHtml}
                ${
                  looseFood > 0
                    ? `<span class="badge badge-neg">${t('hud.food.unstored', { count: looseFood })}</span>`
                    : ''
                }
                ${
                  starvingCount > 0
                    ? `<span class="badge badge-danger">${t('hud.starving', { count: starvingCount })}</span>`
                    : ''
                }
              </div>
              <div class="hud-stats-grid">
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.food.label')}</span>
                  <span class="stat-val">${totalFood}</span>
                  <span class="muted">${foodBreakdown}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.pop.label')}</span>
                  <span class="stat-val">${critters.length} / ${beds}</span>
                  <span class="muted">${t('hud.pop.eggs', { count: eggCount })}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.bulk.label')}</span>
                  <span class="stat-val">${Math.floor(cave.storageUsedBulk)} / ${cave.storageCapBulk}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.mat.label')}</span>
                  <span class="stat-val">${totalMat}</span>
                  <span class="muted">${matBreakdown}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.treasure.label')}</span>
                  <span class="stat-val">${totalTrs}</span>
                  <span class="muted">${treasureBreakdown}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.vis.label')}</span>
                  <span class="stat-val">${cave.metrics.visibility}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.wealth.label')}</span>
                  <span class="stat-val">${cave.metrics.wealth}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.rep.label')}</span>
                  <span class="stat-val">${cave.metrics.reputation}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">${t('hud.threat.label')}</span>
                  <span class="stat-val" style="color:${threatColor}">${raidThreat}</span>
                  <span class="muted">${cave.revealedToOutsiders ? t('hud.threat.seen') : t('hud.threat.hidden')}</span>
                </div>
              </div>
            </div>
          `
          : ''
      }
      ${raidBannerHtml}
    `;
  }

  return `
    <div class="hud-title-row">
      <span class="cave-title">${cave.name}</span>
      <span class="badge ${netDelta >= 0 ? 'badge-pos' : 'badge-neg'}" title="${t('hud.food.reserveTitle', { reserve: reserveLabel })}">
        ${t('hud.food.reserveBadge', { delta: deltaSign, reserve: reserveLabel })}
      </span>
      ${ponderingBadgeHtml}
      ${
        looseFood > 0
          ? `<span class="badge badge-neg" title="${t('hud.food.unstoredTitle')}">${t('hud.food.unstored', { count: looseFood })}</span>`
          : ''
      }
      ${
        starvingCount > 0
          ? `<span class="badge badge-danger">${t('hud.starving', { count: starvingCount })}</span>`
          : ''
      }
    </div>
    <div class="hud-stats-grid">
      <div class="stat-chip" title="${t('hud.food.tooltip', { grubs, berries, meat, sweetroot })}">
        <span class="stat-label">${t('hud.food.label')}</span>
        <span class="stat-val">${totalFood}</span>
        <span class="muted">${foodBreakdown}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">${t('hud.pop.label')}</span>
        <span class="stat-val">${critters.length} / ${beds}</span>
        <span class="muted">${t('hud.pop.eggs', { count: eggCount })}</span>
      </div>
      <div class="stat-chip" title="${t('hud.bulk.title')}">
        <span class="stat-label">${t('hud.bulk.label')}</span>
        <span class="stat-val">${Math.floor(cave.storageUsedBulk)} / ${cave.storageCapBulk}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">${t('hud.mat.label')}</span>
        <span class="stat-val">${totalMat}</span>
        <span class="muted">${matBreakdown}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">${t('hud.treasure.label')}</span>
        <span class="stat-val">${totalTrs}</span>
        <span class="muted">${treasureBreakdown}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">${t('hud.vis.label')}</span>
        <span class="stat-val">${cave.metrics.visibility}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">${t('hud.wealth.label')}</span>
        <span class="stat-val">${cave.metrics.wealth}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">${t('hud.rep.label')}</span>
        <span class="stat-val">${cave.metrics.reputation}</span>
      </div>
      <div class="stat-chip" title="${cave.revealedToOutsiders ? t('hud.threat.seenTitle') : t('hud.threat.hiddenTitle')}">
        <span class="stat-label">${t('hud.threat.label')}</span>
        <span class="stat-val" style="color:${cave.revealedToOutsiders && raidThreat >= 15 ? '#ff9f80' : '#a8e6c1'}">${raidThreat}</span>
        <span class="muted">${cave.revealedToOutsiders ? t('hud.threat.seen') : t('hud.threat.hidden')}</span>
      </div>
    </div>
    ${raidBannerHtml}
  `;
}

function renderAudioSlidersHtml(prefs: AudioPrefs): string {
  const masterPct = Math.round(prefs.masterVolume * 100);
  const musicPct = Math.round(prefs.musicVolume * 100);
  const ambientPct = Math.round(prefs.ambientVolume * 100);

  return `
    <label class="audio-slider-row">
      <span class="audio-slider-label">
        <span>${t('hud.audio.master')}</span>
        <span data-audio-val="masterVolume">${t('common.percent', { pct: masterPct })}</span>
      </span>
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        value="${masterPct}"
        data-audio-slider="masterVolume"
      />
    </label>
    <label class="audio-slider-row">
      <span class="audio-slider-label">
        <span>${t('hud.audio.music')}</span>
        <span data-audio-val="musicVolume">${t('common.percent', { pct: musicPct })}</span>
      </span>
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        value="${musicPct}"
        data-audio-slider="musicVolume"
      />
    </label>
    <label class="audio-slider-row">
      <span class="audio-slider-label">
        <span>${t('hud.audio.ambience')}</span>
        <span data-audio-val="ambientVolume">${t('common.percent', { pct: ambientPct })}</span>
      </span>
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        value="${ambientPct}"
        data-audio-slider="ambientVolume"
      />
    </label>
  `;
}

function renderAudioControlsHtml(
  prefs: AudioPrefs,
  popoverOpen: boolean
): string {
  const effectiveMuted = prefs.muted || prefs.masterVolume <= 0.001;
  const muteAria = effectiveMuted ? t('hud.audio.unmuteAria') : t('hud.audio.muteAria');

  return `
    <div class="audio-control-group">
      <button
        data-action="toggle-audio-mute"
        class="audio-mute-btn ${effectiveMuted ? 'btn-active' : ''}"
        title="${t('hud.audio.muteTitle', { label: muteAria })}"
        aria-label="${muteAria}"
      >${effectiveMuted ? '🔇' : '🔊'}</button>
      <button
        data-action="toggle-audio-popover"
        class="audio-chevron-btn ${popoverOpen ? 'btn-active' : ''}"
        title="${t('hud.audio.settingsAria')}"
        aria-label="${t('hud.audio.settingsAria')}"
        aria-expanded="${popoverOpen}"
      >▾</button>
      ${
        popoverOpen
          ? `
            <div class="audio-popover" role="group" aria-label="${t('hud.audio.groupAria')}">
              <div class="audio-popover-title">${t('hud.audio.title')}</div>
              ${renderAudioSlidersHtml(prefs)}
            </div>
          `
          : ''
      }
    </div>
  `;
}

export function renderTopRightHudHtml(
  state: GameState,
  lastAutosaveLabel: string,
  audioPrefs: AudioPrefs = DEFAULT_AUDIO_PREFS,
  audioPopoverOpen = false,
  options?: TopRightHudOptions
): string {
  if (state.phase === 'title') return '';

  const compact = options?.compact ?? false;
  const mobileMenuOpen = options?.mobileMenuOpen ?? false;
  const effectiveMuted = audioPrefs.muted || audioPrefs.masterVolume <= 0.001;

  if (compact) {
    const muteAria = effectiveMuted ? t('hud.audio.unmuteAria') : t('hud.audio.muteAria');
    const audioMenuSection = `
      <div class="mobile-menu-section">
        <div class="mobile-menu-audio-header">
          <span class="audio-popover-title" style="border:none;padding:0;">${t('hud.audio.title')}</span>
          <button
            data-action="toggle-audio-mute"
            class="${effectiveMuted ? 'btn-active' : ''}"
            aria-label="${muteAria}"
          >${effectiveMuted ? t('hud.audio.mutedLabel') : t('hud.audio.soundOnLabel')}</button>
        </div>
        ${renderAudioSlidersHtml(audioPrefs)}
      </div>
    `;

    if (state.phase === 'intro') {
      return `
        <div class="control-row mobile-top-row">
          <button data-action="intro-emergency-exit" class="btn-danger mobile-intro-exit" title="${t('hud.intro.scrambleTitle')}">
            ${t('hud.intro.scrambleBtn')}
          </button>
          <div class="mobile-menu-group">
            <button
              data-action="toggle-mobile-menu"
              class="mobile-menu-btn ${mobileMenuOpen ? 'btn-active' : ''}"
              aria-label="${t('hud.menu.openAria')}"
              aria-expanded="${mobileMenuOpen}"
            >☰</button>
            ${
              mobileMenuOpen
                ? `
                  <div class="mobile-menu-popover" role="menu" aria-label="${t('hud.menu.groupAria')}">
                    <div class="mobile-menu-actions">
                      <button data-action="toggle-devtools" title="${t('hud.menu.forgeTitle')}">${t('hud.menu.forge')}<span class="hotkey-hint">${t('hud.menu.hotkey')}</span></button>
                      <button data-action="export-save">${t('hud.menu.exportJson')}</button>
                      <button data-action="import-save">${t('hud.menu.importJson')}</button>
                    </div>
                    ${audioMenuSection}
                  </div>
                `
                : ''
            }
          </div>
        </div>
      `;
    }

    const dayTick = state.tick % TICKS_PER_DAY;
    const dayPct = Math.floor((dayTick / TICKS_PER_DAY) * 100);
    const tipsOn = state.tutorial?.enabled ?? false;

    return `
      <div class="control-row mobile-top-row">
        <span class="badge mobile-day-badge ${state.speed === 0 ? 'badge-neg' : ''}" title="${t('hud.time.dayTitle', { day: state.day, pct: dayPct })}">
          ${t('hud.time.dayCompact', { day: state.day, pct: dayPct, paused: state.speed === 0 ? ' • ⏸' : '' })}
        </span>
        <button data-action="set-speed" data-speed="0" class="mobile-icon-btn ${state.speed === 0 ? 'btn-active' : ''}" aria-label="${t('hud.time.pauseAria')}">⏸</button>
        <button data-action="set-speed" data-speed="1" class="mobile-icon-btn ${state.speed === 1 ? 'btn-active' : ''}" aria-label="${t('hud.time.speed1Aria')}">${t('hud.time.speed1Label')}</button>
        <button data-action="set-speed" data-speed="2" class="mobile-icon-btn ${state.speed === 2 ? 'btn-active' : ''}" aria-label="${t('hud.time.speed2Aria')}">${t('hud.time.speed2Label')}</button>
        <button data-action="toggle-view" class="btn-teal mobile-view-btn" aria-label="${state.activeView === 'cave' ? t('hud.time.worldMapAria') : t('hud.time.caveViewAria')}">
          ${state.activeView === 'cave' ? `🗺<span class="btn-label-wide">${t('hud.time.worldShort')}</span>` : `⛰<span class="btn-label-wide">${t('hud.time.caveShort')}</span>`}
        </button>
        <button data-action="fit-camera" class="mobile-icon-btn" title="${t('hud.time.fitCameraTitle')}" aria-label="${t('hud.time.fitCameraTitle')}">⌖</button>
        <div class="mobile-menu-group">
          <button
            data-action="toggle-mobile-menu"
            class="mobile-menu-btn ${mobileMenuOpen ? 'btn-active' : ''}"
            aria-label="${t('hud.menu.openAria')}"
            aria-expanded="${mobileMenuOpen}"
          >☰</button>
          ${
            mobileMenuOpen
              ? `
                <div class="mobile-menu-popover" role="menu" aria-label="${t('hud.menu.groupAria')}">
                  <div class="mobile-menu-actions">
                    <button
                      data-action="toggle-tutorial"
                      class="${tipsOn ? 'btn-active' : ''}"
                      title="${t('hud.menu.tipsTitle')}"
                    >${t('hud.menu.tipsToggle', { state: tipsOn ? t('common.on') : t('common.offUpper') })}</button>
                    <button data-action="toggle-devtools" title="${t('hud.menu.forgeTitle')}">${t('hud.menu.forge')}<span class="hotkey-hint">${t('hud.menu.hotkey')}</span></button>
                    <button data-action="export-save">${t('hud.menu.exportSave')}</button>
                    <button data-action="import-save">${t('hud.menu.importSave')}</button>
                  </div>
                  <div class="small-note mobile-autosave-note">${t('hud.menu.autosave', { label: lastAutosaveLabel })}</div>
                  ${audioMenuSection}
                </div>
              `
              : ''
          }
        </div>
      </div>
    `;
  }

  const audioControlsHtml = renderAudioControlsHtml(audioPrefs, audioPopoverOpen);

  if (state.phase === 'intro') {
    return `
      <div class="control-row">
        <button data-action="intro-emergency-exit" class="btn-danger" title="${t('hud.intro.scrambleTitle')}">
          ${t('hud.intro.scrambleBtn')}
        </button>
        <button data-action="export-save">${t('hud.menu.exportJson')}</button>
        <button data-action="import-save">${t('hud.menu.importJson')}</button>
        <button data-action="toggle-devtools" title="${t('hud.menu.forgeTitleHotkey')}">${t('hud.menu.forge')}<span class="hotkey-hint">${t('hud.menu.hotkey')}</span></button>
        ${audioControlsHtml}
      </div>
    `;
  }

  const dayTick = state.tick % TICKS_PER_DAY;
  const dayPct = Math.floor((dayTick / TICKS_PER_DAY) * 100);
  const tipsOn = state.tutorial?.enabled ?? false;

  return `
    <div class="control-row">
      <span class="badge ${state.speed === 0 ? 'badge-neg' : ''}" title="${t('hud.time.dayFullTitle', { pct: dayPct, day: state.day })}">
        ${t('hud.time.dayFull', { day: state.day, pct: dayPct, paused: state.speed === 0 ? t('hud.time.pausedSuffix') : '' })}
      </span>
      <button data-action="set-speed" data-speed="0" class="${state.speed === 0 ? 'btn-active' : ''}">⏸</button>
      <button data-action="set-speed" data-speed="1" class="${state.speed === 1 ? 'btn-active' : ''}">${t('hud.time.speed1Label')}</button>
      <button data-action="set-speed" data-speed="2" class="${state.speed === 2 ? 'btn-active' : ''}">${t('hud.time.speed2Label')}</button>
      <button data-action="toggle-view" class="btn-teal">
        ${state.activeView === 'cave' ? t('hud.time.worldMap') : t('hud.time.caveView')}
      </button>
      <button data-action="fit-camera" title="${t('hud.time.fitCameraTitle')}">⌖</button>
      <button
        data-action="toggle-tutorial"
        class="${tipsOn ? 'btn-active' : ''}"
        title="${t('hud.menu.tipsTitle')}"
      >${t('hud.menu.tipsBtn')}</button>
      <button data-action="toggle-devtools" title="${t('hud.menu.forgeTitleHotkey')}">${t('hud.menu.forge')}<span class="hotkey-hint">${t('hud.menu.hotkey')}</span></button>
      ${audioControlsHtml}
    </div>
    <div class="control-row">
      <span class="small-note">${t('hud.menu.autosave', { label: lastAutosaveLabel })}</span>
      <button data-action="export-save">${t('hud.menu.exportSave')}</button>
      <button data-action="import-save">${t('hud.menu.importSave')}</button>
    </div>
  `;
}
