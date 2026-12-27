import { describe, expect, it } from 'vitest';
// @ts-expect-error modul .mjs tanpa deklarasi tipe
import { chromiumProofArgs, chromiumProofEnv, devtoolsTimeoutMs, proofDeadline, isRetryableProofError, remainingMs, withDeadline } from '../tools/chromium-args.mjs';

describe('chromium proof args slice119', () => {
  it('ringan: tanpa dbus/component-update/sync, CDP tetap', () => {
    const args = chromiumProofArgs('/tmp/p', 'http://127.0.0.1/x');
    expect(args).toContain('--remote-debugging-port=0');
    expect(args).toContain('--disable-component-update');
    expect(args).toContain('--disable-sync');
    expect(args).not.toContain('--no-zygote'); // CDP ws putus
    expect(args.at(-1)).toBe('http://127.0.0.1/x');
    expect(chromiumProofEnv({ A: '1' }))
      .toEqual({ A: '1', DBUS_SESSION_BUS_ADDRESS: '/dev/null' });
  });
  it('timeout env valid dipakai, invalid jatuh ke 180 dtk', () => {
    expect(devtoolsTimeoutMs({ ROPLAY_PROOF_TIMEOUT_MS: '300000' }))
      .toBe(300_000);
    expect(devtoolsTimeoutMs({ ROPLAY_PROOF_TIMEOUT_MS: '5' }))
      .toBe(180_000);
    expect(devtoolsTimeoutMs({})).toBe(180_000);
  });
  it('slice120: satu deadline bersama, fase berikutnya tidak reset budget', () => {
    const start = 1_000_000;
    const deadline = proofDeadline(180_000, start);
    expect(deadline).toBe(start + 180_000);
    // DevTools makan 170 dtk -> CDP/fixture sisa 10 dtk, bukan 180 lagi.
    expect(remainingMs(deadline, start + 170_000)).toBe(10_000);
    expect(remainingMs(deadline, deadline)).toBe(0);
    expect(remainingMs(deadline, deadline + 1)).toBe(-1);
  });
  it('slice120: timeout env invalid tetap deadline default 180 dtk', () => {
    for (const v of ['abc', '9999', '-5', 'Infinity', '']) {
      expect(devtoolsTimeoutMs({ ROPLAY_PROOF_TIMEOUT_MS: v }))
        .toBe(180_000);
    }
    expect(devtoolsTimeoutMs({ ROPLAY_PROOF_TIMEOUT_MS: '10000' }))
      .toBe(10_000);
  });
  it('slice120: fase lambat dipotong deadline absolut (Sol P2)', async () => {
    const deadline = proofDeadline(50, Date.now());
    await expect(withDeadline(
      new Promise((r) => setTimeout(r, 500)), deadline, 'discovery'))
      .rejects.toThrow('discovery deadline lewat');
    await expect(withDeadline(Promise.resolve(1), Date.now() - 1))
      .rejects.toThrow('deadline lewat');
    await expect(withDeadline(
      Promise.resolve(2), proofDeadline(10_000))).resolves.toBe(2);
  });
  it('slice120: fetch headers timeout ikut retry, error lain tidak', () => {
    expect(isRetryableProofError(
      new TypeError('fetch failed'))).toBe(true);
    expect(isRetryableProofError(
      'HeadersTimeoutError: Headers Timeout Error')).toBe(true);
    expect(isRetryableProofError('CDP discovery deadline lewat'))
      .toBe(true);
    expect(isRetryableProofError('TimeoutError: The operation was aborted due to timeout')).toBe(true);
    expect(isRetryableProofError('fixture error: boom')).toBe(false);
  });
  it('slice120: rejection terlambat sesudah deadline tidak crash', async () => {
    const late = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('TimeoutError')), 30));
    await expect(withDeadline(late, Date.now() - 1, 'discovery'))
      .rejects.toThrow('discovery deadline lewat');
    await new Promise((r) => setTimeout(r, 60));
  });
});
