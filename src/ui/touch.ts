/**
 * Touch controls: a floating steering stick on the left half (drag distance =
 * steering), and throttle / brake / boost / handbrake buttons on the right.
 * Shown automatically on coarse-pointer devices or on first touch.
 */
import { input } from '../input/input.ts';
import { h } from './dom.ts';

export class TouchControls {
  readonly root: HTMLElement;
  private knob = h('div', { class: 'knob' });
  private steerId: number | null = null;
  private originX = 0;
  onPause: (() => void) | null = null;

  constructor() {
    const steer = h('div', { class: 'zone steer' }, this.knob);
    const btn = (cls: string, label: string, key: 'throttle' | 'brake' | 'boost' | 'handbrake') => {
      const b = h('div', { class: `btn ${cls}` }, label);
      const set = (on: boolean) => {
        b.classList.toggle('on', on);
        if (key === 'throttle' || key === 'brake') input.setTouch({ [key]: on ? 1 : 0 });
        else input.setTouch({ [key]: on });
      };
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); set(true); });
      b.addEventListener('pointerup', () => set(false));
      b.addEventListener('pointercancel', () => set(false));
      return b;
    };
    const pause = h('div', { class: 'btn pause' }, 'II');
    pause.addEventListener('pointerdown', (e) => { e.preventDefault(); this.onPause?.(); });
    this.root = h('div', { class: 'touch' }, steer, btn('gas', 'GAS', 'throttle'), btn('brk', 'BRAKE', 'brake'), btn('nos', 'BOOST', 'boost'), btn('hb', 'DRIFT', 'handbrake'), pause);

    steer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.steerId = e.pointerId;
      steer.setPointerCapture(e.pointerId);
      this.originX = e.clientX;
      const r = steer.getBoundingClientRect();
      this.knob.style.left = `${e.clientX - r.left}px`;
      this.knob.style.top = `${e.clientY - r.top}px`;
      this.knob.classList.add('on');
      input.setTouch({ steer: 0 });
    });
    steer.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.steerId) return;
      const range = Math.min(110, innerWidth * 0.12);
      const s = Math.max(-1, Math.min(1, (e.clientX - this.originX) / range));
      input.setTouch({ steer: Math.sign(s) * Math.pow(Math.abs(s), 1.3) });
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.steerId) return;
      this.steerId = null;
      this.knob.classList.remove('on');
      input.setTouch({ steer: 0 });
    };
    steer.addEventListener('pointerup', end);
    steer.addEventListener('pointercancel', end);

    const coarse = matchMedia('(pointer: coarse)').matches;
    this.root.classList.toggle('on', coarse);
    addEventListener('touchstart', () => this.root.classList.add('on'), { once: true, passive: true });
  }
}
