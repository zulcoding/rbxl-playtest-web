import { afterEach, describe, expect, it } from 'vitest';
import { LuauWebEngine } from '../src/luau/LuauWebEngine';
import type { OutputEntry } from '../src/luau/ILuauEngine';

let engine: LuauWebEngine | undefined;

async function makeEngine(
  hostFunctions: Record<string, (...args: never[]) => unknown> = {},
): Promise<{ engine: LuauWebEngine; output: OutputEntry[] }> {
  const output: OutputEntry[] = [];
  engine = await LuauWebEngine.create({
    hostFunctions,
    onOutput: (entry) => output.push(entry),
  });
  return { engine, output };
}

afterEach(() => {
  engine?.destroy();
  engine = undefined;
});

describe('T01 gate (b): sintaks Luau typed', () => {
  it('type, +=, backtick interpolation, continue jalan', async () => {
    const { engine } = await makeEngine();
    const result = await engine.runChunk(
      `
      type Vec = { x: number, y: number }
      local v: Vec = { x = 1, y = 2 }
      local n = 0
      for i = 1, 5 do
        if i == 3 then continue end
        n += i
      end
      return \`n={n} x={v.x} y={v.y}\`
      `,
      'typed-syntax',
    );
    expect(result).toEqual(['n=12 x=1 y=2']);
  });
});

describe('T01 gate (c): host function + callback dua arah', () => {
  it('host function JS dipanggil dari Luau', async () => {
    const { engine } = await makeEngine({
      hostAdd: (a: number, b: number) => a + b,
    });
    const result = await engine.runChunk('return hostAdd(20, 22)', 'host-fn');
    expect(result).toEqual([42]);
  });

  it('callback Luau disimpan JS, dipanggil tick berikutnya, tuple benar', async () => {
    const { engine } = await makeEngine();
    const callback = await engine.captureCallback(
      `
      local calls = 0
      return function(a, b)
        calls += 1
        return a + b, calls
      end
      `,
      'make-callback',
    );
    // Tick/frame berbeda dari saat callback dibuat.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await callback(3, 4)).toEqual([7, 1]);
    expect(await callback(10, 20)).toEqual([30, 2]);
  });

  it('coroutine yield/resume murni di dalam Luau (fondasi T02)', async () => {
    const { engine } = await makeEngine();
    const result = await engine.runChunk(
      `
      local co = coroutine.create(function(a)
        local b = coroutine.yield(a + 1)
        return b * 2
      end)
      local ok1, v1 = coroutine.resume(co, 10)
      local ok2, v2 = coroutine.resume(co, 21)
      return ok1, v1, ok2, v2, coroutine.status(co)
      `,
      'coroutine',
    );
    expect(result).toEqual([true, 11, true, 42, 'dead']);
  });
});

describe('T01 gate (d): isolasi error ke Output', () => {
  it('error runtime masuk Output, chunk berikutnya tetap jalan', async () => {
    const { engine, output } = await makeEngine();
    const failed = await engine.runChunk('error("boom")', 'will-error');
    expect(failed).toEqual([]);
    expect(output).toHaveLength(1);
    expect(output[0]?.level).toBe('error');
    expect(output[0]?.message).toContain('boom');
    expect(output[0]?.chunkName).toBe('will-error');

    const after = await engine.runChunk('return 42', 'after-error');
    expect(after).toEqual([42]);
    expect(engine.destroyed).toBe(false);
  });

  it('error compile masuk Output, engine tetap hidup', async () => {
    const { engine, output } = await makeEngine();
    const failed = await engine.runChunk('local =', 'bad-syntax');
    expect(failed).toEqual([]);
    expect(output[0]?.level).toBe('error');

    const after = await engine.runChunk('return "alive"', 'after-compile-error');
    expect(after).toEqual(['alive']);
  });

  it('print/warn Luau masuk Output, bukan console', async () => {
    const { engine, output } = await makeEngine();
    await engine.runChunk('print("hello", 42) warn("careful")', 'output');
    expect(output).toEqual([
      { level: 'print', message: 'hello\t42' },
      { level: 'warn', message: 'careful' },
    ]);
  });

  it('process/Function/require tidak terekspos ke Luau', async () => {
    const { engine } = await makeEngine();
    const result = await engine.runChunk(
      'return type(process), type(Function), type(require)',
      'sandbox',
    );
    expect(result).toEqual(['nil', 'nil', 'nil']);
  });
});
