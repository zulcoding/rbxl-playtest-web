# ADR-0035: Desa Deterministic Movement Proof v1

**Status:** Headless movement passes on the pinned bundle; visual proof not captured.

## Spawn finding

The 9,630-instance export pinned by raw SHA-256 in `tools/desa-proof/route.json` has two overlapping SpawnLocations:

| ID (under `game/workspace/`) | Part center (studs, rounded) | Size | Effective Enabled / Neutral |
| --- | --- | --- | --- |
| `spawnlocation` | `(921.285, 10.565, -99.396)` | `12×1×12` | `true / true` |
| `structures/spawnlocation` | `(921.285, 14.141, -99.396)` | `10×1×10` | `true / true` |

Neither exports `Enabled` or `Neutral`; the controller defaults missing values to true. Both have colliders. The root ID sorts first, so the manifest pins it, and the judge checks the actual spawn ID and initial avatar center. This resolves the web replay's expectation, not which duplicate Roblox Studio would choose.

## Route and judge

Build the full collider set and drive two fresh `CharacterController` instances at 60 Hz. Steer toward the manifest's `trail-corridor` waypoint (1-stud XZ radius), then toward Berry7 (8-stud XZ radius). At yaw zero the normalized heading maps onto forward (−Z) and right (+X). Every 12 ticks, if the previous 12 ticks moved less than 0.25 studs net in XZ, press Space for one tick and keep steering. Stop at the first ordered range hit or the 900-tick cap. Record each sampled position, jump input, and respawn/teleport counters. No Luau, MoveTo, external position writes, or physics/collider edits participate.

The judge requires ordered gates and verifies the corridor sample is in range. It checks contiguous ticks, spawn, final range, motion source/counters, and a per-tick horizontal cap of `16/60 + 0.05` studs. The original stuck check is unchanged: net XZ displacement under 0.25 studs in any rolling 30-tick window fails. The recovery pulse occurs before that window trips in these runs; no jump or waypoint exemption is needed. Replays must match lengths, gate ticks, and jump inputs, and agree within 0.05 studs in 3D at every tick.

## Observed result

- Prior direct walking stalled at `(904.419617, 15.241419, -106.948234)`, **8.345800 studs XZ** from Berry7 (first stuck at tick 110, stopped at 240). The replay with jump input still reached that contact position at tick 96, then rose and resumed horizontal movement. Nearby colliders included WarungFoundationWest, TamanTreeTrunk, and Trail parts; proximity alone does not identify the blocking face.
- Both updated runs start at avatar center `(921.285034, 13.564697, -99.395912)`, reach the one waypoint at tick 33, apply one Space pulse on tick 97, and finish at tick 103 at `(904.419617, 20.107395, -107.589512)`, **7.834767 studs XZ** from Berry7, with zero respawns and teleports.
- The finish is airborne. This proves only the declared XZ gate, not landing, prompt activation, or Studio parity. The full proof judge also requires first-run screenshot references at the `spawn` and `berry7-range` ticks; this test does not capture or verify images. The integration test skips only when the local bundle is absent.
