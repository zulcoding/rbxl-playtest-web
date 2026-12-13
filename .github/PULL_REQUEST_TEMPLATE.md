<!-- One task = one branch = one PR. See CONTRIBUTING.md and docs/TASKS.md. -->

## Task

<!-- e.g. T01 — Luau WASM wrapper (ILuauEngine). Link the task in docs/TASKS.md. -->

## Scope

<!-- What this PR does, and explicitly what it does not do (cut list). -->

## Gate evidence

<!-- The task gate from docs/TASKS.md, with the actual evidence:
     test output, CI run, screenshot (desktop/mobile for UI), measurements.
     Never claim done from a sent instruction — paste what was verified. -->

- [ ] Tests / checks run locally: <!-- command + result -->
- [ ] CI green on this head
- [ ] UI screenshot checked (if UI changed), or N/A
- [ ] API contract updated if shim surface changed (docs/API-CONTRACT.md)
- [ ] ADR + CHANGELOG in separate `docs:` commit if a design decision was made
- [ ] No secrets/cookies/tokens, no GPL code, new dependency licenses checked

## Dot review request

Dot, please review this PR and score it /100 (merge gate ≥ 90, max 3 fix
loops). Please check: scope vs task gate, correctness of the evidence
above, API-contract honesty (no silently swallowed unsupported APIs),
and whether anything on the PRD cut list snuck in. Blocking findings
first, then P2/P3.
