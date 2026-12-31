import './studio.css';

import {
  applyCatalogBundleInMemory,
  CatalogBundle,
  getCatalogBundle,
  resetCatalogBundleToDefaults
} from '../data/catalogRegistry';
import { GameState } from '../types/state';
import { lintCatalogBundle, ProgressionDagLintResult } from './linter';
import { createComponentsTab } from './tabs/componentsTab';
import { createGodModeTab } from './tabs/godModeTab';
import { createItemsTab } from './tabs/itemsTab';
import { createMissionsTab } from './tabs/missionsTab';
import { createProgressionTab } from './tabs/progressionTab';
import { createVisualsTab } from './tabs/visualsTab';

export interface DevToolkitHooks {
  getState: () => GameState;
  setState: (next: GameState) => void;
  notifyStateChanged: () => void;
}

export interface DevToolkitController {
  toggle: () => void;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
}

// ============================================================================
// Tiny DOM helper kit shared by every tab (passed through StudioContext.ui)
// ============================================================================

export type UiChild = Node | string | number | null | undefined | false;

export interface UiElProps {
  class?: string;
  text?: string;
  style?: string;
  title?: string;
  attrs?: Record<string, string>;
  props?: Record<string, unknown>;
  on?: Record<string, (e: Event) => void>;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: UiElProps = {},
  children: UiChild[] = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.style) node.style.cssText = props.style;
  if (props.title) node.title = props.title;
  if (props.attrs) {
    for (const [k, v] of Object.entries(props.attrs)) node.setAttribute(k, v);
  }
  if (props.props) Object.assign(node, props.props);
  if (props.on) {
    for (const [evt, handler] of Object.entries(props.on)) node.addEventListener(evt, handler);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'number' ? String(child) : child);
  }
  return node;
}

export interface SelectOption {
  value: string;
  label: string;
}

export interface NumberFieldOpts {
  min?: number;
  max?: number;
  step?: number;
  full?: boolean;
}

export interface TextFieldOpts {
  multiline?: boolean;
  full?: boolean;
  readOnly?: boolean;
}

export interface StudioUi {
  el: typeof el;
  card: (title: string, children: UiChild[], headerExtras?: UiChild[]) => HTMLElement;
  field: (label: string, input: HTMLElement, full?: boolean) => HTMLElement;
  textField: (
    label: string,
    value: string,
    onChange: (v: string) => void,
    opts?: TextFieldOpts
  ) => HTMLElement;
  numberField: (
    label: string,
    value: number,
    onChange: (v: number) => void,
    opts?: NumberFieldOpts
  ) => HTMLElement;
  selectField: (
    label: string,
    value: string,
    options: SelectOption[],
    onChange: (v: string) => void,
    full?: boolean
  ) => HTMLElement;
  colorField: (label: string, value: string, onChange: (v: string) => void) => HTMLElement;
  checkChip: (label: string, checked: boolean, onChange: (v: boolean) => void) => HTMLElement;
  button: (label: string, onClick: () => void, cls?: string, title?: string) => HTMLButtonElement;
  metric: (label: string, value: string, tone?: 'teal' | 'gold' | 'warn') => HTMLElement;
  bar: (pct: number) => HTMLElement;
  sub: (text: string) => HTMLElement;
}

function toHexColor(value: string): string {
  const v = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v;
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  }
  return '#888888';
}

