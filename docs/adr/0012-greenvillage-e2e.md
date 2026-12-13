# ADR-0012 — GreenVillage E2E: isolasi script, instancing, audit API Desa

Status: diterima (T11). Branch `feat/t11-greenvillage-e2e`.

## Konteks

Gate T11: satu skenario quest GreenVillage/Desa Hijau penuh di
player tanpa modifikasi script, bukti screenshot + daftar gap
fidelity tertulis (`docs/t11-gap-fidelity.md`). Missing API yang
mempengaruhi hasil quest menggagalkan gate; gap kosmetik dicatat.

File uji: `GreenVillage-gate26-2026-12-13-2103.rbxl` diekspor
Lune ke bundle di luar repo (16MB, 9630 instance, 18 script,
8871 Part/WedgePart, 48 ProximityPrompt) — bundle + script game
tidak di-commit; tes repo memakai fixture sintetis minimal.
Player memuat bundle lokal lewat `?bundle=<url-lokal>`; script
demo SpikeGame hanya jalan untuk SpikeGame.

Audit API dari 18 script Desa sebenarnya: service Players,
ReplicatedStorage, RunService, TweenService, ServerScriptService,
Workspace, HttpService, ContentProvider, DataStoreService,
UserInputService, StarterGui; method dominan GetAttribute,
FindFirstChild, WaitForChild, Connect, IsA, PivotTo/GetPivot,
Raycast, FireClient; `Instance.new` Frame/Part/UICorner/
WeldConstraint/TextLabel/ScreenGui/Model/Attachment/TextButton/
Beam/Tool/BindableFunction/ParticleEmitter/UIStroke/BindableEvent/
UIGradient/UIScale/CanvasGroup; Enum Font.FredokaOne,
Material.Neon, PartType.Ball/Cylinder, RaycastFilterType,
KeyCode.E/Space, UserInputType, CoreGuiType.

## Keputusan

1. **Isolasi per-script.** Source script/module tidak lagi
   tertanam di chunk bootstrap DataModel (satu syntax error
   membunuh seluruh chunk). Host mengompilasi tiap script sebagai
   chunk terpisah (`ILuauEngine.compileFunction`, fungsi Luau
   mentah) lalu meregistrasi ke bootstrap
   (`registerScriptFn`, termasuk clone StarterGui yang sudah
   dibuat). Yang gagal compile: error ke Output + telemetry
   `ScriptCompile:<id>` + `scriptErrors()`, script dilewati,
   DataModel dan script lain tetap jalan. Runtime error tetap
   terisolasi scheduler (Output, thread lain lanjut).
   Bukti Desa: tepat 1 script error
   (`dh-awanserver`, `Malformed number` baris 8 — pola
   `921.30local`), 17 script lain jalan.
2. **Instancing renderer.** Part bundle masuk `THREE.InstancedMesh`
   grup per (geometry kind, roughness, metalness, emissive,
   opacity eksak, castShadow); warna per-instance via
   `instanceColor`; Wedge geometry per Size eksak (normal slope
   tidak miring). `objectsById` handle per instance di luar scene
   graph; dirty CFrame/Size/Color menulis slot instance, Destroy
   menyembunyikan slot, perubahan Transparency/emissive-Color
   mempromosikan ke Mesh individu. Desa: 8870 part instanced,
   392 grup, draw call approx 8873 -> 393 (~22,6x), ~1,17 jt
   segitiga. Frustum culling grup dimatikan
   (`frustumCulled=false` + bounding sphere dihitung) supaya part
   yang dipindah script tidak hilang karena sphere basi; spatial
   split ditolak (grup naik ke ~700).
3. **Terrain proxy tidak menutupi kamera.** Tanpa data heights,
   tidak ada plane/grid palsu sama sekali (Desa: Terrain instance
   tanpa heights tidak digambar, warning `terrain-proxy` jujur,
   hitungan rendered tetap). Dengan heights: plane heightfield
   di bounds data, polygonOffset, renderOrder -1, tanpa grid.
   Sky/fog/shadow camera dipusatkan ke median posisi part
   (Desa di x~921, bukan origin): sky radius mengikuti bounds,
   shadow frustum dibatasi 70-160 stud, fog relatif skala scene.
4. **Degradasi kualitas boleh, siluet tetap** (Rizky
   2026-12-13): shadow map 2048 -> 1024, pixel ratio maks 1,5,
   segmen Ball/Cylinder instanced 20 (LOD), snapshot HUD/prompt
   maks 4x/detik. Bentuk, ukuran, dan siluet part tidak diubah
   demi FPS: geometry kind + Size persis dari bundle, Wedge
   exact-size.
