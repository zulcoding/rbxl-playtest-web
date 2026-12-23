import { afterEach, describe, expect, it } from 'vitest';
import type {
  BundleInstance, BundleScript, PlaytestBundle,
} from '../src/bundle/validateBundle';
import { PlaytestContexts } from '../src/luau/DataModel';
import type { OutputEntry } from '../src/luau/ILuauEngine';
import {
  applyDeadzone, cursorDecision, GamepadPollState,
  GamepadTracker, handleGamepadDisconnect,
  initialCapabilities, JumpPulseLatch,
  keyCodeName, mouseButtonType, PointerTracker, wheelPayload,
  type GamepadMovement,
} from '../src/input/hostInput';
import {
  attachPointerLockReconcile, createGuiPointerWiring,
  reconcileCursorLock,
} from '../src/input/guiPointerWiring';
import {
  CharacterController, IDLE_INPUT, type CharacterInput,
} from '../src/character/controller';
import { ProxyRenderer } from '../src/render/ProxyRenderer';
import fixture from './fixtures/input-context-bundle.json';

/**
 * Slice18 input ContextAction/UserInput (ADR-0055):
 * binding/priority/sink, keyboard/mouse/touch/gamepad,
 * capture MouseBehavior, dirty snapshot, lifecycle
 * unbind/rebind/blur/destroy, fixture, benchmark dispatch.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  { id: 'game/startergui', className: 'StarterGui', name: 'StarterGui', parentId: 'game' },
];

function bundle(
  instances: BundleInstance[] = root,
  scripts: BundleScript[] = [],
): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'InputContextTest',
      exportedAt: '2026-12-17T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances, scripts, assets: [],
  };
}

async function contexts(
  records: unknown[][],
  instances: BundleInstance[] = root,
  scripts: BundleScript[] = [],
): Promise<PlaytestContexts> {
  const ctx = await PlaytestContexts.create(bundle(instances, scripts), {
    guiViewport: { width: 960, height: 640 },
    hostFunctions: {
      record: (...args: unknown[]) => records.push(args),
    },
  });
  cleanups.push(() => ctx.destroy());
  return ctx;
}

/**
 * Harness renderer+controller nyata untuk latch pulsa
 * (Dot PR85 loop4): state renderer minimal dipanggil lewat
 * prototype (pola tes renderer lain, tanpa WebGL/DOM),
 * controller fisik asli di atas lantai+spawn.
 */
function latchHarness() {
  const part = (
    id: string, className: string, name: string,
    size: number[], pos: number[],
    props: Record<string, unknown> = {},
  ): BundleInstance => ({
    id, className, name, parentId: 'game/workspace',
    properties: {
      Size: { $type: 'Vector3', value: size },
      CFrame: {
        $type: 'CFrame',
        value: {
          position: pos,
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        },
      },
      ...props,
    },
  });
  const controller = new CharacterController(bundle([
    ...root,
    part('game/workspace/floor', 'Part', 'Floor',
      [80, 1, 80], [0, -0.5, 0]),
    part('game/workspace/spawn', 'SpawnLocation', 'Spawn',
      [6, 1, 6], [0, -0.5, 12], { Neutral: true }),
  ]));
  for (let i = 0; i < 5; i++) controller.step(IDLE_INPUT);
  const state = Object.assign(
    Object.create(ProxyRenderer.prototype), {
    keys: new Set<string>(),
    gamepadInput: { forward: 0, right: 0, jump: false },
    jumpPulses: new JumpPulseLatch(),
    spacePressSeq: 0,
    spaceApprovedSeqs: new Set<number>(),
    spaceLevelSeq: 0,
    gamepadHeldPressIds: new Map<string, number>(),
    gamepadLevelPressIds: new Set<string>(),
    lastApprovedJump: false,
    inputSuspended: false,
    thirdPerson: { yaw: 0 },
    });
  const renderer = state as ProxyRenderer;
  const proto = ProxyRenderer.prototype as unknown as
    Record<string, (...args: never[]) => unknown>;
  const call = (name: string, ...args: unknown[]): unknown =>
    proto[name]!.call(renderer, ...args as never[]);
  const publish = (move: GamepadMovement): void => {
    call('setGamepadInput', move);
  };
  const neutral: GamepadMovement = {
    forward: 0, right: 0, jump: false, jumpPulses: [],
    jumpHeldOwners: [],
  };
  const frame = (dt = 1 / 60): number => {
    const input = call('currentInput') as CharacterInput;
    return controller.advance(dt, input);
  };
  const land = (): number => {
    let apex = controller.position.y;
    for (let i = 0; i < 240 && !controller.grounded; i++) {
      publish(neutral);
      frame();
      apex = Math.max(apex, controller.position.y);
    }
    expect(controller.grounded).toBe(true);
    return apex;
  };
  // Press Space fisik seperti onKeyDown renderer: identitas
  // press baru, belum disetujui ack CAS mana pun.
  const pressSpace = (): number => {
    if (!state.keys.has('Space')) state.spacePressSeq += 1;
    state.keys.add('Space');
    return state.spacePressSeq;
  };
  // Lepas fisik seperti onKeyUp renderer.
  const releaseSpace = (): void => {
    state.keys.delete('Space');
    state.spaceApprovedSeqs.delete(state.spacePressSeq);
  };
  return {
    controller, state, renderer, call, publish, neutral,
    frame, land, pressSpace, releaseSpace,
  };
}

