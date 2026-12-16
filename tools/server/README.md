# RoPlay bundle server (issue #25)

File source game di server, exporter Lune jalan sebelum player
main, bundle siap-main di-cache per hash, player fetch latest,
file berubah hot-reload via SSE. Desain: `docs/adr/0021-server-bundle.md`.

## Jalan

```sh
npm run build   # dist/ disajikan server yang sama
ROPLAY_TOKEN=<token-internal> npm run server -- \
  --source <dir-berisi-Place.rbxl/.rbxlx> \
  --lune /path/to/lune
# buka http://127.0.0.1:8787/?place=<NamaPlace>&token=<token-internal>
```

Opsi: `--cache <dir>` (default `.roplay-cache`), `--port`,
`--host` (default `127.0.0.1`), `--static <dir>|--no-static`,
`--lune/--rojo <path>` (save-back S4), `--build <place>`
(build awal), `--snapshot-dir <dir>` (direktori snapshot
immutable source/exporter/Lune per build; default tmpdir sistem —
arahkan ke mount yang mendukung eksekusi bila TMPDIR
`noexec`, env `ROPLAY_EXPORTER_SNAPSHOT_DIR`), `--no-watch`.

Tiap build membaca byte source sekali, meng-hash byte persis
itu sebagai fingerprint, dan exporter hanya menerima snapshot
immutable byte yang sama (basename dipertahankan) — source
hidup berubah di tengah build tidak menghasilkan bundle yang
fingerprint-nya menunjuk revisi lain. Gagal snapshot = build
gagal, bukan fallback ke source hidup.

Cache latest hanya sah untuk source DAN exporter yang sama:
meta menyimpan fingerprint exporter (isi `export.luau` + versi
+ biner Lune), jadi upgrade exporter me-rebuild sekali walau
source tidak berubah (issue #71). Pin bundleId+source sesi
Studio/save-back tetap melayani revisi asalnya. Rollback ke
server lama yang belum mengenal fingerprint: hapus
`<cache>/<place>/latest.json` (bundle + meta revisi jangan
dibuang, pin Studio/save-back membutuhkannya) supaya latest
dibangun ulang oleh exporter hasil rollback.

Tanpa `ROPLAY_TOKEN` API terbuka — hanya loopback/internal
tepercaya. Jangan expose ke publik.

## API

- `GET /api/health` — publik, daftar place.
- `GET /api/bundles/latest?place=X` — bundle terbaru (build
  pra-run bila belum ada), ETag = hash, `If-None-Match` -> 304.
  Header `x-bundle-id` + `x-source-sha256` (SHA file source asal).
- `GET /api/bundles/<sha256>?place=X` — bundle per hash, immutable
  (header yang sama dari meta per bundleId di cache).
- `POST /api/build/trigger` `{"place":"X"}` — rebuild single-flight.
- `GET /api/events?place=X` — SSE `hello`/`bundle`/`build-error`.
- `POST /api/save-back` `{"place":"X","format":"rbxl|rbx",
  "mode":"download|save","bundle":{...},
  "expectedBundleId":"<sha256>","expectedSourceSha256":"<sha256>"}`
  — S4: `download` rekonstruksi bundle Rojo+Lune (warning
  lossy); `save` (hanya rbxl, revisi sesi wajib) menerapkan diff
  bundle asli->edit ke place ASLI via Lune (data di luar bundle
  utuh), verifikasi round-trip, SHA source dicek sebelum
  pipeline + tepat sebelum rename (berubah = 409), menulis
  `<place>.rbxl` atomik, source lama di-backup ke
  `.roplay-backups/`. Tanpa auto-publish.

Auth API: `Authorization: Bearer <token>` atau
`x-roplay-token: <token>` (SSE: `?token=` karena EventSource
tidak bisa header).
