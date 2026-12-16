/** Shared PBR material library (Poly Haven / ambientCG texture sets + procedural). */
import * as THREE from 'three/webgpu';
import {
  attribute, float, mix, mx_fractal_noise_float, normalMap, positionWorld, smoothstep, texture, time, uv, vec2, vec3,
  color, max, clamp, sin, oneMinus, step, fract, abs, bumpMap, floor, hash, normalWorld, vertexColor,
} from 'three/tsl';
import type { TextureSet } from './assets.ts';

export function pbr(set: TextureSet, opts: Partial<THREE.MeshStandardMaterialParameters> = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: set.color,
    normalMap: set.normal,
    aoMap: set.orm,
    roughnessMap: set.orm,
    metalnessMap: set.orm,
    metalness: 1,
    roughness: 1,
    aoMapIntensity: 1,
    ...opts,
  });
}

/**
 * Road surface: asphalt texture set with world-space UV (scale `tile` m), painted
 * edge lines from the `uv.x` lateral coordinate, and an optional wet layer
 * (darker albedo, mirror-ish puddles from low-frequency noise).
 */
export function roadMaterial(asphalt: TextureSet, wet: boolean): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  const tile = 6.0;
  const wuv = positionWorld.xz.div(tile);
  const lat = uv().x; // 0..1 across the road
  const along = uv().y; // metres along
  const base = texture(asphalt.color, wuv).rgb.mul(0.85);
  const orm = texture(asphalt.orm, wuv);
  // painted lines: solid white edges, dashed centre
  const edge = step(lat, float(0.025)).add(step(float(0.975), lat)).min(1);
  const edgeInset = smoothstep(0.03, 0.035, lat).mul(oneMinus(smoothstep(0.965, 0.97, lat)));
  const dash = step(fract(along.div(9)), float(0.45)).mul(step(abs(lat.sub(0.5)), float(0.006)));
  const paint = max(edge.mul(oneMinus(edgeInset)), dash);
  // tyre-wear darkening along the racing groove
  const groove = smoothstep(0.0, 0.25, abs(lat.sub(0.5))).oneMinus().mul(0.08);
  let albedo = mix(base.mul(float(1).sub(groove)), vec3(0.82, 0.82, 0.8), paint);
  let rough = mix(orm.g.mul(0.95), float(0.55), paint);
  if (wet) {
    const puddle = smoothstep(0.15, 0.45, mx_fractal_noise_float(positionWorld.xz.mul(0.045), 3, 2.0, 0.5));
    albedo = albedo.mul(mix(float(0.55), float(0.35), puddle));
    rough = mix(rough.mul(0.35), float(0.04), puddle);
  }
  m.colorNode = albedo;
  m.roughnessNode = clamp(rough, 0.03, 1);
  m.metalnessNode = float(0);
  m.normalNode = normalMap(texture(asphalt.normal, wuv), vec2(wet ? 0.6 : 1.0));
  m.aoNode = orm.r;
  return m;
}

/**
 * Terrain: 3-way splat (grass / sand / rock) driven by a vec3 `splat` attribute,
 * world-space UVs with two scales to hide tiling.
 */
export function terrainMaterial(grass: TextureSet, sand: TextureSet, rock: TextureSet): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  const w = attribute<'vec3'>('splat', 'vec3');
  const uvA = positionWorld.xz.div(7);
  const uvB = positionWorld.xz.div(23);
  const sampleSet = (s: TextureSet) => {
    const c = mix(texture(s.color, uvA).rgb, texture(s.color, uvB).rgb, 0.35);
    return { c, orm: texture(s.orm, uvA), n: texture(s.normal, uvA) };
  };
  const g = sampleSet(grass), sd = sampleSet(sand), r = sampleSet(rock);
  const macro = mx_fractal_noise_float(positionWorld.xz.mul(0.012), 3, 2.0, 0.5).mul(0.18).add(1);
  m.colorNode = g.c.mul(w.x).add(sd.c.mul(w.y)).add(r.c.mul(w.z)).mul(macro);
  m.roughnessNode = g.orm.g.mul(w.x).add(sd.orm.g.mul(w.y)).add(r.orm.g.mul(w.z));
  m.aoNode = g.orm.r.mul(w.x).add(sd.orm.r.mul(w.y)).add(r.orm.r.mul(w.z));
  m.metalnessNode = float(0);
  m.normalNode = normalMap(g.n.mul(w.x).add(sd.n.mul(w.y)).add(r.n.mul(w.z)));
  return m;
}

