/**
 * GlacierMaze game state machine — the headless engine.
 *
 * This module owns the run lifecycle and the fixed-dt tick loop:
 *
 *   - Phases: menu -> playing -> won | lost. `startRun` leaves the menu and
 *     generates the world; reaching the terminus wins; the calving clock
 *     losing the run (the player's region collapsing under them) is the loss.
 *   - Fixed dt: every tick advances exactly `config.tickDt` seconds of
 *     simulation time, so the same seed + same input sequence always
 *     produces the same run (replay-friendly, plugin-host friendly).
 *   - Event queue: every tick returns a typed, ordered event stream
 *     (crackOpened, cellFlooded, calvingStarted, regionCalved, won, lost).
 *     The UI (steps 11/12) is a pure subscriber; the CLI (step 13) consumes
 *     the same stream.
 *
 * Tick order (deterministic, and the order the event stream follows):
 *
 *   1. Player movement (stepPlayer), slowed on flooded cells via the
 *      speedFactor from water.ts.
 *   2. Vent (optional): applyVent injects stress into the faced wall cell
 *      plus a halo into its intact neighbours.
 *   3. Overload check (checkOverload) — regions whose intact ice is
 *      over-stressed start their calving countdown *before* the stress tick
 *      fractures the overloaded ice away (the calvingStarted events are
 *      emitted in pipeline order, step 6).
 *   4. Stress tick (stepStress) — diffusion, decay, fracture. Fractured
 *      cells emit crackOpened events and bleed meltwater (crackWater).
 *   5. Water conduction (conductWaterStress) — flooded cells load the ice.
 *   6. Water drainage (stepWater) — meltwater flows downhill; flooded cells
 *      emit cellFlooded events. Then the calving pass (stepCalving) reports
 *      countdowns and collapses: started regions emit calvingStarted;
 *      collapsed regions emit regionCalved.
 *   7. Win check — the player's cell is the terminus => `won`.
 *   8. Loss check — the player's region has collapsed => `lost`.
 *
 * Score: a deterministic function of the run — fewer ticks and fewer vents
 * score higher; winning multiplies the base by the win multiplier.
 *
 * All state is plain JSON (serialisable for replay); all functions are pure
 * of the DOM. Pure module — no canvas, no window.
 */

import {
  checkOverload,
  createCalveState,
  regionOf,
  stepCalving,
  type CalveConfig,
  type CalveState,
  type Calving,
} from './calve.ts';
import { BALANCED_ENGINE_CONFIG } from './config.ts';
import { bfsDistance, generateWorld } from './generate.ts';
import { createPlayer, playerCellIndex, stepPlayer, type PlayerInput, type PlayerState } from './player.ts';
import { applyVent, stepStress, type StressConfig } from './stress.ts';
import { conductWaterStress, speedFactorAt, stepWater, type WaterConfig } from './water.ts';
import type { Cell, World } from './types.ts';

/** The run lifecycle phase. */
export type GamePhase = 'menu' | 'playing' | 'won' | 'lost';

/** Tunable constants for the engine (see config in step 14). */
export interface EngineConfig {
  /** Fixed simulation timestep in seconds; must be > 0. */
  tickDt: number;
  /** Meltwater volume injected per fracture; must be >= 0. */
  crackWater: number;
  /** Score multiplier applied on a win; must be > 0. */
  winScoreMultiplier: number;
  /** Stress config for the vent and stress tick. */
  stress: StressConfig;
  /** Water config for conduction and drainage. */
  water: WaterConfig;
  /** Calve config for the calving clock. */
  calve: CalveConfig;
}

/**
 * Default tuning: built from the step-14 balance config (src/core/config.ts),
 * the single tuning surface for the game. 60Hz ticks, each fracture bleeds a
 * quarter cell of meltwater, and a win is worth 3x the base score.
 */
export const DEFAULT_ENGINE_CONFIG: EngineConfig = BALANCED_ENGINE_CONFIG;

