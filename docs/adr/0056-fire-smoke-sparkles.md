# ADR-0056: Fire, Smoke, dan Sparkles preset lokal

Status: Diimplementasikan dan diuji lokal (slice19). Paritas
Studio PC belum diverifikasi.

## Konteks

`Fire`, `Smoke`, dan `Sparkles` adalah kelas partikel preset
Roblox klasik: sebelumnya cut-list — exporter memberi warning
`unsupported-class`, renderer menghitungnya `nonRendered`, dan
`Instance.new("Fire")` dari Luau tidak dikenal. Place lama
banyak memakai tiga kelas ini (api unggun, asap cerobong,
kilau pickup), jadi efeknya hilang diam-diam selain warning.

Semantik Roblox (dokumentasi engine + default terverifikasi
Lune `Instance.new`): ketiganya memancarkan partikel saat
berparent `BasePart`/`Attachment` di Workspace dan `Enabled`;
`Enabled=false` menghentikan emisi (partikel hidup menua
sampai kedaluwarsa); Parent nil/Destroy menghilangkan
partikel seketika. `Fire`: `Color` (lapis luar),
`SecondaryColor` (lapis dalam lebih kecil), `Heat` 9
(kecepatan naik; negatif = turun), `Size` 5, `TimeScale` 1.
`Smoke`: `Color` putih, `Opacity` 0,5, `RiseVelocity` 1,
`Size` 1, `TimeScale` 1. `Sparkles`: `SparkleColor` ungu
(0,565; 0,098; 1), `TimeScale` 1, plus `Color` deprecated
sebagai alias. Ketiganya tidak memancarkan cahaya sendiri
dan tidak punya `LightEmission`/`LightInfluence` authored.

## Keputusan

1. **Mesin yang sama, bukan jalur baru**: tiga kelas masuk
   registry `Effects` ADR-0049 sebagai kelas partikel
   (`isParticleEffectClass`). Jangkar part/attachment/Model
   PrimaryPart, ancestry Workspace, dirty per properti,
   prune Destroy subtree, RNG deterministik seed id, fixed
   step 1/60, capture deterministik maju sekali 1,5 detik,
   dan cap tier (`EFFECT_CAPS`) dipakai bersama
   ParticleEmitter. Cap hanya mengurangi jumlah partikel
   hidup; ukuran/warna/alpha (siluet) tidak berubah per tier.
2. **Preset prosedural lokal**: properti authored diterjemahkan
   `applyPreset()` ke parameter partikel; sprite prosedural
   bersama, tanpa fetch aset cloud. Fire: rate 18+6·Size
   (cap 120), lifetime 0,55–0,95 dtk × √(Size/5), kecepatan
   0,55–0,95·Heat ke atas lokal part + akselerasi 0,45·Heat,
   ukuran 0,55·Size menyusut ke 0,08·Size,
   lahir di permukaan atas part jangkar (Sparkles di
   sekeliling part), alpha memudar,
   blending aditif (LightEmission preset 1, LightInfluence
   0); 45% partikel lapis dalam `SecondaryColor` skala 0,55
   dan lifetime ×0,72 (varian per partikel, RNG hanya ditarik
   untuk Fire agar urutan deterministik ParticleEmitter lama
   tidak berubah). Smoke: rate 14, lifetime 2,4–4,2 dtk,
   kecepatan 0,75–1,15·RiseVelocity, kepulan membesar
   1,1·Size → 3,4·Size, alpha puncak = `Opacity` (fade
   masuk/keluar), blending normal, LightInfluence preset
   0,85. Sparkles: rate 30, lifetime 0,7–1,4 dtk, melayang
   di volume part jangkar, ukuran/alpha berkelip naik-turun,
   aditif. Nilai renderer di-clamp (Heat/RiseVelocity ±50,
   Size efektif 0,05–100, Opacity 0–1); nilai authored Luau
   tidak di-clamp seperti Roblox/Lune.
