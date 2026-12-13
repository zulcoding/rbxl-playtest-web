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

**Daftar ini belum final.** Audit sumber patch Desa Hijau/GreenVillage
menunjukkan pemakaian Terrain, SurfaceGui, BillboardGui,
ProximityPrompt, RemoteEvent, dan sebagian Raycast/Pathfinding/
DataStore. Sebelum T11 wajib audit API script GreenVillage yang
sebenarnya dan sesuaikan tier lewat PR docs. Menaikkan API ke Tier 1
butuh tes; menurunkannya butuh catatan alasan.

## Tier 1 — target didukung + dites (TARGET sampai tes lolos)

| Area | Permukaan | Task | Status |
|---|---|---|---|
| Scheduler | `task.wait/spawn/defer/delay`, coroutine yield/resume | T02 | TERBUKTI (tes gate a–e + stress 100 coroutine/1800 step, ADR-0003) — dengan aproksimasi runner: `task.defer` resume di fase defer step berikutnya, bukan akhir resumption cycle persis Roblox; `task.wait(0)` resume step berikutnya. Jangan bergantung pada perbedaan defer-vs-wait(0) sub-frame |
| Signal | `Connect`, `Once`, `Fire`, `Wait`, `Disconnect` | T02 | TERBUKTI (pola `WaitForChild` kini di Instance asli T07; FakeInstance dihapus) |
| Instance | `Name`, `ClassName`, `Parent`, `FindFirstChild`, `WaitForChild`, `GetChildren`, `GetDescendants`, `IsA`, `Clone`, `Destroy`, `Changed`, `GetPropertyChangedSignal`, property generik berskema, `Instance.new` class creatable | T07 | TERBUKTI (tes E2E Luau T07, ADR-0007; `typeof(instance)` = `"table"` keterbatasan luau-web) |
| Attributes/Tags | `GetAttribute`, `SetAttribute`, `GetAttributes`, `GetAttributeChangedSignal`, `AttributeChanged`, `HasTag`, `AddTag`, `RemoveTag`, `GetTags`, CollectionService `GetTagged`/`GetInstanceAddedSignal`/`GetInstanceRemovedSignal` | T07 | TERBUKTI (tes propagasi T07) |
| Module | `require(ModuleScript)` + cache per konteks (circular/error/konkuren aman, server-only tak terlihat client) | T07 | TERBUKTI (tes require T07) |
| Datatype | `Vector3`/`Vector2`, `CFrame` (new/lookAt/Angles/multiply/Inverse/Lerp), `Color3`, `UDim2`, `UDim`, `Enum` (subset tervalidasi), `BrickColor(number)`, `NumberRange`, `Rect`, `TweenInfo` | T08 | TERBUKTI (tes datatype + lookAt degenerat T08, ADR-0008; Lerp rotasi CFrame aproksimasi nlerp) |
| Services | `game:GetService` untuk Workspace, Players, ReplicatedStorage, ServerScriptService, ServerStorage, StarterGui, StarterPlayer, StarterPack, Lighting, CollectionService, TweenService, RunService (`IsServer`/`IsClient`), SoundService | T07–T08 | TERBUKTI (T07 service + CollectionService/RunService; T08 TweenService:Create + Players.LocalPlayer/GetPlayers) |
| Player/karakter | `Players.LocalPlayer` (client), `Character`, `Humanoid` (Health, WalkSpeed, JumpHeight, TakeDamage, Died, `MoveTo`/`MoveToFinished`), `HumanoidRootPart`, CharacterAdded/Removing, PlayerAdded | T08, T10 | TERBUKTI (T08 Player/Humanoid/respawn; T10 MoveTo NPC+player garis lurus datar, timeout 8 detik, ADR-0010) |
| Remote | `RemoteEvent:FireServer/FireClient/FireAllClients/OnServerEvent/OnClientEvent`, `RemoteFunction:InvokeServer/InvokeClient` + OnServerInvoke/OnClientInvoke | T08 | TERBUKTI (deep-clone payload, Instance via id, siklik/function/thread ditolak, handler yield/missing/throwing; ADR-0008) |
| Tween | `TweenService:Create` + Tween `Play`/`Pause`/`Cancel`/`Completed`/`PlaybackState`, goal number/Vector3/Vector2/CFrame/Color3/UDim/UDim2, easing subset | T08 | TERBUKTI (tes tween konflik/destroy/restart T08) |
| Interaksi | `ProximityPrompt` (Enabled, ActionText/ObjectText, HoldDuration, MaxActivationDistance, RequiresLineOfSight, KeyboardKeyCode, ClickablePrompt, Exclusivity, `Triggered`/`TriggerEnded`/`PromptButtonHoldBegan`/`Ended`), `BasePart.Touched`/`TouchEnded` | T08, T10 | TERBUKTI (T10 overlay HTML jarak/LOS/E/klik/hold/reset/repeat, Touched hysteresis tepi + CanCollide=false; ADR-0010) |
| GUI | ScreenGui: Frame, TextLabel, TextButton, ImageLabel (lokal/placeholder), UICorner, UIStroke, UIPadding, UIListLayout/UIGridLayout dasar, `Visible`, `Text`, klik | T09 | TERBUKTI (T09: PlayerGui clone StarterGui, snapshot+dirty reaktif, klik Down/Up/Click/Activated, tween, XSS textContent) |
| GUI label | BillboardGui/SurfaceGui sebagai proyeksi label HTML sederhana (teks terbaca, bukan paritas piksel) | T09, T11 | TERBUKTI dasar T09 (proyeksi kamera, belakang/MaxDistance sembunyi); paritas GreenVillage T11 |
| World | SpawnLocation spawn/respawn, `CanCollide` AABB, Transparency/Color/Material proxy, dirty Luau -> Three+AABB sekali/frame | T04–T08 | TERBUKTI (T04–T06 renderer/controller, T08 dirty flush + teleport/WalkSpeed bridge) |
| Output | `print`/`warn` ke panel Output + log agent | T01 | TARGET |

