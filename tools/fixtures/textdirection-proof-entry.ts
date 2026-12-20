/**
 * Entry bukti browser slice45 TextDirection (Dot PR113 R1 P2):
 * RichText span harus satu paragraf inline supaya bidi browser
 * mengurutkan run, bukan flex item terpisah yang dibalik rtl.
 * Mengukur rect span nyata lalu menulis JSON ke <pre id=result>
 * untuk dibaca tools/textdirection-proof.mjs via dump-dom.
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

const label = (
  id: string, top: number, text: string,
  direction: string, align = 'Left',
): GuiNode => node(id, 'TextLabel', id, {
  Position: udim2(0, 10, 0, top),
  Size: udim2(0, 300, 0, 40), Visible: true,
  BackgroundTransparency: 1, BorderSizePixel: 0,
  Text: text, RichText: true, TextSize: 20,
  TextXAlignment: enumV(align),
  TextYAlignment: enumV('Center'),
  TextDirection: enumV(direction),
});

const snapshot: GuiSnapshot = {
  screen: [node('gui', 'ScreenGui', 'Hud', { Enabled: true }, [
    // Latin murni di paragraf RTL: satu run LTR, urutan A lalu B.
    label('latinRtl', 10, '<b>AA</b><i>BB</i>', 'RightToLeft'),
    // Campuran: run Ibrani (RTL) lalu Latin; basis RTL menaruh
    // run pertama di kanan, Latin sesudahnya di kiri run itu.
    label('mixedRtl', 60, '<b>\u05d0\u05d0</b> <i>BB</i>',
      'RightToLeft'),
    // Auto + Ibrani dulu: basis RTL dari karakter kuat pertama.
    label('mixedAuto', 110, '<b>\u05d0\u05d0</b> <i>BB</i>', 'Auto'),
    // Alignment fisik: RTL + Right = paragraf menempel kanan.
    label('latinRtlRight', 160, '<b>AA</b><i>BB</i>',
      'RightToLeft', 'Right'),
  ])],
  world: [],
};

const container = document.createElement('div');
Object.assign(container.style, {
  position: 'relative', width: '800px', height: '600px',
});
document.body.appendChild(container);
const hud = new DomHud(container, { onButtonClick: () => {} });
hud.update(snapshot, { width: 800, height: 600 });

const measure = (id: string) => {
  const el = hud.elementFor(id);
  if (!el) throw new Error(`label ${id} tidak ada`);
  const spans = [...el.querySelectorAll('span')]
    .filter((s) => s.children.length === 0)
    .map((s) => {
      const r = s.getBoundingClientRect();
      return { text: s.textContent, left: r.left, right: r.right };
    });
  const box = el.getBoundingClientRect();
  return { boxLeft: box.left, boxRight: box.right, spans };
};

const pre = document.createElement('pre');
pre.id = 'result';
pre.textContent = JSON.stringify({
  latinRtl: measure('latinRtl'),
  mixedRtl: measure('mixedRtl'),
  mixedAuto: measure('mixedAuto'),
  latinRtlRight: measure('latinRtlRight'),
});
document.body.appendChild(pre);
