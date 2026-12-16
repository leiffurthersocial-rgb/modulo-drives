import { loadRapier, PhysicsWorld } from '../../src/physics/world.ts';
import { GT_SPEC, Vehicle } from '../../src/physics/vehicle.ts';
await loadRapier();
const DT = 1 / 120;
const I = (p: object) => ({ steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false, ...p });
for (const thr of [0, 0.3]) for (const cs of [true, false]) {
  const w = new PhysicsWorld();
  const S = 4000;
  w.addTrimesh(new Float32Array([-S, 0, -S, S, 0, -S, S, 0, S, -S, 0, S]), new Uint32Array([0, 2, 1, 0, 3, 2]), 'road');
  const v = new Vehicle(w, GT_SPEC, { x: 0, y: 0.6, z: 0 }, 0);
  v.assists.counterSteer = cs;
  while (v.speedKmh < 100) { v.fixedUpdate(DT, I({ throttle: 1 })); w.step(DT); }
  for (let t = 0; t < 3; t += DT) {
    v.fixedUpdate(DT, I({ steer: 0.5, throttle: thr })); w.step(DT);
    if (Math.round(t * 120) % 60 === 0) console.log(`thr ${thr} cs ${cs} t=${t.toFixed(1)} spd ${v.speedKmh.toFixed(0)} slip ${(v.slipAngle * 57.3).toFixed(1)} steer ${(v.steerAngle * 57.3).toFixed(1)} sat ${v.wheels.map((x) => x.saturation.toFixed(2)).join(',')} load ${v.wheels.map((x) => (x.load / 1000).toFixed(1)).join(',')} wslip ${v.wheels.map((x) => (x.slipAngle * 57.3).toFixed(0)).join(',')}`);
  }
}
