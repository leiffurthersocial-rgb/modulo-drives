/**
 * Tiny DOM toolkit for the overlay UI: element builder, focusable screens with
 * keyboard / gamepad / pointer navigation, and the shared control widgets.
 */
import { audio } from '../audio/audio.ts';
import { input } from '../input/input.ts';

type Child = Node | string | number | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'html') el.innerHTML = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export interface Focusable {
  el: HTMLElement;
  activate?: () => void;
  adjust?: (dir: -1 | 1) => void;
}

export class Screen {
  readonly root: HTMLElement;
  items: Focusable[] = [];
  focus = 0;
  onBack: (() => void) | null = null;
  /** Arrange focus horizontally (cards) instead of vertically. */
  horizontal = false;

  constructor(className: string) {
    this.root = h('div', { class: `screen ${className}` });
  }

  add(f: Focusable): Focusable {
    const i = this.items.length;
    this.items.push(f);
    f.el.addEventListener('pointerenter', () => this.setFocus(i, false));
    f.el.addEventListener('click', (e) => {
      e.preventDefault();
      this.setFocus(i, false);
      audio.unlock();
      if (f.activate) { audio.uiConfirm(); f.activate(); }
      else if (f.adjust) {
        const r = f.el.getBoundingClientRect();
        f.adjust((e as MouseEvent).clientX < r.left + r.width * 0.55 ? -1 : 1);
        audio.uiMove();
      }
    });
    if (i === this.focus) f.el.classList.add('focus');
    return f;
  }

  setFocus(i: number, sound = true): void {
    if (!this.items.length) return;
    i = (i + this.items.length) % this.items.length;
    if (i === this.focus && this.items[i]!.el.classList.contains('focus')) return;
    this.items[this.focus]?.el.classList.remove('focus');
    this.focus = i;
    this.items[i]!.el.classList.add('focus');
    this.items[i]!.el.scrollIntoView?.({ block: 'nearest' });
    if (sound) audio.uiMove();
  }

  /** Poll input edges; call once per frame while this screen is on top. */
  update(): void {
    const cur = this.items[this.focus];
    const prev = this.horizontal ? 'left' : 'up';
    const next = this.horizontal ? 'right' : 'down';
    if (input.pressed(prev)) this.setFocus(this.focus - 1);
    if (input.pressed(next)) this.setFocus(this.focus + 1);
    if (!this.horizontal) {
      if (input.pressed('left') && cur?.adjust) { cur.adjust(-1); audio.uiMove(); }
      if (input.pressed('right') && cur?.adjust) { cur.adjust(1); audio.uiMove(); }
    } else {
      if (input.pressed('up')) this.setFocus(this.focus - 1);
      if (input.pressed('down')) this.setFocus(this.focus + 1);
    }
    if (input.pressed('confirm') && cur) {
      if (cur.activate) { audio.uiConfirm(); cur.activate(); }
      else if (cur.adjust) { cur.adjust(1); audio.uiMove(); }
    }
    if (input.pressed('back') && this.onBack) { audio.uiBack(); this.onBack(); }
  }
}

/** Menu button. */
export function button(label: string, hint = '', primary = false): HTMLButtonElement {
  return h('button', { class: `item${primary ? ' primary' : ''}` }, h('span', {}, label), hint ? h('span', { class: 'hint' }, hint) : null);
}

/** Selector row: label + ‹ value ›. */
export function selector<T>(label: string, options: { value: T; label: string }[], get: () => T, set: (v: T) => void): Focusable {
  const val = h('span', { class: 'value' });
  const el = h('button', { class: 'item' }, h('span', {}, label), val);
  const render = () => {
    const o = options.find((x) => x.value === get()) ?? options[0]!;
    val.replaceChildren(h('span', { class: 'arrow' }, '‹'), o.label, h('span', { class: 'arrow' }, '›'));
  };
  render();
  return {
    el,
    adjust: (d) => {
      const i = Math.max(0, options.findIndex((x) => x.value === get()));
      set(options[(i + d + options.length) % options.length]!.value);
      render();
    },
  };
}

export function slider(label: string, get: () => number, set: (v: number) => void, step = 0.1): Focusable {
  const fill = h('i');
  const pct = h('span');
  const el = h('button', { class: 'item' }, h('span', {}, label), h('span', { class: 'value' }, h('span', { class: 'slider' }, fill), pct));
  const render = () => {
    fill.style.width = `${Math.round(get() * 100)}%`;
    pct.textContent = `${Math.round(get() * 100)}`.padStart(3, ' ');
  };
  render();
  return {
    el,
    adjust: (d) => {
      set(Math.min(1, Math.max(0, Math.round((get() + d * step) * 100) / 100)));
      render();
    },
  };
}

export function toggle(label: string, get: () => boolean, set: (v: boolean) => void): Focusable {
  const t = h('span', { class: 'toggle' });
  const el = h('button', { class: 'item' }, h('span', {}, label), h('span', { class: 'value' }, t));
  const render = () => t.classList.toggle('on', get());
  render();
  return {
    el,
    adjust: () => {
      set(!get());
      render();
    },
  };
}

export function hints(...pairs: [string, string][]): HTMLElement {
  return h('div', { class: 'footer-hints' }, ...pairs.map(([k, label]) => h('span', {}, h('span', { class: 'key' }, k), label)));
}
