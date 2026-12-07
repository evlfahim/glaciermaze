/**
 * Step 7 tests: player movement with ice momentum.
 *
 * Required assertions:
 *   1. Slide distance after release: with no input, the player keeps
 *      sliding for many ticks and covers a meaningful distance (the ice
 *      momentum feel), and the slide is strictly longer than it would be
 *      at full grip.
 *   2. Zero wall penetration over 2000 ticks: a random-input fuzz on a
 *      generated maze never lets the player's circle overlap uncracked ice.
 */
import { describe, expect, it } from 'vitest';
import {
  createPlayer,
  createRng,
  createWorld,
  DEFAULT_PLAYER_CONFIG,
  generateWorld,
  isSolidIce,
  overlapsSolidIce,
  playerCellIndex,
  stepPlayer,
  type PlayerConfig,
  type PlayerInput,
} from '../src/core/index.ts';

const DT = 1 / 60;

/** Build a world where only the given cells are open (thickness 0). */
function openWorld(w: number, h: number, open: Array<[number, number]>) {
  const world = createWorld(w, h, 0, { thickness: 1 });
  for (const [x, y] of open) {
    world.cells[y * w + x]!.thickness = 0;
  }
  return world;
}

describe('isSolidIce', () => {
  it('treats only intact, uncracked ice as solid', () => {
    const world = createWorld(1, 1, 0, { thickness: 1 });
    expect(isSolidIce(world, 0)).toBe(true);
    world.cells[0]!.cracked = true; // cracked but still thick: not solid
    expect(isSolidIce(world, 0)).toBe(false);
    world.cells[0]!.cracked = false;
    world.cells[0]!.thickness = 0; // carved corridor: not solid
    expect(isSolidIce(world, 0)).toBe(false);
  });
});

describe('slide distance after release', () => {
  it('slides a meaningful distance on low-friction ice after input stops', () => {
    // A long open corridor: 15 cells wide, player starts at the left edge.
    const world = openWorld(15, 3, Array.from({ length: 15 }, (_, x) => [x, 1] as [number, number]));
    const player = createPlayer(0.5, 1.5);

    // Accelerate right for 1 second.
    const push: PlayerInput = { moveX: 1, moveY: 0, grip: false };
    for (let t = 0; t < 60; t++) stepPlayer(world, player, push, DT);
    const releaseX = player.x;
    expect(player.vx).toBeGreaterThan(0);

    // Release: no input at all. The player must keep sliding.
    const coast: PlayerInput = { moveX: 0, moveY: 0, grip: false };
    let ticksAfterRelease = 0;
    while (Math.hypot(player.vx, player.vy) > 0 && ticksAfterRelease < 600) {
      stepPlayer(world, player, coast, DT);
      ticksAfterRelease++;
    }
    const slideDistance = player.x - releaseX;

    // Ice momentum: the slide lasts well over a second and covers > 1 cell.
    expect(ticksAfterRelease).toBeGreaterThan(60);
    expect(slideDistance).toBeGreaterThan(1);
    // Sanity: the player stayed inside the corridor and never hit a wall.
    expect(player.x).toBeLessThan(15);
  });

  it('slides strictly less at full grip than on bare ice', () => {
    const slideConfig: PlayerConfig = { ...DEFAULT_PLAYER_CONFIG };
    const gripConfig: PlayerConfig = { ...DEFAULT_PLAYER_CONFIG, slideFriction: DEFAULT_PLAYER_CONFIG.gripFriction };

    function coastDistance(config: PlayerConfig): number {
      const world = openWorld(40, 3, Array.from({ length: 40 }, (_, x) => [x, 1] as [number, number]));
      const player = createPlayer(0.5, 1.5);
      const push: PlayerInput = { moveX: 1, moveY: 0, grip: false };
      for (let t = 0; t < 60; t++) stepPlayer(world, player, push, DT, config);
      const start = player.x;
      const coast: PlayerInput = { moveX: 0, moveY: 0, grip: false };
      let ticks = 0;
      while (Math.hypot(player.vx, player.vy) > 0 && ticks < 600) {
        stepPlayer(world, player, coast, DT, config);
        ticks++;
      }
      return player.x - start;
    }

    const slide = coastDistance(slideConfig);
    const grip = coastDistance(gripConfig);
    expect(slide).toBeGreaterThan(grip);
    expect(grip).toBeLessThan(0.5); // gripping stops the slide almost at once
  });

  it('grip meter drains while gripping and regenerates after release', () => {
    const world = openWorld(9, 3, Array.from({ length: 9 }, (_, x) => [x, 1] as [number, number]));
    const player = createPlayer(0.5, 1.5);
    const gripInput: PlayerInput = { moveX: 0, moveY: 0, grip: true };
    for (let t = 0; t < 60; t++) stepPlayer(world, player, gripInput, DT);
    expect(player.grip).toBeCloseTo(1 - DEFAULT_PLAYER_CONFIG.gripDrainRate, 5);
    const drained = player.grip;
    const idle: PlayerInput = { moveX: 0, moveY: 0, grip: false };
    for (let t = 0; t < 60; t++) stepPlayer(world, player, idle, DT);
    expect(player.grip).toBeGreaterThan(drained);
    expect(player.grip).toBeLessThanOrEqual(1);
  });
});

