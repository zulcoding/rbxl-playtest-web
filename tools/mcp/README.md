# RoPlay MCP (Phase 1 read-only)

MCP server supaya Gemini/agent bisa `get_context`,
`capture_batch`, dan diagnosa RoPlay sendiri dalam satu run
on-demand. Desain + batas: `docs/adr/0032-roplay-mcp-readonly.md`,
template loop: `docs/mcp-gemini-loop.md`.
**Phase 2 edit/export sandbox HOLD** — tidak ada tool write.

## Jalan lokal (stdio)

```sh
npm run build
node tools/mcp/cli.mjs \
  --bundle-dir <dir-berisi-<Place>.json> \
  --static dist \
  --output .roplay-mcp/captures
# atau satu bundle: --bundle-file <file.json>
# atau bundle server: --server-url http://127.0.0.1:8787
```

## HTTP untuk custom connector Gemini

Di belakang HTTPS reverse proxy saja. Secret path dari env,
tidak pernah di-log; log proxy wajib redact `/mcp/*`.

```sh
ROPLAY_MCP_SECRET_PATH=<path-rahasia-min-32> \
node tools/mcp/cli.mjs --http --host 127.0.0.1 --port 8790 \
  --server-url http://127.0.0.1:8787 --static dist
```

## Tool

`health`, `ping_image` (Spike 0 PNG 128x128), `list_places`,
`get_context`, `scene_tree` (maks 100), `diagnostics`
(`runtime=true` = error Luau + overlap label + state),
`capture` (WebP q80 800x450, `hiRes` 1280x720, `targetPath`
auto-framing), `capture_batch` (contact sheet 3x3 terpaginasi).

Tool bergambar menyertakan `structuredContent.image` kontrak v1
(ADR-0034): mimeType, width/height, byteSize, sha256, place, mode,
camera, viewport, renderMs, scriptErrorCount, buildSha (env
`ROPLAY_BUILD_SHA`). Client wajib verifikasi sha256/byteSize
terhadap bytes image content yang diterima.

