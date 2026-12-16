/**
 * Race session logic (no rendering): grid, countdown, lap/checkpoint timing,
 * modulo-gate layout switching, positions, wrong-way / off-track / flip
 * recovery, slipstream, rubber-banding, impacts and time-trial ghosts.
 */
import * as THREE from 'three/webgpu';
import { Emitter, type GameEvents } from '../core/events.ts';
import { clamp } from '../core/math.ts';
import { load, save } from '../core/save.ts';
import type { ActionState } from '../input/input.ts';
import type { PhysicsWorld } from '../physics/world.ts';
import { LIVERIES } from '../render/car-model.ts';
import type { BuiltTrack } from '../track/builder.ts';
import { layoutForLap, nearestIndex, type Layout, type Path, type TrackData } from '../track/layout.ts';
import { computeRaceLine, type RaceLine } from '../track/raceline.ts';
import { AiDriver, DIFFICULTY } from './ai.ts';
import { Car } from './car.ts';
import { decodeGhost, encodeGhost, GhostPlayer, GhostRecorder } from './ghost.ts';

export type RaceMode = 'race' | 'timetrial';
export type Difficulty = keyof typeof DIFFICULTY;

const GROUP_CAR_SOLID = (0x0002 << 16) | 0xffff;
const GROUP_CAR_GHOSTED = (0x0002 << 16) | 0xfffd;

export const AI_NAMES = ['V. Okafor', 'L. Marchetti', 'S. Lindqvist', 'R. Tanaka', 'M. Duarte'];

export interface Racer {
  car: Car;
  ai: AiDriver | null;
  name: string;
  lap: number; // 0 = on the grid, before first crossing
  cpNext: number;
  layout: Layout;
  idx: number;
  progress: number;
  distance: number;
  lapStart: number;
  lastLap: number;
  bestLap: number;
  finished: boolean;
  finishTime: number;
  position: number;
  side: number;
  wrongWay: number;
  offTrack: number;
  flipped: number;
  ghosted: number;
}

export interface Medals { gold: number; silver: number; bronze: number }

export class Race {
  readonly events = new Emitter<GameEvents>();
  readonly racers: Racer[] = [];
  readonly player: Racer;
  phase: 'countdown' | 'racing' | 'finished' = 'countdown';
  countdown = 4.0;
  clock = 0;
  activeLayout: Layout;
  readonly lines = new Map<string, RaceLine>();
  readonly medals = new Map<string, Medals>();
  private tags = new Map<string, string[]>();
  private checkpoints: { x: number; z: number }[] = [];
  private lastCount = 5;
  private recorder = new GhostRecorder();
  ghost: GhostPlayer | null = null;
  ghostKey = '';
  /** Lap time delta vs. the ghost (s), NaN if none. */
  delta = NaN;
  bestKeyed: Record<string, number>;
  private byHandle = new Map<number, Racer>();
  impactCooldown = 0;

