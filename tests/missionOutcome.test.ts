import { afterEach, describe, expect, it } from 'vitest';

import { resetLocaleStrings, setLocaleStrings, t } from '../src/data/strings';
import { stepSimulationMany } from '../src/sim/engine';
import { createTitleGameState, unlockFactIfMissing } from '../src/sim/factory';
import { startQuickStartDay1 } from '../src/sim/intro';
import {
  dispatchRegionalMission,
  dispatchSurfaceForage,
  MissionChoiceOutcome,
  recallMission,
  resolveMissionChoice,
  stepActiveMissions
} from '../src/sim/missions';
import { renderBackdropModalHtml } from '../src/ui/eventModal';

afterEach(() => {
  resetLocaleStrings();
});

function startWithShaman(seed: number) {
  const started = startQuickStartDay1(createTitleGameState(seed), []);
  expect(started.ok).toBe(true);
  if (!started.ok) throw new Error('Failed to start game');
  return started.state;
}

describe('Interactive Mission Outcome Screen', () => {
  it('returns structured outcome for engage, null for skip, and trip summary for return while keeping pendingEvents empty', () => {
    const state = startWithShaman(4101);
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;

    const res = dispatchSurfaceForage(state, shaman.id, {
      filterCategories: ['bugs', 'firewood'],
      interactive: true
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    stepSimulationMany(state, 160);
    expect(state.pendingEvents.length).toBeGreaterThanOrEqual(1);
    const firstEv = state.pendingEvents[0];
    expect(firstEv.missionId).toBe(res.missionId);

    // Skip closes with no outcome screen
    const skipOutcome = resolveMissionChoice(state, res.missionId, 'skip');
    expect(skipOutcome).toBeNull();
    expect(state.pendingEvents.length).toBe(0);

    // Trigger next encounter and engage
    const mission = state.missions[res.missionId];
    expect(mission).toBeDefined();
    mission.elapsedTicks = mission.nextChallengeTick;
    stepActiveMissions(state);
    expect(state.pendingEvents.length).toBe(1);

    const attemptOutcome = resolveMissionChoice(state, res.missionId, 'engage');
    expect(attemptOutcome).not.toBeNull();
    expect(state.pendingEvents.length).toBe(0);
    expect(attemptOutcome?.kind).toBe('attempt');
    expect(attemptOutcome?.missionId).toBe(res.missionId);
    expect(attemptOutcome?.domain).toBeDefined();
    expect(attemptOutcome?.difficulty).toBeGreaterThan(0);
    expect(attemptOutcome?.successChancePct).toBeGreaterThanOrEqual(20);
    expect(attemptOutcome?.successChancePct).toBeLessThanOrEqual(95);
    expect(attemptOutcome?.squadHp.length).toBe(1);
    expect(attemptOutcome?.narrative.length).toBeGreaterThan(0);

    // If still active, trigger another encounter and return early
    if (attemptOutcome?.endedReason === null && state.missions[res.missionId]) {
      const m = state.missions[res.missionId];
      m.elapsedTicks = m.nextChallengeTick;
      stepActiveMissions(state);
      expect(state.pendingEvents.length).toBe(1);

      const returnOutcome = resolveMissionChoice(state, res.missionId, 'return');
      expect(returnOutcome).not.toBeNull();
      expect(state.pendingEvents.length).toBe(0);
      expect(returnOutcome?.kind).toBe('return');
      expect(returnOutcome?.endedReason).toBe('player');
      expect(returnOutcome?.canReturnNow).toBe(false);
      expect(state.missions[res.missionId]).toBeUndefined();
    }
  });

  it('supports recallMission() to end an ongoing mission cleanly from the outcome screen', () => {
    const state = startWithShaman(4102);
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    const res = dispatchSurfaceForage(state, shaman.id, { interactive: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    stepSimulationMany(state, 160);
    expect(state.missions[res.missionId]).toBeDefined();
    expect(state.pendingEvents.length).toBe(1);

    expect(recallMission(state, res.missionId)).toBe(true);
    expect(state.missions[res.missionId]).toBeUndefined();
    expect(state.pendingEvents.length).toBe(0);
    expect(recallMission(state, res.missionId)).toBe(false);
  });

  it('captures scout discovery and raid consequence deltas accurately', () => {
    const state = startWithShaman(4103);
    const cave = state.caves[state.activeCaveId];
    const shaman = Object.values(state.critters).find((c) => c.role === 'shaman')!;
    unlockFactIfMissing(state, 'raiding');
    shaman.domainExperience.smacking = 95;
    shaman.traits.awareness = 10;
    shaman.traits.bravery = 10;
    cave.revealedToOutsiders = false;

    const res = dispatchRegionalMission(state, {
      type: 'raid',
      targetNodeId: 'world_burned_ruins',
      critterIds: [shaman.id],
      interactive: true
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    shaman.activity = 'on_mission';
    shaman.location.chamberId = 'SURFACE';
    const mission = state.missions[res.missionId];
    mission.elapsedTicks = mission.nextChallengeTick;
    stepActiveMissions(state);

    const outcome = resolveMissionChoice(state, res.missionId, 'engage');
    expect(outcome).not.toBeNull();
    expect(outcome?.hostilityDelta).toBeGreaterThan(0);
    if (outcome?.succeeded) {
      expect(outcome.reputationDelta).toBeGreaterThan(0);
      expect(outcome.visibilityDelta).toBeGreaterThan(0);
      expect(outcome.caveNewlyRevealed).toBe(true);
    }
  });

  it('renders outcome modal ahead of pendingEvents, escapes dynamic HTML, switches buttons properly, and honors locale overrides', () => {
    const state = startWithShaman(4104);
    const evilName = '<img src=x onerror=alert(1)>';
    const escapedEvil = '&lt;img src=x onerror=alert(1)&gt;';

    // Queue a second pending event underneath to verify outcome renders first
    state.pendingEvents.push({
      id: 'ev_next',
      tick: state.tick,
      title: 'NEXT_EVENT_UNDERNEATH',
      body: 'Should wait until outcome is dismissed.',
      tone: 'info',
      choices: [{ id: 'ok', label: 'OK', description: 'OK' }]
    });

    const ongoingOutcome: MissionChoiceOutcome = {
      kind: 'attempt',
      missionId: 'mission_1',
      missionType: 'gather',
      missionIcon: '🌿',
      missionLabel: 'Gather',
      targetName: 'Bramblewood Fringe',
      leaderName: evilName,
      squadNames: evilName,
      challengeTitle: 'Hollow Log',
      succeeded: true,
      narrative: `${evilName} pried open the log!`,
      domain: 'herbology',
      difficulty: 3,
      successChancePct: 78,
      gainedLootParts: ['+3 Grubs'],
      handsFull: false,
      totalLootSummary: '3 Grubs',
      usedBulk: 3,
      maxBulk: 10,
      damageTaken: 0,
      squadHp: [{ name: evilName, hp: 100, damage: 0 }],
      discoveredNodeName: null,
      hostilityDelta: 0,
      reputationDelta: 0,
      visibilityDelta: 0,
      caveNewlyRevealed: false,
      sparkedNotion: {
        id: 'grub_farm',
        name: 'Grub Farming',
        description: 'Raise plump grubs indoors.'
      },
      endedReason: null,
      encountersResolved: 1,
      canReturnNow: true
    };

    const ongoingHtml = renderBackdropModalHtml(state, false, [], false, ongoingOutcome)!;
    expect(ongoingHtml).not.toContain('NEXT_EVENT_UNDERNEATH');
    expect(ongoingHtml).not.toContain(evilName);
    expect(ongoingHtml).toContain(escapedEvil);
    expect(ongoingHtml).toContain('Herbology • Diff 3 • 78% chance');
    expect(ongoingHtml).toContain('data-action="continue-mission-outcome"');
    expect(ongoingHtml).toContain('data-action="return-from-mission-outcome"');
    expect(ongoingHtml).not.toContain('data-action="open-mind-from-outcome"');

    // Ended outcome with sparked Notion shows Welcome Back + Open Shaman's Mind, no Head Home Now
    const endedOutcome: MissionChoiceOutcome = {
      ...ongoingOutcome,
      endedReason: 'full',
      canReturnNow: false
    };
    const endedHtml = renderBackdropModalHtml(state, false, [], false, endedOutcome)!;
    expect(endedHtml).toContain(t('modal.missionOutcome.welcomeBackBtn'));
    expect(endedHtml).toContain('data-action="open-mind-from-outcome"');
    expect(endedHtml).not.toContain('data-action="return-from-mission-outcome"');

    // Verify locale overrides apply to outcome modal labels & buttons
    setLocaleStrings({
      'domain.label.herbology': 'Herbolaria',
      'modal.missionOutcome.continueBtn': 'Seguir',
      'modal.missionOutcome.headHomeBtn': 'Volver'
    });
    const localizedHtml = renderBackdropModalHtml(state, false, [], false, ongoingOutcome)!;
    expect(localizedHtml).toContain('Herbolaria');
    expect(localizedHtml).toContain('Seguir');
    expect(localizedHtml).toContain('Volver');
  });
});
