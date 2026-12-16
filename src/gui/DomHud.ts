import * as THREE from 'three';
import type {
  GuiNode, GuiSnapshot, GuiValue, GuiWorldOverride,
} from '../luau/DataModel';
import {
  rectsOverlap, resolveLabelLayout, type LabelBox, type PlacedLabel,
} from './layoutLabels';
import {
  OcclusionGridCache, billboardMetrics, distanceFade,
  faceNormalWorld, hasWorldContent, isBackface,
  selectAerialLabels, selectWorldLabels, surfaceMetrics,
  worldContentText, worldVisualIdentity,
  type LabelMetrics, type OcclusionGrid,
} from './worldLabels';
import type { Collider } from '../character/aabb';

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
  // T11: modifier visual, bukan kotak layout sendiri.
  'UIGradient', 'UIScale',
  // V9: constraint layout/teks.
  'UIAspectRatioConstraint', 'UISizeConstraint', 'UITextSizeConstraint',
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

function typedKind(value: GuiValue | undefined): string | null {
  if (value && typeof value === 'object' && '__t' in value) {
    return (value as { __t: string }).__t;
  }
  return null;
}

/** Alpha NumberSequence ter-encode [time,value,env,...] di waktu t
 *  (interpolasi linear antar keypoint; 1 = transparan penuh). */
function sequenceAlpha(value: GuiValue | undefined, t: number): number {
  const v = typed(value);
  if (!v || typedKind(value) !== 'NumberSequence' || v.length < 3) {
    return 1;
  }
  const points: Array<[number, number]> = [];
  for (let i = 0; i + 2 < v.length + 1 && i + 1 < v.length; i += 3) {
    points.push([v[i] ?? 0, v[i + 1] ?? 0]);
  }
  if (points.length === 0) return 1;
  const first = points[0] as [number, number];
  const last = points[points.length - 1] as [number, number];
  let transparency = last[1];
  if (t <= first[0]) {
    transparency = first[1];
  } else {
    for (let i = 1; i < points.length; i++) {
      const [t1, v1] = points[i] as [number, number];
      if (t <= t1) {
        const [t0, v0] = points[i - 1] as [number, number];
        const span = t1 - t0;
        transparency = span > 0 ? v0 + ((v1 - v0) * (t - t0)) / span : v1;
        break;
      }
    }
  }
  return 1 - THREE.MathUtils.clamp(transparency, 0, 1);
}

/**
 * CSS linear-gradient dari UIGradient (T11). Color ter-encode
 * ColorSequence [time,r,g,b,...] atau Color3 polos; Transparency
 * NumberSequence jadi alpha per stop. Rotasi Roblox 0 = kiri->kanan,
 * 90 = atas->bawah; CSS 0deg = ke atas, jadi sudut CSS = rotasi+90.
 */
export function gradientCss(gradient: GuiNode): string | null {
  if (!bool(gradient.props.Enabled, true)) return null;
  const color = gradient.props.Color;
  const v = typed(color);
  if (!v) return null;
  const c = (x: number) => Math.round(THREE.MathUtils.clamp(x, 0, 1) * 255);
  const stops: string[] = [];
  if (typedKind(color) === 'ColorSequence') {
    for (let i = 0; i + 3 < v.length + 1 && i + 3 <= v.length - 1; i += 4) {
      const t = THREE.MathUtils.clamp(v[i] ?? 0, 0, 1);
      const alpha = sequenceAlpha(gradient.props.Transparency, t);
      stops.push(
        `rgba(${c(v[i + 1] ?? 0)},${c(v[i + 2] ?? 0)},${c(v[i + 3] ?? 0)},${alpha}) ${Math.round(t * 100)}%`,
      );
    }
  } else if (v.length >= 3) {
    const alpha = sequenceAlpha(gradient.props.Transparency, 0);
    stops.push(`rgba(${c(v[0] ?? 0)},${c(v[1] ?? 0)},${c(v[2] ?? 0)},${alpha}) 0%`);
    stops.push(`rgba(${c(v[0] ?? 0)},${c(v[1] ?? 0)},${c(v[2] ?? 0)},${alpha}) 100%`);
  }
  if (stops.length === 0) return null;
  const angle = num(gradient.props.Rotation, 0) + 90;
  return `linear-gradient(${angle}deg, ${stops.join(', ')})`;
}

/** Font Roblox -> stack CSS lokal (tanpa fetch font cloud). */
export function fontFamilyCss(font: string): string {
  if (font === 'FredokaOne' || font === 'Nunito') {
    return "'Fredoka One', 'Baloo 2', ui-rounded, 'Comic Sans MS', system-ui, sans-serif";
  }
  if (font === 'Code') return 'ui-monospace, monospace';
  if (font.startsWith('Gotham') || font === 'Montserrat') {
    return "Montserrat, 'Segoe UI', system-ui, sans-serif";
  }
  if (font === 'Cartoon') {
    return "'Comic Sans MS', ui-rounded, system-ui, sans-serif";
  }
  return 'system-ui, sans-serif';
}

/** Bobot font Roblox -> CSS (V9): FredokaOne/GothamBold dsb adalah
 *  font display tebal; tanpa mapping ini judul Desa tampil tipis
 *  karena stack lokal jatuh ke system-ui reguler. */
export function fontWeightCss(font: string): string {
  if (font === 'FredokaOne' || font === 'LuckiestGuy' ||
      font === 'Bangers' || font === 'Creepster') return '700';
  if (font.includes('Black')) return '900';
  if (font.includes('Bold')) return '700';
  if (font.includes('SemiBold') || font.includes('Semibold')) return '600';
  if (font.includes('Medium')) return '500';
  if (font.includes('Light')) return '300';
  return '400';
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

export interface RichTextSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  size?: number;
}

/**
 * Parser RichText Roblox subset aman (V9): <b> <i> <u> <s>
 * <font color="#rrggbb" size="n"> <br/>. Tag lain dibuang,
 * teks selalu masuk DOM lewat textContent span — tidak pernah
 * innerHTML, jadi markup script game tidak bisa menyuntik HTML.
 */
