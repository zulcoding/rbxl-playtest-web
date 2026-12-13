import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { PlaytestBundle } from '../bundle/validateBundle';
import { buildScene, disposeScene, type BuildOptions, type RenderReport } from './scene';

/**
 * WebGLRenderer host for the proxy scene (T04): orbit debug camera,
 * resize handling, render loop, full dispose. WebGLRenderer is the
 * repo default (AGENTS.md); no WebGPU.
 */
export class ProxyRenderer {
  private renderer: THREE.WebGLRenderer;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private scene: THREE.Scene | null = null;
  private raf = 0;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  report: RenderReport | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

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
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  /** Validate + build + frame the bundle. Awaits local mesh loads. */
  async loadBundle(bundle: PlaytestBundle, options: BuildOptions = {}): Promise<RenderReport> {
    if (this.scene) disposeScene(this.scene);
    const built = buildScene(bundle, options);
    this.scene = built.scene;
    this.report = built.report;
    await built.ready;

    const center = built.bounds.getCenter(new THREE.Vector3());
    const size = built.bounds.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z, 10);
    this.controls.target.copy(center);
    // Frame by bounds radius along a fixed 3/4 view direction; the
    // earlier per-axis offsets put the camera ~1.7x radius away and
    // the layout rendered small (T04 screenshot iteration 1).
    const dir = new THREE.Vector3(0.62, 0.48, 1).normalize();
    this.camera.position.copy(center).addScaledVector(dir, radius * 1.18);
    this.camera.near = Math.max(radius / 100, 0.1);
    this.camera.far = Math.max(radius * 30, 600);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.renderOnce();
    return built.report;
  }

  renderOnce(): void {
    if (this.scene) this.renderer.render(this.scene, this.camera);
  }

  start(): void {
    if (this.raf) return;
    const loop = () => {
      if (this.disposed) return;
      this.controls.update();
      this.renderOnce();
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
    this.controls.dispose();
    if (this.scene) disposeScene(this.scene);
    this.scene = null;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
