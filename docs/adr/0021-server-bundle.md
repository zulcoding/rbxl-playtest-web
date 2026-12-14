# ADR-0021: Server bundle — file source + exporter pra-run (issue #25)

Status: diterima, terimplementasi di branch `feat/server-bundle`.
Keputusan arah: Rizky 2026-12-13 23:30–23:46 WIB ("client + server
yang cukup saja"), elaborasi Gemini Neon di issue #25.

## Konteks

Sebelumnya player memuat bundle lewat `?bundle=<url>` hasil export
manual. Alur yang diinginkan: file source game tinggal di server,
exporter Lune jalan sebelum player main, player fetch bundle
siap-main, file berubah hot-reload. Server simulasi Roblox
(Remote/DataStore server-authoritative) hanya sidecar opsional
bila tes benar-benar butuh — bukan sekarang, bukan multiplayer.

## Keputusan

- Server Node stdlib saja (`tools/server/`, tanpa dependency
  baru): `bundleServer.mjs` + `cli.mjs` (`npm run server`).
- Source dir berisi `<Place>.rbxl`/`.rbxlx`; nama place dari nama
  file. Exporter Lune yang sudah ada (`tools/exporter/export.luau`,
  `--deterministic`) jalan sebagai child process pra-run.
- Bundle disimpan per content hash SHA-256 di
  `<cache>/<Place>/<hash>.json` + pointer `latest.json`, keduanya
  atomic rename dari tmp — pembaca tidak pernah melihat bundle
  setengah tertulis. Hash = ETag; `latest` `no-cache` + 304,
  bundle by-id `immutable`.
- API: `GET /api/health` (publik, minimal),
  `GET /api/bundles/latest?place=`, `GET /api/bundles/<hash>?place=`,
  `POST /api/build/trigger` (single-flight per place),
  `GET /api/events?place=` (SSE `hello`/`bundle`/`build-error`).
- Watcher `fs.watch` source dir, debounce 300ms, rebuild otomatis;
  hash sama = tidak broadcast. Build gagal: latest lama tetap
  dilayani, error disiarkan lewat SSE. Source berubah selagi build
  aktif ditandai per place dan build susulan jalan begitu yang
  aktif selesai (fix loop 1 Dot PR#35) — perubahan tidak hilang
  tertelan single-flight; trigger/latest biasa tetap coalesce.
- Meta latest menyimpan fingerprint hash isi source (diambil
  sebelum exporter jalan). Latest divalidasi terhadap fingerprint
  source sekarang + keberadaan/ukuran file bundle: cache basi
  sesudah restart (source berubah selagi server mati) atau bundle
  hilang -> rebuild, bukan melayani versi lama/404. Rename bundle
  ke cache yang gagal hanya dianggap dedupe bila dest terbukti
  berisi hash yang sama; selain itu error `bundle-store-failed`
  dan pointer latest lama utuh. Respons API membawa
  `Access-Control-Expose-Headers: etag, x-bundle-id` supaya client
  beda origin bisa membaca kedua header (fix loop 2 Dot PR#35).
- Keamanan internal: bind `127.0.0.1` default, token opsional dari
  env `ROPLAY_TOKEN` (Bearer/`x-roplay-token`; query hanya karena
  EventSource tidak bisa header — internal saja), sandbox realpath
  place harus di dalam source dir, timeout exporter 120s (kill),
  batas bundle 64MiB, batas body 16KiB, validasi bundle v1 sebelum
  masuk cache. Static `dist/` disajikan server yang sama
  (traversal-guarded) supaya player same-origin.
- Client: `?place=<Nama>` fetch latest
  (`src/bundle/serverBundle.ts`), `?server=<base>` untuk beda
  origin, SSE bundle baru -> `location.reload()` (state quest
  bersih, seperti Play ulang). `?bundle=` lama tetap menang.
  Hello SSE dibandingkan dengan bundleId ter-fetch: versi yang
  terbit sebelum SSE tersambung/sambung ulang tetap memicu
  reload, ID sama/null diam, ID sama tidak diteruskan dua kali
  (fix loop 1 Dot PR#35).
- Script server game tetap di browser WASM (latensi nol, sederhana).

## Bukti

- Tes `test/server-bundle.test.ts` 13 kasus: health, latest
  pra-run + ETag 304 + by-id immutable + expose-headers CORS
  (200/304/preflight), client fetch, auth 401/Bearer, trigger
  single-flight (3 bersamaan = 1 exporter), traversal ditolak,
  build gagal latest lama utuh, oversize 413, watcher -> rebuild
  -> SSE, subscribe client, source berubah saat build aktif ->
  build susulan latest/SSE versi baru tanpa edit ketiga, hello
  beda ID reload + sama/null diam + tanpa berulang, restart
  source berubah -> rebuild + restart bersih tanpa exporter +
  bundle hilang -> rebuild, rename cache gagal -> 502 latest
  lama utuh + build identik dedupe. Suite 275/275.
- E2E Lune asli: `Mancing.rbxlx` di source dir, server token on,
  latest 401 tanpa token, build 704 instance/8 script
  1.169.346 byte hash `88d3a1cb…`, player `?place=Mancing`
  screenshot headless Chromium: title "Mancing & Warung
  Nusantara", HUD terbaca, scriptErrors=0
  (`~/workspace/roblox/server-bundle/server-mancing.png`).
  Source diubah (newline): watcher rebuild, hash identik
  (deterministic), tidak ada reload sia-sia.

## Batasan jujur

- Belum ada server simulasi (Remote/DataStore server-authoritative
  tetap loopback browser); masuk hanya bila quest butuh, per
  keputusan Rizky.
- Token di query SSE bisa tercatat di log proxy — internal saja,
  jangan expose server ini ke publik tanpa auth yang lebih kuat.
- Watcher non-rekursif (place di root source dir); Rojo build
  otomatis dari source Luau belum disambung — input tetap file
  place hasil Rojo/Studio.
- Cache lama per hash tidak dibersihkan otomatis (disk tumbuh
  per versi bundle; hapus manual `<cache>` aman).
- FPS GPU laptop >=60 masih belum terverifikasi (warisan V1).
