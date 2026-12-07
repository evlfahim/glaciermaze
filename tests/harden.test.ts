/**
 * Step 19 tests: engine API hardening.
 *
 *   1. Movement intent is clamped to [-1, 1] per axis — an out-of-range
 *      magnitude behaves exactly like full deflection (never faster), and
 *      non-finite values are still rejected.
 *   2. Vent targets are validated: only an intact wall cell 4-adjacent to the
 *      player is accepted. Non-adjacent, non-wall, and out-of-bounds vents are
 *      rejected with an `invalidVent` event, inject no stress, and do not
 *      count toward the vent tally.
 *   3. deserializeGame fails fast with a CorruptSaveError ("corrupt save: ...")
 *      on malformed saves (covered in engine.test.ts; here we check the error
 *      class and message shape directly).
 *   4. The CLI errors (not coerces) on malformed --seed/--seeds entries.
 */

import { describe, expect, it } from 'vitest';
import {
  clampIntent,
  CorruptSaveError,
  createGameState,
  deserializeGame,
  idx,
  NO_INPUT,
  serializeGame,
  startRun,
  step,
  validateVentTarget,
  type EngineConfig,
  type GameState,
} from '../src/core/index.ts';
import { parseArgs } from '../src/cli/sim.ts';

const DT = 1 / 60;

/** A config with a tiny calving countdown so loss tests do not run 120 ticks. */
const FAST: EngineConfig = {
  tickDt: DT,
  crackWater: 0.25,
  winScoreMultiplier: 3,
  stress: { diffusionRate: 0.25, decayRate: 0.98, fractureThreshold: 1, ventImpulse: 1.5, ventHalo: 0.35 },
  water: { flowRate: 0.5, floodDepth: 0.25, stressConduction: 0.5, moveSpeedFactor: 0.5 },
  calve: {
    overloadThreshold: 0.5,
    calvingTicks: 3,
    escapePressure: 0.5,
    regionSize: 8,
    overloadAccumRate: 1,
    overloadTrigger: 1,
    overloadDecayRate: 0.99,
  },
};

/**
 * Build a playing state on a hand-made world (bypasses the maze generator).
 * The world is w x h, every cell intact ice except the `open` list.
 */
function handState(w: number, h: number, open: Array<[number, number]>, terminus: number): GameState {
  const state = createGameState();
  const world = {
    w,
    h,
    seed: 7,
    tick: 0,
    cells: Array.from({ length: w * h }, () => ({ thickness: 1, stress: 0, elevation: 0, water: 0, cracked: false })),
  };
  for (const [x, y] of open) {
    world.cells[idx(w, x, y)]!.thickness = 0;
  }
  state.phase = 'playing';
  state.world = world;
  state.player = { x: 0.5, y: 0.5, vx: 0, vy: 0, grip: 1 };
  state.calve = { calvings: [], meters: {} };
  state.terminus = terminus;
  state.seed = 7;
  return state;
}

describe('clampIntent', () => {
  it('clamps to [-1, 1] and passes in-range values through', () => {
    expect(clampIntent(0)).toBe(0);
    expect(clampIntent(0.5)).toBe(0.5);
    expect(clampIntent(-0.5)).toBe(-0.5);
    expect(clampIntent(1)).toBe(1);
    expect(clampIntent(-1)).toBe(-1);
    expect(clampIntent(7.3)).toBe(1);
    expect(clampIntent(-7.3)).toBe(-1);
  });
});

