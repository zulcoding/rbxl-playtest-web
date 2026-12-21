# API Contract — shim Luau rbxl-playtest-web

Kontrak permukaan API Roblox yang didukung player ini. Ini batas
anti-emulator kita: yang tidak ada di Tier 1 tidak dijanjikan.

- **Tier 1 — target didukung + dites.** Tabel Tier 1 di bawah adalah
  **TARGET**, bukan janji yang sudah terbukti: tiap baris berstatus
  TARGET sampai tes semantik task-nya benar-benar lolos, baru statusnya
  berubah jadi TERBUKTI di PR task tersebut. Perilaku dijamin untuk
  pola quest/NPC/UI game kita hanya setelah status itu berubah.
- **Tier 2 — stub/mock + log.** Dipanggil tidak error, mengembalikan
  nilai netral, dan **selalu tercatat di log/telemetry** supaya tidak
  memberi false confidence.
- **Tier 3 — fail-loud.** Akses memicu Missing API Telemetry (nama API
  + konteks pemanggil) dan error yang jelas di Output. Tidak pernah
  diam-diam mengembalikan nilai palsu yang terlihat berhasil.

**Tier 1 final hasil audit T11** (18 script Desa gate26 +
telemetry E2E, ADR-0012, gap di `docs/t11-gap-fidelity.md`).
Menaikkan API ke Tier 1 butuh tes; menurunkannya butuh catatan
alasan.

## Tier 1 — target didukung + dites (TARGET sampai tes lolos)

