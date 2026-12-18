# Tasks — rbxl-playtest-web

Rencana T01–T13 dalam tahap 0–5. Semua estimasi adalah **estimasi**
hari kerja fokus (1 developer + AI agent), bukan komitmen.

Aturan: satu task = satu branch = satu PR, CI hijau, Dot review
≥ 90/100 (maks 3 loop), approval Rizky, merge commit saja.
Pengecualian terencana: T05+T06 satu PR, T12+T13 satu PR.
PR #1 adalah PR ini (`docs/prd-and-plan`); total rencana sampai PR #12.

Tiap task berhenti di gate-nya: gagal gate = berhenti/putar arah dan
lapor, bukan lanjut membabi buta. Bukti gate (tes/screenshot/angka)
wajib ada di body PR.

## Peta PR

| PR | Task | Branch usulan |
|---|---|---|
| #1 | PRD + tasks + API contract + skema bundle | `docs/prd-and-plan` |
| #2 | T01 | `feat/t01-luau-wasm-wrapper` |
| #3 | T02 | `feat/t02-luau-scheduler` |
| #4 | T03 | `feat/t03-lune-exporter` |
| #5 | T04 | `feat/t04-proxy-renderer` |
| #6 | T05+T06 | `feat/t05-t06-character-aabb` |
| #7 | T07 | `feat/t07-datamodel-instance` |
| #8 | T08 | `feat/t08-world-bridge-remote` |
| #9 | T09 | `feat/t09-dom-hud` |
| #10 | T10 | `feat/t10-prompt-humanoid` |
| #11 | T11 | `feat/t11-greenvillage-e2e` |
| #12 | T12+T13 | `feat/t12-t13-diagnostics-parity` |

## Tahap 0 — Buktikan Luau (go/no-go)

### T01 — Wrapper Luau WASM (`ILuauEngine`) · estimasi 1–2 hari · PR #2

- **Objektif**: Luau asli jalan di browser di balik abstraksi kita.
- **Deliverable**: scaffold Vite+TypeScript, `ILuauEngine` (load chunk,
  panggil host function JS dari Luau, simpan + panggil callback Luau
  dari JS, isolasi error), catatan perbandingan paket.
- **Gate**: (a) lisensi `luau-web` vs `@luau-rs/luau` dicek dan
  tercatat sebelum adopsi — yang lisensinya tak jelas gugur;
  (b) sintaks Luau typed (`type`, `+=`, backtick, `continue`) jalan;
  (c) host function + callback dua arah terbukti tes; (d) error script
  terisolasi masuk Output, tab tidak mati; (e) ukuran bundle tercatat.
  Wasmoon/Fengari tidak dipakai.

### T02 — Scheduler + signal murni Luau · estimasi 2–3 hari · PR #3

- **Objektif**: seluruh permukaan scheduler/signal Tier 1 di
  `docs/API-CONTRACT.md` — `task.wait`/`task.spawn`/`task.defer`/
  `task.delay`, Signal (`Connect`/`Once`/`Fire`/`Wait`/`Disconnect`),
  dan pola `WaitForChild` — di atas scheduler bootstrap murni Luau;
  JS hanya ekspor event mentah. Scope T02 dan daftar Tier 1 harus
  sama persis; tidak ada janji Tier 1 yang ditunda diam-diam ke task
  berikutnya.
- **Deliverable**: modul scheduler Luau + jembatan event JS minimum +
  tes semantik wajib di bawah, dijalankan pada binding WASM terpilih
  (hasil T01).
