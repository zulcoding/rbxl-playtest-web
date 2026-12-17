# ADR-0057: Mover lokal (BodyMover + Align/Linear/AngularVelocity)

Status: Diimplementasikan dan diuji lokal (slice20). Paritas
Studio PC dan solver Roblox asli belum diverifikasi.

## Konteks

Delapan kelas mover sebelumnya Tier 3/cut-list: exporter
memberi warning `unsupported-class`/`unknown-class`, renderer
menghitungnya `nonRendered` tanpa simulasi, dan
`Instance.new("BodyVelocity")` dari Luau tidak dikenal.
Padahal mover adalah pola gerak paling umum di place lama
dan baru: platform melayang (`BodyPosition`/`AlignPosition`),
dorongan konstan (`BodyForce`), kecepatan target
(`BodyVelocity`/`LinearVelocity`), orientasi tegak
(`BodyGyro`/`AlignOrientation`), dan putaran
(`AngularVelocity`). Solver rigid-body deterministik sudah
ada sejak ADR-0053 (constraint), jadi mover masuk solver
yang sama, bukan jalur fisika kedua.

Semantik Roblox (default terverifikasi Lune 0.11.2
`Instance.new`): legacy `BodyVelocity` (Velocity 0,2,0;
MaxForce 4000³; P 1250), `BodyForce` (Force 0,1,0),
`BodyGyro` (CFrame identitas; MaxTorque 400000,0,400000;
P 3000; D 500), `BodyPosition` (Position 0,50,0;
MaxForce 4000³; P 10000; D 1250) adalah `BodyMover`:
tanpa `Enabled`/`RelativeTo`, frame dunia, hanya bekerja
sebagai anak langsung BasePart. Modern `AlignPosition`/
`AlignOrientation` (Mode TwoAttachment, MaxForce/
MaxTorque 10000, MaxVelocity/MaxAngularVelocity inf,
Responsiveness 10, Rigidity/Reaction/ApplyAtCenterOfMass/
PrimaryAxisOnly false, AlignType AllAxes),
`LinearVelocity` (VectorVelocity 0, PlaneVelocity 0,
LineVelocity 0, VelocityConstraintMode Vector, MaxForce
1000, MaxAxesForce 1000³, MaxPlanarAxesForce 1000,1000,
ForceLimitsEnabled true, ForceLimitMode Magnitude,
RelativeTo World, LineDirection/PrimaryTangentAxis 1,0,0,
SecondaryTangentAxis 0,1,0, ReactionForceEnabled true),
dan `AngularVelocity` (AngularVelocity 0, MaxTorque 0,
RelativeTo World, ReactionTorqueEnabled false) adalah
`Constraint` dengan `Enabled`/`Visible` dan
Attachment0/1.

## Keputusan

1. **Satu solver, registry mover di `ConstraintPhysics`**:
   seed dari bundle, merge dirty per properti dari `changed`
   (snapshot datar `props.Mover`), lifecycle ancestry
   (reparent keluar Workspace, destroy mover/ancestor,
   endpoint diganti/diset nil), accounting delapan kelas
   `nonRendered` tepat sekali + warning per kode
   (`mover-disabled`, `mover-outside-workspace`,
   `mover-invalid-parent`, `mover-invalid-endpoint`,
   `mover-character-endpoint`,
   `mover-endpoint-outside-workspace`,
   `mover-endpoint-fallen`, `mover-cap`), cap 1024 mover
   aktif, statistik `movers`/`activeMovers`/`invalidMovers`/
   `moverList` (gaya/torsi terakhir) untuk capture/proof,
   `localMoversActive` di render report. Target anchored =
   aktif tanpa gaya (seperti Roblox); target karakter/NPC
   ditolak warning, sama seperti constraint. Capture beku
   maju tepat 1 detik sekali bila ada mover aktif.
2. **Legacy = gaya PD absolut per sumbu** pada fase gaya
   substep yang sama dengan spring/torque: `BodyForce`
   gaya konstan; `BodyVelocity` F = P·(vTarget−v);
   `BodyPosition` F = P·error − D·v; `BodyGyro`
   T = P·errorRotvec − D·ω; semuanya di-cap per komponen
   MaxForce/MaxTorque (komponen nol = sumbu itu tidak
   digerakkan, mis. MaxTorque Y default BodyGyro memblokir
   yaw). Stabilitas: kekakuan efektif di-cap ω ≤ 90 rad/s
   (k ≤ m·8100, torsi ≤ I·8100) dan damping implisit
   (skala 1/(1+h·c/m)) supaya part ringan/Massless dengan
   gain authored besar tidak meledak; nilai authored
   di-sanitize (non-finite/ raksasa di-clamp), cap kecepatan
   global solver 500/100 tetap berlaku.
