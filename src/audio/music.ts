/**
 * Procedural, layered music (RESEARCH §5.4: vertical layering). A look-ahead
 * scheduler plays drums, bass, pads and an arpeggio for one of three moods;
 * `intensity` (0..1) adds or removes layers so the score follows the race
 * (menu → grid → racing → final lap).
 */
type Style = 'menu' | 'costa' | 'neon';

interface StyleDef {
  bpm: number;
  chords: number[][]; // MIDI notes per bar
  bass: number[]; // root per bar
  swing: number;
  wave: OscillatorType;
  arpPattern: number[]; // indices into chord, -1 rest
  padCutoff: number;
}

const STYLES: Record<Style, StyleDef> = {
  menu: {
    bpm: 92, swing: 0, wave: 'triangle', padCutoff: 1400,
    chords: [[62, 66, 69, 73], [59, 62, 66, 69], [55, 59, 62, 66], [57, 61, 64, 69]],
    bass: [38, 35, 31, 33],
    arpPattern: [0, -1, 2, -1, 1, -1, 3, -1, 2, -1, 1, -1, 3, -1, 2, -1],
  },
  costa: {
    bpm: 118, swing: 0.06, wave: 'triangle', padCutoff: 2200,
    chords: [[60, 64, 67, 71, 74], [57, 60, 64, 67, 71], [53, 57, 60, 64, 67], [55, 59, 62, 64, 69]],
    bass: [36, 33, 29, 31],
    arpPattern: [0, 2, 4, 2, 1, 3, 4, 3, 0, 2, 4, 2, 3, 1, 4, 2],
  },
  neon: {
    bpm: 112, swing: 0, wave: 'sawtooth', padCutoff: 1600,
    chords: [[57, 60, 64, 69], [53, 57, 60, 65], [60, 64, 67, 72], [55, 59, 62, 67]],
    bass: [33, 29, 36, 31],
    arpPattern: [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1, 3, 2, 1, 0],
  },
};

