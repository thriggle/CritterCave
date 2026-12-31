import { WORLD_HEIGHT, WORLD_WIDTH } from '../data/constants';
import { INTRO_LOOT_CATALOG } from '../data/introMap';
import { t } from '../data/strings';
import { distance2D, Point2D } from '../sim/graph';
import { canMoveIntroNode, getIntroAvatarWorldPosition } from '../sim/intro';
import { createEmptyInventory } from '../sim/resources';
import {
  createDefaultJobDuties,
  createEmptyDomainExperience,
  createEmptyEggExposure,
  createEmptyEquipment
} from '../sim/stats';
import { Critter, IntroState } from '../types/state';
import { CanvasHost } from './canvasHost';
import { drawCritterSprite } from './caveRenderer';

export function hitTestIntroNode(
  intro: IntroState,
  worldPos: Point2D,
  hitPaddingWorld = 0
): string | null {
  let bestId: string | null = null;
  let bestDist = 48 + hitPaddingWorld;
  for (const node of Object.values(intro.nodes)) {
    const d = distance2D(node.pos, worldPos);
    if (d <= bestDist) {
      bestDist = d;
      bestId = node.id;
    }
  }
  return bestId;
}

export function renderIntroScene(
  host: CanvasHost,
  intro: IntroState,
  timeSec: number
): void {
  const ctx = host.ctx;
  const isFallenCave = intro.setting === 'fallen_cave';

  // Full-screen atmospheric backdrop before camera transform
  ctx.save();
  ctx.scale(host.dpr, host.dpr);
  const bgGrad = ctx.createLinearGradient(0, 0, host.width, host.height);
  if (isFallenCave) {
    bgGrad.addColorStop(0, '#1c1926');
    bgGrad.addColorStop(0.55, '#2b2028');
    bgGrad.addColorStop(1, '#141722');
  } else {
    bgGrad.addColorStop(0, '#3a140d');
    bgGrad.addColorStop(0.55, '#251319');
    bgGrad.addColorStop(1, '#141c2b');
  }
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, host.width, host.height);
  ctx.restore();

  host.beginWorldTransform();

  // Mountain sanctuary silhouette on the upper right (cool slate-blue contrast!)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(670, 740);
  ctx.lineTo(790, 210);
  ctx.lineTo(955, 55);
  ctx.lineTo(1160, 120);
  ctx.lineTo(1180, 740);
  ctx.closePath();
  const mtGrad = ctx.createLinearGradient(720, 90, 1100, 620);
  mtGrad.addColorStop(0, '#2c3d55');
  mtGrad.addColorStop(1, '#172131');
  ctx.fillStyle = mtGrad;
  ctx.fill();
  ctx.restore();

  // Harsh advancing firelight / collapse glow from the left perimeter
  const threatAdvance = (intro.maxTurns - intro.enemyDistance) * 58;
  const fireWallX = 95 + threatAdvance;
  const fireGlow = ctx.createRadialGradient(
    fireWallX,
    430,
    30,
    fireWallX + 120,
    390,
    560
  );
  if (isFallenCave) {
    fireGlow.addColorStop(0, 'rgba(214, 92, 58, 0.42)');
    fireGlow.addColorStop(0.5, 'rgba(130, 65, 52, 0.18)');
    fireGlow.addColorStop(1, 'rgba(20, 23, 34, 0)');
  } else {
    fireGlow.addColorStop(0, 'rgba(255, 115, 36, 0.55)');
    fireGlow.addColorStop(0.55, 'rgba(214, 62, 24, 0.22)');
    fireGlow.addColorStop(1, 'rgba(20, 28, 43, 0)');
  }
  ctx.fillStyle = fireGlow;
  ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

  // Advancing human attacker silhouettes (or falling rock pillars in fallen_cave)
  drawAdvancingPerimeterThreat(ctx, intro, timeSec, isFallenCave);

  // Ambient drifting embers / dust particles
  for (let i = 0; i < 34; i++) {
    const seed = i * 97.31;
    const px = ((seed * 13 + timeSec * (28 + (i % 5) * 9)) % 980) + 40;
    const py =
      690 - ((seed * 7 + timeSec * (36 + (i % 7) * 8)) % 620) + Math.sin(timeSec * 2 + i) * 14;
    ctx.beginPath();
    ctx.arc(px, py, 1.8 + (i % 3), 0, Math.PI * 2);
    ctx.fillStyle = isFallenCave
      ? `rgba(215, 178, 140, ${0.25 + (i % 4) * 0.12})`
      : `rgba(255, ${140 + (i % 4) * 25}, 55, ${0.35 + (i % 3) * 0.18})`;
    ctx.fill();
  }

  const burnedSet = new Set(intro.burnedNodeIds);
  const frontierSet = new Set(intro.fireFrontierNodeIds);
  const isMoving = Boolean(intro.movingToNodeId && intro.nodes[intro.movingToNodeId]);

  // Draw graph paths / tunnels
  for (const edge of intro.edges) {
    const a = intro.nodes[edge.fromId];
    const b = intro.nodes[edge.toId];
    if (!a || !b) continue;

    const blocked = burnedSet.has(a.id) || burnedSet.has(b.id);
    const activeTravelEdge =
      isMoving &&
      ((a.id === intro.playerNodeId && b.id === intro.movingToNodeId) ||
        (b.id === intro.playerNodeId && a.id === intro.movingToNodeId));
    const reachableMove = isMoving
      ? activeTravelEdge
      : (a.id === intro.playerNodeId && canMoveIntroNode(intro, b.id)) ||
        (b.id === intro.playerNodeId && canMoveIntroNode(intro, a.id));

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.pos.x, a.pos.y);
    ctx.lineTo(b.pos.x, b.pos.y);
    ctx.lineWidth = reachableMove ? 8 : 5;
    ctx.lineCap = 'round';
    if (blocked) {
      ctx.strokeStyle = 'rgba(190, 58, 36, 0.35)';
      ctx.setLineDash([8, 8]);
    } else if (reachableMove) {
      ctx.strokeStyle = '#ffd07b';
    } else {
      ctx.strokeStyle = 'rgba(212, 184, 148, 0.38)';
    }
    ctx.stroke();
    ctx.restore();
  }

  // Draw village huts / fallen cave nodes
  const hoveredId = hitTestIntroNode(intro, host.hoverWorldPos);
  const activeFocusId = isMoving ? intro.movingToNodeId! : intro.playerNodeId;
  for (const node of Object.values(intro.nodes)) {
    const isBurned = burnedSet.has(node.id);
    const isFrontier = frontierSet.has(node.id);
    const isCurrent = node.id === activeFocusId;
    const isReachable = isMoving
      ? node.id === intro.movingToNodeId
      : canMoveIntroNode(intro, node.id);
    const isHovered = node.id === hoveredId;

    drawIntroNode(ctx, node.pos.x, node.pos.y, {
      name: node.name,
      isExit: node.isExit,
      isBurned,
      isFrontier,
      isCurrent,
      isReachable,
      isHovered,
      isFallenCave,
      lootLabel:
        node.loot && !node.lootClaimed
          ? t('render.intro.lootBadge', {
              label: INTRO_LOOT_CATALOG[node.loot].shortLabel,
              slots: INTRO_LOOT_CATALOG[node.loot].slotCost,
              turns: INTRO_LOOT_CATALOG[node.loot].actionCost
            })
          : null,
      timeSec
    });
  }

  // Draw Shaman (clutching sacred egg) + any rescued critter using Cave Mode's critter sprite & travel hop
  drawIntroPartySprites(ctx, intro, timeSec);

  host.endWorldTransform();
}