  constructor(
    readonly track: TrackData,
    readonly built: BuiltTrack,
    readonly phys: PhysicsWorld,
    readonly mode: RaceMode,
    readonly laps: number,
    difficulty: Difficulty,
    playerLivery: number,
    readonly parent: THREE.Object3D,
  ) {
    for (const [key, layout] of track.layouts) {
      const line = computeRaceLine(layout.path, track.halfWidth);
      this.lines.set(key, line);
      this.medals.set(key, { gold: line.lapTime * 1.07 * 1000, silver: line.lapTime * 1.14 * 1000, bronze: line.lapTime * 1.24 * 1000 });
      this.tags.set(key, this.tagLayout(layout));
    }
    this.activeLayout = layoutForLap(track, 1);
    this.applyGates(this.activeLayout);
    this.buildCheckpoints();
    this.bestKeyed = { ...load().bestLaps };

    const main = track.main;
    const n = main.points.length;
    const count = mode === 'race' ? 6 : 1;
    const playerSlot = mode === 'race' ? 3 : 0;
    const skills = DIFFICULTY[difficulty];
    let aiI = 0;
    for (let slot = 0; slot < count; slot++) {
      const gi = (n - 5 - slot * 4) % n;
      const p = main.points[gi]!;
      const lat = mode === 'race' ? (slot % 2 === 0 ? 3 : -3) : 0;
      const pos = new THREE.Vector3(p.x + p.nx * lat, p.y + Math.sin(p.bank) * lat, p.z + p.nz * lat);
      const yaw = Math.atan2(p.tx, p.tz);
      const isPlayer = slot === playerSlot;
      const livery = isPlayer ? LIVERIES[playerLivery % LIVERIES.length]! : LIVERIES[(playerLivery + 1 + aiI) % LIVERIES.length]!;
      const name = isPlayer ? 'YOU' : AI_NAMES[aiI]!;
      const car = new Car(phys, livery, pos, yaw, name, isPlayer);
      parent.add(car.object);
      const skill = skills[(skills.length - 1 - aiI) % skills.length]!;
      const ai = isPlayer ? null : new AiDriver(this.lines.get(this.activeLayout.key)!, skill, 17 + aiI * 31, track.halfWidth);
      if (!isPlayer) aiI++;
      const r: Racer = {
        car, ai, name, lap: 0, cpNext: 0, layout: this.activeLayout, idx: gi, progress: 1, distance: 0,
        lapStart: 0, lastLap: 0, bestLap: Infinity, finished: false, finishTime: 0, position: slot + 1,
        side: -1, wrongWay: 0, offTrack: 0, flipped: 0, ghosted: 0,
      };
      this.racers.push(r);
      this.byHandle.set(car.vehicle.collider.handle, r);
      car.vehicle.onShift = (gear, up) => { if (isPlayer) this.events.emit('shift', { gear, up }); };
    }
    this.player = this.racers[playerSlot]!;
    this.loadGhost(this.activeLayout.key);
  }

  get bestKey(): string {
    return `${this.track.def.id}:${this.player.layout.key}`;
  }

  // ------------------------------------------------------------------ layout bookkeeping
  /** Region tag for every index of a layout path: '' common, 'br:<id>' branch, 'main:<id>' bypassed main section. */
  private tagLayout(layout: Layout): string[] {
    const tags: string[] = [];
    const n = this.track.main.points.length;
    let i = 0;
    const open = this.track.branches.filter((b) => layout.open.includes(b.def.id)).sort((a, b) => a.forkIndex - b.forkIndex);
    const mainTag = (mi: number) => {
      for (const b of this.track.branches) if (mi > b.forkIndex && mi < b.mergeIndex && !layout.open.includes(b.def.id)) return `main:${b.def.id}`;
      return '';
    };
    for (const br of open) {
      for (; i < br.forkIndex; i++) tags.push(mainTag(i));
      for (let k = 0; k < br.path.points.length - 1; k++) tags.push(k === 0 ? '' : `br:${br.def.id}`);
      i = br.mergeIndex;
    }
    for (; i < n; i++) tags.push(mainTag(i));
    return tags;
  }

  private canSwitch(r: Racer, to: Layout): boolean {
    const tag = this.tags.get(r.layout.key)![r.idx] ?? '';
    if (tag === '') return true;
    if (tag.startsWith('main:')) return !to.open.includes(tag.slice(5));
    return false;
  }

  private buildCheckpoints(): void {
    const main = this.track.main;
    const n = main.points.length;
    const inBranch = (i: number) => this.track.branches.some((b) => i >= b.forkIndex - 10 && i <= b.mergeIndex + 10);
    for (const f of [0.22, 0.46, 0.7, 0.9]) {
      let i = Math.floor(n * f);
      let guard = 0;
      while (inBranch(i) && guard++ < n) i = (i + 7) % n;
      const p = main.points[i]!;
      this.checkpoints.push({ x: p.x, z: p.z });
    }
  }

