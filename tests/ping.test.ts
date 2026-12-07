/**
 * Step 18 tests: the seismic ping is a short-range readout.
 *
 * The ping is a radius-limited stress window around the player (the core
 * computation lives in src/core/ping.ts, the draw in src/ui/render.ts):
 *
 *   1. stressWindow reports only cells inside the radius window — a stressed
 *      cell far from the source is never reported, even with a huge radius
 *      mismatch (the window is genuinely local).
 *   2. The renderer's heatmap overlays are clipped to the window: with the
 *      same stressed world, turning the ping on draws overlays only near the
 *      player, and the overlay count grows with the radius but never covers
 *      the whole map.
 *   3. The window follows the player: moving the player moves the readout.
 */

import { describe, expect, it } from 'vitest';
import { stressWindow, PING_RADIUS } from '../src/core/ping.ts';
import { startRun, step, NO_INPUT, type GameState } from '../src/core/engine.ts';
import { idx } from '../src/core/types.ts';
import { renderGame, type RenderContext, type RenderOptions } from '../src/ui/render.ts';

/** A RenderContext that records fillRect calls (method + args + fillStyle). */
class RecordingContext implements RenderContext {
  readonly calls: { method: string; args: unknown[] }[] = [];
  private _fillStyle = '#000';
  private _strokeStyle = '#000';
  private _lineWidth = 1;
  private _globalAlpha = 1;
  private _font = '10px sans-serif';
  private _textAlign = 'start';

  private record(method: string, args: unknown[]): void {
    this.calls.push({ method, args });
  }

  save(): void { this.record('save', []); }
  restore(): void { this.record('restore', []); }
  translate(x: number, y: number): void { this.record('translate', [x, y]); }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.record('fillRect', [x, y, w, h, this._fillStyle, this._globalAlpha]);
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.record('strokeRect', [x, y, w, h, this._strokeStyle, this._lineWidth, this._globalAlpha]);
  }
  beginPath(): void { this.record('beginPath', []); }
  moveTo(x: number, y: number): void { this.record('moveTo', [x, y]); }
  lineTo(x: number, y: number): void { this.record('lineTo', [x, y]); }
  closePath(): void { this.record('closePath', []); }
  arc(x: number, y: number, r: number, a: number, b: number): void {
    this.record('arc', [x, y, r, a, b, this._strokeStyle, this._lineWidth, this._globalAlpha]);
  }
  stroke(): void { this.record('stroke', []); }
  fill(): void { this.record('fill', []); }
  fillText(text: string, x: number, y: number): void {
    this.record('fillText', [text, x, y, this._fillStyle, this._font, this._textAlign, this._globalAlpha]);
  }

  get fillStyle(): string { return this._fillStyle; }
  set fillStyle(v: string) { this._fillStyle = v; }
  get strokeStyle(): string { return this._strokeStyle; }
  set strokeStyle(v: string) { this._strokeStyle = v; }
  get lineWidth(): number { return this._lineWidth; }
  set lineWidth(v: number) { this._lineWidth = v; }
  get globalAlpha(): number { return this._globalAlpha; }
  set globalAlpha(v: number) { this._globalAlpha = v; }
  get font(): string { return this._font; }
  set font(v: string) { this._font = v; }
  get textAlign(): string { return this._textAlign; }
  set textAlign(v: string) { this._textAlign = v; }
}

/** A fixed playing state: seed 7, a few ticks in. */
function fixedState(): GameState {
  let state = startRun(7);
  for (let i = 0; i < 30; i++) {
    state = step(state, NO_INPUT).state;
  }
  return state;
}

/** Stress every intact cell of the world (test fixture, not simulation). */
function stressAllIntact(state: GameState): void {
  for (const cell of state.world!.cells) {
    if (cell.thickness > 0 && !cell.cracked) cell.stress = 0.6;
  }
}

