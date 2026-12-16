# ADR-0045: Rig R15 + pakaian player bundle (StarterCharacter)

**Status:** Diimplementasikan dan diuji di Node + bukti piksel Chromium
SwiftShader; paritas piksel Studio PC belum diverifikasi.

## Konteks

Avatar sebelumnya R6 saja (ADR-0042): NPC R15 authored tidak ter-rig,
`Humanoid.RigType` tidak diekspor/dirty, dan avatar player selalu
default tanpa pakaian bundle — Shirt/Pants/ShirtGraphic/Accessory/
wajah authored untuk player tidak tampil, pakaian runtime ber-parent
Character lokal ditolak jalur dirty. Aset tetap lokal saja (manifest
bundle), tanpa fetch cloud/cookie Roblox; Three.js pin `0.187.0`,
WebGLRenderer, ES module.

## Keputusan

1. **Rig R15 prosedural 15 part** (`src/character/avatar.ts`):
   LowerTorso/UpperTorso/Head, UpperArm/LowerArm/Hand dan
   UpperLeg/LowerLeg/Foot per sisi; 180 segitiga badan, tinggi total
   5 stud (kaki −2,5, puncak kepala +2,5), lebar ±2,11. Pivot
   bersarang per sendi (Waist/Neck/Shoulder/Elbow/Wrist/Hip/Knee/
   Ankle); origin grup tetap tengah AABB fisika 2×5×2 yang sama
   dengan R6, jadi controller tidak berubah. Pose prosedural:
   jalan (bahu/pinggul berlawanan fase, siku menekuk ke depan,
   lutut ke belakang, pergelangan kaki kompensasi, siklus 3,6
   stud), idle (siku/lutut sedikit menekuk, napas pinggang/kepala),
   lompat (lengan naik, kaki terbelah + lutut menekuk).
2. **Pakaian klasik ke segmen R15** (`src/character/clothing.ts`):
   panel template 585×559 diiris vertikal kontinu antar-sendi —
   Shirt: UpperTorso 0–0,72 + LowerTorso 0,72–1 panel torso,
   lengan 0–0,39/0,39–0,75/0,75–1 panel lengan; Pants:
   LowerTorso 0–0,28 panel torso (di bawah Shirt, shader layered
   yang sama), kaki 0–0,39/0,39–0,79/0,79–1. ShirtGraphic di dada
   UpperTorso. Wajah player = overlay plane transparan di depan
   muka Head (alpha decal membiarkan warna kepala tampil, mengikuti
   pivot Head, tampil di capture `avatar=1`); wajah NPC tetap
   DecalPlanes (ADR-0042).
3. **Deteksi NPC R6/R15**: Model di Workspace dengan set anggota
   lengkap (Part/MeshPart, nama ber-spasi atau tidak) menjadi satu
   rig; jangkar R6 = Torso, R15 = UpperTorso (offset origin
   0,525, skala dari Size jangkar). Part kustom/duplikat anggota
   membatalkan rig (part digambar apa adanya). `RigType` authored
   yang bertentangan dengan set anggota: siluet part menang +
   warning `rigtype-mismatch`; R15 authored tapi set tidak lengkap:
   warning `r15-incomplete`, bukan diam-diam dianggap berhasil.
   BodyColors menang per grup; tanpa itu warna part per segmen.
4. **Player dari StarterCharacter**: sumber authored kanonik
   `StarterPlayer > Model "StarterCharacter"` — Humanoid RigType,
   anggota penuh/parsial/tanpa anggota, BodyColors, Shirt/Pants/
   ShirtGraphic, Accessory+Handle, Decal wajah Front di Head.
   Tanpa StarterCharacter player default R6. Rig player dibangun
   saat `buildScene`, terdaftar di registry avatar yang sama
   dengan NPC (alias `character:local` + id StarterCharacter),
   lalu diadopsi `ProxyRenderer.enablePlayable()`; `ready`
   menunggu aset lokal player. Anggota StarterCharacter dihitung
   rendered dan tidak digambar dobel; part kustom = `nonRendered`
   + warning `player-custom-part`. Report menambah
   `playerRigType` dan `CharacterRig(R6|R15)` di `shapesUsed`;
   accounting total tetap lengkap tepat sekali.
