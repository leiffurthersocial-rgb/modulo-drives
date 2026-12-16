/**
 * Racing camera rig (RESEARCH §1.2): spring-damped chase cam with velocity
 * look-ahead, speed-dependent FOV kick, boost punch, procedural shake from
 * road speed / impacts / kerbs, plus hood and bumper views.
 */
import * as THREE from 'three/webgpu';
import { clamp, damp, lerp, noise1, smoothstep } from '../core/math.ts';
import { settings } from '../core/settings.ts';

export type CameraMode = 'chase' | 'far' | 'hood' | 'bumper';
export const CAMERA_MODES: CameraMode[] = ['chase', 'far', 'hood', 'bumper'];

export interface CameraTarget {
  position: THREE.Vector3; // interpolated body position
  quaternion: THREE.Quaternion;
  velocity: THREE.Vector3;
  speed: number; // m/s forward
  boost: boolean;
  slide: number; // 0..1
  rough: number; // 0..1 (kerbs, grass)
}

const OFFSETS: Record<CameraMode, { back: number; up: number; look: number; fov: number; lag: number }> = {
  chase: { back: 6.2, up: 1.85, look: 1.05, fov: 62, lag: 1 },
  far: { back: 9, up: 2.7, look: 1.2, fov: 58, lag: 1 },
  hood: { back: -0.35, up: 1.12, look: 1.05, fov: 70, lag: 0 },
  bumper: { back: -2.35, up: 0.55, look: 0.55, fov: 74, lag: 0 },
};

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'chase';
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private yaw = 0;
  private fov = 62;
  private shake = 0;
  private t = 0;
  private initialised = false;
  private tmp = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  /** Orbit override for replays / attract mode. */
  orbit: { angle: number; radius: number; height: number } | null = null;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.1, 4000);
  }

  next(): void {
    this.mode = CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length]!;
    this.initialised = false;
  }

  impact(strength: number): void {
    this.shake = Math.min(1.5, this.shake + strength);
  }

  snap(): void {
    this.initialised = false;
  }

  update(dt: number, t: CameraTarget): void {
    this.t += dt;
    const o = OFFSETS[this.mode];
    this.fwd.set(0, 0, 1).applyQuaternion(t.quaternion);
    const heading = Math.atan2(this.fwd.x, this.fwd.z);
    const speedKmh = Math.abs(t.speed) * 3.6;

    if (this.orbit) {
      this.orbit.angle += dt * 0.25;
      this.pos.set(
        t.position.x + Math.sin(this.orbit.angle) * this.orbit.radius,
        t.position.y + this.orbit.height,
        t.position.z + Math.cos(this.orbit.angle) * this.orbit.radius,
      );
      this.camera.position.copy(this.pos);
      this.camera.lookAt(t.position.x, t.position.y + 0.6, t.position.z);
      this.camera.fov = 45;
      this.camera.updateProjectionMatrix();
      return;
    }

    if (!this.initialised) {
      this.yaw = heading;
      this.fov = o.fov;
      this.initialised = true;
    }

    if (o.lag > 0) {
      // Chase: yaw follows heading with a speed-dependent spring; when sliding,
      // bias toward the velocity direction so drifts are framed from the side.
      const velHeading = t.velocity.lengthSq() > 9 ? Math.atan2(t.velocity.x, t.velocity.z) : heading;
      const reversing = t.speed < -1;
      let targetYaw = reversing ? heading : heading + angleDiff(velHeading, heading) * 0.55;
      if (t.speed < -1) targetYaw = heading;
      const rate = lerp(3.2, 6.5, smoothstep(0, 40, Math.abs(t.speed)));
      this.yaw += angleDiff(targetYaw, this.yaw) * (1 - Math.exp(-rate * dt));
      const back = o.back + smoothstep(10, 70, Math.abs(t.speed)) * 0.9 - (t.boost ? -0.5 : 0);
      const up = o.up - smoothstep(30, 80, Math.abs(t.speed)) * 0.25;
      const target = this.tmp.set(t.position.x - Math.sin(this.yaw) * back, t.position.y + up, t.position.z - Math.cos(this.yaw) * back);
      // vertical is smoothed more than horizontal so bumps don't jolt the view
      this.pos.x = damp(this.pos.x, target.x, 30, dt);
      this.pos.z = damp(this.pos.z, target.z, 30, dt);
      this.pos.y = damp(this.pos.y, target.y, 8, dt);
      if (!isFinite(this.pos.x) || this.pos.distanceTo(target) > 30) this.pos.copy(target);
      const aheadDist = 6 + Math.abs(t.speed) * 0.12;
      this.look.set(t.position.x + Math.sin(this.yaw) * aheadDist, t.position.y + o.look, t.position.z + Math.cos(this.yaw) * aheadDist);
    } else {
      // Mounted cameras: rigid to the body, look along the body.
      const local = this.tmp.set(0, o.up, -o.back).applyQuaternion(t.quaternion);
      this.pos.copy(t.position).add(local);
      this.look.copy(this.pos).addScaledVector(this.fwd, 20);
      this.look.y -= o.up - o.look;
    }

    // FOV: speed kick + boost punch
    const kick = smoothstep(40, 260, speedKmh) * 16 + (t.boost ? 7 : 0);
    this.fov = damp(this.fov, o.fov + kick, t.boost ? 4 : 2.5, dt);

    // Shake: high-frequency road buzz at speed + kerbs + impacts (decays)
    this.shake = Math.max(0, this.shake - dt * 2.2);
    const amount = settings.cameraShake * (smoothstep(120, 280, speedKmh) * 0.012 + t.rough * 0.03 + t.slide * 0.008 + this.shake * 0.12 + (t.boost ? 0.01 : 0));
    const sx = noise1(this.t * 23) - 0.5, sy = noise1(this.t * 27 + 31) - 0.5;
    this.camera.position.set(this.pos.x + sx * amount, this.pos.y + sy * amount, this.pos.z);
    this.camera.lookAt(this.look);
    this.camera.rotateZ((noise1(this.t * 9 + 7) - 0.5) * amount * 0.6);
    this.camera.fov = clamp(this.fov, 40, 100);
    this.camera.updateProjectionMatrix();
  }

  setAspect(a: number): void {
    this.camera.aspect = a;
    this.camera.updateProjectionMatrix();
  }

  /** Heading of the camera (for the shadow follow). */
  forward(out: THREE.Vector3): THREE.Vector3 {
    return this.camera.getWorldDirection(out);
  }
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
