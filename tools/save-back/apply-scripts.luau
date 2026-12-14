-- apply-scripts.luau — jembatan Lune sesudah `rojo build` (S4).
--
-- Usage:
--   lune run tools/save-back/apply-scripts.luau -- \
--     <input.rbxl> <project-dir> <output.rbxl>
--
-- Membaca <project-dir>/save-back-manifest.json:
-- 1. Source tiap script dipasang dari file .luau di proyek
--    (file-first: file script adalah sumber kebenaran, model.json
--    hanya placeholder kosong). Instance dicari lewat atribut
--    Rojo_Id yang dicatat manifest.
-- 2. Atribut Rojo_* yang ditambah konverter (Rojo_Id /
--    Rojo_Target_*) dibuang lagi supaya .rbxl final bersih;
--    atribut Rojo_* asli game tidak ada di daftar strip.
-- Hasil ditulis binary lewat roblox.serializePlace. Script yang
-- tidak ketemu = error jelas, output tidak ditulis.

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
local inputPath, projectDir, outputPath = args[1], args[2], args[3]
if inputPath == nil or projectDir == nil or outputPath == nil then
	error("usage: lune run apply-scripts.luau -- <input.rbxl> <project-dir> <output.rbxl>")
end

local manifest = serde.decode(
	"json", fs.readFile(projectDir .. "/save-back-manifest.json"))
if typeof(manifest) ~= "table" or manifest.version ~= 1 then
	error("save-back-manifest.json tidak valid")
end

local game = roblox.deserializePlace(fs.readFile(inputPath))

-- Indeks instance per nilai atribut Rojo_Id.
local byRojoId = {}
local function index(instance)
	local ok, rojoId = pcall(function()
		return instance:GetAttribute("Rojo_Id")
	end)
	if ok and typeof(rojoId) == "string" then
		if byRojoId[rojoId] ~= nil then
			error("Rojo_Id duplikat di hasil build: " .. rojoId)
		end
		byRojoId[rojoId] = instance
	end
	for _, child in instance:GetChildren() do
		index(child)
	end
end
index(game)

for _, entry in manifest.scripts or {} do
	local instance = byRojoId[entry.rojoId]
	if instance == nil then
		error("script tidak ketemu di hasil build: " .. tostring(entry.instanceId))
	end
	local source = fs.readFile(projectDir .. "/" .. entry.file)
	local ok, err = pcall(function()
		instance.Source = source
	end)
	if not ok then
		error("gagal memasang source " .. tostring(entry.instanceId) .. ": " .. tostring(err))
	end
end

for _, entry in manifest.renames or {} do
	local instance = byRojoId[entry.rojoId]
	if instance == nil then
		error("instance rename tidak ketemu: " .. tostring(entry.rojoId))
	end
	instance.Name = entry.name
end

for _, entry in manifest.stripAttributes or {} do
	local instance = byRojoId[entry.rojoId]
	if instance == nil then
		error("instance strip tidak ketemu: " .. tostring(entry.rojoId))
	end
	for _, name in entry.names or {} do
		instance:SetAttribute(name, nil)
	end
end

-- Argumen kedua serializePlace adalah XML (true) / binary
-- (false): .rbxl harus binary.
fs.writeFile(outputPath, roblox.serializePlace(game, false))
print(string.format(
	"apply-scripts: %d script dipasang, %d instance dibersihkan -> %s",
	#(manifest.scripts or {}), #(manifest.stripAttributes or {}), outputPath))
