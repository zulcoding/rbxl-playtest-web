# ADR-0017: V4 preset 42 material + tekstur prosedural lokal

Status: diterima (issue #16). three@0.187.0 pin; llms.txt dirujuk
sebelum kode. Aturan Rizky: bentuk/warna objek tetap sama,
degradasi kualitas saja; visual agent-readable dari screenshot
tanpa PC; tanpa aset cloud.

## Keputusan

- **42 preset Enum.Material** (`MATERIAL_PROXIES`): tint +
  roughness/metalness/emissive/opacityFactor yang sudah ada sejak
  T04, kini ditambah `pattern` + `patternStrength` per material.
  Permukaan polos (Plastic, SmoothPlastic, Glass, ForceField,
  Neon) tetap tanpa pola.
- **Tekstur prosedural lokal** (`src/render/materialTextures.ts`):
  pola grayscale 128×128 digenerate deterministik (seed tetap,
  value-noise periodik + voronoi tileable) sebagai `DataTexture`,
  dipakai `map` (sRGB) + `bumpMap` (linear) di
  MeshStandardMaterial. DataTexture, bukan canvas, supaya jalur
  sama jalan di browser dan unit test Node dan bit-identik
  antar-run. Keluarga pola: grain (Wood), planks (WoodPlanks),
  brick (Brick), cells (Cobblestone/Pebble), veins (Marble),
  cracks (CrackedLava/Ice/Glacier), tiles (CeramicTiles),
  shingles (ClayRoofTiles/RoofShingles), weave (Fabric/Carpet),
  grass (Grass/LeafyGrass), diamond (DiamondPlate), brushed
  (Metal/Foil), speckle/noise (batu, pasir, tanah, dll).
- **Warna tetap**: luminance pola deviasi di sekitar 1,0, dan
  warna dasar (Color3/BrickColor × tint) **dibagi mean linear
  map** (`mapMeanLinear`, dihitung dari byte final sesudah decode
  sRGB) — renderer mengalikan diffuse dengan map ter-decode
  linear yang rata-ratanya < 1, jadi tanpa kompensasi diffuse
  turun 7–8% di preset terburuk (Dot PR#31 P2: ClayRoofTiles
  0,922, Brick 0,929 pada tekstur lama; 13/37 preset < 0,97).
  Rescale mean byte dua tahap dicabut: ia menelan pola
  berdeviasi kecil (DiamondPlate kontras map 0, putih polos).
  Kompensasi berlaku juga di update Color runtime
  (`applyRuntimeColor`, jalur instanced + promosi), kontras pola
  tidak disentuh. Teruji semua 42 preset: diffuse × mean linear
  = tint dasar persis.
- **Cache tekstur**: per (pattern, strength); semua part material
  sama berbagi objek tekstur yang sama. Grup InstancedMesh di
  scene.ts mengunci grup per `map.uuid`/`emissiveMap.uuid` dan
  membawa map/bumpMap/bumpScale/emissiveMap ke material grup —
  part instanced tidak kehilangan pola, dan Wood/Brick dengan
  roughness sama tidak berbagi tekstur. Promosi dirty memakai
  material handle, jadi pola ikut pindah.
- **CrackedLava menyala di retakan**: `emissiveMap` garis retak
  terang di atas hitam, warna emissive dipaksa oranye lava
  (tint dasar gelap akan menelan glow). Kebijakan emissive
  menempel di material (`colorPolicy`): CrackedLava `fixed`
  (update Color runtime tidak menimpa oranye+emissiveMap),
  Neon/ForceField `follow-color` (emissive mengikuti Color ×
  tint, termasuk hitam → putih menyala lagi; promosi instanced
  dipicu kebijakan, bukan emissive aktif saat ini) — Dot PR#31
  P2.
- Roughness/metalness preset tidak diubah dari T04; Reflectance
  tetap menaikkan metalness. Tidak ada fetch aset cloud, tidak
  ada tekstur dari rbxassetid.

## Bukti

236 tests (42 preset lengkap pattern/strength konsisten, Plastic/
Neon polos, Wood/Brick bertekstur beda, cache identitas objek sama,
kontras terbaca, generate ulang bit-identik setelah cache
dibersihkan, CrackedLava emissiveMap, grup instanced membawa
tekstur dan pola beda = grup beda; fix loop 1 Dot PR#31: mean
linear terkompensasi semua 42 preset + update Color instanced,
glow CrackedLava oranye bertahan promosi dan Neon hitam → putih
menyala). Screenshot matriks 42 material berlabel + Mancing/Kebun
spawn di `~/workspace/roblox/v4-materials/` (`v4-matrix-fix.png`
sesudah fix, lava/neon dimulai hitam lalu Color putih runtime),
diinspeksi sendiri: serat kayu, papan, bata, cobble, urat marmer,
retak es, retak lava oranye menyala, Neon putih, ubin, sirap
terbaca; HUD/panel tetap jelas.
Desa gate26 terverifikasi jalan (rendered 8871, spawn grounded,
drawCalls 596, tris 829.664, culled 673, fps 2 SwiftShader) tapi
capture screenshot-nya timeout berulang di bawah load VM tinggi
(load 10–18 dari agent lain) — bukan bukti visual Desa. Build
hijau.

## Batasan

UV geometri proxy 0..1 per muka, jadi skala pola mengikuti ukuran
part (part besar = pola besar; bukan triplanar/world-space UV ala
Roblox). Bump bukan normal map PBR. MaterialVariant, tekstur
asli Roblox, dan SurfaceAppearance tetap cut-list. FPS GPU laptop
≥60 masih belum terverifikasi (headless SwiftShader saja).
