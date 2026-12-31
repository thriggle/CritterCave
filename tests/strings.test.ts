import { afterEach, describe, expect, it } from 'vitest';

import { INTRO_LOOT_CATALOG } from '../src/data/introMap';
import {
  resetLocaleStrings,
  setLocaleStrings,
  t,
  tList
} from '../src/data/strings';
import { MISSION_TYPE_META } from '../src/sim/missions';
import { JOB_DUTY_META } from '../src/types/state';

afterEach(() => {
  resetLocaleStrings();
});

describe('String Localization Helper', () => {
  it('looks up default English strings and interpolates placeholders', () => {
    expect(t('hud.bulk.label')).toBe('Bulk:');
    expect(t('modal.draft.selectedPoints', { used: 3, max: 6 })).toBe(
      'Selected Points: 3 / 6'
    );
    expect(
      t('save.error.unsupportedVersion', { version: 99, expected: 4 })
    ).toBe('Unsupported saveVersion 99 (expected 4).');
  });

  it('preserves unknown or missing placeholder tokens verbatim', () => {
    expect(t('modal.draft.selectedPoints', { used: 2 })).toBe(
      'Selected Points: 2 / {max}'
    );
    expect(t('modal.draft.selectedPoints')).toBe(
      'Selected Points: {used} / {max}'
    );
  });

  it('parses comma-separated pools cleanly with tList()', () => {
    const names = tList('sim.factory.critterNames');
    expect(names.length).toBeGreaterThan(5);
    expect(names.every((n) => n === n.trim() && n.length > 0)).toBe(true);

    setLocaleStrings({
      'sim.factory.critterNames': ' Alpha , , Beta,  Gamma  ,'
    });
    expect(tList('sim.factory.critterNames')).toEqual([
      'Alpha',
      'Beta',
      'Gamma'
    ]);
  });

  it('replaces active overrides cleanly and restores defaults via resetLocaleStrings()', () => {
    const defaultBulk = t('hud.bulk.label');
    const defaultWealth = t('hud.wealth.label');

    setLocaleStrings({
      'hud.bulk.label': 'Volumen:',
      'modal.draft.selectedPoints': 'Puntos: {used} de {max}'
    });
    expect(t('hud.bulk.label')).toBe('Volumen:');
    expect(t('modal.draft.selectedPoints', { used: 4, max: 6 })).toBe(
      'Puntos: 4 de 6'
    );
    expect(t('hud.wealth.label')).toBe(defaultWealth);

    // Calling setLocaleStrings again replaces prior overrides rather than leaking old ones
    setLocaleStrings({ 'hud.wealth.label': 'Riqueza:' });
    expect(t('hud.bulk.label')).toBe(defaultBulk);
    expect(t('hud.wealth.label')).toBe('Riqueza:');

    resetLocaleStrings();
    expect(t('hud.bulk.label')).toBe(defaultBulk);
    expect(t('hud.wealth.label')).toBe(defaultWealth);
  });

  it('dynamically updates getter-backed catalog metadata when locale overrides change', () => {
    const origLootName = INTRO_LOOT_CATALOG.ember_jar.name;
    const origMissionLabel = MISSION_TYPE_META.gather.label;
    const origDutyLabel = JOB_DUTY_META.dig.label;

    setLocaleStrings({
      'intro.loot.ember_jar.name': 'Tarro de Brasas',
      'sim.missions.meta.gather.label': 'Recolectar',
      'job.duty.dig.label': 'Excavar y Ampliar'
    });

    expect(INTRO_LOOT_CATALOG.ember_jar.name).toBe('Tarro de Brasas');
    expect(MISSION_TYPE_META.gather.label).toBe('Recolectar');
    expect(JOB_DUTY_META.dig.label).toBe('Excavar y Ampliar');

    resetLocaleStrings();
    expect(INTRO_LOOT_CATALOG.ember_jar.name).toBe(origLootName);
    expect(MISSION_TYPE_META.gather.label).toBe(origMissionLabel);
    expect(JOB_DUTY_META.dig.label).toBe(origDutyLabel);
  });
});
