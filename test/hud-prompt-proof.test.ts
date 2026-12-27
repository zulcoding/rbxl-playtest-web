import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { vec3 } from '../src/character/aabb';
import { DomHud } from '../src/gui/DomHud';
import { PromptOverlay } from '../src/gui/PromptOverlay';
import {
  PlaytestContexts, type GuiNode, type PromptEntry,
} from '../src/luau/DataModel';
// @ts-expect-error judge .mjs tanpa deklarasi tipe
import { judgeHudPromptProof } from '../tools/hud-prompt-proof/judge.mjs';
// @ts-expect-error judge .mjs tanpa deklarasi tipe
import { holdMsFor, keyEventFor, promptVerdict } from '../tools/checkpoint-judge.mjs';
import spikegame from './fixtures/spikegame-bundle.json';
import type { PlaytestBundle } from '../src/bundle/validateBundle';

/**
 * Proof HUD+prompt (Astra 2026-12-15): visibleDetails prompt,
 * visibleScreenTexts HUD ter-scope + truncation, atribut Player
 * primitif, dan judge tiga kanal dengan regresi false-positive.
 */

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()?.(); });

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  #text = '';
  constructor(readonly tagName: string) {}
  get textContent() { return this.#text; }
  set textContent(v: string) {
    this.#text = v;
    for (const c of this.children) c.parent = null;
    this.children = [];
  }
  appendChild(c: FakeElement) { c.remove(); c.parent = this; this.children.push(c); return c; }
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  addEventListener() {}
}
function fakeDom(): HTMLElement {
  const container = new FakeElement('div');
  (globalThis as { document?: unknown }).document = {
    createElement: (t: string) => new FakeElement(t),
  };
  cleanups.push(() => delete (globalThis as { document?: unknown }).document);
  return container as unknown as HTMLElement;
}

const node = (
  id: string, className: string, name: string,
  props: GuiNode['props'] = {}, children: GuiNode[] = [],
): GuiNode => ({ id, className, name, props, children });

describe('DomHud.visibleScreenTexts', () => {
  const snapshot = {
    screen: [
      node('gui1', 'ScreenGui', 'RagunanPassportHud', { Enabled: true }, [
        node('panel', 'Frame', 'Panel', { Visible: true }, [
          node('counter', 'TextLabel', 'Counter',
            { Visible: true, Text: 'Cap Kandang  0/18' }),
          node('hidden', 'TextLabel', 'Hidden',
            { Visible: false, Text: 'sembunyi' }),
        ]),
        node('offPanel', 'Frame', 'Off', { Visible: false }, [
          node('nested', 'TextLabel', 'Nested',
            { Visible: true, Text: 'induk sembunyi' }),
        ]),
      ]),
      node('gui2', 'ScreenGui', 'OtherHud', { Enabled: true }, [
        node('dup', 'TextLabel', 'Counter',
          { Visible: true, Text: 'Cap Kandang  0/18' }),
      ]),
      node('gui3', 'ScreenGui', 'DisabledHud', { Enabled: false }, [
        node('dis', 'TextLabel', 'Counter',
          { Visible: true, Text: 'Cap Kandang  0/18' }),
      ]),
    ],
    world: [],
  };

  it('scope ScreenGui + ancestor Visible + identitas duplikat', () => {
    const hud = new DomHud(fakeDom(), { onButtonClick: () => {} });
    hud.update(snapshot, { width: 800, height: 450 });
    const scoped = hud.visibleScreenTexts({ screenGuiName: 'RagunanPassportHud' });
    expect(scoped.total).toBe(1);
    expect(scoped.truncated).toBe(false);
    expect(scoped.texts[0]).toMatchObject({
      id: 'counter', screenGuiId: 'gui1',
      screenGuiName: 'RagunanPassportHud',
      instancePath: 'RagunanPassportHud.Panel.Counter',
      text: 'Cap Kandang  0/18', renderedWidth: null,
    });
    const all = hud.visibleScreenTexts();
    expect(all.texts.map((t) => t.id)).toEqual(['counter', 'dup']);
  });

  it('cap melaporkan total + truncated, tidak diam-diam', () => {
    const hud = new DomHud(fakeDom(), { onButtonClick: () => {} });
    hud.update(snapshot, { width: 800, height: 450 });
    const capped = hud.visibleScreenTexts({ limit: 1 });
    expect(capped.texts).toHaveLength(1);
    expect(capped.total).toBe(2);
    expect(capped.truncated).toBe(true);
  });
});

