/** In-race HUD: position/lap, timing + ghost delta, leaderboard, tach, boost, minimap, banners. */
import { formatTime, clamp } from '../core/math.ts';
import { settings } from '../core/settings.ts';
import type { Race } from '../game/race.ts';
import type { Path } from '../track/layout.ts';
import { h } from './dom.ts';

const TACH_R = 92;
const ARC_START = 135, ARC_SWEEP = 270;

function arcPath(r: number, a0: number, a1: number): string {
  const p = (a: number) => [105 + r * Math.cos((a * Math.PI) / 180), 105 + r * Math.sin((a * Math.PI) / 180)];
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}

export class Hud {
  readonly root: HTMLElement;
  private pos = h('div', { class: 'pos' });
  private lap = h('div', { class: 'lap' });
  private cur = h('span', { class: 'big' });
  private last = h('span');
  private best = h('span');
  private delta = h('div', { class: 'delta' });
  private board = h('div', { class: 'board' });
  private speed = h('div', { class: 'speed' });
  private gear = h('div', { class: 'gear' });
  private rpmArc: SVGPathElement;
  private boostEl: HTMLElement;
  private boostFill = h('i');
  private banner = h('div', { class: 'banner' });
  private count = h('div', { class: 'count' });
  private wrong = h('div', { class: 'wrongway' }, 'WRONG WAY');
  private fps = h('div', { class: 'fps' });
  private toastEl = h('div', { class: 'toast' });
  private map: HTMLCanvasElement;
  private mapCtx: CanvasRenderingContext2D;
  private mapPath: Path | null = null;
  private bannerTimer = 0;
  private toastTimer = 0;
  private boardTimer = 0;
  private frames = 0;
  private fpsTime = 0;
  private lastFrameMs = 0;

  constructor(private race: Race) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 210 210');
    svg.setAttribute('class', 'tach');
    const mk = (d: string, stroke: string, w: number, op = 1) => {
      const p = document.createElementNS(svgNS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', stroke);
      p.setAttribute('stroke-width', String(w));
      p.setAttribute('opacity', String(op));
      svg.append(p);
      return p;
    };
    const bg = document.createElementNS(svgNS, 'circle');
    bg.setAttribute('cx', '105'); bg.setAttribute('cy', '105'); bg.setAttribute('r', '102');
    bg.setAttribute('fill', 'rgba(11,13,18,0.55)');
    svg.append(bg);
    mk(arcPath(TACH_R, ARC_START, ARC_START + ARC_SWEEP), 'rgba(243,245,248,0.14)', 8);
    const red = 7000 / 8000;
    mk(arcPath(TACH_R, ARC_START + ARC_SWEEP * red, ARC_START + ARC_SWEEP), '#ff4d1f', 8, 0.45);
    for (let i = 0; i <= 8; i++) {
      const a = ((ARC_START + (ARC_SWEEP * i) / 8) * Math.PI) / 180;
      const t = document.createElementNS(svgNS, 'line');
      t.setAttribute('x1', String(105 + 78 * Math.cos(a))); t.setAttribute('y1', String(105 + 78 * Math.sin(a)));
      t.setAttribute('x2', String(105 + 84 * Math.cos(a))); t.setAttribute('y2', String(105 + 84 * Math.sin(a)));
      t.setAttribute('stroke', i >= 7 ? '#ff4d1f' : 'rgba(243,245,248,0.5)');
      t.setAttribute('stroke-width', '2');
      svg.append(t);
    }
    this.rpmArc = mk(arcPath(TACH_R, ARC_START, ARC_START + 1), '#f3f5f8', 8);
    this.rpmArc.setAttribute('stroke-linecap', 'butt');

    this.map = h('canvas', { class: 'minimap', width: 400, height: 400 });
    this.mapCtx = this.map.getContext('2d')!;
    this.boostEl = h('div', { class: 'boost' }, h('div', { class: 'lbl' }, 'Boost'), h('div', { class: 'meter' }, this.boostFill));

    const times = h('div', { class: 'plate' },
      h('div', { class: 'times' },
        h('span', { class: 'lbl' }, 'Lap'), this.cur,
        h('span', { class: 'lbl' }, 'Last'), this.last,
        h('span', { class: 'lbl' }, 'Best'), this.best,
      ),
    );
    this.root = h('div', { class: 'hud' },
      h('div', { class: 'tl' },
        race.mode === 'race' ? h('div', { class: 'plate' }, h('div', {}, h('div', { class: 'lbl' }, 'Position'), this.pos)) : null,
        h('div', { class: 'plate' }, h('div', {}, h('div', { class: 'lbl' }, 'Lap'), this.lap)),
      ),
      h('div', { class: 'tr' }, times, this.delta, race.mode === 'race' ? this.board : null),
      h('div', { class: 'br' }, svg, this.speed, this.gear),
      this.boostEl, this.map, this.banner, this.count, this.wrong, this.fps, this.toastEl,
    );
  }

