# GlacierMaze — Decisions

Engineering decisions worth remembering, newest first. Each entry: the
decision, the context that forced it, and what we rejected.

## 2026-12-07 — Calving requires sustained over-stress, not an instantaneous spike

**Decision:** a region's calving countdown starts only when its
sustained-overstress meter crosses `overloadTrigger` (1.0). The meter
accumulates `overloadAccumRate` (0.025) per tick while the region's mean
intact stress is above `overloadThreshold` (0.05) and relaxes by
`overloadDecayRate` (0.995) per tick below it. One vent never calves; only
continuous abuse does.

**Context:** the first retune made one vent instantly calf the venting
player's own region on every seed — the signature mechanic was unusable and
the design promise ("brute force is fast now and dangerous later") became
"brute force is instantly fatal". Measured: one vent's regional mean peaks at
~0.035 (below the 0.05 threshold) and decays within a few hundred ticks, so
the meter never accumulates at all for a single vent.

**Rejected:** raising the threshold alone — the sustained-venting probe
peaks around 0.12–0.18, so any threshold above ~0.12 makes calving
unreachable even under abuse; lowering ventImpulse — it must stay above the
fracture threshold (1) or a vent would not crack the faced wall at all.

**Measured band:** accumRate 0.025 with decayRate 0.995 is the window where
sustained venting (60 vents / 600 ticks) calves on all 20 balance seeds while
10 spread vents (one every 30 ticks) never calf any seed. Slower decay (0.99)
missed 4 seeds under sustained venting; faster accumulation (0.03) let 10
spread vents calf 1 seed. `tests/balance.test.ts` asserts both sides.

## 2026-12-07 — Balance lives in one file, and a test asserts the band

**Decision:** every gameplay constant (stress diffusion, fracture threshold,
vent impulse/halo, water rates, calving budget) lives in `src/core/config.ts`.
`DEFAULT_ENGINE_CONFIG` in `engine.ts` is built from `BALANCED_ENGINE_CONFIG`,
and `tests/balance.test.ts` asserts the measured numbers stay inside
`BALANCE_BAND` over 20 seeds.

**Context:** difficulty is a claim you can argue about only if it is a number.
Before this, tuning constants were scattered across modules and every change
required re-deriving the consequences by hand.

**Rejected:** per-module defaults with ad-hoc overrides — they drift, and the
balance test would have nothing single to point at.

**Key measured result:** the calving `overloadThreshold` had to drop from 1.2
to 0.05. Regional mean intact stress under sustained venting peaks around
0.12 and decays to ~0.01 in normal play, so 0.05 makes abuse trigger calving
on every seed while normal play never does. At 1.2, 60 vents over 600 ticks
triggered nothing.

## 2026-12-07 — Cracks only ever add edges (reachability invariant)

**Decision:** `src/core/cracks.ts` guarantees that cracking never removes an
edge and the terminus stays reachable; `tests/cracks.test.ts` asserts the BFS
distance to the terminus never grows over 500 random vent actions.

**Context:** the whole game premise is "the maze graph is written by the
player". If cracking could ever cut a route, the mechanic would punish
exploration and the ghost solver's solvability proof would be meaningless.

**Rejected:** destructive cracking (stress shattering passages shut) — it
inverts the fantasy and makes the solvability check a moving target.

## 2026-12-07 — Zero-DOM core; the UI is a subscriber

**Decision:** `src/core` imports no canvas, window, or DOM. The engine is
`createGameState` / `startRun` / `step(state, input, config) -> {state,
events}` with plain-JSON serialisation and an explicit fixed `dt`. `src/ui`
only maps key events to `EngineInput` structs and maps the typed event stream
to canvas draws.

**Context:** the same engine must run in Vitest, in the Node CLI, and inside a
plugin host that may pause, rewind, or drive N instances. Explicit dt and
serialisable state are what make that possible.

**Rejected:** a framework (Phaser etc.) — it drags DOM assumptions into the
simulation and blocks headless use.

## 2026-12-06 — Seeded everything; mulberry32

**Decision:** one seeded RNG (`src/core/rng.ts`, mulberry32) feeds maze
generation, elevation noise, and every stochastic sim choice. Same seed +
same input sequence = identical run. `tests/rng.test.ts` asserts identical
seeds produce identical 1000-value sequences.

**Context:** replay logs, fair score comparison, and the CLI solvability
proof all require determinism. `Math.random` was rejected outright.

## 2026-12-06 — Water is head-driven, volume-conserving, never uphill

**Decision:** `src/core/water.ts` moves meltwater from higher-elevation
cracked cells to lower neighbours, conserving total volume exactly; flooded
cells conduct stress and slow movement. `tests/water.test.ts` asserts water
never flows uphill and total volume is conserved.

**Context:** meltwater is the "shortcuts are two-way" cost of cracking: a
shortcut you open can flood and cut a route you already used. Approximate or
leaky flow would make the cost untrustworthy.

## 2026-12-06 — The ghost solver never vents

**Decision:** `src/cli/sim.ts` runs a perfect-knowledge BFS bot that never
vents. Because the base maze is a perfect maze, a win is a solvability proof
that does not depend on the stress sim at all.

**Context:** we wanted solvability to be provable independently of balance
tuning. A venting bot would couple the proof to config constants that are
meant to be tunable.

## 2026-12-06 — TypeScript strict, Vite, Canvas 2D, Vitest; no game framework

**Decision:** TypeScript (strict) + Vite + Canvas 2D, Vitest for tests, Node
CLI for headless runs. No backend, no paid services.

**Context:** the arena-maze project (mrpia/arena-maze) proved this stack
works for a keyboard-first canvas game with a config-driven tuning surface;
we copied the structure and replaced its freeze-power mechanic with the
stress-field mechanic.