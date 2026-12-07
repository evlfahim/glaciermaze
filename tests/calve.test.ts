/**
 * Step 9 tests: calving.
 *
 * Required assertions (per the plan):
 *   1. A scripted overload triggers the event — pushing a region's mean
 *      intact stress above overloadThreshold starts a calving countdown
 *      (the engine's `calvingStarted` event source).
 *   2. The collapse seals the predicted cells — the cells sealed by
 *      collapseRegion are exactly predictSealedCells computed at start time.
 *   3. calvingStarted is emitted — stepCalving reports the started calving
 *      in its event stream.
 * Plus the downstream couplings: the countdown reaches zero and collapses,
 * escape pressure lands on the surrounding ice, and the player's region is
 * blocked while a calving is active.
 */

import { describe, expect, it } from 'vitest';
import {
  collapseRegion,
  createCalveState,
  createWorld,
  DEFAULT_CALVE_CONFIG,
  generateWorld,
  idx,
  isBlockedByCalving,
  isCalving,
  predictSealedCells,
  regionCells,
  regionMeanStress,
  regionOf,
  regionOverloadMeter,
  startCalving,
  stepCalving,
  type CalveConfig,
} from '../src/core/index.ts';

/**
 * A config with a tiny countdown so tests do not run 120 ticks, and a fast
 * overload meter so sustained-overstress tests do not run ~20 ticks of
 * accumulation (step 16: calving requires sustained over-stress, so the
 * scripted tests use a meter that fills in a few ticks).
 */
const FAST: CalveConfig = {
  ...DEFAULT_CALVE_CONFIG,
  calvingTicks: 3,
  overloadAccumRate: 0.5,
  overloadTrigger: 1,
  overloadDecayRate: 0.99,
};

/** Build a world where only the given cells are open (thickness 0). */
function openWorld(w: number, h: number, open: Array<[number, number]>) {
  const world = createWorld(w, h, 0, { thickness: 1 });
  for (const [x, y] of open) {
    world.cells[y * w + x]!.thickness = 0;
  }
  return world;
}

describe('overload detection', () => {
  it('starts a calving when a region mean stress exceeds the threshold', () => {
    const world = openWorld(8, 1, [[0, 0], [1, 0], [2, 0]]);
    const state = createCalveState();
    // Intact cells (3,0)..(7,0) carry stress; corridors are open.
    for (let x = 3; x < 8; x++) {
      world.cells[idx(8, x, 0)]!.stress = 2;
    }
    expect(regionMeanStress(world, 0, 0, FAST)).toBeCloseTo(2);

    // Sustained over-stress: the meter accumulates until it crosses the
    // trigger, then the countdown starts (step 16).
    let events = stepCalving(world, state, FAST);
    let guard = 0;
    while (events.started.length === 0 && guard++ < 100) {
      events = stepCalving(world, state, FAST);
    }
    expect(events.started).toHaveLength(1);
    expect(events.started[0]!.rx).toBe(0);
    expect(events.started[0]!.ry).toBe(0);
    expect(events.started[0]!.calvingTick).toBe(FAST.calvingTicks - 1);
    expect(isCalving(state, 0, 0)).toBe(true);
    // No collapse yet — the countdown is still running.
    expect(events.collapsed).toHaveLength(0);
  });

  it('does not start a calving below the threshold', () => {
    const world = openWorld(8, 1, [[0, 0]]);
    const state = createCalveState();
    for (let x = 1; x < 8; x++) {
      world.cells[idx(8, x, 0)]!.stress = DEFAULT_CALVE_CONFIG.overloadThreshold * 0.5;
    }
    const events = stepCalving(world, state, DEFAULT_CALVE_CONFIG);
    expect(events.started).toHaveLength(0);
    expect(isCalving(state, 0, 0)).toBe(false);
  });

  it('does not start a calving from a single instantaneous spike (step 16)', () => {
    // One tick of over-threshold stress accumulates only a sliver of meter;
    // the spike must not calf the region.
    const world = openWorld(8, 1, [[0, 0], [1, 0], [2, 0]]);
    const state = createCalveState();
    for (let x = 3; x < 8; x++) {
      world.cells[idx(8, x, 0)]!.stress = 2;
    }
    const first = stepCalving(world, state, FAST);
    expect(first.started).toHaveLength(0);
    expect(isCalving(state, 0, 0)).toBe(false);
    // The meter did accumulate, but stays below the trigger.
    expect(regionOverloadMeter(state, 0, 0)).toBeGreaterThan(0);
    expect(regionOverloadMeter(state, 0, 0)).toBeLessThan(FAST.overloadTrigger);
    // Let the stress decay away: the meter relaxes back toward zero and the
    // region never calves.
    for (const cell of world.cells) cell.stress = 0;
    for (let t = 0; t < 50; t++) {
      const events = stepCalving(world, state, FAST);
      expect(events.started).toHaveLength(0);
    }
    expect(isCalving(state, 0, 0)).toBe(false);
    expect(regionOverloadMeter(state, 0, 0)).toBeLessThan(FAST.overloadTrigger);
  });

  it('does not start a second calving while one is already counting down', () => {
    const world = openWorld(8, 1, [[0, 0]]);
    const state = createCalveState();
    for (let x = 1; x < 8; x++) {
      world.cells[idx(8, x, 0)]!.stress = 2;
    }
    let first = stepCalving(world, state, FAST);
    let guard = 0;
    while (first.started.length === 0 && guard++ < 100) {
      first = stepCalving(world, state, FAST);
    }
    expect(first.started).toHaveLength(1);
    const second = stepCalving(world, state, FAST);
    expect(second.started).toHaveLength(0);
    expect(state.calvings).toHaveLength(1);
  });
});

