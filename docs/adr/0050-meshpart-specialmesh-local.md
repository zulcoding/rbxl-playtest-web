# ADR-0050: MeshPart + SpecialMesh FileMesh lokal

Status: Diimplementasikan dan diuji lokal (slice13). Paritas Studio
PC dan FPS GPU asli belum diverifikasi.

## Konteks

MeshPart authored dengan mesh lokal OBJ/GLB sudah dirender sejak V3,
tetapi `TextureID`/`DoubleSided` tidak diterapkan, mutasi `MeshId`
runtime tidak memuat ulang, MeshPart hasil `Instance.new` menjadi
kotak, dan `SpecialMesh`/`BlockMesh`/`CylinderMesh` sama sekali
tidak dirender (parent part menggambar bentuknya sendiri, aksesori
SpecialMesh menjadi kotak placeholder). Datamodel Luau belum punya
kelas DataModelMesh, skema MeshPart memakai ejaan `TextureId` yang
salah (Roblox: `TextureID`), enum `MeshType`/`CollisionFidelity`/
`RenderFidelity` belum ada, dan `localPath` manifest diteruskan ke
loader tanpa validasi sehingga URL cloud bisa ter-fetch — melanggar
aturan lokal-saja.

## Keputusan

1. **Registry mesh terpisah** (`src/render/mesh.ts`, pola
   DecalPlanes/Effects): satu slot visual per BasePart, seed dari
   bundle, merge dirty per properti dari daftar `changed`, lifecycle
   ancestry, accounting rendered/fallback/nonRendered tepat sekali
   per instance termasuk saat load async settle, dan statistik
   `localMeshesLoaded`/`localMeshTriangles` yang akurat lintas
   swap/destroy. `scene.ts` hanya mengintegrasikan target/hide/
   account/warning, tier, dan dispose.
2. **MeshPart**: mesh lokal OBJ/`.gltf`/`.glb` hanya lewat manifest;
   fit uniform bbox ke `Size` (semantik V3 dipertahankan);
   `TextureID` tekstur lokal, `DoubleSided`, Color/Transparency/
   Material/CastShadow/Size/CFrame dirty diterapkan tanpa reload
   (Size refit); `MeshId`/`TextureID`/`DoubleSided` dirty memuat
   ulang dengan guard generasi per instance — hasil basi dibuang
   tepat sekali, placeholder tampil selama loading/gagal/over
   budget. Root visual di scene dengan pose anchor supaya skala
   dirty holder (Size/baseSize) tidak mendistorsi fit absolut.
3. **SpecialMesh/BlockMesh/CylinderMesh** menggantikan visual parent
   BasePart (termasuk Handle aksesori): `FileMesh` fit bbox per
   sumbu ke `Size * Scale + Offset`; primitif Head/Torso/Wedge/
   Sphere/Cylinder/Brick/Prism/Pyramid/ParallelRamp/RightAngleRamp/
   CornerWedge prosedural sebesar `Size * Scale + Offset` (Head
   aproksimasi silinder tirus, Torso/Brick kotak; Prism/Pyramid/
   Ramp geometri polihedron nyata). `VertexColor` mengalikan tint,
   `TextureId` tekstur lokal. `Bevel`/`Bulge > 0` dirender bentuk
   dasar terhitung fallback + warning `mesh-bevel-bulge-proxy`.
   DataModelMesh pertama (urutan bundle) menang; duplikat
   nonRendered + warning, winner hancur mempromosikan berikutnya.
   Parent bukan BasePart / di luar Workspace: nonRendered +
   warning, visual parent tidak berubah. Anggota rig prosedural
   tidak didukung (`mesh-rig-limb-unsupported`).
4. **Manifest lokal-saja**: aset mesh wajib `kind: mesh` (bila ada)
   dan `localPath` relatif/same-origin `.obj`/`.gltf`/`.glb` tanpa
   skema, `//`, backslash, segmen `..`, query, atau percent-escape.
   Validator semantik, exporter asset-map, dan renderer menegakkan
   aturan yang sama; entri invalid menjadi placeholder + warning,
   bukan crash dan bukan fetch cloud. URI eksternal di dalam
   glTF/GLB diperiksa sebelum parse: hanya data-URI dan relatif
   terhadap berkas mesh yang dipra-fetch same-origin tanpa
   redirect; `mtllib` OBJ tidak pernah diambil. AssetId yang
   dipakai sebagai mesh sekaligus image diekspor placeholder +
   warning `asset-kind-conflict`. Cache per scene mengklon geometri/
   material per instance (tekstur asli milik cache), jadi destroy
   satu MeshPart tidak men-dispose geometri MeshPart lain.
