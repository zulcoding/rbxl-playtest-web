# ADR-0006: Karakter + AABB — controller fixed-step, batas jujur, trigger Rapier

Status: accepted (gate Gemini Neon atas delegasi Rizky, 2026-12-13)
Date: 2026-12-13

## Context

T05+T06 (PR #6): avatar bisa spawn dan jalan di map tanpa tembus.
ADR-0001 sudah memilih AABB custom untuk v1 (Rapier ditolak-untuk-v1).
Gate Gemini Neon: konstanta Roblox persis, fixed timestep, kamera
anti-tembus, dan tes risiko wajib (tunneling, corner slide, rotated
over-bounding, grounded transition, Touched debounce) — bukan hanya
happy path.

## Decision

1. **Core murni TypeScript tanpa THREE** (`src/character/`):
   `aabb.ts` (collider dari bundle), `controller.ts` (simulasi),
   `camera.ts` (orbit + pullback), `avatar.ts` (mesh blok prosedural
   2×5×2, satu-satunya yang menyentuh THREE). Simulasi deterministik:
   script input yang sama = trajektori identik (dites).
2. **Konstanta Roblox**: Gravity 196.2, WalkSpeed 16, JumpHeight 7.2
   → v0 = √(2gh) ≈ 53.15 studs/s. Integrasi Y velocity-Verlet
   (`dy = vy·dt − g·dt²/2`) supaya apex diskrit 60 Hz tetap ≈7.2;
   semi-implicit Euler overshoot ~0.44 stud.
3. **Fixed timestep 60 Hz + accumulator**, frame dt di-clamp maks
   0.1 s (hitch 250–500 ms = slow-motion sesaat, bukan tunneling).
   Terminal fall speed 150 studs/s (travel per step 2.5 stud < tinggi
   avatar + lantai tipis realistis). Resolusi axis-separated
   **Y lalu X lalu Z**; kontak lantai di-snap persis ke top + half
   height sehingga berdiri tanpa jitter.
4. **Collider statis = world AABB** tiap BasePart-ish di bundle
   (`half = |R| · Size/2` dari CFrame), menghormati `CanCollide`
   (absent = true, exporter menulis non-default saja). Terrain proxy
   visual **bukan** collider di v1 — jalan keluar dari part = jatuh =
   respawn.
5. **Spawn**: SpawnLocation `Enabled` (default true) + `Neutral`
   pertama menurut urutan id (deterministik), pusat avatar di top
   surface + half height (kaki persis menyentuh, tidak di dalam
   lantai). Tanpa spawn eligible: fallback deterministik di atas
   pusat bounds collider. Jatuh di bawah `bounds.min.y − 50` →
   respawn (velocity reset, TouchEnded untuk zona aktif).
6. **Kamera third-person**: drag orbit (pitch clamp −0.35..1.35 rad),
   scroll zoom 4..30, pullback ray-vs-AABB terhadap collider
   CanCollide: jarak diizinkan = hit − epsilon 0.25, lantai
   minDistance 1.0 kecuali dinding lebih dekat (anti-penetrasi
   menang). Pull-in instan, release smoothing eksponensial — tidak
   flicker saat menyusuri tepi dinding.
7. **Touched/TouchEnded** untuk Tahap 3: overlap dengan hysteresis
   (enter eps 0.02, exit eps 0.12) atas semua part CanTouch,
   termasuk zona `CanCollide=false` (trigger sekali masuk/keluar)
   dan lantai solid saat berdiri. Event diantrekan untuk di-drain
   host; belum disambungkan ke Luau (T07/T08).
8. **Fold-in Dot T04 P3**: `fitMeshToSize` menerima CastShadow
   instance; jalur sukses mesh lokal tidak lagi memaksa
   `castShadow=true` (tes: CastShadow=false → semua child false).

## Batasan jujur (dites + dicatat, bukan disembunyikan)

- **Part berotasi over-bounded**: collider 45° adalah AABB dunia,
  jadi ada dinding tak terlihat di sudut AABB (tes: bar 10×2×2
  rotasi Y 45° memblokir di z=5.243 padahal geometri asli di x=3.5
  hanya mencapai z≈2.1). Flag `rotated` tersedia per collider.
- **Tangga/slope tidak auto-climb**: tidak ada step-up assist;
  anak tangga 1 stud dan wedge ramp memblokir seperti dinding,
  harus lompat (tes). Roblox asli menaiki tangga; ini gap fidelity
  yang disengaja untuk v1.
- **Tidak ada coyote time / air jump**: lompat hanya saat grounded;
  jalan keluar tepi lalu tekan lompat di udara = tidak terjadi
  apa-apa (tes). Tahan lompat = lompat lagi saat mendarat
  (Roblox-like). Addendum loop 1 (Dot 87): karena resolusi Y jalan
  sebelum X/Z, `grounded` divalidasi ulang sesudah gerak horizontal
  — grounded hanya bertahan bila support masih overlap di bawah
  avatar; tanpa itu flag basi memberi air-jump satu tick setelah
  keluar tepi. Tes menegaskan grounded jatuh di tick persis box
  melewati edge dan lompat tick berikutnya tetap gravitasi saja.
- **Gerak horizontal instan** (tanpa akselerasi/friksi Humanoid),
  avatar tidak berputar mengikuti kamera saat idle, tidak ada
  animasi/skin R6/R15 (cut list).
- **FPS headless bukan FPS mesin biasa**: terukur 3.2–5.4 FPS
  (16–27 frame / 5.0 s wall, dua run) di Chromium headless SwiftShader
  (software WebGL, shadow map 2048) di VM ini. Angka itu batas
  bawah renderer software, bukan klaim performa GPU asli; gate
  "FPS di mesin biasa" tetap perlu cek di laptop Rizky.

## Rapier revisit trigger

Evaluasi ulang Rapier (ADR baru) bila salah satu terbukti di
GreenVillage/T11: (a) tangga/slope quest-critical tidak bisa
dinaiki tanpa lompat dan mengganggu alur; (b) dinding tak terlihat
part berotasi memblokir jalur quest; (c) kebutuhan collider
dinamis/constraint muncul dari audit script. Sampai trigger itu,
AABB cukup dan jauh lebih sederhana (best practice, bukan
test practice).

## Consequences

- Demo page sekarang playable (WASD/Space/drag/scroll) di fixture
  renderer; `window.__playtest.state()` mengekspos posisi/FPS/
  touching untuk verifikasi headless.
- 84/84 tes (60 lama + 1 CastShadow P3 + 23 karakter), termasuk
  full flow spawn→jalan→pad→dinding→kamera→respawn di dunia
  sintetis dan fixture asli, plus semua tes risiko gate.
- Screenshot gate: avatar blok di baseplate dekat signpost,
  panel posisi/FPS/touching terbaca
  (`t05-character-chromium.png`, diinspeksi visual).
