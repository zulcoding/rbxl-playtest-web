/**
 * Entry bukti browser slice89: fixture first-action slice88
 * dimuat di Chromium asli — DomHud render DOM sungguhan,
 * proof menyuntik klik mouse CDP (hit-test browser asli,
 * bukan dispatch langsung pada elemen). Klik -> Activated
 * Luau -> counter berubah; reload halaman -> READY 0.
 * Bukan bukti paritas Studio/GPU/sentuh/game asli.
 */
import { DomHud } from '../../src/gui/DomHud';
import {
  PlaytestContexts, type GuiNode,
} from '../../src/luau/DataModel';
import type { PlaytestBundle } from '../../src/bundle/validateBundle';
import fixture from '../../test/fixtures/first-action-bundle.json';

const findNode = (nodes: GuiNode[], name: string): GuiNode | undefined => {
  for (const n of nodes) {
    if (n.name === name) return n;
    const inner = findNode(n.children, name);
    if (inner) return inner;
  }
  return undefined;
};

const output: string[] = [];
const container = document.createElement('div');
Object.assign(container.style, {
  position: 'relative', width: '1280px', height: '720px',
});
document.body.appendChild(container);

const boot = async () => {
  const ctx = await PlaytestContexts.create(
    fixture as unknown as PlaytestBundle,
    { onOutput: (e) => output.push(`${e.level} ${e.message}`) },
  );
  await ctx.runBundleScripts();
  await ctx.step(1 / 60);
  const pending: Array<Promise<unknown>> = [];
  const hud = new DomHud(container, {
    onButtonClick: (id) => {
      pending.push(ctx.client.fireGuiClick(id));
    },
  });
  const refresh = async () => {
    const snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 1280, height: 720 });
    return snapshot;
  };
  await refresh();
  const measure = async () => {
    await Promise.all(pending.splice(0));
    await ctx.step(1 / 60);
    const snapshot = await refresh();
    const counterNode = findNode(snapshot.screen, 'Counter');
    const buttonNode = findNode(snapshot.screen, 'ActionButton');
    const counterEl = counterNode
      ? hud.elementFor(counterNode.id) : undefined;
    const buttonEl = buttonNode
      ? hud.elementFor(buttonNode.id) : undefined;
    const rect = buttonEl?.getBoundingClientRect();
    const counterRect = counterEl?.getBoundingClientRect();
    return {
      text: counterEl?.textContent ?? null,
      bg: counterEl?.style.backgroundColor ?? null,
      buttonCenter: rect
        ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        : null,
      counterCenter: counterRect
        ? {
          x: counterRect.x + counterRect.width / 2,
          y: counterRect.y + counterRect.height / 2,
        }
        : null,
      hitAtButton: rect
        ? document.elementFromPoint(
          rect.x + rect.width / 2, rect.y + rect.height / 2,
        )?.dataset.instanceId ?? null
        : null,
      buttonId: buttonNode?.id ?? null,
      errors: output.filter((l) => l.startsWith('error')),
    };
  };
  (globalThis as { __proof?: unknown }).__proof = { measure };
};
boot().catch((e) => { (globalThis as { __proofError?: string }).__proofError = String(e?.stack ?? e); });
