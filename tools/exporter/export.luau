-- export.luau — Lune exporter: .rbxl (Rojo-built) -> playtest-bundle.json
-- Schema: schemas/playtest-bundle.v1.schema.json (schemaVersion 1)
-- Design: docs/adr/0004-lune-exporter.md
--
-- Usage:
--   lune run tools/exporter/export.luau -- <input.rbxl> <output.json>
--     [--deterministic] [--game-name <name>] [--asset-map <map.json>]
--
-- --deterministic pins meta.exportedAt so two runs over the same .rbxl
-- are byte-identical (sorted keys, stable ids, sorted tags/warnings).
-- --asset-map is a JSON object {assetId: "assets-local/file"}; mapped
-- assets export placeholder=false + localPath, unmapped assets export
-- placeholder=true with no localPath (schema rule).
--
-- Nothing is dropped silently: unsupported/cut-list classes, unknown
-- classes, unencodable values and unreadable properties land in
-- bundle.warnings[] as {code, instanceId, detail}.

local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")

local EXPORTER_VERSION = "0.1.0"
local DETERMINISTIC_EXPORTED_AT = "1970-01-01T00:00:00Z"

-- ---------------------------------------------------------------- args
local args = {}
for _, a in process.args do
	if a ~= "--" then
		table.insert(args, a)
	end
end

local inputPath, outputPath, gameName, assetMapPath = nil, nil, nil, nil
local deterministic = false
do
	local i = 1
	while i <= #args do
		local a = args[i]
		if a == "--deterministic" then
			deterministic = true
		elseif a == "--game-name" then
			i += 1
			gameName = args[i]
		elseif a == "--asset-map" then
			i += 1
			assetMapPath = args[i]
		elseif a == "--help" or a == "-h" then
			print("usage: lune run tools/exporter/export.luau -- <input.rbxl> <output.json> [--deterministic] [--game-name <name>] [--asset-map <map.json>]")
			process.exit(0)
		elseif string.sub(a, 1, 2) == "--" then
			error("unknown flag: " .. a)
		elseif inputPath == nil then
			inputPath = a
		elseif outputPath == nil then
			outputPath = a
		else
			error("unexpected argument: " .. a)
		end
		i += 1
	end
end
if inputPath == nil or outputPath == nil then
	error("usage: lune run tools/exporter/export.luau -- <input.rbxl> <output.json> [--deterministic] [--game-name <name>] [--asset-map <map.json>]")
end

local assetMap = {}
if assetMapPath ~= nil then
	local decoded = serde.decode("json", fs.readFile(assetMapPath))
	if typeof(decoded) ~= "table" then
		error("asset map must be a JSON object {assetId: localPath}: " .. assetMapPath)
	end
	assetMap = decoded
end

