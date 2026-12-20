/**
 * Entry bukti browser slice56 r4 (Dot PR128 R3 P2): Frame
 * Active di atas tombol menerima pointer A, callback
 * InputBegan mematikannya; area hit tidak boleh meluas
 * selama drag A (pointer B harus mengenai tombol di
 * baliknya), sedangkan move/terminal A tetap sampai lewat
 * pointer capture walau pointer-events Frame jadi none.
 * Input sentuh asli dua ID disuntik proof lewat CDP.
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

const snapshot = (active: boolean): GuiSnapshot => ({
  screen: [node('gui', 'ScreenGui', 'Gui', { Enabled: true }, [
    node('btn', 'TextButton', 'Btn', {
      Visible: true, BorderSizePixel: 0, ZIndex: 1,
      Position: udim2(0, 10, 0, 10), Size: udim2(0, 200, 0, 100),
      Text: 'Btn', TextSize: 18,
    }),
    node('drag', 'Frame', 'Drag', {
      Visible: true, BorderSizePixel: 0, ZIndex: 2,
      Active: active,
      Position: udim2(0, 10, 0, 10), Size: udim2(0, 200, 0, 100),
    }),
  ])],
  world: [],
});

const container = document.createElement('div');
Object.assign(container.style, {
  position: 'relative', width: '800px', height: '600px',
});
document.body.appendChild(container);
const events: unknown[][] = [];
const hud = new DomHud(container, {
  onButtonClick: (id) => { events.push([id, 'buttonClick']); },
  onGuiPointer: (id, phase, _t, _x, _y, pid, dx, dy) => {
    events.push([id, phase, pid, dx ?? 0, dy ?? 0]);
    // Callback InputBegan mematikan Active di tengah drag.
    if (id === 'drag' && phase === 'down') {
      hud.update(snapshot(false), { width: 800, height: 600 });
    }
  },
});
hud.update(snapshot(true), { width: 800, height: 600 });

const measure = () => ({
  events: events.map((e) => [...e]),
  dragPointerEvents: hud.elementFor('drag')?.style.pointerEvents,
  hitAtButton: document.elementFromPoint(80, 50)
    ?.dataset.instanceId ?? null,
});
(globalThis as { __proof?: unknown }).__proof = { measure };
