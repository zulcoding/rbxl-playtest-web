import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error modul .mjs tanpa deklarasi tipe
import { checkpointGraphics, checkpointGraphicsFailure, chromiumProofArgs, chromiumProofEnv, devtoolsTimeoutMs, proofDeadline, isRetryableProofError, remainingMs, withDeadline } from '../tools/chromium-args.mjs';

describe('proof GPU opt-in (slice123)', () => {
  const env = { ROPLAY_PROOF_GPU: '1' };
  const gpu = checkpointGraphics(env);
  const renderer = 'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 2050, OpenGL ES 3.2)';
  const drawingBuffer = { width: 960, height: 640 };

  it('default dan nilai selain 1 mempertahankan jalur VM', () => {
    for (const base of [{}, { ROPLAY_PROOF_GPU: '0' }, { ROPLAY_PROOF_GPU: 'true' }]) {
      const args = chromiumProofArgs('/tmp/p', 'about:blank', base);
      expect(args).toContain('--disable-gpu');
      expect(args.join(' ')).not.toMatch(/--use-gl|--use-angle|--enable-gpu-rasterization/);
      const vm = checkpointGraphics(base);
      expect(vm).toEqual({
        gpu: false, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        metrics: { ...drawingBuffer, deviceScaleFactor: 0.25, mobile: false },
      });
      expect(checkpointGraphicsFailure(vm, { renderer: 'SwiftShader' })).toBeNull();
    }
  });

  it('GPU mengganti flag software di kedua launcher dan mempertahankan flag ringan', () => {
    const gpuFlags = ['--use-gl=angle', '--use-angle=gl-egl', '--enable-gpu-rasterization'];
    const args = chromiumProofArgs('/tmp/p', 'about:blank', env);
    expect(args).toEqual(expect.arrayContaining([
      ...gpuFlags, '--disable-component-update', '--disable-sync', '--remote-debugging-port=0',
    ]));
    expect(args).not.toContain('--disable-gpu');
    expect(args.at(-1)).toBe('about:blank');
    expect(gpu).toEqual({
      gpu: true, args: gpuFlags,
      metrics: { ...drawingBuffer, deviceScaleFactor: 1, mobile: false },
    });
  });

  it('renderer software ditolak walau ada di tengah string ANGLE', () => {
    for (const name of ['ANGLE (Google, Vulkan (SwiftShader Device (Subzero)))',
      'ANGLE (Mesa, LLVMpipe (LLVM 18.1.8, 256 bits), OpenGL 4.5)']) {
      expect(checkpointGraphicsFailure(gpu, { renderer: name, drawingBuffer }))
        .toBe('gpu-software-renderer');
    }
  });

  it('renderer tidak tersedia atau bukan string gagal tertutup', () => {
    for (const name of [null, undefined, '', '  ', 1]) {
      expect(checkpointGraphicsFailure(gpu, { renderer: name, drawingBuffer }))
        .toBe('gpu-renderer-unavailable');
    }
  });

  it('GPU wajib membuktikan backing 960x640 dari kanvas game', () => {
    for (const size of [null, { width: 960, height: 560 }, { width: 240, height: 640 }]) {
      expect(checkpointGraphicsFailure(gpu, { renderer, drawingBuffer: size }))
        .toBe('gpu-backing-size');
    }
    expect(checkpointGraphicsFailure(gpu, { renderer, drawingBuffer })).toBeNull();
  });

  it.each([
    { reason: 'gpu-software-renderer', flags: [],
      evidence: { renderer: 'ANGLE (Google, SwiftShader)', drawingBuffer } },
    { reason: 'gpu-backing-size', flags: ['--desa-quest'],
      evidence: { renderer, drawingBuffer: { width: 960, height: 560 } } },
  ])('CLI $reason: exit 1 sebelum input gameplay', ({ reason, flags, evidence }) => {
    const options = { encoding: 'utf8', stdio: 'pipe', timeout: 5_000 } as const;
    let failure: unknown;
    try {
      execFileSync(process.execPath, [
        '--import', './test/fixtures/checkpoint-cdp.mjs', 'tools/gameplay-checkpoint.mjs',
        'test/fixtures/gate71-desa-bundle.json', ...flags, JSON.stringify(evidence),
      ], options);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ status: 1, stderr: expect.not.stringContaining('Input.') });
    expect(JSON.parse((failure as { stdout: string }).stdout)).toMatchObject({
      pass: false, reason, ...evidence,
    });
  });
});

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
