# GlacierMaze

A single-player browser maze where the walls are ice under stress: you pump
pressure into the glacier to crack open hidden routes, but every crack bleeds
meltwater and pushes the whole shelf toward calving.

![GlacierMaze on desktop](docs/screenshots/desktop.png)
![GlacierMaze on mobile](docs/screenshots/mobile.png)

TypeScript + Vite + Canvas 2D (no game framework), Vitest, strict TS. The
simulation core (`src/core`) is DOM-free, so the same engine runs in the
browser, in the Node CLI, in tests, and in any plugin host.

## Why it's better than a generic maze

| | Dhruv90/Maze-Game | mrpia/arena-maze | Generic maze games | **GlacierMaze** |
| --- | --- | --- | --- | --- |
| The maze changes | No — static picture | No — labyrinth is a solved-once graph | No — walls are immutable | **Yes — the player writes the graph by cracking ice** |
| Has a mechanic | No reward at the end | Freeze power + monsters | Memory only | **Ice stress field, pressure vent, meltwater, calving clock** |
| Skill you can improve | None | Combat reflexes | Memorization | **Reading the stress field, physics routing, risk budgeting** |
| Deterministic / replayable | No seed, no replay | — | No | **Seeded worlds, full JSON state, replay logs** |
| Tests | None | Some | None | **153 Vitest tests incl. balance-band assertions** |
| Solvability proven | No | No | No | **Headless ghost solver proves every seed is winnable** |

A BFS solver trivially wins a static maze. Here, edges are *created by the
player*, and every shortcut costs global stability — so the maze is a mutable
physical system, not a puzzle you solve once.

## Features

- **Ice-as-mechanic** — every cell carries thickness + a stress scalar; stress
  diffuses to neighbours each tick and cells above threshold fracture into new
  passages. The maze graph is written by the player, not the generator.
- **Pressure vent** — Space injects a stress impulse into the wall you face:
  one vent = exactly one crack, but it leaves a stressed halo that only
  becomes dangerous after diffusing back and forth. Brute force is fast now
  and dangerous later.
- **Seismic ping** — E opens a short-range sonar window around the player: a
  radius-limited stress heatmap (not a global toggle), so skilled players can
  "listen" for the thin ice that hides a shortcut.
- **Meltwater** — cracked cells drain downhill into the elevation field;
  flooded corridors slow you, conduct stress faster, and can cut a route you
  already used. Shortcuts are two-way.
- **Calving clock** — sustained regional over-stress starts a visible collapse
  countdown that seals corridors; standing in a collapsing region loses the
  run. A single vent never calves — only repeated abuse does.
- **Ice momentum** — low-friction sliding movement with a grip meter, so
  routing is partly a physics read, not just pathfinding.
- **Deterministic seeded worlds** — same seed = same glacier; every run's
  state is plain JSON (`serializeGame` / `deserializeGame`) for replay and
  fair score comparison.
- **Headless ghost solver** — a perfect-knowledge bot plays the same input
  API and proves each generated seed is solvable.
- **Tuning in one config** — `src/core/config.ts` is the single tuning
  surface, with automated tests asserting the balance band (solve-time
  median, crack budget, delayed-danger curve).
- **Zero-DOM core** — all simulation lives in `src/core` with no canvas or
  window imports, so the same engine runs in Vitest, in the CLI, and inside a
  plugin host.

## Install and run

Requires Node 20+.

```bash
npm install
npm run dev        # local dev server (Vite) — open the printed URL
```

Other commands:

```bash
npm test           # Vitest suite (16 files, 153 tests)
npm run typecheck  # strict tsc --noEmit
npm run build      # production build
npm run preview    # serve the production build
npm run sim -- --seed 7 --bot ghost --max-ticks 20000   # headless ghost solver
```

### Controls

| Key | Action |
| --- | --- |
| WASD / arrows | Move — ice momentum: release and keep sliding |
| Shift | Grip — drains the grip meter, stops the slide |
| Space | Pressure vent — cracks the wall you face |
| E | Seismic ping — short-range stress window around the player |
| R | Restart the current seed |
| Enter | Start a run from the menu (seed from the seed box; shown on screen) |

### CLI (ghost solver)

`src/cli/sim.ts` runs the headless ghost solver — a perfect-knowledge bot
that replays the same input API the browser shell uses, steered by BFS over
the current open cells. It never vents (the base maze is a perfect maze, so
the terminus is reachable without cracking), so a win is a solvability proof.

```bash
npm run sim -- --seed 7 --bot ghost --max-ticks 20000
npm run sim -- --seeds 1,2,3 --max-ticks 20000
```

Output (one line per seed):

```
seed=7 bot=ghost solvable=true ticks=2650 cracks-used=0 vents=0 phase=won score=0
```

Exit code: 0 if every seed is solvable, 1 otherwise, 2 on bad arguments.

## Tests

```bash
npm test
```

16 test files, 153 tests, covering: seeded RNG determinism, byte-identical
state round-trips, maze solvability over 200 seeds, the stress/fracture
field, the reachability invariant (cracks only add edges), ice-momentum
movement with zero wall penetration, volume-conserving water, calving
triggers, engine state-machine transitions and event ordering, renderer draw
snapshots, CLI solvability over 20 seeds, and the **balance band** — median
ghost solve time, one-vent-one-crack budget, and the delayed-danger curve
(halo stress peaks ~1 s after a vent; 10 spread vents never calf, sustained
venting always does).

## Layout

```
src/core/   DOM-free simulation (pure functions, seeded RNG, serialisable state)
src/ui/     thin Canvas 2D renderer + input shell (subscriber to core events)
src/cli/    Node CLI for seed simulation and solvability checks
tests/      Vitest tests
docs/       decisions.md — engineering decisions with context and rejected options
```

## Turn it into a plugin

Yes — the core is a DOM-free package: `src/core` exports the engine with no
Vite-specific imports, state is plain JSON, and time is an explicit fixed
`dt`, so a host can pause, rewind, run headless for tests, or drive N
instances without touching the simulation.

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

## More

- [`docs/decisions.md`](docs/decisions.md) — engineering decisions with
  context and rejected options: the single-file balance surface, the
  reachability invariant (cracks only add edges), the zero-DOM core, seeded
  determinism, volume-conserving water, and the never-venting ghost solver.
- [`CHANGELOG.md`](CHANGELOG.md) — release history.
- [`SENTRY-PLAN.md`](SENTRY-PLAN.md) — the full feature plan and build steps.