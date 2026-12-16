/**
 * Visual effects:
 *  - Particles: one instanced billboard system per blend mode (smoke/dust =
 *    alpha, sparks/flames = additive). CPU-simulated, GPU-drawn in one call each.
 *  - Skid marks: ring-buffer ribbon mesh, one quad per segment, written only
 *    when a tyre slides; old marks fade by being overwritten.
 */
import * as THREE from 'three/webgpu';
import { attribute, instancedBufferAttribute, uv, smoothstep, float, vec4, length, mx_noise_float, positionWorld, time } from 'three/tsl';
import { rng } from '../core/math.ts';

interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number; life: number;
  size0: number; size1: number;
  r: number; g: number; b: number; a: number;
  drag: number; gravity: number;
}

class ParticleSystem {
  readonly mesh: THREE.Sprite;
  private particles: Particle[] = [];
  private pos: THREE.InstancedBufferAttribute;
  private col: THREE.InstancedBufferAttribute;
  private size: THREE.InstancedBufferAttribute;

  constructor(private max: number, additive: boolean, soft: boolean) {
    this.pos = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.size = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
    for (const a of [this.pos, this.col, this.size]) a.setUsage(THREE.DynamicDrawUsage);
    const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
    m.positionNode = instancedBufferAttribute(this.pos);
    m.scaleNode = instancedBufferAttribute(this.size);
    const c = instancedBufferAttribute(this.col) as unknown as ReturnType<typeof vec4>;
    const d = length(uv().sub(0.5)).mul(2);
    let shape = smoothstep(1, soft ? 0.1 : 0.55, d);
    if (soft) shape = shape.mul(mx_noise_float(positionWorld.mul(0.9).add(time.mul(0.4))).mul(0.35).add(0.75));
    m.colorNode = vec4(c.rgb, float(1));
    m.opacityNode = c.a.mul(shape);
    m.fog = true;
    this.mesh = new THREE.Sprite(m);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 11 : 10;
  }

  emit(p: Particle): void {
    if (this.particles.length >= this.max) this.particles.shift();
    this.particles.push(p);
  }

  update(dt: number): void {
    const ps = this.particles;
    let w = 0;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]!;
      p.age += dt;
      if (p.age >= p.life) continue;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k; p.vy = p.vy * k - p.gravity * dt; p.vz *= k;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      ps[w++] = p;
    }
    ps.length = w;
    const pa = this.pos.array as Float32Array, ca = this.col.array as Float32Array, sa = this.size.array as Float32Array;
    for (let i = 0; i < w; i++) {
      const p = ps[i]!;
      const t = p.age / p.life;
      pa[i * 3] = p.x; pa[i * 3 + 1] = p.y; pa[i * 3 + 2] = p.z;
      ca[i * 4] = p.r; ca[i * 4 + 1] = p.g; ca[i * 4 + 2] = p.b;
      ca[i * 4 + 3] = p.a * (1 - t) * Math.min(1, t * 8);
      sa[i] = p.size0 + (p.size1 - p.size0) * t;
    }
    this.mesh.count = w;
    this.pos.needsUpdate = this.col.needsUpdate = this.size.needsUpdate = true;
  }

  clear(): void {
    this.particles.length = 0;
    this.mesh.count = 0;
  }
}

/** Ring-buffer skid mark ribbons. */
class SkidMarks {
  readonly mesh: THREE.Mesh;
  private positions: Float32Array;
  private alphas: Float32Array;
  private cursor = 0;
  private last: ({ x: number; y: number; z: number; lx: number; lz: number } | null)[] = [];

  constructor(private maxQuads = 3000) {
    const g = new THREE.BufferGeometry();
    this.positions = new Float32Array(maxQuads * 4 * 3);
    this.alphas = new Float32Array(maxQuads * 4);
    const idx = new Uint32Array(maxQuads * 6);
    for (let q = 0; q < maxQuads; q++) {
      const v = q * 4;
      idx.set([v, v + 2, v + 1, v + 1, v + 2, v + 3], q * 6);
    }
    const posAttr = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    const aAttr = new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', posAttr);
    g.setAttribute('skid', aAttr);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    m.colorNode = vec4(0.02, 0.02, 0.022, 1);
    m.opacityNode = attribute<'float'>('skid', 'float').mul(0.55);
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.receiveShadow = true;
  }

