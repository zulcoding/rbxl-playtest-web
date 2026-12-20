import type {
  BundleInstance,
  PlaytestBundle,
} from '../bundle/validateBundle';
import {
  readPartTransform, snapTransform,
  type GizmoMode, type PartTransform, type SnapConfig,
  type UDim2Tuple,
} from './gizmo';
import {
  isScriptClass, runContextFor, type ScriptSourceCommit,
} from './scriptEditor';

/**
 * S1 studio edit model (issue #21): logika murni di atas clone
 * bundle. State Edit tidak pernah dibagi dengan Play — playBundle()
 * mengembalikan deep clone, mutasi runtime Luau/bridge di clone
 * itu tidak bisa mengotori bundle edit, collider, atau undo stack.
 * Undo/redo snapshot bundle edit (cap 50), deterministik, tanpa DOM.
 */

export const STUDIO_UNDO_CAP = 50;

/** Kelas yang bisa dibuat dari Explorer S1 (Instance.new). */
export const CREATABLE_CLASSES = [
  'Part', 'WedgePart', 'CornerWedgePart', 'TrussPart', 'Model',
  'Folder', 'SpawnLocation', 'ProximityPrompt', 'Script',
  'LocalScript', 'ModuleScript', 'RemoteEvent', 'TextLabel',
  'TextButton', 'Frame', 'PointLight', 'SpotLight', 'SurfaceLight', 'Humanoid',
  // GUI advanced (ADR-0054).
  'ScreenGui', 'ScrollingFrame', 'CanvasGroup', 'TextBox',
  'ImageLabel', 'ImageButton', 'ViewportFrame', 'WorldModel',
  'Camera', 'UICorner', 'UIStroke', 'UIPadding', 'UIListLayout',
  'UIGridLayout', 'UITableLayout', 'UIPageLayout',
  'UIGradient', 'UIScale', 'UIFlexItem',
  'UIAspectRatioConstraint', 'UISizeConstraint',
  'UITextSizeConstraint',
  'Attachment', 'ParticleEmitter', 'Beam', 'Trail',
  'Fire', 'Smoke', 'Sparkles',
  'MeshPart', 'SpecialMesh', 'BlockMesh', 'CylinderMesh',
  'Sound', 'SoundGroup',
  'Animation', 'Animator', 'AnimationController',
  'KeyframeSequence', 'Keyframe', 'Pose', 'KeyframeMarker',
  'WeldConstraint', 'HingeConstraint', 'SpringConstraint',
  'RopeConstraint', 'RodConstraint', 'BallSocketConstraint',
  'PrismaticConstraint', 'CylindricalConstraint', 'Torque',
  'BodyVelocity', 'BodyForce', 'BodyGyro', 'BodyPosition',
  'AlignPosition', 'AlignOrientation',
  'LinearVelocity', 'AngularVelocity',
  'PathfindingLink', 'PathfindingModifier',
] as const;

const clone = <T>(value: T): T => structuredClone(value);

export interface StudioState {
  bundle: PlaytestBundle;
  selectedId: string | null;
  undo: PlaytestBundle[];
  redo: PlaytestBundle[];
}

