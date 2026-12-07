/**
 * Temporary balance probe (step 14): measures ghost solve times and vent
 * crack behaviour across seeds with the current default config.
 * Deleted before commit.
 */
import { runGhost } from '../src/cli/sim.ts';
import {
  applyVent,
  checkOverload,
  createCalveState,
  DEFAULT_ENGINE_CONFIG,
  DEFAULT_STRESS_CONFIG,
  generateWorld,
  idx,
  stepCalving,
  stepStress,
  type World,
} from '../src/core/index.ts';

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

// 1. Ghost solve times.
const ticks: number[] = [];
for (let seed = 1; seed <= 30; seed++) {
  const r = runGhost(seed, 20000);
  ticks.push(r.ticks);
}
console.log('ghost ticks: min', Math.min(...ticks), 'median', median(ticks), 'max', Math.max(...ticks));
console.log('all ticks:', ticks.join(','));

// 2. Vent probe: vent the wall faced from the start cell, count fractures.
function ventProbe(world: World, ticksToObserve: number): number {
  const w = world.w;
  let target = -1;
  for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
    const ni = idx(w, 1 + dx, 1 + dy);
    if (world.cells[ni]!.thickness > 0 && !world.cells[ni]!.cracked) {
      target = ni;
      break;
    }
  }
  if (target < 0) return 0;
  applyVent(world, target % w, Math.floor(target / w), DEFAULT_STRESS_CONFIG);
  let cracks = stepStress(world, DEFAULT_STRESS_CONFIG).length;
  for (let t = 1; t < ticksToObserve; t++) {
    cracks += stepStress(world, DEFAULT_STRESS_CONFIG).length;
  }
  return cracks;
}

const cracksPerVent: number[] = [];
for (let seed = 1; seed <= 30; seed++) {
  const { world } = generateWorld(seed);
  cracksPerVent.push(ventProbe(world, 300));
}
console.log('cracks per vent: median', median(cracksPerVent), 'values', cracksPerVent.join(','));

// 3. Sustained venting: vent every 10 ticks for 600 ticks, count cracks + calving.
function sustainedVentProbe(seed: number): { cracks: number; calvingStarted: boolean } {
  const { world } = generateWorld(seed);
  const w = world.w;
  let cracks = 0;
  let calvingStarted = false;
  const calveState = createCalveState();
  for (let t = 0; t < 600; t++) {
    if (t % 10 === 0) {
      let target = -1;
      for (let i = 0; i < world.cells.length; i++) {
        if (world.cells[i]!.thickness > 0 && !world.cells[i]!.cracked) { target = i; break; }
      }
      if (target >= 0) {
        applyVent(world, target % w, Math.floor(target / w), DEFAULT_STRESS_CONFIG);
      }
    }
    const started = checkOverload(world, calveState, DEFAULT_ENGINE_CONFIG.calve);
    if (started.length > 0) calvingStarted = true;
    cracks += stepStress(world, DEFAULT_STRESS_CONFIG).length;
    stepCalving(world, calveState, DEFAULT_ENGINE_CONFIG.calve);
  }
  return { cracks, calvingStarted };
}

const sustained: Array<{ cracks: number; calvingStarted: boolean }> = [];
for (let seed = 1; seed <= 10; seed++) {
  sustained.push(sustainedVentProbe(seed));
}
console.log('sustained vent cracks:', sustained.map((s) => s.cracks).join(','));
console.log('sustained calving started:', sustained.map((s) => s.calvingStarted).join(','));