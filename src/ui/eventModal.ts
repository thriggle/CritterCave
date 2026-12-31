import { DEFAULT_INTRO_QUICKSTART_POINTS } from '../data/constants';
import { getIntroLootPointCost, INTRO_LOOT_CATALOG } from '../data/introMap';
import { FACT_CATALOG, NOTION_CATALOG } from '../data/progression';
import { StringKey, t } from '../data/strings';
import { hasAutosave } from '../persistence/saveLoad';
import { getShamanContemplationCandidates } from '../sim/jobs';
import { MissionChoiceOutcome } from '../sim/missions';
import { CognitiveDomain, GameState, IntroLootId } from '../types/state';
import { escapeHtml } from './escapeHtml';

const DOMAIN_LABEL_KEYS: Record<CognitiveDomain, StringKey> = {
  earth: 'domain.label.earth',
  water: 'domain.label.water',
  fire: 'domain.label.fire',
  arcane: 'domain.label.arcane',
  wrassling: 'domain.label.wrassling',
  smacking: 'domain.label.smacking',
  throwing: 'domain.label.throwing',
  sneaking: 'domain.label.sneaking',
  herbology: 'domain.label.herbology',
  crafting: 'domain.label.crafting',
  nursing: 'domain.label.nursing',
  social: 'domain.label.social'
};