-- ------------------------------------------------- deterministic JSON
-- Arrays are wrapped so empty arrays stay [] (not {}); object keys are
-- sorted byte-wise; numbers use a stable format (-0 becomes 0).
-- Markers are identity-based, never data keys: NULL is a unique
-- sentinel table compared with ==, and array items live under a
-- unique table key. User data (e.g. attributes literally named
-- __isNull/__isArray/items) therefore cannot collide with the writer
-- (Dot PR #4 fix loop 1).
local NULL = {}
local ARRAY_ITEMS = {}

local function arr(items)
	return { [ARRAY_ITEMS] = items }
end

local function escapeString(s: string): string
	local out = { '"' }
	for i = 1, #s do
		local b = string.byte(s, i)
		if b == 34 then
			table.insert(out, '\\"')
		elseif b == 92 then
			table.insert(out, "\\\\")
		elseif b == 10 then
			table.insert(out, "\\n")
		elseif b == 13 then
			table.insert(out, "\\r")
		elseif b == 9 then
			table.insert(out, "\\t")
		elseif b == 8 then
			table.insert(out, "\\b")
		elseif b == 12 then
			table.insert(out, "\\f")
		elseif b < 32 then
			table.insert(out, string.format("\\u%04x", b))
		else
			table.insert(out, string.char(b))
		end
	end
	table.insert(out, '"')
	return table.concat(out)
end

local function formatNumber(n: number): string
	if n ~= n or n == math.huge or n == -math.huge then
		error("cannot encode non-finite number in bundle JSON")
	end
	if n == 0 then
		return "0"
	end
	if n == math.floor(n) and math.abs(n) < 1e15 then
		return string.format("%d", n)
	end
	return string.format("%.14g", n)
end

local encodeJson
encodeJson = function(value, indent: number): string
	local t = typeof(value)
	if value == nil or value == NULL then
		return "null"
	elseif t == "boolean" then
		return if value then "true" else "false"
	elseif t == "number" then
		return formatNumber(value)
	elseif t == "string" then
		return escapeString(value)
	elseif t == "table" and value[ARRAY_ITEMS] ~= nil then
		local items = value[ARRAY_ITEMS]
		if #items == 0 then
			return "[]"
		end
		local parts = {}
		local pad = string.rep("  ", indent + 1)
		for _, item in items do
			table.insert(parts, pad .. encodeJson(item, indent + 1))
		end
		return "[\n" .. table.concat(parts, ",\n") .. "\n" .. string.rep("  ", indent) .. "]"
	elseif t == "table" then
		local keys = {}
		for k in value do
			table.insert(keys, k)
		end
		if #keys == 0 then
			return "{}"
		end
		table.sort(keys)
		local parts = {}
		local pad = string.rep("  ", indent + 1)
		for _, k in keys do
			table.insert(parts, pad .. escapeString(k) .. ": " .. encodeJson(value[k], indent + 1))
		end
		return "{\n" .. table.concat(parts, ",\n") .. "\n" .. string.rep("  ", indent) .. "}"
	end
	error("cannot encode value of type " .. t .. " in bundle JSON")
end

-- ------------------------------------------------------------ warnings
local warnings = {}
local function warn(code: string, instanceId, detail: string)
	table.insert(warnings, { code = code, instanceId = instanceId or NULL, detail = detail })
end

-- ------------------------------------------------------- typed encoder
-- Instance -> id map is filled during the walk; Ref encoding needs it,
-- so encoding happens after ids are assigned (two passes).
local idByInstance = {}

local encodeValue
encodeValue = function(value, instanceId: string, what: string, quiet: boolean?)
	local t = typeof(value)
	-- Angka non-finite (mis. BillboardGui.MaxDistance = inf)
	-- tidak bisa JSON: omit + warning, jangan gagalkan ekspor.
	-- Perbandingan default memakai quiet supaya default inf
	-- tidak menghasilkan warning palsu per instance.
	if t == "number" and (value ~= value or value == math.huge or value == -math.huge) then
		if not quiet then
			warn("unencodable-value", instanceId, what .. " is non-finite; omitted")
		end
		return nil, true
	end
	if value == nil or t == "string" or t == "number" or t == "boolean" then
		return value
	elseif t == "Vector3" then
		return { ["$type"] = "Vector3", value = arr({ value.X, value.Y, value.Z }) }
	elseif t == "Vector2" then
		return { ["$type"] = "Vector2", value = arr({ value.X, value.Y }) }
	elseif t == "CFrame" then
		local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = value:GetComponents()
		return {
			["$type"] = "CFrame",
			value = {
				position = arr({ x, y, z }),
				rotation = arr({ r00, r01, r02, r10, r11, r12, r20, r21, r22 }),
			},
		}
	elseif t == "Color3" then
		return { ["$type"] = "Color3", value = arr({ value.R, value.G, value.B }) }
	elseif t == "UDim2" then
		return { ["$type"] = "UDim2", value = arr({ value.X.Scale, value.X.Offset, value.Y.Scale, value.Y.Offset }) }
	elseif t == "UDim" then
		return { ["$type"] = "UDim", value = arr({ value.Scale, value.Offset }) }
	elseif t == "EnumItem" then
		-- tostring(EnumType) is "Enum.Material"; schema wants "Material".
		local enumName = string.gsub(tostring(value.EnumType), "^Enum%.", "")
		return { ["$type"] = "Enum", value = { enum = enumName, name = value.Name } }
	elseif t == "BrickColor" then
		return { ["$type"] = "BrickColor", value = value.Number }
	elseif t == "NumberRange" then
		return { ["$type"] = "NumberRange", value = { min = value.Min, max = value.Max } }
	elseif t == "Rect" then
		return {
			["$type"] = "Rect",
			value = {
				min = arr({ value.Min.X, value.Min.Y }),
				max = arr({ value.Max.X, value.Max.Y }),
			},
		}
	elseif t == "ColorSequence" then
		local keypoints = {}
		for _, kp in value.Keypoints do
			table.insert(keypoints, arr({
				kp.Time, arr({ kp.Value.R, kp.Value.G, kp.Value.B }) }))
		end
		return { ["$type"] = "ColorSequence", value = arr(keypoints) }
	elseif t == "NumberSequence" then
		local keypoints = {}
		for _, kp in value.Keypoints do
			table.insert(keypoints, arr({ kp.Time, kp.Value, kp.Envelope }))
		end
		return { ["$type"] = "NumberSequence", value = arr(keypoints) }
	elseif t == "Font" then
		-- FontFace modern -> Enum.Font legacy shim (V9): property
		-- Font lama tidak terbaca refleksi Lune, FontFace terbaca.
		-- Family rbxasset://fonts/families/<Nama>.json + Weight.
		local family = string.match(value.Family, "([^/]+)%.json$") or ""
		local weight = value.Weight.Name
		local base = ({
			LegacyArial = "Legacy", Arial = "Arial",
			SourceSansPro = "SourceSans", GothamSSm = "Gotham",
			Montserrat = "Montserrat", FredokaOne = "FredokaOne",
			Nunito = "Nunito", Cartoon = "Cartoon", Code = "Code",
			RobotoMono = "Code",
		})[family]
		if base == nil then
			if not quiet then
				warn("unencodable-value", instanceId,
					what .. " font family " .. family ..
					" belum dipetakan; Font Legacy dipakai")
			end
			base = "Legacy"
		end
		local name = base
		if weight == "Bold" or weight == "ExtraBold"
			or weight == "Heavy" then
			if base == "Gotham" or base == "SourceSans"
				or base == "Montserrat" or base == "Arial" then
				name = base .. "Bold"
			end
		elseif weight == "SemiBold" and base == "Montserrat" then
			name = "MontserratSemiBold"
		elseif weight == "Medium" then
			if base == "Gotham" or base == "Montserrat" then
				name = base .. "Medium"
			end
		elseif weight == "Black" and base == "Gotham" then
			name = "GothamBlack"
		end
		return { ["$type"] = "Enum",
			value = { enum = "Font", name = name } }
	elseif t == "Instance" then
		local targetId = idByInstance[value]
		if targetId == nil then
			warn("ref-outside-place", instanceId, what .. " references instance outside the exported tree (" .. value:GetFullName() .. "); encoded as null")
			return { ["$type"] = "Ref", value = NULL }
		end
		return { ["$type"] = "Ref", value = targetId }
	end
	warn("unencodable-value", instanceId, what .. " has type " .. t .. " which bundle v1 cannot encode; omitted")
	return nil, true -- second return: omit this entry
end

-- ------------------------------------------------- property allowlist
-- Explicit per-class-group allowlist (ADR-0004). Properties not listed
-- are not exported; classes with no allowlist entry and not in
-- KNOWN_CLASSES get an unknown-class warning. Layout-critical
-- properties (BasePart CFrame/Size, GuiObject Position/Size) are
-- always exported even when equal to the class default; everything
-- else is exported only when non-default.
local ALWAYS = {
	CFrame = true,
	Size = true, -- BasePart Vector3 and GuiObject UDim2 alike
	Position = true, -- GuiObject UDim2 (BasePart Position is not read; see below)
	Text = true,
	Value = true,
}

local ALLOWLIST: { [string]: { string } } = {
	BasePart = { "CFrame", "Size", "Color", "Material", "Transparency", "Reflectance", "Anchored", "CanCollide", "CanQuery", "CanTouch", "CastShadow", "Massless", "Velocity", "RotVelocity" },
	Part = { "Shape" },
	SpawnLocation = { "Neutral", "Enabled", "Duration", "TeamColor", "AllowTeamChangeOnTouch" },
	MeshPart = { "MeshId", "TextureID", "DoubleSided", "CollisionFidelity", "RenderFidelity" },
	DataModelMesh = { "Scale", "Offset", "VertexColor" },
	BevelMesh = { "Bevel", "Bulge" },
	SpecialMesh = { "MeshId", "TextureId", "MeshType" },
	Shirt = { "ShirtTemplate" }, Pants = { "PantsTemplate" }, ShirtGraphic = { "Graphic" },
	Accessory = { "AccessoryType" },
	BodyColors = { "HeadColor", "HeadColor3", "TorsoColor", "TorsoColor3", "LeftArmColor", "LeftArmColor3", "RightArmColor", "RightArmColor3", "LeftLegColor", "LeftLegColor3", "RightLegColor", "RightLegColor3" },
	Decal = { "Texture", "Transparency", "Color3", "Face", "ZIndex", "Rotation" },
	Texture = { "Texture", "Transparency", "Color3", "Face", "ZIndex", "Rotation", "StudsPerTileU", "StudsPerTileV", "OffsetStudsU", "OffsetStudsV" },
	Workspace = { "Gravity", "FallenPartsDestroyHeight" },
	-- Properti air Terrain dibaca renderer (ADR-0018/0047);
	-- SmoothGrid sendiri tidak masuk properties, didecode terpisah
	-- menjadi terrainProxy (blob biner tidak cocok JSON bundle).
	Terrain = { "WaterColor", "WaterTransparency", "WaterWaveSize", "WaterWaveSpeed" },
	Lighting = { "ClockTime", "Brightness", "Ambient", "OutdoorAmbient", "FogColor", "FogStart", "FogEnd", "GlobalShadows", "EnvironmentDiffuseScale", "EnvironmentSpecularScale", "GeographicLatitude", "ShadowSoftness", "ExposureCompensation" },
	Sky = { "SkyboxBk", "SkyboxDn", "SkyboxFt", "SkyboxLf", "SkyboxRt", "SkyboxUp", "SunTextureId", "MoonTextureId", "SunAngularSize", "MoonAngularSize", "CelestialBodiesShown", "StarCount" },
	Atmosphere = { "Density", "Offset", "Color", "Decay", "Glare", "Haze" },
	-- ADR-0044: PostEffect IsA group membawa Enabled ke semua efek.
	PostEffect = { "Enabled" },
	ColorCorrectionEffect = { "Brightness", "Contrast", "Saturation", "TintColor" },
	BloomEffect = { "Intensity", "Size", "Threshold" },
	BlurEffect = { "Size" },
	DepthOfFieldEffect = { "FarIntensity", "FocusDistance", "InFocusRadius", "NearIntensity" },
	SunRaysEffect = { "Intensity", "Spread" },
	Model = { "PrimaryPart" },
	Humanoid = { "Health", "MaxHealth", "WalkSpeed", "JumpHeight", "JumpPower", "UseJumpPower", "DisplayName", "HipHeight", "RigType" },
	ProximityPrompt = { "ActionText", "ObjectText", "MaxActivationDistance", "HoldDuration", "RequiresLineOfSight", "Enabled", "KeyboardKeyCode", "Style" },
	ScreenGui = { "Enabled", "DisplayOrder", "ResetOnSpawn", "IgnoreGuiInset", "ZIndexBehavior" },
	GuiObject = { "Position", "Size", "AnchorPoint", "BackgroundColor3", "BackgroundTransparency", "BorderSizePixel", "BorderColor3", "Visible", "ZIndex", "Rotation", "LayoutOrder", "ClipsDescendants", "Active", "AutomaticSize", "SizeConstraint", "Selectable" },
	TextLabel = { "Text", "TextColor3", "TextSize", "FontFace", "TextScaled", "TextWrapped", "TextXAlignment", "TextYAlignment", "TextTransparency", "TextStrokeTransparency", "TextStrokeColor3", "LineHeight", "RichText" },
	TextButton = { "Text", "TextColor3", "TextSize", "FontFace", "TextScaled", "TextWrapped", "TextXAlignment", "TextYAlignment", "TextTransparency", "TextStrokeTransparency", "TextStrokeColor3", "LineHeight", "RichText", "AutoButtonColor", "Modal" },
	TextBox = { "Text", "TextColor3", "TextSize", "FontFace", "TextScaled", "TextWrapped", "TextXAlignment", "TextYAlignment", "TextTransparency", "TextStrokeTransparency", "TextStrokeColor3", "LineHeight", "RichText", "PlaceholderText", "PlaceholderColor3", "ClearTextOnFocus", "MultiLine", "TextEditable" },
	ImageLabel = { "Image", "ImageColor3", "ImageTransparency", "ScaleType", "SliceScale", "SliceCenter", "TileSize", "ImageRectOffset", "ImageRectSize", "ResampleMode" },
	ImageButton = { "Image", "HoverImage", "PressedImage", "ImageColor3", "ImageTransparency", "ScaleType", "SliceScale", "SliceCenter", "TileSize", "ImageRectOffset", "ImageRectSize", "ResampleMode", "AutoButtonColor" },
	UICorner = { "CornerRadius" },
	UIStroke = { "Enabled", "Color", "Thickness", "Transparency", "ApplyStrokeMode", "LineJoinMode", "ZIndex" },
	UIPadding = { "PaddingLeft", "PaddingRight", "PaddingTop", "PaddingBottom" },
	UIListLayout = { "FillDirection", "Padding", "HorizontalAlignment", "VerticalAlignment", "SortOrder", "Wraps", "ItemLineAlignment" },
	UIGridLayout = { "CellSize", "CellPadding", "FillDirection", "FillDirectionMaxCells", "HorizontalAlignment", "VerticalAlignment", "SortOrder", "StartCorner" },
	UIGradient = { "Color", "Transparency", "Rotation", "Enabled", "Offset" },
	UIScale = { "Scale" },
	CanvasGroup = { "GroupTransparency", "GroupColor3" },
	ScrollingFrame = { "CanvasSize", "CanvasPosition", "ScrollBarThickness", "ScrollingEnabled", "AutomaticCanvasSize", "ScrollingDirection", "ElasticBehavior", "ScrollBarImageColor3", "ScrollBarImageTransparency", "TopImage", "MidImage", "BottomImage", "VerticalScrollBarPosition", "VerticalScrollBarInset", "HorizontalScrollBarInset" },
	-- ViewportFrame (ADR-0054): CurrentCamera tidak terbaca
	-- refleksi Lune (warning property-unreadable jujur); host
	-- memakai Camera descendant pertama sebagai fallback.
	ViewportFrame = { "CurrentCamera", "Ambient", "LightColor", "LightDirection", "ImageColor3", "ImageTransparency" },
	Camera = { "CFrame", "FieldOfView", "CameraType", "Focus" },
	UIAspectRatioConstraint = { "AspectRatio", "AspectType", "DominantAxis" },
	UISizeConstraint = { "MaxSize", "MinSize" },
	UITextSizeConstraint = { "MaxTextSize", "MinTextSize" },
	Frame = { "Style" },
	Script = { "Disabled", "RunContext" },
	LocalScript = { "Disabled" },
	Sound = { "SoundId", "Volume", "Looped", "PlaybackSpeed", "Playing", "TimePosition", "RollOffMode", "RollOffMinDistance", "RollOffMaxDistance", "SoundGroup" },
	SoundGroup = { "Volume" },
	-- Animasi lokal (ADR-0052): AnimationId masuk manifest kind
	-- animation (klip KeyframeSequence JSON lokal); KS authored
	-- diekspor apa adanya. Animator/AnimationController tidak
	-- membawa properti authored.
	Animation = { "AnimationId" },
	KeyframeSequence = { "Loop", "Priority", "AuthoredHipHeight" },
	Keyframe = { "Time" },
	Pose = { "CFrame", "Weight", "EasingStyle", "EasingDirection" },
	KeyframeMarker = { "Value" },
	SoundService = { "AmbientReverb", "DistanceFactor", "DopplerScale", "RolloffScale", "RespectFilteringEnabled" },
	-- Attachment CFrame lokal wajib ikut: PointLight/prompt di
	-- bawahnya berposisi dunia part x offset ini (Dot PR49).
	Attachment = { "CFrame", "Position", "Visible" },
	PointLight = { "Brightness", "Range", "Color", "Shadows", "Enabled" },
	SpotLight = { "Brightness", "Range", "Color", "Shadows", "Angle", "Face", "Enabled" },
	SurfaceLight = { "Brightness", "Range", "Color", "Shadows", "Angle", "Face", "Enabled" },
	-- Efek visual (ADR-0049): semua prop yang dirender host.
	ParticleEmitter = { "Enabled", "Rate", "Lifetime", "Speed", "SpreadAngle", "Acceleration", "Drag", "LockedToPart", "VelocityInheritance", "EmissionDirection", "Shape", "ShapeStyle", "ShapeInOut", "ShapePartial", "Texture", "Color", "Size", "Squash", "Transparency", "Rotation", "RotSpeed", "LightEmission", "LightInfluence", "ZOffset", "TimeScale", "FlipbookLayout", "FlipbookMode", "FlipbookStartRandom", "WindAffectsDrag" },
	Beam = { "Enabled", "Attachment0", "Attachment1", "Width0", "Width1", "CurveSize0", "CurveSize1", "Segments", "Texture", "TextureLength", "TextureSpeed", "TextureMode", "Color", "Transparency", "FaceCamera", "LightEmission", "LightInfluence", "ZOffset", "Brightness" },
	Trail = { "Enabled", "Attachment0", "Attachment1", "Lifetime", "MinLength", "MaxLength", "Texture", "TextureLength", "TextureMode", "Color", "Transparency", "WidthScale", "FaceCamera", "LightEmission", "LightInfluence", "Brightness" },
	-- Preset klasik (ADR-0056): properti authored saja.
	Fire = { "Enabled", "Color", "SecondaryColor", "Heat", "Size", "TimeScale" },
	Smoke = { "Enabled", "Color", "Opacity", "RiseVelocity", "Size", "TimeScale" },
	Sparkles = { "Enabled", "SparkleColor", "TimeScale" },
	BillboardGui = { "Size", "StudsOffset", "MaxDistance", "AlwaysOnTop", "Enabled", "LightInfluence", "ZIndexBehavior", "Active", "Adornee" },
	SurfaceGui = { "Face", "CanvasSize", "AlwaysOnTop", "Enabled", "LightInfluence", "PixelsPerStud", "MaxDistance", "ZIndexBehavior", "Active", "Adornee" },
	-- Constraint physics lokal (ADR-0053): IsA Constraint
	-- membawa Enabled/Visible; properti authored per kelas.
	-- CurrentAngle/CurrentPosition/CurrentLength turunan solver
	-- tidak diekspor. Cap inf (MaxForce/MotorMaxAcceleration)
	-- di-omit encodeValue + host memakai cap 1e12.
	Constraint = { "Enabled" },
	WeldConstraint = { "Part0", "Part1" },
	HingeConstraint = { "Visible", "Attachment0", "Attachment1", "ActuatorType", "AngularSpeed", "LimitsEnabled", "LowerAngle", "UpperAngle", "MotorMaxTorque", "MotorMaxAcceleration", "Restitution", "ServoMaxTorque", "TargetAngle", "AngularResponsiveness", "Radius" },
	SpringConstraint = { "Visible", "Attachment0", "Attachment1", "Coils", "Damping", "FreeLength", "LimitsEnabled", "MaxForce", "MaxLength", "MinLength", "Radius", "Stiffness", "Thickness" },
	RopeConstraint = { "Visible", "Attachment0", "Attachment1", "Length", "Restitution", "Thickness", "WinchEnabled", "WinchForce", "WinchResponsiveness", "WinchSpeed", "WinchTarget" },
	RodConstraint = { "Visible", "Attachment0", "Attachment1", "Length", "LimitAngle0", "LimitAngle1", "LimitsEnabled", "Thickness" },
	BallSocketConstraint = { "Visible", "Attachment0", "Attachment1", "LimitsEnabled", "MaxFrictionTorque", "Radius", "Restitution", "TwistLimitsEnabled", "UpperAngle", "TwistLowerAngle", "TwistUpperAngle" },
	PrismaticConstraint = { "Visible", "Attachment0", "Attachment1", "ActuatorType", "LimitsEnabled", "LowerLimit", "UpperLimit", "MotorMaxForce", "MotorMaxAcceleration", "Restitution", "ServoMaxForce", "Size", "Speed", "TargetPosition" },
	CylindricalConstraint = { "Visible", "Attachment0", "Attachment1", "ActuatorType", "AngularActuatorType", "AngularLimitsEnabled", "AngularRestitution", "AngularSpeed", "InclinationAngle", "LimitsEnabled", "LowerAngle", "LowerLimit", "MotorMaxAngularAcceleration", "MotorMaxForce", "MotorMaxTorque", "MotorMaxAcceleration", "Restitution", "ServoMaxForce", "ServoMaxTorque", "Size", "Speed", "TargetAngle", "TargetPosition", "UpperAngle", "UpperLimit", "AngularResponsiveness" },
	Torque = { "Visible", "Attachment0", "Attachment1", "RelativeTo", "Torque" },
	-- Mover lokal (ADR-0057): legacy BodyMover tanpa Enabled
	-- (parent BasePart, frame dunia); modern IsA Constraint
	-- membawa Enabled dari grup Constraint. Cap inf
	-- MaxVelocity/MaxAngularVelocity di-omit encodeValue +
	-- host memakai cap 1e12.
	BodyVelocity = { "Velocity", "MaxForce", "P" },
	BodyForce = { "Force" },
	BodyGyro = { "CFrame", "MaxTorque", "P", "D" },
	BodyPosition = { "Position", "MaxForce", "P", "D" },
	AlignPosition = { "Visible", "Attachment0", "Attachment1", "Mode", "Position", "MaxForce", "MaxVelocity", "Responsiveness", "RigidityEnabled", "ReactionForceEnabled", "ApplyAtCenterOfMass" },
	AlignOrientation = { "Visible", "Attachment0", "Attachment1", "Mode", "CFrame", "MaxTorque", "MaxAngularVelocity", "Responsiveness", "RigidityEnabled", "ReactionTorqueEnabled", "PrimaryAxisOnly", "AlignType" },
	LinearVelocity = { "Visible", "Attachment0", "Attachment1", "VectorVelocity", "PlaneVelocity", "LineVelocity", "VelocityConstraintMode", "MaxForce", "MaxAxesForce", "MaxPlanarAxesForce", "ForceLimitsEnabled", "ForceLimitMode", "RelativeTo", "LineDirection", "PrimaryTangentAxis", "SecondaryTangentAxis", "ReactionForceEnabled" },
	AngularVelocity = { "Visible", "Attachment0", "Attachment1", "AngularVelocity", "MaxTorque", "RelativeTo", "ReactionTorqueEnabled" },
	-- Pathfinding lokal (ADR-0058): label/biaya/link authored.
	-- EmptyCutoff service tidak terbaca refleksi Lune
	-- (missing default) dan tidak dipakai grid lokal:
	-- tidak diekspor, bukan warning per place.
	PathfindingLink = { "Attachment0", "Attachment1", "Label", "IsBidirectional" },
	PathfindingModifier = { "Label", "PassThrough" },
	Weld = { "Part0", "Part1", "C0", "C1", "Enabled" },
	Motor6D = { "Part0", "Part1", "C0", "C1" },
	-- Value objects (ObjectValue.Value is the Ref case)
	ObjectValue = { "Value" },
	StringValue = { "Value" },
	NumberValue = { "Value" },
	IntValue = { "Value" },
	BoolValue = { "Value" },
	Color3Value = { "Value" },
	Vector3Value = { "Value" },
	CFrameValue = { "Value" },
	BrickColorValue = { "Value" },
}

-- Classes that legitimately carry no exported properties in v1
-- (services, containers, remotes). Anything else without an allowlist
-- entry is reported unknown-class instead of silently passed through.
local KNOWN_CLASSES = {
	DataModel = true, Workspace = true, Lighting = true, ReplicatedStorage = true,
	ServerScriptService = true, ServerStorage = true, StarterGui = true,
	StarterPack = true, StarterPlayer = true, StarterCharacterScripts = true,
	StarterPlayerScripts = true, Players = true, Teams = true, SoundService = true,
	CollectionService = true, TweenService = true, Folder = true, Model = true,
	-- Input slice18 (ADR-0055): service runtime client, tanpa
	-- properti authored yang diekspor.
	UserInputService = true, ContextActionService = true,
	PathfindingService = true, PathfindingLink = true,
	PathfindingModifier = true,
	RemoteEvent = true, RemoteFunction = true, BindableEvent = true,
	BindableFunction = true, ModuleScript = true, Configuration = true,
	Shirt = true, Pants = true, ShirtGraphic = true, BodyColors = true,
	Accessory = true, Tool = true, Backpack = true, PlayerGui = true,
	-- GUI containers handled via GuiObject allowlist:
	Frame = true, ScrollingFrame = true, CanvasGroup = true,
	ViewportFrame = true, WorldModel = true, Camera = true,
	-- cut-list classes get their own warning below, not unknown-class:
	WeldConstraint = true, HingeConstraint = true,
	SpringConstraint = true, RopeConstraint = true,
	RodConstraint = true, BallSocketConstraint = true,
	PrismaticConstraint = true, CylindricalConstraint = true,
	Torque = true, Weld = true, Motor6D = true, Terrain = true,
	BodyVelocity = true, BodyForce = true, BodyGyro = true,
	BodyPosition = true, AlignPosition = true,
	AlignOrientation = true, LinearVelocity = true,
	AngularVelocity = true,
	ParticleEmitter = true, Beam = true, Trail = true, Fire = true,
	Smoke = true, Sparkles = true, Atmosphere = true, Sky = true,
	ColorCorrectionEffect = true, BloomEffect = true, BlurEffect = true,
	DepthOfFieldEffect = true, SunRaysEffect = true,
	MeshPart = true, SpecialMesh = true, Decal = true, Texture = true,
	DataModelMesh = true, BevelMesh = true, BlockMesh = true, CylinderMesh = true,
	Sound = true, SoundGroup = true, Humanoid = true,
	Animator = true, AnimationController = true, AnimationTrack = true, ProximityPrompt = true, ScreenGui = true,
	BillboardGui = true, SurfaceGui = true,
}

-- v1 anti-emulator cut list (PRD §3): instance still exported (with
-- allowlisted props/refs) but flagged so the gap is never silent.
local CUT_LIST = {
	Weld = "constraint physics is cut in v1; refs exported, weld not simulated",
	Motor6D = "constraint/animation joints are cut in v1; refs exported, joint not simulated",
	-- WeldConstraint/Hinge/Spring/Rope/Rod/BallSocket/Prismatic/
	-- Cylindrical/Torque disimulasikan lokal sejak ADR-0053.
	-- Terrain tidak lagi cut (ADR-0047): voxel SmoothGrid didecode
	-- jadi terrainProxy heightfield + air di bawah; aproksimasinya
	-- di-warning per Terrain, bukan diam-diam.
	-- ParticleEmitter/Beam/Trail dirender sejak ADR-0049;
	-- Fire/Smoke/Sparkles preset lokal sejak ADR-0056.
	-- Mover Body*/Align*/LinearVelocity/AngularVelocity
	-- disimulasikan lokal sejak ADR-0057.
	-- PathfindingService/Link/Modifier nav grid lokal
	-- sejak ADR-0058.
}

-- Asset-bearing properties: assetId -> kind. Values that look like
-- asset URIs enter the manifest; empty strings are skipped.
local ASSET_PROPS: { [string]: string } = {
	ShirtTemplate = "image", PantsTemplate = "image", Graphic = "image",
	MeshId = "mesh",
	TextureID = "image",
	TextureId = "image",
	Texture = "image",
	Image = "image", HoverImage = "image",
	PressedImage = "image", TopImage = "image",
	MidImage = "image", BottomImage = "image",
	SoundId = "sound",
	AnimationId = "animation",
	SkyboxBk = "image", SkyboxDn = "image", SkyboxFt = "image",
	SkyboxLf = "image", SkyboxRt = "image", SkyboxUp = "image",
	SunTextureId = "image", MoonTextureId = "image",
}

-- ------------------------------------------------------------- reading
-- .rbxlx XML dengan deklarasi <?xml ...?> di baris pertama ditolak
-- Lune ("Unknown document format", temuan tes Mancing+Kebun T11);
-- strip deklarasi (+ BOM/whitespace awal) sebelum deserialize.
-- File biner .rbxl tidak diawali pola ini, tidak tersentuh.
local function readPlace(path: string)
	local raw = fs.readFile(path)
	local stripped = string.gsub(raw, "^98791", "")
	stripped = string.gsub(stripped, "^%s*<%?xml.-%?>%s*", "", 1)
	return roblox.deserializePlace(stripped)
end
local game = readPlace(inputPath)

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

-- Pass 1: assign stable ids. Children are sorted by (Name, ClassName)
-- with original order as tiebreak so ids do not depend on file order.
local ordered = {} -- {instance, id, parentId} in DFS order
local function assignIds(instance, id: string, parentId)
	idByInstance[instance] = id
	table.insert(ordered, { instance = instance, id = id, parentId = parentId })
	local children = instance:GetChildren()
	local decorated = {}
	for idx, child in children do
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
	-- Every final id is marked used; on collision search suffixes
	-- until unique. Recording only the base id broke siblings named
	-- Part, Part, Part-2 (part, part-2, part-2 duplicate — Dot PR #4
	-- fix loop 1); they now get part, part-2, part-2-2.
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

-- Default instances for non-default comparison (cached per class).
local defaultCache = {}
local function defaultInstance(className: string)
	if defaultCache[className] == nil then
		local ok, inst = pcall(function()
			return roblox.Instance.new(className)
		end)
		defaultCache[className] = if ok then inst else false
	end
	return defaultCache[className] or nil
end

local function readProperty(instance, prop: string)
	local ok, value = pcall(function()
		return instance[prop]
	end)
	return ok, value
end

-- BodyColors *Color (BrickColor) tidak terbaca refleksi Lune
-- (missing default value), sedangkan *Color3 terbaca dan menjadi
-- kanonis: BrickColor diturunkan dari Color3 pasangannya supaya
-- bundle typed tetap bisa dibuka lagi (Dot PR65). Nilai yang
-- hanya BrickColor tanpa Color3 yang cocok akan terlihat berubah
-- di perbandingan round-trip, bukan hilang diam-diam.
local function readPropertyOrDerived(instance, className: string, prop: string)
	local ok, value = readProperty(instance, prop)
	if ok then
		return ok, value
	end
	if className == "BodyColors" and string.match(prop, "Color$") then
		local okColor, color3 = readProperty(instance, prop .. "3")
		if okColor and typeof(color3) == "Color3" then
			return pcall(function()
				return roblox.BrickColor.new(color3)
			end)
		end
	end
	return ok, value
end

local assetsById = {}
local function registerAsset(assetId: string, kind: string, instanceId: string, prop: string)
	if assetId == "" then
		return
	end
	if not (string.match(assetId, "^rbxassetid://") or string.match(assetId, "^rbxasset://") or string.match(assetId, "^https?://")) then
		warn("asset-id-unrecognized", instanceId, prop .. " value '" .. assetId .. "' is not a recognized asset URI; kept in manifest as placeholder")
	end
	local existing = assetsById[assetId]
	if existing == nil then
		assetsById[assetId] = { assetId = assetId, kind = kind }
	elseif existing.kind ~= kind and not existing.conflict then
		existing.conflict = true
		warn("asset-kind-conflict", instanceId, assetId .. " dipakai dengan kind berbeda; diekspor sebagai placeholder")
	end
end

-- Pass 2: encode instances, scripts.
local instancesOut = {}
local scriptsOut = {}

for _, entry in ordered do
	local instance, id = entry.instance, entry.id
	local className = instance.ClassName

	if CUT_LIST[className] then
		warn("unsupported-class", id, className .. ": " .. CUT_LIST[className])
	end

	-- Collect allowlisted properties from every matching group:
	-- exact class first, then IsA groups (BasePart, GuiObject, ...).
	local propNames, seenProp = {}, {}
	local function addProps(list)
		if list then
			for _, p in list do
				if not seenProp[p] then
					seenProp[p] = true
					table.insert(propNames, p)
				end
			end
		end
	end
	addProps(ALLOWLIST[className])
	for group, list in ALLOWLIST do
		if group ~= className then
			local ok, isA = pcall(function()
				return instance:IsA(group)
			end)
			if ok and isA then
				addProps(list)
			end
		end
	end
	table.sort(propNames)

	if #propNames == 0 and not KNOWN_CLASSES[className] then
		warn("unknown-class", id, "class " .. className .. " has no exporter allowlist entry; exported with name/attributes/tags only")
	end

	local default = defaultInstance(className)
	local properties = {}
	local hasProperties = false
	for _, prop in propNames do
		local ok, value = readPropertyOrDerived(instance, className, prop)
		if not ok then
			-- Refleksi Lune 0.11: CollisionFidelity Default tidak dapat
			-- dibaca, tetapi nilai eksplisit non-default tetap terbaca.
			if className == "MeshPart" and prop == "CollisionFidelity" then continue end
			warn("property-unreadable", id, "property " .. prop .. " of " .. className .. " could not be read in Lune; omitted")
			continue
		end
		if ASSET_PROPS[prop] and typeof(value) == "string" then
			registerAsset(value, ASSET_PROPS[prop], id, prop)
		end
		-- Cap inf constraint (ADR-0053) adalah default sah:
		-- omit diam-diam, host memakai cap 1e12. Nilai finite
		-- tetap diekspor normal di bawah.
		if (prop == "MaxForce" or prop == "MotorMaxAcceleration")
			and typeof(value) == "number" and value == math.huge then
			continue
		end
		local encoded, omit = encodeValue(value, id, "property " .. prop)
		if omit then
			continue
		end
		if className == "MeshPart" and prop == "CollisionFidelity" and value == roblox.Enum.CollisionFidelity.Default then continue end
		if not ALWAYS[prop] and default ~= nil then
			local okDefault, defaultValue = readPropertyOrDerived(default, className, prop)
			if okDefault then
				local encodedDefault, omitDefault = encodeValue(defaultValue, id, "default " .. prop, true)
				if not omitDefault and encodeJson(encoded, 0) == encodeJson(encodedDefault, 0) then
					continue -- non-default only
				end
			end
		end
		-- nil values (e.g. Model.PrimaryPart unset, ObjectValue.Value
		-- unset) still matter for Ref-typed props: encodeValue(nil)
		-- returns nil, so store explicit Ref null for known Ref props.
		if encoded == nil and value == nil then
			if prop == "Value" and className == "ObjectValue" or prop == "PrimaryPart" or prop == "Part0" or prop == "Part1" or prop == "Attachment0" or prop == "Attachment1" or prop == "SoundGroup" then
				properties[prop] = { ["$type"] = "Ref", value = NULL }
				hasProperties = true
			end
			continue
		end
		-- FontFace diekspor sebagai Font (Enum legacy) untuk shim.
		properties[if prop == "FontFace" then "Font" else prop] = encoded
		hasProperties = true
	end

	-- Lune reflection cannot read BasePart.Position (missing default)
	-- and Rojo projects that author Position instead of CFrame lose
	-- placement in the .rbxl as Lune sees it. CFrame is exported as
	-- read; flag the unverified placement instead of hiding it.
	local okBase, isBasePart = pcall(function()
		return instance:IsA("BasePart")
	end)
	if okBase and isBasePart then
		local okPos = readProperty(instance, "Position")
		if not okPos then
			warn("cframe-position-unverified", id, "BasePart.Position is unreadable via Lune reflection; exported CFrame is as stored in the .rbxl — author CFrame (not Position) in Rojo projects or placement may be at origin")
		end
	end

	-- Attributes (typed, sorted by JSON writer).
	local attributes = {}
	local hasAttributes = false
	local attrNames = {}
	local rawAttrs = instance:GetAttributes()
	for name in rawAttrs do
		table.insert(attrNames, name)
	end
	table.sort(attrNames)
	for _, name in attrNames do
		local encoded, omit = encodeValue(rawAttrs[name], id, "attribute " .. name)
		if not omit and encoded ~= nil then
			attributes[name] = encoded
			hasAttributes = true
		end
	end

	local tags = instance:GetTags()
	table.sort(tags)

	local out = {
		id = id,
		className = className,
		name = instance.Name,
		parentId = entry.parentId or NULL,
	}
	if hasProperties then
		out.properties = properties
	end
	if hasAttributes then
		out.attributes = attributes
	end
	if #tags > 0 then
		out.tags = arr(tags)
	end
	table.insert(instancesOut, out)

	-- Scripts: source carried verbatim.
	if className == "Script" or className == "LocalScript" or className == "ModuleScript" then
		local okSource, source = readProperty(instance, "Source")
		if not okSource or typeof(source) ~= "string" then
			warn("script-source-unreadable", id, className .. " source could not be read; exported empty source")
			source = ""
		end
		local runContext = if className == "LocalScript"
			then "client"
			elseif className == "ModuleScript" then "module"
			else "server"
		if className == "Script" then
			local okRc, rc = readProperty(instance, "RunContext")
			if okRc and typeof(rc) == "EnumItem" and rc.Name == "Client" then
				runContext = "client"
			end
		end
		table.insert(scriptsOut, { instanceId = id, runContext = runContext, source = source })
	end
end

-- Assets manifest, sorted by assetId; placeholder rules per schema.
local assetIds = {}
for assetId in assetsById do
	table.insert(assetIds, assetId)
end
table.sort(assetIds)
local function validLocalPath(path, kind)
	if typeof(path) ~= "string" or string.sub(path, 1, 2) == "//"
		or string.find(path, "[^%w_./-]") then return false end
	local file = string.match(path, "([^/]+)$")
	if file == nil or not string.find(file, "[%w_-]") then return false end
	for segment in string.gmatch(path, "[^/]+") do
		if segment == ".." then return false end
	end
	local ext = string.lower(string.match(path, "%.(%w+)$") or "")
	if kind == "mesh" then
		return ext == "obj" or ext == "gltf" or ext == "glb"
	end
	if kind == "sound" then
		return ext == "wav" or ext == "mp3" or ext == "ogg"
	end
	if kind == "animation" then
		return ext == "json"
	end
	return true
end
local assetsOut = {}
for _, assetId in assetIds do
	local asset = assetsById[assetId]
	local localPath = assetMap[assetId]
	if not asset.conflict and validLocalPath(localPath, asset.kind) then
		table.insert(assetsOut, { assetId = assetId, kind = asset.kind, placeholder = false, localPath = localPath })
	else
		if localPath ~= nil and not validLocalPath(localPath, asset.kind) then
			warn("asset-map-invalid", nil, "asset map entry for " .. assetId .. " is not an allowed localPath; exported as placeholder")
		end
		table.insert(assetsOut, { assetId = assetId, kind = asset.kind, placeholder = true })
	end
end
for assetId in assetMap do
	if assetsById[assetId] == nil then
		warn("asset-map-unused", nil, "asset map entry " .. tostring(assetId) .. " matches no exported asset")
	end
end

-- Terrain (ADR-0047): decode voxel SmoothGrid menjadi
-- terrainProxy heightfield. Lune tidak punya ReadVoxels/FillBlock,
-- tapi properti SmoothGrid (BinaryString) terbaca sebagai string.
-- Format blob (terverifikasi terhadap place Desa asli + catatan
-- publik rbx-dom/Rook, lihat ADR-0047): byte versi 1, byte log2
-- ukuran chunk (5 = 32 sel), lalu per chunk: delta posisi chunk
-- dari chunk sebelumnya sebagai tiga int32 big-endian yang
-- byte-nya ter-interleave, lalu 32^3 sel urut X tercepat, Z, Y
-- terlambat dalam run RLE. Lead byte run: [count-present 0x80]
-- [occupancy-present 0x40][indeks material 6 bit]. Occupancy byte
-- b berarti sel terisi (b+1)/256; tanpa byte = penuh (255). Count
-- byte n>0 berarti run n+1 sel; count byte 0 berarti SATU sel
-- yang diikuti byte occupancy air shoreline. Voxel sel (x,y,z)
-- menempati stud 4x..4x+4 dst. Indeks material 0=Air, 1=Water,
-- 2..22 material terrain Enum.Material (tabel di bawah).
local TERRAIN_MATERIALS = {
	[0] = "Air", "Water", "Grass", "Slate", "Concrete", "Brick",
	"Sand", "WoodPlanks", "Rock", "Glacier", "Snow", "Sandstone",
	"Mud", "Basalt", "Ground", "CrackedLava", "Asphalt",
	"Cobblestone", "Ice", "LeafyGrass", "Salt", "Limestone",
	"Pavement",
}
-- Cap grid keluaran per sumbu: terrain lebih lebar di-agregasi
-- per blok factor x factor kolom (degradasi kualitas, bentuk
-- makro tetap; renderer sendiri meng-cap 192 segmen).
local TERRAIN_MAX_GRID_AXIS = 256
local TERRAIN_MAX_CHUNKS = 8192
-- Cap sel non-air + lebar bbox kolom: blob hostile/rusak tidak
-- boleh membuat exporter mengalokasi grid tak terbatas.
local TERRAIN_MAX_CELLS = 8000000
local TERRAIN_MAX_BBOX_AXIS = 8192

-- Decode satu blob -> terrainProxy table atau nil + alasan.
-- Kolom (x,z) direduksi jadi permukaan solid teratas (heights),
-- material sel teratas itu, dan permukaan air teratas bila air
-- berada di atas solid (materials="Water", heights=dasar/bed,
-- waterHeights=permukaan air). Gua/overhang di bawah permukaan
-- hilang dalam reduksi heightfield — dihitung + di-warning.
local function decodeTerrainProxy(grid: string)
	if #grid == 0 then
		return nil, "empty"
	end
	if #grid < 2 or string.byte(grid, 1) ~= 1 or string.byte(grid, 2) ~= 5 then
		return nil, string.format(
			"unsupported SmoothGrid header %s (want version 1, chunk log2 5)",
			if #grid >= 2
				then string.format("%d/%d", string.byte(grid, 1), string.byte(grid, 2))
				else "truncated")
	end
	local columns = {} -- columns[x][z] = {solidY, solidMat, waterY, bedY}
	local minCellX, maxCellX, minCellZ, maxCellZ
	local cellCount, chunkCount, unknownMats, buriedCells = 0, 0, 0, 0
	local offset = 3 -- 1-based: byte berikutnya sesudah header
	local chunkX, chunkY, chunkZ = 0, 0, 0
	local function byteAt(pos: number): number
		local b = string.byte(grid, pos)
		if b == nil then
			error("SmoothGrid truncated at byte " .. pos)
		end
		return b
	end
	while offset <= #grid do
		chunkCount += 1
		if chunkCount > TERRAIN_MAX_CHUNKS then
			error("SmoothGrid chunk count exceeds cap " .. TERRAIN_MAX_CHUNKS)
		end
		-- Tiga int32 BE ter-interleave: sumbu c memakai byte
		-- c, c+3, c+6, c+9 dari blok 12 byte.
		local deltas = {}
		for c = 0, 2 do
			local v = ((byteAt(offset + c) * 256 + byteAt(offset + 3 + c)) * 256
				+ byteAt(offset + 6 + c)) * 256 + byteAt(offset + 9 + c)
			if v >= 2147483648 then
				v -= 4294967296
			end
			deltas[c + 1] = v
		end
		offset += 12
		chunkX += deltas[1]
		chunkY += deltas[2]
		chunkZ += deltas[3]
		local consumed = 0
		while consumed < 32768 do
			local lead = byteAt(offset)
			offset += 1
			local matIndex = lead % 64
			local occupancy = 255
			if math.floor(lead / 64) % 2 == 1 then
				occupancy = byteAt(offset)
				offset += 1
			end
			local count = 1
			local shoreWater = nil
			if lead >= 128 then
				local n = byteAt(offset)
				offset += 1
				if n == 0 then
					-- Satu sel + byte occupancy air shoreline.
					shoreWater = byteAt(offset)
					offset += 1
				else
					count = n + 1
				end
			end
			if consumed + count > 32768 then
				error(string.format(
					"SmoothGrid run overruns chunk (%d,%d,%d) at cell %d",
					chunkX, chunkY, chunkZ, consumed))
			end
			if matIndex ~= 0 then
				local matName = TERRAIN_MATERIALS[matIndex]
				if matName == nil then
					-- Slot material kustom di luar tabel baku:
					-- bentuk dipertahankan sebagai Ground, dihitung
					-- untuk warning (tidak ditebak diam-diam).
					matName = "Ground"
					unknownMats += count
				end
				cellCount += count
				if cellCount > TERRAIN_MAX_CELLS then
					error("SmoothGrid cell count exceeds cap " .. TERRAIN_MAX_CELLS)
				end
				for i = 0, count - 1 do
					local index = consumed + i
					local cellX = chunkX * 32 + index % 32
					local cellZ = chunkZ * 32 + math.floor(index / 32) % 32
					local cellY = chunkY * 32 + math.floor(index / 1024)
					local surfaceY = cellY * 4 + (occupancy + 1) / 256 * 4
					local byX = columns[cellX]
					if byX == nil then
						byX = {}
						columns[cellX] = byX
					end
					local col = byX[cellZ]
					if col == nil then
						col = {}
						byX[cellZ] = col
						if minCellX == nil or cellX < minCellX then minCellX = cellX end
						if maxCellX == nil or cellX > maxCellX then maxCellX = cellX end
						if minCellZ == nil or cellZ < minCellZ then minCellZ = cellZ end
						if maxCellZ == nil or cellZ > maxCellZ then maxCellZ = cellZ end
					end
					if matName == "Water" then
						if col.waterY == nil or surfaceY > col.waterY then
							col.waterY = surfaceY
						end
						local bottomY = cellY * 4
						if col.waterBottomY == nil or bottomY < col.waterBottomY then
							col.waterBottomY = bottomY
						end
					else
						if col.solidY == nil or surfaceY > col.solidY then
							if col.solidY ~= nil then
								buriedCells += 1
							end
							col.solidY = surfaceY
							col.solidMat = matName
						else
							buriedCells += 1
						end
						-- Air shoreline di sel solid yang sama:
						-- permukaan air kira-kira setinggi fraksi
						-- occupancy air sel itu (aproksimasi ADR-0047).
						if shoreWater ~= nil then
							local shoreY = cellY * 4 + (shoreWater + 1) / 256 * 4
							if col.waterY == nil or shoreY > col.waterY then
								col.waterY = shoreY
							end
						end
					end
				end
			end
			consumed += count
		end
	end
	if cellCount == 0 or minCellX == nil then
		return nil, "empty"
	end
	local nx = maxCellX - minCellX + 1
	local nz = maxCellZ - minCellZ + 1
	if nx > TERRAIN_MAX_BBOX_AXIS or nz > TERRAIN_MAX_BBOX_AXIS then
		error(string.format(
			"SmoothGrid bbox %dx%d columns exceeds cap %d",
			nx, nz, TERRAIN_MAX_BBOX_AXIS))
	end
	local factor = math.max(1, math.ceil(math.max(nx, nz) / TERRAIN_MAX_GRID_AXIS))
	local outNx = math.ceil(nx / factor)
	local outNz = math.ceil(nz / factor)
	-- Tinggi minimum global untuk kolom kosong di dalam bbox
	-- (material "Air": renderer menggambar dasar gelap, collision
	-- tidak memberi support di sana).
	local minHeight = math.huge
	for _, byX in columns do
		for _, col in byX do
			local h = col.solidY or col.waterBottomY or col.waterY
			if h ~= nil and h < minHeight then
				minHeight = h
			end
		end
	end
	local heights, materials, waterHeights, solidMask = {}, {}, {}, {}
	local anyNonSolid = false
	local anyWater, emptyCols, waterCols = false, 0, 0
	local maxHeight = -math.huge
	for gz = 0, outNz - 1 do
		local hRow, mRow, wRow, sRow = {}, {}, {}, {}
		for gx = 0, outNx - 1 do
			-- Representatif blok: kolom permukaan tertinggi
			-- (max solid/air), supaya puncak + air tidak hilang
			-- saat agregasi.
			local best = nil
			local bestSurface = -math.huge
			-- Support solid blok dipisah dari representatif visual:
			-- blok campuran Grass + Water-over-void tidak boleh
			-- kehilangan daratan nyata dari collision (Sol loop2).
			local bestSolidY = nil
			for bz = 0, factor - 1 do
				for bx = 0, factor - 1 do
					local byX = columns[minCellX + gx * factor + bx]
					local col = if byX then byX[minCellZ + gz * factor + bz] else nil
					if col then
						local surface = math.max(col.solidY or -math.huge, col.waterY or -math.huge)
						if surface > bestSurface then
							bestSurface = surface
							best = col
						end
						if col.solidY ~= nil
							and (bestSolidY == nil or col.solidY > bestSolidY) then
							bestSolidY = col.solidY
						end
					end
				end
			end
			if best == nil then
				emptyCols += 1
				anyNonSolid = true
				table.insert(hRow, minHeight)
				table.insert(mRow, "Air")
				table.insert(wRow, minHeight)
				table.insert(sRow, false)
			elseif best.waterY ~= nil and (best.solidY == nil or best.waterY > best.solidY) then
				anyWater = true
				waterCols += 1
				-- heights = solid tertinggi blok (bed nyata);
				-- tanpa solid sama sekali heights hanya dasar
				-- mesh dan solidMask=false (air menggantung).
				local bed = bestSolidY or best.waterBottomY or best.waterY
				table.insert(hRow, bed)
				table.insert(mRow, "Water")
				table.insert(wRow, best.waterY)
				table.insert(sRow, bestSolidY ~= nil)
				if bestSolidY == nil then anyNonSolid = true end
				if best.waterY > maxHeight then maxHeight = best.waterY end
			else
				table.insert(hRow, best.solidY)
				table.insert(mRow, best.solidMat)
				table.insert(wRow, best.solidY)
				table.insert(sRow, true)
				if best.solidY > maxHeight then maxHeight = best.solidY end
			end
		end
		table.insert(heights, arr(hRow))
		table.insert(materials, arr(mRow))
		table.insert(waterHeights, arr(wRow))
		table.insert(solidMask, arr(sRow))
	end
	-- Grid satu kolom/baris diduplikasi tepinya supaya bidang
	-- renderer punya lebar (bounds min<max) tanpa tebing palsu.
	local cellSize = 4 * factor
	local minStudX = (minCellX + (factor - 1) / 2) * 4 + 2
	local minStudZ = (minCellZ + (factor - 1) / 2) * 4 + 2
	-- Duplikasi tepi hanya untuk lebar mesh renderer; kolom
	-- duplikat solidMask=false supaya footprint collision tidak
	-- melebar keluar voxel asli (review Sol slice10).
	if outNx == 1 then
		anyNonSolid = true
		for i, row in heights do
			local items = row[ARRAY_ITEMS]
			heights[i] = arr({ items[1], items[1] })
			local mItems = materials[i][ARRAY_ITEMS]
			materials[i] = arr({ mItems[1], mItems[1] })
			local wItems = waterHeights[i][ARRAY_ITEMS]
			waterHeights[i] = arr({ wItems[1], wItems[1] })
			local sItems = solidMask[i][ARRAY_ITEMS]
			solidMask[i] = arr({ sItems[1], false })
		end
		outNx = 2
	end
	if outNz == 1 then
		anyNonSolid = true
		table.insert(heights, heights[1])
		table.insert(materials, materials[1])
		table.insert(waterHeights, waterHeights[1])
		local dupRow = {}
		for _ in solidMask[1][ARRAY_ITEMS] do
			table.insert(dupRow, false)
		end
		table.insert(solidMask, arr(dupRow))
		outNz = 2
	end
	local proxy = {
		cellSize = cellSize,
		bounds = {
			min = arr({ minStudX, minHeight, minStudZ }),
			max = arr({
				minStudX + (outNx - 1) * cellSize,
				maxHeight,
				minStudZ + (outNz - 1) * cellSize,
			}),
		},
		heights = arr(heights),
		materials = arr(materials),
	}
	if anyWater then
		proxy.waterHeights = arr(waterHeights)
	end
	if anyNonSolid then
		proxy.solidMask = arr(solidMask)
	end
	return proxy, {
		cells = cellCount,
		chunks = chunkCount,
		columns = outNx * outNz,
		waterColumns = waterCols,
		emptyColumns = emptyCols,
		buriedCells = buriedCells,
		unknownMaterials = unknownMats,
		factor = factor,
	}
end

local terrainProxy = nil
local terrainSeen = false
for _, entry in ordered do
	if entry.instance.ClassName ~= "Terrain" then
		continue
	end
	if terrainSeen then
		warn("terrain-ignored", entry.id,
			"Terrain tambahan diabaikan; hanya Terrain pertama yang didecode ke terrainProxy")
		continue
	end
	terrainSeen = true
	local okGrid, grid = readProperty(entry.instance, "SmoothGrid")
	if not okGrid or typeof(grid) ~= "string" then
		warn("terrain-decode-failed", entry.id,
			"SmoothGrid tidak terbaca di Lune; terrainProxy kosong")
		continue
	end
	local ok, proxy, info = pcall(decodeTerrainProxy, grid)
	if not ok then
		warn("terrain-decode-failed", entry.id,
			"SmoothGrid gagal didecode (" .. tostring(proxy) .. "); terrainProxy kosong")
	elseif proxy == nil and info == "empty" then
		warn("terrain-empty", entry.id,
			"Terrain tanpa voxel SmoothGrid; terrainProxy kosong, tidak ada bidang palsu")
	elseif proxy == nil then
		warn("terrain-decode-failed", entry.id,
			"SmoothGrid tidak bisa didecode (" .. tostring(info)
				.. "); terrainProxy kosong")
	else
		terrainProxy = proxy
		warn("terrain-heightfield", entry.id, string.format(
			"SmoothGrid didecode ke heightfield: %d sel voxel, %d chunk, "
				.. "grid %d kolom (%d air, %d kosong), faktor agregasi %d; "
				.. "%d sel di bawah permukaan (gua/overhang) tidak terwakili, "
				.. "%d sel material tak dikenal dipetakan Ground",
			info.cells, info.chunks, info.columns, info.waterColumns,
			info.emptyColumns, info.factor, info.buriedCells,
			info.unknownMaterials))
	end
end

-- Sort warnings deterministically: code, instanceId, detail.
table.sort(warnings, function(a, b)
	if a.code ~= b.code then
		return a.code < b.code
	end
	local ai = if typeof(a.instanceId) == "string" then a.instanceId else ""
		local bi = if typeof(b.instanceId) == "string" then b.instanceId else ""
	if ai ~= bi then
		return ai < bi
	end
	return a.detail < b.detail
end)
local warningsOut = {}
for _, w in warnings do
	table.insert(warningsOut, w)
end

local bundle = {
	schemaVersion = 1,
	meta = {
		gameName = gameName or string.gsub(string.match(inputPath, "([^/\\]+)$") or inputPath, "%.rbxlx?$", ""),
		exportedAt = if deterministic then DETERMINISTIC_EXPORTED_AT else os.date("!%Y-%m-%dT%H:%M:%SZ"),
		exporterVersion = EXPORTER_VERSION,
		sourceRbxl = string.match(inputPath, "([^/\\]+)$") or inputPath,
	},
	instances = arr(instancesOut),
	scripts = arr(scriptsOut),
	assets = arr(assetsOut),
	-- Heightfield hasil decode SmoothGrid (ADR-0047), atau null
	-- eksplisit bila tidak ada Terrain/voxel/decode gagal.
	terrainProxy = terrainProxy or NULL,
	warnings = arr(warningsOut),
}

-- ------------------------------------------------ semantic validation
-- The exporter refuses to write a bundle that fails semantic checks
-- (TASKS T03). The TS validator (src/bundle/validateBundle.ts) checks
-- the same rules independently in CI.
local function semanticCheck()
	local byId = {}
	for _, inst in instancesOut do
		if byId[inst.id] then
			error("semantic: duplicate instance id '" .. inst.id .. "'")
		end
		byId[inst.id] = inst
	end
	for _, inst in instancesOut do
		if typeof(inst.parentId) == "string" and byId[inst.parentId] == nil then
			error("semantic: instance '" .. inst.id .. "' has dangling parentId '" .. inst.parentId .. "'")
		end
		-- cycle walk (covers self-parent)
		local seen, cursor = {}, inst
		while cursor ~= nil do
			if seen[cursor.id] then
				error("semantic: parent cycle detected at instance '" .. cursor.id .. "'")
			end
			seen[cursor.id] = true
			cursor = if typeof(cursor.parentId) == "string" then byId[cursor.parentId] else nil
		end
		local function checkRefs(map, where)
			if map then
				for key, value in map do
					if typeof(value) == "table" and value["$type"] == "Ref" and typeof(value.value) == "string" and byId[value.value] == nil then
						error("semantic: " .. where .. " '" .. key .. "' of instance '" .. inst.id .. "' references missing instance '" .. value.value .. "'")
					end
				end
			end
		end
		checkRefs(inst.properties, "property")
		checkRefs(inst.attributes, "attribute")
	end
	for _, script in scriptsOut do
		if byId[script.instanceId] == nil then
			error("semantic: scripts[].instanceId '" .. script.instanceId .. "' has no target instance")
		end
	end
	for _, asset in assetsOut do
		if asset.placeholder == false and (asset.localPath == nil or asset.localPath == "") then
			error("semantic: asset '" .. asset.assetId .. "' placeholder=false requires localPath")
		end
		if asset.placeholder == true and asset.localPath ~= nil then
			error("semantic: asset '" .. asset.assetId .. "' placeholder=true must not carry localPath")
		end
	end
end
semanticCheck()

fs.writeFile(outputPath, encodeJson(bundle, 0) .. "\n")
print(string.format(
	"exported %s -> %s: %d instances, %d scripts, %d assets, %d warnings%s",
	inputPath,
	outputPath,
	#instancesOut,
	#scriptsOut,
	#assetsOut,
	#warningsOut,
	if deterministic then " (deterministic)" else ""
))
