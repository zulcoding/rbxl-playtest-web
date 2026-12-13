# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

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
