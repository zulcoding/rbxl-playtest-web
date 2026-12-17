# ADR-0055: Input ContextAction/UserInput lokal

Status: Diimplementasikan dan diuji lokal (slice18). Paritas
Studio PC belum diverifikasi.

## Konteks

`UserInputService` T11 hanya keyboard terbatas + pointer
kiri/touch satu, `gameProcessedEvent` selalu `false`, dan
`ContextActionService` belum ada. Game yang memakai binding
aksi (interaksi E, tombol sentuh, klik kanan, capture mouse)
tidak bisa jalan. Enum gamepad KeyCode lama juga salah nilai
(ButtonA 1200; refleksi Lune: 1002).

## Keputusan

1. **Urutan dispatch deterministik**: ContextAction priority
   descending, tie = urutan bind (FIFO, pilihan runner),
   lalu UIS `InputBegan/InputChanged/InputEnded`.
   `gameProcessed` = host/TextBox fokus ATAU ada aksi Sink.
   Input yang sudah processed tidak memanggil CAS. Return
   `Enum.ContextActionResult.Sink` menghentikan aksi lebih
   rendah; return lain/`Pass` melanjutkan. Error fungsi aksi
   ditangkap, dilaporkan ke Output, diperlakukan `Pass`
   supaya dispatch host tidak mati.
2. **Binding atomik**: hanya `Enum.KeyCode`/`Enum.UserInputType`,
   divalidasi penuh sebelum state berubah; bind gagal tidak
   mengubah binding lama. Cap 256 aksi. Rebind/unbind aksi
   yang sedang ditahan mengirim `Cancel` tepat sekali; aksi
   baru tidak menerima `End` press lama. Held menyimpan
   instans binding, bukan nama (Dot PR85): self-rebind/
   unbind di dalam `Begin` mengirim `Cancel` ke instans lama
   sesudah Begin kembali, rebind di dalam `Cancel`/`End`
   tidak memberi terminal ke pengganti, instans basi di
   snapshot dispatch dilewati, dan tombol CAS yang
   self-rebind di Begin memasangkan UIS Began/Ended(Cancel)
   langsung (tombol lama ter-destroy). End/Change hanya ke
   instans penerima Begin, urutan Begin. Begin duplikat dan
   End yatim ditekan. Blur/visibility/suspend konsol
   meng-Cancel semua held; disconnect gamepad hanya held
   pad itu. `cancelActionHeld` men-snapshot baris held dan
   merevalidasi keanggotaan instans sebelum tiap callback
   (Dot PR85 loop2): handler Cancel yang meng-unbind aksi
   lain yang barisnya belum dikunjungi, me-rebind nama
   sama, atau UnbindAll tidak mengkorupsi iterasi,
   melewatkan cleanup tombol, atau memberi terminal
   kedua; binding/tombol pengganti yang dibuat di dalam
   Cancel bertahan. UnbindAll men-snapshot instans, jadi
   rebind nama yang belum dikunjungi juga bertahan.
   Penerima Begin yang belum masuk held registry
   direkonsiliasi sampai stabil sebelum held didaftarkan
   (Dot PR85 loop3): invariantnya held hanya berisi
   instans yang masih terdaftar, jadi Cancel cleanup yang
   meng-unbind/me-rebind/men-Destroy tombol penerima lain
   — sudah Begin, belum Begin, rantai tiga penerima,
   maupun penerima Sink — mengirim Cancel tepat sekali ke
   instans basi, pengganti tidak ikut press lama, dan
   tidak ada End yatim ke instans ter-unbind. Satu sapuan
   tidak cukup karena Cancel cleanup bisa menginvalidasi
   penerima yang sudah diperiksa sapuan itu; rekonsiliasi
   mengulang dari awal sesudah tiap Cancel (instans basi
   tidak pernah terdaftar lagi, jadi loop monoton dan
   berhenti), dipicu perubahan `bindingGen` yang naik
   pada tiap mutasi registry selama Begin supaya dispatch
   tanpa mutasi tetap linear.
3. **Tombol sentuh CAS**: client saja, ScreenGui
   `ContextActionGui` di PlayerGui (ResetOnSpawn=false,
   DisplayOrder=10), ImageButton 64x64 + label Title, posisi
   default deterministik kanan-bawah urutan priority/seq,
   `SetPosition` UDim2 override, `SetTitle/SetDescription/
   SetImage` tersimpan walau tanpa tombol (superset).
   Press = hanya aksi pemilik + UIS processed=true. Destroy
   tombol oleh script meng-unbind + Cancel bila ditahan.
   Server bind tidak membuat tombol.
