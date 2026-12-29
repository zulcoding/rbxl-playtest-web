import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type {
  BundleInstance,
  BundleScript,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import { CharacterController } from '../src/character/controller';
import { captureLayers, parseCaptureOptions } from '../src/character/captureModes';
import type { Collider } from '../src/character/aabb';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  PlaytestContexts,
  type GuiNode,
  type GuiSnapshot,
} from '../src/luau/DataModel';
import {
  DomHud,
  flexStats,
  resolveFontCss,
  pageLayout,
  parseRichText,
  placeholderHue,
  projectWorldPoint,
  resolveGuiBox,
  retainRichTextSpans,
  transformedDisplayWidths,
} from '../src/gui/DomHud';
import spikegame from './fixtures/spikegame-bundle.json';

/**
 * T09 HUD DOM overlay: PlayerGui clone StarterGui, snapshot GUI
 * client, layout UDim2/AnchorPoint/list/grid/padding, corner/stroke,
 * placeholder ImageLabel, klik tombol -> Luau, tween reaktif,
 * Billboard/Surface proyeksi, Destroy/reset cleanup, XSS textContent.
 * DOM di-fake minimal (environment node, tanpa jsdom): DomHud hanya
 * memakai createElement/appendChild/remove/style/dataset/listener.
 */

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  type = '';
  #text = '';
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.#text;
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
  dispatch(name: string): void {
    for (const fn of this.listeners.get(name) ?? []) {
      fn({ stopPropagation() {} });
    }
  }
  findByName(name: string): FakeElement | undefined {
    if (this.dataset.name === name) return this;
    for (const child of this.children) {
      const found = child.findByName(name);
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
  };
  cleanups.push(() => {
    delete (globalThis as { document?: unknown }).document;
  });
  return container;
}

function makeHud(
  container: FakeElement,
  onButtonClick: (id: string) => void = () => {},
  assetUrl?: (image: string) => string | null,
): DomHud {
  return new DomHud(
    container as unknown as HTMLElement,
    assetUrl ? { onButtonClick, assetUrl } : { onButtonClick },
  );
}

function el(hud: DomHud, id: string): FakeElement {
  const found = hud.elementFor(id) as unknown as FakeElement | undefined;
  if (!found) throw new Error(`element ${id} tidak ada`);
  return found;
}

/** Span RichText di dalam wrapper paragraf inline (Dot
 *  PR113 R1 P2): span bukan lagi anak flex langsung label. */
function richSpans(hud: DomHud, id: string): FakeElement[] {
  const wrap = el(hud, id).children
    .find((c) => c.dataset.richParagraph);
  if (!wrap) throw new Error(`wrapper paragraf ${id} tidak ada`);
  return wrap.children;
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
const udim = (scale: number, offset: number) => ({ __t: 'UDim', v: [scale, offset] });
const color = (r: number, g: number, b: number) => ({ __t: 'Color3', v: [r, g, b] });
const vec2 = (x: number, y: number) => ({ __t: 'Vector2', v: [x, y] });
const enumV = (name: string) => ({ __enum: name });

function bundle(
  instances: BundleInstance[],
  scripts: BundleScript[] = [],
): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'T09Fixture',
      exportedAt: '2026-12-13T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts,
    assets: [],
  };
}

const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  { id: 'game/startergui', className: 'StarterGui', name: 'StarterGui', parentId: 'game' },
  {
    id: 'game/replicatedstorage', className: 'ReplicatedStorage',
    name: 'ReplicatedStorage', parentId: 'game',
  },
];

async function contexts(
  instances: BundleInstance[] = root,
  scripts: BundleScript[] = [],
  records?: unknown[][],
): Promise<PlaytestContexts> {
  const ctx = await PlaytestContexts.create(bundle(instances, scripts), {
    hostFunctions: {
      record: (...args: unknown[]) => records?.push(args),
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

describe('T09 layout murni', () => {
  it('UDim2 scale+offset dan AnchorPoint', () => {
    expect(resolveGuiBox([0.5, 10, 0, 20], [0.25, 0, 0, 40], [0.5, 1], 800, 600))
      .toEqual({ left: 310, top: -20, width: 200, height: 40 });
    expect(resolveGuiBox([1, -116, 0, 16], [0, 100, 0, 64], [0, 0], 390, 700))
      .toEqual({ left: 274, top: 16, width: 100, height: 64 });
  });

  it('placeholder ImageLabel deterministik', () => {
    expect(placeholderHue('a:rbxassetid://1')).toBe(placeholderHue('a:rbxassetid://1'));
    expect(placeholderHue('a:rbxassetid://1')).not.toBe(placeholderHue('b:rbxassetid://2'));
  });

  it('proyeksi: depan terlihat, belakang kamera ditandai behind', () => {
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const front = projectWorldPoint(camera, [0, 0, 0], { width: 800, height: 600 });
    expect(front.behind).toBe(false);
    expect(front.x).toBeCloseTo(400);
    expect(front.y).toBeCloseTo(300);
    expect(front.distance).toBeCloseTo(10);
    const back = projectWorldPoint(camera, [0, 0, 30], { width: 800, height: 600 });
    expect(back.behind).toBe(true);
  });
});

describe('T09 DomHud reconcile', () => {
  it('ScreenGui: DisplayOrder, ZIndex, Visible, Enabled, corner/stroke', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snapshot: GuiSnapshot = {
      screen: [
        node('gui-b', 'ScreenGui', 'B', { DisplayOrder: 2, Enabled: true }, [
          node('label-b', 'TextLabel', 'LabelB', {
            Text: 'B', Position: udim2(0, 10, 0, 10), Size: udim2(0, 100, 0, 40),
            ZIndex: 5, Visible: true, BackgroundColor3: color(1, 0, 0),
            BackgroundTransparency: 0.5, TextColor3: color(1, 1, 1), TextSize: 20,
          }, [
            node('corner', 'UICorner', 'Corner', { CornerRadius: udim(0, 12) }),
            node('stroke', 'UIStroke', 'Stroke', {
              Color: color(0, 0, 1), Thickness: 3, Transparency: 0,
            }),
          ]),
          node('hidden', 'Frame', 'Hidden', { Visible: false }),
        ]),
        node('gui-a', 'ScreenGui', 'A', { DisplayOrder: 1, Enabled: false }),
      ],
      world: [],
    };
    hud.update(snapshot, { width: 800, height: 600 });
    expect(el(hud, 'gui-a').style.display).toBe('none');
    expect(Number(el(hud, 'gui-b').style.zIndex))
      .toBeGreaterThan(Number(el(hud, 'gui-a').style.zIndex));
    const label = el(hud, 'label-b');
    expect(label.textContent).toBe('B');
    expect(label.style.left).toBe('10px');
    // slice55 Global (default): z-index CSS = rank paint
    // lintas subtree (Hidden ZIndex 1 rank 1, LabelB 5 rank 2),
    // bukan ZIndex authored apa adanya.
    expect(label.style.zIndex).toBe('2');
    expect(label.dataset.zIndexBehavior).toBe('Global');
    expect(label.style.borderRadius).toBe('12px');
    expect(label.style.border).toContain('3px');
    expect(label.style.backgroundColor).toContain('0.5');
    expect(label.style.pointerEvents).toBe('none');
    expect(el(hud, 'hidden').style.display).toBe('none');
    // Elemen dipakai ulang pada update berikutnya (identitas stabil).
    hud.update(snapshot, { width: 800, height: 600 });
    expect(el(hud, 'label-b')).toBe(label);
    expect(hud.stats.created).toBe(6);
  });

  it('XSS: Text markup Luau jadi textContent, bukan elemen', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const payload = '<img src=x onerror=alert(1)>';
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('l', 'TextLabel', 'L', { Text: payload, Visible: true }),
      ])],
      world: [],
    }, { width: 400, height: 300 });
    const label = el(hud, 'l');
    expect(label.textContent).toBe(payload);
    expect(label.children).toHaveLength(0);
  });

  it('UIListLayout urut LayoutOrder + UIPadding; UIGridLayout sel', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const item = (id: string, order: number) => node(id, 'Frame', id, {
      Size: udim2(0, 80, 0, 30), LayoutOrder: order, Visible: true,
    });
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('list', 'Frame', 'List', {
          Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 200), Visible: true,
        }, [
          node('pad', 'UIPadding', 'Pad', {
            PaddingTop: udim(0, 10), PaddingLeft: udim(0, 20),
            PaddingBottom: udim(0, 0), PaddingRight: udim(0, 0),
          }),
          node('layout', 'UIListLayout', 'Layout', {
            FillDirection: enumV('Vertical'), Padding: udim(0, 5),
            HorizontalAlignment: enumV('Left'), VerticalAlignment: enumV('Top'),
            SortOrder: enumV('LayoutOrder'),
          }),
          item('second', 2), item('first', 1),
        ]),
        node('grid', 'Frame', 'Grid', {
          Position: udim2(0, 300, 0, 0), Size: udim2(0, 220, 0, 220), Visible: true,
        }, [
          node('glayout', 'UIGridLayout', 'GLayout', {
            CellSize: udim2(0, 100, 0, 50), CellPadding: udim2(0, 10, 0, 10),
            FillDirection: enumV('Horizontal'), SortOrder: enumV('LayoutOrder'),
            FillDirectionMaxCells: 0,
          }),
          item('c1', 1), item('c2', 2), item('c3', 3),
        ]),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    // slice49: border default 1 Outline tumbuh keluar 1px.
    expect(el(hud, 'first').style.left).toBe('19px');
    expect(el(hud, 'first').style.top).toBe('9px');
    expect(el(hud, 'second').style.top).toBe('44px');
    // slice55 Global datar: koordinat CSS anak = absolut
    // terhadap ScreenGui (grid x=300 + sel 110 - outset 1).
    expect(el(hud, 'c2').style.left).toBe('409px');
    expect(el(hud, 'c3').style.left).toBe('299px');
    expect(el(hud, 'c3').style.top).toBe('59px');
    expect(el(hud, 'c3').style.width).toBe('102px');
  });

  it('ImageLabel placeholder tanpa fetch; aset lokal lewat resolver', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {}, (image) =>
      image === 'local/badge.png' ? '/assets/badge.png' : null);
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('cloud', 'ImageLabel', 'Cloud', {
          Image: 'rbxassetid://123', Visible: true,
          Position: udim2(0, 0, 0, 0), Size: udim2(0, 100, 0, 60),
        }),
        node('local', 'ImageLabel', 'Local', {
          Image: 'local/badge.png', Visible: true, ScaleType: enumV('Fit'),
          Position: udim2(0, 0, 0, 80), Size: udim2(0, 100, 0, 60),
        }),
      ])],
      world: [],
    }, { width: 400, height: 300 });
    expect(el(hud, 'cloud').dataset.placeholder).toBe('1');
    expect(el(hud, 'cloud').style.backgroundImage).toContain('linear-gradient');
    expect(el(hud, 'cloud').style.backgroundImage).not.toContain('rbxassetid');
    expect(el(hud, 'local').dataset.placeholder).toBe('');
    expect(el(hud, 'local').style.backgroundImage).toContain('/assets/badge.png');
    expect(el(hud, 'local').style.backgroundSize).toBe('contain');
  });

  it('capture hangat: ScreenGui, label target dan overlap mengikuti mode sesudah refresh', () => {
    const hud = makeHud(installFakeDom());
    const view = { width: 800, height: 600 };
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 0, 14);
    camera.updateMatrixWorld();
    const label = (id: string, x: number, adorneeId: string): GuiNode => ({
      ...node(id, 'BillboardGui', id, { Size: udim2(0, 80, 0, 40) }, [
        node(`${id}-text`, 'TextLabel', id, { Text: id, Size: udim2(1, 0, 1, 0) }),
      ]), adorneeId, adorneePosition: [x, 0, 0],
    });
    const snapshot = {
      screen: [node('hud', 'ScreenGui', 'HUD'), node('disabled', 'ScreenGui', 'Off', { Enabled: false })],
      world: [label('runtime:client:1', -4, 'bali-pad'), label('other', 4, 'bali-pad-2')],
    };
    hud.update(snapshot, view);
    const shot = (query: string) => {
      const l = captureLayers(parseCaptureOptions(new URLSearchParams(query)), true);
      hud.setScreenVisible(l.hud);
      hud.setWorldLabelsVisible(l.billboards !== 'off',
        l.billboards === 'target' ? new Set(['bali-pad']) : undefined);
      hud.updateProjection(camera, view);
      return hud.overlapReport().visible;
    };
    expect(shot('mode=clean-geometry')).toBe(0);
    expect(el(hud, 'hud').style.display).toBe('none');
    expect(shot('mode=clean-labels')).toBe(2);
    expect(el(hud, 'hud').style.display).toBe('none');
    expect(shot('mode=clean-labels&billboards=target')).toBe(1);
    hud.update(snapshot, view);
    hud.updateProjection(camera, view);
    expect(el(hud, 'runtime:client:1').style.display).toBe('block');
    expect(el(hud, 'other').style.display).toBe('none');
    expect(el(hud, 'hud').style.display).toBe('none');
    expect(shot('mode=gameplay-hud')).toBe(2);
    expect(el(hud, 'hud').style.display).toBe('block');
    expect(el(hud, 'disabled').style.display).toBe('none');
    expect(shot('billboards=off')).toBe(0);
    expect(el(hud, 'other').style.display).toBe('none');
    // Target TextLabel di dalam BillboardGui: root GUI ancestor tampil.
    hud.setWorldLabelsVisible(
      true, new Set(['runtime:client:1-text']),
      new Set(['runtime:client:1']));
    hud.updateProjection(camera, view);
    expect(hud.overlapReport().visible).toBe(1);
    expect(el(hud, 'runtime:client:1').style.display).toBe('block');
    expect(el(hud, 'other').style.display).toBe('none');
  });

  it('Billboard/Surface: proyeksi, belakang kamera, MaxDistance, Enabled', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const billboard = node('bb', 'BillboardGui', 'BB', {
      Enabled: true, Size: udim2(0, 180, 0, 44), MaxDistance: 50,
      StudsOffset: { __t: 'Vector3', v: [0, 3, 0] },
    }, [node('bbl', 'TextLabel', 'BBLabel', {
      Text: 'Pad', Size: udim2(1, 0, 1, 0), Visible: true,
    })]);
    billboard.adorneePosition = [0, 0, 0];
    billboard.adorneeSize = [4, 1, 4];
    billboard.adorneeRotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const surface = node('sg', 'SurfaceGui', 'SG', {
      Enabled: true, Size: udim2(0, 160, 0, 40), MaxDistance: 0,
      // V8 backface: kamera di +Z, muka yang menghadap kamera
      // adalah Back (+Z); Front (-Z) kini benar disembunyikan.
      Face: enumV('Back'),
    }, [node('sgl', 'TextLabel', 'SGLabel', {
      Text: 'Sign', Size: udim2(1, 0, 1, 0), Visible: true,
    })]);
    surface.adorneePosition = [0, 2, 0];
    surface.adorneeSize = [6, 2, 0.4];
    surface.adorneeRotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    hud.update({ screen: [], world: [billboard, surface] },
      { width: 800, height: 600 });
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 3, 14);
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    hud.updateProjection(camera, { width: 800, height: 600 });
    expect(el(hud, 'bb').style.display).toBe('block');
    expect(el(hud, 'sg').style.display).toBe('block');
    expect(parseFloat(el(hud, 'bb').style.left ?? '0')).toBeCloseTo(400, 0);
    // Kamera berbalik: label tidak flip, disembunyikan.
    camera.lookAt(0, 3, 100);
    camera.updateMatrixWorld();
    hud.updateProjection(camera, { width: 800, height: 600 });
    expect(el(hud, 'bb').style.display).toBe('none');
    expect(el(hud, 'sg').style.display).toBe('none');
    // MaxDistance: billboard jauh disembunyikan, surface (0=tak terbatas) tampil.
    camera.position.set(0, 3, 80);
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    hud.updateProjection(camera, { width: 800, height: 600 });
    expect(el(hud, 'bb').style.display).toBe('none');
    expect(el(hud, 'sg').style.display).toBe('block');
  });

  it('V8 loop2: grid occlusion lazy + sekali per projection (Dot P2-01)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const label = (id: string, x: number, alwaysOnTop = false) => {
      const bb = node(id, 'BillboardGui', id, {
        Enabled: true, AlwaysOnTop: alwaysOnTop,
        Size: udim2(0, 180, 0, 44), MaxDistance: 0,
      }, [node(`${id}l`, 'TextLabel', `${id}Label`, {
        Text: id, Size: udim2(1, 0, 1, 0), Visible: true,
      })]);
      bb.adorneePosition = [x, 0, 0];
      bb.adorneeSize = [4, 1, 4];
      bb.adorneeRotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
      return bb;
    };
    // Collider jauh dari jalur pandang; getter box menghitung
    // berapa kali cache memindai geometri collider.
    let boxReads = 0;
    const colliders: Collider[] = [0, 1, 2, 3].map((i) => {
      const box = {
        min: { x: 100 + i * 10, y: 0, z: 100 },
        max: { x: 104 + i * 10, y: 4, z: 104 },
      };
      const collider = {
        instanceId: `c${i}`, name: `c${i}`, className: 'Part',
        canCollide: true, canTouch: true, rotated: false,
      } as Collider;
      Object.defineProperty(collider, 'box', {
        get() { boxReads++; return box; },
      });
      return collider;
    });
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 3, 14);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    // Lazy: semua AlwaysOnTop = grid tidak pernah di-resolve.
    hud.update(
      { screen: [], world: [label('q1', -4, true), label('q2', 4, true)] },
      { width: 800, height: 600 },
    );
    hud.updateProjection(
      camera, { width: 800, height: 600 }, [], colliders,
    );
    expect(boxReads).toBe(0);
    // Sekali: 3 kandidat non-AlwaysOnTop, pemindaian revisi
    // collider tetap satu kali per projection (frame kedua,
    // grid sudah terbangun: tepat 1x baca box per collider,
    // bukan 3x per kandidat).
    hud.update(
      {
        screen: [],
        world: [label('a', -6), label('b', 0), label('c', 6)],
      },
      { width: 800, height: 600 },
    );
    hud.updateProjection(
      camera, { width: 800, height: 600 }, [], colliders,
    );
    boxReads = 0;
    hud.updateProjection(
      camera, { width: 800, height: 600 }, [], colliders,
    );
    expect(boxReads).toBe(colliders.length);
    expect(el(hud, 'a').style.display).toBe('block');
    expect(el(hud, 'b').style.display).toBe('block');
    expect(el(hud, 'c').style.display).toBe('block');
  });

  it('V7 fix1: screenRects hanya turunan ScreenGui, billboard stabil kamera diam', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const billboard = node('bb', 'BillboardGui', 'BB', {
      Enabled: true, Size: udim2(0, 200, 0, 50),
    }, [node('bbl', 'TextLabel', 'BBLabel', {
      Text: 'Pad', Size: udim2(1, 0, 1, 0), Visible: true,
    })]);
    billboard.adorneePosition = [0, 0, 0];
    billboard.adorneeSize = [4, 1, 4];
    billboard.adorneeRotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    hud.update({
      screen: [node('gui', 'ScreenGui', 'G', { Enabled: true }, [
        node('skor', 'TextLabel', 'Skor', {
          Text: 'Skor: 0', Position: udim2(0, 16, 0, 16),
          Size: udim2(0, 220, 0, 44), Visible: true,
        }),
      ])],
      world: [billboard],
    }, { width: 800, height: 600 });
    // Rect DOM nyata ditiru: root + label layar statis; anak
    // billboard mengikuti posisi billboard frame sebelumnya
    // (display none = rect 0 seperti browser).
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height });
    (hud.root as unknown as FakeElement & {
      getBoundingClientRect: () => ReturnType<typeof rect>;
    }).getBoundingClientRect = () => rect(0, 0, 800, 600);
    (el(hud, 'skor') as FakeElement & {
      getBoundingClientRect: () => ReturnType<typeof rect>;
    }).getBoundingClientRect = () => rect(16, 16, 220, 44);
    (el(hud, 'bbl') as FakeElement & {
      getBoundingClientRect: () => ReturnType<typeof rect>;
    }).getBoundingClientRect = () => {
      const bb = el(hud, 'bb');
      if (bb.style.display === 'none') return rect(0, 0, 0, 0);
      return rect(
        parseFloat(bb.style.left ?? '0') - 100,
        parseFloat(bb.style.top ?? '0') - 25,
        200, 50,
      );
    };
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    // Loop main.ts: obstacle = screenRects frame ini, lalu proyeksi.
    // Anak billboard tidak boleh jadi obstacle dirinya (berkedip).
    const tops: number[] = [];
    for (let frame = 0; frame < 4; frame++) {
      expect(hud.screenRects()).toEqual([
        { left: 16, top: 16, width: 220, height: 44 },
      ]);
      const placed = hud.updateProjection(
        camera, { width: 800, height: 600 }, hud.screenRects(),
      );
      tops.push(placed[0]!.top);
    }
    expect(new Set(tops).size).toBe(1);
    expect(tops[0]).toBeCloseTo(275);
  });

  it('V7 fix1: anak billboard 600px di-layout lebar final mobile 390', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const billboard = node('bb', 'BillboardGui', 'BB', {
      Enabled: true, Size: udim2(0, 600, 0, 50),
    }, [node('bbl', 'TextLabel', 'BBLabel', {
      Text: 'Label sangat lebar', Size: udim2(1, 0, 1, 0), Visible: true,
    }, [node('bbg', 'Frame', 'Inner', {
      Size: udim2(0.5, 0, 1, 0), Visible: true,
    })])]);
    billboard.adorneePosition = [0, 0, 0];
    billboard.adorneeSize = [4, 1, 4];
    billboard.adorneeRotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const camera = new THREE.PerspectiveCamera(60, 390 / 844, 0.1, 500);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    hud.update({ screen: [], world: [billboard] },
      { width: 390, height: 844 });
    hud.updateProjection(camera, { width: 390, height: 844 });
    // Induk ter-clamp 390-16=374; anak 100% + cucu 50% ikut final,
    // bukan lebar asli 600 (isi terpotong di mobile).
    expect(el(hud, 'bb').style.width).toBe('374px');
    expect(el(hud, 'bbl').style.width).toBe('376px');
    expect(el(hud, 'bbg').style.width).toBe('189px');
    // Viewport berubah tanpa snapshot baru: layout anak diulangi.
    camera.aspect = 800 / 600;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    hud.updateProjection(camera, { width: 800, height: 600 });
    expect(el(hud, 'bb').style.width).toBe('600px');
    expect(el(hud, 'bbl').style.width).toBe('602px');
    expect(el(hud, 'bbg').style.width).toBe('302px');
    camera.aspect = 390 / 844;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    hud.updateProjection(camera, { width: 390, height: 844 });
    expect(el(hud, 'bbl').style.width).toBe('376px');
    expect(el(hud, 'bbg').style.width).toBe('189px');
  });

  it('Destroy/reparent keluar snapshot mencabut elemen; dispose bersih', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const withLabel: GuiSnapshot = {
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('l', 'TextLabel', 'L', { Text: 'x', Visible: true }),
      ])],
      world: [],
    };
    hud.update(withLabel, { width: 400, height: 300 });
    expect(hud.elementCount).toBe(2);
    hud.update({ screen: [], world: [] }, { width: 400, height: 300 });
    expect(hud.elementCount).toBe(0);
    expect(hud.stats.removed).toBe(2);
    expect((hud.root as unknown as FakeElement).children).toHaveLength(0);
    hud.update(withLabel, { width: 400, height: 300 });
    hud.dispose();
    expect(hud.elementCount).toBe(0);
    expect(container.children).toHaveLength(0);
  });
});