export function parseRichText(input: string): RichTextSpan[] {
  const spans: RichTextSpan[] = [];
  const stack: Array<Omit<RichTextSpan, 'text'>> = [{}];
  const token = /<(\/?)(b|i|u|s|font|br)\b([^>]*)>|([^<]+)|</gi;
  let match: RegExpExecArray | null;
  const decode = (text: string): string => text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
  while ((match = token.exec(input)) !== null) {
    const [, closing, tagRaw, attrs, text] = match;
    if (text !== undefined) {
      const decoded = decode(text);
      if (decoded) {
        spans.push({ ...stack[stack.length - 1], text: decoded });
      }
      continue;
    }
    if (!tagRaw) {
      spans.push({ ...stack[stack.length - 1], text: '<' });
      continue;
    }
    const tag = tagRaw.toLowerCase();
    if (tag === 'br') {
      spans.push({ ...stack[stack.length - 1], text: '\n' });
      continue;
    }
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const next = { ...stack[stack.length - 1] };
    if (tag === 'b') next.bold = true;
    if (tag === 'i') next.italic = true;
    if (tag === 'u') next.underline = true;
    if (tag === 's') next.strike = true;
    if (tag === 'font') {
      const color = /color\s*=\s*"?(#[0-9a-fA-F]{3,8})/.exec(attrs ?? '');
      if (color?.[1]) next.color = color[1];
      const size = /size\s*=\s*"?(\d+(?:\.\d+)?)/.exec(attrs ?? '');
      if (size) next.size = Number(size[1]);
    }
    stack.push(next);
  }
  return spans;
}

interface ElementRecord {
  el: HTMLElement;
  node: GuiNode;
}

/** Satu teks ScreenGui yang terlihat logis (proof HUD): identitas
 *  ScreenGui + path membedakan label duplikat antar-HUD. Rect
 *  ter-render hanya bila layout DOM nyata tersedia (null di tes). */
export interface VisibleScreenText {
  id: string;
  screenGuiId: string;
  screenGuiName: string;
  instancePath: string;
  className: string;
  name: string;
  text: string;
  renderedWidth: number | null;
  renderedHeight: number | null;
  viewportIntersecting: boolean | null;
}

export interface VisibleScreenTexts {
  texts: VisibleScreenText[];
  total: number;
  truncated: boolean;
}

export class DomHud {
  readonly root: HTMLElement;
  private readonly elements = new Map<string, ElementRecord>();
  private snapshot: GuiSnapshot = { screen: [], world: [] };
  private worldOverrides: ReadonlyMap<string, GuiWorldOverride> = new Map();
  private viewport: HudViewport = { width: 0, height: 0 };
  /** Ukuran final (ter-clamp) terakhir label dunia di-layout;
   *  viewport berubah tanpa snapshot baru -> layout anak diulangi
   *  dengan lebar final, bukan lebar asli sebelum clamp. */
  private readonly worldLayoutSize = new Map<
    string, { width: number; height: number }
  >();
  /** Grid occlusion V8 dengan revisi geometri: collider yang
   *  bergerak di-upsert inkremental (Dot PR#46 P2-02). */
  private readonly occlusionCache = new OcclusionGridCache();
  /** Statistik reconcile untuk panel/tes. */
  readonly stats = { updates: 0, created: 0, removed: 0, clicks: 0 };
  /** MCP capture contract: label dunia bisa dimatikan per shot
   *  tanpa mengubah snapshot/bundle; overlap report memakai
   *  rect final frame terakhir. */
  private screenVisible = true;
  private worldLabelsVisible = true;
  private labelSubtree: ReadonlySet<string> | undefined;
  private labelGuiAncestors: ReadonlySet<string> | undefined;
  private lastPlacedLabels: PlacedLabel[] = [];
  private lastWorldTotal = 0;
  /** Overlay nama aerial (ADR-0046): chip DOM terpisah dari
   *  label dunia authored; entries dari snapshot world walau
   *  renderer 3D yang menggambar sign-nya. */
  private aerialEnabled = false;
  private aerialEntries: GuiNode[] = [];
  private aerialOverrides: ReadonlyMap<string, GuiWorldOverride> =
    new Map();
  private readonly aerialElements = new Map<string, HTMLElement>();
  private lastAerialLabels: Array<{
    id: string; text: string; x: number; y: number;
  }> = [];
  private lastAerialTotal = 0;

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
   * Teks ScreenGui terlihat logis: ScreenGui Enabled + semua
   * ancestor GuiObject Visible (dan screen layer tidak dimatikan
   * capture). Urutan snapshot deterministik. `screenGuiName`
   * membatasi scope; cap tidak pernah diam-diam: total +
   * truncated selalu dilaporkan (Astra P0-D).
   */
  visibleScreenTexts(options: {
    screenGuiName?: string;
    limit?: number;
  } = {}): VisibleScreenTexts {
    const limit = Math.max(0, Math.floor(options.limit ?? 100));
    const all: VisibleScreenText[] = [];
    if (this.screenVisible) {
      const rootRect = typeof this.root.getBoundingClientRect === 'function'
        ? this.root.getBoundingClientRect() : null;
      const walk = (
        node: GuiNode, screen: GuiNode, path: string, visible: boolean,
      ): void => {
        const nodeVisible = visible &&
          (node === screen
            ? bool(node.props.Enabled, true)
            : bool(node.props.Visible, true));
        if (nodeVisible && TEXT_CLASSES.has(node.className)) {
          const text = str(node.props.Text);
          if (text !== '') {
            const el = this.elements.get(node.id)?.el;
            const rect = el && typeof el.getBoundingClientRect === 'function'
              ? el.getBoundingClientRect() : null;
            const hasRect = !!rect && !!rootRect && rootRect.width > 0 &&
              (rect.width > 0 || rect.height > 0);
            all.push({
              id: node.id,
              screenGuiId: screen.id,
              screenGuiName: screen.name,
              instancePath: path,
              className: node.className,
              name: node.name,
              text,
              renderedWidth: hasRect ? rect.width : null,
              renderedHeight: hasRect ? rect.height : null,
              viewportIntersecting: hasRect
                ? rect.right > rootRect.left && rect.left < rootRect.right &&
                  rect.bottom > rootRect.top && rect.top < rootRect.bottom
                : null,
            });
          }
        }
        for (const child of node.children) {
          walk(child, screen, `${path}.${child.name}`, nodeVisible);
        }
      };
      for (const screen of this.snapshot.screen) {
        if (options.screenGuiName !== undefined &&
            screen.name !== options.screenGuiName) continue;
        walk(screen, screen, screen.name, true);
      }
    }
    return {
      texts: all.slice(0, limit),
      total: all.length,
      truncated: all.length > limit,
    };
  }

  setScreenVisible(visible: boolean): void {
    this.screenVisible = visible;
    for (const node of this.snapshot.screen) {
      const el = this.elements.get(node.id)?.el;
      if (el) el.style.display = visible && bool(node.props.Enabled, true) ? 'block' : 'none';
    }
  }

