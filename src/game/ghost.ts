/**
 * Ghost laps: the player's pose sampled at 15 Hz with the lap-progress
 * fraction, stored per (track, layout) as base64 Float32 data. Playback
 * interpolates position + quaternion; the progress channel drives the live
 * delta ("+0.42") against the best lap.
 */
export const GHOST_HZ = 15;
const STRIDE = 8; // x y z qx qy qz qw progress

export class GhostRecorder {
  private data: number[] = [];
  private acc = 0;
  record(dt: number, x: number, y: number, z: number, q: { x: number; y: number; z: number; w: number }, progress: number): void {
    this.acc += dt;
    if (this.data.length && this.acc < 1 / GHOST_HZ) return;
    this.acc = 0;
    this.data.push(x, y, z, q.x, q.y, q.z, q.w, progress);
  }
  reset(): void {
    this.data = [];
    this.acc = 0;
  }
  finish(): Float32Array {
    return Float32Array.from(this.data);
  }
}

export function encodeGhost(d: Float32Array): string {
  const bytes = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function decodeGhost(b64: string): Float32Array | null {
  try {
    const s = atob(b64);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    if (bytes.length % (STRIDE * 4) !== 0) return null;
    return new Float32Array(bytes.buffer);
  } catch {
    return null;
  }
}

export interface GhostPose { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number }

export class GhostPlayer {
  readonly samples: number;
  constructor(readonly data: Float32Array) {
    this.samples = data.length / STRIDE;
  }
  get duration(): number {
    return (this.samples - 1) / GHOST_HZ;
  }
  /** Pose at time t (s) since lap start. */
  pose(t: number, out: GhostPose): GhostPose {
    const f = Math.max(0, Math.min(this.samples - 1.001, t * GHOST_HZ));
    const i = Math.floor(f), a = f - i;
    const d = this.data, o0 = i * STRIDE, o1 = o0 + STRIDE;
    out.x = d[o0]! + (d[o1]! - d[o0]!) * a;
    out.y = d[o0 + 1]! + (d[o1 + 1]! - d[o0 + 1]!) * a;
    out.z = d[o0 + 2]! + (d[o1 + 2]! - d[o0 + 2]!) * a;
    // nlerp quaternion (shortest path)
    let bx = d[o1 + 3]!, by = d[o1 + 4]!, bz = d[o1 + 5]!, bw = d[o1 + 6]!;
    const ax = d[o0 + 3]!, ay = d[o0 + 4]!, az = d[o0 + 5]!, aw = d[o0 + 6]!;
    if (ax * bx + ay * by + az * bz + aw * bw < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; }
    const qx = ax + (bx - ax) * a, qy = ay + (by - ay) * a, qz = az + (bz - az) * a, qw = aw + (bw - aw) * a;
    const l = Math.hypot(qx, qy, qz, qw) || 1;
    out.qx = qx / l; out.qy = qy / l; out.qz = qz / l; out.qw = qw / l;
    return out;
  }
  /** Time (s) at which the ghost reached a lap-progress fraction. */
  timeAtProgress(p: number): number {
    const d = this.data;
    let lo = 0, hi = this.samples - 1;
    if (p <= d[7]!) return 0;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (d[mid * STRIDE + 7]! < p) lo = mid;
      else hi = mid;
    }
    const p0 = d[lo * STRIDE + 7]!, p1 = d[hi * STRIDE + 7]!;
    const a = p1 > p0 ? (p - p0) / (p1 - p0) : 0;
    return (lo + a) / GHOST_HZ;
  }
}
