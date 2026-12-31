import { DEFAULT_INTRO_QUICKSTART_POINTS } from '../data/constants';
import { getIntroLootPointCost, INTRO_LOOT_CATALOG } from '../data/introMap';
import { FACT_CATALOG, NOTION_CATALOG } from '../data/progression';
import { hasAutosave } from '../persistence/saveLoad';
import { getShamanContemplationCandidates } from '../sim/jobs';
import { GameState, IntroLootId } from '../types/state';

const ALL_LOOT_IDS: IntroLootId[] = [
  'grub_spores',
  'trapped_critter',
  'ember_jar',
  'extra_eggs',
  'shiny_trinkets',
  'draconic_tablet'
];

export function renderBackdropModalHtml(
  state: GameState,
  quickStartOpen: boolean,
  draftSelection: IntroLootId[],
  contemplationOpen = false
): string | null {
  // 1. Title Screen & Quick Start Loadout Draft
  if (state.phase === 'title') {
    if (quickStartOpen) {
      const usedPoints = draftSelection.reduce(
        (sum, id) => sum + getIntroLootPointCost(INTRO_LOOT_CATALOG[id]),
        0
      );
      const cards = ALL_LOOT_IDS.map((id) => {
        const def = INTRO_LOOT_CATALOG[id];
        const pointCost = getIntroLootPointCost(def);
        const isSelected = draftSelection.includes(id);
        return `
          <div
            class="draft-item ${isSelected ? 'selected' : ''}"
            data-action="toggle-draft-item"
            data-loot-id="${id}"
          >
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong style="color:#ffe29a;">${def.name}</strong>
              <span class="badge" title="${def.actionCost}T + ${def.slotCost}S">${pointCost} pt${pointCost !== 1 ? 's' : ''}</span>
            </div>
            <div class="small-note">${def.day1Impact}</div>
          </div>
        `;
      }).join('');

      return `
        <div class="dialog-card">
          <h2 class="dialog-title">Quick Start — Draft Day 1 Loadout</h2>
          <p class="dialog-lead">
            Your Shaman always carries <strong>1 Sacred Critter Egg (0 pts)</strong>. Spend up to <strong>${DEFAULT_INTRO_QUICKSTART_POINTS} points</strong> on village salvage:
          </p>
          <div>
            <span class="badge ${usedPoints > DEFAULT_INTRO_QUICKSTART_POINTS ? 'badge-danger' : 'badge-pos'}">
              Selected Points: ${usedPoints} / ${DEFAULT_INTRO_QUICKSTART_POINTS}
            </span>
          </div>
          <div class="draft-grid">${cards}</div>
          <div class="control-row" style="justify-content:flex-end;margin-top:6px;">
            <button data-action="close-quickstart">Back</button>
            <button
              data-action="confirm-quickstart"
              class="btn-primary"
              ${usedPoints > DEFAULT_INTRO_QUICKSTART_POINTS ? 'disabled' : ''}
            >
              ⛰ Enter Sanctuary Hollow (Day 1)
            </button>
          </div>
        </div>
      `;
    }

    const autosaveAvailable = hasAutosave();
    return `
      <div class="dialog-card">
        <h1 class="dialog-title">Critter Cave</h1>
        <p class="dialog-lead">
          Torches rise over the surface warren. Clutching your tribe's last egg, lead a scrappy band of kobold critters deep beneath Craghollow Peak—digging caverns, hauling harvests, sparking discoveries, and raising a dragon from the dark.
        </p>
        <div style="display:flex;flex-direction:column;gap:9px;margin-top:4px;">
          <button data-action="start-intro" class="btn-primary" style="padding:10px 14px;font-size:14px;">
            🔥 Play Intro: The Burning Village
          </button>
          <button data-action="open-quickstart" class="btn-teal" style="padding:9px 14px;">
            ⚡ Quick Start (Draft ${DEFAULT_INTRO_QUICKSTART_POINTS}-Point Loadout)
          </button>
          ${
            autosaveAvailable
              ? `<button data-action="resume-autosave" style="padding:9px 14px;">💾 Resume Last Autosave</button>`
              : ''
          }
          <button data-action="import-save" style="padding:9px 14px;">
            📂 Import Save File (.json)
          </button>
        </div>
      </div>
    `;
  }

  // 2. Colony Loss / Game Over with "...or is it?" Fallen-Cave Lineage Escape!
  if (state.phase === 'gameover') {
    const cave = state.caves[state.activeCaveId];
    return `
      <div class="dialog-card">
        <h2 class="dialog-title" style="color:#ff8a7a;">The Cavern Falls Silent...</h2>
        <p class="dialog-lead">
          After <strong>${state.day} day(s)</strong> in <strong>${cave?.name ?? 'the mountain'}</strong> (Generation ${state.lineage.generation}), the last critter has fallen. Dust settles across your quiet tunnels.
        </p>
        <div class="section-card" style="border-color:rgba(240,190,99,0.5);">
          <div style="font-weight:700;color:#ffe29a;">...or is it?</div>
          <div class="small-note">
            Deep in the shadows of <strong>${cave?.name ?? 'your fallen warren'}</strong>, a lone newly-emerged Shaman uncovers one hidden egg as the roof begins to collapse! Escape through your own cave's tunnels, salvaging heirlooms from the rooms you built and carrying <strong>1 Ancestral Fact</strong> into Generation ${state.lineage.generation + 1}!
          </div>
          <button data-action="fallen-cave-escape" class="btn-primary" style="padding:9px 14px;margin-top:4px;">
            🕯 "...or is it?" — Escape ${cave?.name ?? 'the Fallen Cave'}
          </button>
        </div>
        <div class="control-row" style="justify-content:flex-end;">
          <button data-action="import-save">Import Save (.json)</button>
          <button data-action="return-title">Return to Title Screen</button>
        </div>
      </div>
    `;
  }

  // 3. Pausing Narrative / Interactive Shaman Foraging Event Modal
  if (state.pendingEvents.length > 0) {
    const ev = state.pendingEvents[0];
    const choicesHtml = ev.choices
      .map(
        (ch, idx) => `
        <button
          data-action="resolve-event"
          data-mission-id="${ev.missionId ?? ''}"
          data-choice-id="${ch.id}"
          class="${idx === 0 ? 'btn-primary' : 'btn-teal'}"
          title="${ch.description}"
        >
          ${ch.label}
        </button>
      `
      )
      .join('');

    return `
      <div class="dialog-card">
        <h2 class="dialog-title">${ev.title}</h2>
        <p class="dialog-lead">${ev.body}</p>
        <div class="control-row" style="justify-content:flex-end;flex-wrap:wrap;gap:6px;">
          ${choicesHtml}
        </div>
      </div>
    `;
  }

  // 3b. Condition-Triggered Guided Tutorial Milestone Modal (pauses simulation while open)
  const tutPrompt = state.phase === 'playing' ? state.tutorial?.activePrompt ?? null : null;
  if (tutPrompt) {
    const paragraphsHtml = tutPrompt.body
      .split('\n\n')
      .map(
        (para) =>
          `<p class="dialog-lead" style="margin:0 0 8px;white-space:pre-line;">${para}</p>`
      )
      .join('');

    return `
      <div class="dialog-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
          <span class="badge badge-pos">📖 Warren Guide • Step ${tutPrompt.stepNumber} of ${tutPrompt.totalSteps}</span>
          <button
            data-action="disable-tutorial"
            style="padding:3px 8px;font-size:11px;"
            title="Turn off all remaining tutorial popups (can be re-enabled in the top-right HUD)"
          >
            Skip Tutorial Tips
          </button>
        </div>
        <h2 class="dialog-title">${tutPrompt.title}</h2>
        <div>${paragraphsHtml}</div>
        <div class="control-row" style="justify-content:flex-end;flex-wrap:wrap;gap:6px;margin-top:6px;">
          <button data-action="dismiss-tutorial">
            ${state.speed === 0 ? 'Look Around (Stay Paused)' : 'Got It'}
          </button>
          <button
            data-action="tutorial-primary-action"
            data-primary-action="${tutPrompt.primaryAction}"
            data-target-id="${tutPrompt.targetEntityId ?? ''}"
            class="btn-primary"
          >
            ${tutPrompt.primaryActionLabel}
          </button>
        </div>
      </div>
    `;
  }

  // 4. Player-triggered Shaman Contemplation Dialog (1–3 candidate Notions)
  if (state.phase === 'playing' && contemplationOpen) {
    const prompt = getShamanContemplationCandidates(state, 3);
    if (prompt) {
      const shamanNotions = state.critters[prompt.shamanId]?.notions ?? [];
      const cardsHtml = prompt.candidates
        .map((cand) => {
          const notionInstance = shamanNotions.find(
            (n) => n.id === cand.notionInstanceId
          );
          const def = NOTION_CATALOG[cand.defId];
          const targetFact =
            def && !def.isFlawed && def.unlocksFactId
              ? FACT_CATALOG[def.unlocksFactId]
              : undefined;
          const sourceLabel =
            notionInstance?.source === 'reflection'
              ? '💭 Reflected'
              : notionInstance?.source === 'imagination'
                ? '✨ Imagined'
                : '👁 Observed';
          const unlockLabel = targetFact
            ? `Unlocks: <strong>${targetFact.name}</strong>`
            : `Outcome: <strong>Untested Hunch (Sift in Workshop)</strong>`;

          return `
            <div class="section-card" style="border-color:rgba(240,190,99,0.4);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <strong style="color:#ffe29a;font-size:14px;">${def?.name ?? cand.defId}</strong>
                <span class="badge">${sourceLabel} • ${def?.ponderTicks ?? 300}t</span>
              </div>
              <div class="small-note">${def?.description ?? ''}</div>
              <div class="small-note" style="color:#c8f0be;">${unlockLabel}</div>
              <div class="control-row" style="margin-top:4px;gap:6px;">
                <button
                  data-action="pick-contemplated-notion"
                  data-notion-id="${cand.notionInstanceId}"
                  class="btn-primary"
                >
                  🧠 Have ${prompt.shamanName} Ponder This
                </button>
                <button
                  data-action="dismiss-notion"
                  data-shaman-id="${prompt.shamanId}"
                  data-notion-id="${cand.notionInstanceId}"
                >
                  Dismiss
                </button>
              </div>
            </div>
          `;
        })
        .join('');

      return `
        <div class="dialog-card">
          <h2 class="dialog-title">💭 ${prompt.shamanName}'s Contemplations</h2>
          <p class="dialog-lead">
            With the <strong>Shaman's Workshop</strong> in <strong>${prompt.workshopChamberName}</strong> ready, <strong>${prompt.shamanName}</strong> weighs ${prompt.candidates.length} promising notion${prompt.candidates.length === 1 ? '' : 's'}. Select one to ponder:
          </p>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${cardsHtml}
          </div>
          <div class="control-row" style="justify-content:flex-end;margin-top:8px;">
            <button data-action="open-mind-from-contemplation" class="btn-teal">
              🧠 View All in Shaman's Mind
            </button>
            <button data-action="close-shaman-contemplation">Decide Later</button>
          </div>
        </div>
      `;
    }
  }

  return null;
}
