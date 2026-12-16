/**
 * Modular segment kit → closed centreline polyline (pure, unit-tested).
 *
 * A track is a list of segments: straights and constant-radius arcs. Two straights
 * are flagged `adjust`; their lengths are solved so the loop closes exactly
 * (headings are fixed by the arcs, so closure is a 2×2 linear system).
 */
import { lerp } from '../core/math.ts';

export type Segment =
  | { kind: 'straight'; length: number; adjust?: boolean; name?: string }
  | { kind: 'arc'; radius: number; angle: number; name?: string }; // angle in degrees, + = left

export interface Pt { x: number; z: number }

export interface Centerline {
  points: Pt[]; // uniformly resampled, closed (last != first)
  spacing: number;
  length: number;
  segmentAt: number[]; // index of source segment for each point
  adjusted: number[]; // solved straight lengths
}

const DEG = Math.PI / 180;

/** Integrate segments from origin heading +Z. Positive heading turns toward +X (left). */
function integrate(segs: Segment[], step: number): { pts: Pt[]; seg: number[]; end: Pt; heading: number } {
  const pts: Pt[] = [];
  const seg: number[] = [];
  let x = 0, z = 0, h = 0;
  segs.forEach((s, i) => {
    if (s.kind === 'straight') {
      const n = Math.max(1, Math.round(s.length / step));
      const d = s.length / n;
      for (let k = 0; k < n; k++) {
        pts.push({ x, z }); seg.push(i);
        x += Math.sin(h) * d; z += Math.cos(h) * d;
      }
    } else {
      const len = Math.abs(s.angle * DEG) * s.radius;
      const n = Math.max(2, Math.round(len / step));
      const dh = (s.angle * DEG) / n;
      const d = len / n;
      for (let k = 0; k < n; k++) {
        pts.push({ x, z }); seg.push(i);
        // midpoint heading for second-order accuracy
        const hm = h + dh / 2;
        x += Math.sin(hm) * d; z += Math.cos(hm) * d;
        h += dh;
      }
    }
  });
  return { pts, seg, end: { x, z }, heading: h };
}

/** Solve the two `adjust` straights so the loop closes. Throws if impossible. */
export function solveClosure(segs: Segment[]): Segment[] {
  const adj = segs.map((s, i) => (s.kind === 'straight' && s.adjust ? i : -1)).filter((i) => i >= 0);
  if (adj.length !== 2) throw new Error('track needs exactly two adjustable straights');
  const totalTurn = segs.reduce((a, s) => a + (s.kind === 'arc' ? s.angle : 0), 0);
  if (Math.abs(Math.abs(totalTurn) - 360) > 1e-6) throw new Error(`total turn ${totalTurn}° ≠ ±360°`);
  // Headings of the adjustable straights.
  const headingAt = (idx: number) => segs.slice(0, idx).reduce((a, s) => a + (s.kind === 'arc' ? s.angle * DEG : 0), 0);
  const [i, j] = adj as [number, number];
  const hi = headingAt(i), hj = headingAt(j);
  const zeroed = segs.map((s, k) => (k === i || k === j ? { ...s, length: 0 } : s)) as Segment[];
  const { end } = integrate(zeroed, 0.5);
  // end + a*(sin hi, cos hi) + b*(sin hj, cos hj) = 0
  const a11 = Math.sin(hi), a12 = Math.sin(hj), a21 = Math.cos(hi), a22 = Math.cos(hj);
  const det = a11 * a22 - a12 * a21;
  if (Math.abs(det) < 1e-6) throw new Error('adjustable straights are parallel');
  const a = (-end.x * a22 + end.z * a12) / det;
  const b = (-end.z * a11 + end.x * a21) / det;
  if (a < 20 || b < 20) throw new Error(`closure needs straights ${a.toFixed(1)} / ${b.toFixed(1)} m (< 20)`);
  return segs.map((s, k) => (k === i ? { ...s, length: a } : k === j ? { ...s, length: b } : s)) as Segment[];
}

