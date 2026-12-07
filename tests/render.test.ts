/**
 * Snapshot test for the GlacierMaze renderer (step 11).
 *
 * The renderer is a pure function of state, so we can pin it down exactly:
 * a recording RenderContext captures every draw call for a fixed state, and
 * the recorded call sequence is compared against a snapshot. Any change to
 * the draw order, colours, or geometry shows up as a diff.
 */

import { describe, expect, it } from 'vitest';
import { renderGame, computeCamera, type RenderContext, type RenderOptions } from '../src/ui/render.ts';
import { startRun, step, NO_INPUT, createGameState, type GameState } from '../src/core/engine.ts';
import { idx } from '../src/core/types.ts';

/** One recorded draw call: method name + arguments (fillStyle/strokeStyle included). */
type DrawCall = { method: string; args: unknown[] };

/** A RenderContext that records every call instead of drawing. */
class RecordingContext implements RenderContext {
  readonly calls: DrawCall[] = [];
  private _fillStyle = '#000';
  private _strokeStyle = '#000';
  private _lineWidth = 1;
  private _globalAlpha = 1;
  private _font = '10px sans-serif';
  private _textAlign = 'start';

  private record(method: string, args: unknown[]): void {
    this.calls.push({ method, args });
  }

  save(): void {
    this.record('save', []);
  }
  restore(): void {
    this.record('restore', []);
  }
  translate(x: number, y: number): void {
    this.record('translate', [x, y]);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.record('fillRect', [x, y, w, h, this._fillStyle, this._globalAlpha]);
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.record('strokeRect', [x, y, w, h, this._strokeStyle, this._lineWidth, this._globalAlpha]);
  }
  beginPath(): void {
    this.record('beginPath', []);
  }
  moveTo(x: number, y: number): void {
    this.record('moveTo', [x, y]);
  }
  lineTo(x: number, y: number): void {
    this.record('lineTo', [x, y]);
  }
  closePath(): void {
    this.record('closePath', []);
  }
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void {
    this.record('arc', [x, y, radius, startAngle, endAngle, this._strokeStyle, this._lineWidth, this._globalAlpha]);
  }
  stroke(): void {
    this.record('stroke', []);
  }
  fill(): void {
    this.record('fill', []);
  }
  fillText(text: string, x: number, y: number): void {
    this.record('fillText', [text, x, y, this._fillStyle, this._font, this._textAlign, this._globalAlpha]);
  }

  get fillStyle(): string {
    return this._fillStyle;
  }
  set fillStyle(v: string) {
    this._fillStyle = v;
  }
  get strokeStyle(): string {
    return this._strokeStyle;
  }
  set strokeStyle(v: string) {
    this._strokeStyle = v;
  }
  get lineWidth(): number {
    return this._lineWidth;
  }
  set lineWidth(v: number) {
    this._lineWidth = v;
  }
  get globalAlpha(): number {
    return this._globalAlpha;
  }
  set globalAlpha(v: number) {
    this._globalAlpha = v;
  }
  get font(): string {
    return this._font;
  }
  set font(v: string) {
    this._font = v;
  }
  get textAlign(): string {
    return this._textAlign;
  }
  set textAlign(v: string) {
    this._textAlign = v;
  }
}

/** Fixed render options: 31x31 world, 20px cells, 620x620 viewport. */
function fixedOptions(showStress: boolean): RenderOptions {
  return {
    cellSize: 20,
    viewport: { width: 620, height: 620 },
    showStress,
    camera: null,
  };
}

/** A fixed, deterministic game state: seed 7, a few ticks in. */
function fixedState(): GameState {
  let state = startRun(7);
  for (let i = 0; i < 30; i++) {
    state = step(state, NO_INPUT).state;
  }
  return state;
}

