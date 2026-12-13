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
