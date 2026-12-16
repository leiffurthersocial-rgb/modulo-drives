/**
 * Post-processing graph (TSL / RenderPipeline):
 *   scene pass (MRT: colour + velocity) → GTAO (multiplied in) → TRAA
 *   → motion blur (speed-scaled) → bloom → AgX tone map → display-space grade
 *   (contrast, saturation, lift/gain tint, vignette, grain).
 * Each stage is toggled by the quality preset; the graph is rebuilt on change.
 */
import * as THREE from 'three/webgpu';
import {
  pass, mrt, output, velocity, uniform, float, vec3, vec4, mix, uv, dot, smoothstep, length, renderOutput,
  convertToTexture, int, hash, time, screenUV, screenCoordinate, clamp, max, min,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import type { QualityPreset } from '../core/settings.ts';

export interface Grade {
  exposure: number;
  contrast: number;
  saturation: number;
  lift: [number, number, number];
  gain: [number, number, number];
  vignette: number;
  bloomStrength: number;
  bloomThreshold: number;
  /** Max HDR value fed to bloom (emissives still glow, speculars don't flood). */
  bloomClamp: number;
}

export const GRADES: Record<'golden' | 'night' | 'studio', Grade> = {
  golden: { exposure: 0.9, contrast: 1.12, saturation: 1.15, lift: [0.008, 0.012, 0.022], gain: [1.07, 1.0, 0.9], vignette: 0.34, bloomStrength: 0.16, bloomThreshold: 10, bloomClamp: 30 },
  night: { exposure: 1.15, contrast: 1.12, saturation: 1.18, lift: [0.0, 0.006, 0.02], gain: [0.98, 1.0, 1.06], vignette: 0.4, bloomStrength: 0.55, bloomThreshold: 0.7, bloomClamp: 10 },
  studio: { exposure: 1.0, contrast: 1.05, saturation: 1.05, lift: [0.004, 0.004, 0.006], gain: [1.0, 1.0, 1.0], vignette: 0.38, bloomStrength: 0.12, bloomThreshold: 8, bloomClamp: 20 },
};

export class PostStack {
  readonly pipeline: THREE.RenderPipeline;
  /** 0..1 motion blur strength (speed × user setting). */
  readonly blurAmount = uniform(0);
  readonly exposure = uniform(1);
  readonly contrast = uniform(1);
  readonly saturation = uniform(1);
  readonly lift = uniform(new THREE.Vector3());
  readonly gain = uniform(new THREE.Vector3(1, 1, 1));
  readonly vignette = uniform(0.3);
  readonly bloomClamp = uniform(3);
  /** Extra flash (impacts, boost) added in display space. */
  readonly flash = uniform(new THREE.Vector3());
  private bloomNode: ReturnType<typeof bloom> | null = null;
  private grade: Grade = GRADES.golden;

  constructor(private renderer: THREE.WebGPURenderer, private scene: THREE.Scene, private camera: THREE.Camera, preset: QualityPreset) {
    this.pipeline = new THREE.RenderPipeline(renderer);
    this.pipeline.outputColorTransform = false;
    this.build(preset);
  }

  setScene(scene: THREE.Scene, camera: THREE.Camera, preset: QualityPreset): void {
    this.scene = scene;
    this.camera = camera;
    this.build(preset);
  }

  setGrade(g: Grade): void {
    this.grade = g;
    this.exposure.value = g.exposure;
    this.contrast.value = g.contrast;
    this.saturation.value = g.saturation;
    this.lift.value.set(...g.lift);
    this.gain.value.set(...g.gain);
    this.vignette.value = g.vignette;
    this.bloomClamp.value = g.bloomClamp;
    // Debug: ?bloom=strength,threshold,clamp overrides the grade's bloom for tuning.
    const dbg = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('bloom')?.split(',').map(Number) : undefined;
    if (dbg?.length === 3) this.bloomClamp.value = dbg[2]!;
    if (this.bloomNode) {
      this.bloomNode.strength.value = dbg?.[0] ?? g.bloomStrength;
      this.bloomNode.threshold.value = dbg?.[1] ?? g.bloomThreshold;
    }
  }

  build(preset: QualityPreset): void {
    const scenePass = pass(this.scene, this.camera);
    scenePass.setMRT(mrt({ output, velocity }));
    const color = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');
    const vel = scenePass.getTextureNode('velocity');

    // Debug: ?nopost=bloom,ao,traa,mb disables individual passes for A/B checks.
    const off = new Set((typeof location !== 'undefined' ? new URLSearchParams(location.search).get('nopost') ?? '' : '').split(','));
    type V4 = ReturnType<typeof vec4>;
    let beauty = color as unknown as V4;
    if (preset.ao && !off.has('ao')) {
      const aoPass = ao(depth, null as unknown as THREE.Node, this.camera);
      aoPass.resolutionScale = 0.5;
      aoPass.radius.value = 0.6;
      aoPass.thickness.value = 1;
      const occ = aoPass.getTextureNode().sample(screenUV).r;
      beauty = vec4(color.rgb.mul(mix(float(1), occ, 0.85)), color.a) as unknown as V4;
    }
    if (preset.traa && !off.has('traa')) beauty = traa(beauty, depth, vel, this.camera) as unknown as V4;
    if (preset.motionBlurSamples > 0 && !off.has('mb')) {
      const tex = convertToTexture(beauty);
      beauty = motionBlur(tex, vel.xy.mul(this.blurAmount), int(preset.motionBlurSamples)) as unknown as V4;
    }
    if (preset.bloom && !off.has('bloom')) {
      // Clamp the bloom input: clearcoat speculars reach very large HDR values and
      // would otherwise smear a veil over the whole frame.
      this.bloomNode = bloom(vec4(min(beauty.rgb, vec3(this.bloomClamp)), 1), this.grade.bloomStrength, 0.2, this.grade.bloomThreshold);
      beauty = vec4(beauty.rgb.add(this.bloomNode.rgb), 1) as unknown as V4;
    } else this.bloomNode = null;

    // Tone map in HDR, then grade in display space (like a LUT would).
    const mapped = renderOutput(vec4(beauty.rgb.mul(this.exposure), 1));
    let c = mapped.rgb;
    c = c.mul(this.gain).add(this.lift.mul(float(1).sub(c)));
    const luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(luma), c, this.saturation);
    c = c.sub(0.5).mul(this.contrast).add(0.5);
    const d = length(uv().sub(0.5).mul(vec3(1.25, 1, 0).xy));
    c = c.mul(mix(float(1), float(1).sub(this.vignette), smoothstep(0.35, 0.95, d)));
    const grain = hash(screenCoordinate.x.add(screenCoordinate.y.mul(1931.7)).add(time.fract().mul(7919))).sub(0.5).mul(0.016);
    c = c.add(grain).add(this.flash);
    const graded = vec4(clamp(max(c, vec3(0)), 0, 1), 1);
    // Without TRAA, finish with FXAA (cheap edge AA for Low).
    this.pipeline.outputNode = preset.traa && !off.has('traa') ? graded : fxaa(graded);
    this.pipeline.needsUpdate = true;
    this.setGrade(this.grade);
  }

  render(): void {
    this.pipeline.render();
  }

  dispose(): void {
    this.pipeline.dispose();
  }
}