describe('T09 Luau GUI + DomHud E2E', () => {
  it('frame tersembunyi tetap punya descendant; Visible anak tidak mengaktifkan ScreenGui', async () => {
    const hud = makeHud(installFakeDom());
    const ctx = await contexts();
    await ctx.client.run(`
      local root = game:GetService("Players").LocalPlayer.PlayerGui
      local menu = Instance.new("ScreenGui", root)
      local panel = Instance.new("Frame", menu)
      local button = Instance.new("TextButton", panel)
      button.Text = "Start"
      local overlay = Instance.new("ScreenGui", root)
      overlay.Name = "Overlay"
      local status = Instance.new("TextLabel", overlay)
      status.Name = "Status"
      status.Text = "Ready"
      status.Visible = false
      panel.Visible = false
      if menu.Enabled and table.find(menu:GetDescendants(), button) then
        overlay.Enabled = false
      end
      status.Visible = true
    `, 'screen-disabled');
    const snapshot = await ctx.client.guiSnapshot();
    const overlay = findNode(snapshot.screen, 'Overlay')!;
    const status = findNode(overlay.children, 'Status')!;
    expect(overlay.props.Enabled).toBe(false);
    expect(status.props.Visible).toBe(true);
    hud.update(snapshot, { width: 960, height: 640 });
    expect(el(hud, overlay.id).style.display).toBe('none');
    expect(el(hud, status.id).style.display).toBe('flex');
    expect(hud.visibleScreenTexts().texts).toEqual([]);

    await ctx.client.run('game:GetService("Players").LocalPlayer.PlayerGui.Overlay.Enabled = true',
      'screen-restored');
    hud.update(await ctx.client.guiSnapshot(), { width: 960, height: 640 });
    expect(hud.visibleScreenTexts().texts.map((t) => t.text)).toEqual(['Ready']);
  });

  it('SpikeGame: Skor 0 -> prompt -> Remote -> DOM Skor: 10', async () => {
    const container = installFakeDom();
    const ctx = await PlaytestContexts.create(
      spikegame as unknown as PlaytestBundle,
    );
    cleanups.push(() => ctx.destroy());
    await ctx.runBundleScripts();
    await ctx.step(1 / 60);
    const hud = makeHud(container);
    let snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 1280, height: 720 });
    const labelNode = findNode(snapshot.screen, 'ScoreLabel')!;
    expect(labelNode.props.Text).toBe('Skor: 0');
    expect(el(hud, labelNode.id).textContent).toBe('Skor: 0');
    expect(el(hud, labelNode.id).style.left).toBe('15px');
    expect(el(hud, labelNode.id).style.borderRadius).toBe('12px');

    const prompt = (spikegame as unknown as PlaytestBundle).instances
      .find((i) => i.className === 'ProximityPrompt')!;
    await ctx.server.firePrompt(prompt.id);
    await ctx.step(1 / 60);
    await ctx.step(1 / 60);
    // Dirty GUI client menandai refresh DOM.
    const dirty = await ctx.client.drainDirty();
    expect(dirty.some((entry) => entry.gui && entry.id === labelNode.id)).toBe(true);
    snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 390, height: 700 });
    expect(el(hud, labelNode.id).textContent).toBe('Skor: 10');
    expect(ctx.telemetry()).toHaveLength(0);
  });

  it('UIPageLayout Luau Next -> snapshot CurrentPage -> DomHud (slice41)', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.client.run(`
      local Players = game:GetService("Players")
      local gui = Instance.new("ScreenGui")
      gui.Name = "PageGui"
      gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")
      local frame = Instance.new("Frame", gui)
      frame.Name = "Pager"
      frame.Size = UDim2.new(0, 200, 0, 100)
      local layout = Instance.new("UIPageLayout", frame)
      layout.Name = "PagerLayout"
      layout.Padding = UDim.new(0, 10)
      for i = 1, 3 do
        local page = Instance.new("Frame", frame)
        page.Name = "Page" .. i
        page.LayoutOrder = i
        page.Size = UDim2.new(0, 50, 0, 50)
      end
    `, 'page-e2e');
    const hud = makeHud(container);
    let snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 800, height: 600 });
    const page1 = findNode(snapshot.screen, 'Page1')!;
    const page2 = findNode(snapshot.screen, 'Page2')!;
    const layoutNode = findNode(snapshot.screen, 'PagerLayout')!;
    expect(layoutNode.props.CurrentPage)
      .toEqual({ __ref: page1.id });
    expect(el(hud, page1.id).style.left).toBe('-1px');
    expect(el(hud, page2.id).style.left).toBe('209px');
    expect(el(hud, page2.id).style.width).toBe('202px');
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui' +
        '.PageGui.Pager.PagerLayout:Next()',
      'page-e2e-next');
    snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 800, height: 600 });
    expect(findNode(snapshot.screen, 'PagerLayout')!
      .props.CurrentPage).toEqual({ __ref: page2.id });
    expect(el(hud, page1.id).style.left).toBe('-211px');
    expect(el(hud, page2.id).style.left).toBe('-1px');
  });

  it('CurrentPage NotReplicated two-runtime + ScrollingFrame page viewport (Dot PR108 R1)', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    // Server: pager di ReplicatedStorage, JumpToIndex 2.
    await ctx.server.run(`
      local rs = game:GetService("ReplicatedStorage")
      local frame = Instance.new("ScrollingFrame", rs)
      frame.Name = "Pager"
      frame.Size = UDim2.new(0, 200, 0, 100)
      frame.CanvasSize = UDim2.new(0, 0, 0, 0)
      local layout = Instance.new("UIPageLayout", frame)
      layout.Name = "PagerLayout"
      layout.Padding = UDim.new(0, 10)
      for i = 1, 3 do
        local page = Instance.new("Frame", frame)
        page.Name = "Page" .. i
        page.LayoutOrder = i
      end
      layout:JumpToIndex(2)
    `, 'page-repl-server');
    const repl = await ctx.server.drainReplication();
    // Snapshot runtime tidak membawa CurrentPage.
    expect(repl).not.toContain('CurrentPage');
    await ctx.client.applyReplication(repl);
    const clientState = async (): Promise<string> => {
      await ctx.client.run(`
        local pg = game:GetService("Players")
          .LocalPlayer:WaitForChild("PlayerGui")
        local gui = pg:FindFirstChild("StateGui")
        if gui == nil then
          gui = Instance.new("ScreenGui", pg)
          gui.Name = "StateGui"
        end
        local label = gui:FindFirstChild("PageState")
        if label == nil then
          label = Instance.new("TextLabel", gui)
          label.Name = "PageState"
        end
        local frame = game:GetService("ReplicatedStorage").Pager
        label.Text = frame.PagerLayout.CurrentPage.Name
          .. "|" .. frame.CanvasPosition.X
          .. "|" .. frame.Page1.AbsolutePosition.X
          .. "|" .. frame.Page2.AbsolutePosition.X
          .. "|" .. frame.Page2.AbsoluteSize.X
      `, 'page-repl-read');
      const snap = await ctx.client.guiSnapshot();
      return String(findNode(snap.screen, 'PageState')!
        .props.Text);
    };
    expect(await clientState()).toBe('Page1|0|0|210|200');
    await ctx.client.run(
      'game:GetService("ReplicatedStorage")' +
        '.Pager.PagerLayout:Next()', 'page-repl-next');
    expect(await clientState()).toBe('Page2|210|-210|0|200');
    await ctx.server.run(
      'game:GetService("ReplicatedStorage")' +
        '.Pager.PagerLayout:Previous()', 'page-repl-prev');
    const repl2 = await ctx.server.drainReplication();
    expect(repl2).not.toContain('CurrentPage');
    await ctx.client.applyReplication(repl2);
    expect(await clientState()).toBe('Page2|210|-210|0|200');
    // DomHud: snapshot ScrollingFrame+page CurrentPage=p2,
    // CanvasPosition authored 0 -> scroll efektif 210,
    // halaman left 0/210/420 width 200; scroll pengguna
    // snap balik tanpa laporan.
    const scrollReports: Array<[string, number, number]> = [];
    const hud = new DomHud(
      container as unknown as HTMLElement, {
        onButtonClick: () => {},
        onScroll: (id, x, y) => {
          scrollReports.push([id, x, y]);
        },
      });
    const pageChild = (id: string, order: number) =>
      node(id, 'Frame', id, {
        LayoutOrder: order, Visible: true,
        Size: udim2(0, 50, 0, 50),
        Position: udim2(0, 0, 0, 0),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      });
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud',
        { Enabled: true }, [
          node('scroll', 'ScrollingFrame', 'Scroll', {
            Size: udim2(0, 200, 0, 100),
            Position: udim2(0, 0, 0, 0),
            Visible: true, ScrollingEnabled: true,
            CanvasSize: udim2(0, 0, 0, 0),
            CanvasPosition: vec2(0, 0),
            BackgroundTransparency: 1, BorderSizePixel: 0,
          }, [
            node('playout', 'UIPageLayout', 'Page', {
              FillDirection: enumV('Horizontal'),
              SortOrder: enumV('LayoutOrder'),
              Padding: udim(0, 10),
              CurrentPage: { __ref: 'p2' },
            }),
            pageChild('p1', 1),
            pageChild('p2', 2),
            pageChild('p3', 3),
          ]),
        ])],
      world: [],
    }, { width: 800, height: 600 });
    expect(el(hud, 'p1').style.left).toBe('0px');
    expect(el(hud, 'p2').style.left).toBe('210px');
    expect(el(hud, 'p3').style.left).toBe('420px');
    expect(el(hud, 'p2').style.width).toBe('200px');
    const scrollEl = el(hud, 'scroll') as unknown as FakeElement & { scrollLeft: number; scrollTop: number };
    expect(scrollEl.scrollLeft).toBe(210);
    expect(scrollEl.scrollTop).toBe(0);
    // Scroll pengguna: snap balik, tidak dilaporkan.
    scrollEl.scrollLeft = 40;
    for (const fn of scrollEl.listeners.get('scroll') ?? []) {
      fn({});
    }
    expect(scrollEl.scrollLeft).toBe(210);
    expect(scrollReports).toEqual([]);
    expect(ctx.telemetry()).toHaveLength(0);
  });

  it('CanvasPosition page-owned kedua jalur + padding negatif + CanvasSize floor (Dot PR108 R2)', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.server.run(`
      local rs = game:GetService("ReplicatedStorage")
      local frame = Instance.new("ScrollingFrame", rs)
      frame.Name = "Pager"
      frame.Size = UDim2.new(0, 200, 0, 100)
      frame.CanvasSize = UDim2.new(0, 0, 0, 0)
      local layout = Instance.new("UIPageLayout", frame)
      layout.Name = "PagerLayout"
      layout.Padding = UDim.new(0, 10)
      for i = 1, 3 do
        local page = Instance.new("Frame", frame)
        page.Name = "Page" .. i
        page.LayoutOrder = i
      end
    `, 'page-r2-server');
    await ctx.client.applyReplication(
      await ctx.server.drainReplication());
    const state = async (): Promise<string> => {
      await ctx.client.run(`
        local pg = game:GetService("Players")
          .LocalPlayer:WaitForChild("PlayerGui")
        local gui = pg:FindFirstChild("StateGui")
        if gui == nil then
          gui = Instance.new("ScreenGui", pg)
          gui.Name = "StateGui"
        end
        local label = gui:FindFirstChild("PageState")
        if label == nil then
          label = Instance.new("TextLabel", gui)
          label.Name = "PageState"
        end
        local frame = game:GetService("ReplicatedStorage").Pager
        label.Text = frame.PagerLayout.CurrentPage.Name
          .. "|" .. frame.CanvasPosition.X
          .. "|" .. frame.Page1.AbsolutePosition.X
          .. "|" .. frame.Page2.AbsolutePosition.X
          .. "|" .. frame.AbsoluteCanvasSize.X
          .. "|" .. frame.AbsoluteCanvasSize.Y
      `, 'page-r2-read');
      const snap = await ctx.client.guiSnapshot();
      return String(findNode(snap.screen, 'PageState')!
        .props.Text);
    };
    // CanvasSize authored 0: floor extent halaman 620x100
    // hanya karena page memiliki viewport.
    expect(await state()).toBe('Page1|0|0|210|620|100');
    await ctx.client.run(
      'game:GetService("ReplicatedStorage")' +
        '.Pager.PagerLayout:Next()', 'page-r2-next');
    expect(await state()).toBe('Page2|210|-210|0|620|100');
    // Jalur tulis 1: script menulis CanvasPosition beda
    // halaman lokal -> dinormalisasi ke offset Page2.
    await ctx.client.run(
      'game:GetService("ReplicatedStorage").Pager' +
        '.CanvasPosition = Vector2.new(999, 999)',
      'page-r2-script-write');
    expect(await state()).toBe('Page2|210|-210|0|620|100');
    // Jalur tulis 2: diff replikasi server Page3
    // (CanvasPosition 420) ke client lokal Page2 ->
    // halaman lokal menang, diff tidak menggeser.
    await ctx.server.run(
      'game:GetService("ReplicatedStorage")' +
        '.Pager.PagerLayout:JumpToIndex(2)',
      'page-r2-server-jump');
    const diff = await ctx.server.drainReplication();
    expect(diff).toContain('CanvasPosition');
    await ctx.client.applyReplication(diff);
    expect(await state()).toBe('Page2|210|-210|0|620|100');
    // Padding negatif besar: step -50, start mentah
    // 0/-50/-100 dinormalisasi min-start -> 100/50/0,
    // CanvasPosition Page2 = 50 (tidak negatif),
    // extent bounding 300.
    await ctx.client.run(
      'game:GetService("ReplicatedStorage").Pager' +
        '.PagerLayout.Padding = UDim.new(0, -250)',
      'page-r2-negpad');
    expect(await state()).toBe('Page2|50|50|0|300|100');
    // Kontrol tanpa page: extent anak tidak memaksa
    // AbsoluteCanvasSize melewati authored/parent.
    await ctx.client.run(`
      local rs = game:GetService("ReplicatedStorage")
      local plain = Instance.new("ScrollingFrame", rs)
      plain.Name = "Plain"
      plain.Size = UDim2.new(0, 200, 0, 100)
      plain.CanvasSize = UDim2.new(0, 0, 0, 0)
      local child = Instance.new("Frame", plain)
      child.Position = UDim2.new(0, 500, 0, 0)
      child.Size = UDim2.new(0, 200, 0, 100)
      local pg = game:GetService("Players")
        .LocalPlayer:WaitForChild("PlayerGui")
      pg.StateGui.PageState.Text =
        plain.AbsoluteCanvasSize.X .. "|" ..
        plain.AbsoluteCanvasSize.Y
    `, 'page-r2-control');
    const snap = await ctx.client.guiSnapshot();
    expect(String(findNode(snap.screen, 'PageState')!
      .props.Text)).toBe('200|100');
    // DomHud browser pin padding negatif: left
    // 100/50/0, scrollLeft 50, spacer extent 300x100.
    const pageChild = (id: string, order: number) =>
      node(id, 'Frame', id, {
        LayoutOrder: order, Visible: true,
        Size: udim2(0, 50, 0, 50),
        Position: udim2(0, 0, 0, 0),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      });
    const hud = makeHud(container);
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud',
        { Enabled: true }, [
          node('scroll', 'ScrollingFrame', 'Scroll', {
            Size: udim2(0, 200, 0, 100),
            Position: udim2(0, 0, 0, 0),
            Visible: true, ScrollingEnabled: true,
            CanvasSize: udim2(0, 0, 0, 0),
            CanvasPosition: vec2(999, 999),
            BackgroundTransparency: 1, BorderSizePixel: 0,
          }, [
            node('playout', 'UIPageLayout', 'Page', {
              FillDirection: enumV('Horizontal'),
              SortOrder: enumV('LayoutOrder'),
              Padding: udim(0, -250),
              CurrentPage: { __ref: 'p2' },
            }),
            pageChild('p1', 1),
            pageChild('p2', 2),
            pageChild('p3', 3),
          ]),
          node('plain', 'ScrollingFrame', 'Plain', {
            Size: udim2(0, 200, 0, 100),
            Position: udim2(0, 0, 0, 300),
            Visible: true, ScrollingEnabled: true,
            CanvasSize: udim2(0, 0, 0, 0),
            CanvasPosition: vec2(0, 0),
            BackgroundTransparency: 1, BorderSizePixel: 0,
          }, [
            node('plainchild', 'Frame', 'PlainChild', {
              Visible: true,
              Size: udim2(0, 200, 0, 100),
              Position: udim2(0, 500, 0, 0),
              BackgroundTransparency: 0, BorderSizePixel: 0,
            }),
          ]),
        ])],
      world: [],
    }, { width: 800, height: 600 });
    expect(el(hud, 'p1').style.left).toBe('100px');
    expect(el(hud, 'p2').style.left).toBe('50px');
    expect(el(hud, 'p3').style.left).toBe('0px');
    const scrollEl = el(hud, 'scroll') as unknown as
      FakeElement & { scrollLeft: number; scrollTop: number };
    expect(scrollEl.scrollLeft).toBe(50);
    expect(scrollEl.scrollTop).toBe(0);
    const spacer = scrollEl.children.find(
      (c) => c.dataset.scrollSpacer);
    expect(spacer?.dataset.extent).toBe('300x100');
    // Kontrol DomHud tanpa page: spacer tidak di-floor
    // extent anak 700, tetap parent 200x100.
    const plainEl = el(hud, 'plain');
    const plainSpacer = plainEl.children.find(
      (c) => c.dataset.scrollSpacer);
    expect(plainSpacer?.dataset.extent).toBe('200x100');
    expect(ctx.telemetry()).toHaveLength(0);
  });

  it('reorder halaman aktif derive CanvasPosition + auto axis authored (Dot PR108 R3)', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.client.run(`
      local pg = game:GetService("Players")
        .LocalPlayer:WaitForChild("PlayerGui")
      local gui = Instance.new("ScreenGui", pg)
      gui.Name = "StateGui"
      local label = Instance.new("TextLabel", gui)
      label.Name = "PageState"
      local frame = Instance.new("ScrollingFrame", gui)
      frame.Name = "Pager"
      frame.Size = UDim2.new(0, 200, 0, 100)
      frame.CanvasSize = UDim2.new(0, 0, 0, 0)
      local layout = Instance.new("UIPageLayout", frame)
      layout.Name = "PagerLayout"
      layout.Padding = UDim.new(0, 10)
      for i = 1, 3 do
        local page = Instance.new("Frame", frame)
        page.Name = "Page" .. i
        page.LayoutOrder = i
      end
      layout:Next()
    `, 'page-r3-setup');
    const state = async (): Promise<string> => {
      await ctx.client.run(`
        local gui = game:GetService("Players")
          .LocalPlayer.PlayerGui.StateGui
        local frame = gui.Pager
        gui.PageState.Text =
          frame.PagerLayout.CurrentPage.Name
          .. "|" .. frame.CanvasPosition.X
          .. "|" .. frame.Page1.AbsolutePosition.X
          .. "|" .. frame.Page2.AbsolutePosition.X
      `, 'page-r3-read');
      const snap = await ctx.client.guiSnapshot();
      return String(findNode(snap.screen, 'PageState')!
        .props.Text);
    };
    expect(await state()).toBe('Page2|210|-210|0');
    // Reorder LayoutOrder halaman aktif ke depan:
    // CanvasPosition derive geometri baru 0, bukan
    // tersimpan 210.
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui' +
        '.StateGui.Pager.Page2.LayoutOrder = 0',
      'page-r3-reorder');
    expect(await state()).toBe('Page2|0|210|0');
    // Rename reorder SortOrder Name: Page2 -> ZPage
    // pindah ke belakang (indeks 3, start 420).
    await ctx.client.run(`
      local frame = game:GetService("Players")
        .LocalPlayer.PlayerGui.StateGui.Pager
      frame.PagerLayout.SortOrder = Enum.SortOrder.Name
      frame.Page2.Name = "ZPage"
    `, 'page-r3-rename');
    await ctx.client.run(`
      local gui = game:GetService("Players")
        .LocalPlayer.PlayerGui.StateGui
      gui.PageState.Text =
        gui.Pager.PagerLayout.CurrentPage.Name
        .. "|" .. gui.Pager.CanvasPosition.X
    `, 'page-r3-rename-read');
    let snap = await ctx.client.guiSnapshot();
    expect(String(findNode(snap.screen, 'PageState')!
      .props.Text)).toBe('ZPage|420');
    // Tanpa page, sumbu AutomaticCanvasSize X:
    // authored CanvasSize 900 diabaikan, konten
    // pendek -> AbsoluteCanvasSize X = parent 200;
    // sumbu Y non-auto authored 500 tetap.
    await ctx.client.run(`
      local gui = game:GetService("Players")
        .LocalPlayer.PlayerGui.StateGui
      local plain = Instance.new("ScrollingFrame", gui)
      plain.Name = "PlainAuto"
      plain.Size = UDim2.new(0, 200, 0, 100)
      plain.CanvasSize = UDim2.new(0, 900, 0, 500)
      plain.AutomaticCanvasSize =
        Enum.AutomaticSize.X
      local child = Instance.new("Frame", plain)
      child.Size = UDim2.new(0, 100, 0, 50)
      gui.PageState.Text = plain.AbsoluteCanvasSize.X
        .. "|" .. plain.AbsoluteCanvasSize.Y
    `, 'page-r3-auto-luau');
    snap = await ctx.client.guiSnapshot();
    expect(String(findNode(snap.screen, 'PageState')!
      .props.Text)).toBe('200|500');
    // DomHud pin yang sama + reorder scroll apply
    // walau authored seq tidak berubah.
    const pageChild = (id: string, order: number) =>
      node(id, 'Frame', id, {
        LayoutOrder: order, Visible: true,
        Size: udim2(0, 50, 0, 50),
        Position: udim2(0, 0, 0, 0),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      });
    const hud = makeHud(container);
    const snapshot = (p2Order: number) => ({
      screen: [node('gui', 'ScreenGui', 'Hud',
        { Enabled: true }, [
          node('scroll', 'ScrollingFrame', 'Scroll', {
            Size: udim2(0, 200, 0, 100),
            Position: udim2(0, 0, 0, 0),
            Visible: true, ScrollingEnabled: true,
            CanvasSize: udim2(0, 0, 0, 0),
            CanvasPosition: vec2(210, 0),
            CanvasAuthoredSeq: 1,
            BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [
            node('playout', 'UIPageLayout', 'Page', {
              FillDirection: enumV('Horizontal'),
              SortOrder: enumV('LayoutOrder'),
              Padding: udim(0, 10),
              CurrentPage: { __ref: 'p2' },
            }),
            pageChild('p1', 1),
            pageChild('p2', p2Order),
            pageChild('p3', 3),
          ]),
          node('plain', 'ScrollingFrame', 'Plain', {
            Size: udim2(0, 200, 0, 100),
            Position: udim2(0, 0, 0, 300),
            Visible: true, ScrollingEnabled: true,
            CanvasSize: udim2(0, 900, 0, 500),
            AutomaticCanvasSize: enumV('X'),
            CanvasPosition: vec2(0, 0),
            BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [
            node('plainchild', 'Frame', 'PlainChild', {
              Visible: true,
              Size: udim2(0, 100, 0, 50),
              Position: udim2(0, 0, 0, 0),
              BackgroundTransparency: 0,
              BorderSizePixel: 0,
            }),
          ]),
        ])],
      world: [],
    });
    hud.update(snapshot(2), { width: 800, height: 600 });
    const scrollEl = el(hud, 'scroll') as unknown as
      FakeElement & { scrollLeft: number; scrollTop: number };
    expect(scrollEl.scrollLeft).toBe(210);
    const plainSpacer = el(hud, 'plain').children.find(
      (c) => c.dataset.scrollSpacer);
    expect(plainSpacer?.dataset.extent).toBe('200x500');
    // Reorder p2 ke depan, authored seq sama:
    // scroll efektif derive 0 dan ter-apply.
    hud.update(snapshot(0), { width: 800, height: 600 });
    expect(el(hud, 'p2').style.left).toBe('0px');
    expect(el(hud, 'p1').style.left).toBe('210px');
    expect(scrollEl.scrollLeft).toBe(0);
    expect(ctx.telemetry()).toHaveLength(0);
  });

  it('UIPageLayout ancestor resize derive ulang offset halaman aktif (Dot PR108 R4 P2)', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.client.run(`
      local pg = game:GetService("Players")
        .LocalPlayer:WaitForChild("PlayerGui")
      local gui = Instance.new("ScreenGui", pg)
      gui.Name = "ResizeGui"
      local label = Instance.new("TextLabel", gui)
      label.Name = "PageState"
      local ancestor = Instance.new("Frame", gui)
      ancestor.Name = "Ancestor"
      ancestor.Size = UDim2.new(0, 400, 0, 100)
      local frame = Instance.new("ScrollingFrame", ancestor)
      frame.Name = "Pager"
      -- Pager scale-sized: window ter-resolve dari
      -- geometri ancestor terpasang, bukan authored.
      frame.Size = UDim2.new(0.5, 0, 0, 100)
      frame.CanvasSize = UDim2.new(0, 0, 0, 0)
      local layout = Instance.new("UIPageLayout", frame)
      layout.Name = "PagerLayout"
      layout.Padding = UDim.new(0, 10)
      for i = 1, 3 do
        local page = Instance.new("Frame", frame)
        page.Name = "Page" .. i
        page.LayoutOrder = i
      end
      layout:Next()
      gui:SetAttribute("CanvasChanges", 0)
      frame:GetPropertyChangedSignal("CanvasPosition")
        :Connect(function()
          gui:SetAttribute("CanvasChanges",
            gui:GetAttribute("CanvasChanges") + 1)
        end)
    `, 'page-r5-setup');
    const state = async (): Promise<string> => {
      await ctx.client.run(`
        local gui = game:GetService("Players")
          .LocalPlayer.PlayerGui.ResizeGui
        local frame = gui.Ancestor.Pager
        gui.PageState.Text =
          frame.PagerLayout.CurrentPage.Name
          .. "|" .. frame.CanvasPosition.X
          .. "|" .. frame.Page1.AbsolutePosition.X
          .. "|" .. frame.Page2.AbsolutePosition.X
          .. "|" .. gui:GetAttribute("CanvasChanges")
      `, 'page-r5-read');
      const snap = await ctx.client.guiSnapshot();
      return String(findNode(snap.screen, 'PageState')!
        .props.Text);
    };
    // Window 200 (0.5*400), Page2 aktif: offset 210.
    expect(await state()).toBe('Page2|210|-210|0|0');
    // Ancestor resize 400->600: window 300, offset
    // halaman aktif derive ulang 310 walau Size pager
    // dan authored sequence tidak berubah.
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui' +
        '.ResizeGui.Ancestor.Size = UDim2.new(0, 600, 0, 100)',
      'page-r5-ancestor-resize');
    expect(await state()).toBe('Page2|310|-310|0|1');
    // Resize sumbu silang saja: offset sama, sinyal
    // CanvasPosition tidak fire ulang.
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui' +
        '.ResizeGui.Ancestor.Size = UDim2.new(0, 600, 0, 140)',
      'page-r5-ancestor-cross');
    expect(await state()).toBe('Page2|310|-310|0|1');
    // Ancestor scale terhadap viewport: 0.3125*1280=400
    // kembali offset 210, lalu viewport resize ke 1920
    // membuat ancestor 600 dan offset 310 lagi.
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui' +
        '.ResizeGui.Ancestor.Size = UDim2.new(0.3125, 0, 0, 100)',
      'page-r5-ancestor-scale');
    expect(await state()).toBe('Page2|210|-210|0|2');
    await ctx.setGuiViewport(1920, 720);
    expect(await state()).toBe('Page2|310|-310|0|3');
    await ctx.setGuiViewport(1280, 720);
    // DomHud pin: ancestor 400->600, CanvasPosition
    // authored + seq sama persis, scroll efektif tetap
    // derive dari geometri terpasang (310).
    const pageChild = (id: string, order: number) =>
      node(id, 'Frame', id, {
        LayoutOrder: order, Visible: true,
        Size: udim2(0, 50, 0, 50),
        Position: udim2(0, 0, 0, 0),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      });
    const hud = makeHud(container);
    const snapshot = (ancestorW: number) => ({
      screen: [node('gui', 'ScreenGui', 'Hud',
        { Enabled: true }, [
          node('ancestor', 'Frame', 'Ancestor', {
            Size: udim2(0, ancestorW, 0, 100),
            Position: udim2(0, 0, 0, 0),
            Visible: true,
            BackgroundTransparency: 1, BorderSizePixel: 0,
          }, [
            node('scroll', 'ScrollingFrame', 'Scroll', {
              Size: udim2(0.5, 0, 0, 100),
              Position: udim2(0, 0, 0, 0),
              Visible: true, ScrollingEnabled: true,
              CanvasSize: udim2(0, 0, 0, 0),
              CanvasPosition: vec2(210, 0),
              CanvasAuthoredSeq: 1,
              BackgroundTransparency: 1,
              BorderSizePixel: 0,
            }, [
              node('playout', 'UIPageLayout', 'Page', {
                FillDirection: enumV('Horizontal'),
                SortOrder: enumV('LayoutOrder'),
                Padding: udim(0, 10),
                CurrentPage: { __ref: 'p2' },
              }),
              pageChild('p1', 1),
              pageChild('p2', 2),
              pageChild('p3', 3),
            ]),
          ]),
        ])],
      world: [],
    });
    hud.update(snapshot(400), { width: 1280, height: 720 });
    const scrollEl = el(hud, 'scroll') as unknown as
      FakeElement & { scrollLeft: number; scrollTop: number };
    expect(el(hud, 'p2').style.left).toBe('210px');
    expect(scrollEl.scrollLeft).toBe(210);
    hud.update(snapshot(600), { width: 1280, height: 720 });
    expect(el(hud, 'p2').style.left).toBe('310px');
    expect(scrollEl.scrollLeft).toBe(310);
    expect(ctx.telemetry()).toHaveLength(0);
  });

  it('UIPageLayout UIPadding ancestor attach/detach derive offset saat read (fresh brief)', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.client.run(`
      local pg = game:GetService("Players")
        .LocalPlayer:WaitForChild("PlayerGui")
      local gui = Instance.new("ScreenGui", pg)
      gui.Name = "PadGui"
      local label = Instance.new("TextLabel", gui)
      label.Name = "PageState"
      local ancestor = Instance.new("Frame", gui)
      ancestor.Name = "Ancestor"
      ancestor.Size = UDim2.new(0, 400, 0, 100)
      local frame = Instance.new("ScrollingFrame", ancestor)
      frame.Name = "Pager"
      frame.Size = UDim2.new(0.5, 0, 0, 100)
      frame.CanvasSize = UDim2.new(0, 0, 0, 0)
      local layout = Instance.new("UIPageLayout", frame)
      layout.Name = "PagerLayout"
      layout.Padding = UDim.new(0, 10)
      for i = 1, 3 do
        local page = Instance.new("Frame", frame)
        page.Name = "Page" .. i
        page.LayoutOrder = i
      end
      layout:Next()
    `, 'page-pad-setup');
    const state = async (): Promise<string> => {
      await ctx.client.run(`
        local gui = game:GetService("Players")
          .LocalPlayer.PlayerGui.PadGui
        local frame = gui.Ancestor.Pager
        gui.PageState.Text =
          frame.PagerLayout.CurrentPage.Name
          .. "|" .. frame.CanvasPosition.X
          .. "|" .. frame.Page1.AbsolutePosition.X
          .. "|" .. frame.Page2.AbsolutePosition.X
      `, 'page-pad-read');
      const snap = await ctx.client.guiSnapshot();
      return String(findNode(snap.screen, 'PageState')!
        .props.Text);
    };
    // Window 200 (0.5*400): offset Page2 210.
    expect(await state()).toBe('Page2|210|-210|0');
    // Attach UIPadding ke ancestor: konten ancestor
    // 400-50-50=300, window pager 150, offset derive
    // saat read 160 tanpa trigger geometri pager.
    await ctx.client.run(`
      local gui = game:GetService("Players")
        .LocalPlayer.PlayerGui.PadGui
      local pad = Instance.new("UIPadding")
      pad.Name = "AncestorPad"
      pad.PaddingLeft = UDim.new(0, 50)
      pad.PaddingRight = UDim.new(0, 50)
      pad.Parent = gui.Ancestor
    `, 'page-pad-attach');
    expect(await state()).toBe('Page2|160|-110|50');
    // Detach: kembali window 200 / offset 210.
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui' +
        '.PadGui.Ancestor.AncestorPad.Parent = nil',
      'page-pad-detach');
    expect(await state()).toBe('Page2|210|-210|0');
    // Attach UIPadding ke pager sendiri: inner window
    // 200-25-25=150, offset 160, halaman aktif di
    // origin padding kiri 25.
    await ctx.client.run(`
      local gui = game:GetService("Players")
        .LocalPlayer.PlayerGui.PadGui
      local pad = Instance.new("UIPadding")
      pad.Name = "PagerPad"
      pad.PaddingLeft = UDim.new(0, 25)
      pad.PaddingRight = UDim.new(0, 25)
      pad.Parent = gui.Ancestor.Pager
    `, 'page-pad-pager-attach');
    expect(await state()).toBe('Page2|160|-135|25');
    await ctx.client.run(
      'game:GetService("Players").LocalPlayer.PlayerGui' +
        '.PadGui.Ancestor.Pager.PagerPad:Destroy()',
      'page-pad-pager-destroy');
    expect(await state()).toBe('Page2|210|-210|0');
    // DomHud pin: UIPadding ancestor hadir/absen,
    // CanvasPosition authored basi 210 + seq sama,
    // scroll efektif derive dari placement snapshot.
    const pageChild = (id: string, order: number) =>
      node(id, 'Frame', id, {
        LayoutOrder: order, Visible: true,
        Size: udim2(0, 50, 0, 50),
        Position: udim2(0, 0, 0, 0),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      });
    const hud = makeHud(container);
    const snapshot = (withPad: boolean) => ({
      screen: [node('gui', 'ScreenGui', 'Hud',
        { Enabled: true }, [
          node('ancestor', 'Frame', 'Ancestor', {
            Size: udim2(0, 400, 0, 100),
            Position: udim2(0, 0, 0, 0),
            Visible: true,
            BackgroundTransparency: 1, BorderSizePixel: 0,
          }, [
            ...(withPad ? [node('apad', 'UIPadding',
              'AncestorPad', {
                PaddingLeft: udim(0, 50),
                PaddingRight: udim(0, 50),
                PaddingTop: udim(0, 0),
                PaddingBottom: udim(0, 0),
              })] : []),
            node('scroll', 'ScrollingFrame', 'Scroll', {
              Size: udim2(0.5, 0, 0, 100),
              Position: udim2(0, 0, 0, 0),
              Visible: true, ScrollingEnabled: true,
              CanvasSize: udim2(0, 0, 0, 0),
              CanvasPosition: vec2(210, 0),
              CanvasAuthoredSeq: 1,
              BackgroundTransparency: 1,
              BorderSizePixel: 0,
            }, [
              node('playout', 'UIPageLayout', 'Page', {
                FillDirection: enumV('Horizontal'),
                SortOrder: enumV('LayoutOrder'),
                Padding: udim(0, 10),
                CurrentPage: { __ref: 'p2' },
              }),
              pageChild('p1', 1),
              pageChild('p2', 2),
              pageChild('p3', 3),
            ]),
          ]),
        ])],
      world: [],
    });
    hud.update(snapshot(false), { width: 1280, height: 720 });
    const scrollEl = el(hud, 'scroll') as unknown as
      FakeElement & { scrollLeft: number; scrollTop: number };
    expect(el(hud, 'p2').style.left).toBe('210px');
    expect(scrollEl.scrollLeft).toBe(210);
    hud.update(snapshot(true), { width: 1280, height: 720 });
    expect(el(hud, 'p2').style.left).toBe('160px');
    expect(scrollEl.scrollLeft).toBe(160);
    hud.update(snapshot(false), { width: 1280, height: 720 });
    expect(el(hud, 'p2').style.left).toBe('210px');
    expect(scrollEl.scrollLeft).toBe(210);
    expect(ctx.telemetry()).toHaveLength(0);
  });

  it('CanvasPosition derived: notifikasi coalesced per operasi, sinkron per tulis (P3 PR108)', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.client.run(`
      local pg = game:GetService("Players")
        .LocalPlayer:WaitForChild("PlayerGui")
      local gui = Instance.new("ScreenGui", pg)
      gui.Name = "CoalesceGui"
      local label = Instance.new("TextLabel", gui)
      label.Name = "PageState"
      local ancestor = Instance.new("Frame", gui)
      ancestor.Name = "Ancestor"
      ancestor.Size = UDim2.new(0, 400, 0, 100)
      local frame = Instance.new("ScrollingFrame", ancestor)
      frame.Name = "Pager"
      frame.Size = UDim2.new(0.5, 0, 0, 100)
      frame.CanvasSize = UDim2.new(0, 0, 0, 0)
      local layout = Instance.new("UIPageLayout", frame)
      layout.Name = "PagerLayout"
      layout.Padding = UDim.new(0, 10)
      for i = 1, 3 do
        local page = Instance.new("Frame", frame)
        page.Name = "Page" .. i
        page.LayoutOrder = i
      end
      layout:Next()
      gui:SetAttribute("Seen", "")
      frame:GetPropertyChangedSignal("CanvasPosition")
        :Connect(function()
          local seen = gui:GetAttribute("Seen")
          gui:SetAttribute("Seen", seen
            .. (seen == "" and "" or ",")
            .. frame.CanvasPosition.X)
        end)
    `, 'page-coalesce-setup');
    const state = async (): Promise<string> => {
      await ctx.client.run(`
        local gui = game:GetService("Players")
          .LocalPlayer.PlayerGui.CoalesceGui
        local frame = gui.Ancestor.Pager
        gui.PageState.Text =
          frame.CanvasPosition.X
          .. "|" .. gui:GetAttribute("Seen")
      `, 'page-coalesce-read');
      const snap = await ctx.client.guiSnapshot();
      return String(findNode(snap.screen, 'PageState')!
        .props.Text);
    };
    const run = (code: string, tag: string) =>
      ctx.client.run(code, tag);
    const guiPath = 'game:GetService("Players")'
      + '.LocalPlayer.PlayerGui.CoalesceGui';
    // Window 200, Page2 aktif: offset 210, belum sinyal.
    expect(await state()).toBe('210|');
    // Attach UIPadding ancestor 50/50 -> window 150,
    // offset derive 160 dan notifikasi fire tepat
    // sekali dengan nilai final (bukan drift senyap
    // yang baru ter-coalesce di trigger berikutnya).
    await run(`
      local pad = Instance.new("UIPadding")
      pad.Name = "AncestorPad"
      pad.PaddingLeft = UDim.new(0, 50)
      pad.PaddingRight = UDim.new(0, 50)
      pad.Parent = ${guiPath}.Ancestor
    `, 'page-coalesce-pad50');
    expect(await state()).toBe('160|160');
    // Destroy pad (offset kembali 210) lalu attach
    // pad 25/25 (window 175, offset 185): dua operasi
    // terpisah, masing-masing tepat satu notifikasi.
    await run(`
      local ancestor = ${guiPath}.Ancestor
      ancestor.AncestorPad:Destroy()
      local pad = Instance.new("UIPadding")
      pad.Name = "AncestorPad"
      pad.PaddingLeft = UDim.new(0, 25)
      pad.PaddingRight = UDim.new(0, 25)
      pad.Parent = ancestor
    `, 'page-coalesce-pad25');
    expect(await state()).toBe('185|160,210,185');
    // Layout Padding 10->20: offset final 195, tepat
    // satu notifikasi, handler membaca 195.
    await run(
      `${guiPath}.Ancestor.Pager.PagerLayout.Padding`
        + ' = UDim.new(0, 20)',
      'page-coalesce-trigger');
    expect(await state()).toBe('195|160,210,185,195');
    // Tulis geometri terpisah TIDAK ter-coalesce lintas
    // tulis: tiap tulis sinkron fire sekali dengan
    // nilai antaranya (semantik PropertyChangedSignal).
    await run(
      `${guiPath}.Ancestor.Size = UDim2.new(0, 600, 0, 100)`,
      'page-coalesce-resize600');
    expect(await state()).toBe('295|160,210,185,195,295');
    await run(
      `${guiPath}.Ancestor.Size = UDim2.new(0, 800, 0, 100)`,
      'page-coalesce-resize800');
    expect(await state()).toBe('395|160,210,185,195,295,395');
    // Satu operasi dua jalur sync (UIPadding pager:
    // blok page + syncSubtree geometri) tetap tepat
    // satu notifikasi final: inner 375-10=365,
    // offset 365+20=385.
    await run(`
      local pad = Instance.new("UIPadding")
      pad.Name = "PagerPad"
      pad.Parent = ${guiPath}.Ancestor.Pager
    `, 'page-coalesce-pagerpad-attach');
    expect(await state()).toBe('395|160,210,185,195,295,395');
    await run(
      `${guiPath}.Ancestor.Pager.PagerPad.PaddingLeft`
        + ' = UDim.new(0, 10)',
      'page-coalesce-pagerpad-write');
    expect(await state()).toBe('385|160,210,185,195,295,395,385');
    // Destroy UIPadding pager: offset kembali 395,
    // tepat satu notifikasi final.
    await run(
      `${guiPath}.Ancestor.Pager.PagerPad:Destroy()`,
      'page-coalesce-pagerpad-destroy');
    expect(await state())
      .toBe('395|160,210,185,195,295,395,385,395');
    // DomHud: satu snapshot dengan semua perubahan
    // geometri sekaligus menerapkan scroll final
    // derive (385) walau authored basi 210 seq sama;
    // tidak ada nilai antara yang ter-render.
    const pageChild = (id: string, order: number) =>
      node(id, 'Frame', id, {
        LayoutOrder: order, Visible: true,
        Size: udim2(0, 50, 0, 50),
        Position: udim2(0, 0, 0, 0),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      });
    const hud = makeHud(container);
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud',
        { Enabled: true }, [
          node('ancestor', 'Frame', 'Ancestor', {
            Size: udim2(0, 800, 0, 100),
            Position: udim2(0, 0, 0, 0),
            Visible: true,
            BackgroundTransparency: 1, BorderSizePixel: 0,
          }, [
            node('apad', 'UIPadding', 'AncestorPad', {
              PaddingLeft: udim(0, 25),
              PaddingRight: udim(0, 25),
              PaddingTop: udim(0, 0),
              PaddingBottom: udim(0, 0),
            }),
            node('scroll', 'ScrollingFrame', 'Scroll', {
              Size: udim2(0.5, 0, 0, 100),
              Position: udim2(0, 0, 0, 0),
              Visible: true, ScrollingEnabled: true,
              CanvasSize: udim2(0, 0, 0, 0),
              CanvasPosition: vec2(210, 0),
              CanvasAuthoredSeq: 1,
              BackgroundTransparency: 1,
              BorderSizePixel: 0,
            }, [
              node('ppad', 'UIPadding', 'PagerPad', {
                PaddingLeft: udim(0, 10),
                PaddingRight: udim(0, 0),
                PaddingTop: udim(0, 0),
                PaddingBottom: udim(0, 0),
              }),
              node('playout', 'UIPageLayout', 'Page', {
                FillDirection: enumV('Horizontal'),
                SortOrder: enumV('LayoutOrder'),
                Padding: udim(0, 20),
                CurrentPage: { __ref: 'p2' },
              }),
              pageChild('p1', 1),
              pageChild('p2', 2),
              pageChild('p3', 3),
            ]),
          ]),
        ])],
      world: [],
    }, { width: 1280, height: 720 });
    const scrollEl = el(hud, 'scroll') as unknown as
      FakeElement & { scrollLeft: number; scrollTop: number };
    // left = koordinat kanvas (PaddingLeft pager 10
    // + inner 365 + Padding layout 20); scroll
    // efektif = offset derive 385.
    expect(el(hud, 'p2').style.left).toBe('395px');
    expect(scrollEl.scrollLeft).toBe(385);
    expect(ctx.telemetry()).toHaveLength(0);
  });

  it('klik TextButton DOM sampai Luau: Down/Up/Click/Activated', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.client.run(`
      local Players = game:GetService("Players")
      local gui = Instance.new("ScreenGui")
      gui.Name = "ClickGui"
      gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")
      local button = Instance.new("TextButton")
      button.Name = "Btn"
      button.Text = "Tekan"
      button.Position = UDim2.new(0, 10, 0, 10)
      button.Size = UDim2.new(0, 160, 0, 48)
      button.Parent = gui
      local label = Instance.new("TextLabel")
      label.Name = "State"
      label.Text = "belum"
      label.Parent = gui
      local order = {}
      button.MouseButton1Down:Connect(function() table.insert(order, "down") end)
      button.MouseButton1Up:Connect(function() table.insert(order, "up") end)
      button.MouseButton1Click:Connect(function() table.insert(order, "click") end)
      button.Activated:Connect(function()
        table.insert(order, "activated")
        label.Text = table.concat(order, ",")
      end)
    `, 't09-click');
    await ctx.step(1 / 60);
    const snapshot = await ctx.client.guiSnapshot();
    const buttonNode = findNode(snapshot.screen, 'Btn')!;
    const hud = makeHud(container, (id) => {
      void ctx.client.fireGuiClick(id);
    });
    hud.update(snapshot, { width: 800, height: 600 });
    const buttonEl = el(hud, buttonNode.id);
    expect(buttonEl.tagName).toBe('button');
    expect(buttonEl.style.pointerEvents).toBe('auto');
    buttonEl.dispatch('click');
    await ctx.step(1 / 60);
    const after = await ctx.client.guiSnapshot();
    expect(findNode(after.screen, 'State')!.props.Text)
      .toBe('down,up,click,activated');
    expect(hud.stats.clicks).toBe(1);
    // Klik id bukan tombol ditolak bersih.
    expect(await ctx.client.fireGuiClick(findNode(after.screen, 'State')!.id))
      .toBe(false);
  });

  it('Tween Position/BackgroundColor3 GUI reaktif lewat dirty+snapshot', async () => {
    const ctx = await contexts();
    await ctx.client.run(`
      local Players = game:GetService("Players")
      local TweenService = game:GetService("TweenService")
      local gui = Instance.new("ScreenGui")
      gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")
      local label = Instance.new("TextLabel")
      label.Name = "TweenLabel"
      label.Text = "gerak"
      label.Position = UDim2.new(0, 0, 0, 0)
      label.Size = UDim2.new(0, 100, 0, 40)
      label.Parent = gui
      TweenService:Create(label, TweenInfo.new(0.5, Enum.EasingStyle.Linear),
        { Position = UDim2.new(0, 200, 0, 100),
          BackgroundColor3 = Color3.new(0, 1, 0) }):Play()
    `, 't09-tween');
    await ctx.client.drainDirty();
    let sawGuiDirty = false;
    for (let i = 0; i < 40; i++) {
      await ctx.step(1 / 60);
      const dirty = await ctx.client.drainDirty();
      if (dirty.some((entry) => entry.gui)) sawGuiDirty = true;
    }
    expect(sawGuiDirty).toBe(true);
    const snapshot = await ctx.client.guiSnapshot();
    const label = findNode(snapshot.screen, 'TweenLabel')!;
    expect(label.props.Position).toEqual({ __t: 'UDim2', v: [0, 200, 0, 100] });
    expect(label.props.BackgroundColor3).toEqual({ __t: 'Color3', v: [0, 1, 0] });
  });

  it('Destroy GUI Luau mencabut DOM; ResetOnSpawn clone ulang', async () => {
    const container = installFakeDom();
    const typed = (type: string, value: unknown) => ({ $type: type, value });
    const ctx = await contexts([
      ...root,
      {
        id: 'game/startergui/resetgui', className: 'ScreenGui', name: 'ResetGui',
        parentId: 'game/startergui',
        properties: { ResetOnSpawn: true },
      },
      {
        id: 'game/startergui/resetgui/label', className: 'TextLabel', name: 'ResetLabel',
        parentId: 'game/startergui/resetgui',
        properties: { Text: 'reset', Size: typed('UDim2', [0, 100, 0, 40]) },
      },
      {
        id: 'game/startergui/keepgui', className: 'ScreenGui', name: 'KeepGui',
        parentId: 'game/startergui',
        properties: { ResetOnSpawn: false },
      },
      {
        id: 'game/startergui/keepgui/label', className: 'TextLabel', name: 'KeepLabel',
        parentId: 'game/startergui/keepgui',
        properties: { Text: 'keep', Size: typed('UDim2', [0, 100, 0, 40]) },
      },
    ]);
    let snapshot = await ctx.client.guiSnapshot();
    const resetBefore = findNode(snapshot.screen, 'ResetGui')!;
    const keepBefore = findNode(snapshot.screen, 'KeepGui')!;
    expect(resetBefore.id).not.toBe('game/startergui/resetgui');
    const hud = makeHud(container);
    hud.update(snapshot, { width: 800, height: 600 });
    expect(hud.elementFor(resetBefore.id)).toBeDefined();

    await ctx.client.respawnCharacter(0, 5, 0);
    await ctx.step(1 / 60);
    snapshot = await ctx.client.guiSnapshot();
    const resetAfter = findNode(snapshot.screen, 'ResetGui')!;
    const keepAfter = findNode(snapshot.screen, 'KeepGui')!;
    expect(resetAfter.id).not.toBe(resetBefore.id);
    expect(keepAfter.id).toBe(keepBefore.id);
    hud.update(snapshot, { width: 800, height: 600 });
    expect(hud.elementFor(resetBefore.id)).toBeUndefined();
    expect(hud.elementFor(resetAfter.id)).toBeDefined();

    await ctx.client.run(`
      local Players = game:GetService("Players")
      Players.LocalPlayer.PlayerGui.KeepGui:Destroy()
    `, 't09-destroy');
    await ctx.step(1 / 60);
    snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 800, height: 600 });
    expect(hud.elementFor(keepAfter.id)).toBeUndefined();
    expect(findNode(snapshot.screen, 'KeepGui')).toBeUndefined();
  });

  it('ResetPlayerGuiOnSpawn=false menahan re-clone respawn (slice76)', async () => {
    const typed = (type: string, value: unknown) => ({ $type: type, value });
    const ctx = await contexts([
      ...root,
      {
        id: 'game/startergui/resetgui', className: 'ScreenGui', name: 'ResetGui',
        parentId: 'game/startergui',
        properties: { ResetOnSpawn: true },
      },
      {
        id: 'game/startergui/resetgui/label', className: 'TextLabel', name: 'ResetLabel',
        parentId: 'game/startergui/resetgui',
        properties: { Text: 'reset', Size: typed('UDim2', [0, 100, 0, 40]) },
      },
    ]);
    let snapshot = await ctx.client.guiSnapshot();
    const before = findNode(snapshot.screen, 'ResetGui')!;
    await ctx.client.run(`
      game:GetService("StarterGui").ResetPlayerGuiOnSpawn = false
    `, 'slice76-gate-off');
    await ctx.client.respawnCharacter(0, 5, 0);
    await ctx.step(1 / 60);
    snapshot = await ctx.client.guiSnapshot();
    // Gate mati: clone ResetOnSpawn=true tetap bertahan.
    expect(findNode(snapshot.screen, 'ResetGui')!.id).toBe(before.id);
    await ctx.client.run(`
      game:GetService("StarterGui").ResetPlayerGuiOnSpawn = true
    `, 'slice76-gate-on');
    await ctx.client.respawnCharacter(0, 5, 0);
    await ctx.step(1 / 60);
    snapshot = await ctx.client.guiSnapshot();
    expect(findNode(snapshot.screen, 'ResetGui')!.id).not.toBe(before.id);
  });

  it('BillboardGui bundle/client masuk snapshot world dengan adornee', async () => {
    const ctx = await contexts();
    await ctx.client.run(`
      local part = Instance.new("Part")
      part.Name = "Sign"
      part.Position = Vector3.new(0, 4, 0)
      part.Size = Vector3.new(6, 2, 1)
      part.Parent = workspace
      local billboard = Instance.new("BillboardGui")
      billboard.Name = "SignBillboard"
      billboard.Size = UDim2.new(0, 200, 0, 50)
      billboard.StudsOffset = Vector3.new(0, 2, 0)
      billboard.MaxDistance = 80
      billboard.Parent = part
      local label = Instance.new("TextLabel")
      label.Text = "Halo"
      label.Size = UDim2.new(1, 0, 1, 0)
      label.Parent = billboard
      local surface = Instance.new("SurfaceGui")
      surface.Name = "SignSurface"
      surface.Face = Enum.NormalId.Front
      surface.Parent = part
      local surfaceLabel = Instance.new("TextLabel")
      surfaceLabel.Text = "Permukaan"
      surfaceLabel.Size = UDim2.new(1, 0, 1, 0)
      surfaceLabel.Parent = surface
    `, 't09-world-gui');
    await ctx.step(1 / 60);
    const snapshot = await ctx.client.guiSnapshot();
    const billboard = findNode(snapshot.world, 'SignBillboard')!;
    expect(billboard.adorneePosition).toEqual([0, 4, 0]);
    expect(billboard.props.MaxDistance).toBe(80);
    expect(findNode(snapshot.world, 'SignSurface')).toBeDefined();
    expect(ctx.telemetry()).toHaveLength(0);
  });
});

