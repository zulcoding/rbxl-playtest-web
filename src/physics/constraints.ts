import * as THREE from 'three';
import type { BundleInstance, PlaytestBundle } from '../bundle/validateBundle';
import type {
  ConstraintDirtyProps, DirtyEntry, MoverDirtyProps,
} from '../luau/DataModel';
import {
  cframeToMatrix4, getBoolean, getCFrame, getEnumName, getNumber,
  getVector3,
} from '../render/typed';

/**
 * Constraint physics lokal (slice16, ADR-0053).
 *
 * Solver rigid-body deterministik host untuk BasePart unanchored
 * di Workspace + WeldConstraint/HingeConstraint/SpringConstraint/
 * RopeConstraint/RodConstraint/BallSocketConstraint/
 * PrismaticConstraint/CylindricalConstraint/Torque. Waktu hanya
 * maju dari `update(dt)` (bridge frame) dalam fixed-step 1/60
 * (2 substep, iterasi posisi tetap), atau tepat 1 detik sekali
 * saat capture/proof dibekukan (`advanceCapture`) — tidak pernah
 * dari jam dinding, tidak ada RNG, urutan constraint/kontak
 * deterministik (urutan sisip + pasangan kontak terurut id).
 *
 * Model: XPBD-ish sequential scalar constraints dengan Jacobian
 * titik attachment (lever arm ikut), massa/inersia kotak dari
 * Size (densitas plastik 0,7; Massless ~0), gravitasi Workspace,
 * kontak AABB dunia (broadphase spatial hash) antar body dinamis
 * dan terhadap body anchored CanCollide. Weld adalah baris rigid
 * titik+orientasi (bukan assembly COM tergabung); AssemblyMass/
 * AssemblyRootPart dihitung dari komponen weld aktif.
 *
 * Batasan jujur: kontak AABB (part rotasi = kotak pembungkus,
 * bisa false-positive), tanpa CCD/tunneling guard selain cap
 * kecepatan, tanpa narrow-phase mesh/terrain, tanpa sleeping,
 * part karakter/NPC (Model ber-Humanoid / characterPart) tidak
 * masuk solver, CustomPhysicalProperties belum dimodelkan.
 *
 * Mover lokal (slice20, ADR-0057) masuk solver yang sama:
 * BodyVelocity/BodyForce/BodyGyro/BodyPosition (legacy
 * BodyMover: parent BasePart langsung, frame dunia, tanpa
 * Enabled; gain P/D absolut gaya/torsi per sumbu, cap
 * MaxForce/MaxTorque per komponen) + AlignPosition/
 * AlignOrientation/LinearVelocity/AngularVelocity (Constraint
 * modern Attachment0/1; servo impuls kecepatan: target Align
 * = error * Responsiveness/2 di-cap MaxVelocity/
 * MaxAngularVelocity, Linear/AngularVelocity target langsung,
 * impuls di-cap MaxForce/MaxTorque * h, reaction opsional ke
 * Attachment1). Gaya legacy ditambahkan pada fase gaya substep
 * yang sama dengan spring/torque; impuls modern diterapkan
 * sesudah gaya/gravitasi, sebelum integrasi posisi dan baris
 * XPBD constraint/kontak — satu urutan deterministik, tanpa
 * sag gravitasi buatan g*h pada servo modern.
 * Stabilitas legacy: kekakuan efektif di-cap omega <= 90 rad/s
 * (k <= m*8100, torsi <= I*8100) dan damping diperlakukan
 * implisit (skala 1/(1+h*c/m)) supaya part ringan/Massless
 * tidak meledak pada gain authored besar; cap kecepatan
 * global solver (500 linear / 100 angular) tetap berlaku.
 */

export const CONSTRAINT_CLASSES = new Set([
  'WeldConstraint', 'HingeConstraint', 'SpringConstraint',
  'RopeConstraint', 'RodConstraint', 'BallSocketConstraint',
  'PrismaticConstraint', 'CylindricalConstraint', 'Torque',
]);

export const PHYSICS_BODY_CLASSES = new Set([
  'Part', 'WedgePart', 'CornerWedgePart', 'TrussPart',
  'SpawnLocation', 'Seat', 'VehicleSeat', 'MeshPart',
  'UnionOperation', 'NegateOperation', 'IntersectOperation',
]);

export const MAX_DYNAMIC_BODIES = 512;
export const MAX_ACTIVE_CONSTRAINTS = 1024;
/** Mover lokal (ADR-0057): legacy BodyMover + Constraint modern. */
export const MOVER_CLASSES = new Set([
  'BodyVelocity', 'BodyForce', 'BodyGyro', 'BodyPosition',
  'AlignPosition', 'AlignOrientation',
  'LinearVelocity', 'AngularVelocity',
]);
export const LEGACY_MOVER_CLASSES = new Set([
  'BodyVelocity', 'BodyForce', 'BodyGyro', 'BodyPosition',
]);
export const MAX_ACTIVE_MOVERS = 1024;
/** Maju deterministik sekali saat capture/proof dibekukan. */
export const PHYSICS_CAPTURE_ADVANCE_SECONDS = 1;
const FIXED_DT = 1 / 60;
const SUBSTEPS = 2;
const ITERATIONS = 8;
const MAX_STEPS_PER_UPDATE = 4;
const DEG = Math.PI / 180;

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const finite = (v: number | undefined, fallback: number) =>
  v !== undefined && Number.isFinite(v) ? v : fallback;
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const vec3Out = (v: THREE.Vector3): [number, number, number] =>
  [round6(v.x), round6(v.y), round6(v.z)];

/** Default properti constraint terverifikasi Lune Instance.new
 * (ADR-0053). MaxForce/MotorMaxAcceleration inf di Roblox;
 * bundle JSON tidak bisa membawa inf, jadi host memakai cap
 * besar berhingga yang setara praktis. */
export const CONSTRAINT_DEFAULTS: Record<string, ConstraintDirtyProps> = {
  WeldConstraint: { enabled: true },
  HingeConstraint: {
    enabled: true, actuatorType: 'None', angularSpeed: 0,
    limitsEnabled: false, lowerAngle: -45, upperAngle: 45,
    motorMaxTorque: 0, motorMaxAcceleration: 500000,
    restitution: 0, servoMaxTorque: 0, targetAngle: 0,
    angularResponsiveness: 45, radius: 0.15, visible: false,
  },
  SpringConstraint: {
    enabled: true, coils: 3, damping: 0, freeLength: 1,
    limitsEnabled: false, maxForce: 1e12, maxLength: 5,
    minLength: 0, radius: 0.4, stiffness: 0, thickness: 0.1,
    visible: false,
  },
  RopeConstraint: {
    enabled: true, length: 5, restitution: 0, thickness: 0.1,
    visible: false, winchEnabled: false, winchForce: 10000,
    winchResponsiveness: 45, winchSpeed: 2, winchTarget: 5,
  },
  RodConstraint: {
    enabled: true, length: 5, limitAngle0: 90, limitAngle1: 90,
    limitsEnabled: false, thickness: 0.1, visible: false,
  },
  BallSocketConstraint: {
    enabled: true, limitsEnabled: false, maxFrictionTorque: 0,
    radius: 0.15, restitution: 0, twistLimitsEnabled: false,
    upperAngle: 45, twistLowerAngle: -45, twistUpperAngle: 45,
    visible: false,
  },
  PrismaticConstraint: {
    enabled: true, actuatorType: 'None', limitsEnabled: false,
    lowerLimit: 0, upperLimit: 5, motorMaxForce: 0,
    motorMaxAcceleration: 1e12, restitution: 0, servoMaxForce: 0,
    size: 0.15, speed: 0, targetPosition: 0, visible: false,
  },
  CylindricalConstraint: {
    enabled: true, actuatorType: 'None',
    angularActuatorType: 'None', angularLimitsEnabled: false,
    angularRestitution: 0, angularSpeed: 0,
    inclinationAngle: 0, limitsEnabled: false, lowerAngle: -45,
    lowerLimit: 0, motorMaxAngularAcceleration: 500000,
    motorMaxForce: 0, motorMaxTorque: 0,
    motorMaxAcceleration: 1e12, restitution: 0, servoMaxForce: 0,
    servoMaxTorque: 0, size: 0.15, speed: 0, targetAngle: 0,
    targetPosition: 0, upperAngle: 45, upperLimit: 5,
    angularResponsiveness: 45, visible: false,
  },
  Torque: {
    enabled: true, relativeTo: 'Attachment0',
    torque: [0, 0, 0], visible: false,
  },
};

/** Peta nama properti Luau -> field dirty host. */
export const CONSTRAINT_PROP_FIELDS: Record<string, keyof ConstraintDirtyProps> = {
  Enabled: 'enabled', Part0: 'part0Id', Part1: 'part1Id',
  Attachment0: 'attachment0Id', Attachment1: 'attachment1Id',
  ActuatorType: 'actuatorType',
  AngularActuatorType: 'angularActuatorType',
  AngularSpeed: 'angularSpeed', LimitsEnabled: 'limitsEnabled',
  AngularLimitsEnabled: 'angularLimitsEnabled',
  LowerAngle: 'lowerAngle', UpperAngle: 'upperAngle',
  MotorMaxTorque: 'motorMaxTorque',
  MotorMaxAcceleration: 'motorMaxAcceleration',
  MotorMaxAngularAcceleration: 'motorMaxAngularAcceleration',
  MotorMaxForce: 'motorMaxForce', Restitution: 'restitution',
  AngularRestitution: 'angularRestitution',
  ServoMaxTorque: 'servoMaxTorque', ServoMaxForce: 'servoMaxForce',
  TargetAngle: 'targetAngle', TargetPosition: 'targetPosition',
  AngularResponsiveness: 'angularResponsiveness',
  Radius: 'radius', Visible: 'visible', Coils: 'coils',
  Damping: 'damping', FreeLength: 'freeLength',
  MaxForce: 'maxForce', MaxLength: 'maxLength',
  MinLength: 'minLength', Stiffness: 'stiffness',
  Thickness: 'thickness', Length: 'length',
  WinchEnabled: 'winchEnabled', WinchForce: 'winchForce',
  WinchResponsiveness: 'winchResponsiveness',
  WinchSpeed: 'winchSpeed', WinchTarget: 'winchTarget',
  LimitAngle0: 'limitAngle0', LimitAngle1: 'limitAngle1',
  MaxFrictionTorque: 'maxFrictionTorque',
  TwistLimitsEnabled: 'twistLimitsEnabled',
  TwistLowerAngle: 'twistLowerAngle',
  TwistUpperAngle: 'twistUpperAngle',
  LowerLimit: 'lowerLimit', UpperLimit: 'upperLimit',
  Size: 'size', Speed: 'speed',
  InclinationAngle: 'inclinationAngle',
  RelativeTo: 'relativeTo', Torque: 'torque',
};

/** Default mover terverifikasi Lune Instance.new (ADR-0057).
 * Legacy BodyMover tidak punya Enabled/RelativeTo (frame dunia,
 * parent BasePart). MaxVelocity/MaxAngularVelocity inf Roblox
 * diwakili cap berhingga 1e12 (bundle JSON tanpa inf). */
export const MOVER_DEFAULTS: Record<string, MoverDirtyProps> = {
  BodyVelocity: {
    velocity: [0, 2, 0], maxForce: [4000, 4000, 4000], p: 1250,
  },
  BodyForce: { force: [0, 1, 0] },
  BodyGyro: {
    cframe: { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    maxTorque: [400000, 0, 400000], p: 3000, d: 500,
  },
  BodyPosition: {
    position: [0, 50, 0], maxForce: [4000, 4000, 4000],
    p: 10000, d: 1250,
  },
  AlignPosition: {
    enabled: true, visible: false, mode: 'TwoAttachment',
    position: [0, 0, 0], maxForce: 10000, maxVelocity: 1e12,
    responsiveness: 10, rigidityEnabled: false,
    reactionForceEnabled: false, applyAtCenterOfMass: false,
  },
  AlignOrientation: {
    enabled: true, visible: false, mode: 'TwoAttachment',
    cframe: { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    maxTorque: 10000, maxAngularVelocity: 1e12,
    responsiveness: 10, rigidityEnabled: false,
    reactionTorqueEnabled: false, primaryAxisOnly: false,
    alignType: 'AllAxes',
  },
  LinearVelocity: {
    enabled: true, visible: false,
    vectorVelocity: [0, 0, 0], planeVelocity: [0, 0],
    lineVelocity: 0, velocityConstraintMode: 'Vector',
    maxForce: 1000, maxAxesForce: [1000, 1000, 1000],
    maxPlanarAxesForce: [1000, 1000],
    forceLimitsEnabled: true,
    forceLimitMode: 'Magnitude', relativeTo: 'World',
    lineDirection: [1, 0, 0], primaryTangentAxis: [1, 0, 0],
    secondaryTangentAxis: [0, 1, 0], reactionForceEnabled: true,
  },
  AngularVelocity: {
    enabled: true, visible: false,
    angularVelocity: [0, 0, 0], maxTorque: 0,
    relativeTo: 'World', reactionTorqueEnabled: false,
  },
};

/** Peta nama properti Luau mover -> field dirty host. */
export const MOVER_PROP_FIELDS: Record<string, keyof MoverDirtyProps> = {
  Enabled: 'enabled', Visible: 'visible',
  Attachment0: 'attachment0Id', Attachment1: 'attachment1Id',
  Velocity: 'velocity', Force: 'force', Position: 'position',
  CFrame: 'cframe', MaxForce: 'maxForce', MaxTorque: 'maxTorque',
  P: 'p', D: 'd', Mode: 'mode',
  MaxVelocity: 'maxVelocity',
  MaxAngularVelocity: 'maxAngularVelocity',
  Responsiveness: 'responsiveness',
  RigidityEnabled: 'rigidityEnabled',
  ReactionForceEnabled: 'reactionForceEnabled',
  ReactionTorqueEnabled: 'reactionTorqueEnabled',
  ApplyAtCenterOfMass: 'applyAtCenterOfMass',
  PrimaryAxisOnly: 'primaryAxisOnly', AlignType: 'alignType',
  VectorVelocity: 'vectorVelocity',
  PlaneVelocity: 'planeVelocity', LineVelocity: 'lineVelocity',
  VelocityConstraintMode: 'velocityConstraintMode',
  MaxAxesForce: 'maxAxesForce',
  MaxPlanarAxesForce: 'maxPlanarAxesForce',
  ForceLimitsEnabled: 'forceLimitsEnabled',
  ForceLimitMode: 'forceLimitMode',
  LineDirection: 'lineDirection',
  PrimaryTangentAxis: 'primaryTangentAxis',
  SecondaryTangentAxis: 'secondaryTangentAxis',
  RelativeTo: 'relativeTo', AngularVelocity: 'angularVelocity',
};

interface Body {
  id: string;
  className: string;
  name: string;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  prevPosition: THREE.Vector3;
  prevQuaternion: THREE.Quaternion;
  size: THREE.Vector3;
  anchored: boolean;
  canCollide: boolean;
  massless: boolean;
  characterPart: boolean;
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  force: THREE.Vector3;
  torqueAccum: THREE.Vector3;
  fallen: boolean;
  /** Dinamis efektif sesudah cap/exclusion/ancestry. */
  dynamic: boolean;
  capped: boolean;
}

interface AttachmentState {
  id: string;
  name: string;
  localPosition: THREE.Vector3;
  localQuaternion: THREE.Quaternion;
}

interface ConstraintState {
  id: string;
  className: string;
  name: string;
  props: ConstraintDirtyProps;
  active: boolean;
  warning: string | null;
  /** Relatif weld/prismatic saat binding (inv(T0)*T1). */
  bindPosition: THREE.Vector3 | null;
  bindQuaternion: THREE.Quaternion | null;
  winchLength: number;
  currentAngle: number;
  currentPosition: number;
  currentLength: number;
  /** Kecepatan dampak masuk limit sebelum solve (restitusi). */
  impactLinear: number;
  impactAngular: number;
  /** Akumulasi impuls motor/servo satu fixed-step (cap total). */
  impulseLinear: number;
  impulseAngular: number;
}

interface MoverState {
  id: string;
  className: string;
  name: string;
  props: MoverDirtyProps;
  active: boolean;
  warning: string | null;
  /** Gaya/torsi terakhir yang diterapkan solver (stats/proof). */
  lastForce: THREE.Vector3;
  lastTorque: THREE.Vector3;
}

export interface PhysicsSyncBody {
  id: string;
  /** Absen pada entry metadata-saja (pose-independent, Dot
   * PR83): Mass/AssemblyMass/AssemblyRootPart/velocity segar
   * tanpa menimpa CFrame Luau member anchored/terpisah. */
  position?: [number, number, number];
  rotation?: number[];
  velocity: [number, number, number];
  angularVelocity: [number, number, number];
  mass: number;
  assemblyMass: number;
  assemblyRootId: string;
  fallen: boolean;
}

export interface PhysicsSyncConstraint {
  id: string;
  currentAngle: number;
  currentPosition: number;
  currentLength: number;
}

export interface PhysicsSync {
  bodies: PhysicsSyncBody[];
  constraints: PhysicsSyncConstraint[];
}

export interface PhysicsStats {
  bodies: number;
  dynamicBodies: number;
  cappedBodies: number;
  constraints: number;
  activeConstraints: number;
  invalidConstraints: number;
  steps: number;
  simTime: number;
  captureFrozen: boolean;
  captureAdvanced: boolean;
  gravity: number;
  bodyList: {
    id: string; name: string; className: string;
    position: [number, number, number];
    velocity: [number, number, number];
    angularVelocity: [number, number, number];
    anchored: boolean; dynamic: boolean; assemblyMass: number;
  }[];
  constraintList: {
    id: string; name: string; className: string; active: boolean;
    warning: string | null; currentAngle: number;
    currentPosition: number; currentLength: number;
  }[];
  /** Mover lokal (ADR-0057). */
  movers: number;
  activeMovers: number;
  invalidMovers: number;
  moverList: {
    id: string; name: string; className: string; active: boolean;
    warning: string | null;
    force: [number, number, number];
    torque: [number, number, number];
  }[];
}

export interface PhysicsOptions {
  /** Accounting report scene: bucket selalu nonRendered;
   * null = instance hilang (destroy runtime). */
  onAccount?: (id: string, className: string,
    bucket: 'nonRendered' | null, warning: string | null) => void;
  /** Tulis transform body dinamis ke proxy Three (scene). */
  onTransform?: (id: string, position: THREE.Vector3,
    quaternion: THREE.Quaternion) => void;
}

function refId(inst: BundleInstance, name: string): string | undefined {
  const value = inst.properties?.[name] as
    { $type?: unknown; value?: unknown } | undefined;
  return value?.$type === 'Ref' && typeof value.value === 'string'
    ? value.value : undefined;
}

function propsFromInstance(inst: BundleInstance): ConstraintDirtyProps {
  const props: ConstraintDirtyProps = {
    ...(CONSTRAINT_DEFAULTS[inst.className] ?? { enabled: true }),
  };
  const num = (name: string, field: keyof ConstraintDirtyProps) => {
    const value = getNumber(inst, name);
    if (value !== null) (props as Record<string, unknown>)[field] = value;
  };
  const bool = (name: string, field: keyof ConstraintDirtyProps) => {
    const value = getBoolean(inst, name);
    if (value !== null) (props as Record<string, unknown>)[field] = value;
  };
  const enm = (name: string, field: keyof ConstraintDirtyProps) => {
    const value = getEnumName(inst, name);
    if (value !== null) (props as Record<string, unknown>)[field] = value;
  };
  for (const [name, field] of Object.entries(CONSTRAINT_PROP_FIELDS)) {
    if (name === 'Part0' || name === 'Part1'
      || name === 'Attachment0' || name === 'Attachment1') {
      const id = refId(inst, name);
      if (id) (props as Record<string, unknown>)[field] = id;
    } else if (name === 'Torque') {
      const v = getVector3(inst, 'Torque');
      if (v) props.torque = [v.x, v.y, v.z];
    } else if (name === 'ActuatorType' || name === 'AngularActuatorType'
      || name === 'RelativeTo') enm(name, field);
    else if (typeof (CONSTRAINT_DEFAULTS[inst.className] ?? {})[field]
      === 'boolean') bool(name, field);
    else num(name, field);
  }
  return props;
}

function sanitizeProps(props: ConstraintDirtyProps): void {
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      // inf sah untuk cap gaya/akselerasi: cap besar berhingga.
      (props as Record<string, unknown>)[key] =
        value === Infinity ? 1e12 : value === -Infinity ? -1e12 : 0;
    }
  }
  // Panjang/limit raksasa authored tidak boleh menggeser body
  // ke koordinat yang membuat broadphase grid tidak terminasi
  // (Sol review P1): clamp ke rentang dunia yang masuk akal.
  for (const key of [
    'length', 'freeLength', 'minLength', 'maxLength',
    'lowerLimit', 'upperLimit', 'targetPosition', 'winchTarget',
    'radius', 'size', 'thickness',
  ] as const) {
    const v = props[key];
    if (typeof v === 'number') props[key] = clamp(v, -10000, 10000);
  }
  for (const key of [
    'lowerAngle', 'upperAngle', 'targetAngle', 'limitAngle0',
    'limitAngle1', 'twistLowerAngle', 'twistUpperAngle',
    'inclinationAngle',
  ] as const) {
    const v = props[key];
    if (typeof v === 'number') props[key] = clamp(v, -36000, 36000);
  }
  if (props.torque) {
    props.torque = props.torque.map((n) =>
      Number.isFinite(n) ? clamp(n, -1e9, 1e9) : 0) as
      [number, number, number];
  }
}

