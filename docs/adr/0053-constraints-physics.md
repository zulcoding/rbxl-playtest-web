# ADR-0053: Constraint physics lokal

Status: Diimplementasikan dan diuji lokal (slice16). Paritas
Studio PC dan solver Roblox asli belum diverifikasi.

## Konteks

BasePart unanchored sebelumnya statis: tidak ada rigid-body
physics, `WeldConstraint`/`HingeConstraint` cut-list tidak
disimulasikan, dan kelas constraint lain belum dikenal
exporter/datamodel. Script game yang mengandalkan pintu hinge,
pegas, tali, slider, atau weld tidak bergerak sama sekali.

## Keputusan

1. **Solver rigid-body deterministik terpisah**
   (`src/physics/constraints.ts`, pola registry
   Sound/Animation): seed body/attachment/constraint dari
   bundle, merge dirty per properti dari daftar `changed`,
   lifecycle ancestry (reparent keluar Workspace, destroy
   endpoint/constraint/ancestor, late ref, endpoint diganti),
   accounting sembilan kelas `nonRendered` tepat sekali +
   warning per kode (`constraint-disabled`,
   `constraint-outside-workspace`, `constraint-invalid-endpoint`,
   `constraint-same-body`, `constraint-character-endpoint`,
   `constraint-endpoint-outside-workspace`,
   `constraint-endpoint-fallen`, `constraint-cap`), statistik
   body/constraint/current value untuk capture/proof.
   `scene.ts` hanya mengintegrasikan accounting, warning,
   transform handle/instanced slot, dirty, dan dispose.
2. **Fixed-step XPBD-ish**: langkah tetap 1/60 detik, 2 substep,
   8 iterasi posisi, 4 iterasi velocity (motor/servo/restitusi/
   friksi + proyeksi kecepatan joint). Urutan tick: Luau step ->
   flush dirty -> physics -> writeback `setPhysicsState` ke
   server+client -> controller karakter. Capture/proof beku
   kecuali `advanceCapture()` tepat sekali 1 detik (60 langkah)
   bila ada body dinamis/constraint aktif; render berulang tidak
   mengonsumsi jatah. Live accumulator maks 4 langkah/frame,
   sisa catch-up dibuang (tidak spiral).
3. **Sembilan kelas**: `WeldConstraint` (Part0/Part1, capture
   relative transform saat binding; baris titik+orientasi,
   bukan assembly COM gabungan), `HingeConstraint` (titik +
   sumbu X attachment, motor `AngularSpeed` / servo
   `TargetAngle`+`AngularResponsiveness`, limit sudut derajat +
   restitusi impact), `SpringConstraint` (gaya aksial damped ke
   `FreeLength`, cap `MaxForce`, stop `MinLength`/`MaxLength`),
   `RopeConstraint` (unilateral maks `Length`, slack tidak
   mendorong, winch tension-only cap `WinchForce`),
   `RodConstraint` (jarak tetap + `LimitAngle0/1`),
   `BallSocketConstraint` (titik, cone swing `UpperAngle`,
   twist limit, `MaxFrictionTorque`), `PrismaticConstraint`
   (orientasi relatif tetap, motor/servo linear, limit),
   `CylindricalConstraint` (translasi + rotasi independen,
   `InclinationAngle` aproksimasi rotasi sumbu target),
   `Torque` (torsi murni ke assembly pemilik `Attachment0`,
   frame `RelativeTo`; `Attachment1` hanya referensi frame).
   Cap gaya/torsi menjadi cap impuls per fixed-step
   (`maxForce*dt`), bukan per iterasi. Restitusi hanya dari
   kecepatan impact awal langkah, bukan positional correction.
4. **Body**: BasePart descendant Workspace yang tidak anchored,
   bukan anggota karakter/NPC (Model ber-Humanoid atau flag
   karakter), cap 512 body dinamis + 1024 constraint aktif
   (kelebihan ditandai capped/invalid + warning, bukan crash).
   Massa kotak `volume*0.7` (Massless 0,01), inersia kotak
   diagonal, gravitasi `Workspace.Gravity`,
   `FallenPartsDestroyHeight` menghancurkan body jatuh lewat
   dirty destroyed. Kontak = AABB dunia deterministik
   (broadphase spatial hash sekali per substep, pasangan
   diurutkan ID, pasangan weld langsung dilewati, `CanCollide`
   dihormati), friksi Coulomb aproksimasi `mu*g*h`, kontak
   lantai meredam rotasi. Collider controller karakter
   disinkronkan dari pose committed; karakter tidak memberi
   impuls balik ke solver.
5. **Datamodel Luau**: hierarki `Constraint` + sembilan kelas,
   enum `ActuatorType`/`ActuatorRelativeTo`, skema properti +
   default terverifikasi Lune `Instance.new` (WeldConstraint
   tanpa `Visible`/`Color`; kelas lain `Visible=false`),
   read-only `CurrentAngle`/`CurrentPosition`/`CurrentLength`,
   `Mass`/`AssemblyMass`/`AssemblyRootPart`, alias
   `Velocity`<->`AssemblyLinearVelocity` dan
   `RotVelocity`<->`AssemblyAngularVelocity` (tulis satu
   mengkanonisasi pasangan, assembly-wide lewat weld aktif),
   `Attachment.Axis`/`SecondaryAxis`/`WorldCFrame` computed.
   Tulis `Axis`/`SecondaryAxis` mempertahankan sumbu tertulis
   persis (termasuk oblique/parallel terhadap sumbu lain),
   membangun ulang sumbu lain ortonormal, translasi CFrame
   tetap, dan menolak Vector3 nol/non-finite/bukan-Vector3
   sebelum mutasi; hasilnya masuk dirty `CFrame` biasa.
   Metadata assembly (`Mass`/`AssemblyMass`/
   `AssemblyRootPart`/velocity) diantrekan terpisah dari pose
   berdasarkan selisih signature terhadap yang terakhir
   ter-drain: member lama yang keluar dan member baru yang
   masuk assembly, split saat anchored, toggle `Anchored`,
   perubahan massa, body runtime baru, dan member tertinggal
   sesudah fallen/destroy terbaca segar di server+client
   tanpa menunggu langkah solver atau pose body dinamis, dan
   entry metadata-saja tidak menimpa CFrame Luau.
   Writeback physics tidak masuk authored dirty dan tidak
   mem-fire `Changed` (menghindari banjir callback/reentrancy).
   Nilai tak-hingga cap (`MaxForce`/`MotorMaxAcceleration`)
   diwakili cap berhingga `1e12`, bukan lossless.
