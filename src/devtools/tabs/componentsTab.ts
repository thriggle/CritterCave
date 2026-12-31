import type { StudioContext, StudioTab } from '../studio';
import { ComponentDefinition, EnhancementDefinition } from '../../data/components';
import { ItemCategory, ItemInventory } from '../../types/state';
import { calculateComponentEconomy } from '../linter';

type Selected = { kind: 'component' | 'enhancement'; id: string };
const ALL_CATS: ItemCategory[] = ['food', 'material', 'treasure', 'equipment'];
const COMMON_COST_ITEMS = ['stone', 'wood', 'clay', 'vines', 'bones'];

export function createComponentsTab(): StudioTab {
  return {
    id: 'components',
    label: 'Components & Economy',
    mount: (container, ctx) => mountComponentsTab(container, ctx)
  };
}

function mountComponentsTab(container: HTMLElement, ctx: StudioContext): void {
  const { ui } = ctx;
  const el = ui.el;
  let selected: Selected = { kind: 'component', id: Object.keys(ctx.draft.components)[0] };

  const listHost = el('div', { class: 'cf-list' });
  const editorHost = el('div', { class: 'cf-list' });
  const econHost = el('div', { class: 'cf-list' });
  const colonyHost = el('div', { class: 'cf-list' });

  const factOptions = (allowNone: boolean) => [
    ...(allowNone ? [{ value: '', label: '(none — known Day 1)' }] : []),
    ...Object.values(ctx.draft.facts).map((f) => ({ value: f.id, label: `${f.name} (${f.id})` }))
  ];

  const edited = (): void => {
    ctx.onCatalogEdited();
    renderEconomy();
    renderColony();
  };

  const renderList = (): void => {
    const items: HTMLElement[] = [el('div', { class: 'cf-card-title', text: 'Rooms / Components' })];
    for (const comp of Object.values(ctx.draft.components)) {
      items.push(
        el(
          'button',
          {
            class: `cf-list-item${selected.kind === 'component' && selected.id === comp.id ? ' active' : ''}`,
            on: {
              click: () => {
                selected = { kind: 'component', id: comp.id };
                renderAll();
              }
            }
          },
          [
            el('span', { text: comp.name }),
            el('span', { class: 'cf-sub', text: `P${comp.phaseAvailable}` })
          ]
        )
      );
    }
    items.push(el('div', { class: 'cf-card-title', style: 'margin-top:8px;', text: 'Tunnel Enhancements' }));
    for (const enh of Object.values(ctx.draft.enhancements)) {
      items.push(
        el(
          'button',
          {
            class: `cf-list-item${selected.kind === 'enhancement' && selected.id === enh.id ? ' active' : ''}`,
            on: {
              click: () => {
                selected = { kind: 'enhancement', id: enh.id };
                renderAll();
              }
            }
          },
          [el('span', { text: enh.name })]
        )
      );
    }
    listHost.replaceChildren(...items);
  };

  const costFields = (cost: ItemInventory): HTMLElement =>
    el(
      'div',
      { class: 'cf-form-grid-3' },
      COMMON_COST_ITEMS.map((itemId) =>
        ui.numberField(
          ctx.draft.items[itemId]?.name ?? itemId,
          cost[itemId] ?? 0,
          (v) => {
            const clamped = Math.max(0, Math.floor(v));
            if (clamped <= 0) delete cost[itemId];
            else cost[itemId] = clamped;
            edited();
          },
          { min: 0 }
        )
      )
    );

  const renderEditor = (): void => {
    editorHost.replaceChildren();
    if (selected.kind === 'component') {
      const c: ComponentDefinition | undefined = ctx.draft.components[selected.id as ComponentDefinition['id']];
      if (!c) return;
      editorHost.append(
        ui.card(`Component • ${c.id}`, [
          el('div', { class: 'cf-form-grid' }, [
            ui.textField('Name', c.name, (v) => { c.name = v; edited(); renderList(); }, { full: true }),
            ui.textField('Description', c.description, (v) => { c.description = v; edited(); }, { multiline: true }),
            ui.selectField('Required Fact', c.requiredFact ?? '', factOptions(true), (v) => { c.requiredFact = v === '' ? null : v; edited(); }, true),
            ui.numberField('Build ticks', c.buildTicks, (v) => { c.buildTicks = Math.max(1, v); edited(); }, { min: 1, step: 10 }),
            ui.numberField('Max workers', c.maxWorkers, (v) => { c.maxWorkers = Math.max(0, v); edited(); }, { min: 0 }),
            ui.numberField('Bed capacity', c.bedCapacity, (v) => { c.bedCapacity = Math.max(0, v); edited(); }, { min: 0 }),
            ui.numberField('Egg capacity', c.eggCapacity, (v) => { c.eggCapacity = Math.max(0, v); edited(); }, { min: 0 }),
            ui.numberField('Bulk Storage Capacity', c.storageCapacity, (v) => { c.storageCapacity = Math.max(0, v); edited(); }, { min: 0, step: 10 })
          ]),
          ui.sub('Accepted Storage Categories'),
          el(
            'div',
            { class: 'cf-chip-row' },
            ALL_CATS.map((cat) =>
              ui.checkChip(cat, c.acceptedTags.includes(cat), (on) => {
                if (on && !c.acceptedTags.includes(cat)) c.acceptedTags.push(cat);
                if (!on) c.acceptedTags = c.acceptedTags.filter((x) => x !== cat);
                edited();
              })
            )
          ),
          ui.sub('Material cost (Record<ItemId, number>)'),
          costFields(c.cost),
          c.emissions
            ? el('div', {}, [
                ui.sub('Environment emissions'),
                el('div', { class: 'cf-form-grid-3' }, [
                  ui.numberField('Heat', c.emissions.heat, (v) => { if (c.emissions) c.emissions.heat = v; edited(); }),
                  ui.numberField('Light', c.emissions.light, (v) => { if (c.emissions) c.emissions.light = v; edited(); }),
                  ui.numberField('Smoke', c.emissions.smoke, (v) => { if (c.emissions) c.emissions.smoke = v; edited(); })
                ])
              ])
            : null
        ])
      );
    } else {
      const e: EnhancementDefinition | undefined = ctx.draft.enhancements[selected.id as EnhancementDefinition['id']];
      if (!e) return;
      editorHost.append(
        ui.card(`Enhancement • ${e.id}`, [
          el('div', { class: 'cf-form-grid' }, [
            ui.textField('Name', e.name, (v) => { e.name = v; edited(); renderList(); }, { full: true }),
            ui.textField('Description', e.description, (v) => { e.description = v; edited(); }, { multiline: true }),
            ui.selectField('Required Fact', e.requiredFact, factOptions(false), (v) => { e.requiredFact = v; edited(); }, true)
          ]),
          ui.sub('Material cost'),
          costFields(e.cost)
        ])
      );
    }
  };

  const fmt = (n: number, digits = 2): string => (Number.isInteger(n) ? String(n) : n.toFixed(digits));

  const renderEconomy = (): void => {
    econHost.replaceChildren();
    if (selected.kind === 'component') {
      const c = ctx.draft.components[selected.id as ComponentDefinition['id']];
      if (!c) return;
      const m = calculateComponentEconomy(c);
      econHost.append(
        el('div', { class: 'cf-metric-grid' }, [
          ui.metric('Critter-hours to build', fmt(m.critterHoursToBuild), 'gold'),
          ui.metric('Build time @1x (1 critter)', `${fmt(m.buildSecondsAt1x, 1)}s`),
          ui.metric('Cost items / bulk / trips', `${m.totalMaterialCost} / ${m.totalCostBulk} / ${m.estimatedHaulTrips}`),
          ui.metric('Daily rations per adult', fmt(m.adultRationsPerDay)),
          ui.metric('Daily output per worker', m.dailyFoodOutputPerWorker > 0 ? `${fmt(m.dailyFoodOutputPerWorker)} grubs` : '—', 'gold'),
          ui.metric('Daily output (full staff)', m.dailyFoodOutputFullSlot > 0 ? `${fmt(m.dailyFoodOutputFullSlot)} grubs` : '—'),
          ui.metric(
            'Critters supported / staffed slot',
            m.crittersSupportedPerStaffedSlot > 0 ? fmt(m.crittersSupportedPerStaffedSlot) : '—',
            m.netSurplusCrittersFullSlot < 0 ? 'warn' : 'teal'
          ),
          ui.metric('Net surplus mouths (slot − staff)', m.dailyFoodOutputFullSlot > 0 ? fmt(m.netSurplusCrittersFullSlot) : '—', m.netSurplusCrittersFullSlot < 0 ? 'warn' : 'teal'),
          m.dailyWoodBurnWhenLit > 0 ? ui.metric('Wood burned / day (lit)', fmt(m.dailyWoodBurnWhenLit)) : null,
          m.foodReserveCritterDays > 0 ? ui.metric('Food bulk reserve (critter-days)', fmt(m.foodReserveCritterDays)) : null,
          c.bedCapacity > 0 ? ui.metric('Den Beds', String(c.bedCapacity)) : null,
          c.eggCapacity > 0 ? ui.metric('Egg Nest Slots', String(c.eggCapacity)) : null
        ])
      );
    } else {
      const e = ctx.draft.enhancements[selected.id as EnhancementDefinition['id']];
      if (!e) return;
      const total = Object.values(e.cost).reduce((s, n) => s + Math.max(0, n), 0);
      econHost.append(
        el('div', { class: 'cf-metric-grid' }, [
          ui.metric('Total materials', String(total), 'gold')
        ])
      );
    }
  };

  const renderColony = (): void => {
    const rows = Object.values(ctx.draft.components).map((c) => {
      const m = calculateComponentEconomy(c);
      return el('tr', {}, [
        el('td', { text: c.name }),
        el('td', { text: fmt(m.critterHoursToBuild) }),
        el('td', { text: `${m.totalMaterialCost} (${m.totalCostBulk}b)` }),
        el('td', { text: m.dailyFoodOutputPerWorker > 0 ? fmt(m.dailyFoodOutputPerWorker) : '—' }),
        el('td', { text: m.crittersSupportedPerStaffedSlot > 0 ? fmt(m.crittersSupportedPerStaffedSlot) : '—' })
      ]);
    });
    colonyHost.replaceChildren(
      el('table', { class: 'roster-table', style: 'font-size:11.5px;' }, [
        el('thead', {}, [
          el('tr', {}, ['Room', 'Crit-hrs', 'Cost (bulk)', 'Out/worker', 'Supports'].map((h) => el('th', { text: h })))
        ]),
        el('tbody', {}, rows)
      ])
    );
  };

  const renderAll = (): void => {
    renderList();
    renderEditor();
    renderEconomy();
    renderColony();
  };

  container.append(
    el('div', { class: 'cf-pane-grid-3' }, [
      el('div', { class: 'cf-scroll-col' }, [listHost]),
      el('div', { class: 'cf-scroll-col' }, [editorHost]),
      el('div', { class: 'cf-scroll-col' }, [
        ui.card('Live Economy Calculator', [
          ui.sub('1 critter-hour = 50 ticks (1 day = 1200 ticks / 24). Haul trips use item size bulk.'),
          econHost
        ]),
        ui.card('Colony Overview (all rooms)', [colonyHost])
      ])
    ])
  );
  renderAll();
}
