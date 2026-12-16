import { describe, expect, it } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import { PlaytestContexts, type GuiNode } from '../src/luau/DataModel';
import bundle from './fixtures/gate71-desa-bundle.json';

function find(nodes: GuiNode[], name: string): GuiNode | undefined {
  for (const n of nodes) {
    if (n.name === name) return n;
    const inner = find(n.children, name);
    if (inner) return inner;
  }
  return undefined;
}

describe('Gate71 Desa Tugas pill di RoPlay', () => {
  it('default minimized, klik pill expand, Kecilkan minimize lagi', async () => {
    const out: string[] = [];
    const ctx = await PlaytestContexts.create(bundle as unknown as PlaytestBundle, { onOutput: (e) => out.push(e.level + ' ' + e.message) });
    try {
      await ctx.runBundleScripts();
      for (let i = 0; i < 90; i++) await ctx.step(1 / 60);
      let snap = await ctx.client.guiSnapshot();
      const root = find(snap.screen, 'Root')!;
      const pill = find(snap.screen, 'DH_G71_Pill')!;
      expect(out.filter((l) => l.startsWith('error'))).toEqual([]);
      expect(root.props.Visible).toBe(true);
      expect(pill.props.Visible).toBe(true);
      expect(String(pill.props.Text)).toContain('Tugas >');
      expect(find(snap.screen, 'DH_G71_Kecilkan')!.props.Visible).toBe(false);
      expect(find(snap.screen, 'HudCard')!.props.BackgroundTransparency).toBe(1);
      await ctx.client.fireGuiClick(pill.id);
      for (let i = 0; i < 30; i++) await ctx.step(1 / 60);
      snap = await ctx.client.guiSnapshot();
      expect(find(snap.screen, 'DH_G71_Pill')!.props.Visible).toBe(false);
      const min = find(snap.screen, 'DH_G71_Kecilkan')!;
      expect(min.props.Visible).toBe(true);
      expect(find(snap.screen, 'HudCard')!.props.BackgroundTransparency).not.toBe(1);
      await new Promise((r) => setTimeout(r, 300));
      await ctx.client.fireGuiClick(min.id);
      for (let i = 0; i < 30; i++) await ctx.step(1 / 60);
      snap = await ctx.client.guiSnapshot();
      expect(find(snap.screen, 'DH_G71_Pill')!.props.Visible).toBe(true);
      expect(find(snap.screen, 'DH_G71_Kecilkan')!.props.Visible).toBe(false);
      expect(find(snap.screen, 'HudCard')!.props.BackgroundTransparency).toBe(1);
      expect(out.filter((l) => l.startsWith('error'))).toEqual([]);
      expect(ctx.telemetry().filter((e) => e.tier === 3)).toEqual([]);
    } finally {
      ctx.destroy();
    }
  });
});
