# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Slice123: `ROPLAY_PROOF_GPU=1` memilih ANGLE GL/EGL untuk
  `proof:tugas` dan `proof:checkpoint`. Checkpoint GPU mencatat
  renderer WebGL dan menolak renderer software/tak terbaca atau
  backing selain 960x640. Default VM tetap sama. `--desa-quest`
  bisa membuka kembali `! Tugas` lewat klik asli untuk membaca
  progres awal tanpa mengubah baseline gerak. Jika evaluasi CDP
  timeout sementara dan socket masih terbuka, polling `! Tugas`
  berlanjut dengan tenggat yang sama. Snapshot tanpa telemetri
  gerak tetap ditolak.
  Bundle Desa ter-pin (9630 instance), Chrome 159 headless di
  laptop RTX 2050: MAIN, 0/15, WASD ke Berry7 dan E (dispatch
  0 -> 1) berhasil tanpa teleport. **Gagal `carry-not-visible`**:
  `CarryDot` aktif tetapi `BerryHUD` tetap `display:none`.
  Jalan ke NPC dan feed belum diuji; bukan bukti paritas
  Studio, sentuh, atau performa HP.

- Slice122: orchestration CLI checkpoint diekstrak ke
  `runCheckpointOrchestration` + tes injeksi permanen (P3),
  `walkToTargetStep` reuse steering walk-to-prompt, dan
  checkpoint `--desa-quest`: verifikasi MAIN hilang setelah
  klik, pulsa WASD dengan bukti gerak bertahap ke prompt berry
  -> E (CarryDot terlihat) -> jalan ke NPC kelinci -> feed
  (CarryDot mati, ProgressBar terlihat, counter 0/15 -> 1/15).
  Pulsa diperpendek dekat target agar tidak overshoot. Polling
  readiness gagal cepat jika socket CDP mati atau evaluate
  gagal berulang. Bukti jalan quest kini dari langkah manual
  controller (`checkpointState` WorldBridge), bukan delta posisi
  saja; pulsa sadar latensi release, klik MAIN press+release
  tanpa menunggu ACK di tengah dan menunggu animasi sim, dan
  satu error compile `dh-awanserver` pada bundle Desa ter-pin
  persis (ADR-0012) dilaporkan eksplisit, error lain tetap
  gagal. Kontinuitas quest kini quest-wide: baseline counter
  teleport/respawn dari spawn (tidak di-reseed tiap leg) plus
  kontinuitas posisi tanpa WASD menyeberangi prompt/carry/feed,
  motion tak tersedia gagal tertutup. Belum diverifikasi pada
  Desa asli; bukan bukti befriend 15x atau paritas Studio/GPU/sentuh.

- Slice121: checkpoint `--walk-to-prompt` — jalan WASD asli
  (steering relatif yaw kamera, lompat saat macet, strafe cari
  LOS) menuju prompt Enabled terdekat dari census (kini membawa
  `position`), tanpa teleport; pass mensyaratkan dispatch naik
  (`requireTriggered`). Terbukti bundle asli: Ragunan
  26,3 stud -> StampPost Pintu Utara dispatch 0->1, TMII
  175,9 stud -> ShopPrompt dispatch 0->1 (SwiftShader; bukan
  bukti paritas Studio/GPU/sentuh).

- Slice120: satu deadline bersama per cold run `proof:tugas`
  (DevTools+CDP+poll fixture berbagi budget, bukan 3x timeout),
  regression test batas deadline/timeout env (Astra P3).
- Slice119: `proof:tugas` Chromium lebih ringan di VM beban tinggi
  (flag tanpa dbus/component-update/sync, `tools/chromium-args.mjs`),
  timeout DevTools via `ROPLAY_PROOF_TIMEOUT_MS`, retry sekali saat
  DevTools timeout, poll fixture ikut budget (default 180 dtk). Tanpa perubahan runtime.
- Slice118: regresi browser Tugas Gate71 (`npm run proof:tugas`) —
  klik mouse CDP asli pill Tugas expand kartu, toggle Tugas: Buka
  membuka panel checklist 8 rumah, Kecilkan mengembalikan pill, 2 cold run dengan state HUD
  identik. Fixture 20 instance; bukan bukti bundle Gate71 penuh, MAIN,
  paritas Studio, GPU, atau sentuh. Plus launcher lokal
  `npm run play:local -- <playtest-bundle.json>` (validasi fail-closed,
  bind 127.0.0.1 saja, `--check`/`--port`).
- Slice117: Desa golden-quest checkpoint kini mensyaratkan outcome
  gameplay, bukan hanya dispatch prompt: BerryGameHUD CarryDot
  tersembunyi sebelum E dan terlihat sesudah E (judge
  `quest-outcome`, 57 tes judge). Belum membuktikan quest
  selesai/reward penuh, paritas Studio, atau GPU/touch.

- Slice108: `npm run mutation:checkpoint` mengaudit satu mutan per run
  Vitest dan memverifikasi pemulihan byte asli. Fixture prompt satu-fase
  menutup tiga survivor pada walk baseline, walk stop, dan landed, serta
  mengunci jump polling (7/7 mutan tertangkap). Lihat
  [log dan workflow checkpoint bundle](docs/slice108-mutation-log.md).
  Tanpa perubahan runtime; Studio/GPU/publish tetap HOLD.

### Fixed

- Slice124: `--desa-quest` membedakan pickup dari visibilitas
  `BerryHUD`. Pada ekspor Desa ter-pin, `DH_TitleHudCleaner`
  terus menemukan judul yang tersembunyi sesudah MAIN.
  Checkpoint memeriksa event `Quest berry` baru, status lokal dot
  dan bar, serta counter tugas. HUD tetap dilaporkan tersembunyi.
  Chrome 159, RTX 2050, 960x640: MAIN -> WASD ke Berry7 -> E
  (dispatch 0 -> 1) -> WASD ke NPC -> feed 0/15 -> 1/15 berhasil
  tanpa teleport atau respawn. Satu error compile `dh-awanserver`
  yang dikenal tetap tercatat. Tidak ada perubahan runtime atau
  klaim paritas Studio. [Bukti dan batasan](docs/slice124-desa-quest.md).

- Slice112: error callback dengan `__tostring` yang gagal tidak lagi
  memutus step scheduler. Handler raw berikutnya, defer, dan timer tetap
  berjalan sesuai urutan. Error callback tetap hanya masuk Output;
  pesan biasa tidak berubah, dan format yang gagal memakai fallback
  seperti `error Luau (table)`.
- Slice111: `require(ModuleScript)` tidak lagi macet ketika modul yang
  sempat yield melempar objek dengan `__tostring` yang gagal. Pemanggil
  awal dan pemanggil yang menunggu menerima pesan fallback; pemanggilan
  berikutnya bisa menjalankan ulang modul. Pesan error biasa tetap sama.
- Slice110: `scriptErrors()` kini mencatat error tak tertangani dari
  entry script bundle di server dan client, termasuk setelah `task.wait()`.
  Fase `compile` dan `runtime` dibedakan; LocalScript clone tetap menunjuk
  ID source bundle dan tiap kegagalan muncul sekali di Output. Error yang
  ditangani `pcall` dan `warn()` tidak dihitung. Error pada callback terpisah
  `task.spawn` atau Signal tetap hanya di Output. Reporter runtime tetap
  privat; wrapper entry hanya menjalankan fungsi source yang terikat dan
  tidak bisa dipanggil ulang lewat frame debug. Penggantian `tostring`
  global tidak menghilangkan diagnostik; jika format gagal, pesan fallback
  tetap string. Studio/GPU/touch/publish tetap HOLD.
- Slice109: log mutation batch memisahkan tes lulus, gagal, dan total,
  serta menolak laporan Vitest yang inkonsisten. Kedua fixture lulus
  [checkpoint Chromium headless](docs/slice109-bundle-workflow.md);
  Studio/GPU/publish tetap HOLD.
- Slice107: regresi checkpoint prompt — dispatch `stamp` untuk target
  `stamp-2` wajib `failed`; dispatch tepat `stamp-2` tetap `triggered`.
  Audit runner mengunci riwayat sebelum input, error `keyUp` setelah hold
  berhasil, dan sensus sesudah yang hilang. Lima survivor ditutup
  (7/7 mutan tertangkap; lihat [log](docs/slice107-mutation-log.md)).
  Test-only, bukan bukti Studio/GPU/publish (HOLD).
- Slice106: regresi checkpoint runner — dispatch naik untuk `p2`
  saat target `p1` tetap `failed`; dispatch `p1` menjadi `triggered`.
  Audit mutasi juga mengunci ID sibling bersuffix, sensus invalid di jalur
  `triggered`, dan rollback counter ke nonzero. Empat survivor ditutup
  (6/6 mutan tertangkap; lihat [log](docs/slice106-mutation-log.md)).
  Test-only, bukan bukti Studio/GPU/publish (HOLD).
- Slice105: batch audit mutasi checkpoint runner/judge
  (61 mutan, 2 file tes) — regresi untuk batas eksklusif
  `dxz > 2` / `peak > baseY + 1`, spawn non-fallback dan
  kanal script error; riwayat prompt, snapshot/dispatch
  sesudah input, polling dan transisi walk/jump; serta
  pemetaan tombol CDP dan hold pecahan/non-finite. Whitelist
  verdict sudah terkunci. Setelah regresi, 60/61 mutan
  tertangkap (sebelumnya 9/61); penghapusan floor `holdMsFor`
  ekuivalen. Test-only, bukan bukti Studio/GPU/publish (HOLD).
- Slice104: batch konsolidasi audit mutasi checkpoint
  judge (18 mutan, 2 file tes) — dua survivor nyata
  ditutup: `afterVisibleCount > visibleCount`
  (snapshot sebelum/sesudah tertukar; fixture dua arah
  triggered/failed) dan batas F-key `keyEventFor`
  (F12 sah, F13/F0 fallback E). Floor `holdMsFor`
  terbukti ekuivalen (margin 600 > floor 300), bukan
  gap. Test-only, bukan bukti Studio/GPU/publish
  (HOLD).
- Slice103: tes regresi batas `afterVisibleCount`
  `promptVerdict` — fixture total=3/enabled=1,
  after=1 `triggered`, after=2/3 `failed`, mengunci
  mutasi `> census.enabled` menjadi `> census.total`
  (P3 Dot+Astra slice102). Test-only, bukan bukti
  Studio/GPU/publish (HOLD).
- Slice102: `promptVerdict` konsistensi antar-kanal
  fail-closed — `afterVisibleCount > census.enabled`
  (snapshot sesudah yang sama), counter dispatch turun
  (reset/rusak bukan bukti none-visible), dan
  `sawVisible` non-boolean kini `failed`.
  `visibleCount` snapshot-sebelum sengaja tidak dibatasi
  census sesudah. Bukan bukti Studio/GPU/publish (HOLD).
- Slice101: tes regresi delta dispatch baseline
  nonzero `promptVerdict` — 7->7 dan 7->6 wajib
  `failed`, 7->8 `triggered`, mengunci mutasi
  `after > before` menjadi `after > 0`/`>=`/`!==`
  (catatan Astra slice100). Test-only, bukan bukti
  Studio/GPU/publish (HOLD).
- Slice100: tes regresi identitas strict
  `promptVerdict` — lastDispatched beda tipe yang
  longgar-sama (`1`/`0`/`true`/`new String('p1')`
  vs target string) wajib `failed`, mengunci mutasi
  `===` -> `==` (catatan Astra slice99). Test-only,
  bukan bukti Studio/GPU/publish (HOLD).
- Slice99: `promptVerdict` identitas prompt wajib
  string non-kosong yang cocok — targetId `''`/0/true
  dengan lastDispatched sama tidak lagi `triggered`;
  tes isolasi tiap kanal hitungan rusak sendirian
  (NaN/pecahan/negatif/Infinity/string/undefined,
  P3 Astra slice98). Bukan bukti Studio/GPU/publish
  (HOLD).
- Slice98: `promptVerdict` kini memvalidasi semua
  kanal hitungan (sensus, visibleCount,
  afterVisibleCount, dispatchesBefore/After) sebagai
  integer >= 0 — dispatches string terkoersi tidak
  lagi jadi `triggered`, visibleCount NaN tidak lagi
  jatuh ke `none-visible`, sensus pecahan `failed`.
  Bukan bukti Studio/GPU/publish (HOLD).
- Slice97: tes regresi Infinity/-Infinity pada dxz
  walk dan peak/baseY jump checkpoint (P3 Astra
  slice96) — telemetry tak hingga fail-closed,
  bukan bukti displacement/lompatan.

- Slice96: telemetry checkpoint rusak kini fail
  eksplisit — `checkpointPass` tidak lagi throw pada
  kanal null/hilang dan tidak lolos via koersi string
  (`dxz:'3'`), NaN, atau truthy non-boolean
  (`air:'yes'`, `grounded:1`); sensus prompt
  NaN/negatif/`enabled>total`/Infinity adalah
  `failed`, bukan `none-visible`.
- Slice95: gap checkpoint runner — keyUp kini wajib
  terkirim (`pressKey` try/finally) untuk prompt,
  walk KeyW, dan jump Space walau sleep/polling di
  tengah hold melempar; sebelumnya tombol nyangkut
  menekan terus dan mengontaminasi langkah berikut.
  `checkpointPass` whitelist verdict prompt
  (`triggered`/`none-visible` saja; verdict
  hilang/asing dari telemetry rusak bukan pass).
  Regresi injeksi di `test/checkpoint-runner.test.ts`.
  Bukan bukti Studio/GPU/publish (HOLD).

### Added

- Slice94: tutup 2 P3 Astra R2 slice93/#166
  (test-only, `test/checkpoint-runner.test.ts`):
  fixture walk->jump kini membedakan snapshot landed
  waitFor (y=8, scriptErrors=0) dari polling jump
  terakhir (y=9, scriptErrors=3), dan timeout
  waitFor multi-snapshot meng-assert error membawa
  snapshot paling akhir, bukan yang pertama. Bukan
  bukti Studio/GPU/publish (HOLD).

- Slice93: tutup P3 orchestration slice92/#165 —
  logika runner checkpoint (tracker observasi prompt,
  waitFor, attemptPrompt, baseline walk, judge akhir)
  diekstrak ke `tools/checkpoint-runner.mjs` dengan
  dependensi terinjeksi, perilaku identik;
  `test/checkpoint-runner.test.ts` mengunci observasi
  intermediate waitFor (pernah terlihat tidak berakhir
  none-visible), scriptErrorsAfter dari snapshot
  sesudah percobaan, dan teleport prompt tidak
  terhitung displacement WASD. Bukan bukti
  Studio/GPU/publish (HOLD).

- Slice91: tutup 2 P3 proof-gap slice90/#163 di
  `test/large-bundle-transfer.test.ts` (test-only):
  payload unicode oversize kini pola bervariasi per
  posisi dan dibandingkan identik byte-per-byte di
  client (bukan length+first/last), dan escape-child
  remove/reparent dipaksa straddle batas 200
  (indeks 0 vs 201) sebelum apply. Checkpoint
  gameplay bundle asli tetap bukti slice90; bukan
  bukti Studio/GPU/publish (HOLD).

- Slice89: bukti browser first-action
  (`npm run proof:first-action`): fixture slice88 di
  Chromium asli, klik mouse CDP (hit-test browser
  sungguhan) -> `READY 1`, klik di luar tombol diam,
  klik kedua -> `READY 2`, reload halaman -> `READY 0`,
  tanpa error fixture tertangkap (bukan semua
  runtime). Menutup UNVERIFIED browser
  hit-test/dispatch/reload slice88 untuk fixture
  sintetis; bukan bukti paritas Studio/GPU/sentuh/
  game asli, kolom Studio tetap UNVERIFIED.

- Slice88: probe first-action offline
  (`test/first-action.test.ts` + fixture generator
  `tools/fixtures/make-first-action-fixture.mjs` +
  checklist `proofs/first-action/README.md`): bundle
  sintetis ScreenGui/TextButton/counter/LocalScript
  membuktikan jalur komponen fake-DOM (dispatch `click`
  langsung pada `FakeElement`, tanpa browser) ->
  `Activated` Luau asli -> teks+warna counter
  (`READY 0/1/2`, dispatch di luar tombol diam, konteks
  fresh reset ke `READY 0` — bukan reload browser).
  Bukan bukti paritas Desa/Studio/GPU; browser
  hit-test/dispatch/reload dan kolom Studio checklist
  tetap UNVERIFIED.

### Fixed

- Slice87: nama resmi `GuiService.ReducedMotionEnabled`
  (pakai d) diekspos; `ReduceMotionEnabled` slice84
  dipertahankan sebagai alias legacy eksplisit
  semantik identik (selalu false read-only lokal,
  tulis ditolak, authored kedua nama dibuang).

### Added

- Slice86: `GuiService.PreferredTransparency`
  selalu 1 read-only lokal (preferensi
  transparansi latar pengguna tidak tersedia
  di host web; tulis ditolak, authored
  dibuang saat hidrasi).

### Fixed

- Regresi CAS TouchRotate (P3 Dot PR138): fixture
  unbind tombol CAS dari callback UIS TouchRotate
  Begin membuktikan guard terminal Rotate terpisah
  dari Pinch — Cancel UIS tepat sekali tanpa fase
  GuiObject Rotate (Cancel tanpa Begin tidak
  terbit), gesture Rotate CAS berikutnya normal.

- Tes TouchRotate crossing batas -pi/pi pertama tepat
  pada terminal End/Cancel dua arah (P3 Dot PR134):
  velocity terminal ternormalisasi dan fase terminal
  tepat sekali terpin fixture.
- TouchRotate velocity dinormalisasi antar-sampel
  (Dot PR134 R1): melewati batas -pi/pi tidak lagi
  memberi velocity semu -+2pi/dt berlawanan arah,
  di Change maupun terminal End/Cancel.

### Added

- Slice85 GuiService.PreferredTextSize: selalu
  Enum.PreferredTextSize.Medium read-only lokal
  (preferensi ukuran teks pengguna tidak tersedia
  di host web); tulis ditolak sebelum mutasi
  tanpa sinyal, nilai authored dibuang saat
  hidrasi.
- Slice84 GuiService.ReduceMotionEnabled: selalu
  false read-only lokal (preferensi reduce-motion
  pengguna tidak tersedia di host web); tulis
  ditolak sebelum mutasi tanpa sinyal, nilai
  authored dibuang saat hidrasi.
- Slice83 GuiService.MenuIsOpen: selalu false
  read-only lokal (menu Roblox tidak dirender
  host); tulis ditolak sebelum mutasi tanpa
  sinyal. Pin fixture authored TopbarInset
  nonzero + MenuIsOpen true dibuang saat
  hidrasi (P3 Dot PR155).
- Slice82 GuiService.TopbarInset: Rect nol
  read-only lokal (topbar Roblox tidak dirender
  host, konsisten GetGuiInset nol); tulis
  ditolak sebelum mutasi tanpa sinyal, nilai
  authored dibuang saat hidrasi.
- Slice81 GuiService:IsTenFootInterface():
  selalu false lokal (host web bukan konsol/TV).
  Pin cap RegisterGetCore (P3 Dot PR153):
  saturasi 32, nama ke-33 ditolak, ganti di cap
  boleh, lepas satu slot lalu nama baru memakai
  slot bebas, penuh lagi sesudahnya.
- Slice80 StarterGui:RegisterSetCore/
  RegisterGetCore(name, callback): handler kustom
  per nama menang atas kunci bawaan slice75,
  error handler merambat tanpa mutasi state
  bawaan, callback nil melepas registrasi,
  registrasi ulang menggantikan, registry cap 32
  per arah. Pin oracle diagonal lingkaran slice79
  (P3 Dot PR152): sudut 3-4-5 tepat inklusif,
  dx=dy=4 radius 5 absen Euclidean.
- Slice79 PlayerGui:GetGuiObjectsInCircle(x, y,
  radius): region efektif GuiObject (kotak Absolute
  diiris clip ancestor termasuk implisit
  UIPageLayout) beririsan lingkaran, tepi inklusif,
  rantai Visible/Enabled, urutan sama slice78;
  radius number finite >= 0. Query slice78
  direfaktor ke region efektif yang sama.
- Slice78 PlayerGui:GetGuiObjectsAtPosition(x, y):
  turunan GuiObject yang kotak Absolute-nya memuat
  titik (kiri/atas inklusif, kanan/bawah
  eksklusif), rantai Visible + LayerCollector
  Enabled, titik di dalam region clip ancestor
  termasuk clip implisit container UIPageLayout
  meski ClipsDescendants=false (halaman tersembunyi
  tidak ter-query, Dot PR151 R1);
  urutan lokal ZIndex menurun lalu kedalaman
  menurun tie-break id; argumen number finite.
  Pin P3 Dot PR150: nilai baca PlayerGui authored
  TopbarTransparency valid dipertahankan, invalid
  jatuh ke default 0; nilai runtime sesudah
  assignment 0.5/1 dibaca langsung (Dot PR151).
- Slice77 StarterGui.ShowDevelopmentGui (default
  true) + PlayerGui.TopbarTransparency (default
  0, number finite 0..1 ditolak sebelum mutasi
  bila di luar rentang/non-finite, pilihan lokal);
  state lokal, dev GUI/topbar Roblox tidak
  dirender host; hidrasi authored memvalidasi
  keduanya (non-boolean / di luar rentang jatuh
  ke default).
- Slice76 StarterGui.ResetPlayerGuiOnSpawn (default
  true; false menahan re-clone PlayerGui saat
  respawn, mengalahkan ScreenGui.ResetOnSpawn) +
  StarterGui/PlayerGui.ScreenOrientation
  Enum.ScreenOrientation (LandscapeLeft0
  LandscapeRight1 LandscapeSensor2 Portrait3
  Sensor4, default LandscapeSensor, PlayerGui
  awal dari StarterGui authored; state lokal,
  host tidak memutar layar; enum salah jenis
  ditolak sebelum mutasi; hidrasi authored
  memvalidasi keduanya — Reset non-boolean dan
  ScreenOrientation enum salah jenis/nama tak
  dikenal jatuh ke default). Pin P3 Dot PR148 R2:
  snapshot diagnostik SendNotification privat
  harness (count/order/field terproyeksi, tanpa
  API publik Luau) membuktikan eviksi berlanjut
  tiap overflow dan Callback/field asing absen.

- Slice75 StarterGui:SetCore/GetCore registry lokal
  nyata: kunci boolean dikenal (TopbarEnabled,
  Badges/PointsNotificationsActive,
  AvatarContextMenuEnabled) default true,
  ResetButtonCallback function/BindableEvent
  hidup/false/nil, SendNotification tabel
  Title/Text tervalidasi diagnostik lokal
  terbatas (proyeksi skema cap 32 entri/string
  256, Callback/field asing dibuang, eviksi FIFO
  tertua + telemetry sekali; GetCore nil, tanpa
  render/callback host, Dot PR148 R1);
  Set hanya client, kunci tak dikenal/nilai
  invalid ditolak sebelum mutasi (pilihan lokal,
  belum terverifikasi Studio).

- Slice74 StarterGui:SetCoreGuiEnabled/
  GetCoreGuiEnabled state lokal nyata per
  CoreGuiType (default true, All menulis tiap tipe
  individual, Get(All) = AND pilihan lokal, Set
  hanya client, validasi enum/boolean sebelum
  mutasi) + CoreGuiChangedSignal sekali per tipe
  berubah (versi per tipe: callback flip dua kali
  tipe belum diumumkan tidak menghidupkan
  notifikasi batch basi); CoreGui Roblox tetap
  tidak dirender
  host. Pin P3 Dot PR146: registry replacement
  saat parent lama masih hidup, Changed/
  property-signal reset SelectionImageObject
  tepat sekali, assignment GuiObject destroyed
  ditolak nilai lama utuh.