describe('movement intent clamping in step()', () => {
  it('an out-of-range magnitude behaves exactly like full deflection', () => {
    // A 5x1 corridor: cells (0..4, 0) open, terminus (4,0).
    const open: Array<[number, number]> = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]];
    const a = handState(5, 1, open, idx(5, 4, 0));
    const b = handState(5, 1, open, idx(5, 4, 0));
    // Run both for 30 ticks: one with moveX=1, one with moveX=1000. The
    // clamped input must produce the identical trajectory. (moveY stays 0 on
    // both sides — the clamp is per axis, so a huge moveY would not match a
    // zero moveY.)
    for (let i = 0; i < 30; i++) {
      const ra = step(a, { player: { moveX: 1, moveY: 0, grip: false }, vent: null }, FAST);
      const rb = step(b, { player: { moveX: 1000, moveY: 0, grip: false }, vent: null }, FAST);
      a.phase = ra.state.phase;
      b.phase = rb.state.phase;
      expect(rb.state.player!.x).toBeCloseTo(ra.state.player!.x, 10);
      expect(rb.state.player!.y).toBeCloseTo(ra.state.player!.y, 10);
      expect(rb.state.player!.vx).toBeCloseTo(ra.state.player!.vx, 10);
    }
  });

  it('rejects non-finite movement intent', () => {
    const state = startRun(3, FAST);
    expect(() => step(state, { player: { moveX: Infinity, moveY: 0, grip: false }, vent: null }, FAST)).toThrow(TypeError);
    expect(() => step(state, { player: { moveX: NaN, moveY: 0, grip: false }, vent: null }, FAST)).toThrow(TypeError);
  });
});

describe('validateVentTarget', () => {
  it('accepts only an intact wall cell 4-adjacent to the player', () => {
    // 5x1: (0,0) open (player), (1,0) intact wall, (2,0) open, (3,0) cracked.
    const state = handState(5, 1, [[0, 0], [2, 0]], idx(5, 4, 0));
    state.world!.cells[idx(5, 3, 0)]!.cracked = true;
    state.world!.cells[idx(5, 3, 0)]!.thickness = 0;
    const world = state.world!;
    const player = state.player!;
    expect(validateVentTarget(world, player, idx(5, 1, 0))).toBeNull(); // adjacent intact wall
    expect(validateVentTarget(world, player, idx(5, 2, 0))).toBe('not-adjacent'); // 2 cells away (adjacency is checked first)
    expect(validateVentTarget(world, player, idx(5, 3, 0))).toBe('not-adjacent'); // 3 cells away
    expect(validateVentTarget(world, player, idx(5, 0, 0))).toBe('not-adjacent'); // the player's own cell
    expect(validateVentTarget(world, player, 99)).toBe('out-of-bounds');
    expect(validateVentTarget(world, player, -1)).toBe('out-of-bounds');
  });

  it('rejects an adjacent but open (non-wall) cell as not-a-wall', () => {
    // 5x1: (0,0) open (player), (1,0) open — adjacent, but not a wall.
    const state = handState(5, 1, [[0, 0], [1, 0]], idx(5, 4, 0));
    expect(validateVentTarget(state.world!, state.player!, idx(5, 1, 0))).toBe('not-a-wall');
  });
});