| Area | Permukaan | Task | Status |
|---|---|---|---|
| Scheduler | `task.wait/spawn/defer/delay`, coroutine yield/resume | T02 | TERBUKTI (tes gate a–e + stress 100 coroutine/1800 step, ADR-0003) — dengan aproksimasi runner: `task.defer` resume di fase defer step berikutnya, bukan akhir resumption cycle persis Roblox; `task.wait(0)` resume step berikutnya. Jangan bergantung pada perbedaan defer-vs-wait(0) sub-frame |
| Signal | `Connect`, `Once`, `Fire`, `Wait`, `Disconnect` | T02 | TERBUKTI (pola `WaitForChild` kini di Instance asli T07; FakeInstance dihapus) |
| Instance | `Name`, `ClassName`, `Parent`, `FindFirstChild`, `WaitForChild`, `GetChildren`, `GetDescendants`, `IsA`, `Clone`, `Destroy`, `Changed`, `GetPropertyChangedSignal`, property generik berskema, `Instance.new` class creatable | T07 | TERBUKTI (tes E2E Luau T07, ADR-0007; `typeof(instance)` = `"table"` keterbatasan luau-web) |
| Attributes/Tags | `GetAttribute`, `SetAttribute`, `GetAttributes`, `GetAttributeChangedSignal`, `AttributeChanged`, `HasTag`, `AddTag`, `RemoveTag`, `GetTags`, CollectionService `GetTagged`/`GetInstanceAddedSignal`/`GetInstanceRemovedSignal` | T07 | TERBUKTI (tes propagasi T07) |
| Module | `require(ModuleScript)` + cache per konteks (circular/error/konkuren aman, server-only tak terlihat client) | T07 | TERBUKTI (tes require T07) |
| Datatype | `Vector3`/`Vector2`, `CFrame` (new/lookAt/Angles/multiply/Inverse/Lerp, `+/- Vector3`), `Color3` (+ equality), `UDim2`, `UDim`, `Enum` (subset tervalidasi incl. Font.FredokaOne, CoreGuiType, UserInputType, RaycastFilterType), `BrickColor(number)`, `NumberRange`, `Rect`, `TweenInfo`, `ColorSequence`/`NumberSequence` + keypoint, `RaycastParams`, `Font` (new/fromEnum/fromName/fromId, Family/Weight/Style/Bold; slice44) | T08, T11 | TERBUKTI (tes datatype + lookAt degenerat T08, ADR-0008; Lerp rotasi CFrame aproksimasi nlerp) |
| Services | `game:GetService` untuk Workspace, Players, ReplicatedStorage, ServerScriptService, ServerStorage, StarterGui, StarterPlayer, StarterPack, Lighting, CollectionService, TweenService, RunService (`IsServer`/`IsClient`, Heartbeat/RenderStepped/Stepped, BindToRenderStep), SoundService, HttpService (JSON nyata), UserInputService (InputBegan/Ended/Changed + Touch/Gamepad/Window/TextBox/JumpRequest host, IsKeyDown/IsMouseButtonPressed/GetMouseLocation/GetMouseDelta/GetKeysPressed/GetMouseButtonsPressed/GetLastInputType/GetConnectedGamepads/GetGamepadState/IsGamepadButtonDown/GetFocusedTextBox, MouseBehavior capture/cursor, ModalEnabled terderive slice66), ContextActionService (BindAction/AtPriority/Unbind/UnbindAll/info/title/description/image/position/button, Sink/Pass priority deterministik), PathfindingService (CreatePath agent params + ComputeAsync nav grid lokal, ADR-0058) | T07–T08, T11, slice21 | TERBUKTI (T07 service + CollectionService/RunService; T08 TweenService:Create + Players.LocalPlayer/GetPlayers; T11 RunService frame signal, HttpService JSON, UserInputService keyboard/pointer; slice21/ADR-0058 PathfindingService nav grid lokal (27 tes pathfinding + exporter kasus O + proof marker rute); slice18/ADR-0055 ContextAction+UserInput keyboard/mouse/touch/gamepad/binding/capture/dirty lokal (InputObject plain table, TouchTapInWorld tanpa raycast, sensor/VR tidak nyata, paritas Studio PC belum diverifikasi), `workspace:GetServerTimeNow`, `game:BindToClose` tier2) |
| Player/karakter | `Players.LocalPlayer` (client), `Character`, `Humanoid` (Health, WalkSpeed, JumpHeight, TakeDamage, Died, `MoveTo`/`MoveToFinished`), `HumanoidRootPart`, CharacterAdded/Removing, PlayerAdded | T08, T10, slice11 | TERBUKTI (T08 Player/Humanoid/respawn; T10 MoveTo NPC+player garis lurus datar, timeout 8 detik, ADR-0010; slice11: NPC runtime dengan set anggota R6/R15 lengkap mendapat rig prosedural jalan/idle, terbukti lewat tiga waypoint per NPC; bukan `Animator`, Accessory baru belum menempel, ADR-0048) |
| Remote | `RemoteEvent:FireServer/FireClient/FireAllClients/OnServerEvent/OnClientEvent`, `RemoteFunction:InvokeServer/InvokeClient` + OnServerInvoke/OnClientInvoke | T08 | TERBUKTI (deep-clone payload, Instance via id, siklik/function/thread ditolak, handler yield/missing/throwing; ADR-0008) |
| Tween | `TweenService:Create`/`GetValue` + Tween `Play`/`Pause`/`Cancel`/`Destroy`/`Completed`/`PlaybackState` (termasuk Delayed)/`ClassName`/`IsA`, goal number/Vector3/Vector2/CFrame/Color3/UDim/UDim2/Rect/NumberRange, easing subset, validasi TweenInfo fail-loud | T08, slice22 | TERBUKTI (tes tween konflik/destroy/restart T08; slice22/ADR-0059: 8 tes GetValue/Delayed/validasi/identitas/Rect-NumberRange + proof:tween; kurva easing aproksimasi, paritas Studio PC belum diverifikasi) |
| Interaksi | `ProximityPrompt` (Enabled, ActionText/ObjectText, HoldDuration, MaxActivationDistance, RequiresLineOfSight, KeyboardKeyCode, ClickablePrompt, Exclusivity, `Triggered`/`TriggerEnded`/`PromptButtonHoldBegan`/`Ended`), `BasePart.Touched`/`TouchEnded` | T08, T10 | TERBUKTI (T10 overlay HTML jarak/LOS/E/klik/hold/reset/repeat, Touched hysteresis tepi + CanCollide=false; ADR-0010) |
| GUI | ScreenGui: Frame, TextLabel, TextButton, TextBox editable (input/textarea, Focused/FocusLost/CaptureFocus/ReleaseFocus/IsFocused), ImageLabel/ImageButton (lokal/placeholder, Hover/Pressed/AutoButtonColor/ImageRect/SliceCenter/ResampleMode), UICorner, UIStroke (Enabled/ApplyStrokeMode/LineJoinMode/ZIndex), UIPadding, UIListLayout (Wraps/ItemLineAlignment)/UIGridLayout (StartCorner/fit), AutomaticSize, UIAspectRatioConstraint/UISizeConstraint/UITextSizeConstraint, `Visible`, `Text`, RichText subset, pointer MouseEnter/Leave/Moved/Down/Up + klik tanpa dobel, GuiObject InputBegan/Changed/Ended gate Active slice56, MouseButton2Down/Up/Click + MouseWheelForward/Backward host slice57 (wheel GUI processed, bukan zoom kamera), TouchTap GuiObject host slice58 (gate Active saat down, jarak gesture <=10px + durasi <=0,5 dtk timeStamp, posisi {Vector2} up, urutan lokal sesudah InputEnded+Activated; UIS TouchTap 12px tidak diubah; up non-tap tapEnd terminal slice59), TouchLongPress UIS slice59 + GuiObject slice63 (tahan >=0,5 dtk virtual tanpa gerak >12px: Begin tepat sekali, End/Cancel terminal; GuiObject gate Active saat down, argumen ({Vector2},state) tanpa processed, seret GUI membatalkan, tombol CAS berpasangan), TouchSwipe UIS+GuiObject slice60 (perpindahan akhir >=48px <=0,5 dtk, SwipeDirection sumbu dominan, numberOfTouches UIS=1 partisipan per-pointer, swipe multi-jari belum didukung, gate Active GuiObject; Destroy mem-purge ownership TouchTap/InputBegan), TouchPinch UIS slice61 + GuiObject slice64 (dua jari sama-sama bergerak >12px + jarak berubah >12px: Begin/Change/End/Cancel, scale jarak/jarak-awal, velocity per detik virtual; GuiObject hanya kedua peserta ownership gate Active saat down elemen sama, argumen ({Vector2,Vector2},scale,velocity,state) tanpa processed, urutan UIS lalu GuiObject, flag emitted terminal, Destroy purge fase GuiObject, tombol CAS berpasangan; jari diam+swipe tetap TouchSwipe, peserta LongPress Begin memblokir, pinch jangkar/>2 jari belum), GuiButton.Modal Text+Image + UIS.ModalEnabled terderive + host pointer-lock gate slice66 (state RMB konsisten request+rekonsiliasi snapshot berubah, lepas/blur unlock, grant async terlambat dinilai ulang pointerlockchange snapshot+tracker terkini hanya lock milik view Dot PR139 R2; Billboard/Surface modal belum), TouchRotate UIS slice62 + GuiObject slice65 (dua jari bergerak >12px + sudut berubah >0,1 rad: Begin/Change/End/Cancel, rotation delta ternormalisasi radian + velocity virtual; pinch+rotate ortogonal pasangan sama, peserta rotate tidak TouchSwipe/TouchTap GuiObject (marker owner, Dot PR137 P2), jangkar/>2 jari belum; GuiObject hanya kedua peserta ownership gate Active elemen sama, argumen tanpa processed, flag emitted terminal, Destroy purge fase GuiObject), wiring pointer aplikasi bersama main/proof terminal host-vs-GUI tepat sekali (proof:gui-terminal Chromium), UIGradient (+Offset), UIScale (poros AnchorPoint, visual), CanvasGroup (opacity + GroupColor3 tint multiply slice25), ImageColor3 tint multiply slice26 (fixture assetUrl lokal ter-resolve P3 PR93), MaxVisibleGraphemes typewriter grapheme-utuh plain+RichText slice27, ScrollingFrame (CanvasSize/AutomaticCanvasSize/arah/elastic/scrollbar + scroll pengguna ke CanvasPosition), ViewportFrame+WorldModel+Camera (canvas 2D deterministik cap 256 part, CurrentCamera fallback Camera descendant), TextStroke outline, Font legacy + FontFace modern (family/bobot/italic, sync atomik, slice44), `AbsoluteSize/AbsolutePosition/AbsoluteContentSize/AbsoluteCanvasSize/AbsoluteWindowSize/TextBounds/TextFits` + `Camera.ViewportSize` | T09, T11, V9, slice17 | TERBUKTI (T09 PlayerGui clone/snapshot+dirty/klik/tween/XSS; T11 gradient/group/scale/stroke; V9 viewport host/RichText/hud-parity; slice17 ADR-0054: 21 tes gui-advanced + exporter kasus L + proof 10/10; batasan ImageRect aproksimasi; nine-slice ScaleType=Slice+SliceCenter+SliceScale border-image overlay slice50 (ukuran natural async ter-cache, pending-size fallback stretch, slice-di-dalam-ImageRect belum), Frame.Style preset padding Chat 15/Roblox 5/DropShadow 8 + penampilan aproksimasi slice52 (tekstur legacy tidak direproduksi), GroupColor3/ImageColor3 tint feColorMatrix sRGB region 300% (filter elemen ikut latar/anak DOM), viewport kotak, TextBounds estimasi, CurrentCamera Lune warning) |
| GUI label | BillboardGui/SurfaceGui sebagai proyeksi label HTML sederhana (teks terbaca, bukan paritas piksel) | T09, T11 | TERBUKTI (T09 proyeksi kamera, belakang/MaxDistance sembunyi; T11 Desa 55 label warung/quest terbaca) |
| World | SpawnLocation spawn/respawn, `CanCollide` AABB, Transparency/Color/Material proxy, dirty Luau -> Three+AABB sekali/frame, Model/BasePart `PivotTo`/`GetPivot`/`WorldPivot`/`MoveTo`/`GetBoundingBox`, `LocalTransparencyModifier`, DescendantAdded/Removing subtree | T04–T08, T11 | TERBUKTI (T04–T06 renderer/controller, T08 dirty flush + teleport/WalkSpeed bridge; T11 pivot/bounding/LTM, instancing 8871 part) |
| Efek visual | `ParticleEmitter` (Rate/Lifetime/Speed/SpreadAngle/Acceleration/Drag/Shape/Style/InOut/Partial/EmissionDirection/LockedToPart/VelocityInheritance/Rotation/RotSpeed/Size/Squash/Color/Transparency sequence/TimeScale/ZOffset/LightEmission/LightInfluence + `Emit`), `Beam` (Attachment0/1, Width/CurveSize/Segments/FaceCamera/TextureMode/Length/Speed/Brightness/ZOffset + sequence), `Trail` (Attachment0/1, Lifetime/MinLength/MaxLength/WidthScale/FaceCamera/Brightness + sequence), `Fire` (Color/SecondaryColor/Heat/Size/Enabled/TimeScale), `Smoke` (Color/Opacity/RiseVelocity/Size/Enabled/TimeScale), `Sparkles` (SparkleColor + alias Color/Enabled/TimeScale) | slice12, slice19 | TERBUKTI subset (tes renderer/dirty/end-to-end Luau + exporter Lune + proof piksel; cap per tier, capture deterministik 1,5 dtk; LightEmission/LightInfluence/kurva Beam aproksimasi, flipbook satu frame fallback, texture cloud tidak di-fetch, ADR-0049; preset Fire/Smoke/Sparkles prosedural lokal dua-lapis/opacity/kelip, cap tier hanya jumlah, ADR-0056) |
| Lampu lokal | `SpotLight`/`SurfaceLight` (`Enabled`, `Brightness`, `Range`, `Color`, `Shadows`, `Angle`, `Face`), `PointLight.Shadows`, `Lighting.GlobalShadows` untuk bayangan lokal | slice11 | TERBUKTI subset (tes Luau/dirty dan scene: lifecycle, arah, cap 12 lintas jenis, shadow tier 0/2/4; SurfaceLight aproksimasi kerucut, bukan emitor area, ADR-0048) |
| Audio | `Sound` (`SoundId` lokal manifest, `Volume`, `PlaybackSpeed`, `Looped`, `Playing`, `TimePosition`, `RollOffMode`/`RollOffMinDistance`/`RollOffMaxDistance`, `SoundGroup`, `IsLoaded`/`TimeLength`/`IsPaused`, `Play`/`Stop`/`Pause`/`Resume`, event `Played`/`Paused`/`Resumed`/`Stopped`/`Loaded`/`Ended`/`DidLoop`), `SoundGroup.Volume`, `SoundService.RolloffScale` | slice14 | TERBUKTI subset (tes renderer/dirty/end-to-end Luau + exporter Lune + proof capture mute; aset cloud tidak di-fetch, pan stereo+rolloff deterministik bukan HRTF, reverb/doppler/occlusion tidak diterapkan, ADR-0051) |
| Animasi | `Animation` (`AnimationId` klip JSON lokal manifest), `Animator`/`AnimationController`/`Humanoid:LoadAnimation` (+ KeyframeSequence lokal), `AnimationTrack` (`Play`/`Stop`/`AdjustSpeed`/`AdjustWeight`, `Length`/`IsPlaying`/`Looped`/`Priority`/`Speed`/`TimePosition`/`WeightCurrent`/`WeightTarget`, event `Played`/`Stopped`/`Ended`/`DidLoop`/`KeyframeReached`, `GetMarkerReachedSignal`, `GetTimeOfKeyframe` KS lokal), `KeyframeSequence`/`Keyframe`/`Pose`/`KeyframeMarker` + enum `AnimationPriority`/`PoseEasingStyle`/`PoseEasingDirection` | slice15 | TERBUKTI subset (tes renderer/dirty/end-to-end Luau + exporter Lune + proof capture advance 0,5 dtk; aset cloud tidak di-fetch, pose rig prosedural R6/R15 saja, HumanoidRootPart diabaikan, tanpa IK/facial, ADR-0052) |
| Fisika constraint | `WeldConstraint`, `HingeConstraint`, `SpringConstraint`, `RopeConstraint`, `RodConstraint`, `BallSocketConstraint`, `PrismaticConstraint`, `CylindricalConstraint`, `Torque` (Enabled/refs/actuator/limit/motor/servo/restitusi/winch/twist/RelativeTo subset authored), `BasePart.AssemblyLinearVelocity`/`AssemblyAngularVelocity` (+ alias `Velocity`/`RotVelocity`), `Mass`/`AssemblyMass`/`AssemblyRootPart` read-only, `CurrentAngle`/`CurrentPosition`/`CurrentLength` read-only, `Workspace.Gravity`/`FallenPartsDestroyHeight`, `Attachment.Axis`/`SecondaryAxis` | slice16 | TERBUKTI subset (tes solver/dirty/end-to-end Luau + exporter Lune + proof capture advance 1 dtk; solver XPBD AABB aproksimasi, karakter dikecualikan, ADR-0053) |
| Fisika mover | `BodyVelocity`/`BodyForce`/`BodyGyro`/`BodyPosition` (legacy BodyMover: parent BasePart, frame dunia, tanpa Enabled, P/D + MaxForce/MaxTorque per sumbu), `AlignPosition`/`AlignOrientation` (Mode One/TwoAttachment, Responsiveness, MaxForce/MaxTorque, MaxVelocity/MaxAngularVelocity, Rigidity/Reaction/ApplyAtCenterOfMass/PrimaryAxisOnly/AlignType subset incl. setengah putaran persis deterministik), `LinearVelocity` (Vector/Plane/Line, ForceLimits/ForceLimitMode + MaxAxesForce basis RelativeTo/MaxPlanarAxesForce basis tangen tanpa komponen normal, RelativeTo, tangent/line axis, reaction), `AngularVelocity` (MaxTorque, RelativeTo, reaction) | slice20 | TERBUKTI subset (tes solver/dirty/end-to-end Luau + exporter Lune kasus N + proof capture advance 1 dtk; servo impuls aproksimasi, Rigidity/AlignType aproksimasi, karakter dikecualikan, VectorForce/BodyAngularVelocity Tier 3, ADR-0057) |
| Pathfinding | `PathfindingService:CreatePath` (AgentRadius/AgentHeight/AgentCanJump/AgentCanClimb/WaypointSpacing/Costs), `Path:ComputeAsync`/`GetWaypoints`/`Status`/`Blocked`/`Destroy`, `PathWaypoint` Position/Action/Label, `PathfindingLink` (Attachment0/1/Label/IsBidirectional), `PathfindingModifier` (Label/PassThrough), enum `PathStatus`/`PathWaypointAction` | slice21 | TERBUKTI subset (tes obstacle/jump/blocked-unreachable/cost modifier/link/terrain/lifecycle + exporter Lune kasus O + proof screenshot marker rute; nav grid AABB 2,5D satu lapisan deterministik dari collision box + terrain heightfield, bukan navmesh Roblox, ComputeAsync sinkron, forbidden PassThrough center-footprint XZ mentah (non-cross dalam radius boleh, radius hanya obstacle fisik), watcher Blocked geometri relevan bertahap >30000 descendant degraded-warn, EmptyCutoff disimpan tidak dipakai, ADR-0058) |
| Bindable | `BindableEvent:Fire`/`Event`, `BindableFunction:Invoke`/`OnInvoke` | T11 | TERBUKTI (tes T11) |
| Raycast | `Workspace:Raycast` subset AABB (CanQuery, RespectCanCollide, Filter Exclude/Include, Terrain dikecualikan) | T11, slice24 | TERBUKTI subset (tes T11 + slice24 RespectCanCollide on/off; part rotasi = AABB pembungkus) |
| Output | `print`/`warn` ke panel Output + log agent | T01 | TARGET |

