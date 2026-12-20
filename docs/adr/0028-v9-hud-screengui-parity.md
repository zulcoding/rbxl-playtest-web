# ADR-0028: V9 paritas HUD ScreenGui (ss-compare P1)

Status: diterima (issue #42, task 2 dari 5 prioritas Gemini Neon
ss-compare PC vs player 2026-12-14).

## Konteks

Screenshot pasangan ss-compare + probe DOM 960x600 (view
960x526): (1) tombol MAIN Desa di luar layar — script layout
responsif menghitung posisi offset-pixel dari
`AbsoluteSize` yang di shim diasumsikan 1280x720, jadi MAIN
di (535,600) pada view 526px; judul tipis di dalam kotak
border gelap. (2) HUD Kebun hilang total — bukan styling:
`WarungClient`/`FarmClient` macet `WaitForChild("KebunAction")`
karena RemoteEvent itu dibuat server runtime dan tidak ada
replikasi server->client; hanya SurfaceGui statis yang tampil.
(3) Mancing: label transparan tampil sebagai kotak border
gelap di mana-mana. Akar bersama: viewport GUI fiktif,
replikasi tidak ada, default/styling GUI menyimpang dari
Roblox (diverifikasi `Instance.new` via Lune).

## Keputusan

- **Viewport host sebenarnya**: `DataModelOptions.guiViewport`
  disematkan ke bootstrap; player mengoper
  `viewEl.clientWidth/Height` sebelum script jalan dan
  `setGuiViewport` (resize window + ResizeObserver) sesudahnya.
  `AbsoluteSize/AbsolutePosition` (termasuk ScreenGui =
  viewport) dan `Camera.ViewportSize` membaca nilai itu;
  sinyal `GetPropertyChangedSignal("AbsoluteSize")` fire saat
  resize. `workspace.CurrentCamera` selalu ada (record API
  saja; kamera render Three tetap milik host, FieldOfView
  Luau tidak menggerakkan renderer). IgnoreGuiInset tidak
  menambah inset: host tidak punya topbar Roblox.
- **Replikasi server->client subset Roblox**: mutasi server
  (property/Parent/Name/atribut/tag/destroy) di bawah
  Workspace/ReplicatedStorage/ReplicatedFirst/Lighting/
  PlayerGui diteruskan host ke client tiap step sebelum
  client step (`PlaytestContexts.syncReplication`), urut
  kedalaman, props berskema penuh format typed bundle,
  sinyal ChildAdded/DescendantAdded/property/atribut seperti
  mutasi lokal. Destroy/keluar root menghapus salinan client.
  ServerStorage/ServerScriptService/StarterGui tidak
  tereplikasi; subtree character/player/camera dikecualikan
  (sinkron host terpisah, isi PlayerGui tetap tereplikasi).
  Source script tidak tereplikasi (LocalScript buatan server
  di PlayerGui tidak jalan di client — batas dicatat).
  Dispatch prompt bundle menyinkronkan replikasi dulu supaya
  revalidasi tidak memakai salinan client basi.
- **Border/transparansi**: alpha BorderSizePixel mengikuti
  BackgroundTransparency (label transparan = tanpa kotak);
  UIStroke `Enabled=false` tidak digambar; `ApplyStrokeMode
  Contextual` pada teks = outline huruf, `Border` = kotak.
- **Teks**: bobot font display (FredokaOne/GothamBold 700,
  Black 900, SemiBold 600, Medium 500, Light 300), outline
  asli `-webkit-text-stroke` dari TextStrokeTransparency/
  Color3 atau UIStroke Contextual, TextScaled mengisi kotak
  per baris (bukan faktor 0,62), RichText subset aman
  (`<b><i><u><s><font color/size><br/>`, span textContent,
  tidak pernah innerHTML), placeholder TextBox.
- **Layout**: AutomaticSize X/Y/XY dari extent konten,
  UISizeConstraint/UIAspectRatioConstraint/
  UITextSizeConstraint, UIListLayout Wraps, UIGridLayout
  StartCorner + alignment grid, ScrollingFrame anak terhadap
  CanvasSize/AutomaticCanvasSize + overflow auto +
  CanvasPosition, urutan DOM mengikuti ZIndex. ZIndexBehavior
  Global belum flatten lintas-subtree penuh (stacking context
  DOM per parent tetap; DisplayOrder + ZIndex sibling +
  paint order yang berlaku) — batas dicatat. (Slice55:
  Global kini diratakan ke akar LayerCollector dengan rank
  paint ZIndex+preorder dan koordinat absolut; Sibling tetap
  bersarang per parent. Boundary clip/scroll/rotasi/UIScale/
  CanvasGroup/TextBox/UIPageLayout tetap satu stacking
  context terhadap luar — flatten berlanjut di dalamnya.)
