# ADR-0054: GUI advanced lokal

Status: Diimplementasikan dan diuji lokal (slice17). Paritas
Studio PC belum diverifikasi.

## Konteks

GUI DOM (T09/T11/V9) sudah merender ScreenGui dasar, tetapi
beberapa permukaan yang umum dipakai game belum semantik:
`TextBox` hanya teks statis, `ImageButton` tanpa
hover/pressed, `ScrollingFrame` melawan scroll pengguna saat
snapshot refresh, layout flow menghitung anak `Visible=false`
dan non-GuiObject, `ViewportFrame`/`WorldModel` tidak
menggambar scene, dan properti terhitung
`AbsoluteContentSize`/`AbsoluteCanvasSize`/
`AbsoluteWindowSize`/`TextBounds`/`TextFits` belum ada.
Exporter/Studio/save-back juga belum mengenal sebagian
properti advanced.

## Keputusan

1. **Layout mirror Luau = DomHud**: satu semantik layout di
   `datamodel.luau` (`guiLayout`) dan `DomHud` — flow
   UIList/UIGrid hanya anak GuiObject `Visible=true` (anak
   tersembunyi tetap hidup sebagai elemen `display:none`),
   non-GuiObject (Sound/WorldModel/Camera/Part viewport)
   bukan kotak layout, `UIPadding` ikut extent
   AutomaticSize/AbsoluteCanvas, UIGrid fit dari ukuran
   parent dengan `FillDirectionMaxCells` sebagai cap,
   UIList `Wraps` dua-pass dengan `ItemLineAlignment`
   (Automatic/Start/Center/End/Stretch), sort tie-break
   deterministik nama lalu id di kedua implementasi.
   `AbsoluteContentSize` = extent layout tanpa UIPadding;
   AutomaticSize dan `AbsoluteCanvasSize` termasuk padding.
   `AbsoluteWindowSize` mengurangi `ScrollBarThickness`
   hanya bila sumbu itu bisa scroll, scrolling enabled,
   arah mencakup sumbu, dan inset bukan `None`.
   `TextBounds`/`TextFits` memakai estimasi teks yang sama
   dengan AutomaticSize. Semua properti terhitung read-only
   dan bisa di-`GetPropertyChangedSignal`.
2. **ScrollingFrame**: properti `ScrollingDirection`,
   `ElasticBehavior`, warna/transparansi/gambar scrollbar,
   `VerticalScrollBarPosition`, inset vertikal/horizontal
   (default terverifikasi Lune). DomHud memetakan arah ke
   overflow, elastic ke overscroll, warna/ketebalan ke
   scrollbar CSS, sisanya dataset. Hanya `CanvasPosition`
   authored yang berubah yang menggeser DOM; perubahan
   dikenali dari seq authored script
   (`CanvasAuthoredSeq`/`CanvasAuthoredAtAck`, terpisah
   dari seq ack scroll pengguna) sehingga reset script ke
   nilai authored lama pada turn yang sama dengan ack
   tetap diterapkan, sedangkan ack basi dan authored yang
   sudah dilewati scroll pengguna lebih baru tidak
   me-rewind DOM. Extent spacer kanvas (atau extent
   konten pada sumbu `AutomaticCanvasSize`) dimaterialisasi
   sebelum `scrollTo`/retry; posisi ter-clamp extent atau
   tersembunyi disimpan pending dan dicoba lagi pada
   layout berikutnya, dibatalkan scroll pengguna. Scroll
   pengguna dilaporkan ke Luau (`fireGuiScroll`, clamp
   >= 0, abaikan < 0,5 px) tanpa echo loop.
