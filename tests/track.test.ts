import { describe, expect, it } from 'vitest';
import { TRACKS } from '../src/track/defs.ts';
import { buildTrack, layoutForLap, nearestIndex } from '../src/track/layout.ts';
import { minSelfClearance } from '../src/track/centerline.ts';
import { computeRaceLine } from '../src/track/raceline.ts';
import { decodeGhost, encodeGhost, GhostPlayer, GHOST_HZ } from '../src/game/ghost.ts';

describe.each(Object.keys(TRACKS) as (keyof typeof TRACKS)[])('track %s', (id) => {
  const track = buildTrack(TRACKS[id]);
  it('closes into a smooth loop without self-intersection', () => {
    const pts = track.main.points;
    const first = pts[0]!, last = pts[pts.length - 1]!;
    expect(Math.hypot(first.x - last.x, first.z - last.z)).toBeLessThan(3);
    expect(minSelfClearance(pts, 2)).toBeGreaterThan(track.def.width * 2);
    expect(track.main.length).toBeGreaterThan(1800);
  });
  it('has a layout per branch and picks layouts by lap rule', () => {
    expect(track.layouts.size).toBe(track.branches.length + 1);
    expect(layoutForLap(track, 1).key).toBe('base');
    for (const b of track.branches) {
      const lap = [1, 2, 3, 4, 5, 6].find((l) => b.def.openOn(l))!;
      expect(layoutForLap(track, lap).open).toContain(b.def.id);
    }
  });
  it('branches join the main road with continuous tangents', () => {
    for (const b of track.branches) {
      const bp = b.path.points;
      const f = track.main.points[b.forkIndex]!, m = track.main.points[b.mergeIndex]!;
      expect(Math.hypot(bp[0]!.x - f.x, bp[0]!.z - f.z)).toBeLessThan(2.5);
      expect(Math.hypot(bp[bp.length - 1]!.x - m.x, bp[bp.length - 1]!.z - m.z)).toBeLessThan(2.5);
      expect(bp[1]!.tx * f.tx + bp[1]!.tz * f.tz).toBeGreaterThan(0.97);
    }
  });
  it('racing line stays inside the road and has a sane lap time', () => {
    for (const layout of track.layouts.values()) {
      const line = computeRaceLine(layout.path, track.halfWidth);
      for (let i = 0; i < line.n; i++) expect(Math.abs(line.offset[i]!)).toBeLessThanOrEqual(track.halfWidth);
      expect(line.lapTime).toBeGreaterThan(50);
      expect(line.lapTime).toBeLessThan(110);
      const vmin = Math.min(...line.speed);
      expect(vmin * 3.6).toBeGreaterThan(20);
    }
  });
  it('nearestIndex finds the closest point with and without a hint', () => {
    const p = track.main.points[123]!;
    expect(nearestIndex(track.main, p.x + 0.3, p.z, -1)).toBe(123);
    expect(nearestIndex(track.main, p.x, p.z + 0.3, 120)).toBe(123);
  });
});

describe('ghost encoding', () => {
  it('round-trips and interpolates', () => {
    const d = new Float32Array(8 * 3);
    for (let i = 0; i < 3; i++) d.set([i * 10, 0, 0, 0, 0, 0, 1, i / 2], i * 8);
    const back = decodeGhost(encodeGhost(d))!;
    expect(Array.from(back)).toEqual(Array.from(d));
    const g = new GhostPlayer(back);
    const pose = g.pose(0.5 / GHOST_HZ, { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 });
    expect(pose.x).toBeCloseTo(5);
    expect(g.timeAtProgress(0.25)).toBeCloseTo(0.5 / GHOST_HZ);
    expect(decodeGhost('###')).toBeNull();
  });
});
