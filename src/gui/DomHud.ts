import * as THREE from 'three';
import type {
  GuiNode, GuiSnapshot, GuiValue, GuiWorldOverride,
} from '../luau/DataModel';

/**
 * DomHud (T09, ADR-0009) — renderer DOM untuk GUI client Luau.
 *
 * Sumber kebenaran = snapshot GUI dari konteks client
 * (DataModelContext.guiSnapshot): ScreenGui di PlayerGui (clone
 * StarterGui) + BillboardGui/SurfaceGui sebagai label HTML proyeksi.
 * Host me-refresh snapshot tiap dirty GUI (termasuk hasil Tween),
 * DomHud reconcile elemen per instance id: elemen dipakai ulang,
 * yang hilang dari snapshot (Destroy/reparent keluar/reset sesi)
 * dicabut dari DOM — tidak ada orphan.
 *
 * Keamanan: teks Luau SELALU textContent, tidak pernah innerHTML
 * (XSS dari Text script game). ImageLabel hanya memuat aset lokal
 * lewat resolver host; rbxassetid cloud tidak pernah di-fetch,
 * diganti placeholder deterministik.
 *
 * Pointer: overlay pointer-events none; hanya tombol (dan
 * GuiObject Active) yang pointer-events auto + stopPropagation,
 * jadi drag orbit kamera di area HUD non-tombol tetap tembus ke
 * canvas dan klik tombol tidak memutar kamera.
 */

export interface HudViewport {
  width: number;
  height: number;
}

export interface DomHudOptions {
  onButtonClick: (instanceId: string) => void;
  /** Petakan Image string ke URL lokal; null = placeholder. */
  assetUrl?: (image: string) => string | null;
}

type UDim2 = [number, number, number, number];

const MODIFIERS = new Set([
  'UICorner', 'UIStroke', 'UIPadding', 'UIListLayout', 'UIGridLayout',
]);
const BUTTONS = new Set(['TextButton', 'ImageButton']);
const TEXT_CLASSES = new Set(['TextLabel', 'TextButton', 'TextBox']);
const IMAGE_CLASSES = new Set(['ImageLabel', 'ImageButton']);

