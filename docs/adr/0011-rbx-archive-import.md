# ADR-0011: .rbx (Roblox Archives) read-only importer

Date: 2026-12-13. Status: accepted (reconciled vs real spec;
digestAlgorithm values + model layout still unconfirmed).

## Context

Roblox announced Roblox Archives (.rbx) on 2026-12-11 (ZIP + JSONL;
local Studio saves now, cloud default mid-January 2027). Our
pipeline only ingests `.rbxl` via the Lune exporter. The first
importer version guessed a provisional layout (JSONL instance
records) from secondary summaries because the spec was unreachable.
The real spec (create.roblox.com/docs/format/rbx, read via laptop
Chrome 2026-12-13) shows a different design: ZIP STORE + ZIP64,
root `manifest.jsonl` (header/package/content records in order),
content objects at `objects/<content-digest>`, and the place itself
embedded as a `Place.rbxl` object. No instance/property encoding
exists in the manifest.

## Decision

- Read-only importer `tools/rbx-import/` (.rbx -> playtest-bundle
  v1) alongside the Lune `.rbxl` exporter; player and bundle schema
  unchanged.
- Import = strict spec validation (STORE enforced, ZIP64, UTF-8,
  max path 128, case-sensitive, no `.`/`..`, manifest required,
  header-first/package-second/content order, unique relative
  content paths, object digest existence + hash verification),
  extract the embedded `Place.rbxl`, run the existing Lune exporter
  on it, merge archive warnings. Script content records are
  surfaced/logged (not merged — place already carries scripts);
  asset-only records become placeholder assets + warnings.
- `digestAlgorithm` values are a placeholder in the spec page;
  community-reported SHA-256 / BLAKE3-128 spellings are accepted as
  a documented assumption (`rbx-spec-assumptions` warning in every
  bundle), anything else fails loud. Digest encoding assumed hex.
- Model packages (`type: "model"`) fail loud until a real model
  archive layout is inspected.
- No new dependencies: hand-rolled ZIP reader (STORE + ZIP64,
  CRC32, traversal + zip-bomb guards), SHA-256 via `node:crypto`,
  pure-TS BLAKE3 for BLAKE3-128 verification.
- Fixture is self-built to the real spec around a real Rojo-built
  966-byte `Place.rbxl` (`tools/rbx-import/fixture/`), plus a script
  content object and an asset-only record. Tests cover parse,
  blake3-128, ZIP64, hash mismatch, traversal, duplicate path,
  missing manifest, wrong order, unknown digestAlgorithm, STORE
  enforcement, unknown/unreferenced entries, and a real Lune
  exporter E2E where the binary exists (skipped in CI, where Lune
  is absent — same constraint as the exporter).

## Hardening (Dot review loop 1, PR #11: 84)

- CLI arguments are parsed strictly (`tools/rbx-import/cliArgs.ts`)
  before any file is read or written: option values are consumed as
  values (never positionals), exactly `<input> <output>` is required,
  and input/output must resolve to distinct paths. Regression:
  `sample.rbx --game-name Demo` (no output) exits 2 and creates no
  `Demo` file; same input/output leaves the input untouched.
- Manifest processing is bounded: max 10,000 records, max 16 MiB
  manifest text, max 16 MiB total decoded script text. Hash
  verification and script decoding are cached per digest, so many
  content records sharing one object cost one hash + one decode
  (`processingStats` exposes the counts; two script paths sharing an
  object assert 1 decode).
- ZIP metadata reads are bounds-checked: every extra-field block
  length must fit the extra field, a ZIP64 (0x0001) block must be at
  least 8 bytes per sentinel field, and each central-directory
  entry's name/extra/comment must fit inside the central directory
  (which itself must end before the EOCD/ZIP64 EOCD records, with no
  trailing bytes after the last entry).

## Consequences / limitations

- A real Studio-saved `.rbx` has not been tested yet; if its
  digestAlgorithm spelling, digest encoding, or entry set differs
  from the documented assumptions, import fails loud naming the
  problem instead of producing a corrupt bundle. Checklist in
  `docs/rbx-archive-format.md`.
- Importing requires Lune at runtime (same as `.rbxl` export);
  archive parsing/validation itself is pure TS.
- BLAKE3 multi-chunk tree merge is implemented but only empty/"abc"
  known vectors are asserted; verify against a real archive hash.
