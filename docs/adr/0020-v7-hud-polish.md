# ADR-0020: V7 HUD polish, anti-overlap billboard, debug overlay

Status: diterima (issue #19, milestone V7 sesudah V6 ADR-0019).

## Konteks

HUD/prompt/billboard sudah jalan (T09/T10), tapi label dunia
diposisikan persis di titik proyeksi: billboard bisa terpotong
tepi viewport, dua label di titik berdekatan saling menutupi,
dan prompt quest bisa tertutup billboard/HUD layar — screenshot
agent jadi tidak bisa dinilai. Panel debug selalu tampil,
mengotori screenshot. Di mobile (390x844) header/panel memakan
ruang dan label lebar bisa keluar layar.

## Keputusan

- `src/gui/layoutLabels.ts` murni geometri piksel, deterministik:
  `resolveLabelLayout` menempatkan label urut prioritas lalu id,
  clamp ke viewport dengan margin 8px, lalu geser menjauhi
  obstacle + label yang sudah ditempatkan (kandidat bawah/atas/
  kanan/kiri obstacle, pilih bebas terdekat ke posisi asal,
  iterasi maks 24). Ruang tidak cukup = tetap di dalam viewport,
  overlap sisa diterima daripada terpotong keluar layar.
- Prioritas: prompt quest (0) menang, billboard AlwaysOnTop (10),
  billboard biasa (20). Di `main.ts` prompt ditempatkan dulu
  dengan obstacle rect HUD layar (`DomHud.screenRects()` dari
  DOM nyata), billboard menghindari prompt + HUD layar.
- Lebar billboard/prompt di-cap `viewport - 16px`; teks wrap
  `overflowWrap: anywhere` bila TextWrapped / teks prompt.
- Kontras/tipografi: teks HUD tanpa TextStroke dapat bayangan
  halus default; prompt background lebih pekat (0.9) + border +
  shadow, object text opacity 0.85. Warna/isi dari game tidak
  diubah, hanya keterbacaan.
- Debug overlay toggle: panel default on, `?debug=0` mulai off,
  F3/backquote/tombol header toggle (`src/gui/debugToggle.ts`,
  `document.body.dataset.debug`). Header/panel responsif
  <=640px (font/padding lebih kecil).

## Bukti

- Tes `test/hud-polish.test.ts` 8 baru: clamp semua tepi,
  tiga label satu titik terpisah tanpa overlap, prompt menang +
  obstacle HUD, mobile tepi kanan/bawah ter-clamp utuh,
  deterministik urutan input, 30 label tetap di viewport,
  parse `?debug=` + tombol toggle. Suite 260/260, build hijau.
- Screenshot headless Chromium SwiftShader diinspeksi:
  1280x720 debug on/off + 390x844 debug on/off
  (`~/workspace/roblox/v7-hud/v7-{desktop,mobile}-{on,off}.png`):
  Skor/Klik terbaca, billboard CoinPad di atas prompt
  "E Ambil koin" tanpa saling tutup, mobile tidak terpotong,
  debug off panel hilang dan view membesar.

## Fix loop 1 (Dot PR#34, 83/100)

- P1 billboard berkedip kamera diam: `screenRects()` menghitung
  semua teks/gambar termasuk anak BillboardGui/SurfaceGui, jadi
  posisi label frame sebelumnya jadi obstacle dirinya sendiri
  (Y 200 -> 256 -> 200). Sekarang hanya turunan ScreenGui yang
  jadi obstacle; tes loop main 4 frame kamera diam: posisi
  billboard stabil, `screenRects` hanya label layar.
- P2 isi billboard terpotong mobile: anak di-layout dengan lebar
  asli (600px) lalu induk di-clamp 374px di viewport 390.
  Sekarang `worldLabelSize` (lebar final ter-clamp) dipakai sejak
  `update()` dan layout anak diulangi di `updateProjection`
  bila viewport berubah tanpa snapshot baru; tes DOM 390:
  anak 100% = 374px, cucu 50% = 187px, resize 800 -> 600/300,
  balik 390 -> 374/187.
- Suite 262/262, build hijau. Screenshot mobile 390x844 CDP
  headless SwiftShader diinspeksi
  (`~/workspace/roblox/v7-hud/v7-fix1-mobile.png`): Skor/Klik
  terbaca, billboard CoinPad di atas prompt "E Ambil koin"
  tanpa saling tutup, tidak terpotong.

## Batasan jujur

- FPS headless SwiftShader ~2,7 — bukan GPU; gate GPU laptop
  >=60 FPS masih belum terverifikasi (utang sejak V1).
- Anti-overlap hanya menggeser label dunia/prompt; HUD layar
  dari game sendiri tidak digeser (semantik layout game utuh),
  hanya jadi obstacle.
- `screenRects()` butuh layout DOM nyata; di fake DOM tes
  kosong, geometri murninya yang teruji unit.
- Label sangat banyak di ruang sempit bisa tetap overlap sisa
  (diterima, dicatat di atas).
