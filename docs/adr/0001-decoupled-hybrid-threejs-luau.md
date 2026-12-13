# ADR-0001: Decoupled hybrid — separate Three.js player, rustudio as verifier

Status: accepted (Rizky, 2026-12-13)
Date: 2026-12-13

## Context

We build Roblox games file-first (Rojo + Lune) and need a fast
explore/test loop in the browser: walk the map, trigger prompts, run
quest/NPC/UI logic. Scope is locked: single-player, no multiplayer,
simple box collision, real Luau must run. Target is an internal
iteration loop for Rizky + agents; a simple visual proxy is acceptable
as long as layout and quest logic are accurate. Near-Roblox visual
parity for external demos is explicitly not a goal.

Research (2026-12-13) and an independent Gemini Neon High review agree
on the architecture. Options considered:

- **A. Fork rustudio + add a Three.js mode.** Rejected: duplicates the
  renderer/GUI/input inside a fast-moving GPL-3.0 Rust/egui/wgpu
  codebase; two renderers to keep in parity, GPL obligations on any
  distributed bundle, and a multiplayer/server-authority engine we do
  not use.
- **B. Separate Three.js player only.** Viable, license-free
  (three.js MIT, Luau MIT), but loses an oracle for behavior checks.
- **C. Decoupled hybrid (chosen).** A separate license-free Three.js +
  TypeScript + Vite player consumes a Lune-exported
  `playtest-bundle.json`; rustudio stays stock (unmodified) as
  editor/verifier/inspector and can be retired later, collapsing C
  into B. Studio PC remains the final parity gate.

## Decision

1. Build the player as an independent MIT repo (`rbxl-playtest-web`).
   No GPL code enters this repo; rustudio behavior may be referenced
   as an oracle, its code may not be copied.
2. Input is a Lune-exported JSON bundle (hierarchy, geometry, local
   asset references, Luau sources) — **no `.rbxl` binary parsing in
   the browser**. Assets resolve through a local manifest with
   placeholders; no cloud asset fetch, no Roblox cookie at runtime.
3. Luau runs for real via Luau WASM behind our own `ILuauEngine`
   abstraction, with a **pure-Luau scheduler** (JS exports raw events
   only) to avoid coroutine-yield-across-WASM/JS pitfalls
   (`task.wait`, `WaitForChild`, `Signal:Wait`). Wasmoon/Fengari are
   rejected (Lua 5.4; Luau syntax fails to parse). The Luau package
   choice (`luau-web` vs `@luau-rs/luau` vs own Emscripten build) is
   decided in T01 after a license check — licenses are currently
   unverified.
4. Physics is **custom AABB** for v1: matches the locked box-collision
   scope, keeps the bundle and code simple for an internal proxy.
   Rapier WASM was the research recommendation (autostep, slopes,
   rotated/wedge colliders) and is rejected for v1 on
   simplicity/bundle grounds; revisit via a new ADR if stairs, slopes,
   or rotated colliders hurt in practice.
5. HUD/UI is a **DOM overlay** (ScreenGui mapping), not Three.js
   sprites. Billboard/SurfaceGui get simple HTML label projection.
6. The shim surface is governed by `docs/API-CONTRACT.md` tiers:
   Tier 1 supported + tested, Tier 2 stubbed + logged, Tier 3
   fail-loud Missing API Telemetry. The player is read-only/one-way:
   no web-only hacks in game Luau; the same scripts must pass in
   Studio PC unmodified.

## Consequences

- We own a minimum API shim — the core work and the main risk is
  becoming an emulator maintainer. Mitigated by the written API
  contract, telemetry, per-stage gates, and the PRD cut list.
- Visual fidelity is deliberately capped (proxy materials, placeholder
  assets, terrain proxy). Fidelity checks stay with rustudio/Studio PC.
- Estimates (labelled as estimates): useful player for small games in
  roughly 12–20 focused days; GreenVillage end-to-end plus
  diagnostics/hot-reload/parity in roughly 20–30 days total. See
  `docs/TASKS.md`.