function createUi(): StudioUi {
  const field = (label: string, input: HTMLElement, full = false): HTMLElement =>
    el('div', { class: `cf-field${full ? ' full' : ''}` }, [el('label', { text: label }), input]);

  return {
    el,
    card: (title, children, headerExtras = []) =>
      el('section', { class: 'cf-card' }, [
        el('div', { class: 'cf-card-header' }, [
          el('h4', { class: 'cf-card-title', text: title }),
          el('div', { style: 'display:flex;gap:6px;align-items:center;' }, headerExtras)
        ]),
        ...children
      ]),
    field,
    textField: (label, value, onChange, opts = {}) => {
      const input = opts.multiline
        ? el('textarea', {
            class: 'cf-textarea',
            props: { value, readOnly: !!opts.readOnly },
            on: { input: (e) => onChange((e.target as HTMLTextAreaElement).value) }
          })
        : el('input', {
            class: 'cf-input',
            props: { type: 'text', value, readOnly: !!opts.readOnly },
            on: { input: (e) => onChange((e.target as HTMLInputElement).value) }
          });
      return field(label, input, opts.full || opts.multiline);
    },
    numberField: (label, value, onChange, opts = {}) => {
      const input = el('input', {
        class: 'cf-input',
        props: {
          type: 'number',
          value: String(value),
          min: opts.min !== undefined ? String(opts.min) : '',
          max: opts.max !== undefined ? String(opts.max) : '',
          step: opts.step !== undefined ? String(opts.step) : '1'
        },
        on: {
          input: (e) => {
            const raw = (e.target as HTMLInputElement).value;
            if (raw === '' || raw === '-') return;
            const n = Number(raw);
            if (Number.isFinite(n)) onChange(n);
          }
        }
      });
      return field(label, input, opts.full);
    },
    selectField: (label, value, options, onChange, full = false) => {
      const select = el('select', {
        class: 'cf-select',
        on: { change: (e) => onChange((e.target as HTMLSelectElement).value) }
      });
      let hasValue = false;
      for (const opt of options) {
        if (opt.value === value) hasValue = true;
        select.append(el('option', { text: opt.label, props: { value: opt.value } }));
      }
      if (!hasValue) {
        select.prepend(
          el('option', { text: `⚠ missing: ${value || '(empty)'}`, props: { value } })
        );
      }
      select.value = value;
      return field(label, select, full);
    },
    colorField: (label, value, onChange) => {
      const text = el('input', {
        class: 'cf-input',
        props: { type: 'text', value },
        style: 'flex:1;'
      });
      const color = el('input', {
        class: 'cf-input cf-input-color',
        props: { type: 'color', value: toHexColor(value) },
        style: 'width:44px;flex:none;'
      });
      color.addEventListener('input', () => {
        text.value = color.value;
        onChange(color.value);
      });
      text.addEventListener('input', () => {
        color.value = toHexColor(text.value);
        onChange(text.value);
      });
      return field(label, el('div', { style: 'display:flex;gap:6px;' }, [color, text]));
    },
    checkChip: (label, checked, onChange) => {
      const box = el('input', {
        props: { type: 'checkbox', checked },
        on: { change: (e) => onChange((e.target as HTMLInputElement).checked) }
      });
      return el('label', { class: 'cf-check-chip' }, [box, label]);
    },
    button: (label, onClick, cls = '', title = '') =>
      el('button', {
        class: cls,
        text: label,
        title,
        on: { click: () => onClick() }
      }),
    metric: (label, value, tone = 'teal') =>
      el('div', { class: 'cf-metric-box' }, [
        el('div', { class: `cf-metric-val ${tone === 'teal' ? '' : tone}`, text: value }),
        el('div', { class: 'cf-metric-lbl', text: label })
      ]),
    bar: (pct) =>
      el('div', { class: 'cf-bar-track' }, [
        el('div', {
          class: 'cf-bar-fill',
          style: `width:${Math.max(0, Math.min(100, pct))}%`
        })
      ]),
    sub: (text) => el('div', { class: 'cf-sub', text })
  };
}

// ============================================================================
// Studio Context & Tabs
// ============================================================================

