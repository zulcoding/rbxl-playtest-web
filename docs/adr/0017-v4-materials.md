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
- **Warna tetap**: luminance pola dinormalisasi dua tahap supaya
  rata-rata map ≈ 1,0 — pola hanya variasi lokal di atas
  Color3/BrickColor × tint, rata-rata warna instance tidak
  bergeser (teruji mean 0,97–1,0, rentang kontras > 40/255).
- **Cache tekstur**: per (pattern, strength); semua part material
  sama berbagi objek tekstur yang sama. Grup InstancedMesh di
  scene.ts mengunci grup per `map.uuid`/`emissiveMap.uuid` dan
  membawa map/bumpMap/bumpScale/emissiveMap ke material grup —
  part instanced tidak kehilangan pola, dan Wood/Brick dengan
  roughness sama tidak berbagi tekstur. Promosi dirty memakai
  material handle, jadi pola ikut pindah.
- **CrackedLava menyala di retakan**: `emissiveMap` garis retak
  terang di atas hitam, warna emissive dipaksa oranye lava
  (tint dasar gelap akan menelan glow).
- Roughness/metalness preset tidak diubah dari T04; Reflectance
  tetap menaikkan metalness. Tidak ada fetch aset cloud, tidak
  ada tekstur dari rbxassetid.

## Bukti

233 tests (42 preset lengkap pattern/strength konsisten, Plastic/
Neon polos, Wood/Brick bertekstur beda, cache identitas objek sama,
rata-rata luminance map ~1,0 + kontras terbaca, generate ulang
bit-identik setelah cache dibersihkan, CrackedLava emissiveMap,
grup instanced membawa tekstur dan pola beda = grup beda).
Screenshot matriks 42 material berlabel + Mancing/Kebun spawn
di `~/workspace/roblox/v4-materials/`, diinspeksi sendiri: serat
kayu, papan, bata, cobble, urat marmer, retak es, retak lava
oranye menyala, ubin, sirap terbaca; HUD/panel tetap jelas.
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
