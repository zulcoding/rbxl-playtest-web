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

-- Nilai bertipe (Vector3/Color3/Enum/dll) ---------------------------
-- T07: tabel beku bertag dengan field komponen; operasi datatype
-- penuh (aritmetika, .Magnitude, CFrame math) = T08 dan akses
-- member tak dikenal di sini fail-loud Tier 3, bukan nil diam.

local typedKind = setmetatable({}, { __mode = "k" })
local enumCache = {}

local function makeTyped(kind, fields, tostringFn)
	local proxy = setmetatable({}, {
		__index = function(_, key)
			local value = fields[key]
			if value ~= nil then
				return value
			end
			failTier3(`{kind}.{tostring(key)}`, "datatype member belum didukung (T08)")
		end,
		__newindex = function()
			error(`{kind} is read-only`, 2)
		end,
		__tostring = tostringFn,
		__metatable = "The metatable is locked",
	})
	typedKind[proxy] = kind
	return proxy
end

local function enumItem(enumName, itemName)
	local key = enumName .. "." .. itemName
	local cached = enumCache[key]
	if cached ~= nil then
		return cached
	end
	local item = makeTyped("EnumItem", {
		EnumType = enumName,
		Name = itemName,
	}, function()
		return `Enum.{enumName}.{itemName}`
	end)
	enumCache[key] = item
	return item
end

