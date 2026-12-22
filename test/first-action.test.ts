import { afterEach, describe, expect, it } from 'vitest';
import {
  validateBundleSemantics,
  type PlaytestBundle,
} from '../src/bundle/validateBundle';
import { PlaytestContexts, type GuiNode } from '../src/luau/DataModel';
import { DomHud } from '../src/gui/DomHud';
import fixture from './fixtures/first-action-bundle.json';

/**
 * Slice88 first-action parity probe (Astra Max direction
 * 2026-12-22): bundle offline -> PlayerGui -> dispatch click langsung
 * pada FakeElement tombol (fake-DOM, tanpa browser/hit-test)
 * -> fireGuiClick (wiring sama seperti src/main.ts) ->
 * Activated Luau asli -> counter berubah teks+warna.
 * Fixture sintetis ini BUKAN bukti paritas Desa/Studio/GPU;
 * checklist replay manual: proofs/first-action/README.md.
 * DOM di-fake minimal seperti gui-hud.test.ts (tanpa jsdom).
 */

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  type = '';
  #text = '';
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.#text;
  }
  set textContent(value: string) {
    this.#text = value;
    for (const child of this.children) child.parent = null;
    this.children = [];
  }
  appendChild(child: FakeElement): FakeElement {
    child.remove();
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  addEventListener(name: string, fn: (e: unknown) => void): void {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  dispatch(name: string): void {
    for (const fn of this.listeners.get(name) ?? []) {
      fn({ stopPropagation() {}, detail: 0 });
    }
  }
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function findNode(nodes: GuiNode[], name: string): GuiNode | undefined {
  for (const n of nodes) {
    if (n.name === name) return n;
    const inner = findNode(n.children, name);
    if (inner) return inner;
  }
  return undefined;
}

interface Probe {
  ctx: PlaytestContexts;
  hud: DomHud;
  output: string[];
  counter: () => Promise<{ text: string; bg: string }>;
  clickButton: () => Promise<void>;
  clickCounter: () => Promise<void>;
}

/** Muat fixture jalur komponen fake-DOM: validasi bundle,
 * PlaytestContexts, runBundleScripts, snapshot -> DomHud,
 * onButtonClick -> client.fireGuiClick (src/main.ts:469). */
async function loadProbe(): Promise<Probe> {
  const bundle = fixture as unknown as PlaytestBundle;
  expect(validateBundleSemantics(bundle)).toEqual([]);
  expect(bundle.assets).toEqual([]);
  const container = new FakeElement('div');
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeElement(tag),
  };
  cleanups.push(() => {
    delete (globalThis as { document?: unknown }).document;
  });
  const output: string[] = [];
  const ctx = await PlaytestContexts.create(bundle, {
    onOutput: (e) => output.push(`${e.level} ${e.message}`),
  });
  cleanups.push(() => ctx.destroy());
  await ctx.runBundleScripts();
  await ctx.step(1 / 60);
  const pending: Array<Promise<unknown>> = [];
  const hud = new DomHud(container as unknown as HTMLElement, {
    onButtonClick: (id) => {
      pending.push(ctx.client.fireGuiClick(id));
    },
  });
  const refresh = async () => {
    const snapshot = await ctx.client.guiSnapshot();
    hud.update(snapshot, { width: 1280, height: 720 });
    return snapshot;
  };
  const element = async (name: string): Promise<FakeElement> => {
    const snapshot = await refresh();
    const node = findNode(snapshot.screen, name);
    if (!node) throw new Error(`node ${name} tidak ada di snapshot`);
    const el = hud.elementFor(node.id) as unknown as
      FakeElement | undefined;
    if (!el) throw new Error(`elemen DOM ${name} tidak ada`);
    return el;
  };
  const settle = async () => {
    await Promise.all(pending.splice(0));
    await ctx.step(1 / 60);
  };
  return {
    ctx,
    hud,
    output,
    counter: async () => {
      const el = await element('Counter');
      return {
        text: el.textContent,
        bg: el.style.backgroundColor ?? '',
      };
    },
    clickButton: async () => {
      (await element('ActionButton')).dispatch('click');
      await settle();
    },
    clickCounter: async () => {
      (await element('Counter')).dispatch('click');
      await settle();
    },
  };
}

describe('slice88 first-action probe', () => {
  it('READY 0 -> dispatch 1 -> dispatch luar diam -> dispatch 2 -> fresh context 0',
    async () => {
      const probe = await loadProbe();
      // Inisialisasi Luau terbukti: authored BOOT jadi READY 0.
      expect(probe.output).toContain('print first-action-ready');
      const initial = await probe.counter();
      expect(initial.text).toBe('READY 0');

      await probe.clickButton();
      const once = await probe.counter();
      expect(once.text).toBe('READY 1');
      expect(once.bg).not.toBe(initial.bg);

      // Klik di luar tombol (counter label) tidak mengubah apa pun.
      await probe.clickCounter();
      expect(await probe.counter()).toEqual(once);

      await probe.clickButton();
      const twice = await probe.counter();
      expect(twice.text).toBe('READY 2');
      expect(twice.bg).not.toBe(once.bg);

      expect(probe.output.filter((l) => l.startsWith('error')))
        .toEqual([]);
      expect(probe.ctx.telemetry()).toEqual([]);

      // Fresh context dari bundle sama: state reset 0 (bukan reload browser).
      const fresh = await loadProbe();
      expect((await fresh.counter()).text).toBe('READY 0');
      expect(fresh.output.filter((l) => l.startsWith('error')))
        .toEqual([]);
    });
});
