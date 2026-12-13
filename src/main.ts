import { LuauWebEngine } from './luau/LuauWebEngine';

const outputEl = document.querySelector<HTMLDivElement>('#output');
if (!outputEl) throw new Error('#output tidak ditemukan');
outputEl.textContent = '';

const engine = await LuauWebEngine.create({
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

const result = await engine.runChunk(
  `
  type Vec = { x: number, y: number }
  local v: Vec = { x = 20, y = 22 }
  print(\`halo dari Luau, hostAdd({v.x}, {v.y}) = {hostAdd(v.x, v.y)}\`)
  return hostAdd(v.x, v.y)
  `,
  't01-demo',
);
console.log('T01 demo result tuple:', result);
