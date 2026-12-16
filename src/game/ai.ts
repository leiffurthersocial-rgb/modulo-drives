/**
 * AI driver (RESEARCH §3): follows the layout's racing line with pure-pursuit
 * steering, a braking-distance look-ahead on the speed profile, simple
 * overtaking/avoidance by shifting the line laterally, and mild, bounded
 * rubber-banding through the tyre grip scale (never above the player's physics).
 */
import { clamp, damp, rng } from '../core/math.ts';
import type { ActionState } from '../input/input.ts';
import type { Vehicle } from '../physics/vehicle.ts';
import { nearestOnLine, type RaceLine } from '../track/raceline.ts';

export interface AiSkill {
  pace: number; // fraction of the profile speed (0.85..1)
  braking: number; // braking-distance safety factor (>1 = earlier)
  aggression: number; // 0..1 overtaking willingness
  wobble: number; // line-noise amplitude (m)
}

export const DIFFICULTY: Record<'easy' | 'normal' | 'hard', AiSkill[]> = {
  easy: [0.84, 0.86, 0.87, 0.88, 0.9].map((pace) => ({ pace, braking: 1.25, aggression: 0.2, wobble: 0.8 })),
  normal: [0.9, 0.92, 0.935, 0.945, 0.96].map((pace) => ({ pace, braking: 1.12, aggression: 0.5, wobble: 0.5 })),
  hard: [0.95, 0.96, 0.97, 0.98, 0.99].map((pace) => ({ pace, braking: 1.04, aggression: 0.8, wobble: 0.25 })),
};

export interface Opponent { x: number; z: number; vx: number; vz: number; speed: number }

export class AiDriver {
  private idx = -1;
  private lateral = 0; // avoidance offset (m, + = left)
  private targetLateral = 0;
  private stuck = 0;
  private rand: () => number;
  private phase: number;
  /** Rubber-band input set by the race: + = behind player (catch up), − = ahead. */
  catchUp = 0;
  wantsReset = false;

  constructor(public line: RaceLine, readonly skill: AiSkill, seed: number, private halfWidth: number) {
    this.rand = rng(seed);
    this.phase = this.rand() * 100;
  }

  setLine(line: RaceLine): void {
    this.line = line;
    this.idx = -1;
  }

  drive(v: Vehicle, dt: number, others: Opponent[], out: ActionState, racing: boolean): void {
    const L = this.line;
    const p = v.body.translation();
    this.idx = nearestOnLine(L, p.x, p.z, this.idx, 40);
    const speed = v.speed;
    const abs = Math.abs(speed);

    // --- avoidance: look for a car ahead in our corridor
    const r = v.body.rotation();
    const fx = 2 * (r.x * r.z + r.w * r.y), fz = 1 - 2 * (r.x * r.x + r.y * r.y); // body forward (xz)
    const lx = fz, lz = -fx; // body left
    this.targetLateral = 0;
    let blockSpeed = Infinity;
    for (const o of others) {
      const dx = o.x - p.x, dz = o.z - p.z;
      const ahead = dx * fx + dz * fz;
      const side = dx * lx + dz * lz;
      if (ahead > 0 && ahead < 14 + abs * 0.4 && Math.abs(side) < 2.6) {
        const closing = abs - o.speed;
        if (closing > -1) {
          // move to whichever side has more room on the racing line's corridor
          const off = L.offset[this.idx]!;
          const roomLeft = this.halfWidth - 1.4 - off, roomRight = this.halfWidth - 1.4 + off;
          const dir = side > 0.3 ? -1 : side < -0.3 ? 1 : roomLeft > roomRight ? 1 : -1;
          this.targetLateral = dir * (2.6 + this.skill.aggression * 0.8);
          if (ahead < 7 && this.skill.aggression < 0.6) blockSpeed = Math.min(blockSpeed, o.speed * 0.98);
        }
      }
    }
    // keep the total offset on the road
    const baseOff = L.offset[this.idx]!;
    const maxOff = this.halfWidth - 1.3;
    this.targetLateral = clamp(this.targetLateral, -maxOff - baseOff, maxOff - baseOff);
    this.lateral = damp(this.lateral, this.targetLateral, 1.6, dt);
    const wob = Math.sin(this.phase + v.body.translation().x * 0.01 + this.idx * 0.013) * this.skill.wobble;

    // --- pure pursuit
    const look = 5 + abs * 0.42;
    let j = this.idx, acc = 0;
    while (acc < look) {
      const k = (j + 1) % L.n;
      acc += Math.hypot(L.x[k]! - L.x[j]!, L.z[k]! - L.z[j]!);
      j = k;
    }
    // lateral shift applied along the line's normal at the target point
    const k2 = (j + 1) % L.n;
    let tx = L.x[k2]! - L.x[j]!, tz = L.z[k2]! - L.z[j]!;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const shift = this.lateral + wob;
    const gx = L.x[j]! + tz * shift, gz = L.z[j]! - tx * shift;
    const dx = gx - p.x, dz = gz - p.z;
    const fwdD = dx * fx + dz * fz;
    const leftD = dx * lx + dz * lz;
    const alpha = Math.atan2(leftD, Math.max(fwdD, 0.1));
    const wheelBase = v.spec.wheelBase[0] - v.spec.wheelBase[1];
    const delta = Math.atan((2 * wheelBase * Math.sin(alpha)) / Math.max(Math.hypot(dx, dz), 1));
    // +delta = turn left; vehicle input +steer = right.
    const steer = clamp(-delta / Math.max(v.steerLimit, 0.05), -1, 1) * 1.15;

    // --- speed: minimum of allowable speeds within braking distance ahead
    const brakeDecel = 8.0 / this.skill.braking;
    let target = L.speed[this.idx]! * this.skill.pace;
    let dist = 0;
    j = this.idx;
    const horizon = (abs * abs) / (2 * brakeDecel) + 15;
    while (dist < horizon) {
      const k = (j + 1) % L.n;
      dist += Math.hypot(L.x[k]! - L.x[j]!, L.z[k]! - L.z[j]!);
      j = k;
      const vt = L.speed[j]! * this.skill.pace;
      const allowed = Math.sqrt(vt * vt + 2 * brakeDecel * dist);
      if (allowed < target) target = allowed;
    }
    target = Math.min(target, blockSpeed);
    const err = target - speed;

    out.steer = clamp(steer, -1, 1);
    out.handbrake = false;
    out.boost = racing && v.boostMeter > 0.5 && err > 6 && Math.abs(steer) < 0.25 && this.skill.aggression > 0.4;
    if (!racing) {
      // rev on the grid
      out.throttle = Math.sin(this.phase + performance.now() * 0.004) > 0.3 ? 0.6 : 0;
      out.brake = 0; out.steer = 0;
      return;
    }
    if (err > 0) {
      out.throttle = clamp(err * 0.35 + 0.35, 0, 1) * (Math.abs(v.slipAngle) > 0.2 ? 0.5 : 1);
      out.brake = 0;
    } else {
      out.throttle = err > -1.5 ? 0.15 : 0;
      out.brake = clamp(-err * 0.22, 0, 1);
    }

    // rubber band: ±4 % grip at most
    v.gripScale = 1 + clamp(this.catchUp, -1, 1) * 0.04;

    // stuck detection → ask the race to reset us
    if (abs < 1.5 && racing) this.stuck += dt;
    else this.stuck = Math.max(0, this.stuck - dt * 2);
    if (this.stuck > 2.5) {
      this.stuck = 0;
      this.wantsReset = true;
    }
  }
}
