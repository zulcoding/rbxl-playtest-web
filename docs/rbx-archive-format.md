# Roblox Archives (.rbx) — format notes & importer status

## Sources

- **Real spec read 2026-12-13 via laptop Chrome**:
  https://create.roblox.com/docs/format/rbx (Archive File Format).
  The structure below is from that page. It supersedes the earlier
  provisional layout (instance-record JSONL) guessed from secondary
  summaries when the spec was unreachable; that guess was wrong and
  the importer has been rewritten.
- Announcement: "Introducing Roblox Archives (.rbx)", DevForum
  2026-12-11 (local Studio saves early access; cloud default .rbx
  mid-January 2027; model support Jan–Feb 2027). `.rbxl`/`.rbxm`
  remain supported.

## Spec structure (as read)

- Container: **ZIP, STORE (no compression), ZIP64**, UTF-8 entry
  names, `/` path separator, **max path length 128**, names
  **case-sensitive**, `.`/`..` path segments prohibited.
- Entries:
  - `manifest.jsonl` at the archive root (**required**);
  - content objects at `objects/<content-digest>`.
- Manifest: JSON Lines, records **in order**:
  1. `header` — `{kind, version: 1, digestAlgorithm}`, exactly once,
     first;
  2. `package` — `{kind, type: "place" | "model", place?: "Place.rbxl"}`;
  3. `content` records — `{kind, path?, objectDigest?,
     asset?: {id, version?, tag?}, metadata?}`; at least one of
     `objectDigest` / `asset`; paths unique and relative.
- The place is an **embedded object**: a content record with path
  `Place.rbxl` and an `objectDigest` pointing at
  `objects/<digest>`. There is **no property/instance encoding in
  the manifest** — instances live inside the embedded `.rbxl`.
  Scripts and other resources may additionally appear as their own
  content records/objects.

## Remaining uncertainty (fail-loud, documented assumptions)

- **`digestAlgorithm` values**: the spec page shows a placeholder,
  not an enumerated list. Community reports say SHA-256 and
  BLAKE3-128 — **unverified**. The importer accepts those spellings
  (`sha256`/`SHA-256`/`sha_256`, `blake3-128`/`BLAKE3-128`/
  `blake3128`) as an explicit assumption, records an
  `rbx-spec-assumptions` warning in every imported bundle, and
  rejects any other value loudly.
- **Digest encoding**: assumed hex (64 chars SHA-256, 32 chars
  BLAKE3-128); `objects/<digest>` entry name must match the
  declared `objectDigest`, and the object bytes must hash to it.
- **Model package layout**: unknown. `type: "model"` packages are
  rejected loudly until a real model archive is inspected.
- Max path 128 interpreted as characters; unreferenced
  `objects/*` entries are rejected rather than ignored (strictness
  choice — revisit if real Studio archives carry spare objects).
- Not yet verified against a real Studio-saved `.rbx`; the test
  fixture is self-built to this spec around a real Rojo-built
  `.rbxl` (`tools/rbx-import/fixture/`).

## Importer in this repo

`tools/rbx-import/` converts a place `.rbx` -> `playtest-bundle.json`
v1 read-only, by validating the archive, extracting the embedded
`Place.rbxl`, and running the existing Lune exporter
(`tools/exporter/export.luau`) on it — same bundle as importing the
`.rbxl` directly, plus archive warnings merged in:

```sh
node --experimental-strip-types tools/rbx-import/cli.ts Game.rbx playtest-bundle.json \
  [--deterministic] [--game-name Name] [--lune /path/to/lune]
```

- Script content records (`.lua`/`.luau` paths) are surfaced in the
  parse result and logged as `rbx-script-content` warnings; bundle
  scripts come from the embedded place (not merged, to avoid
  double-applying).
- Asset-only content records become placeholder bundle assets +
  `rbx-asset-placeholder` warnings (no cloud fetch, project rule).
- Safety (untrusted archive): hand-rolled ZIP reader, STORE-only
  enforced, ZIP64 supported, CRC32 verified, encryption rejected,
  duplicate (case-sensitive) names rejected, traversal guard,
  zip-bomb limits (≤10k entries, ≤64 MiB/entry, ≤256 MiB total),
  unknown entries / unreferenced objects / wrong record order /
  duplicate content paths / hash mismatch all fail loud; output
  bundle must pass the same semantic validation as exporter output.
- No new dependencies. BLAKE3 is a bundled pure-TS implementation
  (`tools/rbx-import/blake3.ts`, known-vector tested) because
  `node:crypto` has no BLAKE3.

## Reconciliation checklist (remaining)

1. Save a known place as `.rbx` in Studio (local early access);
   confirm `digestAlgorithm` spelling/value, digest encoding,
   entry set (spare objects? directory entries?), and that the
   importer accepts it byte-for-byte.
2. Inspect a model `.rbx` when model support ships; then support
   or explicitly keep rejecting model packages.
3. Replace/extend the self-built fixture with a Studio-produced
   archive once available.
