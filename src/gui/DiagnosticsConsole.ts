import type { ScriptError, TelemetryEntry } from '../luau/DataModel';
import {
  DEGRADATION_POLICY,
  PARITY_CHECKLIST,
  hotReloadVerdict,
  parityProgress,
  parseConsoleCommand,
  summarizeTelemetry,
} from '../diagnostics/diagnostics';

/**
 * T12 konsol Luau + T13 panel telemetry/parity (issue #20).
 * Overlay diagnostik di atas player: Output script, input Luau
 * (server/client), Missing API Telemetry tergrup, script error,
 * kebijakan degradasi, checklist parity Studio PC, dan verdict
 * hot-reload. Toggle F2 / tombol header / ?console=1, Escape
 * menutup. Semua teks via textContent (anti-XSS dari output
 * script game). Checklist parity disimpan localStorage per
 * bundleId supaya gate PC tidak hilang saat reload.
 */

export interface DiagnosticsState {
  output: string[];
  telemetry: TelemetryEntry[];
  scriptErrors: ScriptError[];
  bundleId: string;
  hotReloadMs: number | null;
}

export interface DiagnosticsConsoleOptions {
  getState: () => DiagnosticsState;
  runLuau: (context: 'server' | 'client', source: string) => Promise<void>;
  initiallyOpen?: boolean;
  /** Transisi buka/tutup: host melepas tombol game + suspend input. */
  onOpenChange?: (open: boolean) => void;
}

const STYLE = `
#diagConsole{position:absolute;inset:8px;z-index:10000;display:flex;flex-direction:column;
 background:rgba(10,18,28,.97);border:1px solid #47617c;border-radius:10px;
 padding:.7rem .9rem;font-size:.78rem;overflow:hidden}
#diagConsole[hidden]{display:none}
#diagConsole h2{font-size:.95rem;margin:0 0 .4rem}
#diagConsole .cols{display:grid;grid-template-columns:1fr 1fr;gap:.8rem;flex:1;min-height:0}
#diagConsole section{display:flex;flex-direction:column;min-height:0}
#diagConsole h3{margin:.2rem 0 .3rem;font-size:.8rem;color:#7dd3fc}
#diagConsole pre{flex:1;min-height:4rem;overflow:auto;margin:0;white-space:pre-wrap;
 word-break:break-word;background:#0e1620;border:1px solid #33475c;border-radius:6px;padding:.45rem}
#diagConsole .runRow{display:flex;gap:.45rem;margin-top:.55rem}
#diagConsole input[type=text]{flex:1;font:inherit;color:#eee;background:#0e1620;
 border:1px solid #47617c;border-radius:6px;padding:.45rem .6rem;min-width:0}
#diagConsole button{font:inherit;color:#eee;background:#1d2f42;border:1px solid #47617c;
 border-radius:6px;padding:.45rem .8rem;cursor:pointer}
#diagConsole label.parity{display:block;padding:.14rem 0;cursor:pointer}
#diagConsole .meta{color:#b9c9d6;margin:.15rem 0}
@media (max-width:640px){#diagConsole .cols{grid-template-columns:1fr;overflow:auto}
 #diagConsole{font-size:.7rem}}
`;

export class DiagnosticsConsole {
  readonly #root: HTMLDivElement;
  readonly #options: DiagnosticsConsoleOptions;
  readonly #outputEl: HTMLPreElement;
  readonly #telemetryEl: HTMLPreElement;
  readonly #metaEl: HTMLDivElement;
  readonly #inputEl: HTMLInputElement;
  readonly #parityBoxes = new Map<string, HTMLInputElement>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #parityBundleId = '';