4. **UIS**: enum lengkap terverifikasi Lune
   (ContextActionResult/Priority, MouseBehavior,
   PreferredInput, OverrideMouseIconBehavior, UserInputType
   Gamepad1-8, KeyCode gamepad/F1-F12/keypad).
   `Enum.KeyCode.Unknown=0` alias kompatibilitas lama;
   refleksi Lune hanya punya `None=0`. Default property UIS
   tidak terbaca Lune, jadi default runner desktop
   (Keyboard/Mouse true, Touch/Gamepad dari host) adalah
   pilihan runner, bukan klaim Studio. Capability +
   PreferredInput + OnScreenKeyboardVisible read-only untuk
   script; host menulisnya. `MouseDeltaSensitivity` finite
   >= 0; enum property divalidasi tipe enum-nya.
5. **Host murni** (`src/input/hostInput.ts`): mapping
   `KeyboardEvent.code` -> KeyCode, mouse button 1/2/3,
   PointerTracker multi-touch per pointerId, MouseMovement
   delta tracker (coalesce per frame, total tidak hilang),
   wheel normalisasi deltaMode + tanda Z positif ke atas,
   GamepadTracker standar W3C (deadzone 0,15 rescale,
   epsilon axis, urutan tombol lalu thumbstick, pad hilang
   dari polling = End tombol ditahan + sumbu ke nol).
   Polling 50 ms dengan pagar generasi `GamepadPollState`
   (Dot PR85): blur/visibility/konsol meng-invalidate poll
   in-flight (payload sisa, hasil Sink terlambat, dan
   vektor gerak poll lama dibuang) + mereset tracker/Sink
   semua pad sejalan Cancel semua held di Luau, jadi poll
   sesudah refocus merekonsiliasi ButtonA yang masih
   ditahan sebagai Begin baru dengan Sink segar.
   Disconnect satu pad memakai `invalidatePad` (loop2):
   hanya pad itu yang direset, poll in-flight di-rollback
   ke state sebelum poll + payload yang sudah terkirim
   (`recordResult` = ack), dan state diff + Sink pad yang
   bertahan dipertahankan — masih ditahan tanpa Begin
   duplikat, dilepas sebelum poll berikut (termasuk End
   antrean yang terbuang pagar) tetap End/sumbu-nol tepat
   sekali, reconnect pad yang putus dengan tombol ditahan
   = Begin baru. Ack basi payload yang sudah ter-dispatch
   ke Luau sebelum pagar disconnect direkonsiliasi untuk
   pad bertahan (bukan untuk invalidate menyeluruh, yang
   Cancel semua held di Luau) dan gerak avatar diterbitkan
   ulang dari state terekonsiliasi itu. Transisi tersampel
   yang belum terkirim dipertahankan sebagai antrean
   pending sebelum diff poll berikut (End tersampel lalu
   tekan lagi = End + Begin baru, bukan press menyatu).
   Baseline epsilon thumbstick = posisi terkirim terakhir,
   kembali ke nol selalu di-emit. Vektor avatar dihitung
   dari state terkirim + Sink, bukan fisik mentah yang
   Begin/Change-nya belum terkirim; Begin ButtonA Pass
   yang ter-ack memberi pulsa lompat diskret satu kali
   (replay Begin+End tetap melompat, Sink nol). Pulsa
   belum terbit dimiliki per pad pemiliknya (Dot PR85
   loop3): `invalidatePad` membuang pulsa pad yang putus
   saja, invalidate menyeluruh blur/konsol membuang
   semuanya, pulsa belum terbit kedaluwarsa di poll
   berikut, dan movement hanya mengalihkan pulsa poll
   ini yang pemiliknya masih connected di snapshot
   movement. Pengalihan itu bukan konsumsi (loop4, Dot
   89/100): `movement()` memisahkan level ditahan
   (`jump`, replaceable) dari pulsa per pemilik
   (`jumpPulses`) yang di-latch `JumpPulseLatch`
   renderer, jadi publish berikutnya — survivors-only
   sesudah disconnect pad lain maupun poll netral —
   tidak menimpa press valid yang belum dilihat tick.
   Frame input hanya menangkap id latch pending;
   konsumsi tepat sekali terjadi di fixed step pertama
   yang benar-benar jalan (`CharacterInput.jumpPulse`,
   coalesce semua pulsa tertangkap jadi satu lompat per
   tick, pulsa pemilik baru yang datang sesudah capture
   menunggu frame berikut sedangkan pulsa pemilik sama
   coalesce ke entri tertangkapnya, frame 0-step/async
   terbuang tidak mengonsumsi). Cancel pemilik disconnect (host +
   latch renderer), blur, dan konsol sebelum tick
   membuang pulsa yang belum terkonsumsi — termasuk
   yang sudah tertangkap frame async — reconnect index
   sama tidak menghidupkan id lama, disconnect sesudah
   konsumsi tanpa efek, dan held jump (termasuk
   mendarat sambil ditahan) tidak berubah. Audit
   one-shot lain: hanya pulsa ini yang menyeberangi
   snapshot replaceable. Space di-gate per press sampai
   ack CAS press yang sama (Dot PR85 88 P2-1): level
   Space fisik yang belum ter-ack tidak masuk input
   avatar sama sekali, jadi frame segar sesudah keydown
   sebelum ack tidak takeoff duluan dan Sink yang tiba
   belakangan tidak perlu membatalkan lompat. Ack Pass
   press yang sama menjadikannya level disetujui bila
   masih ditahan (held re-jump saat mendarat) plus pulsa
   diskret yang coalesce dengan level/edge tick itu,
   jadi tap yang lepas sebelum ack dan ack yang tiba
   sesudah mendarat tetap tepat satu lompat/buffer;
   Sink/processed/cancel blur-konsol/ack gagal = nol
   lompat untuk press itu. Tanpa binding CAS ack-nya
   Pass, jadi lompat default tetap jalan sesudah ack
   (gate menunggu keputusan, bukan mematikannya).
   Keputusan adalah snapshot dispatch Begin press itu:
   binding yang muncul/hilang di tengah press tidak
   mengubah press yang sudah diputuskan, press
   berikutnya dinilai binding terkini. Ketik Space di
   TextBox fokus adalah processed, bukan press avatar
   (tidak ada identitas press/pin untuk ack-nya).
   Prompt keyboard dipin per press saat keydown fisik
   (Dot PR85 88 P2-2): token press host menyimpan id
   target prompt terpilih untuk tombol itu (atau null),
   ack Pass hanya mengaktifkan target pin itu sesudah
   revalidasi keadaan terkini (masih terlihat terpilih:
   Enabled/jarak/LOS/eksklusivitas/belakang kamera, dan
   KeyboardKeyCode masih tombol press ini) — target
   destroy/disable/keluar jarak/kalah eksklusivitas/
   ganti tombol atau pin null berarti nol aktivasi,
   tanpa fallback ke prompt lain yang kini terdekat.
   Identitas pin adalah id instance, stabil melewati
   rebuild elemen overlay. Hold mulai saat replay sesudah
   revalidasi (tanpa kredit ack->snapshot, frame pertama
   di-clamp ke irisan sejak replay sampai timestamp batas
   frame yang sama dengan dt, bukan jam sesudah proyeksi,
   loop5/loop6/loop7), hold yang
   sudah lepas sebelum ack di-replay berpasangan
   keyDown+keyUp dan reset tanpa trigger. Snapshot aktivasi
   yang diterima dibawa sampai dispatch: perubahan field
   kualifikasi di tengah hold/sesudah overlay selesai
   menolak aktivasi basi walau kedua salinan sepakat nilai
   baru (loop6), dan fingerprint-nya dicek ulang otoritas
   Luau tepat sebelum Triggered di-emit supaya update normal
   selama await snapshot konteks lain tidak meng-emit
   konfigurasi lama (loop7; atomik per konteks, bukan antar
   dua konteks bundle). Wheel/pointer adalah event
   langsung dan mouse-move delta terakumulasi, bukan
   snapshot.
   ButtonA/Thumbstick1 yang di-Sink menahan jump/gerak
   avatar core; E yang di-Sink menahan prompt; wheel Sink
   menahan zoom; klik kiri Sink membatalkan drag orbit
   hanya bila identitas per-penekanan pointer masih sama
   dan drag itu milik pointer tersebut (Sink terlambat
   penekanan lama tidak membatalkan drag penekanan baru).