describe('vent rejection in step()', () => {
  it('rejects a non-adjacent vent: no stress, no vent count, invalidVent event', () => {
    // 8x1: (0,0) open (player), (1..7,0) intact. Vent on (5,0) — far away.
    const open: Array<[number, number]> = [[0, 0]];
    const state = handState(8, 1, open, idx(8, 7, 0));
    const before = state.world!.cells.map((c) => c.stress);
    const { state: s, events } = step(state, { player: NO_INPUT.player, vent: idx(8, 5, 0) }, FAST);
    expect(s.vents).toBe(0);
    // No cell gained stress from the rejected vent.
    s.world!.cells.forEach((c, i) => {
      expect(c.stress).toBe(before[i]);
    });
    expect(events).toContainEqual({ type: 'invalidVent', cell: idx(8, 5, 0), reason: 'not-adjacent' });
  });

  it('rejects a vent on a non-wall cell (open corridor)', () => {
    // 8x1: (0,0) and (1,0) open, rest intact. Vent on the open (1,0).
    const open: Array<[number, number]> = [[0, 0], [1, 0]];
    const state = handState(8, 1, open, idx(8, 7, 0));
    const { state: s, events } = step(state, { player: NO_INPUT.player, vent: idx(8, 1, 0) }, FAST);
    expect(s.vents).toBe(0);
    expect(events).toContainEqual({ type: 'invalidVent', cell: idx(8, 1, 0), reason: 'not-a-wall' });
  });

  it('rejects an out-of-bounds vent', () => {
    const state = handState(8, 1, [[0, 0]], idx(8, 7, 0));
    const { state: s, events } = step(state, { player: NO_INPUT.player, vent: 999 }, FAST);
    expect(s.vents).toBe(0);
    expect(events).toContainEqual({ type: 'invalidVent', cell: 999, reason: 'out-of-bounds' });
  });

  it('still accepts a legal vent on the adjacent faced wall', () => {
    // 8x1: (0,0) open (player), (1,0) intact wall. Vent on (1,0).
    const open: Array<[number, number]> = [[0, 0]];
    const state = handState(8, 1, open, idx(8, 7, 0));
    const { state: s, events } = step(state, { player: NO_INPUT.player, vent: idx(8, 1, 0) }, FAST);
    expect(s.vents).toBe(1);
    expect(events.some((e) => e.type === 'invalidVent')).toBe(false);
    // The faced wall took the impulse (it fractures on this tick).
    expect(events.some((e) => e.type === 'crackOpened' && e.cell === idx(8, 1, 0))).toBe(true);
  });
});

describe('CorruptSaveError', () => {
  it('is an Error whose message starts with "corrupt save:"', () => {
    try {
      deserializeGame('{"phase":"bogus"}');
      expect.unreachable('deserializeGame should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(CorruptSaveError);
      expect(err).toBeInstanceOf(Error);
      expect((err as CorruptSaveError).message).toMatch(/^corrupt save: /);
    }
  });

  it('round-trips a valid state and rejects a truncated world', () => {
    const state = startRun(21, FAST);
    const back = deserializeGame(serializeGame(state));
    expect(serializeGame(back)).toBe(serializeGame(state));
    // Drop one cell from the world: corrupt, not repaired.
    const raw = JSON.parse(serializeGame(state)) as { world: { cells: unknown[] } };
    raw.world.cells.pop();
    expect(() => deserializeGame(JSON.stringify(raw))).toThrow(CorruptSaveError);
  });
});

describe('CLI seed parsing (error, not coerce)', () => {
  it('accepts clean integer seeds', () => {
    expect(parseArgs(['--seed', '7']).seeds).toEqual([7]);
    expect(parseArgs(['--seeds', '1,2,3']).seeds).toEqual([1, 2, 3]);
    expect(parseArgs(['--seeds', '0']).seeds).toEqual([0]);
  });

  it('errors on malformed --seeds entries instead of coercing', () => {
    expect(() => parseArgs(['--seeds', '1,,2'])).toThrow(/entry 2/);
    expect(() => parseArgs(['--seeds', '1, 2'])).toThrow(/entry 2/); // whitespace is not coerced away
    expect(() => parseArgs(['--seeds', '1,2.5'])).toThrow(/entry 2/);
    expect(() => parseArgs(['--seeds', '1,-2'])).toThrow(/entry 2/);
    expect(() => parseArgs(['--seeds', '1,1e3'])).toThrow(/entry 2/);
    expect(() => parseArgs(['--seeds', '1,0x2'])).toThrow(/entry 2/);
    expect(() => parseArgs(['--seeds', ''])).toThrow(/entry 1/);
  });

  it('errors on malformed --seed values instead of coercing', () => {
    expect(() => parseArgs(['--seed', '1.5'])).toThrow(/non-negative integer/);
    expect(() => parseArgs(['--seed', ' 1'])).toThrow(/non-negative integer/);
    expect(() => parseArgs(['--seed', '1e3'])).toThrow(/non-negative integer/);
    expect(() => parseArgs(['--seed', '0x10'])).toThrow(/non-negative integer/);
  });
});