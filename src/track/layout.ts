/**
 * Runtime track data: main loop + modulo branches, elevation, banking, and the
 * per-lap layouts (closed polylines) used by racing logic and AI. Pure (no three).
 */
import { clamp, lerp, smoothstep } from '../core/math.ts';
import { buildCenterline, curvature, resampleOpen, type Pt } from './centerline.ts';
import type { BranchDef, TrackDef } from './defs.ts';

export interface PathPoint {
  x: number; y: number; z: number;
  tx: number; tz: number; // unit tangent (xz)
  nx: number; nz: number; // unit left normal (xz)
  bank: number; // radians, + = left side up
  curv: number; // 1/m, + = left
  s: number; // distance along this path
}

export interface Path {
  points: PathPoint[];
  length: number;
  closed: boolean;
}

export interface Branch {
  def: BranchDef;
  forkIndex: number; // on main
  mergeIndex: number; // on main
  path: Path; // open path from fork to merge
}

export interface Layout {
  key: string;
  open: string[];
  path: Path; // closed
}

export interface Gate {
  branch: Branch;
  /** Barrier positions closing the branch (when branch closed) and the main section (when branch open). */
  branchBarriers: PathPoint[];
  mainBarriers: PathPoint[];
}

export interface TrackData {
  def: TrackDef;
  main: Path;
  branches: Branch[];
  gates: Gate[];
  layouts: Map<string, Layout>;
  halfWidth: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

const SPACING = 2;

/** Periodic Catmull-Rom over (fraction, value) knots. */
export function periodicKnots(knots: [number, number][], f: number): number {
  const n = knots.length;
  f = ((f % 1) + 1) % 1;
  let i = n - 1;
  for (let k = 0; k < n; k++) if (knots[k]![0] <= f) i = k;
  const k0 = knots[(i - 1 + n) % n]!, k1 = knots[i]!, k2 = knots[(i + 1) % n]!, k3 = knots[(i + 2) % n]!;
  const span = ((k2[0] - k1[0] + 1) % 1) || 1;
  const t = (((f - k1[0]) + 1) % 1) / span;
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * k1[1] + (-k0[1] + k2[1]) * t + (2 * k0[1] - 5 * k1[1] + 4 * k2[1] - k3[1]) * t2 + (-k0[1] + 3 * k1[1] - 3 * k2[1] + k3[1]) * t3);
}