describe('countdown and collapse', () => {
  it('collapses after the countdown and seals exactly the predicted cells', () => {
    const world = openWorld(8, 1, [[0, 0], [1, 0], [2, 0]]);
    const state = createCalveState();
    for (let x = 3; x < 8; x++) {
      world.cells[idx(8, x, 0)]!.stress = 2;
    }
    const start = (() => {
      let events = stepCalving(world, state, FAST);
      let guard = 0;
      while (events.started.length === 0 && guard++ < 100) {
        events = stepCalving(world, state, FAST);
      }
      return events;
    })();
    const calving = start.started[0]!;
    // The sealed set is predicted at start time.
    const predicted = predictSealedCells(world, 0, 0, FAST);
    expect(calving.sealed).toEqual(predicted);
    expect(predicted).toEqual([idx(8, 0, 0), idx(8, 1, 0), idx(8, 2, 0)]);

    // Run the countdown out.
    let collapsed: Array<{ calving: typeof calving; sealed: number[] }> = [];
    for (let t = 0; t < FAST.calvingTicks; t++) {
      const events = stepCalving(world, state, FAST);
      if (events.collapsed.length > 0) collapsed = events.collapsed;
    }
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]!.sealed).toEqual(predicted);
    expect(calving.collapsed).toBe(true);
    expect(calving.calvingTick).toBe(0);

    // Sealed corridors are re-sealed then shattered by the collapse front:
    // the whole region ends up as broken shelf ice (thickness 0, cracked).
    for (const i of predicted) {
      expect(world.cells[i]!.thickness).toBe(0);
      expect(world.cells[i]!.cracked).toBe(true);
    }
    for (let x = 3; x < 8; x++) {
      const cell = world.cells[idx(8, x, 0)]!;
      expect(cell.thickness).toBe(0);
      expect(cell.cracked).toBe(true);
    }
  });

  it('collapseRegion seals the predicted set and drains water', () => {
    const world = openWorld(8, 1, [[0, 0], [1, 0]]);
    world.cells[idx(8, 0, 0)]!.water = 0.75;
    world.cells[idx(8, 1, 0)]!.water = 0.5;
    const state = createCalveState();
    const calving = startCalving(world, state, 0, 0, FAST)!;
    const sealed = collapseRegion(world, calving, FAST);
    expect(sealed).toEqual(calving.sealed);
    expect(world.cells[idx(8, 0, 0)]!.water).toBe(0);
    expect(world.cells[idx(8, 1, 0)]!.water).toBe(0);
    // Collapsing twice is a no-op.
    expect(collapseRegion(world, calving, FAST)).toEqual([]);
  });

  it('escape pressure lands on intact cells outside the calved region', () => {
    // 16-wide world, region 0..7 calves. The region's open cells are
    // (0,0),(1,0),(2,0) and (6,0),(7,0) — the latter pair is adjacent to
    // (8,0), the intact cell just outside the region.
    const world = openWorld(16, 1, [[0, 0], [1, 0], [2, 0], [6, 0], [7, 0]]);
    const state = createCalveState();
    const calving = startCalving(world, state, 0, 0, FAST)!;
    // Give the outside intact cell some stress so the escape-pressure
    // injection is observable against a non-zero baseline.
    world.cells[idx(16, 8, 0)]!.stress = 0.25;
    collapseRegion(world, calving, FAST);
    // (8,0) is intact, outside the region, and receives the shockwave.
    expect(world.cells[idx(16, 8, 0)]!.stress).toBeCloseTo(0.25 + FAST.escapePressure);
    // Cells further away are untouched.
    expect(world.cells[idx(16, 15, 0)]!.stress).toBe(0);
    // Cells shattered by the collapse itself do not carry escape stress.
    expect(world.cells[idx(16, 3, 0)]!.stress).toBe(0);
  });
});

