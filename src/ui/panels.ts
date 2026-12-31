import { DEFAULT_MAX_NOTIONS, NOTION_TRANSFER_TICKS } from '../data/constants';
import { INCUBATION_RULE_DEFS, IncubationRuleDef } from '../data/incubation';
import { FACT_CATALOG, NOTION_CATALOG, TABLET_CATALOG } from '../data/progression';
import { getVisualSpec } from '../data/visuals';
import {
  buildCaveJobBoard,
  calculateCaveFoodReserve,
  ensureCritterJobDuties
} from '../sim/jobs';
import { isMentallyGifted } from '../sim/stats';
import {
  ALL_FORAGE_CATEGORIES,
  ALL_JOB_DUTIES,
  GameState,
  JOB_DUTY_META
} from '../types/state';

export type ActiveBottomModal = 'none' | 'mind' | 'missions' | 'roster' | 'log';

function formatIncubationRuleHints(rule: IncubationRuleDef, unlockedFacts: string[]): string[] {
  const hints: string[] = [];
  if (rule.requiredFact) {
    const unlocked = unlockedFacts.includes(rule.requiredFact);
    const factName = FACT_CATALOG[rule.requiredFact]?.name ?? rule.requiredFact;
    hints.push(`${unlocked ? '✓' : '🔒'} ${factName}`);
  }
  if (rule.minHeatTicks !== undefined) {
    hints.push(`Heat ≥ ${rule.minHeatTicks}t`);
  }
  if (rule.maxHeatTicks !== undefined) {
    hints.push(`Heat ≤ ${rule.maxHeatTicks}t`);
  }
  if (rule.maxLightTicks !== undefined) {
    hints.push(`Light ≤ ${rule.maxLightTicks}t`);
  }
  if (rule.minMaterials) {
    for (const [mat, ticks] of Object.entries(rule.minMaterials)) {
      if (ticks !== undefined && ticks > 0) {
        hints.push(`Mat:${mat} ≥ ${ticks}t`);
      }
    }
  }
  if (rule.minElemental) {
    for (const [elem, ticks] of Object.entries(rule.minElemental)) {
      if (ticks !== undefined && ticks > 0) {
        hints.push(`${elem.toUpperCase()} ≥ ${ticks}t`);
      }
    }
  }
  if (rule.minDietTags) {
    for (const [tag, meals] of Object.entries(rule.minDietTags)) {
      if (meals !== undefined && meals > 0) {
        hints.push(`Diet:${tag} ≥ ${meals}`);
      }
    }
  }
  if (hints.length === 0) {
    hints.push('Balanced / Default Nursery Climate');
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
        🧠 Shaman's Mind (${notionCount} Notions${ideaCount > 0 ? ` • ${ideaCount} Ideas` : ''} • ${state.progression.facts.length} Facts)
      </button>
      <button data-action="toggle-modal" data-modal="missions" class="${activeModal === 'missions' ? 'btn-active' : ''}">
        🌿 Foraging (${missionCount} Active)
      </button>
      <button data-action="toggle-modal" data-modal="roster" class="${activeModal === 'roster' ? 'btn-active' : ''}">
        🦎 Critter Roster (${critterCount})
      </button>
      <button data-action="toggle-modal" data-modal="log" class="${activeModal === 'log' ? 'btn-active' : ''}">
        📜 Chronicle
      </button>
    </div>
    <div
      class="log-ticker"
      ${latestLog ? `data-action="open-latest-log" data-log-id="${latestLog.id}" style="cursor:pointer;" title="Click to inspect this Chronicle entry"` : ''}
    >
      ${latestLog ? `[Day ${latestLog.day}] ${latestLog.text}` : ''}
    </div>
  `;
}

export function renderSystemModalHtml(
  state: GameState,
  activeModal: ActiveBottomModal,
  lastActionError: string | null = null,
  selectedLogId: string | null = null
): string {
  if (state.phase !== 'playing' || activeModal === 'none') return '';

  const closeBtn = `<button data-action="toggle-modal" data-modal="none">✕ Close</button>`;
  const errorBanner = lastActionError
    ? `<div class="section-card" style="border-color:rgba(235,94,85,0.65);color:#ffc2be;font-size:12px;margin-bottom:10px;">
        ${lastActionError}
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
        ? '💭 Reflected'
        : source === 'imagination'
          ? '✨ Imagined'
          : '👁 Observed';

    const shamanNotionsHtml =
      livingShamans.length === 0
        ? `<div class="section-card"><div class="small-note">No living Shaman available to hold contemplation notions.</div></div>`
        : livingShamans
            .map((shaman) => {
              const sNotions = shaman.notions ?? [];
              const maxSlots = shaman.maxNotions ?? DEFAULT_MAX_NOTIONS;
              const cardsHtml =
                sNotions.length === 0
                  ? `<div class="small-note">No notions held yet. Other critters will convey sparked notions here when a Shaman's Workshop is built.</div>`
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
                          ? `Unlocks: <strong>${targetFact.name}</strong>`
                          : `Unlocks: <strong>Untested Hunch (Sift in Workshop)</strong>`;
                        return `
                          <div class="section-card" style="margin-top:6px;">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                              <span style="font-weight:700;color:#ffe29a;">${def?.name ?? n.defId}</span>
                              <span class="badge">${sourceBadge} • ${def?.ponderTicks ?? 300}t</span>
                            </div>
                            <div class="small-note">${def?.description ?? ''}</div>
                            <div class="small-note" style="color:#c8f0be;">
                              ${outcomeText}${sparker && sparker.id !== shaman.id ? ` • ${sparker.name}` : ''}
                            </div>
                            <div class="control-row" style="margin-top:2px;gap:6px;">
                              <button
                                data-action="ponder-notion"
                                data-shaman-id="${shaman.id}"
                                data-notion-id="${n.id}"
                                class="btn-primary"
                              >
                                Ponder in Workshop
                              </button>
                              <button
                                data-action="dismiss-notion"
                                data-shaman-id="${shaman.id}"
                                data-notion-id="${n.id}"
                              >
                                Dismiss
                              </button>
                            </div>
                          </div>
                        `;
                      })
                      .join('');
              return `
                <div class="section-card" style="border-color:rgba(240,190,99,0.35);">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span style="font-weight:700;color:#ffdca3;">${shaman.name}</span>
                    <span class="badge ${sNotions.length >= maxSlots ? 'badge-neg' : 'badge-pos'}">${sNotions.length} / ${maxSlots} slots</span>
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
        ? `<div class="section-card"><div class="small-note">No non-Shaman critters are currently holding unreported notions.</div></div>`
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
                    ? `<span class="badge badge-pos" style="font-size:10px;">En route to ${targetShaman?.name ?? 'Shaman'}${transfer.progressTicks > 0 ? ` (${transfer.progressTicks}/${NOTION_TRANSFER_TICKS})` : ''}</span>`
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
                    <span style="font-weight:700;color:#cfe0f5;">${critter.name}</span>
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
                ? "No Shaman staffed in Shaman's Workshop!"
                : "No Shaman's Workshop built yet!"
            }
          </div>
          <div class="small-note" style="color:#ffdcc0;">
            ${
              hasBuiltWorkshop
                ? "Select your Shaman's Workshop chamber and click '+ Worker' to assign your Shaman so Ideas & Tablets advance."
                : "Construct a Shaman's Workshop in a chamber slot and staff your Shaman to ponder Ideas and decode Draconic Tablets."
            }
          </div>
        </div>
      `
      : `
        <div class="section-card" style="border-color:rgba(136,217,123,0.4);margin-bottom:8px;">
          <div class="small-note" style="color:#a8f09c;">
            ✨ Shaman <strong>${staffedShaman.name}</strong> is staffing the Workshop.
          </div>
        </div>
      `;

    const activeIdeaEntries = Object.entries(state.progression.activeIdeas);
    const activeIdeasHtml =
      activeIdeaEntries.length === 0
        ? `<div class="section-card"><div class="small-note">No active Ideas in the Workshop. Promote a Sparked Notion from Column 1 to begin pondering!</div></div>`
        : activeIdeaEntries
            .map(([ideaId, idea]) => {
              const def = NOTION_CATALOG[idea.defId];
              const targetFact =
                def && !def.isFlawed && def.unlocksFactId
                  ? FACT_CATALOG[def.unlocksFactId]
                  : undefined;
              const req = Math.max(1, idea.requiredProgress || def?.ponderTicks || 100);
              const pct = Math.min(100, Math.floor((idea.progress / req) * 100));
              const unlockLabel = targetFact
                ? `Unlocks <strong>${targetFact.name}</strong>`
                : `Testing hunch (${def?.primaryDomain ?? 'arcane'} insight)`;
              return `
                <div class="section-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span style="font-weight:700;color:#ffe29a;">${def?.name ?? idea.defId}</span>
                    <span class="badge ${staffedShaman ? 'badge-pos' : 'badge-neg'}">${pct}%</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill" style="width:${pct}%"></div>
                  </div>
                  <div class="small-note">
                    Progress: ${Math.floor(idea.progress)} / ${req} • ${unlockLabel} (${ideaId})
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
        ? `<div class="section-card"><div class="small-note">No Draconic Tablets in the cave yet.</div></div>`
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
                      ${isDecoded ? '✓ Decoded' : `${pct}%`}
                    </span>
                  </div>
                  <div class="small-note">${tabDef?.description ?? 'Ancient basalt tablet etched in Draconic runes.'}</div>
                  <div class="progress-track">
                    <div class="progress-fill" style="background:#72dec2;width:${isDecoded ? 100 : pct}%"></div>
                  </div>
                  <div class="small-note">
                    Reveals: <strong>${unlockedFact?.name ?? tabDef?.unlocksFactId ?? 'Draconic Lore'}</strong>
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
                          ${isDecodingSelected ? '📜 Decoding in Workshop...' : 'Decode in Workshop'}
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
              ${isAncestral ? `<span class="badge badge-pos">✨ Ancestral</span>` : ''}
            </div>
            <div class="small-note">${def?.description ?? ''}</div>
          </div>
        `;
      })
      .join('');

    const hatcheryLoreHtml = INCUBATION_RULE_DEFS.map((rule) => {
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
    }).join('');

    const siftedIds = state.progression.siftedNotionIds ?? [];
    const siftedHtml =
      siftedIds.length === 0
        ? ''
        : `
          <div class="section-heading" style="margin:14px 0 8px;">Sifted Misconceptions (${siftedIds.length})</div>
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
                    <div class="small-note">${nDef?.flawedRefutation ?? 'Tested and disproved in the Shaman\'s Workshop.'}</div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3 style="margin:0;color:var(--accent-gold);">Shaman's Mind & Draconic Lore</h3>
        ${closeBtn}
      </div>
      ${errorBanner}
      <div class="three-col">
        <div>
          <div class="section-heading" style="margin-bottom:8px;">Shaman Notions (${totalShamanNotions})</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${shamanNotionsHtml}</div>
          <div class="section-heading" style="margin:14px 0 8px;">Unreported Critter Notions (${totalUnreportedNotions})</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${unreportedHtml}</div>
          ${siftedHtml}
        </div>
        <div>
          <div class="section-heading" style="margin-bottom:8px;">Active Ideas (${activeIdeaEntries.length})</div>
          ${workshopWarningHtml}
          <div style="display:flex;flex-direction:column;gap:8px;">${activeIdeasHtml}</div>
          <div class="section-heading" style="margin:14px 0 8px;">Draconic Tablets (${foundTablets.length} / ${totalTabletCount})</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${tabletsHtml}</div>
        </div>
        <div>
          <div class="section-heading" style="margin-bottom:8px;">Known Facts (${state.progression.facts.length})</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${factsHtml}</div>
          <div class="section-heading" style="margin:14px 0 8px;">Hatchery Lore & Archetypes</div>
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
      { val: 0, label: 'Off' },
      { val: 0.75, label: '< 0.75d (900t)' },
      { val: 1.25, label: '< 1.25d (1500t)' },
      { val: 2, label: '< 2.0d (2400t)' },
      { val: 3, label: '< 3.0d (3600t)' }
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

    const activeList = Object.values(state.missions)
      .filter((m) => !m.resolved)
      .map((m) => {
        const names = m.critterIds.map((id) => state.critters[id]?.name ?? id).join(', ');
        const pct = Math.min(
          100,
          Math.floor((m.elapsedTicks / Math.max(1, m.durationTicks)) * 100)
        );
        return `
          <div class="section-card">
            <div style="font-weight:700;">${names} — Foraging Bramblewood (${pct}% • ${m.encountersResolved} encounters)</div>
            <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join('');

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3 style="margin:0;color:var(--accent-gold);">Surface Foraging & Colony Food Reserve</h3>
        ${closeBtn}
      </div>
      ${errorBanner}
      <div class="section-card" style="margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
          <div style="font-weight:700;">Food Reserve: ${
            reserve.remainingDays >= 25
              ? '25+ Days'
              : `${reserve.remainingDays.toFixed(2)} Days (${reserve.remainingTicks} ticks)`
          }</div>
          <span class="badge">${reserve.totalEdibleMeals} meals • ${reserve.dailyConsumptionMeals}/day burn</span>
        </div>
        <div class="small-note">
          Free-Agent critters with <strong>🌿 Forage</strong> duty enabled automatically head out for food whenever remaining reserve drops below this threshold:
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">${threshBtns}</div>
      </div>
      <div class="section-card" style="margin-bottom:12px;">
        <div style="font-weight:700;">Bramblewood Fringe (Multi-Step Foraging)</div>
        <div class="small-note">
          Foragers face a series of wilderness encounters until their arms are full, bravery retreat HP is hit, or dusk falls. Observant critters skip off-filter spots; sending your <strong>Shaman</strong> lets you make choices directly!
        </div>
        <div class="section-heading" style="margin-top:4px;">Target Categories</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">${filterChips}</div>
        <div class="control-row" style="margin-top:6px;">
          <button data-action="dispatch-forage" class="btn-primary">
            🌿 Send Available Critter Foraging
          </button>
          <button data-action="toggle-shaman-autopilot" class="${cave?.shamanForageAutoPilot ? 'btn-active' : ''}">
            ${cave?.shamanForageAutoPilot ? '🤖 Shaman Auto-Pilot: ON' : '🧭 Shaman Interactive: ON'}
          </button>
        </div>
      </div>
      <div class="section-heading" style="margin-bottom:6px;">Active Foragers</div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${activeList || '<div class="small-note">No active expeditions right now.</div>'}
      </div>
    `;
  }

  if (activeModal === 'roster') {
    const cave = state.caves[state.activeCaveId];
    const openJobs = cave ? buildCaveJobBoard(state, cave) : [];
    const jobSummary =
      openJobs.length === 0
        ? 'No open station seats (idle critters sweep floor clutter & tend fires)'
        : openJobs
            .slice(0, 5)
            .map((j) => `${j.label} (${j.openSeats})`)
            .join(' • ');

    const rows = Object.values(state.critters)
      .filter((c) => c.needs.health > 0)
      .sort((a, b) => a.needs.hunger - b.needs.hunger)
      .map((c) => {
        const sexIcon = c.sex === 'male' ? '♂' : '♀';
        const giftedTag =
          c.role === 'worker' && isMentallyGifted(c).gifted
            ? ' ✨'
            : c.fertilized
              ? ' 🥚'
              : '';
        const duties = ensureCritterJobDuties(c);
        const modeHtml =
          c.role === 'hatchling'
            ? `<span class="muted" style="font-size:11px;">Growing (${Math.floor(c.growthProgress)}%)</span>`
            : c.assignment.pinned
              ? `<button data-action="set-critter-idle" data-critter-id="${c.id}" style="padding:2px 6px;font-size:10.5px;" title="Pinned manually — click to switch back to Auto (Job Board)">📌 Pinned</button>`
              : `<span class="badge badge-pos" style="font-size:10.5px;" title="Automatically polls the Colony Job Board">⚙ Auto</span>`;

        const dutiesHtml =
          c.role === 'hatchling'
            ? '<span class="muted" style="font-size:11px;">Juvenile</span>'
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
                    title="${meta.label} (${meta.primaryDomain}): ${on ? 'ON' : 'OFF'}"
                  >${meta.icon} ${meta.shortLabel}</button>`;
                }).join('')}
               </div>`;

        return `
        <tr>
          <td><strong>${c.name}</strong> <span class="muted">${sexIcon}${giftedTag}</span></td>
          <td>${c.role} (${c.archetype})</td>
          <td>${modeHtml}</td>
          <td>${dutiesHtml}</td>
          <td>${c.activity.replace('_', ' ')}</td>
          <td style="color:${c.needs.hunger < 25 ? '#ff7b73' : '#a8f09c'}">${Math.floor(c.needs.hunger)}%</td>
          <td>${Math.floor(c.needs.energy)}%</td>
          <td>${Math.floor(c.needs.health)}%</td>
          <td>
            <button data-action="focus-critter" data-critter-id="${c.id}">Inspect</button>
          </td>
        </tr>
      `;
      })
      .join('');

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;color:var(--accent-gold);">Critter Roster & Job Duty Preferences</h3>
        ${closeBtn}
      </div>
      ${errorBanner}
      <div class="section-card" style="margin-bottom:10px;">
        <div class="small-note">
          <strong>Colony Job Board:</strong> ${jobSummary}
        </div>
      </div>
      <table class="roster-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Role / Form</th>
            <th>Mode</th>
            <th>Allowed Job Duties (Click to Toggle)</th>
            <th>Activity</th>
            <th>Hunger</th>
            <th>Energy</th>
            <th>Health</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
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
      const detailLines = (det?.detail ?? `Logged on Day ${entry.day} (tick ${entry.tick}).`)
        .split('\n')
        .map((line) => `<div>${line}</div>`)
        .join('');

      const focusBtn = det?.focusEntity
        ? `<button
            data-action="focus-log-entity"
            data-entity-type="${det.focusEntity.type}"
            data-entity-id="${det.focusEntity.id}"
            class="btn-teal"
            style="padding:3px 9px;font-size:11px;"
          >📍 Focus ${det.focusEntity.label}</button>`
        : '';

      const modalBtn = det?.openModal
        ? `<button
            data-action="toggle-modal"
            data-modal="${det.openModal}"
            class="btn-primary"
            style="padding:3px 9px;font-size:11px;"
          >${
            det.openModal === 'mind'
              ? "🧠 Open Shaman's Mind"
              : det.openModal === 'missions'
                ? '🌿 Open Foraging'
                : '🦎 Open Roster'
          }</button>`
        : '';

      const expandedHtml = isExpanded
        ? `
          <div
            class="section-card"
            style="margin:6px 0 4px 14px;border-color:rgba(240,190,99,0.4);background:rgba(255,255,255,0.035);"
          >
            ${det?.title ? `<div style="font-weight:700;color:#ffe29a;font-size:12.5px;">${det.title}</div>` : ''}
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
            title="Click to ${isExpanded ? 'collapse' : 'view details'}"
          >
            <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${dotColor};margin-top:5px;flex-shrink:0;"></span>
            <span style="flex:1;">
              <span class="muted">[Day ${entry.day}]</span> ${entry.text}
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
      <h3 style="margin:0;color:var(--accent-gold);">Colony Chronicle (Click Any Entry for Details)</h3>
      ${closeBtn}
    </div>
    ${errorBanner}
    <div>${logRows || '<div class="small-note">No events recorded yet.</div>'}</div>
  `;
}
