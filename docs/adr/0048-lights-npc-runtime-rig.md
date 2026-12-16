# ADR-0048: Lampu terarah dan rig NPC runtime (slice11)

**Status:** Diimplementasikan dan diuji lokal. Paritas Studio PC dan
FPS GPU asli belum diverifikasi.

## Konteks

Registry PointLight sudah menangani perubahan runtime dan membatasi
jumlah lampu aktif. Exporter sudah mengekspor `SpotLight` dan
`SurfaceLight`, tetapi renderer belum memakainya. `Shadows` pada
PointLight juga belum memengaruhi render. NPC R6/R15 dari bundle sudah
mendapat rig prosedural; NPC yang dibuat atau diklon Luau sudah bisa
bergerak dengan `Humanoid:MoveTo`, tetapi masih tampak sebagai kotak
anggota terpisah.

## Keputusan

1. **Satu registry lampu lokal.** `PointLight`, `SpotLight`, dan
   `SurfaceLight` berbagi cap 12 lampu aktif. Kandidat harus aktif,
   berada di bawah Workspace, dan punya jangkar yang bisa di-resolve:
   BasePart, rantai Attachment, atau Model dengan `PrimaryPart`.
   Urutkan berdasarkan `Brightness × Range` (tie: id); lampu cadangan
   dipromosikan saat pemenang tidak lagi memenuhi syarat. Intensitas
   proxy `Brightness × Range × 1,5`, decay 1,5, dan jarak mengikuti
   Range efektif (PointLight mempertahankan minimum 1 stud; lampu
   terarah dengan Range 0 tidak aktif).
2. **Arah dan bentuk berkas.** Sumbu lokal `Face` memakai konvensi
   SurfaceGui: Front −Z, Back +Z, Left −X, Right +X, Top +Y,
   Bottom −Y. Rotasi jangkar dan Attachment menentukan arah dunia.
   `Angle` adalah bukaan penuh dalam derajat; batasi ke 0–180°,
   lebarkan khusus SurfaceLight sebesar `min(Angle, 180 − Angle) / 3`
   (setelah clamp), lalu batasi bukaan efektif ke 1–179° dan
   konversikan separuhnya ke radian untuk Three.js `SpotLight`.
   Penumbra SpotLight 0,35; SurfaceLight 0,7. SurfaceLight memakai
   kerucut lebih lebar dan lembut, bukan `RectAreaLight` (tanpa
   shadow dan perlu uniforms tambahan di WebGL). Emitor SurfaceLight
   digeser ke permukaan `Face` sejauh setengah Size pada parent
   BasePart langsung; pada Attachment/Model tetap di titik jangkar.
3. **Bayangan lokal bertier.** Dari lampu aktif dengan `Shadows=true`,
   pilih dengan urutan skor yang sama: low 0, standard 2 (ukuran map
   per lampu 512), desktop 4 (1024); cap ini terpisah dari shadow
   matahari. `Lighting.GlobalShadows=false` menonaktifkan semuanya.
   `applyShadowTier` merekonsiliasi seleksi; map dibuang saat lampu
   kehilangan jatah atau ganti ukuran, dan target SpotLight dilepas
   bersama lampunya. Dirty Luau → WorldBridge → renderer memakai
   `changed` per properti untuk instance yang sudah dikenal supaya
   snapshot basi tidak menimpa state terkini. Pindah ancestor,
   `PrimaryPart`, resize, dan `Destroy` ikut direkonsiliasi. Allowlist
   exporter tidak perlu berubah. Editor lokal bisa membuat dan
   mengedit SpotLight/SurfaceLight; properti non-default teruji
   pada round-trip save-back rekonstruksi Rojo + Lune.
