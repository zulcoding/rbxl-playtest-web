# T11 — Daftar gap fidelity GreenVillage/Desa Hijau

Hasil audit 18 script Desa gate26 + E2E headless (ADR-0012).
Aturan gate: missing API yang mempengaruhi hasil quest
(skor/progres/dialog/kemenangan/state yang dibaca script) =
gagal, harus diperbaiki. Di bawah ini hanya gap kosmetik /
di luar skenario, tercatat eksplisit sebagai pekerjaan lanjutan.
Bukan klaim paritas Roblox.

## Quest-affecting: tidak ada yang tersisa di skenario E2E

Telemetry selama E2E Desa hanya:

- `ScriptCompile:dh-awanserver` (syntax error script game
  sendiri, terisolasi; awan tidak bergerak — kosmetik, dan
  perbaikan source adalah milik thread Desa, bukan player).
- Stub Tier 2 disengaja: `ContentProvider:PreloadAsync`,
  `DataStoreService:GetDataStore` (mock in-memory),
  `game:BindToClose`, `StarterGui:SetCoreGuiEnabled`.

## Gap kosmetik / visual (boleh ditunda, tercatat)

| Gap | Dampak | Catatan |
|---|---|---|
| Smooth Terrain voxel tidak dirender, tidak jadi collider, Raycast mengecualikan Terrain | Tanah/bukit terrain asli tidak terlihat; ground Desa dari Part tetap ada | Cut list v1; proxy hanya bila bundle membawa heights |
| Fire/Smoke/Sparkles preset prosedural (ADR-0056), bukan paritas piksel Roblox | Nuansa api/asap/kilau beda dari Studio | Properti authored + lifecycle sama; sprite lokal, tanpa aset cloud |
| Sound tidak bunyi (Play stub tier2, IsLoaded=false) | Audio hilang | `safePlay` Desa memang mengecek IsLoaded |
| Lighting/Atmosphere/Sky/PointLight proxy kasar | Nuansa cahaya beda | Sky gradient + fog + 1 sun shadow |
| Material proxy flat per Material enum, tanpa tekstur | Permukaan polos | Aset cloud tidak di-fetch (cut list) |
| MeshPart tanpa mesh lokal = box placeholder | Siluet MeshPart beda | Desa gate26 hampir semua Part/Wedge |
| BillboardGui/SurfaceGui = label HTML proyeksi kamera | Bukan permukaan 3D, tidak ter-occlude persis | Teks terbaca, MaxDistance/belakang kamera benar |
| UIScale Absolute terhitung | Layout flow (list/grid) authored, bukan scaled | AbsoluteSize/Position/TextBounds dikali skala kumulatif UIScale (slice36); UIFlexItem grow/shrink/fill + ItemLineAlignment per-item di UIListLayout Luau+DomHud (slice37, bukan UIGridLayout); CanvasGroup opacity + GroupColor3 tint benar (slice25); ImageColor3 tint multiply benar (slice26, filter elemen, fixture asset lokal P3 PR93); MaxVisibleGraphemes grapheme-utuh (slice27, TextBox tidak dipotong) |
| TextScaled aproksimasi, RichText polos, Font FredokaOne fallback rounded lokal | Tipografi tidak piksel-persis | Teks + layout terbaca |
| Avatar HRP+Head proxy, tanpa animasi R6/R15, Tool visual seadanya | Karakter kaku | Movement/collision sesuai controller |
| Shadow 1024 + pixel ratio maks 1,5 + LOD segmen Ball/Cylinder | Kualitas gambar turun | Diizinkan Rizky; siluet/bentuk part tetap sama |
| Snapshot HUD/prompt maks 4x/detik | Tween HUD kurang halus, prompt telat <=250ms | State quest tetap akurat |
| Transparansi antar-instance satu grup tanpa sorting | Artefak urutan gambar mungkin | depthWrite=false untuk transparan |

## Gap perilaku di luar skenario (state bisa beda)

