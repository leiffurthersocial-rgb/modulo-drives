/**
 * Per-mood lighting: HDRI image-based lighting + visible sky, a sun/moon
 * directional light whose shadow frustum follows the player, hemisphere fill
 * and distance fog matched to the horizon colour.
 */
import * as THREE from 'three/webgpu';
import type { QualityPreset } from '../core/settings.ts';
import { loadHDR, type Progress } from './assets.ts';

export interface Mood {
  hdr: string;
  envIntensity: number;
  /** Optional peak clamp on HDRI texels (before intensity), so point sources in the sky don't print hard highlights on glossy paint/glass. */
  hdrClamp?: number;
  bgIntensity: number;
  sunColor: number;
  sunIntensity: number;
  /** Sun direction (towards the light), will be normalised. */
  sunDir: [number, number, number];
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogDensity: number;
  bgRotation: number;
}

export const MOODS: Record<'golden' | 'night' | 'studio', Mood> = {
  golden: {
    hdr: 'sky_costa', envIntensity: 0.9, bgIntensity: 1.0, sunColor: 0xffc58a, sunIntensity: 3.2,
    sunDir: [-0.55, 0.32, -0.77], hemiSky: 0xffd2a8, hemiGround: 0x3a3022, hemiIntensity: 0.25,
    fogColor: 0xd9b090, fogDensity: 0.0011, bgRotation: 0,
  },
  night: {
    // Poly Haven night skies are exposure-normalised to daylight levels: scale them down to real night.
    hdr: 'sky_neon', hdrClamp: 12, envIntensity: 0.07, bgIntensity: 0.045, sunColor: 0x8fa6ff, sunIntensity: 0.32,
    sunDir: [0.35, 0.75, 0.25], hemiSky: 0x1c2550, hemiGround: 0x0a0610, hemiIntensity: 0.22,
    fogColor: 0x0a0d1c, fogDensity: 0.0045, bgRotation: 0,
  },
  studio: {
    hdr: 'studio', envIntensity: 1.0, bgIntensity: 0.0, sunColor: 0xffffff, sunIntensity: 2.2,
    sunDir: [0.4, 0.9, 0.5], hemiSky: 0xffffff, hemiGround: 0x222222, hemiIntensity: 0.1,
    fogColor: 0x0b0c0f, fogDensity: 0.04, bgRotation: 0,
  },
};

export class Lighting {
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly dir = new THREE.Vector3();
  private distance: number;

  constructor(private scene: THREE.Scene, private mood: Mood, preset: QualityPreset) {
    this.dir.set(...mood.sunDir).normalize();
    this.sun = new THREE.DirectionalLight(mood.sunColor, mood.sunIntensity);
    this.sun.castShadow = true;
    this.distance = preset.shadowDistance;
    this.configureShadow(preset);
    scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(mood.hemiSky, mood.hemiGround, mood.hemiIntensity);
    scene.add(this.hemi);
    scene.fog = new THREE.FogExp2(mood.fogColor, mood.fogDensity);
  }

  configureShadow(preset: QualityPreset): void {
    const s = this.sun.shadow;
    this.distance = preset.shadowDistance;
    s.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    const cam = s.camera;
    const h = this.distance * 0.75;
    cam.left = -h; cam.right = h; cam.top = h; cam.bottom = -h;
    cam.near = 1;
    cam.far = 600;
    s.bias = -0.0004;
    s.normalBias = 0.04;
    s.radius = 3;
    cam.updateProjectionMatrix();
    s.map?.dispose();
    (s as { map: unknown }).map = null;
  }

  /** Keep the shadow frustum centred slightly ahead of the focus point, snapped to texels to avoid shimmer. */
  follow(focus: THREE.Vector3, forward: THREE.Vector3): void {
    const ahead = this.distance * 0.3;
    const cx = focus.x + forward.x * ahead, cz = focus.z + forward.z * ahead;
    const texel = (this.distance * 1.5) / this.sun.shadow.mapSize.x;
    const sx = Math.round(cx / texel) * texel, sz = Math.round(cz / texel) * texel;
    this.sun.target.position.set(sx, focus.y, sz);
    this.sun.position.set(sx + this.dir.x * 300, focus.y + this.dir.y * 300, sz + this.dir.z * 300);
    this.sun.target.updateMatrixWorld();
  }

  dispose(): void {
    this.scene.remove(this.sun, this.sun.target, this.hemi);
    this.sun.shadow.map?.dispose();
  }
}

/**
 * Find the sun in an equirectangular HDR (brightest texel) and return the
 * direction towards it, so the shadow-casting light matches the visible sky.
 */
export function findSunDirection(tex: THREE.DataTexture): THREE.Vector3 | null {
  const img = tex.image as { data: ArrayLike<number>; width: number; height: number };
  if (!img?.data) return null;
  const { width: w, height: h, data } = img;
  const half = data instanceof Uint16Array;
  const val = (i: number) => (half ? THREE.DataUtils.fromHalfFloat(data[i]!) : data[i]!);
  const ch = data.length / (w * h);
  let best = -1, bx = 0, by = 0;
  for (let y = 0; y < h / 2; y++) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * ch;
      const l = val(i) * 0.2126 + val(i + 1) * 0.7152 + val(i + 2) * 0.0722;
      if (l > best) { best = l; bx = x; by = y; }
    }
  }
  const u = (bx + 0.5) / w;
  const v = tex.flipY ? 1 - (by + 0.5) / h : (by + 0.5) / h;
  const lat = (v - 0.5) * Math.PI;
  const phi = (u - 0.5) * Math.PI * 2;
  const dir = new THREE.Vector3(Math.cos(phi) * Math.cos(lat), Math.sin(lat), Math.sin(phi) * Math.cos(lat));
  if (dir.y < 0) return null;
  dir.y = Math.max(dir.y, 0.22); // keep shadows from stretching to infinity
  return dir.normalize();
}

/** Clamp HDR texels in place (idempotent). Works on half-float or float data. */
export function clampHdr(tex: THREE.DataTexture, max: number): void {
  const img = tex.image as { data?: Uint16Array | Float32Array };
  const data = img?.data;
  if (!data) return;
  if (data instanceof Uint16Array) {
    const maxH = THREE.DataUtils.toHalfFloat(max);
    for (let i = 0; i < data.length; i++) if (THREE.DataUtils.fromHalfFloat(data[i]!) > max) data[i] = maxH;
  } else {
    for (let i = 0; i < data.length; i++) if (data[i]! > max) data[i] = max;
  }
  tex.needsUpdate = true;
}

export async function applySky(scene: THREE.Scene, mood: Mood, progress?: Progress): Promise<THREE.Texture> {
  const tex = await loadHDR(mood.hdr, progress);
  if (mood.hdrClamp) clampHdr(tex as THREE.DataTexture, mood.hdrClamp);
  scene.environment = tex;
  scene.environmentIntensity = mood.envIntensity;
  if (mood.bgIntensity > 0) {
    scene.background = tex;
    scene.backgroundIntensity = mood.bgIntensity;
    scene.backgroundRotation.set(0, mood.bgRotation, 0);
    scene.environmentRotation.set(0, mood.bgRotation, 0);
  } else {
    scene.background = new THREE.Color(mood.fogColor);
  }
  return tex;
}
