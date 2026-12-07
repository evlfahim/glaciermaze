/**
 * Step 8 tests: meltwater.
 *
 * Required assertions (per the plan):
 *   1. Water never flows uphill — over a randomized fuzz on a generated
 *      maze, no cell ever gains water from a neighbour with elevation >= its
 *      own, and water only ever travels through open cells.
 *   2. Total volume is conserved — totalWater() is invariant under
 *      stepWater() across the fuzz and across a dedicated sloped world.
 * Plus the downstream couplings: flooded cells conduct stress into intact
 * neighbours and slow movement.
 */

import { describe, expect, it } from 'vitest';
import {
  conductWaterStress,
  createRng,
  createWorld,
  DEFAULT_WATER_CONFIG,
  generateWorld,
  idx,
  isFlooded,
  speedFactorAt,
  stepWater,
  totalWater,
  type WaterConfig,
} from '../src/core/index.ts';

/** Build a world where only the given cells are open (thickness 0). */
function openWorld(w: number, h: number, open: Array<[number, number]>) {
  const world = createWorld(w, h, 0, { thickness: 1 });
  for (const [x, y] of open) {
    world.cells[y * w + x]!.thickness = 0;
  }
  return world;
}

describe('drainage basics', () => {
  it('drains a cracked cell downhill and never uphill', () => {
    // 3x1 slope: elevations 1.0 > 0.5 > 0.0, all open.
    const world = openWorld(3, 1, [[0, 0], [1, 0], [2, 0]]);
    world.cells[idx(3, 0, 0)]!.elevation = 1.0;
    world.cells[idx(3, 1, 0)]!.elevation = 0.5;
    world.cells[idx(3, 2, 0)]!.elevation = 0.0;
    world.cells[idx(3, 0, 0)]!.water = 1;

    const flooded = stepWater(world);

    // Water moved downhill only.
    expect(world.cells[idx(3, 0, 0)]!.water).toBeLessThan(1);
    expect(world.cells[idx(3, 1, 0)]!.water).toBeGreaterThan(0);
    expect(world.cells[idx(3, 2, 0)]!.water).toBe(0); // head not exceeded yet
    // The middle cell is flooded (it gained water above floodDepth).
    expect(flooded).toContain(idx(3, 1, 0));
    expect(isFlooded(world, idx(3, 1, 0))).toBe(true);
  });

  it('keeps water on a flat cell (no downhill neighbour, no flow)', () => {
    const world = openWorld(3, 1, [[0, 0], [1, 0], [2, 0]]);
    world.cells[idx(3, 1, 0)]!.water = 2;
    const flooded = stepWater(world);
    expect(world.cells[idx(3, 1, 0)]!.water).toBe(2);
    expect(flooded).toEqual([idx(3, 1, 0)]);
  });

  it('never lets water seep through intact ice', () => {
    // High cell with water, low cell behind a wall (thickness 1).
    const world = createWorld(3, 1, 0, { thickness: 1 });
    world.cells[idx(3, 0, 0)]!.thickness = 0; // open, high
    world.cells[idx(3, 0, 0)]!.elevation = 1;
    world.cells[idx(3, 0, 0)]!.water = 1;
    world.cells[idx(3, 2, 0)]!.elevation = 0; // low, but intact ice

    stepWater(world);

    expect(world.cells[idx(3, 0, 0)]!.water).toBe(1); // nowhere to go
    expect(world.cells[idx(3, 2, 0)]!.water).toBe(0); // ice blocks the flow
  });

  it('conserves total volume on a sloped world over many ticks', () => {
    const world = openWorld(5, 1, [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]);
    for (let x = 0; x < 5; x++) {
      world.cells[idx(5, x, 0)]!.elevation = (4 - x) * 0.25;
    }
    world.cells[idx(5, 0, 0)]!.water = 3;
    const before = totalWater(world);

    for (let t = 0; t < 100; t++) stepWater(world);

    expect(totalWater(world)).toBeCloseTo(before, 10);
    // The head-based model equalises hydraulic heads (water + elevation)
    // across the slope rather than teleporting everything to the lowest cell
    // (physically correct: water spreads, it does not vanish uphill). So
    // assert a monotone distribution: water depth increases strictly
    // left-to-right down the slope, and the toe of the slope holds the most.
    const depths = world.cells.map((c) => c.water);
    for (let x = 0; x < 4; x++) {
      expect(depths[x]!).toBeLessThan(depths[x + 1]!);
    }
    expect(depths[4]!).toBeGreaterThan(0); // the toe of the slope holds water
    expect(depths[0]!).toBeLessThan(1); // the source has drained substantially
  });

  it('honours a custom config (flowRate caps the per-tick transfer)', () => {
    const config: WaterConfig = { ...DEFAULT_WATER_CONFIG, flowRate: 0.25 };
    const world = openWorld(2, 1, [[0, 0], [1, 0]]);
    world.cells[idx(2, 0, 0)]!.elevation = 1;
    world.cells[idx(2, 1, 0)]!.elevation = 0;
    world.cells[idx(2, 0, 0)]!.water = 1;

    stepWater(world, config);

    // Head diff = (water + elevation) source - target = (1 + 1) - (0 + 0) = 2,
    // flow = min(flowRate * diff, diff / 2) = min(0.25 * 2, 1) = 0.5. The
    // diff/2 equalisation cap dominates when flowRate is small.
    expect(world.cells[idx(2, 0, 0)]!.water).toBeCloseTo(0.5, 10);
    expect(world.cells[idx(2, 1, 0)]!.water).toBeCloseTo(0.5, 10);
  });

  it('rejects invalid configs', () => {
    const world = openWorld(1, 1, [[0, 0]]);
    expect(() => stepWater(world, { ...DEFAULT_WATER_CONFIG, flowRate: 0 })).toThrow(RangeError);
    expect(() => stepWater(world, { ...DEFAULT_WATER_CONFIG, flowRate: 1.5 })).toThrow(RangeError);
    expect(() => stepWater(world, { ...DEFAULT_WATER_CONFIG, floodDepth: 0 })).toThrow(RangeError);
    expect(() => stepWater(world, { ...DEFAULT_WATER_CONFIG, stressConduction: -1 })).toThrow(RangeError);
    expect(() => stepWater(world, { ...DEFAULT_WATER_CONFIG, moveSpeedFactor: 0 })).toThrow(RangeError);
    expect(() => speedFactorAt(world, 5, 0)).toThrow(RangeError);
  });
});

