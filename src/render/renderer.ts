/**
 * Renderer bootstrap: Three.js WebGPURenderer, which falls back to a WebGL2
 * backend automatically when WebGPU is unavailable (RESEARCH §4.1).
 */
import * as THREE from 'three/webgpu';
import { PRESETS, type QualityPreset } from '../core/settings.ts';

export interface RenderContext {
  renderer: THREE.WebGPURenderer;
  isWebGPU: boolean;
  canvas: HTMLCanvasElement;
  preset: QualityPreset;
  applyPreset(p: QualityPreset): void;
  resize(): void;
}

export async function createRenderer(canvas: HTMLCanvasElement): Promise<RenderContext> {
  const forceWebGL = new URLSearchParams(location.search).has('webgl');
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, powerPreference: 'high-performance', forceWebGL });
  await renderer.init();
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean };
  const isWebGPU = !!backend.isWebGPUBackend;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // PCF soft is removed in WebGPURenderer; Lighting sets shadow.radius for softness

  const ctx: RenderContext = {
    renderer,
    isWebGPU,
    canvas,
    preset: PRESETS.medium,
    applyPreset(p) {
      ctx.preset = p;
      ctx.resize();
    },
    resize() {
      const w = canvas.clientWidth || innerWidth;
      const h = canvas.clientHeight || innerHeight;
      const dpr = Math.min(devicePixelRatio || 1, ctx.preset.maxPixelRatio) * ctx.preset.resolutionScale;
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
    },
  };
  ctx.resize();
  addEventListener('resize', () => ctx.resize());
  return ctx;
}