5. **Dirty lifecycle hidup untuk NPC + player**: pakaian/aksesori
   runtime ber-parent Character lokal diterima (Handle Tool di
   Character tetap bukan aksesori kecuali pemilik/tujuan Accessory
   dikenal); slot pemenang, tekstur pinjaman, dan dispose tepat
   sekali mengikuti lifecycle ADR-0042. `Humanoid.RigType` dirty
   (ekspor, save-back default R6, drain Luau) mengganti rig di
   grup yang sama (`setRigType`) sambil mempertahankan pakaian,
   graphic, wajah, aksesori, warna, opasitas, anggota terhapus
   per grup, dan pose; tekstur pinjaman tidak di-dispose.
   `BodyColors` runtime: create/reparent/ubah `*Color`/`*Color3`/
   Destroy diterapkan per grup ke rig pemilik, Destroy/reparent
   revert ke warna dasar part. Alias `*Color` (BrickColor) dan
   `*Color3` satu grup adalah satu warna: penulis terakhir
   mengkanonisasi pasangannya (BrickColor ke RGB palet subset
   renderer, Color3 ke BrickColor terdekat palet yang sama;
   BrickColor di luar palet subset tidak mengkanonisasi Color3),
   urutan `changed` dirty mengkodekan urutan tulis terakhir
   sehingga A/B/A dan B/A/B dalam satu flush diterapkan
   renderer persis penulis terakhirnya tanpa mengubah grup
   lain; authored Color3 menang saat hidrasi bundle, authored
   BrickColor saja menurunkan Color3-nya, dan replikasi
   server ke client konvergen ke warna eksak penulis terakhir
   (Dot PR75 P2). Tulis alias bernilai sama tetap penulis
   terakhir bila pasangannya berubah — Color3 off-palette
   memetakan ke BrickColor terdekat, menulis BrickColor yang
   sama itu mengkanonisasi Color3 ke RGB palet (sinyal,
   dirty, replikasi, dan renderer mengikuti); no-op hanya
   bila alias tertulis dan pasangannya tidak berubah, di
   jalur tulis lokal maupun apply replikasi client
   (Dot PR75 loop2). Pasangan alias satu grup adalah satu
   commit atomik (Dot PR75 loop3): tulis lokal menyimpan
   kedua nilai dan mencatat prop commit (alias yang berubah
   + kunci tertulis) dirty + replikasi sebelum notifikasi
   pertama (`Changed`/
   `GetPropertyChangedSignal` alias, lalu kunci tertulis),
   dan delta replikasi client yang memuat kedua prop satu
   grup di-commit sekali — bukan dua tulis berurutan yang
   mem-fire callback pada nilai antara lalu menimpa tulisan
   callback dengan separuh pasangan kedua. Ekor `changed`
   commit replikasi mempertahankan semantik penulis terakhir
   (Color3 off-palette berakhir di `*Color3`, pasangan palet
   konsisten di `*Color`, prop bukan-ekor tak berubah tidak
   dinotifikasi, pasangan sama persis no-op), sehingga
   callback yang menulis sekali saat notifikasi pertama
   adalah penulis terakhir di nilai Luau, ekor dirty, dan
   renderer, lokal maupun client replikasi. Wajah player runtime: slot Front
   deterministik, ganti template/detach/destroy/duplikat dengan
   tekstur milik entri. Luau: RigType Character awal dari
   StarterCharacter, respawn mempertahankannya bila tidak ada
   StarterCharacter, `getAvatarState` membawa `rigType`.
6. **Capture avatar modes**: semantik layer lama dipertahankan —
   `clean-geometry`/`clean-labels` avatar off, `gameplay-hud` on,
   override eksplisit `avatar=0/1` per shot tanpa bocor antar-shot;
   visibilitas awal diterapkan sebelum frame pertama (tanpa kedip
   player di clean) dan shadow map diinvalidasi. State capture
   menambah `avatarRig {rigType, parts, visible}` +
   `playerRigType`.

## Bukti

- `test/r15-player.test.ts`: 15 part/sendi/proporsi/pose, irisan UV
  kontinu, `setRigType` mempertahankan keadaan, fixture NPC
  R15/R6 + player StarterCharacter (accounting lengkap), dirty
  NPC/player (pakaian/aksesori/wajah/BodyColors/RigType), warning
  mismatch, E2E Luau RigType awal + dirty script + respawn.
- Fixture screenshot `test/fixtures/r15-player-bundle.json`:
  player R15 berpakaian lengkap di tengah, NPC R6 kiri layar
  (x=+4), NPC R15 kanan layar (x=−4), aset lokal yang sama dengan fixture ADR-0042.
- `npm run proof:r15-player` (`tools/r15-player-proof.mjs`):
  Chromium headless SwiftShader, enam capture berlabel kamera
  sama (gameplay/noFace/clean/cleanAvatar/gameplayNoAvatar/
  cleanLabels) plus toggle avatar off/on tanpa reload, asersi
  piksel berlabel (player tampil/hilang per mode+override, NPC
  tetap, warna shirt/pants/topi terbaca) + state capture +
  benchmark `measureFps` SwiftShader (bukan GPU asli). Laporan
  mengikat git HEAD + digest source/dist/fixture, label shot ke
  file PNG-nya (`shots.<label>.file`), dan status artefak
  (`complete` hanya bila semua asersi lulus, selain itu
  `failed-assertions`/`failed` dengan label proof yang sama);
  PNG run sebelumnya di `--out` dibuang sebelum capture; tree
  dirty atau `--skip-build` = unverified (Dot PR75 P3).

## Batasan

- Segmen kotak prosedural, bukan skinning/mesh deformation;
  proporsi R15 adalah aproksimasi blok, bukan mesh avatar Roblox.
- Pakaian klasik saja: layered clothing dan attachment mesh
  aksesori penuh (Attachment authored) belum; aksesori memakai
  target tipe + offset Handle seperti ADR-0042.
- StarterCharacter tidak di-clone ke Character Luau: script yang
  mencari Shirt/BodyColors authored di Character belum menemukannya
  (renderer menampilkannya; objek runtime ber-parent Character
  bekerja penuh). RigType Character Luau sudah mengikuti
  StarterCharacter.
- Ganti RigType saat satu segmen saja terhapus bersifat lossy per
  grup warna (mis. LeftHand hilang → R6 kehilangan lengan kiri;
  kembali ke R15 segmen lengan kiri tetap hilang).
- Paritas Studio PC (proporsi/orientasi piksel) dan FPS GPU asli
  belum diverifikasi; benchmark hanya SwiftShader.