6. **Capture/cursor**: snapshot dirty JSON (seq, MouseBehavior,
   icon, sensitivity, preferred/last input, aksi terurut,
   held keys, gamepad terhubung) dari Luau ke host; drain
   dirty UIS/CAS ditandai gui=true. LockCenter/
   LockCurrentPosition = cursor none + pointer lock diminta
   hanya dari gesture pointerdown; ForceHide/icon disabled
   = none kecuali ForceShow. MouseIcon cloud/eksternal/
   rbxassetid tidak di-fetch (cursor default); icon lokal
   hanya path `/`, `./`, `data:image/` aman.
7. **Touch/TextBox/fokus**: multi-touch per touchId,
   TouchStarted/Moved/Ended, TouchTap (<=12 px, <=0,5 dtk
   virtual), TouchTapInWorld tanpa raycast dunia.
   Ketik di TextBox game = UIS processed=true, CAS tidak
   dipanggil (handler host capture-phase karena editor
   stopPropagation); IsKeyDown tetap true. WindowFocused/
   FocusReleased hanya transisi; blur Cancel dulu.
   JumpRequest pada Begin Space/ButtonA tidak processed.
   LastInputTypeChanged + PreferredInput mengikuti jenis
   input terakhir. Thumbstick terdefleksi dipasangkan
   Change ke nol saat disconnect pad itu, blur/visibility,
   dan suspend konsol (`cancelAllInput` host: Cancel semua
   held Luau tanpa sinyal fokus), supaya GetGamepadState
   tidak basi bila stick dilepas saat tidak fokus.