function moverPropsFromInstance(inst: BundleInstance): MoverDirtyProps {
  const defaults = MOVER_DEFAULTS[inst.className] ?? {};
  const props: MoverDirtyProps = structuredClone(defaults);
  for (const [name, field] of Object.entries(MOVER_PROP_FIELDS)) {
    if (!(field in defaults) && name !== 'Attachment0'
      && name !== 'Attachment1') continue;
    const target = props as Record<string, unknown>;
    if (name === 'Attachment0' || name === 'Attachment1') {
      const id = refId(inst, name);
      if (id) target[field] = id;
    } else if (name === 'CFrame') {
      const cf = getCFrame(inst, 'CFrame');
      if (cf) props.cframe = cf;
    } else if (name === 'PlaneVelocity'
      || name === 'MaxPlanarAxesForce') {
      const raw = inst.properties?.[name] as
        { $type?: unknown; value?: unknown } | undefined;
      if (raw?.$type === 'Vector2' && Array.isArray(raw.value)
        && raw.value.length === 2
        && raw.value.every((n) => typeof n === 'number'
          && Number.isFinite(n))) {
        target[field] = raw.value as [number, number];
      }
    } else if (Array.isArray(defaults[field])) {
      const v = getVector3(inst, name);
      if (v) target[field] = [v.x, v.y, v.z];
    } else if (typeof defaults[field] === 'boolean') {
      const v = getBoolean(inst, name);
      if (v !== null) target[field] = v;
    } else if (typeof defaults[field] === 'string') {
      const v = getEnumName(inst, name);
      if (v !== null) target[field] = v;
    } else {
      const v = getNumber(inst, name);
      if (v !== null) target[field] = v;
    }
  }
  return props;
}

/** Clamp authored mover ke rentang solver aman: nilai raksasa/
 * non-finite tidak boleh membuat gaya/posisi non-finite.
 * Cap inf sah (MaxVelocity dsb.) menjadi 1e12. */
function sanitizeMoverProps(props: MoverDirtyProps): void {
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      (props as Record<string, unknown>)[key] =
        value === Infinity ? 1e12 : value === -Infinity ? -1e12 : 0;
    }
  }
  const vec = (value: [number, number, number] | undefined,
    limit: number) => value?.map((n) =>
    Number.isFinite(n) ? clamp(n, -limit, limit) : 0) as
    [number, number, number] | undefined;
  const assign = (
    key: 'velocity' | 'vectorVelocity' | 'angularVelocity'
      | 'force' | 'position' | 'lineDirection'
      | 'primaryTangentAxis' | 'secondaryTangentAxis',
    limit: number,
  ) => {
    const value = vec(props[key], limit);
    if (value) props[key] = value;
  };
  assign('velocity', 500);
  assign('vectorVelocity', 500);
  assign('angularVelocity', 100);
  assign('force', 1e9);
  assign('position', 1e6);
  assign('lineDirection', 1e6);
  assign('primaryTangentAxis', 1e6);
  assign('secondaryTangentAxis', 1e6);
  // Cap per sumbu: komponen inf authored = cap raksasa 1e12
  // (bukan 0); NaN = 0 (sumbu itu tidak digerakkan).
  const capVec = (value: number[] | undefined) =>
    value?.map((n) => n === Infinity ? 1e12
      : n === -Infinity ? -1e12
        : Number.isFinite(n) ? clamp(n, -1e12, 1e12) : 0);
  if (Array.isArray(props.maxForce)) {
    props.maxForce = capVec(props.maxForce) as
      [number, number, number];
  } else if (typeof props.maxForce === 'number') {
    props.maxForce = clamp(props.maxForce, -1e12, 1e12);
  }
  if (Array.isArray(props.maxTorque)) {
    props.maxTorque = capVec(props.maxTorque) as
      [number, number, number];
  } else if (typeof props.maxTorque === 'number') {
    props.maxTorque = clamp(props.maxTorque, -1e12, 1e12);
  }
  if (props.maxAxesForce) {
    props.maxAxesForce = capVec(props.maxAxesForce) as
      [number, number, number];
  }
  if (props.maxPlanarAxesForce) {
    props.maxPlanarAxesForce = capVec(
      props.maxPlanarAxesForce) as [number, number];
  }
  if (props.planeVelocity) {
    props.planeVelocity = props.planeVelocity.map((n) =>
      Number.isFinite(n) ? clamp(n, -500, 500) : 0) as
      [number, number];
  }
  if (props.lineVelocity !== undefined) {
    props.lineVelocity = clamp(props.lineVelocity, -500, 500);
  }
  if (props.p !== undefined) props.p = clamp(props.p, -1e9, 1e9);
  if (props.d !== undefined) props.d = clamp(props.d, -1e9, 1e9);
  if (props.responsiveness !== undefined) {
    props.responsiveness = clamp(props.responsiveness, 0, 1000);
  }
  if (props.maxVelocity !== undefined) {
    props.maxVelocity = clamp(props.maxVelocity, 0, 1e12);
  }
  if (props.maxAngularVelocity !== undefined) {
    props.maxAngularVelocity = clamp(
      props.maxAngularVelocity, 0, 1e12);
  }
  if (props.cframe) {
    const rotation = props.cframe.rotation;
    if (!Array.isArray(rotation) || rotation.length !== 9
      || !rotation.every(Number.isFinite)) {
      props.cframe = {
        position: [0, 0, 0],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      };
    } else {
      props.cframe = {
        position: vec(props.cframe.position, 1e6) ?? [0, 0, 0],
        rotation: rotation.map((n) => clamp(n, -2, 2)),
      };
    }
  }
}

export class ConstraintPhysics {
  private readonly parents = new Map<string, string | null>();
  private readonly classById = new Map<string, string>();
  private readonly bodies = new Map<string, Body>();
  private readonly attachments = new Map<string, AttachmentState>();
  private readonly constraints = new Map<string, ConstraintState>();
  private readonly movers = new Map<string, MoverState>();
  /** Model id yang punya anak Humanoid (rig karakter/NPC). */
  private readonly humanoidParents = new Set<string>();
  private readonly humanoidParentOf = new Map<string, string | null>();
  private workspaceId: string | null = null;
  private gravity = 196.2;
  private fallenHeight = -500;
  private accumulator = 0;
  private steps = 0;
  private cachedContactPairs: [Body, Body][] | null = null;
  private assemblyCache = new Map<string, Body[]>();
  private simTime = 0;
  private captureFrozen = false;
  private captureAdvanced = false;
  private disposed = false;
  private readonly syncBodies = new Set<string>();
  /** Antre metadata assembly terpisah dari pose (Dot PR83):
   * member lama+baru/anchored/terpisah tidak boleh menunggu
   * emitTransform body dinamis untuk readback segar. */
  private readonly syncMetadata = new Set<string>();
  /** Signature metadata terakhir yang benar-benar ter-drain ke
   * Luau per body; selisihnya yang diantrekan ulang. */
  private readonly publishedMetadata = new Map<string, string>();
  private readonly assemblyMetadataCache =
    new WeakMap<Body[], { assemblyMass: number; rootId: string }>();
  private readonly syncConstraints = new Set<string>();
  private readonly accounted = new Map<string, string | null>();

  constructor(bundle: PlaytestBundle, private options: PhysicsOptions = {}) {
    for (const inst of bundle.instances) {
      this.parents.set(inst.id, inst.parentId);
      this.classById.set(inst.id, inst.className);
      if (inst.className === 'Workspace') {
        this.workspaceId = inst.id;
        this.gravity = getNumber(inst, 'Gravity') ?? this.gravity;
        this.fallenHeight = getNumber(inst, 'FallenPartsDestroyHeight')
          ?? this.fallenHeight;
      }
      if (inst.className === 'Humanoid') {
        this.humanoidParentOf.set(inst.id, inst.parentId);
        if (inst.parentId) this.humanoidParents.add(inst.parentId);
      }
    }
    for (const inst of bundle.instances) {
      if (PHYSICS_BODY_CLASSES.has(inst.className)) {
        this.bodies.set(inst.id, this.bodyFromInstance(inst));
      } else if (inst.className === 'Attachment') {
        this.attachments.set(inst.id, {
          id: inst.id, name: inst.name,
          ...this.attachmentLocal(inst),
        });
      } else if (CONSTRAINT_CLASSES.has(inst.className)) {
        const props = propsFromInstance(inst);
        sanitizeProps(props);
        this.constraints.set(inst.id, {
          id: inst.id, className: inst.className, name: inst.name,
          props, active: false, warning: null,
          bindPosition: null, bindQuaternion: null,
          winchLength: props.length ?? 5,
          currentAngle: 0, currentPosition: 0, currentLength: 0,
          impactLinear: 0, impactAngular: 0,
          impulseLinear: 0, impulseAngular: 0,
        });
      } else if (MOVER_CLASSES.has(inst.className)) {
        const props = moverPropsFromInstance(inst);
        sanitizeMoverProps(props);
        this.movers.set(inst.id, {
          id: inst.id, className: inst.className, name: inst.name,
          props, active: false, warning: null,
          lastForce: new THREE.Vector3(),
          lastTorque: new THREE.Vector3(),
        });
      }
    }
    this.refresh();
    for (const state of this.constraints.values()) this.account(state);
    for (const state of this.movers.values()) this.accountMover(state);
    this.measureAll();
    // Publikasi awal Mass/AssemblyRootPart/Current* ke Luau
    // termasuk body anchored yang tidak pernah bergerak.
    for (const body of this.bodies.values()) this.syncBodies.add(body.id);
    for (const state of this.constraints.values()) {
      this.syncConstraints.add(state.id);
    }
  }

  private attachmentLocal(inst: BundleInstance): {
    localPosition: THREE.Vector3; localQuaternion: THREE.Quaternion;
  } {
    const cf = getCFrame(inst);
    if (cf) {
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      cframeToMatrix4(cf).decompose(
        position, quaternion, new THREE.Vector3());
      return { localPosition: position, localQuaternion: quaternion };
    }
    return {
      localPosition: getVector3(inst, 'Position') ?? new THREE.Vector3(),
      localQuaternion: new THREE.Quaternion(),
    };
  }

  private bodyFromInstance(inst: BundleInstance): Body {
    const cf = getCFrame(inst);
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    if (cf) {
      cframeToMatrix4(cf).decompose(
        position, quaternion, new THREE.Vector3());
    } else {
      position.copy(getVector3(inst, 'Position') ?? new THREE.Vector3());
    }
    const size = getVector3(inst, 'Size') ?? new THREE.Vector3(2, 2, 2);
    size.set(
      clamp(Math.abs(size.x) || 0.05, 0.05, 2048),
      clamp(Math.abs(size.y) || 0.05, 0.05, 2048),
      clamp(Math.abs(size.z) || 0.05, 0.05, 2048));
    return {
      id: inst.id, className: inst.className, name: inst.name,
      position, quaternion,
      prevPosition: position.clone(), prevQuaternion: quaternion.clone(),
      size,
      anchored: getBoolean(inst, 'Anchored') ?? false,
      canCollide: getBoolean(inst, 'CanCollide') ?? true,
      massless: getBoolean(inst, 'Massless') ?? false,
      characterPart: false,
      velocity: getVector3(inst, 'AssemblyLinearVelocity')
        ?? getVector3(inst, 'Velocity') ?? new THREE.Vector3(),
      angularVelocity: getVector3(inst, 'AssemblyAngularVelocity')
        ?? getVector3(inst, 'RotVelocity') ?? new THREE.Vector3(),
      force: new THREE.Vector3(), torqueAccum: new THREE.Vector3(),
      fallen: false, dynamic: false, capped: false,
    };
  }

  private account(state: ConstraintState): void {
    const warning = state.active ? null : state.warning;
    if (this.accounted.has(state.id)
      && this.accounted.get(state.id) === warning) return;
    this.accounted.set(state.id, warning);
    this.options.onAccount?.(state.id, state.className,
      'nonRendered', warning);
  }

