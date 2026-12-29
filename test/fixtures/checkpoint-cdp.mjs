// Preload khusus proses CLI tes: Chromium dan CDP simulasi, tanpa build dist.
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const evidence = JSON.parse(process.argv.pop());
process.env.ROPLAY_PROOF_GPU = '1';
process.env.ROPLAY_MCP_CHROMIUM = process.execPath;

const { readFile } = fs;
fs.readFile = async (path, ...args) => String(path).endsWith('index.html')
  ? Buffer.alloc(0) : readFile(path, ...args);
childProcess.spawn = () => {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => child.emit('exit');
  queueMicrotask(() => child.stderr.emit('data', 'DevTools listening on ws://127.0.0.1:9222'));
  return child;
};
syncBuiltinESMExports();

globalThis.fetch = async () => Response.json([{ type: 'page', webSocketDebuggerUrl: 'ws://test' }]);
globalThis.WebSocket = class extends EventTarget {
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  send(data) {
    const { id, method, params } = JSON.parse(data);
    if (method.startsWith('Input.')) {
      console.error(method);
      throw new Error('input gameplay sebelum penolakan GPU');
    }
    let result = {};
    if (method === 'Runtime.evaluate') {
      const value = params.expression.includes('WEBGL_debug_renderer_info') ? evidence
        : params.expression.includes("'MAIN'")
          ? { rect: { x: 10, y: 20 }, clicks: 0, completedFrame: 1, simSeconds: 0 }
          : { playableReady: true, grounded: true };
      result = { result: { value } };
    }
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) }));
  }
  close() {}
};
