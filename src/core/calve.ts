/**
 * GlacierMaze calving — the shelf-collapse clock.
 *
 * Step 5 (stress.ts) decides when individual cells fracture; this module owns
 * the *regional* consequence of over-stressing the shelf:
 *
 *   1. Overload detection — every tick, the mean stress of each intact cell
 *      inside a region is compared against `overloadThreshold`. If the mean
 *      exceeds it, a calving countdown starts for that region (unless one is
 *      already running). The engine maps this to a `calvingStarted` event.
 *
 *   2. Countdown — while a calving is active, `calvingTick` decrements each
 *      tick. The engine renders the remaining ticks as the collapse timer.
 *
 *   3. Collapse — when the countdown hits zero, the region calves: every
 *      open cell inside the region is sealed (thickness restored, cracked
 *      cleared, water drained) and every intact cell is shattered (thickness
 *      0, cracked true). The predicted seal set is computed at start time
 *      (`predictSealedCells`) and is exactly what gets sealed — the player can
 *      see which corridors are doomed before they go.
 *
 *   4. Escape pressure — after the collapse, intact cells adjacent to the
 *      calved region receive `escapePressure` stress, so the shockwave of a
 *      calving keeps propagating outward.
 *
 * Region model: the world is partitioned into fixed rectangular regions of
 * `regionSize` x `regionSize` cells (row-major, last row/column may be
 * smaller). A region is identified by its top-left corner (rx, ry).
 *
 * All functions mutate the world in place and are deterministic: same world
 * state + same config => same result. Pure module — no DOM.
 */

import { idx, inBounds, type World } from './types.ts';

/** Tunable constants for the calving simulation (see config in step 14). */
export interface CalveConfig {
  /** Mean stress above which a region starts calving; must be > 0. */
  overloadThreshold: number;
  /** Countdown length in ticks when a calving starts; must be a positive integer. */
  calvingTicks: number;
  /** Stress injected into intact cells adjacent to a calved region; must be >= 0. */
  escapePressure: number;
  /** Region size in cells (square); must be a positive integer. */
  regionSize: number;
}

/**
 * Default tuning: a region calves when its intact ice averages stress 1.2
 * (above the fracture threshold of 1, so it takes sustained over-stressing),
 * the countdown is 120 ticks (2 seconds at 60Hz — short enough to be scary,
 * long enough to escape), and the collapse pushes 0.5 stress into the
 * surrounding ice.
 */
export const DEFAULT_CALVE_CONFIG: CalveConfig = {
  overloadThreshold: 1.2,
  calvingTicks: 120,
  escapePressure: 0.5,
  regionSize: 8,
};

/** 4-neighbourhood offsets (grid-orthogonal, matching generate.ts). */
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/** A running or finished calving event for one region. */
export interface Calving {
  /** Region top-left x (cell coordinates). */
  rx: number;
  /** Region top-left y (cell coordinates). */
  ry: number;
  /** Ticks remaining before the collapse; 0 once the region has calved. */
  calvingTick: number;
  /** Flat indices of open cells predicted to be sealed by this calving. */
  sealed: number[];
  /** True once the collapse has happened. */
  collapsed: boolean;
}

/** The calving state carried alongside the world (serialisable by the engine). */
export interface CalveState {
  /** Active and finished calvings, in start order. */
  calvings: Calving[];
}

/** Create an empty calving state. */
export function createCalveState(): CalveState {
  return { calvings: [] };
}

function validateConfig(config: CalveConfig): void {
  const { overloadThreshold, calvingTicks, escapePressure, regionSize } = config;
  if (!(overloadThreshold > 0 && Number.isFinite(overloadThreshold))) {
    throw new RangeError(`overloadThreshold must be > 0, got ${overloadThreshold}`);
  }
  if (!Number.isInteger(calvingTicks) || calvingTicks <= 0) {
    throw new RangeError(`calvingTicks must be a positive integer, got ${calvingTicks}`);
  }
  if (!(escapePressure >= 0 && Number.isFinite(escapePressure))) {
    throw new RangeError(`escapePressure must be >= 0, got ${escapePressure}`);
  }
  if (!Number.isInteger(regionSize) || regionSize <= 0) {
    throw new RangeError(`regionSize must be a positive integer, got ${regionSize}`);
  }
}

