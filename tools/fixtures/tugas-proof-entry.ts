/**
 * Entry bukti browser slice118: fixture Gate71 Tugas (20 instance,
 * BUKAN bundle Gate71 penuh / bukan paritas Studio) di Chromium
 * asli. Klik mouse CDP pada pill Tugas -> panel expand (checklist
 * 8 rumah) -> klik Kecilkan -> pill kembali.
 */
import { DomHud } from '../../src/gui/DomHud';
import {
  PlaytestContexts, type GuiNode,
} from '../../src/luau/DataModel';
import type { PlaytestBundle } from '../../src/bundle/validateBundle';
import fixture from '../../test/fixtures/gate71-desa-bundle.json';

const flatten = (nodes: GuiNode[], out: GuiNode[] = []): GuiNode[] => {
  for (const n of nodes) { out.push(n); flatten(n.children, out); }
  return out;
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
  for (let i = 0; i < 90; i++) await ctx.step(1 / 60);
  const pending: Array<Promise<unknown>> = [];
  const hud = new DomHud(container, {
    onButtonClick: (id) => { pending.push(ctx.client.fireGuiClick(id)); },
  });
  const refresh = async () => {
    const snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 1280, height: 720 });
    return snapshot;
  };
  await refresh();
  const describe = (node: GuiNode | undefined) => {
    const el = node ? hud.elementFor(node.id) : undefined;
    const rect = el?.getBoundingClientRect();
    const style = el ? getComputedStyle(el) : undefined;
    const visible = Boolean(el && rect && rect.width > 0
      && rect.height > 0 && style?.display !== 'none'
      && style?.visibility !== 'hidden');
    return {
      id: node?.id ?? null,
      text: el?.textContent?.trim() ?? null,
      visible,
      center: rect
        ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        : null,
      hitId: rect && visible
        ? document.elementFromPoint(
          rect.x + rect.width / 2, rect.y + rect.height / 2,
        )?.closest('[data-instance-id]')
          ?.getAttribute('data-instance-id') ?? null
        : null,
    };
  };
  const measure = async () => {
    await Promise.all(pending.splice(0));
    for (let i = 0; i < 30; i++) await ctx.step(1 / 60);
    const snapshot = await refresh();
    const nodes = flatten(snapshot.screen);
    const byName = (name: string) => nodes.find((n) => n.name === name);
    const visibleTexts = nodes
      .map((n) => ({ name: n.name, ...describe(n) }))
      .filter((d) => d.visible && d.text)
      .map((d) => d.text as string);
    return {
      pill: describe(byName('DH_G71_Pill')),
      kecilkan: describe(byName('DH_G71_Kecilkan')),
      toggle: describe(byName('TugasToggle')),
      panel: describe(byName('TugasPanel')),
      hudCardTransparency:
        byName('HudCard')?.props.BackgroundTransparency ?? null,
      visibleTexts,
      checklistRows: nodes
        .filter((n) => /^House[1-8]$/.test(n.name))
        .map((n) => describe(n))
        .filter((d) => d.visible && d.text)
        .map((d) => d.text as string),
      errors: output.filter((l) => l.startsWith('error')),
      telemetryTier3: ctx.telemetry().filter((e) => e.tier === 3).length,
    };
  };
  (globalThis as { __proof?: unknown }).__proof = { measure };
};
boot().catch((e) => {
  (globalThis as { __proofError?: string }).__proofError =
    String(e?.stack ?? e);
});
