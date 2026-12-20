import { afterEach, describe, expect, it } from 'vitest';
import type {
  BundleInstance, BundleScript, PlaytestBundle,
} from '../src/bundle/validateBundle';
import {
  PlaytestContexts, type GuiNode, type GuiSnapshot,
} from '../src/luau/DataModel';
import {
  DomHud, fontWeightCss, parseRichText,
} from '../src/gui/DomHud';

/**
 * V9 HUD ScreenGui parity (issue #42): viewport GUI host
 * sebenarnya (MAIN Desa tidak keluar layar), replikasi
 * server->client (RemoteEvent runtime Kebun, kartu Pesanan),
 * border transparan, UIStroke Enabled/Contextual, font tebal,
 * outline teks, RichText aman, AutomaticSize/constraint,
 * UIListLayout Wraps, UIGridLayout StartCorner, ScrollingFrame.
 */

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  type = '';
  scrollLeft = 0;
  scrollTop = 0;
  #text = '';
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.#text +
      this.children.map((child) => child.textContent).join('');
  }
  set textContent(value: string) {
    this.#text = value;
    for (const child of this.children) child.parent = null;
    this.children = [];
  }
  appendChild(child: FakeElement): FakeElement {
    child.remove();
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  addEventListener(name: string, fn: (e: unknown) => void): void {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  scrollTo(x: number, y: number): void {
    this.scrollLeft = x;
    this.scrollTop = y;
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
  };
  cleanups.push(() => {
    delete (globalThis as { document?: unknown }).document;
  });
  return container;
}

function makeHud(container: FakeElement): DomHud {
  return new DomHud(container as unknown as HTMLElement, {
    onButtonClick: () => {},
  });
}

function el(hud: DomHud, id: string): FakeElement {
  const found = hud.elementFor(id) as unknown as FakeElement | undefined;
  if (!found) throw new Error(`element ${id} tidak ada`);
  return found;
}

function node(
  id: string,
  className: string,
  name: string,
  props: GuiNode['props'] = {},
  children: GuiNode[] = [],
): GuiNode {
  return { id, className, name, props, children };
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
const enumV = (name: string) => ({ __enum: name });

const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  { id: 'game/startergui', className: 'StarterGui', name: 'StarterGui', parentId: 'game' },
  {
    id: 'game/replicatedstorage', className: 'ReplicatedStorage',
    name: 'ReplicatedStorage', parentId: 'game',
  },
  {
    id: 'game/serverstorage', className: 'ServerStorage',
    name: 'ServerStorage', parentId: 'game',
  },
  {
    id: 'game/workspace/server-script', className: 'Script',
    name: 'ServerScript', parentId: 'game/workspace',
  },
  {
    id: 'game/workspace/client-script', className: 'LocalScript',
    name: 'ClientScript', parentId: 'game/workspace',
  },
];

function bundle(
  instances: BundleInstance[] = root,
  scripts: BundleScript[] = [],
): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'V9Fixture',
      exportedAt: '2026-12-14T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts,
    assets: [],
  };
}

async function contexts(
  records: unknown[][],
  options: {
    guiViewport?: { width: number; height: number };
    instances?: BundleInstance[];
  } = {},
  scripts: BundleScript[] = [],
): Promise<PlaytestContexts> {
  const { instances, ...rest } = options;
  const ctx = await PlaytestContexts.create(
    bundle(instances ?? root, scripts), {
      hostFunctions: {
        record: (...args: unknown[]) => records.push(args),
      },
      ...rest,
    });
  cleanups.push(() => ctx.destroy());
  return ctx;
}

