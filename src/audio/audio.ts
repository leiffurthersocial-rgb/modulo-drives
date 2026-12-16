/**
 * Procedural audio (RESEARCH §5). Everything is synthesised with Web Audio:
 *  - Engine: a V8-like PeriodicWave (strong 4th-order firing harmonics over a
 *    half-order burble) pitched from RPM, crossfaded on/off-load through a
 *    load-dependent low-pass, plus intake noise and lift-off crackle.
 *  - Tyres: resonant band-passed noise driven by slip; road rumble by surface.
 *  - Wind: low-passed noise ∝ v².
 *  - One-shots: impacts, shifts, boost, countdown, UI.
 *  - AI engines: simple positional voices (PannerNode, HRTF).
 * Bus: sfx + music → master (with a pause low-pass) → compressor → out.
 */
import { clamp, lerp, smoothstep } from '../core/math.ts';
import { settings, onSettingsChange } from '../core/settings.ts';
import { Music } from './music.ts';

let ctx: AudioContext | null = null;

function makeNoise(c: AudioContext, seconds = 2, brown = false): AudioBuffer {
  const b = c.createBuffer(1, c.sampleRate * seconds, c.sampleRate);
  const d = b.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    } else d[i] = w;
  }
  return b;
}

function engineWave(c: AudioContext): PeriodicWave {
  // Harmonics of the 4-stroke cycle frequency (rpm/120). A cross-plane V8 fires
  // 4 times per cycle: emphasise multiples of 4, keep uneven half-orders for burble.
  const N = 40;
  const real = new Float32Array(N), imag = new Float32Array(N);
  for (let h = 1; h < N; h++) {
    let a = 0.18 / h;
    if (h % 4 === 0) a = 1.0 / Math.sqrt(h / 4);
    else if (h % 2 === 0) a = 0.32 / Math.sqrt(h);
    if (h === 2) a = 0.5;
    imag[h] = a * (h % 3 === 0 ? -1 : 1);
    real[h] = a * 0.25 * Math.sin(h * 1.7);
  }
  return c.createPeriodicWave(real, imag);
}

class EngineVoice {
  readonly out: GainNode;
  private oscA: OscillatorNode;
  private oscB: OscillatorNode;
  private sub: OscillatorNode;
  private filter: BiquadFilterNode;
  private shaper: WaveShaperNode;
  private onGain: GainNode;
  private offGain: GainNode;
  private intake: GainNode;
  private intakeFilter: BiquadFilterNode;

  constructor(private c: AudioContext, wave: PeriodicWave, noise: AudioBuffer, dest: AudioNode, private detail = true) {
    this.out = c.createGain();
    this.out.gain.value = 0;
    this.filter = c.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = 0.9;
    this.shaper = c.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 2.2) / Math.tanh(2.2);
    }
    this.shaper.curve = curve;
    this.onGain = c.createGain();
    this.offGain = c.createGain();
    this.oscA = c.createOscillator();
    this.oscA.setPeriodicWave(wave);
    this.oscB = c.createOscillator();
    this.oscB.setPeriodicWave(wave);
    this.oscB.detune.value = 9;
    this.sub = c.createOscillator();
    this.sub.type = 'triangle';
    const subGain = c.createGain();
    subGain.gain.value = 0.35;
    this.oscA.connect(this.onGain);
    this.oscB.connect(this.onGain);
    this.oscA.connect(this.offGain);
    this.sub.connect(subGain).connect(this.onGain);
    this.onGain.connect(this.shaper).connect(this.filter);
    const offFilter = c.createBiquadFilter();
    offFilter.type = 'lowpass';
    offFilter.frequency.value = 700;
    this.offGain.connect(offFilter).connect(this.filter);
    this.filter.connect(this.out).connect(dest);
    // intake / induction roar
    const n = c.createBufferSource();
    n.buffer = noise;
    n.loop = true;
    this.intakeFilter = c.createBiquadFilter();
    this.intakeFilter.type = 'bandpass';
    this.intakeFilter.Q.value = 2.5;
    this.intake = c.createGain();
    this.intake.gain.value = 0;
    n.connect(this.intakeFilter).connect(this.intake).connect(this.out);
    for (const o of [this.oscA, this.oscB, this.sub, n]) o.start();
  }

  set(rpm: number, throttle: number, volume: number): void {
    const t = this.c.currentTime;
    const f = rpm / 120;
    const k = 0.04;
    this.oscA.frequency.setTargetAtTime(f, t, k * 0.5);
    this.oscB.frequency.setTargetAtTime(f, t, k * 0.5);
    this.sub.frequency.setTargetAtTime(f * 2, t, k * 0.5);
    const load = clamp(throttle, 0, 1);
    this.onGain.gain.setTargetAtTime(lerp(0.12, 0.55, load), t, 0.05);
    this.offGain.gain.setTargetAtTime(lerp(0.5, 0.05, load), t, 0.05);
    this.filter.frequency.setTargetAtTime(400 + rpm * lerp(0.18, 0.55, load), t, 0.05);
    if (this.detail) {
      this.intakeFilter.frequency.setTargetAtTime(500 + rpm * 0.35, t, 0.05);
      this.intake.gain.setTargetAtTime(load * smoothstep(2500, 7000, rpm) * 0.12, t, 0.05);
    }
    this.out.gain.setTargetAtTime(volume, t, 0.08);
  }
}