describe('PromptOverlay.visibleDetails', () => {
  it('identitas + konfigurasi + jarak, urutan = visibleIds', () => {
    const overlay = new PromptOverlay(fakeDom(), { onTrigger: () => {} });
    const entry: PromptEntry = {
      id: 'p1', name: 'StampPrompt', owner: 'server', parentId: 'post',
      position: [0, 3, 0], enabled: true, actionText: 'Cap Paspor',
      objectText: 'Pintu Utara', holdDuration: 0,
      maxActivationDistance: 12, requiresLineOfSight: false,
      keyboardKeyCode: 'E', clickablePrompt: true,
      exclusivity: 'OnePerButton', uiOffset: [0, 0],
      instancePath: 'Workspace.PintuUtara.StampPrompt',
    };
    const camera = new THREE.PerspectiveCamera(70, 800 / 450, 0.1, 1000);
    camera.position.set(0, 4, 14);
    camera.lookAt(0, 3, 0);
    camera.updateMatrixWorld();
    overlay.update([entry], vec3(0, 3, 5), camera,
      { width: 800, height: 450 }, [], 0);
    expect(overlay.visibleIds).toEqual(['p1']);
    expect(overlay.visibleDetails).toEqual([{
      id: 'p1', instancePath: 'Workspace.PintuUtara.StampPrompt',
      name: 'StampPrompt', actionText: 'Cap Paspor',
      objectText: 'Pintu Utara', keyboardKeyCode: 'E', distance: 5,
      maxActivationDistance: 12, holdDuration: 0,
    }]);
  });
});

describe('playerAttributes', () => {
  it('primitif saja, mutasi terlihat, hilang != nol', async () => {
    const contexts = await PlaytestContexts.create(
      spikegame as unknown as PlaytestBundle, {},
    );
    cleanups.push(() => contexts.destroy());
    expect(await contexts.server.playerAttributes()).toEqual({});
    await contexts.server.run(`
      local Players = game:GetService("Players")
      local player = Players:GetPlayers()[1]
      player:SetAttribute("RagunanStamps", 1)
      player:SetAttribute("RagunanPhotos", 0)
      player:SetAttribute("Label", "x")
    `, 'set-attrs');
    const attrs = await contexts.server.playerAttributes();
    expect(attrs).toEqual({ RagunanStamps: 1, RagunanPhotos: 0, Label: 'x' });
    // Snapshot salinan: mutasi hasil tidak mengubah state Luau.
    attrs.RagunanStamps = 99;
    expect((await contexts.server.playerAttributes()).RagunanStamps).toBe(1);
  });
});

