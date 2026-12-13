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
