# Slice109 — workflow checkpoint bundle di disposable worktree

Checkpoint ini menjalankan build web lokal dengan fixture yang sudah di-commit
(`spikegame-bundle.json` dan `gate71-desa-bundle.json`). Runner menyajikan build
serta bundle di loopback dan mengirim input lewat CDP di Chromium headless
SwiftShader. Tidak perlu Studio, GPU fisik, kredensial Roblox, atau deploy.

## Prosedur

Dari repo, pilih SHA revisi yang hendak diuji (`HEAD` sebagai contoh). Pakai
worktree terpisah dan simpan bukti di luar worktree. Jalankan blok ini dengan
Bash; bila Chromium tidak ditemukan otomatis, set `ROPLAY_MCP_CHROMIUM` ke path
absolut binary headless sebelum menjalankan blok.

```bash
set -e
repo=$(git rev-parse --show-toplevel)
rev=$(git rev-parse HEAD)
scratch=$(mktemp -d)
wt="$scratch/worktree"
git -C "$repo" worktree add --detach "$wt" "$rev"
(
  cd "$wt"
  git rev-parse HEAD > "$scratch/revision.txt"
  npm ci
  npm run build
  for name in spikegame-bundle gate71-desa-bundle; do
    fixture="test/fixtures/$name.json"
    sha256sum "$fixture" > "$scratch/$name.sha256"
    status=0
    node tools/gameplay-checkpoint.mjs "$fixture" \
      > "$scratch/$name.json" 2> "$scratch/$name.stderr" || status=$?
    printf '%s\n' "$status" > "$scratch/$name.exit"
  done
  git status --short
)
printf 'Bukti lokal: %s\n' "$scratch"
git -C "$repo" worktree remove "$wt"
```

Periksa kedua exit code serta `pass` dan SHA-256 di JSON; bandingkan SHA
tersebut dengan hasil `sha256sum`. Periksa `walk.dxz`, spawn non-fallback,
lompatan dan pendaratan, `prompt.verdict`, serta kanal `scriptErrors`. Exit
nonzero dengan `pass: false` berarti checkpoint gagal; jika JSON tidak
tersedia, catat kegagalan eksekusi dan lihat stderr tanpa mengarang telemetry.
`none-visible` bukan bukti interaksi prompt. Jangan ubah runtime untuk
membuat fixture lulus. Bundle privat dan hasil mentah tetap lokal.

## Hasil aktual

Worktree `slice109-bundle-workflow`, base `0fec4888` (PR #181), dengan perubahan
slice109 lokal di luar runtime checkpoint/game. Node `24.22.1`, npm `11.17.0`,
Chrome for Testing headless shell `160.0.8195.19` (SwiftShader).
`npm ci` memasang 48 paket; Vitest terarah lulus 65/65 tes di 2 file;
`npm run typecheck` dan `npm run build` exit 0.

| Fixture (`test/fixtures/`) | SHA-256 | Hasil | Verdict prompt | Displacement XZ (`walk.dxz`) | Script errors (ready/prompt/landing) |
| --- | --- | --- | --- | ---: | --- |
| `spikegame-bundle.json` | `273fc674b5cac8fcd5191ee2ce9a90f8936b3eb5e3f08915289e20d3c3a60871` | PASS (`pass: true`, exit 0) | `triggered` di spawn | 4.8 | 0 / 0 / 0 |
| `gate71-desa-bundle.json` | `42ee109f31cbf4eeb27e6f36ba195be7f106f16dd7be139690e0dc0972c9f715` | PASS (`pass: true`, exit 0) | `triggered` di spawn | 3.2 | 0 / 0 / 0 |

Keduanya: `fallback: false`, dispatch `0 → 1` untuk
`game/workspace/coinpad/collectprompt`, `air: true`, `grounded: true`,
`baseY: 3`, `peak: 10.157090754210062`, `landedY: 3`.

Ini bukti checkpoint web untuk dua file fixture, bukan pengujian place live,
paritas Studio, GPU fisik, atau publish. **Studio/GPU/publish tetap HOLD;
tidak ada deploy.**
