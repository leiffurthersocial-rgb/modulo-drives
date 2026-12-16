/** Geometry helpers: growable buffers, merged boxes, path ribbons. */
import * as THREE from 'three/webgpu';
import type { Path, PathPoint } from '../track/layout.ts';

export class GeoBuilder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  extra: Record<string, { size: number; data: number[] }> = {};

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, r = 1, g = 1, b = 1): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(r, g, b);
    return this.vertexCount - 1;
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d);
  }

  /** Box in a yawed local frame with world-scale UVs (`uvScale` m per repeat). */
  box(center: THREE.Vector3, size: THREE.Vector3, yaw: number, uvScale = 1, rgb: [number, number, number] = [1, 1, 1], skipBottom = true): void {
    const hx = size.x / 2, hy = size.y / 2, hz = size.z / 2;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    // faces: outward normal, 4 corners (CCW seen from outside: BL, BR, TR, TL), uv width/height
    const F: [[number, number, number], [number, number, number][], number, number][] = [
      [[1, 0, 0], [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]], size.z, size.y],
      [[-1, 0, 0], [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]], size.z, size.y],
      [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], size.x, size.y],
      [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]], size.x, size.y],
      [[0, 1, 0], [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]], size.x, size.z],
      [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], size.x, size.z],
    ];
    const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (const [n, corners, w, h] of F) {
      if (skipBottom && n[1] === -1) continue;
      const nx = n[0] * c + n[2] * s, nz = -n[0] * s + n[2] * c;
      const ids = corners.map(([sx, sy, sz], k) => {
        const lx = sx * hx, ly = sy * hy, lz = sz * hz;
        return this.vertex(center.x + lx * c + lz * s, center.y + ly, center.z - lx * s + lz * c, nx, n[1], nz, (uvs[k]![0]! * w) / uvScale, (uvs[k]![1]! * h) / uvScale, ...rgb);
      });
      this.idx.push(ids[0]!, ids[1]!, ids[2]!, ids[0]!, ids[2]!, ids[3]!);
    }
  }

  build(withColor = false): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (withColor) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    for (const [k, v] of Object.entries(this.extra)) g.setAttribute(k, new THREE.Float32BufferAttribute(v.data, v.size));
    g.setIndex(this.vertexCount > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Position on a path point at lateral offset (m, + = left) and vertical offset. */
export function along(p: PathPoint, lat: number, up = 0): THREE.Vector3 {
  return new THREE.Vector3(p.x + p.nx * lat, p.y + Math.sin(p.bank) * lat + up, p.z + p.nz * lat);
}

/**
 * Ribbon along a path between two lateral offsets. `profile` gives [lat, up] columns.
 * UV: u = column fraction, v = distance (m).
 */
export function ribbon(path: Path, profile: [number, number][], from = 0, to = path.points.length, closedWrap = path.closed, rgbFn?: (i: number, col: number) => [number, number, number]): GeoBuilder {
  const g = new GeoBuilder();
  const pts = path.points;
  const n = pts.length;
  const cols = profile.length;
  const count = to - from;
  const rows = closedWrap && count === n ? n + 1 : count;
  for (let r = 0; r < rows; r++) {
    const i = (from + r) % n;
    const p = pts[i]!;
    const s = r === n ? path.length : p.s;
    for (let c = 0; c < cols; c++) {
      const [lat, up] = profile[c]!;
      const v = along(p, lat, up);
      // normal: approximate from bank (cross-slope)
      const ny = Math.cos(p.bank);
      const bx = -p.nx * Math.sin(p.bank), bz = -p.nz * Math.sin(p.bank);
      const rgb = rgbFn ? rgbFn(i, c) : ([1, 1, 1] as [number, number, number]);
      g.vertex(v.x, v.y, v.z, bx, ny, bz, c / (cols - 1), s, ...rgb);
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = r * cols + c + 1, d = (r + 1) * cols + c, e = (r + 1) * cols + c + 1;
      // winding: road faces up; left (+lat) is +X when heading +Z
      g.idx.push(a, d, b, b, d, e);
    }
  }
  return g;
}

/** Fix a ribbon's winding if its first triangle faces down. */
export function ensureUp(g: GeoBuilder): void {
  if (g.idx.length < 3) return;
  const [a, b, c] = [g.idx[0]!, g.idx[1]!, g.idx[2]!];
  const P = (i: number) => new THREE.Vector3(g.pos[i * 3]!, g.pos[i * 3 + 1]!, g.pos[i * 3 + 2]!);
  const n = new THREE.Vector3().crossVectors(P(b).sub(P(a)), P(c).sub(P(a)));
  if (n.y < 0) for (let i = 0; i < g.idx.length; i += 3) { const t = g.idx[i + 1]!; g.idx[i + 1] = g.idx[i + 2]!; g.idx[i + 2] = t; }
}