## Tier 2 — stub/mock + log

Catatan T07: stub Tier 2 di bawah **belum diimplementasi**; aksesnya
saat ini fail-loud Tier 3 berlabel (telemetry + error), bukan stub
diam. Status Tier 2 berlaku sesudah task stub-nya tiba.

| Area | Perilaku stub |
|---|---|
| `Sound`/`SoundService` | Tidak bunyi; `Play` tercatat log |
| `Lighting` lanjutan (Atmosphere, Bloom, ColorCorrection, dll) | Diabaikan proxy; tercatat log |
| `ParticleEmitter`, `Beam`, `Trail`, `Fire`, `Smoke` | Tidak dirender; tercatat log |
| `Animation`/`Animator` | Tidak menganimasi; `Play` tercatat log |
| `DataStoreService` | In-memory per sesi playtest, hilang saat reset; tercatat log keras (bukan persistence) |
| `PathfindingService` | `CreatePath`/`ComputeAsync` gagal jujur atau garis lurus bila aman; tercatat log — NPC Tier 1 hanya `MoveTo` garis lurus |
| `Raycast` (`Workspace:Raycast`) | Subset AABB sederhana bila dibutuhkan audit T11; di luar itu Tier 3 |
| `UserInputService` | Subset keyboard/mouse dasar untuk prompt/UI; sisanya log |
| `MarketplaceService`, `BadgeService`, `TeleportService` | Nilai netral + log; tidak ada transaksi/teleport nyata |
| `HttpService` | `JSONEncode/JSONDecode` boleh Tier 1 bila audit butuh; request HTTP nyata Tier 3 |

## Tier 3 — fail-loud (Missing API Telemetry)

Semua yang tidak tercantum di Tier 1/2, termasuk secara eksplisit:

- Multiplayer/replikasi (`Players.PlayerAdded` untuk pemain lain,
  `ReplicatedFirst` networking, dsb.)
- Smooth Terrain voxel API (`Terrain:ReadVoxels/WriteVoxels/FillBlock`
  dan kawan-kawan) — terrain hanya proxy render.
- Fisika rigidbody/constraints (`BodyVelocity`, `HingeConstraint`,
  `AlignPosition`, assembly physics, dsb.)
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
