/**
 * Procedural hero car: "Modulo GT-R1", a fictional, unbadged front-engine GT coupé.
 * Body is lofted from cross-sections along Z; arches are cut by projecting
 * vertices onto arch circles; glass is split by section region.
 * Local frame: +Z forward, +X left, Y up, y=0 at the ground.
 */
import * as THREE from 'three/webgpu';
import { clamp, lerp, smoothstep } from '../core/math.ts';
import { color, uniform } from 'three/tsl';
import { emissiveMaterial, paintMaterial } from './materials.ts';

export interface Livery { name: string; paint: number; accent: number; rim: number }

export const LIVERIES: Livery[] = [
  { name: 'Sunset Orange', paint: 0xff5a1f, accent: 0x15171c, rim: 0x2a2d33 },
  { name: 'Midnight Blue', paint: 0x14306e, accent: 0xd8dde4, rim: 0xb9bec6 },
  { name: 'Racing White', paint: 0xe9ebee, accent: 0xff4d1f, rim: 0x1d1f24 },
  { name: 'Graphite', paint: 0x2b2e34, accent: 0xffc23a, rim: 0x8d939b },
  { name: 'Verde Costa', paint: 0x0f5a48, accent: 0xe8e1cf, rim: 0xc8b07a },
  { name: 'Magenta Volt', paint: 0x9a1458, accent: 0x29e0ff, rim: 0x202329 },
];

export const CAR_DIMS = {
  length: 4.52,
  width: 1.96,
  wheelRadius: 0.34,
  wheelBaseFront: 1.36,
  wheelBaseRear: -1.32,
  trackHalf: 0.8,
};

const L = CAR_DIMS.length / 2;
const WF = CAR_DIMS.wheelBaseFront, WR = CAR_DIMS.wheelBaseRear;
const ARCH_R = 0.395;
const ARCH_CY = 0.345;
/** Fender bulges over each axle (raises the outer shoulder only). */
const fender = (z: number) => 0.075 * Math.exp(-(((z - WF) / 0.5) ** 2)) + 0.06 * Math.exp(-(((z - WR) / 0.55) ** 2));

// --- body profile as functions of z -----------------------------------------
const halfWidth = (z: number) => {
  // plan-view rounding of nose and tail (elliptical taper over the last ~0.55 m)
  const nz = Math.max(0, (z - (L - 0.55)) / 0.55);
  const tz = Math.max(0, (-L + 0.45 - z) / 0.45);
  const nose = 0.8 + 0.2 * Math.sqrt(Math.max(0, 1 - nz * nz));
  const tail = 0.86 + 0.14 * Math.sqrt(Math.max(0, 1 - tz * tz));
  const haunch = Math.exp(-(((z - WR) / 0.55) ** 2)) * 0.035;
  return 0.93 * Math.min(nose, tail) + haunch;
};
const bottom = (z: number) => 0.27 + smoothstep(L - 0.7, L, z) ** 2 * 0.1 + smoothstep(-L + 0.5, -L, z) * 0.12;
const shoulder = (z: number) => {
  const front = lerp(0.62, 0.79, smoothstep(L, 0.9, z)); // hood slopes down to the nose
  const rear = lerp(0.88, 0.82, smoothstep(-0.6, -L, z)); // ducktail rises then tucks
  return z > 0 ? front : Math.max(rear, 0.8) + smoothstep(-L + 0.35, -L + 0.05, z) * -0.06;
};
/** 0 outside cabin → 1 under full roof. */
const cabin = (z: number) => smoothstep(0.95, 0.22, z) * smoothstep(-1.75, -0.55, z);
const roofH = (z: number) => 1.24 - ((z + 0.15) / 1.2) ** 2 * 0.05;