/** Animated sea surface with procedural waves, fresnel-friendly low roughness. */
export function seaMaterial(): THREE.MeshPhysicalNodeMaterial {
  const m = new THREE.MeshPhysicalNodeMaterial();
  const p = positionWorld.xz;
  const t = time.mul(0.05);
  const n1 = mx_fractal_noise_float(p.mul(0.03).add(vec2(t, t.mul(0.7))), 4, 2.0, 0.5);
  const n2 = mx_fractal_noise_float(p.mul(0.11).sub(vec2(t.mul(1.7), t)), 3, 2.0, 0.5);
  m.normalNode = bumpMap(n1.add(n2.mul(0.4)), float(0.35));
  m.colorNode = mix(color(0x0a3a4a), color(0x1d6a78), clamp(n1.add(0.5), 0, 1));
  m.roughness = 0.06;
  m.metalness = 0;
  m.transmission = 0;
  m.specularIntensity = 1;
  return m;
}

/** Car paint: clearcoat over metallic base with a subtle flake normal. */
export function paintMaterial(hex: number, flake = 0.35): THREE.MeshPhysicalNodeMaterial {
  const m = new THREE.MeshPhysicalNodeMaterial({
    color: hex,
    metalness: 0.55,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
  });
  const f = mx_fractal_noise_float(positionWorld.mul(900), 1, 2, 0.5);
  m.roughnessNode = float(0.3).add(f.mul(0.08 * flake));
  return m;
}

/** Emissive neon / light material. */
export function emissiveMaterial(hex: number, intensity: number): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial({ color: 0x000000, roughness: 0.4, metalness: 0 });
  m.emissiveNode = color(hex).mul(intensity);
  return m;
}

/** Holographic modulo-gate barrier: animated scrolling stripes. */
export function holoMaterial(hex: number): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const stripes = sin(uv().x.mul(40).add(uv().y.mul(8)).sub(time.mul(6))).mul(0.5).add(0.5);
  const edge = smoothstep(0.0, 0.08, uv().y).mul(oneMinus(smoothstep(0.85, 1.0, uv().y)));
  m.colorNode = color(hex).mul(float(2.5).add(stripes.mul(3)));
  m.opacityNode = edge.mul(stripes.mul(0.5).add(0.25));
  return m;
}

/**
 * Night city facade: the CC0 facade texture darkened as wall material, with a
 * procedural window grid on top. Per-building seed / lit ratio / tint come from
 * the vertex colour (r = seed, g = lit ratio, b = warm↔cool), so one merged mesh
 * still gets varied, randomly lit windows. UVs are in `uvScale`-metre units.
 */
export function nightFacadeMaterial(facade: TextureSet, uvScale: number): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  const vc = vertexColor();
  const metres = uv().mul(uvScale);
  const size = vec2(2.4, 3.3);
  const g = metres.div(size);
  const cell = floor(g);
  const f = fract(g);
  const wall = oneMinus(step(0.5, abs(normalWorld.y)));
  const win = step(0.2, f.x).mul(step(f.x, 0.8)).mul(step(0.3, f.y)).mul(step(f.y, 0.8)).mul(wall);
  const rnd = hash(cell.x.mul(17.13).add(cell.y.mul(131.7)).add(vc.r.mul(9173.1)));
  const rnd2 = hash(cell.x.mul(3.7).add(cell.y.mul(57.3)).add(vc.r.mul(311.9)));
  const lit = step(oneMinus(vc.g), rnd);
  const warm = color(0xffb766), cool = color(0x9fd6ff), white = color(0xfff1dc);
  const tint = mix(mix(warm, white, step(0.5, rnd2)), cool, step(oneMinus(vc.b.mul(0.6)), rnd2));
  const tex = texture(facade.color, uv().mul(uvScale / 10)).rgb;
  const wallCol = tex.mul(0.32);
  m.colorNode = mix(wallCol, vec3(0.015, 0.017, 0.02), win);
  m.roughnessNode = mix(texture(facade.orm, uv().mul(uvScale / 10)).g, float(0.08), win);
  m.metalnessNode = mix(float(0), float(0.6), win);
  m.normalNode = normalMap(texture(facade.normal, uv().mul(uvScale / 10)));
  m.emissiveNode = tint.mul(win.mul(lit)).mul(rnd.mul(1.2).add(0.35)).mul(1.5);
  return m;
}
