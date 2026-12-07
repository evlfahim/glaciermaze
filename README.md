# GlacierMaze

A single-player browser maze where the walls are ice under stress: you pump
pressure into the glacier to crack open hidden routes, but every crack bleeds
meltwater and pushes the whole shelf toward calving.

Built with TypeScript + Vite + Canvas 2D (no game framework), Vitest for
tests, strict TS. The simulation core (`src/core`) is DOM-free, so the same
engine runs in the browser, in the Node CLI, in tests, and in any plugin host.

## Run it

```bash
npm install
npm run dev        # local dev server (Vite) — open the printed URL
npm test           # Vitest suite (14 files, all green)
npm run typecheck  # strict tsc --noEmit
npm run build      # production build
npm run sim -- --seed 7 --bot ghost --max-ticks 20000   # headless ghost solver
```

## Controls

| Key | Action |
| --- | --- |
| WASD / arrows | Move — ice momentum: release and keep sliding |
| Shift | Grip — drains the grip meter, stops the slide |
| Space | Pressure vent — cracks the wall you face |
| E | Seismic ping — short-range stress window around the player (radius-limited, not a global heatmap) |
| R | Restart the current seed |
| Enter | Start a run from the menu (seed from the seed box; the seed is shown on screen) |

## The ice-pressure mechanic

The maze is a mutable physical system, not a solved-once graph:

- **Stress field.** Every cell carries ice thickness and a stress scalar.
  Each tick, stress diffuses to intact neighbours and decays; cells pushed
  above the fracture threshold crack open into new passages. The maze graph
  is written by the player, not the generator.
- **Pressure vent.** Space injects a stress impulse into the wall you face
  (plus a weaker halo into its neighbours). One vent = exactly one crack —
  the faced wall — but the halo stays just below the fracture threshold and
  only becomes dangerous after diffusing back and forth. Brute force is fast
  now and dangerous later.
- **Seismic ping.** E opens a short-range sonar window around the player:
  a radius-limited stress heatmap (default 6 cells) plus a faint rim at the
  window's edge, so skilled players can "listen" for the thin ice that hides
  a shortcut without ever seeing the whole shelf at once. The window
  computation is pure core logic (`stressWindow` in `src/core/ping.ts`).
- **Meltwater.** Cracked cells bleed water that drains downhill into the
  elevation field. Flooded corridors slow you, conduct stress faster, and can
  cut a route you already used — shortcuts are two-way.
- **Calving clock.** When a region's intact ice is broadly over-stressed, a
  sustained-overstress meter starts filling; only when the meter crosses its
  trigger does a visible collapse countdown start (a single vent's spike
  decays long before the meter fills, so one vent never calves a region).
  When the countdown expires the region seals and shatters, pushing escape
  pressure into the surrounding ice. Standing in a collapsing region loses
  the run. The win condition is reaching the blue-ice terminus before the
  shelf under you goes.
- **Ice momentum.** Movement is low-friction sliding with a grip meter, so
  routing is partly a physics read, not just pathfinding.
- **Deterministic worlds.** Same seed = same glacier. Every run's state is
  plain JSON (`serializeGame` / `deserializeGame`), so runs can be replayed
  and scores compared fairly.

## CLI (ghost solver)

`src/cli/sim.ts` runs the headless ghost solver — a perfect-knowledge bot that
replays the same input API the browser shell uses, steered by BFS over the
current open cells. It never vents (the base maze is a perfect maze, so the
terminus is reachable without cracking), so a win is a solvability proof.

```bash
npm run sim -- --seed 7 --bot ghost --max-ticks 20000
npm run sim -- --seeds 1,2,3 --max-ticks 20000
```

Output (one line per seed):

```
seed=7 bot=ghost solvable=true ticks=2650 cracks-used=0 vents=0 phase=won score=0
```

Exit code: 0 if every seed is solvable, 1 otherwise, 2 on bad arguments.

## Layout

```
src/core/   DOM-free simulation (pure functions, seeded RNG, serialisable state)
src/ui/     thin Canvas 2D renderer + input shell (subscriber to core events)
src/cli/    Node CLI for seed simulation and solvability checks
tests/      Vitest tests
docs/       decisions.md — engineering decisions with context and rejected options
```

## Balance

All gameplay tuning lives in `src/core/config.ts` — the single tuning surface
(`BALANCED_ENGINE_CONFIG`, built into `DEFAULT_ENGINE_CONFIG`). The balance
band, asserted by `tests/balance.test.ts` over 20 seeds:

- **Median ghost solve time:** 1000–2600 ticks (~17–43 s at 60 Hz).
- **Crack budget:** one vent = exactly one crack (the faced wall); the halo
  (0.35 × 1.5 = 0.525) stays below the fracture threshold of 1 and only
  becomes dangerous after diffusing back and forth.
- **Calving budget:** sustained venting (60 vents over 600 ticks) starts a
  regional calving on every seed. The overload threshold (0.05) sits below
  the fracture threshold on purpose: a region calves when its intact ice is
  *broadly* stressed, which is what makes abuse accumulate stress instead of
  dissipating it (measured regional mean peaks ~0.12 under abuse, ~0.01 in
  normal play). Calving is a *sustained* consequence, not an instantaneous
  one: the overload meter fills at 0.025/tick above the threshold and relaxes
  at 0.995/tick below it, so 10 spread vents (one every 30 ticks) never calf
  any seed while continuous abuse calves every seed — the danger of a vent is
  delayed (the halo peaks seconds later) and only fatal when repeated.