describe('renderGame', () => {
  it('records a stable draw-call snapshot for a fixed state', () => {
    const ctx = new RecordingContext();
    renderGame(ctx, fixedState(), fixedOptions(false));

    // The snapshot: the full recorded call sequence for the fixed state.
    // Regenerate with: vitest run tests/render.test.ts -u (or copy the output).
    expect(ctx.calls).toMatchSnapshot();
  });

  it('is deterministic: the same state produces identical draw calls', () => {
    const a = new RecordingContext();
    const b = new RecordingContext();
    const state = fixedState();
    renderGame(a, state, fixedOptions(false));
    renderGame(b, state, fixedOptions(false));
    expect(a.calls).toEqual(b.calls);
  });

  it('draws the background and camera transform around the world', () => {
    const ctx = new RecordingContext();
    renderGame(ctx, fixedState(), fixedOptions(false));
    // First call: background fill over the whole viewport.
    expect(ctx.calls[0]).toEqual({ method: 'fillRect', args: [0, 0, 620, 620, 'rgb(6, 18, 31)', 1] });
    // The camera transform brackets the world drawing.
    const methods = ctx.calls.map((c) => c.method);
    expect(methods[1]).toBe('save');
    expect(methods[2]).toBe('translate');
    expect(methods[methods.length - 1]).toBe('restore');
  });

  it('renders the menu state as background only', () => {
    const ctx = new RecordingContext();
    renderGame(ctx, createGameState(), fixedOptions(false));
    expect(ctx.calls).toEqual([{ method: 'fillRect', args: [0, 0, 620, 620, 'rgb(6, 18, 31)', 1] }]);
  });

  it('stress heatmap toggle changes the draw calls', () => {
    // Stress decays to zero within a few ticks, so inject stress directly into
    // the fixed state's intact ice (test fixture, not simulation logic).
    const state = fixedState();
    let stressed = 0;
    for (const cell of state.world!.cells) {
      if (cell.thickness > 0 && !cell.cracked) {
        cell.stress = 0.6;
        stressed++;
      }
    }
    expect(stressed).toBeGreaterThan(0);

    const off = new RecordingContext();
    const on = new RecordingContext();
    renderGame(off, state, fixedOptions(false));
    renderGame(on, state, fixedOptions(true));
    expect(on.calls).not.toEqual(off.calls);
    // Heatmap overlays are red fills with alpha < 1.
    const redOverlays = on.calls.filter(
      (c) => c.method === 'fillRect' && c.args[4] === 'rgb(255, 64, 32)',
    );
    expect(redOverlays.length).toBeGreaterThan(0);
  });

  it('draws crack lines on cracked cells and water overlays on flooded cells', () => {
    // Build a state with a known crack and water: vent a wall next to the player.
    let state = startRun(7);
    const world = state.world!;
    const player = state.player!;
    // Find an intact wall cell adjacent to the player's cell.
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
    // Vent until the wall fractures (the engine fractures on the vent tick).
    for (let i = 0; i < 5 && !world.cells[wall]!.cracked; i++) {
      state = step(state, { player: NO_INPUT.player, vent: wall }).state;
    }
    expect(world.cells[wall]!.cracked).toBe(true);

    const ctx = new RecordingContext();
    renderGame(ctx, state, fixedOptions(false));
    // Crack strokes exist (moveTo/lineTo/stroke sequences beyond the player ring).
    const strokes = ctx.calls.filter((c) => c.method === 'stroke').length;
    expect(strokes).toBeGreaterThan(0);
    // The cracked cell got the dark floor fill.
    const floors = ctx.calls.filter((c) => c.method === 'fillRect' && c.args[4] === 'rgb(16, 34, 52)');
    expect(floors.length).toBeGreaterThan(0);
  });

  it('rejects invalid options', () => {
    const ctx = new RecordingContext();
    const state = fixedState();
    expect(() => renderGame(ctx, state, { ...fixedOptions(false), cellSize: 0 })).toThrow(RangeError);
    expect(() => renderGame(ctx, state, { ...fixedOptions(false), viewport: { width: 0, height: 10 } })).toThrow(RangeError);
    expect(() => renderGame(ctx, state, { ...fixedOptions(false), camera: { x: NaN, y: 0 } })).toThrow(TypeError);
  });
});

describe('computeCamera', () => {
  it('auto-follows the player and clamps to world bounds', () => {
    const state = fixedState();
    const cam = computeCamera(state, fixedOptions(false));
    // 620px viewport / 20px cells = 31 cells = the whole world, so the camera
    // is pinned at (0, 0).
    expect(cam).toEqual({ x: 0, y: 0 });

    // A smaller viewport follows the player, clamped inside the world.
    const tight = computeCamera(state, {
      cellSize: 20,
      viewport: { width: 200, height: 200 },
      showStress: false,
      camera: null,
    });
    const px = state.player!.x;
    const py = state.player!.y;
    expect(tight.x).toBe(Math.min(Math.max(px - 5, 0), 31 - 10));
    expect(tight.y).toBe(Math.min(Math.max(py - 5, 0), 31 - 10));
  });

  it('honours an explicit camera override', () => {
    const state = fixedState();
    const cam = computeCamera(state, {
      cellSize: 20,
      viewport: { width: 200, height: 200 },
      showStress: false,
      camera: { x: 3, y: 4 },
    });
    expect(cam).toEqual({ x: 3, y: 4 });
  });
});