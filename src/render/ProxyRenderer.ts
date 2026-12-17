import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { PlaytestBundle } from '../bundle/validateBundle';
import type { Effects, EffectsStats } from './effects';
import type { LocalMeshes } from './mesh';
import type { LocalSounds, SoundEvent, SoundStats } from '../audio/sound';
import type {
  AnimationEvent, AnimationStats, LocalAnimations,
} from '../animation/animation';
import type {
  ConstraintPhysics, PhysicsStats, PhysicsSync,
} from '../physics/constraints';
import { animateSceneCharacters, applyDirtyToScene, applyShadowTier, buildScene, disposeScene, sortTransparentInstances, updateDistanceCulling, type BuildOptions, type RenderReport } from './scene';
import type { DirtyEntry, GuiNode, GuiWorldOverride } from '../luau/DataModel';
import { authoredWorldGuiOptions, localImagePaths, WorldGui } from './worldGui';
import type { DecalLayers, DecalPlanes } from './decal';
import { collidersFromBundle, worldAabb } from '../character/aabb';
import { CharacterController, type CharacterInput } from '../character/controller';
import { ThirdPersonCamera } from '../character/camera';
import type { FreeCamSpec } from '../character/freecam';
import { animateCharacter, buildAvatar, rigOf } from '../character/avatar';
import { LIGHTING, ShadowRefreshPolicy, captureCameraDistance, captureFogRange, type CaptureFogMode, type SceneLighting } from './lighting';
import type { SkyEnvironment } from './sky';
import {
  createEnvironmentScene, PmremTargetHolder, releaseEnvironmentScene,
} from './environment';
import { PerfStats, validateMeasureFpsOptions, type PerfSnapshot, type MeasureFpsOptions } from './perfStats';
import { QUALITY_TIERS, type QualityTier } from './quality';
import { PostPipeline, type PostEffects } from './post';
import { isFormTarget } from '../gui/keyboardRouting';
import {
  JumpPulseLatch, type GamepadMovement,
} from '../input/hostInput';
import {
  matrixToQuaternion, quaternionToMatrix,
  type GizmoMode, type PartTransform, type SnapConfig,
} from '../studio/gizmo';

/**
 * WebGLRenderer host for the proxy scene (T04) + playable character
 * (T05+T06): orbit debug camera by default; enablePlayable() swaps to
 * WASD + jump, drag-orbit third-person camera with AABB pullback,
 * fixed-step character simulation. WebGLRenderer is the repo default
 * (AGENTS.md); no WebGPU.
 */
export interface PlayableState {
  position: { x: number; y: number; z: number };
  grounded: boolean;
  respawnCount: number;
  cameraDistance: number;
  fps: number;
  frames: number;
  elapsedSeconds: number;
  touching: string[];
  /** Draw call nyata frame terakhir (renderer.info, V1). */
  drawCalls: number;
  triangles: number;
  perf: PerfSnapshot;
  geometries: number;
  textures: number;
  programs: number;
  pixelRatio: number;
  quality: QualityTier;
  /** Part kecil yang sedang distance-culled (V1). */
  distanceCulled: number;
}

export class ProxyRenderer {
  private renderer: THREE.WebGLRenderer;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private scene: THREE.Scene | null = null;
  private worldGui: WorldGui | null = null;
  private decalLayers: DecalLayers = { enabled: true };
  private get decals(): DecalPlanes | undefined { return this.scene?.userData.decals as DecalPlanes | undefined; }
  private worldGuiImages = new Map<string, string>();
  private worldGuiAuthored: ReturnType<typeof authoredWorldGuiOptions> = new Map();
  private worldGuiLayers: Parameters<WorldGui['setLayers']>[0] = { enabled: true };
  private viewportHeight = 1;
  private objectsById = new Map<string, THREE.Object3D>();
  private distanceCullHandles: THREE.Object3D[] = [];
  private distanceCulled = 0;
  private lastCullCameraPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private raf = 0;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  report: RenderReport | null = null;

