/**
 * GlacierMaze CLI — headless seed simulation and solvability checks.
 *
 * Usage:
 *   npm run sim -- --seed 7 --bot ghost --max-ticks 20000
 *   npm run sim -- --seeds 1,2,3 --bot ghost --max-ticks 20000
 *
 * The ghost solver is a perfect-knowledge bot: it replays the same input API
 * the browser shell uses (EngineInput), steered by a BFS over the *current*
 * open cells. It never vents — the base maze is a perfect maze, so the
 * terminus is reachable from tick 0 without cracking anything. The run is
 * therefore a solvability proof: if the ghost reaches the terminus within
 * `maxTicks`, the seed is solvable.
 *
 * Output (one line per seed):
 *   seed=7 bot=ghost solvable=true ticks=123 cracks-used=0 vents=0 phase=won
 *
 * Exit code: 0 if every seed is solvable, 1 otherwise.
 *
 * Pure module — no DOM. The `main()` entry point is only invoked when this
 * file is run directly (node src/cli/sim.ts), so tests can import the
 * simulation functions without triggering CLI behaviour.
 */

import {
  idx,
  playerCellIndex,
  startRun,
  step,
  type EngineInput,
  type GameState,
  type World,
} from '../core/index.ts';

/** 4-neighbourhood offsets (grid-orthogonal, matching generate.ts). */
const DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/** Options for a single ghost run. */
export interface SimOptions {
  /** Seed to simulate. */
  seed: number;
  /** Maximum ticks before the run is declared unsolvable. */
  maxTicks: number;
}

/** The result of one ghost run. */
export interface SimResult {
  /** The seed that was simulated. */
  seed: number;
  /** True if the ghost reached the terminus within maxTicks. */
  solvable: boolean;
  /** Ticks elapsed when the run ended (win, loss, or maxTicks). */
  ticks: number;
  /** Cracks opened during the run (crackOpened events). */
  cracksUsed: number;
  /** Vents fired during the run (the ghost never vents, so 0). */
  vents: number;
  /** Final phase of the run. */
  phase: GameState['phase'];
  /** Final score of the run. */
  score: number;
}

/**
 * BFS over open cells (thickness === 0) from `from` to `goal`, returning the
 * full path of flat indices (including both endpoints), or null if the goal is
 * unreachable. Unlike bfsDistance (which stops at the goal), this returns the
 * whole path so the ghost can steer cell-by-cell.
 */
export function bfsPath(world: World, from: number, goal: number): number[] | null {
  const { w, h, cells } = world;
  if (from === goal) return [from];
  const prev = new Int32Array(w * h).fill(-1);
  const seen = new Uint8Array(w * h);
  const queue: number[] = [from];
  seen[from] = 1;
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    const cx = current % w;
    const cy = Math.floor(current / w);
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = idx(w, nx, ny);
      if (seen[ni] === 1 || cells[ni]!.thickness !== 0) continue;
      seen[ni] = 1;
      prev[ni] = current;
      if (ni === goal) {
        // Reconstruct the path from goal back to from, then reverse.
        const path: number[] = [];
        let at = goal;
        while (at !== from) {
          path.push(at);
          at = prev[at]!;
        }
        path.push(from);
        return path.reverse();
      }
      queue.push(ni);
    }
  }
  return null;
}

/**
 * The ghost's steering policy: given the current state, produce the EngineInput
 * for this tick. Perfect knowledge — BFS over the current open cells from the
 * player's cell to the terminus, then steer toward the centre of the next cell
 * on the path. The ghost never vents (the base maze is already solvable), so
 * cracks-used stays 0 and the run proves solvability without stress.
 */
export function ghostInput(state: GameState): EngineInput {
  const { world, player, terminus } = state;
  if (world === null || player === null || terminus === null) {
    return { player: { moveX: 0, moveY: 0, grip: false }, vent: null };
  }
  const from = playerCellIndex(world, player);
  const path = bfsPath(world, from, terminus);
  if (path === null || path.length < 2) {
    // Already at the terminus (or unreachable): stand still.
    return { player: { moveX: 0, moveY: 0, grip: false }, vent: null };
  }
  const next = path[1]!;
  const targetX = (next % world.w) + 0.5;
  const targetY = Math.floor(next / world.w) + 0.5;
  const dx = targetX - player.x;
  const dy = targetY - player.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    return { player: { moveX: 0, moveY: 0, grip: false }, vent: null };
  }
  // Grip when close to the target so the slide does not overshoot into a wall.
  const grip = len < 0.6;
  return {
    player: { moveX: dx / len, moveY: dy / len, grip },
    vent: null,
  };
}

/**
 * Run the ghost solver on a seed. Returns a SimResult describing whether the
 * seed is solvable and how the run went. Deterministic: same seed + same
 * maxTicks => same result.
 */
