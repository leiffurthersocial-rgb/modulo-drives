/**
 * Fixed-timestep accumulator (Gaffer On Games, "Fix Your Timestep!").
 * Physics advances in exact `dt` steps; rendering interpolates with `alpha`.
 */
export class FixedLoop {
  accumulator = 0;
  steps = 0;
  constructor(
    readonly dt = 1 / 120,
    readonly maxSteps = 8,
  ) {}

  /** Advance by a frame delta; calls `step(dt)` zero or more times. Returns interpolation alpha. */
  advance(frameDt: number, step: (dt: number) => void): number {
    this.accumulator += Math.min(Math.max(frameDt, 0), 0.25);
    let n = 0;
    while (this.accumulator >= this.dt && n < this.maxSteps) {
      step(this.dt);
      this.accumulator -= this.dt;
      n++;
    }
    // Spiral-of-death guard: drop the backlog rather than trying to catch up.
    if (n === this.maxSteps && this.accumulator >= this.dt) this.accumulator = 0;
    this.steps += n;
    return this.accumulator / this.dt;
  }

  reset(): void {
    this.accumulator = 0;
  }
}
