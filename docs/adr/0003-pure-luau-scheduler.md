# ADR-0003: Scheduler + signal murni Luau, JS hanya step(dt)

Status: accepted (Rizky, 2026-12-13)
Date: 2026-12-13

## Context

T02 adalah gate go/no-go Tahap 0: seluruh permukaan scheduler/signal
Tier 1 (`task.wait/spawn/defer/delay`, Signal
`Connect/Once/Fire/Wait/Disconnect`, pola `WaitForChild`) harus
terbukti di atas luau-web@1.5.1 sebelum T03 dibuka. Risiko utamanya
adalah coroutine yield yang menyeberang batas WASM–JS (deadlock /
semantik tak terduga), dan env luau-web yang readonly sesudah engine
dibuat (temuan T01: host function hanya bisa didaftarkan saat
create; `_G` juga readonly dan terpisah dari global bare —
terverifikasi T02).

## Decision

Scheduler bootstrap **murni Luau**
(`src/luau/bootstrap/scheduler.luau`, diimpor TS sebagai `?raw`
supaya sumber Luau tetap file Luau asli yang bisa di-lint/di-review
sebagai Luau, bukan string di dalam TS). Seluruh antrean dan resume
coroutine ada di Luau; JS (`src/luau/Scheduler.ts`) hanya:

- `step(dt)` tiap frame — jam virtual maju `dt` detik,
- `fireRaw(nama, ...args)` — event mentah diantre, dikirim ke
  handler `Scheduler.onRaw` di awal step berikutnya,
- `run(source, chunkName)` — script dijalankan sebagai thread
  `task.spawn` (dibungkus satu baris; header `--!strict` tidak
  didukung jalur ini, runner script penuh = T07).

Jembatan ke Luau adalah satu dispatch function yang di-capture JS
dari chunk bootstrap (`captureCallback`); bootstrap memasang global
bare `task`, `Signal`, `FakeInstance`, `Scheduler`. Error callback
dikirim ke host `__outputError` yang didaftarkan saat engine dibuat
(tidak bisa ditimpa pemanggil). Tidak ada yield yang menyeberang
batas WASM–JS: coroutine hanya di-resume dari dalam Luau, dan yield
yang dikenal scheduler (`task.wait`, `Signal:Wait`, `WaitForChild`)
didaftarkan lewat nilai yield itu sendiri. Yield manual lain di
thread spawn tidak didukung: thread dibiarkan suspended + warn.

Semantik/urutan deterministik (didokumentasikan, dites):

- `task.spawn`: resume seketika sampai yield pertama (Roblox).
- `step(dt)`: antrean defer + daftar timer di-snapshot di **awal
  step, sebelum handler mana pun jalan**; `now += dt`, lalu
  (1) raw event FIFO, (2) defer snapshot FIFO, (3) timer snapshot
  yang jatuh tempo urut wake naik lalu seq FIFO. Kerja yang diantre
  selama step (defer/`delay(0)`/`wait(0)` dari handler raw, defer,
  atau timer) selalu menunggu step berikutnya. (Snapshot awal ini
  hasil fix loop 1 review Dot PR #3: versi pertama men-snapshot
  setelah fase raw sehingga kerja antrean-dalam-step bocor ke step
  yang sama.)
- **Aproksimasi runner, bukan semantik persis Roblox:** Roblox
  membedakan `task.defer` (jalan di akhir resumption cycle yang
  sedang berjalan) dari `task.wait(0)` (resume di Heartbeat
  berikutnya). Di runner ini keduanya sama-sama resume di step
  berikutnya (defer di fase defer, wait(0) di fase timer), karena
  satu `step(dt)` = satu frame runner dan tidak ada resumption
  cycle sub-frame. Klaim TERBUKTI Tier 1 untuk scheduler berlaku
  dengan aproksimasi ini; pola quest/NPC/UI kita tidak boleh
  bergantung pada perbedaan defer-vs-wait(0) sub-frame.
- `task.wait(s)` mengembalikan elapsed virtual; `task.delay`
  menerima argumen tambahan; keduanya menerima function atau thread.
- `Signal:Fire`: koneksi snapshot urut Connect (yang sudah
  Disconnect dilewati, Connect saat Fire tidak ikut Fire ini), lalu
  waiter `Wait` FIFO. Tiap callback jalan di thread sendiri;
  `Once` disconnect sebelum callback jalan; error satu callback
  masuk Output dan tidak menghentikan callback lain.
- `WaitForChild` dibuktikan pada `FakeInstance` minimal (child
  registry + `ChildAdded`); waiter dicabut sebelum resume sehingga
  resume tepat satu kali walau child ditambah/dihapus/ditambah lagi.
  Timeout opsional: resume `nil` + warn. Instance penuh tetap T07.

## Evidence (2026-12-13, lokal)

Vitest Node headless, engine luau-web asli: 28/28 tes lolos
(12 T01 + fold-in Dot, 16 T02 termasuk 4 tes fix loop 1 Dot:
skenario antre-dalam-step A→B/C/D step berikut, `wait(0)` dari
callback defer elapsed = dt, `delay(0)` dari callback timer, dan
cleanup koneksi mati Disconnect/Once). Gate T02 a–e masing-masing satu tes
khusus. Stress deterministik: 100 coroutine `wait` dua fase +
50 `delay` + 20 waiter signal, 1800 step × 1/60 (30 detik virtual),
counts dan urutan persis (ekspektasi dihitung independen di JS,
termasuk hash urutan yang dihitung Luau), identik di dua run,
antrean kosong di akhir. Build Vite sukses; app chunk 16.54 kB
(gzip 5.80 kB), varian Luau sama seperti ADR-0002.

Fold-in review Dot PR #2: kontrak `captureCallback` diperjelas —
chunk return bukan function (mis. 42) dicatat ke Output sekali lalu
`TypeError` jelas; callback yang melempar masuk Output dan callback
lain tetap jalan; host function return tuple/array diterima Luau
sebagai multi-return. `destroy()` dibuat idempotent.

## Consequences / belum terbukti

- Shim T07+ harus mendaftarkan semua host function di awal atau
  memakai pola registry, karena env readonly sesudah create.
- `Signal`/`FakeInstance` global adalah permukaan shim T02, bukan
  API Roblox final; T07 mengganti FakeInstance dengan Instance tree
  asli dan meninjau ulang global yang diekspos.
- Tes berjalan di Node (JSPI); perilaku varian Asyncify di browser
  tanpa JSPI belum dipetakan (lihat addendum ADR-0002).
