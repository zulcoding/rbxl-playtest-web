import {
  CREATABLE_CLASSES,
  formatPropertyValue,
  parsePropertyInput,
  type StudioEditModel,
} from './editModel';
import {
  DEFAULT_SNAP, type GizmoMode, type SnapConfig,
} from './gizmo';

/**
 * S1 studio shell (issue #21): Explorer kiri, Properties kanan,
 * toolbar Edit/Play. Semua teks via textContent (nama instance
 * dari bundle tidak bisa XSS). Mode Play: panel disembunyikan,
 * hanya tombol Stop — state Play terpisah (clone), Stop kembali
 * ke Edit tanpa membawa mutasi runtime.
 */

export interface StudioShellCallbacks {
  /** Bundle edit berubah (op/undo/redo): render ulang scene edit. */
  onEdit: () => void;
  onPlay: () => void;
  onStop: () => void;
  /** S3: Restart playtest dari bundle edit yang sama. */
  onRestart?: () => void;
  /** Seleksi Explorer berubah: sinkron gizmo + editor UI. */
  onSelectionChange?: () => void;
  /** Mode gizmo / snap berubah dari toolbar. */
  onGizmoChange?: () => void;
  /** S4: export bundle edit .rbxl/.rbx (download, terverifikasi). */
  onExport?: (format: 'rbxl' | 'rbx') => void;
  /** S4: save-back file-first ke source server (backup lama). */
  onSaveBack?: () => void;
  /** Save-back/export butuh bundle server (?place=). */
  canSaveBack?: boolean;
}

const CSS = `
.studio-bar{position:absolute;top:8px;left:50%;transform:translateX(-50%);
 display:flex;flex-wrap:wrap;justify-content:center;max-width:calc(100vw - 16px);
 gap:6px;align-items:center;background:rgba(13,22,34,.92);
 border:1px solid #47617c;border-radius:10px;padding:6px 10px;z-index:40;
 font:12px ui-monospace,monospace;color:#eee}
.studio-bar button,.studio-panel button{font:inherit;color:#eee;
 background:#1d2f42;border:1px solid #47617c;border-radius:6px;
 padding:3px 8px;cursor:pointer}
.studio-bar button:disabled,.studio-panel button:disabled{opacity:.4;cursor:default}
.studio-bar .mode{font-weight:700;color:#7dd3fc}
.studio-bar button.active{background:#2563eb;border-color:#7dd3fc}
.studio-panel{position:absolute;top:52px;bottom:8px;width:230px;overflow:auto;
 background:rgba(13,22,34,.92);border:1px solid #33475c;border-radius:10px;
 padding:8px;z-index:30;font:12px ui-monospace,monospace;color:#dbe7f3}
.studio-explorer{left:8px}.studio-props{right:8px}
.studio-panel h2{font-size:12px;margin:0 0 6px;color:#7dd3fc}
.studio-tree{list-style:none;margin:0;padding-left:14px}
.studio-tree.root{padding-left:0}
.studio-node{display:block;width:100%;text-align:left;background:none;
 border:none;border-radius:4px;padding:2px 4px;color:#dbe7f3;cursor:pointer;
 white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.studio-node.selected{background:#2563eb;color:#fff}
.studio-node .cls{color:#8fb3cc;font-size:10px}
.studio-node.selected .cls{color:#bfdbfe}
.studio-actions{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0}
.studio-actions select{font:inherit;background:#1d2f42;color:#eee;
 border:1px solid #47617c;border-radius:6px;max-width:110px}
.studio-prop{display:grid;grid-template-columns:86px 1fr;gap:4px;
 align-items:center;margin:3px 0}
.studio-prop label{color:#8fb3cc;overflow:hidden;text-overflow:ellipsis}
.studio-prop input{font:inherit;background:#0e1620;color:#eee;
 border:1px solid #33475c;border-radius:4px;padding:3px 5px;min-width:0}
.studio-error{color:#fca5a5;min-height:1em}
.studio-notice{color:#fcd34d}
@media (max-width:760px){.studio-panel{width:170px}.studio-props{display:none}}
`;

export class StudioShell {
  private root: HTMLDivElement;
  private explorerEl: HTMLDivElement;
  private propsEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private errorMessage: string | null = null;
  /** S2: mode gizmo + snap toolbar (1/2/3, G di main). */
  gizmoMode: GizmoMode = 'translate';
  snap: SnapConfig = { ...DEFAULT_SNAP };
  private noticeMessage: string | null = null;

  /** Error jelas di toolbar (mis. persist gagal, reload batal). */
  setError(message: string | null): void {
    this.errorMessage = message;
    document.body.dataset.studioError = message ?? '';
    this.renderBar();
  }