  setWorldLabelsVisible(
    visible: boolean, subtree?: ReadonlySet<string>,
    guiAncestors?: ReadonlySet<string>,
  ): void {
    this.worldLabelsVisible = visible;
    this.labelSubtree = subtree;
    this.labelGuiAncestors = guiAncestors;
    if (!visible) {
      for (const node of this.snapshot.world) {
        const el = this.elements.get(node.id)?.el;
        if (el) el.style.display = 'none';
      }
      this.lastPlacedLabels = [];
      this.root.dataset.worldLabelsVisible = '0';
    }
  }

  /** Overlap screen-space label dunia final (diagnostik MCP):
   *  pasangan rect yang masih bertabrakan sesudah anti-overlap
   *  V7/V8, bukan tebakan dari posisi dunia. */
  overlapReport(): {
    visible: number; total: number; moved: number;
    overlaps: Array<{ a: string; b: string }>;
    labels: PlacedLabel[];
  } {
    const overlaps: Array<{ a: string; b: string }> = [];
    for (let i = 0; i < this.lastPlacedLabels.length; i++) {
      for (let j = i + 1; j < this.lastPlacedLabels.length; j++) {
        const a = this.lastPlacedLabels[i]!;
        const b = this.lastPlacedLabels[j]!;
        if (rectsOverlap(a, b)) overlaps.push({ a: a.id, b: b.id });
      }
    }
    return {
      visible: this.lastPlacedLabels.length,
      total: this.lastWorldTotal,
      moved: this.lastPlacedLabels.filter((l) => l.moved).length,
      overlaps,
      labels: this.lastPlacedLabels.map((l) => ({ ...l })),
    };
  }

  setAerialLabelsEnabled(enabled: boolean): void {
    this.aerialEnabled = enabled;
    if (!enabled) {
      for (const el of this.aerialElements.values()) {
        el.style.display = 'none';
      }
      this.lastAerialLabels = [];
      this.root.dataset.aerialLabelsVisible = '0';
    }
  }

  setAerialEntries(
    nodes: readonly GuiNode[],
    overrides: ReadonlyMap<string, GuiWorldOverride> = new Map(),
  ): void {
    this.aerialEntries = [...nodes];
    this.aerialOverrides = overrides;
  }

  aerialReport(): {
    enabled: boolean; total: number; visible: number;
    labels: Array<{ id: string; text: string; x: number; y: number }>;
  } {
    return {
      enabled: this.aerialEnabled,
      total: this.lastAerialTotal,
      visible: this.lastAerialLabels.length,
      labels: this.lastAerialLabels.map((l) => ({ ...l })),
    };
  }

