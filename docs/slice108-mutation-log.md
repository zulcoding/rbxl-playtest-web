# Slice108 — audit mutasi batch checkpoint

Base: `82d622e` (PR #180). Tidak ada perubahan runtime runner/judge.

## Cara pakai dan batas bukti

```sh
npm run mutation:checkpoint
npm run mutation:checkpoint -- --only runner-skip-walk-baseline-tracker
```

Manifest ada di `tools/mutation-batch.mjs`. Tool menolak target yang tidak
tracked, kotor di index/worktree, bukan file reguler tunggal, atau tidak
memiliki tepat satu kecocokan literal. Baseline dua file Vitest harus hijau
sebelum mutasi. Satu mutan aktif per run; byte asli dikembalikan di `finally`
dan hash SHA-256 diverifikasi sebelum hasil dicatat. Batch mengunci worktree
agar tidak bertabrakan dengan batch lain. Jangan edit target atau jalankan
proof/build di worktree yang sama selama batch aktif. `SIGINT`/`SIGTERM`
masuk jalur pemulihan; `SIGKILL` atau host mati tidak bisa ditangani. Bila
terputus paksa, tinjau `git diff` target dan pulihkan dari Git setelah
memastikan batch sudah berhenti, lalu hapus direktori lock yang ditunjukkan
oleh `git rev-parse --git-path roplay-mutation-batch.lock`.

`KILLED` = Vitest exit 1 dengan kegagalan tes yang tercatat;
`SURVIVED` = kedua file tes lulus. Startup/collection error bukan kill.
Survivor atau error membuat batch exit nonzero. Tes dengan snapshot injeksi
mengisolasi empat fase yang bisa mencatat prompt, lalu memeriksa bahwa
percobaan kosong tetap `failed`. Pada `walk stop` dan `landed`, stub `waitFor`
sengaja tidak mencatat snapshot: `waitForState` produksi juga mencatatnya,
jadi hasil mutasi ini menguji kontrak runner, bukan membuktikan bug gameplay
produksi yang dapat direproduksi.

## Workflow checkpoint untuk bundle Roblox lokal

Setelah batch hijau dan target bersih, jalankan checkpoint pada bundle asli
hasil ekspor lokal (lihat [workflow bundle](../proofs/gameplay-checkpoint/README.md)):

```sh
npm run build
npm run proof:checkpoint -- /path/ke/bundle.json
```

Batch menguji apakah tes menangkap regresi runner/judge; checkpoint menguji
jalur yang sama dengan telemetry nyata dari bundle Roblox dan input CDP di
Chromium SwiftShader. Simpan JSON hasil secara lokal bersama SHA bundle dan
revisi repo. Periksa `pass`, spawn non-fallback, perpindahan WASD, peak
lompat dan mendarat, error script, serta verdict prompt. `triggered`
memerlukan dispatch untuk ID prompt yang ditekan; `none-visible` dengan
sensus bukan bukti interaksi. Untuk pembandingan Studio PC, pakai revisi
place dan rute/input yang sama, lalu catat selisih spawn, jalan, lompat,
mendarat, atau prompt. Slice ini tidak menjalankan ulang checkpoint bundle
asli atau pembandingan Studio. **Studio/GPU/publish tetap HOLD.**

## Hasil aktual

`node tools/mutation-batch.mjs`, sebelum fixture slice108 (exit 1):

```text
Baseline: 61 tes lulus
SURVIVED runner-skip-walk-baseline-tracker (0/61 tes gagal)
SURVIVED runner-skip-walk-stop-tracker (0/61 tes gagal)
SURVIVED runner-skip-landed-tracker (0/61 tes gagal)
KILLED runner-skip-jump-polling-tracker (1/61 tes gagal)
KILLED judge-target-prefix (1/61 tes gagal)
KILLED judge-census-reject-equal (10/61 tes gagal)
KILLED runner-skip-before-tracker (1/61 tes gagal)
Summary: 4 KILLED, 3 SURVIVED, 0 ERROR
```

Sesudah fixture (exit 0); jump polling sudah terkunci oleh tes slice105,
dan kini juga diperiksa oleh fixture satu-fase yang sama:

```text
Baseline: 65 tes lulus
KILLED runner-skip-walk-baseline-tracker (1/65 tes gagal)
KILLED runner-skip-walk-stop-tracker (1/65 tes gagal)
KILLED runner-skip-landed-tracker (1/65 tes gagal)
KILLED runner-skip-jump-polling-tracker (2/65 tes gagal)
KILLED judge-target-prefix (1/65 tes gagal)
KILLED judge-census-reject-equal (10/65 tes gagal)
KILLED runner-skip-before-tracker (1/65 tes gagal)
Summary: 7 KILLED, 0 SURVIVED, 0 ERROR
```

Validasi tambahan: tiga file Vitest terarah lulus (76 tes, termasuk helper
batch); `npx tsc --noEmit` exit 0. Mode `--only` lewat npm menghasilkan
`Summary: 1 KILLED, 0 SURVIVED, 0 ERROR` (exit 0). Uji manual `SIGTERM`
saat mutan walk baseline aktif menghasilkan exit 1 dengan byte target
pulih identik.
