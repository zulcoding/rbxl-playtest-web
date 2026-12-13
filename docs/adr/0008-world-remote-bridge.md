# ADR-0008 — Math/world bridge + Remote loopback

Status: diterima (T08, PR #8). Branch `feat/t08-world-remote-bridge`
(nama dari brief Gemini; TASKS.md menyebut
`feat/t08-world-bridge-remote` — branch brief yang dipakai).

## Konteks

T07 menghidupkan Instance tree dua konteks terisolasi, datatype
sebatas nilai beku, dan member T08 fail-loud berlabel. T08 membuka
jalur antar konteks satu-satunya (Remote), datatype yang bisa
dihitung, Player/Character/Humanoid yang terhubung avatar T05,
TweenService di scheduler, dan mutasi Luau yang mengalir ke
renderer Three + AABB sekali per frame. Gate Gemini: tidak ada
shared state selain Remote; payload deep-clone; dirty flush tepat
sekali; respawn tanpa state basi.

## Keputusan

1. **Datatype nilai murni Luau** di bootstrap DataModel:
   Vector3/Vector2 (aritmetika, Magnitude/Unit/Dot/Cross/Lerp,
   `==` nilai), CFrame (new/lookAt/Angles/fromAxisAngle/fromMatrix,
   multiply CFrame*CFrame dan CFrame*Vector3, Inverse,
   Position/Look/Right/UpVector, GetComponents, Lerp),
   Color3 (new/fromRGB/fromHSV/fromHex/Lerp/ToHSV), UDim/UDim2
   (new/fromScale/fromOffset, +/-, Lerp), BrickColor(number),
   NumberRange, Rect, TweenInfo. Rotasi row-major sama dengan
   bundle/GetComponents; kolom = sumbu lokal.
   `CFrame.lookAt` posisi sama = identitas rotasi; look vertikal
   (up sejajar) memilih sumbu bantu deterministik — tidak pernah
   NaN. Lerp rotasi CFrame = nlerp matriks + ortonormalisasi
   Gram-Schmidt (aproksimasi runner, bukan slerp kuaternion persis
   Roblox). Member di luar subset = Tier 3 telemetry.
2. **Enum subset tervalidasi**: akses `Enum.<nama>.<item>` di luar
   daftar subset (Material, PartType, KeyCode, EasingStyle/
   Direction, PlaybackState, NormalId, HumanoidRigType, CameraType,
   Font, alignment, dll) = Tier 3. Item membawa Name/Value/EnumType
   dan identitas stabil. Nilai Enum hasil decode bundle tetap lolos
   apa adanya (exporter sumber kebenaran) walau di luar subset.
3. **Position <-> CFrame sinkron** untuk class berskema keduanya:
   bundle yang hanya membawa salah satu menurunkan yang lain;
   menulis Position mempertahankan rotasi, menulis CFrame
   memperbarui Position; keduanya memicu Changed.
4. **Player/Character/Humanoid single-player per konteks**: satu
   Player (`player:local`, UserId 1) di Players, Character Model
   di Workspace (Humanoid + HumanoidRootPart + Head, PrimaryPart
   HRP). `Players.LocalPlayer` hanya client (server nil, semantik
   Roblox), GetPlayers/GetPlayerFromCharacter, PlayerAdded +
   CharacterAdded di-defer sesudah create supaya script bundle
   sempat Connect. Humanoid Health/MaxHealth/WalkSpeed/JumpHeight,
   TakeDamage, Died tepat sekali per kematian. MoveTo tetap T10.
5. **Remote loopback hanya lewat serialisasi**: payload di-encode
   Luau jadi JSON bertag (deep-clone struktural — mutasi sesudah
   kirim tidak terlihat penerima, sub-tabel bersama terduplikasi),
   Instance -> instanceId (resolve ke proxy konteks penerima;
   tidak ada/destroyed = nil + warn), datatype -> komponen.
   Function/thread/userdata, tabel siklik, kunci non-string/number,
   NaN/inf ditolak error jelas sebelum kirim. Host TS hanya
   mengantre + mengantar (`PlaytestContexts.deliverRemote` di
   sela step server/client); tidak ada referensi tabel yang
   menyeberang konteks.
   - RemoteEvent: FireServer (client), FireClient(player, ...)
     + FireAllClients (server, player divalidasi LocalPlayer),
     OnServerEvent menerima (player, ...), OnClientEvent payload
     saja. Panggilan konteks salah = error.
   - RemoteFunction: InvokeServer/InvokeClient yield pemanggil di
     scheduler; handler (OnServerInvoke/OnClientInvoke) jalan di
     thread sendiri dan boleh task.wait tanpa deadlock; handler
     belum di-set / melempar / hasil tidak bisa dikirim = error di
     pemanggil Invoke, bukan hang.
6. **TweenService di scheduler**: Create(instance, TweenInfo,
   goals) memvalidasi property + tipe goal (number/Vector3/
   Vector2/CFrame/Color3/UDim/UDim2). Update sebagai raw event
   fase pertama step (`__tweenStep`), jadi hasil tween masuk dirty
   queue frame yang sama. Easing subset penuh (Linear..Elastic,
   In/Out/InOut), RepeatCount/Reverses/DelayTime. Play saat jalan
   = no-op; Play sesudah Completed/Cancelled mulai segar dari
   nilai sekarang; Pause membekukan; Cancel/konflik/Destroy
   instance -> Completed(PlaybackState.Cancelled) tepat sekali,
   tanpa error. Konflik property sama: Play terbaru menang,
   tween lama di-Cancel deterministik.
7. **Dirty queue + WorldBridge**: mutasi Luau CFrame/Position/
   Size/Color/Transparency/CanCollide/CanTouch (BasePart) dan
   WalkSpeed/JumpHeight/Health (Humanoid) ter-coalesce per
   instance; host drain sekali per frame (`flushDirty`) ->
   Three proxy (position/quaternion/scale relatif baseSize/
   material color+opacity, Destroy menghapus, part runtime baru
   jadi box proxy) + AABB collider (worldAabb dari CFrame/Size
   terbaru). Server otoritas world (Three + AABB); dirty client
   diterapkan visual saja sesudah server. Origin flag
   (`suppressDirty`): tulis avatar dari controller host tidak
   masuk antrean — tidak ada echo flush. Teleport HRP dari Luau
   diterapkan ke controller tepat sekali per flush, dan hanya
   bila marker eksplisit `positionChanged` pada entry
   ter-coalesce menandakan Position/CFrame benar-benar ditulis
   Luau frame itu (fix Dot loop 1: mutasi visual HRP saja —
   Transparency/Color — bukan teleport, velocity lompat tidak
   dikosongkan). Entry juga membawa `inWorkspace` dari ancestry
   saat drain: collider AABB hanya untuk descendant Workspace,
   dicabut saat part/ancestor pindah keluar (reparent menandai
   part keturunan dirty); part unparented/ReplicatedStorage
   bukan dinding tak terlihat. Filter yang sama berlaku sejak
   load awal (fix Dot loop 2): `collidersFromBundle` menelusuri
   ancestry `parentId` ke Workspace sebelum spawn/bounds/killY
   diturunkan, jadi part/Model lama di ReplicatedStorage tidak
   jadi collider, tidak menggeser bounds, dan tidak memblokir
   avatar sebelum mutasi pertama; `syncInitial` menerapkan dirty
   awal server ke collider terfilter `inWorkspace`, bukan
   membuang antrean tanpa filter.
   Urutan frame bridge: contexts.step -> flushDirty ->
   controller.advance -> respawn sync -> setAvatarState ->
   forward Touched/TouchEnded ke server. Respawn controller
   membuat Character baru di kedua konteks (CharacterRemoving/
   Added), event Touched dari respawn itu sendiri dibuang.
8. **Sinyal interaksi host-fired**: BasePart.Touched/TouchEnded
   dan ProximityPrompt.Triggered hidup sebagai sinyal Luau yang
   di-fire bridge (Touched dari controller AABB, Triggered dari
   host). Jarak/tombol E/hold prompt = T10; T08 membuktikan alur
   prompt/sentuh -> server -> Remote -> client.

## Konsekuensi / risiko tercatat

- `typeof(datatype)` dan `typeof(instance)` tetap `"table"`
  (keterbatasan luau-web, ADR-0007).
- Character hanya HRP+Head+Humanoid (tanpa limb R6/R15, cut list);
  avatar visual tetap mesh prosedural T05. HRP CanCollide=false;
  fisik avatar = AABB controller.
- Dirty client yang mengubah part yang sama dengan server akan
  tertimpa flush server berikutnya (server otoritas) — dicatat,
  bukan replikasi.
- Part runtime baru dari Luau dirender box proxy apa adanya
  (shape/material Neon dsb tidak di-resolve ulang); part bundle
  mempertahankan shape/material awal, Size jadi scale.
- Warna dirty diterapkan langsung sRGB tanpa tint multiplier
  material proxy (aproksimasi visual).
- InvokeFunction tanpa handler yang tidak pernah membalas karena
  handler yield selamanya akan menggantung pemanggil (semantik
  Roblox sama); tidak ada timeout runner.
- Bukti: 121/121 tes (19 tes T08: datatype/lookAt degenerat,
  Position<->CFrame, Player/Humanoid, Remote deep-clone/siklik/
  function/thread, Invoke yield/missing/throwing, tween konflik/
  destroy, dirty coalesce Three+AABB, teleport origin flag,
  marker positionChanged (Transparency airborne bukan teleport,
  Position+Color tepat sekali), collider hanya descendant
  Workspace (nil->ReplicatedStorage->Workspace->nil = 0,0,1,0
  termasuk pindah ancestor Model; Part + Model lama di
  ReplicatedStorage saat load awal = collider 0, spawn/bounds/
  killY tak bergeser, lalu pindah ke Workspace = collider 1),
  flush sesudah setAvatarState
  frame sama tanpa echo, respawn tanpa Touched basi, E2E
  SpikeGame prompt->skor 10->
  label client + pad tween naik), build sukses, screenshot
  Chromium demo (label "Skor: 10", pad naik/hijau, flush
  tercatat; FPS SwiftShader bukan klaim GPU asli).
