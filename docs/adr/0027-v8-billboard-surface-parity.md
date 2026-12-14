# ADR-0027: V8 paritas BillboardGui/SurfaceGui (ss-compare P0)

Status: diterima (issue #41, task 1 dari 5 prioritas Gemini Neon
ss-compare PC vs player 2026-12-14).

## Konteks

Screenshot pasangan ss-compare: label seluruh map terproyeksi
sekaligus ukuran layar konstan, tembus atap/dinding, tumpang
tindih — TMII spawn dinding teks "Ruang Pameran" menutup 90%
layar, Desa label seberang desa sama besar dengan label dekat
+ kotak kosong putih. DomHud lama: ukuran label =
`Size.scale * viewport + offset` (scale billboard disalahartikan
fraksi viewport), tanpa skala jarak, tanpa occlusion, tanpa
backface, MaxDistance hanya potong keras. Data bundle Desa
gate26: 29 BillboardGui (Size offset-only 140-308px,
MaxDistance 45-70, banyak AlwaysOnTop) + 26 SurfaceGui tanpa
property ter-export (default). Bubble NPC Text="" ikut tampil
sebagai kotak kosong.

## Keputusan

Modul murni `src/gui/worldLabels.ts`, DomHud mengintegrasikan:

- **Skala perspektif sejati**: Billboard Size scale = stud
  (layout 50px/stud, CSS transform scale ke proyeksi
  `viewportH / (2*d*tan(fov/2))` piksel/stud). Offset piksel
  penuh sampai 25 stud lalu diatenuasi `25/d` — penyimpangan
  sadar dari Roblox (offset konstan) karena game kita memakai
  offset+MaxDistance besar; label dekat tidak berubah, label
  jauh mengecil seperti terbaca di PC. Bentuk/siluet objek
  tidak berubah (aturan performa Rizky).
- **Fade MaxDistance**: opacity turun di 25% terakhir sebelum
  batas; MaxDistance=0 (tak terbatas) soft-cap 160-220 stud
  kecuali AlwaysOnTop (penanda quest tetap tampil).
- **Occlusion**: AlwaysOnTop=false di-raycast AABB collider
  (grid spasial 32 stud + daftar collider raksasa, cache per
  identitas array collider; adornee sendiri dikecualikan,
  toleransi 0,5 stud seperti prompt LOS). AlwaysOnTop=true
  tembus dinding — paritas Roblox, bukan bug.
- **SurfaceGui fisik**: ukuran tampil = muka part (stud) x
  piksel/stud perspektif; ruang layout CanvasSize authored, atau muka x
  PixelsPerStud bila CanvasSize default/auto [0,0] (aspek
  papan fisik terjaga; 800x600 paksa membuat papan 12x3,2
  stud tampil kotak). Backface (kamera di
  belakang normal muka) tidak dirender. Exporter +MaxDistance
  SurfaceGui; schema datamodel +CanvasSize Vector2 auto [0,0];
  snapshot GUI +CanvasSize/PixelsPerStud.
- **Skip kosong/duplikat + cap**: label tanpa Text/Image
  terlihat tidak dirender (bubble kosong); duplikat persis
  (teks+jangkar sama) satu saja; maks 32 label dunia tampil
  (AlwaysOnTop dulu, lalu terdekat); label non-AlwaysOnTop
  tampil <24px lebar disembunyikan (tak terbaca = dinding teks).
- **Z-layer**: label dunia 100 (AlwaysOnTop 900) < prompt 950
  < ScreenGui 1000+ — sudah benar, kini terdokumentasi+tertes
  lewat urutan dataset `worldLabelsVisible/Total` untuk QA.

## Bukti

- Tes `test/world-labels.test.ts` 9 baru: perspektif 2x jarak
  setengah, offset Desa dekat utuh/50 stud setengah/70 stud
  <65px, fade+soft-cap, surface canvas, backface+rotasi,
  skip kosong, cap+duplikat, occlusion grid (dinding/adornee/
  raksasa). Fixture gui-hud lama Face=Front diperbaiki ke Back
  (kamera +Z; Front memang backface).