| Gap | Dampak | Catatan |
|---|---|---|
| DataStore mock in-memory per konteks, hilang saat reset, tidak menyeberang server/client | Save tidak persisten antar sesi | Tercatat tier2 keras; persistence = keputusan produk |
| Raycast AABB: part rotasi memakai AABB pembungkus (RespectCanCollide kini berpengaruh, slice24) | Hit bisa beda di part miring | Berry groundY Desa terbukti jalan |
| PivotTo centroid bila tanpa PrimaryPart; GetBoundingBox AABB | Pivot model tanpa PrimaryPart aproksimasi | Semantik WorldPivot tersimpan, idempoten |
| Heartbeat/RenderStepped/Stepped di-fire kedua konteks per step host | Urutan frame tidak persis Roblox | dt virtual deterministik |
| GuiObject InputBegan/Changed/Ended + MouseMoved host slice56 (gate Active), MouseButton2 + MouseWheelForward/Backward slice57, TouchTap GuiObject slice58 (gate Active, <=10px/0,5 dtk, sesudah Activated; pen ikut jalur Touch lokal, UIS TouchTap 12px terpisah; up non-tap terminal tapEnd membersihkan record slice59/Dot PR130 P3), TouchLongPress UIS slice59 + GuiObject slice63 (>=0,5 dtk virtual, gerak >12px batal termasuk seret GUI, Begin/End/Cancel tepat sekali gate Active, tombol CAS berpasangan), TouchSwipe UIS+GuiObject slice60 (>=48px <=0,5 dtk, arah sumbu dominan, numberOfTouches=1 partisipan, multi-jari belum; Destroy purge ownership Dot PR131 P3), TouchPinch UIS slice61 + GuiObject slice64 (dua jari bergerak >12px + jarak berubah >12px, Begin/Change/End/Cancel scale+velocity virtual; GuiObject hanya kedua peserta ownership gate Active elemen sama, argumen tanpa processed, flag emitted terminal, Destroy purge fase GuiObject; jangkar/>2 jari belum), TouchRotate UIS slice62 + GuiObject slice65 (dua jari bergerak >12px + sudut berubah >0,1 rad, Begin/Change/End/Cancel rotation+velocity virtual; pinch ortogonal, peserta rotate tidak TouchSwipe/TouchTap GuiObject, jangkar/>2 jari belum; GuiObject hanya kedua peserta ownership gate Active elemen sama, argumen tanpa processed, flag emitted terminal, Destroy purge fase GuiObject); GuiButton.Modal + UIS.ModalEnabled terderive + host pointer-lock gate slice66 (state RMB konsisten request+rekonsiliasi snapshot, lepas/blur unlock Dot PR139 R1, grant async terlambat pointerlockchange snapshot+tracker terkini hanya lock milik view Dot PR139 R2; Billboard/Surface modal belum), GuiService.SelectedObject + SelectionGained/Lost slice67 (gate Selectable, GuiButton default true, callback reentrant transisi committed koheren announced-state Dot PR140 R1, Destroy/Selectable=false clear+Lost sekali), NextSelectionUp/Down/Left/Right + navigasi DPad/panah slice68 (tulis nil/GuiObject hidup, target non-selectable/Destroy/self seleksi tetap, processed tidak navigasi; GuiNavigationEnabled gate slice69, processed pin P3 PR141; geometris otomatis slice70 bila NextSelection nil (kandidat Selectable terlihat ScreenGui Enabled/PlayerGui, skor lokal utama+2*|tegak lurus| tie-break id; kandidat fully clipped/scrolled-out/fully off-viewport HUD root dilewati irisan viewport+clip ancestor, sebagian terlihat eligible Dot PR143 R1+R2; eksplisit invalid tanpa fallback; AutoSelectGuiEnabled slice71 default true navigasi pertama tanpa SelectedObject kandidat eligible pertama urutan baca y/x, false tetap nil, CAS Sink nil tidak auto-select P3 PR144; AddSelectionParent slice72 batasi kandidat ke turunan parent terdaftar, SelectionImageObject slice73 nil/GuiObject Destroy clear, pin P3 PR146 replacement registry live + Changed reset tepat sekali + assignment destroyed ditolak; StarterGui CoreGui slice74 state lokal per CoreGuiType + CoreGuiChangedSignal versi per tipe (callback flip dua kali tipe belum diumumkan tidak menghidupkan notifikasi batch basi Dot PR147 R1), Get(All)=AND pilihan lokal, SetCore/GetCore slice75 registry lokal boolean/callback/notifikasi diagnostik terbatas cap 32 proyeksi skema eviksi FIFO tanpa render host (pin snapshot privat harness count/order/field P3 Dot PR148 R2), CoreGui tidak dirender host; ResetPlayerGuiOnSpawn slice76 default true false menahan re-clone PlayerGui respawn + StarterGui/PlayerGui.ScreenOrientation Enum resmi default LandscapeSensor state lokal tanpa rotasi host, hidrasi authored invalid jatuh ke default Dot PR149 R1), ShowDevelopmentGui slice77 default true + PlayerGui.TopbarTransparency slice77 default 0 finite 0..1 state lokal tanpa render dev GUI/topbar host, nilai baca authored valid/invalid terpin P3 Dot PR150; PlayerGui:GetGuiObjectsAtPosition slice78 kotak Absolute memuat titik, rantai Visible/Enabled, clip ancestor termasuk implisit UIPageLayout halaman tersembunyi tidak ter-query Dot PR151 R1, urutan lokal ZIndex menurun lalu kedalaman menurun; PlayerGui:GetGuiObjectsInCircle slice79 region efektif diiris clip beririsan lingkaran tepi inklusif radius finite >= 0 oracle diagonal terpin P3 Dot PR152; StarterGui RegisterSetCore/RegisterGetCore slice80 handler kustom menang atas bawaan cap 32 nil melepas), regresi CAS TouchRotate P3 Dot PR138; urutan vs MouseButton1Down/Up/TouchTap pilihan lokal | Urutan + ambang tap persis Studio belum terverifikasi | Drag Frame Active + tombol + cancel + chord mouse asli dua urutan + luar HUD (proof:gui-chord Chromium) + wheel + TouchTap tap/swipe/mouse/idle/cancel/multi-touch terbukti tes; terminal host-vs-GUI wiring aplikasi tepat sekali (proof:gui-terminal Chromium, mutant noteExternal gagal) |
| HttpService request nyata Tier 3 (JSON saja Tier 1) | Script HTTP eksternal error jelas | Cut list |
| PathfindingService nav grid AABB 2,5D satu lapisan (ADR-0058), bukan navmesh Roblox | Interior bawah platform/multi-lantai bisa gagal; rute beda dari Studio | Obstacle/jump/cost/link/terrain terbukti lokal; paritas PC belum |
| `typeof(instance)` / datatype = `"table"` | Script yang mengecek typeof Instance gagal | Keterbatasan luau-web, ADR-0007 |
| AABB collision: tangga/slope tanpa auto-climb, part rotasi over-bound; terrain heightfield kini support collision host (ADR-0047) + nav grid (ADR-0058), bukan collider voxel penuh | Jalan di tangga/slope quest bisa beda; avatar E2E sempat ter-pin di tiang lampu/arch Desa | ADR-0006, revisit trigger tercatat |
| FPS headless SwiftShader ~2; FPS GPU/laptop belum terukur | Performa mesin biasa belum terbukti | Draw call 8873 -> 393 terukur |
