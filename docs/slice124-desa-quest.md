# Slice124: bukti pickup dan feed Desa

`--desa-quest` menguji satu siklus berry, bukan visibilitas HUD atau
penyelesaian 15 feed. Pada ekspor 9630 instance yang SHA-256-nya dipatok
di [route.json](../tools/desa-proof/route.json), run slice123 berhenti di
`carry-not-visible` meski E sudah terkirim. Hasil itu benar untuk
visibilitas, tetapi tidak menentukan apakah pemain membawa berry.

## Mengapa BerryHUD tetap mati

Nomor baris mengacu pada `source` masing-masing skrip dalam ekspor lokal:

- `DesaHijauStartQuestUi` (5-9, 159, 244-250, 983-1000): MAIN memudarkan
  menu lalu mengatur `startFrame.Visible = false`. `DesaHijauUi` tetap
  aktif. Judul dan tombol MAIN masih berada di dalamnya.
- `DH_TitleHudCleaner` (6-14, 44-83) memeriksa teks semua descendant
  setiap 0,2 detik tanpa memeriksa visibilitasnya. Selama judul masih
  ditemukan, ia menonaktifkan `ScreenGui` lain, termasuk `BerryHUD`.
  Cabang pemulihan tidak tercapai. Ia juga bisa menyembunyikan kartu
  tugas melalui induk label berisi `Koin:` (lihat `DesaHijauStartQuestUi`
  907, 1017-1018).
- `BerryGameHUD` (8-17, 49-57, 92-141) mengatur `Visible` anak ketika
  menerima `Progress`, tidak mengaktifkan kembali `BerryHUD`. Dot dan
  bar juga bisa memudar sendiri setelah sekitar tiga detik.

Ini konsekuensi logika skrip, bukan bukti bahwa desain game menghendaki
HUD hilang. Menurut API Roblox, [GetDescendants](https://create.roblox.com/docs/reference/engine/classes/Instance#GetDescendants)
tetap memasukkan objek di bawah frame tersembunyi.
[GuiObject.Visible](https://create.roblox.com/docs/reference/engine/classes/GuiObject#Visible)
mengatur render subtree, dan [LayerCollector.Enabled](https://create.roblox.com/docs/reference/engine/classes/LayerCollector#Enabled)
yang diwarisi `ScreenGui` mematikan render seluruh isinya. Di RoPlay,
`DomHud` memberi layar `display:none` sedangkan anak bisa memiliki
`display:flex` dengan kotak berukuran nol. Tes Luau ke DOM di
`test/gui-hud.test.ts` mengunci perbedaan ini. Tidak ada perubahan
runtime atau skrip game; Studio PC belum dijalankan.

## Kriteria checkpoint

Hanya bundle dengan SHA-256 dan jumlah instance yang cocok serta
`BerryHUD` mati sejak spawn memakai `berryEvidence: pinned-title-cleaner`.
Baseline `0/15` tetap wajib terlihat, bila perlu lewat klik `! Tugas`.
Setelah itu, tiga pengamatan berikut harus cocok:

| Fase | `Quest berry` (fed, carrying, befriended) | `display` lokal dot / bar | Counter |
| --- | --- | --- | --- |
| Tepat sebelum E | `0 0 false` | `none / none` | `0/15` |
| Setelah E | `0 1 false` | `flex / flex` | `0/15` |
| Di NPC setelah feed | `1 0 false` | `none / flex` | `1/15` |

`BerryGameServer` (47-52, 128-147, 165-197) mengirim `Progress` saat
pickup dan saat `FeedHitbox.Touched` mengonsumsi berry. Checkpoint
membaca print dari handler client `DesaHijauStartQuestUi` (1001-1006),
bukan variabel privat server. Print terakhir harus bertambah tepat satu
event per transisi; sebelum berjalan ke NPC status masih harus membawa
berry. Label dan print berasal dari handler yang sama, sementara
`BerryGameHUD` merespons event itu secara terpisah.

`questProgressSource` membedakan `visible-text` dari `hidden-dom-label`.
Yang kedua hanya untuk satu label tugas berry di `DesaHijauUi` dengan
ancestor tersembunyi dan `display:none`. Kedua elemen `BerryHUD` harus
tetap melaporkan `visible:false`. Jalur lain tetap mensyaratkan HUD
terlihat. Bukti dispatch prompt yang tepat, dua leg WASD, kontinuitas
gerak, radius NPC 2,5 stud dan pemeriksaan error skrip tetap berlaku.
Ini tidak mengubah [judge browser G3](../tools/desa-proof/README.md).

## Reproduksi lokal

Gunakan Node 22 (diuji 22.14.0), Chrome dan GPU NVIDIA di Linux.
Bundle dan JSON mentah tetap di luar Git.

```sh
npm ci
npm run build
ROPLAY_MCP_CHROMIUM=/usr/bin/google-chrome ROPLAY_PROOF_GPU=1 \
  __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/10_nvidia.json \
  __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia \
  node tools/gameplay-checkpoint.mjs .desa-bundle.json --desa-quest
```