- Slice73 GuiService.SelectionImageObject (nil/GuiObject
  hidup, Destroy clear, tanpa render host) + pin P3
  PR145 registry Destroy/rename/replacement.

- Slice72 GuiService:AddSelectionParent/
  RemoveSelectionParent: registry nama->Instance
  membatasi kandidat navigasi seleksi (auto-select
  slice71, geometris slice70, target NextSelection
  eksplisit) ke turunan parent terdaftar hidup;
  registry kosong tanpa batas, nama sama mengganti,
  parent Destroy diabaikan, assign SelectedObject
  eksplisit tidak digate. Tes CAS Sink saat
  SelectedObject nil tidak auto-select (P3 Dot
  PR144).

- Slice71 GuiService.AutoSelectGuiEnabled (default
  true): navigasi DPad/panah pertama tanpa
  SelectedObject memilih kandidat eligible pertama
  urutan baca lokal (AbsolutePosition y lalu x,
  tie-break id; eligibility sama slice70: Selectable
  terlihat ScreenGui Enabled/PlayerGui, irisan
  viewport HUD + clip ancestor), arah pemicu tidak
  memindahkan lebih jauh; false atau
  GuiNavigationEnabled=false tetap nil.

- Slice70 navigasi geometris otomatis: bila
  NextSelection<arah> nil, DPad/panah memilih
  GuiObject Selectable terlihat terdekat searah
  (ScreenGui Enabled di PlayerGui, pusat
  AbsolutePosition/Size, skor lokal utama +
  2*|tegak lurus|, tie-break deterministik).
  Eksplisit menang, eksplisit invalid tanpa
  fallback; gate GuiNavigationEnabled/processed
  slice68-69 tetap. Kandidat fully clipped /
  scrolled-out / fully off-viewport HUD root
  (irisan bounds dengan viewport GUI_VIEWPORT +
  clip ancestor ClipsDescendants/ScrollingFrame/
  CanvasGroup/ViewportFrame/UIPageLayout kosong)
  dilewati walau Visible+Enabled; sebagian
  terlihat (termasuk tepi viewport) tetap
  eligible (Dot PR143 R1+R2 P2).
- Slice69 GuiService.GuiNavigationEnabled (default
  true): gate navigasi DPad/panah slice68 — false =
  arah tidak memindahkan SelectedObject (assign
  eksplisit tetap jalan). Pin P3 Dot PR141: arah
  processed (CAS Sink) dengan tetangga valid tidak
  memindahkan seleksi.
- Slice68 GuiObject NextSelectionUp/Down/Left/
  Right: properti Ref (default nil) target navigasi
  seleksi; tulis hanya nil/GuiObject hidup (lainnya
  error sebelum mutasi, Selectable target tidak wajib
  saat assign). DPad gamepad + panah keyboard pada
  InputBegan tidak processed memindahkan
  GuiService.SelectedObject ke target arah itu bila
  GuiObject hidup Selectable=true dan bukan dirinya
  (Lost/Gained slice67); target nil/non-selectable/
  Destroy/self = seleksi tetap. Urutan sesudah UIS
  InputBegan pilihan lokal; navigasi geometris
  otomatis tanpa NextSelection* belum.
- Slice67 GuiService.SelectedObject +
  GuiObject SelectionGained/SelectionLost:
  `Selectable` default GuiButton=true (GuiObject lain
  false); tulis SelectedObject hanya nil/GuiObject
  hidup Selectable=true (lainnya error sebelum
  mutasi), Lost lama lalu Gained baru tepat sekali
  (urutan lokal, same-value no-op; callback
  Changed/Lost/Gained reentrant yang mengganti
  seleksi lagi menghasilkan transisi committed
  koheren dari announced-state — nilai intermediate
  yang tidak pernah gained focus tanpa pasangan
  event, Dot PR140 R1); Destroy objek
  terpilih atau Selectable=false membersihkan
  seleksi + SelectionLost sekali. Navigasi
  NextSelection* slice68.
- Slice66 GuiButton.Modal: `Modal` + `AutoButtonColor`
  kini milik GuiButton (TextButton + ImageButton;
  sebelumnya `ImageButton.Modal` error).
  `UserInputService.ModalEnabled` read-only terderive
  saat baca: true bila ada GuiButton Modal terlihat
  di ScreenGui Enabled di PlayerGui (rantai Visible/
  Enabled utuh); sinyal Changed/
  GetPropertyChangedSignal + dirty snapshot host
  disinkron saat snapshot input. Host tidak mengunci
  pointer (MouseBehavior Lock*) selama modal terlihat
  kecuali tombol kanan ditahan; state RMB host yang
  sama dinilai saat meminta lock dan rekonsiliasi
  snapshot berubah, lepas RMB/blur melepas lock
  (Dot PR139 R1); grant pointer lock async yang tiba
  sesudah RMB lepas dinilai ulang pada
  pointerlockchange (snapshot + tracker terkini,
  hanya lock milik view) dan dilepas tepat sekali
  (Dot PR139 R2). Billboard/SurfaceGui modal belum.
- Slice65 GuiObject TouchRotate: dua sentuhan yang
  ownership-nya (gate Active saat down) milik
  GuiObject yang sama dan sama-sama bergerak >12px
  dengan sudut berubah >0,1 rad memancarkan
  `TouchRotate({Vector2, Vector2}, rotation,
  velocity, Begin/Change/End/Cancel)` di elemen itu
  (argumen resmi tanpa gameProcessed, posisi urutan
  down), tepat sekali per fase, Change hanya bila
  rotation berubah, urutan lokal UIS dulu lalu
  GuiObject, flag emitted terminal + Destroy purge
  fase GuiObject (cermin slice64). Satu jari elemen
  lain/idle = UIS saja; peserta LongPress Begin
  memblokir; pinch ortogonal boleh Begin pasangan
  sama; peserta rotate tidak TouchTap/TouchSwipe
  GuiObject. Rotate jangkar/>2 jari belum.
- Slice64 GuiObject TouchPinch: dua sentuhan yang
  ownership-nya (gate Active saat down) milik
  GuiObject yang sama dan sama-sama bergerak >12px
  dengan jarak berubah >12px memancarkan
  `TouchPinch({Vector2, Vector2}, scale, velocity,
  Begin/Change/End/Cancel)` di elemen itu (argumen
  resmi tanpa gameProcessed, posisi urutan down),
  tepat sekali per fase, Change hanya bila scale
  berubah, urutan lokal UIS dulu lalu GuiObject.
  Satu jari di elemen lain/idle (Active=false) =
  UIS saja; jari diam + swipe tetap TouchSwipe;
  peserta LongPress Begin tidak diklasifikasikan
  pinch (Dot PR133); peserta pinch tidak
  TouchTap/TouchSwipe GuiObject; TouchRotate
  ortogonal boleh Begin pasangan yang sama, dan
  peserta rotate juga tidak TouchSwipe/TouchTap
  GuiObject (marker owner, Dot PR137 P2)
  (GuiObject TouchRotate menyusul slice65). Move sentuh GUI kini menjalankan
  klasifikasi pinch/rotate pasangan (down tertelan
  DomHud tidak dispatch UIS InputChanged), tombol
  sentuh ContextActionService ikut kandidat +
  terminal pinch/rotate helper yang sama dengan
  dispatch/unbind/cancelAll. Flag emitted menjaga
  pasangan fase (Dot PR136 P2): callback UIS Begin
  yang mengakhiri sentuhan (unbind CAS) = Cancel
  UIS tepat sekali tanpa fase GuiObject; Destroy
  elemen mem-purge fase GuiObject (terminal UIS
  tetap), Active mati sesudah down tidak mencabut
  ownership, sentuhan ketiga membatalkan kandidat.
- Slice63 GuiObject TouchLongPress: sentuhan GUI gate
  Active saat down yang ditahan >=0,5 dtk virtual
  tanpa bergerak >12px per sumbu memancarkan
  `TouchLongPress({Vector2}, Begin/End/Cancel)` di
  GuiObject pemilik ownership (argumen resmi tanpa
  gameProcessed), tepat sekali per fase, urutan lokal
  UIS dulu lalu GuiObject; Frame Active=false diam,
  Destroy sebelum/sesudah Begin mem-purge fase
  GuiObject (terminal UIS tetap). Move sentuh GUI
  kini memperbarui posisi/moved held (down tertelan
  DomHud tidak dispatch UIS InputChanged): seret
  >12px sebelum ambang membatalkan Begin, sesudah
  Begin = Cancel UIS + GuiObject tepat sekali,
  termasuk GUI disembunyikan di tengah tahan (move
  pemilik mengikuti ownership down). Tombol sentuh
  ContextActionService ikut berpasangan: Begin
  processed=true dan End/Cancel (lepas/unbind)
  tepat sekali di UIS + GuiObject tombolnya.
  TouchPinch/TouchRotate GuiObject belum connectable
  (UIS saja, slice61/62).
- Slice62 UserInputService TouchRotate: dua sentuhan
  yang sama-sama bergerak >12px dari titik down dan
  sudut garis antar keduanya berubah >0,1 rad dari
  sudut awal pasangan memulai `TouchRotate({Vector2,
  Vector2}, rotation, velocity, Begin/Change/End/
  Cancel, gameProcessedEvent)` tepat sekali per fase
  terminal (ambang lokal; rotation = delta sudut
  ternormalisasi (-pi, pi] radian, velocity =
  perubahan rotation per detik virtual, posisi urutan
  down). Pinch dan rotate boleh Begin untuk pasangan
  yang sama (gesture ortogonal, kandidat terpisah);
  jari diam + jari lain swipe tetap TouchSwipe
  slice60; peserta LongPress Begin tidak
  diklasifikasikan ulang sebagai rotate (kontrak Dot
  PR133 P2); peserta rotate tidak TouchTap/
  TouchSwipe. Rotate satu jari jangkar dan >2 jari
  belum didukung; GuiObject TouchRotate belum
  connectable (UIS saja, pola slice59/61).
- Slice61 UserInputService TouchPinch: dua sentuhan
  yang sama-sama bergerak >12px dari titik down dan
  jarak antar keduanya berubah >12px dari jarak awal
  pasangan memulai `TouchPinch({Vector2, Vector2},
  scale, velocity, Begin/Change/End/Cancel,
  gameProcessedEvent)` tepat sekali per fase terminal
  (ambang lokal; scale = jarak kini/jarak awal
  pasangan, velocity = perubahan scale per detik
  virtual, posisi urutan down). Jari diam
  (joystick/tombol) + jari lain swipe tetap
  TouchSwipe slice60, bukan pinch; pinch satu jari
  jangkar dan >2 jari belum didukung; peserta pinch
  tidak TouchTap/TouchSwipe. GuiObject TouchPinch
  belum connectable (UIS saja, pola slice59). Peserta
  yang sudah Begin TouchLongPress tidak
  diklasifikasikan ulang sebagai pinch (Dot PR133
  P2): tekan-tahan lalu renggang = terminal
  LongPress tepat sekali per jari, tanpa TouchPinch.
- Slice60 TouchSwipe UIS + GuiObject + purge ownership
  saat Destroy (Dot PR131 P3): lepas sentuh dengan
  perpindahan akhir >=48px dalam <=0,5 dtk (ambang
  lokal) memancarkan `TouchSwipe(Enum.SwipeDirection,
  numberOfTouches, gameProcessedEvent)` di UIS dan
  `TouchSwipe(SwipeDirection, 1)` di GuiObject gate
  Active saat down (fase DomHud `swipe`, terminal
  ownership sama tapEnd), arah sumbu dominan, eksklusif
  TouchTap/TouchLongPress; cancel/lambat/di bawah
  ambang/mouse diam. `numberOfTouches` UIS = 1
  (partisipan gesture per-pointer; jari lain yang
  diam ditahan tidak dihitung, swipe multi-jari
  belum didukung). Destroy GuiObject di tengah
  gesture mem-purge record ownership TouchTap +
  InputBegan record itu saja; elemen dibuat ulang
  tidak mewarisi ownership lama.
- Slice59 UserInputService TouchLongPress + terminal
  TouchTap non-tap (Dot PR130 P3): sentuhan ditahan
  >=0,5 dtk virtual tanpa bergerak >12px per sumbu
  memancarkan `TouchLongPress({Vector2}, Begin,
  processed)` tepat sekali per sentuhan sebelum sinyal
  frame step; lepas = End, cancel host/bergerak
  sesudah Begin = Cancel, masing-masing tepat sekali
  sebelum TouchEnded; processed mengikuti Begin
  sentuhan (GUI/Sink = true). Ambang/urutan pilihan
  lokal, paritas Studio belum terverifikasi; mouse dan
  tap cepat tidak fire. Up sentuh non-tap di DomHud
  kini mengirim fase terminal `tapEnd` (tombol dan
  non-tombol) yang membersihkan record ownership
  TouchTap Luau tanpa fire, jadi rangkaian long-press
  ID browser berbeda tidak menumpuk record; fase tap
  sesudah tapEnd diam (pin regresi ID 11-13 + mutant
  tanpa penghapusan gagal). Klasifikasi eksklusif
  (Dot PR131 P2): gesture yang sudah Begin
  long-press bukan tap lagi, termasuk lepas tepat
  0,5 dtk — UIS TouchTap/TouchTapInWorld dan
  GuiObject TouchTap tidak menyusul (pin bawah/
  tepat/atas ambang). tapEnd mengikuti pengecualian
  eligibility terminal (Dot PR131 P3): callback
  Activated yang menyembunyikan panel sebelum
  cleanup tidak meninggalkan record.

- Slice58 GuiObject TouchTap host + bukti integrasi
  terminal: `GuiObject.TouchTap({Vector2})` kini
  di-fire untuk tap sentuh di elemen interaktif gate
  Active saat down (GuiButton/TextBox default, Frame
  Active — konsisten InputBegan slice56; Frame idle
  diam), jarak maksimum selama gesture <=10px (maxDist
  yang sama click sintetis; UIS TouchTap <=12px tidak
  diubah) dan durasi <=0,5 dtk dari timeStamp
  pointerdown/up bila tersedia, lepas di dalam rect.
  Urutan lokal: sesudah InputEnded dan sesudah
  MouseButton1Click/Activated; posisi = posisi up;
  cancel/swipe/mouse/long-press tidak fire, pen ikut
  jalur Touch lokal sama UIS, multi-touch tiap pointer
  tap sendiri. Wiring pointer aplikasi diekstrak ke
  `createGuiPointerWiring` (dipakai main.ts dan fixture
  proof): proof:gui-terminal Chromium membuktikan
  terminal host kiri processed=false dan terminal GUI
  kanan masing-masing tepat sekali pada chord bermula
  di luar HUD, chord GUI, dan klik GUI biasa —
  menghapus noteExternal wiring membuat proof gagal
  (mutant-check manual).

- Slice57 MouseButton2 + MouseWheel GuiObject host:
  klik kanan di atas GuiButton kini
  `MouseButton2Down`/`Up`/`Click` (tanpa Activated)
  dan GuiObject Active menerima
  InputBegan/Ended `MouseButton2`; chord kiri+kanan
  satu pointerId punya ownership per tombol dan edge
  mask `buttons` pada pointermove disinkronkan (browser
  hanya mengirim pointerdown/up saat mask 0<->nonnol),
  termasuk cancel per tombol dan tombol yang bermula
  di luar HUD (tetap milik host, edge baru di atas GUI
  diklaim GUI). Wheel
  di atas elemen interaktif (tombol/TextBox/Active/
  ScrollingFrame) menjadi
  `MouseWheelForward`/`Backward` + InputChanged
  `MouseWheel` gate Active + UIS processed=true,
  bukan zoom kamera host; scroll native
  ScrollingFrame tetap jalan. Click sintetis sentuh
  kini memakai jarak maksimum selama gesture
  (menjauh >10px lalu kembali bukan tap).

- Slice56 GuiObject input host: `InputBegan`/
  `InputChanged`/`InputEnded` + `MouseMoved` kini
  di-wire dari pointer DomHud (sebelumnya connectable
  saja, tidak pernah di-fire). Input* hanya bila
  `Active` (default GuiButton/TextBox true, Frame
  false — pola drag mewajibkan Active=true), objek
  InputObject plain (type Touch/MouseButton1,
  MouseMovement untuk move, Position/Delta).
  MouseMoved untuk elemen interaktif. Urutan down:
  InputBegan sebelum MouseButton1Down; up:
  MouseButton1Up sebelum InputEnded; cancel =
  InputEnded Cancel. Tombol biasa di dalam
  ScrollingFrame mempertahankan pan native sumbu
  scroll (swipe dari atas tombol menggeser
  CanvasPosition, bukan Activated; drag surface
  Active non-tombol tetap menahan pan), dan click
  sintetis sentuh membedakan tap dari swipe.

- Slice55 ZIndexBehavior: `LayerCollector.ZIndexBehavior`
  kini hidup end-to-end di DomHud (skema Luau, snapshot,
  exporter, save-back sudah ada). Global (default Roblox):
  GuiObject diratakan ke akar LayerCollector, z-index CSS =
  rank paint global (ZIndex, tie-break preorder), koordinat
  absolut terhadap akar, descendant ancestor Visible=false
  ikut sembunyi. Sibling: bersarang per parent, z-index =
  ZIndex authored. Boundary clip/scroll/rotasi/UIScale/
  CanvasGroup/TextBox/UIPageLayout tetap satu stacking
  context terhadap luar (flatten berlanjut di dalamnya).
  Switch runtime Global<->Sibling memindah elemen tanpa
  FocusLost/Focused sintetis: fokus logis, draft
  ClearTextOnFocus, dan seleksi editor TextBox bertahan
  (guard preserve dipasang sebelum pindah DOM). Geseran
  ScrollingFrame Left/RTL mengenai semua anak paint
  langsung boundary sekali, termasuk cucu plain Frame
  yang ter-hoist Global.

- Slice52 Frame.Style: preset `ChatBlue/Green/Red`
  (padding 15px), `RobloxSquare/RobloxRound` (5px),
  `DropShadow` (8px) kini hidup end-to-end — snapshot
  GUI, padding anak DomHud + cermin Luau
  `guiLayout.frameStylePadding` (menambah UIPadding),
  penampilan preset aproksimasi visual menggantikan
  BackgroundColor3/border polos (UICorner/UIStroke
  authored tetap), exporter sudah emit Style. Custom
  tetap perilaku authored. Pin P3 PR123: Luau
  FitWithinMaxSize authored 0x50 bounded 0x0.