  applyGates(layout: Layout): void {
    for (const g of this.built.gates) {
      const open = layout.open.includes(g.branchId);
      g.branchBlock.forEach((o) => (o.visible = !open));
      g.mainBlock.forEach((o) => (o.visible = open));
      // Only the entry barrier is solid: a car caught inside a closing section can still leave.
      g.branchColliders.forEach((c, i) => c.setEnabled(!open && i === 0));
      g.mainColliders.forEach((c, i) => c.setEnabled(open && i === 0));
    }
  }

  private loadGhost(layoutKey: string): void {
    if (this.mode !== 'timetrial') return;
    const key = `${this.track.def.id}:${layoutKey}`;
    if (this.ghostKey === key) return;
    this.ghostKey = key;
    const data = load().ghosts[key];
    const d = data ? decodeGhost(data) : null;
    this.ghost = d && d.length > 16 ? new GhostPlayer(d) : null;
  }

  path(r: Racer): Path {
    return r.layout.path;
  }

  // ------------------------------------------------------------------ simulation
  fixedStep(dt: number, playerInput: ActionState): void {
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      const c = Math.ceil(this.countdown - 1);
      if (c < this.lastCount && c >= 1) {
        this.lastCount = c;
        this.events.emit('countdown', { value: c });
      }
      if (this.countdown <= 1) {
        this.phase = 'racing';
        this.events.emit('countdown', { value: 0 });
      }
    } else this.clock += dt;
    const racing = this.phase !== 'countdown';