describe('stressWindow (core)', () => {
  it('reports only stressed intact cells inside the radius window', () => {
    const state = fixedState();
    const world = state.world!;
    const player = state.player!;
    const sx = Math.floor(player.x);
    const sy = Math.floor(player.y);
    stressAllIntact(state);

    const readings = stressWindow(world, sx, sy, PING_RADIUS);
    expect(readings.length).toBeGreaterThan(0);
    for (const { cell, stress } of readings) {
      const cx = cell % world.w;
      const cy = Math.floor(cell / world.w);
      const dx = cx - sx;
      const dy = cy - sy;
      expect(dx * dx + dy * dy).toBeLessThanOrEqual(PING_RADIUS * PING_RADIUS);
      expect(stress).toBeGreaterThan(0);
      // Only intact cells carry stress readings.
      expect(world.cells[cell]!.thickness).toBeGreaterThan(0);
    }
    // Row-major sorted.
    const cells = readings.map((r) => r.cell);
    expect(cells).toEqual([...cells].sort((a, b) => a - b));
  });

  it('never reports cells outside the window, even when they are stressed', () => {
    const state = fixedState();
    const world = state.world!;
    const player = state.player!;
    const sx = Math.floor(player.x);
    const sy = Math.floor(player.y);
    stressAllIntact(state);

    const readings = stressWindow(world, sx, sy, 3);
    for (const { cell } of readings) {
      const cx = cell % world.w;
      const cy = Math.floor(cell / world.w);
      const dx = cx - sx;
      const dy = cy - sy;
      expect(dx * dx + dy * dy).toBeLessThanOrEqual(9);
    }
    // A tiny window is strictly smaller than the default window.
    expect(readings.length).toBeLessThan(stressWindow(world, sx, sy, PING_RADIUS).length);
    // The window is a strict subset of the map: not every stressed cell shows.
    const intactCount = world.cells.filter((c) => c.thickness > 0 && !c.cracked).length;
    expect(readings.length).toBeLessThan(intactCount);
  });

  it('follows the player: moving the source moves the window', () => {
    const state = fixedState();
    const world = state.world!;
    const player = state.player!;
    stressAllIntact(state);

    const here = stressWindow(world, Math.floor(player.x), Math.floor(player.y), 2);
    // Pick a source cell far from the player and stress it too.
    const farX = world.w - 2;
    const farY = world.h - 2;
    const far = stressWindow(world, farX, farY, 2);
    // The two windows share no cells (the world is 31x31; corners are far).
    const hereSet = new Set(here.map((r) => r.cell));
    for (const r of far) {
      expect(hereSet.has(r.cell)).toBe(false);
    }
    // And the far window is centred on the far cell, not the player.
    expect(far.length).toBeGreaterThan(0);
    for (const { cell } of far) {
      const cx = cell % world.w;
      const cy = Math.floor(cell / world.w);
      expect(Math.abs(cx - farX) + Math.abs(cy - farY)).toBeLessThanOrEqual(2);
    }
  });

  it('rejects invalid inputs', () => {
    const state = fixedState();
    const world = state.world!;
    expect(() => stressWindow(world, 0, 0, 0)).toThrow(RangeError);
    expect(() => stressWindow(world, 0, 0, -1)).toThrow(RangeError);
    expect(() => stressWindow(world, world.w, 0, 3)).toThrow(RangeError);
  });
});

