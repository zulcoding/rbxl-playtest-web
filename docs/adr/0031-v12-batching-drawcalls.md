# ADR-0031: V12 batching draw call <=150, bentuk tetap

Status: diterima (issue #45, task 5 dari 5 prioritas Gemini Neon
ss-compare PC vs player 2026-12-14).

## Konteks

Draw call scene-graph (`drawCallsApprox`, InstancedMesh = 1)
sebelum V12: Desa gate26 508, TMII 311, Mancing 54, Kebun 37.
Grup instancing dipecah per sel XZ 384 stud, ukuran wedge persis
(248 ukuran wedge berbeda di Desa), roughness/metalness, opacity
persis (41 nilai Transparency di Desa), warna emissive Neon, dan
tekstur pola. Target Gemini: <=150 tanpa mengubah bentuk/siluet
(aturan performa Rizky: kualitas boleh turun, bentuk tetap).

## Keputusan

- **Kunci grup minimal** (`src/render/batching.ts` + scene.ts):
  hanya kind geometri, castShadow, kelas transparan/opaque, dan
  ukuran Truss persis (lattice exact-Size). Split frustum culling
  = kuadran median XZ maks 4 submesh per grup dasar (grup >64
  entri), menggantikan sel 384 stud.
- **Parameter material per-instance**: atribut
  `instanceBatchParams` (roughness, metalness, opacity,
  emissiveIntensity), `instanceBatchEmissive` (rgb + layer
  emissiveMap), `instanceBatchPattern` (layer map, layer bump,
  repeat, bumpScale). Shader MeshStandardMaterial di-inject via
  onBeforeCompile; dummy map/bumpMap/emissiveMap hanya memicu
  define/uv varying, sampling asli dari atlas.
- **Atlas pola**: semua tekstur prosedural V4 (128x128) masuk
  dua DataArrayTexture (warna sRGB untuk map+emissiveMap, linear
  untuk bump), dibangun sekali per scene. Pola Wood/Brick/Grass
  tetap beda per part tanpa grup beda.
- **Wedge/CornerWedge unit** diskala Size (dulu geometri
  exact-Size per ukuran): siluet sama; normal instancing Three
  r187 membagi komponen skala kuadrat sebelum rotasi, setara
  inverse-transpose untuk rotasi+skala, jadi normal lereng tetap
  benar. Wedge/CornerWedge dapat UV planar XZ untuk pola atlas.
- **Dirty tanpa promosi** untuk opacity/emissive dalam kelas
  yang sama: slot batch diperbarui. Promosi Mesh individu hanya
  bila menyeberang kelas transparan/opaque (material opaque
  tidak blending; grup transparan depthWrite mati).

## Hasil benchmark (bundle nyata, drawCallsApprox)

| Game | Instance | Part instanced | Sebelum | Sesudah |
|---|---|---|---|---|
| Desa gate26 | 9.630 | 8.870 | 508 | 41 |
| TMII | 8.511 | 7.947 | 311 | 19 |
| Mancing | 704 | 634 | 54 | 15 |
| Kebun | 458 | 395 | 37 | 12 |

Draw call nyata renderer (`renderer.info`, termasuk shadow
pass) di browser headless SwiftShader 960x600: Desa 82,
Mancing 49, Kebun 59, TMII 39 — semua <=150. Screenshot di
`~/workspace/roblox/v12-batching/` diinspeksi (bentuk/warna/
pola utuh; bukan klaim FPS GPU).

## Batas jujur

- Kuadran median lebih kasar dari sel 384: frustum culling
  membuang lebih sedikit segitiga per frame; draw call turun
  jauh, vertex submission bisa naik di kamera sempit. Distance
  culling part kecil V1 tetap jalan.
- Truss exact-Size: place dengan >~100 ukuran Truss berbeda
  bisa melewati 150 (game kita: 0 Truss). Unit truss ditolak
  karena ketebalan lattice ikut skala = bentuk internal berubah.
- Bump atlas memakai derivatif height per-instance; skala bump
  sama, tapi UV wedge planar XZ (dulu tanpa UV/pola).
- Atlas mengasumsikan tekstur prosedural 128x128; tekstur lain
  jadi layer putih netral (pola hilang, bentuk/warna utuh).
- FPS GPU/laptop Rizky belum terverifikasi; SwiftShader hanya
  bukti render benar + drawCalls dataset.

## Fix loop 1 Dot PR#51 (86/100)

- **Urutan transparan baseline dipulihkan**: batch transparan
  dijangkar di centroid entrinya (matriks slot lokal), jadi
  sorting antar-batch Three membaca posisi nyata, bukan origin
  bersama. Slot di dalam batch diurutkan jauh->dekat dari kamera
  tiap render (`sortTransparentInstances`, permutasi hanya bila
  urutan berubah; instanceIds + indeks ref handle mengikuti).
