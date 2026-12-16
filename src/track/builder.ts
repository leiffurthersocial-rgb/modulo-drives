/**
 * Builds the renderable + physical track from TrackData: road ribbons with kerbs,
 * terrain / city ground, barriers, modulo-gate holograms, start gantry and props.
 */
import * as THREE from 'three/webgpu';
import { clamp, fbm2, lerp, rng, smoothstep } from '../core/math.ts';
import type { QualityPreset } from '../core/settings.ts';
import { loadModel, loadTextureSet, type Progress, type TextureSet } from '../render/assets.ts';
import { along, ensureUp, GeoBuilder, ribbon } from '../render/geo.ts';
import { emissiveMaterial, holoMaterial, nightFacadeMaterial, pbr, roadMaterial, seaMaterial, terrainMaterial } from '../render/materials.ts';
import { GROUP_GROUND, GROUP_WALL, R, type PhysicsWorld } from '../physics/world.ts';
import type { Path, PathPoint, TrackData } from './layout.ts';

export interface GateVisual {
  branchId: string;
  branchBlock: THREE.Object3D[];
  mainBlock: THREE.Object3D[];
  branchColliders: import('@dimforge/rapier3d-compat').Collider[];
  mainColliders: import('@dimforge/rapier3d-compat').Collider[];
}

export interface BuiltTrack {
  group: THREE.Group;
  gates: GateVisual[];
  startLights: THREE.Mesh[];
  lampPositions: THREE.Vector3[];
  /** Height of ground at (x, z) for placement / off-track checks. */
  groundHeight: (x: number, z: number) => number;
  /** Is (x,z) on any road surface? */
  onRoad: (x: number, z: number) => boolean;
  update(camera: THREE.Camera): void;
  dispose(): void;
}

/** Spatial hash of every road centre point (main + branches) for distance queries. */
class RoadIndex {
  private cells = new Map<string, PathPoint[]>();
  constructor(paths: Path[], private cell = 16) {
    for (const p of paths) for (const q of p.points) {
      const k = `${Math.floor(q.x / cell)},${Math.floor(q.z / cell)}`;
      let arr = this.cells.get(k);
      if (!arr) this.cells.set(k, (arr = []));
      arr.push(q);
    }
  }
  nearest(x: number, z: number, radius = 4): { p: PathPoint | null; d: number } {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let best: PathPoint | null = null, bd = Infinity;
    for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) {
      const arr = this.cells.get(`${cx + i},${cz + j}`);
      if (!arr) continue;
      for (const q of arr) {
        const d = (q.x - x) ** 2 + (q.z - z) ** 2;
        if (d < bd) { bd = d; best = q; }
      }
    }
    return { p: best, d: Math.sqrt(bd) };
  }
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpS = new THREE.Vector3();
const tmpP = new THREE.Vector3();

