-- datamodel.luau — T07 DataModel/Instance/require murni Luau (ADR-0007).
--
-- Satu chunk ini = satu konteks (server ATAU client). TS
-- (src/luau/DataModel.ts) meng-generate chunk per konteks: literal
-- bundle saja. Source ModuleScript/Script dikompilasi host PER-SCRIPT
-- sebagai chunk terpisah lalu diregistrasi lewat dispatch
-- "registerScriptFn" (T11): syntax error satu script (mis.
-- dh-awanserver Desa) tercatat Output/telemetry dan tidak membunuh
-- DataModel maupun script lain. Tiap invokasi dapat local
-- script/game/require sendiri.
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
-- Bundle tidak disematkan sebagai literal tabel di chunk ini:
-- literal multi-MB bundle asli membuat compile bootstrap
-- kehabisan memori WASM di browser (dispatch sesudahnya
-- "memory access out of bounds", controller tidak step).
-- Host menyerahkan JSON lewat __hostBundleJson, di-decode
-- sesudah jsonDecode terdefinisi di bawah.
local BUNDLE = nil
-- V9: ukuran viewport GUI host sebenarnya (px CSS view player),
-- disematkan TS saat bootstrap dan diperbarui dispatch
-- setGuiViewport saat resize. AbsoluteSize/AbsolutePosition dan
-- Camera.ViewportSize membaca nilai ini — bukan asumsi 1280x720
-- lama yang membuat layout offset-pixel Desa (MAIN) keluar layar
-- pada view 960x526.
local GUI_VIEWPORT = {
	x = __RBXL_GUI_VIEWPORT_W__,
	y = __RBXL_GUI_VIEWPORT_H__,
}

local SignalClass = Signal
local SchedulerLib = Scheduler

local function failTier3(api, detail)
	__telemetry(3, api, detail)
	error(`[Tier3] {api}: {detail}`, 3)
end

-- Tier 2 (T11): stub kosmetik tercatat telemetry + return netral,
-- tidak pernah error. Log sekali per kunci supaya stub yang
-- dipanggil tiap frame (Sound:Play, Emit) tidak membanjiri panel.
local tier2Logged = {}
local function logTier2Once(key, api, detail)
	if tier2Logged[key] then return end
	tier2Logged[key] = true
	__telemetry(2, api, detail)
end

-- Hierarki class (subset; class tak dikenal = turunan Instance) -----

local CLASS_PARENT = {
	BasePart = "Instance",
	Part = "BasePart",
	MeshPart = "BasePart",
	DataModelMesh = "Instance",
	BevelMesh = "DataModelMesh",
	SpecialMesh = "DataModelMesh",
	BlockMesh = "BevelMesh",
	CylinderMesh = "BevelMesh",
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
	-- GUI advanced (ADR-0054): WorldModel = wadah scene
	-- ViewportFrame; IsA Model seperti Roblox.
	WorldModel = "Model",
	Folder = "Instance",
	Configuration = "Instance",
	Tool = "Instance",
	Accessory = "Instance",
	Clothing = "Instance", Shirt = "Clothing", Pants = "Clothing",
	ShirtGraphic = "Instance", BodyColors = "Instance",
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
	BindableEvent = "Instance",
	BindableFunction = "Instance",
	Beam = "Instance",
	ParticleEmitter = "Instance",
	Trail = "Instance",
	Fire = "Instance",
	Smoke = "Instance",
	Sparkles = "Instance",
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
	CanvasGroup = "GuiObject",
	TextLabel = "GuiObject",
	GuiButton = "GuiObject",
	TextButton = "GuiButton",
	TextBox = "GuiObject",
	ImageLabel = "GuiObject",
	ImageButton = "GuiButton",
	ScrollingFrame = "GuiObject",
	ViewportFrame = "GuiObject",
	UICorner = "Instance",
	UIGradient = "Instance",
	UIScale = "Instance",
	UIFlexItem = "Instance",
	UIStroke = "Instance",
	UIPadding = "Instance",
	UIGridStyleLayout = "Instance",
	UIListLayout = "UIGridStyleLayout",
	UIGridLayout = "UIGridStyleLayout",
	UITableLayout = "UIGridStyleLayout",
	UIPageLayout = "UIGridStyleLayout",
	UIAspectRatioConstraint = "Instance",
	UISizeConstraint = "Instance",
	UITextSizeConstraint = "Instance",
	Sound = "Instance",
	SoundGroup = "Instance",
	Animation = "Instance",
	Animator = "Instance",
	AnimationController = "Instance",
	AnimationClip = "Instance",
	KeyframeSequence = "AnimationClip",
	Keyframe = "Instance",
	Pose = "Instance",
	KeyframeMarker = "Instance",
	AnimationTrack = "Instance",
	PointLight = "Instance",
	SpotLight = "Instance",
	SurfaceLight = "Instance",
	Constraint = "Instance",
	WeldConstraint = "Constraint",
	HingeConstraint = "Constraint",
	SpringConstraint = "Constraint",
	RopeConstraint = "Constraint",
	RodConstraint = "Constraint",
	BallSocketConstraint = "Constraint",
	PrismaticConstraint = "Constraint",
	CylindricalConstraint = "Constraint",
	Torque = "Constraint",
	-- Mover lokal (ADR-0057): legacy BodyMover + Constraint modern.
	BodyMover = "Instance",
	BodyVelocity = "BodyMover",
	BodyForce = "BodyMover",
	BodyGyro = "BodyMover",
	BodyPosition = "BodyMover",
	AlignPosition = "Constraint",
	AlignOrientation = "Constraint",
	LinearVelocity = "Constraint",
	AngularVelocity = "Constraint",
	Weld = "Instance",
	Motor6D = "Instance",
	Team = "Instance",
	DataModel = "Instance",
	Players = "Instance",
	Lighting = "Instance",
	Sky = "Instance",
	Atmosphere = "Instance",
	PostEffect = "Instance",
	ColorCorrectionEffect = "PostEffect",
	BloomEffect = "PostEffect",
	BlurEffect = "PostEffect",
	DepthOfFieldEffect = "PostEffect",
	SunRaysEffect = "PostEffect",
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
	DataStoreService = "Instance",
	HttpService = "Instance",
	ContentProvider = "Instance",
	UserInputService = "Instance",
	ContextActionService = "Instance",
	-- Pathfinding lokal (ADR-0058).
	PathfindingService = "Instance",
	PathfindingLink = "Instance",
	PathfindingModifier = "Instance",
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
	"MeshPart", "SpecialMesh", "BlockMesh", "CylinderMesh",
	"Seat", "Model", "Folder", "Configuration", "Tool", "Humanoid",
	"Camera", "Attachment", "Decal", "Texture",
	"Shirt", "Pants", "ShirtGraphic", "BodyColors", "Accessory", "Script", "LocalScript",
	"ModuleScript", "RemoteEvent", "RemoteFunction", "ProximityPrompt",
	"BindableEvent", "BindableFunction", "Beam", "ParticleEmitter", "Trail",
	"Fire", "Smoke", "Sparkles",
	"CanvasGroup", "UIGradient", "UIScale",
	"IntValue", "NumberValue", "StringValue", "BoolValue", "ObjectValue",
	"Color3Value", "Vector3Value", "CFrameValue", "BrickColorValue",
	"ScreenGui", "BillboardGui", "SurfaceGui", "Frame", "TextLabel",
	"TextButton", "TextBox", "ImageLabel", "ImageButton",
	"ScrollingFrame", "ViewportFrame", "WorldModel",
	"UICorner", "UIStroke",
	"UIPadding", "UIListLayout", "UIGridLayout", "UITableLayout", "UIPageLayout",
	"UIAspectRatioConstraint", "UIFlexItem",
	"UISizeConstraint", "UITextSizeConstraint", "Sound", "SoundGroup",
	"Animation", "Animator", "AnimationController", "KeyframeSequence",
	"Keyframe", "Pose", "KeyframeMarker", "PointLight",
	"SpotLight", "SurfaceLight", "WeldConstraint", "HingeConstraint",
	"SpringConstraint", "RopeConstraint",
	"RodConstraint", "BallSocketConstraint", "PrismaticConstraint",
	"CylindricalConstraint", "Torque", "Weld", "Motor6D",
	"BodyVelocity", "BodyForce", "BodyGyro", "BodyPosition",
	"AlignPosition", "AlignOrientation",
	"LinearVelocity", "AngularVelocity",
	"PathfindingLink", "PathfindingModifier",
	"Team", "Sky", "Atmosphere", "ColorCorrectionEffect",
	"BloomEffect", "BlurEffect", "DepthOfFieldEffect", "SunRaysEffect",
} do
	CREATABLE[name] = true
end

-- Service dasar T07. GetService di luar daftar = Tier 3.
local SERVICES = {
	"Workspace", "Players", "ReplicatedStorage", "ServerScriptService",
	"ServerStorage", "StarterGui", "StarterPlayer", "StarterPack",
	"Lighting", "CollectionService", "TweenService", "RunService",
	"SoundService",
	-- T11 (audit script Desa gate26): DataStore mock in-memory,
	-- HttpService JSON, ContentProvider stub, UserInputService
	-- sinyal+props (wiring input host = main/coordinator).
	"DataStoreService", "HttpService", "ContentProvider",
	"UserInputService",
	-- Slice18 (ADR-0055): binding aksi kontekstual client.
	"ContextActionService",
	-- Slice21 (ADR-0058): nav grid lokal deterministik.
	"PathfindingService",
	-- Gate71 Desa HUD: GuiService:GetGuiInset (host GUI origin
	-- sudah di bawah topbar host, inset Luau = 0 jujur).
	"GuiService",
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
-- Cache EnumType menumpang enumCache.types: chunk ini di batas
-- local Luau (200), local baru harus menukar satu local lama.
local enumCache = { types = {} }
-- Pathfinding lokal (ADR-0058): satu local forward (method
-- Path + service memakainya), implementasi diisi blok do
-- sesudah attachmentWorldCFrame.
local pathApi = { watch = {}, lastCheck = 0, blockedCursor = 1 }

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
	MeshType = { Head = 0, Torso = 1, Wedge = 2, Sphere = 3, Cylinder = 4, FileMesh = 5,
		Brick = 6, Prism = 7, Pyramid = 8, ParallelRamp = 9, RightAngleRamp = 10, CornerWedge = 11 },
	CollisionFidelity = { Default = 0, Hull = 1, Box = 2, PreciseConvexDecomposition = 3, Tunable = 4 },
	RenderFidelity = { Automatic = 0, Precise = 1, Performance = 2 },
	-- Enum audio (ADR-0051; nilai terverifikasi Lune Instance.new).
	RollOffMode = { Inverse = 0, Linear = 1, LinearSquare = 2, InverseTapered = 3 },
	ReverbType = { NoReverb = 0, GenericReverb = 1, PaddedCell = 2,
		Room = 3, Bathroom = 4, LivingRoom = 5, StoneRoom = 6,
		Auditorium = 7, ConcertHall = 8, Cave = 9, Arena = 10,
		Hangar = 11, CarpettedHallway = 12, Hallway = 13,
		StoneCorridor = 14, Alley = 15, Forest = 16, City = 17,
		Mountains = 18, Quarry = 19, Plain = 20, ParkingLot = 21,
		SewerPipe = 22, UnderWater = 23 },
	-- Nilai KeyCode terverifikasi Lune (ADR-0055); Unknown =
	-- alias kompatibilitas lama untuk None (0), bukan item
	-- refleksi Lune saat ini.
	KeyCode = { A = 97, B = 98, C = 99, D = 100, E = 101, F = 102,
		G = 103, H = 104, I = 105, J = 106, K = 107, L = 108, M = 109,
		N = 110, O = 111, P = 112, Q = 113, R = 114, S = 115, T = 116,
		U = 117, V = 118, W = 119, X = 120, Y = 121, Z = 122,
		Space = 32, LeftShift = 304, RightShift = 303,
		LeftControl = 306, RightControl = 305, LeftAlt = 308,
		RightAlt = 307, LeftSuper = 311, RightSuper = 312,
		Tab = 9, Return = 13, Escape = 27, Backspace = 8,
		Up = 273, Down = 274, Left = 276, Right = 275,
		One = 49, Two = 50, Three = 51, Four = 52, Five = 53,
		Six = 54, Seven = 55, Eight = 56, Nine = 57, Zero = 48,
		F1 = 282, F2 = 283, F3 = 284, F4 = 285, F5 = 286, F6 = 287,
		F7 = 288, F8 = 289, F9 = 290, F10 = 291, F11 = 292, F12 = 293,
		Minus = 45, Equals = 61, LeftBracket = 91, RightBracket = 93,
		BackSlash = 92, Semicolon = 59, Quote = 39, Comma = 44,
		Period = 46, Slash = 47, Backquote = 96,
		Insert = 277, Delete = 127, Home = 278, End = 279,
		PageUp = 280, PageDown = 281, CapsLock = 301,
		NumLock = 300, ScrollLock = 302, Pause = 19, Print = 316,
		Menu = 319, KeypadZero = 256, KeypadOne = 257,
		KeypadTwo = 258, KeypadThree = 259, KeypadFour = 260,
		KeypadFive = 261, KeypadSix = 262, KeypadSeven = 263,
		KeypadEight = 264, KeypadNine = 265, KeypadPeriod = 266,
		KeypadDivide = 267, KeypadMultiply = 268,
		KeypadMinus = 269, KeypadPlus = 270, KeypadEnter = 271,
		KeypadEquals = 272, None = 0, Unknown = 0,
		ButtonX = 1000, ButtonY = 1001, ButtonA = 1002,
		ButtonB = 1003, ButtonR1 = 1004, ButtonL1 = 1005,
		ButtonR2 = 1006, ButtonL2 = 1007, ButtonR3 = 1008,
		ButtonL3 = 1009, ButtonStart = 1010, ButtonSelect = 1011,
		DPadLeft = 1012, DPadRight = 1013, DPadUp = 1014,
		DPadDown = 1015, Thumbstick1 = 1016, Thumbstick2 = 1017 },
	UserInputState = { Begin = 0, Change = 1, End = 2, Cancel = 3,
		None = 4 },
	EasingStyle = { Linear = 0, Sine = 1, Back = 2, Quad = 3, Quart = 4,
		Quint = 5, Bounce = 6, Elastic = 7, Exponential = 8, Circular = 9, Cubic = 10 },
	EasingDirection = { In = 0, Out = 1, InOut = 2 },
	PlaybackState = { Begin = 0, Delayed = 1, Playing = 2, Paused = 3,
		Completed = 4, Cancelled = 5 },
	AccessoryType = { Unknown = 0, Hat = 1, Hair = 2, Face = 3, Neck = 4, Shoulder = 5, Front = 6, Back = 7, Waist = 8 },
	NormalId = { Right = 0, Top = 1, Back = 2, Left = 3, Bottom = 4, Front = 5 },
	HumanoidRigType = { R6 = 0, R15 = 1 },
	CameraType = { Fixed = 0, Attach = 1, Watch = 2, Track = 3, Follow = 4,
		Custom = 5, Scriptable = 6, Orbital = 7 },
	-- Nilai Enum.Font terverifikasi Lune (slice44);
	-- Montserrat alias legacy repo (bukan item resmi).
	Font = { Legacy = 0, Arial = 1, ArialBold = 2, SourceSans = 3,
		SourceSansBold = 4, SourceSansLight = 5,
		SourceSansItalic = 6, Code = 10, SourceSansSemibold = 16,
		Gotham = 17, GothamMedium = 18, GothamBold = 19,
		GothamBlack = 20, FredokaOne = 26, Nunito = 35,
		Montserrat = 37, BuilderSans = 46, BuilderSansMedium = 47,
		BuilderSansBold = 48, BuilderSansExtraBold = 49,
		Arimo = 50, ArimoBold = 51, Unknown = 100 },
	-- FontFace modern (slice44): bobot = nilai CSS/Roblox
	-- 100..900, style Normal/Italic (docs Font datatype).
	FontWeight = { Thin = 100, ExtraLight = 200, Light = 300,
		Regular = 400, Medium = 500, SemiBold = 600, Bold = 700,
		ExtraBold = 800, Heavy = 900 },
	FontStyle = { Normal = 0, Italic = 1 },
	UserInputType = { MouseButton1 = 0, MouseButton2 = 1,
		MouseButton3 = 2, MouseWheel = 3, MouseMovement = 4,
		Touch = 7, Keyboard = 8, Focus = 9, Accelerometer = 10,
		Gyro = 11, Gamepad1 = 12, Gamepad2 = 13, Gamepad3 = 14,
		Gamepad4 = 15, Gamepad5 = 16, Gamepad6 = 17,
		Gamepad7 = 18, Gamepad8 = 19, TextInput = 20,
		InputMethod = 21, None = 22 },
	-- Enum input slice18 (ADR-0055; nilai terverifikasi Lune).
	ContextActionResult = { Sink = 0, Pass = 1 },
	ContextActionPriority = { Low = 1000, Medium = 2000,
		High = 3000 },
	MouseBehavior = { Default = 0, LockCenter = 1,
		LockCurrentPosition = 2 },
	PreferredInput = { KeyboardAndMouse = 0, Gamepad = 1,
		Touch = 2, MicroGamepad = 3 },
	-- Slice60: nilai resmi Enum.SwipeDirection.
	SwipeDirection = { Right = 0, Left = 1, Up = 2,
		Down = 3, None = 4 },
	OverrideMouseIconBehavior = { None = 0, ForceShow = 1,
		ForceHide = 2 },
	CoreGuiType = { PlayerList = 0, Health = 1, Backpack = 2,
		Chat = 3, All = 4, EmotesMenu = 5 },
	-- slice76: nilai resmi Enum.ScreenOrientation.
	ScreenOrientation = { LandscapeLeft = 0,
		LandscapeRight = 1, LandscapeSensor = 2,
		Portrait = 3, Sensor = 4 },
	-- slice85: nilai resmi Enum.PreferredTextSize.
	PreferredTextSize = { Medium = 1, Large = 2,
		Larger = 3, Largest = 4 },
	RaycastFilterType = { Include = 0, Exclude = 1 },
	AssetFetchStatus = { Success = 0, Failure = 1, Loading = 2,
		TimedOut = 3, None = 4 },
	AutomaticSize = { None = 0, X = 1, Y = 2, XY = 3 },
	TextXAlignment = { Left = 0, Center = 1, Right = 2 },
	TextYAlignment = { Top = 0, Center = 1, Bottom = 2 },
	-- Arah dasar paragraf teks (slice45; docs resmi
	-- Enum.TextDirection, default Auto = bidi Unicode
	-- dari karakter kuat pertama).
	TextDirection = { Auto = 0, LeftToRight = 1,
		RightToLeft = 2 },
	-- slice43: nilai resmi None0 AtEnd1 SplitWord2.
	TextTruncate = { None = 0, AtEnd = 1, SplitWord = 2 },
	ScaleType = { Stretch = 0, Slice = 1, Tile = 2, Fit = 3, Crop = 4 },
	FillDirection = { Horizontal = 0, Vertical = 1 },
	HorizontalAlignment = { Center = 0, Left = 1, Right = 2 },
	VerticalAlignment = { Center = 0, Top = 1, Bottom = 2 },
	SortOrder = { Name = 0, Custom = 1, LayoutOrder = 2 },
	ZIndexBehavior = { Sibling = 0, Global = 1 },
	ScreenInsets = { None = 0, DeviceSafeInsets = 1, CoreUISafeInsets = 2 },
	ApplyStrokeMode = { Contextual = 0, Border = 1 },
	-- slice49: Enum.BorderMode resmi Outline0 Middle1 Inset2.
	BorderMode = { Outline = 0, Middle = 1, Inset = 2 },
	AspectType = { FitWithinMaxSize = 0, ScaleWithParentSize = 1 },
	DominantAxis = { Width = 0, Height = 1 },
	SizeConstraint = { RelativeXY = 0, RelativeXX = 1, RelativeYY = 2 },
	FrameStyle = { Custom = 0, ChatBlue = 1, RobloxSquare = 2,
		RobloxRound = 3, ChatGreen = 4, ChatRed = 5, DropShadow = 6 },
	StartCorner = { TopLeft = 0, TopRight = 1, BottomLeft = 2, BottomRight = 3 },
	-- Enum GUI advanced (ADR-0054; nilai terverifikasi Lune).
	ScrollingDirection = { X = 1, Y = 2, XY = 4 },
	ElasticBehavior = { WhenScrollable = 0, Always = 1, Never = 2 },
	ScrollBarInset = { None = 0, ScrollBar = 1, Always = 2 },
	VerticalScrollBarPosition = { Right = 0, Left = 1 },
	ItemLineAlignment = { Automatic = 0, Start = 1, Center = 2,
		End = 3, Stretch = 4 },
	LineJoinMode = { Round = 0, Bevel = 1, Miter = 2 },
	UIFlexMode = { None = 0, Grow = 1, Shrink = 2, Fill = 3, Custom = 4 },
	UIFlexAlignment = { None = 0, Fill = 1, SpaceAround = 2,
		SpaceBetween = 3, SpaceEvenly = 4 },
	TableMajorAxis = { RowMajor = 0, ColumnMajor = 1 },
	ResamplerMode = { Default = 0, Pixelated = 1 },
	ProximityPromptExclusivity = { OnePerButton = 0, OneGlobally = 1, AlwaysShow = 2 },
	ProximityPromptStyle = { Default = 0, Custom = 1 },
	-- Enum efek (ADR-0049; nilai terverifikasi Lune Instance.new).
	ParticleEmitterShape = { Box = 0, Sphere = 1, Cylinder = 2, Disc = 3 },
	ParticleEmitterShapeStyle = { Volume = 0, Surface = 1 },
	ParticleEmitterShapeInOut = { Outward = 0, Inward = 1, InAndOut = 2 },
	TextureMode = { Stretch = 0, Wrap = 1, Static = 2 },
	ParticleFlipbookLayout = { None = 0, Grid2x2 = 1, Grid4x4 = 2,
		Grid8x8 = 3, Custom = 4 },
	ParticleFlipbookMode = { Loop = 0, OneShot = 1, PingPong = 2,
		Random = 3 },
	-- Enum animasi (ADR-0052; nilai terverifikasi Lune).
	AnimationPriority = { Idle = 0, Movement = 1, Action = 2,
		Action2 = 3, Action3 = 4, Action4 = 5, Core = 1000 },
	PoseEasingStyle = { Linear = 0, Constant = 1, Elastic = 2,
		Cubic = 3, Bounce = 4, CubicV2 = 5 },
	PoseEasingDirection = { In = 0, Out = 1, InOut = 2 },
	-- Enum constraint (ADR-0053; nilai terverifikasi Lune).
	ActuatorType = { None = 0, Motor = 1, Servo = 2 },
	ActuatorRelativeTo = { Attachment0 = 0, Attachment1 = 1,
		World = 2 },
	-- Enum mover (ADR-0057; nilai terverifikasi Lune).
	PositionAlignmentMode = { OneAttachment = 0,
		TwoAttachment = 1 },
	OrientationAlignmentMode = { OneAttachment = 0,
		TwoAttachment = 1 },
	VelocityConstraintMode = { Line = 0, Plane = 1, Vector = 2 },
	ForceLimitMode = { Magnitude = 0, PerAxis = 1 },
	AlignType = { Parallel = 0, Perpendicular = 1,
		PrimaryAxisParallel = 2, PrimaryAxisPerpendicular = 3,
		PrimaryAxisLookAt = 4, AllAxes = 5 },
	-- Enum pathfinding (ADR-0058; nilai terverifikasi Lune).
	PathStatus = { Success = 0, ClosestNoPath = 1,
		ClosestOutOfRange = 2, FailStartNotEmpty = 3,
		FailFinishNotEmpty = 4, NoPath = 5 },
	PathWaypointAction = { Walk = 0, Jump = 1, Custom = 2 },
	PathfindingUseImprovedSearch = { Default = 0, Disabled = 1,
		Enabled = 2 },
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
	elseif kind == "ColorSequence" or kind == "NumberSequence" then
		-- Keypoints: array proxy keypoint (Time/Value[/Envelope]);
		-- script Desa membaca beam.Color.Keypoints[1].Value.
		if key == "Keypoints" then return data.keypoints end
	elseif kind == "ColorSequenceKeypoint"
		or kind == "NumberSequenceKeypoint" then
		if key == "Time" then return data.time
		elseif key == "Value" then return data.value
		elseif key == "Envelope" then return data.envelope or 0 end
	elseif kind == "RaycastParams" then
		if key == "FilterType" then return data.filterType
		elseif key == "FilterDescendantsInstances" then
			return data.filterDescendants
		elseif key == "IgnoreWater" then return data.ignoreWater
		elseif key == "RespectCanCollide" then
			return data.respectCanCollide
		elseif key == "BruteForceAllSlow" then
			return data.bruteForceAllSlow
		elseif key == "CollisionGroup" then
			return data.collisionGroup end
	elseif kind == "PathWaypoint" then
		if key == "Position" then return data.position
		elseif key == "Action" then return data.action
		elseif key == "Label" then return data.label end
	elseif kind == "Path" then
		if key == "Status" then return data.status
		elseif key == "Blocked" then return data.blocked
		elseif key == "ClassName" then return "Path"
		elseif key == "Name" then return "Path" end
	elseif kind == "EnumItem" then
		if key == "Name" then return data.name
		elseif key == "Value" then return data.value
		elseif key == "EnumType" then return data.enumTypeProxy end
	elseif kind == "Font" then
		-- slice44: Family Content string, Weight/Style
		-- EnumItem ter-cache (identitas stabil), Bold turunan
		-- bobot >= Bold (700).
		if key == "Family" then return data.family
		elseif key == "Weight" then return data.weight
		elseif key == "Style" then return data.style
		elseif key == "Bold" then
			local w = typedData[data.weight]
			return w ~= nil and (w.value or 400) >= 700
		end
	end
	return nil
end

local function typedEquals(a, b)
	local da, db = typedData[a], typedData[b]
	if da == nil or db == nil or da.kind ~= db.kind then return false end
	for key, value in da do
		if key == "r" and da.kind == "CFrame" then
			for i = 1, 9 do if value[i] ~= db.r[i] then return false end end
		elseif key == "keypoints" then
			if #value ~= #db.keypoints then return false end
			for i = 1, #value do
				if value[i] ~= db.keypoints[i] then return false end
			end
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
	elseif kind == "Rect" then
		local x1 = lerpNum(da.minx, db.minx, alpha)
		local x2 = lerpNum(da.maxx, db.maxx, alpha)
		local y1 = lerpNum(da.miny, db.miny, alpha)
		local y2 = lerpNum(da.maxy, db.maxy, alpha)
		return makeTyped(kind, { minx = math.min(x1, x2),
			miny = math.min(y1, y2), maxx = math.max(x1, x2),
			maxy = math.max(y1, y2) })
	elseif kind == "NumberRange" then
		local lo = lerpNum(da.min, db.min, alpha)
		local hi = lerpNum(da.max, db.max, alpha)
		return makeTyped(kind, { min = math.min(lo, hi),
			max = math.max(lo, hi) })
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
	-- CFrame +/- Vector3 (T11: NPC warga Desa): translasi posisi,
	-- rotasi tetap.
	if kindA == "CFrame" and kindB == "Vector3"
		and (op == "add" or op == "sub") then
		local sign = op == "add" and 1 or -1
		return makeTyped("CFrame", {
			x = da.x + sign * db.x, y = da.y + sign * db.y,
			z = da.z + sign * db.z, r = table.clone(da.r),
		})
	end
	if op == "add" and kindA == "Vector3" and kindB == "CFrame" then
		return typedArith("add", b, a)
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
		__newindex = function(_, key, value)
			-- RaycastParams satu-satunya datatype mutable (T11):
			-- script meng-set FilterType/FilterDescendantsInstances
			-- sesudah .new(). Field lain tetap read-only.
			if kind == "RaycastParams" then
				if key == "FilterType" then
					local d = type(value) == "table"
						and typedData[value] or nil
					if d == nil or d.kind ~= "EnumItem"
						or d.enumName ~= "RaycastFilterType" then
						error("RaycastParams.FilterType harus "
							.. "Enum.RaycastFilterType", 2)
					end
					data.filterType = value
					return
				elseif key == "FilterDescendantsInstances" then
					if type(value) ~= "table" then
						error("RaycastParams.FilterDescendantsInstances"
							.. " harus tabel Instance", 2)
					end
					data.filterDescendants = value
					return
				elseif key == "IgnoreWater"
					or key == "RespectCanCollide"
					or key == "BruteForceAllSlow" then
					local field = key == "IgnoreWater" and "ignoreWater"
						or key == "RespectCanCollide"
						and "respectCanCollide" or "bruteForceAllSlow"
					data[field] = value == true
					return
				elseif key == "CollisionGroup" then
					data.collisionGroup = tostring(value)
					return
				end
			end
			error(`{kind} is read-only`, 2)
		end,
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
			elseif kind == "Path" then return "Path"
			elseif kind == "PathWaypoint" then return "PathWaypoint"
			elseif kind == "TweenInfo" then return `TweenInfo({d.time})`
			elseif kind == "ColorSequence"
				or kind == "NumberSequence" then
				return `{kind}({#d.keypoints} keypoints)`
			elseif kind == "Font" then
				-- tostring resmi (Lune): "family, Weight, Style".
				return d.family .. ", "
					.. typedData[d.weight].name .. ", "
					.. typedData[d.style].name
			end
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
-- Path (ADR-0058): method diisi pathApi (forward local di
-- bawah, implementasi sesudah attachmentWorldCFrame).
TYPED_METHODS.Path = {
	ComputeAsync = function(self, start, finish)
		return pathApi.compute(self, start, finish)
	end,
	GetWaypoints = function(self)
		return pathApi.getWaypoints(self)
	end,
	Destroy = function(self)
		return pathApi.destroy(self)
	end,
	IsA = function(_, className)
		return className == "Path"
			or className == "Instance"
			or className == "Object"
			or className == "ROOT"
	end,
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
	local cached = enumCache.types[enumName]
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
	enumCache.types[enumName] = proxy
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

-- Font datatype + pasangan legacy Font <-> FontFace (slice44).
-- Family kanonis = Content string apa adanya (rbxasset://fonts/
-- families/<Nama>.json, rbxassetid://<id>, atau string authored
-- lain); runner tidak fetch font cloud, DomHud memetakan nama
-- family yang dikenal ke stack CSS lokal.
-- Tanpa local chunk baru: chunk di batas register Luau,
-- helper dititipkan ke pathApi seperti pathApi.page.
pathApi.font = {}
pathApi.font.weightNames = {
	Thin = true, ExtraLight = true, Light = true, Regular = true,
	Medium = true, SemiBold = true, Bold = true, ExtraBold = true,
	Heavy = true,
}
pathApi.font.styleNames = { Normal = true, Italic = true }
pathApi.font.make = function(family, weightName, styleName)
	return makeTyped("Font", {
		family = family,
		weight = enumItem("FontWeight", weightName or "Regular"),
		style = enumItem("FontStyle", styleName or "Normal"),
	})
end
-- Nama family hanya dari URI Content kanonis (Dot PR112
-- R1 P2): basename sama di namespace lain (custom URI,
-- nama polos) bukan family Roblox yang sama. Renderer
-- DomHud punya fallback basename sendiri, terpisah.
pathApi.font.familyName = function(family)
	if type(family) ~= "string" then return nil end
	return string.match(family,
		"^rbxasset://fonts/families/([%w]+)%.json$")
end
-- Enum.Font legacy -> FontFace, terverifikasi Lune
-- Font.fromEnum: Gotham* -> GothamSSm, Code ->
-- Inconsolata, SourceSans -> SourceSansPro,
-- Legacy -> LegacyArial. Montserrat alias legacy repo.
pathApi.font.fromEnumMap = {
	Legacy = { "LegacyArial", "Regular" },
	Arial = { "Arial", "Regular" },
	ArialBold = { "Arial", "Bold" },
	SourceSans = { "SourceSansPro", "Regular" },
	SourceSansBold = { "SourceSansPro", "Bold" },
	Gotham = { "GothamSSm", "Regular" },
	GothamMedium = { "GothamSSm", "Medium" },
	GothamBold = { "GothamSSm", "Bold" },
	Code = { "Inconsolata", "Regular" },
	Montserrat = { "Montserrat", "Regular" },
	FredokaOne = { "FredokaOne", "Regular" },
	Nunito = { "Nunito", "Regular" },
	BuilderSans = { "BuilderSans", "Regular" },
	BuilderSansMedium = { "BuilderSans", "Medium" },
	BuilderSansBold = { "BuilderSans", "Bold" },
	BuilderSansExtraBold = { "BuilderSans", "ExtraBold" },
	Arimo = { "Arimo", "Regular" },
	ArimoBold = { "Arimo", "Bold" },
	GothamBlack = { "GothamSSm", "Heavy" },
	SourceSansLight = { "SourceSansPro", "Light" },
	SourceSansSemibold = { "SourceSansPro", "SemiBold" },
	SourceSansItalic = { "SourceSansPro", "Regular", "Italic" },
}
pathApi.font.fromEnumName = function(name)
	local spec = pathApi.font.fromEnumMap[name]
	if spec == nil then return nil end
	return pathApi.font.make(
		`rbxasset://fonts/families/{spec[1]}.json`, spec[2],
		spec[3] or "Normal")
end
-- FontFace -> Enum.Font terdekat persis; tanpa padanan =
-- Unknown (sentinel baca, bukan nilai tulis). Mapping
-- family terverifikasi Lune Font.fromEnum (GothamSSm,
-- Inconsolata, Arial, SourceSansPro, LegacyArial).
pathApi.font.enumNameFor = function(fontValue)
	local data = type(fontValue) == "table"
		and typedData[fontValue] or nil
	if data == nil or data.kind ~= "Font" then return "Unknown" end
	local style = typedData[data.style]
	local styleName = style and style.name or "Normal"
	if styleName ~= "Normal" and styleName ~= "Italic" then
		return "Unknown"
	end
	local family = pathApi.font.familyName(data.family)
	local weight = typedData[data.weight]
	local weightName = weight and weight.name or "Regular"
	local key = `{family}|{weightName}|{styleName}`
	local map = {
		["LegacyArial|Regular|Normal"] = "Legacy",
		["Arial|Regular|Normal"] = "Arial",
		["Arial|Bold|Normal"] = "ArialBold",
		["Arimo|Regular|Normal"] = "Arimo",
		["Arimo|Bold|Normal"] = "ArimoBold",
		["SourceSansPro|Regular|Normal"] = "SourceSans",
		["SourceSansPro|Bold|Normal"] = "SourceSansBold",
		["SourceSansPro|Light|Normal"] = "SourceSansLight",
		["SourceSansPro|SemiBold|Normal"] = "SourceSansSemibold",
		["SourceSansPro|Regular|Italic"] = "SourceSansItalic",
		["GothamSSm|Regular|Normal"] = "Gotham",
		["GothamSSm|Medium|Normal"] = "GothamMedium",
		["GothamSSm|Bold|Normal"] = "GothamBold",
		["GothamSSm|Heavy|Normal"] = "GothamBlack",
		["Montserrat|Regular|Normal"] = "Montserrat",
		["Inconsolata|Regular|Normal"] = "Code",
		["FredokaOne|Regular|Normal"] = "FredokaOne",
		["Nunito|Regular|Normal"] = "Nunito",
		["BuilderSans|Regular|Normal"] = "BuilderSans",
		["BuilderSans|Medium|Normal"] = "BuilderSansMedium",
		["BuilderSans|Bold|Normal"] = "BuilderSansBold",
		["BuilderSans|ExtraBold|Normal"] = "BuilderSansExtraBold",
	}
	return map[key] or "Unknown"
end
pathApi.font.isTextClass = function(className)
	return className == "TextLabel" or className == "TextButton"
		or className == "TextBox"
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
	elseif kind == "ColorSequence" then
		local keypoints = {}
		for _, kp in v do
			table.insert(keypoints, makeTyped("ColorSequenceKeypoint", {
				time = kp[1],
				value = makeTyped("Color3",
					{ r = kp[2][1], g = kp[2][2], b = kp[2][3] }),
			}))
		end
		return makeTyped("ColorSequence", { keypoints = keypoints })
	elseif kind == "NumberSequence" then
		local keypoints = {}
		for _, kp in v do
			table.insert(keypoints, makeTyped("NumberSequenceKeypoint", {
				time = kp[1], value = kp[2], envelope = kp[3] or 0,
			}))
		end
		return makeTyped("NumberSequence", { keypoints = keypoints })
	elseif kind == "Font" then
		-- slice44: { family, weight, style } nama enum;
		-- bentuk rusak = error jelas, bukan Font setengah.
		if type(v) ~= "table" or type(v.family) ~= "string"
			or not pathApi.font.weightNames[v.weight or "Regular"]
			or not pathApi.font.styleNames[v.style or "Normal"] then
			error("typedValue.Font: butuh {family string, "
				.. "weight FontWeight, style FontStyle}", 2)
		end
		return pathApi.font.make(v.family, v.weight, v.style)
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
-- Default sequence (T11): format decodeTyped ColorSequence =
-- { {time, {r,g,b}}, ... }, NumberSequence = { {time, value, env} }.
local WHITE_COLOR_SEQUENCE = TV("ColorSequence",
	{ { 0, { 1, 1, 1 } }, { 1, { 1, 1, 1 } } })
local ZERO_NUMBER_SEQUENCE = TV("NumberSequence",
	{ { 0, 0, 0 }, { 1, 0, 0 } })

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
		-- T11: fade lokal per-client (rak quest Desa); visual
		-- di renderer host, di sini skema + dirty saja.
		LocalTransparencyModifier = P("number", 0),
		Reflectance = P("number", 0),
		Anchored = P("boolean", false),
		CanCollide = P("boolean", true),
		CanTouch = P("boolean", true),
		CanQuery = P("boolean", true),
		CastShadow = P("boolean", true),
		Massless = P("boolean", false),
		-- Fisika constraint (ADR-0053): velocity writable,
		-- Mass/AssemblyMass/AssemblyRootPart diisi host solver.
		AssemblyLinearVelocity = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		AssemblyAngularVelocity = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		Velocity = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		RotVelocity = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		Mass = P("number", 0),
		AssemblyMass = P("number", 0),
		AssemblyRootPart = P("Ref", nil),
		RootPriority = P("number", 0),
		CollisionGroup = P("string", "Default"),
		Locked = P("boolean", false),
		CustomPhysicalProperties = P("any", nil),
	},
	Part = {
		Shape = P("Enum", TV("Enum", { enum = "PartType", name = "Block" })),
	},
	MeshPart = {
		Size = P("Vector3", TV("Vector3", { 4, 1.2, 2 })),
		MeshId = P("string", ""),
		TextureID = P("string", ""),
		DoubleSided = P("boolean", false),
		CollisionFidelity = P("Enum", TV("Enum", { enum = "CollisionFidelity", name = "Default" })),
		RenderFidelity = P("Enum", TV("Enum", { enum = "RenderFidelity", name = "Automatic" })),
	},
	DataModelMesh = {
		Scale = P("Vector3", TV("Vector3", { 1, 1, 1 })),
		Offset = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		VertexColor = P("Vector3", TV("Vector3", { 1, 1, 1 })),
	},
	BevelMesh = { Bevel = P("number", 0), Bulge = P("number", 0) },
	SpecialMesh = {
		MeshId = P("string", ""), TextureId = P("string", ""),
		MeshType = P("Enum", TV("Enum", { enum = "MeshType", name = "Head" })),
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
		Orientation = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		Visible = P("boolean", false),
	},
	Shirt = { ShirtTemplate = P("string", "") },
	Pants = { PantsTemplate = P("string", "") },
	ShirtGraphic = { Graphic = P("string", "") },
	Accessory = { AccessoryType = P("Enum", TV("Enum", { enum = "AccessoryType", name = "Unknown" })) },
	BodyColors = {
		HeadColor = P("BrickColor", TV("BrickColor", 24)),
		HeadColor3 = P("Color3", TV("Color3", { 245 / 255, 205 / 255, 48 / 255 })),
		TorsoColor = P("BrickColor", TV("BrickColor", 23)),
		TorsoColor3 = P("Color3", TV("Color3", { 13 / 255, 105 / 255, 172 / 255 })),
		LeftArmColor = P("BrickColor", TV("BrickColor", 24)),
		LeftArmColor3 = P("Color3", TV("Color3", { 245 / 255, 205 / 255, 48 / 255 })),
		RightArmColor = P("BrickColor", TV("BrickColor", 24)),
		RightArmColor3 = P("Color3", TV("Color3", { 245 / 255, 205 / 255, 48 / 255 })),
		LeftLegColor = P("BrickColor", TV("BrickColor", 37)),
		LeftLegColor3 = P("Color3", TV("Color3", { 75 / 255, 151 / 255, 75 / 255 })),
		RightLegColor = P("BrickColor", TV("BrickColor", 37)),
		RightLegColor3 = P("Color3", TV("Color3", { 75 / 255, 151 / 255, 75 / 255 })),
	},
	Decal = {
		Texture = P("string", ""),
		Transparency = P("number", 0),
		Color3 = P("Color3", TV("Color3", { 1, 1, 1 })),
		Face = P("Enum", TV("Enum", { enum = "NormalId", name = "Front" })),
		ZIndex = P("number", 1),
		Rotation = P("number", 0),
	},
	Texture = {
		StudsPerTileU = P("number", 2),
		StudsPerTileV = P("number", 2),
		OffsetStudsU = P("number", 0),
		OffsetStudsV = P("number", 0),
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
		-- slice49: posisi border relatif dimensi GuiObject;
		-- DomHud memperluas kotak visual Outline/Middle.
		BorderMode = P("Enum", TV("Enum", { enum = "BorderMode", name = "Outline" })),
		Position = P("UDim2", TV("UDim2", { 0, 0, 0, 0 })),
		Size = P("UDim2", TV("UDim2", { 0, 100, 0, 100 })),
		AnchorPoint = P("Vector2", TV("Vector2", { 0, 0 })),
		ZIndex = P("number", 1),
		LayoutOrder = P("number", 0),
		ClipsDescendants = P("boolean", false),
		Active = P("boolean", false),
		Selectable = P("boolean", false),
		-- slice68: target navigasi seleksi gamepad/
		-- panah (GuiService.SelectedObject slice67);
		-- tulis divalidasi di setPropertyValue.
		NextSelectionUp = P("Ref", nil),
		NextSelectionDown = P("Ref", nil),
		NextSelectionLeft = P("Ref", nil),
		NextSelectionRight = P("Ref", nil),
		Rotation = P("number", 0),
		AutomaticSize = P("Enum", TV("Enum", { enum = "AutomaticSize", name = "None" })),
		SizeConstraint = P("Enum", TV("Enum", { enum = "SizeConstraint", name = "RelativeXY" })),
	},
	Frame = {
		Style = P("Enum", TV("Enum", { enum = "FrameStyle", name = "Custom" })),
	},
	GuiButton = {
		Active = P("boolean", true),
		-- slice67: tombol bisa dipilih gamepad/
		-- SelectedObject secara default (pola Active);
		-- GuiObject lain Selectable=false.
		Selectable = P("boolean", true),
		-- slice66: AutoButtonColor + Modal milik
		-- GuiButton (TextButton + ImageButton);
		-- sebelumnya Modal hanya di TextButton
		-- sehingga ImageButton.Modal error.
		AutoButtonColor = P("boolean", true),
		Modal = P("boolean", false),
	},
	TextLabel = {
		Text = P("string", "Label"),
		TextColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
		TextSize = P("number", 8),
		Font = P("Enum", TV("Enum", { enum = "Font", name = "Legacy" })),
		FontFace = P("Font", TV("Font", {
			family = "rbxasset://fonts/families/LegacyArial.json",
			weight = "Regular", style = "Normal" })),
		TextScaled = P("boolean", false),
		TextWrapped = P("boolean", false),
		TextTruncate = P("Enum", TV("Enum", { enum = "TextTruncate", name = "None" })),
		TextXAlignment = P("Enum", TV("Enum", { enum = "TextXAlignment", name = "Center" })),
		TextYAlignment = P("Enum", TV("Enum", { enum = "TextYAlignment", name = "Center" })),
		TextDirection = P("Enum", TV("Enum", { enum = "TextDirection", name = "Auto" })),
		RichText = P("boolean", false),
		LineHeight = P("number", 1),
		-- slice48: -1 = semua grapheme terlihat (typewriter);
		-- DomHud slice27 sudah memotong, skema/snapshot yang
		-- belum ada sehingga nilai tidak pernah sampai HUD.
		MaxVisibleGraphemes = P("number", -1),
		TextTransparency = P("number", 0),
		TextStrokeTransparency = P("number", 1),
		TextStrokeColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
	},
	TextButton = {
		Text = P("string", "Button"),
		TextColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
		TextSize = P("number", 8),
		Font = P("Enum", TV("Enum", { enum = "Font", name = "Legacy" })),
		FontFace = P("Font", TV("Font", {
			family = "rbxasset://fonts/families/LegacyArial.json",
			weight = "Regular", style = "Normal" })),
		TextScaled = P("boolean", false),
		TextWrapped = P("boolean", false),
		TextTruncate = P("Enum", TV("Enum", { enum = "TextTruncate", name = "None" })),
		TextXAlignment = P("Enum", TV("Enum", { enum = "TextXAlignment", name = "Center" })),
		TextYAlignment = P("Enum", TV("Enum", { enum = "TextYAlignment", name = "Center" })),
		TextDirection = P("Enum", TV("Enum", { enum = "TextDirection", name = "Auto" })),
		RichText = P("boolean", false),
		LineHeight = P("number", 1),
		-- slice48: -1 = semua grapheme terlihat (typewriter);
		-- DomHud slice27 sudah memotong, skema/snapshot yang
		-- belum ada sehingga nilai tidak pernah sampai HUD.
		MaxVisibleGraphemes = P("number", -1),
		TextTransparency = P("number", 0),
		TextStrokeTransparency = P("number", 1),
		TextStrokeColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
	},
	TextBox = {
		Text = P("string", ""),
		PlaceholderText = P("string", ""),
		PlaceholderColor3 = P("Color3",
			TV("Color3", { 0.639216, 0.635294, 0.647059 })),
		TextColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
		TextSize = P("number", 8),
		Font = P("Enum", TV("Enum", { enum = "Font", name = "Legacy" })),
		FontFace = P("Font", TV("Font", {
			family = "rbxasset://fonts/families/LegacyArial.json",
			weight = "Regular", style = "Normal" })),
		TextScaled = P("boolean", false),
		TextWrapped = P("boolean", false),
		TextTruncate = P("Enum", TV("Enum", { enum = "TextTruncate", name = "None" })),
		TextXAlignment = P("Enum", TV("Enum", { enum = "TextXAlignment", name = "Center" })),
		TextYAlignment = P("Enum", TV("Enum", { enum = "TextYAlignment", name = "Center" })),
		TextDirection = P("Enum", TV("Enum", { enum = "TextDirection", name = "Auto" })),
		RichText = P("boolean", false),
		LineHeight = P("number", 1),
		-- slice48: -1 = semua grapheme terlihat (typewriter);
		-- DomHud slice27 sudah memotong, skema/snapshot yang
		-- belum ada sehingga nilai tidak pernah sampai HUD.
		MaxVisibleGraphemes = P("number", -1),
		TextTransparency = P("number", 0),
		TextStrokeTransparency = P("number", 1),
		TextStrokeColor3 = P("Color3", TV("Color3", { 0, 0, 0 })),
		Active = P("boolean", true),
		ClearTextOnFocus = P("boolean", true),
		MultiLine = P("boolean", false),
		TextEditable = P("boolean", true),
		-- Posisi kursor/seleksi host DOM (ADR-0054); -1 = tidak
		-- fokus/tidak ada seleksi, seperti Roblox.
		CursorPosition = P("number", -1),
		SelectionStart = P("number", -1),
	},
	ImageLabel = {
		Image = P("string", ""),
		ImageColor3 = P("Color3", TV("Color3", { 1, 1, 1 })),
		ImageTransparency = P("number", 0),
		ScaleType = P("Enum", TV("Enum", { enum = "ScaleType", name = "Stretch" })),
		SliceScale = P("number", 1),
		SliceCenter = P("Rect", TV("Rect",
			{ min = { 0, 0 }, max = { 0, 0 } })),
		TileSize = P("UDim2", TV("UDim2", { 1, 0, 1, 0 })),
		ImageRectOffset = P("Vector2", TV("Vector2", { 0, 0 })),
		ImageRectSize = P("Vector2", TV("Vector2", { 0, 0 })),
		ResampleMode = P("Enum", TV("Enum",
			{ enum = "ResamplerMode", name = "Default" })),
	},
	ImageButton = {
		Image = P("string", ""),
		HoverImage = P("string", ""),
		PressedImage = P("string", ""),
		ImageColor3 = P("Color3", TV("Color3", { 1, 1, 1 })),
		ImageTransparency = P("number", 0),
		ScaleType = P("Enum", TV("Enum", { enum = "ScaleType", name = "Stretch" })),
		SliceScale = P("number", 1),
		SliceCenter = P("Rect", TV("Rect",
			{ min = { 0, 0 }, max = { 0, 0 } })),
		TileSize = P("UDim2", TV("UDim2", { 1, 0, 1, 0 })),
		ImageRectOffset = P("Vector2", TV("Vector2", { 0, 0 })),
		ImageRectSize = P("Vector2", TV("Vector2", { 0, 0 })),
		ResampleMode = P("Enum", TV("Enum",
			{ enum = "ResamplerMode", name = "Default" })),
	},
	LayerCollector = {
		ZIndexBehavior = P("Enum", TV("Enum", { enum = "ZIndexBehavior", name = "Global" })),
	},
	ScreenGui = {
		Enabled = P("boolean", true),
		ResetOnSpawn = P("boolean", true),
		DisplayOrder = P("number", 0),
		IgnoreGuiInset = P("boolean", false),
		ScreenInsets = P("Enum", TV("Enum", { enum = "ScreenInsets", name = "CoreUISafeInsets" })),
	},
	BillboardGui = {
		Enabled = P("boolean", true),
		AlwaysOnTop = P("boolean", false),
		Active = P("boolean", false),
		Size = P("UDim2", TV("UDim2", { 0, 200, 0, 50 })),
		StudsOffset = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		MaxDistance = P("number", 0),
		Adornee = P("Ref", nil),
		LightInfluence = P("number", 0),
	},
	SurfaceGui = {
		Enabled = P("boolean", true),
		AlwaysOnTop = P("boolean", false),
		Active = P("boolean", false),
		Face = P("Enum", TV("Enum", { enum = "NormalId", name = "Front" })),
		-- [0,0] = auto: muka part x PixelsPerStud (V8); authored non-default dari bundle.
		CanvasSize = P("Vector2", TV("Vector2", { 0, 0 })),
		PixelsPerStud = P("number", 50),
		Adornee = P("Ref", nil),
		LightInfluence = P("number", 0),
		MaxDistance = P("number", 0),
	},
	UICorner = {
		CornerRadius = P("UDim", TV("UDim", { 0, 8 })),
	},
	UIStroke = {
		Enabled = P("boolean", true),
		Color = P("Color3", TV("Color3", { 0, 0, 0 })),
		Thickness = P("number", 1),
		Transparency = P("number", 0),
		ApplyStrokeMode = P("Enum", TV("Enum", { enum = "ApplyStrokeMode", name = "Contextual" })),
		LineJoinMode = P("Enum", TV("Enum",
			{ enum = "LineJoinMode", name = "Round" })),
		ZIndex = P("number", 1),
	},
	UIPadding = {
		PaddingTop = P("UDim", TV("UDim", { 0, 0 })),
		PaddingBottom = P("UDim", TV("UDim", { 0, 0 })),
		PaddingLeft = P("UDim", TV("UDim", { 0, 0 })),
		PaddingRight = P("UDim", TV("UDim", { 0, 0 })),
	},
	UIListLayout = {
		FillDirection = P("Enum", TV("Enum", { enum = "FillDirection", name = "Vertical" })),
		HorizontalAlignment = P("Enum", TV("Enum", { enum = "HorizontalAlignment", name = "Left" })),
		VerticalAlignment = P("Enum", TV("Enum", { enum = "VerticalAlignment", name = "Top" })),
		Wraps = P("boolean", false),
		Padding = P("UDim", TV("UDim", { 0, 0 })),
		SortOrder = P("Enum", TV("Enum", { enum = "SortOrder", name = "Name" })),
		ItemLineAlignment = P("Enum", TV("Enum",
			{ enum = "ItemLineAlignment", name = "Automatic" })),
		HorizontalFlex = P("Enum", TV("Enum",
			{ enum = "UIFlexAlignment", name = "None" })),
		VerticalFlex = P("Enum", TV("Enum",
			{ enum = "UIFlexAlignment", name = "None" })),
	},
	UIGridLayout = {
		CellSize = P("UDim2", TV("UDim2", { 0, 100, 0, 100 })),
		CellPadding = P("UDim2", TV("UDim2", { 0, 5, 0, 5 })),
		FillDirectionMaxCells = P("number", 0),
		FillDirection = P("Enum", TV("Enum", { enum = "FillDirection", name = "Horizontal" })),
		SortOrder = P("Enum", TV("Enum", { enum = "SortOrder", name = "Name" })),
		StartCorner = P("Enum", TV("Enum", { enum = "StartCorner", name = "TopLeft" })),
		HorizontalAlignment = P("Enum", TV("Enum", { enum = "HorizontalAlignment", name = "Left" })),
		VerticalAlignment = P("Enum", TV("Enum", { enum = "VerticalAlignment", name = "Top" })),
	},
	UITableLayout = {
		FillDirection = P("Enum", TV("Enum", { enum = "FillDirection", name = "Vertical" })),
		HorizontalAlignment = P("Enum", TV("Enum", { enum = "HorizontalAlignment", name = "Left" })),
		VerticalAlignment = P("Enum", TV("Enum", { enum = "VerticalAlignment", name = "Top" })),
		SortOrder = P("Enum", TV("Enum", { enum = "SortOrder", name = "Name" })),
		FillEmptySpaceColumns = P("boolean", false),
		FillEmptySpaceRows = P("boolean", false),
		MajorAxis = P("Enum", TV("Enum", { enum = "TableMajorAxis", name = "RowMajor" })),
		Padding = P("UDim2", TV("UDim2", { 0, 0, 0, 0 })),
	},
	-- UIPageLayout (slice41, cermin DomHud pageLayout):
	-- sibling GuiObject = halaman full-size container,
	-- CurrentPage read-only untuk script (Next/Previous/
	-- JumpTo/JumpToIndex), default halaman pertama.
	-- Animated/TweenTime/Easing*/input disimpan saja:
	-- transisi diterapkan seketika (tanpa tween/input
	-- gamepad/scroll/touch), dicatat CHANGELOG.
	UIPageLayout = {
		Animated = P("boolean", true),
		Circular = P("boolean", false),
		CurrentPage = P("Ref", nil),
		EasingDirection = P("Enum", TV("Enum", { enum = "EasingDirection", name = "Out" })),
		EasingStyle = P("Enum", TV("Enum", { enum = "EasingStyle", name = "Quad" })),
		FillDirection = P("Enum", TV("Enum", { enum = "FillDirection", name = "Horizontal" })),
		GamepadInputEnabled = P("boolean", true),
		HorizontalAlignment = P("Enum", TV("Enum", { enum = "HorizontalAlignment", name = "Left" })),
		Padding = P("UDim", TV("UDim", { 0, 0 })),
		ScrollWheelInputEnabled = P("boolean", true),
		SortOrder = P("Enum", TV("Enum", { enum = "SortOrder", name = "LayoutOrder" })),
		TouchInputEnabled = P("boolean", true),
		TweenTime = P("number", 1),
		VerticalAlignment = P("Enum", TV("Enum", { enum = "VerticalAlignment", name = "Top" })),
	},
	UIFlexItem = {
		FlexMode = P("Enum", TV("Enum", { enum = "UIFlexMode", name = "None" })),
		GrowRatio = P("number", 1),
		ShrinkRatio = P("number", 1),
		ItemLineAlignment = P("Enum", TV("Enum",
			{ enum = "ItemLineAlignment", name = "Automatic" })),
	},
	-- Audio lokal (ADR-0051): default terverifikasi Lune
	-- Instance.new. IsLoaded/TimeLength/IsPaused diisi host
	-- sesudah decode lokal; tanpa aset lokal tetap false/0.
	Sound = {
		Volume = P("number", 0.5),
		PlaybackSpeed = P("number", 1),
		SoundId = P("string", ""),
		Looped = P("boolean", false),
		Playing = P("boolean", false),
		IsPaused = P("boolean", false),
		IsLoaded = P("boolean", false),
		TimeLength = P("number", 0),
		TimePosition = P("number", 0),
		RollOffMode = P("Enum", TV("Enum", { enum = "RollOffMode", name = "Inverse" })),
		RollOffMinDistance = P("number", 10),
		RollOffMaxDistance = P("number", 10000),
		SoundGroup = P("Ref", nil),
	},
	SoundGroup = {
		Volume = P("number", 0.5),
	},
	-- Animasi lokal (ADR-0052): default terverifikasi Lune
	-- Instance.new (KeyframeSequence Loop=true Priority=Action
	-- AuthoredHipHeight=2; Pose Weight=1 Linear/In).
	Animation = {
		AnimationId = P("string", ""),
	},
	Animator = {},
	AnimationController = {},
	KeyframeSequence = {
		Loop = P("boolean", true),
		Priority = P("Enum", TV("Enum", { enum = "AnimationPriority", name = "Action" })),
		AuthoredHipHeight = P("number", 2),
	},
	Keyframe = {
		Time = P("number", 0),
	},
	Pose = {
		CFrame = P("CFrame", IDENTITY_CFRAME),
		Weight = P("number", 1),
		EasingStyle = P("Enum", TV("Enum", { enum = "PoseEasingStyle", name = "Linear" })),
		EasingDirection = P("Enum", TV("Enum", { enum = "PoseEasingDirection", name = "In" })),
	},
	KeyframeMarker = {
		Value = P("string", ""),
	},
	-- AnimationTrack hanya lahir dari LoadAnimation; IsPlaying/
	-- Length/WeightCurrent diisi host, TimePosition diekstrapolasi
	-- dari sinkronisasi host terakhir.
	AnimationTrack = {
		Animation = P("Ref", nil),
		IsPlaying = P("boolean", false),
		Length = P("number", 0),
		Looped = P("boolean", true),
		Priority = P("Enum", TV("Enum", { enum = "AnimationPriority", name = "Action" })),
		Speed = P("number", 1),
		TimePosition = P("number", 0),
		WeightCurrent = P("number", 0),
		WeightTarget = P("number", 1),
	},
	SoundService = {
		AmbientReverb = P("Enum", TV("Enum", { enum = "ReverbType", name = "NoReverb" })),
		DistanceFactor = P("number", 3.33),
		DopplerScale = P("number", 1),
		RolloffScale = P("number", 1),
		RespectFilteringEnabled = P("boolean", false),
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
		Range = P("number", 16),
		Enabled = P("boolean", true),
		Shadows = P("boolean", false),
		Angle = P("number", 90),
		Face = P("Enum", TV("Enum", { enum = "NormalId", name = "Front" })),
	},
	SurfaceLight = {
		Color = P("Color3", TV("Color3", { 1, 1, 1 })),
		Brightness = P("number", 1),
		Range = P("number", 16),
		Enabled = P("boolean", true),
		Shadows = P("boolean", false),
		Angle = P("number", 90),
		Face = P("Enum", TV("Enum", { enum = "NormalId", name = "Front" })),
	},
	-- Constraint physics (ADR-0053): default terverifikasi Lune
	-- Instance.new. CurrentAngle/CurrentPosition/CurrentLength
	-- read-only untuk script, diisi host solver. Cap inf Roblox
	-- (MaxForce/MotorMaxAcceleration) disimpan 1e12 karena JSON
	-- bundle/dirty tidak membawa inf.
	Constraint = {
		Enabled = P("boolean", true),
	},
	WeldConstraint = {
		Part0 = P("Ref", nil),
		Part1 = P("Ref", nil),
	},
	HingeConstraint = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		ActuatorType = P("Enum", TV("Enum", { enum = "ActuatorType", name = "None" })),
		AngularSpeed = P("number", 0),
		AngularVelocity = P("number", 0),
		LimitsEnabled = P("boolean", false),
		LowerAngle = P("number", -45), UpperAngle = P("number", 45),
		MotorMaxTorque = P("number", 0),
		MotorMaxAcceleration = P("number", 500000),
		Restitution = P("number", 0),
		ServoMaxTorque = P("number", 0),
		TargetAngle = P("number", 0),
		AngularResponsiveness = P("number", 45),
		Radius = P("number", 0.15),
		CurrentAngle = P("number", 0),
	},
	SpringConstraint = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		Coils = P("number", 3), Damping = P("number", 0),
		FreeLength = P("number", 1),
		LimitsEnabled = P("boolean", false),
		MaxForce = P("number", 1e12), MaxLength = P("number", 5),
		MinLength = P("number", 0), Radius = P("number", 0.4),
		Stiffness = P("number", 0), Thickness = P("number", 0.1),
		CurrentLength = P("number", 0),
	},
	RopeConstraint = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		Length = P("number", 5), Restitution = P("number", 0),
		Thickness = P("number", 0.1),
		WinchEnabled = P("boolean", false),
		WinchForce = P("number", 10000),
		WinchResponsiveness = P("number", 45),
		WinchSpeed = P("number", 2), WinchTarget = P("number", 5),
		CurrentLength = P("number", 0),
	},
	RodConstraint = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		Length = P("number", 5),
		LimitAngle0 = P("number", 90),
		LimitAngle1 = P("number", 90),
		LimitsEnabled = P("boolean", false),
		Thickness = P("number", 0.1),
		CurrentLength = P("number", 0),
	},
	BallSocketConstraint = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		LimitsEnabled = P("boolean", false),
		MaxFrictionTorque = P("number", 0),
		Radius = P("number", 0.15), Restitution = P("number", 0),
		TwistLimitsEnabled = P("boolean", false),
		UpperAngle = P("number", 45),
		TwistLowerAngle = P("number", -45),
		TwistUpperAngle = P("number", 45),
		CurrentAngle = P("number", 0),
	},
	PrismaticConstraint = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		ActuatorType = P("Enum", TV("Enum", { enum = "ActuatorType", name = "None" })),
		LimitsEnabled = P("boolean", false),
		LowerLimit = P("number", 0), UpperLimit = P("number", 5),
		MotorMaxForce = P("number", 0),
		MotorMaxAcceleration = P("number", 1e12),
		Restitution = P("number", 0),
		ServoMaxForce = P("number", 0), Size = P("number", 0.15),
		Speed = P("number", 0), TargetPosition = P("number", 0),
		Velocity = P("number", 0),
		CurrentPosition = P("number", 0),
	},
	CylindricalConstraint = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		ActuatorType = P("Enum", TV("Enum", { enum = "ActuatorType", name = "None" })),
		AngularActuatorType = P("Enum", TV("Enum", { enum = "ActuatorType", name = "None" })),
		AngularLimitsEnabled = P("boolean", false),
		AngularRestitution = P("number", 0),
		AngularSpeed = P("number", 0),
		AngularVelocity = P("number", 0),
		InclinationAngle = P("number", 0),
		LimitsEnabled = P("boolean", false),
		LowerAngle = P("number", -45), LowerLimit = P("number", 0),
		MotorMaxAngularAcceleration = P("number", 500000),
		MotorMaxForce = P("number", 0),
		MotorMaxTorque = P("number", 0),
		MotorMaxAcceleration = P("number", 1e12),
		Restitution = P("number", 0),
		ServoMaxForce = P("number", 0),
		ServoMaxTorque = P("number", 0), Size = P("number", 0.15),
		Speed = P("number", 0), TargetAngle = P("number", 0),
		TargetPosition = P("number", 0),
		UpperAngle = P("number", 45), UpperLimit = P("number", 5),
		Velocity = P("number", 0),
		AngularResponsiveness = P("number", 45),
		CurrentAngle = P("number", 0),
		CurrentPosition = P("number", 0),
	},
	Torque = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 24)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		RelativeTo = P("Enum", TV("Enum", { enum = "ActuatorRelativeTo", name = "Attachment0" })),
		Torque = P("Vector3", TV("Vector3", { 0, 0, 0 })),
	},
	-- Mover lokal (ADR-0057): default terverifikasi Lune
	-- Instance.new. Legacy BodyMover tanpa Enabled/RelativeTo
	-- (frame dunia, parent BasePart). MaxVelocity/
	-- MaxAngularVelocity inf Roblox disimpan 1e12 (JSON).
	BodyMover = {},
	BodyVelocity = {
		Velocity = P("Vector3", TV("Vector3", { 0, 2, 0 })),
		MaxForce = P("Vector3", TV("Vector3", { 4000, 4000, 4000 })),
		P = P("number", 1250),
	},
	BodyForce = {
		Force = P("Vector3", TV("Vector3", { 0, 1, 0 })),
	},
	BodyGyro = {
		CFrame = P("CFrame", IDENTITY_CFRAME),
		MaxTorque = P("Vector3", TV("Vector3", { 400000, 0, 400000 })),
		P = P("number", 3000), D = P("number", 500),
	},
	BodyPosition = {
		Position = P("Vector3", TV("Vector3", { 0, 50, 0 })),
		MaxForce = P("Vector3", TV("Vector3", { 4000, 4000, 4000 })),
		P = P("number", 10000), D = P("number", 1250),
	},
	AlignPosition = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 194)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		Mode = P("Enum", TV("Enum", { enum = "PositionAlignmentMode", name = "TwoAttachment" })),
		Position = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		MaxForce = P("number", 10000),
		MaxVelocity = P("number", 1e12),
		Responsiveness = P("number", 10),
		RigidityEnabled = P("boolean", false),
		ReactionForceEnabled = P("boolean", false),
		ApplyAtCenterOfMass = P("boolean", false),
	},
	AlignOrientation = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 23)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		Mode = P("Enum", TV("Enum", { enum = "OrientationAlignmentMode", name = "TwoAttachment" })),
		CFrame = P("CFrame", IDENTITY_CFRAME),
		MaxTorque = P("number", 10000),
		MaxAngularVelocity = P("number", 1e12),
		Responsiveness = P("number", 10),
		RigidityEnabled = P("boolean", false),
		ReactionTorqueEnabled = P("boolean", false),
		PrimaryAxisOnly = P("boolean", false),
		AlignType = P("Enum", TV("Enum", { enum = "AlignType", name = "AllAxes" })),
	},
	LinearVelocity = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 26)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		VectorVelocity = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		PlaneVelocity = P("Vector2", TV("Vector2", { 0, 0 })),
		LineVelocity = P("number", 0),
		VelocityConstraintMode = P("Enum", TV("Enum", { enum = "VelocityConstraintMode", name = "Vector" })),
		MaxForce = P("number", 1000),
		MaxAxesForce = P("Vector3", TV("Vector3", { 1000, 1000, 1000 })),
		MaxPlanarAxesForce = P("Vector2", TV("Vector2", { 1000, 1000 })),
		ForceLimitsEnabled = P("boolean", true),
		ForceLimitMode = P("Enum", TV("Enum", { enum = "ForceLimitMode", name = "Magnitude" })),
		RelativeTo = P("Enum", TV("Enum", { enum = "ActuatorRelativeTo", name = "World" })),
		LineDirection = P("Vector3", TV("Vector3", { 1, 0, 0 })),
		PrimaryTangentAxis = P("Vector3", TV("Vector3", { 1, 0, 0 })),
		SecondaryTangentAxis = P("Vector3", TV("Vector3", { 0, 1, 0 })),
		ReactionForceEnabled = P("boolean", true),
	},
	AngularVelocity = {
		Visible = P("boolean", false),
		Color = P("BrickColor", TV("BrickColor", 23)),
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		AngularVelocity = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		MaxTorque = P("number", 0),
		RelativeTo = P("Enum", TV("Enum", { enum = "ActuatorRelativeTo", name = "World" })),
		ReactionTorqueEnabled = P("boolean", false),
	},
	-- Pathfinding lokal (ADR-0058): default terverifikasi Lune
	-- Instance.new (Link IsBidirectional=true, Modifier
	-- PassThrough=false, Label=""). EmptyCutoff tidak terbaca
	-- refleksi Lune; 0,16 = default dokumentasi Roblox,
	-- disimpan saja (grid lokal tidak memakainya).
	PathfindingService = {
		EmptyCutoff = P("number", 0.16),
	},
	PathfindingLink = {
		Attachment0 = P("Ref", nil), Attachment1 = P("Ref", nil),
		Label = P("string", ""),
		IsBidirectional = P("boolean", true),
	},
	PathfindingModifier = {
		Label = P("string", ""),
		PassThrough = P("boolean", false),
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
		-- ADR-0043: default terverifikasi Lune Instance.new.
		GeographicLatitude = P("number", 41.7333),
		ShadowSoftness = P("number", 0.5),
		ExposureCompensation = P("number", 0),
	},
	Sky = {
		SkyboxBk = P("string", "rbxasset://textures/sky/sky512_bk.tex"),
		SkyboxDn = P("string", "rbxasset://textures/sky/sky512_dn.tex"),
		SkyboxFt = P("string", "rbxasset://textures/sky/sky512_ft.tex"),
		SkyboxLf = P("string", "rbxasset://textures/sky/sky512_lf.tex"),
		SkyboxRt = P("string", "rbxasset://textures/sky/sky512_rt.tex"),
		SkyboxUp = P("string", "rbxasset://textures/sky/sky512_up.tex"),
		SunTextureId = P("string", "rbxasset://sky/sun.jpg"),
		MoonTextureId = P("string", "rbxasset://sky/moon.jpg"),
		SunAngularSize = P("number", 21),
		MoonAngularSize = P("number", 11),
		CelestialBodiesShown = P("boolean", true),
		StarCount = P("number", 3000),
	},
	Atmosphere = {
		Density = P("number", 0.395),
		Offset = P("number", 0),
		Color = P("Color3", TV("Color3", { 0.7843, 0.6667, 0.4235 })),
		Decay = P("Color3", TV("Color3", { 0.3608, 0.2353, 0.0549 })),
		Glare = P("number", 0),
		Haze = P("number", 0),
	},
	-- ADR-0044: default terverifikasi Lune Instance.new 0.11.2.
	PostEffect = {
		Enabled = P("boolean", true),
	},
	ColorCorrectionEffect = {
		Brightness = P("number", 0),
		Contrast = P("number", 0),
		Saturation = P("number", 0),
		TintColor = P("Color3", TV("Color3", { 1, 1, 1 })),
	},
	BloomEffect = {
		Intensity = P("number", 0.4),
		Size = P("number", 24),
		Threshold = P("number", 0.95),
	},
	BlurEffect = {
		Size = P("number", 24),
	},
	DepthOfFieldEffect = {
		FarIntensity = P("number", 0.75),
		FocusDistance = P("number", 0.05),
		InFocusRadius = P("number", 10),
		NearIntensity = P("number", 0.75),
	},
	SunRaysEffect = {
		Intensity = P("number", 0.25),
		Spread = P("number", 1),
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
		PlaceVersion = P("number", 0),
		GameId = P("number", 0),
		JobId = P("string", ""),
	},
	Team = {
		TeamColor = P("BrickColor", TV("BrickColor", 194)),
		AutoAssignable = P("boolean", true),
	},
	-- Efek visual (ADR-0049, slice12): dirender host dari dirty
	-- per properti. Default terverifikasi Lune Instance.new
	-- (LightInfluence 0, Transparency Beam/Trail 0,5, Texture
	-- partikel sparkles bawaan). Sequence bertipe "any" toleran.
	Beam = {
		Attachment0 = P("Ref", nil),
		Attachment1 = P("Ref", nil),
		Width0 = P("number", 1),
		Width1 = P("number", 1),
		Color = P("any", WHITE_COLOR_SEQUENCE),
		Transparency = P("any", TV("NumberSequence",
			{ { 0, 0.5, 0 }, { 1, 0.5, 0 } })),
		FaceCamera = P("boolean", false),
		Enabled = P("boolean", true),
		Texture = P("string", ""),
		TextureLength = P("number", 1),
		TextureSpeed = P("number", 1),
		TextureMode = P("Enum",
			TV("Enum", { enum = "TextureMode", name = "Stretch" })),
		Segments = P("number", 10),
		CurveSize0 = P("number", 0),
		CurveSize1 = P("number", 0),
		LightEmission = P("number", 0),
		LightInfluence = P("number", 0),
		ZOffset = P("number", 0),
		Brightness = P("number", 1),
	},
	Trail = {
		Attachment0 = P("Ref", nil),
		Attachment1 = P("Ref", nil),
		Lifetime = P("number", 2),
		MinLength = P("number", 0.1),
		MaxLength = P("number", 0),
		Color = P("any", WHITE_COLOR_SEQUENCE),
		Transparency = P("any", TV("NumberSequence",
			{ { 0, 0.5, 0 }, { 1, 0.5, 0 } })),
		WidthScale = P("any", TV("NumberSequence",
			{ { 0, 1, 0 }, { 1, 1, 0 } })),
		FaceCamera = P("boolean", false),
		Enabled = P("boolean", true),
		Texture = P("string", ""),
		TextureLength = P("number", 1),
		TextureMode = P("Enum",
			TV("Enum", { enum = "TextureMode", name = "Stretch" })),
		LightEmission = P("number", 0),
		LightInfluence = P("number", 0),
		Brightness = P("number", 1),
	},
	ParticleEmitter = {
		Rate = P("number", 20),
		Lifetime = P("NumberRange",
			TV("NumberRange", { min = 5, max = 10 })),
		Speed = P("NumberRange", TV("NumberRange", { min = 5, max = 5 })),
		SpreadAngle = P("Vector2", TV("Vector2", { 0, 0 })),
		Enabled = P("boolean", true),
		Texture = P("string",
			"rbxasset://textures/particles/sparkles_main.dds"),
		Color = P("any", WHITE_COLOR_SEQUENCE),
		Size = P("any", TV("NumberSequence",
			{ { 0, 1, 0 }, { 1, 1, 0 } })),
		Squash = P("any", ZERO_NUMBER_SEQUENCE),
		Transparency = P("any", ZERO_NUMBER_SEQUENCE),
		Rotation = P("NumberRange",
			TV("NumberRange", { min = 0, max = 0 })),
		RotSpeed = P("NumberRange",
			TV("NumberRange", { min = 0, max = 0 })),
		Acceleration = P("Vector3", TV("Vector3", { 0, 0, 0 })),
		Drag = P("number", 0),
		LockedToPart = P("boolean", false),
		LightEmission = P("number", 0),
		LightInfluence = P("number", 0),
		ZOffset = P("number", 0),
		VelocityInheritance = P("number", 0),
		EmissionDirection = P("Enum",
			TV("Enum", { enum = "NormalId", name = "Top" })),
		Shape = P("Enum", TV("Enum",
			{ enum = "ParticleEmitterShape", name = "Box" })),
		ShapeStyle = P("Enum", TV("Enum",
			{ enum = "ParticleEmitterShapeStyle", name = "Volume" })),
		ShapeInOut = P("Enum", TV("Enum",
			{ enum = "ParticleEmitterShapeInOut", name = "Outward" })),
		ShapePartial = P("number", 1),
		TimeScale = P("number", 1),
		FlipbookLayout = P("Enum", TV("Enum",
			{ enum = "ParticleFlipbookLayout", name = "None" })),
		FlipbookMode = P("Enum", TV("Enum",
			{ enum = "ParticleFlipbookMode", name = "Loop" })),
		FlipbookStartRandom = P("boolean", false),
		WindAffectsDrag = P("boolean", false),
	},
	-- Preset klasik (ADR-0056): default terverifikasi Lune
	-- Instance.new. Sparkles.Color deprecated alias SparkleColor:
	-- satu nilai backing (tulis satu menyinkronkan pasangan),
	-- encode dirty memilih penulis terakhir (changed).
	Fire = {
		Enabled = P("boolean", true),
		Color = P("Color3", TV("Color3",
			{ 0.92549026, 0.54509807, 0.27450982 })),
		SecondaryColor = P("Color3", TV("Color3",
			{ 0.54509807, 0.3137255, 0.21568629 })),
		Heat = P("number", 9),
		Size = P("number", 5),
		TimeScale = P("number", 1),
	},
	Smoke = {
		Enabled = P("boolean", true),
		Color = P("Color3", TV("Color3", { 1, 1, 1 })),
		Opacity = P("number", 0.5),
		RiseVelocity = P("number", 1),
		Size = P("number", 1),
		TimeScale = P("number", 1),
	},
	Sparkles = {
		Enabled = P("boolean", true),
		SparkleColor = P("Color3", TV("Color3",
			{ 0.5647059, 0.098039225, 1 })),
		Color = P("Color3", TV("Color3",
			{ 0.5647059, 0.098039225, 1 })),
		TimeScale = P("number", 1),
	},
	UIGradient = {
		Color = P("any", WHITE_COLOR_SEQUENCE),
		Transparency = P("any", ZERO_NUMBER_SEQUENCE),
		Rotation = P("number", 0),
		Enabled = P("boolean", true),
		Offset = P("Vector2", TV("Vector2", { 0, 0 })),
	},
	UIScale = {
		Scale = P("number", 1),
	},
	CanvasGroup = {
		ClipsDescendants = P("boolean", true),
		GroupTransparency = P("number", 0),
		GroupColor3 = P("Color3", TV("Color3", { 1, 1, 1 })),
	},
	UIAspectRatioConstraint = {
		AspectRatio = P("number", 1),
		AspectType = P("Enum",
			TV("Enum", { enum = "AspectType", name = "FitWithinMaxSize" })),
		DominantAxis = P("Enum",
			TV("Enum", { enum = "DominantAxis", name = "Width" })),
	},
	UISizeConstraint = {
		-- MaxSize default Roblox = (inf, inf); JSON snapshot/DomHud
		-- memperlakukan nilai sangat besar sebagai tak terbatas.
		MaxSize = P("Vector2", TV("Vector2", { 1e9, 1e9 })),
		MinSize = P("Vector2", TV("Vector2", { 0, 0 })),
	},
	UITextSizeConstraint = {
		MaxTextSize = P("number", 100),
		MinTextSize = P("number", 1),
	},
	ScrollingFrame = {
		ClipsDescendants = P("boolean", true),
		CanvasSize = P("UDim2", TV("UDim2", { 0, 0, 2, 0 })),
		CanvasPosition = P("Vector2", TV("Vector2", { 0, 0 })),
		ScrollBarThickness = P("number", 12),
		ScrollingEnabled = P("boolean", true),
		AutomaticCanvasSize = P("Enum",
			TV("Enum", { enum = "AutomaticSize", name = "None" })),
		-- Scrolling advanced (ADR-0054; default Lune).
		ScrollingDirection = P("Enum", TV("Enum",
			{ enum = "ScrollingDirection", name = "XY" })),
		ElasticBehavior = P("Enum", TV("Enum",
			{ enum = "ElasticBehavior", name = "WhenScrollable" })),
		ScrollBarImageColor3 = P("Color3", TV("Color3", { 1, 1, 1 })),
		ScrollBarImageTransparency = P("number", 0),
		TopImage = P("string",
			"rbxasset://textures/ui/Scroll/scroll-top.png"),
		MidImage = P("string",
			"rbxasset://textures/ui/Scroll/scroll-middle.png"),
		BottomImage = P("string",
			"rbxasset://textures/ui/Scroll/scroll-bottom.png"),
		VerticalScrollBarPosition = P("Enum", TV("Enum",
			{ enum = "VerticalScrollBarPosition", name = "Right" })),
		VerticalScrollBarInset = P("Enum", TV("Enum",
			{ enum = "ScrollBarInset", name = "None" })),
		HorizontalScrollBarInset = P("Enum", TV("Enum",
			{ enum = "ScrollBarInset", name = "None" })),
	},
	-- ViewportFrame (ADR-0054; default Lune Instance.new,
	-- ImageTransparency=0). CurrentCamera = Ref Camera anak;
	-- scene WorldModel/Model/BasePart dirender host DOM canvas.
	ViewportFrame = {
		CurrentCamera = P("Ref", nil),
		Ambient = P("Color3",
			TV("Color3", { 0.78431374, 0.78431374, 0.78431374 })),
		LightColor = P("Color3",
			TV("Color3", { 0.54901963, 0.54901963, 0.54901963 })),
		LightDirection = P("Vector3", TV("Vector3", { -1, -1, -1 })),
		ImageColor3 = P("Color3", TV("Color3", { 1, 1, 1 })),
		ImageTransparency = P("number", 0),
	},
	WorldModel = {},
	UserInputService = {
		-- Slice18 (ADR-0055): kapabilitas diisi host lewat
		-- setInputCapabilities (read-only untuk script, kecuali
		-- MouseBehavior/MouseDeltaSensitivity/MouseIcon/
		-- MouseIconEnabled/OverrideMouseIconBehavior yang
		-- memang ditulis script dan masuk dirty input host).
		-- Default Lune tidak terbaca refleksi (missing default
		-- value) — default di bawah pilihan runner desktop,
		-- dicatat ADR, bukan klaim paritas Studio.
		TouchEnabled = P("boolean", false),
		KeyboardEnabled = P("boolean", true),
		MouseEnabled = P("boolean", true),
		GamepadEnabled = P("boolean", false),
		AccelerometerEnabled = P("boolean", false),
		GyroscopeEnabled = P("boolean", false),
		VREnabled = P("boolean", false),
		MouseBehavior = P("Enum", TV("Enum",
			{ enum = "MouseBehavior", name = "Default" })),
		MouseDeltaSensitivity = P("number", 1),
		MouseIcon = P("string", ""),
		MouseIconEnabled = P("boolean", true),
		OverrideMouseIconBehavior = P("Enum", TV("Enum",
			{ enum = "OverrideMouseIconBehavior", name = "None" })),
		PreferredInput = P("Enum", TV("Enum",
			{ enum = "PreferredInput", name = "KeyboardAndMouse" })),
		OnScreenKeyboardVisible = P("boolean", false),
		ModalEnabled = P("boolean", false),
	},
	ContextActionService = {},
	-- slice76: properti StarterGui nyata.
	-- ResetPlayerGuiOnSpawn=false menahan re-clone
	-- PlayerGui saat respawn (mengalahkan
	-- ScreenGui.ResetOnSpawn); ScreenOrientation
	-- state lokal (host tidak memutar layar),
	-- default LandscapeSensor.
	StarterGui = {
		ResetPlayerGuiOnSpawn = P("boolean", true),
		ScreenOrientation = P("Enum", TV("Enum",
			{ enum = "ScreenOrientation",
				name = "LandscapeSensor" })),
		-- slice77: GUI pengembangan Studio; state
		-- lokal (host tidak merender dev GUI).
		ShowDevelopmentGui = P("boolean", true),
	},
	-- slice76: orientasi runtime PlayerGui, awal
	-- disalin dari StarterGui saat bootstrap.
	PlayerGui = {
		ScreenOrientation = P("Enum", TV("Enum",
			{ enum = "ScreenOrientation",
				name = "LandscapeSensor" })),
		-- slice77: transparansi topbar 0..1; state
		-- lokal (topbar Roblox tidak dirender host).
		TopbarTransparency = P("number", 0),
	},
	-- slice67: objek GUI terpilih (gamepad/selection);
	-- tulis divalidasi + SelectionGained/Lost di
	-- setPropertyValue, Destroy/Selectable=false
	-- membersihkan seleksi.
	GuiService = {
		SelectedObject = P("Ref", nil),
		-- slice69: gate navigasi DPad/panah slice68;
		-- false = arah tidak memindahkan seleksi
		-- (assign SelectedObject eksplisit tetap).
		GuiNavigationEnabled = P("boolean", true),
		-- slice71: auto-select kandidat pertama saat
		-- navigasi DPad/panah dimulai tanpa
		-- SelectedObject; false = tetap nil.
		AutoSelectGuiEnabled = P("boolean", true),
		-- slice73: gambar seleksi kustom; nil/GuiObject
		-- hidup, Destroy membersihkan (tanpa render host).
		SelectionImageObject = P("Ref", nil),
		-- slice82: Rect area topbar yang tidak
		-- terhalang; topbar Roblox tidak dirender
		-- host dan GetGuiInset nol, jadi Rect nol
		-- read-only (tulis ditolak, authored
		-- dibuang saat hidrasi).
		TopbarInset = P("Rect", TV("Rect",
			{ min = { 0, 0 }, max = { 0, 0 } })),
		-- slice83: menu Roblox tidak dirender host,
		-- jadi selalu false read-only lokal (tulis
		-- ditolak, authored dibuang saat hidrasi).
		MenuIsOpen = P("boolean", false),
		-- slice84/87: nama resmi Roblox
		-- ReducedMotionEnabled (pakai d); slice84
		-- sempat mengekspos ReduceMotionEnabled.
		-- Keputusan slice87: nama resmi utama,
		-- nama lama dipertahankan sebagai alias
		-- legacy eksplisit semantik identik.
		-- Preferensi pengguna tidak tersedia di
		-- host web: selalu false read-only lokal
		-- (tulis ditolak, authored dibuang).
		ReducedMotionEnabled = P("boolean", false),
		ReduceMotionEnabled = P("boolean", false),
		-- slice85: preferensi ukuran teks pengguna
		-- tidak tersedia di host web ini, jadi
		-- selalu Medium read-only lokal (tulis
		-- ditolak, authored dibuang saat hidrasi).
		PreferredTextSize = P("Enum", TV("Enum",
			{ enum = "PreferredTextSize",
				name = "Medium" })),
		-- slice86: preferensi transparansi latar
		-- pengguna tidak tersedia di host web ini,
		-- jadi selalu 1 (default) read-only lokal
		-- (tulis ditolak, authored dibuang).
		PreferredTransparency = P("number", 1),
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
-- Registry hidup untuk snapshot host (T11 perf): promptSnapshot /
-- guiSnapshot tidak lagi memindai 9630 record tiap refresh.
local promptRecords = {}
local worldGuiRecords = {}
local function registerLiveRecord(record)
	if record.className == "ProximityPrompt" then
		promptRecords[record] = true
	elseif record.className == "BillboardGui"
		or record.className == "SurfaceGui" then
		worldGuiRecords[record] = true
	end
end
local proxyToRecord = {}
-- V9 replikasi server->client: record yang berubah sejak drain
-- terakhir (property/parent/name/atribut/tag/destroy). Drain di
-- konteks server menyaring ancestry yang tereplikasi Roblox
-- (Workspace/ReplicatedStorage/ReplicatedFirst/Lighting/PlayerGui)
-- dan host menerapkannya ke konteks client sebelum client step.
-- Tanpa ini RemoteEvent/Folder yang dibuat server runtime
-- (KebunAction/KebunState) tidak pernah terlihat client dan
-- LocalScript macet di WaitForChild — HUD Kebun hilang total.
-- Satu tabel state (bukan banyak local): chunk bootstrap dekat
-- limit 200 local register Luau.
-- Delta per-field (fix loop1 Dot PR#47 P1): mark mencatat field
-- yang benar-benar berubah server (prop/atribut/tag/name/parent/
-- ancestry/destroy); drain mengirim snapshot penuh hanya saat
-- instance pertama kali tereplikasi (create), sesudahnya delta
-- saja — state lokal client (Visible disembunyikan LocalScript,
-- atribut/tag lokal) tidak ditimpa update server yang tak terkait.
local replicationState = {
	set = {}, order = {}, ids = {}, deltas = {},
	-- Ref belum ter-resolve lintas batch (fix loop2 Dot PR#47
	-- P2): kunci recordId+kind+field -> {record,key,id,kind}.
	pendingRefs = {},
}
function replicationState.mark(record, kind, key)
	if CONTEXT_NAME ~= "server" then return end
	-- UIPageLayout.CurrentPage NotReplicated (Roblox):
	-- state halaman lokal tiap runtime, tidak menyeberang
	-- server->client (Dot PR108 R1 P2).
	if kind == "prop" and key == "CurrentPage"
		and record.className == "UIPageLayout" then
		return
	end
	local delta = replicationState.deltas[record]
	if delta == nil then
		delta = { props = {}, attrs = {}, tags = {} }
		replicationState.deltas[record] = delta
	end
	if kind == "prop" then
		delta.props[key] = true
	elseif kind == "attr" then
		delta.attrs[key] = true
	elseif kind == "tag" then
		delta.tags[key] = true
	elseif kind ~= nil then
		delta[kind] = true
	end
	if replicationState.set[record] then return end
	replicationState.set[record] = true
	table.insert(replicationState.order, record)
end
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
	-- Slice57: tombol kanan + wheel GuiObject host.
	MouseButton2Click = true, MouseButton2Down = true,
	MouseButton2Up = true,
	MouseWheelForward = true, MouseWheelBackward = true,
	-- T11: RunService frame signals (di-fire __tweenStep),
	-- BindableEvent.Event, input (UserInputService + GuiObject;
	-- host belum me-wire input fisik, sinyal connectable saja).
	Heartbeat = true, RenderStepped = true, Stepped = true,
	Event = true,
	InputBegan = true, InputEnded = true, InputChanged = true,
	-- Event input slice18 (ADR-0055) UserInputService;
	-- TouchTap juga GuiObject sejak slice58.
	TouchStarted = true, TouchMoved = true, TouchEnded = true,
	TouchTap = true, TouchTapInWorld = true,
	TouchLongPress = true, -- slice59 UIS, slice63 GuiObject
	TouchSwipe = true, -- slice60 UIS + GuiObject
	TouchPinch = true, -- slice61 UIS, slice64 GuiObject
	TouchRotate = true, -- slice62 UIS, slice65 GuiObject
	LastInputTypeChanged = true, GamepadConnected = true,
	GamepadDisconnected = true, WindowFocused = true,
	WindowFocusReleased = true, TextBoxFocused = true,
	TextBoxFocusReleased = true, JumpRequest = true,
	-- Event Sound (ADR-0051).
	Ended = true, Loaded = true, Paused = true, Played = true,
	Resumed = true, Stopped = true, DidLoop = true,
	-- Event animasi (ADR-0052).
	KeyframeReached = true, AnimationPlayed = true,
	AnimationStopped = true,
	MouseEnter = true, MouseLeave = true, MouseMoved = true,
	-- slice67: seleksi GuiObject (GuiService.
	-- SelectedObject).
	SelectionGained = true, SelectionLost = true,
	-- TextBox editable (ADR-0054).
	Focused = true, FocusLost = true,
	-- Event UIPageLayout (slice41).
	PageEnter = true, PageLeave = true,
	-- slice74: StarterGui CoreGui state lokal.
	CoreGuiChangedSignal = true,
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
	MouseButton2Click = "GuiButton", MouseButton2Down = "GuiButton",
	MouseButton2Up = "GuiButton",
	Paused = "Sound", Resumed = "Sound",
	KeyframeReached = "AnimationTrack",
	Heartbeat = "RunService", RenderStepped = "RunService",
	Stepped = "RunService", Event = "BindableEvent",
	TouchStarted = "UserInputService",
	TouchMoved = "UserInputService",
	TouchEnded = "UserInputService",
	TouchTap = "UserInputService",
	TouchTapInWorld = "UserInputService",
	TouchLongPress = "UserInputService",
	TouchSwipe = "UserInputService",
	TouchPinch = "UserInputService",
	TouchRotate = "UserInputService",
	LastInputTypeChanged = "UserInputService",
	GamepadConnected = "UserInputService",
	GamepadDisconnected = "UserInputService",
	WindowFocused = "UserInputService",
	WindowFocusReleased = "UserInputService",
	TextBoxFocused = "UserInputService",
	TextBoxFocusReleased = "UserInputService",
	JumpRequest = "UserInputService",
	PageEnter = "UIPageLayout", PageLeave = "UIPageLayout",
	SelectionGained = "GuiObject",
	SelectionLost = "GuiObject",
	CoreGuiChangedSignal = "StarterGui",
}
local function eventAllowed(record, key)
	if not EVENT_NAMES[key] then return false end
	if key == "InputBegan" or key == "InputEnded"
		or key == "InputChanged" then
		return record.className == "UserInputService"
			or isAClass(record.className, "GuiObject")
	end
	-- Slice58/60/63/64/65: TouchTap/TouchSwipe/
	-- TouchLongPress/TouchPinch/TouchRotate
	-- GuiObject + UserInputService
	-- (TouchTapInWorld tetap UIS saja).
	if key == "TouchTap" or key == "TouchSwipe"
		or key == "TouchLongPress"
		or key == "TouchPinch"
		or key == "TouchRotate" then
		return record.className == "UserInputService"
			or isAClass(record.className, "GuiObject")
	end
	if key == "MouseEnter" or key == "MouseLeave"
		or key == "MouseMoved"
		or key == "MouseWheelForward"
		or key == "MouseWheelBackward" then
		return isAClass(record.className, "GuiObject")
	end
	if key == "Focused" or key == "FocusLost" then
		return record.className == "TextBox"
	end
	if key == "Loaded" then
		return record.className == "Sound"
			or record.className == "DataModel"
	end
	if key == "Ended" or key == "DidLoop" or key == "Played"
		or key == "Stopped" then
		return record.className == "Sound"
			or record.className == "AnimationTrack"
			or (key == "Stopped"
				and record.className == "UIPageLayout")
	end
	if key == "AnimationPlayed" or key == "AnimationStopped" then
		return record.className == "Animator"
			or record.className == "AnimationController"
			or record.className == "Humanoid"
	end
	local cls = EVENT_CLASS[key]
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

-- slice67/Dot PR140 R1 P2: pasangan SelectionLost/
-- Gained diturunkan dari seleksi yang benar-benar
-- terumumkan (_selectionAnnounced: terakhir Gained
-- belum Lost), bukan pasangan lama/baru per write.
-- Changed fire sebelum fase seleksi, jadi callback
-- reentrant bisa mengganti nilai lagi (A->B lalu C):
-- B hanya nilai intermediate, tidak pernah gained
-- focus, maka tanpa Gained/Lost; transisi committed
-- A->C fire Lost(A) lalu Gained(C) tepat sekali.
-- Drain loop: callback Lost/Gained yang memilih
-- objek lain tidak fire bersarang (flag announcing),
-- loop luar menilai ulang nilai terkini sampai
-- announced == SelectedObject, jadi urutan selalu
-- Lost sebelum Gained berikutnya dan tidak ada
-- Lost tanpa Gained pasangan.
-- (tanpa local chunk baru: limit register bootstrap)
pathApi.announceSelection = function(guiService)
	if guiService._selectionAnnouncing then
		return
	end
	guiService._selectionAnnouncing = true
	local ok, err = pcall(function()
		while true do
			local currentValue = guiService.properties
				.SelectedObject
			local current = currentValue ~= nil
				and proxyToRecord[currentValue] or nil
			local announced = guiService
				._selectionAnnounced
			if announced == current then
				break
			end
			if announced ~= nil then
				guiService._selectionAnnounced = nil
				-- Dot PR140 R2 P2: announced self-Destroy
				-- di callback Gained; cleanup Destroy
				-- menunda clear SelectionLost (sinyal
				-- disimpan di GuiService) supaya terminal
				-- Lost ini tetap terkirim tepat sekali
				-- sesudah Destroy selesai, baru diputus.
				local deferred = guiService
					._selectionDeferredLostSignal
				if deferred ~= nil and guiService
					._selectionDeferredLostRecord
					== announced then
					deferred:Fire()
					-- clearSignal lokal dideklarasikan
					-- sesudah blok ini; putus inline.
					local waiters = deferred._waiters
					deferred._waiters = {}
					for _, connection in
						deferred._connections do
						connection.Connected = false
					end
					deferred._connections = {}
					for _, co in waiters do
						SchedulerLib._resume(co, nil)
					end
					guiService
						._selectionDeferredLostSignal = nil
					guiService
						._selectionDeferredLostRecord = nil
				else
					fireSignal(announced,
						"SelectionLost")
				end
			else
				guiService._selectionAnnounced = current
				fireSignal(current, "SelectionGained")
			end
		end
	end)
	guiService._selectionAnnouncing = false
	if not ok then
		-- Callback Gained/Lost error sesudah Destroy
		-- menunda clear: jangan tinggalkan sinyal/
		-- announced basi untuk drain berikutnya.
		local deferred = guiService
			._selectionDeferredLostSignal
		if deferred ~= nil then
			if guiService._selectionAnnounced
				== guiService
					._selectionDeferredLostRecord then
				guiService._selectionAnnounced = nil
			end
			local waiters = deferred._waiters
			deferred._waiters = {}
			for _, connection in deferred._connections do
				connection.Connected = false
			end
			deferred._connections = {}
			for _, co in waiters do
				SchedulerLib._resume(co, nil)
			end
			guiService._selectionDeferredLostSignal = nil
			guiService._selectionDeferredLostRecord = nil
		end
		error(err, 0)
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
-- State input fisik host (slice18 ADR-0055): satu tabel
-- (chunk dekat batas 200 local), diisi dispatch fireUserInput
-- dari main.ts. keys/mouseButtons/gamepadButtons = set nama
-- yang sedang ditahan; held = urutan deterministik input
-- aktif untuk Cancel saat blur/unbind; actions = binding
-- ContextActionService per nama; dirtySeq naik tiap mutasi
-- yang host harus terapkan (cursor/capture/tombol sentuh).
local inputState = {
	keys = {}, mouseButtons = {}, gamepadButtons = {},
	mouse = { x = 0, y = 0 }, delta = { x = 0, y = 0 },
	lastType = "None", preferred = "KeyboardAndMouse",
	actions = {}, actionSeq = 0, dirtySeq = 0, bindingGen = 0,
	lastModalEnabled = false, -- slice66 sync snapshot
	held = {}, heldByKey = {}, touches = {},
	gamepads = {}, focusedTextBox = nil, windowFocused = true,
	-- Ownership InputBegan GUI per instance+pointer
	-- (Dot PR128 P2): terminal mengikuti Begin yang
	-- benar-benar dipancarkan, bukan Active saat release.
	guiInputOwners = {},
	-- Ownership TouchTap GuiObject slice58 per
	-- instance+pointer: dicatat saat down Touch gate
	-- Active, maxDist diperbarui move/up, ditandai ended
	-- saat up, dikonsumsi fase tap DomHud (kualifikasi
	-- durasi/jarak gesture di host). Cancel menghapus.
	guiTouchTapOwners = {},
	-- TouchPinch UIS slice61 + GuiObject slice64:
	-- pasangan sentuhan aktif {a, b, startDist,
	-- lastScale, lastTime, processed, guiId,
	-- guiOwnerA/B + kuncinya, guiBegan} atau nil;
	-- Begin/Change/End/Cancel tepat sekali.
	pinch = nil,
	-- TouchRotate UIS slice62: pasangan sentuhan
	-- aktif {a, b, startAngle, lastRotation,
	-- lastTime, processed} atau nil.
	rotate = nil,
}
local inputApi = {}
local dirtyOrder = {}
local suppressDirty = 0
-- Alias BodyColors per grup (Dot PR75 P2): *Color (BrickColor)
-- dan *Color3 (Color3) adalah dua nama satu warna grup.
-- Penulis terakhir menang: tulis satu alias mengkanonisasi
-- pasangannya (BrickColor -> RGB palet, Color3 -> BrickColor
-- terdekat palet subset yang sama dengan BRICK_COLORS renderer
-- di src/render/materials.ts), dan urutan `changed` dirty
-- mengkodekan urutan tulis terakhir (markDirty memindah kunci
-- BodyColors yang ditulis ulang ke ekor) supaya drain satu
-- flush A/B/A maupun B/A/B diterapkan renderer persis penulis
-- terakhirnya, grup lain tidak ikut berubah. Tulis alias
-- bernilai sama pun penulis terakhir bila pasangannya berubah
-- (loop2); no-op hanya bila alias + pasangan tidak berubah.
-- Satu local chunk saja (batas local Luau): palet+helper
-- alias dibungkus IIFE, ekspor { alias, value, groups }.
local bodyColorAliasApi = (function()
	local GROUPS = {
		Head = true, Torso = true, LeftArm = true, RightArm = true,
		LeftLeg = true, RightLeg = true,
	}
	-- { number, r, g, b } sRGB 0-255, urut number (tie terdekat
	-- deterministik: number terkecil; RGB persis milik BrickColor
	-- lama dipertahankan supaya duplikat RGB 154/217 tidak bergeser).
	local RGB = {
		{ 1, 242, 243, 243 }, { 5, 215, 197, 153 },
		{ 9, 232, 186, 200 }, { 11, 128, 187, 219 },
		{ 18, 204, 142, 105 }, { 21, 196, 40, 28 },
		{ 23, 13, 105, 172 }, { 24, 245, 205, 48 },
		{ 26, 27, 42, 53 }, { 28, 40, 127, 71 },
		{ 37, 75, 151, 75 }, { 38, 160, 95, 53 },
		{ 45, 180, 210, 228 }, { 101, 218, 134, 122 },
		{ 102, 110, 153, 201 }, { 104, 107, 50, 124 },
		{ 105, 226, 155, 64 }, { 106, 218, 133, 65 },
		{ 107, 0, 143, 156 }, { 119, 164, 189, 71 },
		{ 125, 234, 184, 146 }, { 141, 39, 70, 44 },
		{ 151, 120, 144, 130 }, { 153, 149, 121, 119 },
		{ 154, 124, 92, 70 }, { 192, 105, 64, 40 },
		{ 194, 163, 162, 165 }, { 199, 99, 95, 98 },
		{ 208, 229, 228, 223 }, { 217, 124, 92, 70 },
		{ 226, 253, 234, 168 }, { 1001, 248, 248, 248 },
		{ 1002, 205, 205, 205 }, { 1003, 17, 17, 17 },
		{ 1004, 255, 0, 0 }, { 1005, 170, 85, 0 },
		{ 1006, 170, 0, 170 }, { 1010, 0, 32, 96 },
		{ 1011, 0, 255, 0 }, { 1012, 170, 102, 0 },
		{ 1013, 255, 204, 102 }, { 1014, 204, 204, 204 },
		{ 1015, 0, 255, 255 }, { 1016, 255, 0, 255 },
		{ 1017, 255, 255, 0 },
	}
	local byNumber = {}
	for _, entry in RGB do
		byNumber[entry[1]] = entry
	end
	local function alias(key)
		if type(key) ~= "string" then return nil end
		local group = string.match(key, "^(%a+)Color3$")
		if group ~= nil and GROUPS[group] then
			return group, true
		end
		group = string.match(key, "^(%a+)Color$")
		if group ~= nil and GROUPS[group] then
			return group, false
		end
		return nil
	end
	local function nearest(r, g, b, keepNumber)
		local keep = keepNumber ~= nil
			and byNumber[keepNumber] or nil
		if keep ~= nil and r == keep[2] / 255 and g == keep[3] / 255
			and b == keep[4] / 255 then
			return keepNumber
		end
		local bestNumber, bestDist = nil, math.huge
		for _, entry in RGB do
			local dr = r - entry[2] / 255
			local dg = g - entry[3] / 255
			local db = b - entry[4] / 255
			local dist = dr * dr + dg * dg + db * db
			if dist < bestDist then
				bestDist = dist
				bestNumber = entry[1]
			end
		end
		return bestNumber
	end
	-- Nilai kanonis pasangan alias untuk tulis `key` = `value` pada
	-- BodyColors; nil bila bukan alias atau BrickColor di luar
	-- palet subset (renderer juga tidak mengenal RGB-nya).
	local function value(record, key, val)
		local group, isColor3 = alias(key)
		if group == nil then return nil end
		local data = typedData[val]
		if data == nil then return nil end
		if isColor3 then
			local stored = record.properties[group .. "Color"]
			local keepNumber = stored ~= nil and typedData[stored] ~= nil
				and typedData[stored].number or nil
			if keepNumber == nil then
				local spec = schemaFor("BodyColors")[group .. "Color"]
				if spec ~= nil and type(spec.default) == "table" then
					keepNumber = spec.default.value
				end
			end
			return group .. "Color", makeTyped("BrickColor", {
				number = nearest(data.r, data.g, data.b, keepNumber),
			})
		end
		local rgb = byNumber[data.number]
		if rgb == nil then return nil end
		return group .. "Color3", makeTyped("Color3", {
			r = rgb[2] / 255, g = rgb[3] / 255, b = rgb[4] / 255,
		})
	end
	return { alias = alias, value = value, groups = GROUPS }
end)()
-- Antrean Humanoid:MoveTo (T10): script hanya mencatat niat;
-- host bridge yang mensimulasikan gerak AABB (NPC) / controller
-- (player) dan mem-fire MoveToFinished. Satu request per Humanoid:
-- MoveTo baru menggantikan yang lama TANPA MoveToFinished untuk
-- yang lama (semantik Roblox, gate T10).
-- Satu local untuk antrean+indeks MoveTo (chunk di batas
-- local Luau; slot bebas dipakai animationApi ADR-0052).
local moveState = { queue = {}, byHumanoid = {} }
local playerRecord = nil
local characterRecord = nil
local humanoidRecord = nil
local hrpRecord = nil
local respawnCharacter -- forward, diisi blok Player T08
local resetGuiOnSpawn -- forward T09, diisi blok PlayerGui
local runLocalScriptsIn -- forward T09, diisi runner script
local DIRTY_KEYS = {
	CFrame = true, Position = true, Size = true, Color = true,
	Transparency = true, LocalTransparencyModifier = true,
	Material = true, CastShadow = true,
	MeshId = true, TextureID = true, TextureId = true, DoubleSided = true,
	CollisionFidelity = true, RenderFidelity = true, MeshType = true,
	Scale = true, Offset = true, VertexColor = true, Bevel = true, Bulge = true,
	-- CanQuery ikut dirty (Dot PR76 P2): toggle CanQuery saja
	-- tanpa CFrame harus sampai ke bridge, kalau tidak grid
	-- occlusion label + kamera memakai nilai basi selamanya
	-- (props drain sudah membawa CanQuery, tapi markDirty
	-- memfilternya di sini).
	CanCollide = true, CanTouch = true, CanQuery = true,
	WalkSpeed = true, JumpHeight = true, Health = true, RigType = true,
	-- Registry lampu mengikuti create/update/reparent/destroy.
	Brightness = true, Range = true, Enabled = true,
	Angle = true, Face = true, Shadows = true,
	-- Model.PrimaryPart: jangkar lampu di bawah Model.
	PrimaryPart = true,
	-- Ancestry/destroy eksplisit (Dot PR#9 loop 2): host merge
	-- per-property dari daftar `changed`, jadi Parent/Destroyed
	-- harus tercatat sebagai key, bukan entry tanpa key.
	Parent = true, Destroyed = true, Name = true,
	-- Efek visual (ADR-0049): key hanya ada di skema efek, jadi
	-- aman berbagi tabel dengan part/lampu (set di kelas lain
	-- ditolak skema sebelum markDirty).
	Texture = true, LightEmission = true, LightInfluence = true,
	ZOffset = true, Rate = true, Lifetime = true, Speed = true,
	SpreadAngle = true, Acceleration = true, Drag = true,
	LockedToPart = true, VelocityInheritance = true,
	EmissionDirection = true, Shape = true, ShapeStyle = true,
	ShapeInOut = true, ShapePartial = true, Squash = true,
	Rotation = true, RotSpeed = true, TimeScale = true,
	FlipbookLayout = true, Attachment0 = true, Attachment1 = true,
	Width0 = true, Width1 = true, CurveSize0 = true,
	CurveSize1 = true, Segments = true, TextureLength = true,
	TextureSpeed = true, TextureMode = true, FaceCamera = true,
	MinLength = true, MaxLength = true, WidthScale = true,
	Emit = true,
	-- Preset Fire/Smoke/Sparkles (ADR-0056).
	SecondaryColor = true, Heat = true, Opacity = true,
	RiseVelocity = true, SparkleColor = true,
	-- Audio lokal (ADR-0051): properti + perintah Play/Stop/
	-- Pause/Resume sebagai key changed eksplisit.
	SoundId = true, Volume = true, PlaybackSpeed = true,
	Looped = true, Playing = true, TimePosition = true,
	RollOffMode = true, RollOffMinDistance = true,
	RollOffMaxDistance = true, SoundGroup = true,
	RolloffScale = true,
	Play = true, Stop = true, Pause = true, Resume = true,
	-- Animasi lokal (ADR-0052).
	AnimationId = true, Loop = true, Priority = true,
	AuthoredHipHeight = true, Time = true, Weight = true,
	EasingStyle = true, EasingDirection = true, Value = true,
	LoadAnimation = true, AdjustSpeed = true, AdjustWeight = true,
	-- Constraint physics (ADR-0053).
	Anchored = true, Massless = true,
	AssemblyLinearVelocity = true, AssemblyAngularVelocity = true,
	Velocity = true, RotVelocity = true, Gravity = true,
	FallenPartsDestroyHeight = true,
	Part0 = true, Part1 = true,
	ActuatorType = true, AngularActuatorType = true,
	AngularSpeed = true,
	LimitsEnabled = true, AngularLimitsEnabled = true,
	LowerAngle = true, UpperAngle = true, MotorMaxTorque = true,
	MotorMaxAcceleration = true, MotorMaxAngularAcceleration = true,
	MotorMaxForce = true, Restitution = true,
	AngularRestitution = true, ServoMaxTorque = true,
	ServoMaxForce = true, TargetAngle = true,
	TargetPosition = true, AngularResponsiveness = true,
	Radius = true, Visible = true, Coils = true, Damping = true,
	FreeLength = true, MaxForce = true, MaxLength = true,
	MinLength = true, Stiffness = true, Thickness = true,
	Length = true, WinchEnabled = true, WinchForce = true,
	WinchResponsiveness = true, WinchSpeed = true,
	WinchTarget = true, LimitAngle0 = true, LimitAngle1 = true,
	MaxFrictionTorque = true, TwistLimitsEnabled = true,
	TwistLowerAngle = true, TwistUpperAngle = true,
	LowerLimit = true, UpperLimit = true, InclinationAngle = true,
	RelativeTo = true, Torque = true,
	-- Mover lokal (ADR-0057).
	Force = true, P = true, D = true, Mode = true,
	MaxVelocity = true, MaxAngularVelocity = true,
	Responsiveness = true, RigidityEnabled = true,
	ReactionForceEnabled = true, ReactionTorqueEnabled = true,
	ApplyAtCenterOfMass = true, PrimaryAxisOnly = true,
	AlignType = true, VectorVelocity = true,
	PlaneVelocity = true, LineVelocity = true,
	VelocityConstraintMode = true, ForceLimitsEnabled = true,
	ForceLimitMode = true, MaxAxesForce = true,
	MaxPlanarAxesForce = true, LineDirection = true,
	PrimaryTangentAxis = true, SecondaryTangentAxis = true,
	MaxTorque = true, AngularVelocity = true,
	-- Pathfinding lokal (ADR-0058).
	Label = true, PassThrough = true,
	IsBidirectional = true, EmptyCutoff = true,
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
	UITableLayout = true, UIPageLayout = true,
	UIGradient = true, UIScale = true, UIFlexItem = true,
	UIAspectRatioConstraint = true, UISizeConstraint = true,
	UITextSizeConstraint = true, ViewportFrame = true,
}
local function isGuiClass(className)
	return GUI_CLASSES[className] == true
end
-- Scene ViewportFrame (ADR-0054): mutasi part/camera di dalam
-- viewport adalah dirty GUI (snapshot canvas host), bukan
-- dirty dunia Workspace.
local function inViewportFrame(record)
	local cursor = record.parent
	local guard = 0
	while cursor ~= nil and guard < 64 do
		guard += 1
		if cursor.className == "ViewportFrame" then return true end
		cursor = cursor.parent
	end
	-- CurrentCamera authored di luar subtree viewport tetap
	-- menggerakkan scene: mutasinya dirty GUI.
	if record.className == "Camera" then
		for _, candidate in recordsById do
			if candidate.className == "ViewportFrame"
				and not candidate.destroyed
				and candidate.properties.CurrentCamera
					== record.proxy then
				return true
			end
		end
	end
	return false
end
local function markDirty(record, key)
	if suppressDirty > 0 then return end
	-- GUI (T09): semua tulis property + ancestry/destroy masuk dirty
	-- supaya host me-refresh snapshot DOM; world part tetap terfilter
	-- DIRTY_KEYS supaya mutasi visual non-bridge tidak membanjiri.
	if isGuiClass(record.className)
		or record.className == "ProximityPrompt"
		or inViewportFrame(record) then
		-- lolos: GUI + prompt (T10) semua tulis masuk dirty supaya
		-- host me-refresh snapshot DOM/prompt (Enabled/teks/hold).
	elseif isAClass(record.className, "BasePart")
		or isAClass(record.className, "DataModelMesh")
		or record.className == "Humanoid"
		or record.className == "Attachment"
		or record.className == "PointLight" or record.className == "SpotLight"
		or record.className == "SurfaceLight" then
		if key ~= nil and not DIRTY_KEYS[key] then return end
	elseif record.className == "Shirt" or record.className == "Pants"
		or record.className == "ShirtGraphic" or record.className == "Accessory" then
		if key ~= nil and key ~= "Parent" and key ~= "Destroyed" and key ~= "ShirtTemplate"
			and key ~= "PantsTemplate" and key ~= "Graphic" and key ~= "AccessoryType" then return end
	elseif record.className == "BodyColors" then
		-- Warna grup hidup (ADR-0045): host menerapkan ke rig pemilik.
		local allowed = {
			Parent = true, Destroyed = true,
			HeadColor = true, HeadColor3 = true, TorsoColor = true,
			TorsoColor3 = true, LeftArmColor = true, LeftArmColor3 = true,
			RightArmColor = true, RightArmColor3 = true,
			LeftLegColor = true, LeftLegColor3 = true,
			RightLegColor = true, RightLegColor3 = true,
		}
		if key ~= nil and not allowed[key] then return end
	elseif isAClass(record.className, "Decal") then
		if key ~= nil and key ~= "Parent" and key ~= "Destroyed"
			and key ~= "Texture" and key ~= "Transparency" and key ~= "Color3"
			and key ~= "Face" and key ~= "Rotation" and key ~= "ZIndex"
			and key ~= "StudsPerTileU" and key ~= "StudsPerTileV"
			and key ~= "OffsetStudsU" and key ~= "OffsetStudsV" then return end
	elseif key == "Parent" or key == "Destroyed" then
		-- Ancestry semua kelas (Dot PR49 loop2): Folder/Model yang
		-- pindah keluar Workspace harus sampai ke host, kalau tidak
		-- registry lampu memakai ancestry basi dan lampu di
		-- subtree-nya tetap menyala di storage.
	elseif record.className == "ParticleEmitter"
		or record.className == "Beam" or record.className == "Trail"
		or record.className == "Fire" or record.className == "Smoke"
		or record.className == "Sparkles" then
		-- Efek hidup host (ADR-0049/0056): semua prop visual + Emit.
		if key ~= nil and not DIRTY_KEYS[key] then return end
	elseif record.className == "Lighting" or record.className == "Sky"
		or record.className == "Atmosphere" then
		-- Lingkungan hidup host (ADR-0043): hanya prop visual yang
		-- host terapkan; Skybox* runtime tidak dimuat ulang.
		local allowed = {
			ClockTime = true, Brightness = true, Ambient = true,
			OutdoorAmbient = true, FogColor = true, FogStart = true,
			FogEnd = true, GlobalShadows = true, ShadowSoftness = true,
			GeographicLatitude = true, EnvironmentDiffuseScale = true,
			EnvironmentSpecularScale = true, ExposureCompensation = true,
			SunAngularSize = true,
			MoonAngularSize = true, CelestialBodiesShown = true,
			StarCount = true, Density = true, Offset = true,
			Color = true, Decay = true, Glare = true, Haze = true,
			Parent = true, Destroyed = true,
		}
		if key ~= nil and not allowed[key] then return end
	elseif isAClass(record.className, "PostEffect") then
		-- Post-processing hidup host (ADR-0044).
		local allowed = {
			Enabled = true, Brightness = true, Contrast = true,
			Saturation = true, TintColor = true, Intensity = true,
			Size = true, Threshold = true, FarIntensity = true,
			FocusDistance = true, InFocusRadius = true,
			NearIntensity = true, Spread = true,
			Parent = true, Destroyed = true,
		}
		if key ~= nil and not allowed[key] then return end
	elseif record.className == "Sound"
		or record.className == "SoundGroup"
		or record.className == "SoundService" then
		-- Audio hidup host (ADR-0051).
		if key ~= nil and not DIRTY_KEYS[key] then return end
	elseif record.className == "Animation"
		or record.className == "Animator"
		or record.className == "AnimationController"
		or record.className == "AnimationTrack"
		or record.className == "KeyframeSequence"
		or record.className == "Keyframe"
		or record.className == "Pose"
		or record.className == "KeyframeMarker" then
		-- Animasi hidup host (ADR-0052).
		if key ~= nil and not DIRTY_KEYS[key] then return end
	elseif isAClass(record.className, "Constraint")
		or isAClass(record.className, "BodyMover") then
		-- Constraint + mover hidup host (ADR-0053/0057).
		if key ~= nil and not DIRTY_KEYS[key] then return end
	elseif record.className == "Workspace"
		and (key == "Gravity" or key == "FallenPartsDestroyHeight") then
		-- Gravitasi solver hidup (ADR-0053).
	elseif record.className == "Model" and key == "PrimaryPart" then
		-- Jangkar lampu Model berubah.
	elseif record.className == "PathfindingLink"
		or record.className == "PathfindingModifier"
		or record.className == "PathfindingService" then
		-- Pathfinding hidup Luau (ADR-0058): host hanya perlu
		-- accounting nonRendered; nav membaca tree Luau live.
		if key ~= nil and not DIRTY_KEYS[key] then return end
	elseif record.className == "UserInputService"
		or record.className == "ContextActionService" then
		-- Input hidup host (ADR-0055): MouseBehavior/icon/
		-- kapabilitas/binding berubah -> host snapshot input.
		-- dirtySeq dinaikkan pemanggil (setPropertyValue /
		-- bind/unbind) supaya snapshot basi terdeteksi.
	else
		return
	end
	local flags = dirtySet[record]
	if flags == nil then
		if #dirtyOrder == 0 and __dirtyNotify then __dirtyNotify() end
		flags = { positionChanged = false, changed = {}, changedSet = {} }
		dirtySet[record] = flags
		table.insert(dirtyOrder, record)
	end
	if key ~= nil and not flags.changedSet[key] then
		flags.changedSet[key] = true
		table.insert(flags.changed, key)
	elseif key ~= nil and ((record.className == "BodyColors"
			and bodyColorAliasApi.alias(key) ~= nil)
		or (record.className == "Sparkles"
			and (key == "Color" or key == "SparkleColor"))) then
		-- Tulis ulang alias BodyColors dalam satu flush: pindah
		-- ke ekor supaya urutan `changed` = urutan penulis
		-- terakhir (A/B/A tidak terbaca B menang oleh renderer).
		for i, changedKey in flags.changed do
			if changedKey == key then
				table.remove(flags.changed, i)
				break
			end
		end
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

-- slice66 GuiButton.Modal -> UIS.ModalEnabled:
-- true bila ada GuiButton Modal=true yang terlihat
-- di ScreenGui Enabled di PlayerGui (rantai Visible
-- GuiObject + Enabled LayerCollector utuh).
-- Derive saat READ (pola CanvasPosition page-owned)
-- supaya Parent/Visible/Enabled/Destroy/clone/
-- respawn tidak pernah meninggalkan nilai basi;
-- sinyal + dirty host disinkron snapshotJson.
function pathApi.modalEnabledNow()
	for _, candidate in recordsById do
		if not candidate.destroyed
			and candidate.properties.Modal == true
			and isAClass(candidate.className, "GuiButton") then
			local node = candidate
			local inScreenGui = false
			local visible = true
			while node ~= nil do
				if node.destroyed then
					visible = false
					break
				end
				if isAClass(node.className, "GuiObject")
					and node.properties.Visible == false then
					visible = false
					break
				end
				if isAClass(node.className,
						"LayerCollector")
					and node.properties.Enabled == false then
					visible = false
					break
				end
				if node.className == "ScreenGui" then
					inScreenGui = true
				end
				if node.className == "PlayerGui" then
					if visible and inScreenGui then
						return true
					end
					break
				end
				node = node.parent
			end
		end
	end
	return false
end

local function getPropertyValue(record, key)
	if key == "ModalEnabled"
		and record.className == "UserInputService" then
		return pathApi.modalEnabledNow()
	end
	-- CanvasPosition page-owned derive saat READ
	-- (fresh brief PR108): ScrollingFrame ber-
	-- UIPageLayout, offset halaman efektif selalu
	-- diturunkan dari geometri terpasang saat ini,
	-- invariant terhadap mutasi apa pun (UIPadding
	-- attach/detach ancestor, reorder, resize) tanpa
	-- mengejar enumerasi trigger sync. Nilai
	-- tersimpan hanya cache sinyal/snapshot yang
	-- diperbarui syncCanvas; kebenaran baca (script,
	-- AbsolutePosition, guiSnapshot) tidak bergantung
	-- padanya. Guard reentrancy per record: derive
	-- membaca geometri ancestor yang bisa membaca
	-- CanvasPosition ScrollingFrame ancestor lain,
	-- bukan record ini sendiri.
	if key == "CanvasPosition"
		and record.className == "ScrollingFrame"
		and pathApi.page ~= nil
		and not record._derivingCanvas then
		local pageLayoutNode = pathApi.page.layoutOf(record)
		if pageLayoutNode ~= nil then
			record._derivingCanvas = true
			local ok, ox, oy = pcall(
				pathApi.page.canvasOffset, pageLayoutNode)
			record._derivingCanvas = nil
			if ok then
				return makeTyped("Vector2", { x = ox, y = oy })
			end
		end
	end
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
	-- Alias Sparkles (ADR-0056): bundle lama bisa hanya membawa
	-- Color; baca SparkleColor (dan sebaliknya) dari pasangan.
	if record.className == "Sparkles"
		and (key == "Color" or key == "SparkleColor") then
		-- SparkleColor kanonis: bundle yang membawa keduanya
		-- berbeda tetap satu nilai terbaca di kedua alias.
		local paired = record.properties.SparkleColor
			or record.properties.Color
		if paired ~= nil then return paired end
	end
	-- Pasangan Font/FontFace (slice44): bundle lama hanya
	-- membawa Font, bundle baru hanya FontFace; sisi yang
	-- hilang diturunkan, bukan default Legacy basi. Bila
	-- keduanya tersimpan (tulis script/replikasi menjaga
	-- pasangan), nilai tersimpan masing-masing yang dibaca
	-- supaya Font=GothamBold tidak berubah jadi Montserrat
	-- hanya karena FontFace-nya Montserrat Bold.
	if pathApi.font.isTextClass(record.className)
		and (key == "Font" or key == "FontFace") then
		local storedFont = record.properties.Font
		local storedFace = record.properties.FontFace
		if key == "FontFace" and storedFace == nil
			and storedFont ~= nil then
			local data = typedData[storedFont]
			local derived = data ~= nil
				and pathApi.font.fromEnumName(data.name) or nil
			if derived ~= nil then return derived end
		end
		if key == "Font" and storedFont == nil
			and storedFace ~= nil then
			return enumItem("Font", pathApi.font.enumNameFor(storedFace))
		end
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
	-- Tulis ack host (scroll/ketikan pengguna) ditandai
	-- _hostWriteKey dan dikonsumsi di pintu masuk, SEBELUM
	-- sinyal Changed fire: handler script yang me-reset
	-- CanvasPosition/Text di dalam sinyal ack adalah tulis
	-- authored baru, bukan bagian ack (Dot PR84).
	local hostWrite = record._hostWriteKey == key
	if hostWrite then record._hostWriteKey = nil end
	-- Revisi geometri rute watcher Blocked (ADR-0058):
	-- AABB lama ditangkap sebelum commit supaya part yang
	-- keluar bounds rute tetap terdeteksi relevan.
	local pathOldBox = nil
	if #pathApi.watch > 0 and pathApi.noteWorldChange ~= nil
		and (key == "CFrame" or key == "Position"
			or key == "Size" or key == "CanCollide")
		and record.className ~= "Terrain"
		and isAClass(record.className, "BasePart") then
		pathOldBox = pathApi.partAABB(record)
	end
	record._computedOldValue = getPropertyValue(record, key)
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
	if isAClass(record.className, "DataModelMesh") then
		if key == "Scale" or key == "Offset" or key == "VertexColor" then
			local v = typedData[value]
			for _, n in { v.x, v.y, v.z } do
				if n ~= n or math.abs(n) == math.huge then
					error(`{record.className}.{key}: Vector3 harus finite`, 3)
				end
			end
		elseif (key == "Bevel" or key == "Bulge") and (value ~= value or math.abs(value) == math.huge) then
			error(`{record.className}.{key}: angka harus finite`, 3)
		end
	end
	-- Nilai lampu/efek non-finite tidak boleh merusak satu flush
	-- JSON (dirty maupun replikasi). Nilai finite dibatasi renderer.
	if type(value) == "number"
		and (value ~= value or value == math.huge or value == -math.huge)
		and ((key == "Angle" or key == "Brightness" or key == "Range")
			and (record.className == "PointLight"
				or record.className == "SpotLight"
				or record.className == "SurfaceLight")
			or (record.className == "ParticleEmitter"
				or record.className == "Beam"
				or record.className == "Trail"
				or record.className == "Fire"
				or record.className == "Smoke"
				or record.className == "Sparkles")
			or record.className == "Sound"
			or record.className == "SoundGroup"
			or record.className == "SoundService") then
		error(`{record.className}.{key}: angka harus finite`, 3)
	end
	-- Animasi lokal (ADR-0052): angka non-finite tidak boleh
	-- merusak flush JSON; properti turunan track read-only untuk
	-- script (host/method internal menulis dengan flag/suppress).
	if type(value) == "number"
		and (value ~= value or value == math.huge or value == -math.huge)
		and (record.className == "AnimationTrack"
			or record.className == "KeyframeSequence"
			or record.className == "Keyframe"
			or record.className == "Pose") then
		error(`{record.className}.{key}: angka harus finite`, 3)
	end
	if record.className == "AnimationTrack"
		and (key == "IsPlaying" or key == "Length"
			or key == "WeightCurrent" or key == "WeightTarget"
			or key == "Speed" or key == "Animation")
		and suppressDirty == 0 and not record._animMethod then
		error(`AnimationTrack.{key} is read-only`, 3)
	end
	-- UIPageLayout.CurrentPage read-only untuk script
	-- (slice41): hanya method Next/Previous/JumpTo/
	-- JumpToIndex (_pageMethod) dan replikasi host
	-- (writeProperty menandai _pageMethod) yang menulis.
	if record.className == "UIPageLayout" and key == "CurrentPage"
		and suppressDirty == 0 and not record._pageMethod then
		error("UIPageLayout.CurrentPage is read-only", 3)
	end
	-- CanvasPosition page-owned (Dot PR108 R2 P2):
	-- ScrollingFrame ber-UIPageLayout, CanvasPosition
	-- selalu offset halaman efektif lokal. Kedua jalur
	-- tulis dinormalisasi di sini: script langsung dan
	-- diff replikasi (writeProperty -> setPropertyValue;
	-- CurrentPage NotReplicated, jadi CanvasPosition
	-- server tidak boleh menggeser viewport dari halaman
	-- lokal penerima). Host scroll sudah ditolak terpisah.
	if record.className == "ScrollingFrame"
		and key == "CanvasPosition"
		and pathApi.page ~= nil then
		local pageLayoutNode = pathApi.page.layoutOf(record)
		if pageLayoutNode ~= nil then
			local ox, oy =
				pathApi.page.canvasOffset(pageLayoutNode)
			value = makeTyped("Vector2", { x = ox, y = oy })
		end
	end
	if record.className == "UIPageLayout" and key == "TweenTime"
		and (value ~= value or value == math.huge
			or value == -math.huge) then
		error("UIPageLayout.TweenTime harus angka finite", 3)
	end
	-- Constraint physics (ADR-0053): Current*/Mass turunan host
	-- read-only untuk script; angka non-finite ditolak kecuali
	-- cap inf yang sah (MaxForce/MotorMaxAcceleration).
	if suppressDirty == 0 and (
		(isAClass(record.className, "Constraint")
			and (key == "CurrentAngle" or key == "CurrentPosition"
				or key == "CurrentLength" or key == "AngularVelocity"
				or (key == "Velocity"
					and (record.className == "PrismaticConstraint"
						or record.className == "CylindricalConstraint"))))
		or (isAClass(record.className, "BasePart")
			and (key == "Mass" or key == "AssemblyMass"
				or key == "AssemblyRootPart"))) then
		error(`{record.className}.{key} is read-only`, 3)
	end
	if type(value) == "number"
		and (value ~= value or value == math.huge
			or value == -math.huge)
		and isAClass(record.className, "Constraint")
		and key ~= "MaxForce" and key ~= "MotorMaxAcceleration" then
		error(`{record.className}.{key}: angka harus finite`, 3)
	end
	if type(value) == "number" and value == math.huge
		and isAClass(record.className, "Constraint")
		and (key == "MaxForce" or key == "MotorMaxAcceleration") then
		value = 1e12
	end
	-- Input slice18 (ADR-0055): kapabilitas/preferred/fokus
	-- adalah fakta host, read-only untuk script (host menulis
	-- dengan suppressDirty>0). Enum salah jenis ditolak di
	-- sini karena skema Enum generik tidak membedakan enum.
	if record.className == "UserInputService" then
		if suppressDirty == 0 and (key == "TouchEnabled"
			or key == "KeyboardEnabled" or key == "MouseEnabled"
			or key == "GamepadEnabled"
			or key == "AccelerometerEnabled"
			or key == "GyroscopeEnabled" or key == "VREnabled"
			or key == "PreferredInput"
			or key == "ModalEnabled"
			or key == "OnScreenKeyboardVisible") then
			error(`UserInputService.{key} is read-only`, 3)
		end
		if key == "MouseDeltaSensitivity"
			and (value ~= value or value == math.huge
				or value == -math.huge or value < 0) then
			error("UserInputService.MouseDeltaSensitivity "
				.. "harus angka finite >= 0", 3)
		end
		if key == "MouseBehavior" or key == "PreferredInput"
			or key == "OverrideMouseIconBehavior" then
			local data = type(value) == "table"
				and typedData[value] or nil
			if data == nil or data.kind ~= "EnumItem"
				or data.enumName ~= key then
				error(`UserInputService.{key} harus Enum.{key}`, 3)
			end
		end
		-- Tulis script yang sah = dirty input host (cursor/
		-- capture), termasuk nilai sama sebagai perintah
		-- eksplisit (mis. LockCenter sesudah pointer-lock
		-- dilepas pengguna).
		if suppressDirty == 0 then
			inputState.dirtySeq += 1
		end
	end
	-- slice67 GuiService.SelectedObject: hanya nil
	-- atau GuiObject hidup Selectable=true; nilai lain
	-- ditolak sebelum mutasi/dirty/sinyal. Perubahan
	-- nilai ditandai untuk announceSelection sesudah
	-- commit+Changed (Dot PR140 R1 P2: transisi
	-- committed koheren walau callback Changed/Lost/
	-- Gained reentrant mengganti seleksi lagi).
	local selectionOld, selectionNew = nil, nil
	local selectionChanged = false
	if record.className == "GuiService"
		and key == "SelectedObject" then
		local newRecord = value ~= nil
			and proxyToRecord[value] or nil
		if value ~= nil and (newRecord == nil
			or newRecord.destroyed
			or not isAClass(newRecord.className,
				"GuiObject")) then
			error("GuiService.SelectedObject harus nil "
				.. "atau GuiObject hidup", 3)
		end
		if newRecord ~= nil
			and getPropertyValue(newRecord, "Selectable") ~= true then
			error("GuiService.SelectedObject harus "
				.. "Selectable=true", 3)
		end
		local oldValue = record.properties.SelectedObject
		selectionOld = oldValue ~= nil
			and proxyToRecord[oldValue] or nil
		selectionNew = newRecord
		-- Same-value no-op generik: tanpa announce.
		if selectionOld ~= selectionNew then
			selectionChanged = true
		end
	end
	-- slice68 NextSelection*: hanya nil atau
	-- GuiObject hidup; nilai lain ditolak sebelum
	-- mutasi/dirty/sinyal. Selectable target tidak
	-- wajib saat assign (bisa diaktifkan kemudian);
	-- navigasi menolak target non-selectable.
	if isAClass(record.className, "GuiObject")
		and (key == "NextSelectionUp"
			or key == "NextSelectionDown"
			or key == "NextSelectionLeft"
			or key == "NextSelectionRight") then
		local target = value ~= nil
			and proxyToRecord[value] or nil
		if value ~= nil and (target == nil
			or target.destroyed
			or not isAClass(target.className,
				"GuiObject")) then
			error(`{record.className}.{key} harus nil `
				.. "atau GuiObject hidup", 3)
		end
	end
	-- slice73 SelectionImageObject: nil/GuiObject hidup.
	if record.className == "GuiService"
		and key == "SelectionImageObject" then
		local img = value ~= nil and proxyToRecord[value] or nil
		if value ~= nil and (img == nil or img.destroyed
			or not isAClass(img.className, "GuiObject")) then
			error("GuiService.SelectionImageObject harus nil "
				.. "atau GuiObject hidup", 3)
		end
	end
	-- Selectable=false pada objek terpilih (slice67):
	-- seleksi dibersihkan sesudah commit di bawah,
	-- SelectionLost tepat sekali (jalur sama Destroy).
	local selectionClear = nil
	if key == "Selectable" and value == false
		and isAClass(record.className, "GuiObject") then
		local guiService = serviceRecords.GuiService
		if guiService ~= nil then
			local current = guiService.properties
				.SelectedObject
			if current ~= nil
				and proxyToRecord[current] == record then
				selectionClear = guiService
			end
		end
	end
	-- ScreenInsets (Dot PR90 turn1 P2): skema Enum generik
	-- menerima EnumItem apa pun; enum salah jenis harus
	-- ditolak SEBELUM mutasi/dirty/replikasi/sinyal supaya
	-- pasangan IgnoreGuiInset/ScreenInsets tidak berubah.
	-- slice76 ScreenOrientation: hanya
	-- Enum.ScreenOrientation, tolak sebelum mutasi.
	if (record.className == "StarterGui"
			or record.className == "PlayerGui")
		and key == "ScreenOrientation" then
		local data = type(value) == "table" and typedData[value] or nil
		if data == nil or data.kind ~= "EnumItem"
			or data.enumName ~= "ScreenOrientation" then
			error(`{record.className}.ScreenOrientation `
				.. "harus Enum.ScreenOrientation", 3)
		end
	end
	-- slice77 TopbarTransparency: hanya number
	-- finite 0..1, tolak sebelum mutasi (pilihan
	-- lokal; nilai lama utuh, tanpa sinyal).
	if record.className == "PlayerGui"
			and key == "TopbarTransparency" then
		if type(value) ~= "number" or value ~= value
				or value == math.huge
				or value == -math.huge
				or value < 0 or value > 1 then
			error("PlayerGui.TopbarTransparency harus "
				.. "number finite 0..1", 3)
		end
	end
	-- slice82/83/84/85/86/87 TopbarInset/MenuIsOpen/
	-- ReducedMotionEnabled(+alias legacy)/
	-- PreferredTextSize/
	-- PreferredTransparency
	-- read-only:
	-- tolak sebelum mutasi, nilai host utuh tanpa
	-- sinyal.
	if record.className == "GuiService"
			and (key == "TopbarInset"
				or key == "MenuIsOpen"
				or key == "ReducedMotionEnabled"
				or key == "ReduceMotionEnabled"
				or key == "PreferredTextSize"
				or key == "PreferredTransparency") then
		error("GuiService." .. key .. " read-only", 3)
	end
	if record.className == "ScreenGui" and key == "ScreenInsets" then
		local data = type(value) == "table" and typedData[value] or nil
		if data == nil or data.kind ~= "EnumItem"
			or data.enumName ~= "ScreenInsets" then
			error("ScreenGui.ScreenInsets harus Enum.ScreenInsets", 3)
		end
	end
	-- Font legacy (slice44): skema Enum generik menerima
	-- EnumItem apa pun; hanya Enum.Font yang sah, dan
	-- Unknown adalah sentinel baca FontFace tanpa padanan
	-- legacy, bukan nilai tulis. Tolak sebelum mutasi.
	if pathApi.font.isTextClass(record.className) and key == "Font" then
		local data = type(value) == "table" and typedData[value] or nil
		if data == nil or data.kind ~= "EnumItem"
			or data.enumName ~= "Font" then
			error(`{record.className}.Font harus Enum.Font`, 3)
		end
		if data.name == "Unknown"
			or pathApi.font.fromEnumName(data.name) == nil then
			error(`{record.className}.Font Enum.Font.{data.name} `
				.. "tidak bisa ditulis; pakai FontFace", 3)
		end
	end
	-- TextDirection (slice45): pola ScreenInsets/Font —
	-- skema Enum generik menerima EnumItem apa pun; enum
	-- salah jenis ditolak sebelum mutasi/dirty/sinyal.
	if pathApi.font.isTextClass(record.className)
		and key == "TextDirection" then
		local data = type(value) == "table" and typedData[value] or nil
		if data == nil or data.kind ~= "EnumItem"
			or data.enumName ~= "TextDirection" then
			error(`{record.className}.TextDirection harus `
				.. "Enum.TextDirection", 3)
		end
	end
	-- Seq authored script terpisah dari seq ack pengguna
	-- (Dot PR84): naik pada setiap tulis script TextBox.Text /
	-- ScrollingFrame.CanvasPosition, termasuk tulis nilai
	-- sama (reset eksplisit), beserta posisi ack terakhir
	-- saat tulis itu terjadi. Host memakai pasangan ini untuk
	-- membedakan reset same-turn sesudah ack dari ack basi /
	-- authored yang sudah dilewati laporan pengguna lebih baru.
	if suppressDirty == 0 and not hostWrite then
		if record.className == "TextBox" and key == "Text" then
			record._textAuthoredSeq =
				(record._textAuthoredSeq or 0) + 1
			record._textAuthoredAtAck = record._textSeq or 0
		elseif record.className == "ScrollingFrame"
			and key == "CanvasPosition" then
			record._canvasAuthoredSeq =
				(record._canvasAuthoredSeq or 0) + 1
			record._canvasAuthoredAtAck = record._scrollSeq or 0
		end
	end
	-- CanvasPosition page-owned: nilai lama untuk cek
	-- same-value adalah cache tersimpan, bukan derive
	-- saat read (derive sudah mencerminkan geometri/
	-- halaman baru sebelum sync menulis, jadi cek
	-- terhadapnya selalu "sama" dan sinyal/dirty/
	-- replikasi tidak pernah fire).
	local old
	if record.className == "ScrollingFrame"
		and key == "CanvasPosition"
		and pathApi.page ~= nil
		and pathApi.page.layoutOf(record) ~= nil then
		old = record.properties[key]
	else
		old = getPropertyValue(record, key)
	end
	-- Alias BodyColors (Dot PR75 P2 loop2): nilai kanonis
	-- pasangan dihitung sebelum cek same-value. Tulis alias
	-- bernilai sama tetap penulis terakhir bila pasangannya
	-- berubah (Color3 off-palette memetakan ke BrickColor yang
	-- sama: menulis BrickColor itu mengkanonisasi Color3 ke
	-- RGB palet); no-op hanya bila alias tertulis DAN
	-- pasangannya tidak berubah.
	local aliasKey, aliasValue = nil, nil
	if record.className == "BodyColors" then
		aliasKey, aliasValue = bodyColorAliasApi.value(record, key, value)
	elseif record.className == "Sparkles"
		and (key == "Color" or key == "SparkleColor") then
		-- Satu nilai backing untuk alias deprecated (ADR-0056):
		-- commit atomik yang sama menyinkronkan pasangan,
		-- dirty/replikasi/sinyal, kunci tertulis tetap ekor.
		aliasKey = key == "Color" and "SparkleColor" or "Color"
		aliasValue = value
	elseif pathApi.font.isTextClass(record.className)
		and (key == "Font" or key == "FontFace") then
		-- Pasangan Font/FontFace (slice44) satu commit
		-- atomik seperti alias BodyColors: pasangan
		-- diturunkan dari kunci tertulis, disimpan +
		-- dirty/replikasi sebelum notifikasi pertama,
		-- kunci tertulis tetap ekor `changed`.
		if key == "Font" then
			aliasKey = "FontFace"
			aliasValue = pathApi.font.fromEnumName(typedData[value].name)
		else
			aliasKey = "Font"
			aliasValue = enumItem("Font", pathApi.font.enumNameFor(value))
		end
	end
	local aliasChanged = false
	if aliasKey ~= nil then
		local oldAlias = getPropertyValue(record, aliasKey)
		aliasChanged = not (type(oldAlias) == "table"
			and typedEquals(oldAlias, aliasValue))
	end
	-- FontFace baru bernilai sama (slice44): no-op murni
	-- bila pasangan Font juga tidak berubah; tanpa ini
	-- Changed/dirty/replikasi fire untuk nilai identik.
	if key == "FontFace" and not aliasChanged
		and type(old) == "table" and typedEquals(old, value) then
		return
	end
	if old == value and not aliasChanged then
		-- TimePosition sama = seek eksplisit ke posisi itu.
		do
		-- Notifikasi properti terhitung GUI (ADR-0054): sinyal
		-- AbsoluteContent/Canvas/Window/TextBounds/TextFits
		-- fire untuk record + ancestor + descendant terkait
		-- saat input layout/teks berubah.
		local computedKeys = {
			Text = true, TextSize = true, LineHeight = true,
			Font = true, FontFace = true,
			Size = true, Position = true, AnchorPoint = true,
			Visible = true, LayoutOrder = true,
			AutomaticSize = true, AutomaticCanvasSize = true,
			CanvasSize = true, CanvasPosition = true,
			FillDirection = true, Wraps = true, SortOrder = true,
			ItemLineAlignment = true, CellSize = true,
			CellPadding = true, FillDirectionMaxCells = true,
			Padding = true, PaddingLeft = true, PaddingRight = true,
			PaddingTop = true, PaddingBottom = true,
			ScrollingDirection = true, ScrollingEnabled = true,
			ScrollBarThickness = true,
			VerticalScrollBarInset = true,
			HorizontalScrollBarInset = true,
			VerticalScrollBarPosition = true,
			MinSize = true, MaxSize = true,
			AspectRatio = true, AspectType = true, Style = true,
			SizeConstraint = true,
			DominantAxis = true,
			MinTextSize = true, MaxTextSize = true, Scale = true,
			FlexMode = true, GrowRatio = true, ShrinkRatio = true,
			HorizontalFlex = true, VerticalFlex = true,
			FillEmptySpaceColumns = true, FillEmptySpaceRows = true,
			MajorAxis = true,
			FillEmptySpaceColumns = true, FillEmptySpaceRows = true,
			MajorAxis = true, CurrentPage = true,
		}
		if computedKeys[key] and record._computedOldValue ~= value
			and (isGuiClass(record.className)
				or (record.parent ~= nil
					and isGuiClass(record.parent.className))) then
			local notified = {}
			local function fireComputed(node)
				if notified[node] then return end
				notified[node] = true
				for _, name in {
					"AbsoluteContentSize", "AbsoluteCanvasSize",
					"AbsoluteWindowSize", "TextBounds", "TextFits",
				} do
					local signal = node.propSignals[name]
					if signal ~= nil then
						-- TextBounds estimasi sama (panjang/
						-- baris sama) bukan perubahan.
						local skip = false
						if node == record and key == "Text"
							and (name == "TextBounds"
								or name == "TextFits")
							and type(record._computedOldValue) == "string"
							and type(value) == "string" then
							local function shape(text)
								local lines, longest = 1, 0
								for line in string.gmatch(
									text .. "\n", "(.-)\n") do
									local count = 0
									for i = 1, #line do
										local byte = string.byte(line, i)
										if byte < 128 or byte >= 192 then
											count += 1
										end
									end
									longest = math.max(longest, count)
									lines += 1
								end
								return longest, lines - 1
							end
							local ow, oh = shape(record._computedOldValue)
							local nw, nh = shape(value)
							skip = ow == nw and oh == nh
						end
						if not skip then signal:Fire() end
					end
				end
			end
			fireComputed(record)
			local cursor = record.parent
			local guard = 0
			while cursor ~= nil and guard < 64 do
				guard += 1
				fireComputed(cursor)
				for _, sibling in cursor.children do
					if sibling ~= record then fireComputed(sibling) end
				end
				cursor = cursor.parent
			end
			for _, descendant in descendantsOf(record) do
				fireComputed(descendant)
			end
			-- UIScale (Dot PR103 P2): TextBounds/Canvas/
			-- Window/Content seluruh subtree parent ikut
			-- berubah, bukan hanya sibling langsung.
			if key == "Scale" and record.className == "UIScale"
				and record.parent ~= nil
				and isGuiClass(record.parent.className) then
				fireComputed(record.parent)
				for _, descendant in descendantsOf(record.parent) do
					fireComputed(descendant)
				end
			end
			-- UIFlexItem (Dot PR104 P2): turunan sibling
			-- terdampak flex (mis. TextLabel nested di item
			-- sibling) harus ternotifikasi: traversal dari
			-- akar container ke seluruh subtree, dedupe
			-- notified menjaga tepat sekali.
			if ((record.className == "UIFlexItem"
				and (key == "FlexMode" or key == "GrowRatio"
					or key == "ShrinkRatio"
					or key == "ItemLineAlignment"))
				or (record.className == "UIListLayout"
					and (key == "HorizontalFlex"
						or key == "VerticalFlex"))
				or (record.className == "UITableLayout"
					and (key == "FillEmptySpaceColumns"
						or key == "FillEmptySpaceRows"
						or key == "MajorAxis"
						or key == "Padding"
						or key == "FillDirection"
						or key == "SortOrder"
						or key == "HorizontalAlignment"
						or key == "VerticalAlignment"))
				-- UIPageLayout (slice41): properti geometri +
				-- CurrentPage, halaman ganti LayoutOrder, dan
				-- UIPadding container menggeser semua halaman.
				or (record.className == "UIPageLayout"
					and (key == "Padding"
						or key == "FillDirection"
						or key == "SortOrder"
						or key == "HorizontalAlignment"
						or key == "VerticalAlignment"
						or key == "CurrentPage"))
				or (key == "LayoutOrder" and pathApi.page ~= nil
					and pathApi.page.isPageChild(record))
				or (record.className == "UIPadding"
					and (key == "PaddingLeft" or key == "PaddingRight"
						or key == "PaddingTop"
						or key == "PaddingBottom")
					and pathApi.page ~= nil
					and record.parent ~= nil
					and pathApi.page.layoutOf(record.parent) ~= nil))
				and record.parent ~= nil
				and isGuiClass(record.parent.className) then
				local container = (record.className == "UIListLayout"
					or record.className == "UITableLayout"
					or record.className == "UIPageLayout"
					or record.className == "UIPadding"
					or (key == "LayoutOrder"
						and pathApi.page ~= nil
						and pathApi.page.isPageChild(record)))
					and record.parent
					or record.parent.parent or record.parent
				fireComputed(container)
				for _, descendant in descendantsOf(container) do
					fireComputed(descendant)
				end
			end
		end
	end
	if record.className == "Sound" and key == "TimePosition"
			and suppressDirty == 0 and not record._soundMethod then
			record._soundOps = record._soundOps or {}
			table.insert(record._soundOps, "Seek:" .. tostring(value))
			markDirty(record, "TimePosition")
		end
		-- Set ulang SoundId sama = retry decode/announce host.
		if record.className == "Sound" and key == "SoundId"
			and suppressDirty == 0 then
			markDirty(record, "SoundId")
			if getPropertyValue(record, "IsLoaded") then
				setPropertyValue(record, "IsLoaded", false)
			end
			if getPropertyValue(record, "TimeLength") ~= 0 then
				setPropertyValue(record, "TimeLength", 0)
			end
		end
		-- Tulis Looped/Priority nilai sama = override eksplisit.
		if record.className == "AnimationTrack"
			and (key == "Looped" or key == "Priority")
			and suppressDirty == 0 and not record._animMethod then
			record._animCommandRevision =
				(record._animCommandRevision or 0) + 1
			record._animOps = record._animOps or {}
			table.insert(record._animOps,
				key == "Looped" and `SetLooped:{value}`
					or `SetPriority:{typedData[value].name}`)
			markDirty(record, key)
		end
		-- Set ulang AnimationId sama = retry muat klip lokal.
		if record.className == "Animation" and key == "AnimationId"
			and suppressDirty == 0 then
			markDirty(record, "AnimationId")
		end
		-- TimePosition track sama = seek eksplisit ke posisi itu.
		if record.className == "AnimationTrack" and key == "TimePosition"
			and suppressDirty == 0 and not record._animMethod then
			record._animCommandRevision =
				(record._animCommandRevision or 0) + 1
			record._animSyncVirtual = virtualTime
			record._animOps = record._animOps or {}
			table.insert(record._animOps, "Seek:" .. tostring(value))
			markDirty(record, "TimePosition")
		end
		-- Reset authored nilai sama (Dot PR84): seq authored
		-- sudah naik di atas; dirty wajib supaya snapshot
		-- membawa seq baru itu ke host DOM.
		if suppressDirty == 0 and not hostWrite
			and ((record.className == "TextBox" and key == "Text")
				or (record.className == "ScrollingFrame"
					and key == "CanvasPosition")) then
			markDirty(record, key)
		end
		-- Tulis UIS nilai sama = perintah capture/cursor
		-- eksplisit (ADR-0055), dirtySeq sudah naik di atas.
		if suppressDirty == 0
			and record.className == "UserInputService" then
			markDirty(record, key)
		end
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
		if pathApi.noteWorldChange ~= nil then
			pathApi.noteWorldChange(record, key, pathOldBox)
		end
		markDirty(record, key)
		replicationState.mark(record, "prop", "CFrame")
		replicationState.mark(record, "prop", "Position")
		firePropertyChanged(record, "CFrame", cf)
		firePropertyChanged(record, "Position", record.properties.Position)
		return
	end
	-- Pasangan alias BodyColors adalah satu commit atomik
	-- (Dot PR75 loop3 P2): kedua nilai disimpan dan prop
	-- commit (alias yang berubah + kunci tertulis) tercatat
	-- dirty + replikasi SEBELUM notifikasi
	-- pertama (Changed/GetPropertyChangedSignal alias),
	-- alias dulu lalu kunci tertulis paling ekor di
	-- `changed` grupnya. Callback yang menulis sekali saat
	-- notifikasi pertama karena itu penulis terakhir yang
	-- sesungguhnya — penandaan penulis luar tidak lagi
	-- berjalan sesudah callback dan merebut ekor `changed`
	-- (renderer akan menerapkan representasi penulis luar
	-- atas nilai akhir callback).
	record._computedOldValue = record.properties[key]
	-- ScreenGui coupling ditulis SEBELUM sinyal apa pun:
	-- listener selalu melihat pasangan konsisten.
	local coupledKey, coupledValue = nil, nil
	local coupledRevision = nil
	if record.className == "ScreenGui"
		and (key == "IgnoreGuiInset" or key == "ScreenInsets") then
		local insets = key == "ScreenInsets" and value
			or getPropertyValue(record, "ScreenInsets")
		local insetsData = type(insets) == "table" and typedData[insets] or nil
		if insetsData ~= nil and insetsData.name ~= "None" then
			if key == "IgnoreGuiInset" then
				local want = value and "DeviceSafeInsets" or "CoreUISafeInsets"
				if insetsData.name ~= want then
					coupledKey = "ScreenInsets"
					coupledValue = enumItem("ScreenInsets", want)
				end
			else
				local wantIgnore = insetsData.name == "DeviceSafeInsets"
				if getPropertyValue(record, "IgnoreGuiInset") ~= wantIgnore then
					coupledKey, coupledValue = "IgnoreGuiInset", wantIgnore
				end
			end
		end
	end
	record.properties[key] = value
	if pathApi.noteWorldChange ~= nil
		and (key == "Size" or key == "CanCollide"
			or key == "Label" or key == "PassThrough") then
		pathApi.noteWorldChange(record, key, pathOldBox)
	end
	if aliasKey ~= nil and aliasChanged then
		record.properties[aliasKey] = aliasValue
		markDirty(record, aliasKey)
		replicationState.mark(record, "prop", aliasKey)
	end
	markDirty(record, key)
	replicationState.mark(record, "prop", key)
	-- Revisi pasangan Font (Dot PR112 R1+R2 P2): revisi
	-- hanya naik untuk properti yang benar-benar
	-- berubah/dipublikasikan commit ini — kunci tertulis
	-- selalu (ekornya dipublikasikan), alias hanya bila
	-- aliasChanged. Menaikkan keduanya menelan ekor
	-- tertunda properti lain yang tidak diterbitkan ulang
	-- write bersarang hanya-ubah-satu (mis. listener Font
	-- receiver menulis Font=Gotham saat FontFace
	-- GothamSSm sudah tersimpan: publikasi FontFace
	-- LegacyArial -> GothamSSm hilang). Ekor yang
	-- digantikan write bersarang tetap terdeteksi basi
	-- dari revisi (termasuk kembali ke nilai sama),
	-- bukan dari nilai. Pola sama revisi inset di bawah.
	local fontTailRevision = nil
	if aliasKey ~= nil
		and (key == "Font" or key == "FontFace") then
		record._fontRevisions = record._fontRevisions or {}
		record._fontRevisions[key] =
			(record._fontRevisions[key] or 0) + 1
		if aliasChanged then
			record._fontRevisions[aliasKey] =
				(record._fontRevisions[aliasKey] or 0) + 1
		end
		fontTailRevision = record._fontRevisions[key]
	end
	-- Revisi per properti inset (Sol PR90 turn2 P2): write
	-- langsung maupun coupled menaikkan revisi kuncinya,
	-- supaya notifikasi tertunda yang digantikan write
	-- bersarang (termasuk kembali ke nilai sama) terdeteksi
	-- basi dari revisi, bukan dari nilai.
	if record.className == "ScreenGui"
		and (key == "IgnoreGuiInset" or key == "ScreenInsets") then
		record._insetRevisions = record._insetRevisions or {}
		record._insetRevisions[key] =
			(record._insetRevisions[key] or 0) + 1
	end
	if coupledKey ~= nil then
		record.properties[coupledKey] = coupledValue
		markDirty(record, coupledKey)
		replicationState.mark(record, "prop", coupledKey)
		record._insetRevisions = record._insetRevisions or {}
		record._insetRevisions[coupledKey] =
			(record._insetRevisions[coupledKey] or 0) + 1
		coupledRevision = record._insetRevisions[coupledKey]
	end
	if aliasKey ~= nil and aliasChanged then
		firePropertyChanged(record, aliasKey, aliasValue)
	end
	-- Ekor Font/FontFace basi (Dot PR112 R1 P2): listener
	-- alias menulis pasangan lain, notifikasi nyatanya
	-- sudah fire bersarang; ekor luar tidak fire lagi.
	if fontTailRevision == nil
		or record._fontRevisions[key] == fontTailRevision then
		firePropertyChanged(record, key, value)
	end
	-- slice67/Dot PR140 R1 P2: umumkan transisi
	-- committed dari announced-state (lihat
	-- announceSelection); nilai intermediate yang
	-- diganti callback Changed tidak dapat pasangan
	-- Gained/Lost. Same-value sudah return di jalur
	-- generik sebelum commit.
	if selectionChanged then
		pathApi.announceSelection(record)
	end
	if selectionClear ~= nil then
		local current = selectionClear.properties
			.SelectedObject
		if current ~= nil
			and proxyToRecord[current] == record then
			selectionClear.properties.SelectedObject = nil
			markDirty(selectionClear, "SelectedObject")
			firePropertyChanged(selectionClear,
				"SelectedObject", nil)
			pathApi.announceSelection(selectionClear)
		end
	end
	-- Page-controlled ScrollingFrame: geometri halaman
	-- berubah -> CanvasPosition ikut halaman efektif.
	if pathApi.page ~= nil
		and ((record.className == "UIPageLayout"
			and (key == "Padding"
				or key == "FillDirection"
				or key == "SortOrder"))
			or (record.className == "ScrollingFrame"
				and key == "Size")
			-- Reorder halaman aktif (Dot PR108 R3 P2):
			-- LayoutOrder/UIPadding mengubah indeks/start
			-- halaman efektif, CanvasPosition efektif
			-- harus derive ulang dari geometri, bukan
			-- nilai tersimpan sebelum reorder.
			or (key == "LayoutOrder"
				and pathApi.page.isPageChild(record))
			or (record.className == "UIPadding"
				and (key == "PaddingLeft"
					or key == "PaddingRight"
					or key == "PaddingTop"
					or key == "PaddingBottom")
				and record.parent ~= nil
				and pathApi.page.layoutOf(record.parent)
					~= nil)) then
		local layout = record.className == "UIPageLayout"
			and record
			or pathApi.page.layoutOf(
				record.className == "ScrollingFrame"
					and record or record.parent)
		if layout ~= nil then
			pathApi.page.syncCanvas(layout)
		end
	end
	-- Ancestor resize (Dot PR108 R4 P2): tulis geometri
	-- pada ancestor (Size/AutomaticSize GuiObject,
	-- UIPadding, constraint, layout/flex penentu ukuran
	-- terpasang) mengubah window ter-resolve pager
	-- scale-sized di subtree-nya; offset halaman aktif
	-- derive ulang dari geometri terpasang, bukan nilai
	-- authored tersimpan. syncCanvas no-op bila offset
	-- sama, jadi tulis geometri tanpa pager tetap murah
	-- selain traversal subtree yang sudah dilakukan
	-- notifikasi Absolute di bawah.
	if pathApi.page ~= nil
		and pathApi.page.syncSubtree ~= nil then
		local geometryRoot = nil
		-- Sibling Visible (Dot PR109 P3): hide/show
		-- sibling flex me-reflow lebar pager; offset
		-- halaman aktif derive ulang + signal sekali.
		if (key == "Size" or key == "AutomaticSize"
				or key == "Visible"
				-- SizeConstraint (Dot PR126 R1 P2): basis
				-- skala berubah -> window pager/ancestor
				-- ter-resolve berubah tanpa Size berubah.
				or key == "SizeConstraint")
			and isAClass(record.className, "GuiObject") then
			-- Root parent: sibling resize bisa mengubah
			-- AutomaticSize/flex ancestor bersama.
			geometryRoot = record.parent or record
		elseif record.parent ~= nil
			and ((record.className == "UIPadding"
				and (key == "PaddingLeft"
					or key == "PaddingRight"
					or key == "PaddingTop"
					or key == "PaddingBottom"))
				or (record.className == "UISizeConstraint"
					and (key == "MinSize" or key == "MaxSize"))
				or (record.className
					== "UIAspectRatioConstraint"
					and (key == "AspectRatio"
						or key == "AspectType"
						or key == "DominantAxis"))
				or (record.className == "UIFlexItem"
					and (key == "FlexMode"
						or key == "GrowRatio"
						or key == "ShrinkRatio"
						or key == "ItemLineAlignment"))
				or ((record.className == "UIListLayout"
					or record.className == "UIGridLayout"
					or record.className == "UITableLayout")
					and (key == "Padding"
						or key == "FillDirection"
						or key == "SortOrder"
						or key == "HorizontalFlex"
						or key == "VerticalFlex"
						or key == "Wraps"
						or key == "FillEmptySpaceColumns"
						or key == "FillEmptySpaceRows"
						or key == "MajorAxis"
						or key == "CellSize"
						or key == "CellPadding"
						or key == "FillDirectionMaxCells"))) then
			geometryRoot = record.parent
		end
		if geometryRoot ~= nil then
			pathApi.page.syncSubtree(geometryRoot)
		end
	end
	-- Callback reentrant bisa mengganti pasangan coupled
	-- saat notifikasi kunci tertulis; notifikasi coupled
	-- tertunda yang nilainya sudah digantikan itu basi
	-- (Sol PR90 P2) dan tidak boleh fire.
	if coupledKey ~= nil
		and record._insetRevisions[coupledKey] == coupledRevision then
		firePropertyChanged(record, coupledKey, coupledValue)
	end
	local flexKey = ((record.className == "UIFlexItem"
		and (key == "FlexMode" or key == "GrowRatio"
			or key == "ShrinkRatio" or key == "ItemLineAlignment"))
		or (record.className == "UIListLayout"
			and (key == "HorizontalFlex"
				or key == "VerticalFlex"))
		or (record.className == "UITableLayout"
			and (key == "FillEmptySpaceColumns"
				or key == "FillEmptySpaceRows"
				or key == "MajorAxis" or key == "Padding"
				or key == "FillDirection"
				or key == "SortOrder"
				or key == "HorizontalAlignment"
				or key == "VerticalAlignment"))
		-- UIPageLayout (slice41, cermin blok computed).
		or (record.className == "UIPageLayout"
			and (key == "Padding"
				or key == "FillDirection"
				or key == "SortOrder"
				or key == "HorizontalAlignment"
				or key == "VerticalAlignment"
				or key == "CurrentPage"))
		or (key == "LayoutOrder" and pathApi.page ~= nil
			and pathApi.page.isPageChild(record))
		or (record.className == "UIPadding"
			and (key == "PaddingLeft" or key == "PaddingRight"
				or key == "PaddingTop" or key == "PaddingBottom")
			and pathApi.page ~= nil
			and record.parent ~= nil
			and pathApi.page.layoutOf(record.parent) ~= nil))
		and record.parent ~= nil
		and isGuiClass(record.parent.className)
	if ((key == "Size" or key == "Position" or key == "AnchorPoint"
			-- SizeConstraint (Dot PR126 R1 P2): AbsoluteSize
			-- berubah tanpa Size berubah; listener relayout
			-- harus ternotifikasi, bukan hanya pembaca.
			or key == "SizeConstraint")
		and isGuiClass(record.className))
		or (key == "Scale" and record.className == "UIScale"
			and record.parent ~= nil
			and isGuiClass(record.parent.className))
		or flexKey then
		-- AbsoluteSize/AbsolutePosition terhitung (T11): sinyalnya
		-- ikut fire untuk record + descendant GUI.
		local function fireAbsolute(node)
			local sizeSignal = node.propSignals.AbsoluteSize
			if sizeSignal ~= nil then sizeSignal:Fire() end
			local posSignal = node.propSignals.AbsolutePosition
			if posSignal ~= nil then posSignal:Fire() end
		end
		-- UIScale: yang berubah Absolute parent-nya + turunan.
		-- UIFlexItem: item + sibling se-container ikut berubah,
		-- root = container (grandparent) bila ada.
		local root = record
		if record.className == "UIScale" then
			root = record.parent
		elseif flexKey then
			root = (record.className == "UIListLayout"
				or record.className == "UITableLayout"
				or record.className == "UIPageLayout"
				or record.className == "UIPadding"
				or (key == "LayoutOrder"
					and pathApi.page ~= nil
					and pathApi.page.isPageChild(record)))
				and record.parent
				or record.parent.parent or record.parent
		end
		fireAbsolute(root)
		for _, descendant in descendantsOf(root) do
			if isGuiClass(descendant.className) then
				fireAbsolute(descendant)
			end
		end
	end
	do
		-- Notifikasi properti terhitung GUI (ADR-0054): sinyal
		-- AbsoluteContent/Canvas/Window/TextBounds/TextFits
		-- fire untuk record + ancestor + descendant terkait
		-- saat input layout/teks berubah.
		local computedKeys = {
			Text = true, TextSize = true, LineHeight = true,
			Font = true, FontFace = true,
			Size = true, Position = true, AnchorPoint = true,
			Visible = true, LayoutOrder = true,
			AutomaticSize = true, AutomaticCanvasSize = true,
			CanvasSize = true, CanvasPosition = true,
			FillDirection = true, Wraps = true, SortOrder = true,
			ItemLineAlignment = true, CellSize = true,
			CellPadding = true, FillDirectionMaxCells = true,
			Padding = true, PaddingLeft = true, PaddingRight = true,
			PaddingTop = true, PaddingBottom = true,
			ScrollingDirection = true, ScrollingEnabled = true,
			ScrollBarThickness = true,
			VerticalScrollBarInset = true,
			HorizontalScrollBarInset = true,
			VerticalScrollBarPosition = true,
			MinSize = true, MaxSize = true,
			AspectRatio = true, AspectType = true, Style = true,
			SizeConstraint = true,
			DominantAxis = true,
			MinTextSize = true, MaxTextSize = true, Scale = true,
			FlexMode = true, GrowRatio = true, ShrinkRatio = true,
			HorizontalFlex = true, VerticalFlex = true,
			FillEmptySpaceColumns = true, FillEmptySpaceRows = true,
			MajorAxis = true, CurrentPage = true,
		}
		if computedKeys[key] and record._computedOldValue ~= value
			and (isGuiClass(record.className)
				or (record.parent ~= nil
					and isGuiClass(record.parent.className))) then
			local notified = {}
			local function fireComputed(node)
				if notified[node] then return end
				notified[node] = true
				for _, name in {
					"AbsoluteContentSize", "AbsoluteCanvasSize",
					"AbsoluteWindowSize", "TextBounds", "TextFits",
				} do
					local signal = node.propSignals[name]
					if signal ~= nil then
						-- TextBounds estimasi sama (panjang/
						-- baris sama) bukan perubahan.
						local skip = false
						if node == record and key == "Text"
							and (name == "TextBounds"
								or name == "TextFits")
							and type(record._computedOldValue) == "string"
							and type(value) == "string" then
							local function shape(text)
								local lines, longest = 1, 0
								for line in string.gmatch(
									text .. "\n", "(.-)\n") do
									local count = 0
									for i = 1, #line do
										local byte = string.byte(line, i)
										if byte < 128 or byte >= 192 then
											count += 1
										end
									end
									longest = math.max(longest, count)
									lines += 1
								end
								return longest, lines - 1
							end
							local ow, oh = shape(record._computedOldValue)
							local nw, nh = shape(value)
							skip = ow == nw and oh == nh
						end
						if not skip then signal:Fire() end
					end
				end
			end
			fireComputed(record)
			local cursor = record.parent
			local guard = 0
			while cursor ~= nil and guard < 64 do
				guard += 1
				fireComputed(cursor)
				for _, sibling in cursor.children do
					if sibling ~= record then fireComputed(sibling) end
				end
				cursor = cursor.parent
			end
			for _, descendant in descendantsOf(record) do
				fireComputed(descendant)
			end
			-- UIScale (Dot PR103 P2): TextBounds/Canvas/
			-- Window/Content seluruh subtree parent ikut
			-- berubah, bukan hanya sibling langsung.
			if key == "Scale" and record.className == "UIScale"
				and record.parent ~= nil
				and isGuiClass(record.parent.className) then
				fireComputed(record.parent)
				for _, descendant in descendantsOf(record.parent) do
					fireComputed(descendant)
				end
			end
			-- UIFlexItem (Dot PR104 P2): turunan sibling
			-- terdampak flex (mis. TextLabel nested di item
			-- sibling) harus ternotifikasi: traversal dari
			-- akar container ke seluruh subtree, dedupe
			-- notified menjaga tepat sekali.
			if ((record.className == "UIFlexItem"
				and (key == "FlexMode" or key == "GrowRatio"
					or key == "ShrinkRatio"
					or key == "ItemLineAlignment"))
				or (record.className == "UIListLayout"
					and (key == "HorizontalFlex"
						or key == "VerticalFlex"))
				or (record.className == "UITableLayout"
					and (key == "FillEmptySpaceColumns"
						or key == "FillEmptySpaceRows"
						or key == "MajorAxis"
						or key == "Padding"
						or key == "FillDirection"
						or key == "SortOrder"
						or key == "HorizontalAlignment"
						or key == "VerticalAlignment"))
				-- UIPageLayout (slice41): properti geometri +
				-- CurrentPage, halaman ganti LayoutOrder, dan
				-- UIPadding container menggeser semua halaman.
				or (record.className == "UIPageLayout"
					and (key == "Padding"
						or key == "FillDirection"
						or key == "SortOrder"
						or key == "HorizontalAlignment"
						or key == "VerticalAlignment"
						or key == "CurrentPage"))
				or (key == "LayoutOrder" and pathApi.page ~= nil
					and pathApi.page.isPageChild(record))
				or (record.className == "UIPadding"
					and (key == "PaddingLeft" or key == "PaddingRight"
						or key == "PaddingTop"
						or key == "PaddingBottom")
					and pathApi.page ~= nil
					and record.parent ~= nil
					and pathApi.page.layoutOf(record.parent) ~= nil))
				and record.parent ~= nil
				and isGuiClass(record.parent.className) then
				local container = (record.className == "UIListLayout"
					or record.className == "UITableLayout"
					or record.className == "UIPageLayout"
					or record.className == "UIPadding"
					or (key == "LayoutOrder"
						and pathApi.page ~= nil
						and pathApi.page.isPageChild(record)))
					and record.parent
					or record.parent.parent or record.parent
				fireComputed(container)
				for _, descendant in descendantsOf(container) do
					fireComputed(descendant)
				end
			end
		end
	end
	if record.className == "Sound" and key == "TimePosition"
		and suppressDirty == 0 and not record._soundMethod then
		record._soundOps = record._soundOps or {}
		table.insert(record._soundOps, "Seek:" .. tostring(value))
		markDirty(record, "TimePosition")
	end
	if record.className == "Sound" and key == "Playing"
		and not record._soundMethod and suppressDirty == 0 then
		-- Tulis Playing langsung adalah operasi dalam urutan batch.
		record._soundOps = record._soundOps or {}
		table.insert(record._soundOps,
			if value then "PlayingTrue" else "PlayingFalse")
		markDirty(record, "Playing")
	end
	if record.className == "Sound" and key == "Playing" and value == true then
		-- Tulis Playing langsung = resume/start: IsPaused sinkron.
		if getPropertyValue(record, "IsPaused") then
			setPropertyValue(record, "IsPaused", false)
		end
	end
	if record.className == "Sound" and key == "SoundId" then
		-- Aset baru belum termuat sampai host decode lokal selesai.
		if getPropertyValue(record, "IsLoaded") then
			setPropertyValue(record, "IsLoaded", false)
		end
		if getPropertyValue(record, "TimeLength") ~= 0 then
			setPropertyValue(record, "TimeLength", 0)
		end
	end
	if record.className == "AnimationTrack" and key == "TimePosition"
		and suppressDirty == 0 and not record._animMethod then
		record._animCommandRevision =
			(record._animCommandRevision or 0) + 1
		record._animSyncVirtual = virtualTime
		record._animOps = record._animOps or {}
		table.insert(record._animOps, "Seek:" .. tostring(value))
		markDirty(record, "TimePosition")
	end
	if record.className == "AnimationTrack"
		and (key == "Looped" or key == "Priority")
		and suppressDirty == 0 and not record._animMethod then
		record._animCommandRevision =
			(record._animCommandRevision or 0) + 1
		record._animOps = record._animOps or {}
		table.insert(record._animOps,
			key == "Looped" and `SetLooped:{value}`
				or `SetPriority:{typedData[value].name}`)
		markDirty(record, key)
	end
	if record.className == "AnimationTrack" and key == "Speed"
		and suppressDirty == 0 and not record._animMethod then
		record._animSyncVirtual = virtualTime
		record._animOps = record._animOps or {}
		table.insert(record._animOps, "AdjustSpeed:" .. tostring(value))
		markDirty(record, "AdjustSpeed")
	end
	-- Alias velocity BasePart (ADR-0053): Assembly* dan legacy
	-- Velocity/RotVelocity satu nilai; penulis terakhir menang,
	-- pasangan dikomit tanpa dirty ganda (key tertulis saja yang
	-- masuk changed, host membaca snapshot Physics).
	if isAClass(record.className, "BasePart") and suppressDirty == 0
		and (key == "AssemblyLinearVelocity" or key == "Velocity"
			or key == "AssemblyAngularVelocity"
			or key == "RotVelocity") then
		local pair = key == "AssemblyLinearVelocity" and "Velocity"
			or key == "Velocity" and "AssemblyLinearVelocity"
			or key == "AssemblyAngularVelocity" and "RotVelocity"
			or "AssemblyAngularVelocity"
		record.properties[pair] = value
	end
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
	-- Revisi rute: konteks lama (sebelum pindah) dan baru
	-- (sesudah pindah di akhir fungsi) sama-sama dicatat;
	-- lantai yang masuk/keluar Workspace atau rig tidak
	-- boleh lolos dari stabilitas scan Blocked.
	if pathApi.noteWorldChange ~= nil then
		pathApi.noteWorldChange(record, "Parent", nil, oldParent)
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
		-- T11: DescendantRemoving untuk record + semua descendant
		-- subtree yang pindah (semantik Roblox), bukan root saja.
		local removing = { record }
		for _, descendant in descendantsOf(record) do
			table.insert(removing, descendant)
		end
		for _, node in removing do
			local cursor = oldParent
			while cursor ~= nil do
				fireSignal(cursor, "DescendantRemoving", node.proxy)
				cursor = cursor.parent
			end
		end
	end
	record.parent = newParent
	if newParent ~= nil then
		table.insert(newParent.children, record)
		-- WaitForChild yang menunggu nama ini resume tepat sekali
		-- (waiter dicabut sebelum resume di scheduler).
		SchedulerLib._resolveChildWaiters(newParent.proxy, record.name, record.proxy)
		fireSignal(newParent, "ChildAdded", record.proxy)
		-- T11: DescendantAdded record + descendant subtree ke
		-- semua ancestor baru (quest Desa: root.DescendantAdded
		-- untuk part yang di-parent di bawah root).
		local added = { record }
		for _, descendant in descendantsOf(record) do
			table.insert(added, descendant)
		end
		for _, node in added do
			local cursor = newParent
			while cursor ~= nil do
				fireSignal(cursor, "DescendantAdded", node.proxy)
				cursor = cursor.parent
			end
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
	-- Keluar dari ViewportFrame: viewport lama wajib invalidasi
	-- walau ancestry baru bukan GUI (dirty record saja tidak
	-- cukup, host me-refresh snapshot dari entry gui).
	if oldParent ~= nil then
		local cursor = oldParent
		local guard = 0
		while cursor ~= nil and guard < 64 do
			guard += 1
			if cursor.className == "ViewportFrame" then
				markDirty(cursor, "ViewportScene")
				break
			end
			cursor = cursor.parent
		end
	end
	-- UIPageLayout (slice41): CurrentPage dibetulkan
	-- (halaman pertama bila kosong/tidak valid) SEBELUM
	-- notifikasi Absolute di bawah, supaya callback
	-- membaca halaman/geometri final; tulis langsung +
	-- Changed saja di fix, Absolute tepat sekali dari
	-- blok dedupe ini.
	if pathApi.page ~= nil then
		pathApi.page.onParentChanged(record, oldParent, newParent)
	end
	do
		-- Satu dedupe per node+properti untuk SEMUA jalur
		-- notifikasi setParent (Dot PR103 R2 P2): jalur generik
		-- ancestor/sibling dan jalur subtree UIScale tumpang
		-- tindih di properti turunan; dedupe terpisah mengirim
		-- TextBounds/Canvas/Content dua kali ke node yang sama.
		local notified = {}
		local function fireOnce(node, names)
			local seen = notified[node]
			if seen == nil then
				seen = {}
				notified[node] = seen
			end
			for _, name in names do
				if not seen[name] then
					seen[name] = true
					local signal = node.propSignals[name]
					if signal ~= nil then signal:Fire() end
				end
			end
		end
		local computedNames = {
			"AbsoluteContentSize", "AbsoluteCanvasSize",
			"AbsoluteWindowSize", "TextBounds", "TextFits",
		}
		local function fireComputedAncestors(start)
			local cursor = start
			local guard = 0
			while cursor ~= nil and guard < 64 do
				guard += 1
				fireOnce(cursor, computedNames)
				cursor = cursor.parent
			end
		end
		fireComputedAncestors(oldParent)
		fireComputedAncestors(newParent)
		fireComputedAncestors(record)
		if newParent ~= nil then
			for _, sibling in newParent.children do
				fireComputedAncestors(sibling)
			end
		end
		if oldParent ~= nil then
			for _, sibling in oldParent.children do
				fireComputedAncestors(sibling)
			end
		end
		-- UIScale attach/detach/reparent (Dot PR103 P2):
		-- AbsoluteSize/Position + turunan subtree lama DAN baru
		-- berubah; sinyal keduanya wajib fire (asimetris:
		-- subtree lama kehilangan skala, baru mendapatkannya).
		-- fireOnce yang sama menjamin tepat satu event turunan
		-- walau node sudah kena jalur generik di atas.
		local flexActive = record.className == "UIFlexItem"
			and (typedData[getPropertyValue(record, "FlexMode")].name
					~= "None"
				or typedData[getPropertyValue(
					record, "ItemLineAlignment")].name ~= "Automatic")
		if (record.className == "UIScale"
				and getPropertyValue(record, "Scale") ~= 1)
			or flexActive
			or record.className == "UITableLayout"
			-- UIPageLayout attach/detach/reparent, atau
			-- halaman masuk/keluar container ber-page
			-- (slice41): subtree lama DAN baru.
			or record.className == "UIPageLayout"
			or (pathApi.page ~= nil
				and isAClass(record.className, "GuiObject")
				and (pathApi.page.layoutOf(oldParent) ~= nil
					or pathApi.page.layoutOf(newParent) ~= nil)) then
			local scaleNames = {
				"AbsoluteSize", "AbsolutePosition",
				"AbsoluteContentSize", "AbsoluteCanvasSize",
				"AbsoluteWindowSize", "TextBounds", "TextFits",
			}
			local function fireScaleSubtree(root)
				if root == nil or not isGuiClass(root.className) then
					return
				end
				fireOnce(root, scaleNames)
				for _, descendant in descendantsOf(root) do
					fireOnce(descendant, scaleNames)
				end
			end
			-- UIFlexItem: sibling se-container ikut berubah,
			-- root subtree = container (grandparent).
			if flexActive then
				fireScaleSubtree(oldParent ~= nil
					and (oldParent.parent or oldParent) or nil)
				fireScaleSubtree(newParent ~= nil
					and (newParent.parent or newParent) or nil)
			else
				fireScaleSubtree(oldParent)
				fireScaleSubtree(newParent)
			end
		end
	end
	-- Ancestry berubah: part keturunan ikut dirty supaya host
	-- menambah/mencabut collider saat ancestor pindah masuk/keluar
	-- Workspace (Dot PR#8 B2), bukan hanya record yang di-reparent.
	markDirty(record, "Parent")
	replicationState.mark(record, "parent")
	if pathApi.noteWorldChange ~= nil then
		pathApi.noteWorldChange(record, "Parent", nil, newParent)
	end
	for _, descendant in descendantsOf(record) do
		markDirty(descendant, "Parent")
		-- Ancestry saja: drain snapshot bila baru masuk root
		-- tereplikasi, remove bila keluar, diam bila tetap di dalam.
		replicationState.mark(descendant, "ancestry")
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
	replicationState.mark(record, "tag", tag)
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
	replicationState.mark(record, "tag", tag)
	local signal = tagRemovedSignals[tag]
	if signal ~= nil then
		signal:Fire(record.proxy)
	end
end

-- Animasi lokal (ADR-0052): implementasi diisi sesudah newRecord
-- (CLASS_METHODS/destroyRecord hanya memanggil lewat tabel ini).
local animationApi = {}
local cancelTweensFor = function() end -- diisi blok Tween T08
destroyRecord = function(record, replicaRemoved)
	-- Idempotent + reentrant (Dot PR103 R4 P2): Destroy
	-- lagi saat destroy in-flight (callback ChildRemoved/
	-- notify turunan) adalah no-op — satu destroy saja,
	-- liveCount berkurang tepat sekali, notify tidak
	-- berulang. Kaskade luar yang menyelesaikan.
	if record.destroyed or record._destroying then
		return
	end
	-- Tandai sedang hancur sebelum kaskade anak: Destroy
	-- UIScale di dalam subtree yang ikut hancur tidak boleh
	-- menotifikasi node yang sedang mati (Dot PR103 R3 P2).
	record._destroying = true
	-- Budget scan subtree revisi rute dibagi satu
	-- kaskade Destroy (termasuk Destroy bersarang dari
	-- callback): habis = relevan untuk semua entry,
	-- bukan scan kuadratik per descendant.
	local pathDestroyOuter = not pathApi._inDestroy
	if pathDestroyOuter then
		pathApi._inDestroy = true
		pathApi._destroyNoteBudget = 2048
	end
	if pathApi.noteWorldChange ~= nil then
		pathApi.noteWorldChange(record, "Destroy", nil,
			record.parent)
	end
	-- Anak dulu (rekursif), lalu lepas dari parent.
	local children = table.clone(record.children)
	for _, child in children do
		destroyRecord(child, replicaRemoved)
	end
	record.children = {}
	-- Animator/AnimationController hancur: track-nya ikut
	-- hancur (ADR-0052); track hancur lepas dari Animator.
	if animationApi.onDestroy then
		animationApi.onDestroy(record)
	end
	-- Input slice18: tombol sentuh ContextAction yang
	-- di-Destroy script meng-unbind aksinya (Cancel bila
	-- sedang ditahan); TextBox fokus yang hancur melepas
	-- fokus logis supaya keyboard tidak macet processed.
	if inputApi.onDestroy then
		inputApi.onDestroy(record)
	end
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
		-- Cache info pathfinding (ADR-0058): invalidasi
		-- lagi sesudah lepas dari parent -- refill
		-- handler di tengah kaskade Destroy bisa
		-- membaca Humanoid/Modifier yang saat itu
		-- belum lepas/belum destroyed.
		if pathApi.dropNodeInfo ~= nil then
			pathApi.dropNodeInfo(record)
			if record.className == "Humanoid"
				or record.className
					== "PathfindingModifier" then
				pathApi.dropNodeInfo(parent)
			end
		end
		fireSignal(parent, "ChildRemoved", record.proxy)
		-- Destroy UIScale (Dot PR103 R3 P2): sama seperti
		-- detach/scale-change, subtree parent yang MASIH HIDUP
		-- wajib ternotifikasi tepat sekali (Absolute+turunan,
		-- nilai sudah tanpa skala karena record terlepas).
		-- Parent ikut hancur (_destroying/destroyed) = diam,
		-- callback tidak jalan di subtree yang sedang mati.
		local flexActive = record.className == "UIFlexItem"
			and (typedData[getPropertyValue(record, "FlexMode")].name
					~= "None"
				or typedData[getPropertyValue(
					record, "ItemLineAlignment")].name ~= "Automatic")
		local notifyRoot = flexActive
			and (parent.parent or parent) or parent
		-- UIPageLayout (slice41): halaman/layout hancur ->
		-- CurrentPage container yang masih hidup
		-- dibetulkan sebelum notifikasi tepat sekali.
		if pathApi.page ~= nil
			and not parent._destroying and not parent.destroyed then
			pathApi.page.fixForContainer(parent)
			-- Destroy anak geometri (UIPadding ancestor/
			-- pager dll): sama seperti detach, offset
			-- derived pager di subtree parent yang masih
			-- hidup dinotifikasi tepat sekali (P3 PR108).
			pathApi.page.syncSubtree(parent)
		end
		if ((record.className == "UIScale"
				and getPropertyValue(record, "Scale") ~= 1)
				or flexActive
				or record.className == "UITableLayout"
				or record.className == "UIPageLayout"
				or (pathApi.page ~= nil
					and isAClass(record.className, "GuiObject")
					and pathApi.page.layoutOf(parent) ~= nil))
			and not parent._destroying
			and not parent.destroyed
			and not notifyRoot._destroying
			and not notifyRoot.destroyed
			and isGuiClass(parent.className) then
			local notified = {}
			local function fireOnce(node, names)
				if node._destroying or node.destroyed then
					return
				end
				local seen = notified[node]
				if seen == nil then
					seen = {}
					notified[node] = seen
				end
				for _, name in names do
					if not seen[name] then
						seen[name] = true
						local signal = node.propSignals[name]
						if signal ~= nil then signal:Fire() end
					end
				end
			end
			local scaleNames = {
				"AbsoluteSize", "AbsolutePosition",
				"AbsoluteContentSize", "AbsoluteCanvasSize",
				"AbsoluteWindowSize", "TextBounds", "TextFits",
			}
			fireOnce(notifyRoot, scaleNames)
			for _, descendant in descendantsOf(notifyRoot) do
				fireOnce(descendant, scaleNames)
			end
			local computedNames = {
				"AbsoluteContentSize", "AbsoluteCanvasSize",
				"AbsoluteWindowSize", "TextBounds", "TextFits",
			}
			local cursor = notifyRoot.parent
			local guard = 0
			while cursor ~= nil and guard < 64 do
				guard += 1
				fireOnce(cursor, computedNames)
				cursor = cursor.parent
			end
		end
	end
	-- ObjectValue yang menunjuk ke sini menjadi nil + Changed(nil).
	-- Ref generik lain (Part0 dll) tetap menunjuk record destroyed.
	for valueRecord in objectValues do
		if valueRecord ~= record and valueRecord.properties.Value == record.proxy then
			valueRecord.properties.Value = nil
			replicationState.mark(valueRecord, "prop", "Value")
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
	for i = #moveState.queue, 1, -1 do
		local req = moveState.queue[i]
		if req.humanoid == record or req.hrp == record
			or req.model == record then
			moveState.byHumanoid[req.humanoid] = nil
			table.remove(moveState.queue, i)
		end
	end
	if parent ~= nil then
		local cursor = parent
		local guard = 0
		while cursor ~= nil and guard < 64 do
			guard += 1
			if cursor.className == "ViewportFrame" then
				markDirty(cursor, "ViewportScene")
				break
			end
			cursor = cursor.parent
		end
	end
	record.destroyed = true
	record.replicaRemoved = replicaRemoved
	replicationState.mark(record, "destroy")
	promptRecords[record] = nil
	worldGuiRecords[record] = nil
	record.parentLocked = true
	markDirty(record, "Destroyed")
	recordsById[record.id] = nil
	liveCount -= 1
	-- Semua sinyal diputus; thread Signal:Wait resume nil.
	-- Pengecualian Dot PR140 R2: record announced yang
	-- self-Destroy di callback SelectionGained (drain
	-- masih jalan) — SelectionLost ditunda clear-nya
	-- sampai drain luar mengirim terminal Lost sekali.
	for signalName, signal in record.signals do
		local guiService = serviceRecords.GuiService
		if signalName == "SelectionLost"
			and guiService ~= nil
			and guiService._selectionAnnouncing
			and guiService._selectionAnnounced == record
			and guiService._selectionDeferredLostSignal
				== nil then
			guiService._selectionDeferredLostSignal = signal
			guiService._selectionDeferredLostRecord = record
		else
			clearSignal(signal)
		end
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
	if pathDestroyOuter then
		pathApi._inDestroy = nil
		pathApi._destroyNoteBudget = nil
	end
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
		sourceInstanceId = record.sourceInstanceId,
	}
	idMap[record] = copy
	-- Proxy dibuat di makeProxy; clone dirakit sesudah definisinya
	-- lewat cloneWithProxy di bawah (forward lewat METHODS.Clone).
	return copy
end

local makeProxy -- forward

local function finishClone(record, idMap)
	local copy = idMap[record]
	if copy.proxy == nil then makeProxy(copy) end
	recordsById[copy.id] = copy
	registerLiveRecord(copy)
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
	-- Proxy semua salinan dulu: Ref ke descendant (mis.
	-- ViewportFrame.CurrentCamera) di-remap saat property
	-- disalin, sebelum finishClone descendant itu berjalan.
	for _, copy in idMap do
		if copy.proxy == nil then makeProxy(copy) end
	end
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
		while pos <= #str do
			local byte = string.byte(str, pos)
			if byte ~= 32 and byte ~= 9 and byte ~= 10 and byte ~= 13 then
				break
			end
			pos += 1
		end
	end
	local function parseString()
		pos += 1 -- quote pembuka
		-- Jalur cepat bundle JSON multi-MB: string tanpa escape
		-- diambil sekali potong, bukan per byte.
		local stop = string.find(str, '["\\]', pos)
		if stop ~= nil and string.byte(str, stop) == 34 then
			local segment = string.sub(str, pos, stop - 1)
			pos = stop + 1
			return segment
		end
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
		local byte = string.byte(str, pos)
		if byte == 123 then -- {
			pos += 1
			local obj = {}
			skipWs()
			if string.byte(str, pos) == 125 then pos += 1; return obj end
			while true do
				skipWs()
				local key = parseString()
				skipWs()
				pos += 1 -- :
				obj[key] = parseValue()
				skipWs()
				local sep = string.byte(str, pos)
				pos += 1
				if sep == 125 then break end
			end
			return obj
		elseif byte == 91 then -- [
			pos += 1
			local arr = { __jsonArray = 0 }
			skipWs()
			if string.byte(str, pos) == 93 then pos += 1; return arr end
			while true do
				local value = parseValue()
				arr.__jsonArray += 1
				arr[arr.__jsonArray] = value
				skipWs()
				local sep = string.byte(str, pos)
				pos += 1
				if sep == 93 then break end
			end
			return arr
		elseif byte == 34 then -- "
			return parseString()
		elseif byte == 116 then -- true
			pos += 4; return true
		elseif byte == 102 then -- false
			pos += 5; return false
		elseif byte == 110 then -- null
			pos += 4; return nil
		else
			local numStr = string.match(string.sub(str, pos, pos + 40), "^%-?%d+%.?%d*[eE]?[%-+]?%d*")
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

do
	local function stripJsonArrayMarkers(value)
		if type(value) ~= "table" then return value end
		local stack = { value }
		while #stack > 0 do
			local current = table.remove(stack)
			current.__jsonArray = nil
			for _, item in current do
				if type(item) == "table" then
					table.insert(stack, item)
				end
			end
		end
		return value
	end
	-- String host >256KB merusak stack interop WASM; ambil
	-- JSON bundle per potongan 100k char lalu gabung di Luau.
	local parts = {}
	local chunkIndex = 0
	while true do
		local chunk = __hostBundleJsonChunk(chunkIndex)
		if chunk == "" then break end
		table.insert(parts, chunk)
		chunkIndex += 1
	end
	BUNDLE = stripJsonArrayMarkers(jsonDecode(table.concat(parts)))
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
		elseif kind == "BrickColor" then return { t = kind, v = data.number }
		elseif kind == "Font" then
			return { t = kind, v = {
				family = data.family,
				weight = typedData[data.weight].name,
				style = typedData[data.style].name } }
		end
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
	if t == "Font" then
		if type(node.v) ~= "table" or type(node.v.family) ~= "string"
			or not pathApi.font.weightNames[node.v.weight or "Regular"]
			or not pathApi.font.styleNames[node.v.style or "Normal"] then
			error("Remote: payload Font tidak valid", 2)
		end
		return pathApi.font.make(node.v.family, node.v.weight, node.v.style)
	end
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
-- invokeId -> { remoteId, co?, earlyOk?, earlyArgs? }: korelasi
-- terikat remote asal; respond dini (sebelum waiter terdaftar,
-- transport sinkron/reentrant) di-buffer, bukan dibuang.
local pendingInvokes = {}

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
	local entry = { remoteId = record.id }
	pendingInvokes[invokeId] = entry
	local sendOk, sendErr = pcall(remoteSend, "invoke", record, payload, invokeId)
	if not sendOk then
		pendingInvokes[invokeId] = nil
		error(sendErr, 2)
	end
	if entry.earlyArgs ~= nil then
		-- Respond tiba reentrant selama remoteSend, sebelum yield.
		pendingInvokes[invokeId] = nil
		if not entry.earlyOk then error(entry.earlyArgs[1], 2) end
		return table.unpack(entry.earlyArgs, 1, entry.earlyArgs.n)
	end
	local ok, results = SchedulerLib._yield(function(co)
		entry.co = co
	end)
	if not ok then error(results, 2) end
	return table.unpack(results, 1, results.n)
end


-- T11 API shim (audit script Desa gate26) ---------------------------
-- Jam virtual konteks: maju di __tweenStep (fase pertama step
-- host), sumber GetServerTimeNow + argumen Stepped. Server/client
-- jam terpisah tapi di-step dt sama oleh host, jadi aproksimasi
-- sinkron. Heartbeat/RenderStepped/Stepped di-fire di KEDUA
-- konteks sesudah update tween (Roblox: RenderStepped client
-- saja, Heartbeat sesudah fisika; di sini satu fase frame).
local virtualTime = 0
local guidCounter = 0
local renderStepCallbacks = {} -- name -> { priority, fn }
local bindToCloseCallbacks = {}
local dataStoreMocks = {} -- "name\0scope" -> store proxy

local function modelPivot(record)
	-- WorldPivot tersimpan (semantik Roblox: hanya PivotTo yang
	-- mengubahnya; part digeser manual tidak menggeser pivot).
	-- Awal: PrimaryPart CFrame, else centroid descendant BasePart
	-- rotasi identitas, else origin.
	if record._worldPivot ~= nil then
		return record._worldPivot
	end
	local stored = record.properties.WorldPivot
	if stored ~= nil and typedData[stored] ~= nil
		and typedData[stored].kind == "CFrame" then
		record._worldPivot = stored
		return stored
	end
	local primary = getPropertyValue(record, "PrimaryPart")
	local primaryRecord = type(primary) == "table"
		and proxyToRecord[primary] or nil
	local pivot
	if primaryRecord ~= nil and not primaryRecord.destroyed
		and isAClass(primaryRecord.className, "BasePart") then
		pivot = getPropertyValue(primaryRecord, "CFrame")
	else
		local sx, sy, sz, n = 0, 0, 0, 0
		for _, descendant in descendantsOf(record) do
			if isAClass(descendant.className, "BasePart")
				and not descendant.destroyed then
				local cf = typedData[
					getPropertyValue(descendant, "CFrame")]
				sx += cf.x; sy += cf.y; sz += cf.z; n += 1
			end
		end
		pivot = n > 0 and makeCFrame(sx / n, sy / n, sz / n)
			or makeCFrame(0, 0, 0)
	end
	record._worldPivot = pivot
	return pivot
end

local function pivotTo(record, target)
	local data = type(target) == "table" and typedData[target] or nil
	if data == nil or data.kind ~= "CFrame" then
		error("PivotTo: argumen harus CFrame", 3)
	end
	if isAClass(record.className, "BasePart") then
		setPropertyValue(record, "CFrame", target)
		return
	end
	-- Semua descendant BasePart digeser delta = target * pivot^-1
	-- (dirty+Changed per part lewat setPropertyValue); pivot Model
	-- bersarang ikut digeser delta yang sama.
	local delta = cframeMultiply(target,
		TYPED_METHODS.CFrame.Inverse(modelPivot(record)))
	for _, descendant in descendantsOf(record) do
		if descendant._worldPivot ~= nil then
			descendant._worldPivot = cframeMultiply(delta,
				descendant._worldPivot)
		end
		if isAClass(descendant.className, "BasePart")
			and not descendant.destroyed then
			setPropertyValue(descendant, "CFrame", cframeMultiply(
				delta, getPropertyValue(descendant, "CFrame")))
		end
	end
	record._worldPivot = target
end

-- Workspace:Raycast subset AABB (T11): ray vs world-AABB tiap
-- descendant BasePart (part berotasi = AABB pembungkusnya,
-- aproksimasi terdokumentasi; Terrain voxel dikecualikan, tanah
-- Desa adalah Part). Default: CanQuery=false dilewati.
-- RespectCanCollide=true memakai CanCollide sebagai
-- pengganti CanQuery: skip iff CanCollide=false, apa pun
-- CanQuery-nya (slice24, Dot PR91). Filter
-- Exclude/Include
-- atas subtree FilterDescendantsInstances. Origin di dalam part
-- tidak hit (backface). Direction = vektor penuh, |direction|
-- adalah jarak maksimum (semantik Roblox).
local function raycastWorkspace(record, origin, direction, params)
	local o = type(origin) == "table" and typedData[origin] or nil
	local d = type(direction) == "table" and typedData[direction] or nil
	if o == nil or o.kind ~= "Vector3" or d == nil
		or d.kind ~= "Vector3" then
		error("Workspace:Raycast: origin/direction harus Vector3", 3)
	end
	local filterTypeName = "Exclude"
	local filterRoots = {}
	local respectCanCollide = false
	if params ~= nil then
		local pd = type(params) == "table" and typedData[params] or nil
		if pd == nil or pd.kind ~= "RaycastParams" then
			error("Workspace:Raycast: argumen ketiga harus "
				.. "RaycastParams atau nil", 3)
		end
		filterTypeName = typedData[pd.filterType].name
		respectCanCollide = pd.respectCanCollide == true
		for _, instance in pd.filterDescendants do
			local root = type(instance) == "table"
				and proxyToRecord[instance] or nil
			if root ~= nil then
				table.insert(filterRoots, root)
			end
		end
	end
	local dirLen = math.sqrt(d.x ^ 2 + d.y ^ 2 + d.z ^ 2)
	if dirLen == 0 then
		return nil
	end
	local bestT, bestPart, bestNormal = nil, nil, nil
	for _, part in descendantsOf(record) do
		if part.destroyed or part.className == "Terrain"
			or not isAClass(part.className, "BasePart")
			or (respectCanCollide
				and part.properties.CanCollide == false)
			or (not respectCanCollide
				and part.properties.CanQuery == false) then
			continue
		end
		if #filterRoots > 0 then
			local inside = false
			local cursor = part
			while cursor ~= nil and not inside do
				for _, root in filterRoots do
					if cursor == root then
						inside = true
						break
					end
				end
				cursor = cursor.parent
			end
			if filterTypeName == "Exclude" and inside then
				continue
			end
			if filterTypeName == "Include" and not inside then
				continue
			end
		end
		-- Akses properties langsung (bukan getPropertyValue):
		-- Raycast dipanggil tiap frame atas ribuan part Desa.
		local cfData
		if part.properties.CFrame ~= nil then
			cfData = typedData[part.properties.CFrame]
		elseif part.properties.Position ~= nil then
			local pos = typedData[part.properties.Position]
			cfData = { x = pos.x, y = pos.y, z = pos.z,
				r = IDENTITY_ROTATION }
		else
			cfData = { x = 0, y = 0, z = 0, r = IDENTITY_ROTATION }
		end
		local size = part.properties.Size ~= nil
			and typedData[part.properties.Size]
			or { x = 4, y = 1, z = 2 }
		local r = cfData.r
		local half = {
			(math.abs(r[1]) * size.x + math.abs(r[2]) * size.y
				+ math.abs(r[3]) * size.z) / 2,
			(math.abs(r[4]) * size.x + math.abs(r[5]) * size.y
				+ math.abs(r[6]) * size.z) / 2,
			(math.abs(r[7]) * size.x + math.abs(r[8]) * size.y
				+ math.abs(r[9]) * size.z) / 2,
		}
		local center = { cfData.x, cfData.y, cfData.z }
		local originArr = { o.x, o.y, o.z }
		local dirArr = { d.x, d.y, d.z }
		local tMin, tMax = -math.huge, math.huge
		local normalAxis, normalSign = nil, 0
		local missed = false
		for axis = 1, 3 do
			local lo = center[axis] - half[axis]
			local hi = center[axis] + half[axis]
			if math.abs(dirArr[axis]) < 1e-12 then
				if originArr[axis] < lo or originArr[axis] > hi then
					missed = true
					break
				end
			else
				local t1 = (lo - originArr[axis]) / dirArr[axis]
				local t2 = (hi - originArr[axis]) / dirArr[axis]
				local tNear = math.min(t1, t2)
				local tFar = math.max(t1, t2)
				if tNear > tMin then
					tMin = tNear
					normalAxis = axis
					normalSign = dirArr[axis] > 0 and -1 or 1
				end
				tMax = math.min(tMax, tFar)
				if tMin > tMax then
					missed = true
					break
				end
			end
		end
		if missed or tMin < 0 or tMin > 1 or normalAxis == nil then
			continue
		end
		if bestT == nil or tMin < bestT then
			bestT, bestPart = tMin, part
			bestNormal = { 0, 0, 0 }
			bestNormal[normalAxis] = normalSign
		end
	end
	if bestPart == nil then
		return nil
	end
	return {
		Position = makeTyped("Vector3", {
			x = o.x + d.x * bestT, y = o.y + d.y * bestT,
			z = o.z + d.z * bestT }),
		Normal = makeTyped("Vector3", {
			x = bestNormal[1], y = bestNormal[2], z = bestNormal[3] }),
		Material = getPropertyValue(bestPart, "Material"),
		Instance = bestPart.proxy,
		Distance = bestT * dirLen,
	}
end

-- AbsoluteSize/AbsolutePosition terhitung (T11, V9 viewport host
-- sebenarnya): UDim2 terhadap parent GUI, akar ScreenGui =
-- GUI_VIEWPORT (ukuran view player px CSS, diperbarui host saat
-- resize). Layout offset-pixel script (Desa MAIN di
-- UDim2.new(0, W/2, 0, rowY) dari AbsoluteSize) hanya benar bila
-- viewport ini sama dengan view yang dirender DomHud.
local function isGuiContainer(record)
	return record ~= nil and (isAClass(record.className, "GuiObject")
		or record.className == "ScreenGui"
		or record.className == "BillboardGui"
		or record.className == "SurfaceGui")
end
-- Layout Luau = cermin DomHud.layoutChildren/contentSize/
-- applySizeModifiers (fix loop1 Dot PR#47 P2): AbsoluteSize/
-- AbsolutePosition yang dibaca script responsif sama dengan kotak
-- yang dirender DOM — UIPadding, UIListLayout (SortOrder/Wraps/
-- alignment), UIGridLayout (sel/StartCorner/alignment),
-- AutomaticSize extent konten/teks, UISizeConstraint,
-- UIAspectRatioConstraint, ScrollingFrame CanvasSize/
-- AutomaticCanvasSize. Satu tabel helper (limit local chunk).
-- Satu tabel untuk tiga fungsi (limit 200 local chunk):
-- size/position/computed (AbsoluteContent/Canvas/Window).
local guiAbsolute = {}
do
local guiLayout = {}
guiLayout.modifiers = {
	UICorner = true, UIStroke = true, UIPadding = true,
	UIListLayout = true, UIGridLayout = true, UITableLayout = true,
	UIPageLayout = true,
	UIGradient = true,
	UIScale = true, UIFlexItem = true, UIAspectRatioConstraint = true,
	UISizeConstraint = true, UITextSizeConstraint = true,
}
function guiLayout.enum(record, key, fallback)
	local value = getPropertyValue(record, key)
	local data = type(value) == "table" and typedData[value] or nil
	return data ~= nil and data.name or fallback
end
function guiLayout.num(record, key, fallback)
	local value = getPropertyValue(record, key)
	return type(value) == "number" and value or fallback
end
function guiLayout.udim2(record, key, xs, xo, ys, yo)
	local value = getPropertyValue(record, key)
	local data = type(value) == "table" and typedData[value] or nil
	if data == nil then return xs, xo, ys, yo end
	return data.xs, data.xo, data.ys, data.yo
end
-- SizeConstraint (slice54, cermin DomHud sizeBasis):
-- RelativeXX kedua sumbu skala Size terhadap lebar parent,
-- RelativeYY terhadap tinggi, RelativeXY per sumbu.
-- Position tidak ikut.
function guiLayout.authoredSize(record, parentW, parentH)
	local xs, xo, ys, yo =
		guiLayout.udim2(record, "Size", 0, 100, 0, 100)
	local mode = guiLayout.enum(record, "SizeConstraint",
		"RelativeXY")
	local basisW = mode == "RelativeYY" and parentH or parentW
	local basisH = mode == "RelativeXX" and parentW or parentH
	return math.max(0, xs * basisW + xo),
		math.max(0, ys * basisH + yo)
end
function guiLayout.udimPx(record, key, parent)
	local value = getPropertyValue(record, key)
	local data = type(value) == "table" and typedData[value] or nil
	if data == nil then return 0 end
	return data.scale * parent + data.offset
end
function guiLayout.vec2(record, key)
	local value = getPropertyValue(record, key)
	local data = type(value) == "table" and typedData[value] or nil
	if data == nil then return 0, 0 end
	return data.x, data.y
end
function guiLayout.childOfClass(record, className)
	for _, child in record.children do
		if child.className == className then return child end
	end
	return nil
end
-- UIScale (slice36): mengalikan AbsoluteSize parent + semua
-- anak (semantik Roblox); layout internal tetap authored
-- (cermin DomHud: transform scale visual di atas kotak
-- authored), Absolute* = authored x skala kumulatif.
function guiLayout.ownScale(record)
	local scale = guiLayout.childOfClass(record, "UIScale")
	if scale == nil then return 1 end
	return guiLayout.num(scale, "Scale", 1)
end
function guiLayout.cumulativeScale(record)
	local total = 1
	local cursor = record
	local guard = 0
	while cursor ~= nil and guard < 64 do
		guard += 1
		if isAClass(cursor.className, "GuiObject") then
			total *= guiLayout.ownScale(cursor)
		end
		cursor = cursor.parent
	end
	return total
end
function guiLayout.objects(record)
	-- Hanya GuiObject yang ikut layout (ADR-0054): anak
	-- Sound/WorldModel/Camera/dll bukan kotak GUI 100x100.
	local objects = {}
	for _, child in record.children do
		if isAClass(child.className, "GuiObject") then
			table.insert(objects, child)
		end
	end
	return objects
end
function guiLayout.flowObjects(record)
	-- UIList/UIGrid mengabaikan Visible=false (reflow saat
	-- toggle, semantik Roblox); posisi absolut tetap ada.
	local objects = {}
	for _, child in guiLayout.objects(record) do
		if getPropertyValue(child, "Visible") ~= false then
			table.insert(objects, child)
		end
	end
	return objects
end
-- UIFlexItem (slice37): distribusi ruang sumbu utama
-- UIListLayout per garis. Rasio resmi Roblox: Grow 1:0,
-- Shrink 0:1, Fill 1:1; hanya Custom memakai
-- GrowRatio/ShrinkRatio authored. Shrink
-- berbobot rasio x basis (cermin flex CSS), lantai
-- MinSize sumbu utama (slice38; tanpa constraint 0)
-- dengan redistribusi sisa overflow ke item lain.
-- Counter kunjungan measure/remeasure (slice39, P3
-- test-only cermin DomHud flexStats): ceiling
-- deepGrow dibuktikan angka, bukan hanya selesai.
-- Privat harness (Dot PR106 R1 P2): tabel lokal
-- bootstrap, TIDAK attribute Instance — layout biasa
-- tidak mengubah state yang terlihat script. Host
-- baca/reset via dispatch "flexStats" saja.
guiAbsolute.flexStats = { measure = 0, remeasure = 0 }
function guiLayout.bumpStat(name)
	guiAbsolute.flexStats[name] += 1
end
-- Mode flex sumbu utama/silang UIListLayout (slice39).
function guiLayout.mainFlex(list, horizontal)
	return guiLayout.enum(list,
		horizontal and "HorizontalFlex" or "VerticalFlex", "None")
end
function guiLayout.crossFlex(list, horizontal)
	return guiLayout.enum(list,
		horizontal and "VerticalFlex" or "HorizontalFlex", "None")
end
-- Offset+gap ekstra Space* per garis: free dibagi
-- Between (n-1 celah), Around (n celah, setengah tepi),
-- Evenly (n+1 celah sama). free<=0/n<=1 Between = 0.
function guiLayout.spaceDist(mode, free, count)
	if free <= 0 or count <= 0 then return 0, 0 end
	if mode == "SpaceBetween" then
		if count < 2 then return 0, 0 end
		return 0, free / (count - 1)
	elseif mode == "SpaceAround" then
		local unit = free / count
		return unit / 2, unit
	elseif mode == "SpaceEvenly" then
		local unit = free / (count + 1)
		return unit, unit
	end
	return 0, 0
end
function guiLayout.flexOf(child)
	local flex = guiLayout.childOfClass(child, "UIFlexItem")
	if flex == nil then return nil end
	local mode = guiLayout.enum(flex, "FlexMode", "None")
	local grow = math.max(0, guiLayout.num(flex, "GrowRatio", 1))
	local shrink = math.max(0, guiLayout.num(flex, "ShrinkRatio", 1))
	if mode == "Fill" then return { grow = 1, shrink = 1, item = flex } end
	if mode == "Grow" then return { grow = 1, shrink = 0, item = flex } end
	if mode == "Shrink" then return { grow = 0, shrink = 1, item = flex } end
	if mode == "Custom" then
		return { grow = grow, shrink = shrink, item = flex }
	end
	-- None: tanpa flex, tapi ItemLineAlignment item tetap berlaku.
	return { grow = 0, shrink = 0, item = flex }
end
-- Item flex AutomaticSize sumbu silang murni: measure
-- silang ditunda sampai sesudah flex (Dot newbrief R2
-- P2, cermin DomHud flexDeferredCross). Ukur pra-flex
-- + remeasure pasca-flex tiap level nested Grow =
-- kunjungan eksponensial; tunda = subtree diukur
-- tepat sekali dari main final. Aspect dikecualikan.
function guiLayout.flexDeferredCross(child, horizontal,
		mainFlexMode)
	local flex = guiLayout.flexOf(child)
	-- Effective mode: item tanpa UIFlexItem di bawah
	-- HorizontalFlex/VerticalFlex=Fill grow implisit
	-- (Dot PR106 R1 P2) — defer sama seperti Grow
	-- eksplisit, di measure maupun placement.
	local grow = flex ~= nil and flex.grow
		or (mainFlexMode == "Fill" and 1 or 0)
	local shrink = flex ~= nil and flex.shrink or 0
	if grow + shrink <= 0 then
		return false
	end
	if guiLayout.childOfClass(child,
			"UIAspectRatioConstraint") ~= nil then
		return false
	end
	return guiLayout.enum(child, "AutomaticSize", "None")
		== (horizontal and "Y" or "X")
end
function guiLayout.clampOnly(child, w, h)
	local constraint =
		guiLayout.childOfClass(child, "UISizeConstraint")
	if constraint == nil then return w, h end
	local maxX, maxY = guiLayout.vec2(constraint, "MaxSize")
	local minX, minY = guiLayout.vec2(constraint, "MinSize")
	if maxX > 0 then w = math.min(w, maxX) end
	if maxY > 0 then h = math.min(h, maxY) end
	return math.max(w, minX), math.max(h, minY)
end
function guiLayout.applyFlex(sizes, objects, horizontal, limit, gap, lines, mainFlexMode)
	-- Snapshot sumbu utama pra-flex: remeasureCross hanya
	-- untuk item yang main-nya benar berubah (Dot
	-- newbrief R1 P2). Tanpa flex / main tetap = nol
	-- kunjungan ulang subtree.
	local beforeMain = {}
	for i, item in sizes do
		beforeMain[i] = horizontal and item.w or item.h
	end
	local function mainCap(child)
		local constraint =
			guiLayout.childOfClass(child, "UISizeConstraint")
		if constraint == nil then return math.huge end
		local maxX, maxY = guiLayout.vec2(constraint, "MaxSize")
		local cap = horizontal and maxX or maxY
		return cap > 0 and cap or math.huge
	end
	-- Lantai Shrink = MinSize sumbu utama (slice38,
	-- cermin DomHud mainFloor): item mentok lantai
	-- berhenti menyusut, sisa overflow didistribusi
	-- ulang ke shrinker lain, sama seperti Grow cap.
	local function mainFloor(child)
		local constraint =
			guiLayout.childOfClass(child, "UISizeConstraint")
		if constraint == nil then return 0 end
		local minX, minY = guiLayout.vec2(constraint, "MinSize")
		return math.max(0, horizontal and minX or minY)
	end
	for _, line in lines do
		local count = line.last - line.first + 1
		local used = gap * math.max(0, count - 1)
		for i = line.first, line.last do
			used += horizontal and sizes[i].w or sizes[i].h
		end
		local free = limit - used
		if free > 0 then
			-- Grow ter-clamp MaxSize sumbu utama (Dot
			-- newbrief R1 P2): item mentok cap berhenti,
			-- sisa free didistribusi ulang ke grower lain.
			local remaining = free
			for _ = 1, count do
				if remaining <= 0 then break end
				local totalGrow = 0
				for i = line.first, line.last do
				local flex = guiLayout.flexOf(objects[i])
					local grow = flex ~= nil and flex.grow
						or (mainFlexMode == "Fill" and 1 or 0)
				local main = horizontal and sizes[i].w
					or sizes[i].h
				if grow > 0
							and main < mainCap(objects[i]) then
						totalGrow += grow
					end
				end
				if totalGrow <= 0 then break end
				local applied = 0
				for i = line.first, line.last do
				local flex = guiLayout.flexOf(objects[i])
					local grow = flex ~= nil and flex.grow
						or (mainFlexMode == "Fill" and 1 or 0)
					if grow > 0 then
						local main = horizontal and sizes[i].w
							or sizes[i].h
						local add = math.min(
							mainCap(objects[i]) - main,
							remaining * grow / totalGrow)
						if add > 0 then
							if horizontal then sizes[i].w += add
							else sizes[i].h += add end
							applied += add
						end
					end
				end
				remaining -= applied
				if applied <= 0 then break end
			end
		elseif free < 0 then
			local overflow = -free
			for _ = 1, count do
				if overflow <= 0 then break end
				local totalWeight = 0
				for i = line.first, line.last do
					local flex = guiLayout.flexOf(objects[i])
					local basis = horizontal and sizes[i].w or sizes[i].h
					if flex ~= nil and flex.shrink > 0
							and basis > mainFloor(objects[i]) then
						totalWeight += flex.shrink * basis
					end
				end
				if totalWeight <= 0 then break end
				local applied = 0
				for i = line.first, line.last do
					local flex = guiLayout.flexOf(objects[i])
					local basis = horizontal and sizes[i].w or sizes[i].h
					if flex ~= nil and flex.shrink > 0
							and basis > mainFloor(objects[i]) then
						local cut = math.min(
							basis - mainFloor(objects[i]),
							overflow * flex.shrink * basis / totalWeight)
						if horizontal then sizes[i].w -= cut
						else sizes[i].h -= cut end
						applied += cut
					end
				end
				overflow -= applied
				if applied <= 0 then break end
			end
		end
	end
	return beforeMain
end
-- Nested flex (new brief Rizky 2026-12-20): item flex
-- dengan AutomaticSize sumbu silang (mis. frame
-- AutomaticSize Y berisi list Wraps) diukur pra-flex
-- terhadap ukuran authored, padahal flex mengubah
-- ukuran sumbu utama final. Ukur ulang sumbu silang
-- dari ukuran final sebelum extent silang/line cross
-- dihitung; sumbu utama hasil flex dipertahankan.
function guiLayout.remeasureCross(sizes, objects, horizontal,
		innerW, innerH, beforeMain)
	for i, child in objects do
		local main = horizontal and sizes[i].w or sizes[i].h
		-- Main berubah, atau deferred (belum pernah
		-- diukur: measure silang sekali ini sesudah flex).
		if sizes[i].deferred or beforeMain == nil
				or math.abs(main - beforeMain[i]) > 1e-9 then
			guiLayout.bumpStat("remeasure")
			local w, h = guiLayout.applyModifiers(child,
				sizes[i].w, sizes[i].h, innerW, innerH)
			if horizontal then sizes[i].h = h
			else sizes[i].w = w end
		end
	end
end
-- Frame.Style preset padding (slice52, docs FrameStyle):
-- ChatBlue/Green/Red 15px, RobloxSquare/Round 5px,
-- DropShadow 8px, Custom 0. Menambah UIPadding authored.
function guiLayout.frameStylePadding(record)
	if record.className ~= "Frame" then return 0 end
	local style = guiLayout.enum(record, "Style", "Custom")
	if style == "ChatBlue" or style == "ChatGreen"
		or style == "ChatRed" then
		return 15
	elseif style == "RobloxSquare" or style == "RobloxRound" then
		return 5
	elseif style == "DropShadow" then
		return 8
	end
	return 0
end
function guiLayout.paddingOf(record, parentW, parentH)
	local stylePad = guiLayout.frameStylePadding(record)
	local padding = guiLayout.childOfClass(record, "UIPadding")
	if padding == nil then
		return stylePad, stylePad, stylePad, stylePad
	end
	return guiLayout.udimPx(padding, "PaddingLeft", parentW)
			+ stylePad,
		guiLayout.udimPx(padding, "PaddingRight", parentW)
			+ stylePad,
		guiLayout.udimPx(padding, "PaddingTop", parentH)
			+ stylePad,
		guiLayout.udimPx(padding, "PaddingBottom", parentH)
			+ stylePad
end
function guiLayout.textLen(line)
	local count = 0
	for i = 1, #line do
		local byte = string.byte(line, i)
		if byte < 128 or byte >= 192 then count += 1 end
	end
	return count
end
-- Cermin DomHud.contentSize.
function guiLayout.contentSize(record, parentW, parentH)
	local padL, padR, padT, padB =
		guiLayout.paddingOf(record, parentW, parentH)
	local list0 = guiLayout.childOfClass(record, "UIListLayout")
	local grid0 = guiLayout.childOfClass(record, "UIGridLayout")
	local table0 = guiLayout.childOfClass(record, "UITableLayout")
	local page0 = guiLayout.childOfClass(record, "UIPageLayout")
	-- Preseden layout ganda (slice41, cermin DomHud):
	-- page > table > list > grid.
	local objects = page0 ~= nil
		and guiLayout.sortedObjects(record, page0, true)
		or (list0 ~= nil or grid0 ~= nil or table0 ~= nil)
		and guiLayout.sortedObjects(record, list0 or grid0 or table0)
		or guiLayout.objects(record)
	if #objects == 0 then
		if record.className == "TextLabel"
			or record.className == "TextButton"
			or record.className == "TextBox" then
			local text = getPropertyValue(record, "Text") or ""
			local fontSize = guiLayout.num(record, "TextSize", 8)
			local lines, longest = 1, 0
			for line in string.gmatch(text .. "\n", "(.-)\n") do
				longest = math.max(longest, guiLayout.textLen(line))
				lines += 1
			end
			lines -= 1
			return math.ceil(longest * fontSize * 0.58) + padL + padR,
				math.ceil(lines * fontSize
					* guiLayout.num(record, "LineHeight", 1) * 1.2)
					+ padT + padB
		end
		return padL + padR, padT + padB
	end
	local list = guiLayout.childOfClass(record, "UIListLayout")
	local grid = guiLayout.childOfClass(record, "UIGridLayout")
	local tableLayoutNode = guiLayout.childOfClass(record, "UITableLayout")
	-- Ukur terhadap ruang dalam sesudah padding, sama seperti
	-- penempatan guiLayout.box/layoutChildren DomHud.
	local basisW, basisH = parentW, parentH
	if record.className == "ScrollingFrame" then
		local autoCanvas =
			guiLayout.enum(record, "AutomaticCanvasSize", "None")
		local xs, xo, ys, yo =
			guiLayout.udim2(record, "CanvasSize", 0, 0, 2, 0)
		if autoCanvas ~= "X" and autoCanvas ~= "XY" then
			basisW = math.max(parentW, xs * parentW + xo)
		end
		if autoCanvas ~= "Y" and autoCanvas ~= "XY" then
			basisH = math.max(parentH, ys * parentH + yo)
		end
	end
	-- Page di ScrollingFrame: halaman seukuran window,
	-- bukan kanvas (Dot PR108 R1 P2).
	if page0 ~= nil
		and record.className == "ScrollingFrame" then
		basisW, basisH = parentW, parentH
	end
	-- ScrollBarInset memakan ruang dalam (slice53); extent
	-- hasil ukur tetap +padding saja, inset bukan kanvas.
	local insetL, insetR, insetB =
		guiLayout.scrollInset(record, parentW, parentH)
	local innerW = math.max(0,
		basisW - padL - padR - insetL - insetR)
	local innerH = math.max(0, basisH - padT - padB - insetB)
	if page0 ~= nil then
		local pg = guiLayout.pageLayout(record, page0,
			innerW, innerH)
		return pg.totalW + padL + padR,
			pg.totalH + padT + padB
	end
	local listHorizontal = list ~= nil
		and guiLayout.enum(list, "FillDirection", "Vertical")
			== "Horizontal"
	local sizes = {}
	for _, child in objects do
		local w, h = guiLayout.authoredSize(child, innerW, innerH)
		local deferred = list ~= nil
			and guiLayout.flexDeferredCross(child,
				listHorizontal,
				guiLayout.mainFlex(list, listHorizontal))
		if deferred then
			w, h = guiLayout.clampOnly(child, w, h)
		else
			w, h = guiLayout.applyModifiers(child, w, h,
				innerW, innerH)
		end
		local pxs, pxo, pys, pyo =
			guiLayout.udim2(child, "Position", 0, 0, 0, 0)
		table.insert(sizes, {
			w = w, h = h, deferred = deferred,
			left = pxs * innerW + pxo, top = pys * innerH + pyo,
		})
	end
	if tableLayoutNode ~= nil then
		local t = guiLayout.tableLayout(record, tableLayoutNode, innerW, innerH)
		return t.totalW + padL + padR, t.totalH + padT + padB
	end
	if list ~= nil then
		local horizontal =
			guiLayout.enum(list, "FillDirection", "Vertical")
				== "Horizontal"
		local gap = guiLayout.udimPx(list, "Padding",
			horizontal and innerW or innerH)
		local wraps = getPropertyValue(list, "Wraps") == true
		local limit = horizontal and innerW or innerH
		-- Flex per garis wraps yang sama dengan penempatan.
		local flexLines = {}
		local fStart, fMain, fCount = 1, 0, 0
		for i, item in sizes do
			local itemMain = horizontal and item.w or item.h
			if wraps and fCount > 0
				and fMain + gap + itemMain > limit then
				table.insert(flexLines,
					{ first = fStart, last = i - 1 })
				fStart, fMain, fCount = i, 0, 0
			end
			fMain += (fCount > 0 and gap or 0) + itemMain
			fCount += 1
		end
		if #sizes > 0 then
			table.insert(flexLines, { first = fStart, last = #sizes })
		end
		local beforeMain = guiLayout.applyFlex(sizes, objects,
			horizontal, limit, gap, flexLines,
			guiLayout.mainFlex(list, horizontal))
		guiLayout.remeasureCross(sizes, objects, horizontal,
			innerW, innerH, beforeMain)
		-- Partisi yang sama dengan penempatan (Dot PR104 R3
		-- P2): jangan partisi ulang sesudah flex. Shrink
		-- item oversize (250 -> 200) bisa membuat item
		-- berikutnya yang sudah wrap tampak muat di garis
		-- yang sama, jadi tinggi parent AutomaticSize
		-- menyusut padahal penempatan menaruh B di garis
		-- kedua. Ukur dari flexLines apa adanya.
		local main, cross = 0, 0
		for lineIndex, line in flexLines do
			local lineMain, lineCross = 0, 0
			for i = line.first, line.last do
				local item = sizes[i]
				lineMain += (i > line.first and gap or 0)
					+ (horizontal and item.w or item.h)
				lineCross = math.max(lineCross,
					horizontal and item.h or item.w)
			end
			main = math.max(main, lineMain)
			cross += lineCross
				+ (lineIndex > 1 and gap or 0)
		end
		-- FlexAlignment main/cross Fill/Space*: extent
		-- konten mengisi limit sumbu itu (slice39).
		if guiLayout.mainFlex(list, horizontal) ~= "None" then
			main = math.max(main, limit)
		end
		if guiLayout.crossFlex(list, horizontal) == "Fill"
				and not wraps then
			cross = math.max(cross,
				horizontal and innerH or innerW)
		end
		if horizontal then
			return main + padL + padR, cross + padT + padB
		end
		return cross + padL + padR, main + padT + padB
	end
	if grid ~= nil then
		local cxs, cxo, cys, cyo =
			guiLayout.udim2(grid, "CellSize", 0, 100, 0, 100)
		local pxs, pxo, pys, pyo =
			guiLayout.udim2(grid, "CellPadding", 0, 5, 0, 5)
		local cellW = math.max(1, cxs * innerW + cxo)
		local cellH = math.max(1, cys * innerH + cyo)
		local gapX = pxs * innerW + pxo
		local gapY = pys * innerH + pyo
		local horizontal =
			guiLayout.enum(grid, "FillDirection", "Horizontal")
				~= "Vertical"
		local maxCells =
			guiLayout.num(grid, "FillDirectionMaxCells", 0)
		-- Fit terhadap lebar/tinggi parent seperti layoutChildren
		-- (dulu satu baris tak berujung saat MaxCells=0).
		local fit = horizontal
			and math.max(1, math.floor(
				(innerW + gapX) / (cellW + gapX)))
			or math.max(1, math.floor(
				(innerH + gapY) / (cellH + gapY)))
		local perLine = maxCells > 0 and math.min(maxCells, fit)
			or fit
		local lines = math.ceil(#objects / perLine)
		local cols = horizontal and math.min(perLine, #objects)
			or lines
		local rows = horizontal and lines
			or math.min(perLine, #objects)
		return cols * cellW + math.max(0, cols - 1) * gapX
				+ padL + padR,
			rows * cellH + math.max(0, rows - 1) * gapY
				+ padT + padB
	end
	local w, h = 0, 0
	for _, item in sizes do
		w = math.max(w, item.left + item.w)
		h = math.max(h, item.top + item.h)
	end
	return w + padL + padR, h + padT + padB
end
-- Cermin DomHud.applySizeModifiers (ukuran saja).
function guiLayout.applyModifiers(record, width, height, parentW, parentH)
	local sizeConstraint =
		guiLayout.childOfClass(record, "UISizeConstraint")
	local function clampSize(w, h)
		if sizeConstraint == nil then return w, h end
		local maxX, maxY = guiLayout.vec2(sizeConstraint, "MaxSize")
		local minX, minY = guiLayout.vec2(sizeConstraint, "MinSize")
		if maxX > 0 then w = math.min(w, maxX) end
		if maxY > 0 then h = math.min(h, maxY) end
		return math.max(w, minX), math.max(h, minY)
	end
	local auto = guiLayout.enum(record, "AutomaticSize", "None")
	if auto ~= "None" then
		guiLayout.bumpStat("measure")
		-- Basis measure = ukuran authored record sendiri
		-- sesudah clamp UISizeConstraint, sama seperti
		-- limit penempatan parentContent (Dot PR104 R3
		-- + R4 P2). Basis grandparent atau authored
		-- pra-clamp membuat partisi wraps+shrink beda
		-- dari placement: tinggi AutomaticSize satu
		-- garis padahal B wrap ke garis kedua di limit
		-- ter-clamp.
		local basisW, basisH = clampSize(width, height)
		local cw, ch = guiLayout.contentSize(record, basisW, basisH)
		if auto == "X" or auto == "XY" then width = cw end
		if auto == "Y" or auto == "XY" then height = ch end
	end
	width, height = clampSize(width, height)
	local aspect =
		guiLayout.childOfClass(record, "UIAspectRatioConstraint")
	if aspect ~= nil then
		local ratio = guiLayout.num(aspect, "AspectRatio", 1)
		-- AspectType (slice51, cermin DomHud):
		-- ScaleWithParentSize batasnya ukuran parent
		-- (dibatasi MaxSize >0), FitWithinMaxSize
		-- batasnya kotak authored ter-clamp sendiri.
		local boundW, boundH = width, height
		if guiLayout.enum(aspect, "AspectType",
			"FitWithinMaxSize") == "ScaleWithParentSize" then
			boundW = math.max(0, parentW or 0)
			boundH = math.max(0, parentH or 0)
			if sizeConstraint ~= nil then
				local maxX, maxY = guiLayout.vec2(
					sizeConstraint, "MaxSize")
				if maxX > 0 then
					boundW = math.min(boundW, maxX)
				end
				if maxY > 0 then
					boundH = math.min(boundH, maxY)
				end
			end
		end
		if ratio > 0 and (boundW <= 0 or boundH <= 0) then
			-- Batas nol eksplisit (Dot PR123 R1 P2, cermin
			-- DomHud): parent collapse tidak fallback ke
			-- authored positif; hasil bounded 0x0.
			width, height = 0, 0
		elseif ratio > 0 then
			if guiLayout.enum(aspect, "DominantAxis", "Width")
				== "Height" then
				width = math.min(boundW, boundH * ratio)
				height = width / ratio
			else
				height = math.min(boundH, boundW / ratio)
				width = height * ratio
			end
		end
	end
	return width, height
end
-- Ukuran konten parent (padding + kanvas ScrollingFrame) +
-- padding, cermin awal DomHud.layoutChildren.
-- ScrollBarInset (slice53, cermin DomHud.scrollInset):
-- Always selalu pada sumbu scroll aktif, ScrollBar hanya
-- bila kanvas efektif melampaui jendela, None melayang.
-- Vertikal di sisi VerticalScrollBarPosition, horizontal
-- di bawah. Return left, right, bottom.
function guiLayout.scrollInset(record, parentW, parentH)
	if record.className ~= "ScrollingFrame"
		or getPropertyValue(record, "ScrollingEnabled") == false then
		return 0, 0, 0
	end
	local thick = math.max(0,
		guiLayout.num(record, "ScrollBarThickness", 12))
	if thick <= 0 then return 0, 0, 0 end
	local dir = guiLayout.enum(record, "ScrollingDirection", "XY")
	local xs, xo, ys, yo =
		guiLayout.udim2(record, "CanvasSize", 0, 0, 2, 0)
	local canvasW = math.max(parentW, xs * parentW + xo)
	local canvasH = math.max(parentH, ys * parentH + yo)
	-- Sumbu AutomaticCanvasSize: extent efektif konten
	-- yang menentukan overflow ScrollBar, bukan CanvasSize
	-- authored (Dot PR125 R1 P2, cermin DomHud). canvasSize
	-- mengukur contentSize yang memanggil scrollInset lagi:
	-- guard membuat inner pengukuran memakai inset authored,
	-- keputusan akhir dari extent terukur.
	local autoCanvas =
		guiLayout.enum(record, "AutomaticCanvasSize", "None")
	if autoCanvas ~= "None"
		and not guiLayout.scrollInsetMeasuring then
		guiLayout.scrollInsetMeasuring = true
		local effW, effH =
			guiLayout.canvasSize(record, parentW, parentH)
		guiLayout.scrollInsetMeasuring = false
		if autoCanvas == "X" or autoCanvas == "XY" then
			canvasW = effW
		end
		if autoCanvas == "Y" or autoCanvas == "XY" then
			canvasH = effH
		end
	end
	local function applies(mode, scrollable)
		return mode == "Always"
			or (mode == "ScrollBar" and scrollable)
	end
	local v = (dir == "Y" or dir == "XY") and applies(
		guiLayout.enum(record, "VerticalScrollBarInset", "None"),
		canvasH > parentH) and thick or 0
	local h = (dir == "X" or dir == "XY") and applies(
		guiLayout.enum(record, "HorizontalScrollBarInset", "None"),
		canvasW > parentW) and thick or 0
	if guiLayout.enum(record, "VerticalScrollBarPosition",
		"Right") == "Left" then
		return v, 0, h
	end
	return 0, v, h
end
function guiLayout.parentContent(parent)
	local parentW, parentH = guiAbsolute.authoredSize(parent)
	local padL, padR, padT, padB =
		guiLayout.paddingOf(parent, parentW, parentH)
	local insetL, insetR, insetB =
		guiLayout.scrollInset(parent, parentW, parentH)
	local pad = {
		top = padT, bottom = padB + insetB,
		left = padL + insetL, right = padR + insetR,
	}
	local canvasW, canvasH =
		guiLayout.canvasSize(parent, parentW, parentH)
	if parent.className == "ScrollingFrame" then
		local autoCanvas =
			guiLayout.enum(parent, "AutomaticCanvasSize", "None")
		if autoCanvas == "X" or autoCanvas == "XY" then
			canvasW = parentW
		end
		if autoCanvas == "Y" or autoCanvas == "XY" then
			canvasH = parentH
		end
	end
	return math.max(0, canvasW - pad.left - pad.right),
		math.max(0, canvasH - pad.top - pad.bottom), pad
end
-- AbsoluteCanvasSize ScrollingFrame (ADR-0054): CanvasSize
-- authored vs AutomaticCanvasSize extent konten+padding.
function guiLayout.canvasSize(parent, parentW, parentH)
	local canvasW, canvasH = parentW, parentH
	if parent.className == "ScrollingFrame" then
		local xs, xo, ys, yo =
			guiLayout.udim2(parent, "CanvasSize", 0, 0, 2, 0)
		canvasW = math.max(parentW, xs * parentW + xo)
		canvasH = math.max(parentH, ys * parentH + yo)
		local autoCanvas =
			guiLayout.enum(parent, "AutomaticCanvasSize", "None")
		-- Floor extent halaman hanya bila UIPageLayout
		-- memiliki viewport (Dot PR108 R2 P2): halaman
		-- berjejer di kanvas wajib muat walau CanvasSize
		-- authored kecil/AutomaticCanvasSize None; tanpa
		-- page, extent anak tidak memaksa kanvas (kontrol).
		if guiLayout.childOfClass(parent, "UIPageLayout")
			~= nil then
			local cw, ch =
				guiLayout.contentSize(parent, parentW, parentH)
			canvasW = math.max(canvasW, cw)
			canvasH = math.max(canvasH, ch)
		end
		if autoCanvas ~= "None" then
			local cw, ch =
				guiLayout.contentSize(parent, parentW, parentH)
			if autoCanvas == "X" or autoCanvas == "XY" then
				canvasW = math.max(parentW, cw)
			end
			if autoCanvas == "Y" or autoCanvas == "XY" then
				canvasH = math.max(parentH, ch)
			end
		end
	end
	return canvasW, canvasH
end
function guiLayout.sortedObjects(parent, flow, includeInvisible)
	if flow == nil then return guiLayout.objects(parent) end
	-- UIPageLayout (slice41): halaman Visible=false
	-- tetap halaman (slotnya tidak hilang).
	local objects = includeInvisible
		and guiLayout.objects(parent)
		or guiLayout.flowObjects(parent)
	local byName = guiLayout.enum(flow, "SortOrder",
		flow.className == "UIPageLayout"
			and "LayoutOrder" or "Name") == "Name"
	-- Tie-break nama lalu id: urutan sama persis DomHud walau
	-- LayoutOrder/nama duplikat (sort Luau tidak stabil).
	table.sort(objects, function(a, b)
		if byName then
			if a.name ~= b.name then return a.name < b.name end
		else
			local la = guiLayout.num(a, "LayoutOrder", 0)
			local lb = guiLayout.num(b, "LayoutOrder", 0)
			if la ~= lb then return la < lb end
			if a.name ~= b.name then return a.name < b.name end
		end
		return a.id < b.id
	end)
	return objects
end
-- UITableLayout (slice40, cermin DomHud tableLayout):
-- sibling = baris (RowMajor/FillDirection Vertical)
-- atau kolom (ColumnMajor/Horizontal); anak sibling
-- = sel. Lebar kolom = maks sel sekolom, tinggi
-- baris = maks sel sebaris (UISizeConstraint Min
-- menaikkan, Max membatasi sel sendiri top-left).
-- FillEmptySpaceColumns/Rows: ruang dalam dibagi
-- sama rata antar track, floor MinSize sel per
-- track diselesaikan sebelum origin (Dot PR107 R1
-- P2); Padding signed (P3).
function guiLayout.tableLayout(container, table, innerW, innerH)
	local columnMajor =
		guiLayout.enum(table, "MajorAxis", "RowMajor")
			== "ColumnMajor"
		or guiLayout.enum(table, "FillDirection", "Vertical")
			== "Horizontal"
	local groups = guiLayout.sortedObjects(container, table)
	local pxs, pxo, pys, pyo =
		guiLayout.udim2(table, "Padding", 0, 0, 0, 0)
	local gapX = pxs * innerW + pxo
	local gapY = pys * innerH + pyo
	local cells, colW, rowH = {}, {}, {}
	local colFloor, rowFloor = {}, {}
	local colCount = columnMajor and #groups or 0
	local rowCount = columnMajor and 0 or #groups
	for g, group in groups do
		cells[g] = guiLayout.sortedObjects(group, table)
		for i, cell in cells[g] do
			local aw, ah =
				guiLayout.authoredSize(cell, innerW, innerH)
			local w, h = guiLayout.clampOnly(cell, aw, ah)
			local col = columnMajor and g or i
			local row = columnMajor and i or g
			colCount = math.max(colCount, col)
			rowCount = math.max(rowCount, row)
			colW[col] = math.max(colW[col] or 0, w)
			rowH[row] = math.max(rowH[row] or 0, h)
			local constraint = guiLayout.childOfClass(
				cell, "UISizeConstraint")
			local minX, minY = 0, 0
			if constraint ~= nil then
				minX, minY =
					guiLayout.vec2(constraint, "MinSize")
			end
			colFloor[col] = math.max(colFloor[col] or 0, minX, 0)
			rowFloor[row] = math.max(rowFloor[row] or 0, minY, 0)
		end
	end
	-- Equal tracks + floor MinSize (cermin DomHud):
	-- track di atas jatah dikunci di floor, sisa
	-- dibagi ulang; floor total > ruang = overflow.
	local function fill(sizes, floors, inner, gap, enabled)
		if not enabled or #sizes == 0 then return end
		local remaining = math.max(0,
			inner - gap * math.max(0, #sizes - 1))
		local active = {}
		for i in sizes do active[#active + 1] = i end
		while #active > 0 do
			local share = remaining / #active
			local locked, rest = {}, {}
			for _, i in active do
				if (floors[i] or 0) > share then
					locked[#locked + 1] = i
				else
					rest[#rest + 1] = i
				end
			end
			if #locked == 0 then
				for _, i in active do sizes[i] = share end
				break
			end
			for _, i in locked do
				sizes[i] = floors[i] or 0
				remaining -= sizes[i]
			end
			if remaining < 0 then remaining = 0 end
			active = rest
		end
	end
	-- Track kosong tetap track 0 (cermin DomHud).
	for i = 1, colCount do
		if colW[i] == nil then colW[i] = 0 end
	end
	for i = 1, rowCount do
		if rowH[i] == nil then rowH[i] = 0 end
	end
	fill(colW, colFloor, innerW, gapX,
		getPropertyValue(table, "FillEmptySpaceColumns") == true)
	fill(rowH, rowFloor, innerH, gapY,
		getPropertyValue(table, "FillEmptySpaceRows") == true)
	-- Extent aktual (Dot PR107 R2 P2, cermin DomHud):
	-- padding negatif + track tidak sama, sum+gap
	-- meremehkan (100/20 gap -30: 90 vs edge 100).
	-- Total bounding maxEdge-minStart, offset
	-- -minStart normalisasi posisi ke origin.
	local function extent(sizes, gap)
		local pos, minPos, maxEdge = 0, 0, 0
		for _, v in sizes do
			minPos = math.min(minPos, pos)
			maxEdge = math.max(maxEdge, pos + v)
			pos += v + gap
		end
		return maxEdge - minPos, -minPos
	end
	local totalW, offsetX = extent(colW, gapX)
	local totalH, offsetY = extent(rowH, gapY)
	return {
		columnMajor = columnMajor, groups = groups,
		cells = cells, colW = colW, rowH = rowH,
		gapX = gapX, gapY = gapY,
		totalW = totalW, totalH = totalH,
		offsetX = offsetX, offsetY = offsetY,
	}
end
-- UIPageLayout (slice41, cermin DomHud pageLayout):
-- sibling GuiObject container = halaman full-size
-- (ukuran = ruang dalam container sesudah UIPadding,
-- Position/Size/AnchorPoint authored halaman diabaikan),
-- urut SortOrder (default LayoutOrder, tie nama/id),
-- halaman Visible=false tetap halaman. Halaman aktif
-- di origin container; halaman lain bergeser
-- (indeks-aktif) * (extent+Padding) searah
-- FillDirection (default Horizontal), jadi berjejer
-- di luar viewport container (DomHud meng-clip).
-- AbsoluteContentSize = extent semua halaman searah
-- FillDirection termasuk Padding (bounding, padding
-- negatif overlap seperti tabel), sumbu silang =
-- ukuran container; tanpa halaman 0x0. Animated/
-- TweenTime/Easing*/input disimpan saja, transisi
-- seketika. CurrentPage read-only script, default
-- halaman pertama, dibetulkan diam-diam (Changed
-- saja, tanpa PageEnter/Leave) saat attach/detach/
-- halaman aktif hilang; event halaman hanya dari
-- Next/Previous/JumpTo/JumpToIndex yang benar-benar
-- berpindah: PageLeave(lama), PageEnter(baru),
-- Stopped(baru) sesudah Changed + notifikasi
-- Absolute subtree tepat sekali. JumpTo halaman
-- tidak valid/nil/bukan Instance = no-op;
-- JumpToIndex 0-based, di luar rentang wrap modulo
-- jumlah halaman (semantik Roblox terverifikasi
-- dokumentasi); Next/Previous mentok ujung = no-op
-- kecuali Circular wrap. Horizontal/VerticalAlignment
-- disimpan, tanpa efek geometri (halaman full-size).
function guiLayout.pageLayout(container, layout, innerW, innerH)
	local pages = guiLayout.sortedObjects(container, layout, true)
	local horizontal =
		guiLayout.enum(layout, "FillDirection", "Horizontal")
			~= "Vertical"
	local gap = guiLayout.udimPx(layout, "Padding",
		horizontal and innerW or innerH)
	local stored = getPropertyValue(layout, "CurrentPage")
	local storedRecord = type(stored) == "table"
		and proxyToRecord[stored] or nil
	local current = 1
	for i, page in pages do
		if page == storedRecord then current = i end
	end
	-- Padding negatif besar: start halaman bisa negatif
	-- (step < 0); normalisasi min-start ke 0 supaya
	-- semua halaman di kanvas >= 0 dan CanvasPosition
	-- halaman aktif tidak negatif (browser meng-clamp
	-- scroll negatif, Dot PR108 R2 P2). Cermin DomHud.
	local function extent(size)
		local pos, minPos, maxEdge = 0, 0, 0
		for _ = 1, #pages do
			minPos = math.min(minPos, pos)
			maxEdge = math.max(maxEdge, pos + size)
			pos += size + gap
		end
		return maxEdge - minPos, -minPos
	end
	local mainSize = horizontal and innerW or innerH
	local mainTotal, startOffset = extent(mainSize)
	local step = mainSize + gap
	return {
		pages = pages, current = current,
		horizontal = horizontal, gap = gap,
		startOffset = startOffset,
		currentStart = startOffset + (current - 1) * step,
		totalW = #pages == 0 and 0
			or horizontal and mainTotal or innerW,
		totalH = #pages == 0 and 0
			or horizontal and innerH or mainTotal,
	}
end
-- API halaman untuk method/hook di luar blok guiLayout
-- (CLASS_METHODS, setParent, destroyRecord, proxy,
-- snapshot, hidrasi) lewat pathApi.page (limit local
-- chunk, pola flexStats).
pathApi.page = {}
function pathApi.page.layoutOf(container)
	if container == nil then return nil end
	return guiLayout.childOfClass(container, "UIPageLayout")
end
function pathApi.page.pages(layout)
	if layout.parent == nil then return {} end
	return guiLayout.sortedObjects(layout.parent, layout, true)
end
function pathApi.page.effective(layout)
	local pages = pathApi.page.pages(layout)
	local stored = getPropertyValue(layout, "CurrentPage")
	local storedRecord = type(stored) == "table"
		and proxyToRecord[stored] or nil
	for _, page in pages do
		if page == storedRecord then return page end
	end
	return pages[1]
end
function pathApi.page.isPageChild(record)
	return record.parent ~= nil
		and isAClass(record.className, "GuiObject")
		and pathApi.page.layoutOf(record.parent) ~= nil
end
-- Betulkan CurrentPage tersimpan ke halaman efektif
-- (pertama bila kosong/tidak valid). Tulis langsung +
-- dirty/replikasi/Changed saja: notifikasi Absolute
-- adalah tanggung jawab pemanggil (setParent/destroy
-- tepat sekali), hidrasi tanpa sinyal sama sekali.
-- ScrollingFrame ber-UIPageLayout: layout mengemudikan
-- CanvasPosition ke offset halaman efektif (Dot PR108
-- R1 P2); halaman seukuran window, berjejer di kanvas,
-- scroll DOM mengikuti halaman, bukan authored bebas.
function pathApi.page.canvasOffset(layout)
	local parent = layout.parent
	if parent == nil then return 0, 0 end
	local pw, ph = guiAbsolute.authoredSize(parent)
	local padL, padR, padT, padB =
		guiLayout.paddingOf(parent, pw, ph)
	local innerW = math.max(0, pw - padL - padR)
	local innerH = math.max(0, ph - padT - padB)
	local pg = guiLayout.pageLayout(parent, layout,
		innerW, innerH)
	return pg.horizontal and pg.currentStart or 0,
		pg.horizontal and 0 or pg.currentStart
end
function pathApi.page.syncCanvas(layout)
	local parent = layout.parent
	if parent == nil
		or parent.className ~= "ScrollingFrame"
		or parent.destroyed then
		return
	end
	local pw, ph = guiAbsolute.authoredSize(parent)
	local padL, padR, padT, padB =
		guiLayout.paddingOf(parent, pw, ph)
	local innerW = math.max(0, pw - padL - padR)
	local innerH = math.max(0, ph - padT - padB)
	local pg = guiLayout.pageLayout(parent, layout,
		innerW, innerH)
	local x = pg.horizontal and pg.currentStart or 0
	local y = pg.horizontal and 0 or pg.currentStart
	-- Bandingkan cache tersimpan, bukan nilai derive
	-- saat read (selalu sama dengan offset): sync
	-- tetap menulis+fire sinyal tepat sekali saat
	-- offset berubah lewat trigger yang dikenal.
	-- Semantik notifikasi (P3 PR108): coalesced per
	-- operasi -- banyak jalur sync dalam satu operasi
	-- (mis. tulis UIPadding pager) menghasilkan satu
	-- sinyal nilai final karena sync berikutnya no-op;
	-- tulis geometri terpisah masing-masing fire
	-- sinkron sekali dengan nilai antaranya, tidak
	-- ter-coalesce lintas tulis/frame.
	local current = typedData[
		parent.properties.CanvasPosition]
	if current ~= nil
		and math.abs(current.x - x) < 0.5
		and math.abs(current.y - y) < 0.5 then
		return
	end
	setPropertyValue(parent, "CanvasPosition",
		makeTyped("Vector2", { x = x, y = y }))
end
-- Ancestor resize (Dot PR108 R4 P2): geometri terpasang
-- pager scale-sized berubah dari ancestor/viewport,
-- bukan dari Size pager sendiri. Derive ulang offset
-- halaman aktif semua UIPageLayout di subtree root dari
-- geometri ter-resolve saat ini; syncCanvas no-op bila
-- offset tidak berubah, authored sequence tidak disentuh.
function pathApi.page.syncSubtree(root)
	if root == nil then return end
	if root.className == "UIPageLayout" then
		pathApi.page.syncCanvas(root)
	end
	for _, descendant in descendantsOf(root) do
		if descendant.className == "UIPageLayout" then
			pathApi.page.syncCanvas(descendant)
		end
	end
end
function pathApi.page.fixSilent(layout, notifyChanged)
	if layout.destroyed or layout._destroying then return end
	local effective = pathApi.page.effective(layout)
	local stored = getPropertyValue(layout, "CurrentPage")
	local storedRecord = type(stored) == "table"
		and proxyToRecord[stored] or nil
	-- Stored nil = belum memilih: effective dinamis
	-- halaman pertama, jangan kunci halaman yang
	-- kebetulan tiba duluan saat apply replikasi
	-- tak berurutan (Dot PR108 R1 P2).
	if stored ~= nil and effective ~= storedRecord then
		local value = effective ~= nil
			and effective.proxy or nil
		layout.properties.CurrentPage = value
		if notifyChanged then
			markDirty(layout, "CurrentPage")
			firePropertyChanged(layout, "CurrentPage", value)
		end
	end
	pathApi.page.syncCanvas(layout)
end
function pathApi.page.fixForContainer(container)
	local layout = pathApi.page.layoutOf(container)
	if layout ~= nil then
		pathApi.page.fixSilent(layout, true)
	end
end
function pathApi.page.onParentChanged(record, oldParent, newParent)
	if record.className == "UIPageLayout" then
		pathApi.page.fixSilent(record, true)
	end
	pathApi.page.fixForContainer(oldParent)
	pathApi.page.fixForContainer(newParent)
	-- Reparent ancestor/pager ke container beda ukuran:
	-- window ter-resolve berubah tanpa tulis Size.
	pathApi.page.syncSubtree(record)
	-- Attach/detach anak geometri (UIPadding, constraint,
	-- layout/flex, sibling AutomaticSize) mengubah
	-- window pager di subtree parent tanpa tulis
	-- geometri: sync kedua parent supaya notifikasi
	-- CanvasPosition derived fire tepat sekali per
	-- operasi dengan nilai final, bukan drift senyap
	-- yang baru ter-coalesce pada trigger berikutnya
	-- (P3 PR108). syncCanvas no-op bila offset sama.
	pathApi.page.syncSubtree(oldParent)
	pathApi.page.syncSubtree(newParent)
end
-- Notifikasi Absolute+turunan subtree tepat sekali
-- (rename halaman mengubah urutan SortOrder Name /
-- tie-break LayoutOrder).
function pathApi.page.notifySubtree(root)
	if root == nil or not isGuiClass(root.className) then
		return
	end
	local notified = {}
	local function fireOnce(node)
		if notified[node] or node.destroyed
			or node._destroying then
			return
		end
		notified[node] = true
		for _, name in {
			"AbsoluteSize", "AbsolutePosition",
			"AbsoluteContentSize", "AbsoluteCanvasSize",
			"AbsoluteWindowSize", "TextBounds", "TextFits",
		} do
			local signal = node.propSignals[name]
			if signal ~= nil then signal:Fire() end
		end
	end
	fireOnce(root)
	for _, descendant in descendantsOf(root) do
		fireOnce(descendant)
	end
end
function pathApi.page.setCurrent(layout, target)
	local pages = pathApi.page.pages(layout)
	local valid = false
	for _, page in pages do
		if page == target then valid = true end
	end
	if not valid then return false end
	local old = pathApi.page.effective(layout)
	if old == target then return false end
	layout._pageMethod = true
	local ok, err = pcall(setPropertyValue, layout,
		"CurrentPage", target.proxy)
	layout._pageMethod = nil
	if not ok then error(err, 3) end
	pathApi.page.syncCanvas(layout)
	if layout.destroyed or layout._destroying then
		return true
	end
	if old ~= nil then
		fireSignal(layout, "PageLeave", old.proxy)
	end
	if layout.destroyed or layout._destroying then
		return true
	end
	fireSignal(layout, "PageEnter", target.proxy)
	if layout.destroyed or layout._destroying then
		return true
	end
	fireSignal(layout, "Stopped", target.proxy)
	return true
end
function pathApi.page.step(layout, direction, method)
	if layout.destroyed then
		error(`UIPageLayout:{method}: instance is destroyed`, 3)
	end
	local pages = pathApi.page.pages(layout)
	if #pages == 0 then return end
	local effective = pathApi.page.effective(layout)
	local index = 1
	for i, page in pages do
		if page == effective then index = i end
	end
	local target = index + direction
	if target < 1 or target > #pages then
		if getPropertyValue(layout, "Circular") ~= true then
			return
		end
		target = ((target - 1) % #pages) + 1
	end
	pathApi.page.setCurrent(layout, pages[target])
end
function pathApi.page.jumpTo(layout, page)
	if layout.destroyed then
		error("UIPageLayout:JumpTo: instance is destroyed", 3)
	end
	local target = type(page) == "table"
		and proxyToRecord[page] or nil
	if target == nil then return end
	pathApi.page.setCurrent(layout, target)
end
function pathApi.page.jumpToIndex(layout, index)
	if layout.destroyed then
		error("UIPageLayout:JumpToIndex: instance is destroyed", 3)
	end
	if type(index) ~= "number" or index ~= index
		or index == math.huge or index == -math.huge then
		error("UIPageLayout:JumpToIndex: index harus angka finite", 3)
	end
	local pages = pathApi.page.pages(layout)
	if #pages == 0 then return end
	-- 0-based; di luar rentang wrap modulo (Roblox).
	local wrapped = ((math.floor(index) % #pages) + #pages)
		% #pages + 1
	pathApi.page.setCurrent(layout, pages[wrapped])
end
-- Kotak record relatif origin parent, cermin DomHud.layoutChildren.
function guiLayout.box(record)
	local parent = record.parent
	if not isGuiContainer(parent) then
		local pxs, pxo, pys, pyo =
			guiLayout.udim2(record, "Position", 0, 0, 0, 0)
		local ax, ay = guiLayout.vec2(record, "AnchorPoint")
		local w, h = guiLayout.authoredSize(record,
			GUI_VIEWPORT.x, GUI_VIEWPORT.y)
		return pxs * GUI_VIEWPORT.x + pxo - ax * w,
			pys * GUI_VIEWPORT.y + pyo - ay * h, w, h
	end
	local contentW, contentH, pad = guiLayout.parentContent(parent)
	local list = guiLayout.childOfClass(parent, "UIListLayout")
	local grid = guiLayout.childOfClass(parent, "UIGridLayout")
	local tableLayoutNode = guiLayout.childOfClass(parent, "UITableLayout")
	local pageLayoutNode = guiLayout.childOfClass(parent, "UIPageLayout")
	local flow = pageLayoutNode or list or grid or tableLayoutNode
	local sorted = pageLayoutNode ~= nil
		and guiLayout.sortedObjects(parent, pageLayoutNode, true)
		or guiLayout.sortedObjects(parent, flow)
	local inFlow = false
	for _, child in sorted do
		if child == record then inFlow = true end
	end
	if pageLayoutNode ~= nil and inFlow then
		-- ScrollingFrame: halaman window-size berjejer
		-- di kanvas (i-1), CanvasPosition halaman
		-- efektif yang menggeser viewport; container
		-- lain: aktif di origin (i-current).
		local scrolling =
			parent.className == "ScrollingFrame"
		local pw, ph = guiAbsolute.authoredSize(parent)
		local winW = scrolling
			and math.max(0, pw - pad.left - pad.right)
			or contentW
		local winH = scrolling
			and math.max(0, ph - pad.top - pad.bottom)
			or contentH
		local pg = guiLayout.pageLayout(parent,
			pageLayoutNode, winW, winH)
		for i, page in pg.pages do
			if page == record then
				local index = scrolling and (i - 1)
					or (i - pg.current)
				local start = scrolling and pg.startOffset or 0
				return pad.left + (pg.horizontal
					and start + index * (winW + pg.gap) or 0),
					pad.top + (not pg.horizontal
						and start + index * (winH + pg.gap) or 0),
					winW, winH
			end
		end
	end
	if tableLayoutNode ~= nil and inFlow then
		local t = guiLayout.tableLayout(parent, tableLayoutNode,
			contentW, contentH)
		local hAlign =
			guiLayout.enum(tableLayoutNode, "HorizontalAlignment", "Left")
		local vAlign =
			guiLayout.enum(tableLayoutNode, "VerticalAlignment", "Top")
		local originX = pad.left + (hAlign == "Center"
			and math.max(0, (contentW - t.totalW) / 2)
			or hAlign == "Right"
				and math.max(0, contentW - t.totalW) or 0)
		local originY = pad.top + (vAlign == "Center"
			and math.max(0, (contentH - t.totalH) / 2)
			or vAlign == "Bottom"
				and math.max(0, contentH - t.totalH) or 0)
		for g, group in t.groups do
			if group == record then
				if t.columnMajor then
					local x = originX + t.offsetX
					for c = 1, g - 1 do
						x += (t.colW[c] or 0) + t.gapX
					end
					return x, originY, t.colW[g] or 0, t.totalH
				end
				local y = originY + t.offsetY
				for r = 1, g - 1 do
					y += (t.rowH[r] or 0) + t.gapY
				end
				return originX, y, t.totalW, t.rowH[g] or 0
			end
		end
	end
	-- Sel tabel: parent = baris/kolom, grandparent
	-- container ber-UITableLayout (slice40).
	local grand = parent.parent
	if isGuiContainer(grand) then
		local gTable = guiLayout.childOfClass(grand, "UITableLayout")
		if gTable ~= nil then
			local gw, gh = guiLayout.parentContent(grand)
			local t = guiLayout.tableLayout(grand, gTable, gw, gh)
			for g, group in t.groups do
				if group == parent then
					for i, cell in t.cells[g] do
						if cell == record then
							local col = t.columnMajor and g or i
							local row = t.columnMajor and i or g
							local w, h = guiLayout.clampOnly(
								cell, t.colW[col] or 0,
								t.rowH[row] or 0)
							if t.columnMajor then
								local y = t.offsetY
								for r = 1, row - 1 do
									y += (t.rowH[r] or 0) + t.gapY
								end
								return 0, y, w, h
							end
							local x = t.offsetX
							for c = 1, col - 1 do
								x += (t.colW[c] or 0) + t.gapX
							end
							return x, 0, w, h
						end
					end
				end
			end
		end
	end
	if list ~= nil and inFlow then
		local horizontal =
			guiLayout.enum(list, "FillDirection", "Vertical")
				== "Horizontal"
		local wraps = getPropertyValue(list, "Wraps") == true
		local gap = guiLayout.udimPx(list, "Padding",
			horizontal and contentW or contentH)
		local sizes = {}
		for _, child in sorted do
			local authoredW, authoredH =
				guiLayout.authoredSize(child, contentW, contentH)
			local deferred = guiLayout.flexDeferredCross(
				child, horizontal,
				guiLayout.mainFlex(list, horizontal))
			local w, h
			if deferred then
				w, h = guiLayout.clampOnly(child,
					authoredW, authoredH)
			else
				w, h = guiLayout.applyModifiers(child,
					authoredW, authoredH, contentW, contentH)
			end
			table.insert(sizes,
				{ w = w, h = h, deferred = deferred })
		end
		local total = gap * math.max(0, #sizes - 1)
		for _, item in sizes do
			total += horizontal and item.w or item.h
		end
		-- Dua pass (ADR-0054): garis wraps + cross tiap garis
		-- diketahui sebelum penempatan, jadi ItemLineAlignment
		-- (Start/Center/End/Stretch; Automatic = alignment
		-- sumbu silang) berlaku juga saat Wraps.
		local lines = {}
		local lineStart, lineMain, lineCross = 1, 0, 0
		for i, item in sizes do
			local itemMain = horizontal and item.w or item.h
			local itemCross = horizontal and item.h or item.w
			local limit = horizontal and contentW or contentH
			if wraps and i > lineStart
				and lineMain + gap + itemMain > limit then
				table.insert(lines, { first = lineStart,
					last = i - 1, cross = lineCross })
				lineStart, lineMain, lineCross = i, 0, 0
			end
			lineMain += (i > lineStart and gap or 0) + itemMain
			lineCross = math.max(lineCross, itemCross)
		end
		if #sizes > 0 then
			table.insert(lines, { first = lineStart,
				last = #sizes, cross = lineCross })
		end
		local beforeMain = guiLayout.applyFlex(sizes, sorted,
			horizontal, horizontal and contentW or contentH,
			gap, lines, guiLayout.mainFlex(list, horizontal))
		guiLayout.remeasureCross(sizes, sorted, horizontal,
			contentW, contentH, beforeMain)
		for _, line in lines do
			line.cross = 0
			for i = line.first, line.last do
				line.cross = math.max(line.cross,
					horizontal and sizes[i].h or sizes[i].w)
			end
		end
		total = gap * math.max(0, #sizes - 1)
		for _, item in sizes do
			total += horizontal and item.w or item.h
		end
		local itemAlign = guiLayout.enum(
			list, "ItemLineAlignment", "Automatic")
		local crossAlign = horizontal
			and guiLayout.enum(list, "VerticalAlignment", "Top")
			or guiLayout.enum(list, "HorizontalAlignment", "Left")
		local cursorCross = horizontal and pad.top or pad.left
		for _, line in lines do
			local availCross = wraps and line.cross
				or (horizontal and contentH or contentW)
			local cursorMain = horizontal and pad.left or pad.top
			local mainFlexMode = guiLayout.mainFlex(list, horizontal)
			local lineMainTotal = gap * math.max(0, line.last - line.first)
			for i = line.first, line.last do
				lineMainTotal += horizontal and sizes[i].w or sizes[i].h
			end
			local spaceOffset, spaceGap = guiLayout.spaceDist(
				mainFlexMode,
				(horizontal and contentW or contentH) - lineMainTotal,
				line.last - line.first + 1)
			cursorMain += spaceOffset
			if not wraps and mainFlexMode == "None" then
				if horizontal then
					local align = guiLayout.enum(
						list, "HorizontalAlignment", "Left")
					if align == "Center" then
						cursorMain += math.max(0,
							(contentW - total) / 2)
					elseif align == "Right" then
						cursorMain += math.max(0, contentW - total)
					end
				else
					local align = guiLayout.enum(
						list, "VerticalAlignment", "Top")
					if align == "Center" then
						cursorMain += math.max(0,
							(contentH - total) / 2)
					elseif align == "Bottom" then
						cursorMain += math.max(0, contentH - total)
					end
				end
			end
			for i = line.first, line.last do
				local child = sorted[i]
				local w, h = sizes[i].w, sizes[i].h
				local itemCross = horizontal and h or w
				local offset = 0
				local flexItem = guiLayout.flexOf(child)
				local align = itemAlign
				if flexItem ~= nil then
					local own = guiLayout.enum(flexItem.item,
						"ItemLineAlignment", "Automatic")
					if own ~= "Automatic" then align = own end
				end
				if align == "Center"
					or (align == "Automatic"
						and crossAlign == "Center") then
					offset = (availCross - itemCross) / 2
				elseif align == "End"
					or (align == "Automatic"
						and (crossAlign == "Bottom"
							or crossAlign == "Right")) then
					offset = availCross - itemCross
				elseif align == "Stretch"
						or (align == "Automatic"
							and guiLayout.crossFlex(list, horizontal)
								== "Fill") then
					if horizontal then h = availCross
					else w = availCross end
				end
				local left = horizontal and cursorMain
					or cursorCross + offset
				local top = horizontal and cursorCross + offset
					or cursorMain
				if child == record then
					return left, top, w, h
				end
				cursorMain += (horizontal and w or h) + gap + spaceGap
			end
			cursorCross += line.cross + gap
		end
	elseif grid ~= nil and inFlow then
		local cxs, cxo, cys, cyo =
			guiLayout.udim2(grid, "CellSize", 0, 100, 0, 100)
		local pxs, pxo, pys, pyo =
			guiLayout.udim2(grid, "CellPadding", 0, 5, 0, 5)
		local cellW = math.max(1, cxs * contentW + cxo)
		local cellH = math.max(1, cys * contentH + cyo)
		local gapX = pxs * contentW + pxo
		local gapY = pys * contentH + pyo
		local horizontal =
			guiLayout.enum(grid, "FillDirection", "Horizontal")
				~= "Vertical"
		local maxCells =
			guiLayout.num(grid, "FillDirectionMaxCells", 0)
		local fit = horizontal
			and math.max(1,
				math.floor((contentW + gapX) / (cellW + gapX)))
			or math.max(1,
				math.floor((contentH + gapY) / (cellH + gapY)))
		local perLine = maxCells > 0 and math.min(maxCells, fit)
			or fit
		local lines = math.max(1, math.ceil(#sorted / perLine))
		local cols = horizontal and math.min(perLine, #sorted)
			or lines
		local rows = horizontal and lines
			or math.min(perLine, #sorted)
		local gridW = cols > 0 and cols * cellW + (cols - 1) * gapX
			or 0
		local gridH = rows > 0 and rows * cellH + (rows - 1) * gapY
			or 0
		local hAlign =
			guiLayout.enum(grid, "HorizontalAlignment", "Left")
		local vAlign =
			guiLayout.enum(grid, "VerticalAlignment", "Top")
		local originX = pad.left + (hAlign == "Center"
			and math.max(0, (contentW - gridW) / 2)
			or hAlign == "Right"
				and math.max(0, contentW - gridW) or 0)
		local originY = pad.top + (vAlign == "Center"
			and math.max(0, (contentH - gridH) / 2)
			or vAlign == "Bottom"
				and math.max(0, contentH - gridH) or 0)
		local startCorner =
			guiLayout.enum(grid, "StartCorner", "TopLeft")
		for i, child in sorted do
			local line = math.floor((i - 1) / perLine)
			local index = (i - 1) % perLine
			local col = horizontal and index or line
			local row = horizontal and line or index
			if startCorner == "TopRight"
				or startCorner == "BottomRight" then
				col = math.max(0, cols - 1 - col)
			end
			if startCorner == "BottomLeft"
				or startCorner == "BottomRight" then
				row = math.max(0, rows - 1 - row)
			end
			if child == record then
				return originX + col * (cellW + gapX),
					originY + row * (cellH + gapY), cellW, cellH
			end
		end
	end
	local pxs, pxo, pys, pyo =
		guiLayout.udim2(record, "Position", 0, 0, 0, 0)
	local ax, ay = guiLayout.vec2(record, "AnchorPoint")
	local rawW, rawH =
		guiLayout.authoredSize(record, contentW, contentH)
	local w, h = guiLayout.applyModifiers(
		record, rawW, rawH, contentW, contentH)
	return pad.left + pxs * contentW + pxo - ax * w,
		pad.top + pys * contentH + pyo - ay * h, w, h
end
guiAbsolute.authoredSize = function(record)
	if record.className == "ScreenGui" then
		return GUI_VIEWPORT.x, GUI_VIEWPORT.y
	end
	if not isAClass(record.className, "GuiObject") then
		-- Billboard/SurfaceGui: Size UDim2 terhadap viewport
		-- (layout dunia DomHud terpisah, V8).
		local size = getPropertyValue(record, "Size")
		local sd = size ~= nil and typedData[size] or nil
		if sd == nil then
			return GUI_VIEWPORT.x, GUI_VIEWPORT.y
		end
		return math.max(0, sd.xs * GUI_VIEWPORT.x + sd.xo),
			math.max(0, sd.ys * GUI_VIEWPORT.y + sd.yo)
	end
	local _, _, w, h = guiLayout.box(record)
	return w, h
end
guiAbsolute.size = function(record)
	local w, h = guiAbsolute.authoredSize(record)
	if not isAClass(record.className, "GuiObject") then
		return w, h
	end
	local scale = guiLayout.cumulativeScale(record)
	return w * scale, h * scale
end
guiAbsolute.position = function(record)
	if record.className == "ScreenGui" then
		return 0, 0
	end
	local left, top, w, h = guiLayout.box(record)
	-- Skala sendiri berporos AnchorPoint (cermin transform
	-- origin DomHud): titik anchor tetap, kotak membesar.
	local own = guiLayout.ownScale(record)
	local ax, ay = guiLayout.vec2(record, "AnchorPoint")
	left += ax * w * (1 - own)
	top += ay * h * (1 - own)
	local parent = record.parent
	if not isGuiContainer(parent) then
		return left, top
	end
	local px, py = guiAbsolute.position(parent)
	local parentScale = guiLayout.cumulativeScale(parent)
	-- ScrollingFrame: DOM scroll CanvasPosition menggeser visual.
	if parent.className == "ScrollingFrame" then
		local cx, cy = guiLayout.vec2(parent, "CanvasPosition")
		return px + parentScale * (left - cx),
			py + parentScale * (top - cy)
	end
	return px + parentScale * left, py + parentScale * top
end
-- slice70: navigasi geometris otomatis bila
-- NextSelection<arah> nil (eksplisit tetap menang,
-- termasuk eksplisit invalid: tanpa fallback).
-- Kandidat: GuiObject hidup Selectable=true,
-- terlihat (rantai Visible + LayerCollector
-- Enabled), di ScreenGui di PlayerGui (pola
-- modalEnabledNow slice66), bukan objek terpilih.
-- Pusat dari AbsolutePosition+AbsoluteSize/2;
-- bounds kandidat harus beririsan area >0 dengan
-- viewport HUD root (GUI_VIEWPORT, cermin root
-- DomHud inset 0 overflow hidden — Dot PR143 R2
-- P2: slide-out fully off-viewport tanpa clip
-- ancestor tidak terlihat) dan semua region clip
-- ancestor (ClipsDescendants,
-- ScrollingFrame/CanvasGroup default true,
-- ViewportFrame, container UIPageLayout — cermin
-- overflow DomHud): kandidat fully clipped /
-- scrolled-out tidak terlihat walau Visible +
-- Enabled (Dot PR143 R1 P2). Sebagian terlihat
-- (termasuk sebagian di tepi viewport) tetap
-- eligible.
-- sumbu utama harus >0 searah; skor lokal
-- utama + 2*|tegak lurus|, tie-break utama,
-- tegak lurus, lalu id (deterministik).
-- (pathApi: tanpa local chunk baru, limit register)
-- Eligibility kandidat seleksi bersama slice70/71:
-- GuiObject hidup Selectable=true, terlihat (rantai
-- Visible + LayerCollector Enabled), di ScreenGui di
-- PlayerGui, bounds beririsan area >0 dengan viewport
-- HUD root + semua clip ancestor. Return px,py,pw,ph
-- atau nil.
-- slice72: registry AddSelectionParent; kosong =
-- tanpa batas, terisi = kandidat wajib turunan
-- (atau dirinya) salah satu parent terdaftar hidup.
-- slice74: state StarterGui CoreGui lokal per
-- konteks (host tidak merender CoreGui Roblox).
-- Default semua tipe individual true; All bukan
-- state tersimpan: Set(All) menulis tiap tipe,
-- Get(All) = AND tipe individual (pilihan lokal,
-- belum terverifikasi Studio). Urutan sinyal =
-- urutan enum di bawah.
pathApi.coreGuiOrder = { "PlayerList", "Health",
	"Backpack", "Chat", "EmotesMenu" }
pathApi.coreGuiEnabled = {}
-- Versi per tipe naik tiap perubahan nyata;
-- notifikasi batch hanya terkirim bila versinya
-- masih aktif (callback flip dua kali membuat
-- notifikasi luar basi walau boolean sama lagi).
pathApi.coreGuiVersion = {}
for _, name in pathApi.coreGuiOrder do
	pathApi.coreGuiEnabled[name] = true
	pathApi.coreGuiVersion[name] = 0
end
pathApi.coreGuiName = function(value, api)
	local data = type(value) == "table"
		and typedData[value] or nil
	if data == nil or data.kind ~= "EnumItem"
		or data.enumName ~= "CoreGuiType"
		or (data.name ~= "All"
			and pathApi.coreGuiEnabled[data.name]
				== nil) then
		error(`{api} harus Enum.CoreGuiType`, 3)
	end
	return data.name
end
-- slice75: registry SetCore/GetCore lokal nyata
-- (host tidak merender CoreGui/notifikasi Roblox).
-- Kunci boolean dikenal default true; callback
-- reset default nil; SendNotification adalah aksi
-- diagnostik lokal terbatas, bukan nilai GetCore:
-- hanya proyeksi skema dikenal (string dipotong,
-- Callback/field asing dibuang supaya objek
-- tertangkap tidak ter-root) dalam ring cap
-- tetap, entri tertua dieviksi FIFO (Dot PR148
-- R1: retensi sesi tak terbatas tanpa konsumen).
-- Kunci tak dikenal ditolak sebelum mutasi
-- (pilihan lokal, belum terverifikasi Studio).
pathApi.coreBoolKeys = {
	TopbarEnabled = true,
	BadgesNotificationsActive = true,
	PointsNotificationsActive = true,
	AvatarContextMenuEnabled = true,
}
pathApi.coreValues = {}
for name in pathApi.coreBoolKeys do
	pathApi.coreValues[name] = true
end
pathApi.coreNotifications = {}
pathApi.coreNotificationCap = 32
pathApi.coreNotificationTextCap = 256
-- slice80: RegisterSetCore/RegisterGetCore --
-- handler kustom per nama (implementasi core GUI
-- sendiri); handler terdaftar menang atas kunci
-- bawaan slice75 dan error handler merambat tanpa
-- mutasi state bawaan. Callback nil melepas
-- registrasi (pilihan lokal), registrasi ulang
-- menggantikan. Registry dibatasi cap per arah
-- supaya closure tertangkap tidak ter-root tanpa
-- batas (pola cap notifikasi Dot PR148 R1);
-- nama baru di atas cap ditolak sebelum mutasi,
-- mengganti/melepas nama lama tetap boleh.
pathApi.coreSetHandlers = {}
pathApi.coreGetHandlers = {}
pathApi.coreHandlerCap = 32
pathApi.coreRegister = function(kind, name, callback)
	local label = kind == "set"
		and "StarterGui:RegisterSetCore"
		or "StarterGui:RegisterGetCore"
	if type(name) ~= "string" or name == "" then
		error(`{label} name harus string`, 3)
	end
	if callback ~= nil
		and type(callback) ~= "function" then
		error(`{label} callback harus function `
			.. "atau nil", 3)
	end
	local handlers = kind == "set"
		and pathApi.coreSetHandlers
		or pathApi.coreGetHandlers
	if callback ~= nil and handlers[name] == nil then
		local count = 0
		for _ in handlers do
			count += 1
		end
		if count >= pathApi.coreHandlerCap then
			error(`{label} registry penuh `
				.. `(cap {pathApi.coreHandlerCap})`, 3)
		end
	end
	handlers[name] = callback
end
pathApi.coreSet = function(name, value)
	if type(name) ~= "string" or name == "" then
		error("StarterGui:SetCore name harus string", 3)
	end
	local handler = pathApi.coreSetHandlers[name]
	if handler ~= nil then
		handler(value)
		return
	end
	if pathApi.coreBoolKeys[name] then
		if type(value) ~= "boolean" then
			error(`StarterGui:SetCore {name} `
				.. "harus boolean", 3)
		end
		pathApi.coreValues[name] = value
		return
	end
	if name == "ResetButtonCallback" then
		local record = type(value) == "table"
			and proxyToRecord[value] or nil
		if value ~= nil and value ~= false
			and type(value) ~= "function"
			and not (record ~= nil
				and record.className
					== "BindableEvent"
				and not record.destroyed) then
			error("StarterGui:SetCore "
				.. "ResetButtonCallback harus function, "
				.. "BindableEvent hidup, false, atau nil", 3)
		end
		pathApi.coreValues[name] = value
		return
	end
	if name == "SendNotification" then
		if type(value) ~= "table"
			or proxyToRecord[value] ~= nil
			or typedData[value] ~= nil
			or type(value.Title) ~= "string"
			or type(value.Text) ~= "string"
			or (value.Icon ~= nil
				and type(value.Icon) ~= "string")
			or (value.Duration ~= nil
				and (type(value.Duration) ~= "number"
					or value.Duration ~= value.Duration
					or value.Duration == math.huge
					or value.Duration < 0))
			or (value.Button1 ~= nil
				and type(value.Button1) ~= "string")
			or (value.Button2 ~= nil
				and type(value.Button2) ~= "string")
			or (value.Callback ~= nil
				and type(value.Callback) ~= "function"
				and not (type(value.Callback) == "table"
					and proxyToRecord[value.Callback]
						~= nil
					and proxyToRecord[value.Callback]
						.className == "BindableFunction"
					and not proxyToRecord[value.Callback]
						.destroyed)) then
			error("StarterGui:SetCore SendNotification "
				.. "harus tabel Title/Text string "
				.. "(Icon/Button string, Duration >= 0)", 3)
		end
		local cap = pathApi.coreNotificationTextCap
		local function projected(text)
			if text == nil then
				return nil
			end
			return string.sub(text, 1, cap)
		end
		local entry = {
			Title = projected(value.Title),
			Text = projected(value.Text),
			Icon = projected(value.Icon),
			Duration = value.Duration,
			Button1 = projected(value.Button1),
			Button2 = projected(value.Button2),
			hasCallback = value.Callback ~= nil,
		}
		table.insert(pathApi.coreNotifications, entry)
		while #pathApi.coreNotifications
			> pathApi.coreNotificationCap do
			local evicted = table.remove(
				pathApi.coreNotifications, 1)
			logTier2Once(
				"StarterGui:SetCore:SendNotificationEvict",
				"StarterGui:SetCore",
				"SendNotification diagnostik cap "
					.. `{pathApi.coreNotificationCap} `
					.. `retained {#pathApi.coreNotifications} `
					.. `evicted tertua {evicted.Title}`)
		end
		return
	end
	error(`StarterGui:SetCore {name} `
		.. "bukan kunci core dikenal", 3)
end
pathApi.coreGet = function(name)
	if type(name) ~= "string" or name == "" then
		error("StarterGui:GetCore name harus string", 3)
	end
	local handler = pathApi.coreGetHandlers[name]
	if handler ~= nil then
		return handler()
	end
	if pathApi.coreBoolKeys[name]
		or name == "ResetButtonCallback" then
		return pathApi.coreValues[name]
	end
	if name == "SendNotification" then
		return nil
	end
	error(`StarterGui:GetCore {name} `
		.. "bukan kunci core dikenal", 3)
end
pathApi.selectionParents = {}
pathApi.selectionParentAllows = function(candidate)
	local restricted = false
	for name, parent in pathApi.selectionParents do
		if parent.destroyed then
			pathApi.selectionParents[name] = nil
		else
			restricted = true
			local node = candidate
			while node ~= nil do
				if node == parent then
					return true
				end
				node = node.parent
			end
		end
	end
	return not restricted
end
pathApi.selectionCandidate = function(candidate, current)
	if not pathApi.selectionParentAllows(candidate) then
		return nil
	end
	if candidate == current or candidate.destroyed
		or not isAClass(candidate.className, "GuiObject")
		or getPropertyValue(candidate, "Selectable")
			~= true then
		return nil
	end
	local node = candidate
	local inScreenGui = false
	while node ~= nil do
		if node.destroyed then
			return nil
		end
		if isAClass(node.className, "GuiObject")
			and node.properties.Visible == false then
			return nil
		end
		if isAClass(node.className, "LayerCollector")
			and node.properties.Enabled == false then
			return nil
		end
		if node.className == "ScreenGui" then
			inScreenGui = true
		end
		if node.className == "PlayerGui" then
			break
		end
		node = node.parent
	end
	if not inScreenGui or node == nil
		or node.className ~= "PlayerGui" then
		return nil
	end
	local px, py = guiAbsolute.position(candidate)
	local pw, ph = guiAbsolute.size(candidate)
	local ix1 = math.max(px, 0)
	local iy1 = math.max(py, 0)
	local ix2 = math.min(px + pw, GUI_VIEWPORT.x)
	local iy2 = math.min(py + ph, GUI_VIEWPORT.y)
	local ancestor = candidate.parent
	while ancestor ~= nil and ix2 > ix1 and iy2 > iy1 do
		local clips = ancestor.className == "ScrollingFrame"
			or ancestor.className == "ViewportFrame"
			or (isAClass(ancestor.className, "GuiObject")
				and getPropertyValue(ancestor,
					"ClipsDescendants") == true)
		if not clips
			and isAClass(ancestor.className, "GuiObject") then
			for _, child in ancestor.children do
				if child.className == "UIPageLayout"
					and not child.destroyed then
					clips = true
					break
				end
			end
		end
		if clips then
			local ax, ay = guiAbsolute.position(ancestor)
			local aw, ah = guiAbsolute.size(ancestor)
			ix1 = math.max(ix1, ax)
			iy1 = math.max(iy1, ay)
			ix2 = math.min(ix2, ax + aw)
			iy2 = math.min(iy2, ay + ah)
		end
		ancestor = ancestor.parent
	end
	if ix2 <= ix1 or iy2 <= iy1 then
		return nil
	end
	return px, py, pw, ph
end
pathApi.geometricSelection = function(current, direction)
	local cx, cy = guiAbsolute.position(current)
	local cw, ch = guiAbsolute.size(current)
	cx += cw / 2
	cy += ch / 2
	local best = nil
	local bestScore, bestPrimary, bestPerp = nil, nil, nil
	for _, candidate in recordsById do
		local px, py, pw, ph =
			pathApi.selectionCandidate(candidate, current)
		if px ~= nil then
			local dx = px + pw / 2 - cx
			local dy = py + ph / 2 - cy
			local primary, perp
			if direction == "NextSelectionDown" then
				primary, perp = dy, math.abs(dx)
			elseif direction == "NextSelectionUp" then
				primary, perp = -dy, math.abs(dx)
			elseif direction == "NextSelectionRight" then
				primary, perp = dx, math.abs(dy)
			else
				primary, perp = -dx, math.abs(dy)
			end
			if primary > 0 then
				local score = primary + 2 * perp
				if best == nil or score < bestScore
					or (score == bestScore
						and (primary < bestPrimary
							or (primary == bestPrimary
								and (perp < bestPerp
									or (perp == bestPerp
										and candidate.id
											< best.id))))) then
					best = candidate
					bestScore = score
					bestPrimary = primary
					bestPerp = perp
				end
			end
		end
	end
	return best
end
-- slice71: kandidat auto-select pertama, urutan baca
-- lokal atas-ke-bawah lalu kiri-ke-kanan (Absolute
-- Position y, x), tie-break id deterministik.
pathApi.autoSelectGui = function()
	local best = nil
	local bestX, bestY = nil, nil
	for _, candidate in recordsById do
		local px, py = pathApi.selectionCandidate(
			candidate, nil)
		if px ~= nil then
			if best == nil or py < bestY
				or (py == bestY and (px < bestX
					or (px == bestX
						and candidate.id < best.id))) then
				best = candidate
				bestX, bestY = px, py
			end
		end
	end
	return best
end
-- slice78: PlayerGui:GetGuiObjectsAtPosition(x, y) --
-- turunan GuiObject PlayerGui ini yang kotak
-- Absolute-nya memuat titik (tepi kiri/atas inklusif,
-- kanan/bawah eksklusif), rantai Visible + Layer
-- Collector Enabled, titik juga di dalam region clip
-- ancestor (pola selectionCandidate slice70, termasuk
-- clip implisit container UIPageLayout meski
-- ClipsDescendants=false, cermin overflow DomHud).
-- Urutan lokal: ZIndex menurun, lalu kedalaman
-- menurun (anak di atas parent), tie-break id.
-- Region efektif = kotak Absolute diiris semua
-- region clip ancestor; rectTest menerima region
-- itu (bukan kotak mentah) supaya irisan query
-- dengan bagian terlihat saja yang dihitung.
pathApi.guiObjectsQuery = function(root, rectTest)
	local hits = {}
	local function visit(node, depth)
		for _, child in node.children do
			if not child.destroyed then
				if isAClass(child.className, "GuiObject")
					and child.properties.Visible ~= false then
					local px, py =
						guiAbsolute.position(child)
					local pw, ph = guiAbsolute.size(child)
					if pw > 0 and ph > 0 then
						local rx, ry = px, py
						local rw, rh = pw, ph
						local ancestor = child.parent
						while ancestor ~= nil
							and ancestor ~= root do
							local clips =
								ancestor.className
									== "ScrollingFrame"
								or ancestor.className
									== "ViewportFrame"
								or (isAClass(
										ancestor.className,
										"GuiObject")
									and getPropertyValue(
											ancestor,
											"ClipsDescendants")
										== true)
							if not clips
								and isAClass(
									ancestor.className,
									"GuiObject") then
								for _, sib in
									ancestor.children do
									if sib.className
											== "UIPageLayout"
										and not sib.destroyed
										then
										clips = true
										break
									end
								end
							end
							if clips then
								local ax, ay =
									guiAbsolute.position(
										ancestor)
								local aw, ah =
									guiAbsolute.size(
										ancestor)
								local nx = math.max(rx, ax)
								local ny = math.max(ry, ay)
								rw = math.min(rx + rw, ax + aw)
									- nx
								rh = math.min(ry + rh, ay + ah)
									- ny
								rx, ry = nx, ny
								if rw <= 0 or rh <= 0 then
									break
								end
							end
							ancestor = ancestor.parent
						end
						if rw > 0 and rh > 0
							and rectTest(rx, ry, rw, rh)
							then
							table.insert(hits, {
								record = child,
								depth = depth,
								z = guiLayout.num(
									child, "ZIndex", 1),
							})
						end
					end
				end
				if not (isAClass(child.className,
						"GuiObject")
					and child.properties.Visible == false)
					and not (isAClass(child.className,
						"LayerCollector")
					and child.properties.Enabled
						== false) then
					visit(child, depth + 1)
				end
			end
		end
	end
	visit(root, 0)
	table.sort(hits, function(a, b)
		if a.z ~= b.z then return a.z > b.z end
		if a.depth ~= b.depth then
			return a.depth > b.depth
		end
		return a.record.id < b.record.id
	end)
	local out = {}
	for _, hit in hits do
		table.insert(out, hit.record.proxy)
	end
	return out
end
pathApi.guiObjectsAtPosition = function(root, x, y)
	local function inside(px, py, pw, ph)
		return x >= px and x < px + pw
			and y >= py and y < py + ph
	end
	return pathApi.guiObjectsQuery(root, inside)
end
-- slice79: PlayerGui:GetGuiObjectsInCircle(x, y,
-- radius) -- sibling slice78: region efektif
-- (kotak Absolute diiris clip ancestor termasuk
-- implisit UIPageLayout) beririsan lingkaran, titik
-- terdekat region ke pusat berjarak <= radius
-- (tepi inklusif pilihan lokal); rantai
-- Visible/Enabled, urutan sama slice78.
pathApi.guiObjectsInCircle = function(root, x, y,
		radius)
	local function overlaps(px, py, pw, ph)
		local cx = math.max(px,
			math.min(x, px + pw))
		local cy = math.max(py,
			math.min(y, py + ph))
		local dx, dy = x - cx, y - cy
		return dx * dx + dy * dy <= radius * radius
	end
	return pathApi.guiObjectsQuery(root, overlaps)
end
-- Properti terhitung GUI advanced (ADR-0054), read-only.
guiAbsolute.computed = function(record, key)
	if key == "AbsoluteContentSize"
		and (record.className == "UIListLayout"
			or record.className == "UIGridLayout"
			or record.className == "UITableLayout"
			or record.className == "UIPageLayout") then
		local parent = record.parent
		if parent == nil
			or not isAClass(parent.className, "GuiObject") then
			return makeTyped("Vector2", { x = 0, y = 0 })
		end
		local pw, ph = guiAbsolute.authoredSize(parent)
		local cw, ch = guiLayout.contentSize(parent, pw, ph)
		-- AbsoluteContentSize = extent layout saja, tanpa
		-- UIPadding (padding ikut AutomaticSize/AbsoluteCanvas).
		local padL, padR, padT, padB =
			guiLayout.paddingOf(parent, pw, ph)
		local scale = guiLayout.cumulativeScale(parent)
		return makeTyped("Vector2", {
			x = math.max(0, cw - padL - padR) * scale,
			y = math.max(0, ch - padT - padB) * scale })
	elseif key == "AbsoluteCanvasSize"
		and record.className == "ScrollingFrame" then
		local pw, ph = guiAbsolute.authoredSize(record)
		local cw, ch = guiLayout.canvasSize(record, pw, ph)
		local scale = guiLayout.cumulativeScale(record)
		return makeTyped("Vector2",
			{ x = cw * scale, y = ch * scale })
	elseif key == "AbsoluteWindowSize"
		and record.className == "ScrollingFrame" then
		local pw, ph = guiAbsolute.authoredSize(record)
		-- Window = frame - ScrollBarInset (slice53): Always
		-- selalu memakan ruang, ScrollBar hanya kanvas
		-- authored melampaui jendela, None melayang.
		local insetL, insetR, insetB =
			guiLayout.scrollInset(record, pw, ph)
		local w = math.max(0, pw - insetL - insetR)
		local h = math.max(0, ph - insetB)
		local scale = guiLayout.cumulativeScale(record)
		return makeTyped("Vector2",
			{ x = w * scale, y = h * scale })
	elseif (key == "TextBounds" or key == "TextFits")
		and (record.className == "TextLabel"
			or record.className == "TextButton"
			or record.className == "TextBox") then
		-- Estimasi teks yang sama dengan AutomaticSize/DomHud
		-- (bukan shaping font asli; dicatat ADR-0054).
		local pw, ph = guiAbsolute.authoredSize(record)
		-- TextBounds dari teks saja, bukan extent anak.
		local text = getPropertyValue(record, "Text") or ""
		local fontSize = guiLayout.num(record, "TextSize", 8)
		local lines, longest = 1, 0
		for line in string.gmatch(text .. "\n", "(.-)\n") do
			longest = math.max(longest, guiLayout.textLen(line))
			lines += 1
		end
		lines -= 1
		local bw = math.ceil(longest * fontSize * 0.58)
		local bh = math.ceil(lines * fontSize
			* guiLayout.num(record, "LineHeight", 1) * 1.2)
		if key == "TextBounds" then
			local scale = guiLayout.cumulativeScale(record)
			return makeTyped("Vector2",
				{ x = bw * scale, y = bh * scale })
		end
		return bw <= pw and bh <= ph
	end
	return nil
end
end -- do guiLayout

local function attachmentWorldCFrame(record)
	local localCf = getPropertyValue(record, "CFrame")
	local parent = record.parent
	if parent ~= nil and isAClass(parent.className, "BasePart") then
		return cframeMultiply(getPropertyValue(parent, "CFrame"), localCf)
	end
	if parent ~= nil and isAClass(parent.className, "Model")
		and parent.className ~= "Workspace" then
		return cframeMultiply(modelPivot(parent), localCf)
	end
	return localCf
end


-- Pathfinding lokal (slice21, ADR-0058) ------------------------------
-- Nav grid 2,5D deterministik dari world-AABB collision box
-- Workspace (pola Raycast T11: part berotasi = AABB pembungkus)
-- + heightfield terrainProxy bundle. Satu lapisan permukaan
-- tertinggi yang punya headroom per sel (bukan navmesh Roblox,
-- bukan multi-lantai di bawah platform). A* 8 arah + edge
-- PathfindingLink, biaya label PathfindingModifier/Costs,
-- Jump untuk kenaikan > step, Blocked dicek berkala di
-- __tweenStep. Cap keras: grid 220x220 sel, ComputeAsync
-- memindai maks 30000 record (gagal tertutup), watcher
-- Blocked memindai bertahap 30000 record/cek dan hanya
-- mempertahankan geometri relevan rute (maks 30000),
-- 256 link, 32 path diawasi, jarak 2048 stud.
-- ComputeAsync sinkron (preseden DataStore mock): tidak yield,
-- Status/Waypoints langsung final saat kembali.
do
local MAX_CELLS = 220
local MAX_SCAN = 30000
local MAX_LINKS = 256
local MAX_WATCH = 32
local MAX_RANGE = 2048
local STEP_UP = 2
local JUMP_UP = 7.2
local CLIMB_UP = 16
local MAX_DROP = 50

local function finite(n)
	return type(n) == "number" and n == n
		and n ~= math.huge and n ~= -math.huge
end

local function vec3Data(value, what)
	local d = type(value) == "table" and typedData[value] or nil
	if d == nil or d.kind ~= "Vector3"
		or not finite(d.x) or not finite(d.y) or not finite(d.z) then
		error(`{what} harus Vector3 finite`, 3)
	end
	return d
end

-- World-AABB BasePart (rotasi = AABB pembungkus), nil
-- bila CFrame/Size non-finite atau ukuran nol.
local function partAABB(record)
	local cf = typedData[getPropertyValue(record, "CFrame")]
	local size = typedData[getPropertyValue(record, "Size")]
	if cf == nil or size == nil
		or not (finite(cf.x) and finite(cf.y) and finite(cf.z)
			and finite(size.x) and finite(size.y)
			and finite(size.z)) then
		return nil
	end
	local r = cf.r
	local hx = (math.abs(r[1]) * size.x
		+ math.abs(r[2]) * size.y
		+ math.abs(r[3]) * size.z) / 2
	local hy = (math.abs(r[4]) * size.x
		+ math.abs(r[5]) * size.y
		+ math.abs(r[6]) * size.z) / 2
	local hz = (math.abs(r[7]) * size.x
		+ math.abs(r[8]) * size.y
		+ math.abs(r[9]) * size.z) / 2
	if hx <= 0 or hy <= 0 or hz <= 0
		or not finite(hx) or not finite(hy)
		or not finite(hz) then
		return nil
	end
	return {
		minx = cf.x - hx, maxx = cf.x + hx,
		miny = cf.y - hy, maxy = cf.y + hy,
		minz = cf.z - hz, maxz = cf.z + hz,
	}
end
-- Funnel mutasi di luar blok ini menangkap AABB lama
-- untuk revisi rute watcher Blocked.
pathApi.partAABB = partAABB

-- Kumpulkan collision box + link dari tree live Workspace.
-- Part model ber-Humanoid (karakter/NPC) dikecualikan supaya
-- badan agen sendiri tidak memblokir; Terrain voxel memakai
-- heightfield bundle, bukan AABB instance-nya.
local function collectWorld()
	local workspace = serviceRecords.Workspace
	-- Traversal cursor DFS ter-cap: daftar sibling lebar tidak
	-- disalin ke stack sebelum cap dicek. Snapshot terpotong =
	-- truncated, caller gagal tertutup (NoPath), bukan Success
	-- dari dunia parsial (review Sol slice21).
	local descendants, truncated = {}, false
	local frames = { { list = workspace.children, i = 1 } }
	while #frames > 0 and not truncated do
		local frame = frames[#frames]
		if frame.i > #frame.list then
			table.remove(frames)
		else
			local record = frame.list[frame.i]
			frame.i += 1
			if #descendants >= MAX_SCAN then
				truncated = true
				break
			end
			table.insert(descendants, record)
			if #record.children > 0 then
				table.insert(frames,
					{ list = record.children, i = 1 })
			end
		end
	end
	local humanoidModels = {}
	local modifiersByParent = {}
	for _, record in descendants do
		if record.destroyed then continue end
		if record.className == "Humanoid"
			and record.parent ~= nil then
			humanoidModels[record.parent] = true
		elseif record.className == "PathfindingModifier"
			and record.parent ~= nil then
			local list = modifiersByParent[record.parent]
			if list == nil then
				list = {}
				modifiersByParent[record.parent] = list
			end
			table.insert(list, record)
		end
	end
	for _, list in modifiersByParent do
		table.sort(list, function(x, y)
			if x.name ~= y.name then return x.name < y.name end
			return x.id < y.id
		end)
	end
	-- Memo ancestor (path compression): rantai folder dalam
	-- tidak di-walk ulang per part (review Sol slice21).
	local rigCache, workspaceCache, modifierCache = {}, {}, {}
	local function inRig(record)
		local path, cursor, result = {}, record.parent, false
		while cursor ~= nil and cursor ~= workspace do
			if rigCache[cursor] ~= nil then
				result = rigCache[cursor]
				break
			end
			table.insert(path, cursor)
			if humanoidModels[cursor] then
				result = true
				break
			end
			cursor = cursor.parent
		end
		for _, node in path do rigCache[node] = result end
		return result
	end
	local function inWorkspace(record)
		local path, cursor, result = {}, record, false
		while cursor ~= nil do
			if cursor == workspace then
				result = true
				break
			end
			if workspaceCache[cursor] ~= nil then
				result = workspaceCache[cursor]
				break
			end
			table.insert(path, cursor)
			cursor = cursor.parent
		end
		for _, node in path do workspaceCache[node] = result end
		return result
	end
	-- Modifier anak langsung part ATAU ancestor Model
	-- (semantik Roblox: modifier di Model berlaku ke part
	-- turunannya; modifier di Folder/part lain tidak
	-- mewarisi). Prioritas: part sendiri, lalu Model
	-- terdekat; label non-kosong pertama, PassThrough
	-- bila salah satu true.
	local function ownModifier(node)
		local label, passThrough = "", false
		for _, modifier in modifiersByParent[node] or {} do
			local mLabel = getPropertyValue(modifier, "Label")
			if label == "" and type(mLabel) == "string" then
				label = mLabel
			end
			if getPropertyValue(modifier, "PassThrough")
				== true then
				passThrough = true
			end
		end
		return label, passThrough
	end
	local function modelModifier(node)
		-- Resolusi warisan Model dari node ke atas (memo).
		local path, cursor = {}, node
		local resolved = { label = "", passThrough = false }
		while cursor ~= nil and cursor ~= workspace do
			if modifierCache[cursor] ~= nil then
				resolved = modifierCache[cursor]
				break
			end
			table.insert(path, cursor)
			cursor = cursor.parent
		end
		for i = #path, 1, -1 do
			local current = path[i]
			if current.className == "Model" then
				local label, passThrough =
					ownModifier(current)
				if label == "" then
					label = resolved.label
				end
				resolved = {
					label = label,
					passThrough = passThrough
						or resolved.passThrough,
				}
			end
			modifierCache[current] = resolved
		end
		return resolved
	end
	local function resolvedModifier(record)
		local label, passThrough = ownModifier(record)
		local inherited = modelModifier(record.parent)
		if label == "" then label = inherited.label end
		return {
			label = label,
			passThrough = passThrough
				or inherited.passThrough,
		}
	end
	local boxes, links = {}, {}
	local seenBox = {}
	for _, record in descendants do
		if record.destroyed then continue end
		if record.className == "PathfindingLink" then
			local function endpoint(key)
				local ref = getPropertyValue(record, key)
				local target = type(ref) == "table"
					and proxyToRecord[ref] or nil
				-- Endpoint yang keluar Workspace (mis. part
				-- dipindah ReplicatedStorage) tidak lagi
				-- menghubungkan permukaan live.
				if target == nil or target.destroyed
					or not inWorkspace(target) then
					return nil
				end
				if target.className == "Attachment" then
					local cf = typedData[
						attachmentWorldCFrame(target)]
					return { x = cf.x, y = cf.y, z = cf.z }
				end
				if isAClass(target.className, "BasePart") then
					local cf = typedData[
						getPropertyValue(target, "CFrame")]
					return { x = cf.x, y = cf.y, z = cf.z }
				end
				return nil
			end
			local a, b = endpoint("Attachment0"),
				endpoint("Attachment1")
			-- Cap menghitung link usable saja: link dangling
			-- tidak membuat hasil bergantung urutan record.
			if a ~= nil and b ~= nil then
				if #links >= MAX_LINKS then
					truncated = true
				else
					table.insert(links, {
						id = record.id, a = a, b = b,
						label = getPropertyValue(record, "Label"),
						bidirectional = getPropertyValue(
							record, "IsBidirectional") ~= false,
					})
				end
			end
			continue
		end
		if record.className == "Terrain"
			or not isAClass(record.className, "BasePart") then
			continue
		end
		if inRig(record) then continue end
		local resolved = resolvedModifier(record)
		local label, passThrough =
			resolved.label, resolved.passThrough
		local canCollide = getPropertyValue(record, "CanCollide")
			~= false
		if not canCollide and label == "" then continue end
		if not canCollide then passThrough = true end
		local aabb = partAABB(record)
		if aabb == nil then continue end
		-- Tanpa cutoff koordinat tetap: box jauh yang
		-- menjangkau volume agen tetap obstacle; grid
		-- memotong bounds ke start/finish +/-256.
		local boxKey = table.concat({
			aabb.minx, aabb.maxx, aabb.miny, aabb.maxy,
			aabb.minz, aabb.maxz, label,
			passThrough and "1" or "0",
		}, ":")
		if seenBox[boxKey] then continue end
		seenBox[boxKey] = true
		aabb.id = record.id
		aabb.label = label
		aabb.passThrough = passThrough
		table.insert(boxes, aabb)
	end
	table.sort(boxes, function(x, y) return x.id < y.id end)
	table.sort(links, function(x, y) return x.id < y.id end)
	return boxes, links, truncated
end

-- Tinggi terrain kolom terdekat (bukan interpolasi segitiga
-- collision ADR-0047; grid nav cukup kolom). Air/solidMask
-- false = tanpa support; Water = permukaan air berlabel.
local function terrainAt(x, z)
	local terrain = BUNDLE.terrainProxy
	if type(terrain) ~= "table"
		or type(terrain.heights) ~= "table"
		or not finite(terrain.cellSize)
		or terrain.cellSize <= 0
		or type(terrain.bounds) ~= "table" then
		return nil
	end
	local minB, maxB = terrain.bounds.min, terrain.bounds.max
	if type(minB) ~= "table" or type(maxB) ~= "table" then
		return nil
	end
	local cell = terrain.cellSize
	local gx = math.floor((x - minB[1]) / cell + 0.5) + 1
	local gz = math.floor((z - minB[3]) / cell + 0.5) + 1
	local row = terrain.heights[gz]
	if type(row) ~= "table" then return nil end
	local height = row[gx]
	if not finite(height) then return nil end
	local material = nil
	if type(terrain.materials) == "table"
		and type(terrain.materials[gz]) == "table" then
		material = terrain.materials[gz][gx]
	end
	if material == "Air" then return nil end
	if type(terrain.solidMask) == "table"
		and type(terrain.solidMask[gz]) == "table"
		and terrain.solidMask[gz][gx] == false then
		return nil
	end
	if material == "Water" then
		local water = nil
		if type(terrain.waterHeights) == "table"
			and type(terrain.waterHeights[gz]) == "table" then
			water = terrain.waterHeights[gz][gx]
		end
		return finite(water) and water or height, "Water"
	end
	return height, ""
end

local function costOf(params, label)
	if label == nil or label == "" then return 1 end
	local cost = params.costs[label]
	if cost == nil then return 1 end
	return cost
end

-- Terlarang hanya Costs = math.huge. Biaya finite besar
-- (mis. 1e8) tetap usable; pengali efektif di-clamp supaya
-- perkalian tidak overflow ke inf (review Sol slice21).
local function forbiddenCost(params, label)
	return label ~= nil and label ~= ""
		and costOf(params, label) == math.huge
end

-- Region terlarang PassThrough memakai semantik
-- center-footprint (review Dot PR#88 P2-1): hanya pusat
-- agen yang berada/menyeberangi XZ mentah volume +
-- overlap vertikal yang terlarang. Clearance
-- AgentRadius hanya untuk obstacle fisik
-- (non-PassThrough); pusat di luar XZ mentah tetapi
-- dalam radius tetap boleh lewat.
local function forbiddenPassThrough(params, box)
	return box.passThrough
		and forbiddenCost(params, box.label)
end

local function boxClearance(params, box, clearance)
	if forbiddenPassThrough(params, box) then
		return 0
	end
	return clearance
end

local function clampCost(value)
	if value == math.huge then return value end
	return math.min(value, 1e12)
end

-- Perkalian biaya jenuh: finite besar tidak overflow ke
-- inf sebelum clamp (review Sol slice21 round5).
local function mulCost(a, b)
	if a == math.huge or b == math.huge then
		return math.huge
	end
	if a > 0 and b > 1e12 / a then return 1e12 end
	return math.min(a * b, 1e12)
end

-- Interval t segmen vs AABB XZ diperluas clearance.
local function segmentInterval(box, ax, az, bx, bz, clearance)
	local t0, t1 = 0, 1
	local dx, dz = bx - ax, bz - az
	local lox, hix = box.minx - clearance, box.maxx + clearance
	local loz, hiz = box.minz - clearance, box.maxz + clearance
	if dx == 0 then
		if ax < lox or ax > hix then return nil end
	else
		local ta, tb = (lox - ax) / dx, (hix - ax) / dx
		if ta > tb then ta, tb = tb, ta end
		t0, t1 = math.max(t0, ta), math.min(t1, tb)
	end
	if dz == 0 then
		if az < loz or az > hiz then return nil end
	else
		local ta, tb = (loz - az) / dz, (hiz - az) / dz
		if ta > tb then ta, tb = tb, ta end
		t0, t1 = math.max(t0, ta), math.min(t1, tb)
	end
	if t0 > t1 then return nil end
	return t0, t1
end

-- Anak tangga tipis hanya boleh dilewati bila ada headroom
-- di atasnya: slab 1,5 stud di bawah ceiling 5,1 tidak
-- bisa di-step agen tinggi 5 (review Sol slice21 P1).
local function stepHeadroomBlocked(boxes, stepBox,
	ax, az, bx, bz, params, budget, feetA, feetB)
	feetA = feetA or stepBox.maxy
	feetB = feetB or stepBox.maxy
	local clearance = math.max(params.radius - 0.0001, 0)
	local t0, t1 = segmentInterval(
		stepBox, ax, az, bx, bz, clearance)
	if t0 == nil then return false end
	for _, box in boxes do
		if budget ~= nil then
			budget.remaining -= 1
			if budget.remaining < 0 then
				return true, true
			end
		end
		if box == stepBox or box.passThrough then continue end
		-- Ceiling: underside di atas kaki pendekatan dan
		-- memotong interval badan sepanjang overlap XZ.
		-- Dinding yang turun ke lantai bukan ceiling.
		if box.miny > math.min(feetA, feetB) + 0.05
			and box.maxy > stepBox.maxy
			and box.maxy > math.max(feetA, feetB) + 0.05 then
			local u0, u1 = segmentInterval(
				box, ax, az, bx, bz, clearance)
			if u0 ~= nil then
				local o0 = math.max(t0, u0)
				local o1 = math.min(t1, u1)
				if o0 < o1 - 0.000001 then
					local f0 = feetA + (feetB - feetA) * o0
					local f1 = feetA + (feetB - feetA) * o1
					-- Di atas footprint mentah step, kaki
					-- naik ke permukaan step.
					local r0, r1 = segmentInterval(
						stepBox, ax, az, bx, bz, 0)
					if r0 ~= nil
						and math.max(o0, r0)
							< math.min(o1, r1) then
						f0 = math.max(f0, stepBox.maxy)
						f1 = math.max(f1, stepBox.maxy)
					end
					if box.miny < math.max(f0, f1)
							+ params.height - 0.05
						and box.maxy > math.min(f0, f1) then
						return true
					end
				end
			end
		end
	end
	return false
end

-- Interval t eksak per kolom terrain yang dilintasi
-- segmen (batas kolom heightfield), bukan sampling titik:
-- ridge yang hanya menyentuh sudut segmen tetap terlihat
-- (review Sol slice21 round5 P1). nil = budget terlampaui.
local function terrainBreakpoints(ax, az, bx, bz)
	local terrain = BUNDLE.terrainProxy
	if type(terrain) ~= "table"
		or type(terrain.heights) ~= "table"
		or not finite(terrain.cellSize)
		or terrain.cellSize <= 0
		or type(terrain.bounds) ~= "table"
		or type(terrain.bounds.min) ~= "table" then
		return nil
	end
	local cell = terrain.cellSize
	local minB = terrain.bounds.min
	local points = { 0, 1 }
	local function addBoundaries(a, b, origin)
		if a == b then return true end
		local lo, hi = math.min(a, b), math.max(a, b)
		local k0 = math.ceil((lo - origin) / cell + 0.5)
		local k1 = math.floor((hi - origin) / cell + 0.5)
		if k1 - k0 > 4096 then return false end
		for k = k0, k1 do
			local boundary = origin + (k - 0.5) * cell
			local t = (boundary - a) / (b - a)
			if t > 0 and t < 1 then
				table.insert(points, t)
			end
		end
		return true
	end
	if not addBoundaries(ax, bx, minB[1])
		or not addBoundaries(az, bz, minB[3]) then
		return nil
	end
	table.sort(points)
	local deduped = { points[1] }
	for i = 2, #points do
		if points[i] - deduped[#deduped] > 1e-9 then
			table.insert(deduped, points[i])
		end
	end
	return deduped
end

-- Terrain solid dalam footprint agen tersapu (capsule
-- segmen radius clearance, termasuk end cap) di atas
-- ambang kaki = obstacle. Enumerasi kolom yang
-- berpotongan capsule, bukan hanya garis trace: ridge
-- 1 stud di antara trace tetap terlihat (Sol round6 P1).
-- mode "walk": ambang kaki minimum interval + step;
-- mode "jump": ambang puncak lompat aproksimasi.
local function terrainClear(ax, az, bx, bz,
	feetA, feetB, params, mode)
	local terrain = BUNDLE.terrainProxy
	if type(terrain) ~= "table" then return true end
	if type(terrain.heights) ~= "table"
		or not finite(terrain.cellSize)
		or terrain.cellSize <= 0
		or type(terrain.bounds) ~= "table"
		or type(terrain.bounds.min) ~= "table" then
		return false
	end
	local cell = terrain.cellSize
	local originX = terrain.bounds.min[1]
	local originZ = terrain.bounds.min[3]
	local clearance = params ~= nil
		and math.max(params.radius - 0.0001, 0) or 0
	local dist = math.sqrt((bx - ax) ^ 2 + (bz - az) ^ 2)
	local gx0 = math.floor(
		(math.min(ax, bx) - clearance - originX) / cell + 0.5) + 1
	local gx1 = math.floor(
		(math.max(ax, bx) + clearance - originX) / cell + 0.5) + 1
	local gz0 = math.floor(
		(math.min(az, bz) - clearance - originZ) / cell + 0.5) + 1
	local gz1 = math.floor(
		(math.max(az, bz) + clearance - originZ) / cell + 0.5) + 1
	if (gx1 - gx0 + 1) * (gz1 - gz0 + 1) > 16384 then
		return false
	end
	local function pointSegmentDist(px, pz)
		if dist == 0 then
			return math.sqrt((px - ax) ^ 2 + (pz - az) ^ 2)
		end
		local t = math.clamp(
			((px - ax) * (bx - ax) + (pz - az) * (bz - az))
				/ (dist * dist), 0, 1)
		local cx, cz = ax + (bx - ax) * t, az + (bz - az) * t
		return math.sqrt((px - cx) ^ 2 + (pz - cz) ^ 2)
	end
	local function pointRectDist(px, pz, x0, x1, z0, z1)
		local dx = math.max(x0 - px, 0, px - x1)
		local dz = math.max(z0 - pz, 0, pz - z1)
		return math.sqrt(dx * dx + dz * dz)
	end
	for gz = gz0, gz1 do
		for gx = gx0, gx1 do
			local x0 = originX + (gx - 1.5) * cell
			local x1 = originX + (gx - 0.5) * cell
			local z0 = originZ + (gz - 1.5) * cell
			local z1 = originZ + (gz - 0.5) * cell
			local rect = {
				minx = x0, maxx = x1, minz = z0, maxz = z1,
			}
			local segDist
			if segmentInterval(rect, ax, az, bx, bz, 0) ~= nil then
				segDist = 0
			else
				segDist = math.min(
					pointRectDist(ax, az, x0, x1, z0, z1),
					pointRectDist(bx, bz, x0, x1, z0, z1),
					pointSegmentDist(x0, z0),
					pointSegmentDist(x0, z1),
					pointSegmentDist(x1, z0),
					pointSegmentDist(x1, z1))
			end
			if segDist > clearance then continue end
			local terrainY, terrainLabel = terrainAt(
				(x0 + x1) / 2, (z0 + z1) / 2)
			if terrainY == nil then continue end
			-- Lewati interval solving bila batas endpoint
			-- sudah menentukan hasil.
			if terrainLabel ~= "Water" then
				local loThreshold = mode == "jump"
					and (feetA + JUMP_UP)
					or (math.min(feetA, feetB) + STEP_UP)
				local hiThreshold = mode == "jump"
					and (feetA + JUMP_UP)
					or (math.max(feetA, feetB) + STEP_UP)
				if terrainY <= loThreshold then continue end
				if terrainY > hiThreshold then
					return false
				end
			elseif mode == "walk" and params ~= nil
				and forbiddenCost(params, "Water")
				and math.min(feetA, feetB) > terrainY + 0.05 then
				continue
			end
			-- Interval t kontak capsule-kolom aktual
			-- (rounded rect): biseksi jarak titik segmen
			-- ke rect, bukan interval kotak diperluas.
			local function distAt(t)
				return pointRectDist(
					ax + (bx - ax) * t, az + (bz - az) * t,
					x0, x1, z0, z1)
			end
			local loT, hiT = 0, 1
			for _ = 1, 40 do
				local m1 = loT + (hiT - loT) / 3
				local m2 = hiT - (hiT - loT) / 3
				if distAt(m1) < distAt(m2) then
					hiT = m2
				else
					loT = m1
				end
			end
			local tMin = (loT + hiT) / 2
			local t0, t1 = 0, 1
			if distAt(0) > clearance then
				local a, b = 0, tMin
				for _ = 1, 40 do
					local m = (a + b) / 2
					if distAt(m) <= clearance then
						b = m
					else
						a = m
					end
				end
				t0 = b
			end
			if distAt(1) > clearance then
				local a, b = tMin, 1
				for _ = 1, 40 do
					local m = (a + b) / 2
					if distAt(m) <= clearance then
						a = m
					else
						b = m
					end
				end
				t1 = a
			end
			local feet0 = feetA + (feetB - feetA) * t0
			local feet1 = feetA + (feetB - feetA) * t1
			local minFeet = math.min(feet0, feet1)
			if terrainLabel == "Water" then
				if mode == "walk" and params ~= nil
					and forbiddenCost(params, "Water")
					and minFeet <= terrainY + 0.05 then
					return false
				end
			else
				-- Jump diukur dari kaki takeoff (feetA),
				-- bukan endpoint tertinggi.
				local threshold = mode == "jump"
					and (feetA + JUMP_UP)
					or (minFeet + STEP_UP)
				if terrainY > threshold then
					return false
				end
			end
		end
	end
	return true
end

-- Tinggi terrain solid maksimum sepanjang subsegmen
-- (untuk headroom di atas step terrain).
local function terrainMaxHeight(ax, az, bx, bz, t0, t1)
	if type(BUNDLE.terrainProxy) ~= "table" then
		return nil
	end
	local sx, sz = ax + (bx - ax) * t0, az + (bz - az) * t0
	local ex, ez = ax + (bx - ax) * t1, az + (bz - az) * t1
	local points = terrainBreakpoints(sx, sz, ex, ez)
	if points == nil then return nil end
	local best = nil
	for i = 1, #points - 1 do
		local t = (points[i] + points[i + 1]) / 2
		local y, label = terrainAt(
			sx + (ex - sx) * t, sz + (ez - sz) * t)
		if y ~= nil and label ~= "Water" then
			best = best == nil and y or math.max(best, y)
		end
	end
	return best
end

-- Potong interval t ke bagian tempat |support - kaki(t)|
-- <= STEP_UP (bukan kredit interval penuh dari midpoint).
local function clipSupportInterval(t0, t1, supportY,
	feetA, feetB)
	local d = feetB - feetA
	if d == 0 then
		if math.abs(supportY - feetA) <= STEP_UP then
			return t0, t1
		end
		return nil
	end
	local ta = (supportY - STEP_UP - feetA) / d
	local tb = (supportY + STEP_UP - feetA) / d
	if ta > tb then ta, tb = tb, ta end
	local lo, hi = math.max(t0, ta), math.min(t1, tb)
	if lo > hi then return nil end
	return lo, hi
end

-- Bangun grid: bounds dunia dipotong start/finish +/-256,
-- sel diperbesar bila melebihi cap (resolusi turun jujur,
-- bukan gagal diam). Bucket spasial 16 stud untuk query box.
-- Support kontinu sepanjang segmen: gabungan interval
-- t tempat box/terrain menopang, harus menutup [0,1].
-- Sampling titik saja melewatkan jurang sempit.
local function supportCovered(near, ax, az, bx, bz, feetA, feetB, params)
	local intervals = {}
	for _, box in near do
		if box.passThrough then continue end
		local t0, t1, hit = 0, 1, true
		local dx, dz = bx - ax, bz - az
		if dx == 0 then
			if ax < box.minx or ax > box.maxx then hit = false end
		else
			local ta, tb = (box.minx - ax) / dx,
				(box.maxx - ax) / dx
			if ta > tb then ta, tb = tb, ta end
			t0, t1 = math.max(t0, ta), math.min(t1, tb)
		end
		if hit then
			if dz == 0 then
				if az < box.minz or az > box.maxz then
					hit = false
				end
			else
				local ta, tb = (box.minz - az) / dz,
					(box.maxz - az) / dz
				if ta > tb then ta, tb = tb, ta end
				t0, t1 = math.max(t0, ta), math.min(t1, tb)
			end
		end
		if hit and t0 <= t1 then
			local c0, c1 = clipSupportInterval(
				t0, t1, box.maxy, feetA, feetB)
			if c0 ~= nil then
				table.insert(intervals, { c0, c1 })
			end
		end
	end
	-- Terrain heightfield: interval kolom eksak di garis
	-- tengah (support + Water terlarang) dan obstacle
	-- solid dalam footprint agen.
	if type(BUNDLE.terrainProxy) ~= "table" then
		table.sort(intervals, function(a, b) return a[1] < b[1] end)
		local coveredOnly = 0
		for _, interval in intervals do
			if interval[1] > coveredOnly + 1e-6 then
				return false
			end
			coveredOnly = math.max(coveredOnly, interval[2])
		end
		return coveredOnly >= 1 - 1e-6
	end
	if not terrainClear(ax, az, bx, bz, feetA, feetB,
		params, "walk") then
		return false
	end
	local points = terrainBreakpoints(ax, az, bx, bz)
	if points == nil then return false end
	for i = 1, #points - 1 do
		local t = (points[i] + points[i + 1]) / 2
		local terrainY, terrainLabel = terrainAt(
			ax + (bx - ax) * t, az + (bz - az) * t)
		local feet0 = feetA + (feetB - feetA) * points[i]
		local feet1 = feetA + (feetB - feetA) * points[i + 1]
		if terrainY ~= nil and terrainLabel == "Water"
			and params ~= nil
			and forbiddenCost(params, "Water")
			and math.min(feet0, feet1) <= terrainY + 0.05 then
			return false
		end
		if terrainY ~= nil then
			local c0, c1 = clipSupportInterval(
				points[i], points[i + 1], terrainY, feetA, feetB)
			if c0 ~= nil then
				table.insert(intervals, { c0, c1 })
			end
		end
	end
	table.sort(intervals, function(a, b) return a[1] < b[1] end)
	local covered = 0
	for _, interval in intervals do
		if interval[1] > covered + 1e-6 then return false end
		covered = math.max(covered, interval[2])
	end
	return covered >= 1 - 1e-6
end

local function buildGrid(params, start, finish, boxes)
	local minx = math.min(start.x, finish.x) - 256
	local maxx = math.max(start.x, finish.x) + 256
	local minz = math.min(start.z, finish.z) - 256
	local maxz = math.max(start.z, finish.z) + 256
	local worldMinx, worldMaxx = math.huge, -math.huge
	local worldMinz, worldMaxz = math.huge, -math.huge
	for _, box in boxes do
		worldMinx = math.min(worldMinx, box.minx)
		worldMaxx = math.max(worldMaxx, box.maxx)
		worldMinz = math.min(worldMinz, box.minz)
		worldMaxz = math.max(worldMaxz, box.maxz)
	end
	local terrain = BUNDLE.terrainProxy
	if type(terrain) == "table"
		and type(terrain.bounds) == "table"
		and type(terrain.bounds.min) == "table"
		and type(terrain.bounds.max) == "table" then
		worldMinx = math.min(worldMinx, terrain.bounds.min[1])
		worldMaxx = math.max(worldMaxx, terrain.bounds.max[1])
		worldMinz = math.min(worldMinz, terrain.bounds.min[3])
		worldMaxz = math.max(worldMaxz, terrain.bounds.max[3])
	end
	if worldMinx == math.huge then
		worldMinx, worldMaxx = minx, maxx
		worldMinz, worldMaxz = minz, maxz
	end
	minx = math.max(minx, worldMinx - 8)
	maxx = math.min(maxx, worldMaxx + 8)
	minz = math.max(minz, worldMinz - 8)
	maxz = math.min(maxz, worldMaxz + 8)
	minx = math.min(minx, start.x, finish.x)
	maxx = math.max(maxx, start.x, finish.x)
	minz = math.min(minz, start.z, finish.z)
	maxz = math.max(maxz, start.z, finish.z)
	local cell = math.clamp(params.radius, 1, 4)
	local nx = math.floor((maxx - minx) / cell) + 1
	local nz = math.floor((maxz - minz) / cell) + 1
	if nx > MAX_CELLS or nz > MAX_CELLS then
		cell = math.max(cell,
			(maxx - minx) / (MAX_CELLS - 1),
			(maxz - minz) / (MAX_CELLS - 1))
		nx = math.floor((maxx - minx) / cell) + 1
		nz = math.floor((maxz - minz) / cell) + 1
	end
	local buckets = {}
	local bucketSize = 16
	local bucketEntries = 0
	for _, box in boxes do
		-- Potong terhadap domain query: box di luar domain
		-- tidak relevan, box raksasa tidak meledakkan bucket.
		local clipMinx = math.max(box.minx, minx - 16)
		local clipMaxx = math.min(box.maxx, maxx + 16)
		local clipMinz = math.max(box.minz, minz - 16)
		local clipMaxz = math.min(box.maxz, maxz + 16)
		if clipMinx > clipMaxx or clipMinz > clipMaxz then
			continue
		end
		local bx0 = math.floor(clipMinx / bucketSize)
		local bx1 = math.floor(clipMaxx / bucketSize)
		local bz0 = math.floor(clipMinz / bucketSize)
		local bz1 = math.floor(clipMaxz / bucketSize)
		local span = (bx1 - bx0 + 1) * (bz1 - bz0 + 1)
		if span > 256 then
			local wide = buckets.wide
			if wide == nil then
				wide = {}
				buckets.wide = wide
			end
			table.insert(wide, box)
		else
			bucketEntries += span
			if bucketEntries > 262144 then return nil end
			for bx = bx0, bx1 do
				for bz = bz0, bz1 do
					local key = bx .. ":" .. bz
					local list = buckets[key]
					if list == nil then
						list = {}
						buckets[key] = list
					end
					table.insert(list, box)
				end
			end
		end
	end
	local function boxesNear(x, z, radius)
		local out, seen = {}, {}
		local bx0 = math.floor((x - radius) / bucketSize)
		local bx1 = math.floor((x + radius) / bucketSize)
		local bz0 = math.floor((z - radius) / bucketSize)
		local bz1 = math.floor((z + radius) / bucketSize)
		for bx = bx0, bx1 do
			for bz = bz0, bz1 do
				local list = buckets[bx .. ":" .. bz]
				if list ~= nil then
					for _, box in list do
						if not seen[box] then
							seen[box] = true
							table.insert(out, box)
						end
					end
				end
			end
		end
		if buckets.wide ~= nil then
			for _, box in buckets.wide do
				if not seen[box] then
					seen[box] = true
					table.insert(out, box)
				end
			end
		end
		return out
	end
	local grid = {
		minx = minx, minz = minz, cell = cell, nx = nx, nz = nz,
		walkable = {}, supportY = {}, label = {}, cost = {},
		supportBox = {}, costBoxes = {}, edgeBlocked = {},
		edgeBlockedRev = {},
		edgeCostExtra = {}, edgeCostExtraRev = {},
		boxes = boxes,
		boxesNear = boxesNear, agentHeight = params.height,
		clearance = math.max(params.radius - 0.0001, 0),
	}
	local nearVisits = 0
	local candidateWork = 0
	local clearance = math.max(params.radius - 0.0001, 0)
	for gz = 0, nz - 1 do
		for gx = 0, nx - 1 do
			local x = minx + gx * cell
			local z = minz + gz * cell
			local index = gz * nx + gx + 1
			local near = boxesNear(x, z, clearance + cell)
			nearVisits += #near
			if nearVisits > 3000000 then return nil end
			-- Kandidat support: permukaan atas box non-passThrough
			-- yang memuat pusat sel + terrain. Urut tertinggi,
			-- tie id terkecil (deterministik).
			local candidates = {}
			for _, box in near do
				if not box.passThrough
					and x >= box.minx and x <= box.maxx
					and z >= box.minz and z <= box.maxz then
					table.insert(candidates, {
						y = box.maxy, label = box.label,
						box = box, id = box.id,
					})
				end
			end
			local terrainY, terrainLabel = terrainAt(x, z)
			if terrainY ~= nil then
				table.insert(candidates, {
					y = terrainY, label = terrainLabel,
					box = nil, id = "",
				})
			end
			table.sort(candidates, function(a, b)
				if a.y ~= b.y then return a.y > b.y end
				return a.id < b.id
			end)
			for _, candidate in candidates do
				local topY = candidate.y
				-- Pose tertanam terrain solid / di bawah Water
				-- terlarang bukan support valid.
				local blocked = candidate.box ~= nil
					and terrainY ~= nil
					and ((terrainLabel ~= "Water"
						and terrainY > topY + STEP_UP)
						or (terrainLabel == "Water"
							and forbiddenCost(params, "Water")
							and topY < terrainY - 0.05))
				local label = candidate.label or ""
				local multiplier = clampCost(costOf(params, label))
				local contributors = {}
				if candidate.box ~= nil and label ~= "" then
					contributors[candidate.box.id] = true
				end
				for _, box in near do
					-- Budget loop dalam kandidat x box: platform
					-- bertumpuk tidak boleh menggantung ComputeAsync
					-- di bawah semua cap (review Sol slice21 P1).
					candidateWork += 1
					if candidateWork > 3000000 then
						return nil
					end
					if box == candidate.box then continue end
					local insideX = x >= box.minx - clearance
						and x <= box.maxx + clearance
					local insideZ = z >= box.minz - clearance
						and z <= box.maxz + clearance
					if not (insideX and insideZ) then continue end
					if box.passThrough then
						-- Region biaya tembus: label berlaku
						-- bila volume-nya menyentuh badan agen.
						-- Pengecualian forbidden PassThrough
						-- (center-footprint): hanya pusat sel
						-- di dalam XZ mentah + overlap vertikal
						-- yang terlarang; pusat di luar XZ
						-- mentah dalam radius tetap walkable.
						if box.label ~= ""
							and box.maxy > topY
							and box.miny < topY + params.height
							and (not forbiddenPassThrough(
									params, box)
								or (x >= box.minx
									and x <= box.maxx
									and z >= box.minz
									and z <= box.maxz)) then
							multiplier = mulCost(multiplier,
								costOf(params, box.label))
							contributors[box.id] = true
							if label == "" then label = box.label end
						end
						continue
					end
					-- Strip berlabel tipis tepat di atas support
					-- (mis. lumpur 0.2 stud): biayanya berlaku,
					-- math.huge = terlarang, bukan fallback
					-- ke lantai bawah tanpa label.
					if box.label ~= ""
						and x >= box.minx and x <= box.maxx
						and z >= box.minz and z <= box.maxz
						and box.maxy > topY
						and box.maxy <= topY + STEP_UP then
						local stripCost = costOf(params, box.label)
						if stripCost == math.huge then
							blocked = true
							break
						end
						multiplier = mulCost(multiplier, stripCost)
						contributors[box.id] = true
						if label == "" then label = box.label end
						continue
					end
					-- Obstacle: volume di atas support dalam
					-- tinggi agen + clearance radius. Box yang
					-- puncaknya dalam STEP_UP dari support
					-- adalah anak tangga/region tipis, bukan
					-- dinding: tidak memblokir sel tetangga.
					if box.maxy > topY + STEP_UP
						and box.miny < topY + params.height - 0.05 then
						blocked = true
						break
					end
				end
				if not blocked and multiplier ~= math.huge then
					grid.walkable[index] = true
					grid.supportY[index] = topY
					grid.label[index] = label
					grid.cost[index] = math.max(multiplier, 0.01)
					grid.supportBox[index] = candidate.box
					grid.costBoxes[index] = contributors
					break
				end
			end
		end
	end
	-- Edge anti dinding tipis di antara pusat sel: segmen
	-- transisi diuji terhadap box diperluas clearance.
	-- Tanpa ini dinding 0.2 stud di antara dua pusat sel
	-- lolos (review Sol slice21 P1).
	local dirs = { { 1, 0 }, { 0, 1 }, { 1, 1 }, { 1, -1 } }
	local edgeChecks = 0
	local edgeIterations = 0
	local edgeBudget = { remaining = 6000000 }
	for _, box in boxes do
		local boxCost = costOf(params, box.label)
		if box.passThrough
			and not forbiddenCost(params, box.label)
			and (box.label == "" or boxCost == 1) then
			continue
		end
		local gx0 = math.max(0, math.floor(
			(box.minx - clearance - cell - minx) / cell))
		local gx1 = math.min(nx - 1, math.ceil(
			(box.maxx + clearance + cell - minx) / cell))
		local gz0 = math.max(0, math.floor(
			(box.minz - clearance - cell - minz) / cell))
		local gz1 = math.min(nz - 1, math.ceil(
			(box.maxz + clearance + cell - minz) / cell))
		for gz = gz0, gz1 do
			for gx = gx0, gx1 do
				local index = gz * nx + gx + 1
				local ax, az = minx + gx * cell, minz + gz * cell
				for dirIndex, dir in dirs do
					edgeIterations += 1
					if edgeIterations > 6000000 then
						return nil
					end
					if not grid.walkable[index] then continue end
					local hx, hz = gx + dir[1], gz + dir[2]
					if hx < 0 or hz < 0 or hx >= nx
						or hz >= nz then
						continue
					end
					local other = hz * nx + hx + 1
					if not grid.walkable[other] then continue end
					local isSupportBox =
						box == grid.supportBox[index]
						or box == grid.supportBox[other]
					edgeChecks += 1
					if edgeChecks > 2000000 then return nil end
					local syA, syB = grid.supportY[index],
						grid.supportY[other]
					local bx2, bz2 = minx + hx * cell,
						minz + hz * cell
					-- Forbidden PassThrough: interval XZ
					-- mentah pusat agen (clearance 0);
					-- obstacle fisik: diperluas radius.
					local t0, t1 = segmentInterval(
						box, ax, az, bx2, bz2,
						boxClearance(params, box, clearance))
					if t0 == nil then continue end
					if isSupportBox
						and box.maxy <= math.min(syA, syB) + 0.05 then
						continue
					end
					-- Strip berlabel finite di antara pusat sel:
					-- biaya edge menurut fraksi segmen di dalam
					-- footprint mentah, supaya tidak gratis
					-- dilewati (review Sol slice21 round5).
					local inA = grid.costBoxes[index] ~= nil
						and grid.costBoxes[index][box.id] == true
					local inB = grid.costBoxes[other] ~= nil
						and grid.costBoxes[other][box.id] == true
					local costFactor = (inA and inB) and 0 or 1
					if box.label ~= ""
						and boxCost ~= 1
						and not forbiddenCost(params, box.label)
						and costFactor > 0
						and box.maxy > math.min(syA, syB)
						and box.miny < math.max(syA, syB)
							+ params.height - 0.05
						and (box.passThrough
							or box.maxy
								<= math.min(syA, syB) + STEP_UP) then
						local r0, r1 = segmentInterval(
							box, ax, az, bx2, bz2, 0)
						-- Potong ke interval overlap vertikal
						-- badan aktual: volume terkubur di
						-- bawah kaki tidak dikenai biaya.
						if r0 ~= nil and syB ~= syA then
							local d = syB - syA
							local va = (box.maxy - syA) / d
							local vb = (box.miny - params.height
								- syA) / d
							if d > 0 then
								r1 = math.min(r1, va)
								r0 = math.max(r0, vb)
							else
								r0 = math.max(r0, va)
								r1 = math.min(r1, vb)
							end
						end
						if r0 ~= nil and r1 > r0 then
							local edgeDist = cell * math.sqrt(
								dir[1] ^ 2 + dir[2] ^ 2)
							local extra = edgeDist * (r1 - r0)
								* (clampCost(boxCost) - 1)
								* costFactor
							extra = math.clamp(extra, -edgeDist, 1e15)
							local key = index * 4 + dirIndex
							grid.edgeCostExtra[key] =
								(grid.edgeCostExtra[key] or 0) + extra
							grid.edgeCostExtraRev[key] =
								(grid.edgeCostExtraRev[key] or 0) + extra
						end
					end
					if box.passThrough
						and not forbiddenCost(params, box.label) then
						continue
					end
					if isSupportBox then
						local nearHead = boxesNear((ax + bx2) / 2,
							(az + bz2) / 2,
							cell + clearance + 2)
						edgeBudget.remaining -= #nearHead
						if edgeBudget.remaining < 0 then
							return nil
						end
						local headBlocked, exhausted =
							stepHeadroomBlocked(nearHead,
								box, ax, az, bx2, bz2, params,
								edgeBudget, syA, syB)
						if exhausted then return nil end
						if headBlocked then
							grid.edgeBlocked[index * 4 + dirIndex] =
								true
							grid.edgeBlockedRev[index * 4 + dirIndex] =
								true
						end
						continue
					end
					-- Forbidden PassThrough (center-
					-- footprint): hanya pusat yang
					-- menyeberangi XZ mentah volume yang
					-- terlarang; non-cross dalam radius
					-- tetap boleh. Cek vertikal "di bawah
					-- kaki"/ceiling di elseif memakai
					-- interval t mentah yang sama, jadi
					-- lereng dinilai dari kaki sepanjang
					-- penyeberangan XZ mentah saja
					-- (review Dot PR#88 P2-1).
					local forbiddenStrip =
						forbiddenCost(params, box.label)
						and box.maxy > math.min(syA, syB)
					if box.maxy <= math.min(syA, syB) + STEP_UP
						and not forbiddenStrip then
						-- Step tipis tanpa headroom di atasnya
						-- tetap dinding (slab + ceiling). Box
						-- di bawah level kaki (lantai bawah
						-- platform) bukan step yang diinjak.
						if box.maxy <= math.min(syA, syB) + 0.05 then
							continue
						end
						local nearHead = boxesNear((ax + bx2) / 2,
							(az + bz2) / 2,
							cell + clearance + 2)
						edgeBudget.remaining -= #nearHead
						if edgeBudget.remaining < 0 then
							return nil
						end
						local headBlocked, exhausted =
							stepHeadroomBlocked(nearHead,
								box, ax, az, bx2, bz2, params,
								edgeBudget, syA, syB)
						if exhausted then return nil end
						if not headBlocked then continue end
					elseif box.maxy <= math.min(
						syA + (syB - syA) * t0,
						syA + (syB - syA) * t1) then
						-- Volume terlarang sepenuhnya di bawah
						-- kaki sepanjang overlap: bukan obstacle.
						continue
					elseif box.miny >= math.max(
						syA + (syB - syA) * t0,
						syA + (syB - syA) * t1,
						terrainMaxHeight(ax, az, bx2, bz2,
							t0, t1) or -math.huge)
						+ params.height - 0.05 then
						-- Ceiling hanya di atas interval overlap:
						-- edge naik yang overlap di bagian rendah
						-- tidak terblokir kepala endpoint tinggi.
						continue
					end
					grid.edgeBlocked[index * 4 + dirIndex] = true
					grid.edgeBlockedRev[index * 4 + dirIndex] = true
				end
			end
		end
	end
	-- Kontinuitas support antar sel Walk: dua pusat walkable
	-- tidak menjamin lantai di antaranya (sel besar, jurang
	-- sempit). Sampel support di sepanjang edge datar.
	local supportChecks = 0
	for gz = 0, nz - 1 do
		for gx = 0, nx - 1 do
			local index = gz * nx + gx + 1
			if not grid.walkable[index] then continue end
			local ax, az = minx + gx * cell, minz + gz * cell
			for dirIndex, dir in dirs do
				local hx, hz = gx + dir[1], gz + dir[2]
				if hx < 0 or hz < 0 or hx >= nx or hz >= nz then
					continue
				end
				local other = hz * nx + hx + 1
				if not grid.walkable[other] then continue end
				local dy = grid.supportY[other]
					- grid.supportY[index]
				local bx2, bz2 = minx + hx * cell,
					minz + hz * cell
				local near = boxesNear((ax + bx2) / 2,
					(az + bz2) / 2, cell)
				supportChecks += #near
				if supportChecks > 3000000 then return nil end
				if not supportCovered(near, ax, az, bx2, bz2,
					grid.supportY[index], grid.supportY[other],
					params) then
					-- Naik >STEP = Jump (boleh jurang);
					-- turun/datar = Walk wajib support.
					if dy <= STEP_UP then
						grid.edgeBlocked[index * 4 + dirIndex] = true
					end
					if -dy <= STEP_UP then
						grid.edgeBlockedRev[index * 4 + dirIndex] = true
					end
				end
			end
		end
	end
	return grid
end

local function edgeBlockedBetween(grid, from, dx, dz)
	local dirIndex, base, reverse = nil, from, false
	if dx == 1 and dz == 0 then dirIndex = 1
	elseif dx == 0 and dz == 1 then dirIndex = 2
	elseif dx == 1 and dz == 1 then dirIndex = 3
	elseif dx == 1 and dz == -1 then dirIndex = 4
	elseif dx == -1 and dz == 0 then
		dirIndex, base, reverse = 1, from - 1, true
	elseif dx == 0 and dz == -1 then
		dirIndex, base, reverse = 2, from - grid.nx, true
	elseif dx == -1 and dz == -1 then
		dirIndex, base, reverse = 3, from - grid.nx - 1, true
	elseif dx == -1 and dz == 1 then
		dirIndex, base, reverse = 4, from + grid.nx - 1, true
	end
	if dirIndex == nil then return false end
	local set = reverse and grid.edgeBlockedRev or grid.edgeBlocked
	return set[base * 4 + dirIndex] == true
end

local function edgeCostExtraBetween(grid, from, dx, dz)
	local dirIndex, base, reverse = nil, from, false
	if dx == 1 and dz == 0 then dirIndex = 1
	elseif dx == 0 and dz == 1 then dirIndex = 2
	elseif dx == 1 and dz == 1 then dirIndex = 3
	elseif dx == 1 and dz == -1 then dirIndex = 4
	elseif dx == -1 and dz == 0 then
		dirIndex, base, reverse = 1, from - 1, true
	elseif dx == 0 and dz == -1 then
		dirIndex, base, reverse = 2, from - grid.nx, true
	elseif dx == -1 and dz == -1 then
		dirIndex, base, reverse = 3, from - grid.nx - 1, true
	elseif dx == -1 and dz == 1 then
		dirIndex, base, reverse = 4, from + grid.nx - 1, true
	end
	if dirIndex == nil then return 0 end
	local set = reverse and grid.edgeCostExtraRev
		or grid.edgeCostExtra
	return set[base * 4 + dirIndex] or 0
end

local function cellCenter(grid, index)
	local gx = (index - 1) % grid.nx
	local gz = math.floor((index - 1) / grid.nx)
	return grid.minx + gx * grid.cell,
		grid.minz + gz * grid.cell, gx, gz
end

-- Snap titik ke sel walkable terdekat (skor deterministik,
-- penalti selisih tinggi support vs kaki titik). Validator
-- opsional menolak sel yang segmen konektornya menyeberangi
-- dinding/jurang; kandidat berikutnya dicoba (maks 64).
local function snapCell(grid, point, params, validate)
	local feetY = point.y - params.height / 2
	local candidates = {}
	local maxRing = math.ceil(16 / grid.cell)
	local cgx = math.clamp(
		math.floor((point.x - grid.minx) / grid.cell + 0.5),
		0, grid.nx - 1)
	local cgz = math.clamp(
		math.floor((point.z - grid.minz) / grid.cell + 0.5),
		0, grid.nz - 1)
	for gz = cgz - maxRing, cgz + maxRing do
		for gx = cgx - maxRing, cgx + maxRing do
			if gx < 0 or gz < 0 or gx >= grid.nx
				or gz >= grid.nz then
				continue
			end
			local index = gz * grid.nx + gx + 1
			if not grid.walkable[index] then continue end
			local dy = math.abs(grid.supportY[index] - feetY)
			if dy > math.max(params.height, JUMP_UP) + 4 then
				continue
			end
			local x, z = cellCenter(grid, index)
			local score = (x - point.x) ^ 2
				+ (z - point.z) ^ 2 + dy * dy * 4
			table.insert(candidates,
				{ index = index, score = score })
		end
	end
	table.sort(candidates, function(a, b)
		if a.score ~= b.score then return a.score < b.score end
		return a.index < b.index
	end)
	if validate == nil then
		return candidates[1] and candidates[1].index or nil
	end
	for i = 1, math.min(#candidates, 64) do
		local index = candidates[i].index
		local x, z = cellCenter(grid, index)
		if validate(index, x, z, grid.supportY[index]) then
			return index
		end
	end
	return nil
end

-- Occupancy titik: obstacle fisik memakai footprint
-- badan agen (XZ diperluas clearance radius), tetapi
-- volume forbidden PassThrough (Costs = math.huge)
-- memakai center-footprint: hanya titik pusat di
-- dalam XZ mentah + overlap vertikal yang menutup
-- titik; pusat di luar XZ mentah dalam radius tetap
-- kosong (review Dot PR#88 P2-1). Berlaku untuk
-- start/finish dan waypoint Blocked.
local function pointInsideObstacle(boxes, point, params)
	local feetY = point.y - params.height / 2
	local clearance = math.max(params.radius - 0.0001, 0)
	for _, box in boxes do
		local expand = boxClearance(params, box, clearance)
		if point.x < box.minx - expand
			or point.x > box.maxx + expand
			or point.z < box.minz - expand
			or point.z > box.maxz + expand then
			continue
		end
		if box.passThrough then
			if forbiddenCost(params, box.label)
				and box.maxy > feetY
				and box.miny < feetY + params.height - 0.05 then
				return true
			end
		elseif box.maxy > feetY + STEP_UP
			and box.miny < feetY + params.height - 0.1 then
			return true
		end
	end
	return false
end

local function transitionOk(params, fromY, toY)
	local dy = toY - fromY
	if dy <= STEP_UP then
		return dy >= -MAX_DROP, false
	end
	local limit = params.canClimb and CLIMB_UP
		or (params.canJump and JUMP_UP or STEP_UP)
	return dy <= limit, dy <= limit
end

local segmentClear -- forward: definisi sesudah getWaypoints

-- A* deterministik: heap biner, tie (f, h, index).
local function search(grid, params, startIndex, goalIndex, links)
	local total = grid.nx * grid.nz
	local gScore, cameFrom, cameAction, cameLabel, cameLink =
		{}, {}, {}, {}, {}
	local closed = {}
	local heap = {}
	-- Heuristik diskala biaya sel minimum supaya tetap
	-- admissible saat Costs < 1 (jalur label murah).
	local minCost = 1
	for _, cost in grid.cost do
		if cost < minCost then minCost = cost end
	end
	for _, cost in params.costs do
		if cost == 0 then
			minCost = 0
		elseif cost < minCost then
			minCost = cost
		end
	end
	local function heuristic(index)
		local x, z = cellCenter(grid, index)
		local gx, gz = cellCenter(grid, goalIndex)
		return math.sqrt((x - gx) ^ 2 + (z - gz) ^ 2) * minCost
	end
	local function heapPush(entry)
		table.insert(heap, entry)
		local i = #heap
		while i > 1 do
			local parent = math.floor(i / 2)
			local a, b = heap[i], heap[parent]
			if a.f < b.f or (a.f == b.f and (a.h < b.h
				or (a.h == b.h and a.index < b.index))) then
				heap[i], heap[parent] = b, a
				i = parent
			else
				break
			end
		end
	end
	local function heapPop()
		local top = heap[1]
		local last = table.remove(heap)
		if #heap > 0 then
			heap[1] = last
			local i = 1
			while true do
				local left, right = i * 2, i * 2 + 1
				local smallest = i
				for _, child in { left, right } do
					if child <= #heap then
						local a, b = heap[child], heap[smallest]
						if a.f < b.f or (a.f == b.f and (a.h < b.h
							or (a.h == b.h
								and a.index < b.index))) then
							smallest = child
						end
					end
				end
				if smallest == i then break end
				heap[i], heap[smallest] = heap[smallest], heap[i]
				i = smallest
			end
		end
		return top
	end
	-- Edge link per sel asal. Snap 256 link x 64 kandidat
	-- berbagi budget kerja: habis = NoPath tertutup,
	-- bukan stall ComputeAsync (Sol round6 P1).
	local linkEdges = {}
	local linkBudget = { remaining = 8000000 }
	local linkExhausted = false
	local function linkSnap(point)
		return snapCell(grid, point, params,
			function(_, x, z, supportY)
				if linkExhausted then return false end
				local target = {
					x = x, z = z,
					y = supportY + params.height / 2,
				}
				local dist = math.sqrt(
					(target.x - point.x) ^ 2
					+ (target.z - point.z) ^ 2)
				local near = grid.boxesNear(
					(point.x + target.x) / 2,
					(point.z + target.z) / 2,
					dist / 2 + params.radius + 2)
				linkBudget.remaining -= #near + 1024
				if linkBudget.remaining < 0 then
					linkExhausted = true
					return false
				end
				local clear = segmentClear(near,
					point, target, params, false, "walk",
					{}, linkBudget)
				if clear == nil then
					linkExhausted = true
					return false
				end
				return clear
			end)
	end
	for _, link in links do
		local aIndex = linkSnap(link.a)
		local bIndex = linkSnap(link.b)
		if linkExhausted then return nil end
		if aIndex ~= nil and bIndex ~= nil
			and aIndex ~= bIndex then
			local ax, az = cellCenter(grid, aIndex)
			local bx, bz = cellCenter(grid, bIndex)
			-- Lantai biaya = jarak pusat sel snap supaya
			-- heuristik tetap admissible walau attachment
			-- fisik lebih dekat daripada sel hasil snap.
			local cost = math.max(math.sqrt(
				(link.a.x - link.b.x) ^ 2
				+ (link.a.y - link.b.y) ^ 2
				+ (link.a.z - link.b.z) ^ 2),
				math.sqrt((ax - bx) ^ 2 + (az - bz) ^ 2))
				* costOf(params, link.label)
			-- Finite besar tetap usable; hanya huge terlarang.
			if not forbiddenCost(params, link.label) then
				local connectorCost =
					math.sqrt((link.a.x - ax) ^ 2
						+ (link.a.z - az) ^ 2) * grid.cost[aIndex]
					+ math.sqrt((link.b.x - bx) ^ 2
						+ (link.b.z - bz) ^ 2) * grid.cost[bIndex]
				local edgeCost = math.max(
					math.min(cost, 1e15), 0.01) + connectorCost
				linkEdges[aIndex] = linkEdges[aIndex] or {}
				table.insert(linkEdges[aIndex], {
					to = bIndex, cost = edgeCost,
					label = link.label,
					fromPos = link.a, toPos = link.b,
				})
				if link.bidirectional then
					linkEdges[bIndex] = linkEdges[bIndex] or {}
					table.insert(linkEdges[bIndex], {
						to = aIndex, cost = edgeCost,
						label = link.label,
						fromPos = link.b, toPos = link.a,
					})
				end
			end
		end
	end
	gScore[startIndex] = 0
	local startH = heuristic(startIndex)
	heapPush({ index = startIndex, f = startH, h = startH })
	local function geoDist(index)
		local x, z = cellCenter(grid, index)
		local gx, gz = cellCenter(grid, goalIndex)
		return math.sqrt((x - gx) ^ 2 + (z - gz) ^ 2)
	end
	local bestIndex, bestDist = startIndex, geoDist(startIndex)
	local directions = {
		{ 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 },
		{ 1, 1 }, { 1, -1 }, { -1, 1 }, { -1, -1 },
	}
	while #heap > 0 do
		local current = heapPop()
		local index = current.index
		if closed[index] then continue end
		closed[index] = true
		if index == goalIndex then
			return index, cameFrom, cameAction, cameLabel, true,
				cameLink
		end
		local dist = geoDist(index)
		if dist < bestDist then
			bestDist, bestIndex = dist, index
		end
		local gx = (index - 1) % grid.nx
		local gz = math.floor((index - 1) / grid.nx)
		local fromY = grid.supportY[index]
		local function relax(toIndex, stepCost, action, label,
			linkInfo)
			if closed[toIndex] then return end
			local tentative = gScore[index] + stepCost
			if gScore[toIndex] == nil
				or tentative < gScore[toIndex] - 1e-9 then
				gScore[toIndex] = tentative
				cameFrom[toIndex] = index
				cameAction[toIndex] = action
				cameLabel[toIndex] = label
				cameLink[toIndex] = linkInfo
				local th = heuristic(toIndex)
				heapPush({
					index = toIndex, f = tentative + th, h = th,
				})
			end
		end
		for _, dir in directions do
			local tx, tz = gx + dir[1], gz + dir[2]
			if tx < 0 or tz < 0 or tx >= grid.nx
				or tz >= grid.nz then
				continue
			end
			local toIndex = tz * grid.nx + tx + 1
			if not grid.walkable[toIndex] then continue end
			if edgeBlockedBetween(grid, index, dir[1], dir[2]) then
				continue
			end
			local ok, isJump = transitionOk(
				params, fromY, grid.supportY[toIndex])
			if not ok then continue end
			if dir[1] ~= 0 and dir[2] ~= 0 then
				-- Anti potong sudut diagonal.
				local sideA = gz * grid.nx + tx + 1
				local sideB = tz * grid.nx + gx + 1
				if not grid.walkable[sideA]
					or not grid.walkable[sideB] then
					continue
				end
				local okA = transitionOk(
					params, fromY, grid.supportY[sideA])
				local okB = transitionOk(
					params, fromY, grid.supportY[sideB])
				if not okA or not okB then continue end
			end
			local dist = grid.cell
				* math.sqrt(dir[1] ^ 2 + dir[2] ^ 2)
			local dy = grid.supportY[toIndex] - fromY
			local stepCost = dist
				* math.min(grid.cost[index], grid.cost[toIndex])
				+ edgeCostExtraBetween(grid, index, dir[1], dir[2])
				+ (isJump and 4 or 0)
				+ (dy < -STEP_UP and math.min(-dy, 10) * 0.1 or 0)
			stepCost = math.max(stepCost, dist * minCost)
			relax(toIndex, stepCost,
				isJump and "Jump" or "Walk", grid.label[toIndex])
		end
		local edges = linkEdges[index]
		if edges ~= nil then
			for _, edge in edges do
				relax(edge.to, edge.cost, "Custom", edge.label, edge)
			end
		end
	end
	return bestIndex, cameFrom, cameAction, cameLabel, false,
		cameLink
end

-- Sel -> waypoint polos: sederhanakan LOS, hormati
-- WaypointSpacing, Jump/Custom/label tidak disederhanakan.
local function cellsToWaypoints(grid, params, cells,
	cameAction, cameLabel, start, finish, reached, cameLink)
	local points = {}
	for i, index in cells do
		local x, z = cellCenter(grid, index)
		local action = i == 1 and "Walk"
			or (cameAction[index] or "Walk")
		local label = i == 1 and (grid.label[index] or "")
			or (cameLabel[index] or grid.label[index] or "")
		local linkInfo = cameLink ~= nil and cameLink[index]
			or nil
		if action == "Custom" and linkInfo ~= nil then
			-- Konektor walk tervalidasi ke attachment asal,
			-- Custom mendarat di attachment tujuan, lalu
			-- waypoint sel tujuan sebagai konektor keluar.
			table.insert(points, {
				x = linkInfo.fromPos.x, y = linkInfo.fromPos.y,
				z = linkInfo.fromPos.z, action = "Walk",
				label = "", index = cells[i - 1] or index,
			})
			table.insert(points, {
				x = linkInfo.toPos.x, y = linkInfo.toPos.y,
				z = linkInfo.toPos.z, action = "Custom",
				label = label, index = index,
			})
		end
		table.insert(points, {
			x = x, y = grid.supportY[index] + params.height / 2,
			z = z,
			action = action == "Custom" and "Walk" or action,
			label = action == "Custom"
				and (grid.label[index] or "") or label,
			index = index,
		})
	end
	if #points == 0 then return points end
	-- Koordinat eksak hanya bila titiknya sendiri ber-support;
	-- snap tidak boleh memindahkan waypoint ke luar lantai.
	if start.supported then
		-- Pusat snap dipertahankan sebagai waypoint kedua:
		-- segmen keluaran exact->snap tervalidasi, bukan
		-- exact->sel berikutnya yang belum diuji.
		local snap = points[1]
		if math.abs(snap.x - start.x) > 0.01
			or math.abs(snap.z - start.z) > 0.01 then
			table.insert(points, 1, {
				x = start.x, y = snap.y, z = start.z,
				action = "Walk", label = snap.label,
				index = snap.index,
			})
		end
	end
	if reached and finish.supported then
		local snap = points[#points]
		if math.abs(snap.x - finish.x) > 0.01
			or math.abs(snap.z - finish.z) > 0.01 then
			table.insert(points, {
				x = finish.x, y = snap.y, z = finish.z,
				action = "Walk", label = snap.label,
				index = snap.index,
			})
		end
	end
	local losBudget = { remaining = 3000000 }
	local function losClear(a, b)
		local dist = math.sqrt((b.x - a.x) ^ 2 + (b.z - a.z) ^ 2)
		local midx, midz = (a.x + b.x) / 2, (a.z + b.z) / 2
		local near = grid.boxesNear(midx, midz,
			dist / 2 + grid.clearance + grid.cell)
		losBudget.remaining -= #near * 2
			+ math.ceil(dist / (grid.cell / 2))
		if losBudget.remaining < 0 then return false end
		if not supportCovered(near, a.x, a.z, b.x, b.z,
			a.y - params.height / 2,
			b.y - params.height / 2, params) then
			return false
		end
		-- Segmen vs box (dinding tipis di antara sampel sel).
		local feetA = a.y - params.height / 2
		local feetB = b.y - params.height / 2
		for _, box in near do
			-- Shortcut LOS tidak boleh memotong region/strip
			-- berlabel finite yang dihindari A* (biaya edge
			-- strip di antara pusat sel tidak gratis).
			local endpointInBox =
				grid.costBoxes[a.index] ~= nil
					and grid.costBoxes[a.index][box.id] == true
					and grid.costBoxes[b.index] ~= nil
					and grid.costBoxes[b.index][box.id] == true
			if box.label ~= ""
				and costOf(params, box.label) ~= 1
				and not forbiddenCost(params, box.label)
				and not endpointInBox
				and box.maxy > math.min(feetA, feetB)
				and box.miny < math.max(feetA, feetB)
					+ params.height - 0.05
				and (box.passThrough
					or box.maxy
						<= math.min(feetA, feetB) + STEP_UP) then
				local r0, r1 = segmentInterval(
					box, a.x, a.z, b.x, b.z, 0)
				if r0 ~= nil and feetB ~= feetA then
					local d = feetB - feetA
					local va = (box.maxy - feetA) / d
					local vb = (box.miny - params.height
						- feetA) / d
					if d > 0 then
						r1 = math.min(r1, va)
						r0 = math.max(r0, vb)
					else
						r0 = math.max(r0, va)
						r1 = math.min(r1, vb)
					end
				end
				if r0 ~= nil and r1 > r0 then
					return false
				end
			end
			if box.passThrough
				and not forbiddenCost(params, box.label) then
				continue
			end
			if box == grid.supportBox[a.index]
					or box == grid.supportBox[b.index] then
				if box.maxy > math.min(feetA, feetB) + 0.05 then
					local headBlocked, exhausted =
						stepHeadroomBlocked(near, box,
							a.x, a.z, b.x, b.z, params, losBudget,
							feetA, feetB)
					if exhausted or headBlocked then
						return false
					end
				end
				continue
			end
			local forbiddenStrip =
				forbiddenCost(params, box.label)
				and box.maxy > math.min(feetA, feetB)
			if box.miny >= math.max(feetA, feetB)
				+ params.height - 0.05 then
				continue
			end
			if box.maxy <= math.min(feetA, feetB) + STEP_UP
				and not forbiddenStrip then
				if box.maxy <= math.min(feetA, feetB) + 0.05 then
					continue
				end
				local headBlocked, exhausted =
					stepHeadroomBlocked(near, box,
						a.x, a.z, b.x, b.z, params, losBudget,
						feetA, feetB)
				if exhausted then return false end
				if not headBlocked then continue end
			end
			local expand = boxClearance(
				params, box, grid.clearance)
			local lox, hix = box.minx - expand,
				box.maxx + expand
			local loz, hiz = box.minz - expand,
				box.maxz + expand
			local t0, t1, hit = 0, 1, true
			local dx, dz = b.x - a.x, b.z - a.z
			if dx == 0 then
				if a.x < lox or a.x > hix then hit = false end
			else
				local ta, tb = (lox - a.x) / dx, (hix - a.x) / dx
				if ta > tb then ta, tb = tb, ta end
				t0, t1 = math.max(t0, ta), math.min(t1, tb)
			end
			if hit then
				if dz == 0 then
					if a.z < loz or a.z > hiz then hit = false end
				else
					local ta, tb = (loz - a.z) / dz,
						(hiz - a.z) / dz
					if ta > tb then ta, tb = tb, ta end
					t0, t1 = math.max(t0, ta), math.min(t1, tb)
				end
			end
			-- Interval t menentukan vertikal: obstacle
			-- fisik diperluas clearance radius,
			-- forbidden PassThrough memakai interval
			-- XZ mentah pusat agen (center-footprint)
			-- sehingga lereng dinilai hanya sepanjang
			-- penyeberangan mentah dan non-cross
			-- dalam radius tetap clear
			-- (review Dot PR#88 P2-1).
			if hit and t0 <= t1
				and box.maxy > math.min(
					feetA + (feetB - feetA) * t0,
					feetA + (feetB - feetA) * t1)
				and box.miny < math.max(
					feetA + (feetB - feetA) * t0,
					feetA + (feetB - feetA) * t1,
					terrainMaxHeight(a.x, a.z, b.x, b.z,
						t0, t1) or -math.huge)
					+ params.height - 0.05 then
				return false
			end
		end
		local steps = math.max(1,
			math.ceil(dist / (grid.cell / 2)))
		local prevY = nil
		for i = 0, steps do
			local t = i / steps
			local x = a.x + (b.x - a.x) * t
			local z = a.z + (b.z - a.z) * t
			local gx = math.clamp(math.floor(
				(x - grid.minx) / grid.cell + 0.5), 0, grid.nx - 1)
			local gz = math.clamp(math.floor(
				(z - grid.minz) / grid.cell + 0.5), 0, grid.nz - 1)
			local index = gz * grid.nx + gx + 1
			if not grid.walkable[index] then return false end
			local y = grid.supportY[index]
			if prevY ~= nil
				and math.abs(y - prevY) > STEP_UP then
				return false
			end
			if (grid.label[index] or "") ~= (a.label or "")
				and (grid.label[index] or "") ~= (b.label or "") then
				return false
			end
			prevY = y
		end
		return true
	end
	local simplified = { points[1] }
	local anchor = 1
	while anchor < #points do
		local nextPoint = points[anchor + 1]
		if nextPoint.action ~= "Walk"
			or (nextPoint.label or "")
				~= (points[anchor].label or "") then
			table.insert(simplified, nextPoint)
			anchor += 1
			continue
		end
		local furthest = anchor + 1
		for i = anchor + 2, math.min(#points, anchor + 33) do
			if points[i].action ~= "Walk" then break end
			if (points[i].label or "")
				~= (points[anchor].label or "") then
				break
			end
			if losClear(points[anchor], points[i]) then
				furthest = i
			else
				break
			end
		end
		table.insert(simplified, points[furthest])
		anchor = furthest
	end
	-- Resample jarak antar waypoint > WaypointSpacing.
	local spaced = { simplified[1] }
	for i = 2, #simplified do
		local a, b = simplified[i - 1], simplified[i]
		local dist = math.sqrt((b.x - a.x) ^ 2
			+ (b.y - a.y) ^ 2 + (b.z - a.z) ^ 2)
		-- Edge Jump/Custom adalah traversal utuh: jangan
		-- sisipkan waypoint Walk di udara/jurang.
		local segments = b.action ~= "Walk" and 1 or math.max(1,
			math.ceil(dist / params.spacing))
		for s = 1, segments - 1 do
			local t = s / segments
			local x = a.x + (b.x - a.x) * t
			local z = a.z + (b.z - a.z) * t
			local y = a.y + (b.y - a.y) * t
			-- Waypoint resample mengikuti profil support
			-- (crest terrain), bukan chord endpoint yang
			-- bisa berada di dalam ridge.
			local gx = math.clamp(math.floor(
				(x - grid.minx) / grid.cell + 0.5), 0, grid.nx - 1)
			local gz = math.clamp(math.floor(
				(z - grid.minz) / grid.cell + 0.5), 0, grid.nz - 1)
			local index = gz * grid.nx + gx + 1
			if grid.walkable[index]
				and math.abs(grid.supportY[index]
					- (y - params.height / 2)) <= STEP_UP then
				local raisedY = grid.supportY[index]
					+ params.height / 2
				-- Koreksi crest tidak boleh mengangkat
				-- waypoint ke dalam beam/ceiling.
				if not pointInsideObstacle(
					grid.boxesNear(x, z,
						grid.clearance + grid.cell),
					{ x = x, y = raisedY, z = z }, params) then
					y = raisedY
				end
			end
			table.insert(spaced, {
				x = x, y = y, z = z,
				action = "Walk", label = b.label,
			})
		end
		table.insert(spaced, b)
	end
	return spaced
end

local function parseParams(agentParams)
	local params = {
		radius = 2, height = 5, canJump = true,
		canClimb = false, spacing = 4, costs = {},
	}
	if agentParams == nil then return params end
	if type(agentParams) ~= "table"
		or typedData[agentParams] ~= nil
		or proxyToRecord[agentParams] ~= nil then
		error("PathfindingService:CreatePath: agentParameters "
			.. "harus tabel atau nil", 3)
	end
	local function numberField(key, field, minValue, maxValue)
		local value = agentParams[key]
		if value == nil then return end
		if not finite(value) or value <= 0 then
			error(`CreatePath: {key} harus angka finite > 0`, 3)
		end
		params[field] = math.clamp(value, minValue, maxValue)
	end
	numberField("AgentRadius", "radius", 0.1, 20)
	numberField("AgentHeight", "height", 0.1, 20)
	numberField("WaypointSpacing", "spacing", 0.5, 100)
	-- Baca sekali: __index tidak boleh mengganti nilai
	-- antara validasi dan assignment.
	local canJump = agentParams.AgentCanJump
	if canJump ~= nil and type(canJump) ~= "boolean" then
		error("CreatePath: AgentCanJump harus boolean", 3)
	end
	local canClimb = agentParams.AgentCanClimb
	if canClimb ~= nil and type(canClimb) ~= "boolean" then
		error("CreatePath: AgentCanClimb harus boolean", 3)
	end
	if canJump ~= nil then params.canJump = canJump end
	if canClimb ~= nil then params.canClimb = canClimb end
	local costs = agentParams.Costs
	if costs ~= nil then
		if type(costs) ~= "table" then
			error("CreatePath: Costs harus tabel label->angka", 3)
		end
		for label, cost in costs do
			if type(label) ~= "string"
				or type(cost) ~= "number" or cost ~= cost
				or cost < 0 then
				error("CreatePath: Costs harus label string "
					.. "-> angka >= 0 (math.huge = terlarang)", 3)
			end
			params.costs[label] = cost
		end
	end
	return params
end

function pathApi.createPath(agentParams)
	return makeTyped("Path", {
		params = parseParams(agentParams),
		status = enumItem("PathStatus", "NoPath"),
		waypoints = {},
		blocked = SignalClass.new(),
	})
end

function pathApi.getWaypoints(self)
	local data = typedData[self]
	if data == nil or data.kind ~= "Path" then
		error("Path:GetWaypoints: self harus Path", 2)
	end
	if data.destroyed then
		error("Path:GetWaypoints: Path sudah Destroy", 2)
	end
	local out = {}
	for _, point in data.waypoints do
		table.insert(out, makeTyped("PathWaypoint", {
			position = makeTyped("Vector3", {
				x = point.x, y = point.y, z = point.z }),
			action = enumItem(
				"PathWaypointAction", point.action),
			label = point.label or "",
		}))
	end
	return out
end

-- Segmen endpoint eksak <-> pusat sel snap: tidak boleh
-- menyeberangi dinding tipis / jurang.
segmentClear = function(boxes, a, b, params, requireSupport,
	terrainMode, state, budget)
	-- Resumable: state+budget dipakai Blocked supaya scan
	-- headroom padat bisa berhenti di tengah segmen dan
	-- lanjut tick berikutnya (return nil = belum selesai).
	state = state or {}
	local clearance = math.max(params.radius - 0.0001, 0)
	local feetA = a.y - params.height / 2
	local feetB = b.y - params.height / 2
	if not state.started then
		if budget ~= nil then
			budget.remaining -= #boxes
				+ (type(BUNDLE.terrainProxy) == "table"
					and 8192 or 0)
			if budget.remaining < 0 then return nil end
		end
		if requireSupport and not supportCovered(boxes,
			a.x, a.z, b.x, b.z, feetA, feetB, params) then
			return false
		end
		if terrainMode ~= nil and not terrainClear(
			a.x, a.z, b.x, b.z, feetA, feetB, params,
			terrainMode) then
			state.blockerTerrain = true
			return false
		end
		local minFeet = math.min(feetA, feetB)
		local overhead = {}
		for _, box in boxes do
			if (not box.passThrough
					or forbiddenCost(params, box.label))
				and box.miny > minFeet + 0.1
				and box.miny < minFeet + STEP_UP
					+ params.height then
				table.insert(overhead, box)
			end
		end
		state.started = true
		state.index = 1
		state.overhead = overhead
	end
	while state.index <= #boxes do
		local box = boxes[state.index]
		if state.headroomIndex == nil then
			if budget ~= nil then
				budget.remaining -= 1
				if budget.remaining < 0 then return nil end
			end
			local skip = false
			if box.passThrough
				and not forbiddenCost(params, box.label) then
				skip = true
			end
			-- Box support endpoint (platform pendaratan Jump)
			-- bukan dinding.
			local supportsA = a.x >= box.minx and a.x <= box.maxx
				and a.z >= box.minz and a.z <= box.maxz
				and math.abs(box.maxy - feetA) <= STEP_UP
			local supportsB = b.x >= box.minx and b.x <= box.maxx
				and b.z >= box.minz and b.z <= box.maxz
				and math.abs(box.maxy - feetB) <= STEP_UP
			if (supportsA or supportsB)
				and box.maxy <= math.min(feetA, feetB) + 0.05 then
				skip = true
			end
			local forbiddenStrip =
				forbiddenCost(params, box.label)
				and box.maxy > math.min(feetA, feetB)
			if box.miny >= math.max(feetA, feetB)
				+ params.height - 0.05 then
				skip = true
			end
			if not skip
				and box.maxy <= math.min(feetA, feetB) + STEP_UP
				and not forbiddenStrip then
				if box.maxy <= math.min(feetA, feetB) + 0.05 then
					skip = true
				else
					local t0, t1 = segmentInterval(
						box, a.x, a.z, b.x, b.z,
						boxClearance(params, box, clearance))
					if t0 == nil then
						skip = true
					else
						state.headroomIndex = 1
						state.stepT0, state.stepT1 = t0, t1
					end
				end
			end
			if skip then
				state.index += 1
				continue
			end
			if state.headroomIndex == nil then
				-- Sama seperti edge/LOS: obstacle fisik
				-- memakai interval diperluas clearance
				-- radius, forbidden PassThrough memakai
				-- interval XZ mentah pusat agen
				-- (center-footprint) untuk vertikal
				-- lereng; non-cross dalam radius clear
				-- (review Dot PR#88 P2-1). Ini jalur
				-- konektor snap/link dan Blocked.
				local i0, i1 = segmentInterval(
					box, a.x, a.z, b.x, b.z,
					boxClearance(params, box, clearance))
				if i0 ~= nil
					and box.maxy > math.min(
						feetA + (feetB - feetA) * i0,
						feetA + (feetB - feetA) * i1)
					and box.miny < math.max(
						feetA + (feetB - feetA) * i0,
						feetA + (feetB - feetA) * i1,
						terrainMaxHeight(a.x, a.z, b.x, b.z,
							i0, i1) or -math.huge)
						+ params.height - 0.05 then
					state.blockerBox = box
					return false
				end
				state.index += 1
				continue
			end
		end
		-- Scan headroom resumable atas kandidat overhead.
		while state.headroomIndex <= #state.overhead do
			if budget ~= nil then
				budget.remaining -= 1
				if budget.remaining < 0 then return nil end
			end
			local other = state.overhead[state.headroomIndex]
			state.headroomIndex += 1
			if other ~= box
				and other.miny > math.min(feetA, feetB) + 0.05
				and other.maxy > box.maxy
				and other.maxy > math.max(feetA, feetB) + 0.05 then
				-- Overhead forbidden PassThrough juga
				-- center-footprint, bukan radius.
				local u0, u1 = segmentInterval(
					other, a.x, a.z, b.x, b.z,
					boxClearance(params, other, clearance))
				if u0 ~= nil then
					local o0 = math.max(state.stepT0, u0)
					local o1 = math.min(state.stepT1, u1)
					if o0 < o1 - 0.000001 then
						local f0 = feetA
							+ (feetB - feetA) * o0
						local f1 = feetA
							+ (feetB - feetA) * o1
						local r0, r1 = segmentInterval(
							box, a.x, a.z, b.x, b.z, 0)
						if r0 ~= nil
							and math.max(o0, r0)
								< math.min(o1, r1) then
							f0 = math.max(f0, box.maxy)
							f1 = math.max(f1, box.maxy)
						end
						if other.miny < math.max(f0, f1)
								+ params.height - 0.05
							and other.maxy > math.min(f0, f1) then
							state.blockerBox = other
							state.blockerStepBox = box
							return false
						end
					end
				end
			end
		end
		state.headroomIndex = nil
		state.index += 1
	end
	return true
end

local function pointSupported(boxes, point, params)
	local feetY = point.y - params.height / 2
	for _, box in boxes do
		if not box.passThrough
			and point.x >= box.minx and point.x <= box.maxx
			and point.z >= box.minz and point.z <= box.maxz
			and math.abs(box.maxy - feetY) <= STEP_UP then
			return true
		end
	end
	local terrainY, terrainLabel = terrainAt(point.x, point.z)
	if terrainY ~= nil and terrainLabel == "Water"
		and forbiddenCost(params, "Water")
		and feetY <= terrainY + 0.05 then
		return false
	end
	return terrainY ~= nil
		and math.abs(terrainY - feetY) <= STEP_UP
end

-- Destroy idempoten: cabut pengawasan Blocked, ganti signal
-- (subscriber lama tidak pernah fire lagi), hasil dibuang.
function pathApi.destroy(self)
	local data = typedData[self]
	if data == nil or data.kind ~= "Path" then
		error("Path:Destroy: self harus Path", 2)
	end
	if data.destroyed then return end
	data.destroyed = true
	for i = #pathApi.watch, 1, -1 do
		if pathApi.watch[i].data == data then
			table.remove(pathApi.watch, i)
		end
	end
	data.waypoints = {}
	data.status = enumItem("PathStatus", "NoPath")
	data.blocked = SignalClass.new()
end

function pathApi.compute(self, startValue, finishValue)
	local data = typedData[self]
	if data == nil or data.kind ~= "Path" then
		error("Path:ComputeAsync: self harus Path", 2)
	end
	if data.destroyed then
		error("Path:ComputeAsync: Path sudah Destroy", 2)
	end
	local start = vec3Data(startValue, "Path:ComputeAsync start")
	local finish = vec3Data(finishValue, "Path:ComputeAsync finish")
	local params = data.params
	if math.abs(start.x) > 1000000 or math.abs(start.y) > 1000000
		or math.abs(start.z) > 1000000
		or math.abs(finish.x) > 1000000
		or math.abs(finish.y) > 1000000
		or math.abs(finish.z) > 1000000 then
		error("Path:ComputeAsync: koordinat di luar domain", 2)
	end
	-- Recompute menggantikan hasil + pengawasan lama.
	for i = #pathApi.watch, 1, -1 do
		if pathApi.watch[i].data == data then
			table.remove(pathApi.watch, i)
		end
	end
	local dist = math.sqrt((finish.x - start.x) ^ 2
		+ (finish.y - start.y) ^ 2 + (finish.z - start.z) ^ 2)
	if dist > MAX_RANGE then
		data.status = enumItem("PathStatus", "ClosestOutOfRange")
		data.waypoints = {}
		return
	end
	local boxes, links, truncated = collectWorld()
	if truncated then
		-- Snapshot parsial tidak boleh menghasilkan Success.
		data.status = enumItem("PathStatus", "NoPath")
		data.waypoints = {}
		return
	end
	local grid = buildGrid(params, start, finish, boxes)
	if grid == nil then
		-- Budget kerja grid terlampaui: gagal tertutup.
		data.status = enumItem("PathStatus", "NoPath")
		data.waypoints = {}
		return
	end
	if pointInsideObstacle(grid.boxesNear(
		start.x, start.z, params.radius + 2), start, params) then
		data.status = enumItem("PathStatus", "FailStartNotEmpty")
		data.waypoints = {}
		return
	end
	if pointInsideObstacle(grid.boxesNear(
		finish.x, finish.z, params.radius + 2), finish, params) then
		data.status = enumItem("PathStatus", "FailFinishNotEmpty")
		data.waypoints = {}
		return
	end
	-- Snap endpoint divalidasi segmen konektornya; kandidat
	-- berikutnya dicoba bila snap terdekat di seberang
	-- dinding/jurang. Tanpa kandidat valid, fallback snap
	-- biasa untuk waypoint ClosestNoPath (bukan Success).
	local snapBudget = { remaining = 2000000 }
	local snapExhausted = false
	local function endpointSnap(point)
		local exactSupported = pointSupported(
			grid.boxesNear(point.x, point.z, 2), point, params)
		if exactSupported then
			local validated = snapCell(grid, point, params,
				function(_, x, z, supportY)
					if snapExhausted then return false end
					local target = {
						x = x, z = z,
						y = supportY + params.height / 2,
					}
					local segDist = math.sqrt(
						(target.x - point.x) ^ 2
						+ (target.z - point.z) ^ 2)
					local near = grid.boxesNear(
						(point.x + target.x) / 2,
						(point.z + target.z) / 2,
						segDist / 2 + params.radius + 2)
					snapBudget.remaining -= #near + 1024
					if snapBudget.remaining < 0 then
						snapExhausted = true
						return false
					end
					local clear = segmentClear(near,
						point, target, params, true,
						nil, {}, snapBudget)
					if clear == nil then
						snapExhausted = true
						return false
					end
					return clear
				end)
			if snapExhausted then return nil end
			if validated ~= nil then return validated end
		end
		return snapCell(grid, point, params)
	end
	local startIndex = endpointSnap(start)
	local goalIndex = endpointSnap(finish)
	if startIndex == nil or goalIndex == nil then
		data.status = enumItem("PathStatus", "NoPath")
		data.waypoints = {}
		return
	end
	local endIndex, cameFrom, cameAction, cameLabel, reached,
		cameLink = search(grid, params, startIndex, goalIndex,
			links)
	local cells = {}
	local cursor = endIndex
	while cursor ~= nil do
		table.insert(cells, cursor)
		if cursor == startIndex then break end
		cursor = cameFrom[cursor]
	end
	for i = 1, math.floor(#cells / 2) do
		cells[i], cells[#cells - i + 1] =
			cells[#cells - i + 1], cells[i]
	end
	if #cells == 0 or cells[1] ~= startIndex then
		data.status = enumItem("PathStatus", "NoPath")
		data.waypoints = {}
		return
	end
	local startCx, startCz = cellCenter(grid, startIndex)
	local goalCx, goalCz = cellCenter(grid, goalIndex)
	local startSnap = {
		x = startCx, z = startCz,
		y = grid.supportY[startIndex] + params.height / 2,
	}
	local goalSnap = {
		x = goalCx, z = goalCz,
		y = grid.supportY[goalIndex] + params.height / 2,
	}
	local startPoint = {
		x = start.x, y = start.y, z = start.z,
		supported = pointSupported(
				grid.boxesNear(start.x, start.z, 2), start, params)
			and segmentClear(grid.boxesNear(
				(start.x + startSnap.x) / 2,
				(start.z + startSnap.z) / 2,
				math.sqrt((startSnap.x - start.x) ^ 2
					+ (startSnap.z - start.z) ^ 2) / 2
					+ params.radius + 2),
				start, startSnap, params, true),
	}
	local finishPoint = {
		x = finish.x, y = finish.y, z = finish.z,
		supported = pointSupported(
				grid.boxesNear(finish.x, finish.z, 2), finish, params)
			and segmentClear(grid.boxesNear(
				(finish.x + goalSnap.x) / 2,
				(finish.z + goalSnap.z) / 2,
				math.sqrt((goalSnap.x - finish.x) ^ 2
					+ (goalSnap.z - finish.z) ^ 2) / 2
					+ params.radius + 2),
				goalSnap, finish, params, true),
	}
	local success = reached and finishPoint.supported
		and startPoint.supported
	data.waypoints = cellsToWaypoints(grid, params, cells,
		cameAction, cameLabel, startPoint, finishPoint, reached,
		cameLink)
	data.status = enumItem("PathStatus",
		success and "Success" or "ClosestNoPath")
	if success and #data.waypoints <= 20000 then
		-- Watch lama tidak pernah di-evict diam-diam:
		-- path baru yang tidak muat cap tidak diawasi
		-- (terdokumentasi), yang lama tetap Blocked.
		local watchedPoints = #data.waypoints
		local already = false
		for _, entry in pathApi.watch do
			if entry.data == data then already = true end
			watchedPoints += #entry.data.waypoints
		end
		if not already and #pathApi.watch < MAX_WATCH
			and watchedPoints <= 20000 then
			table.insert(pathApi.watch, {
				data = data, params = params,
			})
		end
	end
end

-- Klasifikasi kandidat watcher: hanya part yang bisa
-- memengaruhi rute (collision/support, atau berlabel
-- modifier) dan bukan anggota rig Humanoid. Dipakai
-- SEBELUM cap kandidat dipertahankan, supaya dekorasi
-- noncollidable tanpa label / part rig yang overlap
-- rute tidak menghabiskan cap dan membuang scan
-- (review Dot PR#88 P2-02). Traversal tetap di-cap
-- terpisah per chunk. Info node (label/PassThrough
-- modifier anak langsung + ada Humanoid anak langsung)
-- di-cache persisten weak-key per node, dibagi scan
-- watcher dan hook revisi geometri: animasi 4000
-- sibling dekorasi di bawah satu Model hanya memindai
-- daftar anak Model sekali, bukan 4000x4000 kunjungan
-- anak (review Dot PR#88 P2 sibling scan). Info hanya
-- berubah oleh anak Humanoid/PathfindingModifier
-- langsung, jadi invalidasi cukup pada Parent/Destroy
-- Humanoid/Modifier (konteks lama+baru, plus lepas
-- Destroy) dan Label/PassThrough/Name modifier --
-- lihat noteWorldChange/destroyRecord; mutasi lain
-- (geometri/CanCollide/topologi kelas lain) tidak
-- mengubah info. Budget bukti opsional (mutasi
-- geometri): kunjungan node+anak cache-miss yang
-- tidak muat budget = false (tidak terbukti, tidak
-- di-cache), pemanggil memperlakukannya relevan
-- konservatif; cache-hit hanya debit 1 kunjungan
-- node. Scan kandidat tanpa budget mengisi cache
-- yang sama, jadi sibling >budget tetap terbukti
-- dari cache sesudah scan pertama.
pathApi.dropNodeInfo = function(node)
	if node ~= nil and pathApi._nodeInfo ~= nil then
		pathApi._nodeInfo[node] = nil
	end
end
local function watchNodeInfo(node, budget)
	local cache = pathApi._nodeInfo
	if cache == nil then
		cache = setmetatable({}, { __mode = "k" })
		pathApi._nodeInfo = cache
	end
	if budget ~= nil then
		if budget.left < 1 then return false end
		budget.left -= 1
	end
	local cached = cache[node]
	if cached ~= nil then return cached end
	if budget ~= nil then
		if #node.children > budget.left then
			return false
		end
		budget.left -= #node.children
	end
	local modifiers, hasHumanoid = {}, false
	for _, child in node.children do
		if child.destroyed then continue end
		if child.className == "Humanoid" then
			hasHumanoid = true
		elseif child.className == "PathfindingModifier" then
			table.insert(modifiers, child)
		end
	end
	table.sort(modifiers, function(x, y)
		if x.name ~= y.name then return x.name < y.name end
		return x.id < y.id
	end)
	local label, passThrough = "", false
	for _, modifier in modifiers do
		local mLabel = getPropertyValue(modifier, "Label")
		if label == "" and type(mLabel) == "string" then
			label = mLabel
		end
		if getPropertyValue(modifier, "PassThrough")
			== true then
			passThrough = true
		end
	end
	local info = {
		label = label, passThrough = passThrough,
		hasHumanoid = hasHumanoid,
	}
	cache[node] = info
	return info
end
local function classifyWatchPart(record, budget)
	local workspace = serviceRecords.Workspace
	local own = watchNodeInfo(record, budget)
	if own == false then return false end
	local label, passThrough = own.label, own.passThrough
	local inheritedLabel, inRig = "", false
	local cursor = record.parent
	while cursor ~= nil and cursor ~= workspace do
		local info = watchNodeInfo(cursor, budget)
		if info == false then return false end
		if info.hasHumanoid then inRig = true end
		if cursor.className == "Model" then
			if inheritedLabel == "" then
				inheritedLabel = info.label
			end
			if info.passThrough then
				passThrough = true
			end
		end
		cursor = cursor.parent
	end
	-- Alasan tidak relevan ikut dikembalikan: rig tetap
	-- tidak relevan sesudah flip CanCollide, dekorasi
	-- tanpa label berubah eligibilitas saat flip.
	if inRig then return nil, "rig" end
	if label == "" then label = inheritedLabel end
	local canCollide = getPropertyValue(record, "CanCollide")
		~= false
	if not canCollide and label == "" then
		return nil, "unlabeled"
	end
	if not canCollide then passThrough = true end
	return label, passThrough
end
local function relevantToBounds(aabb, bounds)
	for _, bound in bounds do
		if aabb.maxx >= bound.minx
			and aabb.minx <= bound.maxx
			and aabb.maxz >= bound.minz
			and aabb.minz <= bound.maxz
			and aabb.maxy > bound.miny
			and aabb.miny < bound.maxy then
			return true
		end
	end
	return false
end
local function watchBoxFromRecord(record, bounds, seenBox)
	local workspace = serviceRecords.Workspace
	if record.destroyed then return nil end
	local cursor, inWorkspace = record, false
	while cursor ~= nil do
		if cursor == workspace then
			inWorkspace = true
			break
		end
		cursor = cursor.parent
	end
	if not inWorkspace then return nil end
	local aabb = partAABB(record)
	if aabb == nil
		or not relevantToBounds(aabb, bounds) then
		return nil
	end
	local label, passThrough = classifyWatchPart(record)
	if label == nil then return nil end
	local boxKey = table.concat({
		aabb.minx, aabb.maxx, aabb.miny, aabb.maxy,
		aabb.minz, aabb.maxz, label,
		passThrough and "1" or "0",
	}, ":")
	if seenBox[boxKey] then return nil end
	seenBox[boxKey] = true
	aabb.id = record.id
	aabb.label = label
	aabb.passThrough = passThrough
	return aabb
end
-- Bbox rute satu entry watcher (cache per referensi
-- waypoint): XZ diperluas radius+2,05 hanya retensi
-- kandidat/relevansi revisi, vertikal kaki-step..kepala
-- +step. Dipakai scan + revisi route-local.
local function routeBound(entry)
	if entry.boundsRef == entry.data.waypoints
		and entry.bounds ~= nil then
		return entry.bounds
	end
	local params, bound = entry.params, nil
	for _, point in entry.data.waypoints do
		local feet = point.y - params.height / 2
		local expand = params.radius + 2.05
		if bound == nil then
			bound = {
				minx = point.x - expand,
				maxx = point.x + expand,
				minz = point.z - expand,
				maxz = point.z + expand,
				miny = feet - STEP_UP - 0.05,
				maxy = feet + params.height + STEP_UP,
			}
		else
			bound.minx = math.min(bound.minx,
				point.x - expand)
			bound.maxx = math.max(bound.maxx,
				point.x + expand)
			bound.minz = math.min(bound.minz,
				point.z - expand)
			bound.maxz = math.max(bound.maxz,
				point.z + expand)
			bound.miny = math.min(bound.miny,
				feet - STEP_UP - 0.05)
			bound.maxy = math.max(bound.maxy,
				feet + params.height + STEP_UP)
		end
	end
	entry.bounds, entry.boundsRef =
		bound, entry.data.waypoints
	return bound
end
-- Revisi topologi/geometri route-local (review Dot
-- PR#88 P2 final-confirmation): scan multi-chunk bukan
-- snapshot atomik -- lantai pengganti yang masuk
-- sesudah chunk-nya tetapi sebelum scan konfirmasi
-- terakhir selesai bisa terlewat membership kandidat
-- dan mem-fire Blocked palsu. Funnel mutasi sentral
-- (setPropertyValue CFrame/Position/Size/CanCollide/
-- Label/PassThrough, setParent konteks lama+baru,
-- destroyRecord, rename modifier) menaikkan entry.rev
-- hanya bila AABB lama/baru part relevan di Workspace
-- menyentuh bbox rute entry itu; scan yang revisinya
-- berubah di tengah jalan tidak menghitung konfirmasi
-- missing-support (nonterminal uncertain, warn
-- degraded), scan stabil berikutnya yang memutuskan.
-- Perubahan jauh dari rute / part rig / di luar
-- Workspace tidak mengganggu konfirmasi (liveness).
-- Reparent node nonleaf apa pun (termasuk BasePart
-- carrier) men-traverse descendant-nya: lantai anak
-- yang masuk sesudah chunk-nya pada scan konfirmasi
-- terakhir tidak boleh terlewat hanya karena box
-- carrier sendiri jauh dari rute (review Dot PR#88
-- P2 subtree). Scan subtree topologi ter-cap 2048
-- record: subtree lebih besar diperlakukan relevan
-- untuk semua entry (konservatif, kerja mutasi tetap
-- terbatas). Mutasi geometri dekorasi yang terbukti
-- tidak relevan sebelum+sesudah (klasifikasi watcher
-- yang sama, cache info ancestor dibagi antar-tulis,
-- budget bukti 4096 kunjungan node+anak cache-miss;
-- tidak terbukti = relevan konservatif) tidak
-- menaikkan revisi, supaya
-- animasi dekorasi noncollidable tanpa label tidak
-- men-starve konfirmasi; flip CanCollide yang
-- mengubah eligibilitas tetap menaikkan revisi
-- (review Dot PR#88 P2 dekorasi).
local function inWorkspaceRecord(record)
	local workspace = serviceRecords.Workspace
	local cursor, guard = record, 0
	while cursor ~= nil and guard < 1024 do
		if cursor == workspace then return true end
		cursor = cursor.parent
		guard += 1
	end
	return cursor ~= nil
end
-- Rig ancestor dari cache info yang sama (bukan pindai
-- sibling per mutasi): budget 4096 kunjungan dibagi
-- semua ancestor, cache-hit 1/node; tidak terbukti =
-- bukan rig (relevan konservatif).
local function inRigRecord(record)
	local workspace = serviceRecords.Workspace
	local cursor = record.parent
	local budget = { left = 4096 }
	while cursor ~= nil and cursor ~= workspace do
		local info = watchNodeInfo(cursor, budget)
		if info == false then return false end
		if info.hasHumanoid then return true end
		cursor = cursor.parent
	end
	return false
end
local function bumpRevForBox(box)
	if box == nil then return end
	for _, entry in pathApi.watch do
		local bound = routeBound(entry)
		if bound ~= nil
			and relevantToBounds(box, { bound }) then
			entry.rev = (entry.rev or 0) + 1
		end
	end
end
local function boxTouchesRoute(box)
	if box == nil then return false end
	for _, entry in pathApi.watch do
		local bound = routeBound(entry)
		if bound ~= nil
			and relevantToBounds(box, { bound }) then
			return true
		end
	end
	return false
end
local function bumpRevAll()
	for _, entry in pathApi.watch do
		entry.rev = (entry.rev or 0) + 1
	end
end
local function bumpRevSubtree(root, includeRoot, ignoreRig)
	if root == nil or not inWorkspaceRecord(root) then
		return
	end
	local cap = 2048
	if pathApi._inDestroy then
		cap = pathApi._destroyNoteBudget or 0
		if cap <= 0 then
			bumpRevAll()
			return
		end
	end
	-- Frame iterator sibling: daftar anak lebar tidak
	-- disalin ke stack sebelum cap dicek.
	local frames = { {
		list = { root }, i = 1,
		rig = not ignoreRig and inRigRecord(root),
	} }
	local visited = 0
	-- Budget kunjungan anak cache-miss dibagi satu
	-- traversal subtree (info rig dari cache bersama);
	-- habis = rig tidak terbukti = relevan konservatif.
	local infoBudget = { left = cap }
	while #frames > 0 do
		local frame = frames[#frames]
		if frame.i > #frame.list then
			table.remove(frames)
		else
			local node = frame.list[frame.i]
			frame.i += 1
			visited += 1
			if visited > cap then
				if pathApi._inDestroy then
					pathApi._destroyNoteBudget = 0
				end
				bumpRevAll()
				return
			end
			-- Rig = ancestor punya Humanoid (sama
			-- seperti classifyWatchPart); Humanoid anak
			-- node sendiri hanya me-rig descendant-nya.
			local rig = frame.rig
			if (includeRoot or node ~= root)
				and not node.destroyed
				and node.className ~= "Terrain"
				and isAClass(node.className, "BasePart")
				and (ignoreRig or not rig) then
				bumpRevForBox(partAABB(node))
			end
			if #node.children > 0 then
				local childRig = rig
				if not childRig and not ignoreRig then
					local info = watchNodeInfo(node,
						infoBudget)
					childRig = info ~= false
						and info.hasHumanoid
				end
				table.insert(frames, {
					list = node.children, i = 1,
					rig = childRig,
				})
			end
		end
	end
	if pathApi._inDestroy then
		pathApi._destroyNoteBudget =
			(pathApi._destroyNoteBudget or 0) - visited
	end
end
pathApi.noteWorldChange = function(record, key, oldBox,
	rootOverride)
	-- Invalidasi cache info ancestor SEBELUM cek watch
	-- kosong: topologi/modifier/Humanoid yang berubah
	-- saat tidak ada watcher tidak boleh meninggalkan
	-- info basi untuk watcher berikutnya. Parent
	-- dicatat konteks lama (sebelum pindah) dan baru
	-- (sesudah pindah); Destroy konteks parent sebelum
	-- lepas, destroyRecord menginvalidasi lagi sesudah
	-- lepas (refill handler di tengah kaskade bisa
	-- membaca anak yang belum lepas). Label/
	-- PassThrough/Name modifier sudah ter-commit saat
	-- note ini dipanggil.
	if (key == "Parent" or key == "Destroy")
		and (record.className == "Humanoid"
			or record.className
				== "PathfindingModifier") then
		pathApi.dropNodeInfo(rootOverride)
	elseif record.className == "PathfindingModifier"
		and (key == "Label" or key == "PassThrough"
			or key == "Name") then
		pathApi.dropNodeInfo(record.parent)
	end
	if #pathApi.watch == 0 then return end
	if key == "Parent" or key == "Destroy" then
		if record.className == "PathfindingModifier"
			or record.className == "Humanoid" then
			-- Klasifikasi part di subtree parent lama/
			-- baru berubah (label/rig): abaikan status
			-- rig saat ini, kedua sisi relevan.
			bumpRevSubtree(rootOverride, true, true)
		elseif key == "Parent" and #record.children > 0 then
			-- Nonleaf apa pun, termasuk BasePart carrier
			-- beranak lantai/modifier: descendant ikut
			-- dicatat di konteks lama+baru, ter-cap
			-- konservatif di bumpRevSubtree.
			bumpRevSubtree(record, true, false)
		elseif record.className ~= "Terrain"
			and isAClass(record.className, "BasePart") then
			if inWorkspaceRecord(record)
				and not inRigRecord(record) then
				bumpRevForBox(partAABB(record))
			end
		end
		-- Destroy container: descendant part/modifier/
		-- humanoid mencatat dirinya sendiri saat
		-- destroyRecord rekursif mencapainya, jadi tidak
		-- ada scan subtree per container.
		return
	end
	if record.className == "PathfindingModifier" then
		if key == "Label" or key == "PassThrough"
			or key == "Name" then
			bumpRevSubtree(record.parent, true, false)
		end
		return
	end
	if record.className == "Terrain"
		or not isAClass(record.className, "BasePart")
		or not inWorkspaceRecord(record) then
		return
	end
	local newBox = partAABB(record)
	if not boxTouchesRoute(oldBox)
		and not boxTouchesRoute(newBox) then
		return
	end
	if key ~= "CanCollide" and oldBox ~= nil
		and newBox ~= nil
		and oldBox.minx == newBox.minx
		and oldBox.maxx == newBox.maxx
		and oldBox.miny == newBox.miny
		and oldBox.maxy == newBox.maxy
		and oldBox.minz == newBox.minz
		and oldBox.maxz == newBox.maxz then
		return
	end
	-- Klasifikasi watcher yang sama membuktikan part
	-- tidak relevan (rig, atau CanCollide=false tanpa
	-- label): mutasi geometri tidak mengubah
	-- eligibilitas, jadi tidak relevan sebelum+sesudah
	-- dan animasi dekorasi tidak men-starve konfirmasi.
	-- false = budget bukti habis, relevan konservatif.
	local label, reason = classifyWatchPart(record,
		{ left = 4096 })
	if label == nil then
		-- Flip CanCollide dekorasi tanpa label ke
		-- false kehilangan eligibilitas (sebelumnya
		-- support): pertahankan invalidasi. Rig tidak
		-- relevan di kedua sisi flip.
		if key ~= "CanCollide" or reason == "rig" then
			return
		end
	end
	if key == "CanCollide" then
		bumpRevForBox(newBox or oldBox)
		return
	end
	bumpRevForBox(oldBox)
	bumpRevForBox(newBox)
end
-- Geometri relevan watcher Blocked: traversal descendant
-- Workspace dilanjutkan bertahap maks MAX_SCAN record
-- per cek (resumable antar tick), tetapi hanya BasePart
-- terklasifikasi collision/modifier/support yang
-- AABB-nya menyentuh bbox rute diawasi (diperluas
-- radius+2 XZ hanya untuk retensi kandidat, bukan
-- semantik blokir; rentang kaki..kepala+step vertikal)
-- yang dipertahankan, ter-cap MAX_SCAN kandidat
-- relevan. Evaluasi Blocked forbidden PassThrough
-- tetap center-footprint (P2-1).
-- Dunia >30000 descendant tidak lagi menghentikan
-- watcher diam-diam: scan multi-tick / kandidat relevan
-- terlampaui = degraded yang di-warn sekali sampai
-- pulih, pengawasan tetap hidup dan cek berikutnya
-- melanjutkan/mengulang sampai bisa dievaluasi
-- (review Dot PR#88 P2). ComputeAsync tetap memakai
-- collectWorld ter-cap 30000 dan gagal tertutup NoPath.
-- Return: boxes, jumlah chunk scan, generasi scan,
-- jumlah kandidat, revisi route-local per entry saat
-- scan mulai + saat scan selesai. Generasi naik tiap
-- scan selesai; missing-support multi-chunk hanya
-- terkonfirmasi sesudah hilang pada dua scan
-- konfirmasi berikutnya yang stabil (revisi rute
-- tidak berubah selama scan: lantai pengganti yang
-- masuk di tengah scan konfirmasi terakhir membatalkan
-- hitungan scan itu, bukan fire palsu; review Dot
-- PR#88 P2 final-confirmation). Validasi resumable
-- berbagi budget traversal + indeks spasial +
-- kandidat lokal rute yang sama, bukan lintasan fresh
-- sinkron terpisah (review Dot PR#88 P2 budget).
local function collectWatchBoxes()
	local workspace = serviceRecords.Workspace
	local scan = pathApi.watchScan
	local same = scan ~= nil
		and #scan.entries == #pathApi.watch
	if same then
		for i, entry in pathApi.watch do
			if scan.entries[i] ~= entry
				or scan.waypointRefs[i]
					~= entry.data.waypoints then
				same = false
				break
			end
		end
	end
	if not same then
		local bounds, startRev = {}, {}
		for _, entry in pathApi.watch do
			local bound = routeBound(entry)
			if bound ~= nil then
				table.insert(bounds, bound)
			end
			startRev[entry] = entry.rev or 0
		end
		scan = {
			entries = table.clone(pathApi.watch),
			waypointRefs = {}, bounds = bounds,
			startRev = startRev,
			frames = { { list = workspace.children, i = 1 } },
			candidates = {}, seen = {}, chunks = 0,
		}
		for i, entry in pathApi.watch do
			scan.waypointRefs[i] = entry.data.waypoints
		end
		pathApi.watchScan = scan
	end
	local function warnDegraded(message)
		if not pathApi.watchDegradedWarned then
			pathApi.watchDegradedWarned = true
			warn(message)
		end
	end
	scan.chunks += 1
	local budget = MAX_SCAN
	while #scan.frames > 0 and budget > 0 do
		local frame = scan.frames[#scan.frames]
		if frame.i > #frame.list then
			table.remove(scan.frames)
		else
			local record = frame.list[frame.i]
			frame.i += 1
			budget -= 1
			if not record.destroyed
				and record.className ~= "Terrain"
				and isAClass(record.className, "BasePart")
				and not scan.seen[record] then
				local aabb = partAABB(record)
				if aabb ~= nil
					and relevantToBounds(aabb, scan.bounds)
					and classifyWatchPart(record) ~= nil then
					scan.seen[record] = true
					table.insert(scan.candidates, record)
					if #scan.candidates > MAX_SCAN then
						warnDegraded("Path Blocked watcher "
							.. "degraded: geometri relevan "
							.. "melebihi cap, deteksi "
							.. "tertunda sampai relevan "
							.. "berkurang")
						pathApi.watchScan = nil
						return nil
					end
				end
			end
			if #record.children > 0 then
				table.insert(scan.frames,
					{ list = record.children, i = 1 })
			end
		end
	end
	if #scan.frames > 0 then
		warnDegraded("Path Blocked watcher degraded: "
			.. "descendant Workspace melebihi cap scan "
			.. "per cek, scan geometri relevan "
			.. "dilanjutkan tick berikutnya")
		return nil
	end
	local chunks, bounds = scan.chunks, scan.bounds
	local candidateCount = #scan.candidates
	pathApi.watchScan = nil
	pathApi.watchScanGen = (pathApi.watchScanGen or 0) + 1
	if chunks <= 1 then
		-- Pulih ke scan satu tick: degradasi berikutnya
		-- boleh warn lagi.
		pathApi.watchDegradedWarned = false
	end
	-- Resolusi kandidat relevan saja dengan geometri +
	-- klasifikasi final (info rig/modifier ancestor
	-- dari cache persisten yang terinvalidasi funnel
	-- topologi/modifier/Humanoid).
	local boxes, seenBox = {}, {}
	for _, record in scan.candidates do
		local box = watchBoxFromRecord(record, bounds,
			seenBox)
		if box ~= nil then
			table.insert(boxes, box)
		end
	end
	table.sort(boxes, function(x, y) return x.id < y.id end)
	local completeRev = {}
	for _, entry in scan.entries do
		completeRev[entry] = entry.rev or 0
	end
	return boxes, chunks, pathApi.watchScanGen,
		candidateCount, scan.startRev, completeRev
end

-- Blocked: obstacle baru menutup waypoint path sukses.
-- Dicek throttled dari __tweenStep; fire sekali per path
-- (indeks waypoint 1-based) lalu pengawasan berhenti.
function pathApi.checkBlocked()
	if #pathApi.watch == 0 then
		pathApi.watchScan = nil
		pathApi.watchDegradedWarned = false
		pathApi.supportUnconfirmedWarned = false
		return
	end
	if virtualTime - pathApi.lastCheck < 0.25 then return end
	pathApi.lastCheck = virtualTime
	local boxes, scanChunks, scanGen, candidateCount,
		scanStartRev, scanCompleteRev = collectWatchBoxes()
	if boxes == nil then return end
	-- Validasi missing-support multi-chunk resumable:
	-- membership chunk lama bisa melewatkan lantai
	-- pengganti yang masuk sesudah chunk-nya, jadi
	-- hilang pada scan multi-chunk belum terkonfirmasi.
	-- Klaim yang sama (entry+waypoint+jenis) harus
	-- hilang lagi pada dua scan konfirmasi berikutnya
	-- yang benar-benar dievaluasi; scan konfirmasi
	-- berbagi traversal ter-cap 30000 record/tick,
	-- bucket spasial, kandidat lokal rute (nearBoxes),
	-- dan budget kerja tick yang sama dengan watcher
	-- biasa -- tidak ada lintasan fresh sinkron
	-- 300000 record atau cek segmen terhadap daftar
	-- semua rute (review Dot PR#88 P2 budget). Scan
	-- satu chunk sinkron dalam tick yang sama =
	-- terkonfirmasi langsung. Scan yang revisi
	-- route-local-nya berubah di tengah jalan (lantai
	-- pengganti masuk sesudah chunk-nya, termasuk pada
	-- scan konfirmasi terakhir) tidak menciptakan /
	-- menaikkan hitungan konfirmasi: klaim pending
	-- dipertahankan nonterminal sampai scan stabil
	-- berikutnya menemukan support (klaim gugur) atau
	-- mengonfirmasi hilang. Selama belum terkonfirmasi
	-- entry lain tetap dievaluasi pada tick yang sama
	-- (fairness) dan obstacle nyata pada entry yang
	-- sama tetap bisa fire.
	local function supportFound(entry, wi, kind)
		local pending = entry.supportPending
		if pending ~= nil and pending.wi == wi
			and pending.kind == kind then
			entry.supportPending = nil
		end
	end
	local unstableMissing = false
	-- true = missing-support terkonfirmasi, boleh fire.
	local function missingSupport(entry, wi, kind)
		if (entry.rev or 0) ~= (scanStartRev[entry] or 0) then
			unstableMissing = true
			if not pathApi.supportUnconfirmedWarned then
				pathApi.supportUnconfirmedWarned = true
				warn("Path Blocked watcher degraded: "
					.. "missing-support belum "
					.. "terkonfirmasi (scan "
					.. scanChunks .. " chunk, kandidat "
					.. candidateCount
					.. ", perubahan relevan rute di "
					.. "tengah scan), validasi "
					.. "resumable scan stabil "
					.. "berikutnya; belum fire")
			end
			return false
		end
		if scanChunks <= 1 then
			entry.supportPending = nil
			return true
		end
		local pending = entry.supportPending
		if pending ~= nil and (pending.wi ~= wi
			or pending.kind ~= kind) then
			-- Klaim pending paling awal dipertahankan;
			-- klaim lain tidak menimpanya.
			return false
		end
		if pending == nil then
			entry.supportPending = {
				wi = wi, kind = kind,
				confirmations = 0, lastGen = scanGen,
			}
			if not pathApi.supportUnconfirmedWarned then
				pathApi.supportUnconfirmedWarned = true
				warn("Path Blocked watcher degraded: "
					.. "missing-support belum "
					.. "terkonfirmasi (scan "
					.. scanChunks .. " chunk, kandidat "
					.. candidateCount .. "), validasi "
					.. "resumable dua scan konfirmasi; "
					.. "belum fire")
			end
			return false
		end
		if pending.lastGen == scanGen then return false end
		pending.lastGen = scanGen
		pending.confirmations += 1
		if pending.confirmations >= 2 then
			entry.supportPending = nil
			return true
		end
		return false
	end
	local function resumeAt(entry, wi)
		local pending = entry.supportPending
		if pending ~= nil then
			return math.min(wi, pending.wi)
		end
		return wi
	end
	-- Bucket spasial ter-cap entri: box selebihnya masuk
	-- daftar wide yang difilter bbox per query, bukan
	-- menekan semua cek (review Sol slice21).
	local buckets, wide = {}, {}
	local bucketEntries = 0
	for _, box in boxes do
		local bx0 = math.floor(box.minx / 16)
		local bx1 = math.floor(box.maxx / 16)
		local bz0 = math.floor(box.minz / 16)
		local bz1 = math.floor(box.maxz / 16)
		local span = (bx1 - bx0 + 1) * (bz1 - bz0 + 1)
		if span > 256 or bucketEntries + span > 65536 then
			table.insert(wide, box)
		else
			bucketEntries += span
			for bx = bx0, bx1 do
				for bz = bz0, bz1 do
					local key = bx .. ":" .. bz
					buckets[key] = buckets[key] or {}
					table.insert(buckets[key], box)
				end
			end
		end
	end
	-- nearBoxes mengembalikan juga jumlah entri dipindai
	-- untuk budget kerja per tick.
	local function nearBoxes(x, z, radius)
		local out, seen, scanned = {}, {}, 0
		local bx0 = math.floor((x - radius) / 16)
		local bx1 = math.floor((x + radius) / 16)
		local bz0 = math.floor((z - radius) / 16)
		local bz1 = math.floor((z + radius) / 16)
		-- Radius raksasa / bucket padat: pindai daftar box
		-- langsung (ter-cap 30000) daripada entri bucket
		-- yang bisa >200000 sebelum dedupe.
		local cells = (bx1 - bx0 + 1) * (bz1 - bz0 + 1)
		local estimated = #wide
		if cells <= 1024 then
			for bx = bx0, bx1 do
				for bz = bz0, bz1 do
					local list = buckets[bx .. ":" .. bz]
					if list ~= nil then
						estimated += #list
					end
				end
			end
		end
		if cells > 1024 or estimated > 60000 then
			for _, box in boxes do
				if box.maxx >= x - radius
					and box.minx <= x + radius
					and box.maxz >= z - radius
					and box.minz <= z + radius then
					table.insert(out, box)
				end
			end
			return out, #boxes + math.min(cells, 1024)
		end
		scanned += cells
		for bx = bx0, bx1 do
			for bz = bz0, bz1 do
				local list = buckets[bx .. ":" .. bz]
				if list ~= nil then
					scanned += #list
					for _, box in list do
						if not seen[box] then
							seen[box] = true
							table.insert(out, box)
						end
					end
				end
			end
		end
		scanned += #wide
		for _, box in wide do
			if not seen[box]
				and box.maxx >= x - radius
				and box.minx <= x + radius
				and box.maxz >= z - radius
				and box.minz <= z + radius then
				seen[box] = true
				table.insert(out, box)
			end
		end
		return out, scanned
	end
	-- Budget per tick + resume per entry (entry.resumeWi)
	-- + round-robin antar entry: wilayah padat tidak
	-- menggantung tick dan tidak membuat entry lain
	-- kelaparan permanen. Snapshot: callback Blocked yang
	-- recompute/Destroy path lain tidak menggeser iterasi.
	local WORK_BUDGET = 200000
	-- Resolusi kandidat + pembangunan bucket dibebankan
	-- ke budget yang sama (masing-masing ter-cap 30000
	-- kandidat / 65536 entri bucket, selebihnya wide
	-- yang dipindai per query dan dibebankan scanned):
	-- sisa budget selalu cukup untuk kemajuan evaluasi
	-- satu segmen/titik, tidak ada kerja tak terbebankan
	-- berskala daftar semua rute.
	local work = candidateCount + bucketEntries
	local firstDeferred = nil
	local snapshot = table.clone(pathApi.watch)
	local startAt = math.clamp(pathApi.blockedCursor or 1,
		1, math.max(#snapshot, 1))
	local order = {}
	for i = startAt, #snapshot do table.insert(order, i) end
	for i = 1, startAt - 1 do table.insert(order, i) end
	local function nextCursor(entry)
		local at = table.find(pathApi.watch, entry) or 1
		if #pathApi.watch <= 1 then return 1 end
		return at % #pathApi.watch + 1
	end
	for orderPos, snapshotIndex in order do
		local entry = snapshot[snapshotIndex]
		if table.find(pathApi.watch, entry) == nil then
			continue
		end
		local data, params = entry.data, entry.params
		local blockedIndex = nil
		if entry.waypointsRef ~= data.waypoints then
			entry.waypointsRef = data.waypoints
			entry.resumeWi = 1
			entry.segmentState = nil
			entry.segmentWi = nil
			entry.segmentBoxes = nil
			entry.segmentDoneWi = nil
			entry.supportPending = nil
		end
		local wi = entry.resumeWi or 1
		while wi <= #data.waypoints do
			local b = data.waypoints[wi]
			if wi > 1 and b.action ~= "Custom" then
				local a = data.waypoints[wi - 1]
				local dist = math.sqrt((b.x - a.x) ^ 2
					+ (b.z - a.z) ^ 2)
				local near, scanned = nearBoxes(
					(a.x + b.x) / 2, (a.z + b.z) / 2,
					dist / 2 + params.radius + 2)
				work += scanned
				-- Dinding tipis di tengah segmen: uji slab
				-- segmen-vs-box, bukan hanya sampel titik.
				-- Terrain Walk/Jump ikut dicek; scan resumable
				-- di tengah segmen bila budget tick habis.
				if entry.segmentDoneWi ~= wi then
					if entry.segmentWi ~= wi then
						entry.segmentWi = wi
						entry.segmentState = {}
						entry.segmentBoxes = near
						entry.segmentResumed = false
					else
						entry.segmentResumed = true
					end
					-- Segmen resumed yang menemukan blocker
					-- wajib revalidasi blocker spesifik
					-- terhadap dunia sekarang (di bawah):
					-- cadangkan budget revalidasi itu di
					-- dalam budget tick bersama SEBELUM
					-- scan segmen jalan (pindai subset
					-- #near + segmentClear subset <=2 box
					-- ter-charge 8192 terrain + <=8 langkah),
					-- supaya revalidasi tidak memakai
					-- budget terpisah yang baru di-debit
					-- sesudah melampaui budget bersama
					-- (review Dot PR#88 P3). Scan segmen
					-- yield lebih awal; resume berikutnya
					-- menyelesaikan + revalidasi dalam
					-- budget yang sama.
					local reserve = entry.segmentResumed
						and (#near + 8208) or 0
					local budget = {
						remaining = WORK_BUDGET - work
							- reserve,
					}
					-- Cursor + daftar kandidat dari snapshot
					-- yang sama selama resume.
					local clear = segmentClear(
						entry.segmentBoxes, a, b, params,
						false,
						b.action == "Jump" and "jump" or "walk",
						entry.segmentState, budget)
					work = WORK_BUDGET - reserve
						- budget.remaining
					if clear == nil then
						entry.resumeWi = resumeAt(entry, wi)
						pathApi.blockedCursor = nextCursor(entry)
						return
					end
					local wasResumed = entry.segmentResumed
					local blockerBox =
						entry.segmentState.blockerBox
					local blockerStepBox =
						entry.segmentState.blockerStepBox
					local blockerTerrain =
						entry.segmentState.blockerTerrain
					entry.segmentState = nil
					entry.segmentWi = nil
					entry.segmentBoxes = nil
					entry.segmentResumed = nil
					if not clear and wasResumed then
						-- Revalidasi blocker spesifik hasil
						-- snapshot lama terhadap dunia
						-- sekarang: scan ulang penuh bisa
						-- yield sebelum blocker dan loop.
						if blockerTerrain then
							-- Charge terrain tetap dibebankan
							-- sebelum jalan, dari cadangan.
							work += 8192
							clear = terrainClear(a.x, a.z,
								b.x, b.z,
								a.y - params.height / 2,
								b.y - params.height / 2, params,
								b.action == "Jump" and "jump"
									or "walk")
						elseif blockerBox ~= nil then
							local function sameGeometry(x, y)
								return x.minx == y.minx
									and x.maxx == y.maxx
									and x.miny == y.miny
									and x.maxy == y.maxy
									and x.minz == y.minz
									and x.maxz == y.maxz
									and x.label == y.label
									and x.passThrough
										== y.passThrough
							end
							-- Pindai subset dibebankan sebelum
							-- loop, dari cadangan di atas.
							work += #near
							local subset, seenGeo = {}, {}
							local foundBlocker, foundStep =
								false, blockerStepBox == nil
							for _, box in near do
								local isBlocker =
									sameGeometry(box, blockerBox)
								local isStep = blockerStepBox ~= nil
									and sameGeometry(box,
										blockerStepBox)
								if isBlocker then
									foundBlocker = true
								end
								if isStep then foundStep = true end
								if isBlocker or isStep then
									local key = table.concat({
										box.minx, box.maxx, box.miny,
										box.maxy, box.minz, box.maxz,
										box.label,
										box.passThrough and "1" or "0",
									}, ":")
									if not seenGeo[key] then
										seenGeo[key] = true
										table.insert(subset, box)
									end
								end
							end
							if not foundBlocker or not foundStep then
								clear = true
							else
								-- Maks langkah revalidasi di-pin
								-- ke sisa budget bersama aktual
								-- sebelum jalan (cap 100000
								-- tetap), lalu debit hanya
								-- langkah aktual terpakai --
								-- bukan budget terpisah 100000
								-- yang melampaui tick bersama
								-- (review Dot PR#88 P3). Cadangan
								-- resumed menjamin sisa >=8208
								-- di titik ini.
								local pinned = math.min(100000,
									WORK_BUDGET - work)
								local reBudget =
									{ remaining = pinned }
								clear = segmentClear(subset,
									a, b, params, false,
									b.action == "Jump"
										and "jump" or "walk",
									{}, reBudget)
								work += pinned
									- reBudget.remaining
								if clear == nil then
									-- Budget habis bukan bukti
									-- collision: jangan fire,
									-- scan berikutnya menilai
									-- ulang (nonterminal).
									clear = true
								end
							end
						end
					end
					if not clear then
						blockedIndex = wi
						break
					end
					entry.segmentDoneWi = wi
				end
				-- Lantai hilang di bawah segmen Walk: support
				-- kontinu interval, bukan sampel 2 stud.
				if b.action == "Walk" then
					if work + #near * 2 > WORK_BUDGET then
						entry.resumeWi = resumeAt(entry, wi)
						pathApi.blockedCursor =
							nextCursor(entry)
						return
					end
					-- Kandidat lokal rute saja (nearBoxes),
					-- dibebankan per kandidat; tidak pernah
					-- daftar box semua rute.
					work += #near * 2
					local covered = supportCovered(near,
						a.x, a.z, b.x, b.z,
						a.y - params.height / 2,
						b.y - params.height / 2, params)
					if covered then
						supportFound(entry, wi, "segment")
					elseif missingSupport(entry, wi,
						"segment") then
						blockedIndex = wi
						break
					elseif firstDeferred == nil then
						firstDeferred = entry
					end
				end
				entry.segmentDoneWi = nil
			end
			-- Occupancy/support waypoint itu sendiri,
			-- termasuk waypoint tunggal, indeks 1, dan
			-- kedatangan Custom (lantai pendaratan hilang).
			local nearPoint, scannedPoint = nearBoxes(
				b.x, b.z, params.radius + 2)
			work += scannedPoint + #nearPoint * 2
			local supported =
				pointSupported(nearPoint, b, params)
			if supported then
				supportFound(entry, wi, "point")
			end
			if pointInsideObstacle(nearPoint, b, params) then
				blockedIndex = wi
				break
			elseif not supported
				and missingSupport(entry, wi, "point") then
				blockedIndex = wi
				break
			elseif not supported
				and firstDeferred == nil then
				-- Belum terkonfirmasi: lanjut waypoint /
				-- entry lain, obstacle nyata tetap fire.
				firstDeferred = entry
			end
			wi += 1
			if work > WORK_BUDGET
				and wi <= #data.waypoints then
				entry.resumeWi = resumeAt(entry, wi)
				pathApi.blockedCursor = nextCursor(entry)
				return
			end
		end
		entry.resumeWi = entry.supportPending ~= nil
			and entry.supportPending.wi or 1
		entry.segmentState = nil
		entry.segmentWi = nil
		entry.segmentBoxes = nil
		entry.segmentDoneWi = nil
		if blockedIndex ~= nil
			and (entry.rev or 0)
				== (scanCompleteRev[entry] or 0) then
			local at = table.find(pathApi.watch, entry)
			if at ~= nil then table.remove(pathApi.watch, at) end
			data.blocked:Fire(blockedIndex)
		elseif blockedIndex ~= nil then
			-- Callback Blocked entry lain mengubah
			-- geometri relevan rute ini sesudah box
			-- diresolusi: hasil basi tidak fire,
			-- evaluasi ulang scan berikutnya.
			entry.resumeWi = entry.supportPending ~= nil
				and entry.supportPending.wi or 1
		end
		if work > WORK_BUDGET and orderPos < #order then
			local nextEntry = snapshot[order[orderPos + 1]]
			pathApi.blockedCursor =
				table.find(pathApi.watch, nextEntry) or 1
			return
		end
	end
	local anyPending = false
	for _, entry in pathApi.watch do
		if entry.supportPending ~= nil then
			anyPending = true
			break
		end
	end
	if not anyPending and not unstableMissing then
		pathApi.supportUnconfirmedWarned = false
	end
	pathApi.blockedCursor = firstDeferred ~= nil
		and nextCursor(firstDeferred) or 1
end
end -- do pathfinding

-- JSON polos HttpService (T11): tabel Luau array/dict string-key,
-- tanpa datatype/Instance (error jelas). Tabel kosong = "[]"
-- (semantik HttpService Roblox).
local jsonEncodeValue
jsonEncodeValue = function(value, seen)
	local t = type(value)
	if value == nil then return "null" end
	if t == "boolean" then return tostring(value) end
	if t == "number" then
		if value ~= value or value == math.huge
			or value == -math.huge then
			error("HttpService:JSONEncode: angka non-finite", 3)
		end
		return string.format("%.17g", value)
	end
	if t == "string" then return `"{jsonEscape(value)}"` end
	if t ~= "table" or typedData[value] ~= nil
		or proxyToRecord[value] ~= nil then
		error(`HttpService:JSONEncode: tipe {t} tidak bisa di-encode`, 3)
	end
	if seen[value] then
		error("HttpService:JSONEncode: tabel siklik", 3)
	end
	local count, maxIndex, isArray = 0, 0, true
	for key in value do
		count += 1
		if type(key) == "number" and key >= 1
			and key == math.floor(key) then
			maxIndex = math.max(maxIndex, key)
		else
			isArray = false
		end
	end
	seen[value] = true
	local out
	if count == 0 then
		out = "[]"
	elseif isArray and count == maxIndex then
		local parts = {}
		for i = 1, count do
			table.insert(parts, jsonEncodeValue(value[i], seen))
		end
		out = `[{table.concat(parts, ",")}]`
	else
		local keys = {}
		for key in value do
			if type(key) ~= "string" then
				seen[value] = nil
				error("HttpService:JSONEncode: kunci dict harus string", 3)
			end
			table.insert(keys, key)
		end
		table.sort(keys)
		local parts = {}
		for _, key in keys do
			table.insert(parts,
				`"{jsonEscape(key)}":{jsonEncodeValue(value[key], seen)}`)
		end
		out = `\{{table.concat(parts, ",")}\}`
	end
	seen[value] = nil
	return out
end

local function stripJsonMarkers(value)
	if type(value) ~= "table" then
		return value
	end
	local out = {}
	if value.__jsonArray ~= nil then
		for i = 1, value.__jsonArray do
			out[i] = stripJsonMarkers(value[i])
		end
	else
		for key, item in value do
			out[key] = stripJsonMarkers(item)
		end
	end
	return out
end

-- DataStore mock in-memory per konteks (T11 Tier 2): tidak
-- persisten, tidak menyeberang server/client, nilai plain table
-- di-deepcopy dua arah supaya mutasi caller tidak bocor.
local function deepcopyPlain(value, seen)
	if type(value) ~= "table" then
		if type(value) == "function" or type(value) == "thread" then
			error("DataStore: function/thread tidak bisa disimpan", 3)
		end
		return value
	end
	if typedData[value] ~= nil or proxyToRecord[value] ~= nil then
		error("DataStore: datatype/Instance tidak bisa disimpan", 3)
	end
	seen = seen or {}
	if seen[value] then
		error("DataStore: tabel siklik tidak bisa disimpan", 3)
	end
	seen[value] = true
	local out = {}
	for key, item in value do
		out[key] = deepcopyPlain(item, seen)
	end
	seen[value] = nil
	return out
end

local function makeDataStore(name)
	local data = {}
	local function keyOf(key)
		if type(key) ~= "string" or key == "" then
			error("DataStore: key harus string non-kosong", 3)
		end
		return key
	end
	local store = {
		GetAsync = function(_, key)
			return deepcopyPlain(data[keyOf(key)])
		end,
		SetAsync = function(_, key, value)
			data[keyOf(key)] = deepcopyPlain(value)
		end,
		UpdateAsync = function(_, key, transform)
			if type(transform) ~= "function" then
				error("DataStore:UpdateAsync: transform harus function", 3)
			end
			local old = deepcopyPlain(data[keyOf(key)])
			local new = transform(old)
			if new == nil then
				-- Semantik Roblox: return nil = batalkan update.
				return old
			end
			data[keyOf(key)] = deepcopyPlain(new)
			return deepcopyPlain(new)
		end,
		RemoveAsync = function(_, key)
			local old = data[keyOf(key)]
			data[keyOf(key)] = nil
			return deepcopyPlain(old)
		end,
		IncrementAsync = function(_, key, delta)
			local value = (data[keyOf(key)] or 0) + (delta or 1)
			data[keyOf(key)] = value
			return value
		end,
		OnUpdate = function()
			logTier2Once(`DataStore:OnUpdate:{name}`,
				"DataStore:OnUpdate",
				"mock in-memory satu konteks, callback tidak dipanggil")
		end,
	}
	return setmetatable(store, {
		__index = function(_, key)
			failTier3(`DataStore.{tostring(key)}`,
				"member DataStore di luar subset T11")
		end,
		__metatable = "The metatable is locked",
	})
end

local CLASS_METHODS = {
	-- UIPageLayout (slice41): transisi seketika,
	-- Animated/TweenTime disimpan saja.
	UIPageLayout = {
		Next = function(self)
			pathApi.page.step(
				assertRecord(self, "UIPageLayout:Next"), 1, "Next")
		end,
		Previous = function(self)
			pathApi.page.step(
				assertRecord(self, "UIPageLayout:Previous"),
				-1, "Previous")
		end,
		JumpTo = function(self, page)
			pathApi.page.jumpTo(
				assertRecord(self, "UIPageLayout:JumpTo"), page)
		end,
		JumpToIndex = function(self, index)
			pathApi.page.jumpToIndex(
				assertRecord(self, "UIPageLayout:JumpToIndex"),
				index)
		end,
	},
	-- TextBox editable (ADR-0054): CaptureFocus/ReleaseFocus
	-- adalah perintah ke host DOM lewat seq di snapshot GUI;
	-- IsFocused = state fokus host terakhir yang dilaporkan.
	TextBox = {
		CaptureFocus = function(self)
			local record = assertRecord(self, "TextBox:CaptureFocus")
			if record.destroyed then
				error("TextBox:CaptureFocus: TextBox sudah Destroy", 2)
			end
			record._focusSeq = (record._focusSeq or 0) + 1
			record._focusAction = "capture"
			-- IsFocused/CursorPosition langsung mencerminkan
			-- perintah fokus; event Focused tetap dari host
			-- saat input DOM benar-benar fokus.
			record._focusPending = true
			local text = getPropertyValue(record, "Text") or ""
			do
				local count = 0
				for i = 1, #text do
					local byte = string.byte(text, i)
					if byte < 128 or byte >= 192 then count += 1 end
				end
				setPropertyValue(record, "CursorPosition", count + 1)
			end
			markDirty(record, "CaptureFocus")
		end,
		ReleaseFocus = function(self, submitted)
			local record = assertRecord(self, "TextBox:ReleaseFocus")
			if record.destroyed then
				error("TextBox:ReleaseFocus: TextBox sudah Destroy", 2)
			end
			record._focusSeq = (record._focusSeq or 0) + 1
			record._focusAction = submitted == true
				and "releaseSubmitted" or "release"
			record._focusPending = false
			markDirty(record, "ReleaseFocus")
		end,
		IsFocused = function(self)
			local record = assertRecord(self, "TextBox:IsFocused")
			-- Hanya fokus terkonfirmasi host; CaptureFocus
			-- pending (tersembunyi) belum fokus.
			return record._guiFocused == true
		end,
	},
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
		-- Animasi lokal (ADR-0052): Humanoid:LoadAnimation
		-- mendelegasikan ke Animator anak (dibuat bila belum ada).
		LoadAnimation = function(self, source)
			local record = assertRecord(self, "Humanoid:LoadAnimation")
			return animationApi.loadForOwner(record, source)
		end,
		GetPlayingAnimationTracks = function(self)
			local record = assertRecord(self,
				"Humanoid:GetPlayingAnimationTracks")
			return animationApi.playingForOwner(record)
		end,
		TakeDamage = function(self, amount)
			local record = assertRecord(self, "Humanoid:TakeDamage")
			setPropertyValue(record, "Health",
				math.max(getPropertyValue(record, "Health") - num(amount, "TakeDamage amount"), 0))
		end,
		UnequipTools = function(self)
			local record = assertRecord(self, "Humanoid:UnequipTools")
			-- Tier 2: Tool di Character tidak dimodelkan sebagai
			-- equip fisik; tidak ada yang perlu dilepas.
			logTier2Once(`Humanoid:UnequipTools:{record.id}`,
				"Humanoid:UnequipTools",
				"stub Tier 2, equip Tool tidak dimodelkan")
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
			local old = moveState.byHumanoid[record]
			if old ~= nil then
				for i, queued in moveState.queue do
					if queued == old then
						table.remove(moveState.queue, i)
						break
					end
				end
			end
			moveState.byHumanoid[record] = request
			table.insert(moveState.queue, request)
		end,
	},
	Player = {
		UnequipTools = function(self)
			assertRecord(self, "Player:UnequipTools")
			logTier2Once("Player:UnequipTools", "Player:UnequipTools",
				"stub Tier 2, equip Tool tidak dimodelkan")
		end,
		LoadCharacter = function(self)
			assertRecord(self, "Player:LoadCharacter")
			-- Respawn di posisi HRP sekarang; host bridge menyinkronkan
			-- controller pada flush berikutnya (teleport dirty).
			local pos = hrpRecord and typedData[getPropertyValue(hrpRecord, "CFrame")]
				or { x = 0, y = 5, z = 0 }
			respawnCharacter(pos.x, pos.y, pos.z)
		end,
	},
	-- T11: PivotTo/GetPivot Model + BasePart. Model tanpa part:
	-- pivot origin tersimpan, PivotTo hanya menggeser pivot.
	Model = {
		PivotTo = function(self, target)
			pivotTo(assertRecord(self, "Model:PivotTo"), target)
		end,
		GetPivot = function(self)
			return modelPivot(assertRecord(self, "Model:GetPivot"))
		end,
		MoveTo = function(self, position)
			local record = assertRecord(self, "Model:MoveTo")
			local pos = type(position) == "table"
				and typedData[position] or nil
			if pos == nil or pos.kind ~= "Vector3" then
				error("Model:MoveTo: argumen harus Vector3", 2)
			end
			local pivot = typedData[modelPivot(record)]
			pivotTo(record, makeCFrame(pos.x, pos.y, pos.z,
				table.clone(pivot.r)))
		end,
		GetBoundingBox = function(self)
			local record = assertRecord(self, "Model:GetBoundingBox")
			-- AABB dunia semua descendant BasePart (rotasi part =
			-- AABB pembungkus), CFrame identitas di pusat.
			local minX, minY, minZ = math.huge, math.huge, math.huge
			local maxX, maxY, maxZ = -math.huge, -math.huge, -math.huge
			local any = false
			for _, part in descendantsOf(record) do
				if isAClass(part.className, "BasePart")
					and not part.destroyed then
					any = true
					local cf = typedData[
						getPropertyValue(part, "CFrame")]
					local size = typedData[
						getPropertyValue(part, "Size")]
					local r = cf.r
					local hx = (math.abs(r[1]) * size.x
						+ math.abs(r[2]) * size.y
						+ math.abs(r[3]) * size.z) / 2
					local hy = (math.abs(r[4]) * size.x
						+ math.abs(r[5]) * size.y
						+ math.abs(r[6]) * size.z) / 2
					local hz = (math.abs(r[7]) * size.x
						+ math.abs(r[8]) * size.y
						+ math.abs(r[9]) * size.z) / 2
					minX = math.min(minX, cf.x - hx)
					maxX = math.max(maxX, cf.x + hx)
					minY = math.min(minY, cf.y - hy)
					maxY = math.max(maxY, cf.y + hy)
					minZ = math.min(minZ, cf.z - hz)
					maxZ = math.max(maxZ, cf.z + hz)
				end
			end
			if not any then
				return modelPivot(record),
					makeTyped("Vector3", { x = 0, y = 0, z = 0 })
			end
			return makeCFrame((minX + maxX) / 2, (minY + maxY) / 2,
					(minZ + maxZ) / 2),
				makeTyped("Vector3", { x = maxX - minX,
					y = maxY - minY, z = maxZ - minZ })
		end,
	},
	BasePart = {
		PivotTo = function(self, target)
			pivotTo(assertRecord(self, "BasePart:PivotTo"), target)
		end,
		GetPivot = function(self)
			local record = assertRecord(self, "BasePart:GetPivot")
			return getPropertyValue(record, "CFrame")
		end,
	},
	Workspace = {
		Raycast = function(self, origin, direction, params)
			return raycastWorkspace(
				assertRecord(self, "Workspace:Raycast"),
				origin, direction, params)
		end,
		GetServerTimeNow = function(self)
			assertRecord(self, "Workspace:GetServerTimeNow")
			return virtualTime
		end,
	},
	BindableEvent = {
		Fire = function(self, ...)
			local record = assertRecord(self, "BindableEvent:Fire")
			getSignal(record, "Event"):Fire(...)
		end,
	},
	BindableFunction = {
		Invoke = function(self, ...)
			local record = assertRecord(self, "BindableFunction:Invoke")
			if record._onInvoke == nil then
				-- Roblox yield selamanya; runner error jelas.
				error(`BindableFunction "{record.name}": `
					.. "OnInvoke belum di-set", 2)
			end
			return record._onInvoke(...)
		end,
	},
	-- Sound lokal (ADR-0051): perintah masuk dirty host sebagai
	-- key Play/Stop/Pause/Resume; Playing/IsPaused/TimePosition
	-- adalah state Luau yang terlihat script. Tanpa aset lokal
	-- host mencatat placeholder, perintah tetap tidak error.
	Sound = {
		Play = function(self)
			local record = assertRecord(self, "Sound:Play")
			record._soundMethod = true
			if record.destroyed then
				error("Sound:Play: instance is destroyed", 2)
			end
			setPropertyValue(record, "IsPaused", false)
			setPropertyValue(record, "Playing", true)
			record._soundMethod = nil
			record._soundOps = record._soundOps or {}
			table.insert(record._soundOps, "Play")
			markDirty(record, "Play")
			fireSignal(record, "Played",
				getPropertyValue(record, "SoundId"))
		end,
		Stop = function(self)
			local record = assertRecord(self, "Sound:Stop")
			record._soundMethod = true
			if record.destroyed then
				error("Sound:Stop: instance is destroyed", 2)
			end
			setPropertyValue(record, "Playing", false)
			setPropertyValue(record, "IsPaused", false)
			setPropertyValue(record, "TimePosition", 0)
			record._soundMethod = nil
			record._soundOps = record._soundOps or {}
			table.insert(record._soundOps, "Stop")
			markDirty(record, "Stop")
			fireSignal(record, "Stopped",
				getPropertyValue(record, "SoundId"))
		end,
		Pause = function(self)
			local record = assertRecord(self, "Sound:Pause")
			record._soundMethod = true
			if record.destroyed then
				error("Sound:Pause: instance is destroyed", 2)
			end
			if not getPropertyValue(record, "Playing") then
				record._soundMethod = nil
				return
			end
			setPropertyValue(record, "IsPaused", true)
			setPropertyValue(record, "Playing", false)
			record._soundMethod = nil
			record._soundOps = record._soundOps or {}
			table.insert(record._soundOps, "Pause")
			markDirty(record, "Pause")
			fireSignal(record, "Paused",
				getPropertyValue(record, "SoundId"))
		end,
		Resume = function(self)
			local record = assertRecord(self, "Sound:Resume")
			record._soundMethod = true
			if record.destroyed then
				error("Sound:Resume: instance is destroyed", 2)
			end
			if not getPropertyValue(record, "IsPaused") then
				record._soundMethod = nil
				return
			end
			setPropertyValue(record, "IsPaused", false)
			setPropertyValue(record, "Playing", true)
			record._soundMethod = nil
			record._soundOps = record._soundOps or {}
			table.insert(record._soundOps, "Resume")
			markDirty(record, "Resume")
			fireSignal(record, "Resumed",
				getPropertyValue(record, "SoundId"))
		end,
	},
	ParticleEmitter = {
		-- Emit nyata (ADR-0049): burst diantrekan ke dirty host;
		-- beberapa Emit satu frame terakumulasi, cap renderer.
		Emit = function(self, count)
			local record = assertRecord(self, "ParticleEmitter:Emit")
			if record.destroyed then
				error("ParticleEmitter:Emit: instance is destroyed", 2)
			end
			local n = count == nil and 1 or count
			if type(n) ~= "number" or n ~= n or n == math.huge
				or n == -math.huge then
				error("ParticleEmitter:Emit: count harus angka finite", 2)
			end
			n = math.clamp(math.floor(n), 0, 10000)
			if n > 0 then
				record._emitQueue = math.min(
					(record._emitQueue or 0) + n, 10000)
				markDirty(record, "Emit")
			end
		end,
	},
	-- Animasi lokal (ADR-0052): implementasi di animationApi
	-- (diisi sesudah newRecord).
	Animator = {
		LoadAnimation = function(self, source)
			local record = assertRecord(self, "Animator:LoadAnimation")
			return animationApi.load(record, source)
		end,
		GetPlayingAnimationTracks = function(self)
			local record = assertRecord(self,
				"Animator:GetPlayingAnimationTracks")
			return animationApi.playing(record)
		end,
		GetAnimationTrackByName = function(self, name)
			local record = assertRecord(self,
				"Animator:GetAnimationTrackByName")
			return animationApi.trackByName(record, name)
		end,
	},
	AnimationController = {
		LoadAnimation = function(self, source)
			local record = assertRecord(self,
				"AnimationController:LoadAnimation")
			return animationApi.loadForOwner(record, source)
		end,
		GetPlayingAnimationTracks = function(self)
			local record = assertRecord(self,
				"AnimationController:GetPlayingAnimationTracks")
			return animationApi.playingForOwner(record)
		end,
	},
	AnimationTrack = {
		Play = function(self, fadeTime, weight, speed)
			local record = assertRecord(self, "AnimationTrack:Play")
			animationApi.play(record, fadeTime, weight, speed)
		end,
		Stop = function(self, fadeTime)
			local record = assertRecord(self, "AnimationTrack:Stop")
			animationApi.stop(record, fadeTime)
		end,
		AdjustSpeed = function(self, speed)
			local record = assertRecord(self,
				"AnimationTrack:AdjustSpeed")
			animationApi.adjustSpeed(record, speed)
		end,
		AdjustWeight = function(self, weight, fadeTime)
			local record = assertRecord(self,
				"AnimationTrack:AdjustWeight")
			animationApi.adjustWeight(record, weight, fadeTime)
		end,
		GetMarkerReachedSignal = function(self, name)
			local record = assertRecord(self,
				"AnimationTrack:GetMarkerReachedSignal")
			return animationApi.markerSignal(record, name)
		end,
		GetTimeOfKeyframe = function(self, name)
			local record = assertRecord(self,
				"AnimationTrack:GetTimeOfKeyframe")
			return animationApi.timeOfKeyframe(record, name)
		end,
	},
	KeyframeSequence = {
		GetKeyframes = function(self)
			local record = assertRecord(self,
				"KeyframeSequence:GetKeyframes")
			return animationApi.keyframes(record)
		end,
		AddKeyframe = function(self, keyframe)
			local record = assertRecord(self,
				"KeyframeSequence:AddKeyframe")
			animationApi.addKeyframe(record, keyframe)
		end,
		RemoveKeyframe = function(self, keyframe)
			local record = assertRecord(self,
				"KeyframeSequence:RemoveKeyframe")
			animationApi.removeKeyframe(record, keyframe)
		end,
	},
	Keyframe = {
		AddMarker = function(self, name, value)
			local record = assertRecord(self, "Keyframe:AddMarker")
			return animationApi.addMarker(record, name, value)
		end,
		GetMarkers = function(self)
			local record = assertRecord(self, "Keyframe:GetMarkers")
			return animationApi.markers(record)
		end,
		RemoveMarker = function(self, name)
			local record = assertRecord(self, "Keyframe:RemoveMarker")
			animationApi.removeMarker(record, name)
		end,
	},
	Tool = {
		Activate = function(self)
			local record = assertRecord(self, "Tool:Activate")
			logTier2Once(`Tool:Activate:{record.id}`, "Tool:Activate",
				"stub Tier 2, equip/aktivasi Tool tidak dimodelkan")
		end,
		Deactivate = function(self)
			local record = assertRecord(self, "Tool:Deactivate")
			logTier2Once(`Tool:Deactivate:{record.id}`,
				"Tool:Deactivate",
				"stub Tier 2, equip/aktivasi Tool tidak dimodelkan")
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
	tween._completed:Fire(enumItem("PlaybackState", stateName))
end

cancelTweensFor = function(record)
	for _, tween in table.clone(activeTweens) do
		if tween._record == record then
			finishTween(tween, "Cancelled")
		end
	end
end

local function tweenPlay(tween)
	if tween._destroyed then error("Tween:Play: tween sudah Destroy", 3) end
	if tween._state == "Playing" or tween._state == "Delayed" then return end
	if tween._record.destroyed then
		finishTween(tween, "Cancelled")
		return
	end
	if tween._state == "Paused" then
		tween._state = "Playing"
		if not table.find(activeTweens, tween) then
			table.insert(activeTweens, tween)
		end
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
			and (other._state == "Playing" or other._state == "Paused"
				or other._state == "Delayed") then
			for key in tween._goals do
				if other._goals[key] ~= nil then
					finishTween(other, "Cancelled")
					break
				end
			end
		end
	end
	tween._state = tween._delayLeft > 0 and "Delayed" or "Playing"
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
				or kindGoal == "UDim2" or kindGoal == "Rect"
				or kindGoal == "NumberRange") then
			error(`TweenService:Create: goal {tostring(key)} tipe {kindGoal} tidak cocok {kindCurrent} / tidak bisa di-tween`, 3)
		end
		if kindGoal == "number" and (goal ~= goal or goal == math.huge
				or goal == -math.huge) then
			error(`TweenService:Create: goal {tostring(key)} harus finite`, 3)
		end
		goalCopy[key] = goal
	end
	if not any then error("TweenService:Create: propertyTable kosong", 3) end
	local tween = {
		_record = record, _info = info, _goals = goalCopy, _starts = {},
		_state = "Begin", _elapsed = 0, _delayLeft = 0,
		_destroyed = false,
		_completed = SignalClass.new(), _name = "Tween",
	}
	local tweenPlayMethod = function(self) tweenPlay(self) end
	local tweenPause = function(self)
		-- Kontrak slice22/ADR-0059: Pause saat Delayed no-op, countdown jalan.
		if self._state == "Playing" then
			self._state = "Paused"
		end
	end
	local tweenCancel = function(self)
		if self._state == "Playing" or self._state == "Paused"
			or self._state == "Delayed" or self._state == "Begin" then
			finishTween(self, "Cancelled")
		end
	end
	local tweenIsA = function(_, className)
		return className == "Tween" or className == "TweenBase"
			or className == "Instance"
			or className == "Object"
	end
	local tweenDestroy = function(self)
		if self._destroyed then return end
		self._destroyed = true
		if self._state == "Playing" or self._state == "Paused"
			or self._state == "Delayed" or self._state == "Begin" then
			finishTween(self, "Cancelled")
		end
		for _, conn in table.clone(self._completed._connections) do
			conn:Disconnect()
		end
	end
	return setmetatable(tween, {
		__index = function(self, key)
			if key == "PlaybackState" then
				return enumItem("PlaybackState", rawget(self, "_state"))
			elseif key == "ClassName" then
				return "Tween"
			elseif key == "Name" then
				return rawget(self, "_name")
			elseif key == "Completed" then
				return rawget(self, "_completed")
			elseif key == "Play" then return tweenPlayMethod
			elseif key == "Pause" then return tweenPause
			elseif key == "Cancel" then return tweenCancel
			elseif key == "IsA" then return tweenIsA
			elseif key == "Destroy" then return tweenDestroy
			end
			failTier3(`Tween.{tostring(key)}`, "member Tween di luar subset slice22")
		end,
		__newindex = function(self, key, value)
			if key == "ClassName" or key == "PlaybackState"
				or key == "Completed" then
				error(`Tween.{key} read-only`, 2)
			elseif key == "Name" then
				if type(value) ~= "string" then
					error("Tween.Name harus string", 2)
				end
				rawset(self, "_name", value)
				return
			end
			failTier3(`Tween.{tostring(key)}`,
				"member Tween di luar subset slice22")
		end,
		__metatable = "The metatable is locked",
	})
end

local function updateTweens(dt)
	for _, tween in table.clone(activeTweens) do
		if tween._state ~= "Playing" and tween._state ~= "Delayed" then continue end
		if tween._record.destroyed then
			finishTween(tween, "Cancelled")
			continue
		end
		local remaining = dt
		if tween._delayLeft > 0 then
			local used = math.min(tween._delayLeft, remaining)
			tween._delayLeft -= used
			remaining -= used
			if tween._delayLeft <= 0 then tween._state = "Playing" end
			if tween._delayLeft > 0 then continue end
			if remaining <= 0 and tween._info.time > 0 then continue end
		end
		local info = tween._info
		tween._elapsed += remaining
		local duration = math.max(info.time, 1e-9)
		local totalCycles = info.repeatCount < 0 and math.huge
			or info.repeatCount + 1
		local cycleFloat = tween._elapsed / duration
		local finished = info.time <= 0 or cycleFloat >= totalCycles
		local cycle = info.time <= 0
			and (totalCycles == math.huge and 0 or totalCycles - 1)
			or math.min(math.floor(cycleFloat), totalCycles - 1)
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
	-- T11: jam virtual + RunService frame signals di fase yang
	-- sama, sesudah tween. Stepped(time, dt), Heartbeat(dt),
	-- RenderStepped(dt) — ketiganya di kedua konteks (dokumen di
	-- blok T11). BindToRenderStep callback ikut di sini.
	virtualTime += dt
	-- TouchLongPress UIS slice59: sentuhan ditahan
	-- >=0,5 dtk virtual tanpa bergerak >12px per sumbu
	-- (ambang moved TouchTap UIS yang sama) memancarkan
	-- Begin tepat sekali per sentuhan, sebelum sinyal
	-- frame step ini. Ambang/urutan pilihan lokal;
	-- paritas Studio belum terverifikasi. Snapshot:
	-- callback boleh mengakhiri sentuhan lain.
	local uis = serviceRecords.UserInputService
	if uis ~= nil then
		local heldSnapshot = table.clone(inputState.held)
		for _, held in heldSnapshot do
			if held.typeName == "Touch"
				and not held.moved
				and not held.longPress
				and virtualTime - held.startedAt >= 0.5
				and inputState.heldByKey[held.key] == held then
				-- Tandai sebelum Fire: callback re-entrant
				-- tidak memancarkan Begin kedua.
				held.longPress = true
				-- Klasifikasi eksklusif (Dot PR131 P2):
				-- gesture yang sudah Begin long-press bukan
				-- tap lagi, termasuk lepas tepat 0,5 dtk
				-- (syarat tap UIS <=0,5). Marker bertahan
				-- sesudah End/Cancel mengosongkan longPress.
				held.longPressBegan = true
				-- Sibling GuiObject TouchTap: tandai record
				-- ownership sentuhan GUI ini supaya fase tap
				-- DomHud di batas 0,5 tidak fire juga.
				-- Snapshot owner sebelum callback UIS untuk
				-- TouchLongPress GuiObject slice63.
				local guiId, tapOwner = inputApi
					.guiLongPressOwner(held)
				if tapOwner ~= nil then
					tapOwner.longPress = true
				end
				fireSignal(uis, "TouchLongPress",
					{ makeTyped("Vector2",
						{ x = held.x, y = held.y }) },
					enumItem("UserInputState", "Begin"),
					held.longPressProcessed == true)
				-- Callback UIS boleh mengakhiri sentuhan
				-- ini (terminal End/Cancel sudah fire
				-- GuiObject-nya): Begin GuiObject hanya
				-- bila long-press ini masih aktif.
				if held.longPress
					and inputState.heldByKey[held.key]
						== held then
					inputApi.fireGuiLongPress(held,
						held.x, held.y, "Begin",
						guiId, tapOwner)
				end
			end
		end
	end
	updateTweens(dt)
	pathApi.checkBlocked()
	local runService = serviceRecords.RunService
	if runService ~= nil then
		fireSignal(runService, "Stepped", virtualTime, dt)
		fireSignal(runService, "Heartbeat", dt)
		fireSignal(runService, "RenderStepped", dt)
	end
	local callbacks = {}
	for _, entry in renderStepCallbacks do
		table.insert(callbacks, entry)
	end
	table.sort(callbacks, function(a, b)
		return a.priority < b.priority
	end)
	for _, entry in callbacks do
		task.spawn(entry.fn, dt)
	end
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
			EnumItem = true, Font = true,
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
	replicationState.mark(record, "attr", name)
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
		and name ~= "AbsoluteSize" and name ~= "AbsolutePosition"
		and name ~= "AbsoluteContentSize"
		and name ~= "AbsoluteCanvasSize"
		and name ~= "AbsoluteWindowSize"
		and name ~= "TextBounds" and name ~= "TextFits"
		and name ~= "WorldPivot" and name ~= "WorldPosition"
		and not (name == "ViewportSize" and record.className == "Camera")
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
		BindToClose = function(self, callback)
			assertRecord(self, "game:BindToClose")
			if type(callback) ~= "function" then
				error("game:BindToClose: argumen harus function", 2)
			end
			-- Tier 2: runner tidak punya fase shutdown; callback
			-- disimpan, tidak pernah dipanggil (save Desa tetap
			-- jalan lewat PlayerRemoving/interval).
			table.insert(bindToCloseCallbacks, callback)
			logTier2Once("game:BindToClose", "game:BindToClose",
				"stub Tier 2, callback shutdown tidak dipanggil")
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
		BindToRenderStep = function(self, name, priority, callback)
			assertRecord(self, "RunService:BindToRenderStep")
			if type(name) ~= "string" or type(callback) ~= "function" then
				error("RunService:BindToRenderStep: "
					.. "name string + callback function", 2)
			end
			renderStepCallbacks[name] = {
				priority = type(priority) == "number" and priority or 0,
				fn = callback,
			}
		end,
		UnbindFromRenderStep = function(self, name)
			assertRecord(self, "RunService:UnbindFromRenderStep")
			renderStepCallbacks[name] = nil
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
		GetValue = function(self, alpha, style, direction)
			assertRecord(self, "TweenService:GetValue")
			if type(alpha) ~= "number" or alpha ~= alpha
				or alpha == math.huge or alpha == -math.huge then
				error("TweenService:GetValue: alpha harus number finite", 2)
			end
			local styleData = type(style) == "table" and typedData[style] or nil
			if styleData == nil or styleData.kind ~= "EnumItem"
				or styleData.enumName ~= "EasingStyle" then
				error("TweenService:GetValue: easingStyle harus Enum.EasingStyle", 2)
			end
			local dirData = type(direction) == "table" and typedData[direction] or nil
			if dirData == nil or dirData.kind ~= "EnumItem"
				or dirData.enumName ~= "EasingDirection" then
				error("TweenService:GetValue: easingDirection harus Enum.EasingDirection", 2)
			end
			return easeAlpha(styleData.name, dirData.name,
				math.clamp(alpha, 0, 1))
		end,
	},
	-- T11 service audit Desa --------------------------------------
	DataStoreService = {
		GetDataStore = function(self, name, scope)
			assertRecord(self, "DataStoreService:GetDataStore")
			if type(name) ~= "string" or name == "" then
				error("GetDataStore: name harus string non-kosong", 2)
			end
			local key = name .. "\0" .. tostring(scope or "")
			local store = dataStoreMocks[key]
			if store == nil then
				store = makeDataStore(name)
				dataStoreMocks[key] = store
				logTier2Once(`DataStoreService:GetDataStore:{key}`,
					"DataStoreService:GetDataStore",
					`mock in-memory "{name}" per konteks, `
						.. "tidak persisten/tidak menyeberang konteks")
			end
			return store
		end,
		GetOrderedDataStore = function(self, name, scope)
			-- Ordered subset = mock yang sama (tanpa GetSortedAsync).
			return SERVICE_METHODS.DataStoreService.GetDataStore(
				self, name, scope)
		end,
	},
	HttpService = {
		JSONEncode = function(self, value)
			assertRecord(self, "HttpService:JSONEncode")
			return jsonEncodeValue(value, {})
		end,
		JSONDecode = function(self, text)
			assertRecord(self, "HttpService:JSONDecode")
			if type(text) ~= "string" then
				error("HttpService:JSONDecode: argumen harus string", 2)
			end
			return stripJsonMarkers(jsonDecode(text))
		end,
		GenerateGUID = function(self, wrapInCurlyBraces)
			assertRecord(self, "HttpService:GenerateGUID")
			-- Pseudo-GUID deterministik dari jam virtual+counter;
			-- cukup untuk id lokal, bukan kriptografis.
			guidCounter += 1
			local guid = string.format(
				"%08x-%04x-4%03x-%04x-%012x",
				math.floor(virtualTime * 1000) % 0x100000000,
				guidCounter % 0x10000, guidCounter % 0x1000,
				0x8000 + guidCounter % 0x4000,
				(guidCounter * 2654435761) % 0x1000000000000)
			return wrapInCurlyBraces and ("{" .. guid .. "}") or guid
		end,
		UrlEncode = function(self, text)
			assertRecord(self, "HttpService:UrlEncode")
			return (tostring(text):gsub("[^%w%-_%.~]",
				function(ch)
					return string.format("%%%02X", string.byte(ch))
				end))
		end,
		-- GetAsync/PostAsync/RequestAsync: network = cut list,
		-- tetap Tier 3 lewat member tak dikenal.
	},
	ContentProvider = {
		PreloadAsync = function(self, assets, callback)
			assertRecord(self, "ContentProvider:PreloadAsync")
			logTier2Once("ContentProvider:PreloadAsync",
				"ContentProvider:PreloadAsync",
				"stub Tier 2, aset tidak dimuat, langsung selesai")
			if type(callback) == "function"
				and type(assets) == "table" then
				for _, asset in assets do
					task.spawn(callback, asset,
						enumItem("AssetFetchStatus", "Success"))
				end
			end
		end,
	},
	GuiService = {
		-- slice72: batasi kandidat seleksi navigasi
		-- (auto-select/geometris/NextSelection) ke
		-- turunan parent terdaftar; assign eksplisit
		-- SelectedObject tidak digate. Nama sama
		-- menggantikan parent sebelumnya.
		AddSelectionParent = function(self, name, parent)
			assertRecord(self, "GuiService:AddSelectionParent")
			if type(name) ~= "string" or name == "" then
				error("AddSelectionParent nama harus string "
					.. "tidak kosong")
			end
			local record = parent ~= nil
				and proxyToRecord[parent] or nil
			if record == nil or record.destroyed then
				error("AddSelectionParent parent harus "
					.. "Instance hidup")
			end
			pathApi.selectionParents[name] = record
		end,
		RemoveSelectionParent = function(self, name)
			assertRecord(self,
				"GuiService:RemoveSelectionParent")
			if type(name) ~= "string" or name == "" then
				error("RemoveSelectionParent nama harus "
					.. "string tidak kosong")
			end
			pathApi.selectionParents[name] = nil
		end,
		GetGuiInset = function(self)
			assertRecord(self, "GuiService:GetGuiInset")
			return makeTyped("Vector2", { x = 0, y = 0 }), makeTyped("Vector2", { x = 0, y = 0 })
		end,
		-- slice81: host web bukan konsol/TV sepuluh
		-- kaki; selalu false lokal (paritas Studio
		-- belum terverifikasi, tidak ada sinyal
		-- platform konsol di host ini).
		IsTenFootInterface = function(self)
			assertRecord(self,
				"GuiService:IsTenFootInterface")
			return false
		end,
	},
	UserInputService = {
		-- Slice18 (ADR-0055): implementasi di inputApi (diisi
		-- sesudah PlayerGui ada, untuk tombol sentuh CAS).
		IsKeyDown = function(self, keyCode)
			assertRecord(self, "UserInputService:IsKeyDown")
			return inputApi.isKeyDown(keyCode)
		end,
		IsMouseButtonPressed = function(self, button)
			assertRecord(self,
				"UserInputService:IsMouseButtonPressed")
			return inputApi.isMouseButtonPressed(button)
		end,
		GetMouseLocation = function(self)
			assertRecord(self, "UserInputService:GetMouseLocation")
			return makeTyped("Vector2",
				{ x = inputState.mouse.x, y = inputState.mouse.y })
		end,
		GetMouseDelta = function(self)
			assertRecord(self, "UserInputService:GetMouseDelta")
			return makeTyped("Vector2",
				{ x = inputState.delta.x, y = inputState.delta.y })
		end,
		GetKeysPressed = function(self)
			assertRecord(self, "UserInputService:GetKeysPressed")
			return inputApi.keysPressed()
		end,
		GetMouseButtonsPressed = function(self)
			assertRecord(self,
				"UserInputService:GetMouseButtonsPressed")
			return inputApi.mouseButtonsPressed()
		end,
		GetLastInputType = function(self)
			assertRecord(self, "UserInputService:GetLastInputType")
			return enumItem("UserInputType", inputState.lastType)
		end,
		GetConnectedGamepads = function(self)
			assertRecord(self,
				"UserInputService:GetConnectedGamepads")
			return inputApi.connectedGamepads()
		end,
		GetGamepadState = function(self, gamepad)
			assertRecord(self, "UserInputService:GetGamepadState")
			return inputApi.gamepadState(gamepad)
		end,
		IsGamepadButtonDown = function(self, gamepad, keyCode)
			assertRecord(self,
				"UserInputService:IsGamepadButtonDown")
			return inputApi.isGamepadButtonDown(gamepad, keyCode)
		end,
		GetFocusedTextBox = function(self)
			assertRecord(self, "UserInputService:GetFocusedTextBox")
			local record = inputState.focusedTextBox
			if record == nil or record.destroyed then return nil end
			return record.proxy
		end,
	},
	ContextActionService = {
		BindAction = function(self, name, fn, createTouchButton, ...)
			assertRecord(self, "ContextActionService:BindAction")
			return inputApi.bind(name, fn, createTouchButton,
				2000, { ... })
		end,
		BindActionAtPriority = function(self, name, fn,
			createTouchButton, priority, ...)
			assertRecord(self,
				"ContextActionService:BindActionAtPriority")
			return inputApi.bind(name, fn, createTouchButton,
				priority, { ... })
		end,
		UnbindAction = function(self, name)
			assertRecord(self, "ContextActionService:UnbindAction")
			return inputApi.unbind(name)
		end,
		UnbindAllActions = function(self)
			assertRecord(self,
				"ContextActionService:UnbindAllActions")
			return inputApi.unbindAll()
		end,
		GetBoundActionInfo = function(self, name)
			assertRecord(self,
				"ContextActionService:GetBoundActionInfo")
			return inputApi.boundInfo(name)
		end,
		GetAllBoundActionInfo = function(self)
			assertRecord(self,
				"ContextActionService:GetAllBoundActionInfo")
			return inputApi.allBoundInfo()
		end,
		SetTitle = function(self, name, title)
			assertRecord(self, "ContextActionService:SetTitle")
			return inputApi.setButtonField(name, "title", title)
		end,
		SetDescription = function(self, name, description)
			assertRecord(self,
				"ContextActionService:SetDescription")
			return inputApi.setButtonField(name, "description",
				description)
		end,
		SetImage = function(self, name, image)
			assertRecord(self, "ContextActionService:SetImage")
			return inputApi.setButtonField(name, "image", image)
		end,
		SetPosition = function(self, name, position)
			assertRecord(self, "ContextActionService:SetPosition")
			return inputApi.setButtonField(name, "position",
				position)
		end,
		GetButton = function(self, name)
			assertRecord(self, "ContextActionService:GetButton")
			return inputApi.getButton(name)
		end,
	},
	PathfindingService = {
		CreatePath = function(self, agentParams)
			assertRecord(self, "PathfindingService:CreatePath")
			return pathApi.createPath(agentParams)
		end,
	},
	StarterGui = {
		-- slice74: state lokal nyata (bukan stub
		-- selalu true); CoreGui Roblox tetap tidak
		-- dirender host. Set hanya konteks client
		-- (Roblox: LocalScript), validasi sebelum
		-- mutasi/sinyal, nilai sama tanpa sinyal,
		-- CoreGuiChangedSignal sekali per tipe
		-- individual yang berubah.
		SetCoreGuiEnabled = function(self, coreGuiType, enabled)
			local record = assertRecord(self,
				"StarterGui:SetCoreGuiEnabled")
			if CONTEXT_NAME ~= "client" then
				error("StarterGui:SetCoreGuiEnabled "
					.. "must be called from a local script", 2)
			end
			local name = pathApi.coreGuiName(coreGuiType,
				"StarterGui:SetCoreGuiEnabled")
			if type(enabled) ~= "boolean" then
				error("StarterGui:SetCoreGuiEnabled "
					.. "enabled harus boolean", 2)
			end
			logTier2Once("StarterGui:SetCoreGuiEnabled",
				"StarterGui:SetCoreGuiEnabled",
				"state Tier 2 lokal, core GUI Roblox "
					.. "tidak dirender host")
			local changed = {}
			for _, item in pathApi.coreGuiOrder do
				if (name == "All" or name == item)
					and pathApi.coreGuiEnabled[item]
						~= enabled then
					pathApi.coreGuiEnabled[item] = enabled
					pathApi.coreGuiVersion[item] += 1
					table.insert(changed, {
						name = item,
						version =
							pathApi.coreGuiVersion[item],
					})
				end
			end
			for _, entry in changed do
				-- Callback sinyal bisa menulis balik
				-- tipe yang belum diumumkan, termasuk
				-- flip dua kali kembali ke boolean
				-- batch; versi membedakan notifikasi
				-- basi dari yang masih aktif (tulis
				-- balik sudah fire sendiri).
				if pathApi.coreGuiVersion[entry.name]
					== entry.version then
					fireSignal(record,
						"CoreGuiChangedSignal",
						enumItem("CoreGuiType",
							entry.name),
						enabled)
				end
			end
		end,
		GetCoreGuiEnabled = function(self, coreGuiType)
			assertRecord(self,
				"StarterGui:GetCoreGuiEnabled")
			local name = pathApi.coreGuiName(coreGuiType,
				"StarterGui:GetCoreGuiEnabled")
			if name ~= "All" then
				return pathApi.coreGuiEnabled[name]
			end
			for _, item in pathApi.coreGuiOrder do
				if not pathApi.coreGuiEnabled[item] then
					return false
				end
			end
			return true
		end,
		-- slice75: registry lokal nyata; Set hanya
		-- client, validasi sebelum mutasi, notifikasi
		-- antre lokal tanpa render/callback host.
		SetCore = function(self, name, value)
			assertRecord(self, "StarterGui:SetCore")
			if CONTEXT_NAME ~= "client" then
				error("StarterGui:SetCore "
					.. "must be called from a local script", 2)
			end
			logTier2Once("StarterGui:SetCore",
				"StarterGui:SetCore",
				"state Tier 2 lokal, core GUI Roblox "
					.. "tidak dirender host")
			pathApi.coreSet(name, value)
		end,
		GetCore = function(self, name)
			assertRecord(self, "StarterGui:GetCore")
			logTier2Once("StarterGui:GetCore",
				"StarterGui:GetCore",
				"state Tier 2 lokal, core GUI Roblox "
					.. "tidak dirender host")
			return pathApi.coreGet(name)
		end,
		-- slice80: handler SetCore/GetCore kustom;
		-- hanya client seperti SetCore, validasi +
		-- cap sebelum mutasi (pathApi.coreRegister).
		RegisterSetCore = function(self, name, callback)
			assertRecord(self,
				"StarterGui:RegisterSetCore")
			if CONTEXT_NAME ~= "client" then
				error("StarterGui:RegisterSetCore "
					.. "must be called from a local script", 2)
			end
			pathApi.coreRegister("set", name, callback)
		end,
		RegisterGetCore = function(self, name, callback)
			assertRecord(self,
				"StarterGui:RegisterGetCore")
			if CONTEXT_NAME ~= "client" then
				error("StarterGui:RegisterGetCore "
					.. "must be called from a local script", 2)
			end
			pathApi.coreRegister("get", name, callback)
		end,
	},
	PlayerGui = {
		-- slice78: GuiObject di titik (x, y) viewport
		-- GUI; urutan/klip pilihan lokal (lihat
		-- pathApi.guiObjectsAtPosition), argumen
		-- harus number finite.
		GetGuiObjectsAtPosition = function(self, x, y)
			local record = assertRecord(self,
				"PlayerGui:GetGuiObjectsAtPosition")
			if type(x) ~= "number" or x ~= x
				or x == math.huge or x == -math.huge
				or type(y) ~= "number" or y ~= y
				or y == math.huge or y == -math.huge then
				error("PlayerGui:GetGuiObjectsAtPosition "
					.. "x/y harus number finite", 2)
			end
			return pathApi.guiObjectsAtPosition(
				record, x, y)
		end,
		-- slice79: GuiObject beririsan lingkaran
		-- (x, y, radius); radius number finite >= 0.
		GetGuiObjectsInCircle = function(self, x, y,
				radius)
			local record = assertRecord(self,
				"PlayerGui:GetGuiObjectsInCircle")
			if type(x) ~= "number" or x ~= x
				or x == math.huge or x == -math.huge
				or type(y) ~= "number" or y ~= y
				or y == math.huge or y == -math.huge
				or type(radius) ~= "number"
				or radius ~= radius or radius < 0
				or radius == math.huge then
				error("PlayerGui:GetGuiObjectsInCircle "
					.. "x/y/radius harus number finite "
					.. "radius >= 0", 2)
			end
			return pathApi.guiObjectsInCircle(
				record, x, y, radius)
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
			elseif key == "CurrentPage"
				and record.className == "UIPageLayout" then
				-- Efektif (slice41): tersimpan valid, atau
				-- halaman pertama, atau nil tanpa halaman.
				local effective = pathApi.page.effective(record)
				return effective ~= nil and effective.proxy or nil
			elseif key == "ClassName" then
				return record.className
			elseif key == "Parent" then
				return record.parent and record.parent.proxy or nil
			elseif eventAllowed(record, key) then
				return getSignal(record, key)
			elseif record.className == "AnimationTrack"
				and key == "TimePosition" then
				-- Ekstrapolasi dari sinkronisasi host terakhir
				-- (ADR-0052); host tetap otoritatif untuk pose.
				local base = getPropertyValue(record, "TimePosition")
				if getPropertyValue(record, "IsPlaying")
					and record._animEligible ~= false
					and record._animSyncVirtual ~= nil then
					local length = getPropertyValue(record, "Length")
					local pos = length < 1e-9 and base
						or base + (virtualTime
							- record._animSyncVirtual)
							* getPropertyValue(record, "Speed")
					if length >= 1e-9 then
						if getPropertyValue(record, "Looped")
							and getPropertyValue(record, "Speed") ~= 0
							and virtualTime ~= record._animSyncVirtual then
							pos %= length
						else
							pos = math.clamp(pos, 0, length)
						end
					end
					return math.max(pos, 0)
				end
				return base
			elseif record.className == "AnimationTrack"
				and key == "WeightCurrent"
				and record._animEligible ~= false
				and record._animFadeFrom ~= nil
				and record._animSyncVirtual ~= nil then
				local fade = record._animFadeTime or 0
				if fade <= 0 then
					return getPropertyValue(record, "WeightCurrent")
				end
				local alpha = math.clamp((virtualTime
					- (record._animFadeVirtual
						or record._animSyncVirtual)) / fade, 0, 1)
				return record._animFadeFrom
					+ ((record._animFadeTo
						or getPropertyValue(record, "WeightCurrent"))
						- record._animFadeFrom) * alpha
			elseif key == "LocalPlayer" and record.className == "Players" then
				-- Roblox: LocalPlayer hanya di client; server nil.
				if CONTEXT_NAME == "client" and playerRecord ~= nil then
					return playerRecord.proxy
				end
				return nil
			elseif (key == "OnServerInvoke" or key == "OnClientInvoke")
				and record.className == "RemoteFunction" then
				return record[key == "OnServerInvoke" and "_onServerInvoke" or "_onClientInvoke"]
			elseif key == "OnInvoke"
				and record.className == "BindableFunction" then
				return record._onInvoke
			elseif key == "WorldPivot"
				and isAClass(record.className, "Model")
				and record.className ~= "Workspace" then
				return modelPivot(record)
			elseif key == "WorldCFrame"
				and record.className == "Attachment" then
				return attachmentWorldCFrame(record)
			elseif key == "WorldPosition"
				and record.className == "Attachment" then
				local cf = typedData[attachmentWorldCFrame(record)]
				return makeTyped("Vector3",
					{ x = cf.x, y = cf.y, z = cf.z })
			elseif (key == "Axis" or key == "SecondaryAxis")
				and record.className == "Attachment" then
				-- Sumbu LOKAL attachment (ADR-0053): Axis = kolom X,
				-- SecondaryAxis = kolom Y dari CFrame lokal, bukan
				-- dunia (parent berotasi tidak mengubahnya).
				local cf = typedData[getPropertyValue(record, "CFrame")]
				if key == "Axis" then
					return makeTyped("Vector3",
						{ x = cf.r[1], y = cf.r[4], z = cf.r[7] })
				end
				return makeTyped("Vector3",
					{ x = cf.r[2], y = cf.r[5], z = cf.r[8] })
			elseif key == "ViewportSize"
				and record.className == "Camera" then
				return makeTyped("Vector2",
					{ x = GUI_VIEWPORT.x, y = GUI_VIEWPORT.y })
			elseif key == "AbsoluteSize"
				and (isAClass(record.className, "GuiObject")
					or isAClass(record.className, "LayerCollector")) then
				local w, h = guiAbsolute.size(record)
				return makeTyped("Vector2", { x = w, y = h })
			elseif key == "AbsolutePosition"
				and (isAClass(record.className, "GuiObject")
					or isAClass(record.className, "LayerCollector")) then
				local x, y = guiAbsolute.position(record)
				return makeTyped("Vector2", { x = x, y = y })
			elseif key == "AbsoluteContentSize"
				or key == "AbsoluteCanvasSize"
				or key == "AbsoluteWindowSize"
				or key == "TextBounds" or key == "TextFits" then
				local computed = guiAbsolute.computed(record, key)
				if computed ~= nil then return computed end
				failTier3(
					`{record.className}.{key}`,
					"properti terhitung GUI di luar kelasnya")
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
				if pathApi.noteWorldChange ~= nil then
					pathApi.noteWorldChange(record, "Name")
				end
				markDirty(record, "Name")
				replicationState.mark(record, "name")
				firePropertyChanged(record, "Name", value)
				-- Rename halaman (slice41): urutan
				-- SortOrder Name/tie-break bisa berubah.
				if pathApi.page ~= nil
					and pathApi.page.isPageChild(record) then
					-- Rename reorder SortOrder Name:
					-- CanvasPosition derive geometri baru
					-- (Dot PR108 R3 P2).
					local layout = pathApi.page
						.layoutOf(record.parent)
					if layout ~= nil then
						pathApi.page.syncCanvas(layout)
					end
					pathApi.page.notifySubtree(record.parent)
				end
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
			elseif key == "OnInvoke"
				and record.className == "BindableFunction" then
				if value ~= nil and type(value) ~= "function" then
					error("OnInvoke harus function atau nil", 2)
				end
				record._onInvoke = value
			elseif key == "WorldPivot"
				and isAClass(record.className, "Model")
				and record.className ~= "Workspace" then
				pivotTo(record, value)
			elseif (key == "Axis" or key == "SecondaryAxis")
				and record.className == "Attachment" then
				-- Tulis sumbu lokal (Dot PR83): sumbu TERTULIS
				-- dipertahankan persis (termasuk oblique terhadap
				-- sumbu lain), sumbu lain dibangun ulang ortonormal,
				-- translasi CFrame tetap. Nilai invalid ditolak
				-- sebelum mutasi apa pun.
				local v = type(value) == "table" and typedData[value] or nil
				if v == nil or v.kind ~= "Vector3" then
					error(`Attachment.{key} harus Vector3`, 2)
				end
				for _, n in { v.x, v.y, v.z } do
					if n ~= n or math.abs(n) == math.huge then
						error(`Attachment.{key} harus finite non-nol`, 2)
					end
				end
				-- Normalisasi skala-max dulu: komponen raksasa finite
				-- tidak overflow ke inf saat dikuadratkan.
				local scale = math.max(math.abs(v.x), math.abs(v.y),
					math.abs(v.z))
				if scale < 1e-12 then
					error(`Attachment.{key} harus finite non-nol`, 2)
				end
				local sx, sy, sz = v.x / scale, v.y / scale, v.z / scale
				local len = math.sqrt(sx * sx + sy * sy + sz * sz)
				local given = { sx / len, sy / len, sz / len }
				local cf = typedData[getPropertyValue(record, "CFrame")]
				local xAxis = { cf.r[1], cf.r[4], cf.r[7] }
				local yAxis = { cf.r[2], cf.r[5], cf.r[8] }
				local function cross(a, b)
					return { a[2] * b[3] - a[3] * b[2],
						a[3] * b[1] - a[1] * b[3],
						a[1] * b[2] - a[2] * b[1] }
				end
				local function normalized(a)
					local n = math.sqrt(a[1] ^ 2 + a[2] ^ 2 + a[3] ^ 2)
					if n < 1e-9 then return nil end
					return { a[1] / n, a[2] / n, a[3] / n }
				end
				local function helperFor(axis)
					return math.abs(axis[2]) < 0.9
						and { 0, 1, 0 } or { 1, 0, 0 }
				end
				local zAxis
				if key == "Axis" then
					xAxis = given
					zAxis = normalized(cross(xAxis, yAxis))
						or normalized(cross(xAxis, helperFor(xAxis)))
					yAxis = cross(zAxis, xAxis)
				else
					yAxis = given
					zAxis = normalized(cross(xAxis, yAxis))
						or normalized(cross(helperFor(yAxis), yAxis))
					xAxis = cross(yAxis, zAxis)
				end
				setPropertyValue(record, "CFrame", makeTyped("CFrame", {
					x = cf.x, y = cf.y, z = cf.z,
					r = { xAxis[1], yAxis[1], zAxis[1],
						xAxis[2], yAxis[2], zAxis[2],
						xAxis[3], yAxis[3], zAxis[3] },
				}))
		elseif (key == "AbsoluteSize" or key == "AbsolutePosition"
			or key == "AbsoluteContentSize"
			or key == "AbsoluteCanvasSize"
			or key == "AbsoluteWindowSize"
			or key == "TextBounds" or key == "TextFits"
				or key == "WorldPosition" or key == "WorldCFrame") then
				error(`{record.className}.{key} is read-only`, 2)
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
	registerLiveRecord(record)
	liveCount += 1
	if className == "ObjectValue" then
		objectValues[record] = true
	end
	return record
end

do
-- Animasi lokal (ADR-0052): LoadAnimation/Play/Stop/dll.
-- Track tidak ber-Parent; host mengunci track logis per
-- Animator+sumber+ordinal supaya server+client tidak dobel.
local function animFinite(value, label, defaultValue)
	if value == nil then return defaultValue end
	if type(value) ~= "number" or value ~= value
		or value == math.huge or value == -math.huge then
		error(`{label} harus angka finite`, 3)
	end
	return value
end

local function animSet(track, key, value)
	track._animMethod = true
	local ok, err = pcall(setPropertyValue, track, key, value)
	track._animMethod = false
	if not ok then error(err, 3) end
end

local function animOp(track, op, dirtyKey)
	track._animOps = track._animOps or {}
	table.insert(track._animOps, op)
	markDirty(track, dirtyKey)
end

local function animKeyframeLength(ks)
	local length = 0
	for _, child in ks.children do
		if child.className == "Keyframe" and not child.destroyed then
			length = math.max(length, getPropertyValue(child, "Time"))
		end
	end
	return length
end

local function animEligible(track)
	local cursor = track._animator
	while cursor ~= nil do
		if cursor.className == "Workspace" then return true end
		cursor = cursor.parent
	end
	return false
end

local function animAnimatorFor(owner, create)
	for _, child in owner.children do
		if child.className == "Animator" and not child.destroyed then
			return child
		end
	end
	if not create then return nil end
	local animator = newRecord(nextRuntimeId(), "Animator", "Animator")
	setParent(animator, owner)
	return animator
end

function animationApi.load(animator, sourceProxy)
	if animator.destroyed then
		error("Animator:LoadAnimation: Animator sudah Destroy", 3)
	end
	local source = assertRecord(sourceProxy, "LoadAnimation source")
	if source.className ~= "Animation"
		and source.className ~= "KeyframeSequence" then
		error("LoadAnimation: argumen harus Animation atau "
			.. "KeyframeSequence lokal", 3)
	end
	if source.destroyed then
		error("LoadAnimation: sumber sudah Destroy", 3)
	end
	animator._animTracks = animator._animTracks or {}
	animator._animOrdinals = animator._animOrdinals or {}
	local ordinal = (animator._animOrdinals[source.id] or 0) + 1
	animator._animOrdinals[source.id] = ordinal
	local track = newRecord(nextRuntimeId(), "AnimationTrack", source.name)
	track._animator = animator
	track._source = source
	if source.className == "KeyframeSequence" then
		track._sourceLoop = getPropertyValue(source, "Loop")
		track._sourcePriority = typedData[
			getPropertyValue(source, "Priority")].name
	end
	track._ordinal = ordinal
	track._animOps = {}
	track._markerSignals = {}
	track._animGeneration = 0
	table.insert(animator._animTracks, track)
	animSet(track, "Animation", source.proxy)
	if source.className == "KeyframeSequence" then
		animSet(track, "Looped", getPropertyValue(source, "Loop"))
		animSet(track, "Priority", getPropertyValue(source, "Priority"))
		animSet(track, "Length", animKeyframeLength(source))
	end
	markDirty(track, "LoadAnimation")
	return track.proxy
end

function animationApi.loadForOwner(owner, sourceProxy)
	if owner.destroyed then
		error(`{owner.className}:LoadAnimation: sudah Destroy`, 3)
	end
	return animationApi.load(animAnimatorFor(owner, true), sourceProxy)
end

function animationApi.playing(animator)
	local out = {}
	for _, track in animator._animTracks or {} do
		if not track.destroyed
			and getPropertyValue(track, "IsPlaying") then
			table.insert(out, track.proxy)
		end
	end
	return out
end

function animationApi.playingForOwner(owner)
	local animator = animAnimatorFor(owner, false)
	if animator == nil then return {} end
	return animationApi.playing(animator)
end

function animationApi.trackByName(animator, name)
	for _, track in animator._animTracks or {} do
		if not track.destroyed and not track._animRejected
			and track.name == name then
			return track.proxy
		end
	end
	return nil
end

local function animFadeCurrent(track)
	local fade = track._animFadeTime or 0
	if fade <= 0 or track._animFadeFrom == nil
		or track._animFadeVirtual == nil then
		return getPropertyValue(track, "WeightCurrent")
	end
	local alpha = math.clamp((virtualTime
		- track._animFadeVirtual) / fade, 0, 1)
	return track._animFadeFrom
		+ ((track._animFadeTo or 0) - track._animFadeFrom) * alpha
end

function animationApi.play(track, fadeTime, weight, speed)
	if track._animRejected then
		error("AnimationTrack:Play: track ditolak cap host", 3)
	end
	if track.destroyed then
		error("AnimationTrack:Play: track sudah Destroy", 3)
	end
	fadeTime = math.max(animFinite(fadeTime, "Play fadeTime", 0.1), 0)
	weight = math.clamp(animFinite(weight, "Play weight", 1), 0, 2)
	speed = math.clamp(animFinite(speed, "Play speed", 1), -10, 10)
	local wasPlaying = getPropertyValue(track, "IsPlaying")
	if wasPlaying and track._animEligible ~= false
		and track._animSyncVirtual ~= nil then
		local length = getPropertyValue(track, "Length")
		local pos = length < 1e-9
			and getPropertyValue(track, "TimePosition")
			or getPropertyValue(track, "TimePosition")
				+ (virtualTime - track._animSyncVirtual)
					* getPropertyValue(track, "Speed")
		if length >= 1e-9 then
			if getPropertyValue(track, "Looped")
				and getPropertyValue(track, "Speed") ~= 0
				and virtualTime ~= track._animSyncVirtual then
				pos %= length
			elseif not getPropertyValue(track, "Looped") then
				pos = math.clamp(pos, 0, length)
			end
		end
		animSet(track, "TimePosition", math.max(pos, 0))
	end
	track._animGeneration = (track._animGeneration or 0) + 1
	track._animFadeFrom = animFadeCurrent(track)
	track._animFadeTo = weight
	track._animFadeTime = fadeTime
	track._animSyncVirtual = virtualTime
	track._animFadeVirtual = virtualTime
	track._animEligible = animEligible(track)
	animSet(track, "IsPlaying", true)
	animSet(track, "Speed", speed)
	animSet(track, "WeightTarget", weight)
	if fadeTime == 0 then
		animSet(track, "WeightCurrent", weight)
	end
	track._animCommandRevision = (track._animCommandRevision or 0) + 1
	animOp(track, `Play:{fadeTime}:{weight}:{speed}`, "Play")
	if not wasPlaying then
		-- Event played host berikutnya adalah echo Play lokal ini;
		-- konteks pasangan yang tidak Play menerima fan-out-nya.
		track._animLocalPlayed = true
		fireSignal(track, "Played")
		local animator = track._animator
		if animator ~= nil and not animator.destroyed then
			fireSignal(animator, "AnimationPlayed", track.proxy)
			local owner = animator.parent
			if owner ~= nil and (owner.className == "Humanoid"
				or owner.className == "AnimationController") then
				fireSignal(owner, "AnimationPlayed", track.proxy)
			end
		end
	end
end

function animationApi.stop(track, fadeTime)
	if track._animRejected then
		error("AnimationTrack:Stop: track ditolak cap host", 3)
	end
	track._animLocalPlayed = false
	if track.destroyed then
		error("AnimationTrack:Stop: track sudah Destroy", 3)
	end
	fadeTime = math.max(animFinite(fadeTime, "Stop fadeTime", 0.1), 0)
	track._animGeneration = (track._animGeneration or 0) + 1
	track._animFadeFrom = animFadeCurrent(track)
	track._animFadeTo = 0
	track._animFadeTime = fadeTime
	track._animSyncVirtual = virtualTime
	track._animFadeVirtual = virtualTime
	animSet(track, "IsPlaying", false)
	if fadeTime == 0 then
		animSet(track, "WeightCurrent", 0)
	end
	track._animCommandRevision = (track._animCommandRevision or 0) + 1
	animOp(track, `Stop:{fadeTime}`, "Stop")
	-- Stopped di-fire host saat fade selesai (otoritatif).
end

function animationApi.adjustSpeed(track, speed)
	if track._animRejected then
		error("AnimationTrack:AdjustSpeed: track ditolak cap host", 3)
	end
	if track.destroyed then
		error("AnimationTrack:AdjustSpeed: track sudah Destroy", 3)
	end
	speed = math.clamp(animFinite(speed, "AdjustSpeed speed", 1), -10, 10)
	-- Rebase posisi ekstrapolasi sebelum speed berubah supaya
	-- getter tidak mundur ke snapshot lama.
	if getPropertyValue(track, "IsPlaying")
		and track._animEligible ~= false
		and track._animSyncVirtual ~= nil then
		local length = getPropertyValue(track, "Length")
		local pos = length < 1e-9
			and getPropertyValue(track, "TimePosition")
			or getPropertyValue(track, "TimePosition")
				+ (virtualTime - track._animSyncVirtual)
					* getPropertyValue(track, "Speed")
		if length >= 1e-9 then
			if getPropertyValue(track, "Looped")
				and getPropertyValue(track, "Speed") ~= 0
				and virtualTime ~= track._animSyncVirtual then
				pos %= length
			elseif not getPropertyValue(track, "Looped") then
				pos = math.clamp(pos, 0, length)
			end
		end
		animSet(track, "TimePosition", math.max(pos, 0))
		track._animSyncVirtual = virtualTime
	end
	animSet(track, "Speed", speed)
	track._animCommandRevision = (track._animCommandRevision or 0) + 1
	animOp(track, `AdjustSpeed:{speed}`, "AdjustSpeed")
end

function animationApi.adjustWeight(track, weight, fadeTime)
	if track._animRejected then
		error("AnimationTrack:AdjustWeight: track ditolak cap host", 3)
	end
	if track.destroyed then
		error("AnimationTrack:AdjustWeight: track sudah Destroy", 3)
	end
	weight = math.clamp(animFinite(weight, "AdjustWeight weight", 1), 0, 2)
	fadeTime = math.max(
		animFinite(fadeTime, "AdjustWeight fadeTime", 0.1), 0)
	track._animFadeFrom = animFadeCurrent(track)
	track._animFadeTo = weight
	track._animFadeTime = fadeTime
	track._animFadeVirtual = virtualTime
	animSet(track, "WeightTarget", weight)
	if fadeTime == 0 then
		animSet(track, "WeightCurrent", weight)
	end
	track._animCommandRevision = (track._animCommandRevision or 0) + 1
	animOp(track, `AdjustWeight:{weight}:{fadeTime}`, "AdjustWeight")
end

function animationApi.markerSignal(track, name)
	if type(name) ~= "string" or name == "" then
		error("GetMarkerReachedSignal: nama harus string", 3)
	end
	track._markerSignals = track._markerSignals or {}
	local signal = track._markerSignals[name]
	if signal == nil then
		signal = SignalClass.new()
		track._markerSignals[name] = signal
	end
	return signal
end

function animationApi.timeOfKeyframe(track, name)
	local source = track._source
	if source ~= nil and source.className == "KeyframeSequence" then
		for _, child in source.children do
			if child.className == "Keyframe" and child.name == name then
				return getPropertyValue(child, "Time")
			end
		end
		error(`GetTimeOfKeyframe: keyframe "{tostring(name)}" tidak ada`, 3)
	end
	error("GetTimeOfKeyframe: klip manifest tidak dikenal Luau; "
		.. "pakai KeyframeSequence lokal", 3)
end

function animationApi.keyframes(ks)
	local out = {}
	for _, child in ks.children do
		if child.className == "Keyframe" and not child.destroyed then
			table.insert(out, child)
		end
	end
	table.sort(out, function(a, b)
		return getPropertyValue(a, "Time") < getPropertyValue(b, "Time")
	end)
	local proxies = {}
	for _, child in out do table.insert(proxies, child.proxy) end
	return proxies
end

function animationApi.addKeyframe(ks, keyframeProxy)
	local keyframe = assertRecord(keyframeProxy, "AddKeyframe")
	if keyframe.className ~= "Keyframe" then
		error("AddKeyframe: argumen harus Keyframe", 3)
	end
	setParent(keyframe, ks)
end

function animationApi.removeKeyframe(ks, keyframeProxy)
	local keyframe = assertRecord(keyframeProxy, "RemoveKeyframe")
	if keyframe.className ~= "Keyframe" then
		error("RemoveKeyframe: argumen harus Keyframe", 3)
	end
	if keyframe.parent == ks then
		setParent(keyframe, nil)
	end
end

function animationApi.addMarker(keyframe, name, value)
	if type(name) ~= "string" then
		-- API Roblox: AddMarker(KeyframeMarker instance).
		local marker = assertRecord(name, "AddMarker")
		if marker.className ~= "KeyframeMarker" then
			error("AddMarker: argumen harus KeyframeMarker", 3)
		end
		setParent(marker, keyframe)
		return
	end
	if name == "" then
		error("AddMarker: nama harus string", 3)
	end
	local marker = newRecord(nextRuntimeId(), "KeyframeMarker", name)
	if value ~= nil then
		setPropertyValue(marker, "Value", tostring(value))
	end
	setParent(marker, keyframe)
	return marker.proxy
end

function animationApi.markers(keyframe)
	local out = {}
	for _, child in keyframe.children do
		if child.className == "KeyframeMarker" and not child.destroyed then
			table.insert(out, child.proxy)
		end
	end
	return out
end

function animationApi.removeMarker(keyframe, name)
	if type(name) ~= "string" then
		-- API Roblox: RemoveMarker(KeyframeMarker instance)
		-- melepas instance itu saja (nama sama lain tetap).
		local marker = assertRecord(name, "RemoveMarker")
		if marker.className ~= "KeyframeMarker" then
			error("RemoveMarker: argumen harus KeyframeMarker", 3)
		end
		if marker.parent == keyframe then
			setParent(marker, nil)
		end
		return
	end
	for _, child in table.clone(keyframe.children) do
		if child.className == "KeyframeMarker" and child.name == name then
			destroyRecord(child)
		end
	end
end

function animationApi.onDestroy(record)
	if record.className == "Animator" then
		for _, track in table.clone(record._animTracks or {}) do
			if not track.destroyed then destroyRecord(track) end
		end
		record._animTracks = {}
	elseif record.className == "AnimationTrack" then
		local animator = record._animator
		if animator ~= nil and animator._animTracks ~= nil then
			for i, track in animator._animTracks do
				if track == record then
					table.remove(animator._animTracks, i)
					break
				end
			end
		end
	end
end

-- Event host -> Luau (ADR-0052): sinkronisasi state tanpa echo
-- dirty, lalu sinyal otoritatif host.
function animationApi.hostEvent(track, payload)
	if track.destroyed then return false end
	-- Snapshot lama (seq lebih kecil, mis. sync terkoaleskan di
	-- slot lama atau pendingSync) tidak menimpa state terbaru;
	-- sinyalnya tetap dikirim di bawah.
	local ack = (payload.ackById and payload.ackById[track.id]) or 0
	local freshSnapshot = payload.kind == "rejected"
		or ((payload.seq == nil
			or track._animSnapshotSeq == nil
			or payload.seq > track._animSnapshotSeq)
			and ack >= (track._animCommandRevision or 0))
	if freshSnapshot and payload.seq ~= nil then
		track._animSnapshotSeq = payload.seq
	end
	suppressDirty += 1
	local ok, err = pcall(function()
		if not freshSnapshot then return end
		setPropertyValue(track, "Length", payload.length or 0)
		setPropertyValue(track, "IsPlaying", payload.isPlaying == true)
		setPropertyValue(track, "TimePosition", payload.timePosition or 0)
		setPropertyValue(track, "Speed", payload.speed or 1)
		setPropertyValue(track, "Looped", payload.looped == true)
		if payload.priority ~= nil then
			setPropertyValue(track, "Priority",
				enumItem("AnimationPriority", payload.priority))
		end
		setPropertyValue(track, "WeightTarget", payload.weightTarget or 0)
		setPropertyValue(track, "WeightCurrent", payload.weightCurrent or 0)
	end)
	suppressDirty -= 1
	if not ok then error(err) end
	if freshSnapshot then
		track._animSyncVirtual = virtualTime
		if payload.eligible ~= nil then
			track._animEligible = payload.eligible == true
		end
		track._animFadeFrom = payload.weightCurrent or 0
		track._animFadeTo = payload.fadeTo or payload.weightTarget or 0
		track._animFadeTime = payload.fadeTime or 0
		track._animFadeVirtual = virtualTime
	end
	local kind = payload.kind
	if kind == "played" then
		if payload.playSession ~= nil
			and track._animPlayedSession == payload.playSession then
			return true
		end
		track._animPlayedSession = payload.playSession
		if track._animLocalPlayed then
			track._animLocalPlayed = false
		else
			fireSignal(track, "Played")
			local animator = track._animator
			if animator ~= nil and not animator.destroyed then
				fireSignal(animator, "AnimationPlayed", track.proxy)
				local owner = animator.parent
				if owner ~= nil and (owner.className == "Humanoid"
					or owner.className == "AnimationController") then
					fireSignal(owner, "AnimationPlayed", track.proxy)
				end
			end
		end
	elseif kind == "stopped" then
		track._animLocalPlayed = false
		fireSignal(track, "Stopped")
		local animator = track._animator
		if animator ~= nil and not animator.destroyed then
			fireSignal(animator, "AnimationStopped", track.proxy)
			local owner = animator.parent
			if owner ~= nil and (owner.className == "Humanoid"
				or owner.className == "AnimationController") then
				fireSignal(owner, "AnimationStopped", track.proxy)
			end
		end
	elseif kind == "ended" or kind == "rejected" then
		track._animLocalPlayed = false
		if kind == "rejected" then track._animRejected = true end
		fireSignal(track, "Ended")
	elseif kind == "didLoop" then
		fireSignal(track, "DidLoop")
	elseif kind == "keyframeReached" then
		fireSignal(track, "KeyframeReached", payload.name)
	elseif kind == "markerReached" then
		local signal = (track._markerSignals or {})[payload.name]
		if signal ~= nil then
			signal:Fire(payload.value)
		end
	end
	return true
end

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
	if instance.className == "MeshPart" then
		if record.properties.TextureID == nil then record.properties.TextureID = record.properties.TextureId end
		record.properties.TextureId = nil
	end
	if instance.className == "BodyColors" then
		-- Kanonisasi alias authored (Dot PR75 P2): Color3 yang
		-- ada menang (kanonis exporter/renderer), BrickColor
		-- diturunkan darinya; hanya BrickColor -> Color3 dari
		-- RGB palet. Tanpa ini baca alias pasangan authored
		-- mengembalikan default basi, bukan warna authored.
		for group in bodyColorAliasApi.groups do
			local color3 = record.properties[group .. "Color3"]
			local brick = record.properties[group .. "Color"]
			if color3 ~= nil then
				local aliasKey, aliasValue = bodyColorAliasApi.value(
					record, group .. "Color3", color3)
				if aliasKey ~= nil then
					record.properties[aliasKey] = aliasValue
				end
			elseif brick ~= nil then
				local aliasKey, aliasValue = bodyColorAliasApi.value(
					record, group .. "Color", brick)
				if aliasKey ~= nil then
					record.properties[aliasKey] = aliasValue
				end
			end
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

-- UIPageLayout bundle (slice41): CurrentPage authored
-- tidak valid/absen -> halaman pertama, tanpa sinyal
-- (hidrasi tidak memicu sinyal apa pun).
for _, instance in BUNDLE.instances do
	local record = bundleRecords[instance.id]
	if record.className == "UIPageLayout" then
		-- NotReplicated + tidak terserialisasi runtime:
		-- authored/bundle CurrentPage dibuang, halaman
		-- pertama aktif di runtime ini.
		record.properties.CurrentPage = nil
		pathApi.page.fixSilent(record, false)
	end
end

-- StarterGui/PlayerGui slice76 (Dot PR149 R1 P2):
-- hidrasi memvalidasi seperti tulis script —
-- ResetPlayerGuiOnSpawn non-boolean dan
-- ScreenOrientation enum salah jenis/nama tak
-- dikenal dibuang ke default skema (true /
-- LandscapeSensor), bukan lolos apa adanya lalu
-- tersalin ke PlayerGui. Tanpa sinyal (hidrasi).
for _, instance in BUNDLE.instances do
	local record = bundleRecords[instance.id]
	if record.className == "StarterGui" then
		local reset = record.properties.ResetPlayerGuiOnSpawn
		if reset ~= nil and type(reset) ~= "boolean" then
			record.properties.ResetPlayerGuiOnSpawn = nil
		end
		-- slice77: ShowDevelopmentGui non-boolean
		-- authored jatuh ke default true.
		local dev = record.properties.ShowDevelopmentGui
		if dev ~= nil and type(dev) ~= "boolean" then
			record.properties.ShowDevelopmentGui = nil
		end
	end
	-- slice77: TopbarTransparency authored tidak
	-- finite/di luar 0..1 jatuh ke default 0.
	if record.className == "PlayerGui" then
		local top = record.properties.TopbarTransparency
		if top ~= nil and (type(top) ~= "number"
				or top ~= top or top == math.huge
				or top == -math.huge
				or top < 0 or top > 1) then
			record.properties.TopbarTransparency = nil
		end
	end
	-- slice82/83/84/85/86/87: TopbarInset/MenuIsOpen/
	-- ReducedMotionEnabled(+alias legacy)/
	-- PreferredTextSize/
	-- PreferredTransparency authored dibuang;
	-- nilai host Rect nol, false, Medium, 1.
	if record.className == "GuiService" then
		record.properties.TopbarInset = nil
		record.properties.MenuIsOpen = nil
		record.properties.ReducedMotionEnabled = nil
		record.properties.ReduceMotionEnabled = nil
		record.properties.PreferredTextSize = nil
		record.properties.PreferredTransparency = nil
	end
	if record.className == "StarterGui"
			or record.className == "PlayerGui" then
		local orientation = record.properties.ScreenOrientation
		if orientation ~= nil then
			local data = type(orientation) == "table"
				and typedData[orientation] or nil
			if data == nil or data.kind ~= "EnumItem"
					or data.enumName ~= "ScreenOrientation"
					or ENUM_SUBSET.ScreenOrientation[data.name]
						== nil then
				record.properties.ScreenOrientation = nil
			end
		end
	end
end

-- Service dasar selalu ada (dibuat bila bundle tidak membawanya).
-- Id sintetis bebas tabrakan (Dot PR73 loop3 P2): kandidat
-- `service:{serviceName}`, lalu `service:{serviceName}#synthetic-1`,
-- `#synthetic-2`, ... pertama yang belum dipakai record authored
-- (atau sintetis sebelumnya). Instance authored yang kebetulan
-- ber-id `service:Lighting` (Folder/Lighting liar di Workspace)
-- tidak boleh berbagi identitas dengan service GetService di
-- recordsById / dirty / replikasi: anak Folder itu bukan anak
-- service, dan dirty-nya bukan dirty service. Algoritme
-- deterministik dari bundle yang sama di server, client, dan
-- renderer (syntheticLightingId di src/render/post.ts).
for _, serviceName in SERVICES do
	local found = nil
	for _, child in gameRecord.children do
		if child.className == serviceName then
			found = child
			break
		end
	end
	if found == nil then
		local serviceId = `service:{serviceName}`
		local suffix = 0
		while recordsById[serviceId] ~= nil do
			suffix += 1
			serviceId = `service:{serviceName}#synthetic-{suffix}`
		end
		found = newRecord(serviceId, serviceName, serviceName)
		found.parent = gameRecord
		table.insert(gameRecord.children, found)
	end
	serviceRecords[serviceName] = found
end

-- Source script/module TIDAK tertanam di chunk ini (T11 isolasi
-- per-script): host mengompilasi tiap source terpisah dan
-- meregistrasi fungsi Luau-nya lewat dispatch registerScriptFn
-- sesudah bootstrap. Script yang gagal compile sourceFn-nya tetap
-- nil -> runScriptRecord melewatinya, error sudah tercatat host.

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
	-- RigType player awal dari StarterPlayer.StarterCharacter
	-- Humanoid bundle (ADR-0045); respawn mempertahankan RigType
	-- Character terakhir (disimpan di record StarterPlayer supaya
	-- tidak menambah local chunk) bila tidak ada StarterCharacter.
	-- StarterCharacter (eksplisit/inferensi) menang atas RigType
	-- Character terakhir; preserved hanya bila tidak ada
	-- StarterCharacter yang menentukan.
	local rigType = nil
	local starterFound = false
	for _, child in serviceRecords.StarterPlayer.children do
		if child.className == "Model" and child.name == "StarterCharacter" then
			starterFound = true
			-- Bundle lama tanpa RigType eksplisit: set 15 anggota
			-- Part/MeshPart lengkap (termasuk Head) = R15, sama
			-- seperti resolusi renderer.
			local r15Parts = 0
			local r15Seen = {}
			local humanoidSeen = false
			for _, grandchild in child.children do
				if grandchild.className == "Humanoid" and not humanoidSeen then
					humanoidSeen = true
					if grandchild.properties.RigType ~= nil then
						rigType = grandchild.properties.RigType
					end
				elseif (grandchild.className == "Part"
					or grandchild.className == "MeshPart")
					and ((string.gsub(grandchild.name, " ", "")) == "Head"
					or (string.gsub(grandchild.name, " ", "")) == "UpperTorso"
					or (string.gsub(grandchild.name, " ", "")) == "LowerTorso"
					or (string.gsub(grandchild.name, " ", "")) == "LeftUpperArm"
					or (string.gsub(grandchild.name, " ", "")) == "LeftLowerArm"
					or (string.gsub(grandchild.name, " ", "")) == "LeftHand"
					or (string.gsub(grandchild.name, " ", "")) == "RightUpperArm"
					or (string.gsub(grandchild.name, " ", "")) == "RightLowerArm"
					or (string.gsub(grandchild.name, " ", "")) == "RightHand"
					or (string.gsub(grandchild.name, " ", "")) == "LeftUpperLeg"
					or (string.gsub(grandchild.name, " ", "")) == "LeftLowerLeg"
					or (string.gsub(grandchild.name, " ", "")) == "LeftFoot"
					or (string.gsub(grandchild.name, " ", "")) == "RightUpperLeg"
					or (string.gsub(grandchild.name, " ", "")) == "RightLowerLeg"
					or (string.gsub(grandchild.name, " ", "")) == "RightFoot")
					and not r15Seen[string.gsub(grandchild.name, " ", "")] then
					r15Seen[string.gsub(grandchild.name, " ", "")] = true
					r15Parts += 1
				end
			end
			if rigType == nil and r15Parts >= 15 then
				rigType = enumItem("HumanoidRigType", "R15")
			end
			break
		end
	end
	if rigType == nil and starterFound then
		-- StarterCharacter parsial tanpa enum = R6 (renderer sama),
		-- menang atas preserved saat respawn.
		rigType = enumItem("HumanoidRigType", "R6")
	end
	if rigType == nil then
		rigType = serviceRecords.StarterPlayer._preservedRigType
	end
	if rigType ~= nil then
		humanoid.properties.RigType = rigType
	end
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
	-- Renderer mengganti rig lewat dirty RigType: spawn/respawn
	-- harus mengumumkannya, bukan hanya mengisi record.
	-- Selalu umumkan RigType efektif, termasuk default R6:
	-- renderer bisa masih memegang rig spawn sebelumnya.
	markDirty(humanoid, "Parent")
	markDirty(humanoid, "RigType")
	return model
end

respawnCharacter = function(x, y, z)
	local old = characterRecord
	if humanoidRecord ~= nil and not humanoidRecord.destroyed then
		serviceRecords.StarterPlayer._preservedRigType =
			getPropertyValue(humanoidRecord, "RigType")
	end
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
-- V9: CurrentCamera selalu ada (Roblox); ViewportSize-nya =
-- viewport GUI host. Kamera render Three tetap milik host —
-- record ini hanya permukaan API Luau (FieldOfView dsb tersimpan,
-- tidak menggerakkan renderer; dicatat ADR-0028).
do
	local cameraRecord = newRecord("camera:local", "Camera", "Camera")
	cameraRecord.parent = serviceRecords.Workspace
	table.insert(serviceRecords.Workspace.children, cameraRecord)
	serviceRecords.Workspace.properties.CurrentCamera = cameraRecord.proxy
end

local playerGuiRecord = newRecord("player:local/playergui", "PlayerGui", "PlayerGui")
-- slice76: PlayerGui.ScreenOrientation awal dari
-- StarterGui authored (bundle), tanpa sinyal.
if serviceRecords.StarterGui.properties.ScreenOrientation
		~= nil then
	playerGuiRecord.properties.ScreenOrientation =
		serviceRecords.StarterGui.properties.ScreenOrientation
end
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
	-- slice76: ResetPlayerGuiOnSpawn=false menahan
	-- seluruh re-clone PlayerGui saat respawn.
	if getPropertyValue(serviceRecords.StarterGui,
			"ResetPlayerGuiOnSpawn") == false then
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


-- Dipakai dispatch input, require, dan entry script. Simpan builtin
-- privat sebelum bundle berjalan, tanpa menambah local chunk utama.
-- __tostring objek error bisa gagal atau bukan string.
do
	local protectedCall, stringify, valueType = pcall, tostring, type
	function pathApi.formatLuauError(err)
		local ok, message = protectedCall(stringify, err)
		if ok and valueType(message) == "string" then
			return message
		end
		return "error Luau (" .. valueType(err) .. ")"
	end
end

-- Input slice18 (ADR-0055): UserInputService +
-- ContextActionService. Satu blok do: local helper tidak
-- menambah local chunk utama (batas 200). Urutan dispatch
-- deterministik: CAS priority desc, tie seq bind asc, lalu
-- UIS InputBegan/Changed/Ended dengan gameProcessed =
-- hostProcessed/TextBox fokus ATAU ada aksi yang Sink.
-- Input processed tidak memanggil CAS. Error fungsi aksi
-- dicatat Output dan diperlakukan Pass (aksi bawah tetap
-- jalan), bukan membunuh dispatch host.
do
	local function finite(value, fallback)
		if type(value) == "number" and value == value
			and value ~= math.huge and value ~= -math.huge then
			return value
		end
		return fallback or 0
	end
	local function enumData(value, enumName, label)
		local data = type(value) == "table" and typedData[value]
			or nil
		if data == nil or data.kind ~= "EnumItem"
			or data.enumName ~= enumName
			or ENUM_SUBSET[enumName][data.name] == nil then
			error(`{label} harus Enum.{enumName}`, 3)
		end
		return data
	end
	local function markInputDirty(key)
		inputState.dirtySeq += 1
		local service = serviceRecords.ContextActionService
		if service ~= nil then markDirty(service, key) end
	end
	local function makeInputObject(stateName, keyName, typeName,
		x, y, z, dx, dy, dz)
		return {
			UserInputType = enumItem("UserInputType", typeName),
			UserInputState = enumItem("UserInputState", stateName),
			KeyCode = enumItem("KeyCode",
				keyName ~= "" and keyName or "Unknown"),
			Position = makeTyped("Vector3",
				{ x = x, y = y, z = z }),
			Delta = makeTyped("Vector3",
				{ x = dx, y = dy, z = dz }),
		}
	end
	local function sortedActions()
		local out = {}
		for _, action in inputState.actions do
			table.insert(out, action)
		end
		table.sort(out, function(a, b)
			if a.priority ~= b.priority then
				return a.priority > b.priority
			end
			return a.seq < b.seq
		end)
		return out
	end
	local function actionMatches(action, keyName, typeName)
		if keyName ~= ""
			and action.bindingSet["KeyCode:" .. keyName] then
			return true
		end
		return action.bindingSet["UserInputType:" .. typeName]
			== true
	end
	local function callAction(action, stateName, inputObject)
		local ok, result = pcall(action.fn, action.name,
			enumItem("UserInputState", stateName), inputObject)
		if not ok then
			local message = pathApi.formatLuauError(result)
			__outputError(`ContextAction "{action.name}": {message}`)
			return false
		end
		local data = type(result) == "table"
			and typedData[result] or nil
		return data ~= nil and data.kind == "EnumItem"
			and data.enumName == "ContextActionResult"
			and data.name == "Sink"
	end
	-- Instans binding masih yang terdaftar untuk namanya?
	-- Rebind/unbind di dalam callback mengganti/menghapus
	-- instans: instans lama tidak boleh menerima event
	-- berikutnya, pengganti tidak menerima terminal lama.
	local function isRegistered(action)
		return inputState.actions[action.name] == action
	end
	local function touchGui(create)
		for _, child in playerGuiRecord.children do
			if child.className == "ScreenGui"
				and child.name == "ContextActionGui"
				and not child.destroyed then
				return child
			end
		end
		if not create or playerGuiRecord.destroyed then
			return nil
		end
		local gui = newRecord(nextRuntimeId(), "ScreenGui",
			"ContextActionGui")
		suppressDirty += 1
		setPropertyValue(gui, "ResetOnSpawn", false)
		setPropertyValue(gui, "DisplayOrder", 10)
		suppressDirty -= 1
		setParent(gui, playerGuiRecord)
		return gui
	end
	local function repositionButtons()
		local index = 0
		for _, action in sortedActions() do
			if action.button ~= nil
				and not action.button.destroyed
				and action.position == nil then
				suppressDirty += 1
				setPropertyValue(action.button, "AnchorPoint",
					makeTyped("Vector2", { x = 1, y = 1 }))
				setPropertyValue(action.button, "Position",
					makeTyped("UDim2", {
						xs = 1, xo = -16 - index * 72,
						ys = 1, yo = -16,
					}))
				suppressDirty -= 1
				markDirty(action.button, "Position")
				index += 1
			elseif action.button ~= nil then
				index += 1
			end
		end
	end
	local function destroyButton(action)
		if action.button ~= nil and not action.button.destroyed then
			action.button._inputSuppressDestroy = true
			destroyRecord(action.button)
		end
		action.button = nil
		action.titleLabel = nil
	end
	local function cancelActionHeld(action, reason)
		-- Aksi yang sedang menerima Begin menerima Cancel
		-- tepat sekali saat unbind/rebind/button destroy;
		-- End fisik sesudahnya tidak memanggilnya lagi.
		-- held.actions menyimpan instans binding, bukan nama:
		-- binding pengganti nama sama tidak pernah menerima
		-- terminal press lama (Dot PR85 P2).
		-- Snapshot baris held + revalidasi keanggotaan sebelum
		-- tiap callback (Dot PR85 loop2 P2): handler Cancel
		-- boleh meng-unbind/rebind aksi lain yang barisnya
		-- belum dikunjungi (mis. tahan tombol B lalu A,
		-- unbind A, Cancel A meng-unbind B) — iterasi array
		-- live lama men-deref nil dan melewatkan cleanup
		-- tombol A. Baris yang terminalnya sudah terkirim
		-- jalur bersarang dilewati; binding/tombol pengganti
		-- yang dibuat di dalam Cancel tidak masuk snapshot
		-- dan bertahan.
		local targets = {}
		for hi = #inputState.held, 1, -1 do
			local held = inputState.held[hi]
			for _, heldAction in held.actions do
				if heldAction == action then
					table.insert(targets, held)
					break
				end
			end
		end
		for _, held in targets do
			local present = false
			for i, heldAction in held.actions do
				if heldAction == action then
					table.remove(held.actions, i)
					present = true
					break
				end
			end
			if present then
				-- Entri fisik tombol CAS dibersihkan sebelum
				-- callback Cancel: rebind nama sama tidak
				-- tertahan duplikat/End yatim (Sol P2).
				-- Hapus by identity, bukan index snapshot:
				-- callback sebelumnya bisa menggeser array.
				local isButton = held.buttonAction == action
				if isButton then
					if inputState.heldByKey[held.key] == held then
						inputState.heldByKey[held.key] = nil
					end
					for i, entry in inputState.held do
						if entry == held then
							table.remove(inputState.held, i)
							break
						end
					end
				end
				local obj = makeInputObject("Cancel",
					held.keyName, held.typeName,
					held.x, held.y, held.z, 0, 0, 0)
				callAction(action, "Cancel", obj)
				if isButton then
					-- Terminal TouchLongPress tombol CAS
					-- (slice63) sebelum InputEnded:
					-- unbind/rebind di tengah tahan tidak
					-- meninggalkan Begin tanpa Cancel.
					if held.typeName == "Touch"
						and held.longPress then
						held.longPress = false
						local guiId, owner = inputApi
							.guiLongPressOwner(held)
						fireSignal(
							serviceRecords
								.UserInputService,
							"TouchLongPress",
							{ makeTyped("Vector2",
								{ x = held.x,
									y = held.y }) },
							enumItem("UserInputState",
								"Cancel"),
							true)
						inputApi.fireGuiLongPress(held,
							held.x, held.y, "Cancel",
							guiId, owner)
					end
					-- Terminal TouchPinch/TouchRotate
					-- tombol CAS (slice64) helper yang
					-- sama dengan dispatch: unbind di
					-- callback UIS Begin pinch memicu
					-- Cancel UIS di sini, fase GuiObject
					-- dijaga flag emitted (Begin GuiObject
					-- belum terbit = diam).
					if held.typeName == "Touch" then
						inputApi.pinchTerminal(held,
							held.x, held.y,
							"InputCancelled")
						inputApi.rotateTerminal(held,
							held.x, held.y,
							"InputCancelled")
					end
					-- Pasangkan UIS InputBegan tombol
					-- yang sudah ter-fire saat down.
					fireSignal(
						serviceRecords.UserInputService,
						"InputEnded", obj, true)
				end
			end
		end
		if reason ~= nil then markInputDirty(reason) end
	end
	-- Rekonsiliasi penerima Begin press yang belum masuk
	-- held registry sampai stabil (Dot PR85 loop3 P2-1).
	-- Invariant: saat held didaftarkan, setiap instans di
	-- calledActions masih terdaftar untuk namanya; instans
	-- yang ter-unbind/ter-rebind di callback mana pun
	-- (Begin sendiri, Begin penerima lain, atau Cancel
	-- cleanup penerima lain) menerima Cancel tepat sekali
	-- dan tidak pernah End press ini, pengganti nama sama
	-- tidak ikut press ini. Satu sapuan tidak cukup:
	-- Cancel cleanup bisa meng-unbind penerima yang sudah
	-- diperiksa sapuan itu (A Begin Pass, B Begin unbind
	-- diri, Cancel B unbind A) dan cancelActionHeld tidak
	-- menemukan A karena held belum terdaftar. Ulangi dari
	-- awal sesudah tiap Cancel: instans basi tidak pernah
	-- terdaftar lagi (rebind membuat instans baru), jadi
	-- tiap putaran membuang tepat satu penerima dan loop
	-- pasti berhenti. Penerima yang belum Begin tidak ada
	-- di calledActions; loop dispatch melewatinya lewat
	-- isRegistered bila Cancel cleanup meng-unbind/
	-- me-rebindnya.
	local function reconcileBeginRecipients(calledActions,
		keyName, typeName, x, y, z)
		while true do
			local staleIndex = nil
			for i, called in calledActions do
				if not isRegistered(called) then
					staleIndex = i
					break
				end
			end
			if staleIndex == nil then return end
			local stale = calledActions[staleIndex]
			table.remove(calledActions, staleIndex)
			callAction(stale, "Cancel",
				makeInputObject("Cancel", keyName, typeName,
					x, y, z, 0, 0, 0))
		end
	end
	local function createButton(action)
		if CONTEXT_NAME ~= "client" then return end
		local gui = touchGui(true)
		if gui == nil then return end
		local button = newRecord(nextRuntimeId(), "ImageButton",
			action.name)
		button._contextActionName = action.name
		suppressDirty += 1
		setPropertyValue(button, "Size", makeTyped("UDim2",
			{ xs = 0, xo = 64, ys = 0, yo = 64 }))
		setPropertyValue(button, "BackgroundColor3",
			makeTyped("Color3", { r = 0.08, g = 0.12, b = 0.2 }))
		setPropertyValue(button, "BackgroundTransparency", 0.15)
		setPropertyValue(button, "Image", action.image)
		if action.position ~= nil then
			setPropertyValue(button, "Position", action.position)
		end
		suppressDirty -= 1
		local label = newRecord(nextRuntimeId(), "TextLabel",
			"Title")
		suppressDirty += 1
		setPropertyValue(label, "Size", makeTyped("UDim2",
			{ xs = 1, xo = 0, ys = 1, yo = 0 }))
		setPropertyValue(label, "BackgroundTransparency", 1)
		setPropertyValue(label, "Text",
			action.title ~= "" and action.title or action.name)
		setPropertyValue(label, "TextColor3",
			makeTyped("Color3", { r = 1, g = 1, b = 1 }))
		setPropertyValue(label, "TextSize", 14)
		suppressDirty -= 1
		setParent(label, button)
		setParent(button, gui)
		action.button = button
		action.titleLabel = label
		repositionButtons()
	end

	function inputApi.bind(name, fn, createTouchButton, priority,
		inputs)
		if type(name) ~= "string" or name == "" then
			error("ContextActionService:BindAction: "
				.. "actionName harus string non-kosong", 3)
		end
		if type(fn) ~= "function" then
			error("ContextActionService:BindAction: "
				.. "functionToBind harus function", 3)
		end
		if type(createTouchButton) ~= "boolean" then
			error("ContextActionService:BindAction: "
				.. "createTouchButton harus boolean", 3)
		end
		if type(priority) ~= "number" or priority ~= priority
			or priority == math.huge or priority == -math.huge then
			error("ContextActionService:BindActionAtPriority: "
				.. "priority harus angka finite", 3)
		end
		if #inputs == 0 then
			error("ContextActionService:BindAction: "
				.. "minimal satu Enum.KeyCode/UserInputType", 3)
		end
		-- Validasi semua binding dulu: bind gagal tidak
		-- mengubah binding lama (atomik).
		local bindings, bindingSet = {}, {}
		for _, input in inputs do
			local data = type(input) == "table"
				and typedData[input] or nil
			if data == nil or data.kind ~= "EnumItem"
				or (data.enumName ~= "KeyCode"
					and data.enumName ~= "UserInputType")
				or ENUM_SUBSET[data.enumName][data.name] == nil then
				error("ContextActionService:BindAction: input "
					.. "harus Enum.KeyCode atau "
					.. "Enum.UserInputType", 3)
			end
			local key = data.enumName .. ":" .. data.name
			if not bindingSet[key] then
				bindingSet[key] = true
				table.insert(bindings, input)
			end
		end
		if inputState.actions[name] == nil then
			local count = 0
			for _ in inputState.actions do count += 1 end
			if count >= 256 then
				error("ContextActionService:BindAction: "
					.. "cap 256 aksi tercapai", 3)
			end
		end
		-- Lepas instans lama dari registry sebelum Cancel.
		-- Handler Cancel yang me-rebind nama sama memasang
		-- instans antara; bind luar ini yang menang
		-- deterministik, jadi instans antara ikut dilepas
		-- (tanpa terminal: ia tidak menerima Begin press
		-- lama) dan tombolnya tidak bocor.
		local existing = inputState.actions[name]
		while existing ~= nil do
			inputState.actions[name] = nil
			cancelActionHeld(existing)
			destroyButton(existing)
			existing = inputState.actions[name]
		end
		inputState.actionSeq += 1
		local action = {
			name = name, fn = fn,
			createTouchButton = createTouchButton,
			priority = priority, seq = inputState.actionSeq,
			bindings = bindings, bindingSet = bindingSet,
			title = "", description = "", image = "",
			position = nil, button = nil, titleLabel = nil,
		}
		inputState.actions[name] = action
		-- bindingGen naik pada setiap mutasi registry
		-- (bind di sini, unbind di inputApi.unbind; destroy
		-- tombol lewat unbind): dispatch Begin memakainya
		-- untuk tahu rekonsiliasi penerima perlu jalan.
		inputState.bindingGen += 1
		if createTouchButton then createButton(action) end
		markInputDirty("BindAction")
		return nil
	end

	function inputApi.unbind(name)
		if type(name) ~= "string" then
			error("ContextActionService:UnbindAction: "
				.. "actionName harus string", 3)
		end
		local action = inputState.actions[name]
		if action == nil then return false end
		-- Lepas dari registry dulu: handler Cancel yang
		-- me-rebind nama sama tidak ikut terhapus.
		inputState.actions[name] = nil
		inputState.bindingGen += 1
		cancelActionHeld(action)
		destroyButton(action)
		repositionButtons()
		markInputDirty("UnbindAction")
		return true
	end

	function inputApi.unbindAll()
		-- Snapshot instans, bukan nama saja (Dot PR85 loop2):
		-- handler Cancel yang me-rebind nama yang belum
		-- dikunjungi memasang instans baru yang harus
		-- bertahan; hanya instans snapshot yang dilepas.
		local snapshot = {}
		for name, action in inputState.actions do
			table.insert(snapshot, { name = name, action = action })
		end
		table.sort(snapshot, function(a, b)
			return a.name < b.name
		end)
		for _, entry in snapshot do
			if inputState.actions[entry.name] == entry.action then
				inputApi.unbind(entry.name)
			end
		end
		return nil
	end

	local function boundInfo(action)
		local inputTypes = {}
		for _, input in action.bindings do
			table.insert(inputTypes, input)
		end
		return {
			name = action.name,
			title = action.title,
			description = action.description,
			image = action.image,
			position = action.position,
			inputTypes = inputTypes,
			priority = action.priority,
			createTouchButton = action.createTouchButton,
		}
	end
	function inputApi.boundInfo(name)
		local action = inputState.actions[name]
		if action == nil then return nil end
		return boundInfo(action)
	end
	function inputApi.allBoundInfo()
		local out = {}
		for name, action in inputState.actions do
			out[name] = boundInfo(action)
		end
		return out
	end
	function inputApi.setButtonField(name, field, value)
		local action = inputState.actions[name]
		if action == nil then
			error(`ContextActionService: aksi "{tostring(name)}" `
				.. "tidak ter-bind", 3)
		end
		if field == "position" then
			local data = type(value) == "table"
				and typedData[value] or nil
			if data == nil or data.kind ~= "UDim2" then
				error("ContextActionService:SetPosition: "
					.. "position harus UDim2", 3)
			end
			action.position = value
			if action.button ~= nil then
				setPropertyValue(action.button, "Position", value)
			end
		else
			if type(value) ~= "string" then
				error(`ContextActionService:Set{field}: `
					.. "nilai harus string", 3)
			end
			action[field] = value
			if field == "title" and action.titleLabel ~= nil then
				setPropertyValue(action.titleLabel, "Text",
					value ~= "" and value or action.name)
			elseif field == "image" and action.button ~= nil then
				setPropertyValue(action.button, "Image", value)
			end
		end
		markInputDirty("SetButton")
		return nil
	end
	function inputApi.getButton(name)
		local action = inputState.actions[name]
		if action == nil or action.button == nil
			or action.button.destroyed then
			return nil
		end
		return action.button.proxy
	end

	function inputApi.isKeyDown(keyCode)
		local data = enumData(keyCode, "KeyCode",
			"UserInputService:IsKeyDown")
		return inputState.keys[data.name] == true
			or inputState.gamepadButtons[data.name] == true
	end
	function inputApi.isMouseButtonPressed(button)
		local data = enumData(button, "UserInputType",
			"UserInputService:IsMouseButtonPressed")
		return inputState.mouseButtons[data.name] == true
	end
	function inputApi.keysPressed()
		local out = {}
		for name in inputState.keys do
			table.insert(out, enumItem("KeyCode", name))
		end
		table.sort(out, function(a, b)
			return typedData[a].name < typedData[b].name
		end)
		return out
	end
	function inputApi.mouseButtonsPressed()
		local names = {}
		for name in inputState.mouseButtons do
			table.insert(names, name)
		end
		table.sort(names)
		local out = {}
		for _, name in names do
			table.insert(out, makeInputObject("Begin", "", name,
				inputState.mouse.x, inputState.mouse.y, 0, 0, 0, 0))
		end
		return out
	end
	function inputApi.connectedGamepads()
		local names = {}
		for name, pad in inputState.gamepads do
			if pad.connected then table.insert(names, name) end
		end
		table.sort(names)
		local out = {}
		for _, name in names do
			table.insert(out, enumItem("UserInputType", name))
		end
		return out
	end
	local function gamepadRecord(gamepad, label)
		local data = enumData(gamepad, "UserInputType", label)
		if not string.match(data.name, "^Gamepad%d$") then
			error(`{label}: argumen harus Enum.UserInputType.Gamepad*`, 3)
		end
		return data.name, inputState.gamepads[data.name]
	end
	function inputApi.gamepadState(gamepad)
		local typeName, pad = gamepadRecord(gamepad,
			"UserInputService:GetGamepadState")
		local out = {}
		if pad == nil or not pad.connected then return out end
		local names = {}
		for name in pad.buttons do table.insert(names, name) end
		for name in pad.axes do table.insert(names, name) end
		table.sort(names)
		for _, name in names do
			local axis = pad.axes[name]
			if axis ~= nil then
				table.insert(out, makeInputObject(
					(axis.x ~= 0 or axis.y ~= 0)
						and "Change" or "None",
					name, typeName, axis.x, axis.y, 0, 0, 0, 0))
			else
				local value = pad.buttons[name] or 0
				table.insert(out, makeInputObject(
					value > 0 and "Begin" or "None",
					name, typeName, 0, 0, value, 0, 0, 0))
			end
		end
		return out
	end
	function inputApi.isGamepadButtonDown(gamepad, keyCode)
		local _, pad = gamepadRecord(gamepad,
			"UserInputService:IsGamepadButtonDown")
		local data = enumData(keyCode, "KeyCode",
			"UserInputService:IsGamepadButtonDown")
		return pad ~= nil and pad.connected
			and (pad.buttons[data.name] or 0) > 0
	end

	local function setHostProperty(key, value)
		local service = serviceRecords.UserInputService
		if service == nil then return false end
		if getPropertyValue(service, key) == value then
			return false
		end
		suppressDirty += 1
		local ok, err = pcall(setPropertyValue, service, key, value)
		suppressDirty -= 1
		if not ok then error(err, 2) end
		return true
	end
	function inputApi.setCapabilities(payload)
		local changed = false
		for _, field in {
			"TouchEnabled", "KeyboardEnabled", "MouseEnabled",
			"GamepadEnabled", "AccelerometerEnabled",
			"GyroscopeEnabled", "VREnabled",
			"OnScreenKeyboardVisible",
		} do
			if type(payload[field]) == "boolean" then
				changed = setHostProperty(field, payload[field])
					or changed
			end
		end
		if changed then
			inputState.dirtySeq += 1
			markDirty(serviceRecords.UserInputService,
				"Capabilities")
		end
		return changed
	end
	local function noteLastInput(typeName)
		local preferred = nil
		if typeName == "Touch" then
			preferred = "Touch"
		elseif string.match(typeName, "^Gamepad") then
			preferred = "Gamepad"
		elseif typeName ~= "None" and typeName ~= "Focus" then
			preferred = "KeyboardAndMouse"
		end
		if preferred ~= nil
			and inputState.preferred ~= preferred then
			inputState.preferred = preferred
			setHostProperty("PreferredInput",
				enumItem("PreferredInput", preferred))
		end
		if inputState.lastType ~= typeName then
			inputState.lastType = typeName
			fireSignal(serviceRecords.UserInputService,
				"LastInputTypeChanged",
				enumItem("UserInputType", typeName))
		end
	end

	local function heldKeyFor(payload)
		if payload.type == "Touch" then
			return "Touch:" .. tostring(payload.touchId or 0)
		end
		if string.match(payload.type, "^Gamepad") then
			return payload.type .. ":" .. payload.key
		end
		if payload.type == "Keyboard" then
			return "Keyboard:" .. payload.key
		end
		return payload.type
	end
	local function updateHeldSets(payload, began)
		if payload.type == "Keyboard" and payload.key ~= "" then
			inputState.keys[payload.key] = began or nil
		elseif payload.type == "MouseButton1"
			or payload.type == "MouseButton2"
			or payload.type == "MouseButton3" then
			inputState.mouseButtons[payload.type] = began or nil
		elseif string.match(payload.type, "^Gamepad")
			and payload.key ~= ""
			and payload.key ~= "Thumbstick1"
			and payload.key ~= "Thumbstick2" then
			local pad = inputState.gamepads[payload.type]
			if pad ~= nil then
				pad.buttons[payload.key] =
					began and finite(payload.z, 1) or 0
				if began and pad.buttons[payload.key] == 0 then
					pad.buttons[payload.key] = 1
				end
			end
			-- Agregat IsKeyDown dari semua pad: lepas satu
			-- pad tidak mematikan tombol pad lain (Sol P2).
			local anyDown = false
			for _, other in inputState.gamepads do
				if (other.buttons[payload.key] or 0) > 0 then
					anyDown = true
					break
				end
			end
			inputState.gamepadButtons[payload.key] =
				anyDown or nil
		end
	end


	-- TouchLongPress GuiObject slice63: cermin fase UIS
	-- slice59 untuk sentuhan GUI yang ownership-nya
	-- tercatat saat down gate Active (record yang sama
	-- dengan TouchTap slice58). Argumen resmi GuiObject:
	-- ({Vector2}, UserInputState) tanpa gameProcessed.
	-- owner = snapshot record ownership sebelum callback
	-- UIS fase ini: Destroy di callback UIS mem-purge
	-- record (Gui diam), dan gesture baru pointer sama
	-- yang mulai di callback itu tidak menerima fase
	-- gesture lama (identitas record harus sama).
	-- Urutan lokal: UIS dulu, lalu GuiObject. Return
	-- ketiga kunci ownership (slice64 TouchPinch
	-- memverifikasi identitas dua record peserta).
	function inputApi.guiLongPressOwner(held)
		if held == nil then return nil, nil, nil end
		-- Tombol sentuh ContextActionService: held
		-- berkunci ContextButton, identitas GUI-nya
		-- disimpan eksplisit saat down (slice63).
		if held.guiId ~= nil then
			local ownerKey = held.guiId .. ":Touch:"
				.. tostring(held.guiPointerId or 0)
			return held.guiId, inputState
				.guiTouchTapOwners[ownerKey], ownerKey
		end
		local guiId, guiPid = string.match(held.key,
			"^Touch:gui:(.+):(%d+)$")
		if guiId == nil then return nil, nil, nil end
		local ownerKey = guiId .. ":Touch:" .. guiPid
		return guiId, inputState
			.guiTouchTapOwners[ownerKey], ownerKey
	end
	function inputApi.fireGuiLongPress(held, x, y,
		stateName, guiId, owner)
		if guiId == nil or owner == nil then return end
		local guiPid = held.guiId ~= nil
			and tostring(held.guiPointerId or 0)
			or string.match(held.key,
				"^Touch:gui:.+:(%d+)$")
		if guiPid == nil
			or inputState.guiTouchTapOwners[
				guiId .. ":Touch:" .. guiPid] ~= owner then
			return
		end
		local record = recordsById[guiId]
		if record == nil or record.destroyed then return end
		-- Begin GuiObject terbit sesudah callback UIS
		-- (urutan lokal UIS dulu): callback UIS yang
		-- mengakhiri sentuhan (mis. unbind tombol CAS)
		-- memicu terminal sebelum Begin GuiObject
		-- sempat terbit. Flag emitted di record
		-- ownership menjaga pasangan fase: terminal
		-- GuiObject hanya bila Begin-nya benar-benar
		-- terbit, dan tepat sekali (Dot PR136 P2).
		if stateName == "Begin" then
			if owner.guiLongPressBegan then return end
			owner.guiLongPressBegan = true
		else
			if not owner.guiLongPressBegan then return end
			owner.guiLongPressBegan = false
		end
		fireSignal(record, "TouchLongPress",
			{ makeTyped("Vector2", { x = x, y = y }) },
			enumItem("UserInputState", stateName))
	end

	-- TouchPinch UIS slice61 + GuiObject slice64: dua
	-- sentuhan yang sama-sama bergerak >12px dari titik
	-- down-nya dan jarak antar keduanya berubah >12px
	-- dari jarak awal pasangan memulai pinch (ambang
	-- lokal). Syarat kedua jari bergerak menjaga
	-- kontrak slice60: jari diam (joystick/tombol) +
	-- jari lain swipe tetap TouchSwipe, bukan pinch;
	-- pinch satu jari jangkar belum didukung. scale =
	-- jarak kini / jarak awal pasangan (saat sentuhan
	-- kedua turun), velocity = perubahan scale per
	-- detik virtual. Posisi = {Vector2, Vector2}
	-- urutan down pasangan. GuiObject hanya bila KEDUA
	-- peserta ownership-nya (gate Active saat down,
	-- record guiTouchTapOwners slice58) milik elemen
	-- yang sama; argumen resmi GuiObject tanpa
	-- gameProcessed, urutan lokal UIS lalu GuiObject,
	-- tepat sekali per fase (Change hanya bila scale
	-- berubah). Active mati sesudah down tidak
	-- mencabut ownership; Destroy elemen mem-purge
	-- fase GuiObject (terminal UIS tetap).
	local function pinchTouchHeld()
		local touches = {}
		for _, entry in inputState.held do
			if entry.typeName == "Touch" then
				table.insert(touches, entry)
			end
		end
		return touches
	end
	local function pinchDist(a, b)
		local dx, dy = a.x - b.x, a.y - b.y
		return math.sqrt(dx * dx + dy * dy)
	end
	-- Fase GuiObject slice64 dari snapshot ownership
	-- kedua peserta saat Begin diklasifikasikan.
	-- Flag emitted guiBegan (pelajaran Dot PR136 P2):
	-- Begin GuiObject terbit sesudah callback UIS,
	-- jadi callback UIS yang mengakhiri sentuhan
	-- (mis. unbind tombol CAS) memicu terminal
	-- sebelum Begin GuiObject sempat terbit —
	-- terminal GuiObject hanya bila Begin-nya
	-- benar-benar terbit, flag dibersihkan lebih dulu
	-- supaya tepat sekali di semua jalur terminal
	-- (dispatch, tombol CAS, unbind/cancelAll lewat
	-- helper pinchTerminal yang sama). Begin/Change
	-- GuiObject juga hanya bila pinch ini masih aktif
	-- sesudah callback UIS (terminal bersarang tidak
	-- diikuti fase GuiObject basi). Identitas record
	-- ownership harus sama: Destroy mem-purge record
	-- (GuiObject diam), gesture baru pointer sama
	-- tidak menerima fase gesture lama.
	local function fireGuiPinch(pinch, a, b, scale,
		velocity, stateName)
		if pinch.guiId == nil then return end
		if stateName == "Begin" then
			if pinch.guiBegan
				or inputState.pinch ~= pinch then
				return
			end
		elseif stateName == "Change" then
			if not pinch.guiBegan
				or inputState.pinch ~= pinch then
				return
			end
		else
			if not pinch.guiBegan then return end
			pinch.guiBegan = false
		end
		if inputState.guiTouchTapOwners[
				pinch.guiOwnerKeyA] ~= pinch.guiOwnerA
			or inputState.guiTouchTapOwners[
				pinch.guiOwnerKeyB] ~= pinch.guiOwnerB then
			return
		end
		local record = recordsById[pinch.guiId]
		if record == nil or record.destroyed then return end
		if stateName == "Begin" then
			-- Tandai sebelum Fire: callback Begin
			-- GuiObject yang mengakhiri sentuhan
			-- menerima terminal berpasangan.
			pinch.guiBegan = true
		end
		fireSignal(record, "TouchPinch", {
			makeTyped("Vector2", { x = a.x, y = a.y }),
			makeTyped("Vector2", { x = b.x, y = b.y }),
		}, scale, velocity,
			enumItem("UserInputState", stateName))
	end
	local function firePinch(pinch, a, b, scale, velocity,
		stateName)
		local service = serviceRecords.UserInputService
		if service ~= nil then
			fireSignal(service, "TouchPinch", {
				makeTyped("Vector2", { x = a.x, y = a.y }),
				makeTyped("Vector2", { x = b.x, y = b.y }),
			}, scale, velocity,
				enumItem("UserInputState", stateName),
				pinch.processed == true)
		end
		fireGuiPinch(pinch, a, b, scale, velocity,
			stateName)
	end
	-- Dipanggil sesudah TouchMoved sentuhan peserta
	-- potensial: mulai pinch bila syarat terpenuhi,
	-- atau Change bila pinch aktif dan jarak berubah.
	local function pinchMoved()
		local pinch = inputState.pinch
		if pinch ~= nil then
			local a = inputState.heldByKey[pinch.a]
			local b = inputState.heldByKey[pinch.b]
			if a == nil or b == nil then return end
			local scale = pinchDist(a, b) / pinch.startDist
			if scale == pinch.lastScale then return end
			local dt = virtualTime - pinch.lastTime
			local velocity = dt > 0
				and (scale - pinch.lastScale) / dt or 0
			pinch.lastScale, pinch.lastTime = scale,
				virtualTime
			firePinch(pinch, a, b, scale, velocity, "Change")
			return
		end
		local touches = pinchTouchHeld()
		if #touches ~= 2 then return end
		local a, b = touches[1], touches[2]
		if not a.moved or not b.moved then return end
		-- Klasifikasi eksklusif (Dot PR133 P2): peserta
		-- yang sudah Begin TouchLongPress tidak
		-- diklasifikasikan ulang sebagai pinch untuk
		-- sentuhan yang sama; marker longPressBegan
		-- bertahan sesudah Cancel long-press saat
		-- bergerak. Gesture yang Begin duluan menang.
		if a.longPressBegan or b.longPressBegan then
			return
		end
		-- Jarak awal pasangan dicatat saat sentuhan
		-- kedua turun (pinchCandidate), bukan saat
		-- Begin, supaya scale mencakup seluruh gerak.
		local cand = inputState.pinchCandidate
		if cand == nil or cand.a ~= a.key
			or cand.b ~= b.key then return end
		if math.abs(pinchDist(a, b) - cand.startDist)
			<= 12 then return end
		a.pinchBegan, b.pinchBegan = true, true
		-- Snapshot ownership GuiObject kedua peserta
		-- (slice64) sebelum callback UIS Begin:
		-- peserta pinch tidak TouchTap/TouchSwipe
		-- GuiObject (marker pinch di record ownership,
		-- cermin marker longPress), dan fase GuiObject
		-- hanya bila kedua record milik elemen sama.
		local guiIdA, ownerA, ownerKeyA = inputApi
			.guiLongPressOwner(a)
		local guiIdB, ownerB, ownerKeyB = inputApi
			.guiLongPressOwner(b)
		if ownerA ~= nil then ownerA.pinch = true end
		if ownerB ~= nil then ownerB.pinch = true end
		local sameGui = guiIdA ~= nil
			and guiIdA == guiIdB
			and ownerA ~= nil and ownerB ~= nil
		local scale = pinchDist(a, b) / cand.startDist
		local pinchState = {
			a = a.key, b = b.key,
			startDist = cand.startDist,
			lastScale = scale, lastTime = virtualTime,
			processed = a.longPressProcessed == true
				or b.longPressProcessed == true,
			guiId = sameGui and guiIdA or nil,
			guiOwnerA = sameGui and ownerA or nil,
			guiOwnerKeyA = sameGui and ownerKeyA or nil,
			guiOwnerB = sameGui and ownerB or nil,
			guiOwnerKeyB = sameGui and ownerKeyB or nil,
			guiBegan = false,
		}
		inputState.pinch = pinchState
		inputState.pinchCandidate = nil
		firePinch(pinchState, a, b, scale, 0, "Begin")
	end
	-- Terminal peserta pinch sebelum TouchEnded peserta
	-- itu (pola TouchLongPress): End/Cancel tepat
	-- sekali dengan scale akhir; sentuhan tersisa tidak
	-- memulai pinch baru sampai pasangan baru turun.
	local function pinchTerminal(held, x, y, phase)
		if held == nil then return end
		-- Kandidat pasangan peserta ini ikut bersih di
		-- semua jalur terminal (slice64): dispatch,
		-- tombol CAS up/cancel, unbind/cancelAll.
		local cand = inputState.pinchCandidate
		if cand ~= nil and (held.key == cand.a
			or held.key == cand.b) then
			inputState.pinchCandidate = nil
		end
		local pinch = inputState.pinch
		if pinch == nil then return end
		if held.key ~= pinch.a and held.key ~= pinch.b then
			return
		end
		local otherKey = held.key == pinch.a and pinch.b
			or pinch.a
		local other = inputState.heldByKey[otherKey]
		inputState.pinch = nil
		if other == nil then return end
		local ending = { x = x, y = y }
		local scale = pinchDist(ending, other)
			/ pinch.startDist
		local dt = virtualTime - pinch.lastTime
		local velocity = dt > 0
			and (scale - pinch.lastScale) / dt or 0
		local a = held.key == pinch.a and ending or other
		local b = held.key == pinch.a and other or ending
		firePinch(pinch, a, b, scale, velocity,
			phase == "InputEnded" and "End" or "Cancel")
	end


	-- TouchRotate UIS slice62 + GuiObject slice65:
	-- pasangan yang sama
	-- dengan kandidat pinch; Begin bila kedua jari
	-- bergerak >12px dan sudut garis antar jari
	-- berubah >0,1 rad dari sudut awal pasangan
	-- (ambang lokal). rotation = delta sudut
	-- ternormalisasi (-pi, pi] radian dari awal,
	-- velocity = perubahan rotation per detik
	-- virtual. Pinch dan rotate boleh Begin untuk
	-- pasangan yang sama (gesture ortogonal);
	-- peserta LongPress Begin tidak diklasifikasi
	-- ulang (kontrak Dot PR133 P2). Rotate satu
	-- jari jangkar dan >2 jari belum didukung.
	local function rotateAngle(a, b)
		return math.atan2(b.y - a.y, b.x - a.x)
	end
	local function rotateDelta(angle, startAngle)
		local delta = angle - startAngle
		while delta > math.pi do
			delta -= 2 * math.pi
		end
		while delta <= -math.pi do
			delta += 2 * math.pi
		end
		return delta
	end
	-- Fase GuiObject slice65: cermin fireGuiPinch
	-- slice64 (snapshot ownership kedua peserta saat
	-- Begin, flag emitted guiBegan, identitas record
	-- harus sama — Destroy mem-purge fase GuiObject,
	-- terminal UIS tetap; callback UIS yang
	-- mengakhiri sentuhan sebelum Begin GuiObject
	-- terbit tidak diikuti terminal GuiObject).
	local function fireGuiRotate(rotate, a, b, rotation,
		velocity, stateName)
		if rotate.guiId == nil then return end
		if stateName == "Begin" then
			if rotate.guiBegan
				or inputState.rotate ~= rotate then
				return
			end
		elseif stateName == "Change" then
			if not rotate.guiBegan
				or inputState.rotate ~= rotate then
				return
			end
		else
			if not rotate.guiBegan then return end
			rotate.guiBegan = false
		end
		if inputState.guiTouchTapOwners[
				rotate.guiOwnerKeyA] ~= rotate.guiOwnerA
			or inputState.guiTouchTapOwners[
				rotate.guiOwnerKeyB] ~= rotate.guiOwnerB then
			return
		end
		local record = recordsById[rotate.guiId]
		if record == nil or record.destroyed then return end
		if stateName == "Begin" then
			rotate.guiBegan = true
		end
		fireSignal(record, "TouchRotate", {
			makeTyped("Vector2", { x = a.x, y = a.y }),
			makeTyped("Vector2", { x = b.x, y = b.y }),
		}, rotation, velocity,
			enumItem("UserInputState", stateName))
	end
	local function fireRotate(rotate, a, b, rotation,
		velocity, stateName)
		local service = serviceRecords.UserInputService
		if service ~= nil then
			fireSignal(service, "TouchRotate", {
				makeTyped("Vector2", { x = a.x, y = a.y }),
				makeTyped("Vector2", { x = b.x, y = b.y }),
			}, rotation, velocity,
				enumItem("UserInputState", stateName),
				rotate.processed == true)
		end
		fireGuiRotate(rotate, a, b, rotation,
			velocity, stateName)
	end
	local function rotateMoved()
		local rotate = inputState.rotate
		if rotate ~= nil then
			local a = inputState.heldByKey[rotate.a]
			local b = inputState.heldByKey[rotate.b]
			if a == nil or b == nil then return end
			local rotation = rotateDelta(
				rotateAngle(a, b), rotate.startAngle)
			if rotation == rotate.lastRotation then
				return
			end
			local dt = virtualTime - rotate.lastTime
			-- Delta antar-sampel dinormalisasi juga:
			-- rotation melompat pi -> -pi saat melewati
			-- batas, selisih mentah memberi velocity
			-- semu -+2pi/dt berlawanan arah putar.
			local velocity = dt > 0
				and rotateDelta(rotation,
					rotate.lastRotation) / dt
				or 0
			rotate.lastRotation, rotate.lastTime =
				rotation, virtualTime
			fireRotate(rotate, a, b, rotation, velocity,
				"Change")
			return
		end
		local touches = pinchTouchHeld()
		if #touches ~= 2 then return end
		local a, b = touches[1], touches[2]
		if not a.moved or not b.moved then return end
		if a.longPressBegan or b.longPressBegan then
			return
		end
		local cand = inputState.rotateCandidate
		if cand == nil or cand.a ~= a.key
			or cand.b ~= b.key then return end
		local rotation = rotateDelta(
			rotateAngle(a, b), cand.startAngle)
		if math.abs(rotation) <= 0.1 then return end
		a.rotateBegan, b.rotateBegan = true, true
		-- Marker eksklusi rotate di record ownership
		-- GuiObject kedua peserta (Dot PR137 P2,
		-- cermin marker pinch slice64): gerak dua
		-- jari GUI kini mengklasifikasi rotate lewat
		-- jalur move GUI, jadi fase swipe/tap host
		-- sesudahnya tidak boleh fire TouchSwipe/
		-- TouchTap GuiObject untuk jari yang sama
		-- (UIS Swipe/Tap sudah menolak rotateBegan).
		-- Jari diam + jari swipe tidak Begin rotate
		-- (syarat kedua jari bergerak), jadi kontrak
		-- still+swipe slice60 tetap utuh.
		local guiIdA, ownerA, ownerKeyA = inputApi
			.guiLongPressOwner(a)
		local guiIdB, ownerB, ownerKeyB = inputApi
			.guiLongPressOwner(b)
		if ownerA ~= nil then ownerA.rotate = true end
		if ownerB ~= nil then ownerB.rotate = true end
		-- Fase GuiObject slice65 hanya bila kedua
		-- peserta ownership gate Active elemen sama
		-- (cermin slice64); argumen tanpa processed.
		local sameGui = guiIdA ~= nil
			and guiIdA == guiIdB
			and ownerA ~= nil and ownerB ~= nil
		local rotateState = {
			a = a.key, b = b.key,
			startAngle = cand.startAngle,
			lastRotation = rotation,
			lastTime = virtualTime,
			processed = a.longPressProcessed == true
				or b.longPressProcessed == true,
			guiId = sameGui and guiIdA or nil,
			guiOwnerA = sameGui and ownerA or nil,
			guiOwnerKeyA = sameGui and ownerKeyA or nil,
			guiOwnerB = sameGui and ownerB or nil,
			guiOwnerKeyB = sameGui and ownerKeyB or nil,
			guiBegan = false,
		}
		inputState.rotate = rotateState
		inputState.rotateCandidate = nil
		fireRotate(rotateState, a, b, rotation, 0,
			"Begin")
	end
	-- Terminal peserta rotate sebelum TouchEnded
	-- peserta itu (pola pinch): End/Cancel tepat
	-- sekali dengan rotation akhir.
	local function rotateTerminal(held, x, y, phase)
		if held == nil then return end
		local cand = inputState.rotateCandidate
		if cand ~= nil and (held.key == cand.a
			or held.key == cand.b) then
			inputState.rotateCandidate = nil
		end
		local rotate = inputState.rotate
		if rotate == nil then return end
		if held.key ~= rotate.a
			and held.key ~= rotate.b then return end
		local otherKey = held.key == rotate.a
			and rotate.b or rotate.a
		local other = inputState.heldByKey[otherKey]
		inputState.rotate = nil
		if other == nil then return end
		local ending = { x = x, y = y }
		local a = held.key == rotate.a and ending
			or other
		local b = held.key == rotate.a and other
			or ending
		local rotation = rotateDelta(
			rotateAngle(a, b), rotate.startAngle)
		local dt = virtualTime - rotate.lastTime
		local velocity = dt > 0
			and rotateDelta(rotation,
				rotate.lastRotation) / dt
			or 0
		fireRotate(rotate, a, b, rotation, velocity,
			phase == "InputEnded" and "End" or "Cancel")
	end
	-- Kandidat pinch/rotate sesudah satu sentuhan turun
	-- terdaftar (slice64): tepat dua sentuhan; sentuhan
	-- ketiga membatalkan pasangan (>2 jari belum).
	-- Kandidat terpisah: pinch Begin tidak menghapus
	-- sudut awal pasangan (dan sebaliknya), jadi rotate
	-- ortogonal boleh Begin untuk pasangan yang sama.
	-- Dipakai dispatch InputBegan dan tombol CAS down
	-- (held ContextButton ikut pasangan yang sama).
	local function pinchRotateCandidates()
		if inputState.pinch == nil then
			local touches = pinchTouchHeld()
			if #touches == 2 then
				local dist = pinchDist(
					touches[1], touches[2])
				inputState.pinchCandidate =
					dist > 0 and {
						a = touches[1].key,
						b = touches[2].key,
						startDist = dist,
					} or nil
			else
				inputState.pinchCandidate = nil
			end
		end
		if inputState.rotate == nil then
			local touches = pinchTouchHeld()
			if #touches == 2
				and pinchDist(touches[1],
					touches[2]) > 0 then
				inputState.rotateCandidate = {
					a = touches[1].key,
					b = touches[2].key,
					startAngle = rotateAngle(
						touches[1], touches[2]),
				}
			else
				inputState.rotateCandidate = nil
			end
		end
	end
	-- Jalur di luar blok ini (move GuiObject host,
	-- terminal tombol CAS/unbind yang didefinisikan
	-- sebelum helper lokal ini) memanggil lewat
	-- inputApi; semua jalur terminal pinch/rotate
	-- memakai helper yang sama (slice64).
	inputApi.pinchMoved = pinchMoved
	inputApi.rotateMoved = rotateMoved
	inputApi.pinchTerminal = pinchTerminal
	inputApi.rotateTerminal = rotateTerminal
	inputApi.pinchRotateCandidates = pinchRotateCandidates

	-- Dispatch satu input fisik host. Return sunk, processed.
	function inputApi.dispatch(payload)
		local phase, keyName, typeName =
			payload.phase, payload.key or "", payload.type
		if phase ~= "InputBegan" and phase ~= "InputEnded"
			and phase ~= "InputChanged"
			and phase ~= "InputCancelled" then
			return false, false
		end
		if ENUM_SUBSET.UserInputType[typeName] == nil then
			return false, false
		end
		if keyName ~= ""
			and ENUM_SUBSET.KeyCode[keyName] == nil then
			return false, false
		end
		local x = finite(payload.x, inputState.mouse.x)
		local y = finite(payload.y, inputState.mouse.y)
		local z = finite(payload.z, 0)
		local sensitivity = getPropertyValue(
			serviceRecords.UserInputService,
			"MouseDeltaSensitivity") or 1
		local dx = finite(payload.dx, 0)
		local dy = finite(payload.dy, 0)
		local dz = finite(payload.dz, 0)
		if typeName == "MouseMovement" then
			dx, dy = dx * sensitivity, dy * sensitivity
			inputState.mouse.x, inputState.mouse.y = x, y
			inputState.delta.x, inputState.delta.y = dx, dy
		elseif string.match(typeName, "^Mouse") then
			inputState.mouse.x, inputState.mouse.y = x, y
		end
		if string.match(typeName, "^Gamepad")
			and (keyName == "Thumbstick1"
				or keyName == "Thumbstick2") then
			local pad = inputState.gamepads[typeName]
			if pad == nil then
				pad = { connected = true, buttons = {}, axes = {} }
				inputState.gamepads[typeName] = pad
			end
			pad.axes[keyName] = { x = x, y = y }
		end
		local stateName = phase == "InputBegan" and "Begin"
			or phase == "InputEnded" and "End"
			or phase == "InputCancelled" and "Cancel"
			or "Change"
		local continuous = typeName == "MouseMovement"
			or typeName == "MouseWheel"
			or keyName == "Thumbstick1"
			or keyName == "Thumbstick2"
		local heldKey = heldKeyFor(payload)
		local held = inputState.heldByKey[heldKey]
		if phase == "InputBegan" and held ~= nil then
			-- Repeat/duplikat host: tidak fire dua kali.
			return held.sunk, held.processed or held.sunk
		end
		if (phase == "InputEnded"
			or phase == "InputCancelled")
			and held == nil and not continuous then
			-- End yatim (down tertelan GUI/konsol): diam.
			return false, payload.processed == true
		end
		local processed = payload.processed == true
			or (typeName == "Keyboard"
				and inputState.focusedTextBox ~= nil
				and not inputState.focusedTextBox.destroyed)
		-- Routing CAS terminal mengikuti Begin, tetapi status
		-- processed event ini (host/TextBox) tidak dibuang:
		-- End processed=true tetap gameProcessed (Sol P2).
		local routingProcessed = processed
		if held ~= nil and phase ~= "InputBegan" then
			routingProcessed = held.processed
		end
		noteLastInput(typeName)
		local obj = makeInputObject(stateName, keyName, typeName,
			x, y, z, dx, dy, dz)
		local sunk = false
		local calledActions = {}
		if not routingProcessed then
			if held ~= nil and phase ~= "InputBegan" then
				-- End/Change hanya ke instans yang menerima
				-- Begin (urutan priority saat Begin), bukan
				-- binding pengganti nama sama. Snapshot +
				-- cek keanggotaan: callback yang me-rebind/
				-- unbind penerima lain meng-Cancel instans
				-- itu lewat cancelActionHeld, loop ini lalu
				-- melewatinya (terminal tepat sekali).
				local recipients = table.clone(held.actions)
				for _, action in recipients do
					local present = false
					for _, heldAction in held.actions do
						if heldAction == action then
							present = true
							break
						end
					end
					if present then
						if stateName == "End"
							or stateName == "Cancel" then
							-- Lepas sebelum callback: rebind
							-- di dalam End/Cancel tidak
							-- mengirim terminal kedua.
							for i, heldAction in held.actions do
								if heldAction == action then
									table.remove(held.actions, i)
									break
								end
							end
						end
						if callAction(action, stateName, obj) then
							sunk = true
							-- Terminal wajib sampai semua penerima
							-- Begin; Sink hanya menghentikan
							-- Begin/Change (Sol P2).
							if stateName ~= "End"
								and stateName ~= "Cancel" then
								break
							end
						end
					end
				end
			else
				for _, action in sortedActions() do
					-- Instans basi (di-rebind/unbind callback
					-- sebelumnya) dilewati; penggantinya
					-- terdaftar sesudah press mulai, jadi
					-- tidak menerima Begin press ini.
					if isRegistered(action)
						and actionMatches(action, keyName, typeName) then
						table.insert(calledActions, action)
						local genBefore = inputState.bindingGen
						local actionSunk =
							callAction(action, stateName, obj)
						if phase == "InputBegan"
							and inputState.bindingGen ~= genBefore then
							-- Registry berubah selama Begin
							-- ini (bindingGen naik pada tiap
							-- bind/unbind/destroy tombol):
							-- rekonsiliasi penerima sampai
							-- stabil sebelum held didaftarkan
							-- (reconcileBeginRecipients, Dot
							-- PR85 loop3). Tanpa mutasi, semua
							-- penerima sebelumnya sudah stabil
							-- dari rekonsiliasi Begin mereka
							-- dan penerima ini terdaftar saat
							-- dipanggil, jadi sapuan ulang
							-- tidak perlu (dispatch 200 aksi
							-- tetap linear).
							reconcileBeginRecipients(
								calledActions, keyName, typeName,
								x, y, z)
						end
						if actionSunk then
							sunk = true
							break
						end
					end
				end
			end
		end
		if phase == "InputBegan" and not continuous then
			held = {
				key = heldKey, keyName = keyName,
				typeName = typeName, x = x, y = y, z = z,
				actions = calledActions, sunk = sunk,
				-- processed = host/TextBox saja; Sink terpisah
				-- supaya End/Cancel tetap sampai aksi Begin.
				processed = processed,
				startedAt = virtualTime,
				startX = x, startY = y, moved = false,
				longPress = false,
			}
			inputState.heldByKey[heldKey] = held
			table.insert(inputState.held, held)
			updateHeldSets(payload, true)
		elseif phase == "InputChanged" and held ~= nil then
			held.x, held.y = x, y
			if math.abs(x - held.startX) > 12
				or math.abs(y - held.startY) > 12 then
				local wasMoved = held.moved
				held.moved = true
				-- Bergerak sesudah Begin membatalkan
				-- TouchLongPress tepat sekali (slice59);
				-- moved tidak pernah reset, Begin tidak
				-- terulang untuk sentuhan ini.
				if not wasMoved and held.longPress then
					held.longPress = false
					local guiId, tapOwner = inputApi
						.guiLongPressOwner(held)
					local uis = serviceRecords.UserInputService
					if uis ~= nil then
						fireSignal(uis, "TouchLongPress",
							{ makeTyped("Vector2",
								{ x = x, y = y }) },
							enumItem("UserInputState", "Cancel"),
							held.longPressProcessed == true)
					end
					inputApi.fireGuiLongPress(held, x, y,
						"Cancel", guiId, tapOwner)
				end
			end
		elseif phase == "InputEnded"
			or phase == "InputCancelled" then
			if held ~= nil then
				inputState.heldByKey[heldKey] = nil
				for i, entry in inputState.held do
					if entry == held then
						table.remove(inputState.held, i)
						break
					end
				end
			end
			updateHeldSets(payload, false)
		end
		local gameProcessed = processed or sunk
			or (held ~= nil and held.sunk == true
				and phase ~= "InputBegan")
		if phase == "InputBegan" and held ~= nil then
			-- processed TouchLongPress mengikuti Begin
			-- sentuhan ini (GUI/Sink = true), bukan fase
			-- terminalnya (slice59).
			held.longPressProcessed = gameProcessed
		end
		local service = serviceRecords.UserInputService
		if typeName == "Touch" then
			if phase == "InputBegan" then
				fireSignal(service, "TouchStarted", obj,
					gameProcessed)
				pinchRotateCandidates()
			elseif phase == "InputChanged" then
				fireSignal(service, "TouchMoved", obj,
					gameProcessed)
				pinchMoved()
				rotateMoved()
			elseif phase == "InputEnded"
				or phase == "InputCancelled" then
				-- Terminal TouchLongPress slice59 sebelum
				-- TouchEnded, tepat sekali; lepas sesudah
				-- Begin bukan TouchTap (durasi >0,5).
				if held ~= nil and held.longPress then
					held.longPress = false
					local guiId, tapOwner = inputApi
						.guiLongPressOwner(held)
					local longState = phase == "InputEnded"
						and "End" or "Cancel"
					fireSignal(service, "TouchLongPress",
						{ makeTyped("Vector2",
							{ x = x, y = y }) },
						enumItem("UserInputState",
							longState),
						held.longPressProcessed == true)
					inputApi.fireGuiLongPress(held, x, y,
						longState, guiId, tapOwner)
				end
				pinchTerminal(held, x, y, phase)
				rotateTerminal(held, x, y, phase)
				fireSignal(service, "TouchEnded", obj,
					gameProcessed)
				if phase == "InputEnded" and held ~= nil
					and not held.moved
					-- Perpindahan akhir juga <=12px/sumbu:
					-- host tanpa sampel move tidak membuat
					-- swipe sekaligus TouchTap (slice60).
					and math.abs(x - held.startX) <= 12
					and math.abs(y - held.startY) <= 12
					and not held.longPressBegan
					and not held.pinchBegan
					and not held.rotateBegan
					and virtualTime - held.startedAt <= 0.5 then
					local positions = { makeTyped("Vector2",
						{ x = x, y = y }) }
					fireSignal(service, "TouchTap", positions,
						gameProcessed)
					fireSignal(service, "TouchTapInWorld",
						positions[1], gameProcessed)
				end
				-- TouchSwipe UIS slice60: lepas sentuh
				-- dengan perpindahan akhir >=48px dalam
				-- <=0,5 dtk virtual (ambang lokal), arah
				-- sumbu dominan; eksklusif TouchTap/
				-- LongPress. Cancel tidak swipe.
				-- numberOfTouches = sentuhan yang ikut
				-- gesture (kontrak resmi); slice per-pointer
				-- ini hanya satu partisipan, jadi selalu 1
				-- walau jari lain diam ditahan (joystick/
				-- tombol). Swipe multi-jari belum didukung.
				if phase == "InputEnded" and held ~= nil
					and not held.longPressBegan
					and not held.pinchBegan
					and not held.rotateBegan
					and virtualTime - held.startedAt <= 0.5 then
					local dx = x - held.startX
					local dy = y - held.startY
					if math.sqrt(dx * dx + dy * dy) >= 48 then
						local direction
						if math.abs(dx) >= math.abs(dy) then
							direction = dx > 0 and "Right"
								or "Left"
						else
							direction = dy > 0 and "Down"
								or "Up"
						end
						fireSignal(service, "TouchSwipe",
							enumItem("SwipeDirection",
								direction),
							1, gameProcessed)
					end
				end
			end
		end
		fireSignal(service, phase == "InputCancelled"
			and "InputEnded" or phase, obj, gameProcessed)
		if phase == "InputBegan" and not gameProcessed
			and (keyName == "Space" or keyName == "ButtonA") then
			fireSignal(service, "JumpRequest")
		end
		-- slice68: navigasi seleksi DPad/panah sesudah
		-- UIS InputBegan (urutan lokal); input processed
		-- (CAS Sink/TextBox fokus/host) tidak menavigasi.
		-- Target NextSelection<arah> objek terpilih:
		-- hanya GuiObject hidup Selectable=true dan
		-- bukan dirinya; selain itu seleksi tetap.
		-- Perpindahan lewat setPropertyValue supaya
		-- announce Lost/Gained slice67 yang berlaku.
		if phase == "InputBegan" and not gameProcessed then
			local direction = nil
			if keyName == "DPadUp" or keyName == "Up" then
				direction = "NextSelectionUp"
			elseif keyName == "DPadDown"
				or keyName == "Down" then
				direction = "NextSelectionDown"
			elseif keyName == "DPadLeft"
				or keyName == "Left" then
				direction = "NextSelectionLeft"
			elseif keyName == "DPadRight"
				or keyName == "Right" then
				direction = "NextSelectionRight"
			end
			local guiService = serviceRecords.GuiService
			if direction ~= nil and guiService ~= nil
				and getPropertyValue(guiService,
					"GuiNavigationEnabled") == true then
				local currentValue = guiService.properties
					.SelectedObject
				local current = currentValue ~= nil
					and proxyToRecord[currentValue]
					or nil
				if current == nil
					and getPropertyValue(guiService,
						"AutoSelectGuiEnabled") == true then
					-- slice71: navigasi dimulai tanpa
					-- seleksi: pilih kandidat pertama
					-- eligible; arah pemicu tidak
					-- memindahkan lebih jauh.
					local first = pathApi.autoSelectGui()
					if first ~= nil then
						setPropertyValue(guiService,
							"SelectedObject", first.proxy)
					end
				elseif current ~= nil
					and not current.destroyed then
					local targetValue = getPropertyValue(
						current, direction)
					local target = targetValue ~= nil
						and proxyToRecord[targetValue]
						or nil
					-- slice70: NextSelection nil saja yang
					-- fallback geometris; eksplisit invalid
					-- (non-selectable/Destroy/self) tetap
					-- seleksi tetap seperti slice68.
					if targetValue == nil then
						target = pathApi.geometricSelection(
							current, direction)
					end
					if target ~= nil
						and pathApi.selectionParentAllows(target)
						and target ~= current
						and not target.destroyed
						and isAClass(target.className,
							"GuiObject")
						and getPropertyValue(target,
							"Selectable") == true then
						setPropertyValue(guiService,
							"SelectedObject", target.proxy)
					end
				end
			end
		end
		return sunk, gameProcessed
	end

	-- Sumbu thumbstick terdefleksi tidak punya entri held
	-- (Change kontinu), jadi Cancel tombol saja meninggalkan
	-- GetGamepadState basi bila stick dilepas saat blur/
	-- disconnect. Pasangkan Change ke nol tepat sekali per
	-- sumbu terdefleksi (snapshot urut deterministik;
	-- callback boleh unbind/rebind di tengahnya).
	local function zeroGamepadAxes(onlyType)
		local targets = {}
		for typeName, pad in inputState.gamepads do
			if pad.connected
				and (onlyType == nil or typeName == onlyType) then
				for keyName, axis in pad.axes do
					if axis.x ~= 0 or axis.y ~= 0 then
						table.insert(targets, {
							typeName = typeName,
							keyName = keyName,
						})
					end
				end
			end
		end
		table.sort(targets, function(a, b)
			if a.typeName ~= b.typeName then
				return a.typeName < b.typeName
			end
			return a.keyName < b.keyName
		end)
		for _, target in targets do
			local pad = inputState.gamepads[target.typeName]
			local axis = pad ~= nil and pad.axes[target.keyName]
				or nil
			-- Sumbu yang sudah dinolkan jalur bersarang
			-- tidak di-Change kedua kali.
			if axis ~= nil and (axis.x ~= 0 or axis.y ~= 0) then
				inputApi.dispatch({
					phase = "InputChanged",
					key = target.keyName, type = target.typeName,
					x = 0, y = 0, dx = -axis.x, dy = -axis.y,
				})
			end
		end
	end
	function inputApi.cancelAll()
		local heldList = table.clone(inputState.held)
		for _, held in heldList do
			if held.buttonRecord ~= nil then
				-- Record tombol pemilik press ini, bukan
				-- tombol binding pengganti nama sama.
				inputApi.buttonPress(held.buttonRecord,
					"cancel", held.typeName, held.x, held.y,
					held.pointerId)
			else
			inputApi.dispatch({
				phase = "InputCancelled", key = held.keyName,
				type = held.typeName, x = held.x, y = held.y,
				z = held.z,
				touchId = string.match(held.key, "^Touch:(.+)$"),
			})
			end
		end
		zeroGamepadAxes(nil)
		return #heldList
	end
	function inputApi.setWindowFocused(focused)
		if inputState.windowFocused == focused then
			return false
		end
		inputState.windowFocused = focused
		if focused then
			fireSignal(serviceRecords.UserInputService,
				"WindowFocused")
		else
			inputApi.cancelAll()
			fireSignal(serviceRecords.UserInputService,
				"WindowFocusReleased")
		end
		return true
	end
	function inputApi.setGamepadConnected(typeName, connected)
		if ENUM_SUBSET.UserInputType[typeName] == nil
			or not string.match(typeName, "^Gamepad%d$") then
			return false
		end
		local pad = inputState.gamepads[typeName]
		if connected then
			if pad ~= nil and pad.connected then return false end
			inputState.gamepads[typeName] = {
				connected = true, buttons = {}, axes = {},
			}
			setHostProperty("GamepadEnabled", true)
			fireSignal(serviceRecords.UserInputService,
				"GamepadConnected",
				enumItem("UserInputType", typeName))
		else
			if pad == nil or not pad.connected then
				return false
			end
			-- Cancel input gamepad yang ditahan dulu, baru
			-- tandai putus (handler Cancel masih bisa baca
			-- GetGamepadState terakhir).
			local heldList = table.clone(inputState.held)
			for _, held in heldList do
				if held.typeName == typeName then
					inputApi.dispatch({
						phase = "InputCancelled",
						key = held.keyName, type = typeName,
						x = held.x, y = held.y, z = held.z,
					})
				end
			end
			-- Hanya pad ini: sumbu pad lain yang bertahan
			-- tidak disentuh (Dot PR85 loop2 P2).
			zeroGamepadAxes(typeName)
			pad.connected = false
			pad.buttons, pad.axes = {}, {}
			local anyConnected = false
			for _, other in inputState.gamepads do
				if other.connected then anyConnected = true end
			end
			setHostProperty("GamepadEnabled", anyConnected)
			fireSignal(serviceRecords.UserInputService,
				"GamepadDisconnected",
				enumItem("UserInputType", typeName))
		end
		inputState.dirtySeq += 1
		markDirty(serviceRecords.UserInputService, "Gamepad")
		return true
	end
	function inputApi.setTextBoxFocused(record)
		local previous = inputState.focusedTextBox
		if previous == record then return end
		inputState.focusedTextBox = record
		if previous ~= nil and not previous.destroyed then
			fireSignal(serviceRecords.UserInputService,
				"TextBoxFocusReleased", previous.proxy)
		end
		if record ~= nil then
			fireSignal(serviceRecords.UserInputService,
				"TextBoxFocused", record.proxy)
		end
	end
	function inputApi.buttonPress(record, phase, typeName, x, y, pointerId)
		local name = record._contextActionName
		if name == nil then return false end
		local action = inputState.actions[name]
		local heldKey = "ContextButton:" .. name .. ":"
			.. tostring(pointerId or 0)
		if phase == "down" then
			if action == nil or action.button ~= record then
				return false
			end
			if inputState.heldByKey[heldKey] ~= nil then
				return true
			end
			local obj = makeInputObject("Begin", "",
				typeName or "Touch", x or 0, y or 0, 0, 0, 0, 0)
			callAction(action, "Begin", obj)
			-- Self-rebind/unbind di dalam Begin tombol:
			-- instans lama Cancel tepat sekali, pengganti
			-- tidak menerima terminal press ini. Tombol
			-- lama ter-destroy, jadi up fisik tidak akan
			-- sampai: UIS Began/Ended(Cancel) dipasangkan
			-- sekarang dan tidak ada entri held yang
			-- memblokir press tombol pengganti.
			if not isRegistered(action) then
				local cancelObj = makeInputObject("Cancel", "",
					typeName or "Touch", x or 0, y or 0,
					0, 0, 0, 0)
				callAction(action, "Cancel", cancelObj)
				fireSignal(serviceRecords.UserInputService,
					"InputBegan", obj, true)
				fireSignal(serviceRecords.UserInputService,
					"InputEnded", cancelObj, true)
				return true
			end
			local held = {
				key = heldKey, keyName = "",
				typeName = typeName or "Touch",
				x = x or 0, y = y or 0, z = 0,
				actions = { action },
				sunk = true,
				buttonAction = action, buttonRecord = record,
				pointerId = pointerId or 0,
				processed = true, startedAt = virtualTime,
				startX = x or 0, startY = y or 0, moved = false,
				-- TouchLongPress slice63: tombol CAS ikut
				-- gesture yang sama; processed mengikuti
				-- Begin GUI, identitas GUI untuk fase
				-- GuiObject + terminal tepat sekali.
				longPress = false, longPressProcessed = true,
				guiId = record.id,
				guiPointerId = pointerId or 0,
			}
			inputState.heldByKey[heldKey] = held
			table.insert(inputState.held, held)
			-- Kandidat pinch/rotate slice64: sentuhan
			-- tombol CAS ikut pasangan yang sama dengan
			-- sentuhan GUI/dunia (sentuhan ketiga
			-- membatalkan kandidat).
			if held.typeName == "Touch" then
				inputApi.pinchRotateCandidates()
			end
			fireSignal(serviceRecords.UserInputService,
				"InputBegan", obj, true)
		elseif phase == "up" or phase == "cancel" then
			-- Terminal mengikuti instans pemilik press,
			-- bukan binding/tombol pengganti nama sama.
			local held = inputState.heldByKey[heldKey]
			if held == nil or held.buttonRecord ~= record then
				if action ~= nil and action.button == record then
					return true
				end
				return false
			end
			inputState.heldByKey[heldKey] = nil
			for i, entry in inputState.held do
				if entry == held then
					table.remove(inputState.held, i)
					break
				end
			end
			local stateName = phase == "up" and "End" or "Cancel"
			local obj = makeInputObject(stateName, "",
				held.typeName, x or held.x, y or held.y,
				0, 0, 0, 0)
			for _, heldAction in table.clone(held.actions) do
				callAction(heldAction, stateName, obj)
			end
			-- Terminal TouchLongPress tombol CAS
			-- (slice63) sebelum InputEnded, cermin
			-- jalur dispatch: Begin tanpa End/Cancel
			-- tidak boleh tertinggal.
			if held.typeName == "Touch" and held.longPress then
				held.longPress = false
				local guiId, owner = inputApi
					.guiLongPressOwner(held)
				local tx, ty = x or held.x, y or held.y
				fireSignal(serviceRecords.UserInputService,
					"TouchLongPress",
					{ makeTyped("Vector2",
						{ x = tx, y = ty }) },
					enumItem("UserInputState", stateName),
					true)
				inputApi.fireGuiLongPress(held, tx, ty,
					stateName, guiId, owner)
			end
			-- Terminal TouchPinch/TouchRotate tombol
			-- CAS (slice64) sebelum InputEnded, helper
			-- yang sama dengan dispatch/unbind.
			if held.typeName == "Touch" then
				local tx, ty = x or held.x, y or held.y
				local termPhase = phase == "up"
					and "InputEnded" or "InputCancelled"
				inputApi.pinchTerminal(held, tx, ty,
					termPhase)
				inputApi.rotateTerminal(held, tx, ty,
					termPhase)
			end
			fireSignal(serviceRecords.UserInputService,
				"InputEnded", obj, true)
		end
		return true
	end
	function inputApi.onDestroy(record)
		-- Purge ownership GUI record ini (Dot PR131 P3):
		-- Destroy di tengah gesture tidak meninggalkan
		-- record TouchTap/InputBegan; elemen yang dibuat
		-- ulang (termasuk id replica sama) tidak mewarisi
		-- ownership gesture lama. Kunci persis
		-- id:tipe:pointerId, record lain tidak tersentuh.
		local prefix = record.id .. ":"
		for _, owners in { inputState.guiTouchTapOwners,
			inputState.guiInputOwners } do
			for key in owners do
				if string.sub(key, 1, #prefix) == prefix then
					local rest = string.sub(key, #prefix + 1)
					if string.match(rest,
						"^Touch:%-?%d+$")
						or string.match(rest,
							"^MouseButton1:%-?%d+$")
						or string.match(rest,
							"^MouseButton2:%-?%d+$") then
						owners[key] = nil
					end
				end
			end
		end
		if record._contextActionName ~= nil
			and not record._inputSuppressDestroy then
			local action =
				inputState.actions[record._contextActionName]
			if action ~= nil and action.button == record then
				inputApi.unbind(action.name)
			end
		end
		if inputState.focusedTextBox == record then
			inputState.focusedTextBox = nil
			fireSignal(serviceRecords.UserInputService,
				"TextBoxFocusReleased", record.proxy)
		end
		-- slice67: objek terpilih yang di-Destroy
		-- membersihkan GuiService.SelectedObject +
		-- SelectionLost tepat sekali; elemen recreate
		-- tidak mewarisi seleksi lama.
		local guiService = serviceRecords.GuiService
		if guiService ~= nil then
			local current = guiService.properties
				.SelectedObject
			if current ~= nil
				and proxyToRecord[current] == record then
				guiService.properties.SelectedObject = nil
				markDirty(guiService, "SelectedObject")
				firePropertyChanged(guiService,
					"SelectedObject", nil)
				pathApi.announceSelection(guiService)
			end
			local img = guiService.properties
				.SelectionImageObject
			if img ~= nil and proxyToRecord[img] == record then
				guiService.properties.SelectionImageObject = nil
				markDirty(guiService, "SelectionImageObject")
				firePropertyChanged(guiService,
					"SelectionImageObject", nil)
			end
		end
	end
	function inputApi.snapshotJson()
		local service = serviceRecords.UserInputService
		local actions = {}
		for _, action in sortedActions() do
			local inputs = {}
			for _, input in action.bindings do
				local data = typedData[input]
				table.insert(inputs,
					data.enumName .. ":" .. data.name)
			end
			local position = nil
			if action.position ~= nil then
				local data = typedData[action.position]
				position = jsonArray(
					{ data.xs, data.xo, data.ys, data.yo })
			end
			table.insert(actions, {
				name = action.name, priority = action.priority,
				seq = action.seq,
				createTouchButton = action.createTouchButton,
				title = action.title,
				description = action.description,
				image = action.image, position = position,
				inputTypes = jsonArray(inputs),
				buttonId = action.button ~= nil
					and action.button.id or nil,
			})
		end
		-- slice66: perubahan ModalEnabled terderive
		-- disinkron di sini: sinyal Changed/
		-- GetPropertyChangedSignal fire + dirtySeq
		-- naik supaya host melepas pointer lock
		-- walau tidak ada tulis UIS/CAS.
		local modal = pathApi.modalEnabledNow()
		if inputState.lastModalEnabled ~= modal then
			inputState.lastModalEnabled = modal
			inputState.dirtySeq += 1
			firePropertyChanged(service,
				"ModalEnabled", modal)
		end
		local held = {}
		for _, entry in inputState.held do
			table.insert(held, entry.key)
		end
		local gamepads = {}
		for _, pad in inputApi.connectedGamepads() do
			table.insert(gamepads, typedData[pad].name)
		end
		return jsonEncodePlain({
			seq = inputState.dirtySeq,
			mouseBehavior = typedData[getPropertyValue(service,
				"MouseBehavior")].name,
			mouseIcon = getPropertyValue(service, "MouseIcon"),
			mouseIconEnabled = getPropertyValue(service,
				"MouseIconEnabled"),
			overrideMouseIconBehavior = typedData[
				getPropertyValue(service,
					"OverrideMouseIconBehavior")].name,
			mouseDeltaSensitivity = getPropertyValue(service,
				"MouseDeltaSensitivity"),
			modalEnabled = modal,
			preferredInput = inputState.preferred,
			lastInputType = inputState.lastType,
			actions = jsonArray(actions),
			held = jsonArray(held),
			gamepads = jsonArray(gamepads),
		})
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
	elseif kind == "Rect" then
		return { __t = kind, v = jsonArray(
			{ data.minx, data.miny, data.maxx, data.maxy }) }
	elseif kind == "CFrame" then
		return { __t = kind, v = {
			position = jsonArray({ data.x, data.y, data.z }),
			rotation = jsonArray(table.clone(data.r)) } }
	elseif kind == "ColorSequence" then
		-- Flatten [time, r, g, b, ...] untuk DomHud gradient.
		local flat = {}
		for _, keypoint in data.keypoints do
			local kp = typedData[keypoint]
			local color = typedData[kp.value]
			table.insert(flat, kp.time)
			table.insert(flat, color.r)
			table.insert(flat, color.g)
			table.insert(flat, color.b)
		end
		return { __t = kind, v = jsonArray(flat) }
	elseif kind == "Font" then
		return { __t = kind, v = {
			family = data.family,
			weight = typedData[data.weight].name,
			style = typedData[data.style].name } }
	elseif kind == "NumberSequence" then
		-- Flatten [time, value, envelope, ...].
		local flat = {}
		for _, keypoint in data.keypoints do
			local kp = typedData[keypoint]
			table.insert(flat, kp.time)
			table.insert(flat, kp.value)
			table.insert(flat, kp.envelope or 0)
		end
		return { __t = kind, v = jsonArray(flat) }
	end
	return nil
end

-- Hanya property yang benar-benar dibaca DomHud (T11 perf:
-- snapshot Desa 1,46MB -> jauh lebih kecil; props lain tetap
-- hidup di Luau, hanya tidak dikirim ke host DOM).
local GUI_SNAPSHOT_PROPS = {
	Active = true, AlwaysOnTop = true, AnchorPoint = true,
	ApplyStrokeMode = true, AspectRatio = true, AspectType = true,
	AutomaticCanvasSize = true, AutomaticSize = true,
	BackgroundColor3 = true, BackgroundTransparency = true,
	BorderColor3 = true, BorderMode = true, BorderSizePixel = true,
	CanvasPosition = true, CanvasSize = true,
	CellPadding = true, CellSize = true, ClipsDescendants = true,
	Color = true, CornerRadius = true, DisplayOrder = true,
	DominantAxis = true, Enabled = true, Face = true,
	FillDirection = true, FillDirectionMaxCells = true, Font = true,
	FontFace = true,
	GroupColor3 = true, GroupTransparency = true,
	HorizontalAlignment = true, IgnoreGuiInset = true,
	Image = true, ImageColor3 = true, ImageTransparency = true,
	LayoutOrder = true, LineHeight = true, MaxDistance = true,
	MaxVisibleGraphemes = true,
	MaxSize = true, MaxTextSize = true, MinSize = true,
	MinTextSize = true, Offset = true,
	Padding = true, PaddingBottom = true, PaddingLeft = true, PixelsPerStud = true,
	PaddingRight = true, PaddingTop = true, PlaceholderColor3 = true,
	PlaceholderText = true, Position = true, RichText = true,
	Rotation = true, Scale = true, ScaleType = true,
	ScrollBarThickness = true, ScrollingEnabled = true,
	Size = true, SizeConstraint = true, SliceScale = true,
	SortOrder = true, StartCorner = true, StudsOffset = true,
	Style = true,
	Text = true, TextColor3 = true, TextScaled = true, TextSize = true,
	TextStrokeColor3 = true, TextStrokeTransparency = true,
	TextTransparency = true, TextTruncate = true,
	TextWrapped = true,
	TextXAlignment = true, TextYAlignment = true,
	TextDirection = true,
	Thickness = true, TileSize = true, Transparency = true,
	VerticalAlignment = true, Visible = true, Wraps = true,
	ZIndex = true, ZIndexBehavior = true,
	-- GUI advanced (ADR-0054).
	Ambient = true, LightColor = true, LightDirection = true,
	CurrentCamera = true, HoverImage = true, PressedImage = true,
	ImageRectOffset = true, ImageRectSize = true,
	SliceCenter = true, ResampleMode = true,
	AutoButtonColor = true, ClearTextOnFocus = true,
	MultiLine = true, TextEditable = true,
	CursorPosition = true, SelectionStart = true,
	ScrollingDirection = true, ElasticBehavior = true,
	ScrollBarImageColor3 = true, ScrollBarImageTransparency = true,
	TopImage = true, MidImage = true, BottomImage = true,
	VerticalScrollBarPosition = true,
	VerticalScrollBarInset = true, HorizontalScrollBarInset = true,
	ItemLineAlignment = true, LineJoinMode = true,
	FlexMode = true, GrowRatio = true, ShrinkRatio = true,
			HorizontalFlex = true, VerticalFlex = true,
			FillEmptySpaceColumns = true, FillEmptySpaceRows = true,
			MajorAxis = true, CurrentPage = true,
}

local function guiNode(record)
	local props = {}
	for key in schemaFor(record.className) do
		if GUI_SNAPSHOT_PROPS[key] then
			-- CurrentPage efektif (slice41): snapshot
			-- DomHud tidak boleh membawa ref basi/nil
			-- padahal halaman pertama aktif.
			local value = getPropertyValue(record, key)
			if key == "CurrentPage"
				and record.className == "UIPageLayout" then
				local effective = pathApi.page.effective(record)
				value = effective ~= nil
					and effective.proxy or nil
			end
			local encoded = encodeGuiValue(value)
			if encoded ~= nil then
				props[key] = encoded
			end
		end
	end
	local children = {}
	for _, child in record.children do
		if isGuiClass(child.className) and not child.destroyed then
			table.insert(children, guiNode(child))
		end
	end
	local node = {
		id = record.id, className = record.className, name = record.name,
		props = props, children = jsonArray(children),
	}
	if record.className == "TextBox" then
		-- Perintah fokus Luau -> host (seq monoton; host hanya
		-- menjalankan seq yang belum pernah dijalankan).
		props.FocusSeq = record._focusSeq or 0
		props.FocusAction = record._focusAction or ""
		props.TextSeq = record._textSeq or 0
		props.TextAuthoredSeq = record._textAuthoredSeq or 0
		props.TextAuthoredAtAck = record._textAuthoredAtAck or 0
	end
	if record.className == "ScrollingFrame" then
		props.ScrollSeq = record._scrollSeq or 0
		props.CanvasAuthoredSeq = record._canvasAuthoredSeq or 0
		props.CanvasAuthoredAtAck =
			record._canvasAuthoredAtAck or 0
	end
	if record.className == "ViewportFrame" then
		-- Scene viewport (ADR-0054): descendant BasePart
		-- (WorldModel/Model) + kamera CurrentCamera/descendant
		-- pertama. Cap 256 part, total+truncated jujur.
		local parts = {}
		local total = 0
		local cameraNode = nil
		local current = getPropertyValue(record, "CurrentCamera")
		local currentRecord = type(current) == "table"
			and proxyToRecord[current] or nil
		local function walk(current2)
			for _, child in current2.children do
				if child.destroyed then continue end
				if child.className == "Camera"
					and cameraNode == nil then
					local cf = typedData[
						getPropertyValue(child, "CFrame")]
					cameraNode = {
						id = child.id,
						position = jsonArray({ cf.x, cf.y, cf.z }),
						rotation = jsonArray(table.clone(cf.r)),
						fieldOfView = getPropertyValue(
							child, "FieldOfView") or 70,
					}
				end
				if isAClass(child.className, "BasePart") then
					total += 1
					if #parts < 256 then
						local cf = typedData[
							getPropertyValue(child, "CFrame")]
						local size = typedData[
							getPropertyValue(child, "Size")]
						local color = typedData[
							getPropertyValue(child, "Color")]
						local shape = getPropertyValue(child, "Shape")
						local shapeData = type(shape) == "table"
							and typedData[shape] or nil
						table.insert(parts, {
							id = child.id,
							className = child.className,
							name = child.name,
							position = jsonArray(
								{ cf.x, cf.y, cf.z }),
							rotation = jsonArray(table.clone(cf.r)),
							size = jsonArray(
								{ size.x, size.y, size.z }),
							color = jsonArray(
								{ color.r, color.g, color.b }),
							transparency = getPropertyValue(
								child, "Transparency") or 0,
							shape = shapeData and shapeData.name
								or "Block",
						})
					end
				end
				walk(child)
			end
		end
		walk(record)
		if currentRecord ~= nil and not currentRecord.destroyed
			and currentRecord.className == "Camera" then
			local cf = typedData[
				getPropertyValue(currentRecord, "CFrame")]
			cameraNode = {
				id = currentRecord.id,
				position = jsonArray({ cf.x, cf.y, cf.z }),
				rotation = jsonArray(table.clone(cf.r)),
				fieldOfView = getPropertyValue(
					currentRecord, "FieldOfView") or 70,
			}
		end
		node.viewport = {
			parts = jsonArray(parts), total = total,
			truncated = total > #parts, camera = cameraNode,
		}
	end
	return node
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
	-- ADR-0046: rantai ancestor adornee untuk
	-- occlusion label DOM: part struktur milik sign sendiri (beton
	-- gerbang Banten yang mengelilingi papan) tidak boleh
	-- meng-occlude labelnya. Cycle-safe, dedupe, urutan walk ke atas.
	-- Di dalam fungsi: chunk bootstrap dekat limit 200 local.
	local function ancestorIdsOf(record, adornee)
		local ids, seen = {}, {}
		local function walk(start)
			local cursor, guard = start, 0
			while cursor ~= nil and guard < 128 do
				guard += 1
				if cursor.id ~= nil and not seen[cursor.id] then
					seen[cursor.id] = true
					table.insert(ids, cursor.id)
				end
				cursor = cursor.parent
			end
		end
		-- Hanya rantai adornee: parent GUI bukan ancestor adornee
		-- eksplisit tidak boleh ikut ter-exclude (dinding tempat
		-- BillboardGui di-parent tetap menghalangi label Adornee
		-- di belakangnya, review Sol slice9).
		walk(adornee ~= nil and adornee.parent or nil)
		return jsonArray(ids)
	end

	local screen = {}
	for _, child in playerGuiRecord.children do
		if child.className == "ScreenGui" and not child.destroyed then
			table.insert(screen, guiNode(child))
		end
	end
	local world = {}
	for record in worldGuiRecords do
		if not record.destroyed and guiAncestryVisible(record) then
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
				node.adorneeAncestorIds = ancestorIdsOf(record, adornee)
				table.insert(world, node)
			end
		end
	end
	table.sort(world, function(a, b) return a.id < b.id end)
	return jsonEncodePlain({
		screen = jsonArray(screen), world = jsonArray(world),
	})
end

-- Replikasi server->client (V9) -----------------------------------
-- Semantik Roblox subset single-player: instance di bawah
-- Workspace/ReplicatedStorage/ReplicatedFirst/Lighting/PlayerGui
-- milik server terlihat client; ServerStorage/ServerScriptService/
-- StarterGui/StarterPlayer tidak. Character/player/camera punya
-- id sama di kedua konteks dan disinkronkan host terpisah, jadi
-- subtree-nya dikecualikan (kecuali isi PlayerGui). Pengecualian
-- (Ragunan proof 2026-12-15): atribut Player server tereplikasi
-- ke LocalPlayer client seperti Roblox — HUD client membaca
-- atribut itu; tanpa ini counter HUD tidak pernah sinkron.
-- Hanya delta atribut; props/name/parent/tag Player tidak ikut.
do
local REPLICABLE_ROOTS = {
	Workspace = true, ReplicatedStorage = true,
	ReplicatedFirst = true, Lighting = true,
}
local function isReplicable(record)
	if record.destroyed or record == gameRecord
		or record == playerRecord or record == playerGuiRecord
		or record.id == "camera:local" then
		return false
	end
	local cursor = record.parent
	while cursor ~= nil do
		if cursor == characterRecord then
			return false
		end
		if cursor == playerGuiRecord then
			return true
		end
		if REPLICABLE_ROOTS[cursor.className]
			and cursor.parent == gameRecord then
			return true
		end
		cursor = cursor.parent
	end
	return false
end

-- Registry awal (fix loop1 Dot PR#47 P2): instance bundle yang
-- sudah tereplikasi sejak hidrasi (id sama di client) tercatat,
-- jadi destroy/pindah keluar root sebelum update pertama tetap
-- mengirim remove — bukan tertinggal hidup di client.
if CONTEXT_NAME == "server" then
	for _, record in recordsById do
		if isReplicable(record) then
			replicationState.ids[record.id] = true
		end
	end
end

-- Encode nilai property/atribut ke format typed bundle supaya
-- decodeTyped di konteks penerima bisa merekonstruksinya persis.
local function encodeTypedValue(value)
	if value == nil then
		return { __nil = true }
	end
	local t = type(value)
	if t == "boolean" or t == "number" or t == "string" then
		return value
	end
	if t ~= "table" then
		return nil
	end
	local target = proxyToRecord[value]
	if target ~= nil then
		return { ["$type"] = "Ref", value = target.id }
	end
	local data = typedData[value]
	if data == nil then
		return nil
	end
	local kind = data.kind
	if kind == "Vector3" then
		return { ["$type"] = kind,
			value = jsonArray({ data.x, data.y, data.z }) }
	elseif kind == "Vector2" then
		return { ["$type"] = kind, value = jsonArray({ data.x, data.y }) }
	elseif kind == "Color3" then
		return { ["$type"] = kind,
			value = jsonArray({ data.r, data.g, data.b }) }
	elseif kind == "UDim" then
		return { ["$type"] = kind,
			value = jsonArray({ data.scale, data.offset }) }
	elseif kind == "UDim2" then
		return { ["$type"] = kind,
			value = jsonArray({ data.xs, data.xo, data.ys, data.yo }) }
	elseif kind == "CFrame" then
		return { ["$type"] = kind, value = {
			position = jsonArray({ data.x, data.y, data.z }),
			rotation = jsonArray(table.clone(data.r)) } }
	elseif kind == "EnumItem" then
		return { ["$type"] = "Enum",
			value = { enum = data.enumName, name = data.name } }
	elseif kind == "BrickColor" then
		return { ["$type"] = kind, value = data.number }
	elseif kind == "NumberRange" then
		return { ["$type"] = kind, value = { min = data.min, max = data.max } }
	elseif kind == "Rect" then
		return { ["$type"] = kind, value = {
			min = jsonArray({ data.minx, data.miny }),
			max = jsonArray({ data.maxx, data.maxy }) } }
	elseif kind == "ColorSequence" then
		local keypoints = {}
		for _, keypoint in data.keypoints do
			local kp = typedData[keypoint]
			local color = typedData[kp.value]
			table.insert(keypoints, jsonArray({
				kp.time, jsonArray({ color.r, color.g, color.b }) }))
		end
		return { ["$type"] = kind, value = jsonArray(keypoints) }
	elseif kind == "Font" then
		return { ["$type"] = kind, value = {
			family = data.family,
			weight = typedData[data.weight].name,
			style = typedData[data.style].name } }
	elseif kind == "NumberSequence" then
		local keypoints = {}
		for _, keypoint in data.keypoints do
			local kp = typedData[keypoint]
			table.insert(keypoints, jsonArray({
				kp.time, kp.value, kp.envelope or 0 }))
		end
		return { ["$type"] = kind, value = jsonArray(keypoints) }
	end
	return nil
end

local function replicationDepth(record)
	local depth = 0
	local cursor = record.parent
	while cursor ~= nil do
		depth += 1
		cursor = cursor.parent
	end
	return depth
end

-- Drain perubahan server -> JSON entry create/delta/remove.
-- Create (instance pertama kali tereplikasi: runtime baru atau
-- pindah masuk root) membawa snapshot penuh property berskema
-- (nilai efektif termasuk default) + atribut + tag + parent.
-- Sesudahnya hanya delta field yang berubah (fix loop1 Dot
-- PR#47 P1) supaya state lokal client tidak ditimpa. Remove
-- untuk instance yang pernah tereplikasi (termasuk bundle sejak
-- hidrasi) lalu destroy / keluar root tereplikasi. Ancestry
-- descendant yang tetap di dalam root tidak menghasilkan entry.
function replicationState.drain()
	if CONTEXT_NAME ~= "server" then
		return "[]"
	end
	local records = replicationState.order
	local deltas = replicationState.deltas
	replicationState.set, replicationState.order = {}, {}
	replicationState.deltas = {}
	table.sort(records, function(a, b)
		return replicationDepth(a) < replicationDepth(b)
	end)
	local entries = {}
	for _, record in records do
		local delta = deltas[record]
			or { props = {}, attrs = {}, tags = {} }
		if record == playerRecord and not record.destroyed then
			-- Atribut Player saja (lihat catatan V9 di atas):
			-- entry delta tanpa create/props/parent, record
			-- LocalPlayer client ber-id sama menerima sinyal
			-- AttributeChanged/GetAttributeChangedSignal.
			local attributes = {}
			for key in delta.attrs do
				attributes[key] =
					encodeTypedValue(record.attributes[key])
			end
			if next(attributes) ~= nil then
				table.insert(entries, {
					id = record.id, attributes = attributes,
				})
			end
		elseif isReplicable(record) then
			if not replicationState.ids[record.id] then
				local props = {}
				for key in schemaFor(record.className) do
					-- CurrentPage NotReplicated: tidak
					-- ikut snapshot create runtime.
					local encoded = not (
						record.className == "UIPageLayout"
						and key == "CurrentPage")
						and encodeTypedValue(
						getPropertyValue(record, key))
					if encoded ~= nil and encoded ~= false then
						props[key] = encoded
					end
				end
				-- Property bundle di luar skema ikut menyeberang.
				for key, value in record.properties do
					if props[key] == nil
						and not (
							record.className == "UIPageLayout"
							and key == "CurrentPage") then
						local encoded = encodeTypedValue(value)
						if encoded ~= nil then
							props[key] = encoded
						end
					end
				end
				local attributes = {}
				for key, value in record.attributes do
					local encoded = encodeTypedValue(value)
					if encoded ~= nil then
						attributes[key] = encoded
					end
				end
				replicationState.ids[record.id] = true
				table.insert(entries, {
					id = record.id, create = true,
					className = record.className,
					name = record.name,
					parentChanged = true,
					parentId = record.parent and record.parent.id or nil,
					props = props, attributes = attributes,
					tags = jsonArray(table.clone(record.tagsList)),
				})
			else
				local entry = { id = record.id }
				local hasDelta = false
				if delta.name then
					entry.name = record.name
					hasDelta = true
				end
				if delta.parent then
					entry.parentChanged = true
					entry.parentId = record.parent
						and record.parent.id or nil
					hasDelta = true
				end
				local props = {}
				for key in delta.props do
					local encoded = encodeTypedValue(
						getPropertyValue(record, key))
					if encoded ~= nil then
						props[key] = encoded
						hasDelta = true
					end
				end
				if next(props) ~= nil then entry.props = props end
				local attributes = {}
				for key in delta.attrs do
					-- Nilai akhir (nil = hapus, ter-encode __nil).
					attributes[key] =
						encodeTypedValue(record.attributes[key])
					hasDelta = true
				end
				if next(attributes) ~= nil then
					entry.attributes = attributes
				end
				local tagsAdd, tagsRemove = {}, {}
				for tag in delta.tags do
					-- Keadaan akhir menentukan add/remove (add+remove
					-- dalam satu batch netral ke keadaan akhir).
					if record.tags[tag] then
						table.insert(tagsAdd, tag)
					else
						table.insert(tagsRemove, tag)
					end
					hasDelta = true
				end
				if #tagsAdd > 0 then
					entry.tagsAdd = jsonArray(tagsAdd)
				end
				if #tagsRemove > 0 then
					entry.tagsRemove = jsonArray(tagsRemove)
				end
				if hasDelta then
					table.insert(entries, entry)
				end
			end
		elseif replicationState.ids[record.id] then
			replicationState.ids[record.id] = nil
			table.insert(entries, { id = record.id, remove = true })
		end
	end
	return jsonEncodePlain(jsonArray(entries))
end

-- Terapkan entry replikasi di client berfase (fix loop1 Dot
-- PR#47 P2): (1) alokasi record baru, (2) name/property/atribut/
-- tag delta dengan sinyal seperti mutasi lokal, (3) reparent
-- urut kedalaman akhir — descendant yang pindah keluar parent
-- yang akan di-remove selamat, (4) resolve Ref tertunda dengan
-- sinyal property, (5) remove/destroy terakhir.
-- Fix loop2 Dot PR#47 P2: alokasi HANYA entry.create — delta
-- untuk replica yang hilang di client (di-destroy LocalScript)
-- diabaikan, bukan dialokasi jadi orphan tanpa class/parent;
-- destroy lokal tetap berlaku sampai server remove+create id
-- baru. Ref yang targetnya belum tereplikasi disimpan di
-- replicationState.pendingRefs lintas batch (nilai field jadi
-- nil, bukan target lama basi), gugur saat field di-reassign
-- atau record/target di-remove, resolve saat target tiba.
function replicationState.apply(json)
	local entries = stripJsonMarkers(jsonDecode(json))
	local applied = 0
	local function pendingKey(record, kind, key)
		return record.id .. "\0" .. kind .. "\0" .. key
	end
	local function decodeValue(encoded)
		if type(encoded) == "table" and encoded.__nil then
			return nil, true
		end
		local value = decodeTyped(encoded)
		if type(value) == "table" and rawget(value, "__refId") ~= nil then
			local target = recordsById[rawget(value, "__refId")]
			return target and target.proxy or nil, target == nil
		end
		return value, false
	end
	local function writeProperty(record, key, value, isNew)
		if isNew then
			record.properties[key] = value
			return
		end
		-- CanvasPosition page-owned: bandingkan cache
		-- tersimpan, bukan derive saat read.
		local old
		if record.className == "ScrollingFrame"
			and key == "CanvasPosition"
			and pathApi.page ~= nil
			and pathApi.page.layoutOf(record) ~= nil then
			old = record.properties[key]
		else
			old = getPropertyValue(record, key)
		end
		local same = old == value
			or (type(old) == "table" and type(value) == "table"
				and typedKind[old] ~= nil
				and typedEquals(old, value))
		-- Alias BodyColors bernilai sama diteruskan ke
		-- setPropertyValue (Dot PR75 P2 loop2): di sana no-op
		-- hanya bila pasangannya juga tidak berubah, jadi
		-- BrickColor sama sesudah Color3 off-palette tetap
		-- mengkanonisasi pasangan + berakhir di ekor `changed`
		-- client, dan Color3 palet sesudahnya no-op murni.
		if same and not (record.className == "BodyColors"
			and bodyColorAliasApi.alias(key) ~= nil)
			and not (pathApi.font.isTextClass(record.className)
				and (key == "Font" or key == "FontFace")) then
			return
		end
		-- Property di luar skema: tulis langsung + sinyal,
		-- setPropertyValue akan Tier3.
		if schemaFor(record.className)[key] ~= nil then
			-- CurrentPage NotReplicated (Dot PR108 R1
			-- P2): delta/snapshot runtime lain diabaikan,
			-- halaman lokal penerima tidak berubah dan
			-- tidak ada event halaman dari replikasi.
			if record.className == "UIPageLayout"
				and key == "CurrentPage" then
				return
			else
				setPropertyValue(record, key, value)
			end
		else
			record.properties[key] = value
			markDirty(record, key)
			firePropertyChanged(record, key, value)
		end
	end
	-- Pasangan alias BodyColors dalam satu delta adalah satu
	-- commit per grup (Dot PR75 loop3 P2), bukan dua tulis
	-- berurutan: menerapkan BrickColor lalu Color3 terpisah
	-- mem-fire callback pada nilai antara (Color3 palet
	-- sementara) dan separuh pasangan kedua menimpa tulisan
	-- callback yang menulis sekali. Di sini kedua nilai akhir
	-- disimpan dan prop commit tercatat dirty (+replikasi)
	-- sebelum notifikasi pertama, jadi callback melihat
	-- pasangan akhir dan tulisannya penulis terakhir.
	-- Ekor `changed` mempertahankan semantik urutan lama
	-- BrickColor->Color3: Color3 di luar palet BrickColor-nya
	-- hanya bisa hasil penulis Color3 (ekor Color3); pasangan
	-- palet konsisten berakhir di BrickColor. Prop bukan-ekor
	-- yang tidak berubah tidak tercatat/dinotifikasi
	-- (palet->eksak hanya Color3), ekor selalu tercatat +
	-- dinotifikasi walau nilainya sama (eksak->palet:
	-- BrickColor sama tetap penulis terakhir, loop2), dan
	-- pasangan yang sudah sama persis no-op murni.
	local function commitBodyColorPair(record, group, brickValue, color3Value)
		local brickKey = group .. "Color"
		local color3Key = group .. "Color3"
		local brickChanged = not typedEquals(
			getPropertyValue(record, brickKey), brickValue)
		local color3Changed = not typedEquals(
			getPropertyValue(record, color3Key), color3Value)
		if not brickChanged and not color3Changed then return end
		local _, paletteValue = bodyColorAliasApi.value(
			record, brickKey, brickValue)
		local firstKey, firstValue, firstChanged
		local tailKey, tailValue
		if paletteValue == nil
			or not typedEquals(paletteValue, color3Value) then
			firstKey, firstValue, firstChanged =
				brickKey, brickValue, brickChanged
			tailKey, tailValue = color3Key, color3Value
		else
			firstKey, firstValue, firstChanged =
				color3Key, color3Value, color3Changed
			tailKey, tailValue = brickKey, brickValue
		end
		record.properties[brickKey] = brickValue
		record.properties[color3Key] = color3Value
		if firstChanged then
			markDirty(record, firstKey)
			replicationState.mark(record, "prop", firstKey)
		end
		markDirty(record, tailKey)
		replicationState.mark(record, "prop", tailKey)
		if firstChanged then
			firePropertyChanged(record, firstKey, firstValue)
		end
		firePropertyChanged(record, tailKey, tailValue)
	end
	-- Pasangan Font/FontFace dalam satu delta (slice44):
	-- satu commit atomik seperti BodyColors. Dua tulis
	-- berurutan akan menurunkan ulang sisi pasangan dari
	-- reverse-mapping ambigu (Montserrat Regular bisa
	-- Gotham/Montserrat) dan menimpa nilai server persis;
	-- di sini kedua nilai akhir server disimpan apa
	-- adanya sebelum notifikasi pertama, callback yang
	-- menulis sekali adalah penulis terakhir. Hanya sisi
	-- yang berubah yang dirty/dinotifikasi, tepat sekali;
	-- pasangan sama persis no-op murni.
	local function commitFontPair(record, fontValue, faceValue)
		local fontChanged = not typedEquals(
			getPropertyValue(record, "Font"), fontValue)
		local faceChanged = not typedEquals(
			getPropertyValue(record, "FontFace"), faceValue)
		if not fontChanged and not faceChanged then return end
		record.properties.Font = fontValue
		record.properties.FontFace = faceValue
		if fontChanged then
			markDirty(record, "Font")
			replicationState.mark(record, "prop", "Font")
		end
		if faceChanged then
			markDirty(record, "FontFace")
			replicationState.mark(record, "prop", "FontFace")
		end
		-- Revisi pasangan Font (Dot PR112 R1+R2 P2):
		-- commit receiver hanya menaikkan revisi sisi yang
		-- berubah/dipublikasikan, seperti write lokal.
		-- Ekor FontFace yang digantikan write bersarang
		-- listener Font tidak fire lagi, tapi ekor yang
		-- write bersarangnya hanya mengubah Font (alias
		-- FontFace sudah sama) tetap dipertahankan.
		record._fontRevisions = record._fontRevisions or {}
		if fontChanged then
			record._fontRevisions.Font =
				(record._fontRevisions.Font or 0) + 1
		end
		if faceChanged then
			record._fontRevisions.FontFace =
				(record._fontRevisions.FontFace or 0) + 1
		end
		local faceRevision = record._fontRevisions.FontFace
		if fontChanged then
			firePropertyChanged(record, "Font", fontValue)
		end
		if faceChanged
			and record._fontRevisions.FontFace == faceRevision then
			firePropertyChanged(record, "FontFace", faceValue)
		end
	end
	-- Fase 1: alokasi hanya untuk create (delta replica hilang
	-- diabaikan di semua fase: record nil).
	local allocated = {}
	for _, entry in entries do
		if entry.create and entry.className ~= nil
			and recordsById[entry.id] == nil then
			allocated[entry.id] = newRecord(
				entry.id, entry.className, entry.name or entry.id)
		end
	end
	-- Fase 2: name/property/atribut/tag.
	for _, entry in entries do
		if not entry.remove then
			local record = recordsById[entry.id]
			local isNew = allocated[entry.id] ~= nil
			if record ~= nil and not record.destroyed then
				if entry.name ~= nil and record.name ~= entry.name then
					record.name = entry.name
					if pathApi.noteWorldChange ~= nil then
						pathApi.noteWorldChange(record, "Name")
					end
					if not isNew then
						markDirty(record, "Name")
						firePropertyChanged(record, "Name", entry.name)
						-- Rename replikasi reorder halaman:
						-- CanvasPosition lokal derive ulang
						-- (Dot PR108 R3 P2).
						if pathApi.page ~= nil
							and pathApi.page.isPageChild(record) then
							local layout = pathApi.page
								.layoutOf(record.parent)
							if layout ~= nil then
								pathApi.page.syncCanvas(layout)
							end
						end
					end
				end
				-- Alias BodyColors: kunci BrickColor diurutkan
				-- sebelum Color3 pasangannya (urutan pairs tak
				-- tentu) supaya pasangan satu grup yang hadir
				-- berdua di delta di-commit sekali saat kunci
				-- BrickColor ditemui (commitBodyColorPair);
				-- prop alias tunggal tetap lewat writeProperty
				-- -> setPropertyValue yang mengkanonisasi
				-- pasangannya sebagai satu commit lokal.
				local propKeys = {}
				for key in entry.props or {} do
					table.insert(propKeys, key)
				end
				if pathApi.font.isTextClass(record.className) then
					table.sort(propKeys, function(a, b)
						local ra = a == "Font" and 0
							or a == "FontFace" and 1 or 2
						local rb = b == "Font" and 0
							or b == "FontFace" and 1 or 2
						if ra ~= rb then return ra < rb end
						return a < b
					end)
				end
				if record.className == "BodyColors" then
					local function aliasRank(key)
						local group, isColor3 = bodyColorAliasApi.alias(key)
						if group == nil then return 1 end
						return isColor3 and 2 or 0
					end
					table.sort(propKeys, function(a, b)
						local ra, rb = aliasRank(a), aliasRank(b)
						if ra ~= rb then return ra < rb end
						return a < b
					end)
				end
				local consumedPairKeys = {}
				for _, key in propKeys do
					if consumedPairKeys[key] then continue end
					local encoded = entry.props[key]
					-- Pasangan alias berdua di delta (bukan create:
					-- snapshot awal tanpa sinyal/dirty): satu commit
					-- per grup. Nilai tak valid/tak ter-resolve jatuh
					-- ke jalur per-prop lama (error/pending sama).
					if not isNew and record.className == "BodyColors" then
						local group, isColor3 =
							bodyColorAliasApi.alias(key)
						local color3Key = group ~= nil and not isColor3
							and group .. "Color3" or nil
						if color3Key ~= nil
							and entry.props[color3Key] ~= nil then
							local brickValue, brickUnresolved =
								decodeValue(encoded)
							local color3Value, color3Unresolved =
								decodeValue(entry.props[color3Key])
							if not brickUnresolved
								and not color3Unresolved
								and typedKind[brickValue] == "BrickColor"
								and typedKind[color3Value] == "Color3" then
								replicationState.pendingRefs[
									pendingKey(record, "prop", key)] = nil
								replicationState.pendingRefs[
									pendingKey(record, "prop", color3Key)] = nil
								consumedPairKeys[color3Key] = true
								commitBodyColorPair(record, group,
									brickValue, color3Value)
								continue
							end
						end
					end
					if not isNew and pathApi.font.isTextClass(record.className)
						and key == "Font"
						and entry.props.FontFace ~= nil then
						local fontValue, fontUnresolved =
							decodeValue(encoded)
						local faceValue, faceUnresolved =
							decodeValue(entry.props.FontFace)
						if not fontUnresolved
							and not faceUnresolved
							and typedKind[fontValue] == "EnumItem"
							and typedData[fontValue].enumName
								== "Font"
							and typedKind[faceValue] == "Font" then
							replicationState.pendingRefs[
								pendingKey(record, "prop", key)] = nil
							replicationState.pendingRefs[
								pendingKey(record, "prop",
									"FontFace")] = nil
							consumedPairKeys.FontFace = true
							commitFontPair(record,
								fontValue, faceValue)
							continue
						end
					end
					local value, unresolved = decodeValue(encoded)
					local pKey = pendingKey(record, "prop", key)
					if unresolved and type(encoded) == "table"
						and encoded["$type"] == "Ref"
						and encoded.value ~= nil then
						replicationState.pendingRefs[pKey] = {
							record = record, key = key,
							id = encoded.value, kind = "prop",
						}
						-- Target belum tiba: nil, bukan target
						-- lama basi (sinyal bila berubah).
						writeProperty(record, key, nil, isNew)
					else
						-- Reassign (termasuk Ref nil/resolved)
						-- menggugurkan pending lama field ini.
						replicationState.pendingRefs[pKey] = nil
						writeProperty(record, key, value, isNew)
					end
				end
				for key, encoded in entry.attributes or {} do
					local value, unresolved = decodeValue(encoded)
					local pKey = pendingKey(record, "attr", key)
					if unresolved and type(encoded) == "table"
						and encoded["$type"] == "Ref"
						and encoded.value ~= nil then
						replicationState.pendingRefs[pKey] = {
							record = record, key = key,
							id = encoded.value, kind = "attr",
						}
						value = nil
					else
						replicationState.pendingRefs[pKey] = nil
					end
					if record.attributes[key] ~= value then
						record.attributes[key] = value
						if not isNew then
							fireSignal(record, "AttributeChanged", key)
							local signal = record.attrSignals[key]
							if signal ~= nil then
								signal:Fire(value)
							end
						end
					end
				end
				if entry.tags ~= nil then
					-- Snapshot create: tag persis daftar server.
					local wantTags = {}
					for _, tag in entry.tags do
						wantTags[tag] = true
						if not record.tags[tag] then
							addTag(record, tag)
						end
					end
					for _, tag in table.clone(record.tagsList) do
						if not wantTags[tag] then
							removeTag(record, tag)
						end
					end
				else
					-- Delta tag: tag lokal client lain utuh.
					for _, tag in entry.tagsAdd or {} do
						if not record.tags[tag] then
							addTag(record, tag)
						end
					end
					for _, tag in entry.tagsRemove or {} do
						if record.tags[tag] then
							removeTag(record, tag)
						end
					end
				end
			end
		end
	end
	-- Fase 3: reparent (kedalaman akhir menaik; parent final
	-- terpasang sebelum anaknya).
	local reparents = {}
	for _, entry in entries do
		if not entry.remove and entry.parentChanged then
			table.insert(reparents, entry)
		end
	end
	local function finalDepth(entry, seen)
		if entry.parentId == nil or seen[entry.id] then return 0 end
		seen[entry.id] = true
		for _, other in entries do
			if other.id == entry.parentId and not other.remove then
				return 1 + finalDepth(other, seen)
			end
		end
		local parent = recordsById[entry.parentId]
		local depth = 1
		local cursor = parent and parent.parent or nil
		while cursor ~= nil do
			depth += 1
			cursor = cursor.parent
		end
		return depth
	end
	table.sort(reparents, function(a, b)
		return finalDepth(a, {}) < finalDepth(b, {})
	end)
	for _, entry in reparents do
		local record = recordsById[entry.id]
		if record ~= nil and not record.destroyed then
			local parent = entry.parentId ~= nil
				and recordsById[entry.parentId] or nil
			if parent ~= nil and record.parent ~= parent then
				setParent(record, parent)
			elseif allocated[entry.id] ~= nil and parent == nil then
				-- Parent belum tereplikasi (seharusnya tidak terjadi
				-- karena drain urut kedalaman): jangan bocorkan
				-- record yatim ke tree client.
				destroyRecord(record)
			elseif parent == nil and record.parent ~= nil then
				setParent(record, nil)
			end
		end
	end
	-- Fase 4: Ref tertunda (batch ini + sisa batch sebelumnya)
	-- dengan sinyal; yang targetnya belum tiba tetap pending.
	for pKey, pending in replicationState.pendingRefs do
		local target = recordsById[pending.id]
		if pending.record.destroyed then
			replicationState.pendingRefs[pKey] = nil
		elseif target ~= nil and not target.destroyed then
			replicationState.pendingRefs[pKey] = nil
			if pending.kind == "attr" then
				if pending.record.attributes[pending.key]
					~= target.proxy then
					pending.record.attributes[pending.key] =
						target.proxy
					fireSignal(pending.record,
						"AttributeChanged", pending.key)
					local signal =
						pending.record.attrSignals[pending.key]
					if signal ~= nil then
						signal:Fire(target.proxy)
					end
				end
			else
				writeProperty(pending.record, pending.key,
					target.proxy, false)
			end
		end
	end
	-- Fase 5: remove terakhir; pending milik record yang
	-- di-remove atau menarget id yang di-remove ikut gugur.
	for _, entry in entries do
		if entry.remove then
			for pKey, pending in replicationState.pendingRefs do
				if pending.record.id == entry.id
					or pending.id == entry.id then
					replicationState.pendingRefs[pKey] = nil
				end
			end
			local record = recordsById[entry.id]
			if record ~= nil and not record.destroyed then
				-- Server juga mengirim dirty otoritatif. Remove replica
				-- bisa hanya keluar scope, jadi bukan Destroy visual kedua.
				destroyRecord(record, true)
			end
		end
		applied += 1
	end
	return applied
end
end -- do replikasi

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
	-- Spesifikasi efek datar untuk dirty host (ADR-0049).
	-- Di dalam drain: main chunk bootstrap di batas 200 local
	-- Luau, local top-level baru membuat chunk gagal compile.
	local function encodeEffectProps(record, flags)
		-- Efek hidup host (ADR-0049): spesifikasi datar;
		-- renderer merge per key dari `changed`.
		local function colorSeq(key)
			local value = getPropertyValue(record, key)
			local data = type(value) == "table"
				and typedData[value] or nil
			if data ~= nil and data.kind == "Color3" then
				return jsonArray({ jsonArray(
					{ 0, data.r, data.g, data.b }) })
			end
			local out = {}
			if data ~= nil and data.kind == "ColorSequence" then
				for _, keypoint in data.keypoints do
					local kp = typedData[keypoint]
					local c = typedData[kp.value]
					table.insert(out, jsonArray(
						{ kp.time, c.r, c.g, c.b }))
				end
			end
			return jsonArray(out)
		end
		local function numberSeq(key)
			local value = getPropertyValue(record, key)
			if type(value) == "number" then
				return jsonArray({ jsonArray({ 0, value, 0 }) })
			end
			local data = type(value) == "table"
				and typedData[value] or nil
			local out = {}
			if data ~= nil and data.kind == "NumberSequence" then
				for _, keypoint in data.keypoints do
					local kp = typedData[keypoint]
					table.insert(out, jsonArray(
						{ kp.time, kp.value, kp.envelope or 0 }))
				end
			end
			return jsonArray(out)
		end
		local function rangeOf(key)
			local data = typedData[getPropertyValue(record, key)]
			return jsonArray({ data.min, data.max })
		end
		local function enumName(key)
			return typedData[getPropertyValue(record, key)].name
		end
		if record.className == "Fire" or record.className == "Smoke"
			or record.className == "Sparkles" then
			-- Preset (ADR-0056): hanya properti authored-nya.
			local colorKey = "Color"
			if record.className == "Sparkles" then
				-- Penulis terakhir Color/SparkleColor menang
				-- (urutan changed; tanpa keduanya SparkleColor).
				colorKey = "SparkleColor"
				for _, changedKey in (flags and flags.changed or {}) do
					if changedKey == "Color"
						or changedKey == "SparkleColor" then
						colorKey = changedKey
					end
				end
			end
			local preset = {
				enabled = getPropertyValue(record, "Enabled"),
				colorSeq = colorSeq(colorKey),
				timeScale = getPropertyValue(record, "TimeScale"),
			}
			if record.className == "Fire" then
				preset.secondaryColorSeq = colorSeq("SecondaryColor")
				preset.heat = getPropertyValue(record, "Heat")
				preset.effectSize = getPropertyValue(record, "Size")
			elseif record.className == "Smoke" then
				preset.opacity = getPropertyValue(record, "Opacity")
				preset.riseVelocity = getPropertyValue(
					record, "RiseVelocity")
				preset.effectSize = getPropertyValue(record, "Size")
			end
			return preset
		end
		local fx = {
			enabled = getPropertyValue(record, "Enabled"),
			texture = getPropertyValue(record, "Texture"),
			colorSeq = colorSeq("Color"),
			transparencySeq = numberSeq("Transparency"),
			lightEmission = getPropertyValue(record, "LightEmission"),
			lightInfluence = getPropertyValue(record, "LightInfluence"),
		}
		if record.className == "ParticleEmitter" then
			local spread = typedData[
				getPropertyValue(record, "SpreadAngle")]
			local accel = typedData[
				getPropertyValue(record, "Acceleration")]
			fx.rate = getPropertyValue(record, "Rate")
			fx.lifetime = rangeOf("Lifetime")
			fx.speed = rangeOf("Speed")
			fx.spreadAngle = jsonArray({ spread.x, spread.y })
			fx.acceleration = jsonArray({ accel.x, accel.y, accel.z })
			fx.drag = getPropertyValue(record, "Drag")
			fx.lockedToPart = getPropertyValue(record, "LockedToPart")
			fx.velocityInheritance = getPropertyValue(
				record, "VelocityInheritance")
			fx.emissionDirection = enumName("EmissionDirection")
			fx.shape = enumName("Shape")
			fx.shapeStyle = enumName("ShapeStyle")
			fx.shapeInOut = enumName("ShapeInOut")
			fx.shapePartial = getPropertyValue(record, "ShapePartial")
			fx.sizeSeq = numberSeq("Size")
			fx.squashSeq = numberSeq("Squash")
			fx.rotation = rangeOf("Rotation")
			fx.rotSpeed = rangeOf("RotSpeed")
			fx.zOffset = getPropertyValue(record, "ZOffset")
			fx.timeScale = getPropertyValue(record, "TimeScale")
			fx.flipbookLayout = enumName("FlipbookLayout")
			if record._emitQueue ~= nil and record._emitQueue > 0 then
				fx.emitCount = record._emitQueue
				record._emitQueue = 0
				end
			else
			for _, pair in { { "Attachment0", "attachment0Id" },
				{ "Attachment1", "attachment1Id" } } do
				local ref = getPropertyValue(record, pair[1])
				local target = type(ref) == "table"
					and proxyToRecord[ref] or nil
				if target ~= nil then fx[pair[2]] = target.id end
			end
			fx.textureLength = getPropertyValue(record, "TextureLength")
			fx.textureMode = enumName("TextureMode")
			fx.faceCamera = getPropertyValue(record, "FaceCamera")
			fx.brightness = getPropertyValue(record, "Brightness")
			if record.className == "Beam" then
				fx.width0 = getPropertyValue(record, "Width0")
				fx.width1 = getPropertyValue(record, "Width1")
				fx.curveSize0 = getPropertyValue(record, "CurveSize0")
				fx.curveSize1 = getPropertyValue(record, "CurveSize1")
				fx.segments = getPropertyValue(record, "Segments")
				fx.textureSpeed = getPropertyValue(record, "TextureSpeed")
				fx.zOffset = getPropertyValue(record, "ZOffset")
			else
				fx.trailLifetime = getPropertyValue(record, "Lifetime")
				fx.minLength = getPropertyValue(record, "MinLength")
				fx.maxLength = getPropertyValue(record, "MaxLength")
				fx.widthScaleSeq = numberSeq("WidthScale")
			end
		end
		return fx
	end
	local MOVER_CLASSES = {
		BodyVelocity = true, BodyForce = true, BodyGyro = true,
		BodyPosition = true, AlignPosition = true,
		AlignOrientation = true, LinearVelocity = true,
		AngularVelocity = true,
	}
	local function encodeMoverProps(record)
		-- Snapshot datar mover (ADR-0057); pola encodeConstraint.
		local pairsList = {
			{ "Enabled", "enabled" }, { "Visible", "visible" },
			{ "Attachment0", "attachment0Id" },
			{ "Attachment1", "attachment1Id" },
			{ "Velocity", "velocity" }, { "Force", "force" },
			{ "Position", "position" }, { "CFrame", "cframe" },
			{ "MaxForce", "maxForce" },
			{ "MaxTorque", "maxTorque" },
			{ "P", "p" }, { "D", "d" }, { "Mode", "mode" },
			{ "MaxVelocity", "maxVelocity" },
			{ "MaxAngularVelocity", "maxAngularVelocity" },
			{ "Responsiveness", "responsiveness" },
			{ "RigidityEnabled", "rigidityEnabled" },
			{ "ReactionForceEnabled", "reactionForceEnabled" },
			{ "ReactionTorqueEnabled", "reactionTorqueEnabled" },
			{ "ApplyAtCenterOfMass", "applyAtCenterOfMass" },
			{ "PrimaryAxisOnly", "primaryAxisOnly" },
			{ "AlignType", "alignType" },
			{ "VectorVelocity", "vectorVelocity" },
			{ "PlaneVelocity", "planeVelocity" },
			{ "LineVelocity", "lineVelocity" },
			{ "VelocityConstraintMode", "velocityConstraintMode" },
			{ "ForceLimitsEnabled", "forceLimitsEnabled" },
			{ "ForceLimitMode", "forceLimitMode" },
			{ "MaxAxesForce", "maxAxesForce" },
			{ "MaxPlanarAxesForce", "maxPlanarAxesForce" },
			{ "LineDirection", "lineDirection" },
			{ "PrimaryTangentAxis", "primaryTangentAxis" },
			{ "SecondaryTangentAxis", "secondaryTangentAxis" },
			{ "RelativeTo", "relativeTo" },
			{ "AngularVelocity", "angularVelocity" },
		}
		local schema = schemaFor(record.className)
		local out = {}
		for _, pair in pairsList do
			local spec = schema[pair[1]]
			if spec ~= nil then
				local value = getPropertyValue(record, pair[1])
				if spec.kind == "Ref" then
					local target = type(value) == "table"
						and proxyToRecord[value] or nil
					if target ~= nil then
						out[pair[2]] = target.id
					end
				elseif spec.kind == "Enum" then
					out[pair[2]] = typedData[value].name
				elseif spec.kind == "Vector3" then
					local v = typedData[value]
					out[pair[2]] = jsonArray({ v.x, v.y, v.z })
				elseif spec.kind == "Vector2" then
					local v = typedData[value]
					out[pair[2]] = jsonArray({ v.x, v.y })
				elseif spec.kind == "CFrame" then
					local v = typedData[value]
					out[pair[2]] = {
						position = jsonArray({ v.x, v.y, v.z }),
						rotation = jsonArray(table.clone(v.r)),
					}
				else
					out[pair[2]] = value
				end
			end
		end
		return out
	end
	local function encodeConstraintProps(record)
		-- Snapshot datar constraint (ADR-0053); host merge hanya
		-- field yang key Luau-nya ada di `changed` (ref nil =
		-- field absen). Di dalam drain: batas local chunk.
		local pairsList = {
			{ "Enabled", "enabled" }, { "Part0", "part0Id" },
			{ "Part1", "part1Id" },
			{ "Attachment0", "attachment0Id" },
			{ "Attachment1", "attachment1Id" },
			{ "ActuatorType", "actuatorType" },
			{ "AngularActuatorType", "angularActuatorType" },
			{ "AngularSpeed", "angularSpeed" },
			{ "LimitsEnabled", "limitsEnabled" },
			{ "AngularLimitsEnabled", "angularLimitsEnabled" },
			{ "LowerAngle", "lowerAngle" },
			{ "UpperAngle", "upperAngle" },
			{ "MotorMaxTorque", "motorMaxTorque" },
			{ "MotorMaxAcceleration", "motorMaxAcceleration" },
			{ "MotorMaxAngularAcceleration",
				"motorMaxAngularAcceleration" },
			{ "MotorMaxForce", "motorMaxForce" },
			{ "Restitution", "restitution" },
			{ "AngularRestitution", "angularRestitution" },
			{ "ServoMaxTorque", "servoMaxTorque" },
			{ "ServoMaxForce", "servoMaxForce" },
			{ "TargetAngle", "targetAngle" },
			{ "TargetPosition", "targetPosition" },
			{ "AngularResponsiveness", "angularResponsiveness" },
			{ "Radius", "radius" }, { "Visible", "visible" },
			{ "Coils", "coils" }, { "Damping", "damping" },
			{ "FreeLength", "freeLength" },
			{ "MaxForce", "maxForce" },
			{ "MaxLength", "maxLength" },
			{ "MinLength", "minLength" },
			{ "Stiffness", "stiffness" },
			{ "Thickness", "thickness" }, { "Length", "length" },
			{ "WinchEnabled", "winchEnabled" },
			{ "WinchForce", "winchForce" },
			{ "WinchResponsiveness", "winchResponsiveness" },
			{ "WinchSpeed", "winchSpeed" },
			{ "WinchTarget", "winchTarget" },
			{ "LimitAngle0", "limitAngle0" },
			{ "LimitAngle1", "limitAngle1" },
			{ "MaxFrictionTorque", "maxFrictionTorque" },
			{ "TwistLimitsEnabled", "twistLimitsEnabled" },
			{ "TwistLowerAngle", "twistLowerAngle" },
			{ "TwistUpperAngle", "twistUpperAngle" },
			{ "LowerLimit", "lowerLimit" },
			{ "UpperLimit", "upperLimit" },
			{ "Size", "size" }, { "Speed", "speed" },
			{ "InclinationAngle", "inclinationAngle" },
			{ "RelativeTo", "relativeTo" },
			{ "Torque", "torque" },
		}
		local schema = schemaFor(record.className)
		local out = {}
		for _, pair in pairsList do
			if schema[pair[1]] ~= nil then
				local value = getPropertyValue(record, pair[1])
				if pair[1] == "Part0" or pair[1] == "Part1"
					or pair[1] == "Attachment0"
					or pair[1] == "Attachment1" then
					local target = type(value) == "table"
						and proxyToRecord[value] or nil
					if target ~= nil then out[pair[2]] = target.id end
				elseif pair[1] == "ActuatorType"
					or pair[1] == "AngularActuatorType"
					or pair[1] == "RelativeTo" then
					out[pair[2]] = typedData[value].name
				elseif pair[1] == "Torque" then
					local v = typedData[value]
					out.torque = jsonArray({ v.x, v.y, v.z })
				else
					out[pair[2]] = value
				end
			end
		end
		return out
	end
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
				props.LocalTransparencyModifier = getPropertyValue(
					record, "LocalTransparencyModifier")
				props.CanCollide = getPropertyValue(record, "CanCollide")
				props.CanTouch = getPropertyValue(record, "CanTouch")
				props.CanQuery = getPropertyValue(record, "CanQuery")
				props.CastShadow = getPropertyValue(record, "CastShadow")
				-- Fisika host (ADR-0053): snapshot authored;
				-- host merge velocity hanya bila key velocity
				-- ada di `changed` (readback solver tidak echo).
				local vel = typedData[getPropertyValue(
					record, "AssemblyLinearVelocity")]
				local avel = typedData[getPropertyValue(
					record, "AssemblyAngularVelocity")]
				props.Physics = {
					anchored = getPropertyValue(record, "Anchored"),
					massless = getPropertyValue(record, "Massless"),
					velocity = jsonArray({ vel.x, vel.y, vel.z }),
					angularVelocity = jsonArray(
						{ avel.x, avel.y, avel.z }),
				}
				props.Material = typedData[getPropertyValue(record, "Material")].name
				if record.className == "MeshPart" then
					props.Mesh = {
						MeshId = getPropertyValue(record, "MeshId"),
						TextureID = getPropertyValue(record, "TextureID"),
						DoubleSided = getPropertyValue(record, "DoubleSided"),
						CollisionFidelity = typedData[getPropertyValue(record, "CollisionFidelity")].name,
						RenderFidelity = typedData[getPropertyValue(record, "RenderFidelity")].name,
					}
				end
			elseif isAClass(record.className, "DataModelMesh") then
				local mesh = {}
				for _, key in { "Scale", "Offset", "VertexColor" } do
					local v = typedData[getPropertyValue(record, key)]
					mesh[key] = jsonArray({ v.x, v.y, v.z })
				end
				if record.className == "SpecialMesh" then
					mesh.MeshType = typedData[getPropertyValue(record, "MeshType")].name
					mesh.MeshId = getPropertyValue(record, "MeshId")
					mesh.TextureId = getPropertyValue(record, "TextureId")
				elseif isAClass(record.className, "BevelMesh") then
					mesh.Bevel = getPropertyValue(record, "Bevel")
					mesh.Bulge = getPropertyValue(record, "Bulge")
				end
				props.Mesh = mesh
			elseif record.className == "Humanoid" then
				props.WalkSpeed = getPropertyValue(record, "WalkSpeed")
				props.JumpHeight = getPropertyValue(record, "JumpHeight")
				props.Health = getPropertyValue(record, "Health")
				props.RigType = typedData[getPropertyValue(record, "RigType")].name
			elseif record.className == "BodyColors" then
				local colors, bricks = {}, {}
				for _, key in { "Head", "Torso", "LeftArm", "RightArm",
					"LeftLeg", "RightLeg" } do
					local c = typedData[getPropertyValue(record, key .. "Color3")]
					local group = string.lower(string.sub(key, 1, 1))
						.. string.sub(key, 2)
					colors[group] = jsonArray({ c.r, c.g, c.b })
					bricks[group] = typedData[getPropertyValue(record, key .. "Color")].number
				end
				props.BodyColors = colors
				props.BodyColorsBrick = bricks
			elseif record.className == "Attachment" then
				-- CFrame lokal terhadap parent part; host
				-- mengomposisikannya dengan CFrame part untuk
				-- posisi dan arah dunia lampu di bawahnya.
				local cf = typedData[getPropertyValue(record, "CFrame")]
				props.CFrame = {
					position = jsonArray({ cf.x, cf.y, cf.z }),
					rotation = jsonArray(table.clone(cf.r)),
				}
			elseif record.className == "PointLight" or record.className == "SpotLight"
				or record.className == "SurfaceLight" then
				local color = typedData[getPropertyValue(record, "Color")]
				props.Color = jsonArray({ color.r, color.g, color.b })
				props.Brightness = getPropertyValue(record, "Brightness")
				props.Range = getPropertyValue(record, "Range")
				props.Enabled = getPropertyValue(record, "Enabled")
				props.Shadows = getPropertyValue(record, "Shadows")
				if record.className ~= "PointLight" then
					props.Angle = getPropertyValue(record, "Angle")
					props.Face = typedData[getPropertyValue(record, "Face")].name
				end
			elseif record.className == "Shirt" then
				props.ShirtTemplate = getPropertyValue(record, "ShirtTemplate")
			elseif record.className == "Pants" then
				props.PantsTemplate = getPropertyValue(record, "PantsTemplate")
			elseif record.className == "ShirtGraphic" then
				props.Graphic = getPropertyValue(record, "Graphic")
			elseif record.className == "Accessory" then
				props.AccessoryType = typedData[getPropertyValue(record, "AccessoryType")].name
			elseif isAClass(record.className, "Decal") then
				local color = typedData[getPropertyValue(record, "Color3")]
				local face = typedData[getPropertyValue(record, "Face")]
				props.Color3 = jsonArray({ color.r, color.g, color.b })
				props.Face = face.name
				for _, key in { "Texture", "Transparency", "ZIndex", "Rotation",
					"StudsPerTileU", "StudsPerTileV", "OffsetStudsU", "OffsetStudsV" } do
					props[key] = getPropertyValue(record, key)
				end
			elseif record.className == "ParticleEmitter"
				or record.className == "Beam"
				or record.className == "Trail"
				or record.className == "Fire"
				or record.className == "Smoke"
				or record.className == "Sparkles" then
				props.Effect = encodeEffectProps(
					record, dirtySet[record])
			elseif record.className == "Lighting" then
				-- Lingkungan hidup host (ADR-0043).
				for _, key in { "ClockTime", "Brightness", "FogStart",
					"FogEnd", "GlobalShadows", "ShadowSoftness",
					"GeographicLatitude", "EnvironmentDiffuseScale",
					"EnvironmentSpecularScale", "ExposureCompensation" } do
					props[key] = getPropertyValue(record, key)
				end
				for _, key in { "Ambient", "OutdoorAmbient", "FogColor" } do
					local c = typedData[getPropertyValue(record, key)]
					props[key] = jsonArray({ c.r, c.g, c.b })
				end
			elseif record.className == "Sky" then
				for _, key in { "SunAngularSize", "MoonAngularSize",
					"CelestialBodiesShown", "StarCount" } do
					props[key] = getPropertyValue(record, key)
				end
			elseif record.className == "Atmosphere" then
				for _, key in { "Density", "Offset", "Glare", "Haze" } do
					props[key] = getPropertyValue(record, key)
				end
				local c = typedData[getPropertyValue(record, "Color")]
				props.AtmosphereColor = jsonArray({ c.r, c.g, c.b })
				local d = typedData[getPropertyValue(record, "Decay")]
				props.Decay = jsonArray({ d.r, d.g, d.b })
			elseif isAClass(record.className, "PostEffect") then
				-- ADR-0044: Size dikirim EffectSize (props.Size host
				-- berarti Vector3 part), TintColor array sRGB.
				props.Enabled = getPropertyValue(record, "Enabled")
				for _, key in { "Brightness", "Contrast", "Saturation",
					"Intensity", "Threshold", "FarIntensity",
					"FocusDistance", "InFocusRadius", "NearIntensity",
					"Spread" } do
					local ok, value = pcall(getPropertyValue, record, key)
					if ok then props[key] = value end
				end
				local okSize, size = pcall(getPropertyValue, record, "Size")
				if okSize then props.EffectSize = size end
				local okTint, tint = pcall(getPropertyValue, record, "TintColor")
				if okTint and tint ~= nil then
					local c = typedData[tint]
					if c ~= nil then
						props.TintColor = jsonArray({ c.r, c.g, c.b })
					end
				end
			elseif record.className == "Sound" then
				local group = getPropertyValue(record, "SoundGroup")
				local groupRecord = type(group) == "table"
					and proxyToRecord[group] or nil
				props.Sound = {
					soundId = getPropertyValue(record, "SoundId"),
					volume = getPropertyValue(record, "Volume"),
					playbackSpeed = getPropertyValue(record, "PlaybackSpeed"),
					looped = getPropertyValue(record, "Looped"),
					playing = getPropertyValue(record, "Playing"),
					paused = getPropertyValue(record, "IsPaused"),
					timePosition = getPropertyValue(record, "TimePosition"),
					rollOffMode = typedData[getPropertyValue(record, "RollOffMode")].name,
					rollOffMinDistance = getPropertyValue(record, "RollOffMinDistance"),
					rollOffMaxDistance = getPropertyValue(record, "RollOffMaxDistance"),
				}
				if groupRecord ~= nil then
					props.Sound.soundGroupId = groupRecord.id
				end
				-- Perintah terakhir satu flush menang (Stop->Play
				-- restart, Pause->Resume lanjut): `changed` adalah
				-- himpunan dan tidak membawa urutan.
				if record._soundOps ~= nil and #record._soundOps > 0 then
					props.Sound.commands = jsonArray(record._soundOps)
					record._soundOps = nil
				end
			elseif record.className == "SoundGroup" then
				props.Sound = { volume = getPropertyValue(record, "Volume") }
			elseif record.className == "SoundService" then
				props.Sound = {
					rolloffScale = getPropertyValue(record, "RolloffScale"),
				}
			elseif record.className == "Animation"
				or record.className == "Animator"
				or record.className == "AnimationController"
				or record.className == "AnimationTrack"
				or record.className == "KeyframeSequence"
				or record.className == "Keyframe"
				or record.className == "Pose"
				or record.className == "KeyframeMarker" then
				-- Animasi lokal (ADR-0052): snapshot per kelas;
				-- host menerapkan hanya key di `changed`.
				local anim = {}
				if record.className == "Animation" then
					anim.animationId = getPropertyValue(record, "AnimationId")
				elseif record.className == "KeyframeSequence" then
					anim.looped = getPropertyValue(record, "Loop")
					anim.priority = typedData[
						getPropertyValue(record, "Priority")].name
					anim.authoredHipHeight = getPropertyValue(
						record, "AuthoredHipHeight")
				elseif record.className == "Keyframe" then
					anim.time = getPropertyValue(record, "Time")
				elseif record.className == "Pose" then
					local cf = typedData[getPropertyValue(record, "CFrame")]
					anim.cframe = {
						position = jsonArray({ cf.x, cf.y, cf.z }),
						rotation = jsonArray(table.clone(cf.r)),
					}
					anim.weight = getPropertyValue(record, "Weight")
					anim.easingStyle = typedData[
						getPropertyValue(record, "EasingStyle")].name
					anim.easingDirection = typedData[
						getPropertyValue(record, "EasingDirection")].name
				elseif record.className == "KeyframeMarker" then
					anim.value = getPropertyValue(record, "Value")
				elseif record.className == "AnimationTrack" then
					if record._animator ~= nil then
						anim.animatorId = record._animator.id
					end
					if record._source ~= nil then
						anim.sourceId = record._source.id
						anim.sourceKind = record._source.className
							== "KeyframeSequence"
							and "keyframeSequence" or "animation"
					end
					anim.ordinal = record._ordinal or 1
					anim.commandRevision =
						record._animCommandRevision or 0
					anim.sourceLoop = record._sourceLoop
					anim.sourcePriority = record._sourcePriority
					anim.isPlaying = getPropertyValue(record, "IsPlaying")
					anim.length = getPropertyValue(record, "Length")
					anim.speed = getPropertyValue(record, "Speed")
					anim.looped = getPropertyValue(record, "Looped")
					anim.priority = typedData[
						getPropertyValue(record, "Priority")].name
					anim.timePosition = getPropertyValue(
						record, "TimePosition")
					anim.weightCurrent = getPropertyValue(
						record, "WeightCurrent")
					anim.weightTarget = getPropertyValue(
						record, "WeightTarget")
					if record._animOps ~= nil and #record._animOps > 0 then
						anim.commands = jsonArray(record._animOps)
						record._animOps = {}
					end
				end
				props.Animation = anim
			elseif record.className == "Workspace" then
				props.Physics = {
					gravity = getPropertyValue(record, "Gravity"),
					fallenPartsDestroyHeight = getPropertyValue(
						record, "FallenPartsDestroyHeight"),
				}
			elseif MOVER_CLASSES[record.className] then
				props.Mover = encodeMoverProps(record)
			elseif isAClass(record.className, "Constraint") then
				props.Constraint = encodeConstraintProps(record)
			elseif record.className == "Model" then
				-- PrimaryPart nil = field absen; host membacanya
				-- bersama `changed` (PrimaryPart berubah + absen
				-- berarti di-set nil).
				local primary = getPropertyValue(record, "PrimaryPart")
				local target = type(primary) == "table"
					and proxyToRecord[primary] or nil
				if target ~= nil then
					props.PrimaryPartId = target.id
				end
			end
		end
		local flags = dirtySet[record]
		table.insert(entries, {
			id = record.id, className = record.className, name = record.name,
			parentId = record.parent and record.parent.id or nil,
			destroyed = record.destroyed, replicaRemoved = record.replicaRemoved,
			characterPart = isCharacterPart(record),
			inWorkspace = isInWorkspace(record),
			positionChanged = flags ~= nil and flags.positionChanged or false,
			changed = jsonArray(flags ~= nil and flags.changed or {}),
			gui = isGuiClass(record.className)
				or inViewportFrame(record)
				or record.className == "UserInputService"
				or record.className == "ContextActionService",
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
-- Dengan fingerprintJson (Dot PR85 loop7 P2-2), field kualifikasi
-- aktivasi yang diterima host (Enabled/tombol/durasi/jarak/LOS/
-- klik/eksklusivitas/parent jangkar/posisi, persis
-- promptActivationAgree host) dicek ulang terhadap keadaan
-- terkini di sini, dalam dispatch yang sama tepat sebelum
-- Triggered di-emit: snapshot host yang basi oleh update normal
-- selama host menunggu snapshot konteks lain tidak meng-emit
-- aktivasi konfigurasi lama. Fingerprint rusak = tolak
-- (fail closed). Tanpa fingerprint (panggil langsung/tes
-- lama) hanya Enabled/Workspace/jangkar.
local function promptActivatable(record, fingerprintJson)
	if record == nil or record.className ~= "ProximityPrompt"
		or record.destroyed
		or getPropertyValue(record, "Enabled") ~= true
		or not isInWorkspace(record) then
		return false
	end
	local part, offset = promptAnchor(record)
	if part == nil then return false end
	if fingerprintJson == nil or fingerprintJson == "" then
		return true
	end
	local ok, fp = pcall(jsonDecode, fingerprintJson)
	if not ok or type(fp) ~= "table"
		or type(fp.position) ~= "table" then
		return false
	end
	local cf = typedData[getPropertyValue(part, "CFrame")]
	local keyData = typedData[
		getPropertyValue(record, "KeyboardKeyCode")]
	local exclData = typedData[
		getPropertyValue(record, "Exclusivity")]
	return fp.enabled == true
		and fp.keyboardKeyCode == (keyData and keyData.name or "E")
		and fp.holdDuration
			== getPropertyValue(record, "HoldDuration")
		and fp.maxActivationDistance
			== getPropertyValue(record, "MaxActivationDistance")
		and fp.requiresLineOfSight
			== getPropertyValue(record, "RequiresLineOfSight")
		and fp.clickablePrompt
			== getPropertyValue(record, "ClickablePrompt")
		and fp.exclusivity
			== (exclData and exclData.name or "OnePerButton")
		and fp.parentId == part.id
		and type(fp.position[1]) == "number"
		and type(fp.position[2]) == "number"
		and type(fp.position[3]) == "number"
		and math.abs(fp.position[1] - (cf.x + offset[1])) <= 1e-6
		and math.abs(fp.position[2] - (cf.y + offset[2])) <= 1e-6
		and math.abs(fp.position[3] - (cf.z + offset[3])) <= 1e-6
end

local function promptSnapshotJson()
	local prompts = {}
	for record in promptRecords do
		if not record.destroyed and isInWorkspace(record) then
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
					instancePath = fullName(record),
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
	for _, req in moveState.queue do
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
	moveState.queue = {}
	moveState.byHumanoid = {}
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
		local timeValue = num(if time == nil then 1 else time, "TweenInfo.new time")
		local repeatValue = num(if repeatCount == nil then 0 else repeatCount, "TweenInfo.new repeatCount")
		local delayValue = num(if delayTime == nil then 0 else delayTime, "TweenInfo.new delayTime")
		if timeValue < 0 or timeValue == math.huge then
			error("TweenInfo.new: time harus finite >= 0", 2)
		end
		if repeatValue < -1 or repeatValue == math.huge
			or repeatValue % 1 ~= 0 then
			error("TweenInfo.new: repeatCount harus integer >= -1", 2)
		end
		if delayValue < 0 or delayValue == math.huge then
			error("TweenInfo.new: delayTime harus finite >= 0", 2)
		end
		if reverses ~= nil and type(reverses) ~= "boolean" then
			error("TweenInfo.new: reverses harus boolean", 2)
		end
		return makeTyped("TweenInfo", {
			time = timeValue,
			style = styleItem, direction = directionItem,
			styleName = styleName, directionName = directionName,
			repeatCount = repeatValue,
			reverses = reverses == true,
			delayTime = delayValue,
		})
	end,
})



-- Datatype sequence + RaycastParams (T11) ---------------------------
local function color3Value(value, what)
	local data = type(value) == "table" and typedData[value] or nil
	if data == nil or data.kind ~= "Color3" then
		error(`{what} harus Color3`, 3)
	end
	return value
end
local ColorSequenceKeypointLib = datatypeLib("ColorSequenceKeypoint", {
	new = function(time, color)
		return makeTyped("ColorSequenceKeypoint", {
			time = num(time or 0, "ColorSequenceKeypoint.new time"),
			value = color3Value(color, "ColorSequenceKeypoint.new color"),
		})
	end,
})
local NumberSequenceKeypointLib = datatypeLib("NumberSequenceKeypoint", {
	new = function(time, value, envelope)
		return makeTyped("NumberSequenceKeypoint", {
			time = num(time or 0, "NumberSequenceKeypoint.new time"),
			value = num(value or 0, "NumberSequenceKeypoint.new value"),
			envelope = num(envelope or 0,
				"NumberSequenceKeypoint.new envelope"),
		})
	end,
})
local function sequenceKeypoints(arg, keypointKind, what)
	-- Tabel keypoint -> validasi + urut waktu (salinan).
	local keypoints = {}
	for _, keypoint in arg do
		local data = type(keypoint) == "table"
			and typedData[keypoint] or nil
		if data == nil or data.kind ~= keypointKind then
			error(`{what}: isi tabel harus {keypointKind}`, 3)
		end
		table.insert(keypoints, keypoint)
	end
	if #keypoints == 0 then
		error(`{what}: tabel keypoint kosong`, 3)
	end
	table.sort(keypoints, function(a, b)
		return typedData[a].time < typedData[b].time
	end)
	return keypoints
end
local ColorSequenceLib = datatypeLib("ColorSequence", {
	new = function(a, b)
		if type(a) == "table" and typedData[a] == nil then
			return makeTyped("ColorSequence", {
				keypoints = sequenceKeypoints(a,
					"ColorSequenceKeypoint", "ColorSequence.new") })
		end
		local first = color3Value(a, "ColorSequence.new")
		local second = b ~= nil
			and color3Value(b, "ColorSequence.new") or first
		return makeTyped("ColorSequence", { keypoints = {
			makeTyped("ColorSequenceKeypoint",
				{ time = 0, value = first }),
			makeTyped("ColorSequenceKeypoint",
				{ time = 1, value = second }),
		} })
	end,
})
local NumberSequenceLib = datatypeLib("NumberSequence", {
	new = function(a, b)
		if type(a) == "table" and typedData[a] == nil then
			return makeTyped("NumberSequence", {
				keypoints = sequenceKeypoints(a,
					"NumberSequenceKeypoint", "NumberSequence.new") })
		end
		local first = num(a or 0, "NumberSequence.new")
		local second = b ~= nil and num(b, "NumberSequence.new")
			or first
		return makeTyped("NumberSequence", { keypoints = {
			makeTyped("NumberSequenceKeypoint",
				{ time = 0, value = first, envelope = 0 }),
			makeTyped("NumberSequenceKeypoint",
				{ time = 1, value = second, envelope = 0 }),
		} })
	end,
})
local RaycastParamsLib = datatypeLib("RaycastParams", {
	new = function()
		return makeTyped("RaycastParams", {
			filterType = enumItem("RaycastFilterType", "Exclude"),
			filterDescendants = {},
			ignoreWater = false,
			respectCanCollide = false,
			bruteForceAllSlow = false,
			collisionGroup = "Default",
		})
	end,
})

-- Font datatype (slice44): konstruktor resmi Roblox
-- Font.new(family, weight, style), Font.fromEnum(Enum.Font),
-- Font.fromName(name, weight, style), Font.fromId(id, ...).
-- Weight/Style harus Enum.FontWeight/FontStyle persis;
-- family Content string apa adanya (tidak di-fetch).
pathApi.font.enumArg = function(value, enumName, fallback, what)
	if value == nil then return fallback end
	local data = type(value) == "table" and typedData[value] or nil
	if data == nil or data.kind ~= "EnumItem"
		or data.enumName ~= enumName then
		error(`{what} harus Enum.{enumName}`, 3)
	end
	return data.name
end
pathApi.font.lib = datatypeLib("Font", {
	new = function(family, weight, style)
		if type(family) ~= "string" then
			error("Font.new family harus string Content", 2)
		end
		return pathApi.font.make(family,
			pathApi.font.enumArg(weight, "FontWeight", "Regular",
				"Font.new weight"),
			pathApi.font.enumArg(style, "FontStyle", "Normal",
				"Font.new style"))
	end,
	fromEnum = function(font)
		local data = type(font) == "table"
			and typedData[font] or nil
		if data == nil or data.kind ~= "EnumItem"
			or data.enumName ~= "Font" then
			error("Font.fromEnum harus Enum.Font", 2)
		end
		local face = pathApi.font.fromEnumName(data.name)
		if face == nil then
			error(`Font.fromEnum Enum.Font.{data.name} `
				.. "tidak punya FontFace", 2)
		end
		return face
	end,
	fromName = function(name, weight, style)
		if type(name) ~= "string" or name == ""
			or string.find(name, "[^%w]") ~= nil then
			error("Font.fromName name harus nama family "
				.. "alfanumerik (mis. FredokaOne)", 2)
		end
		return pathApi.font.make(
			`rbxasset://fonts/families/{name}.json`,
			pathApi.font.enumArg(weight, "FontWeight", "Regular",
				"Font.fromName weight"),
			pathApi.font.enumArg(style, "FontStyle", "Normal",
				"Font.fromName style"))
	end,
	fromId = function(id, weight, style)
		if type(id) ~= "number" or id ~= id
			or id == math.huge or id == -math.huge
			or id < 0 or id % 1 ~= 0 then
			error("Font.fromId id harus integer >= 0", 2)
		end
		return pathApi.font.make(`rbxassetid://{id}`,
			pathApi.font.enumArg(weight, "FontWeight", "Regular",
				"Font.fromId weight"),
			pathApi.font.enumArg(style, "FontStyle", "Normal",
				"Font.fromId style"))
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
			or pathApi.formatLuauError(value)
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

-- Reporter diikat lewat dispatch host ke tabel privat pathApi, bukan
-- ke global. Scope bootstrap ini menangkap builtin sebelum bundle berjalan
-- tanpa menambah local di chunk yang dekat batas.
local runScriptRecord = (function()
	local protectedCall, spawn = pcall, task.spawn
	return function(record)
		local sourceFn = record.sourceFn
		if sourceFn == nil or record.destroyed then
			return false
		end
		-- Default Disabled adalah false; baca nilai tersimpan tanpa
		-- decoder properti umum yang bergantung pada global VM.
		if record.properties.Disabled == true then
			return false
		end
		local sourceInstanceId, scriptProxy = record.sourceInstanceId, record.proxy
		local entered = false
		spawn(function()
			-- debug.info bisa menemukan frame entry yang sedang yield.
			-- Jangan terima argumen atau jalankan ulang entry yang sama.
			if entered then return end
			entered = true
			-- pcall Luau bisa yield. Callback terpisah tetap ditangani
			-- scheduler; ID diagnostik selalu menunjuk source bundle.
			local ok, err = protectedCall(
				sourceFn,
				scriptProxy,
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
			if not ok then
				pathApi.reportScriptRuntimeError(sourceInstanceId, pathApi.formatLuauError(err))
			end
		end)
		return true
	end
end)()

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
ColorSequence = ColorSequenceLib
ColorSequenceKeypoint = ColorSequenceKeypointLib
NumberSequence = NumberSequenceLib
NumberSequenceKeypoint = NumberSequenceKeypointLib
RaycastParams = RaycastParamsLib
Font = pathApi.font.lib
Rect = RectLib
Vector2 = Vector2Lib
TweenInfo = TweenInfoLib

return function(action, ...)
	if action == "bindScriptRuntimeErrorReporter" then
		local reporter = ...
		if pathApi.reportScriptRuntimeError ~= nil or type(reporter) ~= "function" then
			return false
		end
		pathApi.reportScriptRuntimeError = reporter
		return true
	elseif action == "registerScriptFn" then
		-- T11: fungsi script/module hasil compile per-script host.
		-- Clone StarterGui yang sudah dibuat saat bootstrap ikut
		-- diperbarui; clone respawn berikutnya menyalin fungsi
		-- dan ID source dari record bundle.
		local id, fn = ...
		local record = bundleRecords[id]
		if record == nil or type(fn) ~= "function" then
			return false
		end
		record.sourceFn = fn
		record.sourceInstanceId = id
		local clone = starterCloneBySource[record]
		if clone ~= nil then
			clone.sourceFn = fn
			clone.sourceInstanceId = id
		end
		return true
	elseif action == "runBundleScripts" then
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
	elseif action == "fireSoundEvent" then
		-- Event audio host (ADR-0051) tanpa dirty echo: state
		-- IsLoaded/TimeLength/Playing mengikuti hasil decode dan
		-- akhir playback WebAudio lokal.
		local id, kind, timeLength, loopCount, soundId, endPosition = ...
		local record = recordsById[id]
		if record == nil or record.destroyed
			or record.className ~= "Sound" then
			return false
		end
		-- Event basi (SoundId sudah berganti sebelum flush)
		-- tidak boleh menandai aset baru sebagai termuat/berakhir.
		if soundId ~= nil
			and getPropertyValue(record, "SoundId") ~= soundId then
			-- Ended aset lama: rekonsiliasi Playing tanpa
			-- mem-fire Ended untuk aset baru.
			if kind == "ended" then
				suppressDirty += 1
				setPropertyValue(record, "Playing", false)
				setPropertyValue(record, "IsPaused", false)
				setPropertyValue(record, "TimePosition", endPosition or 0)
				suppressDirty -= 1
				return true
			end
			return false
		end
		suppressDirty += 1
		if kind == "unloaded" then
			setPropertyValue(record, "TimeLength", 0)
			setPropertyValue(record, "IsLoaded", false)
			suppressDirty -= 1
		elseif kind == "loaded" then
			setPropertyValue(record, "TimeLength", timeLength or 0)
			setPropertyValue(record, "TimePosition", endPosition or 0)
			setPropertyValue(record, "IsLoaded", true)
			suppressDirty -= 1
			fireSignal(record, "Loaded",
				getPropertyValue(record, "SoundId"))
		elseif kind == "ended" then
			setPropertyValue(record, "Playing", false)
			setPropertyValue(record, "IsPaused", false)
			-- Seek sesudah natural end tetap berlaku.
			setPropertyValue(record, "TimePosition", endPosition or 0)
			suppressDirty -= 1
			fireSignal(record, "Ended",
				getPropertyValue(record, "SoundId"))
		elseif kind == "didLoop" then
			suppressDirty -= 1
			fireSignal(record, "DidLoop",
				getPropertyValue(record, "SoundId"), loopCount or 0)
		else
			suppressDirty -= 1
			return false
		end
		return true
	elseif action == "fireAnimationEvent" then
		-- Event AnimationTrack host (ADR-0052) tanpa dirty echo.
		local id, payloadJson = ...
		local payload = stripJsonMarkers(jsonDecode(payloadJson))
		if payload.kind == "rejected" and type(payload.ids) == "table" then
			local any = false
			for _, rejectedId in payload.ids do
				local rejected = recordsById[rejectedId]
				if rejected ~= nil and not rejected.destroyed
					and rejected.className == "AnimationTrack" then
					if animationApi.hostEvent(rejected, payload) then
						any = true
					end
				end
			end
			return any
		end
		local record = recordsById[id]
		if record == nil or record.destroyed
			or record.className ~= "AnimationTrack" then
			return false
		end
		return animationApi.hostEvent(record, payload)
	elseif action == "stageReset" then
		replicationState.stagedInParts = {}
		return 0
	elseif action == "stageChunk" then
		-- Transport string besar byte-bounded (slice90 R2):
		-- host mengirim segmen <=50k code unit (<=200KB UTF-8),
		-- dirakit di VM penerima sebelum decode. Batch logis
		-- tetap utuh (fase apply replikasi tidak terpecah).
		local segment = ...
		if replicationState.stagedInParts == nil then
			replicationState.stagedInParts = {}
		end
		table.insert(replicationState.stagedInParts, segment)
		return #replicationState.stagedInParts
	elseif action == "stagedChunk" then
		local out = replicationState.stagedOut or ""
		local pos = replicationState.stagedOutPos or 1
		local stop = math.min(pos + 99999, #out)
		-- Jangan belah UTF-8: mundur dari byte continuation.
		while stop < #out do
			local nextByte = string.byte(out, stop + 1)
			if nextByte < 128 or nextByte > 191 then break end
			stop -= 1
		end
		local segment = string.sub(out, pos, stop)
		replicationState.stagedOutPos = stop + 1
		local remaining = #out - stop
		if remaining <= 0 then
			replicationState.stagedOut = nil
			replicationState.stagedOutPos = nil
		end
		return segment, remaining
	elseif action == "setPhysicsState" then
		-- Readback solver host (ADR-0053) tanpa dirty echo:
		-- CFrame/velocity/Mass/Current* mengikuti solver;
		-- fallen menghancurkan record (dirty destroyed menyusul
		-- ke scene/collider lewat drain berikutnya).
		local payloadJson = ...
		if payloadJson == "__staged__" then
			payloadJson = table.concat(
				replicationState.stagedInParts or {})
			replicationState.stagedInParts = {}
		end
		local payload = stripJsonMarkers(jsonDecode(payloadJson))
		if type(payload) ~= "table" then return false end
		suppressDirty += 1
		local okAll = true
		if type(payload.bodies) == "table" then
			for _, body in payload.bodies do
				local record = recordsById[body.id]
				if record ~= nil and not record.destroyed
					and isAClass(record.className, "BasePart") then
					if body.fallen then
						suppressDirty -= 1
						destroyRecord(record, false)
						suppressDirty += 1
					else
						if type(body.position) == "table"
							and type(body.rotation) == "table" then
							setPropertyValue(record, "CFrame",
								makeCFrame(body.position[1],
									body.position[2], body.position[3],
									table.clone(body.rotation)))
						end
						if type(body.velocity) == "table" then
							local v = makeTyped("Vector3", {
								x = body.velocity[1],
								y = body.velocity[2],
								z = body.velocity[3] })
							record.properties.AssemblyLinearVelocity = v
							record.properties.Velocity = v
						end
						if type(body.angularVelocity) == "table" then
							local v = makeTyped("Vector3", {
								x = body.angularVelocity[1],
								y = body.angularVelocity[2],
								z = body.angularVelocity[3] })
							record.properties.AssemblyAngularVelocity = v
							record.properties.RotVelocity = v
						end
						if type(body.mass) == "number" then
							record.properties.Mass = body.mass
						end
						if type(body.assemblyMass) == "number" then
							record.properties.AssemblyMass =
								body.assemblyMass
						end
						local root = body.assemblyRootId ~= nil
							and recordsById[body.assemblyRootId] or nil
						record.properties.AssemblyRootPart =
							root ~= nil and root.proxy or nil
					end
				end
			end
		end
		if type(payload.constraints) == "table" then
			for _, item in payload.constraints do
				local record = recordsById[item.id]
				if record ~= nil and not record.destroyed
					and isAClass(record.className, "Constraint") then
					if type(item.currentAngle) == "number" then
						record.properties.CurrentAngle =
							item.currentAngle
					end
					if type(item.currentPosition) == "number" then
						record.properties.CurrentPosition =
							item.currentPosition
					end
					if type(item.currentLength) == "number" then
						record.properties.CurrentLength =
							item.currentLength
					end
				end
			end
		end
		suppressDirty -= 1
		return okAll
	elseif action == "drainDirty" then
		replicationState.stagedOut = drainDirtyJson()
		replicationState.stagedOutPos = 1
		return #replicationState.stagedOut
	elseif action == "setGuiViewport" then
		-- V9: host resize -> AbsoluteSize/Position + ViewportSize
		-- sinyal fire supaya layout responsif script jalan lagi.
		local w, h = ...
		if type(w) ~= "number" or type(h) ~= "number"
			or w ~= w or h ~= h or w <= 0 or h <= 0
			or w == math.huge or h == math.huge then
			return false
		end
		if GUI_VIEWPORT.x == w and GUI_VIEWPORT.y == h then
			return false
		end
		GUI_VIEWPORT.x, GUI_VIEWPORT.y = w, h
		-- Viewport resize = ancestor resize untuk pager
		-- scale-sized (Dot PR108 R4 P2): offset halaman
		-- aktif derive ulang sebelum sinyal Absolute,
		-- supaya handler membaca CanvasPosition baru.
		if pathApi.page ~= nil
			and pathApi.page.syncCanvas ~= nil then
			for _, record in recordsById do
				if record.className == "UIPageLayout" then
					pathApi.page.syncCanvas(record)
				end
			end
		end
		for _, record in recordsById do
			if isAClass(record.className, "GuiObject")
				or isAClass(record.className, "LayerCollector") then
				local sizeSignal = record.propSignals.AbsoluteSize
				if sizeSignal ~= nil then sizeSignal:Fire() end
				local posSignal = record.propSignals.AbsolutePosition
				if posSignal ~= nil then posSignal:Fire() end
			end
		end
		local camera = recordsById["camera:local"]
		if camera ~= nil then
			local signal = camera.propSignals.ViewportSize
			if signal ~= nil then signal:Fire() end
		end
		return true
	elseif action == "drainReplication" then
		replicationState.stagedOut = replicationState.drain()
		replicationState.stagedOutPos = 1
		return #replicationState.stagedOut
	elseif action == "applyReplication" then
		local json = ...
		if json == "__staged__" then
			json = table.concat(replicationState.stagedInParts or {})
			replicationState.stagedInParts = {}
		end
		return replicationState.apply(json)
	elseif action == "remoteDeliver" then
		-- Event dari konteks lain (host bridge). Server menerima
		-- argumen player pertama; client hanya payload.
		-- slice116: pesan searah konteks = penyamaran, dibuang;
		-- payload rusak dibuang tanpa throw supaya antrean Remote
		-- host tidak macet oleh satu pesan rusak.
		local remoteId, payloadJson, fromContext = ...
		if fromContext ~= (CONTEXT_NAME == "server" and "client" or "server") then
			return false
		end
		local record = recordsById[remoteId]
		if record == nil or record.destroyed
			or record.className ~= "RemoteEvent" then
			return false
		end
		local decodeOk, args = pcall(decodePayloadArgs, payloadJson)
		if not decodeOk then
			warn(`Remote: payload event "{remoteId}" tidak bisa dibaca: {pathApi.formatLuauError(args)}`)
			return false
		end
		if CONTEXT_NAME == "server" then
			getSignal(record, "OnServerEvent"):Fire(
				playerRecord.proxy, table.unpack(args, 1, args.n))
		else
			getSignal(record, "OnClientEvent"):Fire(
				table.unpack(args, 1, args.n))
		end
		return true
	elseif action == "remoteInvoke" then
		local remoteId, payloadJson, invokeId, fromContext = ...
		-- slice116: invoke searah konteks = penyamaran; jangan
		-- jalankan handler dan jangan balas (balasan bisa mencuri
		-- korelasi pending konteks lawan).
		if fromContext ~= (CONTEXT_NAME == "server" and "client" or "server") then
			return false
		end
		local record = recordsById[remoteId]
		if record == nil or record.destroyed
			or record.className ~= "RemoteFunction" then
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
		local decodeOk, args = pcall(decodePayloadArgs, payloadJson)
		if not decodeOk then
			-- slice116: payload rusak -> respondError, caller
			-- error; tanpa ini caller Invoke menggantung selamanya
			-- dan handler tidak pernah jalan.
			__remoteSend("respondError", remoteId, encodePayloadArgs(
				`RemoteFunction argumen tidak bisa dibaca: {pathApi.formatLuauError(args)}`), invokeId)
			return false
		end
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
						`RemoteFunction hasil tidak bisa dikirim: {pathApi.formatLuauError(encoded)}`), invokeId)
				end
			else
				__remoteSend("respondError", remoteId,
					encodePayloadArgs(pathApi.formatLuauError(results[2])), invokeId)
			end
		end)
		return true
	elseif action == "remoteRespond" then
		local invokeId, ok, payloadJson, remoteId, fromContext = ...
		local entry = pendingInvokes[invokeId]
		if entry == nil then return false end
		-- Korelasi slice115: respond harus dari konteks lawan untuk
		-- remote yang sama. Respond nyasar/duplikat dini ditolak
		-- TANPA menghapus waiter, supaya balasan asli tetap sampai.
		if entry.remoteId ~= remoteId or fromContext == CONTEXT_NAME
			or entry.earlyArgs ~= nil then
			return false
		end
		local decodeOk, args = pcall(decodePayloadArgs, payloadJson)
		if not decodeOk then
			-- Payload rusak: caller error, jangan hang selamanya.
			ok = false
			args = { n = 1,
				`RemoteFunction hasil tidak bisa dibaca: {pathApi.formatLuauError(args)}` }
		end
		if entry.co == nil then
			-- Waiter belum terdaftar (respond reentrant): buffer
			-- hasil pertama; invokeRemote mengonsumsi sesudah send.
			entry.earlyOk = ok
			entry.earlyArgs = ok and args
				or { n = 1, args[1] or "RemoteFunction error" }
			return true
		end
		pendingInvokes[invokeId] = nil
		if ok then
			SchedulerLib._resume(entry.co, true, args)
		else
			SchedulerLib._resume(entry.co, false, args[1] or "RemoteFunction error")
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
			cf.x, cf.y, cf.z,
			typedData[getPropertyValue(humanoidRecord, "RigType")].name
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
		local instanceId, fingerprintJson = ...
		local record = recordsById[instanceId]
		-- Revalidasi Enabled + Workspace + jangkar + fingerprint
		-- konfigurasi aktivasi yang diterima, tepat sebelum emit
		-- dalam dispatch yang sama (B1 + Dot PR85 loop7 P2-2):
		-- server otoritatif untuk prompt bundle, konteks pemilik
		-- untuk prompt runtime, salinan client untuk emit client.
		if not promptActivatable(record, fingerprintJson) then
			return false
		end
		getSignal(record, "Triggered"):Fire(playerRecord.proxy)
		return true
	elseif action == "guiSnapshot" then
		return guiSnapshotJson()
	elseif action == "promptSnapshot" then
		return promptSnapshotJson()
	elseif action == "playerAttributes" then
		-- Atribut primitif Player (read-only, inline: chunk
		-- bootstrap dekat batas 200 local).
		local out = {}
		if playerRecord ~= nil and not playerRecord.destroyed then
			for key, value in playerRecord.attributes do
				local kind = typeof(value)
				if kind == "string" or kind == "boolean"
					or (kind == "number" and value == value
						and value ~= math.huge
						and value ~= -math.huge) then
					out[key] = value
				end
			end
		end
		return jsonEncodePlain(out)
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
		do
			local cursor = record
			local eligible = false
			local guard = 0
			while cursor ~= nil and guard < 64 do
				guard += 1
				if isAClass(cursor.className, "GuiObject")
					and getPropertyValue(cursor, "Visible") == false then
					break
				end
				if cursor.className == "ScreenGui"
					or cursor.className == "BillboardGui"
					or cursor.className == "SurfaceGui" then
					eligible = getPropertyValue(cursor, "Enabled") ~= false
					if eligible then
						local mount = cursor.parent
						local mounted = false
						local mountGuard = 0
						while mount ~= nil and mountGuard < 64 do
							mountGuard += 1
							if (cursor.className == "ScreenGui"
									and mount.className == "PlayerGui")
								or (cursor.className ~= "ScreenGui"
									and mount.className == "Workspace") then
								mounted = true
								break
							end
							mount = mount.parent
						end
						eligible = mounted
					end
					break
				end
				cursor = cursor.parent
			end
			if not eligible then return false end
		end
		-- Urutan Roblox: Down -> Up -> Click -> Activated.
		getSignal(record, "MouseButton1Down"):Fire()
		getSignal(record, "MouseButton1Up"):Fire()
		getSignal(record, "MouseButton1Click"):Fire()
		getSignal(record, "Activated"):Fire()
		return true
	elseif action == "fireGuiTextBox" then
		-- Eligibility: TextBox harus di bawah GUI aktif terlihat.
		do
			local target = recordsById[(...)]
			if target ~= nil and target.className == "TextBox" then
				target._textSeq = (target._textSeq or 0) + 1
				target._textSeqAcked = true
			end
			if target ~= nil then
				local cursor = target
				local eligible = false
				local guard = 0
				while cursor ~= nil and guard < 64 do
					guard += 1
					if isAClass(cursor.className, "GuiObject")
						and getPropertyValue(cursor, "Visible") == false then
						break
					end
					if cursor.className == "ScreenGui"
						or cursor.className == "BillboardGui"
						or cursor.className == "SurfaceGui" then
						eligible = getPropertyValue(cursor, "Enabled") ~= false
					if eligible then
						local mount = cursor.parent
						local mounted = false
						local mountGuard = 0
						while mount ~= nil and mountGuard < 64 do
							mountGuard += 1
							if (cursor.className == "ScreenGui"
									and mount.className == "PlayerGui")
								or (cursor.className ~= "ScreenGui"
									and mount.className == "Workspace") then
								mounted = true
								break
							end
							mount = mount.parent
						end
						eligible = mounted
					end
						break
					end
					cursor = cursor.parent
				end
				local phaseArg = select(2, ...)
				if not eligible
					and not (phaseArg == "focusLost"
						and target._guiFocused == true) then
					return false
				end
			end
		end
		-- TextBox editable host DOM (ADR-0054): phase
		-- focused/text/focusLost. Text hanya berubah bila
		-- TextEditable; Focused/FocusLost(enter, inputObject)
		-- semantik Roblox. Host adalah sumber kebenaran fokus.
		local id, phase, text, enterPressed, cursor, selection = ...
		local record = recordsById[id]
		if record == nil or record.destroyed
			or record.className ~= "TextBox" then
			return false
		end
		if not record._textSeqAcked then
			record._textSeq = (record._textSeq or 0) + 1
		end
		record._textSeqAcked = nil
		if (phase == "text" or phase == "selection")
			and record._guiFocused ~= true
			and record._focusPending ~= true then
			return false
		end
		local function applyText()
			if type(text) == "string"
				and getPropertyValue(record, "TextEditable") ~= false
				and getPropertyValue(record, "Text") ~= text then
				record._hostWriteKey = "Text"
				setPropertyValue(record, "Text", text)
			end
			if type(cursor) == "number" then
				setPropertyValue(record, "CursorPosition", cursor)
			end
			if type(selection) == "number" then
				setPropertyValue(record, "SelectionStart", selection)
			end
		end
		if phase == "focused" then
			-- Fokus bukan edit: jangan replay nilai DOM basi
			-- menimpa Text yang ditulis handler/script.
			if type(cursor) == "number" then
				setPropertyValue(record, "CursorPosition", cursor)
			end
			record._focusPending = false
			if record._guiFocused ~= true then
				record._guiFocused = true
				inputApi.setTextBoxFocused(record)
				getSignal(record, "Focused"):Fire()
			end
			return true
		elseif phase == "text" then
			applyText()
			return true
		elseif phase == "selection" then
			if type(cursor) == "number" then
				setPropertyValue(record, "CursorPosition", cursor)
			end
			if type(selection) == "number" then
				setPropertyValue(record, "SelectionStart", selection)
			end
			return true
		elseif phase == "focusLost" then
			-- Blur bukan edit; edit nyata datang fase text.
			setPropertyValue(record, "CursorPosition", -1)
			setPropertyValue(record, "SelectionStart", -1)
			if record._guiFocused == true then
				record._guiFocused = false
				if inputState.focusedTextBox == record then
					inputApi.setTextBoxFocused(nil)
				end
				getSignal(record, "FocusLost"):Fire(
					enterPressed == true, {
						UserInputType = enumItem(
							"UserInputType", "Keyboard"),
						UserInputState = enumItem(
							"UserInputState", "End"),
						KeyCode = enumItem("KeyCode",
							enterPressed == true and "Return"
								or "Unknown"),
						Position = makeTyped("Vector3",
							{ x = inputState.mouse.x,
								y = inputState.mouse.y, z = 0 }),
						Delta = makeTyped("Vector3",
							{ x = 0, y = 0, z = 0 }),
					})
			end
			return true
		end
		return false
	elseif action == "fireGuiScroll" then
		-- Scroll pengguna DOM -> CanvasPosition Luau (ADR-0054).
		-- Hanya bila berubah nyata; echo snapshot tidak menggeser
		-- scroll host karena DomHud membandingkan authored.
		local id, x, y = ...
		local record = recordsById[id]
		if record == nil or record.destroyed
			or record.className ~= "ScrollingFrame" then
			return false
		end
		if type(x) ~= "number" or type(y) ~= "number"
			or x ~= x or y ~= y then
			return false
		end
		-- Ack seq naik walau ditolak eligibility, supaya
		-- hitungan host/Luau tidak divergen permanen.
		record._scrollSeq = (record._scrollSeq or 0) + 1
		do
			local cursor = record
			local eligible = false
			local guard = 0
			while cursor ~= nil and guard < 64 do
				guard += 1
				if isAClass(cursor.className, "GuiObject")
					and getPropertyValue(cursor, "Visible") == false then
					break
				end
				if cursor.className == "ScreenGui"
					or cursor.className == "BillboardGui"
					or cursor.className == "SurfaceGui" then
					eligible = getPropertyValue(cursor, "Enabled") ~= false
					if eligible then
						local mount = cursor.parent
						local mounted = false
						local mountGuard = 0
						while mount ~= nil and mountGuard < 64 do
							mountGuard += 1
							if (cursor.className == "ScreenGui"
									and mount.className == "PlayerGui")
								or (cursor.className ~= "ScreenGui"
									and mount.className == "Workspace") then
								mounted = true
								break
							end
							mount = mount.parent
						end
						eligible = mounted
					end
					break
				end
				cursor = cursor.parent
			end
			if not eligible then return false end
		end
		if getPropertyValue(record, "ScrollingEnabled") == false then
			return false
		end
		-- Page-controlled: scroll pengguna tidak
		-- menggeser CanvasPosition dari halaman efektif.
		if pathApi.page.layoutOf(record) ~= nil then
			pathApi.page.syncCanvas(
				pathApi.page.layoutOf(record))
			return false
		end
		local current = typedData[
			getPropertyValue(record, "CanvasPosition")]
		local nx, ny = math.max(0, x), math.max(0, y)
		if current ~= nil and math.abs(current.x - nx) < 0.5
			and math.abs(current.y - ny) < 0.5 then
			return true
		end
		record._hostWriteKey = "CanvasPosition"
		setPropertyValue(record, "CanvasPosition",
			makeTyped("Vector2", { x = nx, y = ny }))
		return true
	elseif action == "fireGuiPointer" then
		-- Pointer host (ADR-0054/0055): enter/leave/down/up
		-- untuk GuiObject, click = MouseButton1Click+Activated
		-- saja (Down/Up sudah di-fire fase pointer, tanpa
		-- dobel). Down/up di GuiButton juga input fisik
		-- processed=true ke UIS (host pointerdown tertelan
		-- DomHud stopPropagation); tombol ContextAction
		-- memanggil aksinya Begin/End/Cancel.
		local id, phase, inputTypeName, px, py, pointerId,
			pdx, pdy = ...
		local record = recordsById[id]
		if record == nil or record.destroyed
			or not isAClass(record.className, "GuiObject") then
			return false
		end
		do
			local cursor = record
			local eligible = false
			local guard = 0
			while cursor ~= nil and guard < 64 do
				guard += 1
				if isAClass(cursor.className, "GuiObject")
					and getPropertyValue(cursor, "Visible") == false then
					break
				end
				if cursor.className == "ScreenGui"
					or cursor.className == "BillboardGui"
					or cursor.className == "SurfaceGui" then
					eligible = getPropertyValue(cursor, "Enabled") ~= false
					if eligible then
						local mount = cursor.parent
						local mounted = false
						local mountGuard = 0
						while mount ~= nil and mountGuard < 64 do
							mountGuard += 1
							if (cursor.className == "ScreenGui"
									and mount.className == "PlayerGui")
								or (cursor.className ~= "ScreenGui"
									and mount.className == "Workspace") then
								mounted = true
								break
							end
							mount = mount.parent
						end
						eligible = mounted
					end
					break
				end
				cursor = cursor.parent
			end
			-- Terminal mengikuti ownership down, bukan
			-- eligibility saat release (Sol P2). Fase tap
			-- slice58 terminal sesudah up: callback
			-- Activated yang menyembunyikan GUI tidak
			-- membatalkan TouchTap gesture yang sah.
			-- tapEnd sama (Dot PR131 P3): callback
			-- Activated menyembunyikan panel sebelum
			-- cleanup, record tetap harus dibersihkan.
			-- Move sentuh pemilik ownership (slice63)
			-- juga mengikuti down: GUI disembunyikan di
			-- tengah tahan tidak boleh membutakan
			-- pembatalan TouchLongPress karena gerak.
			local ownedTouchMove = phase == "move"
				and inputTypeName == "Touch"
				and inputState.guiTouchTapOwners[
					record.id .. ":Touch:"
						.. tostring(pointerId or 0)] ~= nil
			if not eligible and phase ~= "leave"
				and phase ~= "cancel" and phase ~= "up"
				and phase ~= "tap" and phase ~= "tapEnd"
				and phase ~= "swipe"
				and not ownedTouchMove
				then return false end
		end
		if type(px) == "number" then inputState.mouse.x = px end
		if type(py) == "number" then inputState.mouse.y = py end
		local pointerType = inputTypeName == "Touch"
			and "Touch"
			or inputTypeName == "MouseButton2"
			and "MouseButton2" or "MouseButton1"
		-- Slice56: GuiObject InputBegan/Ended/Changed +
		-- MouseMoved host. Input* hanya bila Active (default
		-- GuiButton/TextBox true, Frame false; pola drag
		-- Roblox mewajibkan Active=true). Objek plain sama
		-- bentuk makeInputObject UIS.
		local function guiInput(stateName, typeName)
			-- Wheel (slice57): pdy = z ternormalisasi host
			-- (positif ke atas), masuk Position.Z/Delta.Z
			-- seperti InputObject MouseWheel UIS.
			local wheel = typeName == "MouseWheel"
			local wz = wheel and type(pdy) == "number"
				and pdy or 0
			return {
				UserInputType = enumItem("UserInputType", typeName),
				UserInputState = enumItem(
					"UserInputState", stateName),
				KeyCode = enumItem("KeyCode", "Unknown"),
				Position = makeTyped("Vector3", {
					x = inputState.mouse.x,
					y = inputState.mouse.y, z = wz }),
				Delta = makeTyped("Vector3", {
					x = not wheel and type(pdx) == "number"
						and pdx or 0,
					y = not wheel and type(pdy) == "number"
						and pdy or 0,
					z = wz }),
			}
		end
		local guiActive = getPropertyValue(record, "Active") == true
		-- Ownership per tipe tombol (slice57): chord
		-- kiri+kanan satu pointerId tidak saling
		-- mengakhiri InputEnded.
		local ownerKey = record.id .. ":" .. pointerType
			.. ":" .. tostring(pointerId or 0)
		local touchTapKey = record.id .. ":Touch:"
			.. tostring(pointerId or 0)
		local guiOwned = inputState.guiInputOwners[ownerKey]
			== true
		local guiOwnedAny = guiOwned
			or inputState.guiInputOwners[record.id
				.. ":MouseButton1:"
				.. tostring(pointerId or 0)] == true
			or inputState.guiInputOwners[record.id
				.. ":MouseButton2:"
				.. tostring(pointerId or 0)] == true
			or inputState.guiInputOwners[record.id
				.. ":Touch:"
				.. tostring(pointerId or 0)] == true
		if phase == "wheel" then
			-- MouseWheelForward/Backward GuiObject +
			-- InputChanged gate Active + UIS processed
			-- (slice57): wheel di atas GUI tidak zoom
			-- kamera, scroll native frame tetap jalan
			-- di host. pdy positif = ke atas = Forward.
			local wz = type(pdy) == "number" and pdy or 0
			if wz == 0 then return false end
			getSignal(record, wz > 0
				and "MouseWheelForward"
				or "MouseWheelBackward"):Fire(
				inputState.mouse.x, inputState.mouse.y)
			if guiActive then
				getSignal(record, "InputChanged"):Fire(
					guiInput("Change", "MouseWheel"))
			end
			inputApi.dispatch({
				phase = "InputChanged", key = "",
				type = "MouseWheel", processed = true,
				x = inputState.mouse.x,
				y = inputState.mouse.y, z = wz, dz = wz,
			})
		elseif phase == "move" then
			-- Jarak gesture TouchTap (slice58): sampel
			-- move pemilik memperbarui maxDist; menjauh
			-- lalu kembali tetap bukan tap.
			local tapOwner =
				inputState.guiTouchTapOwners[ownerKey]
			if tapOwner ~= nil then
				local dist = math.sqrt(
					(inputState.mouse.x - tapOwner.x) ^ 2
					+ (inputState.mouse.y - tapOwner.y) ^ 2)
				if dist > tapOwner.maxDist then
					tapOwner.maxDist = dist
				end
			end
			-- Move sentuh GUI tidak dispatch UIS
			-- InputChanged (down tertelan DomHud), jadi
			-- posisi/moved held diperbarui di sini
			-- (slice63): tanpa ini tahan-lalu-seret
			-- >12px tetap TouchLongPress Begin UIS +
			-- GuiObject, dan posisi Begin basi. Bergerak
			-- sesudah Begin = Cancel tepat sekali,
			-- cermin jalur dispatch InputChanged.
			if pointerType == "Touch" then
				local held = inputState.heldByKey[
					"Touch:gui:" .. record.id .. ":"
						.. tostring(pointerId or 0)]
				if held == nil
					and record._contextActionName ~= nil then
					-- Tombol sentuh CAS: held berkunci
					-- ContextButton (slice63).
					held = inputState.heldByKey[
						"ContextButton:"
							.. record._contextActionName
							.. ":"
							.. tostring(pointerId or 0)]
				end
				if held ~= nil then
					held.x, held.y = inputState.mouse.x,
						inputState.mouse.y
					if math.abs(held.x - held.startX) > 12
						or math.abs(held.y - held.startY)
							> 12 then
						local wasMoved = held.moved
						held.moved = true
						if not wasMoved
							and held.longPress then
							held.longPress = false
							local guiId, owner = inputApi
								.guiLongPressOwner(held)
							local uis = serviceRecords
								.UserInputService
							if uis ~= nil then
								fireSignal(uis,
									"TouchLongPress",
									{ makeTyped("Vector2",
										{ x = held.x,
											y = held.y }) },
									enumItem(
										"UserInputState",
										"Cancel"),
									held.longPressProcessed
										== true)
							end
							inputApi.fireGuiLongPress(
								held, held.x, held.y,
								"Cancel", guiId, owner)
						end
					end
				end
			end
			getSignal(record, "MouseMoved"):Fire(
				inputState.mouse.x, inputState.mouse.y)
			if guiActive or guiOwnedAny then
				getSignal(record, "InputChanged"):Fire(guiInput(
					"Change", pointerType == "Touch" and "Touch"
						or "MouseMovement"))
			end
			-- Move sentuh GUI tidak dispatch UIS
			-- InputChanged (down tertelan DomHud), jadi
			-- klasifikasi pinch/rotate pasangan jalan
			-- di sini sesudah posisi/moved held
			-- diperbarui (slice64, cermin dispatch
			-- TouchMoved -> pinchMoved/rotateMoved):
			-- tanpa ini dua jari di GuiObject tidak
			-- pernah Begin TouchPinch UIS/GuiObject.
			-- Change hanya bila scale/rotation berubah,
			-- jadi move ganda host tidak dobel fase.
			if pointerType == "Touch" then
				inputApi.pinchMoved()
				inputApi.rotateMoved()
			end
		elseif phase == "enter" then
			getSignal(record, "MouseEnter"):Fire(
				inputState.mouse.x, inputState.mouse.y)
		elseif phase == "leave" then
			getSignal(record, "MouseLeave"):Fire(
				inputState.mouse.x, inputState.mouse.y)
			inputApi.buttonPress(record, "cancel", pointerType,
				inputState.mouse.x, inputState.mouse.y, pointerId)
		elseif phase == "cancel" then
			-- Cancel membatalkan TouchTap gesture ini
			-- (slice58), fase tap sesudahnya diam.
			-- Ownership dibersihkan SESUDAH terminal
			-- dispatch/buttonPress (slice63): fase
			-- Cancel TouchLongPress GuiObject membaca
			-- record ownership yang sama.
			local cancelOwner = inputState
				.guiTouchTapOwners[touchTapKey]
			if guiOwned then
				inputState.guiInputOwners[ownerKey] = nil
				getSignal(record, "InputEnded"):Fire(
					guiInput("Cancel", pointerType))
			end
			if pointerType == "MouseButton2"
				or not inputApi.buttonPress(record, "cancel",
				pointerType, inputState.mouse.x,
				inputState.mouse.y, pointerId) then
				inputApi.dispatch({
					phase = "InputCancelled", key = "",
					type = pointerType, processed = true,
					x = inputState.mouse.x,
					y = inputState.mouse.y,
					touchId = "gui:" .. record.id .. ":"
						.. tostring(pointerId or 0),
				})
			end
			if inputState.guiTouchTapOwners[touchTapKey]
				== cancelOwner then
				inputState.guiTouchTapOwners[touchTapKey]
					= nil
			end
		elseif phase == "down" then
			-- Down baru pointer ini membuang ownership
			-- TouchTap basi gesture sebelumnya yang tidak
			-- dikonsumsi fase tap (long-press/swipe host
			-- tidak mengirim tap), apa pun tipe/Active-nya.
			inputState.guiTouchTapOwners[touchTapKey] = nil
			if guiActive then
				-- Catat sebelum Fire: callback boleh
				-- mematikan Active, terminal tetap milik
				-- pointer ini (Dot PR128 P2).
				inputState.guiInputOwners[ownerKey] = true
				if pointerType == "Touch" then
					-- Ownership TouchTap slice58 mengikuti
					-- gate Active saat down (GuiButton/
					-- TextBox default, Frame Active),
					-- konsisten InputBegan slice56.
					inputState.guiTouchTapOwners[ownerKey] = {
						x = inputState.mouse.x,
						y = inputState.mouse.y,
						maxDist = 0, ended = false,
					}
				end
				getSignal(record, "InputBegan"):Fire(
					guiInput("Begin", pointerType))
			end
			if isAClass(record.className, "GuiButton") then
				getSignal(record, pointerType
					== "MouseButton2"
					and "MouseButton2Down"
					or "MouseButton1Down"):Fire()
			end
			-- Tombol CAS hanya aktivasi kiri/sentuh;
			-- kanan tetap UIS processed (slice57).
			if pointerType == "MouseButton2"
				or not inputApi.buttonPress(record, "down",
				pointerType, inputState.mouse.x,
				inputState.mouse.y, pointerId) then
				inputApi.dispatch({
					phase = "InputBegan", key = "",
					type = pointerType, processed = true,
					x = inputState.mouse.x,
					y = inputState.mouse.y,
					touchId = "gui:" .. record.id .. ":"
						.. tostring(pointerId or 0),
				})
			end
		elseif phase == "up" then
			-- Tandai ownership TouchTap berakhir + jarak
			-- akhir (slice58); fase tap DomHud sesudah
			-- click yang memutuskan fire.
			local tapOwner =
				inputState.guiTouchTapOwners[ownerKey]
			if tapOwner ~= nil then
				local dist = math.sqrt(
					(inputState.mouse.x - tapOwner.x) ^ 2
					+ (inputState.mouse.y - tapOwner.y) ^ 2)
				if dist > tapOwner.maxDist then
					tapOwner.maxDist = dist
				end
				tapOwner.ended = true
			end
			if isAClass(record.className, "GuiButton") then
				getSignal(record, pointerType
					== "MouseButton2"
					and "MouseButton2Up"
					or "MouseButton1Up"):Fire()
			end
			if guiOwned then
				inputState.guiInputOwners[ownerKey] = nil
				getSignal(record, "InputEnded"):Fire(
					guiInput("End", pointerType))
			end
			if pointerType == "MouseButton2"
				or not inputApi.buttonPress(record, "up",
				pointerType, inputState.mouse.x,
				inputState.mouse.y, pointerId) then
				inputApi.dispatch({
					phase = "InputEnded", key = "",
					type = pointerType, processed = true,
					x = inputState.mouse.x,
					y = inputState.mouse.y,
					touchId = "gui:" .. record.id .. ":"
						.. tostring(pointerId or 0),
				})
			end
		elseif phase == "click"
			and isAClass(record.className, "GuiButton") then
			if pointerType == "MouseButton2" then
				-- Klik kanan bukan Activated (slice57).
				getSignal(record, "MouseButton2Click"):Fire()
			else
				getSignal(record, "MouseButton1Click"):Fire()
				getSignal(record, "Activated"):Fire()
			end
		elseif phase == "tapEnd" and pointerType == "Touch" then
			-- Terminal up sentuh non-tap (Dot PR130 P3):
			-- long-press/swipe/lepas-luar tidak mengirim
			-- fase tap, jadi record ownership TouchTap
			-- dibersihkan di sini; tanpa ini tiap gesture
			-- ID browser baru meninggalkan satu record.
			-- Tidak fire apa pun; fase tap sesudahnya diam.
			inputState.guiTouchTapOwners[ownerKey] = nil
		elseif phase == "tap" and pointerType == "Touch" then
			-- TouchTap GuiObject (slice58): DomHud sudah
			-- mengkualifikasi gesture (maxDist <=10px,
			-- durasi <=0,5 dtk timeStamp, lepas di dalam
			-- rect); Luau memverifikasi ownership down
			-- gate Active yang sudah berakhir + jarak
			-- gesture tercatat <=10px, lalu fire tepat
			-- sekali per pointer. Urutan lokal: sesudah
			-- InputEnded dan sesudah MouseButton1Click/
			-- Activated. Posisi = {Vector2 posisi up}.
			-- Peserta TouchPinch slice64 / TouchRotate
			-- (Dot PR137 P2) tidak TouchTap.
			local tapOwner =
				inputState.guiTouchTapOwners[ownerKey]
			inputState.guiTouchTapOwners[ownerKey] = nil
			if tapOwner ~= nil and tapOwner.ended
				and not tapOwner.longPress
				and not tapOwner.pinch
				and not tapOwner.rotate
				and tapOwner.maxDist <= 10 then
				getSignal(record, "TouchTap"):Fire({
					makeTyped("Vector2", {
						x = inputState.mouse.x,
						y = inputState.mouse.y,
					}),
				})
			end
		elseif phase == "swipe" and pointerType == "Touch" then
			-- TouchSwipe GuiObject slice60: DomHud
			-- mengkualifikasi gesture (perpindahan akhir
			-- >=48px, durasi <=0,5 dtk timeStamp); Luau
			-- memverifikasi ownership down gate Active
			-- yang sudah berakhir + perpindahan dari
			-- titik down tercatat >=48px, arah sumbu
			-- dominan, tepat sekali per pointer.
			-- Argumen sama UIS: (SwipeDirection,
			-- numberOfTouches=1 gesture elemen ini).
			-- Peserta TouchPinch slice64 / TouchRotate
			-- (Dot PR137 P2) tidak TouchSwipe.
			local tapOwner =
				inputState.guiTouchTapOwners[ownerKey]
			inputState.guiTouchTapOwners[ownerKey] = nil
			if tapOwner ~= nil and tapOwner.ended
				and not tapOwner.longPress
				and not tapOwner.pinch
				and not tapOwner.rotate then
				local dx = inputState.mouse.x - tapOwner.x
				local dy = inputState.mouse.y - tapOwner.y
				if math.sqrt(dx * dx + dy * dy) >= 48 then
					local direction
					if math.abs(dx) >= math.abs(dy) then
						direction = dx > 0 and "Right"
							or "Left"
					else
						direction = dy > 0 and "Down"
							or "Up"
					end
					getSignal(record, "TouchSwipe"):Fire(
						enumItem("SwipeDirection",
							direction), 1)
				end
			end
		else
			return false
		end
		return true
	elseif action == "fireUserInput" then
		-- Input fisik host (slice18 ADR-0055): payload JSON
		-- {phase,key,type,x,y,z,dx,dy,dz,processed,touchId}.
		-- Return sunk, gameProcessed supaya host menahan
		-- prompt/avatar untuk input yang di-Sink.
		local payloadJson = ...
		if type(payloadJson) ~= "string" then
			return false, false
		end
		local payload = jsonDecode(payloadJson)
		payload.key = payload.key or ""
		return inputApi.dispatch(payload)
	elseif action == "inputSnapshot" then
		return inputApi.snapshotJson()
	elseif action == "setInputCapabilities" then
		local payloadJson = ...
		if type(payloadJson) ~= "string" then return false end
		return inputApi.setCapabilities(jsonDecode(payloadJson))
	elseif action == "cancelAllInput" then
		-- Suspend host tanpa blur jendela (konsol diagnostik):
		-- Cancel semua held + sumbu nol, tanpa sinyal fokus.
		return inputApi.cancelAll()
	elseif action == "setWindowFocused" then
		local focused = ...
		return inputApi.setWindowFocused(focused == true)
	elseif action == "setGamepadConnected" then
		local typeName, connected = ...
		return inputApi.setGamepadConnected(typeName,
			connected == true)
	elseif action == "getFlexStats" then
		-- Harness-only: baca counter privat, arg 1 =
		-- reset sesudah baca. Tidak terlihat script.
		local reset = ...
		local measure = guiAbsolute.flexStats.measure
		local remeasure = guiAbsolute.flexStats.remeasure
		if reset == 1 then
			guiAbsolute.flexStats.measure = 0
			guiAbsolute.flexStats.remeasure = 0
		end
		return string.format("%d,%d", measure, remeasure)
	elseif action == "coreNotificationsSnapshot" then
		-- Harness-only (Dot PR148 R2 P3): salinan
		-- entri diagnostik SendNotification apa
		-- adanya (count/order/field terproyeksi);
		-- nilai non-primitif ditandai "<tipe>"
		-- supaya field Callback/asing yang bocor
		-- terlihat tes. Tidak terlihat script,
		-- bukan API publik Luau.
		local items = {}
		for _, entry in pathApi.coreNotifications do
			local copy = {}
			for key, value in entry do
				local t = type(value)
				if t == "string" or t == "number"
					or t == "boolean" then
					copy[key] = value
				else
					copy[key] = `<{t}>`
				end
			end
			table.insert(items, copy)
		end
		return jsonEncodePlain(jsonArray(items))
	elseif action == "getPropertyText" then
		local instanceId, property = ...
		local record = recordsById[instanceId]
		if record == nil then return "" end
		return tostring(getPropertyValue(record, property))
	else
		error(`datamodel dispatch: unknown action "{tostring(action)}"`)
	end
end