- Slice51 AspectType ScaleWithParentSize + slice50
  nine-slice ScaleType=Slice (lihat PR #123/#122).
- Slice49 BorderMode: `GuiObject.BorderMode`
  (Outline/Middle/Inset) kini hidup end-to-end — skema
  Luau + enum, snapshot GUI, geometri DomHud (Outline
  border tumbuh keluar penuh, Middle separuh, Inset ke
  dalam; anak tetap relatif dimensi authored; UIStroke
  kotak tidak ikut), exporter, dan default save-back.
  Pin P3 PR120: ZWJ di antara huruf biasa pada fallback
  tanpa `Intl.Segmenter` terpotong sesudah ZWJ, sama
  seperti Segmenter.

### Fixed

- P2 Dot PR121: transform-origin UIScale kini dalam px
  dari AnchorPoint terhadap kotak authored ditambah
  outset BorderMode, bukan persentase kotak visual yang
  diperbesar — titik anchor dan posisi anak tidak lagi
  bergeser pada Outline/Middle dengan anchor bukan
  tengah dan skala bukan 1; rotasi saja tetap berporos
  pusat GuiObject, dan kombinasi rotasi+UIScale memakai
  pivot independen (pusat tidak bergerak oleh rotasi).
  Pin save-back
  BorderMode kini parse file objek dan assert nilai
  Inset + default Outline terpisah.
- P2 Dot PR120 R3: fallback grapheme tanpa
  `Intl.Segmenter` kini menegakkan hard control boundary
  GB3-GB5 (CRLF tetap satu grapheme; mark/ZWJ tidak
  menggabung melintasi newline/control lain, ZWJ
  menggantung sebelum huruf biasa tetap break), jadi
  hitungan baris eksplisit dan retensi RichText tidak
  lagi undercount di lingkungan tanpa Segmenter.
- P2/P3 Dot PR120: editor TextBox unfocused kini
  menampilkan cap MaxVisibleGraphemes (max 0 = kosong),
  backing/kursor/seleksi utuh saat fokus dan report
  FocusLost; cap 4096 code unit paint sign dunia berhenti
  di batas grapheme (ZWJ melintasi batas dibuang utuh).
- P3 Dot PR118: transformedDisplayWidths memakai
  cursor span monoton (O(grapheme + span), bukan
  O(grapheme x span)), skip scan tanpa span uppercase,
  dan tidak dihitung sama sekali saat TextScaled /
  TextTruncate None (hasil tidak dipakai); regression
  bounded-work menghitung akses span.
- P3 Dot PR117: budget TextTruncate kini menghitung
  lebar tampil sesudah `<uppercase>` (ß tampil "SS" =
  2 unit), bukan grapheme sumber; label sempit yang
  sebelumnya clip/wrap tanpa marker truncation kini
  terpotong dengan ellipsis. Indeks grapheme sumber
  (typewriter/span) tidak berubah.
- P3 Dot PR115: plain Auto (non-TextBox) dipin
  `direction: ltr` eksplisit seperti outer RichText;
  transisi RichText->plain Auto di host RTL sebelumnya
  kehilangan pin (kosong mewarisi ancestor RTL, sumbu
  flex terbalik, Left fisik jadi kanan). Basis bidi Auto
  tetap `unicode-bidi: plaintext`.
- P3 Dot PR113: outer RichText dipin `direction: ltr`
  eksplisit (sebelumnya kosong mewarisi ancestor RTL,
  sumbu flex terbalik dan TextXAlignment Left fisik jadi
  kanan); direction paragraf tetap di wrapper inline.
- P3 PR111: retainRichTextSpans memakai cursor span
  monoton, bukan memindai semua span per grapheme
  (O(grapheme + span), bukan O(grapheme x span));
  regression bounded-work menghitung akses span.
- Dot PR108 R4 P2: ancestor/viewport resize kini
  men-derive ulang CanvasPosition halaman aktif pager
  scale-sized dari geometri terpasang ter-resolve
  (tulis Size/AutomaticSize/UIPadding/constraint/
  layout-flex ancestor, reparent, setGuiViewport),
  sinyal CanvasPosition tepat sekali per perubahan
  offset; DomHud dipin apply scroll efektif walau
  CanvasPosition authored + sequence tidak berubah.
- Dot PR108 R2 (3 P2): CanvasPosition ScrollingFrame
  ber-UIPageLayout page-owned di kedua jalur tulis
  (script + diff replikasi dinormalisasi ke offset
  halaman efektif lokal; CurrentPage NotReplicated),
  padding negatif besar dinormalisasi min-start
  (start halaman >= 0, CanvasPosition tidak negatif,
  cermin DomHud), floor AbsoluteCanvasSize extent
  halaman hanya bila page memiliki viewport (kontrol
  tanpa page tidak di-floor extent anak).

### Added

- MaxVisibleGraphemes wiring end-to-end (slice48):
  DomHud slice27 sudah memotong tampilan, tetapi
  properti tidak ada di skema Luau, whitelist snapshot
  GUI, exporter, maupun default save-back — nilai
  authored/script tidak pernah sampai HUD (script
  membaca nil, bundle-authored tidak dikirim snapshot).
  Kini TextLabel/TextButton/TextBox default -1, set +
  sinyal + replikasi + snapshot, exporter emit
  non-default (default -1 di-omit, skema mengisi),
  save-back mengenal default -1, dan paint sign
  Billboard/Surface ikut memotong grapheme-utuh
  (RichText dihitung dari teks terlihat). Batasan:
  nilai pecahan di-floor saat render (skema number,
  pola CursorPosition), TextBounds estimasi tidak
  berubah, paritas Studio belum terbukti.
- RichText `<uppercase>`/`<uc>`, `<smallcaps>`,
  `<mark color transparency>` (slice47): tag resmi
  Roblox yang sebelumnya tampil literal kini dirender —
  uppercase via `text-transform`, smallcaps alias
  `<sc>`, mark highlight latar span rgba (parsial
  menimpa per-field, warna invalid diabaikan warisan
  selamat, near-prefix tetap literal). Batasan:
  mark tanpa warna valid tanpa latar; paritas Studio
  belum terbukti.
- TextDirection (slice45) + pin P3 Dot PR112:
  `Enum.TextDirection` (Auto=0/LeftToRight=1/
  RightToLeft=2, default Auto) di TextLabel/TextButton/
  TextBox; enum salah jenis ditolak sebelum mutasi
  (pola ScreenInsets/Font), replikasi + snapshot GUI
  membawa nilai. DomHud: Auto = `unicode-bidi:
  plaintext` (karakter kuat pertama), LTR/RTL memaku
  `direction`, justify flex dikompensasi supaya
  TextXAlignment tetap fisik; span RichText dalam satu
  wrapper paragraf inline (direction di wrapper, el
  alignment fisik) supaya bidi browser mengurutkan run
  dan rtl tidak membalik flex item (Dot PR113 R1 P2,
  dipin `npm run proof:textdirection` di Chromium);
  worldGui canvas memakai
  `ctx.direction` (Auto = inherit) dan ikut cache key
  raster. Exporter Lune emit TextDirection, save-back
  Rojo default Auto. P3: nested listener mengganti
  pasangan Font lalu restore ke nilai outer persis
  dipin urutan+counts persis lokal dua arah + receiver
  (ekor outer tetap ditekan berbasis revisi; mutant
  value-based terbukti gagal). Batasan: bidi shaping
  diserahkan browser/canvas, TextBounds estimasi tidak
  berubah, paritas Studio belum terbukti.
- FontFace modern (slice44): datatype `Font`
  (`Font.new/fromEnum/fromName/fromId`, Family/Weight/Style/
  Bold, `Enum.FontWeight` 100-900 + `Enum.FontStyle`) dan
  properti `FontFace` TextLabel/TextButton/TextBox, sinkron
  atomik dua arah dengan `Font` legacy (mapping family
  terverifikasi Lune: GothamSSm/Inconsolata/Arial/
  SourceSansPro/LegacyArial, default LegacyArial Regular;
  tanpa padanan legacy = `Enum.Font.Unknown`). Bundle lama
  Font-saja dan baru FontFace-saja sama-sama menurunkan
  sisi pasangan; snapshot GUI + replikasi pasangan atomik
  + atribut/Remote membawa Font persis. DomHud/worldGui
  memakai family stack lokal + bobot + italic FontFace
  (family custom rbxassetid tetap bobot/italic di stack
  fallback, tanpa fetch cloud), RichText span override di
  atasnya. Exporter Lune kini emit FontFace typed persis
  (sebelumnya downgrade ke Enum.Font membuang bobot/
  italic/custom family), schema bundle + save-back Rojo
  (`{family,weight,style}`, kanonisasi Font legacy).
- UIPageLayout (slice41) + P3 Dot PR107: class di Luau
  (`guiLayout.pageLayout` + `pathApi.page`) dan cermin
  DomHud (`pageLayout`), terdaftar di Instance.new,
  GUI snapshot (`CurrentPage` ref efektif), DomHud
  modifier, scene non-rendered, Studio creatable +
  default, dan save-back Rojo default (UITableLayout/
  UIFlexItem yang belum terdaftar ikut dilengkapi).
  Sibling GuiObject container = halaman full-size
  ruang dalam container (authored Position/Size/
  AnchorPoint halaman diabaikan, Visible=false tetap
  halaman), urut SortOrder (default LayoutOrder, tie
  nama/id); halaman aktif di origin, lain bergeser
  (indeks-aktif)*(extent+Padding) searah FillDirection
  (default Horizontal), container DomHud meng-clip.
  AbsoluteContentSize = extent semua halaman +
  Padding (bounding), sumbu silang ukuran container.
  Properti Animated (default true)/Circular/FillDirection/
  Padding (UDim)/TweenTime (1)/EasingDirection Out/
  EasingStyle Quad/Gamepad/ScrollWheel/TouchInputEnabled
  disimpan; CurrentPage read-only script, default
  halaman pertama, dibetulkan diam-diam saat attach/
  detach/halaman aktif hilang. Method Next/Previous
  (mentok ujung no-op, Circular wrap), JumpTo (halaman
  tidak valid no-op), JumpToIndex 0-based wrap modulo
  di luar rentang; perpindahan nyata fire PageLeave,
  PageEnter, Stopped sesudah Changed + notifikasi
  Absolute subtree tepat sekali (juga properti
  geometri layout, LayoutOrder/rename halaman,
  UIPadding container, attach/detach/reparent/Destroy
  layout/halaman). Batasan: transisi seketika —
  Animated/TweenTime/Easing tidak menganimasikan,
  input gamepad/scroll/touch tidak di-wire,
  Horizontal/VerticalAlignment tanpa efek geometri,
  preseden layout ganda page > table > list > grid,
  AutomaticSize container mengikuti extent semua
  halaman. P3: baris tabel kosong sebelum baris h20
  dengan Padding gapY=12 dipin di Luau + DomHud
  (track kosong 0, baris kedua y=12, extent 50x32).

- UITableLayout (slice40) + P3 Dot PR106 R2: class +
  `Enum.TableMajorAxis` (RowMajor/ColumnMajor),
  FillEmptySpaceColumns/Rows, Padding UDim2 di Luau
  (`guiLayout.tableLayout`) dan cermin DomHud. Sibling
  container = baris (atau kolom bila ColumnMajor /
  FillDirection Horizontal), anaknya sel; lebar kolom =
  sel terlebar sekolom, tinggi baris = sel tertinggi
  sebaris, sel mengisi kotaknya (UISizeConstraint
  MinSize menaikkan kolom/baris, MaxSize membatasi sel
  di kiri-atas). FillEmptySpace membagi ruang dalam
  sama rata antar track (Dot PR107 R1 P2: floor
  MinSize sel per track dikunci sebelum origin, sisa
  dibagi ulang, floor total melebihi ruang =
  overflow); Padding signed, negatif dipertahankan
  (P3); measure/AbsoluteContentSize padding negatif
  memakai extent aktual bounding track overlap tidak
  sama + offset normalisasi posisi (Dot PR107 R2 P2).
  AbsoluteContentSize + notifikasi Absolute subtree
  tepat sekali saat properti layout berubah /
  attach/detach/Destroy. P3: fixture deepGrow24/
  deepFill24 Luau dan depth-12 DomHud kini memin
  remeasure > 0 (bukan hanya ceiling), reset dan
  ceiling lama dipertahankan. Batasan: model
  FillDirection vs MajorAxis yang konflik memakai OR
  (salah satu memicu kolom); SortOrder sel mengikuti
  SortOrder tabel.

- UIFlexItem (slice37): class + `Enum.UIFlexMode`
  (None/Fill/Grow/Shrink/Custom), GrowRatio/ShrinkRatio,
  ItemLineAlignment per-item. Distribusi ruang sumbu utama
  UIListLayout per garis wraps di Luau (`guiLayout.applyFlex`)
  dan cermin DomHud: grow berbagi free space per rasio,
  shrink berbobot rasio x basis lantai 0 + redistribusi,
  Fill = grow+shrink rasio 1. AbsoluteSize/Position +
  AbsoluteContentSize mengikuti hasil flex; ubah
  FlexMode/rasio fire notifikasi Absolute subtree container.
  Batasan: flex hanya UIListLayout (bukan UIGridLayout,
  semantik Roblox); UISizeConstraint min/max tidak
  membatasi hasil flex.

- RichText `<stroke>` (slice31) + P3 Dot PR97: tag
  `<stroke color thickness/th transparency/tr>` kini
  dirender per-span `-webkit-text-stroke` rgba +
  `paint-order: stroke fill` (sebelumnya dibuang parser);
  warna `#hex`/`rgb()`, parsial menimpa per-field warisan,
  invalid diabaikan. Parser atribut kini helper bersama
  `<font>`/`<stroke>`; nama berawalan `:`/`.`/`-`
  (`:weight`) dikonsumsi utuh, tidak restart di suffix.
  Face `SourceSansItalic` mengimplikasikan italic.
  Batasan: `joins`/`sizing` stroke diabaikan, `<comment>`
  belum; closing tag pop stack tanpa cek nama.

- RichText attr quoted-state + `<font face>` (slice30) +
  P3 Dot PR96: parser atribut `<font>` kini state-machine
  sadar quote — isi nilai ter-quote atribut yang diabaikan
  tidak menyuplai `weight`/`transparency`/`color`/`size`,
  `>` dalam quote tidak mengakhiri tag, duplikat pertama
  menang; nama weight via Map (`constructor`/`toString`
  bukan bobot valid, bold warisan selamat). `<font face>`
  nama enum Roblox -> stack font lokal + bobot tersirat
  (prioritas weight eksplisit > `<b>` > face); face
  invalid tidak menimpa warisan. Batasan: `<stroke>`,
  `<comment>` belum; closing tag pop stack tanpa cek nama.
  Fix Dot PR97: face hanya di-assign bila nama enum yang
  didukung (`NotAFont` tidak menimpa warisan); atribut tak
  dikenal `data_weight`/`_weight` dikonsumsi utuh beserta
  nilainya, tidak bocor jadi `weight`.

- RichText token boundary + `<font weight/transparency>`
  (slice29) + P3 Dot PR95: nama tag RichText kini wajib
  diakhiri delimiter legal (spasi/`/`/`>`) — near-prefix
  `<sc-note>`/`<b-note>`/`<font-x>` tidak lagi bergaya
  (sebelumnya `\b` meloloskan `-`/`.`); atribut font juga
  token utuh (`xweight`/`weightx` diabaikan). `<font>`
  kini mendukung `weight` (nama Thin..Heavy atau angka
  100-900 kelipatan 100) dan `transparency` (0-1 ->
  opacity span); nesting paling dalam menang vs `<b>`.
  Batasan: `<font face/family>`, `<stroke>`, `<comment>`
  belum; closing tag pop stack tanpa cek nama.

- RichText `<sc>` small caps (slice28) + P3 Dot PR94:
  tag `<sc>` kini dirender `font-variant-caps:
  small-caps` (sebelumnya dibuang parser; bukan `<s>`
  strikethrough), menumpuk dengan `<b>` bersarang dan
  gaya anak yang ter-clip MaxVisibleGraphemes utuh.
  P3: tes gaya anak bold ter-clip (700) vs tetangga
  plain (tanpa bold) di gui-hud.

- MaxVisibleGraphemes typewriter (slice27) + fixture
  P3 Dot PR93: `MaxVisibleGraphemes` TextLabel/
  TextButton kini memotong tampilan ke N grapheme
  utuh (Intl.Segmenter; emoji ZWJ/bendera tidak
  terpotong tengah), plain + RichText kumulatif
  antar-span, 0 kosong, -1 semua; TextBox editor
  tidak dipotong, TextScaled tetap ukur teks penuh.
  Fixture assetUrl lokal ter-resolve: base/hover/
  pressed swap + tint + reset putih terbukti.
  Fix P2 Dot PR94: RichText disegmentasi sekali atas
  teks terlihat gabungan lalu boundary UTF-16
  dipetakan ke span, jadi grapheme melintasi markup
  (combining accent/ZWJ/bendera) utuh.

- ImageColor3 tint eksak (slice26) + tes P3 Dot PR92:
  `ImageColor3` ImageLabel/ImageButton kini multiply
  kanal RGB via SVG feColorMatrix sRGB yang sama
  dengan CanvasGroup (sebelumnya brightness luminansi
  aproksimasi); AutoButtonColor brightness tetap
  sesudah tint, putih/missing tanpa def, def dibuang
  saat putih/prune/dispose. Tes dua DomHud dokumen
  sama, id CanvasGroup sama warna beda: id filter SVG
  beda, matrix masing-masing, dispose satu yang lain
  tetap. Batasan: filter elemen ikut menint latar/anak
  DOM, bukan hanya piksel gambar.

- CanvasGroup GroupColor3 tint (slice25):
  `GroupColor3` kini mengalikan kanal RGB seluruh
  grup (sebelumnya tersimpan tanpa pengaruh) lewat
  SVG feColorMatrix diagonal sRGB, alpha utuh;
  putih/missing tanpa filter, def dibuang saat
  putih/prune/dispose. Bukti: tes gui-hud tint
  nested/clamp/putih/prune.

- Raycast RespectCanCollide (slice24):
  `RaycastParams.RespectCanCollide=true` kini beralih
  sebagai pengganti CanQuery (sebelumnya disimpan
  tanpa pengaruh): skip iff `CanCollide=false`.
  Bukti: tes t11-api raycast Soft/Blocker on/off.
  Sekalian test P3 Dot PR90: enum salah dari state
  Device/true ditolak tanpa sinyal baru, pasangan tetap.


- GuiService/ScreenInsets HUD Desa gate71 (slice23,
  ADR-0060, rebase PR #72): `GuiService:GetGuiInset`
  (Vector2 nol jujur lokal), `Enum.ScreenInsets` +
  `ScreenGui.ScreenInsets` dengan coupling atomik
  `IgnoreGuiInset` <-> `ScreenInsets` (kecuali None,
  kedua nilai ter-commit sebelum sinyal), dan
  `Camera:GetPropertyChangedSignal("ViewportSize")`.
  ScrollingDirection memakai definisi ADR-0054 yang
  sudah di main (tidak diduplikat). Bukti: tes
  gate71-desa (pill minimized/expand/Kecilkan) +
  coupling/urutan notifikasi di t11-api. EnumItem salah
  jenis ke ScreenInsets ditolak sebelum mutasi (pasangan
  + listener tidak berubah); None ter-pin dua arah.


- TweenService paritas (slice22, ADR-0059):
  `TweenService:GetValue(alpha, style, direction)`
  dari kurva easing yang sama, `PlaybackState.Delayed`
  selama DelayTime (Pause saat Delayed tidak berpengaruh (countdown jalan), Cancel
  dari Delayed, konflik membatalkan tween Delayed),
  validasi fail-loud TweenInfo (time/delay finite
  >=0, repeatCount integer >=-1, reverses boolean)
  + goal number finite, identitas Tween
  (ClassName/Name/IsA/Destroy idempoten, Play
  sesudah Destroy error), goal Rect + NumberRange.
  Bukti: 8 tes tween-service + tes T08 lama hijau +
  proof:tween fixture tiga pad vs kontrol tanpa
  script (screenshot, SwiftShader).

- PathfindingService lokal (slice21, ADR-0058):
  `CreatePath` agent params (AgentRadius/AgentHeight/
  AgentCanJump/AgentCanClimb/WaypointSpacing/Costs) +
  `Path:ComputeAsync`/`GetWaypoints`/`Status`/`Blocked`/
  `Destroy`
  di atas nav grid 2,5D deterministik dari collision
  AABB Workspace live + terrain heightfield bundle,
  waypoint Walk/Jump/Custom berlabel, status jujur
  (ClosestNoPath/ClosestOutOfRange/FailStartNotEmpty/
  FailFinishNotEmpty/NoPath), PathfindingLink edge
  Attachment0/1 + PathfindingModifier label biaya/
  PassThrough, cap grid 220x220/pindai/link/watch.
  Datamodel Luau service + Instance.new/Clone, exporter
  allowlist authored (kasus O), Studio create, save-back
  default round-trip Rojo+Lune, renderer nonRendered.
  Region terlarang PassThrough memakai
  center-footprint XZ mentah + overlap vertikal
  (search/LOS/Blocked/titik; non-cross dalam radius
  boleh, clearance radius hanya obstacle fisik),
  watcher
  Blocked memindai geometri relevan bertahap (cap
  kandidat sesudah klasifikasi collision/modifier/
  support, dekorasi noncollidable overlap tidak
  membuang scan; missing-support multi-chunk
  divalidasi dua scan konfirmasi resumable stabil
  berbagi budget traversal/bucket/kandidat lokal
  rute/support yang sama — revisi topologi/geometri
  route-local membatalkan hitungan scan yang berubah
  di tengah jalan termasuk swap lantai pada scan
  konfirmasi terakhir dan insert subtree BasePart
  beranak lantai (traversal descendant nonleaf,
  cap 2048 konservatif), sedangkan animasi dekorasi
  noncollidable tanpa label yang terbukti tidak
  relevan sebelum+sesudah tidak menaikkan revisi
  (info ancestor di-cache persisten dibagi scan +
  hook revisi, terinvalidasi topologi Humanoid/
  Modifier dan Label/PassThrough/Name modifier,
  jadi animasi sibling banyak tidak memindai daftar
  anak ancestor per tulis geometri; flip CanCollide
  eligibilitas tetap invalidasi),
  tanpa lintasan fresh sinkron
  atau cek daftar semua rute, warn belum
  terkonfirmasi, fairness path lain; revalidasi
  blocker resumed dicadangkan/di-pin ke sisa budget
  tick bersama dan di-debit aktual, bukan budget
  terpisah 100000) sehingga dunia
  >30000 descendant degraded-warn lalu tetap
  mendeteksi, bukan berhenti diam/false Blocked
  (Dot PR#88 P2).
  Bukti: 35 tes pathfinding (obstacle/jump/blocked/
  cost/link/terrain/lifecycle/regresi Sol4/Sol5/Sol6/Sol7/Dot88/Dot89) + exporter
  Lune kasus O
  + proof:pathfinding 3/3 assertion (Success 16 waypoint
  vs kontrol tanpa dinding 15; screenshot marker rute
  diinspeksi; SwiftShader bukan GPU asli). Batasan:
  bukan navmesh Roblox (satu lapisan, AABB pembungkus),
  ComputeAsync sinkron, EmptyCutoff disimpan tidak
  dipakai, paritas Studio PC belum diverifikasi.
  Full suite bersih 52 file/1087 tes PASS,
  build produksi PASS.

- Mover lokal (slice20, ADR-0057): BodyVelocity/BodyForce/
  BodyGyro/BodyPosition (legacy BodyMover tanpa Enabled,
  parent BasePart langsung, frame dunia, gain P/D absolut
  cap MaxForce/MaxTorque per komponen — komponen nol
  memblokir sumbu itu) + AlignPosition/AlignOrientation/
  LinearVelocity/AngularVelocity (Constraint modern
  Attachment0/1, servo impuls kecepatan sesudah gravitasi
  sebelum integrasi: target Align error·Responsiveness/2
  cap MaxVelocity/MaxAngularVelocity, LinearVelocity
  Vector/Plane/Line + ForceLimitMode Magnitude/PerAxis
  (MaxAxesForce basis RelativeTo, MaxPlanarAxesForce basis
  tangen tanpa komponen normal; komponen nol = sumbu diam)
  + AlignOrientation PrimaryAxisOnly setengah putaran
  persis deterministik (tidak stall), RelativeTo, AngularVelocity cap MaxTorque, reaction ke
  Attachment1, ApplyAtCenterOfMass, Rigidity/AlignType
  aproksimasi terdokumentasi) masuk solver deterministik
  ADR-0053 yang sama. Accounting nonRendered tepat sekali
  + warning mover-*, cap 1024 aktif, anchored aktif tanpa
  gaya, endpoint karakter ditolak, lifecycle
  reparent/destroy/dirty per properti, capture maju sekali
  1 detik. Datamodel Luau Instance.new/Clone + enum mover,
  exporter allowlist authored (kasus N), Studio create,
  save-back default round-trip Rojo+Lune (cap inf
  MaxVelocity/MaxAngularVelocity sebagai NonFinite).
  Bukti: 16 tes movers (fixture deterministik, limit
  gaya/kecepatan/orientasi termasuk PerAxis authored per
  basis + setengah putaran persis, lifecycle, end-to-end
  Luau) +
  exporter Lune kasus N + save-back fixture dibuka lagi
  Lune, proof:movers 7/7 assertion (hover bp/ap y 7,7/7,8
  vs kontrol 1,0; benchmark SwiftShader median 2,5 FPS,
  bukan GPU asli; proof working-tree symlink node_modules
  = build-working-tree-unverified). Batasan: angka servo
  aproksimasi bukan paritas solver Roblox, VectorForce/
  BodyAngularVelocity tetap Tier 3, paritas Studio PC
  belum diverifikasi. Full suite 51 file/1053 tes PASS,
  build produksi PASS.

- Fire/Smoke/Sparkles preset lokal (slice19, ADR-0056):
  tiga kelas klasik keluar cut-list dan dirender mesin
  partikel ADR-0049 yang sama (jangkar part/attachment/
  PrimaryPart, RNG deterministik seed id, fixed-step,
  capture maju sekali 1,5 detik, cap tier hanya mengurangi
  jumlah partikel — siluet/ukuran/warna tetap). Fire
  Color/SecondaryColor dua lapis (inner lebih kecil/pendek),
  Heat kecepatan naik (negatif turun), Size skala api;
  Smoke Color/Opacity alpha puncak/RiseVelocity/Size kepulan
  membesar; Sparkles SparkleColor berkelip di sekeliling
  part (+ alias deprecated Color, penulis terakhir menang
  untuk render). Enabled/TimeScale lifecycle, reparent
  keluar Workspace/Parent nil membersihkan partikel,
  Destroy efek/ancestor membuang state. Sprite prosedural
  lokal, tanpa fetch aset cloud. Datamodel Luau
  Instance.new/Clone + dirty preset, exporter allowlist
  authored, Studio create, save-back default round-trip
  (alias Sparkles Color dinormalisasi ke SparkleColor
  sebelum tulis proyek/diff/banding; dual konflik
  SparkleColor menang).
  Bukti: 10 tes fire-smoke-sparkles (fixture deterministik,
  cap tier, properti dirty, lifecycle/dispose, end-to-end
  Luau) + 2 tes regresi save-back alias (legacy-only/dual
  konflik dibuka lagi Lune warna kanonis), exporter Lune
  kasus G diperluas, save-back Rojo+Lune fixture preset,
  proof:fire-smoke-sparkles 6/6 assertion piksel (Fire
  oranye 3086→0, Smoke abu 491→0, Sparkles cyan 123→0 pada
  authored Enabled=false muat terpisah, bukan live-disable
  decay — decay live = tes unit dirty; capture alive=80
  simTime 1,5; benchmark SwiftShader median 1,9 FPS, bukan
  GPU asli; proof working-tree symlink node_modules =
  build-working-tree-unverified). Batasan: preset
  aproksimasi bukan paritas piksel Roblox, baca-alias
  paritas Studio PC belum
  diverifikasi. Full suite 50 file/1037 tes PASS, build
  produksi PASS (hitungan terpisah dari proof 6/6).

- Input ContextAction/UserInput lokal (slice18, ADR-0055):
  ContextActionService BindAction/BindActionAtPriority/
  Unbind/UnbindAll/GetBoundActionInfo/GetAllBoundActionInfo/
  SetTitle/SetDescription/SetImage/SetPosition/GetButton,
  dispatch deterministik priority desc + tie FIFO, Sink
  menghentikan aksi bawah + UIS gameProcessed, error aksi
  = Pass, bind atomik cap 256, Cancel tepat sekali pada
  unbind/rebind/blur/disconnect, tombol sentuh CAS 64x64
  di PlayerGui (destroy = unbind). UserInputService enum
  lengkap Lune (KeyCode gamepad diperbaiki, MouseBehavior/
  PreferredInput/OverrideMouseIconBehavior), mouse
  movement/wheel/buttons + MouseDeltaSensitivity,
  multi-touch + TouchTap, gamepad 1-8 state/stick/connect,
  TextBox fokus processed tanpa CAS, JumpRequest,
  LastInputType/PreferredInput, WindowFocused/Released,
  capture LockCenter/LockCurrentPosition + cursor/icon
  lokal saja (cloud tidak di-fetch), snapshot dirty seq
  ke host; Sink menahan prompt/avatar/zoom/drag core.
  Exporter mengenal UIS/CAS tanpa properti karangan.
  Loop Dot PR #85 (80/100, 3 P2): held CAS menyimpan
  instans binding (self-rebind di Begin/Cancel/End +
  tombol CAS, pengganti tanpa terminal press lama),
  pagar generasi poll gamepad (invalidate saat blur/
  visibility/konsol/disconnect, rekonsiliasi ButtonA
  yang masih ditahan sesudah refocus/reconnect sebagai
  Begin baru), dan identitas per-penekanan pointer +
  ownership drag (Sink terlambat tidak membatalkan drag
  penekanan baru pointerId sama).
  Loop2 Dot PR #85 (88/100, 2 P2; Sink pointer + docs
  tertutup): `cancelActionHeld` snapshot baris held +
  revalidasi keanggotaan sebelum callback (Cancel A yang
  meng-unbind tombol B yang ditahan tidak lagi deref nil/
  melewatkan cleanup; rebind di Cancel bertahan,
  UnbindAll snapshot instans), dan disconnect gamepad
  hanya mereset pad yang putus (`invalidatePad` rollback
  poll in-flight ke state terkirim + ack per payload,
  termasuk ack basi payload ter-dispatch pad bertahan),
  jadi pad bertahan yang dilepas sebelum poll berikut —
  atau End antreannya terbuang pagar generasi — tetap
  menerima End/sumbu-nol tepat sekali tanpa Begin
  duplikat/Sink macet; gerak avatar dari state terkirim,
  thumbstick terdefleksi dipasangkan Change ke nol saat
  disconnect/blur/suspend konsol (`cancelAllInput`).
  Loop3 fix Dot PR #85 loop2 (88/100, 2 P2 sekelas;
  repro sebelumnya tertutup): rekonsiliasi penerima
  Begin CAS sampai stabil sebelum held didaftarkan —
  Cancel cleanup yang meng-unbind/me-rebind/men-Destroy
  tombol penerima lain (sudah Begin, belum Begin, rantai
  tiga penerima, penerima Sink) kini Cancel tepat sekali
  untuk instans basi dan pengganti tidak ikut press lama,
  bukan End yatim ke instans ter-unbind; dan pulsa lompat
  ButtonA Pass dimiliki per pad pemiliknya —
  `invalidatePad` membuang pulsa pad yang putus saja,
  blur/konsol membuang semuanya, movement hanya
  menghormati pulsa poll ini yang pemiliknya masih
  connected, jadi survivors-only movement sesudah
  disconnect tidak melompat dari pad putus sedangkan
  pulsa pad bertahan (termasuk ack basi/replay
  Begin+End) tetap tepat sekali.
  Loop4 fix Dot PR #85 (89/100 CHANGES REQUESTED, 1 P2
  end-to-end; CAS + disconnected-owner pulse tertutup,
  exact-head CI sebelumnya 1009 passed + 1 skipped):
  pulsa lompat diskret tidak lagi hidup di snapshot
  gerak replaceable — `movement()` mengalihkan pulsa
  per pemilik (`jumpPulses`, level ditahan terpisah di
  `jump`) ke `JumpPulseLatch` renderer, publish
  berikutnya (survivors-only disconnect pad lain, poll
  netral) tidak menimpanya, dan hanya fixed step avatar
  yang mengonsumsi capture frame itu tepat sekali
  (frame 0-step/async terbuang tidak mengonsumsi;
  coalesce semua pulsa tertangkap jadi satu lompat per
  tick, pulsa pemilik baru sesudah capture menunggu
  frame berikut, pemilik sama coalesce entri tertangkap).
  Cancel pemilik disconnect/blur/konsol sebelum tick
  membuang latch pemilik itu/semuanya, reconnect index
  sama tidak menghidupkan id lama, held jump tidak
  berubah. Audit kelas yang sama: satu-satunya one-shot
  yang menyeberangi snapshot replaceable adalah pulsa
  ini; Space tap yang lepas sebelum tick/ack CAS Pass
  ikut di-latch dan prompt tap sebelum ack di-replay
  berpasangan keyDown+keyUp, sedangkan
  wheel/pointer/mouse-move adalah event langsung/
  delta terakumulasi, bukan snapshot.
  Fix lanjutan Dot PR #85 (88/100 CHANGES REQUESTED,
  2 P2 independen; latch pulsa loop4 tertutup,
  exact-head CI sebelumnya 50047949982 hijau 1012
  passed + 1 skipped, 31 tes input): Space di-gate per
  press sampai ack CAS press yang sama — level fisik
  belum ter-ack tidak masuk avatar (capture segar
  sesudah keydown sebelum ack tidak takeoff, ditahan
  banyak frame sebelum Sink tetap nol), Pass press
  yang sama = level disetujui + pulsa coalesce tepat
  satu lompat (termasuk ack sesudah mendarat dan tap
  lepas sebelum ack), Sink/processed/cancel blur/
  konsol/ack gagal = nol, tanpa binding CAS ack Pass
  jadi lompat default sesudah ack, binding muncul/
  hilang di tengah press hanya menilai press
  berikutnya, ketik TextBox processed bukan press
  avatar; dan target prompt keyboard dipin saat
  keydown lalu direvalidasi saat ack Pass tanpa
  fallback prompt lain (tap A lalu B terdekat saat ack
  = B nol trigger, tanpa prompt saat press lalu B
  muncul = nol, target destroy/disable/keluar jarak/
  ganti tombol = nol, identitas pin stabil melewati
  rebuild overlay, hold dihitung dari ack dan hold
  lepas sebelum ack nol, prompt tombol Space berbagi
  gate ack yang sama dengan lompat).
  Bukti: 33 tes input (2 regresi gate/ack Dot 88) +
  25 tes prompt (3 regresi pin replay) termasuk
  benchmark dispatch 200 aksi median ~13 ms
  (shared-machine), exporter Lune kasus M,
  `npm run proof:input-context` 10/10 assertion
  (SwiftShader, bukan GPU asli), full suite lokal 49
  file: 1018 passed, 0 skipped, 1018 total; build
  produksi lulus. Paritas Studio PC belum diverifikasi.
  Loop5 fix Dot PR #85 (88/100, 2 P2): (P2-1) revalidasi
  replay prompt tidak lagi membuang salinan client bundle
  begitu saja — jalur bersama `replayPinnedPromptAfterCas`
  mereplikasi server->client, snapshot server lalu client
  terakhir, lalu merge `requireClientAgreement`: prompt
  bundle hanya lolos bila salinan client ada dan sepakat
  field aktivasi (Enabled/tombol/durasi/jarak/LOS/klik/
  eksklusivitas/parent/posisi), jadi callback CAS Begin
  yang mengganti tombol client E->F + Pass membuat pin E
  basi = nol Triggered walau server tetap E; dispatch
  Triggered bundle menolak divergensi yang sama sebelum
  konteks mana pun di-fire. Merge render biasa tetap
  server-otoritatif (B1). (P2-2) kredit hold interval
  ack->snapshot dihapus: hold dihitung mulai replay
  sesudah revalidasi, hanya frame terpantau target
  terlihat yang mengkredit, frame tengah target hilang
  me-reset, press hold yang lepas selama snapshot pending
  tidak trigger. Bukti terpisah: 33 tes input, 27 tes
  prompt (2 regresi loop5: merge agreement + integrasi
  dua konteks CAS E->F/disable/storage + kontrol positif;
  regresi hold frame-tengah di tes pin), full suite lokal
  49 file: 1020 passed, 0 skipped; build produksi lulus.
  Paritas Studio PC belum diverifikasi.
  Loop6 fix Dot PR #85 (88/100, 2 P2): (P2-1) clamp frame
  pertama hold dipulihkan tanpa kredit ack — frame dt>0
  pertama sesudah aktivasi (replay/keyboard/pointer) hanya
  mengkredit irisan interval sejak aktivasi, bukan seluruh
  dt sejak render sebelumnya, jadi replay di ujung interval
  100 ms tidak menyelesaikan prompt 50 ms pada frame
  berikutnya; update refresh dt=0 tidak menghabiskan clamp,
  interval frame sesudahnya mengkredit dt penuh. (P2-2)
  snapshot aktivasi yang diterima dibawa sampai selesai:
  field kualifikasi (Enabled/tombol/durasi/jarak/LOS/klik/
  eksklusivitas/parent/posisi) yang berubah di tengah hold
  me-reset hold + menuntut press baru, termasuk perubahan
  server HoldDuration 0,2->1 yang tereplikasi sehingga
  kedua salinan sepakat nilai baru; snapshot yang sama
  diteruskan overlay ke dispatch, yang menolak konfigurasi
  terkini yang berbeda darinya (bundle + runtime) walau
  antar salinan sepakat. Nama/teks/uiOffset bukan field
  kualifikasi. Bukti terpisah: 33 tes input, 30 tes prompt
  (3 regresi loop6: snapshot lambat ujung interval 100 ms,
  audit field kualifikasi, integrasi dua konteks perubahan
  konvergen tengah hold + dispatch snapshot basi + kontrol
  positif tak berubah + runtime), full suite lokal 49 file:
  1023 passed, 0 skipped; build produksi lulus. Paritas
  Studio PC belum diverifikasi; jangkar prompt yang bergerak
  >1e-6 stud di tengah hold me-reset konservatif.
  Loop7 fix Dot PR #85 (88/100, 2 P2): (P2-1) ujung clamp
  frame pertama hold adalah timestamp batas frame yang sama
  dengan yang menghasilkan dt, bukan jam sesudah proyeksi —
  aktivasi 97, batas frame 100, proyeksi selesai 130 kini
  mengkredit 3 ms (bukan 33 ms), frame berikutnya batas 132
  total 35 ms <= elapsed sejak aktivasi, prompt 50 ms tidak
  selesai pada elapsed nyata 36 ms; kredit antar frame tidak
  tumpang tindih. (P2-2) fingerprint konfigurasi aktivasi
  yang diterima dibawa ke otoritas dan dicek ulang di Luau
  dalam dispatch yang sama tepat sebelum Triggered di-emit
  (server bundle, pemilik runtime, salinan client), jadi
  update normal yang mengubah HoldDuration selama host
  menunggu snapshot konteks lain tidak meng-emit aktivasi
  konfigurasi lama dari perbandingan entry basi. Jaminan
  persis: atomik per konteks, bukan antar dua konteks
  bundle — perubahan sebelum cek server = nol
  Triggered/TriggerEnded kedua konteks; perubahan salinan
  client sesudah server meng-emit tapi sebelum cek client =
  Triggered+TriggerEnded server saja, client nol. Bukti
  terpisah: 33 tes input, 31 tes prompt (tes timing loop6
  diperluas jam proyeksi terpisah 130/133 vs batas frame
  100/132; 1 regresi loop7 deterministik: respons snapshot
  ditahan sementara update normal mengubah HoldDuration
  bundle + runtime = nol Triggered/TriggerEnded, kontrol
  positif tak berubah, batas non-atomik server-saja), full
  suite lokal 49 file: 1024 passed, 0 skipped; build
  produksi lulus. Paritas Studio PC belum diverifikasi.
