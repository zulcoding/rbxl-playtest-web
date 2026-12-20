/**
 * Entry bukti integrasi slice58 (P3 Dot PR129 R2): wiring
 * aplikasi nyata createGuiPointerWiring (dipakai main.ts)
 * menghubungkan DomHud dan listener pointer host di
 * elemen view yang sama. Fixture hanya mencatat batas
 * host-nya: fase GUI yang diteruskan ke Luau
 * (fireGuiPointer) dan payload UIS host (fireUserInput,
 * processed=false), supaya proof bisa menegaskan terminal
 * host dan terminal GUI masing-masing tepat sekali lewat
 * chord mouse asli CDP — bukan salinan pola main.ts.
 */
import { DomHud } from '../../src/gui/DomHud';
import { createGuiPointerWiring } from
  '../../src/input/guiPointerWiring';
import type { GuiNode, GuiSnapshot } from '../../src/luau/DataModel';

const udim2 = (xs: number, xo: number, ys: number, yo: number) => ({
  __t: 'UDim2', v: [xs, xo, ys, yo],
});
const node = (
  id: string, className: string, name: string,
  props: GuiNode['props'] = {}, children: GuiNode[] = [],
): GuiNode => ({ id, className, name, props, children });

const snapshot: GuiSnapshot = {
  screen: [node('gui', 'ScreenGui', 'Gui', { Enabled: true }, [
    node('btn', 'TextButton', 'Btn', {
      Visible: true, BorderSizePixel: 0, ZIndex: 1,
      Position: udim2(0, 10, 0, 10), Size: udim2(0, 200, 0, 100),
      Text: 'Btn', TextSize: 18,
    }),
  ])],
  world: [],
};

// Elemen view = induk overlay DomHud, sama main.ts:
// listener host di view menerima bubble yang tidak
// ditelan GUI.
const view = document.createElement('div');
Object.assign(view.style, {
  position: 'relative', width: '800px', height: '600px',
});
document.body.appendChild(view);
view.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});

const gui: unknown[][] = [];
const host: unknown[][] = [];
const wiring = createGuiPointerWiring({
  dispatchAllowed: true,
  fireGuiPointer: (id, phase, type) => {
    gui.push([id, phase, type]);
  },
  fireUserInput: async (payload) => {
    host.push([payload.phase, payload.type,
      payload.processed ?? false]);
    return { sunk: false, gameProcessed: false };
  },
});
const hud = new DomHud(view, {
  onButtonClick: (id) => { gui.push([id, 'buttonClick']); },
  onGuiPointer: wiring.onGuiPointer,
});
wiring.attachHostPointer(view);
hud.update(snapshot, { width: 800, height: 600 });

const measure = () => ({
  gui: gui.map((e) => [...e]),
  host: host.map((e) => [...e]),
});
(globalThis as { __proof?: unknown }).__proof = { measure };
