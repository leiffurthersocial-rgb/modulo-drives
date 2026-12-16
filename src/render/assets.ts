/**
 * Runtime asset loading from the processed manifest (src/generated/assets.json).
 * Tracks real byte progress for the loading screen and caches by id.
 */
import * as THREE from 'three/webgpu';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import manifest from '../generated/assets.json';

type Entry = { type: string; pack: string; files: Record<string, string | number> };
const ASSETS = manifest as Record<string, Entry>;

export interface TextureSet {
  color: THREE.Texture;
  normal: THREE.Texture;
  orm: THREE.Texture;
  emissive?: THREE.Texture;
}

export interface ModelLods {
  lod0: THREE.Mesh[];
  lod1: THREE.BufferGeometry[];
}

let ktx2: KTX2Loader;
let gltf: GLTFLoader;
const hdr = new HDRLoader();
const cache = new Map<string, Promise<unknown>>();

export function initLoaders(renderer: THREE.WebGPURenderer): void {
  ktx2 = new KTX2Loader().setTranscoderPath('/basis/').detectSupport(renderer);
  gltf = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
}

/** Progress aggregator: each load registers expected bytes and reports loaded bytes. */
export class Progress {
  private items = new Map<string, { loaded: number; total: number }>();
  onChange?: (fraction: number, label: string) => void;
  label = '';
  set(key: string, loaded: number, total: number): void {
    this.items.set(key, { loaded, total: Math.max(total, 1) });
    this.emit();
  }
  done(key: string): void {
    const it = this.items.get(key);
    if (it) it.loaded = it.total;
    else this.items.set(key, { loaded: 1, total: 1 });
    this.emit();
  }
  get fraction(): number {
    let l = 0, t = 0;
    for (const v of this.items.values()) { l += v.loaded; t += v.total; }
    return t ? l / t : 0;
  }
  private emit() {
    this.onChange?.(this.fraction, this.label);
  }
}

function url(id: string, file: string): string {
  const e = ASSETS[id];
  const u = e?.files[file];
  if (typeof u !== 'string') throw new Error(`asset ${id}.${file} missing — run pnpm assets:process`);
  return u;
}

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = fn();
    cache.set(key, p);
  }
  return p;
}

const onProg = (progress: Progress | undefined, key: string) => (e: ProgressEvent) => progress?.set(key, e.loaded, e.total || e.loaded);

export function loadTexture(id: string, file: string, srgb: boolean, progress?: Progress, repeat = true): Promise<THREE.Texture> {
  const key = `${id}.${file}`;
  return once(key, async () => {
    progress?.set(key, 0, 1);
    const tex = await ktx2.loadAsync(url(id, file), onProg(progress, key));
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    progress?.done(key);
    return tex;
  });
}

export async function loadTextureSet(id: string, progress?: Progress): Promise<TextureSet> {
  const e = ASSETS[id]!;
  const [color, normal, orm, emissive] = await Promise.all([
    loadTexture(id, 'color', true, progress),
    loadTexture(id, 'normal', false, progress),
    loadTexture(id, 'orm', false, progress),
    e.files.emissive ? loadTexture(id, 'emissive', true, progress) : Promise.resolve(undefined),
  ]);
  return { color, normal, orm, emissive };
}

export function loadHDR(id: string, progress?: Progress): Promise<THREE.DataTexture> {
  return once(`${id}.hdr`, async () => {
    const key = `${id}.hdr`;
    progress?.set(key, 0, 1);
    const tex = await hdr.loadAsync(url(id, 'hdr'), onProg(progress, key));
    tex.mapping = THREE.EquirectangularReflectionMapping;
    progress?.done(key);
    return tex;
  });
}

export function loadModel(id: string, progress?: Progress): Promise<ModelLods> {
  return once(`${id}.model`, async () => {
    const k0 = `${id}.lod0`, k1 = `${id}.lod1`;
    progress?.set(k0, 0, 1);
    progress?.set(k1, 0, 1);
    const [g0, g1] = await Promise.all([
      gltf.loadAsync(url(id, 'lod0'), onProg(progress, k0)),
      gltf.loadAsync(url(id, 'lod1'), onProg(progress, k1)),
    ]);
    progress?.done(k0);
    progress?.done(k1);
    const meshes = (g: GLTF) => {
      const out: THREE.Mesh[] = [];
      g.scene.updateMatrixWorld(true);
      g.scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const m = o as THREE.Mesh;
          m.geometry.applyMatrix4(m.matrixWorld);
          out.push(m);
        }
      });
      return out;
    };
    return { lod0: meshes(g0), lod1: meshes(g1).map((m) => m.geometry) };
  });
}

export function packOf(id: string): string {
  return ASSETS[id]?.pack ?? 'core';
}
