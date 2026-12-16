# ADR-0041: Tiling material per stud dan decal lit

**Status:** Diimplementasikan, diuji di Node, dan diverifikasi piksel fixture SwiftShader (sebelum/sesudah + decal siang/malam); paritas Studio PC belum dilakukan.

## Konteks

Material prosedural sebelumnya memakai UV 0–1 per muka dengan repeat pola tetap. Part luas meregangkan pola. Decal ADR-0040 juga belum menerima pencahayaan scene. Perubahan ini tidak mengganti geometri, tint authored atau pengelompokan batch. Three.js tetap `0.187.0` dengan WebGLRenderer dan ES module.

## Keputusan

1. Panjang tile awal: Wood 4, Grass 6, Concrete 8, Brick 4, WoodPlanks 6 stud; material berpola lainnya memakai nilai awal 2–8 stud di `src/render/tiling.ts` (kain lebih rapat, batu besar lebih renggang). Repeat prosedural V12 adalah jumlah sub-tile per tile UV; tekstur shared tidak dimutasi. Ambang efektif shader adalah panjang tile literal × repeat. Total per sumbu = max(repeat legacy, dimensi / panjang tile literal), jadi Brick 24×12 menghasilkan 6×3 dan Grass 24×24 menghasilkan 4×4. Untuk Concrete 16×8, minimum repeat legacy 2 tetap berlaku pada kedua sumbu (2×2).
2. Box memilih dua dimensi berdasarkan normal lokal dominan; wedge/corner wedge memakai proyeksi XZ; cylinder pada sumbu X menggunakan dimensi YZ untuk cap dan keliling × panjang untuk sisi. Batch opaque membawa ukuran dan kode mode/panjang tile dalam satu vec4 per instance. Batch transparan merged menghitung vec2 per vertex dari normal template lokal, bukan dari normal yang sudah terotasi. Atlas memakai RepeatWrapping langsung; `fract` dibuang agar derivatif mip tetap kontinu di batas repeat.
3. Mesh individu memakai uniform ukuran/mode per material, termasuk setelah promosi dan resize. Material tint pengganti pada mesh lokal di-clone dan dipasang ulang dengan panjang tile 0 sehingga UV authored dan repeat lama tetap berlaku. Three r187 tidak menyalin `onBeforeCompile` saat clone dan menyalin `userData` sebagai JSON. Rig/avatar tanpa pola prosedural tidak berubah.
4. Decal memakai MeshStandardMaterial (roughness 1, metalness 0), tone mapping dan fog scene, menerima tetapi tidak memancarkan bayangan. Alpha, tint, ZIndex, capture dan cache tidak berubah. LightInfluence bukan properti Decal/Texture: allowlist exporter, default DataModel dan save-back tidak membawanya. Field asing diabaikan; decal selalu mengikuti lighting scene. WorldGui signage tetap unlit (ADR-0039).
5. Capture state melaporkan `worldGui.degraded` untuk sign yang terakhir terpilih dalam cap dan masih memakai tekstur fallback; retry sukses menghapus hitungan tersebut.

## Batasan dan fixture

- Skala minimum 1 membuat tiling di bawah panjang tile tidak strictly world-consistent. Ball/truss memakai pendekatan box; pemetaan cap cylinder dan orientasinya mengikuti UV proxy. Tidak ada klaim paritas Studio PC; validasi piksel hanya fixture SwiftShader supervisor, bukan GPU asli.
- Jalankan Vite dari root repo dan buka `/?bundle=/test/fixtures/material-tiling-bundle.json&capture=1&freecam=1&cam=27,20,-85&look=27,4,0`. Fixture memuat Lighting `ClockTime=12`; ubah ke `0` untuk pembanding malam. Untuk static dist, salin bundle dan `test/fixtures/assets-local/decal-checker.png` ke path relatif yang sama di `dist/`.
