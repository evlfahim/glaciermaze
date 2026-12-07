/**
 * GlacierMaze stress field — the ice-as-mechanic core.
 *
 * Every intact ice cell (thickness > 0, not cracked) carries a stress scalar.
 * Each simulation tick:
 *
 *   1. Diffusion — stressed ice bleeds stress into its *intact* neighbours,
 *      split evenly among them. Cracked cells (open passages) conduct nothing,
 *      so a fracture naturally insulates the cells behind it.
 *   2. Decay — remaining stress relaxes by a fixed multiplicative factor,
 *      so abandoned pressure fades instead of accumulating forever.
 *   3. Fracture — any intact cell whose stress exceeds the fracture
 *      threshold cracks open: cracked = true, thickness = 0. This is how the
 *      player's vents carve new edges into the maze graph (step 6 builds on it).
 *
 * The pressure vent (applyVent) is the player's input: it injects a large
 * impulse into the wall cell being faced plus a smaller halo into its intact
 * neighbours — fast now, dangerous later (the halo keeps diffusing).
 *
 * All functions mutate the world in place and are deterministic: same world
 * state + same config => same result. Pure module — no DOM.
 */

import { idx, inBounds, type World } from './types.ts';

/** Tunable constants for the stress simulation (see config in step 14). */
export interface StressConfig {
  /** Fraction of a cell's stress diffused to intact neighbours per tick, in [0, 1]. */
  diffusionRate: number;
  /** Multiplicative stress relaxation per tick, in [0, 1] (1 = no decay). */
  decayRate: number;
  /** Stress above which intact ice fractures; must be > 0. */
  fractureThreshold: number;
  /** Stress injected into the faced wall cell by a vent; must be >= 0. */
  ventImpulse: number;
  /** Fraction of the impulse that lands on each intact neighbour, in [0, 1]. */
  ventHalo: number;
}

/**
 * Default tuning. ventImpulse > fractureThreshold so a single vent on a wall
 * fractures it on the next tick, while the halo (ventHalo * ventImpulse) stays
 * below threshold — the halo only fractures after diffusing back and forth.
 */
export const DEFAULT_STRESS_CONFIG: StressConfig = {
  diffusionRate: 0.25,
  decayRate: 0.98,
  fractureThreshold: 1,
  ventImpulse: 1.5,
  ventHalo: 0.35,
};

/** 4-neighbourhood offsets (grid-orthogonal, matching generate.ts). */
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function validateConfig(config: StressConfig): void {
  const { diffusionRate, decayRate, fractureThreshold, ventImpulse, ventHalo } = config;
  if (!(diffusionRate >= 0 && diffusionRate <= 1)) {
    throw new RangeError(`diffusionRate must be in [0, 1], got ${diffusionRate}`);
  }
  if (!(decayRate >= 0 && decayRate <= 1)) {
    throw new RangeError(`decayRate must be in [0, 1], got ${decayRate}`);
  }
  if (!(fractureThreshold > 0 && Number.isFinite(fractureThreshold))) {
    throw new RangeError(`fractureThreshold must be > 0, got ${fractureThreshold}`);
  }
  if (!(ventImpulse >= 0 && Number.isFinite(ventImpulse))) {
    throw new RangeError(`ventImpulse must be >= 0, got ${ventImpulse}`);
  }
  if (!(ventHalo >= 0 && ventHalo <= 1)) {
    throw new RangeError(`ventHalo must be in [0, 1], got ${ventHalo}`);
  }
}

/** True if the cell is intact ice that can carry stress or fracture. */
function isIntact(world: World, i: number): boolean {
  const cell = world.cells[i]!;
  return !cell.cracked && cell.thickness > 0;
}

/**
 * The pressure vent: inject stress into the cell at (x, y) — normally the wall
 * the player faces — plus a smaller halo into each intact neighbour.
 *
 * Returns the flat indices of cells that received stress (intact ones only),
 * so callers can log/visualise the shockwave. Out-of-bounds coordinates throw.
 */
export function applyVent(world: World, x: number, y: number, config: StressConfig = DEFAULT_STRESS_CONFIG): number[] {
  validateConfig(config);
  if (!inBounds(world, x, y)) {
    throw new RangeError(`applyVent: (${x}, ${y}) is out of bounds for a ${world.w}x${world.h} world`);
  }
  const affected: number[] = [];
  const target = idx(world.w, x, y);
  if (isIntact(world, target)) {
    world.cells[target]!.stress += config.ventImpulse;
    affected.push(target);
  }
  for (const [dx, dy] of DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!inBounds(world, nx, ny)) continue;
    const ni = idx(world.w, nx, ny);
    if (!isIntact(world, ni)) continue;
    world.cells[ni]!.stress += config.ventImpulse * config.ventHalo;
    affected.push(ni);
  }
  return affected;
}

/**
 * Advance the stress field by one tick: diffuse to intact neighbours, decay,
 * then fracture every intact cell above the threshold. Increments world.tick.
 *
 * Returns the flat indices of cells that fractured this tick, in row-major
 * order (deterministic). Diffusion uses a double buffer so the update is
 * synchronous (no directional bias from in-place writes).
 */
export function stepStress(world: World, config: StressConfig = DEFAULT_STRESS_CONFIG): number[] {
  validateConfig(config);
  const { w, h, cells } = world;
  const n = cells.length;

  // 1. Diffusion: each stressed intact cell shares diffusionRate * stress
  //    evenly among its intact neighbours. Double-buffered.
  const next = new Float64Array(n);
  for (let i = 0; i < n; i++) next[i] = cells[i]!.stress;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = idx(w, x, y);
      if (!isIntact(world, i)) continue;
      const s = next[i]!;
      if (s <= 0) continue;
      let intactCount = 0;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(world, nx, ny)) continue;
        if (isIntact(world, idx(w, nx, ny))) intactCount++;
      }
      if (intactCount === 0) continue;
      const share = (s * config.diffusionRate) / intactCount;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(world, nx, ny)) continue;
        const ni = idx(w, nx, ny);
        if (!isIntact(world, ni)) continue;
        next[ni] = next[ni]! + share;
        next[i] = next[i]! - share;
      }
    }
  }

  // 2. Decay + 3. fracture check, written back to the cells.
  const fractured: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!isIntact(world, i)) continue;
    let s = next[i]! * config.decayRate;
    if (s < 0) s = 0;
    cells[i]!.stress = s;
    if (s > config.fractureThreshold) {
      cells[i]!.cracked = true;
      cells[i]!.thickness = 0;
      fractured.push(i);
    }
  }

  world.tick++;
  return fractured;
}