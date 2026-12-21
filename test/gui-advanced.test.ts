import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  BundleInstance, BundleScript, PlaytestBundle,
} from '../src/bundle/validateBundle';
import {
  PlaytestContexts, type GuiNode, type GuiSnapshot,
} from '../src/luau/DataModel';
import { DomHud, viewportPolygons } from '../src/gui/DomHud';
import { StudioEditModel } from '../src/studio/editModel';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import {
  bundleToRojoProject, canonicalProperties, compareBundles,
  encodeRojoAttribute, encodeRojoProperty,
} from '../tools/save-back/rojoProject.mjs';
import fixture from './fixtures/gui-advanced-bundle.json';

/**
 * Slice17 GUI advanced (ADR-0054): ScrollingFrame/UIList/UIGrid/
 * UIPadding/UICorner/UIStroke/UIGradient/UIScale/TextBox/
 * ImageButton/ViewportFrame — Luau defaults+computed+layout
 * mirror, DomHud interaksi, snapshot/dirty viewport, Studio,
 * save-back Rojo+Lune, benchmark layout+poligon.
 */

class FakeContext {
  fills = 0;
  fillStyle = '';
  setTransform(): void {}
  clearRect(): void {}
  beginPath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  closePath(): void {}
  fill(): void { this.fills++; }
}

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  type = '';
  value = '';
  placeholder = '';
  readOnly = false;
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  selectionDirection: string | null = null;
  scrollLeft = 0;
  scrollTop = 0;
  width = 0;
  height = 0;
  ctx = new FakeContext();
  #text = '';
  readonly listeners = new Map<
    string, Array<(e: Record<string, unknown>) => void>>();
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.#text +
      this.children.map((child) => child.textContent).join('');
  }
  set textContent(value: string) {
    this.#text = value;
    for (const child of this.children) {
      child.parent = null;
      child.parentElement = null;
    }
    this.children = [];
  }
  contains(other: FakeElement): boolean {
    return other === this
      || this.children.some((c) => c.contains(other));
  }
  // Browser nyata: memindahkan subtree yang memuat elemen
  // terfokus (appendChild/insertBefore) mem-blur elemen itu
  // (Dot PR127 R1 P2). Fake meniru persis perilaku itu.
  private blurActiveInside(child: FakeElement): void {
    const doc = (globalThis as {
      document?: { activeElement?: FakeElement | null };
    }).document;
    const active = doc?.activeElement;
    if (active && child.contains(active)) active.blur();
  }
  insertBefore(child: FakeElement, ref: FakeElement | null): FakeElement {
    this.blurActiveInside(child);
    child.remove();
    child.parent = this;
    child.parentElement = this;
    const index = ref ? this.children.indexOf(ref) : -1;
    if (index >= 0) this.children.splice(index, 0, child);
    else this.children.push(child);
    return child;
  }
  appendChild(child: FakeElement): FakeElement {
    this.blurActiveInside(child);
    child.remove();
    child.parent = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
      this.parentElement = null;
    }
  }
  addEventListener(
    name: string, fn: (e: Record<string, unknown>) => void,
  ): void {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  dispatch(name: string, event: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(name) ?? []) {
      fn({ stopPropagation() {}, ...event });
    }
  }
  focus(): void {
    const doc = (globalThis as {
      document?: { activeElement?: FakeElement | null };
    }).document;
    if (doc) doc.activeElement = this;
    this.dispatch('focus');
  }
  blur(): void {
    const doc = (globalThis as {
      document?: { activeElement?: FakeElement | null };
    }).document;
    if (doc?.activeElement === this) doc.activeElement = null;
    this.dispatch('blur');
  }
  setSelectionRange(start: number, end: number, direction?: string): void {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.selectionDirection = direction ?? 'none';
  }
  scrollTo(x: number, y: number): void {
    this.scrollLeft = x;
    this.scrollTop = y;
  }
  getBoundingClientRect(): {
    left: number; top: number; right: number; bottom: number;
  } {
    const px = (v: string | undefined) =>
      Number.parseFloat(v ?? '0') || 0;
    const left = px(this.style.left);
    const top = px(this.style.top);
    return {
      left, top,
      right: left + px(this.style.width),
      bottom: top + px(this.style.height),
    };
  }
  getContext(): FakeContext { return this.ctx; }
  find(pred: (el: FakeElement) => boolean): FakeElement | undefined {
    if (pred(this)) return this;
    for (const child of this.children) {
      const found = child.find(pred);
      if (found) return found;
    }
    return undefined;
  }
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function installFakeDom(): FakeElement {
  const container = new FakeElement('div');
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeElement(tag),
    activeElement: null,
  };
  cleanups.push(() => {
    delete (globalThis as { document?: unknown }).document;
  });
  return container;
}

function node(
  id: string, className: string, name: string,
  props: GuiNode['props'] = {}, children: GuiNode[] = [],
  viewport?: GuiNode['viewport'],
): GuiNode {
  return viewport
    ? { id, className, name, props, children, viewport }
    : { id, className, name, props, children };
}
const udim2 = (xs: number, xo: number, ys: number, yo: number) => ({
  __t: 'UDim2', v: [xs, xo, ys, yo],
});
const udim = (scale: number, offset: number) => ({
  __t: 'UDim', v: [scale, offset],
});
const color = (r: number, g: number, b: number) => ({
  __t: 'Color3', v: [r, g, b],
});
const vec2 = (x: number, y: number) => ({ __t: 'Vector2', v: [x, y] });
const vec3 = (x: number, y: number, z: number) => ({
  __t: 'Vector3', v: [x, y, z],
});
const enumV = (name: string) => ({ __enum: name });
const baseProps = {
  Visible: true, ZIndex: 1, AnchorPoint: vec2(0, 0),
  BackgroundColor3: color(0.1, 0.1, 0.15), BackgroundTransparency: 0,
  BorderSizePixel: 0,
};

const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  { id: 'game/startergui', className: 'StarterGui', name: 'StarterGui', parentId: 'game' },
  {
    id: 'game/replicatedstorage', className: 'ReplicatedStorage',
    name: 'ReplicatedStorage', parentId: 'game',
  },
];

function bundle(
  instances: BundleInstance[] = root,
  scripts: BundleScript[] = [],
): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'GuiAdvancedTest',
      exportedAt: '2026-12-17T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances, scripts, assets: [],
  };
}

async function contexts(
  records: unknown[][],
  instances: BundleInstance[] = root,
  scripts: BundleScript[] = [],
): Promise<PlaytestContexts> {
  const ctx = await PlaytestContexts.create(bundle(instances, scripts), {
    guiViewport: { width: 960, height: 640 },
    hostFunctions: {
      record: (...args: unknown[]) => records.push(args),
    },
  });
  cleanups.push(() => ctx.destroy());
  return ctx;
}

function findNode(nodes: GuiNode[], name: string): GuiNode | undefined {
  for (const n of nodes) {
    if (n.name === name) return n;
    const inner = findNode(n.children, name);
    if (inner) return inner;
  }
  return undefined;
}