- **Delayed-danger curve (step 17, measured):** after a single vent, the
  neighbouring region's halo stress peaks 64–72 ticks (~1 s at 60 Hz) after
  the vent and stays far below the overload threshold; the vented region's
  own mean stress peaks on tick 0 but stays above 20% of its peak for at
  least 70 ticks (~1.2 s) before cooling. Both curves are asserted by
  `tests/balance.test.ts`, so a tuning change that makes the danger
  instantaneous (or that makes a single vent fatal) fails the suite.

Widen the band in `BALANCE_BAND` only with a measured justification — the
test fails otherwise.

## Decisions

See [`docs/decisions.md`](docs/decisions.md) for the engineering decisions
with context and rejected options: the single-file balance surface, the
reachability invariant (cracks only add edges), the zero-DOM core, seeded
determinism, volume-conserving water, and the never-venting ghost solver.

## Turn it into a plugin

The core is a DOM-free package: `src/core` exports the engine with no Vite-
specific imports, state is plain JSON, and time is an explicit fixed `dt`, so
a host can pause, rewind, run headless for tests, or drive N instances
without touching the simulation.

### Core API

```ts
import {
  createGameState, startRun, step, serializeGame, deserializeGame,
  NO_INPUT, DEFAULT_ENGINE_CONFIG,
  type GameState, type EngineInput, type GameEvent,
} from 'glaciermaze-core';

// Lifecycle
const menu = createGameState();                       // phase: 'menu'
let state = startRun(7);                              // phase: 'playing', seed 7

// Fixed-dt tick: input in, new state + ordered events out.
const input: EngineInput = {
  player: { moveX: 1, moveY: 0, grip: false },        // -1..1 movement intent
  vent: null,                                         // flat cell index to vent, or null
};
const { state: next, events } = step(state, input, DEFAULT_ENGINE_CONFIG);
// events: GameEvent[] in tick order —
//   crackOpened | cellFlooded | calvingStarted | regionCalved | won | lost

// Serialisation (deterministic JSON, fixed key order)
const json = serializeGame(state);
const restored = deserializeGame(json);               // byte-identical round-trip
```

Determinism contract: same seed + same input sequence + same config =
identical state at every tick. `CORE_VERSION` in the barrel marks the state
contract; bump it on breaking changes.

### plugin.manifest.json

```json
{
  "id": "sentry.glaciermaze",
  "name": "GlacierMaze",
  "version": "0.1.0",
  "entry": "plugin-host.js",
  "api": {
    "create": "createEngine({ seed, config }) -> GameState",
    "step": "step(state, input, dt) -> { state, events }",
    "serialize": "serializeGame(state) -> string",
    "deserialize": "deserializeGame(json) -> GameState",
    "renderHook": "onEvents(events, canvas) — host-provided draw callback"
  },
  "tickHz": 60
}
```

### Host adapter example

A ~40-line adapter that instantiates the engine on a fixed 60 Hz tick, feeds
it host input, and hands the state to the host's canvas:

```js
// plugin-host.js — generic host adapter; no GlacierMaze internals needed.
import {
  createGameState, startRun, step, serializeGame, deserializeGame,
  DEFAULT_ENGINE_CONFIG,
} from '@sentry/glaciermaze-core';

const TICK_MS = 1000 / 60; // the engine's fixed dt is 1/60 s

export function createEngine({ seed, config = DEFAULT_ENGINE_CONFIG }) {
  let state = startRun(seed, config);
  let input = { player: { moveX: 0, moveY: 0, grip: false }, vent: null };

  return {
    // Host calls this once per frame with its own input mapping.
    setInput(next) { input = next; },
    // One deterministic tick; returns state + typed events for the render hook.
    tick() {
      const out = step(state, input, config);
      state = out.state;
      return { state, events: out.events };
    },
    // Pause/rewind/score-comparison come free: state is plain JSON.
    save() { return serializeGame(state); },
    load(json) { state = deserializeGame(json); },
    getState() { return state; },
  };
}

// Host wiring sketch: drive the engine on a fixed timer, never on rAF alone,
// so simulation time stays deterministic regardless of frame rate.
export function attach(host, canvas, seed) {
  const engine = createEngine({ seed });
  let timer = null;
  host.onInput = (input) => engine.setInput(input);
  const loop = () => {
    const { state, events } = engine.tick();
    host.render(canvas, state, events); // host-provided draw callback
    if (state.phase === 'playing') timer = setTimeout(loop, TICK_MS);
  };
  host.onStart(() => { if (!timer) loop(); });
  host.onStop(() => { clearTimeout(timer); timer = null; });
}
```

Because `step` is pure and `dt` explicit, the host can also run the engine
headless (no canvas at all) for tests or replay — exactly how `src/cli/sim.ts`
and `tests/balance.test.ts` consume it.

See `SENTRY-PLAN.md` for the full feature plan and build steps.