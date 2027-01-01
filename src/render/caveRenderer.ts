import { COMPONENT_CATALOG } from '../data/components';
import {
  MAX_TUNNEL_LENGTH,
  MIN_CHAMBER_DISTANCE
} from '../data/constants';
import { TABLET_CATALOG } from '../data/progression';
import { t } from '../data/strings';
import { getVisualSpec } from '../data/visuals';
import {
  distance2D,
  getNodePos,
  MOUNTAIN_POLYGON,
  Point2D,
  validateFreeformDig
} from '../sim/graph';
import {
  hasAnyItems,
  sumFoodCount,
  sumInventoryCount,
  sumMaterialCount,
  sumTreasureCount
} from '../sim/resources';
import { getItemCategory, getItemDef, itemHasTag } from '../data/items';
import {
  Cave,
  Chamber,
  ComponentType,
  Connection,
  Critter,
  CritterEquipment,
  Egg,
  ElementalTag,
  GameState,
  ItemId,
  ProgressionState,
  SelectableEntityType
} from '../types/state';
import { CanvasHost } from './canvasHost';
import { getRecoloredSprite } from './spriteTint';

export interface DigInteractionTool {
  mode: 'none' | 'freeform_dig' | 'cross_tunnel';
  originChamberId: string | null;
  digSize: 'small' | 'large';
}

const ELEMENT_COLORS: Record<ElementalTag, string> = {
  none: '#8a95a5',
  earth: '#d49b54',
  water: '#4ec5d4',
  fire: '#ef6b3a',
  arcane: '#b57cff'
};

const ARCHETYPE_FALLBACKS: Record<
  Critter['archetype'],
  { primary: string; accent: string; glow: string; glowRadius: number }
> = {
  base: {
    primary: '#89cf88',
    accent: '#d8f5c9',
    glow: '#89cf88',
    glowRadius: 0
  },
  ember: {
    primary: '#eb6a38',
    accent: '#ffd166',
    glow: '#ff7b3b',
    glowRadius: 18
  },
  shadow: {
    primary: '#584e78',
    accent: '#c3adff',
    glow: '#7e63d4',
    glowRadius: 16
  },
  burrower: {
    primary: '#c48c4e',
    accent: '#f2ddb6',
    glow: '#d49b54',
    glowRadius: 14
  },
  dragon_hatchling: {
    primary: '#d9415d',
    accent: '#ffd95e',
    glow: '#ffae34',
    glowRadius: 24
  }
};

const COMPONENT_FALLBACKS: Record<
  ComponentType,
  { primary: string; accent: string; glow: string; glowRadius: number }
> = {
  makeshift_stash: { primary: '#9c7a54', accent: '#d9be96', glow: '#c9a372', glowRadius: 0 },
  cache: { primary: '#8c9bb0', accent: '#c8d6e8', glow: '#9eb2cc', glowRadius: 0 },
  den: { primary: '#7da865', accent: '#bfe09e', glow: '#8fc272', glowRadius: 12 },
  grub_farm: { primary: '#6b5344', accent: '#f7ebd2', glow: '#9ad483', glowRadius: 12 },
  fire_pit: { primary: '#6d737d', accent: '#ff9c3b', glow: '#ff8e36', glowRadius: 24 },
  treasure_horde: { primary: '#f2c14e', accent: '#fff0a6', glow: '#ffd24c', glowRadius: 22 },
  egg_nest: { primary: '#cf8e4e', accent: '#fff1cc', glow: '#ffb86b', glowRadius: 20 },
  shaman_workshop: { primary: '#7d5cc9', accent: '#ffd97d', glow: '#b58cff', glowRadius: 24 },
  clayworks: { primary: '#b5694c', accent: '#f0b698', glow: '#e07a52', glowRadius: 16 },
  armory: { primary: '#758296', accent: '#dce6f5', glow: '#95a7c2', glowRadius: 14 }
};

const PRE_EQUIPPED_SPRITE_PATHS = new Set<string>([
  './assets/sprites/critters/critter_sleep.png',
  './assets/sprites/critters/critter_shaman.png',
  './assets/sprites/critters/critter_scout.png',
  './assets/sprites/critters/critter_guard.png',
  './assets/sprites/critters/critter_base_dig.png',
  './assets/sprites/critters/critter_base_haul.png'
]);

function resolveCritterSpritePath(
  critter: Critter,
  fallbackPath: string | null | undefined
): string | null {
  if (critter.activity === 'sleeping_bed' || critter.activity === 'sleeping_floor') {
    return './assets/sprites/critters/critter_sleep.png';
  }
  if (critter.archetype === 'base') {
    if (critter.role === 'shaman') return './assets/sprites/critters/critter_shaman.png';
    if (critter.equipment.body === 'moss_cloak') return './assets/sprites/critters/critter_scout.png';
    if (
      critter.equipment.mainHand === 'wooden_spear' ||
      critter.equipment.offHand === 'bark_buckler'
    ) {
      return './assets/sprites/critters/critter_guard.png';
    }
    if (critter.equipment.mainHand === 'stone_pick' || critter.activity === 'digging') {
      return './assets/sprites/critters/critter_base_dig.png';
    }
    if (hasAnyItems(critter.cargo)) return './assets/sprites/critters/critter_base_haul.png';
  }
  return fallbackPath ?? null;
}

const spriteImageCache = new Map<string, HTMLImageElement>();