3. **Modern = impuls servo kecepatan** sesudah gaya/
   gravitasi, sebelum integrasi posisi substep (h = 1/120):
   `AlignPosition`/`AlignOrientation` kecepatan target =
   error · Responsiveness/2 di-cap MaxVelocity/
   MaxAngularVelocity (OneAttachment = Position/CFrame
   dunia, TwoAttachment = pose Attachment1, error relatif
   terhadap kecepatan Attachment1); `LinearVelocity`
   target Vector/Plane (span Primary/SecondaryTangentAxis)/
   Line (LineDirection) dalam frame RelativeTo
   (World/Attachment0/Attachment1), error diproyeksikan ke
   subruang mode; `AngularVelocity` target ω dalam frame
   RelativeTo. Impuls J = m·(vTarget−vTitik) di-cap
   per mode limit LinearVelocity (ForceLimitsEnabled=false
   = tanpa cap): Magnitude dan Line memakai scalar
   MaxForce·h; PerAxis+Vector memakai MaxAxesForce·h per
   komponen dalam basis RelativeTo (komponen nol = sumbu
   itu tanpa gaya, scalar MaxForce diabaikan);
   PerAxis+Plane memakai MaxPlanarAxesForce·h sepanjang
   basis tangen ortonormal Primary/SecondaryTangentAxis
   dan impuls direkonstruksi hanya dari dua komponen
   tangen itu, jadi komponen normal persis nol walau
   bidang miring (clamp komponen frame akan membocorkan
   gaya keluar bidang). Torsi analog MaxTorque·h. Urutan ini membuat kecepatan
   gerak substep = target servo tanpa sag gravitasi buatan
   g·h; MaxForce kecil tetap kalah dari gravitasi secara
   jujur. Gaya diterapkan di titik Attachment0 (lever arm
   ikut) kecuali `ApplyAtCenterOfMass`; reaction
   (`ReactionForceEnabled`/`ReactionTorqueEnabled`)
   menerapkan impuls berlawanan ke body Attachment1.
   `RigidityEnabled` diaproksimasi Responsiveness efektif
   180 + cap gaya/torsi 1e9 (bukan constraint rigid
   sejati). `PrimaryAxisOnly` dan `AlignType` selain
   AllAxes diaproksimasi penyelarasan sumbu primer (X
   attachment) saja, dengan error busur terpendek bertanda
   (magnitudo sudut [0,π], arah cross persis selama cross
   tak-nol teresolusi — cross terkompensasi anti-kanselasi
   + normalisasi berskala anti-underflow, sumbu hasil
   tegak lurus sumbu kini — jadi tanda dan bidang busur
   mengikuti geometri bahkan pada π−5e-13): hanya cross
   persis nol yang memakai fallback — berlawanan persis
   dipilih sumbu tegak lurus deterministik cross(sumbu
   kini, sumbu dunia paling tidak sejajar, ikat X<Y<Z
   dengan toleransi) bermagnitudo π supaya opposed tidak
   stall; sejajar persis = error nol, tanpa torsi.
4. **Datamodel/exporter/studio/save-back**: hierarki
   `BodyMover` + empat legacy dan empat modern di bawah
   `Constraint`, enum `PositionAlignmentMode`/
   `OrientationAlignmentMode`/`VelocityConstraintMode`/
   `ForceLimitMode`/`AlignType` (nilai Lune), skema +
   default Lune, `Instance.new`/`Clone` bisa, dirty mover
   per properti (termasuk Vector2 PlaneVelocity/
   MaxPlanarAxesForce, Vector3 MaxAxesForce, dan CFrame
   BodyGyro/AlignOrientation). Cap inf MaxVelocity/
   MaxAngularVelocity disimpan 1e12 (JSON tanpa inf).
   Exporter allowlist properti authored delapan kelas dan
   keluar cut-list. Studio bisa membuat kedelapannya;
   save-back default kelas yang sama (cap inf sebagai
   `NonFinite Infinity`) untuk round-trip Rojo+Lune.

## Bukti

