/**
 * Raycast vehicle on a Rapier rigid body (see docs/RESEARCH.md §2).
 *  - per-wheel ray-cast spring/damper suspension + anti-roll bars
 *  - lateral force: simplified Pacejka on slip angle
 *  - longitudinal force: drive/brake demand, friction-circle limited (longitudinal priority)
 *  - drivetrain: torque curve, 6-speed auto, RWD
 *  - assists: speed-sensitive steering, counter-steer, traction control, yaw stability
 *
 * Local frame: +Z forward, +Y up, +X left.
 */
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { clamp, damp, DEG, smoothstep } from '../core/math.ts';
import { autoShift, driveForce, engineBrakeForce, GT_ENGINE, rpmFromSpeed, type EngineSpec } from './drivetrain.ts';
import { combine, lateralForce, PEAK_SLIP_ANGLE, type SurfaceInfo, SURFACES } from './tyre.ts';
import { GROUP_CAR, QUERY_GROUND, R, type PhysicsWorld } from './world.ts';
import type { ActionState } from '../input/input.ts';

export interface VehicleSpec {
  mass: number;
  halfExtents: [number, number, number];
  colliderOffsetY: number;
  wheelBase: [front: number, rear: number];
  trackHalf: number;
  hardPointY: number;
  wheelRadius: number;
  restLength: number;
  frequency: [front: number, rear: number];
  dampingRatio: number;
  antiRoll: [front: number, rear: number];
  maxSteer: number;
  minSteerAtSpeed: number;
  brakeForce: number;
  handbrakeForce: number;
  cdA: number;
  clA: number;
  /** Arcade stability: rear tyre μ multiplier (>1 = more stable). */
  rearGripBias: number;
  engine: EngineSpec;
}

export const GT_SPEC: VehicleSpec = {
  mass: 1300,
  halfExtents: [0.92, 0.32, 2.2],
  colliderOffsetY: 0.2,
  wheelBase: [1.36, -1.32],
  trackHalf: 0.8,
  hardPointY: 0.12,
  wheelRadius: 0.34,
  restLength: 0.3,
  frequency: [2.0, 2.1],
  dampingRatio: 0.42,
  antiRoll: [0.45, 0.25],
  maxSteer: 32 * DEG,
  minSteerAtSpeed: 7 * DEG,
  brakeForce: 15500,
  handbrakeForce: 7000,
  cdA: 0.82,
  clA: 1.1,
  rearGripBias: 1.08,
  engine: GT_ENGINE,
};

export interface WheelState {
  front: boolean;
  left: boolean;
  local: { x: number; y: number; z: number };
  contact: boolean;
  compression: number;
  prevCompression: number;
  load: number;
  slipAngle: number;
  saturation: number;
  spin: number; // visual rotation angle
  spinRate: number;
  steer: number;
  surface: SurfaceInfo;
  contactPoint: { x: number; y: number; z: number };
  slideAmount: number; // 0..1, for audio/smoke/skid
}

export interface Assists { steering: boolean; counterSteer: boolean; traction: boolean; stability: boolean }

const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
type V = { x: number; y: number; z: number };

function rotate(q: RAPIER_NS.Rotation, v: V, out: V): V {
  // v' = q * v * q^-1
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  out.x = ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y;
  out.y = iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z;
  out.z = iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x;
  return out;
}
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V, b: V, o: V): V => {
  const x = a.y * b.z - a.z * b.y, y = a.z * b.x - a.x * b.z, z = a.x * b.y - a.y * b.x;
  o.x = x; o.y = y; o.z = z;
  return o;
};
const norm = (a: V): V => {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  a.x /= l; a.y /= l; a.z /= l;
  return a;
};

export class Vehicle {
  readonly body: RAPIER_NS.RigidBody;
  readonly collider: RAPIER_NS.Collider;
  readonly wheels: WheelState[] = [];
  readonly spec: VehicleSpec;
  assists: Assists = { steering: true, counterSteer: true, traction: true, stability: true };

  gear = 0;
  rpm = 900;
  shiftTimer = 0;
  speed = 0; // signed forward speed m/s
  slipAngle = 0; // body slip (rad)
  yawRate = 0;
  steerAngle = 0;
  /** Current steering lock (rad) after the speed-sensitive limit. */
  steerLimit = 0.5;
  throttle = 0;
  brake = 0;
  boostActive = false;
  /** Grid hold: brakes locked, engine free to rev (countdown). */
  hold = false;
  boostMeter = 0.35;
  driftScore = 0;
  airborne = 0; // seconds with no wheel contact
  lastImpulse = 0;
  gripScale = 1; // AI difficulty / catch-up
  private reverseHold = 0;
  private spinFlare = 0;
  onShift?: (gear: number, up: boolean) => void;

