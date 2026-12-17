# ADR-0058: PathfindingService lokal (nav grid deterministik)

Status: Diimplementasikan dan diuji lokal (slice21). Paritas
Studio PC dan navmesh Roblox asli belum diverifikasi.

## Konteks

`PathfindingService` sebelumnya Tier 2: `GetService` gagal
Tier 3, NPC hanya `Humanoid:MoveTo` garis lurus dan bisa
nyangkut di rintangan (gap T11). Pola NPC Roblox standar —
`CreatePath(agentParameters)`, `path:ComputeAsync(start,
finish)`, `path.Status`, `path:GetWaypoints()`,
`path.Blocked`, plus `PathfindingLink`/`PathfindingModifier`
authored di place — tidak bisa jalan sama sekali.

Semantik Roblox (default terverifikasi Lune 0.11.2
`Instance.new`): `PathfindingLink` (Label "",
Attachment0/1 nil, IsBidirectional true),
`PathfindingModifier` (Label "", PassThrough false),
enum `PathStatus` (Success 0, ClosestNoPath 1,
ClosestOutOfRange 2, FailStartNotEmpty 3,
FailFinishNotEmpty 4, NoPath 5), `PathWaypointAction`
(Walk 0, Jump 1, Custom 2). Agent parameters Roblox:
AgentRadius 2, AgentHeight 5, AgentCanJump true,
AgentCanClimb false, WaypointSpacing 4, Costs tabel
label->pengali biaya. `PathfindingService.EmptyCutoff`
tidak terbaca refleksi Lune (missing default); disimpan
0,16 (default dokumentasi Roblox), tidak dipakai grid.

## Keputusan

1. **Nav grid 2,5D deterministik di Luau**
   (`src/luau/bootstrap/datamodel.luau`, satu tabel
   `pathApi`): ComputeAsync membaca tree Workspace live
   saat dipanggil — part yang digeser/dibuat/dihancurkan
   runtime, modifier, dan link langsung berlaku tanpa
   registry host kedua. Collision box = world-AABB tiap
   BasePart `CanCollide` (pola Raycast T11: part berotasi
   = AABB pembungkus, aproksimasi terdokumentasi), part
   model ber-Humanoid (karakter/NPC) dikecualikan supaya
   badan agen tidak memblokir dirinya. Terrain memakai
   heightfield `terrainProxy` bundle yang kini ikut
   bootstrap Luau (`DataModel.ts`), permukaan yang sama
   dengan collision host ADR-0047; kolom Air/solidMask
   false tanpa support, Water berlabel "Water" di
   permukaan air.
2. **Satu lapisan permukaan per sel**: kandidat support =
   permukaan atas box + terrain, dipilih tertinggi yang
   punya headroom AgentHeight dan clearance radius
   (obstacle diperluas AgentRadius×0,9). Box yang
   puncaknya dalam step-up 2 stud dari support adalah
   anak tangga/region tipis, bukan dinding. Ini bukan
   navmesh dan bukan multi-lantai: ruang di bawah
   platform yang tertutup permukaan lebih tinggi tidak
   terwakili (batas jujur di bawah).
3. **A\* 8 arah deterministik** (heap biner, tie
   f/h/indeks, anti potong sudut diagonal): transisi
   naik ≤2 Walk, ≤7,2 Jump bila AgentCanJump (≤16 bila
   AgentCanClimb, aproksimasi tanpa cek Truss), turun
   ≤50. Biaya sel = pengali label modifier support/
   region PassThrough/Water dari `Costs` (default 1,
   `math.huge` = terlarang). `PathfindingLink` jadi edge
   antar sel snap Attachment0/1, biaya jarak×Costs[label],
   waypoint `Custom` berlabel link, IsBidirectional
   dihormati. Waypoint disederhanakan line-of-sight
   (Jump/Custom/pergantian label tidak disederhanakan)
   lalu di-resample mengikuti WaypointSpacing; posisi Y
   = support + AgentHeight/2. `PathWaypoint`
   Position/Action/Label, `Path.Status` EnumItem.
4. **Status jujur**: start/finish di dalam volume obstacle
   (di atas step-up) = FailStartNotEmpty/
   FailFinishNotEmpty; jarak >2048 = ClosestOutOfRange;
   tidak sampai tapi ada progres = ClosestNoPath dengan
   waypoint ke sel terdekat; selain itu NoPath. Status
   awal sebelum ComputeAsync = NoPath, GetWaypoints
   kosong. Parameter tidak valid (radius/height/spacing
   ≤0 atau non-finite, Costs negatif/NaN, argumen bukan
   Vector3 finite) error jelas, bukan diam. Nilai
   radius/height/spacing di-clamp cap keras.