- Screenshot pasangan spot ss-compare yang sama
  (`~/workspace/roblox/v8-billboard/`): Desa jembatan/spawn,
  TMII spawn/anjungan Bali, Mancing title — diinspeksi visual
  vs `ss-compare/player/*.png` sebelum V8.

## Batasan jujur

- Occlusion AABB (bukan mesh): part rotasi over-bound bisa
  menyembunyikan label yang di PC terlihat di celah sudut.
- Label Frame-only tanpa teks/gambar (penanda warna murni)
  ikut ter-skip bersama bubble kosong.
- Offset atenuasi + cap 32 + soft-cap adalah keputusan
  agent-readable internal, bukan perilaku Roblox persis;
  script game tidak diubah dan tidak perlu cabang web.
- FPS GPU laptop >=60 masih belum terverifikasi (headless
  SwiftShader saja).

## Fix loop 1 (Dot PR#46, 82/100)

- **P2-01 aspek XY independen**: `LabelMetrics.scale` tunggal
  diganti `scaleX`/`scaleY`; display billboard campuran
  stud/offset dan SurfaceGui CanvasSize tak sebanding muka
  kini persis per sumbu. Clamp layout viewport (lebar+tinggi)
  diserap skala per sumbu sehingga ukuran fisik tampil tidak
  berubah oleh clamp.
- **P2-02 grid revisi geometri**: `OcclusionGridCache`
  membandingkan snapshot box+CanCollide per instanceId tiap
  panggilan; collider bergerak (array+panjang sama, elemen
  diganti bridge/studio) di-upsert inkremental, yang hilang
  di-remove — tanpa rebuild penuh, tanpa grid basi.
- **P2-03 DDA voxel eksak**: traversal Amanatides & Woo
  mengunjungi setiap sel yang dipotong sinar; seri tepi/sudut
  mengunjungi sel sisi yang disentuh titik sudut. Marching
  setengah sel dihapus.
- **P2-04 dedupe identitas visual**: kunci = subtree terlihat
  penuh (kelas+props+anak, gambar beda tidak bertabrakan) +
  jangkar persis tanpa pembulatan; sortir prioritas
  AlwaysOnTop/jarak sebelum dedupe.
- Tes world-labels 9 -> 13 (aspek campuran/canvas, DDA
  diagonal+sudut+sisi, revisi pintu geser/CanCollide/hilang,
  identitas gambar + AlwaysOnTop menang dedupe).

## Fix loop 2 (Dot PR#46, 87/100)

- **P2-01 grid sekali per projection, lazy**: `updateProjection`
  me-resolve `OcclusionGridCache.get()` paling banyak sekali
  (kandidat non-AlwaysOnTop pertama), bukan per kandidat —
  pemindaian revisi 8.870 collider tidak lagi dikali jumlah
  label per frame; frame AlwaysOnTop-saja tidak membayar
  pemindaian sama sekali. Cache juga membandingkan geometri
  in-place tanpa alokasi signature untuk collider tak
  berubah, dan scan penghapusan hanya saat keanggotaan
  berubah.
- **P2-02 dedupe root + dimensi efektif**:
  `worldVisualIdentity` kini memasukkan kelas + semua props
  root (Size Billboard, CanvasSize/PixelsPerStud/Face
  Surface, StudsOffset, MaxDistance, AlwaysOnTop), dan
  kunci dedupe DomHud menambah dimensi display + layout
  efektif (turunan muka adornee). Label anak-identik tapi
  root/muka beda tidak lagi hilang; prioritas AlwaysOnTop
  sebelum dedupe tetap.
- Tes: world-labels 13 -> 14 (root Size/CanvasSize/kelas),
  gui-hud +1 (counting-getter: 0 baca box saat semua
  AlwaysOnTop, tepat 1x per collider per projection).
