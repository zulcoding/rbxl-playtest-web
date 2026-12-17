#!/usr/bin/env node
/** Fixture slice18 (ADR-0055): ContextAction priority/sink,
 * UserInputService keyboard/mouse/touch, tombol sentuh CAS,
 * MouseBehavior capture toggle. Jalankan:
 * node tools/fixtures/make-input-context-fixture.mjs */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const instances = [];
const v3 = (value) => ({ $type: 'Vector3', value });
const v2 = (value) => ({ $type: 'Vector2', value });
const color = (value) => ({ $type: 'Color3', value });
const enumItem = (enumName, name) => ({
  $type: 'Enum', value: { enum: enumName, name },
});
const udim = (scale, offset) => ({ $type: 'UDim', value: [scale, offset] });
const udim2 = (xs, xo, ys, yo) => ({
  $type: 'UDim2', value: [xs, xo, ys, yo],
});
const cf = (position) => ({
  $type: 'CFrame',
  value: { position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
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

const screen = add('game/startergui', 'gui', 'ScreenGui', 'InputGui', {
  ResetOnSpawn: false, DisplayOrder: 5,
});
const panel = gui(screen, 'panel', 'Frame', 'Panel', [16, 8], [700, 300], {
  BackgroundColor3: color(c255(18, 24, 44)),
  BackgroundTransparency: 0.08, BorderSizePixel: 0,
});
add(panel, 'corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 18) });
add(panel, 'stroke', 'UIStroke', 'Stroke', {
  Enabled: true, Color: color(c255(0, 210, 255)), Thickness: 2,
  Transparency: 0, ApplyStrokeMode: enumItem('ApplyStrokeMode', 'Border'),
});
gui(panel, 'title', 'TextLabel', 'Title', [20, 14], [660, 42], {
  Text: 'INPUT CONTEXT', TextSize: 34,
  Font: enumItem('Font', 'FredokaOne'),
  TextColor3: color([1, 1, 1]), BackgroundTransparency: 1,
  TextXAlignment: enumItem('TextXAlignment', 'Left'),
});
gui(panel, 'status', 'TextLabel', 'Status', [20, 66], [660, 36], {
  Text: 'status: siap', TextSize: 22,
  Font: enumItem('Font', 'GothamBold'),
  TextColor3: color(c255(140, 255, 190)), BackgroundTransparency: 1,
  TextXAlignment: enumItem('TextXAlignment', 'Left'),
});
gui(panel, 'detail', 'TextLabel', 'Detail', [20, 108], [660, 32], {
  Text: 'detail: -', TextSize: 18,
  Font: enumItem('Font', 'GothamBold'),
  TextColor3: color(c255(190, 205, 235)), BackgroundTransparency: 1,
  TextXAlignment: enumItem('TextXAlignment', 'Left'),
});
gui(panel, 'hint', 'TextLabel', 'Hint', [20, 150], [660, 64], {
  Text: 'E = Sink prioritas tinggi  •  Q = Pass  •  M = capture\n'
    + 'Klik kanan = Sink  •  tombol Lompat = ContextAction sentuh',
  TextSize: 18, Font: enumItem('Font', 'GothamBold'),
  TextColor3: color(c255(220, 230, 250)), BackgroundTransparency: 1,
  TextXAlignment: enumItem('TextXAlignment', 'Left'),
});
gui(panel, 'box', 'TextBox', 'NameBox', [20, 226], [320, 44], {
  Text: '', PlaceholderText: 'Ketik E di sini (processed)',
  TextSize: 18, Font: enumItem('Font', 'GothamBold'),
  TextColor3: color([1, 1, 1]),
  BackgroundColor3: color(c255(12, 18, 34)), BorderSizePixel: 0,
  ClearTextOnFocus: false, TextEditable: true,
  AnchorPoint: v2([0, 0]),
});

const scriptId = add(screen, 'client', 'LocalScript', 'InputClient');
const source = `
local CAS = game:GetService("ContextActionService")
local UIS = game:GetService("UserInputService")
local panel = script.Parent:WaitForChild("Panel")
local status = panel:WaitForChild("Status")
local detail = panel:WaitForChild("Detail")
local counts = {}
local function bump(name, state)
  counts[name] = (counts[name] or 0) + 1
  status.Text = "status: " .. name .. ":" .. state.Name
    .. ":" .. counts[name]
end
CAS:BindActionAtPriority("InteractHigh", function(_, state)
  bump("E-high", state)
  return Enum.ContextActionResult.Sink
end, false, Enum.ContextActionPriority.High.Value, Enum.KeyCode.E)
CAS:BindActionAtPriority("InteractLow", function(_, state)
  bump("E-low", state)
  return Enum.ContextActionResult.Pass
end, false, Enum.ContextActionPriority.Low.Value, Enum.KeyCode.E)
CAS:BindAction("QuestQ", function(_, state)
  bump("Q-pass", state)
  return Enum.ContextActionResult.Pass
end, false, Enum.KeyCode.Q)
CAS:BindAction("RightClick", function(_, state)
  bump("RMB-sink", state)
  return Enum.ContextActionResult.Sink
end, false, Enum.UserInputType.MouseButton2)
CAS:BindAction("JumpTouch", function(_, state)
  bump("Lompat", state)
  return Enum.ContextActionResult.Pass
end, true, Enum.KeyCode.Space, Enum.KeyCode.ButtonA)
CAS:SetTitle("JumpTouch", "Lompat")
CAS:SetDescription("JumpTouch", "Lompat (Space/ButtonA/sentuh)")
local captured = false
CAS:BindAction("CaptureToggle", function(_, state)
  if state == Enum.UserInputState.Begin then
    captured = not captured
    UIS.MouseBehavior = captured
      and Enum.MouseBehavior.LockCenter
      or Enum.MouseBehavior.Default
    UIS.MouseIconEnabled = not captured
    bump(captured and "capture-on" or "capture-off", state)
  end
  return Enum.ContextActionResult.Sink
end, false, Enum.KeyCode.M)
UIS.InputBegan:Connect(function(input, processed)
  detail.Text = "detail: UIS " .. input.UserInputType.Name
    .. " " .. input.KeyCode.Name
    .. " processed=" .. tostring(processed)
    .. " last=" .. UIS:GetLastInputType().Name
    .. " pref=" .. UIS.PreferredInput.Name
end)
UIS.TouchTap:Connect(function(positions, processed)
  detail.Text = "detail: TouchTap " .. #positions
    .. " processed=" .. tostring(processed)
end)
UIS.JumpRequest:Connect(function()
  detail.Text = "detail: JumpRequest"
end)
print("input-context-fixture", CAS:GetBoundActionInfo("InteractHigh").priority,
  CAS:GetButton("JumpTouch") ~= nil, UIS.MouseBehavior.Name)
`;

const bundle = {
  schemaVersion: 1,
  meta: {
    gameName: 'InputContextFixture',
    exportedAt: '1970-01-01T00:00:00Z',
    exporterVersion: 'fixture-generator-1',
    sourceRbxl:
      'synthetic (tools/fixtures/make-input-context-fixture.mjs)',
  },
  instances,
  scripts: [{ instanceId: scriptId, runContext: 'client', source }],
  assets: [],
  warnings: [],
};
const root = new URL('../../', import.meta.url);
const out = fileURLToPath(new URL(
  'test/fixtures/input-context-bundle.json', root));
writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