describe('T09 Dot PR#9 fix loop 1', () => {
  it('B1: part menjauh tanpa mutasi GUI menyembunyikan label, kembali tampil', async () => {
    const container = installFakeDom();
    const typed = (type: string, value: unknown) => ({ $type: type, value });
    const instances: BundleInstance[] = [
      ...root,
      {
        id: 'game/workspace/sign', className: 'Part', name: 'Sign',
        parentId: 'game/workspace',
        properties: {
          Size: typed('Vector3', [6, 2, 1]),
          CFrame: typed('CFrame', {
            position: [0, 4, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          }),
          Anchored: true,
        },
      },
    ];
    const ctx = await contexts(instances);
    await ctx.client.run(`
      local billboard = Instance.new("BillboardGui")
      billboard.Name = "SignBillboard"
      billboard.Size = UDim2.new(0, 200, 0, 50)
      billboard.MaxDistance = 20
      billboard.Parent = workspace.Sign
      local label = Instance.new("TextLabel")
      label.Text = "Halo"
      label.Size = UDim2.new(1, 0, 1, 0)
      label.Parent = billboard
    `, 't09-b1-setup');
    const b = bundle(instances);
    const bridge = new WorldBridge(ctx, null, new CharacterController(b));
    const hud = makeHud(container);
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 4, 10);
    camera.lookAt(0, 4, 0);
    camera.updateMatrixWorld();
    const viewport = { width: 800, height: 600 };
    let refreshes = 0;
    const refresh = async () => {
      refreshes++;
      const snapshot = await ctx.client.guiSnapshot();
      hud.update(snapshot, viewport, bridge.guiWorldOverrides);
      hud.updateProjection(camera, viewport);
      return snapshot;
    };
    bridge.onGuiDirty = () => { void refresh(); };
    await bridge.syncInitial();
    await refresh();
    const billboardId = findNode(
      (await ctx.client.guiSnapshot()).world, 'SignBillboard',
    )!.id;
    expect(el(hud, billboardId).style.display).toBe('block');

    // Kamera diam, TIDAK ada mutasi GUI: server menggerakkan part
    // melewati MaxDistance. Snapshot client basi (part client tetap
    // di tempat), jadi label hanya benar lewat override bridge.
    const syncsBefore = bridge.stats.guiSyncs;
    await ctx.server.run(
      `workspace.Sign.Position = Vector3.new(0, 4, -100)`,
      't09-b1-move-far',
    );
    await bridge.flushDirty();
    expect(bridge.stats.guiSyncs).toBe(syncsBefore + 1);
    // onGuiDirty async: tunggu refresh selesai lalu verifikasi DOM.
    await refresh();
    expect(hud.elementFor(billboardId)).toBeDefined();
    expect(el(hud, billboardId).style.display).toBe('none');

    await ctx.server.run(
      `workspace.Sign.Position = Vector3.new(0, 4, 0)`,
      't09-b1-move-back',
    );
    await bridge.flushDirty();
    await refresh();
    expect(el(hud, billboardId).style.display).toBe('block');
    expect(refreshes).toBeGreaterThanOrEqual(3);
  });

  it('B2: Billboard/Surface di ReplicatedStorage tidak tampil, pindah Model hide-show-hide', async () => {
    const container = installFakeDom();
    const ctx = await contexts();
    await ctx.client.run(`
      local model = Instance.new("Model")
      model.Name = "StoredModel"
      local part = Instance.new("Part")
      part.Name = "StoredPart"
      part.Position = Vector3.new(0, 4, 0)
      part.Size = Vector3.new(6, 2, 1)
      part.Parent = model
      local billboard = Instance.new("BillboardGui")
      billboard.Name = "StoredBillboard"
      billboard.Size = UDim2.new(0, 200, 0, 50)
      billboard.Parent = part
      local surface = Instance.new("SurfaceGui")
      surface.Name = "StoredSurface"
      surface.Parent = part
      model.Parent = game:GetService("ReplicatedStorage")
      __model = model
    `, 't09-b2-setup');
    const hud = makeHud(container);
    const viewport = { width: 800, height: 600 };
    const names = async () => {
      const snapshot = await ctx.client.guiSnapshot();
      hud.update(snapshot, viewport);
      return snapshot.world.map((n) => n.name);
    };
    expect(await names()).toEqual([]);
    expect(hud.elementCount).toBe(0);

    await ctx.client.run(`__model.Parent = workspace`, 't09-b2-to-workspace');
    expect((await names()).sort()).toEqual(['StoredBillboard', 'StoredSurface']);
    expect(hud.elementCount).toBeGreaterThan(0);

    await ctx.client.run(
      `__model.Parent = game:GetService("ReplicatedStorage")`,
      't09-b2-back-storage',
    );
    expect(await names()).toEqual([]);
    expect(hud.elementCount).toBe(0);
  });

  it('P2: ResetOnSpawn yang di-Destroy sebelum respawn clone+LocalScript tepat sekali', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(
      [
        ...root,
        {
          id: 'game/startergui/resetgui', className: 'ScreenGui',
          name: 'ResetGui', parentId: 'game/startergui',
          properties: { ResetOnSpawn: true },
        },
        {
          id: 'game/startergui/resetgui/boot', className: 'LocalScript',
          name: 'Boot', parentId: 'game/startergui/resetgui',
        },
      ],
      [{
        instanceId: 'game/startergui/resetgui/boot',
        runContext: 'client',
        source: `record("boot", script.Parent.Name)`,
      }],
      records,
    );
    await ctx.runBundleScripts();
    await ctx.step(1 / 60);
    expect(records).toEqual([['boot', 'ResetGui']]);
    const before = findNode(
      (await ctx.client.guiSnapshot()).screen, 'ResetGui',
    )!;

    await ctx.client.run(`
      game:GetService("Players").LocalPlayer.PlayerGui.ResetGui:Destroy()
    `, 't09-p2-destroy');
    await ctx.step(1 / 60);
    expect(findNode(
      (await ctx.client.guiSnapshot()).screen, 'ResetGui',
    )).toBeUndefined();

    await ctx.client.respawnCharacter(0, 5, 0);
    await ctx.step(1 / 60);
    const after = findNode(
      (await ctx.client.guiSnapshot()).screen, 'ResetGui',
    )!;
    expect(after).toBeDefined();
    expect(after.id).not.toBe(before.id);
    // LocalScript clone baru jalan tepat sekali lagi (total 2).
    expect(records).toEqual([
      ['boot', 'ResetGui'],
      ['boot', 'ResetGui'],
    ]);
  });
});

describe('T09 Dot PR#9 fix loop 2 (cross-context)', () => {
  const typed = (type: string, value: unknown) => ({ $type: type, value });
  const signProps = {
    Size: typed('Vector3', [6, 2, 1]),
    CFrame: typed('CFrame', {
      position: [0, 4, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    }),
    Anchored: true,
  };

  async function bridgeHud(
    instances: BundleInstance[],
    setup: string,
  ) {
    const container = installFakeDom();
    const ctx = await contexts(instances);
    await ctx.client.run(setup, 't09-loop2-setup');
    const bridge = new WorldBridge(
      ctx, null, new CharacterController(bundle(instances)),
    );
    const hud = makeHud(container);
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 500);
    camera.position.set(0, 4, 10);
    camera.lookAt(0, 4, 0);
    camera.updateMatrixWorld();
    const viewport = { width: 800, height: 600 };
    const refresh = async () => {
      const snapshot = await ctx.client.guiSnapshot();
      hud.update(snapshot, viewport, bridge.guiWorldOverrides);
      hud.updateProjection(camera, viewport);
      return snapshot;
    };
    bridge.onGuiDirty = () => { void refresh(); };
    await bridge.syncInitial();
    await refresh();
    return { ctx, bridge, hud, refresh };
  }

  const billboardSetup = (parentExpr: string, adorneeExpr?: string) => `
    local billboard = Instance.new("BillboardGui")
    billboard.Name = "SignBillboard"
    billboard.Size = UDim2.new(0, 200, 0, 50)
    billboard.MaxDistance = 20
    ${adorneeExpr ? `billboard.Adornee = ${adorneeExpr}` : ''}
    billboard.Parent = ${parentExpr}
    local label = Instance.new("TextLabel")
    label.Text = "Halo"
    label.Size = UDim2.new(1, 0, 1, 0)
    label.Parent = billboard
  `;

  it('B1: Color client saja tidak menimpa CFrame/inWorkspace/destroy server', async () => {
    const instances: BundleInstance[] = [
      ...root,
      {
        id: 'game/workspace/sign', className: 'Part', name: 'Sign',
        parentId: 'game/workspace', properties: signProps,
      },
    ];
    const { ctx, bridge, hud, refresh } = await bridgeHud(
      instances, billboardSetup('workspace.Sign'),
    );
    const billboardId = findNode(
      (await ctx.client.guiSnapshot()).world, 'SignBillboard',
    )!.id;
    expect(el(hud, billboardId).style.display).toBe('block');

    // Server menjauhkan part melewati MaxDistance (kamera diam),
    // lalu client HANYA mengubah Color: entry client membawa
    // CFrame basi konteks client, tidak boleh menghidupkan label.
    await ctx.server.run(
      'workspace.Sign.Position = Vector3.new(0, 4, -100)',
      't09-loop2-server-far',
    );
    await bridge.flushDirty();
    await refresh();
    expect(el(hud, billboardId).style.display).toBe('none');

    await ctx.client.run(
      'workspace.Sign.Color = Color3.new(1, 0, 0)',
      't09-loop2-client-color',
    );
    await bridge.flushDirty();
    await refresh();
    expect(bridge.guiWorldOverrides.get('game/workspace/sign')?.position)
      .toEqual([0, 4, -100]);
    expect(el(hud, billboardId).style.display).toBe('none');

    // Server memindahkan part ke ReplicatedStorage (dekat lagi),
    // Color client berikutnya tidak boleh menimpa inWorkspace.
    await ctx.server.run(`
      workspace.Sign.Position = Vector3.new(0, 4, 0)
      workspace.Sign.Parent = game:GetService("ReplicatedStorage")
    `, 't09-loop2-server-storage');
    await bridge.flushDirty();
    await refresh();
    expect(hud.elementFor(billboardId)).toBeUndefined();

    await ctx.client.run(
      'workspace.Sign.Color = Color3.new(0, 1, 0)',
      't09-loop2-client-color2',
    );
    await bridge.flushDirty();
    await refresh();
    expect(bridge.guiWorldOverrides.get('game/workspace/sign')?.inWorkspace)
      .toBe(false);
    expect(hud.elementFor(billboardId)).toBeUndefined();

    // Destroy server tidak boleh dibatalkan mutasi visual client.
    await ctx.server.run(`
      game:GetService("ReplicatedStorage").Sign.Parent = workspace
      workspace.Sign:Destroy()
    `, 't09-loop2-server-destroy');
    await bridge.flushDirty();
    await refresh();
    await ctx.client.run(
      'workspace.Sign.Color = Color3.new(0, 0, 1)',
      't09-loop2-client-color3',
    );
    await bridge.flushDirty();
    await refresh();
    expect(bridge.guiWorldOverrides.get('game/workspace/sign')?.destroyed)
      .toBe(true);
    expect(hud.elementFor(billboardId)).toBeUndefined();
  });

  it('B2: server memindah target RS->Workspace menampilkan label PlayerGui, kembali sembunyi', async () => {
    const instances: BundleInstance[] = [
      ...root,
      {
        id: 'game/replicatedstorage/sign', className: 'Part', name: 'Sign',
        parentId: 'game/replicatedstorage', properties: signProps,
      },
    ];
    const { ctx, bridge, hud, refresh } = await bridgeHud(
      instances,
      billboardSetup(
        'game:GetService("Players").LocalPlayer.PlayerGui',
        'game:GetService("ReplicatedStorage").Sign',
      ),
    );
    const snapshot0 = await ctx.client.guiSnapshot();
    const billboardId = findNode(snapshot0.world, 'SignBillboard')?.id;
    // Node harus sampai ke DomHud (bisa dihidupkan override server)
    // tapi tidak tampil selama target masih di ReplicatedStorage.
    expect(billboardId).toBeDefined();
    expect(hud.elementFor(billboardId!) === undefined ||
      el(hud, billboardId!).style.display === 'none').toBe(true);

    // Gerakan HANYA server: snapshot client tetap melihat part di
    // ReplicatedStorage, label tampil lewat override bridge.
    await ctx.server.run(
      'game:GetService("ReplicatedStorage").Sign.Parent = workspace',
      't09-loop2-server-to-workspace',
    );
    await bridge.flushDirty();
    await refresh();
    expect(el(hud, billboardId!).style.display).toBe('block');

    await ctx.server.run(
      'workspace.Sign.Parent = game:GetService("ReplicatedStorage")',
      't09-loop2-server-back-storage',
    );
    await bridge.flushDirty();
    await refresh();
    expect(hud.elementFor(billboardId!) === undefined ||
      el(hud, billboardId!).style.display === 'none').toBe(true);
  });
});

