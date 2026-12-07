# GlacierMaze

A single-player browser maze where the walls are ice under stress: you pump
pressure into the glacier to crack open hidden routes, but every crack bleeds
meltwater and pushes the whole shelf toward calving.

Built with TypeScript + Vite + Canvas 2D (no game framework), Vitest for
tests, strict TS. The simulation core (`src/core`) is DOM-free so it runs in
tests, a Node CLI, and any plugin host.

## Status

Step 1 of the build plan is complete: project scaffolded, Vitest wired,
strict tsconfig, `src/core` / `src/ui` / `src/cli` folders created, and a
passing smoke test. Core simulation modules so far: seeded RNG, data model
with serialisation, maze generation with BFS solvability, the stress field
(diffusion/decay/fracture), crack opening with the reachability invariant
(cracks only add edges; the terminus stays reachable), meltwater drainage
(head-driven, volume-conserving, never uphill), player movement with ice
momentum and grip, and calving (regional stress overload starts a countdown
that seals corridors, shatters the region, and pushes escape pressure into
the surrounding ice). The game shell (engine state machine, renderer, ghost
solver, CLI) lands in later steps.

## Run it

```bash
npm install
npm run dev        # local dev server (Vite)
npm test           # Vitest suite (must stay green)
npm run typecheck  # strict tsc --noEmit
npm run build      # production build
npm run sim -- --seed 7 --bot ghost --max-ticks 20000   # headless ghost solver
```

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
```

## Controls

- WASD / arrows — move (ice momentum: release and keep sliding)
- Shift — grip (drains the grip meter, stops the slide)
- Space — pressure vent (cracks the wall you face)
- E — seismic ping (toggle the stress heatmap)
- R — restart the current seed
- Enter — start a run from the menu (seed from the seed box; the seed is shown on screen)

See `SENTRY-PLAN.md` for the full feature plan and build steps.