## Tier 2 — stub/mock + log

Stub Tier 2 terimplementasi T11: log telemetry tier2 sekali per
area, nilai netral, tidak error. Yang belum ada stub-nya tetap
fail-loud Tier 3 berlabel.

| Area | Perilaku stub |
|---|---|
| `SoundService` lanjutan | `AmbientReverb`/`DistanceFactor`/`DopplerScale` tersimpan; reverb/doppler tidak diterapkan (audio lokal ADR-0051) |
| `Lighting` lanjutan | Sky/Atmosphere aproksimasi (ADR-0043); PostEffect ColorCorrection/Bloom/Blur/DepthOfField/SunRays + ExposureCompensation bertier low off/standard color+FXAA/desktop bloom+DOF+SunRays (ADR-0044); efek di luar Lighting/duplikat = warning report |
| `DataStoreService` | In-memory per sesi playtest, hilang saat reset; tercatat log keras (bukan persistence) |
| `ContentProvider` | `PreloadAsync` callback Success + log tier2; aset cloud tidak di-fetch |
| `StarterGui` core | `SetCoreGuiEnabled`/`SetCore`/`GetCore` netral + log tier2 |
| `MarketplaceService`, `BadgeService`, `TeleportService` | Nilai netral + log; tidak ada transaksi/teleport nyata |
| `HttpService` request | `GetAsync`/`PostAsync` Tier 3; JSON Tier 1 (di atas) |

