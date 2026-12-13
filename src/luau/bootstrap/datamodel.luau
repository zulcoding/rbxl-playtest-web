-- datamodel.luau — T07 DataModel/Instance/require murni Luau (ADR-0007).
--
-- Satu chunk ini = satu konteks (server ATAU client). TS
-- (src/luau/DataModel.ts) meng-generate chunk per konteks: literal
-- bundle + fungsi ModuleScript/Script tertanam (luau-web tidak punya
-- loadstring di dalam Luau, jadi source dikompilasi sebagai fungsi
-- literal; tiap invokasi dapat local script/game/require sendiri).
-- Konteks server/client = dua LuauState terpisah dalam satu proses
-- JS: tree, cache require, dan state script tidak berbagi apa pun.
-- Jalur server<->client satu-satunya nanti RemoteEvent (T08).
--
-- Host function __telemetry(tier, api, detail) didaftarkan TS saat
-- engine dibuat (env luau-web readonly sesudah create, ADR-0002).
-- Akses di luar kontrak = telemetry Tier 3 + error jelas, tidak
-- pernah diam/noop (API-CONTRACT).
--
-- Urutan __index Instance: builtin (Name/ClassName/Parent/event/
-- method) > property berskema/tersimpan bundle > child by name >
-- Tier 3. Child bernama "Name"/"Clone" tetap bisa diakses lewat
-- FindFirstChild. Identitas proxy stabil per konteks: satu tabel
-- proxy per instance, == selalu konsisten. type/typeof proxy =
-- "table" (luau-web tidak bisa override typeof; dicatat ADR-0007).

local CONTEXT_NAME = "__RBXL_CONTEXT_NAME__"
local BUNDLE = __RBXL_BUNDLE_LITERAL__
local MODULE_FNS = __RBXL_MODULE_FUNCTIONS__
local SCRIPT_FNS = __RBXL_SCRIPT_FUNCTIONS__

local SignalClass = Signal
local SchedulerLib = Scheduler

local function failTier3(api, detail)
	__telemetry(3, api, detail)
	error(`[Tier3] {api}: {detail}`, 3)
end

-- Hierarki class (subset; class tak dikenal = turunan Instance) -----

local CLASS_PARENT = {
	BasePart = "Instance",
	Part = "BasePart",
	MeshPart = "BasePart",
	WedgePart = "BasePart",
	CornerWedgePart = "BasePart",
	TrussPart = "BasePart",
	UnionOperation = "BasePart",
	SpawnLocation = "BasePart",
	Seat = "BasePart",
	VehicleSeat = "BasePart",
	Terrain = "BasePart",
	Model = "Instance",
	Workspace = "Model",
	Folder = "Instance",
	Configuration = "Instance",
	Tool = "Instance",
	Accessory = "Instance",
	Humanoid = "Instance",
	Player = "Instance",
	Camera = "Instance",
	Attachment = "Instance",
	Decal = "Instance",
	Texture = "Decal",
	BaseScript = "Instance",
	Script = "BaseScript",
	LocalScript = "BaseScript",
	ModuleScript = "Instance",
	RemoteEvent = "Instance",
	RemoteFunction = "Instance",
	ProximityPrompt = "Instance",
	ValueBase = "Instance",
	IntValue = "ValueBase",
	NumberValue = "ValueBase",
	StringValue = "ValueBase",
	BoolValue = "ValueBase",
	ObjectValue = "ValueBase",
	Color3Value = "ValueBase",
	Vector3Value = "ValueBase",
	CFrameValue = "ValueBase",
	BrickColorValue = "ValueBase",
	GuiBase2d = "Instance",
	LayerCollector = "GuiBase2d",
	ScreenGui = "LayerCollector",
	BillboardGui = "LayerCollector",
	SurfaceGui = "LayerCollector",
	GuiObject = "GuiBase2d",
	Frame = "GuiObject",
	TextLabel = "GuiObject",
	TextButton = "GuiObject",
	TextBox = "GuiObject",
	ImageLabel = "GuiObject",
	ImageButton = "GuiObject",
	ScrollingFrame = "GuiObject",
	ViewportFrame = "GuiObject",
	UICorner = "Instance",
	UIStroke = "Instance",
	UIPadding = "Instance",
	UIGridStyleLayout = "Instance",
	UIListLayout = "UIGridStyleLayout",
	UIGridLayout = "UIGridStyleLayout",
	UIAspectRatioConstraint = "Instance",
	UISizeConstraint = "Instance",
	UITextSizeConstraint = "Instance",
	Sound = "Instance",
	PointLight = "Instance",
	SpotLight = "Instance",
	SurfaceLight = "Instance",
	WeldConstraint = "Instance",
	Weld = "Instance",
	Motor6D = "Instance",
	Team = "Instance",
	DataModel = "Instance",
	Players = "Instance",
	Lighting = "Instance",
	ReplicatedStorage = "Instance",
	ServerScriptService = "Instance",
	ServerStorage = "Instance",
	StarterGui = "Instance",
	PlayerGui = "Instance",
	StarterPlayer = "Instance",
	StarterPack = "Instance",
	CollectionService = "Instance",
	TweenService = "Instance",
	RunService = "Instance",
	SoundService = "Instance",
}

local function classChain(className)
	local chain = {}
	local seen = {}
	local cursor = className
	while cursor ~= nil and not seen[cursor] do
		seen[cursor] = true
		table.insert(chain, 1, cursor)
		if cursor == "Instance" then
			break
		end
		cursor = CLASS_PARENT[cursor] or "Instance"
	end
	return chain
end

local function isAClass(className, query)
	for _, name in classChain(className) do
		if name == query then
			return true
		end
	end
	return false
end

local CREATABLE = {}
for _, name in {
	"Part", "WedgePart", "CornerWedgePart", "TrussPart", "SpawnLocation",
	"Seat", "Model", "Folder", "Configuration", "Tool", "Humanoid",
	"Camera", "Attachment", "Decal", "Texture", "Script", "LocalScript",
	"ModuleScript", "RemoteEvent", "RemoteFunction", "ProximityPrompt",
	"IntValue", "NumberValue", "StringValue", "BoolValue", "ObjectValue",
	"Color3Value", "Vector3Value", "CFrameValue", "BrickColorValue",
	"ScreenGui", "BillboardGui", "SurfaceGui", "Frame", "TextLabel",
	"TextButton", "TextBox", "ImageLabel", "ImageButton",
	"ScrollingFrame", "ViewportFrame", "UICorner", "UIStroke",
	"UIPadding", "UIListLayout", "UIGridLayout", "Sound", "PointLight",
	"SpotLight", "SurfaceLight", "WeldConstraint", "Weld", "Motor6D",
	"Team",
} do
	CREATABLE[name] = true
end

-- Service dasar T07. GetService di luar daftar = Tier 3.
local SERVICES = {
	"Workspace", "Players", "ReplicatedStorage", "ServerScriptService",
	"ServerStorage", "StarterGui", "StarterPlayer", "StarterPack",
	"Lighting", "CollectionService", "TweenService", "RunService",
	"SoundService",
}
local SERVICE_SET = {}
for _, name in SERVICES do
	SERVICE_SET[name] = true
end
-- Service yang isinya tidak boleh di-require konteks client.
local SERVER_ONLY_SERVICES = { ServerScriptService = true, ServerStorage = true }

-- Nilai bertipe / datatype (T08, ADR-0008) ---------------------------
-- Vector3/Vector2/CFrame/Color3/UDim/UDim2/BrickColor/NumberRange/
-- Rect/TweenInfo/EnumItem: tabel beku bertag, komponen di typedData
-- (weak key), operasi nilai (aritmetika, == nilai, Lerp, CFrame
-- multiply/lookAt). Member di luar subset = Tier 3 fail-loud.

local typedKind = setmetatable({}, { __mode = "k" })
local typedData = setmetatable({}, { __mode = "k" })
local enumCache = {}
local enumTypeCache = {}

-- Subset Enum yang divalidasi saat diakses lewat Enum.* (T08).
-- Nilai bundle hasil decode tetap lolos apa adanya (exporter sumber
-- kebenaran); akses konstruktor di luar subset = Tier 3.
local ENUM_SUBSET = {
	Material = { Plastic = 256, SmoothPlastic = 272, Neon = 288, Wood = 512,
		WoodPlanks = 528, Marble = 784, Concrete = 816, Brick = 848,
		Metal = 1088, Grass = 1280, Glass = 1568, DiamondPlate = 1056,
		Foil = 1072, CorrodedMetal = 1040, Granite = 832, Slate = 800,
		Sand = 1296, Fabric = 1312, Ice = 1536, ForceField = 1584 },
	PartType = { Ball = 0, Block = 1, Cylinder = 2, Wedge = 3, CornerWedge = 4 },
	KeyCode = { E = 101, F = 102, Q = 113, R = 114, Space = 32,
		ButtonX = 1203, ButtonY = 1204, ButtonA = 1200, ButtonB = 1201 },
	EasingStyle = { Linear = 0, Sine = 1, Back = 2, Quad = 3, Quart = 4,
		Quint = 5, Bounce = 6, Elastic = 7, Exponential = 8, Circular = 9, Cubic = 10 },
	EasingDirection = { In = 0, Out = 1, InOut = 2 },
	PlaybackState = { Begin = 0, Delayed = 1, Playing = 2, Paused = 3,
		Completed = 4, Cancelled = 5 },
	NormalId = { Right = 0, Top = 1, Back = 2, Left = 3, Bottom = 4, Front = 5 },
	HumanoidRigType = { R6 = 0, R15 = 1 },
	CameraType = { Fixed = 0, Attach = 1, Watch = 2, Track = 3, Follow = 4,
		Custom = 5, Scriptable = 6, Orbital = 7 },
	Font = { Legacy = 0, Arial = 1, ArialBold = 2, SourceSans = 3,
		SourceSansBold = 4, Gotham = 16, GothamBold = 17, Code = 25 },
	AutomaticSize = { None = 0, X = 1, Y = 2, XY = 3 },
	TextXAlignment = { Left = 0, Center = 1, Right = 2 },
	TextYAlignment = { Top = 0, Center = 1, Bottom = 2 },
	ScaleType = { Stretch = 0, Slice = 1, Tile = 2, Fit = 3, Crop = 4 },
	FillDirection = { Horizontal = 0, Vertical = 1 },
	HorizontalAlignment = { Center = 0, Left = 1, Right = 2 },
	VerticalAlignment = { Center = 0, Top = 1, Bottom = 2 },
	SortOrder = { Name = 0, Custom = 1, LayoutOrder = 2 },
	ZIndexBehavior = { Sibling = 0, Global = 1 },
	ApplyStrokeMode = { Contextual = 0, Border = 1 },
	StartCorner = { TopLeft = 0, TopRight = 1, BottomLeft = 2, BottomRight = 3 },
	ProximityPromptExclusivity = { OnePerButton = 0, OneGlobally = 1, AlwaysShow = 2 },
	ProximityPromptStyle = { Default = 0, Custom = 1 },
	HumanoidStateType = { FallingDown = 0, Ragdoll = 1, GettingUp = 2,
		Jumping = 3, Swimming = 4, Freefall = 5, Flying = 6, Landed = 7,
		Running = 8, RunningNoPhysics = 10, StrafingNoPhysics = 11,
		Climbing = 12, Seated = 13, PlatformStanding = 14, Dead = 15,
		Physics = 16, None = 18 },
}

local function num(value, what)
	if type(value) ~= "number" or value ~= value then
		error(`{what} must be a number`, 3)
	end
	return value
end

local makeTyped -- forward: __index membaca typedData + method per kind
local TYPED_METHODS = {}
local function typedField(data, key)
	local kind = data.kind
	if kind == "Vector3" then
		if key == "X" then return data.x elseif key == "Y" then return data.y
		elseif key == "Z" then return data.z
		elseif key == "Magnitude" then
			return math.sqrt(data.x ^ 2 + data.y ^ 2 + data.z ^ 2)
		elseif key == "Unit" then
			local m = math.sqrt(data.x ^ 2 + data.y ^ 2 + data.z ^ 2)
			if m == 0 then return makeTyped("Vector3", { x = 0, y = 0, z = 0 }) end
			return makeTyped("Vector3", { x = data.x / m, y = data.y / m, z = data.z / m })
		end
	elseif kind == "Vector2" then
		if key == "X" then return data.x elseif key == "Y" then return data.y
		elseif key == "Magnitude" then return math.sqrt(data.x ^ 2 + data.y ^ 2)
		elseif key == "Unit" then
			local m = math.sqrt(data.x ^ 2 + data.y ^ 2)
			if m == 0 then return makeTyped("Vector2", { x = 0, y = 0 }) end
			return makeTyped("Vector2", { x = data.x / m, y = data.y / m })
		end
	elseif kind == "Color3" then
		if key == "R" then return data.r elseif key == "G" then return data.g
		elseif key == "B" then return data.b end
	elseif kind == "UDim" then
		if key == "Scale" then return data.scale
		elseif key == "Offset" then return data.offset end
	elseif kind == "UDim2" then
		if key == "X" then return makeTyped("UDim", { scale = data.xs, offset = data.xo })
		elseif key == "Y" then return makeTyped("UDim", { scale = data.ys, offset = data.yo })
		elseif key == "Width" then return makeTyped("UDim", { scale = data.xs, offset = data.xo })
		elseif key == "Height" then return makeTyped("UDim", { scale = data.ys, offset = data.yo }) end
	elseif kind == "CFrame" then
		local r = data.r
		if key == "Position" then
			return makeTyped("Vector3", { x = data.x, y = data.y, z = data.z })
		elseif key == "X" then return data.x elseif key == "Y" then return data.y
		elseif key == "Z" then return data.z
		elseif key == "RightVector" then
			return makeTyped("Vector3", { x = r[1], y = r[4], z = r[7] })
		elseif key == "UpVector" then
			return makeTyped("Vector3", { x = r[2], y = r[5], z = r[8] })
		elseif key == "LookVector" then
			return makeTyped("Vector3", { x = -r[3], y = -r[6], z = -r[9] })
		elseif key == "Rotation" then
			return makeTyped("CFrame", { x = 0, y = 0, z = 0, r = table.clone(r) })
		end
	elseif kind == "BrickColor" then
		if key == "Number" then return data.number end
	elseif kind == "NumberRange" then
		if key == "Min" then return data.min elseif key == "Max" then return data.max end
	elseif kind == "Rect" then
		if key == "Min" then return makeTyped("Vector2", { x = data.minx, y = data.miny })
		elseif key == "Max" then return makeTyped("Vector2", { x = data.maxx, y = data.maxy })
		elseif key == "Width" then return data.maxx - data.minx
		elseif key == "Height" then return data.maxy - data.miny end
	elseif kind == "TweenInfo" then
		if key == "Time" then return data.time
		elseif key == "EasingStyle" then return data.style
		elseif key == "EasingDirection" then return data.direction
		elseif key == "RepeatCount" then return data.repeatCount
		elseif key == "Reverses" then return data.reverses
		elseif key == "DelayTime" then return data.delayTime end
	elseif kind == "EnumItem" then
		if key == "Name" then return data.name
		elseif key == "Value" then return data.value
		elseif key == "EnumType" then return data.enumTypeProxy end
	end
	return nil
end

local function typedEquals(a, b)
	local da, db = typedData[a], typedData[b]
	if da == nil or db == nil or da.kind ~= db.kind then return false end
	for key, value in da do
		if key == "r" then
			for i = 1, 9 do if value[i] ~= db.r[i] then return false end end
		elseif key ~= "enumTypeProxy" and db[key] ~= value then
			return false
		end
	end
	return true
end

local function lerpNum(a, b, alpha) return a + (b - a) * alpha end

-- Interpolasi datatype untuk TweenService (juga :Lerp publik).
local function lerpTyped(a, b, alpha)
	local da, db = typedData[a], typedData[b]
	if da == nil or db == nil or da.kind ~= db.kind then
		error("Lerp: datatype tidak cocok", 3)
	end
	local kind = da.kind
	if kind == "Vector3" then
		return makeTyped(kind, { x = lerpNum(da.x, db.x, alpha),
			y = lerpNum(da.y, db.y, alpha), z = lerpNum(da.z, db.z, alpha) })
	elseif kind == "Vector2" then
		return makeTyped(kind, { x = lerpNum(da.x, db.x, alpha), y = lerpNum(da.y, db.y, alpha) })
	elseif kind == "Color3" then
		return makeTyped(kind, { r = lerpNum(da.r, db.r, alpha),
			g = lerpNum(da.g, db.g, alpha), b = lerpNum(da.b, db.b, alpha) })
	elseif kind == "UDim" then
		return makeTyped(kind, { scale = lerpNum(da.scale, db.scale, alpha),
			offset = lerpNum(da.offset, db.offset, alpha) })
	elseif kind == "UDim2" then
		return makeTyped(kind, { xs = lerpNum(da.xs, db.xs, alpha),
			xo = lerpNum(da.xo, db.xo, alpha), ys = lerpNum(da.ys, db.ys, alpha),
			yo = lerpNum(da.yo, db.yo, alpha) })
	elseif kind == "CFrame" then
		-- Posisi lerp; rotasi nlerp matriks + ortonormalisasi
		-- Gram-Schmidt (aproksimasi runner, bukan slerp kuaternion
		-- persis Roblox — dicatat ADR-0008).
		local r = {}
		for i = 1, 9 do r[i] = lerpNum(da.r[i], db.r[i], alpha) end
		local function col(c) return { r[c], r[c + 3], r[c + 6] } end
		local function norm(v)
			local m = math.sqrt(v[1] ^ 2 + v[2] ^ 2 + v[3] ^ 2)
			if m < 1e-12 then return nil end
			return { v[1] / m, v[2] / m, v[3] / m }
		end
		local right = norm(col(1)) or { 1, 0, 0 }
		local up0 = col(2)
		local dot = up0[1] * right[1] + up0[2] * right[2] + up0[3] * right[3]
		local up = norm({ up0[1] - dot * right[1], up0[2] - dot * right[2],
			up0[3] - dot * right[3] })
		if up == nil then
			-- right sejajar up hasil nlerp: pilih sumbu bantu.
			local helper = math.abs(right[2]) < 0.9 and { 0, 1, 0 } or { 1, 0, 0 }
			local d = helper[1] * right[1] + helper[2] * right[2] + helper[3] * right[3]
			up = norm({ helper[1] - d * right[1], helper[2] - d * right[2],
				helper[3] - d * right[3] }) or { 0, 1, 0 }
		end
		local back = { right[2] * up[3] - right[3] * up[2],
			right[3] * up[1] - right[1] * up[3],
			right[1] * up[2] - right[2] * up[1] }
		return makeTyped("CFrame", {
			x = lerpNum(da.x, db.x, alpha), y = lerpNum(da.y, db.y, alpha),
			z = lerpNum(da.z, db.z, alpha),
			r = { right[1], up[1], back[1], right[2], up[2], back[2],
				right[3], up[3], back[3] },
		})
	end
	error(`Lerp: {kind} tidak bisa diinterpolasi`, 3)
end

local function cframeMultiply(a, b)
	-- a * b: rotasi R = Ra*Rb (row-major), posisi = pa + Ra*pb.
	local da, db = typedData[a], typedData[b]
	local ra, rb = da.r, db.r
	local r = {}
	for row = 0, 2 do
		for colI = 1, 3 do
			r[row * 3 + colI] = ra[row * 3 + 1] * rb[colI]
				+ ra[row * 3 + 2] * rb[3 + colI]
				+ ra[row * 3 + 3] * rb[6 + colI]
		end
	end
	return makeTyped("CFrame", {
		x = da.x + ra[1] * db.x + ra[2] * db.y + ra[3] * db.z,
		y = da.y + ra[4] * db.x + ra[5] * db.y + ra[6] * db.z,
		z = da.z + ra[7] * db.x + ra[8] * db.y + ra[9] * db.z,
		r = r,
	})
end

local function cframePoint(a, v)
	local da, dv = typedData[a], typedData[v]
	local r = da.r
	return makeTyped("Vector3", {
		x = da.x + r[1] * dv.x + r[2] * dv.y + r[3] * dv.z,
		y = da.y + r[4] * dv.x + r[5] * dv.y + r[6] * dv.z,
		z = da.z + r[7] * dv.x + r[8] * dv.y + r[9] * dv.z,
	})