/** True if the cell is intact ice (thickness > 0 and not cracked). */
function isIntact(world: World, i: number): boolean {
  const cell = world.cells[i]!;
  return !cell.cracked && cell.thickness > 0;
}

/** True if the cell is an open passage (walkable). */
function isOpen(world: World, i: number): boolean {
  return world.cells[i]!.thickness === 0;
}

/** The region id (top-left corner) containing cell (x, y). */
export function regionOf(world: Pick<World, 'w' | 'h'>, x: number, y: number, config: CalveConfig = DEFAULT_CALVE_CONFIG): { rx: number; ry: number } {
  validateConfig(config);
  if (!inBounds(world, x, y)) {
    throw new RangeError(`regionOf: (${x}, ${y}) is out of bounds for a ${world.w}x${world.h} world`);
  }
  const s = config.regionSize;
  return { rx: Math.floor(x / s) * s, ry: Math.floor(y / s) * s };
}

/** The flat indices of every cell inside the region with top-left (rx, ry). */
export function regionCells(world: World, rx: number, ry: number, config: CalveConfig = DEFAULT_CALVE_CONFIG): number[] {
  validateConfig(config);
  const s = config.regionSize;
  const cells: number[] = [];
  for (let y = ry; y < Math.min(ry + s, world.h); y++) {
    for (let x = rx; x < Math.min(rx + s, world.w); x++) {
      cells.push(idx(world.w, x, y));
    }
  }
  return cells;
}

/**
 * Predict which open cells of a region will be sealed when it calves: every
 * open cell inside the region. Deterministic and side-effect free — the
 * collapse seals exactly this set (asserted by tests/calve.test.ts).
 */
export function predictSealedCells(world: World, rx: number, ry: number, config: CalveConfig = DEFAULT_CALVE_CONFIG): number[] {
  validateConfig(config);
  return regionCells(world, rx, ry, config).filter((i) => isOpen(world, i));
}

/**
 * Mean stress of the intact cells inside a region. Returns 0 when the region
 * has no intact ice (nothing left to overload).
 */
export function regionMeanStress(world: World, rx: number, ry: number, config: CalveConfig = DEFAULT_CALVE_CONFIG): number {
  validateConfig(config);
  let sum = 0;
  let count = 0;
  for (const i of regionCells(world, rx, ry, config)) {
    if (isIntact(world, i)) {
      sum += world.cells[i]!.stress;
      count++;
    }
  }
  return count === 0 ? 0 : sum / count;
}

/** True if a calving is currently counting down for the region (rx, ry). */
export function isCalving(state: CalveState, rx: number, ry: number): boolean {
  return state.calvings.some((c) => c.rx === rx && c.ry === ry && !c.collapsed);
}

/**
 * Start a calving countdown for the region with top-left (rx, ry), if one is
 * not already running. Returns the new Calving, or null if a calving is
 * already active for that region. The sealed set is predicted here so the
 * player can see the doomed corridors before the collapse.
 */
export function startCalving(
  world: World,
  state: CalveState,
  rx: number,
  ry: number,
  config: CalveConfig = DEFAULT_CALVE_CONFIG,
): Calving | null {
  validateConfig(config);
  if (isCalving(state, rx, ry)) return null;
  const calving: Calving = {
    rx,
    ry,
    calvingTick: config.calvingTicks,
    sealed: predictSealedCells(world, rx, ry, config),
    collapsed: false,
  };
  state.calvings.push(calving);
  return calving;
}

/**
 * Seal the region's open cells and shatter its intact ice. The sealed set is
 * exactly `predictSealedCells` computed at start time. Water on sealed cells
 * is drained (the corridor is gone), and intact cells adjacent to the region
 * receive `escapePressure` stress (the escape pressure shockwave).
 *
 * Returns the flat indices that were sealed.
 */
