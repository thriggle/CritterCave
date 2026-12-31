import { AudioPrefs, DEFAULT_AUDIO_PREFS } from '../audio/audioManager';
import { TICKS_PER_DAY } from '../data/constants';
import { INTRO_LOOT_CATALOG } from '../data/introMap';
import { NOTION_CATALOG, TABLET_CATALOG } from '../data/progression';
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
        : 'Sacred Starter Egg (0 slots)';
    const title =
      intro.setting === 'fallen_cave'
        ? `Collapsing Warren Escape • Gen ${state.lineage.generation}`
        : 'The Burning Village • Tactical Escape';

    if (compact) {
      const shortTitle =
        intro.setting === 'fallen_cave' ? `Escape G${state.lineage.generation}` : 'Village Escape';
      return `
        <button
          type="button"
          class="resource-summary-bar"
          data-action="toggle-resource-popover"
          aria-expanded="${resourcePopoverOpen}"
          aria-label="Toggle escape details"
        >
          <span class="resource-chip cave-title">${shortTitle}</span>
          <span class="badge ${turnsLeft <= 2 ? 'badge-danger' : 'badge-neg'}">T ${turnsLeft}/${intro.maxTurns}</span>
          <span class="badge">Slots ${intro.usedSlots}/${intro.carryCapacity}</span>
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
              <div class="resource-popover" role="region" aria-label="Escape status details">
                <div class="hud-title-row">
                  <span class="cave-title">${title}</span>
                  <span class="badge ${turnsLeft <= 2 ? 'badge-danger' : 'badge-neg'}">
                    Turns Left: ${turnsLeft} / ${intro.maxTurns}
                  </span>
                  <span class="badge">
                    Carry Slots: ${intro.usedSlots} / ${intro.carryCapacity}
                  </span>
                  ${
                    intro.rescuedCritters > 0
                      ? `<span class="badge badge-pos">+${intro.rescuedCritters} Rescued Companion</span>`
                      : ''
                  }
                </div>
                <div class="small-note" style="margin-bottom:4px;">
                  <strong>Carrying:</strong> ${itemsText}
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
          Turns Left: ${turnsLeft} / ${intro.maxTurns}
        </span>
        <span class="badge">
          Carry Slots: ${intro.usedSlots} / ${intro.carryCapacity}
        </span>
        ${
          intro.rescuedCritters > 0
            ? `<span class="badge badge-pos">+${intro.rescuedCritters} Rescued Companion</span>`
            : ''
        }
      </div>
      <div class="small-note" style="margin-bottom:4px;">
        <strong>Carrying:</strong> ${itemsText}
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
            ? "Shaman is actively pondering in the Workshop (click to open Shaman's Mind)"
            : "Staff a Shaman in a Shaman's Workshop to advance this Idea"
        }"
      >
        🧠 ${isProgressing ? 'Pondering' : 'Idea Queued'}: ${ideaDef?.name ?? leadIdea.defId} (${ideaPct}%)${extraCount}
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
          title="Click to open Shaman's Mind"
        >
          📜 Decoding: ${tDef?.name ?? tid} (${pct}%)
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
            title="Your Shaman has candidate Notions ready to ponder in the Workshop — click to choose!"
          >
            💭 ${contemplation.shamanName}: ${count} Notion${count === 1 ? '' : 's'} Ready — Choose
          </button>
        `;
      }
    }
  }

  const reserveDays = cave.foodReserveDays ?? 0;
  const reserveLabel = reserveDays >= 25 ? '25d+' : `${reserveDays.toFixed(1)}d`;
  const raidThreat = calculateCaveRaidThreat(cave);
  const activeRaid = Object.values(state.raids ?? {}).find((r) => r.caveId === cave.id);
  let raidBannerHtml = '';
  if (activeRaid) {
    const canParley = getRaidParleyOptions(state, activeRaid).length > 0;
    const aliveCount = activeRaid.raiders.filter((r) => r.hp > 0).length;
    const countdown =
      activeRaid.phase === 'warning'
        ? ` • ${Math.max(1, Math.ceil(activeRaid.warningTicksRemaining / 10))}s`
        : ` • ${activeRaid.phase.toUpperCase()}`;
    raidBannerHtml = `
      <div class="section-card" style="margin-top:6px;border-color:rgba(235,94,85,0.75);background:rgba(130,35,30,0.38);padding:6px 8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-weight:700;color:#ffd0cc;font-size:12px;">
            🚨 ${activeRaid.phase === 'warning' ? 'INCOMING' : 'RAID'}: ${aliveCount} ${activeRaid.label}${countdown}
          </span>
          <div style="display:flex;gap:4px;">
            <button data-action="rally-defenders" class="btn-danger" style="padding:2px 8px;font-size:11px;">🛡 Rally Defenders</button>
            ${
              canParley
                ? `<button data-action="open-raid-parley" data-raid-id="${activeRaid.id}" class="btn-primary" style="padding:2px 8px;font-size:11px;">💬 Parley</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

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
        aria-label="Toggle full resource breakdown"
      >
        <span class="resource-chip">
          <span class="stat-label">Food</span>
          <span class="stat-val">${totalFood}</span>
          <span class="badge ${netDelta >= 0 ? 'badge-pos' : 'badge-neg'} resource-delta">${compactDelta}/d</span>
        </span>
        <span class="resource-chip">
          <span class="stat-label">Pop</span>
          <span class="stat-val">${critters.length}/${beds}</span>
        </span>
        <span class="resource-chip">
          <span class="stat-label">Mat</span>
          <span class="stat-val">${totalMat}</span>
        </span>
        <span class="resource-chip">
          <span class="stat-label">Thr</span>
          <span class="stat-val" style="color:${threatColor}">${raidThreat}</span>
        </span>
        ${hasAlert ? `<span class="resource-alert-dot ${starvingCount > 0 ? 'danger' : ''}" aria-hidden="true"></span>` : ''}
        <span class="resource-chevron" aria-hidden="true">${resourcePopoverOpen ? '▴' : '▾'}</span>
      </button>
      ${
        resourcePopoverOpen
          ? `
            <div class="resource-popover" role="region" aria-label="Resource breakdown">
              <div class="hud-title-row">
                <span class="cave-title">${cave.name}</span>
                <span class="badge ${netDelta >= 0 ? 'badge-pos' : 'badge-neg'}">
                  Food ${deltaSign}/d • ${reserveLabel} left
                </span>
                ${ponderingBadgeHtml}
                ${
                  looseFood > 0
                    ? `<span class="badge badge-neg">${looseFood} Unstored Food</span>`
                    : ''
                }
                ${
                  starvingCount > 0
                    ? `<span class="badge badge-danger">⚠ ${starvingCount} Starving!</span>`
                    : ''
                }
              </div>
              <div class="hud-stats-grid">
                <div class="stat-chip">
                  <span class="stat-label">Food:</span>
                  <span class="stat-val">${totalFood}</span>
                  <span class="muted">(${grubs}g ${berries}b ${meat}m${sweetroot > 0 ? ` ${sweetroot}h` : ''})</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Pop / Beds:</span>
                  <span class="stat-val">${critters.length} / ${beds}</span>
                  <span class="muted">(${eggCount} Eggs)</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Bulk:</span>
                  <span class="stat-val">${Math.floor(cave.storageUsedBulk)} / ${cave.storageCapBulk}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Materials:</span>
                  <span class="stat-val">${totalMat}</span>
                  <span class="muted">(Stn ${stone} • Wd ${wood} • Cly ${clay}${vines > 0 ? ` • Vin ${vines}` : ''})</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Treasure:</span>
                  <span class="stat-val">${totalTrs}</span>
                  <span class="muted">(Cu ${copper} • Au ${gold})</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Vis:</span>
                  <span class="stat-val">${cave.metrics.visibility}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Wealth:</span>
                  <span class="stat-val">${cave.metrics.wealth}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Rep:</span>
                  <span class="stat-val">${cave.metrics.reputation}</span>
                </div>
                <div class="stat-chip">
                  <span class="stat-label">Threat:</span>
                  <span class="stat-val" style="color:${threatColor}">${raidThreat}</span>
                  <span class="muted">${cave.revealedToOutsiders ? '(Seen)' : '(Hidden)'}</span>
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
      <span class="badge ${netDelta >= 0 ? 'badge-pos' : 'badge-neg'}" title="Remaining food reserve at current colony consumption: ${reserveLabel}">
        Food ${deltaSign}/d • ${reserveLabel} left
      </span>
      ${ponderingBadgeHtml}
      ${
        looseFood > 0
          ? `<span class="badge badge-neg" title="Unstored floor food slowly spoils!">${looseFood} Unstored Food</span>`
          : ''
      }
      ${
        starvingCount > 0
          ? `<span class="badge badge-danger">⚠ ${starvingCount} Starving!</span>`
          : ''
      }
    </div>
    <div class="hud-stats-grid">
      <div class="stat-chip" title="Grubs: ${grubs} | Berries: ${berries} | Meat: ${meat} | Sweetroot: ${sweetroot}">
        <span class="stat-label">Food:</span>
        <span class="stat-val">${totalFood}</span>
        <span class="muted">(${grubs}g ${berries}b ${meat}m${sweetroot > 0 ? ` ${sweetroot}h` : ''})</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">Pop / Beds:</span>
        <span class="stat-val">${critters.length} / ${beds}</span>
        <span class="muted">(${eggCount} Eggs)</span>
      </div>
      <div class="stat-chip" title="Bulk storage used across all Caches, Stashes, Hordes, and Armories">
        <span class="stat-label">Bulk:</span>
        <span class="stat-val">${Math.floor(cave.storageUsedBulk)} / ${cave.storageCapBulk}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">Materials:</span>
        <span class="stat-val">${totalMat}</span>
        <span class="muted">(Stn ${stone} • Wd ${wood} • Cly ${clay}${vines > 0 ? ` • Vin ${vines}` : ''})</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">Treasure:</span>
        <span class="stat-val">${totalTrs}</span>
        <span class="muted">(Cu ${copper} • Au ${gold})</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">Vis:</span>
        <span class="stat-val">${cave.metrics.visibility}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">Wealth:</span>
        <span class="stat-val">${cave.metrics.wealth}</span>
      </div>
      <div class="stat-chip">
        <span class="stat-label">Rep:</span>
        <span class="stat-val">${cave.metrics.reputation}</span>
      </div>
      <div class="stat-chip" title="${cave.revealedToOutsiders ? 'Warren location is known to outsiders! Raids possible when Pop ≥ 4 and Threat ≥ 15.' : 'Hidden from outsiders — no random raids yet.'}">
        <span class="stat-label">Threat:</span>
        <span class="stat-val" style="color:${cave.revealedToOutsiders && raidThreat >= 15 ? '#ff9f80' : '#a8e6c1'}">${raidThreat}</span>
        <span class="muted">${cave.revealedToOutsiders ? '(Seen)' : '(Hidden)'}</span>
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
        <span>Master</span>
        <span data-audio-val="masterVolume">${masterPct}%</span>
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
        <span>Music</span>
        <span data-audio-val="musicVolume">${musicPct}%</span>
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
        <span>Ambience</span>
        <span data-audio-val="ambientVolume">${ambientPct}%</span>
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

  return `
    <div class="audio-control-group">
      <button
        data-action="toggle-audio-mute"
        class="audio-mute-btn ${effectiveMuted ? 'btn-active' : ''}"
        title="${effectiveMuted ? 'Unmute audio' : 'Mute audio'} (right-click for volume)"
        aria-label="${effectiveMuted ? 'Unmute audio' : 'Mute audio'}"
      >${effectiveMuted ? '🔇' : '🔊'}</button>
      <button
        data-action="toggle-audio-popover"
        class="audio-chevron-btn ${popoverOpen ? 'btn-active' : ''}"
        title="Audio volume settings"
        aria-label="Audio volume settings"
        aria-expanded="${popoverOpen}"
      >▾</button>
      ${
        popoverOpen
          ? `
            <div class="audio-popover" role="group" aria-label="Audio volume controls">
              <div class="audio-popover-title">Audio Levels</div>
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
    const audioMenuSection = `
      <div class="mobile-menu-section">
        <div class="mobile-menu-audio-header">
          <span class="audio-popover-title" style="border:none;padding:0;">Audio Levels</span>
          <button
            data-action="toggle-audio-mute"
            class="${effectiveMuted ? 'btn-active' : ''}"
            aria-label="${effectiveMuted ? 'Unmute audio' : 'Mute audio'}"
          >${effectiveMuted ? '🔇 Muted' : '🔊 Sound On'}</button>
        </div>
        ${renderAudioSlidersHtml(audioPrefs)}
      </div>
    `;

    if (state.phase === 'intro') {
      return `
        <div class="control-row mobile-top-row">
          <button data-action="intro-emergency-exit" class="btn-danger mobile-intro-exit" title="Scramble out immediately (drops 1 item & singes health)">
            Scramble Escape Now
          </button>
          <div class="mobile-menu-group">
            <button
              data-action="toggle-mobile-menu"
              class="mobile-menu-btn ${mobileMenuOpen ? 'btn-active' : ''}"
              aria-label="Open menu"
              aria-expanded="${mobileMenuOpen}"
            >☰</button>
            ${
              mobileMenuOpen
                ? `
                  <div class="mobile-menu-popover" role="menu" aria-label="Game menu">
                    <div class="mobile-menu-actions">
                      <button data-action="toggle-devtools" title="Toggle Critter Forge Developer Toolkit">🛠 Forge<span class="hotkey-hint"> (F9)</span></button>
                      <button data-action="export-save">Export .json</button>
                      <button data-action="import-save">Import .json</button>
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
        <span class="badge mobile-day-badge ${state.speed === 0 ? 'badge-neg' : ''}" title="Day ${state.day} (${dayPct}%)">
          D${state.day} ${dayPct}%${state.speed === 0 ? ' • ⏸' : ''}
        </span>
        <button data-action="set-speed" data-speed="0" class="mobile-icon-btn ${state.speed === 0 ? 'btn-active' : ''}" aria-label="Pause">⏸</button>
        <button data-action="set-speed" data-speed="1" class="mobile-icon-btn ${state.speed === 1 ? 'btn-active' : ''}" aria-label="1x speed">1x</button>
        <button data-action="set-speed" data-speed="2" class="mobile-icon-btn ${state.speed === 2 ? 'btn-active' : ''}" aria-label="2x speed">2x</button>
        <button data-action="toggle-view" class="btn-teal mobile-view-btn" aria-label="${state.activeView === 'cave' ? 'World Map' : 'Cave View'}">
          ${state.activeView === 'cave' ? '🗺<span class="btn-label-wide"> World</span>' : '⛰<span class="btn-label-wide"> Cave</span>'}
        </button>
        <button data-action="fit-camera" class="mobile-icon-btn" title="Re-center camera" aria-label="Re-center camera">⌖</button>
        <div class="mobile-menu-group">
          <button
            data-action="toggle-mobile-menu"
            class="mobile-menu-btn ${mobileMenuOpen ? 'btn-active' : ''}"
            aria-label="Open menu"
            aria-expanded="${mobileMenuOpen}"
          >☰</button>
          ${
            mobileMenuOpen
              ? `
                <div class="mobile-menu-popover" role="menu" aria-label="Game menu">
                  <div class="mobile-menu-actions">
                    <button
                      data-action="toggle-tutorial"
                      class="${tipsOn ? 'btn-active' : ''}"
                      title="Toggle guided tutorial milestone prompts"
                    >📖 Tips: ${tipsOn ? 'ON' : 'OFF'}</button>
                    <button data-action="toggle-devtools" title="Toggle Critter Forge Developer Toolkit">🛠 Forge<span class="hotkey-hint"> (F9)</span></button>
                    <button data-action="export-save">Export Save</button>
                    <button data-action="import-save">Import Save</button>
                  </div>
                  <div class="small-note mobile-autosave-note">Autosave: ${lastAutosaveLabel}</div>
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
        <button data-action="intro-emergency-exit" class="btn-danger" title="Scramble out immediately (drops 1 item & singes health)">
          Scramble Escape Now
        </button>
        <button data-action="export-save">Export .json</button>
        <button data-action="import-save">Import .json</button>
        <button data-action="toggle-devtools" title="Toggle Critter Forge Developer Toolkit (F9)">🛠 Forge<span class="hotkey-hint"> (F9)</span></button>
        ${audioControlsHtml}
      </div>
    `;
  }

  const dayTick = state.tick % TICKS_PER_DAY;
  const dayPct = Math.floor((dayTick / TICKS_PER_DAY) * 100);
  const tipsOn = state.tutorial?.enabled ?? false;

  return `
    <div class="control-row">
      <span class="badge ${state.speed === 0 ? 'badge-neg' : ''}" title="1 Day = 1200 ticks (${dayPct}% through Day ${state.day})">
        Day ${state.day} (${dayPct}%)${state.speed === 0 ? ' • PAUSED' : ''}
      </span>
      <button data-action="set-speed" data-speed="0" class="${state.speed === 0 ? 'btn-active' : ''}">⏸</button>
      <button data-action="set-speed" data-speed="1" class="${state.speed === 1 ? 'btn-active' : ''}">1x</button>
      <button data-action="set-speed" data-speed="2" class="${state.speed === 2 ? 'btn-active' : ''}">2x</button>
      <button data-action="toggle-view" class="btn-teal">
        ${state.activeView === 'cave' ? '🗺 World Map' : '⛰ Cave View'}
      </button>
      <button data-action="fit-camera" title="Re-center camera">⌖</button>
      <button
        data-action="toggle-tutorial"
        class="${tipsOn ? 'btn-active' : ''}"
        title="Toggle guided tutorial milestone prompts"
      >📖 Tips</button>
      <button data-action="toggle-devtools" title="Toggle Critter Forge Developer Toolkit (F9)">🛠 Forge<span class="hotkey-hint"> (F9)</span></button>
      ${audioControlsHtml}
    </div>
    <div class="control-row">
      <span class="small-note">Autosave: ${lastAutosaveLabel}</span>
      <button data-action="export-save">Export Save</button>
      <button data-action="import-save">Import Save</button>
    </div>
  `;
}
