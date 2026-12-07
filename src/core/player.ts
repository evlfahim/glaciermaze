/**
 * GlacierMaze player movement — ice momentum, grip meter, and collision.
 *
 * The player is a circle of radius `radius` (in cell units) sliding over the
 * grid. Movement is physics, not tile-stepping:
 *
 *   1. Input — a unit-ish direction (moveX, moveY) accelerates the player.
 *      Diagonal input is normalised so diagonals are not faster.
 *   2. Grip meter — in [0, 1]. Holding grip (Shift) drains the meter and
 *      raises friction toward gripFriction; releasing regenerates it and the
 *      ice takes over: friction drops toward slideFriction, so the player
 *      keeps sliding long after input stops (the "ice momentum" feel).
 *   3. Integration — velocity is applied axis-by-axis with collision
 *      resolution, so the player slides along walls instead of sticking.
 *
 * Collision contract: only *uncracked* ice is solid — a cell blocks the
 * player iff thickness > 0 AND cracked === false. Carved corridors and
 * player-made cracks (thickness 0) are always walkable, which is exactly
 * what makes the crack mechanic a movement mechanic. Out-of-bounds space
 * counts as solid, so the world edge never leaks.
 *
 * All functions mutate PlayerState in place and are deterministic: same
 * world + player + input + dt => same result. Pure module — no DOM.
 */

import { idx, inBounds, type World } from './types.ts';

/** Tunable constants for player movement (see config in step 14). */
export interface PlayerConfig {
  /** Acceleration applied per unit of input, in cells/s^2. Must be >= 0. */
  accel: number;
  /** Speed cap, in cells/s. Must be > 0. */
  maxSpeed: number;
  /** Friction with no grip (exponential decay rate, 1/s). Low = long slides. */
  slideFriction: number;
  /** Friction at full grip (exponential decay rate, 1/s). Must be >= slideFriction. */
  gripFriction: number;
  /** Grip meter drained per second while gripping. Must be >= 0. */
  gripDrainRate: number;
  /** Grip meter regenerated per second while not gripping. Must be >= 0. */
  gripRegenRate: number;
  /** Player radius in cell units, in (0, 0.5]. Must be > 0. */
  radius: number;
}

/**
 * Default tuning: slideFriction is deliberately low so releasing input sends
 * the player skimming several cells; gripFriction is high so gripping stops
 * the slide almost immediately.
 */
export const DEFAULT_PLAYER_CONFIG: PlayerConfig = {
  accel: 30,
  maxSpeed: 8,
  slideFriction: 0.8,
  gripFriction: 12,
  gripDrainRate: 0.5,
  gripRegenRate: 0.35,
  radius: 0.35,
};

/** Player kinematic state. Plain JSON-safe numbers (serialisable for replay). */
export interface PlayerState {
  /** Centre x in cell units (cell (0,0) spans [0,1]x[0,1]). */
  x: number;
  /** Centre y in cell units. */
  y: number;
  /** Velocity x, cells/s. */
  vx: number;
  /** Velocity y, cells/s. */
  vy: number;
  /** Grip meter in [0, 1]; 1 = full grip available. */
  grip: number;
}

/** One frame of player input (mapped from key events by src/ui in step 12). */
export interface PlayerInput {
  /** Horizontal intent in [-1, 1] (WASD A/D). */
  moveX: number;
  /** Vertical intent in [-1, 1] (WASD W/S). */
  moveY: number;
  /** True while the grip key (Shift) is held. */
  grip: boolean;
}

function validateConfig(config: PlayerConfig): void {
  const { accel, maxSpeed, slideFriction, gripFriction, gripDrainRate, gripRegenRate, radius } = config;
  if (!(accel >= 0 && Number.isFinite(accel))) {
    throw new RangeError(`accel must be >= 0, got ${accel}`);
  }
  if (!(maxSpeed > 0 && Number.isFinite(maxSpeed))) {
    throw new RangeError(`maxSpeed must be > 0, got ${maxSpeed}`);
  }
  if (!(slideFriction >= 0 && Number.isFinite(slideFriction))) {
    throw new RangeError(`slideFriction must be >= 0, got ${slideFriction}`);
  }
  if (!(gripFriction >= slideFriction && Number.isFinite(gripFriction))) {
    throw new RangeError(`gripFriction must be >= slideFriction, got ${gripFriction} < ${slideFriction}`);
  }
  if (!(gripDrainRate >= 0 && Number.isFinite(gripDrainRate))) {
    throw new RangeError(`gripDrainRate must be >= 0, got ${gripDrainRate}`);
  }
  if (!(gripRegenRate >= 0 && Number.isFinite(gripRegenRate))) {
    throw new RangeError(`gripRegenRate must be >= 0, got ${gripRegenRate}`);
  }
  if (!(radius > 0 && radius <= 0.5 && Number.isFinite(radius))) {
    throw new RangeError(`radius must be in (0, 0.5], got ${radius}`);
  }
}

