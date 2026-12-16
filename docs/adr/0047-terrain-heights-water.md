# ADR-0047: Terrain voxel heights + water (exporter decode, mesh, collision, save-back dirty)

**Status:** Diimplementasikan slice10; bukti unit + exporter Lune +
proof piksel SwiftShader (`npm run proof:terrain-heights`).
Paritas Studio PC dan FPS GPU asli belum diverifikasi.

## Konteks

Sejak ADR-0018 renderer sudah menggambar heightfield + bidang air
dari `bundle.terrainProxy`, tapi exporter Lune selalu menulis
`terrainProxy = nil` ("Smooth Terrain voxel cut v1"), terrain
bukan collider (avatar jatuh menembus tanah voxel), dan diff
save-back mengabaikan `terrainProxy` diam-diam. Place asli
(Desa Hijau) ternyata membawa voxel SmoothGrid nyata
(51.547 byte, 35 chunk, 37.145 sel: Grass/Mud/Water/Rock/
CrackedLava) yang selama ini tidak pernah sampai ke bundle.

Lune 0.11.2 tidak punya `Terrain:ReadVoxels/FillBlock` (terbukti
probe: "not a valid member"), tetapi properti `SmoothGrid`
(BinaryString) terbaca sebagai string dan bisa ditulis balik.
Format blob diverifikasi terhadap place Desa asli (decode
persis sampai EOF) dan catatan publik format yang sama
(dokumentasi perilaku terrain Rook, Apache-2.0, yang merujuk
catatan rbx-dom PR #444; tabel indeks material cocok dengan
`Terrain.MaterialColors`). Kode decoder di repo ini ditulis
sendiri dari fakta format tersebut.

## Keputusan

1. **Exporter decode SmoothGrid -> heightfield.**
   `tools/exporter/export.luau`: header versi 1 + log2 chunk 5,
   per chunk delta posisi tiga int32 big-endian ter-interleave,
   32^3 sel urut X tercepat/Z/Y terlambat dalam run RLE
   (lead `[count 0x80][occupancy 0x40][material 6 bit]`;
   occupancy byte `b` = terisi `(b+1)/256`, tanpa byte = penuh;
   count byte `n>0` = run `n+1`, count `0` = satu sel + byte
   occupancy air shoreline). Voxel 4 stud. Indeks material
   0=Air, 1=Water, 2..22 material terrain baku; indeks di luar
   tabel (slot kustom) dipetakan `Ground` dan dihitung di
   warning, tidak ditebak diam-diam.
   Kolom (x,z) direduksi: `heights` = permukaan solid teratas
   (dasar/bed di bawah air), `materials` = material kolom
   (`Water` bila air di atas solid, `Air` untuk kolom kosong di
   dalam bbox), `waterHeights` (baru, opsional di schema) =
   permukaan air kolom Water termasuk aproksimasi shoreline,
   dan `solidMask` (baru, opsional) menandai kolom tanpa
   permukaan solid nyata (Air, air menggantung di atas void,
   duplikasi tepi grid satu kolom/baris untuk lebar mesh)
   supaya collision tidak memberi lantai palsu/melebar.
   `cellSize=4`, bounds XZ = pusat kolom tepi. Grid di atas
   256 kolom/sumbu di-agregasi per blok (representatif permukaan
   tertinggi). Gua/overhang di bawah permukaan hilang dalam
   reduksi — jumlah sel terkubur dilaporkan warning
   `terrain-heightfield` per Terrain. Blob rusak/terpotong ->
   `terrainProxy=null` + warning `terrain-decode-failed`,
   ekspor tidak gagal (Studio juga tidak memuat terrain rusak).
   Terrain kosong -> null + `terrain-empty`, tanpa bidang palsu.
   Properti `WaterColor/WaterTransparency/WaterWaveSize/
   WaterWaveSpeed` ikut diekspor (allowlist Terrain).
2. **Renderer mesh + air.** `src/render/terrain.ts`: cap segmen
   mesh 256/sumbu (definisi bersama collision di
   `src/bundle/terrainGrid.ts`) menutupi grid maksimum exporter
   (256 kolom = 255 segmen); grid legacy/manual di atas cap
   di-sample dengan indeks vertex yang sama persis untuk mesh
   dan collision (fix Dot PR#77 P2 — cap 192 lama melewati
   puncak grid 256 kolom di mesh sementara collision grid penuh
   memberi lantai tak terlihat). Quad air di
   `waterHeights` (tidak pernah di bawah bed), bundle lama tanpa
   `waterHeights` tetap quad di `heights` (semantik V5). Kolom
   `Air` berwarna dasar gelap, bukan rumput palsu. Sifat
   non-oklusif ADR-0018 tidak berubah (transparan, depthWrite
   false, cap opacity/quad/mask).