describe('slice17 Luau GUI advanced', () => {
  it('defaults/enum Viewport/Scroll/TextBox/ImageButton/Stroke/List', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local vp = Instance.new("ViewportFrame")
      local wm = Instance.new("WorldModel")
      local sf = Instance.new("ScrollingFrame")
      local tb = Instance.new("TextBox")
      local ib = Instance.new("ImageButton")
      local stroke = Instance.new("UIStroke")
      local list = Instance.new("UIListLayout")
      record("defaults",
        vp.Ambient.R, vp.LightColor.R, vp.LightDirection.X,
        vp.ImageColor3.R, vp.ImageTransparency, wm:IsA("Model"),
        sf.CanvasSize.Y.Scale, sf.CanvasPosition.X,
        sf.ScrollBarThickness, sf.ScrollingEnabled,
        sf.AutomaticCanvasSize.Name, sf.ScrollingDirection.Name,
        sf.ElasticBehavior.Name, sf.ScrollBarImageColor3.R,
        sf.TopImage, sf.VerticalScrollBarPosition.Name,
        sf.VerticalScrollBarInset.Name,
        sf.HorizontalScrollBarInset.Name, sf.ClipsDescendants,
        tb.CursorPosition, tb.SelectionStart, tb:IsFocused(),
        ib.HoverImage, ib.PressedImage, ib.AutoButtonColor,
        ib.ImageRectOffset.X, ib.ImageRectSize.X,
        ib.SliceCenter.Min.X, ib.ResampleMode.Name,
        stroke.LineJoinMode.Name, stroke.ZIndex,
        list.ItemLineAlignment.Name)
      record("enums",
        Enum.ScrollingDirection.X.Value,
        Enum.ScrollingDirection.Y.Value,
        Enum.ScrollingDirection.XY.Value,
        Enum.ElasticBehavior.WhenScrollable.Value,
        Enum.ScrollBarInset.Always.Value,
        Enum.VerticalScrollBarPosition.Left.Value,
        Enum.ItemLineAlignment.Stretch.Value,
        Enum.LineJoinMode.Miter.Value,
        Enum.ResamplerMode.Pixelated.Value)
    `, 'gui-advanced');
    expect(records[0]?.[0]).toBe('defaults');
    const d = records[0]!.slice(1);
    expect(d[0]).toBeCloseTo(0.7843, 3);
    expect(d[1]).toBeCloseTo(0.549, 3);
    expect(d.slice(2, 6)).toEqual([-1, 1, 0, true]);
    expect(d.slice(6, 19)).toEqual([
      2, 0, 12, true, 'None', 'XY', 'WhenScrollable', 1,
      'rbxasset://textures/ui/Scroll/scroll-top.png',
      'Right', 'None', 'None', true,
    ]);
    expect(d.slice(19)).toEqual([
      -1, -1, false, '', '', true, 0, 0, 0, 'Default',
      'Round', 1, 'Automatic',
    ]);
    expect(records[1]).toEqual(
      ['enums', 1, 2, 4, 0, 2, 1, 4, 2, 1]);
  });

  it('computed AbsoluteContent/Canvas/Window + TextBounds/Fits read-only', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local sf = Instance.new("ScrollingFrame")
      sf.Name = "Scroll"
      sf.Size = UDim2.new(0, 200, 0, 100)
      sf.AutomaticCanvasSize = Enum.AutomaticSize.Y
      sf.ScrollingDirection = Enum.ScrollingDirection.Y
      sf.ScrollBarThickness = 10
      sf.VerticalScrollBarInset = Enum.ScrollBarInset.ScrollBar
      sf.Parent = gui
      local pad = Instance.new("UIPadding")
      pad.PaddingLeft = UDim.new(0, 10)
      pad.PaddingRight = UDim.new(0, 10)
      pad.PaddingTop = UDim.new(0, 10)
      pad.PaddingBottom = UDim.new(0, 10)
      pad.Parent = sf
      local list = Instance.new("UIListLayout")
      list.Padding = UDim.new(0, 5)
      list.SortOrder = Enum.SortOrder.LayoutOrder
      list.ItemLineAlignment = Enum.ItemLineAlignment.Center
      list.Parent = sf
      local function item(name, order, w, h, visible)
        local f = Instance.new("Frame")
        f.Name = name
        f.LayoutOrder = order
        f.Size = UDim2.new(0, w, 0, h)
        f.Visible = visible
        f.Parent = sf
        return f
      end
      local a = item("A", 2, 100, 80, true)
      local b = item("B", 1, 50, 70, true)
      item("Hidden", 0, 180, 40, false)
      local sound = Instance.new("Sound")
      sound.Parent = sf
      local label = Instance.new("TextLabel")
      label.Text = "halo"
      label.TextSize = 20
      label.Size = UDim2.new(0, 200, 0, 40)
      label.Parent = gui
      local small = Instance.new("TextLabel")
      small.Text = "teks panjang sekali"
      small.TextSize = 20
      small.Size = UDim2.new(0, 40, 0, 20)
      small.Parent = gui
      record("computed",
        list.AbsoluteContentSize.X, list.AbsoluteContentSize.Y,
        sf.AbsoluteCanvasSize.X, sf.AbsoluteCanvasSize.Y,
        sf.AbsoluteWindowSize.X, sf.AbsoluteWindowSize.Y,
        b.AbsolutePosition.X, b.AbsolutePosition.Y,
        a.AbsolutePosition.X, a.AbsolutePosition.Y,
        label.TextBounds.X, label.TextBounds.Y, label.TextFits,
        small.TextFits)
      record("readonly",
        pcall(function() list.AbsoluteContentSize = Vector2.zero end),
        pcall(function() sf.AbsoluteCanvasSize = Vector2.zero end),
        pcall(function() label.TextBounds = Vector2.zero end))
    `, 'gui-advanced');
    // Konten terlihat 70+5+80=155 tinggi, lebar 100 (Hidden/Sound
    // tidak ikut); canvas +padding = 175; window -scrollbar 10.
    // ItemLineAlignment Center terhadap inner sesudah inset
    // (slice53): 200-20pad-10inset=170; B x=10+(170-50)/2=70,
    // A x=10+(170-100)/2=45.
    expect(records[0]).toEqual([
      'computed', 100, 155, 200, 175, 190, 100,
      70, 10, 45, 85,
      Math.ceil(4 * 20 * 0.58), Math.ceil(20 * 1.2), true, false,
    ]);
    // Hanya pcall terakhir yang mengembang (false, pesan).
    expect([records[1]?.[1], records[1]?.[2], records[1]?.[3]])
      .toEqual([false, false, false]);
  });

  it('grid fit + list wraps/ItemLineAlignment Stretch + tie-break nama', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local gridFrame = Instance.new("Frame")
      gridFrame.Size = UDim2.new(0, 220, 0, 200)
      gridFrame.Parent = gui
      local grid = Instance.new("UIGridLayout")
      grid.CellSize = UDim2.new(0, 100, 0, 40)
      grid.CellPadding = UDim2.new(0, 10, 0, 10)
      grid.SortOrder = Enum.SortOrder.LayoutOrder
      grid.Parent = gridFrame
      for i = 1, 5 do
        local cell = Instance.new("Frame")
        cell.Name = "Cell" .. i
        cell.LayoutOrder = i
        cell.Parent = gridFrame
      end
      local wrapFrame = Instance.new("Frame")
      wrapFrame.Position = UDim2.new(0, 300, 0, 0)
      wrapFrame.Size = UDim2.new(0, 220, 0, 200)
      wrapFrame.Parent = gui
      local list = Instance.new("UIListLayout")
      list.FillDirection = Enum.FillDirection.Horizontal
      list.Wraps = true
      list.Padding = UDim.new(0, 10)
      list.SortOrder = Enum.SortOrder.LayoutOrder
      list.ItemLineAlignment = Enum.ItemLineAlignment.Stretch
      list.Parent = wrapFrame
      local function item(name, order, w, h)
        local f = Instance.new("Frame")
        f.Name = name
        f.LayoutOrder = order
        f.Size = UDim2.new(0, w, 0, h)
        f.Parent = wrapFrame
        return f
      end
      local a = item("Beta", 1, 100, 30)
      local b = item("Alpha", 1, 100, 50)
      local c = item("Gamma", 2, 100, 20)
      record("grid", grid.AbsoluteContentSize.X,
        grid.AbsoluteContentSize.Y)
      record("wrap", list.AbsoluteContentSize.X,
        list.AbsoluteContentSize.Y,
        b.AbsolutePosition.X - 300, b.AbsolutePosition.Y,
        b.AbsoluteSize.Y,
        a.AbsolutePosition.X - 300, a.AbsoluteSize.Y,
        c.AbsolutePosition.X - 300, c.AbsolutePosition.Y,
        c.AbsoluteSize.Y)
    `, 'gui-advanced');
    // Grid fit: 2 kolom (100+10+100<=220), 3 baris.
    expect(records[0]).toEqual(['grid', 210, 140]);
    // Tie LayoutOrder=1 -> Alpha dulu; baris1 Alpha+Beta stretch
    // ke 50, Gamma baris2 y=60 stretch sendiri 20.
    expect(records[1]).toEqual([
      'wrap', 210, 80, 0, 0, 50, 110, 50, 0, 60, 20,
    ]);
  });

  it('TextBox dispatch: Focused/FocusLost sekali, editable, kursor', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local box = Instance.new("TextBox")
      box.Name = "Box"
      box.Text = "awal"
      box.Parent = gui
      box.Focused:Connect(function() record("focused") end)
      box.FocusLost:Connect(function(enter, input)
        record("lost", enter, input ~= nil, box.Text,
          box.CursorPosition, box:IsFocused())
      end)
      box:CaptureFocus()
      record("capture", box:IsFocused(), box.CursorPosition)
    `, 'gui-advanced');
    const snapshot = await ctx.client.guiSnapshot();
    const box = findNode(snapshot.screen, 'Box')!;
    expect(box.props.FocusAction).toBe('capture');
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'focused', 'awal', false, 5, -1)).toBe(true);
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'focused', 'awal', false, 5, -1)).toBe(true);
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'text', 'baru', false, 3, 2)).toBe(true);
    await ctx.client.run(
      `local box = game:GetService("Players").LocalPlayer.PlayerGui.Gui.Box
       record("mid", box.Text, box.CursorPosition, box.SelectionStart)`, 'gui-advanced');
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'focusLost', 'baru', true, 5, -1)).toBe(true);
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'focusLost', 'baru', true, 5, -1)).toBe(true);
    await ctx.client.run(`
      local box = game:GetService("Players").LocalPlayer.PlayerGui.Gui.Box
      box.TextEditable = false
      box:ReleaseFocus(true)
    `, 'gui-advanced');
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'text', 'dilarang', false, 1, -1)).toBe(false);
    await ctx.client.run('record("final", game:GetService("Players").LocalPlayer.PlayerGui.Gui.Box.Text)', 'gui-advanced');
    expect(records).toEqual([
      ['capture', false, 5],
      ['focused'],
      ['mid', 'baru', 3, 2],
      ['lost', true, true, 'baru', -1, false],
      ['final', 'baru'],
    ]);
  });

  it('pointer/scroll dispatch tanpa dobel Down/Up; scroll clamp+dirty', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local button = Instance.new("ImageButton")
      button.Name = "Btn"
      button.Parent = gui
      local sf = Instance.new("ScrollingFrame")
      sf.Name = "Scroll"
      sf.Parent = gui
      gui.Name = "Gui"
      for _, name in {"MouseEnter", "MouseLeave",
          "MouseButton1Down", "MouseButton1Up",
          "MouseButton1Click", "Activated"} do
        button[name]:Connect(function() record(name) end)
      end
      sf:GetPropertyChangedSignal("CanvasPosition"):Connect(
        function() record("canvas", sf.CanvasPosition.X,
          sf.CanvasPosition.Y) end)
    `, 'gui-advanced');
    const snapshot = await ctx.client.guiSnapshot();
    const button = findNode(snapshot.screen, 'Btn')!;
    const scroll = findNode(snapshot.screen, 'Scroll')!;
    await ctx.client.drainDirty();
    for (const phase of ['enter', 'down', 'up', 'click', 'leave'] as const) {
      expect(await ctx.client.fireGuiPointer(button.id, phase)).toBe(true);
    }
    expect(await ctx.client.fireGuiScroll(scroll.id, -5, 120)).toBe(true);
    expect(await ctx.client.fireGuiScroll(scroll.id, 0, 120.2)).toBe(true);
    const dirty = await ctx.client.drainDirty();
    expect(dirty.some((entry) => entry.id === scroll.id &&
      entry.gui)).toBe(true);
    await ctx.client.run(
      'record("pos", game:GetService("Players").LocalPlayer.PlayerGui.Gui.Scroll.CanvasPosition.X, game:GetService("Players").LocalPlayer.PlayerGui.Gui.Scroll.CanvasPosition.Y)', 'gui-advanced');
    expect(records).toEqual([
      ['MouseEnter'], ['MouseButton1Down'], ['MouseButton1Up'],
      ['MouseButton1Click'], ['Activated'], ['MouseLeave'],
      ['canvas', 0, 120], ['pos', 0, 120],
    ]);
  });


  it('GuiObject InputBegan/Changed/Ended + MouseMoved (slice56)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local drag = Instance.new("Frame")
      drag.Name = "Drag"
      drag.Active = true
      drag.Parent = gui
      local idle = Instance.new("Frame")
      idle.Name = "Idle"
      idle.Parent = gui
      local button = Instance.new("TextButton")
      button.Name = "Btn"
      button.Parent = gui
      local function watch(obj, tag)
        obj.InputBegan:Connect(function(input)
          record(tag, "began", input.UserInputType.Name,
            input.UserInputState.Name, input.Position.X,
            input.Position.Y)
        end)
        obj.InputChanged:Connect(function(input)
          record(tag, "changed", input.UserInputType.Name,
            input.Delta.X, input.Delta.Y)
        end)
        obj.InputEnded:Connect(function(input)
          record(tag, "ended", input.UserInputState.Name)
        end)
        obj.MouseMoved:Connect(function(x, y)
          record(tag, "moved", x, y)
        end)
      end
      watch(drag, "drag")
      watch(idle, "idle")
      watch(button, "btn")
      button.MouseButton1Down:Connect(
        function() record("btn", "down") end)
    `, 'gui-advanced');
    const snapshot = await ctx.client.guiSnapshot();
    const drag = findNode(snapshot.screen, 'Drag')!;
    const idle = findNode(snapshot.screen, 'Idle')!;
    const button = findNode(snapshot.screen, 'Btn')!;
    // Frame Active: pola drag began -> changed -> ended.
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'down', 'MouseButton1', 10, 20)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'move', 'MouseButton1', 25, 14, 0, 15, -6))
      .toBe(true);
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'up', 'MouseButton1', 25, 14)).toBe(true);
    // Frame tidak Active: Input* diam, MouseMoved tetap.
    expect(await ctx.client.fireGuiPointer(
      idle.id, 'down', 'MouseButton1', 1, 2)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      idle.id, 'move', 'MouseButton1', 3, 4, 0, 2, 2))
      .toBe(true);
    expect(await ctx.client.fireGuiPointer(
      idle.id, 'up', 'MouseButton1', 3, 4)).toBe(true);
    // Tombol Active default: InputBegan sebelum Down,
    // cancel = InputEnded Cancel.
    expect(await ctx.client.fireGuiPointer(
      button.id, 'down', 'Touch', 7, 8)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      button.id, 'cancel', 'Touch', 7, 8)).toBe(true);
    expect(records).toEqual([
      ['drag', 'began', 'MouseButton1', 'Begin', 10, 20],
      ['drag', 'moved', 25, 14],
      ['drag', 'changed', 'MouseMovement', 15, -6],
      ['drag', 'ended', 'End'],
      ['idle', 'moved', 3, 4],
      ['btn', 'began', 'Touch', 'Begin', 7, 8],
      ['btn', 'down'],
      ['btn', 'ended', 'Cancel'],
    ]);
    // Ownership terminal (Dot PR128 P2): Active mati di
    // tengah drag tetap dapat InputEnded (up + cancel);
    // down saat inactive lalu aktif sebelum up tidak
    // menghasilkan End tanpa Begin.
    records.length = 0;
    await ctx.client.run(`
      local gui = game:GetService("Players").LocalPlayer
        .PlayerGui.Gui
      gui.Drag.InputBegan:Connect(function()
        gui.Drag.Active = false
      end)
    `, 'gui-advanced');
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'down', 'Touch', 10, 10, 11)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'up', 'Touch', 10, 10, 11)).toBe(true);
    await ctx.client.run(`
      local gui = game:GetService("Players").LocalPlayer
        .PlayerGui.Gui
      gui.Drag.Active = true
    `, 'gui-advanced');
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'down', 'Touch', 10, 10, 12)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'cancel', 'Touch', 10, 10, 12)).toBe(true);
    // Idle: down inactive, aktif sebelum up -> diam.
    expect(await ctx.client.fireGuiPointer(
      idle.id, 'down', 'Touch', 1, 1, 13)).toBe(true);
    await ctx.client.run(`
      local gui = game:GetService("Players").LocalPlayer
        .PlayerGui.Gui
      gui.Idle.Active = true
    `, 'gui-advanced');
    expect(await ctx.client.fireGuiPointer(
      idle.id, 'up', 'Touch', 1, 1, 13)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      idle.id, 'cancel', 'Touch', 1, 1, 13)).toBe(true);
    expect(records).toEqual([
      ['drag', 'began', 'Touch', 'Begin', 10, 10],
      ['drag', 'ended', 'End'],
      ['drag', 'began', 'Touch', 'Begin', 10, 10],
      ['drag', 'ended', 'Cancel'],
    ]);
  });

  it('MouseButton2 + MouseWheel GuiObject host (slice57)',
    async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local button = Instance.new("TextButton")
      button.Name = "Btn"
      button.Parent = gui
      local drag = Instance.new("Frame")
      drag.Name = "Drag"
      drag.Active = true
      drag.Parent = gui
      local UIS = game:GetService("UserInputService")
      UIS.InputBegan:Connect(function(input, processed)
        record("uis", "began", input.UserInputType.Name,
          processed)
      end)
      UIS.InputEnded:Connect(function(input, processed)
        record("uis", "ended", input.UserInputType.Name,
          input.UserInputState.Name, processed)
      end)
      UIS.InputChanged:Connect(function(input, processed)
        record("uis", "changed", input.UserInputType.Name,
          input.Position.Z, processed)
      end)
      local function watch(obj, tag)
        obj.InputBegan:Connect(function(input)
          record(tag, "began", input.UserInputType.Name)
        end)
        obj.InputEnded:Connect(function(input)
          record(tag, "ended", input.UserInputType.Name,
            input.UserInputState.Name)
        end)
        obj.InputChanged:Connect(function(input)
          record(tag, "changed", input.UserInputType.Name,
            input.Delta.Z, input.Position.Z)
        end)
        obj.MouseWheelForward:Connect(function(x, y)
          record(tag, "wheelF", x, y)
        end)
        obj.MouseWheelBackward:Connect(function(x, y)
          record(tag, "wheelB", x, y)
        end)
      end
      watch(button, "btn")
      watch(drag, "drag")
      button.MouseButton2Down:Connect(
        function() record("btn", "down2") end)
      button.MouseButton2Up:Connect(
        function() record("btn", "up2") end)
      button.MouseButton2Click:Connect(
        function() record("btn", "click2") end)
      button.MouseButton1Click:Connect(
        function() record("btn", "click1") end)
      button.Activated:Connect(
        function() record("btn", "activated") end)
    `, 'gui-advanced');
    const snapshot = await ctx.client.guiSnapshot();
    const button = findNode(snapshot.screen, 'Btn')!;
    const drag = findNode(snapshot.screen, 'Drag')!;
    // Klik kanan tombol: Down2/Up2/Click2, tanpa
    // Activated; UIS processed=true.
    expect(await ctx.client.fireGuiPointer(
      button.id, 'down', 'MouseButton2', 10, 10, 5)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      button.id, 'up', 'MouseButton2', 10, 10, 5)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      button.id, 'click', 'MouseButton2', 10, 10, 5))
      .toBe(true);
    // Chord kiri+kanan satu pointerId: terminal kanan
    // tidak mengakhiri ownership kiri.
    expect(await ctx.client.fireGuiPointer(
      button.id, 'down', 'MouseButton1', 10, 10, 5)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      button.id, 'down', 'MouseButton2', 10, 10, 5)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      button.id, 'up', 'MouseButton2', 10, 10, 5)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      button.id, 'up', 'MouseButton1', 10, 10, 5)).toBe(true);
    // Frame Active drag kanan + cancel.
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'down', 'MouseButton2', 3, 4, 6)).toBe(true);
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'cancel', 'MouseButton2', 3, 4, 6)).toBe(true);
    // Wheel: dy positif host = Forward; InputChanged
    // gate Active (tombol+drag), UIS processed.
    expect(await ctx.client.fireGuiPointer(
      button.id, 'wheel', 'MouseWheel', 10, 10, 0, 0, 1.2))
      .toBe(true);
    expect(await ctx.client.fireGuiPointer(
      drag.id, 'wheel', 'MouseWheel', 3, 4, 0, 0, -0.5))
      .toBe(true);
    expect(await ctx.client.fireGuiPointer(
      button.id, 'wheel', 'MouseWheel', 10, 10, 0, 0, 0))
      .toBe(false);
    expect(records).toEqual([
      ['btn', 'began', 'MouseButton2'],
      ['btn', 'down2'],
      ['uis', 'began', 'MouseButton2', true],
      ['btn', 'up2'],
      ['btn', 'ended', 'MouseButton2', 'End'],
      ['uis', 'ended', 'MouseButton2', 'End', true],
      ['btn', 'click2'],
      ['btn', 'began', 'MouseButton1'],
      ['uis', 'began', 'MouseButton1', true],
      ['btn', 'began', 'MouseButton2'],
      ['btn', 'down2'],
      ['uis', 'began', 'MouseButton2', true],
      ['btn', 'up2'],
      ['btn', 'ended', 'MouseButton2', 'End'],
      ['uis', 'ended', 'MouseButton2', 'End', true],
      ['btn', 'ended', 'MouseButton1', 'End'],
      ['uis', 'ended', 'MouseButton1', 'End', true],
      ['drag', 'began', 'MouseButton2'],
      ['uis', 'began', 'MouseButton2', true],
      ['drag', 'ended', 'MouseButton2', 'Cancel'],
      ['uis', 'ended', 'MouseButton2', 'Cancel', true],
      ['btn', 'wheelF', 10, 10],
      ['btn', 'changed', 'MouseWheel', 1.2, 1.2],
      ['uis', 'changed', 'MouseWheel', 1.2, true],
      ['drag', 'wheelB', 3, 4],
      ['drag', 'changed', 'MouseWheel', -0.5, -0.5],
      ['uis', 'changed', 'MouseWheel', -0.5, true],
    ]);
  });

  it('GuiObject TouchTap host (slice58)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local button = Instance.new("TextButton")
      button.Name = "Btn"
      button.Parent = gui
      local drag = Instance.new("Frame")
      drag.Name = "Drag"
      drag.Active = true
      drag.Parent = gui
      local idle = Instance.new("Frame")
      idle.Name = "Idle"
      idle.Parent = gui
      local label = Instance.new("TextLabel")
      label.Name = "Label"
      label.Parent = gui
      local function watch(obj, tag)
        obj.TouchTap:Connect(function(positions)
          record(tag, "tap", #positions, positions[1].X,
            positions[1].Y)
        end)
      end
      watch(button, "btn")
      watch(drag, "drag")
      watch(idle, "idle")
      watch(label, "label")
      button.InputEnded:Connect(function()
        record("btn", "ended")
      end)
      game:GetService("UserInputService").TouchLongPress
        :Connect(function(positions, state, processed)
          record("uis", "long", state.Name, processed)
        end)
      button.Activated:Connect(function()
        record("btn", "activated")
      end)
      -- TouchTap hanya GuiObject + UIS; TouchTapInWorld
      -- tetap UIS saja.
      local partOk = pcall(function()
        Instance.new("Part").TouchTap:Connect(function() end)
      end)
      record("part", partOk)
      local inWorldOk = pcall(function()
        drag.TouchTapInWorld:Connect(function() end)
      end)
      record("frameInWorld", inWorldOk)
    `, 'gui-advanced');
    const snapshot = await ctx.client.guiSnapshot();
    const button = findNode(snapshot.screen, 'Btn')!;
    const drag = findNode(snapshot.screen, 'Drag')!;
    const idle = findNode(snapshot.screen, 'Idle')!;
    const label = findNode(snapshot.screen, 'Label')!;
    const fire = (
      id: string,
      phase: 'down' | 'move' | 'up' | 'click' | 'cancel' | 'tap'
        | 'tapEnd',
      type: string, x: number, y: number, pid: number,
    ) => ctx.client.fireGuiPointer(id, phase, type, x, y, pid);
    // Tap tombol: urutan lokal InputEnded -> Activated
    // -> TouchTap({Vector2 posisi up}).
    expect(await fire(button.id, 'down', 'Touch', 10, 10, 1))
      .toBe(true);
    expect(await fire(button.id, 'up', 'Touch', 12, 11, 1))
      .toBe(true);
    expect(await fire(button.id, 'click', 'Touch', 12, 11, 1))
      .toBe(true);
    expect(await fire(button.id, 'tap', 'Touch', 12, 11, 1))
      .toBe(true);
    // Fase tap kedua pointer sama: ownership terkonsumsi.
    expect(await fire(button.id, 'tap', 'Touch', 12, 11, 1))
      .toBe(true);
    // Frame Active tap; Frame idle + TextLabel (Active
    // false) diam walau TouchTap connectable.
    await fire(drag.id, 'down', 'Touch', 20, 20, 2);
    await fire(drag.id, 'up', 'Touch', 20, 20, 2);
    await fire(drag.id, 'tap', 'Touch', 20, 20, 2);
    await fire(idle.id, 'down', 'Touch', 5, 5, 3);
    await fire(idle.id, 'up', 'Touch', 5, 5, 3);
    await fire(idle.id, 'tap', 'Touch', 5, 5, 3);
    await fire(label.id, 'down', 'Touch', 5, 5, 3);
    await fire(label.id, 'up', 'Touch', 5, 5, 3);
    await fire(label.id, 'tap', 'Touch', 5, 5, 3);
    // Mouse tidak TouchTap: fase tap mouse ditolak,
    // tap Touch sesudah down/up mouse tidak punya
    // ownership.
    await fire(button.id, 'down', 'MouseButton1', 10, 10, 4);
    await fire(button.id, 'up', 'MouseButton1', 10, 10, 4);
    expect(await fire(
      button.id, 'tap', 'MouseButton1', 10, 10, 4)).toBe(false);
    await fire(button.id, 'tap', 'Touch', 10, 10, 4);
    // Cancel membatalkan; swipe jauh lalu kembali bukan
    // tap (maxDist move tercatat Luau).
    await fire(button.id, 'down', 'Touch', 10, 10, 5);
    await fire(button.id, 'cancel', 'Touch', 10, 10, 5);
    await fire(button.id, 'tap', 'Touch', 10, 10, 5);
    await fire(drag.id, 'down', 'Touch', 0, 0, 6);
    await fire(drag.id, 'move', 'Touch', 50, 0, 6);
    await fire(drag.id, 'move', 'Touch', 0, 0, 6);
    await fire(drag.id, 'up', 'Touch', 0, 0, 6);
    await fire(drag.id, 'tap', 'Touch', 0, 0, 6);
    // Tap tanpa down diam. Multi-touch: tiap pointer
    // tap sendiri di objeknya.
    await fire(drag.id, 'tap', 'Touch', 1, 1, 99);
    await fire(button.id, 'down', 'Touch', 30, 30, 7);
    await fire(drag.id, 'down', 'Touch', 40, 40, 8);
    await fire(button.id, 'up', 'Touch', 30, 30, 7);
    await fire(button.id, 'tap', 'Touch', 30, 30, 7);
    await fire(drag.id, 'up', 'Touch', 40, 40, 8);
    await fire(drag.id, 'tap', 'Touch', 40, 40, 8);
    // Ownership basi: gesture berakhir tanpa fase tap
    // (long-press host), lalu Active mati dan pointer
    // sama down/up/tap — tidak fire dari sisa lama.
    await fire(drag.id, 'down', 'Touch', 40, 40, 8);
    await fire(drag.id, 'up', 'Touch', 40, 40, 8);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Drag.Active = false', 'gui-advanced');
    await fire(drag.id, 'down', 'Touch', 40, 40, 8);
    await fire(drag.id, 'up', 'Touch', 40, 40, 8);
    await fire(drag.id, 'tap', 'Touch', 40, 40, 8);
    // Dot PR130 P3: up non-tap (long-press/swipe host
    // mengirim tapEnd, bukan tap) membersihkan record
    // ownership; fase tap menyusul diam walau jarak
    // gesture kecil. ID berbeda tiap gesture (browser
    // memberi ID baru) tidak menumpuk record: tap
    // berikutnya ID baru tetap fire normal.
    for (const pid of [11, 12, 13]) {
      await fire(button.id, 'down', 'Touch', 10, 10, pid);
      await fire(button.id, 'up', 'Touch', 10, 10, pid);
      expect(await fire(button.id, 'tapEnd', 'Touch', 10, 10, pid))
        .toBe(true);
      await fire(button.id, 'tap', 'Touch', 10, 10, pid);
    }
    expect(await fire(
      button.id, 'tapEnd', 'MouseButton1', 10, 10, 14)).toBe(false);
    await fire(button.id, 'down', 'Touch', 10, 10, 15);
    await fire(button.id, 'up', 'Touch', 10, 10, 15);
    await fire(button.id, 'tap', 'Touch', 10, 10, 15);
    // Sibling slice59: long-press di tombol GUI =
    // TouchLongPress UIS processed=true Begin/End,
    // tanpa TouchTap GuiObject (up non-tap tapEnd).
    await fire(button.id, 'down', 'Touch', 10, 10, 16);
    await ctx.step(0.6);
    await fire(button.id, 'up', 'Touch', 10, 10, 16);
    await fire(button.id, 'tapEnd', 'Touch', 10, 10, 16);
    await fire(button.id, 'tap', 'Touch', 10, 10, 16);
    // Dot PR131 P3: callback Activated menyembunyikan
    // panel (ScreenGui Enabled=false) sebelum tapEnd;
    // cleanup record tetap jalan (tapEnd true), fase
    // tap sesudah panel tampil lagi diam.
    await ctx.client.run(`
      local gui = game:GetService("Players").LocalPlayer
        .PlayerGui.Gui
      gui.Btn.Activated:Connect(function()
        record("btn", "hide-panel")
        gui.Enabled = false
      end)
    `, 'gui-advanced');
    await fire(button.id, 'down', 'Touch', 10, 10, 17);
    await fire(button.id, 'up', 'Touch', 10, 10, 17);
    await fire(button.id, 'click', 'Touch', 10, 10, 17);
    expect(await fire(button.id, 'tapEnd', 'Touch', 10, 10, 17))
      .toBe(true);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Enabled = true', 'gui-advanced');
    await fire(button.id, 'tap', 'Touch', 10, 10, 17);
    // Dot PR131 P2 sibling GuiObject: tepat 0,5 dtk
    // virtual LongPress Begin; fase tap DomHud batas
    // yang sama tidak fire TouchTap GuiObject.
    await fire(button.id, 'down', 'Touch', 10, 10, 18);
    await ctx.step(0.5);
    await fire(button.id, 'up', 'Touch', 10, 10, 18);
    await fire(button.id, 'tap', 'Touch', 10, 10, 18);
    expect(records).toEqual([
      ['part', false],
      ['frameInWorld', false],
      ['btn', 'ended'],
      ['btn', 'activated'],
      ['btn', 'tap', 1, 12, 11],
      ['drag', 'tap', 1, 20, 20],
      // InputEnded tombol: mouse up, cancel, multi up.
      ['btn', 'ended'],
      ['btn', 'ended'],
      ['btn', 'ended'],
      ['btn', 'tap', 1, 30, 30],
      ['drag', 'tap', 1, 40, 40],
      // P3: tiga up non-tap ID 11-13 + tap ID 15.
      ['btn', 'ended'], ['btn', 'ended'], ['btn', 'ended'],
      ['btn', 'ended'], ['btn', 'tap', 1, 10, 10],
      ['uis', 'long', 'Begin', true],
      ['btn', 'ended'], ['uis', 'long', 'End', true],
      // P3 hide-panel: ended, activated, hide; tapEnd
      // cleanup diam, tap menyusul diam.
      ['btn', 'ended'], ['btn', 'activated'],
      ['btn', 'hide-panel'],
      // P2 tepat 0,5: LongPress saja, tanpa btn tap.
      ['uis', 'long', 'Begin', true],
      ['btn', 'ended'], ['uis', 'long', 'End', true],
    ]);
  });

  it('GuiObject TouchSwipe + destroy purge owners (slice60)',
    async () => {
      const records: unknown[][] = [];
      const ctx = await contexts(records);
      await ctx.client.run(`
        local gui = Instance.new("ScreenGui")
        gui.Name = "Gui"
        gui.Parent = game:GetService("Players")
          .LocalPlayer.PlayerGui
        local function makeButton(name)
          local button = Instance.new("TextButton")
          button.Name = name
          button.Parent = gui
          button.TouchSwipe:Connect(function(dir, touches)
            record(name, "swipe", dir.Name, touches)
          end)
          button.TouchTap:Connect(function()
            record(name, "tap")
          end)
          button.InputEnded:Connect(function(input)
            record(name, "ended", input.UserInputState.Name)
          end)
          button.Activated:Connect(function()
            record(name, "activated")
          end)
          return button
        end
        makeButton("Btn")
        makeButton("Other")
        local idle = Instance.new("Frame")
        idle.Name = "Idle"
        idle.Parent = gui
        idle.TouchSwipe:Connect(function(dir)
          record("idle", "swipe", dir.Name)
        end)
      `, 'gui-advanced');
      const snapshot = await ctx.client.guiSnapshot();
      const button = findNode(snapshot.screen, 'Btn')!;
      const other = findNode(snapshot.screen, 'Other')!;
      const idle = findNode(snapshot.screen, 'Idle')!;
      const fire = (
        id: string,
        phase: 'down' | 'move' | 'up' | 'click' | 'cancel'
          | 'tap' | 'tapEnd' | 'swipe',
        type: string, x: number, y: number, pid: number,
      ) => ctx.client.fireGuiPointer(id, phase, type, x, y, pid);
      // Swipe tombol: InputEnded lalu TouchSwipe, tanpa
      // Activated/TouchTap; fase swipe kedua diam
      // (ownership terkonsumsi).
      await fire(button.id, 'down', 'Touch', 10, 10, 1);
      await fire(button.id, 'up', 'Touch', 70, 14, 1);
      expect(await fire(button.id, 'swipe', 'Touch', 70, 14, 1))
        .toBe(true);
      await fire(button.id, 'swipe', 'Touch', 70, 14, 1);
      // Di bawah ambang 48px + Frame idle (Active false)
      // + mouse: diam.
      await fire(button.id, 'down', 'Touch', 10, 10, 2);
      await fire(button.id, 'up', 'Touch', 57, 10, 2);
      await fire(button.id, 'swipe', 'Touch', 57, 10, 2);
      await fire(idle.id, 'down', 'Touch', 0, 0, 3);
      await fire(idle.id, 'up', 'Touch', 80, 0, 3);
      await fire(idle.id, 'swipe', 'Touch', 80, 0, 3);
      expect(await fire(
        button.id, 'swipe', 'MouseButton1', 90, 10, 4))
        .toBe(false);
      // Dot PR131 P3: Destroy di tengah gesture
      // mem-purge ownership TouchTap/InputBegan record
      // itu saja. Down dua tombol pointer sama, Btn
      // di-Destroy sesudah up (owner ended), fase
      // tap/swipe id lama ditolak, Other tetap tap.
      await fire(button.id, 'down', 'Touch', 10, 10, 5);
      await fire(other.id, 'down', 'Touch', 10, 10, 5);
      await fire(button.id, 'up', 'Touch', 10, 10, 5);
      await fire(other.id, 'up', 'Touch', 10, 10, 5);
      await ctx.client.run(
        'game:GetService("Players").LocalPlayer.PlayerGui'
        + '.Gui.Btn:Destroy()', 'gui-advanced');
      expect(await fire(button.id, 'tap', 'Touch', 10, 10, 5))
        .toBe(false);
      expect(await fire(button.id, 'swipe', 'Touch', 90, 10, 5))
        .toBe(false);
      await fire(other.id, 'tap', 'Touch', 10, 10, 5);
      // Recreate tombol nama sama: tap pointer sama
      // fire normal dari ownership gesture barunya,
      // bukan sisa gesture sebelum Destroy.
      await ctx.client.run(`
        local gui = game:GetService("Players")
          .LocalPlayer.PlayerGui.Gui
        local button = Instance.new("TextButton")
        button.Name = "Btn"
        button.Parent = gui
        button.TouchTap:Connect(function()
          record("btn2", "tap")
        end)
        button.TouchSwipe:Connect(function(dir)
          record("btn2", "swipe", dir.Name)
        end)
      `, 'gui-advanced');
      const snapshot2 = await ctx.client.guiSnapshot();
      const button2 = findNode(snapshot2.screen, 'Btn')!;
      expect(button2.id).not.toBe(button.id);
      await fire(button2.id, 'tap', 'Touch', 10, 10, 5);
      await fire(button2.id, 'down', 'Touch', 10, 10, 5);
      await fire(button2.id, 'up', 'Touch', 12, 10, 5);
      await fire(button2.id, 'tap', 'Touch', 12, 10, 5);
      expect(records).toEqual([
        ['Btn', 'ended', 'End'],
        ['Btn', 'swipe', 'Right', 1],
        ['Btn', 'ended', 'End'],
        ['Btn', 'ended', 'End'],
        ['Other', 'ended', 'End'],
        ['Other', 'tap'],
        ['btn2', 'tap'],
      ]);
    });

  it('GuiObject TouchLongPress host (slice63)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local function make(className, name, active)
        local obj = Instance.new(className)
        obj.Name = name
        if active ~= nil then obj.Active = active end
        obj.Parent = gui
        obj.TouchLongPress:Connect(function(positions, state, ...)
          record(name, "long", #positions, positions[1].X,
            positions[1].Y, state.Name, select("#", ...))
        end)
        return obj
      end
      local button = make("TextButton", "Btn")
      make("Frame", "Drag", true)
      make("Frame", "Idle")
      make("TextButton", "Other")
      button.InputEnded:Connect(function()
        record("Btn", "ended")
      end)
      button.Activated:Connect(function()
        record("Btn", "activated")
      end)
      button.TouchTap:Connect(function()
        record("Btn", "tap")
      end)
      game:GetService("UserInputService").TouchLongPress
        :Connect(function(positions, state, processed)
          record("uis", "long", state.Name, processed)
        end)
    `, 'gui-advanced');
    const snapshot = await ctx.client.guiSnapshot();
    const button = findNode(snapshot.screen, 'Btn')!;
    const drag = findNode(snapshot.screen, 'Drag')!;
    const idle = findNode(snapshot.screen, 'Idle')!;
    const other = findNode(snapshot.screen, 'Other')!;
    const fire = (
      id: string,
      phase: 'down' | 'move' | 'up' | 'click' | 'cancel'
        | 'tap' | 'tapEnd',
      x: number, y: number, pid: number,
    ) => ctx.client.fireGuiPointer(id, phase, 'Touch', x, y, pid);
    // Tombol: gerak kecil memperbarui posisi Begin,
    // Begin tepat sekali (step berikut diam), lepas =
    // End sesudah InputEnded, tanpa TouchTap; argumen
    // GuiObject tanpa gameProcessed (extra = 0).
    await fire(button.id, 'down', 10, 10, 1);
    await fire(button.id, 'move', 14, 12, 1);
    await ctx.step(0.6);
    await ctx.step(0.5);
    await fire(button.id, 'up', 15, 13, 1);
    await fire(button.id, 'click', 15, 13, 1);
    await fire(button.id, 'tapEnd', 15, 13, 1);
    await fire(button.id, 'tap', 15, 13, 1);
    // Frame Active tepat 0,5 dtk: Begin; cancel host =
    // Cancel tepat sekali, fase tap sesudahnya diam.
    await fire(drag.id, 'down', 20, 20, 2);
    await ctx.step(0.5);
    await fire(drag.id, 'cancel', 20, 20, 2);
    await fire(drag.id, 'tap', 20, 20, 2);
    // Frame idle (Active false): UIS saja, GuiObject
    // diam walau connectable.
    await fire(idle.id, 'down', 5, 5, 3);
    await ctx.step(0.6);
    await fire(idle.id, 'up', 5, 5, 3);
    // Seret >12px sebelum ambang: tidak Begin sama
    // sekali (move GUI memperbarui moved held).
    await fire(button.id, 'down', 10, 10, 4);
    await fire(button.id, 'move', 30, 10, 4);
    await ctx.step(0.6);
    await fire(button.id, 'up', 30, 10, 4);
    await fire(button.id, 'tapEnd', 30, 10, 4);
    // Seret >12px sesudah Begin: Cancel UIS + GuiObject
    // tepat sekali; move/up berikutnya tanpa End.
    await fire(button.id, 'down', 10, 10, 5);
    await ctx.step(0.6);
    await fire(button.id, 'move', 40, 10, 5);
    await fire(button.id, 'move', 50, 10, 5);
    await fire(button.id, 'up', 50, 10, 5);
    await fire(button.id, 'tapEnd', 50, 10, 5);
    // Multi-touch dua tombol: Begin/End tiap elemen
    // mengikuti pointer-nya, urutan down.
    await fire(button.id, 'down', 10, 10, 6);
    await fire(other.id, 'down', 60, 10, 7);
    await ctx.step(0.6);
    await fire(button.id, 'up', 10, 10, 6);
    await fire(other.id, 'up', 60, 10, 7);
    // Destroy sesudah Begin: ownership ter-purge,
    // terminal UIS Cancel tetap, GuiObject diam.
    await fire(other.id, 'down', 60, 10, 8);
    await ctx.step(0.6);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Other:Destroy()', 'gui-advanced');
    await ctx.client.fireUserInput({
      phase: 'InputCancelled', key: '', type: 'Touch',
      x: 60, y: 10, touchId: `gui:${other.id}:8`,
    });
    // GUI disembunyikan di tengah tahan: move pemilik
    // tetap masuk, seret membatalkan Begin.
    await fire(button.id, 'down', 10, 10, 10);
    await ctx.step(0.6);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Enabled = false', 'gui-advanced');
    expect(await fire(button.id, 'move', 40, 10, 10))
      .toBe(true);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Enabled = true', 'gui-advanced');
    await fire(button.id, 'up', 40, 10, 10);
    await fire(button.id, 'tapEnd', 40, 10, 10);
    // Active mati sesudah down: ownership down tetap
    // pemilik Begin/End.
    await fire(button.id, 'down', 10, 10, 11);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Btn.Active = false', 'gui-advanced');
    await ctx.step(0.6);
    await fire(button.id, 'up', 10, 10, 11);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Btn.Active = true', 'gui-advanced');
    // Destroy sebelum Begin: UIS Begin/Cancel saja.
    await fire(drag.id, 'down', 20, 20, 9);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Drag:Destroy()', 'gui-advanced');
    await ctx.step(0.6);
    await ctx.client.fireUserInput({
      phase: 'InputCancelled', key: '', type: 'Touch',
      x: 20, y: 20, touchId: `gui:${drag.id}:9`,
    });
    // Tombol sentuh ContextActionService: Begin/End
    // UIS + GuiObject berpasangan (processed=true),
    // unbind di tengah tahan = Cancel berpasangan.
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:BindAction("JumpBtn", function(_, state)
        record("cas-action", state.Name)
        return Enum.ContextActionResult.Sink
      end, true, Enum.KeyCode.Space)
      local function find(obj)
        if obj.Name == "JumpBtn" then return obj end
        for _, child in obj:GetChildren() do
          local found = find(child)
          if found then return found end
        end
        return nil
      end
      local btn = find(game:GetService("Players")
        .LocalPlayer.PlayerGui)
      btn.TouchLongPress:Connect(function(positions, state)
        record("cas", "long", state.Name)
      end)
    `, 'gui-advanced');
    const snapshot2 = await ctx.client.guiSnapshot();
    const casButton = findNode(snapshot2.screen, 'JumpBtn')!;
    await fire(casButton.id, 'down', 80, 80, 20);
    await ctx.step(0.6);
    await fire(casButton.id, 'up', 80, 80, 20);
    await fire(casButton.id, 'tapEnd', 80, 80, 20);
    await fire(casButton.id, 'down', 80, 80, 21);
    await ctx.step(0.6);
    await ctx.client.run(
      'game:GetService("ContextActionService")'
      + ':UnbindAction("JumpBtn")', 'gui-advanced');
    expect(await fire(casButton.id, 'up', 80, 80, 21))
      .toBe(false);
    // Regresi Dot PR136 P2: callback UIS Begin
    // meng-unbind tombol CAS sebelum Begin GuiObject
    // terbit (urutan UIS dulu) — terminal Cancel
    // GuiObject tidak boleh fire tanpa Begin-nya;
    // UIS tetap Begin+Cancel berpasangan. Gesture
    // berikutnya normal lagi (flag tidak basi).
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local function bind()
        CAS:BindAction("JumpBtn", function(_, state)
          record("cas-action", state.Name)
          return Enum.ContextActionResult.Sink
        end, true, Enum.KeyCode.Space)
      end
      bind()
      local function findBtn(obj)
        if obj.Name == "JumpBtn" then return obj end
        for _, child in obj:GetChildren() do
          local found = findBtn(child)
          if found then return found end
        end
        return nil
      end
      findBtn(game:GetService("Players").LocalPlayer
        .PlayerGui).TouchLongPress:Connect(
        function(positions, state)
          record("cas", "long", state.Name)
        end)
      local unbindOnce = true
      game:GetService("UserInputService").TouchLongPress
        :Connect(function(_, state)
          if unbindOnce and state.Name == "Begin" then
            unbindOnce = false
            CAS:UnbindAction("JumpBtn")
          end
        end)
    `, 'gui-advanced');
    const casButton2 = findNode(
      (await ctx.client.guiSnapshot()).screen, 'JumpBtn')!;
    await fire(casButton2.id, 'down', 80, 80, 22);
    await ctx.step(0.6);
    await fire(casButton2.id, 'tapEnd', 80, 80, 22);
    await ctx.client.run(`
      game:GetService("ContextActionService")
        :BindAction("JumpBtn", function(_, state)
          record("cas-action", state.Name)
          return Enum.ContextActionResult.Sink
        end, true, Enum.KeyCode.Space)
      local function findBtn(obj)
        if obj.Name == "JumpBtn" then return obj end
        for _, child in obj:GetChildren() do
          local found = findBtn(child)
          if found then return found end
        end
        return nil
      end
      findBtn(game:GetService("Players").LocalPlayer
        .PlayerGui).TouchLongPress:Connect(
        function(positions, state)
          record("cas", "long", state.Name)
        end)
    `, 'gui-advanced');
    const casButton3 = findNode(
      (await ctx.client.guiSnapshot()).screen, 'JumpBtn')!;
    await fire(casButton3.id, 'down', 80, 80, 23);
    await ctx.step(0.6);
    await fire(casButton3.id, 'up', 80, 80, 23);
    await fire(casButton3.id, 'tapEnd', 80, 80, 23);
    expect(records).toEqual([
      ['uis', 'long', 'Begin', true],
      ['Btn', 'long', 1, 14, 12, 'Begin', 0],
      ['Btn', 'ended'],
      ['uis', 'long', 'End', true],
      ['Btn', 'long', 1, 15, 13, 'End', 0],
      ['Btn', 'activated'],
      ['uis', 'long', 'Begin', true],
      ['Drag', 'long', 1, 20, 20, 'Begin', 0],
      ['uis', 'long', 'Cancel', true],
      ['Drag', 'long', 1, 20, 20, 'Cancel', 0],
      // Idle: UIS saja.
      ['uis', 'long', 'Begin', true],
      ['uis', 'long', 'End', true],
      // Seret sebelum ambang: hanya InputEnded up.
      ['Btn', 'ended'],
      ['uis', 'long', 'Begin', true],
      ['Btn', 'long', 1, 10, 10, 'Begin', 0],
      ['uis', 'long', 'Cancel', true],
      ['Btn', 'long', 1, 40, 10, 'Cancel', 0],
      ['Btn', 'ended'],
      // Multi-touch urutan down.
      ['uis', 'long', 'Begin', true],
      ['Btn', 'long', 1, 10, 10, 'Begin', 0],
      ['uis', 'long', 'Begin', true],
      ['Other', 'long', 1, 60, 10, 'Begin', 0],
      ['Btn', 'ended'],
      ['uis', 'long', 'End', true],
      ['Btn', 'long', 1, 10, 10, 'End', 0],
      ['uis', 'long', 'End', true],
      ['Other', 'long', 1, 60, 10, 'End', 0],
      // Destroy sesudah Begin: GuiObject terminal diam.
      ['uis', 'long', 'Begin', true],
      ['Other', 'long', 1, 60, 10, 'Begin', 0],
      ['uis', 'long', 'Cancel', true],
      // Sembunyi di tengah tahan + seret: Cancel dua-duanya.
      ['uis', 'long', 'Begin', true],
      ['Btn', 'long', 1, 10, 10, 'Begin', 0],
      ['uis', 'long', 'Cancel', true],
      ['Btn', 'long', 1, 40, 10, 'Cancel', 0],
      ['Btn', 'ended'],
      // Active mati sesudah down: tetap Begin/End.
      ['uis', 'long', 'Begin', true],
      ['Btn', 'long', 1, 10, 10, 'Begin', 0],
      ['Btn', 'ended'],
      ['uis', 'long', 'End', true],
      ['Btn', 'long', 1, 10, 10, 'End', 0],
      // Destroy sebelum Begin: UIS saja.
      ['uis', 'long', 'Begin', true],
      ['uis', 'long', 'Cancel', true],
      // Tombol CAS: Begin/End + unbind Cancel berpasangan.
      ['cas-action', 'Begin'],
      ['uis', 'long', 'Begin', true],
      ['cas', 'long', 'Begin'],
      ['cas-action', 'End'],
      ['uis', 'long', 'End', true],
      ['cas', 'long', 'End'],
      ['cas-action', 'Begin'],
      ['uis', 'long', 'Begin', true],
      ['cas', 'long', 'Begin'],
      ['cas-action', 'Cancel'],
      ['uis', 'long', 'Cancel', true],
      ['cas', 'long', 'Cancel'],
      // Unbind di callback UIS Begin: tanpa fase
      // GuiObject sama sekali (Begin belum terbit).
      ['cas-action', 'Begin'],
      ['uis', 'long', 'Begin', true],
      ['cas-action', 'Cancel'],
      ['uis', 'long', 'Cancel', true],
      // Gesture berikut normal: Begin/End berpasangan.
      ['cas-action', 'Begin'],
      ['uis', 'long', 'Begin', true],
      ['cas', 'long', 'Begin'],
      ['cas-action', 'End'],
      ['uis', 'long', 'End', true],
      ['cas', 'long', 'End'],
    ]);
  });

  it('GuiObject TouchPinch host (slice64)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local function make(className, name, active)
        local obj = Instance.new(className)
        obj.Name = name
        if active ~= nil then obj.Active = active end
        obj.Parent = gui
        obj.TouchPinch:Connect(function(pos, scale, vel,
            state, ...)
          record(name, "pinch", #pos, pos[1].X, pos[1].Y,
            pos[2].X, pos[2].Y,
            math.floor(scale * 1000 + 0.5) / 1000,
            math.floor(vel * 1000 + 0.5) / 1000,
            state.Name, select("#", ...))
        end)
        obj.TouchRotate:Connect(function(pos, rotation,
            vel, state, ...)
          record(name, "rotate", #pos, pos[1].X, pos[1].Y,
            pos[2].X, pos[2].Y,
            math.floor(rotation * 1000 + 0.5) / 1000,
            math.floor(vel * 1000 + 0.5) / 1000,
            state.Name, select("#", ...))
        end)
        obj.TouchSwipe:Connect(function(dir, n)
          record(name, "swipe", dir.Name, n)
        end)
        obj.TouchTap:Connect(function()
          record(name, "tap")
        end)
        obj.TouchLongPress:Connect(function(pos, state)
          record(name, "long", state.Name)
        end)
        return obj
      end
      make("TextButton", "Btn")
      make("Frame", "Drag", true)
      make("Frame", "Idle")
      make("TextButton", "Other")
      local UIS = game:GetService("UserInputService")
      UIS.TouchPinch:Connect(function(pos, scale, vel,
          state, processed)
        record("uis", "pinch",
          math.floor(scale * 1000 + 0.5) / 1000,
          math.floor(vel * 1000 + 0.5) / 1000,
          state.Name, processed)
        if state.Name == "Begin"
          and UIS:GetAttribute("PinchUnbindOnce") then
          UIS:SetAttribute("PinchUnbindOnce", false)
          game:GetService("ContextActionService")
            :UnbindAction("JumpBtn")
        end
      end)
      UIS.TouchRotate:Connect(function(pos, rotation,
          vel, state, processed)
        record("uis", "rotate",
          math.floor(rotation * 1000 + 0.5) / 1000,
          state.Name, processed)
        if state.Name == "Begin"
          and UIS:GetAttribute("RotateUnbindOnce") then
          UIS:SetAttribute("RotateUnbindOnce", false)
          game:GetService("ContextActionService")
            :UnbindAction("JumpBtn")
        end
      end)
      UIS.TouchSwipe:Connect(function(dir, n, processed)
        record("uis", "swipe", dir.Name, n, processed)
      end)
      UIS.TouchTap:Connect(function(pos, processed)
        record("uis", "tap", processed)
      end)
      UIS.TouchLongPress:Connect(function(pos, state,
          processed)
        record("uis", "long", state.Name, processed)
      end)
    `, 'gui-advanced');
    const snapshot = await ctx.client.guiSnapshot();
    const button = findNode(snapshot.screen, 'Btn')!;
    const drag = findNode(snapshot.screen, 'Drag')!;
    const idle = findNode(snapshot.screen, 'Idle')!;
    const other = findNode(snapshot.screen, 'Other')!;
    const fire = (
      id: string,
      phase: 'down' | 'move' | 'up' | 'cancel'
        | 'tap' | 'tapEnd' | 'swipe',
      x: number, y: number, pid: number,
    ) => ctx.client.fireGuiPointer(id, phase, 'Touch', x, y, pid);
    // Dua jari di elemen sama: Begin saat keduanya
    // bergerak >12px dan jarak berubah >12px (jarak
    // awal 100 -> 180, scale 1,8), urutan UIS lalu
    // GuiObject, argumen GuiObject tanpa processed
    // (extra = 0), posisi urutan down. Active mati
    // sesudah down: ownership tetap, Change scale 2
    // velocity 2/dtk; move scale sama diam. End tepat
    // sekali; peserta tidak TouchTap/TouchSwipe
    // GuiObject walau fase swipe/tap host dikirim.
    await fire(button.id, 'down', 100, 100, 1);
    await fire(button.id, 'down', 200, 100, 2);
    await fire(button.id, 'move', 60, 100, 1);
    await fire(button.id, 'move', 240, 100, 2);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Btn.Active = false', 'gui-advanced');
    await ctx.step(0.1);
    await fire(button.id, 'move', 260, 100, 2);
    await fire(button.id, 'move', 260, 100, 2);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Btn.Active = true', 'gui-advanced');
    await fire(button.id, 'up', 60, 100, 1);
    await fire(button.id, 'up', 260, 100, 2);
    await fire(button.id, 'swipe', 260, 100, 2);
    await fire(button.id, 'tap', 60, 100, 1);
    // Satu jari di elemen lain: UIS saja, kedua elemen
    // diam; peserta tetap tidak TouchSwipe GuiObject.
    await fire(button.id, 'down', 100, 200, 3);
    await fire(other.id, 'down', 200, 200, 4);
    await fire(button.id, 'move', 50, 200, 3);
    await fire(other.id, 'move', 250, 200, 4);
    await fire(button.id, 'up', 50, 200, 3);
    await fire(other.id, 'up', 250, 200, 4);
    await fire(button.id, 'swipe', 50, 200, 3);
    await fire(other.id, 'swipe', 250, 200, 4);
    // Frame idle (Active false) kedua jari: UIS saja.
    await fire(idle.id, 'down', 100, 300, 5);
    await fire(idle.id, 'down', 200, 300, 6);
    await fire(idle.id, 'move', 50, 300, 5);
    await fire(idle.id, 'move', 250, 300, 6);
    await fire(idle.id, 'up', 50, 300, 5);
    await fire(idle.id, 'up', 250, 300, 6);
    // Frame Active kedua jari: Begin/End GuiObject.
    await fire(drag.id, 'down', 100, 400, 7);
    await fire(drag.id, 'down', 200, 400, 8);
    await fire(drag.id, 'move', 50, 400, 7);
    await fire(drag.id, 'move', 250, 400, 8);
    await fire(drag.id, 'up', 50, 400, 7);
    await fire(drag.id, 'up', 250, 400, 8);
    await fire(drag.id, 'tapEnd', 50, 400, 7);
    await fire(drag.id, 'tapEnd', 250, 400, 8);
    // Satu peserta sudah Begin TouchLongPress:
    // pasangan tidak diklasifikasikan pinch (kontrak
    // Dot PR133), terminal LongPress tepat sekali.
    await fire(button.id, 'down', 100, 500, 9);
    await ctx.step(0.5);
    await fire(button.id, 'down', 200, 500, 10);
    await fire(button.id, 'move', 50, 500, 9);
    await fire(button.id, 'move', 250, 500, 10);
    await ctx.step(0.6);
    await fire(button.id, 'up', 50, 500, 9);
    await fire(button.id, 'up', 250, 500, 10);
    await fire(button.id, 'tapEnd', 50, 500, 9);
    await fire(button.id, 'tapEnd', 250, 500, 10);
    // Destroy sesudah Begin: fase GuiObject ter-purge,
    // terminal UIS End tetap tepat sekali.
    await fire(other.id, 'down', 100, 600, 11);
    await fire(other.id, 'down', 200, 600, 12);
    await fire(other.id, 'move', 50, 600, 11);
    await fire(other.id, 'move', 250, 600, 12);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Other:Destroy()', 'gui-advanced');
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'Touch',
      x: 50, y: 600, touchId: `gui:${other.id}:11`,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'Touch',
      x: 250, y: 600, touchId: `gui:${other.id}:12`,
    });
    // Destroy sebelum Begin: UIS Begin/End saja.
    await fire(drag.id, 'down', 100, 650, 13);
    await fire(drag.id, 'down', 200, 650, 14);
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui'
      + '.Gui.Drag:Destroy()', 'gui-advanced');
    await ctx.client.fireUserInput({
      phase: 'InputChanged', key: '', type: 'Touch',
      x: 50, y: 650, touchId: `gui:${drag.id}:13`,
    });
    await ctx.client.fireUserInput({
      phase: 'InputChanged', key: '', type: 'Touch',
      x: 250, y: 650, touchId: `gui:${drag.id}:14`,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'Touch',
      x: 50, y: 650, touchId: `gui:${drag.id}:13`,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'Touch',
      x: 250, y: 650, touchId: `gui:${drag.id}:14`,
    });
    // Regresi flag emitted (Dot PR136 P2): callback
    // UIS Begin meng-unbind tombol CAS kedua peserta
    // sebelum Begin GuiObject terbit — terminal
    // Cancel UIS tepat sekali, tanpa fase GuiObject
    // sama sekali. Gesture CAS berikutnya normal lagi
    // (flag tidak basi): Begin/End berpasangan.
    const bindCas = async (unbindOnce: boolean,
      rotateUnbindOnce = false) => {
      await ctx.client.run(`
        local CAS = game:GetService("ContextActionService")
        CAS:BindAction("JumpBtn", function(_, state)
          record("cas-action", state.Name)
          return Enum.ContextActionResult.Sink
        end, true, Enum.KeyCode.Space)
        local function findBtn(obj)
          if obj.Name == "JumpBtn" then return obj end
          for _, child in obj:GetChildren() do
            local found = findBtn(child)
            if found then return found end
          end
          return nil
        end
        local casBtn = findBtn(
          game:GetService("Players").LocalPlayer.PlayerGui)
        casBtn.TouchPinch:Connect(
          function(pos, scale, vel, state, ...)
            record("cas", "pinch", #pos, pos[1].X,
              pos[2].X, scale, state.Name,
              select("#", ...))
          end)
        casBtn.TouchRotate:Connect(
          function(pos, rotation, vel, state, ...)
            record("cas", "rotate", #pos, pos[1].X,
              pos[1].Y, pos[2].X, pos[2].Y,
              math.floor(rotation * 1000 + 0.5) / 1000,
              state.Name, select("#", ...))
          end)
        game:GetService("UserInputService")
          :SetAttribute("PinchUnbindOnce",
            ${unbindOnce ? 'true' : 'false'})
        game:GetService("UserInputService")
          :SetAttribute("RotateUnbindOnce",
            ${rotateUnbindOnce ? 'true' : 'false'})
      `, 'gui-advanced');
      return findNode(
        (await ctx.client.guiSnapshot()).screen, 'JumpBtn')!;
    };
    const casButton = await bindCas(true);
    await fire(casButton.id, 'down', 100, 700, 20);
    await fire(casButton.id, 'down', 200, 700, 21);
    await fire(casButton.id, 'move', 50, 700, 20);
    await fire(casButton.id, 'move', 250, 700, 21);
    const casButton2 = await bindCas(false);
    await fire(casButton2.id, 'down', 100, 700, 22);
    await fire(casButton2.id, 'down', 200, 700, 23);
    await fire(casButton2.id, 'move', 50, 700, 22);
    await fire(casButton2.id, 'move', 250, 700, 23);
    await fire(casButton2.id, 'up', 50, 700, 22);
    await fire(casButton2.id, 'up', 250, 700, 23);
    await fire(casButton2.id, 'tapEnd', 50, 700, 22);
    await fire(casButton2.id, 'tapEnd', 250, 700, 23);
    // TouchRotate ortogonal pasangan yang sama tetap
    // Begin UIS; pinch GuiObject berpasangan.
    await fire(button.id, 'down', 100, 800, 24);
    await fire(button.id, 'down', 200, 800, 25);
    await fire(button.id, 'move', 60, 760, 24);
    await fire(button.id, 'move', 240, 840, 25);
    await fire(button.id, 'up', 60, 760, 24);
    await fire(button.id, 'up', 240, 840, 25);
    await fire(button.id, 'tapEnd', 60, 760, 24);
    await fire(button.id, 'tapEnd', 240, 840, 25);
    // Sentuhan ketiga membatalkan kandidat pasangan:
    // renggang sesudahnya tanpa pinch UIS/GuiObject.
    await fire(button.id, 'down', 100, 900, 26);
    await fire(button.id, 'down', 200, 900, 27);
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: '', type: 'Touch',
      x: 300, y: 900, touchId: 99,
    });
    await ctx.client.fireUserInput({
      phase: 'InputChanged', key: '', type: 'Touch',
      x: 320, y: 900, touchId: 99,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'Touch',
      x: 320, y: 900, touchId: 99,
    });
    await fire(button.id, 'move', 50, 900, 26);
    await fire(button.id, 'move', 250, 900, 27);
    await ctx.step(0.6);
    await fire(button.id, 'up', 50, 900, 26);
    await fire(button.id, 'up', 250, 900, 27);
    await fire(button.id, 'tapEnd', 50, 900, 26);
    await fire(button.id, 'tapEnd', 250, 900, 27);
    // Jari diam + jari swipe tetap TouchSwipe (bukan
    // pinch), jari diam TouchTap UIS + GuiObject.
    await fire(button.id, 'down', 100, 1000, 28);
    await fire(button.id, 'down', 200, 1000, 29);
    await fire(button.id, 'move', 260, 1000, 29);
    await fire(button.id, 'up', 260, 1000, 29);
    await fire(button.id, 'swipe', 260, 1000, 29);
    await fire(button.id, 'up', 100, 1000, 28);
    await fire(button.id, 'tap', 100, 1000, 28);
    // Cancel peserta: Cancel UIS + GuiObject tepat
    // sekali, peserta tersisa lepas diam.
    await fire(button.id, 'down', 100, 1100, 30);
    await fire(button.id, 'down', 200, 1100, 31);
    await fire(button.id, 'move', 50, 1100, 30);
    await fire(button.id, 'move', 250, 1100, 31);
    await fire(button.id, 'cancel', 50, 1100, 30);
    await fire(button.id, 'up', 250, 1100, 31);
    await fire(button.id, 'tapEnd', 250, 1100, 31);
    // Regresi Dot PR137 P2: rotate dua jari di GUI
    // tanpa pinch (sampel kecil bergantian, jarak
    // ~100px tetap, putar ~60 derajat, perpindahan
    // akhir tiap jari ~50px) — UIS TouchRotate saja,
    // fase swipe host sesudahnya tidak fire
    // TouchSwipe GuiObject (marker rotate di owner).
    await fire(button.id, 'down', 100, 1200, 32);
    await fire(button.id, 'down', 200, 1200, 33);
    await fire(button.id, 'move', 102, 1187, 32);
    await fire(button.id, 'move', 198, 1213, 33);
    await fire(button.id, 'move', 107, 1175, 32);
    await fire(button.id, 'move', 193, 1225, 33);
    await fire(button.id, 'move', 115, 1165, 32);
    await fire(button.id, 'move', 185, 1235, 33);
    await fire(button.id, 'move', 125, 1157, 32);
    await fire(button.id, 'move', 175, 1243, 33);
    await fire(button.id, 'up', 125, 1157, 32);
    await fire(button.id, 'up', 175, 1243, 33);
    await fire(button.id, 'swipe', 125, 1157, 32);
    await fire(button.id, 'swipe', 175, 1243, 33);
    // Slice65: satu jari di Idle (Active false) =
    // UIS saja, Btn/Idle diam.
    await fire(button.id, 'down', 100, 1300, 40);
    await fire(idle.id, 'down', 200, 1300, 41);
    await fire(button.id, 'move', 102, 1287, 40);
    await fire(idle.id, 'move', 198, 1313, 41);
    await fire(button.id, 'move', 107, 1275, 40);
    await fire(idle.id, 'move', 193, 1325, 41);
    await fire(button.id, 'up', 107, 1275, 40);
    await fire(idle.id, 'up', 193, 1325, 41);
    // Slice65: cancel peserta rotate = Cancel UIS +
    // GuiObject tepat sekali, peserta tersisa diam.
    await fire(button.id, 'down', 100, 1500, 42);
    await fire(button.id, 'down', 200, 1500, 43);
    await fire(button.id, 'move', 102, 1487, 42);
    await fire(button.id, 'move', 198, 1513, 43);
    await fire(button.id, 'move', 107, 1475, 42);
    await fire(button.id, 'move', 193, 1525, 43);
    await fire(button.id, 'cancel', 107, 1475, 42);
    await fire(button.id, 'up', 193, 1525, 43);
    await fire(button.id, 'tapEnd', 193, 1525, 43);
    // Regresi P3 Dot PR138: callback UIS TouchRotate
    // Begin meng-unbind tombol CAS kedua peserta
    // sebelum Begin GuiObject terbit — flag emitted
    // Rotate terpisah dari Pinch, jadi terminal
    // Cancel UIS tepat sekali tanpa fase GuiObject
    // Rotate sama sekali (Cancel tanpa Begin tidak
    // terbit). Gesture Rotate CAS berikutnya normal
    // lagi: Begin/Change/End UIS+GuiObject pasangan.
    const casRotate = await bindCas(false, true);
    await fire(casRotate.id, 'down', 100, 1600, 50);
    await fire(casRotate.id, 'down', 200, 1600, 51);
    await fire(casRotate.id, 'move', 102, 1587, 50);
    await fire(casRotate.id, 'move', 198, 1613, 51);
    const casRotate2 = await bindCas(false);
    await fire(casRotate2.id, 'down', 100, 1700, 52);
    await fire(casRotate2.id, 'down', 200, 1700, 53);
    await fire(casRotate2.id, 'move', 102, 1687, 52);
    await fire(casRotate2.id, 'move', 198, 1713, 53);
    await fire(casRotate2.id, 'move', 107, 1675, 52);
    await fire(casRotate2.id, 'move', 193, 1725, 53);
    await fire(casRotate2.id, 'up', 107, 1675, 52);
    await fire(casRotate2.id, 'up', 193, 1725, 53);
    await fire(casRotate2.id, 'tapEnd', 107, 1675, 52);
    await fire(casRotate2.id, 'tapEnd', 193, 1725, 53);
    expect(records).toEqual([
      ['uis', 'pinch', 1.8, 0, 'Begin', true],
      ['Btn', 'pinch', 2, 60, 100, 240, 100, 1.8, 0,
        'Begin', 0],
      ['uis', 'pinch', 2, 2, 'Change', true],
      ['Btn', 'pinch', 2, 60, 100, 260, 100, 2, 2,
        'Change', 0],
      ['uis', 'pinch', 2, 0, 'End', true],
      ['Btn', 'pinch', 2, 60, 100, 260, 100, 2, 0,
        'End', 0],
      // Satu jari elemen lain + idle: UIS saja.
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['uis', 'pinch', 2, 0, 'End', true],
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['uis', 'pinch', 2, 0, 'End', true],
      // Frame Active: GuiObject berpasangan.
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['Drag', 'pinch', 2, 50, 400, 250, 400, 2, 0,
        'Begin', 0],
      ['uis', 'pinch', 2, 0, 'End', true],
      ['Drag', 'pinch', 2, 50, 400, 250, 400, 2, 0,
        'End', 0],
      // Peserta LongPress Begin memblokir pinch.
      ['uis', 'long', 'Begin', true],
      ['Btn', 'long', 'Begin'],
      ['uis', 'long', 'Cancel', true],
      ['Btn', 'long', 'Cancel'],
      // Destroy sesudah Begin: terminal GuiObject diam.
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['Other', 'pinch', 2, 50, 600, 250, 600, 2, 0,
        'Begin', 0],
      ['uis', 'pinch', 2, 0, 'End', true],
      // Destroy sebelum Begin: UIS saja.
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['uis', 'pinch', 2, 0, 'End', true],
      // Unbind CAS di callback UIS Begin: tanpa fase
      // GuiObject (Begin belum terbit).
      ['cas-action', 'Begin'],
      ['cas-action', 'Begin'],
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['cas-action', 'Cancel'],
      ['uis', 'pinch', 2, 0, 'Cancel', true],
      ['cas-action', 'Cancel'],
      // Gesture CAS berikut normal: Begin/End pasangan.
      ['cas-action', 'Begin'],
      ['cas-action', 'Begin'],
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['cas', 'pinch', 2, 50, 250, 2, 'Begin', 0],
      ['cas-action', 'End'],
      ['uis', 'pinch', 2, 0, 'End', true],
      ['cas', 'pinch', 2, 50, 250, 2, 'End', 0],
      ['cas-action', 'End'],
      // Rotate ortogonal Begin pasangan yang sama.
      ['uis', 'pinch', 1.97, 0, 'Begin', true],
      ['Btn', 'pinch', 2, 60, 760, 240, 840, 1.97, 0,
        'Begin', 0],
      ['uis', 'rotate', 0.418, 'Begin', true],
      ['Btn', 'rotate', 2, 60, 760, 240, 840, 0.418, 0,
        'Begin', 0],
      ['uis', 'pinch', 1.97, 0, 'End', true],
      ['Btn', 'pinch', 2, 60, 760, 240, 840, 1.97, 0,
        'End', 0],
      ['uis', 'rotate', 0.418, 'End', true],
      ['Btn', 'rotate', 2, 60, 760, 240, 840, 0.418, 0,
        'End', 0],
      // Jari diam + swipe: TouchSwipe + TouchTap.
      ['uis', 'swipe', 'Right', 1, true],
      ['Btn', 'swipe', 'Right', 1],
      ['uis', 'tap', true],
      ['Btn', 'tap'],
      // Cancel peserta tepat sekali.
      ['uis', 'pinch', 2, 0, 'Begin', true],
      ['Btn', 'pinch', 2, 50, 1100, 250, 1100, 2, 0,
        'Begin', 0],
      ['uis', 'pinch', 2, 0, 'Cancel', true],
      ['Btn', 'pinch', 2, 50, 1100, 250, 1100, 2, 0,
        'Cancel', 0],
      // Rotate GUI tanpa pinch (slice65): UIS lalu
      // GuiObject tiap fase, tanpa TouchSwipe
      // GuiObject dari fase swipe host (Dot PR137).
      ['uis', 'rotate', 0.264, 'Begin', true],
      ['Btn', 'rotate', 2, 102, 1187, 198, 1213, 0.264,
        0, 'Begin', 0],
      ['uis', 'rotate', 0.396, 'Change', true],
      ['Btn', 'rotate', 2, 107, 1175, 198, 1213, 0.396,
        0, 'Change', 0],
      ['uis', 'rotate', 0.527, 'Change', true],
      ['Btn', 'rotate', 2, 107, 1175, 193, 1225, 0.527,
        0, 'Change', 0],
      ['uis', 'rotate', 0.656, 'Change', true],
      ['Btn', 'rotate', 2, 115, 1165, 193, 1225, 0.656,
        0, 'Change', 0],
      ['uis', 'rotate', 0.785, 'Change', true],
      ['Btn', 'rotate', 2, 115, 1165, 185, 1235, 0.785,
        0, 'Change', 0],
      ['uis', 'rotate', 0.915, 'Change', true],
      ['Btn', 'rotate', 2, 125, 1157, 185, 1235, 0.915,
        0, 'Change', 0],
      ['uis', 'rotate', 1.044, 'Change', true],
      ['Btn', 'rotate', 2, 125, 1157, 175, 1243, 1.044,
        0, 'Change', 0],
      ['uis', 'rotate', 1.044, 'End', true],
      ['Btn', 'rotate', 2, 125, 1157, 175, 1243, 1.044,
        0, 'End', 0],
      // Satu jari elemen lain (Idle): UIS saja.
      ['uis', 'rotate', 0.264, 'Begin', true],
      ['uis', 'rotate', 0.396, 'Change', true],
      ['uis', 'rotate', 0.527, 'Change', true],
      ['uis', 'rotate', 0.527, 'End', true],
      // Cancel peserta rotate GuiObject tepat sekali.
      ['uis', 'rotate', 0.264, 'Begin', true],
      ['Btn', 'rotate', 2, 102, 1487, 198, 1513, 0.264,
        0, 'Begin', 0],
      ['uis', 'rotate', 0.396, 'Change', true],
      ['Btn', 'rotate', 2, 107, 1475, 198, 1513, 0.396,
        0, 'Change', 0],
      ['uis', 'rotate', 0.527, 'Change', true],
      ['Btn', 'rotate', 2, 107, 1475, 193, 1525, 0.527,
        0, 'Change', 0],
      ['uis', 'rotate', 0.527, 'Cancel', true],
      ['Btn', 'rotate', 2, 107, 1475, 193, 1525, 0.527,
        0, 'Cancel', 0],
      // Unbind CAS di callback UIS TouchRotate Begin
      // (P3 Dot PR138): tanpa fase GuiObject Rotate.
      ['cas-action', 'Begin'],
      ['cas-action', 'Begin'],
      ['uis', 'rotate', 0.264, 'Begin', true],
      ['cas-action', 'Cancel'],
      ['uis', 'rotate', 0.264, 'Cancel', true],
      ['cas-action', 'Cancel'],
      // Gesture Rotate CAS berikut normal berpasangan.
      ['cas-action', 'Begin'],
      ['cas-action', 'Begin'],
      ['uis', 'rotate', 0.264, 'Begin', true],
      ['cas', 'rotate', 2, 102, 1687, 198, 1713, 0.264,
        'Begin', 0],
      ['uis', 'rotate', 0.396, 'Change', true],
      ['cas', 'rotate', 2, 107, 1675, 198, 1713, 0.396,
        'Change', 0],
      ['uis', 'rotate', 0.527, 'Change', true],
      ['cas', 'rotate', 2, 107, 1675, 193, 1725, 0.527,
        'Change', 0],
      ['cas-action', 'End'],
      ['uis', 'rotate', 0.527, 'End', true],
      ['cas', 'rotate', 2, 107, 1675, 193, 1725, 0.527,
        'End', 0],
      ['cas-action', 'End'],
    ]);
  });

  it('ViewportFrame snapshot: WorldModel/kamera fallback/dirty/cap', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local vp = Instance.new("ViewportFrame")
      vp.Name = "Preview"
      vp.Size = UDim2.new(0, 280, 0, 200)
      vp.Parent = gui
      local wm = Instance.new("WorldModel")
      wm.Parent = vp
      local cube = Instance.new("Part")
      cube.Name = "Cube"
      cube.CFrame = CFrame.new(0, 0, 0)
      cube.Size = Vector3.new(2, 2, 2)
      cube.Color = Color3.new(1, 0, 0)
      cube.Parent = wm
      local ball = Instance.new("Part")
      ball.Name = "Ball"
      ball.Shape = Enum.PartType.Ball
      ball.CFrame = CFrame.new(3, 0, 0)
      ball.Parent = wm
      local cam = Instance.new("Camera")
      cam.CFrame = CFrame.new(0, 2, 10)
      cam.FieldOfView = 55
      cam.Parent = vp
      gui.Name = "Gui"
    `, 'gui-advanced');
    let snapshot = await ctx.client.guiSnapshot();
    let preview = findNode(snapshot.screen, 'Preview')!;
    expect(preview.viewport?.total).toBe(2);
    expect(preview.viewport?.truncated).toBe(false);
    expect(preview.viewport?.camera?.fieldOfView).toBe(55);
    expect(preview.viewport?.parts.map((p) => p.name).sort())
      .toEqual(['Ball', 'Cube']);
    expect(preview.viewport?.parts.find((p) => p.name === 'Ball')?.shape)
      .toBe('Ball');
    await ctx.client.drainDirty();
    await ctx.client.run('game:GetService("Players").LocalPlayer.PlayerGui.Gui.Preview.WorldModel.Cube.Color = Color3.new(0, 1, 0)', 'gui-advanced');
    const dirty = await ctx.client.drainDirty();
    expect(dirty.some((entry) => entry.gui)).toBe(true);
    snapshot = await ctx.client.guiSnapshot();
    preview = findNode(snapshot.screen, 'Preview')!;
    expect(preview.viewport?.parts.find((p) => p.name === 'Cube')?.color)
      .toEqual([0, 1, 0]);
    await ctx.client.run(`
      for i = 1, 300 do
        local p = Instance.new("Part")
        p.Name = "Extra" .. i
        p.Parent = game:GetService("Players").LocalPlayer.PlayerGui.Gui.Preview.WorldModel
      end
    `, 'gui-advanced');
    snapshot = await ctx.client.guiSnapshot();
    preview = findNode(snapshot.screen, 'Preview')!;
    expect(preview.viewport?.total).toBe(302);
    expect(preview.viewport?.parts).toHaveLength(256);
    expect(preview.viewport?.truncated).toBe(true);
    await ctx.client.run('game:GetService("Players").LocalPlayer.PlayerGui.Gui.Preview.WorldModel.Cube:Destroy()', 'gui-advanced');
    snapshot = await ctx.client.guiSnapshot();
    preview = findNode(snapshot.screen, 'Preview')!;
    expect(preview.viewport?.parts.some((p) => p.name === 'Cube'))
      .toBe(false);
  });
});

describe('slice17 DomHud advanced', () => {
  function screen(children: GuiNode[]): GuiSnapshot {
    return {
      screen: [node('gui', 'ScreenGui', 'Gui',
        { Enabled: true, DisplayOrder: 0 }, children)],
      world: [],
    };
  }

  it('layout mirror: invisible reflow, padding, grid, stroke/gradient/scale', () => {
    const container = installFakeDom();
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
    });
    const item = (id: string, name: string, order: number,
      visible = true) => node(id, 'Frame', name, {
      ...baseProps, Visible: visible, LayoutOrder: order,
      Position: udim2(0, 0, 0, 0), Size: udim2(0, 100, 0, 40),
    });
    hud.update(screen([
      node('panel', 'Frame', 'Panel', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 400, 0, 300), AnchorPoint: vec2(0.25, 0.5),
      }, [
        node('corner', 'UICorner', 'Corner',
          { CornerRadius: udim(0, 12) }),
        node('stroke', 'UIStroke', 'Stroke', {
          Enabled: true, Color: color(0, 1, 1), Thickness: 3,
          Transparency: 0, ApplyStrokeMode: enumV('Border'),
          LineJoinMode: enumV('Bevel'), ZIndex: 7,
        }),
        node('gradient', 'UIGradient', 'Gradient', {
          Enabled: true, Rotation: 45,
          Color: {
            __t: 'ColorSequence',
            v: [0, 1, 0, 0, 1, 0, 0, 1],
          },
          Transparency: {
            __t: 'NumberSequence', v: [0, 0, 0, 1, 0, 0],
          },
          Offset: vec2(0, 0),
        }),
        node('scale', 'UIScale', 'Scale', { Scale: 1.5 }),
      ]),
      node('scroll', 'ScrollingFrame', 'Scroll', {
        ...baseProps, Position: udim2(0, 0, 0, 320),
        Size: udim2(0, 200, 0, 100), ClipsDescendants: true,
        CanvasSize: udim2(0, 0, 0, 0),
        AutomaticCanvasSize: enumV('Y'),
        CanvasPosition: vec2(0, 0), ScrollBarThickness: 10,
        ScrollingEnabled: true, ScrollingDirection: enumV('Y'),
        ElasticBehavior: enumV('Never'),
        ScrollBarImageColor3: color(0, 1, 1),
        ScrollBarImageTransparency: 0,
        TopImage: 'rbxassetid://1', MidImage: 'rbxassetid://2',
        BottomImage: 'rbxassetid://3',
        VerticalScrollBarPosition: enumV('Left'),
        VerticalScrollBarInset: enumV('ScrollBar'),
        HorizontalScrollBarInset: enumV('None'),
      }, [
        node('pad', 'UIPadding', 'Padding', {
          PaddingLeft: udim(0, 10), PaddingRight: udim(0, 10),
          PaddingTop: udim(0, 10), PaddingBottom: udim(0, 10),
        }),
        node('list', 'UIListLayout', 'Layout', {
          FillDirection: enumV('Vertical'), Padding: udim(0, 5),
          SortOrder: enumV('LayoutOrder'),
          ItemLineAlignment: enumV('Center'),
        }),
        item('hidden', 'Hidden', 0, false),
        item('a', 'A', 1),
        item('b', 'B', 2),
        node('sound', 'Sound', 'Sound', {}),
      ]),
      node('gridframe', 'Frame', 'GridFrame', {
        ...baseProps, Position: udim2(0, 220, 0, 320),
        Size: udim2(0, 220, 0, 200),
      }, [
        node('grid', 'UIGridLayout', 'Layout', {
          CellSize: udim2(0, 100, 0, 40),
          CellPadding: udim2(0, 10, 0, 10),
          FillDirection: enumV('Horizontal'),
          SortOrder: enumV('LayoutOrder'),
          StartCorner: enumV('TopLeft'),
        }),
        ...[1, 2, 3, 4, 5].map((i) => node(
          `cell${i}`, 'Frame', `Cell${i}`, {
            ...baseProps, LayoutOrder: i,
            Position: udim2(0, 0, 0, 0), Size: udim2(0, 100, 0, 40),
          })),
      ]),
    ]), { width: 960, height: 640 });
    const panel = hud.elementFor('panel') as unknown as FakeElement;
    expect(panel.style.borderRadius).toBe('12px');
    expect(panel.style.border).toContain('3px solid');
    expect(panel.dataset.strokeLineJoin).toBe('Bevel');
    expect(panel.dataset.strokeZIndex).toBe('7');
    expect(panel.style.backgroundImage).toContain('linear-gradient');
    expect(panel.style.transform).toBe('scale(1.5)');
    // Origin px dari anchor authored (0.25*400, 0.5*300);
    // UIStroke kotak tanpa outset (Dot PR121 P2).
    expect(panel.style.transformOrigin).toBe('100px 150px');
    const scroll = hud.elementFor('scroll') as unknown as FakeElement;
    expect(scroll.style.overflowY).toBe('auto');
    expect(scroll.style.overflowX).toBe('hidden');
    expect(scroll.style.overscrollBehavior).toBe('none');
    expect(scroll.dataset.scrollingDirection).toBe('Y');
    expect(scroll.dataset.scrollBarImages)
      .toBe('rbxassetid://1|rbxassetid://2|rbxassetid://3');
    const a = hud.elementFor('a') as unknown as FakeElement;
    const b = hud.elementFor('b') as unknown as FakeElement;
    const hidden = hud.elementFor('hidden') as unknown as FakeElement;
    // Extent efektif auto 105 > jendela 100: inset Left
    // ScrollBar 10 berlaku (Dot PR125 R1); konten 170,
    // Center x=20+(170-100)/2=55; Hidden reflow.
    expect([a.style.left, a.style.top]).toEqual(['55px', '10px']);
    expect([b.style.left, b.style.top]).toEqual(['55px', '55px']);
    expect(hidden.style.display).toBe('none');
    const cell5 = hud.elementFor('cell5') as unknown as FakeElement;
    // slice55 Global datar: absolut ScreenGui
    // (gridframe 220,320 + sel authored 0,100).
    expect([cell5.style.left, cell5.style.top]).toEqual(['220px', '420px']);
  });

  it('scroll authored vs pengguna tanpa echo loop', () => {
    const container = installFakeDom();
    const scrolls: Array<[string, number, number]> = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onScroll: (id, x, y) => scrolls.push([id, x, y]),
    });
    const make = (canvasY: number) => screen([
      node('scroll', 'ScrollingFrame', 'Scroll', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 200, 0, 100),
        CanvasSize: udim2(0, 0, 2, 0),
        AutomaticCanvasSize: enumV('None'),
        CanvasPosition: vec2(0, canvasY),
        ScrollingEnabled: true, ScrollingDirection: enumV('XY'),
        ElasticBehavior: enumV('WhenScrollable'),
        ScrollBarThickness: 12,
      }, [
        node('content', 'Frame', 'Content', {
          ...baseProps, Position: udim2(0, 0, 0, 0),
          Size: udim2(0, 180, 0, 300),
        }),
      ]),
    ]);
    hud.update(make(40), { width: 960, height: 640 });
    const el = hud.elementFor('scroll') as unknown as FakeElement;
    expect(el.scrollTop).toBe(40);
    el.dispatch('scroll'); // echo authored
    expect(scrolls).toEqual([]);
    el.scrollTop = 90;
    el.dispatch('scroll'); // pengguna
    expect(scrolls).toEqual([['scroll', 0, 90]]);
    hud.update(make(40), { width: 960, height: 640 });
    // Snapshot basi tidak melawan scroll pengguna.
    expect(el.scrollTop).toBe(90);
    hud.update(make(120), { width: 960, height: 640 });
    expect(el.scrollTop).toBe(120);
    expect(el.dataset.canvasPosition).toBe('0,120');
  });

  it('TextBox input/textarea, fokus, Enter/Escape, sync, CaptureFocus', () => {
    const container = installFakeDom();
    const events: unknown[][] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onTextBox: (...args) => events.push(args),
    });
    const make = (props: GuiNode['props']) => screen([
      node('box', 'TextBox', 'Box', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 240, 0, 44), Text: 'halo',
        PlaceholderText: 'ketik…', PlaceholderColor3: color(0.6, 0.6, 0.6),
        TextColor3: color(1, 1, 1), TextSize: 18,
        ClearTextOnFocus: true, TextEditable: true, MultiLine: false,
        CursorPosition: -1, SelectionStart: -1,
        FocusSeq: 0, FocusAction: '', ...props,
      }),
    ]);
    hud.update(make({}), { width: 960, height: 640 });
    let el = hud.textEditorFor('box') as unknown as FakeElement;
    expect(el.tagName).toBe('input');
    // Wrapper div TextBox, editor saudara anak GuiObject.
    const wrapper = hud.elementFor('box') as unknown as FakeElement;
    expect(wrapper.tagName).toBe('div');
    expect(el.parent).toBe(wrapper);
    expect(el.value).toBe('halo');
    expect(el.placeholder).toBe('ketik…');
    expect(el.readOnly).toBe(false);
    el.focus();
    expect(el.value).toBe('');
    el.value = 'baru';
    el.selectionStart = 2;
    el.selectionEnd = 4;
    el.dispatch('input');
    // Echo snapshot saat fokus tidak menimpa ketikan.
    hud.update(make({ Text: 'baru' }), { width: 960, height: 640 });
    expect(el.value).toBe('baru');
    // Script menimpa Text tetap menang.
    hud.update(make({ Text: 'script' }), { width: 960, height: 640 });
    expect(el.value).toBe('script');
    el.dispatch('keydown', { key: 'Enter' });
    expect(events).toEqual([
      ['box', 'focused', 'halo', false, -1, -1],
      ['box', 'text', '', false, -1, -1],
      ['box', 'text', 'baru', false, 5, 3],
      ['box', 'focusLost', 'script', true, 5, 3],
    ]);
    hud.update(make({
      Text: 'multi', MultiLine: true, TextEditable: false,
      ClearTextOnFocus: false,
    }), { width: 960, height: 640 });
    el = hud.textEditorFor('box') as unknown as FakeElement;
    expect(el.tagName).toBe('textarea');
    expect(el.readOnly).toBe(true);
    hud.update(make({
      Text: 'multi', MultiLine: true, TextEditable: false,
      ClearTextOnFocus: false, FocusSeq: 1, FocusAction: 'capture',
      CursorPosition: 3,
    }), { width: 960, height: 640 });
    expect(events.at(-1)).toEqual(
      ['box', 'focused', 'multi', false, -1, -1]);
    hud.update(make({
      Text: 'multi', MultiLine: true, TextEditable: false,
      ClearTextOnFocus: false, FocusSeq: 1, FocusAction: 'capture',
      CursorPosition: 3,
    }), { width: 960, height: 640 });
    expect(el.selectionStart).toBe(2);
    hud.update(make({
      Text: 'multi', MultiLine: true, FocusSeq: 2,
      FocusAction: 'releaseSubmitted',
    }), { width: 960, height: 640 });
    expect(events.at(-1)).toEqual(
      ['box', 'focusLost', 'multi', true, 3, -1]);
  });

  it('TextBox MaxVisibleGraphemes cap display, backing utuh (P2 Dot PR120)', () => {
    const container = installFakeDom();
    const events: unknown[][] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onTextBox: (...args) => events.push(args),
    });
    const make = (props: GuiNode['props']) => screen([
      node('box', 'TextBox', 'Box', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 240, 0, 44), Text: 'Hello',
        TextColor3: color(1, 1, 1), TextSize: 18,
        ClearTextOnFocus: false, TextEditable: true,
        MultiLine: false, CursorPosition: -1,
        SelectionStart: -1, FocusSeq: 0, FocusAction: '',
        MaxVisibleGraphemes: 0, ...props,
      }),
    ]);
    // Unfocused max 0: display kosong, bukan "Hello".
    hud.update(make({}), { width: 960, height: 640 });
    const el = hud.textEditorFor('box') as unknown as FakeElement;
    expect(el.value).toBe('');
    // Cap naik: display prefix grapheme saja.
    hud.update(make({ MaxVisibleGraphemes: 2 }),
      { width: 960, height: 640 });
    expect(el.value).toBe('He');
    // Fokus: backing penuh pulih + report focused utuh,
    // seleksi prefix dipertahankan.
    el.selectionStart = 1;
    el.selectionEnd = 2;
    el.focus();
    expect(el.value).toBe('Hello');
    expect(el.selectionStart).toBe(1);
    expect(el.selectionEnd).toBe(2);
    expect(events.at(-1)).toEqual(
      ['box', 'focused', 'Hello', false, 3, 2]);
    // Ketik melewati cap saat fokus: backing utuh.
    el.value = 'Hello!';
    el.selectionStart = 6;
    el.selectionEnd = 6;
    el.dispatch('input');
    expect(events.at(-1)).toEqual(
      ['box', 'text', 'Hello!', false, 7, -1]);
    // Blur: report backing penuh, display kembali cap 2.
    el.blur();
    expect(events.at(-1)).toEqual(
      ['box', 'focusLost', 'Hello!', false, 7, -1]);
    expect(el.value).toBe('He');
    // Snapshot echo backing: display tetap cap.
    hud.update(make({
      Text: 'Hello!', MaxVisibleGraphemes: 2,
    }), { width: 960, height: 640 });
    expect(el.value).toBe('He');
    // Cap -1: display utuh lagi tanpa fokus.
    hud.update(make({
      Text: 'Hello!', MaxVisibleGraphemes: -1,
    }), { width: 960, height: 640 });
    expect(el.value).toBe('Hello!');
  });

  it('stale echo + swap MultiLine + ReleaseFocus: draft '
    + 'otoritatif backing/display/report (P2 Dot PR120 R2)', () => {
    const container = installFakeDom();
    const events: unknown[][] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onTextBox: (...args) => events.push(args),
    });
    const make = (props: GuiNode['props']) => screen([
      node('box', 'TextBox', 'Box', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 240, 0, 44), Text: 'Apple',
        TextColor3: color(1, 1, 1), TextSize: 18,
        ClearTextOnFocus: false, TextEditable: true,
        MultiLine: false, CursorPosition: -1,
        SelectionStart: -1, FocusSeq: 0, FocusAction: '',
        MaxVisibleGraphemes: 2,
        TextSeq: 0, TextAuthoredSeq: 1, TextAuthoredAtAck: 0,
        ...props,
      }),
    ]);
    hud.update(make({}), { width: 960, height: 640 });
    let el = hud.textEditorFor('box') as unknown as FakeElement;
    expect(el.value).toBe('Ap'); // display cap, backing Apple
    el.focus(); // laporan 1: focused Apple (backing utuh)
    expect(el.value).toBe('Apple');
    el.value = 'Berry';
    el.selectionStart = 5;
    el.selectionEnd = 5;
    el.dispatch('input'); // laporan 2: draft Berry
    // Snapshot basi (echo Apple, TextSeq 1 < 2 laporan) +
    // swap MultiLine + ReleaseFocus pada snapshot yang sama:
    // draft terpilih Berry otoritatif untuk report focusLost,
    // backing, DAN display cap — bukan Apple/"Ap".
    hud.update(make({
      MultiLine: true, TextSeq: 1,
      FocusSeq: 1, FocusAction: 'release',
    }), { width: 960, height: 640 });
    el = hud.textEditorFor('box') as unknown as FakeElement;
    expect(el.tagName).toBe('textarea');
    expect(events.at(-1)).toEqual(
      ['box', 'focusLost', 'Berry', false, -1, -1]);
    expect(el.value).toBe('Be');
    // Refocus memulihkan backing Berry utuh (bukan Apple).
    el.focus(); // laporan 4
    expect(el.value).toBe('Berry');
    expect(events.at(-1)?.[1]).toBe('focused');
    expect(events.at(-1)?.[2]).toBe('Berry');
    el.blur(); // laporan 5
    expect(events.at(-1)?.[2]).toBe('Berry');
    expect(el.value).toBe('Be');
    // Sibling: echo basi yang kebetulan sama dengan display
    // cap ("Be", presentasi pendek) tidak boleh mengganti
    // backing draft Berry saat unfocused.
    hud.update(make({
      Text: 'Be', MultiLine: true, TextSeq: 2,
      FocusSeq: 1, FocusAction: 'release',
    }), { width: 960, height: 640 });
    expect(el.value).toBe('Be');
    el.focus(); // laporan 6: backing masih Berry utuh
    expect(el.value).toBe('Berry');
    // Echo benar + swap balik + refocus: draft utuh diteruskan
    // tanpa Focused/FocusLost baru, blur report draft penuh.
    el.value = 'Berry!';
    el.selectionStart = 6;
    el.selectionEnd = 6;
    el.dispatch('input'); // laporan 7
    const eventsBeforeSwap = events.length;
    hud.update(make({
      Text: 'Berry!', MultiLine: false, TextSeq: 7,
      FocusSeq: 1, FocusAction: 'release',
    }), { width: 960, height: 640 });
    el = hud.textEditorFor('box') as unknown as FakeElement;
    expect(el.tagName).toBe('input');
    expect(el.value).toBe('Berry!');
    expect(events.length).toBe(eventsBeforeSwap);
    el.blur();
    expect(events.at(-1)?.[2]).toBe('Berry!');
    expect(el.value).toBe('Be');

    // Kontrol authored segar pada swap+release yang sama:
    // nilai authored terpilih yang otoritatif (report Kiwi,
    // display cap "Ki", backing Kiwi) — cap tidak mengganti.
    const hud2 = new DomHud(
      installFakeDom() as unknown as HTMLElement, {
        onButtonClick: () => {},
        onTextBox: (...args) => events.push(args),
      });
    hud2.update(make({}), { width: 960, height: 640 });
    let el2 = hud2.textEditorFor('box') as unknown as FakeElement;
    el2.focus(); // laporan hud2 1
    el2.value = 'Berry';
    el2.dispatch('input'); // laporan hud2 2
    hud2.update(make({
      Text: 'Kiwi', MultiLine: true, TextSeq: 2,
      TextAuthoredSeq: 2, TextAuthoredAtAck: 2,
      FocusSeq: 1, FocusAction: 'release',
    }), { width: 960, height: 640 });
    el2 = hud2.textEditorFor('box') as unknown as FakeElement;
    expect(events.at(-1)).toEqual(
      ['box', 'focusLost', 'Kiwi', false, -1, -1]);
    expect(el2.value).toBe('Ki');
    el2.focus();
    expect(el2.value).toBe('Kiwi');
  });

  it('ImageButton hover/pressed/AutoButtonColor + pointer tanpa dobel', () => {
    const container = installFakeDom();
    const pointer: string[] = [];
    const clicks: string[] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: (id) => clicks.push(id),
      onGuiPointer: (id, phase, _t, _x, _y, _p, dx, dy) =>
        pointer.push(`${id}:${phase}:${dx ?? 0},${dy ?? 0}`),
    });
    hud.update(screen([
      node('btn', 'ImageButton', 'Btn', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 120, 0, 60), Image: 'rbxassetid://1',
        HoverImage: 'rbxassetid://2', PressedImage: 'rbxassetid://3',
        AutoButtonColor: true, ImageColor3: color(1, 1, 1),
        ImageTransparency: 0, ImageRectOffset: vec2(4, 8),
        ImageRectSize: vec2(32, 32),
        SliceCenter: { __t: 'Rect', v: [1, 2, 3, 4] },
        ResampleMode: enumV('Pixelated'),
        ScaleType: enumV('Stretch'), TileSize: udim2(1, 0, 1, 0),
      }),
    ]), { width: 960, height: 640 });
    const el = hud.elementFor('btn') as unknown as FakeElement;
    expect(el.dataset.image).toBe('rbxassetid://1');
    expect(el.dataset.imageRect).toBe('4,8,32,32');
    expect(el.dataset.sliceCenter).toBe('1,2,3,4');
    expect(el.style.imageRendering).toBe('pixelated');
    el.dispatch('pointerenter', { clientX: 10, clientY: 10 });
    el.dispatch('pointermove', { clientX: 25, clientY: 4 });
    expect(el.dataset.image).toBe('rbxassetid://2');
    expect(el.style.filter).toBe('brightness(0.880)');
    el.dispatch('pointerdown');
    expect(el.dataset.image).toBe('rbxassetid://3');
    expect(el.style.filter).toBe('brightness(0.720)');
    el.dispatch('pointerup');
    el.dispatch('click');
    expect(pointer).toEqual([
      'btn:enter:0,0', 'btn:move:15,-6', 'btn:down:0,0',
      'btn:up:0,0', 'btn:click:0,0',
    ]);
    expect(clicks).toEqual([]);
    el.dispatch('pointerleave');
    expect(el.dataset.image).toBe('rbxassetid://1');
    // Klik keyboard/programatik: jalur lama urutan penuh.
    el.dispatch('click');
    expect(clicks).toEqual(['btn']);
    // Delta per pointer (Dot PR128 P2): dua jari
    // selang-seling, cancel satu tidak menghapus
    // baseline jari lain.
    pointer.length = 0;
    const touch = (type: string, id: number, x: number) =>
      el.dispatch(type, {
        clientX: x, clientY: 0, pointerId: id,
        pointerType: 'touch', button: 0,
      });
    touch('pointerdown', 1, 10);
    touch('pointerdown', 2, 100);
    touch('pointermove', 1, 15);
    touch('pointermove', 2, 90);
    touch('pointercancel', 1, 15);
    touch('pointermove', 2, 95);
    touch('pointerup', 2, 95);
    // Click disintesis di pointerup (browser menekan
    // click sentuhan kedua selagi sentuhan pertama
    // ditahan, Dot PR128 R3 P2); click browser pasangan
    // urutan itu ditekan, tidak dobel.
    expect(pointer).toEqual([
      'btn:down:0,0', 'btn:down:0,0',
      'btn:move:5,0', 'btn:move:-10,0',
      'btn:cancel:0,0', 'btn:move:5,0', 'btn:up:0,0',
      // TouchTap slice58 sesudah click; jari cancel diam.
      'btn:click:0,0', 'btn:tap:0,0',
    ]);
    el.dispatch('click');
    expect(pointer).toHaveLength(9);
    expect(clicks).toEqual(['btn']);
  });

  it('move pointer pemilik tetap masuk saat Active mati '
    + 'di tengah drag (Dot PR128 R2 P2)', () => {
    const container = installFakeDom();
    const pointer: string[] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onGuiPointer: (id, phase, _t, _x, _y, pid, dx, dy) =>
        pointer.push(
          `${id}:${phase}:${pid}:${dx ?? 0},${dy ?? 0}`),
    });
    const drag = (active: boolean) => node('drag', 'Frame', 'Drag', {
      ...baseProps, Active: active,
      Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
    });
    hud.update(screen([drag(true)]), { width: 960, height: 640 });
    const el = hud.elementFor('drag') as unknown as FakeElement;
    const touch = (type: string, id: number, x: number, y = 0) =>
      el.dispatch(type, {
        clientX: x, clientY: y, pointerId: id,
        pointerType: 'touch', button: 0,
      });
    touch('pointerdown', 1, 10, 10);
    // Callback InputBegan mematikan Active; snapshot baru
    // tidak boleh memutus move pointer yang ditangkap,
    // tapi juga tidak boleh memperluas area hit: pointer-
    // events kembali none (capture yang mengantar move A),
    // pointer B tembus ke tombol di balik Frame (Dot
    // PR128 R3 P2; hit-testing asli di proof browser).
    hud.update(screen([drag(false)]), { width: 960, height: 640 });
    expect(el.style.pointerEvents).toBe('none');
    touch('pointermove', 1, 25, 4);
    // Move/down ID lain bukan pemilik: move terfilter
    // hover biasa, down tidak ditelan (tanpa
    // stopPropagation) dan tidak dilaporkan.
    touch('pointermove', 2, 90, 90);
    let stopped = 0;
    el.dispatch('pointerdown', {
      clientX: 90, clientY: 90, pointerId: 2,
      pointerType: 'touch', button: 0,
      stopPropagation: () => { stopped++; },
    });
    expect(stopped).toBe(0);
    touch('pointerup', 1, 25, 4);
    // Terminal tepat sekali; sesudahnya move/up diam dan
    // pointer-events kembali none.
    touch('pointermove', 1, 40, 4);
    touch('pointerup', 1, 40, 4);
    expect(el.style.pointerEvents).toBe('none');
    expect(pointer).toEqual([
      'drag:down:1:0,0', 'drag:move:1:15,-6', 'drag:up:1:0,0',
      'drag:tapEnd:1:0,0',
    ]);
  });

  it('tombol dalam ScrollingFrame: pan native + tap vs swipe '
    + '(Dot PR128 R4 P2)', () => {
    const container = installFakeDom();
    const pointer: string[] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onGuiPointer: (id, phase) => pointer.push(`${id}:${phase}`),
    });
    const btn = (id: string, y: number) => node(
      id, 'TextButton', id, {
        ...baseProps, Position: udim2(0, 0, 0, y),
        Size: udim2(0, 180, 0, 200), Text: id,
      });
    hud.update(screen([
      node('scroll', 'ScrollingFrame', 'Scroll', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 200, 0, 200),
        CanvasSize: udim2(0, 0, 3, 0),
        AutomaticCanvasSize: enumV('None'),
        ScrollingEnabled: true, ScrollingDirection: enumV('Y'),
        ScrollBarThickness: 12,
      }, [
        btn('row', 0),
        node('plain', 'Frame', 'Plain', {
          ...baseProps, Position: udim2(0, 0, 0, 210),
          Size: udim2(0, 180, 0, 200),
        }, [btn('nested', 0)]),
        node('drag', 'Frame', 'Drag', {
          ...baseProps, Active: true,
          Position: udim2(0, 0, 0, 420),
          Size: udim2(0, 180, 0, 80),
        }),
      ]),
      btn('outside', 300),
    ]), { width: 960, height: 640 });
    const el = (id: string) =>
      hud.elementFor(id) as unknown as FakeElement;
    // Tombol biasa (termasuk bersarang plain) mewarisi pan
    // sumbu scroll; drag surface Active + tombol luar
    // tetap menahan pan.
    expect(el('row').style.touchAction).toBe('pan-y');
    expect(el('nested').style.touchAction).toBe('pan-y');
    expect(el('drag').style.touchAction).toBe('none');
    expect(el('outside').style.touchAction).toBe('none');
    const touch = (
      target: FakeElement, type: string,
      id: number, x: number, y: number,
    ) => target.dispatch(type, {
      clientX: x, clientY: y, pointerId: id,
      pointerType: 'touch', button: 0,
    });
    // Swipe jauh berakhir masih dalam rect tombol tinggi:
    // terminal InputEnded tetap, Activated tidak.
    touch(el('row'), 'pointerdown', 1, 50, 180);
    touch(el('row'), 'pointermove', 1, 50, 60);
    touch(el('row'), 'pointerup', 1, 50, 60);
    expect(pointer).toEqual([
      'row:down', 'row:move', 'row:up', 'row:swipe',
    ]);
    // Click browser pasangan swipe ikut ditekan.
    el('row').dispatch('click');
    expect(pointer).toHaveLength(4);
    // Tap tetap Activated + TouchTap slice58 tepat sekali.
    touch(el('row'), 'pointerdown', 2, 50, 100);
    touch(el('row'), 'pointerup', 2, 53, 104);
    expect(pointer).toEqual([
      'row:down', 'row:move', 'row:up', 'row:swipe',
      'row:down', 'row:up', 'row:click', 'row:tap',
    ]);
    el('row').dispatch('click');
    expect(pointer).toHaveLength(8);
    // Jarak maksimum gesture (P3 Dot PR128 R5): tombol
    // luar ScrollingFrame (touch-action none, capture),
    // jari menjauh 50px lalu kembali ke titik down:
    // bukan tap, tanpa Activated. Ekskursi tepat 10px
    // masih tap.
    touch(el('outside'), 'pointerdown', 3, 50, 350);
    touch(el('outside'), 'pointermove', 3, 50, 300);
    touch(el('outside'), 'pointermove', 3, 50, 352);
    touch(el('outside'), 'pointerup', 3, 50, 352);
    expect(pointer).toEqual([
      'row:down', 'row:move', 'row:up', 'row:swipe',
      'row:down', 'row:up', 'row:click', 'row:tap',
      'outside:down', 'outside:move', 'outside:move',
      'outside:up', 'outside:tapEnd',
    ]);
    el('outside').dispatch('click');
    expect(pointer).toHaveLength(13);
    touch(el('outside'), 'pointerdown', 4, 50, 350);
    touch(el('outside'), 'pointermove', 4, 50, 340);
    touch(el('outside'), 'pointerup', 4, 50, 350);
    expect(pointer.at(-2)).toBe('outside:click');
    expect(pointer.at(-1)).toBe('outside:tap');
  });

  it('DomHud MouseButton2 + wheel interaktif (slice57)', () => {
    const container = installFakeDom();
    const pointer: string[] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onGuiPointer: (id, phase, type, _x, _y, _p, _dx, dy) =>
        pointer.push(
          `${id}:${phase}:${type}:${dy ?? 0}`),
    });
    hud.update(screen([
      node('btn', 'TextButton', 'Btn', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 180, 0, 60), Text: 'Btn',
      }),
      node('idle', 'Frame', 'Idle', {
        ...baseProps, Position: udim2(0, 0, 0, 100),
        Size: udim2(0, 180, 0, 60),
      }),
      node('scroll', 'ScrollingFrame', 'Scroll', {
        ...baseProps, Position: udim2(0, 0, 0, 200),
        Size: udim2(0, 200, 0, 200),
        CanvasSize: udim2(0, 0, 3, 0),
        AutomaticCanvasSize: enumV('None'),
        ScrollingEnabled: true, ScrollingDirection: enumV('Y'),
        ScrollBarThickness: 12,
      }),
    ]), { width: 960, height: 640 });
    const el = (id: string) =>
      hud.elementFor(id) as unknown as FakeElement;
    const btn = el('btn');
    // Chord kiri+kanan satu pointerId: up kanan tidak
    // mengakhiri kiri; click2 di dalam rect, click kiri
    // sesudahnya tetap jalan.
    btn.dispatch('pointerdown', {
      clientX: 10, clientY: 10, pointerId: 5,
      pointerType: 'mouse', button: 0,
    });
    btn.dispatch('pointerdown', {
      clientX: 10, clientY: 10, pointerId: 5,
      pointerType: 'mouse', button: 2,
    });
    btn.dispatch('pointerup', {
      clientX: 10, clientY: 10, pointerId: 5,
      pointerType: 'mouse', button: 2,
    });
    btn.dispatch('pointerup', {
      clientX: 10, clientY: 10, pointerId: 5,
      pointerType: 'mouse', button: 0,
    });
    // Lepas kanan di luar rect: up2 tanpa click2.
    btn.dispatch('pointerdown', {
      clientX: 10, clientY: 10, pointerId: 5,
      pointerType: 'mouse', button: 2,
    });
    btn.dispatch('pointerup', {
      clientX: 500, clientY: 500, pointerId: 5,
      pointerType: 'mouse', button: 2,
    });
    // Frame idle: kanan + wheel tembus (tanpa
    // stopPropagation, host kamera/UIS yang menerima).
    let stopped = 0;
    const stop = () => { stopped++; };
    el('idle').dispatch('pointerdown', {
      clientX: 10, clientY: 110, pointerId: 6,
      pointerType: 'mouse', button: 2, stopPropagation: stop,
    });
    el('idle').dispatch('wheel', {
      clientX: 10, clientY: 110, deltaY: -100, deltaMode: 0,
      stopPropagation: stop,
    });
    expect(stopped).toBe(0);
    // Wheel tombol + ScrollingFrame: diteruskan
    // ternormalisasi (positif = atas), stopPropagation
    // menahan zoom host; deltaY 0 tembus.
    btn.dispatch('wheel', {
      clientX: 10, clientY: 10, deltaY: -100, deltaMode: 0,
      stopPropagation: stop,
    });
    el('scroll').dispatch('wheel', {
      clientX: 10, clientY: 210, deltaY: 3, deltaMode: 1,
      stopPropagation: stop,
    });
    btn.dispatch('wheel', {
      clientX: 10, clientY: 10, deltaY: 0, deltaMode: 0,
      stopPropagation: stop,
    });
    expect(stopped).toBe(2);
    expect(pointer).toEqual([
      'btn:down:MouseButton1:0',
      'btn:down:MouseButton2:0',
      'btn:up:MouseButton2:0',
      'btn:click:MouseButton2:0',
      'btn:up:MouseButton1:0',
      'btn:click:MouseButton1:0',
      'btn:down:MouseButton2:0',
      'btn:up:MouseButton2:0',
      'btn:wheel:MouseWheel:1',
      'scroll:wheel:MouseWheel:-3',
    ]);
  });

  it('DomHud TouchTap GuiObject (slice58)', () => {
    const container = installFakeDom();
    const pointer: string[] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onGuiPointer: (id, phase, type) =>
        pointer.push(`${id}:${phase}:${type}`),
    });
    hud.update(screen([
      node('btn', 'TextButton', 'Btn', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 180, 0, 60), Text: 'Btn',
      }),
      node('drag', 'Frame', 'Drag', {
        ...baseProps, Active: true,
        Position: udim2(0, 0, 0, 100),
        Size: udim2(0, 180, 0, 60),
      }),
      node('idle', 'Frame', 'Idle', {
        ...baseProps, Position: udim2(0, 0, 0, 200),
        Size: udim2(0, 180, 0, 60),
      }),
    ]), { width: 960, height: 640 });
    const el = (id: string) =>
      hud.elementFor(id) as unknown as FakeElement;
    const touch = (
      target: FakeElement, type: string, id: number,
      x: number, y: number, timeStamp?: number,
    ) => target.dispatch(type, {
      clientX: x, clientY: y, pointerId: id,
      pointerType: 'touch', button: 0, timeStamp,
    });
    // Tap tombol: down -> up -> click -> tap tepat sekali.
    touch(el('btn'), 'pointerdown', 1, 50, 30, 1000);
    touch(el('btn'), 'pointerup', 1, 53, 32, 1200);
    expect(pointer).toEqual([
      'btn:down:Touch', 'btn:up:Touch',
      'btn:click:Touch', 'btn:tap:Touch',
    ]);
    pointer.length = 0;
    // Swipe jauh lalu kembali ke titik down: bukan tap,
    // tanpa click/tap (maxDist gesture).
    touch(el('btn'), 'pointerdown', 2, 50, 30, 2000);
    touch(el('btn'), 'pointermove', 2, 50, 90, 2100);
    touch(el('btn'), 'pointermove', 2, 50, 31, 2200);
    touch(el('btn'), 'pointerup', 2, 50, 31, 2300);
    expect(pointer).toEqual([
      'btn:down:Touch', 'btn:move:Touch',
      'btn:move:Touch', 'btn:up:Touch',
      // Up non-tap terminal TouchTap (Dot PR130 P3).
      'btn:tapEnd:Touch',
    ]);
    pointer.length = 0;
    // Mouse tidak TouchTap; long-press sentuh >0,5 dtk
    // tetap Activated tapi bukan TouchTap.
    el('btn').dispatch('pointerdown', {
      clientX: 50, clientY: 30, pointerId: 3,
      pointerType: 'mouse', button: 0, buttons: 1,
      timeStamp: 3000,
    });
    el('btn').dispatch('pointerup', {
      clientX: 50, clientY: 30, pointerId: 3,
      pointerType: 'mouse', button: 0, buttons: 0,
      timeStamp: 3100,
    });
    touch(el('btn'), 'pointerdown', 4, 50, 30, 4000);
    touch(el('btn'), 'pointerup', 4, 50, 30, 4600);
    expect(pointer).toEqual([
      'btn:down:MouseButton1', 'btn:up:MouseButton1',
      'btn:click:MouseButton1',
      'btn:down:Touch', 'btn:up:Touch', 'btn:click:Touch',
      'btn:tapEnd:Touch',
    ]);
    pointer.length = 0;
    // Frame Active tap tanpa click; Frame idle tidak
    // menelan down sama sekali; cancel bukan tap.
    touch(el('drag'), 'pointerdown', 5, 50, 130, 5000);
    touch(el('drag'), 'pointerup', 5, 52, 131, 5100);
    touch(el('idle'), 'pointerdown', 6, 50, 230, 5200);
    touch(el('idle'), 'pointerup', 6, 50, 230, 5300);
    touch(el('btn'), 'pointerdown', 7, 50, 30, 5400);
    touch(el('btn'), 'pointercancel', 7, 50, 30, 5500);
    expect(pointer).toEqual([
      'drag:down:Touch', 'drag:up:Touch', 'drag:tap:Touch',
      'btn:down:Touch', 'btn:cancel:Touch',
    ]);
    pointer.length = 0;
    // Lepas di luar rect (jarak <=10px) bukan tap;
    // multi-touch dua objek: tiap pointer tap sendiri.
    touch(el('btn'), 'pointerdown', 8, 175, 30, 6000);
    touch(el('btn'), 'pointerup', 8, 185, 30, 6100);
    touch(el('btn'), 'pointerdown', 9, 50, 30, 6200);
    touch(el('drag'), 'pointerdown', 10, 50, 130, 6200);
    touch(el('btn'), 'pointerup', 9, 50, 30, 6300);
    touch(el('drag'), 'pointerup', 10, 50, 130, 6300);
    expect(pointer).toEqual([
      'btn:down:Touch', 'btn:up:Touch', 'btn:tapEnd:Touch',
      'btn:down:Touch', 'drag:down:Touch',
      'btn:up:Touch', 'btn:click:Touch', 'btn:tap:Touch',
      'drag:up:Touch', 'drag:tap:Touch',
    ]);
    pointer.length = 0;
    // TouchSwipe slice60: perpindahan akhir >=48px
    // <=0,5 dtk = fase swipe (terminal ownership),
    // tanpa click; lambat >0,5 dtk tetap tapEnd.
    touch(el('btn'), 'pointerdown', 11, 20, 30, 7000);
    touch(el('btn'), 'pointerup', 11, 90, 30, 7300);
    touch(el('drag'), 'pointerdown', 12, 20, 130, 7400);
    touch(el('drag'), 'pointerup', 12, 20, 60, 7700);
    touch(el('btn'), 'pointerdown', 13, 20, 30, 8000);
    touch(el('btn'), 'pointerup', 13, 90, 30, 8700);
    expect(pointer).toEqual([
      'btn:down:Touch', 'btn:up:Touch', 'btn:swipe:Touch',
      'drag:down:Touch', 'drag:up:Touch', 'drag:swipe:Touch',
      'btn:down:Touch', 'btn:up:Touch', 'btn:tapEnd:Touch',
    ]);
  });

  it('DomHud chord mouse asli edge mask (Dot PR129 R1)', () => {
    const container = installFakeDom();
    const pointer: string[] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onGuiPointer: (id, phase, type) =>
        pointer.push(`${id}:${phase}:${type}`),
    });
    hud.update(screen([
      node('btn', 'TextButton', 'Btn', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 180, 0, 60), Text: 'Btn',
      }),
    ]), { width: 960, height: 640 });
    const btn = hud.elementFor('btn') as unknown as FakeElement;
    const mouse = (
      type: string, button: number, buttons: number,
      x = 10, y = 10,
    ) => btn.dispatch(type, {
      clientX: x, clientY: y, pointerId: 5,
      pointerType: 'mouse', button, buttons,
    });
    // Urutan browser asli kiri->kanan->lepas kiri->lepas
    // kanan: hanya pointerdown/up di ujung mask.
    mouse('pointerdown', 0, 1);
    mouse('pointermove', -1, 3);
    mouse('pointermove', -1, 2);
    mouse('pointerup', 2, 0);
    // Sebaliknya kanan->kiri->lepas kanan->lepas kiri.
    mouse('pointerdown', 2, 2);
    mouse('pointermove', -1, 3);
    mouse('pointermove', -1, 1);
    mouse('pointerup', 0, 0);
    // Cancel chord: terminal per tombol.
    mouse('pointerdown', 0, 1);
    mouse('pointermove', -1, 3);
    mouse('pointercancel', -1, 0);
    // Bermula di luar HUD: masuk selagi kiri ditahan tidak
    // diklaim, edge kanan di atas tombol diklaim, lepas
    // kiri (mask 2) bukan terminal GUI, lepas kanan GUI.
    mouse('pointerenter', -1, 1);
    mouse('pointermove', -1, 1);
    mouse('pointermove', -1, 3);
    mouse('pointermove', -1, 2);
    mouse('pointerup', 2, 0);
    // Up yatim kiri (bermula di luar) tidak ditelan GUI.
    let stopped = 0;
    btn.dispatch('pointerup', {
      clientX: 10, clientY: 10, pointerId: 5,
      pointerType: 'mouse', button: 0, buttons: 0,
      stopPropagation: () => { stopped++; },
    });
    expect(stopped).toBe(0);
    const edges = pointer.filter((e) =>
      !e.includes(':move:') && !e.includes(':enter:'));
    expect(edges).toEqual([
      'btn:down:MouseButton1',
      'btn:down:MouseButton2',
      'btn:up:MouseButton1',
      'btn:click:MouseButton1',
      'btn:up:MouseButton2',
      'btn:click:MouseButton2',
      'btn:down:MouseButton2',
      'btn:down:MouseButton1',
      'btn:up:MouseButton2',
      'btn:click:MouseButton2',
      'btn:up:MouseButton1',
      'btn:click:MouseButton1',
      'btn:down:MouseButton1',
      'btn:down:MouseButton2',
      'btn:cancel:MouseButton1',
      'btn:cancel:MouseButton2',
      'btn:down:MouseButton2',
      'btn:up:MouseButton2',
      'btn:click:MouseButton2',
    ]);
  });

  it('viewportPolygons deterministik, culling, Ball, tint/alpha', () => {
    const scene: GuiNode['viewport'] = {
      total: 3, truncated: false,
      camera: {
        id: 'cam', position: [0, 0, 10],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], fieldOfView: 60,
      },
      parts: [
        {
          id: 'near', className: 'Part', name: 'Near',
          position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          size: [2, 2, 2], color: [1, 0, 0], transparency: 0,
          shape: 'Block',
        },
        {
          id: 'ball', className: 'Part', name: 'Ball',
          position: [3, 0, -2], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          size: [2, 2, 2], color: [0, 1, 0], transparency: 0.5,
          shape: 'Ball',
        },
        {
          id: 'behind', className: 'Part', name: 'Behind',
          position: [0, 0, 20], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          size: [2, 2, 2], color: [0, 0, 1], transparency: 0,
          shape: 'Block',
        },
      ],
    };
    const vp = node('vp', 'ViewportFrame', 'Preview', {
      ...baseProps, Ambient: color(0.5, 0.5, 0.5),
      LightColor: color(0.5, 0.5, 0.5),
      LightDirection: vec3(-1, -1, -1),
      ImageColor3: color(1, 0.5, 1), ImageTransparency: 0.25,
    }, [], scene);
    const first = viewportPolygons(vp, 280, 200);
    const second = viewportPolygons(vp, 280, 200);
    expect(first).toEqual(second);
    expect(first.some((p) => p.partId === 'behind')).toBe(false);
    // Kubus menghadap kamera: hanya muka depan (+sisi miring 0).
    expect(first.filter((p) => p.partId === 'near')).toHaveLength(1);
    const ball = first.find((p) => p.partId === 'ball')!;
    expect(ball.points).toHaveLength(20);
    expect(ball.fill).toContain(',0.375)');
    // Painter jauh -> dekat.
    expect(first[0]!.depth).toBeGreaterThan(first.at(-1)!.depth);
    // Auto-camera tanpa kamera authored tetap menggambar.
    const auto = viewportPolygons(
      { ...vp, viewport: { ...scene!, camera: null } }, 280, 200);
    expect(auto.length).toBeGreaterThan(0);
  });

  it('DomHud viewport canvas dataset + redraw hanya saat berubah', () => {
    const container = installFakeDom();
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
    });
    const make = (red: number) => screen([
      node('vp', 'ViewportFrame', 'Preview', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 280, 0, 200),
        Ambient: color(0.5, 0.5, 0.5),
        LightColor: color(0.5, 0.5, 0.5),
        LightDirection: vec3(-1, -1, -1),
        ImageColor3: color(1, 1, 1), ImageTransparency: 0,
      }, [], {
        total: 1, truncated: false,
        camera: {
          id: 'cam', position: [0, 0, 10],
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], fieldOfView: 60,
        },
        parts: [{
          id: 'cube', className: 'Part', name: 'Cube',
          position: [0, 0, 0],
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          size: [2, 2, 2], color: [red, 0, 0], transparency: 0,
          shape: 'Block',
        }],
      }),
    ]);
    hud.update(make(1), { width: 960, height: 640 });
    const el = hud.elementFor('vp') as unknown as FakeElement;
    expect(el.dataset.viewportParts).toBe('1');
    expect(el.dataset.viewportCamera).toBe('cam');
    expect(Number(el.dataset.viewportPolygons)).toBeGreaterThan(0);
    expect(hud.stats.viewportDraws).toBe(1);
    hud.update(make(1), { width: 960, height: 640 });
    expect(hud.stats.viewportDraws).toBe(1);
    hud.update(make(0), { width: 960, height: 640 });
    expect(hud.stats.viewportDraws).toBe(2);
    const canvas = el.find(
      (child) => child.dataset.viewportCanvas === 'vp')!;
    expect(canvas.ctx.fills).toBeGreaterThan(0);
  });
});

describe('slice17 fixture/Studio/save-back/benchmark', () => {
  it('fixture bundle: snapshot viewport + script status awal', async () => {
    const records: unknown[][] = [];
    const input = structuredClone(fixture) as unknown as PlaytestBundle;
    const ctx = await PlaytestContexts.create(input, {
      guiViewport: { width: 960, height: 640 },
      hostFunctions: {
        record: (...args: unknown[]) => records.push(args),
      },
    });
    cleanups.push(() => ctx.destroy());
    await ctx.runBundleScripts();
    const snapshot = await ctx.client.guiSnapshot();
    const preview = findNode(snapshot.screen, 'Preview')!;
    expect(preview.viewport?.total).toBe(4);
    await ctx.client.run('local p=game:GetService("Players").LocalPlayer.PlayerGui.GuiAdvanced.Panel.Preview record("cam", p.CurrentCamera and p.CurrentCamera.Name, p.CurrentCamera and p.CurrentCamera.FieldOfView)', 'gui-advanced');
    expect(records).toContainEqual(['cam', 'Camera', 55]);
    expect(preview.viewport?.camera?.fieldOfView).toBe(55);
    const scroll = findNode(snapshot.screen, 'ScrollList')!;
    expect(scroll.props.ScrollingDirection).toEqual({ __enum: 'Y' });
    const box = findNode(snapshot.screen, 'NameBox')!;
    expect(box.props.Text).toBe('halo');
    expect(findNode(snapshot.screen, 'Status')?.props.Text)
      .toBe('status: siap');
    expect(ctx.scriptErrors()).toEqual([]);
  });

  it('Studio: buat kelas GUI advanced dengan default', () => {
    const model = new StudioEditModel(bundle());
    const classes = [
      'ScreenGui', 'ScrollingFrame', 'CanvasGroup', 'TextBox',
      'ImageLabel', 'ImageButton', 'ViewportFrame', 'WorldModel',
      'Camera', 'UICorner', 'UIStroke', 'UIPadding', 'UIListLayout',
      'UIGridLayout', 'UITableLayout', 'UIPageLayout',
      'UIGradient', 'UIScale', 'UIFlexItem',
      'UIAspectRatioConstraint', 'UISizeConstraint',
      'UITextSizeConstraint',
    ];
    for (const className of classes) {
      const id = model.createInstance(className, 'game/startergui');
      expect(model.byId(id)?.className).toBe(className);
    }
    const byClass = (className: string) => model.bundle.instances
      .find((inst) => inst.className === className)!;
    expect(byClass('ScrollingFrame').properties).toMatchObject({
      ScrollingDirection: {
        $type: 'Enum', value: { enum: 'ScrollingDirection', name: 'XY' },
      },
    });
    expect(byClass('ViewportFrame').properties).toMatchObject({
      CurrentCamera: { $type: 'Ref', value: null },
      ImageTransparency: 0,
    });
    expect(byClass('ImageButton').properties).toMatchObject({
      HoverImage: '', PressedImage: '', AutoButtonColor: true,
    });
    expect(byClass('TextBox').properties).toMatchObject({
      TextEditable: true,
    });
  });

  const rojoBin = join(homedir(), 'workspace/tools/rojo-lune/rojo');
  const luneBin = join(homedir(), 'workspace/tools/rojo-lune/lune');
  it.skipIf(!existsSync(rojoBin) || !existsSync(luneBin))(
    'save-back Rojo+Lune round-trip fixture GUI advanced', async () => {
      const input = structuredClone(fixture) as unknown as PlaytestBundle;
      const exported = await exportBundle(input, {
        format: 'rbxl', rojoPath: rojoBin, lunePath: luneBin,
      }) as { bytes: Uint8Array; report: { errors: unknown[] } };
      expect(exported.report.errors).toEqual([]);
      expect(exported.bytes.length).toBeGreaterThan(0);
      const dir = mkdtempSync(join(tmpdir(), 'gui-saveback-'));
      const rbxlPath = join(dir, 'place.rbxl');
      writeFileSync(rbxlPath, exported.bytes as never);
      const script = join(dir, 'check.luau');
      writeFileSync(script, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${rbxlPath}"))
local panel = game.StarterGui.GuiAdvanced.Panel
assert(panel.ScrollList.ScrollingDirection.Name == "Y")
assert(panel.ScrollList.ElasticBehavior.Name == "Never")
assert(panel.ScrollList.Layout.ItemLineAlignment.Name == "Center")
assert(panel.NameBox.Text == "halo")
assert(panel.PlayButton.HoverImage == "rbxassetid://1002")
assert(panel.PlayButton.PressedImage == "rbxassetid://1003")
assert(panel.Preview.World.ClassName == "WorldModel")
assert(panel.Preview.World.KubusMerah.Color.R > 0.9)
assert(panel.Preview.Camera.FieldOfView == 55)
assert(panel.Stroke.LineJoinMode.Name == "Round")
print("gui-saveback-ok")
`);
      const out = execFileSync(luneBin, ['run', script],
        { encoding: 'utf8' });
      expect(out).toContain('gui-saveback-ok');
    });

  it('benchmark layout 500 anak + poligon viewport (shared-machine)', () => {
    const container = installFakeDom();
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
    });
    const children: GuiNode[] = [
      node('list', 'UIListLayout', 'Layout', {
        FillDirection: enumV('Vertical'), Padding: udim(0, 4),
        SortOrder: enumV('LayoutOrder'),
        ItemLineAlignment: enumV('Automatic'),
      }),
    ];
    for (let i = 0; i < 500; i++) {
      children.push(node(`item${i}`, 'Frame', `Item${i}`, {
        ...baseProps, LayoutOrder: i,
        Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 32),
      }));
    }
    const snapshot: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Gui',
        { Enabled: true, DisplayOrder: 0 }, [
          node('scroll', 'ScrollingFrame', 'Scroll', {
            ...baseProps, Position: udim2(0, 0, 0, 0),
            Size: udim2(0, 260, 0, 400),
            CanvasSize: udim2(0, 0, 0, 0),
            AutomaticCanvasSize: enumV('Y'),
            CanvasPosition: vec2(0, 0), ScrollingEnabled: true,
            ScrollingDirection: enumV('Y'),
            ElasticBehavior: enumV('Never'), ScrollBarThickness: 10,
          }, children),
        ])],
      world: [],
    };
    const vp = node('vp', 'ViewportFrame', 'Preview', {
      ...baseProps, Ambient: color(0.5, 0.5, 0.5),
      LightColor: color(0.5, 0.5, 0.5),
      LightDirection: vec3(-1, -1, -1),
      ImageColor3: color(1, 1, 1), ImageTransparency: 0,
    }, [], {
      total: 256, truncated: false, camera: null,
      parts: Array.from({ length: 256 }, (_, i) => ({
        id: `p${i}`, className: 'Part', name: `P${i}`,
        position: [i % 16, Math.floor(i / 16), 0] as
          [number, number, number],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        size: [1, 1, 1] as [number, number, number],
        color: [1, 0, 0] as [number, number, number],
        transparency: 0, shape: 'Block',
      })),
    });
    const measure = (label: string, fn: () => void) => {
      const samples: number[] = [];
      for (let i = 0; i < 15; i++) {
        const start = performance.now();
        fn();
        samples.push(performance.now() - start);
      }
      samples.sort((a, b) => a - b);
      const median = samples[Math.floor(samples.length / 2)]!;
      const p95 = samples[Math.floor(samples.length * 0.95)]!;
      console.log(
        `bench ${label}: median ${median.toFixed(2)}ms ` +
        `p95 ${p95.toFixed(2)}ms (shared-machine)`);
      return { median, p95 };
    };
    const layout = measure('gui-layout-500', () =>
      hud.update(snapshot, { width: 960, height: 640 }));
    expect(layout.p95).toBeLessThan(250);
    let polygons = 0;
    const poly = measure('viewport-polygons-256', () => {
      polygons = viewportPolygons(vp, 280, 200).length;
    });
    expect(polygons).toBeGreaterThan(0);
    expect(poly.p95).toBeLessThan(250);
  });
});

