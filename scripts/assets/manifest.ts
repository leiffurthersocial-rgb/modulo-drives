import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

export interface ManifestAsset {
  id: string;
  source: 'polyhaven' | 'ambientcg' | 'kenney' | 'quaternius' | 'polypizza' | 'opengameart' | 'freesound';
  sourceId: string;
  type: 'hdri' | 'texture' | 'model' | 'audio';
  resolution: string;
  maps?: string[];
  maxTris?: number;
  licence: string;
  author: string;
  pageUrl: string;
  use: string;
  pack: 'core' | 'costa' | 'neon';
}

export interface Manifest {
  userAgent: string;
  assets: ManifestAsset[];
}

export function loadManifest(): Manifest {
  return JSON.parse(readFileSync(join(ROOT, 'assets/manifest.json'), 'utf8')) as Manifest;
}
