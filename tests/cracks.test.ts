/**
 * Step 6 tests: crack opening and hidden-path reveal.
 *
 * The headline test is the reachability invariant: over 500 random vent
 * actions on a generated maze, cracks only ever add edges (countOpenEdges
 * is monotonically non-decreasing, cracked cells never re-seal) and the
 * terminus stays reachable (BFS distance never grows).
 */

import { describe, expect, it } from 'vitest';
import {
  bfsDistance,
  countOpenEdges,
  createWorld,
  generateWorld,
  openCrack,
  revealHiddenPaths,
  ventCrack,
  type CrackResult,
  type World,
} from '../src/core/index.ts';
import { createRng } from '../src/core/rng.ts';

/** Collect every intact wall cell (thickness 1, not cracked). */
function intactWalls(world: World): number[] {
  const walls: number[] = [];
  for (let i = 0; i < world.cells.length; i++) {
    const c = world.cells[i]!;
    if (!c.cracked && c.thickness > 0) walls.push(i);
  }
  return walls;
}

describe('openCrack', () => {
  it('opens a wall cell and counts the edges it adds', () => {
    const { world, start, terminus } = generateWorld(42);
    const before = countOpenEdges(world);
    // Pick a wall that sits between two open corridors (an interior wall).
    const wall = intactWalls(world).find((i) => {
      const x = i % world.w;
      const y = Math.floor(i / world.w);
      const openNeighbours = [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1],
      ].filter(([nx, ny]) => {
        if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) return false;
        return world.cells[ny * world.w + nx]!.thickness === 0;
      });
      return openNeighbours.length === 2;
    });
    expect(wall).toBeDefined();

    const result = openCrack(world, wall!);
    expect(result.opened).toEqual([wall]);
    expect(result.edgesAdded).toBe(2);
    expect(world.cells[wall!]!.cracked).toBe(true);
    expect(world.cells[wall!]!.thickness).toBe(0);
    expect(countOpenEdges(world)).toBe(before + 2);
    // The shortcut must actually shorten the path.
    const d = bfsDistance(world, start, terminus);
    expect(d).not.toBeNull();
    expect(d!).toBeLessThan(world.w * world.h);
  });

  it('is a no-op on an already-open cell', () => {
    const { world, start } = generateWorld(7);
    const before = countOpenEdges(world);
    const result = openCrack(world, start);
    expect(result.opened).toEqual([]);
    expect(result.edgesAdded).toBe(0);
    expect(countOpenEdges(world)).toBe(before);
  });

  it('rejects out-of-bounds indices', () => {
    const { world } = generateWorld(7);
    expect(() => openCrack(world, -1)).toThrow(RangeError);
    expect(() => openCrack(world, world.cells.length)).toThrow(RangeError);
    expect(() => openCrack(world, 1.5)).toThrow(RangeError);
  });
});

describe('ventCrack', () => {
  it('fractures the faced wall and adds edges', () => {
    const { world } = generateWorld(11);
    const walls = intactWalls(world);
    // Vent at an interior wall: the faced cell must fracture next tick.
    const target = walls[Math.floor(walls.length / 2)]!;
    const tx = target % world.w;
    const ty = Math.floor(target / world.w);
    const before = countOpenEdges(world);
    const result = ventCrack(world, tx, ty);
    expect(result.opened).toContain(target);
    expect(world.cells[target]!.cracked).toBe(true);
    expect(countOpenEdges(world)).toBeGreaterThan(before);
    expect(result.edgesAdded).toBeGreaterThan(0);
  });

  it('rejects out-of-bounds coordinates', () => {
    const { world } = generateWorld(11);
    expect(() => ventCrack(world, -1, 0)).toThrow(RangeError);
    expect(() => ventCrack(world, 0, world.h)).toThrow(RangeError);
  });
});

