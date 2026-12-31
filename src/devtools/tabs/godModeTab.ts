import type { StudioContext, StudioTab } from '../studio';
import { CatalogBundle } from '../../data/catalogRegistry';
import {
  captureDonorSnapshot,
  layFertilizedEggOnFloor,
  oppositeSex,
  promoteCritterToShaman
} from '../../sim/breeding';
import { stepSimulationMany } from '../../sim/engine';
import { createEggEntity, sparkNotionIfMissing, unlockFactIfMissing } from '../../sim/factory';
import { triggerForcedRaidForDev } from '../../sim/raids';
import { addItemCount, syncCaveStockpiles } from '../../sim/resources';
import { TICKS_PER_DAY } from '../../data/constants';
import { Cave, EggLineageImprint, GameState, ItemId, RaiderFaction } from '../../types/state';

type StashKind = 'grubs' | 'stone' | 'wood' | 'clay' | 'gold' | 'sweetroot' | 'vines';

export function createGodModeTab(): StudioTab {
  return {
    id: 'godmode',
    label: 'God-Mode & Persistence',
    mount: (container, ctx) => mountGodModeTab(container, ctx)
  };
}

function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Finds the starter stash slot (or any slot with a stored bundle) in the active cave. */
function findStashTarget(cave: Cave): { stored: Cave['stockpiles'] } | null {
  const starter = cave.chambers['chamber_starter'];
  const starterSlot = starter?.slots.find((s) => s.component);
  if (starterSlot) return { stored: starterSlot.stored };
  for (const ch of Object.values(cave.chambers)) {
    if (!ch.excavated) continue;
    const slot = ch.slots.find((s) => s.component === 'makeshift_stash' || s.component === 'cache');
    if (slot) return { stored: slot.stored };
  }
  const first = Object.values(cave.chambers).find((c) => c.excavated);
  return first ? { stored: first.floorPile } : null;
}

