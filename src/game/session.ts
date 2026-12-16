/**
 * Race session: loads a track pack, builds the scene, runs the fixed-step
 * simulation with interpolated rendering, and feeds camera, effects, audio
 * and HUD. Created by the state machine for each race / time-trial.
 */
import * as THREE from 'three/webgpu';
import { color, float, length, smoothstep, uv, vec4 } from 'three/tsl';
import { audio } from '../audio/audio.ts';
import { FixedLoop } from '../core/loop.ts';
import { clamp, smoothstep as ss } from '../core/math.ts';
import { settings, type QualityPreset } from '../core/settings.ts';
import { input } from '../input/input.ts';
import { loadRapier, PhysicsWorld } from '../physics/world.ts';
import type { Progress } from '../render/assets.ts';
import { createCarModel, LIVERIES } from '../render/car-model.ts';
import { Effects } from '../render/effects.ts';
import { applySky, findSunDirection, Lighting, MOODS } from '../render/environment.ts';
import { GRADES, type PostStack } from '../render/post.ts';
import type { RenderContext } from '../render/renderer.ts';
import { buildTrack3D, type BuiltTrack } from '../track/builder.ts';
import { TRACKS } from '../track/defs.ts';
import { buildTrack } from '../track/layout.ts';
import { Hud } from '../ui/hud.ts';
import { CameraRig } from './camera.ts';
import { Race, type Difficulty, type RaceMode } from './race.ts';
import type { GhostPose } from './ghost.ts';

export interface SessionOptions {
  trackId: keyof typeof TRACKS;
  mode: RaceMode;
  laps: number;
  difficulty: Difficulty;
  livery: number;
}

const FIXED_DT = 1 / 120;

export class Session {
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;
  race!: Race;
  hud!: Hud;
  built!: BuiltTrack;
  private phys!: PhysicsWorld;
  private lighting!: Lighting;
  private effects!: Effects;
  private loop = new FixedLoop(FIXED_DT, 8);
  private ghostModel: THREE.Object3D | null = null;
  private ghostPose: GhostPose = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private lampLights: THREE.PointLight[] = [];
  paused = false;
  finishedAt = -1;
  private tmpV = new THREE.Vector3();
  private night: boolean;
  private lastBoost = false;
  private finalLapShown = false;
  onFinish: (() => void) | null = null;

  constructor(readonly ctx: RenderContext, readonly post: PostStack, readonly opts: SessionOptions) {
    this.rig = new CameraRig(innerWidth / innerHeight);
    this.night = TRACKS[opts.trackId].mood === 'night';
  }

