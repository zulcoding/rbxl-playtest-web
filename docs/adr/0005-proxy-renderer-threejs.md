# ADR-0005: Renderer proxy Three.js — pemetaan CFrame/bentuk/material, fallback eksplisit

Status: accepted (keputusan Gemini Neon atas delegasi Rizky, 2026-12-13:
mulai T04 sekarang, tanpa skill Three.js eksternal — llms.txt saja)
Date: 2026-12-13

## Context

T04: render bundle v1 sebagai proxy visual akurat layout. Gate:
screenshot part + 1 mesh lokal + 5 material + terrain proxy terlihat;
semua instance terhitung, yang tak didukung jadi warning tercatat.
`three@0.187.0` di-pin persis (AGENTS.md/PRD §6), `WebGLRenderer`
default, ES module (Vite me-resolve bare specifier `three` dan
`three/addons/`; import map CDN tidak dipakai karena bundler yang
memuat modul — pola r128/global `THREE` tetap dilarang).

Dokumen yang dirujuk sebelum menulis kode (aturan AGENTS.md):
`https://threejs.org/docs/llms.txt` (import map/ES module,
WebGLRenderer vs WebGPU, daftar API esensial) beserta halaman yang
ditautkannya untuk WebGLRenderer, geometri
(Box/Sphere/Cylinder/Plane), MeshStandardMaterial, lights/shadows,
OrbitControls dan GLTFLoader (addons `examples/jsm`). Catatan jujur:
halaman docs/manual Three.js adalah SPA; fetch teks mengembalikan
indeks navigasinya, jadi detail API diverifikasi juga dari type
definitions `@types/three@0.187.0` terinstall dan build/tes lokal.

## Decision

1. **Pemetaan koordinat langsung, tanpa flip sumbu.** Roblox dan
   Three sama-sama right-handed, Y-up, forward = −Z (LookVector =
   −Z lokal). Rotasi CFrame dari `GetComponents()` adalah row-major
   (r00..r22) dengan kolom = sumbu lokal di ruang dunia
   (Right/Up/Back); `Matrix4.set()` menerima argumen row-major,
   jadi 9 nilai masuk apa adanya + posisi di kolom terakhir
   (`src/render/typed.ts`, tes rotasi X/Y/Z 90°).
2. **Bentuk primitif Roblox apa adanya** (`src/render/geometry.ts`):
   Block = box Size; Ball = bola diameter `min(Size)` (sisa Size
   ruang kosong, bukan ellipsoid); Cylinder sumbu lokal **X**
   (muka bulat di ±X), panjang `Size.X`, diameter `min(Size.Y,Size.Z)`
   — `CylinderGeometry` Three bersumbu Y, jadi geometri dirotasi
   −90° tentang Z; Wedge 6 vertex, tepi atas hanya di **+Z**
   (belakang), muka vertikal penuh di +Z, slope turun ke −Z
   (sisi LookVector), sisi segitiga di ±X. CornerWedge =
   **fallback box + warning** `cornerwedge-fallback` (gate Gemini:
   fallback eksplisit, tidak pernah diam-diam).
3. **Material proxy flat** (`src/render/materials.ts`): Enum.Material
   → tint + roughness/metalness/emissive/opacity `MeshStandardMaterial`
   yang saling terbedakan (bukan fidelitas PBR — cut list). Warna:
   Color3 `Color` > BrickColor (tabel subset nomor umum; nomor tak
   dikenal → warning + abu) > tint material. Transparency dan faktor
   opacity material (Glass/Ice/ForceField) digabung; Reflectance
   menaikkan metalness. Material tak dikenal → warning + proxy Plastic.
   Metalness sengaja dibatasi ≤0.62: tanpa environment map, metal
   murni render hitam di proxy (terlihat di iterasi screenshot 1).
4. **Akuntansi instance total** (`src/render/scene.ts`): tiap instance
   terhitung tepat sekali — `rendered` (bentuk nyata, SpawnLocation,
   MeshPart mesh lokal, Terrain proxy), `fallback` (box pengganti +
   warning: CornerWedge, MeshPart placeholder, TrussPart/Union,
   CFrame/Size hilang), atau `nonRendered` (service/script/GUI T09/
   value/prompt/container dikenal, terhitung per class; class cut-list
   dan class tak dikenal juga di sini **dengan warning**).
   `report.warnings` menggabung `warnings[]` exporter + warning
   renderer; demo menampilkannya di panel + `console.warn`.
   Bundle invalid semantik ditolak sebelum render
   (`validateBundleSemantics`).
