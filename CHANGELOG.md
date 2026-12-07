# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versions
follow [SemVer](https://semver.org/).

## [0.1.0]

First release: a complete, tested, deterministic browser maze where ice
pressure is the mechanic.

### Added

- **Seeded deterministic worlds** — mulberry32/xorshift seeded RNG; same seed
  = same glacier; full state serialisation (`serializeGame` /
  `deserializeGame`) with byte-identical JSON round-trips.
- **Maze generation** — recursive backtracker on an odd grid with a seeded
  noise elevation field; BFS solvability proven over 200 seeds.
- **Ice stress field** — per-cell thickness + stress scalar; stress diffuses
  to intact neighbours each tick and decays; cells above the fracture
  threshold crack open into new passages, so the maze graph is written by the
  player.
- **Pressure vent** — hold/release injects a stress impulse into the faced
  wall: one vent = exactly one crack, with a delayed-danger stressed halo
  that peaks ~1 s after the vent.
- **Seismic ping** — short-range, radius-limited stress heatmap window around
  the player (pure core logic in `src/core/ping.ts`).
- **Meltwater** — cracked cells drain downhill into the elevation field;
  flooded corridors slow movement and conduct stress faster; water never
  flows uphill and total volume is conserved.
- **Calving clock** — sustained regional over-stress fills an overload meter
  and starts a visible collapse countdown that seals corridors; a single
  vent never calves a region, only sustained abuse does.
- **Ice momentum movement** — low-friction sliding with a grip meter;
  collision against uncracked cells only, zero wall penetration verified
  over 2000 ticks.
- **Headless game state machine** — menu/playing/won/lost phases, fixed-dt
  `step()`, ordered typed event stream (`crackOpened`, `cellFlooded`,
  `calvingStarted`, `regionCalved`, `won`, `lost`), score tracking.
- **Canvas 2D renderer** — pure function of state: ice shading, crack lines,
  water, camera; draw calls snapshot-tested.
- **Browser shell** — WASD/arrows move, Shift grip, Space vent, E ping,
  R restart, seed box on screen; no simulation logic in `src/ui`.
- **Ghost-solver CLI** — `npm run sim -- --seed 7 --bot ghost --max-ticks
  20000` proves seeds solvable; strict `--seed`/`--seeds` parsing that errors
  (not coerces) on malformed entries.
- **Hardened engine API** — movement intent clamped to [-1,1] per axis
  (non-finite throws), vent targets validated (out-of-bounds / not-adjacent /
  not-a-wall, rejected with an `invalidVent` event), `CorruptSaveError` with
  a clear "corrupt save: ..." message on malformed saves.
- **Balance band tests** — median ghost solve time (1000–2600 ticks),
  one-vent-one-crack budget, and the delayed-danger curve asserted over 20
  seeds; tuning changes that break the band fail the suite.
- **Plugin path** — DOM-free `src/core` barrel with `CORE_VERSION`,
  `plugin.manifest.json` example, and a ~40-line host adapter (documented in
  README).
- **Docs** — README with controls, mechanic explanation, CLI usage, and
  plugin guide; `docs/decisions.md` with context and rejected options;
  desktop/mobile screenshots.

### Quality

- 16 Vitest test files, 153 tests, all green.
- Strict TypeScript; `npm run typecheck` and `npm run build` clean.
- Zero-DOM core: `src/core` has no canvas or window imports.