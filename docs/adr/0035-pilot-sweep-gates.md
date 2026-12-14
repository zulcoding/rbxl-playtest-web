# ADR 0035 — Frozen exact-ID manifests for Pilot3 and Sweep33

## Decision

Freeze the target inventory against the SHA-256 of the raw bundle, not
against display names or paths inferred by the renderer. Pilot3 captures
Bali, SumateraBarat and KeretaGantung in both clean modes, plus separate
Aceh and SumateraUtara identity shots (eight shots, one batch page).
Sweep33 discovers direct `Anjungan*` folders under the exact Zones ID,
sorts by ID and fails with the actual count and IDs if it is not 33.
This ADR prepares the sweep inventory; it does not run the sweep.

Manifest descendant counts exclude the root. GUI roots include both
world GUI classes and retain typed Adornee IDs when present. Bounds use
MCP's rotated extents over positioned subtree instances, or explicit
`null`. The pilot uses the same oblique camera for both clean modes:
26° elevation, a target-specific azimuth, and a distance of 0.72× the
bounds span capped at 140 studs. KeretaGantung instead frames station 2
from its sign's Adornee (or parent), so distant cables and other stations
do not pull the camera away. Regenerate older manifests to record this
station anchor.

## Reproduce locally

From the repo root, with an existing playtest bundle and Chromium:

```sh
node tools/mcp/pilotSweepCli.mjs manifest "$BUNDLE" "$MANIFEST"
npm run build
node tools/mcp/pilotSweepCli.mjs pilot "$BUNDLE" "$MANIFEST" "$OUTPUT_DIR"
```

Pass a Chromium executable as the final optional argument if discovery
fails. Keep the output directory outside the repo. Manifest creation is
exclusive (use a new path to regenerate). A sweep count mismatch still
writes the pilot inventory and discovery error, then exits nonzero.

Fix loop 1 (Dot PR#55): inventory is strict — bundle shape, dangling or
cyclic parents, duplicate target IDs, pilot name/class/parent identity,
sweep duplicate names and ID/name mismatches, label Adornees outside the
target subtree, and sweep roots without labels or bounds all fail loud.
Before capture, the CLI rebuilds the exact pilot+sweep inventory from
the hashed bundle and requires the frozen manifest to match it exactly
(key-order independent), so a tampered manifest with an intact hash
field cannot redirect targets. Regenerate older manifests: targets now
record `className`/`parentId`. Label proof is by visible label IDs:
every visible label must belong to the target's label roots, with no
duplicates, `visible === labels.length`, clean-geometry empty and
clean-labels non-empty — an Aceh shot showing a SumateraUtara label
fails. Image proof also pins camera/lookAt/fov, viewport, place and
buildSha shape, and the capture target's name/class/descendant count.

The pilot checks exact target identity, both mode fields, label filter,
zero script errors, image metadata with matching nonzero byte counts,
and visible label counts. The CLI also validates the returned contact
sheet against its actual image bytes. Per-shot bytes are not exposed by
`capture_batch`, so their digests are checked for format, not recomputed.
A machine pass does not replace visual review of the sheet. A capture
error is distinct from a completed gate failure; only a complete batch
produces a verdict next to its contact sheet. Headless software rendering
may be slow; the pilot allows five minutes per capture.
