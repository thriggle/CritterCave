import type { StudioContext, StudioTab } from '../studio';
import { DagNode, DagNodeKind, ProgressionDagLintResult } from '../linter';
import { NotionTriggerType } from '../../data/progression';
import { ALL_COGNITIVE_DOMAINS, CognitiveDomain, ComponentType } from '../../types/state';

const ALL_TRIGGERS: NotionTriggerType[] = [
  'low_food',
  'has_eggs',
  'cold_or_dark',
  'high_visibility',
  'has_treasure',
  'multi_chamber',
  'foraged_grubs',
  'foraged_wood',
  'foraged_vines',
  'combat_scratch',
  'shaman_succession'
];

const FACT_CATEGORIES = ['room', 'survival', 'defense', 'diplomacy', 'draconic'] as const;

const COLUMN_TITLES = [
  'Triggers',
  'Notions & Tablets',
  'Ideas (Workshop)',
  'Facts',
  'Unlocks'
];

const NODE_W = 210;
const NODE_H = 46;
const COL_GAP = 70;
const ROW_GAP = 12;
const PAD_X = 20;
const PAD_Y = 40;

interface Selection {
  kind: DagNodeKind;
  rawId: string;
  subKind?: DagNode['subKind'];
}

function kindColors(node: DagNode): { fill: string; stroke: string } {
  if (node.hasError) return { fill: '#4a1f24', stroke: '#eb5e55' };
  switch (node.kind) {
    case 'trigger':
      return { fill: '#27323f', stroke: '#8fa4bf' };
    case 'notion':
      return node.subtitle.startsWith('Flawed')
        ? { fill: '#392840', stroke: '#d19cff' }
        : { fill: '#3a3322', stroke: '#f0be63' };
    case 'tablet':
      return { fill: '#3a2742', stroke: '#c58bff' };
    case 'idea':
      return { fill: '#27404a', stroke: '#72dec2' };
    case 'fact':
      return { fill: '#26402a', stroke: node.hasWarning ? '#f28d49' : '#88d97b' };
    case 'unlock':
      return { fill: '#3d3025', stroke: node.hasWarning ? '#f28d49' : '#e6a36a' };
  }
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  text?: string
): SVGElementTagNameMap[K] {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function createProgressionTab(): StudioTab {
  return {
    id: 'progression',
    label: 'Progression DAG & Linter',
    mount: (container, ctx) => mountProgressionTab(container, ctx)
  };
}

function mountProgressionTab(container: HTMLElement, ctx: StudioContext): void {
  const { ui } = ctx;
  const el = ui.el;
  let selection: Selection | null = null;
  let hideBaseline = false;

  const dagHost = el('div', { class: 'cf-dag-viewport' });
  const lintHost = el('div', { class: 'cf-list' });
  const editorHost = el('div', { class: 'cf-list' });
  const summaryHost = el('div', { class: 'cf-chip-row' });

  const layoutDag = (
    res: ProgressionDagLintResult
  ): { positions: Map<string, { x: number; y: number }>; width: number; height: number } => {
    const columns: DagNode[][] = [[], [], [], [], []];
    for (const n of res.nodes) {
      if (hideBaseline && n.subKind === 'baseline') continue;
      columns[n.column].push(n);
    }
    const positions = new Map<string, { x: number; y: number }>();
    let maxRows = 1;
    columns.forEach((col, ci) => {
      col.forEach((n, ri) => {
        positions.set(n.id, {
          x: PAD_X + ci * (NODE_W + COL_GAP),
          y: PAD_Y + ri * (NODE_H + ROW_GAP)
        });
      });
      maxRows = Math.max(maxRows, col.length);
    });
    return {
      positions,
      width: PAD_X * 2 + 5 * NODE_W + 4 * COL_GAP,
      height: PAD_Y + maxRows * (NODE_H + ROW_GAP) + 20
    };
  };

  const selectionNodeIds = (res: ProgressionDagLintResult): Set<string> => {
    const ids = new Set<string>();
    if (!selection) return ids;
    for (const n of res.nodes) {
      if (n.rawId === selection.rawId && n.kind === selection.kind) ids.add(n.id);
    }
    return ids;
  };

  const renderDag = (): void => {
    const res = ctx.lint();
    const { positions, width, height } = layoutDag(res);
    const selIds = selectionNodeIds(res);
    const svg = svgEl('svg', { width, height, class: 'cf-dag-svg', viewBox: `0 0 ${width} ${height}` });

    // Column headings
    COLUMN_TITLES.forEach((title, ci) => {
      svg.append(
        svgEl(
          'text',
          {
            x: PAD_X + ci * (NODE_W + COL_GAP),
            y: 22,
            fill: '#f0be63',
            'font-size': 12,
            'font-weight': 700
          },
          title.toUpperCase()
        )
      );
    });

    const defs = svgEl('defs');
    const marker = svgEl('marker', {
      id: 'cf-arrow',
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto-start-reverse'
    });
    marker.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#8a95a5' }));
    defs.append(marker);
    svg.append(defs);

    // Edges
    for (const edge of res.edges) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (!a || !b) continue;
      const isBackEdge = a.x >= b.x;
      const highlighted = selIds.has(edge.from) || selIds.has(edge.to);
      let dPath: string;
      if (isBackEdge) {
        const x1 = a.x + NODE_W / 2;
        const y1 = a.y;
        const x2 = b.x + NODE_W / 2;
        const y2 = b.y;
        const arcY = Math.min(y1, y2) - 42;
        dPath = `M ${x1} ${y1} C ${x1} ${arcY}, ${x2} ${arcY}, ${x2} ${y2}`;
      } else {
        const x1 = a.x + NODE_W;
        const y1 = a.y + NODE_H / 2;
        const x2 = b.x;
        const y2 = b.y + NODE_H / 2;
        const mx = (x1 + x2) / 2;
        dPath = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      }
      svg.append(
        svgEl('path', {
          d: dPath,
          fill: 'none',
          stroke: edge.broken
            ? '#eb5e55'
            : highlighted
              ? '#ffe29a'
              : edge.prerequisite
                ? '#65b8d9'
                : '#5a6678',
          'stroke-width': highlighted ? 2.4 : 1.3,
          'stroke-dasharray': edge.broken ? '5 4' : edge.prerequisite ? '4 3' : '',
          'marker-end': 'url(#cf-arrow)',
          opacity: highlighted || !selection ? 0.95 : 0.3
        })
      );
    }

    // Nodes
    for (const node of res.nodes) {
      const pos = positions.get(node.id);
      if (!pos) continue;
      const colors = kindColors(node);
      const isSel = selIds.has(node.id);
      const g = svgEl('g', {
        class: 'cf-dag-node',
        transform: `translate(${pos.x}, ${pos.y})`,
        'data-node-id': node.id
      });
      g.append(
        svgEl('rect', {
          width: NODE_W,
          height: NODE_H,
          rx: 8,
          fill: colors.fill,
          stroke: isSel ? '#ffffff' : colors.stroke,
          'stroke-width': isSel ? 3 : 1.6
        })
      );
      g.append(
        svgEl(
          'text',
          { x: 10, y: 19, fill: '#f3eadc', 'font-size': 12, 'font-weight': 700 },
          truncate(node.label, 30)
        )
      );
      g.append(
        svgEl(
          'text',
          { x: 10, y: 35, fill: '#b8afa2', 'font-size': 10 },
          truncate(node.subtitle, 36)
        )
      );
      if (node.hasError || node.hasWarning) {
        g.append(
          svgEl(
            'text',
            { x: NODE_W - 18, y: 19, fill: node.hasError ? '#ff8b84' : '#ffb06a', 'font-size': 14 },
            node.hasError ? '⛔' : '⚠'
          )
        );
      }
      g.addEventListener('click', () => {
        selection = { kind: node.kind, rawId: node.rawId, subKind: node.subKind };
        renderDag();
        renderEditor();
      });
      svg.append(g);
    }

    dagHost.replaceChildren(svg);
  };

  const renderLint = (): void => {
    const res = ctx.lint();
    summaryHost.replaceChildren(
      el('span', {
        class: `cf-pill ${res.errors.length ? 'cf-pill-err' : 'cf-pill-ok'}`,
        text: `${res.errors.length} errors`
      }),
      el('span', {
        class: `cf-pill ${res.warnings.length ? 'cf-pill-warn' : 'cf-pill-ok'}`,
        text: `${res.warnings.length} warnings`
      }),
      el('span', { class: 'cf-pill cf-pill-ok', text: `${res.nodes.length} nodes • ${res.edges.length} edges` })
    );
    if (res.issues.length === 0) {
      lintHost.replaceChildren(
        el('div', { class: 'cf-lint-item', style: 'background:rgba(136,217,123,.14);border:1px solid rgba(136,217,123,.4);color:#c7f5bd;', text: '✔ Progression graph is clean: no dead-ends, orphans, broken requiredFact IDs, or cycles.' })
      );
      return;
    }
    lintHost.replaceChildren(
      ...res.issues.map((issue) =>
        el('div', {
          class: `cf-lint-item ${issue.severity}`,
          style: 'cursor:pointer;',
          text: `${issue.severity === 'error' ? '⛔' : '⚠'} [${issue.code}] ${issue.message}`,
          on: {
            click: () => {
              if (issue.entityType === 'notion') selection = { kind: 'notion', rawId: issue.entityId };
              else if (issue.entityType === 'fact') selection = { kind: 'fact', rawId: issue.entityId };
              else if (issue.entityType === 'tablet') selection = { kind: 'tablet', rawId: issue.entityId };
              else if (issue.entityType === 'component')
                selection = { kind: 'unlock', rawId: issue.entityId, subKind: 'component' };
              else if (issue.entityType === 'enhancement')
                selection = { kind: 'unlock', rawId: issue.entityId, subKind: 'enhancement' };
              else if (issue.entityType === 'item')
                selection = { kind: 'unlock', rawId: issue.entityId, subKind: 'equipment' };
              else return;
              renderDag();
              renderEditor();
            }
          }
        })
      )
    );
  };

  const edited = (): void => {
    ctx.onCatalogEdited();
    renderDag();
    renderLint();
  };

  const factOptions = (): Array<{ value: string; label: string }> =>
    Object.values(ctx.draft.facts).map((f) => ({ value: f.id, label: `${f.name} (${f.id})` }));

  const renderEditor = (): void => {
    editorHost.replaceChildren();
    if (!selection) {
      editorHost.append(
        ui.sub('Click any node in the graph (or a lint issue) to edit its properties inline.')
      );
      return;
    }
    const sel = selection;
    const d = ctx.draft;

    if (sel.kind === 'notion' || sel.kind === 'idea') {
      const notion = d.notions[sel.rawId];
      if (!notion) {
        const tablet = d.tablets[sel.rawId];
        if (tablet && sel.kind === 'idea') {
          selection = { kind: 'tablet', rawId: sel.rawId };
          renderEditor();
          return;
        }
        editorHost.append(ui.sub(`Notion "${sel.rawId}" no longer exists.`));
        return;
      }
      const triggers = new Set<NotionTriggerType>(notion.triggers ?? []);
      const requiredFacts = new Set<string>(notion.requiredFacts ?? []);
      const requiredBuiltComponents = new Set<ComponentType>(
        notion.requiredBuiltComponents ?? []
      );
      editorHost.append(
        ui.card(`Notion • ${notion.id}`, [
          ui.checkChip('Flawed Misconception (Sifted in Workshop)', Boolean(notion.isFlawed), (on) => {
            notion.isFlawed = on;
            if (on) notion.unlocksFactId = '';
            edited();
            renderEditor();
          }),
          el('div', { class: 'cf-form-grid' }, [
            ui.textField('Name', notion.name, (v) => { notion.name = v; edited(); }, { full: true }),
            ui.textField('Description', notion.description, (v) => { notion.description = v; edited(); }, { multiline: true }),
            ...(notion.isFlawed
              ? [
                  ui.textField(
                    'Workshop Refutation',
                    notion.flawedRefutation ?? '',
                    (v) => {
                      notion.flawedRefutation = v;
                      edited();
                    },
                    { multiline: true }
                  )
                ]
              : [
                  ui.selectField(
                    'Unlocks Fact',
                    notion.unlocksFactId,
                    factOptions(),
                    (v) => {
                      notion.unlocksFactId = v;
                      edited();
                      renderEditor();
                    },
                    true
                  )
                ]),
            ui.selectField(
              'Primary Cognitive Domain',
              notion.primaryDomain ?? 'crafting',
              ALL_COGNITIVE_DOMAINS.map((dom) => ({ value: dom, label: dom })),
              (v) => {
                notion.primaryDomain = v as CognitiveDomain;
                edited();
              }
            ),
            ui.numberField('Ponder ticks', notion.ponderTicks, (v) => { notion.ponderTicks = Math.max(1, v); edited(); }, { min: 1, step: 20 }),
            ui.numberField('Base weight', notion.baseWeight ?? 1, (v) => { notion.baseWeight = Math.max(0, v); edited(); }, { min: 0, step: 0.1 }),
            ui.textField(
              'Witness tags (comma-separated)',
              (notion.witnessTags ?? []).join(', '),
              (v) => {
                notion.witnessTags = v.split(',').map((s) => s.trim()).filter(Boolean);
                edited();
              },
              { full: true }
            )
          ]),
          ui.sub('Sparking triggers (soft boosts)'),
          el(
            'div',
            { class: 'cf-chip-row' },
            ALL_TRIGGERS.map((trig) =>
              ui.checkChip(trig, triggers.has(trig), (on) => {
                if (on) triggers.add(trig);
                else triggers.delete(trig);
                notion.triggers = Array.from(triggers);
                edited();
              })
            )
          ),
          ui.sub('Required Facts (hard gate before sparking)'),
          el(
            'div',
            { class: 'cf-chip-row' },
            Object.values(d.facts).map((fact) =>
              ui.checkChip(fact.id, requiredFacts.has(fact.id), (on) => {
                if (on) requiredFacts.add(fact.id);
                else requiredFacts.delete(fact.id);
                notion.requiredFacts = Array.from(requiredFacts);
                if (notion.requiredFacts.length === 0) delete notion.requiredFacts;
                edited();
              })
            )
          ),
          ui.sub('Required Built Rooms in active cave (hard gate before sparking)'),
          el(
            'div',
            { class: 'cf-chip-row' },
            Object.values(d.components).map((comp) =>
              ui.checkChip(comp.id, requiredBuiltComponents.has(comp.id), (on) => {
                if (on) requiredBuiltComponents.add(comp.id);
                else requiredBuiltComponents.delete(comp.id);
                notion.requiredBuiltComponents = Array.from(requiredBuiltComponents);
                if (notion.requiredBuiltComponents.length === 0) {
                  delete notion.requiredBuiltComponents;
                }
                edited();
              })
            )
          ),
          ui.checkChip(
            'Requires Excavated Large Chamber in active cave',
            Boolean(notion.requiresLargeChamber),
            (on) => {
              if (on) notion.requiresLargeChamber = true;
              else delete notion.requiresLargeChamber;
              edited();
            }
          ),
          ui.sub('Trait weights (shaman imagination / awareness / self-reflection)'),
          el('div', { class: 'cf-form-grid-3' }, [
            ui.numberField('Imag.', notion.traitWeights?.imagination ?? 0, (v) => { notion.traitWeights = { ...notion.traitWeights, imagination: v }; edited(); }, { step: 0.1 }),
            ui.numberField('Aware.', notion.traitWeights?.awareness ?? 0, (v) => { notion.traitWeights = { ...notion.traitWeights, awareness: v }; edited(); }, { step: 0.1 }),
            ui.numberField('Self-ref.', notion.traitWeights?.selfReflection ?? 0, (v) => { notion.traitWeights = { ...notion.traitWeights, selfReflection: v }; edited(); }, { step: 0.1 })
          ]),
          ui.button('Delete Notion', () => {
            delete d.notions[notion.id];
            selection = null;
            edited();
            renderEditor();
          }, 'btn-danger')
        ])
      );
      return;
    }

    if (sel.kind === 'fact') {
      const fact = d.facts[sel.rawId];
      if (!fact) {
        editorHost.append(ui.sub(`Fact "${sel.rawId}" is missing from FACT_CATALOG.`));
        editorHost.append(
          ui.button(`Create Fact "${sel.rawId}"`, () => {
            d.facts[sel.rawId] = { id: sel.rawId, name: sel.rawId, description: '', category: 'room' };
            edited();
            renderEditor();
          }, 'btn-teal')
        );
        return;
      }
      const isBaseline = d.baselineDay1Facts.includes(fact.id);
      editorHost.append(
        ui.card(`Fact • ${fact.id}`, [
          el('div', { class: 'cf-form-grid' }, [
            ui.textField('Name', fact.name, (v) => { fact.name = v; edited(); }, { full: true }),
            ui.textField('Description', fact.description, (v) => { fact.description = v; edited(); }, { multiline: true }),
            ui.selectField('Category', fact.category, FACT_CATEGORIES.map((c) => ({ value: c, label: c })), (v) => { fact.category = v as typeof fact.category; edited(); }, true)
          ]),
          ui.checkChip('Baseline Day 1 Fact', isBaseline, (on) => {
            const idx = d.baselineDay1Facts.indexOf(fact.id);
            if (on && idx < 0) d.baselineDay1Facts.push(fact.id);
            if (!on && idx >= 0) d.baselineDay1Facts.splice(idx, 1);
            edited();
          }),
          ui.button('Delete Fact', () => {
            delete d.facts[fact.id];
            const idx = d.baselineDay1Facts.indexOf(fact.id);
            if (idx >= 0) d.baselineDay1Facts.splice(idx, 1);
            selection = null;
            edited();
            renderEditor();
          }, 'btn-danger')
        ])
      );
      return;
    }

    if (sel.kind === 'tablet') {
      const tablet = d.tablets[sel.rawId];
      if (!tablet) {
        editorHost.append(ui.sub(`Tablet "${sel.rawId}" no longer exists.`));
        return;
      }
      editorHost.append(
        ui.card(`Draconic Tablet • ${tablet.id}`, [
          el('div', { class: 'cf-form-grid' }, [
            ui.textField('Name', tablet.name, (v) => { tablet.name = v; edited(); }, { full: true }),
            ui.textField('Description', tablet.description, (v) => { tablet.description = v; edited(); }, { multiline: true }),
            ui.selectField('Reveals Fact', tablet.unlocksFactId, factOptions(), (v) => { tablet.unlocksFactId = v; edited(); }, true),
            ui.numberField('Decode ticks', tablet.decodeTicks, (v) => { tablet.decodeTicks = Math.max(1, v); edited(); }, { min: 1, step: 20 })
          ]),
          ui.button('Delete Tablet', () => {
            delete d.tablets[tablet.id];
            selection = null;
            edited();
            renderEditor();
          }, 'btn-danger')
        ])
      );
      return;
    }

    if (sel.kind === 'unlock' && sel.subKind === 'component') {
      const comp = d.components[sel.rawId as keyof typeof d.components];
      if (comp) {
        editorHost.append(
          ui.card(`Room • ${comp.name}`, [
            ui.selectField(
              'Required Fact',
              comp.requiredFact ?? '',
              [{ value: '', label: '(none — known Day 1)' }, ...factOptions()],
              (v) => { comp.requiredFact = v === '' ? null : v; edited(); },
              true
            ),
            ui.sub('Full cost & capacity editing lives in the Components & Economy tab.')
          ])
        );
        return;
      }
    }

    if (sel.kind === 'unlock' && sel.subKind === 'enhancement') {
      const enh = d.enhancements[sel.rawId as keyof typeof d.enhancements];
      if (enh) {
        editorHost.append(
          ui.card(`Tunnel Mod • ${enh.name}`, [
            ui.selectField('Required Fact', enh.requiredFact, factOptions(), (v) => { enh.requiredFact = v; edited(); }, true)
          ])
        );
        return;
      }
    }

    if (sel.kind === 'unlock' && sel.subKind === 'equipment') {
      const gear = d.items[sel.rawId];
      if (gear) {
        editorHost.append(
          ui.card(`Craftable Gear • ${gear.name}`, [
            ui.selectField(
              'Required Fact',
              gear.requiredFact ?? '',
              [{ value: '', label: '(none — known Day 1)' }, ...factOptions()],
              (v) => {
                gear.requiredFact = v === '' ? null : v;
                edited();
              },
              true
            ),
            ui.sub('Full recipe & stat editing lives in the Items & Gear tab.')
          ])
        );
        return;
      }
    }

    editorHost.append(
      ui.card(`${sel.kind} • ${sel.rawId}`, [
        ui.sub(
          sel.kind === 'trigger'
            ? 'Triggers and prerequisite pills are derived from Notion triggers[], requiredFacts[], requiredBuiltComponents[], requiresLargeChamber, and Surface Forage outcomes.'
            : 'This node is derived from catalog data and has no direct editor.'
        )
      ])
    );
  };

  const promptNewId = (what: string): string | null => {
    const raw = window.prompt(`New ${what} id (snake_case):`, '');
    if (!raw) return null;
    const id = raw.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    return id.length > 0 ? id : null;
  };

  const toolbar = el('div', { class: 'cf-card-header', style: 'padding:0 2px;' }, [
    el('div', { class: 'cf-chip-row' }, [
      ui.button('+ Notion', () => {
        const id = promptNewId('Notion');
        if (!id) return;
        if (ctx.draft.notions[id]) return ctx.toast(`Notion "${id}" already exists.`, 'warn');
        ctx.draft.notions[id] = { id, name: id, description: '', unlocksFactId: '', ponderTicks: 300, triggers: [], baseWeight: 1 };
        selection = { kind: 'notion', rawId: id };
        edited();
        renderEditor();
      }, 'btn-teal'),
      ui.button('+ Fact', () => {
        const id = promptNewId('Fact');
        if (!id) return;
        if (ctx.draft.facts[id]) return ctx.toast(`Fact "${id}" already exists.`, 'warn');
        ctx.draft.facts[id] = { id, name: id, description: '', category: 'room' };
        selection = { kind: 'fact', rawId: id };
        edited();
        renderEditor();
      }, 'btn-teal'),
      ui.button('+ Tablet', () => {
        const id = promptNewId('Tablet');
        if (!id) return;
        if (ctx.draft.tablets[id]) return ctx.toast(`Tablet "${id}" already exists.`, 'warn');
        ctx.draft.tablets[id] = { id, name: id, description: '', decodeTicks: 500, unlocksFactId: '' };
        selection = { kind: 'tablet', rawId: id };
        edited();
        renderEditor();
      }, 'btn-teal'),
      ui.checkChip('Hide Day-1 baseline node', hideBaseline, (on) => {
        hideBaseline = on;
        renderDag();
      })
    ]),
    summaryHost
  ]);

  container.append(
    el('div', { class: 'cf-pane-grid-2' }, [
      el('div', { style: 'display:flex;flex-direction:column;gap:8px;min-height:0;' }, [
        toolbar,
        dagHost
      ]),
      el('div', { class: 'cf-scroll-col' }, [
        ui.card('Inline Editor', [editorHost]),
        ui.card('Live Graph Linter', [lintHost])
      ])
    ])
  );

  renderDag();
  renderLint();
  renderEditor();
}
