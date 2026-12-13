# Exporter Lune (T03)

`.rbxl` hasil Rojo → `playtest-bundle.json` (skema v1:
`schemas/playtest-bundle.v1.schema.json`, desain: ADR-0004).

## Pakai

Butuh [Lune](https://lune-org.github.io/docs) 0.11.x di PATH
(terverifikasi 0.11.2; di VM Rizky: `~/workspace/tools/rojo-lune/lune`).

```sh
lune run tools/exporter/export.luau -- path/to/Game.rbxl playtest-bundle.json
lune run tools/exporter/export.luau -- Game.rbxl out.json --deterministic
lune run tools/exporter/export.luau -- Game.rbxl out.json --game-name MyGame --asset-map asset-map.json
```

- `--deterministic`: `meta.exportedAt` dipaku ke epoch; dua run atas
  `.rbxl` yang sama byte-identical (kunci JSON terurut, id stabil).
- `--asset-map`: JSON `{assetId: "assets-local/file"}`. Aset terpetakan
  → `placeholder: false` + `localPath`; sisanya `placeholder: true`
  tanpa `localPath` (aturan keras skema).
- Output ringkasan: jumlah instance/script/aset/warning. Warning
  lengkap ada di `bundle.warnings[]` (`{code, instanceId, detail}`) —
  yang tak ter-encode/cut-list tidak pernah hilang diam-diam.
- Exporter menolak menulis bundle yang gagal validasi semantik
  (id duplikat, siklus/dangling parent, Ref/script target hilang,
  aturan placeholder); error menyebut id bermasalah. Validator TS
  independen: `src/bundle/validateBundle.ts` (yang dijalankan CI).

## Authoring Rojo: pakai CFrame, bukan Position

Reflection Lune tidak bisa membaca `BasePart.Position`, dan project
Rojo yang menulis `Position` kehilangan placement sebagaimana Lune
melihat `.rbxl` (part terbaca di origin). Tulis `CFrame`
(`[x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22]`) di project
Rojo. Exporter mengekspor CFrame apa adanya dan memberi warning
`cframe-position-unverified` per BasePart supaya risikonya terlihat.

## Property yang diekspor

Allowlist eksplisit per grup class di `export.luau` (BasePart,
GuiObject, TextLabel, ProximityPrompt, value objects, Lighting,
dst), hanya nilai non-default kecuali layout-critical
(`CFrame`/`Size`/`Position`/`Text`/`Value` selalu). Menambah
property = menambah allowlist + tes di PR yang sama.

## Importer .rbx (Roblox Archives)

`.rbx` diimpor read-only ke bundle v1 yang sama oleh `tools/rbx-import/`
sesuai spec resmi (create.roblox.com/docs/format/rbx): ZIP STORE + ZIP64,
`manifest.jsonl` (header/package/content) + `objects/<digest>`, place
tertanam sebagai objek `Place.rbxl` yang diekstrak lalu diekspor Lune
seperti `.rbxl` biasa:

```sh
node --experimental-strip-types tools/rbx-import/cli.ts Game.rbx playtest-bundle.json [--deterministic] [--game-name Name] [--lune path]
```

Nilai `digestAlgorithm` di spec masih placeholder; ejaan SHA-256 /
BLAKE3-128 diterima sebagai asumsi terdokumentasi, selain itu fail-loud.
Detail + sisa ketidakpastian: `docs/rbx-archive-format.md`, ADR-0011.
