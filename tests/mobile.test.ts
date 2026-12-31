import { describe, expect, it } from 'vitest';

import { DEFAULT_AUDIO_PREFS } from '../src/audio/audioManager';
import { WORLD_HEIGHT, WORLD_WIDTH } from '../src/data/constants';
import { t } from '../src/data/strings';
import {
  CameraState,
  clampCameraPan,
  computeFitCamera,
  computeFocusCamera,
  computePinchCameraUpdate,
  MAX_CAMERA_SCALE,
  MIN_CAMERA_SCALE
} from '../src/render/canvasHost';
import { getCritterWorldPosition, hitTestCaveScene } from '../src/render/caveRenderer';
import { hitTestIntroNode } from '../src/render/introRenderer';
import { hitTestWorldNode } from '../src/render/worldRenderer';
import { createTitleGameState } from '../src/sim/factory';
import { startBurningVillageIntro, startQuickStartDay1 } from '../src/sim/intro';
import { renderTopLeftHudHtml, renderTopRightHudHtml } from '../src/ui/hud';
import { renderDigToolBannerHtml, renderInspectorHtml } from '../src/ui/inspector';
import { renderBottomBarHtml } from '../src/ui/panels';

describe('CanvasHost touch camera math', () => {
  it('scales proportionally around the pinch midpoint and tracks midpoint translation', () => {
    const startCam: CameraState = { offsetX: 100, offsetY: 50, scale: 1 };
    // World point at initial midpoint (200, 150) is (100, 100)
    const prevA = { x: 150, y: 150 };
    const prevB = { x: 250, y: 150 }; // dist 100, mid (200, 150)
    const nextA = { x: 120, y: 190 };
    const nextB = { x: 320, y: 190 }; // dist 200, mid (220, 190)

    const next = computePinchCameraUpdate(startCam, prevA, prevB, nextA, nextB);
    expect(next.scale).toBeCloseTo(2, 5);
    // World point (100, 100) should now project to next midpoint (220, 190)
    expect(100 * next.scale + next.offsetX).toBeCloseTo(220, 5);
    expect(100 * next.scale + next.offsetY).toBeCloseTo(190, 5);
  });

  it('clamps pinch zoom within [MIN_CAMERA_SCALE, MAX_CAMERA_SCALE] and ignores zero distance', () => {
    const startCam: CameraState = { offsetX: 0, offsetY: 0, scale: 1.5 };
    const zoomIn = computePinchCameraUpdate(
      startCam,
      { x: 100, y: 100 },
      { x: 110, y: 100 },
      { x: 0, y: 100 },
      { x: 400, y: 100 }
    );
    expect(zoomIn.scale).toBe(MAX_CAMERA_SCALE);

    const zoomOut = computePinchCameraUpdate(
      startCam,
      { x: 0, y: 100 },
      { x: 400, y: 100 },
      { x: 100, y: 100 },
      { x: 110, y: 100 }
    );
    expect(zoomOut.scale).toBe(MIN_CAMERA_SCALE);

    const degenerate = computePinchCameraUpdate(
      startCam,
      { x: 100, y: 100 },
      { x: 100, y: 100 },
      { x: 150, y: 100 },
      { x: 250, y: 100 }
    );
    expect(degenerate.scale).toBe(1.5);
  });

  it('applies soft pan bounds so the world cannot drift completely off-screen', () => {
    const farLeft = clampCameraPan(
      { offsetX: -5000, offsetY: -5000, scale: 1 },
      390,
      844,
      WORLD_WIDTH,
      WORLD_HEIGHT
    );
    expect(farLeft.offsetX).toBeGreaterThan(-WORLD_WIDTH);
    expect(farLeft.offsetY).toBeGreaterThan(-WORLD_HEIGHT);
    expect(farLeft.offsetX + WORLD_WIDTH).toBeCloseTo(117, 5);

    const farRight = clampCameraPan(
      { offsetX: 5000, offsetY: 5000, scale: 1 },
      390,
      844,
      WORLD_WIDTH,
      WORLD_HEIGHT
    );
    expect(farRight.offsetX).toBeLessThan(390);
    expect(farRight.offsetY).toBeLessThan(844);
  });

  it('keeps desktop fitWorld math intact and uses full width on mobile', () => {
    const desktop = computeFitCamera(1440, 900, WORLD_WIDTH, WORLD_HEIGHT);
    expect(desktop.scale).toBeCloseTo(Math.min(1110 / WORLD_WIDTH, 770 / WORLD_HEIGHT) * 0.96, 5);
    expect(desktop.offsetX).toBeCloseTo((1110 - WORLD_WIDTH * desktop.scale) * 0.5 + 18, 5);
    expect(desktop.offsetY).toBeCloseTo((770 - WORLD_HEIGHT * desktop.scale) * 0.5 + 62, 5);

    const mobile = computeFitCamera(390, 844, WORLD_WIDTH, WORLD_HEIGHT);
    expect(mobile.scale).toBe(MIN_CAMERA_SCALE);
    expect(mobile.offsetX).toBeCloseTo((390 - WORLD_WIDTH * mobile.scale) * 0.5, 5);

    const focused = computeFocusCamera(390, 844, WORLD_WIDTH, WORLD_HEIGHT, 350, 310, 0.78, 0.45);
    expect(focused.scale).toBe(0.78);
    // Starter chamber should project near the horizontal center of the phone screen
    expect(350 * focused.scale + focused.offsetX).toBeCloseTo(195, 5);
  });
});