4. **Rig NPC dari struktur aktual.** Model runtime (`Instance.new`
   atau `Clone`) di Workspace dengan Humanoid dan set anggota R6
   atau R15 yang lengkap mendapatkan rig prosedural di `characterRigs`.
   Pilihan rig ditentukan oleh set anggota, bukan `Humanoid.RigType`
   saja. Model parsial saat deteksi, duplikat, campuran, atau dengan
   part kustom terlihat tetap memakai proxy biasa. Proxy anggota
   disembunyikan saat rig aktif agar tidak digambar dua kali.
   `Color`/`Transparency` dan penghapusan anggota diterapkan ke mesh
   rig; `Destroy` anggota aktif melepas mesh itu, `Destroy` Model
   melepas rig dan state turunannya. Anchor `Torso`/`UpperTorso`
   mengikuti `CFrame`/`Size` pada flush yang sama. Anchor yang
   di-`Destroy` hanya menjadi lubang mesh, bukan membekukan rig
   (Dot PR#78, 89/100, P2): transform rig relatif tiap proxy
   anggota/HumanoidRootPart hidup direkam tiap sinkron visual, dan
   pose diteruskan proxy hidup pertama (HumanoidRootPart, lalu
   Head/LowerTorso/anggota lain) dengan offset+rotasi terekam dan
   skala terakhir, termasuk gerak `MoveTo` pada batch `Destroy`
   yang sama. HumanoidRootPart hancur/pindah/diganti hanya
   mengganti binding proxy pengikut; anchor pengganti mengambil
   alih pose lagi. Animasi prosedural jalan/idle menggunakan
   pergerakan pose rig; aturan `MoveTo` garis lurus ADR-0010
   tidak berubah.

## Bukti

- `test/lights-npc.test.ts`: enam sumbu Face, transform Attachment
  dan `PrimaryPart`, Size, promosi lintas kind, perubahan tier dan
  `GlobalShadows`, dispose, lifecycle Luau `Instance.new`/`Clone`,
  serta merge dirty per properti termasuk snapshot basi.
- `test/runtime-npc.test.ts`: transisi proxy/rig, perubahan anchor
  dan anggota, BodyColors/Shirt/Pants lokal, keluar-masuk Workspace
  dan teardown. Tes end-to-end Luau → WorldBridge → scene membuat
  R6 dengan `Instance.new` dan R15 dengan `Clone`; masing-masing
  mencapai tiga waypoint, `MoveToFinished(true)` tepat enam kali,
  posisi akhir tepat, pose berjalan berubah lalu kembali idle.
  Regresi anchor hancur: unit R15 membuktikan rig mengikuti
  offset+rotasi HumanoidRootPart (batch `Destroy` yang sama),
  fallback Head, HumanoidRootPart pengganti, snapshot basi, dan
  anchor pengganti; end-to-end R6 menghancurkan Torso di tengah
  rute dan memeriksa mesh rig = HRP + offset terotasi yaw tiap
  frame, pose jalan berlanjut, dan `MoveToFinished(true)` kedua.
- `test/studio.test.ts` dan `test/save-back.test.ts`: pembuatan/edit
  lampu terarah serta round-trip properti non-default. Exporter
  Lune `tools/exporter/test-exporter.luau` kasus F menguji kedua
  kelas, termasuk `Face` sebagai enum.
- `npm run proof:lights-npc`: fixture malam deterministik dengan
  R6/R15 **authored** (bukan demo spawn runtime); PNG overview dan
  close-up. Dengan kamera dan geometri tetap, kontrol mematikan satu
  lampu atau hanya `SpotLight.Shadows`. ROI membuktikan pencahayaan
  lantai, arah SurfaceLight, warna dada NPC, dan bayangan meja pada
  lantai yang hilang dengan `Shadows=false`. Laporan merekam hash PNG,
  digest sumber/build, HEAD, dan benchmark SwiftShader. Run lokal:
  9/9 asersi lulus; luma lantai yang tertutup bayangan naik dari
  29,5 ke 115,1 saat `Shadows=false`, sementara ROI lantai terang
  tetap 124,2. Build tree kotor atau `--skip-build` tetap berlabel
  `unverified` walaupun asersi piksel lulus.

## Batasan

- SurfaceLight bukan emitor area; offset permukaan hanya berlaku
  pada parent BasePart langsung. Clamp 1–179° berlaku pada renderer,
  bukan janji pencahayaan Roblox identik di tepi rentang Angle.
- Accessory baru pada NPC runtime belum menempel ke rig; Handle
  tetap proxy BasePart. Rig prosedural bukan dukungan `Animator` atau
  animasi Roblox kustom. `PathfindingService` tidak berubah.
- SwiftShader adalah render software, bukan FPS GPU asli. Round-trip
  Rojo/Lune bukan verifikasi paritas di Studio PC.
