# Save-back S4 (issue #24)

Bundle edit Studio -> file `.rbxl`/`.rbx` terverifikasi
round-trip, file-first dan lokal. Desain: `docs/adr/0026-s4-save-back.md`.
Tanpa auto-publish, tanpa akun/cookie Roblox.

## Pipeline

1. Bundle ditulis jadi proyek Rojo: `default.project.json`,
   `src/<service>.model.json`, `src/scripts/*.luau`,
   `save-back-manifest.json`.
2. `rojo build` -> `build.rbxl`.
3. Lune `apply-scripts.luau`: pasang source script dari file
   `.luau`, kembalikan Name top-level duplikat, buang atribut
   `Rojo_*` tambahan konverter, tulis `.rbxl` binary.
4. Lune exporter reimpor + `compareBundles`: struktur,
   CFrame/Size, script, atribut, tags, target Ref berubah =
   export ditolak, source tidak ditulis.
5. `.rbx` (bila diminta): arsip STORE `manifest.jsonl` +
   `objects/<sha256>` (Place.rbxl + file script), ADR-0011.

## CLI

```sh
ROJO_BIN=/path/to/rojo LUNE_BIN=/path/to/lune \
  node tools/save-back/cli.mjs bundle.json out.rbxl
node tools/save-back/cli.mjs bundle.json out.rbx \
  --project-dir /tmp/proyek-rojo   # pertahankan proyek file-first
```

Laporan round-trip dicetak JSON. Verifikasi gagal = exit 1 +
daftar beda, file output tidak ditulis.

## Server + Studio

Bundle server (`tools/server/`) menyediakan
`POST /api/save-back` (auth token sama): mode `download`
mengembalikan file, mode `save` menulis `<place>.rbxl` ke
source dir secara atomik dengan backup source lama di
`.roplay-backups/`. Di Studio (`?place=<Nama>&studio=1`)
toolbar Edit punya tombol ⬇ .rbxl / ⬇ .rbx / 💾 Save-back.