function defaultProperties(className: string): Record<string, unknown> {
  const part = {
    Anchored: true,
    CFrame: {
      $type: 'CFrame',
      value: { position: [0, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    },
    Size: { $type: 'Vector3', value: [4, 1, 2] },
    Color: { $type: 'Color3', value: [0.64, 0.64, 0.65] },
    Material: { $type: 'Enum', value: { enum: 'Material', name: 'Plastic' } },
  };
  switch (className) {
    case 'Part': case 'WedgePart': case 'CornerWedgePart':
    case 'TrussPart': case 'SpawnLocation':
      return clone(part);
    case 'MeshPart':
      return { ...part, Size: { $type: 'Vector3', value: [4, 1.2, 2] },
        MeshId: '', TextureID: '', DoubleSided: false,
        CollisionFidelity: { $type: 'Enum', value: { enum: 'CollisionFidelity', name: 'Default' } },
        RenderFidelity: { $type: 'Enum', value: { enum: 'RenderFidelity', name: 'Automatic' } } };
    case 'SpecialMesh': case 'BlockMesh': case 'CylinderMesh':
      return {
        Scale: { $type: 'Vector3', value: [1, 1, 1] },
        Offset: { $type: 'Vector3', value: [0, 0, 0] },
        VertexColor: { $type: 'Vector3', value: [1, 1, 1] },
        // Sphere untuk pratinjau Explorer; Instance.new tetap Head.
        ...(className === 'SpecialMesh' ? { MeshId: '', TextureId: '',
          MeshType: { $type: 'Enum', value: { enum: 'MeshType', name: 'Sphere' } } }
          : { Bevel: 0, Bulge: 0 }),
      };
    case 'Sound':
      return {
        SoundId: '', Volume: 0.5, PlaybackSpeed: 1, Looped: false,
        Playing: false, TimePosition: 0,
        RollOffMode: { $type: 'Enum', value: { enum: 'RollOffMode', name: 'Inverse' } },
        RollOffMinDistance: 10, RollOffMaxDistance: 10000,
        SoundGroup: { $type: 'Ref', value: null },
      };
    case 'SoundGroup':
      return { Volume: 0.5 };
    case 'Animation':
      return { AnimationId: '' };
    case 'Animator': case 'AnimationController':
      return {};
    case 'KeyframeSequence':
      return {
        Loop: true,
        Priority: { $type: 'Enum', value: { enum: 'AnimationPriority', name: 'Action' } },
        AuthoredHipHeight: 2,
      };
    case 'Keyframe':
      return { Time: 0 };
    case 'Pose':
      return {
        CFrame: { $type: 'CFrame', value: {
          position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        } },
        Weight: 1,
        EasingStyle: { $type: 'Enum', value: { enum: 'PoseEasingStyle', name: 'Linear' } },
        EasingDirection: { $type: 'Enum', value: { enum: 'PoseEasingDirection', name: 'In' } },
      };
    case 'KeyframeMarker':
      return { Value: '' };
    // Constraint physics (ADR-0053): default Lune; endpoint
    // Ref null diisi user, solver memberi warning invalid.
    case 'WeldConstraint':
      return { Enabled: true,
        Part0: { $type: 'Ref', value: null },
        Part1: { $type: 'Ref', value: null } };
    case 'HingeConstraint':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        ActuatorType: { $type: 'Enum', value: { enum: 'ActuatorType', name: 'None' } },
        AngularSpeed: 0, LimitsEnabled: false,
        LowerAngle: -45, UpperAngle: 45, MotorMaxTorque: 0,
        MotorMaxAcceleration: 500000, Restitution: 0,
        ServoMaxTorque: 0, TargetAngle: 0,
        AngularResponsiveness: 45, Radius: 0.15 };
    case 'SpringConstraint':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        Coils: 3, Damping: 0, FreeLength: 1,
        LimitsEnabled: false, MaxLength: 5, MinLength: 0,
        Radius: 0.4, Stiffness: 0, Thickness: 0.1 };
    case 'RopeConstraint':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        Length: 5, Restitution: 0, Thickness: 0.1,
        WinchEnabled: false, WinchForce: 10000,
        WinchResponsiveness: 45, WinchSpeed: 2, WinchTarget: 5 };
    case 'RodConstraint':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        Length: 5, LimitAngle0: 90, LimitAngle1: 90,
        LimitsEnabled: false, Thickness: 0.1 };
    case 'BallSocketConstraint':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        LimitsEnabled: false, MaxFrictionTorque: 0,
        Radius: 0.15, Restitution: 0,
        TwistLimitsEnabled: false, UpperAngle: 45,
        TwistLowerAngle: -45, TwistUpperAngle: 45 };
    case 'PrismaticConstraint':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        ActuatorType: { $type: 'Enum', value: { enum: 'ActuatorType', name: 'None' } },
        LimitsEnabled: false, LowerLimit: 0, UpperLimit: 5,
        MotorMaxForce: 0, Restitution: 0, ServoMaxForce: 0,
        Size: 0.15, Speed: 0, TargetPosition: 0 };
    case 'CylindricalConstraint':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        ActuatorType: { $type: 'Enum', value: { enum: 'ActuatorType', name: 'None' } },
        AngularActuatorType: { $type: 'Enum', value: { enum: 'ActuatorType', name: 'None' } },
        AngularLimitsEnabled: false, AngularRestitution: 0,
        AngularSpeed: 0, InclinationAngle: 0,
        LimitsEnabled: false, LowerAngle: -45, LowerLimit: 0,
        MotorMaxAngularAcceleration: 500000, MotorMaxForce: 0,
        MotorMaxTorque: 0, Restitution: 0, ServoMaxForce: 0,
        ServoMaxTorque: 0, Size: 0.15, Speed: 0, TargetAngle: 0,
        TargetPosition: 0, UpperAngle: 45, UpperLimit: 5,
        AngularResponsiveness: 45 };
    case 'Torque':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        RelativeTo: { $type: 'Enum', value: { enum: 'ActuatorRelativeTo', name: 'Attachment0' } },
        Torque: { $type: 'Vector3', value: [0, 0, 0] } };
    // Mover lokal (ADR-0057): default Lune; legacy tanpa
    // Enabled, modern endpoint Ref null diisi user.
    case 'BodyVelocity':
      return {
        Velocity: { $type: 'Vector3', value: [0, 2, 0] },
        MaxForce: { $type: 'Vector3', value: [4000, 4000, 4000] },
        P: 1250 };
    case 'BodyForce':
      return { Force: { $type: 'Vector3', value: [0, 1, 0] } };
    case 'BodyGyro':
      return {
        CFrame: { $type: 'CFrame', value: {
          position: [0, 0, 0],
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        MaxTorque: { $type: 'Vector3', value: [400000, 0, 400000] },
        P: 3000, D: 500 };
    case 'BodyPosition':
      return {
        Position: { $type: 'Vector3', value: [0, 50, 0] },
        MaxForce: { $type: 'Vector3', value: [4000, 4000, 4000] },
        P: 10000, D: 1250 };
    case 'AlignPosition':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        Mode: { $type: 'Enum', value: { enum: 'PositionAlignmentMode', name: 'TwoAttachment' } },
        Position: { $type: 'Vector3', value: [0, 0, 0] },
        MaxForce: 10000, Responsiveness: 10,
        RigidityEnabled: false, ReactionForceEnabled: false,
        ApplyAtCenterOfMass: false };
    case 'AlignOrientation':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        Mode: { $type: 'Enum', value: { enum: 'OrientationAlignmentMode', name: 'TwoAttachment' } },
        CFrame: { $type: 'CFrame', value: {
          position: [0, 0, 0],
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        MaxTorque: 10000, Responsiveness: 10,
        RigidityEnabled: false, ReactionTorqueEnabled: false,
        PrimaryAxisOnly: false,
        AlignType: { $type: 'Enum', value: { enum: 'AlignType', name: 'AllAxes' } } };
    case 'LinearVelocity':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        VectorVelocity: { $type: 'Vector3', value: [0, 0, 0] },
        PlaneVelocity: { $type: 'Vector2', value: [0, 0] },
        LineVelocity: 0,
        VelocityConstraintMode: { $type: 'Enum', value: { enum: 'VelocityConstraintMode', name: 'Vector' } },
        MaxForce: 1000,
        MaxAxesForce: { $type: 'Vector3', value: [1000, 1000, 1000] },
        MaxPlanarAxesForce: { $type: 'Vector2', value: [1000, 1000] },
        ForceLimitsEnabled: true,
        ForceLimitMode: { $type: 'Enum', value: { enum: 'ForceLimitMode', name: 'Magnitude' } },
        RelativeTo: { $type: 'Enum', value: { enum: 'ActuatorRelativeTo', name: 'World' } },
        LineDirection: { $type: 'Vector3', value: [1, 0, 0] },
        PrimaryTangentAxis: { $type: 'Vector3', value: [1, 0, 0] },
        SecondaryTangentAxis: { $type: 'Vector3', value: [0, 1, 0] },
        ReactionForceEnabled: true };
    case 'AngularVelocity':
      return { Enabled: true, Visible: false,
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        AngularVelocity: { $type: 'Vector3', value: [0, 0, 0] },
        MaxTorque: 0,
        RelativeTo: { $type: 'Enum', value: { enum: 'ActuatorRelativeTo', name: 'World' } },
        ReactionTorqueEnabled: false };
    // Pathfinding lokal (ADR-0058): default Lune.
    case 'PathfindingLink':
      return {
        Attachment0: { $type: 'Ref', value: null },
        Attachment1: { $type: 'Ref', value: null },
        Label: '', IsBidirectional: true };
    case 'PathfindingModifier':
      return { Label: '', PassThrough: false };
    case 'ProximityPrompt':
      return { ActionText: 'Interaksi', ObjectText: '', MaxActivationDistance: 10 };
    case 'TextLabel': case 'TextButton':
      return {
        Text: className, TextSize: 18,
        Size: { $type: 'UDim2', value: [0, 200, 0, 40] },
        Position: { $type: 'UDim2', value: [0, 16, 0, 16] },
      };
    case 'Frame': case 'ScrollingFrame': case 'CanvasGroup':
    case 'ViewportFrame':
      return {
        Size: { $type: 'UDim2', value: [0, 200, 0, 120] },
        Position: { $type: 'UDim2', value: [0, 16, 0, 16] },
        ...(className === 'ScrollingFrame' ? {
          CanvasSize: { $type: 'UDim2', value: [0, 0, 2, 0] },
          CanvasPosition: { $type: 'Vector2', value: [0, 0] },
          ScrollBarThickness: 12, ScrollingEnabled: true,
          ScrollingDirection: { $type: 'Enum', value: { enum: 'ScrollingDirection', name: 'XY' } },
        } : {}),
        ...(className === 'ViewportFrame' ? {
          Ambient: { $type: 'Color3', value: [0.78431374, 0.78431374, 0.78431374] },
          LightColor: { $type: 'Color3', value: [0.54901963, 0.54901963, 0.54901963] },
          LightDirection: { $type: 'Vector3', value: [-1, -1, -1] },
          ImageColor3: { $type: 'Color3', value: [1, 1, 1] },
          ImageTransparency: 0,
          CurrentCamera: { $type: 'Ref', value: null },
        } : {}),
      };
    case 'ScreenGui':
      return { Enabled: true, DisplayOrder: 0, ResetOnSpawn: true };
    case 'TextBox':
      return {
        Text: '', PlaceholderText: 'Ketik di sini', TextSize: 18,
        Size: { $type: 'UDim2', value: [0, 200, 0, 40] },
        Position: { $type: 'UDim2', value: [0, 16, 0, 16] },
        ClearTextOnFocus: true, MultiLine: false, TextEditable: true,
      };
    case 'ImageLabel': case 'ImageButton':
      return {
        Image: '',
        ...(className === 'ImageButton'
          ? { HoverImage: '', PressedImage: '', AutoButtonColor: true }
          : {}),
        Size: { $type: 'UDim2', value: [0, 100, 0, 100] },
        Position: { $type: 'UDim2', value: [0, 16, 0, 16] },
      };
    case 'WorldModel':
      return {};
    case 'Camera':
      return {
        FieldOfView: 70,
        CFrame: { $type: 'CFrame', value: {
          position: [0, 3, 10], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        } },
      };
    case 'UICorner':
      return { CornerRadius: { $type: 'UDim', value: [0, 8] } };
    case 'UIStroke':
      return {
        Enabled: true, Thickness: 1, Transparency: 0,
        Color: { $type: 'Color3', value: [0, 0, 0] },
        ApplyStrokeMode: { $type: 'Enum', value: { enum: 'ApplyStrokeMode', name: 'Contextual' } },
        LineJoinMode: { $type: 'Enum', value: { enum: 'LineJoinMode', name: 'Round' } },
      };
    case 'UIPadding':
      return {
        PaddingLeft: { $type: 'UDim', value: [0, 8] },
        PaddingRight: { $type: 'UDim', value: [0, 8] },
        PaddingTop: { $type: 'UDim', value: [0, 8] },
        PaddingBottom: { $type: 'UDim', value: [0, 8] },
      };
    case 'UIListLayout':
      return {
        FillDirection: { $type: 'Enum', value: { enum: 'FillDirection', name: 'Vertical' } },
        Padding: { $type: 'UDim', value: [0, 4] },
        SortOrder: { $type: 'Enum', value: { enum: 'SortOrder', name: 'LayoutOrder' } },
        ItemLineAlignment: { $type: 'Enum', value: { enum: 'ItemLineAlignment', name: 'Automatic' } },
      };
    case 'UIGridLayout':
      return {
        CellSize: { $type: 'UDim2', value: [0, 64, 0, 64] },
        CellPadding: { $type: 'UDim2', value: [0, 5, 0, 5] },
        SortOrder: { $type: 'Enum', value: { enum: 'SortOrder', name: 'LayoutOrder' } },
      };
    case 'UITableLayout':
      return {
        FillDirection: { $type: 'Enum', value: { enum: 'FillDirection', name: 'Vertical' } },
        Padding: { $type: 'UDim2', value: [0, 0, 0, 0] },
        SortOrder: { $type: 'Enum', value: { enum: 'SortOrder', name: 'LayoutOrder' } },
        MajorAxis: { $type: 'Enum', value: { enum: 'TableMajorAxis', name: 'RowMajor' } },
        FillEmptySpaceColumns: false,
        FillEmptySpaceRows: false,
      };
    case 'UIPageLayout':
      // CurrentPage read-only: tidak ditulis default,
      // halaman pertama jadi aktif saat runtime.
      return {
        Animated: true, Circular: false, TweenTime: 1,
        FillDirection: { $type: 'Enum', value: { enum: 'FillDirection', name: 'Horizontal' } },
        Padding: { $type: 'UDim', value: [0, 0] },
        SortOrder: { $type: 'Enum', value: { enum: 'SortOrder', name: 'LayoutOrder' } },
        EasingDirection: { $type: 'Enum', value: { enum: 'EasingDirection', name: 'Out' } },
        EasingStyle: { $type: 'Enum', value: { enum: 'EasingStyle', name: 'Quad' } },
      };
    case 'UIFlexItem':
      return {
        FlexMode: { $type: 'Enum', value: { enum: 'UIFlexMode', name: 'None' } },
        GrowRatio: 1, ShrinkRatio: 1,
        ItemLineAlignment: { $type: 'Enum', value: { enum: 'ItemLineAlignment', name: 'Automatic' } },
      };
    case 'UIGradient':
      return {
        Enabled: true, Rotation: 0,
        Color: { $type: 'ColorSequence', value: [[0, [1, 1, 1]], [1, [1, 1, 1]]] },
        Transparency: { $type: 'NumberSequence', value: [[0, 0, 0], [1, 0, 0]] },
      };
    case 'UIScale':
      return { Scale: 1 };
    case 'UIAspectRatioConstraint':
      return { AspectRatio: 1 };
    case 'UISizeConstraint':
      return {
        MinSize: { $type: 'Vector2', value: [0, 0] },
        MaxSize: { $type: 'Vector2', value: [1000000000, 1000000000] },
      };
    case 'UITextSizeConstraint':
      return { MinTextSize: 1, MaxTextSize: 100 };
    case 'PointLight': case 'SpotLight': case 'SurfaceLight':
      return {
        Brightness: 1, Enabled: true, Shadows: false,
        Color: { $type: 'Color3', value: [1, 1, 1] },
        // Pertahankan Range template Studio untuk PointLight lama.
        ...(className === 'PointLight' ? { Range: 12 } : {
          Range: 16, Angle: 90, Face: { $type: 'Enum', value: { enum: 'NormalId', name: 'Front' } },
        }),
      };
    case 'Humanoid':
      return { WalkSpeed: 16, JumpHeight: 7.2, Health: 100, MaxHealth: 100 };
    case 'Attachment':
      return {
        CFrame: {
          $type: 'CFrame',
          value: { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        },
      };
    // Efek (ADR-0049): default terlihat; Beam/Trail butuh
    // Attachment0/Attachment1 diisi sebelum tampil.
    case 'ParticleEmitter':
      return {
        Enabled: true, Rate: 20,
        Lifetime: { $type: 'NumberRange', value: { min: 1, max: 2 } },
        Speed: { $type: 'NumberRange', value: { min: 3, max: 5 } },
        SpreadAngle: { $type: 'Vector2', value: [30, 30] },
        Texture: 'rbxasset://textures/particles/sparkles_main.dds',
        Color: {
          $type: 'ColorSequence',
          value: [
            [0, [1, 0.85, 0.3]],
            [1, [1, 0.4, 0.1]],
          ],
        },
        Size: {
          $type: 'NumberSequence',
          value: [
            [0, 0.6, 0],
            [1, 0.1, 0],
          ],
        },
        Transparency: {
          $type: 'NumberSequence',
          value: [
            [0, 0.1, 0],
            [1, 1, 0],
          ],
        },
      };
    case 'Beam':
      return {
        Enabled: true, Attachment0: null, Attachment1: null,
        Width0: 0.5, Width1: 0.5, FaceCamera: true,
        Color: {
          $type: 'ColorSequence',
          value: [
            [0, [0.3, 0.8, 1]],
            [1, [0.6, 0.4, 1]],
          ],
        },
        Transparency: {
          $type: 'NumberSequence',
          value: [
            [0, 0.25, 0],
            [1, 0.25, 0],
          ],
        },
      };
    case 'Trail':
      return {
        Enabled: true, Attachment0: null, Attachment1: null,
        Lifetime: 1, MinLength: 0.1, FaceCamera: false,
        Color: {
          $type: 'ColorSequence',
          value: [
            [0, [1, 0.6, 0.2]],
            [1, [1, 0.2, 0.2]],
          ],
        },
        Transparency: {
          $type: 'NumberSequence',
          value: [
            [0, 0.2, 0],
            [1, 1, 0],
          ],
        },
        WidthScale: {
          $type: 'NumberSequence',
          value: [
            [0, 1, 0],
            [1, 0, 0],
          ],
        },
      };
    // Preset klasik (ADR-0056): default Roblox terlihat.
    case 'Fire':
      return {
        Enabled: true, Heat: 9, Size: 5, TimeScale: 1,
        Color: { $type: 'Color3', value: [0.92549026, 0.54509807, 0.27450982] },
        SecondaryColor: {
          $type: 'Color3', value: [0.54509807, 0.3137255, 0.21568629],
        },
      };
    case 'Smoke':
      return {
        Enabled: true, Opacity: 0.5, RiseVelocity: 1, Size: 1,
        TimeScale: 1, Color: { $type: 'Color3', value: [1, 1, 1] },
      };
    case 'Sparkles':
      return {
        Enabled: true, TimeScale: 1,
        SparkleColor: {
          $type: 'Color3', value: [0.5647059, 0.098039225, 1],
        },
      };
    default:
      return {};
  }
}