end

local function typedArith(op, a, b)
	local da, db = typedData[a], typedData[b]
	local kindA = da and da.kind or type(a)
	local kindB = db and db.kind or type(b)
	if op == "mul" and kindA == "CFrame" and kindB == "CFrame" then
		return cframeMultiply(a, b)
	end
	if op == "mul" and kindA == "CFrame" and kindB == "Vector3" then
		return cframePoint(a, b)
	end
	if kindA == "Vector3" and kindB == "Vector3" then
		if op == "add" then return makeTyped("Vector3", { x = da.x + db.x, y = da.y + db.y, z = da.z + db.z })
		elseif op == "sub" then return makeTyped("Vector3", { x = da.x - db.x, y = da.y - db.y, z = da.z - db.z })
		elseif op == "mul" then return makeTyped("Vector3", { x = da.x * db.x, y = da.y * db.y, z = da.z * db.z })
		elseif op == "div" then return makeTyped("Vector3", { x = da.x / db.x, y = da.y / db.y, z = da.z / db.z }) end
	elseif kindA == "Vector2" and kindB == "Vector2" then
		if op == "add" then return makeTyped("Vector2", { x = da.x + db.x, y = da.y + db.y })
		elseif op == "sub" then return makeTyped("Vector2", { x = da.x - db.x, y = da.y - db.y })
		elseif op == "mul" then return makeTyped("Vector2", { x = da.x * db.x, y = da.y * db.y })
		elseif op == "div" then return makeTyped("Vector2", { x = da.x / db.x, y = da.y / db.y }) end
	elseif kindA == "UDim" and kindB == "UDim" then
		if op == "add" then return makeTyped("UDim", { scale = da.scale + db.scale, offset = da.offset + db.offset })
		elseif op == "sub" then return makeTyped("UDim", { scale = da.scale - db.scale, offset = da.offset - db.offset }) end
	elseif kindA == "UDim2" and kindB == "UDim2" then
		if op == "add" then return makeTyped("UDim2", { xs = da.xs + db.xs, xo = da.xo + db.xo, ys = da.ys + db.ys, yo = da.yo + db.yo })
		elseif op == "sub" then return makeTyped("UDim2", { xs = da.xs - db.xs, xo = da.xo - db.xo, ys = da.ys - db.ys, yo = da.yo - db.yo }) end
	elseif (kindA == "Vector3" or kindA == "Vector2") and type(b) == "number" then
		if op == "mul" or op == "div" then
			local f = op == "mul" and b or 1 / b
			if kindA == "Vector3" then
				return makeTyped("Vector3", { x = da.x * f, y = da.y * f, z = da.z * f })
			end
			return makeTyped("Vector2", { x = da.x * f, y = da.y * f })
		end
	elseif type(a) == "number" and (kindB == "Vector3" or kindB == "Vector2") and op == "mul" then
		return typedArith("mul", b, a)
	end
	error(`attempt to perform arithmetic ({op}) on {kindA} and {kindB}`, 2)
end

makeTyped = function(kind, data)
	data.kind = kind
	local proxy
	proxy = setmetatable({}, {
		__index = function(_, key)
			local value = typedField(data, key)
			if value ~= nil then return value end
			local methods = TYPED_METHODS[kind]
			if methods ~= nil and methods[key] ~= nil then return methods[key] end
			failTier3(`{kind}.{tostring(key)}`, "datatype member di luar subset T08")
		end,
		__newindex = function() error(`{kind} is read-only`, 2) end,
		__eq = typedEquals,
		__add = function(a, b) return typedArith("add", a, b) end,
		__sub = function(a, b) return typedArith("sub", a, b) end,
		__mul = function(a, b) return typedArith("mul", a, b) end,
		__div = function(a, b) return typedArith("div", a, b) end,
		__unm = function(a)
			local d = typedData[a]
			if d.kind == "Vector3" then return makeTyped("Vector3", { x = -d.x, y = -d.y, z = -d.z }) end
			if d.kind == "Vector2" then return makeTyped("Vector2", { x = -d.x, y = -d.y }) end
			if d.kind == "UDim" then return makeTyped("UDim", { scale = -d.scale, offset = -d.offset }) end
			if d.kind == "UDim2" then return makeTyped("UDim2", { xs = -d.xs, xo = -d.xo, ys = -d.ys, yo = -d.yo }) end
			error(`attempt to negate {d.kind}`, 2)
		end,
		__tostring = function()
			local d = data
			if kind == "Vector3" then return `{d.x}, {d.y}, {d.z}`
			elseif kind == "Vector2" then return `{d.x}, {d.y}`
			elseif kind == "Color3" then return `{d.r}, {d.g}, {d.b}`
			elseif kind == "UDim" then return `\{{d.scale}, {d.offset}\}`
			elseif kind == "UDim2" then return `\{{d.xs}, {d.xo}\}, \{{d.ys}, {d.yo}\}`
			elseif kind == "CFrame" then
				return table.concat({ d.x, d.y, d.z, table.unpack(d.r) }, ", ")
			elseif kind == "BrickColor" then return tostring(d.number)
			elseif kind == "NumberRange" then return `{d.min} {d.max}`
			elseif kind == "Rect" then return `{d.minx}, {d.miny}, {d.maxx}, {d.maxy}`
			elseif kind == "EnumItem" then return `Enum.{d.enumName}.{d.name}`
			elseif kind == "TweenInfo" then return `TweenInfo({d.time})` end
			return kind
		end,
		__metatable = "The metatable is locked",
	})
	typedKind[proxy] = kind
	typedData[proxy] = data
	return proxy
end

TYPED_METHODS.Vector3 = {
	Dot = function(self, other)
		local a, b = typedData[self], typedData[other]
		return a.x * b.x + a.y * b.y + a.z * b.z
	end,
	Cross = function(self, other)
		local a, b = typedData[self], typedData[other]
		return makeTyped("Vector3", {
			x = a.y * b.z - a.z * b.y, y = a.z * b.x - a.x * b.z,
			z = a.x * b.y - a.y * b.x })
	end,
	Lerp = function(self, goal, alpha) return lerpTyped(self, goal, alpha) end,
}
TYPED_METHODS.Vector2 = {
	Dot = function(self, other)
		local a, b = typedData[self], typedData[other]
		return a.x * b.x + a.y * b.y
	end,
	Lerp = function(self, goal, alpha) return lerpTyped(self, goal, alpha) end,
}
TYPED_METHODS.Color3 = {
	Lerp = function(self, goal, alpha) return lerpTyped(self, goal, alpha) end,
	ToHSV = function(self)
		local d = typedData[self]
		local mx = math.max(d.r, d.g, d.b)
		local mn = math.min(d.r, d.g, d.b)
		local delta = mx - mn
		local h = 0
		if delta > 0 then
			if mx == d.r then h = ((d.g - d.b) / delta) % 6
			elseif mx == d.g then h = (d.b - d.r) / delta + 2
			else h = (d.r - d.g) / delta + 4 end
			h /= 6
		end
		local s = mx == 0 and 0 or delta / mx
		return h, s, mx
	end,
}
TYPED_METHODS.UDim2 = {
	Lerp = function(self, goal, alpha) return lerpTyped(self, goal, alpha) end,
}
TYPED_METHODS.CFrame = {
	Lerp = function(self, goal, alpha) return lerpTyped(self, goal, alpha) end,
	GetComponents = function(self)
		local d = typedData[self]
		return d.x, d.y, d.z, table.unpack(d.r)
	end,
	Inverse = function(self)
		local d, r = typedData[self], typedData[self].r
		-- Rotasi inverse = transpose; posisi = -R^T * p.
		return makeTyped("CFrame", {
			x = -(r[1] * d.x + r[4] * d.y + r[7] * d.z),
			y = -(r[2] * d.x + r[5] * d.y + r[8] * d.z),
			z = -(r[3] * d.x + r[6] * d.y + r[9] * d.z),
			r = { r[1], r[4], r[7], r[2], r[5], r[8], r[3], r[6], r[9] },
		})
	end,
	PointToWorldSpace = function(self, v) return cframePoint(self, v) end,
	VectorToWorldSpace = function(self, v)
		local r, dv = typedData[self].r, typedData[v]
		return makeTyped("Vector3", {
			x = r[1] * dv.x + r[2] * dv.y + r[3] * dv.z,
			y = r[4] * dv.x + r[5] * dv.y + r[6] * dv.z,
			z = r[7] * dv.x + r[8] * dv.y + r[9] * dv.z })
	end,
	PointToObjectSpace = function(self, v)
		local inv = TYPED_METHODS.CFrame.Inverse(self)
		return cframePoint(inv, v)
	end,
	VectorToObjectSpace = function(self, v)
		local r, dv = typedData[self].r, typedData[v]
		return makeTyped("Vector3", {
			x = r[1] * dv.x + r[4] * dv.y + r[7] * dv.z,
			y = r[2] * dv.x + r[5] * dv.y + r[8] * dv.z,
			z = r[3] * dv.x + r[6] * dv.y + r[9] * dv.z })
	end,
}

local enumItem -- forward
local function enumTypeProxy(enumName)
	local cached = enumTypeCache[enumName]
	if cached ~= nil then return cached end
	local proxy = setmetatable({}, {
		__index = function(_, itemName)
			local subset = ENUM_SUBSET[enumName]
			if subset == nil then
				failTier3(`Enum.{enumName}`, "enum di luar subset T08 (API-CONTRACT)")
			end
			if subset[itemName] == nil then
				failTier3(`Enum.{enumName}.{tostring(itemName)}`,
					"item enum di luar subset T08")
			end
			return enumItem(enumName, itemName)
		end,
		__newindex = function() error("Enum is read-only", 2) end,
		__tostring = function() return `Enum.{enumName}` end,
		__metatable = "The metatable is locked",
	})
	enumTypeCache[enumName] = proxy
	return proxy
end

enumItem = function(enumName, itemName)
	local key = enumName .. "." .. itemName
	local cached = enumCache[key]
	if cached ~= nil then return cached end
	local subset = ENUM_SUBSET[enumName]
	local item = makeTyped("EnumItem", {
		enumName = enumName, name = itemName,
		value = subset and subset[itemName] or nil,
		enumTypeProxy = enumTypeProxy(enumName),
	})
	enumCache[key] = item
	return item
end

local IDENTITY_ROTATION = { 1, 0, 0, 0, 1, 0, 0, 0, 1 }
local function makeCFrame(x, y, z, r)
	return makeTyped("CFrame", { x = x, y = y, z = z, r = r or table.clone(IDENTITY_ROTATION) })
end

local function cframeLookAt(eye, target, upHint)
	-- LookVector = normalize(target-eye); same-pos -> identitas
	-- (tanpa NaN). Up sejajar look (look vertikal) -> sumbu bantu
	-- dipilih deterministik supaya basis tetap ortonormal.
	local dx, dy, dz = target.x - eye.x, target.y - eye.y, target.z - eye.z
	local len = math.sqrt(dx ^ 2 + dy ^ 2 + dz ^ 2)
	if len < 1e-12 then
		return makeCFrame(eye.x, eye.y, eye.z)
	end
	local look = { dx / len, dy / len, dz / len }
	local back = { -look[1], -look[2], -look[3] }
	local up = upHint or { 0, 1, 0 }
	-- right = normalize(cross(up, back)); bila up sejajar back,
	-- cross ~0: ganti up bantu (Z bila look ~Y, Y selain itu).
	local function cross(a, b)
		return { a[2] * b[3] - a[3] * b[2], a[3] * b[1] - a[1] * b[3],
			a[1] * b[2] - a[2] * b[1] }
	end
	local right = cross(up, back)
	local rlen = math.sqrt(right[1] ^ 2 + right[2] ^ 2 + right[3] ^ 2)
	if rlen < 1e-9 then
		up = math.abs(look[2]) > 0.9 and { 0, 0, -1 } or { 0, 1, 0 }
		right = cross(up, back)
		rlen = math.sqrt(right[1] ^ 2 + right[2] ^ 2 + right[3] ^ 2)
		if rlen < 1e-12 then return makeCFrame(eye.x, eye.y, eye.z) end
	end
	right = { right[1] / rlen, right[2] / rlen, right[3] / rlen }
	local trueUp = cross(back, right)
	return makeCFrame(eye.x, eye.y, eye.z, {
		right[1], trueUp[1], back[1],
		right[2], trueUp[2], back[2],
		right[3], trueUp[3], back[3],
	})
end

local function decodeTyped(value)
	if type(value) ~= "table" or value["$type"] == nil then
		return value
	end
	local kind = value["$type"]
	local v = value.value
	if kind == "Vector3" then
		return makeTyped("Vector3", { x = v[1], y = v[2], z = v[3] })
	elseif kind == "Vector2" then
		return makeTyped("Vector2", { x = v[1], y = v[2] })
	elseif kind == "Color3" then
		return makeTyped("Color3", { r = v[1], g = v[2], b = v[3] })
	elseif kind == "UDim" then
		return makeTyped("UDim", { scale = v[1], offset = v[2] })
	elseif kind == "UDim2" then
		return makeTyped("UDim2", { xs = v[1], xo = v[2], ys = v[3], yo = v[4] })
	elseif kind == "CFrame" then
		return makeCFrame(v.position[1], v.position[2], v.position[3],
			table.clone(v.rotation))
	elseif kind == "Enum" then
		return enumItem(v.enum, v.name)
	elseif kind == "BrickColor" then
		return makeTyped("BrickColor", { number = v })
	elseif kind == "NumberRange" then
		return makeTyped("NumberRange", { min = v.min, max = v.max })
	elseif kind == "Rect" then
		return makeTyped("Rect", { minx = v.min[1], miny = v.min[2],
			maxx = v.max[1], maxy = v.max[2] })
	elseif kind == "Ref" then
		return { __refId = v }
	end
	failTier3(`typedValue.{kind}`, "tipe bundle tidak dikenal shim")
end

local function kindOfValue(value)
	local t = type(value)
	if t == "table" then
		return typedKind[value] or "table"
	end
	return t
end

local function valueMatchesKind(kind, value)
	if kind == "any" then
		return true
	end
	if kind == "Ref" then
		return value == nil or (type(value) == "table" and value.ClassName ~= nil)
	end
	if kind == "Enum" then
		return typedKind[value] == "EnumItem"
	end
	return kindOfValue(value) == kind
end

-- Skema property generik ---------------------------------------------
-- Hanya property di skema (atau yang tersimpan dari bundle) yang
-- boleh dibaca/ditulis; sisanya Tier 3. Default dicatat supaya
-- property non-default saja di bundle tetap terbaca benar.

local function P(kind, default)
	return { kind = kind, default = default }
end
local function TV(kind, value)
	return { ["$type"] = kind, value = value }
end
local IDENTITY_CFRAME = TV("CFrame", {
	position = { 0, 0, 0 },
	rotation = { 1, 0, 0, 0, 1, 0, 0, 0, 1 },
})

