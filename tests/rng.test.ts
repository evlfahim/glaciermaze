import { describe, expect, it } from 'vitest';
import { createRng } from '../src/core/rng.ts';

describe('seeded RNG (mulberry32)', () => {
  it('identical seeds produce identical 1000-value sequences', () => {
    const a = createRng(42);
    const b = createRng(42);
    const seqA: number[] = [];
    const seqB: number[] = [];
    for (let i = 0; i < 1000; i++) {
      seqA.push(a.next());
      seqB.push(b.next());
    }
    expect(seqA).toEqual(seqB);
    // Sanity: values are floats in [0, 1) and not all identical.
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(new Set(seqA).size).toBeGreaterThan(990);
  });

  it('different seeds diverge', () => {
    const a = createRng(1);
    const b = createRng(2);
    let firstDivergence = -1;
    for (let i = 0; i < 1000; i++) {
      const va = a.next();
      const vb = b.next();
      if (va !== vb && firstDivergence === -1) firstDivergence = i;
    }
    expect(firstDivergence).toBeGreaterThanOrEqual(0);
    expect(firstDivergence).toBeLessThan(10); // should diverge almost immediately
  });

  it('range() stays within inclusive bounds and covers the band', () => {
    const rng = createRng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 5000; i++) {
      const v = rng.range(3, 8);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(8);
      expect(Number.isInteger(v)).toBe(true);
      seen.add(v);
    }
    expect(seen.size).toBe(6); // every value in [3, 8] appears
  });

  it('shuffle() is a permutation and deterministic per seed', () => {
    const src = Array.from({ length: 50 }, (_, i) => i);
    const a = createRng(99);
    const b = createRng(99);
    const listA = a.shuffle([...src]);
    const listB = b.shuffle([...src]);
    expect(listA).toEqual(listB);
    expect([...listA].sort((x, y) => x - y)).toEqual(src); // still a permutation
    expect(listA).not.toEqual(src); // overwhelmingly unlikely to be identity
  });

  it('state() round-trips so a run can be resumed', () => {
    const rng = createRng(123);
    for (let i = 0; i < 100; i++) rng.next();
    const saved = rng.state();
    const future: number[] = [];
    for (let i = 0; i < 100; i++) future.push(rng.next());

    const resumed = createRng(0);
    resumed.setState(saved);
    for (let i = 0; i < 100; i++) {
      expect(resumed.next()).toBe(future[i]);
    }
  });

  it('rejects invalid arguments', () => {
    const rng = createRng(5);
    expect(() => rng.int(0)).toThrow(RangeError);
    expect(() => rng.int(2.5)).toThrow(RangeError);
    expect(() => rng.range(5, 1)).toThrow(RangeError);
    expect(() => rng.chance(1.5)).toThrow(RangeError);
  });
});