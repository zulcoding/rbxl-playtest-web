# Desa browser gameplay proof (G3)

```sh
npm run build && node tools/desa-proof/browser-proof.mjs
node --test tools/desa-proof/judge.test.mjs
```

Requires Node with global `WebSocket` and Chromium discoverable by the MCP
helper (or set `ROPLAY_MCP_CHROMIUM`). The local bundle path and SHA-256 are
pinned in `route.json`; the tool serves verified bytes on loopback only. Do
not add the bundle or evidence to Git. The browser uses SwiftShader, an
640×480 CSS viewport at quarter device scale, and `shadows=0` for software rendering; gameplay and
camera parameters are unchanged. No capture mode is used.

`--runs N` defaults to two and requires at least two. `--out DIR` defaults to
`/tmp/roplay-g3-evidence`; use a new directory to retain earlier attempts.
`--journey-seconds N` sets the per-run gameplay wall-clock budget (default 900);
boot and the fixed-step ceiling have separate limits. Steering is pulse-based
on `stepCount` (aim from a fresh stationary sample, hold keys only until the
simulation advances, release, confirm the gate stationary) because sample and
key-release latency under SwiftShader otherwise moves the avatar out of the
1-stud trail radius before confirmation. `Runtime.evaluate` uses one
in-flight request with an 8 s stale return instead of flooding the main
thread. Screenshot capture time is excluded from the journey budget and
recorded in `budget` accounting (`captureMs`/`wallMs`/`effectiveMs`/
`staleSamples`), which the judge validates; gate radii and the step ceiling
are unchanged. Screenshots are captured `fromSurface=true` (the presented
surface frame, not a stale compositor frame) with `?proofStamp=1`: a
`G3 F<frame>` stamp rendered into the DOM every frame,
so each PNG's pixels carry the rendered frame counter. The judge requires
`captureFromSurface` and an exact stamp/counter match on the before/after
samples bracketing the capture (≤5 frames apart; capture targets the recorded paused stamp frame while the loop is frozen, inside the gate/after bracket — the judge checks stamp/counter metadata correlation, not PNG pixels); simulator counters alone
do not pass. The stamp is proof-only and absent without the parameter.
Each run starts a new Chromium process with a fresh profile. `runN/evidence.json`
contains the samples, keyboard events, recovery, gates, prompt and camera
observations, and before/after observations around each PNG capture.
`summary.json` contains judge errors and key artifact metadata. A failed run
retains partial evidence and tries to capture `failure.png`.

Gate: telemetry judged from samples (readiness, gates, keyboard, prompt,
budget, continuity). Screenshots are supporting evidence only
(`screenshotRole: "supporting"`, `gate: "telemetry"` in evidence/summary):
the judge verifies PNG artifact integrity and stamp/counter metadata
correlation, but does not OCR stamp pixels, so a visual PNG mismatch is
not machine-verified and screenshots are not a visual gate. Human
inspection of the stamp (e.g. jump `G3 F31` = pausedStampFrame) is
supporting corroboration.

Acceptance: runtime playable readiness, start-menu (MAIN) dismissed by a real CDP mouse click, and spawn identity → 1-stud trail
corridor → airborne Space jump and grounded landing → grounded Berry7 arrival
within 8 XZ studs after step 103 → visible Berry7 prompt, E trigger,
successful Luau prompt dispatch, and the golden-quest outcome:
BerryGameHUD `CarryDot` hidden before E and visible after E
(slice117; dispatch alone no longer passes). Headless probe of the
pinned bundle also showed Berry7 Transparency 0->1 and prompt
Enabled true->false after dispatch. This proves pickup outcome,
not full quest completion/reward, Studio parity, or GPU/touch. The
judge checks keyboard provenance, motion continuity, five distinct PNGs per
run, non-loading panel state, avatar in the camera frustum and camera pullback.
Projection is not a pixel-level occlusion test. Repeats must reach the same
gates and finish within 3 XZ studs of each other; browser timing is not
expected to repeat tick-exactly. This is separate from the Vitest controller
regression, which does not exercise browser input or render gameplay.
