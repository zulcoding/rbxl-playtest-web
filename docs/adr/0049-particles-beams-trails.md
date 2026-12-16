# ADR-0049: ParticleEmitter, Beam, dan Trail runtime

Status: Diimplementasikan dan diuji lokal (slice12). Paritas Studio
PC dan FPS GPU asli belum diverifikasi.

## Konteks

`ParticleEmitter`, `Beam`, dan `Trail` sebelumnya cut-list: exporter
tidak membawa propertinya, renderer menghitungnya `nonRendered`
dengan warning `unsupported-class`, dan `ParticleEmitter:Emit`
adalah stub Tier 2. `Trail` bahkan belum ada di datamodel Luau.
Default beberapa properti di skema lama salah terhadap Roblox
(`LightInfluence` 1, `Transparency` Beam 0, `Texture` partikel
kosong).

## Keputusan

1. **Registry efek terpisah** (`src/render/effects.ts`, pola
   DecalPlanes): seed dari bundle, merge dirty per properti dari
   daftar `changed` (snapshot basi tidak menimpa), lifecycle
   ancestry/attachment, dispose geometri/material/texture tepat
   sekali. `scene.ts` hanya mengintegrasikan seed, dirty akhir
   batch, tier, dan dispose.
2. **Jangkar**: ParticleEmitter mengikuti parent BasePart,
   Attachment (rantai transform lokal), atau Model `PrimaryPart`.
   Beam/Trail mengikuti Ref `Attachment0`/`Attachment1`. Efek dan
   jangkar harus descendant Workspace: yang divalidasi adalah part
   akhir hasil resolusi rantai (termasuk lompatan Model →
   `PrimaryPart`), bukan hanya rantai parent efek/attachment —
   `PrimaryPart` di storage bukan jangkar walau Model, attachment,
   dan emitter di Workspace dan handle scene part itu masih ada,
   jadi emitter tidak spawn/`Emit` dan Beam/Trail tidak
   ter-resolve selama part akhir di luar. Attachment/Ref hilang
   atau reparent keluar Workspace menyembunyikan efek tanpa crash;
   kembali masuk menghidupkan lagi, dan untuk emitter masa di luar
   Workspace memutus binding sampel kecepatan (keputusan 5)
   walau `PrimaryPart` yang kembali adalah part yang sama.
   Destroy ancestor membuang subtree; pindah keluar pada batch
   yang sama menyelamatkan.
3. **Simulasi partikel deterministik**: fixed-step 1/60 dengan
   accumulator, RNG mulberry32 seed hash id instance. Reload bundle
   yang sama menghasilkan pola yang sama. Capture beku maju sekali
   1,5 detik pada render pertama sehingga screenshot terisi tanpa
   bergantung jumlah render; render berikutnya tidak memajukan.
   Benchmark FPS memakai dt efek 0 (biaya render saja).
4. **Cap per tier kualitas**: partikel per emitter 100/250/400,
   total hidup 600/2000/5000, Beam+Trail aktif gabungan 24/64/128
   (urutan id deterministik), segmen Beam 8/16/32, titik riwayat
   Trail 32/64/128 untuk low/standard/desktop. Ribbon valid yang
   kalah cap dihitung `fallback` + warning `effect-tier-cap`.
   Semua angka bundle/dirty disanitasi finite dan di-clamp.
5. **ParticleEmitter**: instanced quad billboard satu draw call per
   emitter; Rate/Lifetime/Speed/SpreadAngle/Acceleration/Drag,
   Shape Box/Sphere/Cylinder/Disc, ShapeStyle Volume/Surface,
   ShapeInOut, ShapePartial (aproksimasi skala spawn), Emission-
   Direction, LockedToPart, VelocityInheritance, Rotation/
   RotSpeed, Size/Squash/Color/Transparency sequence (envelope
   Size sebagai variasi acak), TimeScale, ZOffset.
   `VelocityInheritance` memakai sampel kecepatan jangkar per
   langkah yang terikat identitas binding (rantai parent menuju
   part akhir + part akhir, termasuk `PrimaryPart`): binding
   hilang atau berubah — reparent emitter/attachment, ganti
   `PrimaryPart`, keluar Workspace — mereset kecepatan warisan ke
   nol dan menjadikan posisi jangkar baru baseline sampel, sebelum
   burst `Emit` batch yang sama spawn, sehingga kecepatan jangkar
   lama dan lompatan posisi reattach tidak diwarisi. Toggle
   `LockedToPart` saat runtime mengonversi posisi+kecepatan semua
   partikel hidup antara ruang dunia dan ruang lokal jangkar
   (pose final batch dirty), sehingga tidak ada lompatan posisi
   atau arah gerak di jangkar terotasi. `Enabled=false`
   berhenti spawn dan partikel hidup menyelesaikan umur; parent
   keluar Workspace/Destroy menghapus segera. `Emit(count)` nyata:
   burst terantre ke dirty host, terakumulasi per frame, tunduk
   cap, tidak direplikasi (server/client masing-masing satu dirty
   dari konteks pemanggil, tidak dobel).
