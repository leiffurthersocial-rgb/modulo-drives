/**
 * Modulo Drives — entry point and state machine:
 *   boot → menu ⇄ (garage | settings | credits | track select) → loading → race ⇄ pause → results → menu
 * One renderer and one post stack are shared; the active scene is either the
 * showroom (menus) or a race Session.
 */
import './ui/style.css';
import * as THREE from 'three/webgpu';
import { audio } from './audio/audio.ts';
import { formatTime } from './core/math.ts';
import { load, save } from './core/save.ts';
import { guessQuality, lowerQuality, PRESETS, settings, updateSettings, type QualityName, type QualityPreset } from './core/settings.ts';
import { input } from './input/input.ts';
import { Showroom } from './game/showroom.ts';
import { Session, type SessionOptions } from './game/session.ts';
import type { Difficulty, RaceMode } from './game/race.ts';
import { initLoaders, Progress } from './render/assets.ts';
import { LIVERIES } from './render/car-model.ts';
import { GRADES, PostStack } from './render/post.ts';
import { createRenderer, type RenderContext } from './render/renderer.ts';
import { TRACKS } from './track/defs.ts';
import { buildTrack } from './track/layout.ts';
import { computeRaceLine } from './track/raceline.ts';
import { button, h, hints, Screen, selector, slider, toggle } from './ui/dom.ts';
import { TouchControls } from './ui/touch.ts';
import credits from './generated/credits.json';

type State = 'boot' | 'menu' | 'loading' | 'race' | 'results';

const ui = document.getElementById('ui')!;
const canvas = document.getElementById('view') as HTMLCanvasElement;

let ctx: RenderContext;
let post: PostStack;
let showroom: Showroom;
let session: Session | null = null;
let state: State = 'boot';
const stack: Screen[] = [];
let touch: TouchControls;
let quality: QualityName = 'medium';
let lastOpts: SessionOptions | null = null;
const menuChoice = { mode: 'race' as RaceMode, difficulty: 'normal' as Difficulty, laps: 3 };

// ------------------------------------------------------------------ screen stack
function push(s: Screen): void {
  input.clearEdges();
  stack.at(-1)?.root.remove();
  stack.push(s);
  ui.append(s.root);
}
function pop(): void {
  input.clearEdges();
  const s = stack.pop();
  if (s) {
    s.root.classList.add('out');
    setTimeout(() => s.root.remove(), 220);
  }
  const top = stack.at(-1);
  if (top) ui.append(top.root);
}
function clearScreens(): void {
  for (const s of stack) s.root.remove();
  stack.length = 0;
  input.clearEdges();
}

// ------------------------------------------------------------------ quality
function presetFor(q: QualityName): QualityPreset {
  return PRESETS[q];
}
function effectivePreset(): QualityPreset {
  return presetFor(settings.quality === 'auto' ? quality : settings.quality);
}
function applyQuality(): void {
  const p = effectivePreset();
  ctx.applyPreset(p);
  if (session) session.ctx.renderer.shadowMap.enabled = true;
  post.build(p);
}

// ------------------------------------------------------------------ menus
function menuScreen(): Screen {
  const s = new Screen('dim');
  const best = load().bestLaps;
  const count = Object.keys(best).length;
  s.root.append(
    h('div', { class: 'title-block' },
      h('p', { class: 'kicker' }, 'Every lap rewrites the circuit'),
      h('h1', { class: 'title' }, 'Modulo', h('b', {}, 'Drives')),
      h('p', { class: 'lede' }, 'Modulo gates open new branches as the race goes on. Learn every layout, drift to fill your boost, and own the line.'),
    ),
  );
  const m = h('div', { class: 'menu' });
  const add = (label: string, hint: string, fn: () => void, primary = false) => {
    const b = button(label, hint, primary);
    m.append(b);
    s.add({ el: b, activate: fn });
  };
  add('Race', '3 laps · 5 rivals', () => { menuChoice.mode = 'race'; push(trackScreen()); }, true);
  add('Time Trial', count ? `${count} best lap${count > 1 ? 's' : ''}` : 'Chase your ghost', () => { menuChoice.mode = 'timetrial'; push(trackScreen()); });
  add('Garage', LIVERIES[load().livery % LIVERIES.length]!.name, () => { showroom.mode = 'garage'; push(garageScreen()); });
  add('Settings', '', () => push(settingsScreen()));
  add('Credits', 'CC0 assets', () => push(creditsScreen()));
  s.root.append(m, hints(['↑↓', 'Select'], ['Enter', 'Confirm'], ['Esc', 'Back']));
  return s;
}