function mountGodModeTab(container: HTMLElement, ctx: StudioContext): void {
  const { ui } = ctx;
  const el = ui.el;

  const state = (): GameState => ctx.hooks.getState();
  const playing = (): boolean => state().phase === 'playing' && !!state().caves[state().activeCaveId];

  const changed = (msg: string): void => {
    ctx.hooks.notifyStateChanged();
    ctx.toast(msg);
    renderJson();
  };

  const guard = (fn: (s: GameState, cave: Cave) => void, msg: string): void => {
    const s = state();
    const cave = s.caves[s.activeCaveId];
    if (s.phase !== 'playing' || !cave) {
      ctx.toast('God-Mode actions need an active Day 1+ cave (phase "playing").', 'warn');
      return;
    }
    fn(s, cave);
    syncCaveStockpiles(cave, s.critters);
    changed(msg);
  };

  const addStash = (itemId: ItemId, amount: number): void =>
    guard((_s, cave) => {
      const target = findStashTarget(cave);
      if (!target) return;
      addItemCount(target.stored, itemId, amount);
    }, `+${amount} ${ctx.draft.items[itemId]?.name ?? itemId} added to the starter stash.`);

  // ------------------------------------------------ Catalog persistence card
  const saveStatus = el('div', { class: 'cf-sub', text: '' });

  const saveCatalogs = async (): Promise<void> => {
    ctx.applyNow();
    const payload = JSON.parse(JSON.stringify(ctx.draft)) as CatalogBundle;
    try {
      const res = await fetch('/__devtools/save-catalog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      saveStatus.textContent = `Saved catalogs to src/data/catalog/*.json at ${new Date().toLocaleTimeString()}.`;
      ctx.toast('Catalogs saved to repo (src/data/catalog/*.json).');
    } catch (err) {
      downloadJson('critter-cave-catalog.json', payload);
      saveStatus.textContent = `Save endpoint unavailable (${(err as Error).message}); downloaded critter-cave-catalog.json instead.`;
      ctx.toast('Repo save unavailable — downloaded catalog JSON instead.', 'warn');
    }
  };

  const catalogCard = ui.card('Catalog Persistence', [
    ui.sub('Edits in tabs 1–4 are applied to the running game in-memory (auto-apply or the Apply Live button).'),
    el('div', { class: 'cf-chip-row' }, [
      ui.button('⚡ Apply Changes Live', () => {
        ctx.applyNow();
        ctx.toast('Draft catalogs applied in-memory.');
      }, 'btn-teal'),
      ui.button('💾 Save Catalogs to Repo', () => { void saveCatalogs(); }, 'btn-primary', 'POST /__devtools/save-catalog (dev server only)'),
      ui.button('⬇ Download JSON', () => {
        downloadJson('critter-cave-catalog.json', ctx.draft);
        ctx.toast('Downloaded catalog JSON.');
      })
    ]),
    saveStatus
  ]);

  // -------------------------------------------------------- God-mode actions
  const s0 = state();
  const notionIds = Object.values(ctx.draft.notions).map((n) => ({ value: n.id, label: `${n.name} (${n.id})` }));
  const factIds = Object.values(ctx.draft.facts).map((f) => ({ value: f.id, label: `${f.name} (${f.id})` }));
  const chamberOptions = (): Array<{ value: string; label: string }> => {
    const cave = state().caves[state().activeCaveId];
    return Object.values(cave?.chambers ?? {})
      .filter((c) => c.excavated)
      .map((c) => ({ value: c.id, label: `${c.name} (${c.id})` }));
  };

  const itemOptions = Object.values(ctx.draft.items).map((it) => ({
    value: it.id,
    label: `[${it.category}] ${it.name} (${it.id})`
  }));
  let itemPick = itemOptions.find((x) => x.value === 'woven_sack')?.value ?? itemOptions[0]?.value ?? '';
  let notionPick = notionIds[0]?.value ?? '';
  let factPick = factIds[0]?.value ?? '';
  let eggChamberPick = chamberOptions()[0]?.value ?? '';
  let imprintPick: EggLineageImprint['archetype'] = 'ember';

  const pickTargetCritter = (s: GameState) => {
    if (s.selectedEntity?.type === 'critter' && s.critters[s.selectedEntity.id]) {
      return s.critters[s.selectedEntity.id];
    }
    return Object.values(s.critters).find((c) => c.needs.health > 0);
  };

  const godCard = ui.card('Live GameState God-Mode', [
    ui.sub(
      s0.phase === 'playing'
        ? `Cave "${s0.caves[s0.activeCaveId]?.name ?? '?'}" • Day ${s0.day} • tick ${s0.tick}`
        : `Game phase is "${s0.phase}" — start a Day 1 cave to use these.`
    ),
    ui.sub('Starter stash resources (+10 each)'),
    el('div', { class: 'cf-chip-row' }, [
      ui.button('+10 Grubs', () => addStash('grubs', 10)),
      ui.button('+10 Stone', () => addStash('stone', 10)),
      ui.button('+10 Wood', () => addStash('wood', 10)),
      ui.button('+10 Clay', () => addStash('clay', 10)),
      ui.button('+10 Gold', () => addStash('gold', 10)),
      ui.button('+5 Sweetroot', () => addStash('sweetroot', 5)),
      ui.button('+5 Vines', () => addStash('vines', 5)),
      ui.button('+10 Core Pack', () => {
        (['grubs', 'stone', 'wood', 'clay', 'gold', 'sweetroot', 'vines'] as StashKind[]).forEach((k) => addStash(k, 10));
      }, 'btn-teal')
    ]),
    el('div', { class: 'cf-form-grid', style: 'align-items:end;' }, [
      ui.selectField('Grant Any Item / Equipment', itemPick, itemOptions, (v) => { itemPick = v; }),
      ui.button('+1 Grant Item', () => addStash(itemPick, 1), 'btn-primary'),
      ui.selectField('Force-spark Notion', notionPick, notionIds, (v) => { notionPick = v; }),
      ui.button('✨ Spark', () =>
        guard((s) => {
          const shaman = Object.values(s.critters).find((c) => c.role === 'shaman');
          sparkNotionIfMissing(s, notionPick, shaman?.id ?? null);
        }, `Sparked Notion "${notionPick}" (if not already known).`), 'btn-teal'),
      ui.selectField('Force-unlock Fact', factPick, factIds, (v) => { factPick = v; }),
      ui.button('🔓 Unlock', () =>
        guard((s) => { unlockFactIfMissing(s, factPick); }, `Unlocked Fact "${factPick}".`), 'btn-teal'),
      ui.selectField('Spawn Egg in', eggChamberPick, chamberOptions(), (v) => { eggChamberPick = v; }),
      ui.button('🥚 Spawn Egg', () =>
        guard((s, cave) => {
          const chamberId = eggChamberPick || Object.keys(cave.chambers)[0];
          const egg = createEggEntity(s, cave.id, chamberId);
          s.eggs[egg.id] = egg;
        }, 'Spawned a new floor Egg.'), 'btn-teal'),
      ui.selectField(
        'Spawn Lineage-Imprinted Egg',
        imprintPick,
        [
          { value: 'ember', label: 'Ember-Scale Imprint' },
          { value: 'shadow', label: 'Shadow-Whisker Imprint' },
          { value: 'burrower', label: 'Deep Burrower Imprint' }
        ],
        (v) => {
          imprintPick = v as EggLineageImprint['archetype'];
        }
      ),
      ui.button('🧬 Spawn Imprinted Egg', () =>
        guard((s, cave) => {
          const chamberId = eggChamberPick || Object.keys(cave.chambers)[0];
          const colorMap: Record<EggLineageImprint['archetype'], string> = {
            ember: '#ef7643',
            shadow: '#5c6684',
            burrower: '#c48c4e'
          };
          const egg = createEggEntity(s, cave.id, chamberId, {
            lineageImprint: { archetype: imprintPick, scaleColor: colorMap[imprintPick] }
          });
          s.eggs[egg.id] = egg;
        }, `Spawned ${imprintPick}-imprinted floor Egg.`), 'btn-teal')
    ]),
    ui.sub('Selected / Lead Critter Biology & Shaman Controls'),
    el('div', { class: 'cf-chip-row' }, [
      ui.button('⚧ Flip Sex (♂/♀)', () =>
        guard((s) => {
          const c = pickTargetCritter(s);
          if (!c) return;
          c.sex = oppositeSex(c.sex);
          c.sexCycleProgress = 0;
        }, 'Flipped critter sex.')),
      ui.button('🥚 Instant Fertilize & Lay Floor Egg', () =>
        guard((s, cave) => {
          const c = pickTargetCritter(s);
          if (!c) return;
          c.sex = 'female';
          c.fertilized = true;
          c.donorId = c.id;
          c.donorSnapshot = captureDonorSnapshot(c);
          layFertilizedEggOnFloor(s, cave, c);
        }, 'Laid fertilized floor egg.'), 'btn-teal'),
      ui.button('🪶 Promote to Shaman', () =>
        guard((s) => {
          const c = pickTargetCritter(s);
          if (!c) return;
          promoteCritterToShaman(s, c, 'godmode');
        }, 'Promoted critter to Shaman.'), 'btn-primary')
    ]),
    ui.sub('Fast-forward (headless stepSimulationMany)'),
    el('div', { class: 'cf-chip-row' }, [
      ui.button('⏩ +100 ticks', () =>
        guard((s) => stepSimulationMany(s, 100), 'Fast-forwarded 100 ticks.')),
      ui.button(`⏩ +1 Day (${TICKS_PER_DAY} ticks)`, () =>
        guard((s) => stepSimulationMany(s, TICKS_PER_DAY), 'Fast-forwarded 1 day.'), 'btn-primary'),
      ui.button('⏩ +3 Days', () =>
        guard((s) => stepSimulationMany(s, TICKS_PER_DAY * 3), 'Fast-forwarded 3 days.'))
    ]),
    ui.sub('Phase 3 Raid & Outsider Controls'),
    el('div', { class: 'cf-chip-row' }, [
      ui.button('👁 Toggle Revealed to Outsiders', () =>
        guard((_s, cave) => {
          cave.revealedToOutsiders = !cave.revealedToOutsiders;
        }, 'Toggled cave.revealedToOutsiders.')),
      ...(['adventurers', 'bandits', 'monsters', 'slavers', 'villagers'] as RaiderFaction[]).map((fac) =>
        ui.button(`🚨 Spawn ${fac}`, () =>
          guard((s) => {
            triggerForcedRaidForDev(s, { faction: fac, immediate: true });
          }, `Spawned immediate ${fac} raid!`), 'btn-danger')
      )
    ]),
    ui.sub('Draconic Tablets'),
    el(
      'div',
      { class: 'cf-chip-row' },
      Object.keys(ctx.draft.tablets).map((tid) =>
        ui.button(`Find ${tid}`, () =>
          guard((s) => {
            s.progression.tablets[tid] = s.progression.tablets[tid] ?? { found: false, decodedProgress: 0 };
            s.progression.tablets[tid].found = true;
          }, `Marked ${tid} as found.`))
      )
    )
  ]);

  // ------------------------------------------------------- Raw state viewer
  let section = '(entire state)';
  const jsonPre = el('pre', { class: 'cf-json-pre' });
  const MAX_CHARS = 250_000;

  function renderJson(): void {
    if (!jsonPre.isConnected) return;
    const s = state() as unknown as Record<string, unknown>;
    const data = section === '(entire state)' ? s : s[section];
    let text = JSON.stringify(data, null, 2) ?? 'undefined';
    if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS)}\n… (truncated, ${text.length} chars total)`;
    jsonPre.textContent = text;
  }

  const sectionOptions = ['(entire state)', ...Object.keys(state() as unknown as Record<string, unknown>)].map((k) => ({
    value: k,
    label: k
  }));

  const jsonCard = ui.card('Raw GameState JSON Viewer', [
    el('div', { style: 'display:flex;gap:8px;align-items:end;' }, [
      ui.selectField('Section', section, sectionOptions, (v) => {
        section = v;
        renderJson();
      }),
      ui.button('↻ Refresh', renderJson),
      ui.button('⎘ Copy', () => {
        void navigator.clipboard?.writeText(jsonPre.textContent ?? '');
        ctx.toast('Copied JSON to clipboard.');
      }),
      ui.button('⬇ Download State', () => downloadJson('critter-cave-state.json', state()))
    ]),
    jsonPre
  ]);

  container.append(
    el('div', { class: 'cf-pane-grid-2', style: 'grid-template-columns:minmax(0,1fr) minmax(0,1fr);' }, [
      el('div', { class: 'cf-scroll-col' }, [catalogCard, godCard]),
      el('div', { class: 'cf-scroll-col' }, [jsonCard])
    ])
  );
  void playing;
  renderJson();
}
