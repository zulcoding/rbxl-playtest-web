# ADR-0010 — ProximityPrompt + Humanoid MoveTo

Status: diterima (T10, PR #10). Branch `feat/t10-prompt-npc`.

## Konteks

T08 menghidupkan sinyal `ProximityPrompt.Triggered` /
`BasePart.Touched` yang di-fire host, dan T09 merender HUD DOM,
tetapi prompt belum punya jarak/tombol/hold dan
`Humanoid:MoveTo` masih fail-loud berlabel. Gate T10 (Gemini):
prompt `MaxActivationDistance` (default 10) + `Enabled`, overlay
HTML Object/Action/tombol E + progress hold, tampil/sembunyi/
destroy, E/klik -> `Triggered(player)` tanpa konflik kamera,
terdekat-saja deterministik; hold lepas/keluar jarak/disable
reset tanpa trigger, repeat diabaikan. `Humanoid:MoveTo` garis
lurus datar: WalkSpeed, facing, clamp overshoot, zero-distance
tanpa NaN, MoveTo baru membatalkan lama tanpa finished palsu,
Destroy bersih, timeout 8 detik / terblokir ->
`MoveToFinished(false)`, sampai -> `(true)`, dirty sync.
`Touched`/`TouchEnded` tanpa flicker di tepi, termasuk part
`CanCollide=false`. Teks selalu `textContent`, label belakang
kamera tersembunyi, orphan DOM 0.

## Keputusan

1. **Snapshot prompt per konteks** (`promptSnapshot` di bootstrap
   Luau): prompt descendant Workspace yang parent-nya BasePart
   (atau Attachment di part / Model ber-PrimaryPart) dikirim ke
   host dengan props hidup (Enabled, ActionText, ObjectText,
   HoldDuration, MaxActivationDistance, RequiresLineOfSight,
   KeyboardKeyCode, ClickablePrompt, Exclusivity, UIOffset) +
   posisi part jangkar. Prompt di storage/unparented tidak
   dikirim. Mutasi prompt/part masuk dirty queue yang sama;
   WorldBridge me-refresh overlay bersama HUD. Host menggabung
   snapshot server+client dengan server otoritatif untuk prompt
   bundle (`mergePromptEntries`, Dot PR#10 loop 1 B1): salinan
   client bundle selalu dibuang, jadi prompt yang server
   pindahkan ke storage/destroy/disable di tengah hold tidak
   tetap terpilih dari salinan basi; prompt runtime client
   tetap tampil. Pengecualian revalidasi replay/dispatch
   (Dot PR85 loop5 P2-1): sesudah `syncReplication`, merge
   `requireClientAgreement` menuntut salinan client bundle
   ada dan sepakat field aktivasi dengan server —
   divergensi lokal client (tombol/disable/durasi/jarak/
   LOS/klik/eksklusivitas/parent/posisi) menolak pin dan
   dispatch, bukan ditutup salinan server. Hold replay
   dihitung mulai revalidasi tanpa kredit interval
   ack->snapshot (loop5 P2-2); frame target hilang me-reset.
   Loop6 (Dot PR85 88/100, 2 P2): frame dt>0 pertama sesudah
   aktivasi hanya mengkredit irisan sejak aktivasi (clamp
   frame pertama, tanpa kredit ack; refresh dt=0 tidak
   menghabiskannya), dan snapshot aktivasi yang diterima
   dibawa sampai dispatch selesai — field kualifikasi yang
   berubah di tengah hold (termasuk perubahan server yang
   tereplikasi konvergen ke client) me-reset hold + menuntut
   press baru, dispatch menolak konfigurasi terkini yang
   berbeda dari snapshot itu. Loop7 (Dot PR85 88/100, 2 P2):
   ujung clamp frame pertama adalah timestamp batas frame
   yang sama dengan yang menghasilkan dt (host meneruskannya
   ke overlay), bukan jam sesudah proyeksi, jadi kredit antar
   frame tidak tumpang tindih dan total kredit tidak melebihi
   elapsed sejak aktivasi pada batas frame yang dinilai; dan
   fingerprint konfigurasi aktivasi yang diterima dicek ulang
   otoritas Luau dalam dispatch yang sama tepat sebelum
   `Triggered` di-emit, bukan hanya dibandingkan antar
   snapshot host yang bisa basi selama await snapshot konteks
   lain. Id runtime ter-namespace per konteks
   (`runtime:server:N` / `runtime:client:N`, B2) untuk
   `Instance.new` + Clone, jadi counter sama tidak tabrakan.
   `Triggered` prompt bundle di-revalidasi server dulu
   (Enabled + descendant Workspace + jangkar part Workspace +
   fingerprint aktivasi di `firePrompt`) dan client hanya
   di-fire bila server lolos — gagal cek server = nol
   `Triggered`/`TriggerEnded` dua konteks; prompt runtime
   hanya ke konteks pemilik dengan cek fingerprint yang sama.
   Plus `PromptButtonHoldBegan/Ended` dan `TriggerEnded`
   (hanya sesudah Triggered terkirim, per konteks).
2. **Seleksi + overlay HTML host** (`src/gui/PromptOverlay.ts`):
   Enabled + jarak avatar <= MaxActivationDistance + LOS AABB
   (raycast collider `CanCollide`, part jangkar dikecualikan,
   toleransi ujung 0,5 stud) bila `RequiresLineOfSight`.
   Eksklusivitas: `OnePerButton` = terdekat per tombol,
   `OneGlobally` = satu global, `AlwaysShow` selalu tampil;
   urutan deterministik jarak lalu id. Filter belakang kamera
   berjalan SEBELUM pemilihan pemenang per tombol (P2): prompt
   E tersembunyi di belakang kamera tidak memblokir prompt E
   di depan, dan tidak terpilih sama sekali. Elemen
   diproyeksikan kamera (tidak flip), teks
   `textContent` saja. Klik/tahan elemen `ClickablePrompt`
   `stopPropagation` (kamera orbit tidak berputar); elemen lain
   `pointer-events: none`.
3. **Hold state machine host**: `HoldDuration > 0` menampilkan
   progress; lepas tombol/pointer, keluar jarak, `Enabled=false`,
   LOS hilang, belakang kamera, Destroy, atau perubahan field
   kualifikasi dari snapshot aktivasi yang diterima me-reset
   hold tanpa `Triggered` (perubahan kualifikasi juga
   menuntut press baru). Frame pertama sesudah aktivasi
   di-clamp ke irisan sejak aktivasi sampai timestamp batas
   frame itu (loop7). Selesai hold / tekan
   sesaat = `Triggered` tepat sekali dengan snapshot aktivasi
   diteruskan ke dispatch dan fingerprint-nya dicek ulang
   otoritas tepat sebelum emit (loop7); `event.repeat`
   diabaikan dan tombol harus dilepas dulu sebelum bisa
   memicu lagi (anti spam tahan E).
4. **MoveTo = niat Luau, simulasi host**: `Humanoid:MoveTo(point
   [, part])` di bootstrap hanya memvalidasi (Vector3 finite,
   root part ada) dan mengantre request (satu per Humanoid;
   yang baru menggantikan lama tanpa finished untuk lama).
   WorldBridge men-drain request tiap frame dan mensimulasikan
   gerak garis lurus datar fixed-step 60 Hz:
   - NPC: badan `NpcMover` = `CharacterController` AABB yang sama
     dengan player (gravitasi, kolisi sumbu-terpisah, facing
     turn), part Model sendiri dikecualikan dari collider.
     Hasil ditulis balik `setNpcState`: semua BasePart Model
     digeser delta HRP + diputar yaw, dirty ke Three/AABB di
     konteks peminta, suppress di konteks lain. NPC runtime
     (`Instance.new`) hanya ditulis ke konteks pembuatnya —
     instance runtime memang hanya ada di konteks itu (id
     `runtime:<konteks>:N`).
   - Player: controller utama auto-move dengan input override;
     input manual membatalkan diam (tanpa finished palsu),
     respawn juga membatalkan.
   - Speed di-clamp `min(WalkSpeed, jarak/dt)` per fixed step:
     tidak pernah overshoot; zero-distance langsung sampai
     tanpa arah NaN. `WalkSpeed` berubah live dari dirty
     Humanoid. Target part (`MoveTo(point, part)`) mengikuti
     posisi live part.
   - Sampai -> `MoveToFinished(true)`; timeout 8 detik
     (termasuk terblokir dinding) -> `(false)` tepat sekali;
     Destroy Humanoid/HRP/Model membatalkan diam tanpa
     finished. Finished di-fire di konteks peminta, jadi
     handler patroli bisa `MoveTo` lagi.
5. **Touched hysteresis dipertahankan + cleanup**: enter 0,02 /
   exit 0,12 stud (T06) mencegah flicker osilasi tepi; part
   `CanCollide=false` tetap `Touched` bila `CanTouch`. Collider
   yang dicabut (Destroy/reparent) atau `CanTouch` dimatikan
   saat disentuh sekarang mem-fire `TouchEnded` tepat sekali
   dengan nama part yang benar, bukan state basi.

## Konsekuensi / keterbatasan jujur

- Posisi jangkar adalah field kualifikasi snapshot aktivasi:
  prompt di part yang bergerak >1e-6 stud di tengah hold
  me-reset konservatif dan menuntut press baru (loop6);
  paritas prompt bergerak dengan Studio belum diverifikasi.
- Cek fingerprint + emit `Triggered` atomik per konteks,
  bukan antar dua konteks bundle (loop7): perubahan sebelum
  cek server = nol `Triggered`/`TriggerEnded` kedua
  konteks; perubahan salinan client sesudah server meng-emit
  tapi sebelum cek client = `Triggered`+`TriggerEnded`
  server saja, client nol. `TriggerEnded` tetap dikirim ke
  konteks yang `Triggered`-nya terkirim walau konfigurasi
  berubah sesudahnya.
- NPC adalah proxy AABB 2x5x2 seperti avatar player; tidak ada
  animasi, pathfinding (garis lurus saja, sesuai cut list),
  lompat otomatis, atau `MoveTo` naik tangga/slope — terblokir
  berarti menunggu timeout 8 detik seperti Roblox.
- `Touched` NPC (part NPC menyentuh part dunia) dibuang; hanya
  player yang mem-fire Touched di v1.
- Bagian Model NPC di luar descendant Model (weld eksternal)
  tidak mengikuti `setNpcState`.
- Prompt `Style=Custom`, gamepad `ButtonX`, dan
  `ProximityPromptService` belum didukung; keyboard subset
  KeyCode umum + klik/tahan saja.
- LOS adalah raycast AABB dunia (rotasi part over-bound seperti
  collider T06), bukan raycast mesh presisi.
- FPS screenshot headless SwiftShader ~2,0 bukan klaim GPU.

## Bukti

- 160/160 tests (20 `test/prompt-npc.test.ts`, termasuk Dot
  loop 1: P2 belakang kamera tidak memblokir depan, B1 merge
  server otoritatif + storage/destroy/disable tengah hold =
  nol Triggered dua konteks lalu re-enable tepat sekali, B2
  runtime server/client nomor counter sama aksi beda klik
  hanya pemilik): snapshot
  default/storage/runtime, nearest-only/tie/AlwaysShow/per-
  tombol, LOS, overlay XSS/belakang kamera/orphan 0, klik +
  ClickablePrompt=false, repeat, hold progress + semua jalur
  reset, E2E Triggered(player) server+client, NPC WalkSpeed/
  facing/overshoot/finished/dirty sync server+client,
  zero-distance, cancel tanpa finished palsu, terblokir timeout
  8 detik, Destroy bersih, NPC runtime, target NaN/tanpa root,
  player auto-move + cancel manual, Touched tepi/CanCollide=
  false/collider hilang.
- Screenshot Chromium `t10-prompt-npc-chromium.png` (prompt
  "E Ambil koin" + ObjectText CoinPad tampil, Skor 0) dan
  `t10-prompt-triggered-chromium.png` sesudah E nyata via CDP
  (Skor 10, triggers=1, NPC MoveToFinished true + patroli lagi,
  telemetry=0), diinspeksi visual.
- Loop7 (Dot PR85): tes timing jam proyeksi terpisah
  (aktivasi 97, batas frame 100/132, evaluasi 130/133,
  kredit total 35 ms <= elapsed, prompt 50 ms belum
  trigger) + regresi deterministik snapshot ditahan/update
  normal HoldDuration bundle+runtime = nol
  Triggered/TriggerEnded, kontrol positif, batas
  non-atomik server-saja. `test/prompt-npc.test.ts` 31 tes,
  `test/input-context.test.ts` 33 tes; full suite lokal
  49 file 1024 passed, 0 skipped; build produksi lulus.
  Paritas Studio PC belum diverifikasi.
