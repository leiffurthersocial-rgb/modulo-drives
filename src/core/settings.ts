import { load, save } from './save.ts';

export type QualityName = 'low' | 'medium' | 'high' | 'ultra';

export interface QualityPreset {
  name: QualityName;
  resolutionScale: number;
  maxPixelRatio: number;
  shadowMapSize: number;
  shadowDistance: number;
  ao: boolean;
  bloom: boolean;
  traa: boolean;
  motionBlurSamples: number;
  ssr: boolean;
  particles: number;
  propDensity: number;
  terrainRes: number;
}

export const PRESETS: Record<QualityName, QualityPreset> = {
  low: { name: 'low', resolutionScale: 0.67, maxPixelRatio: 1, shadowMapSize: 1024, shadowDistance: 50, ao: false, bloom: false, traa: false, motionBlurSamples: 0, ssr: false, particles: 0.4, propDensity: 0.5, terrainRes: 6 },
  medium: { name: 'medium', resolutionScale: 0.85, maxPixelRatio: 1.25, shadowMapSize: 2048, shadowDistance: 70, ao: true, bloom: true, traa: true, motionBlurSamples: 0, ssr: false, particles: 0.7, propDensity: 0.8, terrainRes: 5 },
  high: { name: 'high', resolutionScale: 1, maxPixelRatio: 1.5, shadowMapSize: 2048, shadowDistance: 90, ao: true, bloom: true, traa: true, motionBlurSamples: 8, ssr: false, particles: 1, propDensity: 1, terrainRes: 4 },
  ultra: { name: 'ultra', resolutionScale: 1, maxPixelRatio: 2, shadowMapSize: 4096, shadowDistance: 110, ao: true, bloom: true, traa: true, motionBlurSamples: 12, ssr: true, particles: 1, propDensity: 1, terrainRes: 3 },
};

export interface Settings {
  quality: 'auto' | QualityName;
  motionBlur: number; // 0..1
  cameraShake: number; // 0..1
  masterVolume: number;
  musicVolume: number;
  sfxVolume: number;
  units: 'kmh' | 'mph';
  steeringAssist: boolean;
  counterSteerAssist: boolean;
  tractionControl: boolean;
  stabilityControl: boolean;
  steeringSensitivity: number; // 0.5..1.5
  showFps: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto',
  motionBlur: 0.6,
  cameraShake: 0.7,
  masterVolume: 0.8,
  musicVolume: 0.5,
  sfxVolume: 0.9,
  units: 'kmh',
  steeringAssist: true,
  counterSteerAssist: true,
  tractionControl: true,
  stabilityControl: true,
  steeringSensitivity: 1,
  showFps: false,
};

export const settings: Settings = { ...DEFAULT_SETTINGS, ...(load().settings ?? {}) };

const listeners = new Set<(s: Settings) => void>();
export function onSettingsChange(fn: (s: Settings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function updateSettings(patch: Partial<Settings>): void {
  Object.assign(settings, patch);
  save((d) => (d.settings = { ...settings }));
  listeners.forEach((fn) => fn(settings));
}

/** Heuristic first guess before the in-race benchmark refines it. */
export function guessQuality(isWebGPU: boolean): QualityName {
  const nav = globalThis.navigator as Navigator & { deviceMemory?: number };
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  if (touch) return 'low';
  const cores = nav?.hardwareConcurrency ?? 4;
  const mem = nav?.deviceMemory ?? 8;
  if (!isWebGPU) return cores >= 8 && mem >= 8 ? 'medium' : 'low';
  return cores >= 8 && mem >= 8 ? 'high' : 'medium';
}

export function lowerQuality(q: QualityName): QualityName {
  return q === 'ultra' ? 'high' : q === 'high' ? 'medium' : 'low';
}
