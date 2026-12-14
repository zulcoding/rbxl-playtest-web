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
  options: { guiViewport?: { width: number; height: number } } = {},
  scripts: BundleScript[] = [],
): Promise<PlaytestContexts> {
  const ctx = await PlaytestContexts.create(bundle(root, scripts), {
    hostFunctions: {
      record: (...args: unknown[]) => records.push(args),
    },
    ...options,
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
    expect(label.children[0]?.style.fontWeight).toBe('700');
    expect(label.children.every((c) => c.tagName === 'span')).toBe(true);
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
    // AutomaticSize XY dari list vertikal 80x(30+5+30).
    expect(el(hud, 'auto').style.width).toBe('80px');
    expect(el(hud, 'auto').style.height).toBe('65px');
    // Wraps: item ketiga turun baris.
    expect(el(hud, 'w3').style.left).toBe('0px');
    expect(el(hud, 'w3').style.top).toBe('40px');
    // StartCorner BottomRight: A di kanan-bawah grid 2x2.
    expect(el(hud, 'g1').style.left).toBe('110px');
    expect(el(hud, 'g1').style.top).toBe('60px');
    // ScrollingFrame: overflow auto, anak terhadap CanvasSize 400.
    expect(el(hud, 'scroll').style.overflow).toBe('auto');
    expect(el(hud, 'scroll-child').style.top).toBe('200px');
    // UISizeConstraint 120 lalu aspect 2:1 -> 120x60.
    expect(el(hud, 'aspect').style.width).toBe('120px');
    expect(el(hud, 'aspect').style.height).toBe('60px');
  });
});
