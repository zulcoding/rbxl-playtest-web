/**
 * Argumen Chromium headless ringan untuk proof lokal.
 * Slice119: di VM beban tinggi Chromium tidak pernah mencetak
 * baris DevTools dalam 180 dtk (dbus/component-update/sync
 * ikut antre CPU). Flag ini mematikan subsistem yang tidak
 * dipakai proof; CDP + klik asli tetap sama.
 */
export function chromiumProofArgs(profileDir, pageUrl) {
  return [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--disable-dev-shm-usage',
    '--disable-extensions', '--disable-background-networking',
    '--disable-component-update', '--disable-sync',
    '--disable-default-apps', '--metrics-recording-only',
    '--safebrowsing-disable-auto-update',
    '--mute-audio', '--window-size=1300,760',
    `--user-data-dir=${profileDir}`,
    pageUrl,
  ];
}

/** Env spawn: putus dbus sesi (sumber spam + antre startup). */
export function chromiumProofEnv(base = process.env) {
  return { ...base, DBUS_SESSION_BUS_ADDRESS: '/dev/null' };
}

/** Timeout DevTools bisa dinaikkan di mesin lambat. */
export function devtoolsTimeoutMs(base = process.env) {
  const raw = Number(base.ROPLAY_PROOF_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 10_000 ? raw : 180_000;
}

/**
 * Satu deadline bersama per cold run (slice120, Astra P3):
 * fase DevTools, CDP, dan poll fixture berbagi budget yang
 * sama, bukan masing-masing dapat timeout penuh (total 3x).
 */
export function proofDeadline(timeoutMs, now = Date.now()) {
  return now + timeoutMs;
}

/** Sisa budget; <=0 berarti deadline lewat (fail-closed). */
export function remainingMs(deadline, now = Date.now()) {
  return deadline - now;
}

/** Jalankan fase dengan sisa deadline absolut; lewat = reject. */
export async function withDeadline(promise, deadline, label = 'fase') {
  // Rejection terlambat sesudah deadline tidak boleh unhandled.
  promise.catch(() => {});
  const remaining = remainingMs(deadline);
  if (remaining <= 0) throw new Error(`${label} deadline lewat`);
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} deadline lewat`)), remaining);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

/** Error transien proof yang boleh retry sekali. */
export function isRetryableProofError(e) {
  return /DevTools port timeout|CDP .*timeout|CDP websocket|fixture tidak siap|deadline lewat|TimeoutError|fetch failed|HeadersTimeout|UND_ERR_/.test(String(e));
}