function miniMapSvg(id: keyof typeof TRACKS): SVGSVGElement {
  const track = buildTrack(TRACKS[id]);
  const b = track.bounds;
  const w = b.maxX - b.minX, d = b.maxZ - b.minZ;
  const S = 100 / Math.max(w, d);
  const pt = (x: number, z: number) => `${(120 - ((x - b.minX) * S + (120 - w * S) / 2)).toFixed(1)},${(90 - ((z - b.minZ) * S + (90 - d * S) / 2)).toFixed(1)}`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 120 90');
  svg.setAttribute('class', 'map');
  const poly = (pts: { x: number; z: number }[], stroke: string, closed: boolean, width = 3) => {
    const p = document.createElementNS(ns, closed ? 'polygon' : 'polyline');
    p.setAttribute('points', pts.filter((_, i) => i % 3 === 0).map((q) => pt(q.x, q.z)).join(' '));
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', stroke);
    p.setAttribute('stroke-width', String(width));
    p.setAttribute('stroke-linejoin', 'round');
    svg.append(p);
  };
  poly(track.main.points, 'rgba(243,245,248,0.9)', true);
  for (const br of track.branches) poly(br.path.points, '#29e0ff', false, 2.4);
  return svg;
}

function trackScreen(): Screen {
  const s = new Screen('dim-full');
  s.horizontal = true;
  s.onBack = pop;
  const isRace = menuChoice.mode === 'race';
  s.root.append(h('p', { class: 'kicker' }, isRace ? 'Race · 3 laps' : 'Time trial'), h('h2', { class: 'heading' }, 'Choose circuit'));
  const cards = h('div', { class: 'cards' });
  const best = load().bestLaps;
  for (const id of Object.keys(TRACKS) as (keyof typeof TRACKS)[]) {
    const def = TRACKS[id];
    const track = buildTrack(def);
    const rows: HTMLElement[] = [];
    for (const [key, layout] of track.layouts) {
      const name = key === 'base' ? 'Classic' : track.branches.find((b) => b.def.id === key)?.def.label.replace(/ OPEN$/i, '') ?? key;
      const t = best[`${id}:${key}`];
      const line = computeRaceLine(layout.path, track.halfWidth, 2.2, 160);
      const gold = line.lapTime * 1.07 * 1000, silver = line.lapTime * 1.14 * 1000, bronze = line.lapTime * 1.24 * 1000;
      const medal = t === undefined ? 'none' : t <= gold ? 'gold' : t <= silver ? 'silver' : t <= bronze ? 'bronze' : 'none';
      rows.push(h('tr', {}, h('td', {}, h('span', { class: `medal ${medal}` }), name), h('td', {}, t ? formatTime(t) : `gold ${formatTime(gold)}`)));
    }
    const accent = def.mood === 'night' ? '#29e0ff' : '#ffb45a';
    const card = h('div', { class: 'card', style: { '--card-accent': accent } as unknown as Record<string, string> },
      miniMapSvg(id),
      h('h3', {}, def.name),
      h('div', { class: 'sub' }, def.subtitle),
      h('p', {}, def.mood === 'night' ? 'Rain-slick downtown at night. Neon, sodium lamps and a wet road that mirrors it all.' : 'A coastal circuit at golden hour. Cliff-top sweepers, a lighthouse hairpin and the sea below.'),
      h('table', {}, ...rows),
    );
    card.style.setProperty('--card-accent', accent);
    cards.append(card);
    s.add({ el: card, activate: () => startRace({ trackId: id, mode: menuChoice.mode, laps: isRace ? menuChoice.laps : 99, difficulty: menuChoice.difficulty, livery: load().livery }) });
  }
  s.root.append(cards);
  if (isRace) {
    const diff = selector<Difficulty>('Rivals', [{ value: 'easy', label: 'Easy' }, { value: 'normal', label: 'Normal' }, { value: 'hard', label: 'Hard' }], () => menuChoice.difficulty, (v) => (menuChoice.difficulty = v));
    const wrap = h('div', { class: 'menu' }, diff.el);
    s.root.append(wrap);
    s.add(diff);
  }
  s.root.append(hints(['←→', 'Select'], ['Enter', 'Start'], ['Esc', 'Back']));
  return s;
}