describe('slice18 Luau ContextAction/UserInput', () => {
  it('enum/default/readonly UIS + CAS service', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      local CAS = game:GetService("ContextActionService")
      record("defaults", UIS.TouchEnabled, UIS.KeyboardEnabled,
        UIS.MouseEnabled, UIS.GamepadEnabled, UIS.MouseBehavior.Name,
        UIS.MouseDeltaSensitivity, UIS.MouseIcon,
        UIS.MouseIconEnabled, UIS.PreferredInput.Name,
        UIS.OnScreenKeyboardVisible, UIS:GetLastInputType().Name,
        UIS:GetFocusedTextBox(), CAS.ClassName)
      record("enums", Enum.ContextActionResult.Sink.Value,
        Enum.ContextActionResult.Pass.Value,
        Enum.ContextActionPriority.Low.Value,
        Enum.ContextActionPriority.Medium.Value,
        Enum.ContextActionPriority.High.Value,
        Enum.MouseBehavior.LockCenter.Value,
        Enum.PreferredInput.Touch.Value,
        Enum.KeyCode.ButtonA.Value, Enum.KeyCode.ButtonX.Value,
        Enum.KeyCode.DPadUp.Value, Enum.KeyCode.Thumbstick1.Value,
        Enum.KeyCode.F12.Value, Enum.KeyCode.KeypadEnter.Value,
        Enum.UserInputType.Gamepad8.Value,
        Enum.UserInputType.None.Value)
      record("readonly",
        pcall(function() UIS.TouchEnabled = true end),
        pcall(function()
          UIS.PreferredInput = Enum.PreferredInput.Touch end),
        pcall(function()
          UIS.MouseBehavior = Enum.KeyCode.E end),
        pcall(function() UIS.MouseDeltaSensitivity = -1 end),
        pcall(function() UIS:IsKeyDown(Enum.UserInputType.Touch) end))
    `, 'input');
    expect(records[0]).toEqual([
      'defaults', false, true, true, false, 'Default', 1, '',
      true, 'KeyboardAndMouse', false, 'None', null,
      'ContextActionService',
    ]);
    expect(records[1]).toEqual([
      'enums', 0, 1, 1000, 2000, 3000, 1, 2, 1002, 1000, 1014,
      1016, 293, 271, 19, 22,
    ]);
    expect(records[2]?.slice(1, 6)).toEqual(
      [false, false, false, false, false]);
    expect(ctx.telemetry()).toEqual([]);
  });

  it('priority desc + tie seq asc + Sink berhenti + UIS processed', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      local function bind(name, priority, result)
        CAS:BindActionAtPriority(name, function(action, state, input)
          record("action", action, state.Name, input.KeyCode.Name,
            input.UserInputType.Name)
          return result
        end, false, priority, Enum.KeyCode.E)
      end
      bind("Low", 1000, Enum.ContextActionResult.Pass)
      bind("HighFirst", 3000, Enum.ContextActionResult.Pass)
      bind("HighSecond", 3000, Enum.ContextActionResult.Sink)
      bind("Mid", 2000, Enum.ContextActionResult.Pass)
      UIS.InputBegan:Connect(function(input, processed)
        record("uis-began", input.KeyCode.Name, processed,
          UIS:IsKeyDown(Enum.KeyCode.E), #UIS:GetKeysPressed())
      end)
      UIS.InputEnded:Connect(function(input, processed)
        record("uis-ended", input.KeyCode.Name, processed,
          UIS:IsKeyDown(Enum.KeyCode.E))
      end)
    `, 'input');
    const began = await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'E', type: 'Keyboard',
    });
    expect(began).toEqual({ sunk: true, gameProcessed: true });
    // Duplikat Begin (repeat host) tidak fire dua kali.
    expect(await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'E', type: 'Keyboard',
    })).toEqual({ sunk: true, gameProcessed: true });
    const ended = await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'E', type: 'Keyboard',
    });
    expect(ended.gameProcessed).toBe(true);
    // End yatim diam.
    expect(await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'E', type: 'Keyboard',
    })).toEqual({ sunk: false, gameProcessed: false });
    expect(records).toEqual([
      ['action', 'HighFirst', 'Begin', 'E', 'Keyboard'],
      ['action', 'HighSecond', 'Begin', 'E', 'Keyboard'],
      ['uis-began', 'E', true, true, 1],
      ['action', 'HighFirst', 'End', 'E', 'Keyboard'],
      ['action', 'HighSecond', 'End', 'E', 'Keyboard'],
      ['uis-ended', 'E', true, false],
    ]);
  });

  it('Pass semua + JumpRequest + LastInputType/PreferredInput', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      CAS:BindAction("Jump", function(_, state)
        record("jump-action", state.Name)
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.Space, Enum.KeyCode.ButtonA)
      UIS.JumpRequest:Connect(function() record("jump-request") end)
      UIS.LastInputTypeChanged:Connect(function(t)
        record("last", t.Name, UIS.PreferredInput.Name)
      end)
      UIS.InputBegan:Connect(function(input, processed)
        record("uis", input.KeyCode.Name, processed)
      end)
    `, 'input');
    expect(await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'Space', type: 'Keyboard',
    })).toEqual({ sunk: false, gameProcessed: false });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'Space', type: 'Keyboard',
    });
    await ctx.client.setGamepadConnected('Gamepad1', true);
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad1', z: 1,
    });
    expect(records).toEqual([
      ['last', 'Keyboard', 'KeyboardAndMouse'],
      ['jump-action', 'Begin'],
      ['uis', 'Space', false],
      ['jump-request'],
      ['jump-action', 'End'],
      ['last', 'Gamepad1', 'Gamepad'],
      ['jump-action', 'Begin'],
      ['uis', 'ButtonA', false],
      ['jump-request'],
    ]);
  });

  it('mouse movement/wheel/buttons + delta sensitivity + lokasi', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      UIS.MouseDeltaSensitivity = 2
      CAS:BindAction("Wheel", function(_, state, input)
        record("wheel", state.Name, input.Position.Z, input.Delta.Z)
        return Enum.ContextActionResult.Sink
      end, false, Enum.UserInputType.MouseWheel)
      UIS.InputChanged:Connect(function(input, processed)
        record("changed", input.UserInputType.Name,
          input.Position.X, input.Position.Y, input.Delta.X,
          input.Delta.Y, processed, UIS:GetMouseLocation().X,
          UIS:GetMouseDelta().X)
      end)
      UIS.InputBegan:Connect(function(input, processed)
        record("began", input.UserInputType.Name, processed,
          UIS:IsMouseButtonPressed(Enum.UserInputType.MouseButton2),
          #UIS:GetMouseButtonsPressed())
      end)
    `, 'input');
    await ctx.client.fireUserInput({
      phase: 'InputChanged', key: '', type: 'MouseMovement',
      x: 100, y: 50, dx: 10, dy: -5,
    });
    expect(await ctx.client.fireUserInput({
      phase: 'InputChanged', key: '', type: 'MouseWheel',
      x: 100, y: 50, z: 1, dz: 1,
    })).toEqual({ sunk: true, gameProcessed: true });
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: '', type: 'MouseButton2',
      x: 100, y: 50,
    });
    expect(records).toEqual([
      ['changed', 'MouseMovement', 100, 50, 20, -10, false, 100, 20],
      ['wheel', 'Change', 1, 1],
      ['changed', 'MouseWheel', 100, 50, 0, 0, true, 100, 20],
      ['began', 'MouseButton2', false, true, 1],
    ]);
  });

  it('touch multi + tap + processed GUI/TextBox', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      CAS:BindAction("Tap", function(_, state)
        record("tap-action", state.Name)
        return Enum.ContextActionResult.Pass
      end, false, Enum.UserInputType.Touch)
      CAS:BindAction("KeyE", function(_, state)
        record("key-action", state.Name)
        return Enum.ContextActionResult.Sink
      end, false, Enum.KeyCode.E)
      UIS.TouchStarted:Connect(function(input, processed)
        record("touch-started", input.Position.X, processed)
      end)
      UIS.TouchTap:Connect(function(positions, processed)
        record("touch-tap", #positions, positions[1].X, processed)
      end)
      UIS.InputBegan:Connect(function(input, processed)
        record("uis", input.UserInputType.Name,
          input.KeyCode.Name, processed)
      end)
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
      local box = Instance.new("TextBox")
      box.Name = "Box"
      box.Parent = gui
      UIS.TextBoxFocused:Connect(function(tb)
        record("textbox-focused", tb.Name,
          UIS:GetFocusedTextBox().Name)
      end)
      UIS.TextBoxFocusReleased:Connect(function(tb)
        record("textbox-released", tb.Name, UIS:GetFocusedTextBox())
      end)
    `, 'input');
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: '', type: 'Touch',
      x: 10, y: 20, touchId: 1,
    });
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: '', type: 'Touch',
      x: 100, y: 20, touchId: 2,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'Touch',
      x: 12, y: 21, touchId: 1,
    });
    await ctx.client.fireUserInput({
      phase: 'InputCancelled', key: '', type: 'Touch',
      x: 100, y: 20, touchId: 2,
    });
    const snapshot = await ctx.client.guiSnapshot();
    const find = (nodes: typeof snapshot.screen, name: string): typeof snapshot.screen[number] | undefined => {
      for (const node of nodes) {
        if (node.name === name) return node;
        const inner = find(node.children, name);
        if (inner) return inner;
      }
      return undefined;
    };
    const box = find(snapshot.screen, 'Box')!;
    await ctx.client.fireGuiTextBox(box.id, 'focused', '', false, 1, -1);
    // E saat TextBox fokus: processed, CAS tidak dipanggil.
    expect(await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'E', type: 'Keyboard',
    })).toEqual({ sunk: false, gameProcessed: true });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'E', type: 'Keyboard',
    });
    await ctx.client.fireGuiTextBox(box.id, 'focusLost', '', false, -1, -1);
    expect(records).toEqual([
      ['tap-action', 'Begin'],
      ['touch-started', 10, false],
      ['uis', 'Touch', 'Unknown', false],
      ['tap-action', 'Begin'],
      ['touch-started', 100, false],
      ['uis', 'Touch', 'Unknown', false],
      ['tap-action', 'End'],
      ['touch-tap', 1, 12, false],
      ['tap-action', 'Cancel'],
      ['textbox-focused', 'Box', 'Box'],
      ['uis', 'Keyboard', 'E', true],
      ['textbox-released', 'Box', null],
    ]);
  });

  it('TouchLongPress UIS slice59 Begin/End/Cancel', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      UIS.TouchLongPress:Connect(function(positions, state, processed)
        record("long", #positions, positions[1].X,
          positions[1].Y, state.Name, processed)
      end)
      UIS.TouchTap:Connect(function()
        record("tap")
      end)
      -- TouchLongPress UIS + GuiObject (slice63);
      -- Part tidak connectable.
      local frameOk = pcall(function()
        Instance.new("Frame").TouchLongPress:Connect(
          function() end)
      end)
      record("frameLong", frameOk)
      local partOk = pcall(function()
        Instance.new("Part").TouchLongPress:Connect(
          function() end)
      end)
      record("partLong", partOk)
    `, 'input');
    const touch = (
      phase: 'InputBegan' | 'InputChanged' | 'InputEnded'
        | 'InputCancelled',
      x: number, y: number, touchId: number,
    ) => ctx.client.fireUserInput({
      phase, key: '', type: 'Touch', x, y, touchId,
    });
    // Tahan >=0,5 dtk virtual tanpa bergerak: Begin
    // tepat sekali walau step berikutnya; lepas = End,
    // bukan TouchTap.
    await touch('InputBegan', 10, 20, 1);
    await ctx.step(0.4);
    await ctx.step(0.2);
    await ctx.step(0.5);
    await touch('InputEnded', 11, 21, 1);
    // Bergerak >12px sebelum ambang: tidak Begin.
    await touch('InputBegan', 0, 0, 2);
    await touch('InputChanged', 30, 0, 2);
    await ctx.step(0.6);
    await touch('InputEnded', 30, 0, 2);
    // Begin lalu bergerak: Cancel tepat sekali, lepas
    // sesudahnya diam.
    await touch('InputBegan', 50, 50, 3);
    await ctx.step(0.6);
    await touch('InputChanged', 80, 50, 3);
    await touch('InputChanged', 90, 50, 3);
    await touch('InputEnded', 90, 50, 3);
    // Begin lalu cancel host: Cancel terminal.
    await touch('InputBegan', 5, 5, 4);
    await ctx.step(0.6);
    await touch('InputCancelled', 5, 5, 4);
    // Tap cepat tetap TouchTap, tanpa long-press.
    await touch('InputBegan', 7, 7, 5);
    await touch('InputEnded', 7, 7, 5);
    // Dot PR131 P2 batas tepat 0,5: klasifikasi
    // eksklusif. Di bawah ambang = tap saja; tepat
    // 0,5 dan di atas = LongPress Begin/End saja,
    // tanpa TouchTap/TouchTapInWorld menyusul.
    await touch('InputBegan', 30, 30, 8);
    await ctx.step(0.49);
    await touch('InputEnded', 30, 30, 8);
    await touch('InputBegan', 40, 40, 9);
    await ctx.step(0.5);
    await touch('InputEnded', 40, 40, 9);
    await touch('InputBegan', 60, 60, 10);
    await ctx.step(0.51);
    await touch('InputEnded', 60, 60, 10);
    // Mouse ditahan bukan TouchLongPress.
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: '', type: 'MouseButton1',
      x: 1, y: 1,
    });
    await ctx.step(0.6);
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'MouseButton1',
      x: 1, y: 1,
    });
    // Multi-touch: dua sentuhan ditahan, Begin masing-
    // masing urutan down; terminal terpisah.
    await touch('InputBegan', 100, 100, 6);
    await touch('InputBegan', 200, 100, 7);
    await ctx.step(0.6);
    await touch('InputEnded', 100, 100, 6);
    await touch('InputCancelled', 200, 100, 7);
    expect(records).toEqual([
      ['frameLong', true],
      ['partLong', false],
      ['long', 1, 10, 20, 'Begin', false],
      ['long', 1, 11, 21, 'End', false],
      ['long', 1, 50, 50, 'Begin', false],
      ['long', 1, 80, 50, 'Cancel', false],
      ['long', 1, 5, 5, 'Begin', false],
      ['long', 1, 5, 5, 'Cancel', false],
      ['tap'],
      // Bawah 0,5 tap; tepat 0,5 + atas long saja.
      ['tap'],
      ['long', 1, 40, 40, 'Begin', false],
      ['long', 1, 40, 40, 'End', false],
      ['long', 1, 60, 60, 'Begin', false],
      ['long', 1, 60, 60, 'End', false],
      ['long', 1, 100, 100, 'Begin', false],
      ['long', 1, 200, 100, 'Begin', false],
      ['long', 1, 100, 100, 'End', false],
      ['long', 1, 200, 100, 'Cancel', false],
    ]);
  });

  it('TouchSwipe UIS slice60 arah + ambang lokal', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      UIS.TouchSwipe:Connect(function(dir, touches, processed)
        record("swipe", dir.Name, dir.Value, touches,
          processed)
      end)
      UIS.TouchTap:Connect(function() record("tap") end)
      record("enum", Enum.SwipeDirection.Right.Value,
        Enum.SwipeDirection.Left.Value,
        Enum.SwipeDirection.Up.Value,
        Enum.SwipeDirection.Down.Value,
        Enum.SwipeDirection.None.Value)
      -- TouchSwipe GuiObject juga connectable (slice60);
      -- Part tidak.
      local frameOk = pcall(function()
        Instance.new("Frame").TouchSwipe:Connect(
          function() end)
      end)
      record("frameSwipe", frameOk)
      local partOk = pcall(function()
        Instance.new("Part").TouchSwipe:Connect(
          function() end)
      end)
      record("partSwipe", partOk)
    `, 'input');
    const touch = (
      phase: 'InputBegan' | 'InputChanged' | 'InputEnded'
        | 'InputCancelled',
      x: number, y: number, touchId: number,
    ) => ctx.client.fireUserInput({
      phase, key: '', type: 'Touch', x, y, touchId,
    });
    // Empat arah sumbu dominan, perpindahan >=48px.
    await touch('InputBegan', 0, 0, 1);
    await touch('InputChanged', 60, 10, 1);
    await touch('InputEnded', 60, 10, 1);
    await touch('InputBegan', 100, 0, 2);
    await touch('InputChanged', 40, 0, 2);
    await touch('InputEnded', 40, 0, 2);
    await touch('InputBegan', 0, 100, 3);
    await touch('InputChanged', 0, 40, 3);
    await touch('InputEnded', 0, 40, 3);
    await touch('InputBegan', 0, 0, 4);
    await touch('InputChanged', 10, 60, 4);
    await touch('InputEnded', 10, 60, 4);
    // Di bawah ambang + lambat >0,5 dtk + cancel: diam.
    await touch('InputBegan', 0, 0, 5);
    await touch('InputChanged', 47, 0, 5);
    await touch('InputEnded', 47, 0, 5);
    await touch('InputBegan', 0, 0, 6);
    await touch('InputChanged', 80, 0, 6);
    await ctx.step(0.6);
    await touch('InputEnded', 80, 0, 6);
    await touch('InputBegan', 0, 0, 7);
    await touch('InputCancelled', 80, 0, 7);
    // Tepat 48px swipe; jari lain diam ditahan
    // (joystick/tombol) bukan partisipan gesture:
    // numberOfTouches tetap 1 (Dot PR132 R1 P2;
    // swipe multi-jari belum didukung). Jari diam
    // yang lepas sesudahnya tetap TouchTap biasa.
    await touch('InputBegan', 200, 200, 9);
    await touch('InputBegan', 0, 0, 8);
    await touch('InputChanged', 48, 0, 8);
    await touch('InputEnded', 48, 0, 8);
    await touch('InputEnded', 200, 200, 9);
    // Mouse drag bukan TouchSwipe.
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: '', type: 'MouseButton1',
      x: 0, y: 0,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'MouseButton1',
      x: 80, y: 0,
    });
    expect(records).toEqual([
      ['enum', 0, 1, 2, 3, 4],
      ['frameSwipe', true],
      ['partSwipe', false],
      ['swipe', 'Right', 0, 1, false],
      ['swipe', 'Left', 1, 1, false],
      ['swipe', 'Up', 2, 1, false],
      ['swipe', 'Down', 3, 1, false],
      ['swipe', 'Right', 0, 1, false],
      ['tap'],
    ]);
  });

  it('TouchPinch UIS slice61 dua jari bergerak', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      UIS.TouchPinch:Connect(function(pos, scale, vel,
          state, processed)
        record("pinch", #pos, pos[1].X, pos[2].X,
          scale, math.floor(vel * 1000 + 0.5) / 1000,
          state.Name, processed)
      end)
      UIS.TouchSwipe:Connect(function() record("swipe") end)
      UIS.TouchTap:Connect(function() record("tap") end)
      UIS.TouchLongPress:Connect(function(pos, state)
        record("long", pos[1].X, state.Name)
      end)
      -- TouchPinch UIS slice61 + GuiObject slice64;
      -- Frame bisa, Part tidak.
      local frameOk = pcall(function()
        Instance.new("Frame").TouchPinch:Connect(
          function() end)
      end)
      record("framePinch", frameOk)
      local partOk = pcall(function()
        Instance.new("Part").TouchPinch:Connect(
          function() end)
      end)
      record("partPinch", partOk)
    `, 'input');
    const touch = (
      phase: 'InputBegan' | 'InputChanged' | 'InputEnded'
        | 'InputCancelled',
      x: number, y: number, touchId: number,
    ) => ctx.client.fireUserInput({
      phase, key: '', type: 'Touch', x, y, touchId,
    });
    // Dua jari bergerak menjauh: jarak awal 100,
    // Begin saat jarak 140 (scale 1,4), Change 160
    // (1,6, velocity 2/dtk sesudah step 0,1), End
    // peserta pertama tepat sekali; peserta kedua
    // lepas diam (tanpa swipe/tap).
    await touch('InputBegan', 100, 100, 1);
    await touch('InputBegan', 200, 100, 2);
    await touch('InputChanged', 80, 100, 1);
    await touch('InputChanged', 220, 100, 2);
    await ctx.step(0.1);
    await touch('InputChanged', 240, 100, 2);
    await touch('InputEnded', 80, 100, 1);
    await touch('InputEnded', 240, 100, 2);
    // Jari diam + jari swipe: bukan pinch (kontrak
    // slice60), TouchSwipe tetap, jari diam tap.
    await touch('InputBegan', 200, 200, 3);
    await touch('InputBegan', 0, 0, 4);
    await touch('InputChanged', 48, 0, 4);
    await touch('InputEnded', 48, 0, 4);
    await touch('InputEnded', 200, 200, 3);
    // Cancel peserta: Cancel tepat sekali.
    await touch('InputBegan', 100, 300, 5);
    await touch('InputBegan', 200, 300, 6);
    await touch('InputChanged', 80, 300, 5);
    await touch('InputChanged', 220, 300, 6);
    await touch('InputCancelled', 220, 300, 6);
    await touch('InputEnded', 80, 300, 5);
    // Sentuhan ketiga membatalkan kandidat pasangan.
    await touch('InputBegan', 100, 500, 7);
    await touch('InputBegan', 200, 500, 8);
    await touch('InputBegan', 300, 500, 9);
    await touch('InputChanged', 80, 500, 7);
    await touch('InputChanged', 220, 500, 8);
    await touch('InputEnded', 80, 500, 7);
    await touch('InputEnded', 220, 500, 8);
    await touch('InputEnded', 300, 500, 9);
    // Dot PR133 P2: dua jari ditahan diam sampai
    // TouchLongPress Begin keduanya, lalu direnggangkan
    // melewati ambang pinch: terminal LongPress tepat
    // sekali per jari (Cancel saat bergerak), tanpa
    // TouchPinch untuk sentuhan yang sama.
    await touch('InputBegan', 100, 700, 10);
    await touch('InputBegan', 200, 700, 11);
    await ctx.step(0.5);
    await touch('InputChanged', 80, 700, 10);
    await touch('InputChanged', 220, 700, 11);
    await touch('InputEnded', 80, 700, 10);
    await touch('InputEnded', 220, 700, 11);
    // Satu peserta saja yang sudah LongPress Begin juga
    // memblokir pinch pasangan.
    await touch('InputBegan', 100, 800, 12);
    await ctx.step(0.5);
    await touch('InputBegan', 200, 800, 13);
    await touch('InputChanged', 80, 800, 12);
    await touch('InputChanged', 220, 800, 13);
    await touch('InputEnded', 80, 800, 12);
    await touch('InputEnded', 220, 800, 13);
    expect(records).toEqual([
      ['framePinch', true],
      ['partPinch', false],
      ['pinch', 2, 80, 220, 1.4, 0, 'Begin', false],
      ['pinch', 2, 80, 240, 1.6, 2, 'Change', false],
      ['pinch', 2, 80, 240, 1.6, 0, 'End', false],
      ['swipe'],
      ['tap'],
      ['pinch', 2, 80, 220, 1.4, 0, 'Begin', false],
      ['pinch', 2, 80, 220, 1.4, 0, 'Cancel', false],
      // Jari ketiga diam lepas = TouchTap biasa.
      ['tap'],
      ['long', 100, 'Begin'],
      ['long', 200, 'Begin'],
      ['long', 80, 'Cancel'],
      ['long', 220, 'Cancel'],
      ['long', 100, 'Begin'],
      ['long', 80, 'Cancel'],
    ]);
  });

  it('TouchRotate UIS slice62 dua jari bergerak', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      UIS.TouchRotate:Connect(function(pos, rotation,
          vel, state, processed)
        record("rotate", #pos, pos[1].X, pos[2].X,
          math.floor(rotation * 1000 + 0.5) / 1000,
          math.floor(vel * 1000 + 0.5) / 1000,
          state.Name, processed)
      end)
      UIS.TouchPinch:Connect(function(pos, scale, vel,
          state)
        record("pinch", math.floor(scale * 1000 + 0.5) / 1000, state.Name)
      end)
      UIS.TouchSwipe:Connect(function() record("swipe") end)
      UIS.TouchTap:Connect(function() record("tap") end)
      UIS.TouchLongPress:Connect(function(pos, state)
        record("long", pos[1].X, state.Name)
      end)
      -- TouchRotate UIS slice62 + GuiObject slice65.
      local frameOk = pcall(function()
        Instance.new("Frame").TouchRotate:Connect(
          function() end)
      end)
      record("frameRotate", frameOk)
    `, 'input');
    const touch = (
      phase: 'InputBegan' | 'InputChanged' | 'InputEnded'
        | 'InputCancelled',
      x: number, y: number, touchId: number,
    ) => ctx.client.fireUserInput({
      phase, key: '', type: 'Touch', x, y, touchId,
    });
    // Dua jari berputar tanpa pinch (jarak berubah
    // <=12): Begin rotation 0,381, Change 0,54
    // velocity 1,599/dtk sesudah step 0,1, End
    // peserta pertama tepat sekali.
    await touch('InputBegan', 100, 100, 1);
    await touch('InputBegan', 200, 100, 2);
    await touch('InputChanged', 100, 80, 1);
    await touch('InputChanged', 200, 120, 2);
    await ctx.step(0.1);
    await touch('InputChanged', 200, 140, 2);
    await touch('InputEnded', 100, 80, 1);
    await touch('InputEnded', 200, 140, 2);
    // Jari diam + jari swipe: bukan rotate, swipe
    // slice60 tetap, jari diam tap.
    await touch('InputBegan', 200, 200, 3);
    await touch('InputBegan', 0, 0, 4);
    await touch('InputChanged', 48, 0, 4);
    await touch('InputEnded', 48, 0, 4);
    await touch('InputEnded', 200, 200, 3);
    // Cancel peserta: Cancel tepat sekali.
    await touch('InputBegan', 100, 300, 5);
    await touch('InputBegan', 200, 300, 6);
    await touch('InputChanged', 100, 280, 5);
    await touch('InputChanged', 200, 320, 6);
    await touch('InputCancelled', 200, 320, 6);
    await touch('InputEnded', 100, 280, 5);
    // Pinch + rotate pasangan yang sama: keduanya
    // Begin (gesture ortogonal), terminal masing-
    // masing tepat sekali.
    await touch('InputBegan', 100, 900, 7);
    await touch('InputBegan', 200, 900, 8);
    await touch('InputChanged', 80, 880, 7);
    await touch('InputChanged', 220, 920, 8);
    await touch('InputEnded', 80, 880, 7);
    await touch('InputEnded', 220, 920, 8);
    // LongPress Begin kedua jari lalu berputar:
    // terminal LongPress tepat sekali per jari,
    // tanpa TouchRotate (kontrak Dot PR133 P2).
    await touch('InputBegan', 100, 700, 10);
    await touch('InputBegan', 200, 700, 11);
    await ctx.step(0.5);
    await touch('InputChanged', 100, 680, 10);
    await touch('InputChanged', 200, 720, 11);
    await touch('InputEnded', 100, 680, 10);
    await touch('InputEnded', 200, 720, 11);
    expect(records).toEqual([
      ['frameRotate', true],
      ['rotate', 2, 100, 200, 0.381, 0, 'Begin', false],
      // Move Change juga melewati ambang jarak pinch:
      // pinch Begin ortogonal sebelum rotate Change.
      ['pinch', 1.166, 'Begin'],
      ['rotate', 2, 100, 200, 0.54, 1.599, 'Change',
        false],
      ['pinch', 1.166, 'End'],
      ['rotate', 2, 100, 200, 0.54, 0, 'End', false],
      ['swipe'],
      ['tap'],
      ['rotate', 2, 100, 200, 0.381, 0, 'Begin', false],
      ['rotate', 2, 100, 200, 0.381, 0, 'Cancel',
        false],
      ['pinch', 1.456, 'Begin'],
      ['rotate', 2, 80, 220, 0.278, 0, 'Begin', false],
      ['pinch', 1.456, 'End'],
      ['rotate', 2, 80, 220, 0.278, 0, 'End', false],
      ['long', 100, 'Begin'],
      ['long', 200, 'Begin'],
      ['long', 100, 'Cancel'],
      ['long', 200, 'Cancel'],
    ]);
  });

  it('TouchRotate velocity wrap -pi/pi dua arah', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      UIS.TouchRotate:Connect(function(pos, rotation,
          vel, state)
        record("rotate",
          math.floor(rotation * 1000 + 0.5) / 1000,
          math.floor(vel * 1000 + 0.5) / 1000,
          state.Name)
      end)
    `, 'input');
    const touch = (
      phase: 'InputBegan' | 'InputChanged' | 'InputEnded',
      x: number, y: number, touchId: number,
    ) => ctx.client.fireUserInput({
      phase, key: '', type: 'Touch', x, y, touchId,
    });
    // Putar positif melewati batas pi: rotation
    // 2,899 -> -3,051, velocity tetap positif
    // ternormalisasi (bukan -59,5 mentah); terminal
    // End sesudah step memakai dt yang sama.
    await touch('InputBegan', 100, 100, 1);
    await touch('InputBegan', 200, 100, 2);
    await touch('InputChanged', 198.5, 88, 1);
    await touch('InputChanged', 101.5, 112, 2);
    await ctx.step(0.1);
    await touch('InputChanged', 190, 120, 1);
    await ctx.step(0.1);
    await touch('InputEnded', 103.2, 82.5, 2);
    await touch('InputEnded', 190, 120, 1);
    // Cermin negatif melewati -pi.
    await touch('InputBegan', 100, 100, 3);
    await touch('InputBegan', 200, 100, 4);
    await touch('InputChanged', 198.5, 112, 3);
    await touch('InputChanged', 101.5, 88, 4);
    await ctx.step(0.1);
    await touch('InputChanged', 190, 80, 3);
    await ctx.step(0.1);
    await touch('InputEnded', 103.2, 117.5, 4);
    await touch('InputEnded', 190, 80, 3);
    expect(records).toEqual([
      ['rotate', 2.899, 0, 'Begin'],
      ['rotate', -3.051, 3.327, 'Change'],
      ['rotate', -2.734, 3.177, 'End'],
      ['rotate', -2.899, 0, 'Begin'],
      ['rotate', 3.051, -3.327, 'Change'],
      ['rotate', 2.734, -3.177, 'End'],
    ]);
  });

  it('TouchRotate crossing pertama tepat di terminal', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      UIS.TouchRotate:Connect(function(pos, rotation,
          vel, state)
        record("rotate", pos[1].X, pos[1].Y,
          pos[2].X, pos[2].Y,
          math.floor(rotation * 1000 + 0.5) / 1000,
          math.floor(vel * 1000 + 0.5) / 1000,
          state.Name)
      end)
    `, 'input');
    const touch = (
      phase: 'InputBegan' | 'InputChanged' | 'InputEnded'
        | 'InputCancelled',
      x: number, y: number, touchId: number,
    ) => ctx.client.fireUserInput({
      phase, key: '', type: 'Touch', x, y, touchId,
    });
    // P3 Dot PR134: crossing batas -pi/pi PERTAMA
    // terjadi tepat pada posisi terminal (bukan
    // Change sebelumnya), End dan Cancel, dua arah.
    // Begin 2,899 lalu peserta kedua End di posisi
    // yang sudutnya -3,051: velocity terminal tetap
    // positif ternormalisasi, End tepat sekali dan
    // peserta pertama lepas sesudahnya tanpa event.
    await touch('InputBegan', 100, 100, 1);
    await touch('InputBegan', 200, 100, 2);
    await touch('InputChanged', 198.5, 88, 1);
    await touch('InputChanged', 101.5, 112, 2);
    await ctx.step(0.1);
    await touch('InputEnded', 110, 80, 2);
    await touch('InputEnded', 198.5, 88, 1);
    // Cermin negatif pada End.
    await touch('InputBegan', 100, 100, 3);
    await touch('InputBegan', 200, 100, 4);
    await touch('InputChanged', 198.5, 112, 3);
    await touch('InputChanged', 101.5, 88, 4);
    await ctx.step(0.1);
    await touch('InputEnded', 110, 120, 4);
    await touch('InputEnded', 198.5, 112, 3);
    // Positif pada Cancel.
    await touch('InputBegan', 100, 100, 5);
    await touch('InputBegan', 200, 100, 6);
    await touch('InputChanged', 198.5, 88, 5);
    await touch('InputChanged', 101.5, 112, 6);
    await ctx.step(0.1);
    await touch('InputCancelled', 110, 80, 6);
    await touch('InputEnded', 198.5, 88, 5);
    // Negatif pada Cancel.
    await touch('InputBegan', 100, 100, 7);
    await touch('InputBegan', 200, 100, 8);
    await touch('InputChanged', 198.5, 112, 7);
    await touch('InputChanged', 101.5, 88, 8);
    await ctx.step(0.1);
    await touch('InputCancelled', 110, 120, 8);
    await touch('InputEnded', 198.5, 112, 7);
    expect(records).toEqual([
      ['rotate', 198.5, 88, 101.5, 112, 2.899, 0, 'Begin'],
      ['rotate', 198.5, 88, 110, 80, -3.051, 3.327, 'End'],
      ['rotate', 198.5, 112, 101.5, 88, -2.899, 0, 'Begin'],
      ['rotate', 198.5, 112, 110, 120, 3.051, -3.327, 'End'],
      ['rotate', 198.5, 88, 101.5, 112, 2.899, 0, 'Begin'],
      ['rotate', 198.5, 88, 110, 80, -3.051, 3.327, 'Cancel'],
      ['rotate', 198.5, 112, 101.5, 88, -2.899, 0, 'Begin'],
      ['rotate', 198.5, 112, 110, 120, 3.051, -3.327,
        'Cancel'],
    ]);
  });

  it('gamepad state/stick/connect-disconnect cancel', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      CAS:BindAction("Pad", function(_, state, input)
        record("pad", state.Name, input.KeyCode.Name,
          input.Position.X, input.Position.Y)
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.ButtonA, Enum.KeyCode.Thumbstick1)
      UIS.GamepadConnected:Connect(function(pad)
        record("connected", pad.Name, UIS.GamepadEnabled,
          #UIS:GetConnectedGamepads())
      end)
      UIS.GamepadDisconnected:Connect(function(pad)
        record("disconnected", pad.Name, UIS.GamepadEnabled)
      end)
    `, 'input');
    await ctx.client.setGamepadConnected('Gamepad1', true);
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad1', z: 1,
    });
    await ctx.client.fireUserInput({
      phase: 'InputChanged', key: 'Thumbstick1', type: 'Gamepad1',
      x: 0.5, y: -0.25, dx: 0.5, dy: -0.25,
    });
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      local state = UIS:GetGamepadState(Enum.UserInputType.Gamepad1)
      local names = {}
      for _, input in state do
        table.insert(names, input.KeyCode.Name .. ":"
          .. input.UserInputState.Name)
      end
      record("state", table.concat(names, ","),
        UIS:IsGamepadButtonDown(Enum.UserInputType.Gamepad1,
          Enum.KeyCode.ButtonA), UIS:IsKeyDown(Enum.KeyCode.ButtonA))
    `, 'input');
    // Disconnect saat ButtonA ditahan = Cancel tepat sekali.
    await ctx.client.setGamepadConnected('Gamepad1', false);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      record("after", UIS:IsKeyDown(Enum.KeyCode.ButtonA),
        #UIS:GetConnectedGamepads(),
        #UIS:GetGamepadState(Enum.UserInputType.Gamepad1))
    `, 'input');
    expect(records).toEqual([
      ['connected', 'Gamepad1', true, 1],
      ['pad', 'Begin', 'ButtonA', 0, 0],
      ['pad', 'Change', 'Thumbstick1', 0.5, -0.25],
      ['state', 'ButtonA:Begin,Thumbstick1:Change', true, true],
      ['pad', 'Cancel', 'ButtonA', 0, 0],
      // Sumbu terdefleksi dipasangkan Change ke nol.
      ['pad', 'Change', 'Thumbstick1', 0, 0],
      ['disconnected', 'Gamepad1', false],
      ['after', false, 0, 0],
    ]);
  });

  it('bind atomik/info/unbind-all/error aksi Pass', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:BindAction("Boom", function()
        error("ledak")
      end, false, Enum.KeyCode.F)
      CAS:BindActionAtPriority("After", function(_, state)
        record("after", state.Name)
        return Enum.ContextActionResult.Sink
      end, false, 1000, Enum.KeyCode.F)
      record("bind-invalid",
        pcall(function()
          CAS:BindAction("After", function() end, false,
            Enum.Material.Plastic)
        end),
        CAS:GetBoundActionInfo("After").priority,
        pcall(function()
          CAS:BindAction("", function() end, false, Enum.KeyCode.E)
        end),
        pcall(function()
          CAS:BindAction("NoInput", function() end, false)
        end),
        CAS:GetBoundActionInfo("TidakAda"))
      local info = CAS:GetBoundActionInfo("After")
      record("info", info.name, info.priority,
        info.createTouchButton, #info.inputTypes,
        info.inputTypes[1].Name)
      local all = CAS:GetAllBoundActionInfo()
      record("all", all.Boom ~= nil, all.After ~= nil)
    `, 'input');
    expect(await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'F', type: 'Keyboard',
    })).toEqual({ sunk: true, gameProcessed: true });
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:UnbindAllActions()
      record("unbound", CAS:GetBoundActionInfo("Boom"),
        CAS:UnbindAction("Boom"))
    `, 'input');
    expect(records[0]?.slice(0, 2)).toEqual(['bind-invalid', false]);
    expect(records[0]?.slice(2)).toEqual([1000, false, false, null]);
    expect(records.slice(1)).toEqual([
      ['info', 'After', 1000, false, 1, 'F'],
      ['all', true, true],
      ['after', 'Begin'],
      ['after', 'Cancel'],
      ['unbound', null, false],
    ]);
    expect(ctx.client.scriptErrors()).toEqual([]);
  });

  it.each([
    ['melempar', 'error("gagal format")', 'error Luau (table)'],
    ['bukan string', 'return false', 'error Luau (table)'],
    ['berhasil', 'return "pesan aksi"', 'pesan aksi'],
  ])('error aksi tetap Pass saat __tostring %s', async (_, stringify, message) => {
    const records: unknown[][] = [];
    const output: OutputEntry[] = [];
    const ctx = await PlaytestContexts.create(bundle(), {
      hostFunctions: { record: (...args: unknown[]) => records.push(args) },
      onOutput: (entry) => output.push(entry),
    });
    cleanups.push(() => ctx.destroy());
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      CAS:BindAction("Boom", function(_, state)
        if state == Enum.UserInputState.Begin then
          record("boom", state.Name)
          error(setmetatable({}, { __tostring = function() ${stringify} end }))
        end
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.F)
      CAS:BindActionAtPriority("After", function(_, state)
        record("after", state.Name)
        return Enum.ContextActionResult.Sink
      end, false, 1000, Enum.KeyCode.F)
      UIS.InputBegan:Connect(function(input, processed)
        record("began", input.KeyCode.Name, processed)
      end)
      UIS.InputEnded:Connect(function(input, processed)
        record("ended", input.KeyCode.Name, processed)
      end)
    `, 'input');

    expect(await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'F', type: 'Keyboard',
    })).toEqual({ sunk: true, gameProcessed: true });
    expect(records).toEqual([
      ['boom', 'Begin'], ['after', 'Begin'], ['began', 'F', true],
    ]);
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'F', type: 'Keyboard',
    });
    expect(records.slice(3)).toEqual([
      ['after', 'End'], ['ended', 'F', true],
    ]);
    expect(output.filter((entry) => entry.level === 'error').map((entry) => entry.message))
      .toEqual([`ContextAction "Boom": ${message}`]);
  });

  it('lifecycle unbind/rebind/blur Cancel tepat sekali', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      CAS:BindAction("Old", function(_, state)
        record("old", state.Name)
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.G)
      UIS.WindowFocusReleased:Connect(function()
        record("focus-released")
      end)
      UIS.WindowFocused:Connect(function() record("focused") end)
      UIS.InputEnded:Connect(function(input)
        record("uis-ended", input.KeyCode.Name,
          input.UserInputState.Name)
      end)
    `, 'input');
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'G', type: 'Keyboard',
    });
    // Unbind saat ditahan: Cancel, End fisik tidak memanggil lagi.
    await ctx.client.run(
      'game:GetService("ContextActionService"):UnbindAction("Old")',
      'input');
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'G', type: 'Keyboard',
    });
    // Rebind nama sama saat ditahan: lama Cancel, baru tidak End.
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:BindAction("Swap", function(_, state)
        record("swap-old", state.Name)
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.H)
    `, 'input');
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'H', type: 'Keyboard',
    });
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:BindAction("Swap", function(_, state)
        record("swap-new", state.Name)
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.H)
    `, 'input');
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'H', type: 'Keyboard',
    });
    // Blur: semua held Cancel + WindowFocusReleased.
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'H', type: 'Keyboard',
    });
    await ctx.client.setWindowFocused(false);
    await ctx.client.setWindowFocused(false);
    await ctx.client.setWindowFocused(true);
    expect(records).toEqual([
      ['old', 'Begin'],
      ['old', 'Cancel'],
      ['uis-ended', 'G', 'End'],
      ['swap-old', 'Begin'],
      ['swap-old', 'Cancel'],
      ['uis-ended', 'H', 'End'],
      ['swap-new', 'Begin'],
      ['swap-new', 'Cancel'],
      ['uis-ended', 'H', 'Cancel'],
      ['focus-released'],
      ['focused'],
    ]);
  });

  it('tombol sentuh CAS: buat/title/position/press/destroy unbind', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:BindAction("Jump", function(_, state, input)
        record("jump", state.Name, input.UserInputType.Name)
        return Enum.ContextActionResult.Pass
      end, true, Enum.KeyCode.Space)
      CAS:SetTitle("Jump", "Lompat")
      CAS:SetDescription("Jump", "Lompat jauh")
      CAS:SetPosition("Jump", UDim2.new(0, 20, 1, -90))
      local button = CAS:GetButton("Jump")
      record("button", button.ClassName, button.Name,
        button.Position.X.Offset, button.Position.Y.Offset,
        button:FindFirstChild("Title").Text,
        CAS:GetBoundActionInfo("Jump").title,
        CAS:GetBoundActionInfo("Jump").description)
    `, 'input');
    const snapshot = await ctx.client.guiSnapshot();
    const find = (nodes: typeof snapshot.screen, name: string): typeof snapshot.screen[number] | undefined => {
      for (const node of nodes) {
        if (node.name === name) return node;
        const inner = find(node.children, name);
        if (inner) return inner;
      }
      return undefined;
    };
    const gui = find(snapshot.screen, 'ContextActionGui');
    const button = find(snapshot.screen, 'Jump')!;
    expect(gui?.className).toBe('ScreenGui');
    expect(button.className).toBe('ImageButton');
    await ctx.client.fireGuiPointer(button.id, 'down', 'Touch', 50, 500);
    await ctx.client.fireGuiPointer(button.id, 'up', 'Touch', 50, 500);
    await ctx.client.fireGuiPointer(button.id, 'down', 'Touch', 50, 500);
    // Destroy tombol saat ditahan = Cancel + unbind.
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:GetButton("Jump"):Destroy()
      record("after-destroy", CAS:GetBoundActionInfo("Jump"),
        CAS:GetButton("Jump"))
    `, 'input');
    expect(records).toEqual([
      ['button', 'ImageButton', 'Jump', 20, -90, 'Lompat',
        'Lompat', 'Lompat jauh'],
      ['jump', 'Begin', 'Touch'],
      ['jump', 'End', 'Touch'],
      ['jump', 'Begin', 'Touch'],
      ['jump', 'Cancel', 'Touch'],
      ['after-destroy', null, null],
    ]);
    const input = await ctx.client.inputSnapshot();
    expect(input.actions).toEqual([]);
  });

  it('dirty snapshot MouseBehavior/icon/capabilities + drain gui', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.drainDirty();
    const before = await ctx.client.inputSnapshot();
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      local CAS = game:GetService("ContextActionService")
      UIS.MouseBehavior = Enum.MouseBehavior.LockCenter
      UIS.MouseIconEnabled = false
      UIS.MouseIcon = "rbxassetid://123"
      CAS:BindAction("Act", function() end, true, Enum.KeyCode.R)
    `, 'input');
    const dirty = await ctx.client.drainDirty();
    expect(dirty.some((e) =>
      e.className === 'UserInputService' && e.gui)).toBe(true);
    expect(dirty.some((e) =>
      e.className === 'ContextActionService' && e.gui)).toBe(true);
    await ctx.client.setInputCapabilities({
      TouchEnabled: true, GamepadEnabled: true,
    });
    const after = await ctx.client.inputSnapshot();
    expect(after.seq).toBeGreaterThan(before.seq);
    expect(after.mouseBehavior).toBe('LockCenter');
    expect(after.mouseIconEnabled).toBe(false);
    expect(after.mouseIcon).toBe('rbxassetid://123');
    expect(after.actions.map((a) => a.name)).toEqual(['Act']);
    expect(after.actions[0]?.inputTypes).toEqual(['KeyCode:R']);
    expect(after.actions[0]?.buttonId).toBeTruthy();
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      record("caps", UIS.TouchEnabled, UIS.GamepadEnabled)
    `, 'input');
    expect(records).toEqual([['caps', true, true]]);
  });

  it('GuiButton Modal + UIS ModalEnabled derive (slice66)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      local gui = Instance.new("ScreenGui")
      gui.Name = "ModalGui"
      gui.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local frame = Instance.new("Frame")
      frame.Name = "Panel"
      frame.Visible = false
      frame.Parent = gui
      local img = Instance.new("ImageButton")
      img.Name = "Img"
      img.Parent = frame
      local txt = Instance.new("TextButton")
      txt.Name = "Txt"
      txt.Parent = gui
      record("defaults", img.Modal, txt.Modal,
        img.AutoButtonColor, UIS.ModalEnabled)
      img.Modal = true
      record("hidden-ancestor", UIS.ModalEnabled)
      frame.Visible = true
      record("visible", UIS.ModalEnabled)
      gui.Enabled = false
      record("gui-disabled", UIS.ModalEnabled)
      gui.Enabled = true
      img.Visible = false
      record("button-hidden", UIS.ModalEnabled)
      img.Visible = true
      record("visible-again", UIS.ModalEnabled)
      local ok = pcall(function()
        UIS.ModalEnabled = false
      end)
      record("readonly", ok, UIS.ModalEnabled)
      UIS:GetPropertyChangedSignal("ModalEnabled")
        :Connect(function()
          record("modal-signal", UIS.ModalEnabled)
        end)
    `, 'input');
    const before = await ctx.client.inputSnapshot();
    expect(before.modalEnabled).toBe(true);
    await ctx.client.run(`
      game:GetService("Players").LocalPlayer.PlayerGui
        .ModalGui.Panel.Img.Modal = false
    `, 'input');
    const after = await ctx.client.inputSnapshot();
    expect(after.modalEnabled).toBe(false);
    expect(after.seq).toBeGreaterThan(before.seq);
    expect(records).toEqual([
      ['defaults', false, false, true, false],
      ['hidden-ancestor', false],
      ['visible', true],
      ['gui-disabled', false],
      ['button-hidden', false],
      ['visible-again', true],
      ['readonly', false, true],
      // Sync snapshot pertama fire true, lalu
      // toggle Modal=false fire false.
      ['modal-signal', true],
      ['modal-signal', false],
    ]);
    // Host: modal terlihat memblokir pointer lock
    // kecuali tombol kanan ditahan (slice66).
    const lockBase = {
      mouseBehavior: 'LockCenter', mouseIcon: '',
      mouseIconEnabled: true,
      overrideMouseIconBehavior: 'None',
      modalEnabled: true,
    };
    expect(cursorDecision(lockBase)).toEqual({
      cursor: 'default', pointerLock: false,
      iconRejected: false,
    });
    expect(cursorDecision(lockBase, true)).toEqual({
      cursor: 'none', pointerLock: true,
      iconRejected: false,
    });
    expect(cursorDecision({
      ...lockBase, modalEnabled: false,
    }).pointerLock).toBe(true);
  });

  it('GuiService SelectedObject + SelectionGained/Lost (slice67)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local a = Instance.new("TextButton")
      a.Name = "A" a.Parent = gui
      local b = Instance.new("Frame")
      b.Name = "B" b.Parent = gui
      local c = Instance.new("ImageButton")
      c.Name = "C" c.Parent = gui
      record("defaults", a.Selectable, b.Selectable,
        c.Selectable, GS.SelectedObject)
      for _, obj in { a, b, c } do
        obj.SelectionGained:Connect(function()
          record("gained", obj.Name)
        end)
        obj.SelectionLost:Connect(function()
          record("lost", obj.Name)
        end)
      end
      GS.SelectedObject = a
      record("sel-a", GS.SelectedObject.Name)
      GS.SelectedObject = a
      local okFrame = pcall(function()
        GS.SelectedObject = b
      end)
      local okPart = pcall(function()
        GS.SelectedObject = Instance.new("Part")
      end)
      record("rejected", okFrame, okPart,
        GS.SelectedObject.Name)
      b.Selectable = true
      GS.SelectedObject = b
      GS.SelectedObject = nil
      GS.SelectedObject = c
      c.Selectable = false
      record("after-selectable-off", GS.SelectedObject)
      GS.SelectedObject = a
      a:Destroy()
      record("after-destroy", GS.SelectedObject)
      local d = Instance.new("TextButton")
      d.Name = "D" d.Parent = gui
      d.SelectionGained:Connect(function()
        record("gained", "D")
      end)
      GS.SelectedObject = d
      record("sel-d", GS.SelectedObject.Name)
    `, 'input');
    expect(records).toEqual([
      ['defaults', true, false, true, null],
      ['gained', 'A'],
      ['sel-a', 'A'],
      ['rejected', false, false, 'A'],
      ['lost', 'A'],
      ['gained', 'B'],
      ['lost', 'B'],
      ['gained', 'C'],
      ['lost', 'C'],
      ['after-selectable-off', null],
      ['gained', 'A'],
      ['lost', 'A'],
      ['after-destroy', null],
      ['gained', 'D'],
      ['sel-d', 'D'],
    ]);
  });

  it('SelectedObject reentrant Changed/Lost/Gained koheren (Dot PR140 R1)', async () => {
    // P2 Dot: Changed fire sebelum pasangan Lost/
    // Gained; callback Changed A->B yang memilih C
    // dulu fire Lost(B) tanpa Gained(B) dan Lost(A)
    // tertelan guard revisi. Nilai intermediate yang
    // tidak pernah gained focus tidak dapat pasangan
    // event; transisi committed tetap Lost->Gained.
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local btns = {}
      for _, name in { "A", "B", "C" } do
        local btn = Instance.new("TextButton")
        btn.Name = name btn.Parent = gui
        btns[name] = btn
        btn.SelectionGained:Connect(function()
          record("gained", name)
        end)
        btn.SelectionLost:Connect(function()
          record("lost", name)
        end)
      end
      local a, b, c = btns.A, btns.B, btns.C
      GS.SelectedObject = a
      -- Changed reentrant: A->B lalu callback pilih C.
      local armChanged = true
      GS:GetPropertyChangedSignal("SelectedObject")
        :Connect(function()
          if armChanged
            and GS.SelectedObject == b then
            armChanged = false
            GS.SelectedObject = c
          end
        end)
      GS.SelectedObject = b
      record("after-changed", GS.SelectedObject.Name)
      -- Lost reentrant: C->B, callback Lost(C) pilih A;
      -- B intermediate tanpa event.
      local armLost = true
      c.SelectionLost:Connect(function()
        if armLost then
          armLost = false
          GS.SelectedObject = a
        end
      end)
      GS.SelectedObject = b
      record("after-lost", GS.SelectedObject.Name)
      -- Gained reentrant: A->B, callback Gained(B)
      -- pilih C; B benar-benar gained lalu lost.
      local armGained = true
      b.SelectionGained:Connect(function()
        if armGained then
          armGained = false
          GS.SelectedObject = c
        end
      end)
      GS.SelectedObject = b
      record("after-gained", GS.SelectedObject.Name)
      -- Changed kembali ke nilai announced: C->B lalu
      -- callback pilih C lagi, tanpa event sama sekali.
      local armBack = true
      GS:GetPropertyChangedSignal("SelectedObject")
        :Connect(function()
          if armBack and GS.SelectedObject == b then
            armBack = false
            GS.SelectedObject = c
          end
        end)
      GS.SelectedObject = b
      record("after-back", GS.SelectedObject.Name)
    `, 'input');
    expect(records).toEqual([
      ['gained', 'A'],
      ['lost', 'A'],
      ['gained', 'C'],
      ['after-changed', 'C'],
      ['lost', 'C'],
      ['gained', 'A'],
      ['after-lost', 'A'],
      ['lost', 'A'],
      ['gained', 'B'],
      ['lost', 'B'],
      ['gained', 'C'],
      ['after-gained', 'C'],
      ['after-back', 'C'],
    ]);
  });

  it('SelectedObject self-Destroy di Gained tetap Lost sekali (Dot PR140 R2)', async () => {
    // P2 Dot: B self-Destroy di SelectionGained;
    // onDestroy membersihkan SelectedObject tetapi
    // announce bersarang kembali (announcing), lalu
    // cleanup sinyal Destroy memutus SelectionLost
    // sebelum drain luar sempat fire -> Lost hilang.
    // Terminal Lost wajib terkirim tepat sekali dan
    // drain lanjut ke seleksi berikutnya dari Lost.
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local btns = {}
      for _, name in { "A", "B", "C" } do
        local btn = Instance.new("TextButton")
        btn.Name = name btn.Parent = gui
        btns[name] = btn
        btn.SelectionGained:Connect(function()
          record("gained", name)
        end)
        btn.SelectionLost:Connect(function()
          record("lost", name)
        end)
      end
      local a, b, c = btns.A, btns.B, btns.C
      GS.SelectedObject = a
      b.SelectionGained:Connect(function()
        b:Destroy()
      end)
      b.SelectionLost:Connect(function()
        GS.SelectedObject = c
      end)
      GS.SelectedObject = b
      record("after", GS.SelectedObject.Name)
      -- Sibling: ancestor Destroy di Gained (kaskade
      -- ke announced) juga terminal Lost tepat sekali.
      local gui2 = Instance.new("ScreenGui")
      gui2.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local d = Instance.new("TextButton")
      d.Name = "D" d.Parent = gui2
      d.SelectionGained:Connect(function()
        record("gained", "D")
        gui2:Destroy()
      end)
      d.SelectionLost:Connect(function()
        record("lost", "D")
      end)
      GS.SelectedObject = d
      record("after-ancestor", GS.SelectedObject)
    `, 'input');
    expect(records).toEqual([
      ['gained', 'A'],
      ['lost', 'A'],
      ['gained', 'B'],
      ['lost', 'B'],
      ['gained', 'C'],
      ['after', 'C'],
      ['lost', 'C'],
      ['gained', 'D'],
      ['lost', 'D'],
      ['after-ancestor', null],
    ]);
  });

  it('NextSelection* navigasi DPad/panah (slice68)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local btns = {}
      for _, name in { "A", "B", "C" } do
        local btn = Instance.new("TextButton")
        btn.Name = name btn.Parent = gui
        btns[name] = btn
        btn.SelectionGained:Connect(function()
          record("gained", name)
        end)
        btn.SelectionLost:Connect(function()
          record("lost", name)
        end)
      end
      local a, b, c = btns.A, btns.B, btns.C
      record("defaults", a.NextSelectionDown,
        a.NextSelectionUp)
      a.NextSelectionDown = b
      b.NextSelectionUp = a
      b.NextSelectionRight = c
      c.NextSelectionLeft = c
      local frame = Instance.new("Frame")
      frame.Name = "F" frame.Parent = gui
      a.NextSelectionRight = frame
      local okPart = pcall(function()
        a.NextSelectionLeft = Instance.new("Part")
      end)
      record("rejected", okPart, a.NextSelectionLeft,
        a.NextSelectionDown.Name)
      GS.SelectedObject = a
    `, 'input');
    const press = async (key: string, type = 'Keyboard') => {
      await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type,
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type,
      });
    };
    await press('Down'); // A -> B
    await press('DPadRight', 'Gamepad1'); // B -> C
    await press('Left'); // C -> C (self, no-op)
    await press('Up'); // C tanpa NextSelectionUp: tetap
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel", GS.SelectedObject.Name)
      GS.SelectedObject = GS.SelectedObject.Parent.A
    `, 'input');
    await press('Right'); // A -> Frame non-selectable: tetap
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local gui = GS.SelectedObject.Parent
      gui.F.Selectable = true
      record("sel2", GS.SelectedObject.Name)
    `, 'input');
    await press('Right'); // A -> F sesudah Selectable=true
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel3", GS.SelectedObject.Name)
      local gui = GS.SelectedObject.Parent
      gui.A.NextSelectionDown:Destroy()
      GS.SelectedObject = gui.A
    `, 'input');
    await press('Down'); // target Destroy: tetap A
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel4", GS.SelectedObject.Name)
    `, 'input');
    expect(records).toEqual([
      ['defaults', null, null],
      ['rejected', false, null, 'B'],
      ['gained', 'A'],
      ['lost', 'A'], ['gained', 'B'],
      ['lost', 'B'], ['gained', 'C'],
      ['sel', 'C'],
      ['lost', 'C'], ['gained', 'A'],
      ['sel2', 'A'],
      ['lost', 'A'],
      ['sel3', 'F'],
      ['gained', 'A'],
      ['sel4', 'A'],
    ]);
  });

  it('GuiNavigationEnabled gate + processed pin (slice69, P3 PR141)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local CAS = game:GetService("ContextActionService")
      local gui = Instance.new("ScreenGui")
      gui.Parent = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local a = Instance.new("TextButton")
      a.Name = "A" a.Parent = gui
      local b = Instance.new("TextButton")
      b.Name = "B" b.Parent = gui
      a.NextSelectionDown = b
      b.NextSelectionUp = a
      for _, btn in { a, b } do
        local name = btn.Name
        btn.SelectionGained:Connect(function()
          record("gained", name)
        end)
        btn.SelectionLost:Connect(function()
          record("lost", name)
        end)
      end
      record("default", GS.GuiNavigationEnabled)
      GS.SelectedObject = a
      -- P3 PR141: arah processed (CAS Sink) dengan
      -- tetangga valid tidak memindahkan seleksi.
      CAS:BindAction("SinkDown", function()
        return Enum.ContextActionResult.Sink
      end, false, Enum.KeyCode.Down)
    `, 'input');
    const press = async (key: string, type = 'Keyboard') => {
      await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type,
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type,
      });
    };
    await press('Down'); // processed: tetap A
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local CAS = game:GetService("ContextActionService")
      record("sel-processed", GS.SelectedObject.Name)
      CAS:UnbindAction("SinkDown")
      GS.GuiNavigationEnabled = false
    `, 'input');
    await press('Down'); // gate off: tetap A
    await press('DPadDown', 'Gamepad1'); // tetap A
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-gated", GS.SelectedObject.Name)
      -- Assign eksplisit tetap jalan saat gate off.
      GS.SelectedObject = GS.SelectedObject.Parent.B
      record("sel-explicit", GS.SelectedObject.Name)
      GS.GuiNavigationEnabled = true
    `, 'input');
    await press('Up'); // gate on lagi: B -> A
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-final", GS.SelectedObject.Name,
        GS.GuiNavigationEnabled)
    `, 'input');
    expect(records).toEqual([
      ['default', true],
      ['gained', 'A'],
      ['sel-processed', 'A'],
      ['sel-gated', 'A'],
      ['lost', 'A'], ['gained', 'B'],
      ['sel-explicit', 'B'],
      ['lost', 'B'], ['gained', 'A'],
      ['sel-final', 'A', true],
    ]);
  });

  it('navigasi geometris NextSelection nil (slice70)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local playerGui = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local gui = Instance.new("ScreenGui")
      gui.Parent = playerGui
      local gui2 = Instance.new("ScreenGui")
      gui2.Enabled = false
      gui2.Parent = playerGui
      local function place(name, x, y, parent, className)
        local obj = Instance.new(className or "TextButton")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, 50, 0, 50)
        obj.Parent = parent or gui
        obj.SelectionGained:Connect(function()
          record("gained", name)
        end)
        obj.SelectionLost:Connect(function()
          record("lost", name)
        end)
        return obj
      end
      local a = place("A", 0, 0)
      local inv = place("I", 0, 60)
      inv.Visible = false
      place("B", 0, 120)
      place("C", 120, 120)
      place("D", 120, 0)
      -- Kandidat terdekat Right dari B, tapi ScreenGui
      -- Enabled=false: harus dilewati.
      place("E", 60, 120, gui2)
      place("F", 240, 0, gui, "Frame")
      GS.SelectedObject = a
    `, 'input');
    const press = async (key: string, type = 'Keyboard') => {
      await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type,
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type,
      });
    };
    await press('Down'); // A -> B (I invisible dilewati)
    await press('DPadRight', 'Gamepad1'); // B -> C (E disabled)
    await press('Up'); // C -> D (lurus, bukan diagonal A)
    await press('Left'); // D -> A
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local gui = GS.SelectedObject.Parent
      record("sel", GS.SelectedObject.Name)
      -- Eksplisit menang atas geometris terdekat B.
      gui.A.NextSelectionDown = gui.D
      -- Eksplisit invalid: tanpa fallback geometris.
      gui.D.NextSelectionDown = gui.F
    `, 'input');
    await press('Down'); // A -> D eksplisit
    await press('Down'); // D -> F non-selectable: tetap D
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-final", GS.SelectedObject.Name)
      -- Dot PR143 R1 P2: kandidat nearer fully
      -- clipped (ClipsDescendants / scrolled-out
      -- ScrollingFrame) dilewati walau Visible +
      -- Enabled; farther visible menang. Sebagian
      -- terlihat tetap eligible.
      local playerGui = game:GetService("Players")
        .LocalPlayer.PlayerGui
      GS.SelectedObject.Parent.Enabled = false
      local gui3 = Instance.new("ScreenGui")
      gui3.Parent = playerGui
      local function place3(name, x, y, parent, className)
        local obj = Instance.new(className or "TextButton")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, 50, 0, 50)
        obj.Parent = parent or gui3
        obj.SelectionGained:Connect(function()
          record("gained", name)
        end)
        obj.SelectionLost:Connect(function()
          record("lost", name)
        end)
        return obj
      end
      local a2 = place3("A2", 0, 0)
      local clip = place3("Clip", 0, 60, gui3, "Frame")
      clip.ClipsDescendants = true
      -- Abs 0,160..210, clip 60..110: fully clipped,
      -- nearer Down dari A2 daripada B2.
      place3("Clipped", 0, 100, clip)
      place3("B2", 0, 240)
      local sf = place3("SF", 200, 60, gui3,
        "ScrollingFrame")
      -- Abs 200,160..210, viewport 60..110:
      -- scrolled-out, nearer Right dari B2 dari C2.
      place3("Scrolled", 0, 100, sf)
      place3("C2", 400, 240)
      local clip2 = place3("Clip2", 400, 300, gui3,
        "Frame")
      clip2.Size = UDim2.new(0, 50, 0, 30)
      clip2.ClipsDescendants = true
      -- Abs 400,320..370, clip 300..330: sebagian
      -- terlihat, eligible Down dari C2.
      place3("Partial", 0, 20, clip2)
      GS.SelectedObject = a2
    `, 'input');
    await press('Down'); // A2 -> B2 (Clipped dilewati)
    await press('Right'); // B2 -> C2 (Scrolled dilewati)
    await press('Down'); // C2 -> Partial (sebagian terlihat)
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-clip", GS.SelectedObject.Name)
      -- Dot PR143 R2 P2: viewport HUD root (tes
      -- 960x640) meng-clip walau tanpa clip
      -- ancestor: slide-out fully off-viewport
      -- nearer dilewati, farther visible menang;
      -- sebagian di tepi viewport tetap eligible.
      local playerGui = game:GetService("Players")
        .LocalPlayer.PlayerGui
      GS.SelectedObject.Parent.Parent.Enabled = false
      local gui4 = Instance.new("ScreenGui")
      gui4.Parent = playerGui
      local function place4(name, x, y)
        local obj = Instance.new("TextButton")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, 50, 0, 50)
        obj.Parent = gui4
        obj.SelectionGained:Connect(function()
          record("gained", name)
        end)
        obj.SelectionLost:Connect(function()
          record("lost", name)
        end)
        return obj
      end
      local a3 = place4("A3", 0, 0)
      -- Center (25,725): Down score 700 dari A3,
      -- fully di bawah viewport 640.
      place4("OffBottom", 0, 700)
      -- Center (325,145): score 120+2*300=720,
      -- farther tapi terlihat.
      place4("B3", 300, 120)
      -- 620..670: sebagian di tepi bawah 640.
      place4("Edge", 300, 620)
      GS.SelectedObject = a3
    `, 'input');
    await press('Down'); // A3 -> B3 (OffBottom dilewati)
    await press('Down'); // B3 -> Edge (sebagian terlihat)
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local playerGui = game:GetService("Players")
        .LocalPlayer.PlayerGui
      GS.SelectedObject.Parent.Enabled = false
      local gui5 = Instance.new("ScreenGui")
      gui5.Parent = playerGui
      local function place5(name, x, y)
        local obj = Instance.new("TextButton")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, 50, 0, 50)
        obj.Parent = gui5
        obj.SelectionGained:Connect(function()
          record("gained", name)
        end)
        obj.SelectionLost:Connect(function()
          record("lost", name)
        end)
        return obj
      end
      local a4 = place5("A4", 400, 300)
      -- Center (-175,325): Left score 600 dari
      -- A4, fully di kiri viewport.
      place5("OffLeft", -200, 300)
      -- Center (25,445): score 400+2*120=640.
      place5("VisibleLeft", 0, 420)
      GS.SelectedObject = a4
    `, 'input');
    await press('Left'); // A4 -> VisibleLeft (OffLeft dilewati)
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-viewport", GS.SelectedObject.Name)
    `, 'input');
    expect(records).toEqual([
      ['gained', 'A'],
      ['lost', 'A'], ['gained', 'B'],
      ['lost', 'B'], ['gained', 'C'],
      ['lost', 'C'], ['gained', 'D'],
      ['lost', 'D'], ['gained', 'A'],
      ['sel', 'A'],
      ['lost', 'A'], ['gained', 'D'],
      ['sel-final', 'D'],
      ['lost', 'D'], ['gained', 'A2'],
      ['lost', 'A2'], ['gained', 'B2'],
      ['lost', 'B2'], ['gained', 'C2'],
      ['lost', 'C2'], ['gained', 'Partial'],
      ['sel-clip', 'Partial'],
      ['lost', 'Partial'], ['gained', 'A3'],
      ['lost', 'A3'], ['gained', 'B3'],
      ['lost', 'B3'], ['gained', 'Edge'],
      ['lost', 'Edge'], ['gained', 'A4'],
      ['lost', 'A4'], ['gained', 'VisibleLeft'],
      ['sel-viewport', 'VisibleLeft'],
    ]);
  });

  it('AutoSelectGuiEnabled auto-select pertama (slice71)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local playerGui = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local gui = Instance.new("ScreenGui")
      gui.Parent = playerGui
      local function place(name, x, y, parent)
        local obj = Instance.new("TextButton")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, 50, 0, 50)
        obj.Parent = parent or gui
        obj.SelectionGained:Connect(function()
          record("gained", name)
        end)
        obj.SelectionLost:Connect(function()
          record("lost", name)
        end)
        return obj
      end
      -- Urutan baca: y lalu x. Invisible/off-viewport
      -- di atas tidak eligible.
      local inv = place("Inv", 0, 0)
      inv.Visible = false
      place("Off", 0, -100)
      place("Right", 200, 100)
      place("First", 0, 100)
      place("Below", 0, 200)
      record("default", GS.AutoSelectGuiEnabled,
        GS.SelectedObject)
      -- P3 PR144: CAS Sink saat SelectedObject nil
      -- tidak boleh auto-select (processed).
      local CAS = game:GetService("ContextActionService")
      CAS:BindAction("SinkDown", function(_, state)
        record("sink", state.Name)
        return Enum.ContextActionResult.Sink
      end, false, Enum.KeyCode.Down)
    `, 'input');
    const press = async (key: string, type = 'Keyboard') => {
      await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type,
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type,
      });
    };
    await press('Down'); // CAS Sink + nil: tetap nil
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-sink-nil", GS.SelectedObject)
      game:GetService("ContextActionService")
        :UnbindAction("SinkDown")
    `, 'input');
    await press('DPadDown', 'Gamepad1'); // nil -> First saja
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel", GS.SelectedObject.Name)
      GS.SelectedObject = nil
      GS.AutoSelectGuiEnabled = false
    `, 'input');
    await press('Down'); // AutoSelect off: tetap nil
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-off", GS.SelectedObject)
      GS.AutoSelectGuiEnabled = true
      GS.GuiNavigationEnabled = false
    `, 'input');
    await press('Down'); // gate navigasi off: tetap nil
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-gate-off", GS.SelectedObject)
      GS.GuiNavigationEnabled = true
    `, 'input');
    await press('Up'); // nil -> First lagi
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-again", GS.SelectedObject.Name)
    `, 'input');
    expect(records).toEqual([
      ['default', true, null],
      ['sink', 'Begin'],
      ['sink', 'End'],
      ['sel-sink-nil', null],
      ['gained', 'First'],
      ['sel', 'First'],
      ['lost', 'First'],
      ['sel-off', null],
      ['sel-gate-off', null],
      ['gained', 'First'],
      ['sel-again', 'First'],
    ]);
  });

  it('AddSelectionParent membatasi kandidat (slice72)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local playerGui = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local gui = Instance.new("ScreenGui")
      gui.Parent = playerGui
      local panel = Instance.new("Frame")
      panel.Name = "Panel"
      panel.Position = UDim2.new(0, 0, 0, 300)
      panel.Size = UDim2.new(0, 200, 0, 200)
      panel.Parent = gui
      local function place(name, x, y, parent)
        local obj = Instance.new("TextButton")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, 50, 0, 50)
        obj.Parent = parent or gui
        return obj
      end
      local outside = place("Outside", 0, 0)
      local inside = place("Inside", 0, 0, panel)
      local inside2 = place("Inside2", 0, 100, panel)
      outside.NextSelectionDown = inside2
      inside.NextSelectionDown = outside
      GS:AddSelectionParent("panel", panel)
      record("registered")
    `, 'input');
    const press = async (key: string) => {
      await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type: 'Keyboard',
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type: 'Keyboard',
      });
    };
    await press('Down'); // auto-select hanya Inside
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel", GS.SelectedObject.Name)
    `, 'input');
    await press('Down'); // eksplisit Outside ditolak gate
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-explicit-out", GS.SelectedObject.Name)
      GS:RemoveSelectionParent("panel")
      GS.SelectedObject = nil
    `, 'input');
    await press('Down'); // tanpa batas: Outside lagi
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-removed", GS.SelectedObject.Name)
      local okName = pcall(function()
        GS:AddSelectionParent("", GS)
      end)
      local okParent = pcall(function()
        GS:AddSelectionParent("x", nil)
      end)
      record("invalid", okName, okParent)
    `, 'input');
    expect(records).toEqual([
      ['registered'],
      ['sel', 'Inside'],
      ['sel-explicit-out', 'Inside'],
      ['sel-removed', 'Outside'],
      ['invalid', false, false],
    ]);
  });

  it('SelectionImageObject + registry Destroy/rename (slice73/P3 PR145)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local playerGui = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local gui = Instance.new("ScreenGui")
      gui.Parent = playerGui
      local function place(name, x, y, parent)
        local o = Instance.new("TextButton")
        o.Name = name
        o.Position = UDim2.new(0, x, 0, y)
        o.Size = UDim2.new(0, 50, 0, 50)
        o.Parent = parent or gui
        return o
      end
      local panel = Instance.new("Frame")
      panel.Name = "Panel"
      panel.Position = UDim2.new(0, 0, 0, 300)
      panel.Size = UDim2.new(0, 200, 0, 200)
      panel.Parent = gui
      local outside = place("Outside", 0, 0)
      local inside = place("Inside", 0, 0, panel)
      GS:AddSelectionParent("panel", panel)
      panel.Name = "Renamed"
      record("image-default", GS.SelectionImageObject)
      -- P3 Dot PR146: amati Changed + property
      -- signal; reset Destroy tepat satu notifikasi,
      -- assignment destroyed ditolak nilai lama utuh.
      local changedCount, propCount = 0, 0
      GS.Changed:Connect(function(prop)
        if prop == "SelectionImageObject" then
          changedCount += 1
        end
      end)
      GS:GetPropertyChangedSignal("SelectionImageObject")
        :Connect(function() propCount += 1 end)
      local img = Instance.new("ImageLabel")
      img.Parent = gui
      GS.SelectionImageObject = img
      record("image-set", GS.SelectionImageObject == img,
        changedCount, propCount)
      local okPart = pcall(function()
        GS.SelectionImageObject = Instance.new("Part")
      end)
      record("image-invalid", okPart,
        GS.SelectionImageObject == img, changedCount)
      img:Destroy()
      record("image-destroyed", GS.SelectionImageObject,
        changedCount, propCount)
      local imgB = Instance.new("ImageLabel")
      imgB.Parent = gui
      GS.SelectionImageObject = imgB
      local dead = Instance.new("ImageLabel")
      dead.Parent = gui
      dead:Destroy()
      local okDead = pcall(function()
        GS.SelectionImageObject = dead
      end)
      record("image-dead-assign", okDead,
        GS.SelectionImageObject == imgB, changedCount)
      _G._outside = outside
      _G._panel = panel
    `, 'input');
    const press = async (key: string) => {
      await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type: 'Keyboard',
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type: 'Keyboard',
      });
    };
    await press('Down'); // rename: registry tetap Inside
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-renamed", GS.SelectedObject.Name)
      local pg = game:GetService("Players").LocalPlayer.PlayerGui
      pg:FindFirstChildOfClass("ScreenGui")
        :FindFirstChild("Renamed"):Destroy()
      GS.SelectedObject = nil
    `, 'input');
    await press('Down'); // parent Destroy: tanpa batas
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-destroyed-parent", GS.SelectedObject.Name)
      local gui = game:GetService("Players")
        .LocalPlayer.PlayerGui
        :FindFirstChildOfClass("ScreenGui")
      local panel2 = Instance.new("Frame")
      panel2.Name = "Panel2"
      panel2.Position = UDim2.new(0, 0, 0, 300)
      panel2.Size = UDim2.new(0, 200, 0, 200)
      panel2.Parent = gui
      local inside2 = Instance.new("TextButton")
      inside2.Name = "Inside2"
      inside2.Size = UDim2.new(0, 50, 0, 50)
      inside2.Parent = panel2
      GS:AddSelectionParent("panel", panel2)
      -- P3 Dot PR146: replacement saat panel2 masih
      -- hidup; hanya kandidat panel3 eligible,
      -- implementasi tolak-overwrite-aktif gagal.
      local panel3 = Instance.new("Frame")
      panel3.Name = "Panel3"
      panel3.Position = UDim2.new(0, 0, 0, 300)
      panel3.Size = UDim2.new(0, 200, 0, 200)
      panel3.Parent = gui
      local inside3 = Instance.new("TextButton")
      inside3.Name = "Inside3"
      inside3.Size = UDim2.new(0, 50, 0, 50)
      inside3.Parent = panel3
      GS:AddSelectionParent("panel", panel3)
      GS.SelectedObject = nil
    `, 'input');
    await press('Down'); // replacement live nama sama
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("sel-replacement", GS.SelectedObject.Name)
    `, 'input');
    expect(records).toEqual([
      ['image-default', null],
      ['image-set', true, 1, 1],
      ['image-invalid', false, true, 1],
      ['image-destroyed', null, 2, 2],
      ['image-dead-assign', false, true, 3],
      ['sel-renamed', 'Inside'],
      ['sel-destroyed-parent', 'Outside'],
      ['sel-replacement', 'Inside3'],
    ]);
  });

  it('StarterGui CoreGui state + signal (slice74)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local SG = game:GetService("StarterGui")
      local T = Enum.CoreGuiType
      record("default", SG:GetCoreGuiEnabled(T.All),
        SG:GetCoreGuiEnabled(T.PlayerList),
        SG:GetCoreGuiEnabled(T.EmotesMenu))
      SG.CoreGuiChangedSignal:Connect(
        function(coreType, enabled)
          record("changed", tostring(coreType), enabled)
        end)
      SG:SetCoreGuiEnabled(T.PlayerList, false)
      SG:SetCoreGuiEnabled(T.PlayerList, false)
      record("one-off", SG:GetCoreGuiEnabled(T.All),
        SG:GetCoreGuiEnabled(T.PlayerList),
        SG:GetCoreGuiEnabled(T.Chat))
      SG:SetCoreGuiEnabled(T.All, false)
      record("all-off", SG:GetCoreGuiEnabled(T.All),
        SG:GetCoreGuiEnabled(T.Health))
      SG:SetCoreGuiEnabled(T.Chat, true)
      record("chat-on", SG:GetCoreGuiEnabled(T.All),
        SG:GetCoreGuiEnabled(T.Chat))
      SG:SetCoreGuiEnabled(T.All, true)
      record("all-on", SG:GetCoreGuiEnabled(T.All))
      local okEnum = pcall(function()
        SG:SetCoreGuiEnabled(Enum.Font.Legacy, false)
      end)
      local okBool = pcall(function()
        SG:SetCoreGuiEnabled(T.Chat, "false")
      end)
      local okGet = pcall(function()
        return SG:GetCoreGuiEnabled("Chat")
      end)
      record("invalid", okEnum, okBool, okGet,
        SG:GetCoreGuiEnabled(T.All),
        SG:GetCoreGuiEnabled(T.Chat))
      -- Dot PR147 R1: callback PlayerList membalik
      -- Health (belum diumumkan) true lalu false;
      -- notifikasi Health=false batch luar basi
      -- tidak boleh terkirim ulang.
      local flipped = false
      SG.CoreGuiChangedSignal:Connect(
        function(coreType, enabled)
          if not flipped and not enabled
            and tostring(coreType)
              == "Enum.CoreGuiType.PlayerList" then
            flipped = true
            SG:SetCoreGuiEnabled(T.Health, true)
            SG:SetCoreGuiEnabled(T.Health, false)
          end
        end)
      SG:SetCoreGuiEnabled(T.All, false)
      record("flip-twice", SG:GetCoreGuiEnabled(T.All),
        SG:GetCoreGuiEnabled(T.Health))
    `, 'input');
    await ctx.server.run(`
      local SG = game:GetService("StarterGui")
      local okServer = pcall(function()
        SG:SetCoreGuiEnabled(Enum.CoreGuiType.All, false)
      end)
      record("server-set", okServer,
        SG:GetCoreGuiEnabled(Enum.CoreGuiType.All))
    `, 'input');
    expect(records).toEqual([
      ['default', true, true, true],
      ['changed', 'Enum.CoreGuiType.PlayerList', false],
      ['one-off', false, false, true],
      ['changed', 'Enum.CoreGuiType.Health', false],
      ['changed', 'Enum.CoreGuiType.Backpack', false],
      ['changed', 'Enum.CoreGuiType.Chat', false],
      ['changed', 'Enum.CoreGuiType.EmotesMenu', false],
      ['all-off', false, false],
      ['changed', 'Enum.CoreGuiType.Chat', true],
      ['chat-on', false, true],
      ['changed', 'Enum.CoreGuiType.PlayerList', true],
      ['changed', 'Enum.CoreGuiType.Health', true],
      ['changed', 'Enum.CoreGuiType.Backpack', true],
      ['changed', 'Enum.CoreGuiType.EmotesMenu', true],
      ['all-on', true],
      ['invalid', false, false, false, true, true],
      ['changed', 'Enum.CoreGuiType.PlayerList', false],
      ['changed', 'Enum.CoreGuiType.Health', true],
      ['changed', 'Enum.CoreGuiType.Health', false],
      ['changed', 'Enum.CoreGuiType.Backpack', false],
      ['changed', 'Enum.CoreGuiType.Chat', false],
      ['changed', 'Enum.CoreGuiType.EmotesMenu', false],
      ['flip-twice', false, false],
      ['server-set', false, true],
    ]);
  });

  it('StarterGui SetCore/GetCore registry lokal (slice75)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local SG = game:GetService("StarterGui")
      record("default", SG:GetCore("TopbarEnabled"),
        SG:GetCore("BadgesNotificationsActive"),
        SG:GetCore("ResetButtonCallback"),
        SG:GetCore("SendNotification"))
      SG:SetCore("TopbarEnabled", false)
      SG:SetCore("BadgesNotificationsActive", false)
      local cb = function() end
      SG:SetCore("ResetButtonCallback", cb)
      record("set", SG:GetCore("TopbarEnabled"),
        SG:GetCore("BadgesNotificationsActive"),
        SG:GetCore("PointsNotificationsActive"),
        SG:GetCore("ResetButtonCallback") == cb)
      local bindable = Instance.new("BindableEvent")
      SG:SetCore("ResetButtonCallback", bindable)
      record("bindable",
        SG:GetCore("ResetButtonCallback") == bindable)
      SG:SetCore("ResetButtonCallback", false)
      record("reset-off", SG:GetCore("ResetButtonCallback"))
      SG:SetCore("SendNotification",
        { Title = "Halo", Text = "Isi", Duration = 5,
          Button1 = "OK" })
      record("notif", SG:GetCore("SendNotification"))
      local okBool = pcall(function()
        SG:SetCore("TopbarEnabled", "false") end)
      local okUnknown = pcall(function()
        SG:SetCore("TidakAda", true) end)
      local okGetUnknown = pcall(function()
        return SG:GetCore("TidakAda") end)
      local okNotif = pcall(function()
        SG:SetCore("SendNotification", { Title = "X" }) end)
      local okDuration = pcall(function()
        SG:SetCore("SendNotification",
          { Title = "X", Text = "Y", Duration = -1 }) end)
      local okCb = pcall(function()
        SG:SetCore("ResetButtonCallback", "cb") end)
      local okName = pcall(function()
        SG:SetCore(5, true) end)
      record("invalid", okBool, okUnknown, okGetUnknown,
        okNotif, okDuration, okCb, okName,
        SG:GetCore("TopbarEnabled"),
        SG:GetCore("ResetButtonCallback"))
    `, 'input');
    await ctx.server.run(`
      local SG = game:GetService("StarterGui")
      local okServer = pcall(function()
        SG:SetCore("TopbarEnabled", false) end)
      record("server-set", okServer,
        SG:GetCore("TopbarEnabled"))
    `, 'input');
    expect(records).toEqual([
      ['default', true, true, null, null],
      ['set', false, false, true, true],
      ['bindable', true],
      ['reset-off', false],
      ['notif', null],
      ['invalid', false, false, false, false, false,
        false, false, false, false],
      ['server-set', false, true],
    ]);
  });

  it('SendNotification diagnostik bounded eviction (Dot PR148 R1)', async () => {
    // Lifecycle deterministik: cap 32 proyeksi skema;
    // entri ke-33 mengeviksi tertua (teramati telemetry
    // sekali, anti-flood), kiriman berikutnya tidak
    // menambah retensi/log eviksi baru. Callback +
    // field asing tidak ikut tersimpan (proyeksi).
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    const evictions = () => ctx.telemetry().filter(
      (entry) => entry.detail.includes('evicted tertua'));
    await ctx.client.run(`
      local SG = game:GetService("StarterGui")
      local captured = { marker = true }
      for i = 1, 32 do
        SG:SetCore("SendNotification", {
          Title = "N" .. i, Text = string.rep("x", 300),
          Duration = 5, Callback = function()
            return captured end,
          Asing = captured })
      end
      record("at-cap", SG:GetCore("SendNotification"))
    `, 'input');
    expect(evictions()).toEqual([]);
    // Pin privat (Dot PR148 R2 P3): count/order/field
    // terproyeksi apa adanya, tanpa Callback/Asing.
    const atCap = await ctx.client.coreNotifications();
    expect(atCap).toHaveLength(32);
    expect(atCap.map((e) => e.Title)).toEqual(
      Array.from({ length: 32 }, (_, i) => `N${i + 1}`));
    expect(atCap[0]).toEqual({
      Title: 'N1', Text: 'x'.repeat(256),
      Duration: 5, hasCallback: true,
    });
    expect(atCap[31]).toEqual({
      Title: 'N32', Text: 'x'.repeat(256),
      Duration: 5, hasCallback: true,
    });
    await ctx.client.run(`
      local SG = game:GetService("StarterGui")
      SG:SetCore("SendNotification",
        { Title = "N33", Text = "Isi" })
      for i = 34, 133 do
        SG:SetCore("SendNotification",
          { Title = "N" .. i, Text = "Isi" })
      end
      record("after", SG:GetCore("SendNotification"))
    `, 'input');
    expect(records).toEqual([
      ['at-cap', null],
      ['after', null],
    ]);
    const entries = evictions();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.api).toBe('StarterGui:SetCore');
    expect(entries[0]!.detail).toContain('cap 32');
    expect(entries[0]!.detail).toContain('retained 32');
    expect(entries[0]!.detail).toContain('evicted tertua N1');
    // Eviksi berlanjut tiap overflow (bukan hanya
    // pertama): 133 kiriman -> tertahan N102..N133.
    const retained = await ctx.client.coreNotifications();
    expect(retained).toHaveLength(32);
    expect(retained.map((e) => e.Title)).toEqual(
      Array.from({ length: 32 }, (_, i) => `N${102 + i}`));
    expect(retained[0]).toEqual({
      Title: 'N102', Text: 'Isi', hasCallback: false,
    });
    expect(retained[31]).toEqual({
      Title: 'N133', Text: 'Isi', hasCallback: false,
    });
  });

  it('StarterGui ResetPlayerGuiOnSpawn + ScreenOrientation (slice76)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local SG = game:GetService("StarterGui")
      local PG = game:GetService("Players").LocalPlayer.PlayerGui
      record("default", SG.ResetPlayerGuiOnSpawn,
        tostring(SG.ScreenOrientation),
        tostring(PG.ScreenOrientation))
      SG.Changed:Connect(function(prop)
        record("changed", prop) end)
      SG.ResetPlayerGuiOnSpawn = false
      SG.ScreenOrientation = Enum.ScreenOrientation.Portrait
      PG.ScreenOrientation = Enum.ScreenOrientation.Sensor
      record("set", SG.ResetPlayerGuiOnSpawn,
        tostring(SG.ScreenOrientation),
        tostring(PG.ScreenOrientation),
        Enum.ScreenOrientation.LandscapeLeft.Value,
        Enum.ScreenOrientation.LandscapeSensor.Value,
        Enum.ScreenOrientation.Sensor.Value)
      local okEnum = pcall(function()
        SG.ScreenOrientation = Enum.CoreGuiType.All end)
      local okType = pcall(function()
        PG.ScreenOrientation = "Portrait" end)
      local okBool = pcall(function()
        SG.ResetPlayerGuiOnSpawn = "false" end)
      record("invalid", okEnum, okType, okBool,
        SG.ResetPlayerGuiOnSpawn,
        tostring(SG.ScreenOrientation),
        tostring(PG.ScreenOrientation))
    `, 'input');
    expect(records).toEqual([
      ['default', true,
        'Enum.ScreenOrientation.LandscapeSensor',
        'Enum.ScreenOrientation.LandscapeSensor'],
      ['changed', 'ResetPlayerGuiOnSpawn'],
      ['changed', 'ScreenOrientation'],
      ['set', false,
        'Enum.ScreenOrientation.Portrait',
        'Enum.ScreenOrientation.Sensor', 0, 2, 4],
      ['invalid', false, false, false, false,
        'Enum.ScreenOrientation.Portrait',
        'Enum.ScreenOrientation.Sensor'],
    ]);
    // Authored bundle: PlayerGui awal menyalin
    // StarterGui.ScreenOrientation.
    const authored: unknown[][] = [];
    const ctx2 = await contexts(authored, [
      root[0]!, root[1]!,
      {
        ...root[2]!,
        properties: {
          ResetPlayerGuiOnSpawn: false,
          ScreenOrientation: {
            $type: 'Enum',
            value: { enum: 'ScreenOrientation', name: 'Portrait' },
          },
        },
      },
    ]);
    await ctx2.client.run(`
      local SG = game:GetService("StarterGui")
      local PG = game:GetService("Players").LocalPlayer.PlayerGui
      record("authored", SG.ResetPlayerGuiOnSpawn,
        tostring(SG.ScreenOrientation),
        tostring(PG.ScreenOrientation))
    `, 'input');
    expect(authored).toEqual([
      ['authored', false,
        'Enum.ScreenOrientation.Portrait',
        'Enum.ScreenOrientation.Portrait'],
    ]);
    // Authored invalid (Dot PR149 R1 P2): hidrasi
    // memvalidasi — Reset non-boolean dan
    // ScreenOrientation enum salah jenis/nama tak
    // dikenal jatuh ke default, bukan lolos apa
    // adanya lalu tersalin ke PlayerGui.
    for (const bad of [
      {
        ResetPlayerGuiOnSpawn: 'false',
        ScreenOrientation: {
          $type: 'Enum',
          value: { enum: 'CoreGuiType', name: 'All' },
        },
      },
      {
        ResetPlayerGuiOnSpawn: 0,
        ScreenOrientation: {
          $type: 'Enum',
          value: { enum: 'ScreenOrientation', name: 'Bogus' },
        },
      },
    ]) {
      const invalid: unknown[][] = [];
      const ctx3 = await contexts(invalid, [
        root[0]!, root[1]!,
        { ...root[2]!, properties: bad },
      ]);
      await ctx3.client.run(`
        local SG = game:GetService("StarterGui")
        local PG = game:GetService("Players").LocalPlayer.PlayerGui
        record("invalid-authored", SG.ResetPlayerGuiOnSpawn,
          tostring(SG.ScreenOrientation),
          tostring(PG.ScreenOrientation))
      `, 'input');
      expect(invalid).toEqual([
        ['invalid-authored', true,
          'Enum.ScreenOrientation.LandscapeSensor',
          'Enum.ScreenOrientation.LandscapeSensor'],
      ]);
    }
  });

  it('StarterGui ShowDevelopmentGui + PlayerGui TopbarTransparency (slice77)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local SG = game:GetService("StarterGui")
      local PG = game:GetService("Players").LocalPlayer.PlayerGui
      record("default", SG.ShowDevelopmentGui,
        PG.TopbarTransparency)
      SG.Changed:Connect(function(prop)
        record("changed", prop) end)
      PG.Changed:Connect(function(prop)
        record("pg-changed", prop) end)
      SG.ShowDevelopmentGui = false
      PG.TopbarTransparency = 0.5
      record("runtime-half", PG.TopbarTransparency)
      PG.TopbarTransparency = 1
      record("runtime-full", PG.TopbarTransparency)
      PG.TopbarTransparency = 0
      local okBool = pcall(function()
        SG.ShowDevelopmentGui = "false" end)
      local okOver = pcall(function()
        PG.TopbarTransparency = 1.5 end)
      local okUnder = pcall(function()
        PG.TopbarTransparency = -0.1 end)
      local okNan = pcall(function()
        PG.TopbarTransparency = 0/0 end)
      local okInf = pcall(function()
        PG.TopbarTransparency = math.huge end)
      local okStr = pcall(function()
        PG.TopbarTransparency = "0.5" end)
      record("invalid", okBool, okOver, okUnder,
        okNan, okInf, okStr, SG.ShowDevelopmentGui,
        PG.TopbarTransparency)
    `, 'input');
    expect(records).toEqual([
      ['default', true, 0],
      ['changed', 'ShowDevelopmentGui'],
      ['pg-changed', 'TopbarTransparency'],
      // P3 Dot PR151: nilai runtime sesudah assignment
      // 0.5/1 dibaca langsung, bukan hanya sinyal.
      ['runtime-half', 0.5],
      ['pg-changed', 'TopbarTransparency'],
      ['runtime-full', 1],
      ['pg-changed', 'TopbarTransparency'],
      ['invalid', false, false, false, false, false,
        false, false, 0],
    ]);
    // Authored valid dipertahankan; authored invalid
    // jatuh ke default (pola slice76).
    for (const [props, expected] of [
      [{ ShowDevelopmentGui: false }, false],
      [{ ShowDevelopmentGui: 'false' }, true],
      [{ ShowDevelopmentGui: 0 }, true],
    ] as const) {
      const authored: unknown[][] = [];
      const ctx2 = await contexts(authored, [
        root[0]!, root[1]!,
        { ...root[2]!, properties: props },
      ]);
      await ctx2.client.run(`
        local SG = game:GetService("StarterGui")
        record("authored", SG.ShowDevelopmentGui)
      `, 'input');
      expect(authored).toEqual([['authored', expected]]);
    }
    // P3 Dot PR150: nilai baca PlayerGui authored
    // valid dipertahankan, invalid jatuh ke default 0.
    for (const [value, expected] of [
      [0.5, 0.5], [1, 1], [1.5, 0], [-0.1, 0],
      ['0.5', 0],
    ] as const) {
      const authored: unknown[][] = [];
      const ctx2 = await contexts(authored, [
        ...root,
        {
          id: 'game/playergui-authored',
          className: 'PlayerGui',
          name: 'PlayerGuiAuthored',
          parentId: 'game',
          properties: { TopbarTransparency: value },
        },
      ]);
      await ctx2.client.run(`
        local authored = game:FindFirstChild(
          "PlayerGuiAuthored")
        record("authored-pg", authored.TopbarTransparency)
      `, 'input');
      expect(authored).toEqual([['authored-pg', expected]]);
    }
  });

  it('PlayerGui GetGuiObjectsAtPosition (slice78)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local PG = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local gui = Instance.new("ScreenGui")
      gui.Parent = PG
      local function place(name, x, y, w, h, z, parent)
        local obj = Instance.new("Frame")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, w, 0, h)
        obj.ZIndex = z
        obj.Parent = parent or gui
        return obj
      end
      local back = place("Back", 0, 0, 200, 200, 1)
      place("Child", 10, 10, 50, 50, 1, back)
      place("Front", 20, 20, 50, 50, 5)
      local inv = place("Inv", 0, 0, 200, 200, 9)
      inv.Visible = false
      local clip = place("Clip", 300, 0, 50, 50, 1)
      clip.ClipsDescendants = true
      place("Clipped", 20, 0, 100, 50, 2, clip)
      local off = Instance.new("ScreenGui")
      off.Enabled = false
      off.Parent = PG
      place("DisabledGui", 0, 0, 200, 200, 8, off)
      -- Dot PR151 R1 P2: container UIPageLayout
      -- mengklip implisit meski ClipsDescendants=false
      -- (cermin overflow DomHud); halaman kedua di
      -- kanan frame 100x100 tidak boleh ter-query.
      local pager = place("Pager", 500, 0, 100, 100, 1)
      local pageLayout = Instance.new(
        "UIPageLayout", pager)
      local pageA = place("PageA", 0, 0, 100, 100, 1,
        pager)
      pageA.LayoutOrder = 1
      local pageB = place("PageB", 0, 0, 100, 100, 1,
        pager)
      pageB.LayoutOrder = 2
      local function names(x, y)
        local out = {}
        for _, obj in PG:GetGuiObjectsAtPosition(x, y) do
          table.insert(out, obj.Name)
        end
        return table.concat(out, ",")
      end
      record("hit", names(30, 30))
      record("edge-in", names(0, 0))
      record("edge-out", names(200, 30))
      record("clip-in", names(340, 25))
      record("clip-out", names(380, 25))
      record("miss", names(900, 600))
      record("page-active", names(550, 50))
      record("page-hidden", names(650, 50))
      pageLayout:Next()
      record("page-next-active", names(550, 50))
      record("page-prev-hidden", names(450, 50))
      local okStr = pcall(function()
        return PG:GetGuiObjectsAtPosition("30", 30) end)
      local okNan = pcall(function()
        return PG:GetGuiObjectsAtPosition(0/0, 30) end)
      record("invalid", okStr, okNan)
    `, 'input');
    expect(records).toEqual([
      // ZIndex menurun; Child (dalam Back, z sama)
      // di atas Back karena lebih dalam; Inv tak
      // terlihat + DisabledGui Enabled=false absen.
      ['hit', 'Front,Child,Back'],
      ['edge-in', 'Back'],
      ['edge-out', ''],
      ['clip-in', 'Clipped,Clip'],
      ['clip-out', ''],
      ['miss', ''],
      // Halaman aktif di dalam pager; halaman kedua
      // tersembunyi di kanan frame terklip implisit.
      ['page-active', 'PageA,Pager'],
      ['page-hidden', ''],
      // Sesudah Next halaman B aktif di pager dan
      // halaman A tersembunyi di kiri frame.
      ['page-next-active', 'PageB,Pager'],
      ['page-prev-hidden', ''],
      ['invalid', false, false],
    ]);
  });

  it('PlayerGui GetGuiObjectsInCircle (slice79)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local PG = game:GetService("Players")
        .LocalPlayer.PlayerGui
      local gui = Instance.new("ScreenGui")
      gui.Parent = PG
      local function place(name, x, y, w, h, z, parent)
        local obj = Instance.new("Frame")
        obj.Name = name
        obj.Position = UDim2.new(0, x, 0, y)
        obj.Size = UDim2.new(0, w, 0, h)
        obj.ZIndex = z
        obj.Parent = parent or gui
        return obj
      end
      place("Back", 0, 0, 100, 100, 1)
      place("Front", 120, 40, 40, 20, 5)
      local inv = place("Inv", 0, 0, 300, 300, 9)
      inv.Visible = false
      local clip = place("Clip", 300, 0, 50, 50, 1)
      clip.ClipsDescendants = true
      place("Clipped", 20, 0, 100, 50, 2, clip)
      local pager = place("Pager", 500, 0, 100, 100, 1)
      Instance.new("UIPageLayout", pager)
      local pageA = place("PageA", 0, 0, 100, 100, 1,
        pager)
      pageA.LayoutOrder = 1
      local pageB = place("PageB", 0, 0, 100, 100, 1,
        pager)
      pageB.LayoutOrder = 2
      place("Diag", 200, 200, 40, 40, 1)
      local function names(x, y, r)
        local out = {}
        for _, obj in PG:GetGuiObjectsInCircle(x, y, r)
          do table.insert(out, obj.Name) end
        return table.concat(out, ",")
      end
      record("touch", names(100, 50, 20))
      record("near-miss", names(100, 50, 19))
      record("zero-inside", names(50, 50, 0))
      record("zero-outside", names(400, 400, 0))
      record("clip-partial", names(345, 25, 10))
      record("clip-full", names(380, 25, 10))
      record("page-hidden", names(650, 50, 20))
      record("page-active", names(590, 50, 20))
      -- Oracle diagonal (P3 Dot PR152): titik
      -- terdekat Diag adalah sudut (200,200);
      -- pusat (197,196) berjarak 3-4-5 tepat.
      record("diag-touch", names(197, 196, 5))
      record("diag-near", names(197, 196, 4.9))
      -- dx=dy=4 masing-masing <= radius 5 tapi
      -- jarak Euclidean sqrt(32) > 5: absen
      -- (mutant Chebyshev/manhattan akan bocor).
      record("diag-axis-miss", names(196, 196, 5))
      local okNeg = pcall(function()
        return PG:GetGuiObjectsInCircle(0, 0, -1) end)
      local okNan = pcall(function()
        return PG:GetGuiObjectsInCircle(0, 0, 0/0) end)
      local okStr = pcall(function()
        return PG:GetGuiObjectsInCircle(0, 0, "5") end)
      record("invalid", okNeg, okNan, okStr)
    `, 'input');
    expect(records).toEqual([
      // Radius tepat menyentuh tepi Front inklusif.
      ['touch', 'Front,Back'],
      ['near-miss', 'Back'],
      ['zero-inside', 'Back'],
      ['zero-outside', ''],
      // Lingkaran memotong region clip: sebagian
      // terlihat ter-query; hanya menyentuh bagian
      // terklip absen walau kotak beririsan.
      ['clip-partial', 'Clipped,Clip'],
      ['clip-full', ''],
      // Halaman tersembunyi absen (clip implisit
      // UIPageLayout); lingkaran memotong pager
      // mengembalikan halaman aktif saja.
      ['page-hidden', ''],
      ['page-active', 'PageA,Pager'],
      ['diag-touch', 'Diag'],
      ['diag-near', ''],
      ['diag-axis-miss', ''],
      ['invalid', false, false, false],
    ]);
  });

  it('StarterGui RegisterSetCore/RegisterGetCore (slice80)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local SG = game:GetService("StarterGui")
      local okBefore = pcall(function()
        SG:SetCore("CustomVolume", 7) end)
      local stored = nil
      SG:RegisterSetCore("CustomVolume", function(v)
        stored = v end)
      SG:RegisterGetCore("CustomVolume", function()
        return stored end)
      SG:SetCore("CustomVolume", 7)
      record("custom", okBefore,
        SG:GetCore("CustomVolume"))
      SG:RegisterSetCore("CustomVolume", function(v)
        stored = v * 10 end)
      SG:SetCore("CustomVolume", 3)
      record("replaced", SG:GetCore("CustomVolume"))
      local seen = nil
      SG:RegisterSetCore("TopbarEnabled", function(v)
        seen = v end)
      SG:SetCore("TopbarEnabled", false)
      record("override", seen,
        SG:GetCore("TopbarEnabled"))
      SG:RegisterSetCore("TopbarEnabled", nil)
      record("override-off",
        SG:GetCore("TopbarEnabled"))
      SG:RegisterSetCore("CustomVolume", function()
        error("boom") end)
      local okErr = pcall(function()
        SG:SetCore("CustomVolume", 1) end)
      record("handler-error", okErr,
        SG:GetCore("CustomVolume"))
      SG:RegisterSetCore("CustomVolume", nil)
      SG:RegisterGetCore("CustomVolume", nil)
      local okAfter = pcall(function()
        SG:SetCore("CustomVolume", 1) end)
      local okGetAfter = pcall(function()
        return SG:GetCore("CustomVolume") end)
      record("unregistered", okAfter, okGetAfter)
      local okName = pcall(function()
        SG:RegisterSetCore("", function() end) end)
      local okCb = pcall(function()
        SG:RegisterGetCore("X", "bukan") end)
      record("invalid", okName, okCb)
      for i = 1, 32 do
        SG:RegisterSetCore("Cap" .. i, function() end)
      end
      local okCap = pcall(function()
        SG:RegisterSetCore("Cap33", function() end)
      end)
      local okReplaceAtCap = pcall(function()
        SG:RegisterSetCore("Cap1", function() end)
      end)
      record("cap", okCap, okReplaceAtCap)
    `, 'input');
    expect(records).toEqual([
      ['custom', false, 7],
      ['replaced', 30],
      ['override', false, true],
      ['override-off', true],
      ['handler-error', false, 30],
      ['unregistered', false, false],
      ['invalid', false, false],
      ['cap', false, true],
    ]);
  });

  it('GuiService IsTenFootInterface false + pin cap Get slot-reuse (slice81, P3 Dot PR153)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("tenfoot", GS:IsTenFootInterface())
      local SG = game:GetService("StarterGui")
      for i = 1, 32 do
        SG:RegisterGetCore("GetCap" .. i,
          function() return i end)
      end
      local okCap = pcall(function()
        SG:RegisterGetCore("GetCap33",
          function() return 33 end) end)
      local okReplaceAtCap = pcall(function()
        SG:RegisterGetCore("GetCap1",
          function() return 100 end) end)
      record("get-cap", okCap, okReplaceAtCap,
        SG:GetCore("GetCap1"))
      SG:RegisterGetCore("GetCap2", nil)
      local okReuse = pcall(function()
        SG:RegisterGetCore("GetCap33",
          function() return 33 end) end)
      local okFullAgain = pcall(function()
        SG:RegisterGetCore("GetCap34",
          function() return 34 end) end)
      record("get-reuse", okReuse,
        SG:GetCore("GetCap33"), okFullAgain)
    `, 'input');
    await ctx.server.run(`
      local GS = game:GetService("GuiService")
      record("tenfoot-server", GS:IsTenFootInterface())
    `, 'input');
    expect(records).toEqual([
      ['tenfoot', false],
      ['get-cap', false, true, 100],
      ['get-reuse', true, 33, false],
      ['tenfoot-server', false],
    ]);
  });

  it('GuiService TopbarInset Rect nol read-only (slice82)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local inset = GS.TopbarInset
      local topLeft, bottomRight = GS:GetGuiInset()
      record("topbar-inset", inset.Min.X, inset.Min.Y,
        inset.Max.X, inset.Max.Y, inset.Width, inset.Height,
        topLeft.X, topLeft.Y, bottomRight.X, bottomRight.Y)
      local fired = 0
      GS:GetPropertyChangedSignal("TopbarInset"):Connect(
        function() fired += 1 end)
      local okWrite = pcall(function()
        GS.TopbarInset = Rect.new(0, 0, 100, 36) end)
      local okWriteZero = pcall(function()
        GS.TopbarInset = Rect.new(0, 0, 0, 0) end)
      local after = GS.TopbarInset
      record("topbar-readonly", okWrite, okWriteZero, fired,
        after.Max.X, after.Max.Y)
    `, 'input');
    await ctx.server.run(`
      local GS = game:GetService("GuiService")
      local inset = GS.TopbarInset
      record("topbar-server", inset.Min.X, inset.Min.Y,
        inset.Max.X, inset.Max.Y)
    `, 'input');
    expect(records).toEqual([
      ['topbar-inset', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      ['topbar-readonly', false, false, 0, 0, 0],
      ['topbar-server', 0, 0, 0, 0],
    ]);
  });

  it('GuiService MenuIsOpen false + authored nonzero dibuang (slice83, P3 Dot PR155)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, [
      ...root,
      {
        id: 'game/guiservice', className: 'GuiService',
        name: 'GuiService', parentId: 'game',
        properties: {
          TopbarInset: {
            $type: 'Rect',
            value: { min: [0, 0], max: [100, 36] },
          },
          MenuIsOpen: true,
        },
      },
    ]);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      local inset = GS.TopbarInset
      record("authored-discarded", inset.Min.X, inset.Min.Y,
        inset.Max.X, inset.Max.Y, GS.MenuIsOpen)
      local fired = 0
      GS:GetPropertyChangedSignal("MenuIsOpen"):Connect(
        function() fired += 1 end)
      local okWrite = pcall(function()
        GS.MenuIsOpen = true end)
      local okWriteFalse = pcall(function()
        GS.MenuIsOpen = false end)
      record("menu-readonly", okWrite, okWriteFalse, fired,
        GS.MenuIsOpen)
    `, 'input');
    await ctx.server.run(`
      local GS = game:GetService("GuiService")
      local inset = GS.TopbarInset
      record("menu-server", inset.Max.X, inset.Max.Y,
        GS.MenuIsOpen)
    `, 'input');
    expect(records).toEqual([
      ['authored-discarded', 0, 0, 0, 0, false],
      ['menu-readonly', false, false, 0, false],
      ['menu-server', 0, 0, false],
    ]);
  });

  it('GuiService ReduceMotionEnabled false read-only (slice84)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, [
      ...root,
      {
        id: 'game/guiservice', className: 'GuiService',
        name: 'GuiService', parentId: 'game',
        properties: { ReduceMotionEnabled: true },
      },
    ]);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("reduce-authored-discarded",
        GS.ReduceMotionEnabled)
      local fired = 0
      GS:GetPropertyChangedSignal("ReduceMotionEnabled")
        :Connect(function() fired += 1 end)
      local okWrite = pcall(function()
        GS.ReduceMotionEnabled = true end)
      local okWriteFalse = pcall(function()
        GS.ReduceMotionEnabled = false end)
      record("reduce-readonly", okWrite, okWriteFalse,
        fired, GS.ReduceMotionEnabled)
    `, 'input');
    await ctx.server.run(`
      local GS = game:GetService("GuiService")
      record("reduce-server", GS.ReduceMotionEnabled)
    `, 'input');
    expect(records).toEqual([
      ['reduce-authored-discarded', false],
      ['reduce-readonly', false, false, 0, false],
      ['reduce-server', false],
    ]);
  });

  it('GuiService PreferredTextSize Medium read-only (slice85)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, [
      ...root,
      {
        id: 'game/guiservice', className: 'GuiService',
        name: 'GuiService', parentId: 'game',
        properties: {
          PreferredTextSize: {
            $type: 'Enum',
            value: { enum: 'PreferredTextSize', name: 'Largest' },
          },
        },
      },
    ]);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("textsize-authored-discarded",
        tostring(GS.PreferredTextSize),
        GS.PreferredTextSize.Value,
        Enum.PreferredTextSize.Largest.Value)
      local fired = 0
      GS:GetPropertyChangedSignal("PreferredTextSize")
        :Connect(function() fired += 1 end)
      local okWrite = pcall(function()
        GS.PreferredTextSize =
          Enum.PreferredTextSize.Large end)
      local okWriteMedium = pcall(function()
        GS.PreferredTextSize =
          Enum.PreferredTextSize.Medium end)
      record("textsize-readonly", okWrite, okWriteMedium,
        fired, tostring(GS.PreferredTextSize))
    `, 'input');
    await ctx.server.run(`
      local GS = game:GetService("GuiService")
      record("textsize-server",
        tostring(GS.PreferredTextSize))
    `, 'input');
    expect(records).toEqual([
      ['textsize-authored-discarded',
        'Enum.PreferredTextSize.Medium', 1, 4],
      ['textsize-readonly', false, false, 0,
        'Enum.PreferredTextSize.Medium'],
      ['textsize-server', 'Enum.PreferredTextSize.Medium'],
    ]);
  });

  it('GuiService PreferredTransparency 1 read-only (slice86)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, [
      ...root,
      {
        id: 'game/guiservice', className: 'GuiService',
        name: 'GuiService', parentId: 'game',
        properties: { PreferredTransparency: 0 },
      },
    ]);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("transparency-authored-discarded",
        GS.PreferredTransparency)
      local fired = 0
      GS:GetPropertyChangedSignal("PreferredTransparency")
        :Connect(function() fired += 1 end)
      local okWrite = pcall(function()
        GS.PreferredTransparency = 0 end)
      local okWriteOne = pcall(function()
        GS.PreferredTransparency = 1 end)
      record("transparency-readonly", okWrite, okWriteOne,
        fired, GS.PreferredTransparency)
    `, 'input');
    await ctx.server.run(`
      local GS = game:GetService("GuiService")
      record("transparency-server",
        GS.PreferredTransparency)
    `, 'input');
    expect(records).toEqual([
      ['transparency-authored-discarded', 1],
      ['transparency-readonly', false, false, 0, 1],
      ['transparency-server', 1],
    ]);
  });

  it('GuiService ReducedMotionEnabled resmi + alias legacy (slice87)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records, [
      ...root,
      {
        id: 'game/guiservice', className: 'GuiService',
        name: 'GuiService', parentId: 'game',
        properties: {
          ReducedMotionEnabled: true,
          ReduceMotionEnabled: true,
        },
      },
    ]);
    await ctx.client.run(`
      local GS = game:GetService("GuiService")
      record("reduced-authored-discarded",
        GS.ReducedMotionEnabled, GS.ReduceMotionEnabled)
      local fired, firedLegacy = 0, 0
      GS:GetPropertyChangedSignal("ReducedMotionEnabled")
        :Connect(function() fired += 1 end)
      GS:GetPropertyChangedSignal("ReduceMotionEnabled")
        :Connect(function() firedLegacy += 1 end)
      local okWrite = pcall(function()
        GS.ReducedMotionEnabled = true end)
      local okWriteFalse = pcall(function()
        GS.ReducedMotionEnabled = false end)
      local okLegacy = pcall(function()
        GS.ReduceMotionEnabled = true end)
      record("reduced-readonly", okWrite, okWriteFalse,
        okLegacy, fired, firedLegacy,
        GS.ReducedMotionEnabled, GS.ReduceMotionEnabled)
    `, 'input');
    await ctx.server.run(`
      local GS = game:GetService("GuiService")
      record("reduced-server", GS.ReducedMotionEnabled,
        GS.ReduceMotionEnabled)
    `, 'input');
    expect(records).toEqual([
      ['reduced-authored-discarded', false, false],
      ['reduced-readonly', false, false, false, 0, 0,
        false, false],
      ['reduced-server', false, false],
    ]);
  });

  it('modal RMB wiring: snapshot berubah tahan, lepas/blur unlock (Dot PR139 R1)', () => {
    // Regresi host wiring persis skenario Dot: modal
    // terlihat + LockCenter, RMB ditahan sampai lock
    // diperoleh, snapshot berubah (MouseIconEnabled)
    // selagi RMB masih ditahan tidak boleh melepas
    // lock; lepas RMB melepasnya tanpa snapshot baru.
    const listeners = new Map<string,
      Array<(event: unknown) => void>>();
    const view = {
      addEventListener: (
        type: string, fn: (event: unknown) => void,
      ) => {
        listeners.set(type,
          [...(listeners.get(type) ?? []), fn]);
      },
    } as unknown as HTMLElement;
    const dispatch = (type: string, event: object) => {
      for (const fn of listeners.get(type) ?? []) fn(event);
    };
    let locked = false;
    let exits = 0;
    let cursor = '';
    const host = {
      setCursor: (c: string) => { cursor = c; },
      isPointerLocked: () => locked,
      exitPointerLock: () => { exits += 1; locked = false; },
    };
    const modalLock = {
      mouseBehavior: 'LockCenter', mouseIcon: '',
      mouseIconEnabled: true,
      overrideMouseIconBehavior: 'None',
      modalEnabled: true,
    };
    let cached = modalLock;
    const wiring = createGuiPointerWiring({
      dispatchAllowed: true,
      fireGuiPointer: () => {},
      fireUserInput: async () => (
        { sunk: false, gameProcessed: false }),
      onRightMouseChange: () => {
        reconcileCursorLock(
          cached, wiring.pointerTracker, host);
      },
    });
    wiring.attachHostPointer(view);
    const rmb = {
      pointerId: 1, pointerType: 'mouse', button: 2,
      buttons: 2, clientX: 10, clientY: 10,
    };
    dispatch('pointerdown', rmb);
    expect(wiring.pointerTracker.rightMouseDown).toBe(true);
    // Gesture lock sah selagi modal + RMB ditahan.
    expect(cursorDecision(
      cached, wiring.pointerTracker.rightMouseDown,
    ).pointerLock).toBe(true);
    locked = true;
    // Snapshot berubah selagi RMB ditahan: lock tahan.
    cached = { ...modalLock, mouseIconEnabled: false };
    expect(reconcileCursorLock(
      cached, wiring.pointerTracker, host,
    ).pointerLock).toBe(true);
    expect(locked).toBe(true);
    expect(exits).toBe(0);
    // Lepas RMB: rekonsiliasi transisi melepas lock.
    dispatch('pointerup', { ...rmb, buttons: 0 });
    expect(wiring.pointerTracker.rightMouseDown).toBe(false);
    expect(locked).toBe(false);
    expect(exits).toBe(1);
    expect(cursor).toBe('none');
    // RMB milik GUI (external) juga menahan, up GUI
    // melepas lewat transisi yang sama.
    cached = modalLock;
    wiring.onGuiPointer(
      'btn', 'down', 'MouseButton2', 10, 10, 1);
    expect(wiring.pointerTracker.rightMouseDown).toBe(true);
    locked = true;
    reconcileCursorLock(cached, wiring.pointerTracker, host);
    expect(exits).toBe(1);
    wiring.onGuiPointer(
      'btn', 'up', 'MouseButton2', 10, 10, 1);
    expect(wiring.pointerTracker.rightMouseDown).toBe(false);
    expect(locked).toBe(false);
    expect(exits).toBe(2);
    expect(cursor).toBe('default');
    // Blur/konsol: cancelAll membersihkan RMB lalu
    // rekonsiliasi snapshot terakhir melepas lock.
    dispatch('pointerdown', rmb);
    locked = true;
    wiring.pointerTracker.cancelAll();
    expect(wiring.pointerTracker.rightMouseDown).toBe(false);
    reconcileCursorLock(cached, wiring.pointerTracker, host);
    expect(locked).toBe(false);
    expect(exits).toBe(3);
  });

  it('modal grant terlambat sesudah RMB lepas: exit sekali (Dot PR139 R2)', () => {
    // Regresi akuisisi async persis skenario Dot:
    // request saat RMB ditahan + modal, RMB lepas
    // sebelum grant browser tiba (release tidak
    // melihat lock), grant terlambat harus dilepas
    // tepat sekali oleh pointerlockchange dengan
    // snapshot + tracker terkini; hanya lock milik
    // aplikasi (view), lock asing tidak disentuh.
    const viewListeners = new Map<string,
      Array<(event: unknown) => void>>();
    const view = {
      addEventListener: (
        type: string, fn: (event: unknown) => void,
      ) => {
        viewListeners.set(type,
          [...(viewListeners.get(type) ?? []), fn]);
      },
    } as unknown as HTMLElement;
    const dispatchView = (type: string, event: object) => {
      for (const fn of viewListeners.get(type) ?? []) {
        fn(event);
      }
    };
    const docListeners: Array<() => void> = [];
    const doc = {
      addEventListener: (
        _type: 'pointerlockchange', fn: () => void,
      ) => { docListeners.push(fn); },
    };
    const fireLockChange = () => {
      for (const fn of docListeners) fn();
    };
    // Elemen pemilik lock: 'view' = aplikasi.
    let lockOwner: string | null = null;
    let exits = 0;
    const host = {
      setCursor: () => {},
      isPointerLocked: () => lockOwner === 'view',
      exitPointerLock: () => {
        exits += 1; lockOwner = null;
      },
    };
    const modalLock = {
      mouseBehavior: 'LockCenter', mouseIcon: '',
      mouseIconEnabled: true,
      overrideMouseIconBehavior: 'None',
      modalEnabled: true,
    };
    let cached = modalLock;
    const wiring = createGuiPointerWiring({
      dispatchAllowed: true,
      fireGuiPointer: () => {},
      fireUserInput: async () => (
        { sunk: false, gameProcessed: false }),
      onRightMouseChange: () => {
        reconcileCursorLock(
          cached, wiring.pointerTracker, host);
      },
    });
    wiring.attachHostPointer(view);
    attachPointerLockReconcile(
      doc, () => cached, wiring.pointerTracker, host);
    const rmb = {
      pointerId: 1, pointerType: 'mouse', button: 2,
      buttons: 2, clientX: 10, clientY: 10,
    };
    // RMB cepat: down (request sah) lalu lepas sebelum
    // grant tiba; release tidak exit apa pun.
    dispatchView('pointerdown', rmb);
    expect(cursorDecision(
      cached, wiring.pointerTracker.rightMouseDown,
    ).pointerLock).toBe(true);
    dispatchView('pointerup', { ...rmb, buttons: 0 });
    expect(wiring.pointerTracker.rightMouseDown)
      .toBe(false);
    expect(exits).toBe(0);
    // Grant terlambat tiba: exit tepat sekali.
    lockOwner = 'view';
    fireLockChange();
    expect(lockOwner).toBeNull();
    expect(exits).toBe(1);
    // pointerlockchange dari exit itu sendiri: diam.
    fireLockChange();
    expect(exits).toBe(1);
    // Grant selagi RMB masih ditahan: dipertahankan.
    dispatchView('pointerdown', rmb);
    lockOwner = 'view';
    fireLockChange();
    expect(lockOwner).toBe('view');
    expect(exits).toBe(1);
    dispatchView('pointerup', { ...rmb, buttons: 0 });
    expect(lockOwner).toBeNull();
    expect(exits).toBe(2);
    // Snapshot terkini menang atas basi: modal hilang
    // sebelum grant tiba, LockCenter tanpa RMB sah.
    dispatchView('pointerdown', rmb);
    dispatchView('pointerup', { ...rmb, buttons: 0 });
    cached = { ...modalLock, modalEnabled: false };
    lockOwner = 'view';
    fireLockChange();
    expect(lockOwner).toBe('view');
    expect(exits).toBe(2);
    lockOwner = null;
    // Lock asing bukan milik aplikasi: tidak dilepas
    // walau snapshot modal + RMB lepas.
    cached = modalLock;
    lockOwner = 'other';
    fireLockChange();
    expect(lockOwner).toBe('other');
    expect(exits).toBe(2);
  });

  it('fixture bundle: script bind + snapshot + dispatch E sink', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(
      records,
      fixture.instances as unknown as BundleInstance[],
      fixture.scripts as unknown as BundleScript[],
    );
    await ctx.runBundleScripts();
    await ctx.step(0.1);
    const input = await ctx.client.inputSnapshot();
    expect(input.actions.map((a) => a.name)).toEqual([
      'InteractHigh', 'QuestQ', 'RightClick', 'JumpTouch',
      'CaptureToggle', 'InteractLow',
    ]);
    expect(input.actions.find((a) => a.name === 'JumpTouch')
      ?.title).toBe('Lompat');
    expect(await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'E', type: 'Keyboard',
    })).toEqual({ sunk: true, gameProcessed: true });
    const snapshot = await ctx.client.guiSnapshot();
    const texts: string[] = [];
    const walk = (nodes: typeof snapshot.screen) => {
      for (const node of nodes) {
        if (typeof node.props.Text === 'string') {
          texts.push(node.props.Text);
        }
        walk(node.children);
      }
    };
    walk(snapshot.screen);
    expect(texts).toContain('status: E-high:Begin:1');
    expect(texts.some((t) => t.includes('E-low'))).toBe(false);
    expect(ctx.scriptErrors()).toEqual([]);
  });

  it('benchmark dispatch 200 aksi + host tracker (shared-machine)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      for i = 1, 200 do
        CAS:BindActionAtPriority("Bench" .. i, function()
          return Enum.ContextActionResult.Pass
        end, false, i, Enum.KeyCode.E)
      end
    `, 'input');
    const samples: number[] = [];
    for (let round = 0; round < 5; round++) {
      const start = performance.now();
      for (let i = 0; i < 20; i++) {
        await ctx.client.fireUserInput({
          phase: 'InputBegan', key: 'E', type: 'Keyboard',
        });
        await ctx.client.fireUserInput({
          phase: 'InputEnded', key: 'E', type: 'Keyboard',
        });
      }
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const median = samples[2]!;
    // 20 pasang Begin/End x 200 aksi = 8000 panggilan aksi.
    console.log(
      `benchmark input dispatch median ${median.toFixed(1)}ms `
      + '(20 pasang x 200 aksi, shared-machine)');
    expect(median).toBeLessThan(5000);
    const tracker = new PointerTracker();
    const hostStart = performance.now();
    for (let i = 0; i < 10000; i++) {
      tracker.move({
        pointerId: 1, pointerType: 'mouse', x: i, y: i,
      });
    }
    expect(performance.now() - hostStart).toBeLessThan(1000);
  });

  it('terminal Sink sampai semua penerima Begin + agregat 2 pad', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      CAS:BindActionAtPriority("Top", function(_, state)
        record("top", state.Name)
        if state == Enum.UserInputState.End then
          return Enum.ContextActionResult.Sink
        end
        return Enum.ContextActionResult.Pass
      end, false, 3000, Enum.KeyCode.E)
      CAS:BindActionAtPriority("Low", function(_, state)
        record("low", state.Name)
        return Enum.ContextActionResult.Pass
      end, false, 1000, Enum.KeyCode.E)
      record("ready", UIS:IsKeyDown(Enum.KeyCode.ButtonA))
    `, 'input');
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'E', type: 'Keyboard',
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'E', type: 'Keyboard',
      processed: true,
    });
    await ctx.client.setGamepadConnected('Gamepad1', true);
    await ctx.client.setGamepadConnected('Gamepad2', true);
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad1', z: 1,
    });
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad2', z: 1,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'ButtonA', type: 'Gamepad1',
    });
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      record("still-down", UIS:IsKeyDown(Enum.KeyCode.ButtonA),
        UIS:IsGamepadButtonDown(Enum.UserInputType.Gamepad2,
          Enum.KeyCode.ButtonA))
    `, 'input');
    expect(records).toEqual([
      ['ready', false],
      ['top', 'Begin'], ['low', 'Begin'],
      ['top', 'End'], ['low', 'End'],
      ['still-down', true, true],
    ]);
  });

  it('identitas binding: self-rebind Begin/Cancel/End, pengganti tanpa terminal (Dot PR85)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local function pass() return Enum.ContextActionResult.Pass end
      -- Self-rebind di dalam Begin: lama Cancel, baru diam
      -- sampai press berikutnya.
      CAS:BindAction("Self", function(_, state)
        record("self-old", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:BindAction("Self", function(_, s2)
            record("self-new", s2.Name)
            return pass()
          end, false, Enum.KeyCode.E)
        end
        return pass()
      end, false, Enum.KeyCode.E)
      -- Rebind di dalam Cancel (unbind saat ditahan):
      -- pengganti tidak menerima End press lama.
      CAS:BindAction("CancelSwap", function(_, state)
        record("cancel-old", state.Name)
        if state == Enum.UserInputState.Cancel then
          CAS:BindAction("CancelSwap", function(_, s2)
            record("cancel-new", s2.Name)
            return pass()
          end, false, Enum.KeyCode.F)
        end
        return pass()
      end, false, Enum.KeyCode.F)
      -- Rebind di dalam End: pengganti tanpa terminal ekstra.
      CAS:BindAction("EndSwap", function(_, state)
        record("end-old", state.Name)
        if state == Enum.UserInputState.End then
          CAS:BindAction("EndSwap", function(_, s2)
            record("end-new", s2.Name)
            return pass()
          end, false, Enum.KeyCode.G)
        end
        return pass()
      end, false, Enum.KeyCode.G)
      -- Handler prioritas tinggi me-rebind penerima bawah
      -- sebelum Begin-nya: instans bawah lama dan
      -- penggantinya sama-sama tidak menerima press ini.
      local reboundLow = false
      CAS:BindActionAtPriority("High", function(_, state)
        record("high", state.Name)
        if state == Enum.UserInputState.Begin
          and not reboundLow then
          reboundLow = true
          CAS:BindActionAtPriority("Low", function(_, s2)
            record("low-new", s2.Name)
            return pass()
          end, false, 1000, Enum.KeyCode.H)
        end
        return pass()
      end, false, 3000, Enum.KeyCode.H)
      CAS:BindActionAtPriority("Low", function(_, state)
        record("low-old", state.Name)
        return pass()
      end, false, 1000, Enum.KeyCode.H)
      -- Handler kedua meng-unbind penerima pertama yang
      -- sudah Begin: pertama Cancel, End hanya ke kedua.
      local unboundTop = false
      CAS:BindActionAtPriority("Top", function(_, state)
        record("top", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.I)
      CAS:BindActionAtPriority("Second", function(_, state)
        record("second", state.Name)
        if state == Enum.UserInputState.Begin
          and not unboundTop then
          unboundTop = true
          CAS:UnbindAction("Top")
        end
        return pass()
      end, false, 2000, Enum.KeyCode.I)
    `, 'input');
    const press = async (key: string) => {
      await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type: 'Keyboard',
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type: 'Keyboard',
      });
    };
    await press('E');
    await press('E');
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'F', type: 'Keyboard',
    });
    await ctx.client.run(
      'game:GetService("ContextActionService")'
      + ':UnbindAction("CancelSwap")', 'input');
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'F', type: 'Keyboard',
    });
    await press('F');
    await press('G');
    await press('G');
    await press('H');
    await press('H');
    await press('I');
    expect(records).toEqual([
      ['self-old', 'Begin'], ['self-old', 'Cancel'],
      ['self-new', 'Begin'], ['self-new', 'End'],
      ['cancel-old', 'Begin'], ['cancel-old', 'Cancel'],
      ['cancel-new', 'Begin'], ['cancel-new', 'End'],
      ['end-old', 'Begin'], ['end-old', 'End'],
      ['end-new', 'Begin'], ['end-new', 'End'],
      ['high', 'Begin'], ['high', 'End'],
      ['high', 'Begin'], ['low-new', 'Begin'],
      ['high', 'End'], ['low-new', 'End'],
      ['top', 'Begin'], ['second', 'Begin'],
      ['top', 'Cancel'], ['second', 'End'],
    ]);
    expect(ctx.client.scriptErrors()).toEqual([]);
  });

  it('tombol CAS self-rebind di Begin: lama Cancel, pengganti tanpa terminal (Dot PR85)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      UIS.InputBegan:Connect(function(_, processed)
        record("uis-began", processed)
      end)
      UIS.InputEnded:Connect(function(input, processed)
        record("uis-ended", input.UserInputState.Name, processed)
      end)
      CAS:BindAction("Jump", function(_, state)
        record("jump-old", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:BindAction("Jump", function(_, s2)
            record("jump-new", s2.Name)
            return Enum.ContextActionResult.Pass
          end, true, Enum.KeyCode.Space)
        end
        return Enum.ContextActionResult.Pass
      end, true, Enum.KeyCode.Space)
    `, 'input');
    const findButton = async () => {
      const snapshot = await ctx.client.guiSnapshot();
      const walk = (
        nodes: typeof snapshot.screen,
      ): typeof snapshot.screen[number] | undefined => {
        for (const node of nodes) {
          if (node.name === 'Jump'
            && node.className === 'ImageButton') return node;
          const inner = walk(node.children);
          if (inner) return inner;
        }
        return undefined;
      };
      return walk(snapshot.screen)!;
    };
    const oldButton = await findButton();
    await ctx.client.fireGuiPointer(
      oldButton.id, 'down', 'Touch', 50, 500);
    await ctx.client.fireGuiPointer(
      oldButton.id, 'up', 'Touch', 50, 500);
    const newButton = await findButton();
    expect(newButton.id).not.toBe(oldButton.id);
    await ctx.client.fireGuiPointer(
      newButton.id, 'down', 'Touch', 50, 500);
    await ctx.client.fireGuiPointer(
      newButton.id, 'up', 'Touch', 50, 500);
    expect(records).toEqual([
      ['jump-old', 'Begin'], ['jump-old', 'Cancel'],
      ['uis-began', true], ['uis-ended', 'Cancel', true],
      ['jump-new', 'Begin'], ['uis-began', true],
      ['jump-new', 'End'], ['uis-ended', 'End', true],
    ]);
  });

  it('Cancel bersarang: unbind A meng-unbind B yang ditahan (Dot PR85 loop2)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      UIS.InputEnded:Connect(function(input, processed)
        record("uis-ended", input.UserInputState.Name, processed)
      end)
      CAS:BindAction("Bee", function(_, state)
        record("bee", state.Name)
        return Enum.ContextActionResult.Pass
      end, true, Enum.KeyCode.B)
      CAS:BindAction("Aye", function(_, state)
        record("aye", state.Name)
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("Bee")
        end
        return Enum.ContextActionResult.Pass
      end, true, Enum.KeyCode.A)
    `, 'input');
    const findButton = async (name: string) => {
      const snapshot = await ctx.client.guiSnapshot();
      const walk = (
        nodes: typeof snapshot.screen,
      ): typeof snapshot.screen[number] | undefined => {
        for (const node of nodes) {
          if (node.name === name
            && node.className === 'ImageButton') return node;
          const inner = walk(node.children);
          if (inner) return inner;
        }
        return undefined;
      };
      return walk(snapshot.screen);
    };
    const bee = (await findButton('Bee'))!;
    const aye = (await findButton('Aye'))!;
    // Tahan B dulu, lalu A: held = [B, A]. Unbind A; handler
    // Cancel A meng-unbind B (baris held belum dikunjungi
    // loop luar) — tidak boleh deref nil / skip cleanup.
    await ctx.client.fireGuiPointer(bee.id, 'down', 'Touch', 40, 500, 1);
    await ctx.client.fireGuiPointer(aye.id, 'down', 'Touch', 120, 500, 2);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:UnbindAction("Aye")
      record("after", CAS:GetBoundActionInfo("Aye"),
        CAS:GetBoundActionInfo("Bee"), CAS:GetButton("Aye"),
        CAS:GetButton("Bee"), CAS:UnbindAction("Aye"),
        CAS:UnbindAction("Bee"))
    `, 'input');
    expect(await findButton('Aye')).toBeUndefined();
    expect(await findButton('Bee')).toBeUndefined();
    // Release fisik sesudahnya = no-op, tanpa terminal kedua.
    await ctx.client.fireGuiPointer(aye.id, 'up', 'Touch', 120, 500, 2);
    await ctx.client.fireGuiPointer(bee.id, 'up', 'Touch', 40, 500, 1);
    expect(records).toEqual([
      ['bee', 'Begin'], ['aye', 'Begin'],
      ['aye', 'Cancel'], ['bee', 'Cancel'],
      ['uis-ended', 'Cancel', true],
      ['uis-ended', 'Cancel', true],
      ['after', null, null, null, null, false, false],
    ]);
    expect(ctx.client.scriptErrors()).toEqual([]);
    const input = await ctx.client.inputSnapshot();
    expect(input.actions).toEqual([]);
    expect(input.held).toEqual([]);
  });

  it('rebind di Cancel bertahan + UnbindAll snapshot instans (Dot PR85 loop2)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local function pass() return Enum.ContextActionResult.Pass end
      CAS:BindAction("Second", function(_, state)
        record("second", state.Name)
        return pass()
      end, true, Enum.KeyCode.S)
      CAS:BindAction("First", function(_, state)
        record("first-old", state.Name)
        if state == Enum.UserInputState.Cancel then
          CAS:BindAction("First", function(_, s2)
            record("first-new", s2.Name)
            return pass()
          end, true, Enum.KeyCode.F)
          CAS:UnbindAction("Second")
        end
        return pass()
      end, true, Enum.KeyCode.F)
      -- UnbindAll: Cancel Aaa me-rebind Zzz (belum dikunjungi
      -- urutan nama); instans Zzz baru harus bertahan, Zzz
      -- lama tepat satu Cancel dari rebind itu.
      CAS:BindAction("Aaa", function(_, state)
        record("aaa", state.Name)
        if state == Enum.UserInputState.Cancel then
          CAS:BindAction("Zzz", function(_, s2)
            record("zzz-new", s2.Name)
            return pass()
          end, false, Enum.KeyCode.Z)
        end
        return pass()
      end, false, Enum.KeyCode.E)
      CAS:BindAction("Zzz", function(_, state)
        record("zzz-old", state.Name)
        return pass()
      end, false, Enum.KeyCode.Z)
    `, 'input');
    const findButton = async (name: string) => {
      const snapshot = await ctx.client.guiSnapshot();
      const walk = (
        nodes: typeof snapshot.screen,
      ): typeof snapshot.screen[number] | undefined => {
        for (const node of nodes) {
          if (node.name === name
            && node.className === 'ImageButton') return node;
          const inner = walk(node.children);
          if (inner) return inner;
        }
        return undefined;
      };
      return walk(snapshot.screen);
    };
    const second = (await findButton('Second'))!;
    const firstOld = (await findButton('First'))!;
    await ctx.client.fireGuiPointer(
      second.id, 'down', 'Touch', 40, 500, 1);
    await ctx.client.fireGuiPointer(
      firstOld.id, 'down', 'Touch', 120, 500, 2);
    await ctx.client.run(
      'game:GetService("ContextActionService"):UnbindAction("First")',
      'input');
    const firstNew = (await findButton('First'))!;
    expect(firstNew.id).not.toBe(firstOld.id);
    expect(await findButton('Second')).toBeUndefined();
    await ctx.client.fireGuiPointer(
      firstNew.id, 'down', 'Touch', 120, 500, 2);
    await ctx.client.fireGuiPointer(
      firstNew.id, 'up', 'Touch', 120, 500, 2);
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'E', type: 'Keyboard',
    });
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'Z', type: 'Keyboard',
    });
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      CAS:UnbindAllActions()
      record("zzz-bound", CAS:GetBoundActionInfo("Zzz") ~= nil,
        CAS:GetBoundActionInfo("Aaa"))
    `, 'input');
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'E', type: 'Keyboard',
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'Z', type: 'Keyboard',
    });
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'Z', type: 'Keyboard',
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'Z', type: 'Keyboard',
    });
    expect(records).toEqual([
      ['second', 'Begin'], ['first-old', 'Begin'],
      ['first-old', 'Cancel'], ['second', 'Cancel'],
      ['first-new', 'Begin'], ['first-new', 'End'],
      ['aaa', 'Begin'], ['zzz-old', 'Begin'],
      ['aaa', 'Cancel'], ['zzz-old', 'Cancel'],
      ['zzz-bound', true, null],
      ['zzz-new', 'Begin'], ['zzz-new', 'End'],
    ]);
    expect(ctx.client.scriptErrors()).toEqual([]);
  });

  it('rekonsiliasi cleanup Begin sampai stabil: Cancel meng-unbind penerima lain (Dot PR85 loop3)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local function pass() return Enum.ContextActionResult.Pass end
      -- Skenario persis Dot loop3 P2-1: Aye prioritas tinggi
      -- Begin Pass, Bee Begin meng-unbind diri; cleanup
      -- memeriksa Aye dulu lalu Cancel Bee, dan Cancel Bee
      -- meng-unbind Aye yang belum masuk held registry.
      -- Aye wajib Cancel tepat sekali, bukan End yatim.
      local eArmed = true
      CAS:BindActionAtPriority("Aye", function(_, state)
        record("aye", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.E)
      CAS:BindActionAtPriority("Bee", function(_, state)
        record("bee", state.Name)
        if state == Enum.UserInputState.Begin and eArmed then
          eArmed = false
          CAS:UnbindAction("Bee")
        end
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("Aye")
        end
        return pass()
      end, false, 2000, Enum.KeyCode.E)
      -- Rantai tiga penerima: Cancel C meng-unbind B,
      -- Cancel B meng-unbind A.
      CAS:BindActionAtPriority("A3", function(_, state)
        record("a3", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.F)
      CAS:BindActionAtPriority("B3", function(_, state)
        record("b3", state.Name)
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("A3")
        end
        return pass()
      end, false, 2000, Enum.KeyCode.F)
      CAS:BindActionAtPriority("C3", function(_, state)
        record("c3", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("C3")
        end
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("B3")
        end
        return pass()
      end, false, 1000, Enum.KeyCode.F)
      -- Penerima Sink cleanup: Bg Sink + unbind diri,
      -- Cancel-nya unbind diri lagi (no-op), me-rebind nama
      -- sama (pengganti tidak ikut press lama), lalu
      -- meng-unbind Ag yang sudah Begin.
      CAS:BindActionAtPriority("Ag", function(_, state)
        record("ag", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.G)
      local gArmed = true
      CAS:BindActionAtPriority("Bg", function(_, state)
        record("bg", state.Name)
        if state == Enum.UserInputState.Begin and gArmed then
          gArmed = false
          CAS:UnbindAction("Bg")
          return Enum.ContextActionResult.Sink
        end
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("Bg")
          CAS:BindAction("Bg", function(_, s2)
            record("bg-new", s2.Name)
            return pass()
          end, false, Enum.KeyCode.G)
          CAS:UnbindAction("Ag")
        end
        return pass()
      end, false, 2000, Enum.KeyCode.G)
      -- Cancel cleanup meng-unbind penerima yang belum
      -- Begin: penerima itu tidak Begin/Cancel/End.
      CAS:BindActionAtPriority("Ah", function(_, state)
        record("ah", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.H)
      CAS:BindActionAtPriority("Bh", function(_, state)
        record("bh", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("Bh")
        end
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("Ch")
        end
        return pass()
      end, false, 2000, Enum.KeyCode.H)
      CAS:BindActionAtPriority("Ch", function(_, state)
        record("ch", state.Name)
        return pass()
      end, false, 1000, Enum.KeyCode.H)
      -- Cancel cleanup me-rebind penerima yang belum Begin:
      -- instans lama dan penggantinya sama-sama diam pada
      -- press ini; pengganti jalan press berikutnya.
      CAS:BindActionAtPriority("Ai", function(_, state)
        record("ai", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.I)
      CAS:BindActionAtPriority("Bi", function(_, state)
        record("bi", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("Bi")
        end
        if state == Enum.UserInputState.Cancel then
          CAS:BindAction("Ci", function(_, s2)
            record("ci-new", s2.Name)
            return pass()
          end, false, Enum.KeyCode.I)
        end
        return pass()
      end, false, 2000, Enum.KeyCode.I)
      CAS:BindActionAtPriority("Ci", function(_, state)
        record("ci-old", state.Name)
        return pass()
      end, false, 1000, Enum.KeyCode.I)
      -- Ekuivalen fase End: End penerima pertama
      -- meng-unbind penerima kedua = Cancel, bukan End.
      CAS:BindActionAtPriority("Aj", function(_, state)
        record("aj", state.Name)
        if state == Enum.UserInputState.End then
          CAS:UnbindAction("Bj")
        end
        return pass()
      end, false, 3000, Enum.KeyCode.J)
      CAS:BindActionAtPriority("Bj", function(_, state)
        record("bj", state.Name)
        return pass()
      end, false, 2000, Enum.KeyCode.J)
      -- Ekuivalen fase Change: Change penerima pertama
      -- meng-unbind penerima kedua sebelum Change-nya.
      CAS:BindActionAtPriority("Am", function(_, state)
        record("am", state.Name)
        if state == Enum.UserInputState.Change then
          CAS:UnbindAction("Bm")
        end
        return pass()
      end, false, 3000, Enum.UserInputType.MouseButton1)
      CAS:BindActionAtPriority("Bm", function(_, state)
        record("bm", state.Name)
        return pass()
      end, false, 2000, Enum.UserInputType.MouseButton1)
      -- Cancel cleanup meng-bind nama baru yang cocok:
      -- snapshot dispatch sudah diambil, aksi baru diam
      -- pada press ini dan jalan press berikutnya.
      CAS:BindActionAtPriority("Am2", function(_, state)
        record("am2", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.M)
      CAS:BindActionAtPriority("Bm2", function(_, state)
        record("bm2", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("Bm2")
        end
        if state == Enum.UserInputState.Cancel then
          CAS:BindAction("Cm2", function(_, s2)
            record("cm2", s2.Name)
            return pass()
          end, false, Enum.KeyCode.M)
        end
        return pass()
      end, false, 2000, Enum.KeyCode.M)
      -- Begin penerima kedua meng-unbind penerima pertama;
      -- Cancel cleanup pertama lalu meng-unbind penerima
      -- kedua yang Begin-nya baru saja kembali.
      CAS:BindActionAtPriority("An", function(_, state)
        record("an", state.Name)
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("Bn")
        end
        return pass()
      end, false, 3000, Enum.KeyCode.N)
      CAS:BindActionAtPriority("Bn", function(_, state)
        record("bn", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("An")
        end
        return pass()
      end, false, 2000, Enum.KeyCode.N)
      -- Sink penerima pertama + unbind diri: Cancel cleanup
      -- meng-unbind penerima bawah sebelum Begin-nya, dan
      -- dispatch tetap berhenti karena Sink.
      CAS:BindActionAtPriority("Ap", function(_, state)
        record("ap", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("Ap")
          return Enum.ContextActionResult.Sink
        end
        if state == Enum.UserInputState.Cancel then
          CAS:UnbindAction("Bp")
        end
        return pass()
      end, false, 3000, Enum.KeyCode.P)
      CAS:BindActionAtPriority("Bp", function(_, state)
        record("bp", state.Name)
        return pass()
      end, false, 2000, Enum.KeyCode.P)
      -- Cancel cleanup men-Destroy tombol sentuh penerima
      -- lain yang sudah Begin: destroy = unbind instans itu,
      -- rekonsiliasi tetap mengirim Cancel tepat sekali.
      CAS:BindActionAtPriority("Aq", function(_, state)
        record("aq", state.Name)
        return pass()
      end, true, 3000, Enum.KeyCode.Q)
      CAS:BindActionAtPriority("Bq", function(_, state)
        record("bq", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("Bq")
        end
        if state == Enum.UserInputState.Cancel then
          local button = CAS:GetButton("Aq")
          if button ~= nil then button:Destroy() end
        end
        return pass()
      end, false, 2000, Enum.KeyCode.Q)
      -- Cancel cleanup me-rebind nama penerima yang sudah
      -- Begin: instans lama Cancel tepat sekali (cek
      -- identitas, bukan nama), pengganti diam press ini.
      CAS:BindActionAtPriority("Ar", function(_, state)
        record("ar", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.R)
      CAS:BindActionAtPriority("Br", function(_, state)
        record("br", state.Name)
        if state == Enum.UserInputState.Begin then
          CAS:UnbindAction("Br")
        end
        if state == Enum.UserInputState.Cancel then
          CAS:BindAction("Ar", function(_, s2)
            record("ar-new", s2.Name)
            return pass()
          end, false, Enum.KeyCode.R)
        end
        return pass()
      end, false, 2000, Enum.KeyCode.R)
      -- Satu aksi ditahan dua press: Cancel baris pertama
      -- me-rebind nama sama; baris kedua instans lama tetap
      -- Cancel, pengganti tanpa terminal kedua press lama.
      local multiRebound = false
      CAS:BindAction("Multi", function(_, state, input)
        record("multi", state.Name, input.KeyCode.Name)
        if state == Enum.UserInputState.Cancel
          and not multiRebound then
          multiRebound = true
          CAS:BindAction("Multi", function(_, s2, input2)
            record("multi-new", s2.Name, input2.KeyCode.Name)
            return pass()
          end, false, Enum.KeyCode.K)
        end
        return pass()
      end, false, Enum.KeyCode.K, Enum.KeyCode.L)
    `, 'input');
    const press = async (key: string) => {
      const began = await ctx.client.fireUserInput({
        phase: 'InputBegan', key, type: 'Keyboard',
      });
      await ctx.client.fireUserInput({
        phase: 'InputEnded', key, type: 'Keyboard',
      });
      return began;
    };
    await press('E');
    // Press bersih berikutnya sesudah rebind segar.
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local function pass() return Enum.ContextActionResult.Pass end
      CAS:BindActionAtPriority("Aye", function(_, state)
        record("aye-new", state.Name)
        return pass()
      end, false, 3000, Enum.KeyCode.E)
      CAS:BindActionAtPriority("Bee", function(_, state)
        record("bee-new", state.Name)
        return pass()
      end, false, 2000, Enum.KeyCode.E)
    `, 'input');
    await press('E');
    await press('F');
    expect((await press('G')).sunk).toBe(true);
    await press('G');
    await press('H');
    await press('I');
    await press('I');
    await press('J');
    await press('M');
    await press('M');
    await press('N');
    expect((await press('P')).sunk).toBe(true);
    await press('Q');
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      record("q-bound", CAS:GetBoundActionInfo("Aq"),
        CAS:GetBoundActionInfo("Bq"), CAS:GetButton("Aq"))
    `, 'input');
    await press('R');
    await press('R');
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: '', type: 'MouseButton1',
    });
    await ctx.client.fireUserInput({
      phase: 'InputChanged', key: '', type: 'MouseButton1',
      x: 10, y: 10,
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: '', type: 'MouseButton1',
    });
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'K', type: 'Keyboard',
    });
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'L', type: 'Keyboard',
    });
    await ctx.client.run(
      'game:GetService("ContextActionService")'
      + ':UnbindAction("Multi")', 'input');
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'K', type: 'Keyboard',
    });
    await ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'L', type: 'Keyboard',
    });
    await press('K');
    expect(records).toEqual([
      ['aye', 'Begin'], ['bee', 'Begin'],
      ['bee', 'Cancel'], ['aye', 'Cancel'],
      ['aye-new', 'Begin'], ['bee-new', 'Begin'],
      ['aye-new', 'End'], ['bee-new', 'End'],
      ['a3', 'Begin'], ['b3', 'Begin'], ['c3', 'Begin'],
      ['c3', 'Cancel'], ['b3', 'Cancel'], ['a3', 'Cancel'],
      ['ag', 'Begin'], ['bg', 'Begin'],
      ['bg', 'Cancel'], ['ag', 'Cancel'],
      ['bg-new', 'Begin'], ['bg-new', 'End'],
      ['ah', 'Begin'], ['bh', 'Begin'], ['bh', 'Cancel'],
      ['ah', 'End'],
      ['ai', 'Begin'], ['bi', 'Begin'], ['bi', 'Cancel'],
      ['ai', 'End'],
      ['ai', 'Begin'], ['ci-new', 'Begin'],
      ['ai', 'End'], ['ci-new', 'End'],
      ['aj', 'Begin'], ['bj', 'Begin'],
      ['aj', 'End'], ['bj', 'Cancel'],
      ['am2', 'Begin'], ['bm2', 'Begin'], ['bm2', 'Cancel'],
      ['am2', 'End'],
      ['am2', 'Begin'], ['cm2', 'Begin'],
      ['am2', 'End'], ['cm2', 'End'],
      ['an', 'Begin'], ['bn', 'Begin'],
      ['an', 'Cancel'], ['bn', 'Cancel'],
      ['ap', 'Begin'], ['ap', 'Cancel'],
      ['aq', 'Begin'], ['bq', 'Begin'],
      ['bq', 'Cancel'], ['aq', 'Cancel'],
      ['q-bound', null, null, null],
      ['ar', 'Begin'], ['br', 'Begin'],
      ['br', 'Cancel'], ['ar', 'Cancel'],
      ['ar-new', 'Begin'], ['ar-new', 'End'],
      ['am', 'Begin'], ['bm', 'Begin'],
      ['am', 'Change'], ['bm', 'Cancel'], ['am', 'End'],
      ['multi', 'Begin', 'K'], ['multi', 'Begin', 'L'],
      ['multi', 'Cancel', 'L'], ['multi', 'Cancel', 'K'],
      ['multi-new', 'Begin', 'K'], ['multi-new', 'End', 'K'],
    ]);
    expect(ctx.client.scriptErrors()).toEqual([]);
    expect((await ctx.client.inputSnapshot()).held).toEqual([]);
  });

  it('disconnect pad1: pad2 ditahan lalu lepas tetap End tepat sekali (Dot PR85 loop2)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local sinkOnce = true
      CAS:BindAction("Pad", function(_, state, input)
        record("pad", state.Name, input.KeyCode.Name,
          input.UserInputType.Name, input.Position.X,
          input.Position.Y)
        if sinkOnce
          and state == Enum.UserInputState.Begin
          and input.KeyCode == Enum.KeyCode.ButtonA then
          sinkOnce = false
          return Enum.ContextActionResult.Sink
        end
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.ButtonA, Enum.KeyCode.ButtonB,
        Enum.KeyCode.Thumbstick1)
    `, 'input');
    await ctx.client.setGamepadConnected('Gamepad1', true);
    await ctx.client.setGamepadConnected('Gamepad2', true);
    const poll = new GamepadPollState();
    const pad = (
      index: number, pressed: number[], axes: number[],
    ) => ({
      index, connected: true,
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: pressed.includes(i),
        value: pressed.includes(i) ? 1 : 0,
      })),
      axes,
    });
    const neutral1 = pad(0, [], [0, 0, 0, 0]);
    const held2 = pad(1, [0, 1], [1, -1, 0, 0]);
    const neutral2 = pad(1, [], [0, 0, 0, 0]);
    const dispatchPoll = async (
      pads: Array<ReturnType<typeof pad> | null>,
    ) => {
      const current = poll.beginPoll(pads);
      for (const payload of current.payloads) {
        if (!poll.isCurrent(current.generation)) break;
        const result = await ctx.client.fireUserInput(payload);
        if (!poll.recordResult(
          current.generation, payload, result.sunk)) break;
      }
      return current;
    };
    // Pad2 ButtonA (Sink sekali) + ButtonB + stick ditahan
    // dan terkirim ke Luau.
    const first = await dispatchPoll([neutral1, held2]);
    expect(first.payloads.map((p) => [p.phase, p.key, p.type]))
      .toEqual([
        ['InputBegan', 'ButtonA', 'Gamepad2'],
        ['InputBegan', 'ButtonB', 'Gamepad2'],
        ['InputChanged', 'Thumbstick1', 'Gamepad2'],
      ]);
    expect(poll.movement(first.generation, [neutral1, held2]))
      .toEqual({ forward: 1, right: 1, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    // Pad1 disconnect: hanya pad1 yang di-Cancel Luau dan
    // direset host; pad2 tidak Begin ulang, Sink-nya tidak
    // hilang (jump tetap tertahan), gerak stick bertahan.
    poll.invalidatePad(0);
    await ctx.client.setGamepadConnected('Gamepad1', false);
    expect(poll.movement(poll.generation, [null, held2]))
      .toEqual({ forward: 1, right: 1, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    const stillHeld = await dispatchPoll([null, held2]);
    expect(stillHeld.payloads).toEqual([]);
    // Pad2 dilepas sebelum poll berikutnya: End ButtonA/B +
    // stick ke nol wajib sampai tepat sekali.
    const release = await dispatchPoll([null, neutral2]);
    expect(release.payloads.map((p) => [p.phase, p.key, p.type]))
      .toEqual([
        ['InputEnded', 'ButtonA', 'Gamepad2'],
        ['InputEnded', 'ButtonB', 'Gamepad2'],
        ['InputChanged', 'Thumbstick1', 'Gamepad2'],
      ]);
    expect(release.payloads[2]).toMatchObject({ x: 0, y: 0 });
    expect(poll.movement(release.generation, [null, neutral2]))
      .toEqual({ forward: 0, right: 0, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    expect((await dispatchPoll([null, neutral2])).payloads)
      .toEqual([]);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      local state = UIS:GetGamepadState(
        Enum.UserInputType.Gamepad2)
      local names = {}
      for _, input in state do
        table.insert(names, input.KeyCode.Name .. ":"
          .. input.UserInputState.Name .. ":"
          .. input.Position.X .. "," .. input.Position.Y)
      end
      record("cleared", UIS:IsKeyDown(Enum.KeyCode.ButtonA),
        UIS:IsKeyDown(Enum.KeyCode.ButtonB),
        UIS:IsGamepadButtonDown(Enum.UserInputType.Gamepad2,
          Enum.KeyCode.ButtonA), table.concat(names, "|"))
    `, 'input');
    // Tekan lagi: Begin baru Pass (Sink lama tidak macet).
    const repress = await dispatchPoll([null, pad(1, [0], [0, 0, 0, 0])]);
    // Level ditahan Pass + pulsa diskret dialihkan terpisah
    // ke latch renderer (loop4), bukan menyatu di jump.
    expect(poll.movement(
      repress.generation, [null, pad(1, [0], [0, 0, 0, 0])]))
      .toEqual({
        forward: 0, right: 0, jump: true,
        jumpPulses: [{ owner: 'Gamepad2', pressId: 2 }],
        jumpHeldOwners: [{ owner: 'Gamepad2', pressId: 2 }],
      });
    await dispatchPoll([null, neutral2]);

    // Varian queued End terbuang pagar: poll lepas terhitung
    // tapi belum ter-dispatch saat pad1 disconnect lagi.
    await ctx.client.setGamepadConnected('Gamepad1', true);
    await dispatchPoll([neutral1, held2]);
    const queued = poll.beginPoll([neutral1, neutral2]);
    expect(queued.payloads.map((p) => [p.phase, p.key])).toEqual([
      ['InputEnded', 'ButtonA'], ['InputEnded', 'ButtonB'],
      ['InputChanged', 'Thumbstick1'],
    ]);
    poll.invalidatePad(0);
    await ctx.client.setGamepadConnected('Gamepad1', false);
    expect(poll.isCurrent(queued.generation)).toBe(false);
    const redelivered = await dispatchPoll([null, neutral2]);
    expect(redelivered.payloads.map((p) => [p.phase, p.key]))
      .toEqual([
        ['InputEnded', 'ButtonA'], ['InputEnded', 'ButtonB'],
        ['InputChanged', 'Thumbstick1'],
      ]);
    expect((await dispatchPoll([null, neutral2])).payloads)
      .toEqual([]);
    // Varian ack basi (Sol loop2): Begin pad2 sudah
    // ter-dispatch + terdaftar di Luau, pad1 disconnect
    // sebelum ack recordResult, pad2 dilepas sebelum poll
    // berikut — End tetap wajib terkirim tepat sekali.
    await ctx.client.setGamepadConnected('Gamepad1', true);
    const staleAck = poll.beginPoll(
      [neutral1, pad(1, [0], [0, 0, 0, 0])]);
    expect(staleAck.payloads.map((p) => [p.phase, p.key]))
      .toEqual([['InputBegan', 'ButtonA']]);
    const staleResult = await ctx.client.fireUserInput(
      staleAck.payloads[0]!);
    poll.invalidatePad(0);
    await ctx.client.setGamepadConnected('Gamepad1', false);
    expect(poll.recordResult(
      staleAck.generation, staleAck.payloads[0]!,
      staleResult.sunk)).toBe(false);
    const staleRelease = await dispatchPoll([null, neutral2]);
    expect(staleRelease.payloads.map((p) => [p.phase, p.key]))
      .toEqual([['InputEnded', 'ButtonA']]);
    expect((await dispatchPoll([null, neutral2])).payloads)
      .toEqual([]);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      record("stale-cleared", UIS:IsKeyDown(Enum.KeyCode.ButtonA))
    `, 'input');
    // End tersampel terbuang pagar lalu tekan lagi sebelum
    // poll berikut (Sol loop2): pending End + Begin baru
    // terkirim urut, bukan menyatu press lama.
    await ctx.client.setGamepadConnected('Gamepad1', true);
    await dispatchPoll([neutral1, pad(1, [0], [0, 0, 0, 0])]);
    const queuedEnd = poll.beginPoll([neutral1, neutral2]);
    expect(queuedEnd.payloads.map((p) => [p.phase, p.key]))
      .toEqual([['InputEnded', 'ButtonA']]);
    poll.invalidatePad(0);
    await ctx.client.setGamepadConnected('Gamepad1', false);
    const repress2 = await dispatchPoll(
      [null, pad(1, [0], [0, 0, 0, 0])]);
    expect(repress2.payloads.map((p) => [p.phase, p.key]))
      .toEqual([
        ['InputEnded', 'ButtonA'], ['InputBegan', 'ButtonA'],
      ]);
    expect(poll.movement(
      repress2.generation, [null, pad(1, [0], [0, 0, 0, 0])]))
      .toEqual({
        forward: 0, right: 0, jump: true,
        jumpPulses: [{ owner: 'Gamepad2', pressId: 6 }],
        jumpHeldOwners: [{ owner: 'Gamepad2', pressId: 6 }],
      });
    await dispatchPoll([null, neutral2]);
    // Begin antre terbuang pagar lalu dilepas sebelum poll
    // berikut (Sol loop2): replay Begin+End satu batch
    // tetap satu pulsa lompat Pass, lalu netral.
    await ctx.client.setGamepadConnected('Gamepad1', true);
    const queuedBegin = poll.beginPoll(
      [neutral1, pad(1, [0], [0, 0, 0, 0])]);
    expect(queuedBegin.payloads.map((p) => [p.phase, p.key]))
      .toEqual([['InputBegan', 'ButtonA']]);
    poll.invalidatePad(0);
    await ctx.client.setGamepadConnected('Gamepad1', false);
    const replay = await dispatchPoll([null, neutral2]);
    expect(replay.payloads.map((p) => [p.phase, p.key]))
      .toEqual([
        ['InputBegan', 'ButtonA'], ['InputEnded', 'ButtonA'],
      ]);
    // Replay Begin+End: level netral, pulsa pemilik pad2
    // dialihkan ke latch (konsumsi tick di tes loop4).
    expect(poll.movement(replay.generation, [null, neutral2]))
      .toEqual({
        forward: 0, right: 0, jump: false,
        jumpPulses: [{ owner: 'Gamepad2', pressId: 7 }],
        jumpHeldOwners: [],
      });
    expect(poll.movement(replay.generation, [null, neutral2]))
      .toEqual({ forward: 0, right: 0, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    expect(records).toEqual([
      ['pad', 'Begin', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'Begin', 'ButtonB', 'Gamepad2', 0, 0],
      ['pad', 'Change', 'Thumbstick1', 'Gamepad2', 1, 1],
      ['pad', 'End', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'End', 'ButtonB', 'Gamepad2', 0, 0],
      ['pad', 'Change', 'Thumbstick1', 'Gamepad2', 0, 0],
      ['cleared', false, false, false,
        'ButtonA:None:0,0|ButtonB:None:0,0'
        + '|Thumbstick1:None:0,0'],
      ['pad', 'Begin', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'End', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'Begin', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'Begin', 'ButtonB', 'Gamepad2', 0, 0],
      ['pad', 'Change', 'Thumbstick1', 'Gamepad2', 1, 1],
      ['pad', 'End', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'End', 'ButtonB', 'Gamepad2', 0, 0],
      ['pad', 'Change', 'Thumbstick1', 'Gamepad2', 0, 0],
      ['pad', 'Begin', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'End', 'ButtonA', 'Gamepad2', 0, 0],
      ['stale-cleared', false],
      ['pad', 'Begin', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'End', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'Begin', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'End', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'Begin', 'ButtonA', 'Gamepad2', 0, 0],
      ['pad', 'End', 'ButtonA', 'Gamepad2', 0, 0],
    ]);
    expect(ctx.client.scriptErrors()).toEqual([]);
  });

  it('suspend/blur: Cancel held + thumbstick nol tepat sekali (Dot PR85 loop2)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      CAS:BindAction("Pad", function(_, state, input)
        record("pad", state.Name, input.KeyCode.Name,
          input.Position.X, input.Position.Y)
        return Enum.ContextActionResult.Pass
      end, false, Enum.KeyCode.ButtonA, Enum.KeyCode.Thumbstick1)
      UIS.WindowFocusReleased:Connect(function()
        record("focus-released")
      end)
    `, 'input');
    await ctx.client.setGamepadConnected('Gamepad1', true);
    await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad1', z: 1,
    });
    await ctx.client.fireUserInput({
      phase: 'InputChanged', key: 'Thumbstick1', type: 'Gamepad1',
      x: 0.5, y: 0.25, dx: 0.5, dy: 0.25,
    });
    // Suspend konsol (tanpa blur): held Cancel + sumbu nol,
    // tanpa sinyal fokus. Sapuan kedua no-op.
    expect(await ctx.client.cancelAllInput()).toBe(1);
    expect(await ctx.client.cancelAllInput()).toBe(0);
    await ctx.client.run(`
      local UIS = game:GetService("UserInputService")
      local state = UIS:GetGamepadState(
        Enum.UserInputType.Gamepad1)
      local names = {}
      for _, input in state do
        table.insert(names, input.KeyCode.Name .. ":"
          .. input.UserInputState.Name)
      end
      record("cleared", UIS:IsKeyDown(Enum.KeyCode.ButtonA),
        table.concat(names, "|"))
    `, 'input');
    // Blur sesudahnya: tidak ada Cancel/Change kedua.
    await ctx.client.setWindowFocused(false);
    await ctx.client.setWindowFocused(true);
    expect(records).toEqual([
      ['pad', 'Begin', 'ButtonA', 0, 0],
      ['pad', 'Change', 'Thumbstick1', 0.5, 0.25],
      ['pad', 'Cancel', 'ButtonA', 0, 0],
      ['pad', 'Change', 'Thumbstick1', 0, 0],
      ['cleared', false, 'ButtonA:None|Thumbstick1:None'],
      ['focus-released'],
    ]);
    expect(ctx.client.scriptErrors()).toEqual([]);
  });
});

