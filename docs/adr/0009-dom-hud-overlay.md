# ADR-0009 — HUD DOM overlay (ScreenGui + label proyeksi)

Status: diterima (T09, PR #9). Branch `feat/t09-dom-hud`.

## Konteks

T08 menghubungkan mutasi Luau ke Three + AABB dan Remote
server<->client, tetapi GUI belum dirender: label skor SpikeGame
hanya terbaca sebagai teks panel host. Gate T09 (Gemini): ScreenGui
DOM Frame/TextLabel/TextButton/ImageLabel (aset lokal/placeholder),
UDim2 scale+offset, AnchorPoint, Visible, ZIndex/DisplayOrder,
UICorner, UIStroke, UIPadding, UIListLayout/UIGridLayout dasar,
sinkron reaktif dari mutasi Instance client + TweenService T08;
BillboardGui/SurfaceGui sebagai label HTML proyeksi mengikuti
kamera, tersembunyi di belakang kamera / melebihi MaxDistance;
klik TextButton sampai MouseButton1Click/Activated di Luau client
tanpa memutar orbit kamera; bukti E2E skor 0->10 lewat RemoteEvent
di screenshot desktop + mobile; cleanup DOM bersih saat
Destroy/reset sesi. Risiko yang dijaga: XSS dari teks Luau,
konflik pointer HUD vs orbit/touch, matematika UDim2+AnchorPoint
di bawah layout, isolasi DisplayOrder/ZIndex/Visible/Enabled,
flip label belakang kamera, orphan DOM, fallback ImageLabel.

## Keputusan

1. **PlayerGui + clone StarterGui (semantik Roblox)** di bootstrap
   client: isi StarterGui di-clone ke `PlayerGui` milik LocalPlayer
   saat konteks dibuat; LocalScript bundle di dalam StarterGui
   jalan dari clone (`script.Parent` = ScreenGui clone), bukan dari
   StarterGui — label StarterGui asli tidak berubah. ScreenGui
   `ResetOnSpawn=true` di-clone ulang tiap respawn dan
   LocalScript-nya jalan lagi — termasuk clone yang sudah
   di-Destroy sebelum respawn (P2 Dot PR#9, tepat sekali);
   `ResetOnSpawn=false` bertahan.
   Konteks server punya PlayerGui kosong, tidak dirender host.
2. **Snapshot GUI client + dirty flag**, bukan stream per-property:
   mutasi property/ancestry/Destroy class GUI masuk dirty queue
   yang sama dengan world bridge (entry membawa `gui: true`);
   WorldBridge memanggil `onGuiDirty` sesudah flush bila ada dirty
   GUI client ATAU part berubah CFrame/Size/ancestry/destroy
   (B1 Dot PR#9: label tidak basi saat part bergerak tanpa mutasi
   GUI). Bridge juga memelihara `guiWorldOverrides` dari dirty
   server+client — snapshot client tidak melihat gerakan part
   server, jadi posisi/ukuran/rotasi + `inWorkspace` live
   ditimpakan DomHud saat refresh; part keluar Workspace/destroyed
   menyembunyikan labelnya. Merge override (dan proxy Three)
   per-property dari daftar `changed` entry dirty (loop 2 Dot
   PR#9): hanya CFrame/Size/Parent yang benar-benar ditulis
   konteks asal yang menimpa — Color client saja membawa nilai
   basi konteks client dan tidak menghidupkan label yang server
   jauhkan/pindahkan ke storage/destroy; destroy tidak pernah
   dibatalkan entry client berikutnya. Host mengambil
   `guiSnapshot()` (pohon ScreenGui PlayerGui + Billboard/Surface
   yang GUI-nya descendant Workspace/PlayerGui — B2 Dot PR#9:
   GUI di storage/StarterGui/server-only/unparented tidak
   dirender; part target di storage tetap mengirim node dengan
   `adorneeInWorkspace=false` yang disembunyikan DomHud, supaya
   gerakan server saja target ReplicatedStorage -> Workspace bisa
   menghidupkan label lewat override dan kembali menyembunyikan;
   props berskema ter-encode plain JSON, adornee
   posisi/ukuran/rotasi) lalu DomHud reconcile elemen per instance
   id. Snapshot kecil untuk skala internal; reconcile menangani
   reparent, Destroy, reset, dan hasil Tween tiap frame dengan
   satu jalur. Entry GUI tidak pernah jadi box proxy Three.
3. **DomHud** (`src/gui/DomHud.ts`): elemen dipakai ulang per id,
   yang hilang dari snapshot dicabut (tidak ada orphan), `dispose()`
   membersihkan sesi. Layout piksel dihitung eksplisit:
   UDim2 scale+offset terhadap kotak parent, dikurangi
   AnchorPoint*ukuran; UIPadding meng-inset kotak konten;
   UIListLayout (FillDirection, Padding, alignment, SortOrder
   LayoutOrder/Name) dan UIGridLayout (CellSize/CellPadding,
   FillDirection, FillDirectionMaxCells) memosisikan anak
   menggantikan Position. DisplayOrder mengurutkan ScreenGui,
   ZIndex di dalam gui, Visible/Enabled menyembunyikan. UICorner =
   border-radius, UIStroke = border (menang atas BorderSizePixel),
   Background/Text transparency = alpha rgba, TextScaled =
   aproksimasi fit, Rotation = transform rotate.
4. **Keamanan teks/aset**: teks Luau selalu `textContent`, tidak
   pernah innerHTML — markup dari script game tidak diparse.
   ImageLabel hanya memuat URL lokal dari resolver host;
   `rbxassetid://` cloud tidak pernah di-fetch (cut list), diganti
   placeholder gradien deterministik dari hash id+image dengan
   label teks. ScaleType Fit/Crop/Tile/Stretch dipetakan ke
   background-size/repeat.
5. **Pointer**: overlay `pointer-events:none`; hanya tombol dan
   GuiObject `Active` yang `pointer-events:auto` +
   stopPropagation pointerdown/click, jadi drag orbit di area HUD
   non-tombol tembus ke canvas dan klik tombol tidak memutar
   kamera. Klik host -> dispatch `fireGuiClick` -> sinyal Luau
   urutan Roblox MouseButton1Down -> Up -> Click -> Activated
   (TextButton/ImageButton saja, id lain ditolak bersih).
6. **Billboard/Surface proyeksi HTML**: posisi layar dari
   proyeksi kamera Three tiap frame (`updateProjection`), jangkar
   adornee + StudsOffset (Billboard) atau pusat muka Face
   (Surface, aproksimasi label sederhana sesuai kontrak).
   Tersembunyi bila Enabled=false, tanpa adornee BasePart, di
   belakang kamera (tidak flip), atau jarak > MaxDistance
   (0 = tak terbatas). AlwaysOnTop menaikkan z-index di bawah
   ScreenGui.

## Bukti gate

- 140/140 tests (19 di `test/gui-hud.test.ts`): layout murni
  UDim2/AnchorPoint, DisplayOrder/ZIndex/Visible/Enabled/
  corner/stroke, XSS textContent, list/grid/padding, placeholder
  vs aset lokal, proyeksi depan/belakang/MaxDistance, cleanup
  Destroy/dispose, E2E SpikeGame Skor 0->10 DOM, klik DOM ->
  Down/Up/Click/Activated Luau, tween Position/BackgroundColor3
  reaktif, ResetOnSpawn clone ulang vs bertahan, snapshot
  Billboard/Surface + adornee. Tes T08 E2E diperbarui: label
  StarterGui asli tetap "Skor: 0", clone PlayerGui "Skor: 10".
  Fix loop 1 Dot 86: B1 kamera diam + part server menjauh
  melewati MaxDistance tanpa mutasi GUI -> label sembunyi,
  kembali -> tampil; B2 Model Billboard/Surface di
  ReplicatedStorage -> Workspace -> storage = hide-show-hide;
  P2 ResetOnSpawn di-Destroy sebelum respawn -> clone baru +
  LocalScript tepat sekali. Fix loop 2 Dot 88 (cross-context):
  kamera diam MaxDistance 20, server memindah Sign ke z=-100 lalu
  client hanya mengubah Color -> label tetap sembunyi (override
  posisi server utuh), sama untuk server ke ReplicatedStorage dan
  destroy server; BillboardGui PlayerGui dengan Adornee part
  bundle di ReplicatedStorage hide -> server saja memindah target
  ke Workspace = tampil -> kembali storage = sembunyi, lewat
  WorldBridge -> DOM.
- Screenshot Chromium headless (SwiftShader, bukan klaim GPU):
  desktop 1280x800 dan mobile 390x844 — label "Skor: 10", tombol
  "Klik +1", placeholder ImageLabel, billboard "CoinPad" terbaca;
  klik mouse nyata via CDP mengubah label jadi "Klik: 1"
  (terverifikasi di DOM sebelum screenshot mobile).

## Keterbatasan jujur

- GUI yang dibuat runtime di konteks **server** tidak tereplikasi
  ke client (Remote satu-satunya jalur antar konteks, ADR-0008);
  yang dirender = GUI bundle (ada di kedua tree) + GUI client.
  Replikasi GUI server = di luar scope v1, audit T11 menilai.
- TextBox dirender sebagai teks statis (tidak editable), RichText
  tidak diparse (teks polos), AutomaticSize/TextScaled aproksimasi,
  UIStroke ApplyStrokeMode dan UIGridLayout StartCorner belum
  berpengaruh visual, ScrollingFrame tanpa scroll sungguhan.
- SurfaceGui = label HTML menghadap kamera di pusat muka, bukan
  permukaan 3D terdistorsi perspektif; Billboard Size scale =
  fraksi viewport, bukan ukuran studs dunia.
- MouseEnter/MouseLeave dan input touch khusus GUI belum ada;
  klik touch bekerja lewat click browser standar.
- Snapshot penuh tiap dirty GUI: cukup untuk HUD internal;
  bila audit T11 menemukan GUI sangat besar/berubah tiap frame,
  pindah ke dirty per-property lewat ADR baru.