function garageScreen(): Screen {
  const s = new Screen('');
  s.onBack = () => { showroom.mode = 'menu'; pop(); };
  const name = h('h2', { class: 'livery-name' });
  const swatches = h('div', { class: 'swatches' });
  const render = () => {
    const i = load().livery % LIVERIES.length;
    name.textContent = LIVERIES[i]!.name;
    swatches.replaceChildren(...LIVERIES.map((l, k) => {
      const sw = h('div', { class: `swatch${k === i ? ' on' : ''}`, style: { background: `#${l.paint.toString(16).padStart(6, '0')}` } });
      sw.addEventListener('click', () => setLivery(k));
      return sw;
    }));
  };
  const setLivery = (i: number) => {
    save((d) => (d.livery = (i + LIVERIES.length) % LIVERIES.length));
    showroom.setLivery(load().livery);
    render();
  };
  render();
  const stat = (label: string, v: number, txt: string) => [h('span', {}, label), h('div', { class: 'bar' }, h('i', { style: { width: `${v * 100}%` } })), h('span', {}, txt)];
  const panel = h('div', { class: 'garage-panel' },
    h('p', { class: 'kicker' }, 'Modulo GT-R1 · front-engine RWD'),
    name, swatches,
    h('div', { class: 'stats' }, ...stat('Power', 0.78, '345 hp'), ...stat('Weight', 0.62, '1300 kg'), ...stat('0–100', 0.74, '4.5 s'), ...stat('Top speed', 0.8, '279 km/h')),
  );
  const m = h('div', { class: 'menu' });
  const liv = { el: button('Livery', '‹ ›'), adjust: (d: -1 | 1) => setLivery(load().livery + d) };
  m.append(liv.el);
  s.add(liv);
  const assists = toggle('Driving assists', () => settings.steeringAssist && settings.tractionControl && settings.stabilityControl, (v) => updateSettings({ steeringAssist: v, tractionControl: v, stabilityControl: v, counterSteerAssist: v }));
  m.append(assists.el);
  s.add(assists);
  const back = button('Back');
  m.append(back);
  s.add({ el: back, activate: () => s.onBack?.() });
  panel.append(m);
  s.root.append(panel, hints(['←→', 'Livery'], ['Esc', 'Back']));
  return s;
}

function settingsScreen(onClose?: () => void): Screen {
  const s = new Screen('dim-full settings');
  s.onBack = () => { pop(); onClose?.(); };
  s.root.append(h('h2', { class: 'heading' }, 'Settings'));
  const cols = h('div', { class: 'cols' });
  const group = (title: string, items: ReturnType<typeof slider>[]) => {
    const g = h('div', {}, h('div', { class: 'group-title' }, title), h('div', { class: 'menu' }, ...items.map((i) => i.el)));
    items.forEach((i) => s.add(i));
    cols.append(g);
  };
  const qOpts: { value: typeof settings.quality; label: string }[] = [
    { value: 'auto', label: `Auto (${quality})` }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'ultra', label: 'Ultra' },
  ];
  group('Graphics', [
    selector('Quality', qOpts, () => settings.quality, (v) => { updateSettings({ quality: v }); applyQuality(); }),
    slider('Motion blur', () => settings.motionBlur, (v) => updateSettings({ motionBlur: v })),
    slider('Camera shake', () => settings.cameraShake, (v) => updateSettings({ cameraShake: v })),
    toggle('Show FPS', () => settings.showFps, (v) => updateSettings({ showFps: v })),
  ]);
  group('Audio', [
    slider('Master', () => settings.masterVolume, (v) => updateSettings({ masterVolume: v })),
    slider('Music', () => settings.musicVolume, (v) => updateSettings({ musicVolume: v })),
    slider('Effects', () => settings.sfxVolume, (v) => updateSettings({ sfxVolume: v })),
  ]);
  group('Driving', [
    toggle('Steering assist', () => settings.steeringAssist, (v) => updateSettings({ steeringAssist: v })),
    toggle('Counter-steer assist', () => settings.counterSteerAssist, (v) => updateSettings({ counterSteerAssist: v })),
    toggle('Traction control', () => settings.tractionControl, (v) => updateSettings({ tractionControl: v })),
    toggle('Stability control', () => settings.stabilityControl, (v) => updateSettings({ stabilityControl: v })),
    slider('Steering sensitivity', () => (settings.steeringSensitivity - 0.5), (v) => updateSettings({ steeringSensitivity: 0.5 + v })),
    selector<'kmh' | 'mph'>('Units', [{ value: 'kmh', label: 'km/h' }, { value: 'mph', label: 'mph' }], () => settings.units, (v) => updateSettings({ units: v })),
  ]);
  const back = button('Back');
  s.root.append(cols, h('div', { class: 'menu', style: { marginTop: '24px' } }, back), hints(['↑↓', 'Select'], ['←→', 'Change'], ['Esc', 'Back']));
  s.add({ el: back, activate: () => s.onBack?.() });
  return s;
}