describe('judgeHudPromptProof', () => {
  const scenario = {
    expectedBundleId: 'sha-exp', screenGuiName: 'RagunanPassportHud',
    counterPattern: '^Cap Kandang (\\d+)\\s*/\\s*(\\d+)$', denominator: 18,
    prompt: {
      actionText: 'Cap Paspor', objectText: 'Pintu Utara',
      keyboardKeyCode: 'E', maxActivationDistance: 12, holdDuration: 0,
    },
    attribute: 'RagunanStamps', attributeBefore: 0, attributeAfter: 1,
    unchangedAttribute: 'RagunanPhotos', unchangedValue: 0,
  };
  const snap = (over: Record<string, unknown> = {}) => ({
    bundleId: 'sha-exp', runtimeId: 'runtime-1',
    scriptErrors: 0, playableReady: true,
    stepCount: 100, respawnCount: 0,
    prompts: {
      triggers: 0, dispatches: 0, visibleIds: ['p1'],
      visibleDetails: [{
        id: 'p1', actionText: 'Cap Paspor', objectText: 'Pintu Utara',
        keyboardKeyCode: 'E', distance: 5, maxActivationDistance: 12,
        holdDuration: 0,
      }],
      lastTriggeredPromptId: null, lastDispatchedPromptId: null,
    },
    hud: {
      visibleTextsTruncated: false,
      visibleTexts: [{
        id: 'counter', screenGuiId: 'gui1',
        screenGuiName: 'RagunanPassportHud',
        instancePath: 'RagunanPassportHud.Panel.Counter',
        text: 'Cap Kandang  0/18',
      }],
    },
    player: { attributes: { RagunanStamps: 0, RagunanPhotos: 0 },
      attributeSource: 'server+client-mirror' },
    ...over,
  });
  const afterSnap = (over: Record<string, unknown> = {}) => snap({
    stepCount: 200,
    prompts: {
      triggers: 1, dispatches: 1, visibleIds: [],
      visibleDetails: [],
      lastTriggeredPromptId: 'p1', lastDispatchedPromptId: 'p1',
    },
    hud: {
      visibleTextsTruncated: false,
      visibleTexts: [{
        id: 'counter', screenGuiId: 'gui1',
        screenGuiName: 'RagunanPassportHud',
        instancePath: 'RagunanPassportHud.Panel.Counter',
        text: 'Cap Kandang  1/18',
      }],
    },
    player: { attributes: { RagunanStamps: 1, RagunanPhotos: 0 },
      attributeSource: 'server+client-mirror' },
    ...over,
  });
  const evidence = (over: Record<string, unknown> = {}) => ({
    baseline: snap(), preInput: snap({ stepCount: 110 }),
    after: afterSnap(), stability: afterSnap({ stepCount: 260 }),
    selectedPromptId: 'p1', ...over,
  });

  it('PASS: tiga kanal sepakat', () => {
    expect(judgeHudPromptProof(scenario, evidence())).toEqual([]);
  });
  it('FAIL: HUD berubah atribut diam', () => {
    const e = evidence({
      after: afterSnap({ player: { attributes: { RagunanStamps: 0, RagunanPhotos: 0 }, attributeSource: 'server+client-mirror' } }),
      stability: afterSnap({ stepCount: 260, player: { attributes: { RagunanStamps: 0, RagunanPhotos: 0 }, attributeSource: 'server+client-mirror' } }),
    });
    expect(judgeHudPromptProof(scenario, e)).toContain('attribute-outcome');
  });
  it('FAIL: atribut naik HUD diam', () => {
    const hud0 = snap().hud;
    const e = evidence({
      after: afterSnap({ hud: hud0 }),
      stability: afterSnap({ stepCount: 260, hud: hud0 }),
    });
    expect(judgeHudPromptProof(scenario, e)).toContain('hud-sync');
  });
  it('FAIL: prompt salah / dispatch ganda / SHA salah', () => {
    const wrong = evidence({
      after: afterSnap({ prompts: { ...afterSnap().prompts, lastDispatchedPromptId: 'p2' } }),
    });
    expect(judgeHudPromptProof(scenario, wrong)).toContain('prompt-identity');
    const twice = evidence({
      after: afterSnap({ prompts: { ...afterSnap().prompts, dispatches: 2 } }),
      stability: afterSnap({ stepCount: 260, prompts: { ...afterSnap().prompts, dispatches: 2 } }),
    });
    expect(judgeHudPromptProof(scenario, twice)).toContain('dispatch-delta');
    const sha = evidence({ baseline: snap({ bundleId: 'sha-main' }) });
    expect(judgeHudPromptProof(scenario, sha)).toContain('bundle-id');
  });
  it('FAIL: label ScreenGui lain / truncated / award sebelum input / reset', () => {
    const otherHud = {
      visibleTextsTruncated: false,
      visibleTexts: [{ id: 'x', screenGuiName: 'OtherHud', text: 'Cap Kandang  1/18' }],
    };
    const e1 = evidence({ after: afterSnap({ hud: otherHud }) });
    expect(judgeHudPromptProof(scenario, e1)).toContain('hud-counter-missing');
    const e2 = evidence({
      preInput: snap({ stepCount: 110, hud: { ...snap().hud, visibleTextsTruncated: true } }),
    });
    expect(judgeHudPromptProof(scenario, e2)).toContain('hud-truncated');
    const e3 = evidence({
      preInput: snap({ stepCount: 110, player: { attributes: { RagunanStamps: 1, RagunanPhotos: 0 }, attributeSource: 'server+client-mirror' } }),
    });
    expect(judgeHudPromptProof(scenario, e3)).toContain('award-before-input');
    const e4 = evidence({ after: afterSnap({ stepCount: 50 }) });
    expect(judgeHudPromptProof(scenario, e4)).toContain('continuity-step');
    const e5 = evidence({
      after: afterSnap({ scriptErrors: 1 }),
    });
    expect(judgeHudPromptProof(scenario, e5)).toContain('script-errors');
  });
  it('FAIL Dot PR59: sesi runtime beda / stability diulang / jendela pendek', () => {
    // Snapshot launch lain, bundle sama: bukan satu sesi.
    const otherSession = evidence({
      after: afterSnap({ runtimeId: 'runtime-2' }),
      stability: afterSnap({ stepCount: 260, runtimeId: 'runtime-2' }),
    });
    expect(judgeHudPromptProof(scenario, otherSession))
      .toContain('runtime-session');
    // Stability = sampel after yang sama persis.
    const repeated = evidence({ stability: afterSnap() });
    expect(judgeHudPromptProof(scenario, repeated))
      .toContain('continuity-step');
    expect(judgeHudPromptProof(scenario, repeated))
      .toContain('stability-window');
    // Lebih baru tapi di bawah jendela minimum 30 step.
    const shortWindow = evidence({
      stability: afterSnap({ stepCount: 220 }),
    });
    expect(judgeHudPromptProof(scenario, shortWindow))
      .toContain('stability-window');
    // Baseline tidak lebih lama dari pre-input.
    const flatBaseline = evidence({ preInput: snap() });
    expect(judgeHudPromptProof(scenario, flatBaseline))
      .toContain('continuity-step');
    // Override di bawah lantai 30 step ditolak (Dot PR59 loop2);
    // override lebih besar dihormati persis.
    expect(judgeHudPromptProof(
      { ...scenario, stabilityMinSteps: 1 }, evidence()))
      .toEqual(['scenario-or-evidence-invalid']);
    expect(judgeHudPromptProof(
      { ...scenario, stabilityMinSteps: 29 }, evidence()))
      .toEqual(['scenario-or-evidence-invalid']);
    expect(judgeHudPromptProof(
      { ...scenario, stabilityMinSteps: 60 }, evidence())).toEqual([]);
    expect(judgeHudPromptProof(
      { ...scenario, stabilityMinSteps: 61 }, evidence()))
      .toContain('stability-window');
  });
  it('FAIL Dot PR59: source/truncated hilang, bentuk invalid, identitas HUD baseline', () => {
    const noSource = evidence({
      after: afterSnap({
        player: { attributes: { RagunanStamps: 1, RagunanPhotos: 0 } },
      }),
    });
    expect(judgeHudPromptProof(scenario, noSource))
      .toContain('attribute-source');
    const clientOnly = evidence({
      stability: afterSnap({
        stepCount: 260,
        player: {
          attributes: { RagunanStamps: 1, RagunanPhotos: 0 },
          attributeSource: 'client',
        },
      }),
    });
    expect(judgeHudPromptProof(scenario, clientOnly))
      .toContain('attribute-source');
    const noFlag = evidence({
      preInput: snap({
        stepCount: 110,
        hud: { visibleTexts: snap().hud.visibleTexts },
      }),
    });
    expect(judgeHudPromptProof(scenario, noFlag))
      .toContain('hud-telemetry-incomplete');
    expect(judgeHudPromptProof({ ...scenario, denominator: 0 }, evidence()))
      .toEqual(['scenario-or-evidence-invalid']);
    expect(judgeHudPromptProof(scenario, { ...evidence(), after: null }))
      .toEqual(['snapshot-shape-invalid']);
    // Counter baseline elemen lain: kontinuitas identitas gagal
    // walau teks/nilai benar.
    const baseHud = {
      visibleTextsTruncated: false,
      visibleTexts: [{
        id: 'counter-2', screenGuiId: 'gui1',
        screenGuiName: 'RagunanPassportHud',
        instancePath: 'RagunanPassportHud.Panel.Counter',
        text: 'Cap Kandang  0/18',
      }],
    };
    const swapped = evidence({ baseline: snap({ hud: baseHud }) });
    expect(judgeHudPromptProof(scenario, swapped))
      .toContain('hud-counter-identity');
  });
});

