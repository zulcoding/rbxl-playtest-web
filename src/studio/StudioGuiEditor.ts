import type { BundleInstance } from '../bundle/validateBundle';
import { resolveGuiBox } from '../gui/DomHud';
import {
  applyGuiDrag, GUI_OBJECT_CLASSES, GuiPointerDrag, readAnchor,
  readUDim2, type UDim2Tuple,
} from './gizmo';
import type { StudioEditModel } from './editModel';

/**
 * S2 editor layout UI (issue #22): kotak ScreenGui dari bundle
 * EDIT dirender DOM di atas canvas (script tidak jalan di Edit,
 * jadi DomHud Luau tidak tampil — editor ini sumbernya bundle).
 * Drag kotak = move, handle kanan-bawah = resize; keduanya
 * menulis Position/Size UDim2 lewat model (satu undo per drag,
 * scale dipertahankan). Semua teks textContent.
 */

export interface StudioGuiEditorCallbacks {
  onSelect: (instanceId: string) => void;
  /** False = drag lain berjalan: drag UI ini dibatalkan. */
  onDragStart: (instanceId: string) => boolean;
  /** Nilai baru selama drag (model sudah diperbarui pemanggil). */
  onDragChange: (
    instanceId: string, position: UDim2Tuple, size: UDim2Tuple,
  ) => void;
  /** cancelled=true: pointercancel/lostpointercapture — model
   *  di-cancel owner, kotak kembali ke layout sebelum drag. */
  onDragEnd: (cancelled: boolean) => void;
}

const CSS = `
.studio-gui{position:absolute;inset:0;z-index:31;pointer-events:none;
 overflow:hidden;font:14px system-ui,sans-serif}
.studio-gui-box{position:absolute;box-sizing:border-box;
 pointer-events:auto;cursor:move;overflow:hidden;
 display:flex;align-items:center;justify-content:center;
 text-align:center;border:1px solid rgba(125,211,252,.35)}
.studio-gui-box.selected{border:2px solid #22d3ee;
 box-shadow:0 0 0 1px rgba(34,211,238,.5)}
.studio-gui-box.hidden-gui{opacity:.35;border-style:dashed}
.studio-gui-handle{position:absolute;right:-2px;bottom:-2px;
 width:14px;height:14px;background:#22d3ee;cursor:nwse-resize;
 border-radius:3px;z-index:2}
`;

function colorCss(inst: BundleInstance, key: string): string | null {
  const v = inst.properties?.[key] as
    { $type?: string; value?: unknown } | undefined;
  if (v?.$type !== 'Color3' || !Array.isArray(v.value)
    || v.value.length !== 3) return null;
  const c = (n: unknown) => Math.round(
    Math.min(1, Math.max(0, Number(n) || 0)) * 255);
  return `rgb(${c(v.value[0])},${c(v.value[1])},${c(v.value[2])})`;
}

function sizeConstraint(inst: BundleInstance): string {
  const v = inst.properties?.SizeConstraint as
    { $type?: string; value?: { name?: unknown } } | undefined;
  return v?.$type === 'Enum' && typeof v.value?.name === 'string'
    ? v.value.name : 'RelativeXY';
}