- **Default Roblox** (Lune `Instance.new`): TextSize 8,
  ZIndexBehavior Global, LightInfluence 0, UIStroke Enabled,
  UIListLayout HorizontalAlignment Left + SortOrder Name +
  Wraps false, UIGridLayout SortOrder Name, Active tombol/
  TextBox true, ClipsDescendants CanvasGroup/ScrollingFrame
  true, CanvasSize ScrollingFrame (0,0,2,0). BillboardGui
  MaxDistance tetap 0 = tak terbatas di snapshot (inf Roblox
  tidak bisa JSON; soft-cap V8 yang menangani).
- **Exporter**: allowlist Font/LineHeight/TextStroke*/
  RichText/AutomaticSize/SizeConstraint/UIGradient/UIScale/
  CanvasGroup/ScrollingFrame/constraint/Wraps/StartCorner/
  FillDirectionMaxCells/Adornee/ZIndexBehavior/SliceScale/
  TileSize/Modal/PlaceholderColor3; encoder
  ColorSequence/NumberSequence. Default save-back disinkronkan
  supaya round-trip compare tidak menandai prop baru.

## Bukti

- Tes `test/hud-parity.test.ts` 7 baru: viewport 960x526
  layout MAIN di dalam layar + resize sinyal, default Roblox,
  replikasi RemoteEvent/Folder runtime + WaitForChild +
  kartu GUI server, ServerStorage tidak tereplikasi +
  destroy menghapus salinan, border transparan/UIStroke,
  RichText aman, AutomaticSize/constraint/Wraps/StartCorner/
  ScrollingFrame.
- Screenshot probe 960x600 Desa/Kebun/Mancing di
  `~/workspace/roblox/v9-hud/` (di luar repo): MAIN Desa
  terlihat, kartu Pesanan Kebun tampil sesudah Main, Mancing
  tanpa kotak border stray. Gradient judul Desa tetap warna
  authored script gate26 (cyan->kuning); screenshot PC hijau
  lebih tua dari bundle gate26, jadi tidak dioverfit.
- Batas jujur: FPS tetap SwiftShader headless; paritas
  Studio PC adalah gate akhir.

## Fix loop 1 (Dot PR#47 79/100)

- **Delta per-field (P1)**: `replicationState.mark(record, kind,
  key)` mencatat prop/atribut/tag/name/parent/ancestry/destroy
  yang berubah; drain mengirim snapshot penuh hanya saat create
  (pertama tereplikasi), sesudahnya delta saja (atribut hapus =
  `__nil`, tag add/remove keadaan akhir). State lokal client
  (Visible disembunyikan LocalScript, atribut/tag lokal) tidak
  lagi ditimpa update server tak terkait.
- **Registry awal (P2)**: id instance bundle yang tereplikasi
  sejak hidrasi tercatat di server, jadi destroy/pindah keluar
  root sebelum update pertama tetap mengirim remove.
- **Apply berfase (P2)**: alokasi -> name/property/atribut/tag
  (Ref belum ter-resolve ditunda, tidak ditulis nil) -> reparent
  urut kedalaman akhir (descendant yang pindah keluar parent
  yang di-remove selamat) -> resolve Ref dengan sinyal property
  -> remove/destroy terakhir.
- **AbsoluteSize/Position sinkron DomHud (P2)**: layout Luau
  mencerminkan `DomHud.layoutChildren/contentSize/
  applySizeModifiers` — UIPadding, UIListLayout
  SortOrder/Wraps/alignment, UIGridLayout sel/StartCorner/
  alignment, AutomaticSize extent/teks, UISizeConstraint,
  UIAspectRatioConstraint, ScrollingFrame CanvasSize/
  AutomaticCanvasSize (+ CanvasPosition visual).
  UIAspectRatio/UISize/UITextSizeConstraint kini creatable.
- Tes hud-parity +4 (delta preserve client-local, bundle
  destroy, batch reparent+Ref sinyal, AbsoluteSize layout);
  suite 358/358. Screenshot
  `~/workspace/roblox/v9-hud/v9-fix1-spike.png` diinspeksi.

## Fix loop 2 (Dot PR#47 88/100)

- **Alokasi hanya create (P2)**: delta untuk replica yang
  hilang di client (di-destroy LocalScript) diabaikan di semua
  fase, tidak dialokasi jadi orphan tanpa class/parent.
  Semantik dipilih: destroy lokal tetap berlaku (tanpa resync
  diam-diam) sampai server remove + create id baru; entry lain
  dalam batch yang sama tetap diterapkan.
- **Pending Ref lintas batch (P2)**:
  `replicationState.pendingRefs` per record+kind+field
  (property + atribut). Target belum tereplikasi -> field nil
  (bukan target lama basi); resolve + sinyal saat target tiba
  di batch mana pun. Gugur saat field di-reassign (termasuk
  Ref nil/resolved) atau record/target di-remove. Batas:
  target yang dibuat+di-assign+di-destroy sebelum pernah
  tereplikasi tidak mengirim remove, pending-nya tinggal
  sampai reassign (id tidak pernah dipakai ulang).
- Tes hud-parity +3 (delta replica hilang, pending lintas
  batch nil->resolve+sinyal, pending gugur reassign);
  suite 361/361.
