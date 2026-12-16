import * as THREE from 'three';
import { skyGradient, type SkyGradientColors } from './lighting';

/**
 * Scene sementara PMREM (ADR-0043, fix Dot PR66).
 *
 * Kubus muka MEMINJAM tekstur skybox milik SkyEnvironment/scene:
 * teardown hanya melepas geometri + material sementara yang dibuat
 * di sini, tidak pernah tekstur pinjaman (disposeScene generik
 * akan membunuh skybox yang masih tampil). Jalur gradien tidak
 * punya tekstur; geometri/material gradien sementara ikut dilepas.
 */
export function createEnvironmentScene(
  faceTextures: readonly THREE.Texture[] | null,
  colors: SkyGradientColors,
): THREE.Scene {
  const envScene = new THREE.Scene();
  if (faceTextures && faceTextures.length > 0) {
    const cube = new THREE.Mesh(
      new THREE.BoxGeometry(16, 16, 16),
      faceTextures.map((map) => new THREE.MeshBasicMaterial({
        map, side: THREE.BackSide, toneMapped: false,
      })));
    envScene.add(cube);
  } else {
    const sky = skyGradient(10, new THREE.Vector3(), colors);
    sky.material.toneMapped = false; // PMREM menyimpan warna linear, bukan hasil ACES.
    envScene.add(sky);
  }
  return envScene;
}

/** Lepas hanya geometri/material sementara, tepat sekali tiap objek. */
export function releaseEnvironmentScene(envScene: THREE.Scene): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  envScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments
      || obj instanceof THREE.Points) {
      if (obj.geometry) geometries.add(obj.geometry);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const material of mats) if (material) materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  envScene.clear();
}

/**
 * Pemilik target PMREM: mengganti target melepas yang lama tepat
 * sekali, dispose berulang tidak melepas dua kali.
 */
export class PmremTargetHolder {
  private target: THREE.WebGLRenderTarget | null = null;

  get texture(): THREE.Texture | null {
    return this.target?.texture ?? null;
  }

  replace(target: THREE.WebGLRenderTarget): void {
    if (this.target === target) return;
    this.target?.dispose();
    this.target = target;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
  }
}
