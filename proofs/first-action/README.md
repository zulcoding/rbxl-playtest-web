# First-action parity probe (slice 88)

Probe offline terkecil untuk membuktikan satu interaksi pemain
normal berjalan utuh: bundle dimuat -> `LocalScript` jalan ->
klik tombol GUI -> `Activated` Luau -> hasil terlihat berubah.
Fixture sintetis, tanpa aset, tanpa API Roblox baru.

**Fixture hijau BUKAN bukti paritas game asli, Studio, GPU,
atau perangkat sentuh.** Itu hanya membuktikan jalur
browser -> input -> Luau -> hasil terlihat pada fixture ini.

## Isi

- `tools/fixtures/make-first-action-fixture.mjs` — generator
  fixture (deterministik, jalankan ulang untuk regenerasi).
- `test/fixtures/first-action-bundle.json` — bundle offline:
  satu `ScreenGui`, `Counter` TextLabel (authored `BOOT`),
  `ActionButton` TextButton `TAP`, satu `LocalScript`.
- `test/first-action.test.ts` — regresi integrasi otomatis
  lewat jalur pemain normal (validasi bundle,
  `PlaytestContexts`, snapshot -> DomHud,
  `onButtonClick -> client.fireGuiClick` seperti `src/main.ts`).

## Hasil yang diharapkan

1. Bundle termuat, counter berubah `BOOT` -> `READY 0`
   (bukti `LocalScript` benar-benar jalan).
2. Satu klik pada `TAP` -> `READY 1`, warna counter berubah.
3. Klik di luar tombol -> tidak ada perubahan.
4. Klik kedua -> `READY 2`, warna berubah lagi.
5. Reload -> kembali `READY 0`.
6. Tidak ada error runtime, tidak ada aset/network eksternal.

Otomatis: `npx vitest run test/first-action.test.ts`.

## Checklist replay manual (browser vs Studio)

Catat untuk tiap run: revisi player (commit), revisi fixture,
browser + versi, viewport, mode GPU, hasil tiap langkah di
atas, dan divergensi pertama yang terlihat.

| Checkpoint | Browser (RoPlay) | Studio |
| --- | --- | --- |
| Bundle/place termuat |  | UNVERIFIED |
| `READY 0` tampil |  | UNVERIFIED |
| Klik 1 -> `READY 1` + warna |  | UNVERIFIED |
| Klik luar -> diam |  | UNVERIFIED |
| Klik 2 -> `READY 2` + warna |  | UNVERIFIED |
| Reload -> `READY 0` |  | UNVERIFIED |
| Error runtime |  | UNVERIFIED |

- Dua run cold-start: viewport desktop dan viewport sempit.
  Viewport sempit bukan validasi perangkat sentuh.
- Kolom Studio tetap `UNVERIFIED` sampai perbandingan
  benar-benar dilakukan di Studio; jangan diisi dari tebakan.
- Terapkan checklist yang sama secara privat ke export game
  asli (mis. Desa) dan catat hasilnya di tracker privat,
  bukan di repo publik ini. Kegagalan paling awal (load,
  spawn, gerak, interaksi, feedback) adalah prioritas slice
  berikutnya, bukan API member berikutnya.
