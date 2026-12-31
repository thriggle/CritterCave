import { ItemDefinition } from '../../data/items';
import { ComponentType, EquipSlotKind, ItemCategory } from '../../types/state';
import type { StudioContext, StudioTab } from '../studio';

const CATEGORIES: ItemCategory[] = ['food', 'material', 'treasure', 'equipment'];
const CRAFT_STATIONS: ComponentType[] = ['shaman_workshop', 'armory'];
const COMMON_CRAFT_MATERIALS = ['wood', 'stone', 'vines', 'leaves', 'bones', 'clay'];

export function createItemsTab(): StudioTab {
  return {
    id: 'items',
    label: 'Items & Gear',
    mount: (container, ctx) => mountItemsTab(container, ctx)
  };
}

function mountItemsTab(container: HTMLElement, ctx: StudioContext): void {
  const { ui } = ctx;
  const el = ui.el;
  let selectedId = Object.keys(ctx.draft.items)[0] ?? '';

  const listHost = el('div', { class: 'cf-list' });
  const editorHost = el('div', { class: 'cf-list' });

  const edited = (): void => {
    ctx.onCatalogEdited();
    renderList();
  };

  const renderList = (): void => {
    const items: HTMLElement[] = [
      el('div', { class: 'cf-card-title', text: `Item Catalog (${Object.keys(ctx.draft.items).length})` })
    ];

    for (const cat of CATEGORIES) {
      const group = Object.values(ctx.draft.items).filter((it) => it.category === cat);
      if (group.length === 0) continue;
      items.push(el('div', { class: 'cf-sub', style: 'margin-top:6px;text-transform:uppercase;', text: cat }));
      for (const it of group) {
        items.push(
          el(
            'button',
            {
              class: `cf-list-item${selectedId === it.id ? ' active' : ''}`,
              on: {
                click: () => {
                  selectedId = it.id;
                  renderList();
                  renderEditor();
                }
              }
            },
            [
              el('span', { text: it.name }),
              el('span', { class: 'cf-sub', text: `sz ${it.size}` })
            ]
          )
        );
      }
    }

    items.push(
      ui.button(
        '+ New Item',
        () => {
          let n = Object.keys(ctx.draft.items).length + 1;
          let id = `custom_item_${n}`;
          while (ctx.draft.items[id]) id = `custom_item_${++n}`;
          ctx.draft.items[id] = {
            id,
            name: 'New Item',
            description: 'Custom catalog item.',
            category: 'material',
            size: 1,
            tags: ['material'],
            materials: ['stone'],
            wealth: 0,
            influencePerUnit: 1
          };
          selectedId = id;
          edited();
          renderEditor();
        },
        'btn-teal'
      )
    );

    listHost.replaceChildren(...items);
  };

  const renderEditor = (): void => {
    editorHost.replaceChildren();
    const item: ItemDefinition | undefined = ctx.draft.items[selectedId];
    if (!item) {
      editorHost.append(ui.sub('Select an item to edit.'));
      return;
    }

    const equipFields: HTMLElement[] =
      item.category === 'equipment'
        ? [
            ui.selectField(
              'Equip Slot',
              item.equipSlot ?? 'hand',
              [
                { value: 'hand', label: 'Hand (Main / Off)' },
                { value: 'head', label: 'Head (Hat / Helm)' },
                { value: 'body', label: 'Body (Cloak / Armor)' }
              ],
              (v) => {
                item.equipSlot = v as EquipSlotKind;
                edited();
              }
            ),
            ui.numberField(
              'Hands Required (1 or 2)',
              item.handsRequired ?? 1,
              (v) => {
                item.handsRequired = v >= 2 ? 2 : 1;
                edited();
              },
              { min: 1, max: 2 }
            ),
            ui.numberField(
              'Carry Bulk Bonus',
              item.statModifiers?.carryBulk ?? 0,
              (v) => {
                item.statModifiers = { ...(item.statModifiers ?? {}), carryBulk: v };
                edited();
              },
              { min: -5, max: 20 }
            ),
            ui.numberField(
              'Stealth Bonus',
              item.statModifiers?.stealth ?? 0,
              (v) => {
                item.statModifiers = { ...(item.statModifiers ?? {}), stealth: v };
                edited();
              },
              { min: -5, max: 10 }
            ),
            ui.numberField(
              'Bravery Bonus',
              item.statModifiers?.bravery ?? 0,
              (v) => {
                item.statModifiers = { ...(item.statModifiers ?? {}), bravery: v };
                edited();
              },
              { min: -5, max: 10 }
            ),
            ui.numberField(
              'Armor',
              item.statModifiers?.armor ?? 0,
              (v) => {
                item.statModifiers = { ...(item.statModifiers ?? {}), armor: Math.max(0, v) };
                edited();
              },
              { min: 0, max: 10 }
            ),
            ui.selectField(
              'Required Fact to Craft',
              item.requiredFact ?? '',
              [
                { value: '', label: '(none — known Day 1)' },
                ...Object.values(ctx.draft.facts).map((f) => ({
                  value: f.id,
                  label: `${f.name} (${f.id})`
                }))
              ],
              (v) => {
                item.requiredFact = v === '' ? null : v;
                edited();
              },
              true
            ),
            ui.numberField(
              'Craft Ticks',
              item.craftTicks ?? 140,
              (v) => {
                item.craftTicks = Math.max(10, Math.floor(v));
                edited();
              },
              { min: 10, step: 10 }
            )
          ]
        : [];

    const craftRecipeSection: HTMLElement[] =
      item.category === 'equipment'
        ? [
            ui.sub('Crafted At Stations'),
            el(
              'div',
              { class: 'cf-chip-row' },
              CRAFT_STATIONS.map((station) =>
                ui.checkChip(station, (item.craftedAt ?? []).includes(station), (on) => {
                  const cur = new Set<ComponentType>(item.craftedAt ?? []);
                  if (on) cur.add(station);
                  else cur.delete(station);
                  item.craftedAt = Array.from(cur);
                  edited();
                })
              )
            ),
            ui.sub('Crafting Material Cost (Record<ItemId, number>)'),
            el(
              'div',
              { class: 'cf-form-grid-3' },
              COMMON_CRAFT_MATERIALS.map((matId) =>
                ui.numberField(
                  ctx.draft.items[matId]?.name ?? matId,
                  item.craftCost?.[matId] ?? 0,
                  (v) => {
                    const next = { ...(item.craftCost ?? {}) };
                    const clamped = Math.max(0, Math.floor(v));
                    if (clamped <= 0) delete next[matId];
                    else next[matId] = clamped;
                    item.craftCost = next;
                    edited();
                  },
                  { min: 0 }
                )
              )
            )
          ]
        : [];

    editorHost.append(
      ui.card(`Item • ${item.id}`, [
        el('div', { class: 'cf-form-grid' }, [
          ui.textField('Name', item.name, (v) => { item.name = v; edited(); }, { full: true }),
          ui.textField('Description', item.description, (v) => { item.description = v; edited(); }, { multiline: true }),
          ui.selectField(
            'Category',
            item.category,
            CATEGORIES.map((c) => ({ value: c, label: c })),
            (v) => {
              item.category = v as ItemCategory;
              edited();
              renderEditor();
            }
          ),
          ui.numberField('Size (Bulk Units)', item.size, (v) => { item.size = Math.max(0.5, v); edited(); }, { min: 0.5, step: 0.5 }),
          ui.textField('Tags (comma-separated)', item.tags.join(', '), (v) => {
            item.tags = v.split(',').map((s) => s.trim()).filter(Boolean);
            edited();
          }, { full: true }),
          ui.textField('Materials (comma-separated)', item.materials.join(', '), (v) => {
            item.materials = v.split(',').map((s) => s.trim()).filter(Boolean);
            edited();
          }, { full: true }),
          ui.numberField('Wealth Value', item.wealth, (v) => { item.wealth = Math.max(0, v); edited(); }, { min: 0 }),
          ui.numberField('Material Influence / unit', item.influencePerUnit, (v) => { item.influencePerUnit = Math.max(0, v); edited(); }, { min: 0, step: 0.5 }),
          ...(item.category === 'food'
            ? [
                ui.numberField('Nutrition', item.nutrition ?? 48, (v) => { item.nutrition = Math.max(0, v); edited(); }, { min: 0 }),
                ui.numberField('Instant Heal HP', item.healInstant ?? 0, (v) => { item.healInstant = Math.max(0, v); edited(); }, { min: 0 })
              ]
            : []),
          ...equipFields
        ]),
        ...craftRecipeSection
      ])
    );
  };

  container.append(
    el('div', { class: 'cf-pane-grid-2', style: 'grid-template-columns:280px minmax(0,1fr);' }, [
      el('div', { class: 'cf-scroll-col' }, [listHost]),
      el('div', { class: 'cf-scroll-col' }, [editorHost])
    ])
  );

  renderList();
  renderEditor();
}
