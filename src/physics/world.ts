/** Rapier world wrapper. Rapier is lazy-loaded (separate chunk) on first race. */
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type { SurfaceInfo } from './tyre.ts';
import { SURFACES } from './tyre.ts';

export type Rapier = typeof RAPIER_NS;
let rapier: Rapier | null = null;

export async function loadRapier(): Promise<Rapier> {
  if (rapier) return rapier;
  const mod = (await import('@dimforge/rapier3d-compat')).default;
  await mod.init();
  rapier = mod;
  return mod;
}

export function R(): Rapier {
  if (!rapier) throw new Error('Rapier not loaded');
  return rapier;
}

// Collision groups: (membership << 16) | filter
export const GROUP_GROUND = (0x0001 << 16) | 0xffff;
export const GROUP_CAR = (0x0002 << 16) | 0xffff;
export const GROUP_WALL = (0x0004 << 16) | 0xffff;
/** Query groups for wheel rays: hit ground only. */
export const QUERY_GROUND = (0xffff << 16) | 0x0001;

export class PhysicsWorld {
  readonly world: RAPIER_NS.World;
  private surfaces = new Map<number, SurfaceInfo>();
  readonly events: RAPIER_NS.EventQueue;

  constructor() {
    const RAP = R();
    this.world = new RAP.World({ x: 0, y: -9.81, z: 0 });
    this.world.integrationParameters.numSolverIterations = 4;
    this.events = new RAP.EventQueue(true);
  }

  /** Drain contact-force events since the last call: (collider1, collider2, force magnitude, direction). */
  drainImpacts(fn: (h1: number, h2: number, force: number, dir: { x: number; y: number; z: number }) => void): void {
    this.events.drainContactForceEvents((e) => fn(e.collider1(), e.collider2(), e.totalForceMagnitude(), e.maxForceDirection()));
  }

  setSurface(collider: RAPIER_NS.Collider, name: keyof typeof SURFACES): void {
    this.surfaces.set(collider.handle, SURFACES[name]!);
  }

  surfaceOf(collider: RAPIER_NS.Collider | null): SurfaceInfo {
    return (collider && this.surfaces.get(collider.handle)) || SURFACES.road!;
  }

  step(dt: number): void {
    this.world.timestep = dt;
    this.world.step(this.events);
  }

  /** Trimesh collider from flat arrays (static). */
  addTrimesh(vertices: Float32Array, indices: Uint32Array, surface: keyof typeof SURFACES, groups = GROUP_GROUND): RAPIER_NS.Collider {
    const RAP = R();
    const desc = RAP.ColliderDesc.trimesh(vertices, indices).setCollisionGroups(groups).setFriction(groups === GROUP_WALL ? 0.05 : 0.6).setRestitution(groups === GROUP_WALL ? 0.1 : 0);
    const c = this.world.createCollider(desc);
    this.setSurface(c, surface);
    return c;
  }

  /** Heightfield collider centred at (cx, cz) with size sx × sz. heights is column-major (nrows+1)*(ncols+1). */
  addHeightfield(nrows: number, ncols: number, heights: Float32Array, sx: number, sz: number, cx: number, cz: number, surface: keyof typeof SURFACES): RAPIER_NS.Collider {
    const RAP = R();
    const desc = RAP.ColliderDesc.heightfield(nrows, ncols, heights, { x: sx, y: 1, z: sz })
      .setTranslation(cx, 0, cz)
      .setCollisionGroups(GROUP_GROUND)
      .setFriction(0.8);
    const c = this.world.createCollider(desc);
    this.setSurface(c, surface);
    return c;
  }

  dispose(): void {
    this.events.free();
    this.world.free();
  }
}
