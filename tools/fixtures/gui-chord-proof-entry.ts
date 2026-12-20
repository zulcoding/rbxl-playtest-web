/**
 * Entry bukti browser Dot PR129 R1: chord mouse asli.
 * Browser hanya mengirim pointerdown saat mask buttons
 * 0->nonnol dan pointerup saat kembali ke nol; tombol
 * kedua terlihat sebagai edge mask pada pointermove.
 * Fixture mencatat event GUI DomHud + event pointer mentah
 * window supaya urutan browser sungguhan terlihat.
 * Input mouse asli disuntik proof lewat CDP.
 */
import { DomHud } from '../../src/gui/DomHud';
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

const container = document.createElement('div');
Object.assign(container.style, {
  position: 'relative', width: '800px', height: '600px',
});
document.body.appendChild(container);
container.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});
const events: unknown[][] = [];
const raw: unknown[][] = [];
for (const type of ['pointerdown', 'pointerup', 'pointermove',
  'pointercancel']) {
  window.addEventListener(type, (event) => {
    raw.push([type, event.button, event.buttons,
      (event.target as HTMLElement)?.dataset?.instanceId
        ?? null]);
  }, true);
}
const hud = new DomHud(container, {
  onButtonClick: (id) => { events.push([id, 'buttonClick']); },
  onGuiPointer: (id, phase, type) => {
    events.push([id, phase, type]);
  },
});
hud.update(snapshot, { width: 800, height: 600 });

const measure = () => ({
  events: events.map((e) => [...e]),
  raw: raw.map((e) => [...e]),
});
(globalThis as { __proof?: unknown }).__proof = { measure };
