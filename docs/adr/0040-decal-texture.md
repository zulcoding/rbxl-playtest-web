# ADR-0040: Decal dan Texture lokal di scene

**Status:** Diimplementasikan dan diuji di Node; visual dan paritas Studio PC belum diverifikasi.

## Konteks

Exporter sudah membawa Decal/Texture tetapi renderer hanya menghitungnya sebagai non-rendered. Signage dan pola authored perlu digambar tanpa mengganti siluet part atau mengambil aset dari Roblox/cloud. Referensi `https://threejs.org/docs/llms.txt` dikonsultasikan supervisor 2026-12-16: WebGLRenderer dan impor ES module; rekomendasi versi terbaru tidak mengganti pin persis `three@0.187.0`.

## Keputusan

1. Gunakan plane satu sisi dari basis enam muka SurfaceGui, offset keluar 0,002 stud, dan transform handle part terkini (termasuk rig limb bila tersedia). Material unlit, sRGB, transparan dengan alpha test kecil, depth test aktif, tanpa depth write, ACES atau fog. Grup decal digambar setelah blend dunia, sebelum worldGui; `ZIndex` naik digambar belakangan antar decal, terpisah dari sorter transparansi dunia.
2. Decal stretch dengan ClampToEdge; Texture memakai RepeatWrapping, repeat = ukuran muka / StudsPerTile (default 2 bila tidak valid). Offset UV positif menambah koordinat sampling pada sumbu U/V, dibagi studs per tile; rotasi positif dalam derajat diteruskan sebagai rotasi UV Three.js (radian) sekitar (0,5, 0,5), bukan rotasi plane. Konvensi ini belum divalidasi di Studio PC.
3. Hanya aset manifest lokal non-placeholder yang dapat dimuat. Loader browser memakai fetch same-origin tanpa redirect dan decode ImageBitmap. Cache dasar per URL dan varian per transform UV berbagi gambar. Varian settled tanpa referensi masuk LRU inaktif (maksimal 32 varian dan 32 MiB estimasi RGBA8); estimasi menghitung bitmap dasar sekali per URL unik di LRU dan satu salinan GPU per varian, masing-masing lebar × tinggi × 4. Gambar tanpa dimensi tetap tunduk pada batas jumlah. Batas ini tidak mencakup set aktif (maksimal 64 plane), yang tidak di-evict. Varian pending tanpa referensi tidak di-cache; eviction varian terakhir melepas atau membatalkan bitmap dasar. Reload/dispose mengosongkan semuanya sebelum traversal scene.
4. Filter layer, opacity, muka depan dan frustum sebelum memilih maksimal 64 plane terdekat. Load dimulai setelah lolos seleksi, dan pekerjaan pending yang tidak lagi terpilih dibatalkan bila tak direferensikan. Capture `billboards=off/target/on` juga berlaku untuk decal; target cocok pada ID decal atau parent. Jalur ini independen dari `worldGui=dom`. Capture menserialisasi transaksi perubahan kamera/layer, tunggu gambar terpilih hingga settle, render, dan pembacaan metadata. `frameNode` memakai antrean yang sama lewat `setCamera`; kegagalan satu shot tidak menghentikan antrean.
5. Build memakai pass kedua setelah handle part tersedia. Bucket authored bersifat live: aset lokal valid, parent BasePart di Workspace, URL belum gagal dimuat, dan instance belum dihancurkan berarti rendered. Layer, frustum, cap dan transparansi penuh hanya memengaruhi visibilitas. Perubahan kondisi memindahkan bucket tanpa mengubah total; warning tercatat pada transisi ke alasan gagal, bukan destroy. Dirty runtime menggabungkan field berdasarkan `changed`, dan validitas diperbarui walau belum ada kamera. Decal runtime baru hanya muncul di statistik manager, bukan total bundle. `drawCallsApprox` memasukkan estimasi jumlah plane hingga cap, bukan jumlah piksel lolos depth test.

## Batasan

- Muka wedge, bola, atau mesh adalah bounding box; bukan proyeksi mengikuti topologi mesh. Material unlit tidak mengikuti shading/LightInfluence, dan permukaan transparan yang tidak menulis depth tidak dapat diandalkan sebagai penghalang decal.
- Tiling material prosedural world-consistent ditunda: UV skala part harus dirancang bersama atribut instancing dan atlas batching agar tidak merusak reuse material dan jumlah draw call.
- Fixture: jalankan Vite dari root repo, buka `/?bundle=/test/fixtures/decal-texture-bundle.json&capture=1&freecam=1&cam=0,3,-20&look=0,3,0`. Untuk static dist, salin bundle dan PNG ke path relatif yang sama di `dist/test/fixtures/` sebelum serve; gambar menggunakan `/test/fixtures/assets-local/decal-checker.png`.