- GUI advanced lokal (slice17, ADR-0054): layout mirror
  Luau=DomHud (flow hanya GuiObject Visible, UIPadding ikut
  AutomaticSize/canvas, UIGrid fit, UIList Wraps +
  ItemLineAlignment, tie-break deterministik),
  AbsoluteContentSize/AbsoluteCanvasSize/
  AbsoluteWindowSize/TextBounds/TextFits read-only,
  ScrollingFrame arah/elastic/scrollbar + scroll pengguna
  ke CanvasPosition tanpa echo loop, TextBox editable
  input/textarea asli (Focused/FocusLost/CaptureFocus/
  ReleaseFocus/IsFocused, ClearTextOnFocus, Enter/Escape,
  kursor/seleksi), pointer MouseEnter/Leave/Down/Up tanpa
  dobel klik, ImageButton Hover/Pressed/AutoButtonColor/
  ImageRect/SliceCenter/ResampleMode, UIStroke
  LineJoinMode/ZIndex, UIScale berporos AnchorPoint, dan
  ViewportFrame+WorldModel+Camera dengan canvas 2D
  software projection deterministik (cap 256 part,
  shading Ambient/LightColor/LightDirection, dirty GUI
  untuk mutasi part/kamera). Exporter allowlist + aset
  hover/scrollbar, Studio create 19 kelas GUI, save-back
  Rojo (CurrentCamera tidak terbaca refleksi Lune =
  warning jujur + fallback Camera descendant pertama).
  Bukti: 26 tes baru termasuk benchmark layout 500 anak
  median ~7 ms dan poligon viewport 256 part median
  ~1,1 ms (shared-machine) + round-trip Rojo+Lune,
  exporter Lune kasus L, `npm run proof:gui-advanced`
  10/10 assertion (SwiftShader, bukan GPU asli), full
  suite 48 file / 981 tes PASS. Loop Dot PR #84
  (80/100, 3 P2): extent spacer ScrollingFrame
  dimaterialisasi sebelum scroll/retry (ter-clamp extent
  atau tersembunyi = pending retry, dibatalkan scroll
  pengguna; extent AutomaticCanvasSize dari konten
  anak), seq authored script terpisah dari seq ack
  pengguna untuk CanvasPosition/TextBox.Text (reset
  same-turn sesudah ack diterapkan, ack
  basi/superseded tidak me-rewind, tulis nilai sama
  menaikkan seq + dirty GUI), dan TextBox wrapper div
  dengan editor input/textarea native sebagai saudara
  anak GuiObject bersarang (label ter-render, klik
  tembus ke editor, MultiLine mengganti editor saja
  menjaga fokus/nilai/seleksi). Loop2 Dot PR #84
  (89/100, 1 P2): swap MultiLine bersamaan reset
  authored ke teks identik tidak lagi menghidupkan
  draft lokal — nilai dipilih sekali sebelum refocus,
  authored segar menggugurkan draft+seleksi, authored
  superseded/tanpa authored segar mempertahankan
  draft, snapshot identik tanpa refocus/event baru
  (tes kombinasi native Luau -> snapshot -> DomHud).
- Constraint physics lokal (slice16, ADR-0053): solver
  rigid-body deterministik fixed-step 1/60 (2 substep, XPBD-ish)
  untuk WeldConstraint, HingeConstraint, SpringConstraint,
  RopeConstraint, RodConstraint, BallSocketConstraint,
  PrismaticConstraint, CylindricalConstraint, dan Torque
  (motor/servo/limit/restitusi/winch/twist/RelativeTo subset
  authored), gravitasi + kontak AABB + FallenPartsDestroyHeight,
  cap 512 body dinamis/1024 constraint, lifecycle dirty
  late-ref/reparent/destroy, capture advance tepat 1 detik,
  datamodel Luau kelas Constraint + enum ActuatorType/
  ActuatorRelativeTo + AssemblyLinearVelocity/AngularVelocity
  alias Velocity/RotVelocity + Mass/AssemblyMass/
  AssemblyRootPart/Current* read-only, exporter allowlist
  sembilan kelas, Studio create sembilan kelas, dan save-back
  Rojo (Weld/Motor6D tetap cut-list; refleksi Lune
  MaxFrictionTorque/Weld Enabled/Attachment.Position memberi
  warning jujur). Loop Dot PR83 (86/100, 2 P2): metadata
  assembly (Mass/AssemblyMass/AssemblyRootPart/velocity)
  diantrekan terpisah dari pose — member lama+baru, split
  anchored, toggle Anchored, massa berubah, dan body runtime
  baru terbaca segar di server+client tanpa menunggu langkah
  solver; tulis Attachment.Axis/SecondaryAxis mempertahankan
  sumbu tertulis persis (oblique/parallel), membangun ulang
  sumbu lain ortonormal, translasi tetap, nilai invalid
  ditolak tanpa mutasi dan tetap masuk dirty CFrame.
  Bukti: 15 tes baru termasuk end-to-end Luau,
  benchmark solver CPU, dan round-trip Rojo+Lune, exporter
  Lune kasus K, `npm run proof:constraints-physics` 7/7
  assertion (SwiftShader median 2,4 FPS, bukan GPU asli),
  full suite 47 file / 955 tes PASS.
- Animation + Animator keyframe lokal (slice15, ADR-0052):
  registry animasi untuk Animation/Animator/AnimationTrack/
  KeyframeSequence authored/runtime (klip manifest JSON lokal
  saja, AnimationId cloud ditolak placeholder tanpa fetch, atau
  KeyframeSequence instance lokal), sampling pose easing
  Linear/Constant/Cubic/CubicV2/Elastic/Bounce, blend
  AnimationPriority + weight/coverage menimpa pose prosedural
  rig R6/R15 dengan mapping antar-rig, Play/Stop/AdjustSpeed
  (reverse)/AdjustWeight/seek/loop sebagai perintah dirty
  eksplisit, event Played/Stopped/Ended/DidLoop/KeyframeReached/
  marker ke Luau (batas awal sesi Play saat Animator held di
  storage ditunda satu entry niat awal/ujung/detik-tengah,
  fire tepat sekali saat eligible termasuk load selesai saat
  held dan reverse start; swap klip berdurasi beda saat held
  resolve niat + posisi track ke klip aktual, tanpa marker
  basi di detik klip lama), track
  logis server+client tidak double-blend,
  lifecycle reparent/destroy, capture advance deterministik
  0,5 detik, datamodel Luau kelas/enum animasi terverifikasi
  Lune, exporter allowlist + manifest kind animation, Studio
  create tujuh kelas, dan save-back Rojo. Bukti: 18 tes baru
  termasuk end-to-end Luau dan round-trip Rojo+Lune, exporter
  Lune kasus J, `npm run proof:animation-local` 6/6 assertion
  (SwiftShader median 1,3 FPS, bukan GPU asli), full suite
  46 file / 940 tes PASS.
- Sound + SoundGroup lokal spasial (slice14, ADR-0051): registry
  audio WebAudio untuk Sound authored/runtime (manifest lokal
  `.wav`/`.mp3`/`.ogg` saja, URL cloud/traversal ditolak
  placeholder tanpa fetch, buffer cache per URL), spasial
  deterministik gain rolloff empat `RollOffMode` x Volume x
  SoundGroup.Volume x `SoundService.RolloffScale` + pan stereo
  kamera, global di SoundService/GUI, ditahan di storage sampai
  reparent masuk Workspace, Play/Stop/Pause/Resume sebagai
  perintah dirty eksplisit, loop/pitch/volume/seek dirty tanpa
  restart yang tidak perlu, event host Loaded/Ended/DidLoop ke
  Luau (`IsLoaded`/`TimeLength` nyata), capture/proof mute
  deterministik dengan statistik gain/pan, datamodel Luau
  menambah SoundGroup + skema/enum audio terverifikasi Lune,
  exporter allowlist penuh + Ref SoundGroup, Studio create
  Sound/SoundGroup, dan save-back Rojo. Bukti: 10 tes baru
  termasuk end-to-end Luau dan round-trip Rojo+Lune, exporter
  Lune kasus I, `npm run proof:sound-local` 6/6 assertion
  (SwiftShader median 1,3 FPS, bukan GPU asli), full suite
  45 file / 918 tes PASS.
- MeshPart + SpecialMesh FileMesh lokal (slice13, ADR-0050):
  registry mesh renderer untuk MeshPart authored/runtime dan
  SpecialMesh/BlockMesh/CylinderMesh (FileMesh OBJ/glTF lokal
  lewat manifest, primitif MeshType prosedural, Scale/Offset/
  VertexColor/TextureId, DoubleSided, dirty MeshId swap generasi,
  budget segitiga per tier + RenderFidelity, accounting tepat
  sekali), manifest lokal-saja ditegakkan validator/exporter/
  renderer (URL cloud/traversal ditolak placeholder, URI eksternal
  glTF dibatasi relatif same-origin), datamodel Luau menambah
  hierarki DataModelMesh + enum MeshType/CollisionFidelity/
  RenderFidelity dan MeshPart creatable, exporter allowlist penuh
  (MeshPart keluar cut-list), Studio create empat kelas, dan
  save-back Rojo (CollisionFidelity lossy ter-warning karena Lune
  tidak bisa membacanya kembali dari .rbxl). Collider MeshPart
  tetap kotak Size untuk semua CollisionFidelity; Bevel/Bulge
  bentuk dasar fallback ber-warning. Bukti: 11 tes baru termasuk
  end-to-end Luau dan round-trip Rojo+Lune, exporter Lune kasus H,
  `npm run proof:meshpart-local` 6/6 assertion piksel
  (SwiftShader median 1,3 FPS, bukan GPU asli), full suite
  44 file / 907 tes PASS.
- ParticleEmitter, Beam, dan Trail runtime (slice12, ADR-0049):
  exporter membawa properti penuh tiga kelas (keluar cut-list),
  datamodel Luau menambah Trail + skema/enum efek dengan default
  terverifikasi Lune dan `Emit()` nyata, renderer registry efek
  dengan jangkar part/attachment/PrimaryPart, simulasi partikel
  fixed-step RNG deterministik per emitter, capture maju sekali
  1,5 detik, ribbon Beam Bezier dan riwayat Trail, cap per tier
  kualitas, dirty lifecycle per properti, Studio create
  Attachment/efek, dan save-back sequence Rojo. Texture bawaan
  memakai sprite prosedural, texture kustom tanpa aset lokal dan
  flipbook menjadi fallback ber-warning; Fire/Smoke/Sparkles tetap
  tidak dirender. Bukti: 18 tes baru termasuk end-to-end Luau,
  exporter Lune kasus G, round-trip Rojo+Lune, dan
  `npm run proof:particles-beams` 7/7 assertion piksel
  (SwiftShader, bukan GPU asli).

### Fixed

- DidLoop basi seek/restart frozen Sound (Dot PR #81 loop3,
  89/100, 1 P2, ADR-0051): validitas DidLoop tertunda sebelumnya
  terikat generasi source fisik yang dipertahankan freeze, jadi
  seek/restart saat frozen (tanpa source fisik yang berhenti)
  tidak membatalkan DidLoop lama dan event basi terkirim sesudah
  timeline berganti. Identitas timeline kini terpisah dari
  source fisik: freeze/unfreeze polos mempertahankan timeline
  (DidLoop sebelum freeze tetap sah), baseline segar
  (seek/restart/load/Looped baru) serta Pause/Stop/Playing=false
  mengganti timeline sehingga DidLoop lama gugur. +1 tes regresi
  (seek frozen + restart frozen: event lama tidak terkirim,
  tepat satu DidLoop loopCount 1 di batas berikutnya), gagal di
  kode sebelumnya; full suite 45 file / 922 tes PASS, build
  produksi PASS.
- Admission memo basi + DidLoop seek Sound (Dot PR #81 loop2,
  86/100, 2 P2, ADR-0051): keputusan admission PCM sebelumnya
  dimemo per load bersama, jadi waiter tertunda yang callback-nya
  jalan sesudah buffer dievikt idle menghidupkan lagi buffer
  evikt melewati budget 256 MiB bersama pinned. Admission kini
  dinilai saat waiter benar-benar jalan — buffer yang tidak lagi
  ditahan wajib re-admit terhadap retained + pinned saat ini
  (ditolak `sound-over-budget` bila tidak muat, retry saat pinned
  berhenti), buffer bersama yang masih ditahan tetap diterima
  tanpa biaya tambahan. Seek/TimePosition awal looped melewati
  durasi sebelumnya menyimpan offset mentah dengan loopCount
  nol, jadi update pertama mem-fire DidLoop semu untuk batas
  yang tidak dilewati playback; baseline segar (seek, Play, load
  baru, Looped baru dinyalakan) kini menormalisasi offset modulo
  durasi + loopCount nol — tanpa event saat seek, tepat satu
  DidLoop loopCount 1 di batas berikutnya (resume/freeze tetap
  mempertahankan timeline + loopCount). +2 tes regresi (waiter
  PCM tertunda sesudah eviksi + retry re-admit; seek + posisi
  awal looped melewati durasi tanpa event lalu satu batas),
  keduanya gagal di kode sebelumnya; full suite 45 file / 921
  tes PASS, build produksi PASS.