function drawAdvancingPerimeterThreat(
  ctx: CanvasRenderingContext2D,
  intro: IntroState,
  timeSec: number,
  isFallenCave: boolean
): void {
  const progress = (intro.maxTurns - intro.enemyDistance) / Math.max(1, intro.maxTurns);
  const baseX = 55 + progress * 220;

  ctx.save();
  for (let i = 0; i < 6; i++) {
    const y = 175 + i * 88 + Math.sin(timeSec * 1.7 + i) * 5;
    const x = baseX + (i % 2) * 32;

    if (isFallenCave) {
      // Cracking rock stalactites / collapsing rubble shadow
      ctx.fillStyle = 'rgba(22, 17, 24, 0.72)';
      ctx.beginPath();
      ctx.moveTo(x - 24, y + 30);
      ctx.lineTo(x + 4, y - 34);
      ctx.lineTo(x + 28, y + 30);
      ctx.closePath();
      ctx.fill();
    } else {
      // Tall human raider silhouettes with flickering torch
      ctx.fillStyle = 'rgba(18, 10, 12, 0.82)';
      ctx.beginPath();
      ctx.arc(x, y - 18, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(x - 10, y - 9, 20, 34);
      // Spear & torch flame
      ctx.strokeStyle = 'rgba(25, 14, 14, 0.9)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x + 13, y + 22);
      ctx.lineTo(x + 18, y - 30);
      ctx.stroke();

      const flicker = 6 + Math.sin(timeSec * 9 + i * 2) * 2.2;
      ctx.beginPath();
      ctx.arc(x + 18, y - 33, flicker, 0, Math.PI * 2);
      ctx.fillStyle = '#ff9a3c';
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawIntroNode(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  opts: {
    name: string;
    isExit: boolean;
    isBurned: boolean;
    isFrontier: boolean;
    isCurrent: boolean;
    isReachable: boolean;
    isHovered: boolean;
    isFallenCave: boolean;
    lootLabel: string | null;
    timeSec: number;
  }
): void {
  ctx.save();
  const radius = opts.isExit ? 42 : 36;

  // Pulsing warning ring for imminent next-turn fire/collapse frontier
  if (opts.isFrontier && !opts.isBurned) {
    const pulse = 5 + Math.sin(opts.timeSec * 6) * 3;
    ctx.beginPath();
    ctx.arc(x, y, radius + pulse + 4, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 120, 48, 0.85)';
    ctx.lineWidth = 3;
    ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Reachable move halo
  if (opts.isReachable) {
    ctx.beginPath();
    ctx.arc(x, y, radius + (opts.isHovered ? 8 : 5), 0, Math.PI * 2);
    ctx.strokeStyle = opts.isExit ? '#7ce8c8' : '#ffd580';
    ctx.lineWidth = opts.isHovered ? 3.5 : 2.2;
    ctx.stroke();
  }

  // Node circle fill
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  if (opts.isBurned) {
    ctx.fillStyle = opts.isFallenCave ? '#3a2224' : '#4a1b14';
  } else if (opts.isExit) {
    ctx.fillStyle = '#20455a';
  } else if (opts.isCurrent) {
    ctx.fillStyle = '#4f3a28';
  } else {
    ctx.fillStyle = '#352925';
  }
  ctx.fill();

  ctx.lineWidth = opts.isCurrent ? 3.5 : 2.2;
  ctx.strokeStyle = opts.isBurned
    ? '#d9482b'
    : opts.isExit
      ? '#7ce8c8'
      : opts.isCurrent
        ? '#ffe29a'
        : '#8f7762';
  ctx.stroke();

  // Cute storybook hut roof or mountain arch icon inside node
  if (opts.isBurned) {
    // Flickering flames
    for (let k = -1; k <= 1; k++) {
      const fh = 18 + Math.sin(opts.timeSec * 8 + k * 2 + x) * 5;
      ctx.beginPath();
      ctx.moveTo(x + k * 10 - 8, y + 12);
      ctx.quadraticCurveTo(x + k * 10, y - fh, x + k * 10 + 8, y + 12);
      ctx.fillStyle = k === 0 ? '#ffb347' : '#eb5628';
      ctx.fill();
    }
  } else if (opts.isExit) {
    // Cool mountain cave arch
    ctx.fillStyle = '#7ce8c8';
    ctx.beginPath();
    ctx.arc(x, y + 8, 15, Math.PI, 0);
    ctx.fill();
  } else if (!opts.isFallenCave) {
    // Storybook thatch hut silhouette
    ctx.fillStyle = '#6c513b';
    ctx.fillRect(x - 13, y - 2, 26, 15);
    ctx.beginPath();
    ctx.moveTo(x - 18, y - 1);
    ctx.lineTo(x, y - 17);
    ctx.lineTo(x + 18, y - 1);
    ctx.closePath();
    ctx.fillStyle = '#a4784d';
    ctx.fill();
  }

  // Node title label
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = opts.isBurned ? '#cf8878' : opts.isExit ? '#aef5e0' : '#f7ead9';
  ctx.fillText(opts.name, x, y + radius + 17);

  // Loot pill badge above node
  if (opts.lootLabel && !opts.isBurned) {
    const padX = 9;
    ctx.font = '600 11.5px "Segoe UI", system-ui, sans-serif';
    const textW = ctx.measureText(opts.lootLabel).width;
    const pillW = textW + padX * 2;
    const pillH = 21;
    const px = x - pillW / 2;
    const py = y - radius - 28;

    ctx.fillStyle = 'rgba(30, 22, 18, 0.92)';
    ctx.strokeStyle = '#f2be66';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffe5a8';
    ctx.fillText(opts.lootLabel, x, py + 14.5);
  }

  if (opts.isFrontier && !opts.isBurned) {
    ctx.font = '700 10.5px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#ff9457';
    ctx.fillText(t('render.intro.ignitesNext'), x, y + radius + 32);
  }

  ctx.restore();
}

function buildIntroAvatarCritter(
  role: 'shaman' | 'worker',
  playerNodeId: string,
  movingToNodeId: string | null,
  travelProgress: number,
  carryingEggId: string | null
): Critter {
  return {
    id: role === 'shaman' ? 'intro_shaman' : 'intro_companion',
    name: '',
    caveId: 'intro',
    role,
    archetype: 'base',
    sex: 'female',
    sexCycleProgress: 0,
    fertilized: false,
    donorId: null,
    donorSnapshot: null,
    gestationProgress: 0,
    postLayCooldownTicks: 0,
    allowBreeding: true,
    parentNames: null,
    isFoundingShaman: role === 'shaman',
    apprenticeshipProgress: role === 'shaman' ? 100 : 0,
    notions: [],
    maxNotions: 3,
    notionsSparked: 0,
    size: 1.0,
    birthTick: 0,
    scaleColor: '',
    needs: { hunger: 100, energy: 100, health: 100 },
    traits: {
      imagination: 7,
      awareness: 6,
      selfReflection: 7,
      rationality: 7,
      bravery: 6
    },
    domainExperience: createEmptyDomainExperience(),
    witnessedEvents: [],
    eggExposure: createEmptyEggExposure(),
    dietExposure: {},
    preferredFoodTags: [],
    requiredFoodTags: [],
    equipment: createEmptyEquipment(),
    activeBuffs: [],
    growthProgress: 100,
    carriedRations: [],
    cargo: createEmptyInventory(),
    carryingEggId,
    haulTask: null,
    activity: 'idle',
    sleepingChamberId: null,
    sleepingSlotIndex: null,
    starvingAlerted: false,
    jobDuties: createDefaultJobDuties(),
    assignment: { mode: 'idle', targetId: null, slotIndex: null, pinned: false },
    location: {
      chamberId: playerNodeId,
      movingToChamberId: movingToNodeId,
      pathQueue: [],
      travelProgress
    }
  };
}

function drawGroundShadow(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(x, y, 10.5, 4.2, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(12, 8, 8, 0.42)';
  ctx.fill();
  ctx.restore();
}

function drawIntroPartySprites(
  ctx: CanvasRenderingContext2D,
  intro: IntroState,
  timeSec: number
): void {
  const isMoving = Boolean(intro.movingToNodeId && intro.nodes[intro.movingToNodeId]);
  const movingToId = isMoving ? intro.movingToNodeId! : null;
  const rawT = Math.max(0, Math.min(1, intro.travelProgress ?? 0));
  const shamanBase = getIntroAvatarWorldPosition(intro, rawT);
  if (!shamanBase) return;

  const companionCount = Math.min(2, intro.rescuedCritters);
  for (let idx = companionCount - 1; idx >= 0; idx--) {
    const trailLag = 0.09 * (idx + 1);
    const compT = isMoving ? Math.max(0, Math.min(1, rawT * (1 + trailLag) - trailLag)) : 0;
    const compBase = getIntroAvatarWorldPosition(intro, compT) ?? shamanBase;
    const compX = compBase.x - 15 - idx * 11;
    const compY = compBase.y + 4 + idx * 3;
    const companionSprite = buildIntroAvatarCritter(
      'worker',
      intro.playerNodeId,
      movingToId,
      compT,
      null
    );
    drawGroundShadow(ctx, compX, compY + 9.5);
    drawCritterSprite(ctx, compX, compY, companionSprite, false, timeSec - 0.08 * (idx + 1));
  }

  const shamanX = shamanBase.x + (companionCount > 0 ? 4 : 0);
  const shamanY = shamanBase.y - 4;
  const shamanSprite = buildIntroAvatarCritter(
    'shaman',
    intro.playerNodeId,
    movingToId,
    rawT,
    'intro_sacred_egg'
  );
  drawGroundShadow(ctx, shamanX, shamanY + 9.5);
  drawCritterSprite(ctx, shamanX, shamanY, shamanSprite, false, timeSec);
}