function validateInput(input: PlayerInput): void {
  if (typeof input.moveX !== 'number' || !Number.isFinite(input.moveX)) {
    throw new TypeError(`input.moveX must be a finite number, got ${String(input.moveX)}`);
  }
  if (typeof input.moveY !== 'number' || !Number.isFinite(input.moveY)) {
    throw new TypeError(`input.moveY must be a finite number, got ${String(input.moveY)}`);
  }
  if (typeof input.grip !== 'boolean') {
    throw new TypeError(`input.grip must be a boolean, got ${String(input.grip)}`);
  }
}

/** Create a player state at (x, y) with full grip and no velocity. */
export function createPlayer(x: number, y: number): PlayerState {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new TypeError(`createPlayer requires finite coordinates, got (${x}, ${y})`);
  }
  return { x, y, vx: 0, vy: 0, grip: 1 };
}

/** True if the cell is solid ice: intact (thickness > 0) and not cracked. */
export function isSolidIce(world: World, i: number): boolean {
  const cell = world.cells[i]!;
  return cell.thickness > 0 && !cell.cracked;
}

/**
 * True if a circle of radius `radius` centred at (x, y) overlaps any solid
 * cell. Out-of-bounds space counts as solid, so the world edge never leaks.
 * Public because the renderer (step 11) and the wall-penetration test need
 * the exact same overlap predicate the movement uses.
 */
export function overlapsSolidIce(world: World, x: number, y: number, radius: number): boolean {
  const minX = Math.floor(x - radius);
  const maxX = Math.floor(x + radius);
  const minY = Math.floor(y - radius);
  const maxY = Math.floor(y + radius);
  const r2 = radius * radius;
  for (let cy = minY; cy <= maxY; cy++) {
    for (let cx = minX; cx <= maxX; cx++) {
      const solid = !inBounds(world, cx, cy) || isSolidIce(world, idx(world.w, cx, cy));
      if (!solid) continue;
      // Closest point on the cell rectangle to the circle centre.
      const px = Math.min(Math.max(x, cx), cx + 1);
      const py = Math.min(Math.max(y, cy), cy + 1);
      const dx = x - px;
      const dy = y - py;
      if (dx * dx + dy * dy < r2) return true;
    }
  }
  return false;
}

/**
 * Move the player along one axis by `delta`, then resolve penetration by
 * clamping against the blocking cells. Returns true if a collision occurred
 * (caller zeroes that axis's velocity). Axis-separated resolution lets the
 * player slide along walls instead of sticking to them.
 */
