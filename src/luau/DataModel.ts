import datamodelTemplate from './bootstrap/datamodel.luau?raw';
import {
  validateBundleSemantics,
  type PlaytestBundle,
} from '../bundle/validateBundle';
import type {
  HostFunction,
  LuauCallback,
  OutputSink,
} from './ILuauEngine';
import { Scheduler, type SchedulerStats } from './Scheduler';

/**
 * DataModel — konteks Luau hidup (T07, ADR-0007).
 *
 * Satu DataModelContext = satu Scheduler/LuauState + satu chunk
 * bootstrap DataModel murni Luau (bootstrap/datamodel.luau) yang
 * menghidrasi bundle jadi Instance tree hidup. Server dan client
 * adalah dua konteks terpisah dalam satu proses JS: tree, cache
 * require, dan state script tidak berbagi apa pun; jalur antar
 * konteks satu-satunya RemoteEvent/RemoteFunction loopback (T08,
 * ADR-0008) lewat payload JSON hasil serialisasi Luau (deep-clone,
 * Instance via instanceId). Host hanya mengantre + mengantar.
 *
 * Kenapa chunk di-generate TS: luau-web tidak menyediakan
 * loadstring di dalam Luau, dan tabel JS yang dilewatkan ke Luau
 * mengindeks array dari 0. Jadi TS menyematkan literal bundle ke
 * template bootstrap. Source ModuleScript/Script dikompilasi
 * PER-SCRIPT sebagai chunk terpisah (T11) lalu fungsi Luau-nya
 * diregistrasi ke bootstrap: syntax error satu script tercatat di
 * Output/telemetry/scriptErrors() dan tidak membunuh DataModel
 * maupun script lain. Error tak tertangani di entry script tercatat
 * di Output/scriptErrors(). Tiap invokasi script/modul menerima
 * local script/game/workspace/require/Instance/Enum sendiri.
 *
 * Host function __telemetry didaftarkan sekali saat engine dibuat
 * (env luau-web readonly sesudah create, ADR-0002) dan tidak bisa
 * ditimpa pemanggil. Akses API di luar kontrak tercatat di
 * telemetry() dan error jelas di Luau — tidak pernah diam.
 */

export type ContextName = 'server' | 'client';

/** Entri diagnostik SendNotification terproyeksi
 *  (slice75): hanya field skema dikenal; nilai
 *  non-primitif yang bocor ditandai "<tipe>". */
export interface CoreNotificationEntry {
  Title?: string;
  Text?: string;
  Icon?: string;
  Duration?: number;
  Button1?: string;
  Button2?: string;
  hasCallback?: boolean;
  [key: string]: string | number | boolean | undefined;
}

export interface TelemetryEntry {
  context: ContextName;
  tier: 2 | 3;
  api: string;
  detail: string;
}

export interface DataModelOptions {
  hostFunctions?: Record<string, HostFunction>;
  onOutput?: OutputSink;
  onTelemetry?: (entry: TelemetryEntry) => void;
  /**
   * Ukuran viewport GUI host (px CSS view player) untuk
   * AbsoluteSize/AbsolutePosition/Camera.ViewportSize (V9).
   * Default 1280x720 hanya untuk tes/headless tanpa view;
   * player selalu mengoper ukuran view sebenarnya dan
   * memperbaruinya lewat setGuiViewport saat resize.
   */
  guiViewport?: { width: number; height: number };
}

/** Kegagalan kompilasi atau error yang lolos dari entry script bundle. */
export interface ScriptError {
  phase: 'compile' | 'runtime';
  context: ContextName;
  /** ID source di bundle, termasuk ketika yang berjalan adalah clone. */
  instanceId: string;
  runContext: string;
  message: string;
}

/** Satu input fisik host -> Luau (slice18 ADR-0055). */
export interface UserInputPayload {
  phase: 'InputBegan' | 'InputEnded' | 'InputChanged'
    | 'InputCancelled';
  /** Enum.KeyCode name, '' bila bukan tombol bernama. */
  key: string;
  /** Enum.UserInputType name. */
  type: string;
  x?: number;
  y?: number;
  z?: number;
  dx?: number;
  dy?: number;
  dz?: number;
  /** Input sudah ditelan GUI/host (gameProcessedEvent). */
  processed?: boolean;
  /** Identitas sentuhan multi-touch (deterministik per pointer). */
  touchId?: string | number;
}
export interface UserInputResult {
  sunk: boolean;
  gameProcessed: boolean;
}
/** Snapshot dirty input host: cursor/capture + binding CAS. */
export interface InputSnapshot {
  seq: number;
  mouseBehavior: string;
  mouseIcon: string;
  mouseIconEnabled: boolean;
  overrideMouseIconBehavior: string;
  mouseDeltaSensitivity: number;
  modalEnabled: boolean;
  preferredInput: string;
  lastInputType: string;
  actions: Array<{
    name: string;
    priority: number;
    seq: number;
    createTouchButton: boolean;
    title: string;
    description: string;
    image: string;
    position?: [number, number, number, number];
    inputTypes: string[];
    buttonId?: string;
  }>;
  held: string[];
  gamepads: string[];
}
export interface InputCapabilities {
  TouchEnabled?: boolean;
  KeyboardEnabled?: boolean;
  MouseEnabled?: boolean;
  GamepadEnabled?: boolean;
  AccelerometerEnabled?: boolean;
  GyroscopeEnabled?: boolean;
  VREnabled?: boolean;
  OnScreenKeyboardVisible?: boolean;
}

/** Pesan Remote dari satu konteks ke konteks lain (T08). */
export interface RemoteMessage {
  from: ContextName;
  kind: 'event' | 'invoke' | 'respond' | 'respondError';
  remoteId: string;
  payloadJson: string;
  invokeId: string;
}

/**
 * Spesifikasi efek runtime (ADR-0049 + preset ADR-0056):
 * ParticleEmitter/Beam/Trail/Fire/Smoke/Sparkles
 * ter-encode datar dari Luau. Sequence warna = [time,r,g,b][];
 * sequence angka = [time,value,envelope][]. Field absen pada entry
 * yang `changed`-nya memuat key Ref berarti Ref di-set nil.
 */
export interface EffectDirtyProps {
  enabled?: boolean;
  texture?: string;
  colorSeq?: [number, number, number, number][];
  transparencySeq?: [number, number, number][];
  lightEmission?: number;
  lightInfluence?: number;
  zOffset?: number;
  brightness?: number;
  // ParticleEmitter
  rate?: number;
  lifetime?: [number, number];
  speed?: [number, number];
  spreadAngle?: [number, number];
  acceleration?: [number, number, number];
  drag?: number;
  lockedToPart?: boolean;
  velocityInheritance?: number;
  emissionDirection?: string;
  shape?: string;
  shapeStyle?: string;
  shapeInOut?: string;
  shapePartial?: number;
  sizeSeq?: [number, number, number][];
  squashSeq?: [number, number, number][];
  rotation?: [number, number];
  rotSpeed?: [number, number];
  timeScale?: number;
  flipbookLayout?: string;
  /** Jumlah Emit() terakumulasi sejak drain terakhir (bukan properti). */
  emitCount?: number;
  // Beam / Trail
  attachment0Id?: string;
  attachment1Id?: string;
  width0?: number;
  width1?: number;
  curveSize0?: number;
  curveSize1?: number;
  segments?: number;
  textureLength?: number;
  textureSpeed?: number;
  textureMode?: string;
  faceCamera?: boolean;
  trailLifetime?: number;
  minLength?: number;
  maxLength?: number;
  widthScaleSeq?: [number, number, number][];
  // Preset Fire/Smoke/Sparkles (ADR-0056). colorSeq = Color
  // (Fire/Smoke) atau SparkleColor (Sparkles); effectSize =
  // Size skalar Fire/Smoke.
  secondaryColorSeq?: [number, number, number, number][];
  heat?: number;
  effectSize?: number;
  opacity?: number;
  riseVelocity?: number;
}

/** Satu entri dirty queue world bridge (mutasi Luau ter-coalesce). */
export interface MeshDirtyProps {
  MeshId?: string;
  TextureID?: string;
  TextureId?: string;
  DoubleSided?: boolean;
  CollisionFidelity?: string;
  RenderFidelity?: string;
  MeshType?: string;
  Scale?: [number, number, number];
  Offset?: [number, number, number];
  VertexColor?: [number, number, number];
  Bevel?: number;
  Bulge?: number;
}

