import { describe, expect, it } from 'vitest';

import { TICKS_PER_DAY } from '../src/data/constants';
import { INCUBATION_RULE_DEFS } from '../src/data/incubation';
import { getItemDef } from '../src/data/items';
import { FACT_CATALOG } from '../src/data/progression';
import { t } from '../src/data/strings';
import { toggleAllCrittersBreeding, toggleCritterBreeding } from '../src/sim/breeding';
import { createCritterEntity, createTitleGameState } from '../src/sim/factory';
import { stepHatchlingMaturation } from '../src/sim/incubation';
import { startQuickStartDay1 } from '../src/sim/intro';
import { MISSION_TYPE_META } from '../src/sim/missions';
import { renderInspectorHtml } from '../src/ui/inspector';
import {
  DEFAULT_ROSTER_COLUMN_PREFS,
  DEFAULT_ROSTER_SORT,
  isCognitiveDomain,
  isModalBlockingSimulation,
  isRosterSortColumn,
  renderSystemModalHtml,
  toggleRosterDomainColumn,
  toggleRosterSort,
  transitionModalSpeed
} from '../src/ui/panels';

function getCritterRowHtml(html: string, critterId: string): string {
  const marker = `data-critter-id="${critterId}"`;
  const idx = html.indexOf(marker);
  expect(idx).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<tr>', idx);
  const end = html.indexOf('</tr>', idx);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function getOrderedRowCritterIds(html: string): string[] {
  const tbodyStart = html.indexOf('<tbody>');
  const tbodyEnd = html.indexOf('</tbody>');
  expect(tbodyStart).toBeGreaterThan(-1);
  expect(tbodyEnd).toBeGreaterThan(tbodyStart);
  const tbody = html.slice(tbodyStart, tbodyEnd);
  return [...tbody.matchAll(/data-action="focus-critter" data-critter-id="([^"]+)"/g)].map(
    (m) => m[1]
  );
}

