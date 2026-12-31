import type { StudioContext, StudioTab } from '../studio';
import { EntityVisualSpec } from '../../data/visuals';
import { IncubationRuleDef } from '../../data/incubation';
import { EggExposure } from '../../types/state';
import { evaluateIncubationMatrix } from '../linter';

interface HitRegion {
  id: string;
  x: number;
  y: number;
  r: number;
}

const STAGE_W = 960;
const STAGE_H = 520;

const ARCHETYPE_IDS = ['base', 'ember', 'shadow', 'burrower', 'dragon_hatchling'];
const COMPONENT_IDS = [
  'makeshift_stash',
  'den',
  'cache',
  'grub_farm',
  'fire_pit',
  'treasure_horde',
  'egg_nest',
  'shaman_workshop',
  'clayworks',
  'armory'
];
const CARGO_IDS = ['food', 'stone', 'wood', 'clay', 'treasure'];

const ID_ALIASES: Record<string, string> = { small: 'chamber_small', large: 'chamber_large' };

const imageCache = new Map<string, HTMLImageElement>();

function getSpriteImage(path: string): HTMLImageElement | null {
  let img = imageCache.get(path);
  if (!img) {
    img = new Image();
    img.src = path;
    imageCache.set(path, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function withAlpha(color: string, alpha: number): string {
  const v = color.trim();
  let r = 255;
  let g = 255;
  let b = 255;
  if (/^#[0-9a-fA-F]{6}$/.test(v)) {
    r = parseInt(v.slice(1, 3), 16);
    g = parseInt(v.slice(3, 5), 16);
    b = parseInt(v.slice(5, 7), 16);
  } else if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    r = parseInt(v[1] + v[1], 16);
    g = parseInt(v[2] + v[2], 16);
    b = parseInt(v[3] + v[3], 16);
  } else {
    return v;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function createVisualsTab(): StudioTab {
  let rafId: number | null = null;
  return {
    id: 'visuals',
    label: 'Visuals & Incubation',
    mount: (container, ctx) => {
      rafId = mountVisualsTab(container, ctx, (id) => {
        rafId = id;
      });
    },
    unmount: () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
    }
  };
}

function mountVisualsTab(
  container: HTMLElement,
  ctx: StudioContext,
  reportRaf: (id: number) => void
): number | null {
  const { ui } = ctx;
  const el = ui.el;
  let selectedId = 'fire_pit';
  let stopped = false;
  const hits: HitRegion[] = [];

  const exposure: EggExposure = {
    heatTicks: 0,
    lightTicks: 0,
    materials: { gold: 0, wood: 0, water: 0, bones: 0, diamond: 0, gemstones: 0, leaves: 0 },
    elemental: { earth: 0, fire: 0, water: 0, arcane: 0 }
  };
  const dietExposure: Record<string, number> = {
    meat: 0,
    bugs: 0,
    fruit: 0,
    herbs: 0,
    fish: 0
  };
  const enabledFacts = new Set<string>();

  // ---------------------------------------------------------------- Canvas
  const canvas = el('canvas', {
    class: 'cf-canvas-stage',
    props: { width: STAGE_W, height: STAGE_H }
  });
  const g = canvas.getContext('2d');

  const spec = (id: string): EntityVisualSpec | undefined =>
    ctx.draft.visuals[ID_ALIASES[id] ?? id];

  const drawGlow = (c: CanvasRenderingContext2D, s: EntityVisualSpec, x: number, y: number, pulse: number, baseR: number): void => {
    if (s.glowRadius <= 0) return;
    const r = (baseR + s.glowRadius * 2.2) * s.scale * (1 + pulse * 0.06);
    const grad = c.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, withAlpha(s.glowColor, 0.55));
    grad.addColorStop(1, withAlpha(s.glowColor, 0));
    c.fillStyle = grad;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  };

  const drawLabel = (c: CanvasRenderingContext2D, text: string, x: number, y: number, active: boolean): void => {
    c.font = '600 10.5px "Segoe UI", system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillStyle = active ? '#ffe29a' : '#b8c2d1';
    c.fillText(text, x, y);
  };

  /** Draws any non-chamber spec by id at (x, y); registers a click hit-region. */
  const drawEntity = (c: CanvasRenderingContext2D, id: string, x: number, y: number, t: number, mul = 1, showLabel = true): void => {
    const s = spec(id);
    if (!s) return;
    const pulse = Math.sin(t * 2.4 + x * 0.03);
    const baseSize = s.category === 'archetype' ? 30 : s.category === 'cargo' ? 15 : 36;
    const size = baseSize * s.scale * mul;
    const ox = (0.5 - s.anchorX) * size;
    const oy = (0.5 - s.anchorY) * size;
    const cx = x + ox;
    const cy = y + oy;

    drawGlow(c, s, cx, cy, pulse, baseSize * mul * 0.5);

    const sprite = s.spritePath ? getSpriteImage(s.spritePath) : null;
    c.save();
    if (sprite) {
      c.drawImage(sprite, x - s.anchorX * size, y - s.anchorY * size, size, size);
    } else if (s.category === 'archetype') {
      const bob = Math.sin(t * 3 + x * 0.05) * 1.5;
      // Ears
      c.fillStyle = s.accentColor;
      c.beginPath();
      c.moveTo(cx - size * 0.38, cy - size * 0.2 + bob);
      c.lineTo(cx - size * 0.3, cy - size * 0.62 + bob);
      c.lineTo(cx - size * 0.1, cy - size * 0.38 + bob);
      c.closePath();
      c.fill();
      c.beginPath();
      c.moveTo(cx + size * 0.38, cy - size * 0.2 + bob);
      c.lineTo(cx + size * 0.3, cy - size * 0.62 + bob);
      c.lineTo(cx + size * 0.1, cy - size * 0.38 + bob);
      c.closePath();
      c.fill();
      // Body
      c.beginPath();
      c.ellipse(cx, cy + bob, size * 0.46, size * 0.42, 0, 0, Math.PI * 2);
      c.fillStyle = s.primaryColor;
      c.fill();
      c.lineWidth = 1.8;
      c.strokeStyle = '#1d1b18';
      c.stroke();
      // Belly
      c.beginPath();
      c.ellipse(cx, cy + size * 0.12 + bob, size * 0.24, size * 0.2, 0, 0, Math.PI * 2);
      c.fillStyle = s.accentColor;
      c.fill();
      // Eyes
      c.fillStyle = '#10131a';
      c.beginPath();
      c.arc(cx - size * 0.15, cy - size * 0.08 + bob, size * 0.05, 0, Math.PI * 2);
      c.arc(cx + size * 0.15, cy - size * 0.08 + bob, size * 0.05, 0, Math.PI * 2);
      c.fill();
    } else if (s.category === 'cargo') {
      c.beginPath();
      c.arc(cx, cy, size * 0.5, 0, Math.PI * 2);
      c.fillStyle = s.primaryColor;
      c.fill();
      c.lineWidth = 1.6;
      c.strokeStyle = s.accentColor;
      c.stroke();
    } else {
      // Component block
      const w = size;
      const h = size * 0.82;
      c.fillStyle = s.primaryColor;
      c.beginPath();
      c.roundRect(cx - w / 2, cy - h / 2, w, h, 6);
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = '#1d1b18';
      c.stroke();
      c.fillStyle = s.accentColor;
      c.beginPath();
      c.roundRect(cx - w * 0.36, cy - h * 0.36, w * 0.72, h * 0.22, 3);
      c.fill();
      c.beginPath();
      c.arc(cx, cy + h * 0.12, w * 0.15, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();

    if (id === selectedId) {
      c.beginPath();
      c.arc(x, y, size * 0.75, 0, Math.PI * 2);
      c.strokeStyle = '#ffe29a';
      c.lineWidth = 2;
      c.setLineDash([4, 3]);
      c.stroke();
      c.setLineDash([]);
    }
    hits.push({ id, x, y, r: Math.max(14, size * 0.6) });
    if (showLabel) drawLabel(c, s.label, x, y + size * 0.75 + 12, id === selectedId);
  };

  const drawChamber = (
    c: CanvasRenderingContext2D,
    id: 'chamber_small' | 'chamber_large',
    x: number,
    y: number,
    t: number,
    slots: Array<string | null>
  ): void => {
    const s = spec(id);
    if (!s) return;
    const isLarge = id === 'chamber_large';
    const rx = (isLarge ? 150 : 82) * s.scale;
    const ry = (isLarge ? 78 : 58) * s.scale;
    drawGlow(c, s, x, y, Math.sin(t * 2), rx * 0.5);

    c.beginPath();
    c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    const grad = c.createLinearGradient(x, y - ry, x, y + ry);
    grad.addColorStop(0, s.primaryColor);
    grad.addColorStop(1, withAlpha(s.accentColor, 0.55));
    c.fillStyle = grad;
    c.fill();
    c.lineWidth = id === selectedId ? 4 : 2.6;
    c.strokeStyle = id === selectedId ? '#ffe29a' : s.accentColor;
    c.stroke();
    hits.unshift({ id, x, y, r: Math.min(rx, ry) });

    const n = slots.length;
    const spacing = n > 1 ? 82 : 0;
    slots.forEach((slotId, i) => {
      const sx = x - ((n - 1) * spacing) / 2 + i * spacing;
      if (slotId) {
        drawEntity(c, slotId, sx, y - 4, t, 0.9, false);
      } else {
        c.beginPath();
        c.arc(sx, y - 4, 11, 0, Math.PI * 2);
        c.strokeStyle = 'rgba(220,208,195,.3)';
        c.stroke();
      }
    });

    // Eggs, cargo pile, resident critter
    const eggSpec = spec('base');
    for (let i = 0; i < 2; i++) {
      c.beginPath();
      c.ellipse(x - rx * 0.55 + i * 11, y + ry * 0.55, 4.5, 6, 0, 0, Math.PI * 2);
      c.fillStyle = '#fff3d6';
      c.fill();
      c.strokeStyle = eggSpec?.accentColor ?? '#6e573b';
      c.lineWidth = 1;
      c.stroke();
    }
    drawEntity(c, 'wood', x + rx * 0.45, y + ry * 0.55, t, 0.7, false);
    drawEntity(c, 'food', x + rx * 0.45 + 14, y + ry * 0.55, t, 0.7, false);
    drawEntity(c, isLarge ? 'ember' : 'base', x + rx * 0.55, y - ry * 0.1, t, 0.55, false);

    drawLabel(c, `${s.label} (${isLarge ? '3 slots' : '1 slot'})`, x, y + ry + 16, id === selectedId);
  };

  const renderStage = (nowMs: number): void => {
    if (!g || stopped) return;
    const t = nowMs / 1000;
    hits.length = 0;
    g.clearRect(0, 0, STAGE_W, STAGE_H);
    const bg = g.createLinearGradient(0, 0, 0, STAGE_H);
    bg.addColorStop(0, '#1a2233');
    bg.addColorStop(1, '#241d28');
    g.fillStyle = bg;
    g.fillRect(0, 0, STAGE_W, STAGE_H);

    g.font = '700 11px "Segoe UI", sans-serif';
    g.textAlign = 'left';
    g.fillStyle = '#f0be63';
    g.fillText('CHAMBERS, SLOTS & CARGO', 14, 20);
    g.fillText('ALL COMPONENTS', 14, 258);
    g.fillText('CRITTER ARCHETYPES', 14, 395);

    drawChamber(g, 'chamber_small', 120, 120, t, ['den']);
    drawChamber(g, 'chamber_large', 380, 120, t, ['fire_pit', 'egg_nest', 'treasure_horde']);
    CARGO_IDS.forEach((id, i) => drawEntity(g, id, 650 + i * 56, 90, t, 1.1));

    COMPONENT_IDS.forEach((id, i) => drawEntity(g, id, 60 + i * 92, 310, t));
    ARCHETYPE_IDS.forEach((id, i) => drawEntity(g, id, 100 + i * 170, 450, t, 1.4));

    rafId = requestAnimationFrame(renderStage);
    reportRaf(rafId);
  };
  let rafId: number | null = null;

  canvas.addEventListener('click', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * STAGE_W;
    const my = ((e.clientY - rect.top) / rect.height) * STAGE_H;
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i];
      if ((mx - h.x) ** 2 + (my - h.y) ** 2 <= h.r * h.r) {
        selectedId = ID_ALIASES[h.id] ?? h.id;
        renderSpecEditor();
        return;
      }
    }
  });

  // ---------------------------------------------------------- Spec editor
  const specEditorHost = el('div', { class: 'cf-list' });

  const renderSpecEditor = (): void => {
    const s = ctx.draft.visuals[selectedId];
    specEditorHost.replaceChildren();
    const selectorOptions = Object.values(ctx.draft.visuals).map((v) => ({
      value: v.id,
      label: `${v.category}: ${v.label} (${v.id})`
    }));
    specEditorHost.append(
      ui.selectField('Visual spec', selectedId, selectorOptions, (v) => {
        selectedId = v;
        renderSpecEditor();
      }, true)
    );
    if (!s) {
      specEditorHost.append(ui.sub('Select a spec above or click an object on the stage.'));
      return;
    }
    const edited = (): void => ctx.onCatalogEdited();
    specEditorHost.append(
      el('div', { class: 'cf-form-grid' }, [
        ui.textField('Label', s.label, (v) => { s.label = v; edited(); }, { full: true }),
        ui.colorField('primaryColor', s.primaryColor, (v) => { s.primaryColor = v; edited(); }),
        ui.colorField('accentColor', s.accentColor, (v) => { s.accentColor = v; edited(); }),
        ui.colorField('glowColor', s.glowColor, (v) => { s.glowColor = v; edited(); }),
        ui.numberField('glowRadius', s.glowRadius, (v) => { s.glowRadius = Math.max(0, v); edited(); }, { min: 0, step: 1 }),
        ui.numberField('scale', s.scale, (v) => { s.scale = Math.max(0.1, v); edited(); }, { min: 0.1, step: 0.1 }),
        ui.numberField('anchorX', s.anchorX, (v) => { s.anchorX = v; edited(); }, { min: 0, max: 1, step: 0.05 }),
        ui.numberField('anchorY', s.anchorY, (v) => { s.anchorY = v; edited(); }, { min: 0, max: 1, step: 0.05 }),
        ui.textField('spritePath (blank = vector fallback)', s.spritePath ?? '', (v) => { s.spritePath = v.trim() === '' ? null : v.trim(); edited(); }, { full: true })
      ])
    );
  };

  // ----------------------------------------------- Incubation Rule Matrix
  const resultHost = el('div', { class: 'cf-list' });
  const rulesHost = el('div', { class: 'cf-list' });

  const factsForRules = (): string[] => {
    const set = new Set<string>();
    for (const r of ctx.draft.incubationRules) if (r.requiredFact) set.add(r.requiredFact);
    return Array.from(set);
  };

  const renderMatrixResult = (): void => {
    const rules = ctx.draft.incubationRules;
    const evalRes = evaluateIncubationMatrix(rules, exposure, Array.from(enabledFacts), dietExposure);
    const winSpec = ctx.draft.visuals[evalRes.winningArchetype];
    resultHost.replaceChildren(
      el('div', { style: 'display:flex;align-items:center;gap:10px;' }, [
        el('div', {
          style: `width:34px;height:34px;border-radius:50%;background:${evalRes.winningScaleColor || winSpec?.primaryColor || '#888'};border:3px solid ${winSpec?.accentColor ?? '#fff'};box-shadow:0 0 ${winSpec?.glowRadius ?? 0}px ${winSpec?.glowColor ?? 'transparent'};`
        }),
        el('div', {}, [
          el('div', { style: 'font-size:15px;font-weight:800;color:#ffe29a;', text: `Winner: ${winSpec?.label ?? evalRes.winningArchetype}` }),
          el('div', { class: 'cf-sub', text: `archetype ${evalRes.winningArchetype} • rule ${evalRes.winningRuleId ?? '(fallback base)'} • scale ${evalRes.winningScaleColor}` })
        ])
      ]),
      ...evalRes.breakdown.map((b) =>
        el('div', {
          class: 'cf-lint-item',
          style: `border:1px solid ${b.isWinner ? '#88d97b' : 'rgba(255,255,255,.1)'};background:${b.isWinner ? 'rgba(136,217,123,.16)' : 'rgba(255,255,255,.03)'};`,
          text: `#${b.index + 1} ${b.rule.name} → ${b.isWinner ? '✔ WINS' : b.matches ? '✔ matches (shadowed by earlier)' : `✗ ${b.failedReasons.join('; ')}`}`
        })
      ),
      el('div', { class: 'cf-card-title', style: 'margin-top:4px;', text: 'Rule-shadowing warnings' }),
      ...(evalRes.shadowWarnings.length === 0
        ? [el('div', { class: 'cf-lint-item', style: 'background:rgba(136,217,123,.14);border:1px solid rgba(136,217,123,.4);color:#c7f5bd;', text: '✔ No shadowed or impossible rules.' })]
        : evalRes.shadowWarnings.map((w) =>
            el('div', { class: `cf-lint-item ${w.severity}`, text: `${w.severity === 'error' ? '⛔' : '⚠'} [${w.code}] ${w.message}` })
          ))
    );
  };

  const slider = (label: string, max: number, get: () => number, set: (v: number) => void): HTMLElement => {
    const out = el('span', { text: String(get()), style: 'text-align:right;' });
    const input = el('input', {
      props: { type: 'range', min: '0', max: String(max), step: '5', value: String(get()) },
      on: {
        input: (e) => {
          const v = Number((e.target as HTMLInputElement).value);
          set(v);
          out.textContent = String(v);
          renderMatrixResult();
        }
      }
    });
    return el('div', { class: 'cf-slider-row' }, [el('span', { text: label }), input, out]);
  };

  const optNum = (rule: IncubationRuleDef, key: 'minHeatTicks' | 'maxHeatTicks' | 'maxLightTicks'): HTMLElement =>
    el('input', {
      class: 'cf-input',
      style: 'padding:3px 4px;',
      props: { type: 'number', value: rule[key] !== undefined ? String(rule[key]) : '', placeholder: '—' },
      on: {
        change: (e) => {
          const raw = (e.target as HTMLInputElement).value;
          if (raw === '') delete rule[key];
          else rule[key] = Number(raw);
          ctx.onCatalogEdited();
          renderMatrixResult();
        }
      }
    });

  const renderRules = (): void => {
    const rules = ctx.draft.incubationRules;
    const rows = rules.map((rule, idx) => {
      const goldMat = el('input', {
        class: 'cf-input',
        style: 'padding:3px 4px;',
        props: { type: 'number', value: rule.minMaterials?.gold !== undefined ? String(rule.minMaterials.gold) : '', placeholder: '—' },
        on: {
          change: (e) => {
            const raw = (e.target as HTMLInputElement).value;
            const next = { ...(rule.minMaterials ?? {}) };
            if (raw === '') delete next.gold;
            else next.gold = Number(raw);
            if (Object.keys(next).length === 0) delete rule.minMaterials;
            else rule.minMaterials = next;
            ctx.onCatalogEdited();
            renderMatrixResult();
          }
        }
      });
      const earth = el('input', {
        class: 'cf-input',
        style: 'padding:3px 4px;',
        props: { type: 'number', value: rule.minElemental?.earth !== undefined ? String(rule.minElemental.earth) : '', placeholder: '—' },
        on: {
          change: (e) => {
            const raw = (e.target as HTMLInputElement).value;
            const next = { ...(rule.minElemental ?? {}) };
            if (raw === '') delete next.earth;
            else next.earth = Number(raw);
            if (Object.keys(next).length === 0) delete rule.minElemental;
            else rule.minElemental = next;
            ctx.onCatalogEdited();
            renderMatrixResult();
          }
        }
      });
      return el('tr', {}, [
        el('td', {}, [
          el('div', { style: 'display:flex;gap:2px;align-items:center;' }, [
            ui.button('▲', () => {
              if (idx === 0) return;
              [rules[idx - 1], rules[idx]] = [rules[idx], rules[idx - 1]];
              ctx.onCatalogEdited();
              renderRules();
              renderMatrixResult();
            }),
            ui.button('▼', () => {
              if (idx >= rules.length - 1) return;
              [rules[idx + 1], rules[idx]] = [rules[idx], rules[idx + 1]];
              ctx.onCatalogEdited();
              renderRules();
              renderMatrixResult();
            }),
            el('span', { text: `${idx + 1}. ${rule.id}` })
          ])
        ]),
        el('td', {}, [optNum(rule, 'minHeatTicks')]),
        el('td', {}, [optNum(rule, 'maxHeatTicks')]),
        el('td', {}, [optNum(rule, 'maxLightTicks')]),
        el('td', {}, [goldMat]),
        el('td', {}, [earth])
      ]);
    });
    rulesHost.replaceChildren(
      el('table', { class: 'roster-table', style: 'font-size:11px;' }, [
        el('thead', {}, [
          el('tr', {}, ['Rule (first match wins)', 'min heat', 'max heat', 'max light', 'min gold', 'min earth'].map((h) => el('th', { text: h })))
        ]),
        el('tbody', {}, rows)
      ])
    );
  };

  const matrixCard = ui.card('Two-Stage Egg & Diet Rule Matrix', [
    ui.sub('Slide Stage 1 egg exposure (materialInfluence) & Stage 2 hatchling diet meals to preview adult archetype & scaleColor.'),
    slider('heatTicks', 1000, () => exposure.heatTicks, (v) => { exposure.heatTicks = v; }),
    slider('lightTicks', 1000, () => exposure.lightTicks, (v) => { exposure.lightTicks = v; }),
    slider('mat: gold', 1000, () => exposure.materials.gold ?? 0, (v) => { exposure.materials.gold = v; }),
    slider('mat: gemstones', 600, () => exposure.materials.gemstones ?? 0, (v) => { exposure.materials.gemstones = v; }),
    slider('mat: bones', 600, () => exposure.materials.bones ?? 0, (v) => { exposure.materials.bones = v; }),
    slider('mat: water', 600, () => exposure.materials.water ?? 0, (v) => { exposure.materials.water = v; }),
    slider('mat: leaves', 600, () => exposure.materials.leaves ?? 0, (v) => { exposure.materials.leaves = v; }),
    slider('elemental: earth', 600, () => exposure.elemental['earth'] ?? 0, (v) => { exposure.elemental['earth'] = v; }),
    slider('elemental: arcane', 600, () => exposure.elemental['arcane'] ?? 0, (v) => { exposure.elemental['arcane'] = v; }),
    slider('diet: meat meals', 10, () => dietExposure.meat ?? 0, (v) => { dietExposure.meat = v; }),
    slider('diet: bugs meals', 10, () => dietExposure.bugs ?? 0, (v) => { dietExposure.bugs = v; }),
    slider('diet: fish meals', 10, () => dietExposure.fish ?? 0, (v) => { dietExposure.fish = v; }),
    slider('diet: herbs meals', 10, () => dietExposure.herbs ?? 0, (v) => { dietExposure.herbs = v; }),
    slider('diet: fruit meals', 10, () => dietExposure.fruit ?? 0, (v) => { dietExposure.fruit = v; }),
    el(
      'div',
      { class: 'cf-chip-row' },
      factsForRules().map((f) =>
        ui.checkChip(`Fact: ${f}`, enabledFacts.has(f), (on) => {
          if (on) enabledFacts.add(f);
          else enabledFacts.delete(f);
          renderMatrixResult();
        })
      )
    ),
    resultHost
  ]);

  container.append(
    el('div', { class: 'cf-pane-grid-2', style: 'grid-template-columns:minmax(0,1fr) 440px;' }, [
      el('div', { class: 'cf-scroll-col' }, [
        ui.card('Live Preview Stage (click any object to edit its EntityVisualSpec)', [canvas]),
        ui.card('Visual Spec Editor', [specEditorHost])
      ]),
      el('div', { class: 'cf-scroll-col' }, [
        matrixCard,
        ui.card('Incubation Rules (editable thresholds)', [rulesHost])
      ])
    ])
  );

  renderSpecEditor();
  renderRules();
  renderMatrixResult();
  rafId = requestAnimationFrame(renderStage);

  // Stop loop if the canvas is detached by a tab switch without unmount
  const guard = window.setInterval(() => {
    if (!canvas.isConnected) {
      stopped = true;
      window.clearInterval(guard);
      if (rafId !== null) cancelAnimationFrame(rafId);
    }
  }, 500);

  return rafId;
}
