/**
 * Step 5: stress field tests.
 *
 * The headline assertion (per the plan): a vent at a wall raises the facing
 * cell's stress above the fracture threshold and, after the next stress tick,
 * flips cracked = true. Plus diffusion/decay/fracture invariants.
 */

import { describe, expect, it } from 'vitest';
import {
  applyVent,
  createWorld,
  generateWorld,
  idx,
  stepStress,
  DEFAULT_STRESS_CONFIG,
  type StressConfig,
} from '../src/core/index.ts';

describe('stress field', () => {
  it('vents at a wall raise the facing cell above threshold and fracture it', () => {
    // 5x5 world, all walls (thickness 1), no stress.
    const world = createWorld(5, 5, 7, { thickness: 1 });
    const wall = idx(5, 2, 2);
    expect(world.cells[wall]!.cracked).toBe(false);

    // Vent at the wall: stress must exceed the fracture threshold.
    const affected = applyVent(world, 2, 2);
    expect(world.cells[wall]!.stress).toBeGreaterThan(DEFAULT_STRESS_CONFIG.fractureThreshold);
    // The vent hit the wall plus its 4 intact neighbours.
    expect(affected).toHaveLength(5);
    expect(affected).toContain(wall);

    // Next stress tick fractures the facing cell.
    const fractured = stepStress(world);
    expect(world.cells[wall]!.cracked).toBe(true);
    expect(world.cells[wall]!.thickness).toBe(0);
    expect(fractured).toContain(wall);
  });

  it('halo stress stays below threshold so only the faced wall fractures on tick 1', () => {
    const world = createWorld(5, 5, 7, { thickness: 1 });
    applyVent(world, 2, 2);
    const fractured = stepStress(world);
    // Only the faced cell exceeded the threshold; the halo (0.35 * 1.5 = 0.525) did not.
    expect(fractured).toEqual([idx(5, 2, 2)]);
    for (const [x, y] of [[2, 1], [3, 2], [2, 3], [1, 2]] as const) {
      const c = world.cells[idx(5, x, y)]!;
      expect(c.cracked).toBe(false);
      expect(c.stress).toBeLessThanOrEqual(DEFAULT_STRESS_CONFIG.fractureThreshold);
    }
  });

  it('diffuses stress to intact neighbours and conserves total stress', () => {
    const world = createWorld(5, 5, 7, { thickness: 1 });
    const center = idx(5, 2, 2);
    world.cells[center]!.stress = 1;
    const before = world.cells.reduce((sum, c) => sum + c.stress, 0);

    stepStress(world);

    // Every intact neighbour gained stress; the source lost some.
    for (const [x, y] of [[2, 1], [3, 2], [2, 3], [1, 2]] as const) {
      expect(world.cells[idx(5, x, y)]!.stress).toBeGreaterThan(0);
    }
    expect(world.cells[center]!.stress).toBeLessThan(1);
    // Diffusion conserves stress; only the decay factor removes any.
    const after = world.cells.reduce((sum, c) => sum + c.stress, 0);
    expect(after).toBeCloseTo(before * DEFAULT_STRESS_CONFIG.decayRate, 10);
  });

  it('decays stress toward zero when nothing feeds it', () => {
    const world = createWorld(5, 5, 7, { thickness: 1 });
    world.cells[idx(5, 2, 2)]!.stress = 0.5;
    for (let t = 0; t < 200; t++) stepStress(world);
    for (const cell of world.cells) {
      expect(cell.stress).toBeLessThan(0.01);
    }
  });

  it('cracked cells conduct no stress and never fracture again', () => {
    const world = createWorld(5, 5, 7, { thickness: 1 });
    const cracked = idx(5, 2, 2);
    world.cells[cracked]!.cracked = true;
    world.cells[cracked]!.thickness = 0;
    world.cells[cracked]!.stress = 2; // absurd stress on a dead cell
    // Neighbour is intact and should receive nothing.
    const neighbour = idx(5, 2, 1);
    stepStress(world);
    expect(world.cells[neighbour]!.stress).toBe(0);
    // The cracked cell keeps its state untouched by fracture logic.
    expect(world.cells[cracked]!.cracked).toBe(true);
  });

  it('a vent on a generated maze wall fractures it and opens a new edge', () => {
    const { world } = generateWorld(42, { w: 11, h: 11 });
    // Find a wall cell adjacent to a corridor cell (a real maze wall).
    let wall = -1;
    outer: for (let y = 1; y < 10; y++) {
      for (let x = 1; x < 10; x++) {
        const i = idx(11, x, y);
        if (world.cells[i]!.thickness !== 1) continue;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const n = idx(11, x + dx, y + dy);
          if (world.cells[n]!.thickness === 0) {
            wall = i;
            break outer;
          }
        }
      }
    }
    expect(wall).toBeGreaterThan(-1);
    applyVent(world, wall % 11, Math.floor(wall / 11));
    stepStress(world);
    expect(world.cells[wall]!.cracked).toBe(true);
    expect(world.cells[wall]!.thickness).toBe(0);
  });

  it('honours a custom config (higher threshold resists a single vent)', () => {
    const config: StressConfig = { ...DEFAULT_STRESS_CONFIG, fractureThreshold: 5 };
    const world = createWorld(5, 5, 7, { thickness: 1 });
    applyVent(world, 2, 2, config);
    expect(world.cells[idx(5, 2, 2)]!.stress).toBeLessThan(5);
    const fractured = stepStress(world, config);
    expect(fractured).toHaveLength(0);
    expect(world.cells[idx(5, 2, 2)]!.cracked).toBe(false);
  });

  it('rejects invalid configs and out-of-bounds vents', () => {
    const world = createWorld(5, 5, 7, { thickness: 1 });
    expect(() => applyVent(world, 5, 0)).toThrow(RangeError);
    expect(() => applyVent(world, 0, 0, { ...DEFAULT_STRESS_CONFIG, diffusionRate: 1.5 })).toThrow(RangeError);
    expect(() => applyVent(world, 0, 0, { ...DEFAULT_STRESS_CONFIG, fractureThreshold: 0 })).toThrow(RangeError);
    expect(() => stepStress(world, { ...DEFAULT_STRESS_CONFIG, decayRate: -0.1 })).toThrow(RangeError);
  });

  it('increments the tick counter exactly once per step', () => {
    const world = createWorld(5, 5, 7, { thickness: 1 });
    expect(world.tick).toBe(0);
    stepStress(world);
    stepStress(world);
    expect(world.tick).toBe(2);
  });
});