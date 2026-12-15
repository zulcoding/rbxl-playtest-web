# ADR-0038: Fidelitas objek dan FPS staged capture

**Status:** Diimplementasikan; verifikasi visual dan benchmark perangkat belum dilakukan.

## Konteks

Review Astra untuk Ragunan Zoo mengusulkan peningkatan fidelitas tanpa mengubah bentuk atau siluet. V1–V12 sudah menyediakan material dan tekstur prosedural, pencahayaan, fog V2 yang menyatu dengan horizon, bayangan yang mengikuti avatar, batching spasial/material dan batas DPR. Irisan ini melanjutkan fondasi tersebut, bukan menggantinya.

## Keputusan

- Pertahankan hasil resolver V2 untuk Lighting yang absen atau memakai nilai default Roblox. Gunakan fog authored hanya jika `FogEnd` finite dalam `[10, 10000)`; batasi near ke `[0, far−1]`. Jika ada `FogColor`, gunakan warna linear itu untuk horizon dan hasil pra-ACES untuk `fog.color` agar keduanya tampil sama. `OutdoorAmbient` non-default menggeser warna hemi sky separuh jalan; rasio luminans linear membatasi skala intensitas ke 0,75–1,25.
- `ClockTime` dibungkus 24 jam; 14,5 mempertahankan arah dan intensitas lama persis. Azimut berputar 15° per jam pada sumbu +Y; elevasi mengikuti rasio sinus daylight, dengan lantai 12° dan plafon 89°. Skala intensitas matahari dibatasi 0,35–1,15 dan hemi 0,55–1,1 agar malam tetap terbaca saat QA. Ini bukan model astronomi Roblox. `GlobalShadows=false` mematikan bayangan matahari; snap mengikuti arah dan ukuran map aktual.
- Buat satu PMREM linear dari gradasi langit lokal per load bundle. Intensitas environment = 0,35 × rata-rata kedua skala Roblox yang dibatasi ke 0–2; diffuse dan specular tidak ditangani terpisah. Lepas generator dan scene sementara langsung; lepas render target saat reload/dispose setelah mengosongkan `scene.environment`. Patch batch V12 tetap memakai chunks environment dari `MeshStandardMaterial`. Sesuaikan hanya roughness/metalness tabel material menurut Astra; tint, pola dan effectiveTint V11 tetap.
- Statistik loop hanya mencatat frame yang dirender. `measureFps` merender via rAF tanpa memajukan simulasi; warmup tidak disampel (warmup 0 memakai satu frame baseline). Sampel adalah selang antarrender, bukan GPU timer; persentil diinterpolasi linear. MCP dapat mengaktifkan sampling per shot di dalam deadline capture yang sama.
- Tier `low`/`standard`/`desktop` memiliki cap DPR 1/1,5/2 dan shadow map 512/1024/2048. Capture tanpa tier eksplisit tetap DPR tepat 1; tier eksplisit memakai DPR perangkat yang dibatasi tier. Perubahan tier tidak mengubah geometri, collider, bentuk, atau siluet.

## Konsekuensi dan batas

PMREM menambah biaya saat load dan memori tekstur; tier tinggi meningkatkan biaya piksel dan bayangan. FPS staged mengukur kamera dan viewport tertentu, bukan FPS gameplay; SwiftShader tidak mewakili GPU perangkat pengguna. SurfaceGui/BillboardGui di scene, decal, avatar, verifikasi visual, benchmark perangkat dan gate paritas Studio PC masih di luar irisan ini.