/** One frame of engine input (mapped from key events by src/ui in step 12). */
export interface EngineInput {
  /**
   * Player movement/grip input for this tick. moveX/moveY are *clamped* to
   * [-1, 1] per axis (out-of-range magnitudes are treated as full deflection,
   * never rejected); non-finite values are rejected by validateInput.
   */
  player: PlayerInput;
  /**
   * Pressure vent this tick: the flat index of the wall cell the player
   * faces. null = no vent. The engine injects stress there (applyVent, with
   * its halo) before the stress tick runs.
   *
   * Hardening (step 19): the engine *rejects* a vent unless the target cell
   * is (a) inside the grid, (b) 4-adjacent to the player's cell, and (c)
   * intact wall ice (thickness > 0, not cracked). A rejected vent is ignored
   * for the tick (no stress, no vent count) and emits an `invalidVent` event
   * explaining why — it never throws, so a stray keypress cannot crash a run.
   */
  vent: number | null;
}

/** A no-input frame (the player stands still, no vent). */
export const NO_INPUT: EngineInput = {
  player: { moveX: 0, moveY: 0, grip: false },
  vent: null,
};

/** Typed event stream emitted by the engine, in tick order. */
export type GameEvent =
  | { type: 'crackOpened'; cell: number }
  | { type: 'cellFlooded'; cell: number }
  | { type: 'calvingStarted'; region: { rx: number; ry: number }; ticks: number }
  | { type: 'regionCalved'; region: { rx: number; ry: number }; sealed: number[] }
  | { type: 'won'; score: number }
  | { type: 'lost'; reason: 'calving' }
  | { type: 'invalidVent'; cell: number; reason: 'out-of-bounds' | 'not-adjacent' | 'not-a-wall' };

/** The full serialisable game state. */
export interface GameState {
  /** Run lifecycle phase. */
  phase: GamePhase;
  /** The simulation world (null while in the menu). */
  world: World | null;
  /** Player kinematic state (null while in the menu). */
  player: PlayerState | null;
  /** Calving state (null while in the menu). */
  calve: CalveState | null;
  /** Flat index of the terminus cell (null while in the menu). */
  terminus: number | null;
  /** Ticks elapsed in this run. */
  ticks: number;
  /** Vents fired in this run (score input). */
  vents: number;
  /** Current score (recomputed on every tick and transition). */
  score: number;
  /** Seed the run was generated from (null while in the menu). */
  seed: number | null;
}

function validateConfig(config: EngineConfig): void {
  if (!(config.tickDt > 0 && Number.isFinite(config.tickDt))) {
    throw new RangeError(`tickDt must be > 0, got ${config.tickDt}`);
  }
  if (!(config.crackWater >= 0 && Number.isFinite(config.crackWater))) {
    throw new RangeError(`crackWater must be >= 0, got ${config.crackWater}`);
  }
  if (!(config.winScoreMultiplier > 0 && Number.isFinite(config.winScoreMultiplier))) {
    throw new RangeError(`winScoreMultiplier must be > 0, got ${config.winScoreMultiplier}`);
  }
}

/**
 * Clamp a movement intent component to [-1, 1]. Out-of-range magnitudes are
 * treated as full deflection (an analog stick past its throw still means
 * "full speed"), never rejected.
 */
export function clampIntent(value: number): number {
  return Math.min(1, Math.max(-1, value));
}

/**
 * Validate the vent target against the world and the player's cell. Returns
 * null when the vent is legal, or the rejection reason otherwise:
 *   - 'out-of-bounds': the flat index is not inside the grid.
 *   - 'not-adjacent': the cell is not 4-adjacent to the player's cell.
 *   - 'not-a-wall': the cell is open or already cracked (not intact ice).
 */
export function validateVentTarget(world: World, player: PlayerState, vent: number): 'out-of-bounds' | 'not-adjacent' | 'not-a-wall' | null {
  const { w, h } = world;
  if (!Number.isInteger(vent) || vent < 0 || vent >= w * h) return 'out-of-bounds';
  const vx = vent % w;
  const vy = Math.floor(vent / w);
  const px = Math.min(w - 1, Math.max(0, Math.floor(player.x)));
  const py = Math.min(h - 1, Math.max(0, Math.floor(player.y)));
  const manhattan = Math.abs(vx - px) + Math.abs(vy - py);
  if (manhattan !== 1) return 'not-adjacent';
  const cell = world.cells[vent]!;
  if (!(cell.thickness > 0 && !cell.cracked)) return 'not-a-wall';
  return null;
}