describe('slice17 regresi review Sol', () => {
  it('overflow longhand eksplisit XY/clip; scroll ack basi tidak rewind', () => {
    const container = installFakeDom();
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {}, onScroll: () => {},
    });
    const make = (canvasY: number) => ({
      screen: [node('gui', 'ScreenGui', 'Gui',
        { Enabled: true, DisplayOrder: 0 }, [
          node('scroll', 'ScrollingFrame', 'Scroll', {
            ...baseProps, Position: udim2(0, 0, 0, 0),
            Size: udim2(0, 200, 0, 100),
            CanvasSize: udim2(0, 0, 2, 0),
            AutomaticCanvasSize: enumV('None'),
            CanvasPosition: vec2(0, canvasY),
            ScrollingEnabled: true, ScrollingDirection: enumV('XY'),
            ElasticBehavior: enumV('WhenScrollable'),
            ScrollBarThickness: 12,
          }, [
            node('content', 'Frame', 'Content', {
              ...baseProps, Position: udim2(0, 0, 0, 0),
              Size: udim2(0, 300, 0, 300),
              ClipsDescendants: true,
            }),
          ]),
        ])],
      world: [],
    });
    hud.update(make(40), { width: 960, height: 640 });
    const el = hud.elementFor('scroll') as unknown as FakeElement;
    const content = hud.elementFor('content') as unknown as FakeElement;
    expect(el.style.overflowX).toBe('auto');
    expect(el.style.overflowY).toBe('auto');
    expect(content.style.overflowX).toBe('hidden');
    expect(content.style.overflowY).toBe('hidden');
    el.scrollTop = 90;
    el.dispatch('scroll');
    el.scrollTop = 110;
    el.dispatch('scroll');
    hud.update(make(90), { width: 960, height: 640 });
    expect(el.scrollTop).toBe(110);
    hud.update(make(50), { width: 960, height: 640 });
    expect(el.scrollTop).toBe(50);
  });

  it('TextBox ack basi tidak menimpa ketikan; CaptureFocus hidden retry', () => {
    const container = installFakeDom();
    const events: unknown[][] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onTextBox: (...args) => events.push(args),
    });
    const make = (props: GuiNode['props'], enabled = true) => ({
      screen: [node('gui', 'ScreenGui', 'Gui',
        { Enabled: enabled, DisplayOrder: 0 }, [
          node('box', 'TextBox', 'Box', {
            ...baseProps, Position: udim2(0, 0, 0, 0),
            Size: udim2(0, 240, 0, 44), Text: '',
            PlaceholderText: '', TextColor3: color(1, 1, 1),
            TextSize: 18, ClearTextOnFocus: false,
            TextEditable: true, MultiLine: false,
            CursorPosition: -1, SelectionStart: -1,
            FocusSeq: 0, FocusAction: '', ...props,
          }),
        ])],
      world: [],
    });
    hud.update(make({ FocusSeq: 1, FocusAction: 'capture' }, false),
      { width: 960, height: 640 });
    const el = hud.textEditorFor('box') as unknown as FakeElement;
    expect(events).toEqual([]);
    hud.update(make({ FocusSeq: 1, FocusAction: 'capture' }, true),
      { width: 960, height: 640 });
    expect(events.at(-1)?.[1]).toBe('focused');
    el.value = 'a';
    el.dispatch('input');
    el.value = 'ab';
    el.dispatch('input');
    hud.update(make({ Text: 'a', FocusSeq: 1, FocusAction: 'capture' }),
      { width: 960, height: 640 });
    expect(el.value).toBe('ab');
    // Seleksi maju: cursor=end, anchor=start (1-based).
    el.selectionStart = 0;
    el.selectionEnd = 2;
    el.selectionDirection = 'forward';
    el.dispatch('select');
    expect(events.at(-1)).toEqual(['box', 'selection', 'ab', false, 3, 1]);
    el.selectionDirection = 'backward';
    el.dispatch('select');
    expect(events.at(-1)).toEqual(['box', 'selection', 'ab', false, 1, 3]);
  });

  it('pointer batal/kanan tidak merusak klik keyboard', () => {
    const container = installFakeDom();
    const pointer: string[] = [];
    const clicks: string[] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: (id) => clicks.push(id),
      onGuiPointer: (id, phase) => pointer.push(phase),
    });
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Gui',
        { Enabled: true, DisplayOrder: 0 }, [
          node('btn', 'TextButton', 'Btn', {
            ...baseProps, Position: udim2(0, 0, 0, 0),
            Size: udim2(0, 120, 0, 60), Text: 'OK',
            TextColor3: color(1, 1, 1), TextSize: 18,
            AutoButtonColor: true,
          }),
        ])],
      world: [],
    }, { width: 960, height: 640 });
    const el = hud.elementFor('btn') as unknown as FakeElement;
    // Slice57: kanan adalah MouseButton2 GUI, bukan
    // diabaikan; klik keyboard sesudahnya tetap utuh.
    el.dispatch('pointerdown', { button: 2 });
    el.dispatch('pointerup', { button: 2 });
    expect(pointer).toEqual(['down', 'up', 'click']);
    expect(clicks).toEqual([]);
    el.dispatch('pointerdown', { button: 0 });
    el.dispatch('pointerleave');
    el.dispatch('click');
    expect(pointer).toEqual(
      ['down', 'up', 'click', 'down', 'leave']);
    expect(clicks).toEqual(['btn']);
  });

  it('extent grid padding + TextBounds anak + sinyal computed + kamera eksternal', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local frame = Instance.new("Frame")
      frame.Size = UDim2.new(0, 100, 0, 200)
      frame.Parent = gui
      local pad = Instance.new("UIPadding")
      pad.PaddingLeft = UDim.new(0, 10)
      pad.PaddingRight = UDim.new(0, 10)
      pad.Parent = frame
      local grid = Instance.new("UIGridLayout")
      grid.CellSize = UDim2.new(0, 45, 0, 40)
      grid.CellPadding = UDim2.new(0, 5, 0, 5)
      grid.Parent = frame
      for i = 1, 2 do
        local cell = Instance.new("Frame")
        cell.Name = "Cell" .. i
        cell.Parent = frame
      end
      local label = Instance.new("TextLabel")
      label.Text = "A"
      label.TextSize = 20
      label.Size = UDim2.new(0, 200, 0, 40)
      label.Parent = gui
      local child = Instance.new("Frame")
      child.Size = UDim2.new(0, 200, 0, 40)
      child.Parent = label
      local fired = 0
      label:GetPropertyChangedSignal("TextBounds"):Connect(
        function() fired += 1 end)
      label.Text = "AAAA"
      record("sol", grid.AbsoluteContentSize.X,
        grid.AbsoluteContentSize.Y, label.TextBounds.X, fired)
      local vp = Instance.new("ViewportFrame")
      vp.Name = "Preview"
      vp.Parent = gui
      local cam = Instance.new("Camera")
      cam.Name = "ExternalCam"
      cam.Parent = game:GetService("ReplicatedStorage")
      vp.CurrentCamera = cam
    `, 'gui-advanced');
    expect(records[0]).toEqual([
      'sol', 45, 85, Math.ceil(4 * 20 * 0.58), 1,
    ]);
    await ctx.client.drainDirty();
    await ctx.client.run(`
      local cam = game:GetService("ReplicatedStorage").ExternalCam
      cam.FieldOfView = 40
      local gui = game:GetService("Players").LocalPlayer.PlayerGui.Gui
      local cube = Instance.new("Part")
      cube.Name = "Cube"
      cube.Parent = gui.Preview
      cube.Parent = game:GetService("ReplicatedStorage")
    `, 'gui-advanced');
    const dirty = await ctx.client.drainDirty();
    expect(dirty.some((entry) => entry.gui)).toBe(true);
    const snapshot = await ctx.client.guiSnapshot();
    expect(findNode(snapshot.screen, 'Preview')?.viewport?.camera
      ?.fieldOfView).toBe(40);
  });

  it('viewportPolygons LightDirection sumbu murni + Rojo CurrentCamera ref', () => {
    const vp = node('vp', 'ViewportFrame', 'Preview', {
      ...baseProps, Ambient: color(0, 0, 0),
      LightColor: color(1, 1, 1),
      LightDirection: vec3(0, 0, -1),
      ImageColor3: color(1, 1, 1), ImageTransparency: 0,
    }, [], {
      total: 1, truncated: false,
      camera: {
        id: 'cam', position: [5, 0, 10],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], fieldOfView: 60,
      },
      parts: [{
        id: 'cube', className: 'Part', name: 'Cube',
        position: [0, 0, 0],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        size: [2, 2, 2], color: [1, 1, 1], transparency: 0,
        shape: 'Block',
      }],
    });
    const polygons = viewportPolygons(vp, 280, 200);
    // Muka +Z terang penuh, muka +X gelap (cahaya sumbu Z).
    expect(polygons.some((p) => p.fill.startsWith('rgba(255,255,255'))).toBe(true);
    expect(polygons.some((p) => p.fill.startsWith('rgba(0,0,0'))).toBe(true);
    const project = bundleToRojoProject(
      structuredClone(fixture) as unknown as PlaytestBundle) as {
        files: Map<string, string>;
      };
    const all = [...project.files.values()].join('\n');
    expect(all).toContain('CurrentCamera');
  });
});

describe('slice17 regresi Dot PR84 (3 P2)', () => {
  function screen(children: GuiNode[]): GuiSnapshot {
    return {
      screen: [node('gui', 'ScreenGui', 'Gui',
        { Enabled: true, DisplayOrder: 0 }, children)],
      world: [],
    };
  }
  const scrollNode = (props: GuiNode['props']) =>
    node('scroll', 'ScrollingFrame', 'Scroll', {
      ...baseProps, Position: udim2(0, 0, 0, 0),
      Size: udim2(0, 200, 0, 100),
      CanvasSize: udim2(0, 0, 2, 0),
      AutomaticCanvasSize: enumV('None'),
      CanvasPosition: vec2(0, 40),
      ScrollingEnabled: true, ScrollingDirection: enumV('XY'),
      ElasticBehavior: enumV('WhenScrollable'),
      ScrollBarThickness: 12, ...props,
    }, [
      node('content', 'Frame', 'Content', {
        ...baseProps, Position: udim2(0, 0, 0, 0),
        Size: udim2(0, 180, 0, 300),
      }),
    ]);
  const boxNode = (props: GuiNode['props'], children: GuiNode[] = []) =>
    node('box', 'TextBox', 'Box', {
      ...baseProps, Position: udim2(0, 0, 0, 0),
      Size: udim2(0, 240, 0, 44), Text: 'awal',
      PlaceholderText: '', TextColor3: color(1, 1, 1),
      TextSize: 18, ClearTextOnFocus: false,
      TextEditable: true, MultiLine: false,
      CursorPosition: -1, SelectionStart: -1,
      FocusSeq: 0, FocusAction: '', ...props,
    }, children);

  it('Luau: reset script same-turn sesudah ack scroll/text = authored seq', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local sf = Instance.new("ScrollingFrame")
      sf.Name = "Scroll"
      sf.CanvasPosition = Vector2.new(0, 40)
      sf.Parent = gui
      sf:GetPropertyChangedSignal("CanvasPosition"):Connect(function()
        if sf.CanvasPosition.Y == 90 then
          sf.CanvasPosition = Vector2.new(0, 40)
        end
      end)
      local box = Instance.new("TextBox")
      box.Name = "Box"
      box.Text = "awal"
      box.Parent = gui
      box:GetPropertyChangedSignal("Text"):Connect(function()
        if box.Text == "baru" then box.Text = "awal" end
      end)
    `, 'gui-advanced');
    let snapshot = await ctx.client.guiSnapshot();
    const scroll = findNode(snapshot.screen, 'Scroll')!;
    const box = findNode(snapshot.screen, 'Box')!;
    const scrollAuthored0 = scroll.props.CanvasAuthoredSeq as number;
    const textAuthored0 = box.props.TextAuthoredSeq as number;
    expect(scrollAuthored0).toBeGreaterThan(0);
    expect(textAuthored0).toBeGreaterThan(0);
    // Ack pengguna memicu handler reset ke nilai authored lama
    // pada turn yang sama.
    expect(await ctx.client.fireGuiScroll(scroll.id, 0, 90)).toBe(true);
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'focused', 'awal', false, 5, -1)).toBe(true);
    expect(await ctx.client.fireGuiTextBox(
      box.id, 'text', 'baru', false, 5, -1)).toBe(true);
    snapshot = await ctx.client.guiSnapshot();
    const scroll2 = findNode(snapshot.screen, 'Scroll')!;
    const box2 = findNode(snapshot.screen, 'Box')!;
    expect(scroll2.props.CanvasPosition).toEqual(vec2(0, 40));
    expect(scroll2.props.ScrollSeq).toBe(1);
    expect(scroll2.props.CanvasAuthoredSeq)
      .toBe(scrollAuthored0 + 1);
    expect(scroll2.props.CanvasAuthoredAtAck).toBe(1);
    expect(box2.props.Text).toBe('awal');
    expect(box2.props.TextAuthoredSeq).toBe(textAuthored0 + 1);
    // AtAck = ack laporan text terakhir (focused + text).
    expect(box2.props.TextAuthoredAtAck).toBe(box2.props.TextSeq);
    // Tulis nilai sama eksplisit tetap menaikkan seq authored
    // dan menandai dirty GUI supaya snapshot membawanya.
    await ctx.client.drainDirty();
    await ctx.client.run(`
      local gui = game:GetService("Players").LocalPlayer.PlayerGui.Gui
      gui.Scroll.CanvasPosition = Vector2.new(0, 40)
      gui.Box.Text = "awal"
    `, 'gui-advanced');
    const dirty = await ctx.client.drainDirty();
    expect(dirty.some((entry) => entry.gui)).toBe(true);
    snapshot = await ctx.client.guiSnapshot();
    expect(findNode(snapshot.screen, 'Scroll')!
      .props.CanvasAuthoredSeq).toBe(scrollAuthored0 + 2);
    expect(findNode(snapshot.screen, 'Box')!
      .props.TextAuthoredSeq).toBe(textAuthored0 + 2);
  });

  it('DomHud: reset authored same-turn menang, ack basi/superseded tidak rewind', () => {
    const container = installFakeDom();
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {}, onScroll: () => {},
      onTextBox: () => {},
    });
    hud.update(screen([scrollNode({
      ScrollSeq: 0, CanvasAuthoredSeq: 1, CanvasAuthoredAtAck: 0,
    })]), { width: 960, height: 640 });
    const el = hud.elementFor('scroll') as unknown as FakeElement;
    expect(el.scrollTop).toBe(40);
    el.scrollTop = 90;
    el.dispatch('scroll'); // pengguna, reported=1
    // Reset script ke 40 pada turn ack yang sama: nilai sama
    // dengan authored lama, seq authored baru yang bicara.
    hud.update(screen([scrollNode({
      ScrollSeq: 1, CanvasAuthoredSeq: 2, CanvasAuthoredAtAck: 1,
    })]), { width: 960, height: 640 });
    expect(el.scrollTop).toBe(40);
    el.scrollTop = 110;
    el.dispatch('scroll'); // pengguna lagi, reported=2
    // Ack basi posisi 90 (ScrollSeq tertinggal) tidak rewind.
    hud.update(screen([scrollNode({
      CanvasPosition: vec2(0, 90),
      ScrollSeq: 1, CanvasAuthoredSeq: 2, CanvasAuthoredAtAck: 1,
    })]), { width: 960, height: 640 });
    expect(el.scrollTop).toBe(110);
    // Authored yang ditulis sebelum scroll pengguna terakhir
    // sudah dilewati ack-nya: konsumsi tanpa rewind.
    hud.update(screen([scrollNode({
      CanvasPosition: vec2(0, 110),
      ScrollSeq: 2, CanvasAuthoredSeq: 3, CanvasAuthoredAtAck: 1,
    })]), { width: 960, height: 640 });
    expect(el.scrollTop).toBe(110);
    // Reset authored berikutnya sesudah ack tetap diterapkan.
    hud.update(screen([scrollNode({
      ScrollSeq: 2, CanvasAuthoredSeq: 4, CanvasAuthoredAtAck: 2,
    })]), { width: 960, height: 640 });
    expect(el.scrollTop).toBe(40);

    // TextBox: pola yang sama.
    hud.update(screen([boxNode({
      TextSeq: 0, TextAuthoredSeq: 1, TextAuthoredAtAck: 0,
    })]), { width: 960, height: 640 });
    const input = hud.textEditorFor('box') as unknown as FakeElement;
    expect(input.value).toBe('awal');
    input.focus(); // reported=1
    input.value = 'baru';
    input.dispatch('input'); // reported=2
    hud.update(screen([boxNode({
      TextSeq: 2, TextAuthoredSeq: 2, TextAuthoredAtAck: 2,
    })]), { width: 960, height: 640 });
    expect(input.value).toBe('awal');
    input.value = 'lagi';
    input.dispatch('input'); // reported=3
    hud.update(screen([boxNode({
      TextSeq: 2, TextAuthoredSeq: 2, TextAuthoredAtAck: 2,
    })]), { width: 960, height: 640 });
    expect(input.value).toBe('lagi');
  });

  it('extent spacer termaterialisasi sebelum scroll; clamp -> pending retry', () => {
    const container = installFakeDom();
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {}, onScroll: () => {},
    });
    hud.update(screen([scrollNode({
      CanvasPosition: vec2(0, 0),
      ScrollSeq: 0, CanvasAuthoredSeq: 1, CanvasAuthoredAtAck: 0,
    })]), { width: 960, height: 640 });
    const el = hud.elementFor('scroll') as unknown as FakeElement;
    // Browser asli meng-clamp scrollTo ke extent spacer yang
    // sudah termaterialisasi saat panggilan terjadi.
    const extentsAtScroll: string[] = [];
    el.scrollTo = (x: number, y: number) => {
      const spacer = el.children.find((c) => c.dataset.scrollSpacer);
      extentsAtScroll.push(spacer?.dataset.extent ?? 'none');
      const extentH = Number(
        (spacer?.dataset.extent ?? '0x0').split('x')[1]);
      el.scrollLeft = x;
      el.scrollTop = Math.min(y, Math.max(0, extentH - 100));
    };
    // Kanvas kecil (extent = tinggi frame): target 80 ter-clamp.
    hud.update(screen([scrollNode({
      CanvasSize: udim2(0, 0, 0, 0),
      CanvasPosition: vec2(0, 80),
      ScrollSeq: 0, CanvasAuthoredSeq: 2, CanvasAuthoredAtAck: 0,
    })]), { width: 960, height: 640 });
    expect(extentsAtScroll.at(-1)).toBe('200x100');
    expect(el.scrollTop).toBe(0);
    // Kanvas tumbuh: pending retry sesudah extent baru
    // termaterialisasi mencapai target tanpa authored baru.
    hud.update(screen([scrollNode({
      CanvasPosition: vec2(0, 80),
      ScrollSeq: 0, CanvasAuthoredSeq: 2, CanvasAuthoredAtAck: 0,
    })]), { width: 960, height: 640 });
    expect(extentsAtScroll.at(-1)).toBe('200x200');
    expect(el.scrollTop).toBe(80);
    // AutomaticCanvasSize: extent konten anak (300) ikut
    // termaterialisasi sebelum scroll pertama ke 150.
    const hud2 = new DomHud(
      installFakeDom() as unknown as HTMLElement, {
        onButtonClick: () => {}, onScroll: () => {},
      });
    hud2.update(screen([scrollNode({
      CanvasSize: udim2(0, 0, 0, 0),
      AutomaticCanvasSize: enumV('Y'),
      CanvasPosition: vec2(0, 0),
      ScrollSeq: 0, CanvasAuthoredSeq: 1, CanvasAuthoredAtAck: 0,
    })]), { width: 960, height: 640 });
    const el2 = hud2.elementFor('scroll') as unknown as FakeElement;
    const spacer2 = el2.children.find((c) => c.dataset.scrollSpacer);
    expect(spacer2?.dataset.extent).toBe('200x300');
  });

  it('TextBox wrapper: label bersarang sibling editor, MultiLine jaga fokus', () => {
    const container = installFakeDom();
    const events: unknown[][] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onTextBox: (...args) => events.push(args),
    });
    const label = node('label', 'TextLabel', 'Hint', {
      ...baseProps, Position: udim2(0, 8, 0, 8),
      Size: udim2(0, 80, 0, 20), Text: 'nama',
      TextColor3: color(1, 1, 1), TextSize: 14,
      BackgroundTransparency: 1,
    });
    hud.update(screen([boxNode({
      TextSeq: 0, TextAuthoredSeq: 1, TextAuthoredAtAck: 0,
    }, [label])]), { width: 960, height: 640 });
    const wrapper = hud.elementFor('box') as unknown as FakeElement;
    const labelEl = hud.elementFor('label') as unknown as FakeElement;
    let editor = hud.textEditorFor('box') as unknown as FakeElement;
    expect(wrapper.tagName).toBe('div');
    expect(editor.tagName).toBe('input');
    // Label bersarang saudara editor di wrapper, bukan anak
    // input (tidak ter-render di browser asli).
    expect(editor.parent).toBe(wrapper);
    expect(labelEl.parent).toBe(wrapper);
    expect(editor.children).not.toContain(labelEl);
    expect(wrapper.children[0]).toBe(editor);
    // Label non-interaktif tembus klik ke editor di bawahnya.
    expect(labelEl.style.pointerEvents).toBe('none');
    expect(editor.style.pointerEvents).toBe('auto');
    expect(labelEl.textContent).toBe('nama');
    editor.focus();
    editor.value = 'rizky';
    editor.selectionStart = 1;
    editor.selectionEnd = 4;
    editor.selectionDirection = 'forward';
    editor.dispatch('input');
    const eventsBefore = events.length;
    // MultiLine berubah saat fokus: hanya editor diganti,
    // wrapper + label elemen yang sama, fokus/nilai/seleksi
    // diteruskan tanpa Focused/FocusLost baru.
    hud.update(screen([boxNode({
      MultiLine: true,
      TextSeq: 2, TextAuthoredSeq: 1, TextAuthoredAtAck: 0,
    }, [label])]), { width: 960, height: 640 });
    expect(hud.elementFor('box')).toBe(
      wrapper as unknown as HTMLElement);
    expect(hud.elementFor('label')).toBe(
      labelEl as unknown as HTMLElement);
    editor = hud.textEditorFor('box') as unknown as FakeElement;
    expect(editor.tagName).toBe('textarea');
    expect(editor.parent).toBe(wrapper);
    expect(labelEl.parent).toBe(wrapper);
    expect(editor.value).toBe('rizky');
    expect([editor.selectionStart, editor.selectionEnd])
      .toEqual([1, 4]);
    expect(events.length).toBe(eventsBefore);
    // Ketik lanjut di textarea tetap laporan text biasa.
    editor.value = 'rizky\nbaru';
    editor.dispatch('input');
    expect(events.at(-1)?.[1]).toBe('text');
    expect(events.at(-1)?.[2]).toBe('rizky\nbaru');
  });

  it('MultiLine + reset authored identik (Luau native): draft gugur', async () => {
    // Kombinasi native Luau -> snapshot -> DomHud: handler ack
    // mereset Text ke nilai authored lama yang IDENTIK dan
    // membalik MultiLine pada turn yang sama (Dot PR84 loop2).
    // Kesamaan nilai tidak boleh dibaca "tidak berubah":
    // seq authored segar menggugurkan draft lokal sebelum
    // refocus, tanpa Focused/FocusLost tambahan.
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "Gui"
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local box = Instance.new("TextBox")
      box.Name = "Box"
      box.Text = "awal"
      box.ClearTextOnFocus = false
      box.Parent = gui
      box:GetPropertyChangedSignal("Text"):Connect(function()
        if box.Text == "rizky" then
          box.Text = "awal"
          box.MultiLine = true
        end
      end)
    `, 'gui-advanced');
    const container = installFakeDom();
    const events: unknown[][] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onTextBox: (...args) => events.push(args),
    });
    let snapshot = await ctx.client.guiSnapshot();
    const boxId = findNode(snapshot.screen, 'Box')!.id;
    hud.update(snapshot, { width: 960, height: 640 });
    let editor = hud.textEditorFor(boxId) as unknown as FakeElement;
    expect(editor.tagName).toBe('input');
    expect(editor.value).toBe('awal');
    editor.focus(); // laporan host 1: focused
    editor.value = 'rizky';
    editor.selectionStart = 1;
    editor.selectionEnd = 4;
    editor.selectionDirection = 'forward';
    editor.dispatch('input'); // laporan host 2: text draft
    const eventsBefore = events.length;
    // Ack ke Luau memicu reset identik + MultiLine bersamaan.
    expect(await ctx.client.fireGuiTextBox(
      boxId, 'focused', 'awal', false, 5, -1)).toBe(true);
    expect(await ctx.client.fireGuiTextBox(
      boxId, 'text', 'rizky', false, 5, -1)).toBe(true);
    snapshot = await ctx.client.guiSnapshot();
    const reset = findNode(snapshot.screen, 'Box')!;
    expect(reset.props.Text).toBe('awal'); // identik nilai lama
    expect(reset.props.MultiLine).toBe(true);
    hud.update(snapshot, { width: 960, height: 640 });
    editor = hud.textEditorFor(boxId) as unknown as FakeElement;
    expect(editor.tagName).toBe('textarea');
    // Reset authored segar menang atas draft lokal; seleksi
    // draft ikut gugur, fokus diteruskan tanpa event baru.
    expect(editor.value).toBe('awal');
    expect([editor.selectionStart, editor.selectionEnd])
      .not.toEqual([1, 4]);
    expect(events.length).toBe(eventsBefore);
    // Snapshot identik diulang: tidak refocus/report ulang,
    // nilai reset tidak ditimpa draft yang sudah gugur.
    const sameEditor = editor;
    hud.update(snapshot, { width: 960, height: 640 });
    expect(hud.textEditorFor(boxId)).toBe(
      sameEditor as unknown as HTMLElement);
    expect(editor.value).toBe('awal');
    expect(events.length).toBe(eventsBefore);
    // Tanpa authored segar, swap MultiLine berikutnya tetap
    // mempertahankan draft lokal + seleksi (kontrol negatif).
    editor.value = 'lagi';
    editor.selectionStart = 1;
    editor.selectionEnd = 3;
    editor.selectionDirection = 'forward';
    editor.dispatch('input');
    const eventsBeforeSwap = events.length;
    await ctx.client.run(`
      game:GetService("Players").LocalPlayer.PlayerGui.Gui.Box.MultiLine = false
    `, 'gui-advanced');
    snapshot = await ctx.client.guiSnapshot();
    expect(findNode(snapshot.screen, 'Box')!.props.Text)
      .toBe('awal');
    hud.update(snapshot, { width: 960, height: 640 });
    editor = hud.textEditorFor(boxId) as unknown as FakeElement;
    expect(editor.tagName).toBe('input');
    expect(editor.value).toBe('lagi');
    expect([editor.selectionStart, editor.selectionEnd])
      .toEqual([1, 3]);
    expect(events.length).toBe(eventsBeforeSwap);

    // Authored yang sudah dilewati ketikan lebih baru
    // (superseded: AtAck < laporan host) tidak menggugurkan
    // draft, walau nilainya identik dengan authored lama.
    const hud2 = new DomHud(
      installFakeDom() as unknown as HTMLElement, {
        onButtonClick: () => {},
        onTextBox: (...args) => events.push(args),
      });
    hud2.update(screen([boxNode({
      TextSeq: 0, TextAuthoredSeq: 1, TextAuthoredAtAck: 0,
    })]), { width: 960, height: 640 });
    let editor2 = hud2.textEditorFor('box') as unknown as FakeElement;
    editor2.focus(); // laporan 1
    editor2.value = 'draft';
    editor2.selectionStart = 1;
    editor2.selectionEnd = 4;
    editor2.selectionDirection = 'forward';
    editor2.dispatch('input'); // laporan 2, sesudah authored
    const eventsBeforeSuperseded = events.length;
    hud2.update(screen([boxNode({
      MultiLine: true,
      TextSeq: 1, TextAuthoredSeq: 2, TextAuthoredAtAck: 1,
    })]), { width: 960, height: 640 });
    editor2 = hud2.textEditorFor('box') as unknown as FakeElement;
    expect(editor2.tagName).toBe('textarea');
    expect(editor2.value).toBe('draft');
    expect([editor2.selectionStart, editor2.selectionEnd])
      .toEqual([1, 4]);
    expect(events.length).toBe(eventsBeforeSuperseded);
  });
});

describe('slice44 FontFace save-back/exporter', () => {
  const fontFace = {
    $type: 'Font',
    value: {
      family: 'rbxasset://fonts/families/Nunito.json',
      weight: 'ExtraBold', style: 'Italic',
    },
  };

  it('encode Rojo property/atribut + kanonisasi Font legacy', () => {
    expect(encodeRojoProperty(fontFace, 'FontFace')).toEqual({
      family: 'rbxasset://fonts/families/Nunito.json',
      weight: 'ExtraBold', style: 'Italic',
    });
    expect(encodeRojoAttribute(fontFace, 'attr')).toEqual({
      Font: {
        family: 'rbxasset://fonts/families/Nunito.json',
        weight: 'ExtraBold', style: 'Italic',
      },
    });
    expect(() => encodeRojoProperty({
      $type: 'Font',
      value: { family: 'x', weight: 'Black', style: 'Normal' },
    }, 'FontFace')).toThrow(/FontWeight/);
    expect(canonicalProperties({
      className: 'TextLabel',
      properties: {
        Font: {
          $type: 'Enum', value: { enum: 'Font', name: 'GothamBold' },
        },
      },
    })).toEqual({
      FontFace: {
        $type: 'Font',
        value: {
          family: 'rbxasset://fonts/families/GothamSSm.json',
          weight: 'Bold', style: 'Normal',
        },
      },
    });
    expect(canonicalProperties({
      className: 'TextLabel',
      properties: {
        Font: {
          $type: 'Enum', value: { enum: 'Font', name: 'Legacy' },
        },
        FontFace: fontFace,
      },
    })).toEqual({ FontFace: fontFace });
  });

  it('bundle FontFace -> proyek Rojo; compare legacy vs modern setara', () => {
    const modern = bundle([...root, {
      id: 'game/startergui/label', className: 'TextLabel',
      name: 'Label', parentId: 'game/startergui',
      properties: { Text: 'Halo', FontFace: fontFace },
    }]);
    const project = bundleToRojoProject(
      structuredClone(modern)) as { files: Map<string, string> };
    const all = [...project.files.values()].join('\n');
    expect(all).toContain('"FontFace"');
    expect(all).toContain('Nunito.json');
    expect(all).toContain('ExtraBold');
    const legacy = bundle([...root, {
      id: 'game/startergui/label', className: 'TextLabel',
      name: 'Label', parentId: 'game/startergui',
      properties: {
        Text: 'Halo',
        Font: {
          $type: 'Enum', value: { enum: 'Font', name: 'GothamBold' },
        },
      },
    }]);
    const reimported = bundle([...root, {
      id: 'game/startergui/label', className: 'TextLabel',
      name: 'Label', parentId: 'game/startergui',
      properties: {
        Text: 'Halo',
        FontFace: {
          $type: 'Font',
          value: {
            family: 'rbxasset://fonts/families/GothamSSm.json',
            weight: 'Bold', style: 'Normal',
          },
        },
      },
    }]);
    expect(compareBundles(legacy, reimported).errors).toEqual([]);
  });

  it('exporter emit FontFace typed, bukan downgrade legacy', () => {
    const exporter = readFileSync(
      'tools/exporter/export.luau').toString();
    expect(exporter).toContain('["$type"] = "Font"');
    expect(exporter).toContain('weight = value.Weight.Name');
    expect(exporter).not.toContain('FontFace diekspor sebagai Font');
  });
});

describe('slice53 ScrollBarInset Luau mirror', () => {
  it('AbsoluteWindowSize + AbsoluteSize/Position anak '
    + 'mengikuti inset Always/ScrollBar/Left', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local function scroll(name, canvasY, mode, pos)
        local sf = Instance.new("ScrollingFrame")
        sf.Name = name
        sf.Size = UDim2.new(0, 200, 0, 100)
        sf.CanvasSize = UDim2.new(0, 0, 0, canvasY)
        sf.ScrollBarThickness = 10
        sf.VerticalScrollBarInset = mode
        sf.VerticalScrollBarPosition = pos
        sf.Parent = gui
        local kid = Instance.new("Frame")
        kid.Size = UDim2.new(1, 0, 0, 50)
        kid.Parent = sf
        return sf, kid
      end
      local bar, barKid = scroll("Bar", 200,
        Enum.ScrollBarInset.ScrollBar,
        Enum.VerticalScrollBarPosition.Right)
      local always, alwaysKid = scroll("Always", 50,
        Enum.ScrollBarInset.Always,
        Enum.VerticalScrollBarPosition.Right)
      local fit, fitKid = scroll("Fit", 50,
        Enum.ScrollBarInset.ScrollBar,
        Enum.VerticalScrollBarPosition.Right)
      local left, leftKid = scroll("Left", 200,
        Enum.ScrollBarInset.ScrollBar,
        Enum.VerticalScrollBarPosition.Left)
      record("inset",
        bar.AbsoluteWindowSize.X, barKid.AbsoluteSize.X,
        barKid.AbsolutePosition.X,
        always.AbsoluteWindowSize.X, alwaysKid.AbsoluteSize.X,
        fit.AbsoluteWindowSize.X, fitKid.AbsoluteSize.X,
        left.AbsoluteWindowSize.X, leftKid.AbsoluteSize.X,
        leftKid.AbsolutePosition.X)
      -- Pindah sisi runtime: posisi anak ikut (computedKeys).
      bar.VerticalScrollBarPosition =
        Enum.VerticalScrollBarPosition.Left
      record("moved", barKid.AbsolutePosition.X,
        barKid.AbsoluteSize.X)
    `, 'slice53');
    // Bar: window 190 anak 190 x0. Always kanvas muat:
    // tetap 190. Fit ScrollBar muat: 200 penuh. Left:
    // anak 190 bergeser x10.
    expect(records[0]).toEqual([
      'inset', 190, 190, 0, 190, 190, 200, 200, 190, 190, 10,
    ]);
    expect(records[1]).toEqual(['moved', 10, 190]);
  });

  it('inset ScrollBar AutomaticCanvasSize dari extent '
    + 'efektif, bukan CanvasSize authored (Dot PR125 R1)',
  async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local function auto(name, canvasY, kidH)
        local sf = Instance.new("ScrollingFrame")
        sf.Name = name
        sf.Size = UDim2.new(0, 200, 0, 100)
        sf.CanvasSize = UDim2.new(0, 0, 0, canvasY)
        sf.AutomaticCanvasSize = Enum.AutomaticSize.Y
        sf.ScrollBarThickness = 10
        sf.VerticalScrollBarInset = Enum.ScrollBarInset.ScrollBar
        sf.Parent = gui
        local kid = Instance.new("Frame")
        kid.Size = UDim2.new(1, 0, 0, kidH)
        kid.Parent = sf
        return sf, kid
      end
      local over, overKid = auto("Over", 0, 240)
      local fit, fitKid = auto("Fit", 0, 50)
      local big, bigKid = auto("Big", 500, 50)
      record("auto",
        over.AbsoluteWindowSize.X, overKid.AbsoluteSize.X,
        over.AbsoluteCanvasSize.Y,
        fit.AbsoluteWindowSize.X, fitKid.AbsoluteSize.X,
        big.AbsoluteWindowSize.X, bigKid.AbsoluteSize.X)
    `, 'slice53-auto');
    // Anak 240 meluap walau CanvasSize kosong: window 190.
    // Anak muat: 200 penuh, CanvasSize authored 500 diabaikan
    // pada sumbu auto.
    expect(records[0]).toEqual([
      'auto', 190, 190, 240, 200, 200, 200, 200,
    ]);
  });
});

describe('slice55 r2 toggle ZIndexBehavior saat mengetik '
  + '(Dot PR127 R1 P2)', () => {
  it('Sibling<->Global: fokus logis, draft ClearTextOnFocus, '
    + 'dan seleksi bertahan tanpa FocusLost/Focused sintetis',
  () => {
    const container = installFakeDom();
    const events: unknown[][] = [];
    const hud = new DomHud(container as unknown as HTMLElement, {
      onButtonClick: () => {},
      onTextBox: (...args) => events.push(args),
    });
    const make = (behavior: string): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Gui', {
        Enabled: true, ZIndexBehavior: enumV(behavior),
      }, [
        node('plain', 'Frame', 'Plain', {
          ...baseProps, Position: udim2(0, 10, 0, 10),
          Size: udim2(0, 300, 0, 100),
        }, [
          node('box', 'TextBox', 'Box', {
            ...baseProps, Position: udim2(0, 5, 0, 5),
            Size: udim2(0, 240, 0, 44), Text: 'awal',
            TextColor3: color(1, 1, 1), TextSize: 18,
            ClearTextOnFocus: true, TextEditable: true,
            MultiLine: false, CursorPosition: -1,
            SelectionStart: -1, FocusSeq: 0, FocusAction: '',
          }),
        ]),
      ])],
      world: [],
    });
    hud.update(make('Sibling'), { width: 960, height: 640 });
    const editor = hud.textEditorFor('box') as unknown as FakeElement;
    const wrapper = hud.elementFor('box') as unknown as FakeElement;
    expect(wrapper.parent?.dataset.instanceId).toBe('plain');
    editor.focus();
    // ClearTextOnFocus: fokus pertama mengosongkan 'awal'.
    expect(editor.value).toBe('');
    editor.value = 'draft!';
    editor.setSelectionRange(1, 4, 'backward');
    editor.dispatch('input');
    const eventsBefore = events.length;
    const doc = (globalThis as {
      document: { activeElement: unknown };
    }).document;
    expect(doc.activeElement).toBe(editor);

    // Toggle ke Global: wrapper TextBox pindah DOM ke akar
    // ScreenGui; blur akibat pindah bukan FocusLost logis
    // dan refocus bukan Focused baru (draft tidak ter-clear).
    hud.update(make('Global'), { width: 960, height: 640 });
    expect(wrapper.parent?.dataset.instanceId).toBe('gui');
    expect(events.length).toBe(eventsBefore);
    expect(editor.value).toBe('draft!');
    expect(editor.selectionStart).toBe(1);
    expect(editor.selectionEnd).toBe(4);
    expect(editor.selectionDirection).toBe('backward');
    expect(doc.activeElement).toBe(editor);

    // Toggle balik ke Sibling: sama, tanpa event sintetis.
    hud.update(make('Sibling'), { width: 960, height: 640 });
    expect(wrapper.parent?.dataset.instanceId).toBe('plain');
    expect(events.length).toBe(eventsBefore);
    expect(editor.value).toBe('draft!');
    expect(editor.selectionStart).toBe(1);
    expect(editor.selectionEnd).toBe(4);
    expect(editor.selectionDirection).toBe('backward');
    expect(doc.activeElement).toBe(editor);

    // Blur nyata sesudah toggle tetap FocusLost sekali.
    editor.blur();
    expect(events.length).toBe(eventsBefore + 1);
    expect(events.at(-1)?.[1]).toBe('focusLost');
    expect(events.at(-1)?.[2]).toBe('draft!');
  });
});