describe('ping rendering (short-range, not global)', () => {
  function options(showStress: boolean, pingRadius?: number): RenderOptions {
    return {
      cellSize: 20,
      viewport: { width: 620, height: 620 },
      showStress,
      ...(pingRadius !== undefined ? { pingRadius } : {}),
      camera: null,
    };
  }

  /** Red heatmap overlay fills (the ping's draw signature). */
  function overlays(ctx: RecordingContext): { method: string; args: unknown[] }[] {
    return ctx.calls.filter(
      (c) => c.method === 'fillRect' && c.args[4] === 'rgb(255, 64, 32)',
    );
  }

  it('draws heatmap overlays only inside the radius window around the player', () => {
    const state = fixedState();
    const world = state.world!;
    const player = state.player!;
    stressAllIntact(state);

    const ctx = new RecordingContext();
    renderGame(ctx, state, options(true, 4));
    const red = overlays(ctx);
    expect(red.length).toBeGreaterThan(0);

    // Every overlay sits inside the 4-cell window around the player's cell.
    const sx = Math.floor(player.x);
    const sy = Math.floor(player.y);
    const camX = 0; // 620px viewport / 20px cells = whole 31-cell world
    const camY = 0;
    for (const c of red) {
      const cellX = Math.round((c.args[0] as number) / 20) + camX;
      const cellY = Math.round((c.args[1] as number) / 20) + camY;
      const dx = cellX - sx;
      const dy = cellY - sy;
      expect(dx * dx + dy * dy).toBeLessThanOrEqual(16);
    }
    // And the readout is local: far fewer overlays than stressed cells.
    const intactCount = world.cells.filter((c) => c.thickness > 0 && !c.cracked).length;
    expect(red.length).toBeLessThan(intactCount);
  });

  it('the window grows with the radius but never covers the whole map', () => {
    const state = fixedState();
    stressAllIntact(state);

    const small = new RecordingContext();
    const big = new RecordingContext();
    renderGame(small, state, options(true, 3));
    renderGame(big, state, options(true, 8));
    const smallCount = overlays(small).length;
    const bigCount = overlays(big).length;
    expect(bigCount).toBeGreaterThan(smallCount);

    const intactCount = state.world!.cells.filter((c) => c.thickness > 0 && !c.cracked).length;
    expect(bigCount).toBeLessThan(intactCount);
  });

  it('ping off draws no overlays; the window follows the player', () => {
    const state = fixedState();
    stressAllIntact(state);

    const off = new RecordingContext();
    renderGame(off, state, options(false));
    expect(overlays(off).length).toBe(0);

    // Move the player to the far corner: the overlays move with them.
    const moved: GameState = {
      ...state,
      player: { ...state.player!, x: state.world!.w - 1.5, y: state.world!.h - 1.5 },
    };
    const ctx = new RecordingContext();
    renderGame(ctx, moved, options(true, 4));
    const red = overlays(ctx);
    expect(red.length).toBeGreaterThan(0);
    for (const c of red) {
      const cellX = Math.round((c.args[0] as number) / 20);
      const cellY = Math.round((c.args[1] as number) / 20);
      const dx = cellX - (state.world!.w - 2);
      const dy = cellY - (state.world!.h - 2);
      expect(dx * dx + dy * dy).toBeLessThanOrEqual(16);
    }
  });

  it('rejects a non-positive pingRadius when the ping is on', () => {
    const state = fixedState();
    const ctx = new RecordingContext();
    expect(() => renderGame(ctx, state, options(true, 0))).toThrow(RangeError);
    expect(() => renderGame(ctx, state, options(true, -2))).toThrow(RangeError);
    // Ping off: pingRadius is irrelevant and not validated.
    expect(() => renderGame(ctx, state, options(false, 0))).not.toThrow();
  });

  it('draws the window rim as an arc at the ping radius', () => {
    const state = fixedState();
    const ctx = new RecordingContext();
    renderGame(ctx, state, options(true, 5));
    const arcs = ctx.calls.filter((c) => c.method === 'arc');
    // The player disc + grip ring + the ping rim: the rim is the widest arc.
    const radii = arcs.map((c) => c.args[2] as number);
    expect(Math.max(...radii)).toBeCloseTo(5 * 20, 6);
  });

  it('a vented wall lights up inside the window (the ping finds the thin ice)', () => {
    // Vent a wall next to the player, then ping: the stressed halo around the
    // fracture must be inside the readout window.
    let state = startRun(7);
    const world = state.world!;
    const player = state.player!;
    const px = Math.floor(player.x);
    const py = Math.floor(player.y);
    let wall = -1;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = px + dx;
      const ny = py + dy;
      if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) continue;
      const i = idx(world.w, nx, ny);
      if (world.cells[i]!.thickness > 0 && !world.cells[i]!.cracked) {
        wall = i;
        break;
      }
    }
    expect(wall).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < 5 && !world.cells[wall]!.cracked; i++) {
      state = step(state, { player: NO_INPUT.player, vent: wall }).state;
    }
    expect(world.cells[wall]!.cracked).toBe(true);

    const readings = stressWindow(world, px, py, PING_RADIUS);
    expect(readings.length).toBeGreaterThan(0);
    for (const { cell } of readings) {
      const cx = cell % world.w;
      const cy = Math.floor(cell / world.w);
      const dx = cx - px;
      const dy = cy - py;
      expect(dx * dx + dy * dy).toBeLessThanOrEqual(PING_RADIUS * PING_RADIUS);
    }
  });
});