- PCM budget + capture freeze Sound (Dot PR #81, 86/100, 2 P2,
  ADR-0051): anggaran PCM decoded sebelumnya estimasi durasi
  stereo 48 kHz yang hanya mengevikt sesudah decode, jadi buffer
  pinned bermain bisa menahan retained melewati 256 MiB tanpa
  batas dan ledger byte basi saat cache dievikt. Admission kini
  menghitung byte aktual AudioBuffer (`length` x kanal x
  float32) dari buffer yang benar-benar ditahan cache + state,
  buffer bersama dihitung sekali, idle tertua dievikt
  (`unloaded`), pinned bermain/jeda/pending/frozen tidak
  dievikt, dan kandidat yang tidak muat bersama pinned ditolak
  fallback `sound-over-budget` tanpa di-cache (retry admission
  saat pinned berhenti); statistik `pcmBytes`/`pcmBudgetBytes`.
  Capture freeze sebelumnya bergantung `suspend()` fisik:
  transisi tertunda membiarkan posisi maju dan suara selesai
  (`Ended`) di tengah capture. Mute kini membekukan timeline
  logis sinkron (source berhenti, offset mentah + loopCount
  dipertahankan, status tetap playing, slot cap frozen
  terpesan, suara baru selama capture frozen tanpa source),
  unmute lanjut tepat dari offset beku; suspend/resume fisik
  hanya penghematan terserialisasi. +2 tes regresi (admission
  aktual/bersama/pinned/eviksi/retry; suspend+resume tertunda
  posisi beku tanpa completion + seek frozen + loopCount);
  full suite 45 file / 919 tes PASS, build produksi PASS.
- Admission budget mesh desktop Precise (Dot PR #80, 89/100, P2,
  ADR-0050): plafon admission cache per scene dan guard loader
  sebelumnya 100.000 (budget Automatic desktop), jadi mesh
  100–125k selalu ditolak saat load dan budget efektif Precise
  desktop 125.000 (100k x 1,25) tidak pernah tercapai. Plafon kini
  `MESH_ADMISSION_TRIANGLE_LIMIT` yang diturunkan dari budget
  desktop x multiplier Precise dan dipakai bersama cache, guard
  loader, dan perhitungan budget sync; `LocalMeshCache` tidak lagi
  punya plafon default sendiri (API legacy V3 tetap eksplisit
  50.000). Mesh 105k di desktop kini ditahan: Automatic placeholder
  `mesh-over-budget`, ganti `RenderFidelity` ke Precise rendered
  tanpa reload, kembali ke Automatic placeholder lagi; admission
  tepat 125.000 diterima dan 125.001 ditolak tercache tanpa load
  ulang. +1 tes boundary; full suite 44 file / 907 tes PASS,
  build produksi PASS.
- Riwayat Trail menyambung gap jangkar invalid (Dot PR #79
  loop4, 89/100, P2, ADR-0049): strip Trail kini terikat
  identitas binding kedua endpoint (rantai parent Attachment0/1
  menuju part akhir + part akhir/`PrimaryPart`). Binding hilang
  — Ref nil/hilang, endpoint atau Trail keluar Workspace,
  `PrimaryPart` di storage, `Enabled=false` — atau berubah —
  ganti Ref, attachment pindah part, ganti `PrimaryPart` —
  mereset riwayat dan mengosongkan `drawRange`, jadi reattach
  jauh (termasuk binding identik yang kembali) memulai strip
  segar dari satu titik dan gerak berikutnya hanya menggambar
  vertex di lokasi baru, tanpa segmen jembatan ke lokasi lama.
  Teleport sah dengan binding yang sama tidak pernah invalid
  tetap mempertahankan riwayat sebagai segmen panjang; kalah
  cap ribbon juga bukan gap binding. Rekonsiliasi berjalan di
  dirty sync dan langkah simulasi. Regresi: 1 tes baru di
  `test/particles-beams.test.ts` (18 tes; vertex + `drawRange`
  sesudah reattach/gerak baru untuk Ref hilang, ganti endpoint,
  disable, Trail keluar Workspace, attachment pindah part,
  `PrimaryPart` storage, dan ganti `PrimaryPart`, plus teleport
  binding sama), full suite 43 file / 896 tes
  PASS, build produksi PASS.