  // scratch
  private q = v3(); private up = v3(); private fwd = v3(); private right = v3();
  private hp = v3(); private dir = v3(); private wFwd = v3(); private wRight = v3();
  private vel = v3(); private tmp = v3(); private com = v3(); private prevVel = v3();

  constructor(private phys: PhysicsWorld, spec: VehicleSpec, position: V, yaw: number) {
    const RAP = R();
    this.spec = spec;
    const half = Math.sin(yaw / 2), cw = Math.cos(yaw / 2);
    this.body = phys.world.createRigidBody(
      RAP.RigidBodyDesc.dynamic()
        .setTranslation(position.x, position.y, position.z)
        .setRotation({ x: 0, y: half, z: 0, w: cw })
        .setCcdEnabled(true)
        .setLinearDamping(0)
        .setAngularDamping(0.25)
        .setCanSleep(false),
    );
    const [hx, hy, hz] = spec.halfExtents;
    const m = spec.mass;
    const w = hx * 2, h = 1.2, l = hz * 2;
    this.body.setAdditionalMassProperties(
      m,
      { x: 0, y: 0, z: 0 },
      { x: (m / 12) * (h * h + l * l), y: (m / 12) * (w * w + l * l), z: (m / 12) * (w * w + h * h) },
      { x: 0, y: 0, z: 0, w: 1 },
      true,
    );
    this.collider = phys.world.createCollider(
      RAP.ColliderDesc.roundCuboid(hx - 0.08, hy - 0.08, hz - 0.08, 0.08)
        .setTranslation(0, spec.colliderOffsetY, 0)
        .setDensity(0)
        .setFriction(0.3)
        .setRestitution(0.15)
        .setCollisionGroups(GROUP_CAR)
        .setActiveEvents(RAP.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(8000),
      this.body,
    );
    // Hull nose collider keeps the front from digging into walls.
    for (const [front, z] of [[true, spec.wheelBase[0]], [true, spec.wheelBase[0]], [false, spec.wheelBase[1]], [false, spec.wheelBase[1]]] as const) {
      const left = this.wheels.length % 2 === 0;
      this.wheels.push({
        front, left,
        local: { x: left ? spec.trackHalf : -spec.trackHalf, y: spec.hardPointY, z },
        contact: false, compression: 0, prevCompression: 0, load: 0, slipAngle: 0, saturation: 0,
        spin: 0, spinRate: 0, steer: 0, surface: SURFACES.road!, contactPoint: v3(), slideAmount: 0,
      });
    }
  }

  get speedKmh(): number {
    return Math.abs(this.speed) * 3.6;
  }

  /** Teleport and zero velocities. */
  reset(position: V, yaw: number): void {
    this.body.setTranslation(position, true);
    this.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.gear = 0;
    this.rpm = this.spec.engine.idleRpm;
    for (const w of this.wheels) { w.compression = w.prevCompression = 0; w.spinRate = 0; }
  }

  fixedUpdate(dt: number, input: ActionState): void {
    const spec = this.spec;
    const body = this.body;
    const RAP = R();
    // Rapier forces persist across steps until reset.
    body.resetForces(false);
    body.resetTorques(false);
    const rot = body.rotation();
    const pos = body.translation();
    const linvel = body.linvel();
    const angvel = body.angvel();
    rotate(rot, { x: 0, y: 1, z: 0 }, this.up);
    rotate(rot, { x: 0, y: 0, z: 1 }, this.fwd);
    rotate(rot, { x: -1, y: 0, z: 0 }, this.right);
    this.com = body.worldCom() as V;

    // --- impact detection (velocity delta not explained by our own forces)
    const dvx = linvel.x - this.prevVel.x, dvy = linvel.y - this.prevVel.y, dvz = linvel.z - this.prevVel.z;
    this.lastImpulse = Math.hypot(dvx, dvy, dvz) / dt;
    this.prevVel.x = linvel.x; this.prevVel.y = linvel.y; this.prevVel.z = linvel.z;

    const fwdSpeed = dot(linvel, this.fwd);
    const latSpeed = dot(linvel, this.right);
    this.speed = fwdSpeed;
    const absSpeed = Math.hypot(fwdSpeed, latSpeed);
    this.yawRate = dot(angvel, this.up);
    this.slipAngle = absSpeed > 3 ? Math.atan2(latSpeed, Math.abs(fwdSpeed)) : 0;

    // --- inputs → throttle/brake/reverse
    let throttle = input.throttle;
    let brake = input.brake;
    if (this.hold) {
      brake = 1;
      this.reverseHold = 0;
    } else if (this.gear >= 0 && brake > 0.3 && fwdSpeed < 0.8 && throttle < 0.1) {
      this.reverseHold += dt;
      if (this.reverseHold > 0.25) this.gear = -1;
    } else this.reverseHold = 0;
    if (this.gear < 0) {
      if (throttle > 0.1 && fwdSpeed > -0.8) this.gear = 0;
      else { const t = throttle; throttle = brake; brake = t; }
    }

    // --- steering with assists
    // Grip-limited steering: kinematic angle for ~1.15 g at this speed plus the tyre's peak
    // slip angle, so full lock sits at the limit instead of far past it (see RESEARCH §2.4).
    const wheelBase = spec.wheelBase[0] - spec.wheelBase[1];
    const v2s = Math.max(absSpeed * absSpeed, 1);
    const gripLimit = Math.atan((wheelBase * 1.15 * 9.81) / v2s) + PEAK_SLIP_ANGLE * 0.85;
    const steerLimit = this.assists.steering
      ? clamp(gripLimit, spec.minSteerAtSpeed * 0.6, spec.maxSteer)
      : clamp(gripLimit * 1.6, spec.minSteerAtSpeed, spec.maxSteer);
    this.steerLimit = steerLimit;
    let steerTarget = -input.steer * steerLimit; // +steer input = right = negative yaw about +Y
    if (this.assists.counterSteer && absSpeed > 4 && fwdSpeed > 0) {
      // Point the front wheels along the direction of travel when the rear steps out.
      const beta = this.slipAngle;
      const excess = Math.sign(beta) * Math.max(0, Math.abs(beta) - 4 * DEG);
      steerTarget -= excess * 0.75;
    }
    steerTarget = clamp(steerTarget, -spec.maxSteer, spec.maxSteer);
    this.steerAngle = damp(this.steerAngle, steerTarget, 18, dt);

    // --- boost
    const wantsBoost = !this.hold && input.boost && this.boostMeter > 0.01 && throttle > 0.2;
    this.boostActive = wantsBoost;
    if (wantsBoost) this.boostMeter = Math.max(0, this.boostMeter - dt * 0.22);

    // --- drift scoring → boost
    const driftAngle = Math.abs(this.slipAngle) / DEG;
    if (driftAngle > 10 && absSpeed > 14 && this.wheels.some((w) => w.contact)) {
      const gain = (clamp(driftAngle, 10, 55) / 30) * (absSpeed / 40) * dt * 0.35;
      this.boostMeter = Math.min(1, this.boostMeter + gain);
      this.driftScore += gain * 1000;
    }

    // --- drivetrain
    const eng = spec.engine;
    if (this.shiftTimer > 0) this.shiftTimer -= dt;
    else if (this.gear >= 0) {
      const g = autoShift(eng, this.gear, fwdSpeed, throttle);
      if (g !== this.gear) {
        const up = g > this.gear;
        this.gear = g;
        this.shiftTimer = eng.shiftTime;
        this.onShift?.(g, up);
      }
    }
    const wheelRpm = rpmFromSpeed(eng, fwdSpeed, this.gear);
    // Clutch slip at launch: engine can rev above wheel speed in 1st/reverse.
    const launchRpm = this.gear <= 0 ? eng.idleRpm + throttle * 3200 * (1 - smoothstep(4, 12, absSpeed)) : 0;
    const targetRpm = Math.max(eng.idleRpm, wheelRpm, launchRpm) + this.spinFlare;
    this.rpm = damp(this.rpm, clamp(targetRpm, eng.idleRpm, eng.limiterRpm + 150), 14, dt);
    const shifting = this.shiftTimer > 0;
    let drive = shifting ? 0 : driveForce(eng, Math.min(this.rpm, wheelRpm > eng.idleRpm ? wheelRpm : this.rpm), throttle, this.gear);
    if (this.boostActive) drive *= 1.35;
    if (this.hold) drive = 0;
    if (this.gear < 0) drive = -drive * (fwdSpeed < -9 ? 0 : 1);
    const engineBrake = throttle < 0.05 && this.gear >= 0 ? engineBrakeForce(eng, this.rpm, this.gear) : 0;
    this.throttle = throttle;
    this.brake = brake;

    // --- suspension + tyres
    const cornerMass = spec.mass / 4;
    let contacts = 0;
    let rearSaturation = 0;
    const comp: number[] = [0, 0, 0, 0];
    // pass 1: ray casts
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      rotate(rot, w.local, this.hp);
      this.hp.x += pos.x; this.hp.y += pos.y; this.hp.z += pos.z;
      this.dir.x = -this.up.x; this.dir.y = -this.up.y; this.dir.z = -this.up.z;
      const maxLen = spec.restLength + spec.wheelRadius;
      const ray = new RAP.Ray(this.hp, this.dir);
      const hit = this.phys.world.castRayAndGetNormal(ray, maxLen, true, undefined, QUERY_GROUND, this.collider, body);
      w.prevCompression = w.compression;
      if (hit && hit.timeOfImpact <= maxLen) {
        w.contact = true;
        contacts++;
        const susLen = hit.timeOfImpact - spec.wheelRadius;
        w.compression = clamp(spec.restLength - susLen, 0, spec.restLength);
        w.contactPoint.x = this.hp.x + this.dir.x * hit.timeOfImpact;
        w.contactPoint.y = this.hp.y + this.dir.y * hit.timeOfImpact;
        w.contactPoint.z = this.hp.z + this.dir.z * hit.timeOfImpact;
        w.surface = this.phys.surfaceOf(hit.collider);
      } else {
        w.contact = false;
        w.compression = 0;
      }
      comp[i] = w.compression;
    }
    this.airborne = contacts === 0 ? this.airborne + dt : 0;

    // pass 2: forces
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      const axle = w.front ? 0 : 1;
      const k = cornerMass * (2 * Math.PI * spec.frequency[axle]!) ** 2;
      const c = 2 * spec.dampingRatio * Math.sqrt(k * cornerMass);
      w.steer = w.front ? this.steerAngle : 0;

      // visual spin follows road speed, with flare when saturated
      if (!w.contact) {
        w.load = 0; w.saturation = 0; w.slideAmount = 0;
        w.spinRate = damp(w.spinRate, w.front ? w.spinRate : (throttle * 60), 1.5, dt);
        w.spin += w.spinRate * dt;
        continue;
      }
      const otherIdx = i ^ 1;
      const arb = spec.antiRoll[axle]! * k * (comp[i]! - comp[otherIdx]!);
      const compVel = (w.compression - w.prevCompression) / dt;
      let fz = k * w.compression + c * compVel + arb;
      fz = clamp(fz, 0, spec.mass * 9.81 * 2.5);
      w.load = fz;

      rotate(rot, w.local, this.hp);
      this.hp.x += pos.x; this.hp.y += pos.y; this.hp.z += pos.z;
      body.addForceAtPoint({ x: this.up.x * fz, y: this.up.y * fz, z: this.up.z * fz }, this.hp, true);

      // wheel frame (steered), projected on the body plane
      const cs = Math.cos(w.steer), sn = Math.sin(w.steer);
      this.wFwd.x = this.fwd.x * cs - this.right.x * sn;
      this.wFwd.y = this.fwd.y * cs - this.right.y * sn;
      this.wFwd.z = this.fwd.z * cs - this.right.z * sn;
      cross(this.wFwd, this.up, this.wRight); // right = fwd × up
      norm(this.wRight);

      // velocity at contact point
      const p = w.contactPoint;
      const rx = p.x - this.com.x, ry = p.y - this.com.y, rz = p.z - this.com.z;
      this.vel.x = linvel.x + angvel.y * rz - angvel.z * ry;
      this.vel.y = linvel.y + angvel.z * rx - angvel.x * rz;
      this.vel.z = linvel.z + angvel.x * ry - angvel.y * rx;
      const vLong = dot(this.vel, this.wFwd);
      const vLat = dot(this.vel, this.wRight);

      const mu = w.surface.mu * this.gripScale * (w.front ? 1 : spec.rearGripBias);
      const peak = mu * fz;

      // longitudinal demand
      let fx = 0;
      if (!w.front) fx += drive / 2;
      const brakeSplit = w.front ? 0.62 : 0.38;
      const brakeF = brake * spec.brakeForce * brakeSplit + (w.front ? 0 : engineBrake / 2);
      if (brakeF > 0) {
        // Never let braking reverse the wheel: clamp to the force that would stop it this step.
        const stop = Math.abs(vLong) * cornerMass / dt;
        fx -= Math.sign(vLong) * Math.min(brakeF, stop);
      }
      if (!w.front && input.handbrake) {
        fx -= Math.sign(vLong) * Math.min(spec.handbrakeForce, Math.abs(vLong) * cornerMass / dt);
      }
      // rolling resistance
      fx -= Math.sign(vLong) * Math.min(w.surface.rolling * fz, Math.abs(vLong) * cornerMass / dt);

      let fy = lateralForce(vLong, vLat, peak, cornerMass, dt);
      if (!w.front && input.handbrake) fy *= 0.5;

      // traction control: leave the lateral force the tyre needs inside the friction circle
      if (!w.front && this.assists.traction && drive > 0 && !input.handbrake && fx > 0) {
        const avail = Math.max(peak * 0.3, Math.sqrt(Math.max(0, (peak * 0.96) ** 2 - fy * fy)));
        if (fx > avail) fx = avail;
      }

      const res = combine(fx, fy, peak);
      w.saturation = res.saturation;
      w.slipAngle = Math.atan2(vLat, Math.max(Math.abs(vLong), 0.5));
      w.slideAmount = clamp(Math.max(res.saturation - 0.92, 0) * 4 + Math.max(Math.abs(w.slipAngle) - 0.14, 0) * 2.5, 0, 1) * smoothstep(3, 8, Math.abs(vLong) + Math.abs(vLat));
      if (!w.front) rearSaturation = Math.max(rearSaturation, res.saturation);

      body.addForceAtPoint(
        {
          x: this.wFwd.x * res.fx + this.wRight.x * res.fy,
          y: this.wFwd.y * res.fx + this.wRight.y * res.fy,
          z: this.wFwd.z * res.fx + this.wRight.z * res.fy,
        },
        p,
        true,
      );

      const locked = (!w.front && input.handbrake) || (brake > 0.95 && res.saturation > 1.2);
      const spinning = !w.front && res.saturation > 1.05 && drive > 0;
      w.spinRate = locked ? 0 : vLong / spec.wheelRadius + (spinning ? 18 * (res.saturation - 1) : 0);
      w.spin += w.spinRate * dt;
    }