function creditsScreen(): Screen {
  const s = new Screen('dim-full');
  s.onBack = pop;
  const rows = (credits as { title: string; source: string; author: string; licence: string; url: string; use: string }[]).map((c) =>
    h('tr', {}, h('td', {}, h('a', { href: c.url, target: '_blank', rel: 'noopener' }, c.title)), h('td', {}, c.author), h('td', {}, c.source), h('td', {}, c.licence), h('td', {}, c.use)),
  );
  s.root.append(
    h('h2', { class: 'heading' }, 'Credits'),
    h('div', { class: 'credits' },
      h('table', {}, h('tr', {}, ...['Asset', 'Author', 'Source', 'Licence', 'Used for'].map((t) => h('th', {}, t))), ...rows),
      h('p', { class: 'powered', html: 'HDRIs, textures and models: <b>Powered by Poly Haven</b> (polyhaven.com, CC0) and <b>ambientCG</b> (ambientCG.com, CC0). Fonts: Saira and Inter (SIL Open Font License 1.1). Engine: three.js (MIT) and Rapier (Apache-2.0). Car, tracks, music and sound are procedural and original to this project. The car is a fictional, unbadged design.' }),
    ),
  );
  const back = button('Back');
  s.root.append(h('div', { class: 'menu', style: { marginTop: '24px' } }, back));
  s.add({ el: back, activate: pop });
  return s;
}

function pauseScreen(): Screen {
  const s = new Screen('dim-full');
  s.onBack = resume;
  s.root.append(h('p', { class: 'kicker' }, 'Paused'), h('h2', { class: 'heading' }, session ? TRACKS[session.opts.trackId].name : ''));
  const m = h('div', { class: 'menu' });
  const add = (label: string, fn: () => void, primary = false) => {
    const b = button(label, '', primary);
    m.append(b);
    s.add({ el: b, activate: fn });
  };
  add('Resume', resume, true);
  add('Restart', () => lastOpts && startRace(lastOpts));
  add('Settings', () => push(settingsScreen()));
  add('Quit to menu', toMenu);
  s.root.append(m, hints(['Esc', 'Resume']));
  return s;
}

