# First-action parity probe (slice 88)

Probe offline terkecil untuk membuktikan jalur komponen
fake-DOM -> Luau asli pada fixture sintetis: bundle dimuat ->
`LocalScript` jalan -> dispatch `click` langsung pada elemen
fake tombol -> `Activated` Luau -> teks+warna counter berubah.
Tanpa aset, tanpa API Roblox baru.

**Fixture hijau BUKAN bukti paritas game asli, Studio, GPU,
atau perangkat sentuh, dan BUKAN bukti jalur browser utuh.**
Test memakai `FakeElement` (tanpa jsdom/browser): tidak ada
layout, hit-test pointer, atau dispatch event browser asli.
Browser hit-test/dispatch dan reload browser dibuktikan
slice89: `npm run proof:first-action` (Chromium asli, klik
mouse CDP) — lihat hasil di bawah.

## Isi

- `tools/fixtures/make-first-action-fixture.mjs` — generator
  fixture (deterministik, jalankan ulang untuk regenerasi).
- `test/fixtures/first-action-bundle.json` — bundle offline:
  satu `ScreenGui`, `Counter` TextLabel (authored `BOOT`),
  `ActionButton` TextButton `TAP`, satu `LocalScript`.
- `test/first-action.test.ts` — regresi komponen otomatis
  fake-DOM (validasi bundle, `PlaytestContexts`, snapshot ->
  DomHud di atas `FakeElement`, dispatch `click` langsung pada
  elemen fake -> `onButtonClick -> client.fireGuiClick`
  seperti wiring `src/main.ts` -> `Activated` Luau asli).
  Bukan jalur pemain browser: hit-test pointer, dispatch
  event browser, dan reload browser tidak dijalankan test ini.

## Hasil test otomatis (fake-DOM, bukan browser)

1. Bundle termuat, counter berubah `BOOT` -> `READY 0`
   (bukti `LocalScript` benar-benar jalan).
2. Dispatch `click` pada elemen fake `TAP` -> `READY 1`,
   warna counter berubah.
3. Dispatch `click` pada elemen fake counter (di luar tombol)
   -> tidak ada perubahan. Ini bukan hit-test pointer browser.
4. Dispatch kedua pada `TAP` -> `READY 2`, warna berubah lagi.
5. Konteks fresh baru dari bundle sama -> `READY 0`.
   Ini reset konteks baru, **bukan reload browser**.
6. Tidak ada error runtime, tidak ada aset/network eksternal.

Otomatis: `npx vitest run test/first-action.test.ts`.
Browser asli: `npm run proof:first-action` (slice89) —
klik mouse CDP pada tombol -> `READY 1`, klik counter
(luar tombol) diam, klik kedua -> `READY 2`, reload
halaman -> `READY 0`, tanpa error fixture tertangkap
(bukan klaim semua error runtime browser).

## Checklist replay manual (browser vs Studio)

Catat untuk tiap run: revisi player (commit), revisi fixture,
browser + versi, viewport, mode GPU, hasil tiap langkah di
atas, dan divergensi pertama yang terlihat.

| Checkpoint | Browser (RoPlay) | Studio |
| --- | --- | --- |
| Bundle/place termuat | PASS (proof slice89) | UNVERIFIED |
| `READY 0` tampil | PASS (proof slice89) | UNVERIFIED |
| Klik pointer asli (hit-test+dispatch browser) 1 -> `READY 1` + warna | PASS (proof slice89) | UNVERIFIED |
| Klik pointer asli di luar tombol -> diam | PASS (proof slice89) | UNVERIFIED |
| Klik pointer asli 2 -> `READY 2` + warna | PASS (proof slice89) | UNVERIFIED |
| Reload browser -> `READY 0` | PASS (proof slice89) | UNVERIFIED |
| Error fixture tertangkap | PASS tidak ada (proof slice89) | UNVERIFIED |

- Checklist manual: dua run cold-start viewport desktop dan
  sempit. Proof slice89 hanya viewport desktop 1300x760;
  viewport sempit UNVERIFIED dan bukan validasi sentuh.
- Kolom Studio tetap `UNVERIFIED` sampai perbandingan
  benar-benar dilakukan di Studio; jangan diisi dari tebakan.
- Terapkan checklist yang sama secara privat ke export game
  asli (mis. Desa) dan catat hasilnya di tracker privat,
  bukan di repo publik ini. Kegagalan paling awal (load,
  spawn, gerak, interaksi, feedback) adalah prioritas slice
  berikutnya, bukan API member berikutnya.
