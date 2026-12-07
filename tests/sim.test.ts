/**
 * Step 13 — CLI ghost solver tests.
 *
 * The headline assertion: 20 seeds all report solvable. Plus unit tests for
 * bfsPath, ghostInput, runGhost, parseArgs, formatResult, and main().
 */

import { describe, expect, it } from 'vitest';
import {
  bfsPath,
  formatResult,
  ghostInput,
  main,
  parseArgs,
  runGhost,
  type SimResult,
} from '../src/cli/sim.ts';
import { generateWorld, idx, startRun } from '../src/core/index.ts';

describe('bfsPath', () => {
  it('returns the full path from start to terminus on a fresh world', () => {
    const { world, start, terminus } = generateWorld(7);
    const path = bfsPath(world, start, terminus);
    expect(path).not.toBeNull();
    expect(path![0]).toBe(start);
    expect(path![path.length - 1]).toBe(terminus);
    // Every consecutive pair must be 4-adjacent and open.
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const ax = a % world.w;
      const ay = Math.floor(a / world.w);
      const bx = b % world.w;
      const by = Math.floor(b / world.w);
      expect(Math.abs(ax - bx) + Math.abs(ay - by)).toBe(1);
      expect(world.cells[b]!.thickness).toBe(0);
    }
  });

  it('returns [from] when from === goal', () => {
    const { world, start } = generateWorld(3);
    expect(bfsPath(world, start, start)).toEqual([start]);
  });

  it('returns null when the goal is sealed off', () => {
    const { world, start, terminus } = generateWorld(5);
    // Wall off the terminus: make every cell adjacent to it solid.
    const tx = terminus % world.w;
    const ty = Math.floor(terminus / world.w);
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
      const ni = idx(world.w, tx + dx, ty + dy);
      world.cells[ni]!.thickness = 1;
    }
    expect(bfsPath(world, start, terminus)).toBeNull();
  });
});

describe('ghostInput', () => {
  it('steers toward the next cell on the path (never vents)', () => {
    const state = startRun(11);
    const input = ghostInput(state);
    expect(input.vent).toBeNull();
    // The player starts at the centre of (1,1); the first move must be a
    // unit-ish direction toward an adjacent open cell.
    const len = Math.hypot(input.player.moveX, input.player.moveY);
    expect(len).toBeLessThanOrEqual(1);
    expect(len).toBeGreaterThan(0);
  });

  it('stands still in the menu state', () => {
    const input = ghostInput({
      phase: 'menu',
      world: null,
      player: null,
      calve: null,
      terminus: null,
      ticks: 0,
      vents: 0,
      score: 0,
      seed: null,
    });
    expect(input.player.moveX).toBe(0);
    expect(input.player.moveY).toBe(0);
    expect(input.vent).toBeNull();
  });
});

describe('runGhost', () => {
  it('solves 20 seeds', { timeout: 60000 }, () => {
    const results: SimResult[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      results.push(runGhost(seed, 20000));
    }
    for (const r of results) {
      expect(r.solvable, `seed ${r.seed} not solvable`).toBe(true);
      expect(r.phase).toBe('won');
      expect(r.cracksUsed).toBe(0);
      expect(r.vents).toBe(0);
      expect(r.ticks).toBeGreaterThan(0);
      expect(r.ticks).toBeLessThanOrEqual(20000);
    }
  });

  it('is deterministic: same seed => same result', () => {
    const a = runGhost(42, 20000);
    const b = runGhost(42, 20000);
    expect(a).toEqual(b);
  });

  it('reports unsolvable when maxTicks is too small', () => {
    const r = runGhost(7, 5);
    expect(r.solvable).toBe(false);
    expect(r.phase).toBe('playing');
    expect(r.ticks).toBe(5);
  });

  it('rejects invalid arguments', () => {
    expect(() => runGhost(1.5, 100)).toThrow(RangeError);
    expect(() => runGhost(1, 0)).toThrow(RangeError);
    expect(() => runGhost(1, -3)).toThrow(RangeError);
  });
});

describe('parseArgs', () => {
  it('parses --seed --bot --max-ticks', () => {
    const args = parseArgs(['--seed', '7', '--bot', 'ghost', '--max-ticks', '20000']);
    expect(args).toEqual({ seeds: [7], bot: 'ghost', maxTicks: 20000 });
  });

  it('parses --seeds with a comma list', () => {
    const args = parseArgs(['--seeds', '1,2,3']);
    expect(args.seeds).toEqual([1, 2, 3]);
    expect(args.maxTicks).toBe(20000);
  });

  it('defaults bot to ghost and max-ticks to 20000', () => {
    const args = parseArgs(['--seed', '0']);
    expect(args.bot).toBe('ghost');
    expect(args.maxTicks).toBe(20000);
  });

  it('rejects unknown bots, missing values, and bad numbers', () => {
    expect(() => parseArgs(['--seed', '1', '--bot', 'nope'])).toThrow(/unknown bot/);
    expect(() => parseArgs(['--seed'])).toThrow(/requires a value/);
    expect(() => parseArgs([])).toThrow(/required/);
    expect(() => parseArgs(['--seed', '1', '--seeds', '2'])).toThrow(/mutually exclusive/);
    expect(() => parseArgs(['--seed', '-1'])).toThrow(/non-negative/);
    expect(() => parseArgs(['--seed', '1', '--max-ticks', '0'])).toThrow(/positive/);
    expect(() => parseArgs(['--bogus'])).toThrow(/unknown argument/);
  });
});

describe('formatResult', () => {
  it('formats the single-line output', () => {
    const line = formatResult({
      seed: 7,
      solvable: true,
      ticks: 2650,
      cracksUsed: 0,
      vents: 0,
      phase: 'won',
      score: 0,
    });
    expect(line).toBe('seed=7 bot=ghost solvable=true ticks=2650 cracks-used=0 vents=0 phase=won score=0');
  });
});

describe('main', () => {
  it('returns 0 for solvable seeds and prints one line per seed', () => {
    const lines: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      lines.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = main(['--seeds', '1,2,3', '--max-ticks', '20000']);
      expect(code).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toMatch(/solvable=true/);
    }
  });

  it('returns 2 on bad arguments', () => {
    const origErr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect(main([])).toBe(2);
    } finally {
      process.stderr.write = origErr;
    }
  });
});