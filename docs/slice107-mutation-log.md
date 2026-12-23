# Slice107 checkpoint mutation log

Base: `528a425` (PR #179). Before = 59 tes di base; after = 61 tes
Slice107. Tiap run menerapkan satu mutasi lalu memulihkan source sebelum
run berikutnya. Semua mutan dijalankan dengan:

```sh
npx vitest run test/checkpoint-runner.test.ts test/hud-prompt-proof.test.ts
```

Cuplikan hasil Vitest di bawah: exit 1 dengan kegagalan assertion =
**KILLED**; exit 0 dengan kedua file lulus = **SURVIVED**.
**Hasil: 2 killed / 5 survived → 7 killed / 0 survived.** Tidak ada perubahan
runtime. Audit ini melengkapi slice105/106: arah pencocokan ID dibalik dan
jalur runner dibedakan dari judge murni, khususnya observasi sebelum input,
release yang gagal sendiri, dan sensus sesudah yang hilang.

## judge-target-prefix — SURVIVED → KILLED

`promptVerdict` (`tools/checkpoint-judge.mjs`): ganti
`lastDispatchedPromptId === targetId` dengan
`typeof lastDispatchedPromptId === 'string' && targetId.startsWith(lastDispatchedPromptId)`.
Kebalikan dari prefix yang diuji di slice106: target `game/workspace/post/stamp-2`
dengan dispatch `game/workspace/post/stamp` wajib `failed`; dispatch tepat
`stamp-2` tetap `triggered`.

```text
[before]
 Test Files  2 passed (2)
      Tests  59 passed (59)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice106/107: ID sibling bukan dispatch untuk target di kedua arah
AssertionError: expected 'triggered' to be 'failed' // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 60 passed (61)
exit=1 KILLED
```

## judge-target-includes — SURVIVED → KILLED

`promptVerdict`: ganti perbandingan ID yang sama dengan
`typeof lastDispatchedPromptId === 'string' && targetId.includes(lastDispatchedPromptId)`.
Tes resiprokal yang sama menolak dispatch sibling tanpa suffix.

```text
[before]
 Test Files  2 passed (2)
      Tests  59 passed (59)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice106/107: ID sibling bukan dispatch untuk target di kedua arah
AssertionError: expected 'triggered' to be 'failed' // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 60 passed (61)
exit=1 KILLED
```

## judge-census-reject-equal — KILLED → KILLED

`promptVerdict`: ganti `census.enabled > census.total` dengan
`census.enabled >= census.total`. Tes lama sudah menerima sensus dengan
jumlah enabled sama dengan total, termasuk `0/0`.

```text
[before]
 Test Files  1 failed | 1 passed (2)
      Tests  10 failed | 49 passed (59)
exit=1 KILLED
[after]
 Test Files  1 failed | 1 passed (2)
      Tests  10 failed | 51 passed (61)
exit=1 KILLED
```

## runner-skip-before-tracker — SURVIVED → KILLED

`attemptPrompt` (`tools/checkpoint-runner.mjs`): ganti
`const before = tracker.note(await state());` dengan `const before = await state();`.
Jika prompt hanya terlihat sebelum input, verdict bisa tetap `triggered` tetapi
`sawVisiblePrompt` salah menjadi `false`.

```text
[before]
 Test Files  2 passed (2)
      Tests  59 passed (59)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > scriptErrorsAfter dari snapshot sesudah: triggered tapi pass gugur
AssertionError: expected false to be true // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 60 passed (61)
exit=1 KILLED
```

## runner-swallow-release-error — SURVIVED → KILLED

`pressKey` lewat `attemptPrompt`: ganti `throw upError;` dengan `return;`.
Hold berhasil tetapi `keyUp` gagal; percobaan harus reject dengan error asli,
bukan mengembalikan hasil. Kasus dua error tetap ditangani `AggregateError`.

```text
[before]
 Test Files  2 passed (2)
      Tests  59 passed (59)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice107: hold berhasil tapi keyUp gagal -> error asli merambat
AssertionError: promise resolved "{ census: { total: 1, …(3) }, …(9) }" instead of rejecting
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 60 passed (61)
exit=1 KILLED
```

## runner-synthesize-empty-census — SURVIVED → KILLED

`attemptPrompt`: ubah argumen sensus untuk judge dari `after?.prompts?.census`
ke `after?.prompts?.census ?? { total: 0, enabled: 0 }`. Sensus yang hilang
di snapshot sesudah bukan bukti `none-visible`, meski tidak ada prompt terlihat.

```text
[before]
 Test Files  2 passed (2)
      Tests  59 passed (59)
exit=0 SURVIVED
[after]
 FAIL  test/checkpoint-runner.test.ts > checkpoint runner orchestration (slice93) > slice107: sensus sesudah hilang, kosong bukan none-visible
-   "verdict": "failed",
+   "verdict": "none-visible",
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 60 passed (61)
exit=1 KILLED
```

## runner-report-before-dispatch-id — KILLED → KILLED

`attemptPrompt`: ganti `after?.prompts?.lastDispatchedPromptId ?? null`
dengan `before?.prompts?.lastDispatchedPromptId ?? null` hanya pada hasil
runner, bukan pada input judge. Tes slice106 sudah memeriksa ID hasil, bukan
hanya verdict; mutan tetap memberi verdict benar tetapi melaporkan ID basi.

```text
[before]
 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 57 passed (59)
exit=1 KILLED
[after]
 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 59 passed (61)
exit=1 KILLED
```
