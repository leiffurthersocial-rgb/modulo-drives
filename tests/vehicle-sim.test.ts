import { beforeAll, describe, expect, it } from 'vitest';
import { loadRapier, PhysicsWorld } from '../src/physics/world.ts';
import { GT_SPEC, Vehicle } from '../src/physics/vehicle.ts';
import type { ActionState } from '../src/input/input.ts';

function flatWorld(): PhysicsWorld {
  const w = new PhysicsWorld();
  const S = 4000;
  w.addTrimesh(new Float32Array([-S, 0, -S, S, 0, -S, S, 0, S, -S, 0, S]), new Uint32Array([0, 2, 1, 0, 3, 2]), 'road');
  return w;
}
const inp = (p: Partial<ActionState>): ActionState => ({ steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false, ...p });
const DT = 1 / 120;

describe('vehicle simulation', () => {
  beforeAll(async () => { await loadRapier(); });

  it('settles on its suspension at rest', () => {
    const w = flatWorld();
    const v = new Vehicle(w, GT_SPEC, { x: 0, y: 1, z: 0 }, 0);
    for (let i = 0; i < 240; i++) { v.fixedUpdate(DT, inp({})); w.step(DT); }
    const y = v.body.translation().y;
    expect(y).toBeGreaterThan(0.3);
    expect(y).toBeLessThan(0.7);
    expect(Math.abs(v.body.linvel().y)).toBeLessThan(0.05);
    expect(v.wheels.every((wh) => wh.contact)).toBe(true);
  });

  it('accelerates 0-100 km/h in a GT-like time and reaches a sane top speed', () => {
    const w = flatWorld();
    const v = new Vehicle(w, GT_SPEC, { x: 0, y: 0.6, z: 0 }, 0);
    for (let i = 0; i < 60; i++) { v.fixedUpdate(DT, inp({})); w.step(DT); }
    let t100 = -1, t = 0;
    for (; t < 40; t += DT) {
      v.fixedUpdate(DT, inp({ throttle: 1 }));
      w.step(DT);
      if (t100 < 0 && v.speedKmh >= 100) t100 = t;
    }
    console.log(`0-100: ${t100.toFixed(2)} s, top after 40 s: ${v.speedKmh.toFixed(0)} km/h, gear ${v.gear}`);
    expect(t100).toBeGreaterThan(3.2);
    expect(t100).toBeLessThan(6.5);
    expect(v.speedKmh).toBeGreaterThan(220);
    expect(v.speedKmh).toBeLessThan(320);
    expect(Math.abs(v.body.translation().x)).toBeLessThan(5); // tracks straight
  });

  it('brakes from 100 km/h in a plausible distance', () => {
    const w = flatWorld();
    const v = new Vehicle(w, GT_SPEC, { x: 0, y: 0.6, z: 0 }, 0);
    for (let i = 0; i < 60; i++) { v.fixedUpdate(DT, inp({})); w.step(DT); }
    while (v.speedKmh < 100) { v.fixedUpdate(DT, inp({ throttle: 1 })); w.step(DT); }
    const z0 = v.body.translation().z;
    let t = 0;
    while (v.speed > 0.5 && t < 10) { v.fixedUpdate(DT, inp({ brake: 1 })); w.step(DT); t += DT; }
    const d = v.body.translation().z - z0;
    console.log(`100-0: ${d.toFixed(1)} m`);
    expect(d).toBeGreaterThan(28);
    expect(d).toBeLessThan(48);
  });

  it('turns right on positive steer and holds roughly 1 g on a skidpad', () => {
    const w = flatWorld();
    const v = new Vehicle(w, GT_SPEC, { x: 0, y: 0.6, z: 0 }, 0);
    for (let i = 0; i < 60; i++) { v.fixedUpdate(DT, inp({})); w.step(DT); }
    while (v.speedKmh < 80) { v.fixedUpdate(DT, inp({ throttle: 1 })); w.step(DT); }
    let maxLat = 0;
    for (let t = 0; t < 6; t += DT) {
      const thr = v.speedKmh < 80 ? 0.6 : 0.2;
      v.fixedUpdate(DT, inp({ steer: 1, throttle: thr }));
      w.step(DT);
      if (t > 3) maxLat = Math.max(maxLat, Math.abs(v.yawRate * v.speed) / 9.81);
    }
    const p = v.body.translation();
    console.log(`skidpad: lateral ${maxLat.toFixed(2)} g, pos x=${p.x.toFixed(1)}, up.y ok=${!v.isFlipped()}`);
    expect(v.isFlipped()).toBe(false);
    expect(maxLat).toBeGreaterThan(0.75);
    expect(maxLat).toBeLessThan(1.4);
  });

  it('handbrake at speed induces a recoverable slide', () => {
    const w = flatWorld();
    const v = new Vehicle(w, GT_SPEC, { x: 0, y: 0.6, z: 0 }, 0);
    for (let i = 0; i < 60; i++) { v.fixedUpdate(DT, inp({})); w.step(DT); }
    while (v.speedKmh < 110) { v.fixedUpdate(DT, inp({ throttle: 1 })); w.step(DT); }
    let maxSlip = 0;
    for (let t = 0; t < 1.2; t += DT) { v.fixedUpdate(DT, inp({ steer: 0.7, throttle: 0.5, handbrake: t < 0.5 })); w.step(DT); maxSlip = Math.max(maxSlip, Math.abs(v.slipAngle)); }
    for (let t = 0; t < 4; t += DT) { v.fixedUpdate(DT, inp({ throttle: 0.4 })); w.step(DT); }
    console.log(`handbrake slip ${(maxSlip * 57.3).toFixed(1)} deg, after recovery ${(v.slipAngle * 57.3).toFixed(1)} deg, speed ${v.speedKmh.toFixed(0)}`);
    expect(maxSlip * 57.3).toBeGreaterThan(8);
    expect(Math.abs(v.slipAngle * 57.3)).toBeLessThan(5);
    expect(v.isFlipped()).toBe(false);
  });
});