  // Playable (T05+T06)
  controller: CharacterController | null = null;
  thirdPerson: ThirdPersonCamera | null = null;
  /** V10 free-cam QA: kamera dipaku pos/lookAt/FOV dari URL,
   *  mengalahkan third-person + pullback supaya screenshot
   *  pasangan PC deterministik. Null = kamera gameplay biasa. */
  private freeCam: FreeCamSpec | null = null;
  private captureFrozen = false;
  private proofFrozen = false;
  colliderWarnings: string[] = [];
  onPlayableFrame: ((state: PlayableState) => void) | null = null;
  /** T08: bila dipasang, host bridge yang memajukan simulasi
   *  (Luau step + dirty flush + controller) menggantikan advance
   *  internal; renderer hanya sinkron avatar/kamera + render. */
  externalFrame: ((dt: number, input: CharacterInput) => void) | null = null;
  private avatar: THREE.Group | null = null;
  private keys = new Set<string>();
  /** Level gamepad analog host, replaceable (ADR-0055). */
  private gamepadInput = { forward: 0, right: 0, jump: false };
  /**
   * Latch pulsa lompat diskret per pemilik (Dot PR85
   * loop4): terpisah dari level replaceable di atas,
   * publish gerak berikutnya tidak menghapusnya; hanya
   * fixed step avatar yang mengonsumsi (capture di
   * currentInput), cancel pemilik/fokus yang membuang.
   */
  private jumpPulses = new JumpPulseLatch();
  // Identitas penekanan Space terakhir + yang sudah
  // dilihat tick sebagai level ditahan: ack CAS Pass
  // penekanan yang sudah melompat lewat level tidak
  // me-latch pulsa kedua, tap yang belum dilihat tick
  // tetap di-latch (audit kelas yang sama, loop4).
  private spacePressSeq = 0;
  // Set persis press yang sudah dilihat tick (bukan
  // watermark: tap lama yang belum dilihat tick tidak
  // boleh tertutup press baru yang sudah dilihat, Sol
  // loop4). Entri dibuang saat ack press itu resolve.
  private spaceDeliveries = new Map<number, {
    canJump: boolean; edgeArmed: boolean;
  }>();
  private spaceApprovedSeqs = new Set<number>();
  // Press Space yang ack CAS-nya belum resolve: hanya
  // press ini yang dicatat tick-seen, jadi ack yang
  // resolve sebelum tick tidak meninggalkan entri seen
  // yang tumbuh tiap press (Sol loop4).
  private spaceUnresolvedSeqs = new Set<number>();
  // Identitas press yang terakhir disampaikan tick
  // sebagai level: press segar berikutnya = edge buffer
  // walau level agregat tidak pernah turun.
  private spaceLevelSeq = 0;
  // Identitas press gamepad per pemilik yang sedang
  // ditahan (transisi publish) + yang terakhir
  // disampaikan tick: level dan pulsa press yang sama
  // berbagi tag, jadi tick memensiunkan pulsanya.
  private gamepadHeldPressIds = new Map<string, number>();
  private gamepadLevelPressIds = new Set<string>();
  // Level jumpApproved agregat tick sebelumnya: rising
  // edge-nya mempersenjatai buffer controller, jadi
  // pulsa terlambat press yang sama harus dipensiunkan
  // tick itu juga, bukan memperpanjang buffer berikutnya.
  private lastApprovedJump = false;
  /** Konsol diagnostik terbuka: ketikan bukan input avatar. */
  private inputSuspended = false;
  private playableListeners = false;
  private dragging: { id: number; x: number; y: number } | null = null;
  // S2 studio gizmo: proxy Object3D di scene graph (handle
  // instanced tidak di scene, TransformControls butuh scene graph).
  // Proxy scale = Size part, jadi mode scale langsung membaca
  // ukuran baru; highlight = edges unit box sebagai anak proxy.
  private gizmo: TransformControls | null = null;
  private gizmoProxy: THREE.Mesh | null = null;
  private studioEditing = false;
  private studioSelectedId: string | null = null;
  private pickDown: { id: number; x: number; y: number } | null = null;
  onStudioPick: ((instanceId: string | null) => void) | null = null;
  onStudioTransform: ((
    instanceId: string, transform: PartTransform,
    phase: 'start' | 'change' | 'end' | 'cancel',
    mode: GizmoMode,
  ) => void) | null = null;
  /** Drag gizmo aktif: id+mode DIPAKU saat drag mulai — seleksi/
   *  mode yang berubah di tengah drag tidak mengalihkan target. */
  private gizmoDrag: { id: string; mode: GizmoMode } | null = null;
  private gizmoCancelling = false;
  private lastTime = 0;
  private lastRenderedAt: number | null = null;
  private lastAnimElapsed = 0;
  private lastEffectsElapsed = 0;
  private lastTrackElapsed = 0;
  private frames = 0;
  private elapsed = 0;
  private fpsEma = 0;
  private perf = new PerfStats();
  private quality: QualityTier = 'standard';
  private explicitQuality = false;
  private measuring = false;
  private readonly environmentTarget = new PmremTargetHolder();
  /** Refresh shadow statis (ADR-0043): hanya invalidasi nyata. */
  private shadowRefresh = new ShadowRefreshPolicy();
  /** Post-processing bertier (ADR-0044): low langsung tanpa target. */
  private postPipeline: PostPipeline;
  /** Capture post=0: render langsung walau tier standard/desktop. */
  private postEnabled = true;
  /** Fog capture per shot (ADR-0046); default on = fog bundle. */
  private fogMode: CaptureFogMode = 'on';
  private sceneCenter = new THREE.Vector3();
  private lastFogRange: {
    mode: CaptureFogMode; near: number; far: number;
    baseNear: number; baseFar: number; cameraDistance: number;
  } = {
    mode: 'on', near: LIGHTING.fogNear,
    far: LIGHTING.fogFar, baseNear: LIGHTING.fogNear,
    baseFar: LIGHTING.fogFar, cameraDistance: 0,
  };
  private lastAvatarPos = new THREE.Vector3(Infinity, Infinity, Infinity);

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    // Post multi-pass (ADR-0044): info tidak boleh ter-reset tiap
    // render() pass; renderOnce me-reset sekali per frame supaya
    // drawCalls/triangles mencakup scene + shadow + composite.
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Shadow map statis: digambar ulang hanya saat policy
    // terinvalidasi (dirty/fokus/avatar/tier), bukan tiap frame.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // Exposure from LIGHTING: fog color is pre-tonemapped with the
    // same value (lighting.ts createFog), they must not drift.
    this.renderer.toneMappingExposure = LIGHTING.toneExposure;
    container.appendChild(this.renderer.domElement);
    // RT HalfFloat butuh EXT_color_buffer_float di WebGL2; tanpa
    // itu composite tetap jalan di RT byte (HDR ter-clip, bloom
    // threshold >1 tidak tercapai) daripada framebuffer hitam.
    this.postPipeline = new PostPipeline({
      hdr: this.renderer.extensions.has('EXT_color_buffer_float')
        || this.renderer.extensions.has('EXT_color_buffer_half_float'),
    });

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
    this.camera.position.set(34, 26, 44);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    window.addEventListener('resize', this.resize);
  }

  private resize = (): void => {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    // Capture lama tetap 1x; tier eksplisit mengikuti cap DPR normal.
    this.renderer.setPixelRatio(this.captureFrozen && !this.explicitQuality
      ? 1 : Math.min(window.devicePixelRatio || 1, QUALITY_TIERS[this.quality].pixelRatioCap));
    this.viewportHeight = h;
    this.renderer.setSize(w, h);
    const buffer = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.postPipeline.setSize(buffer.x, buffer.y);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  setQuality(tier: QualityTier, explicit = true): void {
    this.quality = tier;
    // Lepas target post di atas tier sekarang juga (low = nol
    // target), bukan menunggu frame berikutnya.
    this.postPipeline.setTier(this.postEnabled ? tier : 'low');
    this.renderer.shadowMap.type = QUALITY_TIERS[tier].shadowType === 'pcf'
      ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    if (this.scene) applyShadowTier(this.scene, tier);
    this.shadowRefresh.invalidate('quality');
    this.scene?.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const mats = Array.isArray(mesh.material)
        ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const mat of mats) mat.needsUpdate = true;
    });
    const shadow = tier === 'low' ? 'off' : tier;
    if (this.avatar) rigOf(this.avatar)?.setContactShadowTier(shadow);
    this.scene?.traverse((obj) => rigOf(obj)?.setContactShadowTier(shadow));
    this.explicitQuality = explicit;
    this.resize();
    this.lighting?.setShadowMapSize(QUALITY_TIERS[tier].shadowMapSize);
  }

  private get lighting(): SceneLighting | undefined {
    return this.scene?.userData.lighting as SceneLighting | undefined;
  }

  private disposeEnvironment(): void {
    if (this.scene) this.scene.environment = null;
    this.environmentTarget.dispose();
  }

  private buildEnvironment(): void {
    const scene = this.scene;
    const config = this.lighting?.config;
    if (!scene || !config) return;
    // Refleksi kaca (ADR-0043): PMREM dari muka skybox lokal bila
    // tampil, selain itu gradien atmosfer waktu-terkini. Scene
    // sementara meminjam tekstur muka; teardown hanya melepas
    // geometri/material sementara (Dot PR66), bukan teksturnya.
    const skyEnv = scene.userData.skyEnvironment as SkyEnvironment | undefined;
    const envScene = createEnvironmentScene(
      skyEnv?.skyboxVisible ? skyEnv.faceTextures : null,
      {
        top: config.skyTop, horizon: config.skyHorizon,
        bottom: config.skyBottom,
      });
    const generator = new THREE.PMREMGenerator(this.renderer);
    try {
      this.environmentTarget.replace(generator.fromScene(envScene));
      scene.environment = this.environmentTarget.texture;
      scene.environmentIntensity = config.environmentIntensity;
    } finally {
      generator.dispose();
      releaseEnvironmentScene(envScene);
    }
  }

  /** Validate + build + frame the bundle. Awaits local mesh loads. */
  async loadBundle(bundle: PlaytestBundle, options: BuildOptions = {}): Promise<RenderReport> {
    // Objek gizmo bukan milik scene bundle: lepas sebelum dispose
    // supaya geometry/material helper tidak ikut terbuang.
    this.detachStudioObjects();
    this.disposeEnvironment();
    this.disposeWorldGui();
    this.worldGuiImages = localImagePaths(bundle.assets);
    this.worldGuiAuthored = authoredWorldGuiOptions(bundle.instances);
    if (this.scene) disposeScene(this.scene);
    const built = buildScene(bundle, {
      ...options,
      shadowMapSize: QUALITY_TIERS[this.quality].shadowMapSize,
      qualityTier: this.quality,
      decalAnisotropy: Math.max(1, Math.min(4, this.renderer.capabilities.getMaxAnisotropy())),
      maxTextureSize: options.maxTextureSize ?? this.renderer.capabilities.maxTextureSize,
    });
    this.scene = built.scene;
    // Capture/proof yang dipasang sebelum load tetap mute audio.
    (this.scene.userData.localSounds as LocalSounds | undefined)
      ?.setMuted(this.captureFrozen || this.proofFrozen);
    (this.scene.userData.localAnimations as LocalAnimations | undefined)
      ?.setCaptureMode(this.captureFrozen || this.proofFrozen);
    (this.scene.userData.constraintPhysics as
      ConstraintPhysics | undefined)
      ?.setCaptureMode(this.captureFrozen || this.proofFrozen);
    this.scene.traverse((obj) => rigOf(obj)?.setContactShadowTier(this.quality === 'low' ? 'off' : this.quality));
    this.decals?.setLayers(this.decalLayers);
    this.lastRenderedAt = null;
    this.objectsById = built.objectsById;
    this.distanceCullHandles = built.distanceCullHandles;
    this.report = built.report;
    await built.ready;
    if (this.disposed || this.scene !== built.scene) return built.report;
    this.shadowRefresh.invalidate('bundle');
    this.buildEnvironment();

    const center = built.bounds.getCenter(new THREE.Vector3());
    this.sceneCenter.copy(center);
    const size = built.bounds.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z, 10);
    this.controls.target.copy(center);
    const dir = new THREE.Vector3(0.62, 0.48, 1).normalize();
    this.camera.position.copy(center).addScaledVector(dir, radius * 1.18);
    this.camera.near = Math.max(radius / 100, 0.1);
    // Sky sphere is centered on the bundle with radius beyond its
    // bounds (T11); far plane must stay beyond it or sky clips.
    const skyRadius = (this.scene.userData.skyRadius as number | undefined) ?? 0;
    this.camera.far = Math.max(radius * 30, 600, skyRadius * 1.3);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.attachStudioObjects();
    this.renderOnce();
    return built.report;
  }

  syncWorldGui(nodes: readonly GuiNode[], overrides: ReadonlyMap<string, GuiWorldOverride>): void {
    if (!this.scene) return;
    if (!this.worldGui) {
      this.worldGui = new WorldGui(this.worldGuiImages,
        Math.max(1, Math.min(4, this.renderer.capabilities.getMaxAnisotropy())), undefined, this.worldGuiAuthored);
      this.worldGui.setLayers(this.worldGuiLayers);
      this.scene.add(this.worldGui.group);
    }
    this.worldGui.sync(nodes, overrides);
  }

  setWorldGuiLayers(layers: Parameters<WorldGui['setLayers']>[0]): void {
    this.worldGuiLayers = layers;
    this.worldGui?.setLayers(layers);
  }

  setDecalLayers(layers: DecalLayers): void {
    this.decalLayers = layers;
    this.decals?.setLayers(layers);
  }

  async whenDecalReady(signal?: AbortSignal): Promise<void> { await this.decals?.ready(this.camera, signal); }

  decalStats() { return this.decals?.stats() ?? { total: 0, visible: 0, textures: 0, warnings: 0, cachedTextures: 0, cachedBytes: 0 }; }

  async whenWorldGuiReady(signal?: AbortSignal): Promise<void> { await this.worldGui?.ready(signal); }

  worldGuiStats() { return this.worldGui?.stats() ?? { total: 0, visible: 0, textures: 0, degraded: 0 }; }

  worldGuiOverlapReport() {
    return this.worldGui?.overlapReport(this.camera, this.container.clientWidth, this.viewportHeight)
      ?? { total: 0, visible: 0, moved: 0, overlaps: [], labels: [] };
  }

  private disposeWorldGui(): void {
    this.worldGui?.dispose();
    this.worldGui = null;
  }

  private detachStudioObjects(): void {
    this.gizmo?.getHelper().removeFromParent();
    this.gizmoProxy?.removeFromParent();
  }

  private attachStudioObjects(): void {
    if (!this.scene || !this.studioEditing) return;
    this.ensureGizmo();
    if (this.gizmoProxy && !this.gizmoProxy.parent) {
      this.scene.add(this.gizmoProxy);
    }
    const helper = this.gizmo!.getHelper();
    if (!helper.parent) this.scene.add(helper);
  }

  private ensureGizmo(): void {
    if (this.gizmo) return;
    const proxy = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({
        transparent: true, opacity: 0, depthWrite: false,
        colorWrite: false,
      }),
    );
    proxy.name = '__studio_gizmo_proxy';
    proxy.renderOrder = -1;
    const highlight = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)),
      new THREE.LineBasicMaterial({
        color: 0x22d3ee, depthTest: false, transparent: true,
        opacity: 0.95,
      }),
    );
    highlight.name = '__studio_highlight';
    highlight.renderOrder = 999;
    proxy.add(highlight);
    this.gizmoProxy = proxy;
    const gizmo = new TransformControls(
      this.camera, this.renderer.domElement);
    gizmo.size = 1.35;
    gizmo.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(
        (event as { value?: unknown }).value);
      if (dragging) {
        if (!this.studioSelectedId) return;
        this.gizmoDrag = {
          id: this.studioSelectedId,
          mode: gizmo.mode as GizmoMode,
        };
        this.onStudioTransform?.(
          this.gizmoDrag.id, this.readGizmoTransform(),
          'start', this.gizmoDrag.mode);
        return;
      }
      const drag = this.gizmoDrag;
      this.gizmoDrag = null;
      if (!drag) return;
      const phase = this.gizmoCancelling ? 'cancel' : 'end';
      this.gizmoCancelling = false;
      this.onStudioTransform?.(
        drag.id, this.readGizmoTransform(), phase, drag.mode);
    });
    gizmo.addEventListener('objectChange', () => {
      // Selama cancel, reset() memancarkan objectChange dengan
      // transform awal — jangan tulis model, cancel yang berlaku.
      if (!gizmo.dragging || !this.gizmoDrag
        || this.gizmoCancelling) return;
      this.onStudioTransform?.(
        this.gizmoDrag.id, this.readGizmoTransform(),
        'change', this.gizmoDrag.mode);
    });
    // TransformControls three@0.187 hanya dengar pointerup:
    // pointercancel / kehilangan capture di tengah drag akan
    // meninggalkan dragging=true selamanya. Tangkap sendiri dan
    // batalkan drag (proxy reset ke awal, model di-cancel owner).
    const onCancel = () => this.cancelStudioDrag();
    this.renderer.domElement.addEventListener(
      'pointercancel', onCancel);
    this.renderer.domElement.addEventListener(
      'lostpointercapture', onCancel);
    this.gizmo = gizmo;
  }

  private readGizmoTransform(): PartTransform {
    const proxy = this.gizmoProxy!;
    const q = proxy.quaternion;
    return {
      position: [proxy.position.x, proxy.position.y, proxy.position.z],
      rotation: quaternionToMatrix([q.x, q.y, q.z, q.w]),
      size: [proxy.scale.x, proxy.scale.y, proxy.scale.z],
    };
  }

  /**
   * S2: aktifkan gizmo Edit untuk seleksi part (null = tidak ada
   * part terpilih: gizmo+highlight sembunyi). Mode/snap dari
   * toolbar Studio; snap rotasi radian, translasi/skala stud.
   */
  setStudioGizmo(
    editing: boolean,
    selected: { id: string; transform: PartTransform } | null,
    mode: GizmoMode,
    snap: SnapConfig,
  ): void {
    // Di tengah drag gizmo: seleksi/mode/snap tidak boleh
    // berpindah (proxy tidak diposisikan ulang, tidak detach).
    if (this.gizmo?.dragging) return;
    this.studioEditing = editing;
    this.studioSelectedId = editing ? selected?.id ?? null : null;
    if (!editing || !selected) {
      this.gizmo?.detach();
      this.detachStudioObjects();
      this.renderOnce();
      return;
    }
    this.ensureGizmo();
    this.attachStudioObjects();
    const proxy = this.gizmoProxy!;
    const t = selected.transform;
    proxy.position.set(t.position[0], t.position[1], t.position[2]);
    const [qx, qy, qz, qw] = matrixToQuaternion(t.rotation);
    proxy.quaternion.set(qx, qy, qz, qw);
    proxy.scale.set(t.size[0], t.size[1], t.size[2]);
    const gizmo = this.gizmo!;
    gizmo.setMode(mode);
    gizmo.setSpace(mode === 'translate' ? 'world' : 'local');
    gizmo.translationSnap = snap.enabled ? snap.move : null;
    gizmo.rotationSnap = snap.enabled
      ? snap.rotateDegrees * Math.PI / 180 : null;
    gizmo.scaleSnap = snap.enabled ? snap.scale : null;
    if (gizmo.object !== proxy) gizmo.attach(proxy);
    this.renderOnce();
  }

  get studioGizmoState(): {
    editing: boolean; selectedId: string | null;
    mode: string | null; dragging: boolean;
  } {
    return {
      editing: this.studioEditing,
      selectedId: this.studioSelectedId,
      mode: this.gizmo?.mode ?? null,
      dragging: this.gizmo?.dragging ?? false,
    };
  }

  /**
   * Sinkron scene + collider sesudah gizmo mengubah part, TANPA
   * rebuild scene: dirty entry yang sama seperti bridge Luau
   * (instanced slot ditulis), collider part itu diganti dari
   * bundle edit terkini. Bentuk/siluet tidak berubah.
   */
  syncStudioTransform(
    bundle: PlaytestBundle, instanceId: string,
    transform: PartTransform,
  ): void {
    const inst = bundle.instances.find((i) => i.id === instanceId);
    if (inst) {
      this.applyWorldDirty([{
        id: instanceId, className: inst.className, name: inst.name,
        parentId: inst.parentId, destroyed: false,
        characterPart: false, inWorkspace: true,
        positionChanged: true, changed: ['CFrame', 'Size'],
        gui: false,
        props: {
          CFrame: {
            position: transform.position, rotation: transform.rotation,
          },
          Size: transform.size,
        },
      }]);
    }
    if (this.controller) {
      const fresh = collidersFromBundle(bundle).colliders
        .find((c) => c.instanceId === instanceId);
      const colliders = this.controller.colliders;
      const at = colliders.findIndex((c) => c.instanceId === instanceId);
      if (fresh && at >= 0) colliders[at] = fresh;
      else if (fresh) colliders.push(fresh);
      else if (at >= 0) colliders.splice(at, 1);
    }
    // Proxy + highlight ikut transform ternormalisasi model
    // (fix Dot PR#38 loop1): skala drag melewati nol membuat
    // proxy negatif/mirror sementara model menyimpan ukuran
    // positif minimum — samakan proxy sekarang, bukan sesudah
    // drag selesai, supaya highlight tidak beda dari part.
    if (this.gizmoProxy && this.studioSelectedId === instanceId) {
      const proxy = this.gizmoProxy;
      proxy.position.set(
        transform.position[0], transform.position[1],
        transform.position[2]);
      const [qx, qy, qz, qw] = matrixToQuaternion(transform.rotation);
      proxy.quaternion.set(qx, qy, qz, qw);
      proxy.scale.set(
        transform.size[0], transform.size[1], transform.size[2]);
    }
    this.renderOnce();
  }

  /**
   * Batalkan drag gizmo aktif (pointercancel/lostpointercapture/
   * Escape): proxy kembali ke transform awal drag, lalu
   * dragging-changed memancarkan phase 'cancel' ke owner model.
   * No-op bila tidak sedang drag (mis. lostpointercapture sesudah
   * pointerup normal).
   */
  cancelStudioDrag(): void {
    if (!this.gizmo?.dragging || !this.gizmoDrag) return;
    this.gizmoCancelling = true;
    this.gizmo.reset();
    this.gizmo.pointerUp(null);
  }

  /** Raycast klik Edit -> instanceId bundle (instanced via slot). */
  private pickStudioInstance(event: PointerEvent): string | null {
    if (!this.scene) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    const hits = raycaster.intersectObjects(this.scene.children, true);
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      if (obj === this.gizmoProxy
        || obj.name.startsWith('__studio_')) continue;
      if (obj instanceof THREE.InstancedMesh
        && hit.instanceId !== undefined) {
        const ids = obj.userData.instanceIds as string[] | undefined;
        const id = ids?.[hit.instanceId];
        if (id) return id;
        continue;
      }
      // Mesh transparan tergabung: segitiga -> instanceId lewat
      // faceIds bucket ini (partisi interval kedalaman, fix
      // loop 3 Dot PR#51), bukan urutan global seluruh entri.
      const merged = obj.userData.transparentMerged as
        { faceIds: string[] } | undefined;
      if (merged && hit.faceIndex !== undefined && hit.faceIndex !== null) {
        const bucketFaceIds = obj.userData.transparentFaceIds as
          string[] | undefined;
        const id = (bucketFaceIds ?? merged.faceIds)[hit.faceIndex];
        if (id) return id;
        continue;
      }
      while (obj) {
        const id = obj.userData.instanceId as string | undefined;
        if (id) return id;
        obj = obj.parent;
      }
    }
    return null;
  }

  /** Pasang/cabut free-cam QA (V10). FOV gameplay 50 dipulihkan
   *  saat dicabut; far plane diperlebar untuk overview. */
  setFreeCam(spec: FreeCamSpec | null): void {
    this.freeCam = spec;
    this.camera.fov = spec ? spec.fov : 50;
    if (spec) {
      const skyRadius = (this.scene?.userData.skyRadius as number | undefined) ?? 0;
      this.camera.far = Math.max(2000, skyRadius * 1.3);
    }
    this.camera.updateProjectionMatrix();
    this.syncPlayable(0);
    this.renderOnce();
  }

  get freeCamSpec(): FreeCamSpec | null {
    return this.freeCam;
  }

  /** MCP capture: shadow off default untuk kecepatan SwiftShader;
   *  bentuk/siluet tidak berubah. Material ditandai update karena
   *  shadowMap.enabled mengubah program shader Three. */
  setShadowsEnabled(enabled: boolean): void {
    if (this.renderer.shadowMap.enabled === enabled) return;
    this.renderer.shadowMap.enabled = enabled;
    if (enabled) this.shadowRefresh.invalidate('shadows-on');
    this.scene?.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const mats = Array.isArray(mesh.material)
        ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const mat of mats) mat.needsUpdate = true;
    });
    this.renderOnce();
  }

  /** Capture deterministik (ADR-0044): post eksplisit per shot. */
  setPostEnabled(enabled: boolean): void {
    this.postEnabled = enabled;
    if (!enabled) this.postPipeline.setTier('low');
    else this.postPipeline.setTier(this.quality);
  }

  get postIsEnabled(): boolean { return this.postEnabled; }

  /** Capture fog (ADR-0046): eksplisit per shot, tidak bocor
   *  antar-shot; gameplay selalu 'on' kecuali capture option. */
  setFogMode(mode: CaptureFogMode): void {
    this.fogMode = mode;
  }

  get fogState() {
    return { ...this.lastFogRange, mode: this.fogMode };
  }

  get shadowsEnabled(): boolean {
    return this.renderer.shadowMap.enabled;
  }

  /** MCP capture: render hanya eksplisit setCamera/frameNode,
   *  bukan loop rAF kontinu (SwiftShader scene 8,5k instance).
   *  Pixel ratio dipaku 1 sesuai kontrak capture. */
  /** G3 proof: bekukan loop (counter frame + simulasi + render) selama
   *  screenshot supaya frame surface di PNG persis frame stamp. */
  setProofFrozen(frozen: boolean): void {
    this.proofFrozen = frozen;
    // Capture/proof deterministik: audio mute (ADR-0051),
    // animasi maju sekali 0,5 detik lalu beku (ADR-0052).
    (this.scene?.userData.localSounds as LocalSounds | undefined)?.setMuted(this.captureFrozen || this.proofFrozen);
    (this.scene?.userData.localAnimations as LocalAnimations | undefined)
      ?.setCaptureMode(this.captureFrozen || this.proofFrozen);
    (this.scene?.userData.constraintPhysics as
      ConstraintPhysics | undefined)
      ?.setCaptureMode(this.captureFrozen || this.proofFrozen);
  }

  setCaptureFrozen(frozen: boolean): void {
    this.captureFrozen = frozen;
    (this.scene?.userData.localSounds as LocalSounds | undefined)
      ?.setMuted(this.captureFrozen || this.proofFrozen);
    (this.scene?.userData.localAnimations as LocalAnimations | undefined)
      ?.setCaptureMode(this.captureFrozen || this.proofFrozen);
    (this.scene?.userData.constraintPhysics as
      ConstraintPhysics | undefined)
      ?.setCaptureMode(this.captureFrozen || this.proofFrozen);
    this.resize();
  }

  /**
   * Switch to playable mode on the loaded bundle: spawn the avatar,
   * build static AABB colliders, take over input + camera. Call
   * after loadBundle, before start().
   */
  enablePlayable(bundle: PlaytestBundle): CharacterController {
    if (!this.scene) throw new Error('enablePlayable before loadBundle');
    const { colliders, warnings } = collidersFromBundle(bundle);
    this.colliderWarnings = warnings;
    this.controller = new CharacterController(bundle, colliders);
    this.thirdPerson = new ThirdPersonCamera();
    // Start looking across the spawn area (fixture: baseplate west).
    this.thirdPerson.yaw = 0.55;
    this.thirdPerson.pitch = 0.32;
    // Avatar player dari bundle (ADR-0045): rig StarterCharacter
    // yang sudah dibangun + terikat registry pakaian/aksesori/
    // wajah scene diadopsi apa adanya; tanpa bundle player rig
    // default R6 scene yang sama dipakai. buildAvatar hanya
    // fallback bila scene tidak membawa rig player.
    const playerGroup = this.scene.userData.playerAvatarGroup as
      THREE.Group | undefined;
    this.avatar = playerGroup && !rigOf(playerGroup)?.disposed
      ? playerGroup
      : buildAvatar({
        contactShadow: this.quality === 'low' ? 'off' : this.quality,
      });
    rigOf(this.avatar)?.setContactShadowTier(
      this.quality === 'low' ? 'off' : this.quality);
    this.avatar.visible = this.avatarEnabled;
    this.avatarOpacity = -1;
    this.scene.add(this.avatar);
    this.controls.enabled = false;
    this.camera.near = 0.1;
    // Beyond the bundle-centered sky sphere (T11), else sky clips in
    // playable mode for offset/large bundles.
    const skyRadius = (this.scene.userData.skyRadius as number | undefined) ?? 0;
    this.camera.far = Math.max(800, skyRadius * 1.3);
    this.camera.updateProjectionMatrix();

    if (!this.playableListeners) {
      this.playableListeners = true;
      // Capture: seq penekanan Space naik sebelum handler
      // host main (capture juga, terdaftar belakangan)
      // membaca identitas penekanan ini untuk ack CAS-nya.
      window.addEventListener('keydown', this.onKeyDown, true);
      window.addEventListener('keyup', this.onKeyUp);
      window.addEventListener('blur', this.onBlur);
      const canvas = this.renderer.domElement;
      canvas.style.touchAction = 'none';
      canvas.addEventListener('pointerdown', this.onPointerDown);
      canvas.addEventListener('pointerup', this.onPointerUp);
      canvas.addEventListener('pointermove', this.onPointerMove);
      canvas.addEventListener('pointercancel', this.onPointerUp);
      canvas.addEventListener('wheel', this.onWheel, { passive: false });
    }

    this.shadowRefresh.invalidate('playable');
    this.syncPlayable(0);
    this.renderOnce();
    return this.controller;
  }

  /**
   * S1 studio Edit: bangun ulang scene + collider + avatar dari
   * bundle edit sesudah operasi Explorer/Properties/undo. Kamera
   * orbit dipertahankan; listener input tidak diduplikasi.
   * Collider selalu dari bundle edit terkini — tidak ada collider
   * basi dari state Play/edit sebelumnya.
   */
  async refreshPlayable(bundle: PlaytestBundle): Promise<CharacterController> {
    const yaw = this.thirdPerson?.yaw;
    const pitch = this.thirdPerson?.pitch;
    await this.loadBundle(bundle);
    const controller = this.enablePlayable(bundle);
    if (yaw !== undefined && this.thirdPerson) this.thirdPerson.yaw = yaw;
    if (pitch !== undefined && this.thirdPerson) {
      this.thirdPerson.pitch = pitch;
    }
    this.syncPlayable(0);
    this.renderOnce();
    return controller;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    // Ketik di konsol/form bukan input avatar (WASD/Space di
    // input Luau tidak jalan/lompat, Space tetap bisa diketik).
    // Repeat tidak menghidupkan lagi tombol yang sudah dilepas
    // saat konsol dibuka/ditutup atau fokus hilang.
    (this.scene?.userData.localSounds as LocalSounds | undefined)?.unlock();
    if (this.inputSuspended || isFormTarget(e.target) || e.repeat) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!this.keys.has('Space')) {
        this.spacePressSeq += 1;
        this.spaceUnresolvedSeqs.add(this.spacePressSeq);
      }
    }
    this.keys.add(e.code);
  };
  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
    if (e.code === 'Space') {
      this.spaceApprovedSeqs.delete(this.spacePressSeq);
    }
  };
  /** Focus loss swallows keyup — clear held keys so the avatar does
   *  not keep walking/jumping while the window is unfocused. */
  private onBlur = (): void => {
    this.keys.clear();
    this.gamepadInput = { forward: 0, right: 0, jump: false };
    this.gamepadHeldPressIds.clear();
    this.spaceApprovedSeqs.clear();
    this.spaceDeliveries.clear();
    this.spaceUnresolvedSeqs.clear();
    // Pulsa belum terkonsumsi ikut batal saat fokus
    // hilang (loop4), bukan melompat sesudah refocus.
    this.jumpPulses.clear();
  };

  /** Lepas semua tombol avatar aktif (transisi konsol F2/Escape). */
  releaseKeys(): void {
    this.keys.clear();
    this.gamepadInput = { forward: 0, right: 0, jump: false };
    this.gamepadHeldPressIds.clear();
    this.spaceApprovedSeqs.clear();
    this.spaceDeliveries.clear();
    this.spaceUnresolvedSeqs.clear();
    this.jumpPulses.clear();
  }

  /**
   * Batalkan pulsa lompat belum terkonsumsi satu pemilik
   * (disconnect pad pemiliknya, loop4). Pulsa pemilik
   * lain dan level ditahan tidak disentuh; reconnect
   * index sama tidak menghidupkan pulsa yang dibatalkan.
   */
  cancelJumpPulses(owner: string): void {
    this.jumpPulses.cancelOwner(owner);
    this.gamepadHeldPressIds.delete(owner);
  }

  /**
   * Latch pulsa Space sesudah ack CAS Pass (loop4): tap
   * yang dilepas sebelum tick/ack tetap melompat sekali.
   * Penekanan yang sudah dilihat tick sebagai level
   * ditahan tidak di-latch lagi (satu press satu lompat);
   * Sink/processed tidak pernah sampai sini, blur/konsol
   * sebelum ack membatalkan token host, sesudah latch
   * dibersihkan releaseKeys/setInputSuspended.
   */
  /** Identitas penekanan Space terakhir (0 = belum ada). */
  currentSpacePressSeq(): number {
    return this.spacePressSeq;
  }

  latchKeyboardJumpPulse(pressSeq?: number): void {
    const seq = pressSeq ?? this.spacePressSeq;
    this.spaceUnresolvedSeqs.delete(seq);
    const delivery = this.spaceDeliveries.get(seq);
    this.spaceDeliveries.delete(seq);
    if (this.inputSuspended) return;
    // Ack Pass = press disetujui CAS. Bila tick sudah
    // menyampaikan press ini dan lompatnya sudah terjadi
    // (canJump) atau edge buffer-nya sudah dipersenjatai,
    // tidak ada pulsa kedua. Bila tick menyampaikannya
    // di udara sebelum ack (edge belum boleh dipersenjatai
    // sebelum persetujuan, Sol loop4), pulsa ini yang
    // mempersenjatai buffer. Tap belum dilihat tick juga
    // lewat pulsa ini.
    if (delivery && (delivery.canJump || delivery.edgeArmed)) {
      return;
    }
    if (seq > 0 && seq === this.spacePressSeq
      && this.keys.has('Space')) {
      this.spaceApprovedSeqs.add(seq);
    }
    this.jumpPulses.latch('Keyboard', seq > 0 ? seq : undefined);
  }

  /**
   * Ack Space bukan Pass (Sink/processed/cancel): buang
   * catatan tick-seen press itu supaya set tidak tumbuh.
   */
  resolveSpacePress(pressSeq: number): void {
    this.spaceUnresolvedSeqs.delete(pressSeq);
    this.spaceDeliveries.delete(pressSeq);
    this.spaceApprovedSeqs.delete(pressSeq);
  }

  /** Lepas satu tombol: ContextAction Sink menahan gerak/lompat
   *  core untuk tombol itu (ADR-0055). */
  releaseKey(code: string): void {
    this.keys.delete(code);
  }

  /** Batalkan drag orbit: MouseButton1 di-Sink CAS (ADR-0055).
   *  Hanya drag milik pointer itu: Sink pointer lain tidak
   *  membatalkan drag pointer yang sedang berjalan. */
  cancelPointerDrag(pointerId?: number): void {
    if (pointerId === undefined || this.dragging?.id === pointerId) {
      this.dragging = null;
    }
  }

  /** Wheel di-gate host: zoom hanya bila tidak di-Sink CAS. */
  wheelSuspended = false;
  zoomBy(deltaY: number): void {
    if (!this.freeCam) this.thirdPerson?.zoom(deltaY);
  }

  /**
   * Terbitan gerak gamepad host (ADR-0055): level ditahan
   * menggantikan level sebelumnya, pulsa diskret
   * jumpPulses di-latch per pemilik dan bertahan melewati
   * publish berikutnya sampai tick mengonsumsi atau
   * cancel pemilik/fokus (Dot PR85 loop4). Suspend =
   * level netral dan pulsa terbitan ini dibuang.
   */
  setGamepadInput(input: GamepadMovement): void {
    if (this.inputSuspended) {
      this.gamepadInput = { forward: 0, right: 0, jump: false };
      this.gamepadHeldPressIds.clear();
      return;
    }
    this.gamepadInput = {
      forward: input.forward, right: input.right,
      jump: input.jump,
    };
    // Identitas press dari ack Begin host: End+Begin
    // repress pemilik sama dalam satu terbitan membawa
    // pressId baru walau keanggotaan ditahan tidak
    // berubah, jadi edge-nya tidak tertelan tag lama.
    this.gamepadHeldPressIds = new Map(
      input.jumpHeldOwners.map((p) => [p.owner, p.pressId]));
    for (const pulse of input.jumpPulses) {
      this.jumpPulses.latch(pulse.owner, pulse.pressId);
    }
  }

  /** Suspend input avatar selama konsol diagnostik terbuka. */
  setInputSuspended(suspended: boolean): void {
    this.inputSuspended = suspended;
    if (suspended) {
      this.keys.clear();
      this.gamepadInput = { forward: 0, right: 0, jump: false };
      this.gamepadHeldPressIds.clear();
      this.spaceApprovedSeqs.clear();
      this.spaceDeliveries.clear();
      this.spaceUnresolvedSeqs.clear();
      // Konsol sebelum tick membatalkan latch (loop4).
      this.jumpPulses.clear();
    }
  }
  private onPointerDown = (e: PointerEvent): void => {
    (this.scene?.userData.localSounds as LocalSounds | undefined)?.unlock();
    if (this.studioEditing) {
      this.pickDown = { id: e.pointerId, x: e.clientX, y: e.clientY };
      // Gizmo sedang di-hover/drag: kamera tidak ikut orbit.
      if (this.gizmo?.axis || this.gizmo?.dragging) return;
    }
    this.dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };
  private onPointerMove = (e: PointerEvent): void => {
    if (this.freeCam) return; // deterministik: drag tidak menggeser
    if (!this.dragging || e.pointerId !== this.dragging.id || !this.thirdPerson) return;
    const dx = e.clientX - this.dragging.x;
    const dy = e.clientY - this.dragging.y;
    this.dragging.x = e.clientX;
    this.dragging.y = e.clientY;
    // Drag right orbits camera right (yaw decreases: view turns left
    // is the Roblox drag feel); drag up raises the camera.
    this.thirdPerson.orbit(-dx * 0.005, dy * 0.005);
  };
  private onPointerUp = (e: PointerEvent): void => {
    // Touch: pointerup adalah aktivasi autoplay yang valid.
    (this.scene?.userData.localSounds as LocalSounds | undefined)?.unlock();
    if (this.dragging?.id === e.pointerId) this.dragging = null;
    if (this.studioEditing && this.pickDown?.id === e.pointerId) {
      const moved = Math.hypot(
        e.clientX - this.pickDown.x, e.clientY - this.pickDown.y);
      this.pickDown = null;
      // Klik (bukan drag orbit/gizmo) memilih part di scene.
      if (moved < 5 && !this.gizmo?.dragging && !this.gizmo?.axis) {
        this.onStudioPick?.(this.pickStudioInstance(e));
      }
    }
  };
  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (this.wheelSuspended) return;
    if (!this.freeCam) this.thirdPerson?.zoom(e.deltaY);
  };

  private currentInput(): CharacterInput {
    const k = this.keys;
    // Capture pulsa pending frame ini tanpa mengonsumsi
    // (loop4): konsumsi hanya di fixed step pertama yang
    // benar-benar jalan (controller.step), jadi frame
    // 0-step/async terbuang tidak menghilangkan press dan
    // cancel pemilik/blur sebelum step tetap menang atas
    // capture ini. Pulsa pemilik baru yang datang sesudah
    // capture menunggu frame berikut; pemilik sama
    // coalesce ke entri tertangkapnya.
    const capture = this.jumpPulses.capture();
    // Press Space yang mulai sesudah capture tidak masuk
    // frame ini sebelum ack Pass: level live hanya untuk
    // press yang sudah ditahan saat capture (pembatalan
    // tetap live), press baru menunggu frame berikut atau
    // ack-nya (Sol loop4).
    const capturedSpaceSeq = this.keys.has('Space')
      ? this.spacePressSeq : 0;
    const spaceEligible = (): boolean => this.keys.has('Space')
      && (this.spacePressSeq === capturedSpaceSeq
        || this.spaceApprovedSeqs.has(this.spacePressSeq));
    let edge = false;
    const gamepadJumpHeld = (): boolean => this.gamepadInput.jump;
    const thisSpaceApproved = (): boolean =>
      this.spaceApprovedSeqs.has(this.spacePressSeq);
    return {
      forward: Math.max(-1, Math.min(1,
        (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0)
        - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0)
        + this.gamepadInput.forward)),
      right: Math.max(-1, Math.min(1,
        (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0)
        - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0)
        + this.gamepadInput.right)),
      // Level jump dibaca saat tick mengaksesnya, bukan
      // snapshot capture: disconnect pemilik/blur/konsol
      // sesudah capture tapi sebelum step membatalkan
      // level basi itu (publish survivors/releaseKeys
      // menetralkan state), pulsa latch tetap jalur
      // diskretnya sendiri.
      get jump(): boolean {
        return spaceEligible() || gamepadJumpHeld();
      },
      get jumpApproved(): boolean {
        return gamepadJumpHeld()
          || (k.has('Space')
            && thisSpaceApproved());
      },
      jumpPulse: {
        get pending(): boolean { return capture.pending; },
        get edge(): boolean { return edge; },
        consume: (canJump = false): boolean => {
          // Edge satu kali per capture: substep berikutnya
          // frame yang sama tidak mempersenjatai ulang
          // buffer (Sol loop4).
          edge = false;
          const approvedNow = this.gamepadHeldPressIds.size > 0
            || (k.has('Space')
              && this.spaceApprovedSeqs.has(this.spacePressSeq));
          const aggregateRising = approvedNow
            && !this.lastApprovedJump;
          this.lastApprovedJump = approvedNow;
          // Tick menyampaikan press yang sedang ditahan
          // sebagai level: pensiunkan entri latch press
          // yang sama (ack/publish sesudah capture tidak
          // ikut capture ini) supaya tidak terkirim kedua
          // kali, dan press segar yang disetujui CAS =
          // edge buffer walau level agregat tidak pernah
          // turun. Press Space belum ter-ack tidak
          // mempersenjatai edge: Sink tidak boleh buffer.
          if (spaceEligible()) {
            const seq = this.spacePressSeq;
            const fresh = seq !== this.spaceLevelSeq;
            const approved = this.spaceApprovedSeqs.has(seq);
            const spaceEdge = fresh && approved;
            if (spaceEdge) edge = true;
            this.spaceLevelSeq = seq;
            const prior = this.spaceDeliveries.get(seq);
            if (this.spaceUnresolvedSeqs.has(seq)) {
              this.spaceDeliveries.set(seq, {
                canJump: canJump || (prior?.canJump ?? false),
                edgeArmed: spaceEdge
                  || (prior?.edgeArmed ?? false),
              });
            }
            // Pensiunkan pulsa ack terlambat hanya bila
            // tick ini benar-benar menyampaikan press ini
            // sebagai lompat/edge buffer (atau tick
            // sebelumnya sudah): ack Pass sesudah capture
            // untuk press yang sudah disampaikan di udara
            // tanpa edge harus tetap pending untuk buffer
            // tick berikut (Sol loop4).
            if (spaceEdge || canJump || aggregateRising
              || prior?.edgeArmed || prior?.canJump) {
              capture.retire('Keyboard', seq);
            }
          } else {
            this.spaceLevelSeq = 0;
          }
          const delivered = new Set<string>();
          for (const [owner, tag] of this.gamepadHeldPressIds) {
            const key = `${owner}:${tag}`;
            delivered.add(key);
            const fresh = !this.gamepadLevelPressIds.has(key);
            if (fresh) edge = true;
            if (fresh || canJump || aggregateRising) {
              capture.retire(owner, tag);
            }
          }
          this.gamepadLevelPressIds = delivered;
          return capture.consume();
        },
      },
      yaw: this.thirdPerson?.yaw ?? 0,
    };
  }


  private syncPlayable(dt: number): void {
    if (!this.controller || !this.thirdPerson || !this.avatar) return;
    const pos = this.controller.position;
    this.avatar.position.set(pos.x, pos.y, pos.z);
    this.avatar.rotation.y = this.controller.facingYaw;
    if (this.quality !== 'low') rigOf(this.avatar)?.updateContactShadow(this.controller.groundHeightBelow());
    // V6: animasi prosedural dari kecepatan controller nyata.
    const v = this.controller.velocity;
    animateCharacter(this.avatar, dt, {
      speed: Math.hypot(v.x, v.z),
      grounded: this.controller.grounded,
      verticalSpeed: v.y,
    });
    if (this.freeCam) {
      const f = this.freeCam;
      this.camera.position.set(...f.position);
      this.camera.lookAt(...f.lookAt);
      this.thirdPerson.currentDistance = Math.hypot(
        f.position[0] - pos.x, f.position[1] - pos.y,
        f.position[2] - pos.z);
      this.setAvatarOpacity(1);
      return;
    }
    const camPos = this.thirdPerson.update(pos, this.controller.colliders, dt);
    this.camera.position.set(camPos.x, camPos.y, camPos.z);
    const target = this.thirdPerson.targetFor(pos);
    this.camera.lookAt(target.x, target.y, target.z);
    // V10: pullback sangat dekat (dinding di belakang avatar)
    // memudarkan avatar seperti LocalTransparencyModifier
    // Roblox, bukan layar penuh kepala blok.
    const d = this.thirdPerson.currentDistance;
    this.setAvatarOpacity(Math.max(0, Math.min(1, (d - 1) / 2.5)));
  }

  private avatarEnabled = true;
  private avatarOpacity = -1;

  /** Info rig player untuk capture/proof (ADR-0045). */
  avatarRigInfo(): {
    rigType: string; parts: string[]; visible: boolean;
  } | null {
    if (!this.avatar) return null;
    const rig = rigOf(this.avatar);
    if (!rig) return null;
    return {
      rigType: rig.rigType,
      parts: rig.partNames().filter((name) => rig.limbMesh(name)),
      visible: this.avatar.visible && this.avatarEnabled,
    };
  }

  /** Mask lokal, tidak memindahkan controller atau menyembunyikan NPC. */
  setAvatarVisible(visible: boolean): void {
    if (this.avatarEnabled === visible) {
      if (this.avatar) this.avatar.visible = visible;
      return;
    }
    this.avatarEnabled = visible;
    if (this.avatar) this.avatar.visible = visible;
    // Limb avatar castShadow dan shadow map statis
    // (autoUpdate=false): toggle visibilitas mengubah isi
    // shadow map, jadi wajib invalidasi — kalau tidak shot
    // avatar-off mewarisi ghost shadow shot sebelumnya, dan
    // avatar-on kembali tanpa bayangan (issue #67).
    this.shadowRefresh.invalidate('avatar-visibility');
  }

  private setAvatarOpacity(opacity: number): void {
    if (!this.avatar || Math.abs(opacity - this.avatarOpacity) < 0.01) return;
    this.avatarOpacity = opacity;
    this.avatar.visible = this.avatarEnabled;
    this.avatar.traverse((obj) => {
      if (obj.userData.contactShadow) return;
      const mesh = obj as THREE.Mesh;
      const mats = Array.isArray(mesh.material)
        ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const mat of mats) {
        mat.transparent = opacity < 1 || obj.userData.baseOpacity !== undefined;
        mat.opacity = (obj.userData.baseOpacity ?? 1) * opacity;
        mat.depthWrite = opacity >= 1 && obj.userData.baseOpacity === undefined;
      }
    });
  }

  private renderCounters() {
    const { render, memory, programs } = this.renderer.info;
    const sun = this.lighting?.sun;
    return {
      drawCalls: render.calls, triangles: render.triangles, lines: render.lines, points: render.points,
      geometries: memory.geometries, textures: memory.textures, programs: programs?.length ?? 0,
      pixelRatio: this.renderer.getPixelRatio(), quality: this.quality,
      shadowMapSize: sun?.shadow.mapSize.x ?? QUALITY_TIERS[this.quality].shadowMapSize,
      shadowsEnabled: this.renderer.shadowMap.enabled && (sun?.castShadow ?? false),
      shadowRefresh: this.shadowRefreshStats(),
      post: this.postPipeline.stats(),
    };
  }

  renderStats() {
    return { ...this.renderCounters(), fps: this.fpsEma, frames: this.frames, perf: this.perf.snapshot() };
  }

  async measureFps(options?: MeasureFpsOptions) {
    const { warmupFrames, sampleFrames } = validateMeasureFpsOptions(options);
    if (this.measuring) throw new Error('Pengukuran FPS sedang berjalan');
    const scene = this.scene;
    if (!scene || this.disposed) throw new Error('Scene belum siap untuk pengukuran FPS');
    this.measuring = true;
    const perf = new PerfStats(sampleFrames);
    try {
      let previous = 0;
      // Tanpa warmup, render satu baseline agar sampel pertama tetap
      // berupa selang antara dua frame yang benar-benar dirender.
      const baselineFrames = Math.max(1, warmupFrames);
      for (let i = 0; i < baselineFrames + sampleFrames; i++) {
        await new Promise<void>((resolve, reject) => requestAnimationFrame((now) => {
          try {
            if (this.disposed || this.scene !== scene) throw new Error('Scene berubah selama pengukuran FPS');
            this.renderOnce();
            if (i >= baselineFrames) perf.push(now - previous);
            previous = now;
            resolve();
          } catch (error) { reject(error); }
        }));
      }
      return { warmupFrames, sampleFrames, ...perf.snapshot(), ...this.renderCounters() };
    } finally {
      this.measuring = false;
    }
  }

  playableState(): PlayableState | null {
    if (!this.controller || !this.thirdPerson) return null;
    const p = this.controller.position;
    return {
      position: { x: p.x, y: p.y, z: p.z },
      grounded: this.controller.grounded,
      respawnCount: this.controller.respawnCount,
      cameraDistance: this.thirdPerson.currentDistance,
      fps: this.fpsEma,
      frames: this.frames,
      elapsedSeconds: this.elapsed,
      touching: [...this.controller.touchingIds],
      ...this.renderCounters(),
      perf: this.perf.cachedSnapshot(),
      distanceCulled: this.distanceCulled,
    };
  }

  /** Proxy object per instanceId (T08 bridge/tests). */
  sceneObject(instanceId: string): THREE.Object3D | undefined {
    return this.objectsById.get(instanceId);
  }

  /**
   * Terapkan dirty entries Luau ke proxy Three (T08): CFrame ->
   * position/quaternion, Size -> scale relatif baseSize, Color/
   * Transparency -> material, Destroy -> hapus object, part runtime
   * baru -> box proxy. Character part dilewati (avatar mesh T05).
   * Mengembalikan jumlah entry yang benar-benar diterapkan.
   */
  applyWorldDirty(entries: readonly DirtyEntry[]): number {
    if (!this.scene) return 0;
    const applied = applyDirtyToScene(this.scene, this.objectsById, entries);
    if (applied > 0) this.shadowRefresh.invalidate('dirty');
    return applied;
  }

  /** Statistik efek visual untuk capture/proof (ADR-0049). */
  meshStats(): ReturnType<LocalMeshes['stats']> | null {
    return (this.scene?.userData.localMeshes as LocalMeshes | undefined)?.stats() ?? null;
  }

  /** Statistik audio lokal untuk capture/proof (ADR-0051). */
  soundStats(): SoundStats | null {
    const sounds = this.scene?.userData.localSounds as LocalSounds | undefined;
    return sounds ? sounds.stats() : null;
  }

  /** Event audio host untuk diteruskan WorldBridge ke Luau. */
  drainSoundEvents(): SoundEvent[] {
    const sounds = this.scene?.userData.localSounds as LocalSounds | undefined;
    return sounds ? sounds.drainEvents() : [];
  }

  validateSoundEvent(event: SoundEvent): boolean {
    const sounds = this.scene?.userData.localSounds as LocalSounds | undefined;
    return sounds ? sounds.validateEvent(event) : false;
  }

  /** Statistik animasi lokal untuk capture/proof (ADR-0052). */
  animationStats(): AnimationStats | null {
    const animations = this.scene?.userData.localAnimations as
      LocalAnimations | undefined;
    return animations ? animations.stats() : null;
  }

  /** Event animasi host untuk diteruskan WorldBridge ke Luau. */
  drainAnimationEvents(): AnimationEvent[] {
    const animations = this.scene?.userData.localAnimations as
      LocalAnimations | undefined;
    return animations ? animations.drainEvents() : [];
  }

  validateAnimationEvent(event: AnimationEvent): boolean {
    const animations = this.scene?.userData.localAnimations as
      LocalAnimations | undefined;
    return animations ? animations.validateEvent(event) : false;
  }

  /** Statistik constraint physics untuk capture/proof (ADR-0053). */
  physicsStats(): PhysicsStats | null {
    const physics = this.scene?.userData.constraintPhysics as
      ConstraintPhysics | undefined;
    return physics ? physics.stats() : null;
  }

  /** Maju solver satu frame bridge; collider controller mengikuti
   * pose dinamis terbaru sebelum controller step. */
  stepPhysics(dt: number): void {
    const physics = this.scene?.userData.constraintPhysics as
      ConstraintPhysics | undefined;
    if (!physics || this.captureFrozen || this.proofFrozen) return;
    physics.update(dt);
    this.syncPhysicsColliders();
    this.shadowRefresh.invalidate('physics');
  }

  /** Sinkronisasi solver -> Luau (drain tepat sekali). */
  drainPhysicsSync(): PhysicsSync {
    const physics = this.scene?.userData.constraintPhysics as
      ConstraintPhysics | undefined;
    return physics ? physics.drainSync()
      : { bodies: [], constraints: [] };
  }

  private syncPhysicsColliders(): void {
    if (!this.controller) return;
    const physics = this.scene?.userData.constraintPhysics as
      ConstraintPhysics | undefined;
    if (!physics) return;
    const stats = physics.stats();
    const byId = new Map(
      this.controller.colliders.map((c) => [c.instanceId, c]));
    for (const body of stats.bodyList) {
      const collider = byId.get(body.id);
      const obj = this.objectsById.get(body.id);
      if (!collider || !obj) continue;
      const size = obj.userData.baseSize as THREE.Vector3 | undefined;
      if (!size) continue;
      const m = new THREE.Matrix4().makeRotationFromQuaternion(
        obj.quaternion);
      const e = m.elements;
      const rotation = [
        e[0]!, e[4]!, e[8]!, e[1]!, e[5]!, e[9]!,
        e[2]!, e[6]!, e[10]!,
      ];
      const effectiveSize = {
        x: size.x * obj.scale.x, y: size.y * obj.scale.y,
        z: size.z * obj.scale.z,
      };
      const center = {
        x: body.position[0], y: body.position[1],
        z: body.position[2],
      };
      const { box, rotated } = worldAabb(
        center, effectiveSize, rotation);
      collider.box = box;
      collider.rotated = rotated;
      if (collider.oriented) {
        collider.oriented = {
          center, size: effectiveSize, rotation,
        };
      }
    }
  }

  effectsStats(): EffectsStats | null {
    const effects = this.scene?.userData.effects as Effects | undefined;
    return effects ? effects.stats() : null;
  }

  /** Statistik refresh shadow statis (bukti/benchmark ADR-0043). */
  shadowRefreshStats(): { refreshes: number; skips: number; pending: boolean; reason: string } {
    return {
      refreshes: this.shadowRefresh.refreshes,
      skips: this.shadowRefresh.skips,
      pending: this.shadowRefresh.pending,
      reason: this.shadowRefresh.reason,
    };
  }

  /** Kamera aktif untuk proyeksi label HTML Billboard/Surface (T09). */
  get activeCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  renderOnce(): void {
    if (!this.scene) return;
    this.renderer.info.reset();
    // V1 distance culling hanya bila kamera bergerak >5 stud dari
    // cek terakhir — iterasi kandidat kecil saja, bukan semua part.
    // V2: shadow frustum follows the avatar (orbit target when not
    // playable) so shadows stay crisp wherever the player walks.
    const lighting = this.scene.userData.lighting as SceneLighting | undefined;
    if (lighting) {
      const p = this.controller?.position;
      const focusMoved = lighting.follow(
        p ? new THREE.Vector3(p.x, p.y, p.z) : this.controls.target);
      if (focusMoved) this.shadowRefresh.invalidate('shadow-focus');
      // Avatar bergerak di dalam satu texel pun bayangannya ikut.
      if (p) {
        const pos = new THREE.Vector3(p.x, p.y, p.z);
        if (pos.distanceToSquared(this.lastAvatarPos) > 0.0004) {
          this.lastAvatarPos.copy(pos);
          this.shadowRefresh.invalidate('avatar');
        }
      }
    }
    // V5: animasi bidang air ringan (no-op bila bundle tanpa air).
    const terrainUpdate = this.scene.userData.terrainUpdate as ((t: number) => void) | undefined;
    terrainUpdate?.(this.elapsed);
    // V6: rig NPC mengikuti delta posisi anchor-nya.
    const animDt = this.elapsed - this.lastAnimElapsed;
    this.lastAnimElapsed = this.elapsed;
    if (animDt > 0 && animateSceneCharacters(this.scene, Math.min(animDt, 0.25))) {
      this.shadowRefresh.invalidate('npc');
    }
    // Efek visual (ADR-0049): capture beku maju sekali deterministik;
    // pengukuran FPS hanya render (dt 0); gameplay fixed-step.
    const effects = this.scene.userData.effects as Effects | undefined;
    if (effects) {
      const daylight = lighting?.config.daylight;
      effects.daylightScale = daylight === undefined
        ? 1 : Math.min(1, Math.max(0.15, daylight));
      if (this.captureFrozen || this.proofFrozen) {
        effects.advanceCapture(this.camera);
      } else if (this.measuring) {
        effects.update(0, this.camera);
      } else {
        effects.update(this.elapsed - this.lastEffectsElapsed, this.camera);
      }
    }
    this.lastEffectsElapsed = this.elapsed;
    // Constraint physics (ADR-0053): capture/proof maju tepat
    // 1 detik sekali; gameplay hanya dari WorldBridge.frame
    // (stepPhysics), tidak pernah dari jam render (anti dobel).
    const physics = this.scene.userData.constraintPhysics as
      ConstraintPhysics | undefined;
    if (physics && (this.captureFrozen || this.proofFrozen)) {
      physics.advanceCapture();
      this.syncPhysicsColliders();
    }
    // AnimationTrack lokal (ADR-0052): waktu hanya dari elapsed
    // render; capture/proof maju sekali deterministik lalu beku,
    // pengukuran FPS tidak memajukan track.
    const animations = this.scene.userData.localAnimations as
      LocalAnimations | undefined;
    if (animations) {
      if (this.captureFrozen || this.proofFrozen) {
        animations.advanceCapture();
      } else if (!this.measuring) {
        animations.update(Math.min(
          Math.max(this.elapsed - this.lastTrackElapsed, 0), 0.25));
      }
    }
    this.lastTrackElapsed = this.elapsed;
    // Audio spasial (ADR-0051): listener = kamera, kanan kamera
    // untuk pan; capture tetap mute tapi gain/pan terhitung.
    const sounds = this.scene.userData.localSounds as LocalSounds | undefined;
    if (sounds) {
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      sounds.update(
        [this.camera.position.x, this.camera.position.y, this.camera.position.z],
        [right.x, right.y, right.z]);
    }
    if (this.camera.position.distanceToSquared(this.lastCullCameraPos) > 25) {
      this.lastCullCameraPos.copy(this.camera.position);
      const culled = updateDistanceCulling(this.distanceCullHandles, this.camera.position);
      if (culled !== this.distanceCulled) {
        this.distanceCulled = culled;
        this.shadowRefresh.invalidate('distance-culling');
      }
    }
    // Entri transparan global jauh->dekat ruang pandang sebelum
    // blend (no-op bila urutan sudah benar).
    sortTransparentInstances(
      this.scene, this.objectsById, this.camera.position,
      this.camera.getWorldDirection(new THREE.Vector3()));
    this.decals?.update(this.camera);
    this.worldGui?.update(this.camera, this.viewportHeight);
    if (this.renderer.shadowMap.enabled && this.shadowRefresh.consume()) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    // Post bertier (ADR-0044): low render langsung; standard/
    // desktop lewat composite HDR. Fog mengikuti jalur: langsung
    // memakai warna pra-ACES (seam langit V2), composite memakai
    // horizon linear mentah karena ACES terjadi di composite.
    const post = this.scene.userData.postEffects as PostEffects | undefined;
    const config = lighting?.config;
    if (this.scene.fog && config) {
      const fog = this.scene.fog as THREE.Fog;
      fog.color.copy(
        this.quality === 'low' || !this.postEnabled
          ? config.fogColor : config.skyHorizon);
      // Fog capture (ADR-0046): rentang efektif dari fog dasar
      // config + jarak kamera ke subjek (lookAt freecam, else
      // pusat bounds). 'on' = dasar persis, tanpa drift gameplay.
      // lookAt bisa dekat kamera walau peta jauh di bawahnya
      // (arah pandang sama, panjang vektor beda): pakai jarak
      // terbesar ke lookAt / pusat bounds supaya scale tidak
      // bergantung panjang vektor lookAt mentah (Sol slice9).
      const cameraDistance = captureCameraDistance(
        [this.camera.position.x, this.camera.position.y,
          this.camera.position.z],
        this.freeCam ? this.freeCam.lookAt : null,
        [this.sceneCenter.x, this.sceneCenter.y, this.sceneCenter.z],
      );
      const range = captureFogRange(
        config.fogNear, config.fogFar, this.fogMode, cameraDistance);
      fog.near = range.near;
      fog.far = range.far;
      this.lastFogRange = {
        mode: this.fogMode, near: range.near, far: range.far,
        baseNear: config.fogNear, baseFar: config.fogFar,
        cameraDistance,
      };
    }
    this.postPipeline.render(
      this.renderer, this.scene, this.camera,
      this.postEnabled ? this.quality : 'low',
      post?.resolve() ?? {
        exposureCompensation: 0, colorCorrection: null, bloom: null,
        blur: null, depthOfField: null, sunRays: null, selectedIds: {},
      },
      post?.version ?? 0,
      config && config.daylight > 0 ? config.celestialSun : null);
    // info.autoReset=false + reset di awal renderOnce: drawCalls
    // mencakup semua pass frame ini, post.passes jumlah pass-nya.
  }

  /** PNG canvas sesudah render sinkron (bukti visual headless T11;
   *  overlay HUD DOM tidak ikut — itu dibuktikan panel/teks). */
  snapshotPng(): string {
    this.renderOnce();
    return this.renderer.domElement.toDataURL('image/png');
  }

  start(): void {
    if (this.raf) return;
    this.lastTime = performance.now();
    this.lastRenderedAt = null;
    const loop = (now: number) => {
      if (this.disposed) return;
      const ms = now - this.lastTime;
      this.lastTime = now;
      if (!this.scene || this.captureFrozen || this.proofFrozen || this.measuring) {
        this.lastRenderedAt = null;
        this.raf = requestAnimationFrame(loop);
        return;
      }
      const dt = Math.min(Math.max(ms / 1000, 0), 0.5);
      this.elapsed += dt;
      if (this.controller && this.thirdPerson) {
        if (this.externalFrame) this.externalFrame(dt, this.currentInput());
        else {
          this.stepPhysics(dt);
          this.controller.advance(dt, this.currentInput());
        }
        this.syncPlayable(dt);
      } else {
        this.controls.update();
      }
      this.renderOnce();
      this.frames++;
      const previous = this.lastRenderedAt;
      this.lastRenderedAt = now;
      if (previous !== null) {
        const frameMs = now - previous;
        if (frameMs > 0) {
          this.perf.push(frameMs);
          const instant = 1000 / frameMs;
          const k = 1 - Math.exp(-Math.min(frameMs / 1000, 0.5) / 0.5);
          this.fpsEma = this.fpsEma === 0 ? instant : this.fpsEma * (1 - k) + instant * k;
        }
      }
      if (this.onPlayableFrame) {
        const state = this.playableState();
        if (state) this.onPlayableFrame(state);
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointercancel', this.onPointerUp);
    canvas.removeEventListener('wheel', this.onWheel);
    this.gizmo?.detach();
    this.gizmo?.dispose();
    this.detachStudioObjects();
    if (this.gizmoProxy) {
      this.gizmoProxy.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mat = mesh.material as THREE.Material | undefined;
        mat?.dispose();
      });
      this.gizmoProxy = null;
    }
    this.controls.dispose();
    this.postPipeline.dispose();
    this.disposeEnvironment();
    this.disposeWorldGui();
    if (this.scene) disposeScene(this.scene);
    this.scene = null;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
