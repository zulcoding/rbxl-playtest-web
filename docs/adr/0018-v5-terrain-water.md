# ADR-0018: V5 terrain proxy non-oklusif + bidang air

Status: diterima (issue #17). three@0.187.0 pin; llms.txt dirujuk
sebelum kode. Aturan Rizky: bentuk objek tetap sama, degradasi
kualitas saja; visual agent-readable dari screenshot tanpa PC;
physics sama Roblox; tanpa aset cloud.

## Keputusan

- **Heightfield hanya dari data nyata** (`src/render/terrain.ts`,
  dipindah dari scene.ts): bundle tanpa `terrainProxy.heights`
  tetap tidak menggambar bidang palsu (keputusan T11 — bidang
  default menutup kamera di spawn origin dan tak berguna 900 stud
  dari desa offset). Exporter Lune masih `terrainProxy = nil`
  (Smooth Terrain voxel cut v1), jadi Desa/Mancing/Kebun belum
  membawa heights; tanah mereka tetap part-part bundle sendiri.
- **Warna per-vertex dari grid materials**: tint preset V4 per
  material (Grass/Sand/Rock/Snow/Mud/Ground/dll), tekstur rumput
  prosedural V4 diulang per sel dengan kompensasi mean linear
  supaya tint tidak bergeser. Lereng curam (selisih tinggi
  tetangga > 0,8 stud/sel) diblend ke tint Rock — variasi warna
  saja, bentuk/siluet persis mengikuti heights.
- **Bidang air dari sel `Water`**: quad per sel digabung satu
  BufferGeometry = 1 draw call, di atas dasar (bed) berwarna
  tanah supaya transparansi terbaca. Properti Terrain instance
  ikut: `WaterColor`, `WaterTransparency` (opacity = 1 −
  transparency), `WaterWaveSize`, `WaterWaveSpeed`.
- **Non-oklusif**: air `transparent + depthWrite=false +
  renderOrder 2` (tanah −1, polygonOffset berlawanan) — objek
  quest di bawah/di belakang air tetap terbaca, air tidak pernah
  menutup kamera/pullback. Tanah opaque `depthWrite=true`,
  `receiveShadow`, tanpa grid di atas permukaan.
- **Animasi ringan**: `update(t)` dari ProxyRenderer tiap frame —
  bidang naik-turun ≤ waveSize×0,4, offset tekstur noise
  prosedural bergeser, opacity berosilasi ±6%. Tanpa shader
  khusus, tanpa alokasi per frame.
- **Cap segmen 192/sumbu**: grid heights lebih rapat di-sample
  stride (degradasi kualitas sesuai aturan Rizky); bentuk makro
  tetap. Draw call terrain+air = 2.

## Fix loop 1 (Dot PR#32, 84/100)

- **Cap pemindaian + geometri air**: pindai sel Water dibatasi
  dimensi `materials` tervalidasi (tanpa materials tidak dipindai
  sama sekali; materials lebih kecil dari bounds tidak memindai
  area kosong). Quad air di-cap 8.192: sel melebihi cap digabung
  per blok step×step (blok berisi air = satu quad secakupan blok,
  tinggi rata-rata) — grid 301×301 penuh Water tidak lagi 543.606
  vertex, cakupan tetap sebidang penuh; satu sel renggang di grid
  raksasa tetap satu quad persis selnya.
- **Air tidak tenggelam**: quad dasar diangkat setinggi amplitudo
  gelombang (waveSize×0,4), titik terendah animasi tetap 0,08 di
  atas dasar — WaveSize 0,5/Speed 10 di tanah datar tidak lagi
  hilang di bawah permukaan.
- **Opacity maksimum 0,85**: `WaterTransparency=0` tidak membuat
  air opak; puncak osilasi opacity tetap ≤0,85 sehingga objek di
  belakang air terbaca (non-oklusif ADR ini benar-benar berlaku).
- **Tepi grid bukan batu palsu**: gradien lereng hanya dari
  tetangga di dalam grid heights; tetangga luar grid diabaikan
  (dulu terbaca tinggi 0, tepi dataran tinggi rata jadi Rock).
- Bukti: 3 tes regresi baru (padat/renggang/tanpa-materials,
  titik terendah + puncak opacity disapu t=0..20, tepi dataran
  rata satu warna), screenshot fixture
  `~/workspace/roblox/v5-terrain/v5-fix-fixture.png`
  (WaterTransparency=0, WaveSize maksimum).

## Fix loop 2 (Dot PR#32, 88/100)

- **Blok air tidak menutupi daratan**: gabungan blok step×step
  loop1 membuat satu sel Water menghidupkan quad secakupan blok —
  stripes Water/Grass 130×130 (8.450 sel) jadi 4.225 quad menutup
  semua jalur rumput. Sekarang di atas cap run Water bersebelahan
  setinggi digabung dulu (run vertikal, lalu kolom berurutan
  rentang+tinggi rata-rata sama) menjadi persegi panjang persis:
  stripes cukup 65 quad, luas total persis luas sel Water,
  cakupan daratan nol.
- **Mask per sel untuk sisa lewat cap**: bila persegi panjang
  persis pun >8.192 (mis. checkerboard), quad blok step×step
  di-mask `alphaMap` per sel (kanal uv1, NearestFilter, hijau
  255=Water/0=darat) sehingga fragmen daratan alpha 0. Cap quad
  tetap, cakupan air tetap persis.
- Agregasi dua lintasan atas materials; pasangan koordinat per
  sel tidak lagi disimpan (P3 loop2).
- Bukti: tes regresi stripes 130 (65 quad, lebar tepat satu sel,
  luas = 8.450 sel) + checkerboard 130 (quad ter-cap, mask
  8.450 sel Water / daratan 0).

## Fix loop 3 (Dot PR#32, 87/100)

- **Air bertingkat tidak hilang**: gabungan kolom loop2 merata-rata
  tinggi satu rentang — grid 130x130 penuh Water dengan 65 baris
  tinggi 0 dan sisanya 10 jadi satu quad y=5,28 (melayang di atas
  tingkat rendah, terkubur di tingkat tinggi). Sekarang run
  horizontal per baris diputus setiap tinggi berubah dan hanya
  rentang x+tinggi yang sama persis yang digabung antar-baris:
  kasus Dot cukup 2 quad di y=0,28 dan 10,28 (WaveSize 0,5),
  titik terendah gelombang tetap di atas dasar tiap tingkat.
  Stripes loop2 tetap 65 quad, checkerboard tetap jalur mask.
- **Biaya grid tak beraturan dibatasi**: semua lintasan berjalan
  per baris sepanjang baris itu sendiri (bukan baris-terlebar x
  jumlah-baris), pembuatan rect berhenti begitu lewat cap 8.192,
  dan alphaMap di-crop ke bbox sel Water dengan texel di-cap
  1.048.576 sebelum alokasi (di atas cap di-downsample any-Water
  per texel). Grid checkerboard 130x130 + satu baris 200.000 sel
  + 200.000 baris kosong selesai sebanding sel nyata, mask tetap
  130x130. Tinggi quad blok jalur mask kini sel tertinggi blok
  (tidak pernah terkubur; di atas sel rendah melayang transparan).
- Bukti: tes regresi bertingkat (2 quad, jarak gelombang
  terendah disapu t=0..20) + ragged (8.450 sel, mask 130x130,
  quad ter-cap). 243 tests.

## Fix loop 4 (Dot PR#32, 89/100)

- **UV mask downsample tidak geser**: UV mask lama membagi bbox
  (1025 sel) padahal tekstur hasil downsample menjangkau
  maskW*maskStep (513*2=1026 sel), jadi pusat sel Water isolasi
  (1023,0) membaca texel 512 (0) bukan 511 (255) dan air hilang
  di tengah. Sekarang emitQuad membagi span tekstur
  (maskW*maskStep x maskH*maskStep), UV relatif bbox tetap.
- **Sumbu mask ter-cap maxTextureSize**: cap texel saja
  mengizinkan mask 32769x1. Sumbu kini dibatasi
  min(8192, maxTextureSize); ProxyRenderer meneruskan
  renderer.capabilities.maxTextureSize asli lewat BuildOptions,
  tanpa renderer cap 8192 berlaku. maskStep memperhitungkan
  kedua cap sebelum alokasi.
- Bukti: tes regresi bbox ganjil 1025x1025 (mask 513x513,
  sampel pusat sel tepi/sudut termasuk (1023,0) membaca 255)
  + baris checkerboard 32769x1 (mask <=8192 default,
  <=4096 dengan maxTextureSize 4096). 244 tests.

## Bukti

- Tes: sel Water → bidang air merged (5 sel = 30 vertex),
  transparan/depthWrite=false/opacity dari WaterTransparency,
  renderOrder di atas tanah, vertex color ≥3 warna
  (rumput/pasir/dasar air), animasi terbatas amplitudo; tanpa
  sel Water tidak ada bidang air; grid 300×300 ter-cap
  193×193 vertex.
- Screenshot fixture sintetis (pulau rumput, pantai pasir, danau
  air transparan di atas dasar+dermaga) + Mancing/Kebun spawn di
  `~/workspace/roblox/v5-terrain/` — darat/air terpisah jelas,
  HUD/panel terbaca agent. Screenshot Desa timeout dua kali di
  headless SwiftShader (bundle 9.630 instance; preseden V4),
  dicatat apa adanya — Desa tidak membawa terrainProxy.
- FPS GPU laptop ≥60 masih belum terverifikasi (headless
  SwiftShader bukan GPU); gate issue dicatat jujur belum tutup.

## Batasan jujur

- Terrain bukan collider (tetap, ADR-0006/0014): avatar berjalan
  di atas part tanah bundle, bukan heightfield proxy.
- Air visual saja: tidak ada renang/buoyancy (cut list v1),
  permukaan rata per sel mengikuti tinggi sel, bukan volume voxel.
- Warna material terrain = tint preset proxy, bukan warna voxel
  asli per-material Roblox; UV tekstur per sel, bukan triplanar.
- Exporter belum mengisi terrainProxy dari Smooth Terrain;
  heights/materials datang dari sumber generasi/sidecar.
