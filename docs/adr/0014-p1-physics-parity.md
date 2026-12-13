# ADR-0014: P1 physics & movement parity

Status: diterima (issue #13). ADR-0006 mencatat batas v1: tangga/
slope tidak auto-climb, tanpa coyote. Rizky: movement + physics
harus sama seperti Roblox supaya agent bisa nilai gameplay dari
RoPlay tanpa PC. Konstanta sudah Roblox sejak T05 (Gravity 196,2,
WalkSpeed 16, JumpHeight 7,2, apex diskrit terukur 7,0–7,25).

## Keputusan

- **Step-up 1,25 stud**: gerak horizontal terblokir saat grounded
  dicoba ulang terangkat 1,25 lalu settle ke atas step. Tangga
  1 stud naik tanpa lompat; pad 1,5 stud tetap memblokir (tidak
  bypass barrier lebih tinggi dari anak tangga). Headroom dicek
  (overlap-free) sebelum step diterima; gagal = hasil blokir
  biasa, wall-slide sumbu lain tidak terganggu.
- **Ground snap**: saat grounded, kaki mengikuti support dalam
  ±1,25 stud — turun tangga dan slope tanpa bounce airborne.
  Di tepi tread, grounded dipertahankan selama tick horizontal
  bila tick sebelumnya grounded dan tidak sedang lompat naik.
- **Slope WedgePart** (dan Part Shape=Wedge): collider menyimpan
  center/size/rotation; permukaan `wedgeSurfaceY` adalah
  heightfield untuk rotasi yaw-only, naik ke local +Z (sama
  dengan geometri renderer). Slope ≤50° walkable: blocking AABB
  dilewati bila permukaan dalam jangkauan step, kaki di-snap ke
  permukaan center; mendarat dari lompatan snap ke permukaan,
  bukan AABB top (tidak melayang). Wajah belakang vertikal
  (permukaan jauh di atas kaki) dan slope >50° tetap dinding.
  Collider runtime (dirty move) ikut membawa wedge.
  Fix loop 1 Dot PR#28 (83): walkable dinilai per collider,
  bukan global — ramp lantai atas tidak lagi memblokir ramp
  bawah di XZ yang sama (footprint + landing terfilter vertikal
  ke jangkauan kaki). Pusat di dalam footprint: permukaan
  center yang menentukan (kenaikan pusat lama→baru per tick =
  slope × delta jalan, ramp 48,37° 8×9×8 hanya 0,3 stud);
  sampel footprint depan membaca ~1 stud ke depan sehingga
  ramp curam-tapi-walkable macet di tengah dan terlempar balik.
  Footprint hanya untuk entry saat pusat masih di luar.
  Wedge curam/pitch tanpa permukaan walkable: support menerima
  AABB top yang sama dengan resolusi Y, jadi berdiri di atasnya
  tetap grounded dan bisa lompat.
- **Coyote 0,10 dtk + jump buffer 0,12 dtk**: lompat sesaat
  sesudah lepas tepi tetap jalan; tekan sesaat sebelum mendarat
  jalan saat touchdown. Lewat jendela coyote tidak ada double
  jump. Tahan Space tetap re-jump saat mendarat (Roblox-like).
  NPC MoveTo ikut step-up/slope (controller sama), jump NPC
  tidak berubah.
- **Wall-slide terukur**: sumbu terpisah sudah slide; gate
  membuktikan kecepatan diagonal sepanjang dinding = 16/√2
  stud/dtk tanpa snag/jitter.
- **Camera feel**: target follow di-smooth eksponensial ~12/dtk
  (lag Roblox-like, bukan rigid), zoom ease ~10/dtk; pullback
  anti-penetrasi tetap instan, lompatan target >30 stud
  (teleport/respawn) snap langsung.

## Gate terukur (test/character.test.ts, P1)

Walk tepat 16 stud/60 step; apex lompat 7,0–7,25; tangga
1 stud naik + turun grounded 0 tick airborne; pad 1,5 blokir;
wedge 20,6° naik + turun grounded; ramp 48,37° 8×9×8 yaw π
naik sampai dekat puncak grounded (Dot PR#28); ramp lantai
atas tidak memblokir ramp bawah; berdiri di AABB top wedge
56° tetap grounded + lompat jalan; wedge 56° blokir; wajah
belakang wedge blokir; wall-slide 16/√2; coyote jalan di dalam
jendela dan mati sesudah 0,2 dtk; buffer menembak saat
touchdown; kamera lag lalu konvergen, zoom ease. Rute Desa
gate26 dari spawn jalan keyboard asli tanpa teleport +
screenshot dicatat di laporan PR (headless SwiftShader lambat,
jarak tempuh jujur apa adanya).

## AABB vs mesh — beda yang tersisa (jujur)

- Part terotasi non-yaw tetap AABB over-bound: dinding tak
  terlihat di sudut AABB (mis. bar 45°), dicatat sejak ADR-0006.
- Wedge pitch/roll (bukan yaw-only) tetap AABB penuh; hanya
  yaw-only yang heightfield.
- CornerWedge, MeshPart, Union/CSG, Ball, Cylinder: collider
  AABB kotak, bukan bentuk mesh; avatar bisa berdiri di udara
  di atas bola/silinder sebesar selisih AABB–mesh.
- Slope dinilai di center avatar (HRP), bukan seluruh footprint:
  tepi avatar bisa menembus/melayang di sisi slope curam.
- Masuk slope dari samping bisa snap naik bila permukaan center
  dalam jangkauan step; Roblox asli bertabrakan dengan sisi
  segitiga wedge.
- Lompat dari bawah menembus permukaan slope (tidak ada ceiling
  wedge); mendarat dari atas benar.
- Terrain voxel bukan collider (proxy visual saja, ADR-0012).
- Tidak ada rotational rigidbody, constraint, ragdoll, renang —
  cut list PRD tetap; revisit Rapier hanya bila rute quest
  terbukti terblokir beda AABB di atas.