5. **Tier kualitas**: budget segitiga per mesh 15k/50k/100k dan cap
   total lokal 50k/200k/500k untuk low/standard/desktop (standard =
   budget V3 lama), urutan id deterministik untuk cap total.
   `RenderFidelity` Performance = 0,5x budget, Precise = 1,25x,
   Automatic = budget tier. Plafon admission cache/loader adalah
   budget efektif terbesar yang bisa dirender kombinasi mana pun —
   desktop Precise 100k x 1,25 = 125k (`MESH_ADMISSION_TRIANGLE_LIMIT`,
   diturunkan dari kedua konstanta itu, dipakai cache per scene dan
   guard loader; cache tidak punya plafon default sendiri) — bukan
   budget Automatic desktop. Jadi mesh 105k ditahan saat load:
   Automatic desktop (100k) placeholder `mesh-over-budget`, Precise
   desktop (125k) rendered; di atas 125k ditolak saat load sebagai
   penolakan ringan tercache karena tidak ada tier/fidelity yang
   bisa merendernya. API legacy `loadMeshCached` tetap 50k untuk tes
   cache V3 dan bukan jalur registry. Ganti tier/fidelity runtime
   mengevaluasi ulang tanpa reload: over cap menjadi placeholder
   fallback + warning, kembali di bawah cap memulihkan objek yang
   sudah termuat.
6. **Datamodel/exporter/studio/save-back**: hierarki
   DataModelMesh > SpecialMesh dan DataModelMesh > BevelMesh >
   BlockMesh/CylinderMesh, creatable MeshPart/SpecialMesh/
   BlockMesh/CylinderMesh, skema/default terverifikasi Lune
   `Instance.new` (MeshPart Size 4,1.2,2; SpecialMesh Head;
   Scale/Offset/VertexColor; Bevel/Bulge 0), enum MeshType/
   CollisionFidelity/RenderFidelity, dirty spec `Mesh` datar.
   `TextureId` lama pada MeshPart dikanonisasi ke `TextureID` di
   hidrasi, renderer, dan save-back. Exporter membawa allowlist
   penuh dan mengeluarkan MeshPart dari cut-list; Studio bisa
   membuat empat kelas. Refleksi Lune 0.11 tidak bisa membaca
   `CollisionFidelity` dari .rbxl (malformed property info, termasuk
   nilai non-default hasil Rojo): exporter menghilangkannya tanpa
   warning palsu per MeshPart, nilai tetap tersimpan di file
   save-back dan compare menandainya lossy ter-warning.
7. **Collision**: collider MeshPart tetap kotak berorientasi
   sebesar `Size` untuk semua `CollisionFidelity` (aproksimasi
   terdokumentasi; Hull/Precise/Tunable tidak membentuk hull).
   `Scale`/`Offset`/`MeshType` SpecialMesh visual saja — tidak
   mengubah collider parent dan tidak membuat slope collider.

## Bukti

- `test/meshpart-local.test.ts` (11 tes): accounting fixture,
  parse nyata star.obj/tri.glb/wedge.gltf, primitif
  Scale/Offset/VertexColor + duplikat/invalid/luar Workspace,
  dirty MeshId swap generasi basi + refit Size tanpa reload, tier
  budget + naik/turun tier tanpa reload, boundary desktop 105k
  Automatic over-budget -> Precise rendered tanpa reload + admission
  cache 125k diterima/125.001 ditolak tercache (Dot PR#80 P2),
  manifest cloud/traversal/
  ekstensi ditolak, collision, Studio create, end-to-end Luau
  `Instance.new`/`Clone`/destroy ancestor → WorldBridge →
  renderer, dan round-trip save-back Rojo+Lune fixture.
- Exporter Lune kasus H: properti non-default empat kelas,
  asset-map lokal valid, path cloud ditolak placeholder, konflik
  kind placeholder, tanpa warning cut-list.
- `npm run proof:meshpart-local`: 6/6 assertion piksel PASS
  (bintang OBJ sudut kosong 0 -> 196 px di kontrol placeholder,
  GLB cyan 1215 px, prisma FileMesh magenta sudut 0 -> 121 px,
  primitif hijau tetap, stats loaded 3 -> 0 tris 49). Benchmark
  SwiftShader 960x640 standard: median 2,1 FPS, 12 sampel, 11 draw
  call — bukan GPU asli. Proof dari working tree dengan symlink
  `node_modules`: mode `build-working-tree-unverified`.
- Full suite dan build produksi: lihat CHANGELOG slice13.

## Batasan

- Bevel/Bulge belum membentuk geometri bevel; Head/Torso aproksimasi.
- CollisionFidelity tidak membentuk hull; collider selalu kotak Size.
- CollisionFidelity tidak terbaca kembali oleh exporter Lune dari
  .rbxl (lossy ter-warning di save-back compare).
- Mesh pada anggota rig prosedural dan animasi glTF tidak didukung;
  hanya scene aktif glTF yang dirender.
- Paritas Studio PC dan FPS GPU asli belum diverifikasi.
