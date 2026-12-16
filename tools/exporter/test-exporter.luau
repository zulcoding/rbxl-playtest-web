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