function resultsScreen(): Screen {
  const s = new Screen('dim-full results');
  const r = session!.race;
  s.onBack = toMenu;
  const isRace = r.mode === 'race';
  s.root.append(h('p', { class: 'kicker' }, TRACKS[session!.opts.trackId].name), h('h2', { class: 'heading' }, isRace ? 'Results' : 'Session'));
  if (isRace) {
    const res = r.results();
    s.root.append(h('table', {}, ...res.map((x) => h('tr', { class: x.isPlayer ? 'me' : '' },
      h('td', { class: 'p' }, x.position), h('td', {}, x.name), h('td', { class: 't' }, formatTime(x.time * 1000)), h('td', { class: 't' }, isFinite(x.best) ? `best ${formatTime(x.best)}` : '')))));
  } else {
    const key = r.bestKey;
    const best = r.bestKeyed[key];
    const medals = r.medals.get(r.player.layout.key)!;
    const medal = best === undefined ? 'none' : best <= medals.gold ? 'gold' : best <= medals.silver ? 'silver' : best <= medals.bronze ? 'bronze' : 'none';
    s.root.append(h('div', { class: 'medal-big' }, h('span', { class: `medal ${medal}` }), medal === 'none' ? 'No medal yet' : `${medal} medal`));
    s.root.append(h('table', {}, ...[...r.track.layouts.keys()].map((k) => {
      const t = r.bestKeyed[`${r.track.def.id}:${k}`];
      return h('tr', {}, h('td', {}, k === 'base' ? 'Classic' : k), h('td', { class: 't' }, t ? formatTime(t) : '--:--.---'));
    })));
  }
  const m = h('div', { class: 'menu', style: { marginTop: '28px' } });
  const add = (label: string, fn: () => void, primary = false) => {
    const b = button(label, '', primary);
    m.append(b);
    s.add({ el: b, activate: fn });
  };
  add('Race again', () => lastOpts && startRace(lastOpts), true);
  add('Main menu', toMenu);
  s.root.append(m);
  return s;
}

// ------------------------------------------------------------------ transitions
function loadingOverlay(trackId: keyof typeof TRACKS): { el: HTMLElement; fill: HTMLElement; label: HTMLElement } {
  const def = TRACKS[trackId];
  const fill = h('i');
  const label = h('div', { class: 'boot-label' }, 'Loading');
  const tips = [
    '<b>Drift</b> through corners to fill your boost meter.',
    'At the line, the banner shows which <b>modulo gate</b> opens next lap.',
    'Sit in another car\'s <b>slipstream</b> to charge boost.',
    'Press <b>C</b> to switch camera, <b>R</b> to reset onto the track.',
    'Each layout keeps its own <b>best lap</b> and ghost.',
  ];
  const el = h('div', { class: 'loading' },
    h('div', { class: 'kicker', style: { textAlign: 'center' } }, def.subtitle),
    h('div', { class: 'track-name' }, def.name),
    h('div', { class: 'boot-bar' }, fill),
    label,
    h('div', { class: 'tip', html: tips[Math.floor(Math.random() * tips.length)]! }),
  );
  return { el, fill, label };
}

async function startRace(opts: SessionOptions): Promise<void> {
  if (state === 'loading') return;
  lastOpts = opts;
  clearScreens();
  state = 'loading';
  audio.unlock();
  audio.stopCar();
  audio.music?.play(TRACKS[opts.trackId].mood === 'night' ? 'neon' : 'costa');
  if (audio.music) audio.music.intensity = 0.3;
  const ov = loadingOverlay(opts.trackId);
  document.body.append(ov.el);
  if (session) {
    session.dispose();
    session = null;
  }
  const progress = new Progress();
  progress.onChange = (f, l) => {
    ov.fill.style.width = `${Math.round(f * 100)}%`;
    ov.label.textContent = `${l || 'Loading'} · ${Math.round(f * 100)}%`;
  };
  const s = new Session(ctx, post, opts);
  try {
    await s.load(progress, effectivePreset());
  } catch (e) {
    console.error(e);
    ov.label.textContent = 'Failed to load track — check your connection.';
    state = 'menu';
    setTimeout(() => { ov.el.remove(); toMenu(); }, 2500);
    return;
  }
  session = s;
  ui.append(s.hud.root);
  s.onFinish = () => {
    if (session !== s) return;
    state = 'results';
    push(resultsScreen());
  };
  audio.startCar(s.race.racers.length - 1);
  state = 'race';
  frameTimes.length = 0;
  ov.el.classList.add('hide');
  setTimeout(() => ov.el.remove(), 500);
  (window as unknown as { __race?: unknown }).__race = s.race;
}

function pause(): void {
  if (!session || state !== 'race' || session.paused) return;
  session.paused = true;
  audio.setPaused(true);
  push(pauseScreen());
}
function resume(): void {
  if (!session) return;
  clearScreens();
  session.paused = false;
  audio.setPaused(false);
}
function toMenu(): void {
  clearScreens();
  audio.stopCar();
  audio.setPaused(false);
  if (session) {
    session.dispose();
    session = null;
  }
  state = 'menu';
  showroom.mode = 'menu';
  post.setScene(showroom.scene, showroom.camera, effectivePreset());
  post.setGrade(GRADES.studio);
  audio.music?.play('menu');
  push(menuScreen());
}

