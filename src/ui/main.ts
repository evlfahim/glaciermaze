/**
 * GlacierMaze UI entry point — input wiring, HUD, and the render loop.
 *
 * This module is a pure subscriber to the core engine: it maps key events to
 * EngineInput structs, drives the fixed-dt tick loop, and hands state to the
 * renderer. It contains NO simulation logic — every mechanic (stress, cracks,
 * water, calving, movement) lives in src/core and is reached only through
 * `step(state, input)` from the engine barrel.
 *
 * Controls:
 *   WASD / arrows  move (ice momentum: release and keep sliding)
 *   Shift          grip (drains the grip meter; stops the slide)
 *   Space          pressure vent — cracks the wall you face
 *   E              seismic ping — short-range stress window around the player
 *   R              restart the current seed
 *   Enter          start a run from the menu (seed from the input box)
 *
 * The seed is shown on screen at all times (HUD) and can be typed into the
 * seed box before starting a run.
 */

import {
  createGameState,
  startRun,
  step,
  type EngineInput,
  type GameState,
} from '../core/index.ts';
import { renderGame, type RenderContext, type RenderOptions } from './render.ts';

/** Fixed simulation rate: one engine tick per 1/60 s of real time. */
const TICK_HZ = 60;
const TICK_MS = 1000 / TICK_HZ;
/** Cap on catch-up ticks per frame so a backgrounded tab does not spiral. */
const MAX_CATCHUP_TICKS = 8;
/** Pixel size of one cell. */
const CELL_SIZE = 28;

/**
 * Pure key-code -> movement-intent mapping. Exported for tests; the DOM
 * listener below is the only impure part of this module.
 */
export function moveIntent(code: string): { x: number; y: number } | null {
  switch (code) {
    case 'KeyW':
    case 'ArrowUp':
      return { x: 0, y: -1 };
    case 'KeyS':
    case 'ArrowDown':
      return { x: 0, y: 1 };
    case 'KeyA':
    case 'ArrowLeft':
      return { x: -1, y: 0 };
    case 'KeyD':
    case 'ArrowRight':
      return { x: 1, y: 0 };
    default:
      return null;
  }
}

/**
 * The wall cell the player faces: the cell one step ahead of the player's
 * centre along the current movement intent (or last non-zero intent). Returns
 * null when there is no intent or the faced cell is out of bounds.
 */
export function facedWallIndex(
  state: GameState,
  intent: { x: number; y: number },
): number | null {
  const world = state.world;
  const player = state.player;
  if (world === null || player === null) return null;
  if (intent.x === 0 && intent.y === 0) return null;
  const cx = Math.min(world.w - 1, Math.max(0, Math.floor(player.x)));
  const cy = Math.min(world.h - 1, Math.max(0, Math.floor(player.y)));
  const fx = cx + Math.sign(intent.x);
  const fy = cy + Math.sign(intent.y);
  if (fx < 0 || fy < 0 || fx >= world.w || fy >= world.h) return null;
  return fy * world.w + fx;
}

/** Parse a seed from the seed input box; falls back to a random seed. */
function parseSeed(raw: string): number {
  const n = Number.parseInt(raw.trim(), 10);
  if (Number.isFinite(n)) return n >>> 0;
  return (Date.now() >>> 0) ^ ((Math.random() * 0xffffffff) >>> 0);
}

/** Build the DOM shell: canvas + HUD (seed, score, controls legend). */
function buildShell(): { canvas: HTMLCanvasElement; hud: HTMLDivElement } {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (app === null) throw new Error('GlacierMaze: #app element not found');
  app.innerHTML = `
    <main style="font-family: system-ui, sans-serif; color: #cfe8ff; background: #06121f; min-height: 100vh; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px; box-sizing: border-box;">
      <h1 style="margin: 0; font-size: 22px;">GlacierMaze</h1>
      <div id="hud" style="display: flex; gap: 16px; align-items: center; font-size: 14px;"></div>
      <canvas id="game" width="840" height="560" style="border: 1px solid #1d3a57; border-radius: 6px; background: #06121f;"></canvas>
      <div style="font-size: 12px; color: #7fa8c9;">
        WASD/arrows move &middot; Shift grip &middot; Space vent &middot; E ping &middot; R restart &middot; Enter start
      </div>
    </main>
  `;
  const canvas = app.querySelector<HTMLCanvasElement>('#game');
  const hud = app.querySelector<HTMLDivElement>('#hud');
  if (canvas === null || hud === null) throw new Error('GlacierMaze: shell elements missing');
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('GlacierMaze: 2D context unavailable');
  return { canvas, hud };
}

