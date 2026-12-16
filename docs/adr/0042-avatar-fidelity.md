# ADR-0042: Fidelitas avatar R6 dengan aset lokal

**Status:** Diimplementasikan dan diuji di Node; orientasi piksel dan paritas Studio PC belum diverifikasi.

## Konteks

Rig prosedural V6 mempertahankan badan enam kotak (72 segitiga), tetapi belum memakai pakaian klasik, wajah authored, atau geometri Handle aksesori. Three.js tetap `0.187.0` dengan WebGLRenderer dan ES module.

## Keputusan

1. Template 585×559 memakai koordinat piksel origin kiri-atas. Torso: atas (231,8), kanan (165,74), depan (231,74), kiri (361,74), belakang (427,74), bawah (231,204). Grup kanan lengan/kaki mulai x=19, grup kiri x=308; muka tegak 64×128 pada y=355, cap 64×64 pada y=289/485. UV V dibalik terhadap baris gambar; loader ImageBitmap melakukan flipY. R6 menghadap −Z, kiri avatar −X; UV muka depan dipetakan supaya kiri template jatuh di kiri avatar. Shader mengomposit alpha pakaian di atas BodyColors tanpa membuat anggota transparan, dengan Shirt di atas Pants pada torso. Graphic memakai plane dua segitiga di depan dada.
2. Wajah default adalah gambar prosedural 64×64, bukan aset Roblox. Decal depan Head dimuat dari manifest lokal dan diserahkan ke renderer decal; bila tidak tersedia atau gagal, wajah prosedural tetap dipakai. Loader menolak lintas origin dan redirect. Job awal pakaian, wajah dan mesh ikut `ready`; hasil terlambat dibuang bila rig sudah dilepas.
3. Handle menempel pivot Head atau Torso menurut nama Attachment, lalu AccessoryType, lalu tinggi Handle relatif Torso (tanpa CFrame: Head). Offset authored dalam stud dan rotasi dihitung relatif target; offset dibatasi ±4 stud per sumbu. Handle Part berupa kotak berukuran authored; MeshPart lokal memakai loader, fitting dan batas segitiga scene. SpecialMesh memakai kotak dengan warning. Dirty Color, Transparency, dan Size memperbarui Handle; CFrame Handle tidak menimpa posisi attach authored. Runtime Handle baru memakai kotak bila parent Accessory sudah masuk registry NPC.
4. Blob player memakai tinggi support controller, tanpa mengikuti bob pose; NPC memakai kaki rig karena tidak punya probe ground controller. Tier low/off tidak menggambar blob; standard memakai 64px/opacity 0,45 dan desktop 128px/0,50. Plane 2,6×2,6 stud memakai profil alpha radial `max(0, 1−d²)^0,8` agar bayangan tidak hanya terkonsentrasi di bawah kaki. Blob transparan tanpa depth write digambar sebelum grup decal dan tetap saat fade kamera player. Graphic ikut fade. Extents badan tidak memasukkan tambahan; hitungan segitiga memasukkannya.
5. Bucket authored memasukkan Shirt/Pants/Graphic dan Accessory/Handle model R6. Job asynchronous menentukan rendered atau fallback; total kembali lengkap setelah `ready`. Instance runtime tidak menambah total bundle. Exporter, DataModel dan save-back mengenali template, graphic, BodyColors dan AccessoryType; default BrickColor kaki 37 memakai padanan tabel repo `#4b974b`.

## Batasan dan fixture

- R15, pakaian bundle untuk avatar player, perubahan BodyColors runtime sebagai objek, dan attachment mesh runtime penuh belum didukung. Dirty warna anggota tetap memperbarui warna dasar shader pakaian. Face decal runtime memakai jalur overlay decal; tidak membuat aturan pemilihan wajah default baru. Dirty player Character tetap terpisah dari rig lokal.
- Jalankan Vite dari root dan buka `/?bundle=/test/fixtures/avatar-fidelity-bundle.json&capture=1&freecam=1&cam=0,4,-14&look=0,2.6,0`. PNG supervisor dan `star.obj` dilayani dari `/test/fixtures/assets-local/`. Untuk static `dist`, salin bundle dan aset ke path relatif yang sama.
