/**
 * GlacierMaze core data model.
 *
 * The world is a flat grid of cells. Every cell carries the physical
 * quantities the simulation needs:
 *   - thickness: how much intact ice remains (0 = gone)
 *   - stress:    accumulated mechanical stress (drives fracture, step 5)
 *   - elevation: terrain height (drives meltwater flow, step 8)
 *   - water:     meltwater volume sitting on the cell
 *   - cracked:   whether the cell has fractured into a passage
 *
 * All values are plain JSON-safe numbers/booleans so the whole World can be
 * serialised for replay, debugging, and plugin hosts. Pure module — no DOM.
 *
 * Serialisation contract:
 *   serialize(world)   -> deterministic JSON string (fixed key order)
 *   deserialize(json)  -> World, validated; throws on malformed input
 *   Round-trip property: serialize(deserialize(serialize(w))) === serialize(w)
 *   (byte-identical), and deserialize(serialize(w)) deep-equals w.
 */

/** One cell of the glacier grid. */
export interface Cell {
  /** Remaining intact ice thickness; 0 means the cell is fully broken. */
  thickness: number;
  /** Accumulated mechanical stress; fractures when above threshold. */
  stress: number;
  /** Terrain elevation; meltwater drains toward lower neighbours. */
  elevation: number;
  /** Meltwater volume currently on the cell. */
  water: number;
  /** True once the cell has fractured open into a passage. */
  cracked: boolean;
}

/** The full simulation world: a w×h grid plus run metadata. */
export interface World {
  /** Grid width in cells. */
  w: number;
  /** Grid height in cells. */
  h: number;
  /** Flat cell array, row-major: index = y * w + x. Length is always w * h. */
  cells: Cell[];
  /** Seed the world was generated from (uint32). */
  seed: number;
  /** Simulation ticks elapsed since world creation. */
  tick: number;
}

/** Envelope written by serialize(); `v` is the data-model version. */
interface SerializedWorld {
  v: number;
  w: number;
  h: number;
  seed: number;
  tick: number;
  cells: Cell[];
}

/** Current data-model version; bump when the shape changes incompatibly. */
export const MODEL_VERSION = 1;

/** Flat-array index for cell (x, y) in a w×h world. */
export function idx(w: number, x: number, y: number): number {
  return y * w + x;
}

/** True if (x, y) lies inside the grid. */
export function inBounds(world: Pick<World, 'w' | 'h'>, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < world.w && y < world.h;
}

/** Create a cell with explicit values (used by generators and tests). */
export function createCell(init: Partial<Cell> = {}): Cell {
  return {
    thickness: init.thickness ?? 1,
    stress: init.stress ?? 0,
    elevation: init.elevation ?? 0,
    water: init.water ?? 0,
    cracked: init.cracked ?? false,
  };
}

/** Create an empty w×h world filled with uniform cells. */
export function createWorld(w: number, h: number, seed: number, fill: Partial<Cell> = {}): World {
  if (!Number.isInteger(w) || w <= 0 || !Number.isInteger(h) || h <= 0) {
    throw new RangeError(`createWorld requires positive integer dimensions, got (${w}, ${h})`);
  }
  const cells: Cell[] = new Array(w * h);
  for (let i = 0; i < w * h; i++) {
    cells[i] = createCell(fill);
  }
  return { w, h, cells, seed: seed >>> 0, tick: 0 };
}

function assertFiniteNumber(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number, got ${String(value)}`);
  }
}

function parseCell(raw: unknown, label: string): Cell {
  if (typeof raw !== 'object' || raw === null) {
    throw new TypeError(`${label} must be an object`);
  }
  const c = raw as Record<string, unknown>;
  assertFiniteNumber(c['thickness'], `${label}.thickness`);
  assertFiniteNumber(c['stress'], `${label}.stress`);
  assertFiniteNumber(c['elevation'], `${label}.elevation`);
  assertFiniteNumber(c['water'], `${label}.water`);
  if (typeof c['cracked'] !== 'boolean') {
    throw new TypeError(`${label}.cracked must be a boolean`);
  }
  // Rebuild with a fixed key order so re-serialisation is byte-identical.
  return {
    thickness: c['thickness'],
    stress: c['stress'],
    elevation: c['elevation'],
    water: c['water'],
    cracked: c['cracked'],
  };
}

/**
 * Serialise a world to a deterministic JSON string.
 * Key order is fixed (version, w, h, seed, tick, cells; per-cell fixed order),
 * so the same world always produces the same bytes.
 */
export function serialize(world: World): string {
  const envelope: SerializedWorld = {
    v: MODEL_VERSION,
    w: world.w,
    h: world.h,
    seed: world.seed,
    tick: world.tick,
    cells: world.cells.map((cell) => ({
      thickness: cell.thickness,
      stress: cell.stress,
      elevation: cell.elevation,
      water: cell.water,
      cracked: cell.cracked,
    })),
  };
  return JSON.stringify(envelope);
}

/**
 * Deserialise a world from JSON produced by serialize().
 * Validates shape and finiteness; throws TypeError/RangeError on bad input.
 */
export function deserialize(json: string): World {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new TypeError(`deserialize: invalid JSON (${String(err)})`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TypeError('deserialize: expected a JSON object');
  }
  const env = raw as Record<string, unknown>;
  if (env['v'] !== MODEL_VERSION) {
    throw new RangeError(`deserialize: unsupported model version ${String(env['v'])} (expected ${MODEL_VERSION})`);
  }
  assertFiniteNumber(env['w'], 'w');
  assertFiniteNumber(env['h'], 'h');
  assertFiniteNumber(env['seed'], 'seed');
  assertFiniteNumber(env['tick'], 'tick');
  if (!Number.isInteger(env['w']) || !Number.isInteger(env['h']) || env['w'] <= 0 || env['h'] <= 0) {
    throw new RangeError(`deserialize: w and h must be positive integers, got (${env['w']}, ${env['h']})`);
  }
  if (!Array.isArray(env['cells'])) {
    throw new TypeError('deserialize: cells must be an array');
  }
  const expected = env['w'] * env['h'];
  if (env['cells'].length !== expected) {
    throw new RangeError(`deserialize: expected ${expected} cells, got ${env['cells'].length}`);
  }
  const cells = env['cells'].map((cell, i) => parseCell(cell, `cells[${i}]`));
  return { w: env['w'], h: env['h'], cells, seed: env['seed'], tick: env['tick'] };
}