export class StudioEditModel {
  bundle: PlaytestBundle;
  selectedId: string | null = null;
  private undoStack: PlaytestBundle[] = [];
  private redoStack: PlaytestBundle[] = [];
  /**
   * Transaksi drag BERPEMILIK (fix Dot PR#38 loop1): hanya owner
   * yang membuka yang bisa commit/cancel; operasi editor lain
   * (undo/redo/hapus/seleksi/property/mode) ditolak selama drag.
   * Snapshot sebelum drag disimpan di sini; checkpoint undo baru
   * ditulis saat commit DAN drag benar-benar mengubah bundle —
   * drag tanpa perubahan tidak mengotori undo/redo, cancel
   * mengembalikan bundle+seleksi persis sebelum drag.
   */
  private transaction: {
    owner: string;
    before: PlaytestBundle;
    selectedId: string | null;
    mutated: boolean;
  } | null = null;

  constructor(bundle: PlaytestBundle) {
    this.bundle = clone(bundle);
  }

  static fromState(state: StudioState): StudioEditModel {
    const model = new StudioEditModel(state.bundle);
    model.selectedId = state.selectedId;
    model.undoStack = clone(state.undo).slice(-STUDIO_UNDO_CAP);
    model.redoStack = clone(state.redo).slice(-STUDIO_UNDO_CAP);
    return model;
  }

