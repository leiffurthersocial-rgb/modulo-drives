import { loadRapier, PhysicsWorld } from '../../src/physics/world.ts';
import { GT_SPEC, Vehicle } from '../../src/physics/vehicle.ts';
await loadRapier();
const DT = 1 / 120;
const I = (p: object) => ({ steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false, ...p });
function mk() {
  const w = new PhysicsWorld();
  const S = 4000;
  w.addTrimesh(new Float32Array([-S, 0, -S, S, 0, -S, S, 0, S, -S, 0, S]), new Uint32Array([0, 2, 1, 0, 3, 2]), 'road');
  const v = new Vehicle(w, GT_SPEC, { x: 0, y: 0.6, z: 0 }, 0);
  for (let i = 0; i < 60; i++) { v.fixedUpdate(DT, I({})); w.step(DT); }
  return { w, v };
}
{
  const { w, v } = mk(); let t100 = 0, t200 = 0;
  for (let t = 0; t < 40; t += DT) { v.fixedUpdate(DT, I({ throttle: 1 })); w.step(DT); if (!t100 && v.speedKmh > 100) t100 = t; if (!t200 && v.speedKmh > 200) t200 = t; }
  console.log(`0-100 ${t100.toFixed(2)}s 0-200 ${t200.toFixed(2)}s top ${v.speedKmh.toFixed(0)} gear ${v.gear}`);
}
for (const kmh of [60, 100, 150]) for (const st of [0.3, 0.5, 0.8, 1]) {
  const { w, v } = mk();
  while (v.speedKmh < kmh) { v.fixedUpdate(DT, I({ throttle: 1 })); w.step(DT); }
  let lat = 0, n = 0, slip = 0;
  for (let t = 0; t < 5; t += DT) {
    const thr = v.speedKmh < kmh ? 0.7 : 0.15;
    v.fixedUpdate(DT, I({ steer: st, throttle: thr })); w.step(DT);
    if (t > 2.5) { lat += Math.abs(v.yawRate * v.speed) / 9.81; n++; slip = Math.max(slip, Math.abs(v.slipAngle)); }
  }
  console.log(`${kmh}km/h steer ${st}: ${(lat / n).toFixed(2)} g, speed ${v.speedKmh.toFixed(0)}, slip ${(slip * 57.3).toFixed(1)}°, steerAngle ${(v.steerAngle * 57.3).toFixed(1)}°`);
}
{
  const { w, v } = mk();
  while (v.speedKmh < 110) { v.fixedUpdate(DT, I({ throttle: 1 })); w.step(DT); }
  for (let t = 0; t < 2; t += DT) { v.fixedUpdate(DT, I({ steer: 0.7, throttle: 0.5, handbrake: t < 0.5 })); w.step(DT); if (Math.round(t * 120) % 24 === 0) console.log(`hb t=${t.toFixed(2)} slip ${(v.slipAngle * 57.3).toFixed(1)} yaw ${v.yawRate.toFixed(2)} spd ${v.speedKmh.toFixed(0)}`); }
}