3. **Lifecycle**: `Enabled=false` berhenti spawn, partikel
   hidup menua sampai habis; reparent keluar Workspace/
   storage atau Parent nil membersihkan partikel seketika;
   kembali ke jangkar valid spawn dari nol; Destroy efek
   atau ancestor membuang state+mesh (dispose sekali).
   `TimeScale` menskala spawn dan penuaan (0 = beku).
   Accounting sama ADR-0049: rendered = di Workspace dengan
   jangkar ter-resolve (termasuk `Enabled=false` authored);
   nonRendered + warning `effect-no-anchor` = di Workspace
   tanpa jangkar; di luar Workspace nonRendered tanpa warning.
4. **Datamodel/exporter/studio/save-back**: skema Luau tiga
   kelas dengan default Lune, `Instance.new`/`Clone` bisa,
   dirty membawa field preset datar (`secondaryColorSeq`,
   `heat`, `effectSize`, `opacity`, `riseVelocity`; `colorSeq`
   = Color atau SparkleColor), angka non-finite ditolak.
   `Sparkles.Color` alias deprecated: satu nilai backing —
   menulis satu menyinkronkan pasangan (commit atomik alias
   BodyColors), penulis terakhir dalam satu flush menang
   untuk render (urutan `changed` dirapikan); bundle lama
   yang hanya membawa `Color` terbaca lewat `SparkleColor`.
   Exporter allowlist properti authored saja (Sparkles hanya
   `SparkleColor`; bundle lama ber-`Color` tetap diterima
   renderer sebagai fallback) dan tiga kelas keluar cut-list.
   Studio bisa membuat ketiganya; save-back default kelas
   untuk round-trip Rojo+Lune.
5. **Stats**: `EffectsStats` menambah `fires`/`smokes`/
   `sparkles` terpisah dari `emitters`; `particlesAlive`
   gabungan semua kelas partikel.

## Bukti

- `test/fire-smoke-sparkles.test.ts` (10 tes): accounting
  fixture + determinisme posisi/warna antar build, capture
  1,5 detik sekali, Enabled=false authored, tanpa jangkar,
  cap tier (jumlah turun, envelope ukuran sama), properti
  dirty Color/SecondaryColor/Size/Heat negatif, Smoke
  Opacity/RiseVelocity negatif, SparkleColor, TimeScale 0,
  Enabled mati→kedaluwarsa, reparent storage→kembali,
  Destroy efek+ancestor (dispose sekali), Studio create,
  dan end-to-end Luau `Instance.new`/`Clone`/alias
  Sparkles/mutasi/reparent nil/Destroy → WorldBridge →
  renderer.
- Exporter Lune kasus G diperluas: properti non-default
  Fire/Smoke/Sparkles ikut ekspor, tanpa warning cut-list.
- Save-back Rojo+Lune: fixture preset round-trip `.rbxl`
  bersih.
- `npm run proof:fire-smoke-sparkles`: 6/6 assertion piksel
  PASS (Fire oranye 3086→0, Smoke abu 491→0, Sparkles cyan
  123→0 saat Enabled=false; overview ketiganya terbaca;
  capture alive=80 simTime 1,5), screenshot overview
  diinspeksi visual. Benchmark SwiftShader median 2,0 FPS,
  bukan GPU asli; proof working-tree symlink node_modules =
  `build-working-tree-unverified`.
- Full suite: 50 file, 1035 tes PASS. Build produksi PASS.

## Batasan

- Preset adalah aproksimasi terdokumentasi, bukan paritas
  piksel Roblox: rate/lifetime/kurva ukuran-alpha adalah
  pilihan runner; tekstur partikel bawaan Roblox diganti
  sprite prosedural lembut.
- `SparkleColor` adalah sumber kanonis exporter/save-back;
  alias `Color` hanya diterima dari Luau/bundle lama.
- Efek pada attachment karakter player (rig avatar) belum
  didukung, sama seperti ADR-0049: jangkar harus part
  authored/runtime di Workspace.
- Paritas Studio PC dan FPS GPU asli belum diverifikasi.
