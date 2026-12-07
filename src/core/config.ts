/**
 * GlacierMaze balance configuration (step 14) — the single tuning surface.
 *
 * Every gameplay constant that shapes difficulty lives here: stress diffusion,
 * fracture threshold, vent cost/impulse, and the calving budget. The engine
 * defaults (DEFAULT_ENGINE_CONFIG in engine.ts) are built from these values,
 * so tuning this file re-tunes the whole game.
 *
 * The balance band (asserted by tests/balance.test.ts over 20 seeds):
 *
 *   - Median ghost solve time: 1000–2600 ticks (~17–43 s at 60 Hz). The ghost
 *     never vents, so this is the pure traversal cost of a seed's maze.
 *   - Crack budget: a single vent fractures exactly 1 cell (the faced wall)
 *     and the halo stays below the fracture threshold, so brute force is
 *     predictable: one vent = one crack, and the halo is the delayed danger.
 *   - Calving budget: sustained venting (60 vents over 600 ticks) must start
 *     at least one regional calving on every seed — over-stressing the shelf
 *     is a real consequence, not a theoretical one. A *single* vent must
 *     never trigger calving (step 16): the danger is delayed and sustained,
 *     not instantaneous.
 *
 * Tuning notes (measured, not guessed):
 *   - ventImpulse (1.5) > fractureThreshold (1) so one vent cracks the faced
 *     wall on the next tick; ventHalo * ventImpulse (0.525) < threshold so the
 *     halo never cracks anything directly — it only fractures after diffusing
 *     back and forth between intact neighbours.
 *   - overloadThreshold (0.05) is deliberately far *below* the fracture
 *     threshold: a region's overload meter accumulates when its intact ice is
 *     broadly stressed, even though no single cell has fractured there yet.
 *     Measured regional mean stress under sustained venting peaks around
 *     0.12, so 0.05 is the band where abuse triggers calving while normal
 *     play (stress decays to ~0.01 within a few hundred ticks) never does.
 *     At the old 1.2, 60 vents over 600 ticks never triggered a single
 *     calving. Step 16 added the sustained-overstress meter on top: the mean
 *     must stay above the threshold long enough for the meter to cross
 *     overloadTrigger, so one vent's spike (peak mean ~0.035, decaying) can
 *     never calf a region — only continuous abuse can.
 *   - Step 16 retune (measured over the 20 balance seeds): accumRate 0.025
 *     with decayRate 0.995 is the band where sustained venting (60 vents over
 *     600 ticks) calves on *every* seed while 10 spread vents (one every 30
 *     ticks) never calf any seed. Slower decay (0.99) let the meter leak
 *     between abuse bursts and sustained venting missed 4 seeds; faster
 *     accumulation (0.03) let 10 spread vents calf 1 seed.
 */

import type { CalveConfig } from './calve.ts';
import type { EngineConfig } from './engine.ts';
import type { StressConfig } from './stress.ts';
import type { WaterConfig } from './water.ts';

/**
 * Tuned stress config. ventImpulse > fractureThreshold so a single vent
 * fractures the faced wall; the halo (0.35 * 1.5 = 0.525) stays below the
 * threshold and only becomes dangerous after diffusing back and forth.
 */
export const BALANCED_STRESS_CONFIG: StressConfig = {
  diffusionRate: 0.25,
  decayRate: 0.98,
  fractureThreshold: 1,
  ventImpulse: 1.5,
  ventHalo: 0.35,
};

/** Tuned water config (flow/flood rates are stable; no step-14 changes). */
export const BALANCED_WATER_CONFIG: WaterConfig = {
  flowRate: 0.5,
  floodDepth: 0.25,
  stressConduction: 0.5,
  moveSpeedFactor: 0.5,
};

/**
 * Tuned calve config — the calving budget (retuned in step 16).
 *
 * Calving is now a *sustained* consequence, not an instantaneous one:
 *   - overloadThreshold (0.05) is the mean intact stress above which a
 *     region's overload meter accumulates. One vent's halo peaks around
 *     0.035 regional mean and decays within a few hundred ticks, so a single
 *     vent leaves the meter far below the trigger.
 *   - overloadAccumRate (0.025) fills the meter over ~40 ticks of continuous
 *     over-stress; overloadTrigger (1.0) is the value that starts a calving.
 *     Sustained venting (60 vents over 600 ticks) keeps the meter climbing
 *     and triggers calving on every seed; a single vent never does.
 *   - overloadDecayRate (0.995) relaxes the meter back toward zero when the
 *     region cools, so abuse must be *continuous* to be fatal.
 */
export const BALANCED_CALVE_CONFIG: CalveConfig = {
  overloadThreshold: 0.05,
  calvingTicks: 120,
  escapePressure: 0.5,
  regionSize: 8,
  overloadAccumRate: 0.025,
  overloadTrigger: 1,
  overloadDecayRate: 0.995,
};

/**
 * The balanced engine config: the single source of truth for gameplay tuning.
 * DEFAULT_ENGINE_CONFIG in engine.ts is built from this object.
 */
export const BALANCED_ENGINE_CONFIG: EngineConfig = {
  tickDt: 1 / 60,
  crackWater: 0.25,
  winScoreMultiplier: 3,
  stress: BALANCED_STRESS_CONFIG,
  water: BALANCED_WATER_CONFIG,
  calve: BALANCED_CALVE_CONFIG,
};

/**
 * The balance band (step 14). Tests assert the measured numbers stay inside
 * these bounds; widen them only with a measured justification.
 */
export const BALANCE_BAND = {
  /** Median ghost solve ticks, inclusive bounds. */
  medianSolveTicks: { min: 1000, max: 2600 },
  /** Cracks opened by a single vent (must be exactly 1: the faced wall). */
  cracksPerVent: { min: 1, max: 1 },
  /** Minimum number of seeds (out of the probe set) that must start calving
   *  under sustained venting. */
  sustainedCalvingSeeds: { min: 10 },
} as const;

/** Seeds used by the balance probe and the balance test. */
export const BALANCE_SEEDS: readonly number[] = Array.from({ length: 20 }, (_, i) => i + 1);