export async function buildTrack3D(track: TrackData, phys: PhysicsWorld, preset: QualityPreset, progress?: Progress): Promise<BuiltTrack> {
  const def = track.def;
  const night = def.mood === 'night';
  const group = new THREE.Group();
  group.name = `track-${def.id}`;
  const hw = track.halfWidth;
  const allPaths = [track.main, ...track.branches.map((b) => b.path)];
  const index = new RoadIndex(allPaths);
  const disposables: { dispose(): void }[] = [];
  const random = rng(def.id === 'costa' ? 1337 : 4242);

  // ---------------------------------------------------------------- textures
  const [asphalt, concrete, metal] = await Promise.all([
    loadTextureSet('asphalt', progress),
    loadTextureSet('concrete', progress),
    loadTextureSet('metal', progress),
  ]);
  let grass: TextureSet | undefined, sand: TextureSet | undefined, rock: TextureSet | undefined, facade: TextureSet | undefined;
  if (night) facade = await loadTextureSet('facade', progress);
  else [grass, sand, rock] = await Promise.all([loadTextureSet('grass', progress), loadTextureSet('sand', progress), loadTextureSet('rock', progress)]);

  // ---------------------------------------------------------------- road
  const roadMat = roadMaterial(asphalt, night);
  const roadProfile: [number, number][] = [[-hw, 0], [-hw / 2, 0], [0, 0], [hw / 2, 0], [hw, 0]];
  const groundVerts: number[] = [];
  const groundIdx: number[] = [];
  const addCollider = (g: GeoBuilder) => {
    const base = groundVerts.length / 3;
    groundVerts.push(...g.pos);
    for (const i of g.idx) groundIdx.push(base + i);
  };
  const roadGeos: GeoBuilder[] = [];
  {
    const g = ribbon(track.main, roadProfile);
    ensureUp(g);
    roadGeos.push(g);
    for (const b of track.branches) {
      // branches sit 2 cm higher so they win the depth test over the main road at forks
      const gb = ribbon(b.path, roadProfile.map(([l]) => [l, 0.02] as [number, number]), 0, b.path.points.length, false);
      ensureUp(gb);
      roadGeos.push(gb);
    }
  }
  for (const g of roadGeos) {
    const mesh = new THREE.Mesh(g.build(), roadMat);
    mesh.receiveShadow = true;
    group.add(mesh);
    addCollider(g);
  }
  const roadCollider = phys.addTrimesh(new Float32Array(groundVerts), new Uint32Array(groundIdx), night ? 'wet' : 'road');
  void roadCollider;

  // ---------------------------------------------------------------- kerbs (corners only)
  const kerbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 });
  const kerbVerts: number[] = [], kerbIdx: number[] = [];
  const kerbGeo = new GeoBuilder();
  for (const path of allPaths) {
    const pts = path.points;
    const n = pts.length;
    for (const side of [1, -1]) {
      let i = 0;
      while (i < n) {
        // kerb on the inside of corners tighter than R=140
        const inside = (p: PathPoint) => Math.abs(p.curv) > 1 / 140 && Math.sign(p.curv) === side;
        if (!inside(pts[i]!)) { i++; continue; }
        let j = i;
        while (j < n && inside(pts[j]!)) j++;
        const from = Math.max(0, i - 4), to = Math.min(n, j + 4);
        if (to - from > 6) {
          const g = ribbon(path, side > 0 ? [[hw, 0.0], [hw + 0.7, 0.06], [hw + 1.4, 0.0]] : [[-hw - 1.4, 0.0], [-hw - 0.7, 0.06], [-hw, 0.0]], from, to, false, (k) => {
            const stripe = Math.floor(pts[k]!.s / 3) % 2 === 0;
            return stripe ? [0.75, 0.06, 0.04] : [0.85, 0.85, 0.82];
          });
          ensureUp(g);
          const base = kerbGeo.vertexCount;
          kerbGeo.pos.push(...g.pos); kerbGeo.nor.push(...g.nor); kerbGeo.uv.push(...g.uv); kerbGeo.col.push(...g.col);
          for (const k of g.idx) kerbGeo.idx.push(base + k);
          const vb = kerbVerts.length / 3;
          kerbVerts.push(...g.pos);
          for (const k of g.idx) kerbIdx.push(vb + k);
        }
        i = j;
      }
    }
  }
  if (kerbGeo.vertexCount) {
    const m = new THREE.Mesh(kerbGeo.build(true), kerbMat);
    m.receiveShadow = true;
    group.add(m);
    phys.addTrimesh(new Float32Array(kerbVerts), new Uint32Array(kerbIdx), 'kerb');
  }

  // ---------------------------------------------------------------- start line + gantry
  const startLights: THREE.Mesh[] = [];
  {
    const p0 = track.main.points[0]!;
    const c = document.createElement('canvas');
    c.width = 256; c.height = 32;
    const ctx = c.getContext('2d')!;
    for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) { ctx.fillStyle = (x + y) % 2 ? '#111' : '#eee'; ctx.fillRect(x * 8, y * 8, 8, 8); }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const line = new THREE.Mesh(new THREE.PlaneGeometry(track.def.width, 1.6), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 }));
    line.rotation.x = -Math.PI / 2;
    line.rotation.z = Math.atan2(p0.tx, p0.tz);
    line.position.set(p0.x, p0.y + 0.03, p0.z);
    line.receiveShadow = true;
    group.add(line);
    disposables.push(tex);

    const gantry = new THREE.Group();
    const gm = pbr(metal, { color: 0x9aa0aa });
    const yaw = Math.atan2(p0.tx, p0.tz);
    const span = track.def.width + 4;
    const gb = new GeoBuilder();
    gb.box(new THREE.Vector3(span / 2, 3.5, 0), new THREE.Vector3(0.6, 7, 0.6), 0, 2);
    gb.box(new THREE.Vector3(-span / 2, 3.5, 0), new THREE.Vector3(0.6, 7, 0.6), 0, 2);
    gb.box(new THREE.Vector3(0, 7.3, 0), new THREE.Vector3(span + 0.6, 1.2, 0.8), 0, 2);
    const gmesh = new THREE.Mesh(gb.build(), gm);
    gmesh.castShadow = true;
    gantry.add(gmesh);
    const housing = new THREE.Mesh(new THREE.BoxGeometry(6.4, 1.0, 0.3), new THREE.MeshStandardMaterial({ color: 0x0c0d10, roughness: 0.5, metalness: 0.4 }));
    housing.position.set(0, 7.3, -0.5);
    gantry.add(housing);
    const lampOn = emissiveMaterial(0xff2a14, 14);
    const lampOff = new THREE.MeshStandardMaterial({ color: 0x220806, roughness: 0.3, metalness: 0.2 });
    for (let k = 0; k < 5; k++) {
      const x = (k - 2) * 1.15;
      const off = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.12, 24), lampOff);
      off.rotation.x = Math.PI / 2;
      off.position.set(x, 7.3, -0.66);
      gantry.add(off);
      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.14, 24), lampOn);
      lamp.rotation.x = Math.PI / 2;
      lamp.position.set(x, 7.3, -0.67);
      lamp.visible = false;
      gantry.add(lamp);
      startLights.push(lamp);
    }
    // sign board, both faces
    const sc = document.createElement('canvas');
    sc.width = 1024; sc.height = 128;
    const sx = sc.getContext('2d')!;
    sx.fillStyle = '#0b0d12';
    sx.fillRect(0, 0, 1024, 128);
    sx.fillStyle = '#ff4d1f';
    sx.beginPath(); sx.moveTo(0, 0); sx.lineTo(60, 0); sx.lineTo(30, 128); sx.lineTo(0, 128); sx.fill();
    sx.font = '800 78px Saira, Arial Black, sans-serif';
    sx.textBaseline = 'middle';
    sx.fillStyle = '#f3f5f8';
    sx.fillText('MODULO', 96, 66);
    sx.fillStyle = '#ff4d1f';
    sx.fillText('DRIVES', 96 + sx.measureText('MODULO ').width, 66);
    sx.fillStyle = '#8a93a6';
    sx.font = '600 30px Saira, Arial, sans-serif';
    sx.fillText(def.name.toUpperCase(), 760, 66);
    const signTex = new THREE.CanvasTexture(sc);
    signTex.colorSpace = THREE.SRGBColorSpace;
    signTex.anisotropy = 8;
    disposables.push(signTex);
    const signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: night ? 1.6 : 0.5, roughness: 0.5 });
    for (const side of [-1, 1]) {
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(span - 1.5, (span - 1.5) / 8), signMat);
      sign.position.set(0, 8.75, side * 0.42);
      if (side < 0) sign.rotation.y = Math.PI;
      gantry.add(sign);
    }
    const fb = new GeoBuilder();
    fb.box(new THREE.Vector3(0, 8.75, 0), new THREE.Vector3(span - 1.2, (span - 1.5) / 8 + 0.2, 0.8), 0, 2);
    const signFrame = new THREE.Mesh(fb.build(), gm);
    signFrame.castShadow = true;
    gantry.add(signFrame);
    gantry.position.set(p0.x, p0.y, p0.z);
    gantry.rotation.y = yaw;
    group.add(gantry);
  }

  // ---------------------------------------------------------------- barriers
  // Placed along path edges, skipping wherever another road passes nearby (forks).
  const wallVerts: number[] = [], wallIdx: number[] = [];
  const barrierGeo = new GeoBuilder();
  const stripGeo = new GeoBuilder();
  const addWallRun = (path: Path, side: number, offset: number, height: number, pred: (p: PathPoint, i: number) => boolean) => {
    const pts = path.points;
    const n = pts.length;
    let run: number[] = [];
    const flush = () => {
      if (run.length > 3) {
        const thick = night ? 0.6 : 0.25;
        const prof: [number, number][] = side > 0
          ? [[offset, -0.3], [offset, height], [offset + thick, height], [offset + thick, -0.3]]
          : [[-offset - thick, -0.3], [-offset - thick, height], [-offset, height], [-offset, -0.3]];
        // build quads manually per run
        const base = barrierGeo.vertexCount;
        for (const i of run) {
          const p = pts[i]!;
          for (let c = 0; c < prof.length; c++) {
            const v = along(p, prof[c]![0], prof[c]![1]);
            const nn = c < 2 ? -side : side;
            barrierGeo.vertex(v.x, v.y, v.z, p.nx * nn, 0.0, p.nz * nn, c / 3, p.s / 3);
          }
        }
        for (let r = 0; r < run.length - 1; r++) for (let c = 0; c < prof.length - 1; c++) {
          const a = base + r * 4 + c, b = a + 1, d = a + 4, e = d + 1;
          if (side > 0) barrierGeo.idx.push(a, b, d, b, e, d); else barrierGeo.idx.push(a, d, b, b, d, e);
        }
        // collider: vertical strip at the inner face
        const vb = wallVerts.length / 3;
        for (const i of run) {
          const p = pts[i]!;
          const lo = along(p, side * offset, -1), hi = along(p, side * offset, height + 0.8);
          wallVerts.push(lo.x, lo.y, lo.z, hi.x, hi.y, hi.z);
        }
        for (let r = 0; r < run.length - 1; r++) {
          const a = vb + r * 2;
          wallIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
        // emissive cap strip at night
        if (night) {
          const sb = stripGeo.vertexCount;
          for (const i of run) {
            const p = pts[i]!;
            const a = along(p, side * (offset + 0.05), height + 0.02), b = along(p, side * (offset + 0.25), height + 0.02);
            stripGeo.vertex(a.x, a.y, a.z, 0, 1, 0, 0, 0);
            stripGeo.vertex(b.x, b.y, b.z, 0, 1, 0, 1, 0);
          }
          for (let r = 0; r < run.length - 1; r++) {
            const a = sb + r * 2;
            stripGeo.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
          }
        }
      }
      run = [];
    };
    for (let i = 0; i <= n; i++) {
      const idx = i % n;
      if (i === n && !path.closed) break;
      const p = pts[idx]!;
      const ok = pred(p, idx) && !otherRoadNear(path, along(p, side * offset, 0), offset + 2);
      if (ok) run.push(idx); else flush();
      if (i === n) break;
    }
    flush();
  };
  const otherRoadNear = (self: Path, pos: THREE.Vector3, minD: number): boolean => {
    for (const other of allPaths) {
      if (other === self) continue;
      for (let k = 0; k < other.points.length; k += 2) {
        const q = other.points[k]!;
        if ((q.x - pos.x) ** 2 + (q.z - pos.z) ** 2 < (hw + 3) ** 2) return true;
      }
    }
    // own path folding back (hairpins)
    const near = index.nearest(pos.x, pos.z, 2);
    return near.d < minD - 1.5;
  };
  if (night) {
    for (const path of allPaths) for (const side of [1, -1]) addWallRun(path, side, hw + 3.5, 0.95, () => true);
  } else {
    // guard rails on the outside of fast corners and along the cliff side
    for (const path of allPaths) for (const side of [1, -1]) addWallRun(path, side, hw + 6, 0.8, (p) => Math.sign(p.curv) === -side && Math.abs(p.curv) > 1 / 400);
  }
  if (barrierGeo.vertexCount) {
    const mesh = new THREE.Mesh(barrierGeo.build(), night ? pbr(concrete, { color: 0x9aa0a8 }) : pbr(metal, { color: 0xb8bcc4 }));
    mesh.castShadow = !night;
    mesh.receiveShadow = true;
    group.add(mesh);
    phys.addTrimesh(new Float32Array(wallVerts), new Uint32Array(wallIdx), 'road', GROUP_WALL);
  }
  if (stripGeo.vertexCount) group.add(new THREE.Mesh(stripGeo.build(), emissiveMaterial(0x29e0ff, 2.2)));

  // ---------------------------------------------------------------- terrain / ground
  let groundHeight: (x: number, z: number) => number;
  const { minX, maxX, minZ, maxZ } = track.bounds;
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  if (!night) {
    // sea direction: from centre toward the seaside branch midpoint
    const sb = track.branches[0]!.path.points;
    const mid = sb[Math.floor(sb.length / 2)]!;
    let sdx = mid.x - cx, sdz = mid.z - cz;
    const sl = Math.hypot(sdx, sdz);
    sdx /= sl; sdz /= sl;
    let maxProj = -Infinity;
    for (const p of allPaths) for (const q of p.points) maxProj = Math.max(maxProj, (q.x - cx) * sdx + (q.z - cz) * sdz);
    const coast = maxProj + 55;
    const natural = (x: number, z: number) => {
      const hills = 26 + fbm2(x * 0.004, z * 0.004, 5) * 22 + fbm2(x * 0.02, z * 0.02, 3) * 3;
      const cd = (x - cx) * sdx + (z - cz) * sdz - coast;
      const cliff = smoothstep(-30, 25, cd);
      return lerp(hills, -14, cliff);
    };
    const roadInfluence = (x: number, z: number): { h: number; w: number } => {
      const { p, d } = index.nearest(x, z, 5);
      if (!p) return { h: 0, w: 0 };
      const lat = (x - p.x) * p.nx + (z - p.z) * p.nz;
      const h = p.y + Math.sin(p.bank) * clamp(lat, -hw, hw) - 0.18;
      const w = 1 - smoothstep(hw + 1.5, hw + 55, d);
      return { h, w };
    };
    groundHeight = (x, z) => {
      const r = roadInfluence(x, z);
      return lerp(natural(x, z), r.h, r.w);
    };
    const margin = 420;
    const res = preset.terrainRes;
    const x0 = minX - margin, x1 = maxX + margin, z0 = minZ - margin, z1 = maxZ + margin;
    const nx = Math.ceil((x1 - x0) / res), nz = Math.ceil((z1 - z0) / res);
    const tg = new GeoBuilder();
    tg.extra.splat = { size: 3, data: [] };
    const H: number[] = new Array((nx + 1) * (nz + 1));
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) H[j * (nx + 1) + i] = groundHeight(x0 + i * res, z0 + j * res);
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const x = x0 + i * res, z = z0 + j * res;
      const h = H[j * (nx + 1) + i]!;
      const hl = H[j * (nx + 1) + Math.max(0, i - 1)]!, hr = H[j * (nx + 1) + Math.min(nx, i + 1)]!;
      const hd = H[Math.max(0, j - 1) * (nx + 1) + i]!, hu = H[Math.min(nz, j + 1) * (nx + 1) + i]!;
      const n = new THREE.Vector3(hl - hr, 2 * res, hd - hu).normalize();
      tg.vertex(x, h, z, n.x, n.y, n.z, i, j);
      const slope = 1 - n.y;
      const cd = (x - cx) * sdx + (z - cz) * sdz - coast;
      const { d } = index.nearest(x, z, 2);
      let rockW = smoothstep(0.12, 0.3, slope);
      let sandW = Math.max(smoothstep(-70, -20, cd) * (1 - smoothstep(10, 40, cd)), h < 3 ? 1 : 0, d < hw + 7 ? smoothstep(hw + 7, hw + 2, d) * 0.6 : 0);
      sandW *= 1 - rockW;
      rockW = Math.max(rockW, h < -2 ? 0.7 : 0);
      const grassW = Math.max(0, 1 - rockW - sandW);
      const sum = grassW + sandW + rockW || 1;
      tg.extra.splat.data.push(grassW / sum, sandW / sum, rockW / sum);
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      tg.idx.push(a, c, b, b, c, d);
    }
    const terrain = new THREE.Mesh(tg.build(), terrainMaterial(grass!, sand!, rock!));
    terrain.receiveShadow = true;
    group.add(terrain);
    // physics: coarser grid
    const pres = 5;
    const pnx = Math.ceil((x1 - x0) / pres), pnz = Math.ceil((z1 - z0) / pres);
    const pv = new Float32Array((pnx + 1) * (pnz + 1) * 3);
    for (let j = 0; j <= pnz; j++) for (let i = 0; i <= pnx; i++) {
      const k = (j * (pnx + 1) + i) * 3;
      const x = x0 + i * pres, z = z0 + j * pres;
      pv[k] = x; pv[k + 1] = groundHeight(x, z) - 0.05; pv[k + 2] = z;
    }
    const pi = new Uint32Array(pnx * pnz * 6);
    let q = 0;
    for (let j = 0; j < pnz; j++) for (let i = 0; i < pnx; i++) {
      const a = j * (pnx + 1) + i, b = a + 1, c = a + pnx + 1, d = c + 1;
      pi[q++] = a; pi[q++] = c; pi[q++] = b; pi[q++] = b; pi[q++] = c; pi[q++] = d;
    }
    const tc = phys.world.createCollider(R().ColliderDesc.trimesh(pv, pi).setCollisionGroups(GROUP_GROUND).setFriction(0.8));
    phys.setSurface(tc, 'grass');
    // sea
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000, 1, 1), seaMaterial());
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(cx, 0, cz);
    group.add(sea);
  } else {
    groundHeight = (x, z) => {
      const { p, d } = index.nearest(x, z, 2);
      return p && d < hw + 1 ? p.y : 0.15;
    };
    // city ground: sidewalks (raised 15 cm) + plaza concrete
    const size = Math.max(maxX - minX, maxZ - minZ) + 900;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size, 1, 1), pbr(concrete, { color: 0x6c7078 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(cx, 0.12, cz);
    ground.receiveShadow = true;
    // world-scale UVs on the plane
    const uvA = ground.geometry.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uvA.count; i++) uvA.setXY(i, uvA.getX(i) * size / 5, uvA.getY(i) * size / 5);
    group.add(ground);
    const gc = phys.world.createCollider(R().ColliderDesc.cuboid(size / 2, 0.5, size / 2).setTranslation(cx, 0.12 - 0.5, cz).setCollisionGroups(GROUP_GROUND));
    phys.setSurface(gc, 'road');
  }

  // ---------------------------------------------------------------- modulo gates
  const gates: GateVisual[] = [];
  for (const g of track.gates) {
    const color = night ? 0xff2bd6 : 0xff7a1f;
    const mk = (p: PathPoint) => {
      const w = track.def.width + 2;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, 3.2), holoMaterial(color));
      mesh.position.set(p.x, p.y + 1.6, p.z);
      mesh.rotation.y = Math.atan2(p.tx, p.tz);
      mesh.renderOrder = 10;
      group.add(mesh);
      const coll = phys.world.createCollider(
        R().ColliderDesc.cuboid(w / 2, 2, 0.4).setTranslation(p.x, p.y + 1.5, p.z).setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(p.tx, p.tz))).setCollisionGroups(GROUP_WALL).setFriction(0.05),
      );
      return { mesh, coll };
    };
    const bb = g.branchBarriers.map(mk), mb = g.mainBarriers.map(mk);
    gates.push({ branchId: g.branch.def.id, branchBlock: bb.map((x) => x.mesh), mainBlock: mb.map((x) => x.mesh), branchColliders: bb.map((x) => x.coll), mainColliders: mb.map((x) => x.coll) });
  }

  // ---------------------------------------------------------------- props
  const lampPositions: THREE.Vector3[] = [];
  const tiles: { lod0: THREE.Object3D[]; lod1: THREE.Object3D[]; center: THREE.Vector3 }[] = [];
  const placeInstanced = async (id: string, transforms: THREE.Matrix4[], castShadow: boolean) => {
    if (!transforms.length) return;
    const model = await loadModel(id, progress);
    // group transforms into 150 m tiles for culling + LOD switching
    const byTile = new Map<string, THREE.Matrix4[]>();
    for (const m of transforms) {
      tmpP.setFromMatrixPosition(m);
      const k = `${Math.floor(tmpP.x / 150)},${Math.floor(tmpP.z / 150)}`;
      (byTile.get(k) ?? byTile.set(k, []).get(k)!).push(m);
    }
    for (const list of byTile.values()) {
      const center = new THREE.Vector3();
      for (const m of list) center.add(tmpP.setFromMatrixPosition(m));
      center.divideScalar(list.length);
      const tile = { lod0: [] as THREE.Object3D[], lod1: [] as THREE.Object3D[], center };
      model.lod0.forEach((src, k) => {
        const mat = src.material as THREE.MeshStandardMaterial;
        const mk = (geo: THREE.BufferGeometry) => {
          const im = new THREE.InstancedMesh(geo, mat, list.length);
          list.forEach((m, i) => im.setMatrixAt(i, m));
          im.castShadow = castShadow;
          im.receiveShadow = true;
          im.computeBoundingSphere();
          group.add(im);
          return im;
        };
        tile.lod0.push(mk(src.geometry));
        const g1 = model.lod1[k];
        if (g1) tile.lod1.push(mk(g1));
      });
      tiles.push(tile);
    }
  };

  if (!night) {
    // trees on gentle grass slopes, rocks along the shore
    const trees: THREE.Matrix4[] = [], rocks: THREE.Matrix4[] = [];
    const want = Math.round(170 * preset.propDensity);
    let tries = 0;
    while (trees.length < want && tries++ < 6000) {
      const x = lerp(minX - 250, maxX + 250, random()), z = lerp(minZ - 250, maxZ + 250, random());
      const { d } = index.nearest(x, z, 3);
      if (d < hw + 16) continue;
      const h = groundHeight(x, z);
      if (h < 4) continue;
      const slope = Math.abs(groundHeight(x + 3, z) - h) + Math.abs(groundHeight(x, z + 3) - h);
      if (slope > 2.2) continue;
      const s = 0.8 + random() * 0.6;
      trees.push(tmpM.compose(tmpP.set(x, h - 0.2, z), tmpQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), random() * 6.28), tmpS.set(s, s, s)).clone());
    }
    tries = 0;
    const wantRocks = Math.round(110 * preset.propDensity);
    while (rocks.length < wantRocks && tries++ < 8000) {
      const x = lerp(minX - 350, maxX + 350, random()), z = lerp(minZ - 350, maxZ + 350, random());
      const h = groundHeight(x, z);
      if (h > 6 || h < -6) continue;
      const { d } = index.nearest(x, z, 3);
      if (d < hw + 12) continue;
      const s = 1.2 + random() * 2.4;
      rocks.push(tmpM.compose(tmpP.set(x, h - 0.6, z), tmpQ.setFromEuler(new THREE.Euler(random() * 0.3, random() * 6.28, random() * 0.3)), tmpS.set(s, s * (0.7 + random() * 0.5), s)).clone());
    }
    await placeInstanced('tree', trees, true);
    await placeInstanced('rocks', rocks, true);
    // lighthouse landmark at the "Faro" corner (outside)
    const faro = track.main.points[Math.floor(track.main.points.length * 0.17)]!;
    const lh = new THREE.Group();
    const stripes = 6;
    for (let k = 0; k < stripes; k++) {
      const r0 = lerp(3.2, 2.2, k / stripes), r1 = lerp(3.2, 2.2, (k + 1) / stripes);
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, 4, 28), new THREE.MeshStandardMaterial({ color: k % 2 ? 0xb8282a : 0xf2efe8, roughness: 0.6 }));
      seg.position.y = 2 + k * 4;
      seg.castShadow = true;
      lh.add(seg);
    }
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 2.2, 20), emissiveMaterial(0xfff1c4, 6));
    lamp.position.y = stripes * 4 + 1.1;
    lh.add(lamp);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(2.4, 2.2, 20), new THREE.MeshStandardMaterial({ color: 0x1f2328, roughness: 0.4, metalness: 0.6 }));
    cap.position.y = stripes * 4 + 3.3;
    lh.add(cap);
    const off = -(hw + 38);
    const lp = along(faro, off);
    lh.position.set(lp.x, groundHeight(lp.x, lp.z) - 0.5, lp.z);
    group.add(lh);
    // grandstand along the start straight (right side)
    const gs = new GeoBuilder();
    const p0 = track.main.points[Math.floor(track.main.points.length * 0.04)]!;
    const yaw = Math.atan2(p0.tx, p0.tz);
    for (let row = 0; row < 6; row++) {
      const c = along(p0, -(hw + 9 + row * 1.2), 0.5 + row * 0.7);
      gs.box(c, new THREE.Vector3(1.2, 1 + row * 1.4, 70), yaw, 2);
    }
    const stand = new THREE.Mesh(gs.build(), pbr(concrete, { color: 0xc9c4bb }));
    stand.castShadow = stand.receiveShadow = true;
    group.add(stand);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(9, 0.3, 72), new THREE.MeshStandardMaterial({ color: 0xff4d1f, roughness: 0.5, metalness: 0.2 }));
    const rp = along(p0, -(hw + 12), 10.5);
    roof.position.copy(rp);
    roof.rotation.y = yaw;
    roof.castShadow = true;
    group.add(roof);
  } else {
    // buildings: merged per 200 m tile, facade texture with emissive windows
    const facadeMat = nightFacadeMaterial(facade!, 12);
    const byTile = new Map<string, GeoBuilder>();
    const signs = new Map<number, GeoBuilder>();
    const placed: { x: number; z: number; r: number }[] = [];
    const tileOf = (x: number, z: number) => {
      const k = `${Math.floor(x / 200)},${Math.floor(z / 200)}`;
      let g = byTile.get(k);
      if (!g) byTile.set(k, (g = new GeoBuilder()));
      return g;
    };
    const signColors = [0xff2bd6, 0x29e0ff, 0xffb347, 0x7cff6b];
    for (const path of allPaths) {
      for (let i = 0; i < path.points.length; i += 9) {
        const p = path.points[i]!;
        for (const side of [1, -1]) {
          const w = 16 + random() * 14, d = 16 + random() * 14;
          const off = hw + 3.5 + 4 + d / 2 + random() * 4;
          const c = along(p, side * off);
          const rad = Math.hypot(w, d) / 2;
          const near = index.nearest(c.x, c.z, 3);
          if (near.d < hw + 6 + rad * 0.75) continue;
          if (placed.some((q) => Math.hypot(q.x - c.x, q.z - c.z) < q.r + rad * 0.8)) continue;
          placed.push({ x: c.x, z: c.z, r: rad });
          const h = 14 + Math.pow(random(), 1.8) * 70;
          const yaw = Math.atan2(p.tx, p.tz);
          tileOf(c.x, c.z).box(new THREE.Vector3(c.x, h / 2, c.z), new THREE.Vector3(w, h, d), yaw, 12, [random(), 0.25 + random() * 0.5, random()]);
          // neon sign on the face toward the road
          if (random() < 0.55) {
            const col = signColors[Math.floor(random() * signColors.length)]!;
            const sg = signs.get(col) ?? signs.set(col, new GeoBuilder()).get(col)!;
            const face = along(p, side * (off - d / 2 - 0.3), 6 + random() * Math.min(20, h - 10));
            const vertical = random() < 0.5;
            sg.box(face, vertical ? new THREE.Vector3(1.6, 7 + random() * 6, 0.3) : new THREE.Vector3(6 + random() * 6, 1.4, 0.3), yaw, 1);
          }
        }
      }
    }
    for (const g of byTile.values()) {
      const m = new THREE.Mesh(g.build(true), facadeMat);
      m.castShadow = false;
      m.receiveShadow = true;
      group.add(m);
    }
    for (const [col, g] of signs) group.add(new THREE.Mesh(g.build(), emissiveMaterial(col, 4.5)));

    // street lamps (Poly Haven model), every ~34 m alternating sides
    const lamps: THREE.Matrix4[] = [];
    for (const path of allPaths) {
      for (let i = 0; i < path.points.length; i += 17) {
        const p = path.points[i]!;
        const side = (i / 17) % 2 ? 1 : -1;
        const pos = along(p, side * (hw + 2.4), 0.12);
        if (otherRoadNear(path, pos, hw + 2.4)) continue;
        const yaw = Math.atan2(p.tx, p.tz) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
        lamps.push(tmpM.compose(pos, tmpQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), tmpS.set(1.6, 1.6, 1.6)).clone());
        lampPositions.push(pos.clone().add(new THREE.Vector3(0, 5.2, 0)));
      }
    }
    await placeInstanced('lamp', lamps, false);
    // glowing lamp heads (bloom)
    const head = new THREE.InstancedMesh(new THREE.SphereGeometry(0.28, 10, 8), emissiveMaterial(0xffc27a, 12), lampPositions.length);
    lampPositions.forEach((p, i) => head.setMatrixAt(i, tmpM.makeTranslation(p.x, p.y, p.z)));
    group.add(head);

    // underpass tunnel structure over the underpass branch (away from the main road)
    const tb = track.branches.find((b) => b.def.tunnel);
    if (tb) {
      const tg = new GeoBuilder();
      const lg = new GeoBuilder();
      for (let i = 0; i < tb.path.points.length; i += 4) {
        const p = tb.path.points[i]!;
        if (index.nearest(p.x, p.z, 1).d < 0.5) {
          // only where the branch is clear of the main road
          let mind = Infinity;
          for (let k = 0; k < track.main.points.length; k += 2) {
            const q = track.main.points[k]!;
            mind = Math.min(mind, Math.hypot(q.x - p.x, q.z - p.z));
          }
          if (mind < track.def.width * 1.6) continue;
        }
        const yaw = Math.atan2(p.tx, p.tz);
        tg.box(along(p, hw + 1, 3.2), new THREE.Vector3(1.2, 6.4, 7.6), yaw, 3);
        tg.box(along(p, -hw - 1, 3.2), new THREE.Vector3(1.2, 6.4, 7.6), yaw, 3);
        tg.box(along(p, 0, 6.8), new THREE.Vector3(track.def.width + 3.4, 0.8, 7.6), yaw, 3);
        lg.box(along(p, 0, 6.35), new THREE.Vector3(track.def.width * 0.8, 0.1, 0.4), yaw, 1);
      }
      if (tg.vertexCount) {
        const tm = new THREE.Mesh(tg.build(), pbr(concrete, { color: 0x50545c }));
        tm.receiveShadow = true;
        group.add(tm);
        group.add(new THREE.Mesh(lg.build(), emissiveMaterial(0x29e0ff, 5)));
      }
    }
  }

  // ---------------------------------------------------------------- update (LOD)
  const lodDist = 140;
  const update = (camera: THREE.Camera) => {
    const cp = camera.position;
    for (const t of tiles) {
      const near = t.center.distanceTo(cp) < lodDist;
      for (const o of t.lod0) o.visible = near;
      for (const o of t.lod1) o.visible = !near;
    }
  };

  const onRoad = (x: number, z: number) => index.nearest(x, z, 1).d < hw + 1.6;

  return {
    group,
    gates,
    startLights,
    lampPositions,
    groundHeight,
    onRoad,
    update,
    dispose() {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      for (const d of disposables) d.dispose();
    },
  };
}