describe('PromptOverlay.census + checkpoint judge (slice92)', () => {
  const entry = (over: Partial<PromptEntry>): PromptEntry => ({
    id: 'p1', name: 'StampPrompt', owner: 'server', parentId: 'post',
    position: [0, 3, 0], enabled: true, actionText: 'Cap',
    objectText: 'Pintu', holdDuration: 0, maxActivationDistance: 12,
    requiresLineOfSight: false, keyboardKeyCode: 'E',
    clickablePrompt: true, exclusivity: 'OnePerButton',
    uiOffset: [0, 0], ...over,
  });
  const cam = () => {
    const c = new THREE.PerspectiveCamera(70, 800 / 450, 0.1, 1000);
    c.position.set(0, 4, 14); c.lookAt(0, 3, 0); c.updateMatrixWorld();
    return c;
  };

  it('visible kosong tapi sensus membuktikan prompt jauh/disabled', () => {
    const overlay = new PromptOverlay(fakeDom(), { onTrigger: () => {} });
    overlay.update([
      entry({ id: 'far', position: [0, 3, -100] }),
      entry({ id: 'off', enabled: false, position: [0, 3, 4] }),
      entry({ id: 'nearer', position: [0, 3, -40], keyboardKeyCode: 'F' }),
    ], vec3(0, 3, 5), cam(), { width: 800, height: 450 }, [], 0);
    expect(overlay.visibleIds).toEqual([]);
    expect(overlay.census).toEqual({
      total: 3, enabled: 2, overlayEnabled: true,
      nearest: {
        id: 'nearer', instancePath: null, name: 'StampPrompt',
        keyboardKeyCode: 'F', distance: 45,
        maxActivationDistance: 12, holdDuration: 0,
        position: [0, 3, -40],
      },
    });
    // Salinan: mutasi hasil tidak mengubah sensus internal.
    overlay.census.nearest!.distance = 0;
    overlay.census.nearest!.position[0] = 999;
    expect(overlay.census.nearest!.distance).toBe(45);
    expect(overlay.census.nearest!.position).toEqual([0, 3, -40]);
  });

  it('tanpa prompt Enabled: nearest null; overlay mati tercatat', () => {
    const overlay = new PromptOverlay(fakeDom(), { onTrigger: () => {} });
    overlay.setVisible(false);
    overlay.update([entry({ enabled: false })], vec3(0, 3, 5),
      cam(), { width: 800, height: 450 }, [], 0);
    expect(overlay.census).toEqual({
      total: 1, enabled: 0, overlayEnabled: false, nearest: null,
    });
  });

  it('tie jarak: id terkecil menang deterministik', () => {
    const overlay = new PromptOverlay(fakeDom(), { onTrigger: () => {} });
    overlay.update([
      entry({ id: 'b', position: [3, 3, 5] }),
      entry({ id: 'a', position: [-3, 3, 5] }),
    ], vec3(0, 3, 5), cam(), { width: 800, height: 450 }, [], 0);
    expect(overlay.census.nearest!.id).toBe('a');
    expect(overlay.census.nearest!.distance).toBe(3);
  });
});

