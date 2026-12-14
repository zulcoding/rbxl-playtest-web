import type { StudioEditModel } from './editModel';
import {
  isScriptClass, SyntaxCheckTracker, tokenizeLuau,
  type ScriptSourceCommit,
} from './scriptEditor';

/**
 * S3 script editor (issue #23): panel bawah Edit untuk
 * Script/LocalScript/ModuleScript terpilih. Tanpa dependensi:
 * textarea transparan di atas <pre> highlight (tokenizer murni
 * scriptEditor.ts, teks selalu textContent — source dari bundle
 * tidak bisa XSS), gutter nomor baris sinkron scroll.
 *
 * Draft di-commit ke model sebagai SATU langkah undo per
 * jeda ketik (debounce), blur, ganti script, Ctrl+S, atau
 * Play — bukan per keystroke (snapshot bundle cap 50).
 * Ctrl+Z/Y di editor = undo/redo model (kanonis studio),
 * Ctrl+Enter = Play, Tab = indentasi.
 */

export interface StudioScriptEditorCallbacks {
  /** Source ter-commit ke model: persist + status. */
  onCommit: (id: string) => void;
  /** Play dari editor (draft sudah ter-commit). */
  onPlay: () => void;
  /** Cek sintaks compile-only; null = valid. */
  onCheckSyntax: (
    id: string, source: string,
  ) => Promise<string | null>;
  /** Undo/redo model dari editor; true bila berubah. */
  onUndo: () => boolean;
  onRedo: () => boolean;
}

const CSS = `
.studio-script{position:absolute;left:50%;transform:translateX(-50%);
 bottom:8px;width:min(780px,calc(100vw - 500px));height:min(320px,52vh);
 display:flex;flex-direction:column;background:rgba(10,16,24,.97);
 border:1px solid #47617c;border-radius:10px;z-index:35;overflow:hidden;
 font:12px ui-monospace,monospace;color:#dbe7f3}
.studio-script-head{display:flex;gap:6px;align-items:center;flex-wrap:wrap;
 padding:6px 8px;border-bottom:1px solid #33475c}
.studio-script-head .title{font-weight:700;color:#7dd3fc}
.studio-script-head .status{color:#8fb3cc;overflow:hidden;
 text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:80px}
.studio-script-head .status.err{color:#fca5a5}
.studio-script-head .status.ok{color:#86efac}
.studio-script-head button{font:inherit;color:#eee;background:#1d2f42;
 border:1px solid #47617c;border-radius:6px;padding:3px 8px;cursor:pointer}
.studio-script-body{flex:1;display:flex;min-height:0;position:relative}
.studio-script-gutter{padding:8px 6px 8px 0;text-align:right;color:#5b7a94;
 background:#0d1622;overflow:hidden;user-select:none;min-width:34px;
 line-height:1.45;white-space:pre}
.studio-script-code{flex:1;position:relative;min-width:0}
.studio-script-code pre,.studio-script-code textarea{position:absolute;
 inset:0;margin:0;padding:8px;font:12px/1.45 ui-monospace,monospace;
 tab-size:4;white-space:pre;overflow:auto}
.studio-script-code pre{pointer-events:none;color:#dbe7f3}
.studio-script-code textarea{background:transparent;color:transparent;
 caret-color:#fff;border:none;outline:none;resize:none}
.studio-script-code textarea::selection{background:rgba(37,99,235,.45)}
.tok-keyword{color:#c084fc}.tok-string{color:#86efac}
.tok-comment{color:#64748b;font-style:italic}.tok-number{color:#fbbf24}
.tok-builtin{color:#7dd3fc}.tok-function{color:#93c5fd}
@media (max-width:760px){.studio-script{width:calc(100vw - 16px);
 height:min(300px,48vh)}}
`;

const COMMIT_DEBOUNCE_MS = 800;

export class StudioScriptEditor {
  private root: HTMLDivElement;
  private titleEl: HTMLSpanElement;
  private statusEl: HTMLSpanElement;
  private gutterEl: HTMLDivElement;
  private preEl: HTMLPreElement;
  private areaEl: HTMLTextAreaElement;
  private openId: string | null = null;
  private suppressedId: string | null = null;
  private commitTimer: ReturnType<typeof setTimeout> | null = null;
  private syntaxChecks = new SyntaxCheckTracker();

