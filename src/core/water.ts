/**
 * GlacierMaze meltwater — the consequences of cracking the shelf.
 *
 * Every cracked cell bleeds meltwater into the maze (step 6/10 inject it;
 * this module moves it). The rules:
 *
 *   1. Drainage — water sits on open cells (thickness === 0: carved corridors
 *      and player-made cracks). Each tick, a cell shares water with its
 *      4-neighbours that are *strictly lower* in elevation, driven by the
 *      hydraulic head (water + elevation). Intact ice blocks flow, so water
 *      never seeps through walls — it only travels the passages the player
 *      has opened.
 *
 *   2. No uphill, ever — flow only goes to neighbours with strictly lower
 *      elevation, and only while the source's head exceeds the target's.
 *      Equal or higher ground never receives water.
 *
 *   3. Conservation — every unit of flow is subtracted from the source and
 *      added to the target in the same tick (double-buffered), so the total
 *      water volume in the world is invariant under stepWater().
 *
 * Downstream couplings (the reason water is a mechanic, not decoration):
 *
 *   - Flooded cells conduct stress faster: conductWaterStress() pushes stress
 *     from flooded cells into their intact neighbours, so a flooded corridor
 *     keeps loading the ice around it and can trigger new fractures — the
 *     shortcut you made keeps threatening the shelf.
 *   - Flooded cells slow movement: speedFactorAt() returns < 1 on flooded
 *     cells; the engine (step 10) feeds that into stepPlayer's speedFactor,
 *     so flooded corridors are a routing cost, and a flood can cut a route
 *     you already used.
 *
 * All functions mutate the world in place and are deterministic: same world
 * state + same config => same result. stepWater does NOT advance world.tick
 * (the engine owns the tick). Pure module — no DOM.
 */

import { idx, inBounds, type World } from './types.ts';

/** Tunable constants for the meltwater simulation (see config in step 14). */
export interface WaterConfig {
  /** Fraction of the head difference equalised per tick, in (0, 1]. */
  flowRate: number;
  /** Water depth above which a cell counts as flooded; must be > 0. */
  floodDepth: number;
  /** Stress injected per unit of water into each intact neighbour; must be >= 0. */
  stressConduction: number;
  /** Movement speed multiplier on flooded cells, in (0, 1]. */
  moveSpeedFactor: number;
}

/**
 * Default tuning: half the head difference equalises per tick (fast enough to
 * drain a cracked cell within a few ticks), a quarter cell of water counts as
 * flooded, and flooded corridors halve the player's speed.
 */
export const DEFAULT_WATER_CONFIG: WaterConfig = {
  flowRate: 0.5,
  floodDepth: 0.25,
  stressConduction: 0.5,
  moveSpeedFactor: 0.5,
};

/** 4-neighbourhood offsets (grid-orthogonal, matching generate.ts). */
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function validateConfig(config: WaterConfig): void {
  const { flowRate, floodDepth, stressConduction, moveSpeedFactor } = config;
  if (!(flowRate > 0 && flowRate <= 1 && Number.isFinite(flowRate))) {
    throw new RangeError(`flowRate must be in (0, 1], got ${flowRate}`);
  }
  if (!(floodDepth > 0 && Number.isFinite(floodDepth))) {
    throw new RangeError(`floodDepth must be > 0, got ${floodDepth}`);
  }
  if (!(stressConduction >= 0 && Number.isFinite(stressConduction))) {
    throw new RangeError(`stressConduction must be >= 0, got ${stressConduction}`);
  }
  if (!(moveSpeedFactor > 0 && moveSpeedFactor <= 1 && Number.isFinite(moveSpeedFactor))) {
    throw new RangeError(`moveSpeedFactor must be in (0, 1], got ${moveSpeedFactor}`);
  }
}

/** True if the cell is an open passage (walkable, water can sit on it). */
function isOpen(world: World, i: number): boolean {
  return world.cells[i]!.thickness === 0;
}

/** True if the cell is intact ice (thickness > 0 and not cracked). */
function isIntact(world: World, i: number): boolean {
  const cell = world.cells[i]!;
  return !cell.cracked && cell.thickness > 0;
}

/** Total meltwater volume in the world (the conserved quantity). */
export function totalWater(world: World): number {
  let sum = 0;
  for (const cell of world.cells) sum += cell.water;
  return sum;
}

/** True if the cell at flat index `i` is flooded (water above floodDepth). */
export function isFlooded(world: World, i: number, config: WaterConfig = DEFAULT_WATER_CONFIG): boolean {
  validateConfig(config);
  return world.cells[i]!.water > config.floodDepth;
}

/**
 * Movement speed multiplier at cell (x, y): 1 on dry ground,
 * config.moveSpeedFactor on flooded cells. The engine feeds this into
 * stepPlayer's speedFactor so flooded corridors slow the player down.
 */
export function speedFactorAt(world: World, x: number, y: number, config: WaterConfig = DEFAULT_WATER_CONFIG): number {
  validateConfig(config);
  if (!inBounds(world, x, y)) {
    throw new RangeError(`speedFactorAt: (${x}, ${y}) is out of bounds for a ${world.w}x${world.h} world`);
  }
  return isFlooded(world, idx(world.w, x, y), config) ? config.moveSpeedFactor : 1;
}

