-- test-exporter.luau — local Lune regression tests for export.luau.
--
-- Lune is not installed in CI (ADR-0004), so run this locally from the
-- repo root before changing the exporter:
--
--   lune run tools/exporter/test-exporter.luau -- [lune-binary] [--write-fixture <path>]
--
-- [lune-binary] defaults to "lune" on PATH; pass a full path when Lune
-- is not on PATH. --write-fixture also writes the combined edge-case
-- bundle to <path> (used to refresh
-- test/fixtures/exporter-edge-cases-bundle.json, which CI validates
-- against the schema + TS semantic validator via vitest).
--
-- Cases (Dot PR #4 fix loop 1):
--   A. Sibling id collision: Part, Part, Part-2 must get three distinct
--      ids (part, part-2, part-2-2), export deterministically twice,
--      and ObjectValue Refs to each sibling resolve to the right id.
--   B. Attribute names colliding with the JSON writer's internal
--      markers (__isNull / __isArray, plus a normal attribute and an
--      "items" attribute) must survive export + JSON re-read verbatim.

local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")

local args = {}
for _, a in process.args do
	if a ~= "--" then
		table.insert(args, a)
	end
end
local luneBin = "lune"
local fixturePath = nil
do
	local i = 1
	while i <= #args do
		if args[i] == "--write-fixture" then
			i += 1
			fixturePath = args[i]
		else
			luneBin = args[i]
		end
		i += 1
	end
end

local workDir = "/tmp/rbxl-playtest-exporter-test"
if not fs.isDir(workDir) then
	fs.writeDir(workDir)
end

local failures = 0
local function check(cond: boolean, label: string)
	if cond then
		print("PASS " .. label)
	else
		failures += 1
		print("FAIL " .. label)
	end
end

local function newPlace(): (any, any)
	local game = roblox.Instance.new("DataModel")
	local workspace = roblox.Instance.new("Workspace")
	workspace.Name = "Workspace"
	workspace.Parent = game
	return game, workspace
end

local function addPart(parent, name: string, marker: string)
	local part = roblox.Instance.new("Part")
	part.Name = name
	part:SetAttribute("Marker", marker)
	part.Parent = parent
	return part
end

local function addRef(parent, name: string, target)
	local ref = roblox.Instance.new("ObjectValue")
	ref.Name = name
	ref.Value = target
	ref.Parent = parent
	return ref
end

-- Serialize a synthetic place and run the exporter over it.
-- Returns (ok, bundleTableOrNil, rawJsonOrNil, stderr).
local function exportPlace(game, stem: string)
	local rbxlPath = workDir .. "/" .. stem .. ".rbxl"
	local jsonPath = workDir .. "/" .. stem .. ".json"
	fs.writeFile(rbxlPath, roblox.serializePlace(game))
	local result = process.exec(luneBin, {
		"run",
		"tools/exporter/export.luau",
		"--",
		rbxlPath,
		jsonPath,
		"--deterministic",
		"--game-name",
		"EdgeCases",
	})
	if not result.ok then
		return false, nil, nil, result.stderr
	end
	local raw = fs.readFile(jsonPath)
	return true, serde.decode("json", raw), raw, result.stderr
end

local function byId(bundle)
	local map = {}
	for _, inst in bundle.instances do
		map[inst.id] = inst
	end
	return map
end

-- ------------------------------------------------------------ case A
do
	local game, workspace = newPlace()
	local first = addPart(workspace, "Part", "first")
	local second = addPart(workspace, "Part", "second")
	local dash = addPart(workspace, "Part-2", "dash")
	addRef(workspace, "RefFirst", first)
	addRef(workspace, "RefSecond", second)
	addRef(workspace, "RefDash", dash)

	local ok1, bundle1, raw1, err1 = exportPlace(game, "id-collision")
	check(ok1, "A: Part/Part/Part-2 siblings export without semantic abort" .. (if ok1 then "" else " (stderr: " .. tostring(err1) .. ")"))
	local ok2, _, raw2 = exportPlace(game, "id-collision")
	check(ok2 and raw1 ~= nil and raw1 == raw2, "A: two deterministic exports byte-identical")
	if ok1 then
		local map = byId(bundle1)
		local expected = {
			["game/workspace/part"] = "first",
			["game/workspace/part-2"] = "second",
			["game/workspace/part-2-2"] = "dash",
		}
		for id, marker in expected do
			local inst = map[id]
			check(
				inst ~= nil and inst.attributes ~= nil and inst.attributes.Marker == marker,
				"A: id " .. id .. " is the '" .. marker .. "' sibling"
			)
		end
		local refs = {
			["game/workspace/reffirst"] = "game/workspace/part",
			["game/workspace/refsecond"] = "game/workspace/part-2",
			["game/workspace/refdash"] = "game/workspace/part-2-2",
		}
		for refId, targetId in refs do
			local inst = map[refId]
			local value = if inst and inst.properties then inst.properties.Value else nil
			check(
				value ~= nil and value["$type"] == "Ref" and value.value == targetId,
				"A: " .. refId .. " Ref resolves to " .. targetId
			)
		end
	end
end

-- ------------------------------------------------------------ case B
local function attributeCase(stem: string, attrs: { [string]: any }, label: string)
	local game, workspace = newPlace()
	local holder = roblox.Instance.new("Folder")
	holder.Name = "AttrHolder"
	for name, value in attrs do
		holder:SetAttribute(name, value)
	end
	holder.Parent = workspace
	local ok, bundle, _, err = exportPlace(game, stem)
	check(ok, label .. ": exports" .. (if ok then "" else " (stderr: " .. tostring(err) .. ")"))
	if ok then
		local inst = byId(bundle)["game/workspace/attrholder"]
		local got = if inst then inst.attributes else nil
		check(typeof(got) == "table", label .. ": attributes is an object, not null/array")
		if typeof(got) == "table" then
			for name, value in attrs do
				check(got[name] == value, label .. ": attribute '" .. name .. "' preserved (" .. tostring(value) .. ")")
			end
		end
	end
	return ok, bundle
end

attributeCase("attr-isnull", { __isNull = true, Normal = "keep" }, "B1 __isNull")
attributeCase("attr-isarray", { __isArray = true, Normal = "keep" }, "B2 __isArray")
local okCombined, combined = attributeCase(
	"attr-combined",
	{ __isNull = true, __isArray = true, Normal = "keep", items = 7 },
	"B3 combined"
)

-- ------------------------------------------------------------ case C
-- .rbxlx XML dengan deklarasi <?xml?> baris pertama: Lune menolak
-- "Unknown document format" (temuan Mancing+Kebun T11); exporter
-- men-strip deklarasi sebelum deserialize.
do
	local rbxlxPath = workDir .. "/xml-decl.rbxlx"
	local jsonPath = workDir .. "/xml-decl.json"
	fs.writeFile(rbxlxPath, '<?xml version="1.0" encoding="utf-8"?>\n'
		.. '<roblox version="4"><Item class="Workspace" referent="RBX0">'
		.. '<Properties><string name="Name">Workspace</string></Properties>'
		.. '<Item class="Part" referent="RBX1"><Properties>'
		.. '<string name="Name">XmlPart</string></Properties></Item>'
		.. '</Item></roblox>')
	local result = process.exec(luneBin, {
		"run", "tools/exporter/export.luau", "--",
		rbxlxPath, jsonPath, "--deterministic", "--game-name", "XmlDecl",
	})
	check(result.ok, "C: .rbxlx with <?xml?> declaration exports"
		.. (if result.ok then "" else " (stderr: " .. tostring(result.stderr) .. ")"))
	if result.ok then
		local bundle = serde.decode("json", fs.readFile(jsonPath))
		check(byId(bundle)["game/workspace/xmlpart"] ~= nil,
			"C: XmlPart present in bundle")
	end
end


-- ------------------------------------------------------------ case D
-- PostEffect anak Lighting (ADR-0044): allowlist per kelas +
-- Enabled dari grup IsA PostEffect; prop default dihilangkan,
-- non-default ikut; tidak ada warning unknown/unsupported.
do
	local game, workspace = newPlace()
	local lighting = roblox.Instance.new("Lighting")
	lighting.Name = "Lighting"
	lighting.ExposureCompensation = 0.3
	lighting.Parent = game
	local bloom = roblox.Instance.new("BloomEffect")
	bloom.Name = "Bloom"
	bloom.Intensity = 0.9
	bloom.Threshold = 1.05
	bloom.Parent = lighting
	local blur = roblox.Instance.new("BlurEffect")
	blur.Name = "Blur"
	blur.Enabled = false
	blur.Parent = lighting
	local cc = roblox.Instance.new("ColorCorrectionEffect")
	cc.Name = "ColorCorrection"
	cc.Saturation = 0.35
	cc.Parent = lighting
	local ok, bundle, _, err = exportPlace(game, "post-effects")
	check(ok, "D: post effects export"
		.. (if ok then "" else " (stderr: " .. tostring(err) .. ")"))
	if ok then
		local map = byId(bundle)
		local bloomOut = map["game/lighting/bloom"]
		check(bloomOut ~= nil and bloomOut.properties ~= nil
			and math.abs(bloomOut.properties.Intensity - 0.9) < 1e-6
			and math.abs(bloomOut.properties.Threshold - 1.05) < 1e-6
			and bloomOut.properties.Size == 24
			and bloomOut.properties.Enabled == nil,
			"D: Bloom non-default ikut, Enabled default hilang (Size selalu diekspor: ALWAYS)")
		local blurOut = map["game/lighting/blur"]
		check(blurOut ~= nil and blurOut.properties ~= nil
			and blurOut.properties.Enabled == false,
			"D: Blur Enabled=false ikut (grup PostEffect)")
		local ccOut = map["game/lighting/colorcorrection"]
		check(ccOut ~= nil and ccOut.properties ~= nil
			and math.abs(ccOut.properties.Saturation - 0.35) < 1e-6,
			"D: ColorCorrection Saturation ikut")
		local lightingOut = map["game/lighting"]
		check(lightingOut ~= nil and lightingOut.properties ~= nil
			and math.abs(lightingOut.properties.ExposureCompensation - 0.3) < 1e-6,
			"D: Lighting ExposureCompensation ikut")
		local warned = false
		for _, warning in bundle.warnings or {} do
			if string.find(warning.code, "unknown")
				or string.find(warning.code, "unsupported") then
				warned = true
			end
		end
		check(not warned, "D: tanpa warning unknown/unsupported class")
	end
end

-- ------------------------------------------------------------ case E
-- Terrain SmoothGrid decode (ADR-0047): blob sintetis satu chunk
-- (0,0,0) berisi kolom Grass penuh, Sand setengah occupancy,
-- Water di atas Mud, dan sel Grass shoreline-water. Encoder RLE
-- di sini mengikuti format yang sama dengan decoder exporter
-- (lead [count 0x80][occ 0x40][material], count 0 = satu sel +
-- byte air shoreline) supaya regresi format tertangkap.
do
	local function encodeChunk(cells)
		-- cells: index 0..32767 -> {mat, occ?, shore?}
		local out = { "\1\5", string.rep("\0", 12) }
		local index = 0
		while index < 32768 do
			local cell = cells[index] or { mat = 0 }
			if cell.shore ~= nil then
				local lead = 128 + cell.mat
				if cell.occ ~= nil then
					lead += 64
					table.insert(out, string.char(lead, cell.occ, 0, cell.shore))
				else
					table.insert(out, string.char(lead, 0, cell.shore))
				end
				index += 1
				continue
			end
			local run = 1
			while run < 256 and index + run < 32768 do
				local nextCell = cells[index + run] or { mat = 0 }
				if nextCell.mat ~= cell.mat or nextCell.occ ~= cell.occ
					or nextCell.shore ~= nil then
					break
				end
				run += 1
			end
			local lead = cell.mat
			if cell.occ ~= nil then
				lead += 64
			end
			if run > 1 then
				lead += 128
			end
			local bytes = { lead }
			if cell.occ ~= nil then
				table.insert(bytes, cell.occ)
			end
			if run > 1 then
				table.insert(bytes, run - 1)
			end
			table.insert(out, string.char(table.unpack(bytes)))
			index += run
		end
		return table.concat(out)
	end
	local function cellIndex(x, y, z)
		return y * 1024 + z * 32 + x
	end
	local cells = {}
	-- Kolom (2,3): Grass y=0 penuh + y=1 occ 127 -> permukaan
	-- 4 + 128/256*4 = 6.
	cells[cellIndex(2, 0, 3)] = { mat = 2 }
	cells[cellIndex(2, 1, 3)] = { mat = 2, occ = 127 }
	-- Kolom (3,3): Sand y=0 occ 63 -> permukaan 1.
	cells[cellIndex(3, 0, 3)] = { mat = 6, occ = 63 }
	-- Kolom (4,3): Mud y=0 penuh (bed 4), Water y=1 occ 191 ->
	-- permukaan air 4 + 192/256*4 = 7.
	cells[cellIndex(4, 0, 3)] = { mat = 12 }
	cells[cellIndex(4, 1, 3)] = { mat = 1, occ = 191 }
	-- Kolom (5,3): Grass y=0 occ 63 (permukaan 1) + shoreline
	-- water 191 -> permukaan air kira-kira 3.
	cells[cellIndex(5, 0, 3)] = { mat = 2, occ = 63, shore = 191 }
	-- Kolom (6,3): Water menggantung tanpa solid di bawahnya.
	cells[cellIndex(6, 1, 3)] = { mat = 1 }

	local game, workspace = newPlace()
	local terrain = roblox.Instance.new("Terrain")
	terrain.Name = "Terrain"
	terrain.SmoothGrid = encodeChunk(cells)
	terrain.WaterTransparency = 0.5
	terrain.Parent = workspace
	local ok, bundle, _, err = exportPlace(game, "terrain")
	check(ok, "E: terrain export"
		.. (if ok then "" else " (stderr: " .. tostring(err) .. ")"))
	if ok then
		local proxy = bundle.terrainProxy
		check(proxy ~= nil and proxy.cellSize == 4,
			"E: terrainProxy cellSize 4 dari voxel")
		-- Bbox kolom x 2..6, z 3..3: grid 5 kolom diduplikasi
		-- jadi 2 baris; pusat kolom pertama (2*4+2, 3*4+2).
		check(proxy ~= nil and #proxy.heights == 2 and #proxy.heights[1] == 5
			and proxy.bounds.min[1] == 10 and proxy.bounds.min[3] == 14,
			"E: grid 5x2, bounds pusat kolom tepi")
		check(proxy ~= nil and proxy.heights[1][1] == 6
			and proxy.materials[1][1] == "Grass",
			"E: kolom Grass permukaan occupancy persis")
		check(proxy ~= nil and proxy.heights[1][2] == 1
			and proxy.materials[1][2] == "Sand",
			"E: kolom Sand setengah occupancy")
		check(proxy ~= nil and proxy.heights[1][3] == 4
			and proxy.materials[1][3] == "Water"
			and proxy.waterHeights ~= nil and proxy.waterHeights[1][3] == 7,
			"E: kolom Water heights=bed, waterHeights=permukaan")
		check(proxy ~= nil and proxy.heights[1][4] == 1
			and proxy.materials[1][4] == "Water"
			and proxy.waterHeights[1][4] == 3,
			"E: shoreline water byte jadi permukaan air")
		check(proxy ~= nil and proxy.materials[1][5] == "Water"
			and proxy.solidMask ~= nil
			and proxy.solidMask[1][5] == false
			and proxy.solidMask[1][3] == true
			and proxy.solidMask[2][1] == false,
			"E: solidMask water-over-void + baris duplikat false")
		local warned, cut = false, false
		for _, warning in bundle.warnings or {} do
			if warning.code == "terrain-heightfield" then warned = true end
			if warning.code == "unsupported-class" then cut = true end
		end
		check(warned and not cut,
			"E: warning heightfield, Terrain tidak lagi cut-list")
		local terrainOut = byId(bundle)["game/workspace/terrain"]
		check(terrainOut ~= nil and terrainOut.properties ~= nil
			and math.abs(terrainOut.properties.WaterTransparency - 0.5) < 1e-6,
			"E: WaterTransparency ikut diekspor")
	end

	-- Terrain kosong + blob rusak: proxy null, warning jelas,
	-- ekspor tidak gagal.
	local game2, workspace2 = newPlace()
	local empty = roblox.Instance.new("Terrain")
	empty.Name = "Terrain"
	empty.Parent = workspace2
	local ok2, bundle2 = exportPlace(game2, "terrain-empty")
	check(ok2 and bundle2.terrainProxy == nil,
		"E: Terrain kosong -> terrainProxy null")
	local game3, workspace3 = newPlace()
	local broken = roblox.Instance.new("Terrain")
	broken.Name = "Terrain"
	broken.SmoothGrid = "\1\5\255\255"
	broken.Parent = workspace3
	local ok3, bundle3 = exportPlace(game3, "terrain-broken")
	local decodeWarned = false
	if ok3 then
		for _, warning in bundle3.warnings or {} do
			if warning.code == "terrain-decode-failed" then
				decodeWarned = true
			end
		end
	end
	check(ok3 and bundle3.terrainProxy == nil and decodeWarned,
		"E: SmoothGrid rusak -> null + warning, ekspor tetap jalan")
	-- Header versi tak didukung bukan terrain kosong.
	local game4, workspace4 = newPlace()
	local future = roblox.Instance.new("Terrain")
	future.Name = "Terrain"
	future.SmoothGrid = "\2\5"
	future.Parent = workspace4
	local ok4, bundle4 = exportPlace(game4, "terrain-header")
	local headerWarned, emptyWarned = false, false
	if ok4 then
		for _, warning in bundle4.warnings or {} do
			if warning.code == "terrain-decode-failed" then headerWarned = true end
			if warning.code == "terrain-empty" then emptyWarned = true end
		end
	end
	check(ok4 and bundle4.terrainProxy == nil and headerWarned and not emptyWarned,
		"E: header SmoothGrid tak didukung -> decode-failed, bukan empty")

	-- Agregasi factor=2 (lebar 257 kolom): blok campuran Grass
	-- permukaan 4 + Water-over-void permukaan 12 tidak boleh
	-- menghapus support daratan (review Sol loop2).
	local chunks = {}
	for chunkIdx = 0, 8 do
		local chunkCells = {}
		for lx = 0, 31 do
			chunkCells[cellIndex(lx, 0, 3)] = { mat = 2 }
		end
		if chunkIdx == 0 then
			chunkCells[cellIndex(3, 0, 3)] = nil
			chunkCells[cellIndex(3, 2, 3)] = { mat = 1 }
		end
		local encoded = encodeChunk(chunkCells)
		if chunkIdx == 0 then
			table.insert(chunks, encoded)
		else
			-- Delta chunk (1,0,0) ter-interleave + data chunk.
			table.insert(chunks,
				"\0\0\0\0\0\0\0\0\0\1\0\0" .. string.sub(encoded, 15))
		end
	end
	local game5, workspace5 = newPlace()
	local wide = roblox.Instance.new("Terrain")
	wide.Name = "Terrain"
	wide.SmoothGrid = table.concat(chunks)
	wide.Parent = workspace5
	local ok5, bundle5 = exportPlace(game5, "terrain-aggregate")
	local proxy5 = if ok5 then bundle5.terrainProxy else nil
	check(proxy5 ~= nil and proxy5.cellSize == 8
		and proxy5.materials[1][2] == "Water"
		and proxy5.heights[1][2] == 4
		and proxy5.solidMask ~= nil and proxy5.solidMask[1][2] == true,
		"E: agregasi blok campuran heights=solid tertinggi, support utuh")
end

-- ------------------------------------------------------------ case F
-- Properti lampu terarah harus ikut ekspor, termasuk enum Face.
do
	local game, workspace = newPlace()
	local part = addPart(workspace, "Emitter", "light-parent")
	for i, class in { "SpotLight", "SurfaceLight" } do
		local light = roblox.Instance.new(class)
		light.Name = class
		light.Brightness = i + 1
		light.Range = 20 + i
		light.Color = roblox.Color3.new(0.25, 0.5, 0.75)
		light.Shadows = true
		light.Enabled = false
		light.Angle = 35 * i
		light.Face = if i == 1 then roblox.Enum.NormalId.Right else roblox.Enum.NormalId.Bottom
		light.Parent = part
	end
	local ok, bundle, _, err = exportPlace(game, "directional-lights")
	check(ok, "F: lampu terarah diekspor" .. (if ok then "" else " (stderr: " .. tostring(err) .. ")"))
	if ok then
		local map = byId(bundle)
		for i, class in { "SpotLight", "SurfaceLight" } do
			local inst = map["game/workspace/emitter/" .. string.lower(class)]
			local p = (inst and inst.properties) or {}
			check(inst ~= nil and inst.className == class and inst.parentId == "game/workspace/emitter",
				"F: kelas + parent " .. class)
			check(p.Brightness == i + 1 and p.Range == 20 + i and p.Shadows == true
				and p.Enabled == false and p.Angle == 35 * i, "F: scalar " .. class)
			check(p.Color ~= nil and p.Color["$type"] == "Color3" and p.Color.value[1] == 0.25
				and p.Color.value[2] == 0.5 and p.Color.value[3] == 0.75, "F: Color " .. class)
			check(p.Face ~= nil and p.Face["$type"] == "Enum" and p.Face.value.enum == "NormalId"
				and p.Face.value.name == (if i == 1 then "Right" else "Bottom"), "F: Face " .. class)
		end
	end
end


-- ------------------------------------------------------------ case G
-- Efek visual (ADR-0049): properti non-default ParticleEmitter/
-- Beam/Trail ikut ekspor, Ref Attachment0/1, sequence/range/enum,
-- dan tidak ada warning cut-list untuk tiga kelas ini.
do
	local game, workspace = newPlace()
	local part = addPart(workspace, "FxPart", "fx-parent")
	local att0 = roblox.Instance.new("Attachment")
	att0.Name = "A0"
	att0.Position = roblox.Vector3.new(0, 2, 0)
	att0.Parent = part
	local att1 = roblox.Instance.new("Attachment")
	att1.Name = "A1"
	att1.Position = roblox.Vector3.new(6, 2, 0)
	att1.Parent = part
	local emitter = roblox.Instance.new("ParticleEmitter")
	emitter.Name = "Sparks"
	emitter.Rate = 42
	emitter.Lifetime = roblox.NumberRange.new(1, 2)
	emitter.Speed = roblox.NumberRange.new(3, 9)
	emitter.SpreadAngle = roblox.Vector2.new(30, 45)
	emitter.Shape = roblox.Enum.ParticleEmitterShape.Sphere
	emitter.Color = roblox.ColorSequence.new({
		roblox.ColorSequenceKeypoint.new(0, roblox.Color3.new(1, 0.5, 0)),
		roblox.ColorSequenceKeypoint.new(1, roblox.Color3.new(1, 0, 0)),
	})
	emitter.Size = roblox.NumberSequence.new({
		roblox.NumberSequenceKeypoint.new(0, 0.8, 0.1),
		roblox.NumberSequenceKeypoint.new(1, 0.2, 0),
	})
	emitter.LightEmission = 1
	emitter.Parent = att0
	local beam = roblox.Instance.new("Beam")
	beam.Name = "FxBeam"
	beam.Attachment0 = att0
	beam.Attachment1 = att1
	beam.Width0 = 0.8
	beam.Width1 = 0.3
	beam.CurveSize0 = 4
	beam.FaceCamera = true
	beam.TextureMode = roblox.Enum.TextureMode.Wrap
	beam.Parent = workspace
	local trail = roblox.Instance.new("Trail")
	trail.Name = "FxTrail"
	trail.Attachment0 = att0
	trail.Attachment1 = att1
	trail.Lifetime = 3
	trail.MinLength = 0.5
	trail.WidthScale = roblox.NumberSequence.new({
		roblox.NumberSequenceKeypoint.new(0, 1, 0),
		roblox.NumberSequenceKeypoint.new(1, 0, 0),
	})
	trail.Parent = part
	-- Preset klasik (ADR-0056): properti non-default ikut ekspor.
	local fire = roblox.Instance.new("Fire")
	fire.Name = "FxFire"
	fire.Heat = 14
	fire.Size = 7
	fire.Color = roblox.Color3.new(1, 0.25, 0)
	fire.SecondaryColor = roblox.Color3.new(0.5, 0.1, 0)
	fire.Parent = part
	local smoke = roblox.Instance.new("Smoke")
	smoke.Name = "FxSmoke"
	smoke.Opacity = 0.85
	smoke.RiseVelocity = 3
	smoke.Size = 2
	smoke.Color = roblox.Color3.new(0.2, 0.2, 0.25)
	smoke.Parent = part
	local sparkles = roblox.Instance.new("Sparkles")
	sparkles.Name = "FxSparkles"
	sparkles.SparkleColor = roblox.Color3.new(0, 0.9, 1)
	sparkles.TimeScale = 0.5
	sparkles.Parent = part
	local orphan = roblox.Instance.new("Beam")
	orphan.Name = "OrphanBeam"
	orphan.Parent = workspace
	local ok, bundle, _, err = exportPlace(game, "effects")
	check(ok, "G: efek diekspor" .. (if ok then "" else " (stderr: " .. tostring(err) .. ")"))
	if ok then
		local map = byId(bundle)
		local sparks = map["game/workspace/fxpart/a0/sparks"]
		local sp = (sparks and sparks.properties) or {}
		check(sparks ~= nil and sparks.className == "ParticleEmitter",
			"G: kelas + parent ParticleEmitter")
		check(sp.Rate == 42 and sp.LightEmission == 1, "G: scalar emitter")
		check(sp.Lifetime ~= nil and sp.Lifetime["$type"] == "NumberRange"
			and sp.Lifetime.value.min == 1 and sp.Lifetime.value.max == 2,
			"G: Lifetime NumberRange")
		check(sp.Shape ~= nil and sp.Shape.value.enum == "ParticleEmitterShape"
			and sp.Shape.value.name == "Sphere", "G: Shape enum")
		check(sp.Color ~= nil and sp.Color["$type"] == "ColorSequence"
			and sp.Color.value[1][1] == 0 and sp.Color.value[1][2][2] == 0.5,
			"G: Color sequence tuple")
		check(sp.Size ~= nil and sp.Size["$type"] == "NumberSequence"
			and math.abs(sp.Size.value[1][2] - 0.8) < 0.001
			and math.abs(sp.Size.value[1][3] - 0.1) < 0.001,
			"G: Size sequence + envelope")
		local fxBeam = map["game/workspace/fxbeam"]
		local bp = (fxBeam and fxBeam.properties) or {}
		check(bp.Attachment0 ~= nil and bp.Attachment0["$type"] == "Ref"
			and bp.Attachment0.value == "game/workspace/fxpart/a0",
			"G: Beam Attachment0 Ref")
		check(bp.Attachment1 ~= nil
			and bp.Attachment1.value == "game/workspace/fxpart/a1",
			"G: Beam Attachment1 Ref")
		check(math.abs(bp.Width0 - 0.8) < 0.001 and bp.FaceCamera == true
			and bp.TextureMode.value.name == "Wrap", "G: scalar/enum beam")
		local fxTrail = map["game/workspace/fxpart/fxtrail"]
		local tp = (fxTrail and fxTrail.properties) or {}
		check(tp.Lifetime == 3 and tp.MinLength == 0.5
			and tp.WidthScale.value[2][2] == 0, "G: Trail scalar + WidthScale")
		check(tp.Attachment0 ~= nil
			and tp.Attachment0.value == "game/workspace/fxpart/a0",
			"G: Trail Attachment0 Ref")
		local orphanBeam = map["game/workspace/orphanbeam"]
		local op = (orphanBeam and orphanBeam.properties) or {}
		-- Ref nil = default: exporter non-default-only menghilangkannya
		-- (renderer/save-back memakai default nil).
		check(op.Attachment0 == nil,
			"G: Attachment0 nil default dihilangkan")
		local cutWarned = false
		for _, warning in bundle.warnings or {} do
			if warning.code == "unsupported-class"
				and (string.find(warning.message, "ParticleEmitter")
					or string.find(warning.message, "Beam")
					or string.find(warning.message, "Trail")
					or string.find(warning.message, "Fire")
					or string.find(warning.message, "Smoke")
					or string.find(warning.message, "Sparkles")) then
				cutWarned = true
			end
		end
		local fxFire = map["game/workspace/fxpart/fxfire"]
		local fp = (fxFire and fxFire.properties) or {}
		check(fp.Heat == 14 and fp.Size == 7
			and fp.Color ~= nil and fp.Color.value[2] == 0.25
			and fp.SecondaryColor ~= nil
			and fp.SecondaryColor.value[1] == 0.5,
			"G: Fire Heat/Size/Color/SecondaryColor")
		local fxSmoke = map["game/workspace/fxpart/fxsmoke"]
		local smp = (fxSmoke and fxSmoke.properties) or {}
		check(math.abs(smp.Opacity - 0.85) < 0.001
			and smp.RiseVelocity == 3 and smp.Size == 2
			and smp.Color ~= nil and smp.Color.value[3] == 0.25,
			"G: Smoke Opacity/RiseVelocity/Size/Color")
		local fxSparkles = map["game/workspace/fxpart/fxsparkles"]
		local skp = (fxSparkles and fxSparkles.properties) or {}
		check(skp.SparkleColor ~= nil
			and math.abs(skp.SparkleColor.value[2] - 0.9) < 0.001
			and skp.TimeScale == 0.5,
			"G: Sparkles SparkleColor/TimeScale")
		check(not cutWarned, "G: tanpa warning cut-list efek")
	end
end

-- ------------------------------------------------------------ case H
-- Mesh lokal (ADR-0050): MeshPart/SpecialMesh FileMesh/Block/Cylinder
-- properti non-default, manifest asset-map lokal valid, path cloud
-- ditolak jadi placeholder, konflik kind placeholder, tanpa cut-list.
do
	local game, workspace = newPlace()
	local mp = roblox.Instance.new("MeshPart")
	mp.Name = "StarPart"
	mp.MeshId = "rbxassetid://111"
	mp.TextureID = "rbxassetid://222"
	mp.DoubleSided = true
	mp.RenderFidelity = roblox.Enum.RenderFidelity.Precise
	mp.Parent = workspace
	local host = addPart(workspace, "Host", "host")
	local sm = roblox.Instance.new("SpecialMesh")
	sm.Name = "FileMesh"
	sm.MeshType = roblox.Enum.MeshType.FileMesh
	sm.MeshId = "rbxassetid://333"
	sm.TextureId = "rbxassetid://222"
	sm.Scale = roblox.Vector3.new(2, 1, 1)
	sm.Offset = roblox.Vector3.new(0, 1, 0)
	sm.VertexColor = roblox.Vector3.new(1, 0.5, 0)
	sm.Parent = host
	local block = roblox.Instance.new("BlockMesh")
	block.Name = "Block"
	block.Bevel = 0.2
	block.Parent = host
	local cyl = roblox.Instance.new("CylinderMesh")
	cyl.Name = "Cyl"
	cyl.Bulge = 0.3
	cyl.Parent = workspace
	local conflict = roblox.Instance.new("Decal")
	conflict.Name = "ConflictDecal"
	conflict.Texture = "rbxassetid://111"
	conflict.Parent = host
	local rbxlPath = workDir .. "/mesh.rbxl"
	local jsonPath = workDir .. "/mesh.json"
	local mapPath = workDir .. "/mesh-assets.json"
	fs.writeFile(rbxlPath, roblox.serializePlace(game))
	fs.writeFile(mapPath, serde.encode("json", {
		["rbxassetid://111"] = "assets-local/star.obj",
		["rbxassetid://222"] = "assets-local/checker.png",
		["rbxassetid://333"] = "https://example.com/wedge.gltf",
	}))
	local result = process.exec(luneBin, {
		"run", "tools/exporter/export.luau", "--", rbxlPath, jsonPath,
		"--deterministic", "--asset-map", mapPath,
	})
	check(result.ok, "H: mesh diekspor" .. (if result.ok then "" else " (stderr: " .. tostring(result.stderr) .. ")"))
	if result.ok then
		local bundle = serde.decode("json", fs.readFile(jsonPath))
		local map = byId(bundle)
		local mpProps = (map["game/workspace/starpart"] or {}).properties or {}
		check(mpProps.MeshId == "rbxassetid://111" and mpProps.TextureID == "rbxassetid://222"
			and mpProps.DoubleSided == true
			and mpProps.RenderFidelity.value.name == "Precise", "H: MeshPart props")
		local smProps = (map["game/workspace/host/filemesh"] or {}).properties or {}
		check(smProps.MeshType.value.name == "FileMesh"
			and smProps.Scale.value[1] == 2 and smProps.Offset.value[2] == 1
			and smProps.VertexColor.value[2] == 0.5, "H: SpecialMesh props")
		local blockProps = (map["game/workspace/host/block"] or {}).properties or {}
		local cylProps = (map["game/workspace/cyl"] or {}).properties or {}
		check(math.abs(blockProps.Bevel - 0.2) < 0.001
			and math.abs(cylProps.Bulge - 0.3) < 0.001, "H: Bevel/Bulge")
		local assets = {}
		for _, asset in bundle.assets do assets[asset.assetId] = asset end
		check(assets["rbxassetid://111"].placeholder == true,
			"H: konflik kind mesh/image jadi placeholder")
		check(assets["rbxassetid://222"].placeholder == false
			and assets["rbxassetid://222"].localPath == "assets-local/checker.png",
			"H: asset-map lokal valid")
		check(assets["rbxassetid://333"].placeholder == true,
			"H: asset-map cloud ditolak placeholder")
		local codes = {}
		for _, warning in bundle.warnings or {} do codes[warning.code] = true end
		check(codes["asset-kind-conflict"] and codes["asset-map-invalid"]
			and not codes["unsupported-class"], "H: warning konflik/invalid, tanpa cut-list")
	end
end


-- ------------------------------------------------------------ case I
-- Audio lokal (ADR-0051): Sound/SoundGroup/SoundService properti
-- non-default + Ref SoundGroup, asset-map .wav lokal valid,
-- path cloud/ekstensi salah ditolak placeholder, tanpa cut-list.
do
	local game, workspace = newPlace()
	local soundService = roblox.Instance.new("SoundService")
	soundService.Name = "SoundService"
	soundService.RolloffScale = 2
	soundService.Parent = game
	local group = roblox.Instance.new("SoundGroup")
	group.Name = "Music"
	group.Volume = 0.8
	group.Parent = soundService
	local host = addPart(workspace, "Speaker", "speaker")
	local sound = roblox.Instance.new("Sound")
	sound.Name = "Tone"
	sound.SoundId = "rbxassetid://444"
	sound.Volume = 1
	sound.Looped = true
	sound.Playing = true
	sound.PlaybackSpeed = 1.5
	sound.RollOffMode = roblox.Enum.RollOffMode.Linear
	sound.RollOffMinDistance = 5
	sound.RollOffMaxDistance = 25
	sound.SoundGroup = group
	sound.Parent = host
	local bad = roblox.Instance.new("Sound")
	bad.Name = "BadTone"
	bad.SoundId = "rbxassetid://555"
	bad.Parent = host
	local rbxlPath = workDir .. "/sound.rbxl"
	local jsonPath = workDir .. "/sound.json"
	local mapPath = workDir .. "/sound-assets.json"
	fs.writeFile(rbxlPath, roblox.serializePlace(game))
	fs.writeFile(mapPath, serde.encode("json", {
		["rbxassetid://444"] = "assets-local/tone.wav",
		["rbxassetid://555"] = "assets-local/tone.exe",
	}))
	local result = process.exec(luneBin, {
		"run", "tools/exporter/export.luau", "--", rbxlPath, jsonPath,
		"--deterministic", "--asset-map", mapPath,
	})
	check(result.ok, "I: sound diekspor" .. (if result.ok then "" else " (stderr: " .. tostring(result.stderr) .. ")"))
	if result.ok then
		local bundle = serde.decode("json", fs.readFile(jsonPath))
		local map = byId(bundle)
		local props = (map["game/workspace/speaker/tone"] or {}).properties or {}
		check(props.SoundId == "rbxassetid://444" and props.Volume == 1
			and props.Looped == true and props.Playing == true
			and math.abs(props.PlaybackSpeed - 1.5) < 0.001
			and props.RollOffMode.value.name == "Linear"
			and props.RollOffMinDistance == 5 and props.RollOffMaxDistance == 25,
			"I: Sound props")
		check(props.SoundGroup ~= nil
			and props.SoundGroup.value == "game/soundservice/music",
			"I: SoundGroup Ref")
		local groupProps = (map["game/soundservice/music"] or {}).properties or {}
		local serviceProps = (map["game/soundservice"] or {}).properties or {}
		check(math.abs(groupProps.Volume - 0.8) < 0.001
			and serviceProps.RolloffScale == 2, "I: SoundGroup/SoundService props")
		local assets = {}
		for _, asset in bundle.assets do assets[asset.assetId] = asset end
		check(assets["rbxassetid://444"].kind == "sound"
			and assets["rbxassetid://444"].placeholder == false
			and assets["rbxassetid://444"].localPath == "assets-local/tone.wav",
			"I: asset-map wav lokal valid")
		check(assets["rbxassetid://555"].placeholder == true,
			"I: asset-map ekstensi salah ditolak placeholder")
		local codes = {}
		for _, warning in bundle.warnings or {} do codes[warning.code] = true end
		check(codes["asset-map-invalid"] and not codes["unsupported-class"]
			and not codes["unknown-class"], "I: warning invalid, tanpa cut-list/unknown")
	end
end

-- J. Animasi lokal (ADR-0052): Animation/Animator/KS/Keyframe/
-- Pose/Marker diekspor; AnimationId masuk manifest kind
-- animation, asset-map .json valid, ekstensi salah placeholder.
do
	local game, workspace = newPlace()
	local replicated = roblox.Instance.new("ReplicatedStorage")
	replicated.Name = "ReplicatedStorage"
	replicated.Parent = game
	local npc = roblox.Instance.new("Model")
	npc.Name = "Npc"
	npc.Parent = workspace
	local humanoid = roblox.Instance.new("Humanoid")
	humanoid.Parent = npc
	local animator = roblox.Instance.new("Animator")
	animator.Parent = humanoid
	local wave = roblox.Instance.new("Animation")
	wave.Name = "Wave"
	wave.AnimationId = "rbxassetid://777"
	wave.Parent = animator
	local missing = roblox.Instance.new("Animation")
	missing.Name = "Missing"
	missing.AnimationId = "rbxassetid://888"
	missing.Parent = replicated
	local ks = roblox.Instance.new("KeyframeSequence")
	ks.Name = "Step"
	ks.Loop = false
	ks.Priority = roblox.Enum.AnimationPriority.Movement
	ks.AuthoredHipHeight = 3
	ks.Parent = replicated
	local kf = roblox.Instance.new("Keyframe")
	kf.Name = "StepPeak"
	kf.Time = 0.5
	kf.Parent = ks
	local pose = roblox.Instance.new("Pose")
	pose.Name = "RightUpperArm"
	pose.Weight = 0.5
	pose.EasingStyle = roblox.Enum.PoseEasingStyle.Cubic
	pose.EasingDirection = roblox.Enum.PoseEasingDirection.Out
	pose.Parent = kf
	local marker = roblox.Instance.new("KeyframeMarker")
	marker.Name = "Step"
	marker.Value = "peak"
	marker.Parent = kf
	local rbxlPath = workDir .. "/animation.rbxl"
	local jsonPath = workDir .. "/animation.json"
	local mapPath = workDir .. "/animation-assets.json"
	fs.writeFile(rbxlPath, roblox.serializePlace(game))
	fs.writeFile(mapPath, serde.encode("json", {
		["rbxassetid://777"] = "assets-local/wave.json",
		["rbxassetid://888"] = "assets-local/wave.wav",
	}))
	local result = process.exec(luneBin, {
		"run", "tools/exporter/export.luau", "--", rbxlPath, jsonPath,
		"--deterministic", "--asset-map", mapPath,
	})
	check(result.ok, "J: animasi diekspor" .. (if result.ok then "" else " (stderr: " .. tostring(result.stderr) .. ")"))
	if result.ok then
		local bundle = serde.decode("json", fs.readFile(jsonPath))
		local map = byId(bundle)
		local waveProps = (map["game/workspace/npc/humanoid/animator/wave"] or {}).properties or {}
		check(waveProps.AnimationId == "rbxassetid://777", "J: Animation props")
		local ksProps = (map["game/replicatedstorage/step"] or {}).properties or {}
		check(ksProps.Loop == false and ksProps.Priority.value.name == "Movement"
			and ksProps.AuthoredHipHeight == 3, "J: KeyframeSequence props")
		local kfProps = (map["game/replicatedstorage/step/steppeak"] or {}).properties or {}
		local poseProps = (map["game/replicatedstorage/step/steppeak/rightupperarm"] or {}).properties or {}
		local markerProps = (map["game/replicatedstorage/step/steppeak/step"] or {}).properties or {}
		check(kfProps.Time == 0.5 and poseProps.Weight == 0.5
			and poseProps.EasingStyle.value.name == "Cubic"
			and poseProps.EasingDirection.value.name == "Out"
			and poseProps.CFrame ~= nil and markerProps.Value == "peak",
			"J: Keyframe/Pose/Marker props")
		local assets = {}
		for _, asset in bundle.assets do assets[asset.assetId] = asset end
		check(assets["rbxassetid://777"].kind == "animation"
			and assets["rbxassetid://777"].placeholder == false
			and assets["rbxassetid://777"].localPath == "assets-local/wave.json",
			"J: asset-map json lokal valid")
		check(assets["rbxassetid://888"].placeholder == true,
			"J: asset-map ekstensi salah ditolak placeholder")
		local codes = {}
		for _, warning in bundle.warnings or {} do codes[warning.code] = true end
		check(codes["asset-map-invalid"] and not codes["unsupported-class"]
			and not codes["unknown-class"], "J: warning invalid, tanpa cut-list/unknown")
	end
end


-- K. Constraint physics lokal (ADR-0053): sembilan kelas
-- diekspor dengan refs/enum/properti authored, tanpa cut-list.
-- Weld/Motor6D tetap cut-list (di luar scope slice16).
do
	local game, workspace = newPlace()
	workspace.Gravity = 100
	workspace.FallenPartsDestroyHeight = -100
	local function mkPart(name, x, anchored)
		local part = roblox.Instance.new("Part")
		part.Name = name
		part.Anchored = anchored
		part.CFrame = roblox.CFrame.new(x, 6, 0)
		part.Size = roblox.Vector3.new(2, 2, 2)
		part.Parent = workspace
		return part
	end
	local function mkAtt(part, name)
		local att = roblox.Instance.new("Attachment")
		att.Name = name
		att.Parent = part
		return att
	end
	local a = mkPart("AnchorA", 0, true)
	local b = mkPart("BodyB", 4, false)
	b.Velocity = roblox.Vector3.new(1, 2, 3)
	local attA = mkAtt(a, "AttA")
	local attB = mkAtt(b, "AttB")
	local function mk(className, name, props)
		local inst = roblox.Instance.new(className)
		inst.Name = name
		for key, value in props do inst[key] = value end
		inst.Parent = workspace
		return inst
	end
	mk("WeldConstraint", "Weld", { Part0 = a, Part1 = b })
	mk("HingeConstraint", "Hinge", {
		Attachment0 = attA, Attachment1 = attB,
		ActuatorType = roblox.Enum.ActuatorType.Servo,
		AngularSpeed = 2, TargetAngle = 60,
		ServoMaxTorque = 5000, LimitsEnabled = true,
	})
	mk("SpringConstraint", "Spring", {
		Attachment0 = attA, Attachment1 = attB,
		FreeLength = 3, Stiffness = 800, Damping = 40,
	})
	mk("RopeConstraint", "Rope", {
		Attachment0 = attA, Attachment1 = attB, Length = 7,
		WinchEnabled = true, WinchTarget = 3,
	})
	mk("RodConstraint", "Rod", {
		Attachment0 = attA, Attachment1 = attB, Length = 4,
		LimitsEnabled = true, LimitAngle0 = 60,
	})
	mk("BallSocketConstraint", "Ball", {
		Attachment0 = attA, Attachment1 = attB,
		LimitsEnabled = true, UpperAngle = 30,
		TwistLimitsEnabled = true, MaxFrictionTorque = 25,
	})
	mk("PrismaticConstraint", "Prism", {
		Attachment0 = attA, Attachment1 = attB,
		ActuatorType = roblox.Enum.ActuatorType.Motor,
		Speed = 3, MotorMaxForce = 5000,
	})
	mk("CylindricalConstraint", "Cyl", {
		Attachment0 = attA, Attachment1 = attB,
		ActuatorType = roblox.Enum.ActuatorType.Servo,
		AngularActuatorType = roblox.Enum.ActuatorType.Motor,
		TargetPosition = 2, AngularSpeed = 1,
		InclinationAngle = 10,
	})
	mk("Torque", "TorqueZ", {
		Attachment0 = attB,
		RelativeTo = roblox.Enum.ActuatorRelativeTo.World,
		Torque = roblox.Vector3.new(0, 0, 250),
	})
	mk("Weld", "LegacyWeld", { Part0 = a, Part1 = b })
	local ok, bundle, _, stderr = exportPlace(game, "constraints")
	check(ok, "K: constraint diekspor"
		.. (if ok then "" else " (stderr: " .. tostring(stderr) .. ")"))
	if ok then
		local map = byId(bundle)
		local function props(id)
			return (map[id] or {}).properties or {}
		end
		local ws = props("game/workspace")
		check(ws.Gravity == 100
			and ws.FallenPartsDestroyHeight == -100,
			"K: Workspace Gravity/FallenPartsDestroyHeight")
		local bodyProps = props("game/workspace/bodyb")
		check(bodyProps.Velocity ~= nil
			and bodyProps.Velocity.value[1] == 1,
			"K: BasePart Velocity")
		local weld = props("game/workspace/weld")
		check(weld.Part0.value == "game/workspace/anchora"
			and weld.Part1.value == "game/workspace/bodyb",
			"K: WeldConstraint refs")
		local hinge = props("game/workspace/hinge")
		check(hinge.Attachment0.value
				== "game/workspace/anchora/atta"
			and hinge.ActuatorType.value.name == "Servo"
			and hinge.TargetAngle == 60
			and hinge.ServoMaxTorque == 5000,
			"K: HingeConstraint props/enum/ref")
		local spring = props("game/workspace/spring")
		check(spring.FreeLength == 3 and spring.Stiffness == 800
			and spring.Damping == 40, "K: SpringConstraint props")
		local rope = props("game/workspace/rope")
		check(rope.Length == 7 and rope.WinchEnabled == true
			and rope.WinchTarget == 3, "K: RopeConstraint props")
		local rod = props("game/workspace/rod")
		check(rod.Length == 4 and rod.LimitAngle0 == 60,
			"K: RodConstraint props")
		local ball = props("game/workspace/ball")
		-- MaxFrictionTorque/WeldConstraint.Enabled tidak terbaca
		-- refleksi Lune (missing default) dan hilang saat
		-- serializePlace Lune: exporter wajib warning, bukan
		-- diam-diam. Nilai authored bundle tetap didukung host.
		local unreadable = {}
		for _, warning in bundle.warnings or {} do
			if warning.code == "property-unreadable" then
				unreadable[warning.instanceId] = true
			end
		end
		check(ball.UpperAngle == 30
			and unreadable["game/workspace/ball"] == true,
			"K: BallSocketConstraint props + warning refleksi Lune")
		local prism = props("game/workspace/prism")
		check(prism.ActuatorType.value.name == "Motor"
			and prism.Speed == 3 and prism.MotorMaxForce == 5000,
			"K: PrismaticConstraint props")
		local cyl = props("game/workspace/cyl")
		check(cyl.AngularActuatorType.value.name == "Motor"
			and cyl.TargetPosition == 2
			and cyl.InclinationAngle == 10,
			"K: CylindricalConstraint props")
		local torque = props("game/workspace/torquez")
		check(torque.RelativeTo.value.name == "World"
			and torque.Torque.value[3] == 250
			and torque.Attachment0.value
				== "game/workspace/bodyb/attb",
			"K: Torque props/enum/ref")
		local unsupported = {}
		for _, warning in bundle.warnings or {} do
			if warning.code == "unsupported-class" then
				unsupported[warning.instanceId] = true
			end
		end
		check(unsupported["game/workspace/legacyweld"] == true
			and not unsupported["game/workspace/weld"]
			and not unsupported["game/workspace/hinge"]
			and not unsupported["game/workspace/torquez"],
			"K: Weld cut-list, constraint slice16 tidak")
	end
end


-- L. GUI advanced lokal (ADR-0054): ScrollingFrame/layout/
-- modifier/TextBox/ImageButton/ViewportFrame+WorldModel+Camera
-- diekspor dengan enum/Rect/Vector2/asset; CurrentCamera tidak
-- terbaca refleksi Lune = warning property-unreadable jujur.
do
	local game = newPlace()
	local starterGui = roblox.Instance.new("StarterGui")
	starterGui.Name = "StarterGui"
	starterGui.Parent = game
	local function mk(parent, className, name, props)
		local inst = roblox.Instance.new(className)
		inst.Name = name
		for key, value in props or {} do inst[key] = value end
		inst.Parent = parent
		return inst
	end
	local gui = mk(starterGui, "ScreenGui", "GuiAdvanced")
	local scroll = mk(gui, "ScrollingFrame", "ScrollList", {
		Size = roblox.UDim2.new(0, 270, 0, 330),
		AutomaticCanvasSize = roblox.Enum.AutomaticSize.Y,
		ScrollingDirection = roblox.Enum.ScrollingDirection.Y,
		ElasticBehavior = roblox.Enum.ElasticBehavior.Never,
		ScrollBarThickness = 10,
		ScrollBarImageColor3 = roblox.Color3.new(0, 0.8, 1),
		VerticalScrollBarPosition =
			roblox.Enum.VerticalScrollBarPosition.Left,
		VerticalScrollBarInset = roblox.Enum.ScrollBarInset.ScrollBar,
		HorizontalScrollBarInset = roblox.Enum.ScrollBarInset.Always,
		TopImage = "rbxassetid://2001",
	})
	mk(scroll, "UIListLayout", "Layout", {
		Padding = roblox.UDim.new(0, 6),
		SortOrder = roblox.Enum.SortOrder.LayoutOrder,
		ItemLineAlignment = roblox.Enum.ItemLineAlignment.Center,
	})
	mk(scroll, "UIPadding", "Padding", {
		PaddingLeft = roblox.UDim.new(0, 8),
		PaddingTop = roblox.UDim.new(0, 8),
	})
	local gridFrame = mk(gui, "Frame", "GridFrame")
	mk(gridFrame, "UIGridLayout", "Layout", {
		CellSize = roblox.UDim2.new(0, 86, 0, 56),
		CellPadding = roblox.UDim2.new(0, 8, 0, 8),
	})
	mk(gui, "UICorner", "Corner", {
		CornerRadius = roblox.UDim.new(0, 12),
	})
	mk(gui, "UIStroke", "Stroke", {
		Thickness = 3,
		LineJoinMode = roblox.Enum.LineJoinMode.Bevel,
		ZIndex = 7,
	})
	mk(gui, "UIGradient", "Gradient", { Rotation = 35 })
	mk(gui, "UIScale", "Scale", { Scale = 1.15 })
	mk(gui, "TextBox", "NameBox", {
		Text = "halo", PlaceholderText = "ketik",
		ClearTextOnFocus = false,
	})
	mk(gui, "ImageButton", "PlayButton", {
		Image = "rbxassetid://1001",
		HoverImage = "rbxassetid://1002",
		PressedImage = "rbxassetid://1003",
		ImageRectOffset = roblox.Vector2.new(4, 8),
		ImageRectSize = roblox.Vector2.new(32, 32),
		SliceCenter = roblox.Rect.new(1, 2, 3, 4),
		ResampleMode = roblox.Enum.ResamplerMode.Pixelated,
	})
	local viewport = mk(gui, "ViewportFrame", "Preview", {
		Ambient = roblox.Color3.new(0.55, 0.55, 0.6),
		LightColor = roblox.Color3.new(0.8, 0.8, 0.8),
		LightDirection = roblox.Vector3.new(-1, -2, -1),
		ImageTransparency = 0.25,
	})
	local worldModel = mk(viewport, "WorldModel", "World")
	mk(worldModel, "Part", "Kubus", {
		Anchored = true,
		CFrame = roblox.CFrame.new(0, 0, 0),
		Size = roblox.Vector3.new(2, 2, 2),
		Color = roblox.Color3.new(1, 0, 0),
	})
	local camera = mk(viewport, "Camera", "Camera", {
		CFrame = roblox.CFrame.new(0, 2, 10),
		FieldOfView = 55,
		CameraType = roblox.Enum.CameraType.Scriptable,
	})
	viewport.CurrentCamera = camera
	local ok, bundle, _, stderr = exportPlace(game, "gui-advanced")
	check(ok, "L: GUI advanced diekspor"
		.. (if ok then "" else " (stderr: " .. tostring(stderr) .. ")"))
	if ok then
		local map = byId(bundle)
		local base = "game/startergui/guiadvanced"
		local function props(id)
			return (map[id] or {}).properties or {}
		end
		local scrollProps = props(base .. "/scrolllist")
		check(scrollProps.ScrollingDirection.value.name == "Y"
			and scrollProps.ElasticBehavior.value.name == "Never"
			and scrollProps.ScrollBarThickness == 10
			and scrollProps.VerticalScrollBarPosition.value.name == "Left"
			and scrollProps.VerticalScrollBarInset.value.name == "ScrollBar"
			and scrollProps.HorizontalScrollBarInset.value.name == "Always"
			and scrollProps.TopImage == "rbxassetid://2001",
			"L: ScrollingFrame props/enum")
		local listProps = props(base .. "/scrolllist/layout")
		check(listProps.ItemLineAlignment.value.name == "Center",
			"L: UIListLayout ItemLineAlignment")
		local strokeProps = props(base .. "/stroke")
		check(strokeProps.LineJoinMode.value.name == "Bevel"
			and strokeProps.ZIndex == 7,
			"L: UIStroke LineJoinMode/ZIndex")
		local boxProps = props(base .. "/namebox")
		check(boxProps.Text == "halo"
			and boxProps.PlaceholderText == "ketik"
			and boxProps.ClearTextOnFocus == false,
			"L: TextBox props")
		local buttonProps = props(base .. "/playbutton")
		check(buttonProps.HoverImage == "rbxassetid://1002"
			and buttonProps.PressedImage == "rbxassetid://1003"
			and buttonProps.ImageRectOffset.value[1] == 4
			and buttonProps.ImageRectSize.value[2] == 32
			and buttonProps.SliceCenter.value.min[1] == 1
			and buttonProps.SliceCenter.value.max[2] == 4
			and buttonProps.ResampleMode.value.name == "Pixelated",
			"L: ImageButton hover/pressed/rect/slice/resample")
		local viewportProps = props(base .. "/preview")
		check(map[base .. "/preview/world"] ~= nil
			and map[base .. "/preview/world"].className == "WorldModel"
			and map[base .. "/preview/camera"] ~= nil
			and props(base .. "/preview/camera").FieldOfView == 55
			and viewportProps.ImageTransparency == 0.25
			and viewportProps.LightDirection.value[2] == -2,
			"L: ViewportFrame/WorldModel/Camera props")
		local assets = {}
		for _, asset in bundle.assets do assets[asset.assetId] = asset end
		check(assets["rbxassetid://1002"] ~= nil
			and assets["rbxassetid://1002"].kind == "image"
			and assets["rbxassetid://2001"] ~= nil,
			"L: hover/scrollbar image masuk asset list")
		local unreadable, unknown = {}, {}
		for _, warning in bundle.warnings or {} do
			if warning.code == "property-unreadable" then
				unreadable[warning.instanceId] = true
			end
			if warning.code == "unknown-class"
				or warning.code == "unsupported-class" then
				unknown[warning.instanceId] = true
			end
		end
		check(unreadable[base .. "/preview"] == true,
			"L: CurrentCamera warning property-unreadable Lune")
		check(not unknown[base .. "/preview"]
			and not unknown[base .. "/preview/world"]
			and not unknown[base .. "/preview/camera"]
			and not unknown[base .. "/scrolllist"],
			"L: kelas GUI advanced bukan unknown/unsupported")
	end
end

-- ------------------------------------------------------------ case M
-- Input slice18 (ADR-0055): UserInputService +
-- ContextActionService adalah service runtime client tanpa
-- properti authored; exporter mengenalnya (bukan
-- unknown-class) dan tidak mengarang properti.
do
	local game, workspace = newPlace()
	addPart(workspace, "Part", "input")
	for _, className in
		{ "UserInputService", "ContextActionService" } do
		local service = roblox.Instance.new(className)
		service.Name = className
		service.Parent = game
	end
	local ok, bundle, _, stderr = exportPlace(game, "input-context")
	check(ok, "M: input services diekspor"
		.. (if ok then "" else " (stderr: " .. tostring(stderr) .. ")"))
	if ok then
		local classes, unknown = {}, {}
		for _, inst in bundle.instances do
			classes[inst.className] = inst
		end
		for _, warning in bundle.warnings or {} do
			if warning.code == "unknown-class"
				or warning.code == "unsupported-class" then
				unknown[warning.instanceId] = true
			end
		end
		local uis = classes.UserInputService
		local cas = classes.ContextActionService
		check(uis ~= nil and cas ~= nil
			and not unknown[uis.id] and not unknown[cas.id],
			"M: UIS/CAS bukan unknown/unsupported")
		check(uis.properties == nil and cas.properties == nil,
			"M: UIS/CAS tanpa properti authored karangan")
	end
end

-- ------------------------------------------------------------ case N
-- Mover slice20 (ADR-0057): delapan kelas mover diekspor
-- properti authored non-default, tanpa warning cut-list/unknown.
do
	local game, workspace = newPlace()
	local part = addPart(workspace, "MoverPart", "mover")
	local att = roblox.Instance.new("Attachment")
	att.Name = "Att"
	att.Parent = part
	local function mk(className, name, parent, props)
		local inst = roblox.Instance.new(className)
		inst.Name = name
		for key, value in props or {} do
			inst[key] = value
		end
		inst.Parent = parent
		return inst
	end
	mk("BodyVelocity", "BV", part, {
		Velocity = roblox.Vector3.new(0, 6, 0), P = 2000,
	})
	mk("BodyForce", "BF", part, {
		Force = roblox.Vector3.new(10, 1150, 0),
	})
	mk("BodyGyro", "BG", part, { P = 4000, D = 600 })
	mk("BodyPosition", "BP", part, {
		Position = roblox.Vector3.new(0, 8, 0),
	})
	mk("AlignPosition", "AP", workspace, {
		Attachment0 = att,
		Mode = roblox.Enum.PositionAlignmentMode.OneAttachment,
		Position = roblox.Vector3.new(0, 9, 0),
		MaxVelocity = 6, Responsiveness = 20,
	})
	mk("AlignOrientation", "AO", workspace, {
		Attachment0 = att,
		Mode = roblox.Enum.OrientationAlignmentMode.OneAttachment,
		MaxAngularVelocity = 2, PrimaryAxisOnly = true,
	})
	mk("LinearVelocity", "LV", workspace, {
		Attachment0 = att,
		VectorVelocity = roblox.Vector3.new(0, 5, 0),
		PlaneVelocity = roblox.Vector2.new(1, 2),
		VelocityConstraintMode =
			roblox.Enum.VelocityConstraintMode.Plane,
		ForceLimitMode = roblox.Enum.ForceLimitMode.PerAxis,
		MaxAxesForce = roblox.Vector3.new(111, 0, 333),
		MaxPlanarAxesForce = roblox.Vector2.new(44, 55),
	})
	mk("AngularVelocity", "AV", workspace, {
		Attachment0 = att,
		AngularVelocity = roblox.Vector3.new(0, 0, 3),
		MaxTorque = 10000,
	})
	local ok, bundle, _, stderr = exportPlace(game, "movers")
	check(ok, "N: mover diekspor"
		.. (if ok then "" else " (stderr: " .. tostring(stderr) .. ")"))
	if ok then
		local map = byId(bundle)
		local function props(id)
			return (map[id] or {}).properties or {}
		end
		local bv = props("game/workspace/moverpart/bv")
		check(bv.Velocity.value[2] == 6 and bv.P == 2000,
			"N: BodyVelocity props")
		local bf = props("game/workspace/moverpart/bf")
		check(bf.Force.value[2] == 1150, "N: BodyForce props")
		local bg = props("game/workspace/moverpart/bg")
		check(bg.P == 4000 and bg.D == 600, "N: BodyGyro props")
		local bp = props("game/workspace/moverpart/bp")
		check(bp.Position.value[2] == 8, "N: BodyPosition props")
		local ap = props("game/workspace/ap")
		check(ap.Mode.value.name == "OneAttachment"
			and ap.MaxVelocity == 6 and ap.Responsiveness == 20
			and ap.Attachment0.value
				== "game/workspace/moverpart/att",
			"N: AlignPosition props/enum/ref")
		local ao = props("game/workspace/ao")
		check(ao.Mode.value.name == "OneAttachment"
			and ao.MaxAngularVelocity == 2
			and ao.PrimaryAxisOnly == true,
			"N: AlignOrientation props")
		local lv = props("game/workspace/lv")
		check(lv.VectorVelocity.value[2] == 5
			and lv.PlaneVelocity.value[1] == 1
			and lv.VelocityConstraintMode.value.name == "Plane"
			and lv.ForceLimitMode.value.name == "PerAxis"
			and lv.MaxAxesForce.value[1] == 111
			and lv.MaxAxesForce.value[2] == 0
			and lv.MaxAxesForce.value[3] == 333
			and lv.MaxPlanarAxesForce.value[1] == 44
			and lv.MaxPlanarAxesForce.value[2] == 55,
			"N: LinearVelocity props/enum/Vector2/PerAxis limits")
		local av = props("game/workspace/av")
		check(av.AngularVelocity.value[3] == 3
			and av.MaxTorque == 10000,
			"N: AngularVelocity props")
		local bad = {}
		for _, warning in bundle.warnings or {} do
			if warning.code == "unknown-class"
				or warning.code == "unsupported-class" then
				bad[warning.instanceId] = true
			end
		end
		check(not bad["game/workspace/moverpart/bv"]
			and not bad["game/workspace/ap"]
			and not bad["game/workspace/lv"]
			and not bad["game/workspace/av"],
			"N: mover bukan unknown/unsupported")
	end
end

-- ------------------------------------------------------------ case O
-- Pathfinding slice21 (ADR-0058): Link/Modifier diekspor
-- properti authored, service bukan unknown/unsupported.
do
	local game, workspace = newPlace()
	local part = addPart(workspace, "PathPart", "path")
	local attA = roblox.Instance.new("Attachment")
	attA.Name = "AttA"
	attA.Parent = part
	local attB = roblox.Instance.new("Attachment")
	attB.Name = "AttB"
	attB.Parent = part
	local link = roblox.Instance.new("PathfindingLink")
	link.Name = "Portal"
	link.Attachment0 = attA
	link.Attachment1 = attB
	link.Label = "Portal"
	link.IsBidirectional = false
	link.Parent = workspace
	local modifier = roblox.Instance.new("PathfindingModifier")
	modifier.Name = "MudMod"
	modifier.Label = "Mud"
	modifier.PassThrough = true
	modifier.Parent = part
	local service = roblox.Instance.new("PathfindingService")
	service.Name = "PathfindingService"
	service.Parent = game
	local ok, bundle, _, stderr = exportPlace(game, "pathfinding")
	check(ok, "O: pathfinding diekspor"
		.. (if ok then "" else " (stderr: " .. tostring(stderr) .. ")"))
	if ok then
		local map = byId(bundle)
		local linkProps = (map["game/workspace/portal"] or {})
			.properties or {}
		check((map["game/workspace/portal"] or {}).className
				== "PathfindingLink"
			and linkProps.Label == "Portal"
			and linkProps.IsBidirectional == false
			and linkProps.Attachment0["$type"] == "Ref"
			and linkProps.Attachment0.value
				== "game/workspace/pathpart/atta"
			and linkProps.Attachment1["$type"] == "Ref"
			and linkProps.Attachment1.value
				== "game/workspace/pathpart/attb",
			"O: PathfindingLink props/ref")
		-- Service row authored harus ada (bukan hanya tanpa
		-- warning); EmptyCutoff tidak terbaca refleksi Lune
		-- sehingga tidak diekspor (kehilangan tercatat ADR).
		check((map["game/pathfindingservice"] or {}).className
			== "PathfindingService",
			"O: PathfindingService row ada")
		local modProps = (map["game/workspace/pathpart/mudmod"]
			or {}).properties or {}
		check(modProps.Label == "Mud"
			and modProps.PassThrough == true,
			"O: PathfindingModifier props")
		local bad = {}
		for _, warning in bundle.warnings or {} do
			if warning.code == "unknown-class"
				or warning.code == "unsupported-class" then
				bad[warning.instanceId] = true
			end
		end
		check(not bad["game/workspace/portal"]
			and not bad["game/workspace/pathpart/mudmod"]
			and not bad["game/pathfindingservice"],
			"O: pathfinding bukan unknown/unsupported")
	end
end

-- ------------------------------------------------------------ case P
-- MaxVisibleGraphemes (slice48): exporter emit untuk tiga
-- kelas teks; sebelumnya prop hilang dari bundle sehingga
-- DomHud slice27 tidak pernah menerima nilai authored.
do
	local game = newPlace()
	local starterGui = roblox.Instance.new("StarterGui")
	starterGui.Name = "StarterGui"
	starterGui.Parent = game
	local gui = roblox.Instance.new("ScreenGui")
	gui.Name = "Hud"
	gui.Parent = starterGui
	local label = roblox.Instance.new("TextLabel")
	label.Name = "Label"
	label.MaxVisibleGraphemes = 5
	label.Parent = gui
	local button = roblox.Instance.new("TextButton")
	button.Name = "Button"
	button.MaxVisibleGraphemes = 0
	button.Parent = gui
	local box = roblox.Instance.new("TextBox")
	box.Name = "Box"
	box.Parent = gui
	local ok, bundle, _, err = exportPlace(game, "max-visible-graphemes")
	check(ok, "P: MaxVisibleGraphemes export" .. (if ok then "" else " (stderr: " .. tostring(err) .. ")"))
	if ok then
		local map = byId(bundle)
		local exportedLabel = map["game/startergui/hud/label"]
		local exportedButton = map["game/startergui/hud/button"]
		local exportedBox = map["game/startergui/hud/box"]
		check(exportedLabel ~= nil
			and exportedLabel.properties.MaxVisibleGraphemes == 5,
			"P: TextLabel MaxVisibleGraphemes=5 ter-emit")
		check(exportedButton ~= nil
			and exportedButton.properties.MaxVisibleGraphemes == 0,
			"P: TextButton MaxVisibleGraphemes=0 ter-emit")
		-- Default -1 di-omit exporter (non-default only);
		-- skema datamodel mengisi -1 saat bundle dimuat.
		check(exportedBox ~= nil
			and exportedBox.properties.MaxVisibleGraphemes == nil,
			"P: TextBox MaxVisibleGraphemes default -1 di-omit")
	end
end

-- ------------------------------------------------------------ case Q
-- BorderMode (slice49): exporter emit non-default GuiObject;
-- default Outline di-omit, skema datamodel mengisi.
do
	local game = newPlace()
	local starterGui = roblox.Instance.new("StarterGui")
	starterGui.Name = "StarterGui"
	starterGui.Parent = game
	local gui = roblox.Instance.new("ScreenGui")
	gui.Name = "Hud"
	gui.Parent = starterGui
	local frame = roblox.Instance.new("Frame")
	frame.Name = "InsetFrame"
	frame.BorderMode = roblox.Enum.BorderMode.Inset
	frame.Parent = gui
	local label = roblox.Instance.new("TextLabel")
	label.Name = "Label"
	label.Parent = gui
	local ok, bundle, _, err = exportPlace(game, "border-mode")
	check(ok, "Q: BorderMode export" .. (if ok then "" else " (stderr: " .. tostring(err) .. ")"))
	if ok then
		local map = byId(bundle)
		local exportedFrame = map["game/startergui/hud/insetframe"]
		local exportedLabel = map["game/startergui/hud/label"]
		check(exportedFrame ~= nil
			and exportedFrame.properties.BorderMode ~= nil
			and exportedFrame.properties.BorderMode.value.name == "Inset",
			"Q: Frame BorderMode=Inset ter-emit")
		check(exportedLabel ~= nil
			and exportedLabel.properties.BorderMode == nil,
			"Q: TextLabel BorderMode default Outline di-omit")
	end
end

-- Combined fixture for CI shape coverage: id collision + marker
-- attributes in one bundle (schema + TS validator run in CI).
if fixturePath ~= nil then
	local game, workspace = newPlace()
	local first = addPart(workspace, "Part", "first")
	local second = addPart(workspace, "Part", "second")
	local dash = addPart(workspace, "Part-2", "dash")
	addRef(workspace, "RefFirst", first)
	addRef(workspace, "RefSecond", second)
	addRef(workspace, "RefDash", dash)
	local holder = roblox.Instance.new("Folder")
	holder.Name = "AttrHolder"
	holder:SetAttribute("__isNull", true)
	holder:SetAttribute("__isArray", true)
	holder:SetAttribute("Normal", "keep")
	holder:SetAttribute("items", 7)
	holder.Parent = workspace
	local rbxlPath = workDir .. "/edge-cases.rbxl"
	fs.writeFile(rbxlPath, roblox.serializePlace(game))
	local result = process.exec(luneBin, {
		"run",
		"tools/exporter/export.luau",
		"--",
		rbxlPath,
		fixturePath,
		"--deterministic",
		"--game-name",
		"EdgeCases",
	})
	check(result.ok, "fixture: combined edge-case bundle written to " .. fixturePath)
end

if failures > 0 then
	print(string.format("exporter tests: %d FAILURE(S)", failures))
	process.exit(1)
end
print("exporter tests: all PASS")