describe('checkpoint promptVerdict/keyEventFor', () => {
  const census = { total: 3, enabled: 2, overlayEnabled: true,
    nearest: { id: 'p1', distance: 45 } };
  it('verdict tiga keadaan, sensus hilang = failed', () => {
    expect(promptVerdict({ census, visibleCount: 1, afterVisibleCount: 1, targetId: 'p1', lastDispatchedPromptId: 'p1', dispatchesBefore: 0, dispatchesAfter: 1 })).toBe('triggered');
    expect(promptVerdict({ census, visibleCount: 1, afterVisibleCount: 1, targetId: 'p1', lastDispatchedPromptId: 'p1', dispatchesBefore: 1, dispatchesAfter: 1 })).toBe('failed');
    expect(promptVerdict({ census, visibleCount: 0, afterVisibleCount: 0, dispatchesBefore: 0, dispatchesAfter: 0 })).toBe('none-visible');
    expect(promptVerdict({ census: null, visibleCount: 0, afterVisibleCount: 0, dispatchesBefore: 0, dispatchesAfter: 0 })).toBe('failed');
    expect(promptVerdict({ census: { total: '3' }, visibleCount: 0, afterVisibleCount: 0, dispatchesBefore: 0, dispatchesAfter: 0 })).toBe('failed');
  });
  it('dispatch prompt lain / snapshot tak konsisten = failed', () => {
    // Counter naik tapi yang ter-dispatch prompt B, bukan target A.
    expect(promptVerdict({ census, visibleCount: 1, afterVisibleCount: 1, targetId: 'a', lastDispatchedPromptId: 'b', dispatchesBefore: 0, dispatchesAfter: 1 })).toBe('failed');
    expect(promptVerdict({ census, visibleCount: 1, afterVisibleCount: 1, targetId: 'a', lastDispatchedPromptId: null, dispatchesBefore: 0, dispatchesAfter: 1 })).toBe('failed');
    // Kosong sebelum, terlihat sesudah: bukan none-visible.
    expect(promptVerdict({ census, visibleCount: 0, afterVisibleCount: 1, dispatchesBefore: 0, dispatchesAfter: 0 })).toBe('failed');
    // Pernah terlihat lalu hilang: retry kosong bukan none-visible.
    expect(promptVerdict({ census, visibleCount: 0, afterVisibleCount: 0, sawVisible: true, dispatchesBefore: 0, dispatchesAfter: 0 })).toBe('failed');
    expect(promptVerdict({ census, visibleCount: 0, afterVisibleCount: 0, sawVisible: false, dispatchesBefore: 0, dispatchesAfter: 0 })).toBe('none-visible');
  });
  it('holdMsFor menghormati HoldDuration panjang', () => {
    expect(holdMsFor(0)).toBe(600);
    expect(holdMsFor(12)).toBe(12_600);
    expect(holdMsFor(undefined)).toBe(600);
    expect(holdMsFor(-1)).toBe(600);
  });
  it('slice105: hold pecahan dipertahankan; input non-finite/terkoersi pakai margin', () => {
    expect(holdMsFor(0.25)).toBe(850);
    for (const bad of [NaN, Infinity, -Infinity, '2']) {
      expect(holdMsFor(bad)).toBe(600);
    }
  });
  it('peta tombol CDP selaras keyCodeToCode', () => {
    expect(keyEventFor('E')).toEqual({ code: 'KeyE', key: 'e', vk: 69 });
    expect(keyEventFor('F')).toEqual({ code: 'KeyF', key: 'f', vk: 70 });
    expect(keyEventFor('Space')).toEqual({ code: 'Space', key: ' ', vk: 32 });
    expect(keyEventFor('One')).toEqual({ code: 'Digit1', key: '1', vk: 49 });
    expect(keyEventFor('F5')).toEqual({ code: 'F5', key: 'F5', vk: 116 });
    expect(keyEventFor('Unknown')).toEqual({ code: 'KeyE', key: 'e', vk: 69 });
    // Selaras penuh keyCodeToCode PromptOverlay (Dot R1 P2-1).
    expect(keyEventFor('Backspace')).toEqual({ code: 'Backspace', key: 'Backspace', vk: 8 });
    expect(keyEventFor('LeftControl')).toEqual({ code: 'ControlLeft', key: 'Control', vk: 17 });
    expect(keyEventFor('RightAlt')).toEqual({ code: 'AltRight', key: 'Alt', vk: 18 });
    expect(keyEventFor('Return')).toEqual({ code: 'Enter', key: 'Enter', vk: 13 });
    // Slice104 audit mutasi: batas F-key — F12 sah,
    // F13/F0 bukan KeyCode fungsi, jatuh fallback E.
    expect(keyEventFor('F12')).toEqual({ code: 'F12', key: 'F12', vk: 123 });
    expect(keyEventFor('F13')).toEqual({ code: 'KeyE', key: 'e', vk: 69 });
    expect(keyEventFor('F0')).toEqual({ code: 'KeyE', key: 'e', vk: 69 });
  });
  it('slice105: tombol khusus, alias angka, dan batas bawah F-key', () => {
    const specials = [
      ['Escape', 'Escape', 'Escape', 27],
      ['LeftShift', 'ShiftLeft', 'Shift', 16],
      ['RightShift', 'ShiftRight', 'Shift', 16],
      ['RightControl', 'ControlRight', 'Control', 17],
      ['LeftAlt', 'AltLeft', 'Alt', 18],
      ['Tab', 'Tab', 'Tab', 9],
      ['F1', 'F1', 'F1', 112],
    ] as const;
    for (const [name, code, key, vk] of specials) {
      expect(keyEventFor(name)).toEqual({ code, key, vk });
    }
    ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']
      .forEach((word, digit) => {
        const expected = { code: `Digit${digit}`, key: String(digit), vk: 48 + digit };
        expect(keyEventFor(word)).toEqual(expected);
        expect(keyEventFor(String(digit))).toEqual(expected);
      });
    for (const invalid of ['10', 'KeyW']) {
      expect(keyEventFor(invalid)).toEqual({ code: 'KeyE', key: 'e', vk: 69 });
    }
  });
});
