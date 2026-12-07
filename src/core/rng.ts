/**
 * Seeded RNG for GlacierMaze core.
 *
 * Deterministic by contract: the same seed always produces the same
 * sequence, so worlds, mazes, and replay logs are reproducible.
 * Pure module — no DOM, no Date, no Math.random.
 *
 * Algorithm: mulberry32 (32-bit state, fast, good enough distribution
 * for game generation). State is a single uint32, so it serialises to
 * plain JSON for replay/debug tooling.
 */

/** Opaque handle to a seeded random source. */
export interface Rng {
  /** Next float in [0, 1), 32 bits of precision. */
  next(): number;
  /** Next integer in [min, max] inclusive. */
  range(min: number, max: number): number;
  /** Next integer in [0, n) exclusive. */
  int(n: number): number;
  /** True with probability p (p in [0, 1]). */
  chance(p: number): boolean;
  /** Fisher–Yates shuffle, in place; returns the same array. */
  shuffle<T>(items: T[]): T[];
  /** Current internal state (uint32) — for serialisation/debugging. */
  state(): number;
  /** Restore internal state (uint32). */
  setState(state: number): void;
}

/** Normalise a seed to a uint32 (handles negative/float/string-free input). */
function toSeed(seed: number): number {
  return seed >>> 0;
}

/** Create a seeded RNG from an integer seed. */
export function createRng(seed: number): Rng {
  let s = toSeed(seed);

  function next(): number {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function int(n: number): number {
    if (!Number.isInteger(n) || n <= 0) {
      throw new RangeError(`int(n) requires a positive integer, got ${n}`);
    }
    return Math.floor(next() * n);
  }

  function range(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError(`range(min, max) requires integers with max >= min, got (${min}, ${max})`);
    }
    return min + int(max - min + 1);
  }

  function chance(p: number): boolean {
    if (p < 0 || p > 1) {
      throw new RangeError(`chance(p) requires p in [0, 1], got ${p}`);
    }
    return next() < p;
  }

  function shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = int(i + 1);
      const tmp = items[i]!;
      items[i] = items[j]!;
      items[j] = tmp;
    }
    return items;
  }

  return {
    next,
    range,
    int,
    chance,
    shuffle,
    state: () => s,
    setState: (state: number) => {
      s = toSeed(state);
    },
  };
}