function num(value: GuiValue | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function bool(value: GuiValue | undefined, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
function str(value: GuiValue | undefined, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}
function enumName(value: GuiValue | undefined, fallback: string): string {
  if (value && typeof value === 'object' && '__enum' in value) {
    return (value as { __enum: string }).__enum;
  }
  return fallback;
}
function typed(value: GuiValue | undefined): number[] | null {
  if (value && typeof value === 'object' && '__t' in value) {
    const v = (value as { v: unknown }).v;
    if (Array.isArray(v)) return v as number[];
  }
  return null;
}
function udim2(value: GuiValue | undefined, fallback: UDim2): UDim2 {
  const v = typed(value);
  return v && v.length >= 4 ? [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0] : fallback;
}
function udim(value: GuiValue | undefined): [number, number] {
  const v = typed(value);
  return v && v.length >= 2 ? [v[0] ?? 0, v[1] ?? 0] : [0, 0];
}
function vec2(value: GuiValue | undefined): [number, number] {
  const v = typed(value);
  return v && v.length >= 2 ? [v[0] ?? 0, v[1] ?? 0] : [0, 0];
}
function colorCss(value: GuiValue | undefined, alpha = 1): string {
  const v = typed(value) ?? [0.64, 0.64, 0.65];
  const c = (x: number) => Math.round(THREE.MathUtils.clamp(x, 0, 1) * 255);
  return `rgba(${c(v[0] ?? 0)},${c(v[1] ?? 0)},${c(v[2] ?? 0)},${alpha})`;
}

/** Kotak piksel GuiObject: UDim2 scale+offset terhadap parent,
 *  dikurangi AnchorPoint * ukuran sendiri (semantik Roblox). */
export function resolveGuiBox(
  position: UDim2,
  size: UDim2,
  anchor: [number, number],
  parentWidth: number,
  parentHeight: number,
): { left: number; top: number; width: number; height: number } {
  const width = Math.max(0, size[0] * parentWidth + size[1]);
  const height = Math.max(0, size[2] * parentHeight + size[3]);
  return {
    left: position[0] * parentWidth + position[1] - anchor[0] * width,
    top: position[2] * parentHeight + position[3] - anchor[1] * height,
    width,
    height,
  };
}

/** Placeholder ImageLabel deterministik dari id+image (tanpa fetch). */
export function placeholderHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  distance: number;
  behind: boolean;
}

/** Proyeksi titik dunia ke piksel viewport; behind=true di belakang
 *  kamera (jangan flip label). */
export function projectWorldPoint(
  camera: THREE.PerspectiveCamera,
  point: [number, number, number],
  viewport: HudViewport,
): ProjectedPoint {
  const v = new THREE.Vector3(point[0], point[1], point[2]);
  const distance = camera.position.distanceTo(v);
  const camSpace = v.clone().applyMatrix4(camera.matrixWorldInverse);
  const behind = camSpace.z >= -camera.near;
  const ndc = v.project(camera);
  return {
    x: ((ndc.x + 1) / 2) * viewport.width,
    y: ((1 - ndc.y) / 2) * viewport.height,
    distance,
    behind: behind || ndc.z > 1 || ndc.z < -1,
  };
}

interface ElementRecord {
  el: HTMLElement;
  node: GuiNode;
}

export class DomHud {
  readonly root: HTMLElement;
  private readonly elements = new Map<string, ElementRecord>();
  private snapshot: GuiSnapshot = { screen: [], world: [] };
  private worldOverrides: ReadonlyMap<string, GuiWorldOverride> = new Map();
  private viewport: HudViewport = { width: 0, height: 0 };
  /** Statistik reconcile untuk panel/tes. */
  readonly stats = { updates: 0, created: 0, removed: 0, clicks: 0 };

  constructor(
    container: HTMLElement,
    private readonly options: DomHudOptions,
  ) {
    this.root = document.createElement('div');
    this.root.dataset.rbxlHud = '1';
    Object.assign(this.root.style, {
      position: 'absolute', inset: '0', overflow: 'hidden',
      pointerEvents: 'none',
    });
    container.appendChild(this.root);
  }

  get elementCount(): number {
    return this.elements.size;
  }

  elementFor(instanceId: string): HTMLElement | undefined {
    return this.elements.get(instanceId)?.el;
  }

  /**
   * Reconcile DOM dari snapshot terbaru. `worldOverrides` (B1 Dot
   * PR#9) = keadaan live part adornee dari dirty queue bridge:
   * posisi/ukuran/rotasi menimpa snapshot client yang bisa basi
   * (part digerakkan server / tanpa mutasi GUI), dan label yang
   * part-nya keluar Workspace / destroyed tidak dirender.
   */
  update(
    snapshot: GuiSnapshot,
    viewport: HudViewport,
    worldOverrides: ReadonlyMap<string, GuiWorldOverride> = new Map(),
  ): void {
    this.worldOverrides = worldOverrides;
    snapshot = {
      screen: snapshot.screen,
      world: snapshot.world.flatMap((node) => {
        const override = node.adorneeId
          ? worldOverrides.get(node.adorneeId) : undefined;
        if (!override) {
          // Target di storage menurut client dan belum ada gerakan
          // server tercatat: node ada (bisa dihidupkan override
          // nanti) tapi tidak dirender (Dot PR#9 loop 2 B2).
          return node.adorneeInWorkspace === false ? [] : [node];
        }
        if (override.destroyed || !override.inWorkspace) return [];
        return [{
          ...node,
          adorneePosition: override.position,
          adorneeSize: override.size,
          adorneeRotation: override.rotation,
          adorneeInWorkspace: true,
        }];
      }),
    };
    this.snapshot = snapshot;
    this.viewport = viewport;
    this.stats.updates++;
    const seen = new Set<string>();
    const screens = [...snapshot.screen].sort(
      (a, b) => num(a.props.DisplayOrder, 0) - num(b.props.DisplayOrder, 0),
    );
    screens.forEach((node, index) => {
      const el = this.ensure(node, seen);
      this.root.appendChild(el);
      Object.assign(el.style, {
        position: 'absolute', inset: '0', pointerEvents: 'none',
        display: bool(node.props.Enabled, true) ? 'block' : 'none',
        zIndex: String(1000 + num(node.props.DisplayOrder, 0) * 100 + index),
      });
      this.layoutChildren(node, el, viewport.width, viewport.height, seen);
    });
    for (const node of snapshot.world) {
      const el = this.ensure(node, seen);
      this.root.appendChild(el);
      const size = udim2(node.props.Size, [0, 200, 0, 50]);
      const width = Math.max(0, size[0] * viewport.width + size[1]);
      const height = Math.max(0, size[2] * viewport.height + size[3]);
      Object.assign(el.style, {
        position: 'absolute', pointerEvents: 'none',
        width: `${width}px`, height: `${height}px`,
        transform: 'translate(-50%,-50%)',
        zIndex: bool(node.props.AlwaysOnTop, false) ? '900' : '100',
        display: 'none', // updateProjection yang menampilkan
      });
      this.layoutChildren(node, el, width, height, seen);
    }
    for (const [id, record] of [...this.elements]) {
      if (!seen.has(id)) {
        record.el.remove();
        this.elements.delete(id);
        this.stats.removed++;
      }
    }
  }

  /** Posisikan Billboard/Surface dari kamera; sembunyikan yang di
   *  belakang kamera / melebihi MaxDistance / Enabled=false. */
  updateProjection(camera: THREE.PerspectiveCamera, viewport: HudViewport): void {
    this.viewport = viewport;
    for (const node of this.snapshot.world) {
      const record = this.elements.get(node.id);
      if (!record) continue;
      const el = record.el;
      const override = node.adorneeId
        ? this.worldOverrides.get(node.adorneeId) : undefined;
      if (
        !bool(node.props.Enabled, true) || !node.adorneePosition ||
        override?.destroyed || override?.inWorkspace === false ||
        (!override && node.adorneeInWorkspace === false)
      ) {
        el.style.display = 'none';
        continue;
      }
      const point = this.worldAnchor(node);
      const projected = projectWorldPoint(camera, point, viewport);
      const maxDistance = num(node.props.MaxDistance, 0);
      if (
        projected.behind ||
        (maxDistance > 0 && projected.distance > maxDistance)
      ) {
        el.style.display = 'none';
        continue;
      }
      el.style.display = 'block';
      el.style.left = `${projected.x}px`;
      el.style.top = `${projected.y}px`;
    }
  }

  /** Titik jangkar dunia: adornee + StudsOffset (Billboard) atau
   *  pusat muka Face (Surface, aproksimasi label sederhana). */
  private worldAnchor(node: GuiNode): [number, number, number] {
    const pos = node.adorneePosition ?? [0, 0, 0];
    if (node.className === 'BillboardGui') {
      const offset = typed(node.props.StudsOffset) ?? [0, 0, 0];
      return [pos[0] + (offset[0] ?? 0), pos[1] + (offset[1] ?? 0), pos[2] + (offset[2] ?? 0)];
    }
    const size = node.adorneeSize ?? [0, 0, 0];
    const rot = node.adorneeRotation ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    // Normal muka dalam ruang lokal -> dunia via kolom rotasi.
    const face = enumName(node.props.Face, 'Front');
    const local: Record<string, [number, number, number]> = {
      Right: [size[0] / 2, 0, 0], Left: [-size[0] / 2, 0, 0],
      Top: [0, size[1] / 2, 0], Bottom: [0, -size[1] / 2, 0],
      Back: [0, 0, size[2] / 2], Front: [0, 0, -size[2] / 2],
    };
    const [lx, ly, lz] = local[face] ?? local.Front ?? [0, 0, 0];
    const r = (i: number) => rot[i] ?? 0;
    return [
      pos[0] + r(0) * lx + r(1) * ly + r(2) * lz,
      pos[1] + r(3) * lx + r(4) * ly + r(5) * lz,
      pos[2] + r(6) * lx + r(7) * ly + r(8) * lz,
    ];
  }

  private ensure(node: GuiNode, seen: Set<string>): HTMLElement {
    seen.add(node.id);
    let record = this.elements.get(node.id);
    if (!record) {
      const el = document.createElement(
        BUTTONS.has(node.className) ? 'button' : 'div',
      );
      if (BUTTONS.has(node.className)) {
        (el as HTMLButtonElement).type = 'button';
        el.addEventListener('pointerdown', (event) => {
          event.stopPropagation();
        });
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          this.stats.clicks++;
          this.options.onButtonClick(node.id);
        });
      }
      this.stats.created++;
      record = { el, node };
      this.elements.set(node.id, record);
    }
    record.node = node;
    record.el.dataset.instanceId = node.id;
    record.el.dataset.className = node.className;
    record.el.dataset.name = node.name;
    return record.el;
  }

  private layoutChildren(
    parent: GuiNode,
    parentEl: HTMLElement,
    parentWidth: number,
    parentHeight: number,
    seen: Set<string>,
  ): void {
    const modifiers = parent.children.filter((c) => MODIFIERS.has(c.className));
    for (const modifier of modifiers) this.ensure(modifier, seen).remove();
    const padding = modifiers.find((c) => c.className === 'UIPadding');
    const pad = padding
      ? {
          top: this.udimPx(padding.props.PaddingTop, parentHeight),
          bottom: this.udimPx(padding.props.PaddingBottom, parentHeight),
          left: this.udimPx(padding.props.PaddingLeft, parentWidth),
          right: this.udimPx(padding.props.PaddingRight, parentWidth),
        }
      : { top: 0, bottom: 0, left: 0, right: 0 };
    const contentW = Math.max(0, parentWidth - pad.left - pad.right);
    const contentH = Math.max(0, parentHeight - pad.top - pad.bottom);
    const objects = parent.children.filter((c) => !MODIFIERS.has(c.className));
    const list = modifiers.find((c) => c.className === 'UIListLayout');
    const grid = modifiers.find((c) => c.className === 'UIGridLayout');
    const flow = list ?? grid;
    const sorted = flow
      ? [...objects].sort((a, b) => {
          const byName = enumName(flow.props.SortOrder, 'LayoutOrder') === 'Name';
          return byName
            ? a.name.localeCompare(b.name)
            : num(a.props.LayoutOrder, 0) - num(b.props.LayoutOrder, 0);
        })
      : objects;

    let cursorX = pad.left;
    let cursorY = pad.top;
    let rowHeight = 0;
    const boxes = new Map<string, ReturnType<typeof resolveGuiBox>>();
    if (list) {
      const horizontal = enumName(list.props.FillDirection, 'Vertical') === 'Horizontal';
      const gap = this.udimPx(list.props.Padding, horizontal ? contentW : contentH);
      const sizes = sorted.map((child) => {
        const size = udim2(child.props.Size, [0, 100, 0, 100]);
        return {
          w: Math.max(0, size[0] * contentW + size[1]),
          h: Math.max(0, size[2] * contentH + size[3]),
        };
      });
      const total = sizes.reduce(
        (sum, s) => sum + (horizontal ? s.w : s.h), 0,
      ) + gap * Math.max(0, sizes.length - 1);
      if (horizontal) {
        const align = enumName(list.props.HorizontalAlignment, 'Center');
        if (align === 'Center') cursorX += Math.max(0, (contentW - total) / 2);
        if (align === 'Right') cursorX += Math.max(0, contentW - total);
      } else {
        const align = enumName(list.props.VerticalAlignment, 'Top');
        if (align === 'Center') cursorY += Math.max(0, (contentH - total) / 2);
        if (align === 'Bottom') cursorY += Math.max(0, contentH - total);
      }
      sorted.forEach((child, i) => {
        const { w, h } = sizes[i] ?? { w: 0, h: 0 };
        let left = cursorX;
        let top = cursorY;
        if (horizontal) {
          const align = enumName(list.props.VerticalAlignment, 'Top');
          if (align === 'Center') top += (contentH - h) / 2;
          if (align === 'Bottom') top += contentH - h;
          cursorX += w + gap;
        } else {
          const align = enumName(list.props.HorizontalAlignment, 'Center');
          if (align === 'Center') left += (contentW - w) / 2;
          if (align === 'Right') left += contentW - w;
          cursorY += h + gap;
        }
        boxes.set(child.id, { left, top, width: w, height: h });
      });
    } else if (grid) {
      const cell = udim2(grid.props.CellSize, [0, 100, 0, 100]);
      const cellPad = udim2(grid.props.CellPadding, [0, 5, 0, 5]);
      const cellW = Math.max(1, cell[0] * contentW + cell[1]);
      const cellH = Math.max(1, cell[2] * contentH + cell[3]);
      const gapX = cellPad[0] * contentW + cellPad[1];
      const gapY = cellPad[2] * contentH + cellPad[3];
      const horizontal = enumName(grid.props.FillDirection, 'Horizontal') !== 'Vertical';
      const maxCells = num(grid.props.FillDirectionMaxCells, 0);
      const fit = horizontal
        ? Math.max(1, Math.floor((contentW + gapX) / (cellW + gapX)))
        : Math.max(1, Math.floor((contentH + gapY) / (cellH + gapY)));
      const perLine = maxCells > 0 ? Math.min(maxCells, fit) : fit;
      sorted.forEach((child, i) => {
        const line = Math.floor(i / perLine);
        const index = i % perLine;
        const left = pad.left + (horizontal ? index : line) * (cellW + gapX);
        const top = pad.top + (horizontal ? line : index) * (cellH + gapY);
        boxes.set(child.id, { left, top, width: cellW, height: cellH });
        rowHeight = Math.max(rowHeight, top + cellH);
      });
    }

    for (const child of sorted) {
      const el = this.ensure(child, seen);
      parentEl.appendChild(el);
      const box = boxes.get(child.id) ?? (() => {
        const resolved = resolveGuiBox(
          udim2(child.props.Position, [0, 0, 0, 0]),
          udim2(child.props.Size, [0, 100, 0, 100]),
          vec2(child.props.AnchorPoint),
          contentW,
          contentH,
        );
        return {
          ...resolved,
          left: resolved.left + pad.left,
          top: resolved.top + pad.top,
        };
      })();
      this.styleObject(child, el, box);
      this.layoutChildren(child, el, box.width, box.height, seen);
    }
  }

  private udimPx(value: GuiValue | undefined, parent: number): number {
    const [scale, offset] = udim(value);
    return scale * parent + offset;
  }

  private styleObject(
    node: GuiNode,
    el: HTMLElement,
    box: { left: number; top: number; width: number; height: number },
  ): void {
    const props = node.props;
    const visible = bool(props.Visible, true);
    const bgAlpha = 1 - THREE.MathUtils.clamp(
      num(props.BackgroundTransparency, 0), 0, 1,
    );
    const corner = node.children.find((c) => c.className === 'UICorner');
    const stroke = node.children.find((c) => c.className === 'UIStroke');
    const radius = corner
      ? Math.max(0, this.udimPx(
          corner.props.CornerRadius, Math.min(box.width, box.height),
        ))
      : 0;
    const borderSize = stroke
      ? num(stroke.props.Thickness, 1)
      : num(props.BorderSizePixel, 1);
    const borderColor = stroke
      ? colorCss(stroke.props.Color, 1 - num(stroke.props.Transparency, 0))
      : colorCss(props.BorderColor3);
    const interactive = BUTTONS.has(node.className) || bool(props.Active, false);
    Object.assign(el.style, {
      position: 'absolute',
      left: `${box.left}px`, top: `${box.top}px`,
      width: `${box.width}px`, height: `${box.height}px`,
      display: visible ? 'flex' : 'none',
      boxSizing: 'border-box',
      backgroundColor: colorCss(props.BackgroundColor3, bgAlpha),
      border: borderSize > 0 ? `${borderSize}px solid ${borderColor}` : 'none',
      borderRadius: `${radius}px`,
      zIndex: String(num(props.ZIndex, 1)),
      pointerEvents: interactive ? 'auto' : 'none',
      overflow: bool(props.ClipsDescendants, false) ||
        node.className === 'ScrollingFrame' ? 'hidden' : 'visible',
      transform: num(props.Rotation, 0) !== 0
        ? `rotate(${num(props.Rotation, 0)}deg)` : '',
      fontFamily: 'system-ui, sans-serif',
      margin: '0', padding: '0',
    });

    if (TEXT_CLASSES.has(node.className)) {
      const text = str(props.Text);
      // XSS: hanya textContent, markup Luau tidak pernah diparse.
      if (el.textContent !== text) el.textContent = text;
      const textAlpha = 1 - THREE.MathUtils.clamp(
        num(props.TextTransparency, 0), 0, 1,
      );
      let fontSize = num(props.TextSize, 14);
      if (bool(props.TextScaled, false)) {
        const byHeight = box.height * 0.62;
        const byWidth = text.length > 0
          ? (box.width * 0.92) / (text.length * 0.58) : byHeight;
        fontSize = Math.max(8, Math.min(byHeight, byWidth));
      }
      const xAlign = enumName(props.TextXAlignment, 'Center');
      const yAlign = enumName(props.TextYAlignment, 'Center');
      Object.assign(el.style, {
        color: colorCss(props.TextColor3, textAlpha),
        fontSize: `${fontSize}px`,
        fontWeight: enumName(props.Font, 'Legacy').includes('Bold') ? '700' : '400',
        justifyContent: xAlign === 'Left' ? 'flex-start'
          : xAlign === 'Right' ? 'flex-end' : 'center',
        alignItems: yAlign === 'Top' ? 'flex-start'
          : yAlign === 'Bottom' ? 'flex-end' : 'center',
        textAlign: xAlign.toLowerCase(),
        whiteSpace: bool(props.TextWrapped, false) ? 'normal' : 'nowrap',
        lineHeight: String(num(props.LineHeight, 1)),
      });
    }

    if (IMAGE_CLASSES.has(node.className)) {
      const image = str(props.Image);
      const localUrl = image ? this.options.assetUrl?.(image) ?? null : null;
      const scaleType = enumName(props.ScaleType, 'Stretch');
      if (localUrl) {
        if (el.textContent) el.textContent = '';
        Object.assign(el.style, {
          backgroundImage: `url("${localUrl}")`,
          backgroundSize: scaleType === 'Fit' ? 'contain'
            : scaleType === 'Crop' ? 'cover'
            : scaleType === 'Tile' ? 'auto' : '100% 100%',
          backgroundRepeat: scaleType === 'Tile' ? 'repeat' : 'no-repeat',
          backgroundPosition: 'center',
        });
        el.dataset.placeholder = '';
      } else {
        // Placeholder deterministik; aset cloud tidak di-fetch.
        const hue = placeholderHue(`${node.id}:${image}`);
        Object.assign(el.style, {
          backgroundImage:
            `repeating-linear-gradient(45deg,hsl(${hue} 45% 55%),` +
            `hsl(${hue} 45% 55%) 10px,hsl(${hue} 45% 42%) 10px,` +
            `hsl(${hue} 45% 42%) 20px)`,
          color: 'rgba(255,255,255,0.92)',
          fontSize: '11px',
          justifyContent: 'center', alignItems: 'center',
          textAlign: 'center', overflow: 'hidden',
          overflowWrap: 'anywhere',
        });
        const label = image ? `Image ${image}` : 'Image';
        if (el.textContent !== label) el.textContent = label;
        el.dataset.placeholder = '1';
      }
      el.style.opacity = String(1 - THREE.MathUtils.clamp(
        num(props.ImageTransparency, 0), 0, 1,
      ));
    }
  }

  /** Reset sesi: cabut semua elemen HUD (tidak ada orphan). */
  dispose(): void {
    this.root.remove();
    this.elements.clear();
    this.snapshot = { screen: [], world: [] };
    this.worldOverrides = new Map();
  }
}
