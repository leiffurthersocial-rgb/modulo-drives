import { loadRapier, PhysicsWorld } from '../../src/physics/world.ts';
import { Vehicle, GT_SPEC } from '../../src/physics/vehicle.ts';
import { TRACKS } from '../../src/track/defs.ts';
import { buildTrack, layoutForLap, nearestIndex } from '../../src/track/layout.ts';
import { computeRaceLine } from '../../src/track/raceline.ts';
import { AiDriver } from '../../src/game/ai.ts';
await loadRapier();
const id = (process.argv[2] ?? 'costa') as 'costa' | 'neon';
const lapN = Number(process.argv[3] ?? 1);
const pace = Number(process.argv[4] ?? 1);
const track = buildTrack(TRACKS[id]);
const layout = layoutForLap(track, lapN);
const path = layout.path;
const t0 = performance.now();
const line = computeRaceLine(path, track.halfWidth);
console.log(`${id} layout ${layout.key}: len ${path.length.toFixed(0)} m, line ${line.length.toFixed(0)} m, profile lap ${line.lapTime.toFixed(1)} s, min v ${(Math.min(...line.speed) * 3.6).toFixed(0)} km/h (${(performance.now() - t0).toFixed(0)} ms)`);
const w = new PhysicsWorld();
// road ribbon collider, wide (hw + 8) so we can see deviation
const pts = path.points, n = pts.length, hw = track.halfWidth + 8;
const verts = new Float32Array(n * 2 * 3), idx: number[] = [];
pts.forEach((p, i) => { verts.set([p.x + p.nx * hw, p.y - 0.0, p.z + p.nz * hw, p.x - p.nx * hw, p.y, p.z - p.nz * hw], i * 6); const j = (i + 1) % n; idx.push(i * 2, j * 2, i * 2 + 1, i * 2 + 1, j * 2, j * 2 + 1); });
w.addTrimesh(verts, new Uint32Array(idx), 'road');
const p0 = pts[3]!;
const v = new Vehicle(w, GT_SPEC, { x: p0.x, y: p0.y + 0.6, z: p0.z }, Math.atan2(p0.tx, p0.tz));
const ai = new AiDriver(line, { pace, braking: 1.0, aggression: 0, wobble: 0 }, 1, track.halfWidth);
const out = { steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false };
const DT = 1 / 120;
let hint = 3, maxDev = 0, offCount = 0, t = 0, lastI = 3, laps = 0, lapStart = 0;
const lapTimes: number[] = [];
let maxSlip = 0;
for (; t < 400 && laps < 2; t += DT) {
  ai.drive(v, DT, [], out, true);
  v.fixedUpdate(DT, out);
  w.step(DT);
  const q = v.body.translation();
  hint = nearestIndex(path, q.x, q.z, hint, 30);
  const pp = pts[hint]!;
  const dev = Math.abs((q.x - pp.x) * pp.nx + (q.z - pp.z) * pp.nz);
  maxDev = Math.max(maxDev, dev);
  if (dev > track.halfWidth + 0.5) offCount++;
  maxSlip = Math.max(maxSlip, Math.abs(v.slipAngle));
  if (lastI > n - 20 && hint < 20) { laps++; lapTimes.push(t - lapStart); lapStart = t; }
  lastI = hint;
  if (q.y < -50) { console.log('fell'); break; }
}
console.log(`laps ${lapTimes.map((x) => x.toFixed(1)).join(', ')}; max dev ${maxDev.toFixed(1)} (hw ${track.halfWidth}), off-road steps ${offCount}, max slip ${(maxSlip * 57.3).toFixed(0)}°`);