Mode `--server-url`: fetch health/bundle memakai deadline
keras `captureTimeoutMs` (env `ROPLAY_MCP_CAPTURE_TIMEOUT_MS`,
default 120 dtk) dengan AbortSignal — download bundle masuk
budget capture dan body dibaca streaming cap 64MiB, jadi
bundle server yang hang/slow-loris tidak me-wedge MCP
(issue #69). Discovery place terpisah dari validasi bundle:
`--bundle-file` eksplisit yang rusak/hilang tidak menutupi
bundle server sehat — load mencoba lokal dulu (file eksplisit
menang atas `--bundle-dir` place sama, dir jadi fallback),
lalu fallback remote dalam deadline yang sama; bundle lokal
valid tetap menang atas remote tanpa health discovery.
Basename file eksplisit adalah alias place kanonik
`meta.gameName` (terdaftar sebagai `aliases` + `bundleId` di
`list_places`): `get_context` menerima kedua identitas,
tetapi entri berbeda bernama persis alias itu di
`--bundle-dir`/bundle server dipertahankan sebagai place
sendiri dan nama persis menang atas alias. Pada jalur render
(`capture`/`capture_batch`/diagnostics runtime), cek
discovery alias ke bundle server dibatasi sub-deadline 25%
sisa budget capture dan 75% sisanya direservasi render dalam
deadline total yang sama. Identitas tidak bergantung latensi:
health menjawab dalam sub-deadline = entri remote bernama
persis menang (atau alias lokal bila health membuktikan entri
persis tidak ada); health timeout/gagal/malformed = error
**ambigu eksplisit** — alias lokal dunia kanonik berbeda
tidak dilayani diam-diam sebagai pengganti. Dua jalan keluar
eksplisit caller di semua tool ber-place (`get_context`,
`scene_tree`, `diagnostics`, `capture`, `capture_batch`):
`expectedBundleId` memaku `bundleId` dari
`list_places`/`get_context` sebelumnya (urutan sekuensial
list/context -> capture/batch wajib ID sama; mismatch =
gagal sebelum render, tanpa gambar/contact sheet pengganti;
pin yang cocok dengan alias lokal melewati discovery), atau
`allowAliasSubstitution=true` opt-in menerima alias lokal
saat discovery tidak terkonfirmasi (tetap memakai reserve
render, hasil dilabeli `resolvedViaAlias` + `discoveryError`;
opt-in tidak menimpa pin). `list_places`/`health` yang
discovery-nya belum terkonfirmasi mengembalikan
`discoveryError` non-null — daftar lokal saja tidak lengkap.
Dalam satu operasi, byte bundle lokal yang identitasnya
dipilih discovery adalah byte yang di-load/dirender
(snapshot same-bytes untuk `--bundle-file`, entri
`--bundle-dir` terpilih, dan fallback bundle-dir-nya):
file yang berganti dunia/revisi di antara discovery dan
load tidak mengubah gambar operasi itu tanpa pin sekalipun,
dan operasi berikut discovery ulang memilih isi terbaru.
Jalur tanpa snapshot (enumerasi list/default, fallback
remote dari lokal rusak) direvalidasi place+`bundleId`
terpilihnya sebelum render — identitas yang berubah
ditolak eksplisit tanpa gambar pengganti, termasuk
`Harbor.json` yang isinya place kanonik lain.
Hasil capture/batch/diagnostics/scene_tree menyertakan
`bundleId`, `requestedPlace`, `resolvedViaAlias`,
`discoveryError` untuk verifikasi identitas gambar.

Warm tab per place (TTL 15 menit), lock per place,
deviceScaleFactor=1, shadow off default. Chromium dicari dari
`ROPLAY_MCP_CHROMIUM`/`CHROME_BIN`/PATH/cache Playwright.

## Layer capture (ADR-0033)

`capture=1` tetap membekukan gameplay dan menyembunyikan header/panel;
bukan alias mode bersih. Tanpa mode, hasil lama dipertahankan: HUD,
avatar dan label aktif, prompt tidak diproyeksikan saat frozen. Player
biasa tanpa mode tetap menampilkan prompt. Preset tidak mengubah kamera,
simulasi, geometri atau bundle.

| `mode` | ScreenGui (`hud`) | `prompts` | `avatar` lokal | `billboards` |
| --- | --- | --- | --- | --- |
| `clean-geometry` | off | off | off | off |
| `clean-labels` | off | off | off | on |
| `gameplay-hud` | on | on | on | on |

- URL: `?capture=1&freecam=1&cam=28,43,137&look=58,14,229&fov=52&mode=clean-labels&billboards=target&targetPath=AnjunganBali` (tambahkan sumber bundle). `hud`, `prompts`, `avatar` menerima `0`/`1`; `billboards` menerima `on`/`off`/`target`. Nilai salah atau ganda: cek `document.body.dataset.captureError` sebelum mengambil gambar.
- MCP `capture` dan `capture_batch`: `hud`, `prompts`, `avatar` boolean JSON; `billboards` juga menerima boolean lama (`true` = `on`). Opsi di tingkat batch adalah default; tiap shot menimpa field yang sama. Sakelar eksplisit menang atas preset. Tiap shot dimulai ulang dari default, bukan shot sebelumnya.
- Fog + aerial (ADR-0046): URL `fog=on|off|scale`, `aerial=0|1`,
  `labelOverlay=0|1`; MCP `fog` enum, `aerial`/`labelOverlay`
  boolean. `aerial` preset hud/prompts/avatar off, billboards on,
  fog `scale` (near/far diskala jarak kamera, aerial full-map
  tidak blank), label overlay nama sign on; override eksplisit
  per shot menang dan tidak mewarisi shot sebelumnya. Contoh:
  `{"name":"tmii-aerial","camera":[0,1150,180],"lookAt":[0,0,0],"fov":55,"aerial":true}`.
  State capture melaporkan `fog`/`aerial`/`labelOverlay` efektif,
  `fogRange` detail, dan `aerialLabels` {enabled,total,visible,labels}.
- `target` menyaring BillboardGui **dan** SurfaceGui berdasarkan subtree instance atau Adornee. Gunakan `targetPath` ID bundle persis (menang atas nama) atau nama unik per shot — nama duplikat ditolak ambigu — juga bila kamera manual. `camera`+`lookAt` eksplisit tidak digeser framing dan target GUI tanpa bounds dunia (mis. ScreenGui) tetap sah sebagai filter; satu sisi kamera kosong diisi dari bounds subtree/Adornee/ancestor berposisi. `frameNode(id, options)` memakai ID yang dibingkai. URL `targetPath` memilih filter saja, bukan menggerakkan kamera. Sign 3D mengikuti jarak, depth test, arah muka, `Enabled` dan batas 32 sign. Fallback V8 tetap tersedia lewat URL player `?worldGui=dom`.
- `window.__ROPLAY_CAPTURE__.getState()` melaporkan `mode` (null bila tanpa preset), `hud`, `prompts`, `avatar`, `billboards`, `fog`, `aerial`, `labelOverlay`, `targetPath` filter aktif dan `captureError`. `gameplay-hud` hanya mengaktifkan layer: prompt tetap harus dalam jangkauan avatar dan tidak memicu gameplay saat frozen.

### Sampling FPS dan kualitas (ADR-0038)

- `capture` dan tiap item `capture_batch.shots` menerima `fps: true` (10 frame warmup, 60 sampel) atau `fps: {"warmupFrames": 5, "sampleFrames": 30}`. Kedua field objek opsional; batas integer masing-masing 0–300 dan 1–600. Hilangkan `fps` agar tidak mengukur.
- Sampling berjalan setelah kamera siap dan `waitMs`, sebelum screenshot, dalam deadline capture yang sama. Hasil `fpsStats` muncul di metadata dan teks capture, atau per entri `index` batch. Tanpa opsi ini tidak ada field FPS tambahan.
- Pada URL player, `?quality=low|standard|desktop` memilih cap DPR 1/1,5/2 dan shadow map 512/1024/2048. Capture tanpa tier eksplisit tetap DPR tepat 1. Nilai salah atau ganda dilaporkan lewat `qualityError` dan `captureError`; player kembali ke `standard` non-eksplisit. `quality` pada metadata shot MCP yang lama tetap berarti kualitas enkode WebP, bukan tier renderer.
- `window.__ROPLAY_CAPTURE__.measureFps({ warmupFrames, sampleFrames })` merender frame nyata via rAF tanpa memajukan simulasi. `getState()` memuat tier `quality` dan `renderStats`. FPS staged bergantung pada viewport, kamera, refresh rate dan backend render; hasil SwiftShader bukan klaim performa GPU.
- `getState().worldGui` memuat mode dan counter sign/texture 3D. Bentuk `getOverlapReport()` tetap sama; mode 3D memakai rect proyeksi sign tanpa relayout (`moved=0`). Counter dan overlap bukan pembacaan depth buffer: sign yang tertutup geometri bisa masih dihitung.

Contoh `capture_batch` untuk membandingkan dua shot:

```json
{
  "place": "TamanTMII-web",
  "mode": "clean-geometry",
  "shots": [
    {"name":"bali", "targetPath":"AnjunganBali", "camera":[28,43,137], "lookAt":[58,14,229], "fov":52},
    {"name":"bali-label", "targetPath":"AnjunganBali", "camera":[28,43,137], "lookAt":[58,14,229], "fov":52, "mode":"clean-labels", "billboards":"target"}
  ]
}
```
