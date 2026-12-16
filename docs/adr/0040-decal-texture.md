# ADR-0040: Decal dan Texture lokal di scene

**Status:** Diimplementasikan dan diuji di Node; visual dan paritas Studio PC belum diverifikasi.

## Konteks

Exporter sudah membawa Decal/Texture tetapi renderer hanya menghitungnya sebagai non-rendered. Signage dan pola authored perlu digambar tanpa mengganti siluet part atau mengambil aset dari Roblox/cloud. Referensi `https://threejs.org/docs/llms.txt` dikonsultasikan supervisor 2026-12-16: WebGLRenderer dan impor ES module; rekomendasi versi terbaru tidak mengganti pin persis `three@0.187.0`.

## Keputusan

1. Gunakan plane satu sisi dari basis enam muka SurfaceGui, offset keluar 0,002 stud, dan transform handle part terkini (termasuk rig limb bila tersedia). Material unlit, sRGB, transparan dengan alpha test kecil, depth test aktif, tanpa depth write, ACES atau fog. Grup decal digambar setelah blend dunia, sebelum worldGui; `ZIndex` naik digambar belakangan antar decal, terpisah dari sorter transparansi dunia.
2. Decal stretch dengan ClampToEdge; Texture memakai RepeatWrapping, repeat = ukuran muka / StudsPerTile (default 2 bila tidak valid). Offset UV positif menambah koordinat sampling pada sumbu U/V, dibagi studs per tile; rotasi positif dalam derajat diteruskan sebagai rotasi UV Three.js (radian) sekitar (0,5, 0,5), bukan rotasi plane. Konvensi ini belum divalidasi di Studio PC.
3. Hanya aset manifest lokal non-placeholder yang dapat dimuat. Loader browser memakai fetch same-origin tanpa redirect dan decode ImageBitmap. Cache dasar per URL dan varian per transform UV berbagi gambar; referensi terakhir melepas varian, dan varian terakhir membatalkan/melepas gambar dasar. Reload dan dispose melepas manager sebelum traversal scene.
4. Filter layer, opacity, muka depan dan frustum sebelum memilih maksimal 64 plane terdekat. Load dimulai setelah lolos seleksi, dan pekerjaan pending yang tidak lagi terpilih dibatalkan bila tak direferensikan. Capture `billboards=off/target/on` juga berlaku untuk decal; target cocok pada ID decal atau parent. Jalur ini independen dari `worldGui=dom`. Capture menunggu kandidat terpilih, bukan seluruh manifest.
5. Build memakai pass kedua setelah handle part tersedia. Aset lokal + parent valid dihitung rendered (meski belum terlihat); lainnya nonRendered dengan warning. Kegagalan decode memindahkan instance authored ke nonRendered tepat sekali. Dirty runtime menggabungkan field berdasarkan `changed`; aset runtime yang tidak ada dalam manifest tidak dimuat dan dihitung di counter warning manager, bukan menambah total bundle. `drawCallsApprox` memasukkan estimasi jumlah plane hingga cap, bukan jumlah piksel lolos depth test.

## Batasan

- Muka wedge, bola, atau mesh adalah bounding box; bukan proyeksi mengikuti topologi mesh. Material unlit tidak mengikuti shading/LightInfluence, dan permukaan transparan yang tidak menulis depth tidak dapat diandalkan sebagai penghalang decal.
- Tiling material prosedural world-consistent ditunda: UV skala part harus dirancang bersama atribut instancing dan atlas batching agar tidak merusak reuse material dan jumlah draw call.
- Fixture: jalankan Vite dari root repo, buka `/?bundle=/test/fixtures/decal-texture-bundle.json&capture=1&freecam=1&cam=0,3,-20&look=0,3,0`. Untuk static dist, salin bundle dan PNG ke path relatif yang sama di `dist/test/fixtures/` sebelum serve; gambar menggunakan `/test/fixtures/assets-local/decal-checker.png`.
