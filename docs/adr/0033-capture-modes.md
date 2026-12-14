# ADR-0033: Layer capture per shot untuk player dan MCP

Status: implementasi lokal, pilot tiga sudut TMII; batch 33 HOLD.
Nomor sesudah merge main: V11 ADR-0030, V12 ADR-0031, MCP ADR-0032, capture ADR-0033.

## Konteks

Gemini Neon 74/100: `capture=1` tidak memisahkan bentuk bangunan dari
HUD dan teks. Satu root DOM memuat ScreenGui serta label dunia. TMII
memiliki 211 SurfaceGui, bukan BillboardGui authored. Menyembunyikan
seluruh root juga menghilangkan identitas anjungan. Sebaliknya, filter
setelah layout menyisakan obstacle dan kuota label dari tetangga.

## Keputusan

- Pisahkan freeze (`capture=1`), kamera (`freecam`, `setCamera`,
  `frameNode`) dan layer. `clean-geometry` mematikan empat layer;
  `clean-labels` hanya menampilkan label dunia; `gameplay-hud`
  mengaktifkan semuanya. `hud`, `prompts`, `avatar`, `billboards`
  eksplisit mengalahkan preset. Tanpa mode tetap seperti sebelumnya,
  termasuk prompt yang dulu tidak diproyeksikan pada loop frozen.
  Kontrak URL/MCP dan contoh ada di `tools/mcp/README.md`.
- Filter `billboards=target` mengikuti `parentId` bundle mulai dari
  `targetPath` atau root `frameNode`. Cocokkan ID GUI atau part
  Adornee (termasuk GUI runtime), sebelum seleksi V8. Target tidak
  valid bukan fallback semua label: error dataset untuk URL, exception
  untuk API, error tool untuk MCP. Subtree berdasarkan bundle, bukan
  ancestry dinamis baru dari script. Tidak mengubah jarak/occlusion.
- Mask ScreenGui bertahan saat reconcile; elemen tersembunyi tidak
  menjadi obstacle. Proyeksikan prompt lalu label dengan dt=0 saat
  frozen, termasuk setelah snapshot pertama yang ditunggu sebelum
  ready. Mask avatar hanya memengaruhi grup lokal di renderer, terpisah
  dari fade kamera; controller, collider, NPC dan Luau tetap utuh.
- MCP mengirim semua layer efektif pada tiap shot di dalam lock place,
  tidak mewarisi shot sebelumnya. Envelope `place`/`hiRes` dipisahkan
  sebelum validasi shot. Boolean billboard lama tetap berlaku. Indeks
  batch dan state player menyertakan layer efektif. Tidak ada tool baru.
- Fix loop 1 Dot PR #53: identity target ID persis menang atas nama,
  nama duplikat ambigu ditolak (player, frameNode, MCP). Target di
  dalam Billboard/SurfaceGui membawa root GUI ancestor. Kamera+lookAt
  eksplisit tidak menuntut bounds (target ScreenGui sah, bounds null);
  satu sisi kosong diisi bounds subtree, Adornee Ref, atau ancestor
  berposisi terdekat. Opsi shot undefined tidak menghapus opsi URL.
- Pertahankan deadline dan poll non-fatal PR #52. Pada base sebelum
  perbaikan tersebut, satu poll 5 detik yang lambat saat SwiftShader
  sibuk menutup socket meskipun deadline cold boot belum habis.

## Konsekuensi

`clean-labels` masih dapat menampilkan tetangga; gunakan `target` untuk
isolasi. Label yang lolos tidak menjamin teks terbaca atau bebas dari
objek lain. Overlap hanya mengukur label dunia, bukan seluruh HUD.
Hasil pilot lokal bukan sertifikasi Studio PC, latensi GPU atau izin
menjalankan batch 33. Tidak ada perubahan aset, shape, atau publish.