  /**
   * Notifikasi non-error di toolbar (mis. bundle baru tertahan
   * hot-reload). Terpisah dari error: edit berikutnya yang
   * membersihkan error tidak ikut menghapus notifikasi ini.
   */
  setNotice(message: string | null): void {
    this.noticeMessage = message;
    document.body.dataset.studioNotice = message ?? '';
    this.renderBar();
  }

  constructor(
    container: HTMLElement,
    private model: StudioEditModel,
    private mode: 'edit' | 'play',
    private callbacks: StudioShellCallbacks,
  ) {
    const style = document.createElement('style');
    style.textContent = CSS;
    container.appendChild(style);
    this.root = document.createElement('div');
    this.root.dataset.studio = mode;
    this.barEl = document.createElement('div');
    this.barEl.className = 'studio-bar';
    this.explorerEl = document.createElement('div');
    this.explorerEl.className = 'studio-panel studio-explorer';
    this.propsEl = document.createElement('div');
    this.propsEl.className = 'studio-panel studio-props';
    this.root.append(this.barEl, this.explorerEl, this.propsEl);
    container.appendChild(this.root);
    this.render();
  }

  private button(
    label: string, onClick: () => void, disabled = false,
    active = false, title?: string,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    if (title) btn.title = title;
    btn.disabled = disabled;
    if (active) btn.className = 'active';
    btn.addEventListener('click', onClick);
    return btn;
  }

  /** Model berubah dari luar shell (shortcut keyboard). */
  notifyEdit(): void {
    this.callbacks.onEdit();
    this.render();
  }

  render(): void {
    document.body.dataset.studioMode = this.mode;
    document.body.dataset.studioSelected = this.model.selectedId ?? '';
    document.body.dataset.studioGizmoMode = this.gizmoMode;
    document.body.dataset.studioSnap = this.snap.enabled ? '1' : '0';
    this.renderBar();
    const editing = this.mode === 'edit';
    this.explorerEl.style.display = editing ? '' : 'none';
    this.propsEl.style.display = editing ? '' : 'none';
    if (editing) {
      this.renderExplorer();
      this.renderProps();
    }
  }

  private renderBar(): void {
    this.barEl.replaceChildren();
    const label = document.createElement('span');
    label.className = 'mode';
    label.textContent = this.mode === 'edit' ? '✎ Edit' : '▶ Play';
    this.barEl.appendChild(label);
    if (this.mode === 'edit') {
      const dragging = this.model.inTransaction;
      const gizmoBtn = (label: string, mode: GizmoMode) =>
        this.button(label, () => {
          if (this.model.inTransaction) return;
          this.gizmoMode = mode;
          this.renderBar();
          this.callbacks.onGizmoChange?.();
        }, dragging, this.gizmoMode === mode);
      this.barEl.append(
        gizmoBtn('✥ Move (1)', 'translate'),
        gizmoBtn('⟳ Rotate (2)', 'rotate'),
        gizmoBtn('⤢ Scale (3)', 'scale'),
        this.button(
          this.snap.enabled
            ? `Snap ${this.snap.move}/${this.snap.rotateDegrees}° (G)`
            : 'Snap off (G)',
          () => {
            if (this.model.inTransaction) return;
            this.snap = { ...this.snap, enabled: !this.snap.enabled };
            this.renderBar();
            this.callbacks.onGizmoChange?.();
          }, dragging, this.snap.enabled),
        this.button('▶ Play', () => {
          if (!this.model.inTransaction) this.callbacks.onPlay();
        }, dragging),
        this.button('↩ Undo', () => {
          if (this.model.undo()) this.notifyEdit();
        }, dragging || !this.model.canUndo),
        this.button('↪ Redo', () => {
          if (this.model.redo()) this.notifyEdit();
        }, dragging || !this.model.canRedo),
        this.button('⬇ .rbxl', () => {
          if (!this.model.inTransaction) {
            this.callbacks.onExport?.('rbxl');
          }
        }, dragging || !this.callbacks.canSaveBack, false,
          'Export terverifikasi round-trip (butuh ?place= server)'),
        this.button('⬇ .rbx', () => {
          if (!this.model.inTransaction) {
            this.callbacks.onExport?.('rbx');
          }
        }, dragging || !this.callbacks.canSaveBack),
        this.button('💾 Save-back', () => {
          if (!this.model.inTransaction) {
            this.callbacks.onSaveBack?.();
          }
        }, dragging || !this.callbacks.canSaveBack, false,
          'Save-back ke source server + backup (butuh ?place=)'),
      );
    } else {
      this.barEl.append(
        this.button('↻ Restart', () => {
          this.callbacks.onRestart?.();
        }),
        this.button('■ Stop', () => this.callbacks.onStop()),
      );
    }
    if (this.noticeMessage) {
      const notice = document.createElement('span');
      notice.className = 'studio-notice';
      notice.setAttribute('role', 'status');
      notice.textContent = this.noticeMessage;
      this.barEl.appendChild(notice);
    }
    if (this.errorMessage) {
      const err = document.createElement('span');
      err.className = 'studio-error';
      err.setAttribute('role', 'alert');
      err.textContent = this.errorMessage;
      this.barEl.appendChild(err);
    }
  }

