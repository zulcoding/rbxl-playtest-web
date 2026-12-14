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

- Bundle hanya membawa property allowlist exporter. Mode save
  menerapkan diff ke place asli sehingga property di luar
  allowlist + voxel Terrain utuh; mode download adalah
  rekonstruksi bundle dan lossy untuk data itu (warning
  `lossy-reconstruction` selalu di laporan). Isi aset
  placeholder tidak ikut file download.
- `.rbx` hasil pack belum diuji dibuka Studio PC asli
  (spesifikasi digest masih asumsi ADR-0011); .rbxl hasil
  belum dibuka di Studio PC — parity gate PC tetap manual
  (docs/parity-gate.md).
- FPS GPU laptop ≥60 masih belum terverifikasi.

## Fix loop 1 Dot PR#40 (79)

- P1 save destruktif dari bundle lossy: mode `save` tidak lagi
  merekonstruksi place dari bundle edit. Server mengambil bundle
  asli sesi Studio dari cache (per `expectedBundleId`), menghitung
  diff asli -> edit (`tools/save-back/bundleDiff.mjs`: create/
  update/delete, property reset ke default, atribut/tag per nama,
  script), dan Lune menerapkan diff itu ke file place ASLI
  (`apply-bundle-diff.luau`, pemetaan id algoritma exporter +
  verifikasi nama/kelas/parent sebelum mutasi). Property di luar
  allowlist, voxel Terrain, dan data asli lain yang tidak pernah
  masuk bundle utuh. Reimpor + `compareBundles` tetap gate.
  Mode `download` tetap rekonstruksi Rojo dan kini selalu membawa
  warning `lossy-reconstruction` eksplisit di laporan.
- P1 stale session: fetch bundle membawa header
  `x-source-sha256` (meta per bundleId di cache, jadi pin lama
  tetap tahu SHA source asalnya); client mengirim
  `expectedBundleId` + `expectedSourceSha256` wajib untuk save.
  Server memverifikasi SHA source saat ini sebelum pipeline dan
  `saveBackToSource` memverifikasi lagi tepat sebelum rename
  commit: source berubah eksternal = 409, file tidak ditimpa.
- P2 compare: property hilang/muncul hanya warning bila nilainya
  persis default class (tabel default allowlist terverifikasi
  Lune `Instance.new`); CanCollide/Anchored/Disabled/Transparency
  non-default yang hilang, property tak dikenal, dan default tak
  terbaca (ClockTime/Health) = error korupsi.
- P2 sibling duplikat: matching rekursif per subtree utuh
  (hash struktural + sadar-Ref untuk bucketing, verifikasi persis
  rekursif) dengan pemetaan identitas expected->actual konsisten;
  Ref ke sibling duplikat tertentu wajib menunjuk instance
  terpetakan dari target itu, bukan sibling sejenis lain.
- Bukti: tes save-back 15 (diff plan, defaults, duplikat+Ref,
  Lune asli mempertahankan CollisionGroup luar allowlist +
  Terrain sambil memindah CoinPad + edit script, stale 400/409
  endpoint + saveBackToSource, client revisi wajib).

## Fix loop 2 Dot PR#40 (88)

- P2 meta revisi tidak immutable: bundleId meng-hash JSON ekspor,
  SHA source meng-hash file place asli — dua revisi source bisa
  menghasilkan bundleId sama dan meta per bundleId tertimpa.
  Sekarang meta dikunci (bundleId, sourceFingerprint) sebagai
  `<bundleId>.<fingerprint>.meta.json` dan tidak pernah ditimpa;
  sesi Studio memaku KEDUA pin di URL (`?bundleId=&sourceSha=`),
  fetch by-id mengirim `?source=` dan menolak respons SHA beda,
  pin SHA tak dikenal = 409, fetch tanpa pin saat ambigu tidak
  menerima SHA tebakan (null). Save-back membaca meta revisi
  persis (expectedBundleId, expectedSourceSha256).
- P2 regresi native ter-skip di CI: workflow memasang Rojo
  7.7.1 + Lune 0.11.2 ter-pin dari release GitHub dengan
  verifikasi checksum SHA-256, `ROPLAY_REQUIRE_NATIVE=1`
  membuat tes native save-back + .rbx gagal (bukan skip) bila
  binary hilang. Tes diff kini menyuntik voxel Terrain asli
  (SmoothGrid 8192 byte) dan membuktikan hash voxel persis sama
  sebelum vs sesudah save-back, selain CollisionGroup luar
  allowlist.