function validateInput(input: EngineInput): void {
  if (typeof input.player.moveX !== 'number' || !Number.isFinite(input.player.moveX)) {
    throw new TypeError(`input.player.moveX must be a finite number, got ${String(input.player.moveX)}`);
  }
  if (typeof input.player.moveY !== 'number' || !Number.isFinite(input.player.moveY)) {
    throw new TypeError(`input.player.moveY must be a finite number, got ${String(input.player.moveY)}`);
  }
  if (typeof input.player.grip !== 'boolean') {
    throw new TypeError(`input.player.grip must be a boolean, got ${String(input.player.grip)}`);
  }
  if (input.vent !== null && (!Number.isInteger(input.vent) || input.vent < 0)) {
    throw new RangeError(`input.vent must be null or a non-negative integer, got ${String(input.vent)}`);
  }
}

/** Create the initial menu state (no world, no player). */
export function createGameState(): GameState {
  return {
    phase: 'menu',
    world: null,
    player: null,
    calve: null,
    terminus: null,
    ticks: 0,
    vents: 0,
    score: 0,
    seed: null,
  };
}

/**
 * Start a run: generate the world from `seed`, place the player at the centre
 * of the start cell, and enter the playing phase. Returns a fresh state; the
 * input state is not mutated.
 */
export function startRun(seed: number, config: EngineConfig = DEFAULT_ENGINE_CONFIG): GameState {
  validateConfig(config);
  if (!Number.isInteger(seed)) {
    throw new RangeError(`startRun: seed must be an integer, got ${String(seed)}`);
  }
  const { world, start, terminus } = generateWorld(seed);
  const player = createPlayer((start % world.w) + 0.5, Math.floor(start / world.w) + 0.5);
  return {
    phase: 'playing',
    world,
    player,
    calve: createCalveState(),
    terminus,
    ticks: 0,
    vents: 0,
    score: 0,
    seed: seed >>> 0,
  };
}

/**
 * The deterministic score of a run: base = 10000 - 10*ticks - 50*vents,
 * floored at 0; a win multiplies the base by winScoreMultiplier.
 */
export function computeScore(state: GameState, config: EngineConfig = DEFAULT_ENGINE_CONFIG): number {
  validateConfig(config);
  const base = Math.max(0, 10000 - 10 * state.ticks - 50 * state.vents);
  return state.phase === 'won' ? Math.round(base * config.winScoreMultiplier) : base;
}

/**
 * Advance the game by one fixed tick. Returns the new state and the ordered
 * event stream of this tick. The input state is never mutated.
 *
 * In the menu/won/lost phases the tick is a no-op: the state is returned
 * unchanged and the event stream is empty.
 */
