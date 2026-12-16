-- apply-bundle-diff.luau — terapkan diff bundle edit ke place
-- ASLI (S4 fix loop 1 Dot PR#40 P1-01).
--
-- Usage:
--   lune run tools/save-back/apply-bundle-diff.luau -- \
--     <input.rbxl|.rbxlx> <diff.json> <output.rbxl>
--
-- Bundle edit hanya membawa property allowlist exporter, jadi
-- merekonstruksi place dari bundle akan membuang property di
-- luar allowlist + voxel Terrain place asli. Di sini file asli
-- dibuka dan HANYA diff (create/update/delete dari
-- bundleDiff.mjs) diterapkan: data asli lain — termasuk yang
-- tidak pernah masuk bundle — utuh. Output binary .rbxl;
-- kegagalan apa pun = error jelas, output tidak ditulis.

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
local inputPath, diffPath, outputPath = args[1], args[2], args[3]
if inputPath == nil or diffPath == nil or outputPath == nil then
	error("usage: lune run apply-bundle-diff.luau -- <input> <diff.json> <output.rbxl>")
end

local plan = serde.decode("json", fs.readFile(diffPath))
if typeof(plan) ~= "table" or plan.version ~= 1 then
	error("diff save-back tidak valid")
end

-- .rbxlx XML dengan deklarasi <?xml?> ditolak Lune; strip dulu
-- (pola exporter). File biner tidak tersentuh pola ini.
local function readPlace(path: string)
	local raw = fs.readFile(path)
	local stripped = string.gsub(raw, "^\239\187\191", "")
	stripped = string.gsub(stripped, "^%s*<%?xml.-%?>%s*", "", 1)
	return roblox.deserializePlace(stripped)
end
local game = readPlace(inputPath)

-- Petakan instance asli ke id bundle dengan algoritma yang sama
-- persis exporter (anak urut Name, ClassName, urutan asli;
-- slug + suffix tabrakan), lalu verifikasi terhadap metadata
-- bundle asli di plan sebelum mutasi apa pun: source yang tidak
-- cocok dengan bundle asli ditolak, bukan ditebak.
local function slug(name: string): string
	local s = string.lower(name)
	s = string.gsub(s, "[^a-z0-9]+", "-")
	s = string.gsub(s, "^-+", "")
	s = string.gsub(s, "-+$", "")
	if s == "" then
		s = "instance"
	end
	return s
end

local byId = {}
local parentIdOf = {}
local mappedCount = 0
local function assignIds(instance, id: string, parentId)
	byId[id] = instance
	parentIdOf[id] = parentId
	mappedCount += 1
	local decorated = {}
	for idx, child in instance:GetChildren() do
		table.insert(decorated, { child = child, idx = idx })
	end
	table.sort(decorated, function(a, b)
		if a.child.Name ~= b.child.Name then
			return a.child.Name < b.child.Name
		end
		if a.child.ClassName ~= b.child.ClassName then
			return a.child.ClassName < b.child.ClassName
		end
		return a.idx < b.idx
	end)
	local used = {}
	for _, entry in decorated do
		local baseId = id .. "/" .. slug(entry.child.Name)
		local childId = baseId
		if used[childId] then
			local n = 2
			while used[baseId .. "-" .. n] do
				n += 1
			end
			childId = baseId .. "-" .. n
		end
		used[childId] = true
		assignIds(entry.child, childId, id)
	end
end
assignIds(game, "game", nil)

local originalInstances = plan.originalInstances or {}
if mappedCount ~= #originalInstances then
	error(string.format(
		"place asli punya %d instance, bundle asli %d: source tidak cocok, save ditolak",
		mappedCount, #originalInstances))
end
for _, meta in originalInstances do
	local instance = byId[meta.id]
	if instance == nil then
		error("instance bundle asli tidak ketemu di place: " .. tostring(meta.id))
	end
	if instance.Name ~= meta.name or instance.ClassName ~= meta.className then
		error(string.format(
			"instance %s di place %s/%s, bundle asli %s/%s: source tidak cocok, save ditolak",
			meta.id, instance.Name, instance.ClassName, meta.name, meta.className))
	end
	local expectedParent = meta.parentId
	if expectedParent == nil then
		expectedParent = nil
	end
	if parentIdOf[meta.id] ~= expectedParent then
		error("parent instance " .. tostring(meta.id)
			.. " tidak cocok bundle asli: source tidak cocok, save ditolak")
	end
end

-- Nilai typed bundle -> nilai Luau Roblox.
local function decodeValue(value, where: string)
	local t = typeof(value)
	if value == nil or t == "string" or t == "number" or t == "boolean" then
		return value
	end
	if t ~= "table" or typeof(value["$type"]) ~= "string" then
		error(where .. ": bentuk nilai tidak dikenal")
	end
	local kind = value["$type"]
	local v = value.value
	if kind == "Vector3" then
		return roblox.Vector3.new(v[1], v[2], v[3])
	elseif kind == "Vector2" then
		return roblox.Vector2.new(v[1], v[2])
	elseif kind == "Color3" then
		return roblox.Color3.new(v[1], v[2], v[3])
	elseif kind == "CFrame" then
		local p, r = v.position, v.rotation
		return roblox.CFrame.new(
			p[1], p[2], p[3],
			r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9])
	elseif kind == "UDim2" then
		return roblox.UDim2.new(v[1], v[2], v[3], v[4])
	elseif kind == "UDim" then
		return roblox.UDim.new(v[1], v[2])
	elseif kind == "Enum" then
		local ok, item = pcall(function()
			return roblox.Enum[v.enum][v.name]
		end)
		if not ok or item == nil then
			error(where .. ": Enum " .. tostring(v.enum)
				.. "." .. tostring(v.name) .. " tidak dikenal")
		end
		return item
	elseif kind == "BrickColor" then
		return roblox.BrickColor.new(v)
	elseif kind == "NumberRange" then
		return roblox.NumberRange.new(v.min, v.max)
	elseif kind == "Rect" then
		return roblox.Rect.new(v.min[1], v.min[2], v.max[1], v.max[2])
	elseif kind == "ColorSequence" then
		local keypoints = {}
		for _, kp in v do
			-- Format bundle kanonis tuple [time, [r, g, b]].
			local time = if type(kp[1]) == "number" then kp[1] else kp.time
			local color = kp[2] or kp.color
			table.insert(keypoints, roblox.ColorSequenceKeypoint.new(
				time, roblox.Color3.new(color[1], color[2], color[3])))
		end
		return roblox.ColorSequence.new(keypoints)
	elseif kind == "NumberSequence" then
		local keypoints = {}
		for _, kp in v do
			-- Format bundle kanonis tuple [time, value, envelope].
			if type(kp[1]) == "number" then
				table.insert(keypoints, roblox.NumberSequenceKeypoint.new(
					kp[1], kp[2], kp[3] or 0))
			else
				table.insert(keypoints, roblox.NumberSequenceKeypoint.new(
					kp.time, kp.value, kp.envelope or 0))
			end
		end
		return roblox.NumberSequence.new(keypoints)
	elseif kind == "Ref" then
		if v == nil then
			return nil
		end
		local target = byId[v]
		if target == nil then
			error(where .. ": Ref menunjuk instance hilang " .. tostring(v))
		end
		return target
	end
	error(where .. ": $type " .. kind .. " tidak didukung diff save-back")
end

local function setChecked(instance, what: string, fn)
	local ok, err = pcall(fn)
	if not ok then
		error("gagal " .. what .. " di " .. instance:GetFullName()
			.. ": " .. tostring(err))
	end
end

local function applyFields(instance, entry, isCreate: boolean)
	if entry.name ~= nil then
		setChecked(instance, "rename", function()
			instance.Name = entry.name
		end)
	end
	for name, value in entry.properties or {} do
		local decoded = decodeValue(
			value, "property " .. name .. " " .. tostring(entry.id))
		setChecked(instance, "set property " .. name, function()
			instance[name] = decoded
		end)
	end
	for _, name in entry.propertyResets or {} do
		-- Property ada di bundle asli, hilang di edit: kembali
		-- ke default class (bukan dibiarkan nilai lama).
		local okDefault, defaultInstance = pcall(function()
			return roblox.Instance.new(instance.ClassName)
		end)
		if not okDefault then
			error("tidak bisa membuat default " .. instance.ClassName
				.. " untuk reset property " .. name)
		end
		local okValue, defaultValue = pcall(function()
			return defaultInstance[name]
		end)
		if not okValue then
			error("default property " .. name .. " "
				.. instance.ClassName .. " tidak terbaca; reset ditolak")
		end
		setChecked(instance, "reset property " .. name, function()
			instance[name] = defaultValue
		end)
	end
	for name, value in entry.attributes or {} do
		local decoded = decodeValue(
			value, "atribut " .. name .. " " .. tostring(entry.id))
		setChecked(instance, "set atribut " .. name, function()
			instance:SetAttribute(name, decoded)
		end)
	end
	for _, name in entry.attributeRemovals or {} do
		setChecked(instance, "hapus atribut " .. name, function()
			instance:SetAttribute(name, nil)
		end)
	end
	local tagsAdd = if isCreate then entry.tags else entry.tagsAdd
	for _, tag in tagsAdd or {} do
		setChecked(instance, "tambah tag " .. tag, function()
			instance:AddTag(tag)
		end)
	end
	for _, tag in entry.tagsRemove or {} do
		setChecked(instance, "hapus tag " .. tag, function()
			instance:RemoveTag(tag)
		end)
	end
	if entry.scriptSource ~= nil then
		setChecked(instance, "set Source script", function()
			instance.Source = entry.scriptSource
		end)
	end
end

-- 1. Buat instance baru (belum berparent) supaya Ref ke mereka
--    bisa dipasang di langkah berikutnya.
local creates = plan.creates or {}
for _, entry in creates do
	local ok, instance = pcall(function()
		return roblox.Instance.new(entry.className)
	end)
	if not ok then
		error("tidak bisa membuat instance baru " .. tostring(entry.id)
			.. " kelas " .. tostring(entry.className))
	end
	byId[entry.id] = instance
end

-- 2. Field create + update (Ref target semua sudah ada di byId).
for _, entry in creates do
	applyFields(byId[entry.id], entry, true)
end
local updates = plan.updates or {}
for _, entry in updates do
	local instance = byId[entry.id]
	if instance == nil then
		error("update instance hilang: " .. tostring(entry.id))
	end
	applyFields(instance, entry, false)
end

-- 3. Parent create + reparent update, urutan DFS bundle edit
--    (parent sebelum anak). Instance yang dipindah keluar
--    subtree terhapus selamat sebelum delete di langkah 4.
local function setParent(entry)
	if entry.parentId == nil then
		return
	end
	local parent = byId[entry.parentId]
	if parent == nil then
		error("parent hilang untuk " .. tostring(entry.id)
			.. ": " .. tostring(entry.parentId))
	end
	setChecked(byId[entry.id], "set Parent", function()
		byId[entry.id].Parent = parent
	end)
end
for _, entry in creates do
	setParent(entry)
end
for _, entry in updates do
	if entry.parentId ~= nil then
		setParent(entry)
	end
end

-- 4. Hapus akar subtree terhapus.
local deletes = plan.deletes or {}
for _, id in deletes do
	local instance = byId[id]
	if instance == nil then
		error("delete instance hilang: " .. tostring(id))
	end
	setChecked(instance, "Destroy", function()
		instance:Destroy()
	end)
end

fs.writeFile(outputPath, roblox.serializePlace(game, false))
print(string.format(
	"apply-bundle-diff: %d create, %d update, %d delete -> %s",
	#creates, #updates, #deletes, outputPath))