local function decodeTyped(value)
	if type(value) ~= "table" or value["$type"] == nil then
		return value
	end
	local kind = value["$type"]
	local v = value.value
	if kind == "Vector3" then
		return makeTyped("Vector3", { X = v[1], Y = v[2], Z = v[3] }, function()
			return `{v[1]}, {v[2]}, {v[3]}`
		end)
	elseif kind == "Vector2" then
		return makeTyped("Vector2", { X = v[1], Y = v[2] }, function()
			return `{v[1]}, {v[2]}`
		end)
	elseif kind == "Color3" then
		return makeTyped("Color3", { R = v[1], G = v[2], B = v[3] }, function()
			return `{v[1]}, {v[2]}, {v[3]}`
		end)
	elseif kind == "UDim" then
		return makeTyped("UDim", { Scale = v[1], Offset = v[2] }, function()
			return `\{{v[1]}, {v[2]}\}`
		end)
	elseif kind == "UDim2" then
		local x = decodeTyped({ ["$type"] = "UDim", value = { v[1], v[2] } })
		local y = decodeTyped({ ["$type"] = "UDim", value = { v[3], v[4] } })
		return makeTyped("UDim2", { X = x, Y = y }, function()
			return `\{{v[1]}, {v[2]}\}, \{{v[3]}, {v[4]}\}`
		end)
	elseif kind == "CFrame" then
		local pos = decodeTyped({ ["$type"] = "Vector3", value = v.position })
		return makeTyped("CFrame", {
			Position = pos,
			X = v.position[1],
			Y = v.position[2],
			Z = v.position[3],
		}, function()
			return table.concat(v.position, ", ")
		end)
	elseif kind == "Enum" then
		return enumItem(v.enum, v.name)
	elseif kind == "BrickColor" then
		return makeTyped("BrickColor", { Number = v }, function()
			return tostring(v)
		end)
	elseif kind == "NumberRange" then
		return makeTyped("NumberRange", { Min = v.min, Max = v.max }, function()
			return `{v.min} {v.max}`
		end)
	elseif kind == "Rect" then
		local min = decodeTyped({ ["$type"] = "Vector2", value = v.min })
		local max = decodeTyped({ ["$type"] = "Vector2", value = v.max })
		return makeTyped("Rect", { Min = min, Max = max }, function()
			return `{v.min[1]}, {v.min[2]}, {v.max[1]}, {v.max[2]}`
		end)
	elseif kind == "Ref" then
		-- Di-resolve terpisah sesudah semua record ada (pass 2).
		return { __refId = v }
	end
	failTier3(`typedValue.{kind}`, "tipe bundle tidak dikenal shim T07")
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
	TweenService = { Create = "TweenService:Create (T08)" },
	RemoteEvent = {
		FireServer = "RemoteEvent:FireServer (T08)",
		FireClient = "RemoteEvent:FireClient (T08)",
		FireAllClients = "RemoteEvent:FireAllClients (T08)",
		OnServerEvent = "RemoteEvent.OnServerEvent (T08)",
		OnClientEvent = "RemoteEvent.OnClientEvent (T08)",
	},
	RemoteFunction = {
		InvokeServer = "RemoteFunction:InvokeServer (T08)",
		InvokeClient = "RemoteFunction:InvokeClient (T08)",
		OnServerInvoke = "RemoteFunction.OnServerInvoke (T08)",
		OnClientInvoke = "RemoteFunction.OnClientInvoke (T08)",
	},
	ProximityPrompt = { Triggered = "ProximityPrompt.Triggered (T10)" },
	Humanoid = {
		MoveTo = "Humanoid:MoveTo (T10)",
		MoveToFinished = "Humanoid.MoveToFinished (T10)",
		TakeDamage = "Humanoid:TakeDamage (belum dijadwalkan)",
	},
	BasePart = {
		Touched = "BasePart.Touched (T10)",
		TouchEnded = "BasePart.TouchEnded (T10)",
		ApplyImpulse = "BasePart:ApplyImpulse (fisika Tier 3)",
	},
	Players = {
		LocalPlayer = "Players.LocalPlayer (T08)",
		PlayerAdded = "Players.PlayerAdded (T08/single-player)",
		PlayerRemoving = "Players.PlayerRemoving (T08/single-player)",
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
local gameRecord = nil
local serviceRecords = {}
local tagRegistry = {} -- tag -> { [record] = true }
local tagAddedSignals = {}
local tagRemovedSignals = {}
local objectValues = {} -- set record ObjectValue hidup

local EVENT_NAMES = {
	Changed = true,
	ChildAdded = true,
	ChildRemoved = true,
	DescendantAdded = true,
	DescendantRemoving = true,
	AncestryChanged = true,
	AttributeChanged = true,
}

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

local function getPropertyValue(record, key)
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
	record.properties[key] = value
	firePropertyChanged(record, key, value)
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
	record.destroyed = true
	record.parentLocked = true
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
	runtimeCounter += 1
	local copy = {
		id = `runtime:{runtimeCounter}`,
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

local function cloneSubtree(record)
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
	return finishClone(record, idMap)
end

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
			return {}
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
			elseif EVENT_NAMES[key] then
				return getSignal(record, key)
			end
			-- Method service menang atas method Instance generik:
			-- CollectionService:AddTag(instance, tag) beda tanda
			-- tangan dari Instance:AddTag(tag).
			local svc = serviceMethod(record, key)
			if svc ~= nil then
				return svc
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
			elseif EVENT_NAMES[key] or METHODS[key] ~= nil then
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
				runtimeCounter += 1
				local record = newRecord(
					`runtime:{runtimeCounter}`, className, className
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

-- Enum: identitas item saja di T07 (Enum.Material.Neon == property
-- Material hasil decode). Nama enum/item tidak divalidasi terhadap
-- daftar Roblox; datatype penuh = T08.
local EnumLib = setmetatable({}, {
	__index = function(_, enumName)
		return setmetatable({}, {
			__index = function(_, itemName)
				return enumItem(tostring(enumName), tostring(itemName))
			end,
			__newindex = function()
				error("Enum is read-only", 2)
			end,
			__tostring = function()
				return `Enum.{tostring(enumName)}`
			end,
			__metatable = "The metatable is locked",
		})
	end,
	__newindex = function()
		error("Enum is read-only", 2)
	end,
	__metatable = "The metatable is locked",
})

local function datatypeStub(name)
	return setmetatable({}, {
		__index = function(_, key)
			failTier3(`{name}.{tostring(key)}`, "datatype constructor = T08")
		end,
		__call = function()
			failTier3(name, "datatype constructor = T08")
		end,
		__newindex = function()
			error(`{name} is read-only`, 2)
		end,
		__metatable = "The metatable is locked",
	})
end

local Vector3Stub = datatypeStub("Vector3")
local CFrameStub = datatypeStub("CFrame")
local Color3Stub = datatypeStub("Color3")
local UDimStub = datatypeStub("UDim")
local UDim2Stub = datatypeStub("UDim2")
local BrickColorStub = datatypeStub("BrickColor")
local NumberRangeStub = datatypeStub("NumberRange")
local RectStub = datatypeStub("Rect")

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
		Vector3Stub,
		CFrameStub,
		Color3Stub,
		UDimStub,
		UDim2Stub,
		BrickColorStub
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
		Vector3Stub,
		CFrameStub,
		Color3Stub,
		UDimStub,
		UDim2Stub,
		BrickColorStub
	)
	return true
end

local function runBundleScripts()
	local started = 0
	for _, script in BUNDLE.scripts do
		if script.runContext == CONTEXT_NAME then
			local record = bundleRecords[script.instanceId]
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
Vector3 = Vector3Stub
CFrame = CFrameStub
Color3 = Color3Stub
UDim = UDimStub
UDim2 = UDim2Stub
BrickColor = BrickColorStub
NumberRange = NumberRangeStub
Rect = RectStub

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
	else
		error(`datamodel dispatch: unknown action "{tostring(action)}"`)
	end
end