3. **Collision heightfield.** `terrainFromBundle`/
   `terrainHeightAt` (interpolasi segitiga mengikuti triangulasi
   mesh renderer, kolom `Air`/`solidMask=false`/luar grid =
   tanpa support, grid ragged legacy dipertahankan per sel) di `src/character/aabb.ts`;
   `CharacterController` memakainya untuk landing snap, ground
   snap, support, `groundHeightBelow`, spawn tertanam diangkat
   ke permukaan lalu clearance part dicek ulang, fallback spawn
   memilih kolom support terdekat (bukan pusat bbox Air),
   killY mencakup terrain, tebing
   (permukaan naik > step-up dalam satu gerak horizontal)
   memblokir seperti dinding, dan event `Touched/TouchEnded`
   Terrain dengan hysteresis yang sama seperti part. Avatar
   berdiri di dasar di bawah air; renang/buoyancy tetap cut.
   Lereng sangat curam masih bisa didaki perlahan lewat snap
   (aproksimasi tercatat; slide Roblox belum dimodelkan).
   Grid di atas cap segmen mesh memakai subgrid ter-sample yang
   sama persis dengan vertex mesh (`terrainGridSampling`:
   heights/materials di indeks ter-sample, jarak vertex
   efektif per sumbu), jadi kolom terlewat sampling —
   termasuk puncak — hilang dari mesh dan collision sekaligus,
   bukan lantai tak terlihat. Indeks sama bukan fallback sama
   (fix Dot PR#77 loop2, 89/100 P2): sampel yang sel
   `heights`-nya hilang (baris pendek ragged) tergambar
   fallback visual 0 di mesh supaya bidang kontinu, tapi
   collision mempertahankannya NaN dengan mask support
   diturunkan eksplisit per sampel (heights finite + material
   bukan `Air` + `solidMask` bundle bukan `false`) — sampel
   hilang tanpa support walau bundle tanpa `solidMask`,
   tetangga yang ada tetap support, persis ragged tidak
   ter-sample. Entri `solidMask` bundle yang hilang tapi
   `heights`-nya ada tetap support (hanya `false` eksplisit
   mencabut support, paritas ragged lama).
4. **Save-back dirty + preservasi strict.** `diffBundles`
   menolak `terrainProxy` yang berubah dengan error jelas
   (heightfield tidak bisa ditulis balik menjadi voxel; dulu
   edit hilang diam-diam) dan mencatat
   `plan.terrainProxy = 'unchanged'|'absent'`. Salinan
   `terrainProxy` utuh saja tidak cukup (fix Dot PR#77 P2):
   set instance Terrain (id + parent) wajib identik asli vs
   edit — menghapus/menduplikat/me-reparent Terrain ditolak
   sebelum diff diterapkan, karena itu menghancurkan voxel
   file asli sementara plan mengaku `unchanged` (property air
   dan rename tetap boleh). Verifikasi reimpor mode save ke
   file asli strict (`compareBundles` opsi
   `terrainProxy:'strict'` di `exportBundleDiff`):
   `terrainProxy` hasil reimpor yang berbeda/hilang
   menggagalkan save (error), bukan warning. Rekonstruksi
   Rojo (download) terpisah dan tetap lossy: di-warning
   (`terrain-proxy-not-saved` + warning compare reimpor mode
   `lossy`), bukan dianggap sama dan bukan error.
5. **Validator.** `validateBundleSemantics` mengecek
   terrainProxy (sel heights/waterHeights finite, materials
   string, cellSize positif, bounds finite, waterHeights butuh
   heights). Grid ragged/beda bentuk tetap ditoleransi renderer
   defensif (Dot PR#32 loop3/4); exporter selalu konsisten.

## Bukti

- Exporter Lune `test-exporter.luau` case E: blob sintetis
  Grass/Sand/Water-di-atas-Mud/shoreline dengan permukaan
  occupancy persis, Terrain kosong -> null, blob rusak ->
  null + warning. Ekspor place Desa asli: grid 110x144 kolom,
  442 kolom Water, bounds x 726..1162 / z -522..50.
- Unit `test/terrain-heights.test.ts`: validator, quad air di
  waterHeights vs bundle lama, bilinear/Air/luar-grid, jatuh +
  berdiri + Touched Terrain, mendaki lereng, tebing memblokir,
  berdiri di bed danau, spawn tertanam terangkat, save-back
  dirty ditolak/unchanged tercatat. Regresi Dot PR#77: satu tes
  grid ter-sample mesh+collision (puncak 256 kolom tergambar +
  ter-collision; puncak 512 kolom di atas cap hilang dari
  keduanya), Terrain dihapus/diduplikat/di-reparent dengan
  terrainProxy tersalin ditolak, compare strict vs lossy, dan
  pipeline `exportBundleDiff` (Lune palsu) gagal saat reimpor
  kehilangan terrainProxy. Regresi loop2: grid 512 kolom
  baris tengah pendek tanpa `solidMask` — sampel hilang
  `terrainHeightAt` null + mask support false + heights NaN,
  tetangga kiri/atas/bawah tetap support 6, interpolasi ke
  sel hilang tidak meluncur ke 0, fallback spawn melewati sel
  hilang, vertex mesh visual tetap fallback 0. Tes lama character fixture
  disesuaikan: terrain fixture kini permukaan collision
  (avatar tidak lagi respawn jatuh ke timur).
- Proof piksel `tools/terrain-heights-proof.mjs` + fixture
  `terrain-heights-bundle.json` (generator deterministik):
  overview bukit/pantai/danau dan close danau/dermaga/koin,
  asersi fraksi piksel hijau/biru/pasir/kuning, benchmark
  SwiftShader di laporan (bukan GPU asli).

## Batasan jujur

- Heightfield satu permukaan per kolom: gua, overhang, dan
  dinding vertikal voxel menjadi lereng antar kolom. Grid di
  atas 256 segmen/sumbu (di luar keluaran exporter) ter-sample
  bersama mesh+collision: kolom terlewat hilang dari keduanya.
- Warna material = tint preset proxy (ADR-0018), bukan
  `MaterialColors` asli place; material kustom slot >22 jadi
  Ground.
- `Workspace:Raycast` Luau masih mengecualikan Terrain;
  `Terrain:ReadVoxels/WriteVoxels/FillBlock` runtime belum ada.
- Air visual + bed collision saja: tidak ada renang, arus,
  atau splash. FPS GPU laptop dan paritas Studio PC belum
  diverifikasi.