8. **Exporter**: UIS/CAS dikenal sebagai service runtime
   client tanpa properti authored karangan (kasus M Lune).
   Studio/save-back tidak ditambah: keduanya bukan kelas
   authored yang dibuat di Studio.

## Batasan jujur

- InputObject masih plain table (UserInputType/State,
  KeyCode, Position, Delta), bukan Instance.
- `GetBoundActionInfo` superset (name/title/description/
  image/position/inputTypes/priority/createTouchButton).
- Sensor accelerometer/gyro/VR dan OnScreenKeyboard tidak
  nyata; property ada, event tidak di-fire host.
- TouchTapInWorld tanpa raycast; posisi = posisi tap.
- Pointer lock nyata bergantung gesture+izin browser;
  proof headless hanya membuktikan dataset/cursor.
- Gamepad dibuktikan tracker/unit + Luau, bukan hardware.
- Paritas Studio PC (urutan tie, error aksi, default UIS)
  belum diverifikasi.

## Bukti

- `test/input-context.test.ts`: 33 tes (enum/readonly,
  priority/tie/Sink, Pass/JumpRequest/preferred, mouse,
  touch/TextBox, gamepad, bind atomik/info, lifecycle
  Cancel, tombol CAS, dirty snapshot, fixture, benchmark
  dispatch 200 aksi median ~13 ms per 20 pasang Begin/End
  + PointerTracker 10k move, shared-machine; loop2:
  Cancel bersarang antar-tombol, rebind-di-Cancel +
  UnbindAll snapshot instans, disconnect pad lain dengan
  pad bertahan ditahan/dilepas + queued End terbuang
  pagar, suspend/blur sumbu nol, rollback parsial poll;
  loop3: rekonsiliasi cleanup Begin sampai stabil +
  pulsa lompat per pad pemilik; loop4: latch pulsa
  renderer+controller end-to-end — disconnect pad lain
  sebelum frame, cancel pemilik/blur/konsol, coalesce,
  reconnect, held, Space tap).
- Fixture `input-context-bundle.json` (16 instance,
  generator `make-input-context-fixture.mjs`).
- Exporter Lune: semua PASS termasuk kasus M.
- `npm run proof:input-context`: 10/10 assertion (E Sink
  priority, Q Pass, klik kanan Sink, tombol Lompat,
  TextBox processed, M capture LockCenter->Default,
  kontrol Enabled=false), benchmark SwiftShader median
  ~2,2 FPS (bukan GPU asli), screenshot overview/capture/
  interacted/disabled diperiksa visual.
- Full suite lokal 49 file: 1018 passed, 0 skipped, 1018
  total; build produksi lulus (juga di dalam proof).
