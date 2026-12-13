# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- T05+T06 character + AABB (ADR-0006): procedural block avatar
  (2x5x2) spawning on Enabled+Neutral SpawnLocation (top surface +
  half height, deterministic fallback, fall respawn), WASD
  camera-relative + jump with Roblox constants (Gravity 196.2,
  WalkSpeed 16, JumpHeight 7.2, v0 ~53.15, velocity-Verlet apex),
  fixed 60 Hz timestep + accumulator + 0.1 s frame clamp,
  third-person drag-orbit camera (pitch clamp, scroll zoom,
  ray-vs-AABB pullback with epsilon/minDistance, instant pull-in /
  smooth release), static world-AABB colliders from bundle parts
  respecting CanCollide, axis-separated Y-then-X/Z resolution,
  Touched/TouchEnded with hysteresis debounce (incl.
  CanCollide=false zones, queued for Tahap 3 Luau). Playable demo
  page with live position/FPS/touching panel. Risk gates tested:
  dt-spike tunneling, corner slide, ceiling vy=0, rotated-45
  over-bounding invisible wall, stairs/slope not auto-climbed,
  no air-jump off ledge, zero standing jitter, thin-wall camera
  pullback, spawn not inside floor, edge-standing touch debounce,
  deterministic trajectory. 84/84 tests. Headless FPS 3.2-5.4
  (SwiftShader software WebGL on VM — not a real-GPU claim).

### Fixed

- T05+T06 Dot review loop 1 (87/100): air-jump one tick after
  walking off a ledge — Y resolution set `grounded` before X/Z
  movement, so the stale flag survived the tick support ended and
  the next tick's jump check fired mid-air (vy +49.88). Grounded is
  now revalidated after the horizontal move (support must still
  overlap under the avatar); ledge test strengthened to assert
  grounded drops the exact tick the box passes the edge and jump
  next tick stays gravity-only. P3: held keys clear on window blur
  (focus loss swallows keyup), verified live headless. 84/84 tests.

- Dot T04 P3 fold-in: local MeshPart success path now passes the
  instance CastShadow to fitMeshToSize (was forced true);
  CastShadow=false leaves all loaded-mesh children castShadow=false
  (unit-tested).

- T04 Dot review loop 1 (88/100): local MeshPart counted only after
  its async loader settles — failure now reports fallback +
  placeholder (fixture: 12 rendered / 3 fallback / 11 non-rendered,
  0 local meshes, no `MeshPart(local)` claim) instead of rendered;
  scene bounds use the local ±Size/2 box transformed by the full
  CFrame matrix (rotation was ignored); placeholder box respects
  `CastShadow=false`. 60/60 tests, headless Chromium screenshot
  re-verified (success path unchanged: 13/2/11, 1 local mesh).

### Added

- T04 proxy renderer (ADR-0005): three@0.187.0 exact pin
  (+ @types/three@0.187.0), WebGLRenderer + OrbitControls debug
  camera, bundle loader with semantic validation and total instance
  accounting (rendered/fallback/non-rendered, exporter + renderer
  warnings surfaced, never silent). Part Block/Ball/Cylinder
  (Roblox X axis)/Wedge (high edge +Z) geometry, CornerWedge explicit
  fallback box + warning, flat material proxy (11 materials in
  fixture, Color3/BrickColor tint, transparency), MeshPart local
  OBJ/GLTF mesh or colored placeholder + warning, terrain plane/grid
  proxy, sky gradient, hemisphere + directional shadows, resize +
  dispose. Explicit-CFrame renderer fixture (26 instances, generator
  tools/fixtures/make-renderer-fixture.mjs, self-made star.obj)
  replaces origin-stacked SpikeGame layout for visual gate; fixture
  schema-validated in CI. Headless Chromium screenshot gate passed;
  demo chunk 679.73 kB (gzip 171.04 kB). 58/58 tests.

### Added

- T03 Lune exporter (ADR-0004): CLI `tools/exporter/export.luau`
  (.rbxl eksternal -> playtest-bundle.json skema v1), encoder tipe
  Vector3/CFrame/Color3/UDim2/UDim/Enum/Ref/BrickColor/NumberRange/
  Rect, allowlist property per grup class (non-default saja kecuali
  layout-critical), attributes/tags/source Luau terbawa, manifest
  aset + placeholder (+ `--asset-map`), laporan kompatibilitas
  `warnings[]` (field opsional baru di skema, non-breaking) untuk
  class cut-list/unknown dan nilai tak ter-encode. Mode
  `--deterministic` byte-identical antar-run. Validasi semantik di
  exporter + validator TS independen (`src/bundle/validateBundle.ts`)
  dengan 6 fixture negatif; bundle SpikeGame hasil ekspor di-commit
  sebagai fixture gate. Lune tidak diinstall di CI (jujur di ADR-0004):
  CI memvalidasi skema + fixture + validator TS. Temuan: Lune tidak
  bisa membaca `BasePart.Position` — authoring Rojo wajib `CFrame`,
  exporter memberi warning `cframe-position-unverified`. 44/44 tes (setelah fix loop 1).

### Fixed