  show(text: string, sub = '', seconds = 2.6, kind = ''): void {
    this.banner.className = `banner ${kind}`;
    this.banner.replaceChildren(text, sub ? h('small', {}, sub) : '');
    void this.banner.offsetWidth;
    this.banner.classList.add('show');
    this.bannerTimer = seconds;
  }

  countdown(v: number): void {
    this.count.textContent = v === 0 ? 'GO' : String(v);
    this.count.className = `count${v === 0 ? ' go' : ''}`;
    void this.count.offsetWidth;
    this.count.classList.add('pop');
  }

  toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    this.toastTimer = 1.6;
  }

  update(dt: number): void {
    const r = this.race;
    const p = r.player;
    const v = p.car.vehicle;
    if (r.mode === 'race') {
      this.pos.replaceChildren(String(p.position), h('small', {}, `/${r.racers.length}`));
      this.lap.replaceChildren(String(clamp(p.lap, 1, r.laps)), h('small', {}, `/${r.laps}`));
    } else {
      this.lap.textContent = String(Math.max(1, p.lap));
    }
    const lapT = p.lap > 0 && !p.finished ? (r.clock - p.lapStart) * 1000 : 0;
    this.cur.textContent = formatTime(lapT);
    this.last.textContent = p.lastLap ? formatTime(p.lastLap) : '--:--.---';
    const best = Math.min(p.bestLap, r.playerBest());
    this.best.textContent = isFinite(best) ? formatTime(best) : '--:--.---';
    if (r.mode === 'timetrial' && isFinite(r.delta) && p.lap > 0) {
      const d = r.delta;
      this.delta.textContent = `${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(2)}`;
      this.delta.className = `delta ${d < 0 ? 'ahead' : 'behind'}`;
    } else this.delta.textContent = '';

    const kmh = v.speedKmh;
    const mph = settings.units === 'mph';
    this.speed.replaceChildren(String(Math.round(mph ? kmh * 0.621371 : kmh)), h('small', {}, mph ? 'MPH' : 'KM/H'));
    this.gear.textContent = v.gear < 0 ? 'R' : v.speed < 0.5 && v.throttle < 0.05 && v.gear === 0 ? 'N' : String(v.gear + 1);
    const rf = clamp(v.rpm / 8000, 0.001, 1);
    this.rpmArc.setAttribute('d', arcPath(TACH_R, ARC_START, ARC_START + ARC_SWEEP * rf));
    this.rpmArc.setAttribute('stroke', v.rpm > 7000 ? '#ff4d1f' : '#f3f5f8');
    this.boostFill.style.width = `${Math.round(v.boostMeter * 100)}%`;
    this.boostEl.classList.toggle('on', v.boostActive);
    this.wrong.classList.toggle('show', p.wrongWay > 1.5 && r.phase === 'racing');

    this.bannerTimer -= dt;
    if (this.bannerTimer <= 0) this.banner.classList.remove('show');
    this.toastTimer -= dt;
    if (this.toastTimer <= 0) this.toastEl.classList.remove('show');

    this.boardTimer -= dt;
    if (r.mode === 'race' && this.boardTimer <= 0) {
      this.boardTimer = 0.25;
      const sorted = [...r.racers].sort((a, b) => a.position - b.position);
      this.board.replaceChildren(...sorted.map((x) => h('div', { class: x === p ? 'me' : '' }, h('b', {}, x.position), x.name)));
    }

    // fps counter
    this.frames++;
    this.fpsTime += dt;
    if (this.fpsTime > 0.5) {
      this.fps.textContent = settings.showFps ? `${Math.round(this.frames / this.fpsTime)} FPS · ${this.lastFrameMs.toFixed(1)} ms` : '';
      this.frames = 0;
      this.fpsTime = 0;
    }
    this.drawMap();
  }

  setFrameMs(ms: number): void {
    this.lastFrameMs = ms;
  }

  private drawMap(): void {
    const r = this.race;
    const path = r.activeLayout.path;
    const c = this.mapCtx;
    const b = r.track.bounds;
    const size = 400, pad = 46;
    const w = b.maxX - b.minX, d = b.maxZ - b.minZ;
    const s = (size - pad * 2) / Math.max(w, d);
    const ox = (size - w * s) / 2, oz = (size - d * s) / 2;
    const X = (x: number) => size - (ox + (x - b.minX) * s); // mirror so the map matches the camera's left/right
    const Z = (z: number) => size - (oz + (z - b.minZ) * s);
    if (this.mapPath !== path) this.mapPath = path;
    c.clearRect(0, 0, size, size);
    c.lineJoin = 'round';
    c.lineCap = 'round';
    // closed branches faintly
    c.strokeStyle = 'rgba(243,245,248,0.12)';
    c.lineWidth = 10;
    for (const br of r.track.branches) {
      if (r.activeLayout.open.includes(br.def.id)) continue;
      c.beginPath();
      br.path.points.forEach((p, i) => (i ? c.lineTo(X(p.x), Z(p.z)) : c.moveTo(X(p.x), Z(p.z))));
      c.stroke();
    }
    c.strokeStyle = 'rgba(243,245,248,0.85)';
    c.lineWidth = 12;
    c.beginPath();
    path.points.forEach((p, i) => (i ? c.lineTo(X(p.x), Z(p.z)) : c.moveTo(X(p.x), Z(p.z))));
    c.closePath();
    c.stroke();
    // open branch highlighted
    for (const br of r.track.branches) {
      if (!r.activeLayout.open.includes(br.def.id)) continue;
      c.strokeStyle = '#29e0ff';
      c.lineWidth = 12;
      c.beginPath();
      br.path.points.forEach((p, i) => (i ? c.lineTo(X(p.x), Z(p.z)) : c.moveTo(X(p.x), Z(p.z))));
      c.stroke();
    }
    // start line
    const s0 = r.track.main.points[0]!;
    c.strokeStyle = '#ff4d1f';
    c.lineWidth = 6;
    c.beginPath();
    c.moveTo(X(s0.x + s0.nx * 14), Z(s0.z + s0.nz * 14));
    c.lineTo(X(s0.x - s0.nx * 14), Z(s0.z - s0.nz * 14));
    c.stroke();
    for (const x of r.racers) {
      const t = x.car.currPos;
      const me = x === r.player;
      c.fillStyle = me ? '#ff4d1f' : '#f3f5f8';
      c.beginPath();
      c.arc(X(t.x), Z(t.z), me ? 13 : 9, 0, Math.PI * 2);
      c.fill();
      if (me) {
        c.strokeStyle = '#0b0d12';
        c.lineWidth = 4;
        c.stroke();
      }
    }
  }
}