3. **TextBox editable**: wrapper div + editor
   `<input>`/`<textarea>` asli sebagai saudara anak
   GuiObject bersarang (label di dalam TextBox ter-render
   di wrapper, klik label non-interaktif tembus ke editor;
   MultiLine mengganti hanya editor, wrapper/anak tetap,
   fokus+nilai+seleksi diteruskan tanpa Focused/FocusLost
   baru; nilai sesudah swap dipilih sekali sebelum
   refocus — authored segar yang berlaku menggugurkan
   draft lokal + seleksinya termasuk reset ke teks
   identik dengan authored lama, sedangkan authored
   superseded/ack basi tidak menggugurkan draft),
   placeholder + warna, readOnly
   dari `TextEditable`, `ClearTextOnFocus`, Enter
   (single-line) = blur `enterPressed=true`, Escape = blur,
   kursor/seleksi 1-based. Snapshot tidak menimpa ketikan
   yang sedang fokus (echo), tetapi script yang menimpa
   `Text` tetap menang — dikenali dari seq authored
   (`TextAuthoredSeq`/`TextAuthoredAtAck`) terpisah dari
   seq ack ketikan, termasuk reset same-turn sesudah ack
   dan tulis nilai sama eksplisit (dirty GUI). Tulis ack
   host ditandai dan dikonsumsi sebelum sinyal Changed
   fire, jadi reset di handler ack adalah authored baru.
   Reconcile DOM tidak `appendChild`
   ulang elemen yang parent-nya sama — memindahkan node
   mem-blur input fokus. Luau: `Focused`/`FocusLost(enter,
   inputObject)` tepat sekali per transisi, `Text` hanya
   berubah bila `TextEditable`, `CaptureFocus`/
   `ReleaseFocus(submitted)`/`IsFocused` lewat seq perintah
   di snapshot GUI. Listener `focus`+`focusin` dan
   `blur`+`focusout` dengan guard anti-dobel.
4. **Pointer/ImageButton**: `pointerenter/leave/down/up`
   GuiObject interaktif -> `MouseEnter/MouseLeave/
   MouseButton1Down/Up`; klik sesudah urutan pointer hanya
   `MouseButton1Click`+`Activated` (tanpa dobel Down/Up),
   klik keyboard/programatik tetap urutan penuh lama.
   `HoverImage`/`PressedImage` dipilih dari state
   hover/pressed, `AutoButtonColor` = filter brightness
   hover 0,88 / pressed 0,72 (juga TextButton),
   `ImageRectOffset/Size`, `SliceCenter`, `ResampleMode`
   (Pixelated -> `image-rendering: pixelated`), TileSize
   untuk ScaleType Tile. Aset cloud tetap placeholder
   deterministik, tidak pernah di-fetch.
5. **Modifier**: `UICorner`, `UIStroke`
   (`LineJoinMode`/`ZIndex` dataset; border CSS),
   `UIPadding`, `UIGradient`, `UIScale` berporos
   AnchorPoint (bukan tengah). UIScale visual saja:
   `AbsoluteSize` tidak ikut skala.
6. **ViewportFrame**: kelas `WorldModel` (turunan Model)
   dikenal datamodel/exporter/Studio/save-back. Snapshot
   GUI membawa scene viewport: descendant BasePart
   (cap 256, `total`/`truncated` jujur), kamera dari
   `CurrentCamera` authored atau Camera descendant pertama
   sebagai fallback. Mutasi part/kamera di dalam
   ViewportFrame adalah dirty GUI. Renderer = canvas 2D
   software projection deterministik (`viewportPolygons`
   murni, teruji): perspektif dari CFrame/FOV kamera atau
   auto-frame bbox, muka kotak dengan backface culling,
   Ball = poligon lingkaran 20 titik, shading
   Ambient + LightColor x diffuse `-LightDirection`,
   tint `ImageColor3`, alpha `ImageTransparency` x
   Transparency part, urutan painter jauh->dekat
   (depth lalu id). Redraw hanya bila scene/kotak berubah
   (key). Bukan konteks WebGL kedua: deterministik,
   capture-friendly, tanpa batas konteks WebGL browser.
