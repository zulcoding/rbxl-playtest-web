# ADR-0058: PathfindingService lokal (nav grid deterministik)

Status: Diimplementasikan dan diuji lokal (slice21). Paritas
Studio PC dan navmesh Roblox asli belum diverifikasi.

## Konteks

`PathfindingService` sebelumnya belum terimplementasi:
`GetService` gagal Tier 3 (kontrak lama menyebut fallback
garis lurus yang tidak pernah terpasang runtime), NPC
hanya `Humanoid:MoveTo` garis lurus dan bisa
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
   (obstacle diperluas AgentRadius penuh, epsilon kontak 0,0001). Box yang
   puncaknya dalam step-up 2 stud dari support adalah
   anak tangga/region tipis, bukan dinding — kecuali
   tidak ada headroom AgentHeight di atasnya (slab tipis
   di bawah ceiling rendah tetap dinding). Terrain solid
   di atas kaki adalah obstacle (enumerasi kolom terrain
   dalam capsule footprint tersapu clearance,
   ridge sudut diagonal tidak ditembus), pose tertanam terrain
   bukan support, dan Water dengan `Costs.Water =
   math.huge` menutup segmen di/bawah permukaan air.
   Region terlarang PassThrough
   (`Costs[label] = math.huge`) memakai semantik
   center-footprint: hanya pusat agen yang berada di
   dalam/menyeberangi XZ mentah volume + overlap
   vertikal yang terlarang, dievaluasi konsisten di
   sel/edge search, shortcut LOS, segmen
   konektor/link/Blocked (`segmentClear`), dan
   occupancy titik start/finish/waypoint
   (`pointInsideObstacle`). Pusat di luar XZ mentah
   tetapi dalam AgentRadius (non-cross) tetap boleh
   lewat; penyeberangan pusat (cross) terblokir; di
   lereng, vertikal dinilai hanya sepanjang interval
   t XZ mentah. Clearance AgentRadius hanya untuk
   obstacle fisik non-PassThrough (review Dot PR#88
   P2-1; arah radius-expanded sebelumnya dikoreksi).
   Modifier anak langsung
   part atau ancestor Model
   berlaku (semantik Roblox), prioritas part sendiri
   lalu ancestor terdekat. Ini bukan
   navmesh dan bukan multi-lantai: ruang di bawah
   platform yang tertutup permukaan lebih tinggi tidak
   terwakili (batas jujur di bawah).
3. **A\* 8 arah deterministik** (heap biner, tie
   f/h/indeks, anti potong sudut diagonal): transisi
   naik ≤2 Walk, ≤7,2 Jump bila AgentCanJump (≤16 bila
   AgentCanClimb, aproksimasi tanpa cek Truss), turun
   ≤50. Biaya sel = pengali label modifier support/
   region PassThrough/Water dari `Costs` (default 1;
   hanya `math.huge` yang terlarang, biaya finite besar
   tetap usable dengan perkalian jenuh/clamp pengali
   efektif 1e12; strip/region finite di antara pusat sel
   dikenai biaya edge menurut fraksi segmen dan shortcut
   LOS tidak memotongnya).
   `PathfindingLink` jadi edge antar sel snap
   Attachment0/1 (endpoint wajib masih di Workspace,
   segmen konektor snap divalidasi), biaya efektif
   min(jarak×Costs[label], 1e15) (finite besar tetap
   usable, hanya `math.huge` terlarang), waypoint
   `Custom` berlabel link,
   IsBidirectional dihormati. Waypoint disederhanakan line-of-sight
   (Jump/Custom/pergantian label tidak disederhanakan)
   (lookahead + budget LOS terbatas) lalu di-resample
   mengikuti WaypointSpacing dan profil support (crest
   terrain); posisi Y = support + AgentHeight/2.
   `Path` membawa ClassName/Name/IsA
   (Path/Instance/Object). `PathWaypoint`
   Position/Action/Label, `Path.Status` EnumItem.
4. **Status jujur**: start/finish di dalam volume obstacle
   (di atas step-up) = FailStartNotEmpty/
   FailFinishNotEmpty; jarak >2048 = ClosestOutOfRange;
   tidak sampai = ClosestNoPath dengan waypoint ke sel
   terdekat yang terjangkau (bisa hanya start); snapshot
   terpotong cap/budget = NoPath (di bawah). Status
   awal sebelum ComputeAsync = NoPath, GetWaypoints
   kosong. Parameter tidak valid (radius/height/spacing
   ≤0 atau non-finite, Costs negatif/NaN, argumen bukan
   Vector3 finite) error jelas, bukan diam. Nilai
   radius/height/spacing di-clamp cap keras.