function renderMissionOutcomeHtml(outcome: MissionChoiceOutcome): string {
  const isReturn = outcome.kind === 'return';
  const cardVariant = isReturn
    ? 'outcome-card-return'
    : outcome.succeeded
      ? 'outcome-card-success'
      : 'outcome-card-fail';
  const titleVariant = isReturn
    ? 'outcome-title-return'
    : outcome.succeeded
      ? 'outcome-title-success'
      : 'outcome-title-fail';
  const statusBadge = isReturn
    ? `<span class="badge">${escapeHtml(t('modal.missionOutcome.badgeReturned'))}</span>`
    : outcome.succeeded
      ? `<span class="badge badge-pos">${escapeHtml(t('modal.missionOutcome.badgeSuccess'))}</span>`
      : `<span class="badge badge-neg">${escapeHtml(t('modal.missionOutcome.badgeFail'))}</span>`;
  const endedBadge =
    outcome.endedReason === 'full'
      ? `<span class="badge badge-pos">${escapeHtml(t('modal.missionOutcome.badgeFull'))}</span>`
      : outcome.endedReason === 'retreat'
        ? `<span class="badge badge-danger">${escapeHtml(t('modal.missionOutcome.badgeRetreat'))}</span>`
        : '';

  const title = isReturn
    ? t('modal.missionOutcome.titleReturned', {
        icon: outcome.missionIcon,
        label: outcome.missionLabel,
        target: outcome.targetName
      })
    : t('modal.missionOutcome.titleAttempt', {
        icon: outcome.missionIcon,
        label: outcome.missionLabel,
        title: outcome.challengeTitle ?? outcome.targetName
      });

  const rows: string[] = [];

  if (isReturn) {
    rows.push(`
      <div class="outcome-row">
        <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelHaulReturned'))}</span>
        <div class="outcome-values">${escapeHtml(outcome.totalLootSummary)}</div>
      </div>
    `);
  } else {
    const lootValues =
      outcome.gainedLootParts.length > 0
        ? outcome.gainedLootParts
            .map((part) => `<span class="badge badge-pos">${escapeHtml(part)}</span>`)
            .join('')
        : outcome.handsFull
          ? `<span class="muted">${escapeHtml(t('sim.missions.handsFull'))}</span>`
          : `<span class="muted">${escapeHtml(t('modal.missionOutcome.noLootGained'))}</span>`;
    rows.push(`
      <div class="outcome-row">
        <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelLootGained'))}</span>
        <div class="outcome-values">${lootValues}</div>
      </div>
    `);
    if (outcome.endedReason !== null) {
      rows.push(`
        <div class="outcome-row">
          <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelHaulReturned'))}</span>
          <div class="outcome-values">${escapeHtml(outcome.totalLootSummary)}</div>
        </div>
      `);
    }
  }

  rows.push(`
    <div class="outcome-row">
      <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelPackBulk'))}</span>
      <div class="outcome-values">${escapeHtml(
        t('modal.missionOutcome.bulkValue', { used: outcome.usedBulk, max: outcome.maxBulk })
      )}</div>
    </div>
  `);

  if (
    outcome.domain !== undefined &&
    outcome.difficulty !== undefined &&
    outcome.successChancePct !== undefined
  ) {
    rows.push(`
      <div class="outcome-row">
        <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelCheck'))}</span>
        <div class="outcome-values">${escapeHtml(
          t('modal.missionOutcome.checkValue', {
            domain: t(DOMAIN_LABEL_KEYS[outcome.domain]),
            diff: outcome.difficulty,
            chance: outcome.successChancePct
          })
        )}</div>
      </div>
    `);
  }

  if (outcome.damageTaken > 0) {
    rows.push(`
      <div class="outcome-row">
        <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelTotalDamage'))}</span>
        <div class="outcome-values">
          <span class="badge badge-danger">${escapeHtml(
            t('modal.missionOutcome.damageValue', { dmg: outcome.damageTaken })
          )}</span>
        </div>
      </div>
    `);
  }

  const hpBadges = outcome.squadHp
    .map((member) => {
      const label =
        member.damage > 0
          ? t('modal.missionOutcome.hpEntryDamaged', {
              name: member.name,
              hp: member.hp,
              dmg: member.damage
            })
          : t('modal.missionOutcome.hpEntry', {
              name: member.name,
              hp: member.hp
            });
      return `<span class="badge ${member.damage > 0 ? 'badge-danger' : ''}">${escapeHtml(label)}</span>`;
    })
    .join('');
  rows.push(`
    <div class="outcome-row">
      <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelSquadHp'))}</span>
      <div class="outcome-values">${hpBadges}</div>
    </div>
  `);

  if (outcome.discoveredNodeName) {
    rows.push(`
      <div class="outcome-row">
        <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelDiscovered'))}</span>
        <div class="outcome-values">
          <span class="badge badge-pos">${escapeHtml(outcome.discoveredNodeName)}</span>
        </div>
      </div>
    `);
  }

  const impacts: string[] = [];
  if (outcome.hostilityDelta > 0) {
    impacts.push(
      `<span class="badge badge-neg">${escapeHtml(
        t('modal.missionOutcome.impactHostility', { val: outcome.hostilityDelta })
      )}</span>`
    );
  }
  if (outcome.reputationDelta > 0) {
    impacts.push(
      `<span class="badge badge-pos">${escapeHtml(
        t('modal.missionOutcome.impactReputation', { val: outcome.reputationDelta })
      )}</span>`
    );
  }
  if (outcome.visibilityDelta > 0) {
    impacts.push(
      `<span class="badge badge-neg">${escapeHtml(
        t('modal.missionOutcome.impactVisibility', { val: outcome.visibilityDelta })
      )}</span>`
    );
  }
  if (outcome.caveNewlyRevealed) {
    impacts.push(
      `<span class="badge badge-danger">${escapeHtml(
        t('modal.missionOutcome.impactRevealed')
      )}</span>`
    );
  }
  if (impacts.length > 0) {
    rows.push(`
      <div class="outcome-row">
        <span class="outcome-label">${escapeHtml(t('modal.missionOutcome.labelConsequences'))}</span>
        <div class="outcome-values">${impacts.join('')}</div>
      </div>
    `);
  }

  const endedNoteHtml =
    outcome.endedReason === 'full'
      ? `<div class="outcome-ended-note">${escapeHtml(
          t('modal.missionOutcome.endedNoteFull', { names: outcome.squadNames })
        )}</div>`
      : outcome.endedReason === 'retreat'
        ? `<div class="outcome-ended-note is-retreat">${escapeHtml(
            t('modal.missionOutcome.endedNoteRetreat', {
              leader: outcome.leaderName,
              names: outcome.squadNames
            })
          )}</div>`
        : '';

  const notionHtml = outcome.sparkedNotion
    ? `
      <div class="section-card outcome-notion">
        <div class="outcome-notion-title">${escapeHtml(
          t('modal.missionOutcome.sparkedTitle', { name: outcome.sparkedNotion.name })
        )}</div>
        <div class="small-note">${escapeHtml(outcome.sparkedNotion.description)}</div>
      </div>
    `
    : '';

  const buttonsHtml =
    outcome.endedReason === null
      ? `
        ${
          outcome.canReturnNow
            ? `<button
                data-action="return-from-mission-outcome"
                data-mission-id="${escapeHtml(outcome.missionId)}"
                class="btn-teal"
              >${escapeHtml(t('modal.missionOutcome.headHomeBtn'))}</button>`
            : ''
        }
        <button data-action="continue-mission-outcome" class="btn-primary">${escapeHtml(
          t('modal.missionOutcome.continueBtn')
        )}</button>
      `
      : `
        ${
          outcome.sparkedNotion
            ? `<button data-action="open-mind-from-outcome" class="btn-teal">${escapeHtml(
                t('modal.missionOutcome.openMindBtn')
              )}</button>`
            : ''
        }
        <button data-action="continue-mission-outcome" class="btn-primary">${escapeHtml(
          t('modal.missionOutcome.welcomeBackBtn')
        )}</button>
      `;

  return `
    <div class="dialog-card ${cardVariant}">
      <div class="outcome-badges">${statusBadge}${endedBadge}</div>
      <h2 class="dialog-title ${titleVariant}">${escapeHtml(title)}</h2>
      <p class="dialog-lead">${escapeHtml(outcome.narrative)}</p>
      <div class="section-card outcome-stats">${rows.join('')}</div>
      ${endedNoteHtml}
      ${notionHtml}
      <div class="control-row" style="justify-content:flex-end;flex-wrap:wrap;gap:6px;">
        ${buttonsHtml}
      </div>
    </div>
  `;
}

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
  contemplationOpen = false,
  missionOutcome: MissionChoiceOutcome | null = null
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
              <span class="badge" title="${def.actionCost}T + ${def.slotCost}S">${t('modal.draft.pointCost', { count: pointCost, s: pointCost !== 1 ? 's' : '' })}</span>
            </div>
            <div class="small-note">${def.day1Impact}</div>
          </div>
        `;
      }).join('');

      return `
        <div class="dialog-card">
          <h2 class="dialog-title">${t('modal.draft.title')}</h2>
          <p class="dialog-lead">
            ${t('modal.draft.lead', {
              egg: `<strong>${t('modal.draft.eggLabel')}</strong>`,
              points: `<strong>${t('modal.draft.pointsLabel', { max: DEFAULT_INTRO_QUICKSTART_POINTS })}</strong>`
            })}
          </p>
          <div>
            <span class="badge ${usedPoints > DEFAULT_INTRO_QUICKSTART_POINTS ? 'badge-danger' : 'badge-pos'}">
              ${t('modal.draft.selectedPoints', { used: usedPoints, max: DEFAULT_INTRO_QUICKSTART_POINTS })}
            </span>
          </div>
          <div class="draft-grid">${cards}</div>
          <div class="control-row" style="justify-content:flex-end;margin-top:6px;">
            <button data-action="close-quickstart">${t('common.back')}</button>
            <button
              data-action="confirm-quickstart"
              class="btn-primary"
              ${usedPoints > DEFAULT_INTRO_QUICKSTART_POINTS ? 'disabled' : ''}
            >
              ${t('modal.draft.confirm')}
            </button>
          </div>
        </div>
      `;
    }

    const autosaveAvailable = hasAutosave();
    return `
      <div class="dialog-card">
        <h1 class="dialog-title">${t('modal.title.heading')}</h1>
        <p class="dialog-lead">
          ${t('modal.title.lead')}
        </p>
        <div style="display:flex;flex-direction:column;gap:9px;margin-top:4px;">
          <button data-action="start-intro" class="btn-primary" style="padding:10px 14px;font-size:14px;">
            ${t('modal.title.playIntro')}
          </button>
          <button data-action="open-quickstart" class="btn-teal" style="padding:9px 14px;">
            ${t('modal.title.quickStart', { points: DEFAULT_INTRO_QUICKSTART_POINTS })}
          </button>
          ${
            autosaveAvailable
              ? `<button data-action="resume-autosave" style="padding:9px 14px;">${t('modal.title.resumeAutosave')}</button>`
              : ''
          }
          <button data-action="import-save" style="padding:9px 14px;">
            ${t('modal.title.importSave')}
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
        <h2 class="dialog-title" style="color:#ff8a7a;">${t('modal.gameover.title')}</h2>
        <p class="dialog-lead">
          ${t('modal.gameover.lead', {
            days: `<strong>${t('modal.gameover.days', { day: state.day })}</strong>`,
            cave: `<strong>${cave?.name ?? t('modal.gameover.fallbackCave')}</strong>`,
            gen: state.lineage.generation
          })}
        </p>
        <div class="section-card" style="border-color:rgba(240,190,99,0.5);">
          <div style="font-weight:700;color:#ffe29a;">${t('modal.gameover.orIsIt')}</div>
          <div class="small-note">
            ${t('modal.gameover.orIsItBody', {
              cave: `<strong>${cave?.name ?? t('modal.gameover.fallbackWarren')}</strong>`,
              fact: `<strong>${t('modal.gameover.ancestralFactLabel')}</strong>`,
              nextGen: state.lineage.generation + 1
            })}
          </div>
          <button data-action="fallen-cave-escape" class="btn-primary" style="padding:9px 14px;margin-top:4px;">
            ${t('modal.gameover.escapeBtn', { cave: cave?.name ?? t('modal.gameover.fallbackFallenCave') })}
          </button>
        </div>
        <div class="control-row" style="justify-content:flex-end;">
          <button data-action="import-save">${t('modal.gameover.importSave')}</button>
          <button data-action="return-title">${t('modal.gameover.returnTitle')}</button>
        </div>
      </div>
    `;
  }

  // 2b. Interactive Mission Encounter Outcome / Return Summary
  if (missionOutcome) {
    return renderMissionOutcomeHtml(missionOutcome);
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
          title="${escapeHtml(ch.description)}"
        >
          ${escapeHtml(ch.label)}
        </button>
      `
      )
      .join('');

    return `
      <div class="dialog-card">
        <h2 class="dialog-title">${escapeHtml(ev.title)}</h2>
        <p class="dialog-lead">${escapeHtml(ev.body)}</p>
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
          <span class="badge badge-pos">${t('modal.tutorial.badge', { step: tutPrompt.stepNumber, total: tutPrompt.totalSteps })}</span>
          <button
            data-action="disable-tutorial"
            style="padding:3px 8px;font-size:11px;"
            title="${t('modal.tutorial.skipTitle')}"
          >
            ${t('modal.tutorial.skip')}
          </button>
        </div>
        <h2 class="dialog-title">${tutPrompt.title}</h2>
        <div>${paragraphsHtml}</div>
        <div class="control-row" style="justify-content:flex-end;flex-wrap:wrap;gap:6px;margin-top:6px;">
          <button data-action="dismiss-tutorial">
            ${state.speed === 0 ? t('modal.tutorial.dismissPaused') : t('modal.tutorial.dismiss')}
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
              ? t('common.sourceReflected')
              : notionInstance?.source === 'imagination'
                ? t('common.sourceImagined')
                : t('common.sourceObserved');
          const unlockLabel = targetFact
            ? t('modal.contemplation.unlocksFact', { fact: `<strong>${targetFact.name}</strong>` })
            : t('modal.contemplation.unlocksHunch', { hunch: `<strong>${t('common.untestedHunch')}</strong>` });

          return `
            <div class="section-card" style="border-color:rgba(240,190,99,0.4);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <strong style="color:#ffe29a;font-size:14px;">${def?.name ?? cand.defId}</strong>
                <span class="badge">${sourceLabel} • ${t('common.ticksSuffix', { ticks: def?.ponderTicks ?? 300 })}</span>
              </div>
              <div class="small-note">${def?.description ?? ''}</div>
              <div class="small-note" style="color:#c8f0be;">${unlockLabel}</div>
              <div class="control-row" style="margin-top:4px;gap:6px;">
                <button
                  data-action="pick-contemplated-notion"
                  data-notion-id="${cand.notionInstanceId}"
                  class="btn-primary"
                >
                  ${t('modal.contemplation.ponderBtn', { name: escapeHtml(prompt.shamanName) })}
                </button>
                <button
                  data-action="dismiss-notion"
                  data-shaman-id="${prompt.shamanId}"
                  data-notion-id="${cand.notionInstanceId}"
                >
                  ${t('common.dismiss')}
                </button>
              </div>
            </div>
          `;
        })
        .join('');

      return `
        <div class="dialog-card">
          <h2 class="dialog-title">${t('modal.contemplation.title', { name: escapeHtml(prompt.shamanName) })}</h2>
          <p class="dialog-lead">
            ${t('modal.contemplation.lead', {
              workshop: `<strong>${t('common.shamansWorkshop')}</strong>`,
              chamber: `<strong>${prompt.workshopChamberName}</strong>`,
              name: `<strong>${escapeHtml(prompt.shamanName)}</strong>`,
              count: prompt.candidates.length,
              s: prompt.candidates.length === 1 ? '' : 's'
            })}
          </p>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${cardsHtml}
          </div>
          <div class="control-row" style="justify-content:flex-end;margin-top:8px;">
            <button data-action="open-mind-from-contemplation" class="btn-teal">
              ${t('modal.contemplation.viewAll')}
            </button>
            <button data-action="close-shaman-contemplation">${t('modal.contemplation.decideLater')}</button>
          </div>
        </div>
      `;
    }
  }

  return null;
}