5. **MeshPart**: `MeshId` → manifest aset. `placeholder:false` +
   `localPath` → dimuat lokal (OBJ/GLTF via addons, dipilih dari
   ekstensi; tidak ada fetch `rbxassetid` cloud), di-fit uniform ke
   Size, tint instance bila mesh tak bertekstur; gagal muat →
   box berwarna + warning `mesh-load-failed`, tidak throw.
   Tanpa aset lokal → box berwarna + warning `mesh-placeholder`.
6. **Terrain proxy**: instance Terrain dan/atau `terrainProxy`
   bundle → plane bergelombang dari grid heights (bila ada) +
   GridHelper, warning `terrain-proxy`. Bukan decode voxel.
   Lighting: HemisphereLight + DirectionalLight bayangan PCFSoft
   (kamera bayangan tetap ±70 stud — cukup untuk fixture/map kecil;
   map besar perlu fit ke bounds, dicatat sebagai risiko).
   Sky gradient: bola BackSide ShaderMaterial 3 warna + fog.
7. **Fixture CFrame eksplisit** menggantikan layout SpikeGame yang
   menumpuk di origin (ADR-0004): generator deterministik
   `tools/fixtures/make-renderer-fixture.mjs` menghasilkan
   `test/fixtures/renderer-fixture-bundle.json` (26 instance: layout
   SpikeGame ber-CFrame + baris bentuk + 11 material + MeshPart
   lokal/placeholder + Terrain + cut-list) dan mesh bintang buatan
   sendiri `test/fixtures/assets-local/star.obj` (bebas lisensi).
   Fixture ikut divalidasi skema di CI.
8. **Host renderer** (`src/render/ProxyRenderer.ts`): WebGLRenderer
   antialias, sRGB, ACES tone mapping, OrbitControls debug
   (damping, polar clamp), framing kamera dari bounds, resize via
   ResizeObserver + window, `dispose()` penuh (geometri/material/
   tekstur/controls/renderer). Demo `src/main.ts` memuat fixture dan
   menampilkan counts/warnings; demo scheduler T02 digantikan
   (modul Luau tidak berubah, hanya tidak lagi diimpor demo).

## Consequences

- Ukuran bundle demo: chunk aplikasi 679,73 kB (gzip 171,04 kB) —
  Three.js mendominasi; chunk Luau WASM tidak lagi ikut karena demo
  tidak mengimpor scheduler. Code-splitting Three/Luau jadi relevan
  saat player menggabungkan renderer + Luau (T07+), dicatat bukan
  dikerjakan sekarang (best practice sederhana dulu).
- Screenshot gate headless Chromium (SwiftShader) 1280×900:
  Block/Ball/Cylinder/Wedge/CornerWedge-fallback, bintang mesh lokal,
  11 material, terrain proxy + grid, sky gradient, bayangan terlihat;
  panel: 26 instance, rendered 13, fallback 2, non-rendered 11,
  local meshes 1, 5 warning. 58/58 tes (44 lama + 14 renderer).
- Belum: Decal/Texture/SpecialMesh (terhitung non-rendered, tanpa
  warning khusus di luar counts — permukaan visualnya menyusul bila
  audit GreenVillage membutuhkannya), Billboard/SurfaceGui (label
  HTML, T09+), kamera karakter (T05), fit bayangan map besar,
  environment map untuk metal.

## Addendum — Dot review loop 1 (88/100)

- Akuntansi MeshPart lokal asinkron: instance masuk bucket hanya
  saat loader settle (rendered + `MeshPart(local)` bila sukses,
  fallback + placeholder bila gagal); sebelum `ready` resolve
  instance belum terhitung di bucket mana pun. Report tidak boleh
  mengklaim mesh lokal yang belum terbukti termuat.
- Bounds scene: box lokal ±Size/2 ditransformasi matriks CFrame
  penuh (rotasi ikut), bukan posisi ± Size/2.
- Box placeholder jalur gagal menghormati `CastShadow=false`.