function section(z: number): { x: number; y: number }[] {
  const hw = halfWidth(z), b = bottom(z), sh = shoulder(z), c = cabin(z);
  const deck = sh + 0.035;
  const top = lerp(deck, roofH(z), c);
  const mid = lerp(b, sh, 0.45);
  // left half, bottom-centre → roof-centre
  const knots = [
    { x: 0, y: b },
    { x: hw * 0.86, y: b },
    { x: hw * 0.985, y: b + 0.1 },
    { x: hw, y: mid + fender(z) * 0.4 },
    { x: hw * 0.975, y: sh - 0.05 + fender(z) },
    { x: hw * 0.9, y: sh + fender(z) * 0.8 },
    { x: lerp(hw * 0.86, hw * 0.78, c), y: lerp(sh + 0.02, sh + 0.03, c) }, // glass base
    { x: lerp(hw * 0.5, 0.6, c), y: top - lerp(0.004, 0.035, c) }, // roof edge
    { x: 0, y: top },
  ];
  // Catmull-Rom subdivide (4 per span) for smooth sections
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < knots.length - 1; i++) {
    const p0 = knots[Math.max(0, i - 1)]!, p1 = knots[i]!, p2 = knots[i + 1]!, p3 = knots[Math.min(knots.length - 1, i + 2)]!;
    for (let s = 0; s < 4; s++) {
      const t = s / 4, t2 = t * t, t3 = t2 * t;
      const f = (a: number, bb: number, cc: number, d: number) => 0.5 * (2 * bb + (-a + cc) * t + (2 * a - 5 * bb + 4 * cc - d) * t2 + (-a + 3 * bb - 3 * cc + d) * t3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  out.push(knots[knots.length - 1]!);
  return out; // 33 points
}
const GLASS_FROM = 6 * 4, GLASS_TO = 7 * 4; // section indices of glass band (side windows)

function cutArch(x: number, y: number, z: number, hw: number): { y: number; z: number } {
  if (Math.abs(x) < hw * 0.6) return { y, z };
  for (const wz of [WF, WR]) {
    const dz = z - wz;
    if (Math.abs(dz) < ARCH_R) {
      // Lift everything below the arch line onto it: the side skin opens into a
      // proper wheel arch and the collapsed strip has zero area.
      const ya = ARCH_CY + Math.sqrt(ARCH_R * ARCH_R - dz * dz);
      if (y < ya) return { y: ya, z };
    }
  }
  return { y, z };
}

function buildBody(): { body: THREE.BufferGeometry; glass: THREE.BufferGeometry } {
  const rings = 96;
  const zs: number[] = [];
  for (let i = 0; i <= rings; i++) {
    // cluster rings near the ends for rounder nose/tail
    const t = i / rings;
    zs.push(-L + (1 - Math.cos(t * Math.PI)) / 2 * (2 * L));
  }
  const secN = section(0).length; // points per half
  const perRing = secN * 2 - 1; // mirrored, sharing the centre-bottom? keep both centres
  const pos: number[] = [];
  const ringPts: { x: number; y: number; z: number }[][] = [];
  for (const z of zs) {
    const half = section(z);
    const hw = halfWidth(z);
    const ring: { x: number; y: number; z: number }[] = [];
    // right side reversed (roof → bottom), then left side (bottom → roof) — closed loop
    for (let k = half.length - 1; k >= 1; k--) {
      const p = half[k]!;
      const a = cutArch(-p.x, p.y, z, hw);
      ring.push({ x: -p.x, y: a.y, z: a.z });
    }
    for (let k = 0; k < half.length; k++) {
      const p = half[k]!;
      const a = cutArch(p.x, p.y, z, hw);
      ring.push({ x: p.x, y: a.y, z: a.z });
    }
    ringPts.push(ring);
  }
  void perRing; void pos;
  const n = ringPts[0]!.length;
  const bodyB = { p: [] as number[], i: [] as number[] };
  const glassB = { p: [] as number[], i: [] as number[] };
  // vertex grid (shared) then route faces to body/glass by section index
  const grid: number[] = [];
  for (const ring of ringPts) for (const v of ring) grid.push(v.x, v.y, v.z);
  const isGlassCol = (k: number, z: number) => {
    // map ring index k to half-section index
    const half = k >= secN - 1 ? k - (secN - 1) : secN - 1 - k;
    const c = cabin(z);
    if (half >= GLASS_FROM && half < GLASS_TO && c > 0.25) return true;
    // windscreen and rear screen: roof band where cabin is ramping
    if (half >= GLASS_TO && c > 0.08 && c < 0.93) return true;
    return false;
  };
  for (let r = 0; r < rings; r++) {
    const zc = (zs[r]! + zs[r + 1]!) / 2;
    for (let k = 0; k < n - 1; k++) {
      const a = r * n + k, b = a + 1, c = a + n, d = c + 1;
      const tgt = isGlassCol(k, zc) && isGlassCol(k + 1, zc) ? glassB : bodyB;
      tgt.i.push(a, c, b, b, c, d);
    }
  }
  // end caps (nose / tail): fan to ring centroid
  const cap = (r: number, flip: boolean) => {
    const ring = ringPts[r]!;
    const cx = 0, cy = ring.reduce((s, v) => s + v.y, 0) / ring.length, cz = ring[0]!.z;
    const ci = grid.length / 3;
    grid.push(cx, cy, cz);
    for (let k = 0; k < n - 1; k++) {
      const a = r * n + k, b = a + 1;
      if (flip) bodyB.i.push(ci, a, b); else bodyB.i.push(ci, b, a);
    }
  };
  cap(0, false);
  cap(rings, true);
  const mk = (idx: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(grid, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  const body = mk(bodyB.i);
  const glass = mk(glassB.i);
  // winding check: normals should point away from the centre line
  const pa = body.getAttribute('position'), na = body.getAttribute('normal');
  let dotSum = 0;
  for (let i = 0; i < pa.count; i += 37) dotSum += na.getX(i) * pa.getX(i) + na.getY(i) * (pa.getY(i) - 0.6);
  if (dotSum < 0) {
    for (const g of [body, glass]) {
      const ix = g.getIndex()!;
      for (let i = 0; i < ix.count; i += 3) { const t = ix.getX(i + 1); ix.setX(i + 1, ix.getX(i + 2)); ix.setX(i + 2, t); }
      g.computeVertexNormals();
    }
  }
  return { body, glass };
}

function buildWheel(rimMat: THREE.Material, tyreMat: THREE.Material, discMat: THREE.Material, caliperMat: THREE.Material, left: boolean): { spin: THREE.Group; root: THREE.Group } {
  const r = CAR_DIMS.wheelRadius, w = 0.26;
  const root = new THREE.Group();
  const spin = new THREE.Group();
  root.add(spin);
  // tyre: lathe of a rounded profile around the axle (lathe axis = Y, rotate to X)
  const prof: THREE.Vector2[] = [];
  const rimR = r * 0.66;
  const steps = 10;
  prof.push(new THREE.Vector2(rimR, -w / 2));
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI / 2 + (i / steps) * Math.PI;
    prof.push(new THREE.Vector2(r - 0.045 + Math.cos(a) * 0.045, Math.sin(a) * (w / 2 - 0.01)));
  }
  prof.push(new THREE.Vector2(rimR, w / 2));
  const tyre = new THREE.Mesh(new THREE.LatheGeometry(prof.reverse(), 40), tyreMat);
  tyre.rotation.z = Math.PI / 2;
  tyre.castShadow = true;
  spin.add(tyre);
  // rim barrel + face
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(rimR, rimR, w * 0.9, 32, 1, true), rimMat);
  barrel.rotation.z = Math.PI / 2;
  spin.add(barrel);
  const faceX = (left ? 1 : -1) * w * 0.38;
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.05, 16), rimMat);
  hub.rotation.z = Math.PI / 2;
  hub.position.x = faceX;
  spin.add(hub);
  const spokeGeo = new THREE.BoxGeometry(0.03, rimR * 0.9, 0.055);
  spokeGeo.translate(0, rimR * 0.5, 0);
  for (let k = 0; k < 10; k++) {
    const spoke = new THREE.Mesh(spokeGeo, rimMat);
    spoke.position.x = faceX - (left ? 0.01 : -0.01);
    spoke.rotation.x = (k / 10) * Math.PI * 2 + (k % 2 ? 0.12 : -0.12);
    spoke.castShadow = true;
    spin.add(spoke);
  }
  const lip = new THREE.Mesh(new THREE.TorusGeometry(rimR, 0.012, 6, 40), rimMat);
  lip.rotation.y = Math.PI / 2;
  lip.position.x = faceX;
  spin.add(lip);
  // brake disc + caliper (do not spin the caliper)
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.56, r * 0.56, 0.028, 32), discMat);
  disc.rotation.z = Math.PI / 2;
  disc.position.x = (left ? 1 : -1) * 0.02;
  spin.add(disc);
  const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.15, 0.1), caliperMat);
  caliper.position.set((left ? 1 : -1) * 0.05, 0.09, -0.12);
  root.add(caliper);
  return { spin, root };
}