function getOptionalSpriteImage(spritePath: string | null | undefined): HTMLImageElement | null {
  if (!spritePath || typeof Image === 'undefined') return null;
  let img = spriteImageCache.get(spritePath);
  if (!img) {
    img = new Image();
    img.src = spritePath;
    spriteImageCache.set(spritePath, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  const trimmed = (color || '').trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
    } else if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
    }
  }
  const rgbMatch = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${a})`;
  }
  return `rgba(255, 200, 120, ${a})`;
}

export function getCritterWorldPosition(cave: Cave, critter: Critter): Point2D | null {
  if (critter.activity === 'on_mission') return null;
  const fromPos = getNodePos(cave, critter.location.chamberId);
  if (!fromPos) return null;

  if (critter.location.movingToChamberId) {
    const toPos = getNodePos(cave, critter.location.movingToChamberId);
    if (toPos) {
      const t = Math.max(0, Math.min(1, critter.location.travelProgress));
      return {
        x: fromPos.x + (toPos.x - fromPos.x) * t,
        y: fromPos.y + (toPos.y - fromPos.y) * t
      };
    }
  }

  // Gentle spread inside a chamber so multiple critters don't stack identically
  const hash = critter.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const angle = (hash % 12) * ((Math.PI * 2) / 12);
  const offsetR = 14;
  return {
    x: fromPos.x + Math.cos(angle) * offsetR,
    y: fromPos.y + Math.sin(angle) * offsetR + 8
  };
}

export function hitTestCaveScene(
  cave: Cave,
  critters: Record<string, Critter>,
  worldPos: Point2D,
  hitPaddingWorld = 0
): { type: SelectableEntityType; id: string } | null {
  // 1. Living visible critters
  for (const critter of Object.values(critters)) {
    if (critter.caveId !== cave.id || critter.needs.health <= 0) continue;
    const pos = getCritterWorldPosition(cave, critter);
    if (pos && distance2D(pos, worldPos) <= 16 + hitPaddingWorld) {
      return { type: 'critter', id: critter.id };
    }
  }

  // 2. Surface entrance node
  if (distance2D(cave.surfacePos, worldPos) <= 36 + hitPaddingWorld) {
    return { type: 'surface', id: 'SURFACE' };
  }

  // 3. Chambers
  for (const ch of Object.values(cave.chambers)) {
    const hitRadius = (ch.size === 'large' ? 56 : 42) + hitPaddingWorld;
    if (distance2D(ch.pos, worldPos) <= hitRadius) {
      return { type: 'chamber', id: ch.id };
    }
  }

  // 4. Sensed / Revealed Geological Pockets
  for (const pocket of Object.values(cave.pockets)) {
    if (pocket.visibility === 'hidden' || pocket.visibility === 'excavated') continue;
    if (distance2D(pocket.pos, worldPos) <= 32 + hitPaddingWorld) {
      return { type: 'pocket', id: pocket.id };
    }
  }

  // 5. Tunnel Connections
  for (const conn of Object.values(cave.connections)) {
    const a = getNodePos(cave, conn.fromId);
    const b = getNodePos(cave, conn.toId);
    if (!a || !b) continue;
    const segLen2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    if (segLen2 === 0) continue;
    const t = Math.max(
      0.15,
      Math.min(0.85, ((worldPos.x - a.x) * (b.x - a.x) + (worldPos.y - a.y) * (b.y - a.y)) / segLen2)
    );
    const proj = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    if (distance2D(proj, worldPos) <= 12 + hitPaddingWorld) {
      return { type: 'connection', id: conn.id };
    }
  }

  return null;
}

export function renderCaveScene(
  host: CanvasHost,
  state: GameState,
  digTool: DigInteractionTool,
  timeSec: number
): void {
  const ctx = host.ctx;
  const cave = state.caves[state.activeCaveId];
  if (!cave) return;

  // Cool storybook night/twilight forest sky backdrop
  ctx.save();
  ctx.scale(host.dpr, host.dpr);
  const skyGrad = ctx.createLinearGradient(0, 0, 0, host.height);
  skyGrad.addColorStop(0, '#132033');
  skyGrad.addColorStop(0.5, '#1c2f44');
  skyGrad.addColorStop(1, '#101622');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, host.width, host.height);
  ctx.restore();

  host.beginWorldTransform();

  // Distant forested hillside silhouette behind the cave mouth
  ctx.save();
  ctx.fillStyle = '#182b3a';
  ctx.beginPath();
  ctx.moveTo(0, 320);
  ctx.quadraticCurveTo(110, 275, 220, 295);
  ctx.lineTo(220, 780);
  ctx.lineTo(0, 780);
  ctx.closePath();
  ctx.fill();

  // Pine silhouettes near Bramblewood Fringe on the left slope
  for (let i = 0; i < 5; i++) {
    const px = 38 + i * 34;
    const py = 278 + (i % 2) * 14;
    ctx.fillStyle = '#1f3947';
    ctx.beginPath();
    ctx.moveTo(px, py - 38);
    ctx.lineTo(px - 15, py + 8);
    ctx.lineTo(px + 15, py + 8);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Side-view Mountain Cross-Section Polygon + Depth Strata
  drawMountainCrossSection(ctx);

  // Dig tool tunnel reach guide & cursor ghost preview
  if (digTool.mode !== 'none' && digTool.originChamberId) {
    drawDigToolOverlay(ctx, cave, digTool, host.hoverWorldPos);
  }

  // Geological pockets (2-hop Fog-of-Rock: sensed '?' shimmers and revealed elemental veins)
  for (const pocket of Object.values(cave.pockets)) {
    if (pocket.visibility === 'hidden' || pocket.visibility === 'excavated') continue;
    const isSelected =
      state.selectedEntity?.type === 'pocket' && state.selectedEntity.id === pocket.id;
    drawGeologicalPocket(ctx, pocket.pos.x, pocket.pos.y, {
      name: pocket.name,
      visibility: pocket.visibility,
      elementalTag: pocket.elementalTag,
      isSelected,
      timeSec
    });
  }

  // Tunnels / Connections
  for (const conn of Object.values(cave.connections)) {
    const isSelected =
      state.selectedEntity?.type === 'connection' && state.selectedEntity.id === conn.id;
    drawCaveConnection(ctx, cave, conn, isSelected);
  }

  // Surface entrance arch & venting smoke plumes
  const surfaceSelected = state.selectedEntity?.type === 'surface';
  const activeForagers = Object.values(state.missions).filter(
    (m) => !m.resolved && m.originCaveId === cave.id
  ).length;
  drawSurfaceEntrance(
    ctx,
    cave.surfacePos.x,
    cave.surfacePos.y,
    surfaceSelected,
    cave.metrics.visibility,
    activeForagers,
    timeSec
  );

  // Chambers (interior glow, slots, nested vs floor eggs, loose floor piles)
  const carriedEggIds = new Set(
    Object.values(state.critters)
      .filter((c) => c.needs.health > 0 && c.carryingEggId)
      .map((c) => c.carryingEggId!)
  );
  const caveEggs = Object.values(state.eggs).filter(
    (e) => e.caveId === cave.id && !carriedEggIds.has(e.id)
  );
  for (const chamber of Object.values(cave.chambers)) {
    const isSelected =
      state.selectedEntity?.type === 'chamber' && state.selectedEntity.id === chamber.id;
    const eggsHere = caveEggs.filter((e) => e.chamberId === chamber.id);
    drawChamberNode(ctx, chamber, eggsHere, state.progression, isSelected, timeSec);
  }

  // Living Critters moving, sleeping, working, & physically hauling cargo
  for (const critter of Object.values(state.critters)) {
    if (critter.caveId !== cave.id || critter.needs.health <= 0) continue;
    const pos = getCritterWorldPosition(cave, critter);
    if (!pos) continue;
    const isSelected =
      state.selectedEntity?.type === 'critter' && state.selectedEntity.id === critter.id;
    drawCritterSprite(ctx, pos.x, pos.y, critter, isSelected, timeSec);
  }

  // Active invading / retreating Raiders & floating combat/trap hit markers
  for (const raid of Object.values(state.raids ?? {})) {
    if (raid.caveId !== cave.id || raid.phase === 'warning') continue;
    for (const r of raid.raiders) {
      if (r.hp <= 0) continue;
      const fromPos = r.location.nodeId === 'SURFACE' ? cave.surfacePos : cave.chambers[r.location.nodeId]?.pos;
      if (!fromPos) continue;
      let rx = fromPos.x;
      let ry = fromPos.y;
      if (r.location.movingToNodeId) {
        const toPos = r.location.movingToNodeId === 'SURFACE' ? cave.surfacePos : cave.chambers[r.location.movingToNodeId]?.pos;
        if (toPos) {
          rx += (toPos.x - fromPos.x) * r.location.travelProgress;
          ry += (toPos.y - fromPos.y) * r.location.travelProgress;
        }
      }
      const offsetHash = (r.name.charCodeAt(r.name.length - 1) || 0) % 5;
      rx += (offsetHash - 2) * 11;
      ry += ((offsetHash % 2) * 2 - 1) * 12 + Math.sin(timeSec * 7 + offsetHash) * 2;

      const factionColor: Record<string, string> = {
        adventurers: '#d95d4c',
        bandits: '#6b5344',
        monsters: '#8a3e5e',
        slavers: '#4c546e',
        villagers: '#a85a2e'
      };
      ctx.save();
      ctx.beginPath();
      ctx.arc(rx, ry, 9, 0, Math.PI * 2);
      ctx.fillStyle = factionColor[r.faction] ?? '#d95d4c';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = r.nettedTicks > 0 ? '#72dec2' : r.stunTicks > 0 ? '#ffd166' : '#ffe2e2';
      ctx.stroke();

      // Tiny crossed-blade / horn silhouette indicator
      ctx.font = 'bold 10px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fff';
      ctx.fillText(
        r.faction === 'monsters' ? 'B' : r.faction === 'slavers' ? 'S' : r.faction === 'villagers' ? 'V' : r.faction === 'bandits' ? 'X' : 'A',
        rx,
        ry + 3.5
      );

      // HP bar above raider
      drawMiniProgressBar(ctx, rx - 12, ry - 15, 24, 3.5, (r.hp / Math.max(1, r.maxHp)) * 100, '#ff6b6b');
      if (r.stolenEggIds.length > 0) {
        ctx.fillStyle = '#fff1d0';
        ctx.beginPath();
        ctx.ellipse(rx + 9, ry + 2, 3.5, 4.5, 0.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    for (const marker of raid.hitMarkers ?? []) {
      const mPos = marker.nodeId === 'SURFACE' ? cave.surfacePos : cave.chambers[marker.nodeId]?.pos;
      if (!mPos) continue;
      const lifeLeft = Math.max(0, (marker.expiresTick - state.tick) / 24);
      ctx.save();
      ctx.globalAlpha = Math.min(1, lifeLeft * 1.4);
      ctx.font = 'bold 11.5px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.strokeStyle = 'rgba(15, 16, 22, 0.9)';
      ctx.lineWidth = 3;
      const fy = mPos.y - 36 - (1 - lifeLeft) * 20;
      ctx.strokeText(marker.text, mPos.x, fy);
      ctx.fillStyle = marker.color;
      ctx.fillText(marker.text, mPos.x, fy);
      ctx.restore();
    }
  }

  host.endWorldTransform();
}

function drawMountainCrossSection(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.beginPath();
  MOUNTAIN_POLYGON.forEach((pt, idx) => {
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.closePath();

  const rockGrad = ctx.createLinearGradient(580, 60, 580, 765);
  rockGrad.addColorStop(0, '#364457');    // Upper limestone peak
  rockGrad.addColorStop(0.42, '#2b3342'); // Mid slate & loam strata
  rockGrad.addColorStop(0.75, '#242533'); // Deep granite
  rockGrad.addColorStop(1, '#1d1926');    // Deep volcanic/arcane bedrock
  ctx.fillStyle = rockGrad;
  ctx.fill();

  // Clip interior strata bands inside mountain
  ctx.save();
  ctx.clip();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
  ctx.lineWidth = 2;
  for (const strataY of [230, 365, 540, 660]) {
    ctx.beginPath();
    ctx.moveTo(140, strataY);
    ctx.bezierCurveTo(450, strataY - 22, 820, strataY + 24, 1170, strataY - 8);
    ctx.stroke();
  }

  // Subtle strata depth labels along the far right rock margin
  ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(182, 198, 220, 0.25)';
  ctx.textAlign = 'right';
  ctx.fillText(t('render.cave.strataUpper'), 1125, 215);
  ctx.fillText(t('render.cave.strataMid'), 1125, 440);
  ctx.fillText(t('render.cave.strataDeep'), 1125, 695);

  ctx.restore();

  // Mountain ridge exterior rim highlight
  ctx.strokeStyle = '#536780';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();
}

function drawDigToolOverlay(
  ctx: CanvasRenderingContext2D,
  cave: Cave,
  digTool: DigInteractionTool,
  hoverPos: Point2D
): void {
  const origin = digTool.originChamberId ? cave.chambers[digTool.originChamberId] : null;
  if (!origin || !origin.excavated) return;

  ctx.save();
  // Valid tunnel span ring around origin chamber
  ctx.beginPath();
  ctx.arc(origin.pos.x, origin.pos.y, MAX_TUNNEL_LENGTH, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(124, 232, 200, 0.35)';
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 6]);
  ctx.stroke();

  if (digTool.mode === 'freeform_dig') {
    const check = validateFreeformDig(cave, hoverPos, digTool.digSize, origin.id);
    const radius = digTool.digSize === 'large' ? 52 : 36;

    ctx.beginPath();
    ctx.moveTo(origin.pos.x, origin.pos.y);
    ctx.lineTo(hoverPos.x, hoverPos.y);
    ctx.strokeStyle = check.valid ? 'rgba(124, 232, 200, 0.7)' : 'rgba(235, 94, 85, 0.6)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(hoverPos.x, hoverPos.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = check.valid ? 'rgba(124, 232, 200, 0.18)' : 'rgba(235, 94, 85, 0.18)';
    ctx.fill();
    ctx.strokeStyle = check.valid ? '#7ce8c8' : '#eb5e55';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.font = '600 11.5px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = check.valid ? '#aef5e0' : '#ffb3ae';
    ctx.fillText(
      check.valid
        ? t('render.cave.planDig', {
            size: digTool.digSize === 'large' ? t('render.cave.sizeLarge') : t('render.cave.sizeSmall')
          })
        : check.reason,
      hoverPos.x,
      hoverPos.y - radius - 10
    );
  } else if (digTool.mode === 'cross_tunnel') {
    ctx.setLineDash([]);
    for (const other of Object.values(cave.chambers)) {
      if (other.id === origin.id) continue;
      const d = distance2D(origin.pos, other.pos);
      if (d <= MAX_TUNNEL_LENGTH * 1.15 && d >= MIN_CHAMBER_DISTANCE * 0.5) {
        ctx.beginPath();
        ctx.arc(other.pos.x, other.pos.y, (other.size === 'large' ? 54 : 40) + 6, 0, Math.PI * 2);
        ctx.strokeStyle = '#7ce8c8';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function drawGeologicalPocket(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  opts: {
    name: string;
    visibility: 'sensed' | 'revealed';
    elementalTag: Exclude<ElementalTag, 'none'>;
    isSelected: boolean;
    timeSec: number;
  }
): void {
  ctx.save();
  const pulse = Math.sin(opts.timeSec * 3 + x * 0.05) * 3;
  const color = opts.visibility === 'revealed' ? ELEMENT_COLORS[opts.elementalTag] : '#8fa4bf';

  ctx.beginPath();
  ctx.arc(x, y, 25 + pulse * 0.4, 0, Math.PI * 2);
  ctx.fillStyle =
    opts.visibility === 'revealed' ? 'rgba(22, 28, 40, 0.72)' : 'rgba(28, 36, 50, 0.48)';
  ctx.fill();
  ctx.lineWidth = opts.isSelected ? 3 : 1.8;
  ctx.strokeStyle = color;
  ctx.setLineDash(opts.visibility === 'sensed' ? [5, 5] : []);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.textAlign = 'center';
  if (opts.visibility === 'sensed') {
    ctx.font = '700 17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#a8bdd9';
    ctx.fillText('?', x, y + 6);
    ctx.font = '500 10.5px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(t('render.cave.faintAnomaly'), x, y + 40);
  } else {
    // Crystal / elemental diamond glyph
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - 10);
    ctx.lineTo(x + 8, y);
    ctx.lineTo(x, y + 10);
    ctx.lineTo(x - 8, y);
    ctx.closePath();
    ctx.fill();

    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#e7eef7';
    ctx.fillText(`${opts.name} (${opts.elementalTag})`, x, y + 40);
  }
  ctx.restore();
}

function drawCaveConnection(
  ctx: CanvasRenderingContext2D,
  cave: Cave,
  conn: Connection,
  isSelected: boolean
): void {
  const a = getNodePos(cave, conn.fromId);
  const b = getNodePos(cave, conn.toId);
  if (!a || !b) return;

  const chA = conn.fromId === 'SURFACE' ? null : cave.chambers[conn.fromId];
  const chB = conn.toId === 'SURFACE' ? null : cave.chambers[conn.toId];
  const planned = (chA && !chA.excavated) || (chB && !chB.excavated);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineCap = 'round';

  if (planned) {
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(176, 152, 120, 0.35)';
    ctx.setLineDash([8, 7]);
    ctx.stroke();
  } else {
    // Outer stone tunnel casing + inner floor path
    ctx.lineWidth = isSelected ? 20 : 17;
    ctx.strokeStyle = isSelected ? '#ffd480' : '#181e29';
    ctx.stroke();

    ctx.lineWidth = 11;
    ctx.strokeStyle = '#4a433d';
    ctx.stroke();

    // Render installed tunnel enhancements (ladders, brushwood disguise, pit traps)
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    if (conn.enhancements.includes('ladder')) {
      ctx.strokeStyle = '#c89b62';
      ctx.lineWidth = 1.8;
      const steps = Math.max(3, Math.min(8, Math.floor(len / 24)));
      for (let i = 1; i <= steps; i++) {
        const t = i / (steps + 1);
        const px = a.x + dx * t;
        const py = a.y + dy * t;
        ctx.beginPath();
        ctx.moveTo(px - nx * 4.5, py - ny * 4.5);
        ctx.lineTo(px + nx * 4.5, py + ny * 4.5);
        ctx.stroke();
      }
    }

    if (conn.enhancements.includes('disguised_entrance')) {
      const gx = conn.fromId === 'SURFACE' ? a.x + dx * 0.22 : b.x - dx * 0.22;
      const gy = conn.fromId === 'SURFACE' ? a.y + dy * 0.22 : b.y - dy * 0.22;
      ctx.fillStyle = '#4e8a4f';
      for (const off of [-5, 0, 5]) {
        ctx.beginPath();
        ctx.arc(gx + nx * off, gy + ny * off, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (conn.enhancements.includes('pit_trap')) {
      ctx.fillStyle = '#1b1618';
      ctx.strokeStyle = '#e07a5f';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(mx - 6, my, 5.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (conn.enhancements.includes('weapon_trap')) {
      ctx.strokeStyle = '#e6eef8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(mx + 1, my - 6);
      ctx.lineTo(mx + 9, my + 4);
      ctx.moveTo(mx + 9, my - 6);
      ctx.lineTo(mx + 1, my + 4);
      ctx.stroke();
    }
    if (conn.enhancements.includes('rock_fall_trap')) {
      ctx.fillStyle = '#8d837a';
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(mx, my - 13);
      ctx.lineTo(mx - 6, my - 5);
      ctx.lineTo(mx + 6, my - 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    if (conn.enhancements.includes('net_trap')) {
      ctx.strokeStyle = '#72dec2';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(mx - 6, my + 6);
      ctx.lineTo(mx + 6, my + 12);
      ctx.moveTo(mx + 6, my + 6);
      ctx.lineTo(mx - 6, my + 12);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawSurfaceEntrance(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  isSelected: boolean,
  visibility: number,
  activeForagers: number,
  timeSec: number
): void {
  ctx.save();

  // Rising smoke wisps if fire pit smoke is venting (> 14 visibility)
  if (visibility > 14) {
    for (let i = 0; i < 4; i++) {
      const drift = ((timeSec * 22 + i * 18) % 68);
      ctx.beginPath();
      ctx.arc(
        x - 10 - drift * 0.35 + Math.sin(timeSec * 2 + i) * 6,
        y - 24 - drift,
        6 + drift * 0.14,
        0,
        Math.PI * 2
      );
      ctx.fillStyle = `rgba(195, 205, 218, ${Math.max(0.05, 0.32 - drift * 0.004)})`;
      ctx.fill();
    }
  }

  ctx.beginPath();
  ctx.arc(x, y, 31, 0, Math.PI * 2);
  ctx.fillStyle = '#25424c';
  ctx.fill();
  ctx.lineWidth = isSelected ? 3.5 : 2.2;
  ctx.strokeStyle = isSelected ? '#ffe29a' : '#7ac7b8';
  ctx.stroke();

  // Cave mouth arch & forest sprig
  ctx.fillStyle = '#111924';
  ctx.beginPath();
  ctx.arc(x + 3, y + 8, 13, Math.PI, 0);
  ctx.fill();

  ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#c5f5e8';
  ctx.fillText(t('render.cave.caveMouthForage'), x, y - 38);

  if (activeForagers > 0) {
    ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#ffd580';
    ctx.fillText(t('render.cave.foragingInWoods', { count: activeForagers }), x, y + 46);
  }

  ctx.restore();
}

function getWorkshopActiveProgress(
  progression: ProgressionState
): { pct: number; isTablet: boolean } | null {
  const activeIdeas = Object.values(progression.activeIdeas);
  if (activeIdeas.length > 0) {
    const lead = [...activeIdeas].sort((a, b) => b.progress - a.progress)[0];
    const req = Math.max(1, lead.requiredProgress || 100);
    return {
      pct: Math.max(0, Math.min(100, (lead.progress / req) * 100)),
      isTablet: false
    };
  }
  const activeTabletId =
    (progression as { activeTabletId?: string | null }).activeTabletId ?? null;
  const decodingTab = Object.entries(progression.tablets).find(([tid, t]) => {
    if (!t.found || t.decodedProgress >= 100) return false;
    const tDef = TABLET_CATALOG[tid];
    if (tDef && progression.facts.includes(tDef.unlocksFactId)) return false;
    return tid === activeTabletId || t.decodedProgress > 0;
  });
  if (decodingTab) {
    return {
      pct: Math.max(0, Math.min(100, decodingTab[1].decodedProgress)),
      isTablet: true
    };
  }
  return null;
}

function drawChamberNode(
  ctx: CanvasRenderingContext2D,
  chamber: Chamber,
  eggsHere: Egg[],
  progression: ProgressionState,
  isSelected: boolean,
  timeSec: number
): void {
  const { x, y } = chamber.pos;
  const chamberSpec =
    getVisualSpec(chamber.size === 'large' ? 'chamber_large' : 'chamber_small') ??
    getVisualSpec(chamber.size === 'large' ? 'large_chamber' : 'small_chamber') ??
    getVisualSpec(chamber.size);
  const chamberScale = Math.max(0.7, Math.min(1.5, chamberSpec?.scale ?? 1));
  const rx = (chamber.size === 'large' ? 62 : 40) * chamberScale;
  const ry = (chamber.size === 'large' ? 42 : 34) * chamberScale;

  ctx.save();

  // Warm radial hearth light when lit or heated
  if (chamber.excavated && (chamber.env.heat > 25 || chamber.env.light > 35)) {
    const glowColor = chamberSpec?.glowColor || '#ffa84c';
    const glow = ctx.createRadialGradient(x, y, 10, x, y, rx * 2.1);
    glow.addColorStop(0, withAlpha(glowColor, 0.28));
    glow.addColorStop(1, withAlpha(glowColor, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, rx * 2.1, 0, Math.PI * 2);
    ctx.fill();
  }

  // Shimmering material influence aura (gold / gemstones / diamond)
  const goldInf = chamber.env.materialInfluence.gold ?? 0;
  const gemInf =
    (chamber.env.materialInfluence.gemstones ?? 0) + (chamber.env.materialInfluence.diamond ?? 0);
  if (chamber.excavated && (goldInf >= 10 || gemInf >= 10)) {
    const auraColor = goldInf >= gemInf ? 'rgba(255, 214, 92, 0.2)' : 'rgba(130, 224, 245, 0.2)';
    const auraZero = goldInf >= gemInf ? 'rgba(255, 214, 92, 0)' : 'rgba(130, 224, 245, 0)';
    const matGlow = ctx.createRadialGradient(x, y, 6, x, y, rx * 1.65);
    matGlow.addColorStop(0, auraColor);
    matGlow.addColorStop(1, auraZero);
    ctx.fillStyle = matGlow;
    ctx.beginPath();
    ctx.arc(x, y, rx * 1.65, 0, Math.PI * 2);
    ctx.fill();
  }

  // Cavern dome shape
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);

  if (!chamber.excavated) {
    ctx.fillStyle = 'rgba(54, 48, 44, 0.65)';
    ctx.fill();
    ctx.lineWidth = isSelected ? 3 : 2;
    ctx.strokeStyle = isSelected ? '#ffe29a' : '#b89b78';
    ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Excavation progress bar
    drawMiniProgressBar(ctx, x - 26, y - 4, 52, 8, chamber.digProgress, '#e6b45c');
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f3dfc1';
    ctx.fillText(t('render.cave.diggingPct', { pct: Math.floor(chamber.digProgress) }), x, y + 17);
  } else {
    const topFill = chamberSpec?.primaryColor ?? '#3a3538';
    const bottomFill = chamberSpec?.accentColor ?? '#52463f';
    const interiorGrad = ctx.createLinearGradient(x, y - ry, x, y + ry);
    interiorGrad.addColorStop(0, topFill);
    interiorGrad.addColorStop(1, bottomFill);
    ctx.fillStyle = interiorGrad;
    ctx.fill();

    // Smoke haze overlay inside deep smoky chambers
    if (chamber.env.smoke > 15) {
      ctx.fillStyle = `rgba(175, 182, 195, ${Math.min(0.45, chamber.env.smoke / 180)})`;
      ctx.fill();
    }

    const elemColor = ELEMENT_COLORS[chamber.env.elementalTag];
    ctx.lineWidth = isSelected ? 3.5 : chamber.env.elementalTag !== 'none' ? 2.8 : 2.2;
    ctx.strokeStyle = isSelected
      ? '#ffe29a'
      : chamber.env.elementalTag !== 'none'
        ? elemColor
        : '#7c736d';
    ctx.stroke();

    const knowsShellHeraldry = progression.facts.includes('shell_heraldry');
    const workshopProg = getWorkshopActiveProgress(progression);

    // Render interior component slots (1 centered for small, 3 side-by-side for large)
    const slotCount = chamber.slots.length;
    const spacing = slotCount > 1 ? 36 : 0;
    const startX = x - ((slotCount - 1) * spacing) / 2;

    chamber.slots.forEach((slot, idx) => {
      const sx = startX + idx * spacing;
      const sy = y - 3;
      const slotNestedEggs = eggsHere.filter((e) => e.nestedSlotIndex === slot.index);
      if (slot.buildingComponent) {
        ctx.strokeStyle = '#e6b45c';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx - 12, sy - 10, 24, 20);
        drawMiniProgressBar(ctx, sx - 12, sy + 13, 24, 4, slot.buildProgress, '#e6b45c');
      } else if (slot.component) {
        const compSpec = getVisualSpec(slot.component);
        const compFb = COMPONENT_FALLBACKS[slot.component];
        const compAccent = compSpec?.accentColor ?? compFb.accent;

        drawSlotIcon(
          ctx,
          sx,
          sy,
          slot.component,
          slot.lit && slot.fuelBuffer > 0,
          slotNestedEggs,
          Boolean(workshopProg),
          timeSec,
          knowsShellHeraldry
        );

        if (slot.component === 'grub_farm') {
          drawMiniProgressBar(ctx, sx - 13, sy + 13, 26, 4, slot.workProgress, '#8be084');
        } else if (slot.component === 'fire_pit') {
          drawMiniProgressBar(
            ctx,
            sx - 13,
            sy + 13,
            26,
            4,
            Math.min(100, slot.fuelBuffer),
            slot.lit ? compAccent : '#6f7785'
          );
        } else if (slot.component === 'shaman_workshop') {
          const isCrafting = Boolean(slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0);
          const barColor = isCrafting
            ? '#f0be63'
            : workshopProg?.isTablet
              ? '#72dec2'
              : compAccent;
          const barPct = isCrafting
            ? slot.craftProgress ?? 0
            : workshopProg
              ? workshopProg.pct
              : 0;
          drawMiniProgressBar(ctx, sx - 14, sy + 14, 28, 4.5, barPct, barColor);
        } else if (slot.component === 'armory') {
          if (slot.craftingItemId && (slot.craftQueueCount ?? 0) > 0) {
            drawMiniProgressBar(ctx, sx - 13, sy + 13, 26, 4, slot.craftProgress ?? 0, '#f0be63');
          }
        } else if (slot.component === 'egg_nest') {
          drawNurseryEggProgressBars(ctx, sx, sy + 13, slotNestedEggs, compAccent);
        }
      } else {
        // Empty available slot socket
        ctx.beginPath();
        ctx.arc(sx, sy, 8, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(220, 208, 195, 0.25)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    });

    // Un-nested floor eggs resting directly on bare chamber stone (distinct from nestled cradle eggs)
    const looseFloorEggs = eggsHere.filter((e) => e.nestedSlotIndex === null);
    if (looseFloorEggs.length > 0) {
      const eggImg = getOptionalSpriteImage('./assets/sprites/eggs/egg_base.png');
      looseFloorEggs.slice(0, 5).forEach((egg, i) => {
        const ex = x - rx * 0.55 + i * 11.5;
        const ey = y + ry * 0.52;
        const rot = (i % 2 === 0 ? -1 : 1) * 0.22;

        if (eggImg) {
          ctx.save();
          ctx.translate(ex, ey);
          ctx.rotate(rot);
          ctx.drawImage(eggImg, -5.8, -6.6, 11.6, 13.2);
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.ellipse(ex, ey, 4.1, 5.2, rot, 0, Math.PI * 2);
          ctx.fillStyle = '#dce6f2';
          ctx.fill();
          ctx.strokeStyle = '#526880';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }

        // Mottled lineage spots when Shell Mottling & Cycle Lore is discovered
        if (knowsShellHeraldry && egg.lineageImprint) {
          ctx.fillStyle = egg.lineageImprint.scaleColor;
          ctx.beginPath();
          ctx.arc(ex - 1.1, ey - 1, 1.3, 0, Math.PI * 2);
          ctx.arc(ex + 1.2, ey + 1.1, 1.1, 0, Math.PI * 2);
          ctx.fill();
        }

        // Slow floor incubation progress ring (0.25x uneven incubation)
        const progRatio = Math.max(0, Math.min(1, (egg.progress ?? 0) / 100));
        ctx.beginPath();
        ctx.arc(ex, ey, 6.4, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(82, 104, 128, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        if (progRatio > 0) {
          ctx.beginPath();
          ctx.arc(ex, ey, 6.4, -Math.PI / 2, -Math.PI / 2 + progRatio * Math.PI * 2);
          ctx.strokeStyle = '#7ec8e3';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      });
    }

    // Loose floor pile indicator
    const looseTotal = sumInventoryCount(chamber.floorPile);
    if (looseTotal > 0) {
      ctx.fillStyle = sumFoodCount(chamber.floorPile) > 0 ? '#e8986b' : '#b7bec9';
      ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(t('render.cave.looseCount', { count: looseTotal }), x + rx - 6, y + ry * 0.58);
    }

    if (chamber.expandingToLarge) {
      drawMiniProgressBar(ctx, x - 28, y - ry - 12, 56, 6, chamber.expandProgress, '#e6b45c');
    }
  }

  // Chamber label below dome
  ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#e7dfd5';
  const subLabel =
    chamber.excavated && chamber.slots.length === 1 && chamber.slots[0].component
      ? `${chamber.name} • ${COMPONENT_CATALOG[chamber.slots[0].component].name}`
      : chamber.name;
  ctx.fillText(subLabel, x, y + ry + 16);

  ctx.restore();
}

function drawNurseryEggProgressBars(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  eggsHere: Egg[],
  barColor: string
): void {
  if (eggsHere.length === 0) {
    drawMiniProgressBar(ctx, cx - 13, topY, 26, 4, 0, barColor);
    return;
  }
  const shown = eggsHere.slice(0, 4);
  if (shown.length === 1) {
    drawMiniProgressBar(ctx, cx - 14, topY, 28, 4.5, shown[0].progress, barColor);
    return;
  }
  if (shown.length === 2) {
    drawMiniProgressBar(ctx, cx - 14, topY, 13, 4.5, shown[0].progress, barColor);
    drawMiniProgressBar(ctx, cx + 1, topY, 13, 4.5, shown[1].progress, barColor);
    return;
  }
  // 3 or 4 eggs: compact 2x2 mini bars so every egg's progress shows clearly
  shown.forEach((egg, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const bx = col === 0 ? cx - 14 : cx + 1;
    const by = topY + row * 4.5;
    drawMiniProgressBar(ctx, bx, by, 13, 3.8, egg.progress, barColor);
  });
}

function drawSlotIcon(
  ctx: CanvasRenderingContext2D,
  rawX: number,
  rawY: number,
  type: NonNullable<Chamber['component']>,
  isLit: boolean,
  eggsHere: Egg[],
  isActivePondering: boolean,
  timeSec: number,
  knowsShellHeraldry = false
): void {
  const spec = getVisualSpec(type);
  const fb = COMPONENT_FALLBACKS[type];
  const primary = spec?.primaryColor ?? fb.primary;
  const accent = spec?.accentColor ?? fb.accent;
  const glowColor = spec?.glowColor ?? fb.glow;
  const glowRadius = spec?.glowRadius ?? fb.glowRadius;
  const scale = Math.max(0.45, Math.min(2.2, spec?.scale ?? 1));
  const offsetX = ((spec?.anchorX ?? 0.5) - 0.5) * 16;
  const offsetY = ((spec?.anchorY ?? 0.5) - 0.5) * 16;
  const x = rawX - offsetX;
  const y = rawY - offsetY;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Ambient visual-spec glow (disabled on unlit fire_pit so doused hearths look cool)
  const shouldGlow = glowRadius > 0 && (type !== 'fire_pit' || isLit);
  if (shouldGlow) {
    const pulseAlpha =
      type === 'shaman_workshop'
        ? 0.24 + 0.1 * Math.sin(timeSec * 3.2)
        : type === 'fire_pit'
          ? 0.28 + 0.08 * Math.sin(timeSec * 8)
          : 0.22;
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, glowRadius);
    grad.addColorStop(0, withAlpha(glowColor, pulseAlpha));
    grad.addColorStop(1, withAlpha(glowColor, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, glowRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  const resolvedSpritePath =
    type === 'fire_pit' && !isLit && spec?.spritePath
      ? './assets/sprites/components/fire_pit_unlit.png'
      : spec?.spritePath;
  const spriteImg = getOptionalSpriteImage(resolvedSpritePath);
  if (spriteImg) {
    ctx.drawImage(spriteImg, -14, -14, 28, 28);
    ctx.restore();
    return;
  }

  switch (type) {
    case 'makeshift_stash':
    case 'cache': {
      ctx.fillStyle = primary;
      ctx.fillRect(-10, -8, 20, 15);
      ctx.fillStyle = accent;
      ctx.fillRect(-8, -5, 16, 3);
      ctx.strokeStyle = '#261e18';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-10, -8, 20, 15);
      break;
    }
    case 'den': {
      ctx.beginPath();
      ctx.ellipse(0, 2, 12, 7, 0, 0, Math.PI * 2);
      ctx.fillStyle = primary;
      ctx.fill();
      ctx.strokeStyle = '#473623';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 2, 7.5, 3.8, 0, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      break;
    }
    case 'grub_farm': {
      ctx.fillStyle = primary;
      ctx.fillRect(-12, -6, 24, 13);
      ctx.fillStyle = accent;
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        ctx.arc(i * 6, Math.sin(timeSec * 4 + i) * 1.2, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'fire_pit': {
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.ellipse(0, 5, 11, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      if (isLit) {
        const fh = 11 + Math.sin(timeSec * 10 + rawX) * 2.5;
        ctx.beginPath();
        ctx.moveTo(-7, 4);
        ctx.quadraticCurveTo(0, -fh, 7, 4);
        ctx.fillStyle = accent;
        ctx.fill();
      }
      break;
    }
    case 'treasure_horde': {
      ctx.beginPath();
      ctx.moveTo(-12, 7);
      ctx.lineTo(0, -8);
      ctx.lineTo(12, 7);
      ctx.closePath();
      ctx.fillStyle = primary;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -3, 3, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      break;
    }
    case 'shaman_workshop': {
      // Dark stone rune tablet dais + glowing rotating rune ring
      ctx.beginPath();
      ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = primary;
      ctx.fill();
      ctx.strokeStyle = '#20172e';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Outer glowing rune ring
      const spin = timeSec * (isActivePondering ? 1.5 : 0.45);
      ctx.save();
      ctx.rotate(spin);
      ctx.beginPath();
      ctx.arc(0, 0, 12.5, 0, Math.PI * 2);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3.5]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Four orbiting rune sparks
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 12.5, Math.sin(a) * 12.5, 1.8, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
      }
      ctx.restore();

      // Inner etched rune diamond
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.lineTo(4.2, 0);
      ctx.lineTo(0, 5);
      ctx.lineTo(-4.2, 0);
      ctx.closePath();
      ctx.fillStyle = accent;
      ctx.fill();
      break;
    }
    case 'egg_nest': {
      // Warm insulated cradle bowl + soft lining + nestled clutch preview
      ctx.beginPath();
      ctx.ellipse(0, 3, 13.5, 7.5, 0, 0, Math.PI * 2);
      ctx.fillStyle = primary;
      ctx.fill();
      ctx.strokeStyle = '#3d2817';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Warm fleece/moss inner cradle lining
      ctx.beginPath();
      ctx.ellipse(0, 2.2, 9.8, 4.8, 0, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      // Tiny nestled eggs inside the cradle when occupied
      const eggImg = getOptionalSpriteImage('./assets/sprites/eggs/egg_base.png');
      const count = Math.min(4, eggsHere.length);
      for (let i = 0; i < count; i++) {
        const egg = eggsHere[i];
        const ex = (i - (count - 1) / 2) * 4.6;
        if (eggImg) {
          ctx.drawImage(eggImg, ex - 3.6, -4.0, 7.2, 8.2);
        } else {
          ctx.beginPath();
          ctx.ellipse(ex, 0.4, 2.4, 3.3, 0, 0, Math.PI * 2);
          ctx.fillStyle = '#fff9e6';
          ctx.fill();
          ctx.strokeStyle = '#755836';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }

        if (knowsShellHeraldry && egg?.lineageImprint) {
          ctx.fillStyle = egg.lineageImprint.scaleColor;
          ctx.beginPath();
          ctx.arc(ex, 0.2, 1.15, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }
    case 'armory': {
      // Weapon rack frame + round buckler shield & crossed spears
      ctx.strokeStyle = '#2d241e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-11, 8);
      ctx.lineTo(11, 8);
      ctx.stroke();

      // Crossed spears
      ctx.strokeStyle = '#a87446';
      ctx.lineWidth = 1.8;
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(dir * -8, 8);
        ctx.lineTo(dir * 8, -9);
        ctx.stroke();

        ctx.fillStyle = '#dce6f5';
        ctx.beginPath();
        ctx.arc(dir * 8.5, -9.5, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Center buckler shield
      ctx.beginPath();
      ctx.arc(0, 1, 6.2, 0, Math.PI * 2);
      ctx.fillStyle = primary;
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      break;
    }
    default: {
      ctx.beginPath();
      ctx.arc(0, 0, 9, 0, Math.PI * 2);
      ctx.fillStyle = primary;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 4, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
    }
  }
  ctx.restore();
}

export function drawCritterSprite(
  ctx: CanvasRenderingContext2D,
  rawX: number,
  rawY: number,
  critter: Critter,
  isSelected: boolean,
  timeSec: number
): void {
  const spec = getVisualSpec(critter.archetype);
  const fb = ARCHETYPE_FALLBACKS[critter.archetype] ?? ARCHETYPE_FALLBACKS.base;
  const primaryColor = critter.scaleColor || spec?.primaryColor || fb.primary;
  const accentColor = spec?.accentColor ?? fb.accent;
  const glowColor = spec?.glowColor ?? fb.glow;
  const glowRadius = spec?.glowRadius ?? fb.glowRadius;
  const sizeScale = Math.max(0.5, Math.min(1.5, critter.size || 1));
  const scale = Math.max(0.45, Math.min(2.4, (spec?.scale ?? 1) * sizeScale));
  const offsetX = ((spec?.anchorX ?? 0.5) - 0.5) * 16;
  const offsetY = ((spec?.anchorY ?? 0.5) - 0.5) * 16;

  const isMoving = critter.location.movingToChamberId !== null;
  const isSleeping =
    critter.activity === 'sleeping_bed' || critter.activity === 'sleeping_floor';
  const bob = isMoving ? Math.abs(Math.sin(timeSec * 11)) * -3.5 : isSleeping ? 2 : 0;

  const x = rawX - offsetX;
  const y = rawY - offsetY + bob;
  const baseR = 9.5;
  const r = baseR * scale;

  ctx.save();

  // Archetype glow from VisualSpec
  if (glowRadius > 0) {
    const gr = glowRadius * scale;
    const g = ctx.createRadialGradient(x, y, 2, x, y, gr);
    g.addColorStop(0, withAlpha(glowColor, 0.34));
    g.addColorStop(1, withAlpha(glowColor, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, gr, 0, Math.PI * 2);
    ctx.fill();
  }

  if (isSelected) {
    ctx.beginPath();
    ctx.arc(x, y, r + 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffe29a';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  const spritePath = resolveCritterSpritePath(critter, spec?.spritePath);
  const spriteImg = getOptionalSpriteImage(spritePath);
  const isPreEquippedSprite = Boolean(
    spriteImg && spritePath && PRE_EQUIPPED_SPRITE_PATHS.has(spritePath)
  );
  if (spriteImg) {
    if (!isPreEquippedSprite) {
      drawBodyEquipmentBack(ctx, x, y, r, scale, critter.equipment.body);
    }
    const drawable =
      spritePath && critter.scaleColor
        ? getRecoloredSprite(spriteImg, spritePath, critter.scaleColor)
        : spriteImg;
    ctx.drawImage(drawable, x - r * 1.4, y - r * 1.4, r * 2.8, r * 2.8);
  } else {
    // Draped body cloak / mantle behind critter silhouette
    drawBodyEquipmentBack(ctx, x, y, r, scale, critter.equipment.body);

    // Archetype silhouette ears/wings/horns behind body in accentColor
    drawArchetypeBackAccents(ctx, x, y, r, critter.archetype, accentColor);

    // Main critter body colored by archetype primaryColor
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = primaryColor;
    ctx.fill();
    ctx.lineWidth = critter.role === 'shaman' ? 2.2 : 1.8;
    ctx.strokeStyle = critter.role === 'shaman' ? '#ffe08c' : '#1d1b18';
    ctx.stroke();

    // Belly / chest accent patch in accentColor
    ctx.beginPath();
    ctx.arc(x, y + r * 0.25, r * 0.48, 0, Math.PI);
    ctx.fillStyle = accentColor;
    ctx.fill();
  }

  // Juvenile maturation arc for hatchlings
  if (critter.role === 'hatchling' && critter.growthProgress > 0) {
    ctx.beginPath();
    ctx.arc(
      x,
      y,
      r + 2.4,
      -Math.PI / 2,
      -Math.PI / 2 + (Math.min(100, critter.growthProgress) / 100) * Math.PI * 2
    );
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Shaman hood crest (when not wearing an explicit head helm/cap or using a pre-baked sprite)
  if (!isPreEquippedSprite && critter.role === 'shaman' && !critter.equipment.head) {
    ctx.beginPath();
    ctx.moveTo(x - 5.2 * scale, y - r * 0.72);
    ctx.lineTo(x, y - r - 6.5 * scale);
    ctx.lineTo(x + 5.2 * scale, y - r * 0.72);
    ctx.closePath();
    ctx.fillStyle = '#c95d3f';
    ctx.fill();
    ctx.strokeStyle = '#ffe08c';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  // Subtle gravid belly egg-glow indicator for fertilized females
  if (critter.sex === 'female' && critter.fertilized) {
    const gy = y + r * 0.34;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, gy, Math.max(2.4, r * 0.32), Math.max(3, r * 0.4), 0, 0, Math.PI * 2);
    ctx.fillStyle = '#fff2cc';
    ctx.fill();
    ctx.strokeStyle = '#f0b84d';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.restore();
  }

  // Equipped hats/helms/headdresses, shields, staffs, tools, sacks, and 1H/2H weapons
  if (!isPreEquippedSprite) {
    drawEquippedGearOverlays(ctx, x, y, r, scale, critter.equipment);
  }

  // Physically carried floor Egg en route to an Egg Nest
  if (critter.carryingEggId) {
    const ex = x + r * 0.9;
    const ey = y - r * 0.2;
    ctx.beginPath();
    ctx.ellipse(ex, ey, 4.2 * Math.max(0.8, scale), 5.4 * Math.max(0.8, scale), 0.15, 0, Math.PI * 2);
    ctx.fillStyle = '#fff6de';
    ctx.fill();
    ctx.strokeStyle = '#705536';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  // Physically carried mixed-item cargo bundle badge (skip when hauling sprite already shows basket)
  if (
    hasAnyItems(critter.cargo) &&
    !(spriteImg && spritePath === './assets/sprites/critters/critter_base_haul.png')
  ) {
    const primaryItem = Object.keys(critter.cargo).find((id) => critter.cargo[id] > 0) ?? 'stone';
    const primaryCat = getItemCategory(primaryItem);
    const cargoSpec =
      getVisualSpec(`cargo_${primaryItem}`) ??
      getVisualSpec(primaryItem) ??
      getVisualSpec(`cargo_${primaryCat}`) ??
      getVisualSpec(primaryCat);
    const fallbackCargoColor =
      primaryCat === 'food'
        ? '#ff9e7d'
        : primaryCat === 'treasure'
          ? '#ffd24c'
          : primaryItem === 'wood'
            ? '#a87446'
            : '#aeb8c7';

    const cx = x + r * 0.95;
    const cy = y - r * 0.3;
    ctx.beginPath();
    ctx.arc(cx, cy, 4.8 * Math.max(0.8, cargoSpec?.scale ?? 1), 0, Math.PI * 2);
    ctx.fillStyle = cargoSpec?.primaryColor ?? fallbackCargoColor;
    ctx.fill();
    ctx.strokeStyle = cargoSpec?.accentColor ?? '#1c1815';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  // Sleeping 'zZz' or Starvation '!' indicator
  ctx.textAlign = 'center';
  if (critter.needs.hunger <= 0) {
    ctx.font = '800 13px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#ff5c5c';
    ctx.fillText('!', x, y - r - 6);
  } else if (isSleeping) {
    ctx.font = '700 10.5px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#b9d6ff';
    ctx.fillText(t('render.cave.sleepZzz'), x + 6, y - r - 4);
  }

  if (critter.name) {
    ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#f2ebe1';
    ctx.fillText(formatCanvasCritterLabel(critter.name), x, y + r + 11);
  }

  ctx.restore();
}

export const CANVAS_CRITTER_LABEL_MAX_CHARS = 18;

export function formatCanvasCritterLabel(
  name: string,
  maxChars = CANVAS_CRITTER_LABEL_MAX_CHARS
): string {
  const chars = Array.from(name);
  if (chars.length <= maxChars) return name;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

function drawBodyEquipmentBack(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  scale: number,
  bodyItemId: ItemId | null
): void {
  if (!bodyItemId) return;
  const spec = getVisualSpec(bodyItemId);
  const isCamo = bodyItemId === 'moss_cloak' || itemHasTag(bodyItemId, 'camouflage');
  const cloakFill = spec?.primaryColor ?? (isCamo ? '#3d6e42' : '#5b6475');
  const cloakTrim = spec?.accentColor ?? (isCamo ? '#9cd984' : '#cfd8e6');

  ctx.save();
  // Draped mantle / cloak behind shoulders
  ctx.beginPath();
  ctx.moveTo(x - r * 0.85, y - r * 0.35);
  ctx.quadraticCurveTo(x - r * 1.35, y + r * 0.65, x - r * 0.75, y + r * 1.12);
  ctx.quadraticCurveTo(x, y + r * 1.28, x + r * 0.75, y + r * 1.12);
  ctx.quadraticCurveTo(x + r * 1.35, y + r * 0.65, x + r * 0.85, y - r * 0.35);
  ctx.closePath();
  ctx.fillStyle = cloakFill;
  ctx.fill();
  ctx.strokeStyle = '#1b241c';
  ctx.lineWidth = 1.2 * Math.max(0.75, scale);
  ctx.stroke();

  // Dappled leaf/brooch trim along lower hem
  ctx.strokeStyle = cloakTrim;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(x, y + r * 0.15, r * 0.98, 0.35, Math.PI - 0.35);
  ctx.stroke();
  ctx.restore();
}

export function drawEquippedGearOverlays(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  scale: number,
  equipment: CritterEquipment
): number {
  let drawnCount = 0;

  // 1. Body clasp / collar badge in front when wearing a cloak or armor
  if (equipment.body) {
    const isCamo = equipment.body === 'moss_cloak' || itemHasTag(equipment.body, 'camouflage');
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y - r * 0.12, Math.max(1.8, 2.2 * scale), 0, Math.PI * 2);
    ctx.fillStyle = isCamo ? '#a8e68f' : '#ffd580';
    ctx.fill();
    ctx.strokeStyle = '#1d1b18';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.restore();
    drawnCount += 1;
  }

  // 2. Head gear (Totem Headdress, Padded Bark Cap, Horned Bone Helm, or custom hat/helm)
  if (equipment.head) {
    const headId = equipment.head;
    const spec = getVisualSpec(headId);
    const isHeaddress = headId === 'totem_headdress' || itemHasTag(headId, 'headdress');
    const isBone = headId === 'bone_helm' || itemHasTag(headId, 'bones');
    ctx.save();
    if (isHeaddress) {
      // Ceremonial bone headband topped with three fanned totem leaf-plumes
      for (const [ang, hMul, col] of [
        [-0.42, 1.38, '#7ad678'],
        [0, 1.62, '#ffd56b'],
        [0.42, 1.38, '#7ad678']
      ] as const) {
        const tx = x + Math.sin(ang) * r * hMul;
        const ty = y - Math.cos(ang) * r * hMul;
        ctx.beginPath();
        ctx.moveTo(x + Math.sin(ang) * r * 0.55, y - r * 0.65);
        ctx.quadraticCurveTo(tx - 2.5 * scale, (y - r * 0.7 + ty) / 2, tx, ty);
        ctx.quadraticCurveTo(tx + 2.5 * scale, (y - r * 0.7 + ty) / 2, x + Math.sin(ang) * r * 0.55, y - r * 0.65);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.strokeStyle = '#20261b';
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(x, y - r * 0.45, r * 0.85, Math.PI * 1.05, -0.05 * Math.PI);
      ctx.strokeStyle = spec?.primaryColor ?? '#ede4d3';
      ctx.lineWidth = Math.max(2.2, 2.5 * scale);
      ctx.stroke();
    } else if (isBone) {
      // Pale bone skullcap + lateral horn ridges
      ctx.beginPath();
      ctx.arc(x, y - r * 0.38, r * 0.88, Math.PI * 1.05, -0.05 * Math.PI);
      ctx.closePath();
      ctx.fillStyle = spec?.primaryColor ?? '#e6dfd1';
      ctx.fill();
      ctx.strokeStyle = '#3a332b';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(x + dir * r * 0.65, y - r * 0.72);
        ctx.lineTo(x + dir * r * 1.22, y - r * 1.28);
        ctx.lineTo(x + dir * r * 0.92, y - r * 0.45);
        ctx.closePath();
        ctx.fillStyle = spec?.accentColor ?? '#fff8eb';
        ctx.fill();
        ctx.stroke();
      }
    } else {
      // Snug curved bark cap with moss brim
      ctx.beginPath();
      ctx.arc(x, y - r * 0.42, r * 0.84, Math.PI, 0);
      ctx.closePath();
      ctx.fillStyle = spec?.primaryColor ?? '#7d5638';
      ctx.fill();
      ctx.strokeStyle = '#2a1d14';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x - r * 0.92, y - r * 0.42);
      ctx.lineTo(x + r * 0.92, y - r * 0.42);
      ctx.strokeStyle = spec?.accentColor ?? '#b4dc96';
      ctx.lineWidth = 2 * Math.max(0.75, scale);
      ctx.stroke();
    }
    ctx.restore();
    drawnCount += 1;
  }

  // 3. Off-hand gear (left flank: shields, sacks, or dual-wielded 1H tool/weapon)
  if (equipment.offHand) {
    drawHandEquipmentItem(ctx, x, y, r, scale, equipment.offHand, 'offHand');
    drawnCount += 1;
  }

  // 4. Main-hand gear (right flank: 1H/2H weapons, picks, farming sticks, or sacks)
  if (equipment.mainHand) {
    drawHandEquipmentItem(ctx, x, y, r, scale, equipment.mainHand, 'mainHand');
    drawnCount += 1;
  }

  return drawnCount;
}

function drawHandEquipmentItem(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  scale: number,
  itemId: ItemId,
  hand: 'mainHand' | 'offHand'
): void {
  const def = getItemDef(itemId);
  const spec = getVisualSpec(itemId);
  const side = hand === 'mainHand' ? 1 : -1;
  const hx = x + side * r * 0.92;
  const hy = y + r * 0.1;

  ctx.save();

  if (itemId === 'bark_buckler' || itemHasTag(itemId, 'shield')) {
    // Round ironbark buckler with center boss
    const sr = Math.max(4, r * 0.56);
    ctx.beginPath();
    ctx.arc(hx, hy, sr, 0, Math.PI * 2);
    ctx.fillStyle = spec?.primaryColor ?? '#7a5436';
    ctx.fill();
    ctx.strokeStyle = spec?.accentColor ?? '#d9be96';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(hx, hy, sr * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = spec?.accentColor ?? '#e6cfa8';
    ctx.fill();
    ctx.restore();
    return;
  }

  if (itemId === 'woven_sack' || itemHasTag(itemId, 'container')) {
    // Braided vine hauling pack slung at hip
    const sw = Math.max(4, r * 0.48);
    const sh = Math.max(4.5, r * 0.56);
    ctx.beginPath();
    ctx.ellipse(hx, hy + r * 0.12, sw, sh, side * -0.2, 0, Math.PI * 2);
    ctx.fillStyle = spec?.primaryColor ?? '#b08f56';
    ctx.fill();
    ctx.strokeStyle = '#3b2e1a';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Vine cinch cord
    ctx.beginPath();
    ctx.moveTo(hx - sw * 0.7, hy - sh * 0.25);
    ctx.lineTo(hx + sw * 0.7, hy - sh * 0.25);
    ctx.strokeStyle = spec?.accentColor ?? '#8cc777';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (
    itemId === 'heavy_pike' ||
    (def?.handsRequired ?? 1) === 2 ||
    itemHasTag(itemId, 'two_handed')
  ) {
    // Long two-handed warren pike extending well above the critter
    const xBot = hx - side * r * 0.22;
    const yBot = y + r * 1.05;
    const xTop = hx + side * r * 0.45;
    const yTop = y - r * 1.85;

    ctx.beginPath();
    ctx.moveTo(xBot, yBot);
    ctx.lineTo(xTop, yTop);
    ctx.strokeStyle = '#9c6b3e';
    ctx.lineWidth = Math.max(2, 2.4 * scale);
    ctx.stroke();

    // Broad knapped stone pike blade
    const dx = xTop - xBot;
    const dy = yTop - yBot;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;

    ctx.beginPath();
    ctx.moveTo(xTop + ux * 6.5 * scale, yTop + uy * 6.5 * scale);
    ctx.lineTo(xTop + px * 3.2 * scale, yTop + py * 3.2 * scale);
    ctx.lineTo(xTop - px * 3.2 * scale, yTop - py * 3.2 * scale);
    ctx.closePath();
    ctx.fillStyle = spec?.accentColor ?? '#d9e3f0';
    ctx.fill();
    ctx.strokeStyle = '#262d38';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (itemId === 'bone_staff' || itemHasTag(itemId, 'staff')) {
    // Tall shamanic bone-totem staff
    const xBot = hx - side * r * 0.08;
    const yBot = y + r * 0.95;
    const xTop = hx + side * r * 0.25;
    const yTop = y - r * 1.45;

    ctx.beginPath();
    ctx.moveTo(xBot, yBot);
    ctx.lineTo(xTop, yTop);
    ctx.strokeStyle = '#8f5f38';
    ctx.lineWidth = Math.max(1.8, 2.1 * scale);
    ctx.stroke();

    // Totem bone skull/orb finial + glowing rune bead
    ctx.beginPath();
    ctx.arc(xTop, yTop - 1.5 * scale, Math.max(2.8, 3.3 * scale), 0, Math.PI * 2);
    ctx.fillStyle = spec?.primaryColor ?? '#f2eadb';
    ctx.fill();
    ctx.strokeStyle = '#332b24';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(xTop, yTop - 1.5 * scale, Math.max(1.1, 1.4 * scale), 0, Math.PI * 2);
    ctx.fillStyle = '#72dec2';
    ctx.fill();
    ctx.restore();
    return;
  }

  if (itemId === 'wooden_spear' || itemHasTag(itemId, 'weapon')) {
    // Balanced 1H spear with stone tip
    const xBot = hx - side * r * 0.1;
    const yBot = y + r * 0.85;
    const xTop = hx + side * r * 0.28;
    const yTop = y - r * 1.25;

    ctx.beginPath();
    ctx.moveTo(xBot, yBot);
    ctx.lineTo(xTop, yTop);
    ctx.strokeStyle = '#a87446';
    ctx.lineWidth = Math.max(1.6, 1.9 * scale);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(xTop + side * 0.8, yTop - 4.8 * scale);
    ctx.lineTo(xTop - 2.4 * scale, yTop + 0.8 * scale);
    ctx.lineTo(xTop + 2.6 * scale, yTop + 1.2 * scale);
    ctx.closePath();
    ctx.fillStyle = spec?.accentColor ?? '#cfd9e6';
    ctx.fill();
    ctx.strokeStyle = '#252b33';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (itemId === 'stone_pick' || itemHasTag(itemId, 'pick')) {
    // Wooden haft + curved flint pickaxe head
    const xTop = hx + side * r * 0.2;
    const yTop = y - r * 0.82;
    ctx.beginPath();
    ctx.moveTo(hx, y + r * 0.65);
    ctx.lineTo(xTop, yTop);
    ctx.strokeStyle = '#9c6b3e';
    ctx.lineWidth = Math.max(1.6, 1.8 * scale);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(xTop - 4.5 * scale, yTop + 1.4 * scale);
    ctx.quadraticCurveTo(xTop, yTop - 2.8 * scale, xTop + 4.8 * scale, yTop + 1.8 * scale);
    ctx.strokeStyle = spec?.accentColor ?? '#b4c2d4';
    ctx.lineWidth = Math.max(2, 2.3 * scale);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Default 1H tool (Grub-Prod Stick & custom tools)
  const xTop = hx + side * r * 0.22;
  const yTop = y - r * 0.88;
  ctx.beginPath();
  ctx.moveTo(hx - side * 1, y + r * 0.65);
  ctx.lineTo(xTop, yTop);
  ctx.lineTo(xTop + side * 2.8 * scale, yTop - 2 * scale);
  ctx.strokeStyle = spec?.primaryColor ?? '#c48f5a';
  ctx.lineWidth = Math.max(1.6, 1.9 * scale);
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawArchetypeBackAccents(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  archetype: Critter['archetype'],
  accentColor: string
): void {
  ctx.save();
  ctx.fillStyle = accentColor;
  ctx.strokeStyle = '#1d1b18';
  ctx.lineWidth = 1.1;

  switch (archetype) {
    case 'ember': {
      // Twin flame-horn crests
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(x + dir * r * 0.35, y - r * 0.75);
        ctx.lineTo(x + dir * r * 0.85, y - r * 1.45);
        ctx.lineTo(x + dir * r * 0.8, y - r * 0.4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      break;
    }
    case 'shadow': {
      // Sleek nocturnal bat-ear wisps
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(x + dir * r * 0.5, y - r * 0.55);
        ctx.lineTo(x + dir * r * 1.35, y - r * 1.15);
        ctx.lineTo(x + dir * r * 0.95, y - r * 0.1);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      break;
    }
    case 'burrower': {
      // Sturdy digging claws & armored brow plates
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(x + dir * r * 0.92, y + r * 0.35, r * 0.35, r * 0.24, dir * 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      break;
    }
    case 'dragon_hatchling': {
      // Miniature draconic wings + crown horns
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(x + dir * r * 0.7, y - r * 0.1);
        ctx.lineTo(x + dir * r * 1.65, y - r * 0.75);
        ctx.lineTo(x + dir * r * 1.35, y + r * 0.35);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x + dir * r * 0.3, y - r * 0.8);
        ctx.lineTo(x + dir * r * 0.65, y - r * 1.55);
        ctx.lineTo(x + dir * r * 0.65, y - r * 0.6);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'base':
    default: {
      // Classic kobold ear tufts
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(x + dir * r * 0.55, y - r * 0.55);
        ctx.lineTo(x + dir * r * 1.05, y - r * 0.95);
        ctx.lineTo(x + dir * r * 0.88, y - r * 0.15);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
  }
  ctx.restore();
}

function drawMiniProgressBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  pct: number,
  color: string
): void {
  const clamped = Math.max(0, Math.min(100, pct)) / 100;
  ctx.fillStyle = 'rgba(15, 18, 25, 0.85)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x + 1, y + 1, Math.max(0, (w - 2) * clamped), h - 2);
}

export function formatBundleBrief(cave: Cave): string {
  return t('render.cave.bundleBrief', {
    food: sumFoodCount(cave.stockpiles),
    mat: sumMaterialCount(cave.stockpiles),
    trs: sumTreasureCount(cave.stockpiles)
  });
}