const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export class Music {
  private out: GainNode;
  private delay: DelayNode;
  private noise: AudioBuffer;
  private style: Style | null = null;
  private step = 0;
  private nextTime = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  intensity = 0.3;

  constructor(private c: AudioContext, dest: AudioNode) {
    this.out = c.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.delay = c.createDelay(1);
    const fb = c.createGain();
    fb.gain.value = 0.33;
    const dl = c.createBiquadFilter();
    dl.type = 'lowpass';
    dl.frequency.value = 2500;
    this.delay.connect(dl).connect(fb).connect(this.delay);
    const wet = c.createGain();
    wet.gain.value = 0.35;
    dl.connect(wet).connect(this.out);
    this.noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  play(style: Style): void {
    if (this.style === style) return;
    const t = this.c.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, 0.25);
    const start = () => {
      this.style = style;
      this.step = 0;
      this.nextTime = this.c.currentTime + 0.1;
      this.delay.delayTime.value = (60 / STYLES[style].bpm) * 0.75;
      this.out.gain.setTargetAtTime(1, this.c.currentTime, 0.6);
      if (!this.timer) this.timer = setInterval(() => this.schedule(), 25);
    };
    if (this.style) setTimeout(start, 700);
    else start();
  }

  stop(): void {
    this.out.gain.setTargetAtTime(0, this.c.currentTime, 0.3);
    setTimeout(() => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.style = null;
    }, 900);
  }

  private schedule(): void {
    if (!this.style) return;
    const S = STYLES[this.style];
    const sixteenth = 60 / S.bpm / 4;
    while (this.nextTime < this.c.currentTime + 0.15) {
      const t = this.nextTime + (this.step % 2 === 1 ? S.swing * sixteenth : 0);
      this.tick(S, this.step, t, sixteenth);
      this.nextTime += sixteenth;
      this.step++;
    }
  }

  private tick(S: StyleDef, step: number, t: number, s16: number): void {
    const bar = Math.floor(step / 16) % S.chords.length;
    const pos = step % 16;
    const chord = S.chords[bar]!;
    const I = this.intensity;
    const isMenu = this.style === 'menu';
    if (pos === 0) this.pad(chord, t, s16 * 16, S);
    // drums
    if (!isMenu && I > 0.25) {
      if (pos % 4 === 0) this.kick(t);
      if (I > 0.45 && (pos === 4 || pos === 12)) this.snare(t);
      if (I > 0.35 && pos % 2 === 1) this.hat(t, pos % 4 === 3 ? 0.07 : 0.04);
      if (I > 0.85 && pos % 2 === 0 && pos % 4 !== 0) this.hat(t, 0.025);
    } else if (isMenu && pos === 0) this.kick(t, 0.25);
    // bass
    if (!isMenu && I > 0.2) {
      const root = S.bass[bar]!;
      const pattern = this.style === 'neon' ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 3, 6, 8, 11, 14];
      if (pattern.includes(pos)) this.bassNote(hz(root + (pos === 14 ? 12 : 0)), t, s16 * 1.6, S);
    } else if (isMenu && (pos === 0 || pos === 8)) this.bassNote(hz(S.bass[bar]!), t, s16 * 7, S);
    // arp
    if (I > (isMenu ? 0 : 0.55)) {
      const ai = S.arpPattern[pos]!;
      if (ai >= 0) this.pluck(hz(chord[ai % chord.length]! + 12), t, s16 * 1.5, S, isMenu ? 0.04 : 0.05);
    }
  }

  private env(g: GainNode, t: number, a: number, peak: number, d: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  private kick(t: number, v = 0.5): void {
    const o = this.c.createOscillator();
    const g = this.c.createGain();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    this.env(g, t, 0.003, v, 0.3);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.4);
  }

  private noiseHit(t: number, type: BiquadFilterType, f: number, v: number, d: number): void {
    const s = this.c.createBufferSource();
    s.buffer = this.noise;
    const fl = this.c.createBiquadFilter();
    fl.type = type;
    fl.frequency.value = f;
    const g = this.c.createGain();
    this.env(g, t, 0.002, v, d);
    s.connect(fl).connect(g).connect(this.out);
    s.start(t, Math.random() * 0.5);
    s.stop(t + d + 0.05);
  }

  private snare(t: number): void {
    this.noiseHit(t, 'bandpass', 1900, 0.22, 0.18);
    const o = this.c.createOscillator();
    const g = this.c.createGain();
    o.frequency.value = 190;
    this.env(g, t, 0.002, 0.12, 0.08);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.12);
  }

  private hat(t: number, v: number): void {
    this.noiseHit(t, 'highpass', 8000, v, 0.04);
  }

  private bassNote(f: number, t: number, d: number, S: StyleDef): void {
    const o = this.c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    const fl = this.c.createBiquadFilter();
    fl.type = 'lowpass';
    fl.Q.value = 6;
    fl.frequency.setValueAtTime(this.style === 'neon' ? 1400 : 900, t);
    fl.frequency.exponentialRampToValueAtTime(160, t + d);
    const g = this.c.createGain();
    this.env(g, t, 0.005, 0.2, d);
    o.connect(fl).connect(g).connect(this.out);
    o.start(t);
    o.stop(t + d + 0.05);
    void S;
  }

  private pad(chord: number[], t: number, d: number, S: StyleDef): void {
    const fl = this.c.createBiquadFilter();
    fl.type = 'lowpass';
    fl.frequency.value = S.padCutoff;
    const g = this.c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.06, t + d * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d * 1.05);
    fl.connect(g).connect(this.out);
    for (const n of chord.slice(0, 4)) {
      for (const det of [-7, 7]) {
        const o = this.c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz(n);
        o.detune.value = det;
        o.connect(fl);
        o.start(t);
        o.stop(t + d * 1.1);
      }
    }
  }

  private pluck(f: number, t: number, d: number, S: StyleDef, v: number): void {
    const o = this.c.createOscillator();
    o.type = S.wave;
    o.frequency.value = f;
    const fl = this.c.createBiquadFilter();
    fl.type = 'lowpass';
    fl.frequency.setValueAtTime(3500, t);
    fl.frequency.exponentialRampToValueAtTime(500, t + d);
    const g = this.c.createGain();
    this.env(g, t, 0.004, v, d);
    o.connect(fl).connect(g);
    g.connect(this.out);
    g.connect(this.delay);
    o.start(t);
    o.stop(t + d + 0.05);
  }
}
