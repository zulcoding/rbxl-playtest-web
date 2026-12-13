# ADR-0002: Luau package — luau-web@1.5.1 behind ILuauEngine

Status: accepted (Rizky, 2026-12-13)
Date: 2026-12-13

## Context

T01 (Tahap 0 go/no-go) needs real Luau in the browser: typed syntax,
coroutines for the T02 pure-Luau scheduler, host functions callable
from Luau, Luau callbacks stored by JS and called on later ticks, and
script errors isolated into an Output log. License check (gate a)
was done 2026-12-13 before adoption; package comparison notes were
prepared the same day.

## Decision

Use **`luau-web@1.5.1`** (exact pin), wrapped behind our own
`ILuauEngine` interface (`src/luau/ILuauEngine.ts`,
`src/luau/LuauWebEngine.ts`). No other code imports luau-web
directly, so the binding can be swapped without touching the shim.

- luau-web is a WASM binding over a fork of the official Luau
  (luau-interop, rewritten WASM execution API), targeting
  browser/Node/TypeScript.
- **License: MIT** — verified 2026-12-13 in npm metadata, the
  GitHub repo LICENSE (xNasuni/luau-web), and the npm tarball
  (ships LICENSE). Upstream luau-lang/luau is also MIT. Compatible
  with this repo's MIT license; notices preserved in
  `THIRD-PARTY.md`.
- Host functions are registered at engine creation (the luau-web
  env is readonly after create — verified in T01). `print`/`warn`
  are routed to Output. `process`/`Function`/`require` are not
  exposed to Luau (verified by test: all `nil`), and luau-web's
  `securityTransmitList` is never cleared or modified.
- Luau multi-return is normalized to a tuple `unknown[]` at the
  interface boundary.

## Rejected

- **`@luau-rs/luau@0.739.0`** — MIT, but it is a pure-Rust
  *reimplementation* of Luau (parser, compiler, VM, stdlib), not a
  binding to the official VM. Its own README says "highly
  experimental, not ready for production use, compatibility is
  incomplete, public APIs may change without notice" and recommends
  the official implementation for production. Semantic fidelity of
  quest/NPC logic vs Studio is the point of this player; an
  experimental VM with incomplete compatibility is the wrong risk.
  Rejected by Rizky 2026-12-13; not spiked in parallel.
- **wasmoon / Fengari** — Lua 5.4, not Luau; typed syntax, `+=`,
  backtick interpolation, and `continue` fail to parse.

## Fallback

If the T01/T02 gate fails on luau-web (e.g. scheduler coroutine
semantics in T02), the fallback is our own Emscripten build from
`luau-lang/luau` behind the same `ILuauEngine` — not a move to
luau-rs.

## T01 gate evidence (2026-12-13, local)

Tests: Vitest (Node environment, headless — luau-web runs in Node,
so the same suite runs in GitHub Actions without a browser).
8/8 passed:

- (b) Typed syntax `type` / `+=` / backtick / `continue` runs.
- (c) Host function JS→Luau; Luau callback stored by JS and called
  on a later tick with args + tuple return; coroutine yield/resume
  purely inside Luau.
- (d) Runtime and compile errors land in Output with chunk name;
  the next chunk still runs; `print`/`warn` routed to Output;
  `process`/`Function`/`require` are `nil` inside Luau.
- (a) License recorded above.
- (e) Bundle size (Vite build, 2026-12-13): app chunk 5.42 kB
  (gzip 2.23 kB); Luau WASM ships as JS with the binary embedded —
  two variants are emitted, `Luau.Web.JSPI` 944.14 kB (gzip
  313.92 kB) and `Luau.Web.Asyncify` 1,489.75 kB (gzip 421.76 kB);
  total dist ≈ 2.44 MB raw. Which variant a given browser loads at
  runtime was not yet verified in a real browser at T01 (Node tests
  used the JSPI build); visual/browser check is still owed.

Toolchain pins: vite 8.4.2, typescript 7.0.2, vitest 5.1.2,
luau-web 1.5.1 (all exact), Node >= 22.12 (CI uses Node 24).
Three.js is deliberately not added yet (T04, pin three@0.187.0).

## Addendum 2026-12-13 (T02): bukti Chromium vs varian WASM

Dua hal yang terpisah (catatan review Dot PR #2):

- **Bukti visual Chromium T01**: halaman Output hasil `vite build`
  disajikan lokal dan dibuka di Chromium headless; render benar dan
  Luau jalan di browser asli — Output menampilkan
  `[print] halo dari Luau, hostAdd(20, 22) = 42`. Ini membuktikan
  bundle + engine hidup di browser, bukan hanya di Node.
- **Belum terverifikasi**: varian WASM mana (JSPI vs Asyncify) yang
  dimuat browser tertentu saat runtime, dan perilaku varian
  Asyncify di browser tanpa JSPI. Tes Node memakai build JSPI.
  Pemetaan varian per browser masih pekerjaan terbuka sebelum
  player dipakai di browser selain Chromium modern.