5. **API quest-affecting hasil audit** (semua dites
   `test/t11-api.test.ts`): DataStoreService mock in-memory per
   konteks (Get/Set/Update/Remove/IncrementAsync, deepcopy,
   tier2 log sekali — bukan persistence, tidak menyeberang
   konteks), HttpService JSONEncode/JSONDecode nyata +
   GenerateGUID (request HTTP nyata tetap Tier 3),
   ContentProvider:PreloadAsync stub tier2,
   UserInputService InputBegan/Ended/Changed di-fire host dari
   keyboard/pointer + IsKeyDown/GetMouseLocation nyata,
   StarterGui SetCoreGuiEnabled stub tier2 + Enum.CoreGuiType,
   RunService Heartbeat/RenderStepped/Stepped per step +
   BindToRenderStep, `workspace:GetServerTimeNow()` jam virtual,
   Model/BasePart PivotTo/GetPivot/WorldPivot + MoveTo +
   GetBoundingBox, BindableEvent/BindableFunction,
   Workspace:Raycast subset AABB (CanQuery, Filter
   Exclude/Include, Terrain dikecualikan — voxel cut list),
   RaycastParams, DescendantAdded/Removing subtree penuh,
   ColorSequence/NumberSequence, class Beam/ParticleEmitter/
   UIGradient/UIScale/CanvasGroup/ScrollingFrame creatable +
   schema, Enum Font.FredokaOne/UserInputType/RaycastFilterType/
   AssetFetchStatus, LocalTransparencyModifier (opacity efektif
   renderer), Sound IsLoaded/TimeLength + Play stub tier2,
   CFrame +/- Vector3, Color3 equality. DomHud: UIGradient CSS,
   CanvasGroup opacity, UIScale, TextStroke, font FredokaOne
   fallback rounded lokal; teks tetap `textContent`.
6. **Perf snapshot host.** Registry hidup prompt/Billboard/
   Surface (snapshot tidak memindai 9630 record), whitelist
   property GUI yang dibaca DomHud saja, throttle refresh
   HUD/prompt 250ms. Snapshot GUI Desa sebelumnya 1,46MB /
   1,7 dtk di headless.
7. **Exporter .rbxlx**: deklarasi `<?xml ...?>` baris pertama
   di-strip sebelum `deserializePlace` (Lune menolak
   "Unknown document format"; temuan tes Mancing+Kebun) + tes
   kasus C di `tools/exporter/test-exporter.luau`.
8. **Fold-in Dot T10**: TriggerEnded hanya ke konteks yang
   Triggered-nya benar-benar terkirim; vektor BLAKE3 resmi
   (len 1 + 1024, pola i%251) menggantikan self-consistency.

## Bukti E2E Desa (headless Chromium SwiftShader)

- Bundle termuat: 9630 instance, rendered 8871, fallback 0,
  non-rendered 759, colliders 8870, spawn (921.3, 13.6, -99.4).
- Script server+client jalan tanpa modifikasi: BerryGameServer
  ready 37 berries, DH_MancingServer, DH_WargaHidupServer
  13 warga, RainbowGameServer, DesaHijauStartQuestUi ready,
  DH_SAVE load ok (DataStore mock), HUD quest terbaca
  ("Desa Hijau Asri", "Koin: 5", tugas berry 0/15, kado 0/9,
  mancing 0). Telemetry hanya stub tier2 yang disengaja
  (ContentProvider, DataStore, BindToClose, SetCoreGuiEnabled)
  + 1 ScriptCompile awan. Tidak ada missing-API quest-affecting.
- Skenario quest: klik MAIN start UI (tugas berubah, print
  "start UI play pressed") -> jalan WASD nyata dari spawn ->
  prompt berry7 "Ambil Berry" terlihat
  (`visibleIds=[.../berry7/ball/ambilberryprompt]`) -> tahan E ->
  print game sendiri `Quest berry 0 1 false` (carrying 0 -> 1).
  Kejujuran rute: rute penuh spawn->berry di headless SwiftShader
  (~2 FPS, frame sim 0,1 dtk per frame nyata puluhan detik di host
  bersama) tidak praktis dan avatar sempat ter-pin AABB di
  tiang lampu/arch; sesudah jalan dari spawn, E2E memakai
  `controller.teleport` API player sendiri ke dekat semak lalu
  jalan W nyata + E. Dataset panel `triggers` basi (update tiap
  15 frame) — bukti trigger adalah perubahan state quest game.
  Screenshot canvas: spawn/warung, berry, quest (overlay HUD DOM
  tidak ikut canvas; HUD dibuktikan teks snapshot).
- FPS headless SwiftShader ~2 (software rasterizer 1,17 jt
  segitiga, 1,5 CPU bersama) — batas bawah, bukan klaim GPU/
  laptop. FPS mesin biasa belum terukur.

## Keterbatasan

Lihat `docs/t11-gap-fidelity.md`. Ringkas: Terrain voxel tidak
dirender/dicollide (ground Desa = Part), partikel/beam/sound
stub kosmetik, DataStore tidak persisten, Raycast AABB aproksimasi
rotasi, SurfaceGui label proyeksi bukan permukaan 3D,
`typeof(instance)` tetap `"table"`.