- **Gate (go/no-go proyek)**: coroutine yield/resume lintas frame
  terbukti stabil, **dan** tes berikut lolos sebagai bukti wajib
  sebelum T03 dibuka: (a) `task.delay` resume setelah jeda yang
  diminta, melintasi beberapa frame; (b) `Once` yang di-`Fire` dua
  kali hanya menjalankan callback satu kali; (c) `Disconnect` sebelum
  `Fire` membuat callback tidak pernah dipanggil; (d) `WaitForChild`
  resume tepat satu kali saat child muncul (tidak dobel bila child
  ditambah/dihapus lagi); (e) satu callback yang error tidak
  menghentikan callback lain pada signal yang sama dan error-nya
  masuk Output. Bila gate gagal, berhenti dan evaluasi build
  Emscripten sendiri dari `luau-lang/luau` sebelum lanjut.

## Tahap 1 — Bundle + render proxy

### T03 — Exporter Lune + skema bundle v1 · estimasi 2 hari · PR #4 · SELESAI (ADR-0004; gate: bundle SpikeGame valid skema+semantik, deterministik byte-identical, 6 fixture semantik-negatif ditolak, warning cut-list tercatat; Lune diverifikasi lokal, CI menjalankan skema+validator TS)

- **Objektif**: `.rbxl` hasil Rojo → `playtest-bundle.json` valid
  terhadap `schemas/playtest-bundle.v1.schema.json`.
- **Deliverable**: CLI exporter (rekomendasi PRD §6: tinggal di repo
  ini, menerima path `.rbxl` eksternal), encoder tipe
  (Vector3/CFrame/Color3/UDim2/Enum/Ref), manifest aset lokal +
  placeholder, laporan kompatibilitas (yang tak ter-encode tercatat).
- **Gate**: bundle game kecil (SpikeGame) lolos validasi skema;
  hierarki/property non-default/attributes/tags/source Luau terbawa;
  yang hilang tercatat di laporan, bukan hilang diam-diam. Selain
  skema JSON, exporter wajib **validasi semantik** dan menolak bundle
  (error jelas, menyebut id yang bermasalah) untuk: id instance
  duplikat; siklus parent termasuk self-parent dan `parentId` yang
  menunjuk id tidak ada (dangling); nilai `Ref` yang targetnya tidak
  ada di `instances[]`; dan `scripts[].instanceId` tanpa instance
  target. Tiap kasus punya tes/fixture negatif yang membuktikan
  penolakan, bukan hanya bundle valid yang lolos.

### T04 — Renderer proxy Three.js · estimasi 2–3 hari · PR #5 · SELESAI lokal (ADR-0005, 58/58 tes, screenshot gate lulus; menunggu review/merge)

- **Objektif**: render bundle sebagai proxy visual akurat layout.
  Three.js di-pin `three@0.187.0`, import map/ES module,
  `WebGLRenderer` default; rujuk https://threejs.org/docs/llms.txt
  sebelum menulis kode (aturan `AGENTS.md`, hindari pola r128/global
  `THREE`).
- **Deliverable**: loader bundle, Part Block/Ball/Cylinder/Wedge/
  CornerWedge (fallback box untuk kelas lain + warning), material
  proxy warna flat/prosedural sederhana, lighting dasar + shadow,
  sky gradient, terrain proxy, placeholder aset berwarna.
- **Gate**: screenshot berdampingan referensi (rustudio/Studio):
  part + 1 mesh lokal + 5 material + terrain proxy dasar terlihat;
  semua instance terhitung, yang tak didukung jadi warning tercatat.

## Tahap 2 — Karakter + tabrakan

### T05+T06 — Karakter + AABB · estimasi 3,5–4 hari · PR #6 · SELESAI lokal (ADR-0006, 84/84 tes, screenshot avatar + FPS headless SwiftShader 3,2–5,4 tercatat jujur; menunggu review/merge)

- **Objektif**: spawn dan jalan di map tanpa tembus.
- **Deliverable**: avatar blok prosedural, kamera third-person
  (drag/zoom, anti-tembus dinding), gerak WASD + lompat dengan
  konstanta Roblox (Gravity 196.2, WalkSpeed 16, JumpHeight 7.2),
  collider AABB statis menghormati `CanCollide`, SpawnLocation
  (Enabled+Neutral) + respawn jatuh.