describe('T11 DomHud UIGradient/CanvasGroup/UIScale/Font', () => {
  it('gradient CSS dari ColorSequence+Rotation, CanvasGroup opacity, UIScale transform, FredokaOne', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snapshot: GuiSnapshot = {
      screen: [
        node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
          node('frame', 'Frame', 'StartFrame', {
            Size: udim2(1, 0, 1, 0), Visible: true,
            BackgroundColor3: color(0.35, 0.75, 0.47),
            BackgroundTransparency: 0, BorderSizePixel: 0,
          }, [
            node('grad', 'UIGradient', 'Grad', {
              // [time,r,g,b] x3 seperti encodeGuiValue Luau.
              Color: {
                __t: 'ColorSequence',
                v: [0, 80 / 255, 200 / 255, 235 / 255,
                  0.55, 110 / 255, 215 / 255, 140 / 255,
                  1, 250 / 255, 225 / 255, 130 / 255],
              },
              Transparency: { __t: 'NumberSequence', v: [0, 0, 0, 1, 0, 0] },
              Rotation: 90, Enabled: true,
            }),
          ]),
          node('group', 'CanvasGroup', 'Group', {
            Position: udim2(1, -162, 0, 108), Size: udim2(0, 150, 0, 52),
            Visible: true, BackgroundTransparency: 1,
            GroupTransparency: 0.25, BorderSizePixel: 0,
          }, [
            node('label', 'TextLabel', 'Label', {
              Text: 'Desa Hijau Asri', Size: udim2(1, 0, 0, 40),
              Visible: true, BackgroundTransparency: 1,
              Font: enumV('FredokaOne'), TextScaled: true,
              TextStrokeTransparency: 0.55,
              TextStrokeColor3: color(0, 0, 0),
              TextColor3: color(1, 1, 1),
            }, [
              node('scale', 'UIScale', 'Scale', { Scale: 0.8 }),
            ]),
          ]),
        ]),
      ],
      world: [],
    };
    hud.update(snapshot, { width: 800, height: 600 });
    const frame = el(hud, 'frame');
    // Rotation 90 Roblox (atas->bawah) = CSS 180deg, 3 stop.
    expect(frame.style.backgroundImage).toContain('linear-gradient(180deg');
    expect(frame.style.backgroundImage).toContain('rgba(80,200,235,1) 0%');
    expect(frame.style.backgroundImage).toContain('55%');
    expect(frame.style.backgroundImage).toContain('rgba(250,225,130,1) 100%');
    // Modifier tidak jadi kotak DOM sendiri.
    expect(el(hud, 'grad').parent).toBeNull();
    expect(el(hud, 'scale').parent).toBeNull();
    const group = el(hud, 'group');
    expect(group.style.opacity).toBe('0.75');
    expect(group.style.display).toBe('flex');
    const label = el(hud, 'label');
    expect(label.parent).toBe(group);
    expect(label.style.transform).toContain('scale(0.8)');
    expect(label.style.fontFamily).toContain('Fredoka One');
    expect(label.style.textShadow).toContain('rgba(0,0,0,0.449');
    // TextScaled: font mengecil mengikuti kotak 150x40, bukan 14px pas.
    const fontSize = Number.parseFloat(label.style.fontSize ?? '');
    expect(fontSize).toBeGreaterThan(8);
    expect(fontSize).toBeLessThan(40);
    expect(label.textContent).toBe('Desa Hijau Asri');
  });

  it('UIFlexItem grow DomHud sama dengan Luau (slice37)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const flex = (id: string, grow: number) => node(
      id, 'UIFlexItem', 'Flex', {
        FlexMode: enumV('Custom'), GrowRatio: grow, ShrinkRatio: 0,
        ItemLineAlignment: enumV('End'),
      });
    const snapshot: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('frame', 'Frame', 'Frame', {
          Size: udim2(0, 300, 0, 100), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('list', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('a', 'Frame', 'A', {
            LayoutOrder: 1, Size: udim2(0, 50, 0, 20), Visible: true,
            BackgroundTransparency: 0, BorderSizePixel: 0,
          }, [flex('flex-a', 1)]),
          node('b', 'Frame', 'B', {
            LayoutOrder: 2, Size: udim2(0, 50, 0, 20), Visible: true,
            BackgroundTransparency: 0, BorderSizePixel: 0,
          }, [flex('flex-b', 3)]),
          node('c', 'Frame', 'C', {
            LayoutOrder: 3, Size: udim2(0, 100, 0, 20), Visible: true,
            BackgroundTransparency: 0, BorderSizePixel: 0,
          }),
        ]),
      ])],
      world: [],
    };
    hud.update(snapshot, { width: 800, height: 600 });
    // Custom: free 100 rasio authored 1:3 -> A 75
    // (y End = 80), B 125, C 100.
    expect(el(hud, 'a').style.width).toBe('75px');
    expect(el(hud, 'a').style.top).toBe('80px');
    expect(el(hud, 'b').style.width).toBe('125px');
    expect(el(hud, 'b').style.left).toBe('75px');
    expect(el(hud, 'c').style.left).toBe('200px');
    expect(el(hud, 'flex-a').parent).toBeNull();
    // Grow resmi 1:0: rasio authored 3 vs 1 diabaikan,
    // free 100 sama rata -> A/B 100 (Dot PR104 R2 P2).
    const frame = snapshot.screen[0]!.children[0]!;
    const flexA = frame.children[1]!.children[0]!;
    const flexB = frame.children[2]!.children[0]!;
    flexA.props.FlexMode = enumV('Grow');
    flexA.props.GrowRatio = 3;
    flexB.props.FlexMode = enumV('Grow');
    flexB.props.GrowRatio = 1;
    hud.update(snapshot, { width: 800, height: 600 });
    expect(el(hud, 'a').style.width).toBe('100px');
    expect(el(hud, 'b').style.width).toBe('100px');
    expect(el(hud, 'b').style.left).toBe('100px');
    expect(el(hud, 'c').style.left).toBe('200px');
    // Wraps + shrink partisi sama measure/placement
    // (Dot PR104 R3 P2, cermin Luau): A 250 shrink ke
    // 200, B lebar 50 wrap garis kedua; tinggi parent
    // AutomaticSize Y = 40, B top 20.
    const wrapSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('wframe', 'Frame', 'WFrame', {
          Size: udim2(0, 200, 0, 20), Visible: true,
          AutomaticSize: enumV('Y'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('wlist', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'), Wraps: true,
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('wa', 'Frame', 'WA', {
            LayoutOrder: 1, Size: udim2(0, 250, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }, [node('flex-wa', 'UIFlexItem', 'Flex', {
            FlexMode: enumV('Shrink'), GrowRatio: 0,
            ShrinkRatio: 1,
          })]),
          node('wb', 'Frame', 'WB', {
            LayoutOrder: 2, Size: udim2(0, 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
        ]),
      ])],
      world: [],
    };
    hud.update(wrapSnap, { width: 800, height: 600 });
    expect(el(hud, 'wa').style.width).toBe('200px');
    expect(el(hud, 'wframe').style.height).toBe('40px');
    expect(el(hud, 'wb').style.left).toBe('0px');
    expect(el(hud, 'wb').style.top).toBe('20px');
    // Clamped main axis (Dot PR104 R4 P2, cermin
    // Luau): parent authored 200, UISizeConstraint
    // MaxSize.X 150 -> placement limit 150, A 120 +
    // B 50 wrap garis kedua. Measure AutomaticSize
    // basis ter-clamp sama: tinggi 40, B (0,20).
    const clampSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('cframe', 'Frame', 'CFrame', {
          Size: udim2(0, 200, 0, 20), Visible: true,
          AutomaticSize: enumV('Y'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('clist', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'), Wraps: true,
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('cclamp', 'UISizeConstraint', 'Clamp', {
            MaxSize: vec2(150, 1000), MinSize: vec2(0, 0),
          }),
          node('ca', 'Frame', 'CA', {
            LayoutOrder: 1, Size: udim2(0, 120, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }, [node('flex-ca', 'UIFlexItem', 'Flex', {
            FlexMode: enumV('Shrink'), GrowRatio: 0,
            ShrinkRatio: 1,
          })]),
          node('cb', 'Frame', 'CB', {
            LayoutOrder: 2, Size: udim2(0, 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
        ]),
      ])],
      world: [],
    };
    hud.update(clampSnap, { width: 800, height: 600 });
    expect(el(hud, 'cframe').style.width).toBe('150px');
    expect(el(hud, 'cframe').style.height).toBe('40px');
    expect(el(hud, 'ca').style.width).toBe('120px');
    expect(el(hud, 'cb').style.left).toBe('0px');
    expect(el(hud, 'cb').style.top).toBe('20px');
    // Nested flex auto axis (new brief Rizky
    // 2026-12-20, cermin Luau): A authored 150
    // AutomaticSize Y berisi Wraps 60+60 (h 20
    // pra-flex); shrink outer ke 100 -> inner wrap
    // 2 garis, A h 40, parent h 40, inner kedua
    // (0,20), B outer left 100.
    const nestedSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('nframe', 'Frame', 'NFrame', {
          Size: udim2(0, 200, 0, 20), Visible: true,
          AutomaticSize: enumV('Y'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('nlist', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('na', 'Frame', 'NA', {
            LayoutOrder: 1, Size: udim2(0, 150, 0, 20),
            Visible: true, AutomaticSize: enumV('Y'),
            BackgroundTransparency: 0, BorderSizePixel: 0,
          }, [
            node('flex-na', 'UIFlexItem', 'Flex', {
              FlexMode: enumV('Shrink'), GrowRatio: 0,
              ShrinkRatio: 1,
            }),
            node('ninner', 'UIListLayout', 'Inner', {
              FillDirection: enumV('Horizontal'),
              SortOrder: enumV('LayoutOrder'), Wraps: true,
              Padding: { __t: 'UDim', v: [0, 0] },
            }),
            node('n1', 'Frame', 'N1', {
              LayoutOrder: 1, Size: udim2(0, 60, 0, 20),
              Visible: true, BackgroundTransparency: 0,
              BorderSizePixel: 0,
            }),
            node('n2', 'Frame', 'N2', {
              LayoutOrder: 2, Size: udim2(0, 60, 0, 20),
              Visible: true, BackgroundTransparency: 0,
              BorderSizePixel: 0,
            }),
          ]),
          node('nb', 'Frame', 'NB', {
            LayoutOrder: 2, Size: udim2(0, 100, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
        ]),
      ])],
      world: [],
    };
    flexStats.remeasureVisits = 0;
    hud.update(nestedSnap, { width: 800, height: 600 });
    // Main NA berubah -> remeasure jalan (>0).
    expect(flexStats.remeasureVisits).toBeGreaterThan(0);
    expect(el(hud, 'na').style.width).toBe('100px');
    expect(el(hud, 'na').style.height).toBe('40px');
    expect(el(hud, 'nframe').style.height).toBe('40px');
    expect(el(hud, 'n2').style.left).toBe('0px');
    expect(el(hud, 'n2').style.top).toBe('20px');
    expect(el(hud, 'nb').style.left).toBe('100px');
    expect(el(hud, 'nb').style.top).toBe('0px');
    // Grow reclamp MaxSize (Dot newbrief R1 P2, cermin
    // Luau): A 100 Grow cap 120, B 50 Grow, C 50,
    // parent 300 free 100 -> A 120, sisa ke B 130.
    const capSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('gframe', 'Frame', 'GFrame', {
          Size: udim2(0, 300, 0, 20), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('glist', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('ga', 'Frame', 'GA', {
            LayoutOrder: 1, Size: udim2(0, 100, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }, [
            node('flex-ga', 'UIFlexItem', 'Flex', {
              FlexMode: enumV('Grow'), GrowRatio: 1,
              ShrinkRatio: 0,
            }),
            node('cap-ga', 'UISizeConstraint', 'Cap', {
              MaxSize: vec2(120, 1000), MinSize: vec2(0, 0),
            }),
          ]),
          node('gb', 'Frame', 'GB', {
            LayoutOrder: 2, Size: udim2(0, 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }, [node('flex-gb', 'UIFlexItem', 'Flex', {
            FlexMode: enumV('Grow'), GrowRatio: 1,
            ShrinkRatio: 0,
          })]),
          node('gc', 'Frame', 'GC', {
            LayoutOrder: 3, Size: udim2(0, 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
        ]),
      ])],
      world: [],
    };
    hud.update(capSnap, { width: 800, height: 600 });
    expect(el(hud, 'ga').style.width).toBe('120px');
    expect(el(hud, 'gb').style.width).toBe('130px');
    expect(el(hud, 'gc').style.left).toBe('250px');
    // Shrink lantai MinSize (slice38, cermin Luau):
    // parent 200, A 100 Shrink MinSize.X 80, B 100
    // Shrink, C 50, overflow 50 -> A 80, B 70, C x150.
    const shrinkSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('sframe', 'Frame', 'SFrame', {
          Size: udim2(0, 200, 0, 20), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('slist', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('sa', 'Frame', 'SA', {
            LayoutOrder: 1, Size: udim2(0, 100, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }, [
            node('flex-sa', 'UIFlexItem', 'Flex', {
              FlexMode: enumV('Shrink'), GrowRatio: 0,
              ShrinkRatio: 1,
            }),
            node('min-sa', 'UISizeConstraint', 'Min', {
              MaxSize: vec2(0, 0), MinSize: vec2(80, 0),
            }),
          ]),
          node('sb', 'Frame', 'SB', {
            LayoutOrder: 2, Size: udim2(0, 100, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }, [node('flex-sb', 'UIFlexItem', 'Flex', {
            FlexMode: enumV('Shrink'), GrowRatio: 0,
            ShrinkRatio: 1,
          })]),
          node('sc', 'Frame', 'SC', {
            LayoutOrder: 3, Size: udim2(0, 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
        ]),
      ])],
      world: [],
    };
    hud.update(shrinkSnap, { width: 800, height: 600 });
    expect(el(hud, 'sa').style.width).toBe('80px');
    expect(el(hud, 'sb').style.width).toBe('70px');
    expect(el(hud, 'sc').style.left).toBe('150px');
    // No-flex: remeasure nol kunjungan (Dot newbrief
    // R1 P2) walau nested list AutomaticSize dalam.
    const noFlexSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('xframe', 'Frame', 'XFrame', {
          Size: udim2(0, 200, 0, 20), Visible: true,
          AutomaticSize: enumV('Y'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('xlist', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('xa', 'Frame', 'XA', {
            LayoutOrder: 1, Size: udim2(0, 150, 0, 20),
            Visible: true, AutomaticSize: enumV('Y'),
            BackgroundTransparency: 0, BorderSizePixel: 0,
          }, [
            node('xinner', 'UIListLayout', 'Inner', {
              FillDirection: enumV('Horizontal'),
              SortOrder: enumV('LayoutOrder'), Wraps: true,
              Padding: { __t: 'UDim', v: [0, 0] },
            }),
            node('x1', 'Frame', 'X1', {
              LayoutOrder: 1, Size: udim2(0, 60, 0, 20),
              Visible: true, BackgroundTransparency: 0,
              BorderSizePixel: 0,
            }),
            node('x2', 'Frame', 'X2', {
              LayoutOrder: 2, Size: udim2(0, 60, 0, 20),
              Visible: true, BackgroundTransparency: 0,
              BorderSizePixel: 0,
            }),
          ]),
          node('xb', 'Frame', 'XB', {
            LayoutOrder: 2, Size: udim2(0, 40, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
        ]),
      ])],
      world: [],
    };
    flexStats.remeasureVisits = 0;
    hud.update(noFlexSnap, { width: 800, height: 600 });
    expect(flexStats.remeasureVisits).toBe(0);
    expect(el(hud, 'xa').style.height).toBe('20px');
    expect(el(hud, 'xframe').style.height).toBe('20px');
    // Nested Grow depth 12 (Dot newbrief R2 P2):
    // measure silang sekali sesudah flex tiap level,
    // kunjungan linear bukan 2^12. Tiap level Grow
    // AutoY + leaf 10: lebar 400 -> menyusut 10/level,
    // tinggi 20.
    const deepLevel = (depth: number): GuiNode => node(
      `d${depth}`, 'Frame', `D${depth}`, {
        LayoutOrder: 1, Size: udim2(0, 50, 0, 20),
        Visible: true, AutomaticSize: enumV('Y'),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      }, [
        node(`dflex${depth}`, 'UIFlexItem', 'Flex', {
          FlexMode: enumV('Grow'), GrowRatio: 1,
          ShrinkRatio: 0,
        }),
        node(`dlist${depth}`, 'UIListLayout', 'List', {
          FillDirection: enumV('Horizontal'),
          SortOrder: enumV('LayoutOrder'), Wraps: true,
          Padding: { __t: 'UDim', v: [0, 0] },
        }),
        ...(depth < 12 ? [deepLevel(depth + 1)] : []),
        node(`dleaf${depth}`, 'Frame', `Leaf${depth}`, {
          LayoutOrder: 2, Size: udim2(0, 10, 0, 20),
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 0,
        }),
      ]);
    const deepSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('dframe', 'Frame', 'DFrame', {
          Size: udim2(0, 400, 0, 20), Visible: true,
          AutomaticSize: enumV('Y'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('dlist0', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          deepLevel(1),
        ]),
      ])],
      world: [],
    };
    flexStats.remeasureVisits = 0;
    flexStats.measureVisits = 0;
    hud.update(deepSnap, { width: 800, height: 600 });
    expect(el(hud, 'd1').style.width).toBe('400px');
    expect(el(hud, 'd1').style.height).toBe('20px');
    expect(el(hud, 'd12').style.width).toBe('290px');
    expect(el(hud, 'd12').style.height).toBe('20px');
    expect(el(hud, 'dframe').style.height).toBe('20px');
    // Bound linear: contentSize + placement, beberapa
    // kunjungan per level; eksponensial lama ribuan.
    // P3 Dot PR106 R2: positif + ceiling, kedua fixture.
    expect(flexStats.measureVisits).toBeGreaterThan(0);
    expect(flexStats.remeasureVisits).toBeGreaterThan(0);
    expect(flexStats.measureVisits).toBeLessThanOrEqual(8 * 12 + 16);
    expect(flexStats.remeasureVisits).toBeLessThanOrEqual(8 * 12 + 16);
    // Implicit Fill (Dot PR106 R1 P2): tanpa UIFlexItem,
    // HorizontalFlex=Fill di tiap level — defer effective
    // mode, bound + geometri sama deepGrow eksplisit.
    const deepFillLevel = (depth: number): GuiNode =>
      node(`f${depth}`, 'Frame', `F${depth}`, {
        LayoutOrder: 1, Size: udim2(0, 50, 0, 20),
        Visible: true, AutomaticSize: enumV('Y'),
        BackgroundTransparency: 0, BorderSizePixel: 0,
      }, [
        node(`flist${depth}`, 'UIListLayout', 'List', {
          FillDirection: enumV('Horizontal'),
          SortOrder: enumV('LayoutOrder'), Wraps: true,
          HorizontalFlex: enumV('Fill'),
          Padding: { __t: 'UDim', v: [0, 0] },
        }),
        ...(depth < 12 ? [deepFillLevel(depth + 1)] : []),
        node(`fleaf${depth}`, 'Frame', `Leaf${depth}`, {
          LayoutOrder: 2, Size: udim2(0, 10, 0, 20),
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 0,
        }, [node(`fflex${depth}`, 'UIFlexItem', 'Flex', {
          FlexMode: enumV('None'), GrowRatio: 1,
          ShrinkRatio: 1,
        })]),
      ]);
    const deepFillSnap: GuiSnapshot = {
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('fframe', 'Frame', 'FFrame', {
          Size: udim2(0, 400, 0, 20), Visible: true,
          AutomaticSize: enumV('Y'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('flist0', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            HorizontalFlex: enumV('Fill'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          deepFillLevel(1),
        ]),
      ])],
      world: [],
    };
    flexStats.remeasureVisits = 0;
    flexStats.measureVisits = 0;
    hud.update(deepFillSnap, { width: 800, height: 600 });
    expect(el(hud, 'f1').style.width).toBe('400px');
    expect(el(hud, 'f1').style.height).toBe('20px');
    expect(el(hud, 'f12').style.width).toBe('290px');
    expect(el(hud, 'f12').style.height).toBe('20px');
    expect(el(hud, 'fframe').style.height).toBe('20px');
    // P3 Dot PR106 R2: positif + ceiling, kedua fixture.
    expect(flexStats.measureVisits).toBeGreaterThan(0);
    expect(flexStats.remeasureVisits).toBeGreaterThan(0);
    expect(flexStats.measureVisits).toBeLessThanOrEqual(8 * 12 + 16);
    expect(flexStats.remeasureVisits).toBeLessThanOrEqual(8 * 12 + 16);
    // UIFlexAlignment (slice39, cermin Luau):
    // SpaceBetween 300/50x3 -> x 0/125/250; Fill main
    // 50+100 -> 125/175; Fill cross -> tinggi 100.
    const alignSnap = (mode: string): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('aframe', 'Frame', 'AFrame', {
          Size: udim2(0, 300, 0, 100), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('alist', 'UIListLayout', 'List', {
            FillDirection: enumV('Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            HorizontalFlex: enumV(mode),
            VerticalFlex: enumV(mode === 'Fill' ? 'Fill' : 'None'),
            Padding: { __t: 'UDim', v: [0, 0] },
          }),
          node('a1', 'Frame', 'A1', {
            LayoutOrder: 1, Size: udim2(0, 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
          node('a2', 'Frame', 'A2', {
            LayoutOrder: 2,
            Size: udim2(0, mode === 'Fill' ? 100 : 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          }),
          ...(mode === 'Fill' ? [] : [node('a3', 'Frame', 'A3', {
            LayoutOrder: 3, Size: udim2(0, 50, 0, 20),
            Visible: true, BackgroundTransparency: 0,
            BorderSizePixel: 0,
          })]),
        ]),
      ])],
      world: [],
    });
    hud.update(alignSnap('SpaceBetween'), { width: 800, height: 600 });
    expect(el(hud, 'a1').style.left).toBe('0px');
    expect(el(hud, 'a2').style.left).toBe('125px');
    expect(el(hud, 'a3').style.left).toBe('250px');
    hud.update(alignSnap('SpaceAround'), { width: 800, height: 600 });
    expect(el(hud, 'a1').style.left).toBe('25px');
    expect(el(hud, 'a3').style.left).toBe('225px');
    hud.update(alignSnap('Fill'), { width: 800, height: 600 });
    expect(el(hud, 'a1').style.width).toBe('125px');
    expect(el(hud, 'a2').style.width).toBe('175px');
    expect(el(hud, 'a1').style.height).toBe('100px');
    expect(el(hud, 'a2').style.left).toBe('125px');
    // UITableLayout (slice40, cermin Luau): colW 70/80,
    // rowH 30/25, Padding 10/5; FillEmptySpaceColumns
    // track sama rata 290 -> 145/145 (Dot PR107 R1 P2).
    const cell = (id: string, order: number, w: number, h: number) =>
      node(id, 'Frame', id, {
        LayoutOrder: order, Size: udim2(0, w, 0, h),
        Visible: true, BackgroundTransparency: 0,
        BorderSizePixel: 0,
      });
    const tableSnap = (fillCols: boolean): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('tframe', 'Frame', 'TFrame', {
          Size: udim2(0, 300, 0, 100), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('tlayout', 'UITableLayout', 'Table', {
            FillDirection: enumV('Vertical'),
            SortOrder: enumV('LayoutOrder'),
            MajorAxis: enumV('RowMajor'),
            FillEmptySpaceColumns: fillCols,
            FillEmptySpaceRows: false,
            Padding: udim2(0, 10, 0, 5),
          }),
          node('trow1', 'Frame', 'Row1', {
            LayoutOrder: 1, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [cell('tc11', 1, 50, 20), cell('tc12', 2, 80, 30)]),
          node('trow2', 'Frame', 'Row2', {
            LayoutOrder: 2, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [cell('tc21', 1, 70, 10), cell('tc22', 2, 40, 25)]),
        ]),
      ])],
      world: [],
    });
    hud.update(tableSnap(false), { width: 800, height: 600 });
    expect(el(hud, 'tc11').style.width).toBe('70px');
    expect(el(hud, 'tc11').style.height).toBe('30px');
    expect(el(hud, 'tc12').style.left).toBe('80px');
    expect(el(hud, 'trow2').style.top).toBe('35px');
    expect(el(hud, 'tc21').style.height).toBe('25px');
    hud.update(tableSnap(true), { width: 800, height: 600 });
    expect(el(hud, 'tc11').style.width).toBe('145px');
    expect(el(hud, 'tc12').style.width).toBe('145px');
    expect(el(hud, 'tc12').style.left).toBe('155px');
    // Floor MinSize sebelum origin + overflow +
    // padding negatif signed (cermin Luau).
    const constraint = (id: string, minX: number) =>
      node(id, 'UISizeConstraint', id, {
        MinSize: vec2(minX, 0), MaxSize: vec2(0, 0),
      });
    const floorSnap = (min2: number): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('fframe', 'Frame', 'FFrame', {
          Size: udim2(0, 200, 0, 100), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('flayout', 'UITableLayout', 'Table', {
            FillDirection: enumV('Vertical'),
            SortOrder: enumV('LayoutOrder'),
            MajorAxis: enumV('RowMajor'),
            FillEmptySpaceColumns: true,
            FillEmptySpaceRows: false,
            Padding: udim2(0, 0, 0, 0),
          }),
          node('frow', 'Frame', 'Row', {
            LayoutOrder: 1, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [
            node('fc1', 'Frame', 'C1', {
              LayoutOrder: 1, Size: udim2(0, 50, 0, 20),
              Visible: true, BackgroundTransparency: 0,
              BorderSizePixel: 0,
            }, [constraint('fcon1', 160)]),
            node('fc2', 'Frame', 'C2', {
              LayoutOrder: 2, Size: udim2(0, 50, 0, 20),
              Visible: true, BackgroundTransparency: 0,
              BorderSizePixel: 0,
            }, min2 > 0 ? [constraint('fcon2', min2)] : []),
          ]),
        ]),
      ])],
      world: [],
    });
    hud.update(floorSnap(0), { width: 800, height: 600 });
    expect(el(hud, 'fc1').style.width).toBe('160px');
    expect(el(hud, 'fc2').style.width).toBe('40px');
    expect(el(hud, 'fc2').style.left).toBe('160px');
    hud.update(floorSnap(80), { width: 800, height: 600 });
    expect(el(hud, 'fc1').style.width).toBe('160px');
    expect(el(hud, 'fc2').style.width).toBe('80px');
    expect(el(hud, 'fc2').style.left).toBe('160px');
    const negSnap: GuiSnapshot = ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('nframe', 'Frame', 'NFrame', {
          Size: udim2(0, 300, 0, 100), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('nlayout', 'UITableLayout', 'Table', {
            FillDirection: enumV('Vertical'),
            SortOrder: enumV('LayoutOrder'),
            MajorAxis: enumV('RowMajor'),
            FillEmptySpaceColumns: false,
            FillEmptySpaceRows: false,
            Padding: udim2(0, -10, 0, -5),
          }),
          node('nrow1', 'Frame', 'Row1', {
            LayoutOrder: 1, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [cell('nc1', 1, 50, 20), cell('nc2', 2, 50, 20)]),
          node('nrow2', 'Frame', 'Row2', {
            LayoutOrder: 2, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [cell('nc3', 1, 50, 20)]),
        ]),
      ])],
      world: [],
    });
    hud.update(negSnap, { width: 800, height: 600 });
    expect(el(hud, 'nc2').style.left).toBe('40px');
    expect(el(hud, 'nrow2').style.top).toBe('15px');
    // Dot PR107 R2 P2: padding negatif + track tidak
    // sama = measure extent aktual (bounding), bukan
    // sum+gap. Kolom 100/20 gap -30: x 0/70, edge
    // 100/90 -> lebar 100 (lama 90). Baris 80/10
    // gap -50: y 0/30, edge 80/40 -> tinggi 80
    // (lama 40). Parent AutomaticSize mengikuti.
    const negExtentSnap = (reverse: boolean): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('uframe', 'Frame', 'UFrame', {
          Size: udim2(0, 300, 0, 100), Visible: true,
          AutomaticSize: enumV('XY'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('ulayout', 'UITableLayout', 'Table', {
            FillDirection: enumV('Vertical'),
            SortOrder: enumV('LayoutOrder'),
            MajorAxis: enumV('RowMajor'),
            FillEmptySpaceColumns: false,
            FillEmptySpaceRows: false,
            Padding: reverse
              ? udim2(0, -50, 0, -50) : udim2(0, -30, 0, -50),
          }),
          node('urow1', 'Frame', 'Row1', {
            LayoutOrder: 1, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, reverse
            ? [cell('uc1', 1, 20, 10), cell('uc2', 2, 100, 10)]
            : [cell('uc1', 1, 100, 80), cell('uc2', 2, 20, 10)]),
          node('urow2', 'Frame', 'Row2', {
            LayoutOrder: 2, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, reverse
            ? [cell('uc3', 1, 10, 80), cell('uc4', 2, 10, 10)]
            : [cell('uc3', 1, 10, 10), cell('uc4', 2, 10, 10)]),
        ]),
      ])],
      world: [],
    });
    hud.update(negExtentSnap(false), { width: 800, height: 600 });
    expect(el(hud, 'uframe').style.width).toBe('100px');
    expect(el(hud, 'uframe').style.height).toBe('80px');
    expect(el(hud, 'uc2').style.left).toBe('70px');
    expect(el(hud, 'urow2').style.top).toBe('30px');
    // Terbalik: kolom 20/100 gap -50 -> start mentah
    // 0/-30, baris 10/80 gap -50 -> 0/-40. Bounding
    // tetap 100x80 dan posisi dinormalisasi offset
    // +30/+40 agar extent mulai di origin parent.
    hud.update(negExtentSnap(true), { width: 800, height: 600 });
    expect(el(hud, 'uframe').style.width).toBe('100px');
    expect(el(hud, 'uframe').style.height).toBe('80px');
    expect(el(hud, 'uc1').style.left).toBe('30px');
    expect(el(hud, 'uc2').style.left).toBe('0px');
    expect(el(hud, 'urow1').style.top).toBe('40px');
    expect(el(hud, 'urow2').style.top).toBe('0px');
    // ColumnMajor cermin Luau: kolom 20/100, baris
    // 10/80, gap -50/-50 -> bounding 100x80, kolom
    // x 30/0, sel baris y 40/0.
    const negColSnap: GuiSnapshot = ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('uframe', 'Frame', 'UFrame', {
          Size: udim2(0, 300, 0, 100), Visible: true,
          AutomaticSize: enumV('XY'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('ulayout', 'UITableLayout', 'Table', {
            FillDirection: enumV('Vertical'),
            SortOrder: enumV('LayoutOrder'),
            MajorAxis: enumV('ColumnMajor'),
            FillEmptySpaceColumns: false,
            FillEmptySpaceRows: false,
            Padding: udim2(0, -50, 0, -50),
          }),
          node('urow1', 'Frame', 'Col1', {
            LayoutOrder: 1, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [cell('uc1', 1, 20, 10), cell('uc2', 2, 10, 80)]),
          node('urow2', 'Frame', 'Col2', {
            LayoutOrder: 2, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [cell('uc3', 1, 100, 10), cell('uc4', 2, 10, 10)]),
        ]),
      ])],
      world: [],
    });
    hud.update(negColSnap, { width: 800, height: 600 });
    expect(el(hud, 'uframe').style.width).toBe('100px');
    expect(el(hud, 'uframe').style.height).toBe('80px');
    expect(el(hud, 'urow1').style.left).toBe('30px');
    expect(el(hud, 'urow2').style.left).toBe('0px');
    expect(el(hud, 'uc1').style.top).toBe('40px');
    expect(el(hud, 'uc2').style.top).toBe('0px');
    // P3 Dot PR107: baris kosong sebelum baris h20,
    // Padding gapY=12: track kosong 0 tapi gap tetap
    // -> baris2 top 12, extent parent 50x32.
    const emptyRowSnap: GuiSnapshot = ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('eframe', 'Frame', 'EFrame', {
          Size: udim2(0, 300, 0, 100), Visible: true,
          AutomaticSize: enumV('XY'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('elayout', 'UITableLayout', 'Table', {
            FillDirection: enumV('Vertical'),
            SortOrder: enumV('LayoutOrder'),
            MajorAxis: enumV('RowMajor'),
            FillEmptySpaceColumns: false,
            FillEmptySpaceRows: false,
            Padding: udim2(0, 0, 0, 12),
          }),
          node('erow1', 'Frame', 'Row1', {
            LayoutOrder: 1, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }),
          node('erow2', 'Frame', 'Row2', {
            LayoutOrder: 2, Size: udim2(0, 10, 0, 10),
            Visible: true, BackgroundTransparency: 1,
            BorderSizePixel: 0,
          }, [cell('ec1', 1, 50, 20)]),
        ]),
      ])],
      world: [],
    });
    hud.update(emptyRowSnap, { width: 800, height: 600 });
    expect(el(hud, 'erow1').style.height).toBe('0px');
    expect(el(hud, 'erow2').style.top).toBe('12px');
    expect(el(hud, 'eframe').style.width).toBe('50px');
    expect(el(hud, 'eframe').style.height).toBe('32px');
    // UIPageLayout (slice41, cermin Luau): 3 halaman
    // container 200x100 Padding 10, halaman full-size
    // (authored 50x50 diabaikan), aktif di origin,
    // lain x=210/420, content 620x100, container clip.
    const pageSnap = (
      current: string | null, vertical = false,
    ): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('pframe', 'Frame', 'PFrame', {
          Size: udim2(0, 200, 0, 100), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }, [
          node('playout', 'UIPageLayout', 'Page', {
            FillDirection: enumV(
              vertical ? 'Vertical' : 'Horizontal'),
            SortOrder: enumV('LayoutOrder'),
            Padding: udim(0, 10),
            ...(current
              ? { CurrentPage: { __ref: current } } : {}),
          }),
          cell('p1', 1, 50, 50),
          cell('p2', 2, 50, 50),
          cell('p3', 3, 50, 50),
        ]),
      ])],
      world: [],
    });
    hud.update(pageSnap(null), { width: 800, height: 600 });
    expect(el(hud, 'p1').style.left).toBe('0px');
    expect(el(hud, 'p2').style.left).toBe('210px');
    expect(el(hud, 'p3').style.left).toBe('420px');
    expect(el(hud, 'p1').style.width).toBe('200px');
    expect(el(hud, 'p1').style.height).toBe('100px');
    expect(el(hud, 'pframe').style.overflowX).toBe('hidden');
    expect(el(hud, 'pframe').style.overflowY).toBe('hidden');
    // Next (CurrentPage=p2): p1 x=-210, p2 origin.
    hud.update(pageSnap('p2'), { width: 800, height: 600 });
    expect(el(hud, 'p1').style.left).toBe('-210px');
    expect(el(hud, 'p2').style.left).toBe('0px');
    expect(el(hud, 'p3').style.left).toBe('210px');
    // Vertical: y 0/110/220.
    hud.update(pageSnap(null, true), { width: 800, height: 600 });
    expect(el(hud, 'p1').style.top).toBe('0px');
    expect(el(hud, 'p2').style.top).toBe('110px');
    expect(el(hud, 'p3').style.top).toBe('220px');
    expect(el(hud, 'p2').style.left).toBe('0px');
    // AbsoluteContentSize cermin: extent 620x100
    // horizontal, 200x320 vertical, current index.
    const pageContainer = pageSnap('p2').screen[0]!
      .children[0]!;
    const pageNode = pageContainer.children[0]!;
    const pg = pageLayout(pageContainer, pageNode, 200, 100);
    expect(pg.totalW).toBe(620);
    expect(pg.totalH).toBe(100);
    expect(pg.current).toBe(1);
    expect(pg.pages.map((page) => page.id))
      .toEqual(['p1', 'p2', 'p3']);
    const vertContainer = pageSnap(null, true).screen[0]!
      .children[0]!;
    const vg = pageLayout(
      vertContainer, vertContainer.children[0]!, 200, 100);
    expect(vg.totalW).toBe(200);
    expect(vg.totalH).toBe(320);
    expect(vg.current).toBe(0);
  });

  it('CanvasGroup GroupColor3 tint feColorMatrix + putih/prune bersih (slice25)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snap = (
      tint: GuiNode['props'][string], withGroup = true,
    ): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true },
        withGroup ? [
          node('group', 'CanvasGroup', 'Group', {
            Size: udim2(0, 150, 0, 52), Visible: true,
            BackgroundTransparency: 1, GroupTransparency: 0.25,
            GroupColor3: tint, BorderSizePixel: 0,
          }, [
            node('inner', 'CanvasGroup', 'Inner', {
              Size: udim2(0, 80, 0, 40), Visible: true,
              BackgroundTransparency: 1,
              GroupColor3: color(0, 1, 1), BorderSizePixel: 0,
            }, [
              node('label', 'TextLabel', 'Label', {
                Text: 'Tint', Size: udim2(1, 0, 1, 0), Visible: true,
                BackgroundTransparency: 1, TextColor3: color(1, 1, 1),
              }),
            ]),
          ]),
        ] : [])],
      world: [],
    });
    const svgDefs = () => (hud.root as unknown as FakeElement)
      .children.filter((c) => c.tagName === 'svg');
    const matrices = () => svgDefs().flatMap((svg) => svg.children
      .flatMap((f) => f.children.map((m) => ({
        filter: f as unknown as Record<string, string>,
        matrix: m as unknown as Record<string, string>,
      }))));
    hud.update(snap(color(1, 0.5, 0)), { width: 800, height: 600 });
    const group = el(hud, 'group');
    const inner = el(hud, 'inner');
    expect(group.style.opacity).toBe('0.75');
    expect(group.style.filter).toMatch(/^url\(#rbxl-group-tint-\d+-1-group\)$/);
    expect(inner.style.filter).toMatch(/^url\(#rbxl-group-tint-\d+-2-inner\)$/);
    expect(group.style.filter).not.toBe(inner.style.filter);
    const defs = matrices();
    expect(defs).toHaveLength(2);
    expect(defs[0]?.filter['color-interpolation-filters']).toBe('sRGB');
    expect(defs[0]?.filter.width).toBe('300%');
    // Diagonal RGB multiply, alpha identitas.
    expect(defs[0]?.matrix.values).toBe(
      '1 0 0 0 0 0 0.5 0 0 0 0 0 0 0 0 0 0 0 1 0');
    expect(defs[1]?.matrix.values).toBe(
      '0 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0');
    // Kanal di luar 0..1 ter-clamp, def yang sama dipakai ulang.
    hud.update(snap(color(2, -1, 0.25)), { width: 800, height: 600 });
    expect(matrices()).toHaveLength(2);
    expect(matrices()[0]?.matrix.values).toBe(
      '1 0 0 0 0 0 0 0 0 0 0 0 0.25 0 0 0 0 0 1 0');
    // Putih = tanpa filter + def luar dibuang, inner tetap.
    hud.update(snap(color(1, 1, 1)), { width: 800, height: 600 });
    expect(el(hud, 'group').style.filter).toBe('');
    expect(matrices()).toHaveLength(1);
    // Prune grup: def inner ikut dibuang, tidak orphan.
    hud.update(snap(color(1, 0, 0), false), { width: 800, height: 600 });
    expect(matrices()).toHaveLength(0);
    // Missing GroupColor3 = putih default, tanpa filter.
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('plain', 'CanvasGroup', 'Plain', {
          Size: udim2(0, 50, 0, 50), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
        }),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    expect(el(hud, 'plain').style.filter).toBe('');
    expect(matrices()).toHaveLength(0);
  });

  it('dua DomHud dokumen sama: id grup sama, tint beda, dispose satu (P3 PR92)', () => {
    const container = installFakeDom();
    const hudA = makeHud(container);
    const hudB = makeHud(container);
    const snap = (tint: GuiNode['props'][string]): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('group', 'CanvasGroup', 'Group', {
          Size: udim2(0, 150, 0, 52), Visible: true,
          BackgroundTransparency: 1, GroupColor3: tint,
          BorderSizePixel: 0,
        }),
      ])],
      world: [],
    });
    hudA.update(snap(color(1, 0, 0)), { width: 800, height: 600 });
    hudB.update(snap(color(0, 0, 1)), { width: 800, height: 600 });
    const filterA = el(hudA, 'group').style.filter ?? '';
    const filterB = el(hudB, 'group').style.filter ?? '';
    // url(#id) dokumen-global: id harus beda antar-HUD walau
    // instance id sama, dan matrix masing-masing miliknya.
    expect(filterA).toMatch(/^url\(#rbxl-group-tint-\d+-1-group\)$/);
    expect(filterB).toMatch(/^url\(#rbxl-group-tint-\d+-1-group\)$/);
    expect(filterA).not.toBe(filterB);
    const matricesOf = (hud: DomHud) =>
      (hud.root as unknown as FakeElement).children
        .filter((c) => c.tagName === 'svg')
        .flatMap((svg) => svg.children.map((f) => ({
          id: (f as unknown as Record<string, string>).id,
          values: (f.children[0] as unknown as Record<string, string>)
            .values,
        })));
    expect(matricesOf(hudA)).toEqual([{
      id: filterA.slice(5, -1),
      values: '1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0',
    }]);
    expect(matricesOf(hudB)).toEqual([{
      id: filterB.slice(5, -1),
      values: '0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0',
    }]);
    // Dispose A: root+def A hilang dari dokumen, B utuh.
    hudA.dispose();
    expect((hudA.root as unknown as FakeElement).parent).toBeNull();
    expect((hudB.root as unknown as FakeElement).parent)
      .toBe(container);
    expect(matricesOf(hudB)).toHaveLength(1);
    expect(el(hudB, 'group').style.filter).toBe(filterB);
    // B masih update sesudah A dispose (seq tidak tabrakan).
    hudB.update(snap(color(0, 1, 0)), { width: 800, height: 600 });
    expect(matricesOf(hudB)[0]?.values)
      .toBe('0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0');
  });

  it('ImageColor3 tint feColorMatrix eksak + AutoButtonColor (slice26)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snap = (
      tint: GuiNode['props'][string], withImage = true,
    ): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true },
        withImage ? [
          node('img', 'ImageButton', 'Img', {
            Size: udim2(0, 80, 0, 80), Visible: true,
            BackgroundTransparency: 1, BorderSizePixel: 0,
            Image: 'rbxassetid://1', ImageColor3: tint,
            AutoButtonColor: true,
          }),
        ] : [])],
      world: [],
    });
    const matrices = () => (hud.root as unknown as FakeElement)
      .children.filter((c) => c.tagName === 'svg')
      .flatMap((svg) => svg.children.map((f) =>
        (f.children[0] as unknown as Record<string, string>).values));
    hud.update(snap(color(1, 0.5, 0)), { width: 800, height: 600 });
    // Kanal eksak, bukan brightness luminansi (~0.57 lama).
    expect(el(hud, 'img').style.filter)
      .toMatch(/^url\(#rbxl-image-tint-\d+-1-img\)$/);
    expect(matrices()).toEqual([
      '1 0 0 0 0 0 0.5 0 0 0 0 0 0 0 0 0 0 0 1 0']);
    // Hover: brightness AutoButtonColor sesudah tint.
    el(hud, 'img').dispatch('pointerenter');
    expect(el(hud, 'img').style.filter)
      .toMatch(/^url\(#rbxl-image-tint-\d+-1-img\) brightness\(0\.880\)$/);
    el(hud, 'img').dispatch('pointerleave');
    // Putih = tanpa def; prune = def dibuang.
    hud.update(snap(color(1, 1, 1)), { width: 800, height: 600 });
    expect(el(hud, 'img').style.filter).toBe('');
    expect(matrices()).toHaveLength(0);
    hud.update(snap(color(0, 1, 1)), { width: 800, height: 600 });
    expect(matrices()).toHaveLength(1);
    hud.update(snap(color(0, 1, 1), false), { width: 800, height: 600 });
    expect(matrices()).toHaveLength(0);
  });

  it('P3 PR93: assetUrl lokal ter-resolve tint/hover/pressed/reset putih', () => {
    const container = installFakeDom();
    const urls: Record<string, string> = {
      'rbxassetid://1': 'local/base.png',
      'rbxassetid://2': 'local/hover.png',
      'rbxassetid://3': 'local/pressed.png',
    };
    const hud = makeHud(container, () => {}, (image) => urls[image] ?? null);
    const snap = (tint: GuiNode['props'][string]): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('img', 'ImageButton', 'Img', {
          Size: udim2(0, 80, 0, 80), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Image: 'rbxassetid://1', HoverImage: 'rbxassetid://2',
          PressedImage: 'rbxassetid://3', ImageColor3: tint,
          AutoButtonColor: true,
        }),
      ])],
      world: [],
    });
    hud.update(snap(color(1, 0.5, 0)), { width: 800, height: 600 });
    // Aset lokal nyata, bukan placeholder deterministik.
    expect(el(hud, 'img').style.backgroundImage)
      .toBe('url("local/base.png")');
    expect(el(hud, 'img').dataset.placeholder).toBe('');
    expect(el(hud, 'img').children
      .some((c) => c.dataset.placeholderLabel)).toBe(false);
    expect(el(hud, 'img').style.filter)
      .toMatch(/^url\(#rbxl-image-tint-\d+-1-img\)$/);
    // Hover: aset hover ter-resolve + brightness sesudah tint.
    el(hud, 'img').dispatch('pointerenter');
    expect(el(hud, 'img').style.backgroundImage)
      .toBe('url("local/hover.png")');
    expect(el(hud, 'img').style.filter)
      .toMatch(/brightness\(0\.880\)$/);
    // Pressed menang atas hover, brightness lebih gelap.
    el(hud, 'img').dispatch('pointerdown');
    expect(el(hud, 'img').style.backgroundImage)
      .toBe('url("local/pressed.png")');
    expect(el(hud, 'img').style.filter)
      .toMatch(/brightness\(0\.720\)$/);
    el(hud, 'img').dispatch('pointerup');
    expect(el(hud, 'img').style.backgroundImage)
      .toBe('url("local/hover.png")');
    el(hud, 'img').dispatch('pointerleave');
    expect(el(hud, 'img').style.backgroundImage)
      .toBe('url("local/base.png")');
    // Reset putih: filter bersih, aset lokal tetap tampil.
    hud.update(snap(color(1, 1, 1)), { width: 800, height: 600 });
    expect(el(hud, 'img').style.filter).toBe('');
    expect(el(hud, 'img').style.backgroundImage)
      .toBe('url("local/base.png")');
    expect(el(hud, 'img').dataset.placeholder).toBe('');
  });

  it('TextDirection direction/unicode-bidi + align fisik (slice45)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snap = (
      direction: string | undefined, align = 'Left',
    ): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: 'halo', TextSize: 16,
          TextXAlignment: enumV(align),
          ...(direction ? { TextDirection: enumV(direction) } : {}),
        }),
      ])],
      world: [],
    });
    // Tanpa prop (snapshot lama) = Auto: plaintext untuk
    // basis bidi, el dipin LTR eksplisit (P3 Dot PR115:
    // '' mewarisi host RTL, sumbu flex terbalik), Left
    // tetap flex-start fisik.
    hud.update(snap(undefined), { width: 800, height: 600 });
    expect(el(hud, 'lbl').dataset.textDirection).toBe('Auto');
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    expect(el(hud, 'lbl').style.unicodeBidi).toBe('plaintext');
    expect(el(hud, 'lbl').style.justifyContent).toBe('flex-start');
    // RTL memaku direction; flex terbalik dikompensasi
    // supaya Left tetap fisik kiri (flex-end di sumbu rtl).
    hud.update(snap('RightToLeft'), { width: 800, height: 600 });
    expect(el(hud, 'lbl').dataset.textDirection).toBe('RightToLeft');
    expect(el(hud, 'lbl').style.direction).toBe('rtl');
    expect(el(hud, 'lbl').style.unicodeBidi).toBe('');
    expect(el(hud, 'lbl').style.justifyContent).toBe('flex-end');
    expect(el(hud, 'lbl').style.textAlign).toBe('left');
    hud.update(snap('RightToLeft', 'Right'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.justifyContent).toBe('flex-start');
    expect(el(hud, 'lbl').style.textAlign).toBe('right');
    hud.update(snap('RightToLeft', 'Center'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.justifyContent).toBe('center');
    // LTR eksplisit + reset bersih dari rtl sebelumnya.
    hud.update(snap('LeftToRight', 'Right'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    expect(el(hud, 'lbl').style.justifyContent).toBe('flex-end');
    hud.update(snap('Auto'), { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    expect(el(hud, 'lbl').style.unicodeBidi).toBe('plaintext');
  });

  it('RichText satu paragraf inline, direction di wrapper '
    + '(Dot PR113 R1 P2)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snap = (
      text: string, direction: string, align = 'Left',
      rich = true,
    ): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: text, RichText: rich, TextSize: 16,
          TextXAlignment: enumV(align),
          TextDirection: enumV(direction),
        }),
      ])],
      world: [],
    });
    // Latin di paragraf RTL: span BUKAN flex item terpisah
    // (rtl akan membalik urutan flex jadi B/A); satu wrapper
    // paragraf inline, bidi browser mengurutkan run A lalu B
    // (urutan visual dipin tools/textdirection-proof.mjs).
    hud.update(snap('<b>A</b><i>B</i>', 'RightToLeft'),
      { width: 800, height: 600 });
    const lbl = el(hud, 'lbl');
    expect(lbl.children).toHaveLength(1);
    const wrap = lbl.children[0]!;
    expect(wrap.dataset.richParagraph).toBe('1');
    expect(wrap.children.map((c) => c.textContent))
      .toEqual(['A', 'B']);
    // Direction paragraf di wrapper; el dipin LTR eksplisit
    // (P3 Dot PR113: '' mewarisi ancestor RTL, sumbu flex
    // terbalik dan Left fisik jadi kanan) supaya
    // justifyContent fisik (Left = flex-start, bukan
    // kompensasi rtl), textAlign wrapper fisik.
    expect(wrap.style.direction).toBe('rtl');
    expect(wrap.style.unicodeBidi).toBe('');
    expect(wrap.style.textAlign).toBe('left');
    expect(lbl.style.direction).toBe('ltr');
    expect(lbl.style.unicodeBidi).toBe('');
    expect(lbl.style.justifyContent).toBe('flex-start');
    // Ancestor RTL (mis. halaman dir=rtl): pin eksplisit di
    // el menahan warisan, Left tetap flex-start fisik.
    (container as unknown as HTMLElement).style.direction
      = 'rtl';
    hud.update(snap('<b>A</b><i>B</i>', 'RightToLeft'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    expect(el(hud, 'lbl').style.justifyContent)
      .toBe('flex-start');
    expect(el(hud, 'lbl').children[0]!.style.direction)
      .toBe('rtl');
    // Right fisik = flex-end + textAlign right, urutan span
    // DOM tetap A,B.
    hud.update(snap('<b>A</b><i>B</i>', 'RightToLeft', 'Right'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.justifyContent).toBe('flex-end');
    expect(el(hud, 'lbl').children[0]!.style.textAlign)
      .toBe('right');
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['A', 'B']);
    // Campuran RTL/LTR + Auto: basis dari wrapper plaintext,
    // span tetap satu paragraf urutan sumber.
    hud.update(snap('<b>\u05d0\u05d0</b> <i>B</i>', 'Auto'),
      { width: 800, height: 600 });
    const autoWrap = el(hud, 'lbl').children[0]!;
    expect(autoWrap.style.direction).toBe('');
    expect(autoWrap.style.unicodeBidi).toBe('plaintext');
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['\u05d0\u05d0', ' ', 'B']);
    // Ganti direction tanpa ganti teks: gaya wrapper ikut
    // (richKey tidak berubah, blok gaya tetap jalan).
    hud.update(snap('<b>\u05d0\u05d0</b> <i>B</i>', 'LeftToRight'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').children[0]!.style.direction)
      .toBe('ltr');
    expect(el(hud, 'lbl').children[0]!.style.unicodeBidi)
      .toBe('');
    // Rich -> plain: wrapper hilang, direction kembali ke el.
    hud.update(snap('halo', 'RightToLeft', 'Left', false),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').children).toHaveLength(0);
    expect(el(hud, 'lbl').textContent).toBe('halo');
    expect(el(hud, 'lbl').style.direction).toBe('rtl');
    expect(el(hud, 'lbl').style.justifyContent).toBe('flex-end');
    // Transisi RichText Auto -> plain Auto di host RTL
    // (container direction rtl dari atas, P3 Dot PR115):
    // pin LTR outer tidak boleh hilang jadi '' yang mewarisi
    // ancestor RTL — sumbu flex terbalik dan Left fisik
    // jadi kanan. Auto tetap plaintext untuk basis bidi.
    hud.update(snap('<b>A</b><i>B</i>', 'Auto'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    hud.update(snap('halo', 'Auto', 'Left', false),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').children).toHaveLength(0);
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    expect(el(hud, 'lbl').style.unicodeBidi).toBe('plaintext');
    expect(el(hud, 'lbl').style.justifyContent)
      .toBe('flex-start');
    expect(el(hud, 'lbl').style.textAlign).toBe('left');
    // Right fisik plain Auto host RTL = flex-end.
    hud.update(snap('halo', 'Auto', 'Right', false),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    expect(el(hud, 'lbl').style.justifyContent).toBe('flex-end');
    // Balik plain Auto -> RichText Auto: wrapper plaintext,
    // el tetap pin LTR.
    hud.update(snap('<b>A</b><i>B</i>', 'Auto'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').style.direction).toBe('ltr');
    expect(el(hud, 'lbl').children[0]!.style.direction).toBe('');
    expect(el(hud, 'lbl').children[0]!.style.unicodeBidi)
      .toBe('plaintext');
  });

  it('MaxVisibleGraphemes typewriter plain+rich+emoji (slice27)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snap = (
      max: number, rich = false,
    ): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: rich ? 'ab<b>cd</b>ef' : 'a👨‍👩‍👧b🇮🇩c',
          RichText: rich, MaxVisibleGraphemes: max,
          TextSize: 16,
        }),
      ])],
      world: [],
    });
    // Grapheme utuh: emoji ZWJ + bendera tidak terpotong tengah.
    hud.update(snap(2), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('a👨‍👩‍👧');
    hud.update(snap(4), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('a👨‍👩‍👧b🇮🇩');
    hud.update(snap(0), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('');
    // -1 = semua (default Roblox), nilai naik lagi memulihkan.
    hud.update(snap(-1), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('a👨‍👩‍👧b🇮🇩c');
    // RichText: potong kumulatif antar-span, tag tidak bocor.
    hud.update(snap(3, true), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ab', 'c']);
    hud.update(snap(-1, true), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ab', 'cd', 'ef']);
  });

  it('MaxVisibleGraphemes rich: grapheme melintasi markup utuh', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snap = (text: string, max: number): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: text, RichText: true, MaxVisibleGraphemes: max,
          TextSize: 16,
        }),
      ])],
      world: [],
    });
    const kids = () => richSpans(hud, 'lbl')
      .map((c) => c.textContent);
    // e + combining acute di span bold = 1 grapheme gabungan;
    // max 1 harus menampilkan kedua potongannya, bukan 'e' saja.
    hud.update(snap('e<b>\u0301x</b>', 1), { width: 800, height: 600 });
    expect(kids()).toEqual(['e', '\u0301']);
    // P3 Dot PR94: gaya ikut terpotong dengan benar — anak
    // bold yang ter-clip tetap 700, tetangga plain tidak bold.
    const clipped = richSpans(hud, 'lbl');
    expect(clipped[0]!.style.fontWeight).toBe('');
    expect(clipped[1]!.style.fontWeight).toBe('700');
    // Emoji ZWJ melintasi markup: 👨 + ZWJ👩 = 1 grapheme.
    hud.update(snap('👨<b>\u200d👩z</b>', 1),
      { width: 800, height: 600 });
    expect(kids()).toEqual(['👨', '\u200d👩']);
    // Bendera: pasangan regional-indicator terbelah markup.
    hud.update(snap('🇮<b>🇩z</b>', 1), { width: 800, height: 600 });
    expect(kids()).toEqual(['🇮', '🇩']);
    // Grapheme lintas di tengah: a + é(lintas) = 2, x terpotong.
    hud.update(snap('ae<b>\u0301x</b>', 2), { width: 800, height: 600 });
    expect(kids()).toEqual(['ae', '\u0301']);
  });

  it('RichText <sc> small caps bersarang + ter-clip (slice28)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const snap = (text: string, max: number): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: text, RichText: true, MaxVisibleGraphemes: max,
          TextSize: 16,
        }),
      ])],
      world: [],
    });
    // <sc> bukan <s>: small-caps tanpa line-through, tetangga
    // plain bersih, sesudah </sc> gaya tidak bocor.
    hud.update(snap('a<sc>bc</sc>d', -1), { width: 800, height: 600 });
    let kids = richSpans(hud, 'lbl');
    expect(kids.map((c) => c.textContent)).toEqual(['a', 'bc', 'd']);
    expect(kids[0]!.style.fontVariantCaps).toBe('');
    expect(kids[1]!.style.fontVariantCaps).toBe('small-caps');
    expect(kids[1]!.style.textDecoration).toBe('');
    expect(kids[2]!.style.fontVariantCaps).toBe('');
    // Bersarang <sc><b>: kedua gaya menumpuk; ter-clip
    // MaxVisibleGraphemes gaya anak yang tersisa utuh.
    hud.update(snap('a<sc><b>bc</b></sc>d', 2),
      { width: 800, height: 600 });
    kids = richSpans(hud, 'lbl');
    expect(kids.map((c) => c.textContent)).toEqual(['a', 'b']);
    expect(kids[1]!.style.fontVariantCaps).toBe('small-caps');
    expect(kids[1]!.style.fontWeight).toBe('700');
    expect(kids[0]!.style.fontWeight).toBe('');
  });

  it('RichText token boundary + font weight/transparency (slice29)', () => {
    // P3 Dot PR95: near-prefix bukan tag legal — <sc-note>
    // tidak boleh jadi small-caps; keluarga tag sama dipin.
    for (const src of [
      '<sc-note>bc</sc-note>', '<b-note>bc</b-note>',
      '<s.note>bc</s.note>', '<font-x color="#ff0000">bc</font-x>',
      '<br-x>bc',
    ]) {
      const spans = parseRichText(src);
      expect(spans.every((s) => !s.smallCaps && !s.bold
        && !s.strike && !s.color)).toBe(true);
      expect(spans.map((s) => s.text).join('')).toBe(src);
    }
    // Delimiter legal tetap jalan: spasi, tab, '/', '>'.
    expect(parseRichText('<sc >bc</sc>'))
      .toEqual([{ text: 'bc', smallCaps: true }]);
    expect(parseRichText('a<br/>b').map((s) => s.text))
      .toEqual(['a', '\n', 'b']);
    expect(parseRichText('<font\tcolor="#00ff00">bc</font>'))
      .toEqual([{ text: 'bc', color: '#00ff00' }]);
    // Slice29: weight nama/angka + transparency; atribut
    // near-prefix (xweight/weightx) dan nilai invalid diabaikan.
    expect(parseRichText(
      '<font weight="SemiBold" transparency="0.25">bc</font>',
    )).toEqual([{ text: 'bc', weight: 600, transparency: 0.25 }]);
    expect(parseRichText('<font weight="300">bc</font>'))
      .toEqual([{ text: 'bc', weight: 300 }]);
    expect(parseRichText(
      '<font xweight="900" weightx="900" transparency="x">bc</font>',
    )).toEqual([{ text: 'bc' }]);
    expect(parseRichText('<font weight="650">bc</font>'))
      .toEqual([{ text: 'bc' }]);
    // Urutan nesting: yang paling dalam menang untuk weight.
    expect(parseRichText('<b><font weight="300">bc</font></b>'))
      .toEqual([{ text: 'bc', weight: 300 }]);
    expect(parseRichText('<font weight="300"><b>bc</b></font>'))
      .toEqual([{ text: 'bc', bold: true }]);
    // Render: weight + opacity span, tetangga bersih.
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: 'a<font weight="800" transparency="0.5">bc</font>d',
          RichText: true, TextSize: 16,
        }),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    const kids = richSpans(hud, 'lbl');
    expect(kids.map((c) => c.textContent)).toEqual(['a', 'bc', 'd']);
    expect(kids[1]!.style.fontWeight).toBe('800');
    expect(kids[1]!.style.opacity).toBe('0.5');
    expect(kids[0]!.style.fontWeight).toBe('');
    expect(kids[0]!.style.opacity).toBe('');
    expect(kids[2]!.style.opacity).toBe('');
  });

  it('RichText attr quoted-state + font face (slice30)', () => {
    // P3 Dot PR96: isi nilai ter-quote atribut yang diabaikan
    // tidak boleh menyuplai weight/transparency/color/size.
    expect(parseRichText(
      '<font face="x weight=900 transparency=0.5 '
      + 'color=#ff0000 size=99">bc</font>',
    )).toEqual([{ text: 'bc' }]);
    expect(parseRichText(
      "<font data-x='weight=900' weight=\"300\">bc</font>",
    )).toEqual([{ text: 'bc', weight: 300 }]);
    // '>' di dalam quote tidak mengakhiri tag; atribut sesudah
    // quote tetap terbaca, isi quote tidak.
    expect(parseRichText(
      '<font face="a> weight=900" transparency="0.5">bc</font>',
    )).toEqual([{ text: 'bc', transparency: 0.5 }]);
    // Duplikat: yang pertama menang.
    expect(parseRichText(
      '<font weight="300" weight="900">bc</font>',
    )).toEqual([{ text: 'bc', weight: 300 }]);
    // weight nama warisan Object.prototype bukan bobot valid;
    // bold warisan dari <b> luar selamat.
    for (const name of ['constructor', 'toString', '__proto__']) {
      expect(parseRichText(
        `<b><font weight="${name}">bc</font></b>`,
      )).toEqual([{ text: 'bc', bold: true }]);
    }
    // Slice30: face enum valid; invalid tidak menimpa warisan.
    expect(parseRichText('<font face="GothamBold">bc</font>'))
      .toEqual([{ text: 'bc', face: 'GothamBold' }]);
    expect(parseRichText(
      '<font face="Code"><font face="bad face!">bc</font></font>',
    )).toEqual([{ text: 'bc', face: 'Code' }]);
    // P2 Dot PR97: token alfanumerik tak dikenal bukan face
    // valid — tidak menimpa face warisan.
    expect(parseRichText(
      '<font face="GothamBold"><font face="NotAFont">bc</font></font>',
    )).toEqual([{ text: 'bc', face: 'GothamBold' }]);
    expect(parseRichText('<font face="NotAFont">bc</font>'))
      .toEqual([{ text: 'bc' }]);
    // P3 Dot PR97: atribut tak dikenal bersuffix _weight
    // dikonsumsi utuh beserta nilainya, bukan bocor jadi
    // atribut weight; weight asli sesudahnya tetap terbaca.
    expect(parseRichText(
      '<font data_weight="900" _weight="900">bc</font>',
    )).toEqual([{ text: 'bc' }]);
    expect(parseRichText(
      '<font data_weight="900" weight="300">bc</font>',
    )).toEqual([{ text: 'bc', weight: 300 }]);
    // P3 Dot PR97: nama berawalan ':' (juga '.'/'-') token
    // utuh tak dikenal — parser tidak restart di suffix
    // weight sesudah punctuation.
    expect(parseRichText(
      '<font :weight="900" .weight="900" -weight="900">bc</font>',
    )).toEqual([{ text: 'bc' }]);
    expect(parseRichText(
      '<font :weight="900" weight="300">bc</font>',
    )).toEqual([{ text: 'bc', weight: 300 }]);
    // P3 Dot PR97: SourceSansItalic mengimplikasikan italic
    // tanpa tag <i>; face lain tidak.
    expect(parseRichText('<font face="SourceSansItalic">bc</font>'))
      .toEqual([{ text: 'bc', face: 'SourceSansItalic', italic: true }]);
    expect(parseRichText('<font face="SourceSans">bc</font>'))
      .toEqual([{ text: 'bc', face: 'SourceSans' }]);
    // Render: face -> stack lokal + bobot tersirat; weight
    // eksplisit menang atas face; tetangga bersih.
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: 'a<font face="GothamBold">bc</font>'
            + '<font face="GothamBold" weight="300">d</font>e',
          RichText: true, TextSize: 16,
        }),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    const kids = richSpans(hud, 'lbl');
    expect(kids.map((c) => c.textContent))
      .toEqual(['a', 'bc', 'd', 'e']);
    expect(kids[1]!.style.fontFamily).toContain('Montserrat');
    expect(kids[1]!.style.fontWeight).toBe('700');
    expect(kids[2]!.style.fontWeight).toBe('300');
    expect(kids[0]!.style.fontFamily).toBe('');
    expect(kids[3]!.style.fontWeight).toBe('');
  });

  it('RichText <stroke> color/thickness/transparency (slice31)', () => {
    expect(parseRichText(
      'a<stroke color="#00A2FF" thickness="2" '
      + 'transparency="0.25">bc</stroke>d',
    )).toEqual([
      { text: 'a' },
      {
        text: 'bc', strokeColor: '#00A2FF',
        strokeThickness: 2, strokeTransparency: 0.25,
      },
      { text: 'd' },
    ]);
    // Alias th/tr + rgb(); parsial menimpa per-field warisan.
    expect(parseRichText(
      '<stroke color="rgb(255,125,0)" th="0.5" tr="0.5">'
      + '<stroke th="4">bc</stroke></stroke>',
    )).toEqual([{
      text: 'bc', strokeColor: 'rgb(255,125,0)',
      strokeThickness: 4, strokeTransparency: 0.5,
    }]);
    // Invalid diabaikan, warisan selamat; near-prefix bukan tag.
    expect(parseRichText(
      '<stroke color="#00A2FF"><stroke color="red" '
      + 'thickness="-1" transparency="x">bc</stroke></stroke>',
    )).toEqual([{ text: 'bc', strokeColor: '#00A2FF' }]);
    const nearPrefix = parseRichText('<stroke-x>bc</stroke-x>');
    expect(nearPrefix.every((sp) => !sp.strokeColor)).toBe(true);
    expect(nearPrefix.map((sp) => sp.text).join(''))
      .toBe('<stroke-x>bc</stroke-x>');
    // Isi quote atribut lain tidak menyuplai stroke.
    expect(parseRichText(
      '<stroke joins="x color=#ff0000 thickness=9">bc</stroke>',
    )).toEqual([{ text: 'bc' }]);
    // Render: webkitTextStroke rgba + paint-order; tetangga bersih.
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: 'a<stroke color="#00A2FF" thickness="2" '
            + 'transparency="0.25">bc</stroke>d',
          RichText: true, TextSize: 16,
        }),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    const kids = richSpans(hud, 'lbl');
    expect(kids.map((c) => c.textContent)).toEqual(['a', 'bc', 'd']);
    expect(kids[1]!.style.webkitTextStroke)
      .toBe('2px rgba(0,162,255,0.75)');
    expect(kids[1]!.style.paintOrder).toBe('stroke fill');
    expect(kids[0]!.style.webkitTextStroke).toBe('');
    expect(kids[2]!.style.webkitTextStroke).toBe('');
  });

  it('RichText P3 PR98 stroke tr + italic face, komentar resmi (slice32)', () => {
    // Italic tersirat ikut face efektif: nested face polos
    // menimpa, sesudahnya pulih; <i> eksplisit terpisah dan
    // tetap menang atas face polos.
    expect(parseRichText(
      '<font face="SourceSansItalic">a'
      + '<font face="SourceSans">b</font>c</font>',
    )).toEqual([
      { text: 'a', face: 'SourceSansItalic', italic: true },
      { text: 'b', face: 'SourceSans' },
      { text: 'c', face: 'SourceSansItalic', italic: true },
    ]);
    expect(parseRichText(
      '<i><font face="SourceSans">a</font></i>'
      + '<font face="SourceSansItalic"><i>b</i>c</font>d',
    )).toEqual([
      { text: 'a', face: 'SourceSans', italic: true },
      { text: 'b', face: 'SourceSansItalic', italic: true },
      { text: 'c', face: 'SourceSansItalic', italic: true },
      { text: 'd' },
    ]);
    // Komentar resmi <!-- --> (P2 Dot PR99): isi + tag di
    // dalamnya tidak dirender/di-decode/digayakan, belum
    // tertutup menyembunyikan sisa, gaya luar selamat.
    // <comment> bukan tag resmi -> teks literal utuh.
    expect(parseRichText(
      'a<!-- hidden <b>x</b> &lt;y&gt; -->b',
    )).toEqual([{ text: 'a' }, { text: 'b' }]);
    expect(parseRichText('a<!-- hidden'))
      .toEqual([{ text: 'a' }]);
    expect(parseRichText('<b>a<!-- x -->b</b>c'))
      .toEqual([
        { text: 'a', bold: true },
        { text: 'b', bold: true },
        { text: 'c' },
      ]);
    // Tag sesudah komentar tetap bergaya; -- di dalam isi
    // bukan penutup; penutup pertama yang mengakhiri.
    expect(parseRichText('a<!-- x -- y --><b>b</b>'))
      .toEqual([{ text: 'a' }, { text: 'b', bold: true }]);
    // Escaped delimiter = literal terlihat, bukan komentar.
    expect(parseRichText('&lt;!-- x --&gt;')
      .map((sp) => sp.text).join('')).toBe('<!-- x -->');
    const literal = parseRichText('<comment>bc</comment>');
    expect(literal.map((sp) => sp.text).join(''))
      .toBe('<comment>bc</comment>');
    // Slice47: tag resmi <uppercase>/<uc>, <smallcaps>
    // (alias <sc>), <mark color transparency> highlight.
    expect(parseRichText(
      '<uppercase>ab</uppercase><uc>cd</uc>e',
    )).toEqual([
      { text: 'ab', uppercase: true },
      { text: 'cd', uppercase: true },
      { text: 'e' },
    ]);
    expect(parseRichText('<smallcaps>ab</smallcaps>'))
      .toEqual([{ text: 'ab', smallCaps: true }]);
    expect(parseRichText(
      'a<mark color="#009966" transparency="0.25">bc</mark>d',
    )).toEqual([
      { text: 'a' },
      { text: 'bc', markColor: '#009966', markTransparency: 0.25 },
      { text: 'd' },
    ]);
    // Mark bersarang parsial menimpa per-field; warna
    // invalid tidak menimpa warisan; near-prefix literal.
    expect(parseRichText(
      '<mark color="rgb(1,2,3)"><mark transparency="2">x</mark>'
      + '<mark color="bogus">y</mark></mark>',
    )).toEqual([
      { text: 'x', markColor: 'rgb(1,2,3)', markTransparency: 1 },
      { text: 'y', markColor: 'rgb(1,2,3)' },
    ]);
    expect(parseRichText('<mark-x>bc</mark-x>')
      .map((sp) => sp.text).join('')).toBe('<mark-x>bc</mark-x>');
    expect(parseRichText('<uc-x>bc</uc-x>')
      .map((sp) => sp.text).join('')).toBe('<uc-x>bc</uc-x>');
    // Render: stroke tr saja -> webkitTextStroke default
    // hitam/1px + paintOrder (satu kondisi); komentar hilang.
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 200, 0, 40), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: 'a<stroke tr="0.25">bc</stroke>'
            + '<!-- hidden <b>x</b> -->'
            + '<uc><mark color="#009966" transparency="0.5">d</mark></uc>',
          RichText: true, TextSize: 16,
        }),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    const kids = richSpans(hud, 'lbl');
    expect(kids.map((c) => c.textContent)).toEqual(['a', 'bc', 'd']);
    expect(el(hud, 'lbl').dataset.plainText).toBe('abcd');
    expect(kids[1]!.style.webkitTextStroke)
      .toBe('1px rgba(0,0,0,0.75)');
    expect(kids[1]!.style.paintOrder).toBe('stroke fill');
    expect(kids[0]!.style.paintOrder).toBe('');
    expect(kids[2]!.style.webkitTextStroke).toBe('');
    // Slice47 render: uc -> textTransform, mark -> latar rgba.
    expect(kids[2]!.style.textTransform).toBe('uppercase');
    expect(kids[2]!.style.backgroundColor)
      .toBe('rgba(0,153,102,0.5)');
    expect(kids[0]!.style.textTransform).toBe('');
    expect(kids[0]!.style.backgroundColor).toBe('');
  });

  it('RichText closing tag cocok nama (slice33)', () => {
    // Closing tak cocok tidak melepas gaya lain.
    expect(parseRichText('<b>a</i>b</b>c')).toEqual([
      { text: 'a', bold: true },
      { text: 'b', bold: true },
      { text: 'c' },
    ]);
    // Closing tanpa pembuka diabaikan, teks utuh.
    expect(parseRichText('a</b>b')).toEqual([
      { text: 'a' }, { text: 'b' },
    ]);
    // Closing tag luar ikut menutup tag dalam belum tertutup;
    // sesudahnya tidak ada gaya bocor, closing sisa diabaikan.
    expect(parseRichText('<b>a<i>b</b>c</i>d')).toEqual([
      { text: 'a', bold: true },
      { text: 'b', bold: true, italic: true },
      { text: 'c' },
      { text: 'd' },
    ]);
    // Tag sama bersarang: closing menutup yang terdalam saja.
    expect(parseRichText(
      '<font color="#ff0000">a<font color="#00ff00">b</font>c</font>d',
    )).toEqual([
      { text: 'a', color: '#ff0000' },
      { text: 'b', color: '#00ff00' },
      { text: 'c', color: '#ff0000' },
      { text: 'd' },
    ]);
    // Case-insensitive + closing stroke/font tidak saling lepas.
    expect(parseRichText(
      '<B>a</b><stroke tr="0.5">b</font>c</stroke>d',
    )).toEqual([
      { text: 'a', bold: true },
      { text: 'b', strokeTransparency: 0.5 },
      { text: 'c', strokeTransparency: 0.5 },
      { text: 'd' },
    ]);
  });

  it('RichText br void + self-closing kosong (P3 PR100, slice34)', () => {
    // Hanya <br> pembuka dan <br/> yang newline; </br>
    // diabaikan, bukan newline, gaya luar selamat.
    expect(parseRichText('a<br>b<br/>c</br>d')
      .map((sp) => sp.text)).toEqual(['a', '\n', 'b', '\n', 'c', 'd']);
    expect(parseRichText('<b>a</br>b</b>c')).toEqual([
      { text: 'a', bold: true },
      { text: 'b', bold: true },
      { text: 'c' },
    ]);
    // Closing tak cocok berulang sesudah truncate index:
    // index keberadaan tidak basi (closing sisa diabaikan,
    // pembuka baru sesudahnya tetap bisa ditutup).
    expect(parseRichText('<b><i>a</b></i></i><i>b</i>c')).toEqual([
      { text: 'a', bold: true, italic: true },
      { text: 'b', italic: true },
      { text: 'c' },
    ]);
    // Self-closing non-br = elemen kosong, gaya tidak bocor.
    expect(parseRichText('a<b/>b<font color="#ff0000"/>c')).toEqual([
      { text: 'a' }, { text: 'b' }, { text: 'c' },
    ]);
    expect(parseRichText('<b />a')).toEqual([{ text: 'a' }]);
    // Slash di dalam quote bukan self-closing: tag tetap
    // membuka (face invalid diabaikan, bold luar selamat).
    expect(parseRichText('<b><font face="x/">a</font>b</b>c')).toEqual([
      { text: 'a', bold: true },
      { text: 'b', bold: true },
      { text: 'c' },
    ]);
    // P3 Dot PR101: slash di dalam quote dengan atribut
    // warna terlihat — tag membuka, warna hanya di dalam,
    // teks sesudah </font> polos (bukan self-closing).
    expect(parseRichText(
      '<font face="x/" color="#ff0000">a</font>b',
    )).toEqual([
      { text: 'a', color: '#ff0000' },
      { text: 'b' },
    ]);
    // P3 Dot PR102: urutan terbalik (color sebelum face
    // slash-quote) — a merah, b polos.
    expect(parseRichText(
      '<font color="#ff0000" face="x/">a</font>b',
    )).toEqual([
      { text: 'a', color: '#ff0000' },
      { text: 'b' },
    ]);
  });

  it('RichText entitas numerik desimal/hex (slice35)', () => {
    expect(parseRichText('&#65;&#x42;&#X43;&#128512;'))
      .toEqual([{ text: 'ABC\u{1F600}' }]);
    // Satu lintasan: &amp; tidak membuka decode kedua.
    expect(parseRichText('&amp;#65;&amp;lt;'))
      .toEqual([{ text: '&#65;&lt;' }]);
    // Invalid tetap literal: 0, surrogate, di luar range.
    expect(parseRichText('&#0;&#xD800;&#x110000;&#;'))
      .toEqual([{ text: '&#0;&#xD800;&#x110000;&#;' }]);
    // Di dalam gaya + entitas tag tetap literal terlihat.
    expect(parseRichText('<b>&#60;b&#62;</b>c')).toEqual([
      { text: '<b>', bold: true },
      { text: 'c' },
    ]);
  });

  it('UIGradient Enabled=false dan tanpa gradient: backgroundImage bersih', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('f', 'Frame', 'F', {
          Size: udim2(0, 100, 0, 100), Visible: true,
          BackgroundColor3: color(1, 0, 0), BackgroundTransparency: 0,
        }, [
          node('grad', 'UIGradient', 'Grad', {
            Color: { __t: 'ColorSequence', v: [0, 1, 0, 0, 1, 0, 0, 1] },
            Rotation: 0, Enabled: false,
          }),
        ]),
      ])],
      world: [],
    }, { width: 400, height: 300 });
    expect(el(hud, 'f').style.backgroundImage).toBe('');
    expect(el(hud, 'f').style.backgroundColor).toContain('255,0,0');
  });

  it('TextTruncate AtEnd/SplitWord/wrapped/rich (slice43)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    // TextSize 10 -> estimasi glyph 5.6px; lebar 62 = 11
    // grapheme/baris, tinggi 10 = 1 baris, 20 = 2 baris.
    const snap = (
      mode: string, h = 10, text = 'hello world again',
      rich = false, wrapped = false, w = 62,
    ): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, w, 0, h), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: text, TextSize: 10, RichText: rich,
          TextWrapped: wrapped, TextTruncate: enumV(mode),
        }),
      ])],
      world: [],
    });
    hud.update(snap('None'), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('hello world again');
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
    // AtEnd: batas kata; SplitWord: tengah kata.
    hud.update(snap('AtEnd'), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('hello...');
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('1');
    hud.update(snap('SplitWord'), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('hello wo...');
    // Wrapped 2 baris: baris ketiga diganti ellipsis.
    hud.update(snap('AtEnd', 20, 'hello world again', false, true, 56),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('hello\nworld...');
    // RichText: ellipsis menempel span terakhir terlihat.
    hud.update(snap('AtEnd', 10, '<b>hello</b> world again', true),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['hello...']);
    // RichText wrapped kata panjang (Dot PR111): break paksa
    // di tengah kata BUKAN grapheme sumber — batas keep rich
    // sama dengan plain (a-g), bukan a-h karena newline
    // sintetik ikut terhitung. Lebar 33 = 5 grapheme/baris.
    hud.update(snap('SplitWord', 20, 'abcdefghijk', false, true, 33),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('abcde\nfg...');
    hud.update(snap('SplitWord', 20, '<b>abcdefghijk</b>', true,
      false, 33), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcdefg...']);
    hud.update(snap('SplitWord', 20, '<b>abcde</b>fghijk', true,
      false, 33), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcde', 'fg...']);
    // Newline eksplisit ADALAH grapheme sumber: tetap terhitung.
    hud.update(snap('SplitWord', 20, '<b>abcde\nfghijk</b>', true,
      false, 33), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcde\nfg...']);
    // Break word-wrap (spasi sumber) tetap terhitung satu:
    // keep "hello world", bukan "hello worl".
    hud.update(snap('AtEnd', 20, '<b>hello world again</b>', true,
      false, 56), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['hello world...']);
    // Kata panjang setelah kata pendek: spasi sumber terhitung,
    // break paksa berikutnya tidak.
    hud.update(snap('SplitWord', 20, '<b>hi abcdefghijk</b>', true,
      false, 33), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['hi ab...']);
    // Leading space dibuang wrapper (Dot PR111 R2): budget
    // count ke span asli mempertahankan spasi + kehilangan g;
    // offset sumber harus memberi glyph sama dengan plain.
    hud.update(snap('SplitWord', 20, ' abcdefghijk', false, true, 33),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('abcde\nfg...');
    hud.update(snap('SplitWord', 20,
      '<i> </i><b>abcdefghijk</b>', true, false, 33),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcdefg...']);
    // Dua leading space styled juga dibuang keduanya.
    hud.update(snap('SplitWord', 20,
      '<i>  </i><b>abcdefghijk</b>', true, false, 33),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcdefg...']);
    // Leading space di baris eksplisit kedua: newline sumber
    // dipertahankan, spasi sesudahnya dibuang seperti plain.
    hud.update(snap('SplitWord', 20, 'abcde\n fghijk', false,
      true, 33), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('abcde\nfg...');
    hud.update(snap('SplitWord', 20,
      '<b>abcde\n</b><i> </i><b>fghijk</b>', true, false, 33),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcde\n', 'fg...']);
    // Leading space AtEnd satu baris + sempit: sama-sama
    // dibuang, glyph berikutnya tidak ikut hilang.
    hud.update(snap('AtEnd', 10,
      '<i> </i><b>hello world again</b>', true),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['hello...']);
    hud.update(snap('SplitWord', 20,
      '<i> </i><b>abcdef</b>', true, false, 16),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ab..']);
    // Sempit 2 grapheme rich: titik mengganti baris terakhir,
    // break sintetik tidak menambah keep (ab, bukan abc).
    hud.update(snap('SplitWord', 20, '<b>abcdefgh</b>', true,
      false, 16), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ab..']);
    // Sempit 1 grapheme: satu titik, grapheme emoji utuh.
    hud.update(snap('SplitWord', 10, 'hello', false, false, 11),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('.');
    hud.update(snap('SplitWord', 10, 'a\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}bcdefghijk'),
      { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent)
      .toBe('a\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}bcdefg...');
    // CRLF = SATU break eksplisit (Dot PR111 R3): ekuivalen
    // LF di plain, rich, dan hitungan tinggi (2 baris muat
    // h=20, tidak jadi 1 baris overflow / 3 baris dobel).
    hud.update(snap('SplitWord', 20, 'abcde\r\nfghijk', false,
      true, 33), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('abcde\nfg...');
    hud.update(snap('SplitWord', 20, '<b>abcde\r\nfghijk</b>',
      true, false, 33), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcde\nfg...']);
    // CRLF melintasi markup: tetap satu break, bukan dua.
    hud.update(snap('SplitWord', 20, '<b>abcde\r</b>\nfghijk',
      true, false, 33), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcde\n', 'fg...']);
    // Muat persis 2 baris CRLF: tidak dipotong, tampil LF.
    hud.update(snap('SplitWord', 20, 'abcde\r\nfg', false,
      true, 33), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('abcde\nfg');
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
    hud.update(snap('SplitWord', 20, '<b>abcde\r\nfg</b>',
      true, false, 33), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['abcde\nfg']);
    // CR tunggal juga satu break eksplisit.
    hud.update(snap('SplitWord', 20, 'abcde\rfghijk', false,
      true, 33), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('abcde\nfg...');
    // Tinggi AutomaticSize: CRLF/CR sama dengan LF (2 baris,
    // bukan 1 atau 3), lebar tanpa grapheme \r.
    const autoSnap = (text: string): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 10, 0, 10), Visible: true,
          AutomaticSize: enumV('XY'),
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: text, TextSize: 10,
        }),
      ])],
      world: [],
    });
    const autoSize = (text: string): [string, string] => {
      hud.update(autoSnap(text), { width: 800, height: 600 });
      return [el(hud, 'lbl').style.width ?? '',
        el(hud, 'lbl').style.height ?? ''];
    };
    expect(autoSize('abcde\r\nfg')).toEqual(autoSize('abcde\nfg'));
    expect(autoSize('abcde\rfg')).toEqual(autoSize('abcde\nfg'));
    // Fallback tanpa Intl.Segmenter (Dot PR111 R4): CRLF
    // tetap SATU grapheme/break — fallback harus coalesce
    // "\r\n" dengan offset UTF-16 benar, supaya hitungan
    // baris, indeks grapheme sumber, dan MaxVisibleGraphemes
    // ekuivalen jalur Segmenter (bukan break dobel / g hilang).
    const intlAny = Intl as unknown as { Segmenter?: unknown };
    const savedSegmenter = intlAny.Segmenter;
    intlAny.Segmenter = undefined;
    try {
      hud.update(snap('SplitWord', 20, 'abcde\r\nfghijk', false,
        true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('abcde\nfg...');
      hud.update(snap('SplitWord', 20, '<b>abcde\r\nfghijk</b>',
        true, false, 33), { width: 800, height: 600 });
      expect(richSpans(hud, 'lbl').map((c) => c.textContent))
        .toEqual(['abcde\nfg...']);
      // CRLF melintasi markup di fallback: satu break.
      hud.update(snap('SplitWord', 20, '<b>abcde\r</b>\nfghijk',
        true, false, 33), { width: 800, height: 600 });
      expect(richSpans(hud, 'lbl').map((c) => c.textContent))
        .toEqual(['abcde\n', 'fg...']);
      // Muat persis + CRLF berurutan + CRLF trailing: baris
      // eksplisit tidak dobel di fallback.
      hud.update(snap('SplitWord', 20, 'abcde\r\nfg', false,
        true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('abcde\nfg');
      expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
      hud.update(snap('SplitWord', 30, 'ab\r\n\r\ncd', false,
        true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('ab\n\ncd');
      expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
      hud.update(snap('SplitWord', 20, 'abcde\r\n', false,
        true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('abcde\n');
      expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
      // MaxVisibleGraphemes fallback: CRLF = 1 grapheme,
      // jadi max 4 atas "ab\r\ncd" menyisakan c (bukan
      // berhenti di break), plain maupun rich lintas markup
      // (cutoff UTF-16 sesudah pasangan CRLF utuh).
      const mvgSnap = (
        text: string, max: number, rich: boolean,
      ): GuiSnapshot => ({
        screen: [node('gui', 'ScreenGui', 'Hud',
          { Enabled: true }, [
            node('lbl', 'TextLabel', 'Lbl', {
              Size: udim2(0, 200, 0, 40), Visible: true,
              BackgroundTransparency: 1, BorderSizePixel: 0,
              Text: text, RichText: rich,
              MaxVisibleGraphemes: max, TextSize: 10,
            }),
          ])],
        world: [],
      });
      hud.update(mvgSnap('ab\r\ncd', 4, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('ab\nc');
      hud.update(mvgSnap('<b>ab\r</b>\ncd', 4, true),
        { width: 800, height: 600 });
      expect(richSpans(hud, 'lbl').map((c) => c.textContent))
        .toEqual(['ab\n', 'c']);
      hud.update(mvgSnap('ab\r\ncd', 3, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('ab\n');
      // Hard control boundary GB3-GB5 (Dot PR120 R3):
      // fallback tidak boleh menggabung mark/ZWJ melintasi
      // control — newline+mark bukan satu cluster (baris
      // eksplisit hilang dari hitungan), ZWJ menggantung
      // sebelum newline tidak menyerap break-nya. CRLF
      // tetap berpasangan (GB3), mark sesudahnya terpisah.
      hud.update(snap('SplitWord', 20, 'abcde\n\u0301fghijk',
        false, true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('abcde\n\u0301f...');
      hud.update(snap('SplitWord', 20,
        '<b>abcde\n</b>\u0301fghijk', true, false, 33),
      { width: 800, height: 600 });
      expect(richSpans(hud, 'lbl').map((c) => c.textContent))
        .toEqual(['abcde\n', '\u0301f...']);
      hud.update(snap('SplitWord', 20, 'abcde\r\n\u0301fghijk',
        false, true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('abcde\n\u0301f...');
      hud.update(snap('SplitWord', 20, 'abcde\u200d\nfghijk',
        false, true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent)
        .toBe('abcde\u200d\nfg...');
      hud.update(snap('SplitWord', 20, 'abcde\n\u200dfghijk',
        false, true, 33), { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('abcde\n\u200df...');
      // MVG fallback: mark sesudah newline grapheme sendiri,
      // ZWJ sebelum newline tidak menyerap break.
      hud.update(mvgSnap('a\n\u0301b', 2, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('a\n');
      hud.update(mvgSnap('a\u200d\nb', 2, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('a\u200d\n');
      hud.update(mvgSnap('a\t\u0301b', 2, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('a\t');
      // P3 PR120: ZWJ di antara huruf biasa (bukan emoji /
      // Indic conjunct) di fallback — GB9 menempelkan ZWJ
      // ke grapheme sebelumnya, GB11 yang dipersempit
      // memutus sebelum huruf berikutnya, sama seperti
      // Segmenter: "a ZWJ b" = ["a ZWJ", "b"], bukan satu
      // cluster dan bukan ZWJ terbuang.
      hud.update(mvgSnap('a\u200db', 1, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('a\u200d');
      hud.update(mvgSnap('a\u200db', 2, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('a\u200db');
      hud.update(mvgSnap('ab\u200dcd', 2, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('ab\u200d');
      hud.update(mvgSnap('ab\u200dcd', 3, false),
        { width: 800, height: 600 });
      expect(el(hud, 'lbl').textContent).toBe('ab\u200dc');
      // Rich lintas markup: cutoff sesudah ZWJ utuh,
      // huruf sesudahnya tidak ikut grapheme pertama.
      hud.update(mvgSnap('<b>a\u200d</b>b', 1, true),
        { width: 800, height: 600 });
      expect(richSpans(hud, 'lbl').map((c) => c.textContent))
        .toEqual(['a\u200d']);
    } finally {
      intlAny.Segmenter = savedSegmenter;
    }
    // Transformed width (P3 PR117): budget truncation harus
    // menghitung lebar tampil sesudah text-transform, bukan
    // grapheme sumber — ß di <uc> tampil "SS" (2 unit).
    // Lebar 62 = 11 unit: 6 ß sumber muat, 12 unit tampil
    // tidak; budget 11-3=8 unit = 4 ß + ellipsis, marker
    // truncation wajib terpasang (bukan clip diam-diam).
    hud.update(snap('SplitWord', 10,
      '<uc>ßßßßßß</uc>', true), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ßßßß...']);
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('1');
    // 5 ß = 10 unit tampil <= 11: muat, tidak dipotong.
    hud.update(snap('SplitWord', 10,
      '<uc>ßßßßß</uc>', true), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ßßßßß']);
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
    // Campuran: ß (2 unit) + 10 huruf = 12 unit > 11;
    // budget 8 = ß + 6 huruf, indeks sumber tetap grapheme.
    hud.update(snap('SplitWord', 10,
      '<uc>ß</uc>abcdefghij', true),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ß', 'abcdef...']);
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('1');
    // Wrapped sempit 33 = 5 unit: kata ßßß lebar tampil
    // 6 > 5 dipecah ßß|ß, lalu "xx" gabung baris kedua
    // (ß + spasi + xx = 5 unit). 2 baris muat tanpa potong
    // (newline sintetik tidak disisipkan ke span; CSS wrap).
    hud.update(snap('SplitWord', 20,
      '<uc>ßßß</uc> xx', true, false, 33),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ßßß', ' xx']);
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
    // 1 baris: baris pertama ßß (4 unit), budget 5-3=2
    // hanya muat satu ß + ellipsis. Tanpa lebar transform
    // baris pertama ßßß dan keep-nya ßß — pin bedanya.
    hud.update(snap('SplitWord', 10,
      '<uc>ßßß</uc> xx', true, false, 33),
      { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ß...']);
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('1');
    // Tanpa <uc> ß tetap 1 unit: 6 ß muat di 11 unit.
    hud.update(snap('SplitWord', 10,
      '<b>ßßßßßß</b>', true), { width: 800, height: 600 });
    expect(richSpans(hud, 'lbl').map((c) => c.textContent))
      .toEqual(['ßßßßßß']);
    expect(el(hud, 'lbl').dataset.textTruncated).toBe('');
    // Muat: tidak dipotong.
    hud.update(snap('AtEnd', 10, 'hi'), { width: 800, height: 600 });
    expect(el(hud, 'lbl').textContent).toBe('hi');
  });

  it('retainRichTextSpans bounded: cursor span, bukan scan '
    + 'semua span per grapheme (P3 PR111)', () => {
    // N span 1 grapheme, semua dipertahankan: scan penuh per
    // grapheme = O(N^2) akses span; cursor monoton = O(N).
    // Hitung akses indeks numerik lewat Proxy, bukan timing.
    const n = 400;
    const base = Array.from({ length: n }, (_, i) => ({
      text: 'a', bold: i % 2 === 0,
    }));
    let accesses = 0;
    const spans = new Proxy(base, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          accesses++;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const out = retainRichTextSpans(
      spans, new Set(Array.from({ length: n }, (_, i) => i)));
    expect(out).toHaveLength(n);
    expect(out.map((span) => span.text).join(''))
      .toBe('a'.repeat(n));
    expect(accesses).toBeLessThan(10 * n);
    // Grapheme melintasi markup + span kosong tetap utuh
    // dengan cursor: e+combining di dua span, CRLF lintas span.
    expect(retainRichTextSpans(
      [{ text: 'e' }, { text: '' }, { text: '́x\r' },
        { text: '\ny' }],
      new Set([0, 1, 2, 3]),
    ).map((span) => span.text)).toEqual(['e', '́x\n', 'y']);
  });

  it('transformedDisplayWidths bounded: cursor span + skip '
    + 'tanpa uppercase (P3 PR118)', () => {
    // N span 1 grapheme: spans.some per grapheme memindai
    // ulang span yang sudah lewat = O(N^2) akses; cursor
    // monoton + skip tanpa uppercase = O(N). Hitung akses
    // indeks numerik lewat Proxy, bukan timing.
    const n = 400;
    const counted = (base: Array<{ text: string;
      uppercase?: boolean }>) => {
      let accesses = 0;
      const spans = new Proxy(base, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            accesses++;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      return { spans, count: () => accesses };
    };
    const upper = counted(Array.from({ length: n },
      () => ({ text: 'ß', uppercase: true })));
    expect(transformedDisplayWidths(upper.spans))
      .toEqual(Array.from({ length: n }, () => 2));
    expect(upper.count()).toBeLessThan(10 * n);
    const plain = counted(Array.from({ length: n },
      () => ({ text: 'ß' })));
    expect(transformedDisplayWidths(plain.spans))
      .toEqual(Array.from({ length: n }, () => 1));
    expect(plain.count()).toBeLessThan(10 * n);
    // Grapheme melintasi markup + span kosong: bagian di
    // span uppercase membuat grapheme utuh dihitung
    // transform; sesudahnya cursor tidak mundur.
    expect(transformedDisplayWidths([
      { text: 'e' }, { text: '' },
      { text: '́ß', uppercase: true }, { text: 'a' },
    ])).toEqual([1, 2, 1]);
    expect(transformedDisplayWidths([])).toEqual([]);
  });

  it('non-call pin: TextScaled/None tidak menghitung lebar '
    + 'transform; AtEnd/SplitWord positif (P3 PR119)', () => {
    // transformedDisplayWidths hanya memanggil toUpperCase
    // per grapheme span <uppercase> (satu-satunya situs
    // toUpperCase di DomHud), jadi counter receiver ß
    // membuktikan non-call di jalur HUD update — bukan
    // sekadar hasil akhir sama. Mutant yang menghapus guard
    // widthsUsed (TextScaled/None ikut menghitung) gagal
    // di count 0; mutant yang tidak pernah menghitung
    // gagal di kasus positif AtEnd/SplitWord.
    const container = installFakeDom();
    const hud = makeHud(container);
    // Lebar 62/TextSize 10 = 11 unit; 6 ß tampil "SS" x6 =
    // 12 unit > 11, jadi mode potong wajib memotong.
    const snap = (mode: string, scaled: boolean): GuiSnapshot => ({
      screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
        node('lbl', 'TextLabel', 'Lbl', {
          Size: udim2(0, 62, 0, 10), Visible: true,
          BackgroundTransparency: 1, BorderSizePixel: 0,
          Text: '<uc>ßßßßßß</uc>', TextSize: 10, RichText: true,
          TextScaled: scaled, TextTruncate: enumV(mode),
        }),
      ])],
      world: [],
    });
    const original = String.prototype.toUpperCase;
    let upperCalls = 0;
    String.prototype.toUpperCase = function (this: string) {
      if (String(this).includes('ß')) upperCalls++;
      return original.call(this);
    };
    try {
      const run = (mode: string, scaled: boolean) => {
        upperCalls = 0;
        hud.update(snap(mode, scaled), { width: 800, height: 600 });
        return {
          calls: upperCalls,
          spans: richSpans(hud, 'lbl').map((c) => c.textContent),
          truncated: el(hud, 'lbl').dataset.textTruncated,
        };
      };
      // None: lebar transform tidak dipakai, tidak dihitung.
      expect(run('None', false)).toEqual({
        calls: 0, spans: ['ßßßßßß'], truncated: '',
      });
      // TextScaled menang atas mode potong: tidak dihitung,
      // teks utuh (font menyesuaikan kotak).
      expect(run('AtEnd', true)).toEqual({
        calls: 0, spans: ['ßßßßßß'], truncated: '',
      });
      expect(run('SplitWord', true)).toEqual({
        calls: 0, spans: ['ßßßßßß'], truncated: '',
      });
      // Positif: AtEnd/SplitWord non-scaled benar-benar
      // menghitung lebar transform dan memotong ke budget
      // 11-3=8 unit = 4 ß + ellipsis.
      for (const mode of ['AtEnd', 'SplitWord']) {
        const result = run(mode, false);
        expect(result.calls).toBeGreaterThan(0);
        expect(result.spans).toEqual(['ßßßß...']);
        expect(result.truncated).toBe('1');
      }
    } finally {
      String.prototype.toUpperCase = original;
    }
  });
});

describe('slice44 FontFace DomHud', () => {
  const face = (family: string, weight: string, style = 'Normal') => ({
    __t: 'Font' as const, v: { family, weight, style },
  });

  it('resolveFontCss: FontFace menang, legacy fallback, custom tetap bobot/italic', () => {
    expect(resolveFontCss({
      Font: enumV('GothamBold'),
      FontFace: face(
        'rbxasset://fonts/families/Nunito.json', 'Light', 'Italic'),
    })).toEqual({
      fontFamily: expect.stringContaining('Fredoka One'),
      fontWeight: '300', fontStyle: 'italic',
    });
    expect(resolveFontCss({ Font: enumV('GothamBold') })).toEqual({
      fontFamily: expect.stringContaining('Montserrat'),
      fontWeight: '700', fontStyle: 'normal',
    });
    expect(resolveFontCss({
      FontFace: face('rbxassetid://777', 'Heavy', 'Italic'),
    })).toEqual({
      fontFamily: 'system-ui, sans-serif',
      fontWeight: '900', fontStyle: 'italic',
    });
    expect(resolveFontCss({
      FontFace: face(
        'rbxasset://fonts/families/GothamSSm.json', 'Medium'),
    }).fontFamily).toContain('Montserrat');
    expect(resolveFontCss({
      FontFace: face(
        'rbxasset://fonts/families/Inconsolata.json', 'Regular'),
    }).fontFamily).toContain('monospace');
  });

  it('render TextLabel/TextButton: family+bobot+italic FontFace, RichText span override', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('label', 'TextLabel', 'Label', {
          Text: 'Halo', TextSize: 20, Visible: true,
          Size: udim2(0, 200, 0, 40),
          Font: enumV('Legacy'),
          FontFace: face(
            'rbxasset://fonts/families/FredokaOne.json',
            'SemiBold', 'Italic'),
        }),
        node('button', 'TextButton', 'Button', {
          Text: 'Klik', TextSize: 16, Visible: true,
          Size: udim2(0, 120, 0, 36),
          FontFace: face('rbxassetid://42', 'ExtraBold'),
        }),
        node('rich', 'TextLabel', 'Rich', {
          Text: 'biasa <b>tebal</b>', TextSize: 16, Visible: true,
          RichText: true, Size: udim2(0, 200, 0, 40),
          FontFace: face(
            'rbxasset://fonts/families/Nunito.json', 'Light'),
        }),
      ])],
      world: [],
    }, { width: 400, height: 300 });
    expect(el(hud, 'label').style.fontFamily).toContain('Fredoka One');
    expect(el(hud, 'label').style.fontWeight).toBe('600');
    expect(el(hud, 'label').style.fontStyle).toBe('italic');
    expect(el(hud, 'button').style.fontWeight).toBe('800');
    expect(el(hud, 'button').style.fontStyle).toBe('normal');
    expect(el(hud, 'rich').style.fontWeight).toBe('300');
    const spans = richSpans(hud, 'rich');
    expect(spans[0]?.style.fontWeight).toBe('');
    expect(spans[1]?.style.fontWeight).toBe('700');
  });
});

describe('slice49 BorderMode DomHud', () => {
  it('Outline/Middle/Inset: kotak visual + anak tetap authored', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const frame = (id: string, mode: string, x: number) =>
      node(id, 'Frame', id, {
        Visible: true, BackgroundTransparency: 0,
        BorderSizePixel: 4, BorderMode: enumV(mode),
        Position: udim2(0, x, 0, 10), Size: udim2(0, 100, 0, 40),
      }, [
        node(`${id}-kid`, 'Frame', 'Kid', {
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 0,
          Position: udim2(0, 5, 0, 6), Size: udim2(0, 20, 0, 10),
        }),
      ]);
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        frame('outline', 'Outline', 10),
        frame('middle', 'Middle', 150),
        frame('inset', 'Inset', 290),
      ])],
      world: [],
    }, { width: 500, height: 200 });
    // Outline: border 4 tumbuh keluar penuh, konten 100x40.
    expect(el(hud, 'outline').style.left).toBe('6px');
    expect(el(hud, 'outline').style.top).toBe('6px');
    expect(el(hud, 'outline').style.width).toBe('108px');
    expect(el(hud, 'outline').style.height).toBe('48px');
    expect(el(hud, 'outline').dataset.borderMode).toBe('Outline');
    // Middle: separuh keluar (2), konten menyusut 4 total.
    expect(el(hud, 'middle').style.left).toBe('148px');
    expect(el(hud, 'middle').style.width).toBe('104px');
    // Inset: kotak authored, border ke dalam.
    expect(el(hud, 'inset').style.left).toBe('290px');
    expect(el(hud, 'inset').style.width).toBe('100px');
    // Anak tetap authored di semua mode; slice55 Global
    // datar: left CSS absolut = asal authored parent +
    // offset anak (5), tanpa kompensasi inset border parent
    // (kompensasi itu hanya untuk anak bersarang Sibling/
    // boundary yang beracuan padding-box parent).
    expect(el(hud, 'outline-kid').style.left).toBe('15px');
    expect(el(hud, 'middle-kid').style.left).toBe('155px');
    expect(el(hud, 'inset-kid').style.left).toBe('295px');
    expect(el(hud, 'inset-kid').style.top).toBe('16px');
  });

  it('transform-origin px dari anchor authored + outset '
    + '(Dot PR121 P2)', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    const scaled = (id: string, mode: string, x: number,
      anchor: [number, number]) =>
      node(id, 'Frame', id, {
        Visible: true, BackgroundTransparency: 0,
        BorderSizePixel: 4, BorderMode: enumV(mode),
        AnchorPoint: vec2(anchor[0], anchor[1]),
        Position: udim2(0, x, 0, 10), Size: udim2(0, 100, 0, 40),
      }, [
        node(`${id}-scale`, 'UIScale', 'Scale', { Scale: 2 }),
        node(`${id}-kid`, 'Frame', 'Kid', {
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 0,
          Position: udim2(0, 5, 0, 6), Size: udim2(0, 20, 0, 10),
        }),
      ]);
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        scaled('outline', 'Outline', 100, [0, 0]),
        scaled('middle', 'Middle', 300, [1, 0.5]),
        node('rotated', 'Frame', 'Rotated', {
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 4, BorderMode: enumV('Outline'),
          AnchorPoint: vec2(0, 0), Rotation: 30,
          Position: udim2(0, 100, 0, 100), Size: udim2(0, 100, 0, 40),
        }),
        node('both', 'Frame', 'Both', {
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 4, BorderMode: enumV('Middle'),
          AnchorPoint: vec2(0, 1), Rotation: 30,
          Position: udim2(0, 300, 0, 100), Size: udim2(0, 100, 0, 40),
        }, [
          node('both-scale', 'UIScale', 'Scale', { Scale: 2 }),
        ]),
      ])],
      world: [],
    }, { width: 500, height: 200 });
    // Origin dalam px relatif kotak visual: outset + anchor
    // terhadap dimensi authored, bukan % kotak visual.
    // Outline outset 4 anchor (0,0): titik anchor global =
    // left visual 96 + origin 4 = authored 100 (tetap saat
    // skala 2; % lama menggeser isi ke 104).
    expect(el(hud, 'outline').style.left).toBe('96px');
    expect(el(hud, 'outline').style.transformOrigin).toBe('4px 4px');
    // Middle outset 2 anchor (1,0.5): 2+100, 2+20.
    expect(el(hud, 'middle').style.transformOrigin)
      .toBe('102px 22px');
    // Rotasi saja berporos pusat (kontrak Rotation),
    // bukan AnchorPoint: outset 4 + (50,20) (Dot R2 P2).
    expect(el(hud, 'rotated').style.transformOrigin)
      .toBe('54px 24px');
    // Kombinasi rotasi+UIScale: pivot independen (Dot R3).
    // Middle outset 2 anchor (0,1) A=(2,42), pusat C=(52,22),
    // skala 2: d = 2*(C-A) = (100,-40); origin tetap anchor.
    const both = el(hud, 'both');
    expect(both.style.transformOrigin).toBe('2px 42px');
    expect(both.style.transform).toBe(
      'translate(100px, -40px) rotate(30deg) '
      + 'translate(-100px, 40px) scale(2)');
    // Pusat global tidak bergerak oleh rotasi: terapkan
    // transform+origin ter-parse ke pusat lokal (52,22),
    // hasilnya sama dengan pusat skala-saja (400,60):
    // anchor global (300,100), pusat authored (350,80)
    // diskala 2 dari anchor -> (400,60).
    const nums = (both.style.transform!.match(/-?[\d.]+/g) ?? [])
      .map(Number);
    const [tx, ty, deg, ux, uy, s] = nums as
      [number, number, number, number, number, number];
    const rad = deg * Math.PI / 180;
    const px = s * (52 - 2) + ux;
    const py = s * (22 - 42) + uy;
    const gx = Number.parseFloat(both.style.left!) + 2 + tx
      + px * Math.cos(rad) - py * Math.sin(rad);
    const gy = Number.parseFloat(both.style.top!) + 42 + ty
      + px * Math.sin(rad) + py * Math.cos(rad);
    expect(gx).toBeCloseTo(400, 9);
    expect(gy).toBeCloseTo(60, 9);
    // Anak tetap relatif authored.
    expect(el(hud, 'outline-kid').style.left).toBe('5px');
    expect(el(hud, 'middle-kid').style.left).toBe('3px');
  });

  it('UIStroke kotak tidak ikut BorderMode; tanpa prop = Outline', () => {
    const container = installFakeDom();
    const hud = makeHud(container);
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('stroked', 'Frame', 'Stroked', {
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 4, BorderMode: enumV('Outline'),
          Position: udim2(0, 10, 0, 10), Size: udim2(0, 100, 0, 40),
        }, [
          node('stroke', 'UIStroke', 'Stroke', {
            Enabled: true, Thickness: 3,
            ApplyStrokeMode: enumV('Border'),
          }),
        ]),
        node('plain', 'Frame', 'Plain', {
          Visible: true, BackgroundTransparency: 0,
          BorderSizePixel: 2,
          Position: udim2(0, 150, 0, 10), Size: udim2(0, 100, 0, 40),
        }),
      ])],
      world: [],
    }, { width: 400, height: 200 });
    expect(el(hud, 'stroked').style.left).toBe('10px');
    expect(el(hud, 'stroked').style.width).toBe('100px');
    expect(el(hud, 'plain').style.left).toBe('148px');
    expect(el(hud, 'plain').style.width).toBe('104px');
    expect(el(hud, 'plain').dataset.borderMode).toBe('Outline');
  });
});

describe('slice50 nine-slice ScaleType=Slice DomHud', () => {
  function installFakeImage(
    sizes: Record<string, [number, number]>,
  ): void {
    class FakeImage {
      naturalWidth = 0;
      naturalHeight = 0;
      complete = false;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      static instances: FakeImage[] = [];
      constructor() { FakeImage.instances.push(this); }
      set src(url: string) {
        const size = sizes[url];
        if (size) {
          [this.naturalWidth, this.naturalHeight] = size;
          this.complete = true;
          this.onload?.();
        }
      }
    }
    FakeImage.instances = [];
    (globalThis as { Image?: unknown }).Image = FakeImage;
    (installFakeImage as { instances?: unknown }).instances =
      FakeImage.instances;
    cleanups.push(() => {
      delete (globalThis as { Image?: unknown }).Image;
    });
  }
  const sliceNode = (
    id: string, extra: GuiNode['props'] = {},
  ) => node(id, 'ImageLabel', id, {
    Visible: true, BackgroundTransparency: 1, BorderSizePixel: 0,
    Position: udim2(0, 10, 0, 10), Size: udim2(0, 200, 0, 80),
    Image: 'rbxassetid://slice', ScaleType: enumV('Slice'),
    SliceCenter: { __t: 'Rect', v: [12, 8, 88, 42] },
    SliceScale: 2, ...extra,
  });
  const screen = (kids: GuiNode[]): GuiSnapshot => ({
    screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, kids)],
    world: [],
  });
  const overlay = (hud: DomHud, id: string) =>
    el(hud, id).children.find((c) => c.dataset.sliceImage);

  it('inset dari Rect.Max vs natural, SliceScale, fill, '
    + 'latar stretch mati', () => {
    const container = installFakeDom();
    installFakeImage({ 'local://slice.png': [100, 50] });
    const hud = makeHud(container, () => {},
      () => 'local://slice.png');
    hud.update(screen([sliceNode('img')]),
      { width: 400, height: 200 });
    const img = el(hud, 'img');
    expect(img.dataset.sliceState).toBe('active');
    expect(img.dataset.sliceScale).toBe('2');
    expect(img.style.backgroundImage).toBe('');
    const over = overlay(hud, 'img');
    expect(over).toBeDefined();
    // Inset T=8 R=100-88=12 B=50-42=8 L=12; lebar tampil
    // dikali SliceScale 2.
    expect(over?.dataset.insets).toBe('8,12,8,12');
    expect(over?.style.borderImageSlice).toBe('8 12 8 12 fill');
    expect(over?.style.borderWidth).toBe('16px 24px 16px 24px');
    expect(over?.style.borderImageWidth)
      .toBe('16px 24px 16px 24px');
    expect(over?.style.borderImageSource)
      .toBe('url("local://slice.png")');
    expect(over?.style.borderImageRepeat).toBe('stretch');
    expect(over?.style.width).toBe('200px');
    expect(over?.style.height).toBe('80px');
    expect(over?.style.zIndex).toBe('-1');
    expect(over?.style.pointerEvents).toBe('none');
  });

  it('ukuran natural belum diketahui: pending-size + '
    + 'fallback stretch, HUD diam aktif sendiri sesudah load '
    + 'tanpa update Luau lain (Dot PR122 P2)', () => {
    const container = installFakeDom();
    const sizes: Record<string, [number, number]> = {};
    installFakeImage(sizes);
    const hud = makeHud(container, () => {},
      () => 'local://late.png');
    hud.update(screen([sliceNode('img')]),
      { width: 400, height: 200 });
    expect(el(hud, 'img').dataset.sliceState)
      .toBe('pending-size');
    expect(el(hud, 'img').style.backgroundImage)
      .toBe('url("local://late.png")');
    expect(overlay(hud, 'img')).toBeUndefined();
    // Load async selesai: TANPA hud.update manual (HUD
    // statis startup), onload sendiri memicu rerender
    // scoped dari snapshot mounted terakhir.
    const pending = (installFakeImage as unknown as {
      instances: Array<{
        naturalWidth: number; naturalHeight: number;
        onload: (() => void) | null;
        onerror: (() => void) | null;
      }>;
    }).instances;
    expect(pending).toHaveLength(1);
    const img = pending[0]!;
    img.naturalWidth = 100;
    img.naturalHeight = 50;
    img.onload?.();
    expect(el(hud, 'img').dataset.sliceState).toBe('active');
    expect(overlay(hud, 'img')?.dataset.insets)
      .toBe('8,12,8,12');
    expect(el(hud, 'img').style.backgroundImage).toBe('');
    expect(pending).toHaveLength(1);
  });

  it('load basi tidak menghidupkan gambar diganti/dihapus; '
    + 'gagal = load-failed tanpa churn request (Dot PR122)',
  () => {
    const container = installFakeDom();
    installFakeImage({});
    const hud = makeHud(container, () => {},
      (image) => `local://${image}.png`);
    hud.update(screen([
      sliceNode('swap', { Image: 'old' }),
      sliceNode('gone', { Image: 'gone' }),
      sliceNode('bad', { Image: 'bad' }),
    ]), { width: 400, height: 200 });
    const instances = (installFakeImage as unknown as {
      instances: Array<{
        naturalWidth: number; naturalHeight: number;
        onload: (() => void) | null;
        onerror: (() => void) | null;
      }>;
    }).instances;
    expect(instances).toHaveLength(3);
    // Gambar diganti + node dihapus sebelum load lama selesai.
    hud.update(screen([
      sliceNode('swap', { Image: 'new' }),
      sliceNode('bad', { Image: 'bad' }),
    ]), { width: 400, height: 200 });
    expect(instances).toHaveLength(4); // 'new' mulai dimuat
    const [oldImg, goneImg, badImg] = instances as [
      typeof instances[0], typeof instances[0],
      typeof instances[0],
    ];
    oldImg.naturalWidth = 100;
    oldImg.naturalHeight = 50;
    oldImg.onload?.();
    goneImg.naturalWidth = 100;
    goneImg.naturalHeight = 50;
    goneImg.onload?.();
    // 'swap' tetap pending gambar baru, 'gone' tidak bangkit.
    expect(el(hud, 'swap').dataset.sliceState)
      .toBe('pending-size');
    expect(overlay(hud, 'swap')).toBeUndefined();
    expect(hud.elementFor('gone')).toBeUndefined();
    // Decode gagal: dataset load-failed (bukan pending),
    // snapshot berulang tidak membuat request baru.
    badImg.onerror?.();
    expect(el(hud, 'bad').dataset.sliceState)
      .toBe('load-failed');
    const before = instances.length;
    for (let i = 0; i < 3; i++) {
      hud.update(screen([
        sliceNode('swap', { Image: 'new' }),
        sliceNode('bad', { Image: 'bad' }),
      ]), { width: 400, height: 200 });
    }
    expect(instances).toHaveLength(before);
    expect(el(hud, 'bad').dataset.sliceState)
      .toBe('load-failed');
  });

  it('cooldown load-failed pulih sesudah 15s: tepat satu '
    + 'load baru lalu image aktif (Dot PR122 P3)', () => {
    const container = installFakeDom();
    installFakeImage({});
    const hud = makeHud(container, () => {},
      (image) => `local://${image}.png`);
    const instances = (installFakeImage as unknown as {
      instances: Array<{
        naturalWidth: number; naturalHeight: number;
        onload: (() => void) | null;
        onerror: (() => void) | null;
      }>;
    }).instances;
    const realNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      hud.update(screen([sliceNode('bad', { Image: 'bad' })]),
        { width: 400, height: 200 });
      expect(instances).toHaveLength(1);
      instances[0]!.onerror?.();
      expect(el(hud, 'bad').dataset.sliceState)
        .toBe('load-failed');
      // Di dalam cooldown: update berulang nol request baru.
      now += 14_999;
      hud.update(screen([sliceNode('bad', { Image: 'bad' })]),
        { width: 400, height: 200 });
      expect(instances).toHaveLength(1);
      expect(el(hud, 'bad').dataset.sliceState)
        .toBe('load-failed');
      // Lewat 15s: tepat satu load baru dimulai.
      now += 2;
      hud.update(screen([sliceNode('bad', { Image: 'bad' })]),
        { width: 400, height: 200 });
      expect(instances).toHaveLength(2);
      expect(el(hud, 'bad').dataset.sliceState)
        .toBe('pending-size');
      // Load pemulihan sukses: image aktif + overlay, tanpa
      // request tambahan.
      const retry = instances[1]!;
      retry.naturalWidth = 100;
      retry.naturalHeight = 50;
      retry.onload?.();
      expect(el(hud, 'bad').dataset.sliceState).toBe('active');
      expect(overlay(hud, 'bad')).toBeDefined();
      expect(instances).toHaveLength(2);
    } finally {
      Date.now = realNow;
    }
  });

  it('rect aktif / placeholder / ganti ScaleType: overlay '
    + 'dibuang, dataset jujur', () => {
    const container = installFakeDom();
    installFakeImage({ 'local://slice.png': [100, 50] });
    const hud = makeHud(container, () => {},
      (image) => image === 'rbxassetid://slice'
        ? 'local://slice.png' : null);
    hud.update(screen([
      sliceNode('rect', {
        ImageRectOffset: vec2(0, 0), ImageRectSize: vec2(50, 50),
      }),
      sliceNode('cloud', { Image: 'rbxassetid://cloud' }),
      sliceNode('plain'),
    ]), { width: 400, height: 200 });
    expect(el(hud, 'rect').dataset.sliceState)
      .toBe('rect-unsupported');
    expect(overlay(hud, 'rect')).toBeUndefined();
    expect(el(hud, 'cloud').dataset.sliceState)
      .toBe('placeholder');
    expect(overlay(hud, 'cloud')).toBeUndefined();
    expect(overlay(hud, 'plain')).toBeDefined();
    // Transisi Slice -> Stretch membuang overlay basi.
    hud.update(screen([
      sliceNode('plain', { ScaleType: enumV('Stretch') }),
    ]), { width: 400, height: 200 });
    expect(el(hud, 'plain').dataset.sliceState).toBe('');
    expect(overlay(hud, 'plain')).toBeUndefined();
    expect(el(hud, 'plain').style.backgroundImage)
      .toBe('url("local://slice.png")');
  });

  it('Rect di luar natural ter-clamp, SliceScale negatif 0, '
    + 'BorderMode Inset offset -inset', () => {
    const container = installFakeDom();
    installFakeImage({ 'local://slice.png': [100, 50] });
    const hud = makeHud(container, () => {},
      () => 'local://slice.png');
    hud.update(screen([
      sliceNode('clamp', {
        SliceCenter: { __t: 'Rect', v: [90, 40, 30, 10] },
        SliceScale: -1, BorderSizePixel: 4,
        BorderMode: enumV('Inset'),
      }),
    ]), { width: 400, height: 200 });
    const over = overlay(hud, 'clamp');
    // L=min(90,100)=90, R=clamp(100-30=70, max 100-90=10)=10,
    // T=40, B=clamp(50-10=40, max 50-40=10)=10.
    expect(over?.dataset.insets).toBe('40,10,10,90');
    expect(el(hud, 'clamp').dataset.sliceScale).toBe('0');
    expect(over?.style.borderWidth).toBe('0px 0px 0px 0px');
    expect(over?.style.left).toBe('-4px');
    expect(over?.style.top).toBe('-4px');
  });
});

describe('slice51 AspectType ScaleWithParentSize DomHud', () => {
  const screen = (kids: GuiNode[]): GuiSnapshot => ({
    screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, kids)],
    world: [],
  });
  const parent = (kids: GuiNode[]) => node('p', 'Frame', 'P', {
    Visible: true, BorderSizePixel: 0,
    Position: udim2(0, 0, 0, 0), Size: udim2(0, 400, 0, 200),
  }, kids);
  const child = (
    id: string, aspectProps: GuiNode['props'],
    extra: GuiNode['props'] = {}, siblings: GuiNode[] = [],
  ) => node(id, 'Frame', id, {
    Visible: true, BorderSizePixel: 0,
    Position: udim2(0, 0, 0, 0), Size: udim2(0, 50, 0, 50),
    ...extra,
  }, [
    node(`${id}-c`, 'UIAspectRatioConstraint', 'C', aspectProps),
    ...siblings,
  ]);

  it('ScaleWithParentSize: batas parent, authored diabaikan; '
    + 'FitWithinMaxSize tetap kotak authored', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen([parent([
      child('scaled', {
        AspectRatio: 2, DominantAxis: enumV('Width'),
        AspectType: enumV('ScaleWithParentSize'),
      }),
      child('fit', {
        AspectRatio: 2, DominantAxis: enumV('Width'),
        AspectType: enumV('FitWithinMaxSize'),
      }, { Size: udim2(0, 200, 0, 200) }),
      child('fit-default', {
        AspectRatio: 2, DominantAxis: enumV('Width'),
      }, { Size: udim2(0, 200, 0, 200) }),
    ])]), { width: 800, height: 600 });
    // Parent 400x200 rasio 2 -> penuh 400x200 walau
    // authored cuma 50x50.
    expect(el(hud, 'scaled').style.width).toBe('400px');
    expect(el(hud, 'scaled').style.height).toBe('200px');
    expect(el(hud, 'fit').style.width).toBe('200px');
    expect(el(hud, 'fit').style.height).toBe('100px');
    expect(el(hud, 'fit-default').style.width).toBe('200px');
    expect(el(hud, 'fit-default').style.height).toBe('100px');
  });

  // Fit math saja, bukan parity DominantAxis (Dot PR123
  // R1 P3): rumus Height/Width ekuivalen aljabar untuk
  // rasio positif, jadi tes ini tidak bisa mendeteksi
  // implementasi yang mengabaikan enum; label parity
  // menunggu kasus Studio yang membedakan sumbu.
  it('fit math rasio 0.5 + MaxSize membatasi batas parent; '
    + 'anchor tengah tetap', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen([parent([
      child('tall', {
        AspectRatio: 0.5, DominantAxis: enumV('Height'),
        AspectType: enumV('ScaleWithParentSize'),
      }),
      child('capped', {
        AspectRatio: 2, DominantAxis: enumV('Width'),
        AspectType: enumV('ScaleWithParentSize'),
      }, {}, [
        node('capped-s', 'UISizeConstraint', 'S', {
          MaxSize: { __t: 'Vector2', v: [300, 999] },
          MinSize: { __t: 'Vector2', v: [0, 0] },
        }),
      ]),
      child('anchored', {
        AspectRatio: 1, DominantAxis: enumV('Width'),
        AspectType: enumV('ScaleWithParentSize'),
      }, {
        Position: udim2(0.5, 0, 0.5, 0),
        AnchorPoint: { __t: 'Vector2', v: [0.5, 0.5] },
      }),
    ])]), { width: 800, height: 600 });
    // Fit math rasio 0.5: lebar=min(400,200*0.5)=100.
    expect(el(hud, 'tall').style.width).toBe('100px');
    expect(el(hud, 'tall').style.height).toBe('200px');
    // MaxSize X 300 membatasi batas: 300x150, bukan 400x200.
    expect(el(hud, 'capped').style.width).toBe('300px');
    expect(el(hud, 'capped').style.height).toBe('150px');
    // Rasio 1 di parent 400x200 -> 200x200, titik anchor
    // tengah parent (200,100) tetap: left 100, top 0.
    expect(el(hud, 'anchored').style.width).toBe('200px');
    expect(el(hud, 'anchored').style.height).toBe('200px');
    expect(el(hud, 'anchored').style.left).toBe('100px');
    expect(el(hud, 'anchored').style.top).toBe('0px');
  });

  it('parent collapse ke batas nol: 0x0 bounded, bukan '
    + 'fallback authored; re-expand pulih (Dot PR123 R1)',
  () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    const sized = (w: number, h: number) => screen([
      node('p', 'Frame', 'P', {
        Visible: true, BorderSizePixel: 0,
        Position: udim2(0, 0, 0, 0), Size: udim2(0, w, 0, h),
      }, [
        child('scaled', {
          AspectRatio: 2, DominantAxis: enumV('Width'),
          AspectType: enumV('ScaleWithParentSize'),
        }),
        child('fit-zero', {
          AspectRatio: 2, DominantAxis: enumV('Width'),
          AspectType: enumV('FitWithinMaxSize'),
        }, { Size: udim2(0, 0, 0, 50) }),
      ]),
    ]);
    hud.update(sized(400, 200), { width: 800, height: 600 });
    expect(el(hud, 'scaled').style.width).toBe('400px');
    expect(el(hud, 'scaled').style.height).toBe('200px');
    // Sibling invariant: batas authored nol juga bounded.
    expect(el(hud, 'fit-zero').style.width).toBe('0px');
    expect(el(hud, 'fit-zero').style.height).toBe('0px');
    // Collapse lebar parent: authored positif 50x50 tidak
    // boleh muncul melampaui parent lebar nol.
    hud.update(sized(0, 200), { width: 800, height: 600 });
    expect(el(hud, 'scaled').style.width).toBe('0px');
    expect(el(hud, 'scaled').style.height).toBe('0px');
    // Collapse tinggi parent sama.
    hud.update(sized(400, 0), { width: 800, height: 600 });
    expect(el(hud, 'scaled').style.width).toBe('0px');
    expect(el(hud, 'scaled').style.height).toBe('0px');
    // Re-expand pulih penuh dari batas parent.
    hud.update(sized(400, 200), { width: 800, height: 600 });
    expect(el(hud, 'scaled').style.width).toBe('400px');
    expect(el(hud, 'scaled').style.height).toBe('200px');
  });
});

describe('slice52 Frame.Style preset DomHud', () => {
  const screen = (kids: GuiNode[]): GuiSnapshot => ({
    screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, kids)],
    world: [],
  });
  const styled = (
    id: string, style: string, kids: GuiNode[] = [],
    extra: GuiNode['props'] = {},
  ) => node(id, 'Frame', id, {
    Visible: true, BorderSizePixel: 3,
    BackgroundColor3: color(1, 0, 0),
    Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
    Style: enumV(style), ...extra,
  }, kids);
  const kid = (id: string) => node(id, 'Frame', id, {
    Visible: true, BorderSizePixel: 0,
    Position: udim2(0, 0, 0, 0), Size: udim2(1, 0, 1, 0),
  });

  it('padding preset menggeser anak; Custom tanpa padding; '
    + 'UIPadding menambah', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen([
      styled('chat', 'ChatBlue', [kid('chat-kid')]),
      styled('square', 'RobloxSquare', [kid('square-kid')]),
      styled('shadow', 'DropShadow', [kid('shadow-kid')]),
      styled('custom', 'Custom', [kid('custom-kid')]),
      styled('padded', 'RobloxRound', [
        node('pad', 'UIPadding', 'Pad', {
          PaddingLeft: udim(0, 10), PaddingRight: udim(0, 10),
          PaddingTop: udim(0, 10), PaddingBottom: udim(0, 10),
        }),
        kid('padded-kid'),
      ]),
    ]), { width: 800, height: 600 });
    // Chat 15px: anak full-size di inset 15, ukuran 170x70.
    expect(el(hud, 'chat-kid').style.left).toBe('15px');
    expect(el(hud, 'chat-kid').style.top).toBe('15px');
    expect(el(hud, 'chat-kid').style.width).toBe('170px');
    expect(el(hud, 'chat-kid').style.height).toBe('70px');
    // RobloxSquare 5px, DropShadow 8px, Custom 0.
    expect(el(hud, 'square-kid').style.left).toBe('5px');
    expect(el(hud, 'square-kid').style.width).toBe('190px');
    expect(el(hud, 'shadow-kid').style.left).toBe('8px');
    expect(el(hud, 'shadow-kid').style.width).toBe('184px');
    expect(el(hud, 'custom-kid').style.left).toBe('0px');
    expect(el(hud, 'custom-kid').style.width).toBe('200px');
    // UIPadding 10 + preset 5 = 15.
    expect(el(hud, 'padded-kid').style.left).toBe('15px');
    expect(el(hud, 'padded-kid').style.width).toBe('170px');
  });

  it('penampilan preset menggantikan bg/border authored; '
    + 'transisi ke Custom memulihkan', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen([styled('f', 'RobloxRound')]),
      { width: 800, height: 600 });
    expect(el(hud, 'f').dataset.frameStyle).toBe('RobloxRound');
    expect(el(hud, 'f').style.backgroundColor)
      .toBe('rgba(27,42,53,0.7)');
    expect(el(hud, 'f').style.border).toBe('none');
    expect(el(hud, 'f').style.borderRadius).toBe('8px');
    // Border preset 0: kotak visual = authored, tanpa outset.
    expect(el(hud, 'f').style.width).toBe('200px');
    hud.update(screen([styled('f', 'DropShadow')]),
      { width: 800, height: 600 });
    expect(el(hud, 'f').style.boxShadow)
      .toBe('0 6px 12px rgba(0,0,0,0.45)');
    hud.update(screen([styled('f', 'Custom')]),
      { width: 800, height: 600 });
    expect(el(hud, 'f').dataset.frameStyle).toBe('Custom');
    expect(el(hud, 'f').style.boxShadow).toBe('');
    expect(el(hud, 'f').style.borderRadius).toBe('0px');
    // Custom: border authored 3 Outline kembali (outset 3).
    expect(el(hud, 'f').style.width).toBe('206px');
  });

  it('border authored tersembunyi preset tidak menggeser '
    + 'anak (Inset/Middle); transisi Custom memulihkan '
    + 'inset terender (Dot PR124 R1 P2)', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    const inset = {
      BorderSizePixel: 10, BorderMode: enumV('Inset'),
    };
    hud.update(screen([
      styled('chat', 'ChatBlue', [kid('chat-kid')], inset),
      styled('mid', 'ChatBlue', [kid('mid-kid')], {
        BorderSizePixel: 10, BorderMode: enumV('Middle'),
      }),
      // Sibling: UIStroke kotak pada preset juga inset 0.
      styled('stroke', 'ChatBlue', [
        node('st', 'UIStroke', 'Stroke', {
          Enabled: true, Thickness: 4,
        }),
        kid('stroke-kid'),
      ], inset),
    ]), { width: 800, height: 600 });
    // Padding preset 15 saja; border 10 tidak dirender,
    // jadi anak tidak dikompensasi -10/-5 (sebelum fix
    // Inset memberi 5px, Middle 10px).
    expect(el(hud, 'chat').style.border).toBe('none');
    expect(el(hud, 'chat-kid').style.left).toBe('15px');
    expect(el(hud, 'chat-kid').style.top).toBe('15px');
    expect(el(hud, 'chat-kid').style.width).toBe('170px');
    expect(el(hud, 'mid-kid').style.left).toBe('15px');
    expect(el(hud, 'stroke-kid').style.left).toBe('15px');
    // Transisi ke Custom: border Inset 10 kini dirender,
    // padding preset hilang; slice55 Global datar: anak
    // authored 0 tampil absolut 0 (tanpa kompensasi -10
    // padding-box parent bersarang).
    hud.update(screen([
      styled('chat', 'Custom', [kid('chat-kid')], inset),
    ]), { width: 800, height: 600 });
    expect(el(hud, 'chat-kid').style.left).toBe('0px');
    expect(el(hud, 'chat-kid').style.top).toBe('0px');
    expect(el(hud, 'chat-kid').style.width).toBe('200px');
    // Kembali ke preset: inset tersembunyi lagi.
    hud.update(screen([
      styled('chat', 'ChatBlue', [kid('chat-kid')], inset),
    ]), { width: 800, height: 600 });
    expect(el(hud, 'chat-kid').style.left).toBe('15px');
  });
});

describe('slice53 ScrollBarInset + posisi scrollbar DomHud', () => {
  const screen = (kids: GuiNode[]): GuiSnapshot => ({
    screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, kids)],
    world: [],
  });
  const scroll = (
    id: string, extra: GuiNode['props'] = {},
  ) => node(id, 'ScrollingFrame', id, {
    Visible: true, BorderSizePixel: 0, ScrollingEnabled: true,
    Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
    CanvasSize: udim2(0, 0, 2, 0), CanvasPosition: vec2(0, 0),
    ScrollBarThickness: 10, ...extra,
  }, [
    node(`${id}-kid`, 'Frame', `${id}-kid`, {
      Visible: true, BorderSizePixel: 0,
      Position: udim2(0, 0, 0, 0), Size: udim2(1, 0, 0, 50),
    }),
  ]);

  it('inset ScrollBar/Always/None + Left menggeser anak; '
    + 'direction rtl hanya frame', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen([
      scroll('bar', {
        VerticalScrollBarInset: enumV('ScrollBar'),
      }),
      scroll('always', {
        CanvasSize: udim2(0, 0, 0, 50),
        VerticalScrollBarInset: enumV('Always'),
      }),
      scroll('none', {
        VerticalScrollBarInset: enumV('None'),
      }),
      scroll('left', {
        VerticalScrollBarInset: enumV('ScrollBar'),
        VerticalScrollBarPosition: enumV('Left'),
      }),
      scroll('fit', {
        CanvasSize: udim2(0, 0, 0, 50),
        VerticalScrollBarInset: enumV('ScrollBar'),
      }),
    ]), { width: 800, height: 600 });
    // Canvas authored 200 tinggi > jendela 100: inset kanan
    // 10 memakan lebar anak scale-1 (200 -> 190).
    expect(el(hud, 'bar').dataset.scrollInset).toBe('0,10,0');
    expect(el(hud, 'bar-kid').style.left).toBe('0px');
    expect(el(hud, 'bar-kid').style.width).toBe('190px');
    // Always: inset walau kanvas muat.
    expect(el(hud, 'always-kid').style.width).toBe('190px');
    // None: melayang, anak penuh. ScrollBar tapi muat: 0.
    expect(el(hud, 'none-kid').style.width).toBe('200px');
    expect(el(hud, 'fit-kid').style.width).toBe('200px');
    // Left: inset kiri, anak bergeser 10, frame rtl,
    // anak tetap ltr.
    expect(el(hud, 'left').dataset.scrollInset).toBe('10,0,0');
    expect(el(hud, 'left').style.direction).toBe('rtl');
    expect(el(hud, 'left-kid').style.direction).toBe('ltr');
    expect(el(hud, 'left-kid').style.left).toBe('10px');
    expect(el(hud, 'left-kid').style.width).toBe('190px');
    expect(el(hud, 'bar').style.direction).toBe('ltr');
  });

  it('inset horizontal bawah + ScrollingEnabled=false '
    + 'tanpa inset', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen([
      scroll('h', {
        CanvasSize: udim2(2, 0, 0, 0),
        ScrollingDirection: enumV('X'),
        HorizontalScrollBarInset: enumV('ScrollBar'),
        VerticalScrollBarInset: enumV('Always'),
      }),
      scroll('off', {
        ScrollingEnabled: false,
        VerticalScrollBarInset: enumV('Always'),
      }),
    ]), { width: 800, height: 600 });
    // Sumbu X saja: inset vertikal Always tidak berlaku,
    // horizontal memakan bawah (anak scale lebar terhadap
    // kanvas 400, tinggi authored tetap).
    expect(el(hud, 'h').dataset.scrollInset).toBe('0,0,10');
    expect(el(hud, 'h-kid').style.width).toBe('400px');
    expect(el(hud, 'off').dataset.scrollInset).toBe('0,0,0');
    expect(el(hud, 'off-kid').style.width).toBe('200px');
  });

  it('Left XY: CanvasPosition authored + scroll pengguna '
    + 'konversi asal-kanan rtl (Dot PR125 R1 P2)', () => {
    const container = installFakeDom();
    const reports: Array<[string, number, number]> = [];
    const hud = new DomHud(
      container as unknown as HTMLElement, {
        onButtonClick: () => {},
        onScroll: (id, x, y) => { reports.push([id, x, y]); },
      });
    const frame = (canvasW: number, posX: number) =>
      screen([node('leftxy', 'ScrollingFrame', 'leftxy', {
        Visible: true, BorderSizePixel: 0,
        ScrollingEnabled: true,
        Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
        CanvasSize: udim2(0, canvasW, 0, 300),
        CanvasPosition: vec2(posX, 20),
        ScrollBarThickness: 10,
        VerticalScrollBarPosition: enumV('Left'),
      }, [
        node('leftxy-kid', 'Frame', 'leftxy-kid', {
          Visible: true, BorderSizePixel: 0,
          Position: udim2(0, 250, 0, 0), Size: udim2(0, 50, 0, 50),
        }),
      ])]);
    hud.update(frame(600, 150), { width: 800, height: 600 });
    const scrollEl = el(hud, 'leftxy') as unknown as
      FakeElement & { scrollLeft: number; scrollTop: number };
    // Shift = extent 600 - jendela 200; konten digeser
    // -400, authored X 150 -> scrollLeft DOM -250.
    expect(scrollEl.dataset.scrollShiftX).toBe('400');
    expect(el(hud, 'leftxy-kid').style.left).toBe('-150px');
    expect(scrollEl.scrollLeft).toBe(-250);
    expect(scrollEl.scrollTop).toBe(20);
    // Scroll pengguna ke scrollLeft -100 = authored 300.
    scrollEl.scrollLeft = -100;
    for (const fn of scrollEl.listeners.get('scroll') ?? []) {
      fn({});
    }
    expect(reports).toEqual([['leftxy', 300, 20]]);
    // Extent tumbuh 600 -> 800 (shift 600): posisi authored
    // pengguna 300 dipertahankan, scrollLeft jadi -300.
    hud.update(frame(800, 150), { width: 800, height: 600 });
    expect(scrollEl.dataset.scrollShiftX).toBe('600');
    expect(scrollEl.scrollLeft).toBe(-300);
    // Authored baru 0 -> scrollLeft -600 (asal kanan).
    hud.update(frame(800, 0), { width: 800, height: 600 });
    expect(scrollEl.scrollLeft).toBe(-600);
    // Growth saat X0 (Dot PR125 R2): geometry extent baru
    // terpasang sebelum restore, authored 0 dipertahankan
    // (scrollLeft -800) dan echo programatik ditekan;
    // clamp extent lama di Chromium dipin proof browser.
    hud.update(frame(1000, 0), { width: 800, height: 600 });
    expect(scrollEl.dataset.scrollShiftX).toBe('800');
    expect(scrollEl.scrollLeft).toBe(-800);
    for (const fn of scrollEl.listeners.get('scroll') ?? []) {
      fn({});
    }
    expect(reports).toEqual([['leftxy', 300, 20]]);
  });

  it('inset ScrollBar sumbu AutomaticCanvasSize dari '
    + 'extent efektif konten (Dot PR125 R1 P2)', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    const auto = (
      id: string, kidH: number, canvasY = 0,
    ) => node(id, 'ScrollingFrame', id, {
      Visible: true, BorderSizePixel: 0, ScrollingEnabled: true,
      Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
      CanvasSize: udim2(0, 0, 0, canvasY),
      CanvasPosition: vec2(0, 0), ScrollBarThickness: 10,
      AutomaticCanvasSize: enumV('Y'),
      VerticalScrollBarInset: enumV('ScrollBar'),
    }, [
      node(`${id}-kid`, 'Frame', `${id}-kid`, {
        Visible: true, BorderSizePixel: 0,
        Position: udim2(0, 0, 0, 0), Size: udim2(1, 0, 0, kidH),
      }),
    ]);
    hud.update(screen([
      auto('auto-over', 240),
      auto('auto-fit', 50),
      auto('auto-authored-big', 50, 500),
    ]), { width: 800, height: 600 });
    // Kanvas authored kosong tapi anak 240 meluap: inset.
    expect(el(hud, 'auto-over').dataset.scrollInset)
      .toBe('0,10,0');
    expect(el(hud, 'auto-over-kid').style.width).toBe('190px');
    // Anak muat: tanpa inset walau CanvasSize authored 500
    // (sumbu auto mengabaikan authored).
    expect(el(hud, 'auto-fit').dataset.scrollInset)
      .toBe('0,0,0');
    expect(el(hud, 'auto-authored-big').dataset.scrollInset)
      .toBe('0,0,0');
    expect(el(hud, 'auto-authored-big-kid').style.width)
      .toBe('200px');
  });
});