describe('Critter Roster Courtship Toggle', () => {
  it('hides courtship controls while Brood Discipline is locked or still being pondered', () => {
    const start = startQuickStartDay1(createTitleGameState(101), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    state.progression.activeIdeas.idea_brood = {
      defId: 'brood_discipline',
      progress: 120,
      requiredProgress: 320,
      assignedShamanId: null
    };

    const html = renderSystemModalHtml(state, 'roster');
    expect(html).not.toContain('data-sort-col="courtship"');
    expect(html).not.toContain('data-action="toggle-critter-breeding"');
    expect(html).not.toContain('data-action="toggle-all-critter-breeding"');
    expect(html).not.toContain(t('common.courtshipAllowed'));
    expect(html).not.toContain(t('common.courtshipPaused'));
    expect(toggleAllCrittersBreeding(state).ok).toBe(false);
  });

  it('shows per-critter courtship toggles for adults and juveniles once Brood Discipline is unlocked and preserves it on maturation', () => {
    const start = startQuickStartDay1(createTitleGameState(202), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamberId = Object.keys(cave.chambers)[0];
    const adult = Object.values(state.critters).find(
      (c) => c.needs.health > 0 && c.role !== 'hatchling'
    );
    expect(adult).toBeDefined();
    if (!adult) return;

    const hatchling = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'hatchling',
      name: 'Pip'
    });
    hatchling.growthProgress = 42;
    state.critters[hatchling.id] = hatchling;

    state.progression.facts.push('brood_discipline');

    const allowedHtml = renderSystemModalHtml(state, 'roster');
    expect(allowedHtml).toContain('data-sort-col="courtship"');
    expect(allowedHtml).toContain(`>${t('panels.roster.col.courtship')}</button>`);

    const adultAllowedRow = getCritterRowHtml(allowedHtml, adult.id);
    expect(adultAllowedRow).toContain('data-action="toggle-critter-breeding"');
    expect(adultAllowedRow).toContain(`data-critter-id="${adult.id}"`);
    expect(adultAllowedRow).toContain('btn-active');
    expect(adultAllowedRow).toContain(t('common.courtshipAllowed'));

    const hatchlingAllowedRow = getCritterRowHtml(allowedHtml, hatchling.id);
    expect(hatchlingAllowedRow).toContain('data-action="toggle-critter-breeding"');
    expect(hatchlingAllowedRow).toContain(`data-critter-id="${hatchling.id}"`);
    expect(hatchlingAllowedRow).toContain(t('common.courtshipAllowed'));
    expect(hatchlingAllowedRow).toContain(t('common.courtshipTitleHatchlingAllowed'));

    const res = toggleCritterBreeding(state, adult.id);
    expect(res).toEqual({ ok: true, allowBreeding: false });
    const hatchRes = toggleCritterBreeding(state, hatchling.id);
    expect(hatchRes).toEqual({ ok: true, allowBreeding: false });

    const pausedHtml = renderSystemModalHtml(state, 'roster');
    const adultPausedRow = getCritterRowHtml(pausedHtml, adult.id);
    expect(adultPausedRow).toContain('data-action="toggle-critter-breeding"');
    expect(adultPausedRow).toContain(t('common.courtshipPaused'));
    const btnStart = adultPausedRow.indexOf('data-action="toggle-critter-breeding"');
    const btnEnd = adultPausedRow.indexOf('</button>', btnStart);
    expect(adultPausedRow.slice(btnStart, btnEnd)).not.toContain('btn-active');

    const hatchlingPausedRow = getCritterRowHtml(pausedHtml, hatchling.id);
    expect(hatchlingPausedRow).toContain(t('common.courtshipPaused'));

    // Inspector also exposes the courtship toggle on juveniles
    state.selectedEntity = { type: 'critter', id: hatchling.id };
    const inspectorHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(inspectorHtml).toContain('data-action="toggle-critter-breeding"');
    expect(inspectorHtml).toContain(t('common.courtshipPaused'));

    // Paused courtship preference carries over when the juvenile matures into a worker
    hatchling.growthProgress = 99.99;
    stepHatchlingMaturation(state);
    expect(hatchling.role).toBe('worker');
    expect(hatchling.allowBreeding).toBe(false);
  });

  it('toggles courtship for all living critters including juveniles while ignoring dead critters', () => {
    const start = startQuickStartDay1(createTitleGameState(303), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamberId = Object.keys(cave.chambers)[0];
    const shaman = Object.values(state.critters).find((c) => c.needs.health > 0)!;
    const worker = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'worker',
      name: 'Bramble'
    });
    const hatchling = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'hatchling',
      name: 'Pip'
    });
    const deadAdult = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'worker',
      name: 'Ghost',
      health: 0
    });
    deadAdult.allowBreeding = false;
    state.critters[worker.id] = worker;
    state.critters[hatchling.id] = hatchling;
    state.critters[deadAdult.id] = deadAdult;
    state.progression.facts.push('brood_discipline');

    // All three living critters start allowed -> Pause All
    const allAllowedHtml = renderSystemModalHtml(state, 'roster');
    expect(allAllowedHtml).toContain('data-action="toggle-all-critter-breeding"');
    expect(allAllowedHtml).toContain(t('panels.roster.courtshipCount', { allowed: 3, total: 3 }));
    expect(allAllowedHtml).toContain(t('panels.roster.pauseAllBtn'));

    const pauseRes = toggleAllCrittersBreeding(state);
    expect(pauseRes).toEqual({ ok: true, allowBreeding: false, updatedCount: 3 });
    expect(shaman.allowBreeding).toBe(false);
    expect(worker.allowBreeding).toBe(false);
    expect(hatchling.allowBreeding).toBe(false);
    expect(deadAdult.allowBreeding).toBe(false);

    const allPausedHtml = renderSystemModalHtml(state, 'roster');
    expect(allPausedHtml).toContain(t('panels.roster.courtshipCount', { allowed: 0, total: 3 }));
    expect(allPausedHtml).toContain(t('panels.roster.allowAllBtn'));

    // Mixed state (1/3 allowed) -> Allow All brings everyone back to allowed
    worker.allowBreeding = true;
    const mixedHtml = renderSystemModalHtml(state, 'roster');
    expect(mixedHtml).toContain(t('panels.roster.courtshipCount', { allowed: 1, total: 3 }));
    expect(mixedHtml).toContain(t('panels.roster.allowAllBtn'));

    const allowRes = toggleAllCrittersBreeding(state);
    expect(allowRes).toEqual({ ok: true, allowBreeding: true, updatedCount: 3 });
    expect(shaman.allowBreeding).toBe(true);
    expect(worker.allowBreeding).toBe(true);
    expect(hatchling.allowBreeding).toBe(true);
    expect(deadAdult.allowBreeding).toBe(false);
  });
});