export function collapseRegion(
  world: World,
  calving: Calving,
  config: CalveConfig = DEFAULT_CALVE_CONFIG,
): number[] {
  validateConfig(config);
  if (calving.collapsed) return [];
  const sealed: number[] = [];
  const shattered: number[] = [];
  for (const i of regionCells(world, calving.rx, calving.ry, config)) {
    const cell = world.cells[i]!;
    if (isOpen(world, i)) {
      // Seal the corridor: ice returns, the crack is gone, water drains.
      cell.thickness = 1;
      cell.cracked = false;
      cell.water = 0;
      cell.stress = 0;
      sealed.push(i);
    } else if (isIntact(world, i)) {
      // Shatter the remaining intact ice of the region.
      cell.thickness = 0;
      cell.cracked = true;
      cell.stress = 0;
      shattered.push(i);
    }
  }
  // The collapse front then shatters the freshly sealed ice too: a calving
  // leaves the whole region as broken shelf ice, corridors included.
  for (const i of sealed) {
    const cell = world.cells[i]!;
    cell.thickness = 0;
    cell.cracked = true;
  }
  calving.collapsed = true;
  calving.calvingTick = 0;

  // Escape pressure: shockwave into intact cells just outside the region.
  // Computed from the pre-collapse open set — the sealed corridors are the
  // front that pushes the shockwave outward.
  const inside = new Set(regionCells(world, calving.rx, calving.ry, config));
  for (const i of calving.sealed) {
    const x = i % world.w;
    const y = Math.floor(i / world.w);
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!inBounds(world, nx, ny)) continue;
      const ni = idx(world.w, nx, ny);
      if (inside.has(ni)) continue;
      if (isIntact(world, ni)) {
        world.cells[ni]!.stress += config.escapePressure;
      }
    }
  }
  return sealed;
}

/**
 * Overload check only: for every region with no active calving, compute the
 * mean intact stress; if it exceeds `overloadThreshold`, start a countdown.
 * Returns the calvings started by this pass, in row-major region order.
 *
 * The engine runs this *before* the stress tick of a frame, so overloaded ice
 * is detected before the stress tick fractures it away (fractured cells stop
 * carrying stress, which would otherwise hide the overload). `stepCalving`
 * runs the same check for standalone use.
 */
export function checkOverload(
  world: World,
  state: CalveState,
  config: CalveConfig = DEFAULT_CALVE_CONFIG,
): Calving[] {
  validateConfig(config);
  const started: Calving[] = [];
  const s = config.regionSize;
  for (let ry = 0; ry < world.h; ry += s) {
    for (let rx = 0; rx < world.w; rx += s) {
      if (isCalving(state, rx, ry)) continue;
      if (regionMeanStress(world, rx, ry, config) > config.overloadThreshold) {
        const calving = startCalving(world, state, rx, ry, config);
        if (calving) started.push(calving);
      }
    }
  }
  return started;
}

/**
 * Advance the calving simulation by one tick:
 *
 *   1. Overload check — for every region with no active calving, compute the
 *      mean intact stress; if it exceeds `overloadThreshold`, start a
 *      countdown (returned in `started`).
 *   2. Countdown — decrement every active calving's `calvingTick`.
 *   3. Collapse — any calving whose countdown reaches zero collapses its
 *      region (returned in `collapsed`, each with its sealed set).
 *
 * Returns the events of this tick: regions that started calving and regions
 * that collapsed. The engine maps `started` to `calvingStarted` events and
 * `collapsed` to `regionCalved` events. Does NOT advance world.tick — the
 * engine owns the tick counter.
 */
export function stepCalving(
  world: World,
  state: CalveState,
  config: CalveConfig = DEFAULT_CALVE_CONFIG,
): { started: Calving[]; collapsed: Array<{ calving: Calving; sealed: number[] }> } {
  validateConfig(config);
  const collapsed: Array<{ calving: Calving; sealed: number[] }> = [];

  // 1. Overload check: one candidate calving per region per tick.
  const started = checkOverload(world, state, config);

  // 2. Countdown + 3. collapse, in start order (deterministic).
  for (const calving of state.calvings) {
    if (calving.collapsed) continue;
    calving.calvingTick--;
    if (calving.calvingTick <= 0) {
      const sealed = collapseRegion(world, calving, config);
      collapsed.push({ calving, sealed });
    }
  }

  return { started, collapsed };
}

/**
 * True if the cell at flat index `i` is currently blocked by a calving:
 * either it is sealed (inside a collapsed region) or its region is counting
 * down. The engine uses this to block the player's region — a calving region
 * is no-go territory while the countdown runs.
 */
export function isBlockedByCalving(world: World, state: CalveState, i: number, config: CalveConfig = DEFAULT_CALVE_CONFIG): boolean {
  validateConfig(config);
  const x = i % world.w;
  const y = Math.floor(i / world.w);
  const { rx, ry } = regionOf(world, x, y, config);
  return state.calvings.some((c) => c.rx === rx && c.ry === ry);
}