  private accountMover(state: MoverState): void {
    const warning = state.active ? null : state.warning;
    if (this.accounted.has(state.id)
      && this.accounted.get(state.id) === warning) return;
    this.accounted.set(state.id, warning);
    this.options.onAccount?.(state.id, state.className,
      'nonRendered', warning);
  }

  private inWorkspace(id: string): boolean {
    if (!this.workspaceId) return true;
    const seen = new Set<string>();
    let cursor: string | null = id;
    while (cursor !== null && !seen.has(cursor)) {
      if (cursor === this.workspaceId) return true;
      seen.add(cursor);
      cursor = this.parents.get(cursor) ?? null;
    }
    return false;
  }

  private isCharacterBody(body: Body): boolean {
    if (body.characterPart) return true;
    const seen = new Set<string>();
    let cursor: string | null = body.id;
    while (cursor !== null && !seen.has(cursor)) {
      if (this.humanoidParents.has(cursor)) return true;
      seen.add(cursor);
      cursor = this.parents.get(cursor) ?? null;
    }
    return false;
  }

  /** Massa kotak densitas plastik; Massless ~nol. */
  massOf(body: Body): number {
    if (body.massless) return 0.01;
    const volume = body.size.x * body.size.y * body.size.z;
    return clamp(volume * 0.7, 0.01, 1e7);
  }

  private inverseMass(body: Body): number {
    return body.dynamic ? 1 / this.massOf(body) : 0;
  }

  private inverseInertiaLocal(body: Body): THREE.Vector3 {
    if (!body.dynamic) return new THREE.Vector3();
    const m = this.massOf(body);
    const { x, y, z } = body.size;
    const ix = Math.max(m / 12 * (y * y + z * z), 1e-6);
    const iy = Math.max(m / 12 * (x * x + z * z), 1e-6);
    const iz = Math.max(m / 12 * (x * x + y * y), 1e-6);
    return new THREE.Vector3(1 / ix, 1 / iy, 1 / iz);
  }

  private applyInverseInertia(
    body: Body, worldVector: THREE.Vector3,
  ): THREE.Vector3 {
    if (!body.dynamic) return new THREE.Vector3();
    const inv = this.inverseInertiaLocal(body);
    const local = worldVector.clone()
      .applyQuaternion(body.quaternion.clone().invert());
    local.set(local.x * inv.x, local.y * inv.y, local.z * inv.z);
    return local.applyQuaternion(body.quaternion);
  }