5. **Blocked + lifecycle**: path Success diawasi (cap 32,
   path tertua diganti); cek throttled 0,25 detik virtual
   di `__tweenStep` — obstacle baru yang menutup waypoint
   mem-fire `Blocked(indeks)` sekali lalu pengawasan
   berhenti. Recompute menggantikan waypoint/status/
   pengawasan lama. ComputeAsync sinkron (preseden
   DataStore mock ADR T11): tidak yield, hasil final saat
   kembali; script pola Roblox tetap jalan.
6. **Cap keras**: grid maks 220×220 sel (sel membesar
   bila area luas, resolusi turun), bounds dunia dipotong
   start/finish ±256 stud, pindai maks 30000 record,
   256 link, bucket spasial 16 stud (box raksasa dicatat
   terpisah). Bucket + A* membuat ComputeAsync fixture
   dan place kecil milidetik; place ribuan part tetap
   terbatas cap sel.
7. **Datamodel/exporter/studio/save-back**: service masuk
   `GetService`, hierarki + skema tiga kelas, enum
   PathStatus/PathWaypointAction/
   PathfindingUseImprovedSearch, `Instance.new`/`Clone`
   Link/Modifier, dirty Label/PassThrough/
   IsBidirectional/EmptyCutoff, replikasi server->client
   generik via skema. Exporter allowlist authored
   Link/Modifier + service known (kasus O; EmptyCutoff
   tidak diekspor karena tidak terbaca Lune dan tidak
   dipakai). Studio bisa membuat Link/Modifier; save-back
   default kelas yang sama untuk round-trip Rojo+Lune.
   Renderer menghitung ketiganya `nonRendered` tepat
   sekali tanpa warning.

## Bukti

- `test/pathfinding.test.ts` (15 tes): fixture valid +
  accounting nonRendered + script rute Success; obstacle
  detour mengelilingi dinding deterministik dua kali sama
  persis + EmptyCutoff; jump platform 4 stud perlu
  AgentCanJump (false gagal, AgentCanClimb lolos);
  ClosestNoPath/FailStartNotEmpty/FailFinishNotEmpty/
  ClosestOutOfRange/NoPath awal + parameter invalid
  error; cost modifier Mud dihindari saat mahal dan
  terlarang saat `math.huge`, PassThrough tembus gerbang;
  link Custom/Portal satu arah + biaya inf menutup;
  terrain heightfield step + label Water; lifecycle
  Blocked fire saat dinding baru menutup waypoint +
  recompute sesudah dinding dan sesudah Destroy; Studio
  create Link/Modifier; save-back Rojo+Lune round-trip
  fixture dibuka lagi Lune (label/ref/PassThrough persis).
- Exporter Lune kasus O: Link/Modifier properti authored
  + ref ikut ekspor, service bukan unknown/unsupported;
  semua kasus exporter PASS.
- `npm run proof:pathfinding`: 3/3 assertion PASS
  (fixture Success 16 waypoint dengan dinding, kontrol
  tanpa dinding Success 15, tanpa script error),
  screenshot overview + nowall diinspeksi visual (marker
  neon rute mengelilingi ujung dinding dan menghindari
  region lumpur menuju platform). Benchmark SwiftShader
  median ~1,7 FPS, bukan GPU asli; proof working-tree
  symlink node_modules = `build-working-tree-unverified`.
- Full suite: 52 file, 1068 tes PASS. Build produksi PASS.

## Batasan

- Bukan navmesh Roblox: grid AABB 2,5D satu lapisan.
  Interior di bawah platform/atap, tangga spiral
  multi-lantai, dan celah yang hanya muat di antara sel
  grid bisa gagal atau memilih permukaan atas. Part
  berotasi memakai AABB pembungkus (lebih gemuk dari
  bentuk asli). Terrain dibaca per kolom terdekat, bukan
  interpolasi segitiga collision.
- AgentCanClimb hanya menaikkan batas naik (16), tanpa
  deteksi TrussPart/dinding panjat; lompatan tidak
  memeriksa lintasan parabola, hanya selisih tinggi.
  Drop >50 stud ditolak. EmptyCutoff disimpan, tidak
  memengaruhi grid.
- ComputeAsync sinkron: script yang mengandalkan yield
  untuk membatalkan/menunda tidak mendapat jeda; hasil
  dan Status tetap semantik yang sama.
- Blocked hanya memeriksa waypoint, bukan segmen antar
  waypoint, dan berhenti sesudah fire pertama.
- Paritas Studio PC (bentuk rute, angka biaya/jump
  persis Roblox) dan FPS GPU asli belum diverifikasi;
  gate PC tetap akhir.