/** Spesifikasi Sound/SoundGroup/SoundService runtime (ADR-0051). */
export interface SoundDirtyProps {
  soundId?: string;
  volume?: number;
  playbackSpeed?: number;
  looped?: boolean;
  playing?: boolean;
  paused?: boolean;
  timePosition?: number;
  rollOffMode?: 'Inverse' | 'Linear' | 'LinearSquare' | 'InverseTapered';
  rollOffMinDistance?: number;
  rollOffMaxDistance?: number;
  /** Absen + `changed` memuat "SoundGroup" berarti di-set nil. */
  soundGroupId?: string;
  /** SoundService.RolloffScale. */
  rolloffScale?: number;
  /** Operasi berurutan dalam satu flush (Stop->Play, Playing=false). */
  commands?: string[];
}

/** Spesifikasi Animation/Animator/AnimationTrack/KeyframeSequence
 * runtime (ADR-0052). Satu snapshot datar per kelas; host merge
 * per-property dari `changed` seperti Sound. */
export interface AnimationDirtyProps {
  /** Animation.AnimationId. */
  animationId?: string;
  /** KeyframeSequence.Loop / AnimationTrack.Looped. */
  looped?: boolean;
  /** Enum.AnimationPriority (KeyframeSequence/AnimationTrack). */
  priority?: string;
  /** KeyframeSequence.AuthoredHipHeight. */
  authoredHipHeight?: number;
  /** Keyframe.Time. */
  time?: number;
  /** Pose.CFrame lokal sendi. */
  cframe?: { position: [number, number, number]; rotation: number[] };
  /** Pose.Weight. */
  weight?: number;
  /** Enum.PoseEasingStyle / PoseEasingDirection. */
  easingStyle?: string;
  easingDirection?: string;
  /** KeyframeMarker.Value. */
  value?: string;
  /** AnimationTrack: Animator pemilik (track tidak ber-Parent). */
  animatorId?: string;
  /** Revisi command absolut per record (ACK snapshot). */
  commandRevision?: number;
  /** Default Loop/Priority sumber KS saat LoadAnimation. */
  sourceLoop?: boolean;
  sourcePriority?: string;
  /** AnimationTrack: instance Animation/KeyframeSequence sumber. */
  sourceId?: string;
  sourceKind?: 'animation' | 'keyframeSequence';
  /** Ordinal load per Animator+sumber: track logis yang sama di
   * konteks server+client berbagi ordinal yang sama. */
  ordinal?: number;
  isPlaying?: boolean;
  length?: number;
  speed?: number;
  timePosition?: number;
  weightCurrent?: number;
  weightTarget?: number;
  /** Operasi berurutan satu flush: Play:fade:weight:speed,
   * Stop:fade, AdjustSpeed:speed, AdjustWeight:weight:fade,
   * Seek:time. */
  commands?: string[];
}

/** Spesifikasi constraint runtime (ADR-0053): snapshot datar
 * semua kelas constraint; host merge per-property dari `changed`.
 * Field Ref absen + `changed` memuat key berarti di-set nil. */
export interface ConstraintDirtyProps {
  enabled?: boolean;
  part0Id?: string;
  part1Id?: string;
  attachment0Id?: string;
  attachment1Id?: string;
  actuatorType?: string;
  angularActuatorType?: string;
  angularSpeed?: number;
  limitsEnabled?: boolean;
  angularLimitsEnabled?: boolean;
  lowerAngle?: number;
  upperAngle?: number;
  motorMaxTorque?: number;
  motorMaxAcceleration?: number;
  motorMaxAngularAcceleration?: number;
  motorMaxForce?: number;
  restitution?: number;
  angularRestitution?: number;
  servoMaxTorque?: number;
  servoMaxForce?: number;
  targetAngle?: number;
  targetPosition?: number;
  angularResponsiveness?: number;
  radius?: number;
  visible?: boolean;
  coils?: number;
  damping?: number;
  freeLength?: number;
  maxForce?: number;
  maxLength?: number;
  minLength?: number;
  stiffness?: number;
  thickness?: number;
  length?: number;
  winchEnabled?: boolean;
  winchForce?: number;
  winchResponsiveness?: number;
  winchSpeed?: number;
  winchTarget?: number;
  limitAngle0?: number;
  limitAngle1?: number;
  maxFrictionTorque?: number;
  twistLimitsEnabled?: boolean;
  twistLowerAngle?: number;
  twistUpperAngle?: number;
  lowerLimit?: number;
  upperLimit?: number;
  size?: number;
  speed?: number;
  inclinationAngle?: number;
  relativeTo?: string;
  torque?: [number, number, number];
}

/** Spesifikasi mover runtime (ADR-0057): BodyVelocity/
 * BodyForce/BodyGyro/BodyPosition (legacy BodyMover, tanpa
 * Enabled, frame dunia, parent BasePart) + AlignPosition/
 * AlignOrientation/LinearVelocity/AngularVelocity (Constraint
 * modern, Attachment0/1). Snapshot datar; host merge
 * per-property dari `changed`. Field Ref absen + `changed`
 * memuat key berarti di-set nil. Cap inf Roblox (MaxVelocity/
 * MaxAngularVelocity) disimpan 1e12. */
export interface MoverDirtyProps {
  enabled?: boolean;
  visible?: boolean;
  attachment0Id?: string;
  attachment1Id?: string;
  /** BodyVelocity.Velocity / target kecepatan dunia. */
  velocity?: [number, number, number];
  /** BodyForce.Force. */
  force?: [number, number, number];
  /** BodyPosition.Position / AlignPosition.Position. */
  position?: [number, number, number];
  /** BodyGyro.CFrame / AlignOrientation.CFrame. */
  cframe?: { position: [number, number, number]; rotation: number[] };
  /** Vector3 legacy (BodyVelocity/BodyPosition) atau scalar
   * modern (AlignPosition/LinearVelocity); dibedakan kelas. */
  maxForce?: [number, number, number] | number;
  /** Vector3 legacy BodyGyro atau scalar modern
   * (AlignOrientation/AngularVelocity). */
  maxTorque?: [number, number, number] | number;
  /** Gain legacy BodyVelocity/BodyGyro/BodyPosition. */
  p?: number;
  d?: number;
  /** Enum.PositionAlignmentMode/OrientationAlignmentMode. */
  mode?: string;
  maxVelocity?: number;
  maxAngularVelocity?: number;
  responsiveness?: number;
  rigidityEnabled?: boolean;
  reactionForceEnabled?: boolean;
  reactionTorqueEnabled?: boolean;
  applyAtCenterOfMass?: boolean;
  primaryAxisOnly?: boolean;
  /** Enum.AlignType. */
  alignType?: string;
  /** LinearVelocity. */
  vectorVelocity?: [number, number, number];
  planeVelocity?: [number, number];
  lineVelocity?: number;
  velocityConstraintMode?: string;
  forceLimitsEnabled?: boolean;
  forceLimitMode?: string;
  /** LinearVelocity PerAxis+Vector: cap gaya per sumbu
   * basis RelativeTo (Vector3, default 1000^3). */
  maxAxesForce?: [number, number, number];
  /** LinearVelocity PerAxis+Plane: cap gaya sepanjang
   * Primary/SecondaryTangentAxis (Vector2, default
   * 1000,1000). */
  maxPlanarAxesForce?: [number, number];
  lineDirection?: [number, number, number];
  primaryTangentAxis?: [number, number, number];
  secondaryTangentAxis?: [number, number, number];
  /** Enum.ActuatorRelativeTo (Linear/AngularVelocity). */
  relativeTo?: string;
  /** AngularVelocity.AngularVelocity. */
  angularVelocity?: [number, number, number];
}

/** Properti fisika BasePart/Workspace runtime (ADR-0053). */
export interface PhysicsDirtyProps {
  anchored?: boolean;
  massless?: boolean;
  /** AssemblyLinearVelocity / Velocity (alias legacy). */
  velocity?: [number, number, number];
  /** AssemblyAngularVelocity / RotVelocity (alias legacy). */
  angularVelocity?: [number, number, number];
  gravity?: number;
  fallenPartsDestroyHeight?: number;
}

