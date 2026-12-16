/**
 * Racing line + speed profile (RESEARCH §3.1).
 *  1. Minimum-curvature line: iterative Laplacian relaxation of the line inside
 *     the road corridor (lateral offset clamped to ±(halfWidth − margin)).
 *  2. Speed profile: v ≤ sqrt(μ·g_eff/|κ|), then backward pass (braking limit)
 *     and forward pass (traction/power limit), repeated across the lap seam.
 * Pure: no three.js, unit-tested.
 */
import { clamp } from '../core/math.ts';
import type { Path } from './layout.ts';

export interface RaceLine {
  n: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  offset: Float32Array; // lateral offset from centre (+ = left)
  curv: Float32Array;
  speed: Float32Array; // target m/s
  s: Float32Array; // cumulative distance along the line
  length: number;
  lapTime: number; // seconds at target speeds
}

export interface ProfileParams {
  mu: number; // usable lateral grip in g
  brake: number; // m/s²
  accel: (v: number) => number; // m/s² available at speed v
  vMax: number;
  downforce: number; // extra g per (m/s)²
}

export const DEFAULT_PROFILE: ProfileParams = {
  mu: 1.0,
  brake: 8.5,
  accel: (v) => Math.max(0.3, Math.min(7, 173 / Math.max(v, 1) - 0.000386 * v * v)),
  vMax: 76,
  downforce: 0.00008,
};

export function computeRaceLine(path: Path, halfWidth: number, margin = 2.2, iterations = 500): RaceLine {
  const pts = path.points;
  const n = pts.length;
  const lim = Math.max(0, halfWidth - margin);
  const off = new Float32Array(n);
  const px = new Float64Array(n), pz = new Float64Array(n);
  const k = 3; // neighbour span (points) — smoothing radius ≈ 6 m
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) {
      const p = pts[i]!;
      px[i] = p.x + p.nx * off[i]!;
      pz[i] = p.z + p.nz * off[i]!;
    }
    for (let i = 0; i < n; i++) {
      const a = (i - k + n) % n, b = (i + k) % n;
      const p = pts[i]!;
      const mx = (px[a]! + px[b]!) / 2, mz = (pz[a]! + pz[b]!) / 2;
      // project the midpoint onto this point's lateral axis
      const target = (mx - p.x) * p.nx + (mz - p.z) * p.nz;
      off[i] = clamp(off[i]! + (target - off[i]!) * 0.5, -lim, lim);
    }
  }
  // final light smoothing of offsets for continuity
  for (let pass = 0; pass < 4; pass++) {
    const c = off.slice();
    for (let i = 0; i < n; i++) off[i] = clamp((c[(i - 1 + n) % n]! + 2 * c[i]! + c[(i + 1) % n]!) / 4, -lim, lim);
  }

  const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n), s = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    x[i] = p.x + p.nx * off[i]!;
    z[i] = p.z + p.nz * off[i]!;
    y[i] = p.y + Math.sin(p.bank) * off[i]!;
  }
  let len = 0;
  for (let i = 0; i < n; i++) {
    s[i] = len;
    const j = (i + 1) % n;
    len += Math.hypot(x[j]! - x[i]!, z[j]! - z[i]!);
  }
  const curv = new Float32Array(n);
  const span = 4;
  for (let i = 0; i < n; i++) {
    const a = (i - span + n) % n, b = (i + span) % n;
    const ax = x[i]! - x[a]!, az = z[i]! - z[a]!;
    const bx = x[b]! - x[i]!, bz = z[b]! - z[i]!;
    const cross = ax * bz - az * bx;
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz), lc = Math.hypot(x[b]! - x[a]!, z[b]! - z[a]!);
    curv[i] = (2 * cross) / Math.max(la * lb * lc, 1e-6) * -1; // + = left
  }
  const line: RaceLine = { n, x, y, z, offset: off, curv, speed: new Float32Array(n), s, length: len, lapTime: 0 };
  profileSpeeds(line, DEFAULT_PROFILE);
  return line;
}

export function profileSpeeds(line: RaceLine, p: ProfileParams): void {
  const { n, curv, speed, x, z } = line;
  for (let i = 0; i < n; i++) {
    const kappa = Math.abs(curv[i]!);
    // v² κ = g (μ + df·v²)  →  v² = μg / (κ − μ·g·df)
    const denom = kappa - p.mu * 9.81 * p.downforce;
    speed[i] = denom <= 0 ? p.vMax : Math.min(p.vMax, Math.sqrt((p.mu * 9.81) / denom));
  }
  const ds = (i: number) => Math.hypot(x[(i + 1) % n]! - x[i]!, z[(i + 1) % n]! - z[i]!);
  for (let rep = 0; rep < 2; rep++) {
    // backward: braking
    for (let k = 2 * n; k > 0; k--) {
      const i = k % n, prev = (i - 1 + n) % n;
      const vmax = Math.sqrt(speed[i]! ** 2 + 2 * p.brake * ds(prev));
      if (speed[prev]! > vmax) speed[prev] = vmax;
    }
    // forward: acceleration
    for (let k = 0; k < 2 * n; k++) {
      const i = k % n, next = (i + 1) % n;
      const v = speed[i]!;
      const vmax = Math.sqrt(v * v + 2 * p.accel(v) * ds(i));
      if (speed[next]! > vmax) speed[next] = vmax;
    }
  }
  let t = 0;
  for (let i = 0; i < n; i++) t += ds(i) / Math.max(speed[i]!, 1);
  line.lapTime = t;
}

/** Nearest line index to (x, z) around a hint. */
export function nearestOnLine(line: RaceLine, px: number, pz: number, hint: number, window = 30): number {
  let best = hint, bd = Infinity;
  const n = line.n;
  const from = hint < 0 ? 0 : -window, to = hint < 0 ? n - 1 : window;
  for (let k = from; k <= to; k++) {
    const i = hint < 0 ? k : (hint + k + n) % n;
    const d = (line.x[i]! - px) ** 2 + (line.z[i]! - pz) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
