/**
 * Car entity: physics Vehicle + visual CarModel, with fixed-step → render
 * interpolation, wheel placement from suspension state, and lights.
 */
import * as THREE from 'three/webgpu';
import type { ActionState } from '../input/input.ts';
import { GT_SPEC, Vehicle } from '../physics/vehicle.ts';
import type { PhysicsWorld } from '../physics/world.ts';
import { createCarModel, type CarModel, type Livery } from '../render/car-model.ts';

const CG_HEIGHT = 0.46; // body origin height above ground at static ride height

export class Car {
  readonly vehicle: Vehicle;
  readonly model: CarModel;
  readonly object = new THREE.Group();
  readonly controls: ActionState = { steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false };
  readonly prevPos = new THREE.Vector3();
  readonly currPos = new THREE.Vector3();
  readonly prevQuat = new THREE.Quaternion();
  readonly currQuat = new THREE.Quaternion();
  /** Interpolated render pose. */
  readonly position = new THREE.Vector3();
  readonly quaternion = new THREE.Quaternion();
  readonly velocity = new THREE.Vector3();
  headlight: THREE.SpotLight | null = null;

  constructor(phys: PhysicsWorld, livery: Livery, pos: THREE.Vector3, yaw: number, public readonly name: string, public readonly isPlayer = false) {
    this.vehicle = new Vehicle(phys, GT_SPEC, { x: pos.x, y: pos.y + CG_HEIGHT + 0.05, z: pos.z }, yaw);
    this.model = createCarModel(livery);
    this.model.root.position.y = -CG_HEIGHT;
    this.object.add(this.model.root);
    this.object.name = name;
    this.snapshot();
    this.snapshot();
  }

  addHeadlights(): void {
    const spot = new THREE.SpotLight(0xf2f5ff, 160, 90, 0.42, 0.55, 1.6);
    spot.position.set(0, 0.25, 2.0);
    spot.target.position.set(0, -0.6, 14);
    this.object.add(spot, spot.target);
    this.headlight = spot;
  }

  /** Call after each physics step. */
  snapshot(): void {
    this.prevPos.copy(this.currPos);
    this.prevQuat.copy(this.currQuat);
    const t = this.vehicle.body.translation();
    const r = this.vehicle.body.rotation();
    this.currPos.set(t.x, t.y, t.z);
    this.currQuat.set(r.x, r.y, r.z, r.w);
  }

  /** Teleport (and clear interpolation history). */
  place(pos: THREE.Vector3, yaw: number): void {
    this.vehicle.reset({ x: pos.x, y: pos.y + CG_HEIGHT + 0.12, z: pos.z }, yaw);
    this.snapshot();
    this.snapshot();
  }

  /** Render-rate update: interpolate pose, place wheels, lights. */
  sync(alpha: number): void {
    this.position.lerpVectors(this.prevPos, this.currPos, alpha);
    this.quaternion.slerpQuaternions(this.prevQuat, this.currQuat, alpha);
    this.object.position.copy(this.position);
    this.object.quaternion.copy(this.quaternion);
    const v = this.vehicle.body.linvel();
    this.velocity.set(v.x, v.y, v.z);
    const spec = this.vehicle.spec;
    for (let i = 0; i < 4; i++) {
      const w = this.vehicle.wheels[i]!;
      const vis = this.model.wheels[i]!;
      const ext = spec.restLength - w.compression;
      // wheel centre (body frame) = hard point − up·(suspension length)
      vis.root.position.set(w.local.x, w.local.y - ext + CG_HEIGHT, w.local.z);
      vis.root.rotation.set(0, w.steer, 0);
      vis.spin.rotation.x = w.spin;
    }
    const braking = this.vehicle.brake > 0.1 || this.controls.handbrake;
    this.model.setBraking(braking);
  }

  get speedKmh(): number {
    return this.vehicle.speedKmh;
  }
}