  toState(): StudioState {
    return clone({
      bundle: this.bundle,
      selectedId: this.selectedId,
      undo: this.undoStack,
      redo: this.redoStack,
    });
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }

  byId(id: string): BundleInstance | undefined {
    return this.bundle.instances.find((i) => i.id === id);
  }

  childrenOf(parentId: string | null): BundleInstance[] {
    return this.bundle.instances.filter((i) => i.parentId === parentId);
  }

  get selected(): BundleInstance | null {
    return this.selectedId ? this.byId(this.selectedId) ?? null : null;
  }

  /** Seleksi ditolak selama drag (target drag tidak berpindah). */
  select(id: string | null): boolean {
    if (this.transaction && id !== this.selectedId) return false;
    this.selectedId = id !== null && this.byId(id) ? id : null;
    return true;
  }

  /** Deep clone untuk Play; mutasi runtime tidak menyentuh Edit. */
  playBundle(): PlaytestBundle {
    return clone(this.bundle);
  }

  /**
   * Checkpoint undo. Di dalam transaksi drag hanya apply drag
   * (internal) yang boleh menandai mutasi; checkpoint ditulis
   * saat commit. Operasi lain selama drag ditolak pemanggilnya
   * lewat guard `blockedByDrag`.
   */
  private checkpoint(): void {
    if (this.transaction) {
      this.transaction.mutated = true;
      return;
    }
    this.undoStack.push(clone(this.bundle));
    if (this.undoStack.length > STUDIO_UNDO_CAP) this.undoStack.shift();
    this.redoStack = [];
  }

