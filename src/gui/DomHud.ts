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
  /** Pointer GuiObject/GuiButton (ADR-0054): enter/leave/down/
   * up/click tanpa dobel Down/Up dari klik keyboard.
   * tap (slice58) = TouchTap GuiObject sesudah up (+click
   * tombol), hanya gesture sentuh memenuhi syarat tap;
   * tapEnd (slice59, Dot PR130 P3) = terminal up sentuh
   * non-tap supaya record TouchTap Luau dibersihkan;
   * swipe (slice60) = TouchSwipe GuiObject, terminal
   * ownership yang sama. */
  onGuiPointer?: (
    instanceId: string,
    phase: 'enter' | 'leave' | 'down' | 'up' | 'click' | 'cancel'
      | 'move' | 'wheel' | 'tap' | 'tapEnd' | 'swipe',
    inputTypeName?: string,
    x?: number,
    y?: number,
    pointerId?: number,
    dx?: number,
    dy?: number,
  ) => void;
  /** TextBox editable (ADR-0054). */
  onTextBox?: (
    instanceId: string,
    phase: 'focused' | 'text' | 'focusLost' | 'selection',
    text: string,
    enterPressed: boolean,
    cursor: number,
    selection: number,
  ) => void;
  /** Scroll pengguna ScrollingFrame -> CanvasPosition. */
  onScroll?: (instanceId: string, x: number, y: number) => void;
}

type UDim2 = [number, number, number, number];

const MODIFIERS = new Set([
  'UICorner', 'UIStroke', 'UIPadding', 'UIListLayout', 'UIGridLayout',
  'UITableLayout', 'UIPageLayout',
  // T11: modifier visual, bukan kotak layout sendiri.
  'UIGradient', 'UIScale',
  // V9: constraint layout/teks.
  'UIAspectRatioConstraint', 'UISizeConstraint', 'UITextSizeConstraint',
  'UIFlexItem',
]);
const BUTTONS = new Set(['TextButton', 'ImageButton']);
const TEXT_CLASSES = new Set(['TextLabel', 'TextButton', 'TextBox']);
const IMAGE_CLASSES = new Set(['ImageLabel', 'ImageButton']);
/** Kelas yang ikut layout GUI (ADR-0054): anak non-GuiObject
 * (Sound, WorldModel, Camera, Part viewport) bukan kotak. */
const GUI_OBJECTS = new Set([
  'Frame', 'CanvasGroup', 'TextLabel', 'TextButton', 'TextBox',
  'ImageLabel', 'ImageButton', 'ScrollingFrame', 'ViewportFrame',
]);

/**
 * Konteks paint ZIndexBehavior (slice55) yang diteruskan
 * layoutChildren: behavior LayerCollector akar, elemen DOM
 * tempat GuiObject di-append (akar LayerCollector untuk
 * Global datar, elemen parent untuk Sibling / di dalam
 * boundary), asal koordinat authored parent relatif
 * padding-box rootEl, visibilitas ancestor, dan rank paint
 * global per id (ZIndex lalu urutan preorder).
 */