- Jangkar `PrimaryPart` di luar Workspace tetap ter-resolve
  (Dot PR #79 loop3, 89/100, P2, ADR-0049): resolver efek kini
  memvalidasi part akhir jangkar benar-benar descendant
  Workspace, bukan hanya rantai parent efek/attachment — lompatan
  Model → `PrimaryPart` ke part di storage (handle scene tetap
  ada) tidak lagi menjadi jangkar ParticleEmitter maupun
  Attachment Beam/Trail. Selama `PrimaryPart` di storage emitter
  tidak spawn dan `Emit` batch yang sama ditolak, Beam/Trail
  sembunyi, accounting authored `nonRendered` +
  `effect-no-anchor`/`effect-no-attachment`; `PrimaryPart` yang
  sama kembali ke Workspace menghidupkan lagi dengan sampel
  `VelocityInheritance` ter-reset (binding terputus selama di
  storage), jadi kecepatan lama dan lompatan keluar/masuk tidak
  diwarisi. Regresi: 1 tes baru di
  `test/particles-beams.test.ts` (15 tes; authored storage +
  runtime keluar/kembali part yang sama), full suite 43 file /
  895 tes PASS, build produksi PASS.
- Sampel `VelocityInheritance` basi sesudah reattach jangkar
  (Dot PR #79 loop2, 89/100, P2, ADR-0049): sampel kecepatan
  jangkar kini terikat identitas binding (rantai parent menuju
  part akhir + part akhir/`PrimaryPart`); binding hilang atau
  berubah — pindah langsung antar attachment/part, jangkar hilang
  lalu reattach, attachment pindah part, ganti `PrimaryPart` —
  mereset kecepatan warisan ke nol dan menjadikan posisi jangkar
  baru baseline sampel sebelum burst `Emit` batch yang sama,
  sehingga partikel di jangkar diam tidak lagi mewarisi kecepatan
  jangkar lama atau lompatan posisi reattach. Regresi: 1 tes baru
  di `test/particles-beams.test.ts` (14 tes; empat jalur reattach,
  posisi partikel `Emit` tetap di jangkar diam), full suite 43
  file / 894 tes PASS, build produksi PASS.
- Tiga P2 efek visual (Dot PR #79, 82/100, ADR-0049): texture
  async kini berguard generasi per efek — hasil basi (diganti, id
  sama diminta ulang, atau tiba sesudah Destroy) dibuang saat
  tiba, texture terpasang yang terganti dibuang tepat sekali, dan
  kegagalan basi tidak menurunkan bucket; toggle `LockedToPart`
  mengonversi posisi+kecepatan partikel hidup antara ruang dunia
  dan lokal jangkar dua arah tanpa lompatan di jangkar terotasi;
  sampling Trail memakai displacement endpoint terbesar, bukan
  midpoint, sehingga rotasi di tempat 90 derajat tersampling dan
  tetap kedaluwarsa menurut `Lifetime`. Regresi: 3 tes baru di
  `test/particles-beams.test.ts` (13 tes), full suite 43 file /
  893 tes PASS, build produksi PASS.
- Rig NPC runtime beku setelah anchor di-Destroy (Dot PR#78,
  89/100, P2, ADR-0048): `Torso`/`UpperTorso` yang hancur dulu
  hanya melepas mesh anchor, tetapi pose rig tidak lagi punya
  sumber transform sehingga NPC tampak diam sementara
  HumanoidRootPart dan `MoveTo` terus berjalan sampai
  `MoveToFinished`. Transform rig relatif tiap proxy
  anggota/HumanoidRootPart hidup kini direkam tiap sinkron
  visual; anchor hancur diteruskan proxy hidup pertama
  (HumanoidRootPart, lalu Head/LowerTorso/anggota lain) dengan
  offset+rotasi terekam dan skala terakhir, termasuk gerak pada
  batch Destroy yang sama. HumanoidRootPart hancur/diganti hanya
  mengganti binding pengikut tanpa membongkar rig, dan anchor
  pengganti mengambil alih pose lagi. Regresi: unit R15
  (offset+rotasi, fallback Head, HRP/anchor pengganti, snapshot
  basi) dan end-to-end Luau → WorldBridge → scene R6 yang
  menghancurkan Torso di tengah rute — mesh rig mengikuti HRP
  tiap frame, pose jalan berlanjut, `MoveToFinished(true)`.

- Sampel terrain ragged di atas cap tanpa support (Dot PR#77
  loop2, 89/100, P2, ADR-0047): jalur grid ter-sample dulu
  mengubah sel `heights` hilang (baris pendek ragged) menjadi
  0 — fallback visual mesh — sehingga collision memberi
  lantai palsu y=0 di sel tanpa data, terutama bila bundle
  tidak membawa `solidMask`. Fallback visual dan mask support
  kini terpisah: vertex mesh tetap tergambar 0 (bidang
  kontinu), tapi `heights` ter-sample mempertahankan sel
  hilang sebagai NaN dan mask support diturunkan eksplisit
  per sampel (heights finite + material bukan `Air` +
  `solidMask` bundle bukan `false`), jadi sampel hilang
  tanpa support dan tetangga yang ada tetap support, persis
  perilaku ragged grid tidak ter-sample. Regresi: grid 512
  kolom, baris tengah pendek, tanpa `solidMask` — sampel
  hilang `null`, tetangga kiri/atas/bawah tetap 6, fallback
  spawn tidak memilih sel hilang, vertex visual tetap 0.
- Terrain mesh/collision + save-back strict (Dot PR#77, 88/100,
  2 P2, ADR-0047): cap segmen mesh naik 192 -> 256/sumbu dengan
  definisi sampling bersama (`src/bundle/terrainGrid.ts`)
  sehingga puncak grid 256 kolom (maksimum agregasi exporter)
  tidak lagi terlewat mesh sementara collision grid penuh
  memberi lantai tak terlihat; grid di atas cap di-sample
  indeks yang sama persis untuk vertex mesh dan heightfield
  collision (kolom terlewat hilang dari keduanya). Save-back
  mode file asli kini strict soal preservasi Terrain:
  menghapus/menduplikat/me-reparent instance Terrain ditolak
  `diffBundles` walau `terrainProxy` disalin utuh, dan
  `terrainProxy` hasil reimpor yang berbeda/hilang
  menggagalkan `exportBundleDiff` (error, bukan warning);
  download rekonstruksi Rojo tetap lossy terpisah dengan
  warning eksplisit.

- Teardown server saat visual client hidden (Dot PR76 loop3,
  89/100, P2): filter renderer untuk part yang salinan
  client-nya di-Destroy / di-Parent keluar Workspace lokal
  kini hanya menahan resurrection update (entry server hidup
  in-Workspace: gerak/reparent-di-dalam). Teardown otoritatif
  server (`Destroy()` / Parent keluar Workspace) diteruskan
  ke renderer, jadi proxy + slot instanced/merged part yang
  sudah mati benar-benar dibongkar/diputus, bukan tertinggal
  sebagai handle basi yang visual lamanya bisa bangkit.
  `Destroy()` server juga membersihkan generasi status
  hidden-nya, jadi part baru berikutnya tidak tertekan status
  generasi lama; collider dicabut dan label tetap suppressed
  sampai reappearance sah. Regresi: parent-out lokal ->
  gerak server terfilter -> server Destroy -> proxy/slot/
  collider bersih -> Parent-back replica lama tidak
  menghidupkan visual -> part baru server tampil segar.
- Lifecycle visual client (Dot PR76 loop2, 89/100, P2):
  salinan client part yang di-`Destroy()` / di-Parent keluar
  Workspace oleh script lokal kini dicatat sebagai status
  visual terpisah (`clientVisualHidden`) — grid occlusion
  label + kamera tidak lagi terhalang dinding yang visualnya
  sudah hilang, dan entry server berikutnya (gerak CFrame /
  reparent di dalam Workspace / remove+create ter-coalesce
  satu flush) tidak menghidupkan lagi proxy renderer-nya.
  Collider fisik otoritas server dipertahankan persis
  (box/CanCollide/CanTouch; avatar tetap terblokir), dan
  hanya reappearance sah yang me-reset status: Parent client
  kembali ke Workspace, atau transisi server keluar->masuk
  Workspace di flush terpisah (remove+create replikasi,
  termasuk reset override label destroyed). Renderer juga
  menyembunyikan/menampilkan lagi proxy + slot
  instanced/merged saat Parent keluar/masuk Workspace.
- Occlusion label: `CanQuery` masuk dirty queue Luau (toggle
  `CanQuery` saja tanpa CFrame kini sampai ke bridge/grid;
  sebelumnya terfilter `DIRTY_KEYS` dan eligibility occlusion
  basi selamanya), dan eligibility occluder memakai
  transparansi efektif `Transparency` +
  `LocalTransparencyModifier` — dinding yang di-fade lokal
  client tidak lagi meng-occlude label normal
  (non-AlwaysOnTop) dan atap `CanCollide=false` yang di-fade
  tidak menarik kamera, tanpa mengubah collider fisik
  (box/CanCollide/CanTouch tetap otoritas server; merge bridge
  per-property supaya gerak CFrame server tidak menimpa
  fade/CanQuery lokal). Fix Dot PR76 (88/100, 2 P2, ADR-0046).

### Added

- Lampu terarah dan rig NPC runtime (ADR-0048, slice11):
  `SpotLight`/`SurfaceLight` authored dan runtime hidup lewat dirty
  per properti, dengan arah `Face`, `Angle`, serta cap 12 aktif
  lintas jenis bersama `PointLight`. `Shadows` pada ketiga kelas
  mengikuti cap low/standard/desktop 0/2/4 dan `GlobalShadows`.
  SurfaceLight adalah kerucut lebar, bukan emitor area. Studio lokal
  bisa membuat/mengedit kedua lampu terarah; round-trip Rojo/Lune
  teruji. NPC `Instance.new`/`Clone` dengan set R6/R15 lengkap
  mendapat rig jalan/idle tanpa proxy anggota dobel, termasuk saat
  `MoveTo` (tetap garis lurus). Accessory baru pada NPC runtime
  belum menempel. Bukti: tes lifecycle dan waypoint, exporter Lune,
  serta `npm run proof:lights-npc` (piksel termasuk bayangan dan
  benchmark SwiftShader; bukan paritas Studio PC atau FPS GPU asli).
- Terrain voxel heights + water (ADR-0047, slice10): exporter
  Lune kini men-decode SmoothGrid Terrain (RLE chunk 32^3,
  occupancy + shoreline water) menjadi `terrainProxy`
  heightfield — `heights` permukaan solid/bed, `materials` per
  kolom (termasuk `Water`/`Air`), `waterHeights` permukaan air +
  `solidMask` kolom tanpa lantai solid (field schema baru,
  opsional; bundle lama tetap valid) —
  bukan lagi `null` cut-list. Renderer menggambar quad air di
  `waterHeights` dan kolom `Air` sebagai dasar gelap; avatar
  ber-collision dengan heightfield (landing/snap/support,
  tebing memblokir, spawn tertanam terangkat, `Touched`
  Terrain, berdiri di bed danau; renang tetap cut). Save-back:
  `terrainProxy` yang berubah (dirty) ditolak jelas alih-alih
  hilang diam-diam, yang tidak berubah tercatat
  `plan.terrainProxy='unchanged'` dan voxel file asli utuh.
  Validator bundle mengecek sel/cellSize/bounds terrainProxy. Bukti:
  exporter case E, unit terrain-heights, proof piksel
  `npm run proof:terrain-heights` (SwiftShader). Gua/overhang
  hilang dalam reduksi heightfield (di-warning), Raycast Luau
  masih mengecualikan Terrain.
- Occlusion label Banten + capture aerial (ADR-0046): occlusion
  Billboard/SurfaceGui DOM memakai OBB persis part (bukan AABB
  papan rotated bertumpuk yang membuat papan gerbang Banten
  `visible=0`), eligibility occluder visual (opaque
  `CanCollide=false` memblokir seperti depth buffer;
  transparan efektif >0/`CanQuery=false` tidak — perubahan semantik sadar
  dari V8), dan adornee + ancestor sendiri diabaikan
  (`adorneeAncestorIds` dari snapshot Luau). Sign 3D memakai
  polygonOffset anti z-fight papan bertumpuk. Capture per shot
  deterministik (URL + MCP): `fog=on|off|scale` (scale diskala
  jarak kamera, aerial full-map tidak blank di fogFar 950),
  preset `aerial` (hud/prompts/avatar off, billboards on, fog
  scale, overlay on; override eksplisit menang), dan label
  overlay nama sign dunia (bypass MaxDistance/backface/
  occlusion, declutter deterministik cap 64) dengan state
  `fogRange`/`aerialLabels`. Fixture regresi
  `aerial-banten-bundle.json` + bukti piksel/benchmark
  SwiftShader `npm run proof:aerial-occlusion`.

- Rig R15 prosedural 15 part bersendi (Waist/Neck/Shoulder/Elbow/
  Wrist/Hip/Knee/Ankle, 180 segitiga, tinggi 5 stud) dengan pose
  jalan/idle/lompat menekuk siku+lutut, dan pakaian klasik
  Shirt/Pants teriris kontinu ke segmen R15 (ShirtGraphic di dada
  UpperTorso). NPC R15 authored (Part/MeshPart) ter-rig berjangkar
  UpperTorso; `Humanoid.RigType` diekspor, save-back, dan hidup
  lewat dirty (ganti rig mempertahankan pakaian/aksesori/wajah/
  warna/pose), kontradiksi RigType vs set anggota dan R15 tidak
  lengkap dilaporkan sebagai warning. Player bundle dari
  `StarterPlayer.StarterCharacter`: RigType, BodyColors, Shirt/
  Pants/ShirtGraphic, Accessory, dan wajah Head dari aset lokal
  tampil di avatar player (tanpa StarterCharacter default R6);
  pakaian/aksesori/wajah/BodyColors runtime ber-parent Character
  lokal hidup lewat dirty lifecycle yang sama dengan NPC.
  Capture avatar modes dipertahankan (clean off, gameplay on,
  override `avatar=0/1` per shot) + state `avatarRig`/
  `playerRigType`. Fixture `r15-player-bundle.json` dan bukti
  piksel+benchmark SwiftShader `npm run proof:r15-player`
  (ADR-0045). Alias `BodyColors` `*Color`/`*Color3` per grup
  penulis-terakhir-menang: tulis satu alias mengkanonisasi
  pasangannya, urutan `changed` dirty satu flush A/B/A dan
  B/A/B diterapkan renderer persis penulis terakhirnya tanpa
  mengubah grup lain, authored/replikasi konvergen ke warna
  yang sama. Tulis alias bernilai sama tetap penulis terakhir
  bila pasangannya berubah (Color3 off-palette yang memetakan
  ke BrickColor yang sama, lalu BrickColor itu ditulis:
  Color3 dikanonisasi ke RGB palet di Luau, renderer, dan
  replikasi client); no-op hanya bila alias tertulis dan
  pasangannya tidak berubah (Dot PR75 loop2). Pasangan alias
  satu grup adalah satu commit atomik: kedua nilai disimpan
  dan prop commit (alias yang berubah + kunci tertulis)
  tercatat dirty + replikasi sebelum
  notifikasi pertama, dan delta replikasi client yang memuat
  kedua prop di-commit sekali per grup (bukan dua tulis
  berurutan bernilai antara) — callback `Changed`/
  `GetPropertyChangedSignal` yang menulis sekali saat
  notifikasi pertama melihat pasangan akhir dan menjadi
  penulis terakhir di nilai Luau, ekor `changed` dirty, dan
  warna renderer, di jalur lokal maupun replikasi
  server->client (Dot PR75 loop3). Label artefak
  proof mengikat shot ke file PNG dan status `complete` hanya
  untuk asersi lulus semua (Dot PR75).

- Post-processing ringan anak `Lighting`: `ColorCorrectionEffect`,
  `BloomEffect`, `BlurEffect`, `DepthOfFieldEffect`,
  `SunRaysEffect`, dan `Lighting.ExposureCompensation` diekspor,
  hidup di DataModel (dirty prop/Parent/Enabled/Destroy, merge
  per-property), dan save-back typed terverifikasi Rojo+Lune.
  Renderer bertier: low post off total (render langsung satu
  pass, nol render target), standard satu composite HDR
  (exposure+ACES+color correction+blur+FXAA 5-tap), desktop
  tambah selective bloom neon (bright-pass kanal maksimum,
  blur separabel seperempat resolusi), DepthOfField depth
  texture, dan SunRays radial; target bloom/depth hanya
  dialokasikan bila aktif dan dilepas saat turun tier/dispose.
  Seleksi per kelas deterministik (anak Lighting pertama yang
  Enabled; duplikat/luar Lighting warning, di bawah tier
  minimum fallback+warning). Capture post default on semua mode
  (`post=0` eksplisit per shot, tidak bocor antar-shot),
  `renderStats.post` melaporkan passes/targets/efek (ADR-0044).
  Seleksi memakai Lighting service kanonik DataModel
  (`GetService`): tanpa Lighting authored, efek runtime anak
  service sintetis terpilih, sedangkan efek unparented/root,
  anak Lighting liar di luar DataModel, dan parent arbitrer
  tidak terpilih (E2E dirty registry teruji; `parentId` nil
  dirty dinormalisasi ke `null`). Id service sintetis bebas
  tabrakan dengan id authored (`service:Lighting`, atau
  `service:Lighting#synthetic-N` pertama yang bebas;
  deterministik sama di Luau server/client + renderer),
  sehingga anak Folder/Lighting liar authored ber-id
  `service:Lighting` — termasuk dirty prop-only — bukan anak
  service dan dirty-nya bukan dirty service (E2E Luau tukar
  parent Folder vs `GetService` teruji). Sky/Atmosphere hidup
  memakai registry seleksi yang sama: hanya anak Lighting
  kanonik terpilih yang menggerakkan environment, duplikat/di
  luar Lighting dilacak untuk promosi saat pemenang
  destroy/reparent keluar (tanpa pengganti: Sky default,
  Atmosphere netral, kubus muka Sky build disembunyikan).
  Fix Dot PR73 loop4: visual tekstur cakram matahari/bulan Sky
  build ikut lepas ke prosedural selama Sky build tidak
  terpilih (termasuk duplikat promosi) — tidak basi tampil;
  load cakram yang settle saat seleksi pergi disimpan detach
  dan tampil lagi persis tanpa reload saat Sky build kembali,
  hasil sesudah timeout tetap dibuang, dan visual detach
  dilepas tepat sekali saat teardown.
  Proof
  piksel menambah varian terisolasi DOF-only dan SunRays-only
  (ClockTime 17,5 menghadap matahari) vs baseline semua-off
  dengan label asersi + hitungan lulus/total di laporan.

### Added (sky/glass/shadow)

- Langit bundle: skybox 6 muka `Sky` lokal (cloud/placeholder tetap
  gradien prosedural + warning, tidak pernah fetch cloud), cakram
  matahari/bulan dari `SunAngularSize`/`MoonAngularSize` dan
  ClockTime, bintang malam per tier, `Atmosphere`
  density/haze/glare/color/decay sebagai aproksimasi fog + blend
  horizon, dan moonlight malam. Kaca: depthWrite hanya opaque,
  sorting transparan far-ke-near, refleksi lingkungan per material
  (Glass/Ice/logam) termasuk jalur batch, PMREM dari skybox lokal
  atau gradien. Bayangan: filter caster per tier kualitas
  (kaca/transparan tidak membayangi solid, caster kecil hanya tier
  atas), `ShadowSoftness`, dan shadow map refresh statis hanya saat
  invalidasi. Exporter/DataModel/save-back mengenali props
  Lighting/Sky/Atmosphere (default Lune; bundle fixture typed
  terverifikasi Rojo+Lune tanpa error inti) (ADR-0043). Fix Dot
  PR66: load muka skybox job-owned (satu muka gagal membatalkan
  sibling, tekstur awal/terlambat dilepas tepat sekali, dispose
  tidak menunggu loader macet), scene sementara PMREM meminjam
  tekstur muka sehingga teardown hanya melepas geometri/material
  sementara dan target PMREM dilepas tepat sekali, serta tekstur
  matahari/bulan lokal dimuat independen dari skybox (fallback
  prosedural per cakram) dan `ready` menunggunya settle sebelum
  capture. Fix Dot PR66 loop2: tunggu tiap cakram dibatasi
  5 detik — loader yang tidak pernah settle tidak memblokir
  `ready`/kubus sehat, cakram tetap prosedural + warning
  `sky-celestial-timeout`, load dibatalkan per cakram, dan
  tekstur terlambat dibuang + di-dispose sekali (tidak dipasang
  sesudah ready); settle 1 ms sebelum batas tetap terpasang.
  Fix Dot PR66 loop3: seluruh job muka skybox dibatasi satu
  deadline 5 detik (bukan per muka) — satu muka macet tidak
  memblokir `ready` walau lima muka + kedua cakram sehat; lewat
  batas hanya job kubus dibatalkan (cakram sehat tetap
  bertekstur, tidak ikut batal/di-dispose), gradien prosedural
  tetap tampil + warning `sky-face-timeout`, muka terkumpul
  dilepas tepat sekali, dan muka terlambat dibuang + di-dispose
  sekali (tidak dipasang sesudah ready); muka terakhir settle
  1 ms sebelum batas tetap memasang kubus.

### Added (sebelumnya)

- Rig R6 NPC memakai pakaian klasik, graphic, wajah dan Handle aksesori
  dari bundle lokal; avatar player dan NPC mendapat contact shadow
  sesuai tier kualitas. Kepemilikan slot pakaian per rig deterministik
  (duplikat sejenis inaktif tidak menimpa pemenang walau load-nya
  selesai belakangan, destroy inaktif aman, destroy pemenang
  memunculkan berikutnya), reparent Shirt antar-NPC membatalkan load
  tertunda pemilik lama dan memasang di pemilik baru, publish
  MeshPart tertunda memakai dirty Color/Transparency/Size terakhir
  persis, dan bundle avatar typed terverifikasi save-back dibuka lagi
  lewat Rojo+Lune tanpa error inti (ADR-0042, Dot PR65). Pakaian yang
  sedang tampil lalu kalah slot/dipindah/detach menyimpan teksturnya
  dan tampil lagi persis tanpa reload saat pemenang dihancurkan atau
  dipindah (pelepasan tepat sekali), Parent Accessory pindah/detach
  me-rebind holder attached maupun pending tanpa menempel di rig
  lama (mesh tertunda mengikuti rig tujuan atau tersimpan sampai
  reattach), dan `ready` adalah snapshot saat diakses yang ikut
  menunggu job pengganti pakaian yang sedang berjalan (Dot PR65
  loop2). Tag template yang assetId-nya sama dengan tekstur yang
  sudah settle tidak reload, pindah Parent saja sesudah load
  pengganti dibatalkan tetap memuat template yang diinginkan
  (tekstur lama tampil sementara, dilepas tepat sekali saat
  penggantinya settle), seed pertama Handle pending memakai
  snapshot penuh walau hanya Parent yang berubah lalu partial
  berikutnya merge per-key, dan loader awal yang dibatalkan dan
  mengabaikan AbortSignal tidak memblokir `ready` (hasil
  terlambatnya tetap di-dispose) (Dot PR65 loop3). Handle yang
  Parent-nya sendiri pindah keluar Accessory membersihkan pemilik
  lama attached/pending tepat sekali (satu pemilik, satu holder;
  tujuan pending memasang holder tunggalnya, tujuan attached
  menggantikan Handle lamanya, detach ke Workspace menjadi part
  generik sekali, Accessory lama menerima pengganti tanpa
  menghidupkan Handle yang pergi, publish mesh tertunda
  terinvalidasi), dan teardown (scene dispose, Accessory/Handle
  destroy, Handle pindah/tergantikan) membatalkan race job mesh
  aksesori di `ready` dengan bucket fallback ter-account tepat
  sekali dan hasil terlambat di-dispose tanpa dipublish (Dot
  PR65 loop4). Parent otoritatif Handle yang sudah dikenal
  dipertahankan termasuk saat detach tanpa pemilik: entry props
  saja hanya men-seed parent Handle yang belum pernah terlihat,
  snapshot basi yang menyebut Accessory pending tidak
  memindahkan Handle detach Workspace dari proxy generiknya
  (material ter-update hanya dari key yang berubah, Accessory
  tetap kosong) dan tidak menghidupkan Handle yang detach
  keluar Workspace/tergantikan/pemiliknya hancur (Dot PR65
  loop5).

- Material prosedural mengulang pola per stud pada muka besar tanpa menambah
  draw call; decal mengikuti lighting, fog dan bayangan scene. Capture
  melaporkan jumlah sign worldGui terpilih yang degraded. Wedge/corner
  wedge memakai UV face-local + ekstensi metrik per muka (termasuk
  hipotenusa lereng) di jalur opaque/merged/promosi dengan diskriminator
  topologi eksplisit `tilingFace` per-vertex (stabil aspek ekstrem:
  CornerWedge pipih 1024×0.05×8 hasil promosi tidak lagi menukar sumbu
  lereng), atribut vec4 tiling per-vertex yang tak terpakai di mesh
  merged dibuang, dan `npm run proof:tiling-pixel` menegaskan
  repeat/bayangan/fog plus ROI decal lit berpasangan kontrol
  siang/malam dari piksel screenshot terikat git HEAD + digest
  sumber/dist (`--skip-build`/tree dirty ditandai unverified, tidak
  mengklaim HEAD) (ADR-0041).

- Decal dan Texture aset lokal dirender pada muka part dengan stretch atau
  tiling, mengikuti perubahan runtime dan layer capture. Shot capture diantrekan
  FIFO dengan deadline eksekusi 30 detik dan deadline absolut 90 detik sejak
  submission di tab (job kedaluwarsa dalam antrean ditolak sebelum kamera
  disentuh; kedua deadline diukur jam monotonik yang sama dan diperiksa
  ulang sesudah readiness/render/metadata, jadi timer tertunda atau stall
  sinkron tidak mengembalikan sukses terlambat), raster worldGui
  stalled/gagal diinvalidasi per refcount waiter agar retry meraster ulang,
  fallback transparan ImageLabel yang gagal fetch/decode (mis. 503) ditandai
  degraded dan di-retry pada capture berikutnya, cache inaktif dibatasi, dan
  bucket authored mengikuti renderability live (ADR-0040).

- Replikasi atribut Player server → LocalPlayer client
  (ADR-0037): delta atribut saja + sinyal AttributeChanged,
  ditemukan Ragunan HUD proof (counter HUD tidak sinkron).
- BillboardGui dan SurfaceGui dirender sebagai signage 3D dengan depth test,
  canvas texture bersama, dan batas 32 sign terdekat. Layer capture tetap
  berlaku; `?worldGui=dom` memilih fallback V8 (ADR-0039).

- HUD+prompt proof telemetry + judge generik (ADR-0036, Astra
  additions): `prompts.visibleDetails` (identitas/konfigurasi/jarak),
  `hud.visibleTexts` ter-scope ScreenGui dengan total/truncated,
  `player.attributes` server + `clientAttributes` cermin, dan
  `tools/hud-prompt-proof/judge.mjs` tiga kanal dengan regresi
  false-positive. Judge fail-closed identitas sesi runtime
  (`runtimeId`), sampel strictly newer + jendela stabilitas
  minimum, attributeSource server, dan flag truncated afirmatif
  (Dot PR59 loop1). Eksekusi browser Ragunan belum diklaim.
- Fidelitas objek RoPlay: Lighting bundle, refleksi langit prosedural, dan
  roughness/metalness Astra tanpa perubahan siluet. Tambahkan tier kualitas,
  statistik frame render, dan sampling FPS staged per shot capture/MCP
  (ADR-0038).

- Desa browser gameplay proof runner and artifact judge for fresh Chromium
  sessions, plus a read-only playable readiness and gameplay snapshot signal.
- Desa deterministic movement proof v1: pinned route, pure evidence judge with
  a physics-derived per-tick vertical continuity check, and two real-controller
  replays. On the pinned export, steering through a corridor
  waypoint and one Space pulse reach the Berry7 XZ gate from the normal spawn
  without respawn or teleport (ADR-0035).

### Fixed

- Batch bug issue #67–#71: toggle visibilitas avatar kini
  menginvalidasi shadow map statis (bayangan digambar ulang
  antar-shot capture, #67); dirty Sky/Atmosphere ber-id sama
  tetapi kelas lain ditolak registry seleksi hidup dan
  destroy/recreate id sama kembali ke default class, melengkapi
  destroy/parent-out/spare/promosi yang sudah masuk PR #73
  (#68); fetch bundle-server MCP memakai AbortSignal + deadline
  keras (health/download di dalam budget capture, body bundle
  dibaca streaming dengan cap 64MiB dan slow-loris diputus
  deadline, #69); dirty `Lighting.Ambient`/`Brightness` hidup
  memperbarui AmbientLight di tempat, termasuk dibuat saat
  build hitam dan dilepas saat kembali hitam (#70); cache
  bundle server menyimpan fingerprint exporter (isi
  `export.luau` + versi + biner Lune) dan rebuild sekali
  sesudah upgrade exporter walau source sama, sedangkan pin
  bundleId+source sesi Studio/save-back tetap melayani revisi
  asalnya (#71). Fix Dot PR74: discovery MCP terpisah dari
  validasi bundle — `--bundle-file` eksplisit rusak/hilang
  tidak lagi menutupi bundle server sehat saat enumerasi
  (file eksplisit menang atas `--bundle-dir` place sama
  dengan dir sebagai fallback, lalu remote dalam deadline
  yang sama; lokal valid tetap menang tanpa health), dan
  build bundle server mengekspor snapshot immutable source
  yang byte-nya persis di-hash sebagai fingerprint, jadi
  source hidup berubah di tengah build (termasuk A->B->A)
  tidak menghasilkan bundle berfingerprint revisi lain.
  Fix Dot PR74 loop2: alias basename `--bundle-file`
  (mis. `City.json` dengan `meta.gameName` `Harbor`) tidak
  lagi menelan entri berbeda bernama persis alias itu di
  `--bundle-dir`/bundle server — keduanya dipertahankan
  sebagai place sendiri dengan `bundleId` masing-masing di
  `list_places`; resolusi eksplisit nama persis menang,
  alias hanya menyelesaikan ke place kanonik bila tidak ada
  entri berbeda bernama itu, dan `get_context` kedua
  identitas mengembalikan `bundleId` yang sama. Fix Dot
  PR74 loop3: discovery alias pada jalur render
  (`capture`/`capture_batch`/diagnostics runtime) memakai
  sub-deadline 25% sisa budget capture dengan 75% sisanya
  direservasi render dalam deadline total yang sama —
  health lambat/hang tidak lagi menghabiskan budget sampai
  render shot pertama/contact sheet kelaparan; entri remote
  bernama persis alias tetap menang bila health menjawab
  dalam sub-deadline, jalur non-render tetap deadline penuh.
  Fix Dot PR74 loop4: place yang sama tidak lagi merender
  dunia berbeda hanya karena latensi health — discovery alias
  timeout/gagal/malformed adalah error ambigu eksplisit tanpa
  gambar pengganti, bukan substitusi alias lokal diam-diam.
  Caller memaku identitas dengan `expectedBundleId` dari
  `list_places`/`get_context` (sekuensial list/context ->
  capture/batch wajib bundleId sama, mismatch gagal sebelum
  render; pin cocok alias lokal melewati discovery) atau
  opt-in `allowAliasSubstitution=true` menerima alias lokal
  berlabel `resolvedViaAlias`+`discoveryError` dengan reserve
  render loop3; `list_places`/`health` discovery belum
  terkonfirmasi mengembalikan `discoveryError` non-null.
  Fix Dot PR74 loop5: file lokal yang berganti di antara
  discovery dan load dalam satu operasi capture/batch tanpa
  pin tidak lagi merender dunia/revisi pengganti — byte
  bundle lokal terpilih discovery (`--bundle-file`, entri
  `--bundle-dir` bernama persis, fallback bundle-dir dari
  file rusak) di-snapshot same-bytes untuk load/render
  operasi itu (snapshot internal non-enumerable, tidak
  terserialisasi `list_places`; operasi berikut discovery
  ulang memilih isi terbaru), dan jalur tanpa snapshot
  (enumerasi list/default, fallback remote) direvalidasi
  place+`bundleId` terpilihnya sebelum render sehingga
  swap Harbor->Downtown di antara tahap ditolak eksplisit
  tanpa gambar, termasuk bundle-dir misnamed.
- G3 screenshot dilabeli bukti pendukung, gate-nya telemetry
  (Dot PR#57 loop3): judge tidak OCR piksel stamp, mismatch visual
  PNG tidak diklaim terverifikasi mesin.
- G3 screenshot frame binding (Dot PR#57 loop2): capture
  `fromSurface=true` + stamp `G3 F<frame>`
  ter-render tiap frame (`?proofStamp=1`) sehingga PNG memuat counter
  frame terkomposit; judge mewajibkan keduanya persis.
- G3 browser proof runner: pulse steering berbasis `stepCount`, satu
  `Runtime.evaluate` in-flight dengan stale return 8 dtk, ack tombol CDP
  tidak memblokir pelepasan, dan akuntansi budget capture yang divalidasi
  judge (radius gate dan ceiling step tidak berubah).

- Lift the avatar clear of overlapping solid boxes before spawn and reuse the
  settled position on respawn, preventing the first-tick pop in Desa (ADR-0035).
- Flaky CI MCP whenReady hang (PR#51, sama di PR#53): timeout
  CDP cold boot memakai sisa budget, tetapi timer yang settle
  ~1ms sebelum deadline membuat retry tab bersih sukses
  melewati budget. Error timeout kini ditandai `cdpTimeout`
  dan tidak di-retry; tes hang settle 2ms sebelum deadline
  membuktikan tidak ada target-2 dalam operasi yang sama.

### Changed

- V12 batching draw call (ADR-0031, issue #45, P3 ss-compare):
  grup InstancedMesh hanya per kind/castShadow/kelas transparan
  (+ ukuran Truss persis), split kuadran median maks 4;
  roughness/metalness/opacity/emissive/pola tekstur jadi atribut
  per-instance + atlas DataArrayTexture, wedge unit diskala Size
  (siluet tetap). Benchmark bundle nyata drawCallsApprox: Desa
  508 -> 41, TMII 311 -> 19, Mancing 54 -> 15, Kebun 37 -> 12.
  Dirty opacity/emissive dalam kelas yang sama update slot
  tanpa promosi; promosi hanya menyeberang transparan/opaque.
  Tes batching-v12 2 baru.
  Fix loop 1 Dot PR#51: batch transparan jangkar centroid +
  slot diurutkan jauh->dekat dari kamera (urutan blend baseline);
  atlas/dummy milik BatchContext per scene dilepas tepat sekali
  saat dispose/reload, tekstur cache prosedural shared tidak
  ikut dilepas. Tes batching-v12 +2.
  Fix loop 2 Dot PR#51: part transparan tidak lagi dibatch per
  grup — satu mesh tergabung semua kind, segmen indeks diurutkan
  global jauh->dekat ruang pandang kamera tiap render (paritas
  sorting transparan, kamera miring benar); dirty/destroy/
  picking entri tergabung ter-cover tes. Mesh tergabung tanpa
  castShadow (degradasi bayangan kaca saja).
  Fix loop 3 Dot PR#51: entri tergabung dipartisi bucket per
  interval kedalaman terhadap objek transparan individu (air
  terrain/MeshPart lokal/promosi runtime) dan disisipkan via
  renderOrder jauh->dekat — paritas urutan blend per-objek,
  bucket terlihat <= objek individu + 1. Tes batching-v12 +1
  (dua glass menyisip promosi/air/MeshPart, kamera berbalik).

### Added

- RoPlay Pilot3 canary and Sweep33 exact-ID manifests, bundle hash pinning,
  and a local MCP pilot runner with structured verdict and contact sheet
  (ADR-0035).
  Fix loop 1 Dot PR#55: strict inventory (bundle shape, dangling/cyclic
  parents, pilot name/class/parent identity, sweep duplicate-name and
  ID/name mismatch, label Adornee inside subtree, sweep roots need labels
  + bounds), frozen manifest verified by rebuilding the exact inventory
  from the hashed bundle before capture, and label proof by visible label
  IDs belonging to the target (Aceh != SumateraUtara), plus strict image
  camera/viewport/place/buildSha and capture-target identity checks.
  Manifest lama harus di-regenerate (target kini mencatat
  className/parentId).
- Kontrak metadata gambar MCP v1 (ADR-0034, Gemini 62 Step 1–2):
  `ping_image`/`capture`/`capture_batch` menyertakan
  `structuredContent.image` (schemaVersion, mimeType, width/height,
  byteSize, sha256, place, mode, camera, viewport, renderMs,
  scriptErrorCount, buildSha via env `ROPLAY_BUILD_SHA`), per-shot
  `index[].image`, `health.imageContract`, dan
  `validateImageMetadata` fail-loud untuk tamper/truncate/mime/
  dimensi/schema salah. Tes isolasi mode urutan dibalik identik +
  pilot 3 TMII scriptErrorCount 0.
  Fix loop 1 Dot PR#54: mime/dimensi tidak lagi dipercaya dari
  caller — `parseImageHeader` membaca header aktual bytes
  (PNG IHDR+CRC, WebP VP8X/VP8/VP8L + ukuran RIFF, JPEG SOF)
  dan mismatch format/dimensi/terpotong ditolak; stub tes
  capture kini WebP asli 800x450/1200x247, bukan PNG berlabel
  WebP. Implementasi parser GPT-6.2 Sol High, diverifikasi tes.
- Mode capture player + MCP (ADR-0033): `clean-geometry`,
  `clean-labels`, `gameplay-hud` serta override `hud`, `prompts`,
  `avatar`, `billboards` (termasuk `target` untuk subtree GUI/Adornee).
  Opsi berlaku per shot atau sebagai default batch; state melaporkan
  layer efektif. Tanpa mode tetap kompatibel. Prompt frozen dapat
  diproyeksikan tanpa menjalankan simulasi.
  Fix loop 1 Dot PR#53 (merge main V12): identity target ID persis /
  nama unik (duplikat ambigu ditolak), target di dalam GUI membawa
  root ancestor, kamera+lookAt eksplisit tanpa bounds GUI tetap sah,
  satu sisi kosong dari bounds Adornee/ancestor.

- RoPlay MCP Phase 1 read-only (ADR-0032): server MCP Node
  stdlib stdio + Streamable HTTP stateless untuk custom
  connector Gemini, tool health/ping_image (Spike 0 PNG
  128x128)/list_places/get_context/scene_tree (maks 100)/
  diagnostics/capture/capture_batch. Capture WebP q80
  800x450 (hiRes 1280x720), contact sheet 3x3 terpaginasi,
  targetPath auto-framing, warm tab per place TTL 15 menit +
  lock atomik, shadow off default, log redaction secret-path.
  Capture contract player: ?capture=1 mematikan kontrol
  karakter/dispatch + membekukan simulasi/render loop,
  window.__ROPLAY_CAPTURE__ whenReady/setCamera/frameNode/
  getOverlapReport/getErrors/getState. Loop Gemini on-demand
  satu run (bukan scheduled/cadence) di docs/mcp-gemini-loop.md;
  edit sandbox/export Phase 2 HOLD. Dogfood TMII 8.507
  instance: diagnostics runtime scriptErrors 0, contact sheet
  spawn/overview/Bali. Tes roplay-mcp 7 baru.
  Fix loop 1 Dot PR#50: cold boot hanya ter-cache sesudah
  ready+capture+whenReady handshake; timeout/gagal menutup
  tab dan tidak meng-cache halaman rusak, kegagalan CDP
  di-retry sekali dari tab bersih dalam deadline capture
  yang sama, warm tab mati diinvalidasi. Tes roplay-mcp
  +5 regresi cleanup/retry/timeout.
  Fix loop 2 Dot PR#50: tail lock per place dipindah ke
  registry terpisah dari entry page dengan ownership check,
  jadi cold boot/failure yang mengganti/menghapus entry
  tidak lagi mem-fork antrean waiter; capture paralel satu
  place tetap satu tab dan kamera+screenshot atomik.
  Tes roplay-mcp +3 regresi tail ownership/parallel capture.
  Fix deploy MCP: capture tunggal tidak lagi meneruskan
  place/hiRes ke normalizeShot (strictArgs menolaknya, capture
  selalu gagal); ready websocket/enable, polling handshake,
  dan operasi capture/diagnostics/contact-sheet mengikuti
  deadline captureTimeoutMs, bukan default CDP 30 detik yang
  menggagalkan cold boot/frame pertama SwiftShader di host
  deploy; timeout evaluate polling handshake non-fatal (main
  thread sibuk load bundle tidak membunuh socket sehat).
  Operator bisa menaikkan deadline via
  ROPLAY_MCP_CAPTURE_TIMEOUT_MS/ROPLAY_MCP_CDP_TIMEOUT_MS.
  Tes roplay-mcp +3 regresi capture/deadline/non-fatal.
  Fix loop 1 Dot PR#52: satu budget deadline per operasi —
  antre lock, startup, cold boot, dan semua langkah capture
  (setCamera/waitMs/rAF/overlap/errors/screenshot) berbagi
  captureTimeoutMs yang sama, bukan timeout penuh per langkah;
  diagnostics/contact-sheet sama. Budget habis saat antre =
  fn tidak jalan dan tail lock tidak teracuni. Tes roplay-mcp
  +3 regresi budget antre/cold boot/langkah terpisah.
  Fix loop 2 Dot PR#52: waiter yang timeout saat antre tidak
  lagi menghapus tail lock-nya sendiri — job baru yang datang
  sesudahnya tetap mengantre di belakang holder aktif, bukan
  menyalip paralel; tail settle membersihkan dirinya hanya
  bila masih pemilik terdaftar. Target CDP yang tercipta
  telat sesudah deadline (cold boot/contact-sheet) ditutup
  begitu promise-nya settle, tidak yatim; grace cleanup
  closeTarget berhenti di deadline operasi (cleanup tetap
  dimulai di background), bukan menambah 5 detik di atas
  budget. Tes roplay-mcp +3 regresi waiter/late-target/grace.

### Fixed

- V11 sRGB warna (ADR-0030, issue #44, P2 ss-compare): akar
  bukan konversi (getColor3 sudah SRGBColorSpace) tapi tint
  material dobel — Color jenuh authored kini memakai tint
  efektif ternormalisasi luminance (atap oranye Slate tidak
  lagi marun, rumput/sungai tidak digelapkan; putih tetap
  tint penuh), Transparency authored tidak dikali
  opacityFactor Glass lagi (sungai biru terbaca),
  Lighting.Ambient/Brightness bundle jadi AmbientLight +
  PointLight nyata cap 12 terkuat (interior warung terangkat;
  exporter +Enabled). Tes color-v11 6 baru.
  Fix loop 1 Dot PR#49: PointLight di bawah Attachment kini
  berposisi dunia (CFrame part x offset Attachment; exporter
  +Attachment CFrame/Position/Visible), registry lampu dinamis
  mengikuti dirty move/reparent/update/destroy parent,
  Attachment, dan lampu runtime Luau; opacity Glass satu
  formula bundle+dirty (Transparency=0 tetap opacityFactor
  saat LTM berubah, tidak melonjak opaque). Tes color-v11
  +4 (posisi dunia/move/destroy, runtime create/update,
  dirty Luau, opacity konsisten).
  Fix loop 2 Dot PR#49: merge registry Attachment/PointLight
  per-`changed` sungguhan ("baru" = belum ada state registry,
  bukan belum ada mesh) — snapshot basi Enabled/Color/Parent/
  CFrame/Name tidak lagi menimpa registry; ancestry semua
  kelas masuk dirty Luau (Folder/Model pindah keluar
  Workspace mematikan lampu subtree-nya) + Model.PrimaryPart
  runtime sebagai jangkar lampu. Tes color-v11 +4 (snapshot
  basi, seed registry baru, ancestry ancestor, dirty Luau
  Folder/PrimaryPart).
  Fix loop 3 Dot PR#49: Parent + PrimaryPart nil Model satu
  batch menghapus jangkar lampu lama (delete registry tidak
  lagi ter-short-circuit ancestryChanged; lampu tidak menyala
  lagi saat Model kembali ke Workspace). Tes color-v11 +1.

- V10 kamera occlusion/zoom + free-cam QA (ADR-0029, issue
  #43, P1 ss-compare): occluder kamera = CanQuery +
  (CanCollide atau solid visual) sehingga atap solid
  CanCollide=false tidak lagi tembus (Mancing warung), radius
  kamera 0.35 anti-iris tepi atap, target di dalam AABB
  diabaikan + floor anti-runtuh tanpa penetrasi (plaza Desa
  tidak lagi cameraDistance 0.05), avatar fade jarak dekat,
  zoom maks 30 -> 128 (default Roblox CameraMaxZoomDistance)
  untuk overview, free-cam deterministik
  `?freecam=1&cam=x,y,z&look=x,y,z&fov=70` fail-loud +
  `?capture=1` sembunyikan header/panel untuk screenshot
  pasangan PC. Tes camera-v10 11 baru.
  Fix loop 1 Dot PR#48: target di dalam AABB diperluas
  dibedakan masuk/keluar — dinding di depan dalam radius
  membatasi distance di muka masuk box asli (floor tidak
  lagi menembus dinding), dinding di belakang target
  diabaikan; free-cam menolak komponen kosong/spasi
  (`cam=1,,3` bukan lagi [1,0,3]).

- V9 paritas HUD ScreenGui (ADR-0028, issue #42, P1
  ss-compare): viewport GUI host sebenarnya untuk
  AbsoluteSize/Camera.ViewportSize (MAIN Desa tidak lagi
  keluar layar; resize mem-fire sinyal AbsoluteSize),
  replikasi server->client subset Roblox (RemoteEvent/Folder/
  part/GUI PlayerGui runtime server terlihat client —
  HUD Kebun + kartu Pesanan hidup; ServerStorage tetap
  privat, destroy menghapus salinan), border mengikuti
  BackgroundTransparency (kotak stray Mancing hilang),
  UIStroke Enabled/ApplyStrokeMode, bobot font display +
  outline teks asli + TextScaled mengisi kotak, RichText
  subset aman, AutomaticSize/constraint/Wraps/StartCorner/
  ScrollingFrame CanvasSize, default Roblox (TextSize 8,
  ZIndexBehavior Global, SortOrder Name, LightInfluence 0),
  exporter allowlist GUI lengkap + encoder
  ColorSequence/NumberSequence. Tes hud-parity 7 baru.
  Fix loop 1 Dot PR#47: replikasi delta per-field (snapshot
  hanya create; state lokal client utuh), registry bundle awal
  (destroy sebelum update pertama tetap remove), apply berfase
  alokasi/property/reparent/Ref-sinyal/remove, AbsoluteSize/
  Position Luau sinkron layout DomHud (padding/list/grid/
  AutomaticSize/constraint/ScrollingFrame). Tes +4, suite 358.
  Fix loop 2 Dot PR#47: alokasi replica hanya entry create
  (delta replica yang di-destroy lokal diabaikan), pending Ref
  lintas batch (target belum tereplikasi = nil, resolve+sinyal
  saat tiba, gugur saat reassign/remove). Tes +3, suite 361.
- V8 paritas BillboardGui/SurfaceGui (ADR-0027, issue #41,
  P0 ss-compare): skala perspektif sejati (Size scale=stud,
  offset penuh <=25 stud lalu atenuasi), fade MaxDistance +
  soft-cap tak terbatas, occlusion AABB grid untuk
  non-AlwaysOnTop (AlwaysOnTop tembus = paritas), SurfaceGui
  ukuran fisik muka + CanvasSize/PixelsPerStud + backface
  culling, skip label kosong/duplikat persis, cap 32 label
  terdekat, z-layer dunia di bawah ScreenGui. Exporter
  SurfaceGui +MaxDistance; schema CanvasSize auto.
  Tes world-labels 9 baru. Fix loop 1 Dot PR#46: skala
  XY independen (aspek fisik persis, clamp viewport tidak
  mengubah ukuran tampil), occlusion grid revisi geometri
  inkremental (collider bergerak tidak basi), traversal
  voxel DDA eksak diagonal/sudut, dedupe identitas visual
  penuh + prioritas sebelum dedupe. Tes 13. Fix loop 2 Dot
  PR#46: grid occlusion lazy + sekali per projection (bukan
  per kandidat) + banding geometri tanpa alokasi, dedupe
  memasukkan kelas/props root + dimensi display/layout
  efektif. Tes world-labels 14, gui-hud +1.

### Added

- S4 save-back file-first + export .rbxl/.rbx (ADR-0026,
  issue #24): bundle edit Studio diserialisasi jadi proyek
  Rojo (default.project.json + .model.json per service +
  file .luau per script + manifest), rojo build, Lune
  memasang source script dari file + strip atribut Rojo_*
  tambahan + rename top-level duplikat, Lune reimpor
  verifikasi round-trip (struktur/CFrame/Size/script/
  atribut/tags/Ref berubah = export ditolak, source tidak
  ditulis). .rbx arsip STORE deterministik ADR-0011.
  Endpoint POST /api/save-back (auth sama): download file
  atau save atomik ke source dir dengan backup
  .roplay-backups/; tombol toolbar Studio Edit, guard drag
  + flush draft, konfirmasi save. Tanpa auto-publish/GPL.
  Exporter allowlist +light/billboard/surface, angka
  non-finite di-omit+warning. Bukti game asli: Mancing
  704 + Kebun 458 round-trip bersih, Desa gate26 9.630
  instance bersih (4 warning aset placeholder), .rbxl
  binary 395KB. Tes save-back 11 baru, total 327/327.
  Fix loop 1 Dot PR#40 (79): mode save menerapkan diff bundle
  asli->edit ke place ASLI via Lune (property luar allowlist +
  voxel Terrain utuh; download rekonstruksi kini warning
  lossy-reconstruction eksplisit), optimistic concurrency
  expectedBundleId + expectedSourceSha256 (header
  x-source-sha256, meta per bundleId; source berubah = 409
  sebelum pipeline + tepat sebelum rename), compare property
  hilang/muncul hanya warning bila persis default class
  (CanCollide/Anchored/Disabled/Transparency non-default hilang
  = error), sibling duplikat matching rekursif subtree +
  identitas Ref konsisten. Tes save-back 15, total 331/331.
  Fix loop 2 Dot PR#40 (88): meta revisi immutable dikunci
  (bundleId, sourceFingerprint), sesi Studio memaku bundleId +
  sourceSha di URL (fetch by-id ?source=, SHA beda/tak dikenal
  ditolak, ambigu tanpa pin = SHA null), CI memasang Rojo
  7.7.1 + Lune 0.11.2 ter-pin + checksum dan tes native wajib
  (ROPLAY_REQUIRE_NATIVE), voxel Terrain SmoothGrid 8192 byte
  terbukti byte-identik sebelum/sesudah save-back. Total 332/332.

- S3 script editor + playtest loop (ADR-0025, issue #23):
  Script/LocalScript/ModuleScript terpilih membuka panel
  editor bawah (highlight tokenizer Luau murni tanpa
  dependensi, nomor baris, Tab, textContent anti-XSS);
  draft commit satu undo step per jeda ketik/blur/Ctrl+S/
  Play, Ctrl+Z/Y undo/redo model, Ctrl+Enter Play flush
  draft. Toolbar Play dapat Restart. Cek sintaks
  compile-only WASM (tidak menjalankan script) otomatis +
  tombol; error compile saat Play jadi banner toolbar
  shell (nama+pesan+baris), script lain tetap jalan.
  E2E CDP: edit SpikeServer -> Play tereksekusi WASM,
  Stop source utuh, sintaks rusak banner + shell hidup.
  Screenshot s3-editor + s3-play-error. Tes 314/314.
  Fix loop 1 Dot PR#39 (86): commit draft diskriminan
  committed/unchanged/rejected, guard Play/Stop/Restart di
  batas bersama menahan navigasi saat transaksi drag aktif
  atau draft rejected (draft tidak dibuang, editor tidak
  tutup/ganti script); cek sintaks async terikat revisi
  id+source, ketik/restore/ganti script meng-invalidate
  hasil stale dan source restore divalidasi ulang.
  Tes 316/316.

- S2 gizmo + editor UI (ADR-0024, issue #22): toolbar Edit
  Move/Rotate/Scale (1/2/3) + Snap 1 stud/15°/0,5 (G,
  ?gizmo=/?snap=0) memakai TransformControls three@0.187.0
  pada proxy seleksi + highlight edges; klik part di scene
  memilih (raycast InstancedMesh slot->instanceId), drag
  gizmo satu transaksi undo, snap di model, scene+collider
  sinkron live tanpa rebuild (bentuk tidak drift). Editor
  layout ScreenGui DOM di atas canvas: drag move/resize
  handle, snap 4px, Position/Size UDim2 scale dipertahankan,
  AnchorPoint dikompensasi. Screenshot CoinPad gizmo
  Move/Rotate + ScoreLabel sesudah drag CDP +40/+24 persis.
  Tes 307/307. Fix loop 1 Dot PR#38 (82): snap mode-aware
  (Move tidak mengubah Size authored, Rotate/Scale tidak
  menggeser posisi), transaksi drag berpemilik commit/cancel
  (operasi konflik ditolak selama drag, pointercancel/
  lostpointercapture/Escape = cancel pulih persis, drag
  tanpa perubahan tidak mengotori undo/redo), proxy+highlight
  sinkron transform ternormalisasi selama drag (skala negatif
  tidak mirror). Tes 308/308. Fix loop 2 Dot PR#38 (89):
  kepemilikan pointer drag editor UI — pointerId pemilik
  divalidasi di semua handler (move/up/cancel/lostcapture),
  pointer kedua tidak memutasi/commit/cancel transaksi,
  setPointerCapture gagal rollback cancel tepat sekali.
  Tes 309/309.

- S1 studio shell (ADR-0023, issue #21): tombol Studio /
  `?studio=1` membuka Explorer + Properties + toolbar
  Edit/Play/Undo/Redo. Instance.new 16 kelas, duplikat subtree
  (Ref internal remap, script tersalin), hapus subtree+script,
  rename, Properties typed (Vector3/Color3/CFrame/Enum/UDim2),
  undo/redo snapshot cap 50 + shortcut. Isolasi Edit/Play:
  Edit tidak jalan script/bridge/HUD, Play deep clone lewat
  reload, Stop balik Edit tanpa mutasi runtime; state edit di
  sessionStorage, scene+collider dibangun ulang tiap edit.
  Screenshot desktop+mobile CoinPad terpilih. Tes 292/292.
  Fix loop 1 Dot PR#37: persist namespace project+fingerprint,
  gagal simpan batalkan reload Play/Stop + error jelas; hapus
  bersihkan Ref dangling jadi null (undo kembalikan); Edit
  tutup konsol Luau + dispatch gameplay; refresh scene pulih
  dari reject. Tes 296/296. Fix loop 2 Dot PR#37: hot-reload
  SSE ditahan selama Studio aktif, bundle baru dinotifikasi di
  toolbar (bukan reload yang membuang edit); keluar Studio =
  discard eksplisit terkonfirmasi hanya state project ini,
  project lain utuh. Tes 298/298. Fix loop 3 Dot PR#37:
  bundleId sumber dipaku di URL sesi Studio (`?bundleId=`),
  reload Play/Stop/F5 fetch bundle by-id immutable yang sama
  bukan latest yang terbit selama Edit (state edit tidak lagi
  yatim karena fingerprint pindah); keluar Studio mencabut
  pin. Tes skenario Edit A -> SSE B -> Play -> Stop state A
  utuh. Tes 300/300.

- T12/T13 diagnostik (ADR-0022, issue #20): konsol Luau overlay
  (F2/tombol header/?console=1) berisi Output, input Luau
  server/client (awalan c:/s:), Missing API Telemetry tergrup
  per konteks+tier+api, script error, kebijakan degradasi
  (kualitas boleh turun, bentuk tetap, tier tercatat), checklist
  parity Studio PC 8 item tersimpan per bundleId
  (docs/parity-gate.md), dan verdict hot-reload terukur
  edit->siap gate <15 detik. Tes 282/282; screenshot konsol
  SpikeGame telemetry kosong parity 0/8. Fix loop 1 Dot PR#36:
  hot-reload dihitung dari timestamp source-change server
  (SSE place+bundleId+sourceChangedAt+serverNow, koreksi beda
  jam; tes exporter lambat 900ms), routing keyboard konsol
  terpusat (F2/Escape dari input fokus, transisi melepas tombol
  aktif avatar/prompt/UserInput, ketik WASD/Space/E tidak ke
  game), parity bundle lokal diikat fingerprint SHA-256 konten
  bukan gameName. Tes 286/286.

- Server bundle (ADR-0021, issue #25): file source game di server,
  exporter Lune pra-run sebelum player main, bundle cache per
  content hash SHA-256/ETag (latest 304, by-id immutable), atomic
  rename, build single-flight, watcher + SSE hot-reload, health/
  trigger API, auth token internal (env ROPLAY_TOKEN), sandbox
  path traversal, timeout exporter, batas bundle 64MiB. Client
  `?place=<Nama>` fetch latest + reload saat bundle baru; static
  dist disajikan server yang sama. Node stdlib, tanpa dependency
  baru; script server game tetap browser WASM (bukan multiplayer).
  E2E Lune asli Mancing 704 instance, screenshot title HUD
  scriptErrors=0. Fix loop 1 Dot PR#35: source berubah saat
  build aktif ditandai per place, build susulan ekspor versi
  baru (latest/SSE) tanpa edit ketiga; hello SSE dibandingkan
  bundleId ter-fetch (beda reload, sama/null diam, tanpa
  berulang). Fix loop 2 Dot PR#35: meta latest menyimpan
  fingerprint source, latest divalidasi (cache basi sesudah
  restart/bundle hilang -> rebuild); rename cache gagal hanya
  dedupe bila isi dest terbukti sama, selain itu error dan
  latest lama utuh; expose-headers etag/x-bundle-id untuk
  client beda origin. Tes 275/275.

- V7 HUD polish (ADR-0020, issue #19): label dunia + prompt
  anti-overlap dan edge-clamp viewport (layoutLabels murni
  deterministik, prompt quest menang atas billboard, HUD layar
  jadi obstacle), lebar label ter-cap mobile, kontras teks HUD/
  prompt diperkuat, debug overlay bisa toggle (F3/backquote/
  tombol header, ?debug=0 mulai off), header/panel responsif
  mobile. Screenshot 1280x720 + 390x844 debug on/off tanpa
  potong/tutup; FPS GPU laptop >=60 masih belum terverifikasi.
  Fix loop 1 Dot PR#34: screenRects hanya turunan ScreenGui
  (anak billboard tidak lagi obstacle dirinya sendiri ->
  billboard tidak berkedip kamera diam); anak billboard
  di-layout lebar final ter-clamp dan diulangi saat viewport
  berubah (600px di mobile 390 -> anak 374px, tidak terpotong).
  Tes 262/262.
- V6 avatar & NPC rig R6 (ADR-0019, issue #18): rig blok 6 kotak
  persis 72 segitiga/karakter, wajah+aksesori cap/scarf tekstur
  prosedural (bukan geometri), animasi idle/walk/jump prosedural
  dari kecepatan nyata (player controller, NPC delta anchor
  MoveTo). Model bundle ber-Humanoid + 6 anggota R6 jadi satu rig
  (BodyColors menang atas warna part, Accessory jadi cap); model
  part kustom tidak di-rig supaya siluet asli utuh. Screenshot
  strip pose + fixture NPC + Mancing (Desa capture timeout
  headless; Desa/Mancing tak punya model Humanoid di bundle).
  Fix loop 1 Dot PR#33: alias nama R6 berspasi standar Roblox
  ("Left Arm"/"Right Leg") terdeteksi; handle anggota terhubung
  ke mesh rig-nya sehingga Transparency/Color/Destroy
  per-anggota (mis. Head) mengenai mesh tampil, bukan dummy
  kosong. Fix loop 2 Dot PR#33: transparansi Torso (awal bundle
  + dirty) hanya ke mesh Torso, tidak lagi memunculkan Head yang
  disembunyikan per-anggota. Tes 252/252.
- V5 terrain+air (ADR-0018, issue #17): heightfield proxy pindah
  ke src/render/terrain.ts, warna per-vertex dari grid materials
  (tint preset V4 + tekstur rumput prosedural terkompensasi mean
  linear, lereng curam blend Rock), sel Water jadi bidang air
  transparan merged 1 draw call (depthWrite=false, renderOrder
  di atas tanah, properti WaterColor/WaterTransparency/
  WaterWaveSize/WaterWaveSpeed dari instance Terrain), animasi
  ringan naik-turun+offset tekstur, cap segmen 192/sumbu.
  Tanpa heights tetap tidak ada bidang palsu (T11); exporter
  belum mengisi terrainProxy, Desa/Mancing/Kebun tanahnya part
  bundle sendiri. Screenshot fixture danau + Mancing/Kebun
  (Desa capture timeout headless). Fix loop 1 Dot PR#32: pindai
  air dibatasi dimensi materials (tanpa materials tak dipindai),
  quad air di-cap 8.192 via gabung blok (301×301 penuh Water
  tidak lagi 543.606 vertex, sel renggang tetap persis), quad
  dasar diangkat setinggi amplitudo supaya air tak tenggelam di
  titik terendah, opacity maksimum 0,85 walau
  WaterTransparency=0, tetangga luar grid heights diabaikan
  (tepi dataran rata bukan batu palsu). Fix loop 2 Dot PR#32:
  gabung blok step×step menutupi daratan di sela air diganti
  gabung run Water bersebelahan setinggi dulu (stripes 130×130
  8.450 sel -> 65 quad persis, cakupan daratan nol); persegi
  panjang persis masih lewat cap (checkerboard) memakai quad
  blok ter-mask alphaMap per sel. Fix loop 3 Dot PR#32: run air
  diputus saat tinggi berubah (air bertingkat 130x130 tinggi
  0/10 cukup 2 quad setinggi, tak lagi dirata-rata melayang/
  terkubur), pemindaian per baris sepanjang barisnya + rect
  berhenti lewat cap + alphaMap ter-crop bbox Water dan texel
  di-cap sebelum alokasi (grid ragged tak meledak). Fix loop 4
  Dot PR#32: UV mask downsample membagi span tekstur
  maskW*maskStep (bukan bbox) supaya sel tepi grid ganjil tak
  hilang, sumbu mask dibatasi maxTextureSize renderer
  (default 8192). 244 tests.

- V4 material (ADR-0017, issue #16): preset 42 Enum.Material +
  tekstur prosedural lokal ter-cache (DataTexture 128x128
  deterministik, map+bumpMap; grain/planks/brick/cells/veins/
  cracks/tiles/shingles/weave/grass/diamond/brushed/speckle/noise),
  warna dasar dibagi mean linear map supaya rata-rata warna
  instance tetap di ruang kerja renderer, grup instanced
  mengunci per tekstur, CrackedLava emissiveMap retakan oranye.
  Tanpa aset cloud. Screenshot matriks 42 material +
  Mancing/Kebun (Desa jalan terverifikasi, capture timeout load
  VM). Fix loop 1 Dot PR#31 (87): kompensasi mean linear semua
  42 preset termasuk update Color runtime (ClayRoofTiles/Brick
  tidak lagi 7-8% gelap, kontras pola utuh, DiamondPlate tidak
  lagi putih polos), kebijakan emissive CrackedLava tetap
  oranye vs Neon ikut Color (hitam -> putih menyala, promosi
  instanced). 236 tests.

- V3 geometri (ADR-0016, issue #15): CornerWedge akurat 5-vertex
  apex (+X,+Y,-Z) ganti fallback box, TrussPart lattice prosedural
  merged, loader .glb lokal ber-cache per URL + budget 50.000
  segitiga/mesh (lewat = placeholder + warning mesh-over-budget),
  CSG nonlokal placeholder + warning csg-fallback. Screenshot
  v3-geometry terbaca agent. Fix loop 1 Dot PR#30 (87): budget
  GLB menghitung InstancedMesh.count aktif (5.000 kubus =
  60.000 segitiga ditolak placeholder+warning), cache simpan
  penolakan ringan dan lepas objek berat. 231 tests.

- V2 lighting (ADR-0015, issue #14): shadow frustum ketat ±70
  stud mengikuti avatar (texel-snap anti-shimmer, texel 0,14
  stud), fog 220→950 sewarna horizon sky, sky shader lewat
  tone mapping/colorspace yang sama dengan geometri. Screenshot
  before/after Desa/Mancing/Kebun; draw call Desa spawn
  726 -> 582. Bentuk objek tetap, degradasi kualitas saja.
  Fix loop 1 Dot PR#29 (87): snap shadow di sumbu kanan/atas
  kamera cahaya (proyeksi fokus, bulatkan texel, kembali dunia;
  UV×1024 integer saat avatar tangga X/Z), fog pra-ACES supaya
  warna akhir fog = horizon sky (uji piksel objek luar fogFar
  [146,194,219] = horizon). 225 tests.

- P1 physics & movement parity (ADR-0014, issue #13): step-up
  1,25 stud (tangga 1 stud naik tanpa lompat, pad 1,5 tetap
  blokir), ground snap turun tangga/slope, slope WedgePart
  yaw-only ≤50° sebagai heightfield (wajah belakang + slope
  curam tetap dinding, mendarat snap ke permukaan bukan AABB
  top), coyote 0,10 dtk + jump buffer 0,12 dtk, wall-slide
  terukur 16/√2, kamera follow smoothing + zoom ease (pullback
  tetap instan). Konstanta Roblox terukur: walk 16 stud/60 step,
  apex lompat 7,0–7,25. Catatan AABB vs mesh di ADR-0014.
  Fix loop 1 Dot PR#28 (83): ramp 48,37° 8×9×8 tidak lagi macet
  di tengah (walkable dari permukaan center, kenaikan pusat
  lama→baru 0,3 stud/tick; footprint hanya entry), ramp lantai
  atas tidak memblokir ramp bawah (per-collider + filter
  vertikal jangkauan kaki), berdiri di AABB top wedge curam
  tetap grounded (support = fallback resolusi Y). 223 tests.

- V1 instancing lanjutan + culling (ADR-0013, issue #12): chunk
  sel XZ 384 stud + frustum culling (boundingSphere chunk membesar
  monoton saat dirty move), distance culling part kecil <2 stud
  >150 stud histeresis 140 (Desa 673 ter-cull di spawn), LOD
  segmen Ball 12x9/Cylinder 12 (segitiga Desa 2,01 jt -> 0,84 jt),
  draw call nyata `renderer.info` di panel. Benchmark headless
  SwiftShader Desa/Mancing/Kebun di ADR-0013; baseline GPU laptop
  belum terverifikasi. Bentuk objek tetap, degradasi kualitas saja.
  Fix loop 1 Dot PR#27 (84): slot lama destroy/promosi diputus dari
  handle culling (tidak muncul lagi saat kamera dekat), kandidat
  dievaluasi ulang saat dirty CFrame/Size walau kamera diam
  (termasuk membesar >=2 stud keluar kandidat), radius perluasan
  boundingSphere chunk dari setengah diagonal ukuran part (wedge
  besar tidak ter-cull di tepi frustum). 213 tests.

- T11 GreenVillage E2E (ADR-0012, gap `docs/t11-gap-fidelity.md`):
  isolasi per-script (compile chunk terpisah; script syntax-error
  masuk Output/telemetry/`scriptErrors()`, DataModel + script lain
  tetap jalan — Desa gate26 tepat 1 error `dh-awanserver`, 17
  jalan), instancing `InstancedMesh` (Desa 8870 part -> 392 grup,
  draw call approx 8873 -> 393; Wedge exact-size, degradasi
  kualitas shadow 1024/pixel-ratio 1,5/LOD segmen dengan siluet
  part tetap sama), terrain proxy tanpa heights tidak digambar
  (tidak menutupi kamera), sky/fog/shadow dipusatkan median part,
  audit API Desa final Tier 1 (DataStore mock in-memory, HttpService
  JSON, ContentProvider stub tier2, UserInputService host,
  RunService Heartbeat/RenderStepped/Stepped, PivotTo/GetPivot,
  BindableEvent/Function, Raycast subset AABB, UIGradient/
  CanvasGroup/UIScale DOM, Enum Font/CoreGuiType,
  LocalTransparencyModifier), registry snapshot prompt/GUI +
  whitelist props + throttle HUD 4x/detik, player memuat bundle
  lokal `?bundle=`. Exporter strip deklarasi XML `.rbxlx`.
  Fold-in Dot T10: TriggerEnded hanya konteks yang Triggered-nya
  terkirim + vektor BLAKE3 resmi. Bundle/script game Desa tidak
  di-commit. 204 tests. Fix loop 1 Dot PR#26 (86): promosi
  instanced menyalin Transparency + LocalTransparencyModifier
  handle (opacity efektif server 0.5 x client 0.5 = 0.25, dua
  urutan teruji); dirty entry kelas non-part (mis. toggle Enabled
  ProximityPrompt) tidak lagi menciptakan box proxy di origin —
  pembuatan mesh runtime dibatasi kelas Part yang didukung.

- Importer .rbx (Roblox Archives) read-only (ADR-0011), direkonsiliasi
  ke spec resmi (create.roblox.com/docs/format/rbx): ZIP STORE (tanpa
  kompresi, dienforce) + ZIP64, UTF-8, path maks 128, case-sensitive,
  `manifest.jsonl` root wajib (header versi 1 -> package place/model ->
  content, path unik relatif), objek `objects/<digest>` terverifikasi
  hash; `Place.rbxl` tertanam diekstrak dan diekspor Lune exporter yang
  sama -> bundle v1 identik jalur .rbxl. Script content record
  dilog, asset-only jadi placeholder + warning. Nilai
  `digestAlgorithm` spec masih placeholder: ejaan SHA-256/BLAKE3-128
  diterima sebagai asumsi terdokumentasi, selain itu fail-loud; paket
  model ditolak sampai layout nyatanya terinspeksi. Fixture spec-nyata
  membenamkan Place.rbxl asli 966 byte (Rojo) + objek script. 153/153 tests.

### Fixed

- .rbx importer Dot loop 1 (PR #11, 84): B1 CLI arg parsing ketat —
  nilai opsi tidak pernah jadi positional, tepat `<input> <output>`
  wajib dan harus path berbeda, validasi sebelum file apa pun
  dibaca/ditulis (`sample.rbx --game-name Demo` tanpa output gagal
  exit 2, tidak membuat file `Demo`). B2 pemrosesan manifest
  terbatas: maks 10.000 record, 16 MiB teks manifest, 16 MiB total
  teks script; hash + decode script di-cache per digest (dua path
  berbagi objek diproses sekali). P2 bounds metadata ZIP: panjang
  blok extra/ZIP64 divalidasi terhadap sentinel, name/extra/comment
  central directory wajib muat di dalam CD yang berakhir sebelum
  EOCD. 160/160 tests.
- T10 Dot loop 1 (PR #10, 85): B1 server otoritatif prompt
  bundle — `mergePromptEntries` membuang salinan client bundle
  (prompt yang server pindahkan ke ReplicatedStorage/Destroy/
  disable di tengah hold tidak tetap terpilih), `firePrompt`
  me-revalidasi Enabled + descendant Workspace + jangkar part
  Workspace sebelum aktivasi, dan client hanya di-fire bila
  server lolos (nol Triggered dua konteks; refresh HUD yang
  sibuk tidak menelan dirty berikutnya). B2 id runtime
  ter-namespace per konteks (`runtime:server:N` /
  `runtime:client:N` untuk Instance.new + Clone) dan event
  prompt runtime hanya ke pemilik — nomor counter sama, aksi
  beda, klik hanya memicu pemilik. P2 filter belakang kamera
  sebelum pemilihan pemenang per tombol: prompt E tersembunyi
  tidak memblokir prompt E di depan. 160/160 tests.
- T09 Dot loop 2 (PR #9, 88): dirty entry membawa daftar
  `changed` (property yang benar-benar ditulis, termasuk
  Parent/Destroyed) dan host merge per-property — Color client
  saja tidak lagi menimpa CFrame/Size/inWorkspace/destroy server
  dengan nilai basi konteks client (label tetap sembunyi saat
  server menjauhkan part melewati MaxDistance, memindahkannya ke
  ReplicatedStorage, atau men-destroy-nya; proxy Three sama).
  Snapshot GUI mengirim node Billboard/Surface yang targetnya di
  storage dengan `adorneeInWorkspace=false` (disembunyikan DomHud)
  supaya gerakan server saja target ReplicatedStorage ->
  Workspace menampilkan label PlayerGui dan kembali
  menyembunyikannya. 140/140 tests.
- T09 Dot loop 1 (PR #9, 86): B1 label Billboard/Surface tidak
  lagi basi saat part bergerak tanpa mutasi GUI — WorldBridge
  refresh HUD pada dirty part (CFrame/Size/ancestry/destroy) dan
  menimpakan `guiWorldOverrides` live server+client ke snapshot
  client (kamera diam, part melewati MaxDistance = label
  sembunyi, kembali = tampil). B2 Billboard/Surface hanya tampil
  bila GUI descendant Workspace/PlayerGui dan part target
  descendant Workspace (Model di ReplicatedStorage hide-show-hide,
  bukan label hantu). P2 ScreenGui ResetOnSpawn yang di-Destroy
  sebelum respawn di-clone ulang + LocalScript tepat sekali.
  138/138 tests.

- T08 Dot loop 2 (PR #8): filter ancestry Workspace juga berlaku
  sejak load awal — `collidersFromBundle` menelusuri `parentId`
  sebelum spawn/bounds/killY diturunkan, jadi Part/Model lama di
  ReplicatedStorage bukan collider tak terlihat dan tidak
  menggeser bounds/spawn; `syncInitial` menerapkan dirty awal
  server ke collider terfilter `inWorkspace`. Pindah ke Workspace
  sesudah load tetap menambah collider tepat satu. 121/121 tests.
- T08 Dot loop 1 (PR #8): dirty entry membawa marker eksplisit
  `positionChanged` (Position/CFrame ditulis Luau, tergabung pada
  entry ter-coalesce) — mutasi visual HRP saja tidak lagi memicu
  teleport yang mengosongkan velocity lompat; Position+Color
  satu frame tepat satu teleport. Entry juga membawa
  `inWorkspace`: collider AABB hanya descendant Workspace,
  dicabut saat part/ancestor keluar (nil/ReplicatedStorage bukan
  dinding tak terlihat). 120/120 tests.

### Added

- T10 ProximityPrompt + Humanoid MoveTo (ADR-0010): snapshot
  prompt server+client, overlay HTML Object/Action/E + progress
  hold (MaxActivationDistance default 10, Enabled, LOS AABB,
  terdekat per tombol deterministik, AlwaysShow, belakang kamera
  sembunyi, teks textContent, klik/tahan tanpa memutar kamera,
  hold reset saat lepas/keluar jarak/disable/destroy, repeat
  diabaikan, Triggered(player) server+client); `Humanoid:MoveTo`
  garis lurus datar disimulasikan host AABB (NPC + player
  auto-move, WalkSpeed live, facing, clamp overshoot,
  zero-distance, cancel tanpa finished palsu, Destroy bersih,
  timeout 8 detik/terblokir MoveToFinished(false), dirty sync
  Model NPC); Touched/TouchEnded hysteresis tanpa flicker tepi
  termasuk CanCollide=false + TouchEnded saat collider dicabut.
  156/156 tests, screenshot prompt E + Skor 0->10.
- T09 HUD DOM overlay (ADR-0009): PlayerGui clone StarterGui di
  client (LocalScript jalan dari clone, ResetOnSpawn clone ulang),
  snapshot GUI client + dirty flag `gui` di WorldBridge, DomHud
  reconcile per instance id (Frame/TextLabel/TextButton/ImageLabel
  placeholder deterministik tanpa fetch cloud, UDim2+AnchorPoint,
  Visible/ZIndex/DisplayOrder, UICorner/UIStroke/UIPadding,
  UIListLayout/UIGridLayout dasar, teks selalu textContent anti-XSS,
  pointer tembus kecuali tombol/Active), BillboardGui/SurfaceGui
  label HTML proyeksi (belakang kamera/MaxDistance tersembunyi),
  klik DOM -> MouseButton1Down/Up/Click/Activated Luau, tween GUI
  reaktif, cleanup Destroy/reset tanpa orphan. E2E SpikeGame
  "Skor: 0" -> Remote -> DOM "Skor: 10" screenshot desktop+mobile,
  klik nyata CDP -> "Klik: 1". 135/135 tests.

- T08 math/world bridge + Remote loopback (ADR-0008): datatype nilai
  murni Luau (Vector3/Vector2 aritmetika+Dot/Cross/Lerp, CFrame
  new/lookAt/Angles/fromAxisAngle/fromMatrix/multiply/Inverse/
  GetComponents, Color3 fromRGB/fromHSV/fromHex, UDim/UDim2,
  BrickColor(number), NumberRange, Rect, TweenInfo; `==` nilai;
  lookAt vertikal/same-pos tanpa NaN; Lerp rotasi nlerp
  aproksimasi), Enum subset tervalidasi (Name/Value/EnumType,
  di luar subset Tier 3), Position<->CFrame sinkron (rotasi
  dipertahankan, Changed keduanya), Player/Character/Humanoid
  single-player per konteks (LocalPlayer client saja, HRP+Head,
  PlayerAdded/CharacterAdded defer, TakeDamage/Died),
  RemoteEvent FireServer/FireClient/FireAllClients +
  RemoteFunction InvokeServer/InvokeClient loopback hanya lewat
  serialisasi JSON Luau (deep-clone, Instance via instanceId ke
  proxy penerima, siklik/function/thread/NaN ditolak, player arg
  semantik Roblox, handler yield tanpa deadlock, missing/throwing
  handler = error pemanggil), TweenService Create/Play/Pause/
  Cancel/Completed di scheduler (easing subset, konflik Play
  terbaru menang, Destroy mid-tween Cancelled tanpa error),
  dirty queue mutasi Luau ter-coalesce flush sekali/frame ke Three
  proxy + AABB (server otoritas, client visual), WorldBridge
  (WalkSpeed/JumpHeight/teleport HRP -> controller tepat sekali,
  origin flag anti-echo, Touched forward, respawn Character baru
  tanpa Touched basi), sinyal Touched/Triggered host-fired.
  Demo SpikeGame satu bundle renderer+bridge: prompt otomatis ->
  skor 10 label client + CoinPad tween naik/hijau, screenshot
  Chromium. 117/118 tests.

### Added

- T07 DataModel/Instance/require (ADR-0007): pure-Luau DataModel
  bootstrap per context generated by TS (bundle literal + embedded
  ModuleScript/Script functions; luau-web has no in-Luau loadstring),
  isolated server/client LuauStates in one process, stable Instance
  proxies (__index builtin > schema/stored property > child > Tier3),
  schema-validated generic properties with defaults, Attributes/Tags
  + CollectionService signals, basic services via game:GetService,
  Instance.new/Clone/Destroy semantics (recursive destroy disconnects
  signals, clears tags, locks Parent, ObjectValue target -> nil;
  clone new ids, Ref remap inside subtree, no old listeners),
  WaitForChild on the T02 scheduler (existing/delayed/timeout/
  parent-destroy, no leaked waiters; FakeInstance removed, T02 gate
  (d) adapted to real Instance), require(ModuleScript) per-context
  cache (identical ref, circular chain error incl. cross-coroutine
  cycle detection before yield — both callers error, cache
  retryable, no deadlock; per-coroutine require stack; waiter
  resume via separate (ok, value) pair so a module returning
  `{__requireError="data"}` is valid data for owner/waiter/cache;
  error module not cached, concurrent require executes once,
  server-only modules invisible to client), Tier 3 Missing API Telemetry recorded host
  side for every out-of-contract access (unknown member/property/
  service, wrong-kind write, not-yet-task APIs labelled T08/T10).
  Typed bundle values decode to frozen component tables; Enum item
  identity; datatype constructors Tier 3 until T08. Demo panel line
  proves live tree in Chromium (28 instances, 13 services,
  telemetry=0). 102/102 tests.

### Added

- T05+T06 character + AABB (ADR-0006): procedural block avatar
  (2x5x2) spawning on Enabled+Neutral SpawnLocation (top surface +
  half height, deterministic fallback, fall respawn), WASD
  camera-relative + jump with Roblox constants (Gravity 196.2,
  WalkSpeed 16, JumpHeight 7.2, v0 ~53.15, velocity-Verlet apex),
  fixed 60 Hz timestep + accumulator + 0.1 s frame clamp,
  third-person drag-orbit camera (pitch clamp, scroll zoom,
  ray-vs-AABB pullback with epsilon/minDistance, instant pull-in /
  smooth release), static world-AABB colliders from bundle parts
  respecting CanCollide, axis-separated Y-then-X/Z resolution,
  Touched/TouchEnded with hysteresis debounce (incl.
  CanCollide=false zones, queued for Tahap 3 Luau). Playable demo
  page with live position/FPS/touching panel. Risk gates tested:
  dt-spike tunneling, corner slide, ceiling vy=0, rotated-45
  over-bounding invisible wall, stairs/slope not auto-climbed,
  no air-jump off ledge, zero standing jitter, thin-wall camera
  pullback, spawn not inside floor, edge-standing touch debounce,
  deterministic trajectory. 84/84 tests. Headless FPS 3.2-5.4
  (SwiftShader software WebGL on VM — not a real-GPU claim).

### Fixed

- T05+T06 Dot review loop 1 (87/100): air-jump one tick after
  walking off a ledge — Y resolution set `grounded` before X/Z
  movement, so the stale flag survived the tick support ended and
  the next tick's jump check fired mid-air (vy +49.88). Grounded is
  now revalidated after the horizontal move (support must still
  overlap under the avatar); ledge test strengthened to assert
  grounded drops the exact tick the box passes the edge and jump
  next tick stays gravity-only. P3: held keys clear on window blur
  (focus loss swallows keyup), verified live headless. 84/84 tests.

- Dot T04 P3 fold-in: local MeshPart success path now passes the
  instance CastShadow to fitMeshToSize (was forced true);
  CastShadow=false leaves all loaded-mesh children castShadow=false
  (unit-tested).

- T04 Dot review loop 1 (88/100): local MeshPart counted only after
  its async loader settles — failure now reports fallback +
  placeholder (fixture: 12 rendered / 3 fallback / 11 non-rendered,
  0 local meshes, no `MeshPart(local)` claim) instead of rendered;
  scene bounds use the local ±Size/2 box transformed by the full
  CFrame matrix (rotation was ignored); placeholder box respects
  `CastShadow=false`. 60/60 tests, headless Chromium screenshot
  re-verified (success path unchanged: 13/2/11, 1 local mesh).

### Added

- T04 proxy renderer (ADR-0005): three@0.187.0 exact pin
  (+ @types/three@0.187.0), WebGLRenderer + OrbitControls debug
  camera, bundle loader with semantic validation and total instance
  accounting (rendered/fallback/non-rendered, exporter + renderer
  warnings surfaced, never silent). Part Block/Ball/Cylinder
  (Roblox X axis)/Wedge (high edge +Z) geometry, CornerWedge explicit
  fallback box + warning, flat material proxy (11 materials in
  fixture, Color3/BrickColor tint, transparency), MeshPart local
  OBJ/GLTF mesh or colored placeholder + warning, terrain plane/grid
  proxy, sky gradient, hemisphere + directional shadows, resize +
  dispose. Explicit-CFrame renderer fixture (26 instances, generator
  tools/fixtures/make-renderer-fixture.mjs, self-made star.obj)
  replaces origin-stacked SpikeGame layout for visual gate; fixture
  schema-validated in CI. Headless Chromium screenshot gate passed;
  demo chunk 679.73 kB (gzip 171.04 kB). 58/58 tests.

### Added

- T03 Lune exporter (ADR-0004): CLI `tools/exporter/export.luau`
  (.rbxl eksternal -> playtest-bundle.json skema v1), encoder tipe
  Vector3/CFrame/Color3/UDim2/UDim/Enum/Ref/BrickColor/NumberRange/
  Rect, allowlist property per grup class (non-default saja kecuali
  layout-critical), attributes/tags/source Luau terbawa, manifest
  aset + placeholder (+ `--asset-map`), laporan kompatibilitas
  `warnings[]` (field opsional baru di skema, non-breaking) untuk
  class cut-list/unknown dan nilai tak ter-encode. Mode
  `--deterministic` byte-identical antar-run. Validasi semantik di
  exporter + validator TS independen (`src/bundle/validateBundle.ts`)
  dengan 6 fixture negatif; bundle SpikeGame hasil ekspor di-commit
  sebagai fixture gate. Lune tidak diinstall di CI (jujur di ADR-0004):
  CI memvalidasi skema + fixture + validator TS. Temuan: Lune tidak
  bisa membaca `BasePart.Position` — authoring Rojo wajib `CFrame`,
  exporter memberi warning `cframe-position-unverified`. 44/44 tes (setelah fix loop 1).

### Fixed

- Dot review fix loop 1 (PR #4, 86/100): exporter sibling id
  assignment now marks every final id used and searches suffixes
  until unique (Part/Part/Part-2 -> part/part-2/part-2-2, reproduced
  first as duplicate-id semantic abort; ObjectValue Refs verified per
  sibling, deterministic two-run byte-identical, SpikeGame fixture
  unchanged). JSON writer markers are identity-based (NULL sentinel
  compared with ==, array items under a unique table key) so user
  attributes named __isNull/__isArray/items survive export + re-read
  verbatim instead of nulling/crashing the attributes object. Local
  Lune regression script `tools/exporter/test-exporter.luau`
  (documented command in ADR-0004 addendum; Lune not in CI) plus
  committed edge-case bundle fixture asserted by vitest + CI schema
  check. 44/44 tests.

- Dot review fix loop 1 (PR #3, 87/100): scheduler `step()` now
  snapshots the defer queue and timer list at step entry, before
  any handler runs, so work queued during a step
  (`task.defer`/`task.delay(0)`/`task.wait(0)` from raw, defer, or
  timer handlers) resumes next step per ADR-0003 (reproduced first:
  A,B,C,D all ran in step 1 with wait elapsed 0; now A in step 1,
  B/C/D in step 2 with elapsed = dt). Dead signal connections are
  removed on Disconnect and compacted on Fire. `task.defer` is
  explicitly labelled a runner approximation (next-step defer
  phase, not exact Roblox end-of-resumption-cycle) in ADR-0003 and
  API-CONTRACT. 28/28 tests; stress expectations unchanged.

### Added

- T02 pure-Luau scheduler + signal (ADR-0003): bootstrap Luau
  (`task.wait/spawn/defer/delay`, Signal
  `Connect/Once/Fire/Wait/Disconnect`, `WaitForChild` pattern on a
  minimal FakeInstance), JS only `step(dt)` + raw-event injection,
  deterministic resume ordering, gate a–e tests plus 100-coroutine /
  1800-step deterministic stress (28/28 tests total after fix loop 1). Scheduler and
  Signal Tier 1 rows marked TERBUKTI; full Instance stays T07.
  Demo page ticks the scheduler in Output.
- T01 Luau WASM wrapper: Vite + TypeScript scaffold (vite 8.4.2,
  typescript 7.0.2, vitest 5.1.2, all exact pins), `ILuauEngine`
  abstraction over luau-web@1.5.1 (MIT), host functions, stored Luau
  callbacks, error isolation to Output, minimal Output page, 8 gate
  tests (typed syntax, two-way host/callback, pure-Luau coroutine,
  error isolation, sandbox), CI build+test job. ADR-0002 records
  luau-web chosen, @luau-rs/luau rejected (experimental pure-Rust
  reimplementation), bundle sizes recorded. Three.js not added yet
  (T04).
- Three.js rules (PRD §6, T04, new `AGENTS.md`): pin `three@0.187.0`,
  import map / ES modules, `WebGLRenderer` default, consult
  https://threejs.org/docs/llms.txt before writing Three.js code,
  no legacy r128/global `THREE` patterns.

### Fixed

- Dot PR #2 fold-ins: `captureCallback` contract clarified — chunk
  returning a non-function (e.g. 42) logs one Output error then
  throws a clear TypeError; throwing stored callback logs to Output
  without affecting other callbacks; host tuple/array return tested;
  `destroy()` idempotent. ADR-0002 addendum separates Chromium
  visual evidence from WASM variant verification.
- Dot P3s (PR #1, pre-merge): CI now asserts each negative bundle
  fixture is rejected at the expected error location (not any error),
  added `invalid-placeholder-true-localpath.json` fixture;
  `AGENTS.md` clarifies the three@0.187.0 pin beats llms.txt
  latest-version advice and `import * as THREE` is valid module-local.
- Dot review fix loop 1 (PR #1, 87/100): T02 scope now explicitly
  covers the full Tier 1 scheduler/signal surface (`task.delay`,
  `Once`, `Disconnect`, single-resume `WaitForChild`, callback error
  isolation) as mandatory gate evidence before T03; bundle schema
  validates per-type `$type` value shapes and asset
  placeholder/localPath rules, with valid + negative fixtures checked
  in CI; T03 semantic validation and T11 quest-affecting missing-API
  gate failure made explicit; Tier 1 table marked TARGET until tests
  pass.

### Added

- Repository bootstrap: README, MIT license, CONTRIBUTING workflow,
  PR template, docs-only CI, ADR-0001 (decoupled hybrid architecture).
- PRD (`docs/PRD.md`): internal-only visual-proxy scope, decoupled
  hybrid architecture, bundle v1 summary, stage acceptance, risks,
  anti-emulator cut list.
- Task plan (`docs/TASKS.md`): T01–T13 in stages 0–5 with gates,
  estimates, and PR mapping to PR #12.
- API contract (`docs/API-CONTRACT.md`): Tier 1 supported+tested,
  Tier 2 stub+log, Tier 3 fail-loud Missing API Telemetry; Tier 1
  explicitly not final pending the pre-T11 GreenVillage API audit.
- Bundle schema draft (`schemas/playtest-bundle.v1.schema.json`).
