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

## Balance (step 14)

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
  normal play).

Widen the band in `BALANCE_BAND` only with a measured justification — the
test fails otherwise.

## Controls

- WASD / arrows — move (ice momentum: release and keep sliding)
- Shift — grip (drains the grip meter, stops the slide)
- Space — pressure vent (cracks the wall you face)
- E — seismic ping (toggle the stress heatmap)
- R — restart the current seed
- Enter — start a run from the menu (seed from the seed box; the seed is shown on screen)

See `SENTRY-PLAN.md` for the full feature plan and build steps.