/** Compute tangents/normals/curvature/s for a polyline with heights and bank. */
export function makePath(xz: Pt[], heights: number[], closed: boolean, maxBank: number): Path {
  const n = xz.length;
  const k = closed ? curvature(xz) : xz.map(() => 0);
  if (!closed) {
    // open-path curvature via the same 3-point method, clamped ends
    for (let i = 1; i < n - 1; i++) {
      const a = xz[i - 1]!, p = xz[i]!, b = xz[i + 1]!;
      let dh = Math.atan2(b.x - p.x, b.z - p.z) - Math.atan2(p.x - a.x, p.z - a.z);
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      k[i] = dh / (Math.hypot(b.x - a.x, b.z - a.z) / 2 || 1);
    }
  }
  // smooth curvature for banking
  const ks = k.map((_, i) => {
    let sum = 0, cnt = 0;
    for (let j = -6; j <= 6; j++) {
      const idx = closed ? (i + j + n) % n : clamp(i + j, 0, n - 1);
      sum += k[idx]!; cnt++;
    }
    return sum / cnt;
  });
  const points: PathPoint[] = [];
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = xz[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!;
    const b = xz[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
    let tx = b.x - a.x, tz = b.z - a.z;
    const l = Math.hypot(tx, tz) || 1;
    tx /= l; tz /= l;
    if (i > 0) s += Math.hypot(xz[i]!.x - xz[i - 1]!.x, xz[i]!.z - xz[i - 1]!.z);
    const curv = ks[i]!;
    points.push({
      x: xz[i]!.x, y: heights[i]!, z: xz[i]!.z,
      tx, tz,
      nx: tz, nz: -tx, // left normal: heading +Z → left +X
      bank: -clamp(curv * 60, -1, 1) * maxBank,
      curv,
      s,
    });
  }
  const last = points[n - 1]!, first = points[0]!;
  const length = closed ? s + Math.hypot(first.x - last.x, first.z - last.z) : s;
  return { points, length, closed };
}

function segmentIndex(segmentAt: number[], seg: number, t: number): number {
  let a = -1, b = -1;
  segmentAt.forEach((sg, i) => {
    if (sg === seg) { if (a < 0) a = i; b = i; }
  });
  if (a < 0) throw new Error(`segment ${seg} not found`);
  return Math.round(lerp(a, b, t));
}

export function buildTrack(def: TrackDef): TrackData {
  const cl = buildCenterline(def.segments, SPACING);
  const n = cl.points.length;
  const heights = cl.points.map((_, i) => periodicKnots(def.elevation, i / n));
  const main = makePath(cl.points, heights, true, (def.maxBankDeg * Math.PI) / 180);
  const halfWidth = def.width / 2;

  const branches: Branch[] = def.branches.map((bd) => {
    const iF = segmentIndex(cl.segmentAt, bd.from[0], bd.from[1]);
    const iM = segmentIndex(cl.segmentAt, bd.to[0], bd.to[1]);
    const at = (i: number) => main.points[((i % n) + n) % n]!;
    // Cubic Hermite through fork → via… → merge, with fork/merge tangents equal to the main road's.
    const span = (iM - iF + n) % n;
    const knots: Pt[] = [{ x: at(iF).x, z: at(iF).z }];
    for (const [f, off] of bd.via) {
      const p = at(iF + Math.round(span * f));
      knots.push({ x: p.x + p.nx * off, z: p.z + p.nz * off });
    }
    knots.push({ x: at(iM).x, z: at(iM).z });
    const tangents: Pt[] = knots.map((k, i) => {
      if (i === 0 || i === knots.length - 1) {
        const p = i === 0 ? at(iF) : at(iM);
        const nb = knots[i === 0 ? 1 : i - 1]!;
        const d = Math.hypot(nb.x - k.x, nb.z - k.z);
        return { x: p.tx * d, z: p.tz * d };
      }
      const a = knots[i - 1]!, c = knots[i + 1]!;
      return { x: (c.x - a.x) / 2, z: (c.z - a.z) / 2 };
    });
    const dense: Pt[] = [];
    for (let k = 0; k < knots.length - 1; k++) {
      const p0 = knots[k]!, p1 = knots[k + 1]!, m0 = tangents[k]!, m1 = tangents[k + 1]!;
      for (let t = 0; t < 1; t += 0.01) {
        const t2 = t * t, t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
        dense.push({ x: h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x, z: h00 * p0.z + h10 * m0.z + h01 * p1.z + h11 * m1.z });
      }
    }
    dense.push(knots[knots.length - 1]!);
    const trimmed = resampleOpen(dense, SPACING);
    const hF = at(iF).y, hM = at(iM).y;
    const m = trimmed.length;
    const bh = trimmed.map((_, i) => {
      const t = i / (m - 1);
      return lerp(hF, hM, smoothstep(0, 1, t)) + (bd.dip ?? 0) * Math.sin(Math.PI * t) ** 2;
    });
    return { def: bd, forkIndex: iF, mergeIndex: iM, path: makePath(trimmed, bh, false, 0) };
  });

  // Gates: barrier positions where the two roads have separated by > road width.
  const gates: Gate[] = branches.map((b) => {
    const mainSection = sliceIndices(b.forkIndex, b.mergeIndex, n).map((i) => main.points[i]!);
    const bp = b.path.points;
    const sepIndex = (list: PathPoint[], other: PathPoint[], fromEnd: boolean) => {
      const order = fromEnd ? [...list.keys()].reverse() : [...list.keys()];
      for (const i of order) {
        const p = list[i]!;
        let min = Infinity;
        for (const q of other) min = Math.min(min, Math.hypot(p.x - q.x, p.z - q.z));
        if (min > def.width * 1.15) return i;
      }
      return fromEnd ? list.length - 3 : 2;
    };
    return {
      branch: b,
      branchBarriers: [bp[sepIndex(bp, mainSection, false)]!, bp[sepIndex(bp, mainSection, true)]!],
      mainBarriers: [mainSection[sepIndex(mainSection, bp, false)]!, mainSection[sepIndex(mainSection, bp, true)]!],
    };
  });

  // Layout variants: base + each single open branch (rules never open two at once).
  const layouts = new Map<string, Layout>();
  const addLayout = (open: Branch[]) => {
    const key = open.map((b) => b.def.id).sort().join('+') || 'base';
    const xz: Pt[] = [];
    const hs: number[] = [];
    let i = 0;
    const sorted = [...open].sort((a, b) => a.forkIndex - b.forkIndex);
    for (const br of sorted) {
      for (; i < br.forkIndex; i++) { xz.push(main.points[i]!); hs.push(main.points[i]!.y); }
      for (const p of br.path.points.slice(0, -1)) { xz.push(p); hs.push(p.y); }
      i = br.mergeIndex;
    }
    for (; i < n; i++) { xz.push(main.points[i]!); hs.push(main.points[i]!.y); }
    const path = makePath(xz.map((p) => ({ x: p.x, z: p.z })), hs, true, (def.maxBankDeg * Math.PI) / 180);
    layouts.set(key, { key, open: open.map((b) => b.def.id), path });
  };
  addLayout([]);
  for (const b of branches) addLayout([b]);

  const all = [...main.points, ...branches.flatMap((b) => b.path.points)];
  const bounds = {
    minX: Math.min(...all.map((p) => p.x)), maxX: Math.max(...all.map((p) => p.x)),
    minZ: Math.min(...all.map((p) => p.z)), maxZ: Math.max(...all.map((p) => p.z)),
  };
  return { def, main, branches, gates, layouts, halfWidth, bounds };
}

function sliceIndices(from: number, to: number, n: number): number[] {
  const out: number[] = [];
  for (let i = from; i !== to; i = (i + 1) % n) out.push(i);
  return out;
}

/** Which layout is active on a 1-based lap. */
export function layoutForLap(track: TrackData, lap: number): Layout {
  const open = track.branches.filter((b) => b.def.openOn(lap)).map((b) => b.def.id).sort();
  return track.layouts.get(open.join('+') || 'base') ?? track.layouts.get('base')!;
}

/** Nearest point index on a path, searching a window around a hint (or globally if hint < 0). */
export function nearestIndex(path: Path, x: number, z: number, hint = -1, window = 40): number {
  const pts = path.points;
  const n = pts.length;
  let best = 0, bestD = Infinity;
  if (hint < 0) {
    for (let i = 0; i < n; i++) {
      const d = (pts[i]!.x - x) ** 2 + (pts[i]!.z - z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  for (let k = -window; k <= window; k++) {
    const i = path.closed ? (hint + k + n) % n : clamp(hint + k, 0, n - 1);
    const d = (pts[i]!.x - x) ** 2 + (pts[i]!.z - z) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/** Height of road surface at lateral offset `lat` from a path point. */
export function roadHeightAt(p: PathPoint, lat: number): number {
  return p.y + Math.sin(p.bank) * lat;
}