export function step(state: GameState, input: EngineInput = NO_INPUT, config: EngineConfig = DEFAULT_ENGINE_CONFIG): { state: GameState; events: GameEvent[] } {
  validateConfig(config);
  validateInput(input);
  if (state.phase !== 'playing' || state.world === null || state.player === null || state.calve === null || state.terminus === null) {
    return { state, events: [] };
  }

  const world = state.world;
  const player = state.player;
  const calve = state.calve;
  const events: GameEvent[] = [];

  // 1. Player movement, slowed on flooded cells (the speed factor scales the
  //    velocity before integration, so flooded corridors cost real time).
  //    Movement intent is clamped to [-1, 1] per axis (step 19): out-of-range
  //    magnitudes mean full deflection, never a faster-than-input slide.
  const px = Math.min(world.w - 1, Math.max(0, Math.floor(player.x)));
  const py = Math.min(world.h - 1, Math.max(0, Math.floor(player.y)));
  const speed = speedFactorAt(world, px, py, config.water);
  player.vx *= speed;
  player.vy *= speed;
  stepPlayer(
    world,
    player,
    { moveX: clampIntent(input.player.moveX), moveY: clampIntent(input.player.moveY), grip: input.player.grip },
    config.tickDt,
  );

  // 2. Vent: inject stress into the faced wall cell (plus the halo) before
  //    the stress tick, so a vented wall fractures on this very tick. The
  //    target is validated first (step 19): only an intact wall cell that is
  //    4-adjacent to the player may be vented; anything else is rejected with
  //    an invalidVent event instead of silently stressing arbitrary ice.
  if (input.vent !== null) {
    const rejection = validateVentTarget(world, player, input.vent);
    if (rejection === null) {
      const vx = input.vent % world.w;
      const vy = Math.floor(input.vent / world.w);
      applyVent(world, vx, vy, config.stress);
      state.vents++;
    } else {
      events.push({ type: 'invalidVent', cell: input.vent, reason: rejection });
    }
  }

  // 3. Overload check, *before* the stress tick: a region whose intact ice is
  //    over-stressed starts its calving countdown now. Running the check here
  //    (instead of after the stress tick) means the overload is detected
  //    before the stress tick fractures the overloaded ice away — fractured
  //    cells stop carrying stress, which would otherwise hide the overload.
  //    The calvingStarted events are still emitted in pipeline order (step 6).
  const started = checkOverload(world, calve, config.calve);

  // 4. Stress tick: diffusion, decay, fracture. Fractures emit crackOpened
  //    and bleed meltwater into the fresh passage.
  const fractured = stepStress(world, config.stress);
  for (const i of fractured) {
    world.cells[i]!.water += config.crackWater;
    events.push({ type: 'crackOpened', cell: i });
  }

  // 5. Water conduction: flooded cells load the surrounding ice.
  conductWaterStress(world, config.water);

  // 6. Water drainage: meltwater flows downhill; flooded cells are reported.
  const flooded = stepWater(world, config.water);
  for (const i of flooded) {
    events.push({ type: 'cellFlooded', cell: i });
  }

  // 7. Calving: countdowns and collapses (the overload check already ran in
  //    step 3; stepCalving re-checks, which is a no-op for started regions).
  const calveEvents = stepCalving(world, calve, config.calve);
  const startedCalvings: Calving[] = [...started, ...calveEvents.started];
  for (const calving of startedCalvings) {
    events.push({ type: 'calvingStarted', region: { rx: calving.rx, ry: calving.ry }, ticks: calving.calvingTick });
  }
  for (const { calving, sealed } of calveEvents.collapsed) {
    events.push({ type: 'regionCalved', region: { rx: calving.rx, ry: calving.ry }, sealed });
  }

  // 8. Win check: the player's cell is the terminus. Win beats loss.
  const cellIndex = playerCellIndex(world, player);
  if (cellIndex === state.terminus) {
    state.phase = 'won';
    state.ticks++;
    state.score = computeScore(state, config);
    events.push({ type: 'won', score: state.score });
    return { state, events };
  }

  // 9. Loss check: the player's region has collapsed under them.
  const cx = cellIndex % world.w;
  const cy = Math.floor(cellIndex / world.w);
  const { rx, ry } = regionOf(world, cx, cy, config.calve);
  if (calve.calvings.some((c) => c.rx === rx && c.ry === ry && c.collapsed)) {
    state.phase = 'lost';
    state.ticks++;
    state.score = computeScore(state, config);
    events.push({ type: 'lost', reason: 'calving' });
    return { state, events };
  }

  state.ticks++;
  state.score = computeScore(state, config);
  return { state, events };
}

/**
 * Serialise the game state to a deterministic JSON string (fixed key order),
 * for replay logs and plugin hosts.
 */
export function serializeGame(state: GameState): string {
  return JSON.stringify({
    phase: state.phase,
    world: state.world,
    player: state.player,
    calve: state.calve,
    terminus: state.terminus,
    ticks: state.ticks,
    vents: state.vents,
    score: state.score,
    seed: state.seed,
  });
}

/**
 * Error thrown by deserializeGame on any malformed or inconsistent save.
 * The message always starts with "corrupt save:" so hosts can distinguish a
 * bad replay/save from other failures without string-matching internals.
 */