function moveAxis(world: World, player: PlayerState, axis: 'x' | 'y', delta: number, radius: number): boolean {
  if (delta === 0) return false;
  if (axis === 'x') player.x += delta;
  else player.y += delta;

  const px = axis === 'x' ? player.x : player.y;
  const minX = Math.floor(px - radius);
  const maxX = Math.floor(px + radius);
  const minY = Math.floor(player.y - radius);
  const maxY = Math.floor(player.y + radius);

  let collided = false;
  let clamp = NaN;
  const r2 = radius * radius;
  const eps = 1e-9;
  for (let cy = minY; cy <= maxY; cy++) {
    for (let cx = minX; cx <= maxX; cx++) {
      const solid = !inBounds(world, cx, cy) || isSolidIce(world, idx(world.w, cx, cy));
      if (!solid) continue;
      // Closest point test (same predicate as overlapsSolidIce).
      const qx = Math.min(Math.max(player.x, cx), cx + 1);
      const qy = Math.min(Math.max(player.y, cy), cy + 1);
      const dx = player.x - qx;
      const dy = player.y - qy;
      const d2 = dx * dx + dy * dy;
      // Only clamp when this move actually penetrated: a resting contact at
      // exactly `radius` distance (float noise included) is not a collision.
      if (d2 >= r2 || d2 >= r2 - eps) continue;
      collided = true;
      if (axis === 'x') {
        // Moving right: clamp to the *leftmost* blocking cell's left edge;
        // moving left: the *rightmost* blocking cell's right edge.
        if (delta > 0) {
          clamp = Number.isNaN(clamp) ? cx - radius : Math.min(clamp, cx - radius);
        } else {
          clamp = Number.isNaN(clamp) ? cx + 1 + radius : Math.max(clamp, cx + 1 + radius);
        }
      } else {
        if (delta > 0) {
          clamp = Number.isNaN(clamp) ? cy - radius : Math.min(clamp, cy - radius);
        } else {
          clamp = Number.isNaN(clamp) ? cy + 1 + radius : Math.max(clamp, cy + 1 + radius);
        }
      }
    }
  }
  if (collided) {
    if (axis === 'x') player.x = clamp;
    else player.y = clamp;
  }
  return collided;
}

/**
 * Advance the player by one tick: update the grip meter, apply input
 * acceleration, integrate velocity with axis-separated collision against
 * uncracked ice only, then apply grip-dependent friction.
 *
 * `dt` is in seconds. Mutates `player` in place; deterministic.
 */
export function stepPlayer(
  world: World,
  player: PlayerState,
  input: PlayerInput,
  dt: number,
  config: PlayerConfig = DEFAULT_PLAYER_CONFIG,
): void {
  validateConfig(config);
  validateInput(input);
  if (!Number.isFinite(player.x) || !Number.isFinite(player.y) || !Number.isFinite(player.vx) || !Number.isFinite(player.vy)) {
    throw new TypeError('stepPlayer: player state must contain finite numbers');
  }
  if (!Number.isFinite(player.grip) || player.grip < 0 || player.grip > 1) {
    throw new RangeError(`stepPlayer: player.grip must be in [0, 1], got ${player.grip}`);
  }
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new RangeError(`stepPlayer: dt must be a positive finite number, got ${dt}`);
  }

  // 1. Grip meter: drain while gripping, regenerate otherwise.
  if (input.grip) {
    player.grip = Math.max(0, player.grip - config.gripDrainRate * dt);
  } else {
    player.grip = Math.min(1, player.grip + config.gripRegenRate * dt);
  }

  // 2. Input acceleration (diagonals normalised so they are not faster).
  let mx = input.moveX;
  let my = input.moveY;
  const len = Math.hypot(mx, my);
  if (len > 1) {
    mx /= len;
    my /= len;
  }
  player.vx += mx * config.accel * dt;
  player.vy += my * config.accel * dt;

  // Speed cap.
  const speed = Math.hypot(player.vx, player.vy);
  if (speed > config.maxSpeed) {
    const s = config.maxSpeed / speed;
    player.vx *= s;
    player.vy *= s;
  }

  // 3. Integrate with axis-separated collision against uncracked ice only.
  const hitX = moveAxis(world, player, 'x', player.vx * dt, config.radius);
  const hitY = moveAxis(world, player, 'y', player.vy * dt, config.radius);
  if (hitX) player.vx = 0;
  if (hitY) player.vy = 0;

  // 4. Friction: interpolate slide -> grip by the grip meter, exponential decay.
  const friction = config.slideFriction + (config.gripFriction - config.slideFriction) * player.grip;
  const decay = Math.exp(-friction * dt);
  player.vx *= decay;
  player.vy *= decay;
  if (Math.abs(player.vx) < 1e-4) player.vx = 0;
  if (Math.abs(player.vy) < 1e-4) player.vy = 0;
}

/** Flat index of the cell containing the player's centre (for later steps). */
export function playerCellIndex(world: World, player: PlayerState): number {
  const cx = Math.min(world.w - 1, Math.max(0, Math.floor(player.x)));
  const cy = Math.min(world.h - 1, Math.max(0, Math.floor(player.y)));
  return idx(world.w, cx, cy);
}