local PROPERTY_SCHEMA = {
	Instance = {
		Archivable = P("boolean", true),
	},
	BasePart = {
		Size = P("Vector3", TV("Vector3", { 4, 1, 2 })),
		Position = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		CFrame = P("CFrame", IDENTITY_CFRAME),
		Color = P("Color3", TV("Color3", { 0.639216, 0.635294, 0.647059 })),
		BrickColor = P("BrickColor", TV("BrickColor", 194)),
		Material = P("Enum", TV("Enum", { enum = "Material", name = "Plastic" })),
		Transparency = P("number", 0),
		Reflectance = P("number", 0),
		Anchored = P("boolean", false),
		CanCollide = P("boolean", true),
		CanTouch = P("boolean", true),
		CanQuery = P("boolean", true),
		CastShadow = P("boolean", true),
		Massless = P("boolean", false),
		Locked = P("boolean", false),
		CustomPhysicalProperties = P("any", nil),
	},
	Part = {
		Shape = P("Enum", TV("Enum", { enum = "PartType", name = "Block" })),
	},
	MeshPart = {
		MeshId = P("string", ""),
		TextureId = P("string", ""),
		CollisionFidelity = P("Enum", TV("Enum", { enum = "CollisionFidelity", name = "Default" })),
		RenderFidelity = P("Enum", TV("Enum", { enum = "RenderFidelity", name = "Automatic" })),
	},
	SpawnLocation = {
		Size = P("Vector3", TV("Vector3", { 6, 1, 6 })),
		Enabled = P("boolean", true),
		Neutral = P("boolean", true),
		Duration = P("number", 10),
		AllowTeamChangeOnTouch = P("boolean", false),
		TeamColor = P("BrickColor", TV("BrickColor", 194)),
	},
	Seat = {
		Disabled = P("boolean", false),
		Occupant = P("Ref", nil),
	},
	VehicleSeat = {
		MaxSpeed = P("number", 25),
		Torque = P("number", 10),
		TurnSpeed = P("number", 1),
	},
	TrussPart = {
		Style = P("Enum", TV("Enum", { enum = "Style", name = "AlternatingSupports" })),
	},
	UnionOperation = {
		UsePartColor = P("boolean", false),
	},
	Terrain = {
		WaterColor = P("Color3", TV("Color3", { 0.047, 0.329, 0.361 })),
		WaterTransparency = P("number", 0.3),
		WaterWaveSize = P("number", 0.15),
		WaterWaveSpeed = P("number", 10),
		WaterReflectance = P("number", 0.1),
		Decoration = P("boolean", true),
	},
	Model = {
		PrimaryPart = P("Ref", nil),
	},
	Workspace = {
		Gravity = P("number", 196.2),
		CurrentCamera = P("Ref", nil),
		FallenPartsDestroyHeight = P("number", -500),
	},
	Tool = {
		RequiresHandle = P("boolean", true),
		Enabled = P("boolean", true),
		CanBeDropped = P("boolean", true),
		ToolTip = P("string", ""),
		Grip = P("CFrame", IDENTITY_CFRAME),
	},
	Humanoid = {
		Health = P("number", 100),
		MaxHealth = P("number", 100),
		WalkSpeed = P("number", 16),
		JumpHeight = P("number", 7.2),
		JumpPower = P("number", 50),
		UseJumpPower = P("boolean", false),
		DisplayName = P("string", ""),
		AutoRotate = P("boolean", true),
		HipHeight = P("number", 0),
		PlatformStand = P("boolean", false),
		Sit = P("boolean", false),
		RigType = P("Enum", TV("Enum", { enum = "HumanoidRigType", name = "R6" })),
	},
	Camera = {
		FieldOfView = P("number", 70),
		CameraType = P("Enum", TV("Enum", { enum = "CameraType", name = "Fixed" })),
		CFrame = P("CFrame", IDENTITY_CFRAME),
		Focus = P("CFrame", IDENTITY_CFRAME),
	},
	Attachment = {
		Position = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		CFrame = P("CFrame", IDENTITY_CFRAME),
		Visible = P("boolean", false),
	},
	Decal = {
		Texture = P("string", ""),
		Transparency = P("number", 0),
		Color3 = P("Color3", TV("Color3", { 1, 1, 1 })),
	},
	Texture = {
		StudsPerTileU = P("number", 2),
		StudsPerTileV = P("number", 2),
	},
	BaseScript = {
		Disabled = P("boolean", false),
	},
	ProximityPrompt = {
		ActionText = P("string", "Interact"),
		ObjectText = P("string", ""),
		Enabled = P("boolean", true),
		HoldDuration = P("number", 0),
		MaxActivationDistance = P("number", 10),
		RequiresLineOfSight = P("boolean", true),
		KeyboardKeyCode = P("Enum", TV("Enum", { enum = "KeyCode", name = "E" })),
		GamepadKeyCode = P("Enum", TV("Enum", { enum = "KeyCode", name = "ButtonX" })),
		ClickablePrompt = P("boolean", true),
		Exclusivity = P("Enum", TV("Enum", { enum = "ProximityPromptExclusivity", name = "OnePerButton" })),
		Style = P("Enum", TV("Enum", { enum = "ProximityPromptStyle", name = "Default" })),
		UIOffset = P("Vector2", TV("Vector2", { 0, 0 })),
	},
	IntValue = { Value = P("number", 0) },
	NumberValue = { Value = P("number", 0) },
	StringValue = { Value = P("string", "") },
	BoolValue = { Value = P("boolean", false) },
	ObjectValue = { Value = P("Ref", nil) },
	Color3Value = { Value = P("Color3", TV("Color3", { 1, 1, 1 })) },
	Vector3Value = { Value = P("Vector3", TV("Vector3", { 0, 0, 0 })) },
	CFrameValue = { Value = P("CFrame", IDENTITY_CFRAME) },
	BrickColorValue = { Value = P("BrickColor", TV("BrickColor", 194)) },
	GuiObject = {
		Visible = P("boolean", true),
		BackgroundColor3 = P("Color3", TV("Color3", { 0.639216, 0.635294, 0.647059 })),
		BackgroundTransparency = P("number", 0),
		BorderColor3 = P("Color3", TV("Color3", { 0.106, 0.165, 0.208 })),
		BorderSizePixel = P("number", 1),
		Position = P("UDim2", TV("UDim2", { 0, 0, 0, 0 })),
		Size = P("UDim2", TV("UDim2", { 0, 100, 0, 100 })),
		AnchorPoint = P("Vector2", TV("Vector2", { 0, 0 })),
		ZIndex = P("number", 1),
		LayoutOrder = P("number", 0),
		ClipsDescendants = P("boolean", false),
		Active = P("boolean", false),
		Selectable = P("boolean", false),
		Rotation = P("number", 0),
		AutomaticSize = P("Enum", TV("Enum", { enum = "AutomaticSize", name = "None" })),
		SizeConstraint = P("Enum", TV("Enum", { enum = "SizeConstraint", name = "RelativeXY" })),
	},
	Frame = {
		Style = P("Enum", TV("Enum", { enum = "FrameStyle", name = "Custom" })),
	},
	TextLabel = {
		Text = P("string", "Label"),
		TextColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
		TextSize = P("number", 14),
		Font = P("Enum", TV("Enum", { enum = "Font", name = "Legacy" })),
		TextScaled = P("boolean", false),
		TextWrapped = P("boolean", false),
		TextXAlignment = P("Enum", TV("Enum", { enum = "TextXAlignment", name = "Center" })),
		TextYAlignment = P("Enum", TV("Enum", { enum = "TextYAlignment", name = "Center" })),
		RichText = P("boolean", false),
		LineHeight = P("number", 1),
		TextTransparency = P("number", 0),
	},
	TextButton = {
		Text = P("string", "Button"),
		TextColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
		TextSize = P("number", 14),
		Font = P("Enum", TV("Enum", { enum = "Font", name = "Legacy" })),
		TextScaled = P("boolean", false),
		TextWrapped = P("boolean", false),
		AutoButtonColor = P("boolean", true),
		Modal = P("boolean", false),
		TextXAlignment = P("Enum", TV("Enum", { enum = "TextXAlignment", name = "Center" })),
		TextYAlignment = P("Enum", TV("Enum", { enum = "TextYAlignment", name = "Center" })),
		RichText = P("boolean", false),
		LineHeight = P("number", 1),
		TextTransparency = P("number", 0),
	},
	TextBox = {
		Text = P("string", ""),
		PlaceholderText = P("string", ""),
		TextColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
		TextSize = P("number", 14),
		Font = P("Enum", TV("Enum", { enum = "Font", name = "Legacy" })),
		ClearTextOnFocus = P("boolean", true),
		MultiLine = P("boolean", false),
		TextEditable = P("boolean", true),
	},
	ImageLabel = {
		Image = P("string", ""),
		ImageColor3 = P("Color3", TV("Color3", { 1, 1, 1 })),
		ImageTransparency = P("number", 0),
		ScaleType = P("Enum", TV("Enum", { enum = "ScaleType", name = "Stretch" })),
	},
	ImageButton = {
		Image = P("string", ""),
		ImageColor3 = P("Color3", TV("Color3", { 1, 1, 1 })),
		ImageTransparency = P("number", 0),
		AutoButtonColor = P("boolean", true),
	},
	ScreenGui = {
		Enabled = P("boolean", true),
		ResetOnSpawn = P("boolean", true),
		DisplayOrder = P("number", 0),
		IgnoreGuiInset = P("boolean", false),
		ZIndexBehavior = P("Enum", TV("Enum", { enum = "ZIndexBehavior", name = "Sibling" })),
	},
	BillboardGui = {
		Enabled = P("boolean", true),
		AlwaysOnTop = P("boolean", false),
		Active = P("boolean", false),
		Size = P("UDim2", TV("UDim2", { 0, 200, 0, 50 })),
		StudsOffset = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		MaxDistance = P("number", 0),
		Adornee = P("Ref", nil),
		LightInfluence = P("number", 1),
	},
	SurfaceGui = {
		Enabled = P("boolean", true),
		AlwaysOnTop = P("boolean", false),
		Active = P("boolean", false),
		Face = P("Enum", TV("Enum", { enum = "NormalId", name = "Front" })),
		PixelsPerStud = P("number", 50),
		Adornee = P("Ref", nil),
		LightInfluence = P("number", 1),
		MaxDistance = P("number", 0),
	},
	UICorner = {
		CornerRadius = P("UDim", TV("UDim", { 0, 8 })),
	},
	UIStroke = {
		Color = P("Color3", TV("Color3", { 0, 0, 0 })),
		Thickness = P("number", 1),
		Transparency = P("number", 0),
		ApplyStrokeMode = P("Enum", TV("Enum", { enum = "ApplyStrokeMode", name = "Contextual" })),
	},
	UIPadding = {
		PaddingTop = P("UDim", TV("UDim", { 0, 0 })),
		PaddingBottom = P("UDim", TV("UDim", { 0, 0 })),
		PaddingLeft = P("UDim", TV("UDim", { 0, 0 })),
		PaddingRight = P("UDim", TV("UDim", { 0, 0 })),
	},
	UIListLayout = {
		FillDirection = P("Enum", TV("Enum", { enum = "FillDirection", name = "Vertical" })),
		HorizontalAlignment = P("Enum", TV("Enum", { enum = "HorizontalAlignment", name = "Center" })),
		VerticalAlignment = P("Enum", TV("Enum", { enum = "VerticalAlignment", name = "Top" })),
		Padding = P("UDim", TV("UDim", { 0, 0 })),
		SortOrder = P("Enum", TV("Enum", { enum = "SortOrder", name = "LayoutOrder" })),
	},
	UIGridLayout = {
		CellSize = P("UDim2", TV("UDim2", { 0, 100, 0, 100 })),
		CellPadding = P("UDim2", TV("UDim2", { 0, 5, 0, 5 })),
		FillDirectionMaxCells = P("number", 0),
		FillDirection = P("Enum", TV("Enum", { enum = "FillDirection", name = "Horizontal" })),
		SortOrder = P("Enum", TV("Enum", { enum = "SortOrder", name = "LayoutOrder" })),
		StartCorner = P("Enum", TV("Enum", { enum = "StartCorner", name = "TopLeft" })),
		HorizontalAlignment = P("Enum", TV("Enum", { enum = "HorizontalAlignment", name = "Left" })),
		VerticalAlignment = P("Enum", TV("Enum", { enum = "VerticalAlignment", name = "Top" })),
	},
	Sound = {
		Volume = P("number", 0.5),
		PlaybackSpeed = P("number", 1),
		SoundId = P("string", ""),
		Looped = P("boolean", false),
		Playing = P("boolean", false),
		TimePosition = P("number", 0),
	},
	PointLight = {
		Color = P("Color3", TV("Color3", { 1, 1, 1 })),
		Brightness = P("number", 1),
		Range = P("number", 8),
		Enabled = P("boolean", true),
		Shadows = P("boolean", false),
	},
	SpotLight = {
		Color = P("Color3", TV("Color3", { 1, 1, 1 })),
		Brightness = P("number", 1),
		Range = P("number", 8),
		Enabled = P("boolean", true),
		Shadows = P("boolean", false),
		Angle = P("number", 90),
		Face = P("Enum", TV("Enum", { enum = "NormalId", name = "Front" })),
	},
	SurfaceLight = {
		Color = P("Color3", TV("Color3", { 1, 1, 1 })),
		Brightness = P("number", 1),
		Range = P("number", 8),
		Enabled = P("boolean", true),
		Shadows = P("boolean", false),
		Angle = P("number", 90),
		Face = P("Enum", TV("Enum", { enum = "NormalId", name = "Front" })),
	},
	WeldConstraint = {
		Enabled = P("boolean", true),
		Part0 = P("Ref", nil),
		Part1 = P("Ref", nil),
	},
	Weld = {
		Part0 = P("Ref", nil),
		Part1 = P("Ref", nil),
		C0 = P("CFrame", IDENTITY_CFRAME),
		C1 = P("CFrame", IDENTITY_CFRAME),
	},
	Motor6D = {
		Part0 = P("Ref", nil),
		Part1 = P("Ref", nil),
		C0 = P("CFrame", IDENTITY_CFRAME),
		C1 = P("CFrame", IDENTITY_CFRAME),
		Transform = P("CFrame", IDENTITY_CFRAME),
	},
	Lighting = {
		Brightness = P("number", 3),
		ClockTime = P("number", 14.5),
		Ambient = P("Color3", TV("Color3", { 0, 0, 0 })),
		OutdoorAmbient = P("Color3", TV("Color3", { 0.5, 0.5, 0.5 })),
		FogColor = P("Color3", TV("Color3", { 0.75, 0.75, 0.75 })),
		FogStart = P("number", 0),
		FogEnd = P("number", 100000),
		GlobalShadows = P("boolean", true),
		Technology = P("Enum", TV("Enum", { enum = "Technology", name = "ShadowMap" })),
		EnvironmentDiffuseScale = P("number", 1),
		EnvironmentSpecularScale = P("number", 1),
	},
	Player = {
		UserId = P("number", 1),
		DisplayName = P("string", "Player"),
		AccountAge = P("number", 0),
		Character = P("Ref", nil),
		Team = P("Ref", nil),
		Neutral = P("boolean", true),
	},
	Players = {
		CharacterAutoLoads = P("boolean", true),
		RespawnTime = P("number", 5),
		MaxPlayers = P("number", 1),
	},
	StarterPlayer = {
		CharacterWalkSpeed = P("number", 16),
		CharacterJumpHeight = P("number", 7.2),
		CharacterJumpPower = P("number", 50),
		CharacterUseJumpPower = P("boolean", false),
		LoadCharacterAppearance = P("boolean", true),
	},
	DataModel = {
		PlaceId = P("number", 0),
		GameId = P("number", 0),
		JobId = P("string", ""),
	},
	Team = {
		TeamColor = P("BrickColor", TV("BrickColor", 194)),
		AutoAssignable = P("boolean", true),
	},
}

local schemaCache = {}
local function schemaFor(className)
	local cached = schemaCache[className]
	if cached ~= nil then
		return cached
	end
	local merged = {}
	for _, name in classChain(className) do
		local group = PROPERTY_SCHEMA[name]
		if group ~= nil then
			for key, spec in group do
				merged[key] = spec
			end
		end
	end
	schemaCache[className] = merged
	return merged
end

-- Member yang dikenal tapi task-nya belum tiba: fail-loud berlabel,
-- bukan nil diam. Kunci: class -> member -> label API.
local NOT_YET = {
	-- ProximityPrompt (jarak/E/hold) + Humanoid:MoveTo hidup T10
	-- (host bridge + overlay HTML, ADR-0010).
	BasePart = {
		ApplyImpulse = "BasePart:ApplyImpulse (fisika Tier 3)",
	},
	Players = {
		-- Pemain lain = multiplayer, cut list v1.
		GetPlayerByUserId = "Players:GetPlayerByUserId (multiplayer Tier 3)",
	},
	BaseScript = { Source = "Script.Source (tidak terbaca runtime)" },
	ModuleScript = { Source = "ModuleScript.Source (tidak terbaca runtime)" },
	Sound = { Play = "Sound:Play (Tier 2 stub belum T07)", Stop = "Sound:Stop (Tier 2 stub belum T07)" },
	Workspace = { Raycast = "Workspace:Raycast (Tier 2/3, audit T11)" },
}

local function notYetLabel(className, key)
	for _, name in classChain(className) do
		local group = NOT_YET[name]
		if group ~= nil and group[key] ~= nil then
			return group[key]
		end
	end
	return nil
end

-- Record instance + proxy ---------------------------------------------

