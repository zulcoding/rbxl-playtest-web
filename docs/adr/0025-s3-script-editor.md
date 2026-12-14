# ADR-0025 — S3 script editor + playtest loop

Status: diterima (issue #23). Lanjutan S1/S2 (ADR-0023/0024);
save-back tetap S4.

## Keputusan

- Memilih Script/LocalScript/ModuleScript di Explorer membuka
  panel editor bawah Edit (`?studio=1&select=<id-script>`
  deterministik untuk agent/screenshot). Tanpa dependensi
  editor eksternal: textarea transparan di atas `<pre>`
  highlight, gutter nomor baris sinkron scroll, Tab indentasi,
  teks selalu textContent (source bundle tidak bisa XSS).
- Highlight dari tokenizer Luau murni
  (`src/studio/scriptEditor.ts`): keyword/string (kutip,
  kurung panjang, interpolated)/komentar (baris, blok,
  `--!strict`)/angka (hex/binary/underscore/eksponen)/
  builtin/panggilan fungsi. Invariant gabungan token ===
  source persis, termasuk string tak tertutup dan CRLF —
  lapisan highlight tidak pernah bergeser dari textarea.
- Draft di-commit ke model (`setScriptSource`) sebagai satu
  langkah undo per jeda ketik (debounce 800ms), blur, ganti
  script, Ctrl+S, atau Play — bukan per keystroke (snapshot
  undo cap 50). Source sama = no-op; entri `scripts[]` yang
  hilang dibuat ulang dengan runContext kelasnya; edit
  ditolak selama transaksi drag gizmo/UI. Ctrl+Z/Y di editor
  = undo/redo model kanonis studio.
- Playtest loop: tombol Play editor / Ctrl+Enter flush draft
  dulu lalu reload Play clone (yang dieksekusi WASM persis
  teks editor); toolbar Play juga flush. Mode Play kini
  punya Restart (reload bundle edit yang sama) + Stop.
  Isolasi S1 tetap: mutasi runtime tidak menulis ke Edit,
  source edit utuh sesudah Stop.
- Error jelas, shell tidak mati: cek sintaks compile-only
  (`DataModelContext.checkScriptSyntax`, chunk yang sama
  seperti runner, fungsi dibuang tidak terdaftar/dijalankan)
  otomatis sesudah commit + tombol Cek Sintaks; status editor
  menampilkan pesan compiler Luau + nomor baris. Error
  compile saat Play tampil sebagai banner toolbar shell
  (nama script + pesan) + `dataset.studioScriptErrors`,
  script lain tetap jalan (isolasi per-script T11), detail
  di konsol diagnostik F2. Error runtime tetap ke Output.

## Fix loop 1 (Dot PR#39, 86/100)

- P2 Play bypass transaksi drag: hasil commit draft kini
  diskriminan `committed`/`unchanged`/`rejected`
  (`ScriptSourceCommit`) — boolean lama menyamakan draft
  rejected (drag aktif) dengan source sama, sehingga Play
  editor bisa persist+reload tanpa draft. Guard di batas
  bersama `reloadIfPersisted` (`studioTransitionBlock`):
  transaksi drag aktif ATAU flush rejected = navigasi
  ditahan + error toolbar, untuk semua jalur Play/Stop/
  Restart (toolbar shell, tombol/Ctrl+Enter editor). Editor
  sendiri juga menahan Play/tutup/ganti script saat draft
  rejected karena drag; draft tetap di textarea (dirty).
  Persist gagal mengembalikan mode sebelumnya persis
  (Restart dari Play tetap Play).
- P2 cek sintaks async stale: `SyntaxCheckTracker` mengikat
  hasil ke revisi (id+source) persis yang dicek; ketik,
  restore undo/redo, ganti/tutup script meng-invalidate cek
  berjalan. `reloadFromModel` memvalidasi ulang source hasil
  restore. Cek draft yang belum ter-commit dilabeli
  "(draft belum tersimpan)", bukan "tersimpan".
- Tes regresi: Play saat drag (guard + rejected vs unchanged
  + commit sesudah drag selesai) dan tracker stale (edit di
  tengah cek, ganti id, restore). Tes 316/316.

## Konsekuensi / batas jujur

- Bukan Monaco/CodeMirror: tidak ada autocomplete, lint
  type-check Luau, find/replace, atau multi-tab script.
  Interpolated string ditokenisasi satu token utuh (ekspresi
  di dalam `{}` tidak di-highlight terpisah).
- Cek sintaks memakai engine konteks server untuk semua
  kelas script (compile chunk identik); error yang hanya
  muncul di konteks client (API hilang) baru terlihat saat
  Play sebagai telemetry/Output, bukan cek sintaks.
- Commit debounce = satu undo step per jeda >800ms; ketik
  terus tanpa jeda lalu Ctrl+Z kembali ke sebelum burst itu.
- Gate terbukti E2E Chromium CDP asli: edit SpikeServer
  tambah print -> Play -> output `[S3-E2E] quest diedit
  jalan` tereksekusi WASM; Stop source utuh; sintaks rusak
  -> status Edit + banner Play berisi baris 30, HUD/prompt/
  NPC tetap jalan, Restart/Stop hidup. Screenshot
  `s3-editor.png` (highlight+nomor baris+sintaks ok) dan
  `s3-play-error.png`. Tes 314/314. FPS GPU laptop >=60
  masih belum terverifikasi.
