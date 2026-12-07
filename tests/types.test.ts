import { describe, expect, it } from 'vitest';
import {
  createCell,
  createWorld,
  deserialize,
  idx,
  inBounds,
  serialize,
  MODEL_VERSION,
  type Cell,
  type World,
} from '../src/core/index.ts';

/** Build a non-trivial world with varied cell values (no RNG needed). */
function sampleWorld(): World {
  const world = createWorld(5, 4, 12345);
  for (let y = 0; y < world.h; y++) {
    for (let x = 0; x < world.w; x++) {
      const i = idx(world.w, x, y);
      world.cells[i] = createCell({
        thickness: 0.5 + ((x * 7 + y * 3) % 10) / 10,
        stress: ((x + y) % 5) * 0.25,
        elevation: (x * x + y * y) % 13,
        water: ((x * y) % 4) * 0.125,
        cracked: (x + y) % 3 === 0,
      });
    }
  }
  world.tick = 42;
  return world;
}

describe('data model', () => {
  it('createWorld fills a w*h grid with uniform cells', () => {
    const world = createWorld(7, 3, 99);
    expect(world.w).toBe(7);
    expect(world.h).toBe(3);
    expect(world.cells).toHaveLength(21);
    expect(world.seed).toBe(99);
    expect(world.tick).toBe(0);
    for (const cell of world.cells) {
      expect(cell).toEqual({ thickness: 1, stress: 0, elevation: 0, water: 0, cracked: false });
    }
  });

  it('createWorld rejects invalid dimensions', () => {
    expect(() => createWorld(0, 5, 1)).toThrow(RangeError);
    expect(() => createWorld(5, -1, 1)).toThrow(RangeError);
    expect(() => createWorld(2.5, 3, 1)).toThrow(RangeError);
  });

  it('idx and inBounds agree on grid geometry', () => {
    const world = createWorld(4, 3, 1);
    expect(idx(4, 2, 1)).toBe(6);
    expect(inBounds(world, 0, 0)).toBe(true);
    expect(inBounds(world, 3, 2)).toBe(true);
    expect(inBounds(world, 4, 0)).toBe(false);
    expect(inBounds(world, 0, 3)).toBe(false);
    expect(inBounds(world, -1, 0)).toBe(false);
  });

  it('round-trips JSON-in/JSON-out byte-identically', () => {
    const world = sampleWorld();
    const jsonIn = serialize(world);
    const restored = deserialize(jsonIn);
    const jsonOut = serialize(restored);
    // Byte-identical: same string, same length.
    expect(jsonOut).toBe(jsonIn);
    expect(jsonOut.length).toBe(jsonIn.length);
    // And the restored world deep-equals the original.
    expect(restored).toEqual(world);
  });

  it('round-trip is byte-identical across many mutated worlds', () => {
    for (let tick = 0; tick < 20; tick++) {
      const world = sampleWorld();
      world.tick = tick;
      // Mutate a few cells to stress the serialiser.
      world.cells[idx(world.w, 1, 1)].stress = 1.75;
      world.cells[idx(world.w, 4, 3)].cracked = true;
      world.cells[idx(world.w, 0, 2)].water = 0.375;
      const json = serialize(world);
      expect(serialize(deserialize(json))).toBe(json);
      expect(deserialize(json)).toEqual(world);
    }
  });

  it('serialise output is deterministic regardless of cell key insertion order', () => {
    const a: Cell = { thickness: 1, stress: 0.5, elevation: 2, water: 0.25, cracked: false };
    // Same values, different property insertion order:
    const b: Cell = { cracked: false, water: 0.25, elevation: 2, stress: 0.5, thickness: 1 };
    const worldA: World = { w: 1, h: 1, cells: [a], seed: 7, tick: 0 };
    const worldB: World = { w: 1, h: 1, cells: [b], seed: 7, tick: 0 };
    expect(serialize(worldA)).toBe(serialize(worldB));
  });

  it('deserialize rejects malformed input', () => {
    expect(() => deserialize('not json')).toThrow(TypeError);
    expect(() => deserialize('null')).toThrow(TypeError);
    expect(() => deserialize('[]')).toThrow(TypeError);

    const good = serialize(sampleWorld());
    const env = JSON.parse(good) as Record<string, unknown>;

    // Wrong version.
    expect(() => deserialize(JSON.stringify({ ...env, v: MODEL_VERSION + 1 }))).toThrow(RangeError);
    // Cell count mismatch.
    expect(() => deserialize(JSON.stringify({ ...env, cells: [] }))).toThrow(RangeError);
    // Non-finite cell value.
    const badCell = JSON.parse(good) as { cells: Record<string, unknown>[] };
    badCell.cells[3] = { ...badCell.cells[3], stress: 'high' };
    expect(() => deserialize(JSON.stringify(badCell))).toThrow(TypeError);
    // Non-boolean cracked.
    const badCracked = JSON.parse(good) as { cells: Record<string, unknown>[] };
    badCracked.cells[0] = { ...badCracked.cells[0], cracked: 'yes' };
    expect(() => deserialize(JSON.stringify(badCracked))).toThrow(TypeError);
  });

  it('serialised envelope carries version, dimensions, seed and tick', () => {
    const world = sampleWorld();
    const env = JSON.parse(serialize(world)) as Record<string, unknown>;
    expect(env['v']).toBe(MODEL_VERSION);
    expect(env['w']).toBe(world.w);
    expect(env['h']).toBe(world.h);
    expect(env['seed']).toBe(world.seed);
    expect(env['tick']).toBe(world.tick);
    expect(env['cells']).toHaveLength(world.w * world.h);
  });
});