describe('flooded cells conduct stress and slow movement', () => {
  it('conducts stress from flooded cells into intact neighbours', () => {
    // Open flooded cell next to an intact wall.
    const world = createWorld(3, 1, 0, { thickness: 1 });
    world.cells[idx(3, 0, 0)]!.thickness = 0;
    world.cells[idx(3, 0, 0)]!.water = 1;
    const wall = idx(3, 1, 0);

    const affected = conductWaterStress(world);

    expect(affected).toContain(wall);
    expect(world.cells[wall]!.stress).toBeCloseTo(1 * DEFAULT_WATER_CONFIG.stressConduction, 10);
  });

  it('injects nothing when no cell is flooded', () => {
    const world = createWorld(3, 1, 0, { thickness: 1 });
    world.cells[idx(3, 0, 0)]!.thickness = 0;
    world.cells[idx(3, 0, 0)]!.water = DEFAULT_WATER_CONFIG.floodDepth; // exactly at depth: not flooded
    const affected = conductWaterStress(world);
    expect(affected).toHaveLength(0);
    expect(world.cells[idx(3, 1, 0)]!.stress).toBe(0);
  });

  it('splits the injection evenly among intact neighbours', () => {
    // Flooded cell with two intact neighbours (the third side is a wall too).
    const world = createWorld(3, 3, 0, { thickness: 1 });
    world.cells[idx(3, 1, 1)]!.thickness = 0;
    world.cells[idx(3, 1, 1)]!.water = 0.8;
    const left = idx(3, 0, 1);
    const right = idx(3, 2, 1);
    const up = idx(3, 1, 0);
    const down = idx(3, 1, 2);

    conductWaterStress(world);

    // All four neighbours are intact ice, so the injection splits four ways.
    const share = (0.8 * DEFAULT_WATER_CONFIG.stressConduction) / 4;
    expect(world.cells[left]!.stress).toBeCloseTo(share, 10);
    expect(world.cells[right]!.stress).toBeCloseTo(share, 10);
    expect(world.cells[up]!.stress).toBeCloseTo(share, 10);
    expect(world.cells[down]!.stress).toBeCloseTo(share, 10);
  });

  it('speedFactorAt returns 1 on dry cells and moveSpeedFactor on flooded ones', () => {
    const world = openWorld(2, 1, [[0, 0], [1, 0]]);
    expect(speedFactorAt(world, 0, 0)).toBe(1);
    world.cells[idx(2, 1, 0)]!.water = DEFAULT_WATER_CONFIG.floodDepth + 0.01;
    expect(speedFactorAt(world, 1, 0)).toBe(DEFAULT_WATER_CONFIG.moveSpeedFactor);
    // Custom config is honoured.
    const config: WaterConfig = { ...DEFAULT_WATER_CONFIG, moveSpeedFactor: 0.25 };
    expect(speedFactorAt(world, 1, 0, config)).toBe(0.25);
  });
});