  async load(progress: Progress, preset: QualityPreset): Promise<void> {
    progress.label = 'Physics';
    progress.set('rapier', 0, 1);
    await loadRapier();
    progress.done('rapier');
    this.phys = new PhysicsWorld();
    const def = TRACKS[this.opts.trackId];
    const track = buildTrack(def);
    const mood = MOODS[this.night ? 'night' : 'golden'];
    progress.label = 'Sky';
    const sky = await applySky(this.scene, mood, progress);
    this.lighting = new Lighting(this.scene, mood, preset);
    if (!this.night) {
      const sun = findSunDirection(sky as THREE.DataTexture);
      if (sun) this.lighting.dir.copy(sun);
    }
    progress.label = 'Track';
    this.built = await buildTrack3D(track, this.phys, preset, progress);
    this.scene.add(this.built.group);

    this.race = new Race(track, this.built, this.phys, this.opts.mode, this.opts.laps, this.opts.difficulty, this.opts.livery, this.scene);
    const player = this.race.player.car;
    if (this.night) {
      for (const r of this.race.racers) r.car.addHeadlights();
      for (let i = 0; i < 4; i++) {
        const l = new THREE.PointLight(0xffb070, 60, 26, 1.8);
        this.lampLights.push(l);
        this.scene.add(l);
      }
      this.addLightPools();
    }
    for (const r of this.race.racers) r.car.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.receiveShadow = true;
    });
    this.effects = new Effects(preset.particles);
    if (this.night) this.effects.tint = { smoke: [0.35, 0.36, 0.42], dust: [0.3, 0.28, 0.26] };
    this.scene.add(this.effects.group);
    if (this.opts.mode === 'timetrial') this.makeGhostModel();

    this.hud = new Hud(this.race);
    this.wireEvents();
    this.rig.update(0, this.cameraTarget(0));
    this.rig.snap();
    this.post.setScene(this.scene, this.rig.camera, preset);
    this.post.setGrade(GRADES[this.night ? 'night' : 'golden']);
    progress.label = 'Shaders';
    progress.set('compile', 0, 1);
    // Pre-compile all pipelines (avoids hitching the first time things appear).
    try {
      await this.ctx.renderer.compileAsync(this.scene, this.rig.camera);
    } catch {
      /* not fatal */
    }
    progress.done('compile');
    void player;
  }

  private addLightPools(): void {
    const lamps = this.built.lampPositions;
    if (!lamps.length) return;
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const d = length(uv().sub(0.5)).mul(2);
    m.colorNode = vec4(color(0xff9a3c).mul(0.55), float(1));
    m.opacityNode = smoothstep(1, 0, d).pow(2);
    m.fog = true;
    const geo = new THREE.PlaneGeometry(18, 18);
    geo.rotateX(-Math.PI / 2);
    const inst = new THREE.InstancedMesh(geo, m, lamps.length);
    const mat = new THREE.Matrix4();
    lamps.forEach((p, i) => {
      const gy = this.built.groundHeight(p.x, p.z);
      inst.setMatrixAt(i, mat.makeTranslation(p.x, gy + 0.06, p.z));
    });
    inst.renderOrder = 3;
    this.scene.add(inst);
  }

  private makeGhostModel(): void {
    const model = createCarModel(LIVERIES[2]!);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    mat.colorNode = vec4(color(0x29e0ff).mul(0.35), 1);
    model.root.traverse((o) => {
      const mm = o as THREE.Mesh;
      if (mm.isMesh) { mm.material = mat; mm.castShadow = false; }
    });
    model.root.position.y = -0.46;
    const g = new THREE.Group();
    g.add(model.root);
    g.visible = false;
    this.ghostModel = g;
    this.scene.add(g);
  }

  private wireEvents(): void {
    const r = this.race;
    r.events.on('countdown', ({ value }) => {
      this.hud.countdown(value);
      audio.countdown(value);
      const lights = this.built.startLights;
      lights.forEach((l, i) => (l.visible = value > 0 ? i < ([0, 5, 4, 2][value] ?? 0) : false));
      if (value === 0 && audio.music) audio.music.intensity = 0.7;
    });
    r.events.on('lap', ({ lap, timeMs, best }) => {
      audio.lap(best);
      const lapsLeft = r.laps - lap + 1;
      if (r.mode === 'race' && lapsLeft === 1 && !this.finalLapShown) {
        this.finalLapShown = true;
        if (audio.music) audio.music.intensity = 1;
      }
      const t = (timeMs / 1000).toFixed(3);
      if (best) this.hud.toast(`New best · ${t}`);
      else this.hud.toast(`Lap · ${t}`);
      if (r.mode === 'race' && lapsLeft === 1) this.hud.show('Final lap', '', 2.2);
    });
    r.events.on('gate', ({ lap, label }) => {
      audio.gate();
      this.hud.show(`Lap ${lap}`, `${label}`, 3.2, 'gate');
    });
    r.events.on('shift', ({ up }) => audio.shift(up));
    r.events.on('impact', ({ strength, x, y, z, player }) => {
      if (player) {
        audio.impact(strength);
        this.rig.impact(strength * 1.2);
        input.rumble(strength, strength * 0.6, 180);
        this.post.flash.value.setScalar(strength * 0.08);
      }
      const v = r.player.car.velocity;
      this.effects.sparks(x, y, z, v.x, v.z, Math.round(6 + strength * 26));
    });
    r.events.on('finish', ({ carIndex }) => {
      if (r.racers[carIndex] !== r.player) return;
      this.finishedAt = performance.now();
      const pos = r.player.position;
      this.hud.show(r.mode === 'race' ? `${pos}${['st', 'nd', 'rd'][pos - 1] ?? 'th'} place` : 'Finish', 'Race complete', 4);
      this.rig.orbit = { angle: 0, radius: 9, height: 2.4 };
      if (audio.music) audio.music.intensity = 0.4;
      setTimeout(() => this.onFinish?.(), 3500);
    });
  }

  private cameraTarget(_alpha: number) {
    const car = this.race.player.car;
    const v = car.vehicle;
    const rough = v.wheels.reduce((s, w) => s + (w.contact && w.surface.name !== 'road' && w.surface.name !== 'wet' ? 0.25 : 0), 0);
    return {
      position: car.position,
      quaternion: car.quaternion,
      velocity: car.velocity,
      speed: v.speed,
      boost: v.boostActive,
      slide: Math.max(...v.wheels.map((w) => w.slideAmount)),
      rough,
    };
  }

  update(frameDt: number): void {
    if (this.paused) return;
    const r = this.race;
    if (input.pressed('camera')) this.rig.next();
    if (input.pressed('reset') && r.phase === 'racing') r.resetRacer(r.player);
    const alpha = this.loop.advance(frameDt, (dt) => r.fixedStep(dt, input.state));
    for (const x of r.racers) x.car.sync(alpha);

    const p = r.player.car;
    const v = p.vehicle;
    const a = v.assists;
    a.steering = settings.steeringAssist; a.counterSteer = settings.counterSteerAssist;
    a.traction = settings.tractionControl; a.stability = settings.stabilityControl;
    this.rig.update(frameDt, this.cameraTarget(alpha));
    const cam = this.rig.camera;
    this.lighting.follow(p.position, this.rig.forward(this.tmpV).setY(0).normalize());
    this.built.update(cam);

    // post: speed-scaled motion blur
    this.post.blurAmount.value = settings.motionBlur * ss(20, 70, Math.abs(v.speed)) * 0.6;
    this.post.flash.value.multiplyScalar(Math.exp(-frameDt * 8));

    // effects per car
    const fx = this.effects;
    for (const x of r.racers) {
      const vv = x.car.vehicle;
      const near = x.car.position.distanceToSquared(cam.position) < 160 * 160;
      const rot = vv.body.rotation();
      const fwdX = 2 * (rot.x * rot.z + rot.w * rot.y), fwdZ = 1 - 2 * (rot.x * rot.x + rot.y * rot.y);
      vv.wheels.forEach((w, i) => {
        const id = r.racers.indexOf(x) * 4 + i;
        const lin = x.car.velocity;
        if (!w.contact) { fx.skids.add(id, null, 0, 0, 0); return; }
        const paved = w.surface.name === 'road' || w.surface.name === 'kerb' || w.surface.name === 'wet';
        fx.skids.add(id, paved && w.slideAmount > 0.25 ? w.contactPoint : null, w.slideAmount, fwdX, fwdZ);
        if (!near) return;
        if (paved && w.slideAmount > 0.3) fx.tyreSmoke(w.contactPoint.x, w.contactPoint.y, w.contactPoint.z, lin.x, lin.z, w.slideAmount * 0.9, false);
        else if (w.surface.dust && Math.abs(vv.speed) > 6) fx.tyreSmoke(w.contactPoint.x, w.contactPoint.y, w.contactPoint.z, lin.x, lin.z, clamp(Math.abs(vv.speed) / 30, 0.2, 0.9), true);
      });
      if (vv.boostActive && near) {
        for (const e of x.car.model.exhausts) {
          const wp = this.tmpV.copy(e).setY(e.y - 0.46).applyQuaternion(x.car.quaternion).add(x.car.position);
          fx.flame(wp.x, wp.y, wp.z, fwdX, fwdZ, 1);
        }
      }
    }
    fx.update(frameDt);

    // night lamps: move the few real lights to the lamps nearest the player
    if (this.lampLights.length) {
      const lamps = this.built.lampPositions;
      const pp = p.position;
      const near = lamps.map((l, i) => [l.distanceToSquared(pp), i] as const).sort((a, b) => a[0] - b[0]).slice(0, this.lampLights.length);
      near.forEach(([, i], k) => this.lampLights[k]!.position.copy(lamps[i]!).setY(lamps[i]!.y - 0.4));
    }

    // ghost
    if (this.ghostModel) {
      const g = r.ghost;
      const t = r.clock - r.player.lapStart;
      if (g && r.player.lap > 0 && t < g.duration) {
        const gp = g.pose(t, this.ghostPose);
        this.ghostModel.visible = true;
        this.ghostModel.position.set(gp.x, gp.y, gp.z);
        this.ghostModel.quaternion.set(gp.qx, gp.qy, gp.qz, gp.qw);
      } else this.ghostModel.visible = false;
    }

    // audio
    const slide = Math.max(...v.wheels.map((w) => (w.contact ? w.slideAmount : 0)));
    const rough = v.wheels.filter((w) => w.contact && w.surface.dust).length / 4;
    audio.updateCar({ rpm: v.rpm, throttle: v.throttle, speed: v.speed, slide, surfaceRough: rough, boost: v.boostActive });
    if (v.boostActive && !this.lastBoost) audio.boostStart();
    this.lastBoost = v.boostActive;
    cam.getWorldDirection(this.tmpV);
    audio.updateListener(cam.position.x, cam.position.y, cam.position.z, this.tmpV.x, this.tmpV.y, this.tmpV.z);
    audio.updateAi(r.racers.filter((x) => x !== r.player).map((x) => ({ x: x.car.position.x, y: x.car.position.y, z: x.car.position.z, rpm: x.car.vehicle.rpm, throttle: x.car.vehicle.throttle })));
    if (r.phase === 'racing' && Math.abs(v.speed) > 10) input.rumble(slide * 0.25, ss(0, 1, rough) * 0.3, 60);

    this.hud.update(frameDt);
  }

  render(): void {
    this.post.render();
  }

  resize(): void {
    this.rig.setAspect(innerWidth / innerHeight);
  }

  dispose(): void {
    this.race.dispose();
    this.built.dispose();
    this.lighting.dispose();
    this.phys.dispose();
    this.hud.root.remove();
    this.scene.clear();
  }
}