describe('Critter Roster Column Sorting', () => {
  it('validates sortable columns and toggles sort directions cleanly', () => {
    expect(isRosterSortColumn('name')).toBe(true);
    expect(isRosterSortColumn('courtship')).toBe(true);
    expect(isRosterSortColumn('unknown')).toBe(false);
    expect(isRosterSortColumn(undefined)).toBe(false);

    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'hunger')).toEqual({
      column: 'hunger',
      direction: 'desc'
    });
    expect(toggleRosterSort({ column: 'hunger', direction: 'desc' }, 'hunger')).toEqual({
      column: 'hunger',
      direction: 'asc'
    });
    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'name')).toEqual({
      column: 'name',
      direction: 'asc'
    });
    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'courtship')).toEqual({
      column: 'courtship',
      direction: 'desc'
    });
    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'duties')).toEqual({
      column: 'duties',
      direction: 'desc'
    });
  });

  it('sorts roster rows across columns and keeps hatchlings at the bottom for adult-only columns', () => {
    const start = startQuickStartDay1(createTitleGameState(404), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamberId = Object.keys(cave.chambers)[0];
    const shaman = Object.values(state.critters).find((c) => c.needs.health > 0)!;
    shaman.name = 'Zara';
    shaman.needs.hunger = 90;
    shaman.needs.energy = 30;
    shaman.needs.health = 70;
    shaman.activity = 'working';
    shaman.assignment.pinned = true;
    shaman.allowBreeding = false;
    shaman.jobDuties = {
      dig: false,
      build_craft: false,
      farm: false,
      haul_tend: false,
      forage: false,
      study_heal: true,
      defend: false
    };

    const worker = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'worker',
      name: 'Ash'
    });
    worker.needs.hunger = 40;
    worker.needs.energy = 85;
    worker.needs.health = 100;
    worker.activity = 'hauling';
    worker.assignment.pinned = false;
    worker.allowBreeding = true;
    worker.jobDuties = {
      dig: true,
      build_craft: true,
      farm: true,
      haul_tend: true,
      forage: true,
      study_heal: false,
      defend: true
    };

    const hatchling = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'hatchling',
      name: 'Moss'
    });
    hatchling.needs.hunger = 60;
    hatchling.needs.energy = 50;
    hatchling.needs.health = 90;
    hatchling.activity = 'idle';

    state.critters[worker.id] = worker;
    state.critters[hatchling.id] = hatchling;
    state.progression.facts.push('brood_discipline');

    // Name ascending / descending
    const nameAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'name',
      direction: 'asc'
    });
    expect(nameAscHtml).toContain('aria-sort="ascending"');
    expect(nameAscHtml).toContain(`>${t('panels.roster.col.name')} ▲</button>`);
    expect(getOrderedRowCritterIds(nameAscHtml)).toEqual([worker.id, hatchling.id, shaman.id]);

    const nameDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'name',
      direction: 'desc'
    });
    expect(nameDescHtml).toContain('aria-sort="descending"');
    expect(nameDescHtml).toContain(`>${t('panels.roster.col.name')} ▼</button>`);
    expect(getOrderedRowCritterIds(nameDescHtml)).toEqual([shaman.id, hatchling.id, worker.id]);

    // Default sort (hunger ascending)
    const hungerAscHtml = renderSystemModalHtml(state, 'roster');
    expect(getOrderedRowCritterIds(hungerAscHtml)).toEqual([worker.id, hatchling.id, shaman.id]);

    // Energy descending
    const energyDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'energy',
      direction: 'desc'
    });
    expect(getOrderedRowCritterIds(energyDescHtml)).toEqual([worker.id, hatchling.id, shaman.id]);

    // Health ascending
    const healthAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'health',
      direction: 'asc'
    });
    expect(getOrderedRowCritterIds(healthAscHtml)).toEqual([shaman.id, hatchling.id, worker.id]);

    // Role ascending (hatchling, shaman, worker)
    const roleAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'role',
      direction: 'asc'
    });
    expect(getOrderedRowCritterIds(roleAscHtml)).toEqual([hatchling.id, shaman.id, worker.id]);

    // Activity ascending (hauling, idle, working)
    const activityAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'activity',
      direction: 'asc'
    });
    expect(getOrderedRowCritterIds(activityAscHtml)).toEqual([worker.id, hatchling.id, shaman.id]);

    // Mode: Auto before Pinned (asc), hatchling stays at bottom in both directions
    const modeAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'mode',
      direction: 'asc'
    });
    expect(getOrderedRowCritterIds(modeAscHtml)).toEqual([worker.id, shaman.id, hatchling.id]);
    const modeDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'mode',
      direction: 'desc'
    });
    expect(getOrderedRowCritterIds(modeDescHtml)).toEqual([shaman.id, worker.id, hatchling.id]);

    // Duties: count descending (worker=6, shaman=1), hatchling stays at bottom in both directions
    const dutiesDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'duties',
      direction: 'desc'
    });
    expect(getOrderedRowCritterIds(dutiesDescHtml)).toEqual([worker.id, shaman.id, hatchling.id]);
    const dutiesAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'duties',
      direction: 'asc'
    });
    expect(getOrderedRowCritterIds(dutiesAscHtml)).toEqual([shaman.id, worker.id, hatchling.id]);

    // Courtship: allowed first (desc) / paused first (asc), including juveniles by their flag
    hatchling.allowBreeding = false;
    const courtDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'courtship',
      direction: 'desc'
    });
    expect(getOrderedRowCritterIds(courtDescHtml)).toEqual([worker.id, hatchling.id, shaman.id]);
    const courtAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'courtship',
      direction: 'asc'
    });
    expect(getOrderedRowCritterIds(courtAscHtml)).toEqual([hatchling.id, shaman.id, worker.id]);

    // Sorting by courtship when Brood Discipline is locked falls back safely to hunger asc
    state.progression.facts = state.progression.facts.filter((f) => f !== 'brood_discipline');
    const lockedFallbackHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'courtship',
      direction: 'desc'
    });
    expect(lockedFallbackHtml).toContain('aria-sort="ascending"');
    expect(lockedFallbackHtml).toContain(`>${t('panels.roster.col.hunger')} ▲</button>`);
    expect(getOrderedRowCritterIds(lockedFallbackHtml)).toEqual([worker.id, hatchling.id, shaman.id]);
  });

  it('displays and sorts Age (by birthTick), Size, Equipped summary, and customizable domain skill columns', () => {
    expect(isCognitiveDomain('arcane')).toBe(true);
    expect(isCognitiveDomain('invalid')).toBe(false);
    expect(isRosterSortColumn('age')).toBe(true);
    expect(isRosterSortColumn('size')).toBe(true);
    expect(isRosterSortColumn('equipment')).toBe(true);
    expect(isRosterSortColumn('domain:arcane')).toBe(true);
    expect(isRosterSortColumn('domain:bogus')).toBe(false);

    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'age')).toEqual({
      column: 'age',
      direction: 'desc'
    });
    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'size')).toEqual({
      column: 'size',
      direction: 'desc'
    });
    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'equipment')).toEqual({
      column: 'equipment',
      direction: 'desc'
    });
    expect(toggleRosterSort(DEFAULT_ROSTER_SORT, 'domain:earth')).toEqual({
      column: 'domain:earth',
      direction: 'desc'
    });

    // Toggling domain columns preserves canonical ALL_COGNITIVE_DOMAINS order
    let colPrefs = toggleRosterDomainColumn(DEFAULT_ROSTER_COLUMN_PREFS, 'social');
    colPrefs = toggleRosterDomainColumn(colPrefs, 'earth');
    expect(colPrefs.visibleDomains).toEqual(['earth', 'social']);
    colPrefs = toggleRosterDomainColumn(colPrefs, 'earth');
    expect(colPrefs.visibleDomains).toEqual(['social']);

    const start = startQuickStartDay1(createTitleGameState(505), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamberId = Object.keys(cave.chambers)[0];
    state.tick = TICKS_PER_DAY * 2 - 100; // 2300 ticks

    const elder = Object.values(state.critters).find((c) => c.needs.health > 0)!;
    elder.name = 'Elder';
    elder.birthTick = 0; // age 2300 -> displays 1d
    elder.size = 1.05;
    elder.equipment = { head: 'bark_cap', body: null, mainHand: 'stone_pick', offHand: null };
    elder.domainExperience.earth = 4;
    elder.domainExperience.arcane = 12;

    const mid = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'worker',
      name: 'Mid',
      birthTick: 500 // age 1800 -> also displays 1d!
    });
    mid.size = 1.2;
    mid.equipment = { head: null, body: 'moss_cloak', mainHand: null, offHand: null };
    mid.domainExperience.earth = 15;
    mid.domainExperience.arcane = 2;

    const young = createCritterEntity(state, {
      caveId: cave.id,
      chamberId: starterChamberId,
      role: 'hatchling',
      name: 'Young',
      birthTick: 1900 // age 400 -> displays 0d
    });
    young.size = 0.55;
    young.equipment = { head: null, body: null, mainHand: null, offHand: null };
    young.domainExperience.earth = 0;
    young.domainExperience.arcane = 20;

    state.critters[mid.id] = mid;
    state.critters[young.id] = young;

    // Age descending (oldest first): breaks the 1d display tie by birthTick!
    const ageDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'age',
      direction: 'desc'
    });
    expect(ageDescHtml).toContain('data-sort-col="age"');
    expect(ageDescHtml).toContain('data-sort-col="size"');
    expect(ageDescHtml).toContain('data-sort-col="equipment"');
    expect(getOrderedRowCritterIds(ageDescHtml)).toEqual([elder.id, mid.id, young.id]);
    expect(getCritterRowHtml(ageDescHtml, elder.id)).toContain('>1d</td>');
    expect(getCritterRowHtml(ageDescHtml, mid.id)).toContain('>1d</td>');
    expect(getCritterRowHtml(ageDescHtml, young.id)).toContain('>0d</td>');

    // Age ascending (youngest first)
    const ageAscHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'age',
      direction: 'asc'
    });
    expect(getOrderedRowCritterIds(ageAscHtml)).toEqual([young.id, mid.id, elder.id]);

    // Size descending / formatting
    const sizeDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'size',
      direction: 'desc'
    });
    expect(getOrderedRowCritterIds(sizeDescHtml)).toEqual([mid.id, elder.id, young.id]);
    expect(getCritterRowHtml(sizeDescHtml, mid.id)).toContain('>1.20</td>');
    expect(getCritterRowHtml(sizeDescHtml, young.id)).toContain('>0.55</td>');

    // Equipped summary column & sorting (2 items -> 1 item -> 0 items)
    const equipDescHtml = renderSystemModalHtml(state, 'roster', null, null, undefined, {
      column: 'equipment',
      direction: 'desc'
    });
    expect(getOrderedRowCritterIds(equipDescHtml)).toEqual([elder.id, mid.id, young.id]);
    const barkCapName = getItemDef('bark_cap')!.name;
    const stonePickName = getItemDef('stone_pick')!.name;
    const elderEquipRow = getCritterRowHtml(equipDescHtml, elder.id);
    expect(elderEquipRow).toContain(`${barkCapName}, ${stonePickName}`);
    expect(elderEquipRow).toContain(
      `${t('common.equipHead')}: ${barkCapName} • ${t('common.equipMainHand')}: ${stonePickName}`
    );
    expect(getCritterRowHtml(equipDescHtml, young.id)).toContain(
      `<span class="muted">${t('common.dash')}</span>`
    );

    // Domain skill column picker & sorting by effective domain skill (Elder: 4 base + 15 pick = 19 > Mid: 15 > Young: 0)
    const pickerHtml = renderSystemModalHtml(
      state,
      'roster',
      null,
      null,
      undefined,
      { column: 'domain:earth', direction: 'desc' },
      { visibleDomains: ['earth', 'arcane'], pickerOpen: true }
    );
    expect(pickerHtml).toContain('data-action="set-all-roster-domain-cols"');
    expect(pickerHtml).toContain('data-action="toggle-roster-domain-col"');
    expect(pickerHtml).toContain('data-domain="earth"');
    expect(pickerHtml).toContain('>✓ Earth</button>');
    expect(pickerHtml).toContain(t('panels.roster.columnsBtn', { count: 2 }));
    expect(pickerHtml).toContain('data-sort-col="domain:earth"');
    expect(pickerHtml).toContain('data-sort-col="domain:arcane"');
    expect(pickerHtml).toContain('aria-sort="descending"');
    expect(pickerHtml).toContain('>Earth ▼</button>');
    expect(getOrderedRowCritterIds(pickerHtml)).toEqual([elder.id, mid.id, young.id]);
    expect(getCritterRowHtml(pickerHtml, elder.id)).toContain(
      `title="${t('panels.roster.domainTitle', {
        label: 'Earth',
        val: 19,
        bonus: t('panels.roster.domainBonus', { base: 4 })
      })}">19</td>`
    );

    // Hidden domain sort falls back cleanly to default hunger sort
    const hiddenSortHtml = renderSystemModalHtml(
      state,
      'roster',
      null,
      null,
      undefined,
      { column: 'domain:earth', direction: 'desc' },
      { visibleDomains: [], pickerOpen: false }
    );
    expect(hiddenSortHtml).not.toContain('data-sort-col="domain:earth"');
    expect(hiddenSortHtml).toContain('aria-sort="ascending"');
    expect(hiddenSortHtml).toContain(`>${t('panels.roster.col.hunger')} ▲</button>`);
  });
});