// ------------------------------------------------------------------ auto quality
const frameTimes: number[] = [];
function autoTune(ms: number): void {
  if (settings.quality !== 'auto' || state !== 'race' || session?.paused) return;
  frameTimes.push(ms);
  if (frameTimes.length < 240) return;
  const sorted = [...frameTimes].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length / 2)]!;
  frameTimes.length = 0;
  if (p50 > 22 && quality !== 'low') {
    quality = lowerQuality(quality);
    applyQuality();
    session?.hud.toast(`Quality: ${quality}`);
  }
}

// ------------------------------------------------------------------ main loop
let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  input.update(dt);
  stack.at(-1)?.update();
  const aspect = innerWidth / Math.max(1, innerHeight);
  if (state === 'race' || state === 'results') {
    if (session) {
      if (state === 'race' && input.pressed('pause')) {
        if (session.paused) resume();
        else pause();
      }
      session.update(dt);
      session.render();
      session.hud.setFrameMs(dt * 1000);
      autoTune(dt * 1000);
    }
  } else if (state === 'menu') {
    input.pressed('pause');
    showroom.update(dt, aspect);
    post.render();
  }
}

// ------------------------------------------------------------------ boot
async function boot(): Promise<void> {
  const fill = document.getElementById('boot-fill')!;
  const label = document.getElementById('boot-label')!;
  try {
    ctx = await createRenderer(canvas);
  } catch (e) {
    label.textContent = 'Your browser could not start WebGPU or WebGL2.';
    console.error(e);
    return;
  }
  initLoaders(ctx.renderer);
  quality = settings.quality === 'auto' ? guessQuality(ctx.isWebGPU) : settings.quality;
  const q = new URLSearchParams(location.search).get('quality');
  if (q && q in PRESETS) quality = q as QualityName;
  ctx.applyPreset(effectivePreset());
  showroom = new Showroom(effectivePreset(), load().livery);
  const progress = new Progress();
  progress.onChange = (f) => {
    fill.style.width = `${Math.round(f * 100)}%`;
    label.textContent = `Loading showroom · ${Math.round(f * 100)}%`;
  };
  await showroom.load(progress);
  post = new PostStack(ctx.renderer, showroom.scene, showroom.camera, effectivePreset());
  post.setGrade(GRADES.studio);
  try {
    await ctx.renderer.compileAsync(showroom.scene, showroom.camera);
  } catch {
    /* ignore */
  }
  touch = new TouchControls();
  touch.onPause = () => (state === 'race' ? pause() : undefined);
  document.body.append(touch.root);
  addEventListener('resize', () => session?.resize());
  addEventListener('pointerdown', () => audio.unlock(), { once: true });
  addEventListener('keydown', () => audio.unlock(), { once: true });
  addEventListener('blur', () => pause());
  document.addEventListener('visibilitychange', () => document.hidden && pause());
  state = 'menu';
  push(menuScreen());
  const bootEl = document.getElementById('boot')!;
  bootEl.classList.add('hide');
  setTimeout(() => bootEl.remove(), 600);
  ctx.renderer.setAnimationLoop(frame);
  // music starts on the first gesture (autoplay policy)
  const startMusic = () => audio.music?.play(state === 'menu' ? 'menu' : 'costa');
  addEventListener('pointerdown', startMusic, { once: true });
  addEventListener('keydown', startMusic, { once: true });

  // Test hooks (used by the Playwright smoke test).
  Object.assign(window, {
    __md: {
      state: () => state,
      start: (trackId: keyof typeof TRACKS, mode: RaceMode = 'race') => startRace({ trackId, mode, laps: 3, difficulty: 'normal', livery: load().livery }),
      autopilot: (a: Partial<typeof input.state> | null) => (input.autopilot = a),
      speed: () => session?.race.player.car.speedKmh ?? 0,
      phase: () => session?.race.phase,
      finishNow: () => session?.onFinish?.(),
      THREE,
    },
  });
}

void boot();
