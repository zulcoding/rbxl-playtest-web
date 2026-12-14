# RoPlay MCP (Phase 1 read-only)

MCP server supaya Gemini/agent bisa `get_context`,
`capture_batch`, dan diagnosa RoPlay sendiri dalam satu run
on-demand. Desain + batas: `docs/adr/0030-roplay-mcp-readonly.md`,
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

Warm tab per place (TTL 15 menit), lock per place,
deviceScaleFactor=1, shadow off default. Chromium dicari dari
`ROPLAY_MCP_CHROMIUM`/`CHROME_BIN`/PATH/cache Playwright.