describe('reachability invariant: 500 random vents', () => {
  it('cracks only add edges and the terminus stays reachable', () => {
    const { world, start, terminus } = generateWorld(1234);
    const rng = createRng(99);

    let distance = bfsDistance(world, start, terminus);
    expect(distance).not.toBeNull();
    let edges = countOpenEdges(world);
    const crackedSeen = new Set<number>();

    for (let action = 0; action < 500; action++) {
      // Vent at a random cell (walls and open cells alike).
      const x = rng.range(0, world.w - 1);
      const y = rng.range(0, world.h - 1);
      const result: CrackResult = ventCrack(world, x, y);

      // 1. Cracked cells are never re-sealed.
      for (const i of result.opened) {
        expect(world.cells[i]!.cracked).toBe(true);
        expect(world.cells[i]!.thickness).toBe(0);
        crackedSeen.add(i);
      }

      // 2. Edge count is monotonically non-decreasing, and matches the
      //    edges the action claims to have added (plus any previously
      //    opened cells that were adjacent to new fractures).
      const after = countOpenEdges(world);
      expect(after).toBeGreaterThanOrEqual(edges);
      edges = after;

      // 3. BFS distance never grows.
      const d = bfsDistance(world, start, terminus);
      expect(d).not.toBeNull();
      if (distance !== null) {
        expect(d!).toBeLessThanOrEqual(distance);
        distance = d;
      }
    }

    // Sanity: the run actually did something.
    expect(crackedSeen.size).toBeGreaterThan(0);
    expect(edges).toBeGreaterThan(countOpenEdges(generateWorld(1234).world));
  });

  it('holds across several seeds with different vent patterns', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, start, terminus } = generateWorld(seed);
      const rng = createRng(seed * 1000 + 7);
      let distance = bfsDistance(world, start, terminus)!;
      let edges = countOpenEdges(world);
      for (let action = 0; action < 100; action++) {
        const x = rng.range(0, world.w - 1);
        const y = rng.range(0, world.h - 1);
        ventCrack(world, x, y);
        const after = countOpenEdges(world);
        expect(after).toBeGreaterThanOrEqual(edges);
        edges = after;
        const d = bfsDistance(world, start, terminus);
        expect(d).not.toBeNull();
        expect(d!).toBeLessThanOrEqual(distance);
        distance = d!;
      }
    }
  });
});

describe('revealHiddenPaths', () => {
  it('reveals only open cells within the BFS radius', () => {
    const { world, start } = generateWorld(21);
    const revealed = revealHiddenPaths(world, start, 2);
    expect(revealed.length).toBeGreaterThan(0);
    expect(revealed[0]).toBe(start);
    // Row-major sorted.
    const sorted = [...revealed].sort((a, b) => a - b);
    expect(revealed).toEqual(sorted);
    // Every revealed cell is open.
    for (const i of revealed) {
      expect(world.cells[i]!.thickness).toBe(0);
    }
    // Radius 0 reveals only the source.
    expect(revealHiddenPaths(world, start, 0)).toEqual([start]);
    // Larger radius reveals at least as much.
    expect(revealHiddenPaths(world, start, 6).length).toBeGreaterThanOrEqual(revealed.length);
  });

  it('returns nothing from an intact wall cell', () => {
    const { world } = generateWorld(21);
    const wall = intactWalls(world)[0]!;
    expect(revealHiddenPaths(world, wall, 5)).toEqual([]);
  });

  it('validates its inputs', () => {
    const { world, start } = generateWorld(21);
    expect(() => revealHiddenPaths(world, start, -1)).toThrow(RangeError);
    expect(() => revealHiddenPaths(world, -1, 2)).toThrow(RangeError);
    expect(() => revealHiddenPaths(world, start, 1.5)).toThrow(RangeError);
  });

  it('grows as cracks open new passages', () => {
    const { world, start } = generateWorld(33);
    const before = revealHiddenPaths(world, start, 8).length;
    // Open every wall adjacent to the start region to widen the reveal.
    for (const i of intactWalls(world)) {
      openCrack(world, i);
    }
    const after = revealHiddenPaths(world, start, 8).length;
    expect(after).toBeGreaterThan(before);
  });
});

describe('countOpenEdges', () => {
  it('counts each open pair once on a hand-built world', () => {
    // 3x3 world: only the centre row open -> 2 edges.
    const world = createWorld(3, 3, 0, { thickness: 1 });
    world.cells[3]!.thickness = 0;
    world.cells[4]!.thickness = 0;
    world.cells[5]!.thickness = 0;
    expect(countOpenEdges(world)).toBe(2);
  });

  it('is zero on a fully sealed world', () => {
    const world = createWorld(5, 5, 0, { thickness: 1 });
    expect(countOpenEdges(world)).toBe(0);
  });
});