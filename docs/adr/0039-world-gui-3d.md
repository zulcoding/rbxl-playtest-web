# ADR-0039: BillboardGui dan SurfaceGui di scene Three.js

**Status:** Diimplementasikan dan diuji di Node; keterbacaan screenshot 800×450 dan paritas Studio PC belum diverifikasi.

## Konteks

V8 menempatkan signage dunia sebagai overlay DOM dan memakai ray AABB serta penggeseran rect layar. Itu membantu QA teks, tetapi tidak mempertahankan perspektif muka part dan tidak bisa memakai depth buffer geometri. Capture perlu membaca signage authored tanpa mengubah bentuk part atau simulasi.

## Keputusan

1. Pakai plane `MeshBasicMaterial` bertekstur canvas sRGB pada WebGLRenderer. SurfaceGui mengambil basis muka Roblox dan rotasi part, memakai dimensi fisik muka, offset 0,002 stud, dan hanya tampil dari depan. `CanvasSize` positif menentukan layout jika tidak memakai mode `PixelsPerStud`; jika tidak, layout mengikuti ukuran muka × PPS.
2. BillboardGui memakai rotasi kamera dan posisi adornee dari snapshot GUI, dengan override live part dari bridge. `StudsOffset` mengikuti sumbu kamera, `StudsOffsetWorldSpace` mengikuti sumbu dunia. UDim2 menggabungkan skala stud dan offset piksel berdasarkan depth perspektif dan tinggi viewport CSS. `MaxDistance=0` tidak dibatasi; nilai positif fade di 25% terakhir. `AlwaysOnTop` menonaktifkan depth test dan dirender setelah sign biasa.
3. Layout dasar menggunakan `Size`, `Position`, `AnchorPoint`, `Visible`, dan urutan ZIndex antar saudara. Teks canvas memakai sans-serif lokal, warna/transparansi teks dan latar, wrapping kata dan alignment dasar. Texture dengan layout dan isi sama dibagi sepanjang masih dipakai; perubahan kamera tidak meraster ulang. Canvas diraster dengan cap 512×256 dan anisotropy maksimal 4. ImageLabel hanya memakai path lokal dari manifest (same-origin, tanpa redirect); jika fetch/decode gagal (mis. 503 sementara) gambar tetap transparan untuk shot itu tetapi entry ditandai degraded dan tidak dicache sebagai sukses permanen: `ready()` capture berikutnya meraster ulang, sedangkan `update()` per frame tidak memicu fetch ulang. Capture awal menunggu decode aset lokal sebelum render sign. Entry texture pending yang waiter terakhirnya abort, atau yang gagal, diinvalidasi dari cache (close/dispose/unbind) agar retry meraster ulang — abort raster reject, bukan fallback transparan; entry bersama tetap hidup selama waiter aktif lain menunggunya (refcount, ADR-0040).
4. Per render, filter layer capture ADR-0033, `Enabled`, adornee, jarak, arah muka dan frustum sebelum memilih 32 sign terdekat. Tidak ada pemindahan sign untuk menghindari overlap. Renderer melepas material, geometri, texture dan pekerjaan gambar saat reload/dispose. Tidak ada perubahan ke geometri part, bundle schema, simulasi atau Luau.
5. Default `worldGui=3d` tidak membuat elemen DOM untuk sign. `?worldGui=dom` mempertahankan fallback V8; ScreenGui dan ProximityPrompt tetap DOM di kedua mode. `getState().worldGui` menambah `mode`, `total`, `visible` dan `textures` (counter 3D). `getOverlapReport()` tetap berbentuk `total/visible/moved/overlaps/labels`; mode 3D mengukur rect hasil proyeksi tanpa relayout (`moved=0`), bukan membaca depth buffer.

## Konsekuensi dan batas

- Counter `visible` dan overlap adalah kandidat proyeksi sebelum oklusi piksel. Geometri opaque berpartisipasi dalam depth test; permukaan transparan yang tidak menulis depth mungkin tidak menghalangi sign. Rect proyeksi juga aproksimasi untuk sign yang memotong near plane.
- Isi 3D visual saja; klik TextButton, layout constraints, rich text, font authored, dekorasi kompleks, dan penempatan khusus mukanya pada mesh non-kotak belum ditangani. Fallback DOM tersedia untuk QA layout lama. Offset world-space dan mode sizing dibaca dari bundle jika snapshot lama tidak membawanya; properti yang tidak diekspor tidak bisa direkonstruksi.
- Batas 32 membatasi draw call sign, bukan jumlah texture aktif. Benchmark dan screenshot Ragunan di perangkat target masih perlu dilakukan.
