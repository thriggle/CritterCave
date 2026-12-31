import {
  MAX_TUNNEL_LENGTH,
  MIN_CHAMBER_DISTANCE,
  POCKET_REVEAL_RADIUS,
  POCKET_SENSE_RADIUS
} from '../data/constants';
import { Cave } from '../types/state';

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Side-view mountain cross-section polygon in 1200 x 800 world space.
 * - Upper-middle left slope holds the 'SURFACE' mouth around (210, 250).
 * - Rises to a tall peak around (650, 55) so players can dig upward into the upper crag,
 *   inward to the right, and deep downward into volcanic/arcane strata (y up to 765).
 */
export const MOUNTAIN_POLYGON: Point2D[] = [
  { x: 145, y: 765 },
  { x: 155, y: 410 },
  { x: 205, y: 245 }, // Cave entrance hillside
  { x: 350, y: 155 },
  { x: 520, y: 80 },
  { x: 660, y: 52 },  // Mountain peak
  { x: 845, y: 95 },
  { x: 1035, y: 185 },
  { x: 1155, y: 295 },
  { x: 1165, y: 765 }
];

export function distance2D(a: Point2D, b: Point2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function distToSegment(p: Point2D, v: Point2D, w: Point2D): number {
  const l2 = (w.x - v.x) ** 2 + (w.y - v.y) ** 2;
  if (l2 === 0) return distance2D(p, v);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return distance2D(p, {
    x: v.x + t * (w.x - v.x),
    y: v.y + t * (w.y - v.y)
  });
}

export function isInsideMountain(pos: Point2D, margin = 46): boolean {
  let inside = false;
  const poly = MOUNTAIN_POLYGON;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;

    const intersect =
      yi > pos.y !== yj > pos.y && pos.x < ((xj - xi) * (pos.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }

  if (!inside) return false;
  if (margin <= 0) return true;

  for (let i = 0; i < poly.length; i++) {
    const next = poly[(i + 1) % poly.length];
    if (distToSegment(pos, poly[i], next) < margin) {
      return false;
    }
  }
  return true;
}

export function getNodePos(cave: Cave, nodeId: string): Point2D | null {
  if (nodeId === 'SURFACE') return cave.surfacePos;
  return cave.chambers[nodeId]?.pos ?? null;
}

export function areNodesConnected(cave: Cave, aId: string, bId: string): boolean {
  return Object.values(cave.connections).some(
    (conn) =>
      (conn.fromId === aId && conn.toId === bId) || (conn.fromId === bId && conn.toId === aId)
  );
}

export function getNeighborIds(cave: Cave, nodeId: string): string[] {
  const neighbors: string[] = [];
  for (const conn of Object.values(cave.connections)) {
    if (conn.fromId === nodeId) neighbors.push(conn.toId);
    else if (conn.toId === nodeId) neighbors.push(conn.fromId);
  }
  return neighbors;
}

/**
 * Shortest-path BFS across the cave graph.
 * Unexcavated chambers cannot be traversed *through*, though they may be the final destination
 * so assigned diggers can walk along a planned tunnel to excavate them.
 */
export function findShortestPath(
  cave: Cave,
  startNodeId: string,
  goalNodeId: string
): string[] | null {
  if (startNodeId === goalNodeId) return [];

  const visited = new Set<string>([startNodeId]);
  const queue: Array<{ id: string; path: string[] }> = [{ id: startNodeId, path: [] }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const neighborId of getNeighborIds(cave, current.id)) {
      if (visited.has(neighborId)) continue;
      const nextPath = [...current.path, neighborId];
      if (neighborId === goalNodeId) {
        return nextPath;
      }

      const neighborChamber = cave.chambers[neighborId];
      const canPassThrough =
        neighborId === 'SURFACE' || (neighborChamber !== undefined && neighborChamber.excavated);
      if (canPassThrough) {
        visited.add(neighborId);
        queue.push({ id: neighborId, path: nextPath });
      }
    }
  }

  return null;
}

export function getHopDistances(cave: Cave, originNodeId: string): Record<string, number> {
  const dists: Record<string, number> = { [originNodeId]: 0 };
  const queue: string[] = [originNodeId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const d = dists[current];
    for (const next of getNeighborIds(cave, current)) {
      if (dists[next] !== undefined) continue;
      const ch = cave.chambers[next];
      if (next !== 'SURFACE' && (!ch || !ch.excavated)) continue;
      dists[next] = d + 1;
      queue.push(next);
    }
  }
  return dists;
}

/**
 * Returns the set of chamber IDs reachable from 'SURFACE' following cave rules:
 * excavated chambers can be traversed through, while unexcavated chambers can be
 * reached as terminal endpoints adjacent to 'SURFACE' or a reachable excavated chamber.
 */
export function getReachableChambers(
  cave: Cave,
  excludeConnectionId?: string,
  excludeChamberId?: string
): Set<string> {
  const reachableExcavated = new Set<string>();
  const reachableAll = new Set<string>();
  const queue: string[] = ['SURFACE'];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const conn of Object.values(cave.connections)) {
      if (conn.id === excludeConnectionId) continue;
      let next: string | null = null;
      if (conn.fromId === current) next = conn.toId;
      else if (conn.toId === current) next = conn.fromId;
      if (!next || next === 'SURFACE' || next === excludeChamberId) continue;

      const ch = cave.chambers[next];
      if (!ch) continue;
      reachableAll.add(next);

      if (ch.excavated && !reachableExcavated.has(next)) {
        reachableExcavated.add(next);
        queue.push(next);
      }
    }
  }

  return reachableAll;
}

