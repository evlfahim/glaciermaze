/**
 * GlacierMaze Canvas 2D renderer — a pure function of game state.
 *
 * `renderGame(ctx, state, options)` maps a serialisable GameState to draw
 * calls on a Canvas 2D context. It contains *no* simulation logic and no
 * DOM access of its own: the context is injected (the real
 * CanvasRenderingContext2D satisfies RenderContext structurally, and tests
 * pass a recording mock), so the same function runs in the browser, in
 * Vitest, and in any plugin host that owns a canvas.
 *
 * Draw order (back to front):
 *   1. Background (ocean/void fill over the whole viewport).
 *   2. Camera transform (auto-follow the player, clamped to world bounds).
 *   3. Per visible cell:
 *        - ice shading: elevation-tinted blue for intact ice, dark floor for
 *          cracked cells;
 *        - crack lines: deterministic jagged strokes on cracked cells;
 *        - water overlay: blue tint scaled by meltwater depth.
 *   4. Terminus marker (blue-ice square).
 *   5. Seismic ping readout (toggle): a radius-limited stress window around
 *      the player — red heatmap overlays on the stressed intact cells inside
 *      the window plus a faint rim at the window's edge (src/core/ping.ts).
 *   6. Calving overlays: red tint + countdown text for running regions,
 *      grey tint for collapsed regions.
 *   7. Player: white disc with a grip ring whose opacity tracks the meter.
 *
 * Determinism: every colour is rounded to integers and every coordinate is
 * derived from state alone (no Date.now, no Math.random), so the same state
 * + options always produces the same draw-call sequence.
 */

import { idx, type Cell, type World } from '../core/types.ts';
import type { GameState } from '../core/engine.ts';
import { stressWindow, type PingReading } from '../core/ping.ts';

/**
 * The subset of CanvasRenderingContext2D the renderer uses. The real context
 * satisfies this structurally; tests supply a recording implementation.
 */
export interface RenderContext {
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  stroke(): void;
  fill(): void;
  fillText(text: string, x: number, y: number): void;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: string;
}

/** Camera position: the world-space cell coordinate at the viewport's top-left. */
export interface Camera {
  /** Top-left x in cell units. */
  x: number;
  /** Top-left y in cell units. */
  y: number;
}

/** Options for one render pass. */
export interface RenderOptions {
  /** Pixel size of one cell. Must be > 0. */
  cellSize: number;
  /** Viewport size in pixels (used for the background and camera clamping). */
  viewport: { width: number; height: number };
  /**
   * Draw the seismic ping readout: a radius-limited stress window around the
   * player (see stressWindow in src/core/ping.ts). Cells outside the window
   * never get the heatmap overlay, even when stressed — the ping is a
   * short-range sonar, not a global full-map toggle.
   */
  showStress: boolean;
  /**
   * Ping window radius in cells. Must be > 0 when `showStress` is true.
   * Defaults to the core PING_RADIUS.
   */
  pingRadius?: number;
  /**
   * Explicit camera override (cell units). null = auto-follow the player,
   * clamped so the view never leaves the world.
   */
  camera: Camera | null;
}

/** Stress level at which intact ice fractures (matches DEFAULT_STRESS_CONFIG). */
const FRACTURE_THRESHOLD = 1;

/** Default ping window radius in cells (matches PING_RADIUS in src/core/ping.ts). */
const DEFAULT_PING_RADIUS = 6;

/** Player radius in cell units (matches DEFAULT_PLAYER_CONFIG.radius). */
const PLAYER_RADIUS = 0.35;

/**
 * Deterministic hash of a cell index to [0, 1). Used for crack-line jitter so
 * the same cell always cracks the same way without importing an RNG.
 */