  private renderExplorer(): void {
    this.explorerEl.replaceChildren();
    const title = document.createElement('h2');
    title.textContent = `Explorer (${this.model.bundle.instances.length})`;
    const actions = document.createElement('div');
    actions.className = 'studio-actions';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Kelas instance baru');
    for (const cls of CREATABLE_CLASSES) {
      const opt = document.createElement('option');
      opt.value = cls;
      opt.textContent = cls;
      select.appendChild(opt);
    }
    const selected = this.model.selected;
    actions.append(
      select,
      this.button('+ Buat', () => {
        if (this.model.inTransaction) return;
        this.model.createInstance(
          select.value, this.model.selectedId ?? undefined);
        this.notifyEdit();
      }, this.model.inTransaction),
      this.button('Duplikat', () => {
        if (selected && this.model.duplicateInstance(selected.id)) {
          this.notifyEdit();
        }
      }, this.model.inTransaction
        || !selected || selected.parentId === null),
      this.button('Hapus', () => {
        if (selected && this.model.deleteInstance(selected.id)) {
          this.notifyEdit();
        }
      }, this.model.inTransaction
        || !selected || selected.parentId === null),
    );
    this.explorerEl.append(title, actions, this.tree(null, true));
  }

  private tree(parentId: string | null, root = false): HTMLUListElement {
    const ul = document.createElement('ul');
    ul.className = root ? 'studio-tree root' : 'studio-tree';
    for (const inst of this.model.childrenOf(parentId)) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'studio-node'
        + (inst.id === this.model.selectedId ? ' selected' : '');
      btn.dataset.instanceId = inst.id;
      btn.disabled = this.model.inTransaction
        && inst.id !== this.model.selectedId;
      const name = document.createElement('span');
      name.textContent = inst.name;
      const cls = document.createElement('span');
      cls.className = 'cls';
      cls.textContent = ` ${inst.className}`;
      btn.append(name, cls);
      btn.addEventListener('click', () => {
        this.model.select(inst.id);
        this.render();
        this.callbacks.onSelectionChange?.();
      });
      li.append(btn, this.tree(inst.id));
      ul.appendChild(li);
    }
    return ul;
  }

  private renderProps(): void {
    this.propsEl.replaceChildren();
    const title = document.createElement('h2');
    title.textContent = 'Properties';
    this.propsEl.appendChild(title);
    const inst = this.model.selected;
    if (!inst) {
      const hint = document.createElement('p');
      hint.textContent = 'Pilih instance di Explorer.';
      this.propsEl.appendChild(hint);
      return;
    }
    const error = document.createElement('div');
    error.className = 'studio-error';
    const row = (label: string, value: string,
      onCommit?: (text: string) => void) => {
      const wrap = document.createElement('div');
      wrap.className = 'studio-prop';
      const lab = document.createElement('label');
      lab.textContent = label;
      const input = document.createElement('input');
      input.value = value;
      input.disabled = !onCommit || this.model.inTransaction;
      input.setAttribute('aria-label', label);
      if (onCommit) {
        input.addEventListener('change', () => {
          try {
            onCommit(input.value);
            error.textContent = '';
          } catch (err) {
            error.textContent = err instanceof Error
              ? err.message : String(err);
            input.value = value;
          }
        });
      }
      wrap.append(lab, input);
      return wrap;
    };
    this.propsEl.append(
      row('Name', inst.name, (text) => {
        if (this.model.rename(inst.id, text)) this.notifyEdit();
      }),
      row('ClassName', inst.className),
    );
    for (const [key, value] of Object.entries(inst.properties ?? {})) {
      const isRef = value !== null && typeof value === 'object'
        && (value as { $type?: string }).$type === 'Ref';
      this.propsEl.appendChild(row(
        key, formatPropertyValue(value),
        isRef ? undefined : (text) => {
          const parsed = parsePropertyInput(value, text);
          if (this.model.setProperty(inst.id, key, parsed)) {
            this.notifyEdit();
          }
        },
      ));
    }
    const attrs = Object.entries(inst.attributes ?? {});
    if (attrs.length) {
      const head = document.createElement('h2');
      head.textContent = 'Attributes';
      this.propsEl.appendChild(head);
      for (const [key, value] of attrs) {
        this.propsEl.appendChild(row(key, formatPropertyValue(value)));
      }
    }
    if (inst.tags?.length) {
      const tags = document.createElement('p');
      tags.textContent = `Tags: ${inst.tags.join(', ')}`;
      this.propsEl.appendChild(tags);
    }
    this.propsEl.appendChild(error);
  }
}
