/** Track definitions: segment sequences, elevation, modulo gates and mood. */
import type { Segment } from './centerline.ts';

export interface BranchDef {
  id: string;
  label: string;
  /** Fork / merge positions on the main loop as [segment index, fraction within segment]. */
  from: [number, number];
  to: [number, number];
  /** Extra height at the branch midpoint (m). */
  dip?: number;
  /** Control points between fork and merge: [fraction between from..to, lateral offset m (+ = left)]. */
  via: [number, number][];
  /** Is the branch open on this lap (1-based)? When open, the main section between from..to is closed. */
  openOn: (lap: number) => boolean;
  tunnel?: boolean;
}

export interface TrackDef {
  id: 'costa' | 'neon';
  name: string;
  subtitle: string;
  segments: Segment[];
  width: number;
  /** Elevation knots: [fraction, height m] (periodic). */
  elevation: [number, number][];
  maxBankDeg: number;
  branches: BranchDef[];
  medals: { gold: number; silver: number; bronze: number }; // lap ms
  mood: 'golden' | 'night';
}

export const COSTA: TrackDef = {
  id: 'costa',
  name: 'Costa Dorada',
  subtitle: 'Golden-hour coastal circuit',
  width: 14,
  maxBankDeg: 4,
  mood: 'golden',
  segments: [
    { kind: 'straight', length: 380, adjust: true, name: 'Promenade' },
    { kind: 'arc', radius: 85, angle: 90, name: 'Faro' },
    { kind: 'straight', length: 210, adjust: true },
    { kind: 'arc', radius: 190, angle: -40 },
    { kind: 'arc', radius: 190, angle: 50, name: 'Esses' },
    { kind: 'straight', length: 160 },
    { kind: 'arc', radius: 32, angle: 120, name: 'Hairpin' },
    { kind: 'straight', length: 260, name: 'Back Straight' },
    { kind: 'arc', radius: 120, angle: -60 },
    { kind: 'arc', radius: 60, angle: 80, name: 'Mirador' },
    { kind: 'straight', length: 320, name: 'Cliff Top' },
    { kind: 'arc', radius: 38, angle: -45, name: 'Chicane' },
    { kind: 'arc', radius: 38, angle: 90 },
    { kind: 'arc', radius: 38, angle: -45 },
    { kind: 'straight', length: 140 },
    { kind: 'arc', radius: 160, angle: 120, name: 'Sunset Sweeper' },
  ],
  elevation: [
    [0, 22], [0.08, 24], [0.18, 30], [0.3, 36], [0.38, 33], [0.47, 28],
    [0.56, 34], [0.66, 40], [0.75, 38], [0.85, 30], [0.93, 24],
  ],
  branches: [
    {
      id: 'seaside',
      label: 'SEASIDE SWEEPER OPEN',
      from: [10, 0.82],
      to: [14, 0.45],
      via: [[0.35, -26], [0.65, -30]],
      dip: -5,
      openOn: (lap) => lap % 2 === 0,
    },
  ],
  medals: { gold: 0, silver: 0, bronze: 0 },
};

export const NEON: TrackDef = {
  id: 'neon',
  name: 'Neon Grid',
  subtitle: 'Rain-slick night city',
  width: 13,
  maxBankDeg: 0,
  mood: 'night',
  segments: [
    { kind: 'straight', length: 340, adjust: true, name: 'Main Street' },
    { kind: 'arc', radius: 32, angle: -90, name: 'Bank Corner' },
    { kind: 'straight', length: 230, adjust: true },
    { kind: 'arc', radius: 32, angle: -90 },
    { kind: 'straight', length: 150 },
    { kind: 'arc', radius: 55, angle: 90, name: 'Harbour Bend' },
    { kind: 'straight', length: 130 },
    { kind: 'arc', radius: 24, angle: -180, name: 'Plaza Hairpin' },
    { kind: 'straight', length: 150 },
    { kind: 'arc', radius: 40, angle: 90 },
    { kind: 'straight', length: 180, name: 'Arcade Row' },
    { kind: 'arc', radius: 34, angle: -90 },
    { kind: 'straight', length: 120 },
    { kind: 'arc', radius: 70, angle: -40 },
    { kind: 'arc', radius: 70, angle: 40 },
    { kind: 'straight', length: 90 },
    { kind: 'arc', radius: 34, angle: -90, name: 'Last Light' },
  ],
  elevation: [[0, 0.3], [0.5, 0.3]],
  branches: [
    {
      id: 'underpass',
      label: 'UNDERPASS CUT OPEN',
      from: [2, 0.72],
      to: [4, 0.4],
      via: [[0.5, -40]],
      openOn: (lap) => lap % 3 === 2,
      tunnel: true,
    },
    {
      id: 'plaza',
      label: 'PLAZA LOOP OPEN',
      from: [6, 0.35],
      to: [8, 0.65],
      via: [[0.3, 22], [0.5, 44], [0.7, 22]],
      openOn: (lap) => lap % 3 === 0,
    },
  ],
  medals: { gold: 0, silver: 0, bronze: 0 },
};

export const TRACKS = { costa: COSTA, neon: NEON } as const;
