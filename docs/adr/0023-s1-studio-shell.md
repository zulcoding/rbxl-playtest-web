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
  ditulis balik. Bundle edit raksasa yang gagal sessionStorage
  tetap jalan sesi berjalan (persist best-effort).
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
