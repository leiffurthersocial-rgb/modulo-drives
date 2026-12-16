type Handler<T> = (payload: T) => void;

/** Minimal typed event bus. */
export class Emitter<Events extends Record<string, unknown>> {
  private handlers: { [K in keyof Events]?: Set<Handler<Events[K]>> } = {};

  on<K extends keyof Events>(type: K, fn: Handler<Events[K]>): () => void {
    (this.handlers[type] ??= new Set()).add(fn);
    return () => this.handlers[type]?.delete(fn);
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    this.handlers[type]?.forEach((fn) => fn(payload));
  }
}

export interface GameEvents extends Record<string, unknown> {
  lap: { carIndex: number; lap: number; timeMs: number; best: boolean };
  gate: { lap: number; label: string };
  finish: { carIndex: number; position: number };
  impact: { strength: number; x: number; y: number; z: number; player: boolean };
  shift: { gear: number; up: boolean };
  countdown: { value: number };
  boost: { active: boolean };
  wrongWay: { active: boolean };
}