  private get blockedByDrag(): boolean {
    return this.transaction !== null;
  }

  undo(): boolean {
    if (this.blockedByDrag) return false;
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(clone(this.bundle));
    this.bundle = prev;
    if (this.selectedId && !this.byId(this.selectedId)) {
      this.selectedId = null;
    }
    return true;
  }

  redo(): boolean {
    if (this.blockedByDrag) return false;
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(clone(this.bundle));
    this.bundle = next;
    if (this.selectedId && !this.byId(this.selectedId)) {
      this.selectedId = null;
    }
    return true;
  }

  private uniqueId(base: string): string {
    const taken = new Set(this.bundle.instances.map((i) => i.id));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base}-${n}`)) n += 1;
    return `${base}-${n}`;
  }

  /** Instance.new: buat di bawah parent (default Workspace/root). */
  createInstance(className: string, parentId?: string | null): string {
    if (this.blockedByDrag) {
      throw new Error('drag sedang berjalan: buat instance ditolak');
    }
    if (!(CREATABLE_CLASSES as readonly string[]).includes(className)) {
      throw new Error(`kelas tidak bisa dibuat di S1: ${className}`);
    }
    const parent = parentId !== undefined && parentId !== null
      ? this.byId(parentId)
      : this.bundle.instances.find((i) => i.className === 'Workspace')
        ?? this.bundle.instances.find((i) => i.parentId === null);
    if (!parent) throw new Error('parent tidak ditemukan');
    this.checkpoint();
    const slug = className.toLowerCase();
    const id = this.uniqueId(`${parent.id}/${slug}`);
    const siblings = this.childrenOf(parent.id)
      .filter((i) => i.name.startsWith(className)).length;
    this.bundle.instances.push({
      id,
      className,
      name: siblings ? `${className}${siblings + 1}` : className,
      parentId: parent.id,
      properties: defaultProperties(className),
    });
    if (className === 'Script' || className === 'LocalScript'
      || className === 'ModuleScript') {
      this.bundle.scripts.push({
        instanceId: id,
        runContext: className === 'Script' ? 'server'
          : className === 'LocalScript' ? 'client' : 'module',
        source: '-- script baru (S1 studio)\n',
      });
    }
    this.selectedId = id;
    return id;
  }

  /** Hapus subtree + script-nya. Root DataModel tidak bisa dihapus. */
  deleteInstance(id: string): boolean {
    if (this.blockedByDrag) return false;
    const target = this.byId(id);
    if (!target || target.parentId === null) return false;
    this.checkpoint();
    const doomed = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const inst of this.bundle.instances) {
        if (inst.parentId && doomed.has(inst.parentId)
          && !doomed.has(inst.id)) {
          doomed.add(inst.id);
          grew = true;
        }
      }
    }
    this.bundle.instances = this.bundle.instances
      .filter((i) => !doomed.has(i.id));
    this.bundle.scripts = this.bundle.scripts
      .filter((s) => !doomed.has(s.instanceId));
    // Ref dari instance yang tersisa ke subtree terhapus
    // dibersihkan jadi null (bukan dangling): bundle edit tetap
    // valid semantik; undo snapshot mengembalikan Ref asli.
    const cleanRefs = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(cleanRefs);
      if (value && typeof value === 'object') {
        const rec = value as Record<string, unknown>;
        if (rec.$type === 'Ref' && typeof rec.value === 'string'
          && doomed.has(rec.value)) {
          return { ...rec, value: null };
        }
        return Object.fromEntries(
          Object.entries(rec).map(([k, v]) => [k, cleanRefs(v)]));
      }
      return value;
    };
    for (const inst of this.bundle.instances) {
      if (inst.properties) {
        inst.properties = cleanRefs(inst.properties) as
          Record<string, unknown>;
      }
      if (inst.attributes) {
        inst.attributes = cleanRefs(inst.attributes) as
          Record<string, unknown>;
      }
    }
    if (this.selectedId && doomed.has(this.selectedId)) {
      this.selectedId = target.parentId;
    }
    return true;
  }

  /**
   * Duplikat subtree: id baru unik, parent internal + Ref internal
   * di-remap ke salinan, Ref ke luar subtree tetap menunjuk asli,
   * script ikut tersalin.
   */
  duplicateInstance(id: string): string | null {
    if (this.blockedByDrag) return null;
    const target = this.byId(id);
    if (!target || target.parentId === null) return null;
    this.checkpoint();
    const subtree: BundleInstance[] = [];
    const inTree = new Set<string>([id]);
    subtree.push(target);
    let grew = true;
    while (grew) {
      grew = false;
      for (const inst of this.bundle.instances) {
        if (inst.parentId && inTree.has(inst.parentId)
          && !inTree.has(inst.id)) {
          inTree.add(inst.id);
          subtree.push(inst);
          grew = true;
        }
      }
    }
    const idMap = new Map<string, string>();
    for (const inst of subtree) {
      idMap.set(inst.id, this.uniqueId(`${inst.id}-copy`));
      // uniqueId cek bundle lama; tandai sementara agar salinan
      // berikutnya tidak tabrakan sebelum benar-benar ditambah.
      this.bundle.instances.push({
        id: idMap.get(inst.id)!, className: '__pending__',
        name: '', parentId: null,
      });
    }
    this.bundle.instances = this.bundle.instances
      .filter((i) => i.className !== '__pending__');
    const remapRefs = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(remapRefs);
      if (value && typeof value === 'object') {
        const rec = value as Record<string, unknown>;
        if (rec.$type === 'Ref' && typeof rec.value === 'string'
          && idMap.has(rec.value)) {
          return { ...rec, value: idMap.get(rec.value) };
        }
        return Object.fromEntries(
          Object.entries(rec).map(([k, v]) => [k, remapRefs(v)]));
      }
      return value;
    };
    for (const inst of subtree) {
      const copy = clone(inst);
      copy.id = idMap.get(inst.id)!;
      copy.parentId = inst.id === id
        ? inst.parentId
        : idMap.get(inst.parentId!) ?? inst.parentId;
      if (inst.id === id) copy.name = `${inst.name} Copy`;
      if (copy.properties) {
        copy.properties = remapRefs(copy.properties) as
          Record<string, unknown>;
      }
      if (copy.attributes) {
        copy.attributes = remapRefs(copy.attributes) as
          Record<string, unknown>;
      }
      this.bundle.instances.push(copy);
    }
    for (const script of [...this.bundle.scripts]) {
      if (idMap.has(script.instanceId)) {
        this.bundle.scripts.push({
          ...clone(script), instanceId: idMap.get(script.instanceId)!,
        });
      }
    }
    this.selectedId = idMap.get(id)!;
    return this.selectedId;
  }

  rename(id: string, name: string): boolean {
    if (this.blockedByDrag) return false;
    const target = this.byId(id);
    const trimmed = name.trim();
    if (!target || !trimmed || trimmed === target.name) return false;
    this.checkpoint();
    target.name = trimmed;
    return true;
  }

  setProperty(id: string, key: string, value: unknown): boolean {
    if (this.blockedByDrag) return false;
    const target = this.byId(id);
    if (!target) return false;
    this.checkpoint();
    target.properties = { ...(target.properties ?? {}), [key]: clone(value) };
    return true;
  }

  /** Source script dari bundle edit; null bila bukan script. */
  scriptSource(id: string): string | null {
    const target = this.byId(id);
    if (!target || !isScriptClass(target.className)) return null;
    return this.bundle.scripts
      .find((s) => s.instanceId === id)?.source ?? '';
  }

  /**
   * S3: tulis source Script/LocalScript/ModuleScript sebagai
   * satu langkah undo. Source sama = no-op (tidak mengotori
   * undo/redo). Entri scripts[] yang hilang dibuat ulang dengan
   * runContext kelasnya. Play membaca dari playBundle() clone,
   * jadi edit ini yang dieksekusi WASM sesudah Play/Restart.
   */
  setScriptSource(id: string, source: string): ScriptSourceCommit {
    const target = this.byId(id);
    if (!target || !isScriptClass(target.className)) return 'rejected';
    const entry = this.bundle.scripts
      .find((s) => s.instanceId === id);
    if (entry && entry.source === source) return 'unchanged';
    // Draft beda selama drag: rejected, BUKAN unchanged —
    // pemanggil (Play) wajib menahan navigasi (Dot PR#39).
    if (this.blockedByDrag) return 'rejected';
    this.checkpoint();
    if (entry) {
      entry.source = source;
    } else {
      this.bundle.scripts.push({
        instanceId: id,
        runContext: runContextFor(target.className)!,
        source,
      });
    }
    return 'committed';
  }

  /**
   * Buka transaksi drag untuk `owner` (mis. `gizmo:<id>` /
   * `gui:<id>`). False bila drag lain sedang berjalan — pemanggil
   * WAJIB membatalkan drag-nya, bukan ikut menulis model.
   */
  beginTransaction(owner: string): boolean {
    if (this.transaction) return false;
    this.transaction = {
      owner,
      before: clone(this.bundle),
      selectedId: this.selectedId,
      mutated: false,
    };
    return true;
  }

  /**
   * Commit drag owner: satu checkpoint undo (snapshot sebelum
   * drag) hanya bila bundle benar-benar berubah; drag tanpa
   * perubahan tidak menambah undo dan tidak menghapus redo.
   * False bila bukan owner / tidak ada transaksi.
   */
  endTransaction(owner: string): boolean {
    const tx = this.transaction;
    if (!tx || tx.owner !== owner) return false;
    this.transaction = null;
    if (tx.mutated) {
      this.undoStack.push(tx.before);
      if (this.undoStack.length > STUDIO_UNDO_CAP) {
        this.undoStack.shift();
      }
      this.redoStack = [];
    }
    return true;
  }

  /**
   * Cancel drag owner (pointercancel/lostpointercapture/Escape):
   * bundle + seleksi kembali persis sebelum drag, undo/redo
   * tidak disentuh. False bila bukan owner.
   */
  cancelTransaction(owner: string): boolean {
    const tx = this.transaction;
    if (!tx || tx.owner !== owner) return false;
    this.transaction = null;
    this.bundle = tx.before;
    this.selectedId = tx.selectedId;
    return true;
  }

  get inTransaction(): boolean { return this.transaction !== null; }
  get transactionOwner(): string | null {
    return this.transaction?.owner ?? null;
  }

  /** Beberapa property sekaligus = satu langkah undo. */
  setProperties(id: string, values: Record<string, unknown>): boolean {
    if (this.blockedByDrag) return false;
    const target = this.byId(id);
    if (!target) return false;
    this.checkpoint();
    target.properties = {
      ...(target.properties ?? {}), ...clone(values),
    };
    return true;
  }

  /** Tulis property dari apply drag (satu-satunya jalur sah
   *  menulis model selama transaksi drag berjalan). */
  private setDragProperties(
    id: string, values: Record<string, unknown>,
  ): boolean {
    const target = this.byId(id);
    if (!target) return false;
    this.checkpoint();
    target.properties = {
      ...(target.properties ?? {}), ...clone(values),
    };
    return true;
  }

  /**
   * Terapkan transform gizmo MODE-AWARE (fix Dot PR#38 loop1):
   * translate menulis CFrame saja (Size authored tidak disentuh
   * sama sekali), rotate menulis CFrame dengan posisi persis
   * sebelum drag, scale menulis Size saja (CFrame tidak
   * disentuh). Snap di model supaya scene/collider/bundle
   * tidak pernah beda nilai. Base = transform part saat ini —
   * selama drag properti tak tersentuh selalu nilai authored
   * karena frame pertama mempertahankannya persis.
   */
  applyTransform(
    id: string, transform: PartTransform, snap: SnapConfig,
    mode: GizmoMode,
  ): PartTransform | null {
    const target = this.byId(id);
    const base = target ? readPartTransform(target) : null;
    if (!target || !base) return null;
    const next = snapTransform(transform, snap, mode, base);
    if (mode === 'scale') {
      this.setDragProperties(id, {
        Size: { $type: 'Vector3', value: next.size },
      });
    } else {
      this.setDragProperties(id, {
        CFrame: {
          $type: 'CFrame',
          value: { position: next.position, rotation: next.rotation },
        },
      });
    }
    return next;
  }

  /** Terapkan Position+Size UDim2 hasil drag UI (satu undo). */
  applyGuiLayout(
    id: string, position: UDim2Tuple, size: UDim2Tuple,
  ): boolean {
    return this.setDragProperties(id, {
      Position: { $type: 'UDim2', value: [...position] },
      Size: { $type: 'UDim2', value: [...size] },
    });
  }
}

/** Teks panel Properties -> nilai typed bundle, ikut bentuk lama. */
export function parsePropertyInput(existing: unknown, text: string): unknown {
  const trimmed = text.trim();
  if (typeof existing === 'boolean') {
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    throw new Error('boolean harus true/false');
  }
  if (typeof existing === 'number') {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) throw new Error('bukan angka');
    return n;
  }
  if (typeof existing === 'string') return text;
  if (existing && typeof existing === 'object') {
    const rec = existing as { $type?: string; value?: unknown };
    const nums = () => {
      const parts = trimmed.split(',').map((p) => Number(p.trim()));
      if (parts.some((n) => !Number.isFinite(n))) {
        throw new Error('daftar angka dipisah koma');
      }
      return parts;
    };
    switch (rec.$type) {
      case 'Vector3': case 'Vector2': case 'Color3': case 'UDim2': {
        const want = (rec.value as unknown[]).length;
        const parts = nums();
        if (parts.length !== want) throw new Error(`perlu ${want} angka`);
        return { $type: rec.$type, value: parts };
      }
      case 'CFrame': {
        const parts = nums();
        if (parts.length !== 3) throw new Error('CFrame: x, y, z');
        const old = rec.value as { rotation: number[] };
        return {
          $type: 'CFrame',
          value: { position: parts, rotation: [...old.rotation] },
        };
      }
      case 'Enum': {
        const old = rec.value as { enum: string; name: string };
        if (!trimmed) throw new Error('nama enum kosong');
        return { $type: 'Enum', value: { enum: old.enum, name: trimmed } };
      }
      case 'UDim': {
        const parts = nums();
        if (parts.length !== 2) throw new Error('UDim: scale, offset');
        return { $type: 'UDim', value: parts };
      }
      default:
        break;
    }
  }
  // Nilai baru/tidak dikenal: coba angka/boolean, sisanya teks.
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  const n = Number(trimmed);
  return trimmed !== '' && Number.isFinite(n) ? n : text;
}

/** Nilai typed bundle -> teks panel Properties. */
export function formatPropertyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const rec = value as { $type?: string; value?: unknown };
    if (rec.$type === 'CFrame') {
      const v = rec.value as { position: number[] };
      return v.position.map((n) => round(n)).join(', ');
    }
    if (rec.$type === 'Enum') {
      return (rec.value as { name: string }).name;
    }
    if (Array.isArray(rec.value)) {
      return rec.value.map((n) => round(Number(n))).join(', ');
    }
    if (rec.$type === 'Ref') return String(rec.value ?? 'nil');
  }
  return String(value);
}

function round(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}