class Loop {
  readonly gain: GainNode;
  readonly filter: BiquadFilterNode;
  readonly src: AudioBufferSourceNode;
  constructor(c: AudioContext, buf: AudioBuffer, type: BiquadFilterType, freq: number, q: number, dest: AudioNode) {
    this.src = c.createBufferSource();
    this.src.buffer = buf;
    this.src.loop = true;
    this.filter = c.createBiquadFilter();
    this.filter.type = type;
    this.filter.frequency.value = freq;
    this.filter.Q.value = q;
    this.gain = c.createGain();
    this.gain.gain.value = 0;
    this.src.connect(this.filter).connect(this.gain).connect(dest);
    this.src.start(0, Math.random() * 1.5);
  }
}

export interface CarAudioState {
  rpm: number;
  throttle: number;
  speed: number; // m/s
  slide: number; // 0..1
  surfaceRough: number; // 0 road .. 1 grass/sand
  boost: boolean;
}

export interface Voice3D {
  x: number; y: number; z: number;
  rpm: number; throttle: number;
}

class Audio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private musicBus!: GainNode;
  private pauseFilter!: BiquadFilterNode;
  private noise!: AudioBuffer;
  private brown!: AudioBuffer;
  private wave!: PeriodicWave;
  private engine: EngineVoice | null = null;
  private tyre!: Loop;
  private squeal!: Loop;
  private wind!: Loop;
  private rumble!: Loop;
  private boostLoop!: Loop;
  private aiVoices: { v: EngineVoice; p: PannerNode }[] = [];
  music: Music | null = null;
  private lastThrottle = 0;
  private crackle = 0;

  /** Must be called from a user gesture. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const c = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx = c;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.attack.value = 0.005;
    comp.release.value = 0.2;
    this.pauseFilter = c.createBiquadFilter();
    this.pauseFilter.type = 'lowpass';
    this.pauseFilter.frequency.value = 20000;
    this.master = c.createGain();
    this.sfx = c.createGain();
    this.musicBus = c.createGain();
    this.sfx.connect(this.pauseFilter);
    this.musicBus.connect(this.pauseFilter);
    this.pauseFilter.connect(this.master).connect(comp).connect(c.destination);
    this.noise = makeNoise(c);
    this.brown = makeNoise(c, 2, true);
    this.wave = engineWave(c);
    this.tyre = new Loop(c, this.noise, 'bandpass', 900, 1.2, this.sfx);
    this.squeal = new Loop(c, this.noise, 'bandpass', 1250, 14, this.sfx);
    this.wind = new Loop(c, this.noise, 'lowpass', 600, 0.5, this.sfx);
    this.rumble = new Loop(c, this.brown, 'lowpass', 160, 0.7, this.sfx);
    this.boostLoop = new Loop(c, this.noise, 'bandpass', 2400, 0.8, this.sfx);
    this.music = new Music(c, this.musicBus);
    this.applyVolumes();
    onSettingsChange(() => this.applyVolumes());
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(settings.masterVolume, t, 0.05);
    this.sfx.gain.setTargetAtTime(settings.sfxVolume, t, 0.05);
    this.musicBus.gain.setTargetAtTime(settings.musicVolume * 0.55, t, 0.05);
  }

  setPaused(p: boolean): void {
    if (!this.ctx) return;
    this.pauseFilter.frequency.setTargetAtTime(p ? 600 : 20000, this.ctx.currentTime, 0.08);
  }

  /** Start/stop the player-car layers. */
  startCar(aiCount: number): void {
    const c = this.ctx;
    if (!c) return;
    this.stopCar();
    this.engine = new EngineVoice(c, this.wave, this.noise, this.sfx);
    for (let i = 0; i < aiCount; i++) {
      const p = c.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 8;
      p.maxDistance = 300;
      p.rolloffFactor = 1.4;
      p.connect(this.sfx);
      const v = new EngineVoice(c, this.wave, this.noise, p, false);
      this.aiVoices.push({ v, p });
    }
  }

  stopCar(): void {
    const t = this.ctx?.currentTime ?? 0;
    this.engine?.out.gain.setTargetAtTime(0, t, 0.05);
    const e = this.engine;
    setTimeout(() => e?.out.disconnect(), 400);
    this.engine = null;
    for (const a of this.aiVoices) {
      a.v.out.gain.setTargetAtTime(0, t, 0.05);
      setTimeout(() => a.p.disconnect(), 400);
    }
    this.aiVoices = [];
    for (const l of [this.tyre, this.squeal, this.wind, this.rumble, this.boostLoop]) l?.gain.gain.setTargetAtTime(0, t, 0.05);
  }

  updateCar(s: CarAudioState): void {
    const c = this.ctx;
    if (!c || !this.engine) return;
    const t = c.currentTime;
    this.engine.set(s.rpm, s.throttle, 0.55);
    // lift-off crackle
    if (this.lastThrottle > 0.7 && s.throttle < 0.2 && s.rpm > 4500) this.crackle = 0.5;
    this.lastThrottle = s.throttle;
    if (this.crackle > 0 && Math.random() < 0.35) this.pop(0.15 + Math.random() * 0.2);
    this.crackle -= 1 / 60;
    const v = Math.abs(s.speed);
    this.tyre.gain.gain.setTargetAtTime(s.slide * 0.25 * smoothstep(2, 10, v), t, 0.04);
    this.tyre.filter.frequency.setTargetAtTime(600 + v * 8, t, 0.05);
    this.squeal.gain.gain.setTargetAtTime(s.slide * s.slide * 0.5 * (1 - s.surfaceRough) * smoothstep(4, 14, v), t, 0.03);
    this.squeal.filter.frequency.setTargetAtTime(1100 + s.slide * 300 + Math.sin(t * 7) * 40, t, 0.05);
    this.wind.gain.gain.setTargetAtTime(Math.min(0.32, v * v * 0.00007), t, 0.1);
    this.wind.filter.frequency.setTargetAtTime(400 + v * 20, t, 0.1);
    this.rumble.gain.gain.setTargetAtTime(smoothstep(0, 40, v) * (0.18 + s.surfaceRough * 0.5), t, 0.08);
    this.rumble.filter.frequency.setTargetAtTime(90 + v * 2 + s.surfaceRough * 200, t, 0.1);
    this.boostLoop.gain.gain.setTargetAtTime(s.boost ? 0.14 : 0, t, s.boost ? 0.05 : 0.2);
  }

  updateListener(px: number, py: number, pz: number, fx: number, fy: number, fz: number): void {
    const c = this.ctx;
    if (!c) return;
    const l = c.listener;
    const t = c.currentTime;
    if (l.positionX) {
      l.positionX.setValueAtTime(px, t); l.positionY.setValueAtTime(py, t); l.positionZ.setValueAtTime(pz, t);
      l.forwardX.setValueAtTime(fx, t); l.forwardY.setValueAtTime(fy, t); l.forwardZ.setValueAtTime(fz, t);
      l.upX.setValueAtTime(0, t); l.upY.setValueAtTime(1, t); l.upZ.setValueAtTime(0, t);
    } else {
      (l as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(px, py, pz);
    }
  }

  updateAi(voices: Voice3D[]): void {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    voices.forEach((s, i) => {
      const a = this.aiVoices[i];
      if (!a) return;
      a.p.positionX.setTargetAtTime(s.x, t, 0.03);
      a.p.positionY.setTargetAtTime(s.y, t, 0.03);
      a.p.positionZ.setTargetAtTime(s.z, t, 0.03);
      a.v.set(s.rpm, s.throttle, 0.35);
    });
  }

  // --------------------------------------------------------------- one-shots
  private burst(dur: number, freq: number, q: number, gain: number, type: BiquadFilterType = 'bandpass', when = 0): void {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime + when;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(this.sfx);
    s.start(t, Math.random());
    s.stop(t + dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', endFreq?: number, when = 0, dest?: AudioNode): void {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime + when;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest ?? this.sfx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  pop(g: number): void {
    this.burst(0.06, 300 + Math.random() * 500, 1.5, g, 'bandpass');
  }

  impact(strength: number): void {
    const s = clamp(strength, 0.05, 1);
    this.tone(90, 0.35, 0.6 * s, 'sine', 40);
    this.burst(0.25 + s * 0.3, 1800, 0.6, 0.5 * s, 'lowpass');
    this.burst(0.12, 4200, 2, 0.25 * s, 'bandpass', 0.01);
  }

  shift(up: boolean): void {
    this.burst(0.05, 2600, 3, 0.12, 'bandpass');
    if (up) this.pop(0.18);
  }

  boostStart(): void {
    this.burst(0.6, 900, 0.7, 0.25, 'lowpass');
    this.tone(180, 0.5, 0.15, 'sawtooth', 420);
  }

  countdown(value: number): void {
    this.tone(value === 0 ? 880 : 440, value === 0 ? 0.6 : 0.25, 0.3, 'square');
  }

  lap(best: boolean): void {
    this.tone(660, 0.12, 0.18, 'triangle');
    this.tone(best ? 1320 : 880, 0.25, 0.18, 'triangle', undefined, 0.12);
  }

  gate(): void {
    this.tone(220, 0.9, 0.18, 'sawtooth', 880);
    this.burst(0.8, 3000, 1, 0.12, 'highpass', 0.05);
  }

  uiMove(): void {
    this.tone(1400, 0.05, 0.06, 'sine');
  }

  uiConfirm(): void {
    this.tone(880, 0.07, 0.09, 'triangle');
    this.tone(1760, 0.1, 0.07, 'triangle', undefined, 0.05);
  }

  uiBack(): void {
    this.tone(700, 0.08, 0.08, 'triangle', 420);
  }
}

export const audio = new Audio();
export function audioContext(): AudioContext | null {
  return ctx;
}
