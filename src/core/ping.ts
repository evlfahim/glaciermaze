/**
 * GlacierMaze seismic ping — the short-range stress readout.
 *
 * The plan's seismic ping is a *sonar window around the player*, not a
 * global full-map heatmap: pressing E lets the player "listen" for the thin
 * ice that hides a shortcut, but only within a radius of the player's own
 * cell. This module is the pure, DOM-free computation behind that readout:
 *
 *   - PING_RADIUS (default 6 cells): the window size. Cells whose centre is
 *     more than `radius` away (Euclidean, in cell units) from the source are
 *     never reported, so the readout is genuinely local.
 *   - stressWindow(): the stress field clipped to the radius window — the
 *     flat indices of stressed intact cells inside the window, sorted
 *     row-major, each paired with its stress value. This is what the seismic
 *     ping draws as a heatmap (src/ui/render.ts).
 *
 * Design notes:
 *   - The window is centred on the player's *cell*, so the readout is stable
 *     while the player slides within a cell (no per-frame flicker).
 *   - Only intact cells carry stress (cracked cells conduct nothing), so the
 *     window reports intact cells only; open passages are already visible.
 *   - Pure function of (world, source, radius): no mutation, no DOM.
 */

import { idx, inBounds, type World } from './types.ts';

/** Default ping window radius in cells (Euclidean, from the source cell centre). */
export const PING_RADIUS = 6;

/** One reading inside the ping window: a cell index and its stress value. */
export interface PingReading {
  /** Flat cell index (row-major over the world). */
  cell: number;
  /** Stress carried by the cell at read time (always > 0). */
  stress: number;
}

/** True if the cell is intact ice that can carry stress. */
function isIntact(world: World, i: number): boolean {
  const cell = world.cells[i]!;
  return !cell.cracked && cell.thickness > 0;
}

/**
 * The seismic ping readout: every intact cell within `radius` cells of
 * (sx, sy) whose stress is above zero, sorted row-major. Cells outside the
 * radius window are never reported, even if they are stressed — the readout
 * is a short-range sonar window, not a global heatmap.
 *
 * `radius` must be a positive finite number; (sx, sy) must be in bounds.
 */
export function stressWindow(
  world: World,
  sx: number,
  sy: number,
  radius: number = PING_RADIUS,
): PingReading[] {
  if (!(radius > 0 && Number.isFinite(radius))) {
    throw new RangeError(`stressWindow: radius must be > 0, got ${String(radius)}`);
  }
  if (!inBounds(world, sx, sy)) {
    throw new RangeError(`stressWindow: (${sx}, ${sy}) is out of bounds for a ${world.w}x${world.h} world`);
  }
  const readings: PingReading[] = [];
  const r2 = radius * radius;
  for (let y = 0; y < world.h; y++) {
    for (let x = 0; x < world.w; x++) {
      const dx = x - sx;
      const dy = y - sy;
      if (dx * dx + dy * dy > r2) continue; // outside the sonar window
      const i = idx(world.w, x, y);
      if (!isIntact(world, i)) continue;
      const stress = world.cells[i]!.stress;
      if (stress > 0) readings.push({ cell: i, stress });
    }
  }
  // Row-major scan order already yields sorted indices; sort explicitly so the
  // contract holds regardless of scan direction.
  readings.sort((a, b) => a.cell - b.cell);
  return readings;
}