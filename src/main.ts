import { Scheduler } from './luau/Scheduler';

const outputEl = document.querySelector<HTMLDivElement>('#output');
if (!outputEl) throw new Error('#output tidak ditemukan');
outputEl.textContent = '';

const scheduler = await Scheduler.create({
  hostFunctions: {
    hostAdd: (a: number, b: number) => a + b,
  },
  onOutput: (entry) => {
    const line = document.createElement('div');
    line.className = entry.level;
    line.textContent = `[${entry.level}] ${entry.message}`;
    outputEl.append(line);
  },
});

await scheduler.run(
  `
  print(\`halo dari Luau, hostAdd(20, 22) = {hostAdd(20, 22)}\`)
  local sig = Signal.new()
  sig:Connect(function(v) print(\`signal diterima: {v} @ {Scheduler.now()}\`) end)
  task.spawn(function()
    print("spawn: mulai, wait 0.5")
    local elapsed = task.wait(0.5)
    print(\`spawn: bangun setelah {elapsed} detik virtual\`)
    sig:Fire("dari spawn")
  end)
  task.defer(function() print("defer: step berikutnya") end)
  task.delay(1, function() print("delay: 1 detik virtual") end)
  Scheduler.onRaw("ping", function(v) print(\`raw event: {v}\`) end)
  `,
  't02-demo',
);

await scheduler.fireRaw('ping', 'halo dari JS');

// Jam virtual digerakkan frame browser; dt dibatasi supaya tab
// yang lama tidak aktif tidak melompat jauh.
let last = performance.now();
function frame(nowMs: number): void {
  const dt = Math.min((nowMs - last) / 1000, 0.1);
  last = nowMs;
  void scheduler.step(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
