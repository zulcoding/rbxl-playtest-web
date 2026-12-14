# ADR-0024 — S2 gizmo transform + editor layout UI

Status: diterima (issue #22). Lanjutan S1 (ADR-0023); script
editor tetap S3, save-back S4.

## Keputusan

- Gizmo memakai `TransformControls` resmi three@0.187.0
  (pin repo, llms.txt dirujuk sebelum menulis kode Three).
  Toolbar Edit: Move/Rotate/Scale (shortcut 1/2/3), Snap
  toggle (G) default translasi 1 stud, rotasi 15°, skala
  0,5 stud; `?gizmo=rotate|scale` + `?snap=0` untuk
  agent/screenshot deterministik.
- TransformControls menempel ke proxy Object3D di scene graph
  (handle part instanced tidak ada di scene), proxy scale =
  Size part sehingga mode scale membaca ukuran baru langsung.
  Highlight seleksi = edges box cyan mengikuti proxy.
  Translate di ruang world, rotate/scale ruang local.
- Klik part di scene memilihnya (raycast; InstancedMesh
  dipetakan balik slot -> instanceId lewat
  `userData.instanceIds`), klik kosong membatalkan seleksi,
  drag orbit kamera tetap jalan, drag gizmo tidak mengorbit.
- Math murni `src/studio/gizmo.ts`: CFrame row-major <->
  quaternion ternormalisasi (matriks ortonormal, tanpa drift
  bentuk), snap posisi/ukuran deterministik, ukuran minimum
  0,05 stud (skala tidak bisa membalik/menolkan part).
  Snap diterapkan di model (`applyTransform`), jadi bundle,
  scene, dan collider selalu memegang nilai yang sama.
- Drag = satu transaksi undo (`beginTransaction`/
  `endTransaction` di edit model): checkpoint sekali di awal
  drag gizmo/UI, satu Ctrl+Z kembali ke sebelum drag.
- Selama drag gizmo scene + collider disinkron live tanpa
  rebuild (`syncStudioTransform`: dirty entry yang sama
  seperti bridge Luau — slot instanced ditulis — dan collider
  part itu diganti dari bundle edit terkini). Collider tidak
  basi, bentuk/siluet part tidak berubah, hanya
  posisi/rotasi/ukuran yang memang diedit.
- Editor layout UI (`src/studio/StudioGuiEditor.ts`): kotak
  ScreenGui dari bundle Edit dirender DOM di atas canvas
  (DomHud Luau tidak tampil di Edit karena script tidak
  jalan). Drag kotak = move, handle kanan-bawah = resize,
  snap 4px (ikut toggle Snap), teks selalu textContent,
  GuiObject Visible=false tampil pudar bergaris putus.
  Drag menulis Position/Size UDim2 lewat model: komponen
  scale tidak pernah berubah, offset saja; resize
  mengompensasi AnchorPoint supaya tepi kiri-atas tidak
  meloncat; ukuran minimum 8px bila scale 0. Kotak UI di
  atas panel Explorer/Properties (posisi authored memang di
  tepi layar), toolbar Studio tetap paling atas.

## Konsekuensi / batas jujur

- Gizmo hanya untuk part ber-CFrame+Size (Part/Wedge/Truss/
  MeshPart/Spawn/dll); Model/Folder/GUI tidak digizmo —
  pindah Model lewat Properties anaknya (multi-seleksi
  menyusul bila dibutuhkan).
- Editor UI tidak menerapkan UIListLayout/UIGridLayout/
  UIScale/UICorner persis runtime; kotak mengikuti
  Position/Size/AnchorPoint authored. Layout modifier
  tetap terlihat di Explorer/Properties.
- Klik pertama kotak UI yang belum terpilih memilihnya;
  drag berikutnya menggeser (render ulang seleksi mengganti
  elemen di tengah pointer).
- Screenshot gate SpikeGame 1280x720: CoinPad terpilih
  dengan gizmo Move + highlight, mode Rotate via keyboard,
  ScoreLabel terpilih outline+handle sesudah drag CDP asli
  +40/+24px (Position 16,16 -> 56,40 persis, snap 4px).
  Tes 307/307. FPS GPU laptop ≥60 masih belum terverifikasi.

## Fix loop 1 (Dot PR#38, 82/100)

- Snap mode-aware: translate hanya posisi, rotate hanya
  rotasi, scale hanya ukuran; properti lain disalin persis
  dari transform sebelum drag dan tidak ditulis ulang
  (translate/rotate menulis CFrame saja, scale Size saja).
  Memindah part berukuran authored 4,2x0,3x2,7 tidak lagi
  mengubah dimensinya jadi kelipatan snap.
- Transaksi drag berpemilik (`begin/end/cancelTransaction
  (owner)`): drag kedua ditolak, hanya owner yang bisa
  commit/cancel; undo/redo/hapus/duplikat/rename/property/
  seleksi/buat instance ditolak selama drag (model + tombol
  shell nonaktif + shortcut keyboard diblokir, Escape =
  cancel gizmo). Checkpoint undo ditulis saat commit hanya
  bila bundle berubah — drag tanpa perubahan tidak menambah
  undo / menghapus redo. Cancel (pointercancel/
  lostpointercapture, yang tidak ditangani TransformControls
  three@0.187) mengembalikan bundle+seleksi persis sebelum
  drag; id+mode gizmo dipaku saat drag mulai, render editor
  UI ditunda selama drag supaya elemen tidak diganti DOM.
- Proxy gizmo + highlight disinkron ke transform
  ternormalisasi model di setiap `syncStudioTransform`:
  skala drag melewati nol tidak lagi meninggalkan proxy
  negatif/mirror yang beda dari part+collider selama drag.
  Tes 308/308.

## Fix loop 2 (Dot PR#38, 89/100)

- Kepemilikan pointer drag editor UI (`GuiPointerDrag` di
  `gizmo.ts`): sesi drag memaku `pointerId` pointer yang
  memulai; handler pointermove/pointerup/pointercancel/
  lostpointercapture memvalidasi ID itu — event pointer lain
  (sentuhan kedua) selalu diabaikan, tidak memutasi layout
  dan tidak commit/cancel transaksi pemilik. Pointerdown
  kedua selama drag aktif juga ditolak sebelum seleksi.
- `setPointerCapture` dipanggil sesudah handler terpasang
  dalam try/catch: capture gagal = abort sesi + finish
  cancel (rollback transaksi model + kotak kembali), tepat
  sekali; sesi yang sudah commit/cancel tidak bisa dihidupkan
  lagi oleh event berikutnya.
- Tes regresi dua pointer simultan mengikat sesi ke transaksi
  model asli: pointer 2 tidak mengakhiri transaksi, pemilik
  commit normal. Tes 309/309.
