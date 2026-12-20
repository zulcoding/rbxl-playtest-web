import * as THREE from 'three';
import { waitForShot } from '../character/shotQueue';
import type { BundleAsset, BundleInstance } from '../bundle/validateBundle';
import { getEnumName, getVector3 } from './typed';
import type { GuiNode, GuiValue, GuiWorldOverride } from '../luau/DataModel';
import { rectsOverlap, type PlacedLabel } from '../gui/layoutLabels';
import {
  parseRichText, resolveFontCss, truncateCodeUnits,
  truncateGraphemes,
} from '../gui/DomHud';
import { BILLBOARD_REF_PPS, MAX_WORLD_LABELS, pixelsPerStud, type UDim2Tuple } from '../gui/worldLabels';

export function parseWorldGuiParam(params: URLSearchParams): '3d' | 'dom' {
  const values = params.getAll('worldGui');
  return values.length === 1 && values[0] === 'dom' ? 'dom' : '3d';
}

const faces: Record<string, [axis: number, sign: number, yaw: number, pitch: number]> = {
  Front: [2, -1, Math.PI, 0], Back: [2, 1, 0, 0],
  Left: [0, -1, -Math.PI / 2, 0], Right: [0, 1, Math.PI / 2, 0],
  Top: [1, 1, 0, -Math.PI / 2], Bottom: [1, -1, 0, Math.PI / 2],
};

export function surfaceFaceAxes(face: string) {
  return (Object.hasOwn(faces, face) ? faces[face] : faces.Front)!;
}

export function surfaceFace(face: string, size: readonly number[]) {
  const [axis, sign, yaw, pitch] = surfaceFaceAxes(face);
  const width = size[axis === 0 ? 2 : 0] ?? 0;
  const height = size[axis === 1 ? 2 : 1] ?? 0;
  const offset = new THREE.Vector3().setComponent(axis, sign * ((size[axis] ?? 0) / 2 + 0.002));
  const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0));
  return { width, height, offset, rotation };
}

export function billboardStuds(size: UDim2Tuple, depth: number, height: number, fov: number, out = new THREE.Vector3()) {
  const pps = pixelsPerStud(depth, height, fov);
  return out.set(Math.max(0, size[0] + size[1] / pps), Math.max(0, size[2] + size[3] / pps), 1);
}

export function signOpacity(distance: number, max: number): number {
  return max <= 0 ? 1 : THREE.MathUtils.clamp(4 * (1 - distance / max), 0, 1);
}

interface Layers { enabled: boolean; subtree?: ReadonlySet<string> | undefined; guiAncestors?: ReadonlySet<string> | undefined }
export function signInLayer(node: Pick<GuiNode, 'id' | 'adorneeId'>, layers: Layers): boolean {
  return layers.enabled && (!layers.subtree || layers.subtree.has(node.id) ||
    !!layers.guiAncestors?.has(node.id) || (!!node.adorneeId && layers.subtree.has(node.adorneeId)));
}

