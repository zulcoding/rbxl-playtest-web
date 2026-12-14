/**
 * S3 script editor (issue #23): tokenizer Luau murni untuk
 * syntax highlight, tanpa dependensi editor eksternal.
 * Invariant: gabungan teks semua token === source persis
 * (termasuk string/komentar tak tertutup dan CRLF), jadi
 * lapisan highlight tidak pernah bergeser dari textarea.
 */

export type LuauTokenKind =
  | 'keyword' | 'string' | 'comment' | 'number'
  | 'builtin' | 'function' | 'plain';

export interface LuauToken {
  text: string;
  kind: LuauTokenKind;
}

export const SCRIPT_CLASSES = [
  'Script', 'LocalScript', 'ModuleScript',
] as const;

export function isScriptClass(className: string): boolean {
  return (SCRIPT_CLASSES as readonly string[]).includes(className);
}

/**
 * Hasil commit draft script ke model (fix Dot PR#39 loop1):
 * `unchanged` (source sama, aman lanjut) harus dibedakan dari
 * `rejected` (draft beda tapi ditolak, mis. transaksi drag
 * aktif) — boolean lama menyamakan keduanya sehingga Play
 * bisa reload tanpa draft ter-commit.
 */
export type ScriptSourceCommit =
  | 'committed' | 'unchanged' | 'rejected';

/**
 * Guard transisi Play/Stop/Restart di batas bersama
 * (`reloadIfPersisted`): transaksi drag aktif atau draft
 * script rejected = navigasi DITAHAN (persist+reload akan
 * membuang draft/transaksi belum selesai). Null = boleh.
 */
export function studioTransitionBlock(
  inTransaction: boolean,
  flushResult?: ScriptSourceCommit,
): string | null {
  if (inTransaction) {
    return 'Transisi ditahan: selesaikan drag gizmo/UI dulu '
      + 'supaya edit tidak hilang.';
  }
  if (flushResult === 'rejected') {
    return 'Transisi ditahan: draft script belum ter-commit '
      + 'ke model.';
  }
  return null;
}

export interface SyntaxCheckToken {
  revision: number;
  id: string;
  source: string;
}

/**
 * Pelacak revisi cek sintaks async (fix Dot PR#39 loop1):
 * hasil cek hanya berlaku untuk (id, source) persis yang
 * dicek. Setiap perubahan source (ketik, restore undo/redo,
 * ganti/tutup script) meng-invalidate cek berjalan, jadi
 * hasil source lama tidak pernah tampil untuk source baru.
 */
export class SyntaxCheckTracker {
  private revision = 0;

  invalidate(): void { this.revision += 1; }

  begin(id: string, source: string): SyntaxCheckToken {
    this.revision += 1;
    return { revision: this.revision, id, source };
  }

  isCurrent(
    token: SyntaxCheckToken,
    id: string | null,
    source: string,
  ): boolean {
    return token.revision === this.revision
      && token.id === id
      && token.source === source;
  }
}

/** runContext bundle untuk kelas script (sama exporter/S1). */
export function runContextFor(
  className: string,
): 'server' | 'client' | 'module' | null {
  if (className === 'Script') return 'server';
  if (className === 'LocalScript') return 'client';
  if (className === 'ModuleScript') return 'module';
  return null;
}

const KEYWORDS = new Set([
  'and', 'break', 'continue', 'do', 'else', 'elseif', 'end',
  'export', 'false', 'for', 'function', 'if', 'in', 'local',
  'nil', 'not', 'or', 'repeat', 'return', 'then', 'true',
  'type', 'until', 'while',
]);

const BUILTINS = new Set([
  'game', 'workspace', 'script', 'Instance', 'Enum', 'Vector2',
  'Vector3', 'CFrame', 'Color3', 'UDim', 'UDim2', 'BrickColor',
  'TweenInfo', 'NumberRange', 'Rect', 'Random', 'DateTime',
  'print', 'warn', 'pairs', 'ipairs', 'tostring', 'tonumber',
  'typeof', 'require', 'task', 'math', 'string', 'table',
  'os', 'coroutine', 'buffer', 'bit32', 'utf8', 'select',
  'pcall', 'xpcall', 'error', 'assert', 'setmetatable',
  'getmetatable', 'rawget', 'rawset', 'next', 'unpack',
]);

/** Level kurung panjang di posisi `[` (`[[`, `[=[`, ...), -1 bila bukan. */
function longBracketLevel(source: string, at: number): number {
  if (source[at] !== '[') return -1;
  let i = at + 1;
  while (source[i] === '=') i += 1;
  return source[i] === '[' ? i - at - 1 : -1;
}

function longBracketEnd(
  source: string, start: number, level: number,
): number {
  const close = `]${'='.repeat(level)}]`;
  const found = source.indexOf(close, start);
  return found === -1 ? source.length : found + close.length;
}

export function tokenizeLuau(source: string): LuauToken[] {
  const tokens: LuauToken[] = [];
  const push = (text: string, kind: LuauTokenKind) => {
    if (!text) return;
    const last = tokens[tokens.length - 1];
    if (last && last.kind === kind) last.text += text;
    else tokens.push({ text, kind });
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const rest = source.slice(i);
    // Komentar: -- baris, --[[ blok ]], --!strict directive.
    if (rest.startsWith('--')) {
      const level = longBracketLevel(source, i + 2);
      if (level >= 0) {
        const end = longBracketEnd(source, i + 4 + level, level);
        push(source.slice(i, end), 'comment');
        i = end;
      } else {
        const nl = source.indexOf('\n', i);
        const end = nl === -1 ? source.length : nl;
        push(source.slice(i, end), 'comment');
        i = end;
      }
      continue;
    }
    // String kurung panjang [[...]] / [=[...]=].
    const level = longBracketLevel(source, i);
    if (level >= 0) {
      const end = longBracketEnd(source, i + 2 + level, level);
      push(source.slice(i, end), 'string');
      i = end;
      continue;
    }
    // String kutip + interpolated `...{expr}...` (satu token).
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < source.length) {
        const c = source[j]!;
        if (c === '\\') { j += 2; continue; }
        if (c === ch) { j += 1; break; }
        if (c === '\n' && ch !== '`') break; // tak tertutup
        j += 1;
      }
      push(source.slice(i, Math.min(j, source.length)), 'string');
      i = Math.min(j, source.length);
      continue;
    }
    // Angka: 0x/0b, desimal, eksponen, underscore pemisah.
    const num = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*)?(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)/.exec(rest);
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(source[i + 1] ?? ''))) {
      if (num && num[0]) {
        push(num[0], 'number');
        i += num[0].length;
        continue;
      }
    }
    // Identifier / keyword / builtin / panggilan fungsi.
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (ident) {
      const word = ident[0];
      const after = source.slice(i + word.length);
      const kind: LuauTokenKind = KEYWORDS.has(word)
        ? 'keyword'
        : BUILTINS.has(word)
          ? 'builtin'
          : /^\s*[(]/.test(after) || /^:/.test(
            source.slice(Math.max(0, i - 1), i))
            ? 'function'
            : 'plain';
      push(word, kind);
      i += word.length;
      continue;
    }
    push(ch, 'plain');
    i += 1;
  }
  return tokens;
}