describe('slice54 SizeConstraint RelativeXX/YY DomHud', () => {
  it('basis skala Size kedua sumbu; Position tetap per sumbu; '
    + 'flow list ikut', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    const kid = (id: string, mode: string) =>
      node(id, 'Frame', id, {
        Visible: true, BorderSizePixel: 0,
        Position: udim2(0.5, 0, 0.5, 0),
        Size: udim2(0.5, 0, 0.5, 0),
        SizeConstraint: enumV(mode),
      });
    hud.update({
      screen: [node('g', 'ScreenGui', 'G', { Enabled: true }, [
        node('parent', 'Frame', 'parent', {
          Visible: true, BorderSizePixel: 0,
          Position: udim2(0, 0, 0, 0), Size: udim2(0, 400, 0, 200),
        }, [kid('xx', 'RelativeXX'), kid('yy', 'RelativeYY'),
          kid('xy', 'RelativeXY')]),
        node('listbox', 'Frame', 'listbox', {
          Visible: true, BorderSizePixel: 0,
          Position: udim2(0, 0, 0, 300), Size: udim2(0, 400, 0, 200),
        }, [
          node('list', 'UIListLayout', 'list', {
            SortOrder: enumV('LayoutOrder'),
          }),
          node('flowxx', 'Frame', 'flowxx', {
            Visible: true, BorderSizePixel: 0, LayoutOrder: 1,
            Position: udim2(0, 0, 0, 0), Size: udim2(0.25, 0, 0.25, 0),
            SizeConstraint: enumV('RelativeXX'),
          }),
        ]),
      ])],
      world: [],
    }, { width: 800, height: 600 });
    // Parent 400x200, Size scale 0.5/0.5.
    expect(el(hud, 'xx').style.width).toBe('200px');
    expect(el(hud, 'xx').style.height).toBe('200px');
    expect(el(hud, 'yy').style.width).toBe('100px');
    expect(el(hud, 'yy').style.height).toBe('100px');
    expect(el(hud, 'xy').style.width).toBe('200px');
    expect(el(hud, 'xy').style.height).toBe('100px');
    expect(el(hud, 'xx').dataset.sizeConstraint)
      .toBe('RelativeXX');
    // Position scale tetap per sumbu parent (200,100).
    for (const id of ['xx', 'yy', 'xy']) {
      expect(el(hud, id).style.left).toBe('200px');
      expect(el(hud, id).style.top).toBe('100px');
    }
    // Flow list: 0.25 terhadap lebar 400 kedua sumbu.
    expect(el(hud, 'flowxx').style.width).toBe('100px');
    expect(el(hud, 'flowxx').style.height).toBe('100px');
  });
});