export interface DirtyEntry {
  id: string;
  className: string;
  name: string;
  parentId: string | null;
  destroyed: boolean;
  /** Replica client dilepas karena keluar scope, bukan Destroy Luau. */
  replicaRemoved?: boolean;
  characterPart: boolean;
  /** Descendant Workspace saat drain; collider hanya bila true. */
  inWorkspace: boolean;
  /**
   * Position/CFrame benar-benar ditulis Luau pada frame ini
   * (tergabung pada entry ter-coalesce). Mutasi visual saja
   * (Transparency/Color) = false, bukan teleport HRP.
   */
  positionChanged: boolean;
  /**
   * Property yang benar-benar ditulis Luau frame ini (Dot PR#9
   * loop 2), termasuk "Parent"/"Destroyed" untuk ancestry/destroy
   * dan "CFrame" bila Position ditulis. `props` tetap membawa
   * nilai penuh konteks asal, tapi host merge per-property hanya
   * dari daftar ini: Color client saja tidak boleh menimpa
   * CFrame/Size/inWorkspace server dengan nilai basi client.
   */
  changed: string[];
  /** Entry GUI (T09): host me-refresh snapshot DOM client. */
  gui: boolean;
  props: {
    CFrame?: { position: [number, number, number]; rotation: number[] };
    Size?: [number, number, number];
    Color?: [number, number, number];
    Transparency?: number;
    LocalTransparencyModifier?: number;
    Material?: string;
    CastShadow?: boolean;
    Mesh?: MeshDirtyProps;
    CanCollide?: boolean;
    CanTouch?: boolean;
    CanQuery?: boolean;
    WalkSpeed?: number;
    JumpHeight?: number;
    Health?: number;
    /** Properti lampu lokal runtime. */
    Brightness?: number;
    Range?: number;
    Enabled?: boolean;
    Shadows?: boolean;
    Angle?: number;
    /**
     * Model.PrimaryPart runtime (V11 fix Dot PR49 loop2): id part
     * jangkar lampu di bawah Model. Absen + `changed`
     * memuat "PrimaryPart" berarti PrimaryPart di-set nil.
     */
    PrimaryPartId?: string;
    Texture?: string;
    Color3?: [number, number, number];
    Face?: string;
    ZIndex?: number;
    Rotation?: number;
    StudsPerTileU?: number;
    StudsPerTileV?: number;
    OffsetStudsU?: number;
    OffsetStudsV?: number;
    /** Lighting/Sky/Atmosphere runtime (ADR-0043). */
    ClockTime?: number;
    FogStart?: number;
    FogEnd?: number;
    GlobalShadows?: boolean;
    ShadowSoftness?: number;
    GeographicLatitude?: number;
    EnvironmentDiffuseScale?: number;
    EnvironmentSpecularScale?: number;
    Ambient?: [number, number, number];
    OutdoorAmbient?: [number, number, number];
    FogColor?: [number, number, number];
    SunAngularSize?: number;
    MoonAngularSize?: number;
    CelestialBodiesShown?: boolean;
    StarCount?: number;
    Density?: number;
    Offset?: number;
    Glare?: number;
    Haze?: number;
    AtmosphereColor?: [number, number, number];
    Decay?: [number, number, number];
    /** PostEffect anak Lighting + exposure (ADR-0044). Size efek
     *  dikirim EffectSize; props.Size berarti Vector3 part. */
    ExposureCompensation?: number;
    Contrast?: number;
    Saturation?: number;
    TintColor?: [number, number, number];
    Intensity?: number;
    EffectSize?: number;
    Threshold?: number;
    FarIntensity?: number;
    FocusDistance?: number;
    InFocusRadius?: number;
    NearIntensity?: number;
    Spread?: number;
    /** ParticleEmitter/Beam/Trail/Fire/Smoke/Sparkles (ADR-0049/0056). */
    Effect?: EffectDirtyProps;
    /** Sound/SoundGroup/SoundService runtime (ADR-0051). */
    Sound?: SoundDirtyProps;
    /** Animation/Animator/Track/Keyframe/Pose runtime (ADR-0052). */
    Animation?: AnimationDirtyProps;
    /** Constraint runtime (ADR-0053). */
    Constraint?: ConstraintDirtyProps;
    /** Mover runtime (ADR-0057). */
    Mover?: MoverDirtyProps;
    /** Fisika BasePart/Workspace runtime (ADR-0053). */
    Physics?: PhysicsDirtyProps;
    ShirtTemplate?: string;
    PantsTemplate?: string;
    Graphic?: string;
    AccessoryType?: string;
    /** Humanoid.RigType hidup (ADR-0045): 'R6' | 'R15'. */
    RigType?: string;
    /** BodyColors hidup per grup warna (Color3 sRGB + BrickColor). */
    BodyColors?: Partial<Record<string, [number, number, number]>>;
    BodyColorsBrick?: Partial<Record<string, number>>;
  };
}

/** Nilai property GUI ter-encode dari snapshot Luau (T09). */
export type GuiValue =
  | string | number | boolean
  | { __t: string; v: number[] | number | { position: number[]; rotation: number[] } }
  | { __t: 'Font'; v: { family: string; weight: string; style: string } }
  | { __enum: string }
  | { __ref: string };

/** Satu part scene ViewportFrame (ADR-0054). */
export interface ViewportPart {
  id: string;
  className: string;
  name: string;
  position: [number, number, number];
  rotation: number[];
  size: [number, number, number];
  color: [number, number, number];
  transparency: number;
  shape: string;
}

export interface ViewportScene {
  parts: ViewportPart[];
  total: number;
  truncated: boolean;
  camera: {
    id: string;
    position: [number, number, number];
    rotation: number[];
    fieldOfView: number;
  } | null;
}

export interface GuiNode {
  id: string;
  className: string;
  name: string;
  props: Record<string, GuiValue>;
  children: GuiNode[];
  adorneeId?: string;
  adorneePosition?: [number, number, number];
  adorneeSize?: [number, number, number];
  adorneeRotation?: number[];
  /**
   * Target descendant Workspace menurut konteks client (Dot PR#9
   * loop 2). false = node tetap dikirim tapi DomHud sembunyi,
   * kecuali override bridge (gerakan server) bilang sebaliknya.
   */
  adorneeInWorkspace?: boolean;
  /** Rantai ancestor adornee (ADR-0046): occlusion
   *  label DOM mengabaikan struktur milik sign sendiri. */
  adorneeAncestorIds?: string[];
  /** Scene ViewportFrame saja (ADR-0054). */
  viewport?: ViewportScene;
}

export interface GuiSnapshot {
  screen: GuiNode[];
  world: GuiNode[];
}

/**
 * Keadaan live part target Billboard/Surface dari dirty queue
 * (B1 Dot PR#9): snapshot GUI client bisa basi bila part digerakkan
 * server (tidak tereplikasi) atau tanpa mutasi GUI. WorldBridge
 * memelihara map ini dari entry dirty server+client; DomHud
 * menimpakan posisi/ukuran/rotasi terbaru dan menyembunyikan label
 * bila part keluar Workspace / destroyed.
 */
export interface GuiWorldOverride {
  position: [number, number, number];
  size: [number, number, number];
  rotation: number[];
  inWorkspace: boolean;
  destroyed: boolean;
}

/** Satu ProximityPrompt hidup dari snapshot Luau (T10). */
export interface PromptEntry {
  id: string;
  name: string;
  /** Konteks snapshot asal entry ini. */
  owner: ContextName;
  /** Part induk (jangkar posisi + eksklusi LOS). */
  parentId: string;
  position: [number, number, number];
  enabled: boolean;
  actionText: string;
  objectText: string;
  holdDuration: number;
  maxActivationDistance: number;
  requiresLineOfSight: boolean;
  keyboardKeyCode: string;
  clickablePrompt: boolean;
  exclusivity: string;
  uiOffset: [number, number];
  /** Path nama stabil (GetFullName) untuk binding proof; opsional
   *  pada entry lama/tes. */
  instancePath?: string;
}

