import { afterEach, describe, expect, it } from 'vitest';

import enStrings from '../src/data/strings/en.json';
import {
  resetLocaleStrings,
  setLocaleStrings,
  t,
  tList
} from '../src/data/strings';
import {
  CANVAS_CRITTER_LABEL_MAX_CHARS,
  formatCanvasCritterLabel
} from '../src/render/caveRenderer';
import {
  createCritterEntity,
  createTitleGameState,
  generateCritterName,
  joinNameSegments,
  MAX_CRITTER_NAME_LENGTH,
  normalizeCritterName,
  renameCritter
} from '../src/sim/factory';
import { startQuickStartDay1 } from '../src/sim/intro';
import { escapeHtml } from '../src/ui/escapeHtml';
import { renderBackdropModalHtml } from '../src/ui/eventModal';
import { renderInspectorHtml } from '../src/ui/inspector';
import {
  DEFAULT_ROSTER_COLUMN_PREFS,
  DEFAULT_ROSTER_SORT,
  renderBottomBarHtml,
  renderSystemModalHtml
} from '../src/ui/panels';

afterEach(() => {
  resetLocaleStrings();
});

describe('Critter Name Pools & Generator', () => {
  it('provides large, duplicate-free pools with overlapping prefix/suffix segments and removes Kobold # fallback', () => {
    const singles = tList('sim.factory.critterNames');
    const prefixes = tList('sim.factory.critterNamePrefixes');
    const suffixes = tList('sim.factory.critterNameSuffixes');
    const epithets = tList('sim.factory.critterNameEpithets');

    expect(singles.length).toBeGreaterThanOrEqual(100);
    expect(prefixes.length).toBeGreaterThanOrEqual(80);
    expect(suffixes.length).toBeGreaterThanOrEqual(80);
    expect(epithets.length).toBeGreaterThanOrEqual(55);

    expect(new Set(singles).size).toBe(singles.length);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(new Set(suffixes).size).toBe(suffixes.length);
    expect(new Set(epithets).size).toBe(epithets.length);

    const prefixLower = new Set(prefixes.map((p) => p.toLowerCase()));
    const overlap = suffixes.filter((s) => prefixLower.has(s.toLowerCase()));
    expect(overlap.length).toBeGreaterThanOrEqual(15);
    expect(overlap.map((w) => w.toLowerCase())).toContain('scale');

    expect('sim.factory.critterFallbackName' in enStrings).toBe(false);
  });

  it('joins distinct segments directly and hyphenates exact case-insensitive matches', () => {
    expect(joinNameSegments('Glitter', 'Scale')).toBe('Glitterscale');
    expect(joinNameSegments('Bone', 'Claw')).toBe('Boneclaw');
    expect(joinNameSegments('Fluff', 'Bug')).toBe('Fluffbug');
    expect(joinNameSegments('Cuddle', 'Biter')).toBe('Cuddlebiter');
    expect(joinNameSegments('Scale', 'Snarl')).toBe('Scalesnarl');
    expect(joinNameSegments('Scale', 'Scale')).toBe('Scale-scale');
    expect(joinNameSegments('BONE', 'bone')).toBe('BONE-bone');
  });

  it('generates deterministic varied names with single, compound, mirrored, and epithet forms', () => {
    const s1 = createTitleGameState(777);
    const s2 = createTitleGameState(777);
    const seq1 = Array.from({ length: 20 }, () => generateCritterName(s1));
    const seq2 = Array.from({ length: 20 }, () => generateCritterName(s2));
    expect(seq1).toEqual(seq2);

    const singlesSet = new Set(tList('sim.factory.critterNames'));
    const epithets = tList('sim.factory.critterNameEpithets');
    const state = createTitleGameState(4242);

    let singleCount = 0;
    let compoundCount = 0;
    let epithetCount = 0;
    const seen = new Set<string>();

    const total = 1500;
    for (let i = 0; i < total; i++) {
      const name = generateCritterName(state);
      seen.add(name);
      expect(name).not.toMatch(/^Kobold #\d+/);
      expect(Array.from(name).length).toBeLessThanOrEqual(MAX_CRITTER_NAME_LENGTH);

      const matchedEpithet = epithets.find((ep) => name.endsWith(` ${ep}`));
      const base = matchedEpithet
        ? name.slice(0, name.length - matchedEpithet.length - 1)
        : name;
      if (matchedEpithet) epithetCount += 1;

      if (singlesSet.has(base)) {
        singleCount += 1;
      } else {
        compoundCount += 1;
      }
    }

    // Expect roughly 40% single / 60% compound and 15% epithets
    expect(singleCount / total).toBeGreaterThan(0.3);
    expect(singleCount / total).toBeLessThan(0.5);
    expect(compoundCount / total).toBeGreaterThan(0.5);
    expect(compoundCount / total).toBeLessThan(0.7);
    expect(epithetCount / total).toBeGreaterThan(0.1);
    expect(epithetCount / total).toBeLessThan(0.22);
    // ~40% of rolls draw from the ~121 single names (so ~390 single-name collisions are expected)
    expect(seen.size).toBeGreaterThan(950);

    // Explicitly verify mirrored generation using constrained overlapping pools
    setLocaleStrings({
      'sim.factory.critterNames': '',
      'sim.factory.critterNamePrefixes': 'Scale',
      'sim.factory.critterNameSuffixes': 'Scale',
      'sim.factory.critterNameEpithets': ''
    });
    expect(generateCritterName(createTitleGameState(99))).toBe('Scale-scale');
  });

  it('retries up to 5 times to avoid living duplicates, allows duplicates once exhausted, and never falls back to Kobold #', () => {
    setLocaleStrings({
      'sim.factory.critterNames': 'Pip',
      'sim.factory.critterNamePrefixes': '',
      'sim.factory.critterNameSuffixes': '',
      'sim.factory.critterNameEpithets': ''
    });

    const start = startQuickStartDay1(createTitleGameState(101), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const chamberId = Object.keys(cave.chambers)[0];

    const c1 = createCritterEntity(state, { caveId: cave.id, chamberId, role: 'worker' });
    state.critters[c1.id] = c1;
    const c2 = createCritterEntity(state, { caveId: cave.id, chamberId, role: 'worker' });
    state.critters[c2.id] = c2;

    expect(c1.name).toBe('Pip');
    expect(c2.name).toBe('Pip');

    // Empty pools fall back cleanly to generic label (never "Kobold #id")
    setLocaleStrings({
      'sim.factory.critterNames': '',
      'sim.factory.critterNamePrefixes': '',
      'sim.factory.critterNameSuffixes': '',
      'sim.factory.critterNameEpithets': ''
    });
    expect(generateCritterName(state)).toBe(t('common.critter'));
  });

  it('ignores dead critters when retrying to pick an unused name', () => {
    setLocaleStrings({
      'sim.factory.critterNames': 'Pip,Soot',
      'sim.factory.critterNamePrefixes': '',
      'sim.factory.critterNameSuffixes': '',
      'sim.factory.critterNameEpithets': ''
    });

    const start = startQuickStartDay1(createTitleGameState(303), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const chamberId = Object.keys(cave.chambers)[0];

    // Replace critters with one living 'Pip' and one dead 'Soot'
    state.critters = {};
    const living = createCritterEntity(state, {
      caveId: cave.id,
      chamberId,
      role: 'worker',
      name: 'Pip',
      health: 100
    });
    const dead = createCritterEntity(state, {
      caveId: cave.id,
      chamberId,
      role: 'worker',
      name: 'Soot',
      health: 0
    });
    state.critters[living.id] = living;
    state.critters[dead.id] = dead;

    // Retrying should avoid duplicating living 'Pip' and pick 'Soot'
    const picks = new Set<string>();
    for (let i = 0; i < 10; i++) {
      state.rngSeed = 500 + i;
      picks.add(generateCritterName(state));
    }
    expect(picks.has('Soot')).toBe(true);
  });
});

describe('Critter Renaming, Validation & Historical Snapshots', () => {
  it('validates custom names: trims, collapses whitespace, allows Unicode/emoji, rejects empty and >40 code points', () => {
    expect(normalizeCritterName('   ')).toEqual({
      ok: false,
      error: t('sim.factory.errorEmptyName')
    });
    expect(normalizeCritterName('  Glitter   Scale  ')).toEqual({
      ok: true,
      name: 'Glitter Scale'
    });
    expect(normalizeCritterName('🦎'.repeat(MAX_CRITTER_NAME_LENGTH))).toEqual({
      ok: true,
      name: '🦎'.repeat(MAX_CRITTER_NAME_LENGTH)
    });
    expect(normalizeCritterName('🦎'.repeat(MAX_CRITTER_NAME_LENGTH + 1))).toEqual({
      ok: false,
      error: t('sim.factory.errorNameTooLong', { max: MAX_CRITTER_NAME_LENGTH })
    });
    expect(normalizeCritterName("Sir Pip's-a-Lot!")).toEqual({
      ok: true,
      name: "Sir Pip's-a-Lot!"
    });
  });

  it('updates live critter.name, allows duplicates, logs the rename, and preserves historical snapshots', () => {
    const start = startQuickStartDay1(createTitleGameState(808), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const chamberId = Object.keys(cave.chambers)[0];

    const shaman = Object.values(state.critters).find((c) => c.needs.health > 0)!;
    const originalName = shaman.name;
    const initialLogLen = state.eventLog.length;
    const initialTopLogText = state.eventLog[0]?.text;

    const child = createCritterEntity(state, {
      caveId: cave.id,
      chamberId,
      role: 'hatchling',
      name: 'Sprout',
      parentNames: [originalName, 'Flint']
    });
    state.critters[child.id] = child;

    const partner = createCritterEntity(state, {
      caveId: cave.id,
      chamberId,
      role: 'worker',
      name: 'Moss'
    });
    partner.donorSnapshot = {
      donorId: shaman.id,
      donorName: originalName,
      archetype: shaman.archetype,
      scaleColor: shaman.scaleColor,
      size: shaman.size,
      traits: { ...shaman.traits }
    };
    state.critters[partner.id] = partner;

    // Unchanged name (even with extra spaces) is a no-op with no log spam
    const noop = renameCritter(state, shaman.id, `  ${originalName}  `);
    expect(noop).toEqual({ ok: true, name: originalName, changed: false });
    expect(state.eventLog.length).toBe(initialLogLen);

    // Renaming to match an existing critter's name is allowed
    const renamed = renameCritter(state, shaman.id, '  Moss  ');
    expect(renamed).toEqual({ ok: true, name: 'Moss', changed: true });
    expect(shaman.name).toBe('Moss');
    expect(state.eventLog.length).toBe(initialLogLen + 1);
    expect(state.eventLog[0].text).toBe(
      t('sim.factory.logRenamed', { oldName: originalName, newName: 'Moss' })
    );
    expect(state.eventLog[0].details?.focusEntity).toEqual({
      type: 'critter',
      id: shaman.id,
      label: 'Moss'
    });

    // Historical snapshots stay unchanged
    expect(state.eventLog[1]?.text).toBe(initialTopLogText);
    expect(child.parentNames).toEqual([originalName, 'Flint']);
    expect(partner.donorSnapshot.donorName).toBe(originalName);

    // Dead or missing critters cannot be renamed
    expect(renameCritter(state, 'missing_id', 'Spark').ok).toBe(false);
    child.needs.health = 0;
    expect(renameCritter(state, child.id, 'Spark').ok).toBe(false);
  });
});

describe('Roster Inline Rename UI, HTML Escaping & Canvas Truncation', () => {
  it('renders pencil trigger by default and inline rename controls when editing a critter', () => {
    const start = startQuickStartDay1(createTitleGameState(909), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const chamberId = Object.keys(cave.chambers)[0];
    const shaman = Object.values(state.critters).find((c) => c.needs.health > 0)!;
    const other = createCritterEntity(state, {
      caveId: cave.id,
      chamberId,
      role: 'worker',
      name: 'Pebble'
    });
    state.critters[other.id] = other;

    const idleHtml = renderSystemModalHtml(state, 'roster');
    expect(idleHtml).toContain(`data-action="start-critter-rename"`);
    expect(idleHtml).toContain(`data-critter-id="${shaman.id}"`);
    expect(idleHtml).not.toContain('id="roster-rename-input"');

    const editingHtml = renderSystemModalHtml(
      state,
      'roster',
      null,
      null,
      undefined,
      DEFAULT_ROSTER_SORT,
      DEFAULT_ROSTER_COLUMN_PREFS,
      { critterId: shaman.id, draft: 'Temp "Name" <X>' }
    );
    expect(editingHtml).toContain('id="roster-rename-input"');
    expect(editingHtml).toContain('value="Temp &quot;Name&quot; &lt;X&gt;"');
    expect(editingHtml).toContain('data-action="randomize-critter-name"');
    expect(editingHtml).toContain('data-action="save-critter-name"');
    expect(editingHtml).toContain('data-action="cancel-critter-rename"');
    // Other row stays in normal view mode
    expect(editingHtml).toContain('Pebble');
    expect(editingHtml).toContain(`data-action="start-critter-rename"`);
  });

  it('escapes HTML special characters in custom critter names across UI surfaces', () => {
    expect(escapeHtml(`<script>alert("x&'y")</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;'
    );

    const start = startQuickStartDay1(createTitleGameState(919), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const shaman = Object.values(state.critters).find((c) => c.needs.health > 0)!;
    const evilName = `<img src=x onerror="1"> & 'hi'`;
    const escapedEvil = escapeHtml(evilName);

    const res = renameCritter(state, shaman.id, evilName);
    expect(res.ok).toBe(true);

    const rosterHtml = renderSystemModalHtml(state, 'roster');
    expect(rosterHtml).not.toContain(evilName);
    expect(rosterHtml).toContain(escapedEvil);

    const logHtml = renderSystemModalHtml(state, 'log', null, state.eventLog[0].id);
    expect(logHtml).not.toContain(evilName);
    expect(logHtml).toContain(escapedEvil);

    const bottomBarHtml = renderBottomBarHtml(state, 'none');
    expect(bottomBarHtml).not.toContain(evilName);
    expect(bottomBarHtml).toContain(escapedEvil);

    const mindHtml = renderSystemModalHtml(state, 'mind');
    expect(mindHtml).not.toContain(evilName);
    expect(mindHtml).toContain(escapedEvil);

    state.selectedEntity = { type: 'critter', id: shaman.id };
    const inspectorHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(inspectorHtml).not.toContain(evilName);
    expect(inspectorHtml).toContain(escapedEvil);

    state.pendingEvents.push({
      id: 'ev_test',
      tick: state.tick,
      title: `Hello ${evilName}`,
      body: `Body ${evilName}`,
      tone: 'info',
      choices: [{ id: 'ok', label: evilName, description: evilName }]
    });
    const modalHtml = renderBackdropModalHtml(state, false, []);
    expect(modalHtml).not.toBeNull();
    expect(modalHtml!).not.toContain(evilName);
    expect(modalHtml!).toContain(escapedEvil);
  });

  it('truncates long canvas critter labels at 18 characters without splitting emoji code points', () => {
    expect(CANVAS_CRITTER_LABEL_MAX_CHARS).toBe(18);
    expect(formatCanvasCritterLabel('Pip')).toBe('Pip');
    expect(formatCanvasCritterLabel('123456789012345678')).toBe('123456789012345678');
    expect(formatCanvasCritterLabel('Glitterscale the Tiny')).toBe('Glitterscale the…');
    expect(formatCanvasCritterLabel('🦎'.repeat(20))).toBe(`${'🦎'.repeat(17)}…`);
  });
});