/** Resample a closed polyline to uniform spacing. */
export function resampleClosed(pts: Pt[], spacing: number): { points: Pt[]; src: number[] } {
  const n = pts.length;
  const cum = [0];
  for (let i = 1; i <= n; i++) {
    const a = pts[i - 1]!, b = pts[i % n]!;
    cum.push(cum[i - 1]! + Math.hypot(b.x - a.x, b.z - a.z));
  }
  const total = cum[n]!;
  const count = Math.round(total / spacing);
  const ds = total / count;
  const out: Pt[] = [];
  const src: number[] = [];
  let j = 0;
  for (let k = 0; k < count; k++) {
    const s = k * ds;
    while (cum[j + 1]! < s) j++;
    const t = (s - cum[j]!) / (cum[j + 1]! - cum[j]! || 1);
    const a = pts[j]!, b = pts[(j + 1) % n]!;
    out.push({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) });
    src.push(j);
  }
  return { points: out, src };
}

/** Laplacian smoothing of a closed polyline (removes curvature steps at segment joins). */
export function smoothClosed(pts: Pt[], iterations: number, k = 0.5): Pt[] {
  let cur = pts.map((p) => ({ ...p }));
  const n = cur.length;
  for (let it = 0; it < iterations; it++) {
    const next = cur.map((p, i) => {
      const a = cur[(i - 1 + n) % n]!, b = cur[(i + 1) % n]!;
      return { x: p.x + k * ((a.x + b.x) / 2 - p.x), z: p.z + k * ((a.z + b.z) / 2 - p.z) };
    });
    cur = next;
  }
  return cur;
}

export function buildCenterline(segs: Segment[], spacing = 2): Centerline {
  const solved = solveClosure(segs);
  const { pts, seg } = integrate(solved, spacing / 2);
  const smooth = smoothClosed(pts, 30);
  const { points, src } = resampleClosed(smooth, spacing);
  const length = points.length * spacing;
  return {
    points,
    spacing: length / points.length,
    length,
    segmentAt: src.map((j) => seg[j]!),
    adjusted: solved.flatMap((s, i) => (s.kind === 'straight' && segs[i]!.kind === 'straight' && (segs[i] as { adjust?: boolean }).adjust ? [s.length] : [])),
  };
}

/** Signed curvature (1/m, + = left) at each point of a closed polyline. */
export function curvature(points: Pt[]): number[] {
  const n = points.length;
  return points.map((p, i) => {
    const a = points[(i - 2 + n) % n]!, b = points[(i + 2) % n]!;
    const h1 = Math.atan2(p.x - a.x, p.z - a.z);
    const h2 = Math.atan2(b.x - p.x, b.z - p.z);
    let dh = h2 - h1;
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    const ds = (Math.hypot(p.x - a.x, p.z - a.z) + Math.hypot(b.x - p.x, b.z - p.z)) / 2;
    return dh / (ds || 1);
  });
}

/** Minimum distance between points that are far apart along the loop (self-intersection check). */
export function minSelfClearance(points: Pt[], spacing: number, ignoreAlong = 60): number {
  const n = points.length;
  const skip = Math.ceil(ignoreAlong / spacing);
  let min = Infinity;
  for (let i = 0; i < n; i += 2) {
    for (let j = i + skip; j < n; j += 2) {
      if (n - (j - i) < skip) continue;
      const a = points[i]!, b = points[j]!;
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d < min) min = d;
    }
  }
  return min;
}

/** Resample an open polyline to (approximately) uniform spacing, keeping both endpoints. */
export function resampleOpen(pts: Pt[], spacing: number): Pt[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z));
  const total = cum[cum.length - 1]!;
  const count = Math.max(1, Math.round(total / spacing));
  const ds = total / count;
  const out: Pt[] = [];
  let j = 0;
  for (let k = 0; k <= count; k++) {
    const s = Math.min(k * ds, total);
    while (j < pts.length - 2 && cum[j + 1]! < s) j++;
    const t = (s - cum[j]!) / (cum[j + 1]! - cum[j]! || 1);
    out.push({ x: lerp(pts[j]!.x, pts[j + 1]!.x, t), z: lerp(pts[j]!.z, pts[j + 1]!.z, t) });
  }
  return out;
}