- **Kepemilikan atlas/dispose reload**: atlas + dummy milik
  BatchContext per scene dan dilepas tepat sekali oleh
  disposeScene (uniform shader tidak terjangkau traversal
  material, sebelumnya bocor tiap reload). Tekstur prosedural
  cache global ditandai shared dan tidak dilepas disposeScene;
  geometri/material/tekstur scene didedupe, dispose ulang no-op.

## Fix loop 2 Dot PR#51 (89/100)

- **Urutan transparan global ruang pandang**: fix loop 1 hanya
  mengurutkan slot di dalam batch + centroid antar-batch; entri
  jauh di batch bercentroid dekat tetap digambar sesudah entri
  dekat di batch kind/kuadran lain, dan jarak Euclidean beda dari
  kedalaman pandang di kamera miring. Sekarang semua part
  transparan (semua kind/castShadow/kuadran) masuk **satu mesh
  tergabung**: geometri template non-indexed per entri dibakar ke
  atribut per-vertex (posisi/normal/uv/warna + atribut batch yang
  sama), segmen indeks per entri diurutkan ulang global
  jauh->dekat menurut `dot(posisi-kamera, arah pandang)` sebelum
  render (`sortTransparentInstances` menerima arah pandang dari
  ProxyRenderer; fallback Euclidean hanya untuk pemanggil lama).
  Indeks entri stabil: dirty move/color/opacity menulis ulang
  vertex/atribut entrinya, destroy/distance-cull meruntuhkan
  vertex, picking Studio memetakan segitiga -> instanceId lewat
  `faceIds` yang mengikuti urutan gambar.
- **Batas jujur**: mesh tergabung `castShadow=false` (bayangan
  kaca hilang, degradasi kualitas; bentuk/warna/urutan utuh,
  nilai per-entri disimpan untuk promosi); frustum culling satu
  bounding sphere untuk semua transparan. Urutan terhadap objek
  transparan individu diselesaikan fix loop 3 di bawah.
- Bukti: tes batching-v12 kamera miring empat kind/castShadow
  berbeda + kasus ruang-pandang vs Euclidean + dirty/destroy
  entri tergabung; screenshot
  `~/workspace/roblox/v12-batching/transparent-global-angled-v12-fix2.webp`
  (Block merah dekat, Wedge kuning, Cylinder hijau, Ball biru
  jauh bertumpuk di kamera miring, blend berlapis terbaca).

## Fix loop 3 Dot PR#51 (89/100)

- **Sisip global terhadap objek transparan individu**: mesh
  tergabung utuh tidak bisa menyisip di antara far-glass / air
  terrain (renderOrder tetap 2) / near-glass, dan hal yang sama
  berlaku MeshPart lokal + part promosi runtime. Sekarang
  `sortTransparentInstances` mempartisi entri tergabung jadi
  bucket per interval kedalaman ruang pandang terhadap objek
  transparan individu di scene (air, MeshPart, promosi,
  rig/avatar tembus; overlay gizmo Studio dikecualikan), lalu
  seluruh urutan bucket + objek diberi renderOrder berurutan
  jauh->dekat — paritas sorting per-objek baseline pada
  granularitas pusat objek. Kedalaman objek individu dari pusat
  bounding box dunia (geometri air berkoordinat dunia di mesh
  origin, jadi posisi objek bukan pusat air). Bucket berbagi
  atribut vertex mesh utama (dirty cukup menulis sekali), hanya
  indeks/faceIds per bucket yang ditulis ulang saat partisi
  berubah; pool bucket dipakai ulang, bucket kosong
  disembunyikan. Bucket terlihat <= objek individu + 1, jadi
  tanpa objek individu tetap 1 draw call transparan dan
  benchmark draw call bundle nyata tidak berubah.
- **Batas jujur**: objek individu besar (bidang air) tetap satu
  kedalaman pusat bbox — sama seperti sorting per-objek
  baseline/Roblox, bukan per-fragmen; entri tergabung yang
  menembus bidang air tidak dipecah per segitiga.
- Bukti: tes batching-v12 dua glass beda kedalaman menyisip
  terhadap promosi runtime (termasuk kamera sisi berlawanan +
  no-op), air terrain, dan MeshPart lokal; screenshot
  `~/workspace/roblox/v12-batching/transparent-interleave-v12-fix3.png`
  (glass biru jauh, MeshPart hijau tengah, glass merah dekat
  bertumpuk, blend berlapis terbaca; SwiftShader).