describe('Touch-padded hit testing', () => {
  it('expands hit radii in cave, intro, and world views without changing defaults', () => {
    const start = startQuickStartDay1(createTitleGameState(7), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const critter = Object.values(state.critters).find((c) => c.caveId === cave.id)!;
    const cPos = getCritterWorldPosition(cave, critter)!;

    // 22 world units away: misses desktop default (16), hits with touch padding (10)
    const offsetPoint = { x: cPos.x + 22, y: cPos.y };
    expect(hitTestCaveScene(cave, state.critters, offsetPoint)?.type).not.toBe('critter');
    expect(hitTestCaveScene(cave, state.critters, offsetPoint, 10)).toEqual({
      type: 'critter',
      id: critter.id
    });

    // World node: 42 units away misses default (34), hits with padding (10)
    const home = state.world.nodes.world_home_cave;
    const worldOffset = { x: home.pos.x + 42, y: home.pos.y };
    expect(hitTestWorldNode(state, worldOffset)).toBeNull();
    expect(hitTestWorldNode(state, worldOffset, 10)).toBe('world_home_cave');

    // Intro node: 56 units away misses default (48), hits with padding (12)
    const introState = startBurningVillageIntro(createTitleGameState(9));
    const introNode = introState.intro!.nodes[introState.intro!.playerNodeId];
    const introOffset = { x: introNode.pos.x + 56, y: introNode.pos.y };
    expect(hitTestIntroNode(introState.intro!, introOffset)).toBeNull();
    expect(hitTestIntroNode(introState.intro!, introOffset, 12)).toBe(introNode.id);
  });
});

describe('Responsive HUD, Bottom Sheet, Dig Banner & Bottom Bar', () => {
  it('renders compact mobile HUD summary, overflow menu, and intro escape controls', () => {
    const start = startQuickStartDay1(createTitleGameState(11), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;

    // Desktop defaults unchanged
    const desktopTopLeft = renderTopLeftHudHtml(state);
    expect(desktopTopLeft).not.toContain('toggle-resource-popover');
    const desktopTopRight = renderTopRightHudHtml(state, '12:00:00', DEFAULT_AUDIO_PREFS, false);
    expect(desktopTopRight).not.toContain('toggle-mobile-menu');
    expect(desktopTopRight).toContain('class="hotkey-hint"');

    // Mobile compact summary closed vs open popover
    const compactClosed = renderTopLeftHudHtml(state, { compact: true, resourcePopoverOpen: false });
    expect(compactClosed).toContain('data-action="toggle-resource-popover"');
    expect(compactClosed).not.toContain('class="resource-popover"');

    const compactOpen = renderTopLeftHudHtml(state, { compact: true, resourcePopoverOpen: true });
    expect(compactOpen).toContain('class="resource-popover"');
    expect(compactOpen).toContain(t('hud.bulk.label'));
    expect(compactOpen).toContain(t('hud.wealth.label'));

    // Mobile top-right overflow menu closed vs open
    const rightClosed = renderTopRightHudHtml(state, '12:00:00', DEFAULT_AUDIO_PREFS, false, {
      compact: true,
      mobileMenuOpen: false
    });
    expect(rightClosed).toContain('data-action="toggle-mobile-menu"');
    expect(rightClosed).not.toContain('class="mobile-menu-popover"');

    const rightOpen = renderTopRightHudHtml(state, '12:00:00', DEFAULT_AUDIO_PREFS, false, {
      compact: true,
      mobileMenuOpen: true
    });
    expect(rightOpen).toContain('class="mobile-menu-popover"');
    expect(rightOpen).toContain('data-action="toggle-tutorial"');
    expect(rightOpen).toContain('data-action="toggle-devtools"');
    expect(rightOpen).toContain('data-audio-slider="masterVolume"');

    // Intro compact mode keeps Scramble Escape Now accessible alongside menu button
    const introState = startBurningVillageIntro(createTitleGameState(12));
    const introRight = renderTopRightHudHtml(introState, 'not yet', DEFAULT_AUDIO_PREFS, false, {
      compact: true,
      mobileMenuOpen: false
    });
    expect(introRight).toContain('data-action="intro-emergency-exit"');
    expect(introRight).toContain('data-action="toggle-mobile-menu"');
  });

  it('renders bottom-sheet header bar only in compact mode and renders dig banner pill', () => {
    const start = startQuickStartDay1(createTitleGameState(13), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const state = start.state;
    const starterId = Object.keys(state.caves[state.activeCaveId].chambers)[0];

    const idleDigTool = { mode: 'none' as const, originChamberId: null, digSize: 'small' as const };
    const desktopInspector = renderInspectorHtml(state, idleDigTool, null);
    expect(desktopInspector).not.toContain('data-action="toggle-inspector-sheet"');

    const mobileInspector = renderInspectorHtml(state, idleDigTool, null, null, {
      compact: true,
      sheetState: 'peek'
    });
    expect(mobileInspector).toContain('data-action="toggle-inspector-sheet"');
    expect(mobileInspector).toContain('data-action="close-inspector"');
    expect(mobileInspector).toContain('class="inspector-sheet-body"');

    expect(renderDigToolBannerHtml(state, idleDigTool, null)).toBe('');

    const activeDigTool = {
      mode: 'freeform_dig' as const,
      originChamberId: starterId,
      digSize: 'small' as const
    };
    const digBanner = renderDigToolBannerHtml(state, activeDigTool, 'Too close');
    expect(digBanner).toContain(t('inspector.digBanner.freeform'));
    expect(digBanner).toContain('data-action="cancel-dig-tool"');
    expect(digBanner).toContain('Too close');
    expect(digBanner).not.toContain('data-action="set-dig-size"');

    state.progression.facts.push('large_chambers');
    const largeBanner = renderDigToolBannerHtml(state, activeDigTool, null);
    expect(largeBanner).toContain('data-action="set-dig-size"');

    const crossBanner = renderDigToolBannerHtml(
      state,
      { mode: 'cross_tunnel', originChamberId: starterId, digSize: 'small' },
      null
    );
    expect(crossBanner).toContain(t('inspector.digBanner.cross'));
  });

  it('includes both desktop and short mobile labels inside bottom navigation tabs', () => {
    const start = startQuickStartDay1(createTitleGameState(14), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const notionCount = Object.values(start.state.critters).reduce(
      (sum, c) => sum + (c.notions?.length ?? 0),
      0
    );
    const missionCount = Object.values(start.state.missions).filter((m) => !m.resolved).length;
    const critterCount = Object.values(start.state.critters).filter((c) => c.needs.health > 0).length;

    const html = renderBottomBarHtml(start.state, 'none');
    expect(html).toContain('class="tab-label-long"');
    expect(html).toContain('class="tab-label-short"');
    expect(html).toContain(t('panels.bottom.mindShort', { notions: notionCount }));
    expect(html).toContain(t('panels.bottom.missionsShort', { count: missionCount }));
    expect(html).toContain(t('panels.bottom.rosterShort', { count: critterCount }));
    expect(html).toContain(t('panels.bottom.logShort'));
  });
});
