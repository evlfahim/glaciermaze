# GlacierMaze

> A single-player browser maze where the walls are ice under stress: you pump pressure into the glacier to crack open hidden routes, but every crack bleeds meltwater and pushes the whole shelf toward calving.

Task: GlacierMaze: browser maze where glacier cracks reveal hidden paths; better than generic mazes by making ice pressure the mechanic #game #web _(idea from Jarvis)_

## Why it is better than what exists
- Dhruv90/Maze-Game — nice idea (browser maze, reach the goal) but the maze is a static picture with a reward at the end: no mechanic, no state to reason about, no tests, no seed/replay, so it is a one-minute novelty rather than a game you can get better at.
- mrpia/arena-maze — genuinely good engineering to copy (TypeScript + Canvas 2D + Vite, no framework, config.ts tuning, docs/decisions.md, lives/cooldown HUD, keyboard-first) but ice is only a freeze power and monsters are the mechanic; the labyrinth itself never changes, so the maze is still a solved-once graph.
- Generic maze games in general — they assume walls are immutable, so any BFS solver trivially wins and the player's only skill is memory. GlacierMaze makes the maze a mutable physical system: edges are created by the player, and every shortcut costs global stability.

## Features
- Ice-as-mechanic: every cell carries thickness + a stress scalar; stress diffuses to neighbours each tick and cells above threshold fracture into new passages, so the maze graph is written by the player, not the generator.
- Pressure vent: hold to build pressure, release to send a shockwave through the shelf — it opens the wall you face but leaves a stressed halo, so brute force is fast now and dangerous later.
- Seismic ping (sonar): a short-range readout that draws the stress field as a heatmap instead of walls, letting skilled players 'listen' for the thin ice that hides a shortcut.
- Meltwater: cracked cells drain downhill into an elevation field; flooded corridors slow you, conduct stress faster, and can cut a route you already used — shortcuts are two-way.
- Calving clock: regional stress overload starts a visible collapse timer that seals corridors and spawns escape pressure; the win condition is reaching the blue-ice terminus before the shelf you are standing on goes.
- Ice momentum: low-friction sliding movement with a grip meter, so routing is partly a physics read, not just pathfinding.
- Deterministic seeded worlds + full state serialisation: same seed = same glacier, and every run exports a replay log for debugging and fair score comparison.
- Headless ghost solver: a perfect-knowledge bot that plays the same input API, used to prove each generated seed is actually solvable and to measure the difficulty curve.
- Tuning in one config.ts (stress diffusion rate, fracture threshold, vent cost, calving budget) with an automated test that asserts the balance band, so difficulty is a number you can argue about.
- Zero-DOM core: all simulation lives in src/core with no canvas or window imports, so the same engine runs in Vitest, in the CLI, and inside a plugin host.

## Stack
TypeScript + Node 20, Vite, Canvas 2D (no game framework), Vitest for tests, strict TS; headless simulation core in src/core (pure functions, seeded RNG, serialisable state), thin renderer/input shell in src/ui, plus a Node CLI (src/cli) for seed simulation and solvability checks. No paid services, no backend — `npm run dev` and `npm test` only.

## Becoming a plugin
Core logic is a DOM-free package: src/core exports GlacierMazeEngine with createEngine({seed, config}), step(state, input, dt) -> {state, events}, serialize/deserialize, and a typed Event stream (crackOpened, cellFlooded, calvingStarted, won, lost). The UI is only a subscriber that maps events to canvas draws and maps key events to Input structs, so it can be deleted and replaced. To wrap as a plugin: publish src/core as `@sentry/glaciermaze-core` with an index.ts barrel and no Vite-specific imports; add plugin.manifest.json declaring id, name, version, entry, and the API surface (create/step/serialize/render-hook); ship a ~40-line adapter (plugin-host.js) that instantiates the engine on a fixed 60Hz tick, feeds it host input, and hands the state to the host's canvas or DOM. Because state is plain JSON and time is an explicit dt, a host can pause, rewind, run headless for tests, or drive N instances for multiplayer without touching the simulation.

