/**
 * GlacierMaze core — DOM-free simulation package.
 *
 * Everything in src/core must be pure: no canvas, no window, no DOM.
 * The same engine runs in Vitest, the Node CLI (src/cli), and any plugin host.
 *
 * Later steps will add: rng.ts, types.ts, generate.ts, stress.ts, cracks.ts,
 * player.ts, water.ts, calve.ts, engine.ts.
 */

export { createRng, type Rng } from './rng.ts';
export {
  generateWorld,
  bfsDistance,
  type GenerateOptions,
  type GeneratedWorld,
} from './generate.ts';
export {
  applyVent,
  stepStress,
  DEFAULT_STRESS_CONFIG,
  type StressConfig,
} from './stress.ts';
export {
  openCrack,
  ventCrack,
  countOpenEdges,
  revealHiddenPaths,
  type CrackResult,
} from './cracks.ts';
export {
  stepWater,
  conductWaterStress,
  totalWater,
  isFlooded,
  speedFactorAt,
  DEFAULT_WATER_CONFIG,
  type WaterConfig,
} from './water.ts';
export {
  checkOverload,
  createCalveState,
  collapseRegion,
  isBlockedByCalving,
  isCalving,
  predictSealedCells,
  regionCells,
  regionMeanStress,
  regionOf,
  regionOverloadMeter,
  startCalving,
  stepCalving,
  DEFAULT_CALVE_CONFIG,
  type CalveConfig,
  type CalveState,
  type Calving,
} from './calve.ts';
export {
  createPlayer,
  stepPlayer,
  isSolidIce,
  overlapsSolidIce,
  playerCellIndex,
  DEFAULT_PLAYER_CONFIG,
  type PlayerConfig,
  type PlayerState,
  type PlayerInput,
} from './player.ts';
export {
  createGameState,
  startRun,
  step,
  computeScore,
  serializeGame,
  deserializeGame,
  clampIntent,
  validateVentTarget,
  CorruptSaveError,
  NO_INPUT,
  DEFAULT_ENGINE_CONFIG,
  type EngineConfig,
  type EngineInput,
  type GameEvent,
  type GamePhase,
  type GameState,
} from './engine.ts';
export {
  stressWindow,
  PING_RADIUS,
  type PingReading,
} from './ping.ts';
export {
  createCell,
  createWorld,
  deserialize,
  idx,
  inBounds,
  serialize,
  MODEL_VERSION,
  type Cell,
  type World,
} from './types.ts';
export {
  BALANCED_ENGINE_CONFIG,
  BALANCED_STRESS_CONFIG,
  BALANCED_WATER_CONFIG,
  BALANCED_CALVE_CONFIG,
  BALANCE_BAND,
  BALANCE_SEEDS,
} from './config.ts';

/** Version of the core simulation contract; bump on breaking state changes. */
export const CORE_VERSION = '0.1.0' as const;

/** Placeholder so the barrel has a real, testable export from step 1. */
export function coreVersion(): string {
  return CORE_VERSION;
}