/**
 * Pemilik prompt dari id-nya: prompt runtime ter-namespace
 * `runtime:server:N` / `runtime:client:N` (Dot PR#10 B2) hanya
 * ada di konteks pembuatnya; id lain = prompt bundle yang
 * ter-replikasi ke kedua konteks. Null = bundle.
 */
export function promptRuntimeOwner(id: string): ContextName | null {
  if (id.startsWith('runtime:server:')) return 'server';
  if (id.startsWith('runtime:client:')) return 'client';
  return null;
}

/**
 * Dua entry prompt sepakat soal field yang menentukan
 * aktivasi (Dot PR85 loop5 P2-1): izin server (Enabled/ada di
 * Workspace) saja tidak cukup — perubahan relevan pada salinan
 * client (mis. callback CAS Begin mengganti KeyboardKeyCode
 * E->F, disable, pindah parent, ubah durasi/jarak/LOS) membuat
 * pin basi. Audit field kualifikasi (loop6 P2-2): Enabled,
 * KeyboardKeyCode, HoldDuration, MaxActivationDistance,
 * RequiresLineOfSight, ClickablePrompt, Exclusivity, parent,
 * dan posisi jangkar — semuanya menentukan apakah/bagaimana
 * aktivasi yang diterima boleh selesai. Nama/teks tampilan/
 * uiOffset/instancePath tidak menentukan aktivasi; owner
 * berbeda antar salinan bundle menurut desain (id yang sama
 * sudah mengikat identitasnya). Fungsi yang sama menilai
 * salinan server vs client, entry terkini vs snapshot
 * aktivasi yang diterima di overlay, dan dispatch vs
 * snapshot itu, supaya daftar fieldnya tidak drift.
 */
export function promptActivationAgree(
  a: PromptEntry,
  b: PromptEntry,
): boolean {
  return a.enabled === b.enabled
    && a.keyboardKeyCode === b.keyboardKeyCode
    && a.holdDuration === b.holdDuration
    && a.maxActivationDistance === b.maxActivationDistance
    && a.requiresLineOfSight === b.requiresLineOfSight
    && a.clickablePrompt === b.clickablePrompt
    && a.exclusivity === b.exclusivity
    && a.parentId === b.parentId
    && a.position.every((v, i) => Math.abs(v - b.position[i]!) <= 1e-6);
}

/**
 * Fingerprint konfigurasi aktivasi yang diterima, untuk
 * cek ulang otoritas Luau tepat sebelum Triggered di-emit
 * (Dot PR85 loop7 P2-2). Fieldnya persis field kualifikasi
 * promptActivationAgree di atas — daftar yang sama dinilai
 * host antar snapshot dan otoritas saat emit, supaya tidak
 * drift. Nama/teks/uiOffset/owner/instancePath bukan
 * kualifikasi dan tidak ikut.
 */
function promptActivationFingerprintJson(entry: PromptEntry): string {
  return JSON.stringify({
    enabled: entry.enabled,
    keyboardKeyCode: entry.keyboardKeyCode,
    holdDuration: entry.holdDuration,
    maxActivationDistance: entry.maxActivationDistance,
    requiresLineOfSight: entry.requiresLineOfSight,
    clickablePrompt: entry.clickablePrompt,
    exclusivity: entry.exclusivity,
    parentId: entry.parentId,
    position: entry.position,
  });
}

/**
 * Gabung snapshot prompt server+client (Dot PR#10 B1): server
 * otoritatif untuk prompt bundle — salinan client bundle selalu
 * dibuang, jadi prompt yang server pindahkan ke storage /
 * destroy / disable tidak tetap terpilih dari salinan client
 * yang basi. Prompt runtime client (LocalScript) tetap tampil;
 * prompt runtime server datang dari snapshot server.
 *
 * `requireClientAgreement` (revalidasi replay/dispatch sesudah
 * syncReplication, Dot PR85 loop5 P2-1): prompt bundle hanya
 * lolos bila salinan client ada DAN sepakat field aktivasi —
 * sesudah replikasi, divergensi tersisa adalah perubahan lokal
 * client, jadi pin/dispatch ditolak, bukan ditutup salinan
 * server. Merge render biasa tidak memakai opsi ini: perubahan
 * server yang belum tereplikasi tetap tampil dari server (B1).
 */
export function mergePromptEntries(
  server: readonly PromptEntry[],
  client: readonly PromptEntry[],
  options: { requireClientAgreement?: boolean } = {},
): PromptEntry[] {
  const clientById = options.requireClientAgreement
    ? new Map(client.map((entry) => [entry.id, entry]))
    : null;
  const merged = server.filter((entry) => {
    if (!clientById || promptRuntimeOwner(entry.id)) return true;
    const copy = clientById.get(entry.id);
    return copy !== undefined && promptActivationAgree(entry, copy);
  });
  for (const entry of client) {
    if (promptRuntimeOwner(entry.id) === 'client') merged.push(entry);
  }
  return merged;
}

/**
 * Route Triggered prompt (B1+B2): prompt runtime hanya ke
 * konteks pemilik; prompt bundle di-revalidasi server dulu
 * (Enabled + Workspace + jangkar di firePrompt Luau) dan
 * client hanya di-fire bila server lolos — server memindahkan
 * prompt ke storage/destroy/disable di tengah hold = nol
 * Triggered di kedua konteks. TriggerEnded hanya sesudah
 * Triggered yang benar-benar terkirim.
 *
 * `accepted` = snapshot aktivasi yang diterima overlay,
 * dibawa sampai dispatch selesai (Dot PR85 loop6 P2-2):
 * konfigurasi kualifikasi terkini harus masih sepakat
 * dengannya — perubahan server yang tereplikasi sehingga
 * kedua salinan sepakat nilai baru (mis. HoldDuration
 * 0,2->1 sesudah hold selesai di overlay, sebelum dispatch)
 * tetap menolak, bukan hanya divergensi antar salinan.
 * Tanpa `accepted` (dispatch langsung/tes lama) hanya
 * kesepakatan antar salinan + revalidasi firePrompt yang
 * dinilai; jalur produksi selalu meneruskannya.
 *
 * Snapshot host saja tidak cukup (loop7 P2-2): host bundle
 * menunggu snapshot client sesudah snapshot server, dan
 * update server normal di celah itu mengubah HoldDuration
 * sementara perbandingan memakai entry lama. Karena itu
 * fingerprint konfigurasi `accepted` diteruskan ke
 * firePrompt otoritas (server bundle / konteks pemilik
 * runtime / salinan client), yang mengecek ulang field
 * kualifikasi terhadap keadaan Luau terkini dalam dispatch
 * yang sama tepat sebelum meng-emit Triggered — tidak ada
 * await antara cek dan emit di konteks itu.
 *
 * Jaminan persisnya atomik per konteks, BUKAN atomik antar
 * dua konteks bundle: perubahan sebelum cek server =
 * nol Triggered/TriggerEnded di kedua konteks; perubahan
 * salinan client sesudah server meng-emit tapi sebelum cek
 * client = Triggered+TriggerEnded server saja, client nol
 * (server yang sudah ter-emit tidak bisa ditarik). Begitu
 * juga TriggerEnded tetap dikirim ke konteks yang
 * Triggered-nya terkirim walau konfigurasi berubah
 * sesudahnya.
 */
