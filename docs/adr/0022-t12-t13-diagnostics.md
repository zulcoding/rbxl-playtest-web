# ADR-0022 — T12/T13 konsol Luau, telemetry, parity gate

Status: diterima (issue #20). Konteks: telemetry Missing API dan
Output sudah ada sejak T07/T11 tapi hanya angka di panel;
hot-reload watcher Lune sudah ada di server bundle (ADR-0021)
tapi belum terukur; parity Studio PC belum punya checklist
tertulis yang bisa dicentang.

## Keputusan

- Konsol diagnostik overlay (F2 / tombol header / `?console=1`,
  Escape tutup): Output script, input Luau server/client
  (awalan `c:`/`s:`, default server), Missing API Telemetry
  tergrup per konteks+tier+api dengan jumlah, script error,
  kebijakan degradasi, checklist parity, verdict hot-reload.
  Semua teks `textContent` (output script game tidak bisa XSS).
  Input konsol tidak menggerakkan avatar/prompt (guard form
  target di handler keyboard game).
- Logika murni di `src/diagnostics/diagnostics.ts`
  (summarizeTelemetry, parseConsoleCommand, parityProgress,
  hotReloadVerdict) — deterministik dan dites tanpa DOM.
- Checklist parity 8 item (file identik hash sama, spawn,
  walk/jump, quest, HUD, NPC/prompt, telemetry tier3,
  screenshot spot sama) tersimpan localStorage per bundleId;
  rincian + aturan keputusan di `docs/parity-gate.md`.
  Quest/physics/spawn gagal = gate gagal; beda kosmetik boleh
  selama bentuk/siluet sama; tier3 menyentuh quest = gagal.
- Hot-reload terukur: SSE bundle baru menyimpan timestamp di
  sessionStorage sebelum reload, player siap (`ready`) menghitung
  selisihnya, verdict gate <15 detik tampil di konsol +
  `dataset.hotReloadMs`. Watcher/exporter tetap ADR-0021.

## Konsekuensi

- API di luar kontrak sekarang terlihat per nama + jumlah +
  konteks, bukan cuma total — gap bisa diprioritaskan dari
  konsol/screenshot agent tanpa PC.
- Konsol menjalankan Luau di konteks hidup yang sama dengan
  game (sengaja, alat internal); bukan jalur edit/save-back,
  tidak mengubah file/bundle.
- Parity gate tetap manual di Studio PC (sumber kebenaran);
  checklist hanya mencatat, tidak mengklaim lolos otomatis.
- FPS GPU laptop >=60 masih belum terverifikasi (headless
  SwiftShader saja).

## Fix loop 1 (Dot PR#36, 85/100)

- P2-01 hot-reload jujur pipeline: watcher server mencatat
  `sourceChangedAt` saat pertama melihat source berubah
  (sebelum debounce), diteruskan lewat build (termasuk build
  susulan) ke meta + event SSE `bundle`/`hello` bersama
  `place`, `bundleId`, dan `serverNow`. Client menyimpan
  record terikat place+bundleId sebelum reload dan menghitung
  edit->player-siap dari timestamp itu dengan koreksi beda jam
  server/client; record place/bundle lain atau tanpa timestamp
  tidak diklaim. Tes exporter lambat 900ms membuktikan waktu
  exporter ikut terukur.
- P2-02 routing keyboard terpusat
  (`src/gui/keyboardRouting.ts`): F2 toggle dari mana pun
  termasuk input konsol fokus, Escape menutup konsol terbuka,
  ketikan konsol/form tidak jadi input game. Transisi
  buka/tutup melepas tombol aktif renderer + prompt hold +
  UserInput (`InputEnded` untuk yang tercatat ditahan), input
  avatar di-suspend selama konsol terbuka, key repeat tidak
  menghidupkan lagi tombol yang sudah dilepas.
- P2-03 parity fingerprint konten: bundle lokal
  (`?bundle=`/default) memakai SHA-256 JSON kanonis seluruh
  bundle sebagai kunci checklist, bukan `gameName`; bundle
  server tetap bundleId hash isi. Konten berubah dengan nama
  sama mulai checklist baru.
