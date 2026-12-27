import { describe, expect, it } from 'vitest';
// @ts-expect-error modul .mjs tanpa deklarasi tipe
import {
  chromiumProofArgs, chromiumProofEnv, devtoolsTimeoutMs,
} from '../tools/chromium-args.mjs';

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
});
