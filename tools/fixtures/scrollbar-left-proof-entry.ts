/**
 * Entry bukti browser slice53 r2 (Dot PR125 R1 P2):
 * VerticalScrollBarPosition Left memakai direction rtl;
 * CanvasPosition authored X dan scroll pengguna harus
 * konversi asal-kanan DOM, bukan scrollLeft mentah.
 * Frame 200x100, kanvas 600x300, anak authored x250.
 * R2 (Dot PR127 R1 P2): anak plain Frame berisi label
 * bersarang x0; di bawah ZIndexBehavior Global (default)
 * label ter-hoist ke ScrollingFrame yang sama dan harus
 * ikut geseran -shift sekali, sejajar parent-nya.
 */
import { DomHud } from '../../src/gui/DomHud';
import type { GuiNode, GuiSnapshot } from '../../src/luau/DataModel';

const udim2 = (xs: number, xo: number, ys: number, yo: number) => ({
  __t: 'UDim2', v: [xs, xo, ys, yo],
});
const vec2 = (x: number, y: number) => ({ __t: 'Vector2', v: [x, y] });
const enumV = (name: string) => ({ __enum: name });
const node = (
  id: string, className: string, name: string,
  props: GuiNode['props'] = {}, children: GuiNode[] = [],
): GuiNode => ({ id, className, name, props, children });

const snapshot = (posX: number, canvasW = 600): GuiSnapshot => ({
  screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
    node('leftxy', 'ScrollingFrame', 'leftxy', {
      Visible: true, BorderSizePixel: 0, ScrollingEnabled: true,
      Position: udim2(0, 0, 0, 0), Size: udim2(0, 200, 0, 100),
      CanvasSize: udim2(0, canvasW, 0, 300),
      CanvasPosition: vec2(posX, 20),
      ScrollBarThickness: 10,
      VerticalScrollBarPosition: enumV('Left'),
    }, [
      node('kid', 'Frame', 'kid', {
        Visible: true, BorderSizePixel: 0,
        Position: udim2(0, 250, 0, 0), Size: udim2(0, 50, 0, 50),
      }, [
        node('kidlabel', 'TextLabel', 'kidlabel', {
          Visible: true, BorderSizePixel: 0, Text: 'x',
          Position: udim2(0, 0, 0, 0), Size: udim2(0, 50, 0, 20),
        }),
      ]),
    ]),
  ])],
  world: [],
});

const container = document.createElement('div');
Object.assign(container.style, {
  position: 'relative', width: '800px', height: '600px',
});
document.body.appendChild(container);
const reports: Array<[string, number, number]> = [];
const hud = new DomHud(container, {
  onButtonClick: () => {},
  onScroll: (id, x, y) => { reports.push([id, x, y]); },
});
const measure = () => {
  const frame = hud.elementFor('leftxy');
  const kid = hud.elementFor('kid');
  const label = hud.elementFor('kidlabel');
  if (!frame || !kid || !label) {
    throw new Error('frame/kid/label tidak ada');
  }
  return {
    scrollLeft: frame.scrollLeft,
    scrollTop: frame.scrollTop,
    clientWidth: frame.clientWidth,
    shift: frame.dataset.scrollShiftX,
    kidRelLeft: kid.getBoundingClientRect().left
      - frame.getBoundingClientRect().left,
    kidStyleLeft: kid.style.left,
    labelRelLeft: label.getBoundingClientRect().left
      - frame.getBoundingClientRect().left,
    labelStyleLeft: label.style.left,
    labelParent: label.parentElement?.dataset.instanceId ?? null,
  };
};
hud.update(snapshot(150), { width: 800, height: 600 });
const authored150 = measure();
const frame = hud.elementFor('leftxy');
if (!frame) throw new Error('frame tidak ada');
// Scroll pengguna: scrollLeft DOM -100 = authored 300.
frame.scrollLeft = -100;
frame.dispatchEvent(new Event('scroll'));
const userReports = [...reports];
hud.update(snapshot(0), { width: 800, height: 600 });
const authored0 = measure();
// Extent tumbuh 600 -> 800 saat authored X0 (Dot PR125
// R2): geometry baru harus terpasang sebelum restore
// scrollLeft, kalau tidak Chromium meng-clamp restore
// -600 ke extent lama -400 dan authored tampil 200.
// Echo scroll programatiknya juga harus ditekan.
hud.update(snapshot(0, 800), { width: 800, height: 600 });
const growthX0 = measure();
frame.dispatchEvent(new Event('scroll'));
const growthReports = [...reports];

const pre = document.createElement('pre');
pre.id = 'result';
pre.textContent = JSON.stringify({
  authored150, userReports, authored0, growthX0,
  growthReports,
});
document.body.appendChild(pre);
