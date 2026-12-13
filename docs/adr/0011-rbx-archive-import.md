# ADR-0011: .rbx (Roblox Archives) read-only importer, provisional layout

Date: 2026-12-13. Status: accepted (provisional — reconcile vs real spec).

## Context

Roblox announced Roblox Archives (.rbx) on 2026-12-11 (ZIP + JSONL,
scripts/resources separate from instance data; local Studio saves now,
cloud default mid-January 2027). Our pipeline only ingests `.rbxl` via the
Lune exporter. The official Archive File Format spec linked from the
DevForum announcement was not reachable from this environment
(devforum.roblox.com fetch blocked); only consistent secondary summaries
were available (see `docs/rbx-archive-format.md`).

## Decision

- Add a read-only TS importer `tools/rbx-import/` (.rbx ->
  playtest-bundle v1), alongside the Lune `.rbxl` exporter; the player and
  bundle schema are unchanged.
- No new dependencies: hand-rolled ZIP reader (stored/deflate via
  `node:zlib`, CRC32, traversal + zip-bomb guards), SHA-256 via
  `node:crypto`, pure-TS BLAKE3 for BLAKE3-128 verification.
- Because exact entry/field names are unconfirmed, the accepted layout is
  explicitly **provisional**: tolerant aliases for the documented shape,
  fail-loud on unknown entries/versions/encodings, and a
  `rbx-spec-provisional` warning in every imported bundle. Nothing is
  silently dropped or guessed.
- Self-made fixture (provisional layout) + tests cover parse, script
  resolution (path + hash-addressed), hash mismatch, traversal, unknown
  entries, unsupported version, missing JSONL.

## Consequences / limitations

- A real Studio-saved `.rbx` may not import until the layout is reconciled
  (checklist in `docs/rbx-archive-format.md`); failure mode is a loud
  error naming the unknown entry/field, not a corrupt bundle.
- Property encodings beyond the bundle's typed shapes are dropped with
  warnings; embedded non-script resources are reported, not mapped.
- BLAKE3 multi-chunk tree merge is implemented but only empty/"abc"
  known vectors are asserted; verify against a real archive hash.
