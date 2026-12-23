import { afterEach, describe, expect, it } from 'vitest';
import type { OutputEntry } from '../src/luau/ILuauEngine';
import { Scheduler } from '../src/luau/Scheduler';
import { DataModelContext } from '../src/luau/DataModel';
import type { PlaytestBundle } from '../src/bundle/validateBundle';

let scheduler: Scheduler | undefined;

async function makeScheduler(): Promise<{
  scheduler: Scheduler;
  output: OutputEntry[];
  records: unknown[][];
}> {
  const output: OutputEntry[] = [];
  const records: unknown[][] = [];
  scheduler = await Scheduler.create({
    hostFunctions: {
      record: (...args: unknown[]) => {
        records.push(args);
      },
    },
    onOutput: (entry) => output.push(entry),
  });
  return { scheduler, output, records };
}

afterEach(() => {
  scheduler?.destroy();
  scheduler = undefined;
});

describe('T02 gate (a): task.delay lintas frame', () => {
  it('resume setelah jeda diminta, tidak sebelumnya', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      'task.delay(0.5, function(x) record("delay", x, Scheduler.now()) end, "go")',
      'delay',
    );
    for (let i = 0; i < 4; i++) await scheduler.step(0.1);
    expect(records).toEqual([]);
    await scheduler.step(0.1);
    expect(records).toHaveLength(1);
    expect(records[0]?.[0]).toBe('delay');
    expect(records[0]?.[1]).toBe('go');
    expect(records[0]?.[2] as number).toBeCloseTo(0.5, 9);
  });
});

describe('T02 gate (b): Once', () => {
  it('Fire dua kali hanya menjalankan callback satu kali', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      local sig = Signal.new()
      sig:Once(function(v) record("once", v) end)
      sig:Fire(1)
      sig:Fire(2)
      `,
      'once',
    );
    expect(records).toEqual([['once', 1]]);
  });
});

describe('T02 gate (c): Disconnect', () => {
  it('Disconnect sebelum Fire: callback tidak pernah dipanggil', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      local sig = Signal.new()
      local conn = sig:Connect(function() record("called") end)
      record("connected-before", conn.Connected)
      conn:Disconnect()
      record("connected-after", conn.Connected)
      conn:Disconnect()
      sig:Fire()
      `,
      'disconnect',
    );
    expect(records).toEqual([
      ['connected-before', true],
      ['connected-after', false],
    ]);
  });
});