5. **Blocked + lifecycle**: path Success diawasi (cap 32
   path / 20000 waypoint total; watch lama tidak pernah
   di-evict, path baru yang tidak muat cap tidak diawasi;
   path >20000 waypoint tidak diawasi); cek throttled
   0,25 detik virtual di `__tweenStep` dengan budget
   kerja per tick + resume di tengah segmen/round-robin
   antar path, termasuk terrain Walk/Jump. Watcher
   tidak memakai snapshot ComputeAsync ter-cap total:
   traversal descendant Workspace dilanjutkan bertahap
   maks 30000 record per cek dan hanya geometri
   terklasifikasi collision/modifier/support (bukan
   rig Humanoid, bukan noncollidable tanpa label) yang
   menyentuh bbox rute diawasi (XZ diperluas radius+2
   hanya untuk retensi kandidat relevan, bukan
   semantik blokir; vertikal kaki..kepala+step, maks
   30000 kandidat relevan; klasifikasi sebelum cap,
   traversal di-cap terpisah) yang dipertahankan.
   Missing-support dari scan multi-chunk belum
   terkonfirmasi (membership chunk lama bisa
   melewatkan lantai pengganti yang masuk sesudah
   chunk-nya): klaim yang sama (path+waypoint+jenis
   segmen/titik) harus hilang lagi pada dua scan
   konfirmasi berikutnya yang benar-benar dievaluasi
   sebelum `Blocked` terminal fire. Scan konfirmasi
   adalah scan watcher resumable yang sama — traversal
   ter-cap 30000 record/tick, bucket spasial 16 stud
   (entri ter-cap 65536, selebihnya daftar wide),
   kandidat lokal rute per segmen/titik, resolusi
   kandidat + pembangunan bucket + pindai bucket +
   cek support/obstacle dibebankan ke satu budget
   kerja 200000/tick — bukan lintasan fresh sinkron
   300000 record atau cek segmen terhadap daftar box
   semua rute (review Dot PR#88 P2 budget). Scan
   konfirmasi juga harus stabil: revisi
   topologi/geometri route-local per entry naik hanya
   bila mutasi funnel sentral (CFrame/Position/Size/
   CanCollide, Label/PassThrough/rename modifier,
   Parent konteks lama+baru, Destroy) menyentuh AABB
   lama/baru part relevan di Workspace yang overlap
   bbox rute entry itu (reparent node nonleaf apa pun,
   termasuk BasePart carrier, men-traverse descendant
   supaya lantai anak yang masuk sesudah chunk-nya
   tidak terlewat; scan subtree topologi ter-cap
   2048 record, lebih besar = relevan untuk semua
   entry; mutasi geometri dekorasi yang terbukti
   tidak relevan sebelum+sesudah oleh klasifikasi
   watcher yang sama — info ancestor (label/
   PassThrough modifier anak langsung + Humanoid anak
   langsung) di-cache persisten weak-key per node dan
   dibagi scan watcher + hook revisi, terinvalidasi
   hanya Parent/Destroy Humanoid/Modifier (konteks
   lama+baru dan lepas Destroy, termasuk saat watch
   kosong) serta Label/PassThrough/Name modifier,
   sehingga animasi sibling banyak di satu Model
   memindai daftar anaknya sekali (cache-hit per
   tulis), bukan kuadratik sibling per tulis geometri;
   budget bukti 4096 kunjungan node+anak cache-miss,
   tidak terbukti = relevan konservatif — tidak
   menaikkan revisi, supaya animasi dekorasi
   noncollidable tanpa label tidak men-starve
   konfirmasi, sedangkan
   flip CanCollide yang mengubah eligibilitas tetap
   menaikkan revisi; perubahan jauh dari rute/part
   rig/di luar Workspace tidak mengganggu). Scan yang
   revisinya berubah di tengah jalan — termasuk lantai
   pengganti yang masuk sesudah chunk-nya pada scan
   konfirmasi terakhir — tidak menciptakan/menaikkan
   hitungan konfirmasi: klaim pending dipertahankan
   nonterminal uncertain sampai scan stabil berikutnya
   menemukan support atau mengonfirmasi hilang
   (review Dot PR#88 P2 final-confirmation). Hasil
   Blocked yang geometri relevannya berubah sesudah
   box diresolusi (callback entry lain) juga tidak
   fire dari hasil basi. Revalidasi blocker segmen
   resumed dicadangkan di dalam budget tick bersama
   sebelum scan resumed jalan, maks langkahnya di-pin
   ke sisa budget bersama aktual (cap 100000) dan
   di-debit langkah aktual terpakai — bukan budget
   terpisah 100000 yang baru di-debit sesudah
   melampaui budget bersama (review Dot PR#88 P3).
   Scan satu chunk sinkron dalam tick yang sama
   terkonfirmasi langsung bila stabil. Selama belum terkonfirmasi, `warn`
   diagnostik sekali per episode membedakan
   missing-support belum terkonfirmasi (lengkap
   hitungan chunk/kandidat) dari terkonfirmasi;
   entry lain tetap dievaluasi tick yang sama dan
   obstacle nyata pada entry yang sama tetap fire
   (fairness), deteksi eventual sesudah support
   stabil hilang selama konfirmasi. Kandidat relevan
   terlampaui cap = tunda, bukan fire dari snapshot
   basi. Evaluasi
   Blocked-nya tetap center-footprint untuk forbidden
   PassThrough seperti di atas.
   Dunia >30000 descendant karena itu tidak menghentikan
   watcher diam-diam: scan multi-tick atau kandidat
   relevan terlampaui adalah degraded yang di-`warn`
   sekali sampai pulih, pengawasan tetap hidup, dan
   evaluasi berjalan sesudah scan selesai/relevan
   berkurang (review Dot PR#88 P2) —
   obstacle baru yang menutup waypoint (termasuk path
   satu waypoint dan kedatangan Custom) atau segmen
   antar waypoint, atau lantai yang hilang, mem-fire
   `Blocked(indeks 1-based)` sekali lalu pengawasan
   berhenti. Recompute menggantikan waypoint/status/
   pengawasan lama. `Path:Destroy()` idempoten: mencabut
   pengawasan, mengganti signal Blocked (subscriber lama
   tidak fire lagi), membuang hasil; ComputeAsync/
   GetWaypoints sesudah Destroy error jelas. ComputeAsync sinkron (preseden
   DataStore mock ADR T11): tidak yield, hasil final saat
   kembali; script pola Roblox tetap jalan.
6. **Cap keras + hasil cap**: grid maks 220×220 sel
   (sel membesar bila area luas, resolusi turun — ini
   satu-satunya penurunan fidelitas yang tetap bisa
   Success), bounds dunia dipotong start/finish ±256
   stud, ComputeAsync memindai maks 30000 record,
   256 link usable
   (link dangling tidak menghitung cap), bucket spasial
   16 stud (box raksasa dicatat terpisah), budget kerja
   kandidat×box/edge/support/bucket. Bila pindai/link/
   budget ComputeAsync terlampaui, snapshot dianggap
   parsial dan ComputeAsync gagal tertutup `NoPath`
   dengan waypoint
   kosong — bukan Success dari dunia parsial; caller
   membedakan dari ClosestNoPath (rute parsial ke sel
   terdekat dari snapshot utuh).
7. **Datamodel/exporter/studio/save-back**: service masuk
   `GetService`, hierarki + skema tiga kelas, enum
   PathStatus/PathWaypointAction/
   PathfindingUseImprovedSearch, `Instance.new`/`Clone`
   Link/Modifier, dirty Label/PassThrough/
   IsBidirectional/EmptyCutoff, replikasi server->client
   generik via skema. Exporter allowlist authored
   Link/Modifier + service known (kasus O; EmptyCutoff
   authored non-default hilang saat impor karena tidak
   terbaca refleksi Lune dan tidak dipakai grid — nilai
   tersimpan hanya runtime/bundle, bukan jaminan
   round-trip impor). Studio bisa membuat Link/Modifier; save-back
   default kelas yang sama untuk round-trip Rojo+Lune.
   Renderer menghitung ketiganya `nonRendered` tepat
   sekali tanpa warning.

## Bukti

- `test/pathfinding.test.ts` (35 tes): fixture valid +
  accounting nonRendered + script rute Success; obstacle
  detour mengelilingi dinding deterministik dua kali sama
  persis + EmptyCutoff; jump platform 4 stud perlu
  AgentCanJump (false gagal, AgentCanClimb lolos);
  ClosestNoPath/FailStartNotEmpty/FailFinishNotEmpty/
  ClosestOutOfRange/NoPath awal + parameter invalid
  error; cost modifier Mud dihindari saat mahal dan
  terlarang saat `math.huge`, PassThrough tembus gerbang;
  link Custom/Portal satu arah + biaya inf menutup;
  terrain heightfield step + label Water (huge menutup
  strip yang sama); lifecycle Blocked indeks persis
  tanpa fire sebelum obstacle + recompute detour
  sesudah dinding ada/dihancurkan + Destroy link
  mengubah recompute; regresi Sol4 slab+ceiling,
  terrain ridge, modifier Model, budget platform
  bertumpuk gagal tertutup, link endpoint keluar
  Workspace + cap urutan, pilihan rute link
  murah/mahal + reverse, Path Destroy idempoten +
  Blocked path satu waypoint; regresi Sol5 modifier
  Folder vs Model, overflow biaya finite, strip antar
  pusat sel, koridor clearance, terrain sudut diagonal,
  watch lama dipertahankan, Blocked resume tengah
  segmen padat; regresi Sol6 terrain swept, ceiling
  edge naik, crest, lantai hilang; regresi Sol7 slab
  rendah di atas step + forbidden di bawah kaki
  sepanjang XZ mentah; regresi Dot88 P2-1 forbidden
  PassThrough center-footprint search/LOS/Blocked/
  titik start-finish (non-cross dalam radius boleh,
  cross terblokir, lereng interval vertikal mentah,
  kontras obstacle fisik radius), watcher >30000
  descendant degraded-warn lalu Blocked dinding
  menyeberangi rute, dekorasi noncollidable overlap
  >30000 + dinding tetap Blocked, seamless floor
  replacement lintas chunk tanpa false Blocked lalu
  removal asli fire sekali sesudah dua scan
  konfirmasi (terhitung tick, warn belum
  terkonfirmasi per episode), regresi Dot89 P2
  validasi missing-support resumable berbagi budget
  (path dinding lain fire tick evaluasi pertama,
  path lantai hilang fire tick ke-6 tepat sekali),
  regresi Dot89 P2 swap lantai pada scan konfirmasi
  terakhir tanpa false Blocked lalu removal asli
  fire tepat sekali, regresi Dot89 P3 revalidasi
  blocker resumed berbagi budget tick (belum fire
  tick ke-2, fire tick ke-3), regresi Dot88 P2 insert
  subtree BasePart beranak lantai (termasuk varian
  cap 2048) pada scan konfirmasi terakhir tanpa
  false Blocked lalu removal asli fire sekali, dan
  regresi Dot88 P2 animasi dekorasi noncollidable
  tanpa label tidak men-starve konfirmasi (fire
  tick ke-6 tepat sekali) + flip CanCollide lantai
  pengganti pada scan konfirmasi terakhir tetap
  invalidasi tanpa false Blocked, dan regresi Dot89
  P2 cache klasifikasi ancestor dibagi antar tulis
  geometri (5000 sibling dekorasi satu Model, batch
  500 tulis di tengah konfirmasi, removal lantai
  fire tick ke-6 tepat sekali) + invalidasi Label
  modifier dua arah dan topologi Humanoid masuk/
  modifier Destroy;
  Studio
  create Link/Modifier; save-back Rojo+Lune round-trip
  fixture dibuka lagi Lune (label/ref endpoint persis
  nama+parent/PassThrough).
- Exporter Lune kasus O: Link/Modifier properti authored
  + ref ikut ekspor, service bukan unknown/unsupported;
  semua kasus exporter PASS.
- `npm run proof:pathfinding`: 3/3 assertion PASS
  (fixture Success 16 waypoint dengan dinding, kontrol
  tanpa dinding Success 15, tanpa script error),
  screenshot overview + nowall diinspeksi visual (marker
  neon rute mengelilingi ujung dinding dan menghindari
  region lumpur menuju platform). Benchmark SwiftShader
  median ~1,2–2,3 FPS antar-run (terakhir 1,2), bukan GPU asli; proof working-tree
  symlink node_modules = `build-working-tree-unverified`.
- Full suite + build produksi: lihat CHANGELOG
  (angka diperbarui tiap koreksi).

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
  memeriksa lintasan parabola; jump memakai batas tinggi
  + clearance sederhana, bukan simulasi busur balistik.
  Drop >50 stud ditolak. EmptyCutoff disimpan, tidak
  memengaruhi grid.
- ComputeAsync sinkron: script yang mengandalkan yield
  untuk membatalkan/menunda tidak mendapat jeda; hasil
  dan Status tetap semantik yang sama.
- Blocked memeriksa waypoint + segmen antar waypoint
  (Custom hanya kedatangan), berhenti sesudah fire
  pertama, dan dengan budget per tick + scan geometri
  relevan bertahap deteksi bisa tertunda beberapa tick
  pada scene sangat padat/>30000 descendant; geometri
  yang berubah di tengah scan multi-tick tertangkap
  pada siklus scan berikutnya, bukan seketika;
  missing-support multi-chunk memerlukan dua scan
  konfirmasi stabil, jadi perubahan relevan rute yang
  terus terjadi di setiap scan menunda konfirmasi
  tanpa batas (nonterminal uncertain, warn degraded)
  sampai support stabil hilang/ada selama satu scan
  penuh — deteksi eventual, bukan atomik, tetapi
  lantai pengganti yang masuk di tengah scan
  konfirmasi terakhir tidak lagi false Blocked dan
  animasi dekorasi terbukti tidak relevan tidak
  menunda konfirmasi.
- Paritas Studio PC (bentuk rute, angka biaya/jump
  persis Roblox) dan FPS GPU asli belum diverifikasi;
  gate PC tetap akhir.
