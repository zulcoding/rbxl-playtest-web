# rbxl-playtest-web

Internal fast-iteration playtest player for our file-first Roblox games:
a separate Three.js + TypeScript + Vite web player that consumes a
Lune-exported `playtest-bundle.json` and runs the game's real Luau
(quest / NPC / UI) via Luau WASM with a minimum API shim.

**Status: planning.** The PRD, task plan, and API contract land in PR #1
(`docs/prd-and-plan`). No player code exists yet; implementation starts
at T01 (Luau WASM wrapper) only after the PRD is approved.

## Play a local bundle

```sh
npm run play:local -- path/to/playtest-bundle.json
```

Validates the bundle, serves it read-only on 127.0.0.1, and prints a
`?bundle=/local-bundle.json` URL. Re-exporting the file is picked up on
reload. Add `--check` to validate only, `--port N` to change the port.

Tugas HUD browser regression (Gate71 fixture, real CDP clicks, 2 cold
runs): `npm run proof:tugas`.

## Scope (locked 2026-12-13)

- Internal loop for Rizky + agents only. Simple visual proxy is fine as
  long as layout and quest logic are accurate; **not** near-Roblox visual
  parity for external demos.
- Single-player, no multiplayer, simple AABB box collision.
- Real Luau must run — quest/NPC/UI scripts execute, not mocked.
- Decoupled hybrid: this player is independent and license-free (MIT);
  rustudio stays stock as editor/verifier only. No Three.js mode inside
  the GPL rustudio fork, no `.rbxl` binary parsing in the browser, no
  Roblox cookie, no cloud asset fetch at runtime (local asset manifest +
  placeholders).

## Docs

- [PRD](docs/PRD.md) — problem, goals/non-goals, architecture, stages
- [Tasks](docs/TASKS.md) — T01–T13, gates, estimates, PR mapping
- [API contract](docs/API-CONTRACT.md) — Tier 1/2/3 shim surface
- [ADR-0001](docs/adr/0001-decoupled-hybrid-threejs-luau.md) — why decoupled
- [Bundle schema](schemas/playtest-bundle.v1.schema.json) — bundle v1 draft

## Desa deterministic movement proof v1

With the pinned bundle at `~/workspace/roblox/.t11-desa-bundle.json`, run:

```sh
node --test tools/desa-proof/judge.test.mjs
npm test -- test/desa-proof.test.ts
```

The integration test drives the real controller twice with steering and a
low-progress Space pulse. Both runs traverse one corridor waypoint and reach
7.835 studs XZ from Berry7 at tick 103, with no respawns or teleports. It skips
only if the pinned bundle is absent.

The export has two eligible SpawnLocations at the same XZ. The controller
sorts by ID and chooses `game/workspace/spawnlocation`, not the one under
`structures`. The avatar starts at Y = 17.141418, lifted clear of the upper
SpawnLocation before tick 0. This headless proof ends airborne and does not
verify prompt activation, screenshots, or Studio spawn parity. See
[ADR-0035](docs/adr/0035-desa-movement-proof.md) for the route and evidence.

## Workflow

One task = one branch = one PR, CI green, Dot review ≥ 90/100 (max 3
loops), Rizky approves, merge commit only. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT — see [LICENSE](LICENSE).
