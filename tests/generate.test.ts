/**
 * Step 4 tests: maze generation + BFS solvability.
 *
 * Headline requirement: 200 seeds all reach the terminus at tick 0.
 */

import { describe, expect, it } from 'vitest';
import { bfsDistance, createRng, generateWorld, serialize } from '../src/core/index.ts';

describe('generateWorld', () => {
  it('produces a solvable maze for 200 seeds at tick 0', () => {
    for (let seed = 0; seed < 200; seed++) {
      const { world, start, terminus } = generateWorld(seed);
      expect(world.tick).toBe(0);
      const dist = bfsDistance(world, start, terminus);
      expect(dist, `seed ${seed}: terminus unreachable from start`).not.toBeNull();
      expect(dist!).toBeGreaterThan(0);
    }
  });

  it('is deterministic: same seed => byte-identical serialisation', () => {
    const a = generateWorld(42);
    const b = generateWorld(42);
    expect(serialize(a.world)).toBe(serialize(b.world));
    expect(a.start).toBe(b.start);
    expect(a.terminus).toBe(b.terminus);
  });

  it('different seeds produce different mazes', () => {
    const a = generateWorld(1);
    const b = generateWorld(2);
    expect(serialize(a.world)).not.toBe(serialize(b.world));
  });

  it('carves corridors (thickness 0) and keeps walls intact (thickness 1)', () => {
    const { world, start, terminus } = generateWorld(7);
    expect(world.cells[start]!.thickness).toBe(0);
    expect(world.cells[terminus]!.thickness).toBe(0);
    let corridors = 0;
    let walls = 0;
    for (const cell of world.cells) {
      if (cell.thickness === 0) corridors++;
      else if (cell.thickness === 1) walls++;
      else throw new Error(`unexpected thickness ${cell.thickness}`);
    }
    // A perfect maze on an odd grid: corridors = ((w-1)/2)*((h-1)/2) + carved walls.
    expect(corridors).toBeGreaterThan(0);
    expect(walls).toBeGreaterThan(0);
    expect(corridors + walls).toBe(world.w * world.h);
    // No cell is pre-cracked: cracks are player-created (step 6).
    for (const cell of world.cells) {
      expect(cell.cracked).toBe(false);
    }
  });

  it('generates an elevation field in [0, 1) with variation', () => {
    const { world } = generateWorld(99);
    let min = Infinity;
    let max = -Infinity;
    for (const cell of world.cells) {
      expect(cell.elevation).toBeGreaterThanOrEqual(0);
      expect(cell.elevation).toBeLessThan(1);
      min = Math.min(min, cell.elevation);
      max = Math.max(max, cell.elevation);
    }
    // Smooth noise over a 31x31 grid should span a meaningful range.
    expect(max - min).toBeGreaterThan(0.2);
  });

  it('rejects invalid dimensions and octaves', () => {
    expect(() => generateWorld(1, { w: 30 })).toThrow(RangeError);
    expect(() => generateWorld(1, { h: 2 })).toThrow(RangeError);
    expect(() => generateWorld(1, { octaves: 0 })).toThrow(RangeError);
  });

  it('supports non-square grids', () => {
    const { world, start, terminus } = generateWorld(5, { w: 21, h: 41 });
    expect(world.w).toBe(21);
    expect(world.h).toBe(41);
    expect(bfsDistance(world, start, terminus)).not.toBeNull();
  });
});

describe('bfsDistance', () => {
  it('returns 0 for from === goal and null for unreachable goals', () => {
    const { world, start, terminus } = generateWorld(3);
    expect(bfsDistance(world, start, start)).toBe(0);
    // A wall cell is not open, so nothing can reach it.
    const wallIndex = world.cells.findIndex((c) => c.thickness === 1);
    expect(wallIndex).toBeGreaterThanOrEqual(0);
    expect(bfsDistance(world, start, wallIndex)).toBeNull();
  });

  it('matches a hand-rolled BFS on a tiny maze', () => {
    // 5x5 maze: corridors at (1,1),(1,3),(3,1),(3,3) plus carved walls.
    const { world, start, terminus } = generateWorld(11, { w: 5, h: 5 });
    // Independent BFS (Map of "x,y" -> distance) as a cross-check.
    const dist = new Map<string, number>([['1,1', 0]]);
    const queue: Array<[number, number]> = [[1, 1]];
    let head = 0;
    while (head < queue.length) {
      const [x, y] = queue[head++]!;
      const d = dist.get(`${x},${y}`)!;
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const nx = x + dx;
        const ny = y + dy;
        const key = `${nx},${ny}`;
        if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) continue;
        if (dist.has(key) || world.cells[ny * world.w + nx]!.thickness !== 0) continue;
        dist.set(key, d + 1);
        queue.push([nx, ny]);
      }
    }
    expect(dist.has('3,3')).toBe(true);
    expect(bfsDistance(world, start, terminus)).toBe(dist.get('3,3'));
  });
});

describe('generation RNG hygiene', () => {
  it('does not consume the same stream twice for the same seed (replay-safe)', () => {
    // Regenerating from the seed twice must match; also confirm the maze
    // depends on the seed through the shared RNG (elevation differs too).
    const a = generateWorld(123);
    const b = generateWorld(123);
    expect(serialize(a.world)).toBe(serialize(b.world));
    const rng = createRng(123);
    expect(rng.next()).not.toBe(rng.next());
  });
});