export interface StudioContext {
  hooks: DevToolkitHooks;
  /** Working-copy catalog edited by the tabs (a deep clone of the live registries). */
  draft: CatalogBundle;
  ui: StudioUi;
  /** Call after any draft edit: marks dirty, auto-applies live (debounced), refreshes header lint pill. */
  onCatalogEdited: () => void;
  /** Push the draft into the live in-memory catalogs now. */
  applyNow: () => void;
  /** Re-clone the draft from live catalogs, discarding unsaved edits. */
  reloadDraftFromLive: () => void;
  /** Reset live + draft catalogs to the shipped JSON defaults. */
  resetToDefaults: () => void;
  toast: (message: string, tone?: 'ok' | 'warn') => void;
  lint: () => ProgressionDagLintResult;
  /** Rebuild the active tab's DOM from the current draft. */
  remountActiveTab: () => void;
  isAutoApply: () => boolean;
}

export interface StudioTab {
  id: string;
  label: string;
  mount: (container: HTMLElement, ctx: StudioContext) => void;
  unmount?: () => void;
}

let activeController: DevToolkitController | null = null;
let activeHooks: DevToolkitHooks | null = null;

export function initDevToolkit(hooks: DevToolkitHooks): DevToolkitController {
  if (activeController && activeHooks) {
    // Re-init (e.g. HMR): keep the single mounted studio but rebind hooks.
    activeHooks.getState = hooks.getState;
    activeHooks.setState = hooks.setState;
    activeHooks.notifyStateChanged = hooks.notifyStateChanged;
    return activeController;
  }

  const liveHooks: DevToolkitHooks = { ...hooks };
  activeHooks = liveHooks;

  const ui = createUi();
  const tabs: StudioTab[] = [
    createItemsTab(),
    createProgressionTab(),
    createComponentsTab(),
    createMissionsTab(),
    createVisualsTab(),
    createGodModeTab()
  ];

  let open = false;
  let activeTabIndex = 0;
  let draft: CatalogBundle = getCatalogBundle();
  let dirty = false;
  let autoApply = true;
  let applyTimer: number | null = null;
  let toastTimer: number | null = null;

  const root = el('div', {
    class: 'cf-hidden',
    attrs: { id: 'critter-forge-root', role: 'dialog', 'aria-label': 'Critter Forge Developer Toolkit' }
  });
  const lintPill = el('span', { class: 'cf-pill cf-pill-ok', text: 'Lint: …' });
  const dirtyPill = el('span', { class: 'cf-pill cf-pill-ok', text: 'Live' });
  const toastEl = el('div', { class: 'cf-toast', style: 'display:none;' });
  const tabBar = el('nav', { class: 'cf-tabs' });
  const body = el('div', { class: 'cf-body' });

  const lint = (): ProgressionDagLintResult => lintCatalogBundle(draft);

  const refreshHeader = (): void => {
    const res = lint();
    lintPill.className = `cf-pill ${
      res.errors.length > 0 ? 'cf-pill-err' : res.warnings.length > 0 ? 'cf-pill-warn' : 'cf-pill-ok'
    }`;
    lintPill.textContent = `Lint: ${res.errors.length} errors • ${res.warnings.length} warnings`;
    dirtyPill.className = `cf-pill ${dirty ? 'cf-pill-warn' : 'cf-pill-ok'}`;
    dirtyPill.textContent = dirty ? 'Unapplied edits' : 'Live = Draft';
  };

  const applyNow = (): void => {
    applyCatalogBundleInMemory(JSON.parse(JSON.stringify(draft)) as CatalogBundle);
    dirty = false;
    refreshHeader();
    liveHooks.notifyStateChanged();
  };

  const toast = (message: string, tone: 'ok' | 'warn' = 'ok'): void => {
    toastEl.textContent = message;
    toastEl.className = `cf-toast${tone === 'warn' ? ' warn' : ''}`;
    toastEl.style.display = 'flex';
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.style.display = 'none';
    }, 4500);
  };

  const unmountActive = (): void => {
    tabs[activeTabIndex]?.unmount?.();
  };

  const ctx: StudioContext = {
    hooks: liveHooks,
    get draft() {
      return draft;
    },
    ui,
    onCatalogEdited: () => {
      dirty = true;
      refreshHeader();
      if (autoApply) {
        if (applyTimer !== null) window.clearTimeout(applyTimer);
        applyTimer = window.setTimeout(() => {
          applyTimer = null;
          applyNow();
        }, 120);
      }
    },
    applyNow,
    reloadDraftFromLive: () => {
      draft = getCatalogBundle();
      dirty = false;
      refreshHeader();
    },
    resetToDefaults: () => {
      draft = resetCatalogBundleToDefaults();
      dirty = false;
      refreshHeader();
      liveHooks.notifyStateChanged();
    },
    toast,
    lint,
    remountActiveTab: () => mountActiveTab(),
    isAutoApply: () => autoApply
  };

  function mountActiveTab(): void {
    unmountActive();
    body.replaceChildren();
    const tab = tabs[activeTabIndex];
    const host = el('div', { style: 'flex:1;min-height:0;display:flex;flex-direction:column;' });
    body.append(host);
    try {
      tab.mount(host, ctx);
    } catch (err) {
      host.append(
        el('div', {
          class: 'cf-lint-item error',
          style: 'margin:14px;',
          text: `Tab "${tab.label}" failed to render: ${(err as Error).message}`
        })
      );
      console.error(err);
    }
    renderTabBar();
  }

  function renderTabBar(): void {
    tabBar.replaceChildren(
      ...tabs.map((tab, idx) =>
        el('button', {
          class: `cf-tab-btn${idx === activeTabIndex ? ' active' : ''}`,
          text: `${idx + 1}. ${tab.label}`,
          attrs: { 'data-cf-tab': tab.id },
          on: {
            click: () => {
              if (idx === activeTabIndex) return;
              unmountActive();
              activeTabIndex = idx;
              mountActiveTab();
            }
          }
        })
      )
    );
  }

  const autoApplyBox = el('input', {
    props: { type: 'checkbox', checked: true },
    on: {
      change: (e) => {
        autoApply = (e.target as HTMLInputElement).checked;
        if (autoApply && dirty) applyNow();
      }
    }
  });

  const header = el('header', { class: 'cf-header' }, [
    el('div', { class: 'cf-brand' }, [
      el('span', { text: '🛠' }),
      el('span', { class: 'cf-brand-title', text: 'Critter Forge' }),
      el('span', { class: 'cf-key-hint', text: 'F9' }),
      lintPill,
      dirtyPill
    ]),
    el('div', { class: 'cf-header-actions' }, [
      el('label', { class: 'cf-check-chip' }, [autoApplyBox, 'Auto-apply live']),
      ui.button('Apply Live', () => {
        applyNow();
        toast('Draft catalog applied to the running game in-memory.');
      }, 'btn-teal'),
      ui.button('Reload From Live', () => {
        ctx.reloadDraftFromLive();
        mountActiveTab();
        toast('Draft reloaded from live catalogs.');
      }),
      ui.button('Reset Defaults', () => {
        if (!window.confirm('Reset all in-memory catalogs to the shipped JSON defaults?')) return;
        ctx.resetToDefaults();
        mountActiveTab();
        toast('Catalogs reset to shipped defaults.', 'warn');
      }, 'btn-danger'),
      ui.button('✕ Close', () => controller.close(), '', 'Close (F9)')
    ])
  ]);

  root.append(header, tabBar, toastEl, body);
  document.body.append(root);
  refreshHeader();
  renderTabBar();

  const controller: DevToolkitController = {
    open: () => {
      if (open) return;
      open = true;
      root.classList.remove('cf-hidden');
      if (!dirty) draft = getCatalogBundle();
      refreshHeader();
      mountActiveTab();
    },
    close: () => {
      if (!open) return;
      open = false;
      unmountActive();
      body.replaceChildren();
      root.classList.add('cf-hidden');
    },
    toggle: () => {
      if (open) controller.close();
      else controller.open();
    },
    isOpen: () => open
  };

  window.addEventListener('keydown', (e) => {
    if (e.key === 'F9') {
      e.preventDefault();
      e.stopPropagation();
      controller.toggle();
    }
  });

  activeController = controller;
  return controller;
}
