/**
 * localStorage persistence with a versioned schema. Every access is wrapped in
 * try/catch: storage can be unavailable (private mode, disabled cookies, quota).
 */
import type { Settings } from './settings.ts';

const KEY = 'modulo-drives:v1';

export interface SaveData {
  version: 1;
  settings?: Partial<Settings>;
  bestLaps: Record<string, number>;
  ghosts: Record<string, string>;
  livery: number;
}

const fresh = (): SaveData => ({ version: 1, bestLaps: {}, ghosts: {}, livery: 0 });

let cache: SaveData | null = null;

export function load(): SaveData {
  if (cache) return cache;
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<SaveData>) : null;
    cache = parsed && parsed.version === 1 ? { ...fresh(), ...parsed } : fresh();
  } catch {
    cache = fresh();
  }
  return cache;
}

export function save(mutate: (d: SaveData) => void): void {
  const data = load();
  mutate(data);
  try {
    // Ghosts are capped so one track can't evict everything else.
    for (const [k, v] of Object.entries(data.ghosts)) if (v.length > 96_000) delete data.ghosts[k];
    globalThis.localStorage?.setItem(KEY, JSON.stringify(data));
  } catch {
    /* storage unavailable or full: keep in-memory copy */
  }
}

/** Test hook. */
export function _resetCache(): void {
  cache = null;
}