    // wheelspin rev flare for audio
    this.spinFlare = damp(this.spinFlare, drive > 0 && rearSaturation > 1.05 ? Math.min(1600, (rearSaturation - 1) * 3000) : 0, 6, dt);

    // --- aero
    const v2 = linvel.x * linvel.x + linvel.y * linvel.y + linvel.z * linvel.z;
    const vlen = Math.sqrt(v2);
    if (vlen > 0.1) {
      const drag = 0.5 * 1.225 * spec.cdA * v2;
      body.addForce({ x: (-linvel.x / vlen) * drag, y: (-linvel.y / vlen) * drag, z: (-linvel.z / vlen) * drag }, true);
    }
    if (contacts > 0) {
      const down = 0.5 * 1.225 * spec.clA * fwdSpeed * fwdSpeed;
      body.addForce({ x: -this.up.x * down, y: -this.up.y * down, z: -this.up.z * down }, true);
    }

    // --- stability control: damp yaw rate beyond what the steering asks for
    if (this.assists.stability && absSpeed > 12 && contacts >= 3) {
      const L = spec.wheelBase[0] - spec.wheelBase[1];
      const target = (fwdSpeed / L) * Math.tan(this.steerAngle);
      const err = this.yawRate - target;
      const allow = input.handbrake ? 0.9 : 0.35;
      if (Math.abs(err) > allow) {
        const tq = -(err - Math.sign(err) * allow) * 9000;
        body.addTorque({ x: this.up.x * tq, y: this.up.y * tq, z: this.up.z * tq }, true);
      }
    }

    // --- air control: gentle self-righting so jumps/crashes recover
    if (contacts < 2) {
      cross(this.up, { x: 0, y: 1, z: 0 }, this.tmp);
      const s = 900;
      body.addTorque({ x: this.tmp.x * s, y: this.tmp.y * s, z: this.tmp.z * s }, true);
    }
  }

  /** Is the car upside down / stuck? */
  isFlipped(): boolean {
    return this.up.y < 0.2;
  }
}
