import { describe, expect, it } from 'vitest';

import { COMPONENT_CATALOG, ENHANCEMENT_CATALOG } from '../src/data/components';
import { getItemDef } from '../src/data/items';
import { t } from '../src/data/strings';
import { createEggEntity, createTitleGameState } from '../src/sim/factory';
import { startQuickStartDay1 } from '../src/sim/intro';
import { connectExistingChambers, planFreeformChamberDig } from '../src/sim/logistics';
import { addItemCount } from '../src/sim/resources';
import { renderInspectorHtml } from '../src/ui/inspector';

function getOptionHtmlByMarker(html: string, marker: string): string {
  const idx = html.indexOf(marker);
  expect(idx).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<div class="build-option"', idx);
  const end = html.indexOf('</div>', idx);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function getBuildOptionHtml(html: string, componentId: string): string {
  return getOptionHtmlByMarker(html, `data-component="${componentId}"`);
}

function getCraftOptionHtml(html: string, itemId: string): string {
  return getOptionHtmlByMarker(html, `data-item-id="${itemId}"`);
}

function getEnhancementOptionHtml(html: string, enhancementId: string): string {
  return getOptionHtmlByMarker(html, `data-enhancement="${enhancementId}"`);
}

describe('Inspector Component Build Cost Highlighting', () => {
  it('highlights only missing ingredients for unbuildable unlocked components', () => {
    const start = startQuickStartDay1(createTitleGameState(42), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamber = Object.values(cave.chambers)[0];
    starterChamber.slots[0].component = null;
    starterChamber.slots[0].buildingComponent = null;
    state.selectedEntity = { type: 'chamber', id: starterChamber.id };
    state.progression.facts.push('egg_nest');
    // Match the exact shortfall case: can build Stone Cache (3/1/2), short on Wood/Clay for others
    cave.stockpiles = { stone: 3, wood: 1, clay: 2 };

    const html = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );

    const stoneName = getItemDef('stone')!.name;
    const woodName = getItemDef('wood')!.name;
    const clayName = getItemDef('clay')!.name;

    const denHtml = getBuildOptionHtml(html, 'den');
    expect(denHtml).toContain(
      t('common.costFormat', {
        cost: `1 ${stoneName}, <span class="cost-missing">2 ${woodName}</span>, 1 ${clayName}`
      })
    );
    expect(denHtml).toContain('disabled');

    const cacheHtml = getBuildOptionHtml(html, 'cache');
    expect(cacheHtml).not.toContain('cost-missing');
    expect(cacheHtml).not.toContain('disabled');

    const eggNestHtml = getBuildOptionHtml(html, 'egg_nest');
    expect(eggNestHtml).toContain(
      t('common.costFormat', {
        cost: `2 ${stoneName}, <span class="cost-missing">2 ${woodName}</span>, <span class="cost-missing">3 ${clayName}</span>`
      })
    );
    expect(eggNestHtml).toContain('disabled');

    // Locked components are hidden from build options
    expect(html).not.toContain('data-component="armory"');
    expect(html).not.toContain(COMPONENT_CATALOG.armory.name);
    expect(html).not.toContain('data-component="grub_farm"');
    expect(html).not.toContain('data-component="clayworks"');
    expect(html).not.toContain('🔒 Locked');
  });

  it('highlights ingredients that fall short due to reservations on other slots', () => {
    const start = startQuickStartDay1(createTitleGameState(99), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamber = Object.values(cave.chambers)[0];
    const chambers = Object.values(cave.chambers);
    starterChamber.slots[0].component = null;
    starterChamber.slots[0].buildingComponent = null;
    state.selectedEntity = { type: 'chamber', id: starterChamber.id };

    // Total wood is 3, which covers Den (2 wood) on its own, but another building slot reserves 2 wood
    cave.stockpiles = { stone: 5, wood: 3, clay: 5 };
    const otherChamber = {
      ...chambers[0],
      id: 'chamber_other_reserved',
      slots: [
        {
          ...chambers[0].slots[0],
          index: 0,
          component: null,
          buildingComponent: 'den' as const,
          deliveredMaterials: {}
        }
      ]
    };
    cave.chambers[otherChamber.id] = otherChamber;

    const html = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );

    const woodName = getItemDef('wood')!.name;
    const denHtml = getBuildOptionHtml(html, 'den');
    expect(denHtml).toContain(`<span class="cost-missing">2 ${woodName}</span>`);
    expect(denHtml).toContain(`(${t('common.reservedSuffix', { count: 2, name: woodName })})`);
    expect(denHtml).toContain('disabled');

    const cacheHtml = getBuildOptionHtml(html, 'cache');
    expect(cacheHtml).not.toContain('cost-missing');
    expect(cacheHtml).not.toContain('disabled');
  });

  it('highlights missing ingredients for equipment crafting recipes including queued crafts', () => {
    const start = startQuickStartDay1(createTitleGameState(123), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamber = Object.values(cave.chambers)[0];
    const slot = starterChamber.slots[0];
    slot.component = 'shaman_workshop';
    slot.buildingComponent = null;
    slot.craftingItemId = null;
    slot.craftQueueCount = 0;
    slot.deliveredMaterials = {};
    state.selectedEntity = { type: 'chamber', id: starterChamber.id };
    state.progression.facts.push('camp_craft', 'hide_the_door');

    // Knapped Stone Pick costs 1 wood, 2 stone -> wood ok, stone short
    // Woven Vine Sack costs 3 vines -> short
    // Padded Bark Cap costs 1 wood, 2 leaves -> both ok
    // Totem Headdress is locked (shaman_regalia missing)
    cave.stockpiles = { wood: 1, stone: 1, leaves: 2 };

    const html = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );

    const woodName = getItemDef('wood')!.name;
    const stoneName = getItemDef('stone')!.name;
    const vinesName = getItemDef('vines')!.name;

    const pickHtml = getCraftOptionHtml(html, 'stone_pick');
    expect(pickHtml).toContain(
      t('common.costFormat', {
        cost: `1 ${woodName}, <span class="cost-missing">2 ${stoneName}</span>`
      })
    );
    expect(pickHtml).toContain('disabled');

    const sackHtml = getCraftOptionHtml(html, 'woven_sack');
    expect(sackHtml).toContain(
      t('common.costFormat', {
        cost: `<span class="cost-missing">3 ${vinesName}</span>`
      })
    );
    expect(sackHtml).toContain('disabled');

    const capHtml = getCraftOptionHtml(html, 'bark_cap');
    expect(capHtml).not.toContain('cost-missing');
    expect(capHtml).not.toContain('disabled');

    // Locked equipment recipes are hidden from the crafting bench
    expect(html).not.toContain('data-item-id="totem_headdress"');
    expect(html).not.toContain(getItemDef('totem_headdress')!.name);
    expect(html).not.toContain('data-item-id="bone_staff"');
    expect(html).not.toContain('data-item-id="grub_farming_stick"');
    expect(html).not.toContain('🔒 Requires');

    // Queued same recipe checks targetQueueCount = 2 -> needs 2 wood, 4 stone total
    slot.craftingItemId = 'stone_pick';
    slot.craftQueueCount = 1;
    slot.deliveredMaterials = { wood: 1, stone: 1 };
    cave.stockpiles = { wood: 1, stone: 2 }; // unreserved + delivered = wood 2 (>=2), stone 3 (<4)

    const queuedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    const queuedPickHtml = getCraftOptionHtml(queuedHtml, 'stone_pick');
    expect(queuedPickHtml).toContain(
      t('common.costFormat', {
        cost: `1 ${woodName}, <span class="cost-missing">2 ${stoneName}</span>`
      })
    );
    expect(queuedPickHtml).toContain('disabled');
  });

  it('hides the crafting bench when no recipes are unlocked unless a craft is active', () => {
    const start = startQuickStartDay1(createTitleGameState(789), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamber = Object.values(cave.chambers)[0];
    const slot = starterChamber.slots[0];
    slot.component = 'shaman_workshop';
    slot.buildingComponent = null;
    slot.craftingItemId = null;
    slot.craftQueueCount = 0;
    slot.deliveredMaterials = {};
    state.selectedEntity = { type: 'chamber', id: starterChamber.id };
    state.progression.facts = [];

    const emptyHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(emptyHtml).not.toContain(t('inspector.craft.heading'));
    expect(emptyHtml).not.toContain('data-action="craft-slot-item"');

    slot.craftingItemId = 'stone_pick';
    slot.craftQueueCount = 1;
    slot.deliveredMaterials = {};
    const activeHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(activeHtml).toContain(t('inspector.craft.heading'));
    expect(activeHtml).toContain('data-action="cancel-slot-craft"');
    expect(activeHtml).not.toContain('data-action="craft-slot-item"');
  });

  it('highlights missing ingredients for tunnel enhancements', () => {
    const start = startQuickStartDay1(createTitleGameState(456), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const conn = Object.values(cave.connections).find(
      (c) => c.fromId === 'SURFACE' || c.toId === 'SURFACE'
    );
    expect(conn).toBeDefined();
    if (!conn) return;

    conn.enhancements = ['ladder'];
    state.selectedEntity = { type: 'connection', id: conn.id };
    state.progression.facts.push('ladders', 'pit_traps', 'hide_the_door');

    // Spiked Pit Trap: 2 stone, 2 wood, 1 clay -> stone ok, wood short, clay ok
    // Brushwood Disguise: 1 stone, 3 wood, 1 clay -> stone ok, wood short, clay ok
    // Rope & Peg Ladder: installed -> no cost-missing
    cave.stockpiles = { stone: 2, wood: 1, clay: 1 };

    const html = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );

    const stoneName = getItemDef('stone')!.name;
    const woodName = getItemDef('wood')!.name;
    const clayName = getItemDef('clay')!.name;

    const ladderHtml = getEnhancementOptionHtml(html, 'ladder');
    expect(ladderHtml).toContain(t('inspector.connection.installed'));
    expect(ladderHtml).not.toContain('cost-missing');

    const pitTrapHtml = getEnhancementOptionHtml(html, 'pit_trap');
    expect(pitTrapHtml).toContain(
      t('common.costFormat', {
        cost: `2 ${stoneName}, <span class="cost-missing">2 ${woodName}</span>, 1 ${clayName}`
      })
    );
    expect(pitTrapHtml).toContain('disabled');

    const disguiseHtml = getEnhancementOptionHtml(html, 'disguised_entrance');
    expect(disguiseHtml).toContain(
      t('common.costFormat', {
        cost: `1 ${stoneName}, <span class="cost-missing">3 ${woodName}</span>, 1 ${clayName}`
      })
    );
    expect(disguiseHtml).toContain('disabled');

    // Locked enhancements are hidden from tunnel enhancement options
    state.progression.facts = state.progression.facts.filter((f) => f !== 'pit_traps');
    const lockedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(lockedHtml).not.toContain('data-enhancement="pit_trap"');
    expect(lockedHtml).not.toContain(ENHANCEMENT_CATALOG.pit_trap.name);
    expect(lockedHtml).not.toContain('🔒');
    // Already-installed enhancements stay visible even without the fact
    state.progression.facts = state.progression.facts.filter((f) => f !== 'ladders');
    const installedNoFactHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    const installedLadderHtml = getEnhancementOptionHtml(installedNoFactHtml, 'ladder');
    expect(installedLadderHtml).toContain(t('inspector.connection.installed'));
  });

  it('hides the Expand to Large button until large_chambers is unlocked', () => {
    const start = startQuickStartDay1(createTitleGameState(567), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterChamber = Object.values(cave.chambers)[0];
    starterChamber.size = 'small';
    starterChamber.expandingToLarge = false;
    state.selectedEntity = { type: 'chamber', id: starterChamber.id };
    state.progression.facts = state.progression.facts.filter((f) => f !== 'large_chambers');

    const lockedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(lockedHtml).not.toContain('data-action="expand-large"');
    expect(lockedHtml).not.toContain('Large Cavern (Undiscovered)');
    expect(lockedHtml).not.toContain('🔒');

    state.progression.facts.push('large_chambers');
    const unlockedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(unlockedHtml).toContain('data-action="expand-large"');
    expect(unlockedHtml).toContain(t('inspector.chamber.expandBtnOn'));
  });
});

describe('Inspector Collapse Controls', () => {
  it('enables Collapse Tunnel only for redundant tunnels and warns about lost enhancements', () => {
    const start = startQuickStartDay1(createTitleGameState(321), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];
    const entranceConnId = Object.keys(cave.connections)[0];

    // Sole entrance tunnel is disabled with explanation
    state.selectedEntity = { type: 'connection', id: entranceConnId };
    const blockedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(blockedHtml).toContain('data-action="collapse-tunnel"');
    expect(blockedHtml).toContain('disabled');
    expect(blockedHtml).toContain(t('common.caveMouth'));

    // Add two excavated chambers and a cross-tunnel with a ladder enhancement
    cave.pockets = {};
    const digA = planFreeformChamberDig(state, starterId, { x: starter.pos.x + 130, y: starter.pos.y - 40 }, 'small');
    const digB = planFreeformChamberDig(state, starterId, { x: starter.pos.x + 130, y: starter.pos.y + 90 }, 'small');
    expect(digA.ok && digB.ok).toBe(true);
    if (!digA.ok || !digB.ok) return;
    cave.chambers[digA.chamberId].excavated = true;
    cave.chambers[digB.chamberId].excavated = true;

    const cross = connectExistingChambers(state, digA.chamberId, digB.chamberId);
    expect(cross.ok).toBe(true);
    if (!cross.ok) return;
    cave.connections[cross.connectionId].enhancements.push('ladder');
    state.selectedEntity = { type: 'connection', id: cross.connectionId };

    const openHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(openHtml).toContain(`data-connection-id="${cross.connectionId}"`);
    expect(openHtml).toContain(ENHANCEMENT_CATALOG.ladder.name);
    expect(openHtml).toContain(t('inspector.connection.collapseBtn'));
    const btnStart = openHtml.indexOf('data-action="collapse-tunnel"');
    const btnEnd = openHtml.indexOf('</button>', btnStart);
    expect(openHtml.slice(btnStart, btnEnd)).not.toContain('disabled');
  });

  it('renders component blocker, loose-item warning prompt, and inline Are-you-sure override for caverns', () => {
    const start = startQuickStartDay1(createTitleGameState(654), []);
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const state = start.state;
    const cave = state.caves[state.activeCaveId];
    const starterId = Object.keys(cave.chambers)[0];
    const starter = cave.chambers[starterId];

    const dig = planFreeformChamberDig(state, starterId, { x: starter.pos.x + 160, y: starter.pos.y }, 'small');
    expect(dig.ok).toBe(true);
    if (!dig.ok) return;
    const extra = cave.chambers[dig.chamberId];
    state.selectedEntity = { type: 'chamber', id: extra.id };

    // Unexcavated planned dig shows Cancel Excavation enabled
    const plannedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(plannedHtml).toContain(t('inspector.collapse.btnPlanned'));
    expect(plannedHtml).toContain('data-action="collapse-chamber"');

    // Excavated chamber with component -> disabled with dismantle prompt
    extra.excavated = true;
    extra.slots[0].component = 'cache';
    const withCompHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(withCompHtml).toContain(
      t('sim.logistics.errorCollapseBuiltComponents', { names: COMPONENT_CATALOG.cache.name })
    );
    const compBtnStart = withCompHtml.indexOf('data-action="collapse-chamber"');
    const compBtnEnd = withCompHtml.indexOf('</button>', compBtnStart);
    expect(withCompHtml.slice(compBtnStart, compBtnEnd)).toContain('disabled');

    // Dismantled with loose stone & loose egg -> Collapse Cavern... button then inline Are you sure? card
    extra.slots[0].component = null;
    addItemCount(extra.floorPile, 'stone', 3);
    const egg = createEggEntity(state, cave.id, extra.id);
    state.eggs[egg.id] = egg;

    const looseSummary = `3 ${getItemDef('stone')!.name}, ${t('sim.logistics.clutchEggLabel', { count: 1, s: '' })}`;
    const looseHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(looseHtml).toContain(looseSummary);
    expect(looseHtml).toContain(t('inspector.collapse.btnExcavatedEllipsis'));

    const confirmHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null,
      extra.id
    );
    expect(confirmHtml).toContain(t('inspector.collapse.confirmTitle'));
    expect(confirmHtml).toContain(looseSummary);
    expect(confirmHtml).toContain('data-action="confirm-collapse-chamber"');
    expect(confirmHtml).toContain('data-action="cancel-collapse-chamber"');
  });

  it('shows egg tending state immediately, gates quality forecast behind shell_heraldry, and displays hatched quality on critter', () => {
    const started = startQuickStartDay1(createTitleGameState(9105), ['trapped_critter']);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const state = started.state;
    const cave = state.caves[state.activeCaveId];
    const dig = planFreeformChamberDig(state, 'chamber_starter', { x: 458, y: 325 }, 'small');
    expect(dig.ok).toBe(true);
    if (!dig.ok) return;
    const nursery = cave.chambers[dig.chamberId];
    nursery.excavated = true;
    nursery.digProgress = 100;
    nursery.slots[0].component = 'egg_nest';

    state.eggs = {};
    const egg = createEggEntity(state, cave.id, nursery.id, {
      nestedSlotIndex: 0,
      evenIncubationTicks: 900,
      unevenIncubationTicks: 400
    });
    egg.progress = 42;
    state.eggs[egg.id] = egg;
    state.selectedEntity = { type: 'chamber', id: nursery.id };

    // Untended without shell_heraldry -> shows Untended 0.25×, hides numeric forecast
    const untendedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(untendedHtml).toContain(t('inspector.chamber.eggNestedUntended', { slot: 1 }));
    expect(untendedHtml).toContain(t('inspector.chamber.eggQualityUnread'));

    // Staff caregiver + unlock shell_heraldry -> shows Tended 1.0× and Robust (90% even • 900t even / 400t uneven)
    const worker = Object.values(state.critters).find((c) => c.role === 'worker')!;
    worker.location.chamberId = nursery.id;
    worker.location.movingToChamberId = null;
    worker.activity = 'working';
    worker.assignment = { mode: 'chamber', targetId: nursery.id, slotIndex: 0, pinned: true };
    state.progression.facts.push('shell_heraldry');

    const tendedHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(tendedHtml).toContain(t('inspector.chamber.eggNestedTended', { slot: 1 }));
    expect(tendedHtml).toContain('90% even');
    expect(tendedHtml).toContain('900t even / 400t uneven');

    // Hatched critter displays incubation quality & epigenetic trait deltas
    worker.incubationQuality = 'robust';
    worker.incubationTraitDeltas = { bravery: 1, awareness: 1 };
    state.selectedEntity = { type: 'critter', id: worker.id };
    const critterHtml = renderInspectorHtml(
      state,
      { mode: 'none', originChamberId: null, digSize: 'small' },
      null
    );
    expect(critterHtml).toContain(t('common.incubationQuality.robust'));
    expect(critterHtml).toContain('bravery +1, awareness +1');
  });
});