describe('T02 gate (d): WaitForChild tepat satu kali (Instance asli T07)', () => {
  // FakeInstance T02 diganti Instance tree asli T07; semantik gate
  // yang sama dibuktikan lewat DataModelContext.
  const bundle: PlaytestBundle = {
    schemaVersion: 1,
    meta: {
      gameName: 'T02GateD',
      exportedAt: '2026-12-13T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances: [
      { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
      {
        id: 'game/workspace',
        className: 'Workspace',
        name: 'Workspace',
        parentId: 'game',
      },
    ],
    scripts: [],
    assets: [],
  };

  async function makeDataModel(): Promise<{
    ctx: DataModelContext;
    output: OutputEntry[];
    records: unknown[][];
  }> {
    const output: OutputEntry[] = [];
    const records: unknown[][] = [];
    const ctx = await DataModelContext.create(bundle, 'server', {
      hostFunctions: {
        record: (...args: unknown[]) => {
          records.push(args);
        },
      },
      onOutput: (entry) => output.push(entry),
    });
    scheduler = ctx.scheduler;
    return { ctx, output, records };
  }

  it('child ditambah/dihapus/ditambah lagi: resume sekali', async () => {
    const { ctx, records } = await makeDataModel();
    await ctx.run(
      `
      local parent = Instance.new("Folder", workspace)
      parent.Name = "Parent"
      __parent = parent
      task.spawn(function()
        local child = parent:WaitForChild("Kid")
        record("waited", child.Name)
      end)
      `,
      'waitforchild-setup',
    );
    expect(records).toEqual([]);
    await ctx.run(
      `
      local parent = __parent
      local kid = Instance.new("Part")
      kid.Name = "Kid"
      kid.Parent = parent
      kid.Parent = nil
      local kid2 = Instance.new("Part", parent)
      kid2.Name = "Kid"
      `,
      'waitforchild-add',
    );
    expect(records).toEqual([['waited', 'Kid']]);
    await ctx.step(1);
    expect(records).toEqual([['waited', 'Kid']]);
    expect((await ctx.stats()).childWaiters).toBe(0);
  });

  it('child sudah ada: langsung return tanpa step; timeout: nil + warn', async () => {
    const { ctx, records, output } = await makeDataModel();
    await ctx.run(
      `
      local parent = Instance.new("Folder", workspace)
      local here = Instance.new("Part", parent)
      here.Name = "Here"
      record("existing", parent:WaitForChild("Here").Name)
      task.spawn(function()
        record("timeout-result", parent:WaitForChild("Missing", 0.2))
      end)
      `,
      'waitforchild-existing',
    );
    expect(records).toEqual([['existing', 'Here']]);
    await ctx.step(0.1);
    expect(records).toHaveLength(1);
    await ctx.step(0.1);
    expect(records[1]?.[0]).toBe('timeout-result');
    // Luau nil menyeberang ke JS sebagai null (luau-web).
    expect(records[1]?.[1]).toBeNull();
    expect(output.some((e) => e.level === 'warn' && e.message.includes('Missing'))).toBe(true);
  });
});

describe('T02 gate (e): error callback terisolasi', () => {
  it('callback error tidak menghentikan callback lain, error masuk Output', async () => {
    const { scheduler, records, output } = await makeScheduler();
    await scheduler.run(
      `
      local sig = Signal.new()
      sig:Connect(function() error("boom-callback") end)
      sig:Connect(function(v) record("survivor", v) end)
      sig:Fire(1)
      sig:Fire(2)
      `,
      'callback-error',
    );
    expect(records).toEqual([
      ['survivor', 1],
      ['survivor', 2],
    ]);
    const errors = output.filter((e) => e.level === 'error');
    expect(errors).toHaveLength(2);
    expect(errors[0]?.message).toContain('boom-callback');
  });

  it('error raw dengan __tostring gagal tidak memutus step scheduler', async () => {
    const { scheduler, records, output } = await makeScheduler();
    await scheduler.run(
      `
      Scheduler.onRaw("go", function()
        error(setmetatable({}, {
          __tostring = function() error("boom-tostring") end,
        }))
      end)
      Scheduler.onRaw("go", function() record("survivor") end)
      task.defer(function() record("defer") end)
      task.delay(0, function() record("timer") end)
      `,
      'raw-error-tostring',
    );
    await scheduler.fireRaw('go');

    const expectedRecords = [['survivor'], ['defer'], ['timer']];
    const expectedOutput = [{ level: 'error', message: 'error Luau (table)' }];
    const now = await scheduler.step(0);
    expect({ now, records }).toEqual({ now: 0, records: expectedRecords });
    expect(output).toEqual(expectedOutput);

    expect(await scheduler.step(0)).toBe(0);
    expect(records).toEqual(expectedRecords);
    expect(output).toEqual(expectedOutput);
  });
});

describe('T02 semantik ordering spawn/defer/wait', () => {
  it('spawn seketika, defer step berikut, wait(0) timer fase step', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      record("a")
      task.defer(function()
        record("defer1")
        task.defer(function() record("defer2") end)
      end)
      task.spawn(function()
        record("spawn1")
        task.wait(0)
        record("spawn-after-wait0")
      end)
      record("b")
      `,
      'ordering',
    );
    // spawn jalan seketika sampai yield pertama (semantik Roblox).
    expect(records).toEqual([['a'], ['spawn1'], ['b']]);
    await scheduler.step(0);
    // Fase defer sebelum fase timer; defer2 antre step berikutnya.
    expect(records).toEqual([
      ['a'],
      ['spawn1'],
      ['b'],
      ['defer1'],
      ['spawn-after-wait0'],
    ]);
    await scheduler.step(0);
    expect(records.at(-1)).toEqual(['defer2']);
  });

  it('task.wait mengembalikan elapsed; wait bersarang berurutan', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      task.spawn(function()
        local elapsed = task.wait(0.3)
        record("elapsed", elapsed)
        task.wait(0.1)
        record("nested", Scheduler.now())
      end)
      `,
      'wait-elapsed',
    );
    await scheduler.step(0.1);
    await scheduler.step(0.1);
    expect(records).toEqual([]);
    await scheduler.step(0.1);
    expect(records[0]?.[0]).toBe('elapsed');
    expect(records[0]?.[1] as number).toBeCloseTo(0.3, 9);
    await scheduler.step(0.1);
    expect(records[1]?.[0]).toBe('nested');
    expect(records[1]?.[1] as number).toBeCloseTo(0.4, 9);
  });

  it('Signal:Wait resume dengan argumen Fire', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      local sig = Signal.new()
      __sig = sig
      task.spawn(function()
        local a, b = sig:Wait()
        record("waited", a, b)
      end)
      `,
      'signal-wait',
    );
    expect(records).toEqual([]);
    await scheduler.run('__sig:Fire("x", 42)', 'signal-fire');
    expect(records).toEqual([['waited', 'x', 42]]);
  });

  it('Connect saat Fire tidak ikut Fire itu; Disconnect saat Fire dilewati', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      local sig = Signal.new()
      local second
      sig:Connect(function()
        record("first")
        second:Disconnect()
        sig:Connect(function() record("late") end)
      end)
      second = sig:Connect(function() record("second") end)
      sig:Fire()
      sig:Fire()
      `,
      'fire-mutation',
    );
    expect(records).toEqual([['first'], ['first'], ['late']]);
  });

  it('raw event JS antre, dikirim awal step berikutnya', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      'Scheduler.onRaw("ping", function(a, b) record("raw", a, b) end)',
      'raw-setup',
    );
    await scheduler.fireRaw('ping', 'hello', 7);
    expect(records).toEqual([]);
    await scheduler.step(0);
    expect(records).toEqual([['raw', 'hello', 7]]);
    const stats = await scheduler.stats();
    expect(stats.rawQueue).toBe(0);
  });
});