- **Gate**: rangkaian bukti spawn → jalan → lompat naik pad →
  tabrakan dinding tidak tembus → kamera tidak masuk dinding;
  FPS tercatat di mesin biasa. Titik lemah AABB (tangga/slope/
  berotasi) dicatat jujur di PR untuk bahan ADR Rapier bila perlu.

## Tahap 3 — Logika game jalan

### T07 — DataModel/Instance/require · estimasi 2–3 hari · PR #7 · SELESAI lokal (ADR-0007, 102/102 tes, screenshot panel demo; branch `feat/t07-datamodel-shim` nama Gemini, bukan `feat/t07-datamodel-instance` di peta PR; menunggu review/merge)

- **Objektif**: Instance tree hidup di Luau.
- **Deliverable**: Instance userdata/proxy per id stabil
  (`__index`/`__newindex`), property generik berskema, Attributes/Tags,
  services dasar, `require` ModuleScript dengan cache per konteks,
  konteks server/client terpisah satu proses.
- **Gate**: script tes Luau membaca/menulis property, menunggu
  `WaitForChild`, require modul dua kali = instance sama per konteks;
  akses API di luar kontrak memicu telemetry Tier 3, bukan diam.

### T08 — Math/world bridge + RemoteEvent loopback · estimasi 2–3 hari · PR #8

- **Objektif**: datatype + jembatan server↔client.
- **Deliverable**: Vector3/CFrame/Color3/UDim2/Enum, Players/
  LocalPlayer/Character/Humanoid dasar, RemoteEvent/RemoteFunction
  loopback, TweenService dasar, property dirty → renderer sekali
  per frame.
- **Gate**: alur prompt/sentuh → server ubah skor → RemoteEvent →
  client terima, terbukti tes + demo; tidak ada jalur state selain
  RemoteEvent antara konteks.

### T09 — HUD DOM overlay · estimasi 2 hari · PR #9

- **Objektif**: ScreenGui tampil dan berubah dari Luau.
- **Deliverable**: pemetaan Frame/TextLabel/TextButton/ImageLabel
  (aset lokal/placeholder), UDim2 scale+offset, AnchorPoint, UICorner,
  UIStroke, UIPadding, UIListLayout/UIGridLayout dasar, ZIndex/
  DisplayOrder; BillboardGui/SurfaceGui sebagai label HTML proyeksi
  sederhana.
- **Gate**: HUD "Skor: 0" terbaca dan berubah dari Luau (0→10) di
  screenshot desktop + mobile; klik tombol GUI sampai ke Luau.

### T10 — ProximityPrompt + Humanoid MoveTo · estimasi 1,5–2 hari · PR #10

- **Objektif**: interaksi quest/NPC dasar.
- **Deliverable**: ProximityPrompt (jarak 10, tombol E, hold duration,
  UI HTML, event `Triggered` ke Luau), `Touched` dasar, Humanoid
  `MoveTo` garis lurus + `MoveToFinished` (tanpa navmesh).
- **Gate**: prompt muncul dalam jarak dan hilang di luar; tekan E
  memicu Luau; NPC MoveTo sampai tujuan datar dan event selesai fire.

## Tahap 4 — Game nyata

### T11 — GreenVillage E2E · estimasi 2–3 hari · PR #11

- **Prasyarat**: audit API script GreenVillage/Desa Hijau yang
  sebenarnya (sumber patch menyebut Terrain, SurfaceGui,
  BillboardGui, ProximityPrompt, RemoteEvent, sebagian
  Raycast/Pathfinding/DataStore) dan penyesuaian tier di
  `docs/API-CONTRACT.md` lewat PR docs bila perlu. Daftar Tier 1
  **belum final** sebelum audit ini.
- **Objektif**: satu skenario quest GreenVillage penuh start–finish
  di player, tanpa modifikasi script.