describe('fuzz: water never flows uphill and volume is conserved', () => {
  it('over 500 random water injections on a generated maze', () => {
    const { world } = generateWorld(1234, { w: 21, h: 21 });
    const rng = createRng(99);

    // Precompute the open-cell list once (water only ever lives on open cells).
    const openCells: number[] = [];
    for (let i = 0; i < world.cells.length; i++) {
      if (world.cells[i]!.thickness === 0) openCells.push(i);
    }
    expect(openCells.length).toBeGreaterThan(0);

    let before = totalWater(world);
    for (let t = 0; t < 500; t++) {
      // Random injection into a random open cell.
      const target = openCells[rng.int(openCells.length)]!;
      world.cells[target]!.water += rng.next() * 0.5;

      // Conservation is measured across stepWater() only, so snapshot the
      // total *after* the injection (the injection itself adds volume).
      before = totalWater(world);

      // Snapshot the pre-tick field to check the flow invariants.
      const preWater = world.cells.map((c) => c.water);
      const preElev = world.cells.map((c) => c.elevation);

      stepWater(world);

      // Invariant 1: total volume conserved exactly (double-buffered flow).
      const after = totalWater(world);
      expect(after).toBeCloseTo(before, 10);

      // Invariant 2: no cell gains water from a neighbour that is not
      // strictly higher in elevation (water only flows downhill, through
      // open cells). A gain from equal/lower ground or through intact ice
      // is a bug. (The head check is deliberately elevation-only: the engine
      // uses live double-buffered heads, so a source that drained to another
      // neighbour earlier in the same tick can legitimately stop exceeding
      // the target's pre-tick head by the time the flow is applied.)
      for (let i = 0; i < world.cells.length; i++) {
        const gain = world.cells[i]!.water - preWater[i]!;
        if (gain <= 1e-12) continue;
        const x = i % world.w;
        const y = Math.floor(i / world.w);
        let allowed = false;
        for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) continue;
          const ni = idx(world.w, nx, ny);
          if (world.cells[ni]!.thickness !== 0) continue; // ice blocks flow
          if (preElev[ni]! > preElev[i]!) {
            allowed = true;
            break;
          }
        }
        expect(allowed, `cell ${i} gained water from non-higher ground at tick ${t}`).toBe(true);
      }

      before = after;
    }

    // Sanity: the fuzz actually moved water around.
    expect(before).toBeGreaterThan(0);
  });
});