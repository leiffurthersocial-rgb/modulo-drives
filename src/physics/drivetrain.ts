/** Engine + gearbox model (pure, unit-tested). */
import { clamp, lerp } from '../core/math.ts';

export interface EngineSpec {
  torqueCurve: [rpm: number, nm: number][];
  idleRpm: number;
  redlineRpm: number;
  limiterRpm: number;
  gears: number[];
  reverseRatio: number;
  finalDrive: number;
  efficiency: number;
  wheelRadius: number;
  shiftTime: number;
  engineBrakeNm: number;
}

export const GT_ENGINE: EngineSpec = {
  torqueCurve: [
    [800, 220], [1500, 290], [2500, 360], [3500, 420], [4500, 455], [5200, 470],
    [6000, 460], [6800, 430], [7400, 390], [7800, 330],
  ],
  idleRpm: 900,
  redlineRpm: 7400,
  limiterRpm: 7600,
  gears: [3.3, 2.25, 1.68, 1.33, 1.08, 0.9],
  reverseRatio: 3.2,
  finalDrive: 3.7,
  efficiency: 0.88,
  wheelRadius: 0.34,
  shiftTime: 0.16,
  engineBrakeNm: 70,
};

export function torqueAt(spec: EngineSpec, rpm: number): number {
  const c = spec.torqueCurve;
  if (rpm <= c[0]![0]) return c[0]![1];
  for (let i = 1; i < c.length; i++) {
    const [r1, t1] = c[i]!;
    const [r0, t0] = c[i - 1]!;
    if (rpm <= r1) return lerp(t0, t1, (rpm - r0) / (r1 - r0));
  }
  return c[c.length - 1]![1];
}

export const RAD_TO_RPM = 60 / (2 * Math.PI);

/** Wheel-speed rpm for a road speed in a gear (gear index 0-based; -1 = reverse). */
export function rpmFromSpeed(spec: EngineSpec, speed: number, gear: number): number {
  const ratio = gear < 0 ? spec.reverseRatio : spec.gears[gear]!;
  return (Math.abs(speed) / spec.wheelRadius) * ratio * spec.finalDrive * RAD_TO_RPM;
}

/** Total tractive force at the contact patch (N). */
export function driveForce(spec: EngineSpec, rpm: number, throttle: number, gear: number): number {
  const ratio = gear < 0 ? spec.reverseRatio : spec.gears[gear]!;
  if (rpm >= spec.limiterRpm) return 0;
  return (torqueAt(spec, rpm) * throttle * ratio * spec.finalDrive * spec.efficiency) / spec.wheelRadius;
}

export function engineBrakeForce(spec: EngineSpec, rpm: number, gear: number): number {
  const ratio = gear < 0 ? spec.reverseRatio : spec.gears[gear]!;
  const k = clamp((rpm - spec.idleRpm) / (spec.redlineRpm - spec.idleRpm), 0, 1);
  return (spec.engineBrakeNm * k * ratio * spec.finalDrive) / spec.wheelRadius;
}

/** Automatic gearbox decision. Returns the new gear (0-based) or the same gear. */
export function autoShift(spec: EngineSpec, gear: number, speed: number, throttle: number): number {
  if (gear < 0) return gear;
  const rpm = rpmFromSpeed(spec, speed, gear);
  if (gear < spec.gears.length - 1 && rpm > spec.redlineRpm * 0.97) return gear + 1;
  if (gear > 0) {
    const lower = rpmFromSpeed(spec, speed, gear - 1);
    const downAt = throttle > 0.6 ? spec.redlineRpm * 0.72 : spec.redlineRpm * 0.55;
    if (lower < downAt && rpm < 3600) return gear - 1;
  }
  return gear;
}
