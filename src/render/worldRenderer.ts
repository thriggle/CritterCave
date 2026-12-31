import { t } from '../data/strings';
import { distance2D, Point2D } from '../sim/graph';
import { GameState } from '../types/state';
import { CanvasHost } from './canvasHost';

export function hitTestWorldNode(
  state: GameState,
  worldPos: Point2D,
  hitPaddingWorld = 0
): string | null {
  for (const node of Object.values(state.world.nodes)) {
    if (!node.discovered) continue;
    if (distance2D(node.pos, worldPos) <= 34 + hitPaddingWorld) {
      return node.id;
    }
  }
  return null;
}

export function renderWorldScene(
  host: CanvasHost,
  state: GameState,
  timeSec: number
): void {
  const ctx = host.ctx;

  ctx.save();
  ctx.scale(host.dpr, host.dpr);
  const bg = ctx.createLinearGradient(0, 0, host.width, host.height);
  bg.addColorStop(0, '#232b24');
  bg.addColorStop(1, '#182028');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, host.width, host.height);
  ctx.restore();

  host.beginWorldTransform();

  const home = state.world.nodes['world_home_cave'];
  // Paths from home cave to discovered landmarks
  if (home) {
    for (const node of Object.values(state.world.nodes)) {
      if (node.id === home.id || !node.discovered) continue;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(home.pos.x, home.pos.y);
      ctx.lineTo(node.pos.x, node.pos.y);
      ctx.strokeStyle = 'rgba(216, 195, 150, 0.35)';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 6]);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Active expedition indicator along route
  for (const mission of Object.values(state.missions)) {
    if (mission.resolved || !home) continue;
    const target = state.world.nodes[mission.targetNodeId];
    if (!target) continue;
    const progress = Math.min(
      1,
      Math.max(0, (state.tick - mission.startTick) / Math.max(1, mission.durationTicks))
    );
    const mx = home.pos.x + (target.pos.x - home.pos.x) * progress;
    const my = home.pos.y + (target.pos.y - home.pos.y) * progress;
    ctx.beginPath();
    ctx.arc(mx, my + Math.sin(timeSec * 6) * 2, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd580';
    ctx.fill();
  }

  // World landmarks & fog-of-war clouds
  for (const node of Object.values(state.world.nodes)) {
    ctx.save();
    if (!node.discovered) {
      ctx.beginPath();
      ctx.arc(node.pos.x, node.pos.y, 36, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(42, 50, 62, 0.55)';
      ctx.fill();
      ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(180, 192, 208, 0.55)';
      ctx.fillText(t('render.world.unchartedMist'), node.pos.x, node.pos.y + 4);
      ctx.restore();
      continue;
    }

    const isSelected =
      state.selectedEntity?.type === 'worldNode' && state.selectedEntity.id === node.id;

    ctx.beginPath();
    ctx.arc(node.pos.x, node.pos.y, 28, 0, Math.PI * 2);
    ctx.fillStyle =
      node.type === 'cave'
        ? '#39556e'
        : node.type === 'forest'
          ? '#34593e'
          : node.type === 'ruins'
            ? '#59332e'
            : '#4a453b';
    ctx.fill();
    ctx.lineWidth = isSelected ? 3.5 : 2.2;
    ctx.strokeStyle = isSelected ? '#ffe29a' : '#c9b796';
    ctx.stroke();

    ctx.font = '600 12.5px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f3ead8';
    ctx.fillText(node.name, node.pos.x, node.pos.y + 44);
    ctx.restore();
  }

  host.endWorldTransform();
}
