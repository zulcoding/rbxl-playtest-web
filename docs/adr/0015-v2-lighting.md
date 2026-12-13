# ADR-0015: V2 lighting, shadow frustum, fog, sky readability

Status: diterima (issue #14). three@0.187.0 pin; llms.txt dirujuk
sebelum kode (WebGLRenderer default, ES module). Tujuan Rizky:
visual cukup jelas dipahami agent dari screenshot RoPlay tanpa tes
PC; performa boleh degradasi kualitas, bentuk objek tetap sama.

## Masalah sebelum V2

Lighting dasar sudah ada sejak T11 (Hemisphere + Directional,
ACES, sky gradient, fog), tapi:

- Shadow frustum statis di pusat robust bundle, ±70..160 stud,
  map 1024: texel sampai 0,31 stud (buram) dan avatar yang jalan
  keluar frustum kehilangan shadow sama sekali.
- Fog mulai `max(250, radius*1.5)` — di bundle besar fog praktis
  tidak pernah terlihat (tanpa petunjuk kedalaman).
- Shader sky tidak melewati tone mapping/colorspace renderer.

## Keputusan (`src/render/lighting.ts`)

- **Shadow frustum ketat ±70 stud mengikuti avatar** (target orbit
  saat tidak playable), di-update tiap render di ProxyRenderer.
  Texel 140/1024 ≈ 0,14 stud di mana pun avatar berada. Fokus
  di-snap ke grid texel (XZ) supaya shadow tidak shimmer saat
  jalan; gerak sub-texel tidak menggeser frustum (tes).
- Map tetap 1024 + PCFSoft (degradasi kualitas yang diizinkan;
  siluet tidak berubah), `normalBias 0,6` melawan acne di atap
  wedge miring tanpa peter-panning terlihat.
- **Fog linear 220→950**, warna = horizon sky persis: area main
  (kamera 14–40 stud dari avatar) tidak pernah ter-fog, objek jauh
  memudar ke langit tanpa seam — petunjuk kedalaman buat agent.
- **Sky gradient** shader kini `#include <tonemapping_fragment>` +
  `<colorspace_fragment>` (pipeline output sama dengan geometri);
  warna stop dipilih lebih gelap (`0x1450a0`/`0x6fb3e8`) karena
  ACES+sRGB mencerahkan hasil akhir — diverifikasi screenshot,
  iterasi pertama terlalu pucat.
- Hemisphere/sun intensity + ACES exposure 1,05 tidak diubah.
  Bentuk/geometri/material part tidak disentuh sama sekali.

## Gate

- Tes: frustum ±70 + follow + snap sub-texel diam; fog=horizon,
  near ≥200; sky shader memuat chunk tone mapping/colorspace;
  scene membawa lighting. 225 tests.
- Screenshot before/after sudut tetap (spawn, kamera default)
  Desa/Mancing/Kebun headless SwiftShader di
  `~/workspace/roblox/v2-lighting/` — langit biru terbaca, shadow
  avatar/pohon tajam, HUD/panel tetap jelas, minim occlusion.
  Draw call Desa spawn 726 → 582 (frustum ketat = lebih sedikit
  caster di shadow pass), Kebun 64 → 58, Mancing 105 tetap.
- FPS GPU laptop ≥60 belum terverifikasi (headless SwiftShader
  2–5 FPS bukan GPU; utang baseline V1 yang sama).

## Fix loop 1 Dot PR#29 (87)

- **Snap shadow di ruang cahaya, bukan XZ dunia.** Matahari
  diagonal, jadi grid XZ terotasi terhadap texel shadow map dan
  shadow tetap swim. `snapShadowFocus` kini memproyeksikan fokus
  ke sumbu kanan/atas kamera cahaya (basis lookAt three:
  right = normalize(cross(+Y, sunDir)), up = cross(sunDir, right)),
  membulatkan kedua koordinat ke texel utuh, koordinat kedalaman
  persis, lalu kembali ke dunia. Tes: avatar tangga X lalu Z
  (langkah 0,01 stud) — u/texel dan v/texel selalu integer
  (UV×1024 integer), lompatan snap selalu texel utuh.
- **Fog vs horizon sama di tahap output akhir.** Di three,
  `fog_fragment` jalan SESUDAH `tonemapping_fragment`/
  `colorspace_fragment` dan uniform fog dikonversi ke sRGB —
  fog tampil tanpa ACES, horizon sky tampil dengan ACES, jadi
  hex sama tetap seam di fogFar (raw horizon 111,179,232 vs
  horizon akhir 146,194,219). `createFog` kini pra-menerapkan
  ACES (mirror persis shader r187, exposure dari konstanta
  `LIGHTING.toneExposure` yang juga dipakai ProxyRenderer) ke
  warna horizon. Uji piksel headless: objek merah di 1200 stud
  (luar fogFar 950) piksel tengah [146,194,219] persis sama
  dengan piksel horizon sky kiri/kanan [146,194,219]
  (`~/workspace/roblox/v2-lighting/fog-horizon-pixel.png`).
  225 tests.
