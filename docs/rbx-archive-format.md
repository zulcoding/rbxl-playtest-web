# Roblox Archives (.rbx) — format notes & importer status

## Sources (checked 2026-12-13)

- Official announcement: "Introducing Roblox Archives (.rbx)",
  WallsAreForClimbing (Roblox staff), DevForum, 2026-12-11 —
  https://devforum.roblox.com/t/introducing-roblox-archives-rbx/5027517
  **Not readable from this environment**: fetching devforum.roblox.com was
  blocked by policy, so the announcement body and the linked
  "Archive File Format" specification could not be read directly.
- Secondary summaries used instead:
  - https://topofgames.org/news/roblox-launches-new-rbx-archive-format-for-places-and-models
  - https://ropeak.ai/news/roblox-archives-local-saves-early-access
  - https://endgametools.com/en/roblox/dev-tracker (staff-post index entry)

## What is confirmed (secondary sources, consistent)

- `.rbx` is a new place/model format built on **ZIP + JSON Lines (JSONL)**.
- Content such as **scripts, images and audio is stored separately from
  instance data** inside the single archive file.
- Early access: opt-in **local Studio saves** from 2026-12-11; **cloud saves
  default to .rbx in mid-January 2027**; model support Jan–Feb 2027.
- `.rbxl` / `.rbxm` (and XML equivalents) remain supported.
- Roblox published an **Archive File Format specification** for tool authors;
  no reference implementation/converter was reported as released.
- The spec reportedly lists **SHA-256 and BLAKE3-128** as supported hashing
  algorithms (per a community member quoted in the summary above — not
  verified against the spec itself).

## What is NOT confirmed (spec inaccessible — do not invent)

Exact ZIP entry names/layout, JSONL record schema and field names, how
script/resource references are encoded, hash placement/encoding, version
field name/values, property value encodings, terrain/shared-string handling,
and compression requirements are all **unknown** until the spec or a real
Studio-saved `.rbx` is inspected.

## Importer in this repo (provisional, fail-loud)

`tools/rbx-import/` converts `.rbx` -> `playtest-bundle.json` v1 read-only:

```sh
node --experimental-strip-types tools/rbx-import/cli.ts Game.rbx playtest-bundle.json [--deterministic] [--game-name Name]
```

Accepted provisional layout (assumed, clearly warned in every bundle as
`rbx-spec-provisional`):

- optional `manifest.json`/`archive.json` with `formatVersion` (only `1`
  accepted; anything else fails loud) and game name;
- one or more `*.jsonl` entries, one instance record per line
  (`id`, `className`, `name`, `parentId`, `properties`, `attributes`,
  `tags`, plus common capitalised aliases);
- script source inline (`source`/`Source` string) or as a resource
  reference `{ $type: "Resource", path?, hash?, algorithm? }` resolved to a
  ZIP entry (by path, or content-addressed by hash in the entry name);
- declared hashes are **verified**: SHA-256 via `node:crypto`, BLAKE3-128
  via the bundled pure-TS BLAKE3 (`tools/rbx-import/blake3.ts`, known-vector
  tested); mismatch or unknown algorithm fails loud;
- property values pass through when already in bundle typed encoding
  (`$type` Vector3/CFrame/Enum/...); unrecognised encodings are dropped
  with a `rbx-unconverted-property` warning, never silently;
- `rbxassetid://` values become placeholder assets (no runtime fetch).

Safety (untrusted archive input):

- ZIP reader is hand-rolled (stored + deflate via `node:zlib`, no new
  dependencies): CRC32 verified; zip64/encryption/unknown compression fail
  loud; duplicate entries rejected;
- path traversal guard (`..`, absolute, drive letter, backslash);
- zip-bomb limits: ≤10k entries, ≤64 MiB/entry, ≤256 MiB total,
  compression ratio ≤100;
- unknown/unreferenced entries fail loud instead of being dropped;
- output bundle must pass the same semantic validation as the Lune
  exporter output.

## Reconciliation checklist (before trusting real archives)

1. Save a known place as `.rbx` in Studio (local early access) or obtain
   the spec text; record exact entries/fields here with citations.
2. Diff the real layout against the provisional one; adjust aliases/entry
   rules in `rbxImport.ts` and replace the self-made fixture with a
   Studio-produced one.
3. Re-verify hash algorithm names/encodings and version semantics.