## Steps
- [x] 1. Scaffold the project: `npm create vite@latest glaciermaze -- --template ts`, add Vitest + strict tsconfig, create src/core, src/ui, src/cli, and commit a trivial passing test so `npm test` is green from step one.
- [x] 2. Implement a seeded RNG (mulberry32/xorshift) in src/core/rng.ts with next(), range(), shuffle(); add a test asserting identical seeds produce identical 1000-value sequences and different seeds diverge.
- [x] 3. Define the data model in src/core/types.ts: Cell {thickness, stress, elevation, water, cracked}, World {w, h, cells, seed, tick}, plus serialize/deserialize; add a round-trip test that JSON-in/JSON-out is byte-identical.
- [x] 4. Generate mazes in src/core/generate.ts (recursive backtracker on an odd grid, elevation from a seeded noise field) and add a BFS solvability test that asserts 200 seeds all reach the terminus at tick 0.
- [x] 5. Implement the stress field in src/core/stress.ts: per-tick diffusion to intact neighbours, decay, and fracture when stress > threshold; add a test asserting a vent at a wall raises the facing cell's stress above threshold and flips cracked=true.
- [x] 6. Implement crack opening and hidden-path reveal in src/core/cracks.ts, and add a reachability-invariant test: over 500 random vent actions, cracks only ever add edges and the terminus stays reachable (assert the BFS distance never grows).
- [x] 7. Implement player movement in src/core/player.ts with ice momentum (velocity, low friction, grip meter) and collision against uncracked cells only; add tests for slide distance after release and for zero wall penetration over 2000 ticks.
- [x] 8. Implement meltwater in src/core/water.ts: cracked cells drain to lower neighbours, flooded cells conduct stress faster and slow movement; add a test asserting water never flows uphill and total volume is conserved.
- [x] 9. Implement calving in src/core/calve.ts: regional stress overload starts a countdown that seals corridors and blocks the player's region; add a test that a scripted overload triggers the event, seals the predicted cells, and emits calvingStarted.
- [x] 10. Implement the headless game state machine in src/core/engine.ts (menu/playing/won/lost, calving clock, score, event queue) with a fixed-dt step(); add tests for the win transition, the loss transition, and event ordering.
- [x] 11. Build the Canvas 2D renderer in src/ui/render.ts as a pure function of state (ice shading, crack lines, water, stress heatmap toggle, camera); add a test that records draw calls for a fixed state and snapshots them.
- [x] 12. Wire input and HUD in src/ui/main.ts (WASD move, Shift grip, Space vent, E ping, R restart, seed shown on screen) and verify with `npm run build` plus a manual check that src/ui contains no simulation logic (grep for stress/crack imports outside render).
- [x] 13. Add the CLI in src/cli/sim.ts: `npm run sim -- --seed 7 --bot ghost --max-ticks 20000` runs the ghost solver and prints solvable/ticks/cracks-used; add a test that 20 seeds all report solvable.
- [x] 14. Balance pass: tune config.ts (diffusion rate, fracture threshold, vent cost, calving budget) until median solve time and crack budget land in the target band, and add a test asserting those numbers stay inside the band.
- [x] 15. Write README.md: how to run (`npm install`, `npm run dev`, `npm test`, `npm run sim`), controls, the ice-pressure mechanic explained, docs/decisions.md notes, and a 'turn it into a plugin' section with the core API, plugin.manifest.json, and the host adapter example.
- [x] 16. Retune calving: raise the regional calving threshold and/or cut ventImpulse so one vent leaves the region well below the trigger, and make calving require sustained/accumulated over-stress rather than an instantaneous spike.
- [x] 17. Add a balance test asserting that N single vents (e.g. 10 across the world) never emit calvingStarted, and that calving only fires under sustained venting — then assert the delayed-danger curve (halo stress peaks several seconds after the vent).
- [ ] 18. Make the seismic ping a short-range readout (radius-limited stress window around the player) instead of a global full-map heatmap toggle, matching the plan.
- [ ] 19. Harden the engine API: clamp/validate movement intent to -1..1, reject vent on non-adjacent or non-wall cells, fail fast with a clear 'corrupt save' error in deserializeGame, and error (not coerce) on malformed --seeds entries.
