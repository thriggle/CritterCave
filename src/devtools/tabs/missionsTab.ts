import { ForageChallenge, RegionalMissionTableKey } from '../../data/missions';
import {
  ALL_COGNITIVE_DOMAINS,
  ALL_FORAGE_CATEGORIES,
  CognitiveDomain,
  ForageCategoryTag
} from '../../types/state';
import { ForageMonteCarloResult, simulateForageMonteCarlo } from '../linter';
import type { StudioContext, StudioTab } from '../studio';

const COMMON_LOOT_ITEMS = ['grubs', 'berries', 'meat', 'sweetroot', 'wood', 'vines', 'clay', 'mud', 'bones', 'leaves'];

export function createMissionsTab(): StudioTab {
  return {
    id: 'missions',
    label: 'Missions & Foraging',
    mount: (container, ctx) => mountMissionsTab(container, ctx)
  };
}

function mountMissionsTab(container: HTMLElement, ctx: StudioContext): void {
  const { ui } = ctx;
  const el = ui.el;
  let activeTableKey: 'gather' | RegionalMissionTableKey = 'gather';
  let selectedIdx = 0;
  let seed = 1337;
  const activeFilter = new Set<ForageCategoryTag>(ALL_FORAGE_CATEGORIES);
  let testAwareness = 6;
  let testStealth = 5;
  let testBravery = 6;
  let testRationality = 6;
  let testCarryBulk = 6;
  let testDomainSkill = 10;
  let lastResult: ForageMonteCarloResult | null = null;

  const listHost = el('div', { class: 'cf-list' });
  const editorHost = el('div', { class: 'cf-list' });
  const mcHost = el('div', { class: 'cf-list' });

  const table = (): ForageChallenge[] => {
    if (activeTableKey === 'gather') return ctx.draft.surfaceForageTable;
    if (!ctx.draft.missionTables[activeTableKey]) ctx.draft.missionTables[activeTableKey] = [];
    return ctx.draft.missionTables[activeTableKey];
  };

  const edited = (): void => {
    ctx.onCatalogEdited();
    renderList();
  };

  const renderList = (): void => {
    const tot = table().reduce((s, o) => s + Math.max(0, o.weight), 0);
    const tableOptions: Array<{ value: string; label: string }> = [
      { value: 'gather', label: 'Gather (surfaceForageTable)' },
      { value: 'fish', label: 'Fish' },
      { value: 'hunt', label: 'Hunt' },
      { value: 'scout', label: 'Scout' },
      { value: 'capture', label: 'Capture' },
      { value: 'thieve', label: 'Thieve' },
      { value: 'raid', label: 'Raid' },
      { value: 'extort', label: 'Extort' }
    ];
    listHost.replaceChildren(
      ui.selectField('Mission Table', activeTableKey, tableOptions, (v) => {
        activeTableKey = v as 'gather' | RegionalMissionTableKey;
        selectedIdx = 0;
        renderList();
        renderEditor();
      }),
      el('div', { class: 'cf-card-title', text: `${activeTableKey.toUpperCase()} Challenges` }),
      ...table().map((o, idx) =>
        el(
          'button',
          {
            class: `cf-list-item${idx === selectedIdx ? ' active' : ''}`,
            on: {
              click: () => {
                selectedIdx = idx;
                renderList();
                renderEditor();
              }
            }
          },
          [
            el('span', { text: o.title || o.id }),
            el('span', { class: 'cf-sub', text: `${tot > 0 ? ((o.weight / tot) * 100).toFixed(1) : '0'}%` })
          ]
        )
      ),
      ui.button(
        '+ Add Challenge',
        () => {
          let n = table().length + 1;
          let id = `new_challenge_${n}`;
          while (table().some((o) => o.id === id)) id = `new_challenge_${++n}`;
          table().push({
            id,
            weight: 10,
            title: 'New Challenge',
            categories: ['fruit'],
            primaryDomain: 'herbology',
            difficulty: 3,
            stealthDifficulty: 2,
            awarenessDifficulty: 3,
            unavoidableByDefault: false,
            riskLevel: 'low',
            clearSummary: 'Clear spot with useful supplies.',
            vagueSummary: 'Something catches your eye in the brush.',
            successLog: 'gathered a useful bundle.',
            failureLog: 'came up empty-handed.',
            items: { berries: [1, 3] },
            failHealthDelta: [0, 0],
            sparksNotionId: null,
            witnessTag: 'custom_forage'
          });
          selectedIdx = table().length - 1;
          edited();
          renderEditor();
        },
        'btn-teal'
      )
    );
  };

  const rangeRow = (
    label: string,
    range: [number, number] | undefined,
    onChange: (r: [number, number] | undefined) => void
  ): HTMLElement => {
    const lo = range?.[0] ?? 0;
    const hi = range?.[1] ?? 0;
    return el('div', { class: 'cf-form-grid', style: 'grid-template-columns:80px 1fr 1fr;align-items:end;' }, [
      el('div', { class: 'cf-sub', text: label }),
      ui.numberField('min', lo, (v) => onChange(v === 0 && hi === 0 ? undefined : [v, Math.max(v, hi)]), { min: 0 }),
      ui.numberField('max', hi, (v) => onChange(lo === 0 && v === 0 ? undefined : [Math.min(lo, v), v]), { min: 0 })
    ]);
  };

  const renderEditor = (): void => {
    editorHost.replaceChildren();
    const o = table()[selectedIdx];
    if (!o) {
      editorHost.append(ui.sub('No challenges. Add one to begin.'));
      return;
    }

    const notionOptions = [
      { value: '', label: '(none)' },
      ...Object.values(ctx.draft.notions).map((n) => ({ value: n.id, label: `${n.name} (${n.id})` }))
    ];

    editorHost.append(
      ui.card(`Challenge • ${o.id}`, [
        el('div', { class: 'cf-form-grid' }, [
          ui.textField('Title', o.title, (v) => { o.title = v; edited(); }, { full: true }),
          ui.textField('Clear Summary (High Awareness)', o.clearSummary, (v) => { o.clearSummary = v; edited(); }, { multiline: true }),
          ui.textField('Vague Summary (Low Awareness)', o.vagueSummary, (v) => { o.vagueSummary = v; edited(); }, { multiline: true }),
          ui.numberField('Weight', o.weight, (v) => { o.weight = Math.max(0, v); edited(); }, { min: 0 }),
          ui.selectField(
            'Primary Domain',
            o.primaryDomain,
            ALL_COGNITIVE_DOMAINS.map((d) => ({ value: d, label: d })),
            (v) => { o.primaryDomain = v as CognitiveDomain; edited(); }
          ),
          ui.selectField(
            'Risk Level',
            o.riskLevel,
            [
              { value: 'low', label: 'low' },
              { value: 'medium', label: 'medium' },
              { value: 'high', label: 'high' }
            ],
            (v) => { o.riskLevel = v as ForageChallenge['riskLevel']; edited(); }
          ),
          ui.numberField('Difficulty (1-10)', o.difficulty, (v) => { o.difficulty = Math.max(1, Math.min(10, v)); edited(); }, { min: 1, max: 10 }),
          ui.numberField('Awareness Diff', o.awarenessDifficulty, (v) => { o.awarenessDifficulty = Math.max(1, Math.min(10, v)); edited(); }, { min: 1, max: 10 }),
          ui.numberField('Stealth Diff', o.stealthDifficulty, (v) => { o.stealthDifficulty = Math.max(1, Math.min(10, v)); edited(); }, { min: 1, max: 10 }),
          ui.numberField('Fail HP Δ min', o.failHealthDelta[0], (v) => { o.failHealthDelta = [v, Math.max(v, o.failHealthDelta[1])]; edited(); }),
          ui.numberField('Fail HP Δ max', o.failHealthDelta[1], (v) => { o.failHealthDelta = [Math.min(o.failHealthDelta[0], v), v]; edited(); }),
          ui.selectField('Sparks Notion', o.sparksNotionId ?? '', notionOptions, (v) => { o.sparksNotionId = v === '' ? null : v; edited(); }, true)
        ]),
        ui.sub('Foraging Categories'),
        el(
          'div',
          { class: 'cf-chip-row' },
          ALL_FORAGE_CATEGORIES.map((cat) =>
            ui.checkChip(cat, o.categories.includes(cat), (on) => {
              if (on && !o.categories.includes(cat)) o.categories.push(cat);
              if (!on) o.categories = o.categories.filter((c) => c !== cat);
              edited();
            })
          )
        ),
        ui.sub('Item yield ranges [min, max] (0/0 = none)'),
        ...COMMON_LOOT_ITEMS.map((k) =>
          rangeRow(k, o.items[k], (r) => {
            if (r) o.items[k] = r;
            else delete o.items[k];
            edited();
          })
        ),
        ui.button(
          'Delete Challenge',
          () => {
            table().splice(selectedIdx, 1);
            selectedIdx = Math.max(0, selectedIdx - 1);
            edited();
            renderEditor();
          },
          'btn-danger'
        )
      ])
    );
  };

  const renderMonteCarlo = (): void => {
    mcHost.replaceChildren();
    const r = lastResult;
    if (!r) {
      mcHost.append(ui.sub('Click “Run 1,000 Trips” to simulate multi-step foraging runs.'));
      return;
    }
    mcHost.append(
      el('div', { class: 'cf-metric-grid' }, [
        ui.metric('Avg food / trip', r.avgFoodPerTrip.toFixed(2), 'gold'),
        ui.metric('Avg materials / trip', r.avgMaterialsPerTrip.toFixed(2), 'gold'),
        ui.metric('Avg encounters / trip', r.avgEncountersPerTrip.toFixed(2)),
        ui.metric('Injury frequency', `${r.injuryFrequencyPct.toFixed(1)}%`, r.injuryFrequencyPct > 25 ? 'warn' : 'teal'),
        ui.metric('Avg dmg when hurt', r.avgDamageWhenInjured.toFixed(1)),
        ui.metric('Avg HP Δ / trip', r.avgHealthDeltaPerTrip.toFixed(2))
      ]),
      el('div', { class: 'cf-card-title', style: 'margin-top:6px;', text: 'Engaged Encounter Share' }),
      ...r.outcomeStats.map((s) =>
        el('div', { style: 'display:flex;flex-direction:column;gap:3px;' }, [
          el('div', { style: 'display:flex;justify-content:space-between;font-size:12px;' }, [
            el('span', { text: s.title }),
            el('span', { class: 'muted', text: `${s.empiricalPct.toFixed(1)}% • ${s.hits} engaged` })
          ]),
          ui.bar(s.empiricalPct)
        ])
      ),
      el('div', { class: 'cf-card-title', style: 'margin-top:6px;', text: 'Avg trips to spark each Notion' }),
      ...(r.notionSparkStats.length === 0
        ? [ui.sub('No Notion sparked under current filter/stats.')]
        : r.notionSparkStats.map((s) =>
            el('div', { style: 'display:flex;justify-content:space-between;font-size:12px;' }, [
              el('span', { text: ctx.draft.notions[s.notionId]?.name ?? s.notionId }),
              el('span', { class: 'muted', text: `${s.empiricalAvgTrips.toFixed(2)} trips (${s.triggerProbabilityPct.toFixed(1)}%/trip)` })
            ])
          ))
    );
  };

  const run = (): void => {
    lastResult = simulateForageMonteCarlo(table(), 1000, seed, {
      filterCategories: Array.from(activeFilter),
      awareness: testAwareness,
      stealth: testStealth,
      bravery: testBravery,
      rationality: testRationality,
      carryBulk: testCarryBulk,
      domainSkill: testDomainSkill
    });
    renderMonteCarlo();
  };

  container.append(
    el('div', { class: 'cf-pane-grid-3' }, [
      el('div', { class: 'cf-scroll-col' }, [listHost]),
      el('div', { class: 'cf-scroll-col' }, [editorHost]),
      el('div', { class: 'cf-scroll-col' }, [
        ui.card('1,000-Run Multi-Step Monte Carlo', [
          ui.sub('Filter Categories'),
          el(
            'div',
            { class: 'cf-chip-row' },
            ALL_FORAGE_CATEGORIES.map((cat) =>
              ui.checkChip(cat, activeFilter.has(cat), (on) => {
                if (on) activeFilter.add(cat);
                else activeFilter.delete(cat);
              })
            )
          ),
          ui.sub('Test Critter Profile'),
          el('div', { class: 'cf-form-grid-3' }, [
            ui.numberField('Awareness', testAwareness, (v) => { testAwareness = v; }, { min: 1, max: 15 }),
            ui.numberField('Stealth', testStealth, (v) => { testStealth = v; }, { min: 1, max: 15 }),
            ui.numberField('Bravery', testBravery, (v) => { testBravery = v; }, { min: 1, max: 15 }),
            ui.numberField('Rationality', testRationality, (v) => { testRationality = v; }, { min: 1, max: 15 }),
            ui.numberField('Carry Bulk', testCarryBulk, (v) => { testCarryBulk = Math.max(2, v); }, { min: 2, max: 20 }),
            ui.numberField('Domain XP', testDomainSkill, (v) => { testDomainSkill = Math.max(0, v); }, { min: 0, max: 100 })
          ]),
          el('div', { style: 'display:flex;gap:8px;align-items:end;' }, [
            ui.numberField('RNG seed', seed, (v) => { seed = Math.floor(v); }, { step: 1 }),
            ui.button('▶ Run 1,000 Trips', run, 'btn-primary'),
            ui.button('Reseed + Run', () => {
              seed = Math.floor(Math.random() * 1_000_000);
              run();
              ctx.toast(`Ran 1,000 trips with seed ${seed}.`);
            })
          ]),
          mcHost
        ])
      ])
    ])
  );

  renderList();
  renderEditor();
  renderMonteCarlo();
}