function number(v: GuiValue | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function values(v: GuiValue | undefined): number[] {
  return typeof v === 'object' && v && '__t' in v && Array.isArray(v.v) ? v.v : [];
}
function enumName(v: GuiValue | undefined, fallback: string): string {
  return typeof v === 'object' && v && '__enum' in v ? v.__enum : fallback;
}
function sizeValue(v: GuiValue | undefined, fallback: UDim2Tuple): UDim2Tuple {
  const a = values(v);
  return a.length >= 4 ? [a[0]!, a[1]!, a[2]!, a[3]!] : fallback;
}
function cssColor(v: GuiValue | undefined, gray: number, alpha: number): string {
  const [r = gray, g = gray, b = gray] = values(v);
  const channel = (x: number) => Math.round(255 * THREE.MathUtils.clamp(x, 0, 1));
  return `rgba(${channel(r)},${channel(g)},${channel(b)},${alpha})`;
}
const alpha = (v: GuiValue | undefined, fallback: number) => 1 - THREE.MathUtils.clamp(number(v, fallback), 0, 1);

export function localImagePaths(assets: readonly BundleAsset[]): Map<string, string> {
  const urls = new Map<string, string>();
  for (const { assetId, localPath, placeholder } of assets) {
    // Hanya path relatif/root lokal; tolak skema, host, dan backslash.
    if (!placeholder && localPath && /^(?!\/\/)[\w./-]+(?:\?[\w=&.-]+)?$/.test(localPath)) {
      urls.set(assetId, localPath);
    }
  }
  return urls;
}

// Properti authored tambahan yang tidak dibawa snapshot GUI lama.
export function authoredWorldGuiOptions(instances: readonly BundleInstance[]) {
  const options = new Map<string, { offset?: THREE.Vector3; sizingMode?: string }>();
  for (const inst of instances) {
    if (inst.className === 'BillboardGui') {
      const offset = getVector3(inst, 'StudsOffsetWorldSpace');
      if (offset) options.set(inst.id, { offset });
    } else if (inst.className === 'SurfaceGui') {
      const sizingMode = getEnumName(inst, 'SizingMode');
      if (sizingMode) options.set(inst.id, { sizingMode });
    }
  }
  return options;
}

interface Paint {
  x: number; y: number; w: number; h: number;
  background: string | null;
  text: string; color: string; size: number; scaled: boolean; wrapped: boolean;
  alignX: string; alignY: string; direction: string;
  fontFamily: string; fontWeight: string; fontStyle: string;
  image: string | null; imageAlpha: number;
}

export function signPaint(node: GuiNode, width: number, height: number, images: ReadonlyMap<string, string>) {
  const ops: Paint[] = [];
  const visit = (parent: GuiNode, left: number, top: number, pw: number, ph: number) => {
    const children = [...parent.children].sort((a, b) => number(a.props.ZIndex, 1) - number(b.props.ZIndex, 1));
    for (const child of children) {
      const p = child.props;
      if (p.Visible === false) continue;
      const [ws, wo, hs, ho] = sizeValue(p.Size, [1, 0, 1, 0]);
      const [xs, xo, ys, yo] = sizeValue(p.Position, [0, 0, 0, 0]);
      const w = ws * pw + wo, h = hs * ph + ho;
      if (!(w > 0 && h > 0)) continue;
      const [ax = 0, ay = 0] = values(p.AnchorPoint);
      const x = left + xs * pw + xo - ax * w, y = top + ys * ph + yo - ay * h;
      const isText = child.className === 'TextLabel' || child.className === 'TextButton';
      const isImage = child.className === 'ImageLabel';
      const textAlpha = alpha(p.TextTransparency, 0);
      // MaxVisibleGraphemes (slice48): batas grapheme
      // terlihat sama seperti DomHud slice27; RichText
      // dihitung dari teks terlihat (markup bukan grapheme).
      // Tanpa batas (-1/absen) teks mentah lama dipertahankan.
      const maxGraphemes = number(p.MaxVisibleGraphemes, -1);
      const visibleText = typeof p.Text === 'string'
        && maxGraphemes >= 0
        ? truncateGraphemes(
          p.RichText === true
            ? parseRichText(p.Text).map((span) => span.text).join('')
            : p.Text,
          maxGraphemes)
        : p.Text;
      // Cap 4096 code unit di batas grapheme (P3 Dot
      // PR120): ZWJ yang melintasi batas dibuang utuh.
      const text = isText && textAlpha && typeof visibleText === 'string'
        ? truncateCodeUnits(visibleText.trim(), 4096) : '';
      const imageAlpha = alpha(p.ImageTransparency, 0);
      const image = isImage && imageAlpha && typeof p.Image === 'string' ? images.get(p.Image) ?? null : null;
      // Image yang tak tersedia tidak memunculkan kotak placeholder.
      if (text || image || child.className === 'Frame') {
        const bg = alpha(p.BackgroundTransparency, 0);
        ops.push({ x, y, w, h, background: bg ? cssColor(p.BackgroundColor3, 1, bg) : null,
          text, color: cssColor(p.TextColor3, 0, textAlpha), size: number(p.TextSize, 14),
          scaled: p.TextScaled === true, wrapped: p.TextWrapped === true,
          alignX: enumName(p.TextXAlignment, 'Center'), alignY: enumName(p.TextYAlignment, 'Center'),
          direction: enumName(p.TextDirection, 'Auto'),
          ...resolveFontCss(p), image, imageAlpha });
      }
      visit(child, x, y, w, h);
    }
  };
  visit(node, 0, 0, width, height);
  return ops.some((op) => op.text || op.image) ? ops : [];
}

export function signTextureKey(width: number, height: number, ops: readonly Paint[]): string {
  return JSON.stringify([width, height, ops]);
}

function linesFor(ctx: CanvasRenderingContext2D, text: string, wrapped: boolean, width: number): string[] {
  return text.split(/\r?\n/).flatMap((line) => {
    if (!wrapped) return [line];
    const lines: string[] = [];
    let current = '';
    for (const word of line.split(/\s+/)) {
      const next = current ? `${current} ${word}` : word;
      if (current && ctx.measureText(next).width > width) { lines.push(current); current = word; }
      else current = next;
    }
    return [...lines, current];
  });
}

// Hasil raster tiga keadaan, jangan dicampur:
// - ready reject: raster gagal/dibatalkan (abort) — entry terminal,
//   diinvalidasi, retry meraster ulang.
// - ready resolve true: degraded — sebagian ImageLabel gagal fetch/decode
//   (mis. 503 sementara) dan digambar transparan untuk shot ini, tetapi
//   entry tidak dicache sebagai sukses permanen; ready() berikutnya
//   meraster ulang (retry transien eksplisit, bukan per frame update()).
// - ready resolve false/void: sukses penuh, boleh dicache.
type Rasterize = (width: number, height: number, ops: readonly Paint[]) => {
  texture: THREE.Texture; close?: () => void; ready?: Promise<boolean | void>;
};
const rasterize: Rasterize = (width, height, ops) => {
  const canvas = document.createElement('canvas');
  const scale = Math.min(2, 512 / width, 256 / height);
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const texture = new THREE.CanvasTexture(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return { texture };
  ctx.scale(canvas.width / width, canvas.height / height);
  const images = new Map<string, ImageBitmap>();
  const abort = new AbortController();
  const paint = () => {
    ctx.clearRect(0, 0, width, height);
    for (const op of ops) {
      ctx.save();
      ctx.beginPath(); ctx.rect(op.x, op.y, op.w, op.h); ctx.clip();
      const bitmap = op.image ? images.get(op.image) : undefined;
      if (op.background && (!op.image || bitmap)) {
        ctx.fillStyle = op.background; ctx.fillRect(op.x, op.y, op.w, op.h);
      }
      if (bitmap) {
        ctx.globalAlpha = op.imageAlpha;
        ctx.drawImage(bitmap, op.x, op.y, op.w, op.h);
        ctx.globalAlpha = 1;
      }
      if (op.text) {
        const layout = (size: number) => {
          ctx.font = `${op.fontStyle} ${op.fontWeight} ${size}px ${op.fontFamily}`;
          return linesFor(ctx, op.text, op.wrapped, op.w);
        };
        let size = Math.max(1, Math.min(op.size, 1024));
        if (op.scaled) {
          let low = 1, high = Math.min(1024, Math.max(1, Math.floor(op.h / 1.2)));
          while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            const lines = layout(mid);
            if (lines.length * mid * 1.2 <= op.h && lines.every((line) => ctx.measureText(line).width <= op.w)) low = mid;
            else high = mid - 1;
          }
          size = low;
        }
        const lines = layout(size), advance = size * 1.2;
        const x = op.alignX === 'Left' ? 0 : op.alignX === 'Right' ? op.w : op.w / 2;
        const y = op.alignY === 'Top' ? 0 : op.alignY === 'Bottom' ? op.h - lines.length * advance : (op.h - lines.length * advance) / 2;
        ctx.fillStyle = op.color;
        ctx.textAlign = op.alignX === 'Left' ? 'left' : op.alignX === 'Right' ? 'right' : 'center';
        ctx.textBaseline = 'middle';
        // TextDirection (slice45): arah dasar paragraf
        // canvas; Auto = inherit (bidi bawaan canvas).
        ctx.direction = op.direction === 'RightToLeft' ? 'rtl'
          : op.direction === 'LeftToRight' ? 'ltr' : 'inherit';
        lines.forEach((line, i) => ctx.fillText(line, op.x + x, op.y + y + (i + 0.5) * advance));
      }
      ctx.restore();
    }
    texture.needsUpdate = true;
  };
  paint();
  const paths = new Set(ops.flatMap((op) => op.image ? [op.image] : []));
  let degraded = false;
  const ready = Promise.all([...paths].map((path) => {
    // Tolak redirect: asset yang tercantum di bundle tidak boleh beralih ke cloud.
    return fetch(new URL(path, location.href), { mode: 'same-origin', redirect: 'error', signal: abort.signal })
      .then((res) => { if (!res.ok) throw new Error('Aset lokal tidak tersedia'); return res.blob(); })
      .then((blob) => createImageBitmap(blob))
      .then((bitmap) => {
        if (abort.signal.aborted) { bitmap.close(); return; }
        images.set(path, bitmap);
      }).catch((error: unknown) => {
        // Abort bukan fallback sukses: teruskan agar entry diinvalidasi
        // dan tidak dicache sebagai transparan permanen. Kegagalan
        // fetch/decode lain (mis. 503 sementara) tetap transparan untuk
        // shot ini, tetapi ditandai degraded agar ready() berikutnya retry.
        if (abort.signal.aborted) throw error;
        degraded = true;
      });
  })).then(() => {
    if (!abort.signal.aborted && images.size) paint();
    return degraded;
  });
  return { texture, ready, close: () => { abort.abort(); for (const bitmap of images.values()) bitmap.close(); images.clear(); } };
};

interface Sign {
  node: GuiNode; mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  size: UDim2Tuple; face: ReturnType<typeof surfaceFace> | null; partSize: readonly number[];
  offset: THREE.Vector3; worldOffset: THREE.Vector3;
  maxDistance: number; distance: number;
  // Raster ditunda sampai sign eligible layer/terlihat (Dot PR62):
  // sign di luar capture layer tidak memulai kerja gambar.
  key: string; width: number; height: number; ops: ReturnType<typeof signPaint>;
}
const nearest = (a: Sign, b: Sign) => a.distance - b.distance || a.node.id.localeCompare(b.node.id);

// Entry raster bersama per key layout. `waiters` menghitung ready() aktif
// yang menunggu entry ini: entry pending hanya dibatalkan bila waiter
// terakhirnya berakhir (abort/gagal), tidak selama shot lain masih menunggu.
interface TextureEntry {
  texture: THREE.Texture; close?: () => void; ready?: Promise<boolean | void>;
  settled: boolean; failed: boolean; degraded: boolean; waiters: number;
}

export class WorldGui {
  readonly group = new THREE.Group();
  private readonly geometry = new THREE.PlaneGeometry(1, 1);
  private readonly textures = new Map<string, TextureEntry>();
  private readonly signs = new Map<string, Sign>();
  private readonly candidates: Sign[] = [];
  private readonly eye = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly temp = new THREE.Vector3();
  private readonly viewMatrix = new THREE.Matrix4();
  private readonly partMatrix = new THREE.Matrix4();
  private readonly partRotation = new THREE.Quaternion();
  private readonly cameraRotation = new THREE.Quaternion();
  private readonly frustum = new THREE.Frustum();
  private readonly sphere = new THREE.Sphere();
  private layers: Layers = { enabled: true };
  private overrides: ReadonlyMap<string, GuiWorldOverride> = new Map();
  private visible = 0;
  private disposed = false;

  constructor(
    private readonly images: ReadonlyMap<string, string>,
    private readonly anisotropy = 1,
    private readonly raster: Rasterize = rasterize,
    private readonly authored: ReturnType<typeof authoredWorldGuiOptions> = new Map(),
  ) {
    this.group.name = '__worldGui';
    // Sign digambar setelah blend dunia dan decal yang menempel muka.
    this.group.renderOrder = 2;
  }

  setLayers(layers: Layers): void { this.layers = layers; }

  sync(nodes: readonly GuiNode[], overrides: ReadonlyMap<string, GuiWorldOverride>): void {
    if (this.disposed) return;
    this.overrides = overrides;
    const usedTextures = new Set<string>();
    const usedSigns = new Set<string>();
    for (const node of nodes) {
      const p = node.props;
      const override = node.adorneeId ? overrides.get(node.adorneeId) : undefined;
      const partSize = override?.size ?? node.adorneeSize ?? [0, 0, 0];
      const face = node.className === 'SurfaceGui' ? surfaceFace(enumName(p.Face, 'Front'), partSize) : null;
      const size = sizeValue(p.Size, [0, 200, 0, 50]);
      const authored = this.authored.get(node.id);
      const [cx, cy] = values(p.CanvasSize);
      const pps = Math.max(1, number(p.PixelsPerStud, 50));
      const fixed = enumName(p.SizingMode, authored?.sizingMode ?? 'FixedSize') !== 'PixelsPerStud';
      const width = face ? (fixed && cx && cx > 0 ? cx : face.width * pps) : size[0] * BILLBOARD_REF_PPS + size[1];
      const height = face ? (fixed && cy && cy > 0 ? cy : face.height * pps) : size[2] * BILLBOARD_REF_PPS + size[3];
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
      const ops = signPaint(node, width, height, this.images);
      if (!ops.length) continue;
      const key = signTextureKey(width, height, ops);
      usedTextures.add(key); usedSigns.add(node.id);
      const old = this.signs.get(node.id);
      const mesh = old?.mesh ?? new THREE.Mesh(this.geometry, new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false, toneMapped: false, fog: false, alphaTest: 0.005,
        // Bias depth kecil (ADR-0046): sign di muka sendiri /
        // papan bertumpuk coplanar tidak z-fight, geometri lain
        // yang benar-benar di depan tetap menghalangi.
        polygonOffset: true, polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }));
      if (!old) { this.group.add(mesh); mesh.visible = false; }
      const existing = this.textures.get(key);
      if (existing && mesh.material.map !== existing.texture) {
        mesh.material.map = existing.texture; mesh.material.needsUpdate = true;
      }
      const top = p.AlwaysOnTop === true;
      mesh.material.depthTest = !top;
      mesh.renderOrder = top ? 1000 : 1;
      this.signs.set(node.id, { node, mesh, face, partSize, size, distance: 0, key, width, height, ops,
        offset: new THREE.Vector3().fromArray([...values(p.StudsOffset), 0, 0, 0]),
        worldOffset: values(p.StudsOffsetWorldSpace).length === 3
          ? new THREE.Vector3().fromArray(values(p.StudsOffsetWorldSpace)) : authored?.offset ?? new THREE.Vector3(),
        maxDistance: number(p.MaxDistance, 0) });
    }
    for (const [id, sign] of this.signs) if (!usedSigns.has(id)) {
      sign.mesh.removeFromParent(); sign.mesh.material.dispose(); this.signs.delete(id);
    }
    for (const [key, entry] of this.textures) if (!usedTextures.has(key)) {
      entry.close?.(); entry.texture.dispose(); this.textures.delete(key);
    }
  }

  update(camera: THREE.PerspectiveCamera, viewportHeight: number): void {
    this.visible = 0;
    this.candidates.length = 0;
    if (!this.signs.size) return;
    camera.updateWorldMatrix(true, false);
    camera.getWorldPosition(this.eye);
    camera.getWorldQuaternion(this.cameraRotation);
    this.forward.set(0, 0, -1).applyQuaternion(this.cameraRotation);
    this.viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewMatrix);
    const fov = camera.getEffectiveFOV();
    for (const sign of this.signs.values()) {
      const { node, mesh, size } = sign;
      mesh.visible = false;
      if (!signInLayer(node, this.layers) || node.props.Enabled === false) continue;
      const override = node.adorneeId ? this.overrides.get(node.adorneeId) : undefined;
      const position = override?.position ?? node.adorneePosition;
      if (!position || override?.destroyed || (override?.inWorkspace ?? node.adorneeInWorkspace) === false) continue;
      mesh.position.fromArray(position);
      if (sign.face) {
        const r = override?.rotation ?? node.adorneeRotation;
        if (r?.length === 9) {
          this.partMatrix.set(r[0]!, r[1]!, r[2]!, 0, r[3]!, r[4]!, r[5]!, 0, r[6]!, r[7]!, r[8]!, 0, 0, 0, 0, 1);
          this.partRotation.setFromRotationMatrix(this.partMatrix);
        } else this.partRotation.identity();
        const { offset, rotation } = sign.face;
        const axis = offset.x ? 0 : offset.y ? 1 : 2;
        const size = override?.size ?? sign.partSize;
        this.temp.set(0, 0, 0).setComponent(axis, Math.sign(offset.getComponent(axis)) * (size[axis]! / 2 + 0.002));
        mesh.position.add(this.temp.applyQuaternion(this.partRotation));
        mesh.quaternion.copy(this.partRotation).multiply(rotation);
        mesh.scale.set(size[axis === 0 ? 2 : 0]!, size[axis === 1 ? 2 : 1]!, 1);
        this.normal.set(0, 0, 1).applyQuaternion(mesh.quaternion);
        if (this.normal.dot(this.temp.subVectors(this.eye, mesh.position)) <= 0) continue;
      } else {
        mesh.position.add(sign.worldOffset).add(this.temp.copy(sign.offset).applyQuaternion(this.cameraRotation));
        mesh.quaternion.copy(this.cameraRotation);
        const depth = this.temp.subVectors(mesh.position, this.eye).dot(this.forward);
        if (depth <= camera.near) continue;
        billboardStuds(size, depth, viewportHeight, fov, mesh.scale);
      }
      if (!(mesh.scale.x > 0 && mesh.scale.y > 0)) continue;
      sign.distance = this.eye.distanceTo(mesh.position);
      mesh.material.opacity = signOpacity(sign.distance, sign.maxDistance);
      this.sphere.center.copy(mesh.position);
      this.sphere.radius = Math.hypot(mesh.scale.x, mesh.scale.y) / 2;
      if (mesh.material.opacity > 0 && this.frustum.intersectsSphere(this.sphere)) this.candidates.push(sign);
    }
    this.candidates.sort(nearest);
    this.visible = Math.min(this.candidates.length, MAX_WORLD_LABELS);
    for (let i = 0; i < this.visible; i++) {
      const sign = this.candidates[i]!;
      this.ensureTexture(sign);
      sign.mesh.visible = true;
    }
  }

  private ensureTexture(sign: Sign, retryDegraded = false): TextureEntry {
    let entry = this.textures.get(sign.key);
    // Entry yang sudah gagal (mis. dibuat update() tanpa waiter) tidak
    // diwariskan: raster ulang sekarang, bukan gagalkan ready() berikutnya.
    // Entry degraded (fallback transparan karena fetch/decode gagal,
    // mis. 503 sementara) hanya diraster ulang oleh ready() capture,
    // bukan update() per frame, agar server yang sedang gagal tidak
    // dihujani fetch; fallback tetap tampil sampai retry itu.
    if (entry?.failed || (retryDegraded && entry?.degraded && entry.waiters === 0)) {
      this.invalidateTexture(sign.key, entry);
      entry = undefined;
    }
    if (!entry) {
      const rastered = this.raster(sign.width, sign.height, sign.ops);
      entry = { ...rastered, settled: !rastered.ready, failed: false, degraded: false, waiters: 0 };
      entry.texture.colorSpace = THREE.SRGBColorSpace;
      entry.texture.anisotropy = this.anisotropy;
      this.textures.set(sign.key, entry);
      // Tandai settle/gagal/degraded sejak awal agar ready() tahu entry
      // ini terminal walau tidak ada waiter saat promise-nya selesai.
      const tracked = entry;
      rastered.ready?.then(
        (degraded) => { tracked.settled = true; tracked.degraded = degraded === true; },
        () => { tracked.settled = true; tracked.failed = true; },
      );
    }
    if (sign.mesh.material.map !== entry.texture) {
      sign.mesh.material.map = entry.texture;
      sign.mesh.material.needsUpdate = true;
    }
    return entry;
  }

  // Buang entry pending/gagal dari cache dan lepas dari semua mesh, supaya
  // retry key yang sama meraster ulang dan raster lama yang akhirnya
  // selesai tidak bisa repaint ke scene.
  private invalidateTexture(key: string, entry: TextureEntry): void {
    if (this.textures.get(key) !== entry) return;
    this.textures.delete(key);
    for (const sign of this.signs.values()) {
      if (sign.mesh.material.map === entry.texture) {
        sign.mesh.material.map = null;
        sign.mesh.material.needsUpdate = true;
      }
    }
    entry.close?.();
    entry.texture.dispose();
  }

  /** Hanya sign eligible layer saat ini yang diraster/ditunggu. */
  async ready(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const eligible = [...this.signs.values()]
      .filter((sign) => signInLayer(sign.node, this.layers) && sign.node.props.Enabled !== false);
    // Tangkap objek entry (generasi) yang ditunggu call ini; entry pengganti
    // yang dibuat retry berikutnya tidak ikut dibatalkan cleanup call ini.
    const awaited = new Map<string, TextureEntry>();
    for (const sign of eligible) awaited.set(sign.key, this.ensureTexture(sign, true));
    for (const entry of awaited.values()) entry.waiters++;
    try {
      await waitForShot(Promise.all([...awaited.values()].map((entry) => entry.ready)), signal);
    } finally {
      for (const [key, entry] of awaited) {
        entry.waiters--;
        // Abort/gagal dengan waiter terakhir: jangan wariskan pekerjaan
        // stalled ke retry berikutnya di warm tab. Entry bersama yang
        // masih ditunggu shot aktif lain (waiters > 0) tetap hidup; entry
        // gagal bersifat terminal dan selalu dibuang. Entry degraded
        // sengaja dipertahankan sebagai fallback tampil; ready()
        // berikutnya yang meraster ulang (lihat ensureTexture).
        if (entry.failed || (!entry.settled && entry.waiters === 0)) {
          this.invalidateTexture(key, entry);
        }
      }
    }
  }

  stats() {
    let degraded = 0;
    for (let i = 0; i < this.visible; i++) {
      const { node, key } = this.candidates[i]!;
      if (this.signs.get(node.id)?.key === key && this.textures.get(key)?.degraded) degraded++;
    }
    return { total: this.signs.size, visible: this.visible, textures: this.textures.size, degraded };
  }

  overlapReport(camera: THREE.PerspectiveCamera, width: number, height: number) {
    const labels: PlacedLabel[] = [];
    const overlaps: Array<{ a: string; b: string }> = [];
    for (let i = 0; i < this.visible; i++) {
      const { node, mesh } = this.candidates[i]!;
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) {
        this.temp.set(x * mesh.scale.x, y * mesh.scale.y, 0).applyQuaternion(mesh.quaternion).add(mesh.position);
        if (this.normal.subVectors(this.temp, this.eye).dot(this.forward) <= camera.near) continue;
        this.temp.project(camera);
        const px = (this.temp.x + 1) * width / 2, py = (1 - this.temp.y) * height / 2;
        left = Math.min(left, px); top = Math.min(top, py); right = Math.max(right, px); bottom = Math.max(bottom, py);
      }
      left = Math.max(0, left); top = Math.max(0, top); right = Math.min(width, right); bottom = Math.min(height, bottom);
      if (right <= left || bottom <= top) continue;
      const box = { id: node.id, left, top, width: right - left, height: bottom - top, moved: false };
      for (const other of labels) if (rectsOverlap(other, box)) overlaps.push({ a: other.id, b: box.id });
      labels.push(box);
    }
    return { total: this.signs.size, visible: labels.length, moved: 0, overlaps, labels };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent(); this.group.clear();
    for (const sign of this.signs.values()) sign.mesh.material.dispose();
    for (const entry of this.textures.values()) { entry.close?.(); entry.texture.dispose(); }
    this.geometry.dispose();
    this.signs.clear(); this.textures.clear(); this.candidates.length = 0; this.visible = 0;
  }
}