  constructor(parent: HTMLElement, options: DiagnosticsConsoleOptions) {
    this.#options = options;
    if (!document.querySelector('#diagConsoleStyle')) {
      const style = document.createElement('style');
      style.id = 'diagConsoleStyle';
      style.textContent = STYLE;
      document.head.append(style);
    }
    const root = document.createElement('div');
    root.id = 'diagConsole';
    // Selalu mulai tertutup; initiallyOpen lewat open() supaya
    // timer/fokus/onOpenChange jalan seperti transisi biasa.
    root.hidden = true;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Konsol diagnostik Luau');

    const title = document.createElement('h2');
    title.textContent = 'Konsol Luau + Telemetry (F2 tutup)';
    root.append(title);
    this.#metaEl = document.createElement('div');
    this.#metaEl.className = 'meta';
    root.append(this.#metaEl);

    const cols = document.createElement('div');
    cols.className = 'cols';
    const left = document.createElement('section');
    const leftTitle = document.createElement('h3');
    leftTitle.textContent = 'Output';
    this.#outputEl = document.createElement('pre');
    this.#outputEl.id = 'diagOutput';
    left.append(leftTitle, this.#outputEl);

    const right = document.createElement('section');
    const rightTitle = document.createElement('h3');
    rightTitle.textContent = 'Missing API Telemetry + script error';
    this.#telemetryEl = document.createElement('pre');
    this.#telemetryEl.id = 'diagTelemetry';
    const policyTitle = document.createElement('h3');
    policyTitle.textContent = 'Kebijakan degradasi';
    const policy = document.createElement('div');
    policy.className = 'meta';
    policy.textContent = DEGRADATION_POLICY.join(' ');
    const parityTitle = document.createElement('h3');
    parityTitle.id = 'diagParityTitle';
    parityTitle.textContent = 'Parity gate Studio PC';
    right.append(rightTitle, this.#telemetryEl, policyTitle, policy, parityTitle);
    for (const item of PARITY_CHECKLIST) {
      const label = document.createElement('label');
      label.className = 'parity';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.parityId = item.id;
      box.addEventListener('change', () => this.#saveParity());
      label.append(box, document.createTextNode(` ${item.label}`));
      this.#parityBoxes.set(item.id, box);
      right.append(label);
    }
    cols.append(left, right);
    root.append(cols);

    const runRow = document.createElement('div');
    runRow.className = 'runRow';
    this.#inputEl = document.createElement('input');
    this.#inputEl.type = 'text';
    this.#inputEl.id = 'diagInput';
    this.#inputEl.placeholder =
      'Luau: print("halo")  ·  c: print("client")  ·  s: print("server")';
    this.#inputEl.setAttribute('aria-label', 'Perintah Luau');
    const runButton = document.createElement('button');
    runButton.type = 'button';
    runButton.textContent = 'Jalankan';
    runButton.addEventListener('click', () => void this.#run());
    this.#inputEl.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') void this.#run();
      // F2/Escape menutup dari input yang sedang fokus juga
      // (sebelumnya F2 tertelan stopPropagation di sini).
      if (!event.repeat && (event.key === 'Escape' || event.code === 'F2')) {
        event.preventDefault();
        this.close();
      }
    });
    runRow.append(this.#inputEl, runButton);
    root.append(runRow);
    parent.append(root);
    this.#root = root;
    if (options.initiallyOpen) this.open();
  }

  get isOpen(): boolean {
    return !this.#root.hidden;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen) return;
    this.#root.hidden = false;
    document.body.dataset.console = '1';
    this.#options.onOpenChange?.(true);
    this.refresh();
    if (!this.#timer) {
      this.#timer = setInterval(() => this.refresh(), 500);
    }
    this.#inputEl.focus();
  }

  close(): void {
    if (!this.isOpen) return;
    this.#root.hidden = true;
    document.body.dataset.console = '0';
    this.#options.onOpenChange?.(false);
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    // Fokus keluar dari input tersembunyi supaya WASD berikutnya
    // kembali jadi input game, bukan ketikan form.
    this.#inputEl.blur();
  }

  refresh(): void {
    const state = this.#options.getState();
    this.#loadParity(state.bundleId);
    const checked = new Set(
      [...this.#parityBoxes].filter(([, box]) => box.checked)
        .map(([id]) => id),
    );
    const progress = parityProgress(checked);
    document.body.dataset.parity = `${progress.done}/${progress.total}`;
    this.#metaEl.textContent =
      `bundleId=${state.bundleId || '-'} · ${hotReloadVerdict(state.hotReloadMs)}` +
      ` · parity ${progress.done}/${progress.total}` +
      (progress.complete ? ' LENGKAP' : '');
    this.#outputEl.textContent = state.output.slice(-200).join('\n') ||
      '(belum ada output)';
    this.#outputEl.scrollTop = this.#outputEl.scrollHeight;
    const rows = summarizeTelemetry(state.telemetry);
    const lines = rows.map((row) =>
      `tier${row.tier} [${row.context}] ${row.api} x${row.count}` +
      (row.detail ? ` — ${row.detail}` : ''));
    for (const error of state.scriptErrors) {
      lines.push(
        `SCRIPT ERROR [${error.context}] ${error.instanceId}: ${error.message}`);
    }
    this.#telemetryEl.textContent = lines.join('\n') ||
      'telemetry kosong: tidak ada API di luar kontrak yang tersentuh.';
    document.body.dataset.telemetryRows = String(rows.length);
  }

  async #run(): Promise<void> {
    const command = parseConsoleCommand(this.#inputEl.value);
    if (!command) return;
    this.#inputEl.value = '';
    try {
      await this.#options.runLuau(command.context, command.source);
    } catch (err) {
      const state = this.#options.getState();
      state.output.push(
        `[error] konsol ${command.context}: ` +
        (err instanceof Error ? err.message : String(err)));
    }
    this.refresh();
  }

  #parityKey(bundleId: string): string {
    return `roplay:parity:${bundleId || 'default'}`;
  }

  #loadParity(bundleId: string): void {
    if (bundleId === this.#parityBundleId) return;
    this.#parityBundleId = bundleId;
    let saved: string[] = [];
    try {
      saved = JSON.parse(
        localStorage.getItem(this.#parityKey(bundleId)) ?? '[]',
      ) as string[];
    } catch {
      saved = [];
    }
    const set = new Set(saved);
    for (const [id, box] of this.#parityBoxes) box.checked = set.has(id);
  }

  #saveParity(): void {
    const checked = [...this.#parityBoxes]
      .filter(([, box]) => box.checked)
      .map(([id]) => id);
    try {
      localStorage.setItem(
        this.#parityKey(this.#parityBundleId), JSON.stringify(checked));
    } catch {
      // localStorage penuh/diblokir: checklist tetap jalan sesi ini.
    }
    this.refresh();
  }
}
