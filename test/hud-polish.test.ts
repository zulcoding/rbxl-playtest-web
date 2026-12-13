import { describe, expect, it } from 'vitest';
import {
  clampBoxToViewport,
  rectsOverlap,
  resolveLabelLayout,
} from '../src/gui/layoutLabels';
import { isDebugToggleKey, parseDebugParam } from '../src/gui/debugToggle';

/**
 * V7 HUD polish (issue #19): anti-overlap + edge clamp billboard/
 * prompt, obstacle HUD layar, debug toggle. Geometri murni —
 * screenshot desktop/mobile membuktikan render-nya.
 */

const desktop = { width: 1280, height: 720 };
const mobile = { width: 390, height: 844 };

describe('V7 label layout', () => {
  it('clamp semua tepi viewport dengan margin', () => {
    const box = { left: -500, top: -500, width: 200, height: 50 };
    expect(clampBoxToViewport(box, desktop)).toMatchObject({
      left: 8, top: 8,
    });
    const far = { left: 5000, top: 5000, width: 200, height: 50 };
    expect(clampBoxToViewport(far, desktop)).toMatchObject({
      left: 1280 - 8 - 200, top: 720 - 8 - 50,
    });
    // Label lebih lebar dari viewport mobile tetap mulai di margin.
    const wide = { left: 100, top: 100, width: 500, height: 50 };
    expect(clampBoxToViewport(wide, mobile).left).toBe(8);
  });

  it('dua billboard di titik sama dipisah, tidak overlap', () => {
    const placed = resolveLabelLayout([
      { id: 'a', left: 500, top: 300, width: 180, height: 44 },
      { id: 'b', left: 500, top: 300, width: 180, height: 44 },
      { id: 'c', left: 510, top: 310, width: 180, height: 44 },
    ], desktop);
    expect(placed).toHaveLength(3);
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(rectsOverlap(placed[i]!, placed[j]!)).toBe(false);
      }
      const p = placed[i]!;
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.top).toBeGreaterThanOrEqual(8);
      expect(p.left + p.width).toBeLessThanOrEqual(desktop.width - 8);
      expect(p.top + p.height).toBeLessThanOrEqual(desktop.height - 8);
    }
  });

  it('prompt prioritas menang, billboard menghindar + obstacle HUD', () => {
    const hudObstacle = { left: 16, top: 16, width: 220, height: 44 };
    const placed = resolveLabelLayout([
      // Billboard ingin di posisi prompt + di atas HUD layar.
      { id: 'billboard', left: 600, top: 400, width: 180, height: 44, priority: 20 },
      { id: 'prompt', left: 600, top: 400, width: 160, height: 72, priority: 0 },
      { id: 'over-hud', left: 16, top: 16, width: 180, height: 44, priority: 20 },
    ], desktop, [hudObstacle]);
    const prompt = placed.find((p) => p.id === 'prompt')!;
    const billboard = placed.find((p) => p.id === 'billboard')!;
    const overHud = placed.find((p) => p.id === 'over-hud')!;
    expect(prompt.moved).toBe(false);
    expect(rectsOverlap(prompt, billboard)).toBe(false);
    expect(rectsOverlap(overHud, hudObstacle)).toBe(false);
  });

  it('mobile: label di tepi kanan/bawah ter-clamp utuh', () => {
    const placed = resolveLabelLayout([
      { id: 'edge', left: 380, top: 830, width: 180, height: 44 },
    ], mobile);
    const p = placed[0]!;
    expect(p.left + p.width).toBeLessThanOrEqual(mobile.width - 8);
    expect(p.top + p.height).toBeLessThanOrEqual(mobile.height - 8);
    expect(p.moved).toBe(true);
  });

  it('deterministik: input sama urutan beda hasil sama per id', () => {
    const labels = [
      { id: 'b', left: 100, top: 100, width: 100, height: 40 },
      { id: 'a', left: 100, top: 100, width: 100, height: 40 },
    ];
    const first = resolveLabelLayout(labels, desktop);
    const second = resolveLabelLayout([...labels].reverse(), desktop);
    const byId = (rows: typeof first) =>
      Object.fromEntries(rows.map((r) => [r.id, [r.left, r.top]]));
    expect(byId(first)).toEqual(byId(second));
  });

  it('banyak label tetap di dalam viewport', () => {
    const labels = Array.from({ length: 30 }, (_, i) => ({
      id: `l${i}`, left: 600, top: 300, width: 160, height: 40,
    }));
    for (const p of resolveLabelLayout(labels, desktop)) {
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.top).toBeGreaterThanOrEqual(8);
      expect(p.left + p.width).toBeLessThanOrEqual(desktop.width - 8);
      expect(p.top + p.height).toBeLessThanOrEqual(desktop.height - 8);
    }
  });
});

describe('V7 debug toggle', () => {
  it('default on, ?debug=0/off mulai off', () => {
    expect(parseDebugParam('')).toBe(true);
    expect(parseDebugParam('?bundle=x')).toBe(true);
    expect(parseDebugParam('?debug=1')).toBe(true);
    expect(parseDebugParam('?debug=0')).toBe(false);
    expect(parseDebugParam('?debug=off')).toBe(false);
    expect(parseDebugParam('?debug=false')).toBe(false);
  });

  it('F3/backquote toggle, tombol lain tidak', () => {
    expect(isDebugToggleKey('F3')).toBe(true);
    expect(isDebugToggleKey('Backquote')).toBe(true);
    expect(isDebugToggleKey('KeyE')).toBe(false);
    expect(isDebugToggleKey('Space')).toBe(false);
  });
});
