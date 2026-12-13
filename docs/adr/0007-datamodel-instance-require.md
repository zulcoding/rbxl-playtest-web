# ADR-0007 — DataModel/Instance/require murni Luau, dua konteks

Status: diterima (T07, PR #7). Branch `feat/t07-datamodel-shim`
(nama dari Gemini; TASKS.md menyebut `feat/t07-datamodel-instance`
— branch Gemini yang dipakai, dicatat di sini supaya tidak bingung).

## Konteks

T07 menghidupkan Instance tree di Luau: hidrasi bundle, proxy
Instance stabil, property generik berskema, Attributes/Tags,
service dasar, `require(ModuleScript)` cache per konteks, konteks
server/client terpisah satu proses. Gate Gemini: WaitForChild di
scheduler murni Luau tanpa deadlock WASM; akses di luar kontrak =
telemetry Tier 3 tercatat, bukan diam/noop; FakeInstance T02
diganti Instance asli.

Batasan yang membentuk desain (terverifikasi probe):

- luau-web tidak menyediakan `loadstring` di dalam Luau, jadi
  source script/modul tidak bisa dikompilasi dari string di dalam
  konteks.
- Tabel JS yang dilewatkan ke Luau mengindeks array dari 0, jadi
  bundle JSON tidak bisa diserahkan sebagai objek JS apa adanya.
- Env luau-web readonly sesudah create (ADR-0002): host function
  harus didaftarkan sekali di awal.
- `typeof` proxy tidak bisa di-override (`__type` diabaikan
  luau-web untuk tabel/userdata): `typeof(instance)` = `"table"`,
  bukan `"Instance"`. Dicatat sebagai keterbatasan jujur T07.

## Keputusan

1. **Bootstrap DataModel murni Luau per konteks**
   (`src/luau/bootstrap/datamodel.luau`), di-generate TS
   (`src/luau/DataModel.ts`): literal bundle + source
   ModuleScript/Script tertanam sebagai fungsi literal. Tiap
   invokasi script/modul menerima local
   `script/game/workspace/require/Instance/Enum/...` sendiri, jadi
   closure script terisolasi walau konkuren. Header
   `--!strict` dsb dibuang dari source tertanam (hanya sah di
   baris pertama chunk).
2. **Server/client = dua LuauState terpisah dalam satu proses JS**
   (`PlaytestContexts`). Tree, cache require, dan state script
   tidak berbagi apa pun; mutasi server tidak terlihat client.
   Jalur antar konteks satu-satunya nanti RemoteEvent (T08).
   `step(dt)` memajukan server dulu lalu client (deterministik).
3. **Proxy Instance satu tabel per record**, identitas `==` stabil
   per konteks. Urutan `__index`: builtin
   (Name/ClassName/Parent/event/method service/method Instance) >
   property berskema/tersimpan bundle > child by name > Tier 3.
   Child bernama `Name`/`Clone` kalah dari builtin dan tetap
   terjangkau via `FindFirstChild`.
4. **Property generik berskema**: skema per grup class dengan kind
   + default (bundle hanya membawa non-default). Tulis salah kind
   = Tier 3 + error. Property bundle di luar skema terbaca dan
   hanya boleh ditulis dengan kind yang sama. Member tak dikenal
   = Tier 3 telemetry + error (semantik Roblox "not a valid
   member"), termasuk member yang task-nya belum tiba
   (TweenService:Create T08, RemoteEvent T08, ProximityPrompt.
   Triggered/Humanoid:MoveTo/Touched T10, Players.LocalPlayer
   T08, Script.Source) dengan label task di telemetry.
5. **Telemetry host**: `__telemetry(tier, api, detail)`
   didaftarkan sekali saat engine dibuat, tidak bisa ditimpa
   pemanggil; TS menyimpan daftar per konteks
   (`DataModelContext.telemetry()`). Sampel entri:
   `{context:"client", tier:3, api:"require(ServerScriptService.Secret)", detail:"ModuleScript server-only tidak terlihat dari konteks client"}`.
6. **WaitForChild** di atas registri waiter generik scheduler
   (parent = token proxy opaque; FakeInstance dihapus dari
   scheduler, gate T02 (d) diadaptasi ke Instance asli).
   Existing = return tanpa yield; child ditambah/rename cocok =
   resume tepat sekali (waiter dicabut sebelum resume); timeout =
   nil + warn; parent Destroy saat menunggu = nil + warn, tidak
   ada thread bocor (stats `childWaiters` kembali 0).
7. **require**: cache per konteks keyed id instance; referensi
   hasil identik untuk require berulang; konteks lain eksekusi
   ulang state sendiri. Circular = error berisi rantai
   (`circular require: A -> B -> A`), bukan stack overflow.
   Stack require per coroutine (modul yield tidak mencampur nama
   modul coroutine lain ke rantai). Circular lintas coroutine —
   A dimiliki co1 yang menunggu B, B dimiliki co2 yang hendak
   menunggu A — terdeteksi sebelum yield dengan mengikuti rantai
   dependensi owner -> entry yang ditunggu; error berisi rantai,
   kedua caller error, kedua entry keluar cache (retry
   mengeksekusi ulang), bukan deadlock. Modul error / return nil
   = tidak masuk cache, require berikut eksekusi ulang. Require
   konkuren saat modul yield menunggu hasil yang sama (eksekusi
   sekali; waiter resume fase defer step berikutnya supaya thread
   pemilik melanjutkan dulu) lewat protokol resume pasangan
   `(ok, value)` yang terpisah dari data modul — modul yang sah
   mengembalikan `{ __requireError = "data" }` diterima owner,
   waiter, dan cache sebagai data identik, bukan error.
   ModuleScript di ServerScriptService/ServerStorage tidak
   terlihat dari client (Tier 3). Clone ModuleScript dapat id
   baru = cache terpisah, eksekusi segar.
8. **Semantik Destroy/Clone**: Destroy rekursif, memutus semua
   sinyal (thread `Signal:Wait` resume nil), membersihkan tag
   (+ sinyal CollectionService removed), Parent terkunci
   (reparent/write ditolak), ObjectValue yang menunjuk ke target
   destroyed menjadi nil + `Changed(nil)` (Ref generik lain tetap
   menunjuk record destroyed). Clone subtree id baru, Parent nil,
   attribute/tag ikut, Ref ke dalam subtree di-remap, Ref ke luar
   tetap asli, listener lama tidak ikut, `Archivable=false` =
   Clone nil.
9. **Datatype T07 sebatas nilai bertipe beku**: Vector3/Color3/
   UDim2/CFrame/Enum/dll hasil decode bundle terbaca field
   komponennya (X/Y/Z, R/G/B, Scale/Offset, Position); `Enum`
   identitas item (`pad.Material == Enum.Material.Neon`).
   Constructor (`Vector3.new` dsb) dan member datatype lain
   (`.Magnitude`) = Tier 3 berlabel T08. Nama Enum tidak
   divalidasi terhadap daftar Roblox di T07.

## Konsekuensi / risiko tercatat

- `typeof(instance)` = `"table"`; script yang membandingkan
  `typeof(x) == "Instance"` akan gagal sampai ada solusi userdata
  (audit T11 menentukan urgensi).
- Default property adalah pendekatan subset, bukan paritas penuh
  default Roblox (mis. ukuran GuiObject).
- Tier 2 stub (Sound:Play, DataStoreService, dll) belum
  diimplementasi di T07: aksesnya fail-loud Tier 3 berlabel,
  bukan stub diam. API-CONTRACT mencatat ini.
- Chunk bootstrap membesar sebanding source script bundle;
  diterima untuk loop internal (bukan distribusi publik).
- Property berubah tidak (set nilai sama) tidak memicu Changed;
  dicatat sebagai semantik runner.
- Bukti: 102/102 tes (18 tes T07 + gate T02 (d) diadaptasi),
  build sukses, screenshot Chromium panel demo: 28 instance
  hidup, 13 service, telemetry=0, CoinPad terbaca dari Luau.