describe('V9 viewport GUI host', () => {
  it('AbsoluteSize = view sebenarnya; layout offset MAIN di dalam layar', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, {
      guiViewport: { width: 960, height: 526 },
    });
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local frame = Instance.new("Frame")
      frame.Size = UDim2.new(1, 0, 1, 0)
      frame.Parent = gui
      local play = Instance.new("TextButton")
      play.Text = "MAIN"
      play.Size = UDim2.new(0, 210, 0, 72)
      play.AnchorPoint = Vector2.new(0.5, 0.5)
      play.Parent = frame
      local function layout()
        local W = frame.AbsoluteSize.X
        local H = frame.AbsoluteSize.Y
        local rowY = math.clamp(H * 0.78, 300, H - 60)
        play.Position = UDim2.new(0, W / 2, 0, rowY)
        record("layout", W, H, play.AbsolutePosition.X,
          play.AbsolutePosition.Y, gui.AbsoluteSize.X)
      end
      frame:GetPropertyChangedSignal("AbsoluteSize"):Connect(layout)
      layout()
      record("camera", workspace.CurrentCamera.ViewportSize.X,
        workspace.CurrentCamera.ViewportSize.Y)
    `, 'v9-viewport');
    await ctx.step(1 / 60);
    // MAIN di tengah-x, y di dalam 526 (bukan 562 asumsi 720).
    const layout = records.find((r) => r[0] === 'layout');
    expect(layout?.[1]).toBe(960);
    expect(layout?.[2]).toBe(526);
    expect(layout?.[3]).toBe(375);
    expect(layout?.[4] as number).toBeCloseTo(374.28);
    expect(layout?.[5]).toBe(960);
    expect(records).toContainEqual(['camera', 960, 526]);
    // Resize host: sinyal AbsoluteSize fire, layout jalan lagi.
    await ctx.setGuiViewport(800, 400);
    await ctx.step(1 / 60);
    const resized = records.filter((r) => r[0] === 'layout').at(-1);
    expect(resized?.[1]).toBe(800);
    expect(resized?.[2]).toBe(400);
    expect(resized?.[3]).toBe(295);
    expect(resized?.[4]).toBe(276);
  });

  it('default Roblox: TextSize 8, ZIndexBehavior Global, UIStroke Enabled, SortOrder Name', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local label = Instance.new("TextLabel")
      local gui = Instance.new("ScreenGui")
      local stroke = Instance.new("UIStroke")
      local list = Instance.new("UIListLayout")
      local grid = Instance.new("UIGridLayout")
      local button = Instance.new("TextButton")
      record("defaults", label.TextSize, gui.ZIndexBehavior.Name,
        stroke.Enabled, list.SortOrder.Name,
        list.HorizontalAlignment.Name, grid.SortOrder.Name,
        button.Active, label.BorderSizePixel)
    `, 'v9-defaults');
    await ctx.step(1 / 60);
    expect(records).toContainEqual([
      'defaults', 8, 'Global', true, 'Name', 'Left', 'Name', true, 1,
    ]);
  });

  it('slice55 ZIndexBehavior: snapshot Luau -> DomHud Global, '
    + 'switch Sibling runtime ikut snapshot berikutnya', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "ZGui"
      local a = Instance.new("Frame")
      a.Name = "A"
      a.ZIndex = 1
      a.Position = UDim2.new(0, 50, 0, 60)
      a.Size = UDim2.new(0, 200, 0, 200)
      a.BorderSizePixel = 0
      a.Parent = gui
      local label = Instance.new("TextLabel")
      label.Name = "ALabel"
      label.ZIndex = 10
      label.Position = UDim2.new(0, 10, 0, 10)
      label.Size = UDim2.new(0, 100, 0, 40)
      label.BorderSizePixel = 0
      label.Parent = a
      local b = Instance.new("Frame")
      b.Name = "B"
      b.ZIndex = 5
      b.Size = UDim2.new(0, 200, 0, 200)
      b.BorderSizePixel = 0
      b.Parent = gui
      gui.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
    `, 'slice55-zindex-create');
    await ctx.step(1 / 60);
    const container = installFakeDom();
    const hud = makeHud(container);
    const byName = (nodes: GuiNode[], name: string):
      GuiNode | undefined => {
      for (const n of nodes) {
        if (n.name === name) return n;
        const inner = byName(n.children, name);
        if (inner) return inner;
      }
      return undefined;
    };
    let snapshot = await ctx.client.guiSnapshot();
    const guiNode = byName(snapshot.screen, 'ZGui');
    expect(guiNode?.props.ZIndexBehavior)
      .toEqual({ __enum: 'Global' });
    hud.update(snapshot, { width: 800, height: 600 });
    const labelId = byName(snapshot.screen, 'ALabel')!.id;
    const bId = byName(snapshot.screen, 'B')!.id;
    // Global: label (Z10) paint di atas B (Z5) lintas subtree.
    expect(Number(el(hud, labelId).style.zIndex))
      .toBeGreaterThan(Number(el(hud, bId).style.zIndex));
    expect(el(hud, labelId).style.left).toBe('60px');
    await ctx.client.run(`
      game:GetService("Players").LocalPlayer.PlayerGui
        .ZGui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
    `, 'slice55-zindex-sibling');
    await ctx.step(1 / 60);
    snapshot = await ctx.client.guiSnapshot();
    expect(byName(snapshot.screen, 'ZGui')
      ?.props.ZIndexBehavior).toEqual({ __enum: 'Sibling' });
    hud.update(snapshot, { width: 800, height: 600 });
    // Sibling: z-index authored, koordinat relatif A.
    expect(el(hud, labelId).style.zIndex).toBe('10');
    expect(el(hud, bId).style.zIndex).toBe('5');
    expect(el(hud, labelId).style.left).toBe('10px');
    expect(el(hud, labelId).parent?.dataset.name).toBe('A');
  });
});

describe('V9 replikasi server->client', () => {
  it('RemoteEvent + Folder runtime server terlihat client; WaitForChild bangun; kartu GUI server tampil', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, {}, [
      {
        instanceId: 'game/workspace/server-script',
        runContext: 'server',
        source: `
          local shared = game:GetService("ReplicatedStorage")
          local folder = Instance.new("Folder")
          folder.Name = "KebunWarung"
          folder.Parent = shared
          local action = Instance.new("RemoteEvent")
          action.Name = "KebunAction"
          action.Parent = folder
          local state = Instance.new("RemoteEvent")
          state.Name = "KebunState"
          state.Parent = folder
          action.OnServerEvent:Connect(function(player, what)
            record("server-action", what)
            state:FireClient(player, "Pesanan: Ibu Ani")
          end)
          local gui = Instance.new("ScreenGui")
          gui.Name = "ServerGui"
          local card = Instance.new("Frame")
          card.Name = "OrderCard"
          card.BackgroundColor3 = Color3.fromRGB(255, 250, 235)
          card.Size = UDim2.new(0, 280, 0, 90)
          card.Parent = gui
          gui.Parent = game:GetService("Players")
            :GetPlayers()[1].PlayerGui
        `,
      },
      {
        instanceId: 'game/workspace/client-script',
        runContext: 'client',
        source: `
          local shared = game:GetService("ReplicatedStorage")
            :WaitForChild("KebunWarung")
          local action = shared:WaitForChild("KebunAction")
          local state = shared:WaitForChild("KebunState")
          state.OnClientEvent:Connect(function(text)
            record("client-state", text)
          end)
          record("client-ready", action.ClassName)
          action:FireServer("SelectSeed")
        `,
      },
    ]);
    await ctx.runBundleScripts();
    for (let i = 0; i < 10; i++) await ctx.step(1 / 60);
    expect(records).toContainEqual(['client-ready', 'RemoteEvent']);
    expect(records).toContainEqual(['server-action', 'SelectSeed']);
    expect(records).toContainEqual(['client-state', 'Pesanan: Ibu Ani']);
    const snapshot = await ctx.client.guiSnapshot();
    const serverGui = snapshot.screen.find((n) => n.name === 'ServerGui');
    expect(serverGui?.children[0]?.name).toBe('OrderCard');
  });

  it('ServerStorage tidak tereplikasi; destroy server menghapus salinan client', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.server.run(`
      local secret = Instance.new("Folder")
      secret.Name = "Secret"
      secret.Parent = game:GetService("ServerStorage")
      local part = Instance.new("Part")
      part.Name = "ReplicatedPart"
      part.Position = Vector3.new(1, 2, 3)
      part.Parent = workspace
      part:SetAttribute("Quest", "berry")
    `, 'v9-repl-create');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("client-sees",
        game:GetService("ServerStorage"):FindFirstChild("Secret") == nil,
        workspace:FindFirstChild("ReplicatedPart") ~= nil,
        workspace.ReplicatedPart:GetAttribute("Quest"),
        workspace.ReplicatedPart.Position.Y)
    `, 'v9-repl-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['client-sees', true, true, 'berry', 2]);
    await ctx.server.run(
      'workspace.ReplicatedPart:Destroy()', 'v9-repl-destroy',
    );
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("client-after-destroy",
        workspace:FindFirstChild("ReplicatedPart") == nil)
    `, 'v9-repl-check2');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['client-after-destroy', true]);
  });
});

describe('V9 DomHud styling parity', () => {
  it('border mengikuti BackgroundTransparency; UIStroke Enabled/Contextual', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snapshot: GuiSnapshot = {
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('title', 'TextLabel', 'Title', {
          Text: 'Desa Hijau Asri', Size: udim2(0, 400, 0, 72),
          BackgroundTransparency: 1, BorderSizePixel: 1,
          BorderColor3: color(0.106, 0.165, 0.208),
          Font: enumV('FredokaOne'), TextScaled: true,
          TextStrokeTransparency: 0.55, TextStrokeColor3: color(0, 0, 0),
          TextColor3: color(1, 1, 1),
          Visible: true,
        }),
        node('card', 'Frame', 'OrderCard', {
          Position: udim2(0, 0, 0, 100), Size: udim2(0, 280, 0, 90),
          BackgroundColor3: color(1, 0.98, 0.92),
          BackgroundTransparency: 0.08, BorderSizePixel: 0,
          Visible: true,
        }, [
          node('seed-stroke', 'UIStroke', 'Stroke', {
            Enabled: false, Color: color(0, 0.6, 0), Thickness: 3,
            Transparency: 0, ApplyStrokeMode: enumV('Contextual'),
          }),
        ]),
        node('seed', 'TextButton', 'Seed', {
          Text: 'Kangkung', Position: udim2(0, 300, 0, 100),
          Size: udim2(0, 120, 0, 60), BackgroundTransparency: 0,
          BorderSizePixel: 0, Font: enumV('GothamBold'),
          TextSize: 18, Visible: true,
        }, [
          node('seed-stroke2', 'UIStroke', 'Stroke', {
            Enabled: true, Color: color(0, 0.6, 0), Thickness: 2,
            Transparency: 0, ApplyStrokeMode: enumV('Contextual'),
          }),
        ]),
      ])],
      world: [],
    };
    hud.update(snapshot, { width: 960, height: 526 });
    const title = el(hud, 'title');
    // Label transparan: border alpha 0, bukan kotak gelap.
    expect(title.style.border).toContain('rgba(27,42,53,0)');
    expect(title.style.fontWeight).toBe('700');
    expect(title.style.webkitTextStroke).toContain('rgba(0,0,0,0.449');
    expect(Number.parseFloat(title.style.fontSize ?? '0'))
      .toBeGreaterThan(40);
    // UIStroke Enabled=false: tidak ada stroke hijau.
    expect(el(hud, 'card').style.border).toBe('none');
    // UIStroke Contextual di teks: outline huruf, bukan kotak.
    const seed = el(hud, 'seed');
    expect(seed.style.border).toBe('none');
    expect(seed.style.webkitTextStroke).toContain('2px');
    expect(seed.style.fontWeight).toBe('700');
    expect(fontWeightCss('FredokaOne')).toBe('700');
    expect(fontWeightCss('Gotham')).toBe('400');
  });

  it('RichText aman: span textContent, tag asing dibuang', () => {
    expect(parseRichText('<b>Halo</b> <font color="#ff0000">merah</font>'))
      .toEqual([
        { text: 'Halo', bold: true },
        { text: ' ' },
        { text: 'merah', color: '#ff0000' },
      ]);
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('l', 'TextLabel', 'L', {
          Text: '<b>Pesanan</b><script>alert(1)</script>',
          RichText: true, Size: udim2(0, 300, 0, 40), Visible: true,
        }),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    const label = el(hud, 'l');
    expect(label.textContent).toContain('Pesanan');
    // Span di dalam satu wrapper paragraf inline (Dot
    // PR113 R1 P2), bukan flex item anak langsung label.
    expect(label.children).toHaveLength(1);
    const paragraph = label.children[0]!;
    expect(paragraph.dataset.richParagraph).toBe('1');
    expect(paragraph.children[0]?.style.fontWeight).toBe('700');
    expect(paragraph.children.every((c) => c.tagName === 'span'))
      .toBe(true);
  });

  it('AutomaticSize + constraint + Wraps + grid StartCorner + ScrollingFrame', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const item = (id: string, name: string) => node(id, 'Frame', name, {
      Size: udim2(0, 80, 0, 30), Visible: true,
    });
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('auto', 'Frame', 'Auto', {
          Size: udim2(0, 10, 0, 10), AutomaticSize: enumV('XY'),
          Visible: true,
        }, [
          node('auto-layout', 'UIListLayout', 'Layout', {
            FillDirection: enumV('Vertical'), Padding: udim(0, 5),
            SortOrder: enumV('Name'),
          }),
          item('a1', 'A'), item('a2', 'B'),
        ]),
        node('wrap', 'Frame', 'Wrap', {
          Position: udim2(0, 0, 0, 100), Size: udim2(0, 200, 0, 100),
          Visible: true,
        }, [
          node('wrap-layout', 'UIListLayout', 'Layout', {
            FillDirection: enumV('Horizontal'), Padding: udim(0, 10),
            Wraps: true, SortOrder: enumV('Name'),
          }),
          item('w1', 'A'), item('w2', 'B'), item('w3', 'C'),
        ]),
        node('grid', 'Frame', 'Grid', {
          Position: udim2(0, 300, 0, 0), Size: udim2(0, 220, 0, 220),
          Visible: true,
        }, [
          node('grid-layout', 'UIGridLayout', 'Layout', {
            CellSize: udim2(0, 100, 0, 50),
            CellPadding: udim2(0, 10, 0, 10),
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('Name'),
            StartCorner: enumV('BottomRight'),
          }),
          item('g1', 'A'), item('g2', 'B'), item('g3', 'C'),
        ]),
        node('scroll', 'ScrollingFrame', 'Scroll', {
          Position: udim2(0, 0, 0, 300), Size: udim2(0, 200, 0, 100),
          CanvasSize: udim2(0, 0, 0, 400), ScrollingEnabled: true,
          Visible: true,
        }, [
          node('scroll-child', 'Frame', 'Child', {
            Position: udim2(0, 0, 0.5, 0), Size: udim2(1, 0, 0, 50),
            Visible: true,
          }),
        ]),
        node('aspect', 'Frame', 'Aspect', {
          Position: udim2(0, 600, 0, 0), Size: udim2(0, 200, 0, 200),
          Visible: true,
        }, [
          node('aspect-c', 'UIAspectRatioConstraint', 'C', {
            AspectRatio: 2, DominantAxis: enumV('Width'),
          }),
          node('size-c', 'UISizeConstraint', 'S', {
            MaxSize: vec2(120, 999), MinSize: vec2(0, 0),
          }),
        ]),
      ])],
      world: [],
    }, { width: 960, height: 600 });
    // AutomaticSize XY dari list vertikal 80x(30+5+30). (visual +2 border Outline slice49).
    expect(el(hud, 'auto').style.width).toBe('82px');
    expect(el(hud, 'auto').style.height).toBe('67px');
    // Wraps: item ketiga turun baris. slice55 Global datar:
    // top absolut = wrap y=100 + baris 40 - outset 1.
    expect(el(hud, 'w3').style.left).toBe('-1px');
    expect(el(hud, 'w3').style.top).toBe('139px');
    // StartCorner BottomRight: A di kanan-bawah grid 2x2
    // (absolut: grid x=300 + sel 110 - outset 1).
    expect(el(hud, 'g1').style.left).toBe('409px');
    expect(el(hud, 'g1').style.top).toBe('59px');
    // ScrollingFrame: overflow auto, anak terhadap CanvasSize 400.
    expect(el(hud, 'scroll').style.overflowX).toBe('auto');
    expect(el(hud, 'scroll').style.overflowY).toBe('auto');
    expect(el(hud, 'scroll-child').style.top).toBe('199px');
    // UISizeConstraint 120 lalu aspect 2:1 -> 120x60.
    expect(el(hud, 'aspect').style.width).toBe('122px');
    expect(el(hud, 'aspect').style.height).toBe('62px');
  });
});

describe('V9 fix loop1 Dot PR47', () => {
  it('delta per-property: state lokal client tidak ditimpa update server lain', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.server.run(`
      local gui = Instance.new("ScreenGui")
      gui.Name = "QuestGui"
      local label = Instance.new("TextLabel")
      label.Name = "QuestLabel"
      label.Text = "A"
      label.Parent = gui
      gui.Parent = game:GetService("Players"):GetPlayers()[1].PlayerGui
      label:SetAttribute("Quest", "berry")
      label:AddTag("ServerTag")
    `, 'v9-delta-create');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      local label = game:GetService("Players").LocalPlayer.PlayerGui
        .QuestGui.QuestLabel
      label.Visible = false
      label:SetAttribute("LocalOnly", "keep")
      label:AddTag("LocalTag")
    `, 'v9-delta-local');
    await ctx.step(1 / 60);
    // Server hanya mengubah Text + atribut Quest + tag server.
    await ctx.server.run(`
      local label = game:GetService("Players"):GetPlayers()[1]
        .PlayerGui.QuestGui.QuestLabel
      label.Text = "B"
      label:SetAttribute("Quest", nil)
      label:RemoveTag("ServerTag")
    `, 'v9-delta-update');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      local label = game:GetService("Players").LocalPlayer.PlayerGui
        .QuestGui.QuestLabel
      record("delta", label.Text, label.Visible,
        label:GetAttribute("Quest"), label:GetAttribute("LocalOnly"),
        label:HasTag("ServerTag"), label:HasTag("LocalTag"))
    `, 'v9-delta-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(
      ['delta', 'B', false, null, 'keep', false, true],
    );
  });

  it('instance bundle tereplikasi yang di-destroy server sebelum update pertama hilang di client', async () => {
    const records: unknown[][] = [];
    const instances: BundleInstance[] = [
      ...root,
      {
        id: 'game/workspace/bundle-part', className: 'Part',
        name: 'BundlePart', parentId: 'game/workspace',
      },
      {
        id: 'game/workspace/bundle-model', className: 'Model',
        name: 'BundleModel', parentId: 'game/workspace',
      },
      {
        id: 'game/workspace/bundle-model/child', className: 'Part',
        name: 'BundleChild', parentId: 'game/workspace/bundle-model',
      },
    ];
    const ctx = await contexts(records, { instances });
    await ctx.server.run(`
      workspace.BundlePart:Destroy()
      workspace.BundleModel:Destroy()
    `, 'v9-bundle-destroy');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("bundle-gone",
        workspace:FindFirstChild("BundlePart") == nil,
        workspace:FindFirstChild("BundleModel") == nil)
    `, 'v9-bundle-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['bundle-gone', true, true]);
  });

  it('batch phases: reparent keluar parent yang di-remove selamat; Ref baru fire sinyal', async () => {
    const records: unknown[][] = [];
    const instances: BundleInstance[] = [
      ...root,
      {
        id: 'game/workspace/old-model', className: 'Model',
        name: 'OldModel', parentId: 'game/workspace',
      },
      {
        id: 'game/workspace/old-model/keep', className: 'Part',
        name: 'KeepPart', parentId: 'game/workspace/old-model',
      },
    ];
    const ctx = await contexts(records, { instances });
    await ctx.server.run(`
      local holder = Instance.new("ObjectValue")
      holder.Name = "Holder"
      holder.Parent = workspace
    `, 'v9-batch-create');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      local holder = workspace.Holder
      holder:GetPropertyChangedSignal("Value"):Connect(function()
        record("ref-signal", holder.Value and holder.Value.Name)
      end)
      holder.Changed:Connect(function(value)
        record("ref-changed", value and value.Name)
      end)
    `, 'v9-batch-connect');
    await ctx.step(1 / 60);
    // Satu batch: anak pindah keluar, parent lama destroy, target
    // Ref baru dibuat + di-assign.
    await ctx.server.run(`
      local keep = workspace.OldModel.KeepPart
      keep.Parent = workspace
      workspace.OldModel:Destroy()
      local target = Instance.new("Part")
      target.Name = "NewTarget"
      target.Parent = workspace
      workspace.Holder.Value = target
    `, 'v9-batch-apply');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("batch",
        workspace:FindFirstChild("OldModel") == nil,
        workspace:FindFirstChild("KeepPart") ~= nil,
        workspace.Holder.Value and workspace.Holder.Value.Name)
    `, 'v9-batch-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['batch', true, true, 'NewTarget']);
    expect(records).toContainEqual(['ref-signal', 'NewTarget']);
    expect(records).toContainEqual(['ref-changed', 'NewTarget']);
  });

  it('AbsoluteSize/Position Luau sinkron layout DomHud (padding/list/grid/auto/constraint/scroll)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, {
      guiViewport: { width: 800, height: 600 },
    });
    await ctx.client.run(`
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local function frame(parent, name, w, h)
        local f = Instance.new("Frame")
        f.Name = name
        f.Size = UDim2.new(0, w, 0, h)
        f.Parent = parent
        return f
      end
      -- Padding + UIListLayout SortOrder LayoutOrder.
      local listBox = frame(gui, "ListBox", 400, 300)
      local pad = Instance.new("UIPadding")
      pad.PaddingTop = UDim.new(0, 10)
      pad.PaddingBottom = UDim.new(0, 10)
      pad.PaddingLeft = UDim.new(0, 10)
      pad.PaddingRight = UDim.new(0, 10)
      pad.Parent = listBox
      local list = Instance.new("UIListLayout")
      list.SortOrder = Enum.SortOrder.LayoutOrder
      list.Padding = UDim.new(0, 5)
      list.Parent = listBox
      local a = frame(listBox, "A", 100, 40)
      a.LayoutOrder = 2
      local b = frame(listBox, "B", 50, 20)
      b.LayoutOrder = 1
      record("list", b.AbsolutePosition.X, b.AbsolutePosition.Y,
        a.AbsolutePosition.X, a.AbsolutePosition.Y,
        a.AbsoluteSize.X, a.AbsoluteSize.Y)
      -- AutomaticSize teks (estimasi DomHud yang sama).
      local label = Instance.new("TextLabel")
      label.Text = "Halo"
      label.TextSize = 20
      label.AutomaticSize = Enum.AutomaticSize.XY
      label.Parent = gui
      record("auto-text", label.AbsoluteSize.X, label.AbsoluteSize.Y)
      -- AutomaticSize container dari extent list anak.
      local autoBox = frame(gui, "AutoBox", 10, 10)
      autoBox.AutomaticSize = Enum.AutomaticSize.XY
      local autoList = Instance.new("UIListLayout")
      autoList.Padding = UDim.new(0, 5)
      autoList.Parent = autoBox
      frame(autoBox, "I1", 80, 30)
      frame(autoBox, "I2", 60, 30)
      record("auto-box", autoBox.AbsoluteSize.X, autoBox.AbsoluteSize.Y)
      -- UISizeConstraint + UIAspectRatioConstraint.
      local constrained = frame(gui, "Constrained", 100, 80)
      local sizeC = Instance.new("UISizeConstraint")
      sizeC.MaxSize = Vector2.new(60, 30)
      sizeC.Parent = constrained
      local aspect = frame(gui, "Aspect", 100, 100)
      local aspectC = Instance.new("UIAspectRatioConstraint")
      aspectC.AspectRatio = 2
      aspectC.Parent = aspect
      record("constraints", constrained.AbsoluteSize.X,
        constrained.AbsoluteSize.Y, aspect.AbsoluteSize.X,
        aspect.AbsoluteSize.Y)
      -- AspectType ScaleWithParentSize (slice51): batas
      -- parent 400x200, authored 50x50 diabaikan sbg batas.
      local aspectParent = frame(gui, "AspectParent", 400, 200)
      local scaled = frame(aspectParent, "Scaled", 50, 50)
      local scaledC = Instance.new("UIAspectRatioConstraint")
      scaledC.AspectRatio = 2
      scaledC.AspectType = Enum.AspectType.ScaleWithParentSize
      scaledC.Parent = scaled
      record("aspect-scale-parent", scaled.AbsoluteSize.X,
        scaled.AbsoluteSize.Y, scaledC.AspectType.Name)
      scaledC.AspectType = Enum.AspectType.FitWithinMaxSize
      record("aspect-fit-again", scaled.AbsoluteSize.X,
        scaled.AbsoluteSize.Y)
      -- Batas nol eksplisit (Dot PR123 R1 P2): parent
      -- collapse tidak fallback ke authored 50x50.
      scaledC.AspectType = Enum.AspectType.ScaleWithParentSize
      aspectParent.Size = UDim2.new(0, 0, 0, 200)
      record("aspect-collapse-w", scaled.AbsoluteSize.X,
        scaled.AbsoluteSize.Y)
      aspectParent.Size = UDim2.new(0, 400, 0, 0)
      record("aspect-collapse-h", scaled.AbsoluteSize.X,
        scaled.AbsoluteSize.Y)
      aspectParent.Size = UDim2.new(0, 400, 0, 200)
      record("aspect-reexpand", scaled.AbsoluteSize.X,
        scaled.AbsoluteSize.Y)
      -- P3 PR123: FitWithinMaxSize authored 0x50 di Luau
      -- juga bounded 0x0 (sibling pin DomHud fit-zero).
      local fitZero = frame(aspectParent, "FitZero", 0, 50)
      local fitZeroC = Instance.new("UIAspectRatioConstraint")
      fitZeroC.AspectRatio = 2
      fitZeroC.AspectType = Enum.AspectType.FitWithinMaxSize
      fitZeroC.Parent = fitZero
      record("aspect-fit-zero", fitZero.AbsoluteSize.X,
        fitZero.AbsoluteSize.Y)
      -- Frame.Style slice52: padding preset menggeser
      -- AbsolutePosition anak (ChatBlue 15, Custom 0).
      local styledFrame = frame(gui, "Styled", 200, 100)
      styledFrame.Style = Enum.FrameStyle.ChatBlue
      local styledKid = frame(styledFrame, "StyledKid", 50, 50)
      record("frame-style-chat", styledKid.AbsolutePosition.X
        - styledFrame.AbsolutePosition.X,
        styledKid.AbsolutePosition.Y
        - styledFrame.AbsolutePosition.Y,
        styledFrame.Style.Name)
      styledFrame.Style = Enum.FrameStyle.Custom
      record("frame-style-custom", styledKid.AbsolutePosition.X
        - styledFrame.AbsolutePosition.X,
        styledKid.AbsolutePosition.Y
        - styledFrame.AbsolutePosition.Y)
      -- SizeConstraint slice54: parent 400x200, Size
      -- scale 0.5/0.5; XX=200x200, YY=100x100, XY=200x100.
      -- Position scale tetap per sumbu (200,100).
      local scParent = frame(gui, "SCParent", 400, 200)
      local function scKid(name, mode)
        local k = frame(scParent, name, 0, 0)
        k.Size = UDim2.new(0.5, 0, 0.5, 0)
        k.Position = UDim2.new(0.5, 0, 0.5, 0)
        k.SizeConstraint = mode
        return k
      end
      local scXX = scKid("SCXX", Enum.SizeConstraint.RelativeXX)
      local scYY = scKid("SCYY", Enum.SizeConstraint.RelativeYY)
      local scXY = scKid("SCXY", Enum.SizeConstraint.RelativeXY)
      record("size-constraint-xx", scXX.AbsoluteSize.X,
        scXX.AbsoluteSize.Y,
        scXX.AbsolutePosition.X - scParent.AbsolutePosition.X,
        scXX.AbsolutePosition.Y - scParent.AbsolutePosition.Y)
      record("size-constraint-yy", scYY.AbsoluteSize.X,
        scYY.AbsoluteSize.Y)
      record("size-constraint-xy", scXY.AbsoluteSize.X,
        scXY.AbsoluteSize.Y)
      -- Dot PR126 R1 P2: switch SizeConstraint wajib
      -- menotifikasi AbsoluteSize (callback count +
      -- ukuran teramati), bukan hanya terbaca sesudahnya.
      local scNotify, scSeenY = 0, 0
      scXY:GetPropertyChangedSignal("AbsoluteSize")
        :Connect(function()
          scNotify += 1
          scSeenY = scXY.AbsoluteSize.Y
        end)
      scXY.SizeConstraint = Enum.SizeConstraint.RelativeXX
      record("size-constraint-switch", scXY.AbsoluteSize.X,
        scXY.AbsoluteSize.Y, scNotify, scSeenY)
      -- UIGridLayout: sel persis, baris kedua.
      local gridBox = frame(gui, "GridBox", 210, 210)
      gridBox.Position = UDim2.new(0, 0, 0, 320)
      local grid = Instance.new("UIGridLayout")
      grid.CellSize = UDim2.new(0, 50, 0, 50)
      grid.CellPadding = UDim2.new(0, 10, 0, 10)
      grid.FillDirectionMaxCells = 2
      grid.Parent = gridBox
      frame(gridBox, "G1", 5, 5)
      frame(gridBox, "G2", 5, 5)
      local g3 = frame(gridBox, "G3", 5, 5)
      record("grid", g3.AbsoluteSize.X, g3.AbsoluteSize.Y,
        g3.AbsolutePosition.X, g3.AbsolutePosition.Y)
      -- ScrollingFrame: anak terhadap CanvasSize (0,0,2,0).
      local scroll = Instance.new("ScrollingFrame")
      scroll.Size = UDim2.new(0, 200, 0, 100)
      scroll.Position = UDim2.new(0, 420, 0, 0)
      scroll.Parent = gui
      local scrollChild = frame(scroll, "ScrollChild", 0, 0)
      scrollChild.Size = UDim2.new(0.5, 0, 0.25, 0)
      record("scroll", scrollChild.AbsoluteSize.X,
        scrollChild.AbsoluteSize.Y)
    `, 'v9-absolute-layout');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['list', 10, 10, 10, 35, 100, 40]);
    expect(records).toContainEqual(['auto-text', 47, 24]);
    expect(records).toContainEqual(['auto-box', 80, 65]);
    expect(records).toContainEqual(['constraints', 60, 30, 100, 50]);
    expect(records).toContainEqual(
      ['aspect-scale-parent', 400, 200, 'ScaleWithParentSize']);
    expect(records).toContainEqual(['aspect-fit-again', 50, 25]);
    expect(records).toContainEqual(['aspect-collapse-w', 0, 0]);
    expect(records).toContainEqual(['aspect-collapse-h', 0, 0]);
    expect(records).toContainEqual(['aspect-reexpand', 400, 200]);
    expect(records).toContainEqual(['aspect-fit-zero', 0, 0]);
    expect(records).toContainEqual(
      ['frame-style-chat', 15, 15, 'ChatBlue']);
    expect(records).toContainEqual(['frame-style-custom', 0, 0]);
    expect(records).toContainEqual(
      ['size-constraint-xx', 200, 200, 200, 100]);
    expect(records).toContainEqual(
      ['size-constraint-yy', 100, 100]);
    expect(records).toContainEqual(
      ['size-constraint-xy', 200, 100]);
    expect(records).toContainEqual(
      ['size-constraint-switch', 200, 200, 1, 200]);
    expect(records).toContainEqual(['grid', 50, 50, 0, 380]);
    expect(records).toContainEqual(['scroll', 100, 50]);
  });
});