  constructor(
    container: HTMLElement,
    private model: StudioEditModel,
    private callbacks: StudioScriptEditorCallbacks,
  ) {
    const style = document.createElement('style');
    style.textContent = CSS;
    container.appendChild(style);
    this.root = document.createElement('div');
    this.root.className = 'studio-script';
    this.root.style.display = 'none';
    const head = document.createElement('div');
    head.className = 'studio-script-head';
    this.titleEl = document.createElement('span');
    this.titleEl.className = 'title';
    this.statusEl = document.createElement('span');
    this.statusEl.className = 'status';
    this.statusEl.setAttribute('role', 'status');
    const btn = (label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', fn);
      return b;
    };
    head.append(
      this.titleEl,
      btn('Cek Sintaks', () => {
        void this.check(this.flush() === 'rejected');
      }),
      btn('▶ Play (Ctrl+Enter)', () => this.requestPlay()),
      btn('Tutup', () => this.close(true)),
      this.statusEl,
    );
    const body = document.createElement('div');
    body.className = 'studio-script-body';
    this.gutterEl = document.createElement('div');
    this.gutterEl.className = 'studio-script-gutter';
    const code = document.createElement('div');
    code.className = 'studio-script-code';
    this.preEl = document.createElement('pre');
    this.preEl.setAttribute('aria-hidden', 'true');
    this.areaEl = document.createElement('textarea');
    this.areaEl.spellcheck = false;
    this.areaEl.setAttribute('aria-label', 'Editor script Luau');
    this.areaEl.wrap = 'off';
    code.append(this.preEl, this.areaEl);
    body.append(this.gutterEl, code);
    this.root.append(head, body);
    container.appendChild(this.root);

    this.areaEl.addEventListener('input', () => {
      // Source berubah: hasil cek sintaks berjalan tidak
      // lagi berlaku untuk teks ini (Dot PR#39 loop1).
      this.syntaxChecks.invalidate();
      document.body.dataset.studioScriptError = '';
      this.paint();
      this.setStatus('● belum tersimpan…');
      this.scheduleCommit();
    });
    this.areaEl.addEventListener('scroll', () => this.syncScroll());
    this.areaEl.addEventListener('blur', () => this.flush());
    this.areaEl.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey;
      if (event.code === 'Tab' && !mod) {
        event.preventDefault();
        this.insertText('\t');
      } else if (mod && event.code === 'KeyS') {
        event.preventDefault();
        void this.check(this.flush() === 'rejected');
      } else if (mod && event.code === 'Enter') {
        event.preventDefault();
        this.requestPlay();
      } else if (mod && event.code === 'KeyZ' && !event.shiftKey) {
        event.preventDefault();
        this.flush();
        if (this.callbacks.onUndo()) this.reloadFromModel();
      } else if (mod && (event.code === 'KeyY'
        || (event.shiftKey && event.code === 'KeyZ'))) {
        event.preventDefault();
        this.flush();
        if (this.callbacks.onRedo()) this.reloadFromModel();
      }
    });
  }

  get isOpen(): boolean { return this.openId !== null; }
  get currentId(): string | null { return this.openId; }

  /**
   * Sinkron dengan seleksi model: script terpilih membuka
   * editor (kecuali baru ditutup manual untuk id yang sama),
   * seleksi lain menutupnya. Draft lama ter-commit dulu.
   */
  syncWithSelection(): void {
    const selected = this.model.selected;
    if (selected && isScriptClass(selected.className)) {
      if (this.suppressedId === selected.id && !this.openId) return;
      this.open(selected.id);
    } else {
      this.suppressedId = null;
      this.close(false);
    }
  }

  open(id: string): void {
    if (this.openId === id) { this.paintTitle(); return; }
    // Draft lama rejected (drag aktif): tetap di script lama,
    // jangan buang draft dengan berpindah script.
    if (this.flush() === 'rejected' && this.model.inTransaction) {
      return;
    }
    const source = this.model.scriptSource(id);
    if (source === null) { this.close(false); return; }
    this.syntaxChecks.invalidate();
    this.openId = id;
    this.suppressedId = null;
    this.root.style.display = '';
    this.areaEl.value = source;
    this.areaEl.scrollTop = 0;
    this.areaEl.scrollLeft = 0;
    this.paintTitle();
    this.paint();
    this.setStatus('tersimpan');
    document.body.dataset.studioScript = id;
    void this.check();
  }

  close(suppress: boolean): void {
    // Draft rejected karena drag: editor tetap terbuka,
    // draft tidak dibuang. Rejected bukan karena drag
    // (script hilang) tetap boleh tutup.
    if (this.flush() === 'rejected' && this.model.inTransaction) {
      return;
    }
    this.syntaxChecks.invalidate();
    if (suppress && this.openId) this.suppressedId = this.openId;
    this.openId = null;
    this.root.style.display = 'none';
    document.body.dataset.studioScript = '';
  }

  /**
   * Commit draft ke model (satu undo step). Hasil diskriminan
   * (Dot PR#39 loop1): `rejected` = draft beda tapi ditolak
   * (drag aktif/script hilang), draft TETAP di textarea dan
   * dirty — pemanggil Play wajib menahan navigasi.
   */
  flush(): ScriptSourceCommit {
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
    }
    if (!this.openId) return 'unchanged';
    const result = this.model.setScriptSource(
      this.openId, this.areaEl.value);
    if (result === 'committed') {
      this.setStatus('tersimpan');
      document.body.dataset.studioScriptDirty = '0';
      this.callbacks.onCommit(this.openId);
      void this.check();
    } else if (result === 'unchanged'
      && document.body.dataset.studioScriptDirty === '1') {
      // Draft kembali persis ke source model: bersih lagi,
      // validasi ulang (ketikan tadi meng-invalidate cek).
      this.setStatus('tersimpan');
      document.body.dataset.studioScriptDirty = '0';
      void this.check();
    } else if (result === 'rejected') {
      this.setStatus(
        '✗ draft belum tersimpan — selesaikan drag dulu', 'err');
      document.body.dataset.studioScriptDirty = '1';
    }
    return result;
  }

  /** Play dari editor: draft rejected = Play ditahan. */
  private requestPlay(): void {
    if (this.flush() === 'rejected') return;
    this.callbacks.onPlay();
  }

  /** Sesudah undo/redo/hapus dari luar: muat ulang atau tutup. */
  reloadFromModel(): void {
    if (!this.openId) { this.syncWithSelection(); return; }
    const source = this.model.scriptSource(this.openId);
    if (source === null) { this.close(false); return; }
    // Restore undo/redo: cek berjalan untuk source sebelum
    // restore tidak berlaku lagi; source hasil restore
    // divalidasi ulang (Dot PR#39 loop1).
    this.syntaxChecks.invalidate();
    document.body.dataset.studioScriptError = '';
    document.body.dataset.studioScriptDirty = '0';
    if (this.areaEl.value !== source) {
      const start = this.areaEl.selectionStart;
      this.areaEl.value = source;
      this.areaEl.selectionStart = Math.min(start, source.length);
      this.areaEl.selectionEnd = this.areaEl.selectionStart;
    }
    this.paintTitle();
    this.paint();
    this.setStatus('tersimpan');
    void this.check();
  }

  private scheduleCommit(): void {
    document.body.dataset.studioScriptDirty = '1';
    if (this.commitTimer) clearTimeout(this.commitTimer);
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      this.flush();
    }, COMMIT_DEBOUNCE_MS);
  }

  private async check(unsavedDraft = false): Promise<void> {
    if (!this.openId) return;
    const id = this.openId;
    const source = this.areaEl.value;
    const token = this.syntaxChecks.begin(id, source);
    let error: string | null;
    try {
      error = await this.callbacks.onCheckSyntax(id, source);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    // Hasil hanya untuk revisi (id+source) persis ini; ketik/
    // restore/ganti script di tengah cek membatalkannya.
    if (!this.syntaxChecks.isCurrent(
      token, this.openId, this.areaEl.value)) return;
    const suffix = unsavedDraft ? ' (draft belum tersimpan)' : '';
    if (error) {
      this.setStatus(`✗ sintaks: ${error}${suffix}`, 'err');
      document.body.dataset.studioScriptError = error;
    } else {
      this.setStatus(
        `✓ sintaks ok${suffix} — Play untuk menjalankan`, 'ok');
      document.body.dataset.studioScriptError = '';
    }
  }

  private setStatus(text: string, cls = ''): void {
    this.statusEl.textContent = text;
    this.statusEl.className = `status ${cls}`.trim();
  }

  private paintTitle(): void {
    const inst = this.openId ? this.model.byId(this.openId) : null;
    this.titleEl.textContent = inst
      ? `📜 ${inst.name} (${inst.className})` : '';
  }

  private paint(): void {
    const source = this.areaEl.value;
    const code = document.createElement('code');
    for (const token of tokenizeLuau(source)) {
      if (token.kind === 'plain') {
        code.appendChild(document.createTextNode(token.text));
      } else {
        const span = document.createElement('span');
        span.className = `tok-${token.kind}`;
        span.textContent = token.text;
        code.appendChild(span);
      }
    }
    // Baris terakhir kosong tetap punya tinggi di <pre>.
    code.appendChild(document.createTextNode('\n'));
    this.preEl.replaceChildren(code);
    const lines = source.split('\n').length;
    this.gutterEl.textContent = Array.from(
      { length: lines }, (_, i) => String(i + 1)).join('\n');
    this.syncScroll();
  }

  private syncScroll(): void {
    this.preEl.scrollTop = this.areaEl.scrollTop;
    this.preEl.scrollLeft = this.areaEl.scrollLeft;
    this.gutterEl.scrollTop = this.areaEl.scrollTop;
  }

  private insertText(text: string): void {
    const { selectionStart: start, selectionEnd: end } = this.areaEl;
    this.areaEl.setRangeText(text, start, end, 'end');
    this.areaEl.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
