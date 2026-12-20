import { ProxyRenderer, type PlayableState } from './render/ProxyRenderer';
import { parseQualityParam } from './render/quality';
import { parseWorldGuiParam } from './render/worldGui';
import { createCaptureEntrypoints, type CameraSpec, type FrameOptions } from './character/captureShot';
import type { PlaytestBundle } from './bundle/validateBundle';
import {
  dispatchPromptPhase,
  dispatchPromptTrigger,
  mergePromptEntries,
  PlaytestContexts,
} from './luau/DataModel';
import { WorldBridge } from './luau/WorldBridge';
import { DomHud } from './gui/DomHud';
import { PromptOverlay } from './gui/PromptOverlay';
import { replayPinnedPromptAfterCas } from './gui/promptReplay';
import { DiagnosticsConsole } from './gui/DiagnosticsConsole';
import { isDebugToggleKey, parseDebugParam } from './gui/debugToggle';
import { isFormTarget, routeConsoleKey } from './gui/keyboardRouting';
import {
  cursorDecision, GamepadPollState, handleGamepadDisconnect,
  initialCapabilities, keyCodeName, PointerTracker,
  wheelPayload, type GamepadSnapshot,
} from './input/hostInput';
import type { InputSnapshot } from './luau/DataModel';
import { bundleFingerprint } from './diagnostics/diagnostics';
import type { PromptEntry } from './luau/DataModel';
import {
  fetchBundleById,
  fetchLatestBundle,
  hotReloadElapsedMs,
  subscribeBundleEvents,
  type HotReloadRecord,
} from './bundle/serverBundle';
import spikegameBundle from '../test/fixtures/spikegame-bundle.json';
import { StudioEditModel } from './studio/editModel';
import {
  discardStudioProject, loadStudioState, saveStudioState,
  studioStorageKey, type StudioPersistResult,
} from './studio/persist';
import {
  isBundleId, studioBundleAction, studioBundleNotice,
  studioPinUrl, studioPinnedBundleId, studioPinnedSourceSha,
  studioUnpinUrl,
} from './studio/hotReload';
import {
  canDispatchGameplay, createSerialRefresh,
  STUDIO_EDIT_DISPATCH_ERROR,
} from './studio/refreshQueue';
import { StudioShell } from './studio/StudioShell';
import { StudioGuiEditor } from './studio/StudioGuiEditor';
import { StudioScriptEditor } from './studio/StudioScriptEditor';
import { studioTransitionBlock } from './studio/scriptEditor';
import { readPartTransform, type GizmoMode } from './studio/gizmo';
import { parseCapture, parseFreeCam } from './character/freecam';
import {
  captureLayers, captureSubtree, mergeCaptureOptions, parseCaptureOptions,
  type CaptureOptions,
} from './character/captureModes';
import {
  requestSaveBack, type SaveBackFormat, type SaveBackMode,
} from './studio/saveBack';

/**
 * T11: player generik. Default bundle SpikeGame (demo T08–T10:
 * prompt CoinPad -> skor, NPC MoveTo, tombol HUD). Parameter
 * `?bundle=<url-lokal>` memuat playtest-bundle.json hasil exporter
 * Lune dari file lokal/dev-server (mis. Desa Hijau GreenVillage
 * gate26, diekspor ke /tmp dan disajikan terpisah — bundle game
 * TIDAK di-commit ke repo). Script demo hanya jalan untuk
 * SpikeGame; bundle lain menjalankan script gamenya apa adanya
 * tanpa modifikasi. Panel menampilkan telemetry + script error
 * (isolasi per-script T11). WASD jalan, Space lompat, E prompt,
 * drag orbit (tembus HUD non-tombol), scroll zoom.
 */
const viewEl = document.querySelector<HTMLDivElement>('#view');
const panelEl = document.querySelector<HTMLDivElement>('#panel');
if (!viewEl || !panelEl) throw new Error('#view/#panel tidak ditemukan');

const renderer = new ProxyRenderer(viewEl);

// G3 proof stamp (?proofStamp=1, hanya runner bukti): counter frame/step
// ter-render di DOM tiap frame sebelum renderOnce, sehingga PNG screenshot
// memuat counter frame yang benar-benar terkomposit — bukan hanya counter
// simulator di sampel sebelum/sesudah capture (Dot PR#57 loop2).
const proofStampEl = new URLSearchParams(location.search).get('proofStamp') === '1'
  ? document.createElement('div') : null;
if (proofStampEl) {
  proofStampEl.dataset.proofStamp = '';
  proofStampEl.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;' +
    'background:#000;color:#fff;font:700 44px monospace;padding:2px 8px;pointer-events:none';
  document.body.append(proofStampEl);
  (window as unknown as { __roplayProofFreeze?: (v: boolean) => void })
    .__roplayProofFreeze = (v) => renderer.setProofFrozen(v);
}

// V7 debug overlay toggle: default on, ?debug=0 mulai off,
// F3/backquote/tombol header toggle. Screenshot agent bersih
// tanpa panel, diagnosis tetap bisa menyalakan lagi.
let debugOn = parseDebugParam(location.search);
const applyDebug = () => {
  panelEl.style.display = debugOn ? '' : 'none';
  document.body.dataset.debug = debugOn ? '1' : '0';
  const btn = document.querySelector<HTMLButtonElement>('#debugToggle');
  if (btn) btn.textContent = debugOn ? 'Debug: on (F3)' : 'Debug: off (F3)';
};
applyDebug();
document.querySelector('#studioToggle')?.addEventListener('click', () => {
  const url = new URL(location.href);
  if (url.searchParams.get('studio') === '1') {
    // Keluar Studio = discard eksplisit state project INI saja;
    // state project lain utuh (fix Dot PR#37 loop2). Project
    // aktif dicatat dataset saat studio init; fallback parameter
    // URL / bundle default sebelum init selesai.
    const project = document.body.dataset.studioProject
      || url.searchParams.get('place')
      || url.searchParams.get('bundle')
      || 'SpikeGame';
    if (!window.confirm(
      `Keluar Studio dan buang state edit project "${project}"? `
      + 'State project lain tidak disentuh.')) {
      return;
    }
    url.searchParams.delete('studio');
    discardStudioProject(
      sessionStorage, Object.keys(sessionStorage), project);
    // Keluar Studio mencabut pin bundle: player fetch latest
    // lagi, termasuk bundle baru yang tertahan selama Edit.
    location.href = studioUnpinUrl(url.toString());
    return;
  } else {
    url.searchParams.set('studio', '1');
    // Masuk Studio memaku bundle yang sedang dimainkan, jadi
    // sesi Edit tidak balapan dengan latest yang terbit di
    // antara klik dan load (fix Dot PR#37 loop3).
    const currentId = document.body.dataset.bundleId;
    if (isBundleId(currentId)) {
      url.searchParams.set('bundleId', currentId!);
      const currentSource = document.body.dataset.sourceSha;
      if (isBundleId(currentSource)) {
        url.searchParams.set('sourceSha', currentSource!);
      }
    }
  }
  location.href = url.toString();
});
document.querySelector('#debugToggle')?.addEventListener('click', () => {
  debugOn = !debugOn;
  applyDebug();
});
window.addEventListener('keydown', (event) => {
  if (isFormTarget(event.target)) return;
  if (isDebugToggleKey(event.code)) {
    event.preventDefault();
    debugOn = !debugOn;
    applyDebug();
  }
});

export interface RoPlayCaptureApi {
  measureFps: ProxyRenderer['measureFps'];
  whenReady: () => Promise<Record<string, unknown>>;
  setCamera: (spec: CameraSpec) => Promise<Record<string, unknown>>;
  frameNode: (instanceId: string, options?: FrameOptions) => Promise<Record<string, unknown>>;
  getOverlapReport: () => unknown;
  getErrors: () => Record<string, unknown>;
  getState: () => Record<string, unknown>;
}

declare global {
  interface Window {
    __ROPLAY_CAPTURE__?: RoPlayCaptureApi;
    __ROPLAY_GAMEPLAY__?: { getState(): object };
    __playtest?: {
      state: () => PlayableState | null;
      controller: unknown;
      camera: unknown;
      bridge?: WorldBridge;
      contexts?: PlaytestContexts;
      scoreText?: () => Promise<string>;
      hudTexts?: () => Promise<string[]>;
      telemetry?: () => unknown[];
      scriptErrors?: () => unknown[];
      output?: () => string[];
      snapshotPng?: () => string;
      hud?: DomHud;
      prompts?: PromptOverlay;
      diagnostics?: DiagnosticsConsole;
    };
  }
}

