# Workflow

Same workflow as Rizky's other projects (ai-browser, Kotak Studio).
Best practice first, keep it simple.

## Rules

1. **All work goes through a PR.** One task = one branch = one PR
   (planned exceptions in `docs/TASKS.md`: T05+T06, T12+T13).
   Branch names: `feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `chore/<slug>`.
2. **Lead review before push.** The task lead reviews the diff once
   before the branch is pushed.
3. **CI must be green** (`.github/workflows/ci.yml`). Until player code
   lands, CI is docs-only: required docs exist, bundle schema is valid
   JSON, and no secret-like patterns are committed. Each task PR extends
   CI with its own tests; UI changes also need a screenshot check
   (desktop + mobile where relevant) stated in the PR.
4. **Dot review ≥ 90/100** on the PR, max 3 fix loops. Dot reviews in PR
   comments and never merges.
5. **Rizky approves the merge.** Merge commit only — no squash, no rebase.
6. **ADR + CHANGELOG in a separate `docs:` commit** when a change makes a
   design decision (see `docs/adr/`).
7. Never claim done from a sent instruction — verify tests, CI, and UI
   first, and report what was actually checked. Label estimates as
   estimates and unverified claims as unverified.

## Project rules (anti-emulator)

- This is an internal playtest proxy, not a Roblox emulator. Anything on
  the PRD cut list (Smooth Terrain voxels, PBR, particles, rigidbody
  constraints, navmesh, cloud asset fetch, editor gizmos, multiplayer)
  needs an ADR + Rizky's approval before it enters scope.
- The API contract (`docs/API-CONTRACT.md`) is the shim boundary: Tier 1
  is supported and tested, Tier 2 is stubbed and logged, Tier 3 fails
  loud via Missing API Telemetry. Never silently swallow an unsupported
  API call, and never add web-only hacks to game Luau to make it pass
  here — the same scripts must run unmodified in Studio PC (parity gate).
- No GPL code in this repo (rustudio is a verifier/oracle only — ideas
  and behavior may be referenced, code may not be copied). Check the
  license of every new dependency before adopting it.
- No secrets, cookies, or tokens in the repo, ever.
