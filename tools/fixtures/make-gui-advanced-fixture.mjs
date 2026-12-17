#!/usr/bin/env node
/** Fixture slice17 (ADR-0054): GUI advanced satu layar —
 * ScrollingFrame+UIListLayout (item Visible=false reflow),
 * UIGridLayout, UIPadding/UICorner/UIStroke/UIGradient/UIScale,
 * TextBox editable, ImageButton hover/pressed, ViewportFrame
 * WorldModel+Camera. Jalankan:
 * node tools/fixtures/make-gui-advanced-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const v3 = (value) => ({ $type: 'Vector3', value });
const v2 = (value) => ({ $type: 'Vector2', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({
  $type: 'Enum', value: { enum: enumName, name },
});
const ref = (value) => ({ $type: 'Ref', value });
const udim = (scale, offset) => ({ $type: 'UDim', value: [scale, offset] });
const udim2 = (xs, xo, ys, yo) => ({
  $type: 'UDim2', value: [xs, xo, ys, yo],
});
const cf = (position, rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]) => ({
  $type: 'CFrame', value: { position, rotation },
});
const c255 = (r, g, b) => [r / 255, g / 255, b / 255];
function add(parentId, key, className, name, properties) {
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({
    id, className, name, parentId,
    ...(properties && { properties }),
  });
  return id;
}
const gui = (parent, key, className, name, pos, size, extra = {}) =>
  add(parent, key, className, name, {
    Position: udim2(0, pos[0], 0, pos[1]),
    Size: udim2(0, size[0], 0, size[1]),
    ...extra,
  });

add(null, 'game', 'DataModel', 'DataModel');
add('game', 'workspace', 'Workspace', 'Workspace', { Gravity: 196.2 });
add('game', 'lighting', 'Lighting', 'Lighting', {
  ClockTime: 12, Brightness: 2,
  Ambient: color([0.4, 0.4, 0.45]),
  OutdoorAmbient: color([0.4, 0.4, 0.45]),
});
add('game', 'startergui', 'StarterGui', 'StarterGui');
const world = 'game/workspace';
add(world, 'floor', 'Part', 'Lantai', {
  Anchored: true, CFrame: cf([0, -0.4, 0]), Size: v3([40, 0.8, 24]),
  Color: color(c255(30, 34, 48)),
  Material: enumItem('Material', 'SmoothPlastic'),
});
add(world, 'spawn', 'SpawnLocation', 'SpawnLocation', {
  Anchored: true, CFrame: cf([0, 0.5, 6]), Size: v3([6, 1, 6]),
  Color: color(c255(90, 90, 100)),
  Material: enumItem('Material', 'SmoothPlastic'),
});

const screen = add('game/startergui', 'gui', 'ScreenGui', 'GuiAdvanced', {
  ResetOnSpawn: false, DisplayOrder: 5,
});
const panel = gui(screen, 'panel', 'Frame', 'Panel', [16, 8], [928, 438], {
  BackgroundColor3: color(c255(18, 24, 44)),
  BackgroundTransparency: 0.08, BorderSizePixel: 0,
});
add(panel, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 18) });
add(panel, 'stroke', 'UIStroke', 'Stroke', {
  Enabled: true, Color: color(c255(0, 210, 255)), Thickness: 2,
  Transparency: 0, ApplyStrokeMode: enumItem('ApplyStrokeMode', 'Border'),
  LineJoinMode: enumItem('LineJoinMode', 'Round'),
});
add(panel, 'gradient', 'UIGradient', 'Gradient', {
  Enabled: true, Rotation: 35,
  Color: {
    $type: 'ColorSequence',
    value: [[0, c255(24, 42, 92)], [1, c255(72, 28, 110)]],
  },
  Transparency: {
    $type: 'NumberSequence', value: [[0, 0.05, 0], [1, 0.05, 0]],
  },
});
add(panel, 'padding', 'UIPadding', 'Padding', {
  PaddingLeft: udim(0, 14), PaddingRight: udim(0, 14),
  PaddingTop: udim(0, 14), PaddingBottom: udim(0, 14),
});
gui(panel, 'title', 'TextLabel', 'Title', [0, 0], [560, 38], {
  Text: 'GUI ADVANCED', TextSize: 34,
  Font: enumItem('Font', 'FredokaOne'),
  TextColor3: color([1, 1, 1]), BackgroundTransparency: 1,
  TextXAlignment: enumItem('TextXAlignment', 'Left'),
});
const status = gui(panel, 'status', 'TextLabel', 'Status',
  [560, 2], [340, 34], {
    Text: 'status: siap', TextSize: 18,
    Font: enumItem('Font', 'GothamBold'),
    TextColor3: color(c255(140, 255, 190)),
    BackgroundTransparency: 1,
    TextXAlignment: enumItem('TextXAlignment', 'Right'),
  });

// ScrollingFrame + UIListLayout: 10 item, 1 tersembunyi.
const scroll = gui(panel, 'scroll', 'ScrollingFrame', 'ScrollList',
  [0, 44], [270, 300], {
    BackgroundColor3: color(c255(12, 18, 34)),
    BorderSizePixel: 0, ClipsDescendants: true,
    CanvasSize: udim2(0, 0, 0, 0),
    AutomaticCanvasSize: enumItem('AutomaticSize', 'Y'),
    CanvasPosition: v2([0, 0]), ScrollBarThickness: 10,
    ScrollingEnabled: true,
    ScrollingDirection: enumItem('ScrollingDirection', 'Y'),
    ElasticBehavior: enumItem('ElasticBehavior', 'Never'),
    ScrollBarImageColor3: color(c255(0, 210, 255)),
    VerticalScrollBarInset: enumItem('ScrollBarInset', 'ScrollBar'),
  });
add(scroll, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 10) });
add(scroll, 'padding', 'UIPadding', 'Padding', {
  PaddingLeft: udim(0, 8), PaddingRight: udim(0, 8),
  PaddingTop: udim(0, 8), PaddingBottom: udim(0, 8),
});
add(scroll, 'layout', 'UIListLayout', 'Layout', {
  FillDirection: enumItem('FillDirection', 'Vertical'),
  Padding: udim(0, 6),
  SortOrder: enumItem('SortOrder', 'LayoutOrder'),
  ItemLineAlignment: enumItem('ItemLineAlignment', 'Center'),
});
const itemColors = [
  [255, 140, 0], [0, 210, 255], [0, 200, 140], [255, 90, 90],
  [255, 220, 80], [170, 120, 255], [90, 200, 255], [255, 160, 200],
  [140, 255, 170], [255, 190, 120],
];
itemColors.forEach((tint, i) => {
  const item = gui(scroll, `item${i + 1}`, 'Frame', `Item${i + 1}`,
    [0, 0], [238, 52], {
      LayoutOrder: i + 1,
      // Item 3 tersembunyi: list reflow tanpa celah.
      Visible: i !== 2,
      BackgroundColor3: color(c255(...tint)),
      BorderSizePixel: 0,
    });
  add(item, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 8) });
  gui(item, 'label', 'TextLabel', 'Label', [10, 8], [200, 36], {
    Text: `Item ${i + 1}`, TextSize: 20,
    Font: enumItem('Font', 'GothamBold'),
    TextColor3: color(c255(16, 20, 32)), BackgroundTransparency: 1,
    TextXAlignment: enumItem('TextXAlignment', 'Left'),
  });
});

// UIGridLayout 3 kolom.
const gridFrame = gui(panel, 'gridframe', 'Frame', 'GridFrame',
  [290, 44], [300, 190], {
    BackgroundColor3: color(c255(12, 18, 34)), BorderSizePixel: 0,
  });
add(gridFrame, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 10) });
add(gridFrame, 'padding', 'UIPadding', 'Padding', {
  PaddingLeft: udim(0, 10), PaddingRight: udim(0, 10),
  PaddingTop: udim(0, 10), PaddingBottom: udim(0, 10),
});
add(gridFrame, 'layout', 'UIGridLayout', 'Layout', {
  CellSize: udim2(0, 86, 0, 48), CellPadding: udim2(0, 8, 0, 8),
  FillDirection: enumItem('FillDirection', 'Horizontal'),
  SortOrder: enumItem('SortOrder', 'LayoutOrder'),
  StartCorner: enumItem('StartCorner', 'TopLeft'),
});
for (let i = 0; i < 9; i++) {
  const cell = gui(gridFrame, `cell${i + 1}`, 'Frame', `Cell${i + 1}`,
    [0, 0], [86, 48], {
      LayoutOrder: i + 1,
      BackgroundColor3: color(c255(...itemColors[i])),
      BorderSizePixel: 0,
    });
  add(cell, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 8) });
  gui(cell, 'label', 'TextLabel', 'Label', [0, 10], [86, 28], {
    Text: String(i + 1), TextSize: 20,
    Font: enumItem('Font', 'GothamBold'),
    TextColor3: color(c255(16, 20, 32)), BackgroundTransparency: 1,
  });
}

// TextBox + ImageButton.
const textBox = gui(panel, 'textbox', 'TextBox', 'NameBox',
  [290, 246], [300, 44], {
    Text: 'halo', PlaceholderText: 'ketik nama…', TextSize: 20,
    Font: enumItem('Font', 'GothamBold'),
    TextColor3: color([1, 1, 1]),
    PlaceholderColor3: color(c255(160, 170, 190)),
    BackgroundColor3: color(c255(10, 14, 28)), BorderSizePixel: 0,
    ClearTextOnFocus: false, MultiLine: false, TextEditable: true,
    TextXAlignment: enumItem('TextXAlignment', 'Left'),
  });
add(textBox, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 10) });
add(textBox, 'stroke', 'UIStroke', 'Stroke', {
  Enabled: true, Color: color(c255(0, 210, 255)), Thickness: 2,
  ApplyStrokeMode: enumItem('ApplyStrokeMode', 'Border'),
});
const imageButton = gui(panel, 'imagebutton', 'ImageButton', 'PlayButton',
  [290, 302], [140, 56], {
    Image: 'rbxassetid://1001', HoverImage: 'rbxassetid://1002',
    PressedImage: 'rbxassetid://1003', AutoButtonColor: true,
    BackgroundColor3: color(c255(0, 170, 90)), BorderSizePixel: 0,
  });
add(imageButton, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 12) });
const badge = gui(panel, 'badge', 'TextLabel', 'Badge',
  [450, 302], [140, 56], {
    Text: 'UIScale', TextSize: 20,
    Font: enumItem('Font', 'GothamBold'),
    TextColor3: color([1, 1, 1]),
    BackgroundColor3: color(c255(150, 60, 200)), BorderSizePixel: 0,
    AnchorPoint: v2([0, 0]),
  });
add(badge, 'scale', 'UIScale', 'Scale', { Scale: 1.15 });
add(badge, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 12) });

// ViewportFrame + WorldModel + Camera.
const viewport = gui(panel, 'viewport', 'ViewportFrame', 'Preview',
  [620, 44], [280, 314], {
    BackgroundColor3: color(c255(16, 26, 48)), BorderSizePixel: 0,
    Ambient: color([0.55, 0.55, 0.6]),
    LightColor: color([0.8, 0.8, 0.8]),
    LightDirection: v3([-1, -1, -1]),
    ImageColor3: color([1, 1, 1]), ImageTransparency: 0,
  });
add(viewport, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 12) });
add(viewport, 'stroke', 'UIStroke', 'Stroke', {
  Enabled: true, Color: color(c255(255, 220, 80)), Thickness: 2,
  ApplyStrokeMode: enumItem('ApplyStrokeMode', 'Border'),
});
const worldModel = add(viewport, 'world', 'WorldModel', 'World');
// DecoyCamera = descendant Camera pertama (fallback); kamera
// authored berbeda posisi/FOV supaya proof membedakan
// CurrentCamera authored dari fallback.
add(viewport, 'decoycamera', 'Camera', 'DecoyCamera', {
  CFrame: cf([8, 6, 4]), FieldOfView: 30,
  CameraType: enumItem('CameraType', 'Scriptable'),
});
const camId = add(viewport, 'camera', 'Camera', 'Camera', {
  CFrame: cf([0, 1.2, 12]), FieldOfView: 55,
  CameraType: enumItem('CameraType', 'Scriptable'),
});
// CurrentCamera di-set lewat properti viewport sesudah kamera ada.
instances.find((inst) => inst.id === viewport)
  .properties.CurrentCamera = ref(camId);
function vpart(key, name, position, size, tint, shape) {
  return add(worldModel, key, 'Part', name, {
    Anchored: true, CFrame: cf(position), Size: v3(size),
    Color: color(c255(...tint)),
    Material: enumItem('Material', 'SmoothPlastic'),
    ...(shape ? { Shape: enumItem('PartType', shape) } : {}),
  });
}
vpart('cube', 'KubusMerah', [-2.2, 0, 0], [3, 3, 3], [235, 60, 60]);
vpart('ball', 'BolaHijau', [2.2, 0.4, 0], [3, 3, 3], [40, 220, 120], 'Ball');
vpart('base', 'AlasBiru', [0, -2.2, 0], [9, 0.8, 5], [50, 110, 255]);
vpart('pillar', 'PilarKuning', [0, 2.6, -1.5], [1.2, 4.5, 1.2], [255, 220, 80]);

gui(panel, 'footer', 'TextLabel', 'Footer', [0, 370], [900, 32], {
  Text: 'Scroll • Grid • TextBox • ImageButton • ViewportFrame',
  TextSize: 18, Font: enumItem('Font', 'GothamBold'),
  TextColor3: color(c255(190, 205, 235)), BackgroundTransparency: 1,
  TextXAlignment: enumItem('TextXAlignment', 'Left'),
});

const scriptId = add(screen, 'client', 'LocalScript', 'GuiClient');
const source = `
local gui = script.Parent
local panel = gui:WaitForChild("Panel")
local status = panel:WaitForChild("Status")
local box = panel:WaitForChild("NameBox")
local button = panel:WaitForChild("PlayButton")
local scroll = panel:WaitForChild("ScrollList")
local layout = scroll:WaitForChild("Layout")
box.FocusLost:Connect(function(enterPressed)
  status.Text = "status: textbox=" .. box.Text ..
    " enter=" .. tostring(enterPressed)
end)
local clicks = 0
button.Activated:Connect(function()
  clicks += 1
  status.Text = "status: klik=" .. clicks
end)
scroll:GetPropertyChangedSignal("CanvasPosition"):Connect(function()
  status.Text = "status: scroll=" ..
    math.floor(scroll.CanvasPosition.Y)
end)
print("gui-advanced-fixture", layout.AbsoluteContentSize,
  scroll.AbsoluteCanvasSize, scroll.AbsoluteWindowSize,
  box:IsFocused())
`;

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'GuiAdvancedFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl:
      'synthetic (tools/fixtures/make-gui-advanced-fixture.mjs)',
  },
  instances,
  scripts: [{ instanceId: scriptId, runContext: 'client', source }],
  assets: [],
  warnings: [],
};
const root = new URL('../../', import.meta.url);
const out = fileURLToPath(new URL(
  'test/fixtures/gui-advanced-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