/** Main entry: wire input, run the fixed-dt loop, render every frame. */
function main(): void {
  const shell = buildShell();
  const canvas = shell.canvas;
  const hud = shell.hud;
  const ctx = canvas.getContext('2d')!;
  // The renderer takes a structural RenderContext (fillStyle: string); the
  // real context's fillStyle is string | CanvasGradient | CanvasPattern, so
  // adapt it with a thin setter that only ever receives strings.
  const renderCtx: RenderContext = {
    save: () => ctx.save(),
    restore: () => ctx.restore(),
    translate: (x, y) => ctx.translate(x, y),
    fillRect: (x, y, w, h) => ctx.fillRect(x, y, w, h),
    strokeRect: (x, y, w, h) => ctx.strokeRect(x, y, w, h),
    beginPath: () => ctx.beginPath(),
    moveTo: (x, y) => ctx.moveTo(x, y),
    lineTo: (x, y) => ctx.lineTo(x, y),
    closePath: () => ctx.closePath(),
    arc: (x, y, r, a, b) => ctx.arc(x, y, r, a, b),
    stroke: () => ctx.stroke(),
    fill: () => ctx.fill(),
    fillText: (t, x, y) => ctx.fillText(t, x, y),
    strokeStyle: ctx.strokeStyle as string,
    lineWidth: ctx.lineWidth,
    globalAlpha: ctx.globalAlpha,
    font: ctx.font,
    textAlign: ctx.textAlign,
    set fillStyle(v: string) {
      ctx.fillStyle = v;
    },
    get fillStyle(): string {
      return typeof ctx.fillStyle === 'string' ? ctx.fillStyle : '';
    },
  };

  // Seed box lives in the HUD row.
  hud.innerHTML = `
    <label>Seed <input id="seed" type="text" value="7" size="8"
      style="width: 70px; background: #0b2033; color: #cfe8ff; border: 1px solid #1d3a57; border-radius: 4px; padding: 2px 6px;" /></label>
    <span id="hud-stats"></span>
  `;
  const seedInput = hud.querySelector<HTMLInputElement>('#seed')!;
  const stats = hud.querySelector<HTMLSpanElement>('#hud-stats')!;

  let state: GameState = createGameState();
  let showStress = false; // seismic ping toggle (E): radius-limited stress window
  let lastIntent = { x: 0, y: 0 }; // last non-zero movement intent (for vent facing)

  // Held-key set: movement/grip are continuous; vent/ping/restart are edges.
  const held = new Set<string>();
  let pendingVent = false;
  let pendingRestart = false;

  function currentInput(): EngineInput {
    let mx = 0;
    let my = 0;
    for (const code of held) {
      const m = moveIntent(code);
      if (m !== null) {
        mx += m.x;
        my += m.y;
      }
    }
    if (mx !== 0 || my !== 0) lastIntent = { x: mx, y: my };
    const vent = pendingVent ? facedWallIndex(state, lastIntent) : null;
    pendingVent = false;
    return {
      player: { moveX: mx, moveY: my, grip: held.has('ShiftLeft') || held.has('ShiftRight') },
      vent,
    };
  }

  function startFromSeed(): void {
    state = startRun(parseSeed(seedInput.value));
    showStress = false;
    lastIntent = { x: 0, y: 0 };
  }

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    // Do not hijack keys while typing in the seed box.
    if (e.target instanceof HTMLInputElement) return;
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (e.code === 'KeyE' && !e.repeat) {
      showStress = !showStress;
      return;
    }
    if (e.code === 'KeyR' && !e.repeat) {
      pendingRestart = true;
      return;
    }
    if (e.code === 'Enter' && !e.repeat) {
      if (state.phase !== 'playing') startFromSeed();
      return;
    }
    if (e.code === 'Space' && !e.repeat) {
      pendingVent = true;
      return;
    }
    held.add(e.code);
  });
  window.addEventListener('keyup', (e: KeyboardEvent) => {
    held.delete(e.code);
  });
  window.addEventListener('blur', () => held.clear());

  function updateHud(): void {
    const seedText = state.seed === null ? '—' : String(state.seed);
    stats.textContent =
      `seed ${seedText} · phase ${state.phase} · ticks ${state.ticks} · ` +
      `vents ${state.vents} · score ${state.score} · ping ${showStress ? 'ON (local window)' : 'off'}`;
  }

  function renderFrame(): void {
    const options: RenderOptions = {
      cellSize: CELL_SIZE,
      viewport: { width: canvas.width, height: canvas.height },
      showStress,
      camera: null,
    };
    renderGame(renderCtx, state, options);
    // Menu / end-screen overlay text (HUD, not simulation).
    if (state.phase !== 'playing') {
      renderCtx.save();
      renderCtx.fillStyle = 'rgba(6, 18, 31, 0.72)';
      renderCtx.fillRect(0, 0, canvas.width, canvas.height);
      renderCtx.fillStyle = '#cfe8ff';
      renderCtx.font = '24px sans-serif';
      renderCtx.textAlign = 'center';
      const title =
        state.phase === 'menu' ? 'GlacierMaze — press Enter to start'
        : state.phase === 'won' ? `WON — score ${state.score}`
        : `LOST to calving — score ${state.score}`;
      renderCtx.fillText(title, canvas.width / 2, canvas.height / 2 - 12);
      renderCtx.font = '14px sans-serif';
      renderCtx.fillText('R restarts the seed · Enter starts a new run', canvas.width / 2, canvas.height / 2 + 16);
      renderCtx.restore();
    }
    updateHud();
  }

  // Fixed-dt loop: accumulate real time, run whole ticks, render once.
  let last = performance.now();
  let acc = 0;
  function frame(now: number): void {
    acc += Math.min(now - last, 250); // clamp long stalls (tab switch)
    last = now;
    let ticks = 0;
    while (acc >= TICK_MS && ticks < MAX_CATCHUP_TICKS) {
      if (pendingRestart) {
        pendingRestart = false;
        if (state.seed !== null) state = startRun(state.seed);
      }
      if (state.phase === 'playing') {
        const result = step(state, currentInput());
        state = result.state;
      }
      acc -= TICK_MS;
      ticks++;
    }
    renderFrame();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

if (typeof document !== 'undefined') {
  main();
}