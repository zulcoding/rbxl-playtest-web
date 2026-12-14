# ADR-0026 — S4 save-back file-first & export .rbxl/.rbx

Status: diterima (issue #24). Penutup milestone studio S1–S4
(ADR-0023/0024/0025). Ini jalur save-back yang masuk lewat ADR +
approval milestone Rizky; player tetap read-only, tanpa
auto-publish, tanpa kode GPL (rustudio tidak dipakai), tanpa
cookie/akun Roblox.

## Keputusan

- Serialisasi file-first: bundle edit Studio ditulis jadi proyek
  Rojo di disk — `default.project.json`, satu `.model.json` per
  service top-level, satu file `.luau` per script, dan
  `save-back-manifest.json` (`tools/save-back/rojoProject.mjs`).
  `.model.json` dipilih karena `Children` adalah array: nama
  sibling duplikat (ribuan "Part" di Desa, service internal
  Studio `FilteredSelection` x4 di top-level) utuh. Nama
  top-level duplikat memakai kunci proyek unik sementara dan
  Lune mengembalikan Name asli sesudah build
  (`manifest.renames`).
- Format nilai Rojo 7.7.1 terverifikasi eksperimen, bukan
  tebakan: Enum = string member; UDim/UDim2/BrickColor/
  NumberRange = wrapper typed; Vector3/Vector2/Color3/CFrame =
  array; Attributes = map variant (`{Float64: 10}`); Tags =
  `Properties.Tags`. Ref memakai konvensi Rojo
  `Rojo_Target_<Prop>` -> `Rojo_Id` target; atribut Rojo_* yang
  ditambah konverter dicatat di manifest dan dibuang lagi oleh
  Lune, atribut Rojo_* asli game tidak disentuh.
- Pipeline lokal Rojo+Lune (`tools/save-back/saveBack.mjs`):
  `rojo build` -> Lune `apply-scripts.luau` memasang source
  script dari file `.luau` (file script = sumber kebenaran,
  model.json placeholder), rename top-level, strip atribut
  tambahan, `serializePlace(game, false)` binary -> Lune
  exporter reimpor -> `compareBundles` verifikasi round-trip.
  `.rbx` = arsip STORE deterministik (manifest.jsonl +
  objects/<sha256> Place.rbxl + file script) sesuai
  ADR-0011; digestAlgorithm `sha256` tetap asumsi
  terdokumentasi spesifikasi, importer kita memverifikasinya.
- Gate round-trip: struktur/nama/kelas, CFrame/Size/Position/
  Text/Value, source script, atribut, tags, dan target Ref
  (jalur struktural, bukan id) yang berubah/hilang = error,
  export ditolak dan source tidak ditulis. Property
  non-inti yang hilang/muncul konsisten exporter
  non-default-only = warning laporan, bukan diam. Nilai tak
  ter-encode (atribut Ref/Enum, $type tak dikenal) = gagal
  jelas sebelum build.
- Server: `POST /api/save-back` (auth token yang sama) mode
  `download` (.rbxl/.rbx ke browser) dan mode `save`
  (save-back file-first: `<place>.rbxl` atomik tmp+rename ke
  source dir, source lama di-backup ke `.roplay-backups/`,
  `.rbxlx` lama dipindah jadi backup sesudah .rbxl terpasang;
  watcher lalu rebuild + SSE seperti edit file biasa).
  Toolbar Studio Edit: tombol ⬇ .rbxl / ⬇ .rbx / 💾 Save-back,
  aktif hanya bundle server (`?place=`), guard drag + flush
  draft script yang sama dengan Play, konfirmasi eksplisit
  sebelum save. CLI lokal: `tools/save-back/cli.mjs`.
- Exporter Lune: allowlist ditambah PointLight/SpotLight/
  SurfaceLight/BillboardGui/SurfaceGui supaya properti inti
  itu ikut round-trip; angka non-finite (BillboardGui
  MaxDistance = inf) di-omit + warning, bukan menggagalkan
  ekspor.

## Bukti

- SpikeGame edit (pindah CoinPad + edit script + part baru)
  export .rbxl/.rbx terverifikasi, .rbx diimpor lagi importer
  ADR-0011 (20 instance, 2 script).
- Game asli: Mancing 704 instance/8 script dan Kebun 458/6
  round-trip bersih tanpa warning; Desa gate26 9.630
  instance/18 script round-trip bersih (4 warning aset
  placeholder), .rbxl binary 395KB, pipeline ~10 detik.
- Tes `test/save-back.test.ts` 11: konverter, compare,
  pipeline Rojo+Lune asli (skip bila binary absen, pola
  ADR-0011), pack .rbx deterministik, save atomik+backup,
  endpoint auth/download/save/verifikasi-gagal-tidak-menulis,
  client helper.

## Batasan jujur

- Bundle hanya membawa property allowlist exporter; property
  di luar allowlist dari .rbxl asli tidak ada di bundle dan
  tidak bisa dikembalikan save-back (batas ADR-0004, tercatat
  warning exporter). Terrain voxel + isi aset placeholder
  tidak ikut file (warning laporan).
- `.rbx` hasil pack belum diuji dibuka Studio PC asli
  (spesifikasi digest masih asumsi ADR-0011); .rbxl hasil
  belum dibuka di Studio PC — parity gate PC tetap manual
  (docs/parity-gate.md).
- FPS GPU laptop ≥60 masih belum terverifikasi.
