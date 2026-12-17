import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BundleInstance, PlaytestBundle } from '../src/bundle/validateBundle';
import { validateBundleSemantics } from '../src/bundle/validateBundle';
import { CharacterController } from '../src/character/controller';
import { PlaytestContexts, type DirtyEntry } from '../src/luau/DataModel';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  applyDirtyToScene, buildScene, disposeScene, type BuildOptions,
} from '../src/render/scene';
import {
  rolloffGain, stereoPan, type LocalSounds, type SoundContextLike,
  type SoundSourceLike,
} from '../src/audio/sound';
import { StudioEditModel } from '../src/studio/editModel';
import { exportBundle } from '../tools/save-back/saveBack.mjs';
import soundFixture from './fixtures/sound-local-bundle.json';

type XYZ = [number, number, number];
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const WS = 'ws';
const node = (id: string, className: string, parentId: string | null,
  properties?: BundleInstance['properties']): BundleInstance => ({
  id, name: id, className, parentId, ...(properties ? { properties } : {}),
});
const v3 = (value: XYZ) => ({ $type: 'Vector3', value });
const en = (enumName: string, name: string) => ({ $type: 'Enum', value: { enum: enumName, name } });
const ref = (value: string | null) => ({ $type: 'Ref', value });
const partProps = (position: XYZ, extra: Record<string, unknown> = {}) => ({
  CFrame: { $type: 'CFrame', value: { position, rotation: IDENTITY } },
  Size: v3([3, 3, 3]), Color: { $type: 'Color3', value: [1, 0.5, 0] }, ...extra,
});
const bundle = (...instances: BundleInstance[]): PlaytestBundle => ({
  schemaVersion: 1,
  meta: { gameName: 'Sound', exportedAt: '', exporterVersion: 'test', sourceRbxl: 'test' },
  instances: [node('game', 'DataModel', null), node(WS, 'Workspace', 'game'),
    node('storage', 'ServerStorage', 'game'),
    node('sound-service', 'SoundService', 'game'), ...instances],
  scripts: [],
  assets: [{ assetId: 'rbxassetid://tone', kind: 'sound', placeholder: false, localPath: 'assets/tone.wav' }],
} as unknown as PlaytestBundle);
const dirty = (id: string, className: string, parentId: string | null,
  props: DirtyEntry['props'], changed: string[], destroyed = false): DirtyEntry => ({
  id, name: id, className, parentId, props, changed, destroyed,
  characterPart: false, gui: false, inWorkspace: !destroyed,
  positionChanged: changed.includes('CFrame'),
});

// Fake WebAudio deterministik: currentTime digerakkan tes.
class FakeSource implements SoundSourceLike {
  buffer: { duration: number } | null = null;
  loop = false;
  playbackRate = { value: 1 };
  onended: (() => void) | null = null;
  started: { when: number; offset: number } | null = null;
  stopped = false;
  connect(): void {}
  disconnect(): void {}
  start(when = 0, offset = 0): void { this.started = { when, offset }; }
  stop(): void { this.stopped = true; }
}
class FakeContext implements SoundContextLike {
  currentTime = 0;
  state = 'running';
  /** Gerbang transisi fisik: promise belum settle = suspend/resume tertunda. */
  suspendGate: Promise<void> | null = null;
  resumeGate: Promise<void> | null = null;
  destination = { connect(): void {}, disconnect(): void {} };
  sources: FakeSource[] = [];
  gains: { gain: { value: number }; connect(): void; disconnect(): void }[] = [];
  createBufferSource(): FakeSource {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  createGain() {
    const nodeGain = { gain: { value: 1 }, connect(): void {}, disconnect(): void {} };
    this.gains.push(nodeGain);
    return nodeGain;
  }
  createStereoPanner() {
    return { pan: { value: 0 }, connect(): void {}, disconnect(): void {} };
  }
  async decodeAudioData(): Promise<{ duration: number }> { return { duration: 2 }; }
  async suspend(): Promise<void> {
    if (this.suspendGate) await this.suspendGate;
    this.state = 'suspended';
  }
  async resume(): Promise<void> {
    if (this.resumeGate) await this.resumeGate;
    this.state = 'running';
  }
  async close(): Promise<void> { this.state = 'closed'; }
}

const scenes: THREE.Scene[] = [];
function build(input: PlaytestBundle, options?: BuildOptions) {
  const context = new FakeContext();
  const loadedUrls: string[] = [];
  const built = buildScene(input, {
    loadMeshObject: async () => new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()),
    loadDecalImage: async () => new THREE.Texture(),
    createAudioContext: () => context,
    loadSoundBuffer: async (url) => {
      loadedUrls.push(url);
      return { duration: 2 };
    },
    ...options,
  });
  scenes.push(built.scene);
  return {
    ...built, context, loadedUrls,
    apply: (...entries: DirtyEntry[]) => applyDirtyToScene(built.scene, built.objectsById, entries),
    sounds: built.scene.userData.localSounds as LocalSounds,
  };
}
afterEach(() => { for (const scene of scenes.splice(0)) disposeScene(scene); });

