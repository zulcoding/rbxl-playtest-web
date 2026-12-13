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
   snapshot server+client (server menang per id) supaya prompt
   runtime LocalScript juga tampil. `Triggered` di-fire ke
   server DAN client (semantik replikasi Roblox), plus
   `PromptButtonHoldBegan/Ended` dan `TriggerEnded`.
2. **Seleksi + overlay HTML host** (`src/gui/PromptOverlay.ts`):
   Enabled + jarak avatar <= MaxActivationDistance + LOS AABB
   (raycast collider `CanCollide`, part jangkar dikecualikan,
   toleransi ujung 0,5 stud) bila `RequiresLineOfSight`.
   Eksklusivitas: `OnePerButton` = terdekat per tombol,
   `OneGlobally` = satu global, `AlwaysShow` selalu tampil;
   urutan deterministik jarak lalu id. Elemen diproyeksikan
   kamera (belakang kamera = sembunyi, tidak flip), teks
   `textContent` saja. Klik/tahan elemen `ClickablePrompt`
   `stopPropagation` (kamera orbit tidak berputar); elemen lain
   `pointer-events: none`.
3. **Hold state machine host**: `HoldDuration > 0` menampilkan
   progress; lepas tombol/pointer, keluar jarak, `Enabled=false`,
   LOS hilang, belakang kamera, atau Destroy me-reset hold
   tanpa `Triggered`. Selesai hold / tekan sesaat = `Triggered`
   tepat sekali; `event.repeat` diabaikan dan tombol harus
   dilepas dulu sebelum bisa memicu lagi (anti spam tahan E).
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
     (`Instance.new`) hanya ditulis ke konteks pembuatnya — id
     runtime konteks lain bisa tabrakan.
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

- 156/156 tests (16 baru `test/prompt-npc.test.ts`): snapshot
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
