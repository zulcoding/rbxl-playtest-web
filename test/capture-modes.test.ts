import { describe, expect, it } from 'vitest';
import {
  captureLayers, captureSubtree, mergeCaptureOptions, parseCaptureOptions,
  resolveCaptureTarget,
} from '../src/character/captureModes';
import { parseCapture, parseFreeCam } from '../src/character/freecam';

function layers(query: string) {
  const params = new URLSearchParams(query);
  return captureLayers(parseCaptureOptions(params), parseCapture(params));
}

describe('Capture layers (ADR-0033)', () => {
  it('tanpa mode: tidak mengubah gameplay atau kontrak frozen lama', () => {
    expect(layers('')).toEqual({ mode: null, hud: true, prompts: true, avatar: true, billboards: 'on', post: true, fog: 'on', aerial: false, labelOverlay: false });
    expect(layers('capture=1')).toEqual({ mode: null, hud: true, prompts: false, avatar: true, billboards: 'on', post: true, fog: 'on', aerial: false, labelOverlay: false });
  });

  it('preset dan override eksplisit tidak bergantung urutan query/freecam', () => {
    const cam = 'capture=1&freecam=1&cam=3,8,5&look=0,1,0';
    expect(parseFreeCam(new URLSearchParams(cam)).spec?.position).toEqual([3, 8, 5]);
    expect(layers(`${cam}&mode=clean-geometry`)).toEqual({
      mode: 'clean-geometry', hud: false, prompts: false, avatar: false, billboards: 'off', post: true, fog: 'on', aerial: false, labelOverlay: false,
    });
    expect(layers('mode=clean-labels')).toEqual({
      mode: 'clean-labels', hud: false, prompts: false, avatar: false, billboards: 'on', post: true, fog: 'on', aerial: false, labelOverlay: false,
    });
    expect(layers('capture=1&mode=gameplay-hud')).toEqual({
      mode: 'gameplay-hud', hud: true, prompts: true, avatar: true, billboards: 'on', post: true, fog: 'on', aerial: false, labelOverlay: false,
    });
    expect(layers('hud=1&avatar=1&mode=clean-geometry&prompts=1&billboards=on')).toEqual({
      mode: 'clean-geometry', hud: true, prompts: true, avatar: true, billboards: 'on', post: true, fog: 'on', aerial: false, labelOverlay: false,
    });
    expect(layers('prompts=0&avatar=0&hud=0&mode=gameplay-hud&billboards=off')).toEqual({
      mode: 'gameplay-hud', hud: false, prompts: false, avatar: false, billboards: 'off', post: true, fog: 'on', aerial: false, labelOverlay: false,
    });
    expect(layers('billboards=target&targetPath=AnjunganBali').billboards).toBe('target');
  });

  it.each(['mode=clean', 'hud=', 'prompts=true', 'avatar=2', 'billboards=0',
    'targetPath=%20', 'avatar=0&avatar=1'])('menolak %s', (query) => {
    expect(() => layers(query)).toThrow(/capture:/);
  });

  it('target wajib valid, parentId aktual dan bukan prefix', () => {
    const instances = [
      { id: 'bali', name: 'Bali', className: 'Folder', parentId: null },
      { id: 'part', name: 'Pad', className: 'Part', parentId: 'bali' },
      { id: 'bb', name: 'BB', className: 'BillboardGui', parentId: 'part' },
      { id: 'bali-2', name: 'Other', className: 'Folder', parentId: null },
    ];
    expect(captureSubtree(instances, 'Bali').ids).toEqual(new Set(['bali', 'part', 'bb']));
    expect(() => captureSubtree(instances)).toThrow(/targetPath/);
    expect(() => captureSubtree(instances, 'missing')).toThrow(/targetPath/);
  });

  it('identity: ID persis menang atas nama, nama duplikat ambigu', () => {
    const instances = [
      { id: 'Bali', name: 'Exact', className: 'Folder', parentId: null },
      { id: 'other', name: 'Bali', className: 'Folder', parentId: null },
      { id: 'dup-1', name: 'Dup', className: 'Folder', parentId: null },
      { id: 'dup-2', name: 'Dup', className: 'Folder', parentId: null },
    ];
    expect(resolveCaptureTarget(instances, 'Bali').id).toBe('Bali');
    expect(() => resolveCaptureTarget(instances, 'Dup')).toThrow(/ambigu.*dup-1.*dup-2/);
  });

  it('target di dalam BillboardGui membawa root GUI ancestor', () => {
    const instances = [
      { id: 'part', name: 'Pad', className: 'Part', parentId: null },
      { id: 'bb', name: 'BB', className: 'BillboardGui', parentId: 'part' },
      { id: 'txt', name: 'Txt', className: 'TextLabel', parentId: 'bb' },
    ];
    const target = captureSubtree(instances, 'txt');
    expect(target.ids).toEqual(new Set(['txt']));
    expect(target.guiAncestorIds).toEqual(new Set(['bb']));
  });

  it('merge shot undefined tidak menghapus opsi URL', () => {
    expect(mergeCaptureOptions(
      { mode: 'clean-labels', billboards: 'target', targetPath: 'bali' },
      { billboards: undefined, targetPath: undefined, hud: true },
    )).toEqual({
      mode: 'clean-labels', billboards: 'target', targetPath: 'bali', hud: true,
    });
  });
});