function numProp(inst: BundleInstance, key: string): number | null {
  const v = inst.properties?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export class StudioGuiEditor {
  private root: HTMLDivElement;
  private snapPixels = 4;
  /** Drag aktif: render() ditunda supaya elemen drag tidak
   *  diganti DOM di tengah pointer (transaksi yatim). */
  private dragging = false;
  private renderPending = false;

  constructor(
    container: HTMLElement,
    private model: StudioEditModel,
    private callbacks: StudioGuiEditorCallbacks,
  ) {
    const style = document.createElement('style');
    style.textContent = CSS;
    container.appendChild(style);
    this.root = document.createElement('div');
    this.root.className = 'studio-gui';
    this.root.dataset.studioGuiEditor = '1';
    container.appendChild(this.root);
  }

  setSnapPixels(px: number): void {
    this.snapPixels = px;
  }

  /** Render ulang semua ScreenGui bundle edit. */
  render(): void {
    if (this.dragging) {
      this.renderPending = true;
      return;
    }
    this.root.replaceChildren();
    const screens = this.model.bundle.instances
      .filter((i) => i.className === 'ScreenGui');
    let boxes = 0;
    for (const screen of screens) {
      boxes += this.renderChildren(
        screen, this.root,
        this.root.clientWidth || 1280, this.root.clientHeight || 720,
        screen.properties?.Enabled !== false,
      );
    }
    document.body.dataset.studioGuiBoxes = String(boxes);
  }

  private renderChildren(
    parent: BundleInstance, parentEl: HTMLElement,
    parentWidth: number, parentHeight: number,
    ancestorVisible: boolean,
  ): number {
    let count = 0;
    for (const inst of this.model.childrenOf(parent.id)) {
      if (!GUI_OBJECT_CLASSES.has(inst.className)) continue;
      const position = readUDim2(inst, 'Position') ?? [0, 0, 0, 0];
      const size = readUDim2(inst, 'Size') ?? [0, 100, 0, 40];
      const anchor = readAnchor(inst);
      const box = resolveGuiBox(
        position, size, anchor, parentWidth, parentHeight,
        sizeConstraint(inst));
      const el = document.createElement('div');
      el.className = 'studio-gui-box'
        + (inst.id === this.model.selectedId ? ' selected' : '');
      const visible = ancestorVisible
        && inst.properties?.Visible !== false;
      if (!visible) el.classList.add('hidden-gui');
      el.dataset.instanceId = inst.id;
      el.title = `${inst.name} (${inst.className}) — drag move, `
        + 'handle resize';
      el.style.left = `${box.left}px`;
      el.style.top = `${box.top}px`;
      el.style.width = `${box.width}px`;
      el.style.height = `${box.height}px`;
      const bg = colorCss(inst, 'BackgroundColor3');
      const bgTransparency = numProp(inst, 'BackgroundTransparency') ?? 0;
      el.style.background = bg
        ? bg.replace('rgb(', 'rgba(').replace(')',
          `,${1 - Math.min(1, Math.max(0, bgTransparency))})`)
        : 'rgba(30,41,59,.55)';
      const text = inst.properties?.Text;
      if (typeof text === 'string' && text !== '') {
        const span = document.createElement('span');
        span.textContent = text;
        span.style.color = colorCss(inst, 'TextColor3') ?? '#fff';
        const textSize = numProp(inst, 'TextSize');
        if (textSize) span.style.fontSize = `${textSize}px`;
        span.style.pointerEvents = 'none';
        el.appendChild(span);
      }
      if (inst.id === this.model.selectedId) {
        const handle = document.createElement('div');
        handle.className = 'studio-gui-handle';
        handle.dataset.resizeHandle = '1';
        el.appendChild(handle);
      }
      this.attachDrag(el, inst, parentWidth, parentHeight);
      parentEl.appendChild(el);
      count += 1 + this.renderChildren(
        inst, el, box.width, box.height, visible);
    }
    return count;
  }

  private attachDrag(
    el: HTMLDivElement, inst: BundleInstance,
    parentWidth: number, parentHeight: number,
  ): void {
    el.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      // Pointer kedua selama drag aktif tidak boleh memilih,
      // memulai drag lain, atau mengganggu transaksi pemilik.
      if (this.dragging) return;
      const target = event.target as HTMLElement;
      const mode = target.dataset.resizeHandle === '1'
        ? 'resize' as const : 'move' as const;
      if (this.model.selectedId !== inst.id) {
        this.callbacks.onSelect(inst.id);
        // Seleksi memicu render ulang editor; elemen ini diganti.
        // Drag dilanjutkan dari elemen baru oleh pointer berikutnya
        // — klik pertama memilih, drag berikutnya menggeser.
        return;
      }
      const startPosition = readUDim2(inst, 'Position') ?? [0, 0, 0, 0];
      const startSize = readUDim2(inst, 'Size') ?? [0, 100, 0, 40];
      const anchor = readAnchor(inst);
      const startX = event.clientX;
      const startY = event.clientY;
      if (!this.callbacks.onDragStart(inst.id)) return;
      this.dragging = true;
      const session = new GuiPointerDrag(event.pointerId);
      const onMove = (move: PointerEvent) => {
        if (session.handle('pointermove', move.pointerId)
          !== 'move') return;
        const next = applyGuiDrag(
          startPosition, startSize, anchor,
          move.clientX - startX, move.clientY - startY,
          mode, this.snapPixels,
        );
        this.callbacks.onDragChange(inst.id, next.position, next.size);
        // Kotak mengikuti pointer tanpa render ulang penuh
        // (elemen drag tidak boleh diganti di tengah pointer).
        const box = resolveGuiBox(
          next.position, next.size, anchor, parentWidth, parentHeight,
          sizeConstraint(inst));
        el.style.left = `${box.left}px`;
        el.style.top = `${box.top}px`;
        el.style.width = `${box.width}px`;
        el.style.height = `${box.height}px`;
      };
      // finish hanya dipanggil sesudah sesi memutuskan
      // commit/cancel/abort; sesi menjamin tepat sekali.
      const finish = (cancelled: boolean) => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onCancel);
        el.removeEventListener('lostpointercapture', onLostCapture);
        this.dragging = false;
        if (cancelled) {
          // Kotak kembali ke layout sebelum drag; model
          // di-restore cancelTransaction di pemanggil.
          const box = resolveGuiBox(
            startPosition, startSize, anchor,
            parentWidth, parentHeight, sizeConstraint(inst));
          el.style.left = `${box.left}px`;
          el.style.top = `${box.top}px`;
          el.style.width = `${box.width}px`;
          el.style.height = `${box.height}px`;
        }
        this.callbacks.onDragEnd(cancelled);
        if (this.renderPending) {
          this.renderPending = false;
          this.render();
        }
      };
      const onUp = (up: PointerEvent) => {
        if (session.handle('pointerup', up.pointerId) === 'commit') {
          finish(false);
        }
      };
      const onCancel = (cancel: PointerEvent) => {
        if (session.handle('pointercancel', cancel.pointerId)
          === 'cancel') finish(true);
      };
      const onLostCapture = (lost: PointerEvent) => {
        if (session.handle('lostpointercapture', lost.pointerId)
          === 'cancel') finish(true);
      };
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onCancel);
      el.addEventListener('lostpointercapture', onLostCapture);
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // Capture gagal (pointer sudah lepas dsb): rollback
        // transaksi yang baru dibuka, jangan tinggalkan yatim.
        if (session.abort()) finish(true);
      }
    });
  }
}
