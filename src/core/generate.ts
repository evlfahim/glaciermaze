/**
 * GlacierMaze world generation.
 *
 * Two concerns, both deterministic from a single seed:
 *
 * 1. Maze layout — a recursive backtracker on an odd grid. Cells at odd
 *    (x, y) coordinates are corridor cells; the cells between them are
 *    walls. The backtracker carves corridors by walking a stack and
 *    opening the wall between the current cell and a random unvisited
 *    neighbour two cells away. This guarantees a perfect maze: every
 *    corridor cell is connected, with exactly one path between any pair.
 *
 * 2. Elevation — a seeded value-noise field (2 octaves of bilinearly
 *    interpolated random lattices), normalised to [0, 1). Meltwater will
 *    drain toward lower cells in step 8, so the field must be smooth and
 *    reproducible.
 *
 * Representation contract (matches types.ts):
 *   - corridor cells: thickness = 0 (no ice left — open passage)
 *   - wall cells:     thickness = 1 (intact ice; later steps fracture these)
 *   - cracked stays false at generation time: cracks are *player-created*
 *     edges (step 6), never part of the base maze.
 *
 * Start is (1, 1); the terminus is (w - 2, h - 2). Both are corridor cells.
 * Pure module — no DOM.
 */

import { createRng, type Rng } from './rng.ts';
import { createWorld, idx, type World } from './types.ts';

/** Options accepted by generateWorld(). */
export interface GenerateOptions {
  /** Grid width; must be odd and >= 3. Defaults to 31. */
  w?: number;
  /** Grid height; must be odd and >= 3. Defaults to 31. */
  h?: number;
  /** Number of value-noise octaves for the elevation field. Defaults to 2. */
  octaves?: number;
}

/** A generated world plus the fixed landmarks the engine needs. */
export interface GeneratedWorld {
  world: World;
  /** Flat index of the player's start cell (1, 1). */
  start: number;
  /** Flat index of the terminus cell (w - 2, h - 2). */
  terminus: number;
}

/** 4-neighbourhood offsets (no diagonals — the maze is grid-orthogonal). */
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function assertOddDimension(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 3 || value % 2 === 0) {
    throw new RangeError(`${label} must be an odd integer >= 3, got ${value}`);
  }
}

/**
 * Carve a perfect maze with an iterative recursive backtracker.
 * Mutates `thickness` on the world: corridor cells get 0, walls keep 1.
 */
function carveMaze(world: World, rng: Rng): void {
  const { w, h } = world;
  // Corridor cells live at odd coordinates: (1,1) .. (w-2, h-2).
  const startX = 1;
  const startY = 1;
  const stack: Array<[number, number]> = [[startX, startY]];
  world.cells[idx(w, startX, startY)]!.thickness = 0;

  while (stack.length > 0) {
    const [cx, cy] = stack[stack.length - 1]!;
    // Collect unvisited neighbours two cells away (the wall between stays shut).
    const candidates: Array<[number, number, number, number]> = [];
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx * 2;
      const ny = cy + dy * 2;
      if (nx <= 0 || ny <= 0 || nx >= w - 1 || ny >= h - 1) continue;
      if (world.cells[idx(w, nx, ny)]!.thickness !== 1) continue; // already carved
      candidates.push([nx, ny, cx + dx, cy + dy]);
    }
    if (candidates.length === 0) {
      stack.pop();
      continue;
    }
    const [nx, ny, wx, wy] = candidates[rng.int(candidates.length)]!;
    world.cells[idx(w, wx, wy)]!.thickness = 0; // open the wall between
    world.cells[idx(w, nx, ny)]!.thickness = 0; // open the corridor cell
    stack.push([nx, ny]);
  }
}

/**
 * Seeded value noise: a coarse lattice of random values, bilinearly
 * interpolated with smoothstep, summed over octaves. Output is normalised
 * to [0, 1).
 */
function elevationField(world: World, rng: Rng, octaves: number): void {
  const { w, h } = world;
  const field = new Float64Array(w * h);
  let amplitude = 1;
  let total = 0;

  for (let o = 0; o < octaves; o++) {
    // Lattice resolution shrinks by half per octave (min 2x2).
    const lw = Math.max(2, Math.ceil(w / (4 << o)));
    const lh = Math.max(2, Math.ceil(h / (4 << o)));
    const lattice: number[] = new Array(lw * lh);
    for (let i = 0; i < lattice.length; i++) {
      lattice[i] = rng.next();
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const fx = (x / w) * (lw - 1);
        const fy = (y / h) * (lh - 1);
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(x0 + 1, lw - 1);
        const y1 = Math.min(y0 + 1, lh - 1);
        const tx = fx - x0;
        const ty = fy - y0;
        // Smoothstep for C1-ish continuity (no visible grid seams).
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const v00 = lattice[y0 * lw + x0]!;
        const v10 = lattice[y0 * lw + x1]!;
        const v01 = lattice[y1 * lw + x0]!;
        const v11 = lattice[y1 * lw + x1]!;
        const top = v00 + (v10 - v00) * sx;
        const bottom = v01 + (v11 - v01) * sx;
        field[idx(w, x, y)]! += (top + (bottom - top) * sy) * amplitude;
      }
    }
    total += amplitude;
    amplitude *= 0.5;
  }

  // Normalise to [0, 1).
  for (let i = 0; i < field.length; i++) {
    world.cells[i]!.elevation = field[i]! / total;
  }
}

/**
 * Generate a deterministic world from a seed: perfect maze + elevation
 * field. Same seed => byte-identical world (see serialize()).
 */
export function generateWorld(seed: number, options: GenerateOptions = {}): GeneratedWorld {
  const w = options.w ?? 31;
  const h = options.h ?? 31;
  const octaves = options.octaves ?? 2;
  assertOddDimension(w, 'w');
  assertOddDimension(h, 'h');
  if (!Number.isInteger(octaves) || octaves < 1 || octaves > 8) {
    throw new RangeError(`octaves must be an integer in [1, 8], got ${octaves}`);
  }

  // One RNG drives everything, in a fixed order: maze first, then elevation.
  const rng = createRng(seed);

  // Walls start at thickness 1; corridors are carved down to 0.
  const world = createWorld(w, h, seed, { thickness: 1 });
  carveMaze(world, rng);
  elevationField(world, rng, octaves);

  return {
    world,
    start: idx(w, 1, 1),
    terminus: idx(w, w - 2, h - 2),
  };
}

/**
 * Breadth-first search over open cells (thickness === 0).
 * Returns the shortest path length in steps from `from` to `goal`, or null
 * if the goal is unreachable. Used by solvability tests and the ghost
 * solver (step 13).
 */
export function bfsDistance(world: World, from: number, goal: number): number | null {
  const { w, h, cells } = world;
  if (from === goal) return 0;
  const dist = new Int32Array(w * h).fill(-1);
  const queue: number[] = [from];
  dist[from] = 0;
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    const cx = current % w;
    const cy = Math.floor(current / w);
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = idx(w, nx, ny);
      if (dist[ni] !== -1 || cells[ni]!.thickness !== 0) continue;
      dist[ni] = dist[current]! + 1;
      if (ni === goal) return dist[ni];
      queue.push(ni);
    }
  }
  return null;
}