describe('slice55 ZIndexBehavior Global/Sibling DomHud', () => {
  const frame = (
    id: string, z: number, x: number, y: number,
    children: GuiNode[] = [], extra: GuiNode['props'] = {},
  ) => node(id, 'Frame', id, {
    Visible: true, BorderSizePixel: 0, ZIndex: z,
    Position: udim2(0, x, 0, y), Size: udim2(0, 200, 0, 200),
    ...extra,
  }, children);
  const label = (id: string, z: number) =>
    node(id, 'TextLabel', id, {
      Text: id, Visible: true, BorderSizePixel: 0, ZIndex: z,
      Position: udim2(0, 10, 0, 10), Size: udim2(0, 100, 0, 40),
    });
  const screen = (
    behavior: string | null, kids: GuiNode[],
  ): GuiSnapshot => ({
    screen: [node('g', 'ScreenGui', 'G', {
      Enabled: true,
      ...(behavior ? { ZIndexBehavior: enumV(behavior) } : {}),
    }, kids)],
    world: [],
  });
  // A (Z1) berisi label (Z10); B (Z5) sibling A.
  const tree = () => [
    frame('a', 1, 50, 60, [label('a-label', 10)]),
    frame('b', 5, 0, 0),
  ];

  it('Global (default): label anak A paint di atas B, '
    + 'koordinat absolut, elemen diratakan ke ScreenGui', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen(null, tree()), { width: 800, height: 600 });
    // Rank global: A=1, B=2, a-label=3 (ZIndex 1<5<10).
    expect(el(hud, 'a').style.zIndex).toBe('1');
    expect(el(hud, 'b').style.zIndex).toBe('2');
    expect(el(hud, 'a-label').style.zIndex).toBe('3');
    expect(el(hud, 'a-label').dataset.zIndexBehavior)
      .toBe('Global');
    // Diratakan: parent DOM label = ScreenGui, bukan A,
    // jadi stacking context A tidak memerangkap label.
    expect(el(hud, 'a-label').parent?.dataset.instanceId)
      .toBe('g');
    // Koordinat absolut: A di (50,60) + label (10,10).
    expect(el(hud, 'a-label').style.left).toBe('60px');
    expect(el(hud, 'a-label').style.top).toBe('70px');
  });

  it('Sibling: label terperangkap subtree A, koordinat '
    + 'relatif parent, z-index = ZIndex authored', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen('Sibling', tree()),
      { width: 800, height: 600 });
    expect(el(hud, 'a').style.zIndex).toBe('1');
    expect(el(hud, 'b').style.zIndex).toBe('5');
    expect(el(hud, 'a-label').style.zIndex).toBe('10');
    expect(el(hud, 'a-label').parent?.dataset.instanceId)
      .toBe('a');
    expect(el(hud, 'a-label').style.left).toBe('10px');
    expect(el(hud, 'a-label').style.top).toBe('10px');
  });

  it('switch runtime Global<->Sibling memindah elemen + '
    + 'koordinat + z tanpa elemen yatim', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen('Global', tree()),
      { width: 800, height: 600 });
    expect(el(hud, 'a-label').parent?.dataset.instanceId)
      .toBe('g');
    hud.update(screen('Sibling', tree()),
      { width: 800, height: 600 });
    expect(el(hud, 'a-label').parent?.dataset.instanceId)
      .toBe('a');
    expect(el(hud, 'a-label').style.left).toBe('10px');
    expect(el(hud, 'a-label').style.zIndex).toBe('10');
    hud.update(screen('Global', tree()),
      { width: 800, height: 600 });
    expect(el(hud, 'a-label').parent?.dataset.instanceId)
      .toBe('g');
    expect(el(hud, 'a-label').style.left).toBe('60px');
    expect(el(hud, 'a-label').style.zIndex).toBe('3');
  });

  it('tie ZIndex Global: urutan preorder (parent dulu, '
    + 'sibling berikutnya menang)', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen('Global', [
      frame('a', 2, 0, 0, [label('a-label', 2)]),
      frame('b', 2, 0, 0),
    ]), { width: 800, height: 600 });
    expect(el(hud, 'a').style.zIndex).toBe('1');
    expect(el(hud, 'a-label').style.zIndex).toBe('2');
    expect(el(hud, 'b').style.zIndex).toBe('3');
  });

  it('ancestor Visible=false menyembunyikan descendant '
    + 'Global datar; hidup lagi saat ancestor visible', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    const hiddenTree = (visible: boolean) => [
      frame('a', 1, 0, 0, [label('a-label', 10)],
        { Visible: visible }),
    ];
    hud.update(screen('Global', hiddenTree(false)),
      { width: 800, height: 600 });
    expect(el(hud, 'a').style.display).toBe('none');
    expect(el(hud, 'a-label').style.display).toBe('none');
    hud.update(screen('Global', hiddenTree(true)),
      { width: 800, height: 600 });
    expect(el(hud, 'a-label').style.display).toBe('flex');
  });

  it('boundary clip/scroll/rotasi: anak tetap bersarang '
    + 'di boundary (flatten berlanjut di dalamnya)', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    hud.update(screen('Global', [
      frame('clip', 1, 0, 0, [label('clip-label', 10)],
        { ClipsDescendants: true }),
      node('scroll', 'ScrollingFrame', 'scroll', {
        Visible: true, BorderSizePixel: 0, ZIndex: 1,
        Position: udim2(0, 300, 0, 0), Size: udim2(0, 200, 0, 200),
        CanvasSize: udim2(0, 0, 0, 400),
      }, [label('scroll-label', 10)]),
      frame('rot', 1, 0, 300, [label('rot-label', 10)],
        { Rotation: 30 }),
      frame('b', 5, 0, 0),
    ]), { width: 800, height: 600 });
    // Anak boundary tidak diratakan ke ScreenGui: clip/
    // scroll/transform ancestor tetap berlaku. Koordinat
    // relatif boundary.
    for (const [kid, parent] of [
      ['clip-label', 'clip'],
      ['scroll-label', 'scroll'],
      ['rot-label', 'rot'],
    ] as const) {
      expect(el(hud, kid).parent?.dataset.instanceId)
        .toBe(parent);
      expect(el(hud, kid).style.left).toBe('10px');
      expect(el(hud, kid).dataset.zIndexBehavior)
        .toBe('Global');
    }
  });

  it('Global + ScrollingFrame Left/RTL: geseran -shift '
    + 'mengenai semua anak paint langsung boundary sekali '
    + '(Dot PR127 R1 P2)', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    // Frame 200, kanvas 600 -> shift 400. Plain frame anak
    // logis x250; label cucu x0 diratakan (Global) ke
    // ScrollingFrame yang sama, jadi label harus ikut
    // -400 seperti parent-nya: left akhir -150, bukan +250.
    // Boundary bersarang (ClipsDescendants) digeser sekali
    // sebagai anak paint langsung; label di dalamnya tetap
    // relatif boundary (tidak digeser dua kali).
    hud.update(screen('Global', [
      node('scroll', 'ScrollingFrame', 'scroll', {
        Visible: true, BorderSizePixel: 0, ZIndex: 1,
        Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
        CanvasSize: udim2(0, 600, 0, 300),
        CanvasPosition: vec2(0, 0), ScrollBarThickness: 0,
        VerticalScrollBarPosition: enumV('Left'),
      }, [
        frame('plain', 1, 250, 0, [
          node('plain-label', 'TextLabel', 'plain-label', {
            Text: 'x', Visible: true, BorderSizePixel: 0,
            ZIndex: 2, Position: udim2(0, 0, 0, 0),
            Size: udim2(0, 50, 0, 20),
          }),
          frame('clip', 1, 10, 30, [
            node('clip-label', 'TextLabel', 'clip-label', {
              Text: 'y', Visible: true, BorderSizePixel: 0,
              ZIndex: 2, Position: udim2(0, 0, 0, 0),
              Size: udim2(0, 50, 0, 20),
            }),
          ], { ClipsDescendants: true,
            Size: udim2(0, 80, 0, 40) }),
        ], { Size: udim2(0, 100, 0, 80) }),
      ]),
    ]), { width: 800, height: 600 });
    expect(el(hud, 'scroll').dataset.scrollShiftX).toBe('400');
    expect(el(hud, 'plain').parent?.dataset.instanceId)
      .toBe('scroll');
    expect(el(hud, 'plain').style.left).toBe('-150px');
    expect(el(hud, 'plain-label').parent?.dataset.instanceId)
      .toBe('scroll');
    expect(el(hud, 'plain-label').style.left).toBe('-150px');
    // Clip hoisted ke scroll: authored absolut 260 -> -140.
    expect(el(hud, 'clip').parent?.dataset.instanceId)
      .toBe('scroll');
    expect(el(hud, 'clip').style.left).toBe('-140px');
    // Di dalam boundary: relatif, tanpa geseran kedua.
    expect(el(hud, 'clip-label').parent?.dataset.instanceId)
      .toBe('clip');
    expect(el(hud, 'clip-label').style.left).toBe('0px');
    // Layout ulang tidak mengakumulasi geseran.
    hud.update(screen('Global', [
      node('scroll', 'ScrollingFrame', 'scroll', {
        Visible: true, BorderSizePixel: 0, ZIndex: 1,
        Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
        CanvasSize: udim2(0, 600, 0, 300),
        CanvasPosition: vec2(0, 0), ScrollBarThickness: 0,
        VerticalScrollBarPosition: enumV('Left'),
      }, [
        frame('plain', 1, 250, 0, [
          node('plain-label', 'TextLabel', 'plain-label', {
            Text: 'x', Visible: true, BorderSizePixel: 0,
            ZIndex: 2, Position: udim2(0, 0, 0, 0),
            Size: udim2(0, 50, 0, 20),
          }),
        ], { Size: udim2(0, 100, 0, 80) }),
      ]),
    ]), { width: 800, height: 600 });
    expect(el(hud, 'plain-label').style.left).toBe('-150px');
  });

  it('BillboardGui Global: anak diratakan ke akar billboard', () => {
    const container = installFakeDom();
    const hud = makeHud(container, () => {});
    const bb = node('bb', 'BillboardGui', 'BB', {
      Enabled: true, Size: udim2(0, 200, 0, 100),
      ZIndexBehavior: enumV('Global'),
    }, [
      frame('bb-a', 1, 0, 0, [label('bb-label', 10)]),
      frame('bb-b', 5, 0, 0),
    ]);
    bb.adorneePosition = [0, 0, 0];
    hud.update({ screen: [], world: [bb] },
      { width: 800, height: 600 });
    expect(el(hud, 'bb-label').parent?.dataset.instanceId)
      .toBe('bb');
    expect(Number(el(hud, 'bb-label').style.zIndex))
      .toBeGreaterThan(Number(el(hud, 'bb-b').style.zIndex));
    expect(el(hud, 'bb').dataset.zIndexBehavior)
      .toBe('Global');
  });
});
