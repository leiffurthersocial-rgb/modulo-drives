/** Dev tool: renders each track (main loop, modulo branches, gate barriers) to PNG. OUT=dir npx tsx scripts/dev/plot-tracks.ts */
import sharp from 'sharp';
import { minSelfClearance } from '../../src/track/centerline.ts';
import { TRACKS } from '../../src/track/defs.ts';
import { buildTrack } from '../../src/track/layout.ts';

for (const def of Object.values(TRACKS)) {
  const t = buildTrack(def);
  const { minX, maxX, minZ, maxZ } = t.bounds;
  const pad = 60, W = 900, s = W / Math.max(maxX - minX + 2 * pad, maxZ - minZ + 2 * pad);
  const P = (p: { x: number; z: number }) => `${((maxX + pad - p.x) * s).toFixed(1)},${((maxZ + pad - p.z) * s).toFixed(1)}`;
  const line = (pts: { x: number; z: number }[], closed: boolean) => 'M' + pts.map(P).join('L') + (closed ? 'Z' : '');
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}"><rect width="100%" height="100%" fill="#123"/>`;
  svg += `<path d="${line(t.main.points, true)}" stroke="#777" stroke-width="${def.width * s}" fill="none"/>`;
  for (const b of t.branches) svg += `<path d="${line(b.path.points, false)}" stroke="#4a8" stroke-width="${def.width * s}" fill="none" opacity="0.8"/>`;
  svg += `<path d="${line(t.main.points, true)}" stroke="#f80" stroke-width="1.5" fill="none"/>`;
  for (const g of t.gates) for (const [c, pts] of [['#f0f', g.branchBarriers], ['#0ff', g.mainBarriers]] as const)
    for (const p of pts) { const [x, y] = P(p).split(','); svg += `<circle cx="${x}" cy="${y}" r="5" fill="${c}"/>`; }
  const [sx, sy] = P(t.main.points[0]!).split(',');
  svg += `<circle cx="${sx}" cy="${sy}" r="7" fill="#0f0"/></svg>`;
  await sharp(Buffer.from(svg)).png().toFile(`${process.env.OUT ?? '.'}/${def.id}.png`);
  const lens = [...t.layouts.values()].map((l) => `${l.key}:${l.path.length.toFixed(0)}m`).join(' ');
  const ys = t.main.points.map((p) => p.y);
  const minR = [...t.layouts.values()].map((l) => `${l.key}:R${(1 / Math.max(...l.path.points.map((p) => Math.abs(p.curv)))).toFixed(0)}`).join(' ');
  console.log(def.id, lens, minR, 'clear', minSelfClearance(t.main.points, 2).toFixed(1), 'h', Math.min(...ys).toFixed(1), Math.max(...ys).toFixed(1));
}