- Loop Sol CCS (Max disconnect 2x ~271 dtk, lalu High
  79/100, 1 P1 + 7 P2 + 1 P3; loop lanjut 85/85/88/89, fix pointerId bridge, terminal fan-out, agregat gamepad per pad, token penekanan, chord mouse, magnitude Euclidean; re-review akhir tanpa blocker pada blok agregasi): hover tidak lagi memblokir
  klik, hasil CAS terlambat sesudah release diabaikan,
  Sink gamepad bertahan selama ditahan, poll kosong
  rekonsiliasi disconnect + blur tidak menulis gerak,
  ownership pointer GUI per pointerId, delta pointer-lock
  dari movementX/Y, processed terminal tidak hilang,
  MouseIcon `//host` ditolak, zoom wheel unit ternormalisasi.
- Loop Dot PR #85 (80/100, 3 P2): identitas instans binding
  CAS (self-rebind Begin/Cancel/End + tombol CAS, pengganti
  tanpa terminal), pagar generasi poll gamepad
  (invalidate blur/disconnect + rekonsiliasi ButtonA
  refocus), identitas per-penekanan pointer + ownership
  drag untuk Sink terlambat. Tes regresi keempatnya di
  `test/input-context.test.ts`.
- Loop2 Dot PR #85 (88/100, 2 P2; Sink pointer + docs
  tertutup, exact-head CI 1002 passed + 1 skipped):
  `cancelActionHeld` snapshot + revalidasi (Cancel A
  meng-unbind tombol B yang ditahan tidak deref nil/
  skip cleanup; rebind di Cancel + UnbindAll instans
  baru bertahan) dan disconnect per-pad `invalidatePad`
  dengan rollback state terkirim (pad bertahan dilepas
  sebelum poll berikut / queued End terbuang pagar tetap
  terminal tepat sekali, masih ditahan tanpa Begin
  duplikat/Sink macet). Varian sekelas: sumbu nol
  disconnect/blur/suspend konsol, gerak avatar dari
  state terkirim. Tes regresi loop2 di
  `test/input-context.test.ts` (27 tes input).
- Loop3 fix Dot PR #85 loop2 (88/100 CHANGES REQUESTED,
  2 P2 sekelas; repro loop2 tertutup, exact-head CI
  sebelumnya 1007 passed + 1 skipped, 1008 total):
  rekonsiliasi penerima Begin sampai stabil sebelum held
  didaftarkan (Cancel cleanup meng-unbind/me-rebind/
  men-Destroy tombol penerima lain, rantai tiga, Sink,
  bind nama baru, ekuivalen End/Change, multi-row) dan
  pulsa lompat ButtonA dimiliki per pad (disconnect
  pemilik membuang, pad lain/dua pad/ack basi/replay
  tepat sekali, blur/konsol membuang semua, kedaluwarsa
  poll berikut, reconnect index sama tidak menghidupkan).
  Tes regresi loop3 di `test/input-context.test.ts`
  (29 tes input); full suite lokal 1010 passed,
  0 skipped, 1010 total.
- Loop4 fix Dot PR #85 (89/100 CHANGES REQUESTED, 1 P2
  end-to-end pulse handoff; CAS + disconnected-owner
  pulse tertutup, exact-head CI sebelumnya 1009 passed
  + 1 skipped, 29 tes input): latch pulsa diskret per
  pemilik di renderer terpisah dari level replaceable,
  konsumsi hanya di fixed step avatar, cancel
  pemilik/fokus sebelum tick, coalesce satu lompat per
  tick. Tes regresi loop4 di `test/input-context.test.ts`
  (31 tes input); full suite lokal 1013 passed,
  0 skipped, 1013 total.
- Fix lanjutan Dot PR #85 (88/100 CHANGES REQUESTED,
  2 P2 independen; latch pulsa loop4 tertutup, Sol High
  loop sebelumnya 92 APPROVE, exact-head CI sebelumnya
  50047949982 hijau 1012 passed + 1 skipped, 31 tes
  input): (P2-1) Space tidak lagi takeoff sebelum
  keputusan CAS — level fisik press yang ack-nya belum
  Pass tidak masuk avatar, Pass press yang sama =
  level disetujui + pulsa coalesce tepat satu lompat,
  Sink/processed/cancel/ack gagal = nol, tanpa binding
  ack Pass jadi lompat default sesudah ack, keputusan
  snapshot Begin (binding muncul/hilang tengah press
  hanya menilai press berikutnya), TextBox processed
  bukan press avatar; (P2-2) replay prompt dipin ke
  target saat keydown dan direvalidasi saat ack tanpa
  fallback prompt lain (A->B dan tanpa-prompt->B nol
  trigger B, destroy/disable/keluar jarak/ganti tombol
  nol, identitas stabil melewati rebuild, hold dari
  ack; revalidasi memakai snapshot prompt segar sesudah
  dispatch CAS, bukan frame render terakhir, dan cleanup
  lepas replay hanya untuk press yang mengaktifkan —
  ack tap lama urutan terbalik tidak membatalkan hold
  press baru, Sol Max CCS). Baris batasan lama yang
  menerima kedua perilaku itu dihapus/diganti keputusan
  di atas. Tes regresi di
  `test/input-context.test.ts` (33 tes input) +
  `test/prompt-npc.test.ts` (25 tes); full suite lokal
  1018 passed, 0 skipped, 1018 total.
