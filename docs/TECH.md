# Modulo Drives — Technical Design

## 1. Architecture

**Scene-graph modules + plain systems** (not a full ECS). The entity count is small (6 cars,
a few hundred particles, instanced props), so an ECS adds indirection without perf benefit.
Each system is a class with `update(dt)` (fixed step) and/or `render(alpha, frameDt)` (per frame),
owned and ordered by `Game`.

```
src/
  main.ts                 boot: capability detect, renderer init, state machine start
  core/
    loop.ts               fixed-step accumulator (120 Hz) + interpolation alpha
    state.ts              finite state machine (boot → menu → garage → loading → race → results)
    store.ts              tiny observable store for UI state (no deps)
    events.ts             typed event bus
    save.ts               localStorage wrapper (try/catch, versioned schema)
    settings.ts           settings model + quality presets
    math.ts               springs, damping, lerp, noise (unit-tested)
  input/
    input.ts              unified action model: steer [-1,1], throttle, brake, handbrake, boost
    keyboard.ts gamepad.ts touch.ts
  physics/
    world.ts              Rapier init (lazy), world step, collision groups
    vehicle.ts            raycast suspension + Pacejka tyres + drivetrain + assists
    tyre.ts drivetrain.ts (pure functions, unit-tested)
  track/
    segments.ts           modular segment kit → centreline spline
    layout.ts             track definitions, modulo gates & layout variants
    builder.ts            road/kerb/barrier/terrain mesh generation from spline
    raceline.ts           min-curvature racing line + speed profile (unit-tested)
    checkpoints.ts
  render/
    renderer.ts           WebGPURenderer setup, quality presets, resize
    post.ts               TSL RenderPipeline graph
    environment.ts        HDRI/PMREM, sun, fog, LUT per track
    materials.ts          shared PBR material library (asphalt, paint, chrome, …)
    car-model.ts          procedural hero car mesh
    particles.ts skidmarks.ts
  game/
    race.ts               race session: grid, countdown, laps, positions, results
    ai.ts                 AI driver
    camera.ts             chase/hood/bumper cameras
    ghost.ts              record/playback
  audio/
    audio.ts              Web Audio graph, buses
    engine-synth.ts       offline RPM-layer synthesis + runtime crossfade
    sfx.ts music.ts
  ui/
    ui.ts                 screen manager (HTML overlay)
    screens/*.ts          menu, garage, settings, loading, hud, pause, results, credits
    styles.css
public/assets/            processed, committed assets (hashed names)
assets/manifest.json      source of truth for every third-party asset
scripts/assets/           fetch.ts, process.ts, credits.ts
tests/                    vitest unit tests; e2e/ Playwright smoke tests
```

## 2. Game loop

```
requestAnimationFrame / renderer.setAnimationLoop(frame):
  frameDt = min(now - last, 0.25)
  input.poll()
  acc += frameDt * timeScale
  while acc >= DT (1/120) and steps < 8:
      race.fixedUpdate(DT)      // AI decisions, vehicle forces, world.step(), laps
      acc -= DT
  alpha = acc / DT
  race.render(alpha, frameDt)   // interpolated transforms, camera, particles, audio params
  hud.update()                  // throttled DOM writes (only changed values, ≤ 30 Hz)
  pipeline.render()
```

Every physics object stores `prev`/`curr` transforms; render lerps/slerps by `alpha`.

## 3. Physics step

Per fixed step, per car:
1. Ray-cast each wheel from its hard point along the chassis −Y (`world.castRay`, excluding the car's own collider) → compression `x`, contact normal, surface type (collider user data).
2. Suspension force `k·x + c·ẋ` + anti-roll bar → `Fz` per wheel, applied at the hard point.
3. Wheel angular velocity integrates from drive/brake torque minus the tyre longitudinal force × r.
4. Slip ratio / slip angle → Pacejka `Fx`, `Fy` → friction-circle combine → applied at the contact point.
5. Aero drag, downforce and rolling resistance on the chassis.
6. Assists modify inputs before 3–4.
Then `world.step()` once for all cars.

## 4. State machine

`boot → menu ⇄ settings/credits → garage → trackSelect → loading → race (⇄ pause) → results → menu`.
Each state has `enter(prev)`, `exit(next)` and an optional `update`. Transitions run a 250 ms UI
wipe; the 3D scene keeps rendering behind (the menu and garage use a shared showroom scene).

## 5. Input abstraction

Devices write into one `ActionState {steer, throttle, brake, handbrake, boost, camera, reset, pause}`.
Keyboard steering is ramped (attack 6/s, release 9/s, faster when reversing direction) so digital
input feels analogue. The gamepad uses a radial deadzone of 0.12 and a response curve `x^1.6`.
Touch uses a virtual horizontal slider. The most recently used device drives the HUD's button prompts.

## 6. Save data

`localStorage['modulo-drives:v1']` = `{settings, bestLaps: {trackId: ms}, ghosts: {trackId: base64}, livery}`.
All access goes through `save.ts` with try/catch (private mode, quota). On a schema mismatch it
migrates or resets the section. Ghosts are capped at 64 KB each.

## 7. Performance budgets

See RESEARCH.md §4.3. Additionally: the JS main bundle ≤ 450 KB gzip (three + app), with Rapier
lazy-loaded (about 1.4 MB gzip) during the loading screen. The initial download before the menu
is interactive is ≤ 4 MB; the total per track pack is ≤ 12 MB.

## 8. Asset pipeline

1. `assets/manifest.json` lists every third-party asset: `{id, source, licence, author, url, pageUrl, resolution, use, files}`.
2. `pnpm assets:fetch` downloads only manifest entries (Poly Haven via API `/files`, ambientCG via API v3), verifies md5/size, and stores them in `assets/raw/` (git-ignored). It rejects any licence other than CC0/CC-BY.
3. `pnpm assets:process` converts: HDRI `.hdr` → resized `.hdr` (1K/2K variants); texture sets → KTX2 (ETC1S colour/ORM, UASTC normal) with mipmaps and power-of-two sizes ≤ 2K (road ≤ 4K); models → GLB with dedup/weld/meshopt + LODs. It writes `public/assets/<id>.<hash>.<ext>` and `src/generated/assets.json`, and enforces budgets (fails the build on a violation).
4. `pnpm assets:credits` generates `CREDITS.md` + `src/generated/credits.json` (used by the in-game Credits screen).