describe('Colony Job Priorities Panel', () => {
  it('hides job priority controls while job_prioritization Fact is locked and shows responsive controls once unlocked', () => {
    const started = startQuickStartDay1(createTitleGameState(3344), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const cave = state.caves[state.activeCaveId];

    // Locked: button and panel hidden even if open flag is true
    const lockedHtml = renderSystemModalHtml(
      state,
      'roster',
      null,
      null,
      undefined,
      DEFAULT_ROSTER_SORT,
      DEFAULT_ROSTER_COLUMN_PREFS,
      null,
      true
    );
    expect(lockedHtml).not.toContain('data-action="toggle-roster-priorities-picker"');
    expect(lockedHtml).not.toContain('job-priorities-panel');

    // Unlocked + collapsed: shows Priorities button without panel
    state.progression.facts.push('job_prioritization');
    const collapsedHtml = renderSystemModalHtml(
      state,
      'roster',
      null,
      null,
      undefined,
      DEFAULT_ROSTER_SORT,
      DEFAULT_ROSTER_COLUMN_PREFS,
      null,
      false
    );
    expect(collapsedHtml).toContain('data-action="toggle-roster-priorities-picker"');
    expect(collapsedHtml).toContain(t('panels.roster.prioritiesBtn'));
    expect(collapsedHtml).not.toContain('job-priorities-panel');

    // Unlocked + expanded with custom override: shows modified badge, top order preview, and all slider/number controls
    cave.jobPriorities = { tend_egg_nest: 120 };
    const expandedHtml = renderSystemModalHtml(
      state,
      'roster',
      null,
      null,
      undefined,
      DEFAULT_ROSTER_SORT,
      DEFAULT_ROSTER_COLUMN_PREFS,
      null,
      true
    );
    expect(expandedHtml).toContain(t('panels.roster.prioritiesBtnModified', { count: 1 }));
    expect(expandedHtml).toContain('job-priorities-panel');
    expect(expandedHtml).toContain('data-job-priority-slider="tend_egg_nest"');
    expect(expandedHtml).toContain('data-job-priority-input="tend_egg_nest"');
    expect(expandedHtml).toContain('data-job-priority-val="tend_egg_nest"');
    expect(expandedHtml).toContain('data-action="step-job-priority"');
    expect(expandedHtml).toContain('data-action="reset-job-priority"');
    expect(expandedHtml).toContain('data-action="reset-all-job-priorities"');
    expect(expandedHtml).toContain('inputmode="numeric"');
    expect(expandedHtml).toContain(`#1 🥚 ${t('job.priority.tend_egg_nest.label')} (120)`);
  });
});

describe('Locked Mission Tabs & Incubation Rule Hints', () => {
  it('hides locked mission tabs, falls back from a stale locked selection, and hides the expedition card when none are unlocked', () => {
    const started = startQuickStartDay1(createTitleGameState(4455), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    // Day 1 has foraging unlocked, fishing & extortion locked
    const html = renderSystemModalHtml(state, 'missions', null, null, {
      type: 'extort',
      targetNodeId: 'world_nearby_woods',
      squadIds: []
    });
    expect(html).toContain('data-mission-type="gather"');
    expect(html).not.toContain('data-mission-type="fish"');
    expect(html).not.toContain('data-mission-type="extort"');
    expect(html).not.toContain('🔒');
    // Stale locked selection falls back cleanly to an unlocked mission type
    expect(html).toContain(`data-action="dispatch-regional-mission"`);
    expect(html).toContain(MISSION_TYPE_META.gather.label);

    // Unlocking fishing reveals its tab
    state.progression.facts.push('fishing');
    const fishHtml = renderSystemModalHtml(state, 'missions', null, null, {
      type: 'fish',
      targetNodeId: 'world_creek',
      squadIds: []
    });
    expect(fishHtml).toContain('data-mission-type="fish"');
    expect(fishHtml).not.toContain('data-mission-type="extort"');
    expect(fishHtml).not.toContain('🔒');

    // No unlocked mission types hides the expedition launch card cleanly
    state.progression.facts = [];
    const noneHtml = renderSystemModalHtml(state, 'missions', null, null);
    expect(noneHtml).not.toContain('data-action="select-mission-type"');
    expect(noneHtml).not.toContain('data-action="dispatch-regional-mission"');
    expect(noneHtml).not.toContain('🔒');
  });

  it('hides locked incubation rules in Hatchery Lore until their required Fact is unlocked', () => {
    const started = startQuickStartDay1(createTitleGameState(5566), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const dragonRule = INCUBATION_RULE_DEFS.find((r) => r.requiredFact === 'draconic_incubation');
    expect(dragonRule).toBeDefined();
    if (!dragonRule) return;

    const lockedHtml = renderSystemModalHtml(state, 'mind', null, null);
    expect(lockedHtml).not.toContain(dragonRule.name);
    expect(lockedHtml).not.toContain('🔒');

    state.progression.facts.push('draconic_incubation');
    const unlockedHtml = renderSystemModalHtml(state, 'mind', null, null);
    expect(unlockedHtml).toContain(dragonRule.name);
    expect(unlockedHtml).toContain(`✓ ${FACT_CATALOG.draconic_incubation.name}`);
    expect(unlockedHtml).not.toContain('🔒');
  });
});

describe('Active Ideas Queue Controls', () => {
  function getIdeaCardHtml(html: string, ideaId: string): string {
    const marker = `data-idea-id="${ideaId}"`;
    const idx = html.indexOf(marker);
    expect(idx).toBeGreaterThan(-1);
    const start = html.lastIndexOf('<div class="section-card"', idx);
    const end = html.indexOf('</div>\n                </div>', idx);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return html.slice(start, end);
  }

  it('renders reorder buttons for multi-item queues and disables cancel once progress > 0 or slots are full', () => {
    const started = startQuickStartDay1(createTitleGameState(6677), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    shaman.notions = [];
    shaman.maxNotions = 3;

    // Single unstarted idea -> Cancel enabled, no reorder buttons
    state.progression.activeIdeas = {
      idea_a: {
        defId: 'grub_farm',
        progress: 0,
        requiredProgress: 300,
        assignedShamanId: shaman.id
      }
    };
    const singleHtml = renderSystemModalHtml(state, 'mind', null, null);
    expect(singleHtml).not.toContain('data-action="move-idea-up"');
    expect(singleHtml).not.toContain('data-action="move-idea-down"');
    expect(singleHtml).toContain('data-action="cancel-active-idea"');
    expect(getIdeaCardHtml(singleHtml, 'idea_a')).not.toContain('disabled');

    // Two ideas: first has progress (Cancel disabled, Up disabled), second is unstarted (Cancel enabled, Down disabled)
    state.progression.activeIdeas = {
      idea_a: {
        defId: 'grub_farm',
        progress: 120,
        requiredProgress: 300,
        assignedShamanId: shaman.id
      },
      idea_b: {
        defId: 'egg_nest',
        progress: 0,
        requiredProgress: 300,
        assignedShamanId: shaman.id
      }
    };
    const twoHtml = renderSystemModalHtml(state, 'mind', null, null);
    const cardA = getIdeaCardHtml(twoHtml, 'idea_a');
    const cardB = getIdeaCardHtml(twoHtml, 'idea_b');
    expect(cardA).toContain('#1');
    expect(cardB).toContain('#2');
    expect(cardA).toMatch(/data-action="move-idea-up"[^>]*disabled/);
    expect(cardA).not.toMatch(/data-action="move-idea-down"[^>]*disabled/);
    expect(cardA).toMatch(/data-action="cancel-active-idea"[^>]*disabled/);
    expect(cardA).toContain(t('panels.mind.ideaCancelStartedTitle'));

    expect(cardB).not.toMatch(/data-action="move-idea-up"[^>]*disabled/);
    expect(cardB).toMatch(/data-action="move-idea-down"[^>]*disabled/);
    expect(cardB).not.toMatch(/data-action="cancel-active-idea"[^>]*disabled/);
    expect(cardB).toContain(t('panels.mind.ideaCancelTitle'));

    // Full contemplation slots disable Cancel on unstarted ideas with explanation
    shaman.notions = [
      { id: 'n1', defId: 'ladders', discoveredTick: 0 },
      { id: 'n2', defId: 'pit_traps', discoveredTick: 0 },
      { id: 'n3', defId: 'clayworks', discoveredTick: 0 }
    ];
    const fullHtml = renderSystemModalHtml(state, 'mind', null, null);
    const fullCardB = getIdeaCardHtml(fullHtml, 'idea_b');
    expect(fullCardB).toMatch(/data-action="cancel-active-idea"[^>]*disabled/);
    expect(fullCardB).toContain(t('panels.mind.ideaCancelNoSlotTitle'));
  });
});

describe("Shaman's Mind Live Speed & Pause Restoration", () => {
  it('auto-pauses when opening Mind, lets simulation run when unpaused, and restores the prior speed on close or switch', () => {
    expect(isModalBlockingSimulation('none')).toBe(false);
    expect(isModalBlockingSimulation('mind')).toBe(false);
    expect(isModalBlockingSimulation('missions')).toBe(true);
    expect(isModalBlockingSimulation('roster')).toBe(true);
    expect(isModalBlockingSimulation('log')).toBe(true);

    // 2x -> open mind (pauses, remembers 2) -> unpause to 1x -> close mind (restores 2)
    const openFrom2 = transitionModalSpeed('none', 'mind', 2, null);
    expect(openFrom2).toEqual({ speed: 0, savedMindSpeed: 2 });
    const closeAfterUnpause = transitionModalSpeed('mind', 'none', 1, openFrom2.savedMindSpeed);
    expect(closeAfterUnpause).toEqual({ speed: 2, savedMindSpeed: null });

    // 1x -> open mind (pauses, remembers 1) -> close mind (restores 1)
    const openFrom1 = transitionModalSpeed('none', 'mind', 1, null);
    expect(openFrom1).toEqual({ speed: 0, savedMindSpeed: 1 });
    expect(transitionModalSpeed('mind', 'none', 0, openFrom1.savedMindSpeed)).toEqual({
      speed: 1,
      savedMindSpeed: null
    });

    // 0 (paused) -> open mind -> user sets 2x -> close mind (restores 0)
    const openFrom0 = transitionModalSpeed('none', 'mind', 0, null);
    expect(openFrom0).toEqual({ speed: 0, savedMindSpeed: 0 });
    expect(transitionModalSpeed('mind', 'none', 2, openFrom0.savedMindSpeed)).toEqual({
      speed: 0,
      savedMindSpeed: null
    });

    // Switching straight from mind to another modal restores the prior speed immediately
    expect(transitionModalSpeed('mind', 'roster', 0, 2)).toEqual({
      speed: 2,
      savedMindSpeed: null
    });

    // Re-entering mind while already open is a no-op
    expect(transitionModalSpeed('mind', 'mind', 1, 2)).toEqual({
      speed: 1,
      savedMindSpeed: 2
    });
  });

  it("renders synced pause/1x/2x speed controls in the Shaman's Mind header", () => {
    const started = startQuickStartDay1(createTitleGameState(7788), []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    state.speed = 0;
    const pausedHtml = renderSystemModalHtml(state, 'mind', null, null);
    expect(pausedHtml).toMatch(/data-action="set-speed" data-speed="0" class="btn-active"/);
    expect(pausedHtml).toMatch(/data-action="set-speed" data-speed="1" class=""/);
    expect(pausedHtml).toMatch(/data-action="set-speed" data-speed="2" class=""/);

    state.speed = 2;
    const fastHtml = renderSystemModalHtml(state, 'mind', null, null);
    expect(fastHtml).toMatch(/data-action="set-speed" data-speed="2" class="btn-active"/);
    expect(fastHtml).toMatch(/data-action="set-speed" data-speed="0" class=""/);
  });
});