describe('zero wall penetration over 2000 ticks', () => {
  it('never overlaps uncracked ice under random input on a generated maze', () => {
    const { world, start } = generateWorld(11, { w: 31, h: 31 });
    const sx = start % world.w;
    const sy = Math.floor(start / world.w);
    const player = createPlayer(sx + 0.5, sy + 0.5);
    const rng = createRng(4242);
    const radius = DEFAULT_PLAYER_CONFIG.radius;
    let input: PlayerInput = { moveX: 0, moveY: 0, grip: false };

    for (let t = 0; t < 2000; t++) {
      // Random-ish input every 20 ticks, grip toggled occasionally.
      if (t % 20 === 0) {
        const angle = rng.next() * Math.PI * 2;
        input = {
          moveX: Math.cos(angle),
          moveY: Math.sin(angle),
          grip: rng.next() < 0.25,
        };
      }
      stepPlayer(world, player, input, DT);

      // Hard invariant: the player's circle never overlaps solid ice.
      expect(overlapsSolidIce(world, player.x, player.y, radius)).toBe(false);
      // And the player never leaves the grid.
      expect(player.x).toBeGreaterThanOrEqual(0);
      expect(player.x).toBeLessThanOrEqual(world.w);
      expect(player.y).toBeGreaterThanOrEqual(0);
      expect(player.y).toBeLessThanOrEqual(world.h);
      expect(Number.isFinite(player.vx)).toBe(true);
      expect(Number.isFinite(player.vy)).toBe(true);
    }
  });

  it('never penetrates a wall while ramming it at full speed', () => {
    // Player in an open pocket, firing straight into a solid wall.
    const world = openWorld(9, 3, Array.from({ length: 5 }, (_, x) => [x, 1] as [number, number]));
    const player = createPlayer(0.5, 1.5);
    const ram: PlayerInput = { moveX: 1, moveY: 0, grip: false };
    const radius = DEFAULT_PLAYER_CONFIG.radius;
    for (let t = 0; t < 2000; t++) {
      stepPlayer(world, player, ram, DT);
      expect(overlapsSolidIce(world, player.x, player.y, radius)).toBe(false);
      // The wall cell at x=5 spans [5,6]: the player's right edge must stay
      // at or left of the wall's near face (x = 5), never inside it.
      expect(player.x + radius).toBeLessThanOrEqual(5 + 1e-9);
    }
  });

  it('slides along a wall instead of sticking', () => {
    // Open corridor below a solid wall; pushing right+up must slide right.
    const world = openWorld(9, 3, Array.from({ length: 9 }, (_, x) => [x, 1] as [number, number]));
    const player = createPlayer(0.5, 1.5);
    const input: PlayerInput = { moveX: 1, moveY: -1, grip: false };
    for (let t = 0; t < 120; t++) stepPlayer(world, player, input, DT);
    expect(player.x).toBeGreaterThan(2); // slid along the wall
    expect(player.y).toBeCloseTo(1 + DEFAULT_PLAYER_CONFIG.radius, 5); // pinned against it
    expect(overlapsSolidIce(world, player.x, player.y, DEFAULT_PLAYER_CONFIG.radius)).toBe(false);
  });
});

describe('input and state validation', () => {
  it('rejects bad dt, bad input, and out-of-range grip', () => {
    const world = openWorld(5, 3, [[2, 1]]);
    const player = createPlayer(2.5, 1.5);
    const ok: PlayerInput = { moveX: 0, moveY: 0, grip: false };
    expect(() => stepPlayer(world, player, ok, 0)).toThrow(RangeError);
    expect(() => stepPlayer(world, player, ok, -1)).toThrow(RangeError);
    expect(() => stepPlayer(world, player, { moveX: NaN, moveY: 0, grip: false }, DT)).toThrow(TypeError);
    expect(() => stepPlayer(world, player, { moveX: 0, moveY: 0, grip: 'yes' as unknown as boolean }, DT)).toThrow(TypeError);
    player.grip = 1.5;
    expect(() => stepPlayer(world, player, ok, DT)).toThrow(RangeError);
  });

  it('normalises diagonal input so diagonals are not faster', () => {
    // Fully open world so neither player collides and the comparison isolates
    // acceleration normalisation (a corridor would zero the diagonal's vy).
    const world = openWorld(21, 21, Array.from({ length: 21 * 21 }, (_, i) => [i % 21, Math.floor(i / 21)] as [number, number]));
    const straight = createPlayer(0.5, 0.5);
    const diagonal = createPlayer(0.5, 0.5);
    const right: PlayerInput = { moveX: 1, moveY: 0, grip: false };
    const diag: PlayerInput = { moveX: 1, moveY: 1, grip: false };
    for (let t = 0; t < 60; t++) {
      stepPlayer(world, straight, right, DT);
      stepPlayer(world, diagonal, diag, DT);
    }
    expect(Math.hypot(straight.vx, straight.vy)).toBeCloseTo(Math.hypot(diagonal.vx, diagonal.vy), 9);
  });

  it('playerCellIndex maps the centre to the containing cell', () => {
    const world = openWorld(5, 5, [[2, 2]]);
    const player = createPlayer(2.5, 2.5);
    expect(playerCellIndex(world, player)).toBe(2 * 5 + 2);
  });
});