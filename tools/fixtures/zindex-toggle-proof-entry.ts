/**
 * Entry bukti browser slice55 r2 (Dot PR127 R1 P2):
 * toggle ZIndexBehavior Sibling<->Global saat mengetik di
 * TextBox bersarang dengan ClearTextOnFocus. Pindah DOM
 * (appendChild) mem-blur editor di Chromium; fokus logis,
 * draft, dan seleksi harus bertahan tanpa FocusLost/
 * Focused sintetis (draft tidak ter-clear ulang).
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

const snapshot = (behavior: string): GuiSnapshot => ({
  screen: [node('gui', 'ScreenGui', 'Gui', {
    Enabled: true, ZIndexBehavior: enumV(behavior),
  }, [
    node('plain', 'Frame', 'Plain', {
      Visible: true, BorderSizePixel: 0, ZIndex: 1,
      Position: udim2(0, 10, 0, 10), Size: udim2(0, 300, 0, 100),
    }, [
      node('box', 'TextBox', 'Box', {
        Visible: true, BorderSizePixel: 0, ZIndex: 1,
        Position: udim2(0, 5, 0, 5), Size: udim2(0, 240, 0, 44),
        Text: 'awal', TextSize: 18,
        ClearTextOnFocus: true, TextEditable: true,
        MultiLine: false, CursorPosition: -1, SelectionStart: -1,
        FocusSeq: 0, FocusAction: '',
      }),
    ]),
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
  onButtonClick: () => {},
  onTextBox: (...args: unknown[]) => { events.push(args); },
});
hud.update(snapshot('Sibling'), { width: 800, height: 600 });
const editor = hud.textEditorFor('box') as HTMLInputElement;
const wrapper = hud.elementFor('box');
if (!editor || !wrapper) throw new Error('editor/wrapper tidak ada');
const measure = () => ({
  wrapperParent: wrapper.parentElement?.dataset.instanceId ?? null,
  value: editor.value,
  selectionStart: editor.selectionStart,
  selectionEnd: editor.selectionEnd,
  selectionDirection: editor.selectionDirection,
  activeIsEditor: document.activeElement === editor,
  events: events.map((e) => [e[1], e[2]]),
});
editor.focus();
const afterFocus = measure();
editor.value = 'draft!';
editor.setSelectionRange(1, 4, 'backward');
editor.dispatchEvent(new Event('input', { bubbles: true }));
const typing = measure();
hud.update(snapshot('Global'), { width: 800, height: 600 });
const toGlobal = measure();
hud.update(snapshot('Sibling'), { width: 800, height: 600 });
const toSibling = measure();
editor.blur();
const afterRealBlur = measure();

const pre = document.createElement('pre');
pre.id = 'result';
pre.textContent = JSON.stringify({
  afterFocus, typing, toGlobal, toSibling, afterRealBlur,
});
document.body.appendChild(pre);
