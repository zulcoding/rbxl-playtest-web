# API Contract — shim Luau rbxl-playtest-web

Kontrak permukaan API Roblox yang didukung player ini. Ini batas
anti-emulator kita: yang tidak ada di Tier 1 tidak dijanjikan.

- **Tier 1 — didukung + dites.** Perilaku dijamin untuk pola quest/
  NPC/UI game kita; tiap baris punya tes semantik saat task-nya mendarat.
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

## Tier 1 — didukung + dites

| Area | Permukaan | Task |
|---|---|---|
| Scheduler | `task.wait/spawn/defer/delay`, coroutine yield/resume | T02 |
| Signal | `Connect`, `Once`, `Fire`, `Wait`, `Disconnect` | T02 |
| Instance | `Name`, `ClassName`, `Parent`, `FindFirstChild`, `WaitForChild`, `GetChildren`, `GetDescendants`, `IsA`, `Destroy`, property generik berskema | T07 |
| Attributes/Tags | `GetAttribute`, `SetAttribute`, `GetAttributes`, `HasTag`, `AddTag`, `RemoveTag`, `GetTags` | T07 |
| Module | `require(ModuleScript)` + cache per konteks | T07 |
| Datatype | `Vector3`, `CFrame` (dasar), `Color3`, `UDim2`, `UDim`, `Enum` (subset terpakai), `BrickColor` (dasar) | T08 |
| Services | `game:GetService` untuk Players, Workspace, ReplicatedStorage, ServerScriptService, StarterGui, StarterPlayer, TweenService, CollectionService (subset) | T07–T08 |
| Player/karakter | `Players.LocalPlayer`, `Character`, `Humanoid` (Health, WalkSpeed, JumpHeight, `MoveTo`, `MoveToFinished`), `HumanoidRootPart` | T08, T10 |
| Remote | `RemoteEvent:FireServer/FireClient/OnServerEvent/OnClientEvent`, `RemoteFunction` loopback dasar | T08 |
| Tween | `TweenService:Create` + `Play` untuk property numerik/UDim2/Color3 dasar | T08 |
| Interaksi | `ProximityPrompt.Triggered` (jarak, hold), `BasePart.Touched` dasar | T10 |
| GUI | ScreenGui: Frame, TextLabel, TextButton, ImageLabel (lokal/placeholder), UICorner, UIStroke, UIPadding, UIListLayout/UIGridLayout dasar, `Visible`, `Text`, klik | T09 |
| GUI label | BillboardGui/SurfaceGui sebagai proyeksi label HTML sederhana (teks terbaca, bukan paritas piksel) | T09, T11 |
| World | SpawnLocation spawn/respawn, `CanCollide` AABB, Transparency/Color/Material proxy | T04–T06 |
| Output | `print`/`warn` ke panel Output + log agent | T01 |

## Tier 2 — stub/mock + log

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
