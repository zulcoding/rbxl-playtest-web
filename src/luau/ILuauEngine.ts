/**
 * ILuauEngine — abstraksi kita di atas binding Luau WASM (luau-web).
 * Lihat docs/adr/0002-luau-package-luau-web.md.
 *
 * Semantik yang dijanjikan ke lapisan atas (shim/scheduler T02+):
 * - Chunk Luau asli dijalankan apa adanya (sintaks typed, coroutine).
 * - Return Luau selalu dinormalisasi jadi tuple `unknown[]`
 *   (luau-web mengembalikan array untuk multi-return).
 * - Error compile/runtime TIDAK melempar ke pemanggil: masuk Output
 *   lewat `onOutput` level 'error', chunk berikutnya tetap bisa jalan.
 * - Host function didaftarkan saat engine dibuat (env luau-web
 *   readonly sesudah create — terverifikasi di T01).
 * - `print`/`warn` Luau diarahkan ke Output, bukan console.
 * - Tidak ada `process`/`Function`/`require` yang diekspos ke Luau;
 *   securityTransmitList luau-web tidak disentuh/di-clear.
 */

export type OutputLevel = 'print' | 'warn' | 'error';

export interface OutputEntry {
  level: OutputLevel;
  message: string;
  chunkName?: string;
}

export type OutputSink = (entry: OutputEntry) => void;

/** Host function JS yang bisa dipanggil dari Luau.
 *  Multi-return ke Luau: kembalikan array (tuple). */
export type HostFunction = (...args: never[]) => unknown;

/** Callback Luau yang disimpan JS, bisa dipanggil di tick/frame lain. */
export type LuauCallback = (...args: unknown[]) => Promise<unknown[]>;

/**
 * Fungsi Luau mentah hasil compile chunk `return function(...) ... end`.
 * Berbeda dari LuauCallback (wrapper JS async), nilai ini bisa
 * diserahkan kembali ke Luau sebagai function asli (T11: registrasi
 * script bundle per-script supaya syntax error satu script tidak
 * membunuh chunk bootstrap DataModel).
 */
export type LuauFunction = (...args: unknown[]) => unknown;

export interface LuauEngineOptions {
  hostFunctions?: Record<string, HostFunction>;
  onOutput?: OutputSink;
}

export interface ILuauEngine {
  readonly destroyed: boolean;
  /**
   * Jalankan satu chunk. Mengembalikan tuple return Luau.
   * Error compile/runtime masuk Output dan mengembalikan [] —
   * engine tetap hidup untuk chunk berikutnya.
   */
  runChunk(source: string, chunkName: string): Promise<unknown[]>;
  /**
   * Jalankan chunk yang mengembalikan satu function Luau, simpan
   * sebagai callback yang bisa dipanggil JS kapan pun sesudahnya.
   * Kontrak: chunk WAJIB mengembalikan function. Chunk error atau
   * return bukan function (mis. angka) dicatat ke Output level
   * 'error' sekali, lalu melempar TypeError dengan pesan yang sama.
   * Callback tersimpan yang error saat dipanggil masuk Output dan
   * mengembalikan [] — callback lain tidak terpengaruh.
   */
  captureCallback(source: string, chunkName: string): Promise<LuauCallback>;
  /**
   * Compile chunk yang mengembalikan satu function Luau dan kembalikan
   * function mentahnya (bisa diteruskan lagi ke Luau). Error compile
   * masuk Output level 'error' lalu melempar TypeError — pemanggil
   * per-script menangkapnya dan melanjutkan script lain (T11).
   */
  compileFunction(source: string, chunkName: string): Promise<LuauFunction>;
  destroy(): void;
}
