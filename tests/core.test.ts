import { beforeEach, describe, expect, it } from 'vitest';
import { clamp, damp, formatTime, lerp, rng, smoothstep, springStep, wrapAngle } from '../src/core/math.ts';
import { FixedLoop } from '../src/core/loop.ts';
import { _resetCache, load, save } from '../src/core/save.ts';
import { Emitter } from '../src/core/events.ts';

describe('math', () => {
  it('clamps, lerps and smoothsteps', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(lerp(2, 4, 0.5)).toBe(3);
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5);
    expect(smoothstep(0, 1, -1)).toBe(0);
  });
  it('damp is frame-rate independent', () => {
    let a = 0, b = 0;
    for (let i = 0; i < 60; i++) a = damp(a, 1, 5, 1 / 60);
    for (let i = 0; i < 240; i++) b = damp(b, 1, 5, 1 / 240);
    expect(a).toBeCloseTo(b, 5);
  });
  it('critically damped spring settles without overshoot', () => {
    let s = { x: 0, v: 0 };
    let max = 0;
    for (let i = 0; i < 600; i++) { s = springStep(s, 1, 8, 1 / 120); max = Math.max(max, s.x); }
    expect(s.x).toBeCloseTo(1, 3);
    expect(max).toBeLessThanOrEqual(1.0001);
  });
  it('wraps angles into [-π, π]', () => {
    expect(Math.abs(wrapAngle(3 * Math.PI))).toBeCloseTo(Math.PI);
    expect(Math.abs(wrapAngle(-3 * Math.PI / 2) - Math.PI / 2)).toBeLessThan(1e-9);
  });
  it('seeded rng is deterministic and in [0, 1)', () => {
    const a = rng(7), b = rng(7);
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
  it('formats lap times', () => {
    expect(formatTime(83456)).toBe('1:23.456');
    expect(formatTime(0)).toBe('--:--.---');
    expect(formatTime(Infinity)).toBe('--:--.---');
  });
});

describe('fixed loop', () => {
  it('steps at a fixed dt and returns interpolation alpha', () => {
    const loop = new FixedLoop(1 / 120, 8);
    let n = 0;
    const alpha = loop.advance(1 / 60 + 1 / 240, () => n++);
    expect(n).toBe(2);
    expect(alpha).toBeCloseTo(0.5, 5);
  });
  it('drops the backlog after maxSteps (no spiral of death)', () => {
    const loop = new FixedLoop(1 / 120, 4);
    let n = 0;
    loop.advance(0.2, () => n++);
    expect(n).toBe(4);
    expect(loop.accumulator).toBe(0);
  });
});

describe('save', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    _resetCache();
  });
  it('round-trips and survives corrupt data', () => {
    save((d) => (d.bestLaps['costa:base'] = 81234));
    _resetCache();
    expect(load().bestLaps['costa:base']).toBe(81234);
    globalThis.localStorage.setItem('modulo-drives:v1', '{not json');
    _resetCache();
    expect(load().bestLaps).toEqual({});
  });
  it('keeps working when storage throws', () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
    };
    _resetCache();
    expect(() => save((d) => (d.livery = 2))).not.toThrow();
    expect(load().livery).toBe(2);
  });
});

describe('events', () => {
  it('emits to subscribers and unsubscribes', () => {
    const e = new Emitter<{ x: number }>();
    const got: number[] = [];
    const off = e.on('x', (v) => got.push(v));
    e.emit('x', 1);
    off();
    e.emit('x', 2);
    expect(got).toEqual([1]);
  });
});