  /** Resolve attachment -> body + transform lokal terhadap body
   * (rantai Attachment bersarang dikomposisi). Null bila parent
   * bukan BasePart/Attachment atau body tidak dikenal. */
  private resolveAttachment(id: string | undefined): {
    body: Body; localPosition: THREE.Vector3;
    localQuaternion: THREE.Quaternion;
  } | null {
    if (!id) return null;
    let position = new THREE.Vector3();
    let quaternion = new THREE.Quaternion();
    let cursor: string | null = id;
    const seen = new Set<string>();
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor);
      const att = this.attachments.get(cursor);
      if (!att) break;
      position = att.localPosition.clone()
        .add(position.clone().applyQuaternion(att.localQuaternion));
      quaternion = att.localQuaternion.clone().multiply(quaternion);
      cursor = this.parents.get(cursor) ?? null;
      const body = cursor ? this.bodies.get(cursor) : undefined;
      if (body) {
        return { body, localPosition: position, localQuaternion: quaternion };
      }
    }
    return null;
  }

  private attachmentWorld(id: string | undefined): {
    body: Body; position: THREE.Vector3;
    quaternion: THREE.Quaternion;
  } | null {
    const resolved = this.resolveAttachment(id);
    if (!resolved) return null;
    const { body } = resolved;
    return {
      body,
      position: body.position.clone().add(resolved.localPosition.clone()
        .applyQuaternion(body.quaternion)),
      quaternion: body.quaternion.clone()
        .multiply(resolved.localQuaternion),
    };
  }

  /** Endpoint constraint: weld dari Part0/Part1, lain Attachment. */
  private endpoints(state: ConstraintState): {
    a: { body: Body; position: THREE.Vector3; quaternion: THREE.Quaternion };
    b: { body: Body; position: THREE.Vector3; quaternion: THREE.Quaternion } | null;
  } | null {
    if (state.className === 'WeldConstraint') {
      const a = state.props.part0Id
        ? this.bodies.get(state.props.part0Id) : undefined;
      const b = state.props.part1Id
        ? this.bodies.get(state.props.part1Id) : undefined;
      if (!a || !b) return null;
      return {
        a: { body: a, position: a.position.clone(), quaternion: a.quaternion.clone() },
        b: { body: b, position: b.position.clone(), quaternion: b.quaternion.clone() },
      };
    }
    const a = this.attachmentWorld(state.props.attachment0Id);
    if (!a) return null;
    if (state.className === 'Torque') {
      // Attachment1 hanya frame referensi RelativeTo (opsional).
      const b = state.props.relativeTo === 'Attachment1'
        ? this.attachmentWorld(state.props.attachment1Id) : null;
      if (state.props.relativeTo === 'Attachment1' && !b) return null;
      return { a, b };
    }
    const b = this.attachmentWorld(state.props.attachment1Id);
    if (!b) return null;
    return { a, b };
  }

  /** Nilai ulang dynamic/cap + validitas constraint. Dipanggil
   * sesudah seed dan tiap batch dirty. */
  private refresh(): void {
    this.assemblyCache.clear();
    let dynamicCount = 0;
    for (const body of this.bodies.values()) {
      const eligible = !body.anchored && !body.fallen
        && this.inWorkspace(body.id) && !this.isCharacterBody(body);
      body.capped = eligible && dynamicCount >= MAX_DYNAMIC_BODIES;
      body.dynamic = eligible && !body.capped;
      if (body.dynamic) dynamicCount++;
      if (!body.dynamic) {
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
      }
    }
    let activeCount = 0;
    for (const state of this.constraints.values()) {
      const wasActive = state.active;
      let warning: string | null = null;
      if (state.props.enabled === false) {
        warning = 'constraint-disabled';
      } else if (!this.inWorkspace(state.id)) {
        warning = 'constraint-outside-workspace';
      } else {
        const ends = this.endpoints(state);
        if (!ends) warning = 'constraint-invalid-endpoint';
        else if (ends.b && ends.a.body === ends.b.body
          && state.className !== 'Torque') {
          warning = 'constraint-same-body';
        } else if (this.isCharacterBody(ends.a.body)
          || (ends.b && this.isCharacterBody(ends.b.body)
            && state.className !== 'Torque')) {
          warning = 'constraint-character-endpoint';
        } else if (!this.inWorkspace(ends.a.body.id)
          || (ends.b && !this.inWorkspace(ends.b.body.id)
            && state.className !== 'Torque')) {
          warning = 'constraint-endpoint-outside-workspace';
        } else if (ends.a.body.fallen
          || (ends.b?.body.fallen && state.className !== 'Torque')) {
          warning = 'constraint-endpoint-fallen';
        } else if (ends.a.body.capped
          || (ends.b?.body.capped && state.className !== 'Torque')) {
          // Endpoint capped = inverse mass nol; joint aktif akan
          // diam-diam menjadi anchor (Sol review). Nonaktifkan
          // eksplisit sampai slot cap bebas.
          warning = 'constraint-cap';
        } else if (activeCount >= MAX_ACTIVE_CONSTRAINTS) {
          warning = 'constraint-cap';
        }
      }
      state.warning = warning;
      state.active = warning === null;
      if (wasActive !== state.active) {
        // Invalidasi/aktivasi: Current* harus diterbitkan ulang
        // ke Luau, bukan nilai basi (Sol review).
        this.syncConstraints.add(state.id);
      }
      if (state.active) {
        activeCount++;
        if (!wasActive) this.bind(state);
      } else if (state.className === 'WeldConstraint'
        || state.className === 'PrismaticConstraint') {
        // Binding basi tidak boleh hidup lagi saat re-enable
        // dengan endpoint/pose berbeda: capture ulang di bind().
        if (warning === 'constraint-disabled'
          || warning === 'constraint-invalid-endpoint') {
          state.bindPosition = null;
          state.bindQuaternion = null;
        }
      }
    }
    // Mover (ADR-0057): validitas target + cap aktif.
    let activeMovers = 0;
    for (const state of this.movers.values()) {
      let warning: string | null = null;
      if (!LEGACY_MOVER_CLASSES.has(state.className)
        && state.props.enabled === false) {
        warning = 'mover-disabled';
      } else if (!this.inWorkspace(state.id)) {
        warning = 'mover-outside-workspace';
      } else {
        const target = this.moverTarget(state);
        if (!target) {
          warning = LEGACY_MOVER_CLASSES.has(state.className)
            ? 'mover-invalid-parent' : 'mover-invalid-endpoint';
        } else if (this.isCharacterBody(target.body)
          || (target.other && this.isCharacterBody(target.other)
            && this.moverReaction(state))) {
          warning = 'mover-character-endpoint';
        } else if (!this.inWorkspace(target.body.id)
          || (target.other && !this.inWorkspace(target.other.id)
            && this.moverNeedsOther(state))) {
          warning = 'mover-endpoint-outside-workspace';
        } else if (target.body.fallen
          || (target.other?.fallen && this.moverNeedsOther(state))) {
          warning = 'mover-endpoint-fallen';
        } else if (target.body.capped
          || (target.other?.capped && this.moverReaction(state))) {
          warning = 'mover-cap';
        } else if (activeMovers >= MAX_ACTIVE_MOVERS) {
          warning = 'mover-cap';
        }
      }
      state.warning = warning;
      state.active = warning === null;
      if (state.active) activeMovers++;
      else {
        state.lastForce.set(0, 0, 0);
        state.lastTorque.set(0, 0, 0);
      }
    }
  }

  /** Reaction ke Attachment1 benar-benar diterapkan? */
  private moverReaction(state: MoverState): boolean {
    if (state.className === 'AlignPosition'
      || state.className === 'LinearVelocity') {
      return state.props.reactionForceEnabled === true;
    }
    if (state.className === 'AlignOrientation'
      || state.className === 'AngularVelocity') {
      return state.props.reactionTorqueEnabled === true;
    }
    return false;
  }

  /** Attachment1 wajib ter-resolve untuk mode/frame ini? */
  private moverNeedsOther(state: MoverState): boolean {
    if (state.className === 'AlignPosition'
      || state.className === 'AlignOrientation') {
      return state.props.mode !== 'OneAttachment';
    }
    if (state.className === 'LinearVelocity'
      || state.className === 'AngularVelocity') {
      return state.props.relativeTo === 'Attachment1';
    }
    return false;
  }

  /** Target mover: body utama + titik/frame Attachment0,
   * body Attachment1 (bila ter-resolve). Legacy: parent harus
   * BasePart langsung (semantik BodyMover Roblox). */
  private moverTarget(state: MoverState): {
    body: Body;
    point: THREE.Vector3;
    quaternion: THREE.Quaternion;
    other: Body | null;
    otherPoint: THREE.Vector3 | null;
    otherQuaternion: THREE.Quaternion | null;
  } | null {
    if (LEGACY_MOVER_CLASSES.has(state.className)) {
      const parentId = this.parents.get(state.id);
      const body = parentId ? this.bodies.get(parentId) : undefined;
      if (!body) return null;
      return {
        body, point: body.position.clone(),
        quaternion: body.quaternion.clone(),
        other: null, otherPoint: null, otherQuaternion: null,
      };
    }
    const a = this.attachmentWorld(state.props.attachment0Id);
    if (!a) return null;
    const b = this.attachmentWorld(state.props.attachment1Id);
    if (this.moverNeedsOther(state) && !b) return null;
    return {
      body: a.body, point: a.position, quaternion: a.quaternion,
      other: b?.body ?? null,
      otherPoint: b?.position ?? null,
      otherQuaternion: b?.quaternion ?? null,
    };
  }

  /** Capture relatif weld/prismatic saat binding aktif. */
  private bind(state: ConstraintState): void {
    if (state.bindQuaternion) return;
    const ends = this.endpoints(state);
    if (!ends?.b) return;
    if (state.className === 'WeldConstraint') {
      const invA = ends.a.quaternion.clone().invert();
      state.bindQuaternion = invA.multiply(ends.b.quaternion);
      state.bindPosition = ends.b.position.clone()
        .sub(ends.a.position)
        .applyQuaternion(ends.a.quaternion.clone().invert());
    } else if (state.className === 'PrismaticConstraint') {
      // Baris orientasi bekerja di body space, jadi binding juga
      // body space (bukan attachment frame) — attachment lokal
      // berotasi tidak boleh memutar body dua kali.
      state.bindQuaternion = ends.a.body.quaternion.clone().invert()
        .multiply(ends.b.body.quaternion);
      state.bindPosition = null;
    }
    state.winchLength = state.props.length ?? state.winchLength;
  }

  private pruneSubtree(rootId: string): void {
    const doomed = [rootId];
    for (let i = 0; i < doomed.length; i++) {
      for (const [id, parentId] of this.parents) {
        if (parentId === doomed[i] && !doomed.includes(id)) {
          doomed.push(id);
        }
      }
    }
    for (const id of doomed) {
      this.bodies.delete(id);
      this.attachments.delete(id);
      const state = this.constraints.get(id);
      if (state) {
        this.constraints.delete(id);
        this.accounted.delete(id);
        this.options.onAccount?.(id, state.className, null, null);
      }
      const mover = this.movers.get(id);
      if (mover) {
        this.movers.delete(id);
        this.accounted.delete(id);
        this.options.onAccount?.(id, mover.className, null, null);
      }
      const humanoidParent = this.humanoidParentOf.get(id);
      if (humanoidParent !== undefined) {
        this.humanoidParentOf.delete(id);
        if (humanoidParent
          && ![...this.humanoidParentOf.values()]
            .includes(humanoidParent)) {
          this.humanoidParents.delete(humanoidParent);
        }
      }
      this.parents.delete(id);
      this.classById.delete(id);
      this.syncBodies.delete(id);
      this.syncMetadata.delete(id);
      this.publishedMetadata.delete(id);
      this.syncConstraints.delete(id);
    }
  }

  /** Terapkan dirty Luau per-property (merge dari `changed`).
   * Entry server+client untuk id sama: nilai terakhir menang per
   * properti, sama seperti registry visual; otoritas fisika satu
   * solver host ini (tidak ada solver kedua per konteks). */
  applyDirty(entries: readonly DirtyEntry[]): void {
    if (this.disposed || entries.length === 0) return;
    const teleported = new Set<string>();
    // Velocity assembly diterapkan SESUDAH refresh topologi
    // batch ini: weld yang di-disable/dibuat dalam flush yang
    // sama tidak boleh memakai graf lama (Sol review).
    const pendingVelocity: {
      body: Body;
      velocity: THREE.Vector3 | null;
      angularVelocity: THREE.Vector3 | null;
    }[] = [];
    for (const entry of entries) {
      if (entry.destroyed) {
        this.pruneSubtree(entry.id);
        continue;
      }
      const changed = entry.changed ? new Set(entry.changed) : null;
      const applies = (key: string) => changed === null || changed.has(key);
      const isNew = !this.classById.has(entry.id);
      if (isNew || applies('Parent')) {
        this.parents.set(entry.id, entry.parentId);
      }
      this.classById.set(entry.id, entry.className);
      if (entry.className === 'Workspace') {
        this.workspaceId = entry.id;
        if (applies('Gravity') && entry.props.Physics?.gravity !== undefined) {
          this.gravity = clamp(entry.props.Physics.gravity, -1000, 1000);
        }
        if (applies('FallenPartsDestroyHeight')
          && entry.props.Physics?.fallenPartsDestroyHeight !== undefined) {
          this.fallenHeight = entry.props.Physics.fallenPartsDestroyHeight;
        }
        continue;
      }
      if (entry.className === 'Humanoid') {
        const oldParent = this.humanoidParentOf.get(entry.id);
        if (isNew || applies('Parent')) {
          if (oldParent && oldParent !== entry.parentId
            && ![...this.humanoidParentOf.entries()]
              .some(([id, p]) => id !== entry.id && p === oldParent)) {
            this.humanoidParents.delete(oldParent);
          }
          this.humanoidParentOf.set(entry.id, entry.parentId);
          if (entry.parentId) this.humanoidParents.add(entry.parentId);
        }
        continue;
      }
      if (PHYSICS_BODY_CLASSES.has(entry.className)) {
        let body = this.bodies.get(entry.id);
        if (!body) {
          body = {
            id: entry.id, className: entry.className, name: entry.name,
            position: new THREE.Vector3(),
            quaternion: new THREE.Quaternion(),
            prevPosition: new THREE.Vector3(),
            prevQuaternion: new THREE.Quaternion(),
            size: new THREE.Vector3(2, 2, 2),
            anchored: false, canCollide: true, massless: false,
            characterPart: entry.characterPart,
            velocity: new THREE.Vector3(),
            angularVelocity: new THREE.Vector3(),
            force: new THREE.Vector3(), torqueAccum: new THREE.Vector3(),
            fallen: false, dynamic: false, capped: false,
          };
          this.bodies.set(entry.id, body);
        }
        body.name = entry.name;
        if (entry.characterPart) body.characterPart = true;
        const props = entry.props;
        if (props.CFrame && (applies('CFrame') || isNew)) {
          const position = new THREE.Vector3();
          const quaternion = new THREE.Quaternion();
          cframeToMatrix4(props.CFrame).decompose(
            position, quaternion, new THREE.Vector3());
          if (position.length() < 1e7
            && [position.x, position.y, position.z]
              .every(Number.isFinite)) {
            body.position.copy(position);
            body.quaternion.copy(quaternion).normalize();
            body.prevPosition.copy(position);
            body.prevQuaternion.copy(body.quaternion);
            teleported.add(entry.id);
            // Position edit (bukan CFrame murni) pada member weld
            // memindah member + memperbarui offset weld; CFrame
            // edit menggerakkan assembly lewat baris weld.
            if (changed?.has('Position')) {
              for (const state of this.constraints.values()) {
                if (state.className === 'WeldConstraint'
                  && (state.props.part0Id === entry.id
                    || state.props.part1Id === entry.id)) {
                  state.bindPosition = null;
                  state.bindQuaternion = null;
                }
              }
            }
          }
        }
        if (props.Size && (applies('Size') || isNew)) {
          body.size.set(
            clamp(Math.abs(props.Size[0]) || 0.05, 0.05, 2048),
            clamp(Math.abs(props.Size[1]) || 0.05, 0.05, 2048),
            clamp(Math.abs(props.Size[2]) || 0.05, 0.05, 2048));
        }
        const phys = props.Physics;
        if (phys) {
          if (phys.anchored !== undefined
            && (applies('Anchored') || isNew)) {
            body.anchored = phys.anchored;
            if (body.anchored) {
              body.velocity.set(0, 0, 0);
              body.angularVelocity.set(0, 0, 0);
            }
          }
          if (phys.massless !== undefined
            && (applies('Massless') || isNew)) {
            body.massless = phys.massless;
          }
          const wantVelocity = phys.velocity
            && (applies('AssemblyLinearVelocity')
              || applies('Velocity'));
          const wantAngular = phys.angularVelocity
            && (applies('AssemblyAngularVelocity')
              || applies('RotVelocity'));
          if (wantVelocity || wantAngular) {
            pendingVelocity.push({
              body,
              velocity: wantVelocity
                ? new THREE.Vector3(...phys.velocity!) : null,
              angularVelocity: wantAngular
                ? new THREE.Vector3(...phys.angularVelocity!) : null,
            });
          }
        }
        if (props.CanCollide !== undefined
          && (applies('CanCollide') || isNew)) {
          body.canCollide = props.CanCollide;
        }
        continue;
      }
      if (entry.className === 'Attachment') {
        let att = this.attachments.get(entry.id);
        if (!att) {
          att = {
            id: entry.id, name: entry.name,
            localPosition: new THREE.Vector3(),
            localQuaternion: new THREE.Quaternion(),
          };
          this.attachments.set(entry.id, att);
        }
        att.name = entry.name;
        if (entry.props.CFrame && (applies('CFrame')
          || applies('Position') || isNew)) {
          cframeToMatrix4(entry.props.CFrame).decompose(
            att.localPosition, att.localQuaternion,
            new THREE.Vector3());
          att.localQuaternion.normalize();
        }
        continue;
      }
      if (CONSTRAINT_CLASSES.has(entry.className)) {
        let state = this.constraints.get(entry.id);
        if (!state) {
          state = {
            id: entry.id, className: entry.className, name: entry.name,
            props: { ...(CONSTRAINT_DEFAULTS[entry.className]
              ?? { enabled: true }) },
            active: false, warning: null,
            bindPosition: null, bindQuaternion: null,
            winchLength: 5, currentAngle: 0, currentPosition: 0,
            currentLength: 0, impactLinear: 0, impactAngular: 0,
            impulseLinear: 0, impulseAngular: 0,
          };
          this.constraints.set(entry.id, state);
        }
        state.name = entry.name;
        const incoming = entry.props.Constraint ?? {};
        for (const [name, field] of Object.entries(
          CONSTRAINT_PROP_FIELDS)) {
          if (!applies(name) && !isNew) continue;
          const value = incoming[field];
          if (value === undefined) {
            // Ref di-set nil: field absen + changed memuat key.
            if (field === 'part0Id' || field === 'part1Id'
              || field === 'attachment0Id'
              || field === 'attachment1Id') {
              delete state.props[field];
              state.bindPosition = null;
              state.bindQuaternion = null;
            }
            continue;
          }
          if ((field === 'part0Id' || field === 'part1Id'
            || field === 'attachment0Id' || field === 'attachment1Id')
            && state.props[field] !== value) {
            state.bindPosition = null;
            state.bindQuaternion = null;
          }
          (state.props as Record<string, unknown>)[field] = value;
        }
        sanitizeProps(state.props);
        continue;
      }
      if (MOVER_CLASSES.has(entry.className)) {
        let state = this.movers.get(entry.id);
        if (!state) {
          state = {
            id: entry.id, className: entry.className, name: entry.name,
            props: structuredClone(
              MOVER_DEFAULTS[entry.className] ?? {}),
            active: false, warning: null,
            lastForce: new THREE.Vector3(),
            lastTorque: new THREE.Vector3(),
          };
          this.movers.set(entry.id, state);
        }
        state.name = entry.name;
        const incoming = entry.props.Mover ?? {};
        for (const [name, field] of Object.entries(
          MOVER_PROP_FIELDS)) {
          if (!applies(name) && !isNew) continue;
          const value = incoming[field];
          if (value === undefined) {
            if (field === 'attachment0Id'
              || field === 'attachment1Id') {
              delete state.props[field];
            }
            continue;
          }
          (state.props as Record<string, unknown>)[field] =
            structuredClone(value);
        }
        sanitizeMoverProps(state.props);
        continue;
      }
    }
    this.refresh();
    for (const pending of pendingVelocity) {
      if (this.bodies.get(pending.body.id) === pending.body) {
        this.setAssemblyVelocity(pending.body, pending.velocity,
          pending.angularVelocity);
      }
    }
    for (const state of this.constraints.values()) this.account(state);
    for (const state of this.movers.values()) this.accountMover(state);
    this.measureAll();
    for (const id of teleported) {
      const body = this.bodies.get(id);
      if (body?.dynamic) this.emitTransform(body);
    }
    this.queueMetadataChanges();
  }

  /** Metadata assembly satu body: massa sendiri, massa komponen
   * weld aktif, root (member anchored pertama, else id terkecil).
   * Jumlah/root di-cache per array komponen agar antre metadata
   * assembly besar tidak O(n^2). */
  private assemblyMetadata(body: Body): {
    mass: number; assemblyMass: number; rootId: string;
  } {
    const assembly = this.assemblyOf(body);
    let cached = this.assemblyMetadataCache.get(assembly);
    if (!cached) {
      const root = assembly.find((b) => b.anchored)
        ?? [...assembly].sort((a, b) => a.id < b.id ? -1 : 1)[0]!;
      cached = {
        assemblyMass: assembly.reduce(
          (sum, b) => sum + this.massOf(b), 0),
        rootId: root.id,
      };
      this.assemblyMetadataCache.set(assembly, cached);
    }
    return {
      mass: this.massOf(body),
      assemblyMass: cached.assemblyMass,
      rootId: cached.rootId,
    };
  }

  private metadataSignature(body: Body): string {
    const meta = this.assemblyMetadata(body);
    return [
      round6(meta.mass), round6(meta.assemblyMass), meta.rootId,
      ...vec3Out(body.velocity), ...vec3Out(body.angularVelocity),
    ].join('|');
  }

  /** Antrekan setiap body yang metadata-nya beda dari yang
   * terakhir ter-drain: member lama yang keluar assembly,
   * member baru yang masuk, split anchored, toggle Anchored,
   * massa berubah, body runtime baru, velocity assembly.
   * Pose-independent: tidak menunggu langkah/emitTransform. */
  private queueMetadataChanges(): void {
    for (const body of this.bodies.values()) {
      if (this.publishedMetadata.get(body.id)
        !== this.metadataSignature(body)) {
        this.syncMetadata.add(body.id);
      }
    }
  }

  /** Komponen weld aktif yang memuat body (assembly).
   * Adjacency dibangun sekali per refresh; assemblyOf tidak
   * memindai semua constraint per anggota (Sol review cap). */
  private assemblyOf(body: Body): Body[] {
    const cached = this.assemblyCache.get(body.id);
    if (cached) return cached;
    if (this.assemblyCache.size === 0) {
      const adjacency = new Map<string, string[]>();
      for (const state of this.constraints.values()) {
        if (!state.active || state.className !== 'WeldConstraint') continue;
        const a = state.props.part0Id;
        const b = state.props.part1Id;
        if (!a || !b) continue;
        adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
        adjacency.set(b, [...(adjacency.get(b) ?? []), a]);
      }
      for (const start of this.bodies.values()) {
        if (this.assemblyCache.has(start.id)) continue;
        const component: Body[] = [];
        const seen = new Set([start.id]);
        const queue = [start.id];
        while (queue.length > 0) {
          const id = queue.pop()!;
          const member = this.bodies.get(id);
          if (member) component.push(member);
          for (const next of adjacency.get(id) ?? []) {
            if (!seen.has(next)) { seen.add(next); queue.push(next); }
          }
        }
        for (const member of component) {
          this.assemblyCache.set(member.id, component);
        }
      }
    }
    return this.assemblyCache.get(body.id) ?? [body];
  }

  private setAssemblyVelocity(
    body: Body, velocity: THREE.Vector3 | null,
    angularVelocity: THREE.Vector3 | null,
  ): void {
    for (const member of this.assemblyOf(body)) {
      if (member.anchored || member.fallen) continue;
      if (velocity) {
        member.velocity.copy(velocity).clampLength(0, 500);
      }
      if (angularVelocity) {
        member.angularVelocity.copy(angularVelocity).clampLength(0, 100);
      }
    }
  }

  setCaptureMode(frozen: boolean): void {
    if (this.captureFrozen === frozen) return;
    this.captureFrozen = frozen;
    if (!frozen) {
      this.captureAdvanced = false;
      this.accumulator = 0;
    }
  }

  /** Capture/proof beku: maju tepat 1 detik sekali, lalu beku.
   * Render sebelum constraint/body siap tidak mengonsumsi jatah:
   * hanya maju bila ada body dinamis atau constraint aktif. */
  advanceCapture(): void {
    if (!this.captureFrozen || this.captureAdvanced || this.disposed) {
      return;
    }
    const ready = [...this.bodies.values()].some((b) => b.dynamic)
      || [...this.constraints.values()].some((c) => c.active)
      || [...this.movers.values()].some((m) => m.active);
    if (!ready) return;
    this.captureAdvanced = true;
    for (let i = 0; i < PHYSICS_CAPTURE_ADVANCE_SECONDS / FIXED_DT; i++) {
      this.stepFixed(FIXED_DT);
    }
    this.queueMetadataChanges();
    this.emitAllTransforms();
  }

  update(dt: number): void {
    if (this.disposed || this.captureFrozen) return;
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.accumulator += Math.min(dt, 0.25);
    let steps = 0;
    while (this.accumulator >= FIXED_DT
      && steps < MAX_STEPS_PER_UPDATE) {
      this.accumulator -= FIXED_DT;
      this.stepFixed(FIXED_DT);
      steps++;
    }
    if (steps === MAX_STEPS_PER_UPDATE) {
      // Catch-up live dibatasi: sisa waktu dibuang, bukan spiral.
      this.accumulator = 0;
    }
    if (steps > 0) {
      // Fallen memutus weld: member anchored yang tertinggal
      // ikut antre metadata, bukan hanya body dinamis berpose.
      this.queueMetadataChanges();
      this.emitAllTransforms();
    }
  }

  private emitTransform(body: Body): void {
    this.options.onTransform?.(
      body.id, body.position.clone(), body.quaternion.clone());
    this.syncBodies.add(body.id);
  }

  private emitAllTransforms(): void {
    for (const body of this.bodies.values()) {
      if (body.dynamic || body.fallen) this.emitTransform(body);
    }
    for (const state of this.constraints.values()) {
      this.syncConstraints.add(state.id);
    }
  }

  /** Drain state untuk ditulis balik ke Luau (bridge). Nilai
   * terakhir per id menang; queue dibersihkan tepat sekali. */
  drainSync(): PhysicsSync {
    const bodies: PhysicsSyncBody[] = [];
    const ids = new Set([...this.syncBodies, ...this.syncMetadata]);
    for (const id of ids) {
      const body = this.bodies.get(id);
      if (!body) continue;
      const meta = this.assemblyMetadata(body);
      const entry: PhysicsSyncBody = {
        id: body.id,
        velocity: vec3Out(body.velocity),
        angularVelocity: vec3Out(body.angularVelocity),
        mass: round6(meta.mass),
        assemblyMass: round6(meta.assemblyMass),
        assemblyRootId: meta.rootId,
        fallen: body.fallen,
      };
      if (this.syncBodies.has(id)) {
        const rotation = new THREE.Matrix4()
          .makeRotationFromQuaternion(body.quaternion).elements;
        entry.position = vec3Out(body.position);
        // Matrix4.elements column-major -> CFrame row-major.
        entry.rotation = [
          rotation[0]!, rotation[4]!, rotation[8]!,
          rotation[1]!, rotation[5]!, rotation[9]!,
          rotation[2]!, rotation[6]!, rotation[10]!,
        ].map(round6);
      }
      bodies.push(entry);
      this.publishedMetadata.set(id, this.metadataSignature(body));
    }
    const constraints: PhysicsSyncConstraint[] = [];
    for (const id of this.syncConstraints) {
      const state = this.constraints.get(id);
      if (!state) continue;
      constraints.push({
        id: state.id,
        currentAngle: round6(state.currentAngle),
        currentPosition: round6(state.currentPosition),
        currentLength: round6(state.currentLength),
      });
    }
    this.syncBodies.clear();
    this.syncMetadata.clear();
    this.syncConstraints.clear();
    return { bodies, constraints };
  }

  stats(): PhysicsStats {
    const bodies = [...this.bodies.values()];
    const constraints = [...this.constraints.values()];
    return {
      bodies: bodies.length,
      dynamicBodies: bodies.filter((b) => b.dynamic).length,
      cappedBodies: bodies.filter((b) => b.capped).length,
      constraints: constraints.length,
      activeConstraints: constraints.filter((c) => c.active).length,
      invalidConstraints: constraints.filter(
        (c) => !c.active && c.warning !== 'constraint-disabled').length,
      steps: this.steps,
      simTime: round6(this.simTime),
      captureFrozen: this.captureFrozen,
      captureAdvanced: this.captureAdvanced,
      gravity: this.gravity,
      bodyList: bodies
        .filter((b) => b.dynamic || b.fallen
          || constraints.some((c) => c.active
            && (c.props.part0Id === b.id || c.props.part1Id === b.id))
          || [...this.movers.values()].some((m) => m.active
            && this.moverTarget(m)?.body === b))
        .map((b) => ({
          id: b.id, name: b.name, className: b.className,
          position: vec3Out(b.position),
          velocity: vec3Out(b.velocity),
          angularVelocity: vec3Out(b.angularVelocity),
          anchored: b.anchored, dynamic: b.dynamic,
          assemblyMass: round6(
            this.assemblyMetadata(b).assemblyMass),
        })),
      constraintList: constraints.map((c) => ({
        id: c.id, name: c.name, className: c.className,
        active: c.active, warning: c.warning,
        currentAngle: round6(c.currentAngle),
        currentPosition: round6(c.currentPosition),
        currentLength: round6(c.currentLength),
      })),
      movers: this.movers.size,
      activeMovers: [...this.movers.values()]
        .filter((m) => m.active).length,
      invalidMovers: [...this.movers.values()]
        .filter((m) => !m.active
          && m.warning !== 'mover-disabled').length,
      moverList: [...this.movers.values()].map((m) => ({
        id: m.id, name: m.name, className: m.className,
        active: m.active, warning: m.warning,
        force: vec3Out(m.lastForce),
        torque: vec3Out(m.lastTorque),
      })),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.bodies.clear();
    this.attachments.clear();
    this.constraints.clear();
    this.movers.clear();
    this.syncBodies.clear();
    this.syncMetadata.clear();
    this.publishedMetadata.clear();
    this.syncConstraints.clear();
  }

  // ---------------------------------------------------------- solver

  private pointVelocity(
    body: Body, worldPoint: THREE.Vector3,
  ): THREE.Vector3 {
    const r = worldPoint.clone().sub(body.position);
    return body.velocity.clone()
      .add(body.angularVelocity.clone().cross(r));
  }

  private applyImpulse(
    body: Body, impulse: THREE.Vector3, worldPoint: THREE.Vector3,
  ): void {
    if (!body.dynamic) return;
    body.velocity.addScaledVector(impulse, this.inverseMass(body));
    const r = worldPoint.clone().sub(body.position);
    body.angularVelocity.add(
      this.applyInverseInertia(body, r.clone().cross(impulse)));
  }

  /** Satu baris skalar XPBD: C + gradien linear/angular kedua
   * body. compliance = 1/stiffness (0 = rigid). */
  private solveScalar(
    a: Body, gradALin: THREE.Vector3, gradAAng: THREE.Vector3,
    b: Body | null, gradBLin: THREE.Vector3, gradBAng: THREE.Vector3,
    c: number, compliance: number, h: number,
  ): void {
    if (!Number.isFinite(c) || Math.abs(c) < 1e-12) return;
    const wA = this.inverseMass(a) * gradALin.lengthSq()
      + gradAAng.dot(this.applyInverseInertia(a, gradAAng));
    const wB = b
      ? this.inverseMass(b) * gradBLin.lengthSq()
        + gradBAng.dot(this.applyInverseInertia(b, gradBAng))
      : 0;
    const alpha = compliance / (h * h);
    const denom = wA + wB + alpha;
    if (!(denom > 1e-12)) return;
    const lambda = -c / denom;
    const apply = (body: Body, gradLin: THREE.Vector3,
      gradAng: THREE.Vector3) => {
      if (!body.dynamic) return;
      body.position.addScaledVector(
        gradLin, this.inverseMass(body) * lambda);
      const deltaTheta = this.applyInverseInertia(body, gradAng)
        .multiplyScalar(lambda);
      this.rotateBody(body, deltaTheta);
    };
    apply(a, gradALin, gradAAng);
    if (b) apply(b, gradBLin, gradBAng);
  }

  private rotateBody(body: Body, deltaTheta: THREE.Vector3): void {
    const angle = deltaTheta.length();
    if (!(angle > 1e-12) || !Number.isFinite(angle)) return;
    const dq = new THREE.Quaternion().setFromAxisAngle(
      deltaTheta.clone().divideScalar(angle),
      clamp(angle, -0.5, 0.5));
    body.quaternion.premultiply(dq).normalize();
  }

  /** Baris titik: n·(pB-pA) = target. */
  private solvePointAxis(
    a: Body, pA: THREE.Vector3, b: Body, pB: THREE.Vector3,
    n: THREE.Vector3, target: number, compliance: number, h: number,
  ): void {
    const c = n.dot(pB.clone().sub(pA)) - target;
    const rA = pA.clone().sub(a.position);
    const rB = pB.clone().sub(b.position);
    this.solveScalar(
      a, n.clone().negate(), rA.cross(n).negate(),
      b, n.clone(), rB.cross(n), c, compliance, h);
  }

  private solvePointCoincide(
    state: ConstraintState, h: number,
  ): void {
    for (const axis of [
      new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 1),
    ]) {
      // Titik dihitung ulang per sumbu: koreksi sebelumnya
      // menggerakkan body, lever arm basi mengacaukan baris lain.
      const ends = this.endpoints(state);
      if (!ends?.b) return;
      this.solvePointAxis(ends.a.body, ends.a.position,
        ends.b.body, ends.b.position, axis, 0, 0, h);
    }
  }

  /** Baris orientasi relatif: qB = qA * bind. */
  private solveRelativeOrientation(
    a: Body, b: Body, bind: THREE.Quaternion, h: number,
  ): void {
    const target = a.quaternion.clone().multiply(bind);
    const error = target.multiply(b.quaternion.clone().invert());
    const rotvec = quaternionRotvec(error);
    for (const axis of [
      new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 1),
    ]) {
      // C = -axis·rotvec (rotasi B sebesar +rotvec menutup error).
      this.solveScalar(
        a, new THREE.Vector3(), axis.clone().negate(),
        b, new THREE.Vector3(), axis.clone(),
        -axis.dot(rotvec), 0, h);
    }
  }

  /** Selaraskan sumbu X attachment B ke sumbu target (dunia). */
  private solveAxisAlign(
    a: Body, b: Body, axisA: THREE.Vector3, axisB: THREE.Vector3,
    h: number,
  ): void {
    const basis = perpendicularBasis(axisA);
    for (const n of basis) {
      const c = n.dot(axisB.clone().sub(axisA));
      // dC/dθB = axisB×n, dC/dθA = -(axisA×n).
      this.solveScalar(
        a, new THREE.Vector3(), axisA.clone().cross(n).negate(),
        b, new THREE.Vector3(), axisB.clone().cross(n),
        c, 0, h);
    }
  }

  private stepFixed(dt: number): void {
    this.steps++;
    this.simTime += dt;
    const h = dt / SUBSTEPS;
    for (const state of this.constraints.values()) {
      state.impulseLinear = 0;
      state.impulseAngular = 0;
      if (state.active) this.recordImpact(state);
    }
    for (let sub = 0; sub < SUBSTEPS; sub++) {
      this.substep(h);
    }
    this.measureAll();
    for (const body of this.bodies.values()) {
      if (body.dynamic && body.position.y < this.fallenHeight) {
        body.fallen = true;
        body.dynamic = false;
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
        this.syncBodies.add(body.id);
        this.refresh();
        for (const state of this.constraints.values()) {
          this.account(state);
        }
        for (const state of this.movers.values()) {
          this.accountMover(state);
        }
      }
    }
  }

  private recordImpact(state: ConstraintState): void {
    const ends = this.endpoints(state);
    if (!ends?.b) return;
    const axis = attachmentAxis(ends.a.quaternion);
    const relVel = this.pointVelocity(ends.b.body, ends.b.position)
      .sub(this.pointVelocity(ends.a.body, ends.a.position));
    state.impactLinear = relVel.dot(axis);
    const relAng = ends.b.body.angularVelocity.clone()
      .sub(ends.a.body.angularVelocity);
    state.impactAngular = relAng.dot(axis);
    if (state.className === 'RopeConstraint'
      || state.className === 'RodConstraint'
      || state.className === 'SpringConstraint') {
      const delta = ends.b.position.clone().sub(ends.a.position);
      const dist = Math.max(delta.length(), 1e-9);
      state.impactLinear = relVel.dot(delta.divideScalar(dist));
    }
  }

  private substep(h: number): void {
    const dynamic = [...this.bodies.values()].filter((b) => b.dynamic);
    // Gaya: gravitasi + spring + torque + mover (ADR-0057).
    for (const body of dynamic) {
      body.force.set(0, -this.gravity * this.massOf(body), 0);
      body.torqueAccum.set(0, 0, 0);
    }
    for (const state of this.movers.values()) {
      if (state.active) this.applyMoverForce(state, h);
    }
    for (const state of this.constraints.values()) {
      if (!state.active) continue;
      if (state.className === 'SpringConstraint') {
        this.applySpringForce(state);
      } else if (state.className === 'Torque') {
        this.applyTorqueForce(state);
      } else if (state.className === 'RopeConstraint'
        && state.props.winchEnabled) {
        this.applyWinchForce(state, h);
      }
    }
    for (const body of dynamic) {
      body.prevPosition.copy(body.position);
      body.prevQuaternion.copy(body.quaternion);
      body.velocity.addScaledVector(
        body.force, this.inverseMass(body) * h);
      body.angularVelocity.add(
        this.applyInverseInertia(body, body.torqueAccum)
          .multiplyScalar(h));
      body.velocity.clampLength(0, 500);
      body.angularVelocity.clampLength(0, 100);
    }
    // Servo kecepatan mover modern = impuls sesudah gaya/
    // gravitasi, sebelum integrasi posisi (cap MaxForce*h):
    // kecepatan gerak substep ini = target servo, tanpa sag
    // gravitasi buatan g*h (ADR-0057).
    for (const state of this.movers.values()) {
      if (state.active) this.applyMoverVelocity(state, h);
    }
    for (const body of dynamic) {
      body.position.addScaledVector(body.velocity, h);
      this.rotateBody(body,
        body.angularVelocity.clone().multiplyScalar(h));
      body.position.clamp(
        new THREE.Vector3(-1e6, -1e6, -1e6),
        new THREE.Vector3(1e6, 1e6, 1e6));
      if (![body.position.x, body.position.y, body.position.z]
        .every(Number.isFinite)) {
        body.position.copy(body.prevPosition);
        body.quaternion.copy(body.prevQuaternion);
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
      }
    }
    // Broadphase sekali per substep; pasangan yang sama dipakai
    // semua iterasi posisi + velocity (narrow-phase tetap
    // membaca pose terbaru tiap iterasi).
    this.cachedContactPairs = this.contactPairs();
    // Baris posisi constraint + kontak, iterasi tetap.
    for (let iter = 0; iter < ITERATIONS; iter++) {
      for (const state of this.constraints.values()) {
        if (state.active) this.solveConstraintPosition(state, h);
      }
      this.solveCollisions();
    }
    // Kecepatan dari perpindahan posisi (XPBD).
    for (const body of dynamic) {
      body.velocity.copy(body.position).sub(body.prevPosition)
        .divideScalar(h).clampLength(0, 500);
      const dq = body.quaternion.clone()
        .multiply(body.prevQuaternion.clone().invert());
      body.angularVelocity.copy(quaternionRotvec(dq))
        .divideScalar(h).clampLength(0, 100);
    }
    // Baris kecepatan: motor/servo, restitusi limit, friksi,
    // lalu proyeksi kecepatan joint (titik/sumbu) supaya
    // velocity linear/angular konsisten sebelum substep berikut;
    // tanpa ini gravitasi menggeser posisi lalu koreksi titik
    // mengubahnya jadi rotasi ekstra yang tidak dilawan servo.
    for (let iter = 0; iter < 4; iter++) {
      for (const state of this.constraints.values()) {
        if (state.active) this.solveConstraintVelocity(state, h);
      }
      for (const state of this.constraints.values()) {
        if (state.active) this.projectConstraintVelocity(state, h);
      }
    }
    this.solveContactVelocity(h);
    this.cachedContactPairs = null;
  }

  private applySpringForce(state: ConstraintState): void {
    const ends = this.endpoints(state);
    if (!ends?.b) return;
    const delta = ends.b.position.clone().sub(ends.a.position);
    const dist = delta.length();
    if (!(dist > 1e-9)) return;
    const n = delta.clone().divideScalar(dist);
    const relVel = this.pointVelocity(ends.b.body, ends.b.position)
      .sub(this.pointVelocity(ends.a.body, ends.a.position))
      .dot(n);
    const stiffness = Math.max(state.props.stiffness ?? 0, 0);
    const damping = Math.max(state.props.damping ?? 0, 0);
    let magnitude = stiffness * (dist - (state.props.freeLength ?? 1))
      + damping * relVel;
    const maxForce = Math.abs(state.props.maxForce ?? 1e12);
    magnitude = clamp(magnitude, -maxForce, maxForce);
    const force = n.multiplyScalar(magnitude);
    // Teregang: B ditarik ke A (-n), A ditarik ke B (+n).
    this.addForceAtPoint(ends.b.body, force.clone().negate(),
      ends.b.position);
    this.addForceAtPoint(ends.a.body, force, ends.a.position);
  }

  private addForceAtPoint(
    body: Body, force: THREE.Vector3, worldPoint: THREE.Vector3,
  ): void {
    if (!body.dynamic) return;
    body.force.add(force);
    const r = worldPoint.clone().sub(body.position);
    body.torqueAccum.add(r.cross(force));
  }

  private applyTorqueForce(state: ConstraintState): void {
    const ends = this.endpoints(state);
    if (!ends) return;
    const body = ends.a.body;
    if (!body.dynamic) return;
    const local = new THREE.Vector3(...(state.props.torque ?? [0, 0, 0]));
    let world = local;
    if (state.props.relativeTo === 'Attachment0') {
      world = local.applyQuaternion(ends.a.quaternion);
    } else if (state.props.relativeTo === 'Attachment1' && ends.b) {
      world = local.applyQuaternion(ends.b.quaternion);
    }
    body.torqueAccum.add(world);
  }

  private inertiaDiag(body: Body): THREE.Vector3 {
    const m = this.massOf(body);
    const { x, y, z } = body.size;
    return new THREE.Vector3(
      Math.max(m / 12 * (y * y + z * z), 1e-6),
      Math.max(m / 12 * (x * x + z * z), 1e-6),
      Math.max(m / 12 * (x * x + y * y), 1e-6));
  }

  /** Torsi dunia untuk percepatan sudut dunia (I * alpha). */
  private applyInertia(
    body: Body, alpha: THREE.Vector3,
  ): THREE.Vector3 {
    const diag = this.inertiaDiag(body);
    const local = alpha.clone()
      .applyQuaternion(body.quaternion.clone().invert());
    local.set(local.x * diag.x, local.y * diag.y,
      local.z * diag.z);
    return local.applyQuaternion(body.quaternion);
  }

  private cframeQuaternion(
    cf: { position: [number, number, number]; rotation: number[] }
      | undefined,
  ): THREE.Quaternion {
    if (!cf) return new THREE.Quaternion();
    const quaternion = new THREE.Quaternion();
    cframeToMatrix4(cf).decompose(
      new THREE.Vector3(), quaternion, new THREE.Vector3());
    return quaternion.normalize();
  }

  /** Gaya mover satu substep (ADR-0057). Semua servo dibatasi
   * cap authored + cap stabilitas; target anchored/capped/
   * karakter sudah disaring refresh (anchored = aktif tanpa
   * gaya, seperti Roblox). */
  private applyMoverForce(state: MoverState, h: number): void {
    const target = this.moverTarget(state);
    state.lastForce.set(0, 0, 0);
    state.lastTorque.set(0, 0, 0);
    if (!target || !target.body.dynamic) return;
    const { body } = target;
    const props = state.props;
    const mass = this.massOf(body);
    const vec = (value: [number, number, number] | undefined) =>
      new THREE.Vector3(...(value ?? [0, 0, 0]));
    const perAxis = (value: THREE.Vector3,
      caps: [number, number, number] | number | undefined) => {
      if (!Array.isArray(caps)) return value;
      return new THREE.Vector3(
        clamp(value.x, -Math.abs(caps[0]), Math.abs(caps[0])),
        clamp(value.y, -Math.abs(caps[1]), Math.abs(caps[1])),
        clamp(value.z, -Math.abs(caps[2]), Math.abs(caps[2])));
    };
    const applyForce = (force: THREE.Vector3,
      point: THREE.Vector3 | null, reaction: boolean) => {
      if (point) {
        this.addForceAtPoint(body, force, point);
        state.lastTorque.copy(
          point.clone().sub(body.position).cross(force));
      } else {
        body.force.add(force);
      }
      state.lastForce.copy(force);
      if (reaction && target.other && target.other !== body
        && target.other.dynamic) {
        const otherPoint = point && target.otherPoint
          ? target.otherPoint : target.other.position;
        this.addForceAtPoint(
          target.other, force.clone().negate(), otherPoint);
      }
    };
    const applyTorque = (torque: THREE.Vector3,
      reaction: boolean) => {
      body.torqueAccum.add(torque);
      state.lastTorque.copy(torque);
      if (reaction && target.other && target.other !== body
        && target.other.dynamic) {
        target.other.torqueAccum.sub(torque);
      }
    };

    switch (state.className) {
      case 'BodyForce': {
        applyForce(vec(props.force), null, false);
        return;
      }
      case 'BodyVelocity': {
        const gain = Math.max(props.p ?? 0, 0);
        // Damping implisit: gain raksasa mendekati set-velocity
        // satu substep, tidak meledak; MaxForce per sumbu cap.
        const force = perAxis(
          vec(props.velocity).sub(body.velocity)
            .multiplyScalar(gain / (1 + h * gain / mass)),
          props.maxForce);
        applyForce(force, null, false);
        return;
      }
      case 'BodyPosition': {
        const stiffness = Math.min(
          Math.max(props.p ?? 0, 0), mass * 8100);
        const damping = Math.max(props.d ?? 0, 0);
        const force = perAxis(
          vec(props.position).sub(body.position)
            .multiplyScalar(stiffness)
            .addScaledVector(body.velocity, -damping)
            .divideScalar(1 + h * damping / mass),
          props.maxForce);
        applyForce(force, null, false);
        return;
      }
      case 'BodyGyro': {
        const diag = this.inertiaDiag(body);
        const minInertia = Math.min(diag.x, diag.y, diag.z);
        const stiffness = Math.min(
          Math.max(props.p ?? 0, 0), minInertia * 8100);
        const damping = Math.max(props.d ?? 0, 0);
        const error = quaternionRotvec(
          this.cframeQuaternion(props.cframe)
            .multiply(body.quaternion.clone().invert()));
        const torque = perAxis(
          error.multiplyScalar(stiffness)
            .addScaledVector(body.angularVelocity, -damping)
            .divideScalar(1 + h * damping / minInertia),
          props.maxTorque);
        applyTorque(torque, false);
        return;
      }
      case 'AlignPosition':
      case 'AlignOrientation':
      case 'LinearVelocity':
      case 'AngularVelocity':
        // Impuls tahap kecepatan: applyMoverVelocity.
        return;
      default:
        return;
    }
  }

  /** Impuls servo mover modern tahap kecepatan (AlignPosition/
   * AlignOrientation/LinearVelocity/AngularVelocity):
   * J = m*(vTarget - v) di-cap MaxForce*h (Magnitude/PerAxis
   * frame untuk LinearVelocity), torsi analog MaxTorque*h.
   * Align: vTarget = error * Responsiveness/2 di-cap
   * MaxVelocity (Rigidity = Responsiveness efektif 180 +
   * cap gaya raksasa, aproksimasi rigid). lastForce/
   * lastTorque dilaporkan sebagai J/h. */
  private applyMoverVelocity(state: MoverState, h: number): void {
    if (LEGACY_MOVER_CLASSES.has(state.className)) return;
    const target = this.moverTarget(state);
    state.lastForce.set(0, 0, 0);
    state.lastTorque.set(0, 0, 0);
    if (!target || !target.body.dynamic) return;
    const { body } = target;
    const props = state.props;
    const vec = (value: [number, number, number] | undefined) =>
      new THREE.Vector3(...(value ?? [0, 0, 0]));
    if (state.className === 'AlignPosition') {
      const one = props.mode === 'OneAttachment';
      const targetPos = one
        ? vec(props.position) : target.otherPoint!;
      const error = targetPos.sub(target.point);
      const omega = props.rigidityEnabled
        ? 180 : clamp(props.responsiveness ?? 10, 0, 180);
      if (omega <= 0) return;
      const speedCap = props.rigidityEnabled
        ? 500 : Math.max(props.maxVelocity ?? 1e12, 0);
      const desired = error.multiplyScalar(omega / 2)
        .clampLength(0, speedCap);
      const otherVel = !one && target.other && target.otherPoint
        ? this.pointVelocity(target.other, target.otherPoint)
        : new THREE.Vector3();
      const relVel = this.pointVelocity(body, target.point)
        .sub(otherVel);
      const cap = (props.rigidityEnabled ? 1e9 : Math.abs(
        typeof props.maxForce === 'number'
          ? props.maxForce : 10000)) * h;
      const impulse = desired.sub(relVel)
        .multiplyScalar(this.massOf(body)).clampLength(0, cap);
      const point = props.applyAtCenterOfMass
        ? body.position : target.point;
      this.applyImpulse(body, impulse, point);
      body.velocity.clampLength(0, 500);
      body.angularVelocity.clampLength(0, 100);
      state.lastForce.copy(impulse).divideScalar(h);
      state.lastTorque.copy(point.clone().sub(body.position)
        .cross(state.lastForce));
      if (this.moverReaction(state) && target.other
        && target.other !== body && target.other.dynamic
        && target.otherPoint) {
        this.applyImpulse(target.other, impulse.clone().negate(),
          props.applyAtCenterOfMass
            ? target.other.position : target.otherPoint);
        target.other.velocity.clampLength(0, 500);
        target.other.angularVelocity.clampLength(0, 100);
      }
      return;
    }
    if (state.className === 'AlignOrientation') {
      const one = props.mode === 'OneAttachment';
      const targetQ = one
        ? this.cframeQuaternion(props.cframe)
        : target.otherQuaternion!;
      let error: THREE.Vector3;
      if (props.primaryAxisOnly
        || (props.alignType && props.alignType !== 'AllAxes')) {
        const currentAxis = new THREE.Vector3(1, 0, 0)
          .applyQuaternion(target.quaternion);
        const targetAxis = new THREE.Vector3(1, 0, 0)
          .applyQuaternion(targetQ);
        error = primaryAxisError(currentAxis, targetAxis);
      } else {
        error = quaternionRotvec(targetQ.clone()
          .multiply(target.quaternion.clone().invert()));
      }
      const omega = props.rigidityEnabled
        ? 180 : clamp(props.responsiveness ?? 10, 0, 180);
      if (omega <= 0) return;
      const speedCap = props.rigidityEnabled
        ? 100 : Math.max(props.maxAngularVelocity ?? 1e12, 0);
      const desired = error.multiplyScalar(omega / 2)
        .clampLength(0, speedCap);
      const relOmega = body.angularVelocity.clone().sub(
        !one && target.other
          ? target.other.angularVelocity : new THREE.Vector3());
      const cap = (props.rigidityEnabled ? 1e9 : Math.abs(
        typeof props.maxTorque === 'number'
          ? props.maxTorque : 10000)) * h;
      const impulse = this.applyInertia(body,
        desired.sub(relOmega)).clampLength(0, cap);
      body.angularVelocity.add(
        this.applyInverseInertia(body, impulse))
        .clampLength(0, 100);
      state.lastTorque.copy(impulse).divideScalar(h);
      if (this.moverReaction(state) && target.other
        && target.other !== body && target.other.dynamic) {
        target.other.angularVelocity.add(
          this.applyInverseInertia(
            target.other, impulse.clone().negate()))
          .clampLength(0, 100);
      }
      return;
    }
    const frameQ = props.relativeTo === 'Attachment0'
      ? target.quaternion
      : props.relativeTo === 'Attachment1'
        ? target.otherQuaternion! : new THREE.Quaternion();
    if (state.className === 'AngularVelocity') {
      const desired = vec(props.angularVelocity)
        .applyQuaternion(frameQ);
      const cap = Math.abs(
        typeof props.maxTorque === 'number'
          ? props.maxTorque : 0) * h;
      const impulse = this.applyInertia(body,
        desired.sub(body.angularVelocity)).clampLength(0, cap);
      body.angularVelocity.add(
        this.applyInverseInertia(body, impulse))
        .clampLength(0, 100);
      state.lastTorque.copy(impulse).divideScalar(h);
      if (this.moverReaction(state) && target.other
        && target.other !== body && target.other.dynamic) {
        target.other.angularVelocity.add(
          this.applyInverseInertia(
            target.other, impulse.clone().negate()))
          .clampLength(0, 100);
      }
      return;
    }
    const mode = props.velocityConstraintMode ?? 'Vector';
    let desired: THREE.Vector3;
    let axes: THREE.Vector3[] | null = null;
    if (mode === 'Line') {
      const dir = vec(props.lineDirection).applyQuaternion(frameQ);
      if (dir.lengthSq() < 1e-12) return;
      dir.normalize();
      desired = dir.clone().multiplyScalar(props.lineVelocity ?? 0);
      axes = [dir];
    } else if (mode === 'Plane') {
      const a1 = vec(props.primaryTangentAxis)
        .applyQuaternion(frameQ);
      const a2raw = vec(props.secondaryTangentAxis)
        .applyQuaternion(frameQ);
      if (a1.lengthSq() < 1e-12) return;
      a1.normalize();
      const a2 = a2raw.addScaledVector(a1, -a2raw.dot(a1));
      if (a2.lengthSq() < 1e-12) return;
      a2.normalize();
      const plane = props.planeVelocity ?? [0, 0];
      desired = a1.clone().multiplyScalar(plane[0])
        .addScaledVector(a2, plane[1]);
      axes = [a1, a2];
    } else {
      desired = vec(props.vectorVelocity).applyQuaternion(frameQ);
    }
    let error = desired.sub(this.pointVelocity(body, target.point));
    if (axes) {
      const projected = new THREE.Vector3();
      for (const axis of axes) {
        projected.addScaledVector(axis, error.dot(axis));
      }
      error = projected;
    }
    let impulse = error.multiplyScalar(this.massOf(body));
    if (props.forceLimitsEnabled !== false) {
      const scalarCap = Math.abs(
        typeof props.maxForce === 'number'
          ? props.maxForce : 1000) * h;
      if (props.forceLimitMode === 'PerAxis' && mode === 'Vector') {
        // Cap MaxAxesForce per komponen dalam basis RelativeTo
        // (bukan scalar MaxForce): komponen nol = sumbu itu
        // tidak digerakkan sama sekali.
        const limits = props.maxAxesForce ?? [1000, 1000, 1000];
        const local = impulse.clone()
          .applyQuaternion(frameQ.clone().invert());
        local.set(
          clamp(local.x, -Math.abs(limits[0] ?? 1000) * h,
            Math.abs(limits[0] ?? 1000) * h),
          clamp(local.y, -Math.abs(limits[1] ?? 1000) * h,
            Math.abs(limits[1] ?? 1000) * h),
          clamp(local.z, -Math.abs(limits[2] ?? 1000) * h,
            Math.abs(limits[2] ?? 1000) * h));
        impulse = local.applyQuaternion(frameQ);
      } else if (props.forceLimitMode === 'PerAxis'
        && mode === 'Plane' && axes) {
        // Cap MaxPlanarAxesForce sepanjang basis tangen
        // ortonormal (primary/secondary): rekonstruksi hanya
        // dari dua komponen tangen, jadi impuls tetap di
        // bidang — komponen normal persis nol walau bidang
        // miring. Clamp komponen frame dunia/attachment
        // akan membocorkan gaya keluar bidang.
        const limits = props.maxPlanarAxesForce ?? [1000, 1000];
        impulse = new THREE.Vector3()
          .addScaledVector(axes[0]!, clamp(
            impulse.dot(axes[0]!),
            -Math.abs(limits[0] ?? 1000) * h, Math.abs(limits[0] ?? 1000) * h))
          .addScaledVector(axes[1]!, clamp(
            impulse.dot(axes[1]!),
            -Math.abs(limits[1] ?? 1000) * h, Math.abs(limits[1] ?? 1000) * h));
      } else {
        // Magnitude (semua mode) dan Line+PerAxis: scalar
        // MaxForce membatasi magnitudo impuls sepanjang
        // arah yang sudah diproyeksikan mode.
        impulse.clampLength(0, scalarCap);
      }
    }
    this.applyImpulse(body, impulse, target.point);
    body.velocity.clampLength(0, 500);
    body.angularVelocity.clampLength(0, 100);
    state.lastForce.copy(impulse).divideScalar(h);
    state.lastTorque.copy(target.point.clone()
      .sub(body.position).cross(state.lastForce));
    if (this.moverReaction(state) && target.other
      && target.other !== body && target.other.dynamic
      && target.otherPoint) {
      this.applyImpulse(
        target.other, impulse.clone().negate(), target.otherPoint);
      target.other.velocity.clampLength(0, 500);
      target.other.angularVelocity.clampLength(0, 100);
    }
  }

  private applyWinchForce(state: ConstraintState, h: number): void {
    const ends = this.endpoints(state);
    if (!ends?.b) return;
    const target = Math.max(state.props.winchTarget ?? 5, 0);
    const speed = Math.abs(state.props.winchSpeed ?? 2);
    const deltaLen = clamp(target - state.winchLength,
      -speed * h, speed * h);
    state.winchLength = Math.max(state.winchLength + deltaLen, 0);
    const delta = ends.b.position.clone().sub(ends.a.position);
    const dist = delta.length();
    if (!(dist > 1e-9) || dist <= state.winchLength) return;
    // Tegangan saja (tidak mendorong), cap WinchForce,
    // kekakuan dari responsiveness.
    const n = delta.divideScalar(dist);
    const responsiveness = Math.max(
      state.props.winchResponsiveness ?? 45, 0);
    const stiffness = Math.max(state.props.winchForce ?? 10000, 0)
      * (0.1 + responsiveness / 45);
    const relVel = this.pointVelocity(ends.b.body, ends.b.position)
      .sub(this.pointVelocity(ends.a.body, ends.a.position)).dot(n);
    let magnitude = stiffness * (dist - state.winchLength)
      + Math.sqrt(Math.max(stiffness, 0)) * relVel;
    magnitude = clamp(magnitude, 0,
      Math.abs(state.props.winchForce ?? 10000));
    const force = n.multiplyScalar(magnitude);
    this.addForceAtPoint(ends.b.body, force.clone().negate(),
      ends.b.position);
    this.addForceAtPoint(ends.a.body, force, ends.a.position);
  }

  private solveConstraintPosition(
    state: ConstraintState, h: number,
  ): void {
    const ends = this.endpoints(state);
    if (!ends) return;
    const a = ends.a.body;
    const pA = ends.a.position;
    if (state.className === 'Torque') return;
    if (!ends.b) return;
    const b = ends.b.body;
    const pB = ends.b.position;
    const axisA = attachmentAxis(ends.a.quaternion);
    switch (state.className) {
      case 'WeldConstraint': {
        if (!state.bindQuaternion || !state.bindPosition) this.bind(state);
        if (!state.bindQuaternion || !state.bindPosition) return;
        const targetPos = a.position.clone().add(
          state.bindPosition.clone().applyQuaternion(a.quaternion));
        for (const axis of [
          new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0),
          new THREE.Vector3(0, 0, 1),
        ]) {
          this.solvePointAxis(a, a.position.clone(), b,
            b.position.clone(), axis, axis.dot(
              targetPos.clone().sub(a.position)), 0, h);
        }
        this.solveRelativeOrientation(a, b, state.bindQuaternion, h);
        break;
      }
      case 'HingeConstraint': {
        this.solvePointCoincide(state, h);
        const ends2 = this.endpoints(state)!;
        this.solveAxisAlign(a, b, attachmentAxis(ends2.a.quaternion),
          attachmentAxis(ends2.b!.quaternion), h);
        if (state.props.limitsEnabled) {
          const angle = hingeAngleDeg(ends2.a.quaternion,
            ends2.b!.quaternion);
          const lower = state.props.lowerAngle ?? -45;
          const upper = state.props.upperAngle ?? 45;
          const clamped = clamp(angle, Math.min(lower, upper),
            Math.max(lower, upper));
          if (angle !== clamped) {
            const axis = attachmentAxis(ends2.a.quaternion);
            this.solveScalar(
              a, new THREE.Vector3(), axis.clone().negate(),
              b, new THREE.Vector3(), axis.clone(),
              (angle - clamped) * DEG, 0, h);
          }
        }
        break;
      }
      case 'BallSocketConstraint': {
        this.solvePointCoincide(state, h);
        const ends2 = this.endpoints(state)!;
        const axA = attachmentAxis(ends2.a.quaternion);
        const axB = attachmentAxis(ends2.b!.quaternion);
        if (state.props.limitsEnabled) {
          const swing = Math.acos(clamp(axA.dot(axB), -1, 1)) / DEG;
          const upper = Math.abs(state.props.upperAngle ?? 45);
          if (swing > upper) {
            const rotAxis = axA.clone().cross(axB);
            if (rotAxis.lengthSq() > 1e-12) {
              rotAxis.normalize();
              this.solveScalar(
                a, new THREE.Vector3(), rotAxis.clone().negate(),
                b, new THREE.Vector3(), rotAxis.clone(),
                (swing - upper) * DEG, 0, h);
            }
          }
        }
        if (state.props.twistLimitsEnabled) {
          const twist = hingeAngleDeg(ends2.a.quaternion,
            ends2.b!.quaternion);
          const lower = state.props.twistLowerAngle ?? -45;
          const upper = state.props.twistUpperAngle ?? 45;
          const clamped = clamp(twist, Math.min(lower, upper),
            Math.max(lower, upper));
          if (twist !== clamped) {
            this.solveScalar(
              a, new THREE.Vector3(), axA.clone().negate(),
              b, new THREE.Vector3(), axA.clone(),
              (twist - clamped) * DEG, 0, h);
          }
        }
        break;
      }
      case 'SpringConstraint': {
        if (!state.props.limitsEnabled) break;
        const delta = pB.clone().sub(pA);
        const dist = delta.length();
        if (!(dist > 1e-9)) break;
        const n = delta.divideScalar(dist);
        const min = Math.max(state.props.minLength ?? 0, 0);
        const max = Math.max(state.props.maxLength ?? 5, min);
        if (dist > max) {
          this.solvePointAxis(a, pA, b, pB, n, max, 0, h);
        } else if (dist < min) {
          this.solvePointAxis(a, pA, b, pB, n, min, 0, h);
        }
        break;
      }
      case 'RopeConstraint': {
        const delta = pB.clone().sub(pA);
        const dist = delta.length();
        if (!(dist > 1e-9)) break;
        const limit = state.props.winchEnabled
          ? Math.max(state.winchLength, state.props.length ?? 5)
          : Math.max(state.props.length ?? 5, 0);
        if (dist > limit) {
          const n = delta.divideScalar(dist);
          // Winch: compliance dari WinchForce (tegangan terbatas
          // boleh meregang); rope pasif rigid.
          const compliance = state.props.winchEnabled
            ? 1 / Math.max(Math.abs(state.props.winchForce ?? 10000), 1)
            : 0;
          this.solvePointAxis(a, pA, b, pB, n, limit, compliance, h);
        }
        break;
      }
      case 'RodConstraint': {
        const delta = pB.clone().sub(pA);
        const dist = delta.length();
        if (!(dist > 1e-9)) break;
        const n = delta.clone().divideScalar(dist);
        this.solvePointAxis(a, pA, b, pB, n,
          Math.max(state.props.length ?? 5, 0), 0, h);
        if (state.props.limitsEnabled) {
          const ends2 = this.endpoints(state)!;
          const rodDir = ends2.b!.position.clone()
            .sub(ends2.a.position).normalize();
          const checks: [Body, THREE.Vector3, THREE.Vector3, number][] = [
            [a, attachmentAxis(ends2.a.quaternion), rodDir,
              Math.abs(state.props.limitAngle0 ?? 90)],
            [b, attachmentAxis(ends2.b!.quaternion),
              rodDir.clone().negate(),
              Math.abs(state.props.limitAngle1 ?? 90)],
          ];
          for (const [body, axis, dir, limitDeg] of checks) {
            const angle = Math.acos(clamp(axis.dot(dir), -1, 1)) / DEG;
            if (angle > limitDeg) {
              const rotAxis = axis.clone().cross(dir);
              if (rotAxis.lengthSq() > 1e-12) {
                rotAxis.normalize();
                // Putar body ini saja menuju rod (body lain diam
                // di baris ini; iterasi berikutnya menyeimbangkan).
                this.solveScalar(
                  body, new THREE.Vector3(), rotAxis,
                  null, new THREE.Vector3(), new THREE.Vector3(),
                  -(angle - limitDeg) * DEG, 0, h);
              }
            }
          }
        }
        break;
      }
      case 'PrismaticConstraint': {
        if (!state.bindQuaternion) this.bind(state);
        for (const n of perpendicularBasis(axisA)) {
          this.solvePointAxis(a, pA, b, pB, n, 0, 0, h);
        }
        if (state.bindQuaternion) {
          this.solveRelativeOrientation(a, b, state.bindQuaternion, h);
        }
        if (state.props.limitsEnabled) {
          const ends2 = this.endpoints(state)!;
          const ax = attachmentAxis(ends2.a.quaternion);
          const pos = ends2.b!.position.clone()
            .sub(ends2.a.position).dot(ax);
          const lower = state.props.lowerLimit ?? 0;
          const upper = state.props.upperLimit ?? 5;
          const clamped = clamp(pos, Math.min(lower, upper),
            Math.max(lower, upper));
          if (pos !== clamped) {
            this.solvePointAxis(a, ends2.a.position, b,
              ends2.b!.position, ax, clamped, 0, h);
          }
        }
        break;
      }
      case 'CylindricalConstraint': {
        for (const n of perpendicularBasis(axisA)) {
          this.solvePointAxis(a, pA, b, pB, n, 0, 0, h);
        }
        const ends2 = this.endpoints(state)!;
        const inclination = (state.props.inclinationAngle ?? 0) * DEG;
        const targetAxis = attachmentAxis(ends2.a.quaternion)
          .applyAxisAngle(
            new THREE.Vector3(0, 0, 1)
              .applyQuaternion(ends2.a.quaternion), inclination);
        this.solveAxisAlign(a, b, targetAxis,
          attachmentAxis(ends2.b!.quaternion), h);
        const ends3 = this.endpoints(state)!;
        const ax = attachmentAxis(ends3.a.quaternion);
        if (state.props.limitsEnabled) {
          const pos = ends3.b!.position.clone()
            .sub(ends3.a.position).dot(ax);
          const lower = state.props.lowerLimit ?? 0;
          const upper = state.props.upperLimit ?? 5;
          const clamped = clamp(pos, Math.min(lower, upper),
            Math.max(lower, upper));
          if (pos !== clamped) {
            this.solvePointAxis(a, ends3.a.position, b,
              ends3.b!.position, ax, clamped, 0, h);
          }
        }
        if (state.props.angularLimitsEnabled) {
          const angle = hingeAngleDeg(ends3.a.quaternion,
            ends3.b!.quaternion);
          const lower = state.props.lowerAngle ?? -45;
          const upper = state.props.upperAngle ?? 45;
          const clamped = clamp(angle, Math.min(lower, upper),
            Math.max(lower, upper));
          if (angle !== clamped) {
            this.solveScalar(
              a, new THREE.Vector3(), ax.clone().negate(),
              b, new THREE.Vector3(), ax.clone(),
              (angle - clamped) * DEG, 0, h);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  /** Impuls kecepatan relatif sepanjang sumbu linear di titik. */
  private driveLinear(
    state: ConstraintState, a: Body, pA: THREE.Vector3,
    b: Body, pB: THREE.Vector3, axis: THREE.Vector3,
    targetVelocity: number, maxForce: number,
    maxAcceleration: number, h: number,
  ): void {
    const relVel = this.pointVelocity(b, pB)
      .sub(this.pointVelocity(a, pA)).dot(axis);
    const deltaV = clamp(targetVelocity - relVel,
      -Math.abs(maxAcceleration) * h, Math.abs(maxAcceleration) * h);
    if (Math.abs(deltaV) < 1e-12) return;
    const rA = pA.clone().sub(a.position);
    const rB = pB.clone().sub(b.position);
    const effA = this.inverseMass(a)
      + axis.dot(this.applyInverseInertia(a,
        rA.clone().cross(axis)).cross(rA));
    const effB = this.inverseMass(b)
      + axis.dot(this.applyInverseInertia(b,
        rB.clone().cross(axis)).cross(rB));
    const denom = effA + effB;
    if (!(denom > 1e-12)) return;
    let impulse = deltaV / denom;
    const cap = Math.abs(maxForce) * FIXED_DT;
    const room = Math.max(cap - Math.abs(state.impulseLinear), 0);
    impulse = clamp(impulse, -room, room);
    if (Math.abs(impulse) < 1e-12) return;
    state.impulseLinear += impulse;
    const vector = axis.clone().multiplyScalar(impulse);
    this.applyImpulse(b, vector, pB);
    this.applyImpulse(a, vector.negate(), pA);
  }

  /** Impuls kecepatan sudut relatif mengelilingi sumbu. */
  private driveAngular(
    state: ConstraintState, a: Body, b: Body,
    axis: THREE.Vector3, targetOmega: number, maxTorque: number,
    maxAcceleration: number, h: number,
  ): void {
    const relOmega = b.angularVelocity.clone()
      .sub(a.angularVelocity).dot(axis);
    const delta = clamp(targetOmega - relOmega,
      -Math.abs(maxAcceleration) * h, Math.abs(maxAcceleration) * h);
    if (Math.abs(delta) < 1e-12) return;
    const eff = axis.dot(this.applyInverseInertia(a, axis))
      + axis.dot(this.applyInverseInertia(b, axis));
    if (!(eff > 1e-12)) return;
    let impulse = delta / eff;
    const cap = Math.abs(maxTorque) * FIXED_DT;
    const room = Math.max(cap - Math.abs(state.impulseAngular), 0);
    impulse = clamp(impulse, -room, room);
    if (Math.abs(impulse) < 1e-12) return;
    state.impulseAngular += impulse;
    const vector = axis.clone().multiplyScalar(impulse);
    if (b.dynamic) {
      b.angularVelocity.add(this.applyInverseInertia(b, vector));
    }
    if (a.dynamic) {
      a.angularVelocity.sub(this.applyInverseInertia(a, vector));
    }
  }

  private solveConstraintVelocity(
    state: ConstraintState, h: number,
  ): void {
    const ends = this.endpoints(state);
    if (!ends?.b || state.className === 'Torque'
      || state.className === 'WeldConstraint') return;
    const a = ends.a.body;
    const b = ends.b.body;
    const axis = attachmentAxis(ends.a.quaternion);
    const props = state.props;
    const angularDrive = (
      actuator: string | undefined, speed: number,
      targetAngleDeg: number, maxTorqueMotor: number,
      maxTorqueServo: number, maxAccel: number,
    ) => {
      if (actuator === 'Motor') {
        this.driveAngular(state, a, b, axis, speed,
          maxTorqueMotor, maxAccel, h);
      } else if (actuator === 'Servo') {
        const angle = hingeAngleDeg(ends.a.quaternion,
          ends.b!.quaternion);
        let error = (targetAngleDeg - angle) * DEG;
        error = Math.atan2(Math.sin(error), Math.cos(error));
        const responsiveness = Math.max(
          props.angularResponsiveness ?? 45, 0);
        const desired = clamp(error * responsiveness * 0.2,
          -Math.abs(speed), Math.abs(speed));
        this.driveAngular(state, a, b, axis, desired,
          maxTorqueServo, maxAccel, h);
      }
    };
    const linearDrive = (
      actuator: string | undefined, speed: number,
      targetPosition: number, maxForceMotor: number,
      maxForceServo: number, maxAccel: number,
    ) => {
      if (actuator === 'Motor') {
        this.driveLinear(state, a, ends.a.position, b,
          ends.b!.position, axis, speed, maxForceMotor, maxAccel, h);
      } else if (actuator === 'Servo') {
        const pos = ends.b!.position.clone()
          .sub(ends.a.position).dot(axis);
        const desired = clamp((targetPosition - pos) * 5,
          -Math.abs(speed), Math.abs(speed));
        this.driveLinear(state, a, ends.a.position, b,
          ends.b!.position, axis, desired, maxForceServo,
          maxAccel, h);
      }
    };
    switch (state.className) {
      case 'HingeConstraint':
        angularDrive(props.actuatorType, props.angularSpeed ?? 0,
          props.targetAngle ?? 0, props.motorMaxTorque ?? 0,
          props.servoMaxTorque ?? 0,
          props.motorMaxAcceleration ?? 500000);
        this.limitRestitutionAngular(state, a, b, axis,
          props.limitsEnabled, props.lowerAngle ?? -45,
          props.upperAngle ?? 45, props.restitution ?? 0,
          hingeAngleDeg(ends.a.quaternion, ends.b.quaternion));
        break;
      case 'PrismaticConstraint':
        linearDrive(props.actuatorType, props.speed ?? 0,
          props.targetPosition ?? 0, props.motorMaxForce ?? 0,
          props.servoMaxForce ?? 0,
          props.motorMaxAcceleration ?? 1e12);
        this.limitRestitutionLinear(state, a, ends.a.position, b,
          ends.b.position, axis, props.limitsEnabled,
          props.lowerLimit ?? 0, props.upperLimit ?? 5,
          props.restitution ?? 0);
        break;
      case 'CylindricalConstraint':
        linearDrive(props.actuatorType, props.speed ?? 0,
          props.targetPosition ?? 0, props.motorMaxForce ?? 0,
          props.servoMaxForce ?? 0,
          props.motorMaxAcceleration ?? 1e12);
        angularDrive(props.angularActuatorType,
          props.angularSpeed ?? 0, props.targetAngle ?? 0,
          props.motorMaxTorque ?? 0, props.servoMaxTorque ?? 0,
          props.motorMaxAngularAcceleration ?? 500000);
        this.limitRestitutionLinear(state, a, ends.a.position, b,
          ends.b.position, axis, props.limitsEnabled,
          props.lowerLimit ?? 0, props.upperLimit ?? 5,
          props.restitution ?? 0);
        this.limitRestitutionAngular(state, a, b, axis,
          props.angularLimitsEnabled, props.lowerAngle ?? -45,
          props.upperAngle ?? 45, props.angularRestitution ?? 0,
          hingeAngleDeg(ends.a.quaternion, ends.b.quaternion));
        break;
      case 'RopeConstraint': {
        const delta = ends.b.position.clone().sub(ends.a.position);
        const dist = delta.length();
        const limit = props.winchEnabled
          ? Math.max(state.winchLength, props.length ?? 5)
          : Math.max(props.length ?? 5, 0);
        if (dist >= limit - 1e-6 && dist > 1e-9) {
          const n = delta.divideScalar(dist);
          const relVel = this.pointVelocity(b, ends.b.position)
            .sub(this.pointVelocity(a, ends.a.position)).dot(n);
          const restitution = clamp(props.restitution ?? 0, 0, 1);
          const target = state.impactLinear > 1
            ? -restitution * state.impactLinear : 0;
          if (relVel > target) {
            this.driveLinear(state, a, ends.a.position, b,
              ends.b.position, n, target, 1e12, 1e12, h);
          }
        }
        break;
      }
      case 'BallSocketConstraint': {
        const maxFriction = Math.abs(props.maxFrictionTorque ?? 0);
        if (maxFriction > 0) {
          const relOmega = b.angularVelocity.clone()
            .sub(a.angularVelocity);
          const magnitude = relOmega.length();
          if (magnitude > 1e-9) {
            this.driveAngular(state, a, b,
              relOmega.divideScalar(magnitude), 0,
              maxFriction, 1e12, h);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  /** Proyeksi kecepatan joint tanpa mengonsumsi cap impuls
   * motor/servo (akumulasi disimpan/dikembalikan). */
  private projectConstraintVelocity(
    state: ConstraintState, h: number,
  ): void {
    const ends = this.endpoints(state);
    if (!ends?.b || state.className === 'Torque') return;
    const a = ends.a.body;
    const b = ends.b.body;
    const axis = attachmentAxis(ends.a.quaternion);
    const savedLinear = state.impulseLinear;
    const savedAngular = state.impulseAngular;
    const projectPoint = (
      pA: THREE.Vector3, pB: THREE.Vector3,
      axes: THREE.Vector3[],
    ) => {
      for (const n of axes) {
        state.impulseLinear = 0;
        this.driveLinear(state, a, pA, b, pB, n, 0, 1e12, 1e12, h);
      }
    };
    const projectAngular = (axes: THREE.Vector3[]) => {
      for (const n of axes) {
        state.impulseAngular = 0;
        this.driveAngular(state, a, b, n, 0, 1e12, 1e12, h);
      }
    };
    const allAxes = [
      new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 1),
    ];
    switch (state.className) {
      case 'WeldConstraint':
        projectPoint(b.position.clone(), b.position.clone(), allAxes);
        projectAngular(allAxes);
        break;
      case 'HingeConstraint':
        projectPoint(ends.a.position, ends.b.position, allAxes);
        projectAngular(perpendicularBasis(axis));
        break;
      case 'BallSocketConstraint':
        projectPoint(ends.a.position, ends.b.position, allAxes);
        break;
      case 'RodConstraint': {
        const delta = ends.b.position.clone().sub(ends.a.position);
        if (delta.lengthSq() > 1e-12) {
          projectPoint(ends.a.position, ends.b.position,
            [delta.normalize()]);
        }
        break;
      }
      case 'RopeConstraint': {
        const delta = ends.b.position.clone().sub(ends.a.position);
        const dist = delta.length();
        const limit = state.props.winchEnabled
          ? Math.max(state.winchLength, state.props.length ?? 5)
          : Math.max(state.props.length ?? 5, 0);
        if (dist >= limit - 1e-6 && dist > 1e-9) {
          const n = delta.divideScalar(dist);
          const relVel = this.pointVelocity(b, ends.b.position)
            .sub(this.pointVelocity(a, ends.a.position)).dot(n);
          if (relVel > 0) {
            projectPoint(ends.a.position, ends.b.position, [n]);
          }
        }
        break;
      }
      case 'PrismaticConstraint':
        projectPoint(ends.a.position, ends.b.position,
          perpendicularBasis(axis));
        projectAngular(allAxes);
        break;
      case 'CylindricalConstraint':
        projectPoint(ends.a.position, ends.b.position,
          perpendicularBasis(axis));
        projectAngular(perpendicularBasis(axis));
        break;
      default:
        break;
    }
    state.impulseLinear = savedLinear;
    state.impulseAngular = savedAngular;
  }

  private limitRestitutionLinear(
    state: ConstraintState, a: Body, pA: THREE.Vector3,
    b: Body, pB: THREE.Vector3, axis: THREE.Vector3,
    limitsEnabled: boolean | undefined, lower: number,
    upper: number, restitution: number,
  ): void {
    if (!limitsEnabled) return;
    const pos = pB.clone().sub(pA).dot(axis);
    const lo = Math.min(lower, upper);
    const hi = Math.max(lower, upper);
    const relVel = this.pointVelocity(b, pB)
      .sub(this.pointVelocity(a, pA)).dot(axis);
    const bounce = clamp(restitution, 0, 1);
    if (pos >= hi - 1e-6 && (relVel > 0 || state.impactLinear > 1)) {
      const target = state.impactLinear > 1
        ? -bounce * state.impactLinear : 0;
      this.driveLinear(state, a, pA, b, pB, axis, target,
        1e12, 1e12, FIXED_DT / SUBSTEPS);
    } else if (pos <= lo + 1e-6 && (relVel < 0 || state.impactLinear < -1)) {
      const target = state.impactLinear < -1
        ? -bounce * state.impactLinear : 0;
      this.driveLinear(state, a, pA, b, pB, axis, target,
        1e12, 1e12, FIXED_DT / SUBSTEPS);
    }
  }

  private limitRestitutionAngular(
    state: ConstraintState, a: Body, b: Body,
    axis: THREE.Vector3, limitsEnabled: boolean | undefined,
    lower: number, upper: number, restitution: number,
    angleDeg: number,
  ): void {
    if (!limitsEnabled) return;
    const lo = Math.min(lower, upper);
    const hi = Math.max(lower, upper);
    const relOmega = b.angularVelocity.clone()
      .sub(a.angularVelocity).dot(axis);
    const bounce = clamp(restitution, 0, 1);
    if (angleDeg >= hi - 1e-4 && (relOmega > 0 || state.impactAngular > 1)) {
      const target = state.impactAngular > 1
        ? -bounce * state.impactAngular : 0;
      this.driveAngular(state, a, b, axis, target, 1e12, 1e12,
        FIXED_DT / SUBSTEPS);
    } else if (angleDeg <= lo + 1e-4 && (relOmega < 0 || state.impactAngular < -1)) {
      const target = state.impactAngular < -1
        ? -bounce * state.impactAngular : 0;
      this.driveAngular(state, a, b, axis, target, 1e12, 1e12,
        FIXED_DT / SUBSTEPS);
    }
  }

  // ---------------------------------------------------------- kontak

  private worldHalfExtents(body: Body): THREE.Vector3 {
    const half = body.size.clone().multiplyScalar(0.5);
    const m = new THREE.Matrix4()
      .makeRotationFromQuaternion(body.quaternion).elements;
    return new THREE.Vector3(
      Math.abs(m[0]!) * half.x + Math.abs(m[4]!) * half.y
        + Math.abs(m[8]!) * half.z,
      Math.abs(m[1]!) * half.x + Math.abs(m[5]!) * half.y
        + Math.abs(m[9]!) * half.z,
      Math.abs(m[2]!) * half.x + Math.abs(m[6]!) * half.y
        + Math.abs(m[10]!) * half.z,
    );
  }

  private contactPairs(): [Body, Body][] {
    const dynamic = [...this.bodies.values()]
      .filter((b) => b.dynamic && b.canCollide);
    if (dynamic.length === 0) return [];
    const welded = new Set<string>();
    for (const state of this.constraints.values()) {
      if (state.active && state.className === 'WeldConstraint'
        && state.props.part0Id && state.props.part1Id) {
        welded.add(`${state.props.part0Id}\0${state.props.part1Id}`);
        welded.add(`${state.props.part1Id}\0${state.props.part0Id}`);
      }
    }
    // Broadphase spatial hash; body raksasa dicek selalu.
    const cell = 16;
    const grid = new Map<string, Body[]>();
    const large: Body[] = [];
    const candidates = [...this.bodies.values()].filter((b) =>
      b.canCollide && !b.fallen && this.inWorkspace(b.id)
      && !this.isCharacterBody(b) && (b.dynamic || b.anchored));
    for (const body of candidates) {
      const half = this.worldHalfExtents(body);
      const min = body.position.clone().sub(half);
      const max = body.position.clone().add(half);
      const cellsX = Math.ceil((max.x - min.x) / cell);
      const cellsY = Math.ceil((max.y - min.y) / cell);
      const cellsZ = Math.ceil((max.z - min.z) / cell);
      if (!Number.isFinite(cellsX + cellsY + cellsZ)
        || cellsX * cellsY * cellsZ > 512
        || Math.abs(min.x) > 1e7 || Math.abs(max.x) > 1e7
        || Math.abs(min.y) > 1e7 || Math.abs(max.y) > 1e7
        || Math.abs(min.z) > 1e7 || Math.abs(max.z) > 1e7) {
        large.push(body);
        continue;
      }
      for (let x = Math.floor(min.x / cell);
        x <= Math.floor(max.x / cell); x++) {
        for (let y = Math.floor(min.y / cell);
          y <= Math.floor(max.y / cell); y++) {
          for (let z = Math.floor(min.z / cell);
            z <= Math.floor(max.z / cell); z++) {
            const key = `${x},${y},${z}`;
            const list = grid.get(key) ?? [];
            list.push(body);
            grid.set(key, list);
          }
        }
      }
    }
    const pairKeys = new Set<string>();
    const pairs: [Body, Body][] = [];
    const consider = (a: Body, b: Body) => {
      if (a === b || (!a.dynamic && !b.dynamic)) return;
      const [first, second] = a.id < b.id ? [a, b] : [b, a];
      const key = `${first.id}\0${second.id}`;
      if (pairKeys.has(key) || welded.has(key)) return;
      pairKeys.add(key);
      pairs.push([first, second]);
    };
    for (const list of grid.values()) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          consider(list[i]!, list[j]!);
        }
      }
    }
    for (const body of large) {
      for (const other of candidates) consider(body, other);
    }
    pairs.sort((p, q) => p[0].id === q[0].id
      ? (p[1].id < q[1].id ? -1 : 1)
      : (p[0].id < q[0].id ? -1 : 1));
    return pairs;
  }

  private solveCollisions(): void {
    for (const [a, b] of this.cachedContactPairs ?? this.contactPairs()) {
      const halfA = this.worldHalfExtents(a);
      const halfB = this.worldHalfExtents(b);
      const delta = b.position.clone().sub(a.position);
      const overlap = new THREE.Vector3(
        halfA.x + halfB.x - Math.abs(delta.x),
        halfA.y + halfB.y - Math.abs(delta.y),
        halfA.z + halfB.z - Math.abs(delta.z));
      if (overlap.x <= 0 || overlap.y <= 0 || overlap.z <= 0) continue;
      // Sumbu penetrasi terkecil; tie deterministik x<y<z.
      let axisIndex = 0;
      if (overlap.y < overlap.x && overlap.y <= overlap.z) axisIndex = 1;
      else if (overlap.z < overlap.x && overlap.z < overlap.y) axisIndex = 2;
      const components = [delta.x, delta.y, delta.z];
      const overlaps = [overlap.x, overlap.y, overlap.z];
      const sign = components[axisIndex]! >= 0 ? 1 : -1;
      const n = new THREE.Vector3(
        axisIndex === 0 ? sign : 0,
        axisIndex === 1 ? sign : 0,
        axisIndex === 2 ? sign : 0);
      const invA = this.inverseMass(a);
      const invB = this.inverseMass(b);
      const total = invA + invB;
      if (!(total > 0)) continue;
      const depth = overlaps[axisIndex]!;
      a.position.addScaledVector(n, -depth * invA / total);
      b.position.addScaledVector(n, depth * invB / total);
    }
  }

  private solveContactVelocity(h: number): void {
    for (const [a, b] of this.cachedContactPairs ?? this.contactPairs()) {
      const halfA = this.worldHalfExtents(a);
      const halfB = this.worldHalfExtents(b);
      const delta = b.position.clone().sub(a.position);
      const overlap = new THREE.Vector3(
        halfA.x + halfB.x - Math.abs(delta.x),
        halfA.y + halfB.y - Math.abs(delta.y),
        halfA.z + halfB.z - Math.abs(delta.z));
      if (overlap.x < -0.02 || overlap.y < -0.02
        || overlap.z < -0.02) continue;
      let axisIndex = 0;
      if (overlap.y < overlap.x && overlap.y <= overlap.z) axisIndex = 1;
      else if (overlap.z < overlap.x && overlap.z < overlap.y) axisIndex = 2;
      const components = [delta.x, delta.y, delta.z];
      const sign = components[axisIndex]! >= 0 ? 1 : -1;
      const n = new THREE.Vector3(
        axisIndex === 0 ? sign : 0,
        axisIndex === 1 ? sign : 0,
        axisIndex === 2 ? sign : 0);
      const relVel = b.velocity.clone().sub(a.velocity);
      const normalVel = relVel.dot(n);
      const invA = this.inverseMass(a);
      const invB = this.inverseMass(b);
      const total = invA + invB;
      if (!(total > 0)) continue;
      if (normalVel < 0) {
        const impulse = -normalVel / total;
        a.velocity.addScaledVector(n, -impulse * invA);
        b.velocity.addScaledVector(n, impulse * invB);
      }
      // Friksi Coulomb aproksimasi: perubahan kecepatan
      // tangensial relatif per substep dibatasi mu*g*h, bukan
      // separuh kecepatan (slider di atas kontak tidak macet).
      const tangent = relVel.clone()
        .addScaledVector(n, -normalVel);
      const tangentSpeed = tangent.length();
      if (tangentSpeed > 1e-12) {
        const dv = Math.min(tangentSpeed,
          0.5 * Math.abs(this.gravity) * h);
        tangent.multiplyScalar(-dv / tangentSpeed / total);
      }
      const frictionImpulse = tangent;
      a.velocity.addScaledVector(frictionImpulse, -invA);
      b.velocity.addScaledVector(frictionImpulse, invB);
      if (axisIndex === 1) {
        // Kontak lantai: redam putaran supaya kotak diam.
        if (a.dynamic) a.angularVelocity.multiplyScalar(0.8);
        if (b.dynamic) b.angularVelocity.multiplyScalar(0.8);
      }
    }
  }

  private measureAll(): void {
    for (const state of this.constraints.values()) {
      const ends = this.endpoints(state);
      if (!ends?.b) {
        state.currentAngle = 0;
        state.currentPosition = 0;
        state.currentLength = 0;
        continue;
      }
      const axis = attachmentAxis(ends.a.quaternion);
      state.currentLength = ends.b.position.distanceTo(ends.a.position);
      state.currentPosition = ends.b.position.clone()
        .sub(ends.a.position).dot(axis);
      state.currentAngle = state.className === 'BallSocketConstraint'
        ? Math.acos(clamp(axis.dot(
          attachmentAxis(ends.b.quaternion)), -1, 1)) / DEG
        : hingeAngleDeg(ends.a.quaternion, ends.b.quaternion);
    }
  }
}

function attachmentAxis(quaternion: THREE.Quaternion): THREE.Vector3 {
  return new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion)
    .normalize();
}

function perpendicularBasis(axis: THREE.Vector3): THREE.Vector3[] {
  const helper = Math.abs(axis.y) < 0.9
    ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = axis.clone().cross(helper).normalize();
  const v = axis.clone().cross(u).normalize();
  return [u, v];
}

/** Cross terkompensasi (Dekker two-product + two-sum):
 * komponen a*b-c*d dihitung nyaris eksak untuk input
 * double, jadi arah cross sumbu nyaris berlawanan tidak
 * rusak kanselasi (cross naif bisa miring ~0,13 dot
 * terhadap sumbu kini pada contoh adversarial). Input
 * sumbu satuan: tidak ada overflow split Dekker. */
function crossCompensated(
  a: THREE.Vector3, b: THREE.Vector3,
): THREE.Vector3 {
  const prodErr = (x: number, y: number, p: number) => {
    const split = (v: number) => {
      const c = 134217729 * v;
      const hi = c - (c - v);
      return [hi, v - hi] as const;
    };
    const [xHi, xLo] = split(x);
    const [yHi, yLo] = split(y);
    return ((xHi * yHi - p) + xHi * yLo + xLo * yHi)
      + xLo * yLo;
  };
  const comp = (x1: number, y1: number,
    x2: number, y2: number) => {
    const p1 = x1 * y1;
    const p2 = x2 * y2;
    const sum = p1 - p2;
    const bb = sum - p1;
    const sumErr = (p1 - (sum - bb)) + (-p2 - bb);
    return sum + (sumErr
      + (prodErr(x1, y1, p1) - prodErr(x2, y2, p2)));
  };
  return new THREE.Vector3(
    comp(a.y, b.z, a.z, b.y),
    comp(a.z, b.x, a.x, b.z),
    comp(a.x, b.y, a.y, b.x));
}

/** Error rotvec penyelarasan sumbu primer: busur terpendek
 * bertanda dari sumbu kini ke sumbu target (magnitudo sudut
 * [0, pi], sumbu tegak lurus sumbu kini). Selama cross
 * tak-nol teresolusi — dihitung terkompensasi dan
 * dinormalisasi dengan skala komponen terbesar supaya
 * tidak underflow (komponen 1e-170 tetap menentukan arah)
 * — arah error adalah arah cross persis, jadi tanda dan
 * bidang busur mengikuti geometri bahkan pada pi-5e-13.
 * Hanya cross persis nol yang memakai fallback: sejajar =
 * vektor nol (tanpa torsi); berlawanan persis (servo lama
 * stall selamanya di sini) dipilih sumbu tegak lurus
 * deterministik cross(sumbu kini, sumbu dunia paling tidak
 * sejajar, ikat X<Y<Z dengan toleransi komponen ~1e-16)
 * bermagnitudo pi. */
export function primaryAxisError(
  current: THREE.Vector3, target: THREE.Vector3,
): THREE.Vector3 {
  // Cross/dot dari input mentah, BUKAN sesudah normalisasi
  // per sumbu: normalisasi bisa membulatkan komponen kecil
  // penentu tanda busur nyaris setengah putaran sampai
  // hilang, lalu fallback mengambil arah berlawanan.
  // Panjang berskala komponen terbesar (anti over/underflow);
  // sumbu kini ternormalisasi hanya untuk proyeksi/fallback.
  const scaledLength = (v: THREE.Vector3) => {
    const m = Math.max(Math.abs(v.x), Math.abs(v.y),
      Math.abs(v.z));
    if (m === 0) return 0;
    const x = v.x / m;
    const y = v.y / m;
    const z = v.z / m;
    return m * Math.sqrt(x * x + y * y + z * z);
  };
  const lenC = scaledLength(current);
  const lenT = scaledLength(target);
  if (lenC === 0 || lenT === 0) return new THREE.Vector3();
  const c = new THREE.Vector3(
    current.x / lenC, current.y / lenC, current.z / lenC);
  const cross = crossCompensated(current, target);
  const cos = clamp(
    (current.dot(target) / lenC) / lenT, -1, 1);
  const maxComp = Math.max(
    Math.abs(cross.x), Math.abs(cross.y), Math.abs(cross.z));
  if (maxComp > 0) {
    // Bagi per komponen, bukan divideScalar: Three.js
    // mengalikan resiprokal, yang jadi Infinity untuk
    // maxComp subnormal (mis. 1e-310) dan meng-NaN-kan
    // komponen nol.
    const scaled = new THREE.Vector3(
      cross.x / maxComp, cross.y / maxComp,
      cross.z / maxComp);
    const scaledLen = scaled.length();
    const sin = ((maxComp / lenC) / lenT) * scaledLen;
    const dir = scaled.divideScalar(scaledLen);
    // Proyeksikan tegak lurus sumbu kini persis (sisa
    // rounding pembagian tidak boleh jadi torsi twist).
    dir.addScaledVector(c, -dir.dot(c));
    const dirLen = dir.length();
    if (dirLen > 0.5) dir.divideScalar(dirLen);
    return dir.multiplyScalar(Math.atan2(sin, cos));
  }
  if (cos > 0) return new THREE.Vector3();
  // Toleransi ikat: komponen ~1e-16 (sin pi) tidak boleh
  // menggeser pilihan sumbu fallback.
  const abs = [Math.abs(c.x), Math.abs(c.y), Math.abs(c.z)];
  const min = Math.min(...abs);
  const ref = abs[0]! <= min + 1e-9
    ? new THREE.Vector3(1, 0, 0)
    : abs[1]! <= min + 1e-9
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(0, 0, 1);
  return c.cross(ref).normalize().multiplyScalar(Math.PI);
}

function quaternionRotvec(q: THREE.Quaternion): THREE.Vector3 {
  const normalized = q.clone().normalize();
  const w = clamp(normalized.w, -1, 1);
  const angle = 2 * Math.acos(Math.abs(w));
  const sinHalf = Math.sqrt(Math.max(1 - w * w, 0));
  if (sinHalf < 1e-9 || angle < 1e-12) {
    return new THREE.Vector3(
      normalized.x, normalized.y, normalized.z).multiplyScalar(2);
  }
  const sign = w < 0 ? -1 : 1;
  return new THREE.Vector3(
    normalized.x, normalized.y, normalized.z)
    .multiplyScalar(sign * angle / sinHalf);
}

/** Sudut bertanda (derajat) rotasi attachment B terhadap A
 * mengelilingi sumbu X A, dari proyeksi sumbu Y. */
function hingeAngleDeg(
  qa: THREE.Quaternion, qb: THREE.Quaternion,
): number {
  const axis = attachmentAxis(qa);
  const yA = new THREE.Vector3(0, 1, 0).applyQuaternion(qa);
  const yB = new THREE.Vector3(0, 1, 0).applyQuaternion(qb);
  const sin = axis.dot(yA.clone().cross(yB));
  const cos = yA.dot(yB);
  return Math.atan2(sin, cos) / DEG;
}