interface PaintContext {
  behavior: 'Global' | 'Sibling';
  rootEl: HTMLElement;
  offsetX: number;
  offsetY: number;
  ancestorVisible: boolean;
  ranks: Map<string, number>;
  /** Pan native yang diizinkan ancestor ScrollingFrame
   * terdekat yang scrollable ('' bila tidak ada): tombol
   * biasa di dalam daftar scroll harus membiarkan browser
   * mengambil swipe jadi scroll (Dot PR128 R4 P2). */
  scrollPan: string;
}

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
function vec3(
  value: GuiValue | undefined,
): [number, number, number] {
  const v = typed(value);
  return v && v.length >= 3
    ? [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0] : [0, 0, 0];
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

/** Nama face Enum.Font Roblox yang dikenal resolver lokal.
 *  Nilai alfanumerik lain (mis. NotAFont) bukan face valid:
 *  jangan assign, supaya tidak menimpa face warisan dengan
 *  fallback system-ui/400 (P2 Dot PR97). */
const SUPPORTED_FACES = new Set([
  'Legacy', 'Arial', 'ArialBold', 'Arimo', 'ArimoBold',
  'SourceSans', 'SourceSansBold', 'SourceSansSemibold',
  'SourceSansLight', 'SourceSansItalic', 'SourceSansPro',
  'Bodoni', 'Garamond', 'Cartoon', 'Code', 'Highway', 'SciFi',
  'Arcade', 'Fantasy', 'Antique', 'Gotham', 'GothamMedium',
  'GothamSemibold', 'GothamBold', 'GothamBlack', 'AmaticSC',
  'Bangers', 'Creepster', 'DenkOne', 'Fondamento', 'FredokaOne',
  'GrenzeGotisch', 'IndieFlower', 'JosefinSans', 'Jura', 'Kalam',
  'LuckiestGuy', 'Merriweather', 'Michroma', 'Montserrat',
  'MontserratBold', 'Nunito', 'Oswald', 'PatrickHand',
  'PermanentMarker', 'Roboto', 'RobotoCondensed', 'RobotoMono',
  'Sarpanch', 'SpecialElite', 'TitilliumWeb', 'Ubuntu',
  'UbuntuMono', 'BuilderSans', 'BuilderSansMedium',
  'BuilderSansBold', 'BuilderSansExtraBold', 'BuilderExtended',
  'BuilderMono',
]);

/** Font Roblox -> stack CSS lokal (tanpa fetch font cloud). */
export function fontFamilyCss(font: string): string {
  if (font === 'FredokaOne' || font === 'Nunito') {
    return "'Fredoka One', 'Baloo 2', ui-rounded, 'Comic Sans MS', system-ui, sans-serif";
  }
  if (font === 'Code' || font === 'Inconsolata' || font === 'RobotoMono'
      || font === 'UbuntuMono' || font === 'BuilderMono') {
    return 'ui-monospace, monospace';
  }
  if (font.startsWith('Gotham') || font === 'Montserrat'
      || font.startsWith('BuilderSans')
      || font === 'BuilderExtended') {
    return "Montserrat, 'Segoe UI', system-ui, sans-serif";
  }
  if (font === 'Roboto' || font === 'RobotoCondensed'
      || font === 'Arimo' || font.startsWith('Arial')
      || font === 'LegacyArial' || font === 'Legacy'
      || font.startsWith('SourceSans')) {
    return "'Segoe UI', Roboto, Arial, system-ui, sans-serif";
  }
  if (font === 'Merriweather' || font === 'Garamond'
      || font === 'Bodoni' || font === 'Antique') {
    return "Georgia, 'Times New Roman', serif";
  }
  if (SUPPORTED_FACES.has(font)) {
    // Family dikenal tanpa stack khusus: nama lokal bila
    // terpasang, selain itu fallback sistem (tanpa fetch).
    return `'${font}', system-ui, sans-serif`;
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

/** Bobot Enum.FontWeight -> CSS (slice44). */
const FONT_WEIGHT_CSS: Record<string, string> = {
  Thin: '100', ExtraLight: '200', Light: '300', Regular: '400',
  Medium: '500', SemiBold: '600', Bold: '700', ExtraBold: '800',
  Heavy: '900',
};

/** Nama family dari Content FontFace: rbxasset://fonts/
 *  families/<Nama>.json -> Nama; nama polos dikenal apa
 *  adanya; rbxassetid://<id> custom tidak dikenal lokal
 *  (null: stack fallback, bobot/style tetap berlaku). */
export function fontFaceFamilyName(family: string): string | null {
  const match = /([^/]+)\.json$/.exec(family);
  if (match) return match[1] ?? null;
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(family)) return family;
  return null;
}

/** Resolusi gaya teks efektif (slice44): FontFace modern
 *  menang atas Font legacy bila snapshot membawanya;
 *  snapshot lama tanpa FontFace jatuh ke Font persis
 *  seperti sebelumnya. Family tak dikenal/custom tetap
 *  memakai bobot + italic authored di atas stack lokal,
 *  bukan diam-diam kembali ke legacy. RichText span
 *  override per-span tetap di atas gaya dasar ini. */
export function resolveFontCss(props: Record<string, GuiValue>): {
  fontFamily: string; fontWeight: string; fontStyle: string;
} {
  const face = props.FontFace;
  if (face && typeof face === 'object' && '__t' in face
      && face.__t === 'Font' && face.v
      && typeof face.v === 'object' && 'family' in face.v) {
    const v = face.v as { family?: unknown; weight?: unknown;
      style?: unknown };
    if (typeof v.family === 'string') {
      const name = fontFaceFamilyName(v.family);
      return {
        fontFamily: name ? fontFamilyCss(name)
          : 'system-ui, sans-serif',
        fontWeight: typeof v.weight === 'string'
          ? FONT_WEIGHT_CSS[v.weight] ?? '400' : '400',
        fontStyle: v.style === 'Italic' ? 'italic' : 'normal',
      };
    }
  }
  const font = enumName(props.Font, 'Legacy');
  return {
    fontFamily: fontFamilyCss(font),
    fontWeight: fontWeightCss(font),
    fontStyle: font.includes('Italic') ? 'italic' : 'normal',
  };
}

/** Kotak piksel GuiObject: UDim2 scale+offset terhadap parent,
 *  dikurangi AnchorPoint * ukuran sendiri (semantik Roblox). */
export type SizeConstraintMode = 'RelativeXY' | 'RelativeXX'
  | 'RelativeYY';

/** SizeConstraint (slice54): basis skala Size. RelativeXX =
 *  kedua sumbu terhadap lebar parent, RelativeYY = kedua
 *  sumbu terhadap tinggi parent, RelativeXY default per
 *  sumbu. Position tidak ikut (kontrak resmi Size saja). */
export function sizeBasis(
  mode: string, parentWidth: number, parentHeight: number,
): [number, number] {
  if (mode === 'RelativeXX') return [parentWidth, parentWidth];
  if (mode === 'RelativeYY') return [parentHeight, parentHeight];
  return [parentWidth, parentHeight];
}

export function authoredGuiSize(
  node: GuiNode, parentWidth: number, parentHeight: number,
): [number, number] {
  const size = udim2(node.props.Size, [0, 100, 0, 100]);
  const [basisW, basisH] = sizeBasis(
    enumName(node.props.SizeConstraint, 'RelativeXY'),
    parentWidth, parentHeight);
  return [
    Math.max(0, size[0] * basisW + size[1]),
    Math.max(0, size[2] * basisH + size[3]),
  ];
}

export function resolveGuiBox(
  position: UDim2,
  size: UDim2,
  anchor: [number, number],
  parentWidth: number,
  parentHeight: number,
  sizeConstraint: string = 'RelativeXY',
): { left: number; top: number; width: number; height: number } {
  const [basisW, basisH] = sizeBasis(
    sizeConstraint, parentWidth, parentHeight);
  const width = Math.max(0, size[0] * basisW + size[1]);
  const height = Math.max(0, size[2] * basisH + size[3]);
  return {
    left: position[0] * parentWidth + position[1] - anchor[0] * width,
    top: position[2] * parentHeight + position[3] - anchor[1] * height,
    width,
    height,
  };
}

/** UIFlexItem (slice37, cermin guiLayout.flexOf/applyFlex
 * Luau): rasio resmi Grow 1:0, Shrink 0:1, Fill 1:1; hanya
 * Custom memakai rasio authored, None tanpa flex
 * (ItemLineAlignment item
 * tetap berlaku). Shrink berbobot rasio x basis, lantai
 * MinSize sumbu utama (slice38; tanpa constraint 0)
 * dengan redistribusi sisa overflow. */
export function flexOf(child: GuiNode):
  { grow: number; shrink: number; item: GuiNode } | null {
  const flex = child.children.find((c) => c.className === 'UIFlexItem');
  if (!flex) return null;
  const mode = enumName(flex.props.FlexMode, 'None');
  const grow = Math.max(0, num(flex.props.GrowRatio, 1));
  const shrink = Math.max(0, num(flex.props.ShrinkRatio, 1));
  if (mode === 'Fill') return { grow: 1, shrink: 1, item: flex };
  if (mode === 'Grow') return { grow: 1, shrink: 0, item: flex };
  if (mode === 'Shrink') return { grow: 0, shrink: 1, item: flex };
  if (mode === 'Custom') return { grow, shrink, item: flex };
  return { grow: 0, shrink: 0, item: flex };
}

export const flexStats = { remeasureVisits: 0, measureVisits: 0 };

/** UIFlexAlignment UIListLayout (slice39, cermin Luau). */
export function mainFlexOf(list: GuiNode, horizontal: boolean): string {
  return enumName(
    horizontal ? list.props.HorizontalFlex : list.props.VerticalFlex,
    'None');
}
export function crossFlexOf(list: GuiNode, horizontal: boolean): string {
  return enumName(
    horizontal ? list.props.VerticalFlex : list.props.HorizontalFlex,
    'None');
}
export function spaceDist(
  mode: string, free: number, count: number,
): [number, number] {
  if (free <= 0 || count <= 0) return [0, 0];
  if (mode === 'SpaceBetween') {
    return count < 2 ? [0, 0] : [0, free / (count - 1)];
  }
  if (mode === 'SpaceAround') {
    const unit = free / count;
    return [unit / 2, unit];
  }
  if (mode === 'SpaceEvenly') {
    const unit = free / (count + 1);
    return [unit, unit];
  }
  return [0, 0];
}

/** Item flex AutomaticSize sumbu silang murni: measure
 *  silang ditunda sampai sesudah flex (Dot newbrief R2
 *  P2). Ukur pra-flex + remeasure pasca-flex di tiap
 *  level nested Grow = kunjungan eksponensial 2^depth;
 *  dengan tunda, subtree diukur tepat sekali dari main
 *  final. Aspect constraint dikecualikan (cross ikut
 *  menentukan main). */
export function flexDeferredCross(
  child: GuiNode, horizontal: boolean,
  mainFlexMode = 'None',
): boolean {
  const flex = flexOf(child);
  // Effective mode (Dot PR106 R1 P2, cermin Luau):
  // tanpa UIFlexItem di bawah Fill = grow implisit,
  // defer sama seperti Grow eksplisit.
  const grow = flex?.grow ?? (mainFlexMode === 'Fill' ? 1 : 0);
  const shrink = flex?.shrink ?? 0;
  if (grow + shrink <= 0) return false;
  if (child.children.some(
    (c) => c.className === 'UIAspectRatioConstraint')) return false;
  return enumName(child.props.AutomaticSize, 'None') ===
    (horizontal ? 'Y' : 'X');
}

/** Clamp UISizeConstraint saja, tanpa AutomaticSize:
 *  ukuran awal item deferred (main authored ter-clamp,
 *  cross placeholder authored). */
export function clampOnly(
  child: GuiNode, w: number, h: number,
): [number, number] {
  const constraint = child.children.find(
    (c) => c.className === 'UISizeConstraint');
  if (!constraint) return [w, h];
  const max = vec2(constraint.props.MaxSize);
  const min = vec2(constraint.props.MinSize);
  if (max[0] > 0) w = Math.min(w, max[0]);
  if (max[1] > 0) h = Math.min(h, max[1]);
  return [Math.max(w, min[0]), Math.max(h, min[1])];
}

/** Urutan flow SortOrder Name/LayoutOrder, tie-break
 *  nama lalu id (cermin guiLayout.sortedObjects). */
export function sortFlow(objects: GuiNode[], flow: GuiNode): GuiNode[] {
  return [...objects].sort((a, b) => {
    const byName = enumName(flow.props.SortOrder,
      flow.className === 'UIPageLayout' ? 'LayoutOrder' : 'Name') ===
      'Name';
    if (!byName) {
      const byOrder =
        num(a.props.LayoutOrder, 0) - num(b.props.LayoutOrder, 0);
      if (byOrder !== 0) return byOrder;
    }
    const aa = [...a.name]; const bb = [...b.name];
    for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
      const d = aa[i]!.codePointAt(0)! - bb[i]!.codePointAt(0)!;
      if (d !== 0) return d;
    }
    if (aa.length !== bb.length) return aa.length - bb.length;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export interface TableLayoutResult {
  columnMajor: boolean;
  groups: GuiNode[];
  cells: GuiNode[][];
  colW: number[];
  rowH: number[];
  gapX: number;
  gapY: number;
  totalW: number;
  totalH: number;
  offsetX: number;
  offsetY: number;
}

/** UITableLayout (slice40, cermin Luau tableLayout):
 *  sibling = baris/kolom, anak sibling = sel; lebar
 *  kolom/tinggi baris = maks sel, FillEmptySpace
 *  membagi ruang dalam sama rata antar track dengan
 *  floor MinSize sel per track diselesaikan sebelum
 *  origin (Dot PR107 R1 P2); Padding signed. */
export function tableLayout(
  container: GuiNode, table: GuiNode,
  innerW: number, innerH: number,
): TableLayoutResult {
  const columnMajor =
    enumName(table.props.MajorAxis, 'RowMajor') === 'ColumnMajor' ||
    enumName(table.props.FillDirection, 'Vertical') === 'Horizontal';
  const groups = sortFlow(container.children.filter(
    (c) => GUI_OBJECTS.has(c.className) &&
      bool(c.props.Visible, true)), table);
  const pad = udim2(table.props.Padding, [0, 0, 0, 0]);
  // Padding signed (Dot PR107 R1 P3): negatif
  // dipertahankan, sel boleh overlap.
  const gapX = pad[0] * innerW + pad[1];
  const gapY = pad[2] * innerH + pad[3];
  const colW: number[] = [];
  const rowH: number[] = [];
  const colFloor: number[] = [];
  const rowFloor: number[] = [];
  let colCount = columnMajor ? groups.length : 0;
  let rowCount = columnMajor ? 0 : groups.length;
  const cells = groups.map((group, g) => {
    const groupCells = sortFlow(group.children.filter(
      (c) => GUI_OBJECTS.has(c.className) &&
        bool(c.props.Visible, true)), table);
    groupCells.forEach((cell, i) => {
      const [aw, ah] = authoredGuiSize(cell, innerW, innerH);
      const [w, h] = clampOnly(cell, aw, ah);
      const col = columnMajor ? g : i;
      const row = columnMajor ? i : g;
      colCount = Math.max(colCount, col + 1);
      rowCount = Math.max(rowCount, row + 1);
      colW[col] = Math.max(colW[col] ?? 0, w);
      rowH[row] = Math.max(rowH[row] ?? 0, h);
      const constraint = cell.children.find(
        (c) => c.className === 'UISizeConstraint');
      const min = constraint
        ? vec2(constraint.props.MinSize) : [0, 0];
      colFloor[col] = Math.max(colFloor[col] ?? 0, min[0]!, 0);
      rowFloor[row] = Math.max(rowFloor[row] ?? 0, min[1]!, 0);
    });
    return groupCells;
  });
  // Equal tracks: bagi sama rata; track yang floor
  // MinSize-nya di atas jatah dikunci di floor dan
  // sisa dibagi ulang ke track bebas. Floor total
  // melebihi ruang = overflow (origin tetap sesudah
  // track ter-resolve, bukan jatah sama rata).
  const fill = (
    sizes: number[], floors: number[],
    inner: number, gap: number, enabled: boolean,
  ): void => {
    if (!enabled || sizes.length === 0) return;
    let remaining = Math.max(0,
      inner - gap * Math.max(0, sizes.length - 1));
    let active = sizes.map((_, i) => i);
    while (active.length > 0) {
      const share = remaining / active.length;
      const locked = active.filter(
        (i) => (floors[i] ?? 0) > share);
      if (locked.length === 0) {
        active.forEach((i) => { sizes[i] = share; });
        break;
      }
      locked.forEach((i) => {
        sizes[i] = floors[i] ?? 0;
        remaining -= sizes[i]!;
      });
      const lockedSet = new Set(locked);
      active = active.filter((i) => !lockedSet.has(i));
      if (remaining < 0) remaining = 0;
    }
  };
  // Track kosong (grup/sel tidak sama banyak) tetap
  // track 0 agar gap/extent tidak hilang di lubang.
  for (let i = 0; i < colCount; i++) colW[i] ??= 0;
  for (let i = 0; i < rowCount; i++) rowH[i] ??= 0;
  fill(colW, colFloor, innerW, gapX,
    bool(table.props.FillEmptySpaceColumns, false));
  fill(rowH, rowFloor, innerH, gapY,
    bool(table.props.FillEmptySpaceRows, false));
  // Extent aktual (Dot PR107 R2 P2): padding negatif
  // membuat track overlap; sum+gap meremehkan ukuran
  // bila track tidak sama (100/20 gap -30: sum 90,
  // edge terjauh 100). Total = bounding maxEdge -
  // minStart; offset -minStart menormalisasi posisi
  // agar extent mulai di origin (start mentah bisa
  // negatif: 20/100 gap -50 -> 0/-30, offset +30).
  const extent = (sizes: number[], gap: number) => {
    let pos = 0;
    let min = 0;
    let max = 0;
    for (const v of sizes) {
      min = Math.min(min, pos);
      max = Math.max(max, pos + v);
      pos += v + gap;
    }
    return { total: max - min, offset: -min };
  };
  const extX = extent(colW, gapX);
  const extY = extent(rowH, gapY);
  return {
    columnMajor, groups, cells, colW, rowH,
    gapX, gapY, totalW: extX.total, totalH: extY.total,
    offsetX: extX.offset, offsetY: extY.offset,
  };
}

/** Ref snapshot GUI ({__ref: id}) atau null. */
function refId(value: GuiValue | undefined): string | null {
  if (value && typeof value === 'object' && '__ref' in value) {
    const id = (value as { __ref: unknown }).__ref;
    return typeof id === 'string' ? id : null;
  }
  return null;
}

export interface PageLayoutResult {
  pages: GuiNode[];
  /** Indeks 0-based halaman aktif (0 bila CurrentPage
   *  absen/tidak valid, cermin Luau effective). */
  current: number;
  horizontal: boolean;
  gap: number;
  /** Normalisasi min-start padding negatif (Dot PR108
   *  R2 P2, cermin Luau): start halaman >= 0. */
  startOffset: number;
  currentStart: number;
  totalW: number;
  totalH: number;
}

/** UIPageLayout (slice41, cermin Luau pageLayout):
 *  sibling GuiObject = halaman full-size ruang dalam
 *  container (Position/Size/AnchorPoint authored
 *  diabaikan, Visible=false tetap halaman), urut
 *  SortOrder (default LayoutOrder). Halaman aktif di
 *  origin, lain bergeser (indeks-aktif)*(extent+
 *  Padding) searah FillDirection (default
 *  Horizontal). Total = extent semua halaman +
 *  Padding (bounding), silang = ukuran container,
 *  tanpa halaman 0x0. Animated/TweenTime disimpan
 *  Luau saja, transisi seketika di snapshot. */
/** Frame.Style preset (slice52, docs FrameStyle): padding
 * ChatBlue/Green/Red 15px, RobloxSquare/Round 5px,
 * DropShadow 8px, Custom 0; cermin Luau
 * guiLayout.frameStylePadding. Warna preset aproksimasi
 * visual (tekstur legacy Studio tidak direproduksi):
 * Chat dialog tone, Roblox abu gelap translusen,
 * DropShadow abu translusen blur bawah. */
export interface FrameStylePreset {
  padding: number;
  background: string;
  radius: number;
  shadow: string;
}
export function frameStylePreset(
  node: GuiNode,
): FrameStylePreset | null {
  if (node.className !== 'Frame') return null;
  switch (enumName(node.props.Style, 'Custom')) {
    case 'ChatBlue':
      return { padding: 15, radius: 8, shadow: '',
        background: 'rgba(13,105,172,0.85)' };
    case 'ChatGreen':
      return { padding: 15, radius: 8, shadow: '',
        background: 'rgba(75,151,75,0.85)' };
    case 'ChatRed':
      return { padding: 15, radius: 8, shadow: '',
        background: 'rgba(196,40,28,0.85)' };
    case 'RobloxSquare':
      return { padding: 5, radius: 0, shadow: '',
        background: 'rgba(27,42,53,0.7)' };
    case 'RobloxRound':
      return { padding: 5, radius: 8, shadow: '',
        background: 'rgba(27,42,53,0.7)' };
    case 'DropShadow':
      return { padding: 8, radius: 4,
        shadow: '0 6px 12px rgba(0,0,0,0.45)',
        background: 'rgba(120,120,120,0.55)' };
    default:
      return null;
  }
}

export function pageLayout(
  container: GuiNode, layout: GuiNode,
  innerW: number, innerH: number,
): PageLayoutResult {
  const pages = sortFlow(container.children.filter(
    (c) => GUI_OBJECTS.has(c.className)), layout);
  const horizontal =
    enumName(layout.props.FillDirection, 'Horizontal') !==
      'Vertical';
  const pad = udim(layout.props.Padding);
  const gap = pad[0] * (horizontal ? innerW : innerH) + pad[1];
  const currentId = refId(layout.props.CurrentPage);
  const found = pages.findIndex((page) => page.id === currentId);
  const current = found >= 0 ? found : 0;
  const extent = (size: number): [number, number] => {
    let pos = 0;
    let min = 0;
    let max = 0;
    for (let i = 0; i < pages.length; i++) {
      min = Math.min(min, pos);
      max = Math.max(max, pos + size);
      pos += size + gap;
    }
    return [max - min, -min];
  };
  const mainSize = horizontal ? innerW : innerH;
  const [mainTotal, startOffset] = extent(mainSize);
  return {
    pages, current, horizontal, gap, startOffset,
    currentStart: startOffset + current * (mainSize + gap),
    totalW: pages.length === 0 ? 0
      : horizontal ? mainTotal : innerW,
    totalH: pages.length === 0 ? 0
      : horizontal ? innerH : mainTotal,
  };
}

export function applyFlex(
  sizes: Array<{ w: number; h: number; deferred?: boolean }>,
  objects: GuiNode[],
  horizontal: boolean,
  limit: number,
  gap: number,
  lines: Array<{ first: number; last: number }>,
  mainFlexMode = 'None',
): number[] {
  // Snapshot sumbu utama pra-flex: remeasureCross hanya
  // item main berubah (Dot newbrief R1 P2, cermin Luau).
  const beforeMain = sizes.map((item) => horizontal ? item.w : item.h);
  const mainCap = (child: GuiNode): number => {
    const constraint = child.children.find(
      (c) => c.className === 'UISizeConstraint');
    if (!constraint) return Number.POSITIVE_INFINITY;
    const max = vec2(constraint.props.MaxSize);
    const cap = horizontal ? max[0] : max[1];
    return cap > 0 ? cap : Number.POSITIVE_INFINITY;
  };
  // Lantai Shrink = MinSize sumbu utama (slice38, cermin
  // Luau mainFloor): mentok lantai berhenti, sisa
  // overflow didistribusi ulang ke shrinker lain.
  const mainFloor = (child: GuiNode): number => {
    const constraint = child.children.find(
      (c) => c.className === 'UISizeConstraint');
    if (!constraint) return 0;
    const min = vec2(constraint.props.MinSize);
    return Math.max(0, horizontal ? min[0] : min[1]);
  };
  for (const line of lines) {
    const count = line.last - line.first + 1;
    let used = gap * Math.max(0, count - 1);
    for (let i = line.first; i <= line.last; i++) {
      used += horizontal ? sizes[i]!.w : sizes[i]!.h;
    }
    const free = limit - used;
    if (free > 0) {
      // Grow ter-clamp MaxSize sumbu utama (Dot newbrief
      // R1 P2): mentok cap berhenti, sisa didistribusi
      // ulang ke grower lain.
      let remaining = free;
      for (let round = 0; round < count && remaining > 0; round++) {
        let totalGrow = 0;
        for (let i = line.first; i <= line.last; i++) {
          const grow = flexOf(objects[i]!)?.grow ??
            (mainFlexMode === 'Fill' ? 1 : 0);
          const main = horizontal ? sizes[i]!.w : sizes[i]!.h;
          if (grow > 0 && main < mainCap(objects[i]!)) {
            totalGrow += grow;
          }
        }
        if (totalGrow <= 0) break;
        let applied = 0;
        for (let i = line.first; i <= line.last; i++) {
          const grow = flexOf(objects[i]!)?.grow ??
            (mainFlexMode === 'Fill' ? 1 : 0);
          if (grow > 0) {
            const main = horizontal ? sizes[i]!.w : sizes[i]!.h;
            const add = Math.min(mainCap(objects[i]!) - main,
              remaining * grow / totalGrow);
            if (add > 0) {
              if (horizontal) sizes[i]!.w += add;
              else sizes[i]!.h += add;
              applied += add;
            }
          }
        }
        remaining -= applied;
        if (applied <= 0) break;
      }
    } else if (free < 0) {
      let overflow = -free;
      for (let round = 0; round < count && overflow > 0; round++) {
        let totalWeight = 0;
        for (let i = line.first; i <= line.last; i++) {
          const shrink = flexOf(objects[i]!)?.shrink ?? 0;
          const basis = horizontal ? sizes[i]!.w : sizes[i]!.h;
          if (shrink > 0 && basis > mainFloor(objects[i]!)) {
            totalWeight += shrink * basis;
          }
        }
        if (totalWeight <= 0) break;
        let applied = 0;
        for (let i = line.first; i <= line.last; i++) {
          const shrink = flexOf(objects[i]!)?.shrink ?? 0;
          const basis = horizontal ? sizes[i]!.w : sizes[i]!.h;
          if (shrink > 0 && basis > mainFloor(objects[i]!)) {
            const cut = Math.min(basis - mainFloor(objects[i]!),
              overflow * shrink * basis / totalWeight);
            if (horizontal) sizes[i]!.w -= cut;
            else sizes[i]!.h -= cut;
            applied += cut;
          }
        }
        overflow -= applied;
        if (applied <= 0) break;
      }
    }
  }
  return beforeMain;
}

/** Placeholder ImageLabel deterministik dari id+image (tanpa fetch). */
export function placeholderHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

/** Potong teks ke maks N grapheme utuh (slice27
 * MaxVisibleGraphemes): emoji ZWJ/bendera/diakritik gabungan
 * tidak terpotong tengah. max < 0 = semua (default Roblox -1). */
/** Kelas Hangul Jamo/syllable untuk fallback grapheme. */
function isHangulL(cp: number): boolean {
  return (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0xa960 && cp <= 0xa97c);
}
function isHangulV(cp: number): boolean {
  return (cp >= 0x1160 && cp <= 0x11a7)
    || (cp >= 0xd7b0 && cp <= 0xd7c6);
}
function isHangulT(cp: number): boolean {
  return (cp >= 0x11a8 && cp <= 0x11ff)
    || (cp >= 0xd7fb && cp <= 0xd7ff);
}
function isHangulLV(cp: number): boolean {
  return cp >= 0xac00 && cp <= 0xd7a3 && (cp - 0xac00) % 28 === 0;
}
function isHangulLVT(cp: number): boolean {
  return cp >= 0xac00 && cp <= 0xd7a3 && (cp - 0xac00) % 28 !== 0;
}
/** Virama/link Indic umum (GB9c pendekatan fallback). */
const INDIC_LINK = new Set([
  0x094d, 0x09cd, 0x0a4d, 0x0acd, 0x0b4d, 0x0bcd, 0x0c4d,
  0x0ccd, 0x0d4d, 0x0dca, 0x17d2, 0x1bab, 0x11046, 0x110b9,
  0x111c0, 0x11241, 0x11722, 0x11932, 0x11a47, 0x11c3f,
]);

/** Control grapheme (GCB Control/CR/LF) untuk GB4/GB5:
 * break keras di kedua sisi, mengalahkan semua aturan join
 * (GB6-GB13) kecuali pasangan CRLF GB3. Mencakup C0/C1,
 * Zl/Zp, dan format control umum; ZWNJ/ZWJ bukan control
 * (Extend/ZWJ), tag/VS/modifier tetap Extend. */
function isGraphemeControl(cp: number): boolean {
  return cp <= 0x1f
    || (cp >= 0x7f && cp <= 0x9f)
    || cp === 0x00ad || cp === 0x061c || cp === 0x180e
    || cp === 0x200b || cp === 0x200e || cp === 0x200f
    || cp === 0x2028 || cp === 0x2029
    || (cp >= 0x202a && cp <= 0x202e)
    || (cp >= 0x2060 && cp <= 0x2064)
    || (cp >= 0x2066 && cp <= 0x206f)
    || cp === 0xfeff
    || (cp >= 0xfff0 && cp <= 0xfff8);
}

function graphemeSegments(
  text: string,
): Array<{ segment: string; index: number }> {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (
      locales?: string, options?: { granularity: string },
    ) => {
      segment: (s: string) => Iterable<{
        segment: string; index: number;
      }>;
    };
  }).Segmenter;
  if (Segmenter) {
    return [...new Segmenter(undefined, { granularity: 'grapheme' })
      .segment(text)]
      .map((part) => ({ segment: part.segment, index: part.index }));
  }
  // Fallback tanpa Intl.Segmenter (P3 Dot PR120 R2): cluster
  // grapheme UAX #29 inti, bukan per code point — Extend/
  // SpacingMark (\p{M}: combining, virama, keycap U+20E3),
  // variation selector, emoji modifier, tag, ZWJ sequence,
  // pasangan Regional Indicator (flag), Hangul Jamo, Prepend,
  // dan CRLF (Dot PR111 R4) tidak pernah dibelah, jadi
  // MaxVisibleGraphemes dan cap code-unit 4096 berperilaku
  // sama seperti jalur Segmenter untuk cluster tersebut.
  // Batasan jujur: tailorings langka di luar aturan inti ini
  // (mis. Indic conjunct GB9c penuh di luar virama umum,
  // SpacingMark pengecualian) bisa berbeda dari Segmenter;
  // jaminan fallback = cluster inti di atas utuh, bukan
  // ekuivalensi UAX #29 lengkap. Index = offset UTF-16 awal.
  const parts: Array<{ segment: string; index: number }> = [];
  let index = 0;
  let prevCp = -1;
  let riRun = 0; // RI berurutan dalam cluster berjalan
  for (const segment of text) {
    const cp = segment.codePointAt(0) ?? 0;
    const prev = parts[parts.length - 1];
    const joinsPrev = prev !== undefined && (
      // GB3: CRLF satu grapheme. GB4/GB5 (Dot PR120 R3):
      // break keras sesudah/sebelum control mengalahkan
      // semua join di bawah — newline+mark dan ZWJ
      // menggantung sebelum newline tidak boleh menyerap
      // break eksplisit ke cluster gabungan.
      (segment === '\n' && prevCp === 0x0d)
      || (!isGraphemeControl(cp) && !isGraphemeControl(prevCp)
        && (
      // GB9: Extend + ZWJ; GB9a SpacingMark (keduanya \p{M}
      // untuk combining/virama/vowel sign umum).
      /^\p{M}$/u.test(segment)
      || cp === 0x200c || cp === 0x200d
      // Variation selector + tag + emoji modifier (Extend
      // yang bukan \p{M}).
      || (cp >= 0xfe00 && cp <= 0xfe0f)
      || (cp >= 0xe0100 && cp <= 0xe01ef)
      || (cp >= 0xe0020 && cp <= 0xe007f)
      || (cp >= 0x1f3fb && cp <= 0x1f3ff)
      // GB11: sesudah ZWJ cluster berlanjut hanya untuk
      // emoji sequence (Extended_Pictographic dua sisi)
      // atau Indic conjunct (virama di cluster); ZWJ
      // menggantung sebelum huruf biasa tetap break.
      || (prevCp === 0x200d
        && ((/\p{Extended_Pictographic}/u.test(prev.segment)
          && /^\p{Extended_Pictographic}$/u.test(segment))
          || [...prev.segment].some((ch) => INDIC_LINK
            .has(ch.codePointAt(0) ?? 0))))
      // GB12/13: Regional Indicator berpasangan (flag).
      || (cp >= 0x1f1e6 && cp <= 0x1f1ff && riRun % 2 === 1)
      // GB9b: Prepend menempel ke grapheme berikutnya.
      || (prevCp >= 0x0600 && prevCp <= 0x0605)
      || prevCp === 0x06dd || prevCp === 0x070f
      || prevCp === 0x08e2 || prevCp === 0x0d4e
      || prevCp === 0x110bd || prevCp === 0x110cd
      || (prevCp >= 0x111c2 && prevCp <= 0x111c5)
      || prevCp === 0x111c9 || prevCp === 0x111cc
      || prevCp === 0x10a06 || prevCp === 0x10a0c
      || prevCp === 0x10a15 || prevCp === 0x10a38
      || prevCp === 0x10a3b || prevCp === 0x10a3e
      // GB6-8: Hangul Jamo L/V/T dan syllable LV/LVT.
      || (isHangulL(prevCp) && (isHangulL(cp) || isHangulV(cp)
        || isHangulLV(cp) || isHangulLVT(cp)))
      || ((isHangulLV(prevCp) || isHangulV(prevCp))
        && (isHangulV(cp) || isHangulT(cp)))
      || ((isHangulLVT(prevCp) || isHangulT(prevCp))
        && isHangulT(cp))
      // GB9c pendekatan: konsonan sesudah virama umum tetap
      // satu cluster (Indic conjunct dasar).
      || INDIC_LINK.has(prevCp)
        ))
    );
    if (joinsPrev && prev) {
      prev.segment += segment;
      riRun = cp >= 0x1f1e6 && cp <= 0x1f1ff ? riRun + 1 : 0;
    } else {
      parts.push({ segment, index });
      riRun = cp >= 0x1f1e6 && cp <= 0x1f1ff ? 1 : 0;
    }
    prevCp = cp;
    index += segment.length;
  }
  return parts;
}

function graphemeParts(text: string): string[] {
  return graphemeSegments(text).map((part) => part.segment);
}

export function graphemeCount(text: string): number {
  return graphemeParts(text).length;
}

export function truncateGraphemes(text: string, max: number): string {
  if (!Number.isFinite(max) || max < 0) return text;
  const limit = Math.floor(max);
  if (limit === 0) return '';
  const parts = graphemeParts(text);
  return parts.length <= limit ? text : parts.slice(0, limit).join('');
}

/** Cap code-unit (UTF-16) tanpa membelah grapheme (P3 Dot
 * PR120): grapheme yang melintasi batas dibuang utuh, jadi
 * hasil <= max code unit dan tidak pernah partial ZWJ/flag.
 * Tanpa Intl.Segmenter jaminan yang sama berlaku untuk
 * cluster inti fallback graphemeSegments (batasannya di sana). */
export function truncateCodeUnits(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (const part of graphemeSegments(text)) {
    const next = part.index + part.segment.length;
    if (next > max) break;
    end = next;
  }
  return text.slice(0, end);
}

/** TextTruncate (slice43): AtEnd memotong di batas kata bila
 * mungkin, SplitWord memotong di tengah kata; grapheme berlebih
 * diganti "...". Kapasitas dari estimasi lebar glyph yang sama
 * dengan TextScaled (0.56*fontSize), bukan metrik font asli.
 * Wrapped: simulasi greedy word-wrap; baris eksplisit dihitung.
 * Mengembalikan teks tampil, apakah terpotong, dan
 * sourceIndices: indeks grapheme SUMBER yang dipertahankan
 * (tanpa ellipsis), dibawa lewat wrapping. Count prefix saja
 * tidak cukup: break paksa kata panjang adalah newline
 * sintetik tanpa grapheme sumber (Dot PR111 R1: a-g, bukan
 * a-h), dan wrapper membuang leading space sehingga budget
 * count ke span asli mempertahankan spasi + kehilangan glyph
 * berikutnya (Dot PR111 R2). Break word-wrap (spasi) dan
 * newline eksplisit adalah grapheme sumber yang dipertahankan.
 * CRLF/CR adalah SATU break eksplisit setara LF (Dot PR111
 * R3): grapheme cluster "\r\n" tidak boleh jadi isi baris
 * (break dobel) atau terhitung dua baris; display dinormalisasi
 * ke "\n" supaya plain/rich/tinggi ekuivalen LF. Fallback
 * graphemeSegments tanpa Intl.Segmenter ikut coalesce CRLF
 * (R4) supaya ekuivalensi sama di lingkungan tanpa Segmenter. */
const BREAK_GRAPHEMES = new Set(['\n', '\r', '\r\n']);
export function normalizeBreaks(text: string): string {
  return text.replace(/\r\n|\r/g, '\n');
}
export function truncateDisplayText(
  text: string,
  mode: string,
  perLine: number,
  maxLines: number,
  wrapped: boolean,
  // Lebar tampil per grapheme sumber (P3 PR117): default 1;
  // grapheme di span <uppercase> bisa mengembang saat render
  // (ß -> "SS" = 2 unit) sehingga budget baris/ellipsis harus
  // memakai lebar tampil, bukan jumlah grapheme sumber.
  // Indeks sumber (typewriter/span) tetap per grapheme.
  displayWidths?: readonly number[],
): {
  text: string; truncated: boolean;
  sourceKeep: number; sourceIndices: number[];
} {
  const allIndices = graphemeParts(text).map((_, i) => i);
  if (mode !== 'AtEnd' && mode !== 'SplitWord') {
    return {
      text: normalizeBreaks(text), truncated: false,
      sourceKeep: allIndices.length, sourceIndices: allIndices,
    };
  }
  const width = Math.max(0, Math.floor(perLine));
  const height = Math.max(1, Math.floor(maxLines));
  if (width === 0) {
    return {
      text: '', truncated: text.length > 0,
      sourceKeep: 0, sourceIndices: [],
    };
  }
  type Part = { g: string; src: number; w: number };
  type Line = { parts: Part[]; breakSrc: number | null };
  const partWidth = (src: number): number => {
    const w = displayWidths?.[src];
    return typeof w === 'number' && Number.isFinite(w)
      ? Math.max(1, Math.floor(w)) : 1;
  };
  const partsWidth = (parts: Part[]): number =>
    parts.reduce((sum, part) => sum + part.w, 0);
  const sourceParts: Part[] = graphemeParts(text)
    .map((g, src) => ({ g, src, w: partWidth(src) }));
  // Segmen eksplisit + indeks grapheme newline pemisahnya.
  const explicits: Array<{ parts: Part[]; breakSrc: number | null }> =
    [{ parts: [], breakSrc: null }];
  for (const part of sourceParts) {
    if (BREAK_GRAPHEMES.has(part.g)) {
      explicits.push({ parts: [], breakSrc: part.src });
    } else {
      explicits[explicits.length - 1]!.parts.push(part);
    }
  }
  const lines: Line[] = [];
  for (const explicit of explicits) {
    if (!wrapped) {
      lines.push({
        parts: explicit.parts, breakSrc: explicit.breakSrc,
      });
      continue;
    }
    // Kata = run antar-spasi tunggal; separator dicatat
    // indeks sumbernya supaya spasi yang dibuang wrapper
    // (leading space saat current kosong) tidak terhitung.
    const words: Part[][] = [[]];
    const separators: number[] = [];
    for (const part of explicit.parts) {
      if (part.g === ' ') {
        separators.push(part.src);
        words.push([]);
      } else {
        words[words.length - 1]!.push(part);
      }
    }
    let current: Part[] = [];
    let currentBreak: number | null = explicit.breakSrc;
    words.forEach((word, wordIndex) => {
      const sepSrc = wordIndex > 0
        ? separators[wordIndex - 1]! : null;
      if (partsWidth(word) > width) {
        if (current.length > 0) {
          lines.push({ parts: current, breakSrc: currentBreak });
          current = [];
          // Spasi sebelum kata panjang adalah grapheme sumber.
          currentBreak = sepSrc;
        }
        // Pecah kata per lebar tampil kumulatif; grapheme
        // tunggal yang lebih lebar dari baris tetap utuh
        // sendirian (overflow ditangani ellipsis di bawah).
        const chunks: Part[][] = [[]];
        let chunkWidth = 0;
        for (const part of word) {
          const chunk = chunks[chunks.length - 1]!;
          if (chunk.length > 0 && chunkWidth + part.w > width) {
            chunks.push([part]);
            chunkWidth = part.w;
          } else {
            chunk.push(part);
            chunkWidth += part.w;
          }
        }
        chunks.forEach((chunk, i) => {
          const chunkBreak = i === 0 ? currentBreak : null;
          if (i < chunks.length - 1) {
            lines.push({ parts: chunk, breakSrc: chunkBreak });
          } else {
            current = chunk;
            currentBreak = chunkBreak;
          }
        });
        return;
      }
      const candidate = current.length > 0
        ? [...current, { g: ' ', src: sepSrc!, w: 1 }, ...word]
        : word;
      if (partsWidth(candidate) <= width) {
        current = candidate;
      } else {
        lines.push({ parts: current, breakSrc: currentBreak });
        current = word;
        // Break word-wrap menggantikan spasi sumber.
        currentBreak = sepSrc;
      }
    });
    lines.push({ parts: current, breakSrc: currentBreak });
  }
  const lineText = (line: Line): string =>
    line.parts.map((part) => part.g).join('');
  const overflowAt = lines.findIndex(
    (line) => partsWidth(line.parts) > width);
  if (overflowAt < 0 && lines.length <= height) {
    return {
      text: normalizeBreaks(text), truncated: false,
      sourceKeep: allIndices.length, sourceIndices: allIndices,
    };
  }
  const keepCount = overflowAt >= 0 && overflowAt < height
    ? overflowAt + 1 : height;
  const kept = lines.slice(0, keepCount);
  const sourceIndicesFor = (lastKeep: number): number[] =>
    kept.flatMap((line, i) => [
      ...(i > 0 && line.breakSrc !== null ? [line.breakSrc] : []),
      ...line.parts
        .slice(0, i < kept.length - 1 ? line.parts.length : lastKeep)
        .map((part) => part.src),
    ]);
  if (width < 3) {
    const display = kept.map((line, i) => i < kept.length - 1
      ? lineText(line) : '.'.repeat(width));
    const sourceIndices = sourceIndicesFor(0);
    return {
      text: display.join('\n'), truncated: true,
      sourceKeep: sourceIndices.length, sourceIndices,
    };
  }
  const budget = width - 3;
  const lastParts = kept[kept.length - 1]?.parts ?? [];
  // Keep grapheme sumber selama lebar tampil kumulatif
  // muat budget; grapheme mengembang (ß -> SS) memakan
  // 2 unit sehingga tidak lolos clip tanpa marker.
  let keptParts: Part[] = [];
  let keptWidth = 0;
  for (const part of lastParts) {
    if (keptWidth + part.w > budget) break;
    keptParts.push(part);
    keptWidth += part.w;
  }
  if (mode === 'AtEnd' && keptParts.length < lastParts.length
      && lastParts[keptParts.length]?.g !== ' '
      && keptParts[keptParts.length - 1]?.g !== ' ') {
    const boundary = keptParts.map((part) => part.g)
      .lastIndexOf(' ');
    if (boundary > 0) keptParts = keptParts.slice(0, boundary);
  }
  while (keptParts[keptParts.length - 1]?.g === ' ') {
    keptParts = keptParts.slice(0, -1);
  }
  const cut = keptParts.map((part) => part.g).join('');
  const display = kept.map((line, i) => i < kept.length - 1
    ? lineText(line) : `${cut}...`);
  const sourceIndices = sourceIndicesFor(keptParts.length);
  return {
    text: display.join('\n'), truncated: true,
    sourceKeep: sourceIndices.length, sourceIndices,
  };
}

/** Lebar tampil per grapheme sumber untuk budget truncation
 * (P3 PR117): grapheme yang tumpang-tindih span <uppercase>
 * dihitung dari hasil transformasinya (ß -> "SS" = 2,
 * ligatur ﬁ -> "FI" = 2); selain itu 1. Grapheme melintasi
 * markup dihitung utuh sebagai uppercase bila ada bagiannya
 * di span uppercase (aproksimasi konservatif). Indeks tetap
 * grapheme sumber supaya typewriter/span tidak bergeser. */
export function transformedDisplayWidths(
  spans: RichTextSpan[],
): number[] {
  const combined = spans.map((span) => span.text).join('');
  const segments = graphemeSegments(combined);
  // Tanpa span uppercase semua lebar 1: skip scan range
  // (P3 PR118, hasil dipakai hanya budget truncation).
  if (!spans.some((span) => span.uppercase)) {
    return segments.map(() => 1);
  }
  const ranges: Array<{ start: number; end: number }> = [];
  let offset = 0;
  for (const span of spans) {
    ranges.push({ start: offset, end: offset + span.text.length });
    offset += span.text.length;
  }
  // Cursor span monoton (P3 PR118): segment.index tidak
  // pernah mundur, span yang sudah lewat tidak dipindai
  // lagi. Scan semua span per grapheme = O(grapheme x
  // span); cursor + span tumpang-tindih saja =
  // O(grapheme + span).
  let cursor = 0;
  return segments.map((segment) => {
    const segEnd = segment.index + segment.segment.length;
    while (cursor < ranges.length
        && ranges[cursor]!.end <= segment.index) cursor++;
    let uppercase = false;
    for (let i = cursor; i < ranges.length
        && ranges[i]!.start < segEnd; i++) {
      if (spans[i]!.uppercase) { uppercase = true; break; }
    }
    return uppercase
      ? Math.max(1, graphemeCount(segment.segment.toUpperCase()))
      : 1;
  });
}

/** Rekonstruksi span RichText dari indeks grapheme sumber yang
 * dipertahankan (bukan prefix count): grapheme yang dibuang
 * wrapper (leading space) hilang, glyph sesudahnya tetap ada,
 * styling span asal dipertahankan. Segmentasi sekali atas teks
 * gabungan; grapheme melintasi markup utuh per potongan span. */
export function retainRichTextSpans(
  spans: RichTextSpan[], indices: ReadonlySet<number>,
): RichTextSpan[] {
  const combined = spans.map((span) => span.text).join('');
  const segments = graphemeSegments(combined);
  const ranges: Array<{ start: number; end: number }> = [];
  let offset = 0;
  for (const span of spans) {
    ranges.push({ start: offset, end: offset + span.text.length });
    offset += span.text.length;
  }
  const visible: RichTextSpan[] = [];
  let lastSpanIndex = -1;
  // Cursor span monoton (P3 PR111): segStart tidak pernah
  // mundur, jadi span yang sudah lewat tidak dipindai lagi.
  // Scan semua span per grapheme = O(grapheme x span);
  // cursor + span tumpang-tindih saja = O(grapheme + span).
  let cursor = 0;
  segments.forEach((segment, ordinal) => {
    if (!indices.has(ordinal)) return;
    const segStart = segment.index;
    const segEnd = segStart + segment.segment.length;
    while (cursor < ranges.length
        && ranges[cursor]!.end <= segStart) cursor++;
    // Break CRLF/CR dinormalisasi satu "\n" di potongan span
    // pertama; sisa grapheme yang melintasi markup dibuang
    // supaya tidak jadi break dobel (Dot PR111 R3).
    let breakEmitted = false;
    for (let spanIndex = cursor; spanIndex < ranges.length
        && ranges[spanIndex]!.start < segEnd; spanIndex++) {
      const span = spans[spanIndex]!;
      const range = ranges[spanIndex]!;
      const start = Math.max(segStart, range.start);
      const end = Math.min(segEnd, range.end);
      if (start >= end) continue;
      let piece = combined.slice(start, end);
      if (BREAK_GRAPHEMES.has(segment.segment)) {
        if (breakEmitted) continue;
        breakEmitted = true;
        piece = '\n';
      }
      if (spanIndex === lastSpanIndex && visible.length > 0) {
        visible[visible.length - 1] = {
          ...visible[visible.length - 1]!,
          text: visible[visible.length - 1]!.text + piece,
        };
      } else {
        visible.push({ ...span, text: piece });
        lastSpanIndex = spanIndex;
      }
    }
  });
  return visible;
}

/** Potong span RichText ke maks N grapheme teks terlihat gabungan.
 * Segmentasi sekali atas teks gabungan, lalu boundary UTF-16
 * dipetakan balik ke span: grapheme yang melintasi markup
 * (e + combining accent, emoji ZWJ, pasangan regional-indicator)
 * utuh di kedua span, bukan terpotong per-span. */
/** Normalisasi break span ke LF; CRLF yang melintasi markup
 * ("\r" akhir span + "\n" awal span berikutnya) jadi satu
 * "\n", bukan dua (Dot PR111 R3). */
function normalizeSpanBreaks(spans: RichTextSpan[]): RichTextSpan[] {
  const out: RichTextSpan[] = [];
  let prevEndedCr = false;
  for (const span of spans) {
    let text = span.text;
    if (prevEndedCr && text.startsWith('\n')) text = text.slice(1);
    prevEndedCr = span.text.endsWith('\r');
    text = normalizeBreaks(text);
    if (text.length > 0) out.push({ ...span, text });
  }
  return out;
}

export function truncateRichTextSpans(
  spans: RichTextSpan[], max: number,
): RichTextSpan[] {
  if (!Number.isFinite(max) || max < 0) {
    return normalizeSpanBreaks(spans);
  }
  const limit = Math.floor(max);
  if (limit === 0) return [];
  const combined = spans.map((span) => span.text).join('');
  const parts = graphemeSegments(combined);
  if (parts.length <= limit) return normalizeSpanBreaks(spans);
  const cutoff = parts[limit]!.index;
  const visible: RichTextSpan[] = [];
  let start = 0;
  for (const span of spans) {
    const end = start + span.text.length;
    if (start < cutoff) {
      const text = span.text.slice(0, Math.min(end, cutoff) - start);
      if (text.length > 0) visible.push({ ...span, text });
    }
    start = end;
  }
  return normalizeSpanBreaks(visible);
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
  smallCaps?: boolean;
  uppercase?: boolean;
  markColor?: string;
  markTransparency?: number;
  color?: string;
  size?: number;
  weight?: number;
  transparency?: number;
  face?: string;
  strokeColor?: string;
  strokeThickness?: number;
  strokeTransparency?: number;
}

/** Parser atribut tag RichText state-machine sadar quote
 *  (slice30, dipakai <font> + <stroke> slice31): hanya nama
 *  atribut level atas yang dihitung; isi nilai ter-quote
 *  atribut lain tidak menyuplai atribut apa pun. Nama token
 *  utuh termasuk awalan '_' '.' ':' '-' — data_weight,
 *  _weight, dan :weight adalah atribut tak dikenal yang
 *  dikonsumsi beserta nilainya, bukan suffix weight yang
 *  bocor (P3 Dot PR97). Duplikat: yang pertama menang. */
function parseTagAttrs(raw: string): Map<string, string> {
  const parsed = new Map<string, string>();
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /[\s/]/.test(raw[i]!)) i++;
    const nameMatch = /^[:_A-Za-z.-][A-Za-z0-9_.:-]*/
      .exec(raw.slice(i));
    if (!nameMatch) { i++; continue; }
    const name = nameMatch[0].toLowerCase();
    i += nameMatch[0].length;
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    if (raw[i] !== '=') continue;
    i++;
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    let value: string;
    const quote = raw[i];
    if (quote === '"' || quote === "'") {
      const end = raw.indexOf(quote, i + 1);
      value = end === -1 ? raw.slice(i + 1) : raw.slice(i + 1, end);
      i = end === -1 ? raw.length : end + 1;
    } else {
      const valueMatch = /^[^\s/>]+/.exec(raw.slice(i));
      value = valueMatch?.[0] ?? '';
      i += value.length;
    }
    if (!parsed.has(name)) parsed.set(name, value);
  }
  return parsed;
}