export interface CarModel {
  root: THREE.Group;
  wheels: { root: THREE.Group; spin: THREE.Group }[];
  brakeLights: THREE.MeshStandardNodeMaterial;
  headLights: THREE.MeshStandardNodeMaterial;
  exhausts: THREE.Vector3[];
  setLivery(l: Livery): void;
  setBraking(on: boolean): void;
}

let sharedBody: { body: THREE.BufferGeometry; glass: THREE.BufferGeometry } | null = null;

export function createCarModel(livery: Livery): CarModel {
  sharedBody ??= buildBody();
  const root = new THREE.Group();
  const paint = paintMaterial(livery.paint);
  const accent = new THREE.MeshPhysicalMaterial({ color: livery.accent, roughness: 0.35, metalness: 0.3, clearcoat: 0.6 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x07090c, roughness: 0.06, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.3 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x0c0d10, roughness: 0.55, metalness: 0.2 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.12, metalness: 1 });
  const rimMat = new THREE.MeshStandardMaterial({ color: livery.rim, roughness: 0.28, metalness: 1 });
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.88, metalness: 0 });
  const discMat = new THREE.MeshStandardMaterial({ color: 0x55585e, roughness: 0.35, metalness: 1 });
  const head = emissiveMaterial(0xf4f7ff, 5);
  const brakeLevel = uniform(1.4);
  const brake = new THREE.MeshStandardNodeMaterial({ color: 0x100000, roughness: 0.3, metalness: 0 });
  brake.emissiveNode = color(0xff1a12).mul(brakeLevel);

  const body = new THREE.Mesh(sharedBody.body, paint);
  body.castShadow = true;
  body.receiveShadow = true;
  root.add(body);
  const glassMesh = new THREE.Mesh(sharedBody.glass, glass);
  root.add(glassMesh);

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, shadow = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = shadow;
    root.add(m);
    return m;
  };
  // splitter, side skirts, diffuser, wheel wells
  add(new THREE.BoxGeometry(1.22, 0.035, 0.34), trim, 0, 0.3, L - 0.36);
  add(new THREE.BoxGeometry(1.18, 0.02, 0.05), accent, 0, 0.285, L - 0.2);
  for (const s of [1, -1]) add(new THREE.BoxGeometry(0.05, 0.06, 1.7), trim, s * 0.83, 0.285, (WF + WR) / 2);
  add(new THREE.BoxGeometry(1.3, 0.14, 0.38), trim, 0, 0.36, -L + 0.26, 0, 0.35);
  for (let k = -2; k <= 2; k++) add(new THREE.BoxGeometry(0.015, 0.14, 0.38), trim, k * 0.25, 0.34, -L + 0.26, 0, 0.35);
  for (const wz of [WF, WR]) for (const s of [1, -1]) {
    const well = new THREE.Mesh(new THREE.CylinderGeometry(ARCH_R - 0.01, ARCH_R - 0.01, 0.42, 24, 1, true, 0, Math.PI), trim);
    well.material = trim;
    well.rotation.set(0, 0, Math.PI / 2);
    well.position.set(s * 0.72, ARCH_CY, wz);
    (well.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    root.add(well);
  }
  // front face: lower intake + slim LED headlight blades set into the nose
  add(new THREE.BoxGeometry(0.86, 0.11, 0.06), trim, 0, 0.42, L - 0.06);
  for (const s of [1, -1]) {
    add(new THREE.BoxGeometry(0.34, 0.11, 0.06), trim, s * 0.5, 0.5, L - 0.06, s * -0.28, 0, 0, false);
    add(new THREE.BoxGeometry(0.3, 0.035, 0.07), head, s * 0.5, 0.52, L - 0.05, s * -0.28, 0, 0, false);
    add(new THREE.BoxGeometry(0.16, 0.025, 0.07), head, s * 0.62, 0.48, L - 0.1, s * -0.28, 0, 0, false);
  }
  // tail: light bar + quad round lamps + exhausts
  add(new THREE.BoxGeometry(1.55, 0.035, 0.04), brake, 0, 0.8, -L + 0.07, 0, 0, 0, false);
  for (const s of [1, -1]) for (const o of [0.48, 0.7]) {
    add(new THREE.CylinderGeometry(0.065, 0.065, 0.05, 20), brake, s * o, 0.69, -L + 0.08, 0, Math.PI / 2, 0, false);
    add(new THREE.TorusGeometry(0.068, 0.012, 6, 20), chrome, s * o, 0.69, -L + 0.105, 0, 0, 0, false);
  }
  const exhausts: THREE.Vector3[] = [];
  for (const s of [1, -1]) {
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 16, 1, true), chrome, s * 0.42, 0.3, -L + 0.08, 0, Math.PI / 2);
    exhausts.push(new THREE.Vector3(s * 0.42, 0.3, -L));
  }
  // mirrors
  for (const s of [1, -1]) {
    add(new THREE.BoxGeometry(0.05, 0.04, 0.12), trim, s * 0.84, 0.86, 0.55);
    add(new THREE.BoxGeometry(0.16, 0.09, 0.11), accent, s * 0.94, 0.9, 0.53, s * 0.15);
  }
  // ducktail lip
  add(new THREE.BoxGeometry(1.5, 0.03, 0.16), accent, 0, 0.885, -L + 0.2, 0, 0.18);

  const caliper = new THREE.MeshStandardMaterial({ color: livery.accent === 0x15171c ? 0xff4d1f : livery.accent, roughness: 0.4, metalness: 0.2 });
  const wheels: CarModel['wheels'] = [];
  for (const [z, left] of [[WF, true], [WF, false], [WR, true], [WR, false]] as const) {
    const w = buildWheel(rimMat, tyreMat, discMat, caliper, left);
    w.root.position.set((left ? 1 : -1) * CAR_DIMS.trackHalf, CAR_DIMS.wheelRadius, z);
    root.add(w.root);
    wheels.push(w);
  }

  return {
    root,
    wheels,
    brakeLights: brake,
    headLights: head,
    exhausts,
    setLivery(l: Livery) {
      paint.color.setHex(l.paint);
      accent.color.setHex(l.accent);
      rimMat.color.setHex(l.rim);
      caliper.color.setHex(l.accent === 0x15171c ? 0xff4d1f : l.accent);
    },
    setBraking(on: boolean) {
      brakeLevel.value = on ? 5 : 1.4;
    },
  };
}

/** Clamp helper re-export for consumers that position wheels. */
export const clampSuspension = (v: number) => clamp(v, -0.2, 0.2);
