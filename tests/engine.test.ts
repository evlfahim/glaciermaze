/**
 * Step 10 tests: the headless game state machine.
 *
 * Required assertions (per the plan):
 *   1. Win transition — moving the player onto the terminus flips the phase
 *      to 'won', emits a `won` event with the computed score, and further
 *      ticks are no-ops.
 *   2. Loss transition — a calving collapse under the player flips the phase
 *      to 'lost' with reason 'calving', and further ticks are no-ops.
 *   3. Event ordering — within a tick the events follow the fixed pipeline
 *      order: crackOpened -> cellFlooded -> calvingStarted -> regionCalved,
 *      with won/lost last.
 * Plus: menu no-op, startRun determinism, score monotonicity, vent counting,
 * and state serialisation round-trip.
 */

import { describe, expect, it } from 'vitest';
import {
  computeScore,
  CorruptSaveError,
  createGameState,
  deserializeGame,
  generateWorld,
  idx,
  NO_INPUT,
  serializeGame,
  startRun,
  step,
  type EngineConfig,
  type EngineInput,
  type GameState,
} from '../src/core/index.ts';

const DT = 1 / 60;

/** A config with a tiny calving countdown so loss tests do not run 120 ticks. */
const FAST: EngineConfig = {
  tickDt: DT,
  crackWater: 0.25,
  winScoreMultiplier: 3,
  stress: { diffusionRate: 0.25, decayRate: 0.98, fractureThreshold: 1, ventImpulse: 1.5, ventHalo: 0.35 },
  water: { flowRate: 0.5, floodDepth: 0.25, stressConduction: 0.5, moveSpeedFactor: 0.5 },
  calve: {
    // Below the fracture threshold (1) so the scripted overload stress
    // (threshold + 0.1) cannot fracture the overloaded ice away before the
    // sustained meter fills (step 16).
    overloadThreshold: 0.5,
    calvingTicks: 3,
    escapePressure: 0.5,
    regionSize: 8,
    // Fast meter so the scripted overload tests fill it in a single tick
    // (step 16: calving requires sustained over-stress; the test fixture
    // compresses the accumulation window to keep the pipeline tests short).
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

/**
 * Overload the region containing (x, y) by setting stress on every intact
 * cell of that region, so the sustained-overstress meter accumulates and the
 * next calving pass can start a countdown. `stress` defaults to just above
 * the threshold so the stress tick cannot fracture the overloaded ice away
 * before the meter fills (step 16: calving requires sustained over-stress).
 */
function overloadRegion(state: GameState, x: number, y: number, config: EngineConfig, stress: number = config.calve.overloadThreshold + 0.1): void {
  const world = state.world!;
  const s = config.calve.regionSize;
  const rx = Math.floor(x / s) * s;
  const ry = Math.floor(y / s) * s;
  for (let cy = ry; cy < Math.min(ry + s, world.h); cy++) {
    for (let cx = rx; cx < Math.min(rx + s, world.w); cx++) {
      const cell = world.cells[idx(world.w, cx, cy)]!;
      if (cell.thickness > 0 && !cell.cracked) cell.stress = stress;
    }
  }
}

/** An input moving right at full speed. */
const MOVE_RIGHT: EngineInput = { player: { moveX: 1, moveY: 0, grip: false }, vent: null };

describe('menu phase', () => {
  it('starts in the menu with no world', () => {
    const state = createGameState();
    expect(state.phase).toBe('menu');
    expect(state.world).toBeNull();
    expect(state.player).toBeNull();
    expect(state.score).toBe(0);
  });

  it('ticks are no-ops in the menu', () => {
    const state = createGameState();
    const { state: next, events } = step(state, MOVE_RIGHT, FAST);
    expect(next).toBe(state); // unchanged, same object
    expect(events).toEqual([]);
    expect(next.ticks).toBe(0);
  });

  it('startRun enters playing with a deterministic world', () => {
    const a = startRun(42, FAST);
    const b = startRun(42, FAST);
    expect(a.phase).toBe('playing');
    expect(a.world).not.toBeNull();
    expect(a.player).not.toBeNull();
    expect(a.terminus).toBe(idx(a.world!.w, a.world!.w - 2, a.world!.h - 2));
    // Same seed => identical worlds and identical player placement.
    expect(serializeGame(a)).toBe(serializeGame(b));
    // The player starts inside the start cell (1, 1).
    expect(a.player!.x).toBeCloseTo(1.5);
    expect(a.player!.y).toBeCloseTo(1.5);
  });
});

describe('win transition', () => {
  it('flips to won with a won event when the player reaches the terminus', () => {
    // A 3x1 corridor: cells (0,0), (1,0), (2,0) open; terminus is (2,0).
    const state = handState(3, 1, [[0, 0], [1, 0], [2, 0]], idx(3, 2, 0));
    expect(state.phase).toBe('playing');

    // One tick of rightward movement: the player slides from x=0.5 toward
    // the terminus cell. Keep stepping until the player's cell is the
    // terminus (movement is physics, so this takes a few ticks).
    let s = state;
    let won: { score: number } | null = null;
    for (let i = 0; i < 200 && s.phase === 'playing'; i++) {
      const result = step(s, MOVE_RIGHT, FAST);
      s = result.state;
      for (const e of result.events) {
        if (e.type === 'won') won = e;
      }
    }
    expect(s.phase).toBe('won');
    expect(won).not.toBeNull();
    expect(won!.score).toBe(s.score);
    expect(won!.score).toBeGreaterThan(0);
  });

  it('further ticks after winning are no-ops', () => {
    const state = handState(3, 1, [[0, 0], [1, 0], [2, 0]], idx(3, 2, 0));
    let s = state;
    for (let i = 0; i < 200 && s.phase === 'playing'; i++) {
      s = step(s, MOVE_RIGHT, FAST).state;
    }
    expect(s.phase).toBe('won');
    const ticks = s.ticks;
    const score = s.score;
    const { state: next, events } = step(s, MOVE_RIGHT, FAST);
    expect(next).toBe(s);
    expect(events).toEqual([]);
    expect(next.ticks).toBe(ticks);
    expect(next.score).toBe(score);
  });
});

describe('loss transition', () => {
  it('flips to lost when the player region collapses under them', () => {
    // 8x1 world, all cells open, one region (regionSize 8 covers everything).
    const open: Array<[number, number]> = [];
    for (let x = 0; x < 8; x++) open.push([x, 0]);
    const state = handState(8, 1, open, idx(8, 7, 0));
    // Keep cell (7,0) intact so the region has intact ice to overload, and
    // the player (at x=0.5) is far from it. The overload stress sits just
    // above the threshold so the stress tick cannot fracture it away before
    // the sustained meter fills (step 16).
    state.world!.cells[idx(8, 7, 0)]!.thickness = 1;
    overloadRegion(state, 0, 0, FAST); // mean intact stress 0.6 > 0.5

    // Sustained over-stress: tick until the meter crosses the trigger and the
    // calving starts, then until it collapses (calvingTicks = 3).
    let s = state;
    let started = false;
    let lost: { reason: string } | null = null;
    for (let i = 0; i < 50 && s.phase === 'playing'; i++) {
      const result = step(s, NO_INPUT, FAST);
      s = result.state;
      for (const e of result.events) {
        if (e.type === 'calvingStarted') started = true;
        if (e.type === 'lost') lost = e;
      }
    }
    expect(started).toBe(true);
    expect(s.phase).toBe('lost');
    expect(lost).not.toBeNull();
    expect(lost!.reason).toBe('calving');
  });

  it('further ticks after losing are no-ops', () => {
    const open: Array<[number, number]> = [];
    for (let x = 0; x < 8; x++) open.push([x, 0]);
    const state = handState(8, 1, open, idx(8, 7, 0));
    state.world!.cells[idx(8, 7, 0)]!.thickness = 1;
    overloadRegion(state, 0, 0, FAST);

    let s = state;
    for (let i = 0; i < 50 && s.phase === 'playing'; i++) {
      s = step(s, NO_INPUT, FAST).state;
    }
    expect(s.phase).toBe('lost');
    const ticks = s.ticks;
    const { state: next, events } = step(s, NO_INPUT, FAST);
    expect(next).toBe(s);
    expect(events).toEqual([]);
    expect(next.ticks).toBe(ticks);
  });

  it('a calving countdown alone does not lose the run (only a collapse does)', () => {
    const open: Array<[number, number]> = [];
    for (let x = 0; x < 8; x++) open.push([x, 0]);
    const state = handState(8, 1, open, idx(8, 7, 0));
    state.world!.cells[idx(8, 7, 0)]!.thickness = 1;
    overloadRegion(state, 0, 0, FAST);

    // Tick until the sustained overload triggers the calving (a few ticks at
    // the fast meter rate), then check the countdown tick: the calving has
    // started but not collapsed (calvingTicks = 3).
    let s = state;
    let started = false;
    for (let i = 0; i < 50 && !started && s.phase === 'playing'; i++) {
      const result = step(s, NO_INPUT, FAST);
      s = result.state;
      started = result.events.some((e) => e.type === 'calvingStarted');
    }
    expect(started).toBe(true);
    expect(s.phase).toBe('playing');
    const { events } = step(s, NO_INPUT, FAST);
    expect(events.some((e) => e.type === 'lost')).toBe(false);
  });
});

describe('event ordering', () => {
  it('follows the fixed pipeline order within a tick', () => {
    // A vent on intact ice fractures it (crackOpened), the fracture bleeds
    // water (cellFlooded once it exceeds floodDepth), and a scripted overload
    // emits calvingStarted in the same tick.
    //
    // World: 8x1, cell (0,0) open (player), cells (1..7,0) intact.
    // Vent on (1,0): stress 1.5 > threshold 1 => fractures this tick.
    // crackWater 0.25 with floodDepth 0.1 => the fracture water floods.
    const config: EngineConfig = { ...FAST, water: { ...FAST.water, floodDepth: 0.1 } };
    const open: Array<[number, number]> = [[0, 0]];
    const state = handState(8, 1, open, idx(8, 7, 0));
    // Overload the region so calvingStarted fires in the same tick: the
    // intact cells carry stress 0.6 (mean > 0.5). Cell (1,0) is the vent
    // target and must stay intact pre-tick, so overload around it.
    overloadRegion(state, 2, 0, config);

    const vent = idx(8, 1, 0);
    // Tick until the sustained overload triggers calvingStarted (the meter
    // fills in one tick at the fast rate). The vent fires on the first
    // tick so crackOpened/cellFlooded land in the same tick as the trigger.
    // The overload stress sits just above the threshold so the stress tick
    // cannot fracture the overloaded ice away before the meter fills.
    let s = state;
    let triggerTypes: string[] = [];
    for (let i = 0; i < 50; i++) {
      const result = step(s, { player: { moveX: 0, moveY: 0, grip: false }, vent: i === 0 ? vent : null }, config);
      s = result.state;
      const types = result.events.map((e) => e.type);
      if (types.includes('calvingStarted')) {
        triggerTypes = types;
        break;
      }
    }

    // Expected events in order: crackOpened (the vented wall), cellFlooded
    // (the fracture water exceeds floodDepth 0.1), calvingStarted (overload).
    const types = triggerTypes;
    expect(types).toContain('crackOpened');
    expect(types).toContain('cellFlooded');
    expect(types).toContain('calvingStarted');
    // Ordering: crackOpened before cellFlooded; calvingStarted after both
    // (the calving pass runs after the water pass); no won/lost yet.
    const firstCrack = types.indexOf('crackOpened');
    const firstFlood = types.indexOf('cellFlooded');
    const firstCalving = types.indexOf('calvingStarted');
    expect(firstCrack).toBeGreaterThanOrEqual(0);
    expect(firstFlood).toBeGreaterThan(firstCrack);
    expect(firstCalving).toBeGreaterThan(firstFlood);
    expect(types).not.toContain('won');
    expect(types).not.toContain('lost');
  });

  it('won/lost come last in the tick that ends the run', () => {
    const state = handState(3, 1, [[0, 0], [1, 0], [2, 0]], idx(3, 2, 0));
    let s = state;
    let lastTypes: string[] = [];
    for (let i = 0; i < 200 && s.phase === 'playing'; i++) {
      const result = step(s, MOVE_RIGHT, FAST);
      s = result.state;
      lastTypes = result.events.map((e) => e.type);
    }
    expect(s.phase).toBe('won');
    // The winning tick's stream ends with the won event.
    expect(lastTypes[lastTypes.length - 1]).toBe('won');
  });
});

describe('score', () => {
  it('decreases with ticks and vents, and a win multiplies the base', () => {
    const state = handState(3, 1, [[0, 0], [1, 0], [2, 0]], idx(3, 2, 0));
    const base = computeScore({ ...state, ticks: 0, vents: 0 }, FAST);
    expect(base).toBe(10000);
    expect(computeScore({ ...state, ticks: 100, vents: 0 }, FAST)).toBe(9000);
    expect(computeScore({ ...state, ticks: 0, vents: 10 }, FAST)).toBe(9500);
    expect(computeScore({ ...state, ticks: 100000, vents: 0 }, FAST)).toBe(0);
    expect(computeScore({ ...state, phase: 'won', ticks: 0, vents: 0 }, FAST)).toBe(30000);
  });

  it('counts vents and keeps the score consistent during a run', () => {
    const state = startRun(11, FAST);
    const w = state.world!.w;
    const px = Math.floor(state.player!.x);
    const py = Math.floor(state.player!.y);
    // Pick the first intact wall cell 4-adjacent to the start.
    const candidates = [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]];
    const vent = candidates
      .map(([x, y]) => idx(w, x, y))
      .find((i) => state.world!.cells[i]!.thickness > 0 && !state.world!.cells[i]!.cracked)!;
    const { state: s } = step(state, { player: { moveX: 0, moveY: 0, grip: false }, vent }, FAST);
    expect(s.vents).toBe(1);
    expect(s.score).toBe(computeScore(s, FAST));
    expect(s.ticks).toBe(1);
  });
});

describe('serialisation', () => {
  it('round-trips a playing state byte-identically', () => {
    const state = startRun(99, FAST);
    const json = serializeGame(state);
    const back = deserializeGame(json);
    expect(serializeGame(back)).toBe(json);
    expect(back.phase).toBe('playing');
    expect(back.seed).toBe(99);
    expect(back.terminus).toBe(state.terminus);
  });

  it('rejects malformed input with a corrupt-save error', () => {
    // Step 19: every malformed save fails fast with CorruptSaveError, whose
    // message starts with "corrupt save:".
    expect(() => deserializeGame('not json')).toThrow(CorruptSaveError);
    expect(() => deserializeGame('not json')).toThrow(/corrupt save/);
    expect(() => deserializeGame('{"phase":"bogus"}')).toThrow(CorruptSaveError);
    expect(() => deserializeGame('{"phase":"playing","ticks":"x","vents":0,"score":0}')).toThrow(CorruptSaveError);
    // A playing-phase save missing its world is corrupt, not defaulted.
    expect(() => deserializeGame('{"phase":"playing","ticks":0,"vents":0,"score":0}')).toThrow(/corrupt save/);
    // A menu save carrying a world is corrupt too.
    expect(() =>
      deserializeGame(
        JSON.stringify({ ...createGameState(), world: startRun(1).world }),
      ),
    ).toThrow(/corrupt save/);
    // A world whose cells do not match w*h is corrupt.
    const good = startRun(5);
    const broken = JSON.parse(serializeGame(good)) as Record<string, unknown>;
    broken['cells'] = [];
    broken['world'] = { ...(broken['world'] as object), cells: [] };
    expect(() => deserializeGame(JSON.stringify(broken))).toThrow(/corrupt save/);
    // A seed that disagrees with world.seed is corrupt.
    const mismatched = JSON.parse(serializeGame(good)) as Record<string, unknown>;
    mismatched['seed'] = 12345;
    expect(() => deserializeGame(JSON.stringify(mismatched))).toThrow(/corrupt save/);
  });
});