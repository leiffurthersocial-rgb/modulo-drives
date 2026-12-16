import { describe, expect, it } from 'vitest';
import { combine, lateralForce, magicFormula, PEAK_SLIP_ANGLE } from '../src/physics/tyre.ts';
import { autoShift, driveForce, GT_ENGINE, rpmFromSpeed, torqueAt } from '../src/physics/drivetrain.ts';

describe('tyre model', () => {
  it('magic formula is odd, bounded and peaks near 10°', () => {
    expect(magicFormula(0.1)).toBeCloseTo(-magicFormula(-0.1));
    for (let a = -1.5; a < 1.5; a += 0.01) expect(Math.abs(magicFormula(a))).toBeLessThanOrEqual(1);
    expect(PEAK_SLIP_ANGLE * 180 / Math.PI).toBeGreaterThan(6);
    expect(PEAK_SLIP_ANGLE * 180 / Math.PI).toBeLessThan(14);
  });
  it('lateral force opposes lateral velocity and never exceeds the peak', () => {
    const f = lateralForce(30, 3, 5000, 325, 1 / 120);
    expect(f).toBeLessThan(0);
    expect(Math.abs(f)).toBeLessThanOrEqual(5000);
    expect(lateralForce(30, -3, 5000, 325, 1 / 120)).toBeGreaterThan(0);
  });
  it('friction circle gives longitudinal priority', () => {
    const r = combine(4000, 4000, 5000);
    expect(r.fx).toBe(4000);
    expect(Math.hypot(r.fx, r.fy)).toBeLessThanOrEqual(5000 + 1e-6);
    expect(r.saturation).toBeGreaterThan(1);
  });
});

describe('drivetrain', () => {
  it('torque curve interpolates and peaks mid-range', () => {
    expect(torqueAt(GT_ENGINE, 5200)).toBe(470);
    expect(torqueAt(GT_ENGINE, 4850)).toBeGreaterThan(455);
    expect(torqueAt(GT_ENGINE, 100)).toBe(220);
  });
  it('rpm scales with speed and gear', () => {
    expect(rpmFromSpeed(GT_ENGINE, 20, 0)).toBeGreaterThan(rpmFromSpeed(GT_ENGINE, 20, 3));
    expect(rpmFromSpeed(GT_ENGINE, 0, 0)).toBe(0);
  });
  it('cuts drive at the limiter', () => {
    expect(driveForce(GT_ENGINE, GT_ENGINE.limiterRpm + 1, 1, 0)).toBe(0);
    expect(driveForce(GT_ENGINE, 5000, 1, 0)).toBeGreaterThan(driveForce(GT_ENGINE, 5000, 1, 3));
  });
  it('auto gearbox shifts up near redline and down when slow', () => {
    const v1 = (GT_ENGINE.redlineRpm / 60) * 2 * Math.PI * GT_ENGINE.wheelRadius / (GT_ENGINE.gears[0]! * GT_ENGINE.finalDrive);
    expect(autoShift(GT_ENGINE, 0, v1, 1)).toBe(1);
    expect(autoShift(GT_ENGINE, 4, 8, 1)).toBe(3);
    expect(autoShift(GT_ENGINE, -1, 5, 1)).toBe(-1);
  });
});