function hash01(n: number): number {
  let x = (Math.imul(n + 1, 2654435761) >>> 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/** Integer-rgb colour string (rounded, so snapshots are stable). */
function rgb(r: number, g: number, b: number): string {
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

/** Clamp v into [lo, hi]. */
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function validateOptions(options: RenderOptions): void {
  if (!(options.cellSize > 0 && Number.isFinite(options.cellSize))) {
    throw new RangeError(`cellSize must be > 0, got ${options.cellSize}`);
  }
  if (!(options.viewport.width > 0 && Number.isFinite(options.viewport.width))) {
    throw new RangeError(`viewport.width must be > 0, got ${options.viewport.width}`);
  }
  if (!(options.viewport.height > 0 && Number.isFinite(options.viewport.height))) {
    throw new RangeError(`viewport.height must be > 0, got ${options.viewport.height}`);
  }
  if (options.camera !== null) {
    if (!Number.isFinite(options.camera.x) || !Number.isFinite(options.camera.y)) {
      throw new TypeError(`camera must have finite coordinates, got (${options.camera.x}, ${options.camera.y})`);
    }
  }
  if (options.showStress) {
    const r = options.pingRadius ?? DEFAULT_PING_RADIUS;
    if (!(r > 0 && Number.isFinite(r))) {
      throw new RangeError(`pingRadius must be > 0 when showStress is on, got ${String(options.pingRadius)}`);
    }
  }
}

/**
 * Compute the camera for this frame. Auto-follow centres the player and
 * clamps the view inside the world (a view larger than the world pins to 0).
 */
export function computeCamera(state: GameState, options: RenderOptions): Camera {
  const world = state.world;
  if (world === null) return { x: 0, y: 0 };
  const viewW = options.viewport.width / options.cellSize;
  const viewH = options.viewport.height / options.cellSize;
  if (options.camera !== null) {
    return {
      x: clamp(options.camera.x, 0, Math.max(0, world.w - viewW)),
      y: clamp(options.camera.y, 0, Math.max(0, world.h - viewH)),
    };
  }
  const px = state.player?.x ?? world.w / 2;
  const py = state.player?.y ?? world.h / 2;
  return {
    x: clamp(px - viewW / 2, 0, Math.max(0, world.w - viewW)),
    y: clamp(py - viewH / 2, 0, Math.max(0, world.h - viewH)),
  };
}

/** Ice shading for an intact cell: elevation-tinted glacier blue. */
function iceColor(cell: Cell): string {
  const e = clamp(cell.elevation, 0, 1);
  // Higher ice is brighter and slightly warmer; low ice is deep blue.
  return rgb(96 + 90 * e, 150 + 70 * e, 200 + 45 * e);
}

/**
 * Draw the deterministic crack lines of one cracked cell: three jagged
 * strokes across the cell, jittered by a hash of the cell index.
 */
function drawCrackLines(ctx: RenderContext, world: World, i: number, cam: Camera, cellSize: number): void {
  const x0 = (i % world.w) - cam.x;
  const y0 = Math.floor(i / world.w) - cam.y;
  ctx.strokeStyle = rgb(168, 214, 240);
  ctx.lineWidth = Math.max(1, cellSize * 0.06);
  for (let k = 0; k < 3; k++) {
    const a = hash01(i * 7 + k * 131);
    const b = hash01(i * 13 + k * 977);
    // Alternate horizontal/vertical chords with jittered endpoints.
    if (k % 2 === 0) {
      ctx.beginPath();
      ctx.moveTo((x0 + a) * cellSize, y0 * cellSize);
      ctx.lineTo((x0 + 0.5 + (b - 0.5) * 0.4) * cellSize, (y0 + 0.5) * cellSize);
      ctx.lineTo((x0 + b) * cellSize, (y0 + 1) * cellSize);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(x0 * cellSize, (y0 + a) * cellSize);
      ctx.lineTo((x0 + 0.5) * cellSize, (y0 + 0.5 + (a - 0.5) * 0.4) * cellSize);
      ctx.lineTo((x0 + 1) * cellSize, (y0 + b) * cellSize);
      ctx.stroke();
    }
  }
}

/**
 * Draw one visible cell: floor/ice shading, cracks, water. The stress
 * heatmap overlay is drawn separately (drawPing) so it can be clipped to
 * the seismic ping's radius window around the player.
 */
function drawCell(ctx: RenderContext, world: World, i: number, cam: Camera, options: RenderOptions): void {
  const cell = world.cells[i]!;
  const x = ((i % world.w) - cam.x) * options.cellSize;
  const y = (Math.floor(i / world.w) - cam.y) * options.cellSize;
  const s = options.cellSize;

  if (cell.cracked || cell.thickness === 0) {
    // Open passage: dark meltwater floor.
    ctx.fillStyle = rgb(16, 34, 52);
    ctx.fillRect(x, y, s, s);
    drawCrackLines(ctx, world, i, cam, s);
  } else {
    // Intact ice: elevation shading.
    ctx.fillStyle = iceColor(cell);
    ctx.fillRect(x, y, s, s);
  }

  // Meltwater overlay on any cell carrying water.
  if (cell.water > 0) {
    ctx.globalAlpha = clamp(cell.water, 0, 0.85);
    ctx.fillStyle = rgb(40, 110, 190);
    ctx.fillRect(x, y, s, s);
    ctx.globalAlpha = 1;
  }
}

/**
 * Draw the seismic ping readout: a red heatmap overlay on the stressed
 * intact cells *inside the radius window around the player* (the core
 * stressWindow computation), plus a faint rim marking the window's edge.
 * Cells outside the window are never overlaid, so the ping is a short-range
 * sonar readout rather than a global full-map heatmap.
 */
function drawPing(ctx: RenderContext, state: GameState, cam: Camera, options: RenderOptions): void {
  const world = state.world;
  const player = state.player;
  if (world === null || player === null) return;
  const radius = options.pingRadius ?? DEFAULT_PING_RADIUS;
  const sx = Math.min(world.w - 1, Math.max(0, Math.floor(player.x)));
  const sy = Math.min(world.h - 1, Math.max(0, Math.floor(player.y)));
  const s = options.cellSize;

  // Window rim: a faint circle at the sonar radius, centred on the player.
  ctx.globalAlpha = 0.3;
  ctx.strokeStyle = rgb(255, 120, 80);
  ctx.lineWidth = Math.max(1, s * 0.05);
  ctx.beginPath();
  ctx.arc((player.x - cam.x) * s, (player.y - cam.y) * s, radius * s, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Heatmap overlays: only cells the core window reports (radius-limited).
  const readings: PingReading[] = stressWindow(world, sx, sy, radius);
  for (const { cell, stress } of readings) {
    const x = ((cell % world.w) - cam.x) * s;
    const y = (Math.floor(cell / world.w) - cam.y) * s;
    ctx.globalAlpha = clamp(stress / FRACTURE_THRESHOLD, 0, 1) * 0.75;
    ctx.fillStyle = rgb(255, 64, 32);
    ctx.fillRect(x, y, s, s);
  }
  ctx.globalAlpha = 1;
}

/** Draw the terminus marker: a blue-ice square with a bright rim. */
function drawTerminus(ctx: RenderContext, world: World, terminus: number, cam: Camera, cellSize: number): void {
  const x = ((terminus % world.w) - cam.x) * cellSize;
  const y = (Math.floor(terminus / world.w) - cam.y) * cellSize;
  ctx.fillStyle = rgb(70, 150, 255);
  ctx.fillRect(x + cellSize * 0.15, y + cellSize * 0.15, cellSize * 0.7, cellSize * 0.7);
  ctx.strokeStyle = rgb(200, 235, 255);
  ctx.lineWidth = Math.max(1, cellSize * 0.08);
  ctx.strokeRect(x + cellSize * 0.15, y + cellSize * 0.15, cellSize * 0.7, cellSize * 0.7);
}

/** Draw calving overlays: countdown tint/text for running regions, grey for collapsed. */
function drawCalving(ctx: RenderContext, state: GameState, cam: Camera, cellSize: number): void {
  const calve = state.calve;
  const world = state.world;
  if (calve === null || world === null) return;
  ctx.textAlign = 'center';
  ctx.font = `${Math.round(cellSize)}px sans-serif`;
  for (const calving of calve.calvings) {
    const regionSize = 8; // matches DEFAULT_CALVE_CONFIG.regionSize
    const x = (calving.rx - cam.x) * cellSize;
    const y = (calving.ry - cam.y) * cellSize;
    const w = regionSize * cellSize;
    if (calving.collapsed) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = rgb(90, 96, 104);
      ctx.fillRect(x, y, w, w);
      ctx.globalAlpha = 1;
    } else if (calving.calvingTick > 0) {
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = rgb(255, 40, 40);
      ctx.fillRect(x, y, w, w);
      ctx.globalAlpha = 1;
      ctx.fillStyle = rgb(255, 220, 220);
      ctx.fillText(String(calving.calvingTick), x + w / 2, y + w / 2);
    }
  }
}

/** Draw the player: white disc with a grip ring tracking the grip meter. */
function drawPlayer(ctx: RenderContext, state: GameState, cam: Camera, cellSize: number): void {
  const player = state.player;
  if (player === null) return;
  const x = (player.x - cam.x) * cellSize;
  const y = (player.y - cam.y) * cellSize;
  const r = PLAYER_RADIUS * cellSize;
  ctx.fillStyle = rgb(245, 250, 255);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  // Grip ring: opacity tracks the grip meter (full ring = full grip).
  ctx.globalAlpha = clamp(player.grip, 0, 1);
  ctx.strokeStyle = rgb(255, 200, 60);
  ctx.lineWidth = Math.max(1, cellSize * 0.08);
  ctx.beginPath();
  ctx.arc(x, y, r * 1.35, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/**
 * Render one frame of the game. Pure function of (state, options): no DOM,
 * no timers, no randomness — the same inputs always produce the same draw
 * calls on `ctx`.
 */
export function renderGame(ctx: RenderContext, state: GameState, options: RenderOptions): void {
  validateOptions(options);
  const { cellSize, viewport } = options;

  // 1. Background: deep ocean/void behind the shelf.
  ctx.fillStyle = rgb(6, 18, 31);
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  const world = state.world;
  if (world === null) return; // menu / no world: background only

  // 2. Camera transform.
  const cam = computeCamera(state, options);
  ctx.save();
  ctx.translate(-cam.x * cellSize, -cam.y * cellSize);

  // 3. Visible cells only (cull anything outside the viewport).
  const minX = Math.max(0, Math.floor(cam.x));
  const minY = Math.max(0, Math.floor(cam.y));
  const maxX = Math.min(world.w - 1, Math.ceil(cam.x + viewport.width / cellSize));
  const maxY = Math.min(world.h - 1, Math.ceil(cam.y + viewport.height / cellSize));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      drawCell(ctx, world, idx(world.w, x, y), cam, options);
    }
  }

  // 4. Terminus marker.
  if (state.terminus !== null) {
    drawTerminus(ctx, world, state.terminus, cam, cellSize);
  }

  // 5. Seismic ping readout (radius-limited stress window around the player).
  if (options.showStress) {
    drawPing(ctx, state, cam, options);
  }

  // 6. Calving overlays.
  drawCalving(ctx, state, cam, cellSize);

  // 7. Player.
  drawPlayer(ctx, state, cam, cellSize);

  ctx.restore();
}