/** Warna stroke RichText (#hex / rgb()) + alpha -> rgba CSS.
 *  Null bila format tidak valid. */
function strokeColorCss(color: string, alpha: number): string | null {
  const hex = /^#([0-9a-fA-F]{6})$/.exec(color);
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/
    .exec(color);
  const parts = hex
    ? [0, 2, 4].map((o) => parseInt(hex[1]!.slice(o, o + 2), 16))
    : rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
  if (!parts || parts.some((v) => v > 255)) return null;
  return `rgba(${parts[0]},${parts[1]},${parts[2]},${alpha})`;
}

/**
 * Parser RichText Roblox subset aman (V9): <b> <i> <u> <s>
 * <sc>/<smallcaps> <uppercase>/<uc> <mark color transparency>
 * <font color size weight transparency face>
 * <stroke color thickness transparency> <!-- --> <br/>.
 * Komentar resmi Roblox <!-- ... --> tidak dirender dan
 * isinya tidak di-decode/digayakan (P2 Dot PR99);
 * <comment> bukan tag resmi, jadi teks literal. Nama tag
 * harus diakhiri delimiter legal (spasi, '/', '>') — tag
 * near-prefix seperti <sc-note> bukan <sc> dan tidak bergaya.
 * Teks selalu masuk DOM lewat textContent span — tidak pernah
 * innerHTML, jadi markup script game tidak bisa menyuntik HTML.
 */