describe('slice18 host input murni', () => {
  it('mapping keyboard/mouse/wheel/capabilities', () => {
    expect(keyCodeName('KeyE')).toBe('E');
    expect(keyCodeName('Digit3')).toBe('Three');
    expect(keyCodeName('Numpad7')).toBe('KeypadSeven');
    expect(keyCodeName('F12')).toBe('F12');
    expect(keyCodeName('BracketLeft')).toBe('LeftBracket');
    expect(keyCodeName('ShiftRight')).toBe('RightShift');
    expect(keyCodeName('UnknownCode')).toBe('');
    expect(mouseButtonType(0)).toBe('MouseButton1');
    expect(mouseButtonType(2)).toBe('MouseButton2');
    expect(mouseButtonType(1)).toBe('MouseButton3');
    expect(wheelPayload({
      deltaY: -100, deltaMode: 0, x: 1, y: 2,
    })).toMatchObject({ type: 'MouseWheel', z: 1, dz: 1 });
    expect(wheelPayload({
      deltaY: 3, deltaMode: 1, x: 1, y: 2,
    })).toMatchObject({ z: -3 });
    expect(initialCapabilities({
      maxTouchPoints: 5, hasGamepad: false,
    })).toEqual({
      TouchEnabled: true, KeyboardEnabled: true,
      MouseEnabled: true, GamepadEnabled: false,
    });
  });

  it('PointerTracker multi-touch/delta/orphan/cancel', () => {
    const tracker = new PointerTracker();
    expect(tracker.down({
      pointerId: 1, pointerType: 'touch', button: 0, x: 0, y: 0,
    })).toMatchObject({ phase: 'InputBegan', type: 'Touch' });
    expect(tracker.down({
      pointerId: 1, pointerType: 'touch', button: 0, x: 0, y: 0,
    })).toBeNull();
    expect(tracker.move({
      pointerId: 1, pointerType: 'touch', x: 10, y: 5,
    })).toMatchObject({ dx: 10, dy: 5 });
    expect(tracker.move({
      pointerId: 2, pointerType: 'mouse', x: 100, y: 100,
    })).toMatchObject({ type: 'MouseMovement', dx: 0, dy: 0 });
    expect(tracker.move({
      pointerId: 2, pointerType: 'mouse', x: 110, y: 90,
    })).toMatchObject({ dx: 10, dy: -10 });
    expect(tracker.up({ pointerId: 99, x: 0, y: 0 })).toEqual([]);
    expect(tracker.cancelAll()).toEqual([
      expect.objectContaining({
        phase: 'InputCancelled', type: 'Touch', touchId: 1,
      }),
    ]);
    expect(tracker.activeCount).toBe(0);
  });

  it('PointerTracker chord mouse edge mask (Dot PR129 R1)', () => {
    const types = (payloads: { phase: string; type: string }[]) =>
      payloads.map((e) => `${e.phase}:${e.type}`);
    // Kiri -> kanan -> lepas kiri -> lepas kanan: browser
    // hanya pointerdown/up di ujung, edge tengah via mask.
    const tracker = new PointerTracker();
    expect(tracker.down({
      pointerId: 1, pointerType: 'mouse', button: 0, x: 0, y: 0,
    })).toMatchObject({ type: 'MouseButton1' });
    expect(types(tracker.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 3, x: 0, y: 0,
    }))).toEqual(['InputBegan:MouseButton2']);
    expect(types(tracker.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 2, x: 0, y: 0,
    }))).toEqual(['InputEnded:MouseButton1']);
    expect(types(tracker.up({
      pointerId: 1, x: 0, y: 0, button: 2, buttons: 0,
    }))).toEqual(['InputEnded:MouseButton2']);
    expect(tracker.activeCount).toBe(0);
    // Urutan sebaliknya kanan -> kiri -> lepas kanan ->
    // lepas kiri.
    expect(tracker.down({
      pointerId: 1, pointerType: 'mouse', button: 2, x: 0, y: 0,
    })).toMatchObject({ type: 'MouseButton2' });
    expect(types(tracker.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 3, x: 0, y: 0,
    }))).toEqual(['InputBegan:MouseButton1']);
    expect(types(tracker.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 1, x: 0, y: 0,
    }))).toEqual(['InputEnded:MouseButton2']);
    expect(types(tracker.up({
      pointerId: 1, x: 0, y: 0, button: 0, buttons: 0,
    }))).toEqual(['InputEnded:MouseButton1']);
    // Cancel chord: terminal per tombol.
    tracker.down({
      pointerId: 1, pointerType: 'mouse', button: 0, x: 0, y: 0,
    });
    tracker.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 3, x: 0, y: 0,
    });
    expect(types(tracker.up({
      pointerId: 1, x: 0, y: 0, cancelled: true, buttons: 0,
    }))).toEqual([
      'InputCancelled:MouseButton1',
      'InputCancelled:MouseButton2',
    ]);
    // Tombol GUI external tidak di-emit dobel; tombol host
    // yang bermula di luar GUI tetap berakhir di host.
    const gui = new PointerTracker();
    gui.down({
      pointerId: 1, pointerType: 'mouse', button: 0, x: 0, y: 0,
    });
    gui.noteExternal(1, 'MouseButton2', true);
    expect(gui.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 3, x: 0, y: 0,
    })).toEqual([]);
    expect(types(gui.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 2, x: 0, y: 0,
    }))).toEqual(['InputEnded:MouseButton1']);
    gui.noteExternal(1, 'MouseButton2', false);
    expect(gui.activeCount).toBe(0);
    // Mask pertama teramati (bermula di GUI) tidak diklaim.
    const fresh = new PointerTracker();
    expect(fresh.syncButtons({
      pointerId: 1, pointerType: 'mouse', buttons: 3, x: 0, y: 0,
    })).toEqual([]);
    expect(fresh.activeCount).toBe(0);
  });

  it('GamepadTracker diff/deadzone/movement/disconnect', () => {
    expect(applyDeadzone(0.1)).toBe(0);
    expect(applyDeadzone(1)).toBe(1);
    expect(applyDeadzone(-1)).toBe(-1);
    const tracker = new GamepadTracker();
    const pad = (pressed: boolean, axes: number[]) => [{
      index: 0, connected: true,
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: i === 0 && pressed, value: i === 0 && pressed ? 1 : 0,
      })),
      axes,
    }];
    expect(tracker.poll(pad(false, [0, 0, 0, 0]))).toEqual([]);
    expect(tracker.poll(pad(true, [1, -1, 0, 0]))).toEqual([
      expect.objectContaining({
        phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad1',
      }),
      expect.objectContaining({
        phase: 'InputChanged', key: 'Thumbstick1', x: 1, y: 1,
      }),
    ]);
    // Poll sama = tidak ada payload duplikat.
    expect(tracker.poll(pad(true, [1, -1, 0, 0]))).toEqual([]);
    expect(tracker.movement(pad(true, [1, -1, 0, 0]))).toEqual({
      forward: 1, right: 1, jump: true,
    });
    // Pad hilang: End tombol + sumbu ke nol.
    expect(tracker.poll([null])).toEqual([
      expect.objectContaining({
        phase: 'InputEnded', key: 'ButtonA',
      }),
      expect.objectContaining({
        phase: 'InputChanged', key: 'Thumbstick1', x: 0, y: 0,
      }),
    ]);
    // Baseline diff = posisi terkirim terakhir (Sol
    // loop2): kembali ke nol sub-epsilon tetap di-emit,
    // drift sub-epsilon bertahap tidak hilang kumulatif.
    const gradual = new GamepadTracker();
    const raw = (adjusted: number) => 0.15 + 0.85 * adjusted;
    const stick = (adjusted: number) => [{
      index: 0, connected: true,
      buttons: Array.from({ length: 16 }, () => ({
        pressed: false, value: 0,
      })),
      axes: [adjusted === 0 ? 0 : raw(adjusted), 0, 0, 0],
    }];
    expect(gradual.poll(stick(0.0018))[0]?.x)
      .toBeCloseTo(0.0018, 10);
    expect(gradual.poll(stick(0.0007))[0]?.x)
      .toBeCloseTo(0.0007, 10);
    expect(gradual.poll(stick(0))).toEqual([
      expect.objectContaining({
        phase: 'InputChanged', key: 'Thumbstick1', x: 0, y: 0,
      }),
    ]);
    expect(gradual.poll(stick(0.01))[0]?.x).toBeCloseTo(0.01, 10);
    expect(gradual.poll(stick(0.0092))).toEqual([]);
    expect(gradual.poll(stick(0.0084))[0]?.x)
      .toBeCloseTo(0.0084, 10);
  });

  it('cursorDecision capture/icon lokal vs cloud', () => {
    const base = {
      mouseBehavior: 'Default', mouseIcon: '',
      mouseIconEnabled: true, overrideMouseIconBehavior: 'None',
    };
    expect(cursorDecision(base)).toEqual({
      cursor: 'default', pointerLock: false, iconRejected: false,
    });
    expect(cursorDecision({
      ...base, mouseBehavior: 'LockCenter',
    })).toEqual({
      cursor: 'none', pointerLock: true, iconRejected: false,
    });
    expect(cursorDecision({
      ...base, mouseIconEnabled: false,
      overrideMouseIconBehavior: 'ForceShow',
    }).cursor).toBe('default');
    expect(cursorDecision({
      ...base, mouseIcon: 'rbxassetid://123',
    })).toEqual({
      cursor: 'default', pointerLock: false, iconRejected: true,
    });
    expect(cursorDecision({
      ...base, mouseIcon: '/assets/cursor.png',
    }).cursor).toContain('/assets/cursor.png');
    expect(cursorDecision({
      ...base, mouseIcon: 'https://evil.example/x.png',
    }).iconRejected).toBe(true);
    // Protocol-relative //host bukan lokal (Sol P2).
    expect(cursorDecision({
      ...base, mouseIcon: '//evil.example/x.png',
    }).iconRejected).toBe(true);
  });
  it('hover mouse tidak memblokir klik pointer sama (Sol P1)', () => {
    const tracker = new PointerTracker();
    expect(tracker.move({
      pointerId: 1, pointerType: 'mouse', x: 10, y: 10,
    }).type).toBe('MouseMovement');
    expect(tracker.move({
      pointerId: 1, pointerType: 'mouse', x: 20, y: 15,
    })).toMatchObject({ dx: 10, dy: 5 });
    expect(tracker.down({
      pointerId: 1, pointerType: 'mouse', button: 0, x: 20, y: 15,
    })).toMatchObject({ phase: 'InputBegan', type: 'MouseButton1' });
    expect(tracker.isDown(1)).toBe(true);
    expect(tracker.up({ pointerId: 1, x: 20, y: 15 }))
      .toEqual([expect.objectContaining({
        phase: 'InputEnded', type: 'MouseButton1',
      })]);
  });

  it('identitas per penekanan: Sink terlambat tidak membatalkan drag baru (Dot PR85)', () => {
    const tracker = new PointerTracker();
    tracker.down({
      pointerId: 1, pointerType: 'mouse', button: 0, x: 0, y: 0,
    });
    const firstPress = tracker.pressId(1)!;
    expect(tracker.isCurrentPress(1, firstPress)).toBe(true);
    tracker.up({ pointerId: 1, x: 0, y: 0 });
    // Penekanan baru pointerId sama sebelum hasil Sink
    // penekanan lama kembali: identitas lama sudah basi
    // walau pointer sedang down lagi.
    tracker.down({
      pointerId: 1, pointerType: 'mouse', button: 0, x: 5, y: 5,
    });
    const secondPress = tracker.pressId(1)!;
    expect(secondPress).not.toBe(firstPress);
    expect(tracker.isDown(1)).toBe(true);
    expect(tracker.isCurrentPress(1, firstPress)).toBe(false);
    expect(tracker.isCurrentPress(1, secondPress)).toBe(true);
    // Blur/cancelAll juga meng-invalidate penekanan aktif.
    tracker.cancelAll();
    expect(tracker.isCurrentPress(1, secondPress)).toBe(false);
    expect(tracker.pressId(1)).toBeNull();
    // Drag ownership renderer: hanya pointer pemilik drag
    // yang bisa membatalkannya.
    const state = { dragging: { id: 2, x: 0, y: 0 } };
    ProxyRenderer.prototype.cancelPointerDrag.call(
      state as unknown as ProxyRenderer, 1);
    expect(state.dragging).toEqual({ id: 2, x: 0, y: 0 });
    ProxyRenderer.prototype.cancelPointerDrag.call(
      state as unknown as ProxyRenderer, 2);
    expect(state.dragging).toBeNull();
  });

  it('pagar poll gamepad: blur/disconnect invalidate, refocus rekonsiliasi ButtonA (Dot PR85)', () => {
    const poll = new GamepadPollState();
    const pad = (pressed: boolean) => [{
      index: 0, connected: true,
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: i === 0 && pressed,
        value: i === 0 && pressed ? 1 : 0,
      })),
      axes: [0, 0, 0, 0],
    }];
    // ButtonA ditahan + di-Sink: jump core tertahan.
    const first = poll.beginPoll(pad(true));
    expect(first.payloads).toEqual([
      expect.objectContaining({
        phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad1',
      }),
    ]);
    expect(poll.recordResult(
      first.generation, first.payloads[0]!, true)).toBe(true);
    expect(poll.movement(first.generation, pad(true)))
      .toEqual({ forward: 0, right: 0, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    // Blur di tengah poll berikutnya: generasi lama basi,
    // hasil terlambat + vektor lama dibuang.
    const inflight = poll.beginPoll(pad(true));
    poll.invalidate();
    expect(poll.isCurrent(inflight.generation)).toBe(false);
    expect(poll.recordResult(
      inflight.generation, first.payloads[0]!, false)).toBe(false);
    expect(poll.movement(inflight.generation, pad(true)))
      .toBeNull();
    // Refocus dengan ButtonA masih ditahan fisik: Begin
    // baru (rekonsiliasi held yang ter-Cancel saat blur),
    // keputusan Sink segar menentukan jump.
    const refocus = poll.beginPoll(pad(true));
    expect(refocus.payloads).toEqual([
      expect.objectContaining({
        phase: 'InputBegan', key: 'ButtonA', type: 'Gamepad1',
      }),
    ]);
    expect(poll.recordResult(
      refocus.generation, refocus.payloads[0]!, false)).toBe(true);
    expect(poll.movement(refocus.generation, pad(true)))
      .toEqual({
        forward: 0, right: 0, jump: true,
        jumpPulses: [{ owner: 'Gamepad1', pressId: 2 }],
        jumpHeldOwners: [{ owner: 'Gamepad1', pressId: 2 }],
      });
    // Disconnect pad ini: poll kosong tidak menghasilkan
    // End basi (Luau sudah Cancel pad ini), reconnect
    // tombol ditahan = Begin baru lagi.
    poll.invalidatePad(0);
    expect(poll.beginPoll([null]).payloads).toEqual([]);
    const reconnect = poll.beginPoll(pad(true));
    expect(reconnect.payloads).toEqual([
      expect.objectContaining({
        phase: 'InputBegan', key: 'ButtonA',
      }),
    ]);
    // Lepas normal: End membersihkan Sink/jump.
    poll.recordResult(
      reconnect.generation, reconnect.payloads[0]!, true);
    const release = poll.beginPoll(pad(false));
    expect(release.payloads).toEqual([
      expect.objectContaining({
        phase: 'InputEnded', key: 'ButtonA',
      }),
    ]);
    poll.recordResult(
      release.generation, release.payloads[0]!, true);
    expect(poll.movement(release.generation, pad(false)))
      .toEqual({ forward: 0, right: 0, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
  });

  it('invalidatePad rollback parsial: terkirim tidak diulang, sisa dihitung ulang (Dot PR85 loop2)', () => {
    const poll = new GamepadPollState();
    const pad = (index: number, pressed: number[]) => ({
      index, connected: true,
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: pressed.includes(i),
        value: pressed.includes(i) ? 1 : 0,
      })),
      axes: [0, 0, 0, 0],
    });
    const held2 = pad(1, [0, 1]);
    const neutral2 = pad(1, []);
    // Poll Begin ButtonA+ButtonB pad2; hanya ButtonA yang
    // terkirim (recordResult) sebelum pad1 disconnect
    // meng-invalidate generasi.
    const queued = poll.beginPoll([pad(0, []), held2]);
    expect(queued.payloads.map((p) => [p.phase, p.key])).toEqual([
      ['InputBegan', 'ButtonA'], ['InputBegan', 'ButtonB'],
    ]);
    expect(poll.recordResult(
      queued.generation, queued.payloads[0]!, false)).toBe(true);
    poll.invalidatePad(0);
    expect(poll.isCurrent(queued.generation)).toBe(false);
    // Poll berikut masih ditahan: hanya ButtonB Begin
    // (ButtonA sudah terkirim, tidak Begin duplikat).
    const next = poll.beginPoll([null, held2]);
    expect(next.payloads.map((p) => [p.phase, p.key, p.type]))
      .toEqual([['InputBegan', 'ButtonB', 'Gamepad2']]);
    poll.recordResult(next.generation, next.payloads[0]!, false);
    // Lepas: kedua End tepat sekali, lalu diam.
    const release = poll.beginPoll([null, neutral2]);
    expect(release.payloads.map((p) => [p.phase, p.key])).toEqual([
      ['InputEnded', 'ButtonA'], ['InputEnded', 'ButtonB'],
    ]);
    for (const payload of release.payloads) {
      poll.recordResult(release.generation, payload, false);
    }
    expect(poll.beginPoll([null, neutral2]).payloads).toEqual([]);
    // Queued Begin terbuang pagar penuh juga dihitung ulang.
    const queuedBegin = poll.beginPoll([pad(0, []), held2]);
    expect(queuedBegin.payloads).toHaveLength(2);
    poll.invalidatePad(0);
    // Begin belum terkirim = belum ada keputusan Sink:
    // avatar tidak boleh lompat dari fisik mentah.
    expect(poll.movement(poll.generation, [null, held2]))
      .toEqual({ forward: 0, right: 0, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    const redelivered = poll.beginPoll([null, held2]);
    expect(redelivered.payloads.map((p) => [p.phase, p.key]))
      .toEqual([
        ['InputBegan', 'ButtonA'], ['InputBegan', 'ButtonB'],
      ]);
    for (const payload of redelivered.payloads) {
      poll.recordResult(redelivered.generation, payload, false);
    }
    const cleared = poll.beginPoll([null, neutral2]);
    for (const payload of cleared.payloads) {
      poll.recordResult(cleared.generation, payload, false);
    }
    // Ack basi payload ter-dispatch (Sol loop2): Begin
    // ButtonA sudah sampai Luau + Sink, ack sesudah pagar
    // disconnect pad1 direkonsiliasi — masih ditahan tanpa
    // Begin duplikat, jump tertahan Sink, lepas = End.
    const stale = poll.beginPoll([pad(0, []), pad(1, [0])]);
    poll.invalidatePad(0);
    expect(poll.recordResult(
      stale.generation, stale.payloads[0]!, true)).toBe(false);
    const stillHeld = poll.beginPoll([null, pad(1, [0])]);
    expect(stillHeld.payloads).toEqual([]);
    expect(poll.movement(stillHeld.generation, [null, pad(1, [0])]))
      .toEqual({ forward: 0, right: 0, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    const staleRelease = poll.beginPoll([null, neutral2]);
    expect(staleRelease.payloads.map((p) => [p.phase, p.key]))
      .toEqual([['InputEnded', 'ButtonA']]);
    poll.recordResult(
      staleRelease.generation, staleRelease.payloads[0]!, true);
    // Disconnect pad itu sendiri sebelum ack basi:
    // rekonsiliasi dibatalkan (Luau Cancel pad itu),
    // reconnect tombol ditahan = Begin baru.
    const stale2 = poll.beginPoll([pad(0, []), pad(1, [0])]);
    poll.invalidatePad(0);
    poll.invalidatePad(1);
    expect(poll.recordResult(
      stale2.generation, stale2.payloads[0]!, false)).toBe(false);
    expect(poll.beginPoll([null, pad(1, [0])]).payloads
      .map((p) => [p.phase, p.key]))
      .toEqual([['InputBegan', 'ButtonA']]);
    // Replay Begin Sink + End satu batch: nol pulsa lompat.
    const sinkPoll = new GamepadPollState();
    const sinkQueued = sinkPoll.beginPoll([pad(0, []), pad(1, [0])]);
    sinkPoll.invalidatePad(0);
    const sinkReplay = sinkPoll.beginPoll([null, neutral2]);
    expect(sinkReplay.payloads.map((p) => [p.phase, p.key]))
      .toEqual([
        ['InputBegan', 'ButtonA'], ['InputEnded', 'ButtonA'],
      ]);
    sinkPoll.recordResult(
      sinkReplay.generation, sinkReplay.payloads[0]!, true);
    sinkPoll.recordResult(
      sinkReplay.generation, sinkReplay.payloads[1]!, true);
    expect(sinkPoll.movement(sinkReplay.generation, [null, neutral2]))
      .toEqual({ forward: 0, right: 0, jump: false, jumpPulses: [],
        jumpHeldOwners: [] });
    expect(sinkQueued.payloads).toHaveLength(1);
  });

  it('pulsa lompat per pad: disconnect pemilik membuang, pad lain bertahan (Dot PR85 loop3)', () => {
    const pad = (index: number, pressed: number[]) => ({
      index, connected: true,
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: pressed.includes(i),
        value: pressed.includes(i) ? 1 : 0,
      })),
      axes: [0, 0, 0, 0],
    });
    const neutral = (index: number) => pad(index, []);
    const ackAll = (
      poll: GamepadPollState,
      current: ReturnType<GamepadPollState['beginPoll']>,
    ) => {
      for (const payload of current.payloads) {
        expect(poll.recordResult(
          current.generation, payload, false)).toBe(true);
      }
    };
    // Replay Begin+End ButtonA pad0 dalam satu poll, semua
    // ter-ack Pass: pulsa pemilik pad0 menunggu movement.
    const pulsePoll = () => {
      const poll = new GamepadPollState();
      poll.beginPoll([pad(0, [0])]);
      const replay = poll.beginPoll([neutral(0)]);
      expect(replay.payloads.map((p) => [p.phase, p.key, p.type]))
        .toEqual([
          ['InputBegan', 'ButtonA', 'Gamepad1'],
          ['InputEnded', 'ButtonA', 'Gamepad1'],
        ]);
      ackAll(poll, replay);
      return { poll, generation: replay.generation };
    };
    const noJump = {
      forward: 0, right: 0, jump: false, jumpPulses: [],
      jumpHeldOwners: [],
    };
    // Loop4: movement mengalihkan pulsa, bukan mengonsumsi;
    // jump di sini level ditahan saja.
    const pulse = (owner: string, pressId = 1) => ({
      forward: 0, right: 0, jump: false,
      jumpPulses: [{ owner, pressId }],
      jumpHeldOwners: [],
    });

    // Skenario persis Dot loop3 P2-2: Begin ButtonA pad1
    // ter-ack, poll masih menunggu payload lain, pad1
    // disconnect, movement survivors-only netral tidak
    // boleh melompat dari pulsa pad yang putus.
    const owner = new GamepadPollState();
    const inflight = owner.beginPoll([pad(0, [0, 1]), neutral(1)]);
    expect(inflight.payloads.map((p) => [p.phase, p.key]))
      .toEqual([
        ['InputBegan', 'ButtonA'], ['InputBegan', 'ButtonB'],
      ]);
    expect(owner.recordResult(
      inflight.generation, inflight.payloads[0]!, false))
      .toBe(true);
    owner.invalidatePad(0);
    expect(owner.movement(owner.generation, [null, neutral(1)]))
      .toEqual(noJump);
    expect(owner.movement(owner.generation, [null, neutral(1)]))
      .toEqual(noJump);
    // Ack basi sisa poll pemilik yang putus tidak
    // menghidupkan pulsa/state lagi.
    expect(owner.recordResult(
      inflight.generation, inflight.payloads[1]!, false))
      .toBe(false);
    expect(owner.movement(owner.generation, [null, neutral(1)]))
      .toEqual(noJump);

    // Arah sebaliknya: pad lain disconnect sesudah replay
    // Begin+End ter-ack, pulsa pad bertahan dimainkan
    // tepat sekali.
    const survivor = pulsePoll();
    survivor.poll.invalidatePad(1);
    expect(survivor.poll.movement(
      survivor.poll.generation, [neutral(0), null]))
      .toEqual(pulse('Gamepad1'));
    expect(survivor.poll.movement(
      survivor.poll.generation, [neutral(0), null]))
      .toEqual(noJump);

    // Dua pad pulsa poll sama: buang pemilik satu, pulsa
    // pad lain tetap tepat sekali; buang keduanya = nol.
    const twoPads = () => {
      const poll = new GamepadPollState();
      poll.beginPoll([pad(0, [0]), pad(1, [0])]);
      const replay = poll.beginPoll([neutral(0), neutral(1)]);
      expect(replay.payloads.map((p) => [p.phase, p.type]))
        .toEqual([
          ['InputBegan', 'Gamepad1'],
          ['InputBegan', 'Gamepad2'],
          ['InputEnded', 'Gamepad1'],
          ['InputEnded', 'Gamepad2'],
        ]);
      ackAll(poll, replay);
      return poll;
    };
    const oneGone = twoPads();
    oneGone.invalidatePad(0);
    expect(oneGone.movement(oneGone.generation, [null, neutral(1)]))
      .toEqual(pulse('Gamepad2', 2));
    expect(oneGone.movement(oneGone.generation, [null, neutral(1)]))
      .toEqual(noJump);
    const bothGone = twoPads();
    bothGone.invalidatePad(0);
    bothGone.invalidatePad(1);
    expect(bothGone.movement(bothGone.generation, [null, null]))
      .toEqual(noJump);
    // Disconnect pad yang ack-nya terakhir: pulsa pad yang
    // ack lebih dulu tetap dimainkan tepat sekali (slot
    // pemilik-terakhir saja akan kehilangan pulsa ini).
    const lastGone = twoPads();
    lastGone.invalidatePad(1);
    expect(lastGone.movement(lastGone.generation, [neutral(0), null]))
      .toEqual(pulse('Gamepad1'));
    expect(lastGone.movement(lastGone.generation, [neutral(0), null]))
      .toEqual(noJump);

    // Blur/konsol (invalidate menyeluruh) membuang semua
    // pulsa; pulsa kedaluwarsa di poll berikut; pemilik
    // absen dari movement membuang pulsanya; disconnect
    // sesudah terkonsumsi tidak melompat kedua kali.
    const blurred = pulsePoll();
    blurred.poll.invalidate();
    expect(blurred.poll.movement(
      blurred.poll.generation, [neutral(0)])).toEqual(noJump);
    const expired = pulsePoll();
    const nextPoll = expired.poll.beginPoll([neutral(0)]);
    expect(nextPoll.payloads).toEqual([]);
    expect(expired.poll.movement(nextPoll.generation, [neutral(0)]))
      .toEqual(noJump);
    const absent = pulsePoll();
    expect(absent.poll.movement(
      absent.generation, [null, neutral(1)])).toEqual(noJump);
    expect(absent.poll.movement(
      absent.generation, [neutral(0), null])).toEqual(noJump);
    const consumed = pulsePoll();
    expect(consumed.poll.movement(
      consumed.generation, [neutral(0)]))
      .toEqual(pulse('Gamepad1'));
    consumed.poll.invalidatePad(0);
    expect(consumed.poll.movement(
      consumed.poll.generation, [null])).toEqual(noJump);

    // Ack basi Begin Pass pad bertahan sesudah disconnect
    // pad lain: pulsa pemilik bertahan dimainkan, lepas
    // berikutnya tanpa lompat kedua.
    const stale = new GamepadPollState();
    const stalePoll = stale.beginPoll([neutral(0), pad(1, [0, 1])]);
    expect(stalePoll.payloads.map((p) => [p.phase, p.key, p.type]))
      .toEqual([
        ['InputBegan', 'ButtonA', 'Gamepad2'],
        ['InputBegan', 'ButtonB', 'Gamepad2'],
      ]);
    stale.invalidatePad(0);
    for (const payload of stalePoll.payloads) {
      expect(stale.recordResult(
        stalePoll.generation, payload, false)).toBe(false);
    }
    // Level ditahan Pass + pulsa dialihkan terpisah.
    expect(stale.movement(
      stale.generation, [null, pad(1, [0, 1])])).toEqual({
      forward: 0, right: 0, jump: true,
      jumpPulses: [{ owner: 'Gamepad2', pressId: 1 }],
      jumpHeldOwners: [{ owner: 'Gamepad2', pressId: 1 }],
    });
    const staleRelease = stale.beginPoll([null, neutral(1)]);
    expect(staleRelease.payloads.map((p) => [p.phase, p.key]))
      .toEqual([
        ['InputEnded', 'ButtonA'], ['InputEnded', 'ButtonB'],
      ]);
    ackAll(stale, staleRelease);
    expect(stale.movement(staleRelease.generation, [null, neutral(1)]))
      .toEqual(noJump);

    // Pulsa ack basi lalu pemiliknya disconnect sebelum
    // movement: pulsa ikut dibuang, bukan dimainkan.
    const staleGone = new GamepadPollState();
    const staleGonePoll = staleGone.beginPoll(
      [neutral(0), pad(1, [0, 1])]);
    staleGone.invalidatePad(0);
    for (const payload of staleGonePoll.payloads) {
      expect(staleGone.recordResult(
        staleGonePoll.generation, payload, false)).toBe(false);
    }
    staleGone.invalidatePad(1);
    expect(staleGone.movement(staleGone.generation, [null, null]))
      .toEqual(noJump);

    // Ack basi replay Begin+End pad bertahan sesudah
    // disconnect pad lain, disampel netral: jump hanya
    // dari pulsa (state ditahan tidak menutupi pulsa
    // yang hilang), tepat sekali.
    const staleReplay = new GamepadPollState();
    staleReplay.beginPoll([neutral(0), pad(1, [0])]);
    const staleReplayPoll = staleReplay.beginPoll(
      [neutral(0), neutral(1)]);
    expect(staleReplayPoll.payloads.map((p) => [p.phase, p.type]))
      .toEqual([
        ['InputBegan', 'Gamepad2'], ['InputEnded', 'Gamepad2'],
      ]);
    staleReplay.invalidatePad(0);
    for (const payload of staleReplayPoll.payloads) {
      expect(staleReplay.recordResult(
        staleReplayPoll.generation, payload, false)).toBe(false);
    }
    expect(staleReplay.movement(
      staleReplay.generation, [null, neutral(1)]))
      .toEqual(pulse('Gamepad2'));
    expect(staleReplay.movement(
      staleReplay.generation, [null, neutral(1)])).toEqual(noJump);

    // Reconnect index yang sama sebelum movement tidak
    // menghidupkan pulsa press lama pemilik itu.
    const reconnected = pulsePoll();
    reconnected.poll.invalidatePad(0);
    expect(reconnected.poll.movement(
      reconnected.poll.generation, [neutral(0)])).toEqual(noJump);

    // Begin Pass + End + Begin Sink satu poll: pulsa press
    // Pass pertama tetap dimainkan tepat sekali, Sink
    // press kedua menahan jump sesudahnya.
    const repress = new GamepadPollState();
    repress.beginPoll([pad(0, [0])]);
    repress.beginPoll([neutral(0)]);
    const repressPoll = repress.beginPoll([pad(0, [0])]);
    expect(repressPoll.payloads.map((p) => p.phase)).toEqual([
      'InputBegan', 'InputEnded', 'InputBegan',
    ]);
    expect(repress.recordResult(
      repressPoll.generation, repressPoll.payloads[0]!, false))
      .toBe(true);
    expect(repress.recordResult(
      repressPoll.generation, repressPoll.payloads[1]!, false))
      .toBe(true);
    expect(repress.recordResult(
      repressPoll.generation, repressPoll.payloads[2]!, true))
      .toBe(true);
    expect(repress.movement(repressPoll.generation, [pad(0, [0])]))
      .toEqual(pulse('Gamepad1'));
    expect(repress.movement(repressPoll.generation, [pad(0, [0])]))
      .toEqual(noJump);
  });

  it('latch pulsa renderer: disconnect pad lain sebelum frame tetap satu lompat (Dot PR85 loop4)', () => {
    const pad = (index: number, pressed: number[]) => ({
      index, connected: true,
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: pressed.includes(i),
        value: pressed.includes(i) ? 1 : 0,
      })),
      axes: [0, 0, 0, 0],
    });
    const neutralPad = (index: number) => pad(index, []);
    const h = latchHarness();
    expect(h.controller.grounded).toBe(true);
    expect(h.controller.position.y).toBeCloseTo(2.5, 9);
    // Repro persis Dot loop3->4: replay Begin+End ButtonA
    // pad A ter-ack Pass dalam satu poll, pad A netral.
    const poll = new GamepadPollState();
    poll.beginPoll([pad(0, [0]), neutralPad(1)]);
    const replay = poll.beginPoll([neutralPad(0), neutralPad(1)]);
    expect(replay.payloads.map((x) => [x.phase, x.type])).toEqual([
      ['InputBegan', 'Gamepad1'], ['InputEnded', 'Gamepad1'],
    ]);
    for (const payload of replay.payloads) {
      expect(poll.recordResult(
        replay.generation, payload, false)).toBe(true);
    }
    const published = poll.movement(
      replay.generation, [neutralPad(0), neutralPad(1)])!;
    expect(published).toEqual({
      forward: 0, right: 0, jump: false,
      jumpPulses: [{ owner: 'Gamepad1', pressId: 1 }],
      jumpHeldOwners: [],
    });
    h.publish(published);
    expect(h.state.jumpPulses.owners()).toEqual(['Gamepad1']);
    // Pad B disconnect sebelum frame apa pun lewat handler
    // produksi yang sama dengan main: publish survivors
    // netral tidak menimpa latch A.
    handleGamepadDisconnect(
      poll, h.renderer, 1, [neutralPad(0), null]);
    expect(h.state.jumpPulses.owners()).toEqual(['Gamepad1']);
    // Publish movement berulang (poll netral berikutnya)
    // juga tidak menghapus latch belum terkonsumsi.
    for (let i = 0; i < 3; i++) {
      const next = poll.beginPoll([neutralPad(0), null]);
      h.publish(poll.movement(
        next.generation, [neutralPad(0), null])!);
    }
    expect(h.state.jumpPulses.size).toBe(1);
    expect(h.controller.grounded).toBe(true);
    // Frame 0-step (dt di bawah fixed step) tidak
    // mengonsumsi latch.
    expect(h.frame(0.001)).toBe(0);
    expect(h.state.jumpPulses.size).toBe(1);
    expect(h.controller.grounded).toBe(true);
    // Frame multi-tick: tepat satu lompat, latch habis di
    // step pertama, step sisanya tidak melompat lagi.
    expect(h.frame(0.1)).toBeGreaterThanOrEqual(5);
    expect(h.state.jumpPulses.size).toBe(0);
    expect(h.controller.grounded).toBe(false);
    expect(h.controller.velocity.y).toBeGreaterThan(0);
    const apex = h.land();
    expect(apex - 2.5).toBeGreaterThan(6);
    // Tick berikutnya sesudah mendarat: tidak ada lompat
    // kedua dari pulsa yang sama.
    for (let i = 0; i < 10; i++) {
      h.publish(h.neutral);
      h.frame();
      expect(h.controller.grounded).toBe(true);
      expect(h.controller.position.y).toBeCloseTo(2.5, 9);
    }
    // Disconnect pemilik sesudah konsumsi: tanpa efek.
    handleGamepadDisconnect(poll, h.renderer, 0, [null, null]);
    h.frame();
    expect(h.controller.grounded).toBe(true);
    expect(h.controller.position.y).toBeCloseTo(2.5, 9);
  });

  it('latch pulsa: cancel pemilik/blur/konsol, coalesce, reconnect, held, Space (Dot PR85 loop4)', () => {
    const pulseMove = (...owners: string[]): GamepadMovement => ({
      forward: 0, right: 0, jump: false,
      jumpPulses: owners.map((owner) => ({ owner, pressId: 1 })),
      jumpHeldOwners: [],
    });
    // Negatif lewat handler produksi: pemilik disconnect
    // sebelum konsumsi -> tidak lompat; reconnect index
    // sama (publish netral) tidak menghidupkan latch
    // batal; press baru pemilik sama tetap bisa lompat.
    const owner = latchHarness();
    const ownerPoll = new GamepadPollState();
    const neutralPad = (index: number) => ({
      index, connected: true,
      buttons: Array.from({ length: 16 }, () => ({
        pressed: false, value: 0,
      })),
      axes: [0, 0, 0, 0],
    });
    owner.publish(pulseMove('Gamepad1'));
    handleGamepadDisconnect(
      ownerPoll, owner.renderer, 0, [null, neutralPad(1)]);
    owner.frame();
    expect(owner.controller.grounded).toBe(true);
    expect(owner.state.jumpPulses.size).toBe(0);
    owner.publish(owner.neutral);
    owner.frame();
    expect(owner.controller.grounded).toBe(true);
    owner.publish(pulseMove('Gamepad1'));
    owner.frame();
    expect(owner.controller.grounded).toBe(false);
    owner.land();
    // Cancel sesudah frame menangkap capture tapi sebelum
    // tick jalan (frame async): capture tidak melompat.
    const captured = latchHarness();
    captured.publish(pulseMove('Gamepad1'));
    const capturedInput = captured.call(
      'currentInput') as CharacterInput;
    expect(capturedInput.jumpPulse?.pending).toBe(true);
    captured.call('cancelJumpPulses', 'Gamepad1');
    expect(capturedInput.jumpPulse?.pending).toBe(false);
    captured.controller.advance(1 / 60, capturedInput);
    expect(captured.controller.grounded).toBe(true);
    // Capture jump ditahan+pulsa lalu disconnect/blur
    // sebelum step (frame async): level jump dibaca saat
    // tick, jadi snapshot basi tidak melompat (Sol loop4).
    const staleHeld = latchHarness();
    staleHeld.publish({
      forward: 0, right: 0, jump: true,
      jumpPulses: [{ owner: 'Gamepad1', pressId: 1 }],
      jumpHeldOwners: [{ owner: 'Gamepad1', pressId: 1 }],
    });
    const staleInput = staleHeld.call(
      'currentInput') as CharacterInput;
    expect(staleInput.jump).toBe(true);
    handleGamepadDisconnect(
      new GamepadPollState(), staleHeld.renderer, 0,
      [null, neutralPad(1)]);
    expect(staleInput.jump).toBe(false);
    expect(staleInput.jumpPulse?.pending).toBe(false);
    staleHeld.controller.advance(1 / 60, staleInput);
    expect(staleHeld.controller.grounded).toBe(true);
    // Blur (releaseKeys jalur main) dan konsol
    // (setInputSuspended) sebelum konsumsi membatalkan.
    const blurred = latchHarness();
    blurred.publish(pulseMove('Gamepad1'));
    blurred.state.spaceApprovedSeqs.add(1);
    blurred.call('releaseKeys');
    expect(blurred.state.spaceApprovedSeqs.size).toBe(0);
    blurred.publish(blurred.neutral);
    blurred.frame();
    expect(blurred.controller.grounded).toBe(true);
    const consoleH = latchHarness();
    consoleH.publish(pulseMove('Gamepad1'));
    consoleH.state.spaceApprovedSeqs.add(1);
    consoleH.call('setInputSuspended', true);
    expect(consoleH.state.spaceApprovedSeqs.size).toBe(0);
    consoleH.publish(pulseMove('Gamepad2'));
    consoleH.frame();
    expect(consoleH.controller.grounded).toBe(true);
    consoleH.call('setInputSuspended', false);
    consoleH.publish(consoleH.neutral);
    consoleH.frame();
    expect(consoleH.controller.grounded).toBe(true);
    expect(consoleH.state.jumpPulses.size).toBe(0);
    // Coalesce: banyak pulsa/pad sebelum tick = satu
    // lompat tick itu, nol lompat tick sesudah mendarat.
    const coalesced = latchHarness();
    coalesced.publish(pulseMove('Gamepad1', 'Gamepad2'));
    coalesced.publish(pulseMove('Gamepad1'));
    // Set per pemilik: pulsa berulang Gamepad1 coalesce.
    expect(coalesced.state.jumpPulses.size).toBe(2);
    coalesced.frame(0.1);
    expect(coalesced.state.jumpPulses.size).toBe(0);
    expect(coalesced.controller.grounded).toBe(false);
    coalesced.land();
    for (let i = 0; i < 10; i++) {
      coalesced.publish(coalesced.neutral);
      coalesced.frame();
      expect(coalesced.controller.grounded).toBe(true);
    }
    // Pulsa yang datang sesudah capture frame tidak ikut
    // frame itu: dikonsumsi frame berikut (buffer udara
    // kedaluwarsa sebelum mendarat, tanpa lompat kedua).
    const late = latchHarness();
    late.publish(pulseMove('Gamepad1'));
    const lateInput = late.call('currentInput') as CharacterInput;
    late.publish(pulseMove('Gamepad2'));
    late.controller.advance(1 / 60, lateInput);
    expect(late.controller.grounded).toBe(false);
    expect(late.state.jumpPulses.owners()).toEqual(['Gamepad2']);
    late.publish(late.neutral);
    late.frame();
    expect(late.state.jumpPulses.size).toBe(0);
    late.land();
    for (let i = 0; i < 10; i++) {
      late.publish(late.neutral);
      late.frame();
      expect(late.controller.grounded).toBe(true);
    }
    // Held jump tidak berubah: level ditahan melompat,
    // mendarat sambil ditahan melompat lagi, lepas lalu
    // mendarat diam. Pulsa Begin yang sama coalesce.
    const held = latchHarness();
    const heldMove: GamepadMovement = {
      forward: 0, right: 0, jump: true,
      jumpPulses: [{ owner: 'Gamepad1', pressId: 1 }],
      jumpHeldOwners: [{ owner: 'Gamepad1', pressId: 1 }],
    };
    held.publish(heldMove);
    held.frame();
    expect(held.controller.grounded).toBe(false);
    expect(held.state.jumpPulses.size).toBe(0);
    let rejumped = false;
    for (let i = 0; i < 240 && !rejumped; i++) {
      const wasGrounded = held.controller.grounded;
      held.publish({ ...heldMove, jumpPulses: [] });
      held.frame();
      if (wasGrounded && !held.controller.grounded) {
        rejumped = true;
      }
    }
    expect(rejumped).toBe(true);
    held.land();
    held.frame();
    expect(held.controller.grounded).toBe(true);
    // Space tap (audit kelas sama): ack Pass sesudah lepas
    // sebelum tick di-latch tepat satu lompat; press
    // ditahan sebelum ack tidak melompat (gate Dot 88),
    // sesudah ack Pass level+pulsa coalesce satu lompat.
    const space = latchHarness();
    space.state.spacePressSeq += 1;
    space.state.keys.add('Space');
    space.state.keys.delete('Space');
    space.call('latchKeyboardJumpPulse');
    expect(space.state.jumpPulses.owners()).toEqual(['Keyboard']);
    space.frame();
    expect(space.controller.grounded).toBe(false);
    space.land();
    space.state.spacePressSeq += 1;
    space.state.keys.add('Space');
    space.frame();
    expect(space.controller.grounded).toBe(true);
    space.call('latchKeyboardJumpPulse');
    space.frame();
    expect(space.controller.grounded).toBe(false);
    expect(space.state.jumpPulses.size).toBe(0);
    space.state.keys.delete('Space');
    space.state.spaceApprovedSeqs.delete(2);
    space.land();
    for (let i = 0; i < 10; i++) {
      space.frame();
      expect(space.controller.grounded).toBe(true);
    }
    // Identitas ack Space (Dot PR85 88): ack Pass tap A
    // yang terlambat melompat sekali walau press B kini
    // ditahan, tapi level B yang belum ter-ack tidak
    // ikut disetujui (mendarat sambil B ditahan tidak
    // melompat lagi); ack Pass B sendiri baru melompat.
    const identity = latchHarness();
    identity.state.spacePressSeq = 1;
    identity.state.keys.add('Space');
    identity.frame();
    expect(identity.controller.grounded).toBe(true);
    identity.state.keys.delete('Space');
    identity.state.spacePressSeq = 2;
    identity.state.keys.add('Space');
    identity.call('latchKeyboardJumpPulse', 1);
    expect(identity.state.jumpPulses.owners())
      .toEqual(['Keyboard']);
    expect(identity.state.spaceApprovedSeqs.size).toBe(0);
    identity.frame();
    expect(identity.controller.grounded).toBe(false);
    identity.land();
    for (let i = 0; i < 10; i++) {
      identity.frame();
      expect(identity.controller.grounded).toBe(true);
    }
    identity.call('latchKeyboardJumpPulse', 2);
    identity.frame();
    expect(identity.controller.grounded).toBe(false);
    identity.state.keys.delete('Space');
    identity.state.spaceApprovedSeqs.delete(2);
    identity.land();
    // Kebalikannya: tap A, press B ditahan dan ack Pass B
    // duluan melompat; ack Pass A yang lebih terlambat
    // tetap pulsa tap-nya sendiri tepat sekali.
    const inverse = latchHarness();
    inverse.state.spacePressSeq = 2;
    inverse.state.keys.add('Space');
    inverse.frame();
    expect(inverse.controller.grounded).toBe(true);
    inverse.call('latchKeyboardJumpPulse', 2);
    inverse.frame();
    expect(inverse.controller.grounded).toBe(false);
    inverse.state.keys.delete('Space');
    inverse.state.spaceApprovedSeqs.delete(2);
    inverse.land();
    inverse.call('latchKeyboardJumpPulse', 1);
    expect(inverse.state.jumpPulses.owners())
      .toEqual(['Keyboard']);
    inverse.frame();
    expect(inverse.controller.grounded).toBe(false);
    inverse.land();
    for (let i = 0; i < 10; i++) {
      inverse.frame();
      expect(inverse.controller.grounded).toBe(true);
    }
    // Ack Pass di antara capture dan step: frame
    // menyampaikan press sebagai level dan memensiunkan
    // entri latch press yang sama, frame berikut tidak
    // menyampaikan kedua kali sesudah lepas.
    const between = latchHarness();
    between.state.spacePressSeq = 1;
    between.state.keys.add('Space');
    const betweenInput = between.call(
      'currentInput') as CharacterInput;
    between.call('latchKeyboardJumpPulse', 1);
    expect(between.state.jumpPulses.size).toBe(1);
    between.controller.advance(1 / 60, betweenInput);
    expect(between.controller.grounded).toBe(false);
    expect(between.state.jumpPulses.size).toBe(0);
    between.state.keys.delete('Space');
    between.land();
    for (let i = 0; i < 10; i++) {
      between.frame();
      expect(between.controller.grounded).toBe(true);
    }
    // Publish gamepad terlambat sesudah capture (Sol
    // loop4): frame lama melihat level baru dan tick
    // memensiunkan pulsa press yang sama, lepas lalu
    // frame berikut tidak menyampaikan kedua kali.
    const latePad = latchHarness();
    const latePadInput = latePad.call(
      'currentInput') as CharacterInput;
    latePad.publish({
      forward: 0, right: 0, jump: true,
      jumpPulses: [{ owner: 'Gamepad1', pressId: 1 }], jumpHeldOwners: [{ owner: 'Gamepad1', pressId: 1 }],
    });
    latePad.controller.advance(0.1, latePadInput);
    expect(latePad.controller.grounded).toBe(false);
    expect(latePad.state.jumpPulses.size).toBe(0);
    latePad.publish(latePad.neutral);
    latePad.land();
    for (let i = 0; i < 10; i++) {
      latePad.publish(latePad.neutral);
      latePad.frame();
      expect(latePad.controller.grounded).toBe(true);
    }
    // Ack Pass resolve sebelum tick ditahan: hanya satu
    // entri persetujuan press itu, tick berikutnya tidak
    // menambah catatan per press (gate Dot 88 membuang
    // seen-set lama), lepas membersihkannya.
    const resolved = latchHarness();
    resolved.state.spacePressSeq = 1;
    resolved.state.keys.add('Space');
    resolved.call('latchKeyboardJumpPulse', 1);
    resolved.frame();
    expect(resolved.controller.grounded).toBe(false);
    for (let i = 0; i < 5; i++) resolved.frame();
    expect([...resolved.state.spaceApprovedSeqs]).toEqual([1]);
    resolved.state.keys.delete('Space');
    resolved.state.spaceApprovedSeqs.delete(1);
    resolved.land();
    // Repress Space tanpa tick level rendah (Sol loop4):
    // press B segar sesaat sebelum mendarat = edge buffer
    // walau agregat ditahan tidak turun; lepas B lalu ack
    // Pass-nya tidak perlu pulsa kedua.
    const repressSpace = latchHarness();
    repressSpace.state.spacePressSeq = 1;
    repressSpace.state.keys.add('Space');
    repressSpace.call('latchKeyboardJumpPulse', 1);
    repressSpace.frame();
    expect(repressSpace.controller.grounded).toBe(false);
    for (let i = 0; i < 240
      && !(repressSpace.controller.velocity.y < 0
        && repressSpace.controller.position.y < 4); i++) {
      repressSpace.frame();
    }
    expect(repressSpace.controller.grounded).toBe(false);
    repressSpace.call('resolveSpacePress', 1);
    repressSpace.state.spacePressSeq = 2;
    repressSpace.frame();
    repressSpace.state.keys.delete('Space');
    repressSpace.call('latchKeyboardJumpPulse', 2);
    // Edge belum dipersenjatai sebelum ack: pulsa ack ini
    // yang mempersenjatai buffer tick berikut.
    expect(repressSpace.state.jumpPulses.size).toBe(1);
    let repressRejump = false;
    for (let i = 0; i < 60 && !repressRejump; i++) {
      const wasGrounded = repressSpace.controller.grounded;
      repressSpace.frame();
      if (wasGrounded && !repressSpace.controller.grounded) {
        repressRejump = true;
      }
    }
    expect(repressRejump).toBe(true);
    repressSpace.land();
    // Repress Space yang resolve Sink (Sol loop4): tick
    // sebelum ack tidak mempersenjatai edge, ack Sink
    // tidak me-latch, mendarat tanpa lompat buffer.
    const sinkSpace = latchHarness();
    sinkSpace.state.spacePressSeq = 1;
    sinkSpace.state.keys.add('Space');
    sinkSpace.call('latchKeyboardJumpPulse', 1);
    sinkSpace.frame();
    for (let i = 0; i < 240
      && !(sinkSpace.controller.velocity.y < 0
        && sinkSpace.controller.position.y < 4); i++) {
      sinkSpace.frame();
    }
    sinkSpace.call('resolveSpacePress', 1);
    sinkSpace.state.spacePressSeq = 2;
    sinkSpace.frame();
    sinkSpace.state.keys.delete('Space');
    sinkSpace.call('resolveSpacePress', 2);
    expect(sinkSpace.state.jumpPulses.size).toBe(0);
    sinkSpace.land();
    for (let i = 0; i < 10; i++) {
      sinkSpace.frame();
      expect(sinkSpace.controller.grounded).toBe(true);
    }
    // Edge satu kali per frame multi-substep (Sol loop4):
    // repress ~130 ms sebelum mendarat, frame 100 ms,
    // lepas: buffer kedaluwarsa sebelum touchdown, bukan
    // diperbarui tiap substep.
    const deadline = latchHarness();
    deadline.state.spacePressSeq = 1;
    deadline.state.keys.add('Space');
    deadline.call('latchKeyboardJumpPulse', 1);
    deadline.frame();
    expect(deadline.controller.grounded).toBe(false);
    for (let i = 0; i < 240
      && !(deadline.controller.velocity.y < 0
        && deadline.controller.position.y < 8.5); i++) {
      deadline.frame();
    }
    deadline.state.spacePressSeq = 2;
    deadline.call('latchKeyboardJumpPulse', 2);
    const deadlineInput = deadline.call(
      'currentInput') as CharacterInput;
    deadline.controller.advance(0.1, deadlineInput);
    expect(deadline.controller.grounded).toBe(false);
    deadline.state.keys.delete('Space');
    deadline.land();
    for (let i = 0; i < 10; i++) {
      deadline.frame();
      expect(deadline.controller.grounded).toBe(true);
    }
    // Repress pad sama End+Begin satu terbitan (Sol
    // loop4): keanggotaan ditahan tidak berubah tapi
    // pressId baru = edge/pulsa segar sebelum mendarat.
    const repressPad = latchHarness();
    const heldPress = (pressId: number): GamepadMovement => ({
      forward: 0, right: 0, jump: true,
      jumpPulses: [{ owner: 'Gamepad1', pressId }],
      jumpHeldOwners: [{ owner: 'Gamepad1', pressId }],
    });
    repressPad.publish(heldPress(1));
    repressPad.frame();
    expect(repressPad.controller.grounded).toBe(false);
    for (let i = 0; i < 240
      && !(repressPad.controller.velocity.y < 0
        && repressPad.controller.position.y < 4); i++) {
      repressPad.publish({ ...heldPress(1), jumpPulses: [] });
      repressPad.frame();
    }
    // Capture sebelum publish repress: pulsa tidak ikut
    // capture, jadi buffer hanya dari edge pressId baru.
    const repressInput = repressPad.call(
      'currentInput') as CharacterInput;
    repressPad.publish(heldPress(2));
    repressPad.controller.advance(1 / 60, repressInput);
    expect(repressPad.state.jumpPulses.size).toBe(0);
    repressPad.publish(repressPad.neutral);
    let padRejump = false;
    for (let i = 0; i < 60 && !padRejump; i++) {
      const wasGrounded = repressPad.controller.grounded;
      repressPad.publish(repressPad.neutral);
      repressPad.frame();
      if (wasGrounded && !repressPad.controller.grounded) {
        padRejump = true;
      }
    }
    expect(padRejump).toBe(true);
    repressPad.land();
    // Space belum ter-ack, agregat rising dari rendah
    // (Sol loop4): tick sebelum Sink tidak mempersenjatai
    // buffer, mendarat tanpa lompat.
    const sinkRising = latchHarness();
    sinkRising.publish({
      forward: 0, right: 0, jump: true,
      jumpPulses: [{ owner: 'Gamepad1', pressId: 1 }],
      jumpHeldOwners: [{ owner: 'Gamepad1', pressId: 1 }],
    });
    sinkRising.frame();
    expect(sinkRising.controller.grounded).toBe(false);
    for (let i = 0; i < 240
      && !(sinkRising.controller.velocity.y < 0
        && sinkRising.controller.position.y < 4); i++) {
      sinkRising.publish(sinkRising.neutral);
      sinkRising.frame();
    }
    sinkRising.state.spacePressSeq = 1;
    sinkRising.state.keys.add('Space');
    sinkRising.frame();
    sinkRising.state.keys.delete('Space');
    sinkRising.call('resolveSpacePress', 1);
    sinkRising.land();
    for (let i = 0; i < 10; i++) {
      sinkRising.publish(sinkRising.neutral);
      sinkRising.frame();
      expect(sinkRising.controller.grounded).toBe(true);
    }
    // Ack Pass Space datang saat masih ditahan sesudah
    // tick udara (Sol loop4): pulsa ack dikonsumsi tick
    // berikut sebagai buffer, bukan dipensiunkan capture.
    const latePass = latchHarness();
    const lateHeld: GamepadMovement = {
      forward: 0, right: 0, jump: true,
      jumpPulses: [{ owner: 'Gamepad1', pressId: 1 }],
      jumpHeldOwners: [{ owner: 'Gamepad1', pressId: 1 }],
    };
    latePass.publish(lateHeld);
    latePass.frame();
    expect(latePass.controller.grounded).toBe(false);
    for (let i = 0; i < 240
      && !(latePass.controller.velocity.y < 0
        && latePass.controller.position.y < 4); i++) {
      latePass.publish({ ...lateHeld, jumpPulses: [] });
      latePass.frame();
    }
    latePass.state.spacePressSeq = 1;
    latePass.state.keys.add('Space');
    latePass.publish({ ...lateHeld, jumpPulses: [] });
    latePass.frame();
    latePass.call('latchKeyboardJumpPulse', 1);
    expect(latePass.state.jumpPulses.size).toBe(1);
    latePass.publish({ ...lateHeld, jumpPulses: [] });
    latePass.frame();
    expect(latePass.state.jumpPulses.size).toBe(0);
    latePass.state.keys.delete('Space');
    let lateRejump = false;
    for (let i = 0; i < 60 && !lateRejump; i++) {
      const wasGrounded = latePass.controller.grounded;
      latePass.publish(latePass.neutral);
      latePass.frame();
      if (wasGrounded && !latePass.controller.grounded) {
        lateRejump = true;
      }
    }
    expect(lateRejump).toBe(true);
    latePass.land();
    // Urutan async: capture frame sebelum ack Pass,
    // ack datang sebelum step saat Space masih ditahan
    // dan pad disetujui masih ditahan: tick itu
    // menyampaikan level press segar + edge buffer dan
    // memensiunkan pulsa ack-nya (gate Dot 88), buffer
    // tick itu yang melompat saat mendarat.
    const lateAsync = latchHarness();
    lateAsync.publish(lateHeld);
    lateAsync.frame();
    for (let i = 0; i < 240
      && !(lateAsync.controller.velocity.y < 0
        && lateAsync.controller.position.y < 4); i++) {
      lateAsync.publish({ ...lateHeld, jumpPulses: [] });
      lateAsync.frame();
    }
    lateAsync.state.spacePressSeq = 1;
    lateAsync.state.keys.add('Space');
    lateAsync.publish({ ...lateHeld, jumpPulses: [] });
    lateAsync.frame();
    const lateAsyncInput = lateAsync.call(
      'currentInput') as CharacterInput;
    lateAsync.call('latchKeyboardJumpPulse', 1);
    lateAsync.controller.advance(1 / 60, lateAsyncInput);
    expect(lateAsync.state.jumpPulses.size).toBe(0);
    lateAsync.state.keys.delete('Space');
    let lateAsyncRejump = false;
    for (let i = 0; i < 60 && !lateAsyncRejump; i++) {
      const wasGrounded = lateAsync.controller.grounded;
      lateAsync.publish(lateAsync.neutral);
      lateAsync.frame();
      if (wasGrounded && !lateAsync.controller.grounded) {
        lateAsyncRejump = true;
      }
    }
    expect(lateAsyncRejump).toBe(true);
    lateAsync.land();
    // Tanpa pad: ack Pass sesudah capture mempersenjatai
    // buffer lewat rising edge jumpApproved tick itu;
    // pulsa terlambat dipensiunkan, tidak memperpanjang
    // buffer melewati deadline-nya (Sol loop4).
    const lateNoPad = latchHarness();
    lateNoPad.publish(pulseMove('Gamepad1'));
    lateNoPad.frame();
    expect(lateNoPad.controller.grounded).toBe(false);
    for (let i = 0; i < 240
      && !(lateNoPad.controller.velocity.y < 0
        && lateNoPad.controller.position.y < 8.5); i++) {
      lateNoPad.publish(lateNoPad.neutral);
      lateNoPad.frame();
    }
    lateNoPad.state.spacePressSeq = 1;
    lateNoPad.state.keys.add('Space');
    lateNoPad.publish(lateNoPad.neutral);
    lateNoPad.frame();
    const lateNoPadInput = lateNoPad.call(
      'currentInput') as CharacterInput;
    lateNoPad.call('latchKeyboardJumpPulse', 1);
    lateNoPad.controller.advance(0.1, lateNoPadInput);
    expect(lateNoPad.state.jumpPulses.size).toBe(0);
    lateNoPad.state.keys.delete('Space');
    lateNoPad.land();
    for (let i = 0; i < 10; i++) {
      lateNoPad.frame();
      expect(lateNoPad.controller.grounded).toBe(true);
    }
    // Press Space sesudah capture frame netral tidak
    // masuk frame itu sebelum ack (Sol loop4): step
    // grounded sebelum Sink tidak melompat.
    const capturedNeutral = latchHarness();
    const neutralInput = capturedNeutral.call(
      'currentInput') as CharacterInput;
    capturedNeutral.state.spacePressSeq = 1;
    capturedNeutral.state.keys.add('Space');
    capturedNeutral.controller.advance(1 / 60, neutralInput);
    expect(capturedNeutral.controller.grounded).toBe(true);
    capturedNeutral.state.keys.delete('Space');
    capturedNeutral.call('resolveSpacePress', 1);
    capturedNeutral.frame();
    expect(capturedNeutral.controller.grounded).toBe(true);
    // Tap yang sama tapi ack Pass: step frame lama tidak
    // mencatat delivery, pulsa ack melompat tick berikut.
    const capturedTap = latchHarness();
    const tapInput = capturedTap.call(
      'currentInput') as CharacterInput;
    capturedTap.state.spacePressSeq = 1;
    capturedTap.state.keys.add('Space');
    capturedTap.controller.advance(1 / 60, tapInput);
    expect(capturedTap.controller.grounded).toBe(true);
    capturedTap.state.keys.delete('Space');
    capturedTap.call('latchKeyboardJumpPulse', 1);
    capturedTap.frame();
    expect(capturedTap.controller.grounded).toBe(false);
    capturedTap.land();
    // Ack Pass sebelum step frame lama, Space masih
    // ditahan: press disetujui masuk frame itu.
    const capturedPass = latchHarness();
    const passInput = capturedPass.call(
      'currentInput') as CharacterInput;
    capturedPass.state.spacePressSeq = 1;
    capturedPass.state.keys.add('Space');
    capturedPass.call('latchKeyboardJumpPulse', 1);
    capturedPass.controller.advance(1 / 60, passInput);
    expect(capturedPass.controller.grounded).toBe(false);
    capturedPass.state.keys.delete('Space');
    capturedPass.land();
    // Buffer tap segar (Sol loop4): jump ditahan dilepas
    // sesaat sebelum mendarat, tap pad lain tick yang sama
    // tetap mempersenjatai jump buffer dan melompat lagi
    // saat mendarat, walau level gabungan tidak turun.
    const buffered = latchHarness();
    const heldOnly: GamepadMovement = {
      forward: 0, right: 0, jump: true, jumpPulses: [],
      jumpHeldOwners: [{ owner: 'Gamepad1', pressId: 1 }],
    };
    buffered.publish(heldOnly);
    buffered.frame();
    expect(buffered.controller.grounded).toBe(false);
    for (let i = 0; i < 240
      && !(buffered.controller.velocity.y < 0
        && buffered.controller.position.y < 4); i++) {
      buffered.publish(heldOnly);
      buffered.frame();
    }
    expect(buffered.controller.grounded).toBe(false);
    buffered.publish(pulseMove('Gamepad2'));
    buffered.frame();
    let bufferedRejump = false;
    for (let i = 0; i < 60 && !bufferedRejump; i++) {
      const wasGrounded = buffered.controller.grounded;
      buffered.publish(buffered.neutral);
      buffered.frame();
      if (wasGrounded && !buffered.controller.grounded) {
        bufferedRejump = true;
      }
    }
    expect(bufferedRejump).toBe(true);
    buffered.land();
  });
  it('gate Space per press: capture segar sebelum ack Sink nol lompat, Pass tepat satu (Dot PR85 88 P2-1)', () => {
    const countTakeoffs = (
      h: ReturnType<typeof latchHarness>,
      frames: number,
      onTakeoff?: (count: number) => void,
    ): number => {
      let count = 0;
      for (let i = 0; i < frames; i++) {
        const wasGrounded = h.controller.grounded;
        h.frame();
        if (wasGrounded && !h.controller.grounded) {
          count += 1;
          onTakeoff?.(count);
        }
      }
      return count;
    };
    // Repro persis Dot: grounded, keydown Space, capture
    // frame SEGAR sesudah keydown tapi sebelum ack, tick
    // jalan — avatar tidak boleh takeoff duluan. Ditahan
    // banyak frame sebelum ack juga nol, lalu ack Sink
    // (jalur main: resolve + releaseKey) tetap nol.
    const sink = latchHarness();
    expect(sink.controller.grounded).toBe(true);
    const sinkSeq = sink.pressSpace();
    const freshInput = sink.call(
      'currentInput') as CharacterInput;
    expect(freshInput.jump).toBe(false);
    expect(freshInput.jumpApproved).toBe(false);
    sink.controller.advance(1 / 60, freshInput);
    expect(sink.controller.grounded).toBe(true);
    expect(sink.controller.position.y).toBeCloseTo(2.5, 9);
    expect(countTakeoffs(sink, 30)).toBe(0);
    expect(sink.controller.position.y).toBeCloseTo(2.5, 9);
    sink.call('resolveSpacePress', sinkSeq);
    sink.call('releaseKey', 'Space');
    expect(countTakeoffs(sink, 30)).toBe(0);
    sink.releaseSpace();
    // Sink lalu tekan lagi + ack Pass: tepat satu lompat,
    // dan frame sebelum ack press baru juga nol.
    const repressSeq = sink.pressSpace();
    expect(repressSeq).toBe(sinkSeq + 1);
    expect(countTakeoffs(sink, 10)).toBe(0);
    sink.call('latchKeyboardJumpPulse', repressSeq);
    expect(countTakeoffs(sink, 1)).toBe(1);
    sink.releaseSpace();
    sink.land();
    expect(countTakeoffs(sink, 30)).toBe(0);
    // Pass sesudah ditahan banyak frame: satu takeoff
    // saat ack, held re-jump sekali saat mendarat sambil
    // ditahan, lepas di udara lalu mendarat tanpa lompat
    // ketiga dari press yang sama.
    const pass = latchHarness();
    const passSeq = pass.pressSpace();
    expect(countTakeoffs(pass, 30)).toBe(0);
    pass.call('latchKeyboardJumpPulse', passSeq);
    const passTakeoffs = countTakeoffs(pass, 400, (count) => {
      if (count === 2) pass.releaseSpace();
    });
    expect(passTakeoffs).toBe(2);
    expect(pass.controller.grounded).toBe(true);
    expect(pass.state.jumpPulses.size).toBe(0);
    // Pass tiba sesudah mendarat: press di udara sebelum
    // ack tidak buffer/takeoff saat touchdown, ack Pass
    // sesudah mendarat (masih ditahan) tepat satu lompat.
    const late = latchHarness();
    const lateFirst = late.pressSpace();
    late.call('latchKeyboardJumpPulse', lateFirst);
    late.frame();
    expect(late.controller.grounded).toBe(false);
    late.releaseSpace();
    const lateSeq = late.pressSpace();
    late.land();
    expect(countTakeoffs(late, 30)).toBe(0);
    late.call('latchKeyboardJumpPulse', lateSeq);
    expect(countTakeoffs(late, 1)).toBe(1);
    late.releaseSpace();
    late.land();
    expect(countTakeoffs(late, 30)).toBe(0);
    // Varian lepas sebelum ack sesudah mendarat: pulsa
    // ack tetap tepat satu lompat tap.
    const lateTap = latchHarness();
    const tapFirst = lateTap.pressSpace();
    lateTap.call('latchKeyboardJumpPulse', tapFirst);
    lateTap.frame();
    lateTap.releaseSpace();
    const tapSeq = lateTap.pressSpace();
    lateTap.land();
    lateTap.releaseSpace();
    expect(countTakeoffs(lateTap, 10)).toBe(0);
    lateTap.call('latchKeyboardJumpPulse', tapSeq);
    expect(countTakeoffs(lateTap, 1)).toBe(1);
    lateTap.land();
    expect(countTakeoffs(lateTap, 30)).toBe(0);
    // Blur sebelum ack: releaseKeys jalur main + ack basi
    // dibuang token generasi (hanya resolve, latch tidak
    // dipanggil) = nol; press baru sesudah refocus Pass
    // melompat normal.
    const blur = latchHarness();
    const blurSeq = blur.pressSpace();
    expect(countTakeoffs(blur, 10)).toBe(0);
    blur.call('releaseKeys');
    blur.call('resolveSpacePress', blurSeq);
    expect(countTakeoffs(blur, 30)).toBe(0);
    const blurSeq2 = blur.pressSpace();
    blur.call('latchKeyboardJumpPulse', blurSeq2);
    expect(countTakeoffs(blur, 1)).toBe(1);
    blur.releaseSpace();
    blur.land();
    // Binding muncul di tengah press yang sudah Pass:
    // keputusan press itu snapshot saat Begin, held
    // re-jump press yang sama tidak dibatalkan; press
    // BERIKUTNYA yang dinilai binding baru (Sink = nol),
    // dan binding hilang lagi membuat press berikutnya
    // Pass lagi. Ack binding->keputusan dibuktikan tes
    // Luau di bawah.
    const binding = latchHarness();
    const bindSeq1 = binding.pressSpace();
    binding.call('latchKeyboardJumpPulse', bindSeq1);
    const bindingTakeoffs = countTakeoffs(
      binding, 400, (count) => {
        if (count === 2) binding.releaseSpace();
      });
    expect(bindingTakeoffs).toBe(2);
    const bindSeq2 = binding.pressSpace();
    expect(countTakeoffs(binding, 10)).toBe(0);
    binding.call('resolveSpacePress', bindSeq2);
    binding.call('releaseKey', 'Space');
    expect(countTakeoffs(binding, 30)).toBe(0);
    binding.releaseSpace();
    const bindSeq3 = binding.pressSpace();
    binding.call('latchKeyboardJumpPulse', bindSeq3);
    expect(countTakeoffs(binding, 1)).toBe(1);
    binding.releaseSpace();
    binding.land();
    // TextBox fokus: ketik Space tidak masuk keys/seq
    // renderer (form target) dan ack processed main
    // memakai spaceSeq 0, jadi resolve-nya no-op dan
    // tidak ada press avatar yang bisa melompat.
    const box = latchHarness();
    expect(box.state.spacePressSeq).toBe(0);
    expect(box.state.keys.size).toBe(0);
    box.call('resolveSpacePress', 0);
    expect(countTakeoffs(box, 30)).toBe(0);
    expect(box.state.jumpPulses.size).toBe(0);
  });

  it('ack Space: tanpa binding Pass, binding Sink muncul/hilang, TextBox processed (Dot PR85 88 P2-1)', async () => {
    const records: unknown[][] = [];
    const ctx = await contexts(records);
    await ctx.client.run(`
      local CAS = game:GetService("ContextActionService")
      local UIS = game:GetService("UserInputService")
      UIS.JumpRequest:Connect(function()
        record("jump-request")
      end)
      function bindSink()
        CAS:BindAction("SinkSpace", function(_, state)
          record("sink-action", state.Name)
          return Enum.ContextActionResult.Sink
        end, false, Enum.KeyCode.Space)
      end
      function bindPass()
        CAS:BindAction("PassSpace", function(_, state)
          record("pass-action", state.Name)
          return Enum.ContextActionResult.Pass
        end, false, Enum.KeyCode.Space)
      end
      function unbind(name) CAS:UnbindAction(name) end
    `, 'input');
    const begin = () => ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'Space', type: 'Keyboard',
    });
    const end = () => ctx.client.fireUserInput({
      phase: 'InputEnded', key: 'Space', type: 'Keyboard',
    });
    // Tanpa binding CAS sama sekali: ack Pass, lompat
    // default tetap jalan sesudah ack (gate bukan
    // mematikan lompat, hanya menunggu keputusan ini).
    expect((await begin()).gameProcessed).toBe(false);
    await end();
    expect(records).toEqual([['jump-request']]);
    // Binding Sink muncul: press berikutnya di-Sink.
    await ctx.client.run('bindSink()', 'input');
    expect((await begin()).gameProcessed).toBe(true);
    await end();
    // Binding hilang: press berikutnya Pass lagi.
    await ctx.client.run('unbind("SinkSpace")', 'input');
    expect((await begin()).gameProcessed).toBe(false);
    await end();
    // Binding Pass: tetap Pass.
    await ctx.client.run('bindPass()', 'input');
    expect((await begin()).gameProcessed).toBe(false);
    await end();
    await ctx.client.run('unbind("PassSpace")', 'input');
    // TextBox fokus (host processed=true): CAS tidak
    // dipanggil, ack processed, tidak ada JumpRequest.
    const before = records.length;
    expect((await ctx.client.fireUserInput({
      phase: 'InputBegan', key: 'Space', type: 'Keyboard',
      processed: true,
    })).gameProcessed).toBe(true);
    await end();
    expect(records.length).toBe(before);
    expect(records.filter(
      (r) => r[0] === 'jump-request')).toHaveLength(3);
  });

});
