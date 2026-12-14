# ADR-0029: V10 kamera occlusion, zoom overview, free-cam QA

Status: diterima (issue #43, task 3 dari 5 prioritas Gemini Neon
ss-compare PC vs player 2026-12-14).

## Konteks

Screenshot pasangan ss-compare: (1) Mancing warung kamera masuk
ke dalam atap (layar cokelat penuh); (2) Desa taman-plaza
`cameraDistance` runtuh ke 0.05, Kebun spawn tertahan 6.9 stud;
(3) zoom maks 30 stud membuat overview/aerial TMII & Desa tidak
setara PC. Gemini: occlusion/clamp + free-cam deterministik QA,
maxZoom 120-160, sembunyikan header saat capture. Acceptance:
tidak masuk atap, tidak runtuh 0.05, overview reproducible.

Akar: pullback hanya mengecek collider `CanCollide` (atap
solid `CanCollide=false` tembus), raycast target di dalam AABB
mengembalikan hit 0 sehingga distance difloor 0.05, dan
`CAMERA_MAX_ZOOM=30`.

## Keputusan

- **Occluder kamera** (`isCameraOccluder`): `CanQuery=false`
  tidak pernah menghalangi (paritas raycast Roblox); sisanya
  menghalangi bila `CanCollide` ATAU solid visual
  (`Transparency < 0.9`). Atap solid menarik kamera, dekorasi
  transparan tidak, dan dekorasi non-CanCollide setipis
  <0.25 stud (umbul-umbul warung) juga tidak — atap 1.2 stud
  tetap menghalangi. `Collider` kini membawa `canQuery` +
  `transparency` dari bundle (exporter sudah mengekspor
  keduanya di allowlist BasePart).
- **Radius kamera 0.35**: AABB occluder diperluas sebesar itu
  sebelum raycast, supaya near-plane/sudut frustum tidak
  mengiris tepi atap walau sinar tengah lolos.
- **Target di dalam AABB diabaikan** untuk occluder itu
  (arch/sign over-bounded di atas kepala): kamera sudah di
  dalam volume tersebut, menarik distance ke nol tidak
  menolong; occluder berikutnya yang menentukan. Ini yang
  menutup runtuh 0.05 di plaza.
- **Floor anti-runtuh**: floor 1 stud, tapi tidak pernah
  menembus muka occluder — dinding 1 stud di belakang target
  memberi distance ~0.55, dinding 0.6 stud memberi 0.35.
  Avatar memudar di distance <3.5 (opacity linear, hilang di
  <=1) seperti LocalTransparencyModifier Roblox, jadi
  pullback dekat tidak jadi layar kepala blok.
- **Zoom maks 128** = default Roblox
  `CameraMaxZoomDistance`; overview gameplay bisa ditarik
  sejauh PC. Zoom min tetap 4 (bukan first-person 0.5;
  di luar scope).
- **Free-cam QA deterministik** `?freecam=1&cam=x,y,z&
  look=x,y,z&fov=70`: kamera dipaku persis (pos/lookAt/FOV,
  default FOV 70 = Roblox, clamp 10..120), mengalahkan
  third-person/pullback/smoothing; drag orbit + wheel tidak
  menggesernya. Parameter rusak fail-loud
  (`dataset.freecamError` + panel), bukan kamera salah tempat
  diam-diam. `dataset.freecam` mencatat spec aktif;
  `cameraDistance` panel = jarak free-cam ke avatar.
- **Capture mode** `?capture=1`: header + panel disembunyikan,
  view penuh untuk screenshot pasangan PC.

## Fix loop 1 (Dot PR#48, 84/100)

- **Target di dalam AABB diperluas dibedakan masuk/keluar**:
  interval sinar box asli menentukan. Dinding di depan dalam
  radius kamera (target z=0, dinding z[0.2,0.8]) dulu hit
  expanded 0 lalu floor 0.35 menaruh pusat kamera 0.15 di
  dalam dinding; sekarang distance dibatasi muka masuk box
  asli (pusat tidak pernah masuk occluder, floor pun tidak).
  Dinding yang sama di belakang target (kamera bergerak
  menjauh, jalur kosong) diabaikan, bukan ditarik ke 0.35.
  Target di dalam box asli tetap diabaikan (plaza).
- **Free-cam komponen kosong ditolak**: `cam=1,,3` /
  `look=0, ,0` dulu diterima sebagai 0 (`Number('') === 0`)
  sehingga screenshot QA bisa dari tempat salah diam-diam;
  sekarang fail-loud seperti parameter rusak lain.

## Batasan jujur

- Occlusion tetap AABB (bukan mesh): part rotasi over-bounded
  bisa menarik kamera lebih awal di celah sudut; target di
  dalam AABB rotasi diabaikan total untuk part itu.
- Dinding tak terlihat (`Transparency=1`, `CanCollide=true`)
  tetap menghalangi kamera — paritas Roblox, tapi bisa terasa
  aneh di quest invisible-wall; `CanQuery=false` adalah jalan
  keluar authored.
- Free-cam tidak membekukan simulasi/avatar; determinisme
  kamera saja. Fog 220-950 + distance culling part kecil
  tetap berlaku di overview (degradasi kualitas yang
  diizinkan, bentuk tidak berubah).
- FPS GPU laptop >=60 belum terverifikasi; screenshot bukti
  headless SwiftShader.
