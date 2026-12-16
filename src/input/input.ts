/**
 * Unified input. Keyboard, gamepad and touch all write into one ActionState.
 * Keyboard steering is ramped so digital keys feel analogue.
 */
import { approach, clamp } from '../core/math.ts';
import { settings } from '../core/settings.ts';

export interface ActionState {
  steer: number; // -1 (left) .. 1 (right)
  throttle: number; // 0..1
  brake: number; // 0..1
  handbrake: boolean;
  boost: boolean;
}

export type Device = 'keyboard' | 'gamepad' | 'touch';
type Edge = 'camera' | 'reset' | 'pause' | 'confirm' | 'back' | 'up' | 'down' | 'left' | 'right';

const KEYMAP: Record<string, string> = {
  KeyW: 'throttle', ArrowUp: 'throttle',
  KeyS: 'brake', ArrowDown: 'brake',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'handbrake',
  ShiftLeft: 'boost', ShiftRight: 'boost', KeyN: 'boost',
};
const EDGE_KEYS: Record<string, Edge[]> = {
  KeyC: ['camera'], KeyR: ['reset'], Escape: ['pause', 'back'], KeyP: ['pause'],
  Enter: ['confirm'], ArrowUp: ['up'], ArrowDown: ['down'], ArrowLeft: ['left'], ArrowRight: ['right'],
  Backspace: ['back'],
};

export class Input {
  readonly state: ActionState = { steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false };
  device: Device = 'keyboard';
  private keys = new Set<string>();
  private edges = new Set<Edge>();
  private padPrev: boolean[] = [];
  private touch = { steer: 0, throttle: 0, brake: 0, boost: false, handbrake: false, active: false };
  enabled = true;
  /** Scripted override (used by automated smoke tests / attract mode). */
  autopilot: Partial<ActionState> | null = null;

  constructor() {
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.target instanceof HTMLInputElement) return;
      this.device = 'keyboard';
      this.keys.add(KEYMAP[e.code] ?? e.code);
      for (const edge of EDGE_KEYS[e.code] ?? []) this.edges.add(edge);
      if (KEYMAP[e.code] || e.code === 'Space') e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(KEYMAP[e.code] ?? e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  /** Consume a one-shot action. */
  pressed(edge: Edge): boolean {
    const had = this.edges.has(edge);
    this.edges.delete(edge);
    return had;
  }

  clearEdges(): void {
    this.edges.clear();
  }

  setTouch(t: Partial<typeof this.touch>): void {
    Object.assign(this.touch, t);
    this.touch.active = true;
    this.device = 'touch';
  }

  /** Poll once per frame. */
  update(frameDt: number): void {
    const s = this.state;
    const k = this.keys;
    // --- gamepad
    let padSteer = 0, padThrottle = 0, padBrake = 0, padHand = false, padBoost = false, padActive = false;
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const ax = p.axes[0] ?? 0;
      const dead = 0.12;
      const mag = Math.abs(ax);
      const shaped = mag < dead ? 0 : Math.sign(ax) * Math.pow((mag - dead) / (1 - dead), 1.6);
      const btn = (i: number) => p.buttons[i]?.value ?? 0;
      const pressed = (i: number) => !!p.buttons[i]?.pressed;
      padSteer = shaped;
      padThrottle = Math.max(btn(7), pressed(0) ? 1 : 0);
      padBrake = Math.max(btn(6), pressed(2) ? 1 : 0);
      padHand = pressed(1) || pressed(5);
      padBoost = pressed(4) || pressed(3);
      const edgeMap: [number, Edge][] = [[9, 'pause'], [8, 'back'], [3, 'camera'], [12, 'up'], [13, 'down'], [14, 'left'], [15, 'right'], [0, 'confirm'], [1, 'back']];
      for (const [i, edge] of edgeMap) {
        if (pressed(i) && !this.padPrev[i]) this.edges.add(edge);
      }
      if (pressed(10)) this.edges.add('reset');
      this.padPrev = p.buttons.map((b) => b.pressed);
      if (mag > dead || padThrottle > 0.05 || padBrake > 0.05 || p.buttons.some((b) => b.pressed)) padActive = true;
      break;
    }
    if (padActive) this.device = 'gamepad';

    if (!this.enabled) {
      s.steer = 0; s.throttle = 0; s.brake = 0; s.handbrake = false; s.boost = false;
      return;
    }

    if (this.autopilot) {
      Object.assign(s, { steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false }, this.autopilot);
      return;
    }

    if (this.device === 'gamepad') {
      s.steer = padSteer * settings.steeringSensitivity;
      s.throttle = padThrottle;
      s.brake = padBrake;
      s.handbrake = padHand;
      s.boost = padBoost;
    } else if (this.device === 'touch' && this.touch.active) {
      s.steer = this.touch.steer;
      s.throttle = this.touch.throttle;
      s.brake = this.touch.brake;
      s.handbrake = this.touch.handbrake;
      s.boost = this.touch.boost;
    } else {
      const target = (k.has('right') ? 1 : 0) - (k.has('left') ? 1 : 0);
      // Faster attack when reversing direction, quick release to centre.
      const reversing = target !== 0 && Math.sign(target) !== Math.sign(s.steer) && s.steer !== 0;
      const rate = (target === 0 ? 7 : reversing ? 9 : 4.2) * settings.steeringSensitivity;
      s.steer = approach(s.steer, target, rate * frameDt);
      s.throttle = approach(s.throttle, k.has('throttle') ? 1 : 0, 8 * frameDt);
      s.brake = approach(s.brake, k.has('brake') ? 1 : 0, 10 * frameDt);
      s.handbrake = k.has('handbrake');
      s.boost = k.has('boost');
    }
    s.steer = clamp(s.steer, -1, 1);
  }

  /** Haptics where supported (Chrome dual-rumble). */
  rumble(strong: number, weak: number, ms: number): void {
    if (this.device !== 'gamepad') return;
    for (const p of navigator.getGamepads?.() ?? []) {
      const act = (p as Gamepad & { vibrationActuator?: { playEffect?: (t: string, o: object) => Promise<unknown> } })?.vibrationActuator;
      act?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }).catch(() => {});
    }
  }
}

export const input = new Input();
