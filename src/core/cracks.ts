/**
 * GlacierMaze crack opening and hidden-path reveal.
 *
 * Step 5 (stress.ts) decides *when* ice fractures; this module owns the
 * graph consequences of a fracture:
 *
 *   - openCrack(): force a cell open (cracked = true, thickness = 0). This
 *     is the only way the maze graph gains an edge, and it is strictly
 *     additive: no operation here ever closes a passage or removes an edge.
 *   - ventCrack(): the player's full action — pressure vent (applyVent)
 *     followed by one stress tick (stepStress) — returning which cells
 *     fractured and how many new open-adjacency edges appeared.
 *   - countOpenEdges(): the number of 4-adjacent pairs of open cells. The
 *     reachability invariant (step 6 test) asserts this never decreases.
 *   - revealHiddenPaths(): a sonar-style readout — the open cells within
 *     BFS distance `maxDist` of a source, sorted row-major. This is what
 *     the seismic ping draws: hidden passages become visible once a crack
 *     exposes them, without the renderer ever touching simulation state.
 *
 * Invariants enforced here (and asserted by tests/cracks.test.ts):
 *   1. Cracks only ever add edges: countOpenEdges is monotonically
 *      non-decreasing, and cracked cells are never re-sealed.
 *   2. The terminus stays reachable: because edges are only added, the BFS
 *      distance from start to terminus can shrink or stay equal, never grow.
 *
 * All functions mutate the world in place and are deterministic.
 * Pure module — no DOM.
 */

import { bfsDistance } from './generate.ts';
import { applyVent, DEFAULT_STRESS_CONFIG, stepStress, type StressConfig } from './stress.ts';
import { idx, inBounds, type World } from './types.ts';

/** 4-neighbourhood offsets (grid-orthogonal, matching generate.ts). */
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/** Result of a crack-opening action. */
export interface CrackResult {
  /** Flat indices of cells opened by this action, in row-major order. */
  opened: number[];
  /** Number of new open-adjacency edges created by opening those cells. */
  edgesAdded: number;
}

function assertValidIndex(world: World, i: number): void {
  if (!Number.isInteger(i) || i < 0 || i >= world.cells.length) {
    throw new RangeError(`cracks: index ${String(i)} is out of bounds for a ${world.w}x${world.h} world`);
  }
}

/** True if the cell is an open passage (walkable). */
function isOpen(world: World, i: number): boolean {
  return world.cells[i]!.thickness === 0;
}

/**
 * Count the open-adjacency edges of the world: pairs of 4-neighbour cells
 * that are both open. Each cracked wall adds up to 2 edges (it sits between
 * two corridors in a perfect maze). Used by the reachability-invariant test
 * and the ghost solver's difficulty metrics.
 */
export function countOpenEdges(world: World): number {
  const { w, h } = world;
  let edges = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = idx(w, x, y);
      if (!isOpen(world, i)) continue;
      // Count only right and down neighbours so each pair is counted once.
      if (x + 1 < w && isOpen(world, idx(w, x + 1, y))) edges++;
      if (y + 1 < h && isOpen(world, idx(w, x, y + 1))) edges++;
    }
  }
  return edges;
}

/**
 * Open the open-adjacency edges that cell `i` participates in, given the
 * cell was just opened. Counts neighbours that were already open before
 * this call (callers must open the cell first, then ask).
 */
function edgesForCell(world: World, i: number): number {
  const x = i % world.w;
  const y = Math.floor(i / world.w);
  let edges = 0;
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inBounds(world, nx, ny)) continue;
    if (isOpen(world, idx(world.w, nx, ny))) edges++;
  }
  return edges;
}

/**
 * Force-open a single cell: cracked = true, thickness = 0. Strictly
 * additive — opening an already-open cell is a no-op (empty CrackResult).
 * Returns the opened indices and the number of new open-adjacency edges.
 */
export function openCrack(world: World, i: number): CrackResult {
  assertValidIndex(world, i);
  const cell = world.cells[i]!;
  // Already an open passage (carved corridor or previously cracked): no-op.
  if (cell.thickness === 0) {
    return { opened: [], edgesAdded: 0 };
  }
  cell.cracked = true;
  cell.thickness = 0;
  return { opened: [i], edgesAdded: edgesForCell(world, i) };
}

/**
 * The player's pressure-vent action: inject stress into the faced cell
 * (applyVent) and run one stress tick (stepStress), which fractures every
 * cell above threshold. Returns the cells that fractured and the new edges
 * they added. Deterministic: same world + config => same result.
 */
export function ventCrack(
  world: World,
  x: number,
  y: number,
  config: StressConfig = DEFAULT_STRESS_CONFIG,
): CrackResult {
  if (!inBounds(world, x, y)) {
    throw new RangeError(`ventCrack: (${x}, ${y}) is out of bounds for a ${world.w}x${world.h} world`);
  }
  applyVent(world, x, y, config);
  const fractured = stepStress(world, config);
  let edgesAdded = 0;
  for (const i of fractured) {
    edgesAdded += edgesForCell(world, i);
  }
  return { opened: fractured, edgesAdded };
}

/**
 * Hidden-path reveal (the seismic ping): the set of open cells within
 * BFS distance `maxDist` of `from`, sorted in row-major order. Only open
 * cells are returned — intact walls are never revealed, so the readout
 * shows the passages that exist, not the ice that hides them.
 *
 * Returns [] if maxDist < 0 or `from` is not an open cell.
 */
export function revealHiddenPaths(world: World, from: number, maxDist: number): number[] {
  assertValidIndex(world, from);
  if (!Number.isInteger(maxDist) || maxDist < 0) {
    throw new RangeError(`revealHiddenPaths: maxDist must be a non-negative integer, got ${maxDist}`);
  }
  if (!isOpen(world, from)) return [];

  const { w, h } = world;
  const dist = new Int32Array(w * h).fill(-1);
  const queue: number[] = [from];
  dist[from] = 0;
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    if (dist[current]! >= maxDist) continue;
    const cx = current % w;
    const cy = Math.floor(current / w);
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = idx(w, nx, ny);
      if (dist[ni] !== -1 || !isOpen(world, ni)) continue;
      dist[ni] = dist[current]! + 1;
      queue.push(ni);
    }
  }

  const revealed: number[] = [];
  for (let i = 0; i < dist.length; i++) {
    if (dist[i]! >= 0) revealed.push(i);
  }
  revealed.sort((a, b) => a - b); // row-major order
  return revealed;
}

/**
 * Convenience: BFS distance between two cells, re-exported so callers that
 * only need reachability checks can import everything from cracks.ts.
 */
export { bfsDistance };