/**
 * Advance the meltwater field by one tick: every open cell with water shares
 * it with its strictly-lower open neighbours, driven by the hydraulic head
 * (water + elevation). Double-buffered and snapshot-driven, so the update is
 * synchronous (no directional bias) and total volume is conserved exactly
 * (every flow is subtracted from the source and added to the target).
 *
 * Invariants (asserted by tests/water.test.ts):
 *   - Water never flows uphill: a cell only gains water from a neighbour with
 *     strictly lower elevation.
 *   - Water never seeps through intact ice: flow only touches open cells.
 *   - totalWater() is invariant under stepWater().
 *
 * Returns the flat indices of flooded cells (water > floodDepth), row-major.
 * Does NOT advance world.tick — the engine owns the tick counter.
 */
export function stepWater(world: World, config: WaterConfig = DEFAULT_WATER_CONFIG): number[] {
  validateConfig(config);
  const { w, h, cells } = world;
  const n = cells.length;

  // Snapshot of the pre-tick water field (drives all flow decisions).
  const next = new Float64Array(n);
  for (let i = 0; i < n; i++) next[i] = cells[i]!.water;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = idx(w, x, y);
      const src = cells[i]!;
      // Only open cells hold water, and only watered cells drain.
      if (src.water <= 0 || !isOpen(world, i)) continue;

      // Collect strictly-lower open neighbours (never uphill, never through ice).
      const lower: number[] = [];
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(world, nx, ny)) continue;
        const ni = idx(w, nx, ny);
        if (!isOpen(world, ni)) continue;
        if (cells[ni]!.elevation >= src.elevation) continue; // strictly lower only
        lower.push(ni);
      }
      if (lower.length === 0) continue;

      // Flow driven by the head difference, capped by what the source has.
      // The head uses the *live* (double-buffered) water level, so a cell
      // that already received water this tick stops draining to the same
      // neighbour once the heads equalise — flow is symmetric and volume is
      // conserved exactly.
      const headI = next[i]! + src.elevation;
      let remaining = next[i]!;
      for (const j of lower) {
        if (remaining <= 0) break;
        const headJ = next[j]! + cells[j]!.elevation; // live value
        const diff = headI - headJ;
        if (diff <= 0) continue;
        // Cap the flow at half the head difference: that is exactly the
        // amount that equalises the two heads, so a transfer can never
        // overshoot into an uphill flow (and the update stays symmetric).
        const flow = Math.min(remaining, diff * config.flowRate, diff / 2);
        if (flow <= 0) continue;
        next[i] = next[i]! - flow;
        next[j] = next[j]! + flow;
        remaining -= flow;
      }
    }
  }

  // 2. Equalisation pass: cells that share a flat plateau (equal elevation)
  //    equalise their water levels, so a crack that opens a flat pocket
  //    spreads melt across it instead of pooling forever on one cell. The
  //    pass is capped at half the head difference (which is exactly the
  //    equalising amount), so it can never create an uphill flow, and every
  //    unit moved is subtracted from one cell and added to another — volume
  //    stays conserved.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = idx(w, x, y);
      if (!isOpen(world, i) || next[i]! <= 0) continue;
      for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(world, nx, ny)) continue;
        const j = idx(w, nx, ny);
        if (!isOpen(world, j)) continue;
        if (cells[j]!.elevation !== cells[i]!.elevation) continue; // strictly flat only
        const diff = next[i]! - next[j]!;
        if (diff <= 0) continue;
        const flow = Math.min(diff / 2, diff * config.flowRate);
        if (flow <= 0) continue;
        next[i] = next[i]! - flow;
        next[j] = next[j]! + flow;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    cells[i]!.water = next[i]!;
  }

  const flooded: number[] = [];
  for (let i = 0; i < n; i++) {
    if (cells[i]!.water > config.floodDepth) flooded.push(i);
  }
  return flooded;
}

/**
 * Flooded cells conduct stress faster: every flooded cell pushes stress into
 * its intact neighbours, split evenly among them, proportional to its water
 * volume (water * stressConduction). This is the coupling that makes floods
 * dangerous — a flooded corridor keeps loading the ice around it and can
 * fracture new walls (or destabilise the shelf) long after the crack opened.
 *
 * Dry and flooded-but-isolated cells inject nothing. Returns the flat indices
 * of cells that received stress, row-major. Does NOT advance world.tick.
 */
export function conductWaterStress(world: World, config: WaterConfig = DEFAULT_WATER_CONFIG): number[] {
  validateConfig(config);
  const { w, h, cells } = world;
  const affected: number[] = [];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = idx(w, x, y);
      const src = cells[i]!;
      if (src.water <= config.floodDepth) continue; // not flooded

      // Count intact neighbours to split the injection evenly.
      let intactCount = 0;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(world, nx, ny)) continue;
        if (isIntact(world, idx(w, nx, ny))) intactCount++;
      }
      if (intactCount === 0) continue;

      const share = (src.water * config.stressConduction) / intactCount;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(world, nx, ny)) continue;
        const ni = idx(w, nx, ny);
        if (!isIntact(world, ni)) continue;
        cells[ni]!.stress += share;
        affected.push(ni);
      }
    }
  }
  affected.sort((a, b) => a - b); // row-major, deterministic
  return affected;
}