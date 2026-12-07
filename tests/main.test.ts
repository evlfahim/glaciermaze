/**
 * Step 12 tests: the pure input helpers in src/ui/main.ts.
 *
 * main.ts guards its DOM bootstrap behind `typeof document !== 'undefined'`,
 * so importing it in Vitest is safe. These tests pin the key-code -> intent
 * mapping and the vent-facing computation; the rest of main.ts is DOM wiring
 * verified by `npm run build` and the no-simulation-logic grep check.
 */

import { describe, expect, it } from 'vitest';
import { facedWallIndex, moveIntent } from '../src/ui/main.ts';
import { startRun, type GameState } from '../src/core/index.ts';

describe('moveIntent', () => {
  it('maps WASD and arrow keys to unit intents', () => {
    expect(moveIntent('KeyW')).toEqual({ x: 0, y: -1 });
    expect(moveIntent('KeyS')).toEqual({ x: 0, y: 1 });
    expect(moveIntent('KeyA')).toEqual({ x: -1, y: 0 });
    expect(moveIntent('KeyD')).toEqual({ x: 1, y: 0 });
    expect(moveIntent('ArrowUp')).toEqual({ x: 0, y: -1 });
    expect(moveIntent('ArrowDown')).toEqual({ x: 0, y: 1 });
    expect(moveIntent('ArrowLeft')).toEqual({ x: -1, y: 0 });
    expect(moveIntent('ArrowRight')).toEqual({ x: 1, y: 0 });
  });

  it('returns null for non-movement keys', () => {
    expect(moveIntent('Space')).toBeNull();
    expect(moveIntent('ShiftLeft')).toBeNull();
    expect(moveIntent('KeyE')).toBeNull();
    expect(moveIntent('KeyR')).toBeNull();
  });
});

describe('facedWallIndex', () => {
  const state: GameState = startRun(7);

  it('returns the cell one step ahead of the player along the intent', () => {
    const world = state.world!;
    const player = state.player!;
    const cx = Math.floor(player.x);
    const cy = Math.floor(player.y);
    // Interior cell: facing right must be the cell to the right.
    expect(facedWallIndex(state, { x: 1, y: 0 })).toBe(cy * world.w + cx + 1);
    expect(facedWallIndex(state, { x: -1, y: 0 })).toBe(cy * world.w + cx - 1);
    expect(facedWallIndex(state, { x: 0, y: 1 })).toBe((cy + 1) * world.w + cx);
    expect(facedWallIndex(state, { x: 0, y: -1 })).toBe((cy - 1) * world.w + cx);
  });

  it('returns null with no intent or no world', () => {
    expect(facedWallIndex(state, { x: 0, y: 0 })).toBeNull();
    const menu: GameState = { ...state, world: null, player: null };
    expect(facedWallIndex(menu, { x: 1, y: 0 })).toBeNull();
  });

  it('returns null when the faced cell is out of bounds', () => {
    const world = state.world!;
    // Place the player at the world edge and face outward.
    const edge: GameState = {
      ...state,
      player: { ...state.player!, x: 0.5, y: 0.5 },
    };
    expect(facedWallIndex(edge, { x: -1, y: 0 })).toBeNull();
    expect(facedWallIndex(edge, { x: 0, y: -1 })).toBeNull();
    const rightEdge: GameState = {
      ...state,
      player: { ...state.player!, x: world.w - 0.5, y: 0.5 },
    };
    expect(facedWallIndex(rightEdge, { x: 1, y: 0 })).toBeNull();
    void world;
  });
});