export function parseRichText(input: string): RichTextSpan[] {
  const spans: RichTextSpan[] = [];
  // Italic eksplisit (<i>) terpisah dari italic tersirat
  // face efektif (SourceSansItalic): face nested lain
  // menimpa yang tersirat dan pulih sesudahnya, <i> tetap
  // (P3 Dot PR98).
  type Style = Omit<RichTextSpan, 'text' | 'italic'>
    & { italicExplicit?: boolean };
  // Slice33: tiap entri stack membawa nama tag pembukanya
  // agar closing tag hanya menutup tag yang cocok (sebelumnya
  // pop buta: </i> bisa melepas <b>). Closing tak cocok /
  // tanpa pembuka diabaikan; closing yang cocok dengan tag
  // luar ikut menutup tag dalam yang belum tertutup.
  const stack: { tag: string; style: Style }[] = [
    { tag: '', style: {} },
  ];
  // Index keberadaan closing (P3 Dot PR100): posisi stack
  // per nama tag, agar closing tak cocok/tanpa pembuka
  // langsung diabaikan tanpa scan, dan closing cocok
  // tahu indeks terdalamnya. Dirawat saat push/truncate.
  const openIndex = new Map<string, number[]>();
  const truncateStack = (length: number): void => {
    for (let i = stack.length - 1; i >= length; i--) {
      const positions = openIndex.get(stack[i]!.tag)!;
      positions.pop();
      if (!positions.length) openIndex.delete(stack[i]!.tag);
    }
    stack.length = length;
  };
  const currentSpan = (text: string): RichTextSpan => {
    const { italicExplicit, ...style } =
      stack[stack.length - 1]!.style;
    return {
      ...style,
      ...(italicExplicit || style.face === 'SourceSansItalic'
        ? { italic: true } : {}),
      text,
    };
  };
  // Bagian atribut sadar quote: '>' di dalam nilai ter-quote
  // tidak mengakhiri tag lebih awal.
  // Alternatif pertama: komentar resmi <!-- ... --> satu
  // token non-visual (belum tertutup menyembunyikan sisa);
  // tag/entitas di dalamnya tidak pernah diparse.
  const token = new RegExp(
    '<!--[\\s\\S]*?(?:-->|$)'
    + '|<(/?)(uppercase|smallcaps|mark|font|stroke|sc|uc|br|b|i|u|s)'
    + '(?=[\\s/>])'
    + '((?:[^>"\']|"[^"]*"|\'[^\']*\')*)>|([^<]+)|<', 'gi');
  let match: RegExpExecArray | null;
  // Entitas satu lintasan (slice35): bernama + numerik
  // desimal/hex (&#65; &#x41;). Satu lintasan agar
  // &amp;#65; jadi literal &#65;, bukan 'A'. Codepoint
  // invalid (0, surrogate, > U+10FFFF) tetap literal.
  const decode = (text: string): string => text.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g,
    (whole, body: string) => {
      if (body.startsWith('#')) {
        const cp = body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        return cp >= 1 && cp <= 0x10ffff
          && !(cp >= 0xd800 && cp <= 0xdfff)
          ? String.fromCodePoint(cp) : whole;
      }
      return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[
        body as 'lt' | 'gt' | 'quot' | 'apos' | 'amp'];
    },
  );
  while ((match = token.exec(input)) !== null) {
    const [, closing, tagRaw, attrs, text] = match;
    if (text !== undefined) {
      const decoded = decode(text);
      if (decoded) spans.push(currentSpan(decoded));
      continue;
    }
    if (!tagRaw) {
      // Token komentar resmi (non-visual) atau '<' liar:
      // bedakan dari match utuh, bukan grup.
      if (!match[0].startsWith('<!--')) {
        spans.push(currentSpan('<'));
      }
      continue;
    }
    const tag = tagRaw.toLowerCase();
    if (tag === 'br') {
      // <br> void (P3 Dot PR100): hanya bentuk pembuka /
      // self-closing <br/> yang newline; </br> bukan
      // newline dan tidak menutup apa pun.
      if (!closing) spans.push(currentSpan('\n'));
      continue;
    }
    if (closing) {
      const positions = openIndex.get(tag);
      if (positions?.length) {
        truncateStack(positions[positions.length - 1]!);
      }
      continue;
    }
    // Slice34: tag self-closing non-br (<b/>, <font .../>)
    // elemen kosong: tidak membuka gaya untuk teks sesudah.
    // Slash penutup harus di luar quote (nilai atribut yang
    // berakhir '/' di dalam quote bukan self-closing).
    {
      const raw = attrs ?? '';
      let quote = '';
      let lastOutside = '';
      for (const ch of raw) {
        if (quote) { if (ch === quote) quote = ''; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (!/\s/.test(ch)) lastOutside = ch;
      }
      if (lastOutside === '/') continue;
    }
    const next = { ...stack[stack.length - 1]!.style };
    if (tag === 'b') {
      next.bold = true;
      delete next.weight;
    }
    if (tag === 'i') next.italicExplicit = true;
    if (tag === 'u') next.underline = true;
    if (tag === 's') next.strike = true;
    if (tag === 'sc' || tag === 'smallcaps') {
      next.smallCaps = true;
    }
    if (tag === 'uc' || tag === 'uppercase') {
      next.uppercase = true;
    }
    if (tag === 'mark') {
      // Slice47: <mark color transparency> highlight latar
      // span; parsial menimpa per-field, invalid diabaikan
      // (warisan selamat, pola stroke).
      const parsed = parseTagAttrs(attrs ?? '');
      const color = parsed.get('color');
      if (color && strokeColorCss(color, 1)) {
        next.markColor = color;
      }
      const transparency = parsed.get('transparency');
      if (transparency !== undefined
        && /^-?\d+(?:\.\d+)?$/.test(transparency)) {
        next.markTransparency = Math.min(
          1, Math.max(0, Number(transparency)),
        );
      }
    }
    if (tag === 'font') {
      const parsed = parseTagAttrs(attrs ?? '');
      const attr = (name: string) => parsed.get(name);
      const color = attr('color');
      if (color && /^#[0-9a-fA-F]{3,8}$/.test(color)) {
        next.color = color;
      }
      const size = attr('size');
      if (size && /^\d+(?:\.\d+)?$/.test(size)) {
        next.size = Number(size);
      }
      const weightRaw = attr('weight');
      // Map, bukan object literal: weight="constructor" /
      // "toString" tidak boleh resolve ke properti warisan
      // Object.prototype (bold warisan harus selamat).
      const weightNames = new Map<string, number>([
        ['thin', 100], ['extralight', 200], ['light', 300],
        ['regular', 400], ['medium', 500], ['semibold', 600],
        ['bold', 700], ['extrabold', 800], ['heavy', 900],
      ]);
      const weight = weightRaw === undefined
        ? undefined
        : weightNames.get(weightRaw.toLowerCase())
          ?? (/^[1-9]00$/.test(weightRaw)
            ? Number(weightRaw) : undefined);
      if (weight !== undefined) {
        next.weight = weight;
        delete next.bold;
      }
      const transparency = attr('transparency');
      if (transparency !== undefined
        && /^-?\d+(?:\.\d+)?$/.test(transparency)) {
        next.transparency = Math.min(
          1, Math.max(0, Number(transparency)),
        );
      }
      // Slice30 + P2 Dot PR97: <font face> hanya di-assign
      // bila nama enum Roblox yang didukung resolver lokal;
      // token alfanumerik tak dikenal (NotAFont) diabaikan
      // agar face warisan tidak tertimpa fallback.
      const face = attr('face');
      if (face && SUPPORTED_FACES.has(face)) {
        next.face = face;
        // Italic tersirat SourceSansItalic dihitung dari
        // face efektif di currentSpan (P3 Dot PR97/PR98).
      }
    }
    if (tag === 'stroke') {
      // Slice31: <stroke color thickness/th transparency/tr>
      // (joins/sizing diabaikan — aproksimasi CSS). Atribut
      // invalid diabaikan, warisan stroke luar selamat;
      // parsial menimpa per-field.
      const parsed = parseTagAttrs(attrs ?? '');
      const color = parsed.get('color');
      if (color && strokeColorCss(color, 1)) {
        next.strokeColor = color;
      }
      const thickness = parsed.get('thickness') ?? parsed.get('th');
      if (thickness !== undefined
        && /^\d+(?:\.\d+)?$/.test(thickness)) {
        next.strokeThickness = Math.min(10, Number(thickness));
      }
      const transparency = parsed.get('transparency')
        ?? parsed.get('tr');
      if (transparency !== undefined
        && /^-?\d+(?:\.\d+)?$/.test(transparency)) {
        next.strokeTransparency = Math.min(
          1, Math.max(0, Number(transparency)),
        );
      }
    }
    const positions = openIndex.get(tag) ?? [];
    positions.push(stack.length);
    openIndex.set(tag, positions);
    stack.push({ tag, style: next });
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

export interface ViewportPolygon {
  points: Array<[number, number]>;
  fill: string;
  depth: number;
  partId: string;
}

/**
 * Poligon ViewportFrame (ADR-0054): proyeksi perspektif kotak
 * part (Ball = poligon lingkaran menghadap kamera), shading
 * Ambient + LightColor x diffuse LightDirection, tint
 * ImageColor3, alpha ImageTransparency x Transparency part.
 * Urutan painter jauh -> dekat, deterministik (depth lalu id).
 * Kamera absen = auto-frame bbox part. Murni untuk tes/proof.
 */
export function viewportPolygons(
  node: GuiNode,
  width: number,
  height: number,
): ViewportPolygon[] {
  const scene = node.viewport;
  if (!scene || width <= 0 || height <= 0) return [];
  const parts = scene.parts.filter((part) => part.transparency < 1);
  if (parts.length === 0) return [];
  type V3 = [number, number, number];
  const sub = (a: V3, b: V3): V3 =>
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm = (a: V3): V3 => {
    const len = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / len, a[1] / len, a[2] / len];
  };
  let cameraPos: V3;
  let right: V3;
  let up: V3;
  let forward: V3;
  let fov = 70;
  if (scene.camera) {
    cameraPos = scene.camera.position;
    const r = scene.camera.rotation;
    right = norm([r[0] ?? 1, r[3] ?? 0, r[6] ?? 0]);
    up = norm([r[1] ?? 0, r[4] ?? 1, r[7] ?? 0]);
    forward = norm([-(r[2] ?? 0), -(r[5] ?? 0), -(r[8] ?? 1)]);
    fov = Math.min(120, Math.max(1, scene.camera.fieldOfView || 70));
  } else {
    const center: V3 = [0, 0, 0];
    for (const part of parts) {
      center[0] += part.position[0] / parts.length;
      center[1] += part.position[1] / parts.length;
      center[2] += part.position[2] / parts.length;
    }
    let radius = 1;
    for (const part of parts) {
      radius = Math.max(radius,
        Math.hypot(...sub(part.position, center)) +
        Math.hypot(part.size[0], part.size[1], part.size[2]) / 2);
    }
    const dist = radius / Math.tan((fov * Math.PI / 180) / 2) * 1.15;
    const dir = norm([1, 0.55, 1]);
    cameraPos = [
      center[0] + dir[0] * dist,
      center[1] + dir[1] * dist,
      center[2] + dir[2] * dist,
    ];
    forward = norm(sub(center, cameraPos));
    right = norm(cross(forward, [0, 1, 0]));
    up = cross(right, forward);
  }
  const focal = (height / 2) / Math.tan((fov * Math.PI / 180) / 2);
  const project = (point: V3): [number, number, number] | null => {
    const rel = sub(point, cameraPos);
    const depth = dot(rel, forward);
    if (depth <= 0.05) return null;
    return [
      width / 2 + dot(rel, right) * focal / depth,
      height / 2 - dot(rel, up) * focal / depth,
      depth,
    ];
  };
  const ambient = typed(node.props.Ambient) ?? [0.78, 0.78, 0.78];
  const light = typed(node.props.LightColor) ?? [0.55, 0.55, 0.55];
  const lightDirRaw = vec3(node.props.LightDirection);
  const lightLen = Math.hypot(
    lightDirRaw[0], lightDirRaw[1], lightDirRaw[2]);
  const toLight = lightLen > 0
    ? norm([-lightDirRaw[0], -lightDirRaw[1], -lightDirRaw[2]])
    : norm([1, 1, 1]);
  const tint = typed(node.props.ImageColor3) ?? [1, 1, 1];
  const imageAlpha = 1 - THREE.MathUtils.clamp(
    num(node.props.ImageTransparency, 0), 0, 1);
  const fillFor = (
    part: (typeof parts)[number], normal: V3,
  ): string => {
    const diffuse = Math.max(0, dot(norm(normal), toLight));
    const channel = (i: number) => Math.round(THREE.MathUtils.clamp(
      part.color[i]! * (tint[i] ?? 1) *
        ((ambient[i] ?? 0) + (light[i] ?? 0) * diffuse),
      0, 1) * 255);
    const alpha = imageAlpha *
      (1 - THREE.MathUtils.clamp(part.transparency, 0, 1));
    return `rgba(${channel(0)},${channel(1)},${channel(2)},${alpha})`;
  };
  const polygons: ViewportPolygon[] = [];
  // Indeks sudut kotak: bit x/y/z tanda sumbu lokal.
  const faces: Array<{ corners: number[]; axis: number; sign: number }> = [
    { corners: [0, 1, 3, 2], axis: 2, sign: -1 },
    { corners: [4, 6, 7, 5], axis: 2, sign: 1 },
    { corners: [0, 4, 5, 1], axis: 1, sign: -1 },
    { corners: [2, 3, 7, 6], axis: 1, sign: 1 },
    { corners: [0, 2, 6, 4], axis: 0, sign: -1 },
    { corners: [1, 5, 7, 3], axis: 0, sign: 1 },
  ];
  for (const part of parts) {
    const r = part.rotation;
    const axes: V3[] = [
      [r[0] ?? 1, r[3] ?? 0, r[6] ?? 0],
      [r[1] ?? 0, r[4] ?? 1, r[7] ?? 0],
      [r[2] ?? 0, r[5] ?? 0, r[8] ?? 1],
    ];
    if (part.shape === 'Ball' || part.className === 'Part' &&
        part.shape === 'Sphere') {
      const center = project(part.position);
      if (!center) continue;
      const radiusPx = Math.max(1,
        (Math.min(part.size[0], part.size[1]) / 2) *
        focal / center[2]);
      const points: Array<[number, number]> = [];
      for (let i = 0; i < 20; i++) {
        const angle = i / 20 * Math.PI * 2;
        points.push([
          center[0] + Math.cos(angle) * radiusPx,
          center[1] + Math.sin(angle) * radiusPx,
        ]);
      }
      polygons.push({
        points, fill: fillFor(part, norm(sub(cameraPos, part.position))),
        depth: center[2], partId: part.id,
      });
      continue;
    }
    const corners: V3[] = [];
    for (let i = 0; i < 8; i++) {
      const signs = [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1];
      const point: V3 = [...part.position];
      for (let axis = 0; axis < 3; axis++) {
        const half = part.size[axis]! / 2 * signs[axis]!;
        point[0] += axes[axis]![0] * half;
        point[1] += axes[axis]![1] * half;
        point[2] += axes[axis]![2] * half;
      }
      corners.push(point);
    }
    for (const face of faces) {
      const axisVec = axes[face.axis]!;
      const normal: V3 = [
        axisVec[0] * face.sign, axisVec[1] * face.sign,
        axisVec[2] * face.sign,
      ];
      // Backface culling terhadap kamera.
      const faceCenter = corners[face.corners[0]!]!;
      if (dot(normal, sub(cameraPos, faceCenter)) <= 0) continue;
      // Clip poligon muka terhadap near plane (depth>0.05)
      // Sutherland-Hodgman di ruang kamera: muka yang
      // menyeberang near plane tetap tergambar sebagian.
      let clipped: V3[] = face.corners.map((index) => corners[index]!);
      const depthOf = (point: V3) =>
        dot(sub(point, cameraPos), forward);
      const clippedOut: V3[] = [];
      for (let i = 0; i < clipped.length; i++) {
        const current = clipped[i]!;
        const previous = clipped[(i + clipped.length - 1) % clipped.length]!;
        const currentDepth = depthOf(current);
        const previousDepth = depthOf(previous);
        const currentIn = currentDepth > 0.06;
        const previousIn = previousDepth > 0.06;
        if (currentIn !== previousIn) {
          const t = (0.06 - previousDepth) /
            (currentDepth - previousDepth);
          clippedOut.push([
            previous[0] + (current[0] - previous[0]) * t,
            previous[1] + (current[1] - previous[1]) * t,
            previous[2] + (current[2] - previous[2]) * t,
          ]);
        }
        if (currentIn) clippedOut.push(current);
      }
      clipped = clippedOut;
      if (clipped.length < 3) continue;
      const projected = clipped.map((point) => project(point));
      if (projected.some((point) => point === null)) continue;
      const points = projected.map(
        (point) => [point![0], point![1]] as [number, number]);
      const depth = projected.reduce(
        (sum, point) => sum + point![2], 0) / projected.length;
      polygons.push({
        points, fill: fillFor(part, normal), depth, partId: part.id,
      });
    }
  }
  polygons.sort((a, b) => b.depth - a.depth ||
    (a.partId < b.partId ? -1 : a.partId > b.partId ? 1 : 0));
  return polygons;
}

export class DomHud {
  /** Urutan instance untuk id filter SVG unik antar-DomHud
   * (url(#id) resolusi dokumen-global, bukan per-root). */
  private static nextHudSeq = 0;
  private readonly hudSeq = ++DomHud.nextHudSeq;
  readonly root: HTMLElement;
  private readonly elements = new Map<string, ElementRecord>();
  /** Def filter tint per kind:instance id (slice25/26):
   * feColorMatrix diagonal GroupColor3/ImageColor3, alpha utuh. */
  private readonly tintFilters = new Map<string, {
    filterId: string;
    filterEl: Element;
    matrixEl: Element;
  }>();
  private filterDefs: Element | null = null;
  private nextFilterSeq = 0;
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
  readonly stats = {
    updates: 0, created: 0, removed: 0, clicks: 0,
    pointerEvents: 0, textBoxEvents: 0, scrollEvents: 0,
    viewportDraws: 0, viewportParts: 0,
  };
  /** State interaksi per instance (ADR-0054): hover/pressed
   * ImageButton, urutan pointer, fokus TextBox, seq fokus
   * Luau terakhir, CanvasPosition authored terakhir. */
  private readonly guiState = new Map<string, {
    hover: boolean; pressed: boolean;
    /** Click browser yang harus ditekan: fase click sudah
     * disintesis di pointerup (Dot PR128 R3). */
    clickSuppress: number;
    focused: boolean; enterBlur: boolean; focusSeq: number;
    authoredCanvas: [number, number] | null;
    reportedCanvas: Array<[number, number]>;
    reportedTexts: string[];
    reportedScrollCount: number; reportedTextCount: number;
    pointerDown: boolean; pointerIds: Set<number>;
    /** Ownership MouseButton2 per pointerId (slice57):
     * chord kiri+kanan satu mouse berbagi pointerId, jadi
     * terminal kanan tidak boleh mengakhiri drag kiri. */
    pointer2Ids: Set<number>;
    /** Mask buttons mouse terakhir teramati per pointerId
     * (bit1 kiri, bit2 kanan; Dot PR129 R1): browser hanya
     * mengirim pointerdown saat mask 0->nonnol dan
     * pointerup saat kembali ke nol, tombol chord tambahan
     * terlihat sebagai edge mask pada pointermove. */
    buttonMask: Map<number, number>;
    /** Posisi down per pointerId: click sintetis sentuh
     * hanya untuk tap, swipe yang berakhir masih dalam
     * rect tombol tinggi bukan Activated (Dot PR128 R4).
     * maxDist = jarak terjauh selama gesture (P3 Dot
     * PR128 R5): menjauh lalu kembali ke titik awal tetap
     * bukan tap. timeStamp down untuk batas durasi
     * TouchTap slice58 (<=0,5 dtk bila tersedia). */
    downPos: Map<number, {
      x: number; y: number; touch: boolean; maxDist: number;
      timeStamp: number | null;
    }>;
    /** Baseline delta move per pointerId (Dot PR128 P2):
     *  dua jari satu elemen tidak saling mengotori delta. */
    lastMove: Map<number, [number, number]>;
    preserveFocus: boolean;
    preservedValue: string;
    expectedEcho: [number, number] | null;
    preservedOldText: string; preservePending: boolean;
    viewportKey: string; lastReportedText: string;
    /** Teks backing penuh TextBox (P2 Dot PR120): editor
     * unfocused menampilkan cap MaxVisibleGraphemes, fokus
     * memulihkan backing ini utuh (kursor/seleksi ikut). */
    textBacking: string;
    /** Seq authored script terakhir yang sudah diterapkan/
     *  dilewati host (Dot PR84): terpisah dari seq ack laporan
     *  pengguna, supaya reset script ke nilai authored lama
     *  pada turn yang sama dengan ack tetap diterapkan. */
    appliedCanvasAuthoredSeq: number | null;
    appliedTextAuthoredSeq: number | null;
    /** CanvasPosition authored yang belum tercapai (hidden/
     *  ter-clamp extent): dicoba lagi sesudah extent spacer
     *  dimaterialisasi pada layout berikutnya; scroll
     *  pengguna membatalkannya (pengguna mengambil alih). */
    pendingCanvas: [number, number] | null;
    /** ScrollingFrame page-controlled: target scroll
     *  halaman efektif; scroll pengguna snap balik. */
    pageScroll: [number, number] | null;
    /** VerticalScrollBarPosition Left (Dot PR125 R1 P2):
     *  direction rtl membuat scrollLeft DOM negatif dari
     *  asal kanan; konten digeser -scrollShiftX supaya
     *  CanvasPosition authored X = scrollLeft + shift. */
    scrollShiftX: number;
    preservedSelection: [number | null, number | null, string | null];
  }>();
  private readonly viewportCanvases = new Map<string, HTMLElement>();
  /** Ukuran natural aset lokal untuk nine-slice (slice50):
   *  inset kanan/bawah SliceCenter = natural - Rect.Max,
   *  tidak diketahui sinkron dari URL. State eksplisit per
   *  URL (Dot PR122): pending / ukuran / failed+sejak kapan.
   *  Gagal bukan pending: dataset load-failed, dan retry
   *  hanya sesudah cooldown lewat update snapshot berikut
   *  (aset lokal bisa muncul belakangan) — snapshot berulang
   *  dalam cooldown tidak membuat request baru (no churn). */
  private readonly sliceNaturalSizes = new Map<
    string,
    | { width: number; height: number }
    | 'pending'
    | { failedAt: number }
  >();
  private static readonly SLICE_RETRY_COOLDOWN_MS = 15_000;
  /** Load aset selesai di tengah update() (onload sinkron
   *  sebagian engine): rerender ditunda sampai update
   *  selesai, bukan rekursi di tengah reconcile. */
  private updating = false;
  private sliceRerenderQueued = false;
  /** Guard ukur extent efektif scrollInset: contentSize
   *  memanggil scrollInset lagi untuk inner-nya. */
  private scrollInsetMeasuring = false;

  /** Aset slice selesai dimuat/gagal: HUD statis tanpa dirty
   *  GUI lain harus tetap beralih dari pending-size, jadi
   *  rerender scoped dari snapshot mounted terakhir — tapi
   *  hanya bila snapshot itu masih memakai URL ini sebagai
   *  ScaleType=Slice (load basi untuk gambar yang sudah
   *  diganti/dihapus tidak menghidupkan apa pun). */
  private rerenderForSliceAsset(url: string): void {
    const uses = (node: GuiNode): boolean => {
      if (IMAGE_CLASSES.has(node.className) &&
          enumName(node.props.ScaleType, 'Stretch') === 'Slice') {
        for (const key of ['Image', 'HoverImage', 'PressedImage']) {
          const image = str(node.props[key]);
          if (image && this.options.assetUrl?.(image) === url) {
            return true;
          }
        }
      }
      return node.children.some(uses);
    };
    if (![...this.snapshot.screen, ...this.snapshot.world]
      .some(uses)) return;
    if (this.updating) {
      this.sliceRerenderQueued = true;
      return;
    }
    this.update(this.snapshot, this.viewport, this.worldOverrides);
  }

  private sliceNaturalSize(
    url: string,
  ): { width: number; height: number } | null {
    const cached = this.sliceNaturalSizes.get(url);
    if (cached && cached !== 'pending' && 'width' in cached) {
      return cached;
    }
    if (cached === 'pending') return null;
    if (cached && 'failedAt' in cached &&
        Date.now() - cached.failedAt <
          DomHud.SLICE_RETRY_COOLDOWN_MS) {
      return null;
    }
    this.sliceNaturalSizes.set(url, 'pending');
    if (typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          this.sliceNaturalSizes.set(url, {
            width: img.naturalWidth, height: img.naturalHeight,
          });
        } else {
          this.sliceNaturalSizes.set(url, { failedAt: Date.now() });
        }
        this.rerenderForSliceAsset(url);
      };
      img.onerror = () => {
        this.sliceNaturalSizes.set(url, { failedAt: Date.now() });
        this.rerenderForSliceAsset(url);
      };
      img.src = url;
      // Aset ter-cache browser bisa selesai sinkron sebelum
      // onload terpasang di sebagian engine; cek langsung.
      if (img.complete && img.naturalWidth > 0 &&
          img.naturalHeight > 0) {
        const size = {
          width: img.naturalWidth, height: img.naturalHeight,
        };
        this.sliceNaturalSizes.set(url, size);
        return size;
      }
    }
    return null;
  }

  /** State aset slice untuk dataset jujur: gagal dibedakan
   *  dari pending (Dot PR122 P3). */
  private sliceAssetFailed(url: string): boolean {
    const cached = this.sliceNaturalSizes.get(url);
    return !!cached && cached !== 'pending' && 'failedAt' in cached;
  }
  /** Editor native TextBox (input/textarea) sebagai saudara
   *  anak GuiObject di dalam wrapper div TextBox (Dot PR84):
   *  input/textarea tidak bisa menampung anak ter-render,
   *  jadi label bersarang harus sibling editor, bukan anaknya. */
  private readonly textEditors = new Map<string, HTMLElement>();

  private stateFor(id: string) {
    let state = this.guiState.get(id);
    if (!state) {
      state = {
        hover: false, pressed: false, clickSuppress: 0,
        focused: false, enterBlur: false, focusSeq: 0,
        authoredCanvas: null, reportedCanvas: [], reportedTexts: [],
        reportedScrollCount: 0, reportedTextCount: 0, pointerDown: false,
        pointerIds: new Set(), pointer2Ids: new Set(),
        buttonMask: new Map(),
        downPos: new Map(),
        lastMove: new Map(),
        preserveFocus: false, preservedValue: '', expectedEcho: null,
        preservedOldText: '', preservePending: false,
        viewportKey: '', lastReportedText: '', textBacking: '',
        appliedCanvasAuthoredSeq: null,
        appliedTextAuthoredSeq: null,
        pendingCanvas: null, pageScroll: null, scrollShiftX: 0,
        preservedSelection: [null, null, null],
      };
      this.guiState.set(id, state);
    }
    return state;
  }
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

  /** Buang def filter tint satu kind:id (putih/ganti kelas/prune). */
  private dropTintFilter(key: string): void {
    const entry = this.tintFilters.get(key);
    if (!entry) return;
    entry.filterEl.remove();
    this.tintFilters.delete(key);
  }

  /**
   * CSS filter tint CanvasGroup (slice25): GroupColor3 mengalikan
   * kanal RGB seluruh grup (anak + latar sendiri) lewat
   * feColorMatrix diagonal, baris alpha identitas. Putih/missing
   * = tanpa filter (tanpa containing block/biaya raster).
   * color-interpolation-filters sRGB: perkalian kanal authored,
   * bukan linearRGB default SVG. Region diperluas 300% supaya
   * turunan overflow/bayangan tidak terpotong region default.
   */
  private groupTintFilter(node: GuiNode): string {
    if (node.className !== 'CanvasGroup') {
      this.dropTintFilter(`group:${node.id}`);
      return '';
    }
    return this.tintFilter('group', node, node.props.GroupColor3);
  }

  /** Tint ImageColor3 eksak (slice26), bukan luminansi. */
  private imageTintFilter(node: GuiNode): string {
    return this.tintFilter('image', node, node.props.ImageColor3);
  }

  private tintFilter(
    kind: 'group' | 'image', node: GuiNode,
    prop: GuiNode['props'][string] | undefined,
  ): string {
    const key = `${kind}:${node.id}`;
    const raw = typed(prop) ?? [1, 1, 1];
    const channel = (x: number | undefined) => {
      const v = typeof x === 'number' && Number.isFinite(x) ? x : 1;
      return THREE.MathUtils.clamp(v, 0, 1);
    };
    const [r, g, b] = [channel(raw[0]), channel(raw[1]), channel(raw[2])];
    if (r === 1 && g === 1 && b === 1) {
      this.dropTintFilter(key);
      return '';
    }
    const setAttr = (el: Element, name: string, value: string) => {
      if (typeof el.setAttribute === 'function') {
        el.setAttribute(name, value);
      } else {
        (el as unknown as Record<string, string>)[name] = value;
      }
    };
    const createSvg = (tag: string): Element => (
      typeof document.createElementNS === 'function'
        ? document.createElementNS('http://www.w3.org/2000/svg', tag)
        : document.createElement(tag) as unknown as Element
    );
    if (!this.filterDefs) {
      const svg = createSvg('svg');
      setAttr(svg, 'width', '0');
      setAttr(svg, 'height', '0');
      setAttr(svg, 'aria-hidden', 'true');
      Object.assign((svg as HTMLElement).style, {
        position: 'absolute', width: '0', height: '0',
        overflow: 'hidden', pointerEvents: 'none',
      });
      this.root.appendChild(svg as unknown as Node);
      this.filterDefs = svg;
    }
    let entry = this.tintFilters.get(key);
    if (!entry) {
      const filterId = `rbxl-${kind}-tint-${this.hudSeq}-` +
        `${++this.nextFilterSeq}-${node.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
      const filterEl = createSvg('filter');
      setAttr(filterEl, 'id', filterId);
      setAttr(filterEl, 'x', '-100%');
      setAttr(filterEl, 'y', '-100%');
      setAttr(filterEl, 'width', '300%');
      setAttr(filterEl, 'height', '300%');
      setAttr(filterEl, 'color-interpolation-filters', 'sRGB');
      const matrixEl = createSvg('feColorMatrix');
      setAttr(matrixEl, 'type', 'matrix');
      filterEl.appendChild(matrixEl as unknown as Node);
      this.filterDefs.appendChild(filterEl as unknown as Node);
      entry = { filterId, filterEl, matrixEl };
      this.tintFilters.set(key, entry);
    }
    const f = (v: number) => String(Math.round(v * 10000) / 10000);
    setAttr(entry.matrixEl, 'values',
      `${f(r)} 0 0 0 0 0 ${f(g)} 0 0 0 0 0 ${f(b)} 0 0 0 0 0 1 0`);
    return `url(#${entry.filterId})`;
  }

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

  /** Editor native (input/textarea) di dalam wrapper TextBox;
   *  elementFor TextBox adalah wrapper div-nya. */
  textEditorFor(instanceId: string): HTMLElement | undefined {
    return this.textEditors.get(instanceId);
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
    this.updating = true;
    try {
      this.updateInner(snapshot, viewport, worldOverrides);
    } finally {
      this.updating = false;
    }
    // Load aset slice yang selesai di tengah update di atas
    // (onload sinkron) direrender sekali dari snapshot
    // mounted terakhir, bukan rekursi di tengah reconcile.
    if (this.sliceRerenderQueued) {
      this.sliceRerenderQueued = false;
      this.update(this.snapshot, this.viewport, this.worldOverrides);
    }
  }

  private updateInner(
    snapshot: GuiSnapshot,
    viewport: HudViewport,
    worldOverrides: ReadonlyMap<string, GuiWorldOverride>,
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
      // appendChild elemen yang sudah di parent yang sama
      // memindahkan node DOM dan mem-blur TextBox fokus;
      // pindah akar pun lewat moveElement (guard fokus logis).
      if (el.parentElement !== this.root) {
        this.moveElement(el, () => this.root.appendChild(el));
      }
      el.dataset.zIndexBehavior = this.zIndexBehavior(node);
      Object.assign(el.style, {
        position: 'absolute', inset: '0', pointerEvents: 'none',
        display: this.screenVisible && bool(node.props.Enabled, true) ? 'block' : 'none',
        zIndex: String(1000 + num(node.props.DisplayOrder, 0) * 100 + index),
      });
      this.layoutChildren(node, el, viewport.width, viewport.height, seen);
    });
    for (const node of snapshot.world) {
      const el = this.ensure(node, seen);
      if (el.parentElement !== this.root) {
        this.moveElement(el, () => this.root.appendChild(el));
      }
      el.dataset.zIndexBehavior = this.zIndexBehavior(node);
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
        this.guiState.delete(id);
        this.viewportCanvases.delete(id);
        this.textEditors.delete(id);
        this.dropTintFilter(`group:${id}`);
        this.dropTintFilter(`image:${id}`);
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

  /** Buat editor native TextBox + listener-nya. Editor adalah
   *  saudara anak GuiObject di dalam wrapper (Dot PR84), bukan
   *  elemen TextBox itu sendiri. Node terkini dibaca dari
   *  record wrapper supaya listener tidak basi sesudah swap
   *  MultiLine/snapshot baru. */
  private createTextEditor(node: GuiNode): HTMLElement {
    const state = this.stateFor(node.id);
    const currentNode = () =>
      this.elements.get(node.id)?.node ?? node;
    const el = document.createElement(
      bool(node.props.MultiLine, false) ? 'textarea' : 'input');
    el.dataset.textEditor = '1';
    const input = el as HTMLInputElement;
    const report = (
      phase: 'focused' | 'text' | 'focusLost' | 'selection',
      enterPressed = false,
    ) => {
      state.lastReportedText = input.value ?? '';
      state.textBacking = input.value ?? '';
      state.reportedTextCount++;
      state.reportedTexts.push(input.value ?? '');
      if (state.reportedTexts.length > 16) {
        state.reportedTexts.shift();
      }
      this.stats.textBoxEvents++;
      const toCodepoint = (offset: number | null) =>
        offset === null ? null
          : [...(input.value ?? '').slice(0, offset)].length;
      const selStart = toCodepoint(input.selectionStart);
      const selEnd = toCodepoint(input.selectionEnd);
      const hasRange = typeof selStart === 'number' &&
        typeof selEnd === 'number' && selEnd > selStart;
      const backward = input.selectionDirection === 'backward';
      this.options.onTextBox?.(
        node.id, phase, input.value ?? '', enterPressed,
        typeof selStart === 'number'
          ? (hasRange && !backward
              ? (selEnd as number) + 1 : selStart + 1)
          : -1,
        hasRange
          ? (backward
              ? (selEnd as number) + 1 : (selStart as number) + 1)
          : -1,
      );
    };
    const onFocus = () => {
      if (state.focused) return;
      state.focused = true;
      state.enterBlur = false;
      if (state.preserveFocus) {
        // Pengganti MultiLine: bukan fokus baru, jangan
        // ClearTextOnFocus / Focused ulang. Nilai sudah
        // dipilih sekali sebelum refocus (styleObject):
        // preservedValue = draft lokal, atau teks authored
        // segar bila draft digugurkan reset script — termasuk
        // reset ke nilai identik (Dot PR84 loop2). Di sini
        // tidak menilai ulang dari kesamaan teks.
        state.preserveFocus = false;
        input.value = state.preservedValue;
        const [selStart, selEnd, selDir] = state.preservedSelection;
        if (typeof selStart === 'number' &&
            typeof selEnd === 'number' &&
            typeof input.setSelectionRange === 'function') {
          try {
            input.setSelectionRange(selStart, selEnd,
              selDir === 'backward' ? 'backward' : 'forward');
          } catch { /* seleksi tidak didukung tag ini */ }
        }
        return;
      }
      const current = currentNode();
      // Display cap MaxVisibleGraphemes hanya saat unfocused
      // (P2 Dot PR120): fokus memulihkan backing penuh
      // sebelum report, seleksi prefix dipertahankan.
      const maxGraphemes = num(
        current.props.MaxVisibleGraphemes, -1);
      if (input.value !== state.textBacking &&
          truncateGraphemes(state.textBacking, maxGraphemes)
            === input.value) {
        const selStart = input.selectionStart;
        const selEnd = input.selectionEnd;
        const selDir = input.selectionDirection;
        input.value = state.textBacking;
        if (typeof selStart === 'number' &&
            typeof selEnd === 'number' &&
            typeof input.setSelectionRange === 'function') {
          try {
            input.setSelectionRange(selStart, selEnd,
              selDir === 'backward' ? 'backward' : 'forward');
          } catch { /* seleksi tidak didukung tag ini */ }
        }
      }
      report('focused');
      if (bool(current.props.ClearTextOnFocus, true) &&
          bool(current.props.TextEditable, true) &&
          input.value !== '') {
        input.value = '';
        report('text');
      }
    };
    // focus+focusin: sebagian browser/headless hanya
    // mengirim salah satu; guard state mencegah dobel.
    el.addEventListener('focus', onFocus);
    el.addEventListener('focusin', onFocus);
    el.addEventListener('input', () => report('text'));
    el.addEventListener('select', () => {
      if (state.focused) report('selection');
    });
    el.addEventListener('keydown', (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === 'Enter' &&
          !bool(currentNode().props.MultiLine, false)) {
        state.enterBlur = true;
        if (typeof input.blur === 'function') input.blur();
        else report('focusLost', true);
      } else if (key === 'Escape') {
        if (typeof input.blur === 'function') input.blur();
      }
      event.stopPropagation();
    });
    const onBlur = () => {
      // Swap editor MultiLine: blur elemen lama bukan
      // FocusLost logis; fokus diteruskan ke pengganti.
      if (state.preservePending) return;
      if (!state.focused) return;
      state.focused = false;
      report('focusLost', state.enterBlur);
      state.enterBlur = false;
      // Sesudah report backing penuh: display unfocused
      // kembali ke cap MaxVisibleGraphemes (P2 Dot PR120).
      input.value = truncateGraphemes(
        state.textBacking,
        num(currentNode().props.MaxVisibleGraphemes, -1));
    };
    el.addEventListener('blur', onBlur);
    el.addEventListener('focusout', onBlur);
    el.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    return el;
  }

  private ensure(node: GuiNode, seen: Set<string>): HTMLElement {
    seen.add(node.id);
    // TextBox = wrapper div + editor input/textarea asli
    // sebagai saudara anak GuiObject (ADR-0054, Dot PR84);
    // MultiLine berubah -> hanya editor yang diganti, wrapper
    // dan anak bersarang (label dsb.) tetap elemen yang sama.
    const desiredTag = BUTTONS.has(node.className) ? 'button' : 'div';
    let record = this.elements.get(node.id);
    const previousText = record ? str(record.node.props.Text) : '';
    if (record && record.el.tagName.toLowerCase() !== desiredTag) {
      record.el.remove();
      this.elements.delete(node.id);
      this.textEditors.delete(node.id);
      record = undefined;
    }
    if (!record) {
      const el = document.createElement(desiredTag);
      const state = this.stateFor(node.id);
      const pointer = (
        phase: 'enter' | 'leave' | 'down' | 'up' | 'click'
          | 'cancel' | 'move' | 'tap' | 'tapEnd' | 'swipe',
        event?: PointerEvent,
        typeOverride?: string,
      ) => {
        this.stats.pointerEvents++;
        const x = event?.clientX ?? 0;
        const y = event?.clientY ?? 0;
        // Delta MouseMoved/InputChanged (slice56): dari
        // posisi move terakhir pointer ini (Dot PR128 P2:
        // baseline per pointerId, dua jari selang-seling
        // tidak meloncat); enter/down mengawali ulang
        // supaya delta pertama tidak melompat dari hover
        // sebelumnya; terminal hanya menghapus ID-nya.
        const pid = event?.pointerId ?? 0;
        let dx = 0;
        let dy = 0;
        const last = state.lastMove.get(pid);
        if (phase === 'move' && last) {
          dx = x - last[0];
          dy = y - last[1];
        }
        if (phase === 'move' || phase === 'enter'
          || phase === 'down') {
          state.lastMove.set(pid, [x, y]);
        }
        if ((phase === 'leave' || phase === 'cancel'
          || phase === 'up')
          && !state.pointerIds.has(pid)
          && !state.pointer2Ids.has(pid)) {
          state.lastMove.delete(pid);
        }
        this.options.onGuiPointer?.(
          node.id, phase,
          typeOverride
            ?? (event?.pointerType === 'touch'
              || event?.pointerType === 'pen'
              ? 'Touch' : 'MouseButton1'),
          x, y,
          event?.pointerId ?? 0, dx, dy);
      };
      // Chord mouse asli (Dot PR129 R1 P2): browser hanya
      // mengirim pointerdown saat mask buttons 0->nonnol
      // dan pointerup saat kembali ke nol; tombol kedua
      // yang ditekan/dilepas selagi tombol pertama ditahan
      // terlihat sebagai edge mask pada pointermove
      // (W3C Pointer Events chorded buttons). Begin/end
      // per tombol disintesis dari edge itu supaya
      // ownership, pressed, InputEnded/CAS tiap tombol
      // selesai tepat sekali, kedua urutan kiri<->kanan.
      const beginButton = (
        right: boolean, event: PointerEvent,
      ): boolean => {
        if ((right ? state.pointer2Ids : state.pointerIds)
          .has(event.pointerId)) return true;
        // Elemen non-interaktif tidak boleh menelan down
        // pointer lain (Dot PR128 R3 P2): tanpa
        // stopPropagation/capture/pressed, gesture tembus
        // ke tombol di baliknya/host.
        if (!BUTTONS.has(node.className)
          && !this.isInteractive(record?.node ?? node)) {
          return false;
        }
        if (!right) state.pressed = true;
        this.restyle(node.id);
        // Capture: move/up/cancel pointer ini selalu sampai
        // elemen ini walau pointer keluar atau Active mati
        // di tengah drag (pointer-events jadi none), jadi
        // held GUI/CAS tidak macet dan area hit tidak perlu
        // diperluas untuk pointer lain.
        try {
          el.setPointerCapture?.(event.pointerId);
        } catch { /* pointer sudah lepas */ }
        // Catat hanya down yang benar-benar diteruskan:
        // terminal mengikuti catatan ini, bukan
        // isInteractive saat release (Sol P2).
        if (right) {
          state.pointer2Ids.add(event.pointerId);
          pointer('down', event, 'MouseButton2');
          return true;
        }
        state.pointerIds.add(event.pointerId);
        state.downPos.set(event.pointerId, {
          x: event.clientX ?? 0,
          y: event.clientY ?? 0,
          touch: event.pointerType === 'touch'
            || event.pointerType === 'pen',
          maxDist: 0,
          timeStamp: Number.isFinite(event.timeStamp)
            ? event.timeStamp : null,
        });
        state.pointerDown = true;
        pointer('down', event);
        return true;
      };
      const endButton = (
        right: boolean, event: PointerEvent,
        cancelled = false,
      ): boolean => {
        const pid = event.pointerId;
        const owned = right ? state.pointer2Ids : state.pointerIds;
        if (!owned.delete(pid)) return false;
        const downPos = right ? undefined : state.downPos.get(pid);
        if (!right) state.downPos.delete(pid);
        state.pressed = state.pointerIds.size > 0;
        state.pointerDown = state.pointerIds.size > 0;
        this.restyle(node.id);
        pointer(cancelled ? 'cancel' : 'up', event,
          right ? 'MouseButton2' : undefined);
        if (cancelled || !this.options.onGuiPointer) {
          return true;
        }
        const rect = typeof el.getBoundingClientRect
            === 'function'
          ? el.getBoundingClientRect() : null;
        const x = event.clientX ?? 0;
        const y = event.clientY ?? 0;
        const inside = !rect || (x >= rect.left
          && x <= rect.right && y >= rect.top
          && y <= rect.bottom);
        if (right) {
          // Click2 hanya bila lepas di dalam rect tombol.
          if (inside && BUTTONS.has(node.className)) {
            pointer('click', event, 'MouseButton2');
          }
          return true;
        }
        // TouchTap GuiObject (slice58): tap sentuh =
        // down+up milik elemen ini, jarak maksimum selama
        // gesture <=10px (maxDist PR129, sama click
        // sintetis; UIS TouchTap 12px tidak diubah),
        // durasi <=0,5 dtk bila timeStamp down/up
        // tersedia, lepas di dalam rect. Mouse/cancel/
        // swipe tidak; pen ikut jalur Touch lokal sama
        // UIS. Fase tap dikirim sesudah up dan sesudah
        // click tombol di bawah (urutan lokal: InputEnded
        // -> MouseButton1Click/Activated -> TouchTap);
        // gate Active diputuskan Luau dari ownership down.
        const touchTap = downPos !== undefined
          && downPos.touch && inside
          && Math.max(downPos.maxDist,
            Math.hypot(x - downPos.x, y - downPos.y)) <= 10
          && (downPos.timeStamp === null
            || !Number.isFinite(event.timeStamp)
            || event.timeStamp - downPos.timeStamp <= 500);
        // TouchSwipe GuiObject slice60: perpindahan
        // akhir >=48px dalam <=0,5 dtk (ambang lokal,
        // sama UIS); lepas di luar rect tetap swipe
        // elemen asal (capture). Fase swipe juga
        // terminal ownership seperti tapEnd.
        const touchSwipe = downPos !== undefined
          && downPos.touch
          && Math.hypot(x - downPos.x, y - downPos.y) >= 48
          && (downPos.timeStamp === null
            || !Number.isFinite(event.timeStamp)
            || event.timeStamp - downPos.timeStamp <= 500);
        if (!BUTTONS.has(node.className)) {
          // Up sentuh non-tap tetap terminal TouchTap
          // (Dot PR130 P3): tanpa tapEnd record ownership
          // Luau bocor per gesture ID browser baru.
          if (touchTap) pointer('tap', event, 'Touch');
          else if (touchSwipe) {
            pointer('swipe', event, 'Touch');
          } else if (downPos?.touch) {
            pointer('tapEnd', event, 'Touch');
          }
          return true;
        }
        // Activated disintesis di sini, bukan menunggu click
        // browser: click sentuhan kedua ditekan browser
        // selagi sentuhan pertama ditahan (Dot PR128 R3
        // P2), sedangkan click mouse justru tetap datang
        // saat kiri lepas selagi kanan ditahan (Dot PR129
        // R1). Click browser pasangan ditekan sekali;
        // timer membersihkan sisa bila click memang tidak
        // datang (multitouch), supaya klik keyboard
        // berikutnya tidak ikut tertelan.
        state.clickSuppress++;
        setTimeout(() => {
          if (state.clickSuppress > 0) state.clickSuppress--;
        }, 50);
        // Tap vs swipe (Dot PR128 R4 P2 + P3 R5): jarak
        // maksimum selama gesture sentuh >10px bukan tap
        // walau lepas dalam rect tombol tinggi. Mouse
        // tetap click bila lepas di tombol.
        const tap = !downPos || !downPos.touch
          || Math.max(downPos.maxDist,
            Math.hypot(x - downPos.x, y - downPos.y)) <= 10;
        if (tap && inside) {
          this.stats.clicks++;
          pointer('click', event);
        }
        if (touchTap) pointer('tap', event, 'Touch');
        else if (touchSwipe) {
          pointer('swipe', event, 'Touch');
        } else if (downPos?.touch) {
          pointer('tapEnd', event, 'Touch');
        }
        return true;
      };
      // Sinkronkan edge mask buttons pada pointermove.
      // Mask pertama teramati (masuk elemen selagi tombol
      // ditahan dari luar HUD) hanya dicatat, tidak
      // diklaim: tombol yang bermula di luar tetap milik
      // host, edge tombol baru di atas elemen ini yang
      // diklaim. Ancestor tidak mengklaim edge anak
      // interaktif (target anak itu, ownership di sana);
      // anak plain di dalam tombol diteruskan ke tombol.
      const syncButtons = (event: PointerEvent): void => {
        if (event.pointerType !== 'mouse'
          || event.buttons === undefined) return;
        const pid = event.pointerId;
        const mask = event.buttons & 3;
        const prev = state.buttonMask.get(pid);
        state.buttonMask.set(pid, mask);
        if (prev === undefined || prev === mask) return;
        const removed = prev & ~mask;
        const added = mask & ~prev;
        if (removed & 1) endButton(false, event);
        if (removed & 2) endButton(true, event);
        if (!added) return;
        const target = event.target as HTMLElement | null;
        const targetId = target?.dataset?.instanceId;
        const targetRecord = targetId
          ? this.elements.get(targetId) : undefined;
        const claimable = state.pointerIds.has(pid)
          || state.pointer2Ids.has(pid)
          || !target || target === el
          || (targetRecord !== undefined
            && !BUTTONS.has(targetRecord.node.className)
            && !this.isInteractive(targetRecord.node));
        if (!claimable) return;
        if (added & 1) beginButton(false, event);
        if (added & 2) beginButton(true, event);
      };
      if (BUTTONS.has(node.className)) {
        (el as HTMLButtonElement).type = 'button';
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          // Fase click sudah disintesis di pointerup tombol
          // (browser menekan click sentuhan kedua selagi
          // sentuhan pertama ditahan, Dot PR128 R3 P2):
          // click browser pasangan urutan itu ditekan sekali
          // supaya Activated tidak dobel. Klik keyboard/
          // programatik (tanpa pointerdown) = urutan penuh.
          if (state.clickSuppress > 0) {
            state.clickSuppress--;
            return;
          }
          // Click pointer lain (detail>0) tanpa pasangan
          // up kiri milik tombol ini adalah yatim: kiri
          // bermula di luar HUD lalu lepas di atas tombol
          // selagi kanan GUI ditahan tetap menghasilkan
          // click browser (Dot PR129 R1, bukti Chromium).
          // Activated sah sudah disintesis di endButton.
          if ((event as MouseEvent).detail > 0
            && this.options.onGuiPointer) return;
          this.stats.clicks++;
          state.pointerDown = false;
          // Klik keyboard tidak mengubah ownership pointer.
          this.options.onButtonClick(node.id);
        });
      }
      if (GUI_OBJECTS.has(node.className)) {
        el.addEventListener('pointerenter', (event) => {
          state.hover = true;
          // Mask teramati saat masuk dicatat tanpa diklaim:
          // tombol yang ditahan dari luar HUD tetap milik
          // host (Dot PR129 R1), edge berikutnya baru GUI.
          const pe = event as PointerEvent;
          if (pe.pointerType === 'mouse'
            && pe.buttons !== undefined) {
            state.buttonMask.set(pe.pointerId, pe.buttons & 3);
          }
          this.restyle(node.id);
          if (this.isInteractive(record?.node ?? node)) pointer('enter', pe);
        });
        el.addEventListener('pointerleave', (event) => {
          state.hover = false;
          state.pressed = state.pointerIds.size > 0;
          const pe = event as PointerEvent;
          if (pe.pointerType === 'mouse'
            && pe.buttons !== undefined
            && !state.pointerIds.has(pe.pointerId)
            && !state.pointer2Ids.has(pe.pointerId)) {
            state.buttonMask.set(pe.pointerId, pe.buttons & 3);
          }
          this.restyle(node.id);
          if (this.isInteractive(record?.node ?? node)) pointer('leave', pe);
        });
        el.addEventListener('pointermove', (event) => {
          // MouseMoved/InputChanged slice56: hanya elemen
          // interaktif (Active/tombol/TextBox/scroll) yang
          // pointer-events auto; tanpa stopPropagation
          // supaya ancestor interaktif ikut menerima
          // seperti MouseEnter tumpang-tindih. Pointer yang
          // sudah dimiliki (down diteruskan + capture)
          // tetap diteruskan walau Active mati di tengah
          // drag (Dot PR128 R2 P2): kepemilikan per
          // pointerId, move ID lain tetap terfilter hover.
          const pe = event as PointerEvent;
          const pid = pe.pointerId;
          // Jarak gesture maksimum (P3 Dot PR128 R5):
          // sampel move pemilik (termasuk coalesced) yang
          // menjauh >10px membatalkan tap walau jari
          // kembali ke titik down sebelum up.
          const owned = state.downPos.get(pid);
          if (owned) {
            const samples = typeof pe.getCoalescedEvents
                === 'function'
              ? pe.getCoalescedEvents() : [];
            for (const sample of [...samples, pe]) {
              owned.maxDist = Math.max(owned.maxDist,
                Math.hypot(
                  (sample.clientX ?? 0) - owned.x,
                  (sample.clientY ?? 0) - owned.y));
            }
          }
          // Edge chord mouse: tombol kedua ditekan/dilepas
          // selagi tombol pertama ditahan hanya terlihat
          // di mask buttons move ini (Dot PR129 R1).
          syncButtons(pe);
          if (this.isInteractive(record?.node ?? node)
            || state.pointerIds.has(pid)
            || state.pointer2Ids.has(pid)) {
            pointer('move', pe);
          }
        });
        el.addEventListener('pointercancel', (event) => {
          // Cancel: terminal per tombol yang dimiliki
          // (chord kiri+kanan masing-masing Cancel, Dot
          // PR129 R1); tombol bermula di luar HUD tidak
          // dimiliki di sini dan tembus ke host.
          const pe = event as PointerEvent;
          state.buttonMask.delete(pe.pointerId);
          endButton(false, pe, true);
          endButton(true, pe, true);
        });
        el.addEventListener('pointerdown', (event) => {
          const pe = event as PointerEvent;
          const button = pe.button;
          // MouseButton2 (slice57): tombol kanan di atas
          // GuiButton/GuiObject Active adalah input GUI
          // (MouseButton2Down + InputBegan), bukan drag
          // kamera; tombol tengah tetap tembus host.
          const right = button === 2;
          if (button !== undefined && button !== 0 && !right) {
            return;
          }
          if (pe.pointerType === 'mouse') {
            state.buttonMask.set(pe.pointerId,
              pe.buttons !== undefined ? pe.buttons & 3
                : (state.buttonMask.get(pe.pointerId) ?? 0)
                  | (right ? 2 : 1));
          }
          if (beginButton(right, pe)) event.stopPropagation();
        });
        el.addEventListener('pointerup', (event) => {
          const pe = event as PointerEvent;
          const pid = pe.pointerId;
          const button = pe.button;
          if (pe.pointerType === 'mouse') {
            if (pe.buttons !== undefined) {
              state.buttonMask.set(pid, pe.buttons & 3);
            } else {
              state.buttonMask.set(pid,
                (state.buttonMask.get(pid) ?? 0)
                  & ~(button === 2 ? 2 : 1));
            }
          }
          // Terminal tombol event; pointerup asli dengan
          // mask nol juga mengakhiri tombol chord lain yang
          // masih tercatat (edge lepasnya terlewat), masing-
          // masing tepat sekali. Up yatim (bermula di luar
          // HUD) tidak ditelan: host yang mengakhiri UIS.
          let ended = false;
          if (button === 2) {
            ended = endButton(true, pe);
            if (pe.buttons === 0) {
              ended = endButton(false, pe) || ended;
            }
          } else if (button === 0 || button === undefined) {
            ended = endButton(false, pe);
            if (pe.buttons === 0) {
              ended = endButton(true, pe) || ended;
            }
          }
          if (ended) event.stopPropagation();
        });
        // MouseWheel GuiObject (slice57): wheel di atas
        // elemen interaktif adalah input GUI
        // (MouseWheelForward/Backward + UIS processed),
        // bukan zoom kamera host. Tanpa preventDefault:
        // scroll native ScrollingFrame tetap jalan;
        // stopPropagation menahan listener wheel viewEl
        // (zoom) dan ancestor interaktif (hanya elemen
        // teratas yang menerima, seperti click). dy
        // ternormalisasi sama wheelPayload host: positif
        // = scroll ke atas (Forward).
        el.addEventListener('wheel', (event) => {
          const wheel = event as WheelEvent;
          if (!wheel.deltaY) return;
          if (!this.isInteractive(record?.node ?? node)) {
            return;
          }
          event.stopPropagation();
          const scale = wheel.deltaMode === 1 ? 1
            : wheel.deltaMode === 2 ? 10 : 1 / 100;
          this.stats.pointerEvents++;
          this.options.onGuiPointer?.(
            node.id, 'wheel', 'MouseWheel',
            wheel.clientX ?? 0, wheel.clientY ?? 0, 0, 0,
            -wheel.deltaY * scale);
        });
      }
      if (node.className === 'ScrollingFrame') {
        el.addEventListener('scroll', () => {
          // Konversi asal-kanan rtl Left -> CanvasPosition
          // authored (Dot PR125 R1 P2); shift 0 selain Left.
          const x = (el.scrollLeft ?? 0) + state.scrollShiftX;
          const y = el.scrollTop ?? 0;
          // Page-controlled (Dot PR108 R1 P2): viewport
          // dikunci halaman efektif, scroll pengguna
          // snap balik dan tidak dilaporkan ke Luau.
          if (state.pageScroll &&
              (Math.abs(state.pageScroll[0] - x) >= 0.5 ||
               Math.abs(state.pageScroll[1] - y) >= 0.5)) {
            state.expectedEcho = [...state.pageScroll];
            if (typeof el.scrollTo === 'function') {
              el.scrollTo(state.pageScroll[0]
                - state.scrollShiftX, state.pageScroll[1]);
            } else {
              el.scrollLeft = state.pageScroll[0]
                - state.scrollShiftX;
              el.scrollTop = state.pageScroll[1];
            }
            return;
          }
          // Hanya echo scrollTo programatik terakhir yang
          // ditekan; kembali ke posisi authored sesudah
          // scroll pengguna adalah laporan nyata.
          if (state.expectedEcho &&
              Math.abs(state.expectedEcho[0] - x) < 0.5 &&
              Math.abs(state.expectedEcho[1] - y) < 0.5) {
            state.expectedEcho = null;
            return;
          }
          state.expectedEcho = null;
          // Scroll pengguna mengambil alih: retry authored
          // yang ter-clamp/hidden dibatalkan.
          state.pendingCanvas = null;
          // authoredCanvas TIDAK ditimpa posisi pengguna: ia
          // penanda CanvasPosition snapshot terakhir, supaya
          // snapshot basi yang sama tidak melawan scroll user
          // dan snapshot baru yang beda tetap menggeser DOM.
          state.reportedScrollCount++;
          state.reportedCanvas.push([x, y]);
          if (state.reportedCanvas.length > 8) {
            state.reportedCanvas.shift();
          }
          this.stats.scrollEvents++;
          this.options.onScroll?.(node.id, x, y);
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
    if (node.className === 'TextBox') {
      // Editor native saudara anak GuiObject: anak bersarang
      // ter-render di wrapper, klik label non-interaktif
      // tembus ke editor (pointerEvents none) dan memfokuskan.
      const desiredEditor = bool(node.props.MultiLine, false)
        ? 'textarea' : 'input';
      let editor = this.textEditors.get(node.id);
      if (editor && editor.tagName.toLowerCase() !== desiredEditor) {
        const state = this.stateFor(node.id);
        const old = editor as HTMLInputElement;
        if (state.focused) {
          state.preservedValue = old.value ?? '';
          state.preservedOldText = previousText;
          state.preservedSelection = [
            old.selectionStart, old.selectionEnd,
            old.selectionDirection,
          ];
          // Tandai SEBELUM editor lama dilepas: blur akibat
          // pelepasan bukan FocusLost logis.
          state.focused = false;
          state.preserveFocus = true;
          state.preservePending = true;
        }
        editor.remove();
        this.textEditors.delete(node.id);
        editor = undefined;
      }
      if (!editor) {
        editor = this.createTextEditor(node);
        this.textEditors.set(node.id, editor);
      }
      // Editor selalu anak pertama wrapper (di bawah anak
      // GuiObject ber-ZIndex); jangan appendChild ulang bila
      // sudah di posisi itu — memindahkan node mem-blur fokus.
      const first = record.el.children?.[0] as HTMLElement | undefined;
      if (first !== editor) {
        this.moveElement(record.el, () => {
          if (typeof record.el.insertBefore === 'function') {
            record.el.insertBefore(editor, first ?? null);
          } else {
            record.el.appendChild(editor);
          }
        });
      }
    }
    return record.el;
  }

  /** Pan native untuk descendant node ini: ScrollingFrame
   * scrollable menentukan sumbu pan-nya sendiri; yang
   * tidak scrollable mewarisi ancestor scroll luarnya
   * (browser mengiris touch-action sampai scroll
   * container, Dot PR128 R4 P2). */
  private scrollPanFor(node: GuiNode, inherited: string): string {
    if (node.className !== 'ScrollingFrame'
      || !bool(node.props.ScrollingEnabled, true)) {
      return inherited;
    }
    const direction = enumName(node.props.ScrollingDirection, 'XY');
    return direction === 'X' ? 'pan-x'
      : direction === 'Y' ? 'pan-y' : 'pan-x pan-y';
  }

  private isInteractive(node: GuiNode): boolean {
    return BUTTONS.has(node.className) ||
      node.className === 'TextBox' ||
      node.className === 'ScrollingFrame' ||
      bool(node.props.Active, false);
  }

  /** Style ulang satu elemen dari node snapshot terakhir
   * (hover/pressed berubah tanpa snapshot baru). Kotak layout
   * dibaca dari style terakhir yang ditulis layoutChildren. */
  private restyle(id: string): void {
    const record = this.elements.get(id);
    if (!record) return;
    const el = record.el;
    const px = (value: string) => Number.parseFloat(value) || 0;
    this.styleObject(record.node, el, {
      left: px(el.style.left), top: px(el.style.top),
      width: px(el.style.width), height: px(el.style.height),
    });
  }



  /** Ukuran konten anak untuk AutomaticSize (V9): extent anak
   *  GuiObject (list/grid/posisi absolut) atau estimasi teks. */
  private contentSize(
    node: GuiNode,
    parentWidth: number,
    parentHeight: number,
  ): { width: number; height: number } {
    const paddingNode = node.children.find(
      (c) => c.className === 'UIPadding');
    const stylePad = frameStylePreset(node)?.padding ?? 0;
    const pad = paddingNode ? {
      left: this.udimPx(paddingNode.props.PaddingLeft, parentWidth)
        + stylePad,
      right: this.udimPx(paddingNode.props.PaddingRight, parentWidth)
        + stylePad,
      top: this.udimPx(paddingNode.props.PaddingTop, parentHeight)
        + stylePad,
      bottom: this.udimPx(paddingNode.props.PaddingBottom, parentHeight)
        + stylePad,
    } : {
      left: stylePad, right: stylePad,
      top: stylePad, bottom: stylePad,
    };
    const hasFlow = node.children.some(
      (c) => c.className === 'UIListLayout' ||
        c.className === 'UIGridLayout' ||
        c.className === 'UITableLayout' ||
        c.className === 'UIPageLayout');
    const hasPage = node.children.some(
      (c) => c.className === 'UIPageLayout');
    // Flow mengabaikan Visible=false (halaman page
    // layout tetap halaman, slice41); anak
    // non-GuiObject bukan kotak (cermin Luau).
    const objects = node.children.filter(
      (c) => GUI_OBJECTS.has(c.className) &&
        (!hasFlow || hasPage || bool(c.props.Visible, true)));
    if (objects.length === 0) {
      if (TEXT_CLASSES.has(node.className)) {
        const text = str(node.props.Text);
        const fontSize = num(node.props.TextSize, 8);
        const lines = text.split(/\r\n|\r|\n/);
        const longest = Math.max(0, ...lines.map((l) => [...l].length));
        return {
          width: Math.ceil(longest * fontSize * 0.58) +
            pad.left + pad.right,
          height: Math.ceil(lines.length * fontSize *
            num(node.props.LineHeight, 1) * 1.2) +
            pad.top + pad.bottom,
        };
      }
      return {
        width: pad.left + pad.right,
        height: pad.top + pad.bottom,
      };
    }
    const list = node.children.find((c) => c.className === 'UIListLayout');
    const grid = node.children.find((c) => c.className === 'UIGridLayout');
    const table = node.children.find(
      (c) => c.className === 'UITableLayout');
    const page = node.children.find(
      (c) => c.className === 'UIPageLayout');
    // Ukur terhadap ruang dalam (sesudah padding) + urutan
    // flow terurut, sama seperti penempatan layoutChildren:
    // extent tidak boleh beda dari kotak yang ditempatkan.
    // ScrollingFrame kanvas tetap: ukur terhadap kanvas,
    // sama seperti penempatan; AutomaticCanvasSize diukur
    // terhadap jendela (konten yang menentukan kanvas).
    let basisW = parentWidth;
    let basisH = parentHeight;
    if (node.className === 'ScrollingFrame' && !page) {
      const auto = enumName(node.props.AutomaticCanvasSize, 'None');
      const canvas = udim2(node.props.CanvasSize, [0, 0, 2, 0]);
      if (auto !== 'X' && auto !== 'XY') {
        basisW = Math.max(parentWidth, canvas[0] * parentWidth + canvas[1]);
      }
      if (auto !== 'Y' && auto !== 'XY') {
        basisH = Math.max(parentHeight, canvas[2] * parentHeight + canvas[3]);
      }
    }
    // ScrollBarInset memakan ruang dalam (slice53); extent
    // hasil ukur tetap +padding saja, inset bukan kanvas.
    const inset = this.scrollInset(node, parentWidth, parentHeight);
    const innerW = Math.max(
      0, basisW - pad.left - pad.right - inset.left - inset.right);
    const innerH = Math.max(
      0, basisH - pad.top - pad.bottom - inset.bottom);
    // Preseden layout ganda (slice41, cermin Luau):
    // page > table > list > grid.
    const flow = page ?? table ?? list ?? grid;
    const ordered = flow
      ? [...objects].sort((a, b) => {
          const byName = enumName(flow.props.SortOrder,
            flow.className === 'UIPageLayout'
              ? 'LayoutOrder' : 'Name') === 'Name';
          if (!byName) {
            const byOrder =
              num(a.props.LayoutOrder, 0) - num(b.props.LayoutOrder, 0);
            if (byOrder !== 0) return byOrder;
          }
          const byNameCmp = (() => {
            const aa = [...a.name]; const bb = [...b.name];
            for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
              const d = aa[i]!.codePointAt(0)! - bb[i]!.codePointAt(0)!;
              if (d !== 0) return d;
            }
            return aa.length - bb.length;
          })();
          if (byNameCmp !== 0) return byNameCmp;
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        })
      : objects;
    if (page) {
      const pg = pageLayout(node, page, innerW, innerH);
      return {
        width: pg.totalW + pad.left + pad.right,
        height: pg.totalH + pad.top + pad.bottom,
      };
    }
    const listHorizontal = list
      ? enumName(list.props.FillDirection, 'Vertical') ===
        'Horizontal'
      : true;
    const sizes = ordered.map((child) => {
      let [w, h] = authoredGuiSize(child, innerW, innerH);
      const deferred = !!list &&
        flexDeferredCross(child, listHorizontal,
          mainFlexOf(list, listHorizontal));
      if (deferred) {
        [w, h] = clampOnly(child, w, h);
      } else {
        const modified = this.applySizeModifiers(child,
          { left: 0, top: 0, width: w, height: h }, innerW, innerH);
        w = modified.width;
        h = modified.height;
      }
      const pos = udim2(child.props.Position, [0, 0, 0, 0]);
      return {
        w, h, deferred,
        left: pos[0] * innerW + pos[1],
        top: pos[2] * innerH + pos[3],
      };
    });
    if (table) {
      const t = tableLayout(node, table, innerW, innerH);
      return {
        width: t.totalW + pad.left + pad.right,
        height: t.totalH + pad.top + pad.bottom,
      };
    }
    if (list) {
      const horizontal =
        enumName(list.props.FillDirection, 'Vertical') === 'Horizontal';
      const gap = this.udimPx(
        list.props.Padding, horizontal ? innerW : innerH,
      );
      const wraps = bool(list.props.Wraps, false);
      const limit = horizontal ? innerW : innerH;
      const flexLines: Array<{ first: number; last: number }> = [];
      let fStart = 0;
      let fMain = 0;
      let fCount = 0;
      sizes.forEach((item, i) => {
        const itemMain = horizontal ? item.w : item.h;
        if (wraps && fCount > 0 && fMain + gap + itemMain > limit) {
          flexLines.push({ first: fStart, last: i - 1 });
          fStart = i;
          fMain = 0;
          fCount = 0;
        }
        fMain += (fCount > 0 ? gap : 0) + itemMain;
        fCount++;
      });
      if (sizes.length > 0) {
        flexLines.push({ first: fStart, last: sizes.length - 1 });
      }
      const beforeMain = applyFlex(
        sizes, ordered, horizontal, limit, gap, flexLines,
        mainFlexOf(list, horizontal));
      this.remeasureCross(
        sizes, ordered, horizontal, innerW, innerH, beforeMain);
      // Partisi yang sama dengan penempatan (Dot PR104 R3
      // P2, cermin Luau): jangan partisi ulang sesudah
      // flex — shrink item oversize bisa membuat item
      // berikutnya yang sudah wrap tampak muat, tinggi
      // parent AutomaticSize menyusut padahal B ditaruh
      // di garis kedua.
      let main = 0;
      let cross = 0;
      flexLines.forEach((line, lineIndex) => {
        let lineMain = 0;
        let lineCross = 0;
        for (let i = line.first; i <= line.last; i++) {
          const item = sizes[i]!;
          lineMain += (i > line.first ? gap : 0)
            + (horizontal ? item.w : item.h);
          lineCross = Math.max(lineCross,
            horizontal ? item.h : item.w);
        }
        main = Math.max(main, lineMain);
        cross += lineCross + (lineIndex > 0 ? gap : 0);
      });
      if (mainFlexOf(list, horizontal) !== 'None') {
        main = Math.max(main, limit);
      }
      if (crossFlexOf(list, horizontal) === 'Fill' && !wraps) {
        cross = Math.max(cross, horizontal ? innerH : innerW);
      }
      return horizontal
        ? {
            width: main + pad.left + pad.right,
            height: cross + pad.top + pad.bottom,
          }
        : {
            width: cross + pad.left + pad.right,
            height: main + pad.top + pad.bottom,
          };
    }
    if (grid) {
      const cell = udim2(grid.props.CellSize, [0, 100, 0, 100]);
      const cellPad = udim2(grid.props.CellPadding, [0, 5, 0, 5]);
      const cellW = Math.max(1, cell[0] * innerW + cell[1]);
      const cellH = Math.max(1, cell[2] * innerH + cell[3]);
      const gapX = cellPad[0] * innerW + cellPad[1];
      const gapY = cellPad[2] * innerH + cellPad[3];
      const horizontal =
        enumName(grid.props.FillDirection, 'Horizontal') !== 'Vertical';
      const maxCells = num(grid.props.FillDirectionMaxCells, 0);
      const fit = horizontal
        ? Math.max(1, Math.floor((innerW + gapX) / (cellW + gapX)))
        : Math.max(1, Math.floor((innerH + gapY) / (cellH + gapY)));
      const perLine = maxCells > 0 ? Math.min(maxCells, fit) : fit;
      const lines = Math.ceil(objects.length / perLine);
      const cols = horizontal ? Math.min(perLine, objects.length) : lines;
      const rows = horizontal ? lines : Math.min(perLine, objects.length);
      return {
        width: cols * cellW + Math.max(0, cols - 1) * gapX +
          pad.left + pad.right,
        height: rows * cellH + Math.max(0, rows - 1) * gapY +
          pad.top + pad.bottom,
      };
    }
    return {
      width: Math.max(0, ...sizes.map((item) => item.left + item.w)) +
        pad.left + pad.right,
      height: Math.max(0, ...sizes.map((item) => item.top + item.h)) +
        pad.top + pad.bottom,
    };
  }

  /** Nested flex (new brief Rizky 2026-12-20, cermin
   *  Luau remeasureCross): item flex AutomaticSize
   *  sumbu silang diukur pra-flex terhadap authored;
   *  ukur ulang sumbu silang dari ukuran utama final
   *  flex sebelum extent/line cross. Sumbu utama
   *  hasil flex dipertahankan. */
  private remeasureCross(
    sizes: Array<{ w: number; h: number; deferred?: boolean }>,
    objects: GuiNode[],
    horizontal: boolean,
    innerW: number,
    innerH: number,
    beforeMain: number[],
  ): void {
    objects.forEach((child, i) => {
      const item = sizes[i]!;
      const main = horizontal ? item.w : item.h;
      // Main berubah, atau deferred (belum pernah diukur:
      // measure silang sekali ini saja sesudah flex).
      // Sisanya sudah benar dari applySizeModifiers awal
      // (nol kunjungan no-flex).
      if (!item.deferred &&
          Math.abs(main - beforeMain[i]!) <= 1e-9) return;
      flexStats.remeasureVisits++;
      const modified = this.applySizeModifiers(child,
        { left: 0, top: 0, width: item.w, height: item.h },
        innerW, innerH);
      if (horizontal) item.h = modified.height;
      else item.w = modified.width;
    });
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
    const sizeConstraint = node.children.find(
      (c) => c.className === 'UISizeConstraint',
    );
    const clampSize = (w: number, h: number): [number, number] => {
      if (!sizeConstraint) return [w, h];
      const max = vec2(sizeConstraint.props.MaxSize);
      const min = vec2(sizeConstraint.props.MinSize);
      if (max[0] > 0) w = Math.min(w, max[0]);
      if (max[1] > 0) h = Math.min(h, max[1]);
      return [Math.max(w, min[0]), Math.max(h, min[1])];
    };
    const auto = enumName(node.props.AutomaticSize, 'None');
    if (auto !== 'None') {
      flexStats.measureVisits++;
      // Basis measure = ukuran authored node sendiri
      // sesudah clamp UISizeConstraint, sama seperti
      // limit penempatan (Dot PR104 R3 + R4 P2, cermin
      // Luau): basis grandparent atau authored
      // pra-clamp membuat partisi wraps+shrink beda
      // dari placement.
      const [basisW, basisH] = clampSize(box.width, box.height);
      const content = this.contentSize(node, basisW, basisH);
      if (auto === 'X' || auto === 'XY') width = content.width;
      if (auto === 'Y' || auto === 'XY') height = content.height;
    }
    [width, height] = clampSize(width, height);
    const aspect = node.children.find(
      (c) => c.className === 'UIAspectRatioConstraint',
    );
    if (aspect) {
      const ratio = num(aspect.props.AspectRatio, 1);
      // AspectType (slice51): FitWithinMaxSize (default)
      // batasnya kotak authored ter-clamp sendiri;
      // ScaleWithParentSize batasnya ukuran parent —
      // objek diskalakan sebesar mungkin di dalam parent
      // sambil menjaga rasio, ukuran authored diabaikan
      // sebagai batas. MaxSize UISizeConstraint (>0)
      // tetap membatasi batas parent supaya hasil tidak
      // melampaui MaxSize; MinSize tidak memaksa naik
      // (bisa memecah rasio, belum terverifikasi Studio).
      const scaleParent =
        enumName(aspect.props.AspectType, 'FitWithinMaxSize')
          === 'ScaleWithParentSize';
      let boundW = width;
      let boundH = height;
      if (scaleParent) {
        boundW = Math.max(0, parentWidth);
        boundH = Math.max(0, parentHeight);
        if (sizeConstraint) {
          const max = vec2(sizeConstraint.props.MaxSize);
          if (max[0] > 0) boundW = Math.min(boundW, max[0]);
          if (max[1] > 0) boundH = Math.min(boundH, max[1]);
        }
      }
      if (ratio > 0 && (boundW <= 0 || boundH <= 0)) {
        // Batas nol eksplisit (Dot PR123 R1 P2): parent
        // collapse ke 0 di satu sumbu tidak boleh fallback
        // ke kotak authored positif yang melampaui parent
        // dan memecah rasio — hasil bounded 0x0, lalu
        // re-expand pulih dari batas parent lagi.
        width = 0;
        height = 0;
      } else if (ratio > 0) {
        const dominant = enumName(aspect.props.DominantAxis, 'Width');
        if (dominant === 'Height') {
          width = Math.min(boundW, boundH * ratio);
          height = width / ratio;
        } else {
          height = Math.min(boundH, boundW / ratio);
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

  /** Porsi border polos yang masuk ke dalam dimensi
   * authored (slice49 BorderMode): Outline 0, Middle
   * separuh, Inset penuh. UIStroke kotak menggantikan
   * border polos dan tidak ikut BorderMode. Frame.Style
   * preset menyembunyikan border polos (styleObject
   * border 0, slice52), jadi inset dari border yang
   * benar-benar dirender = 0 — border authored yang
   * disembunyikan tidak boleh menggeser anak (Dot
   * PR124 R1 P2; cermin Luau memakai padding preset
   * saja). */
  private borderInset(node: GuiNode): number {
    if (!GUI_OBJECTS.has(node.className)) return 0;
    const stroke = node.children.find(
      (c) => c.className === 'UIStroke');
    const strokeBox = stroke !== undefined &&
      bool(stroke.props.Enabled, true) &&
      !(enumName(stroke.props.ApplyStrokeMode, 'Border')
        === 'Contextual' && TEXT_CLASSES.has(node.className));
    if (strokeBox) return 0;
    if (frameStylePreset(node)) return 0;
    const size = Math.max(0, num(node.props.BorderSizePixel, 1));
    const mode = enumName(node.props.BorderMode, 'Outline');
    return mode === 'Inset' ? size
      : mode === 'Middle' ? size / 2 : 0;
  }

  /** ZIndexBehavior LayerCollector (slice55): default Roblox
   *  Global; nilai lain selain Sibling diperlakukan Global. */
  private zIndexBehavior(node: GuiNode): 'Global' | 'Sibling' {
    return enumName(node.props.ZIndexBehavior, 'Global') === 'Sibling'
      ? 'Sibling' : 'Global';
  }

  /**
   * Boundary paint Global (slice55): subtree GuiObject ini
   * tidak bisa diratakan ke akar LayerCollector karena elemen
   * DOM-nya meng-clip (ClipsDescendants/ScrollingFrame/
   * ViewportFrame/UIPageLayout), men-transform (Rotation/
   * UIScale), meng-opacity/filter grup (CanvasGroup), atau
   * memuat editor native (TextBox). Di dalam boundary,
   * perataan Global berlanjut dengan rootEl = elemen ini;
   * terhadap luar, subtree tetap satu stacking context pada
   * rank GuiObject boundary itu sendiri (batas dicatat ADR).
   */
  private isPaintBoundary(node: GuiNode): boolean {
    if (node.className === 'ScrollingFrame' ||
        node.className === 'ViewportFrame' ||
        node.className === 'CanvasGroup' ||
        node.className === 'TextBox') return true;
    if (bool(node.props.ClipsDescendants, false)) return true;
    if (num(node.props.Rotation, 0) !== 0) return true;
    const uiScale = node.children.find((c) => c.className === 'UIScale');
    if (uiScale && num(uiScale.props.Scale, 1) !== 1) return true;
    return node.children.some((c) => c.className === 'UIPageLayout');
  }

  /** Rank paint Global satu LayerCollector: urut ZIndex,
   *  tie-break urutan preorder pohon (anak sesudah parent). */
  private globalZRank(root: GuiNode): Map<string, number> {
    const flat: Array<{ id: string; z: number; order: number }> = [];
    const walk = (node: GuiNode): void => {
      for (const child of node.children) {
        if (GUI_OBJECTS.has(child.className)) {
          flat.push({
            id: child.id,
            z: num(child.props.ZIndex, 1),
            order: flat.length,
          });
        }
        walk(child);
      }
    };
    walk(root);
    flat.sort((a, b) => a.z - b.z || a.order - b.order);
    return new Map(flat.map((entry, i) => [entry.id, i + 1]));
  }

  /**
   * Pindah elemen DOM (switch ZIndexBehavior / urutan
   * Sibling / akar proyeksi) tanpa kehilangan fokus LOGIS
   * editor TextBox di dalamnya (Dot PR127 R1 P2):
   * appendChild/insertBefore subtree terfokus mem-blur di
   * browser, jadi guard preserve yang sama dengan swap
   * MultiLine dipasang SEBELUM pindah — blur akibat pindah
   * bukan FocusLost, refocus sesudahnya bukan Focused baru
   * (ClearTextOnFocus tidak menghapus draft), dan draft +
   * seleksi (termasuk arah) dipulihkan onFocus. Bila
   * refocus tidak berhasil (elemen tersembunyi), guard
   * preservePending tetap terpasang supaya styleObject
   * berikutnya yang memulihkan/melepas fokus secara logis.
   */
  private moveElement(
    el: HTMLElement,
    move: () => void,
  ): void {
    const active = typeof document !== 'undefined'
      ? document.activeElement as HTMLInputElement | null
      : null;
    const inside = active !== null && active !== el &&
      typeof el.contains === 'function' && el.contains(active);
    const selection: [number | null, number | null, string | null]
      | null = inside
        ? [active.selectionStart ?? null,
          active.selectionEnd ?? null,
          active.selectionDirection ?? null]
        : null;
    // Editor TextBox terfokus di dalam subtree yang pindah:
    // pasang guard sebelum node dilepas browser.
    let armed: ReturnType<DomHud['stateFor']> | null = null;
    let editorState: ReturnType<DomHud['stateFor']> | null = null;
    if (inside) {
      for (const [id, editor] of this.textEditors) {
        if (editor !== active) continue;
        const state = this.stateFor(id);
        editorState = state;
        if (state.focused && !state.preservePending) {
          state.preservedValue = active.value ?? '';
          state.preservedOldText =
            str(this.elements.get(id)?.node.props.Text);
          state.preservedSelection = selection
            ? [...selection] : [null, null, null];
          state.focused = false;
          state.preserveFocus = true;
          state.preservePending = true;
          armed = state;
        }
        break;
      }
    }
    try {
      move();
    } finally {
      if (inside && typeof document !== 'undefined' &&
          document.activeElement !== active &&
          typeof active.focus === 'function') {
        active.focus();
        if (selection && selection[0] !== null &&
            selection[1] !== null &&
            typeof active.setSelectionRange === 'function') {
          try {
            active.setSelectionRange(selection[0], selection[1],
              selection[2] === 'backward' ? 'backward' : 'forward');
          } catch {
            // Editor tipe yang tidak mendukung seleksi: abaikan.
          }
        }
      }
      // Refocus berhasil (onFocus preserve menandai focused
      // dan editor kembali activeElement): pindah selesai,
      // guard tidak boleh menekan blur nyata berikutnya.
      // Belum berhasil: biarkan preservePending untuk jalur
      // refocus/release styleObject.
      if ((armed ?? editorState)?.focused &&
          typeof document !== 'undefined' &&
          document.activeElement === active) {
        (armed ?? editorState)!.preservePending = false;
      }
    }
  }

  private layoutChildren(
    parent: GuiNode,
    parentEl: HTMLElement,
    parentWidth: number,
    parentHeight: number,
    seen: Set<string>,
    // Kotak sel UITableLayout dari container grandparent,
    // diteruskan saat rekursi ke baris/kolom (slice40).
    cellBoxes?: Map<string, ReturnType<typeof resolveGuiBox>>,
    paint?: PaintContext,
  ): void {
    // Panggilan akar LayerCollector (Screen/Billboard/Surface):
    // bangun konteks paint dari ZIndexBehavior akar. Rekursi
    // meneruskan konteks; Sibling/boundary mengganti rootEl.
    const paintCtx: PaintContext = paint ?? {
      behavior: this.zIndexBehavior(parent),
      rootEl: parentEl,
      offsetX: 0,
      offsetY: 0,
      ancestorVisible: true,
      ranks: this.globalZRank(parent),
      scrollPan: '',
    };
    const modifiers = parent.children.filter((c) => MODIFIERS.has(c.className));
    for (const modifier of modifiers) this.ensure(modifier, seen).remove();
    const padding = modifiers.find((c) => c.className === 'UIPadding');
    const stylePad = frameStylePreset(parent)?.padding ?? 0;
    const pad = padding
      ? {
          top: this.udimPx(padding.props.PaddingTop, parentHeight)
            + stylePad,
          bottom: this.udimPx(padding.props.PaddingBottom, parentHeight)
            + stylePad,
          left: this.udimPx(padding.props.PaddingLeft, parentWidth)
            + stylePad,
          right: this.udimPx(padding.props.PaddingRight, parentWidth)
            + stylePad,
        }
      : {
          top: stylePad, bottom: stylePad,
          left: stylePad, right: stylePad,
        };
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
        // Sumbu otomatis: skala anak terhadap jendela (basis
        // pengukuran), extent DOM yang membuat area scroll;
        // terhadap kanvas hasil ukur = titik tetap divergen.
        if (autoCanvas === 'X' || autoCanvas === 'XY') {
          canvasW = parentWidth;
        }
        if (autoCanvas === 'Y' || autoCanvas === 'XY') {
          canvasH = parentHeight;
        }
      }
    }
    // ScrollBarInset (slice53): pad layout bertambah inset
    // scrollbar; extent spacer di bawah menguranginya lagi
    // (inset reservasi jendela, bukan bagian kanvas).
    const scrollInset = this.scrollInset(
      parent, parentWidth, parentHeight);
    pad.left += scrollInset.left;
    pad.right += scrollInset.right;
    pad.bottom += scrollInset.bottom;
    const contentW = Math.max(0, canvasW - pad.left - pad.right);
    const contentH = Math.max(0, canvasH - pad.top - pad.bottom);
    const objects = parent.children.filter(
      (c) => GUI_OBJECTS.has(c.className));
    const list = modifiers.find((c) => c.className === 'UIListLayout');
    const grid = modifiers.find((c) => c.className === 'UIGridLayout');
    const table = modifiers.find((c) => c.className === 'UITableLayout');
    const page = modifiers.find((c) => c.className === 'UIPageLayout');
    // Preseden layout ganda (slice41, cermin Luau).
    const flow = page ?? table ?? list ?? grid;
    // Default Roblox SortOrder=Name (V9); flow mengabaikan
    // Visible=false, tie-break nama lalu id = cermin Luau.
    const flowObjects = flow && !page
      ? objects.filter((c) => bool(c.props.Visible, true))
      : objects;
    const sorted = flow
      ? [...flowObjects].sort((a, b) => {
          const byName = enumName(flow.props.SortOrder,
            flow.className === 'UIPageLayout'
              ? 'LayoutOrder' : 'Name') === 'Name';
          if (!byName) {
            const byOrder =
              num(a.props.LayoutOrder, 0) - num(b.props.LayoutOrder, 0);
            if (byOrder !== 0) return byOrder;
          }
          const byNameCmp = (() => {
            const aa = [...a.name]; const bb = [...b.name];
            for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
              const d = aa[i]!.codePointAt(0)! - bb[i]!.codePointAt(0)!;
              if (d !== 0) return d;
            }
            return aa.length - bb.length;
          })();
          if (byNameCmp !== 0) return byNameCmp;
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        })
      : objects;

    const boxes = new Map<string, ReturnType<typeof resolveGuiBox>>(
      cellBoxes ?? []);
    const childCellBoxes = new Map<
      string, Map<string, ReturnType<typeof resolveGuiBox>>>();
    if (page) {
      // ScrollingFrame page-controlled: halaman
      // window-size berjejer di kanvas, scroll efektif
      // = offset halaman aktif (Dot PR108 R1 P2).
      const scrolling =
        parent.className === 'ScrollingFrame';
      const winW = scrolling
        ? Math.max(0, parentWidth - pad.left - pad.right)
        : contentW;
      const winH = scrolling
        ? Math.max(0, parentHeight - pad.top - pad.bottom)
        : contentH;
      const pg = pageLayout(parent, page, winW, winH);
      pg.pages.forEach((child, i) => {
        const index = scrolling ? i : i - pg.current;
        const start = scrolling ? pg.startOffset : 0;
        boxes.set(child.id, {
          left: pad.left + (pg.horizontal
            ? start + index * (winW + pg.gap) : 0),
          top: pad.top + (!pg.horizontal
            ? start + index * (winH + pg.gap) : 0),
          width: winW, height: winH,
        });
      });
      if (scrolling) {
        const offset = pg.currentStart;
        this.stateFor(parent.id).pageScroll =
          pg.horizontal ? [offset, 0] : [0, offset];
      }
    } else if (table) {
      const t = tableLayout(parent, table, contentW, contentH);
      const hAlign = enumName(table.props.HorizontalAlignment, 'Left');
      const vAlign = enumName(table.props.VerticalAlignment, 'Top');
      const originX = pad.left + (hAlign === 'Center'
        ? Math.max(0, (contentW - t.totalW) / 2)
        : hAlign === 'Right'
          ? Math.max(0, contentW - t.totalW) : 0);
      const originY = pad.top + (vAlign === 'Center'
        ? Math.max(0, (contentH - t.totalH) / 2)
        : vAlign === 'Bottom'
          ? Math.max(0, contentH - t.totalH) : 0);
      t.groups.forEach((group, g) => {
        if (t.columnMajor) {
          let x = originX + t.offsetX;
          for (let c = 0; c < g; c++) x += (t.colW[c] ?? 0) + t.gapX;
          boxes.set(group.id, {
            left: x, top: originY,
            width: t.colW[g] ?? 0, height: t.totalH,
          });
        } else {
          let y = originY + t.offsetY;
          for (let r = 0; r < g; r++) y += (t.rowH[r] ?? 0) + t.gapY;
          boxes.set(group.id, {
            left: originX, top: y,
            width: t.totalW, height: t.rowH[g] ?? 0,
          });
        }
        const perGroup = new Map<
          string, ReturnType<typeof resolveGuiBox>>();
        t.cells[g]!.forEach((cell, i) => {
          const col = t.columnMajor ? g : i;
          const row = t.columnMajor ? i : g;
          const [w, h] = clampOnly(
            cell, t.colW[col] ?? 0, t.rowH[row] ?? 0);
          if (t.columnMajor) {
            let y = t.offsetY;
            for (let r = 0; r < row; r++) {
              y += (t.rowH[r] ?? 0) + t.gapY;
            }
            perGroup.set(cell.id, { left: 0, top: y, width: w, height: h });
          } else {
            let x = t.offsetX;
            for (let c = 0; c < col; c++) {
              x += (t.colW[c] ?? 0) + t.gapX;
            }
            perGroup.set(cell.id, { left: x, top: 0, width: w, height: h });
          }
        });
        childCellBoxes.set(group.id, perGroup);
      });
    } else     if (list) {
      const horizontal = enumName(list.props.FillDirection, 'Vertical') === 'Horizontal';
      const wraps = bool(list.props.Wraps, false);
      const gap = this.udimPx(list.props.Padding, horizontal ? contentW : contentH);
      const sizes = sorted.map((child) => {
        const [authoredW, authoredH] = authoredGuiSize(
          child, contentW, contentH);
        if (flexDeferredCross(child, horizontal,
          mainFlexOf(list, horizontal))) {
          const [w, h] = clampOnly(child, authoredW, authoredH);
          return { w, h, deferred: true };
        }
        const box = this.applySizeModifiers(child, {
          left: 0, top: 0, width: authoredW, height: authoredH,
        }, contentW, contentH);
        return { w: box.width, h: box.height, deferred: false };
      });
      let total = sizes.reduce(
        (sum, item) => sum + (horizontal ? item.w : item.h), 0,
      ) + gap * Math.max(0, sizes.length - 1);
      // Dua pass (ADR-0054, cermin Luau): garis wraps + cross
      // tiap garis, ItemLineAlignment berlaku saat Wraps juga.
      const lines: Array<{ first: number; last: number; cross: number }> = [];
      let lineStart = 0;
      let lineMain = 0;
      let lineCross = 0;
      sizes.forEach((item, i) => {
        const itemMain = horizontal ? item.w : item.h;
        const itemCross = horizontal ? item.h : item.w;
        const limit = horizontal ? contentW : contentH;
        if (wraps && i > lineStart &&
            lineMain + gap + itemMain > limit) {
          lines.push({ first: lineStart, last: i - 1, cross: lineCross });
          lineStart = i;
          lineMain = 0;
          lineCross = 0;
        }
        lineMain += (i > lineStart ? gap : 0) + itemMain;
        lineCross = Math.max(lineCross, itemCross);
      });
      if (sizes.length > 0) {
        lines.push({
          first: lineStart, last: sizes.length - 1, cross: lineCross,
        });
      }
      const beforeMain = applyFlex(sizes, sorted, horizontal,
        horizontal ? contentW : contentH, gap, lines,
        mainFlexOf(list, horizontal));
      this.remeasureCross(
        sizes, sorted, horizontal, contentW, contentH, beforeMain);
      for (const line of lines) {
        line.cross = 0;
        for (let i = line.first; i <= line.last; i++) {
          line.cross = Math.max(line.cross,
            horizontal ? sizes[i]!.h : sizes[i]!.w);
        }
      }
      total = sizes.reduce(
        (sum, item) => sum + (horizontal ? item.w : item.h), 0,
      ) + gap * Math.max(0, sizes.length - 1);
      const itemAlign = enumName(list.props.ItemLineAlignment, 'Automatic');
      const crossAlign = horizontal
        ? enumName(list.props.VerticalAlignment, 'Top')
        : enumName(list.props.HorizontalAlignment, 'Left');
      let cursorCross = horizontal ? pad.top : pad.left;
      for (const line of lines) {
        const availCross = wraps ? line.cross
          : (horizontal ? contentH : contentW);
        let cursorMain = horizontal ? pad.left : pad.top;
        const mainFlexMode = mainFlexOf(list, horizontal);
        const lineMainTotal = gap *
          Math.max(0, line.last - line.first) +
          sizes.slice(line.first, line.last + 1).reduce(
            (sum, item) => sum + (horizontal ? item.w : item.h), 0);
        const [spaceOffset, spaceGap] = spaceDist(
          mainFlexMode,
          (horizontal ? contentW : contentH) - lineMainTotal,
          line.last - line.first + 1);
        cursorMain += spaceOffset;
        if (!wraps && mainFlexMode === 'None') {
          if (horizontal) {
            const align = enumName(list.props.HorizontalAlignment, 'Left');
            if (align === 'Center') {
              cursorMain += Math.max(0, (contentW - total) / 2);
            }
            if (align === 'Right') {
              cursorMain += Math.max(0, contentW - total);
            }
          } else {
            const align = enumName(list.props.VerticalAlignment, 'Top');
            if (align === 'Center') {
              cursorMain += Math.max(0, (contentH - total) / 2);
            }
            if (align === 'Bottom') {
              cursorMain += Math.max(0, contentH - total);
            }
          }
        }
        for (let i = line.first; i <= line.last; i++) {
          const child = sorted[i]!;
          let { w, h } = sizes[i] ?? { w: 0, h: 0 };
          const itemCross = horizontal ? h : w;
          let offset = 0;
          const flexItem = flexOf(child);
          let align = itemAlign;
          if (flexItem) {
            const own = enumName(
              flexItem.item.props.ItemLineAlignment, 'Automatic');
            if (own !== 'Automatic') align = own;
          }
          if (align === 'Center' ||
              (align === 'Automatic' && crossAlign === 'Center')) {
            offset = (availCross - itemCross) / 2;
          } else if (align === 'End' ||
              (align === 'Automatic' &&
                (crossAlign === 'Bottom' || crossAlign === 'Right'))) {
            offset = availCross - itemCross;
          } else if (align === 'Stretch' ||
              (align === 'Automatic' &&
                crossFlexOf(list, horizontal) === 'Fill')) {
            if (horizontal) h = availCross;
            else w = availCross;
          }
          boxes.set(child.id, {
            left: horizontal ? cursorMain : cursorCross + offset,
            top: horizontal ? cursorCross + offset : cursorMain,
            width: w, height: h,
          });
          cursorMain += (horizontal ? w : h) + gap + spaceGap;
        }
        cursorCross += line.cross + gap;
      }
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
    // Anak flow Visible=false tidak dapat kotak flow; ia tetap
    // di-layout absolut (display none) supaya elemennya hidup.
    const paintOrder = [...objects].sort(
      (a, b) => num(a.props.ZIndex, 1) - num(b.props.ZIndex, 1),
    );
    let childExtentW = 0;
    let childExtentH = 0;
    paintOrder.forEach((child, index) => {
      const el = this.ensure(child, seen);
      if (paintCtx.behavior === 'Sibling') {
        const siblings = [...(parentEl.children ?? [])]
          .filter((childEl) => (childEl as HTMLElement).dataset
            ?.instanceId !== undefined);
        if (siblings[index] !== el) {
          this.moveElement(el, () => {
            if (typeof parentEl.insertBefore === 'function') {
              parentEl.insertBefore(el, siblings[index] ?? null);
            } else {
              parentEl.appendChild(el);
            }
          });
        }
      } else if (el.parentElement !== paintCtx.rootEl) {
        // Global (slice55): GuiObject diratakan ke rootEl
        // (akar LayerCollector / boundary terdekat) supaya
        // z-index rank global benar-benar bersaing lintas
        // subtree; urutan DOM tidak menentukan paint (rank
        // unik), jadi elemen yang sudah di rootEl tidak
        // dipindah (memindahkan node mem-blur TextBox fokus).
        this.moveElement(el, () => paintCtx.rootEl.appendChild(el));
      }
      const rawBox = boxes.get(child.id) ?? (() => {
        const resolved = resolveGuiBox(
          udim2(child.props.Position, [0, 0, 0, 0]),
          udim2(child.props.Size, [0, 100, 0, 100]),
          vec2(child.props.AnchorPoint),
          contentW,
          contentH,
          enumName(child.props.SizeConstraint, 'RelativeXY'),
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
      if (bool(child.props.Visible, true)) {
        childExtentW = Math.max(childExtentW, box.left + box.width);
        childExtentH = Math.max(childExtentH, box.top + box.height);
      }
      // Koordinat CSS beracuan padding-box rootEl paint:
      // offset konteks = asal authored parent relatif
      // padding-box rootEl (Sibling/boundary: -inset border
      // parent, slice49; Global datar: akumulasi box.left
      // ancestor plain). Dataset paint dibaca styleObject
      // (termasuk restyle hover tanpa layout ulang).
      el.dataset.zIndexBehavior = paintCtx.behavior;
      el.dataset.zRank = String(paintCtx.ranks.get(child.id) ?? '');
      el.dataset.ancestorVisible = paintCtx.ancestorVisible ? '1' : '0';
      el.dataset.scrollPan = paintCtx.scrollPan;
      this.styleObject(child, el, {
        ...box,
        left: paintCtx.offsetX + box.left,
        top: paintCtx.offsetY + box.top,
      });
      const boundary = paintCtx.behavior === 'Sibling' ||
        this.isPaintBoundary(child);
      this.layoutChildren(child, el, box.width, box.height, seen,
        childCellBoxes.get(child.id), {
          behavior: paintCtx.behavior,
          rootEl: boundary ? el : paintCtx.rootEl,
          offsetX: boundary
            ? -this.borderInset(child)
            : paintCtx.offsetX + box.left,
          offsetY: boundary
            ? -this.borderInset(child)
            : paintCtx.offsetY + box.top,
          ancestorVisible: paintCtx.ancestorVisible &&
            bool(child.props.Visible, true),
          ranks: paintCtx.ranks,
          scrollPan: this.scrollPanFor(child, paintCtx.scrollPan),
        });
    });
    if (parent.className === 'ScrollingFrame') {
      // Materialisasi extent SEBELUM scroll/retry (Dot PR84):
      // spacer kanvas authored (atau extent konten pada sumbu
      // AutomaticCanvasSize) harus sudah di DOM saat scrollTo
      // pertama, kalau tidak browser meng-clamp posisi ke
      // extent lama dan authored terlanjur terkonsumsi.
      const canvas = udim2(parent.props.CanvasSize, [0, 0, 2, 0]);
      const autoCanvas = enumName(
        parent.props.AutomaticCanvasSize, 'None');
      const hasPage = parent.children.some(
        (c) => c.className === 'UIPageLayout');
      // Sumbu AutomaticCanvasSize: extent konten saja,
      // authored CanvasSize lebih besar diabaikan pada
      // sumbu itu (cermin Luau canvasSize, Dot PR108
      // R3 P2). Floor halaman hanya sumbu non-auto.
      // childExtent memuat inset kiri/atas layout; extent
      // kanvas = konten + padding authored saja (slice53).
      const extentPadR = pad.right - scrollInset.left -
        scrollInset.right;
      const extentPadB = pad.bottom - scrollInset.bottom;
      const extentW = autoCanvas === 'X' ||
          autoCanvas === 'XY'
        ? Math.max(parentWidth, childExtentW + extentPadR)
        : hasPage
          ? Math.max(parentWidth, childExtentW + extentPadR,
              canvas[0] * parentWidth + canvas[1])
          : Math.max(parentWidth,
              canvas[0] * parentWidth + canvas[1]);
      const extentH = autoCanvas === 'Y' ||
          autoCanvas === 'XY'
        ? Math.max(parentHeight, childExtentH + extentPadB)
        : hasPage
          ? Math.max(parentHeight, childExtentH + extentPadB,
              canvas[2] * parentHeight + canvas[3])
          : Math.max(parentHeight,
              canvas[2] * parentHeight + canvas[3]);
      let spacer = [...(parentEl.children ?? [])].find(
        (childEl) => (childEl as HTMLElement).dataset
          ?.scrollSpacer) as HTMLElement | undefined;
      if (!spacer && typeof document !== 'undefined') {
        spacer = document.createElement('div');
        spacer.dataset.scrollSpacer = '1';
        parentEl.appendChild(spacer);
      }
      // Left + rtl (Dot PR125 R1 P2): overflow kanan tidak
      // scrollable di rtl, jadi konten+spacer digeser
      // -shift; scrollLeft DOM = authored X - shift
      // (negatif dari asal kanan, terbukti Chromium).
      // Anak sudah di-style ulang loop di atas tiap layout,
      // geseran diterapkan sesudahnya; restyle membaca
      // left terakhir sehingga geseran bertahan.
      const leftScroll = enumName(
        parent.props.VerticalScrollBarPosition, 'Right')
        === 'Left';
      const scrollShiftX = leftScroll
        ? Math.max(0, extentW - parentWidth) : 0;
      const shiftState = this.stateFor(parent.id);
      const shiftDelta = scrollShiftX
        - shiftState.scrollShiftX;
      // Extent/sisi berubah: baca CanvasPosition authored
      // yang sedang tampil SEBELUM geometry baru terpasang
      // (asal rtl bergeser sebesar delta), tapi restore
      // scrollLeft-nya SESUDAH geometry terpasang di
      // bawah: restore lebih dulu di-clamp Chromium ke
      // extent lama (growth X0: -600 -> -400, authored
      // tampil 200, assignment sama nilai tanpa echo;
      // Dot PR125 R2).
      const authoredXBefore = shiftDelta !== 0
        ? (parentEl.scrollLeft ?? 0) + shiftState.scrollShiftX
        : null;
      shiftState.scrollShiftX = scrollShiftX;
      parentEl.dataset.scrollShiftX = String(scrollShiftX);
      if (scrollShiftX > 0) {
        // Geser SEMUA anak paint langsung DOM boundary ini
        // sekali (Dot PR127 R1 P2): di bawah Global, cucu
        // plain Frame ter-hoist ke ScrollingFrame yang sama
        // dengan parent logisnya, jadi menggeser hanya anak
        // logis langsung meninggalkan cucu sebesar shift.
        // Turunan di dalam boundary bersarang bukan anak
        // langsung di sini: ia mewarisi geseran boundary-nya
        // dan tidak boleh digeser dua kali. Spacer extent
        // (tanpa instanceId) digeser terpisah di bawah.
        for (const childEl of [...(parentEl.children ?? [])]) {
          const el = childEl as HTMLElement;
          if (el.dataset?.instanceId === undefined) continue;
          const left = Number.parseFloat(el.style.left) || 0;
          el.style.left = `${left - scrollShiftX}px`;
        }
      }
      if (spacer) {
        Object.assign(spacer.style, {
          position: 'absolute',
          left: `${-scrollShiftX}px`, top: '0',
          width: `${extentW}px`, height: `${extentH}px`,
          pointerEvents: 'none', visibility: 'hidden',
        });
        spacer.dataset.extent = `${extentW}x${extentH}`;
      }
      if (authoredXBefore !== null) {
        parentEl.scrollLeft = authoredXBefore - scrollShiftX;
        // Echo yang ditekan adalah readback aktual sesudah
        // clamp browser (shrink bisa meng-clamp authored
        // lama), bukan target restore.
        shiftState.expectedEcho = [
          (parentEl.scrollLeft ?? 0) + scrollShiftX,
          parentEl.scrollTop ?? 0];
      }
      // Hanya CanvasPosition authored yang berubah yang
      // menggeser DOM (ADR-0054): snapshot refresh berkala
      // tidak lagi melawan scroll pengguna. Perubahan
      // authored dikenali dari seq authored script (Dot
      // PR84), bukan hanya beda nilai: reset script ke nilai
      // authored lama pada turn yang sama dengan ack scroll
      // pengguna tetap perintah, bukan ack basi.
      const state = this.stateFor(parent.id);
      const pageNode = parent.children.find(
        (c) => c.className === 'UIPageLayout');
      if (!pageNode) state.pageScroll = null;
      // Page-controlled: scroll efektif halaman aktif
      // menang atas CanvasPosition authored snapshot.
      const pos: [number, number] = pageNode &&
          state.pageScroll
        ? [...state.pageScroll]
        : vec2(parent.props.CanvasPosition);
      const authored = state.authoredCanvas;
      const scrollSeq = typeof parent.props.ScrollSeq === 'number'
        ? parent.props.ScrollSeq : null;
      const authoredSeq =
        typeof parent.props.CanvasAuthoredSeq === 'number'
          ? parent.props.CanvasAuthoredSeq : null;
      const authoredAtAck =
        typeof parent.props.CanvasAuthoredAtAck === 'number'
          ? parent.props.CanvasAuthoredAtAck : null;
      const authoredChanged = authoredSeq !== null &&
        authoredSeq !== state.appliedCanvasAuthoredSeq;
      // Authored yang ditulis sebelum laporan pengguna yang
      // belum ter-ack sudah dilewati scroll pengguna itu
      // (ack-nya menimpa CanvasPosition di Luau): jangan
      // rewinding DOM, konsumsi seq-nya sesudah ack menyusul.
      const authoredSuperseded = authoredChanged &&
        authoredAtAck !== null &&
        authoredAtAck < state.reportedScrollCount;
      const authoredApplicable = authoredChanged &&
        !authoredSuperseded;
      // Snapshot yang mengakui posisi scroll pengguna lama
      // (pengguna sudah scroll lebih jauh) bukan perintah
      // script: jangan rewinding DOM ke posisi basi itu.
      const staleAck = scrollSeq !== null
        ? scrollSeq < state.reportedScrollCount
        : state.reportedCanvas.some(([x, y]) =>
            Math.abs(x - pos[0]) < 0.5 && Math.abs(y - pos[1]) < 0.5) &&
          (Math.abs((parentEl.scrollLeft ?? 0)
              + state.scrollShiftX - pos[0]) >= 0.5 ||
            Math.abs((parentEl.scrollTop ?? 0) - pos[1]) >= 0.5);
      let scrollHidden = false;
      let scrollCursor: HTMLElement | null = parentEl;
      while (scrollCursor) {
        if (scrollCursor.style?.display === 'none') scrollHidden = true;
        scrollCursor = scrollCursor.parentElement;
      }
      const pendingRetry = state.pendingCanvas !== null &&
        Math.abs(state.pendingCanvas[0] - pos[0]) < 0.5 &&
        Math.abs(state.pendingCanvas[1] - pos[1]) < 0.5;
      const valueChanged = !authored ||
        Math.abs(authored[0] - pos[0]) >= 0.5 ||
        Math.abs(authored[1] - pos[1]) >= 0.5;
      // Page-controlled: pos derive geometri halaman
      // aktif; reorder mengubah pos tanpa authored seq
      // baru, tetap wajib apply (Dot PR108 R3 P2).
      const pageControlled = Boolean(pageNode &&
        state.pageScroll);
      const shouldApply = authoredApplicable || pendingRetry ||
        (authoredSeq === null && valueChanged) ||
        (pageControlled && valueChanged);
      if (authoredSuperseded && !staleAck &&
          !pageControlled) {
        state.appliedCanvasAuthoredSeq = authoredSeq;
        state.authoredCanvas = [pos[0], pos[1]];
        state.pendingCanvas = null;
      } else if (staleAck && !authoredApplicable &&
          !pageControlled) {
        // authoredCanvas tetap posisi terapan terakhir; ack
        // basi tidak boleh menyamar jadi perintah script.
      } else if (scrollHidden) {
        // Belum bisa scroll (ScreenGui nonaktif): jangan
        // konsumsi seq/posisi, coba lagi saat terlihat
        // (extent spacer di atas sudah termaterialisasi).
        if (shouldApply) state.pendingCanvas = [pos[0], pos[1]];
      } else if (shouldApply) {
        state.authoredCanvas = [pos[0], pos[1]];
        if (authoredSeq !== null) {
          state.appliedCanvasAuthoredSeq = authoredSeq;
        }
        if (typeof parentEl.scrollTo === 'function') {
          parentEl.scrollTo(pos[0] - state.scrollShiftX,
            pos[1]);
        } else {
          parentEl.scrollLeft = pos[0] - state.scrollShiftX;
          parentEl.scrollTop = pos[1];
        }
        const actual: [number, number] = [
          (parentEl.scrollLeft ?? 0) + state.scrollShiftX,
          parentEl.scrollTop ?? 0,
        ];
        // Echo yang ditekan adalah posisi aktual sesudah
        // clamp browser, bukan target authored.
        state.expectedEcho = actual;
        const scrollableX = bool(parent.props.ScrollingEnabled, true) &&
          enumName(parent.props.ScrollingDirection, 'XY') !== 'Y';
        const scrollableY = bool(parent.props.ScrollingEnabled, true) &&
          enumName(parent.props.ScrollingDirection, 'XY') !== 'X';
        const clampedX = scrollableX &&
          Math.abs(actual[0] - pos[0]) >= 0.5 &&
          pos[0] > Math.max(0, extentW - parentWidth);
        const clampedY = scrollableY &&
          Math.abs(actual[1] - pos[1]) >= 0.5 &&
          pos[1] > Math.max(0, extentH - parentHeight);
        // Ter-clamp extent: simpan pending, retry pada layout
        // berikutnya sesudah extent dimaterialisasi ulang
        // (kanvas/konten bisa tumbuh); scroll pengguna
        // membatalkannya di listener scroll.
        state.pendingCanvas = clampedX || clampedY
          ? [pos[0], pos[1]] : null;
      }
      parentEl.dataset.canvasPosition = `${pos[0]},${pos[1]}`;
    }
  }

  private udimPx(value: GuiValue | undefined, parent: number): number {
    const [scale, offset] = udim(value);
    return scale * parent + offset;
  }

  /** ScrollBarInset (slice53, cermin Luau guiLayout.scrollInset):
   *  ruang yang dimakan scrollbar dari jendela konten.
   *  Always = selalu (sumbu scroll aktif), ScrollBar = hanya
   *  bila kanvas efektif melampaui jendela sumbu itu, None =
   *  scrollbar melayang. Vertikal di sisi VerticalScrollBar-
   *  Position, horizontal di bawah. */
  private scrollInset(
    node: GuiNode,
    parentWidth: number,
    parentHeight: number,
  ): { left: number; right: number; bottom: number } {
    const none = { left: 0, right: 0, bottom: 0 };
    if (node.className !== 'ScrollingFrame' ||
        !bool(node.props.ScrollingEnabled, true)) return none;
    const thick = Math.max(0, num(node.props.ScrollBarThickness, 12));
    if (thick <= 0) return none;
    const dir = enumName(node.props.ScrollingDirection, 'XY');
    const canvas = udim2(node.props.CanvasSize, [0, 0, 2, 0]);
    let canvasW = Math.max(
      parentWidth, canvas[0] * parentWidth + canvas[1]);
    let canvasH = Math.max(
      parentHeight, canvas[2] * parentHeight + canvas[3]);
    // Sumbu AutomaticCanvasSize: extent efektif konten
    // yang menentukan overflow ScrollBar, bukan CanvasSize
    // authored (Dot PR125 R1 P2, cermin Luau). Ukur via
    // contentSize dengan guard: inner pengukuran memakai
    // inset authored, keputusan akhir dari extent terukur.
    const autoCanvas = enumName(
      node.props.AutomaticCanvasSize, 'None');
    if (autoCanvas !== 'None' && !this.scrollInsetMeasuring) {
      this.scrollInsetMeasuring = true;
      try {
        const content = this.contentSize(
          node, parentWidth, parentHeight);
        if (autoCanvas === 'X' || autoCanvas === 'XY') {
          canvasW = Math.max(parentWidth, content.width);
        }
        if (autoCanvas === 'Y' || autoCanvas === 'XY') {
          canvasH = Math.max(parentHeight, content.height);
        }
      } finally {
        this.scrollInsetMeasuring = false;
      }
    }
    const applies = (
      mode: string, scrollable: boolean,
    ): boolean => mode === 'Always' ||
      (mode === 'ScrollBar' && scrollable);
    const v = (dir === 'Y' || dir === 'XY') && applies(
      enumName(node.props.VerticalScrollBarInset, 'None'),
      canvasH > parentHeight) ? thick : 0;
    const h = (dir === 'X' || dir === 'XY') && applies(
      enumName(node.props.HorizontalScrollBarInset, 'None'),
      canvasW > parentWidth) ? thick : 0;
    const leftSide = enumName(
      node.props.VerticalScrollBarPosition, 'Right') === 'Left';
    return {
      left: leftSide ? v : 0,
      right: leftSide ? 0 : v,
      bottom: h,
    };
  }

  private styleObject(
    node: GuiNode,
    el: HTMLElement,
    box: { left: number; top: number; width: number; height: number },
  ): void {
    const props = node.props;
    // Global datar (slice55): descendant ancestor Visible=false
    // tidak lagi disembunyikan display:none ancestor DOM,
    // jadi visibilitas efektif ikut dataset layout.
    const visible = bool(props.Visible, true) &&
      el.dataset.ancestorVisible !== '0';
    const bgAlpha = 1 - THREE.MathUtils.clamp(
      num(props.BackgroundTransparency, 0), 0, 1,
    );
    const corner = node.children.find((c) => c.className === 'UICorner');
    const stroke = node.children.find((c) => c.className === 'UIStroke');
    // Frame.Style preset (slice52): penampilan preset
    // menggantikan BackgroundColor3/Border polos; UICorner
    // authored tetap menang radius, UIStroke tetap digambar.
    const preset = frameStylePreset(node);
    el.dataset.frameStyle = node.className === 'Frame'
      ? enumName(props.Style, 'Custom') : '';
    const radius = corner
      ? Math.max(0, this.udimPx(
          corner.props.CornerRadius, Math.min(box.width, box.height),
        ))
      : preset?.radius ?? 0;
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
      : preset ? 0 : num(props.BorderSizePixel, 1);
    // BorderSizePixel mengikuti BackgroundTransparency (V9):
    // label transparan tidak punya kotak border gelap — ini
    // kotak-kotak stray di screenshot Mancing/Desa. UIStroke
    // punya Transparency sendiri dan tidak ikut bg.
    const borderColor = strokeEnabled && !strokeOnText
      ? colorCss(stroke.props.Color, 1 - num(stroke.props.Transparency, 0))
      : colorCss(props.BorderColor3, bgAlpha);
    // BorderMode (slice49): border polos tumbuh keluar
    // (Outline, konten utuh), separuh keluar (Middle), atau
    // ke dalam saja (Inset) relatif dimensi GuiObject.
    // CSS border-box selalu ke dalam, jadi kotak visual
    // diperluas sebesar porsi luar di tiap sisi; layout
    // anak/AbsoluteSize tetap memakai box authored.
    // UIStroke kotak bukan BorderSizePixel: tidak ikut.
    const plainBorder = !(strokeEnabled && !strokeOnText);
    const borderMode = plainBorder
      ? enumName(props.BorderMode, 'Outline') : 'Inset';
    const borderOutset = plainBorder && borderSize > 0
      ? Math.max(0, borderSize - this.borderInset(node)) : 0;
    el.dataset.borderMode = borderMode;
    el.dataset.sizeConstraint =
      enumName(props.SizeConstraint, 'RelativeXY');
    // pointer-events hanya dari interaktivitas authored:
    // drag yang dimiliki diantar pointer capture, bukan
    // hit area. Menaikkan auto selama satu drag membuat
    // Frame yang Active-nya mati di tengah jalan menelan
    // pointer lain yang seharusnya mengenai tombol di
    // baliknya (Dot PR128 R3 P2).
    const interactive = BUTTONS.has(node.className) ||
      node.className === 'TextBox' ||
      node.className === 'ScrollingFrame' ||
      bool(props.Active, false);
    const gradient = node.children.find((c) => c.className === 'UIGradient');
    const gradientImage = gradient ? gradientCss(gradient) : null;
    const uiScale = node.children.find((c) => c.className === 'UIScale');
    const scale = uiScale ? num(uiScale.props.Scale, 1) : 1;
    if (stroke) {
      el.dataset.strokeLineJoin = enumName(
        stroke.props.LineJoinMode, 'Round');
      el.dataset.strokeZIndex = String(num(stroke.props.ZIndex, 1));
    }
    const rotation = num(props.Rotation, 0);
    const anchorPx: [number, number] = [
      borderOutset + vec2(props.AnchorPoint)[0] * box.width,
      borderOutset + vec2(props.AnchorPoint)[1] * box.height,
    ];
    const centerPx: [number, number] = [
      borderOutset + box.width / 2,
      borderOutset + box.height / 2,
    ];
    const transforms: string[] = [];
    if (rotation !== 0 && scale !== 1) {
      // Pivot independen (Dot PR121 R3): skala berporos
      // AnchorPoint, rotasi berporos pusat hasil skala,
      // jadi pusat tidak bergerak saat rotasi ditambah.
      // Dengan origin di anchor: T(d) R T(-d) S, d =
      // scale * (pusat - anchor).
      const dx = scale * (centerPx[0] - anchorPx[0]);
      const dy = scale * (centerPx[1] - anchorPx[1]);
      transforms.push(
        `translate(${dx}px, ${dy}px)`,
        `rotate(${rotation}deg)`,
        `translate(${-dx}px, ${-dy}px)`,
        `scale(${scale})`,
      );
    } else {
      if (rotation !== 0) transforms.push(`rotate(${rotation}deg)`);
      // UIScale: transform skala subtree visual; layout
      // authored, AbsoluteSize/Position Luau dikali skala
      // kumulatif (slice36) supaya sama dengan kotak ini.
      if (scale !== 1) transforms.push(`scale(${scale})`);
    }
    Object.assign(el.style, {
      position: 'absolute',
      left: `${box.left - borderOutset}px`,
      top: `${box.top - borderOutset}px`,
      width: `${box.width + borderOutset * 2}px`,
      height: `${box.height + borderOutset * 2}px`,
      display: visible ? 'flex' : 'none',
      boxSizing: 'border-box',
      backgroundColor: preset?.background
        ?? colorCss(props.BackgroundColor3, bgAlpha),
      boxShadow: preset?.shadow ?? '',
      border: borderSize > 0 ? `${borderSize}px solid ${borderColor}` : 'none',
      borderRadius: `${radius}px`,
      // ZIndexBehavior (slice55): Global = rank paint lintas
      // subtree dari layout (dataset, bertahan di restyle);
      // Sibling = ZIndex apa adanya di dalam parent.
      zIndex: el.dataset.zIndexBehavior === 'Global' &&
          el.dataset.zRank
        ? el.dataset.zRank
        : String(num(props.ZIndex, 1)),
      pointerEvents: interactive ? 'auto' : 'none',
      // Sentuh pada elemen interaktif milik GUI, bukan
      // gesture scroll browser: tanpa ini drag touch
      // kena pointercancel di tengah jalan. Pengecualian
      // tombol biasa di dalam ScrollingFrame (Dot PR128
      // R4 P2): pan native sumbu scroll ancestor harus
      // tetap jalan walau swipe mulai di atas tombol yang
      // mengisi baris daftar; browser mempertimbangkan
      // touch-action elemen awal gesture sampai scroll
      // container. Drag surface Active non-tombol tetap
      // menahan pan (none). ScrollingFrame scroll native,
      // TextBox editor native.
      touchAction: !interactive ||
          node.className === 'ScrollingFrame' ||
          node.className === 'TextBox' ? 'auto'
        : BUTTONS.has(node.className) && el.dataset.scrollPan
          ? el.dataset.scrollPan
          : 'none',
      // Longhand eksplisit selalu: shorthand overflow lalu
      // longhand '' menghapus nilai shorthand di CSSOM.
      // Container UIPageLayout meng-clip halaman
      // di luar viewport (slice41).
      overflowX: node.className === 'ScrollingFrame'
        ? (bool(props.ScrollingEnabled, true) &&
            enumName(props.ScrollingDirection, 'XY') !== 'Y'
            ? 'auto' : 'hidden')
        : node.className === 'ViewportFrame' ||
            node.children.some(
              (c) => c.className === 'UIPageLayout') ||
            bool(props.ClipsDescendants,
              node.className === 'CanvasGroup')
          ? 'hidden' : 'visible',
      overflowY: node.className === 'ScrollingFrame'
        ? (bool(props.ScrollingEnabled, true) &&
            enumName(props.ScrollingDirection, 'XY') !== 'X'
            ? 'auto' : 'hidden')
        : node.className === 'ViewportFrame' ||
            node.children.some(
              (c) => c.className === 'UIPageLayout') ||
            bool(props.ClipsDescendants,
              node.className === 'CanvasGroup')
          ? 'hidden' : 'visible',
      overscrollBehavior: node.className === 'ScrollingFrame'
        ? (enumName(props.ElasticBehavior, 'WhenScrollable') === 'Never'
            ? 'none' : 'auto')
        : '',
      scrollbarColor: node.className === 'ScrollingFrame'
        ? `${colorCss(props.ScrollBarImageColor3,
            1 - num(props.ScrollBarImageTransparency, 0))} transparent`
        : '',
      scrollbarWidth: node.className === 'ScrollingFrame'
        ? (num(props.ScrollBarThickness, 12) <= 0 ? 'none' : 'thin')
        : '',
      transform: transforms.join(' '),
      // Origin px = outset BorderMode + titik pivot
      // authored: anchor untuk UIScale (termasuk kombinasi,
      // rotasinya dikomposisi di transform), pusat untuk
      // rotasi saja (kontrak Rotation resmi).
      transformOrigin: scale !== 1
        ? `${anchorPx[0]}px ${anchorPx[1]}px`
        : rotation !== 0
          ? `${centerPx[0]}px ${centerPx[1]}px`
          : '',      // UIGradient menimpa BackgroundColor3; tanpa gradient,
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
      // CanvasGroup: GroupTransparency = opacity grup (anak ikut),
      // GroupColor3 = tint multiply seluruh grup (slice25).
      // Kelas lain: '' membersihkan filter basi; Image/TextButton
      // menimpa filter-nya sendiri sesudah Object.assign ini.
      opacity: node.className === 'CanvasGroup'
        ? String(1 - THREE.MathUtils.clamp(
            num(props.GroupTransparency, 0), 0, 1))
        : '',
      filter: this.groupTintFilter(node),
      fontFamily: 'system-ui, sans-serif',
      // Anak tidak mewarisi rtl ScrollingFrame Left
      // (slice53); teks menimpa direction sesudah assign.
      direction: 'ltr',
      margin: '0', padding: '0',
    });

    if (node.className === 'ScrollingFrame') {
      el.dataset.scrollingDirection =
        enumName(props.ScrollingDirection, 'XY');
      el.dataset.elasticBehavior =
        enumName(props.ElasticBehavior, 'WhenScrollable');
      el.dataset.scrollBarThickness =
        String(num(props.ScrollBarThickness, 12));
      el.dataset.verticalScrollBarPosition =
        enumName(props.VerticalScrollBarPosition, 'Right');
      el.dataset.verticalScrollBarInset =
        enumName(props.VerticalScrollBarInset, 'None');
      el.dataset.horizontalScrollBarInset =
        enumName(props.HorizontalScrollBarInset, 'None');
      el.dataset.scrollBarImages = [
        str(props.TopImage), str(props.MidImage), str(props.BottomImage),
      ].join('|');
      // VerticalScrollBarPosition Left (slice53): direction
      // rtl memindah scrollbar vertikal browser ke kiri;
      // anak GuiObject memaku direction ltr sendiri di
      // styleObject, teks TextDirection menimpa sesudahnya.
      el.style.direction =
        enumName(props.VerticalScrollBarPosition, 'Right') === 'Left'
          ? 'rtl' : 'ltr';
      const inset = this.scrollInset(node, box.width, box.height);
      el.dataset.scrollInset =
        `${inset.left},${inset.right},${inset.bottom}`;
    }

    if (TEXT_CLASSES.has(node.className)) {
      const text = str(props.Text);
      const isTextBox = node.className === 'TextBox';
      const richText = bool(props.RichText, false) && !isTextBox;
      // TextTruncate (slice43): kapasitas estimasi glyph
      // 0.56*fontSize; TextBox editor + TextScaled tidak
      // dipotong (nilai utuh / font menyesuaikan kotak).
      const truncateMode = enumName(props.TextTruncate, 'None');
      let truncateFont = num(props.TextSize, 8);
      const earlyConstraint = node.children.find(
        (c) => c.className === 'UITextSizeConstraint');
      if (earlyConstraint) {
        truncateFont = THREE.MathUtils.clamp(
          truncateFont,
          num(earlyConstraint.props.MinTextSize, 1),
          num(earlyConstraint.props.MaxTextSize, 100));
      }
      const perLine = truncateFont > 0
        ? Math.floor(box.width / (truncateFont * 0.56)) : 0;
      const maxLines = truncateFont > 0
        ? Math.max(1, Math.floor(box.height
          / (truncateFont * Math.max(0.01,
            num(props.LineHeight, 1))))) : 1;
      const maxGraphemesAll = num(props.MaxVisibleGraphemes, -1);
      const richSpansAll = richText ? parseRichText(text) : null;
      const plainFull = richSpansAll
        ? richSpansAll.map((span) => span.text).join('')
        : text;
      const mvgText = truncateGraphemes(plainFull, maxGraphemesAll);
      // Lebar tampil sejajar grapheme mvgText (P3 PR117):
      // MaxVisibleGraphemes memotong prefix sumber, jadi
      // lebar transform cukup di-slice sejumlah itu.
      // Skip bila tidak dipakai (P3 PR118): TextScaled
      // tidak dipotong dan mode None mengabaikan lebar.
      const widthsUsed = richSpansAll
        && !bool(props.TextScaled, false)
        && (truncateMode === 'AtEnd'
          || truncateMode === 'SplitWord');
      const displayWidths = widthsUsed
        ? transformedDisplayWidths(richSpansAll)
          .slice(0, graphemeCount(mvgText))
        : undefined;
      const display = isTextBox || bool(props.TextScaled, false)
        ? { text: mvgText, truncated: false,
            sourceKeep: graphemeCount(mvgText),
            sourceIndices: graphemeParts(mvgText)
              .map((_, i) => i) }
        : truncateDisplayText(
          mvgText,
          truncateMode, perLine, maxLines,
          bool(props.TextWrapped, false) || richText,
          displayWidths);
      el.dataset.textTruncate = truncateMode;
      el.dataset.textTruncated = display.truncated ? '1' : '';
      // XSS: hanya textContent (span RichText pun textContent),
      // markup Luau tidak pernah jadi HTML.
      if (isTextBox) {
        const input = (this.textEditors.get(node.id) ?? el) as
          HTMLInputElement;
        const state = this.stateFor(node.id);
        // Value authored menang, kecuali echo ketikan pengguna
        // yang sedang fokus (snapshot refresh tidak menimpa
        // kursor/ketikan). Tulis script dikenali dari seq
        // authored terpisah dari seq ack pengguna (Dot PR84):
        // reset script ke teks lama pada turn yang sama dengan
        // ack ketikan tetap diterapkan, sedangkan authored
        // yang sudah dilewati ketikan lebih baru tidak
        // me-rewind editor.
        const textSeq = typeof props.TextSeq === 'number'
          ? props.TextSeq : null;
        const authoredSeq =
          typeof props.TextAuthoredSeq === 'number'
            ? props.TextAuthoredSeq : null;
        const authoredAtAck =
          typeof props.TextAuthoredAtAck === 'number'
            ? props.TextAuthoredAtAck : null;
        const authoredChanged = authoredSeq !== null &&
          authoredSeq !== state.appliedTextAuthoredSeq;
        const authoredSuperseded = authoredChanged &&
          authoredAtAck !== null &&
          authoredAtAck < state.reportedTextCount;
        const authoredApplicable = authoredChanged &&
          !authoredSuperseded;
        // Seq membuktikan echo basi tanpa syarat fokus/display
        // (P2 Dot PR120 R2): swap MultiLine membuat focused
        // sesaat false sebelum refocus/release, dan echo basi
        // yang kebetulan sama dengan display cap (presentasi
        // pendek) tidak boleh mengganti backing draft utuh.
        // Legacy tanpa seq tetap hanya saat fokus, supaya
        // reset script unfocused lama tetap diterapkan.
        const staleAck = !authoredApplicable &&
          (textSeq !== null
            ? textSeq < state.reportedTextCount
            : state.focused && text !== input.value &&
              state.reportedTexts.includes(text));
        if (authoredApplicable ||
            (!staleAck && text !== state.lastReportedText)) {
          // Backing selalu teks penuh; display editor
          // unfocused di-cap MaxVisibleGraphemes, focused
          // utuh untuk kursor/seleksi (P2 Dot PR120).
          state.textBacking = text;
          const shown = state.focused ? text : mvgText;
          if (input.value !== shown) input.value = shown;
          state.lastReportedText = text;
        } else if (!state.focused &&
            input.value !== truncateGraphemes(
              state.textBacking, maxGraphemesAll)) {
          // Cap berubah / blur tanpa snapshot baru: display
          // mengikuti cap dari backing terakhir.
          input.value = truncateGraphemes(
            state.textBacking, maxGraphemesAll);
        }
        if (authoredChanged && authoredSeq !== null &&
            (authoredApplicable ||
              textSeq === null ||
              textSeq >= state.reportedTextCount)) {
          state.appliedTextAuthoredSeq = authoredSeq;
        }
        // Swap MultiLine yang menunggu refocus: pilih nilai
        // SEKALI di sini, sebelum refocus (Dot PR84 loop2).
        // Authored segar yang berlaku menggugurkan draft
        // lokal + seleksinya, termasuk reset script ke teks
        // yang identik dengan authored lama — kesamaan nilai
        // bukan bukti "tidak berubah", seq authored yang
        // bicara. Authored superseded/ack basi tidak
        // menggugurkan: ketikan lokal lebih baru menang.
        // Snapshot legacy tanpa seq authored: perubahan teks
        // dari sebelum swap tetap dianggap authored menang.
        if (state.preservePending || state.preserveFocus) {
          if (authoredApplicable ||
              (authoredSeq === null &&
                text !== state.preservedOldText)) {
            state.preservedValue = text;
            state.preservedSelection = [null, null, null];
          }
          state.preservedOldText = text;
          state.lastReportedText = state.preservedValue;
          // Draft terpilih otoritatif sebelum refocus/release
          // dilaporkan (P2 Dot PR120 R2): backing dan display
          // cap mengikuti preservedValue, bukan echo basi yang
          // mungkin sudah menulis backing/display di atas.
          // Refocus di bawah menimpa display cap ini dengan
          // nilai utuh yang sama; release melaporkan nilai
          // yang sama dan display tetap cap-nya.
          state.textBacking = state.preservedValue;
          if (state.preservePending) {
            input.value = truncateGraphemes(
              state.preservedValue, maxGraphemesAll);
          }
        }
        el.dataset.maxVisibleGraphemes = String(maxGraphemesAll);
        input.placeholder = str(props.PlaceholderText);
        input.readOnly = !bool(props.TextEditable, true);
        el.dataset.placeholderColor =
          colorCss(props.PlaceholderColor3, 0.7);
        input.style.setProperty?.('--placeholder-color',
          colorCss(props.PlaceholderColor3, 0.7));
        el.dataset.textEditable =
          bool(props.TextEditable, true) ? '1' : '0';
        // Perintah CaptureFocus/ReleaseFocus Luau (seq baru).
        const focusSeq = num(props.FocusSeq, 0);
        if (state.preservePending && !state.focused &&
            typeof input.focus === 'function') {
          state.preservePending = false;
          if (focusSeq !== state.focusSeq &&
              str(props.FocusAction).startsWith('release')) {
            state.preserveFocus = false;
            state.focusSeq = focusSeq;
            state.reportedTextCount++;
            this.stats.textBoxEvents++;
            this.options.onTextBox?.(
              node.id, 'focusLost', state.preservedValue,
              str(props.FocusAction) === 'releaseSubmitted', -1, -1);
          } else {
            // Nilai pilihan tunggal di atas; onFocus hanya
            // menerapkan preservedValue yang sama.
            input.value = state.preservedValue;
            input.focus();
            if (state.focused) state.focusSeq = focusSeq;
          }
        }
        if (focusSeq !== state.focusSeq) {
          const action = str(props.FocusAction);
          if (action === 'capture' &&
              typeof input.focus === 'function') {
            // Input di bawah ScreenGui nonaktif/tersembunyi
            // tidak bisa fokus: jangan konsumsi seq, coba lagi
            // pada snapshot berikutnya saat terlihat.
            let hidden = false;
            let cursorEl: HTMLElement | null = el;
            while (cursorEl) {
              if (cursorEl.style?.display === 'none') hidden = true;
              cursorEl = cursorEl.parentElement;
            }
            if (!hidden) {
              input.focus();
              if (state.focused ||
                  typeof document === 'undefined' ||
                  !('activeElement' in document) ||
                  document.activeElement === input) {
                state.focusSeq = focusSeq;
              }
            }
          } else if (action.startsWith('release') &&
              typeof input.blur === 'function') {
            state.focusSeq = focusSeq;
            state.enterBlur = action === 'releaseSubmitted';
            input.blur();
          } else {
            state.focusSeq = focusSeq;
          }
        }
        // CursorPosition/SelectionStart authored saat fokus;
        // snapshot basi (TextSeq tertinggal) tidak menggeser
        // kursor/seleksi ketikan yang lebih baru.
        const cursor = num(props.CursorPosition, -1);
        const selectionStale = textSeq !== null &&
          textSeq < state.reportedTextCount;
        if (!selectionStale && state.focused && cursor >= 1 &&
            typeof input.setSelectionRange === 'function') {
          const selection = num(props.SelectionStart, -1);
          const toUtf16 = (codepointPos: number) =>
            [...input.value].slice(0, codepointPos - 1)
              .join('').length;
          try {
            if (selection >= 1 && selection !== cursor) {
              const start = toUtf16(Math.min(selection, cursor));
              const end = toUtf16(Math.max(selection, cursor));
              if (input.selectionStart !== start ||
                  input.selectionEnd !== end ||
                  input.selectionDirection !==
                    (cursor < selection ? 'backward' : 'forward')) {
                input.setSelectionRange(start, end,
                  cursor < selection ? 'backward' : 'forward');
              }
            } else if (input.selectionStart !== toUtf16(cursor) ||
                input.selectionEnd !== toUtf16(cursor)) {
              input.setSelectionRange(toUtf16(cursor), toUtf16(cursor));
            }
          } catch { /* input type tidak mendukung seleksi */ }
        }
      } else if (richText) {
        const spans = parseRichText(text);
        // MaxVisibleGraphemes (slice27): potong kumulatif
        // antar-span; cache key ikut max supaya typewriter
        // (max naik per frame) benar-benar me-render ulang.
        // plainText dataset tetap teks penuh (TextScaled stabil).
        const maxGraphemes = num(props.MaxVisibleGraphemes, -1);
        const ellipsisCount = display.truncated
          ? Math.min(3, Math.max(0, perLine)) : 0;
        // Span direkonstruksi dari indeks grapheme sumber
        // yang dipertahankan: newline sintetik break paksa
        // bukan grapheme sumber (Dot PR111 R1) dan leading
        // space yang dibuang wrapper tidak menahan budget
        // (Dot PR111 R2). Prefix kontigu memakai jalur lama
        // supaya pemotongan MaxVisibleGraphemes identik.
        const indices = display.sourceIndices;
        const isPrefix = indices.every((src, i) => src === i);
        let visibleSpans = isPrefix
          ? truncateRichTextSpans(spans, indices.length)
          : retainRichTextSpans(spans, new Set(indices));
        if (display.truncated && ellipsisCount > 0) {
          const dots = '.'.repeat(ellipsisCount);
          visibleSpans = visibleSpans.length > 0
            ? visibleSpans.map((span, i) => i
              === visibleSpans.length - 1
              ? { ...span, text: span.text + dots } : span)
            : [{ text: dots }];
        }
        const richKey = `${maxGraphemes}\n${display.text}\n${text}`;
        if (el.dataset.richText !== richKey) {
          el.dataset.richText = richKey;
          el.textContent = '';
          // Satu paragraf inline (Dot PR113 R1 P2): span
          // RichText TIDAK boleh jadi flex item terpisah di
          // el (display:flex) — direction rtl membalik urutan
          // flex sehingga run Latin <b>A</b><i>B</i> tampil
          // B/A, padahal satu run LTR harus tetap A/B di
          // paragraf RTL. Wrapper ini satu-satunya flex item
          // teks; span di dalamnya inline dan bidi browser
          // mengurutkan run dalam satu paragraf. Direction/
          // unicode-bidi/text-align paragraf dipasang di
          // wrapper pada blok gaya teks di bawah; el hanya
          // alignment fisik (justify/align).
          const paragraph = document.createElement('span');
          paragraph.dataset.richParagraph = '1';
          Object.assign(paragraph.style, {
            display: 'block',
            minWidth: '0',
            maxWidth: '100%',
          });
          el.appendChild(paragraph);
          for (const span of visibleSpans) {
            const spanEl = document.createElement('span');
            // Satu kondisi stroke untuk webkitTextStroke +
            // paintOrder: tr saja pun keduanya (P3 Dot PR98).
            const hasStroke = span.strokeColor !== undefined
              || span.strokeThickness !== undefined
              || span.strokeTransparency !== undefined;
            spanEl.textContent = span.text;
            Object.assign(spanEl.style, {
              // Prioritas bobot: weight eksplisit/warisan >
              // <b> > bobot tersirat nama face (GothamBold).
              fontWeight: span.weight !== undefined
                ? String(span.weight)
                : span.bold ? '700'
                  : span.face ? fontWeightCss(span.face) : '',
              fontFamily: span.face ? fontFamilyCss(span.face) : '',
              fontStyle: span.italic ? 'italic' : '',
              fontVariantCaps: span.smallCaps ? 'small-caps' : '',
              textTransform: span.uppercase ? 'uppercase' : '',
              backgroundColor: span.markColor
                ? (strokeColorCss(
                  span.markColor,
                  1 - (span.markTransparency ?? 0),
                ) ?? '')
                : '',
              textDecoration: [
                span.underline ? 'underline' : '',
                span.strike ? 'line-through' : '',
              ].filter(Boolean).join(' '),
              color: span.color ?? '',
              fontSize: span.size ? `${span.size}px` : '',
              opacity: span.transparency !== undefined
                ? String(1 - span.transparency) : '',
              // Stroke RichText per-span (slice31); default
              // hitam/1px/opaque, paint-order supaya isi
              // glyph tidak tertutup stroke tebal.
              webkitTextStroke: hasStroke
                ? `${span.strokeThickness ?? 1}px `
                  + (strokeColorCss(
                    span.strokeColor ?? '#000000',
                    1 - (span.strokeTransparency ?? 0),
                  ) ?? '')
                : '',
              paintOrder: hasStroke ? 'stroke fill' : '',
              whiteSpace: 'pre-wrap',
            });
            paragraph.appendChild(spanEl);
          }
        }
        el.dataset.plainText = spans.map((span) => span.text).join('');
      } else {
        if (el.dataset.richText !== undefined) delete el.dataset.richText;
        // MaxVisibleGraphemes plain (slice27); TextBox di atas
        // tidak dipotong (nilai editor harus utuh).
        const visible = display.text;
        el.dataset.maxVisibleGraphemes =
          String(num(props.MaxVisibleGraphemes, -1));
        if (el.textContent !== visible) el.textContent = visible;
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
        const lines = measure.split(/\r\n|\r|\n/);
        const longest = Math.max(1, ...lines.map((l) => [...l].length));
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
      // TextDirection (slice45): arah dasar paragraf.
      // Auto = unicode-bidi plaintext (karakter kuat
      // pertama menentukan, seperti bidi Roblox);
      // LeftToRight/RightToLeft memaku direction.
      // Plain/TextBox: direction di el; rtl membalik sumbu
      // utama flex, jadi justifyContent dikompensasi supaya
      // TextXAlignment tetap fisik (Left = kiri) seperti
      // Roblox. RichText: direction di wrapper paragraf
      // inline (Dot PR113 R1 P2), el dipin LTR eksplisit
      // (P3: '' mewarisi ancestor RTL, sumbu flex terbalik)
      // dan justifyContent fisik langsung — span tidak lagi
      // flex item yang urutannya dibalik rtl. Plain Auto
      // (non-TextBox) juga dipin LTR (P3 Dot PR115:
      // transisi RichText->plain Auto di host RTL kehilangan
      // pin, '' mewarisi rtl dan Left fisik jadi kanan);
      // basis bidi Auto tetap dari unicode-bidi plaintext,
      // bukan direction el. TextBox tidak berubah: editor
      // native mewarisi host seperti sebelumnya.
      const textDirection = enumName(props.TextDirection, 'Auto');
      const rtl = textDirection === 'RightToLeft';
      const outerRtl = rtl && !richText;
      el.dataset.textDirection = textDirection;
      const paragraph = richText
        ? [...(el.children ?? [])].find(
            (childEl) => (childEl as HTMLElement).dataset
              ?.richParagraph) as HTMLElement | undefined
        : undefined;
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
      const fontCss = resolveFontCss(props);
      // TextBox: gaya teks milik editor native, wrapper hanya
      // kotak/latar/border + anak GuiObject bersarang.
      const textEl = isTextBox
        ? (this.textEditors.get(node.id) ?? el) : el;
      Object.assign(textEl.style, {
        color: colorCss(props.TextColor3, textAlpha),
        fontFamily: fontCss.fontFamily,
        // V7 kontras: tanpa TextStroke pun teks HUD tetap terbaca
        // di atas langit/terrain terang (bayangan halus default).
        textShadow: strokeAlpha > 0
          ? `0 1px 2px ${colorCss(strokeColor, strokeAlpha)}`
          : '0 1px 2px rgba(0,0,0,0.55)',
        webkitTextStroke: strokeAlpha > 0
          ? `${strokeWidth}px ${colorCss(strokeColor, strokeAlpha)}`
          : '',
        fontSize: `${fontSize}px`,
        fontWeight: fontCss.fontWeight,
        fontStyle: fontCss.fontStyle,
        justifyContent: xAlign === 'Center' ? 'center'
          : (xAlign === 'Left') !== outerRtl
            ? 'flex-start' : 'flex-end',
        alignItems: yAlign === 'Top' ? 'flex-start'
          : yAlign === 'Bottom' ? 'flex-end' : 'center',
        textAlign: xAlign.toLowerCase(),
        direction: richText ? 'ltr'
          : rtl ? 'rtl'
            : textDirection === 'LeftToRight'
              || (!isTextBox && textDirection === 'Auto')
              ? 'ltr' : '',
        unicodeBidi: !richText && textDirection === 'Auto'
          ? 'plaintext' : '',
        whiteSpace: bool(props.TextWrapped, false) || richText
          ? 'pre-wrap' : 'pre',
        overflowWrap: bool(props.TextWrapped, false) ? 'anywhere' : 'normal',
        lineHeight: String(num(props.LineHeight, 1)),
      });
      if (paragraph) {
        // Gaya paragraf RichText: direction/unicode-bidi
        // menentukan basis bidi satu paragraf inline;
        // textAlign fisik untuk baris wrap di dalam wrapper
        // (posisi wrapper sendiri dari justifyContent el).
        Object.assign(paragraph.style, {
          direction: rtl ? 'rtl'
            : textDirection === 'LeftToRight' ? 'ltr' : '',
          unicodeBidi: textDirection === 'Auto' ? 'plaintext' : '',
          textAlign: xAlign.toLowerCase(),
          whiteSpace: 'pre-wrap',
          overflowWrap: bool(props.TextWrapped, false)
            ? 'anywhere' : 'normal',
        });
      }
      if (isTextBox) {
        // Wrapper blok (bukan flex: anak absolut + editor
        // inset-0); editor transparan tanpa border/outline
        // bawaan supaya latar/UIStroke wrapper yang bicara.
        // Editor di bawah anak GuiObject (anak pertama +
        // zIndex 0), label non-interaktif tembus klik ke
        // editor sehingga fokus tetap tercapai.
        Object.assign(el.style, {
          display: visible ? 'block' : 'none',
        });
        Object.assign(textEl.style, {
          position: 'absolute', inset: '0',
          width: '100%', height: '100%',
          display: visible ? 'block' : 'none',
          boxSizing: 'border-box',
          backgroundColor: 'transparent',
          backgroundImage: '',
          border: 'none', borderRadius: '0',
          margin: '0', padding: '0',
          outline: 'none', resize: 'none',
          zIndex: '0',
          pointerEvents: 'auto',
          caretColor: colorCss(props.TextColor3, textAlpha),
        });
      }
    }

    if (IMAGE_CLASSES.has(node.className)) {
      const state = this.stateFor(node.id);
      // HoverImage/PressedImage ImageButton (ADR-0054).
      const image = node.className === 'ImageButton' &&
          state.pressed && str(props.PressedImage)
        ? str(props.PressedImage)
        : node.className === 'ImageButton' &&
            state.hover && str(props.HoverImage)
          ? str(props.HoverImage)
          : str(props.Image);
      el.dataset.image = image;
      el.dataset.hover = state.hover ? '1' : '0';
      el.dataset.pressed = state.pressed ? '1' : '0';
      const rectOffset = vec2(props.ImageRectOffset);
      const rectSize = vec2(props.ImageRectSize);
      const slice = typed(props.SliceCenter);
      el.dataset.imageRect =
        `${rectOffset[0]},${rectOffset[1]},${rectSize[0]},${rectSize[1]}`;
      el.dataset.sliceCenter = slice ? slice.join(',') : '';
      const localUrl = image ? this.options.assetUrl?.(image) ?? null : null;
      const scaleType = enumName(props.ScaleType, 'Stretch');
      const tile = udim2(props.TileSize, [1, 0, 1, 0]);
      const tileW = Math.max(1, tile[0] * box.width + tile[1]);
      const tileH = Math.max(1, tile[2] * box.height + tile[3]);
      // Nine-slice (slice50): ScaleType=Slice + SliceCenter
      // Rect(minX,minY,maxX,maxY) px sumber. Inset kanan/bawah
      // butuh ukuran natural aset (async, ter-cache); selama
      // belum diketahui fallback stretch dan dataset menandai
      // pending-size. ImageRect aktif: semantik slice-di-dalam
      // -rect tidak diaproksimasi diam-diam — fallback jalur
      // rect lama, dataset rect-unsupported.
      const sliceScale = Math.max(0, num(props.SliceScale, 1));
      el.dataset.sliceScale = String(sliceScale);
      const rectActive = rectSize[0] > 0 || rectSize[1] > 0;
      let sliceInsets: [number, number, number, number] | null =
        null;
      if (scaleType === 'Slice' && slice && slice.length >= 4 &&
          localUrl && !rectActive) {
        const natural = this.sliceNaturalSize(localUrl);
        if (natural) {
          const clampInset = (v: number, max: number) =>
            Math.min(max, Math.max(0, Number.isFinite(v) ? v : 0));
          const left = clampInset(slice[0] ?? 0, natural.width);
          const top = clampInset(slice[1] ?? 0, natural.height);
          const right = clampInset(
            natural.width - (slice[2] ?? natural.width),
            natural.width - left,
          );
          const bottom = clampInset(
            natural.height - (slice[3] ?? natural.height),
            natural.height - top,
          );
          sliceInsets = [top, right, bottom, left];
        }
      }
      el.dataset.sliceState = scaleType !== 'Slice' ? ''
        : !localUrl ? 'placeholder'
        : rectActive ? 'rect-unsupported'
        : sliceInsets ? 'active'
        : this.sliceAssetFailed(localUrl) ? 'load-failed'
        : 'pending-size';
      // Overlay nine-slice: anak absolut tanpa instanceId
      // (seperti placeholder/spacer, tidak ikut reconcile
      // anak GuiObject), zIndex -1 di atas latar elemen tapi
      // di bawah anak authored. border-image pada elemen
      // sendiri akan menggeser padding-box anak; overlay
      // menghindari itu. Posisi relatif padding-box sama
      // seperti anak authored: offset -inset (slice49).
      let sliceEl = [...(el.children ?? [])].find(
        (childEl) => (childEl as HTMLElement).dataset
          ?.sliceImage) as HTMLElement | undefined;
      if (sliceInsets && localUrl) {
        if (!sliceEl && typeof document !== 'undefined') {
          sliceEl = document.createElement('div');
          sliceEl.dataset.sliceImage = '1';
          el.appendChild(sliceEl);
        }
        if (sliceEl) {
          const [t, r, b, l] = sliceInsets;
          const widths = [t, r, b, l]
            .map((v) => `${v * sliceScale}px`).join(' ');
          const inset = this.borderInset(node);
          Object.assign(sliceEl.style, {
            position: 'absolute',
            left: `${-inset}px`,
            top: `${-inset}px`,
            width: `${box.width}px`,
            height: `${box.height}px`,
            boxSizing: 'border-box',
            borderStyle: 'solid',
            borderColor: 'transparent',
            borderWidth: widths,
            borderRadius: `${radius}px`,
            borderImageSource: `url("${localUrl}")`,
            borderImageSlice: `${t} ${r} ${b} ${l} fill`,
            borderImageWidth: widths,
            borderImageRepeat: 'stretch',
            imageRendering:
              enumName(props.ResampleMode, 'Default') === 'Pixelated'
                ? 'pixelated' : '',
            pointerEvents: 'none',
            zIndex: '-1',
          });
          sliceEl.dataset.insets = sliceInsets.join(',');
        }
      } else if (sliceEl) {
        sliceEl.remove();
      }
      if (localUrl) {
        for (const childEl of [...(el.children ?? [])]) {
          if ((childEl as HTMLElement).dataset?.placeholderLabel) {
            childEl.remove();
          }
        }
        Object.assign(el.style, {
          // Slice aktif digambar overlay border-image saja;
          // latar stretch elemen dimatikan supaya tidak dobel.
          backgroundImage: sliceInsets ? '' : `url("${localUrl}")`,
          backgroundSize: scaleType === 'Fit' ? 'contain'
            : scaleType === 'Crop' ? 'cover'
            : scaleType === 'Tile' ? `${tileW}px ${tileH}px`
            : '100% 100%',
          backgroundRepeat: scaleType === 'Tile' ? 'repeat' : 'no-repeat',
          // ImageRectOffset menggeser sumber (aproksimasi px
          // authored; ukuran natural aset lokal tidak diketahui
          // sinkron, dicatat ADR-0054).
          backgroundPosition: rectSize[0] > 0 || rectSize[1] > 0
            ? `${-rectOffset[0]}px ${-rectOffset[1]}px` : 'center',
          imageRendering:
            enumName(props.ResampleMode, 'Default') === 'Pixelated'
              ? 'pixelated' : '',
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
          imageRendering:
            enumName(props.ResampleMode, 'Default') === 'Pixelated'
              ? 'pixelated' : '',
        });
        const label = image ? `Image ${image}` : 'Image';
        let labelEl = [...(el.children ?? [])].find(
          (childEl) => (childEl as HTMLElement).dataset
            ?.placeholderLabel) as HTMLElement | undefined;
        if (!labelEl && typeof document !== 'undefined') {
          labelEl = document.createElement('span');
          labelEl.dataset.placeholderLabel = '1';
          el.appendChild(labelEl);
        }
        if (labelEl && labelEl.textContent !== label) {
          labelEl.textContent = label;
        }
        el.dataset.placeholder = '1';
      }
      el.style.opacity = String(1 - THREE.MathUtils.clamp(
        num(props.ImageTransparency, 0), 0, 1,
      ));
      // ImageColor3 multiply kanal eksak via feColorMatrix
      // (slice26; sebelumnya luminansi aproksimasi). Filter
      // elemen ikut menint latar/anak DOM — batasan tercatat.
      // AutoButtonColor tetap brightness sesudahnya.
      const parts: string[] = [];
      const tintUrl = this.imageTintFilter(node);
      if (tintUrl) parts.push(tintUrl);
      if (BUTTONS.has(node.className) &&
          bool(props.AutoButtonColor, true)) {
        if (state.pressed) parts.push('brightness(0.720)');
        else if (state.hover) parts.push('brightness(0.880)');
      }
      el.style.filter = parts.join(' ');
    }

    if (node.className === 'TextButton') {
      const state = this.stateFor(node.id);
      el.style.filter = bool(props.AutoButtonColor, true)
        ? (state.pressed ? 'brightness(0.72)'
          : state.hover ? 'brightness(0.88)' : '')
        : '';
    }

    if (node.className === 'ViewportFrame') {
      this.drawViewport(node, el, box);
    }
  }

  /** Gambar scene ViewportFrame ke canvas anak (ADR-0054).
   * Hanya bila scene/kotak berubah (key), bukan tiap refresh. */
  private drawViewport(
    node: GuiNode,
    el: HTMLElement,
    box: { width: number; height: number },
  ): void {
    let canvas = this.viewportCanvases.get(node.id) as
      HTMLCanvasElement | undefined;
    if (!canvas) {
      canvas = document.createElement('canvas') as HTMLCanvasElement;
      canvas.dataset.viewportCanvas = node.id;
      Object.assign(canvas.style, {
        position: 'absolute', inset: '0', pointerEvents: 'none',
      });
      this.viewportCanvases.set(node.id, canvas);
    }
    if (canvas.parentElement !== el &&
        (canvas as unknown as { parent?: unknown }).parent !== el) {
      el.appendChild(canvas);
    }
    const scene = node.viewport;
    el.dataset.viewportParts = String(scene?.total ?? 0);
    el.dataset.viewportTruncated = scene?.truncated ? '1' : '0';
    el.dataset.viewportCamera = scene?.camera?.id ?? '';
      el.dataset.viewportCameraFov = String(scene?.camera?.fieldOfView ?? '');
    const state = this.stateFor(node.id);
    const key = JSON.stringify([
      Math.round(box.width), Math.round(box.height),
      scene, node.props.Ambient, node.props.LightColor,
      node.props.LightDirection, node.props.ImageColor3,
      node.props.ImageTransparency,
    ]);
    if (key === state.viewportKey) return;
    state.viewportKey = key;
    const polygons = viewportPolygons(node, box.width, box.height);
    el.dataset.viewportPolygons = String(polygons.length);
    if (typeof canvas.getContext !== 'function') return;
    const dpr = Math.min(2,
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    canvas.width = Math.max(1, Math.round(box.width * dpr));
    canvas.height = Math.max(1, Math.round(box.height * dpr));
    canvas.style.width = `${box.width}px`;
    canvas.style.height = `${box.height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    for (const polygon of polygons) {
      ctx.beginPath();
      polygon.points.forEach(([x, y], i) => {
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = polygon.fill;
      ctx.fill();
    }
    this.stats.viewportDraws++;
    this.stats.viewportParts = scene?.total ?? 0;
  }

  /** Reset sesi: cabut semua elemen HUD (tidak ada orphan). */
  dispose(): void {
    this.root.remove();
    this.elements.clear();
    this.worldLayoutSize.clear();
    this.guiState.clear();
    this.viewportCanvases.clear();
    this.tintFilters.clear();
    this.filterDefs = null;
    this.snapshot = { screen: [], world: [] };
    this.worldOverrides = new Map();
  }
}
