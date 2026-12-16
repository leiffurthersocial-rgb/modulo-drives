/**
 * Simplified Pacejka "Magic Formula" tyre model.
 *   y = D · sin(C · atan(Bx − E(Bx − atan(Bx))))
 * B = stiffness, C = shape, D = peak, E = curvature. See docs/RESEARCH.md §2.2.
 */
export interface PacejkaCoeffs { B: number; C: number; E: number }

export const LATERAL: PacejkaCoeffs = { B: 10, C: 1.9, E: 0.97 };

/** Normalised Magic Formula: returns force / peak in [-1, 1] for slip `x` (rad for slip angle). */
export function magicFormula(x: number, c: PacejkaCoeffs = LATERAL): number {
  const bx = c.B * x;
  return Math.sin(c.C * Math.atan(bx - c.E * (bx - Math.atan(bx))));
}

/** Slip angle at which the lateral curve peaks (numerically, once). */
export const PEAK_SLIP_ANGLE = (() => {
  let best = 0, bestV = 0;
  for (let a = 0; a < 0.6; a += 0.0005) {
    const v = magicFormula(a);
    if (v > bestV) { bestV = v; best = a; }
  }
  return best;
})();

export interface SurfaceInfo { name: string; mu: number; rolling: number; dust: boolean }

export const SURFACES: Record<string, SurfaceInfo> = {
  road: { name: 'road', mu: 1.05, rolling: 0.012, dust: false },
  kerb: { name: 'kerb', mu: 0.98, rolling: 0.016, dust: false },
  grass: { name: 'grass', mu: 0.62, rolling: 0.06, dust: true },
  sand: { name: 'sand', mu: 0.5, rolling: 0.14, dust: true },
  wet: { name: 'wet', mu: 0.88, rolling: 0.013, dust: false },
};

/**
 * Lateral tyre force in Newtons.
 * @param vLong longitudinal contact velocity (m/s)
 * @param vLat lateral contact velocity (m/s)
 * @param peak peak force available (μ·Fz)
 * @param stickyMass mass share used for the low-speed constraint
 */
export function lateralForce(vLong: number, vLat: number, peak: number, stickyMass: number, dt: number): number {
  const speed = Math.hypot(vLong, vLat);
  const alpha = Math.atan2(vLat, Math.max(Math.abs(vLong), 0.5));
  const pacejka = -peak * magicFormula(alpha);
  // Below ~4 m/s the slip-angle formula is ill-conditioned (division by small v):
  // blend into a damped constraint that simply removes lateral velocity.
  const sticky = Math.max(-peak, Math.min(peak, (-vLat * stickyMass) / dt * 0.5));
  const t = Math.min(1, Math.max(0, (speed - 0.5) / 3.5));
  return sticky + (pacejka - sticky) * (t * t * (3 - 2 * t));
}

/**
 * Friction circle: longitudinal demand takes priority (so wheelspin and locked
 * brakes steal lateral grip), lateral fills what remains.
 */
export function combine(fx: number, fy: number, peak: number): { fx: number; fy: number; saturation: number } {
  const fxC = Math.max(-peak, Math.min(peak, fx));
  const latMax = Math.sqrt(Math.max(0, peak * peak - fxC * fxC));
  const fyC = Math.max(-latMax, Math.min(latMax, fy));
  const saturation = peak > 0 ? Math.hypot(fx, fy) / peak : 0;
  return { fx: fxC, fy: fyC, saturation };
}