- Dot review fix loop 1 (PR #4, 86/100): exporter sibling id
  assignment now marks every final id used and searches suffixes
  until unique (Part/Part/Part-2 -> part/part-2/part-2-2, reproduced
  first as duplicate-id semantic abort; ObjectValue Refs verified per
  sibling, deterministic two-run byte-identical, SpikeGame fixture
  unchanged). JSON writer markers are identity-based (NULL sentinel
  compared with ==, array items under a unique table key) so user
  attributes named __isNull/__isArray/items survive export + re-read
  verbatim instead of nulling/crashing the attributes object. Local
  Lune regression script `tools/exporter/test-exporter.luau`
  (documented command in ADR-0004 addendum; Lune not in CI) plus
  committed edge-case bundle fixture asserted by vitest + CI schema
  check. 44/44 tests.

- Dot review fix loop 1 (PR #3, 87/100): scheduler `step()` now
  snapshots the defer queue and timer list at step entry, before
  any handler runs, so work queued during a step
  (`task.defer`/`task.delay(0)`/`task.wait(0)` from raw, defer, or
  timer handlers) resumes next step per ADR-0003 (reproduced first:
  A,B,C,D all ran in step 1 with wait elapsed 0; now A in step 1,
  B/C/D in step 2 with elapsed = dt). Dead signal connections are
  removed on Disconnect and compacted on Fire. `task.defer` is
  explicitly labelled a runner approximation (next-step defer
  phase, not exact Roblox end-of-resumption-cycle) in ADR-0003 and
  API-CONTRACT. 28/28 tests; stress expectations unchanged.

### Added

- T02 pure-Luau scheduler + signal (ADR-0003): bootstrap Luau
  (`task.wait/spawn/defer/delay`, Signal
  `Connect/Once/Fire/Wait/Disconnect`, `WaitForChild` pattern on a
  minimal FakeInstance), JS only `step(dt)` + raw-event injection,
  deterministic resume ordering, gate a–e tests plus 100-coroutine /
  1800-step deterministic stress (28/28 tests total after fix loop 1). Scheduler and
  Signal Tier 1 rows marked TERBUKTI; full Instance stays T07.
  Demo page ticks the scheduler in Output.
- T01 Luau WASM wrapper: Vite + TypeScript scaffold (vite 8.4.2,
  typescript 7.0.2, vitest 5.1.2, all exact pins), `ILuauEngine`
  abstraction over luau-web@1.5.1 (MIT), host functions, stored Luau
  callbacks, error isolation to Output, minimal Output page, 8 gate
  tests (typed syntax, two-way host/callback, pure-Luau coroutine,
  error isolation, sandbox), CI build+test job. ADR-0002 records
  luau-web chosen, @luau-rs/luau rejected (experimental pure-Rust
  reimplementation), bundle sizes recorded. Three.js not added yet
  (T04).
- Three.js rules (PRD §6, T04, new `AGENTS.md`): pin `three@0.187.0`,
  import map / ES modules, `WebGLRenderer` default, consult
  https://threejs.org/docs/llms.txt before writing Three.js code,
  no legacy r128/global `THREE` patterns.

### Fixed

- Dot PR #2 fold-ins: `captureCallback` contract clarified — chunk
  returning a non-function (e.g. 42) logs one Output error then
  throws a clear TypeError; throwing stored callback logs to Output
  without affecting other callbacks; host tuple/array return tested;
  `destroy()` idempotent. ADR-0002 addendum separates Chromium
  visual evidence from WASM variant verification.
- Dot P3s (PR #1, pre-merge): CI now asserts each negative bundle
  fixture is rejected at the expected error location (not any error),
  added `invalid-placeholder-true-localpath.json` fixture;
  `AGENTS.md` clarifies the three@0.187.0 pin beats llms.txt
  latest-version advice and `import * as THREE` is valid module-local.
- Dot review fix loop 1 (PR #1, 87/100): T02 scope now explicitly
  covers the full Tier 1 scheduler/signal surface (`task.delay`,
  `Once`, `Disconnect`, single-resume `WaitForChild`, callback error
  isolation) as mandatory gate evidence before T03; bundle schema
  validates per-type `$type` value shapes and asset
  placeholder/localPath rules, with valid + negative fixtures checked
  in CI; T03 semantic validation and T11 quest-affecting missing-API
  gate failure made explicit; Tier 1 table marked TARGET until tests
  pass.

### Added

- Repository bootstrap: README, MIT license, CONTRIBUTING workflow,
  PR template, docs-only CI, ADR-0001 (decoupled hybrid architecture).
- PRD (`docs/PRD.md`): internal-only visual-proxy scope, decoupled
  hybrid architecture, bundle v1 summary, stage acceptance, risks,
  anti-emulator cut list.
- Task plan (`docs/TASKS.md`): T01–T13 in stages 0–5 with gates,
  estimates, and PR mapping to PR #12.
- API contract (`docs/API-CONTRACT.md`): Tier 1 supported+tested,
  Tier 2 stub+log, Tier 3 fail-loud Missing API Telemetry; Tier 1
  explicitly not final pending the pre-T11 GreenVillage API audit.
- Bundle schema draft (`schemas/playtest-bundle.v1.schema.json`).
