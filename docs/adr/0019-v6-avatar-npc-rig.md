# ADR-0019: V6 avatar & NPC rig blok R6 + animasi prosedural

Status: diterima (issue #18). three@0.187.0 pin; llms.txt dirujuk
sebelum kode. Aturan Rizky: bentuk objek tetap sama, degradasi
kualitas saja; visual agent-readable dari screenshot tanpa PC;
physics sama Roblox; tanpa aset cloud.

## Keputusan

- **Rig R6 persis 72 segitiga/karakter** (`src/character/avatar.ts`,
  menggantikan avatar statis T05): 6 kotak Head/Torso/LeftArm/
  RightArm/LeftLeg/RightLeg (6 x BoxGeometry 12 tris), siluet
  2x5x2 dan origin tengah AABB fisika sama seperti sebelumnya.
  Wajah (mata+senyum, penanda arah depan) dan aksesori sederhana
  (cap/scarf) adalah tekstur prosedural DataTexture di muka kotak,
  bukan geometri — budget tidak naik. Tanpa skinning (cut list
  v1): tiap anggota berputar di pivot bahu/pinggul.
- **Animasi prosedural idle/walk/jump** dari kecepatan nyata:
  fase jalan sebanding jarak tempuh (siklus ~3,2 stud) supaya kaki
  tidak selip di WalkSpeed berapa pun; lengan/kaki berlawanan
  fase; idle napas+sway kecil; lompat lengan ke atas-belakang dan
  kaki terbelah. Pose di-blend (konstanta waktu ~12/dtk) supaya
  transisi tidak patah. Player digerakkan velocity+grounded
  controller; NPC dari delta posisi anchor Torso tiap frame
  (`animateSceneCharacters`), jadi Humanoid:MoveTo (T10) langsung
  terlihat berjalan tanpa AnimationTrack cloud.
- **NPC bundle**: model ber-Humanoid dengan 6 anggota Part persis
  bernama R6 dan tanpa part terlihat lain (selain
  HumanoidRootPart + Handle aksesori) digambar sebagai satu rig
  berjangkar di Torso; anggota lain jadi handle dummy supaya
  dirty MoveTo per-part tetap aman. Warna dari BodyColors
  (`*Color3`/`*Color` BrickColor) menang atas warna part;
  Accessory jadi cap tekstur berwarna Handle. Model dengan part
  kustom terlihat TIDAK di-rig — part aslinya digambar apa adanya
  supaya siluet tidak berubah. `report.characterRigs` menghitung
  rig; hitungan rendered/fallback/nonRendered tetap total.
  BodyColors/Shirt/Pants/ShirtGraphic/CharacterMesh dikenal
  non-rendered (tanpa fetch aset cloud).
- **Warna runtime**: dirty Color pada Torso rig hanya mewarnai
  mesh Torso; opacity berlaku ke semua anggota.

## Bukti

- Tes `test/avatar-rig.test.ts` (5): 72 tris + 6 anggota + siluet
  untuk none/cap/scarf; pose jalan berlawanan fase, idle diam,
  lompat lengan naik; NPC bundle jadi satu rig (BodyColors menang,
  cap, hitungan utuh); model part kustom tidak di-rig; animasi
  NPC dari delta anchor walk->idle.
- Screenshot diinspeksi: strip idle/walk/jump/NPC-cap
  (`~/workspace/roblox/v6-avatar/v6-strip.png`, wajah+arah
  terbaca), fixture NPC dalam app (player + 2 NPC rig, satu
  ber-cap merah), Mancing spawn. Desa gate26 dan Mancing tidak
  punya model ber-Humanoid di bundle (0 model), jadi NPC rig
  terbukti lewat fixture; screenshot Desa capture timeout headless
  SwiftShader (preseden V4/V5), Mancing spawn terambil.

## Fix loop 1 (Dot PR#33, 82/100)

- P1: nama anggota R6 standar Roblox berspasi ("Left Arm",
  "Right Leg", dst) dulu tidak terdeteksi (0/6) — hanya nama
  tanpa spasi fixture yang lolos. Alias eksplisit memetakan
  kedua ejaan ke nama kanonis rig; tes bundle berspasi
  `characterRigs=1`.
- P2: ID anggota non-Torso dulu handle dummy kosong di luar
  scene, jadi `Head.Transparency=1`/`Head:Destroy` tidak
  mengenai mesh yang tampil. Rig kini dibangun di muka per
  model dan handle dummy tiap anggota terhubung ke mesh rig
  kanonisnya (`userData.rigLimbMesh`): Transparency/Color
  dirty + Destroy mengenai mesh anggota itu saja, transformasi
  tetap milik rig (dummy menyerap CFrame/Size). Transparency
  awal bundle per-anggota juga diterapkan. Tes: Head tembus
  (Torso tetap opak) -> Color hijau -> Destroy lepas mesh Head
  saja (72->60 tris, rig+anggota lain utuh).
- Tes 251/251, build hijau.

## Fix loop 2 (Dot PR#33, 88/100)

- P2: cabang dirty Torso dulu menulis opacity ke seluruh mesh
  rig (traverse grup jangkar), jadi `Head.Transparency=1` lalu
  Torso 0,5 -> 0 memunculkan Head lagi (opacity 0 -> 0,5 -> 1);
  transparansi awal Torso dari bundle juga terlewat. Sekarang
  awal + perubahan Torso (Color/opacity) hanya mengenai
  `rig.limb('Torso')`, grup tetap jangkar transformasi saja.
  Tes urutan persis Dot: Head tetap 0 di tiap langkah, lengan
  tetap opak, Torso awal 0,5 dari bundle terbaca 0,5.
- Tes 252/252, build hijau.

## Batasan jujur

- Aksesori hanya cap/scarf tekstur; bentuk Handle asli tidak
  digambar (budget 72 tris). Shirt/Pants tidak dirender teksturnya
  (aset cloud cut v1); warna anggota tetap dari BodyColors/part.
- NPC runtime yang dibuat script (Instance.new Model+Humanoid,
  mis. demo PatrolNpc T10) belum di-rig — part-nya tetap box
  proxy dirty seperti sebelumnya; rig hanya untuk model bundle.
- Animasi NPC menilai grounded dari |vy| anchor; NPC yang
  teleport jauh sesaat terbaca pose lompat satu frame blend.
- FPS GPU laptop >=60 masih belum terverifikasi (headless
  SwiftShader bukan GPU).