6. **Exporter/Studio/save-back**: allowlist properti authored
   sembilan kelas + `Velocity`/`RotVelocity` BasePart +
   `FallenPartsDestroyHeight` Workspace; `Weld`/`Motor6D`
   tetap cut-list. Studio create sembilan kelas dengan default
   yang sama. Save-back Rojo default yang sama (cap inf sebagai
   `NonFinite Infinity`). Refleksi Lune tidak bisa membaca
   `BallSocketConstraint.MaxFrictionTorque`,
   `WeldConstraint.Enabled`, dan `Attachment.Position` sesudah
   deserialize: exporter memberi warning `property-unreadable`
   (bukan silent-skip) dan round-trip save-back gagal jujur
   bila nilai authored non-default hilang, bukan menulis file
   korup diam-diam.

## Bukti

- `test/constraints-physics.test.ts`: 15 tes (fixture sembilan
  constraint aktif + capture 1 detik deterministik dua registry
  sama persis, accounting scene + warning runtime, gravitasi/
  lantai/anchored/fallen, weld relatif + disable + assembly
  mass, hinge motor/limit + spring limit + rope winch,
  ballsocket swing limit + prismatic motor limit + torque
  RelativeTo, lifecycle late-ref/reparent/destroy/per-property
  merge, metadata assembly pose-independent old/new/split/
  anchored, eksklusi karakter/storage + cap 512 body,
  benchmark solver CPU, Studio create sembilan kelas,
  save-back Rojo+Lune round-trip, end-to-end Luau runtime
  constraint -> WorldBridge -> solver -> readback
  Current*/velocity, assembly readback server+client +
  SecondaryAxis oblique/parallel/invalid/dirty).
- Benchmark solver CPU (mesin VM bersama, label shared-machine):
  fixture 9 constraint median ~0,7 ms/fixed-step, kontak
  200 body median ~22,7 ms, dirty toggle weld median
  ~0,04 ms. Angka kontak menunjukkan scene contact-heavy besar
  masih berat; cap + broadphase membatasi ledakan, bukan
  menjamin 60 FPS untuk 512 body bertumpuk.
- Exporter Lune kasus K: sembilan constraint + refs/enum/
  Torque Vector3 + Velocity + Gravity/FallenPartsDestroyHeight,
  `Weld` tetap unsupported, semua PASS.
- `npm run proof:constraints-physics`: 7/7 assertion PASS
  (sembilan aktif vs kontrol disabled, capture 60 langkah,
  weld/hinge/spring, rope/rod/ballsocket, prismatic/
  cylindrical, torque + pose kontrol berbeda, tanpa script
  error), benchmark SwiftShader median 2,4 FPS (bukan GPU
  asli), screenshot overview + disabled diperiksa visual.
- Full suite 47 file / 955 tes PASS; `npm run build` PASS.
- Review Dot PR83: 86/100 dengan 2 P2 (readback assembly basi
  untuk member anchored/terpisah; tulis `SecondaryAxis`
  oblique tidak mempertahankan sumbu tertulis); keduanya
  diperbaiki + regresi di atas, belum di-regate.
- Review Sol Max CCS (effort max gagal RemoteDisconnected,
  retry effort high): 36/100 dengan 1 P1 + 8 P2 + 2 P3;
  temuan yang valid diperbaiki + regresi (rod raksasa hang,
  velocity topologi stale, readback invalidasi, prismatic
  binding space, restitusi limit, Attachment Axis lokal
  writable, capped endpoint, assembly cache, report stale,
  save-back skip eksplisit). Legacy bundle Weld Enabled
  ambigu tetap batasan Lune terdokumentasi di atas.

## Batasan

- Weld baris XPBD, bukan assembly COM/inertia gabungan;
  stack/rasio massa ekstrem bisa jitter. Tidak ada sleeping.
- Kontak AABB dunia: false-positive part rotasi, tunneling
  kecepatan tinggi, stacking fidelity terbatas, tanpa CCD,
  mesh/Terrain narrow-phase, collision group/filter.
- Karakter/NPC dikecualikan dari solver; constraint endpoint
  karakter invalid + warning. Controller hanya membaca pose.
- `CustomPhysicalProperties` belum dimodelkan; massa/friksi/
  restitusi kontak memakai aproksimasi tetap.
- Mover lain (`BodyVelocity`, `AlignPosition`, `VectorForce`,
  dsb.) dan `Weld`/`Motor6D` tetap Tier 3/cut-list.
- Otoritas dirty server+client last-write-per-property; belum
  ada network ownership/multiplayer atau pemisahan authority.
- `InclinationAngle` cylindrical dan semantik payout winch
  aproksimasi, belum diverifikasi Studio. Physics `Changed`
  signal tidak di-fire untuk gerakan solver.
- Paritas Studio PC (angka solver, limit, motor persis Roblox)
  belum diverifikasi; gate PC tetap akhir.