export function runGhost(seed: number, maxTicks: number): SimResult {
  if (!Number.isInteger(seed)) {
    throw new RangeError(`runGhost: seed must be an integer, got ${String(seed)}`);
  }
  if (!Number.isInteger(maxTicks) || maxTicks <= 0) {
    throw new RangeError(`runGhost: maxTicks must be a positive integer, got ${String(maxTicks)}`);
  }
  let state = startRun(seed);
  let cracksUsed = 0;
  let ticks = 0;
  while (state.phase === 'playing' && ticks < maxTicks) {
    const input = ghostInput(state);
    const { state: next, events } = step(state, input);
    for (const e of events) {
      if (e.type === 'crackOpened') cracksUsed++;
    }
    state = next;
    ticks++;
  }
  return {
    seed,
    solvable: state.phase === 'won',
    ticks: state.ticks,
    cracksUsed,
    vents: state.vents,
    phase: state.phase,
    score: state.score,
  };
}

/** Format a SimResult as the single-line CLI output. */
export function formatResult(result: SimResult): string {
  return [
    `seed=${result.seed}`,
    `bot=ghost`,
    `solvable=${result.solvable}`,
    `ticks=${result.ticks}`,
    `cracks-used=${result.cracksUsed}`,
    `vents=${result.vents}`,
    `phase=${result.phase}`,
    `score=${result.score}`,
  ].join(' ');
}

/** Parsed command-line arguments. */
export interface CliArgs {
  /** Seeds to simulate (one or more). */
  seeds: number[];
  /** Bot name (only 'ghost' is supported). */
  bot: string;
  /** Maximum ticks per run. */
  maxTicks: number;
}

/**
 * Parse argv (the arguments after the script path) into CliArgs. Throws on
 * invalid input. Supports:
 *   --seed <n> | --seeds <n,n,...>
 *   --bot <name>
 *   --max-ticks <n>
 */
export function parseArgs(argv: readonly string[]): CliArgs {
  let seed: number | null = null;
  let seeds: number[] | null = null;
  let bot = 'ghost';
  let maxTicks = 20000;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg) {
      case '--seed': {
        const raw = argv[++i];
        if (raw === undefined) throw new Error('--seed requires a value');
        // Hardened (step 19): a clean non-negative integer literal only —
        // no whitespace, decimals, signs, exponents, or hex coercion.
        if (!/^\d+$/.test(raw)) {
          throw new Error(`--seed must be a non-negative integer, got ${JSON.stringify(raw)}`);
        }
        seed = parseUint(raw, '--seed');
        break;
      }
      case '--seeds': {
        const raw = argv[++i];
        if (raw === undefined) throw new Error('--seeds requires a value');
        // Hardened (step 19): every entry must be a clean non-negative
        // integer literal. Malformed entries (empty parts, whitespace,
        // decimals, signs, exponents, hex) are rejected with an error naming
        // the offending entry — never coerced or silently dropped.
        const parts = raw.split(',');
        seeds = parts.map((part, j) => {
          if (!/^\d+$/.test(part)) {
            throw new Error(`--seeds entry ${j + 1} must be a non-negative integer, got ${JSON.stringify(part)}`);
          }
          return parseUint(part, `--seeds entry ${j + 1}`);
        });
        if (seeds.length === 0) throw new Error('--seeds requires at least one seed');
        break;
      }
      case '--bot': {
        const raw = argv[++i];
        if (raw === undefined) throw new Error('--bot requires a value');
        bot = raw;
        break;
      }
      case '--max-ticks': {
        const raw = argv[++i];
        if (raw === undefined) throw new Error('--max-ticks requires a value');
        maxTicks = parseInt(raw, 10);
        if (!Number.isInteger(maxTicks) || maxTicks <= 0) {
          throw new Error(`--max-ticks must be a positive integer, got ${raw}`);
        }
        break;
      }
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }

  if (bot !== 'ghost') {
    throw new Error(`unknown bot: ${bot} (only 'ghost' is supported)`);
  }
  if (seed !== null && seeds !== null) {
    throw new Error('--seed and --seeds are mutually exclusive');
  }
  if (seed === null && seeds === null) {
    throw new Error('one of --seed or --seeds is required');
  }
  return {
    seeds: seeds ?? [seed!],
    bot,
    maxTicks,
  };
}

function parseUint(raw: string, label: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || !Number.isFinite(n)) {
    throw new Error(`${label} must be a non-negative integer, got ${raw}`);
  }
  return n;
}

/**
 * Run the CLI: parse argv, simulate each seed, print one line per seed, and
 * return the process exit code (0 if all solvable, 1 otherwise).
 */
export function main(argv: readonly string[]): number {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.stderr.write('usage: npm run sim -- --seed <n> | --seeds <n,n,...> [--bot ghost] [--max-ticks <n>]\n');
    return 2;
  }
  let allSolvable = true;
  for (const seed of args.seeds) {
    const result = runGhost(seed, args.maxTicks);
    process.stdout.write(`${formatResult(result)}\n`);
    if (!result.solvable) allSolvable = false;
  }
  return allSolvable ? 0 : 1;
}

// Only run main() when this file is executed directly (not when imported by
// tests). import.meta.url is the module URL; process.argv[1] is the entry.
const invokedDirectly =
  typeof process !== 'undefined' &&
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}