export async function dispatchPromptTrigger(
  contexts: PlaytestContexts,
  instanceId: string,
  accepted?: PromptEntry,
): Promise<boolean> {
  if (accepted && accepted.id !== instanceId) return false;
  const owner = promptRuntimeOwner(instanceId);
  if (owner) {
    if (accepted) {
      const current = (await contexts[owner].promptSnapshot())
        .find((entry) => entry.id === instanceId);
      if (!current || !promptActivationAgree(current, accepted)) {
        return false;
      }
    }
    // Fingerprint accepted dicek ulang di konteks pemilik
    // tepat sebelum emit (loop7 P2-2): snapshot di atas
    // bisa basi oleh update normal selama await.
    const ok = await contexts[owner].firePrompt(instanceId, accepted);
    if (ok) {
      await contexts[owner].firePromptPhase(instanceId, 'TriggerEnded');
    }
    return ok;
  }
  // Salinan client harus mutakhir sebelum revalidasi (V9):
  // prompt yang server kembalikan ke Workspace di antara frame
  // tereplikasi dulu, bukan ditolak dari salinan basi.
  await contexts.syncReplication();
  // Divergensi salinan client sesudah replikasi = perubahan
  // lokal client pada field aktivasi (Dot PR85 loop5 P2-1):
  // tolak sebelum konteks mana pun di-fire, bukan hanya
  // mengandalkan izin server. Kesepakatan antar salinan
  // saja juga tidak cukup bila keduanya sudah berubah dari
  // snapshot aktivasi yang diterima (loop6 P2-2).
  const serverEntry = (await contexts.server.promptSnapshot())
    .find((entry) => entry.id === instanceId);
  const clientEntry = (await contexts.client.promptSnapshot())
    .find((entry) => entry.id === instanceId);
  if (!serverEntry || !clientEntry
    || !promptActivationAgree(serverEntry, clientEntry)
    || (accepted
      && (!promptActivationAgree(serverEntry, accepted)
        || !promptActivationAgree(clientEntry, accepted)))) {
    return false;
  }
  // Otoritas server mengecek ulang fingerprint accepted
  // tepat sebelum emit (loop7 P2-2): update server normal
  // selama host menunggu snapshot client di atas membuat
  // perbandingan entry lama tidak cukup. Gagal di sini =
  // nol Triggered/TriggerEnded kedua konteks.
  const ok = await contexts.server.firePrompt(instanceId, accepted);
  if (!ok) return false;
  // TriggerEnded hanya ke konteks yang Triggered-nya benar-benar
  // terkirim (Dot T10 nonblocking): salinan client yang gagal
  // revalidasi (mis. prompt client sudah pindah/destroy, atau
  // konfigurasinya berubah sesudah server meng-emit — batas
  // non-atomik antar konteks, loop7) tidak menerima
  // TriggerEnded yatim. Cek client juga fingerprint accepted
  // tepat sebelum emit client.
  const clientOk = await contexts.client.firePrompt(instanceId, accepted);
  await contexts.server.firePromptPhase(instanceId, 'TriggerEnded');
  if (clientOk) {
    await contexts.client.firePromptPhase(instanceId, 'TriggerEnded');
  }
  return true;
}

/** Route fase hold: runtime hanya pemilik, bundle kedua konteks. */
export async function dispatchPromptPhase(
  contexts: PlaytestContexts,
  instanceId: string,
  phase: 'PromptButtonHoldBegan' | 'PromptButtonHoldEnded',
): Promise<void> {
  const owner = promptRuntimeOwner(instanceId);
  if (owner) {
    await contexts[owner].firePromptPhase(instanceId, phase);
    return;
  }
  await contexts.server.firePromptPhase(instanceId, phase);
  await contexts.client.firePromptPhase(instanceId, phase);
}

/** Niat Humanoid:MoveTo dari Luau, disimulasikan host (T10). */
export interface MoveRequest {
  humanoidId: string;
  hrpId: string;
  modelId: string | null;
  isPlayer: boolean;
  target: [number, number, number];
  targetPartId: string | null;
  walkSpeed: number;
  position: [number, number, number];
  partIds: string[];
}

export interface AvatarState {
  rigType: string;
  walkSpeed: number;
  jumpHeight: number;
  health: number;
  hrpId: string;
  characterId: string;
  humanoidId: string;
  position: { x: number; y: number; z: number };
}

export interface DataModelSnapshot {
  context: ContextName;
  liveInstances: number;
  workspaceChildren: number;
  taggedInstances: number;
  services: string[];
}

/** Escape string jadi literal Luau (UTF-8 dipertahankan). */
function luauString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) {
      out += `\\${String(code).padStart(3, '0')}`;
    } else out += ch;
  }
  return `${out}"`;
}

function luauNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`bundle number must be finite, got ${value}`);
  }
  return String(value).replace('e+', 'e');
}

/** Serialisasi JSON bundle jadi literal tabel Luau. null -> nil. */
export function luauLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'nil';
  if (typeof value === 'string') return luauString(value);
  if (typeof value === 'number') return luauNumber(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return `{${value.map((item) => luauLiteral(item)).join(',')}}`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `[${luauString(k)}]=${luauLiteral(v)}`);
    return `{${entries.join(',')}}`;
  }
  throw new Error(`cannot serialize bundle value of type ${typeof value}`);
}

/**
 * Bungkus source script/modul jadi chunk `return function(...) ... end`
 * yang dikompilasi terpisah per script (T11). Header mode
 * --!strict/--!nonstrict/--!nocheck hanya sah di baris pertama
 * chunk; di dalam fungsi harus dibuang. Urutan argumen harus sama
 * dengan pemanggilan di datamodel.luau (runScriptRecord/requireModule).
 */
function scriptChunk(source: string): string {
  const body = source.replace(
    /^--!(?:strict|nonstrict|nocheck)[^\n]*\n?/,
    '',
  );
  return (
    'return function(script, game, workspace, require, Instance, Enum, ' +
    `Vector3, CFrame, Color3, UDim, UDim2, BrickColor, TweenInfo)\n${body}\nend`
  );
}

/** Generate chunk bootstrap DataModel untuk satu konteks. */
export function buildDataModelBootstrap(
  bundle: PlaytestBundle,
  context: ContextName,
  guiViewport: { width: number; height: number } = {
    width: 1280, height: 720,
  },
): string {
  const width = Math.max(1, Math.round(guiViewport.width) || 1280);
  const height = Math.max(1, Math.round(guiViewport.height) || 720);
  // Bundle tidak lagi disematkan ke chunk (slice90): host
  // menyerahkannya per potongan lewat __hostBundleJsonChunk.
  void bundle;
  return datamodelTemplate
    .replace('__RBXL_CONTEXT_NAME__', context)
    .replace('__RBXL_GUI_VIEWPORT_W__', String(width))
    .replace('__RBXL_GUI_VIEWPORT_H__', String(height));
}

export class DataModelContext {
  readonly context: ContextName;
  readonly scheduler: Scheduler;
  readonly #dispatch: LuauCallback;
  /** Serialisasi operasi staged: buffer stage di VM dipakai
   * bersama, urutan stage/collect tidak boleh interleaved
   * antar operasi konkuren pada konteks yang sama. */
  #stagedQueue: Promise<void> = Promise.resolve();
  readonly #telemetry: TelemetryEntry[] = [];
  readonly #scriptErrors: ScriptError[] = [];
  /** Transport Remote dipasang PlaytestContexts; konteks tunggal
   *  tanpa pasangan mengantre di outbox (tidak terkirim). */
  remoteTransport: ((message: RemoteMessage) => void) | null = null;
  /** Ada dirty Luau belum di-drain (notifikasi host __dirtyNotify);
   * bridge melewati flush antar-event bila kedua konteks bersih. */
  dirtyPending = false;
  readonly remoteOutbox: RemoteMessage[] = [];

  private constructor(
    context: ContextName,
    scheduler: Scheduler,
    dispatch: LuauCallback,
    telemetry: TelemetryEntry[],
  ) {
    this.context = context;
    this.scheduler = scheduler;
    this.#dispatch = dispatch;
    this.#telemetry = telemetry;
  }

