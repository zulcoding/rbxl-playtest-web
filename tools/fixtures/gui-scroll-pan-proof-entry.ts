/**
 * Entry bukti browser slice56 r5 (Dot PR128 R4 P2): swipe
 * yang dimulai di atas tombol baris dalam ScrollingFrame
 * harus menggeser CanvasPosition native dan tidak
 * mengaktifkan tombol; tap tetap Activated sekali.
 * Input sentuh asli disuntik proof lewat CDP.
 */
import { DomHud } from '../../src/gui/DomHud';
import type { GuiNode, GuiSnapshot } from '../../src/luau/DataModel';

const udim2 = (xs: number, xo: number, ys: number, yo: number) => ({
  __t: 'UDim2', v: [xs, xo, ys, yo],
});
const enumV = (name: string) => ({ __enum: name });
const node = (
  id: string, className: string, name: string,
  props: GuiNode['props'] = {}, children: GuiNode[] = [],
): GuiNode => ({ id, className, name, props, children });

const snapshot: GuiSnapshot = {
  screen: [node('gui', 'ScreenGui', 'Gui', { Enabled: true }, [
    node('scroll', 'ScrollingFrame', 'Scroll', {
      Visible: true, BorderSizePixel: 0, ZIndex: 1,
      Position: udim2(0, 10, 0, 10), Size: udim2(0, 220, 0, 220),
      CanvasSize: udim2(0, 0, 3, 0),
      AutomaticCanvasSize: enumV('None'),
      ScrollingEnabled: true, ScrollingDirection: enumV('Y'),
      ScrollBarThickness: 12,
    }, [
      node('row', 'TextButton', 'Row', {
        Visible: true, BorderSizePixel: 0, ZIndex: 1,
        Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 200),
        Text: 'Row', TextSize: 18,
      }),
      node('below', 'Frame', 'Below', {
        Visible: true, BorderSizePixel: 0, ZIndex: 1,
        Position: udim2(0, 0, 0, 210), Size: udim2(0, 200, 0, 200),
      }),
    ]),
  ])],
  world: [],
};

const container = document.createElement('div');
Object.assign(container.style, {
  position: 'relative', width: '800px', height: '600px',
});
document.body.appendChild(container);
const events: unknown[][] = [];
const scrolls: unknown[][] = [];
const hud = new DomHud(container, {
  onButtonClick: (id) => { events.push([id, 'buttonClick']); },
  onGuiPointer: (id, phase, _t, _x, _y, pid) => {
    events.push([id, phase, pid]);
  },
  onScroll: (id, x, y) => { scrolls.push([id, x, y]); },
});
hud.update(snapshot, { width: 800, height: 600 });

const measure = () => ({
  events: events.map((e) => [...e]),
  scrolls: scrolls.map((e) => [...e]),
  scrollTop: hud.elementFor('scroll')?.scrollTop ?? null,
  rowTouchAction: hud.elementFor('row')?.style.touchAction,
  hitAtRow: document.elementFromPoint(100, 100)
    ?.dataset.instanceId ?? null,
});
(globalThis as { __proof?: unknown }).__proof = { measure };
