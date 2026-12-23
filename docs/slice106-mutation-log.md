# Slice106 checkpoint mutation log

Base: `41ca3b2` (PR #178). Before = base tests (56 cases); after =
Slice106 tests (59 cases). Each run applied one replacement, ran both test
files, and restored the original source before the next run. No runtime changes
remain. Log excerpts retain the Vitest result lines; exit 1 with assertion
failures = **KILLED**, exit 0 with both files passing = **SURVIVED**.

**Result:** 2 killed / 4 survived before; 6 killed / 0 survived after.
Five mutants target `promptVerdict` in `tools/checkpoint-judge.mjs`; one targets
`attemptPrompt` in `tools/checkpoint-runner.mjs` to check the runner wiring.
Slice105's equivalent `holdMsFor` floor removal is not counted or rerun: the
expression inside `Math.max` is already at least 600 ms, above the 300 ms floor.

## runner-pressed-id-as-evidence — SURVIVED → KILLED

In `attemptPrompt`, change only the `lastDispatchedPromptId` passed to the judge
from `after?.prompts?.lastDispatchedPromptId ?? null` to `pressed?.id ?? null`.
The new runner test holds the snapshots constant except for the dispatch ID:
`p1` triggers, but `p2` fails even though the counter advances in both cases.
The mutant incorrectly reports `triggered` for `p2`.

```text
$ npx vitest run test/checkpoint-runner.test.ts test/hud-prompt-proof.test.ts
[before]
 Test Files  2 passed (2)
      Tests  56 passed (56)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice106: target p1, dispatch naik untuk p2 -> failed
-   "verdict": "failed",
+   "verdict": "triggered",
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 58 passed (59)
exit=1 KILLED
```

## judge-drop-dispatch-id — KILLED → KILLED

Delete `&& lastDispatchedPromptId === targetId`. Existing judge cases already
reject an unrelated dispatch; the new runner fixture also rejects it.

```text
$ npx vitest run test/checkpoint-runner.test.ts test/hud-prompt-proof.test.ts
[before]
 Test Files  2 failed (2)
      Tests  3 failed | 53 passed (56)
exit=1 KILLED
[after]
 Test Files  2 failed (2)
      Tests  5 failed | 54 passed (59)
exit=1 KILLED
```

## judge-prefix-dispatch-id — SURVIVED → KILLED

Replace `lastDispatchedPromptId === targetId` with
`typeof lastDispatchedPromptId === 'string' && lastDispatchedPromptId.startsWith(targetId)`.
The exporter appends `-2` on sibling slug collisions (`assignIds` in
`tools/exporter/export.luau`). A dispatch for `stamp-2` is not proof that
`stamp` was dispatched. The mutant incorrectly reports `triggered`.

```text
$ npx vitest run test/checkpoint-runner.test.ts test/hud-prompt-proof.test.ts
[before]
 Test Files  2 passed (2)
      Tests  56 passed (56)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice106: suffix ID sibling bukan dispatch untuk target
AssertionError: expected 'triggered' to be 'failed' // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 58 passed (59)
exit=1 KILLED
```

## judge-census-order-none-only — SURVIVED → KILLED

Replace `|| census.enabled > census.total` with
`|| (visibleCount === 0 && census.enabled > census.total)`. Existing coverage
rejects this corrupt census when no prompt is visible. The new case also rejects
it despite otherwise valid trigger evidence; the mutant incorrectly reports
`triggered`.

```text
$ npx vitest run test/checkpoint-runner.test.ts test/hud-prompt-proof.test.ts
[before]
 Test Files  2 passed (2)
      Tests  56 passed (56)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice102: konsistensi antar-kanal verdict fail-closed
AssertionError: expected 'triggered' to be 'failed' // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 58 passed (59)
exit=1 KILLED
```

## judge-rollback-only-zero — SURVIVED → KILLED

Replace `dispatchesAfter < dispatchesBefore` with
`dispatchesAfter === 0 && dispatchesBefore > 0`. The old rollback example was
`5 → 0`. The new `5 → 3` case also fails closed when no prompt was visible;
the mutant incorrectly reports `none-visible`. `5 → 5` is the positive control.

```text
$ npx vitest run test/checkpoint-runner.test.ts test/hud-prompt-proof.test.ts
[before]
 Test Files  2 passed (2)
      Tests  56 passed (56)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice102: konsistensi antar-kanal verdict fail-closed
AssertionError: expected 'none-visible' to be 'failed' // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 58 passed (59)
exit=1 KILLED
```

## judge-history-and-current — KILLED → KILLED

Replace `afterVisibleCount > 0 || sawVisible` with
`afterVisibleCount > 0 && sawVisible`. Existing tests already reject
`none-visible` based on either a visible after-snapshot or visibility history.

```text
$ npx vitest run test/checkpoint-runner.test.ts test/hud-prompt-proof.test.ts
[before]
 Test Files  2 failed (2)
      Tests  3 failed | 53 passed (56)
exit=1 KILLED
[after]
 Test Files  2 failed (2)
      Tests  3 failed | 56 passed (59)
exit=1 KILLED
```