7. **Exporter/Studio/save-back**: allowlist properti
   advanced ScrollingFrame/UIList/UIStroke/ImageLabel/
   ImageButton/ViewportFrame/Camera + kelas
   ViewportFrame/WorldModel/Camera; Hover/Pressed dan
   gambar scrollbar masuk daftar aset image. Studio create
   19 kelas GUI dengan default Lune. Save-back Rojo default
   yang sama. Refleksi Lune tidak bisa membaca
   `ViewportFrame.CurrentCamera` ("CurrentCamera is not a
   valid member of Workspace"): exporter memberi warning
   `property-unreadable`, compare save-back memberi warning
   lossy (retensi di .rbxl tidak terverifikasi refleksi Lune), host memakai fallback
   Camera descendant pertama.
8. **Limit local chunk Luau**: bootstrap datamodel berada
   di batas 200 local; helper GUI baru digabung ke tabel
   yang ada (`guiAbsolute.size/position/computed`) —
   menambah local chunk baru membuat bootstrap gagal
   runtime di luau-web walau kompilasi Lune lolos.

## Bukti

- `test/gui-advanced.test.ts`: 26 tes (default/enum Lune,
  computed AbsoluteContent/Canvas/Window + TextBounds/Fits
  read-only, grid fit + wraps/Stretch/tie-break, TextBox
  dispatch sekali + editable + kursor, pointer/scroll
  tanpa dobel + clamp/dirty, viewport snapshot
  WorldModel/kamera fallback/dirty/cap 256, DomHud layout
  mirror invisible/padding/grid/stroke/gradient/scale,
  scroll authored vs pengguna, TextBox input/textarea/
  fokus/Enter/sync/CaptureFocus, ImageButton
  hover/pressed/AutoButtonColor, viewportPolygons
  deterministik/culling/Ball/tint, canvas redraw key,
  fixture bundle, Studio create 19 kelas, save-back
  Rojo+Lune round-trip, benchmark layout+poligon).
- Benchmark CPU (mesin VM bersama, label shared-machine):
  layout DomHud 500 anak list median ~7 ms, poligon
  viewport 256 part median ~1,1 ms.
- Exporter Lune kasus L: GUI advanced + enum/Rect/Vector2/
  aset hover+scrollbar + warning CurrentCamera, semua PASS.
- `npm run proof:gui-advanced`: 10/10 assertion PASS
  (panel gradient/corner, scroll Y/Never + reflow hidden,
  grid + UIScale, TextBox input asli, hover/pressed,
  viewport canvas 4 part berwarna, klik/ketik CDP
  asli+Enter/scroll sampai Luau, mutasi part = redraw,
  kontrol ScreenGui Enabled=false, tanpa script error),
  benchmark SwiftShader median ~2,4 FPS (bukan GPU asli),
  screenshot overview + interacted diperiksa visual
  (scroll bergeser, TextBox `rizky`, kubus viewport hijau
  sesudah mutasi).
- Full suite 48 file / 980 tes PASS; `npm run build` PASS
  (di dalam proof produksi).
- Review Sol CCS putaran pertama 42/100 (1 P1 + 7 P2 + 2 P3):
  overflow longhand eksplisit, ack scroll/TextBox basi tidak
  rewind, CaptureFocus tersembunyi retry, extent layout
  terhadap ruang dalam padding + urutan terurut, TextBounds
  dari teks saja + notifikasi sinyal computed, pointer
  batal/klik kanan, CurrentCamera eksternal + keluar
  viewport = dirty GUI, seleksi TextBox arah maju/mundur,
  LightDirection sumbu murni — semua diperbaiki dengan
  5 tes regresi baru (total 21 tes slice17).
- Review Sol CCS putaran kedua 26/100 (1 P1 + 9 P2 + 4 P3;
  putaran max gagal teknis RemoteDisconnected, high dipakai):
  proof kamera authored dibedakan dari fallback DecoyCamera
  (FOV 55 vs 30) — membuka bug nyata clone Ref descendant
  (proxy salinan belum ada saat property disalin) yang
  diperbaiki; ack scroll/TextBox kini seq monoton host
  (ScrollSeq/TextSeq) bukan riwayat nilai; fokus pengganti
  MultiLine + IsFocused hanya terkonfirmasi; extent kanvas
  tetap + gap item lebar-nol; sinyal computed tidak fire
  nilai sama + fire struktural reparent; dispatch host
  eligibility GUI aktif/fokus; warning save-back retensi
  tidak terverifikasi; lock proof bersama dist; clip
  near-plane viewport; seleksi mundur authored; pointerSeq
  hanya urutan selesai; filter AutoButtonColor dibersihkan;
  hitungan tes dokumen konsisten.
- Review Sol CCS putaran ketiga 40/100 (9 P2 + 3 P3):
  ack scroll basi tidak menyimpan authored, pengganti
  MultiLine mempertahankan nilai tanpa ClearTextOnFocus,
  seleksi basi/mundur, sinyal computed nilai-sama +
  sibling layout, gap lebar-nol DomHud, epsilon clip
  near-plane, cleanup FocusLost + eligibility klik/scroll,
  paint order equal-ZIndex, pointerSeq terikat klik fisik
  (detail), filter TextButton, lock proof pid basi, ADR
  konsisten — diperbaiki.
- Review Sol CCS putaran keempat 42/100 (9 P2 + 2 P3):
  echo scroll programatik saja, blur bukan edit,
  MultiLine+ReleaseFocus melaporkan FocusLost, arah
  seleksi, dedupe sinyal computed + TextBounds estimasi
  sama, drag keluar-masuk pointer, placeholder ImageButton
  span anak, basis AutomaticCanvasSize jendela, eligibility
  mounted + ScrollingEnabled, sort codepoint Unicode,
  lock proof direktori atomik — diperbaiki.
- Review Sol CCS putaran kelima 36/100 (10 P2 + 2 P3):
  urutan fokus/clear, fase selection terpisah, Text+
  MultiLine bersamaan, paint order insertBefore, basis
  AutomaticCanvasSize satu sumbu, spacer extent scroll,
  dedupe sinyal computed + kunci constraint, mount
  PlayerGui/Workspace, ack scroll ditolak, lock flock
  kernel, metrik teks codepoint — diperbaiki.
- Review Sol CCS putaran keenam 42/100 (9 P2 + 2 P3):
  ack TextSeq ditolak, ReleaseFocus lama tidak replay,
  kursor codepoint, sinyal computed GUI-saja, constraint
  di pengukuran konten, lock flock stdin — diperbaiki
  sebagian; sisa saat itu: spacer sebelum scroll awal,
  TextBox wrapper anak, proof klik fisik,
  PlaceholderColor3 render.
- Review Dot PR #84 80/100 (3 P2): extent spacer
  dimaterialisasi sebelum scroll/retry + pending retry
  saat ter-clamp extent/tersembunyi (extent
  AutomaticCanvasSize dari konten anak ikut), seq
  authored script terpisah dari seq ack pengguna untuk
  CanvasPosition/Text (reset same-turn sesudah ack
  diterapkan; ack basi/superseded tidak rewind; tulis
  nilai sama menaikkan seq + dirty), dan TextBox wrapper
  div dengan editor native saudara anak GuiObject
  bersarang (label ter-render, MultiLine swap editor
  saja menjaga fokus/nilai/seleksi) — diperbaiki dengan
  4 tes regresi baru (total 25 tes slice17), proof
  gui-advanced 10/10 assertion (wrapper div + input),
  full suite 48 file / 980 tes PASS. Gate merge >=90
  belum terpenuhi sampai review ulang Dot.
- Review Dot PR #84 loop2 89/100 (1 P2): swap MultiLine
  bersamaan reset authored ke teks identik menghidupkan
  lagi draft lokal (kesamaan nilai dibaca "tidak
  berubah" di dua tempat). Nilai sesudah swap kini
  dipilih sekali sebelum refocus: authored segar yang
  berlaku menggugurkan draft + seleksi, authored
  superseded/tanpa authored segar mempertahankan draft,
  snapshot identik diulang tanpa refocus/event baru.
  Tes kombinasi native Luau (handler ack reset identik
  + MultiLine -> snapshot -> DomHud, kontrol negatif
  swap tanpa authored segar + superseded) — total 26
  tes slice17, full suite 48 file / 981 tes PASS,
  `npm run build` PASS. Gate merge >=90 belum terpenuhi
  sampai review ulang Dot.

## Batasan

- `CurrentCamera` tidak terbaca refleksi Lune saat ekspor/
  reimpor save-back (warning jujur di atas); nilai authored
  di bundle tetap dipakai snapshot, fallback Camera
  descendant pertama bila ref hilang.
- `ImageRectOffset/Size` dan `SliceCenter`: dataset +
  aproksimasi offset CSS; compositing piksel sumber persis
  butuh ukuran natural aset yang tidak diketahui sinkron.
  `ImageColor3` tint = filter luminansi, bukan compositing
  per kanal. Gambar scrollbar = dataset + scrollbar CSS,
  bukan render scrollbar Roblox persis.
- ViewportFrame: aproksimasi kotak (Cylinder/Wedge/
  MeshPart dsb. digambar sebagai kotak), Ball poligon
  lingkaran, tanpa tekstur/material/lighting Roblox
  persis, cap 256 part.
- `TextBounds` estimasi (lebar karakter rata-rata), bukan
  shaping font asli. UIScale visual saja.
- Paritas Studio PC (layout persis, scrollbar, viewport
  render) belum diverifikasi; gate PC tetap akhir.
