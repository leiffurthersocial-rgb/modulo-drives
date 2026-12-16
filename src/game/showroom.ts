/**
 * Showroom: studio scene for the title menu and garage. Studio HDRI for car
 * reflections, a glossy dark floor that fades into fog, overhead emissive
 * light strips (bloom) and a slowly turning turntable.
 */
import * as THREE from 'three/webgpu';
import { color, float, mix, positionWorld, smoothstep, length, vec3, mx_noise_float, uv as uvNode } from 'three/tsl';
import { damp } from '../core/math.ts';
import type { QualityPreset } from '../core/settings.ts';
import { createCarModel, LIVERIES, type CarModel } from '../render/car-model.ts';
import { applySky, Lighting, MOODS } from '../render/environment.ts';
import { emissiveMaterial } from '../render/materials.ts';
import type { Progress } from '../render/assets.ts';

export class Showroom {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(36, 1, 0.1, 400);
  readonly car: CarModel;
  private turntable = new THREE.Group();
  private lighting: Lighting;
  private t = 0;
  private yaw = 0.6;
  mode: 'menu' | 'garage' = 'menu';
  private camPos = new THREE.Vector3(7, 2.2, 7);
  private camLook = new THREE.Vector3(0, 0.6, 0);

  constructor(preset: QualityPreset, livery: number) {
    const s = this.scene;
    this.lighting = new Lighting(s, MOODS.studio, preset);
    this.lighting.sun.position.set(4, 9, 6);
    this.lighting.sun.intensity = 2.4;
    this.lighting.follow(new THREE.Vector3(), new THREE.Vector3(0, 0, 1));
    this.lighting.sun.position.set(5, 10, 4);
    const rim = new THREE.DirectionalLight(0xffb48a, 2.2);
    rim.position.set(-6, 3, -7);
    s.add(rim);
    const key = new THREE.SpotLight(0xffffff, 120, 30, 0.55, 0.6, 1.5);
    key.position.set(0, 9, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0005;
    s.add(key, key.target);

    // floor: glossy dark concrete with a soft radial pool of light under the car
    const floorMat = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.22, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.18 });
    const r = length(positionWorld.xz);
    const pool = smoothstep(9, 1.5, r);
    const grain = mx_noise_float(positionWorld.xz.mul(3)).mul(0.015);
    floorMat.colorNode = mix(color(0x07080a), color(0x24272d), pool).add(grain);
    floorMat.roughnessNode = mix(float(0.45), float(0.16), pool);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 96), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);
    // turntable disc with a lit rim
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.45, 0.08, 96), new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.35, metalness: 0.6 }));
    disc.position.y = 0.04;
    disc.receiveShadow = true;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.43, 0.018, 8, 160), emissiveMaterial(0xff4d1f, 3));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.075;
    this.turntable.add(disc, ring);
    s.add(this.turntable);
    // overhead light strips
    const stripMat = emissiveMaterial(0xffffff, 6);
    for (let i = -2; i <= 2; i++) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 7), stripMat);
      strip.position.set(i * 1.1, 6.5, 0);
      s.add(strip);
    }
    // back wall with vertical slats (catches the rim light)
    const wallMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.7, metalness: 0.1 });
    wallMat.colorNode = vec3(0.05, 0.055, 0.065);
    for (let i = -10; i <= 10; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 9, 0.5), wallMat);
      const a = (i / 10) * 1.3 + Math.PI;
      slat.position.set(Math.sin(a) * 18, 4.5, Math.cos(a) * 18);
      slat.lookAt(0, 4.5, 0);
      s.add(slat);
      if (i % 3 === 0) {
        const glow = new THREE.Mesh(new THREE.BoxGeometry(0.06, 8, 0.06), emissiveMaterial(0xff4d1f, 2.2));
        glow.position.set(Math.sin(a) * 17.6, 4.5, Math.cos(a) * 17.6);
        s.add(glow);
      }
    }

    this.car = createCarModel(LIVERIES[livery % LIVERIES.length]!);
    this.car.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true; });
    this.turntable.add(this.car.root);
    // soft contact shadow under the car (ambient occlusion blob)
    const blobMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const bd = length(uvNode().sub(0.5).mul(vec3(1, 0.5, 0).xy)).mul(2);
    blobMat.colorNode = vec3(0, 0, 0);
    blobMat.opacityNode = smoothstep(1, 0.35, bd).mul(0.85);
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 5.4), blobMat);
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = 0.085;
    this.turntable.add(blob);
    this.car.root.position.y = 0.08;
  }

  async load(progress?: Progress): Promise<void> {
    await applySky(this.scene, MOODS.studio, progress);
    this.scene.environmentIntensity = 0.9;
    this.scene.background = new THREE.Color(0x07080a);
    this.scene.fog = new THREE.Fog(0x07080a, 14, 34);
  }

  setLivery(i: number): void {
    this.car.setLivery(LIVERIES[i % LIVERIES.length]!);
  }

  /** Garage: user can spin the car. */
  spin(d: number): void {
    this.yaw += d;
  }

  update(dt: number, aspect: number): void {
    this.t += dt;
    this.yaw += dt * (this.mode === 'menu' ? 0.18 : 0.08);
    this.turntable.rotation.y = this.yaw;
    const wide = aspect < 1 ? 1.5 : 1;
    const target = this.mode === 'menu'
      ? new THREE.Vector3(-2.2 * wide + Math.sin(this.t * 0.07) * 0.6, 1.35, 8.6 * wide)
      : new THREE.Vector3(5.2 * wide, 1.6, 5.8 * wide);
    const look = this.mode === 'menu' ? new THREE.Vector3(-1.9, 0.55, 0) : new THREE.Vector3(-1.2, 0.55, 0);
    for (const k of ['x', 'y', 'z'] as const) {
      this.camPos[k] = damp(this.camPos[k], target[k], 2.2, dt);
      this.camLook[k] = damp(this.camLook[k], look[k], 2.2, dt);
    }
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 1 ? 50 : 36;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.lighting.dispose();
  }
}