describe('Sound + SoundGroup lokal (ADR-0051)', () => {
  it('rolloff empat mode + pan deterministik', () => {
    expect(rolloffGain('Inverse', 5, 10, 100)).toBe(1);
    expect(rolloffGain('Inverse', 20, 10, 100)).toBeCloseTo(0.5);
    expect(rolloffGain('Inverse', 1000, 10, 100)).toBe(0);
    expect(rolloffGain('Linear', 15, 10, 20)).toBeCloseTo(0.5);
    expect(rolloffGain('Linear', 20, 10, 20)).toBe(0);
    expect(rolloffGain('LinearSquare', 15, 10, 20)).toBeCloseTo(0.25);
    expect(rolloffGain('InverseTapered', 20, 10, 100)).toBeCloseTo(0.5);
    expect(rolloffGain('InverseTapered', 100, 10, 100)).toBe(0);
    expect(rolloffGain('InverseTapered', 95, 10, 100)).toBeLessThan(rolloffGain('Inverse', 95, 10, 100));
    expect(stereoPan([0, 0, 0], [1, 0, 0], [-10, 0, -10])).toBeCloseTo(-Math.SQRT1_2);
    expect(stereoPan([0, 0, 0], [1, 0, 0], [0, 0, -10])).toBe(0);
    expect(stereoPan([0, 0, 0], [1, 0, 0], [0, 0, 0])).toBe(0);
  });

  it('fixture: accounting, spasial kiri/kanan, global, placeholder, mute capture', async () => {
    const input = structuredClone(soundFixture) as unknown as PlaytestBundle;
    const built = build(input);
    await built.ready;
    const r = built.report;
    expect(r.rendered + r.fallback + r.nonRendered).toBe(r.total);
    expect(r.byClass.Sound).toEqual({ rendered: 4, fallback: 1, nonRendered: 0 });
    expect(r.byClass.SoundGroup).toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(r.localSoundsLoaded).toBe(4);
    expect(r.warnings.map((w) => w.code)).toContain('sound-placeholder');
    // Satu URL lokal, di-cache: hanya satu load untuk 4 Sound.
    expect(built.loadedUrls).toEqual(['/test/fixtures/assets-local/tone.wav']);

    built.sounds.update([0, 5, 20], [1, 0, 0]);
    const stats = built.sounds.stats();
    expect(stats).toMatchObject({ total: 5, loaded: 4, playing: 3, placeholders: 1, muted: false });
    const byName = new Map(stats.sounds.map((s) => [s.name, s]));
    const left = byName.get('LeftSound')!;
    expect(left.spatial).toBe(true);
    expect(left.distance).toBeCloseTo(Math.hypot(20, 22), 5);
    expect(left.gain).toBeCloseTo(0.8 * 10 / Math.hypot(20, 22), 5);
    expect(left.pan).toBeLessThan(-0.6);
    expect(left.groupVolume).toBe(0.8);
    const right = byName.get('RightSound')!;
    expect(right.pan).toBeGreaterThan(0.4);
    expect(right.playbackSpeed).toBe(1.5);
    expect(right.gain).toBeCloseTo(0.5 * (1 - (Math.hypot(10, 22) - 5) / 20), 5);
    const global = byName.get('GlobalSound')!;
    expect(global).toMatchObject({ spatial: false, gain: 0.25, pan: 0, playing: true });
    expect(byName.get('TemplateSound')).toMatchObject({ loaded: true, playing: false });
    expect(byName.get('PlaceholderSound')).toMatchObject({ loaded: false, playing: false });

    built.sounds.setMuted(true);
    expect(built.sounds.stats().muted).toBe(true);
    // Master gain (gain pertama dibuat) nol saat capture mute.
    expect(built.context.gains[0]!.gain.value).toBe(0);
    built.sounds.setMuted(false);
    expect(built.context.gains[0]!.gain.value).toBe(1);
  });

  it('aset WAV fixture nyata: header PCM 22050Hz 1 detik', () => {
    const wav = readFileSync(join(process.cwd(), 'test/fixtures/assets-local/tone.wav'));
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF');
    expect(view.getUint32(24, true)).toBe(22050);
    expect(view.getUint32(40, true)).toBe(22050 * 2);
  });

  it('manifest cloud/traversal/ekstensi ditolak validator + registry tanpa load', async () => {
    for (const localPath of [
      'https://example.com/tone.wav', '//example.com/tone.wav',
      '../tone.wav', 'assets/tone.exe', 'assets/tone.wav?x=1',
    ]) {
      const input = bundle(
        node('host', 'Part', WS, partProps([0, 5, 0])),
        node('s', 'Sound', 'host', { SoundId: 'rbxassetid://tone', Playing: true }),
      );
      input.assets = [{ assetId: 'rbxassetid://tone', kind: 'sound', placeholder: false, localPath }];
      expect(validateBundleSemantics(input).join(' ')).toContain('forbidden localPath');
      const built = build(input);
      await built.ready;
      expect(built.loadedUrls).toEqual([]);
      expect(built.sounds.stats().placeholders).toBe(1);
      expect(built.report.byClass.Sound).toEqual({ rendered: 0, fallback: 1, nonRendered: 0 });
    }
  });

  it('dirty Play/Pause/Resume/Stop, volume, pitch, loop, seek, group', async () => {
    const input = bundle(
      node('host', 'Part', WS, partProps([10, 5, 0])),
      node('group', 'SoundGroup', 'sound-service', { Volume: 0.5 }),
      node('s', 'Sound', 'host', {
        SoundId: 'rbxassetid://tone', Volume: 1, SoundGroup: ref('group'),
        RollOffMinDistance: 10, RollOffMaxDistance: 100,
      }),
    );
    const built = build(input);
    await built.ready;
    const spec = (extra: Record<string, unknown> = {}) => ({
      Sound: {
        soundId: 'rbxassetid://tone', volume: 1, playbackSpeed: 1, looped: false,
        playing: false, paused: false, timePosition: 0, rollOffMode: 'Inverse' as const,
        rollOffMinDistance: 10, rollOffMaxDistance: 100, soundGroupId: 'group', ...extra,
      },
    });
    built.sounds.update([0, 5, 0], [1, 0, 0]);

    built.apply(dirty('s', 'Sound', 'host', spec({ playing: true }), ['Play', 'Playing']));
    let stats = built.sounds.stats().sounds[0]!;
    expect(stats).toMatchObject({ playing: true, gain: 0.5, pan: 1 });
    expect(built.context.sources).toHaveLength(1);
    expect(built.context.sources[0]!.started).toEqual({ when: 0, offset: 0 });

    // Volume + pitch + loop dirty tanpa restart source.
    built.context.currentTime = 0.5;
    built.apply(dirty('s', 'Sound', 'host',
      spec({ playing: true, volume: 0.4, playbackSpeed: 2, looped: true }),
      ['Volume', 'PlaybackSpeed', 'Looped']));
    stats = built.sounds.stats().sounds[0]!;
    expect(stats.gain).toBeCloseTo(0.2);
    expect(stats.playbackSpeed).toBe(2);
    expect(stats.looped).toBe(true);
    expect(built.context.sources).toHaveLength(1);
    expect(built.context.sources[0]!.loop).toBe(true);
    expect(built.context.sources[0]!.playbackRate.value).toBe(2);

    // Pause pada posisi 0,5 dtk (pitch 2 sesudah rebase), Resume lanjut.
    built.context.currentTime = 0.75;
    built.apply(dirty('s', 'Sound', 'host',
      spec({ paused: true, volume: 0.4, playbackSpeed: 2, looped: true }),
      ['Pause', 'Playing']));
    stats = built.sounds.stats().sounds[0]!;
    expect(stats.paused).toBe(true);
    expect(stats.timePosition).toBeCloseTo(1);
    built.apply(dirty('s', 'Sound', 'host',
      spec({ playing: true, volume: 0.4, playbackSpeed: 2, looped: true }),
      ['Resume', 'Playing']));
    expect(built.context.sources).toHaveLength(2);
    expect(built.context.sources[1]!.started!.offset).toBeCloseTo(1);

    // Seek saat bermain: source baru dari offset target.
    built.apply(dirty('s', 'Sound', 'host',
      spec({ playing: true, volume: 0.4, playbackSpeed: 2, looped: true, timePosition: 0.25 }),
      ['TimePosition']));
    expect(built.context.sources).toHaveLength(3);
    expect(built.context.sources[2]!.started!.offset).toBeCloseTo(0.25);

    // Group volume dirty mengubah gain.
    built.apply(dirty('group', 'SoundGroup', 'sound-service',
      { Sound: { volume: 1 } }, ['Volume']));
    expect(built.sounds.stats().sounds[0]!.gain).toBeCloseTo(0.4);

    // Stop: posisi nol, tidak bermain.
    built.apply(dirty('s', 'Sound', 'host', spec(), ['Stop', 'Playing', 'TimePosition']));
    stats = built.sounds.stats().sounds[0]!;
    expect(stats).toMatchObject({ playing: false, paused: false, timePosition: 0 });
  });

  it('lifecycle: storage ditahan, reparent masuk bermain, destroy ancestor, SoundId swap basi', async () => {
    const input = bundle(
      node('host', 'Part', WS, partProps([0, 5, 0])),
      node('s', 'Sound', 'storage', { SoundId: 'rbxassetid://tone', Playing: true, Looped: true }),
    );
    const built = build(input);
    await built.ready;
    expect(built.sounds.stats().playing).toBe(0);
    expect(built.context.sources).toHaveLength(0);

    const spec = {
      Sound: {
        soundId: 'rbxassetid://tone', volume: 0.5, playbackSpeed: 1, looped: true,
        playing: true, paused: false, timePosition: 0, rollOffMode: 'Inverse' as const,
        rollOffMinDistance: 10, rollOffMaxDistance: 10000,
      },
    };
    built.apply(dirty('s', 'Sound', 'host', spec, ['Parent']));
    expect(built.sounds.stats().playing).toBe(1);
    expect(built.context.sources).toHaveLength(1);

    // Keluar Workspace lagi: source berhenti, niat Playing disimpan.
    built.apply(dirty('s', 'Sound', 'storage', spec, ['Parent']));
    expect(built.sounds.stats().playing).toBe(0);
    expect(built.context.sources[0]!.stopped).toBe(true);
    built.apply(dirty('s', 'Sound', 'host', spec, ['Parent']));
    expect(built.sounds.stats().playing).toBe(1);

    // Destroy ancestor part: Sound ikut hilang.
    built.apply(dirty('host', 'Part', WS, {}, ['Destroyed'], true));
    expect(built.sounds.stats().total).toBe(0);
  });


  it('regresi Sol: Sound kosong terhitung, swap SoundId, retry decode, ended/didLoop', async () => {
    // Sound default tanpa ID tetap masuk accounting tepat sekali.
    const empty = build(bundle(node('s', 'Sound', WS, {})));
    await empty.ready;
    expect(empty.report.byClass.Sound).toEqual({ rendered: 0, fallback: 0, nonRendered: 1 });
    expect(empty.report.rendered + empty.report.fallback + empty.report.nonRendered)
      .toBe(empty.report.total);

    // Swap SoundId saat bermain: source lama berhenti, baru mulai.
    const input = bundle(
      node('host', 'Part', WS, partProps([0, 5, 0])),
      node('s', 'Sound', 'host', { SoundId: 'rbxassetid://tone', Playing: true, Looped: true }),
    );
    input.assets.push({ assetId: 'rbxassetid://tone2', kind: 'sound', placeholder: false, localPath: 'assets/tone2.wav' });
    const built = build(input);
    await built.ready;
    expect(built.context.sources).toHaveLength(1);
    const spec2 = {
      Sound: {
        soundId: 'rbxassetid://tone2', volume: 0.5, playbackSpeed: 1, looped: true,
        playing: true, paused: false, timePosition: 0, rollOffMode: 'Inverse' as const,
        rollOffMinDistance: 10, rollOffMaxDistance: 10000, commands: ['Play'],
      },
    };
    built.apply(dirty('s', 'Sound', 'host', spec2, ['SoundId', 'Play', 'Playing']));
    await built.ready;
    await new Promise((r) => setTimeout(r, 0));
    expect(built.context.sources[0]!.stopped).toBe(true);
    expect(built.context.sources).toHaveLength(2);
    expect(built.sounds.stats().playing).toBe(1);

    // DidLoop saat clock melewati batas loop (durasi fake 2 dtk).
    built.context.currentTime = 2.5;
    built.sounds.update([0, 5, 0], [1, 0, 0]);
    const events = built.sounds.drainEvents();
    expect(events.some((e) => e.kind === 'didLoop' && e.loopCount === 1
      && e.soundId === 'rbxassetid://tone2')).toBe(true);

    // Natural ended: state berhenti + event ended ber-SoundId.
    built.apply(dirty('s', 'Sound', 'host',
      { Sound: { ...spec2.Sound, looped: false } }, ['Looped']));
    built.context.sources[1]!.onended?.();
    expect(built.sounds.stats().playing).toBe(0);
    expect(built.sounds.drainEvents().some((e) => e.kind === 'ended')).toBe(true);

    // Retry decode gagal lewat Play berikutnya.
    let attempts = 0;
    const retry = build(bundle(
      node('host', 'Part', WS, partProps([0, 5, 0])),
      node('s', 'Sound', 'host', { SoundId: 'rbxassetid://tone', Playing: true }),
    ), {
      loadSoundBuffer: async () => {
        attempts++;
        if (attempts === 1) throw new Error('gagal sementara');
        return { duration: 2 };
      },
    });
    await retry.ready;
    expect(retry.sounds.stats()).toMatchObject({ loaded: 0, placeholders: 1 });
    retry.apply(dirty('s', 'Sound', 'host', {
      Sound: {
        soundId: 'rbxassetid://tone', volume: 0.5, playbackSpeed: 1, looped: false,
        playing: true, paused: false, timePosition: 0, rollOffMode: 'Inverse' as const,
        rollOffMinDistance: 10, rollOffMaxDistance: 10000, commands: ['Play'],
      },
    }, ['Play', 'Playing']));
    await new Promise((r) => setTimeout(r, 0));
    expect(attempts).toBe(2);
    expect(retry.sounds.stats()).toMatchObject({ loaded: 1, playing: 1, placeholders: 0 });
  });

  it('admission PCM: aktual retained, bersama sekali, pinned bounded, eviksi idle, retry', async () => {
    // Metadata frame/kanal nyata menentukan byte, bukan estimasi
    // durasi stereo 48k: mono 22050Hz 2000 dtk = 176,4 MB aktual
    // (estimasi lama 768 MB) tetap diterima di bawah budget 256 MiB.
    const mono = bundle(node('s', 'Sound', WS, {
      SoundId: 'rbxassetid://tone', Playing: true,
    }));
    const monoBuilt = build(mono, {
      loadSoundBuffer: async () => ({
        duration: 2000, length: 44_100_000, numberOfChannels: 1, sampleRate: 22050,
      }),
    });
    await monoBuilt.ready;
    expect(monoBuilt.sounds.stats()).toMatchObject({
      loaded: 1, playing: 1, pcmBytes: 44_100_000 * 4,
    });
    expect(monoBuilt.sounds.stats().pcmBytes)
      .toBeLessThanOrEqual(monoBuilt.sounds.stats().pcmBudgetBytes);

    // Pinned bermain 240 MB + kandidat 80 MB melewati budget:
    // kandidat ditolak fallback, total retained tidak melewati
    // plafon. Sound kedua URL sama berbagi buffer (sekali hitung).
    const input = bundle(
      node('a', 'Sound', WS, { SoundId: 'rbxassetid://a', Playing: true }),
      node('a2', 'Sound', WS, { SoundId: 'rbxassetid://a', Playing: true }),
      node('b', 'Sound', WS, { SoundId: 'rbxassetid://b', Playing: true }),
    );
    input.assets = [
      { assetId: 'rbxassetid://a', kind: 'sound', placeholder: false, localPath: 'assets/a.wav' },
      { assetId: 'rbxassetid://b', kind: 'sound', placeholder: false, localPath: 'assets/b.wav' },
    ];
    const loads: string[] = [];
    const built = build(input, {
      loadSoundBuffer: async (url) => {
        loads.push(url);
        return url.endsWith('a.wav')
          ? { duration: 100, length: 30_000_000, numberOfChannels: 2, sampleRate: 48000 }
          : { duration: 100, length: 10_000_000, numberOfChannels: 2, sampleRate: 48000 };
      },
    });
    await built.ready;
    await new Promise((r) => setTimeout(r, 0));
    let stats = built.sounds.stats();
    expect(loads.sort()).toEqual(['assets/a.wav', 'assets/b.wav']);
    expect(stats).toMatchObject({ loaded: 2, playing: 2, placeholders: 1 });
    expect(stats.pcmBytes).toBe(30_000_000 * 2 * 4);
    expect(stats.pcmBytes).toBeLessThanOrEqual(stats.pcmBudgetBytes);
    expect(built.report.warnings.map((w) => w.code)).toContain('sound-over-budget');
    expect(built.report.byClass.Sound).toEqual({ rendered: 2, fallback: 1, nonRendered: 0 });

    // Pinned berhenti -> Play kandidat retry admission: buffer
    // lama yang kini idle dievikt, kandidat masuk dan bermain.
    const specFor = (soundId: string, playing: boolean) => ({
      Sound: {
        soundId, volume: 0.5, playbackSpeed: 1, looped: false,
        playing, paused: false, timePosition: 0, rollOffMode: 'Inverse' as const,
        rollOffMinDistance: 10, rollOffMaxDistance: 10000,
        commands: [playing ? 'Play' : 'Stop'],
      },
    });
    built.apply(dirty('a', 'Sound', WS, specFor('rbxassetid://a', false), ['Stop', 'Playing']));
    built.apply(dirty('a2', 'Sound', WS, specFor('rbxassetid://a', false), ['Stop', 'Playing']));
    built.apply(dirty('b', 'Sound', WS, specFor('rbxassetid://b', true), ['Play', 'Playing']));
    await new Promise((r) => setTimeout(r, 0));
    stats = built.sounds.stats();
    expect(stats).toMatchObject({ loaded: 1, playing: 1, placeholders: 0 });
    expect(stats.pcmBytes).toBe(10_000_000 * 2 * 4);
    expect(stats.sounds.find((s) => s.id === 'b')!.loaded).toBe(true);
    expect(built.sounds.drainEvents().some((e) => e.kind === 'unloaded')).toBe(true);

    // Idle dievikt untuk memberi ruang; buffer tunggal di atas
    // budget ditolak walau tidak ada pinned.
    const idle = bundle(
      node('x', 'Sound', WS, { SoundId: 'rbxassetid://x' }),
      node('y', 'Sound', WS, { SoundId: 'rbxassetid://y' }),
      node('z', 'Sound', WS, { SoundId: 'rbxassetid://z', Playing: true }),
    );
    idle.assets = ['x', 'y', 'z'].map((name) => ({
      assetId: `rbxassetid://${name}`, kind: 'sound' as const,
      placeholder: false, localPath: `assets/${name}.wav`,
    }));
    const idleBuilt = build(idle, {
      loadSoundBuffer: async (url) => ({
        duration: 100,
        length: url.endsWith('z.wav') ? 40_000_000 : 25_000_000,
        numberOfChannels: 2, sampleRate: 48000,
      }),
    });
    await idleBuilt.ready;
    await new Promise((r) => setTimeout(r, 0));
    const idleStats = idleBuilt.sounds.stats();
    // x (200 MB idle) dievikt saat y (200 MB) masuk; z 320 MB ditolak.
    expect(idleStats.sounds.find((s) => s.id === 'x')!.loaded).toBe(false);
    expect(idleStats.sounds.find((s) => s.id === 'y')!.loaded).toBe(true);
    expect(idleStats.sounds.find((s) => s.id === 'z')!.loaded).toBe(false);
    expect(idleStats.pcmBytes).toBe(25_000_000 * 2 * 4);
    expect(idleStats.pcmBytes).toBeLessThanOrEqual(idleStats.pcmBudgetBytes);
  });

  it('regresi Dot loop2: waiter PCM tertunda re-admit sesudah eviksi, bukan memo basi', async () => {
    // a idle 200 MB ditahan; b 200 MB bermain mengevikt a.
    // Waiter a2 menempel ke load a yang sudah selesai pada tick
    // yang sama sesudah b resolve, jadi callback a2 jalan
    // SESUDAH admission b mengevikt a: memo admission lama
    // (diterima) tidak boleh menghidupkan a melewati budget
    // bersama pinned b — a2 wajib re-admit dan ditolak.
    const input = bundle(node('a', 'Sound', WS, { SoundId: 'rbxassetid://a' }));
    input.assets = [
      { assetId: 'rbxassetid://a', kind: 'sound', placeholder: false, localPath: 'assets/a.wav' },
      { assetId: 'rbxassetid://b', kind: 'sound', placeholder: false, localPath: 'assets/b.wav' },
    ];
    const big = () => ({
      duration: 100, length: 25_000_000, numberOfChannels: 2, sampleRate: 48000,
    });
    let resolveB!: (buffer: ReturnType<typeof big>) => void;
    const built = build(input, {
      loadSoundBuffer: (url) => (url.endsWith('b.wav')
        ? new Promise<ReturnType<typeof big>>((resolve) => { resolveB = resolve; })
        : Promise.resolve(big())),
    });
    await built.ready;
    await new Promise((r) => setTimeout(r, 0));
    expect(built.sounds.stats()).toMatchObject({
      loaded: 1, pcmBytes: 25_000_000 * 2 * 4,
    });
    const specFor = (soundId: string, playing: boolean) => ({
      Sound: {
        soundId, volume: 0.5, playbackSpeed: 1, looped: false,
        playing, paused: false, timePosition: 0,
        rollOffMode: 'Inverse' as const, rollOffMinDistance: 10,
        rollOffMaxDistance: 10000, commands: [playing ? 'Play' : 'Stop'],
      },
    });
    built.apply(dirty('b', 'Sound', WS, specFor('rbxassetid://b', true), ['Parent']));
    await new Promise((r) => setTimeout(r, 0));
    resolveB(big());
    // Beberapa microtask: admission b sudah antre (load b
    // resolve) tapi belum jalan mengevikt a saat waiter a2
    // menempel ke load a lama, jadi callback a2 antre di
    // belakang admission b dan tiba sesudah eviksi.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    built.apply(dirty('a2', 'Sound', WS, specFor('rbxassetid://a', true), ['Parent']));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    let stats = built.sounds.stats();
    expect(stats.sounds.find((s) => s.id === 'b'))
      .toMatchObject({ loaded: true, playing: true });
    expect(stats.sounds.find((s) => s.id === 'a')!.loaded).toBe(false);
    expect(stats.sounds.find((s) => s.id === 'a2')!.loaded).toBe(false);
    expect(stats.placeholders).toBe(1);
    expect(stats.pcmBytes).toBe(25_000_000 * 2 * 4);
    expect(stats.pcmBytes).toBeLessThanOrEqual(stats.pcmBudgetBytes);
    expect(built.report.warnings.map((w) => w.code)).toContain('sound-over-budget');

    // Pinned b berhenti -> Play a2 re-admit: b idle dievikt.
    built.apply(dirty('b', 'Sound', WS, specFor('rbxassetid://b', false), ['Stop', 'Playing']));
    built.apply(dirty('a2', 'Sound', WS, specFor('rbxassetid://a', true), ['Play', 'Playing']));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    stats = built.sounds.stats();
    expect(stats.sounds.find((s) => s.id === 'a2'))
      .toMatchObject({ loaded: true, playing: true });
    expect(stats.sounds.find((s) => s.id === 'b')!.loaded).toBe(false);
    expect(stats).toMatchObject({ placeholders: 0, pcmBytes: 25_000_000 * 2 * 4 });
  });

  it('regresi Dot loop2: seek looped melewati durasi tanpa DidLoop semu, satu di batas', async () => {
    // Buffer fake 2 dtk; seek ke 5 dtk saat looped mulai di
    // posisi modulo 1 tanpa DidLoop untuk batas 2/4 yang tidak
    // dilewati playback, lalu tepat satu DidLoop loopCount 1
    // saat batas berikutnya benar-benar dilewati.
    const built = build(bundle(node('s', 'Sound', WS, {
      SoundId: 'rbxassetid://tone', Playing: true, Looped: true,
    })));
    await built.ready;
    built.sounds.drainEvents();
    built.context.currentTime = 0.5;
    built.apply(dirty('s', 'Sound', WS, {
      Sound: {
        soundId: 'rbxassetid://tone', volume: 0.5, playbackSpeed: 1,
        looped: true, playing: true, paused: false, timePosition: 5,
        rollOffMode: 'Inverse' as const, rollOffMinDistance: 10,
        rollOffMaxDistance: 10000,
      },
    }, ['TimePosition']));
    expect(built.context.sources.at(-1)!.started!.offset).toBeCloseTo(1);
    expect(built.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(1);
    built.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(built.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop')).toEqual([]);
    built.context.currentTime = 1.4;
    built.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(built.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop')).toEqual([]);
    built.context.currentTime = 1.6;
    built.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(built.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop').map((e) => e.loopCount)).toEqual([1]);

    // TimePosition awal melewati durasi: baseline sama saat load.
    const fresh = build(bundle(node('s', 'Sound', WS, {
      SoundId: 'rbxassetid://tone', Playing: true, Looped: true, TimePosition: 5,
    })));
    await fresh.ready;
    fresh.sounds.drainEvents();
    expect(fresh.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(1);
    fresh.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(fresh.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop')).toEqual([]);
    fresh.context.currentTime = 1.1;
    fresh.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(fresh.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop').map((e) => e.loopCount)).toEqual([1]);
  });

  it('regresi Dot loop3: DidLoop basi gugur oleh seek/restart frozen, satu di batas berikut', async () => {
    // DidLoop tertunda sebelum freeze sah untuk freeze polos
    // (tes capture di bawah), tapi seek/restart saat frozen
    // mengganti timeline walau tidak ada source fisik yang
    // berhenti: event lama tidak boleh terkirim, dan batas
    // berikutnya mem-fire tepat satu DidLoop loopCount 1.
    const seek = build(bundle(node('s', 'Sound', WS, {
      SoundId: 'rbxassetid://tone', Playing: true, Looped: true,
    })));
    await seek.ready;
    seek.sounds.drainEvents();
    seek.context.currentTime = 2.5;
    seek.sounds.update([0, 0, 0], [1, 0, 0]); // DidLoop 1 tertunda
    seek.sounds.setMuted(true);
    seek.context.currentTime = 10;
    seek.apply(dirty('s', 'Sound', WS, {
      Sound: {
        soundId: 'rbxassetid://tone', volume: 0.5, playbackSpeed: 1,
        looped: true, playing: true, paused: false, timePosition: 5,
        rollOffMode: 'Inverse' as const, rollOffMinDistance: 10,
        rollOffMaxDistance: 10000,
      },
    }, ['TimePosition']));
    expect(seek.context.sources).toHaveLength(1); // tetap frozen
    expect(seek.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(1);
    expect(seek.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop')).toEqual([]);
    seek.sounds.setMuted(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(seek.context.sources.at(-1)!.started!.offset).toBeCloseTo(1);
    seek.context.currentTime = 10.9;
    seek.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(seek.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop')).toEqual([]);
    seek.context.currentTime = 11.1;
    seek.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(seek.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop').map((e) => e.loopCount)).toEqual([1]);

    const restart = build(bundle(node('s', 'Sound', WS, {
      SoundId: 'rbxassetid://tone', Playing: true, Looped: true,
    })));
    await restart.ready;
    restart.sounds.drainEvents();
    restart.context.currentTime = 2.5;
    restart.sounds.update([0, 0, 0], [1, 0, 0]); // DidLoop 1 tertunda
    restart.sounds.setMuted(true);
    restart.context.currentTime = 10;
    restart.apply(dirty('s', 'Sound', WS, {
      Sound: {
        soundId: 'rbxassetid://tone', volume: 0.5, playbackSpeed: 1,
        looped: true, playing: true, paused: false, timePosition: 0,
        rollOffMode: 'Inverse' as const, rollOffMinDistance: 10,
        rollOffMaxDistance: 10000, commands: ['Play'],
      },
    }, ['Play', 'Playing']));
    expect(restart.context.sources).toHaveLength(1); // tetap frozen
    expect(restart.sounds.stats().sounds[0]).toMatchObject({ playing: true });
    expect(restart.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(0);
    expect(restart.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop')).toEqual([]);
    restart.sounds.setMuted(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(restart.context.sources.at(-1)!.started!.offset).toBeCloseTo(0);
    restart.context.currentTime = 11.9;
    restart.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(restart.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop')).toEqual([]);
    restart.context.currentTime = 12.1;
    restart.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(restart.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop').map((e) => e.loopCount)).toEqual([1]);
  });

  it('capture freeze logis: suspend tertunda tidak menggeser posisi / completion', async () => {
    const input = bundle(node('s', 'Sound', WS, {
      SoundId: 'rbxassetid://tone', Playing: true,
    }));
    const built = build(input);
    await built.ready;
    expect(built.sounds.stats().sounds[0]).toMatchObject({ playing: true, timePosition: 0 });
    built.context.currentTime = 0.5;
    expect(built.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(0.5);
    built.sounds.drainEvents();

    // Suspend fisik tertunda: konteks masih running dan clock
    // terus maju melewati durasi (2 dtk), tapi timeline logis
    // beku di 0,5 dan tidak ada Ended/completion.
    let settleSuspend!: () => void;
    built.context.suspendGate = new Promise<void>((resolve) => { settleSuspend = resolve; });
    built.sounds.setMuted(true);
    expect(built.context.sources[0]!.stopped).toBe(true);
    expect(built.context.sources[0]!.onended).toBeNull();
    built.context.currentTime = 10;
    built.sounds.update([0, 0, 0], [1, 0, 0]);
    let entry = built.sounds.stats().sounds[0]!;
    expect(entry).toMatchObject({ playing: true, paused: false });
    expect(entry.timePosition).toBeCloseTo(0.5);
    expect(built.context.state).toBe('running'); // belum settle
    expect(built.sounds.drainEvents()).toEqual([]);

    // Seek saat frozen menggeser timeline beku, tetap tanpa maju.
    built.apply(dirty('s', 'Sound', WS, {
      Sound: {
        soundId: 'rbxassetid://tone', volume: 0.5, playbackSpeed: 1, looped: false,
        playing: true, paused: false, timePosition: 1.25,
        rollOffMode: 'Inverse' as const, rollOffMinDistance: 10, rollOffMaxDistance: 10000,
      },
    }, ['TimePosition']));
    built.context.currentTime = 20;
    expect(built.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(1.25);
    expect(built.sounds.drainEvents()).toEqual([]);

    // Suspend settle, lalu unmute dengan resume tertunda: source
    // baru mulai tepat di offset beku, posisi menunggu clock fisik.
    settleSuspend();
    await new Promise((r) => setTimeout(r, 0));
    expect(built.context.state).toBe('suspended');
    let settleResume!: () => void;
    built.context.resumeGate = new Promise<void>((resolve) => { settleResume = resolve; });
    built.sounds.setMuted(false);
    const resumed = built.context.sources.at(-1)!;
    expect(resumed.started!.offset).toBeCloseTo(1.25);
    expect(built.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(1.25);
    settleResume();
    await new Promise((r) => setTimeout(r, 0));
    expect(built.context.state).toBe('running');
    built.context.currentTime = 20.25;
    expect(built.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(1.5);
    // Completion hanya sesudah unfreeze.
    resumed.onended?.();
    entry = built.sounds.stats().sounds[0]!;
    expect(entry.playing).toBe(false);
    expect(built.sounds.drainEvents().some((e) => e.kind === 'ended')).toBe(true);

    // Loop: loopCount + posisi modulo bertahan lintas freeze.
    const looped = build(bundle(node('s', 'Sound', WS, {
      SoundId: 'rbxassetid://tone', Playing: true, Looped: true,
    })));
    await looped.ready;
    looped.context.currentTime = 2.5;
    looped.sounds.update([0, 0, 0], [1, 0, 0]);
    let settleLoopSuspend!: () => void;
    looped.context.suspendGate = new Promise<void>((resolve) => { settleLoopSuspend = resolve; });
    looped.sounds.setMuted(true);
    // DidLoop sebelum freeze tetap sah saat di-drain selama frozen.
    expect(looped.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop').map((e) => e.loopCount)).toEqual([1]);
    looped.context.currentTime = 100;
    looped.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(looped.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(0.5);
    expect(looped.sounds.drainEvents()).toEqual([]);
    settleLoopSuspend();
    await new Promise((r) => setTimeout(r, 0));
    looped.sounds.setMuted(false);
    await new Promise((r) => setTimeout(r, 0));
    looped.context.currentTime = 101.6;
    looped.sounds.update([0, 0, 0], [1, 0, 0]);
    expect(looped.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(0.1);
    expect(looped.sounds.drainEvents()
      .filter((e) => e.kind === 'didLoop').map((e) => e.loopCount)).toEqual([2]);
  });

  it('Studio: buat Sound/SoundGroup', () => {
    const model = new StudioEditModel(bundle(node('p', 'Part', WS, partProps([0, 0, 0]))));
    const soundId = model.createInstance('Sound', 'p');
    expect(model.byId(soundId)!.properties).toMatchObject({ Volume: 0.5, Looped: false });
    const groupId = model.createInstance('SoundGroup', 'sound-service');
    expect(model.byId(groupId)!.properties).toMatchObject({ Volume: 0.5 });
  });
});

it('Luau Sound Play/Pause/Resume/Stop → WorldBridge → renderer + event host', async () => {
  const input = bundle(
    node('host', 'Part', WS, partProps([10, 5, 0])),
    node('s', 'Sound', 'host', { SoundId: 'rbxassetid://tone', Volume: 1 }),
  );
  const built = build(input);
  await built.ready;
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(input, {
    onOutput: (entry) => { if (entry.level === 'error') output.push(entry.message); },
  });
  const sink = {
    applyWorldDirty: (entries: readonly DirtyEntry[]) => built.apply(...entries),
    drainSoundEvents: () => built.sounds.drainEvents(),
  };
  const bridge = new WorldBridge(
    contexts, sink as unknown as WorldBridge['renderer'], new CharacterController(input));
  try {
    await bridge.syncInitial();
    // Loaded host -> Luau IsLoaded/TimeLength + sinyal Loaded.
    await bridge.flushDirty();
    await contexts.server.run(`
      local s = workspace.host.s
      assert(s:IsA("Sound"))
      assert(s.IsLoaded == true and s.TimeLength == 2, "loaded state")
      assert(s.RollOffMode == Enum.RollOffMode.Inverse)
      assert(s.RollOffMinDistance == 10 and s.RollOffMaxDistance == 10000)
      local group = Instance.new("SoundGroup", game:GetService("SoundService"))
      assert(group.Volume == 0.5)
      s.SoundGroup = group
      s.Looped = true
      s:Play()
      assert(s.Playing == true and s.IsPaused == false)
    `, 'sound-play');
    await contexts.syncReplication();
    await bridge.flushDirty();
    expect(built.sounds.stats().playing).toBe(1);

    await contexts.server.run(`
      local s = workspace.host.s
      s:Pause()
      assert(s.Playing == false and s.IsPaused == true)
    `, 'sound-pause');
    await bridge.flushDirty();
    expect(built.sounds.stats().paused).toBe(1);

    await contexts.server.run(`
      local s = workspace.host.s
      s:Resume()
      assert(s.Playing == true and s.IsPaused == false)
      s.Volume = 0.25
      s.PlaybackSpeed = 2
    `, 'sound-resume');
    await bridge.flushDirty();
    const stats = built.sounds.stats().sounds[0]!;
    expect(stats.playing).toBe(true);
    expect(stats.volume).toBe(0.25);
    expect(stats.playbackSpeed).toBe(2);
    expect(stats.groupVolume).toBe(0.5);

    // Urutan perintah satu flush: Stop->Play restart, Pause->Resume lanjut.
    await contexts.server.run(`
      local s = workspace.host.s
      s:Stop()
      s:Play()
      assert(s.Playing == true)
    `, 'sound-stop-play');
    await bridge.flushDirty();
    expect(built.sounds.stats().playing).toBe(1);
    await contexts.server.run(`
      local s = workspace.host.s
      s:Pause()
      s:Resume()
      assert(s.Playing == true and s.IsPaused == false)
    `, 'sound-pause-resume');
    await bridge.flushDirty();
    expect(built.sounds.stats().playing).toBe(1);
    expect(built.sounds.stats().paused).toBe(0);

    // Seek dalam urutan batch: Stop -> TimePosition -> Playing.
    await contexts.server.run(`
      local s = workspace.host.s
      s:Stop()
      s.TimePosition = 0.75
      s.Playing = true
    `, 'sound-seek-order');
    await bridge.flushDirty();
    expect(built.sounds.stats().sounds[0]!.timePosition).toBeCloseTo(0.75, 6);
    expect(built.sounds.stats().playing).toBe(1);

    await contexts.server.run(`
      local s = workspace.host.s
      s:Stop()
      assert(s.Playing == false and s.TimePosition == 0)
      local runtime = Instance.new("Sound", workspace.host)
      runtime.SoundId = "rbxassetid://tone"
      runtime:Play()
    `, 'sound-stop');
    await contexts.syncReplication();
    await bridge.flushDirty();
    await built.ready;
    expect(built.sounds.stats().total).toBe(2);
    expect(built.sounds.stats().playing).toBe(1);
    expect(output).toEqual([]);
  } finally {
    contexts.destroy();
  }
});

const rojoPath = process.env.ROJO_PATH ?? join(homedir(), 'workspace/tools/rojo-lune/rojo');
const lunePath = process.env.LUNE_PATH ?? join(homedir(), 'workspace/tools/rojo-lune/lune');
it.skipIf(!existsSync(rojoPath) || !existsSync(lunePath))(
  'save-back Rojo+Lune round-trip fixture sound', async () => {
    const input = structuredClone(soundFixture) as unknown as PlaytestBundle;
    const { bytes, report } = await exportBundle(input, { format: 'rbxl', rojoPath, lunePath });
    expect(report.errors).toEqual([]);
    expect(report.instances).toBe(input.instances.length);
    // Reimpor RBXL lewat exporter Lune: properti + Ref SoundGroup
    // non-default harus bertahan.
    const dir = mkdtempSync(join(tmpdir(), 'sound-saveback-'));
    const rbxlPath = join(dir, 'out.rbxl');
    const jsonPath = join(dir, 'out.json');
    writeFileSync(rbxlPath, bytes as never);
    execFileSync(lunePath, [
      'run', join(process.cwd(), 'tools/exporter/export.luau'),
      '--', rbxlPath, jsonPath, '--deterministic',
    ]);
    const reimported = JSON.parse(
      new TextDecoder().decode(readFileSync(jsonPath))) as PlaytestBundle;
    const left = reimported.instances.find((i) => i.name === 'LeftSound')!;
    expect(left).toBeTruthy();
    expect(left.properties?.Volume).toBe(1);
    expect(left.properties?.Looped).toBe(true);
    const groupRef = left.properties?.SoundGroup as { $type: string; value: string };
    expect(groupRef.$type).toBe('Ref');
    const group = reimported.instances.find((i) => i.id === groupRef.value)!;
    expect(group.className).toBe('SoundGroup');
    expect(group.properties?.Volume as number).toBeCloseTo(0.8, 6);
    const right = reimported.instances.find((i) => i.name === 'RightSound')!;
    expect(right.properties?.PlaybackSpeed).toBe(1.5);
  }, 60_000);