- **Deliverable**: terrain proxy GreenVillage, label Billboard/
  SurfaceGui yang dibutuhkan skenario, perbaikan shim hasil audit.
- **Gate**: skenario selesai end-to-end dengan bukti
  screenshot/video + daftar gap fidelity tertulis (bukan klaim
  paritas). Missing API Telemetry selama skenario dinilai dampaknya:
  API hilang yang **mempengaruhi hasil quest** (skor, progres, dialog,
  kemenangan, atau state yang dibaca script) **menggagalkan gate** —
  harus diperbaiki/dinaikkan tier-nya, bukan ditunda. Hanya gap
  kosmetik (visual/audio tanpa efek ke logika) yang boleh ditunda,
  dan itu pun tercatat eksplisit sebagai pekerjaan lanjutan.

## Tahap 5 — Loop cepat + parity

### T12+T13 — Diagnostik, hot-reload, parity · estimasi 3–4 hari · PR #12

- **Objektif**: loop iterasi agent yang cepat dan jujur.
- **Deliverable**: panel Output + Missing API Telemetry terbaca agent
  (JSON), hot-reload bundle/script tanpa restart penuh, reset play
  bersih, laporan kompatibilitas per bundle.
- **Gate**: edit-build-lihat < 15 detik terukur; skenario T11 yang
  sama lolos di Studio PC tanpa modifikasi manual; reset tidak
  menyisakan state bocor antar-run.

## Lanjutan fidelitas

### Slice21 — PathfindingService lokal (ADR-0058)

- **Pathfinding**: CreatePath agent params
  (radius/height/canJump/canClimb/spacing/Costs) +
  ComputeAsync nav grid 2,5D deterministik dari collision
  AABB Workspace + terrain heightfield, waypoint
  Walk/Jump/Custom + label, status
  Success/ClosestNoPath/ClosestOutOfRange/
  FailStartNotEmpty/FailFinishNotEmpty/NoPath,
  PathfindingLink/Modifier label-biaya-PassThrough,
  Blocked berkala, cap grid/pindai/link/watch.
- **Bukti**: 35 tes `pathfinding` (obstacle/jump/
  blocked-unreachable/cost/link/terrain/lifecycle/
  regresi Sol4/Sol5/Sol6/Sol7/Dot88 P2-1 forbidden
  center-footprint (non-cross/cross/lereng mentah) +
  watcher >30000 descendant + dekorasi overlap
  >30000 + seamless floor replacement lintas chunk +
  Dot89 validasi missing-support resumable/fairness/
  swap konfirmasi terakhir + revalidasi blocker
  berbagi budget + Dot88 insert subtree BasePart
  beranak lantai cap konservatif + animasi dekorasi
  tidak relevan tidak men-starve/flip CanCollide
  tetap invalidasi + Dot89 cache klasifikasi ancestor
  sibling banyak/invalidasi modifier-Humanoid/
  Studio/save-back) + exporter Lune
  kasus O +
  `npm run proof:pathfinding` 3/3 assertion, screenshot
  marker rute diinspeksi visual.
- **Belum diverifikasi**: paritas Studio PC (navmesh
  asli) dan FPS GPU asli.

### Slice20 — Mover lokal (ADR-0057)

- **Mover**: BodyVelocity/BodyForce/BodyGyro/BodyPosition
  (legacy BodyMover, parent BasePart, P/D per sumbu) +
  AlignPosition/AlignOrientation/LinearVelocity/
  AngularVelocity (Constraint modern, servo impuls
  Responsiveness/MaxVelocity/MaxForce, reaction) masuk
  solver deterministik ADR-0053 yang sama — accounting/
  warning/cap 1024, lifecycle reparent/destroy/anchored,
  karakter ditolak.