describe('T02 fix loop 1 (Dot 87): snapshot defer+timer di awal step', () => {
  it('skenario Dot: kerja yang diantre selama step jalan step berikut', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      Scheduler.onRaw("go", function()
        record("A")
        task.defer(function() record("B") end)
        task.delay(0, function() record("C") end)
        local elapsed = task.wait(0)
        record("D", elapsed)
      end)
      `,
      'dot-scenario-setup',
    );
    await scheduler.fireRaw('go');
    await scheduler.step(1 / 60);
    // ADR-0003: step 1 hanya A; B/C/D antre selama step -> step 2.
    expect(records).toEqual([['A']]);
    await scheduler.step(1 / 60);
    expect(records.map((r) => r[0])).toEqual(['A', 'B', 'C', 'D']);
    // wait(0) resume step berikut: elapsed = dt step itu.
    expect(records[3]?.[1] as number).toBeCloseTo(1 / 60, 9);
  });

  it('wait(0) dari dalam callback defer resume step berikut, elapsed = dt', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      task.defer(function()
        record("defer-start")
        local elapsed = task.wait(0)
        record("defer-after-wait0", elapsed)
      end)
      `,
      'wait0-in-defer',
    );
    await scheduler.step(0.1);
    expect(records).toEqual([['defer-start']]);
    await scheduler.step(0.1);
    expect(records.map((r) => r[0])).toEqual([
      'defer-start',
      'defer-after-wait0',
    ]);
    expect(records[1]?.[1] as number).toBeCloseTo(0.1, 9);
  });

  it('delay(0) dari callback timer jalan step berikut, bukan step sama', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      task.delay(0.1, function()
        record("timer1")
        task.delay(0, function() record("timer2") end)
      end)
      `,
      'delay0-from-timer',
    );
    await scheduler.step(0.1);
    expect(records).toEqual([['timer1']]);
    await scheduler.step(0.1);
    expect(records).toEqual([['timer1'], ['timer2']]);
  });

  it('connect/disconnect/fire berulang tidak menumpuk koneksi mati', async () => {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(
      `
      local sig = Signal.new()
      local live = sig:Connect(function() record("live") end)
      for i = 1, 50 do
        local conn = sig:Connect(function() record("dead", i) end)
        conn:Disconnect()
        sig:Once(function() record("once", i) end)
        sig:Fire()
      end
      record("connections", #sig._connections)
      record("live-connected", live.Connected)
      `,
      'disconnect-cleanup',
    );
    // Hanya koneksi live yang tersisa; Once yang sudah jalan dan
    // koneksi yang di-Disconnect dibersihkan dari daftar.
    expect(records.at(-2)).toEqual(['connections', 1]);
    expect(records.at(-1)).toEqual(['live-connected', true]);
    expect(records.filter((r) => r[0] === 'dead')).toEqual([]);
    expect(records.filter((r) => r[0] === 'live')).toHaveLength(50);
    expect(records.filter((r) => r[0] === 'once')).toHaveLength(50);
  });
});

describe('T02 stress deterministik 100 coroutine / 1800 step', () => {
  const stressSource = `
    local hash = 0
    for i = 1, 100 do
      task.spawn(function()
        task.wait(((i - 1) % 10 + 1) / 60)
        hash = (hash * 31 + i) % 1000000007
        record("w", i)
        task.wait(0.5)
        record("done", i)
      end)
    end
    for i = 1, 50 do
      task.delay(i / 60, function() record("d", i) end)
    end
    local sig = Signal.new()
    for i = 1, 20 do
      task.spawn(function()
        local v = sig:Wait()
        record("s", i, v)
      end)
    end
    task.delay(100 / 60, function()
      sig:Fire("go")
      record("hash", hash)
    end)
  `;

  async function runStress(): Promise<unknown[][]> {
    const { scheduler, records } = await makeScheduler();
    await scheduler.run(stressSource, 'stress');
    for (let step = 0; step < 1800; step++) {
      await scheduler.step(1 / 60);
    }
    const stats = await scheduler.stats();
    expect(stats.now).toBeCloseTo(30, 6);
    expect(stats.timers).toBe(0);
    expect(stats.deferred).toBe(0);
    expect(stats.rawQueue).toBe(0);
    expect(stats.childWaiters).toBe(0);
    scheduler.destroy();
    return records;
  }

  it('counts + urutan persis, identik di dua run', async () => {
    const records = await runStress();
    const byKind = (kind: string) =>
      records.filter((r) => r[0] === kind).map((r) => r[1] as number);

    // Urutan wake: frame ((i-1)%10+1), FIFO seq spawn di frame sama.
    const expectedW = Array.from({ length: 100 }, (_, idx) => idx + 1).sort(
      (a, b) => ((a - 1) % 10) - ((b - 1) % 10) || a - b,
    );
    expect(byKind('w')).toEqual(expectedW);
    expect(byKind('d')).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(byKind('s')).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(
      records.filter((r) => r[0] === 's').every((r) => r[2] === 'go'),
    ).toBe(true);
    // done: wait kedua mulai saat resume w; urut wake lalu urutan w.
    const wPosition = new Map(expectedW.map((id, pos) => [id, pos]));
    const expectedDone = [...expectedW].sort(
      (a, b) =>
        ((a - 1) % 10) - ((b - 1) % 10) ||
        (wPosition.get(a) ?? 0) - (wPosition.get(b) ?? 0),
    );
    expect(byKind('done')).toEqual(expectedDone);
    expect(records).toHaveLength(100 + 50 + 20 + 100 + 1);

    // Hash dihitung Luau, ekspektasi dihitung independen di JS.
    let expectedHash = 0;
    for (const id of expectedW) {
      expectedHash = (expectedHash * 31 + id) % 1000000007;
    }
    expect(records.find((r) => r[0] === 'hash')?.[1]).toBe(expectedHash);

    const records2 = await runStress();
    expect(records2).toEqual(records);
  });
});