    // controls
    const others = this.racers.map((r) => {
      const t = r.car.vehicle.body.translation();
      const v = r.car.vehicle.body.linvel();
      return { x: t.x, z: t.z, vx: v.x, vz: v.z, speed: Math.abs(r.car.vehicle.speed) };
    });
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i]!;
      const c = r.car.controls;
      if (r.ai) {
        const list = others.filter((_, j) => j !== i);
        r.ai.drive(r.car.vehicle, dt, list, c, racing);
      } else {
        Object.assign(c, playerInput);
      }
      r.car.vehicle.hold = !racing;
      r.car.vehicle.fixedUpdate(dt, c);
    }
    this.phys.step(dt);
    for (const r of this.racers) r.car.snapshot();

    // impacts
    this.impactCooldown -= dt;
    this.phys.drainImpacts((h1, h2, force, dir) => {
      const r = this.byHandle.get(h1) ?? this.byHandle.get(h2);
      if (!r) return;
      const strength = clamp(force / 90000, 0, 1);
      if (strength < 0.05) return;
      const t = r.car.vehicle.body.translation();
      if (r === this.player || this.byHandle.get(h2) === this.player) {
        if (this.impactCooldown > 0) return;
        this.impactCooldown = 0.12;
      }
      this.events.emit('impact', { strength, x: t.x + dir.x, y: t.y, z: t.z + dir.z, player: r === this.player || this.byHandle.get(h2) === this.player } as GameEvents['impact']);
    });

    for (const r of this.racers) this.track_(r, dt);
    this.rank();
    if (racing) this.slipstream(dt);
    if (this.mode === 'timetrial' && this.player.lap > 0 && !this.player.finished) {
      const q = this.player.car.currQuat, p = this.player.car.currPos;
      this.recorder.record(dt, p.x, p.y, p.z, q, this.player.progress);
      const t = this.clock - this.player.lapStart;
      this.delta = this.ghost ? t - this.ghost.timeAtProgress(this.player.progress) : NaN;
    }
  }

  private track_(r: Racer, dt: number): void {
    const v = r.car.vehicle;
    const t = v.body.translation();
    const lv = v.body.linvel();
    const main = this.track.main;
    // layout switch (only from regions shared with the target layout)
    if (r.layout !== this.activeLayout && this.canSwitch(r, this.activeLayout)) {
      r.layout = this.activeLayout;
      r.idx = nearestIndex(r.layout.path, t.x, t.z, -1);
      r.ai?.setLine(this.lines.get(r.layout.key)!);
    }
    const path = r.layout.path;
    r.idx = nearestIndex(path, t.x, t.z, r.idx, 25);
    const p = path.points[r.idx]!;
    let progress = p.s / path.length;

    // start/finish line crossing (plane through main[0])
    const s0 = main.points[0]!;
    const side = (t.x - s0.x) * s0.tx + (t.z - s0.z) * s0.tz;
    const lat = Math.abs((t.x - s0.x) * s0.nx + (t.z - s0.z) * s0.nz);
    const nearLine = Math.abs(side) < 30 && lat < this.track.halfWidth + 8;
    if (nearLine && side < 0 && progress < 0.5) progress = 1; // index wrapped before the line
    if (nearLine && side >= 0 && progress > 0.5) progress = 0;
    if (nearLine && r.side < 0 && side >= 0 && !r.finished && this.phase !== 'countdown') this.crossLine(r);
    if (nearLine) r.side = side;
    else r.side = side > 0 ? 1 : -1;

    // checkpoints in order
    const cp = this.checkpoints[r.cpNext];
    if (cp && r.lap > 0 && (t.x - cp.x) ** 2 + (t.z - cp.z) ** 2 < (this.track.halfWidth + 10) ** 2) r.cpNext++;

    r.progress = progress;
    r.distance = r.finished ? this.laps + 1 - r.finishTime / 1e6 : r.lap - 1 + progress;

    // wrong way
    const along = lv.x * p.tx + lv.z * p.tz;
    r.wrongWay = along < -3 ? r.wrongWay + dt : Math.max(0, r.wrongWay - dt * 3);
    // off track / fallen / flipped → auto reset
    const dLat = Math.abs((t.x - p.x) * p.nx + (t.z - p.z) * p.nz);
    const fallen = t.y < p.y - 6;
    r.offTrack = dLat > this.track.halfWidth + 14 || fallen ? r.offTrack + dt : 0;
    r.flipped = v.isFlipped() ? r.flipped + dt : 0;
    if (r.offTrack > (fallen ? 0.8 : 3) || r.flipped > 2 || r.ai?.wantsReset) this.resetRacer(r);

    if (r.ghosted > 0) {
      r.ghosted -= dt;
      if (r.ghosted <= 0) v.collider.setCollisionGroups(GROUP_CAR_SOLID);
    }
  }

  private crossLine(r: Racer): void {
    if (r.lap === 0) {
      r.lap = 1;
      r.lapStart = this.clock;
      r.cpNext = 0;
      if (r === this.player) this.recorder.reset();
      return;
    }
    if (r.cpNext < this.checkpoints.length) return; // missed a checkpoint (or reversed over the line)
    const lapMs = (this.clock - r.lapStart) * 1000;
    const layoutKey = r.layout.key;
    r.lastLap = lapMs;
    const best = lapMs < r.bestLap;
    if (best) r.bestLap = lapMs;
    r.lap++;
    r.lapStart = this.clock;
    r.cpNext = 0;
    const isPlayer = r === this.player;
    if (isPlayer) {
      const key = `${this.track.def.id}:${layoutKey}`;
      const prev = this.bestKeyed[key] ?? Infinity;
      const record = lapMs < prev;
      if (record) {
        this.bestKeyed[key] = lapMs;
        const ghost = this.mode === 'timetrial' ? encodeGhost(this.recorder.finish()) : null;
        save((d) => {
          d.bestLaps[key] = lapMs;
          if (ghost) d.ghosts[key] = ghost;
        });
        if (this.mode === 'timetrial' && this.ghostKey === key) this.ghostKey = ''; // reload the new ghost
      }
      this.recorder.reset();
      this.events.emit('lap', { carIndex: this.racers.indexOf(r), lap: r.lap, timeMs: lapMs, best: record });
    }
    if (this.mode === 'race' && r.lap > this.laps) {
      r.finished = true;
      r.finishTime = this.clock;
      this.events.emit('finish', { carIndex: this.racers.indexOf(r), position: r.position });
      if (isPlayer) {
        this.phase = 'finished';
        // cool-down lap on autopilot
        r.ai = new AiDriver(this.lines.get(r.layout.key)!, { pace: 0.75, braking: 1.3, aggression: 0, wobble: 0 }, 5, this.track.halfWidth);
      }
      return;
    }
    // leader (or the time-trial player) drives the gate state
    const leader = this.mode === 'race' ? Math.max(...this.racers.map((x) => x.lap)) === r.lap : isPlayer;
    if (leader) {
      const next = layoutForLap(this.track, r.lap);
      if (next !== this.activeLayout) {
        this.activeLayout = next;
        this.applyGates(next);
        const label = next.open.length ? this.track.branches.find((b) => b.def.id === next.open[0])!.def.label : 'CLASSIC LAYOUT';
        this.events.emit('gate', { lap: r.lap, label });
      }
    }
    if (isPlayer && this.mode === 'timetrial') this.loadGhost(this.activeLayout.key);
  }

  /** Put a racer back on the road a few metres behind where it left it. */
  resetRacer(r: Racer): void {
    const path = r.layout.path;
    const n = path.points.length;
    const i = path.closed ? (r.idx - 4 + n) % n : Math.max(0, r.idx - 4);
    const p = path.points[i]!;
    r.car.place(new THREE.Vector3(p.x, p.y + 0.3, p.z), Math.atan2(p.tx, p.tz));
    r.car.vehicle.collider.setCollisionGroups(GROUP_CAR_GHOSTED);
    r.ghosted = 2.5;
    r.offTrack = 0;
    r.flipped = 0;
    if (r.ai) r.ai.wantsReset = false;
    r.idx = i;
  }

  private rank(): void {
    const sorted = [...this.racers].sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      return b.distance - a.distance;
    });
    sorted.forEach((r, i) => (r.position = i + 1));
    // rubber band: metres between each AI and the player
    const L = this.player.layout.path.length;
    for (const r of this.racers) {
      if (!r.ai || r === this.player) continue;
      r.ai.catchUp = ((this.player.distance - r.distance) * L) / 150;
    }
  }

  private slipstream(dt: number): void {
    for (const a of this.racers) {
      const va = a.car.vehicle;
      if (Math.abs(va.speed) < 20) continue;
      const pa = va.body.translation();
      const r = va.body.rotation();
      const fx = 2 * (r.x * r.z + r.w * r.y), fz = 1 - 2 * (r.x * r.x + r.y * r.y);
      for (const b of this.racers) {
        if (a === b) continue;
        const pb = b.car.vehicle.body.translation();
        const dx = pb.x - pa.x, dz = pb.z - pa.z;
        const ahead = dx * fx + dz * fz;
        const side = Math.abs(dx * fz - dz * fx);
        if (ahead > 3 && ahead < 14 && side < 2) {
          va.boostMeter = Math.min(1, va.boostMeter + dt * 0.07);
          break;
        }
      }
    }
  }

  /** Estimated final classification (AI still running get extrapolated times). */
  results(): { name: string; time: number; best: number; isPlayer: boolean; position: number }[] {
    const avgLap = (r: Racer) => (r.lap > 1 ? (this.clock - 0) / Math.max(r.distance, 0.1) : 90);
    return [...this.racers]
      .map((r) => ({
        name: r.name,
        isPlayer: r === this.player,
        best: r.bestLap,
        time: r.finished ? r.finishTime : this.clock + (this.laps - r.distance) * avgLap(r),
        position: 0,
      }))
      .sort((a, b) => a.time - b.time)
      .map((x, i) => ({ ...x, position: i + 1 }));
  }

  playerBest(): number {
    return this.bestKeyed[this.bestKey] ?? Infinity;
  }

  dispose(): void {
    for (const r of this.racers) {
      this.parent.remove(r.car.object);
      this.phys.world.removeRigidBody(r.car.vehicle.body);
    }
  }
}
