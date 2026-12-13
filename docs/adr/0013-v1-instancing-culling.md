# ADR-0013: V1 instancing lanjutan, frustum + distance culling

Status: diterima (issue #12). Audit sisa T11: instancing
`InstancedMesh` per (kind, material, opacity, castShadow) sudah
jalan, tetapi semua grup `frustumCulled=false`, tidak ada distance
culling, dan draw call hanya aproksimasi hitungan scene graph.

## Keputusan

- **Chunk sel XZ 384 stud** masuk group key instancing; chunk
  `frustumCulled=true` dengan boundingSphere terhitung. Dirty move
  memperluas sphere chunk secara monoton (tidak pernah menyusut),
  jadi part yang pindah keluar sel asal tidak pernah hilang karena
  sphere basi. Tradeoff terukur Desa gate26: grup 466 (tanpa chunk)
  -> 495 (sel 384); sel 192 ditolak (666 grup, draw call naik).
- **Distance culling** part kecil (dimensi maks < 2 stud): slot
  disembunyikan (skala nol) bila > 150 stud dari kamera, tampil lagi
  < 140 (histeresis). Dicek hanya bila kamera bergerak > 5 stud,
  iterasi kandidat kecil saja. Dirty move saat ter-cull tetap
  tersembunyi dan tampil di posisi baru. Ini degradasi kualitas
  jarak jauh yang diizinkan Rizky — bentuk/siluet objek tidak
  berubah.
- **Fix loop 1 (Dot PR#27, 84)**: destroy/promosi memutus referensi
  slot lama di handle (`severInstancedRef`) supaya slot ter-cull
  tidak hidup lagi saat kamera mendekat; kandidat dievaluasi ulang
  pada dirty CFrame/Size terhadap kamera cek terakhir walau kamera
  diam, dan part yang membesar >= 2 stud keluar dari kandidat;
  perluasan boundingSphere chunk memakai setengah diagonal ukuran
  efektif part (wedge exact-Size shapeScale-nya 1, dulu sphere
  hanya meluas +1 dan wedge besar bisa ter-cull di tepi frustum).
- **LOD segmen** geometri instanced: Ball 20x14 -> 12x9, Cylinder
  20 -> 12 segmen. Desa punya 2.045 Ball; segitiga frame headless
  2.009.152 -> 836.576, Mancing 372.384 -> 146.664, Kebun
  79.796 -> 33.756.
- **Draw call nyata** dari `renderer.info.render.calls` +
  triangles + jumlah ter-cull diekspos di panel/`dataset`
  (termasuk shadow pass; bukan aproksimasi lagi).

## Benchmark headless (Chromium SwiftShader, BUKAN GPU laptop)

Spawn, 1280x720, ~6 detik sesudah ready:

| Game | Instance | Part instanced | Grup | Draw call nyata | Segitiga | Culled | Frame |
|---|---|---|---|---|---|---|---|
| Desa gate26 | 9.630 | 8.870 | 495 | ~734-754 | 836.576 | 673 | 2-4 |
| Mancing | 704 | 634 | 50 | 109 | 146.664 | 0 | 9-11 |
| Kebun | 458 | 395 | 36 | 65 | 33.756 | 0 | 24-27 |

FPS EMA panel mentok di lantai 2,0 pada SwiftShader; angka frame
di atas adalah bukti jujurnya. Baseline FPS GPU laptop >= 60
(gate issue #12) BELUM terverifikasi — butuh cek di laptop Rizky.
Screenshot sudut tetap spawn: `v1-desa.png`, `v1-mancing.png`,
`v1-kebun.png` (diinspeksi; HUD/title/panel terbaca agent).

## Batasan

- Chunk tidak dipecah ulang saat part pindah sel permanen; sphere
  membesar monoton, frustum culling chunk itu melemah seiring
  waktu (benar, hanya kurang hemat).
- Distance culling hanya part instanced kecil; part promosi/
  runtime Mesh individu tidak di-cull jarak.
- Shadow pass tetap menggambar caster chunk yang terlihat;
  penghematan shadow per-part kecil belum dikerjakan.