local recordsById = {}
local proxyToRecord = {}
local liveCount = 0
local runtimeCounter = 0
-- Id runtime ter-namespace per konteks (Dot PR#10 B2):
-- runtime:server:N dan runtime:client:N tidak pernah tabrakan
-- walau counter kedua konteks sama; host me-route event prompt
-- runtime hanya ke konteks pemiliknya.
local function nextRuntimeId()
	runtimeCounter += 1
	return `runtime:{CONTEXT_NAME}:{runtimeCounter}`
end
local gameRecord = nil
local serviceRecords = {}
local tagRegistry = {} -- tag -> { [record] = true }
local tagAddedSignals = {}
local tagRemovedSignals = {}
local objectValues = {} -- set record ObjectValue hidup

local EVENT_NAMES = {
	Changed = true, ChildAdded = true, ChildRemoved = true,
	DescendantAdded = true, DescendantRemoving = true,
	AncestryChanged = true, AttributeChanged = true,
	Died = true, CharacterAdded = true, CharacterRemoving = true,
	PlayerAdded = true, PlayerRemoving = true,
	OnServerEvent = true, OnClientEvent = true,
	Triggered = true, TriggerEnded = true,
	PromptButtonHoldBegan = true, PromptButtonHoldEnded = true,
	MoveToFinished = true, Touched = true, TouchEnded = true,
	MouseButton1Click = true, MouseButton1Down = true,
	MouseButton1Up = true, Activated = true,
}
local EVENT_CLASS = {
	Died = "Humanoid", CharacterAdded = "Player",
	CharacterRemoving = "Player", PlayerAdded = "Players",
	PlayerRemoving = "Players", OnServerEvent = "RemoteEvent",
	OnClientEvent = "RemoteEvent", Triggered = "ProximityPrompt",
	TriggerEnded = "ProximityPrompt",
	PromptButtonHoldBegan = "ProximityPrompt",
	PromptButtonHoldEnded = "ProximityPrompt",
	MoveToFinished = "Humanoid",
	Touched = "BasePart", TouchEnded = "BasePart",
	MouseButton1Click = "GuiButton", MouseButton1Down = "GuiButton",
	MouseButton1Up = "GuiButton", Activated = "GuiButton",
}
local function eventAllowed(record, key)
	if not EVENT_NAMES[key] then return false end
	local cls = EVENT_CLASS[key]
	if cls == "GuiButton" then
		return record.className == "TextButton"
			or record.className == "ImageButton"
	end
	return cls == nil or isAClass(record.className, cls)
end

local function getSignal(record, name)
	local signal = record.signals[name]
	if signal == nil then
		signal = SignalClass.new()
		record.signals[name] = signal
	end
	return signal
end

local function fireSignal(record, name, ...)
	local signal = record.signals[name]
	if signal ~= nil then
		signal:Fire(...)
	end
end

local function clearSignal(signal)
	local waiters = signal._waiters
	signal._waiters = {}
	for _, connection in signal._connections do
		connection.Connected = false
	end
	signal._connections = {}
	for _, co in waiters do
		SchedulerLib._resume(co, nil)
	end
end

local function descendantsOf(record, out)
	out = out or {}
	for _, child in record.children do
		table.insert(out, child)
		descendantsOf(child, out)
	end
	return out
end

local function isAncestorRecord(ancestor, record)
	local cursor = record.parent
	while cursor ~= nil do
		if cursor == ancestor then
			return true
		end
		cursor = cursor.parent
	end
	return false
end

local function findChildRecord(record, name, recursive)
	for _, child in record.children do
		if child.name == name then
			return child
		end
	end
	if recursive then
		for _, child in record.children do
			local found = findChildRecord(child, name, true)
			if found ~= nil then
				return found
			end
		end
	end
	return nil
end

local function fullName(record)
	local parts = {}
	local cursor = record
	while cursor ~= nil and cursor ~= gameRecord do
		table.insert(parts, 1, cursor.name)
		cursor = cursor.parent
	end
	return table.concat(parts, ".")
end

-- Dirty queue world bridge (T08): mutasi Luau property world
-- ter-coalesce per instance, di-drain host sekali per frame.
-- Origin flag: tulis dari controller/avatar host (suppressDirty>0)
-- tidak masuk antrean, jadi tidak ada echo flush.
local dirtySet = {}
local dirtyOrder = {}
local suppressDirty = 0
-- Antrean Humanoid:MoveTo (T10): script hanya mencatat niat;
-- host bridge yang mensimulasikan gerak AABB (NPC) / controller
-- (player) dan mem-fire MoveToFinished. Satu request per Humanoid:
-- MoveTo baru menggantikan yang lama TANPA MoveToFinished untuk
-- yang lama (semantik Roblox, gate T10).
local moveRequestQueue = {}
local moveRequestByHumanoid = {}
local playerRecord = nil
local characterRecord = nil
local humanoidRecord = nil
local hrpRecord = nil
local respawnCharacter -- forward, diisi blok Player T08
local resetGuiOnSpawn -- forward T09, diisi blok PlayerGui
local runLocalScriptsIn -- forward T09, diisi runner script
local DIRTY_KEYS = {
	CFrame = true, Position = true, Size = true, Color = true,
	Transparency = true, CanCollide = true, CanTouch = true,
	WalkSpeed = true, JumpHeight = true, Health = true,
	-- Ancestry/destroy eksplisit (Dot PR#9 loop 2): host merge
	-- per-property dari daftar `changed`, jadi Parent/Destroyed
	-- harus tercatat sebagai key, bukan entry tanpa key.
	Parent = true, Destroyed = true, Name = true,
}
-- key opsional: Position/CFrame menandai positionChanged eksplisit
-- pada entry ter-coalesce (Dot PR#8 B1) — mutasi visual saja
-- (Transparency/Color) tidak boleh terbaca host sebagai teleport.
-- Semua key yang benar-benar ditulis tercatat di flags.changed
-- (Dot PR#9 loop 2 B1): entry tetap membawa props penuh konteks
-- ini, tapi host hanya boleh menimpakan property di `changed` —
-- Color client saja tidak boleh menimpa CFrame/Size/inWorkspace
-- server dengan nilai basi konteks client.
local GUI_CLASSES = {
	ScreenGui = true, BillboardGui = true, SurfaceGui = true,
	Frame = true, TextLabel = true, TextButton = true, TextBox = true,
	ImageLabel = true, ImageButton = true, ScrollingFrame = true,
	CanvasGroup = true, UICorner = true, UIStroke = true,
	UIPadding = true, UIListLayout = true, UIGridLayout = true,
}
local function isGuiClass(className)
	return GUI_CLASSES[className] == true
end
local function markDirty(record, key)
	if suppressDirty > 0 then return end
	-- GUI (T09): semua tulis property + ancestry/destroy masuk dirty
	-- supaya host me-refresh snapshot DOM; world part tetap terfilter
	-- DIRTY_KEYS supaya mutasi visual non-bridge tidak membanjiri.
	if isGuiClass(record.className)
		or record.className == "ProximityPrompt" then
		-- lolos: GUI + prompt (T10) semua tulis masuk dirty supaya
		-- host me-refresh snapshot DOM/prompt (Enabled/teks/hold).
	elseif isAClass(record.className, "BasePart")
		or record.className == "Humanoid" then
		if key ~= nil and not DIRTY_KEYS[key] then return end
	else
		return
	end
	local flags = dirtySet[record]
	if flags == nil then
		flags = { positionChanged = false, changed = {}, changedSet = {} }
		dirtySet[record] = flags
		table.insert(dirtyOrder, record)
	end
	if key ~= nil and not flags.changedSet[key] then
		flags.changedSet[key] = true
		table.insert(flags.changed, key)
	end
	if key == "Position" or key == "CFrame" then
		flags.positionChanged = true
		-- Position menulis CFrame.Position (rotasi dipertahankan):
		-- CFrame ikut berubah walau yang ditulis Position.
		if not flags.changedSet.CFrame then
			flags.changedSet.CFrame = true
			table.insert(flags.changed, "CFrame")
		end
	end
end

local function getPropertyValue(record, key)
	-- Position <-> CFrame sinkron (T08): bundle bisa hanya membawa
	-- salah satu; yang lain diturunkan, bukan default 0 yang salah.
	if key == "Position" and schemaFor(record.className).CFrame ~= nil then
		local cf = record.properties.CFrame
		if cf ~= nil then return typedField(typedData[cf], "Position") end
	end
	if key == "CFrame" and record.properties.CFrame == nil
		and record.properties.Position ~= nil then
		local pos = typedData[record.properties.Position]
		return makeCFrame(pos.x, pos.y, pos.z)
	end
	local stored = record.properties[key]
	if stored ~= nil then
		return stored
	end
	local spec = schemaFor(record.className)[key]
	if spec ~= nil and spec.default ~= nil then
		if type(spec.default) == "table" then
			return decodeTyped(spec.default)
		end
		return spec.default
	end
	return nil
end

local function firePropertyChanged(record, key, value)
	-- ValueBase.Changed membawa nilai baru; Instance.Changed umum
	-- membawa nama property (semantik Roblox).
	if key == "Value" and isAClass(record.className, "ValueBase") then
		fireSignal(record, "Changed", value)
	else
		fireSignal(record, "Changed", key)
	end
	local signal = record.propSignals[key]
	if signal ~= nil then
		signal:Fire()
	end
end

local setParent -- forward
local destroyRecord -- forward
local cloneRecord -- forward
local requireModule -- forward
local METHODS = {}

local function assertRecord(value, api)
	local record = type(value) == "table" and proxyToRecord[value] or nil
	if record == nil then
		error(`{api}: argument must be an Instance`, 3)
	end
	return record
end

local function setPropertyValue(record, key, value)
	if record.destroyed then
		error(`{record.className}.{key}: instance is destroyed`, 3)
	end
	local spec = schemaFor(record.className)[key]
	if spec ~= nil then
		if not valueMatchesKind(spec.kind, value) then
			failTier3(
				`{record.className}.{key}`,
				`nilai {kindOfValue(value)} tidak cocok skema {spec.kind}`
			)
		end
	elseif record.properties[key] ~= nil then
		-- Property dari bundle di luar skema: tulis hanya jenis sama.
		local existingKind = kindOfValue(record.properties[key])
		if not valueMatchesKind(existingKind, value) then
			failTier3(
				`{record.className}.{key}`,
				`nilai {kindOfValue(value)} tidak cocok jenis bundle {existingKind}`
			)
		end
	else
		local label = notYetLabel(record.className, key)
		if label ~= nil then
			failTier3(label, "belum didukung di T07")
		end
		failTier3(
			`{record.className}.{key}`,
			"property di luar kontrak Tier 1 (API-CONTRACT)"
		)
	end
	local old = getPropertyValue(record, key)
	if old == value then
		return
	end
	-- Position menulis CFrame.Position, rotasi dipertahankan;
	-- CFrame menulis Position. Keduanya fire Changed.
	if (key == "Position" or key == "CFrame")
		and schemaFor(record.className).CFrame ~= nil
		and schemaFor(record.className).Position ~= nil then
		local cf
		if key == "CFrame" then
			cf = value
		else
			local current = typedData[getPropertyValue(record, "CFrame")]
			local pos = typedData[value]
			cf = makeCFrame(pos.x, pos.y, pos.z, table.clone(current.r))
		end
		record.properties.CFrame = cf
		record.properties.Position = typedField(typedData[cf], "Position")
		markDirty(record, key)
		firePropertyChanged(record, "CFrame", cf)
		firePropertyChanged(record, "Position", record.properties.Position)
		return
	end
	record.properties[key] = value
	markDirty(record, key)
	firePropertyChanged(record, key, value)
	if record.className == "Humanoid" and key == "Health" then
		if value <= 0 and not record._diedFired then
			record._diedFired = true
			fireSignal(record, "Died")
		elseif value > 0 then
			record._diedFired = false
		end
	end
end

setParent = function(record, newParent)
	if record.destroyed or record.parentLocked then
		error(`{record.className}.Parent: instance is destroyed / Parent locked`, 3)
	end
	if record == gameRecord then
		error("DataModel.Parent cannot be changed", 3)
	end
	if SERVICE_SET[record.className] and record.parent == gameRecord then
		error(`{record.className}.Parent: service cannot be reparented`, 3)
	end
	if newParent ~= nil then
		if newParent.destroyed then
			error(`{record.className}.Parent: new parent is destroyed`, 3)
		end
		if newParent == record or isAncestorRecord(record, newParent) then
			error(`{record.className}.Parent: cannot parent to self/descendant (cycle)`, 3)
		end
	end
	local oldParent = record.parent
	if oldParent == newParent then
		return
	end
	if oldParent ~= nil then
		for i, child in oldParent.children do
			if child == record then
				table.remove(oldParent.children, i)
				break
			end
		end
		record.parent = nil
		fireSignal(oldParent, "ChildRemoved", record.proxy)
		local cursor = oldParent
		while cursor ~= nil do
			fireSignal(cursor, "DescendantRemoving", record.proxy)
			cursor = cursor.parent
		end
	end
	record.parent = newParent
	if newParent ~= nil then
		table.insert(newParent.children, record)
		-- WaitForChild yang menunggu nama ini resume tepat sekali
		-- (waiter dicabut sebelum resume di scheduler).
		SchedulerLib._resolveChildWaiters(newParent.proxy, record.name, record.proxy)
		fireSignal(newParent, "ChildAdded", record.proxy)
		local cursor = newParent
		while cursor ~= nil do
			fireSignal(cursor, "DescendantAdded", record.proxy)
			cursor = cursor.parent
		end
	end
	fireSignal(record, "AncestryChanged", record.proxy, newParent and newParent.proxy or nil)
	for _, descendant in descendantsOf(record) do
		fireSignal(
			descendant,
			"AncestryChanged",
			descendant.proxy,
			descendant.parent and descendant.parent.proxy or nil
		)
	end
	firePropertyChanged(record, "Parent", newParent and newParent.proxy or nil)
	-- Ancestry berubah: part keturunan ikut dirty supaya host
	-- menambah/mencabut collider saat ancestor pindah masuk/keluar
	-- Workspace (Dot PR#8 B2), bukan hanya record yang di-reparent.
	markDirty(record, "Parent")
	for _, descendant in descendantsOf(record) do
		markDirty(descendant, "Parent")
	end
end

local function registerTag(record, tag)
	local set = tagRegistry[tag]
	if set == nil then
		set = {}
		tagRegistry[tag] = set
	end
	set[record] = true
end

local function addTag(record, tag)
	if type(tag) ~= "string" or tag == "" then
		error("AddTag: tag must be a non-empty string", 3)
	end
	if record.tags[tag] then
		return
	end
	record.tags[tag] = true
	table.insert(record.tagsList, tag)
	registerTag(record, tag)
	local signal = tagAddedSignals[tag]
	if signal ~= nil then
		signal:Fire(record.proxy)
	end
end

local function removeTag(record, tag)
	if not record.tags[tag] then
		return
	end
	record.tags[tag] = nil
	for i, name in record.tagsList do
		if name == tag then
			table.remove(record.tagsList, i)
			break
		end
	end
	local set = tagRegistry[tag]
	if set ~= nil then
		set[record] = nil
	end
	local signal = tagRemovedSignals[tag]
	if signal ~= nil then
		signal:Fire(record.proxy)
	end
end

local cancelTweensFor = function() end -- diisi blok Tween T08
destroyRecord = function(record)
	if record.destroyed then
		return
	end
	-- Anak dulu (rekursif), lalu lepas dari parent.
	local children = table.clone(record.children)
	for _, child in children do
		destroyRecord(child)
	end
	record.children = {}
	-- Waiter WaitForChild pada instance ini: resume nil + warn,
	-- tidak ada thread bocor (stats childWaiters kembali 0).
	SchedulerLib._cancelChildWaiters(record.proxy, "parent destroyed")
	local parent = record.parent
	if parent ~= nil then
		for i, child in parent.children do
			if child == record then
				table.remove(parent.children, i)
				break
			end
		end
		record.parent = nil
		fireSignal(parent, "ChildRemoved", record.proxy)
	end
	-- ObjectValue yang menunjuk ke sini menjadi nil + Changed(nil).
	-- Ref generik lain (Part0 dll) tetap menunjuk record destroyed.
	for valueRecord in objectValues do
		if valueRecord ~= record and valueRecord.properties.Value == record.proxy then
			valueRecord.properties.Value = nil
			firePropertyChanged(valueRecord, "Value", nil)
		end
	end
	objectValues[record] = nil
	-- Tag dibersihkan + sinyal CollectionService removed.
	for _, tag in table.clone(record.tagsList) do
		removeTag(record, tag)
	end
	cancelTweensFor(record)
	-- MoveTo (T10): request antre yang menyentuh record ini
	-- (Humanoid/HRP/Model) dibatalkan diam — Destroy tidak pernah
	-- mem-fire MoveToFinished. Request yang sudah di host
	-- dibatalkan bridge dari dirty Destroyed.
	for i = #moveRequestQueue, 1, -1 do
		local req = moveRequestQueue[i]
		if req.humanoid == record or req.hrp == record
			or req.model == record then
			moveRequestByHumanoid[req.humanoid] = nil
			table.remove(moveRequestQueue, i)
		end
	end
	record.destroyed = true
	record.parentLocked = true
	markDirty(record, "Destroyed")
	recordsById[record.id] = nil
	liveCount -= 1
	-- Semua sinyal diputus; thread Signal:Wait resume nil.
	for _, signal in record.signals do
		clearSignal(signal)
	end
	for _, signal in record.attrSignals do
		clearSignal(signal)
	end
	for _, signal in record.propSignals do
		clearSignal(signal)
	end
	record.signals = {}
	record.attrSignals = {}
	record.propSignals = {}
end

cloneRecord = function(record, idMap)
	if getPropertyValue(record, "Archivable") == false then
		return nil
	end
	local copy = {
		id = nextRuntimeId(),
		className = record.className,
		name = record.name,
		parent = nil,
		children = {},
		properties = {},
		attributes = table.clone(record.attributes),
		tags = {},
		tagsList = {},
		signals = {},
		attrSignals = {},
		propSignals = {},
		destroyed = false,
		parentLocked = false,
		sourceFn = record.sourceFn,
	}
	idMap[record] = copy
	-- Proxy dibuat di makeProxy; clone dirakit sesudah definisinya
	-- lewat cloneWithProxy di bawah (forward lewat METHODS.Clone).
	return copy
end

local makeProxy -- forward

local function finishClone(record, idMap)
	local copy = idMap[record]
	makeProxy(copy)
	recordsById[copy.id] = copy
	liveCount += 1
	if copy.className == "ObjectValue" then
		objectValues[copy] = true
	end
	for key, value in record.properties do
		local target = type(value) == "table" and proxyToRecord[value] or nil
		if target ~= nil and idMap[target] ~= nil then
			-- Ref ke dalam subtree clone di-remap ke salinannya;
			-- Ref ke luar tetap menunjuk instance asli.
			copy.properties[key] = idMap[target].proxy
		else
			copy.properties[key] = value
		end
	end
	for _, tag in record.tagsList do
		addTag(copy, tag)
	end
	for _, child in record.children do
		if idMap[child] ~= nil then
			local childCopy = finishClone(child, idMap)
			childCopy.parent = copy
			table.insert(copy.children, childCopy)
		end
	end
	return copy
end

local function cloneSubtreeWithMap(record)
	if getPropertyValue(record, "Archivable") == false then
		return nil
	end
	-- Pass 1: buat semua record salinan (id baru) supaya remap Ref
	-- bisa menunjuk salinan mana pun di subtree.
	local idMap = {}
	local function build(source)
		if getPropertyValue(source, "Archivable") == false then
			return
		end
		cloneRecord(source, idMap)
		for _, child in source.children do
			build(child)
		end
	end
	build(record)
	-- Pass 2: proxy + property + tag + hierarki. Listener lama tidak
	-- ikut: semua sinyal salinan baru/kosong, Parent clone = nil.
	return finishClone(record, idMap), idMap
end

local function cloneSubtree(record)
	local copy = cloneSubtreeWithMap(record)
	return copy
end

-- JSON + payload Remote (T08) ---------------------------------------
-- Payload antar konteks HANYA lewat serialisasi ini: deep-clone
-- struktural (mutasi sesudah kirim tidak terlihat penerima),
-- Instance -> id (proxy target di konteks penerima), datatype ->
-- komponen. Function/thread/userdata dan tabel siklik ditolak
-- error jelas; tidak ada shared state selain Remote.

local function jsonEscape(str)
	return (str:gsub('[%z\1-\31\\"]', function(ch)
		if ch == '"' then return '\\"' end
		if ch == "\\" then return "\\\\" end
		if ch == "\n" then return "\\n" end
		if ch == "\r" then return "\\r" end
		if ch == "\t" then return "\\t" end
		return string.format("\\u%04x", string.byte(ch))
	end))
end

local jsonEncodePlain -- forward (rekursi)
jsonEncodePlain = function(value)
	local t = type(value)
	if value == nil then return "null" end
	if t == "boolean" then return tostring(value) end
	if t == "number" then
		if value ~= value or value == math.huge or value == -math.huge then
			error("JSON: angka non-finite tidak bisa dikirim", 3)
		end
		return string.format("%.17g", value)
	end
	if t == "string" then return `"{jsonEscape(value)}"` end
	if t == "table" then
		if value.__jsonArray then
			local parts = {}
			for i = 1, value.__jsonArray do
				table.insert(parts, jsonEncodePlain(value[i]))
			end
			return `[{table.concat(parts, ",")}]`
		end
		local keys = {}
		for key in value do table.insert(keys, key) end
		table.sort(keys)
		local parts = {}
		for _, key in keys do
			table.insert(parts, `"{jsonEscape(key)}":{jsonEncodePlain(value[key])}`)
		end
		return `\{{table.concat(parts, ",")}\}`
	end
	error(`JSON: tipe {t} tidak bisa dikirim`, 3)
end

local function jsonArray(items)
	items.__jsonArray = #items
	return items
end

-- Parser JSON minimum (output encoder kita sendiri).
local function jsonDecode(str)
	local pos = 1
	local parseValue
	local function skipWs()
		while pos <= #str and string.match(string.sub(str, pos, pos), "%s") do
			pos += 1
		end
	end
	local function parseString()
		pos += 1 -- quote pembuka
		local out = {}
		while pos <= #str do
			local ch = string.sub(str, pos, pos)
			if ch == '"' then
				pos += 1
				return table.concat(out)
			elseif ch == "\\" then
				local esc = string.sub(str, pos + 1, pos + 1)
				if esc == "n" then table.insert(out, "\n"); pos += 2
				elseif esc == "r" then table.insert(out, "\r"); pos += 2
				elseif esc == "t" then table.insert(out, "\t"); pos += 2
				elseif esc == "u" then
					local code = tonumber(string.sub(str, pos + 2, pos + 5), 16) or 0
					table.insert(out, utf8.char(code)); pos += 6
				else table.insert(out, esc); pos += 2 end
			else
				table.insert(out, ch); pos += 1
			end
		end
		error("JSON decode: string tidak tertutup", 2)
	end
	parseValue = function()
		skipWs()
		local ch = string.sub(str, pos, pos)
		if ch == "{" then
			pos += 1
			local obj = {}
			skipWs()
			if string.sub(str, pos, pos) == "}" then pos += 1; return obj end
			while true do
				skipWs()
				local key = parseString()
				skipWs()
				pos += 1 -- :
				obj[key] = parseValue()
				skipWs()
				local sep = string.sub(str, pos, pos)
				pos += 1
				if sep == "}" then break end
			end
			return obj
		elseif ch == "[" then
			pos += 1
			local arr = { __jsonArray = 0 }
			skipWs()
			if string.sub(str, pos, pos) == "]" then pos += 1; return arr end
			while true do
				local value = parseValue()
				arr.__jsonArray += 1
				arr[arr.__jsonArray] = value
				skipWs()
				local sep = string.sub(str, pos, pos)
				pos += 1
				if sep == "]" then break end
			end
			return arr
		elseif ch == '"' then
			return parseString()
		elseif string.sub(str, pos, pos + 3) == "true" then
			pos += 4; return true
		elseif string.sub(str, pos, pos + 4) == "false" then
			pos += 5; return false
		elseif string.sub(str, pos, pos + 3) == "null" then
			pos += 4; return nil
		else
			local numStr = string.match(string.sub(str, pos), "^%-?%d+%.?%d*[eE]?[%-+]?%d*")
			if numStr == nil or numStr == "" then
				error(`JSON decode: token tidak dikenal di {pos}`, 2)
			end
			pos += #numStr
			return tonumber(numStr)
		end
	end
	local result = parseValue()
	return result
end

local function encodePayloadValue(value, seen)
	local t = type(value)
	if value == nil then return { t = "nil" } end
	if t == "boolean" or t == "string" then return { t = t, v = value } end
	if t == "number" then
		if value ~= value or value == math.huge or value == -math.huge then
			error("Remote: angka NaN/inf tidak bisa dikirim", 3)
		end
		return { t = "number", v = value }
	end
	if t ~= "table" then
		error(`Remote: nilai {t} tidak bisa dikirim (function/thread/userdata dilarang)`, 3)
	end
	local record = proxyToRecord[value]
	if record ~= nil then
		return { t = "instance", v = record.id }
	end
	local data = typedData[value]
	if data ~= nil then
		local kind = data.kind
		if kind == "Vector3" then return { t = kind, v = jsonArray({ data.x, data.y, data.z }) }
		elseif kind == "Vector2" then return { t = kind, v = jsonArray({ data.x, data.y }) }
		elseif kind == "Color3" then return { t = kind, v = jsonArray({ data.r, data.g, data.b }) }
		elseif kind == "UDim" then return { t = kind, v = jsonArray({ data.scale, data.offset }) }
		elseif kind == "UDim2" then return { t = kind, v = jsonArray({ data.xs, data.xo, data.ys, data.yo }) }
		elseif kind == "CFrame" then
			return { t = kind, v = {
				position = jsonArray({ data.x, data.y, data.z }),
				rotation = jsonArray(table.clone(data.r)) } }
		elseif kind == "EnumItem" then
			return { t = kind, v = { enum = data.enumName, name = data.name } }
		elseif kind == "BrickColor" then return { t = kind, v = data.number } end
		error(`Remote: datatype {kind} tidak bisa dikirim`, 3)
	end
	if seen[value] then
		error("Remote: tabel siklik tidak bisa dikirim", 3)
	end
	seen[value] = true
	local count, maxIndex, isArray = 0, 0, true
	for key in value do
		count += 1
		if type(key) == "number" and key >= 1 and key == math.floor(key) then
			maxIndex = math.max(maxIndex, key)
		else
			isArray = false
		end
	end
	local entries = {}
	if isArray and count == maxIndex then
		for i = 1, count do
			table.insert(entries, encodePayloadValue(value[i], seen))
		end
		seen[value] = nil
		return { t = "array", v = jsonArray(entries) }
	end
	for key, item in value do
		local kt = type(key)
		if kt ~= "string" and kt ~= "number" then
			seen[value] = nil
			error(`Remote: kunci tabel {kt} tidak bisa dikirim`, 3)
		end
		table.insert(entries, jsonArray({
			encodePayloadValue(key, seen), encodePayloadValue(item, seen) }))
	end
	seen[value] = nil
	return { t = "dict", v = jsonArray(entries) }
end

local function encodePayloadArgs(...)
	local packed = table.pack(...)
	local items = {}
	for i = 1, packed.n do
		table.insert(items, encodePayloadValue(packed[i], {}))
	end
	return jsonEncodePlain(jsonArray(items))
end

local function decodePayloadValue(node)
	local t = node.t
	if t == "nil" then return nil end
	if t == "boolean" or t == "string" or t == "number" then return node.v end
	if t == "instance" then
		local record = recordsById[node.v]
		if record == nil or record.destroyed then
			warn(`Remote: Instance "{node.v}" tidak ada di konteks {CONTEXT_NAME}; nil dikirim`)
			return nil
		end
		return record.proxy
	end
	if t == "Vector3" then return makeTyped(t, { x = node.v[1], y = node.v[2], z = node.v[3] }) end
	if t == "Vector2" then return makeTyped(t, { x = node.v[1], y = node.v[2] }) end
	if t == "Color3" then return makeTyped(t, { r = node.v[1], g = node.v[2], b = node.v[3] }) end
	if t == "UDim" then return makeTyped(t, { scale = node.v[1], offset = node.v[2] }) end
	if t == "UDim2" then
		return makeTyped(t, { xs = node.v[1], xo = node.v[2], ys = node.v[3], yo = node.v[4] })
	end
	if t == "CFrame" then
		local rotation = {}
		for i = 1, 9 do rotation[i] = node.v.rotation[i] end
		return makeCFrame(node.v.position[1], node.v.position[2],
			node.v.position[3], rotation)
	end
	if t == "EnumItem" then return enumItem(node.v.enum, node.v.name) end
	if t == "BrickColor" then return makeTyped(t, { number = node.v }) end
	if t == "array" then
		local out = {}
		for i = 1, node.v.__jsonArray do
			out[i] = decodePayloadValue(node.v[i])
		end
		return out
	end
	if t == "dict" then
		local out = {}
		for i = 1, node.v.__jsonArray do
			local pair = node.v[i]
			out[decodePayloadValue(pair[1])] = decodePayloadValue(pair[2])
		end
		return out
	end
	error(`Remote: payload tipe {tostring(t)} tidak dikenal`, 2)
end

local function decodePayloadArgs(json)
	local nodes = jsonDecode(json)
	local args = { n = nodes.__jsonArray }
	for i = 1, nodes.__jsonArray do
		args[i] = decodePayloadValue(nodes[i])
	end
	return args
end

-- RemoteEvent/RemoteFunction loopback (T08) --------------------------
local invokeCounter = 0
local pendingInvokes = {} -- invokeId -> coroutine waiter

local function remoteSend(kind, record, payloadJson, invokeId)
	__remoteSend(kind, record.id, payloadJson, invokeId or "")
end

local function assertRemoteContext(record, api, want)
	if record.destroyed then error(`{api}: Remote sudah Destroy`, 3) end
	if CONTEXT_NAME ~= want then
		error(`{api} hanya bisa dipanggil dari konteks {want} (sekarang {CONTEXT_NAME})`, 3)
	end
end

local function invokeRemote(record, api, want, args)
	assertRemoteContext(record, api, want)
	invokeCounter += 1
	local invokeId = `{CONTEXT_NAME}:{invokeCounter}`
	local payload = encodePayloadArgs(table.unpack(args, 1, args.n))
	pendingInvokes[invokeId] = false
	remoteSend("invoke", record, payload, invokeId)
	local ok, results = SchedulerLib._yield(function(co)
		pendingInvokes[invokeId] = co
	end)
	if not ok then error(results, 2) end
	return table.unpack(results, 1, results.n)
end

local CLASS_METHODS = {
	RemoteEvent = {
		FireServer = function(self, ...)
			local record = assertRecord(self, "RemoteEvent:FireServer")
			assertRemoteContext(record, "RemoteEvent:FireServer", "client")
			remoteSend("event", record, encodePayloadArgs(...), "")
		end,
		FireClient = function(self, player, ...)
			local record = assertRecord(self, "RemoteEvent:FireClient")
			assertRemoteContext(record, "RemoteEvent:FireClient", "server")
			local target = type(player) == "table" and proxyToRecord[player] or nil
			if target == nil or target ~= playerRecord then
				error("RemoteEvent:FireClient: argumen player harus LocalPlayer (single-player)", 2)
			end
			remoteSend("event", record, encodePayloadArgs(...), "")
		end,
		FireAllClients = function(self, ...)
			local record = assertRecord(self, "RemoteEvent:FireAllClients")
			assertRemoteContext(record, "RemoteEvent:FireAllClients", "server")
			remoteSend("event", record, encodePayloadArgs(...), "")
		end,
	},
	RemoteFunction = {
		InvokeServer = function(self, ...)
			local record = assertRecord(self, "RemoteFunction:InvokeServer")
			return invokeRemote(record, "RemoteFunction:InvokeServer", "client",
				table.pack(...))
		end,
		InvokeClient = function(self, player, ...)
			local record = assertRecord(self, "RemoteFunction:InvokeClient")
			local target = type(player) == "table" and proxyToRecord[player] or nil
			if target == nil or target ~= playerRecord then
				error("RemoteFunction:InvokeClient: argumen player harus LocalPlayer (single-player)", 2)
			end
			return invokeRemote(record, "RemoteFunction:InvokeClient", "server",
				table.pack(...))
		end,
	},
	Humanoid = {
		TakeDamage = function(self, amount)
			local record = assertRecord(self, "Humanoid:TakeDamage")
			setPropertyValue(record, "Health",
				math.max(getPropertyValue(record, "Health") - num(amount, "TakeDamage amount"), 0))
		end,
		-- MoveTo (T10, ADR-0010): catat niat gerak garis lurus
		-- datar; host bridge mensimulasikan AABB + facing +
		-- timeout 8 detik dan mem-fire MoveToFinished(reached).
		-- MoveTo baru menggantikan yang lama tanpa finished palsu.
		MoveTo = function(self, point, part)
			local record = assertRecord(self, "Humanoid:MoveTo")
			if record.destroyed then
				error("Humanoid:MoveTo: Humanoid sudah Destroy", 2)
			end
			local data = type(point) == "table" and typedData[point] or nil
			if data == nil or data.kind ~= "Vector3" then
				error("Humanoid:MoveTo: argumen pertama harus Vector3", 2)
			end
			for _, axis in { "x", "y", "z" } do
				local v = data[axis]
				if type(v) ~= "number" or v ~= v
					or v == math.huge or v == -math.huge then
					error("Humanoid:MoveTo: target harus finite (bukan NaN/inf)", 2)
				end
			end
			local targetPart = nil
			if part ~= nil then
				targetPart = assertRecord(part, "Humanoid:MoveTo part")
				if not isAClass(targetPart.className, "BasePart") then
					error("Humanoid:MoveTo: argumen part harus BasePart", 2)
				end
			end
			local model = record.parent
			local root = nil
			if model ~= nil then
				local primary = getPropertyValue(model, "PrimaryPart")
				root = type(primary) == "table"
					and proxyToRecord[primary] or nil
				if root == nil or root.destroyed then
					root = findChildRecord(model, "HumanoidRootPart", false)
						or findChildRecord(model, "Torso", false)
						or findChildRecord(model, "UpperTorso", false)
				end
			end
			if root == nil or root.destroyed then
				error(
					"Humanoid:MoveTo: tidak ada HumanoidRootPart/PrimaryPart di Model",
					2)
			end
			local partIds = {}
			if model ~= nil then
				for _, descendant in descendantsOf(model) do
					if isAClass(descendant.className, "BasePart") then
						table.insert(partIds, descendant.id)
					end
				end
			end
			local cf = typedData[getPropertyValue(root, "CFrame")]
			local request = {
				humanoid = record, hrp = root, model = model,
				humanoidId = record.id, hrpId = root.id,
				modelId = model and model.id or nil,
				isPlayer = record == humanoidRecord,
				target = { data.x, data.y, data.z },
				targetPartId = targetPart and targetPart.id or nil,
				walkSpeed = getPropertyValue(record, "WalkSpeed"),
				position = { cf.x, cf.y, cf.z },
				partIds = partIds,
			}
			local old = moveRequestByHumanoid[record]
			if old ~= nil then
				for i, queued in moveRequestQueue do
					if queued == old then
						table.remove(moveRequestQueue, i)
						break
					end
				end
			end
			moveRequestByHumanoid[record] = request
			table.insert(moveRequestQueue, request)
		end,
	},
	Player = {
		LoadCharacter = function(self)
			assertRecord(self, "Player:LoadCharacter")
			-- Respawn di posisi HRP sekarang; host bridge menyinkronkan
			-- controller pada flush berikutnya (teleport dirty).
			local pos = hrpRecord and typedData[getPropertyValue(hrpRecord, "CFrame")]
				or { x = 0, y = 5, z = 0 }
			respawnCharacter(pos.x, pos.y, pos.z)
		end,
	},
}

local function classMethod(record, key)
	for _, name in classChain(record.className) do
		local group = CLASS_METHODS[name]
		if group ~= nil and group[key] ~= nil then return group[key] end
	end
	return nil
end

-- TweenService (T08) --------------------------------------------------
local activeTweens = {}

local EASING = {
	Linear = function(t) return t end,
	Sine = function(t) return 1 - math.cos(t * math.pi / 2) end,
	Quad = function(t) return t * t end,
	Cubic = function(t) return t ^ 3 end,
	Quart = function(t) return t ^ 4 end,
	Quint = function(t) return t ^ 5 end,
	Exponential = function(t)
		return t == 0 and 0 or 2 ^ (10 * (t - 1))
	end,
	Circular = function(t) return 1 - math.sqrt(1 - t * t) end,
	Back = function(t)
		local c = 1.70158
		return t * t * ((c + 1) * t - c)
	end,
	Bounce = function(t)
		-- Bounce Out dibalik jadi In.
		local function out(x)
			if x < 1 / 2.75 then return 7.5625 * x * x
			elseif x < 2 / 2.75 then x -= 1.5 / 2.75; return 7.5625 * x * x + 0.75
			elseif x < 2.5 / 2.75 then x -= 2.25 / 2.75; return 7.5625 * x * x + 0.9375
			else x -= 2.625 / 2.75; return 7.5625 * x * x + 0.984375 end
		end
		return 1 - out(1 - t)
	end,
	Elastic = function(t)
		if t == 0 or t == 1 then return t end
		return -(2 ^ (10 * (t - 1))) * math.sin((t - 1.1) * 5 * math.pi)
	end,
}

local function easeAlpha(styleName, directionName, t)
	local fn = EASING[styleName] or EASING.Linear
	if directionName == "Out" then
		return 1 - fn(1 - t)
	elseif directionName == "InOut" then
		if t < 0.5 then return fn(t * 2) / 2 end
		return 1 - fn((1 - t) * 2) / 2
	end
	return fn(t)
end

local function finishTween(tween, stateName)
	if tween._state == "Completed" or tween._state == "Cancelled" then
		return
	end
	tween._state = stateName
	for i, other in activeTweens do
		if other == tween then table.remove(activeTweens, i); break end
	end
	tween.Completed:Fire(enumItem("PlaybackState", stateName))
end

cancelTweensFor = function(record)
	for _, tween in table.clone(activeTweens) do
		if tween._record == record then
			finishTween(tween, "Cancelled")
		end
	end
end

local function tweenPlay(tween)
	if tween._state == "Playing" then return end -- Play saat jalan: no-op
	if tween._record.destroyed then
		finishTween(tween, "Cancelled")
		return
	end
	if tween._state == "Paused" then
		tween._state = "Playing"
		return
	end
	-- Mulai segar (Begin/Completed/Cancelled): capture start sekarang.
	tween._starts = {}
	for key in tween._goals do
		tween._starts[key] = getPropertyValue(tween._record, key)
	end
	tween._elapsed = 0
	tween._delayLeft = tween._info.delayTime
	-- Konflik: tween Play terbaru menang; tween lama yang menyentuh
	-- property sama di-Cancel deterministik (Completed Cancelled).
	for _, other in table.clone(activeTweens) do
		if other ~= tween and other._record == tween._record
			and (other._state == "Playing" or other._state == "Paused") then
			for key in tween._goals do
				if other._goals[key] ~= nil then
					finishTween(other, "Cancelled")
					break
				end
			end
		end
	end
	tween._state = "Playing"
	if not table.find(activeTweens, tween) then
		table.insert(activeTweens, tween)
	end
end

local function createTween(record, info, goals)
	if type(goals) ~= "table" or typedData[goals] ~= nil
		or proxyToRecord[goals] ~= nil then
		error("TweenService:Create: propertyTable harus tabel", 3)
	end
	local goalCopy = {}
	local any = false
	for key, goal in goals do
		any = true
		local spec = schemaFor(record.className)[key]
		if spec == nil and record.properties[key] == nil then
			failTier3(`TweenService:Create {record.className}.{tostring(key)}`,
				"property di luar kontrak Tier 1")
		end
		local current = getPropertyValue(record, key)
		local kindCurrent, kindGoal = kindOfValue(current), kindOfValue(goal)
		if kindCurrent ~= kindGoal
			or not (kindGoal == "number" or kindGoal == "Vector3"
				or kindGoal == "Vector2" or kindGoal == "CFrame"
				or kindGoal == "Color3" or kindGoal == "UDim"
				or kindGoal == "UDim2") then
			error(`TweenService:Create: goal {tostring(key)} tipe {kindGoal} tidak cocok {kindCurrent} / tidak bisa di-tween`, 3)
		end
		goalCopy[key] = goal
	end
	if not any then error("TweenService:Create: propertyTable kosong", 3) end
	local tween = {
		_record = record, _info = info, _goals = goalCopy, _starts = {},
		_state = "Begin", _elapsed = 0, _delayLeft = 0,
		Completed = SignalClass.new(),
	}
	tween.Play = function(self) tweenPlay(self) end
	tween.Pause = function(self)
		if self._state == "Playing" then self._state = "Paused" end
	end
	tween.Cancel = function(self)
		if self._state == "Playing" or self._state == "Paused"
			or self._state == "Begin" then
			finishTween(self, "Cancelled")
		end
	end
	return setmetatable(tween, {
		__index = function(self, key)
			if key == "PlaybackState" then
				return enumItem("PlaybackState", rawget(self, "_state"))
			end
			failTier3(`Tween.{tostring(key)}`, "member Tween di luar subset T08")
		end,
		__metatable = "The metatable is locked",
	})
end

local function updateTweens(dt)
	for _, tween in table.clone(activeTweens) do
		if tween._state ~= "Playing" then continue end
		if tween._record.destroyed then
			finishTween(tween, "Cancelled")
			continue
		end
		local remaining = dt
		if tween._delayLeft > 0 then
			local used = math.min(tween._delayLeft, remaining)
			tween._delayLeft -= used
			remaining -= used
			if remaining <= 0 then continue end
		end
		local info = tween._info
		tween._elapsed += remaining
		local duration = math.max(info.time, 1e-9)
		local totalCycles = info.repeatCount < 0 and math.huge
			or info.repeatCount + 1
		local cycleFloat = tween._elapsed / duration
		local finished = cycleFloat >= totalCycles
		local cycle = math.min(math.floor(cycleFloat), totalCycles - 1)
		local phase = finished and 1 or (cycleFloat - cycle)
		if info.reverses and cycle % 2 == 1 then
			phase = 1 - phase
		end
		local alpha = easeAlpha(info.styleName, info.directionName, phase)
		local ok, err = pcall(function()
			for key, goal in tween._goals do
				local start = tween._starts[key]
				local value
				if type(goal) == "number" then
					value = start + (goal - start) * alpha
				else
					value = lerpTyped(start, goal, alpha)
				end
				setPropertyValue(tween._record, key, value)
			end
		end)
		if not ok then
			warn(`Tween dibatalkan: {tostring(err)}`)
			finishTween(tween, "Cancelled")
		elseif finished then
			finishTween(tween, "Completed")
		end
	end
end

SchedulerLib.onRaw("__tweenStep", function(dt)
	updateTweens(dt)
end)


-- Method Instance ------------------------------------------------------

function METHODS.FindFirstChild(self, name, recursive)
	local record = assertRecord(self, "FindFirstChild")
	local found = findChildRecord(record, name, recursive == true)
	return found and found.proxy or nil
end

function METHODS.FindFirstChildOfClass(self, className)
	local record = assertRecord(self, "FindFirstChildOfClass")
	for _, child in record.children do
		if child.className == className then
			return child.proxy
		end
	end
	return nil
end

function METHODS.FindFirstChildWhichIsA(self, className)
	local record = assertRecord(self, "FindFirstChildWhichIsA")
	for _, child in record.children do
		if isAClass(child.className, className) then
			return child.proxy
		end
	end
	return nil
end

function METHODS.WaitForChild(self, name, timeout)
	local record = assertRecord(self, "WaitForChild")
	if type(name) ~= "string" then
		error("WaitForChild: name must be a string", 2)
	end
	if timeout ~= nil and type(timeout) ~= "number" then
		error("WaitForChild: timeout must be a number or nil", 2)
	end
	local existing = findChildRecord(record, name, false)
	if existing ~= nil then
		return existing.proxy
	end
	if record.destroyed then
		warn(`WaitForChild("{name}") on destroyed instance; returning nil`)
		return nil
	end
	local deadline = nil
	if timeout ~= nil then
		deadline = SchedulerLib.now() + math.max(timeout, 0)
	end
	-- Yield murni Luau di scheduler T02; tidak ada yield menyeberang
	-- batas WASM-JS. Resume: child ditambah / rename cocok /
	-- timeout (nil+warn) / parent Destroy (nil+warn).
	return SchedulerLib._yield(function(co)
		SchedulerLib._addChildWaiter(record.proxy, name, deadline, co)
	end)
end

function METHODS.GetChildren(self)
	local record = assertRecord(self, "GetChildren")
	local out = {}
	for _, child in record.children do
		table.insert(out, child.proxy)
	end
	return out
end

function METHODS.GetDescendants(self)
	local record = assertRecord(self, "GetDescendants")
	local out = {}
	for _, descendant in descendantsOf(record) do
		table.insert(out, descendant.proxy)
	end
	return out
end

function METHODS.IsA(self, className)
	local record = assertRecord(self, "IsA")
	return isAClass(record.className, className)
end

function METHODS.Clone(self)
	local record = assertRecord(self, "Clone")
	if record.destroyed then
		error("Clone: instance is destroyed", 2)
	end
	local copy = cloneSubtree(record)
	return copy and copy.proxy or nil
end

function METHODS.Destroy(self)
	local record = assertRecord(self, "Destroy")
	destroyRecord(record)
end

function METHODS.ClearAllChildren(self)
	local record = assertRecord(self, "ClearAllChildren")
	for _, child in table.clone(record.children) do
		destroyRecord(child)
	end
end

function METHODS.GetFullName(self)
	local record = assertRecord(self, "GetFullName")
	return fullName(record)
end

function METHODS.IsAncestorOf(self, descendant)
	local record = assertRecord(self, "IsAncestorOf")
	local other = assertRecord(descendant, "IsAncestorOf")
	return isAncestorRecord(record, other)
end

function METHODS.IsDescendantOf(self, ancestor)
	local record = assertRecord(self, "IsDescendantOf")
	local other = assertRecord(ancestor, "IsDescendantOf")
	return isAncestorRecord(other, record)
end

function METHODS.FindFirstAncestor(self, name)
	local record = assertRecord(self, "FindFirstAncestor")
	local cursor = record.parent
	while cursor ~= nil do
		if cursor.name == name then
			return cursor.proxy
		end
		cursor = cursor.parent
	end
	return nil
end

function METHODS.FindFirstAncestorOfClass(self, className)
	local record = assertRecord(self, "FindFirstAncestorOfClass")
	local cursor = record.parent
	while cursor ~= nil do
		if cursor.className == className then
			return cursor.proxy
		end
		cursor = cursor.parent
	end
	return nil
end

function METHODS.FindFirstAncestorWhichIsA(self, className)
	local record = assertRecord(self, "FindFirstAncestorWhichIsA")
	local cursor = record.parent
	while cursor ~= nil do
		if isAClass(cursor.className, className) then
			return cursor.proxy
		end
		cursor = cursor.parent
	end
	return nil
end

function METHODS.GetAttribute(self, name)
	local record = assertRecord(self, "GetAttribute")
	return record.attributes[name]
end

function METHODS.SetAttribute(self, name, value)
	local record = assertRecord(self, "SetAttribute")
	if record.destroyed then
		error("SetAttribute: instance is destroyed", 2)
	end
	if type(name) ~= "string" or name == "" then
		error("SetAttribute: name must be a non-empty string", 2)
	end
	if value ~= nil then
		local kind = kindOfValue(value)
		local allowed = {
			string = true, number = true, boolean = true,
			Vector3 = true, Vector2 = true, Color3 = true,
			UDim = true, UDim2 = true, CFrame = true,
			BrickColor = true, NumberRange = true, Rect = true,
			EnumItem = true,
		}
		if not allowed[kind] then
			failTier3(
				`SetAttribute("{name}")`,
				`tipe attribute {kind} di luar kontrak`
			)
		end
	end
	if record.attributes[name] == value then
		return
	end
	record.attributes[name] = value
	fireSignal(record, "AttributeChanged", name)
	local signal = record.attrSignals[name]
	if signal ~= nil then
		signal:Fire(value)
	end
end

function METHODS.GetAttributes(self)
	local record = assertRecord(self, "GetAttributes")
	return table.clone(record.attributes)
end

function METHODS.GetAttributeChangedSignal(self, name)
	local record = assertRecord(self, "GetAttributeChangedSignal")
	local signal = record.attrSignals[name]
	if signal == nil then
		signal = SignalClass.new()
		record.attrSignals[name] = signal
	end
	return signal
end

function METHODS.GetPropertyChangedSignal(self, name)
	local record = assertRecord(self, "GetPropertyChangedSignal")
	if schemaFor(record.className)[name] == nil
		and record.properties[name] == nil
		and name ~= "Name" and name ~= "Parent"
	then
		failTier3(
			`GetPropertyChangedSignal("{name}")`,
			"property di luar kontrak Tier 1"
		)
	end
	local signal = record.propSignals[name]
	if signal == nil then
		signal = SignalClass.new()
		record.propSignals[name] = signal
	end
	return signal
end

function METHODS.HasTag(self, tag)
	local record = assertRecord(self, "HasTag")
	return record.tags[tag] == true
end

function METHODS.AddTag(self, tag)
	local record = assertRecord(self, "AddTag")
	if record.destroyed then
		error("AddTag: instance is destroyed", 2)
	end
	addTag(record, tag)
end

function METHODS.RemoveTag(self, tag)
	local record = assertRecord(self, "RemoveTag")
	removeTag(record, tag)
end

function METHODS.GetTags(self)
	local record = assertRecord(self, "GetTags")
	return table.clone(record.tagsList)
end

-- Method khusus service ------------------------------------------------

local SERVICE_METHODS = {
	DataModel = {
		GetService = function(self, serviceName)
			assertRecord(self, "game:GetService")
			if not SERVICE_SET[serviceName] then
				failTier3(
					`game:GetService("{tostring(serviceName)}")`,
					"service di luar kontrak Tier 1 T07"
				)
			end
			return serviceRecords[serviceName].proxy
		end,
		IsLoaded = function()
			return true
		end,
	},
	CollectionService = {
		GetTagged = function(self, tag)
			assertRecord(self, "CollectionService:GetTagged")
			local out = {}
			local set = tagRegistry[tag]
			if set ~= nil then
				for record in set do
					if not record.destroyed then
						table.insert(out, record.proxy)
					end
				end
			end
			table.sort(out, function(a, b)
				return fullName(proxyToRecord[a]) < fullName(proxyToRecord[b])
			end)
			return out
		end,
		GetInstanceAddedSignal = function(self, tag)
			assertRecord(self, "CollectionService:GetInstanceAddedSignal")
			local signal = tagAddedSignals[tag]
			if signal == nil then
				signal = SignalClass.new()
				tagAddedSignals[tag] = signal
			end
			return signal
		end,
		GetInstanceRemovedSignal = function(self, tag)
			assertRecord(self, "CollectionService:GetInstanceRemovedSignal")
			local signal = tagRemovedSignals[tag]
			if signal == nil then
				signal = SignalClass.new()
				tagRemovedSignals[tag] = signal
			end
			return signal
		end,
		AddTag = function(self, instance, tag)
			assertRecord(self, "CollectionService:AddTag")
			assertRecord(instance, "CollectionService:AddTag"); instance:AddTag(tag)
		end,
		RemoveTag = function(self, instance, tag)
			assertRecord(self, "CollectionService:RemoveTag")
			assertRecord(instance, "CollectionService:RemoveTag"); instance:RemoveTag(tag)
		end,
		HasTag = function(self, instance, tag)
			assertRecord(self, "CollectionService:HasTag")
			assertRecord(instance, "CollectionService:HasTag"); return instance:HasTag(tag)
		end,
		GetTags = function(self, instance)
			assertRecord(self, "CollectionService:GetTags")
			assertRecord(instance, "CollectionService:GetTags"); return instance:GetTags()
		end,
	},
	RunService = {
		IsServer = function()
			return CONTEXT_NAME == "server"
		end,
		IsClient = function()
			return CONTEXT_NAME == "client"
		end,
		IsStudio = function()
			return false
		end,
		IsRunning = function()
			return true
		end,
	},
	Players = {
		GetPlayers = function()
			return playerRecord and { playerRecord.proxy } or {}
		end,
		GetPlayerFromCharacter = function(self, character)
			assertRecord(self, "Players:GetPlayerFromCharacter")
			if playerRecord ~= nil and characterRecord ~= nil
				and character == characterRecord.proxy then
				return playerRecord.proxy
			end
			return nil
		end,
	},
	TweenService = {
		Create = function(self, instance, tweenInfo, propertyTable)
			assertRecord(self, "TweenService:Create")
			local record = assertRecord(instance, "TweenService:Create")
			local info = type(tweenInfo) == "table" and typedData[tweenInfo] or nil
			if info == nil or info.kind ~= "TweenInfo" then
				error("TweenService:Create: argumen kedua harus TweenInfo", 2)
			end
			return createTween(record, info, propertyTable)
		end,
	},
}

local function serviceMethod(record, key)
	for _, name in classChain(record.className) do
		local group = SERVICE_METHODS[name]
		if group ~= nil and group[key] ~= nil then
			return group[key]
		end
	end
	return nil
end

-- Proxy ----------------------------------------------------------------

makeProxy = function(record)
	local proxy = setmetatable({}, {
		__index = function(_, key)
			if key == "Name" then
				return record.name
			elseif key == "ClassName" then
				return record.className
			elseif key == "Parent" then
				return record.parent and record.parent.proxy or nil
			elseif eventAllowed(record, key) then
				return getSignal(record, key)
			elseif key == "LocalPlayer" and record.className == "Players" then
				-- Roblox: LocalPlayer hanya di client; server nil.
				if CONTEXT_NAME == "client" and playerRecord ~= nil then
					return playerRecord.proxy
				end
				return nil
			elseif (key == "OnServerInvoke" or key == "OnClientInvoke")
				and record.className == "RemoteFunction" then
				return record[key == "OnServerInvoke" and "_onServerInvoke" or "_onClientInvoke"]
			end
			-- Method service menang atas method Instance generik:
			-- CollectionService:AddTag(instance, tag) beda tanda
			-- tangan dari Instance:AddTag(tag).
			local svc = serviceMethod(record, key)
			if svc ~= nil then
				return svc
			end
			local cls = classMethod(record, key)
			if cls ~= nil then
				return cls
			end
			if METHODS[key] ~= nil then
				return METHODS[key]
			end
			local label = notYetLabel(record.className, key)
			if label ~= nil then
				failTier3(label, "belum didukung di T07")
			end
			if schemaFor(record.className)[key] ~= nil
				or record.properties[key] ~= nil
			then
				return getPropertyValue(record, key)
			end
			local child = findChildRecord(record, key, false)
			if child ~= nil then
				return child.proxy
			end
			failTier3(
				`{record.className}.{tostring(key)}`,
				"member di luar kontrak Tier 1 (API-CONTRACT)"
			)
		end,
		__newindex = function(_, key, value)
			if key == "Name" then
				if record.destroyed then
					error("Name: instance is destroyed", 2)
				end
				if type(value) ~= "string" then
					error("Name must be a string", 2)
				end
				if record.name == value then
					return
				end
				record.name = value
				markDirty(record, "Name")
				firePropertyChanged(record, "Name", value)
				if record.parent ~= nil then
					SchedulerLib._resolveChildWaiters(
						record.parent.proxy, value, record.proxy
					)
				end
			elseif key == "Parent" then
				local newParent = nil
				if value ~= nil then
					newParent = assertRecord(value, "Parent")
				end
				setParent(record, newParent)
			elseif key == "ClassName" then
				error("ClassName is read-only", 2)
			elseif (key == "OnServerInvoke" or key == "OnClientInvoke")
				and record.className == "RemoteFunction" then
				if value ~= nil and type(value) ~= "function" then
					error(`{key} harus function atau nil`, 2)
				end
				record[key == "OnServerInvoke" and "_onServerInvoke" or "_onClientInvoke"] = value
			elseif key == "LocalPlayer" and record.className == "Players" then
				error("Players.LocalPlayer is read-only", 2)
			elseif eventAllowed(record, key) or METHODS[key] ~= nil
				or classMethod(record, key) ~= nil then
				error(`{record.className}.{tostring(key)} is read-only`, 2)
			else
				setPropertyValue(record, key, value)
			end
		end,
		__tostring = function()
			return record.name
		end,
		__metatable = "The metatable is locked",
	})
	record.proxy = proxy
	proxyToRecord[proxy] = record
	return proxy
end

local function newRecord(id, className, name)
	local record = {
		id = id,
		className = className,
		name = name,
		parent = nil,
		children = {},
		properties = {},
		attributes = {},
		tags = {},
		tagsList = {},
		signals = {},
		attrSignals = {},
		propSignals = {},
		destroyed = false,
		parentLocked = false,
		sourceFn = nil,
	}
	makeProxy(record)
	recordsById[id] = record
	liveCount += 1
	if className == "ObjectValue" then
		objectValues[record] = true
	end
	return record
end

-- Hidrasi bundle -------------------------------------------------------
-- Pass 1 buat record + property/attribute/tag; pass 2 resolve Ref
-- dan parent. Hidrasi tidak memicu sinyal apa pun.

local bundleRecords = {}
for _, instance in BUNDLE.instances do
	local record = newRecord(instance.id, instance.className, instance.name)
	bundleRecords[instance.id] = record
	if instance.properties ~= nil then
		for key, value in instance.properties do
			record.properties[key] = decodeTyped(value)
		end
	end
	if instance.attributes ~= nil then
		for key, value in instance.attributes do
			record.attributes[key] = decodeTyped(value)
		end
	end
	if instance.tags ~= nil then
		for _, tag in instance.tags do
			if not record.tags[tag] then
				record.tags[tag] = true
				table.insert(record.tagsList, tag)
				registerTag(record, tag)
			end
		end
	end
end

for _, instance in BUNDLE.instances do
	local record = bundleRecords[instance.id]
	for key, value in record.properties do
		if type(value) == "table" and rawget(value, "__refId") ~= nil then
			local target = bundleRecords[rawget(value, "__refId")]
			record.properties[key] = target and target.proxy or nil
		end
	end
	for key, value in record.attributes do
		if type(value) == "table" and rawget(value, "__refId") ~= nil then
			record.attributes[key] = nil
		end
	end
end

-- Root game: record DataModel dari bundle, atau sintetis bila
-- bundle berakar di service (fixture minimal).
for _, instance in BUNDLE.instances do
	if instance.className == "DataModel" then
		gameRecord = bundleRecords[instance.id]
		break
	end
end
if gameRecord == nil then
	gameRecord = newRecord("game", "DataModel", "DataModel")
end

for _, instance in BUNDLE.instances do
	local record = bundleRecords[instance.id]
	if record ~= gameRecord then
		local parent = instance.parentId ~= nil
			and bundleRecords[instance.parentId]
			or gameRecord
		record.parent = parent
		table.insert(parent.children, record)
	end
end

-- Service dasar selalu ada (dibuat bila bundle tidak membawanya).
for _, serviceName in SERVICES do
	local found = nil
	for _, child in gameRecord.children do
		if child.className == serviceName then
			found = child
			break
		end
	end
	if found == nil then
		found = newRecord(`service:{serviceName}`, serviceName, serviceName)
		found.parent = gameRecord
		table.insert(gameRecord.children, found)
	end
	serviceRecords[serviceName] = found
end

-- Source script/module tertanam TS sebagai fungsi literal.
for id, fn in MODULE_FNS do
	local record = bundleRecords[id]
	if record ~= nil then
		record.sourceFn = fn
	end
end
for id, fn in SCRIPT_FNS do
	local record = bundleRecords[id]
	if record ~= nil then
		record.sourceFn = fn
	end
end

-- Player/Character/Humanoid (T08, single-player) ---------------------
-- Satu Player lokal per konteks (id sama "player:local" supaya
-- payload Remote Instance resolve ke proxy konteks penerima).
-- Character Model di Workspace: Humanoid + HumanoidRootPart + Head.
-- Avatar fisik = controller T05 host; HRP CFrame disinkronkan host
-- (origin controller, tanpa dirty echo), mutasi Luau WalkSpeed/
-- JumpHeight/teleport HRP masuk dirty queue untuk flush host.

local function createCharacter(x, y, z)
	local model = newRecord("character:local", "Model", "Player")
	local humanoid = newRecord("character:local/humanoid", "Humanoid", "Humanoid")
	local hrp = newRecord("character:local/hrp", "Part", "HumanoidRootPart")
	local head = newRecord("character:local/head", "Part", "Head")
	hrp.properties.Size = makeTyped("Vector3", { x = 2, y = 2, z = 1 })
	hrp.properties.CanCollide = false
	head.properties.Size = makeTyped("Vector3", { x = 1.2, y = 1.2, z = 1.2 })
	head.properties.CanCollide = false
	suppressDirty += 1
	setPropertyValue(hrp, "CFrame", makeCFrame(x, y, z))
	setPropertyValue(head, "CFrame", makeCFrame(x, y + 1.6, z))
	suppressDirty -= 1
	humanoid.parent = model
	table.insert(model.children, humanoid)
	hrp.parent = model
	table.insert(model.children, hrp)
	head.parent = model
	table.insert(model.children, head)
	model.properties.PrimaryPart = hrp.proxy
	characterRecord, humanoidRecord, hrpRecord = model, humanoid, hrp
	return model
end

respawnCharacter = function(x, y, z)
	local old = characterRecord
	if old ~= nil and not old.destroyed then
		fireSignal(playerRecord, "CharacterRemoving", old.proxy)
		destroyRecord(old)
	end
	local model = createCharacter(x, y, z)
	setParent(model, serviceRecords.Workspace)
	playerRecord.properties.Character = model.proxy
	firePropertyChanged(playerRecord, "Character", model.proxy)
	fireSignal(playerRecord, "CharacterAdded", model.proxy)
	if resetGuiOnSpawn ~= nil then
		resetGuiOnSpawn()
	end
	return model
end

playerRecord = newRecord("player:local", "Player", "Player")
playerRecord.properties.UserId = 1
playerRecord.properties.DisplayName = "Player"
playerRecord.parent = serviceRecords.Players
table.insert(serviceRecords.Players.children, playerRecord)
do
	local model = createCharacter(0, 5, 0)
	model.parent = serviceRecords.Workspace
	table.insert(serviceRecords.Workspace.children, model)
	playerRecord.properties.Character = model.proxy
	-- PlayerAdded/CharacterAdded di-defer: script bundle yang jalan
	-- sesudah create sempat Connect dulu (semantik join Roblox).
	task.defer(function()
		fireSignal(serviceRecords.Players, "PlayerAdded", playerRecord.proxy)
		fireSignal(playerRecord, "CharacterAdded", model.proxy)
	end)
end


-- PlayerGui + StarterGui clone (T09, ADR-0009) -----------------------
-- Semantik Roblox: isi StarterGui di-clone ke PlayerGui milik
-- LocalPlayer di konteks client; LocalScript di dalamnya jalan dari
-- clone (script.Parent = ScreenGui clone), bukan dari StarterGui.
-- ScreenGui ResetOnSpawn=true di-clone ulang tiap respawn dan
-- LocalScript-nya jalan lagi; ResetOnSpawn=false bertahan.
-- Konteks server punya PlayerGui kosong (tidak dirender host).
local playerGuiRecord = newRecord("player:local/playergui", "PlayerGui", "PlayerGui")
playerGuiRecord.parent = playerRecord
table.insert(playerRecord.children, playerGuiRecord)

local starterGuiClones = {} -- { source, clone, map }
local starterCloneBySource = {} -- record StarterGui -> record clone

local function cloneStarterChild(source)
	local copy, idMap = cloneSubtreeWithMap(source)
	if copy == nil then
		return nil
	end
	setParent(copy, playerGuiRecord)
	local entry = { source = source, clone = copy, map = idMap }
	table.insert(starterGuiClones, entry)
	for original, cloned in idMap do
		starterCloneBySource[original] = cloned
	end
	return entry
end

if CONTEXT_NAME == "client" then
	for _, child in table.clone(serviceRecords.StarterGui.children) do
		cloneStarterChild(child)
	end
end

resetGuiOnSpawn = function()
	if CONTEXT_NAME ~= "client" then
		return
	end
	for _, entry in starterGuiClones do
		-- P2 Dot PR#9: clone yang sudah di-Destroy sebelum respawn
		-- tetap di-clone ulang tepat sekali (ResetOnSpawn), bukan
		-- hilang permanen.
		if entry.clone.className == "ScreenGui"
			and getPropertyValue(entry.clone, "ResetOnSpawn") ~= false then
			for original in entry.map do
				starterCloneBySource[original] = nil
			end
			if not entry.clone.destroyed then
				destroyRecord(entry.clone)
			end
			local copy, idMap = cloneSubtreeWithMap(entry.source)
			if copy ~= nil then
				setParent(copy, playerGuiRecord)
				entry.clone = copy
				entry.map = idMap
				for original, cloned in idMap do
					starterCloneBySource[original] = cloned
				end
				if runLocalScriptsIn ~= nil then
					runLocalScriptsIn(copy)
				end
			end
		end
	end
end

-- Snapshot GUI untuk host DOM (T09): pohon ScreenGui di PlayerGui +
-- BillboardGui/SurfaceGui di luar StarterGui/server-only, props
-- berskema ter-encode plain JSON. Host reconcile DOM dari snapshot
-- ini tiap dirty GUI; teks selalu textContent di sisi host (XSS).
local function encodeGuiValue(value)
	if value == nil or type(value) == "boolean"
		or type(value) == "number" or type(value) == "string" then
		return value
	end
	local target = type(value) == "table" and proxyToRecord[value] or nil
	if target ~= nil then
		return { __ref = target.id }
	end
	local data = type(value) == "table" and typedData[value] or nil
	if data == nil then
		return nil
	end
	local kind = data.kind
	if kind == "Vector3" then return { __t = kind, v = jsonArray({ data.x, data.y, data.z }) }
	elseif kind == "Vector2" then return { __t = kind, v = jsonArray({ data.x, data.y }) }
	elseif kind == "Color3" then return { __t = kind, v = jsonArray({ data.r, data.g, data.b }) }
	elseif kind == "UDim" then return { __t = kind, v = jsonArray({ data.scale, data.offset }) }
	elseif kind == "UDim2" then
		return { __t = kind, v = jsonArray({ data.xs, data.xo, data.ys, data.yo }) }
	elseif kind == "EnumItem" then return { __enum = data.name }
	elseif kind == "BrickColor" then return { __t = kind, v = data.number }
	elseif kind == "CFrame" then
		return { __t = kind, v = {
			position = jsonArray({ data.x, data.y, data.z }),
			rotation = jsonArray(table.clone(data.r)) } }
	end
	return nil
end

local function guiNode(record)
	local props = {}
	for key in schemaFor(record.className) do
		local encoded = encodeGuiValue(getPropertyValue(record, key))
		if encoded ~= nil then
			props[key] = encoded
		end
	end
	local children = {}
	for _, child in record.children do
		if isGuiClass(child.className) and not child.destroyed then
			table.insert(children, guiNode(child))
		end
	end
	return {
		id = record.id, className = record.className, name = record.name,
		props = props, children = jsonArray(children),
	}
end

local function adorneeOf(record)
	local adornee = getPropertyValue(record, "Adornee")
	local target = type(adornee) == "table" and proxyToRecord[adornee] or nil
	if target ~= nil and not target.destroyed then
		return target
	end
	if record.parent ~= nil and isAClass(record.parent.className, "BasePart") then
		return record.parent
	end
	return nil
end

-- B2 Dot PR#9: Billboard/Surface hanya tampil bila GUI-nya
-- descendant Workspace atau PlayerGui DAN part target (adornee /
-- parent BasePart) descendant Workspace. GUI di ReplicatedStorage
-- / StarterGui / server-only / unparented = node tidak dikirim.
-- Loop 2: target di storage TIDAK membuang node — node dikirim
-- dengan adorneeInWorkspace=false dan DomHud menyembunyikannya,
-- supaya gerakan server saja (target RS -> Workspace, snapshot
-- client tetap basi) bisa menghidupkan label lewat override
-- bridge tanpa node baru dari client.
local function guiAncestryVisible(record)
	local cursor = record.parent
	while cursor ~= nil do
		if cursor == playerGuiRecord
			or cursor.className == "Workspace" then
			return true
		end
		cursor = cursor.parent
	end
	return false
end

local function partInWorkspace(record)
	local cursor = record.parent
	while cursor ~= nil do
		if cursor.className == "Workspace" then
			return true
		end
		cursor = cursor.parent
	end
	return false
end

local function guiSnapshotJson()
	local screen = {}
	for _, child in playerGuiRecord.children do
		if child.className == "ScreenGui" and not child.destroyed then
			table.insert(screen, guiNode(child))
		end
	end
	local world = {}
	for _, record in recordsById do
		if (record.className == "BillboardGui"
			or record.className == "SurfaceGui") and not record.destroyed
			and guiAncestryVisible(record) then
			local adornee = adorneeOf(record)
			if adornee ~= nil and isAClass(adornee.className, "BasePart") then
				local node = guiNode(record)
				local cf = typedData[getPropertyValue(adornee, "CFrame")]
				local size = typedData[getPropertyValue(adornee, "Size")]
				node.adorneeId = adornee.id
				node.adorneePosition = jsonArray({ cf.x, cf.y, cf.z })
				node.adorneeSize = jsonArray({ size.x, size.y, size.z })
				node.adorneeRotation = jsonArray(table.clone(cf.r))
				node.adorneeInWorkspace = partInWorkspace(adornee)
				table.insert(world, node)
			end
		end
	end
	table.sort(world, function(a, b) return a.id < b.id end)
	return jsonEncodePlain({
		screen = jsonArray(screen), world = jsonArray(world),
	})
end

-- Drain dirty queue -> JSON untuk host bridge (sekali per frame).
local function isCharacterPart(record)
	local cursor = record
	while cursor ~= nil do
		if cursor == characterRecord then return true end
		cursor = cursor.parent
	end
	return false
end

-- Collider hanya untuk descendant Workspace (Dot PR#8 B2): part
-- unparented / di ReplicatedStorage tidak boleh jadi dinding tak
-- terlihat. Status dihitung saat drain dari ancestry terkini.
local function isInWorkspace(record)
	local cursor = record.parent
	while cursor ~= nil do
		if cursor.className == "Workspace" then return true end
		cursor = cursor.parent
	end
	return false
end

local function drainDirtyJson()
	local entries = {}
	for _, record in dirtyOrder do
		local props = {}
		if not record.destroyed then
			if isAClass(record.className, "BasePart") then
				local cf = typedData[getPropertyValue(record, "CFrame")]
				local size = typedData[getPropertyValue(record, "Size")]
				local color = typedData[getPropertyValue(record, "Color")]
				props.CFrame = {
					position = jsonArray({ cf.x, cf.y, cf.z }),
					rotation = jsonArray(table.clone(cf.r)),
				}
				props.Size = jsonArray({ size.x, size.y, size.z })
				props.Color = jsonArray({ color.r, color.g, color.b })
				props.Transparency = getPropertyValue(record, "Transparency")
				props.CanCollide = getPropertyValue(record, "CanCollide")
				props.CanTouch = getPropertyValue(record, "CanTouch")
			elseif record.className == "Humanoid" then
				props.WalkSpeed = getPropertyValue(record, "WalkSpeed")
				props.JumpHeight = getPropertyValue(record, "JumpHeight")
				props.Health = getPropertyValue(record, "Health")
			end
		end
		local flags = dirtySet[record]
		table.insert(entries, {
			id = record.id, className = record.className, name = record.name,
			parentId = record.parent and record.parent.id or nil,
			destroyed = record.destroyed,
			characterPart = isCharacterPart(record),
			inWorkspace = isInWorkspace(record),
			positionChanged = flags ~= nil and flags.positionChanged or false,
			changed = jsonArray(flags ~= nil and flags.changed or {}),
			gui = isGuiClass(record.className),
			props = props,
		})
	end
	dirtySet, dirtyOrder = {}, {}
	return jsonEncodePlain(jsonArray(entries))
end

-- ProximityPrompt snapshot (T10): prompt descendant Workspace yang
-- parent-nya BasePart (atau Attachment di part / Model ber-
-- PrimaryPart). Host overlay HTML yang menilai jarak/LOS/hold;
-- teks selalu textContent di host (XSS). Prompt di storage /
-- unparented / parent bukan part tidak dikirim (tidak tampil).
-- Jangkar part prompt: parent BasePart, Attachment di part, atau
-- Model ber-PrimaryPart. Part jangkar wajib hidup + descendant
-- Workspace (PrimaryPart bisa menunjuk part storage).
local function promptAnchor(record)
	local parent = record.parent
	local part = nil
	local offset = { 0, 0, 0 }
	if parent ~= nil and isAClass(parent.className, "BasePart") then
		part = parent
	elseif parent ~= nil and parent.className == "Attachment"
		and parent.parent ~= nil
		and isAClass(parent.parent.className, "BasePart") then
		part = parent.parent
		local pos = typedData[getPropertyValue(parent, "Position")]
		if pos ~= nil then offset = { pos.x, pos.y, pos.z } end
	elseif parent ~= nil and parent.className == "Model" then
		local primary = getPropertyValue(parent, "PrimaryPart")
		local target = type(primary) == "table"
			and proxyToRecord[primary] or nil
		if target ~= nil and isAClass(target.className, "BasePart") then
			part = target
		end
	end
	if part == nil or part.destroyed or not isInWorkspace(part) then
		return nil, offset
	end
	return part, offset
end

-- Revalidasi sebelum aktivasi (Dot PR#10 B1): prompt yang server
-- pindahkan ke storage / disable / destroy di tengah hold tidak
-- boleh Triggered, walau snapshot overlay host belum refresh.
local function promptActivatable(record)
	return record ~= nil
		and record.className == "ProximityPrompt"
		and not record.destroyed
		and getPropertyValue(record, "Enabled") == true
		and isInWorkspace(record)
		and promptAnchor(record) ~= nil
end

local function promptSnapshotJson()
	local prompts = {}
	for _, record in recordsById do
		if record.className == "ProximityPrompt" and not record.destroyed
			and isInWorkspace(record) then
			local part, offset = promptAnchor(record)
			if part ~= nil then
				local cf = typedData[getPropertyValue(part, "CFrame")]
				local keyData = typedData[
					getPropertyValue(record, "KeyboardKeyCode")]
				local exclData = typedData[
					getPropertyValue(record, "Exclusivity")]
				local uiOffset = typedData[
					getPropertyValue(record, "UIOffset")]
				table.insert(prompts, {
					id = record.id, name = record.name,
					owner = CONTEXT_NAME,
					parentId = part.id,
					position = jsonArray({
						cf.x + offset[1], cf.y + offset[2],
						cf.z + offset[3] }),
					enabled = getPropertyValue(record, "Enabled"),
					actionText = getPropertyValue(record, "ActionText"),
					objectText = getPropertyValue(record, "ObjectText"),
					holdDuration = getPropertyValue(record, "HoldDuration"),
					maxActivationDistance = getPropertyValue(
						record, "MaxActivationDistance"),
					requiresLineOfSight = getPropertyValue(
						record, "RequiresLineOfSight"),
					keyboardKeyCode = keyData and keyData.name or "E",
					clickablePrompt = getPropertyValue(
						record, "ClickablePrompt"),
					exclusivity = exclData and exclData.name
						or "OnePerButton",
					uiOffset = jsonArray(uiOffset
						and { uiOffset.x, uiOffset.y } or { 0, 0 }),
				})
			end
		end
	end
	table.sort(prompts, function(a, b) return a.id < b.id end)
	return jsonEncodePlain(jsonArray(prompts))
end

-- Drain antrean MoveTo (T10) -> JSON untuk host bridge.
local function drainMoveRequestsJson()
	local out = {}
	for _, req in moveRequestQueue do
		table.insert(out, {
			humanoidId = req.humanoidId, hrpId = req.hrpId,
			modelId = req.modelId, isPlayer = req.isPlayer,
			target = jsonArray(req.target),
			targetPartId = req.targetPartId,
			walkSpeed = req.walkSpeed,
			position = jsonArray(req.position),
			partIds = jsonArray(req.partIds),
		})
	end
	moveRequestQueue = {}
	moveRequestByHumanoid = {}
	return jsonEncodePlain(jsonArray(out))
end

-- Tulis keadaan NPC hasil simulasi host (T10): semua BasePart
-- descendant Model digeser delta HRP + diputar yawDelta mengelilingi
-- HRP, jadi Head/limb mengikuti. suppress=true untuk konteks
-- client (visual dari dirty server; tidak ada echo ganda).
local function setNpcState(hrpId, x, y, z, yaw, suppress)
	local hrp = recordsById[hrpId]
	-- Id runtime konteks lain bisa tabrakan dengan instance class
	-- lain di konteks ini: hanya BasePart yang sah jadi HRP NPC.
	if hrp == nil or hrp.destroyed
		or not isAClass(hrp.className, "BasePart") then
		return false
	end
	local model = hrp.parent
	local oldCf = typedData[getPropertyValue(hrp, "CFrame")]
	if oldCf == nil then return false end
	local oldYaw = math.atan2(oldCf.r[3], oldCf.r[9])
	local yawDelta = yaw - oldYaw
	local cosD, sinD = math.cos(yawDelta), math.sin(yawDelta)
	local parts = {}
	if model ~= nil then
		for _, descendant in descendantsOf(model) do
			if isAClass(descendant.className, "BasePart")
				and not descendant.destroyed then
				table.insert(parts, descendant)
			end
		end
	end
	if #parts == 0 then parts = { hrp } end
	if suppress then suppressDirty += 1 end
	for _, part in parts do
		local cf = typedData[getPropertyValue(part, "CFrame")]
		local ox, oy, oz = cf.x - oldCf.x, cf.y - oldCf.y, cf.z - oldCf.z
		local rx = cosD * ox + sinD * oz
		local rz = -sinD * ox + cosD * oz
		-- Rotasi baru = R(yawDelta) * rotasi lama.
		local r = cf.r
		local rotated = {
			cosD * r[1] + sinD * r[7], cosD * r[2] + sinD * r[8],
			cosD * r[3] + sinD * r[9],
			r[4], r[5], r[6],
			-sinD * r[1] + cosD * r[7], -sinD * r[2] + cosD * r[8],
			-sinD * r[3] + cosD * r[9],
		}
		setPropertyValue(part, "CFrame",
			makeCFrame(x + rx, y + oy, z + rz, rotated))
	end
	if suppress then suppressDirty -= 1 end
	return true
end


-- Instance.new / Enum / stub datatype ----------------------------------

local InstanceLib = setmetatable({}, {
	__index = function(_, key)
		if key == "new" then
			return function(className, parent)
				if not CREATABLE[className] then
					failTier3(
						`Instance.new("{tostring(className)}")`,
						"class tidak creatable / di luar kontrak T07"
					)
				end
				local record = newRecord(
					nextRuntimeId(), className, className
				)
				if parent ~= nil then
					setParent(record, assertRecord(parent, "Instance.new parent"))
				end
				return record.proxy
			end
		end
		failTier3(`Instance.{tostring(key)}`, "di luar kontrak Tier 1 T07")
	end,
	__newindex = function()
		error("Instance is read-only", 2)
	end,
	__metatable = "The metatable is locked",
})

-- Enum subset tervalidasi (T08): Enum.<nama>.<item> di luar
-- ENUM_SUBSET = Tier 3. Identitas item stabil (cache).
local EnumLib = setmetatable({}, {
	__index = function(_, enumName)
		if ENUM_SUBSET[enumName] == nil then
			failTier3(`Enum.{tostring(enumName)}`, "enum di luar subset T08")
		end
		return enumTypeProxy(enumName)
	end,
	__newindex = function() error("Enum is read-only", 2) end,
	__metatable = "The metatable is locked",
})

local function datatypeLib(name, members)
	return setmetatable({}, {
		__index = function(_, key)
			if members[key] ~= nil then return members[key] end
			failTier3(`{name}.{tostring(key)}`, "member datatype di luar subset T08")
		end,
		__call = function()
			failTier3(name, "datatype tidak bisa dipanggil; pakai .new")
		end,
		__newindex = function() error(`{name} is read-only`, 2) end,
		__metatable = "The metatable is locked",
	})
end

local function vec3Data(value, what)
	local data = type(value) == "table" and typedData[value] or nil
	if data == nil or data.kind ~= "Vector3" then
		error(`{what} harus Vector3`, 3)
	end
	return data
end

local Vector3Lib = datatypeLib("Vector3", {
	new = function(x, y, z)
		return makeTyped("Vector3", {
			x = num(x or 0, "Vector3.new x"), y = num(y or 0, "Vector3.new y"),
			z = num(z or 0, "Vector3.new z") })
	end,
	zero = makeTyped("Vector3", { x = 0, y = 0, z = 0 }),
	one = makeTyped("Vector3", { x = 1, y = 1, z = 1 }),
	xAxis = makeTyped("Vector3", { x = 1, y = 0, z = 0 }),
	yAxis = makeTyped("Vector3", { x = 0, y = 1, z = 0 }),
	zAxis = makeTyped("Vector3", { x = 0, y = 0, z = 1 }),
})
local Vector2Lib = datatypeLib("Vector2", {
	new = function(x, y)
		return makeTyped("Vector2", {
			x = num(x or 0, "Vector2.new x"), y = num(y or 0, "Vector2.new y") })
	end,
	zero = makeTyped("Vector2", { x = 0, y = 0 }),
	one = makeTyped("Vector2", { x = 1, y = 1 }),
})
local Color3Lib = datatypeLib("Color3", {
	new = function(r, g, b)
		return makeTyped("Color3", {
			r = num(r or 0, "Color3.new r"), g = num(g or 0, "Color3.new g"),
			b = num(b or 0, "Color3.new b") })
	end,
	fromRGB = function(r, g, b)
		return makeTyped("Color3", {
			r = num(r or 0, "Color3.fromRGB r") / 255,
			g = num(g or 0, "Color3.fromRGB g") / 255,
			b = num(b or 0, "Color3.fromRGB b") / 255 })
	end,
	fromHSV = function(h, s, v)
		h, s, v = num(h, "Color3.fromHSV h"), num(s, "Color3.fromHSV s"),
			num(v, "Color3.fromHSV v")
		local i = math.floor(h * 6)
		local f = h * 6 - i
		local p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
		local sector = i % 6
		if sector == 0 then return makeTyped("Color3", { r = v, g = t, b = p })
		elseif sector == 1 then return makeTyped("Color3", { r = q, g = v, b = p })
		elseif sector == 2 then return makeTyped("Color3", { r = p, g = v, b = t })
		elseif sector == 3 then return makeTyped("Color3", { r = p, g = q, b = v })
		elseif sector == 4 then return makeTyped("Color3", { r = t, g = p, b = v })
		else return makeTyped("Color3", { r = v, g = p, b = q }) end
	end,
	fromHex = function(hex)
		local value = tonumber(string.gsub(tostring(hex), "^#", ""), 16)
		if value == nil then error("Color3.fromHex: hex tidak valid", 2) end
		return makeTyped("Color3", {
			r = math.floor(value / 65536) % 256 / 255,
			g = math.floor(value / 256) % 256 / 255,
			b = value % 256 / 255 })
	end,
})
local UDimLib = datatypeLib("UDim", {
	new = function(scale, offset)
		return makeTyped("UDim", {
			scale = num(scale or 0, "UDim.new scale"),
			offset = num(offset or 0, "UDim.new offset") })
	end,
})
local UDim2Lib = datatypeLib("UDim2", {
	new = function(a, b, c, d)
		if type(a) == "table" and typedData[a] ~= nil then
			local x, y = typedData[a], typedData[b]
			if x.kind ~= "UDim" or y == nil or y.kind ~= "UDim" then
				error("UDim2.new(UDim, UDim) butuh dua UDim", 2)
			end
			return makeTyped("UDim2", { xs = x.scale, xo = x.offset,
				ys = y.scale, yo = y.offset })
		end
		return makeTyped("UDim2", {
			xs = num(a or 0, "UDim2.new xs"), xo = num(b or 0, "UDim2.new xo"),
			ys = num(c or 0, "UDim2.new ys"), yo = num(d or 0, "UDim2.new yo") })
	end,
	fromScale = function(x, y)
		return makeTyped("UDim2", { xs = num(x or 0, "fromScale x"), xo = 0,
			ys = num(y or 0, "fromScale y"), yo = 0 })
	end,
	fromOffset = function(x, y)
		return makeTyped("UDim2", { xs = 0, xo = num(x or 0, "fromOffset x"),
			ys = 0, yo = num(y or 0, "fromOffset y") })
	end,
})
local CFrameLib = datatypeLib("CFrame", {
	identity = makeCFrame(0, 0, 0),
	new = function(...)
		local args = table.pack(...)
		if args.n == 0 then return makeCFrame(0, 0, 0) end
		if args.n == 1 then
			local pos = vec3Data(args[1], "CFrame.new(Vector3)")
			return makeCFrame(pos.x, pos.y, pos.z)
		end
		if args.n == 2 then
			local eye = vec3Data(args[1], "CFrame.new eye")
			local target = vec3Data(args[2], "CFrame.new target")
			return cframeLookAt(eye, target, nil)
		end
		if args.n == 3 then
			return makeCFrame(num(args[1], "CFrame.new x"),
				num(args[2], "CFrame.new y"), num(args[3], "CFrame.new z"))
		end
		if args.n == 12 then
			local r = {}
			for i = 4, 12 do r[i - 3] = num(args[i], "CFrame.new rotation") end
			return makeCFrame(num(args[1], "CFrame.new x"),
				num(args[2], "CFrame.new y"), num(args[3], "CFrame.new z"), r)
		end
		error("CFrame.new: bentuk argumen di luar subset T08 (0/1/2/3/12 argumen)", 2)
	end,
	lookAt = function(eye, target, up)
		local eyeData = vec3Data(eye, "CFrame.lookAt eye")
		local targetData = vec3Data(target, "CFrame.lookAt target")
		local upData = up ~= nil and vec3Data(up, "CFrame.lookAt up") or nil
		return cframeLookAt(eyeData, targetData,
			upData and { upData.x, upData.y, upData.z } or nil)
	end,
	Angles = function(rx, ry, rz)
		rx, ry, rz = num(rx or 0, "CFrame.Angles rx"),
			num(ry or 0, "CFrame.Angles ry"), num(rz or 0, "CFrame.Angles rz")
		-- Roblox Angles: R = Ry * Rx * Rz.
		local cx, sx = math.cos(rx), math.sin(rx)
		local cy, sy = math.cos(ry), math.sin(ry)
		local cz, sz = math.cos(rz), math.sin(rz)
		return makeCFrame(0, 0, 0, {
			cy * cz + sy * sx * sz, -cy * sz + sy * sx * cz, sy * cx,
			cx * sz, cx * cz, -sx,
			-sy * cz + cy * sx * sz, sy * sz + cy * sx * cz, cy * cx,
		})
	end,
	fromAxisAngle = function(axis, angle)
		local a = vec3Data(axis, "CFrame.fromAxisAngle axis")
		angle = num(angle, "CFrame.fromAxisAngle angle")
		local len = math.sqrt(a.x ^ 2 + a.y ^ 2 + a.z ^ 2)
		if len < 1e-12 then return makeCFrame(0, 0, 0) end
		local x, y, z = a.x / len, a.y / len, a.z / len
		local c, s, t = math.cos(angle), math.sin(angle), 1 - math.cos(angle)
		return makeCFrame(0, 0, 0, {
			t * x * x + c, t * x * y - s * z, t * x * z + s * y,
			t * x * y + s * z, t * y * y + c, t * y * z - s * x,
			t * x * z - s * y, t * y * z + s * x, t * z * z + c,
		})
	end,
	fromMatrix = function(position, right, up, back)
		local pos = vec3Data(position, "CFrame.fromMatrix position")
		local r = vec3Data(right, "CFrame.fromMatrix right")
		local u = vec3Data(up, "CFrame.fromMatrix up")
		local b = back ~= nil and vec3Data(back, "CFrame.fromMatrix back") or nil
		if b == nil then
			b = { x = r.y * u.z - r.z * u.y, y = r.z * u.x - r.x * u.z,
				z = r.x * u.y - r.y * u.x }
		end
		return makeCFrame(pos.x, pos.y, pos.z, {
			r.x, u.x, b.x, r.y, u.y, b.y, r.z, u.z, b.z })
	end,
})
local BrickColorLib = datatypeLib("BrickColor", {
	new = function(value)
		if type(value) ~= "number" then
			failTier3("BrickColor.new(name)", "hanya BrickColor.new(number) subset T08")
		end
		return makeTyped("BrickColor", { number = value })
	end,
})
local NumberRangeLib = datatypeLib("NumberRange", {
	new = function(min, max)
		return makeTyped("NumberRange", {
			min = num(min or 0, "NumberRange.new min"),
			max = num(max or min or 0, "NumberRange.new max") })
	end,
})
local RectLib = datatypeLib("Rect", {
	new = function(a, b, c, d)
		if type(a) == "table" and typedData[a] ~= nil then
			local min, max = typedData[a], typedData[b]
			return makeTyped("Rect", { minx = min.x, miny = min.y,
				maxx = max.x, maxy = max.y })
		end
		return makeTyped("Rect", {
			minx = num(a or 0, "Rect.new minx"), miny = num(b or 0, "Rect.new miny"),
			maxx = num(c or 0, "Rect.new maxx"), maxy = num(d or 0, "Rect.new maxy") })
	end,
})
local TweenInfoLib = datatypeLib("TweenInfo", {
	new = function(time, style, direction, repeatCount, reverses, delayTime)
		local styleName, directionName = "Quad", "Out"
		local styleItem, directionItem = nil, nil
		if style ~= nil then
			local data = typedData[style]
			if data == nil or data.kind ~= "EnumItem" or data.enumName ~= "EasingStyle" then
				error("TweenInfo.new: easingStyle harus Enum.EasingStyle", 2)
			end
			styleName, styleItem = data.name, style
		else
			styleItem = enumItem("EasingStyle", styleName)
		end
		if direction ~= nil then
			local data = typedData[direction]
			if data == nil or data.kind ~= "EnumItem" or data.enumName ~= "EasingDirection" then
				error("TweenInfo.new: easingDirection harus Enum.EasingDirection", 2)
			end
			directionName, directionItem = data.name, direction
		else
			directionItem = enumItem("EasingDirection", directionName)
		end
		return makeTyped("TweenInfo", {
			time = num(time or 1, "TweenInfo.new time"),
			style = styleItem, direction = directionItem,
			styleName = styleName, directionName = directionName,
			repeatCount = num(repeatCount or 0, "TweenInfo.new repeatCount"),
			reverses = reverses == true,
			delayTime = num(delayTime or 0, "TweenInfo.new delayTime"),
		})
	end,
})


-- require(ModuleScript) ------------------------------------------------
-- Cache per konteks (chunk ini). Identitas hasil sama persis untuk
-- require berulang di konteks sama; konteks lain mengeksekusi ulang
-- dengan state sendiri. Circular = error jelas berisi rantai, bukan
-- stack overflow. Modul error tidak mengotori cache: require berikut
-- mengeksekusi ulang. Require konkuren saat modul yield (task.wait)
-- menunggu hasil yang sama, tidak mengeksekusi dua kali. Circular
-- lintas coroutine (A dimiliki co1 menunggu B, B dimiliki co2
-- hendak menunggu A) terdeteksi dari rantai dependensi owner
-- sebelum yield: error berisi rantai, kedua caller error, cache
-- bersih untuk retry — bukan deadlock.

local moduleCache = {} -- id -> { state, value, owner, waiters, record }
-- Stack require PER COROUTINE (Dot loop 1 P2): modul yang yield
-- membiarkan coroutine lain jalan; stack global mencampur nama
-- modul coroutine lain ke rantai circular dan pop-nya salah urut
-- saat penyelesaian tidak LIFO.
local requireStacks = {} -- coroutine -> { nama modul berurutan }
-- Entry yang sedang ditunggu tiap coroutine waiter. Dipakai untuk
-- deteksi circular lintas coroutine SEBELUM yield (Dot loop 1 B1):
-- A dimiliki co1, B dimiliki co2, co1 menunggu B dan co2 hendak
-- menunggu A = deadlock bila keduanya yield.
local waitingOn = {} -- coroutine -> entry moduleCache

local function pushRequire(co, name)
	local stack = requireStacks[co]
	if stack == nil then
		stack = {}
		requireStacks[co] = stack
	end
	table.insert(stack, name)
end

local function popRequire(co)
	local stack = requireStacks[co]
	if stack ~= nil then
		table.remove(stack)
		if #stack == 0 then
			requireStacks[co] = nil
		end
	end
end

-- Ikuti rantai dependensi entry -> owner -> entry yang ditunggu
-- owner -> owner berikutnya ... Bila rantai kembali ke coroutine
-- pemanggil (atau berputar), kembalikan rantai nama untuk pesan
-- circular; bila tidak, nil (aman yield sebagai waiter).
local function findRequireCycle(current, entry)
	local chain = { fullName(entry.record) }
	local visited = {}
	local owner = entry.owner
	while owner ~= nil do
		if owner == current or visited[owner] then
			table.insert(chain, chain[1])
			return table.concat(chain, " -> ")
		end
		visited[owner] = true
		local waiting = waitingOn[owner]
		if waiting == nil then
			return nil
		end
		table.insert(chain, fullName(waiting.record))
		owner = waiting.owner
	end
	return nil
end

local function moduleVisible(record)
	if CONTEXT_NAME ~= "client" then
		return true
	end
	local cursor = record.parent
	while cursor ~= nil do
		if SERVER_ONLY_SERVICES[cursor.className] then
			return false
		end
		cursor = cursor.parent
	end
	return true
end

requireModule = function(target)
	local record = type(target) == "table" and proxyToRecord[target] or nil
	if record == nil or not isAClass(record.className, "ModuleScript") then
		failTier3(
			"require(argument)",
			"hanya require(ModuleScript) yang didukung (bukan asset id/string)"
		)
	end
	if record.destroyed then
		error(`require({fullName(record)}): ModuleScript is destroyed`, 2)
	end
	if not moduleVisible(record) then
		failTier3(
			`require({fullName(record)})`,
			"ModuleScript server-only tidak terlihat dari konteks client"
		)
	end
	local entry = moduleCache[record.id]
	if entry ~= nil and entry.state == "loaded" then
		return entry.value
	end
	if entry ~= nil and entry.state == "loading" then
		local current = coroutine.running()
		if entry.owner == current then
			local chain = table.clone(requireStacks[current] or {})
			table.insert(chain, fullName(record))
			error(`circular require: {table.concat(chain, " -> ")}`, 2)
		end
		-- Circular lintas coroutine: error SEBELUM yield, jangan
		-- deadlock. Error ini menggagalkan modul pemanggil, yang
		-- lalu meneruskan error ke waiter-nya, jadi kedua caller
		-- error dan kedua entry keluar dari cache (bisa retry).
		local cycle = findRequireCycle(current, entry)
		if cycle ~= nil then
			error(`circular require: {cycle}`, 2)
		end
		waitingOn[current] = entry
		-- Protokol resume waiter = pasangan (ok, value) terpisah
		-- dari data modul (Dot loop 1 B2): modul yang sah
		-- mengembalikan { __requireError = "data" } adalah data,
		-- bukan error.
		local ok, result = SchedulerLib._yield(function(co)
			table.insert(entry.waiters, co)
		end)
		waitingOn[current] = nil
		if not ok then
			error(result, 2)
		end
		return result
	end
	if record.sourceFn == nil then
		error(`require({fullName(record)}): no source in bundle`, 2)
	end
	local owner = coroutine.running()
	entry = {
		state = "loading",
		owner = owner,
		waiters = {},
		record = record,
	}
	moduleCache[record.id] = entry
	pushRequire(owner, fullName(record))
	local ok, value = pcall(
		record.sourceFn,
		record.proxy,
		gameRecord.proxy,
		serviceRecords.Workspace.proxy,
		requireModule,
		InstanceLib,
		EnumLib,
		Vector3Lib,
		CFrameLib,
		Color3Lib,
		UDimLib,
		UDim2Lib,
		BrickColorLib,
		TweenInfoLib
	)
	popRequire(owner)
	if not ok or value == nil then
		local message = ok
			and `require({fullName(record)}): ModuleScript must return a value`
			or tostring(value)
		moduleCache[record.id] = nil
		-- Owner dibersihkan sebelum waiter di-resume (defer):
		-- rantai dependensi waiter yang belum resume tidak boleh
		-- terlihat masih dimiliki coroutine ini (false cycle).
		entry.owner = nil
		local waiters = entry.waiters
		entry.waiters = {}
		for _, co in waiters do
			task.defer(function()
				SchedulerLib._resume(co, false, message)
			end)
		end
		error(message, 2)
	end
	entry.state = "loaded"
	entry.value = value
	entry.owner = nil
	local waiters = entry.waiters
	entry.waiters = {}
	for _, co in waiters do
		-- Defer: thread pemilik require melanjutkan dulu; waiter
		-- konkuren resume fase defer step berikutnya.
		task.defer(function()
			SchedulerLib._resume(co, true, value)
		end)
	end
	return value
end

-- Runner script bundle ---------------------------------------------------

local function runScriptRecord(record)
	if record.sourceFn == nil or record.destroyed then
		return false
	end
	if getPropertyValue(record, "Disabled") == true then
		return false
	end
	task.spawn(
		record.sourceFn,
		record.proxy,
		gameRecord.proxy,
		serviceRecords.Workspace.proxy,
		requireModule,
		InstanceLib,
		EnumLib,
		Vector3Lib,
		CFrameLib,
		Color3Lib,
		UDimLib,
		UDim2Lib,
		BrickColorLib,
		TweenInfoLib
	)
	return true
end

runLocalScriptsIn = function(root)
	local started = 0
	local function walk(record)
		if record.className == "LocalScript" and runScriptRecord(record) then
			started += 1
		end
		for _, child in record.children do
			walk(child)
		end
	end
	walk(root)
	return started
end

local function runBundleScripts()
	local started = 0
	for _, script in BUNDLE.scripts do
		if script.runContext == CONTEXT_NAME then
			local record = bundleRecords[script.instanceId]
			-- LocalScript StarterGui jalan dari clone PlayerGui (T09).
			if record ~= nil and starterCloneBySource[record] ~= nil then
				record = starterCloneBySource[record]
			end
			if record ~= nil and runScriptRecord(record) then
				started += 1
			end
		end
	end
	return started
end

-- Global konteks ---------------------------------------------------------
-- Bare global (bukan _G, lihat scheduler T02). Script bundle juga
-- menerima nilai yang sama sebagai local argumen fungsi, jadi local
-- `script` selalu benar per invokasi walau banyak script konkuren.

game = gameRecord.proxy
workspace = serviceRecords.Workspace.proxy
Instance = InstanceLib
require = requireModule
Enum = EnumLib
Vector3 = Vector3Lib
CFrame = CFrameLib
Color3 = Color3Lib
UDim = UDimLib
UDim2 = UDim2Lib
BrickColor = BrickColorLib
NumberRange = NumberRangeLib
Rect = RectLib
Vector2 = Vector2Lib
TweenInfo = TweenInfoLib

return function(action, ...)
	if action == "runBundleScripts" then
		return runBundleScripts()
	elseif action == "runScript" then
		local id = ...
		local record = recordsById[id]
		if record == nil then
			error(`runScript: unknown instance id "{tostring(id)}"`)
		end
		return runScriptRecord(record)
	elseif action == "snapshot" then
		local serviceNames = {}
		for _, serviceName in SERVICES do
			table.insert(serviceNames, serviceName)
		end
		local tagged = 0
		for _, set in tagRegistry do
			for _ in set do
				tagged += 1
			end
		end
		return CONTEXT_NAME, liveCount, #serviceRecords.Workspace.children,
			tagged, table.concat(serviceNames, ",")
	elseif action == "drainDirty" then
		return drainDirtyJson()
	elseif action == "remoteDeliver" then
		-- Event dari konteks lain (host bridge). Server menerima
		-- argumen player pertama; client hanya payload.
		local remoteId, payloadJson = ...
		local record = recordsById[remoteId]
		if record == nil or record.destroyed then return false end
		local args = decodePayloadArgs(payloadJson)
		if CONTEXT_NAME == "server" then
			getSignal(record, "OnServerEvent"):Fire(
				playerRecord.proxy, table.unpack(args, 1, args.n))
		else
			getSignal(record, "OnClientEvent"):Fire(
				table.unpack(args, 1, args.n))
		end
		return true
	elseif action == "remoteInvoke" then
		local remoteId, payloadJson, invokeId = ...
		local record = recordsById[remoteId]
		if record == nil or record.destroyed then
			__remoteSend("respondError", remoteId,
				encodePayloadArgs(`RemoteFunction "{remoteId}" tidak ada/sudah Destroy`), invokeId)
			return false
		end
		local handler = CONTEXT_NAME == "server"
			and record._onServerInvoke or record._onClientInvoke
		if handler == nil then
			local name = CONTEXT_NAME == "server" and "OnServerInvoke" or "OnClientInvoke"
			__remoteSend("respondError", remoteId,
				encodePayloadArgs(`{name} belum di-set untuk {record.name}`), invokeId)
			return false
		end
		local args = decodePayloadArgs(payloadJson)
		-- Handler jalan di thread sendiri: boleh task.wait tanpa
		-- deadlock; error handler -> error di pemanggil Invoke.
		task.spawn(function()
			local results
			if CONTEXT_NAME == "server" then
				results = table.pack(pcall(handler, playerRecord.proxy,
					table.unpack(args, 1, args.n)))
			else
				results = table.pack(pcall(handler,
					table.unpack(args, 1, args.n)))
			end
			if results[1] then
				local encodeOk, encoded = pcall(encodePayloadArgs,
					table.unpack(results, 2, results.n))
				if encodeOk then
					__remoteSend("respond", remoteId, encoded, invokeId)
				else
					__remoteSend("respondError", remoteId, encodePayloadArgs(
						`RemoteFunction hasil tidak bisa dikirim: {tostring(encoded)}`), invokeId)
				end
			else
				__remoteSend("respondError", remoteId,
					encodePayloadArgs(tostring(results[2])), invokeId)
			end
		end)
		return true
	elseif action == "remoteRespond" then
		local invokeId, ok, payloadJson = ...
		local co = pendingInvokes[invokeId]
		pendingInvokes[invokeId] = nil
		if co == nil or co == false then return false end
		local args = decodePayloadArgs(payloadJson)
		if ok then
			SchedulerLib._resume(co, true, args)
		else
			SchedulerLib._resume(co, false, args[1] or "RemoteFunction error")
		end
		return true
	elseif action == "setAvatarState" then
		-- Origin controller host: tanpa dirty echo.
		local x, y, z, yaw = ...
		if hrpRecord == nil or hrpRecord.destroyed then return false end
		local cf = cframeMultiply(makeCFrame(x, y, z),
			makeTyped("CFrame", { x = 0, y = 0, z = 0, r = {
				math.cos(yaw), 0, math.sin(yaw),
				0, 1, 0,
				-math.sin(yaw), 0, math.cos(yaw) } }))
		suppressDirty += 1
		setPropertyValue(hrpRecord, "CFrame", cf)
		if characterRecord ~= nil then
			local head = findChildRecord(characterRecord, "Head", false)
			if head ~= nil and not head.destroyed then
				setPropertyValue(head, "CFrame",
					cframeMultiply(makeCFrame(x, y + 1.6, z), cf.Rotation))
			end
		end
		suppressDirty -= 1
		return true
	elseif action == "getAvatarState" then
		local cf = hrpRecord and typedData[getPropertyValue(hrpRecord, "CFrame")]
			or { x = 0, y = 0, z = 0 }
		return getPropertyValue(humanoidRecord, "WalkSpeed"),
			getPropertyValue(humanoidRecord, "JumpHeight"),
			getPropertyValue(humanoidRecord, "Health"),
			hrpRecord and hrpRecord.id or "",
			characterRecord and characterRecord.id or "",
			humanoidRecord and humanoidRecord.id or "",
			cf.x, cf.y, cf.z
	elseif action == "respawnCharacter" then
		local x, y, z = ...
		respawnCharacter(x, y, z)
		return characterRecord.id, humanoidRecord.id, hrpRecord.id
	elseif action == "fireTouched" then
		local instanceId, phase = ...
		local record = recordsById[instanceId]
		if record == nil or record.destroyed or hrpRecord == nil then
			return false
		end
		getSignal(record, phase):Fire(hrpRecord.proxy)
		return true
	elseif action == "firePrompt" then
		local instanceId = ...
		local record = recordsById[instanceId]
		-- Revalidasi Enabled + Workspace + jangkar tepat sebelum
		-- aktivasi (B1): server otoritatif untuk prompt bundle,
		-- konteks pemilik untuk prompt runtime.
		if not promptActivatable(record) then return false end
		getSignal(record, "Triggered"):Fire(playerRecord.proxy)
		return true
	elseif action == "guiSnapshot" then
		return guiSnapshotJson()
	elseif action == "promptSnapshot" then
		return promptSnapshotJson()
	elseif action == "drainMoveRequests" then
		return drainMoveRequestsJson()
	elseif action == "fireMoveToFinished" then
		local humanoidId, reached = ...
		local record = recordsById[humanoidId]
		if record == nil or record.destroyed then return false end
		getSignal(record, "MoveToFinished"):Fire(reached == true)
		return true
	elseif action == "setNpcState" then
		local hrpId, x, y, z, yaw, suppress = ...
		return setNpcState(hrpId, x, y, z, yaw, suppress == true)
	elseif action == "firePromptPhase" then
		-- Fase hold host (T10): PromptButtonHoldBegan/Ended +
		-- TriggerEnded sesudah Triggered selesai/di-reset.
		local instanceId, phase = ...
		local record = recordsById[instanceId]
		if record == nil or record.destroyed
			or record.className ~= "ProximityPrompt" then
			return false
		end
		if phase ~= "PromptButtonHoldBegan"
			and phase ~= "PromptButtonHoldEnded"
			and phase ~= "TriggerEnded" then
			return false
		end
		getSignal(record, phase):Fire(playerRecord.proxy)
		return true
	elseif action == "fireGuiClick" then
		local id = ...
		local record = recordsById[id]
		if record == nil or record.destroyed then return false end
		if record.className ~= "TextButton"
			and record.className ~= "ImageButton" then
			return false
		end
		-- Urutan Roblox: Down -> Up -> Click -> Activated.
		getSignal(record, "MouseButton1Down"):Fire()
		getSignal(record, "MouseButton1Up"):Fire()
		getSignal(record, "MouseButton1Click"):Fire()
		getSignal(record, "Activated"):Fire()
		return true
	elseif action == "getPropertyText" then
		local instanceId, property = ...
		local record = recordsById[instanceId]
		if record == nil then return "" end
		return tostring(getPropertyValue(record, property))
	else
		error(`datamodel dispatch: unknown action "{tostring(action)}"`)
	end
end