6. **Beam**: ribbon Bezier kubik antar attachment, control point
   sepanjang LookVector attachment × `CurveSize0/1` (aproksimasi),
   Width0→Width1, FaceCamera atau up attachment terinterpolasi,
   Color/Transparency sequence, TextureMode Stretch/Wrap/Static,
   TextureLength/TextureSpeed scroll UV, Brightness, ZOffset.
7. **Trail**: riwayat titik Attachment0/1 disampling saat dirty
   sync dan langkah simulasi bila displacement endpoint terbesar
   ≥ `MinLength` (bukan midpoint, sehingga rotasi di tempat —
   mis. 90 derajat dengan midpoint diam — tetap tersampling);
   kedaluwarsa `Lifetime`, potong `MaxLength`, WidthScale dan
   Color/Transparency menurut fraksi umur (t=0 kepala), FaceCamera
   dari centerline. Trail statis degenerat dan tidak digambar
   (riwayat tidak difabrikasi). Strip terikat identitas binding
   kedua endpoint (rantai parent Attachment0/1 menuju part akhir
   + part akhir, termasuk `PrimaryPart`), direkonsiliasi pada
   dirty sync dan langkah simulasi sebelum sampling: binding
   hilang — Ref nil/hilang, endpoint atau Trail keluar
   Workspace, `PrimaryPart` di storage, `Enabled=false` — atau
   berubah — ganti Ref, attachment pindah part, ganti
   `PrimaryPart` — mereset riwayat dan mengosongkan `drawRange`
   geometri, sehingga reattach jauh memulai strip segar dari
   satu titik (belum digambar) dan gerak berikutnya hanya
   menggambar vertex di lokasi baru, tanpa segmen jembatan
   melintasi gap invalid, walau binding yang kembali identik.
   Sebaliknya teleport sah dengan binding yang sama tidak pernah
   invalid mempertahankan riwayat dan membuat segmen panjang;
   kalah cap ribbon juga bukan gap binding (endpoint tetap valid,
   riwayat terus disampling langkah simulasi).
8. **Texture**: aset lokal bundle dimuat async seperti Decal
   dengan guard generasi per efek — hanya permintaan terakhir
   yang boleh terpasang; hasil basi (diganti, id sama diminta
   ulang, atau tiba sesudah Destroy) dibuang saat tiba, texture
   terpasang yang terganti dibuang saat penggantinya terpasang,
   kegagalan basi tidak mengubah bucket/material, dan sprite
   prosedural bersama tidak pernah dibuang per efek;
   texture bawaan Roblox (`rbxasset://textures/particles/*`)
   memakai sprite prosedural dan dihitung rendered; texture kustom
   tanpa aset lokal = fallback prosedural + warning
   `effect-texture-placeholder`; muat lokal gagal menurunkan
   bucket ke fallback + warning. Tidak ada fetch aset cloud.
   `FlipbookLayout != None` digambar satu frame, fallback +
   warning `effect-flipbook-unsupported` (properti tetap
   diekspor/round-trip).
9. **Aproksimasi cahaya**: `LightEmission >= 0,5` blending aditif,
   di bawahnya normal. `LightInfluence` menskala warna oleh
   kecerahan daylight scene, bukan pencahayaan per piksel.
   `WindAffectsDrag` diekspor dan terskema tetapi tidak berpengaruh
   (tidak ada angin global). Warna sequence sRGB dikonversi ke
   linear renderer.
10. **Datamodel/exporter/studio/save-back**: skema Beam/
    ParticleEmitter diperbaiki dan Trail ditambah dengan default
    terverifikasi Lune `Instance.new`, enum efek ditambah, dirty
    membawa spesifikasi `Effect` datar, angka non-finite ditolak.
    Exporter membawa allowlist penuh tiga kelas dan mengeluarkannya
    dari cut-list. Studio bisa membuat Attachment dan tiga efek.
    Save-back meng-encode ColorSequence/NumberSequence format Rojo
    dan default kelas efek; diff ke file asli men-decode sequence.
    Catatan: main chunk bootstrap Luau berada di batas 200 local;
    helper encode efek tinggal di dalam `drainDirtyJson` dan kunci
    dirty efek berbagi tabel `DIRTY_KEYS`.