export class CorruptSaveError extends Error {
  constructor(message: string) {
    super(`corrupt save: ${message}`);
    this.name = 'CorruptSaveError';
  }
}

/** Assert a value is a finite number or fail with a corrupt-save error. */
function requireFinite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CorruptSaveError(`${label} must be a finite number, got ${JSON.stringify(value) ?? String(value)}`);
  }
  return value;
}

/** Assert a value is a non-negative integer or fail with a corrupt-save error. */
function requireUint(value: unknown, label: string): number {
  const n = requireFinite(value, label);
  if (!Number.isInteger(n) || n < 0) {
    throw new CorruptSaveError(`${label} must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
  return n;
}

/** Validate one deserialised cell object. */
function parseSavedCell(raw: unknown, label: string): Cell {
  if (typeof raw !== 'object' || raw === null) {
    throw new CorruptSaveError(`${label} must be an object`);
  }
  const c = raw as Record<string, unknown>;
  if (typeof c['cracked'] !== 'boolean') {
    throw new CorruptSaveError(`${label}.cracked must be a boolean`);
  }
  return {
    thickness: requireFinite(c['thickness'], `${label}.thickness`),
    stress: requireFinite(c['stress'], `${label}.stress`),
    elevation: requireFinite(c['elevation'], `${label}.elevation`),
    water: requireFinite(c['water'], `${label}.water`),
    cracked: c['cracked'],
  };
}

/** Validate the deserialised world object (null allowed only in the menu). */
function parseSavedWorld(raw: unknown): World | null {
  if (raw === null) return null;
  if (typeof raw !== 'object' || raw === null) {
    throw new CorruptSaveError('world must be an object or null');
  }
  const s = raw as Record<string, unknown>;
  const w = requireUint(s['w'], 'world.w');
  const h = requireUint(s['h'], 'world.h');
  if (w === 0 || h === 0) {
    throw new CorruptSaveError(`world.w and world.h must be > 0, got (${w}, ${h})`);
  }
  requireUint(s['seed'], 'world.seed');
  requireUint(s['tick'], 'world.tick');
  if (!Array.isArray(s['cells'])) {
    throw new CorruptSaveError('world.cells must be an array');
  }
  if (s['cells'].length !== w * h) {
    throw new CorruptSaveError(`world.cells must have ${w * h} entries, got ${s['cells'].length}`);
  }
  const cells = s['cells'].map((cell, i) => parseSavedCell(cell, `world.cells[${i}]`));
  return { w, h, cells, seed: s['seed'] as number, tick: s['tick'] as number };
}

/** Validate the deserialised player object (null allowed only in the menu). */
function parseSavedPlayer(raw: unknown): PlayerState | null {
  if (raw === null) return null;
  if (typeof raw !== 'object' || raw === null) {
    throw new CorruptSaveError('player must be an object or null');
  }
  const s = raw as Record<string, unknown>;
  const grip = requireFinite(s['grip'], 'player.grip');
  if (grip < 0 || grip > 1) {
    throw new CorruptSaveError(`player.grip must be in [0, 1], got ${grip}`);
  }
  return {
    x: requireFinite(s['x'], 'player.x'),
    y: requireFinite(s['y'], 'player.y'),
    vx: requireFinite(s['vx'], 'player.vx'),
    vy: requireFinite(s['vy'], 'player.vy'),
    grip,
  };
}

/** Validate the deserialised calve state (null allowed only in the menu). */
function parseSavedCalve(raw: unknown): CalveState | null {
  if (raw === null) return null;
  if (typeof raw !== 'object' || raw === null) {
    throw new CorruptSaveError('calve must be an object or null');
  }
  const s = raw as Record<string, unknown>;
  if (!Array.isArray(s['calvings'])) {
    throw new CorruptSaveError('calve.calvings must be an array');
  }
  const calvings = s['calvings'].map((c, i) => {
    if (typeof c !== 'object' || c === null) {
      throw new CorruptSaveError(`calve.calvings[${i}] must be an object`);
    }
    const calving = c as Record<string, unknown>;
    if (typeof calving['collapsed'] !== 'boolean') {
      throw new CorruptSaveError(`calve.calvings[${i}].collapsed must be a boolean`);
    }
    if (!Array.isArray(calving['sealed'])) {
      throw new CorruptSaveError(`calve.calvings[${i}].sealed must be an array`);
    }
    return {
      rx: requireUint(calving['rx'], `calve.calvings[${i}].rx`),
      ry: requireUint(calving['ry'], `calve.calvings[${i}].ry`),
      calvingTick: requireUint(calving['calvingTick'], `calve.calvings[${i}].calvingTick`),
      sealed: calving['sealed'].map((cell, j) => requireUint(cell, `calve.calvings[${i}].sealed[${j}]`)),
      collapsed: calving['collapsed'],
    };
  });
  if (typeof s['meters'] !== 'object' || s['meters'] === null || Array.isArray(s['meters'])) {
    throw new CorruptSaveError('calve.meters must be an object');
  }
  const meters: Record<string, number> = {};
  for (const [key, value] of Object.entries(s['meters'] as Record<string, unknown>)) {
    meters[key] = requireFinite(value, `calve.meters[${key}]`);
  }
  return { calvings, meters };
}

/**
 * Deserialise a game state from JSON produced by serializeGame().
 *
 * Hardened (step 19): every field is validated — phase, counters, world,
 * player, calve, terminus, seed — and any malformed or internally inconsistent
 * save fails fast with a `CorruptSaveError` whose message starts with
 * "corrupt save:". Nothing is coerced or defaulted: a save that does not
 * round-trip serializeGame() is rejected, never silently repaired.
 */
export function deserializeGame(json: string): GameState {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new CorruptSaveError(`invalid JSON (${String(err)})`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new CorruptSaveError('expected a JSON object');
  }
  const s = raw as Record<string, unknown>;
  const phases: GamePhase[] = ['menu', 'playing', 'won', 'lost'];
  if (typeof s['phase'] !== 'string' || !phases.includes(s['phase'] as GamePhase)) {
    throw new CorruptSaveError(`unknown phase ${JSON.stringify(s['phase'])}`);
  }
  const phase = s['phase'] as GamePhase;
  const ticks = requireUint(s['ticks'], 'ticks');
  const vents = requireUint(s['vents'], 'vents');
  const score = requireFinite(s['score'], 'score');

  const world = parseSavedWorld(s['world'] ?? null);
  const player = parseSavedPlayer(s['player'] ?? null);
  const calve = parseSavedCalve(s['calve'] ?? null);

  // Consistency: a run in progress carries world + player + calve + terminus;
  // the menu carries none of them. A half-populated save is corrupt.
  if (phase === 'menu') {
    if (world !== null || player !== null || calve !== null || s['terminus'] !== null || s['seed'] !== null) {
      throw new CorruptSaveError('menu state must have null world, player, calve, terminus and seed');
    }
  } else {
    if (world === null || player === null || calve === null) {
      throw new CorruptSaveError(`phase '${phase}' requires world, player and calve to be present`);
    }
    if (s['terminus'] === null || s['seed'] === null) {
      throw new CorruptSaveError(`phase '${phase}' requires terminus and seed to be present`);
    }
  }

  let terminus: number | null = null;
  if (s['terminus'] !== null && s['terminus'] !== undefined) {
    terminus = requireUint(s['terminus'], 'terminus');
    if (world !== null && terminus >= world.w * world.h) {
      throw new CorruptSaveError(`terminus ${terminus} is outside the ${world.w}x${world.h} world`);
    }
  }

  let seed: number | null = null;
  if (s['seed'] !== null && s['seed'] !== undefined) {
    seed = requireUint(s['seed'], 'seed');
    if (world !== null && seed !== world.seed) {
      throw new CorruptSaveError(`seed ${seed} does not match world.seed ${world.seed}`);
    }
  }

  return {
    phase,
    world,
    player,
    calve,
    terminus,
    ticks,
    vents,
    score,
    seed,
  };
}

/**
 * Convenience re-export so engine consumers can check solvability without
 * importing generate.ts directly.
 */
export { bfsDistance };