# Gameplay checkpoint bundle asli (slice90)

Checkpoint repeat gameplay untuk bundle game asli lokal
(bundle privat tidak pernah di-commit ke repo publik ini):
muat di Chromium headless SwiftShader -> `playableReady` +
grounded + spawn bukan fallback -> jalan WASD asli (CDP
`Input.dispatchKeyEvent`) -> lompat Space -> airborne ->
mendarat grounded, `scriptErrors` 0.

```bash
npm run build
npm run proof:checkpoint -- /path/ke/bundle.json
```

Judge di dalam tool: spawn `fallback=false`, displacement
XZ > 2, peak lompat > baseY+1, mendarat grounded,
`scriptErrors` 0. Output JSON memuat SHA-256 bundle, jumlah
instance, posisi spawn, HUD texts, prompt terlihat.
**Bukan bukti paritas Studio/GPU/sentuh/publish.**

## Discrepancy paling awal yang ditemukan slice90

Bundle asli besar (ribuan instance) tidak pernah playable:
controller `stepCount` 0, tidak grounded, VM Luau melempar
`memory access out of bounds` lalu semua dispatch kosong.
Akar: string argumen/return dispatch >~256KB merusak stack
interop WASM luau-web secara permanen untuk VM itu.
Pemicu di jalur bundle asli: literal bundle multi-MB di
chunk bootstrap, replikasi awal >1MB, payload physics
ribuan body, dan drain dirty/replikasi besar.

Fix slice90: transport staged byte-bounded dua arah
(bundle JSON per 50k code unit lewat host function,
replikasi/dirty/physics segmen 50k code unit masuk VM /
100k byte keluar VM, dirakit di penerima sebelum decode;
batch logis replikasi tetap utuh), operasi staged per
konteks diserialisasi, dan `jsonDecode` diberi jalur cepat string
tanpa escape supaya decode bundle multi-MB tidak per-byte.
Regresi otomatis: `test/large-bundle-transfer.test.ts`
(bundle sintetis 5002 instance, replikasi + physics
>256KB, VM tetap hidup) dan serialisasi VM di
`test/luau-engine.test.ts`.

Slice91 menutup 2 P3 proof-gap #163 (test-only):
unicode oversize identik byte-per-byte pola
bervariasi posisi, escape-child remove/reparent
straddle batas 200 terpaksa (indeks 0 vs 201).
Checkpoint bundle asli di atas tetap bukti slice90,
bukan rerun slice91.