- `test/movers.test.ts` (16 tes): fixture delapan mover
  aktif + capture 1 detik deterministik dua registry sama
  persis, accounting scene + warning runtime + destroy,
  BodyForce hover persis, BodyVelocity cap MaxForce per
  sumbu, BodyPosition hover + BodyGyro level + MaxTorque
  Y=0 memblokir yaw, AlignPosition TwoAttachment
  MaxVelocity + MaxForce lemah kalah gravitasi,
  AlignOrientation MaxAngularVelocity + PrimaryAxisOnly
  setengah putaran persis (torsi tegak lurus deterministik,
  nyaris-berlawanan ±179°, π−5e-10, dan target rotY
  ±(π−5e-13) bertanda busur
  terpendek,
  sejajar tanpa torsi, opposed konvergen, dua registry
  sama persis), LinearVelocity Vector/Plane/Line +
  ForceLimitMode PerAxis authored (MaxAxesForce campuran
  nol-Y tanpa gaya vertikal, basis Attachment0 rotZ90,
  MaxPlanarAxesForce bidang miring komponen normal nol,
  dirty limit baru langsung cap),
  AngularVelocity target + MaxTorque 0 diam + cap torsi,
  lifecycle anchored diam/reparent storage berhenti/
  kembali aktif/destroy ancestor/invalid parent/disabled,
  dirty per-property merge, cap 1024 + endpoint karakter
  ditolak, Studio create delapan kelas, save-back
  Rojo+Lune round-trip fixture dibuka lagi Lune (nilai
  authored persis termasuk MaxAxesForce/MaxPlanarAxesForce
  fixture), end-to-end Luau `Instance.new`
  BodyVelocity/AlignPosition/LinearVelocity + default
  (termasuk MaxAxesForce/MaxPlanarAxesForce) + IsA + Clone
  + mutasi MaxForce/MaxAxesForce/Enabled + Destroy →
  WorldBridge → solver.
- Exporter Lune kasus N: properti non-default delapan
  mover ikut ekspor (enum/Ref/Vector2), tanpa warning
  cut-list/unknown; semua kasus exporter PASS.
- `npm run proof:movers`: 7/7 assertion PASS (delapan
  aktif; kontrol modern Enabled=false + legacy gaya
  dinolkan — legacy tidak punya Enabled — pose hover
  bp/ap y 7,7/7,8 → 1,0; capture 60 langkah simTime 1;
  bv y 6,5, bf y 7,6, lv y 8,0 vy 5,0, omegaZ 3,0,
  freefall y 1,0; tanpa script error), screenshot
  overview + disabled diinspeksi visual (part hover di
  atas, balok gyro/align lurus di lantai, kontrol semua
  di lantai balok miring). Benchmark SwiftShader median
  2,5 FPS, bukan GPU asli; proof working-tree symlink
  node_modules = `build-working-tree-unverified`.
- Full suite: 51 file, 1053 tes PASS. Build produksi PASS.

## Batasan

- Bundle lama (diekspor sebelum MaxAxesForce/
  MaxPlanarAxesForce ikut exporter) tidak membawa kedua
  properti itu: mover PerAxis lama memakai default
  1000/1000,1000, bukan limit authored yang dulu terbuang
  (mis. MaxForce scalar 10 tidak lagi jadi cap PerAxis).
  Ekspor ulang dari place sumber atau tulis ulang limitnya
  sebelum memutar bundle PerAxis lama.

- Angka servo adalah aproksimasi terdokumentasi, bukan
  paritas solver Roblox: Responsiveness dipetakan linear
  (target = error·Responsiveness/2), RigidityEnabled
  bukan rigid sejati, AlignType selain AllAxes =
  sumbu primer saja, massa/inersia kotak ADR-0053 (bukan
  assembly COM gabungan; gaya ke member weld didistribusi
  baris weld).
- Mover pada part karakter/NPC ditolak (controller
  karakter tetap kinematik); `VectorForce`/`BodyAngularVelocity`
  dan mover lain di luar delapan kelas ini tetap Tier 3.
- Cap inf MaxVelocity/MaxAngularVelocity diwakili 1e12,
  tidak lossless; `Changed` tidak di-fire untuk gerakan
  solver (sama ADR-0053).
- Paritas Studio PC (angka P/D, Responsiveness, limit
  persis Roblox) dan FPS GPU asli belum diverifikasi;
  gate PC tetap akhir.