## Tier 3 — fail-loud (Missing API Telemetry)

Semua yang tidak tercantum di Tier 1/2, termasuk secara eksplisit:

- Multiplayer (`Players.PlayerAdded` untuk pemain lain, networking
  antar pemain). Replikasi single-player server->client subset
  (Workspace/ReplicatedStorage/ReplicatedFirst/Lighting/PlayerGui,
  V9 ADR-0028) adalah Tier 1; di luar subset itu fail-loud.
- Smooth Terrain voxel API (`Terrain:ReadVoxels/WriteVoxels/FillBlock`
  dan kawan-kawan) — terrain hanya proxy render.
- Fisika assembly penuh (`VectorForce`, `BodyAngularVelocity`,
  `Weld`/`Motor6D`, CustomPhysicalProperties,
  network ownership, dsb.); subset constraint slice16 +
  mover slice20 Tier 1 di atas adalah fisika rigidbody
  yang didukung.
- CSG/Union runtime, `EditableMesh`/`EditableImage`.
- Aset cloud runtime, `InsertService:LoadAsset`, publish/cookie apa pun.
- `plugin`/Studio API, `CoreGui`, `RobloxGui`.
- Service/API baru Roblox yang belum diaudit.

## Aturan perubahan kontrak

1. API naik ke Tier 1 hanya dengan tes semantik di PR yang sama.
2. API yang disentuh script game tapi belum ada tier-nya otomatis
   Tier 3 sampai diaudit — telemetry adalah daftar pekerjaan, bukan
   kegagalan diam-diam.
3. Dilarang menambah hack web-only di Luau game untuk mengakali tier;
   perbaiki shim atau catat gap-nya. Script yang sama harus lolos
   Studio PC.
4. Perubahan tier dicatat di CHANGELOG; perubahan besar (area baru)
   butuh ADR.