11. **Accounting laporan**: rendered = valid di Workspace dengan
    jangkar/attachment ter-resolve dan tidak kalah cap (termasuk
    `Enabled=false` authored); fallback = texture placeholder/
    flipbook/kalah cap; nonRendered = di luar Workspace, atau di
    Workspace tanpa jangkar/attachment dengan warning
    `effect-no-anchor`/`effect-no-attachment`. Bucket adalah
    build-time kecuali kegagalan muat texture lokal.

## Bukti

- `test/particles-beams.test.ts` (16 tes): accounting fixture dan
  fallback, determinisme posisi antar build, cap tier dan
  naik/turun tier, Enabled/Emit, geometri Beam, riwayat Trail,
  dirty lifecycle lengkap, dispose, Studio create, regresi Dot
  PR #79 (82/100, 3 P2: kepemilikan texture async generasi basi/
  terganti/Destroy, toggle `LockedToPart` dua arah di jangkar
  terotasi 90 derajat, sampling Trail rotasi di tempat 90 derajat
  + kedaluwarsa; loop2 89/100, 1 P2: reset sampel
  `VelocityInheritance` saat reattach langsung, jangkar hilang
  lalu reattach, attachment pindah part, dan ganti `PrimaryPart`
  — `Emit` batch sama di jangkar diam jauh, posisi partikel tetap
  di jangkar baru; loop3 89/100, 1 P2: `PrimaryPart` di storage
  bukan jangkar emitter/Beam/Trail — accounting authored
  `nonRendered`, `Emit` selama di storage ditolak, part yang sama
  kembali ke Workspace jauh + `Emit` batch sama tetap diam karena
  sampel kecepatan ter-reset; loop4 89/100, 1 P2: riwayat Trail
  tidak lagi menyambung gap jangkar invalid — binding endpoint
  hilang/berubah mereset strip + `drawRange`, reattach jauh mulai
  satu titik segar dan gerak baru hanya menggambar vertex lokasi
  baru untuk Ref hilang, ganti endpoint, disable, Trail keluar
  Workspace, attachment pindah part, `PrimaryPart` di storage,
  dan ganti `PrimaryPart`, sedangkan teleport
  binding sama tetap segmen panjang), dan end-to-end
  Luau `Instance.new`/`Clone`/`Emit`/gerak Trail → WorldBridge →
  renderer (Emit server tepat sekali, client Emit lokal, destroy
  ancestor).
- Exporter Lune kasus G: properti non-default, Ref attachment,
  sequence tuple + envelope, enum, tanpa warning cut-list.
- Save-back Rojo+Lune: fixture efek round-trip `.rbxl` bersih
  (sequence, Ref, default).
- `npm run proof:particles-beams`: 7/7 assertion piksel PASS
  (partikel oranye 716→0 px saat off, Beam 485→0 px, Trail hijau
  198→0 px sesudah 90 frame bridge, capture alive=100 pada
  simTime 1,5). Benchmark SwiftShader 960×640 standard: median
  2,0 FPS, 12 sampel, 8 draw call — bukan GPU asli dan bukan
  biaya CPU simulasi. Proof dari working tree dengan symlink
  `node_modules`: mode `build-working-tree-unverified`.
- Full suite: 43 file, 896 tes PASS. Build produksi PASS.

## Batasan

- `Fire`, `Smoke`, `Sparkles` tetap cut-list tidak dirender.
- Flipbook belum dianimasikan; texture cloud tidak di-fetch.
- Efek pada attachment karakter player (rig avatar) belum
  didukung: jangkar harus part authored/runtime di Workspace.
- Kurva Beam, ShapePartial, LightEmission/LightInfluence, dan
  integrasi LockedToPart adalah aproksimasi terdokumentasi, bukan
  paritas piksel Roblox. Kecepatan warisan disampling dari
  displacement jangkar per langkah (bukan AssemblyLinearVelocity);
  teleport jangkar yang sama tanpa ganti binding tetap terbaca
  sebagai gerak.
- Paritas Studio PC dan FPS GPU asli belum diverifikasi.
