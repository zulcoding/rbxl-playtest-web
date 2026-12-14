# ADR-0034 — Kontrak metadata gambar MCP v1 + isolasi capture

Status: diterima (Gemini Neon 62/100 Step 1–2, 2026-12-14).

## Konteks

Astra via Codex/9Router menerima image content MCP hanya sebagai
metadata (gambar tidak sampai ke model), dan Gemini menilai skor
RoPlay ter-cap P0 sampai kontrak gambar terkunci + terverifikasi.
Field lama (`bytes`, `contactSheetBytes`, dimensi di `shot`) tidak
cukup untuk client membuktikan mime/dimensi/integritas/provenance.

## Keputusan

- Setiap tool bergambar (`ping_image`, `capture`, `capture_batch`)
  menyertakan `structuredContent.image` schemaVersion 1:
  `mimeType`, `width`, `height`, `byteSize`, `sha256`, `place`,
  `mode`, `camera{position,lookAt,fov}`, `viewport`, `renderMs`,
  `scriptErrorCount`, `buildSha`. Field tak diketahui eksplisit
  `null` (schema stabil), field legacy dipertahankan.
- `capture_batch` juga memberi metadata per shot di `index[].image`;
  metadata contact sheet memakai dimensi sheet nyata
  (1200 × baris×247) dan total scriptErrorCount.
- `imageMetadata()` menghitung sha256/byteSize dari bytes asli dan
  menolak bytes kosong, mime di luar png/webp/jpeg, dimensi tidak
  valid, renderMs negatif, buildSha tidak valid.
  `validateImageMetadata(meta, bytes)` untuk client: schema/mime/
  dimensi salah, byteSize/sha256 tidak cocok = fail loud.
- Fix loop 1 Dot PR#54: mime/dimensi deklarasi dicocokkan ke
  header aktual bytes via `parseImageHeader` — PNG signature +
  IHDR 13 + CRC IHDR, WebP RIFF/WEBP + chunk VP8X/VP8/VP8L +
  ukuran RIFF/chunk tidak melewati bytes, JPEG segmen sampai SOF.
  PNG berlabel WebP (atau sebaliknya), dimensi deklarasi beda
  dari header, header terpotong/rusak, format asing = ditolak.
  Metadata yang keluar memakai mime/dimensi aktual.
- `buildSha` dari opsi service / env `ROPLAY_BUILD_SHA` operator;
  tidak dikarang dari bundle.
- `health` melaporkan `imageContract` + `buildSha`.
- Isolasi/determinisme: tes batch urutan shot dibalik menghasilkan
  hasil per-mode identik (clean-geometry/clean-labels/gameplay-hud),
  default sesudah mode bersih kembali gameplay (no leak).

## Bukti pilot

Pilot 3 TMII (Bali clean-geometry, Sumbar clean-labels, spawn
gameplay-hud) via MCP capture_batch: scriptErrorCount 0 semua,
contact sheet 1200×247, sha256 metadata terverifikasi terhadap
bytes yang diterima. Screenshot diinspeksi visual.

## Batas jujur

- Kontrak ini tidak memperbaiki jalur Codex/9Router yang menurunkan
  image content jadi metadata — itu di luar server MCP. Kontrak
  membuat kegagalan itu terdeteksi (client bisa membuktikan bytes
  yang seharusnya diterima).
- Batch 33 penuh + fault injection (Gemini Step 3) belum di sini.
- Visual parity GPU/Studio tetap gate terpisah.