export function updatePocketVisibility(cave: Cave): void {
  const excavatedChambers = Object.values(cave.chambers).filter((c) => c.excavated);
  for (const pocket of Object.values(cave.pockets)) {
    if (pocket.visibility === 'excavated') continue;
    let minDist = Infinity;
    for (const ch of excavatedChambers) {
      const d = distance2D(ch.pos, pocket.pos);
      if (d < minDist) minDist = d;
    }

    if (minDist <= POCKET_REVEAL_RADIUS) {
      pocket.visibility = 'revealed';
    } else if (minDist <= POCKET_SENSE_RADIUS && pocket.visibility === 'hidden') {
      pocket.visibility = 'sensed';
    }
  }
}

export function validateFreeformDig(
  cave: Cave,
  pos: Point2D,
  size: 'small' | 'large',
  fromChamberId: string
): { valid: true } | { valid: false; reason: string } {
  const origin = cave.chambers[fromChamberId];
  if (!origin || !origin.excavated) {
    return { valid: false, reason: 'Must branch from an excavated chamber.' };
  }

  const margin = size === 'large' ? 62 : 46;
  if (!isInsideMountain(pos, margin)) {
    return { valid: false, reason: 'Outside solid mountain rock bounds.' };
  }

  const tunnelDist = distance2D(origin.pos, pos);
  if (tunnelDist > MAX_TUNNEL_LENGTH) {
    return { valid: false, reason: 'Too far for a single tunnel span.' };
  }
  if (tunnelDist < MIN_CHAMBER_DISTANCE) {
    return { valid: false, reason: 'Too close to existing chamber.' };
  }

  const minClearance = size === 'large' ? MIN_CHAMBER_DISTANCE + 24 : MIN_CHAMBER_DISTANCE;

  if (distance2D(cave.surfacePos, pos) < minClearance) {
    return { valid: false, reason: 'Too close to the cave mouth.' };
  }

  for (const existing of Object.values(cave.chambers)) {
    const needed =
      existing.size === 'large' || existing.expandingToLarge ? minClearance + 20 : minClearance;
    if (distance2D(existing.pos, pos) < needed) {
      return { valid: false, reason: `Too close to ${existing.name}.` };
    }
  }

  for (const pocket of Object.values(cave.pockets)) {
    if (pocket.visibility === 'excavated' || pocket.visibility === 'hidden') continue;
    if (distance2D(pocket.pos, pos) < 48) {
      return {
        valid: false,
        reason: 'Overlaps a geological rock anomaly—click the pocket directly to excavate it.'
      };
    }
  }

  return { valid: true };
}

export function canExpandChamberToLarge(
  cave: Cave,
  chamberId: string
): { valid: true } | { valid: false; reason: string } {
  const ch = cave.chambers[chamberId];
  if (!ch || !ch.excavated) {
    return { valid: false, reason: 'Chamber must be excavated first.' };
  }
  if (ch.size === 'large' || ch.expandingToLarge) {
    return { valid: false, reason: 'Already a Large chamber.' };
  }
  if (!isInsideMountain(ch.pos, 62)) {
    return { valid: false, reason: 'Rock wall here is too thin for a 3-slot cavern.' };
  }

  for (const other of Object.values(cave.chambers)) {
    if (other.id === chamberId) continue;
    if (distance2D(other.pos, ch.pos) < MIN_CHAMBER_DISTANCE + 16) {
      return { valid: false, reason: `Not enough rock clearance next to ${other.name}.` };
    }
  }
  return { valid: true };
}
