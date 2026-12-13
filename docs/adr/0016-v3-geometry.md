# ADR-0016: V3 geometri CornerWedge/Truss, mesh lokal cache+budget

Status: diterima (issue #15). three@0.187.0 pin; llms.txt dirujuk
sebelum kode. Aturan Rizky: bentuk objek tetap sama, degradasi
kualitas saja; visual agent-readable dari screenshot tanpa PC.

## Keputusan

- **CornerWedge akurat**: 5 vertex, apex (+X,+Y,−Z) di atas sudut
  bawah depan-kanan; segitiga vertikal +X/−Z, slope ke −X/+Z,
  bottom penuh. Mengganti fallback box T04. Instanced exact-Size
  seperti Wedge (normal slope tidak miring oleh scale non-uniform).
- **TrussPart ringan**: lattice prosedural 4 tiang sudut + ring +
  X-brace per segmen ~2 stud, digabung satu BufferGeometry
  (mergeGeometries addon), bbox diskala persis Size. ~ratusan
  segitiga per truss, satu draw call instanced per grup.
- **Loader .glb/.gltf/.obj lokal ber-cache**: cache per URL,
  clone per MeshPart (fit/tint tidak mutasi original), kegagalan
  tidak di-cache. Fixture `tri.glb` membuktikan jalur GLB.
- **Budget poligon**: `MESH_TRIANGLE_BUDGET=50_000` segitiga per
  mesh lokal; lewat budget → box placeholder + warning
  `mesh-over-budget` (terhitung fallback, tidak diam-diam).
  `report.localMeshTriangles` mencatat total segitiga termuat.
  Fix loop 1 Dot PR#30 (87): `triangleCount` mengalikan geometri
  dasar dengan `InstancedMesh.count` aktif (GLB
  EXT_mesh_gpu_instancing; 5.000 kubus = 60.000 segitiga, bukan
  12), dan cache menyimpan penolakan ringan (jumlah segitiga
  saja) sambil melepas objek berat yang ditolak — URL sama
  ditolak lagi tanpa load ulang.
- **CSG nonlokal** (Union/Negate/Intersect): box placeholder +
  warning `csg-fallback` + shapesUsed `UnionOperation(placeholder)`
  dsb. MeshPart tanpa aset lokal tetap `mesh-placeholder`.
- Part runtime baru CornerWedge/Truss/Wedge dari dirty entry
  memakai geometri bentuknya, bukan box generik.

## Bukti

231 tests (corner apex/5-vertex, truss extents+segitiga, truss
rendered + CSG placeholder, over-budget, InstancedMesh 60.000
segitiga ditolak, cache sekali-load + penolakan ringan).
Screenshot dekat/menengah `v3-geometry.png`: corner merah slope,
truss biru lattice, union kuning placeholder, GLB ungu termuat;
panel rendered 5 fallback 1. Build hijau.

## Batasan

Collider CornerWedge/Truss/CSG tetap AABB (P1); CSG asli dan
mesh cloud tetap cut-list; budget menolak mesh raksasa alih-alih
decimation (tidak ada library simplifikasi di pin saat ini).