  /**
   * Chip nama aerial (ADR-0046): proyeksi anchor adornee tiap
   * sign dunia, bypass MaxDistance/backface/occlusion, seleksi
   * deterministik selectAerialLabels. Teks selalu textContent.
   */
  updateAerial(
    camera: THREE.PerspectiveCamera,
    viewport: HudViewport,
  ): void {
    this.lastAerialTotal = this.aerialEntries.length;
    if (!this.aerialEnabled) {
      this.lastAerialLabels = [];
      this.root.dataset.aerialLabelsVisible = '0';
      this.root.dataset.aerialLabelsTotal = String(this.lastAerialTotal);
      return;
    }
    const candidates = [];
    for (const node of this.aerialEntries) {
      if (!bool(node.props.Enabled, true)) continue;
      const override = node.adorneeId
        ? this.aerialOverrides.get(node.adorneeId) : undefined;
      if (override?.destroyed || override?.inWorkspace === false ||
          (!override && node.adorneeInWorkspace === false)) continue;
      const position = override?.position ?? node.adorneePosition;
      if (!position) continue;
      const text = worldContentText(node)
        .split('\n').map((line) => line.trim())
        .find((line) => line !== '') ?? node.name;
      if (!text.trim()) continue;
      const projected = projectWorldPoint(camera, position, viewport);
      if (projected.behind) continue;
      candidates.push({
        id: node.id, text: text.trim(),
        x: projected.x, y: projected.y,
      });
    }
    const selected = selectAerialLabels(candidates, viewport);
    this.lastAerialLabels = selected;
    const selectedIds = new Set(selected.map((l) => l.id));
    for (const [id, el] of this.aerialElements) {
      if (!selectedIds.has(id)) el.style.display = 'none';
    }
    for (const label of selected) {
      let el = this.aerialElements.get(label.id);
      if (!el) {
        el = document.createElement('div');
        el.dataset.aerialLabel = label.id;
        Object.assign(el.style, {
          position: 'absolute', pointerEvents: 'none',
          transform: 'translate(-50%,-100%)', zIndex: '950',
          background: 'rgba(10,18,28,0.82)', color: '#fff',
          font: '600 12px sans-serif', padding: '2px 7px',
          borderRadius: '4px', whiteSpace: 'nowrap',
        });
        this.aerialElements.set(label.id, el);
        this.root.appendChild(el);
      }
      el.textContent = label.text;
      el.style.display = 'block';
      el.style.left = `${label.x}px`;
      el.style.top = `${label.y}px`;
    }
    this.root.dataset.aerialLabelsVisible = String(selected.length);
    this.root.dataset.aerialLabelsTotal = String(this.lastAerialTotal);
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
        display: this.screenVisible && bool(node.props.Enabled, true) ? 'block' : 'none',
        zIndex: String(1000 + num(node.props.DisplayOrder, 0) * 100 + index),
      });
      this.layoutChildren(node, el, viewport.width, viewport.height, seen);
    });
    for (const node of snapshot.world) {
      const el = this.ensure(node, seen);
      this.root.appendChild(el);
      // Layout anak langsung dengan lebar final ter-clamp viewport
      // (mobile 390: billboard 600 -> anak 100% = 374, bukan 600
      // yang terpotong). updateProjection mengulangi bila viewport
      // berubah tanpa snapshot baru.
      const { width, height } = this.worldLabelSize(node, viewport);
      Object.assign(el.style, {
        position: 'absolute', pointerEvents: 'none',
        width: `${width}px`, height: `${height}px`,
        transform: 'translate(-50%,-50%)',
        zIndex: bool(node.props.AlwaysOnTop, false) ? '900' : '100',
        display: 'none', // updateProjection yang menampilkan
      });
      this.worldLayoutSize.set(node.id, { width, height });
      this.layoutChildren(node, el, width, height, seen);
    }
    for (const [id, record] of [...this.elements]) {
      if (!seen.has(id)) {
        record.el.remove();
        this.elements.delete(id);
        this.worldLayoutSize.delete(id);
        this.stats.removed++;
      }
    }
  }

  /**
   * Rect elemen HUD layar yang terlihat (teks/tombol/gambar daun)
   * untuk obstacle anti-overlap label dunia + prompt (V7).
   * Diukur dari DOM nyata; tanpa layout (tes fake DOM) = kosong.
   */
  screenRects(): Array<Omit<LabelBox, 'id'>> {
    if (!this.screenVisible) return [];
    const rootRect = typeof this.root.getBoundingClientRect === 'function'
      ? this.root.getBoundingClientRect() : null;
    if (!rootRect || rootRect.width === 0) return [];
    // HANYA turunan ScreenGui. Anak BillboardGui/SurfaceGui ikut
    // terhitung = posisi label frame sebelumnya jadi obstacle
    // dirinya sendiri: label digeser menjauhi dirinya, frame
    // berikutnya obstacle pindah dan label balik — berkedip
    // walau kamera diam (Dot PR#34 P1).
    const screenIds = new Set<string>();
    const collect = (node: GuiNode): void => {
      screenIds.add(node.id);
      for (const child of node.children) collect(child);
    };
    for (const node of this.snapshot.screen) collect(node);
    const rects: Array<Omit<LabelBox, 'id'>> = [];
    for (const { el, node } of this.elements.values()) {
      if (!screenIds.has(node.id)) continue;
      if (!TEXT_CLASSES.has(node.className) &&
          !IMAGE_CLASSES.has(node.className)) continue;
      if (typeof el.getBoundingClientRect !== 'function') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      // Elemen tersembunyi (display none) rect-nya 0, sudah terfilter.
      rects.push({
        left: r.left - rootRect.left, top: r.top - rootRect.top,
        width: r.width, height: r.height,
      });
    }
    return rects;
  }

  /** Ruang layout label dunia (V8): billboard Size scale=stud
   *  di-layout 50px/stud + offset piksel; surface CanvasSize
   *  atau muka stud x PixelsPerStud. Lebar ter-cap viewport-16px
   *  (mobile) supaya anak di-layout terhadap lebar final yang
   *  sama; skala tampil diterapkan terpisah via CSS transform. */
  private worldLayoutMetrics(
    node: GuiNode,
    viewport: HudViewport,
    distance: number,
    fovDeg: number,
  ): LabelMetrics & { width: number; height: number } {
    let metrics: LabelMetrics;
    if (node.className === 'SurfaceGui') {
      const size = node.adorneeSize ?? [0, 0, 0];
      const face = enumName(node.props.Face, 'Front');
      const faceStuds: [number, number] =
        face === 'Right' || face === 'Left'
          ? [size[2], size[1]]
          : face === 'Top' || face === 'Bottom'
            ? [size[0], size[2]]
            : [size[0], size[1]];
      const canvas = typed(node.props.CanvasSize);
      metrics = surfaceMetrics(
        faceStuds,
        canvas && canvas.length >= 2
          ? [canvas[0] ?? 0, canvas[1] ?? 0] : null,
        num(node.props.PixelsPerStud, 50),
        distance, viewport.height, fovDeg,
      );
    } else {
      metrics = billboardMetrics(
        udim2(node.props.Size, [0, 200, 0, 50]),
        distance, viewport.height, fovDeg,
      );
    }
    const width = Math.min(
      metrics.layoutWidth, Math.max(0, viewport.width - 16),
    );
    const height = Math.min(
      metrics.layoutHeight, Math.max(0, viewport.height - 16),
    );
    return {
      ...metrics,
      width,
      height,
      // Clamp layout (mobile) tidak mengubah ukuran fisik
      // tampil: skala per sumbu menyerap selisih clamp
      // (Dot PR#46 P2-01).
      scaleX: width > 0 ? metrics.displayWidth / width : metrics.scaleX,
      scaleY: height > 0
        ? metrics.displayHeight / height : metrics.scaleY,
    };
  }

  private worldLabelSize(
    node: GuiNode,
    viewport: HudViewport,
  ): { width: number; height: number } {
    const { width, height } = this.worldLayoutMetrics(
      node, viewport, 25, 60,
    );
    return { width, height };
  }

  /** Posisikan Billboard/Surface dari kamera (V8 paritas):
   *  skala perspektif + atenuasi offset, fade MaxDistance,
   *  occlusion AABB untuk non-AlwaysOnTop, backface SurfaceGui,
   *  skip label kosong/duplikat, cap label terdekat; z-layer
   *  dunia (100/900) selalu di bawah ScreenGui (1000+).
   *  V7: kotak label di-clamp ke viewport + anti-overlap antar
   *  label dan terhadap `obstacles`. Return rect final. */
  updateProjection(
    camera: THREE.PerspectiveCamera,
    viewport: HudViewport,
    obstacles: readonly Omit<LabelBox, 'id'>[] = [],
    colliders: readonly Collider[] = [],
  ): PlacedLabel[] {
    this.viewport = viewport;
    this.lastWorldTotal = this.snapshot.world.length;
    if (!this.worldLabelsVisible) {
      for (const node of this.snapshot.world) {
        const el = this.elements.get(node.id)?.el;
        if (el) el.style.display = 'none';
      }
      this.lastPlacedLabels = [];
      this.root.dataset.worldLabelsVisible = '0';
      this.root.dataset.worldLabelsTotal = String(this.lastWorldTotal);
      return [];
    }
    const cameraPos: [number, number, number] = [
      camera.position.x, camera.position.y, camera.position.z,
    ];
    interface Candidate {
      id: string;
      distance: number;
      alwaysOnTop: boolean;
      dedupeKey: string;
      node: GuiNode;
      el: HTMLElement;
      x: number;
      y: number;
      fade: number;
      metrics: LabelMetrics & { width: number; height: number };
    }
    const candidates: Candidate[] = [];
    // Grid occlusion di-resolve LAZY + SEKALI per projection
    // (Dot PR#46 loop2 P2-01): cache.get() memindai semua
    // collider untuk revisi geometri, jadi memanggilnya di
    // dalam loop kandidat = 8.870 collider x 160 label
    // pemindaian per frame. Kandidat pertama yang benar-benar
    // butuh occlusion membayar pemindaian itu; frame tanpa
    // kandidat non-AlwaysOnTop tidak membayar sama sekali.
    let occlusion: OcclusionGrid | null = null;
    const occlusionGrid = (): OcclusionGrid =>
      occlusion ??= this.occlusionCache.get(colliders);
    for (const node of this.snapshot.world) {
      const record = this.elements.get(node.id);
      if (!record) continue;
      const el = record.el;
      const hide = () => { el.style.display = 'none'; };
      const override = node.adorneeId
        ? this.worldOverrides.get(node.adorneeId) : undefined;
      if (
        // Sebelum ranking/cap V8. Label runtime juga bisa menempel
        // lewat Adornee pada part milik target.
        (this.labelSubtree && !this.labelSubtree.has(node.id) &&
          !this.labelGuiAncestors?.has(node.id) &&
          !(node.adorneeId && this.labelSubtree.has(node.adorneeId))) ||
        !bool(node.props.Enabled, true) || !node.adorneePosition ||
        override?.destroyed || override?.inWorkspace === false ||
        (!override && node.adorneeInWorkspace === false) ||
        !hasWorldContent(node)
      ) {
        hide();
        continue;
      }
      const point = this.worldAnchor(node);
      const projected = projectWorldPoint(camera, point, viewport);
      const alwaysOnTop = bool(node.props.AlwaysOnTop, false);
      const fade = distanceFade(
        projected.distance, num(node.props.MaxDistance, 0), alwaysOnTop,
      );
      if (projected.behind || fade <= 0) {
        hide();
        continue;
      }
      if (node.className === 'SurfaceGui') {
        const normal = faceNormalWorld(
          enumName(node.props.Face, 'Front'),
          node.adorneeRotation ?? [1, 0, 0, 0, 1, 0, 0, 0, 1],
        );
        if (isBackface(normal, point, cameraPos)) {
          hide();
          continue;
        }
      }
      if (
        !alwaysOnTop && colliders.length > 0 &&
        occlusionGrid().isOccluded(
          cameraPos, point,
          // Adornee + ancestor sendiri (beton gerbang Banten)
          // tidak meng-occlude labelnya (ADR-0046).
          new Set([
            node.id,
            ...(node.adorneeId ? [node.adorneeId] : []),
            ...(node.adorneeAncestorIds ?? []),
          ]),
        )
      ) {
        hide();
        continue;
      }
      const metrics = this.worldLayoutMetrics(
        node, viewport, projected.distance, camera.fov,
      );
      // Terlalu kecil untuk dibaca = dinding teks jauh; penanda
      // AlwaysOnTop tetap tampil (quest marker).
      if (!alwaysOnTop && metrics.displayWidth < 24) {
        hide();
        continue;
      }
      candidates.push({
        id: node.id,
        distance: projected.distance,
        alwaysOnTop,
        // Identitas visual penuh (root kelas+props + subtree)
        // + jangkar persis (tanpa pembulatan) + dimensi
        // tampil/layout efektif: label anak-identik tapi
        // Size/CanvasSize/muka adornee beda tidak bertabrakan
        // (Dot PR#46 P2-04 + loop2 P2-02).
        dedupeKey: `${worldVisualIdentity(node)}|${point.join(',')}` +
          `|${metrics.displayWidth}x${metrics.displayHeight}` +
          `|${metrics.layoutWidth}x${metrics.layoutHeight}`,
        node, el, x: projected.x, y: projected.y, fade, metrics,
      });
    }
    const selected = selectWorldLabels(candidates);
    const selectedIds = new Set(selected.map((c) => c.id));
    for (const candidate of candidates) {
      if (!selectedIds.has(candidate.id)) {
        candidate.el.style.display = 'none';
      }
    }
    const wanted: LabelBox[] = [];
    for (const candidate of selected) {
      const { node, el, metrics } = candidate;
      el.style.width = `${metrics.width}px`;
      el.style.height = `${metrics.height}px`;
      // Viewport berubah (resize/rotasi) tanpa snapshot baru:
      // layout anak diulangi dengan lebar final supaya isi
      // billboard tidak terpotong / tidak basi (Dot PR#34 P2).
      const laidOut = this.worldLayoutSize.get(node.id);
      if (!laidOut || laidOut.width !== metrics.width ||
          laidOut.height !== metrics.height) {
        this.worldLayoutSize.set(node.id, {
          width: metrics.width, height: metrics.height,
        });
        this.layoutChildren(
          node, el, metrics.width, metrics.height, new Set(),
        );
      }
      const displayWidth = metrics.width * metrics.scaleX;
      const displayHeight = metrics.height * metrics.scaleY;
      wanted.push({
        id: node.id,
        left: candidate.x - displayWidth / 2,
        top: candidate.y - displayHeight / 2,
        width: displayWidth,
        height: displayHeight,
        // AlwaysOnTop lebih penting: digeser belakangan.
        priority: candidate.alwaysOnTop ? 10 : 20,
      });
      el.style.opacity = String(candidate.fade);
      el.style.transform =
        `translate(-50%,-50%) scale(${metrics.scaleX},${metrics.scaleY})`;
      el.dataset.labelScale = metrics.scaleX.toFixed(3);
      el.dataset.labelDistance = candidate.distance.toFixed(1);
    }
    this.root.dataset.worldLabelsVisible = String(selected.length);
    this.root.dataset.worldLabelsTotal = String(this.snapshot.world.length);
    const placed = resolveLabelLayout(wanted, viewport, obstacles);
    this.lastPlacedLabels = placed;
    for (const box of placed) {
      const el = this.elements.get(box.id)?.el;
      if (!el) continue;
      el.style.display = 'block';
      el.style.left = `${box.left + box.width / 2}px`;
      el.style.top = `${box.top + box.height / 2}px`;
      el.dataset.labelMoved = box.moved ? '1' : '';
    }
    return placed;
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


  /** Ukuran konten anak untuk AutomaticSize (V9): extent anak
   *  GuiObject (list/grid/posisi absolut) atau estimasi teks. */
  private contentSize(
    node: GuiNode,
    parentWidth: number,
    parentHeight: number,
  ): { width: number; height: number } {
    const objects = node.children.filter((c) => !MODIFIERS.has(c.className));
    if (objects.length === 0) {
      if (TEXT_CLASSES.has(node.className)) {
        const text = str(node.props.Text);
        const fontSize = num(node.props.TextSize, 8);
        const lines = text.split('\n');
        const longest = Math.max(0, ...lines.map((l) => l.length));
        return {
          width: Math.ceil(longest * fontSize * 0.58),
          height: Math.ceil(lines.length * fontSize *
            num(node.props.LineHeight, 1) * 1.2),
        };
      }
      return { width: 0, height: 0 };
    }
    const list = node.children.find((c) => c.className === 'UIListLayout');
    const grid = node.children.find((c) => c.className === 'UIGridLayout');
    const sizes = objects.map((child) => {
      const size = udim2(child.props.Size, [0, 100, 0, 100]);
      let w = Math.max(0, size[0] * parentWidth + size[1]);
      let h = Math.max(0, size[2] * parentHeight + size[3]);
      const auto = enumName(child.props.AutomaticSize, 'None');
      if (auto !== 'None') {
        const content = this.contentSize(child, parentWidth, parentHeight);
        if (auto === 'X' || auto === 'XY') w = content.width;
        if (auto === 'Y' || auto === 'XY') h = content.height;
      }
      const pos = udim2(child.props.Position, [0, 0, 0, 0]);
      return {
        w, h,
        left: pos[0] * parentWidth + pos[1],
        top: pos[2] * parentHeight + pos[3],
      };
    });
    if (list) {
      const horizontal =
        enumName(list.props.FillDirection, 'Vertical') === 'Horizontal';
      const gap = this.udimPx(
        list.props.Padding, horizontal ? parentWidth : parentHeight,
      );
      const main = sizes.reduce(
        (sum, item) => sum + (horizontal ? item.w : item.h), 0,
      ) + gap * Math.max(0, sizes.length - 1);
      const cross = Math.max(
        0, ...sizes.map((item) => horizontal ? item.h : item.w),
      );
      return horizontal
        ? { width: main, height: cross }
        : { width: cross, height: main };
    }
    if (grid) {
      const cell = udim2(grid.props.CellSize, [0, 100, 0, 100]);
      const cellPad = udim2(grid.props.CellPadding, [0, 5, 0, 5]);
      const cellW = Math.max(1, cell[0] * parentWidth + cell[1]);
      const cellH = Math.max(1, cell[2] * parentHeight + cell[3]);
      const gapX = cellPad[0] * parentWidth + cellPad[1];
      const gapY = cellPad[2] * parentHeight + cellPad[3];
      const horizontal =
        enumName(grid.props.FillDirection, 'Horizontal') !== 'Vertical';
      const maxCells = num(grid.props.FillDirectionMaxCells, 0);
      const perLine = maxCells > 0 ? maxCells : Math.max(1, objects.length);
      const lines = Math.ceil(objects.length / perLine);
      const cols = horizontal ? Math.min(perLine, objects.length) : lines;
      const rows = horizontal ? lines : Math.min(perLine, objects.length);
      return {
        width: cols * cellW + Math.max(0, cols - 1) * gapX,
        height: rows * cellH + Math.max(0, rows - 1) * gapY,
      };
    }
    return {
      width: Math.max(0, ...sizes.map((item) => item.left + item.w)),
      height: Math.max(0, ...sizes.map((item) => item.top + item.h)),
    };
  }

  /** Terapkan AutomaticSize + UISizeConstraint +
   *  UIAspectRatioConstraint ke kotak ter-resolve (V9). */
  private applySizeModifiers(
    node: GuiNode,
    box: { left: number; top: number; width: number; height: number },
    parentWidth: number,
    parentHeight: number,
  ): { left: number; top: number; width: number; height: number } {
    let { width, height } = box;
    const auto = enumName(node.props.AutomaticSize, 'None');
    if (auto !== 'None') {
      const content = this.contentSize(node, parentWidth, parentHeight);
      if (auto === 'X' || auto === 'XY') width = content.width;
      if (auto === 'Y' || auto === 'XY') height = content.height;
    }
    const sizeConstraint = node.children.find(
      (c) => c.className === 'UISizeConstraint',
    );
    if (sizeConstraint) {
      const max = vec2(sizeConstraint.props.MaxSize);
      const min = vec2(sizeConstraint.props.MinSize);
      if (max[0] > 0) width = Math.min(width, max[0]);
      if (max[1] > 0) height = Math.min(height, max[1]);
      width = Math.max(width, min[0]);
      height = Math.max(height, min[1]);
    }
    const aspect = node.children.find(
      (c) => c.className === 'UIAspectRatioConstraint',
    );
    if (aspect) {
      const ratio = num(aspect.props.AspectRatio, 1);
      if (ratio > 0 && width > 0 && height > 0) {
        const dominant = enumName(aspect.props.DominantAxis, 'Width');
        if (dominant === 'Height') {
          width = Math.min(width, height * ratio);
          height = width / ratio;
        } else {
          height = Math.min(height, width / ratio);
          width = height * ratio;
        }
      }
    }
    const anchor = vec2(node.props.AnchorPoint);
    return {
      left: box.left + anchor[0] * (box.width - width),
      top: box.top + anchor[1] * (box.height - height),
      width,
      height,
    };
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
    // ScrollingFrame (V9): anak di-layout terhadap CanvasSize
    // (scale terhadap frame + offset), bukan ukuran frame.
    // AutomaticCanvasSize: kanvas mengikuti extent konten.
    let canvasW = parentWidth;
    let canvasH = parentHeight;
    if (parent.className === 'ScrollingFrame') {
      const canvas = udim2(parent.props.CanvasSize, [0, 0, 2, 0]);
      canvasW = Math.max(parentWidth, canvas[0] * parentWidth + canvas[1]);
      canvasH = Math.max(parentHeight, canvas[2] * parentHeight + canvas[3]);
      const autoCanvas = enumName(parent.props.AutomaticCanvasSize, 'None');
      if (autoCanvas !== 'None') {
        const content = this.contentSize(parent, parentWidth, parentHeight);
        if (autoCanvas === 'X' || autoCanvas === 'XY') {
          canvasW = Math.max(parentWidth, content.width);
        }
        if (autoCanvas === 'Y' || autoCanvas === 'XY') {
          canvasH = Math.max(parentHeight, content.height);
        }
      }
    }
    const contentW = Math.max(0, canvasW - pad.left - pad.right);
    const contentH = Math.max(0, canvasH - pad.top - pad.bottom);
    const objects = parent.children.filter((c) => !MODIFIERS.has(c.className));
    const list = modifiers.find((c) => c.className === 'UIListLayout');
    const grid = modifiers.find((c) => c.className === 'UIGridLayout');
    const flow = list ?? grid;
    // Default Roblox SortOrder=Name (V9).
    const sorted = flow
      ? [...objects].sort((a, b) => {
          const byName = enumName(flow.props.SortOrder, 'Name') === 'Name';
          return byName
            ? a.name.localeCompare(b.name)
            : num(a.props.LayoutOrder, 0) - num(b.props.LayoutOrder, 0);
        })
      : objects;

    let cursorX = pad.left;
    let cursorY = pad.top;
    const boxes = new Map<string, ReturnType<typeof resolveGuiBox>>();
    if (list) {
      const horizontal = enumName(list.props.FillDirection, 'Vertical') === 'Horizontal';
      const wraps = bool(list.props.Wraps, false);
      const gap = this.udimPx(list.props.Padding, horizontal ? contentW : contentH);
      const sizes = sorted.map((child) => {
        const size = udim2(child.props.Size, [0, 100, 0, 100]);
        const box = this.applySizeModifiers(child, {
          left: 0, top: 0,
          width: Math.max(0, size[0] * contentW + size[1]),
          height: Math.max(0, size[2] * contentH + size[3]),
        }, contentW, contentH);
        return { w: box.width, h: box.height };
      });
      const total = sizes.reduce(
        (sum, item) => sum + (horizontal ? item.w : item.h), 0,
      ) + gap * Math.max(0, sizes.length - 1);
      if (!wraps) {
        if (horizontal) {
          const align = enumName(list.props.HorizontalAlignment, 'Left');
          if (align === 'Center') cursorX += Math.max(0, (contentW - total) / 2);
          if (align === 'Right') cursorX += Math.max(0, contentW - total);
        } else {
          const align = enumName(list.props.VerticalAlignment, 'Top');
          if (align === 'Center') cursorY += Math.max(0, (contentH - total) / 2);
          if (align === 'Bottom') cursorY += Math.max(0, contentH - total);
        }
      }
      let lineCross = 0;
      sorted.forEach((child, i) => {
        const { w, h } = sizes[i] ?? { w: 0, h: 0 };
        if (wraps && horizontal && cursorX > pad.left &&
            cursorX + w > pad.left + contentW) {
          cursorX = pad.left;
          cursorY += lineCross + gap;
          lineCross = 0;
        }
        if (wraps && !horizontal && cursorY > pad.top &&
            cursorY + h > pad.top + contentH) {
          cursorY = pad.top;
          cursorX += lineCross + gap;
          lineCross = 0;
        }
        let left = cursorX;
        let top = cursorY;
        if (horizontal) {
          if (!wraps) {
            const align = enumName(list.props.VerticalAlignment, 'Top');
            if (align === 'Center') top += (contentH - h) / 2;
            if (align === 'Bottom') top += contentH - h;
          }
          cursorX += w + gap;
          lineCross = Math.max(lineCross, h);
        } else {
          if (!wraps) {
            const align = enumName(list.props.HorizontalAlignment, 'Left');
            if (align === 'Center') left += (contentW - w) / 2;
            if (align === 'Right') left += contentW - w;
          }
          cursorY += h + gap;
          lineCross = Math.max(lineCross, w);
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
      const lines = Math.max(1, Math.ceil(sorted.length / perLine));
      const cols = horizontal ? Math.min(perLine, sorted.length) : lines;
      const rows = horizontal ? lines : Math.min(perLine, sorted.length);
      const gridW = cols > 0 ? cols * cellW + (cols - 1) * gapX : 0;
      const gridH = rows > 0 ? rows * cellH + (rows - 1) * gapY : 0;
      const hAlign = enumName(grid.props.HorizontalAlignment, 'Left');
      const vAlign = enumName(grid.props.VerticalAlignment, 'Top');
      const originX = pad.left + (hAlign === 'Center'
        ? Math.max(0, (contentW - gridW) / 2)
        : hAlign === 'Right' ? Math.max(0, contentW - gridW) : 0);
      const originY = pad.top + (vAlign === 'Center'
        ? Math.max(0, (contentH - gridH) / 2)
        : vAlign === 'Bottom' ? Math.max(0, contentH - gridH) : 0);
      const startCorner = enumName(grid.props.StartCorner, 'TopLeft');
      sorted.forEach((child, i) => {
        const line = Math.floor(i / perLine);
        const index = i % perLine;
        let col = horizontal ? index : line;
        let row = horizontal ? line : index;
        if (startCorner === 'TopRight' || startCorner === 'BottomRight') {
          col = Math.max(0, cols - 1 - col);
        }
        if (startCorner === 'BottomLeft' || startCorner === 'BottomRight') {
          row = Math.max(0, rows - 1 - row);
        }
        boxes.set(child.id, {
          left: originX + col * (cellW + gapX),
          top: originY + row * (cellH + gapY),
          width: cellW, height: cellH,
        });
      });
    }

    // Urutan DOM mengikuti ZIndex (paint order stacking sama).
    const paintOrder = [...sorted].sort(
      (a, b) => num(a.props.ZIndex, 1) - num(b.props.ZIndex, 1),
    );
    for (const child of paintOrder) {
      const el = this.ensure(child, seen);
      parentEl.appendChild(el);
      const rawBox = boxes.get(child.id) ?? (() => {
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
      const box = boxes.has(child.id)
        ? rawBox
        : this.applySizeModifiers(child, rawBox, contentW, contentH);
      this.styleObject(child, el, box);
      this.layoutChildren(child, el, box.width, box.height, seen);
    }
    if (parent.className === 'ScrollingFrame') {
      const pos = vec2(parent.props.CanvasPosition);
      if (typeof parentEl.scrollTo === 'function') {
        parentEl.scrollTo(pos[0], pos[1]);
      }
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
    // UIStroke Enabled=false tidak digambar (V9: kartu benih
    // Kebun). ApplyStrokeMode Contextual pada teks = stroke
    // huruf, bukan kotak; Border = selalu kotak. Snapshot lama
    // tanpa ApplyStrokeMode diperlakukan Border (perilaku lama).
    const strokeEnabled = stroke !== undefined &&
      bool(stroke.props.Enabled, true);
    const strokeMode = stroke
      ? enumName(stroke.props.ApplyStrokeMode, 'Border') : 'Border';
    const strokeOnText = strokeEnabled && strokeMode === 'Contextual' &&
      TEXT_CLASSES.has(node.className);
    const borderSize = strokeEnabled && !strokeOnText
      ? num(stroke.props.Thickness, 1)
      : num(props.BorderSizePixel, 1);
    // BorderSizePixel mengikuti BackgroundTransparency (V9):
    // label transparan tidak punya kotak border gelap — ini
    // kotak-kotak stray di screenshot Mancing/Desa. UIStroke
    // punya Transparency sendiri dan tidak ikut bg.
    const borderColor = strokeEnabled && !strokeOnText
      ? colorCss(stroke.props.Color, 1 - num(stroke.props.Transparency, 0))
      : colorCss(props.BorderColor3, bgAlpha);
    const interactive = BUTTONS.has(node.className) || bool(props.Active, false);
    const gradient = node.children.find((c) => c.className === 'UIGradient');
    const gradientImage = gradient ? gradientCss(gradient) : null;
    const uiScale = node.children.find((c) => c.className === 'UIScale');
    const scale = uiScale ? num(uiScale.props.Scale, 1) : 1;
    const rotation = num(props.Rotation, 0);
    const transforms: string[] = [];
    if (rotation !== 0) transforms.push(`rotate(${rotation}deg)`);
    // UIScale: skala visual saja (layout anak tidak berubah),
    // poros tengah sebagai aproksimasi AnchorPoint.
    if (scale !== 1) transforms.push(`scale(${scale})`);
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
      overflow: node.className === 'ScrollingFrame'
        ? (bool(props.ScrollingEnabled, true) ? 'auto' : 'hidden')
        : bool(props.ClipsDescendants,
            node.className === 'CanvasGroup') ? 'hidden' : 'visible',
      transform: transforms.join(' '),
      transformOrigin: scale !== 1 ? 'center' : '',
      // UIGradient menimpa BackgroundColor3; tanpa gradient,
      // backgroundImage dikosongkan supaya tidak basi. Offset
      // gradient menggeser posisi latar (aproksimasi CSS).
      backgroundImage: gradientImage ?? '',
      backgroundSize: gradientImage && gradient &&
        (vec2(gradient.props.Offset)[0] !== 0 ||
          vec2(gradient.props.Offset)[1] !== 0)
        ? '200% 200%' : '',
      backgroundPosition: gradientImage && gradient &&
        (vec2(gradient.props.Offset)[0] !== 0 ||
          vec2(gradient.props.Offset)[1] !== 0)
        ? `${50 + (vec2(gradient.props.Offset)[0] ?? 0) * 100}% ` +
          `${50 + (vec2(gradient.props.Offset)[1] ?? 0) * 100}%`
        : '',
      // CanvasGroup: GroupTransparency = opacity grup (anak ikut).
      // GroupColor3 tint tidak dimodelkan (butuh filter per anak).
      opacity: node.className === 'CanvasGroup'
        ? String(1 - THREE.MathUtils.clamp(
            num(props.GroupTransparency, 0), 0, 1))
        : '',
      fontFamily: 'system-ui, sans-serif',
      margin: '0', padding: '0',
    });

    if (TEXT_CLASSES.has(node.className)) {
      const text = str(props.Text);
      const richText = bool(props.RichText, false);
      // XSS: hanya textContent (span RichText pun textContent),
      // markup Luau tidak pernah jadi HTML.
      if (richText) {
        const spans = parseRichText(text);
        if (el.dataset.richText !== text) {
          el.dataset.richText = text;
          el.textContent = '';
          for (const span of spans) {
            const spanEl = document.createElement('span');
            spanEl.textContent = span.text;
            Object.assign(spanEl.style, {
              fontWeight: span.bold ? '700' : '',
              fontStyle: span.italic ? 'italic' : '',
              textDecoration: [
                span.underline ? 'underline' : '',
                span.strike ? 'line-through' : '',
              ].filter(Boolean).join(' '),
              color: span.color ?? '',
              fontSize: span.size ? `${span.size}px` : '',
              whiteSpace: 'pre-wrap',
            });
            el.appendChild(spanEl);
          }
        }
        el.dataset.plainText = spans.map((span) => span.text).join('');
      } else {
        if (el.dataset.richText !== undefined) delete el.dataset.richText;
        if (el.textContent !== text) el.textContent = text;
      }
      const textAlpha = 1 - THREE.MathUtils.clamp(
        num(props.TextTransparency, 0), 0, 1,
      );
      const plainText = richText
        ? (el.dataset.plainText ?? '')
        : text;
      let fontSize = num(props.TextSize, 8);
      if (bool(props.TextScaled, false)) {
        // TextScaled mengisi kotak (V9): tinggi per baris +
        // lebar baris terpanjang, bukan faktor 0.62 lama yang
        // membuat judul Desa kecil.
        const measure = plainText || str(props.PlaceholderText);
        const lines = measure.split('\n');
        const longest = Math.max(1, ...lines.map((l) => l.length));
        const byHeight = (box.height * 0.92) /
          (lines.length * num(props.LineHeight, 1));
        const byWidth = (box.width * 0.96) / (longest * 0.56);
        fontSize = Math.max(1, Math.min(byHeight, byWidth));
      }
      const textConstraint = node.children.find(
        (c) => c.className === 'UITextSizeConstraint',
      );
      if (textConstraint) {
        fontSize = THREE.MathUtils.clamp(
          fontSize,
          num(textConstraint.props.MinTextSize, 1),
          num(textConstraint.props.MaxTextSize, 100),
        );
      }
      const xAlign = enumName(props.TextXAlignment, 'Center');
      const yAlign = enumName(props.TextYAlignment, 'Center');
      // Outline teks asli (V9): TextStrokeTransparency/Color3
      // atau UIStroke Contextual; -webkit-text-stroke + shadow.
      let strokeAlpha = 1 - THREE.MathUtils.clamp(
        num(props.TextStrokeTransparency, 1), 0, 1,
      );
      let strokeColor = props.TextStrokeColor3;
      // -webkit-text-stroke digambar di tengah tepi glyph:
      // terlalu tebal memakan isi huruf (judul Desa abu-abu).
      let strokeWidth = THREE.MathUtils.clamp(fontSize / 24, 1, 2.5);
      if (strokeOnText && stroke) {
        strokeAlpha = 1 - THREE.MathUtils.clamp(
          num(stroke.props.Transparency, 0), 0, 1,
        );
        strokeColor = stroke.props.Color;
        strokeWidth = num(stroke.props.Thickness, 1);
      }
      const font = enumName(props.Font, 'Legacy');
      Object.assign(el.style, {
        color: colorCss(props.TextColor3, textAlpha),
        fontFamily: fontFamilyCss(font),
        // V7 kontras: tanpa TextStroke pun teks HUD tetap terbaca
        // di atas langit/terrain terang (bayangan halus default).
        textShadow: strokeAlpha > 0
          ? `0 1px 2px ${colorCss(strokeColor, strokeAlpha)}`
          : '0 1px 2px rgba(0,0,0,0.55)',
        webkitTextStroke: strokeAlpha > 0
          ? `${strokeWidth}px ${colorCss(strokeColor, strokeAlpha)}`
          : '',
        fontSize: `${fontSize}px`,
        fontWeight: fontWeightCss(font),
        justifyContent: xAlign === 'Left' ? 'flex-start'
          : xAlign === 'Right' ? 'flex-end' : 'center',
        alignItems: yAlign === 'Top' ? 'flex-start'
          : yAlign === 'Bottom' ? 'flex-end' : 'center',
        textAlign: xAlign.toLowerCase(),
        whiteSpace: bool(props.TextWrapped, false) || richText
          ? 'pre-wrap' : 'pre',
        overflowWrap: bool(props.TextWrapped, false) ? 'anywhere' : 'normal',
        lineHeight: String(num(props.LineHeight, 1)),
      });
      if (node.className === 'TextBox' && !plainText) {
        const placeholder = str(props.PlaceholderText);
        if (placeholder && el.textContent !== placeholder) {
          el.textContent = placeholder;
          el.style.color = colorCss(props.PlaceholderColor3, 0.7);
        }
      }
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
    this.worldLayoutSize.clear();
    this.snapshot = { screen: [], world: [] };
    this.worldOverrides = new Map();
  }
}
