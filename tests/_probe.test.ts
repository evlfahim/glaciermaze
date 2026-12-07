import { describe, it } from 'vitest';
import { createGameState, idx, regionMeanStress, step, type EngineConfig } from '../src/core/index.ts';

const FAST: EngineConfig = {
  tickDt: 1 / 60,
  crackWater: 0.25,
  winScoreMultiplier: 3,
  stress: { diffusionRate: 0.25, decayRate: 0.98, fractureThreshold: 1, ventImpulse: 1.5, ventHalo: 0.35 },
  water: { flowRate: 0.5, floodDepth: 0.25, stressConduction: 0.5, moveSpeedFactor: 0.5 },
  calve: { overloadThreshold: 1.2, calvingTicks: 3, escapePressure: 0.5, regionSize: 8 },
};

describe('probe', () => {
  it('stress 1.05 stays intact', () => {
    const state = createGameState();
    const world = { w: 8, h: 1, seed: 7, tick: 0, cells: Array.from({ length: 8 }, () => ({ thickness: 1, stress: 0, elevation: 0, water: 0, cracked: false })) };
    for (let x = 0; x < 6; x++) world.cells[idx(8, x, 0)]!.thickness = 0;
    state.phase = 'playing';
    state.world = world;
    state.player = { x: 0.5, y: 0.5, vx: 0, vy: 0, grip: 1 };
    state.calve = { calvings: [] };
    state.terminus = idx(8, 7, 0);
    state.seed = 7;
    world.cells[idx(8, 6, 0)]!.stress = 1.05;
    world.cells[idx(8, 7, 0)]!.stress = 1.05;
    let s = state;
    for (let i = 0; i < 8 && s.phase === 'playing'; i++) {
      const r = step(s, { player: { moveX: 0, moveY: 0, grip: false }, vent: null }, FAST);
      console.log('tick', i, 'phase', r.state.phase, 'events', JSON.stringify(r.events.map(e => e.type)), 'mean', regionMeanStress(r.state.world!, 0, 0, FAST.calve).toFixed(3));
      s = r.state;
    }
    console.log('final', s.phase);
  });
});