- Loop5 fix Dot PR #85 (88/100, 2 P2): (P2-1) revalidasi
  replay memakai jalur bersama
  `replayPinnedPromptAfterCas` (replikasi server->client,
  snapshot server lalu client terakhir, merge
  `requireClientAgreement`) — divergensi salinan client
  bundle pada field aktivasi sesudah replikasi (mis. CAS
  Begin ganti tombol E->F + Pass) membuang prompt dari
  revalidasi dan dispatch, pin basi nol Triggered;
  merge render tetap server-otoritatif. (P2-2) kredit
  hold ack->snapshot dihapus, hold mulai di replay dan
  hanya frame terpantau yang mengkredit. Tes:
  `test/input-context.test.ts` 33 tes input,
  `test/prompt-npc.test.ts` 27 tes prompt; full suite
  lokal 49 file 1020 passed, 0 skipped.
- Loop6 fix Dot PR #85 (88/100, 2 P2): (P2-1) clamp frame
  pertama hold dipulihkan tanpa kredit ack — frame dt>0
  pertama sesudah aktivasi hanya mengkredit irisan sejak
  aktivasi (replay ujung interval 100 ms, prompt 50 ms
  tidak trigger pada frame berikutnya; refresh dt=0 tidak
  menghabiskan clamp). (P2-2) snapshot aktivasi yang
  diterima dibawa overlay sampai dispatch: perubahan field
  kualifikasi tengah hold (server HoldDuration 0,2->1
  tereplikasi konvergen) me-reset + menuntut press baru,
  dispatch menolak konfigurasi berbeda dari snapshot
  walau antar salinan sepakat (bundle + runtime); audit
  field kualifikasi vs nama/teks/uiOffset. Tes terpisah:
  `test/input-context.test.ts` 33 tes input,
  `test/prompt-npc.test.ts` 30 tes prompt; full suite
  lokal 49 file 1023 passed, 0 skipped; build lulus.
- Loop7 fix Dot PR #85 (88/100, 2 P2): (P2-1) ujung clamp
  frame pertama hold adalah timestamp batas frame yang sama
  dengan dt (diteruskan host ke overlay), bukan jam sesudah
  proyeksi — aktivasi 97/batas 100/proyeksi selesai 130
  mengkredit 3 ms, frame batas 132 total 35 ms <= elapsed
  sejak aktivasi, prompt 50 ms tidak selesai pada elapsed
  nyata 36 ms; kredit antar frame tidak tumpang tindih.
  (P2-2) fingerprint konfigurasi aktivasi yang diterima
  dicek ulang otoritas Luau (server bundle/pemilik runtime/
  salinan client) dalam dispatch yang sama tepat sebelum
  Triggered di-emit; update normal HoldDuration selama host
  menunggu snapshot konteks lain tidak lagi lolos lewat
  perbandingan entry basi. Jaminan persis: atomik per
  konteks, bukan antar dua konteks bundle — perubahan
  sebelum cek server = nol Triggered/TriggerEnded kedua
  konteks; perubahan salinan client sesudah server
  meng-emit tapi sebelum cek client =
  Triggered+TriggerEnded server saja, client nol. Tes:
  timing loop6 diperluas jam proyeksi terpisah + regresi
  deterministik snapshot ditahan/update normal bundle +
  runtime, kontrol positif, batas non-atomik.
  `test/input-context.test.ts` 33 tes input,
  `test/prompt-npc.test.ts` 31 tes prompt; full suite
  lokal 49 file 1024 passed, 0 skipped; build lulus.
  Paritas Studio PC belum diverifikasi.