try {
  panelEl.textContent = 'memuat bundle…';
  const params = new URLSearchParams(location.search);
  const bundleParam = params.get('bundle');
  // Issue #25: ?place=<Nama> fetch bundle siap-main dari bundle
  // server (exporter Lune pra-run di server, cache hash/ETag);
  // ?server=<base> bila server beda origin, default origin ini.
  // SSE hot-reload: source berubah -> bundle baru -> reload.
  const placeParam = params.get('place');
  const studioOn = params.get('studio') === '1';
  const captureMode = parseCapture(params);
  const worldGuiMode = parseWorldGuiParam(params);
  // V10 capture QA: header+panel sembunyi, view penuh untuk
  // screenshot pasangan PC (Gemini ss-compare task 3).
  // MCP capture contract (ADR-0032): capture juga mematikan
  // kontrol karakter/dispatch gameplay dan membekukan simulasi
  // sesudah load, supaya warm tab deterministik antar-shot.
  if (captureMode) {
    document.querySelector('header')?.remove();
    panelEl.style.display = 'none';
    document.body.dataset.capture = '1';
  }
  // Notifikasi bundle baru yang tertahan selama Studio aktif;
  // shell dibuat sesudah bundle siap, jadi antre dulu di sini.
  let studioShell: StudioShell | null = null;
  let pendingStudioBundleNotice: string | null = null;
  let bundle: PlaytestBundle;
  // S4: target save-back hanya bundle server (?place=); bundle
  // lokal/default tidak punya source file di server.
  let saveBackTarget: {
    serverBase: string; place: string; token: string | null;
    expectedBundleId: string | null;
    expectedSourceSha256: string | null;
  } | null = null;
  if (bundleParam) {
    bundle = (await (await fetch(bundleParam)).json()) as PlaytestBundle;
  } else if (placeParam) {
    const serverBase = params.get('server') ?? location.origin;
    const token = params.get('token');
    saveBackTarget = {
      serverBase, place: placeParam, token,
      expectedBundleId: null, expectedSourceSha256: null,
    };
    // Sesi Studio memaku bundleId sumber (?bundleId=): reload
    // Play/Stop/F5 fetch bundle by-id yang sama, BUKAN latest
    // yang mungkin terbit selama Edit (fix Dot PR#37 loop3).
    // Load Studio pertama tanpa pin fetch latest lalu pin
    // dipasang ke URL di bawah; player biasa selalu latest.
    const pinnedId = studioPinnedBundleId(
      studioOn, params.get('bundleId'));
    const pinnedSource = studioPinnedSourceSha(
      studioOn, params.get('sourceSha'));
    const latest = pinnedId
      ? await fetchBundleById(
        serverBase, placeParam, pinnedId, token, fetch, pinnedSource)
      : await fetchLatestBundle(serverBase, placeParam, token);
    bundle = latest.bundle;
    saveBackTarget.expectedBundleId = latest.bundleId;
    saveBackTarget.expectedSourceSha256 = latest.sourceSha256;
    document.body.dataset.bundleId = latest.bundleId ?? '';
    document.body.dataset.sourceSha = latest.sourceSha256 ?? '';
    document.body.dataset.place = placeParam;
    if (studioOn && isBundleId(latest.bundleId)) {
      document.body.dataset.studioPin = latest.bundleId!;
      document.body.dataset.studioSourcePin =
        latest.sourceSha256 ?? '';
      if (pinnedId !== latest.bundleId
        || pinnedSource !== latest.sourceSha256) {
        history.replaceState(
          null, '',
          studioPinUrl(
            location.href, latest.bundleId!, latest.sourceSha256));
      }
    }
    subscribeBundleEvents(serverBase, placeParam, token, (event) => {
      const action = studioBundleAction(
        studioOn, latest.bundleId, event.bundleId);
      if (action === 'notify') {
        // Studio aktif: JANGAN reload (edit hilang diam);
        // beri tahu bundle baru tersedia di toolbar + dataset.
        pendingStudioBundleNotice = studioBundleNotice(event.bundleId!);
        document.body.dataset.studioBundleUpdate = event.bundleId!;
        studioShell?.setNotice(pendingStudioBundleNotice);
      } else if (action === 'reload') {
        // T13: ukur edit->player-siap dari source-change di
        // server (debounce + exporter ikut terukur), bukan dari
        // SSE tiba. Record diikat place+bundleId tujuan.
        const record: HotReloadRecord = {
          place: placeParam,
          bundleId: event.bundleId!,
          sourceChangedAt: event.sourceChangedAt ?? null,
          serverNow: event.serverNow ?? null,
          receivedAt: Date.now(),
        };
        try {
          sessionStorage.setItem(
            'roplay:reloadStart', JSON.stringify(record));
        } catch { /* abaikan */ }
        location.reload();
      }
    }, EventSource, latest.bundleId);
  } else {
    bundle = spikegameBundle as unknown as PlaytestBundle;
  }
  // S1 studio (?studio=1, issue #21): Edit/Play terpisah.
  // Bundle edit + undo/redo disimpan sessionStorage; Play jalan
  // di deep clone lewat reload, Stop reload balik ke Edit —
  // mutasi runtime tidak pernah ditulis ke state Edit.
  let studioMode: 'edit' | 'play' = 'edit';
  let studioModel: StudioEditModel | null = null;
  // Namespace persist per project + fingerprint bundle sumber:
  // state edit project/konten lain tidak pernah ter-restore.
  const studioProject = placeParam ?? bundleParam
    ?? bundle.meta.gameName;
  const studioFingerprint = studioOn
    ? (document.body.dataset.bundleId
      || await bundleFingerprint(bundle))
    : '';
  const studioKey = studioStorageKey(studioProject, studioFingerprint);
  const persistStudio = (): StudioPersistResult => {
    if (!studioModel) return { ok: true };
    return saveStudioState(sessionStorage, studioKey, {
      version: 1,
      project: studioProject,
      fingerprint: studioFingerprint,
      mode: studioMode,
      state: studioModel.toState(),
    });
  };
  if (studioOn) {
    const restored = loadStudioState(
      sessionStorage, studioKey, studioProject, studioFingerprint);
    if (restored) {
      studioMode = restored.mode === 'play' ? 'play' : 'edit';
      studioModel = StudioEditModel.fromState(restored.state);
    } else {
      studioModel = new StudioEditModel(bundle);
    }
    const selectParam = params.get('select');
    if (selectParam) studioModel.select(selectParam);
    bundle = studioMode === 'play'
      ? studioModel.playBundle()
      : structuredClone(studioModel.bundle);
    document.body.dataset.studio = '1';
    document.body.dataset.studioProject = studioProject;
  }
  const studioEditing = studioOn && studioMode === 'edit';
  const isSpikeGame = bundle.meta.gameName === 'SpikeGame';
  if (captureMode) {
    renderer.setCaptureFrozen(true);
    renderer.setShadowsEnabled(false);
  }
  let urlOptions: CaptureOptions = {};
  const resolveLayers = (options: CaptureOptions) => {
    const layers = captureLayers(options, captureMode);
    const target = layers.billboards === 'target'
      ? captureSubtree(bundle.instances, options.targetPath) : null;
    return { layers, target };
  };
  let visibility: ReturnType<typeof resolveLayers>;
  try {
    urlOptions = parseCaptureOptions(params);
    visibility = resolveLayers(urlOptions);
  } catch (error) {
    document.body.dataset.captureError = (error as Error).message;
    visibility = resolveLayers({ billboards: 'off' });
  }
  try {
    const { tier, explicit } = parseQualityParam(params);
    renderer.setQuality(tier, explicit);
  } catch (error) {
    const message = (error as Error).message;
    document.body.dataset.captureError ??= message;
    document.body.dataset.qualityError = message;
    renderer.setQuality('standard', false);
  }
  renderer.setAvatarVisible(visibility.layers.avatar);
  // Pilihan kualitas grafis untuk browser software; tidak mengubah simulasi.
  if (params.get('shadows') === '0') renderer.setShadowsEnabled(false);
  // Capture menunggu kamera final sebelum memilih kandidat gambar.
  renderer.setDecalLayers({ enabled: !captureMode && visibility.layers.billboards !== 'off', subtree: visibility.target?.ids });
  const report = await renderer.loadBundle(bundle);
  panelEl.textContent = 'bundle siap, membuat konteks Luau…';
  let controller = renderer.enablePlayable(bundle);
  // V10 free-cam deterministik ?freecam=1&cam=x,y,z&look=x,y,z&fov=70
  const freeCam = parseFreeCam(params);
  if (freeCam.spec) {
    renderer.setFreeCam(freeCam.spec);
    document.body.dataset.freecam = JSON.stringify(freeCam.spec);
  } else if (freeCam.error) {
    document.body.dataset.freecamError = freeCam.error;
    panelEl.textContent = freeCam.error;
  }
  if (studioEditing || captureMode) renderer.setInputSuspended(true);
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(bundle, {
    onOutput: (entry) => output.push(`[${entry.level}] ${entry.message}`),
    // V9: AbsoluteSize Luau = ukuran view sebenarnya sejak
    // script pertama jalan (layout offset-pixel Desa).
    guiViewport: {
      width: viewEl.clientWidth, height: viewEl.clientHeight,
    },
  });
  const bridge = new WorldBridge(contexts, renderer, controller);
  const dispatchAllowed = !captureMode
    && canDispatchGameplay(studioOn, studioMode);
  const pointerTracker = new PointerTracker();
  const hud = new DomHud(viewEl, {
    onButtonClick: (id) => {
      if (!dispatchAllowed) return;
      void contexts.client.fireGuiClick(id);
    },
    // GUI advanced (ADR-0054): pointer/TextBox/scroll host
    // masuk konteks client yang sama dengan klik tombol.
    onGuiPointer: (id, phase, inputTypeName, x, y, pointerId,
      dx, dy) => {
      // Tombol mouse GUI dimiliki DomHud (UIS processed di
      // sana): tracker host mencatatnya external supaya
      // edge chord mask tidak di-emit dobel (Dot PR129 R1).
      if (phase === 'down' || phase === 'up'
        || phase === 'cancel') {
        pointerTracker.noteExternal(
          pointerId ?? 0, inputTypeName ?? '', phase === 'down');
      }
      if (!dispatchAllowed) return;
      void contexts.client.fireGuiPointer(
        id, phase, inputTypeName, x, y, pointerId, dx, dy);
    },
    onTextBox: (id, phase, text, enterPressed, cursor, selection) => {
      if (!dispatchAllowed) return;
      void contexts.client.fireGuiTextBox(
        id, phase, text, enterPressed, cursor, selection);
    },
    onScroll: (id, x, y) => {
      if (!dispatchAllowed) return;
      void contexts.client.fireGuiScroll(id, x, y);
    },
  });
  let lastTriggeredPromptId: string | null = null;
  let lastDispatchedPromptId: string | null = null;
  let promptDispatches = 0;
  const promptOverlay = new PromptOverlay(viewEl, {
    onTrigger: (id, accepted) => {
      if (!dispatchAllowed) return;
      // Bundle: server revalidasi dulu, client hanya bila lolos.
      // Runtime: hanya konteks pemilik (Dot PR#10 B1+B2).
      // Snapshot aktivasi yang diterima dibawa ke dispatch:
      // konfigurasi kualifikasi yang berubah sesudah overlay
      // selesai menolak Triggered (Dot PR85 loop6 P2-2);
      // fingerprint-nya dicek ulang otoritas tepat sebelum
      // Triggered di-emit (loop7 P2-2).
      lastTriggeredPromptId = id;
      void dispatchPromptTrigger(contexts, id, accepted).then((ok) => {
        if (ok) {
          lastDispatchedPromptId = id;
          promptDispatches++;
        }
      });
    },
    onHoldPhase: (id, phase) => {
      if (!dispatchAllowed) return;
      void dispatchPromptPhase(contexts, id, phase);
    },
  });
  // T12/T13 konsol diagnostik: F2/tombol header/?console=1.
  let hotReloadMs: number | null = null;
  let reloadRecord: HotReloadRecord | null = null;
  try {
    const raw = sessionStorage.getItem('roplay:reloadStart');
    if (raw) {
      sessionStorage.removeItem('roplay:reloadStart');
      reloadRecord = JSON.parse(raw) as HotReloadRecord;
    }
  } catch { /* record rusak/format lama: tidak diklaim */ }
  // Parity checklist diikat konten: bundleId server (hash isi)
  // atau fingerprint SHA-256 bundle lokal — bukan gameName,
  // konten berubah nama sama mulai checklist baru (P2-03).
  const parityBundleId = document.body.dataset.bundleId
    || await bundleFingerprint(bundle);
  document.body.dataset.parityBundleId = parityBundleId;
  // Tombol UserInput yang sedang ditahan; dilepas saat konsol
  // buka/tutup supaya tidak ada InputBegan tanpa InputEnded dan
  // avatar/prompt tidak macet oleh keyup yang tertelan fokus.
  // code -> token unik per penekanan (hasil CAS lama tidak
  // boleh diterapkan ke penekanan baru kode sama, Sol P2).
  // State token membedakan lepas normal (ack Pass sesudah
  // keyup = tap diskret yang tetap di-latch/replay, loop4)
  // dari cancel blur/konsol (ack basi dibuang).
  const heldUserKeys = new Map<string, {
    keyName: string;
    state: 'held' | 'released' | 'cancelled';
    generation: number;
    /** Identitas press Space renderer (0 = bukan Space
     *  game; ketik TextBox tidak punya press avatar). */
    spaceSeq: number;
    /** Target prompt yang dipin saat keydown press ini
     *  (Dot PR85 88 P2-2); null = tidak ada prompt untuk
     *  tombol ini saat ditekan, replay ack tidak boleh
     *  mengaktifkan prompt yang muncul belakangan. */
    promptPin: string | null;
  }>();
  // Generasi cancel blur/konsol: token yang sudah lepas
  // normal tidak lagi di heldUserKeys, jadi ack-nya yang
  // datang sesudah blur/konsol tetap harus dibuang
  // (generasi token != generasi kini), bukan me-latch/
  // replay sesudah fokus hilang (loop4).
  let pressCancelGeneration = 0;
  const gamepadPoll = new GamepadPollState();
  let inputSnapshotCache: InputSnapshot | null = null;
  let inputSeqApplied = -1;
  // Snapshot dirty input Luau -> cursor/capture host (ADR-0055).
  // Pointer lock hanya diminta dari gesture pointerdown (syarat
  // browser); di sini hanya melepas lock bila perilaku berubah.
  const applyInputSnapshot = async (): Promise<void> => {
    if (!dispatchAllowed) return;
    const snapshot = await contexts.client.inputSnapshot();
    inputSnapshotCache = snapshot;
    if (snapshot.seq === inputSeqApplied) return;
    inputSeqApplied = snapshot.seq;
    const decision = cursorDecision(snapshot);
    viewEl.style.cursor = decision.cursor;
    document.body.dataset.inputSeq = String(snapshot.seq);
    document.body.dataset.mouseBehavior = snapshot.mouseBehavior;
    document.body.dataset.preferredInput = snapshot.preferredInput;
    document.body.dataset.lastInputType = snapshot.lastInputType;
    document.body.dataset.inputActions = snapshot.actions
      .map((a) => a.name).join(',');
    if (!decision.pointerLock && document.pointerLockElement) {
      document.exitPointerLock();
    }
  };
  const refreshInputSoon = () => {
    void applyInputSnapshot().catch(() => {});
  };
  if (dispatchAllowed) {
    void contexts.client.setInputCapabilities(initialCapabilities({
      maxTouchPoints: navigator.maxTouchPoints ?? 0,
      hasGamepad: typeof navigator.getGamepads === 'function'
        && [...navigator.getGamepads()].some(Boolean),
    })).then(refreshInputSoon);
  }
  const releaseActiveKeys = () => {
    // Pagar poll gamepad in-flight (blur/visibility/konsol):
    // hasil terlambat tidak menghidupkan avatar sesudah
    // Cancel; poll sesudah refocus merekonsiliasi tombol
    // yang masih ditahan sebagai Begin baru (Dot PR85 P2).
    pressCancelGeneration += 1;
    gamepadPoll.invalidate();
    renderer.releaseKeys();
    promptOverlay.blur();
    for (const token of heldUserKeys.values()) {
      token.state = 'cancelled';
      void contexts.client.fireUserInput({
        phase: 'InputCancelled', key: token.keyName,
        type: 'Keyboard',
      });
    }
    heldUserKeys.clear();
    for (const payload of pointerTracker.cancelAll()) {
      void contexts.client.fireUserInput(payload);
    }
    // Held gamepad + tombol CAS hanya diketahui Luau:
    // Cancel otoritatif di sana (sumbu thumbstick ke nol
    // juga), bukan hanya reset tracker host — tanpa ini
    // buka konsol meninggalkan held gamepad macet bila
    // dilepas saat konsol terbuka (Dot PR85 loop2).
    // Blur/visibility sesudahnya setWindowFocused(false):
    // sapuan kedua no-op. Urutan dispatch dipertahankan.
    if (dispatchAllowed) {
      void contexts.client.cancelAllInput();
    }
  };
  const diagnostics = new DiagnosticsConsole(viewEl, {
    initiallyOpen: params.get('console') === '1' && dispatchAllowed,
    onOpenChange: (open) => {
      renderer.setInputSuspended(open || studioEditing);
      releaseActiveKeys();
    },
    getState: () => ({
      output,
      telemetry: contexts.telemetry(),
      scriptErrors: contexts.scriptErrors(),
      bundleId: parityBundleId,
      hotReloadMs,
    }),
    runLuau: async (context, source) => {
      if (!dispatchAllowed) {
        throw new Error(STUDIO_EDIT_DISPATCH_ERROR);
      }
      output.push(`[konsol:${context}] ${source}`);
      await contexts[context].run(source, `console-${context}`);
    },
  });
  document.querySelector('#consoleToggle')?.addEventListener('click', () => {
    if (!dispatchAllowed) {
      panelEl.textContent = STUDIO_EDIT_DISPATCH_ERROR;
      document.body.dataset.studioError = STUDIO_EDIT_DISPATCH_ERROR;
      return;
    }
    diagnostics.toggle();
  });
  window.addEventListener('keydown', (event) => {
    const route = routeConsoleKey({
      code: event.code,
      consoleOpen: diagnostics.isOpen,
      formTarget: isFormTarget(event.target),
      repeat: event.repeat,
    });
    if (!dispatchAllowed
      && (route.route === 'toggle-console'
        || route.route === 'close-console')) {
      event.preventDefault();
      return;
    }
    if (route.route === 'toggle-console') {
      event.preventDefault();
      diagnostics.toggle();
    } else if (route.route === 'close-console') {
      event.preventDefault();
      diagnostics.close();
    }
  });
  // UserInputService + ContextActionService (slice18 ADR-0055):
  // input fisik host -> CAS priority/sink -> UIS, hasil sunk
  // menahan prompt/avatar/kamera core untuk input yang sama.
  renderer.wheelSuspended = dispatchAllowed;
  // Capture: editor TextBox stopPropagation keydown (ADR-0054)
  // supaya ketikan tidak jadi input game; UIS tetap harus
  // menerima Begin processed=true sebelum editor menelannya.
  window.addEventListener('keydown', (event) => {
    if (!dispatchAllowed || event.repeat) return;
    const route = routeConsoleKey({
      code: event.code,
      consoleOpen: diagnostics.isOpen,
      formTarget: isFormTarget(event.target),
      repeat: event.repeat,
    });
    const keyName = keyCodeName(event.code);
    if (!keyName || heldUserKeys.has(event.code)) return;
    // Ketik di TextBox game = UIS processed=true (CAS tidak
    // dipanggil); ketik di konsol/form host bukan input game.
    const textEditor = event.target instanceof HTMLElement
      && event.target.dataset.textEditor === '1';
    if (route.route !== 'game' && !textEditor) return;
    const pressToken = {
      keyName, state: 'held' as 'held' | 'released' | 'cancelled',
      generation: pressCancelGeneration,
      // Identitas Space renderer untuk penekanan ini
      // (handler renderer capture jalan lebih dulu).
      // Ketik di TextBox bukan press avatar: renderer
      // mengabaikan form target, jadi seq-nya basi milik
      // press lama dan tidak boleh dipakai ack ini.
      spaceSeq: event.code === 'Space' && !textEditor
        ? renderer.currentSpacePressSeq() : 0,
      // Pin target prompt SEKARANG, saat keydown fisik
      // (Dot PR85 88 P2-2): ack Pass belakangan hanya
      // mengaktifkan target ini sesudah revalidasi, bukan
      // prompt terdekat saat replay. Ketik TextBox tidak
      // memin apa pun.
      promptPin: textEditor
        ? null : promptOverlay.pinKeyTarget(event.code),
    };
    heldUserKeys.set(event.code, pressToken);
    void contexts.client.fireUserInput({
      phase: 'InputBegan', key: keyName, type: 'Keyboard',
      processed: textEditor,
    }).then(async (result) => {
      // Ack CAS penekanan yang dibatalkan blur/konsol
      // dibuang. Lepas normal sebelum ack bukan cancel
      // (loop4, kelas yang sama dengan pulsa gamepad):
      // Pass tetap melatch Space press ini / mengaktifkan
      // prompt yang dipin press ini berpasangan
      // keyDown+keyUp, Sink/processed tidak mengaktifkan
      // apa pun — dan sebelum ack ini avatar/prompt juga
      // belum bergerak untuk press ini (gate per press).
      if (pressToken.state === 'cancelled'
        || pressToken.generation !== pressCancelGeneration) {
        if (pressToken.spaceSeq > 0) {
          renderer.resolveSpacePress(pressToken.spaceSeq);
        }
      } else if (result.gameProcessed) {
        if (pressToken.spaceSeq > 0) {
          renderer.resolveSpacePress(pressToken.spaceSeq);
        }
        if (pressToken.state === 'held') {
          renderer.releaseKey(event.code);
        }
      } else {
        if (pressToken.spaceSeq > 0) {
          renderer.latchKeyboardJumpPulse(pressToken.spaceSeq);
        }
        if (pressToken.promptPin) {
          // Revalidasi pin sesudah dispatch CAS lewat jalur
          // bersama promptReplay (replikasi, snapshot server
          // lalu client terakhir, merge sepakat client,
          // Dot PR85 loop5 P2-1); hold dihitung mulai
          // replay, tanpa kredit interval pending (P2-2).
          // Kegagalan snapshot hanya melewatkan replay
          // prompt; keputusan Pass/lompat press ini yang
          // sudah diterima tidak ikut dibatalkan catch luar.
          try {
            await replayPinnedPromptAfterCas({
              contexts,
              overlay: promptOverlay,
              code: event.code,
              pinnedId: pressToken.promptPin,
              released: () => pressToken.state === 'released',
              // Cancel blur/konsol selama snapshot diambil
              // membatalkan replay press ini juga.
              isCancelled: () => pressToken.state === 'cancelled'
                || pressToken.generation !== pressCancelGeneration,
              spatial: () => ({
                avatar: controller.position,
                colliders: controller.colliders,
                camera: renderer.activeCamera,
                viewport: {
                  width: viewEl.clientWidth,
                  height: viewEl.clientHeight,
                },
              }),
            });
          } catch (error: unknown) {
            output.push(
              `[input] snapshot prompt ${keyName} gagal: ${
                error instanceof Error
                  ? error.message : String(error)}`);
            refreshInputSoon();
            return;
          }
        }
      }
      refreshInputSoon();
    }).catch((error: unknown) => {
      // Dispatch ack gagal = tidak ada keputusan Pass
      // untuk press ini: jangan lompat/prompt dari press
      // yang keputusannya tidak diketahui (lepas+tekan
      // lagi membuat press baru). Press lain tidak disentuh.
      output.push(
        `[input] ack CAS ${keyName} gagal: ${
          error instanceof Error ? error.message : String(error)}`);
      if (pressToken.spaceSeq > 0) {
        renderer.resolveSpacePress(pressToken.spaceSeq);
      }
    });
  }, true);
  window.addEventListener('keyup', (event) => {
    // Keyup selalu melepas tombol yang tercatat ditahan, walau
    // fokus sudah pindah ke konsol/form; tombol yang tidak
    // tercatat (ditekan di konsol) tidak menghasilkan InputEnded
    // yatim.
    const held = heldUserKeys.get(event.code);
    if (held) {
      held.state = 'released';
      heldUserKeys.delete(event.code);
      promptOverlay.keyUp(event.code);
      void contexts.client.fireUserInput({
        phase: 'InputEnded', key: held.keyName, type: 'Keyboard',
      });
      return;
    }
    if (diagnostics.isOpen || isFormTarget(event.target)) return;
    promptOverlay.keyUp(event.code);
  });
  viewEl.addEventListener('pointerdown', (event) => {
    if (!dispatchAllowed) return;
    const payload = pointerTracker.down({
      pointerId: event.pointerId, pointerType: event.pointerType,
      button: event.button, x: event.clientX, y: event.clientY,
    });
    if (!payload) return;
    // Identitas penekanan ini: Sink terlambat penekanan lama
    // tidak boleh membatalkan drag penekanan baru pointerId
    // sama (Dot PR85 P2).
    const pressId = pointerTracker.pressId(event.pointerId);
    // Capture MouseBehavior LockCenter/LockCurrentPosition:
    // gesture ini satu-satunya kesempatan meminta pointer lock.
    if (inputSnapshotCache
      && cursorDecision(inputSnapshotCache).pointerLock
      && !document.pointerLockElement) {
      try {
        void viewEl.requestPointerLock();
      } catch { /* browser menolak: cursor tetap none */ }
    }
    void contexts.client.fireUserInput(payload).then((result) => {
      if (result.sunk && pressId !== null
        && pointerTracker.isCurrentPress(event.pointerId, pressId)) {
        renderer.cancelPointerDrag(event.pointerId);
      }
      refreshInputSoon();
    });
  });
  let pendingMouseMove: ReturnType<PointerTracker['move']> | null =
    null;
  let mouseMoveQueued = false;
  viewEl.addEventListener('pointermove', (event) => {
    if (!dispatchAllowed) return;
    // Edge chord mouse (Dot PR129 R1): tombol kedua yang
    // ditekan/dilepas selagi tombol pertama ditahan tidak
    // menghasilkan pointerdown/up, hanya mask buttons
    // berubah pada move ini. Tombol GUI sudah dicatat
    // external lewat onGuiPointer sebelum bubble ke sini.
    for (const payload of pointerTracker.syncButtons({
      pointerId: event.pointerId,
      pointerType: event.pointerType, buttons: event.buttons,
      x: event.clientX, y: event.clientY,
    })) {
      void contexts.client.fireUserInput(payload);
    }
    // Pointer lock nyata: clientX/Y diam, delta dari
    // movementX/Y diakumulasi ke posisi virtual tracker.
    const locked = document.pointerLockElement === viewEl;
    const payload = pointerTracker.move({
      pointerId: event.pointerId, pointerType: event.pointerType,
      x: locked
        ? (pointerTracker.hoverX ?? event.clientX)
          + event.movementX
        : event.clientX,
      y: locked
        ? (pointerTracker.hoverY ?? event.clientY)
          + event.movementY
        : event.clientY,
    });
    if (payload.type === 'Touch') {
      void contexts.client.fireUserInput(payload);
      return;
    }
    // MouseMovement di-coalesce per frame: delta diakumulasi
    // supaya total gerakan tidak hilang, dispatch tidak banjir.
    if (pendingMouseMove) {
      payload.dx = (payload.dx ?? 0) + (pendingMouseMove.dx ?? 0);
      payload.dy = (payload.dy ?? 0) + (pendingMouseMove.dy ?? 0);
    }
    pendingMouseMove = payload;
    if (!mouseMoveQueued) {
      mouseMoveQueued = true;
      requestAnimationFrame(() => {
        mouseMoveQueued = false;
        const latest = pendingMouseMove;
        pendingMouseMove = null;
        if (latest) void contexts.client.fireUserInput(latest);
      });
    }
  });
  const pointerRelease = (event: PointerEvent, cancelled: boolean) => {
    if (!dispatchAllowed) return;
    for (const payload of pointerTracker.up({
      pointerId: event.pointerId, x: event.clientX,
      y: event.clientY, cancelled,
      button: event.button, buttons: event.buttons,
    })) {
      void contexts.client.fireUserInput(payload);
    }
  };
  viewEl.addEventListener('pointerup', (event) => {
    pointerRelease(event, false);
  });
  viewEl.addEventListener('pointercancel', (event) => {
    pointerRelease(event, true);
  });
  viewEl.addEventListener('wheel', (event) => {
    if (!dispatchAllowed) return;
    const wheel = wheelPayload({
      deltaY: event.deltaY, deltaMode: event.deltaMode,
      x: event.clientX, y: event.clientY,
    });
    void contexts.client.fireUserInput(wheel).then((result) => {
      // Zoom core hanya bila tidak Sink, unit sama dengan
      // UIS (ternormalisasi deltaMode), bukan deltaY mentah.
      if (!result.sunk) renderer.zoomBy(-(wheel.z ?? 0) * 100);
      refreshInputSoon();
    });
  }, { passive: true });
  viewEl.addEventListener('contextmenu', (event) => {
    if (dispatchAllowed) event.preventDefault();
  });
  // Gamepad: event connect/disconnect + polling diff tracker.
  const gamepadSnapshots = (): Array<GamepadSnapshot | null> =>
    typeof navigator.getGamepads === 'function'
      ? [...navigator.getGamepads()].map((pad) => pad && {
        index: pad.index, connected: pad.connected,
        buttons: pad.buttons.map((b) => ({
          pressed: b.pressed, value: b.value,
        })),
        axes: [...pad.axes],
      })
      : [];
  window.addEventListener('gamepadconnected', (event) => {
    if (!dispatchAllowed) return;
    void contexts.client.setGamepadConnected(
      `Gamepad${event.gamepad.index + 1}`, true)
      .then(refreshInputSoon);
  });
  window.addEventListener('gamepaddisconnected', (event) => {
    if (!dispatchAllowed) return;
    // Pagar poll in-flight + reset pad ini saja (Dot PR85
    // loop2 P2): Luau hanya Cancel pad yang putus, jadi
    // state terkirim + Sink pad lain dipertahankan — pad
    // bertahan yang dilepas sebelum poll berikut tetap
    // menerima End tepat sekali, yang masih ditahan tidak
    // Begin ulang. Reconnect pad ini dengan ButtonA masih
    // ditahan merekonsiliasi Begin baru, bukan jump dari
    // Sink basi. Pulsa lompat belum terbit milik pad yang
    // putus ikut dibuang invalidatePad (loop3 P2-2), dan
    // pulsa yang sudah terbit ke latch renderer dibatalkan
    // per pemilik di bawah (loop4) — movement survivors
    // tidak melompat dari pad yang sudah disconnect,
    // sedangkan latch pulsa pad bertahan tidak disentuh
    // publish survivors itu dan tetap dikonsumsi tick
    // tepat sekali.
    // Gerak avatar dari pad yang bertahan dihitung ulang
    // segera (tanpa pad putus), bukan dinetralkan buta
    // sampai poll berikutnya. Handler produksi diekstrak
    // ke hostInput supaya regresi menjalankannya persis.
    const survivors = gamepadSnapshots().map((pad) =>
      pad && pad.index !== event.gamepad.index ? pad : null);
    handleGamepadDisconnect(
      gamepadPoll, renderer, event.gamepad.index, survivors);
    void contexts.client.setGamepadConnected(
      `Gamepad${event.gamepad.index + 1}`, false)
      .then(refreshInputSoon);
  });
  if (dispatchAllowed
    && typeof navigator.getGamepads === 'function') {
    let polling = false;
    // Keputusan Sink bertahan selama kontrol ditahan, bukan
    // hanya poll saat payload berubah (Sol P2); pagar
    // generasi di GamepadPollState (Dot PR85 P2).
    window.setInterval(() => {
      if (polling || diagnostics.isOpen || document.hidden
        || !document.hasFocus()) return;
      const pads = gamepadSnapshots();
      // Poll kosong tetap rekonsiliasi tracker (disconnect
      // tanpa event): End tombol ditahan + avatar netral.
      polling = true;
      const poll = gamepadPoll.beginPoll(pads);
      void (async () => {
        try {
          for (const payload of poll.payloads) {
            // Blur/disconnect di tengah poll meng-invalidate
            // generasi: payload sisa tidak di-dispatch poll
            // ini (pad bertahan: pending poll berikut).
            if (!gamepadPoll.isCurrent(poll.generation)) return;
            const result =
              await contexts.client.fireUserInput(payload);
            if (!gamepadPoll.recordResult(
              poll.generation, payload, result.sunk)) {
              // Ack basi payload ter-dispatch pad bertahan
              // sudah direkonsiliasi recordResult: terbitkan
              // gerak dari state terkirim terbaru sekarang,
              // jangan tunggu poll berikut (Begin Pass yang
              // dilepas sebelum poll berikut tetap jump).
              // Generasi lama tetap tidak dispatch payload
              // sisa. Blur/konsol/hidden: gerak tidak
              // dihidupkan lagi.
              if (!diagnostics.isOpen && !document.hidden
                && document.hasFocus()) {
                const move = gamepadPoll.movement(
                  gamepadPoll.generation, gamepadSnapshots());
                if (move) renderer.setGamepadInput(move);
              }
              return;
            }
          }
          const move = gamepadPoll.movement(poll.generation, pads);
          if (move) renderer.setGamepadInput(move);
        } finally {
          polling = false;
        }
      })();
    }, 50);
  }
  window.addEventListener('blur', () => {
    releaseActiveKeys();
    if (dispatchAllowed) {
      void contexts.client.setWindowFocused(false);
    }
  });
  window.addEventListener('focus', () => {
    if (dispatchAllowed) {
      void contexts.client.setWindowFocused(true);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!dispatchAllowed) return;
    if (document.hidden) {
      releaseActiveKeys();
      void contexts.client.setWindowFocused(false);
    } else {
      void contexts.client.setWindowFocused(true);
    }
  });
  let promptEntries: PromptEntry[] = [];
  // Cache atribut Player untuk telemetry proof (refresh bersama
  // snapshot HUD/prompt <=4x/detik). Server = otoritatif in-process;
  // client = cermin yang dilihat HUD. Keduanya dilabeli eksplisit.
  let playerAttributesServer: Record<string, string | number | boolean> = {};
  let playerAttributesClient: Record<string, string | number | boolean> = {};
  const applyLayers = ({ layers, target }: ReturnType<typeof resolveLayers>) => {
    renderer.setAvatarVisible(layers.avatar);
    renderer.setPostEnabled(layers.post);
    renderer.setFogMode(layers.fog);
    hud.setAerialLabelsEnabled(layers.labelOverlay);
    hud.setScreenVisible(layers.hud);
    hud.setWorldLabelsVisible(
      worldGuiMode === 'dom' && layers.billboards !== 'off', target?.ids, target?.guiAncestorIds);
    renderer.setDecalLayers({ enabled: layers.billboards !== 'off', subtree: target?.ids });
    renderer.setWorldGuiLayers({
      enabled: worldGuiMode === '3d' && layers.billboards !== 'off',
      subtree: target?.ids, guiAncestors: target?.guiAncestorIds,
    });
    promptOverlay.setVisible(layers.prompts);
  };
  applyLayers(visibility);
  // Sama untuk frame biasa dan shot frozen (dt=0): hanya layer
  // terlihat yang boleh menggeser label berikutnya. Frame
  // dt>0 meneruskan timestamp batas frame yang menghasilkan
  // dt: clamp frame pertama hold memakai ujung itu, bukan
  // jam sesudah proyeksi (Dot PR85 loop7 P2-1, anti-overlap
  // kredit antar frame).
  const projectOverlays = (dt: number, frameTimestampMs?: number) => {
    const viewport = { width: viewEl.clientWidth, height: viewEl.clientHeight };
    const screenRects = hud.screenRects();
    const promptRects = promptOverlay.update(
      promptEntries, controller.position, renderer.activeCamera,
      viewport, controller.colliders, dt, screenRects,
      frameTimestampMs,
    );
    hud.updateProjection(renderer.activeCamera, viewport, [
      ...screenRects, ...promptRects,
    ], controller.colliders);
    hud.updateAerial(renderer.activeCamera, viewport);
  };
  let hudRefreshQueued: Promise<void> | null = null;
  let hudRefreshAgain = false;
  let hudSnapshotComplete = false;
  let lastHudRefresh = 0;
  let hudRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const refreshHudNow = () => {
    // Dirty yang datang saat refresh berjalan tidak boleh
    // tertelan (B1): tandai dan ulangi sekali sesudahnya,
    // supaya prompt yang server pindahkan/destroy di tengah
    // hold benar-benar hilang dari pilihan overlay.
    if (hudRefreshQueued) {
      hudRefreshAgain = true;
      return hudRefreshQueued;
    }
    hudRefreshQueued = (async () => {
      try {
        do {
          hudRefreshAgain = false;
          const snapshot = await contexts.client.guiSnapshot();
          const world3d = worldGuiMode === '3d';
          if (world3d) renderer.syncWorldGui(snapshot.world, bridge.guiWorldOverrides);
          // Overlay aerial butuh entries sign walau sign digambar 3D.
          hud.setAerialEntries(snapshot.world, bridge.guiWorldOverrides);
          hud.update(world3d ? { screen: snapshot.screen, world: [] } : snapshot, {
            width: viewEl.clientWidth, height: viewEl.clientHeight,
          }, bridge.guiWorldOverrides);
          if (captureMode) {
            renderer.renderOnce();
            await Promise.all([renderer.whenWorldGuiReady(), renderer.whenDecalReady()]);
            renderer.renderOnce();
          }
          const [serverPrompts, clientPrompts, serverAttrs, clientAttrs] =
            await Promise.all([
              contexts.server.promptSnapshot(),
              contexts.client.promptSnapshot(),
              contexts.server.playerAttributes(),
              contexts.client.playerAttributes(),
            ]);
          playerAttributesServer = serverAttrs;
          playerAttributesClient = clientAttrs;
          // Server otoritatif prompt bundle; salinan client
          // bundle dibuang (B1), runtime client tetap tampil.
          promptEntries = mergePromptEntries(serverPrompts, clientPrompts);
          projectOverlays(0);
        } while (hudRefreshAgain);
        hudSnapshotComplete = true;
      } finally {
        hudRefreshQueued = null;
      }
    })();
    return hudRefreshQueued;
  };
  // Throttle snapshot HUD/prompt maks 4x/detik (T11 perf: snapshot
  // GUI Desa besar; tween HUD sedikit kurang halus = degradasi
  // kualitas yang diizinkan, state quest tetap akurat <=250ms).
  const refreshHud = () => {
    if (studioEditing) return; // HUD game tidak tampil di Edit
    const wait = 250 - (performance.now() - lastHudRefresh);
    if (wait <= 0) {
      lastHudRefresh = performance.now();
      refreshHudNow();
    } else if (!hudRefreshTimer) {
      hudRefreshTimer = setTimeout(() => {
        hudRefreshTimer = null;
        lastHudRefresh = performance.now();
        refreshHudNow();
      }, wait);
    }
  };
  bridge.onGuiDirty = () => {
    refreshHud();
    refreshInputSoon();
  };
  // V9: resize view (jendela/panel) -> viewport Luau diperbarui
  // (sinyal AbsoluteSize fire, layout responsif jalan lagi)
  // lalu HUD di-refresh dengan ukuran yang sama.
  let lastGuiViewport = {
    width: viewEl.clientWidth, height: viewEl.clientHeight,
  };
  const syncGuiViewport = () => {
    const width = viewEl.clientWidth;
    const height = viewEl.clientHeight;
    if (width > 0 && height > 0 &&
        (width !== lastGuiViewport.width ||
          height !== lastGuiViewport.height)) {
      lastGuiViewport = { width, height };
      void contexts.setGuiViewport(width, height)
        .then(() => refreshHud());
    } else {
      refreshHud();
    }
  };
  window.addEventListener('resize', syncGuiViewport);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(syncGuiViewport).observe(viewEl);
  }
  panelEl.textContent = 'konteks siap, sinkron avatar…';
  await bridge.syncInitial();
  panelEl.textContent = studioEditing
    ? 'studio Edit: script tidak dijalankan'
    : 'menjalankan script bundle…';
  const scriptsRun = !studioEditing;
  if (scriptsRun) await contexts.runBundleScripts();
  // Binding/capture yang dibuat script awal harus langsung
  // tercermin di cursor/dataset host, bukan menunggu input.
  refreshInputSoon();
  if (isSpikeGame && !studioEditing) {
  // Demo world mutation dari server Luau: prompt -> tween pad.
  await contexts.server.run(
    `
    local pad = workspace.CoinPad
    local TweenService = game:GetService("TweenService")
    pad:FindFirstChildOfClass("ProximityPrompt").Triggered:Connect(function()
      TweenService:Create(pad, TweenInfo.new(0.6, Enum.EasingStyle.Quad,
        Enum.EasingDirection.Out),
        { Position = pad.Position + Vector3.new(0, 2, 0),
          Color = Color3.new(0.2, 1, 0.3) }):Play()
    end)
    `,
    't08-demo-server',
  );
  // Demo NPC T10: Model + Humanoid patroli Humanoid:MoveTo.
  await contexts.server.run(
    `
    local npc = Instance.new("Model")
    npc.Name = "PatrolNpc"
    local humanoid = Instance.new("Humanoid")
    humanoid.WalkSpeed = 8
    humanoid.Parent = npc
    local hrp = Instance.new("Part")
    hrp.Name = "HumanoidRootPart"
    hrp.Size = Vector3.new(2, 2, 1)
    hrp.Position = Vector3.new(10, 3, -6)
    hrp.Color = Color3.fromRGB(59, 130, 246)
    hrp.CanCollide = false
    hrp.Parent = npc
    local head = Instance.new("Part")
    head.Name = "Head"
    head.Size = Vector3.new(1.2, 1.2, 1.2)
    head.Position = Vector3.new(10, 4.6, -6)
    head.Color = Color3.fromRGB(245, 205, 48)
    head.CanCollide = false
    head.Parent = npc
    npc.PrimaryPart = hrp
    npc.Parent = workspace
    local points = { Vector3.new(-10, 3, -6), Vector3.new(10, 3, -6) }
    local index = 1
    humanoid.MoveToFinished:Connect(function(reached)
      print("[T10] NPC MoveToFinished " .. tostring(reached))
      index = index % #points + 1
      humanoid:MoveTo(points[index])
    end)
    humanoid:MoveTo(points[index])
    print("[T10] NPC patroli mulai")
    `,
    't10-demo-npc',
  );
  await contexts.client.run(
    `
    local Players = game:GetService("Players")
    local TweenService = game:GetService("TweenService")
    local hudGui = Players.LocalPlayer:WaitForChild("PlayerGui"):WaitForChild("SpikeHud")
    local label = hudGui:WaitForChild("ScoreLabel")
    local button = Instance.new("TextButton")
    button.Name = "ClickButton"
    button.Text = "Klik +1"
    button.Position = UDim2.new(0, 16, 0, 76)
    button.Size = UDim2.new(0, 220, 0, 44)
    button.BackgroundColor3 = Color3.fromRGB(37, 99, 235)
    button.TextColor3 = Color3.new(1, 1, 1)
    button.TextSize = 20
    button.Parent = hudGui
    local corner = Instance.new("UICorner")
    corner.CornerRadius = UDim.new(0, 12)
    corner.Parent = button
    local clicks = 0
    button.MouseButton1Click:Connect(function()
      clicks += 1
      label.Text = "Klik: " .. tostring(clicks)
      print("[T09] tombol diklik " .. tostring(clicks))
      TweenService:Create(button, TweenInfo.new(0.35, Enum.EasingStyle.Quad,
        Enum.EasingDirection.Out),
        { BackgroundColor3 = Color3.fromRGB(22, 163, 74) }):Play()
    end)
    local image = Instance.new("ImageLabel")
    image.Name = "BadgeImage"
    image.Image = "rbxassetid://123456789"
    image.Position = UDim2.new(1, -116, 0, 16)
    image.Size = UDim2.new(0, 100, 0, 64)
    image.BackgroundTransparency = 1
    image.Parent = hudGui
    local billboard = Instance.new("BillboardGui")
    billboard.Name = "PadBillboard"
    billboard.Size = UDim2.new(0, 180, 0, 44)
    billboard.StudsOffset = Vector3.new(0, 3.5, 0)
    billboard.MaxDistance = 120
    billboard.Parent = workspace:WaitForChild("CoinPad")
    local billLabel = Instance.new("TextLabel")
    billLabel.Name = "PadLabel"
    billLabel.Text = "CoinPad"
    billLabel.Size = UDim2.new(1, 0, 1, 0)
    billLabel.BackgroundColor3 = Color3.fromRGB(17, 24, 39)
    billLabel.BackgroundTransparency = 0.25
    billLabel.TextColor3 = Color3.new(1, 1, 1)
    billLabel.TextSize = 20
    billLabel.Parent = billboard
    `,
    't09-demo-client',
  );
  }
  if (studioOn && studioModel) {
    let shell: StudioShell;
    const enqueueRefresh = createSerialRefresh(
      async (snapshot: PlaytestBundle) => {
        controller = await renderer.refreshPlayable(snapshot);
        renderer.setInputSuspended(studioEditing);
        document.body.dataset.studioInstances =
          String(snapshot.instances.length);
        document.body.dataset.studioColliders =
          String(controller.colliders.length);
      },
      (err) => {
        // Refresh reject tidak meracuni edit berikutnya.
        shell.setError('Refresh scene edit gagal: '
          + (err instanceof Error ? err.message : String(err))
          + ' — edit berikutnya mencoba lagi.');
      },
    );
    let scriptEditor: StudioScriptEditor | null = null;
    const reloadIfPersisted = (mode: 'edit' | 'play') => {
      // Guard batas bersama SEMUA jalur Play/Stop/Restart
      // (toolbar shell, tombol/Ctrl+Enter editor; Dot PR#39
      // loop1): transaksi drag aktif atau draft script
      // rejected = navigasi ditahan, persist tidak jalan,
      // draft/transaksi tidak dibuang diam-diam.
      const dragBlock = studioTransitionBlock(
        studioModel!.inTransaction);
      if (dragBlock) {
        shell.setError(dragBlock);
        return;
      }
      // S3: draft script ter-commit dulu sebelum Play/Restart,
      // jadi yang dieksekusi WASM persis teks di editor.
      if (mode === 'play' && scriptEditor) {
        const draftBlock = studioTransitionBlock(
          false, scriptEditor.flush());
        if (draftBlock) {
          shell.setError(draftBlock);
          return;
        }
      }
      const previousMode = studioMode;
      studioMode = mode;
      const result = persistStudio();
      if (!result.ok) {
        // Persist gagal: JANGAN reload, edit akan hilang.
        // Mode kembali ke mode SEBELUMNYA (Restart dari Play
        // tetap Play, bukan jatuh ke Edit).
        studioMode = previousMode;
        shell.setError(result.error);
        return;
      }
      shell.setError(null);
      // Reload Play/Stop tetap di bundle terpaku sesi ini:
      // URL dipastikan membawa pin bundleId sumber, jadi load
      // berikutnya fetch by-id yang sama walau latest server
      // sudah pindah selama Edit (fix Dot PR#37 loop3).
      const pin = document.body.dataset.studioPin;
      if (pin && isBundleId(pin)) {
        location.href = studioPinUrl(
          location.href, pin,
          document.body.dataset.studioSourcePin);
      } else {
        location.reload();
      }
    };
    // S4 save-back/export: guard yang sama dengan Play (drag
    // aktif / draft script rejected = tahan), lalu bundle edit
    // dikirim ke server lokal untuk ekspor Rojo+Lune +
    // verifikasi round-trip. Download = file ke browser;
    // save = konfirmasi eksplisit, source lama di-backup server.
    const runSaveBack = async (
      format: SaveBackFormat, mode: SaveBackMode,
    ) => {
      if (!saveBackTarget) {
        shell.setError('Export/save-back butuh bundle server '
          + '(?place=<Nama>); bundle lokal tidak punya source '
          + 'di server.');
        return;
      }
      const block = studioTransitionBlock(
        studioModel!.inTransaction,
        scriptEditor?.flush());
      if (block) {
        shell.setError(block);
        return;
      }
      if (mode === 'save' && !window.confirm(
        `Save-back ${saveBackTarget.place}.rbxl ke source server? `
        + 'Source lama di-backup ke .roplay-backups/, '
        + 'tidak ada auto-publish.')) {
        return;
      }
      shell.setError(null);
      shell.setNotice(`Export .${format} + verifikasi round-trip…`);
      try {
        const result = await requestSaveBack({
          ...saveBackTarget,
          format,
          mode,
          bundle: structuredClone(studioModel!.bundle),
        });
        if (result.kind === 'download') {
          const url = URL.createObjectURL(new Blob(
            [result.bytes], { type: 'application/octet-stream' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = result.filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          document.body.dataset.studioExport =
            `${result.filename}:${result.bytes.byteLength}`;
          shell.setNotice(
            `Export ${result.filename} terverifikasi round-trip `
            + `(${result.instances} instance, ${result.scripts} `
            + `script, ${result.warnings} warning).`);
        } else {
          document.body.dataset.studioExport =
            `${result.report.savedFile}:${result.report.bytes ?? 0}`;
          shell.setNotice(
            `Save-back ${result.report.savedFile} terverifikasi `
            + `round-trip (${result.report.instances} instance, `
            + `${result.report.warnings.length} warning; backup: `
            + `${result.report.backups?.join(', ') || '-'}).`);
        }
      } catch (err) {
        shell.setNotice(null);
        shell.setError(err instanceof Error ? err.message : String(err));
      }
    };
    // S2: gizmo 3D + editor layout UI. Seleksi (Explorer/klik
    // scene/klik kotak UI) selalu sinkron ke gizmo+highlight;
    // drag gizmo menulis model (snap di model) lalu scene+
    // collider disinkron live tanpa rebuild — nilai yang sama
    // di bundle/scene/collider, bentuk tidak drift.
    let guiEditor: StudioGuiEditor | null = null;
    const syncStudioSelection = () => {
      const selected = studioModel!.selected;
      const transform = studioEditing
        ? readPartTransform(selected) : null;
      renderer.setStudioGizmo(
        studioEditing,
        transform && selected
          ? { id: selected.id, transform } : null,
        shell.gizmoMode, shell.snap,
      );
      document.body.dataset.studioGizmoMode = shell.gizmoMode;
      document.body.dataset.studioSnap = shell.snap.enabled ? '1' : '0';
      document.body.dataset.studioSelectedTransform = transform
        ? JSON.stringify(transform) : '';
      guiEditor?.setSnapPixels(
        shell.snap.enabled ? shell.snap.guiPixels : 0);
      if (studioEditing) guiEditor?.render();
      // S3: script terpilih membuka editor, seleksi lain tutup.
      if (studioEditing) scriptEditor?.syncWithSelection();
    };
    shell = new StudioShell(viewEl, studioModel, studioMode, {
      onEdit: () => {
        const result = persistStudio();
        shell.setError(result.ok ? null : result.error);
        void enqueueRefresh(structuredClone(studioModel!.bundle))
          .then(() => syncStudioSelection());
        if (studioEditing) guiEditor?.render();
        // Undo/redo/hapus dari luar editor: source dimuat ulang
        // atau editor tutup bila script-nya hilang.
        scriptEditor?.reloadFromModel();
      },
      onPlay: () => reloadIfPersisted('play'),
      onStop: () => reloadIfPersisted('edit'),
      onRestart: () => reloadIfPersisted('play'),
      onSelectionChange: () => syncStudioSelection(),
      onGizmoChange: () => syncStudioSelection(),
      canSaveBack: saveBackTarget !== null,
      onExport: (format) => { void runSaveBack(format, 'download'); },
      onSaveBack: () => { void runSaveBack('rbxl', 'save'); },
    });
    const gizmoParam = params.get('gizmo');
    if (gizmoParam === 'rotate' || gizmoParam === 'scale'
      || gizmoParam === 'translate') {
      shell.gizmoMode = gizmoParam as GizmoMode;
    }
    if (params.get('snap') === '0') {
      shell.snap = { ...shell.snap, enabled: false };
    }
    if (studioEditing) {
      // Drag berpemilik (fix Dot PR#38 loop1): owner gizmo/gui
      // yang membuka transaksi yang commit/cancel; drag kedua
      // ditolak, operasi editor lain diblokir model+shell.
      let guiDragOwner: string | null = null;
      let gizmoDragOwner: string | null = null;
      const finishDragUi = () => {
        const result = persistStudio();
        shell.setError(result.ok ? null : result.error);
        shell.render();
        syncStudioSelection();
      };
      guiEditor = new StudioGuiEditor(viewEl, studioModel, {
        onSelect: (id) => {
          if (!studioModel!.select(id)) return;
          shell.render();
          syncStudioSelection();
        },
        onDragStart: (id) => {
          const owner = `gui:${id}`;
          if (!studioModel!.beginTransaction(owner)) return false;
          guiDragOwner = owner;
          shell.render();
          return true;
        },
        onDragChange: (id, position, size) => {
          if (!guiDragOwner) return;
          studioModel!.applyGuiLayout(id, position, size);
          document.body.dataset.studioGuiLayout = JSON.stringify(
            { id, position, size });
        },
        onDragEnd: (cancelled) => {
          if (!guiDragOwner) return;
          if (cancelled) {
            studioModel!.cancelTransaction(guiDragOwner);
          } else {
            studioModel!.endTransaction(guiDragOwner);
          }
          guiDragOwner = null;
          finishDragUi();
        },
      });
      renderer.onStudioPick = (id) => {
        if (!studioModel!.select(id)) return;
        shell.render();
        syncStudioSelection();
      };
      renderer.onStudioTransform = (id, transform, phase, mode) => {
        if (phase === 'start') {
          const owner = `gizmo:${id}`;
          gizmoDragOwner = studioModel!.beginTransaction(owner)
            ? owner : null;
          if (gizmoDragOwner) shell.render();
          return;
        }
        if (!gizmoDragOwner) return;
        if (phase === 'cancel') {
          // Model kembali ke sebelum drag; scene+collider
          // dibangun ulang dari bundle hasil restore.
          studioModel!.cancelTransaction(gizmoDragOwner);
          gizmoDragOwner = null;
          void enqueueRefresh(structuredClone(studioModel!.bundle))
            .then(() => syncStudioSelection());
          finishDragUi();
          return;
        }
        const applied = studioModel!.applyTransform(
          id, transform, shell.snap, mode);
        if (applied) {
          renderer.syncStudioTransform(
            studioModel!.bundle, id, applied);
          document.body.dataset.studioSelectedTransform =
            JSON.stringify(applied);
          document.body.dataset.studioColliders =
            String(controller.colliders.length);
        }
        if (phase === 'end') {
          studioModel!.endTransaction(gizmoDragOwner);
          gizmoDragOwner = null;
          finishDragUi();
        }
      };
      // S3 script editor: commit = persist saja (source tidak
      // mengubah scene/collider), Play flush+reload clone,
      // cek sintaks compile-only di engine WASM (tidak jalan),
      // undo/redo model kanonis.
      scriptEditor = new StudioScriptEditor(viewEl, studioModel, {
        onCommit: () => {
          const result = persistStudio();
          shell.setError(result.ok ? null : result.error);
          shell.render();
        },
        onPlay: () => reloadIfPersisted('play'),
        onCheckSyntax: (id, source) =>
          contexts.server.checkScriptSyntax(source, id),
        onUndo: () => {
          if (!studioModel!.undo()) return false;
          shell.notifyEdit();
          return true;
        },
        onRedo: () => {
          if (!studioModel!.redo()) return false;
          shell.notifyEdit();
          return true;
        },
      });
      syncStudioSelection();
    }
    studioShell = shell;
    // S3 gate: error compile script saat Play tampil jelas di
    // toolbar shell (nama + pesan), shell/player tidak mati —
    // script lain tetap jalan (isolasi per-script T11), detail
    // lengkap di konsol diagnostik F2.
    if (studioMode === 'play') {
      const errors = contexts.scriptErrors();
      document.body.dataset.studioScriptErrors = String(errors.length);
      if (errors.length) {
        shell.setError('Script error: ' + errors.map((e) =>
          `${e.instanceId.split('/').pop()}: ${e.message}`).join(' · '));
      }
    }
    if (pendingStudioBundleNotice) {
      shell.setNotice(pendingStudioBundleNotice);
    }
    document.body.dataset.studioInstances =
      String(studioModel.bundle.instances.length);
    document.body.dataset.studioColliders =
      String(controller.colliders.length);
    if (studioEditing) {
      window.addEventListener('keydown', (event) => {
        if (isFormTarget(event.target)) return;
        // Selama drag: shortcut editor diblokir; Escape
        // membatalkan drag gizmo (cancel owner, bukan commit).
        if (studioModel!.inTransaction) {
          if (event.code === 'Escape') renderer.cancelStudioDrag();
          return;
        }
        const mod = event.ctrlKey || event.metaKey;
        if (mod && event.code === 'KeyZ' && !event.shiftKey) {
          event.preventDefault();
          if (studioModel!.undo()) shell.notifyEdit();
        } else if ((mod && event.code === 'KeyY')
          || (mod && event.shiftKey && event.code === 'KeyZ')) {
          event.preventDefault();
          if (studioModel!.redo()) shell.notifyEdit();
        } else if (event.code === 'Digit1') {
          shell.gizmoMode = 'translate'; shell.render();
          syncStudioSelection();
        } else if (event.code === 'Digit2') {
          shell.gizmoMode = 'rotate'; shell.render();
          syncStudioSelection();
        } else if (event.code === 'Digit3') {
          shell.gizmoMode = 'scale'; shell.render();
          syncStudioSelection();
        } else if (event.code === 'KeyG') {
          shell.snap = { ...shell.snap, enabled: !shell.snap.enabled };
          shell.render();
          syncStudioSelection();
        } else if (event.code === 'Delete' && studioModel!.selectedId) {
          if (studioModel!.deleteInstance(studioModel!.selectedId)) {
            shell.notifyEdit();
          }
        }
      });
    }
  }
  if (!studioEditing) {
    if (captureMode) await refreshHudNow();
    else refreshHud();
  }
  window.__playtest = {
    state: () => renderer.playableState(),
    controller,
    camera: renderer.thirdPerson,
    bridge,
    contexts,
    hud,
    prompts: promptOverlay,
    diagnostics,
    scoreText: async () => {
      const snapshot = await contexts.client.guiSnapshot();
      const find = (nodes: typeof snapshot.screen): string => {
        for (const node of nodes) {
          if (node.name === 'ScoreLabel') return String(node.props.Text ?? '');
          const inner = find(node.children);
          if (inner) return inner;
        }
        return '';
      };
      return find(snapshot.screen);
    },
    hudTexts: async () => {
      const snapshot = await contexts.client.guiSnapshot();
      const texts: string[] = [];
      const walk = (nodes: typeof snapshot.screen) => {
        for (const node of nodes) {
          const text = node.props.Text;
          if (typeof text === 'string' && text !== '') texts.push(text);
          walk(node.children);
        }
      };
      walk(snapshot.screen);
      walk(snapshot.world);
      return texts;
    },
    telemetry: () => contexts.telemetry(),
    scriptErrors: () => contexts.scriptErrors(),
    output: () => [...output],
    snapshotPng: () => renderer.snapshotPng(),
  };

  // MCP capture contract (ADR-0032): permukaan kecil stabil
  // untuk warm tab headless; bukan API gameplay/script game.
  const captureState = (): Record<string, unknown> => {
    const renderStats = renderer.renderStats();
    return {
      ready: document.body.dataset.ready ?? null,
      captureMode,
      ...visibility.layers,
      targetPath: visibility.target?.id ?? null,
      captureError: document.body.dataset.captureError ?? null,
      characterControl: captureMode ? 'disabled' : 'enabled',
      simulation: captureMode ? 'frozen-after-load' : 'running',
      gameName: bundle.meta.gameName,
      bundleId: document.body.dataset.bundleId || parityBundleId,
      place: document.body.dataset.place || placeParam,
      instances: report.total,
      rendered: report.rendered,
      colliders: controller.colliders.length,
      camera: renderer.freeCamSpec,
      shadows: renderer.shadowsEnabled,
      quality: renderStats.quality,
      renderStats,
      qualityError: document.body.dataset.qualityError ?? null,
      state: renderer.playableState(),
      worldGui: { mode: worldGuiMode, ...renderer.worldGuiStats() },
      fogRange: renderer.fogState,
      aerialLabels: hud.aerialReport(),
      decal: renderer.decalStats(),
      effects: renderer.effectsStats(),
      meshes: renderer.meshStats(),
      sounds: renderer.soundStats(),
      animations: renderer.animationStats(),
      physics: renderer.physicsStats(),
      avatarRig: renderer.avatarRigInfo(),
      playerRigType: renderer.avatarRigInfo()?.rigType ?? report.playerRigType,
    };
  };
  window.__ROPLAY_CAPTURE__ = {
    measureFps: (options) => renderer.measureFps(options),
    whenReady: async () => {
      // API dipasang sebelum ready=1; tunggu dua frame supaya
      // HUD projection pertama selesai.
      await new Promise((resolvePromise) => {
        requestAnimationFrame(() => requestAnimationFrame(resolvePromise));
      });
      return captureState();
    },
    ...createCaptureEntrypoints({
      instances: bundle.instances,
      applySpec: (spec) => {
        visibility = resolveLayers(mergeCaptureOptions(urlOptions, spec));
        applyLayers(visibility);
        renderer.setFreeCam({
          position: spec.position, lookAt: spec.lookAt,
          fov: spec.fov ?? 70,
        });
        renderer.setShadowsEnabled(spec.shadows ?? false);
        document.body.dataset.freecam = JSON.stringify(renderer.freeCamSpec);
      },
      waitReady: async (signal) => {
        await Promise.all([renderer.whenWorldGuiReady(signal), renderer.whenDecalReady(signal)]);
      },
      render: () => { renderer.renderOnce(); projectOverlays(0); },
      captureState,
    }),
    getOverlapReport: () => worldGuiMode === '3d' ? renderer.worldGuiOverlapReport() : hud.overlapReport(),
    getErrors: () => ({
      scriptErrors: contexts.scriptErrors(),
      telemetry: contexts.telemetry(),
      output: [...output].slice(-20),
      failedAssets: bundle.assets.filter((a) => a.placeholder).slice(0, 20),
      warningCount: bundle.warnings?.length ?? 0,
      warnings: (bundle.warnings ?? []).slice(0, 5),
    }),
    getState: captureState,
  };

  let scoreLine = isSpikeGame
    ? 'T10 prompt+NPC: label = Skor: 0'
    : `T11 ${bundle.meta.gameName}: scriptErrors=${contexts.scriptErrors().length}`;
  let frameInFlight = false;
  let accumulated = 0;
  renderer.externalFrame = (dt, input) => {
    // Studio Edit: simulasi Luau/bridge tidak maju, state edit
    // tidak dikotori runtime. Capture MCP: non-static physics/
    // Luau dibekukan sesudah load (kamera/label tetap update).
    if (studioEditing || captureMode) return;
    accumulated += dt;
    if (frameInFlight) return;
    frameInFlight = true;
    const stepDt = Math.min(accumulated, 0.1);
    accumulated = 0;
    void (async () => {
      try {
        await bridge.frame(stepDt, input);
        if (bridge.stats.frames % 15 === 0) {
          const text = await window.__playtest!.scoreText!();
          const telemetry = contexts.telemetry();
          const scriptErrors = contexts.scriptErrors();
          scoreLine =
            `${isSpikeGame ? 'T10 prompt+NPC' : `T11 ${bundle.meta.gameName}`}: ` +
            (text ? `label "${text}" · ` : '') +
            `promptEls=${promptOverlay.elementCount} ` +
            `visible=${promptOverlay.visibleIds.join(',') || '-'} ` +
            `triggers=${promptOverlay.stats.triggers} ` +
            `moves=${bridge.stats.moveRequests}/${bridge.stats.moveFinishedTrue} ` +
            `telemetry=${telemetry.length} scriptErrors=${scriptErrors.length}` +
            (scriptErrors.length
              ? ` (${scriptErrors.map((e) => e.instanceId.split('/').pop()).join(',')})`
              : '');
          document.body.dataset.score = text;
          document.body.dataset.promptVisible =
            promptOverlay.visibleIds.join(',');
          document.body.dataset.triggers =
            String(promptOverlay.stats.triggers);
          document.body.dataset.telemetry = String(telemetry.length);
          document.body.dataset.scriptErrors = String(scriptErrors.length);
        }
      } catch (err) {
        scoreLine = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        frameInFlight = false;
      }
    })();
  };

  const header = [
    `bundle: ${bundle.meta.gameName} — ${report.total} instance, rendered ${report.rendered} · fallback ${report.fallback} · non-rendered ${report.nonRendered}`,
    `spawn: ${controller.spawn.instanceId ?? 'fallback'} @ (${controller.spawn.position.x.toFixed(1)}, ${controller.spawn.position.y.toFixed(1)}, ${controller.spawn.position.z.toFixed(1)}) · colliders ${controller.colliders.length}`,
    'WASD jalan · Space lompat · E prompt · drag orbit · scroll zoom · klik tombol HUD/prompt',
  ];
  let groundedFrames = 0;
  let lastObservedFrame = 0;
  let readyAt = 0;
  // Identitas sesi runtime per page load (Dot PR59): bundleId sama
  // tidak membuktikan snapshot berasal dari launch yang sama.
  const runtimeId = globalThis.crypto?.randomUUID?.()
    ?? `runtime-${Date.now()}-${Math.random()}`;
  const cameraState = () => {
    const { yaw, pitch, distance, currentDistance } = renderer.thirdPerson!;
    const target = renderer.thirdPerson!.targetFor(controller.position);
    const camera = renderer.activeCamera;
    // matrixWorldInverse hanya diperbarui saat render; tanpa ini NDC
    // basi satu frame dan salah besar saat avatar lompat.
    camera.updateMatrixWorld();
    // Proyeksi pusat avatar; pullback dicatat terpisah dari visibilitas frustum.
    const point = camera.position.clone().set(controller.position.x,
      controller.position.y, controller.position.z);
    const behind = point.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0;
    const ndc = point.project(camera).toArray();
    return {
      yaw, pitch, distance, currentDistance, position: camera.position.toArray(),
      target: { ...target },
      avatar: { ndc, behind, visible: !behind && currentDistance > 1.025
        && ndc.every((v) => Math.abs(v) <= 1) },
    };
  };
  const playableCriteria = (camera: ReturnType<typeof cameraState>) => ({
    scriptsRun, dispatchAllowed, hudSnapshotComplete,
    framesAdvancing: lastObservedFrame >= 4,
    groundedFrames: groundedFrames >= 4 || readyAt > 0,
    finiteCamera: [camera.yaw, camera.pitch, camera.distance, camera.currentDistance,
      ...camera.position, ...Object.values(camera.target), ...camera.avatar.ndc]
      .every(Number.isFinite),
  });
  window.__ROPLAY_GAMEPLAY__ = {
    getState: () => {
      const camera = cameraState();
      const criteria = playableCriteria(camera);
      return {
        ...renderer.playableState(), stepCount: controller.stepCount,
        velocity: { ...controller.velocity }, spawn: { ...controller.spawn,
          position: { ...controller.spawn.position } },
        camera, prompts: { ...promptOverlay.stats, visibleIds: [...promptOverlay.visibleIds],
          visibleDetails: promptOverlay.visibleDetails,
          elementCount: promptOverlay.elementCount, lastTriggeredPromptId,
          lastDispatchedPromptId, dispatches: promptDispatches },
        hud: (() => { const v = hud.visibleScreenTexts(); return {
          elementCount: hud.elementCount, stats: { ...hud.stats },
          visibleTexts: v.texts, visibleTextCount: v.total,
          visibleTextsTruncated: v.truncated }; })(),
        player: { attributes: { ...playerAttributesServer },
          clientAttributes: { ...playerAttributesClient },
          attributeSource: 'server+client-mirror' },
        scriptErrors: contexts.scriptErrors().length, bundleId: parityBundleId,
        runtimeId,
        playableReady: readyAt > 0 && Object.values(criteria).every(Boolean),
        readyAt, criteria, panel: panelEl.textContent,
      };
    },
  };
  let lastPanel = 0;
  let lastPromptUpdate = performance.now();
  renderer.onPlayableFrame = (state) => {
    const nowMs = performance.now();
    // V7 anti-overlap: prompt quest ditempatkan dulu (menang),
    // billboard menghindari prompt + HUD layar; semua ter-clamp
    // tepi viewport, tidak saling menutupi.
    if (studioEditing) {
      document.body.dataset.fps = state.fps.toFixed(1);
      return;
    }
    // dt dan ujung clamp frame pertama dari timestamp batas
    // frame yang sama (nowMs, sebelum proyeksi di dalam
    // projectOverlays) — loop7 P2-1.
    projectOverlays(
      Math.min((nowMs - lastPromptUpdate) / 1000, 0.1), nowMs);
    lastPromptUpdate = nowMs;
    if (!readyAt && dispatchAllowed && state.frames > lastObservedFrame) {
      lastObservedFrame = state.frames;
      groundedFrames = state.grounded && controller.stepCount > 0 ? groundedFrames + 1 : 0;
      if (groundedFrames >= 4 && Object.values(playableCriteria(cameraState())).every(Boolean)) {
        readyAt = state.frames;
        document.body.dataset.playableReady = '1';
      }
    }
    if (proofStampEl) {
      // Hanya counter frame: step/grounded maju async di bridge.frame
      // sesudah callback ini, jadi stamp step akan basi satu frame.
      proofStampEl.textContent = `G3 F${state.frames}`;
      proofStampEl.dataset.frame = String(state.frames);
    }
    document.body.dataset.fps = state.fps.toFixed(1);
    document.body.dataset.frames = String(state.frames);
    document.body.dataset.drawCalls = String(state.drawCalls);
    document.body.dataset.triangles = String(state.triangles);
    document.body.dataset.distanceCulled = String(state.distanceCulled);
    const now = performance.now();
    if (now - lastPanel < 250) return;
    lastPanel = now;
    const p = state.position;
    panelEl.textContent = [
      ...header,
      scoreLine,
      `pos (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) grounded=${state.grounded} respawn=${state.respawnCount} camDist=${state.cameraDistance.toFixed(2)}`,
      `fps ${state.fps.toFixed(1)} (frames ${state.frames}) drawCalls=${state.drawCalls} tris=${state.triangles} culled=${state.distanceCulled} touching: ${state.touching.join(', ') || '-'}`,
      output.slice(-2).join(' · '),
    ].join('\n');
  };
  panelEl.textContent = [...header, scoreLine].join('\n');
  renderer.start();
  if (reloadRecord && placeParam) {
    hotReloadMs = hotReloadElapsedMs(reloadRecord, {
      place: placeParam,
      bundleId: document.body.dataset.bundleId ?? '',
      now: Date.now(),
    });
    if (hotReloadMs !== null) {
      document.body.dataset.hotReloadMs = String(hotReloadMs);
    }
  }
  document.body.dataset.ready = '1';
} catch (err) {
  panelEl.textContent = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  document.body.dataset.ready = 'error';
  throw err;
}