describe('V9 fix loop2 Dot PR47', () => {
  it('delta replica yang di-destroy lokal diabaikan, tidak dialokasi ulang', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.server.run(`
      local label = Instance.new("TextLabel")
      label.Name = "LocalGone"
      label.Text = "A"
      label.Parent = game:GetService("Players"):GetPlayers()[1].PlayerGui
    `, 'v9-missing-create');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      game:GetService("Players").LocalPlayer.PlayerGui.LocalGone:Destroy()
    `, 'v9-missing-destroy-local');
    await ctx.step(1 / 60);
    // Delta Text tanpa metadata create: replica hilang di client.
    await ctx.server.run(`
      local gui = game:GetService("Players"):GetPlayers()[1].PlayerGui
      gui.LocalGone.Text = "B"
      local other = Instance.new("TextLabel")
      other.Name = "OtherLabel"
      other.Parent = gui
    `, 'v9-missing-delta');
    await ctx.step(1 / 60);
    // Reparent sesudahnya juga tidak boleh menghidupkan orphan.
    await ctx.server.run(`
      game:GetService("Players"):GetPlayers()[1].PlayerGui
        .LocalGone.Parent = workspace
    `, 'v9-missing-reparent');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("missing-replica",
        game:GetService("Players").LocalPlayer.PlayerGui
          :FindFirstChild("LocalGone") == nil,
        workspace:FindFirstChild("LocalGone") == nil,
        game:GetService("Players").LocalPlayer.PlayerGui
          :FindFirstChild("OtherLabel") ~= nil)
    `, 'v9-missing-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['missing-replica', true, true, true]);
  });

  it('pending Ref lintas batch: target belum tereplikasi -> nil, lalu resolve + sinyal', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.server.run(`
      local holder = Instance.new("ObjectValue")
      holder.Name = "RefHolder"
      holder.Parent = workspace
      local a = Instance.new("Part")
      a.Name = "TargetA"
      a.Parent = workspace
      holder.Value = a
    `, 'v9-pending-create');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      local holder = workspace.RefHolder
      holder:GetPropertyChangedSignal("Value"):Connect(function()
        record("pending-signal", holder.Value and holder.Value.Name)
      end)
      record("pending-init", holder.Value and holder.Value.Name)
    `, 'v9-pending-connect');
    await ctx.step(1 / 60);
    // B ada di ServerStorage (belum tereplikasi): Value tidak
    // boleh tetap menunjuk A basi.
    await ctx.server.run(`
      local b = Instance.new("Part")
      b.Name = "TargetB"
      b.Parent = game:GetService("ServerStorage")
      workspace.RefHolder.Value = b
    `, 'v9-pending-assign');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("pending-wait",
        workspace.RefHolder.Value and workspace.RefHolder.Value.Name)
    `, 'v9-pending-wait');
    await ctx.step(1 / 60);
    // Batch berikutnya B tereplikasi: pending lama resolve.
    await ctx.server.run(`
      game:GetService("ServerStorage").TargetB.Parent = workspace
    `, 'v9-pending-replicate');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("pending-done",
        workspace.RefHolder.Value and workspace.RefHolder.Value.Name)
    `, 'v9-pending-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['pending-init', 'TargetA']);
    expect(records).toContainEqual(['pending-wait', null]);
    expect(records).toContainEqual(['pending-done', 'TargetB']);
    expect(records).toContainEqual(['pending-signal', 'TargetB']);
  });

  it('pending Ref gugur saat reassign: target lama tereplikasi belakangan tidak menimpa', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.server.run(`
      local holder = Instance.new("ObjectValue")
      holder.Name = "RefHolder2"
      holder.Parent = workspace
      local a = Instance.new("Part")
      a.Name = "KeepA"
      a.Parent = workspace
      holder.Value = a
      local c = Instance.new("Part")
      c.Name = "LateC"
      c.Parent = game:GetService("ServerStorage")
      holder.Value = c
    `, 'v9-pending2-assign');
    await ctx.step(1 / 60);
    // Reassign ke A sebelum C tereplikasi: pending C gugur.
    await ctx.server.run(`
      workspace.RefHolder2.Value = workspace.KeepA
    `, 'v9-pending2-reassign');
    await ctx.step(1 / 60);
    await ctx.server.run(`
      game:GetService("ServerStorage").LateC.Parent = workspace
    `, 'v9-pending2-replicate');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("pending-reassign",
        workspace.RefHolder2.Value and workspace.RefHolder2.Value.Name,
        workspace:FindFirstChild("LateC") ~= nil)
    `, 'v9-pending2-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['pending-reassign', 'KeepA', true]);
  });

  it('atribut Player server tereplikasi ke LocalPlayer client + sinyal', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local player = game:GetService("Players").LocalPlayer
      player:GetAttributeChangedSignal("RagunanStamps"):Connect(function(v)
        record("attr-signal", v)
      end)
      record("attr-init", player:GetAttribute("RagunanStamps"))
    `, 'player-attr-connect');
    await ctx.step(1 / 60);
    await ctx.server.run(`
      local player = game:GetService("Players"):GetPlayers()[1]
      player:SetAttribute("RagunanStamps", 0)
      player:SetAttribute("RagunanPhotos", 0)
    `, 'player-attr-init');
    await ctx.step(1 / 60);
    await ctx.server.run(`
      local player = game:GetService("Players"):GetPlayers()[1]
      player:SetAttribute("RagunanStamps", 1)
    `, 'player-attr-stamp');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      local player = game:GetService("Players").LocalPlayer
      record("attr-after", player:GetAttribute("RagunanStamps"),
        player:GetAttribute("RagunanPhotos"))
    `, 'player-attr-check');
    await ctx.step(1 / 60);
    // Hapus atribut server: client melihat nil, bukan nilai basi.
    await ctx.server.run(`
      local player = game:GetService("Players"):GetPlayers()[1]
      player:SetAttribute("RagunanStamps", nil)
    `, 'player-attr-clear');
    await ctx.step(1 / 60);
    await ctx.client.run(`
      record("attr-cleared",
        game:GetService("Players").LocalPlayer
          :GetAttribute("RagunanStamps"))
    `, 'player-attr-cleared-check');
    await ctx.step(1 / 60);
    expect(records).toContainEqual(['attr-init', null]);
    expect(records).toContainEqual(['attr-signal', 0]);
    expect(records).toContainEqual(['attr-signal', 1]);
    expect(records).toContainEqual(['attr-after', 1, 0]);
    expect(records).toContainEqual(['attr-cleared', null]);
    expect(await ctx.client.playerAttributes()).toEqual({ RagunanPhotos: 0 });
  });
});
