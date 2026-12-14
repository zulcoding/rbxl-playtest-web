# ADR-0030: V11 sRGB warna — tint efektif, opacity authored, Lighting bundle

Status: diterima (issue #44, task 4 dari 5 prioritas Gemini Neon
ss-compare PC vs player 2026-12-14).

## Konteks

P2 ss-compare: atap warung Desa player marun gelap vs PC oranye
terang; sungai Desa hijau gelap/nyaris tak terlihat vs PC biru
terang; interior warung sangat gelap; NPC abu. Gemini: akar
dugaan Color3 tanpa SRGBColorSpace.

Audit kode: `getColor3` + `applyRuntimeColor` SUDAH memakai
`setRGB(..., SRGBColorSpace)`, renderer `outputColorSpace =
SRGBColorSpace`, tekstur prosedural sRGB + kompensasi mean
linear (V4). Yang salah bukan konversi, tapi tiga hal lain:

1. **Tint material dobel.** Diffuse = Color3 x tint preset
   penuh. Di Roblox Color adalah diffuse final dan tekstur
   material kebanyakan luminance. Atap Desa Slate + Color
   (0,804; 0,314; 0,235) dikali tint Slate 0x6b7280 (abu-biru
   gelap) = marun. Rumput Grass hijau dikali tint Grass hijau
   = jenuh gelap. Sungai Glass biru dikali tint Glass.
2. **Opacity dobel.** Opacity = (1-Transparency) x
   opacityFactor. Sungai Glass Transparency authored 0,3
   menjadi opacity 0,245 di atas dasar gelap = nyaris hilang.
3. **Lighting bundle diabaikan.** Exporter mengekspor
   Lighting.Ambient/Brightness (Desa Ambient 0,275,
   Brightness 2,4) dan 62 PointLight, renderer tidak memakai
   satupun: interior + sisi bayangan jauh lebih gelap dari PC.

## Keputusan

- **Tint efektif berbasis saturasi** (`effectiveTint`):
  Color putih/abu (saturasi ~0, default part) tetap tint
  material penuh — kayu putih tetap cokelat, tes V4 mean
  linear tidak berubah. Makin jenuh Color authored, tint
  makin dinormalisasi ke luminance 1 + didesaturasi ke putih
  (sisa 35% hue material); blend = min(1, saturasi x 1,6).
  Luminance hasil ≈ luminance Color authored (tes: atap
  oranye Slate dalam 15%, rumput Grass >= 85%). Berlaku sama
  untuk Color awal bundle dan update Color runtime Luau.
  Tanpa Color: tint penuh apa adanya.
- **Opacity authored final**: Transparency > 0 dipakai apa
  adanya; opacityFactor Glass/Ice/ForceField hanya untuk
  Transparency 0 (transparansi bawaan material Roblox).
- **Lighting.Ambient -> AmbientLight**: warna linear dari
  getColor3, intensitas 4 x clamp(Brightness/3, 0,5..1,5)
  (Ambient Roblox gamma-ish; 0,275 sRGB = 0,06 linear, tanpa
  skala tidak terasa). Ambient hitam/absen = perilaku lama
  persis, fog/horizon pixel test V2 tidak disentuh.
- **PointLight nyata cap 12 terkuat** (Brightness x Range),
  tanpa shadow, decay 1,5, intensitas Brightness x Range x 1,5
  (three fisik intensity/d^2). Exporter +Enabled
  (Point/Spot/SurfaceLight) + default save-back Enabled=true;
  Enabled=false dilewati.
- **Fix loop 1 Dot PR#49 (86/100)**: PointLight bukan lagi
  cahaya statis di posisi parent. Registry dinamis menyimpan
  spesifikasi + ancestry bundle/runtime: parent BasePart
  langsung, Attachment (posisi dunia = CFrame part x CFrame
  lokal Attachment, termasuk part berotasi; exporter kini
  mengekspor Attachment CFrame/Position/Visible + default
  save-back), atau Model PrimaryPart. Dirty Luau kini membawa
  Attachment/PointLight (create/update Brightness/Range/Color/
  Enabled/reparent/destroy), lampu mengikuti move parent/
  Attachment dan hilang saat parent/Attachment/lampu
  di-destroy; spesifikasi di luar cap 12 tetap dilacak dan naik
  saat lampu lebih kuat mati. Opacity satu formula
  `materialOpacity` untuk bundle + dirty: Transparency>0 final,
  Glass/Ice/ForceField Transparency=0 memakai opacityFactor,
  LocalTransparencyModifier mengalikan hasil — dirty LTM tidak
  lagi membuat Glass melonjak opaque, dan Transparency/LTM
  authored di-seed ke handle supaya merge per-property tidak
  memakai nilai basi konteks lain.
- **Fix loop 2 Dot PR#49 (88/100)**: merge registry sekarang
  benar-benar per-`changed`. "Baru" untuk Attachment/
  PointLight berarti belum ada state registry, bukan belum
  ada mesh — keduanya tidak pernah punya mesh, jadi `isNew`
  berbasis mesh selalu true dan snapshot basi konteks asal
  (Enabled/Color/Parent/CFrame/Name) menimpa registry walau
  key-nya tidak berubah; entry pertama tetap di-seed snapshot
  penuh. Ancestry diproses untuk semua kelas: dirty Luau kini
  membawa Parent/Destroyed Folder/Model/dll (sebelumnya
  terfilter, jadi Folder yang pindah ke ServerStorage tidak
  pernah sampai host dan lampu subtree-nya tetap menyala dari
  ancestry basi), host hanya menulis parent bila Parent
  benar-benar berubah, dan Model.PrimaryPart runtime ikut
  dirty (`props.PrimaryPartId`; berubah + absen = nil)
  sebagai jangkar lampu Model.
- **Fix loop 3 Dot PR#49 (89/100)**: Parent + PrimaryPart nil
  Model dalam satu batch kini benar-benar menghapus jangkar
  lama. Sebelumnya `registryUpdated || modelPrimaryParts
  .delete(...)` short-circuit saat ancestry berubah, jadi
  delete tidak pernah jalan dan lampu menyala lagi di
  PrimaryPart lama saat Model kembali ke Workspace. Delete
  kini dieksekusi tanpa syarat sebelum digabung ke flag.
- **Tidak diubah**: ACES tone mapping + exposure (fog
  pre-tonemap V2 bergantung padanya), FogColor/FogStart/FogEnd
  bundle (menerapkannya mentah memutus seam sky/fog V2 —
  butuh sky ikut FogColor, task sendiri), OutdoorAmbient
  (hemi sudah dituning screenshot; menurunkannya untuk Desa
  0,275 justru menggelapkan), SpotLight/SurfaceLight (arah
  Face belum dimodelkan), warna NPC authored abu (itu warna
  part-nya; wajah rig V6 sudah ada bila model R6 terdeteksi).

## Konsekuensi

- Warna jenuh authored terbaca seperti PC; material tetap
  terbedakan pola + sisa hue tint + roughness.
- Interior/bayangan terangkat Ambient + PointLight; biaya
  shader naik terbatas cap 12 (V12 batching tetap task
  terpisah, draw call tidak berubah).
- Batas jujur: bukan paritas lighting Roblox (Future/
  ShadowMap, EnvironmentDiffuseScale, ClockTime matahari
  belum); screenshot SwiftShader bukan klaim FPS GPU.