  static async create(
    bundle: PlaytestBundle,
    context: ContextName,
    options: DataModelOptions = {},
  ): Promise<DataModelContext> {
    const errors = validateBundleSemantics(bundle, { allowAssetFallback: true });
    if (errors.length > 0) {
      throw new Error(
        `invalid bundle for DataModel (${context}): ${errors.join('; ')}`,
      );
    }
    const telemetry: TelemetryEntry[] = [];
    const registeredRunContexts = new Map<string, string>();
    const remoteBox: { ctx: DataModelContext | null } = { ctx: null };
    // Reporter hanya diberikan lewat dispatch privat, bukan global VM.
    const reportScriptRuntimeError = (instanceId: unknown, message: unknown) => {
      if (typeof instanceId !== 'string' || typeof message !== 'string') return;
      const ctx = remoteBox.ctx;
      const runContext = registeredRunContexts.get(instanceId);
      if (!ctx || runContext === undefined) return;
      ctx.#scriptErrors.push({
        phase: 'runtime', context, instanceId, runContext, message,
      });
      // Error sudah ditangkap di entry; scheduler tidak lagi mengirimnya ke Output.
      options.onOutput?.({ level: 'error', message, chunkName: instanceId });
    };
    const scheduler = await Scheduler.create({
      hostFunctions: {
        ...options.hostFunctions,
        __remoteSend: (
          kind: string,
          remoteId: string,
          payloadJson: string,
          invokeId: string,
        ) => {
          const message: RemoteMessage = {
            from: context,
            kind: kind as RemoteMessage['kind'],
            remoteId: String(remoteId),
            payloadJson: String(payloadJson),
            invokeId: String(invokeId ?? ''),
          };
          const ctx = remoteBox.ctx;
          if (ctx?.remoteTransport) ctx.remoteTransport(message);
          else ctx?.remoteOutbox.push(message);
        },
        __hostBundleJsonChunk: (() => {
          const json = JSON.stringify({
            // Pathfinding lokal (ADR-0058): heightfield terrain
            // ikut bootstrap supaya nav grid Luau membaca
            // permukaan yang sama dengan collision host.
            terrainProxy: bundle.terrainProxy ?? null,
            instances: bundle.instances,
            scripts: bundle.scripts.map(({ instanceId, runContext }) => ({
              instanceId,
              runContext,
            })),
          });
          const chunks: string[] = [];
          for (let start = 0; start < json.length;) {
            let end = Math.min(start + 50_000, json.length);
            // Jangan belah pasangan surrogate di batas potongan.
            const code = json.charCodeAt(end - 1);
            if (end < json.length && code >= 0xd800 && code <= 0xdbff) {
              end -= 1;
            }
            chunks.push(json.slice(start, end));
            start = end;
          }
          return (index: number) => chunks[index] ?? '';
        })(),
        __dirtyNotify: () => {
          const ctx = remoteBox.ctx;
          if (ctx) ctx.dirtyPending = true;
        },
        __telemetry: (tier: number, api: string, detail: string) => {
          const entry: TelemetryEntry = {
            context,
            tier: tier === 2 ? 2 : 3,
            api: String(api),
            detail: String(detail),
          };
          telemetry.push(entry);
          options.onTelemetry?.(entry);
        },
      },
      ...(options.onOutput ? { onOutput: options.onOutput } : {}),
    });
    try {
      const dispatch = await scheduler.engine.captureCallback(
        buildDataModelBootstrap(bundle, context, options.guiViewport),
        `datamodel-bootstrap-${context}`,
      );
      const [reporterBound] = await dispatch(
        'bindScriptRuntimeErrorReporter', reportScriptRuntimeError,
      );
      if (reporterBound !== true) {
        throw new Error(`failed to bind script runtime error reporter (${context})`);
      }
      const ctx = new DataModelContext(context, scheduler, dispatch, telemetry);
      remoteBox.ctx = ctx;
      // T11 isolasi per-script: compile tiap ModuleScript + script
      // konteks ini sebagai chunk terpisah. Yang gagal compile
      // (syntax error) tercatat Output (engine) + telemetry +
      // scriptErrors(), sourceFn-nya tidak terdaftar sehingga
      // dilewati runner — DataModel dan script lain tetap jalan.
      for (const script of bundle.scripts) {
        if (script.runContext !== 'module' && script.runContext !== context) {
          continue;
        }
        try {
          const fn = await scheduler.engine.compileFunction(
            scriptChunk(script.source),
            script.instanceId,
          );
          const [registered] = await dispatch('registerScriptFn', script.instanceId, fn);
          if (registered === true) {
            registeredRunContexts.set(script.instanceId, script.runContext);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          ctx.#scriptErrors.push({
            phase: 'compile',
            context,
            instanceId: script.instanceId,
            runContext: script.runContext,
            message,
          });
          const entry: TelemetryEntry = {
            context,
            tier: 3,
            api: `ScriptCompile:${script.instanceId}`,
            detail: message,
          };
          telemetry.push(entry);
          options.onTelemetry?.(entry);
        }
      }
      return ctx;
    } catch (err) {
      scheduler.destroy();
      throw err;
    }
  }

  /** Jalankan script bundle yang runContext-nya cocok konteks ini. */
  async runBundleScripts(): Promise<number> {
    const [started] = await this.#dispatch('runBundleScripts');
    return started as number;
  }

  /**
   * S3 editor: cek sintaks source script TANPA menjalankannya
   * (compile chunk yang sama seperti runner, fungsi hasil
   * compile dibuang, tidak terdaftar). Null = sintaks valid;
   * selain itu pesan error compiler Luau apa adanya. Error
   * runtime (mis. error("x")) bukan urusan cek ini.
   */
  async checkScriptSyntax(
    source: string, instanceId: string,
  ): Promise<string | null> {
    try {
      await this.scheduler.engine.compileFunction(
        scriptChunk(source), instanceId);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  /** Jalankan satu Script/LocalScript bundle berdasarkan id. */
  async runScript(instanceId: string): Promise<boolean> {
    const [started] = await this.#dispatch('runScript', instanceId);
    return started as boolean;
  }

  async snapshot(): Promise<DataModelSnapshot> {
    const [context, live, workspaceChildren, tagged, services] =
      await this.#dispatch('snapshot');
    return {
      context: context as ContextName,
      liveInstances: live as number,
      workspaceChildren: workspaceChildren as number,
      taggedInstances: tagged as number,
      services: String(services).split(','),
    };
  }

  /** Maju jam virtual konteks ini (scheduler T02 + tween T08). */
  async step(dt: number): Promise<number> {
    // Tween update sebagai raw event fase pertama step: property
    // hasil tween masuk dirty queue sebelum flush frame ini.
    await this.scheduler.fireRaw('__tweenStep', dt);
    return this.scheduler.step(dt);
  }

  /** Transport string besar byte-bounded (slice90): string
   * dispatch >~256KB merusak stack interop WASM luau-web
   * permanen. Segmen 50k code unit <=200KB UTF-8 terburuk
   * (CJK 3B/unit, pasangan surrogate 4B/2 unit), dirakit di
   * VM penerima sebelum decode; batch logis tetap utuh. */
  #withStaged<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#stagedQueue.then(run, run);
    this.#stagedQueue = result.then(
      () => undefined, () => undefined);
    return result;
  }

  async #stageJson(json: string): Promise<void> {
    // Buang sisa stage parsial operasi sebelumnya yang gagal.
    await this.#dispatch('stageReset');
    for (let start = 0; start < json.length;) {
      let end = Math.min(start + 50_000, json.length);
      const code = json.charCodeAt(end - 1);
      if (end < json.length && code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
      }
      await this.#dispatch('stageChunk', json.slice(start, end));
      start = end;
    }
    if (json.length === 0) await this.#dispatch('stageChunk', '');
  }

  async #collectStaged(): Promise<string> {
    const parts: string[] = [];
    for (;;) {
      const [segment, remaining] = await this.#dispatch('stagedChunk');
      parts.push(String(segment));
      if (!remaining) break;
    }
    return parts.join('');
  }

  /** Drain dirty queue mutasi Luau (coalesce per instance). */
  async drainDirty(): Promise<DirtyEntry[]> {
    return this.#withStaged(async () => {
    this.dirtyPending = false;
    await this.#dispatch('drainDirty');
    const entries = JSON.parse(
      await this.#collectStaged()) as DirtyEntry[];
    // JSON Luau menghilangkan field nil: instance unparented
    // datang tanpa parentId. Kontrak DirtyEntry adalah
    // string | null, jadi normalisasi di batas ini (konsumen
    // registry tidak boleh membedakan undefined vs null).
    for (const entry of entries) entry.parentId ??= null;
    return entries;
    });
  }

  /**
   * Perbarui viewport GUI host (V9): AbsoluteSize/Position dan
   * Camera.ViewportSize di Luau mengikuti ukuran view sebenarnya;
   * sinyal GetPropertyChangedSignal("AbsoluteSize") fire.
   */
  async setGuiViewport(width: number, height: number): Promise<boolean> {
    const [changed] = await this.#dispatch(
      'setGuiViewport',
      Math.max(1, Math.round(width)),
      Math.max(1, Math.round(height)),
    );
    return changed as boolean;
  }

  /** Drain entry replikasi server->client (V9, konteks server). */
  async drainReplication(): Promise<string> {
    return this.#withStaged(async () => {
      await this.#dispatch('drainReplication');
      return this.#collectStaged();
    });
  }

  /** Terapkan entry replikasi dari server (V9, konteks client).
   * Transport staged byte-bounded; apply lima fase tetap atas
   * batch logis utuh (reparent-sebelum-remove tidak terpecah). */
  async applyReplication(json: string): Promise<number> {
    if (json === '[]') return 0;
    return this.#withStaged(async () => {
      await this.#stageJson(json);
      const [applied] = await this.#dispatch(
        'applyReplication', '__staged__');
      return applied as number;
    });
  }

  /** Antar pesan Remote dari konteks lain ke konteks ini. */
  async deliverRemote(message: RemoteMessage): Promise<void> {
    if (message.kind === 'event') {
      await this.#dispatch(
        'remoteDeliver', message.remoteId, message.payloadJson, message.from,
      );
    } else if (message.kind === 'invoke') {
      await this.#dispatch(
        'remoteInvoke', message.remoteId, message.payloadJson, message.invokeId,
        message.from,
      );
    } else {
      await this.#dispatch(
        'remoteRespond', message.invokeId,
        message.kind === 'respond', message.payloadJson,
        message.remoteId, message.from,
      );
    }
  }

  async setAvatarState(x: number, y: number, z: number, yaw: number): Promise<void> {
    await this.#dispatch('setAvatarState', x, y, z, yaw);
  }

  async getAvatarState(): Promise<AvatarState> {
    const [walkSpeed, jumpHeight, health, hrpId, characterId, humanoidId, x, y, z, rigType] =
      await this.#dispatch('getAvatarState');
    return {
      rigType: (rigType as string | undefined) ?? 'R6',
      walkSpeed: walkSpeed as number,
      jumpHeight: jumpHeight as number,
      health: health as number,
      hrpId: hrpId as string,
      characterId: characterId as string,
      humanoidId: humanoidId as string,
      position: { x: x as number, y: y as number, z: z as number },
    };
  }

  async respawnCharacter(
    x: number, y: number, z: number,
  ): Promise<{ characterId: string; humanoidId: string; hrpId: string }> {
    const [characterId, humanoidId, hrpId] =
      await this.#dispatch('respawnCharacter', x, y, z);
    return {
      characterId: characterId as string,
      humanoidId: humanoidId as string,
      hrpId: hrpId as string,
    };
  }

  async fireTouched(instanceId: string, phase: 'Touched' | 'TouchEnded'): Promise<boolean> {
    const [ok] = await this.#dispatch('fireTouched', instanceId, phase);
    return ok as boolean;
  }

  /**
   * Emit Triggered di konteks ini. Dengan `accepted`,
   * fingerprint konfigurasi aktivasi yang diterima dicek
   * ulang di Luau terhadap keadaan terkini dalam dispatch
   * yang sama tepat sebelum emit (loop7 P2-2) — snapshot
   * host yang basi oleh update normal selama await tidak
   * bisa meng-emit aktivasi konfigurasi lama. Tanpa
   * `accepted` (panggil langsung/tes lama) hanya
   * revalidasi Enabled/Workspace/jangkar.
   */
  async firePrompt(
    instanceId: string,
    accepted?: PromptEntry,
  ): Promise<boolean> {
    if (accepted && accepted.id !== instanceId) return false;
    const [ok] = await this.#dispatch(
      'firePrompt', instanceId,
      accepted ? promptActivationFingerprintJson(accepted) : '',
    );
    return ok as boolean;
  }

  /** Snapshot pohon GUI client untuk renderer DOM (T09). */
  async guiSnapshot(): Promise<GuiSnapshot> {
    const [json] = await this.#dispatch('guiSnapshot');
    return JSON.parse(String(json)) as GuiSnapshot;
  }

  /** Counter kunjungan flex privat harness (Dot PR106
   *  R1 P2): bukan attribute Instance, tidak terlihat
   *  script. reset=true mengosongkan sesudah baca. */
  async flexStats(reset = false): Promise<{
    measure: number; remeasure: number;
  }> {
    const [csv] = await this.#dispatch('getFlexStats', reset ? 1 : 0);
    const [measure, remeasure] = String(csv).split(',').map(Number);
    return { measure: measure ?? 0, remeasure: remeasure ?? 0 };
  }

  /** Snapshot diagnostik SendNotification privat
   *  harness (Dot PR148 R2 P3): count/order/field
   *  terproyeksi apa adanya; bukan API publik Luau,
   *  tidak terlihat script (GetCore tetap nil). */
  async coreNotifications(): Promise<CoreNotificationEntry[]> {
    const [json] = await this.#dispatch('coreNotificationsSnapshot');
    return JSON.parse(String(json)) as CoreNotificationEntry[];
  }

  /** Atribut primitif Player konteks ini (proof HUD/prompt):
   *  snapshot read-only, nilai non-primitif dibuang di Luau. */
  async playerAttributes(): Promise<Record<string, string | number | boolean>> {
    const [json] = await this.#dispatch('playerAttributes');
    return JSON.parse(String(json)) as Record<string, string | number | boolean>;
  }

  /** Snapshot ProximityPrompt Workspace konteks ini (T10). */
  async promptSnapshot(): Promise<PromptEntry[]> {
    const [json] = await this.#dispatch('promptSnapshot');
    return JSON.parse(String(json)) as PromptEntry[];
  }

  /** Drain antrean Humanoid:MoveTo konteks ini (T10). */
  async drainMoveRequests(): Promise<MoveRequest[]> {
    const [json] = await this.#dispatch('drainMoveRequests');
    return JSON.parse(String(json)) as MoveRequest[];
  }

  /** Host selesai/gagal MoveTo -> MoveToFinished(reached) (T10). */
  async fireMoveToFinished(humanoidId: string, reached: boolean): Promise<boolean> {
    const [ok] = await this.#dispatch('fireMoveToFinished', humanoidId, reached);
    return ok as boolean;
  }

  /** Tulis posisi/yaw NPC hasil simulasi host ke Luau (T10). */
  async setNpcState(
    hrpId: string, x: number, y: number, z: number, yaw: number,
    suppressDirty: boolean,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch(
      'setNpcState', hrpId, x, y, z, yaw, suppressDirty,
    );
    return ok as boolean;
  }

  /** Fase hold prompt dari host overlay (T10). */
  async firePromptPhase(
    instanceId: string,
    phase: 'PromptButtonHoldBegan' | 'PromptButtonHoldEnded' | 'TriggerEnded',
  ): Promise<boolean> {
    const [ok] = await this.#dispatch('firePromptPhase', instanceId, phase);
    return ok as boolean;
  }

  /** Klik tombol GUI dari host DOM -> sinyal Luau client (T09). */
  async fireGuiClick(instanceId: string): Promise<boolean> {
    const [ok] = await this.#dispatch('fireGuiClick', instanceId);
    return ok as boolean;
  }

  /** TextBox editable host DOM -> Luau client (ADR-0054). */
  async fireGuiTextBox(
    instanceId: string,
    phase: 'focused' | 'text' | 'focusLost' | 'selection',
    text: string,
    enterPressed = false,
    cursor = -1,
    selection = -1,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch(
      'fireGuiTextBox', instanceId, phase, text, enterPressed,
      cursor, selection);
    return ok as boolean;
  }

  /** Scroll pengguna DOM -> CanvasPosition Luau (ADR-0054). */
  async fireGuiScroll(
    instanceId: string, x: number, y: number,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch('fireGuiScroll', instanceId, x, y);
    return ok as boolean;
  }

  /** Pointer host -> sinyal GuiObject/GuiButton (ADR-0054).
   * Down/up GuiButton juga UIS processed + tombol CAS (0055). */
  async fireGuiPointer(
    instanceId: string,
    phase: 'enter' | 'leave' | 'down' | 'up' | 'click' | 'cancel'
      | 'move' | 'wheel' | 'tap' | 'tapEnd' | 'swipe',
    inputTypeName = 'MouseButton1',
    x = 0,
    y = 0,
    pointerId = 0,
    dx = 0,
    dy = 0,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch(
      'fireGuiPointer', instanceId, phase, inputTypeName, x, y,
      pointerId, dx, dy);
    return ok as boolean;
  }

  /**
   * Input fisik host -> UserInputService + ContextActionService
   * client (slice18 ADR-0055). Bentuk payload penuh, atau
   * bentuk lama (phase, key, type, x, y) untuk pemanggil T11.
   * Return sunk/gameProcessed: host menahan prompt/avatar
   * untuk input yang di-Sink aksi prioritas lebih tinggi.
   */
  async fireUserInput(
    payload: UserInputPayload,
  ): Promise<UserInputResult>;
  async fireUserInput(
    phase: UserInputPayload['phase'],
    keyName: string,
    inputTypeName: string,
    x: number,
    y: number,
  ): Promise<UserInputResult>;
  async fireUserInput(
    payloadOrPhase: UserInputPayload | UserInputPayload['phase'],
    keyName = '',
    inputTypeName = 'Keyboard',
    x = 0,
    y = 0,
  ): Promise<UserInputResult> {
    const payload: UserInputPayload =
      typeof payloadOrPhase === 'object'
        ? payloadOrPhase
        : {
          phase: payloadOrPhase, key: keyName,
          type: inputTypeName, x, y,
        };
    const [sunk, gameProcessed] = await this.#dispatch(
      'fireUserInput', JSON.stringify(payload));
    return {
      sunk: sunk as boolean,
      gameProcessed: gameProcessed as boolean,
    };
  }

  /** Snapshot dirty input (cursor/capture/binding) host. */
  async inputSnapshot(): Promise<InputSnapshot> {
    const [json] = await this.#dispatch('inputSnapshot');
    return JSON.parse(String(json)) as InputSnapshot;
  }

  /** Kapabilitas perangkat host -> UIS read-only props. */
  async setInputCapabilities(
    capabilities: InputCapabilities,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch(
      'setInputCapabilities', JSON.stringify(capabilities));
    return ok as boolean;
  }

  /**
   * Suspend input host tanpa blur jendela (konsol
   * diagnostik buka/tutup): Cancel semua held Luau +
   * thumbstick ke nol, tanpa sinyal WindowFocus*.
   * Return jumlah entri held yang di-Cancel.
   */
  async cancelAllInput(): Promise<number> {
    const [count] = await this.#dispatch('cancelAllInput');
    return count as number;
  }

  /** Fokus jendela host: blur = Cancel semua input ditahan. */
  async setWindowFocused(focused: boolean): Promise<boolean> {
    const [ok] = await this.#dispatch('setWindowFocused', focused);
    return ok as boolean;
  }

  /** Gamepad host terhubung/putus (Enum.UserInputType name). */
  async setGamepadConnected(
    typeName: string, connected: boolean,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch(
      'setGamepadConnected', typeName, connected);
    return ok as boolean;
  }

  /** Event audio host -> Luau (ADR-0051): Loaded/Ended/DidLoop. */
  async fireSoundEvent(
    instanceId: string,
    kind: 'loaded' | 'ended' | 'didLoop' | 'unloaded',
    timeLength: number,
    loopCount = 0,
    soundId?: string,
    endPosition = 0,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch(
      'fireSoundEvent', instanceId, kind, timeLength, loopCount, soundId,
      endPosition);
    return ok as boolean;
  }

  /** Event animasi host -> Luau (ADR-0052): played/stopped/ended/
   * didLoop/keyframeReached/markerReached/sync/loaded. Payload
   * JSON supaya satu dispatch membawa seluruh state track. */
  async fireAnimationEvent(
    instanceId: string, payloadJson: string,
  ): Promise<boolean> {
    const [ok] = await this.#dispatch(
      'fireAnimationEvent', instanceId, payloadJson);
    return ok as boolean;
  }

  /** State fisika host -> Luau (ADR-0053): CFrame/velocity/massa
   * body dinamis + Current* constraint, tanpa dirty echo.
   * Transport staged byte-bounded (payload ribuan body). */
  async setPhysicsState(payloadJson: string): Promise<boolean> {
    return this.#withStaged(async () => {
      await this.#stageJson(payloadJson);
      const [ok] = await this.#dispatch('setPhysicsState', '__staged__');
      return ok as boolean;
    });
  }

  async getPropertyText(instanceId: string, property: string): Promise<string> {
    const [text] = await this.#dispatch('getPropertyText', instanceId, property);
    return String(text);
  }

  stats(): Promise<SchedulerStats> {
    return this.scheduler.stats();
  }

  /**
   * Jalankan source Luau sebagai thread task.spawn di konteks ini
   * (global game/workspace/Instance/require/Enum tersedia; local
   * `script` hanya ada di script bundle). Untuk tes/demo host.
   */
  run(source: string, chunkName: string): Promise<void> {
    return this.scheduler.run(source, chunkName);
  }

  /** Salinan daftar Missing API Telemetry konteks ini. */
  telemetry(): TelemetryEntry[] {
    return [...this.#telemetry];
  }

  /** Error compile dan error entry script bundle di konteks ini. */
  scriptErrors(): ScriptError[] {
    return [...this.#scriptErrors];
  }

  destroy(): void {
    this.scheduler.destroy();
  }
}

/**
 * Pasangan konteks server+client satu proses. step() memajukan
 * server dulu lalu client (urutan deterministik, dicatat ADR-0007).
 */
export class PlaytestContexts {
  readonly server: DataModelContext;
  readonly client: DataModelContext;
  readonly #remoteQueue: RemoteMessage[] = [];

  private constructor(server: DataModelContext, client: DataModelContext) {
    this.server = server;
    this.client = client;
    const enqueue = (message: RemoteMessage) => {
      this.#remoteQueue.push(message);
    };
    server.remoteTransport = enqueue;
    client.remoteTransport = enqueue;
  }

  /** Pesan Remote menunggu antar (diagnostik/tes). */
  get pendingRemote(): number {
    return this.#remoteQueue.length;
  }

  /**
   * Antar semua pesan Remote antre ke konteks tujuan, termasuk
   * balasan yang dihasilkan selama pengantaran (InvokeFunction
   * handler sinkron). Handler yang yield (task.wait) membalas pada
   * step berikutnya — tidak ada deadlock lintas konteks.
   */
  async deliverRemote(): Promise<number> {
    let delivered = 0;
    while (this.#remoteQueue.length > 0) {
      const message = this.#remoteQueue.shift()!;
      const target = message.from === 'server' ? this.client : this.server;
      await target.deliverRemote(message);
      delivered++;
    }
    return delivered;
  }

  static async create(
    bundle: PlaytestBundle,
    options: DataModelOptions = {},
  ): Promise<PlaytestContexts> {
    const server = await DataModelContext.create(bundle, 'server', options);
    try {
      const client = await DataModelContext.create(bundle, 'client', options);
      return new PlaytestContexts(server, client);
    } catch (err) {
      server.destroy();
      throw err;
    }
  }

  async runBundleScripts(): Promise<{ server: number; client: number }> {
    const server = await this.server.runBundleScripts();
    const client = await this.client.runBundleScripts();
    return { server, client };
  }

  /** Viewport GUI host ke kedua konteks (V9). */
  async setGuiViewport(width: number, height: number): Promise<void> {
    await this.server.setGuiViewport(width, height);
    await this.client.setGuiViewport(width, height);
  }

  /**
   * Replikasi server->client (V9): instance runtime server
   * (RemoteEvent/Folder/part/GUI PlayerGui) dan mutasi instance
   * bundle di root tereplikasi terlihat client; destroy/keluar
   * root menghapus salinan client.
   */
  async syncReplication(): Promise<number> {
    return this.client.applyReplication(
      await this.server.drainReplication(),
    );
  }

  async step(dt: number): Promise<void> {
    await this.deliverRemote();
    await this.server.step(dt);
    await this.syncReplication();
    await this.deliverRemote();
    await this.client.step(dt);
    await this.deliverRemote();
  }

  telemetry(): TelemetryEntry[] {
    return [...this.server.telemetry(), ...this.client.telemetry()];
  }

  scriptErrors(): ScriptError[] {
    return [...this.server.scriptErrors(), ...this.client.scriptErrors()];
  }

  destroy(): void {
    this.server.destroy();
    this.client.destroy();
  }
}