describe('player region blocking', () => {
  it('blocks the player region while a calving is active', () => {
    const world = openWorld(8, 1, [[0, 0], [1, 0]]);
    const state = createCalveState();
    startCalving(world, state, 0, 0, FAST);
    expect(isBlockedByCalving(world, state, idx(8, 0, 0))).toBe(true);
    expect(isBlockedByCalving(world, state, idx(8, 1, 0))).toBe(true);
    // A different region is not blocked.
    const world2 = openWorld(16, 1, [[0, 0]]);
    const state2 = createCalveState();
    startCalving(world2, state2, 0, 0, FAST);
    expect(isBlockedByCalving(world2, state2, idx(16, 9, 0))).toBe(false);
  });
});

describe('scripted overload on a generated maze', () => {
  it('triggers calvingStarted, seals the predicted cells, and emits the event', () => {
    const { world, start } = generateWorld(7, { w: 17, h: 17 });
    const state = createCalveState();
    const config: CalveConfig = { ...FAST, regionSize: 17 };

    // Scripted overload: push the whole shelf's intact stress above threshold.
    for (const cell of world.cells) {
      if (cell.thickness > 0 && !cell.cracked) cell.stress = 3;
    }
    const region = regionOf(world, start % world.w, Math.floor(start / world.w), config);
    expect(regionMeanStress(world, region.rx, region.ry, config)).toBeGreaterThan(config.overloadThreshold);

    // Sustained over-stress: the meter accumulates until the trigger, then
    // the tick that fires it emits the calvingStarted source event.
    let events = stepCalving(world, state, config);
    let guard = 0;
    while (events.started.length === 0 && guard++ < 100) {
      events = stepCalving(world, state, config);
    }
    expect(events.started).toHaveLength(1);
    expect(events.started[0]!.rx).toBe(region.rx);
    expect(events.started[0]!.ry).toBe(region.ry);
    const calving = events.started[0]!;

    // The predicted seal set covers every open cell of the region.
    const predicted = predictSealedCells(world, region.rx, region.ry, config);
    expect(calving.sealed).toEqual(predicted);
    expect(predicted.length).toBeGreaterThan(0);
    expect(predicted).toContain(start); // the start corridor is doomed too

    // Run the countdown out; the collapse seals exactly the predicted cells.
    let collapsed: Array<{ calving: typeof calving; sealed: number[] }> = [];
    for (let t = 0; t < config.calvingTicks; t++) {
      const tick = stepCalving(world, state, config);
      if (tick.collapsed.length > 0) collapsed = tick.collapsed;
    }
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]!.sealed).toEqual(predicted);
    for (const i of predicted) {
      expect(world.cells[i]!.thickness).toBe(0);
      expect(world.cells[i]!.cracked).toBe(true);
    }
    // The whole region is now shattered ice (sealed corridors were re-sealed
    // to thickness 1 and then shattered in the same collapse pass).
    for (const i of regionCells(world, region.rx, region.ry, config)) {
      expect(world.cells[i]!.thickness).toBe(0);
      expect(world.cells[i]!.cracked).toBe(true);
    }
  });
});