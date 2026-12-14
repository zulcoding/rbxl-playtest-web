# ADR-0023 — S1 web studio shell, Explorer, Properties

Status: diterima (issue #21). Player read-only cut list dibuka
hanya jalur studio internal ini (milestone S1–S4 disetujui
Rizky); save-back tetap S4, belum ada di S1.

## Keputusan

- Masuk studio lewat tombol header Studio / `?studio=1`
  (`&select=<instanceId>` memilih awal, agent-readable).
- Model edit murni `src/studio/editModel.ts` di atas clone
  bundle: Explorer tree, pilih, Instance.new (16 kelas umum,
  default property masuk akal, Script/LocalScript/ModuleScript
  ikut entri scripts), duplikat subtree (id unik, Ref internal
  di-remap, Ref luar tetap asli, script tersalin), hapus
  subtree+script (root DataModel dilindungi), rename,
  Properties typed (Vector3/Color3/CFrame posisi/Enum/UDim2/
  boolean/angka/teks; Ref read-only S1), Attributes/Tags tampil.
- Undo/redo snapshot bundle edit cap 50 (Ctrl+Z/Y, Delete),
  redo gugur saat edit baru.
- Isolasi Edit/Play: mode Edit tidak menjalankan script bundle,
  bridge/Luau tidak maju, input avatar suspended, HUD/prompt
  game tidak tampil. Play = deep clone bundle edit lewat reload
  halaman; Stop = reload balik Edit. State Edit + undo/redo +
  seleksi di sessionStorage; mutasi runtime Play tidak pernah
  ditulis balik.
- Sesudah operasi edit, scene + collider dibangun ulang dari
  bundle edit (`ProxyRenderer.refreshPlayable`, kamera orbit
  dipertahankan, listener tidak diduplikasi) — collider tidak
  basi dari state sebelumnya.
- Shell DOM `src/studio/StudioShell.ts`: Explorer kiri,
  Properties kanan (sembunyi ≤760px), toolbar Edit/Play/Undo/
  Redo, mode Play hanya tombol Stop. Semua teks textContent.

## Konsekuensi / batas jujur

- Belum gizmo 3D (S2), script editor (S3), save-back (S4).
- Seleksi belum highlight 3D; terlihat di Explorer + Properties.
- Properties hanya property yang ada di bundle; menambah
  property baru menyusul kebutuhan S2/S3.
- Screenshot gate SpikeGame desktop 1280x720 + mobile 390x844:
  Explorer CoinPad terpilih, Properties/Attributes terbaca,
  HUD game tidak tampil di Edit. FPS GPU laptop ≥60 masih
  belum terverifikasi.

## Fix loop 1 (Dot PR#37, 78)

- Persist di-namespace `roplay:studio:<project>:<fingerprint>`
  (project = place/bundle/gameName, fingerprint SHA-256 bundle
  sumber / bundleId server); restore hanya bila project +
  fingerprint persis sama. Persist gagal (quota) = error jelas
  di toolbar dan reload Play/Stop **dibatalkan** supaya edit
  tidak hilang diam (`src/studio/persist.ts`).
- Hapus instance membersihkan Ref dangling dari instance tersisa
  jadi `null` (properties + attributes, rekursif); bundle edit
  tetap valid semantik, undo mengembalikan Ref asli.
- Mode Edit menutup batas dispatch: konsol Luau (tombol/F2/
  `?console=1`/runLuau) dan dispatch gameplay (klik HUD,
  prompt trigger/hold, UserInput keyboard/pointer) nonaktif
  sampai Play (`canDispatchGameplay`).
- Refresh scene Edit serial yang pulih dari reject
  (`createSerialRefresh`): gagal dilaporkan di toolbar, edit
  berikutnya tetap refresh.
- Tes 296/296; screenshot Edit CoinPad terpilih sesudah fix.

## Fix loop 2 (Dot PR#37, 87)

- Hot-reload SSE ditahan selama Studio aktif (Edit maupun
  Play): bundle baru dari server tidak me-reload halaman
  (reload memuat fingerprint baru, state edit tidak
  ter-restore, edit hilang diam). Sebagai gantinya toolbar
  Studio menampilkan notifikasi bundle baru tersedia +
  `dataset.studioBundleUpdate`; memuatnya keputusan eksplisit
  lewat keluar Studio. Player biasa tetap hot-reload
  (`src/studio/hotReload.ts`, notifikasi terpisah dari error
  toolbar supaya edit berikutnya tidak menghapusnya).
- Keluar Studio = discard eksplisit (konfirmasi menyebut nama
  project) yang menghapus HANYA state project ini (semua
  fingerprint-nya); state project lain utuh
  (`discardStudioProject`).
- Tes 298/298.

## Fix loop 3 (Dot PR#37, 89)

- Pin fingerprint bundle sumber sepanjang sesi Studio:
  menahan reload SSE (loop 2) tidak cukup karena Play/Stop
  tetap reload dan fetch latest — bundle B yang terbit selama
  Edit A mengubah fingerprint dan state edit A tidak
  ter-restore. Sekarang bundleId sumber dipaku di URL
  (`?bundleId=<sha256>`) sejak Studio dibuka (masuk Studio
  memaku bundle yang sedang dimainkan; load Studio pertama
  tanpa pin fetch latest lalu pin dipasang via replaceState).
  Setiap reload sesi (Play, Stop, F5) fetch bundle by-id
  immutable yang sama (`fetchBundleById`, respons bundleId
  beda ditolak), bukan latest. SSE bundle baru tetap
  notifikasi toolbar. Keluar Studio mencabut pin, player
  fetch latest lagi. Player biasa mengabaikan pin; pin rusak
  di Studio error jelas, tidak jatuh diam ke latest.
- Tes regresi skenario Dot: Edit A -> SSE B (notify) -> Play
  -> Stop -> state edit A ter-restore utuh; fetchBundleById
  terhadap server asli + penolakan ID invalid/respons beda.
- Batas jujur: pin hanya untuk bundle server (`?place=`);
  bundle lokal `?bundle=` tidak punya by-id, file sumber yang
  berubah di tengah sesi tetap mengubah fingerprint (state
  lama tersimpan tapi tidak ter-restore). Bundle terpaku yang
  terhapus dari cache server = error jelas, state edit tetap
  di sessionStorage dan keluar Studio tetap bisa.