- **Bukti**: 16 tes `movers` (termasuk PerAxis authored
  MaxAxesForce/MaxPlanarAxesForce per basis dan
  PrimaryAxisOnly setengah putaran persis) + end-to-end Luau,
  exporter Lune kasus N, round-trip save-back Rojo+Lune,
  dan `npm run proof:movers` 7/7 assertion dengan kontrol
  modern Enabled=false + legacy gaya dinolkan (legacy
  tanpa Enabled), screenshot diinspeksi visual.
- **Belum diverifikasi**: paritas Studio PC dan FPS GPU asli.

### Slice19 — Fire/Smoke/Sparkles preset lokal (ADR-0056)

- **Preset klasik**: Fire (Color/SecondaryColor dua lapis,
  Heat, Size), Smoke (Color/Opacity/RiseVelocity/Size), dan
  Sparkles (SparkleColor + alias Color) dirender mesin
  partikel ADR-0049 yang sama — jangkar part/attachment/
  PrimaryPart, Enabled/TimeScale lifecycle, reparent/Destroy
  membersihkan, RNG deterministik + capture 1,5 detik, cap
  tier hanya mengurangi jumlah (siluet tetap), sprite
  prosedural lokal tanpa aset cloud.
- **Bukti**: 10 tes `fire-smoke-sparkles` termasuk end-to-end
  Luau + 2 tes regresi save-back alias Sparkles
  (legacy-only/dual konflik), exporter Lune kasus G
  diperluas, round-trip save-back Rojo+Lune, dan
  `npm run proof:fire-smoke-sparkles` assertion piksel
  dengan kontrol authored Enabled=false muat terpisah per
  preset (bukan live-disable decay; decay live = tes unit).
- **Belum diverifikasi**: paritas Studio PC dan FPS GPU asli.

### Slice12 — ParticleEmitter/Beam/Trail (ADR-0049)

- **Efek visual**: registry renderer dengan jangkar
  part/attachment/PrimaryPart, simulasi partikel fixed-step RNG
  deterministik, capture maju sekali 1,5 detik, Beam Bezier,
  riwayat Trail dari gerak dirty/simulasi, cap per tier, dan
  dirty lifecycle per properti. `Emit()` nyata dan tidak dobel
  replikasi.
- **Bukti**: 10 tes `particles-beams` termasuk end-to-end Luau,
  exporter Lune kasus G, round-trip save-back Rojo+Lune, dan
  `npm run proof:particles-beams` 7/7 assertion piksel dengan
  kontrol Enabled=false per efek. Benchmark SwiftShader median
  2,0 FPS (render saja, bukan GPU asli).
- **Belum diverifikasi**: paritas Studio PC, FPS GPU asli,
  flipbook, texture cloud, efek attachment karakter player.

### Slice11 — SpotLight/SurfaceLight dan rig NPC runtime (ADR-0048)

- **Lampu lokal**: tes Luau/renderer mencakup dirty per properti,
  arah Face/Angle, cap bersama PointLight dan shadow bertier.
  Exporter Lune dan round-trip Rojo/Lune menguji properti lampu
  terarah. `npm run proof:lights-npc` memeriksa pencahayaan dan
  bayangan lewat kontrol piksel pada fixture malam.
- **NPC runtime**: tes membuat R6 dengan `Instance.new` dan R15
  lewat `Clone`; masing-masing menuntaskan tiga waypoint `MoveTo`,
  tanpa proxy anggota dobel dan dengan pose jalan lalu idle.
  Anchor Torso/UpperTorso yang di-Destroy menjadi lubang mesh dan
  rig mengikuti offset+rotasi proxy hidup (HRP/anggota lain),
  terbukti unit R15 dan end-to-end Torso hancur di tengah rute.
  NPC di fixture piksel adalah authored; coverage runtime berasal
  dari tes Luau → WorldBridge → scene. Accessory baru masih proxy.
- **Belum diverifikasi**: paritas Studio PC dan FPS GPU asli.
  Benchmark proof menggunakan SwiftShader.