  /** Add a mark for wheel `id` at contact point; `strength` 0..1; null breaks the strip. */
  add(id: number, p: { x: number; y: number; z: number } | null, strength: number, fx: number, fz: number): void {
    const prev = this.last[id] ?? null;
    if (!p || strength < 0.05) { this.last[id] = null; return; }
    const half = 0.13;
    const lx = -fz * half, lz = fx * half; // lateral (perpendicular to heading)
    const cur = { x: p.x, y: p.y + 0.02, z: p.z, lx, lz };
    if (prev) {
      const d = Math.hypot(cur.x - prev.x, cur.z - prev.z);
      if (d < 0.25) return; // wait until the segment is long enough
      if (d > 3) { this.last[id] = cur; return; }
      const q = this.cursor;
      const P = this.positions, A = this.alphas;
      const o = q * 12;
      P.set([prev.x + prev.lx, prev.y, prev.z + prev.lz, prev.x - prev.lx, prev.y, prev.z - prev.lz, cur.x + lx, cur.y, cur.z + lz, cur.x - lx, cur.y, cur.z - lz], o);
      A.set([strength, strength, strength, strength], q * 4);
      const pos = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const al = this.mesh.geometry.getAttribute('skid') as THREE.BufferAttribute;
      pos.addUpdateRange(o, 12);
      al.addUpdateRange(q * 4, 4);
      pos.needsUpdate = al.needsUpdate = true;
      this.cursor = (q + 1) % this.maxQuads;
    }
    this.last[id] = cur;
  }

  clear(): void {
    this.alphas.fill(0);
    const al = this.mesh.geometry.getAttribute('skid') as THREE.BufferAttribute;
    al.needsUpdate = true;
    this.last = [];
  }
}

export interface EffectsTint { smoke: [number, number, number]; dust: [number, number, number] }

export class Effects {
  readonly group = new THREE.Group();
  private smoke: ParticleSystem;
  private glow: ParticleSystem;
  readonly skids: SkidMarks;
  private rand = rng(99);
  density = 1;
  tint: EffectsTint = { smoke: [0.82, 0.8, 0.78], dust: [0.62, 0.52, 0.38] };

  constructor(density: number) {
    this.density = density;
    this.smoke = new ParticleSystem(Math.round(700 * Math.max(density, 0.3)), false, true);
    this.glow = new ParticleSystem(Math.round(400 * Math.max(density, 0.3)), true, false);
    this.skids = new SkidMarks();
    this.group.add(this.smoke.mesh, this.glow.mesh, this.skids.mesh);
  }

  tyreSmoke(x: number, y: number, z: number, vx: number, vz: number, amount: number, dust: boolean): void {
    if (this.rand() > amount * this.density) return;
    const r = this.rand;
    const c = dust ? this.tint.dust : this.tint.smoke;
    this.smoke.emit({
      x: x + (r() - 0.5) * 0.3, y: y + 0.15, z: z + (r() - 0.5) * 0.3,
      vx: vx * 0.25 + (r() - 0.5) * 1.5, vy: 0.6 + r() * 0.8, vz: vz * 0.25 + (r() - 0.5) * 1.5,
      age: 0, life: dust ? 1.4 + r() : 1.8 + r() * 1.4,
      size0: 0.5, size1: dust ? 3.2 : 4.2 + r() * 1.5,
      r: c[0], g: c[1], b: c[2], a: dust ? 0.45 : 0.32 * Math.min(1, amount + 0.3),
      drag: 1.6, gravity: -0.25,
    });
  }

  sparks(x: number, y: number, z: number, vx: number, vz: number, n: number): void {
    const r = this.rand;
    for (let i = 0; i < n * this.density; i++) {
      this.glow.emit({
        x, y, z,
        vx: vx * 0.6 + (r() - 0.5) * 9, vy: 1 + r() * 4, vz: vz * 0.6 + (r() - 0.5) * 9,
        age: 0, life: 0.25 + r() * 0.35, size0: 0.09, size1: 0.02,
        r: 6, g: 3.2, b: 1.2, a: 1, drag: 0.8, gravity: 12,
      });
    }
  }

  flame(x: number, y: number, z: number, dx: number, dz: number, intensity: number): void {
    const r = this.rand;
    if (r() > 0.8 * this.density) return;
    this.glow.emit({
      x, y, z, vx: -dx * (5 + r() * 3), vy: r() * 0.4, vz: -dz * (5 + r() * 3),
      age: 0, life: 0.09 + r() * 0.06, size0: 0.32 * intensity, size1: 0.08,
      r: 1.2, g: 2.2, b: 7, a: 0.9, drag: 4, gravity: 0,
    });
  }

  update(dt: number): void {
    this.smoke.update(dt);
    this.glow.update(dt);
  }

  clear(): void {
    this.smoke.clear();
    this.glow.clear();
    this.skids.clear();
  }
}
