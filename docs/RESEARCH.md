# Modulo Drives — Research

Research compiled 2026-12-16. Where a primary source was fetched directly during
research it is marked **(read)**; other links were located by search and are cited
for the technique they describe. Numbers given without a source are our own
starting values, to be tuned by playtest, and are labelled *tuning*.

---

## 1. Game design and feel

### 1.1 What makes arcade / sim-cade racers feel great

| Pillar | Concrete technique | Numbers / decision |
|---|---|---|
| **Immediate control** | Steering input is smoothed but never delayed; steering rate is speed-sensitive so the car is twitchy at 30 km/h and calm at 200 km/h. | Steer speed 3.5 rad/s at low speed → 1.2 rad/s at top speed; max steer angle 34° → 9° (*tuning*). |
| **Readable grip limit** | Tyre force is a slip curve with a clear peak then a gentle fall-off (Pacejka shape) so the player can *feel* the limit through audio (squeal) and visuals (smoke) before spinning. | Peak lateral slip ≈ 7–9°, slide coefficient ≈ 0.75× peak (*tuning*, shape from Pacejka §2.2). |
| **Rewarding drift** | Burnout/NFS style: drifting is not the fastest line but fills boost. A handbrake tap shifts rear grip down for ~0.4 s; counter-steer assist auto-corrects yaw. Drift is scored by angle × speed × time. | Boost fill: `angle(deg)/30 * speed/40 m/s * dt * 0.35`, clamp angle 10–55°. |
| **Boost** | Boost is earned (drift, near-miss, slipstream), not given. A boost burst gives FOV kick, motion blur ramp, exhaust flame, engine pitch lift. | +35 % drive force, +12 % top speed, FOV +10°. |
| **Fair AI over rubber-banding** | Rubber-banding is widely resented when visible ("leaves the player feeling cheated, especially when the AI visibly has more speed" — Taylor & Francis abstract). Mario Kart uses it as a mechanic; Pure's devs renamed and reworked it to avoid stigma. We use *mild, invisible* catch-up: AI skill (cornering margin and line accuracy) adjusts, never top speed above the car spec. | AI grip scale ±6 % max, applied only when > 120 m from the player. |
| **Track flow** | Rational track design: race line, clipping points, track width, camber, height variation (McMillan). Mix corner types so no single input dominates. | See §1.3. |

Sources:
- Rubber banding as a design requirement — https://gamedeveloper.com/design/rubber-banding-as-a-design-requirement
- The Pure advantage: advanced racing game AI — https://gamedeveloper.com/design/the-pure-advantage-advanced-racing-game-ai
- Rubber-banding chapter (CRC Game AI Pro) — https://www.taylorfrancis.com/books/9780429100277/chapters/10.1201/b16725-48
- Adaptive rubber banding (ICGA Journal) — https://content.iospress.com/articles/icga-journal/icg220207

### 1.2 Sense of speed and camera

- **Speed-dependent FOV.** Raising FOV with speed is a standard lever, but heavy FOV "warps the perspective of the whole image". Keep the base at 62° vertical and add at most +14° at top speed, +10° extra during boost, eased with a critically damped spring so it never pops.
- **Camera shake.** It is the most praised lever (DriveClub's subtle high-speed shake). Use low-amplitude, multi-octave noise (not random jitter), scaled by `max(0, speed − 0.6·vmax)`, plus impulse shake on impacts and landings. Expose a "camera shake" slider (0–100 %).
- **Motion blur.** The MIT/Disney study (Sharan et al., MIG 2013) found players reliably detect simulated motion blur but did not report a better experience. Autodesk notes object motion blur is less disorienting than camera blur. **Decision:** velocity-buffer motion blur, conservative by default (shutter 0.35), off at Low, user slider. Blur is mostly a speed cue on the periphery, so we mask it with a radial falloff (centre sharp).
- **Environmental cues.** Close lateral objects (barriers, poles, trees, lamp posts every 25–40 m) give optic flow; speed lines and wind particles; road texture detail; audio (wind noise rises ∝ v²).
- **Chase-cam spring.** A spring-damper cam "provides a greater sense of speed" than a rigid offset (sample referenced in search), lagging on acceleration and overshooting on braking. Jitter is almost always from updating the spring on a variable `dt` or reading the un-interpolated physics transform. **Decision:** the camera reads the *interpolated* render transform and uses a critically damped spring (`ω ≈ 7–9 rad/s`, analytic closed form, so it is frame-rate independent). Look-ahead: the target point is placed `0.25 s × velocity` ahead, clamped to 9 m. The camera yaw follows the velocity direction blended with heading (70/30), which reveals drift angle instead of hiding it.
- **Views:** Chase (far/near), Hood, Bumper, cycled with `C`. Cockpit is out of scope (it needs an interior model).

Sources:
- Simulated motion blur does not improve player experience in racing game (MIT/Disney) — https://people.csail.mit.edu/lavanya/motionblur.html
- Why is speed so hard to capture in racing games? — https://www.operationsports.com/why-is-speed-so-hard-to-capture-in-racing-games/
- Motion blur in games (Autodesk) — https://www.autodesk.com/solutions/motion-blur
- iRacing camera modes (spring/damper "chopper" cam) — https://support.iracing.com/support/solutions/articles/31000157467
- Forza community request for speed-scaled shake — https://forums.forza.net/t/camera-shake-for-increased-sense-of-speed/708232

### 1.3 Track design

From McMillan, "A Rational Approach to Racing Game Track Design" (Gamasutra), with the five metrics race line, clipping points, track width, camber and height variation, plus the arcade-track fundamentals feature:

- **Corner vocabulary** used for authoring: hairpin (R < 25 m), slow 90° (R 25–45 m), medium sweeper (R 60–120 m), fast kink (R > 200 m, flat-out), chicane (S-pair), double-apex, decreasing radius (a trap; use once), crest-into-corner (blind; needs a sign).
- **Rhythm:** alternate load → release. Never put two hairpins back to back. After any heavy braking zone, give a 4–6 s "breather" straight or sweeper. A lap of about 60–80 s at speed has 8–12 named corners.
- **Width:** 12–16 m for arcade (3–4 car widths) so overtakes are possible; narrow to 10 m for tension sections.
- **Sightlines:** the apex of the next corner should be visible ≥ 2 s before the braking point; use chevrons and lighting to telegraph blind corners.
- **Runoff:** forgiving runoff on the outside of fast corners (sand/grass slows, does not stop). Walls only where the theme demands them (city), with low-friction glancing walls (restitution 0.1, friction 0.05) so a touch is not race-ending.
- **Shortcuts:** risk/reward only; never > 1.5 s gain; telegraphed visually.
- **Checkpoints:** every 150–250 m and always at the exit of shortcut decision points; lap validity requires all checkpoints in order. Wrong-way detection uses spline tangent · velocity < 0 for > 1.5 s.

Sources:
- A Rational Approach To Racing Game Track Design — https://gamedeveloper.com/design/a-rational-approach-to-racing-game-track-design
- The fundamentals of arcade-style racing track design — https://gamedeveloper.com/design/feature-the-fundamentals-of-arcade-style-racing-track-design
- The art of designing a memorable race track (Magnopus) — https://www.magnopus.com/blog/the-art-of-designing-a-memorable-race-track

---

## 2. Vehicle physics

### 2.1 Raycast vs. rigid-wheel models

| | Raycast ("hover") vehicle | Rigid wheels + joints |
|---|---|---|
| Stability at high speed | Excellent: no wheel/ground contact jitter. | Wheels tunnel and jitter above ~150 km/h without many substeps. |
| Cost | 4 ray casts / step. | 4 extra bodies + 4 joints, many contacts. |
| Control over feel | Full: we compute every tyre force. | Constrained by the contact solver's friction model. |
| Weakness | Wheels are points (curbs/edges are crude). | Expensive and hard to tune. |

Raycast vehicles are the industry standard for arcade racers (Bullet's `btRaycastVehicle`, PhysX vehicle SDK uses scene queries per wheel, Rapier's `DynamicRayCastVehicleController`).

**Rapier's built-in controller** (read: `@dimforge/rapier3d-compat@0.21` typings) exposes per-wheel suspension stiffness / compression / relaxation, `frictionSlip`, `sideFrictionStiffness`, engine force and brake. Its friction model is a Bullet-style clamp (impulse limited by `frictionSlip`), with **no slip-angle curve**, so it cannot express a drift with a controllable peak/slide. **Decision:** use Rapier for the chassis rigid body, collisions and ray queries, and implement our own suspension + tyre model on top (ray-cast per wheel → spring-damper force → simplified Pacejka tyre forces applied with `addForceAtPoint`). This keeps the stability of the raycast approach with full control over feel.

Sources:
- Rapier `DynamicRayCastVehicleController` API — https://rapier.rs/javascript3d/classes/DynamicRayCastVehicleController.html
- NVIDIA PhysX Vehicles guide — https://docs.nvidia.com/gameworks/content/gameworkslibrary/physx/guide/Manual/Vehicles.html
- Marco Monster, Car Physics for Games — https://asawicki.info/Mirror/Car%20Physics%20for%20Games/Car%20Physics%20for%20Games.html

### 2.2 Model specification

- **Suspension** per wheel: `F = k·x + c·ẋ`, with `x` the compression. Pick the natural frequency rather than raw `k`: `k = m_corner · (2π f)²`. Sporty road car f ≈ 1.8–2.2 Hz; damping ratio ζ ≈ 0.35–0.5 (`c = 2ζ√(k m)`). With a 1250 kg car at about 312 kg per corner and f = 2.0 Hz: k ≈ 49 kN/m, c ≈ 4.4 kN·s/m at ζ = 0.4. Anti-roll bar: `F_arb = k_arb·(x_left − x_right)`, with k_arb ≈ 0.4·k front, 0.25·k rear.
- **Tyre** (simplified Pacejka, Magic Formula `y = D·sin(C·atan(Bx − E(Bx − atan Bx)))`): B = stiffness, C = shape, D = peak, E = curvature (arXiv 2209.04346 clamps C ≤ 1.5 and E ≤ 1.1 to stop the curve collapsing). We use **lateral** B = 10, C = 1.9, D = μ·Fz, E = 0.97 and **longitudinal** B = 12, C = 1.65, E = 0.5. μ = 1.05 on asphalt, 0.65 on grass, 0.55 on wet painted lines (*tuning*).
- **Low-speed fix.** The slip formulas divide by velocity and diverge near 0 (the MathWorks/Pacejka pitfall). Below 3 m/s, blend into a damped "sticky" constraint force `F = −v_lat · m_corner / dt · 0.5` and use slip ratio with `max(|v|, 3)` in the denominator.
- **Combined slip** via the friction circle: scale `(Fx, Fy)` so that `√(Fx² + Fy²) ≤ D`, which gives natural understeer under power.
- **Weight transfer** falls out of the per-wheel suspension load `Fz` (Beckman, Physics of Racing pt. 1), so no fake transfer is needed. CG height 0.45 m.
- **Drivetrain:** a torque curve table (rpm → Nm) with peak 420 Nm at 5200 rpm and redline 7600; a 6-speed gearbox (3.20, 2.20, 1.62, 1.28, 1.05, 0.88; final drive 3.6); an open diff approximated as a 50/50 split between rear wheels plus a limited-slip bias of 0.25 toward the slower wheel; automatic shifting with up-shift at 96 % redline and down-shift at 45 %, with 0.18 s of torque cut per shift. Engine braking 0.12 × peak torque.
- **Handbrake:** rear wheel lock (longitudinal slip −1) and rear lateral D × 0.55 while held.
- **Assists for keyboard players:** (1) *Steering assist*: the steer target is reduced by the current front slip angle beyond its peak, which prevents overdriving the fronts. (2) *Counter-steer assist*: when rear slip > 10°, add `k·yawRate` toward counter-steer (strength 0.6 by default). (3) *Traction control*: cut drive torque when the rear slip ratio exceeds 0.12. (4) *Stability*: yaw-damping torque `−c·(yawRate − yawRateTarget)` above 15 m/s. All four assists are on by default and individually toggleable; on gamepad the steering assist scales down with analogue input precision.
- **Downforce:** `F = 0.5 ρ C_L A v²`, with C_L·A = 1.1, plus aero drag C_d·A = 0.62. At 70 m/s this gives about 3.3 kN of downforce and about 1.9 kN of drag.

Sources:
- Pacejka Magic Formula (overview) — https://en.wikipedia.org/wiki/Hans_B._Pacejka
- MathWorks Tire (Magic Formula) block — https://au.mathworks.com/help/sdl/ref/tiremagicformula.html
- Model- and acceleration-based pursuit controller (Pacejka coefficient clamps) — https://arxiv.org/pdf/2209.04346
- Beckman, The Physics of Racing pt. 1: weight transfer — https://gamedev.net/tutorials/programming/math-and-physics/the-physics-of-racing-part-1-weight-transfer-r1610

### 2.3 Stability in the browser

- **Fixed timestep with an accumulator and interpolation** (Gaffer, "Fix Your Timestep!"): physics at **120 Hz** (`dt = 1/120`), with a max of 8 steps per frame to avoid the spiral of death. Render state is `lerp/slerp(prev, curr, alpha)`.
- Our tyre and suspension forces are computed every physics step (not per frame). The Rapier world step uses the same `dt`; `numSolverIterations = 4`.
- Use CCD on the chassis (`setCcdEnabled(true)`) against thin walls at > 60 m/s.
- `rapier3d-compat` embeds the WASM as base64 (no separate fetch, no COOP/COEP needed); it costs about 1.4 MB gzip of JS, which we lazy-load after the menu.

Source: Gaffer On Games, Fix Your Timestep! — https://gafferongames.com/post/fix_your_timestep/

---

## 3. AI opponents

- **Racing line** generation on a closed spline: start from the centreline and run an iterative *minimum-curvature* relaxation. Each sample point moves laterally toward the average of its neighbours, clamped within `±(halfWidth − margin)`, for 200 iterations. This converges to a plausible racing line in about 5 ms for 1000 points.
- **Speed profile** from curvature: `v_max(s) = √(μ_eff · g / |κ(s)|)`, capped at v_top. Then a backward pass for braking (`v_i = min(v_i, √(v_{i+1}² + 2·a_brake·Δs))`) and a forward pass for acceleration. This yields braking zones automatically. Typical values: `a_brake = 9 m/s²`, `a_acc = 5 m/s²`.
- **Steering:** pure-pursuit toward a look-ahead point `L = 6 m + 0.45·v` along the line, then a PD controller on the heading error (Kp 2.2, Kd 0.25). **Throttle/brake:** PI on `v_target − v`.
- **Overtaking/avoidance:** each AI has a lateral offset target in `[−1, 1]` lane units. When a car is ahead within 25 m and closing, choose the side with more room, shift the offset at 0.6 lanes/s, and return to the line when clear. Side-by-side repulsion keeps a 2.2 m minimum lateral gap.
- **Difficulty:** skill ∈ [0, 1] scales `μ_eff` used for target speed (0.86–0.99 of true grip), line noise (±0.6 m → ±0.1 m), and reaction delay (0.25 s → 0.08 s). Plus the mild catch-up in §1.1.
- **Ghost replays:** record the player's chassis transform at 30 Hz (position as float32, quaternion quantised to int16 ×4), which is about 18 KB/min. Replay with Hermite interpolation and store the best lap per track in localStorage.
- **Industry context:** Forza's Drivatar separates a *driving line* (built by running thousands of laps per track and car type) from a controller for steering/throttle/brake. Update 20 (2025) added multi-line training to reduce erratic behaviour off the ideal line. GT Sophy used deep RL on thousands of PS4s. Both are out of scope for a vertical slice; the line/controller split is the part we adopt.

Sources:
- How Forza's Drivatar actually works — https://gamedeveloper.com/design/how-forza-s-drivatar-actually-works
- Forza Motorsport Update 20 Drivatar changes — https://forza.net/news/forza-motorsport-drivatar-changes

---

## 4. Rendering

### 4.1 Renderer and framework

Read: three.js r187 source (`three/webgpu`), the WebGPURenderer manual, and the official examples `webgpu_postprocessing_ao`, `_motion_blur`, `_ssr`, `_bloom` and `_traa`.

- `WebGPURenderer` falls back to a **WebGL2 backend** automatically when `navigator.gpu` is missing. TSL compiles to both WGSL and GLSL.
- Post-processing on WebGPURenderer is a node graph: `new THREE.RenderPipeline(renderer)`, `pass(scene, camera)` with `setMRT(mrt({output, normal, velocity, metalrough}))`, then `bloom()`, `ao()` (GTAO), `traa()`, `smaa()`, `fxaa()`, `motionBlur()`, `ssr()`, `dof()` and `lut3D()` nodes. `EffectComposer` and `pmndrs/postprocessing` are **not** compatible with WebGPURenderer. (In r187 `PostProcessing` is the legacy name of `RenderPipeline`.)
- **Decision: vanilla Three.js + WebGPURenderer + TSL post.** React Three Fiber adds a reconciler and React runtime with no benefit to a game loop that already owns its update order; the menu/HUD are plain HTML. pmndrs/postprocessing would lock us to WebGLRenderer. Pin `three@0.187.0`, since TSL changes between releases.

### 4.2 Techniques and decisions

| Technique | Approach | Preset gating |
|---|---|---|
| IBL | Poly Haven HDRI (1K–2K `.hdr`) → PMREM; `scene.environment`, background as a separate tonemapped sky. | All |
| Shadows | One `DirectionalLight` with a 2048² (High) / 4096² (Ultra) shadow map that follows the player in a tight frustum (60 m), plus baked contact darkening via AO. Cascades via `CSMShadowNode` at Ultra. | Low: 1024, short distance |
| AO | GTAO at 0.5× resolution, temporally resolved by TRAA (official example pattern). | Medium+ |
| Reflections | PMREM IBL for everything; SSR at High/Ultra on car paint and wet road (metalrough MRT). | High+ |
| Bloom | `bloom(color, 0.35, 0.4, 0.9)` on emissives (lamps, tail lights, neon). | Medium+ |
| Motion blur | Velocity MRT + `motionBlur()`, 8 samples (High), 12 (Ultra). | High+ |
| DoF | `dof()` only in garage/replay/results. | Medium+ |
| Tonemap | **AgX** (`THREE.AgXToneMapping`): it handles saturated emissives (neon, tail lights) without hue skew; ACES shifts hues toward yellow. Grading is a per-track 3D LUT built in code (lift/gamma/gain + saturation) via `lut3D()`. | All |
| AA | TRAA at Medium+ (it also denoises GTAO); FXAA at Low. | |
| Fog / god rays | `FogExp2` per track mood plus height fog in the sky shader. God rays skipped (cost). | All |
| Car paint | `MeshPhysicalMaterial` with `clearcoat: 1`, `clearcoatRoughness: 0.03`, base roughness 0.35, metallic flake via a procedural normal-noise `clearcoatNormalMap` at low strength, iridescence 0 (fictional brand). | All |
| Wet road | Roughness map multiplied down (0.15–0.3) in puddle mask regions, darkened albedo ×0.6, plus SSR/IBL. Night city track only. | All (SSR High+) |
| Particles | GPU-light CPU particles in an `InstancedMesh` (smoke 256, sparks 128), soft-faded billboards. | Count scales with preset |
| Skid marks | Ring buffer of quads in one dynamic `BufferGeometry` (2 × 512 segments per rear wheel), alpha from slip, laid 2 cm above the road with `polygonOffset`. | All |
| Heat haze | Skipped (low value per cost). | — |

### 4.3 Performance budgets

| Budget | Low | Medium | High | Ultra |
|---|---|---|---|---|
| Internal resolution scale | 0.67 | 0.85 | 1.0 | 1.0 (DPR ≤ 2) |
| Draw calls (race) | ≤ 250 | ≤ 400 | ≤ 600 | ≤ 800 |
| Triangles on screen | ≤ 400k | ≤ 1M | ≤ 2M | ≤ 3M |
| Shadow map | 1024 | 2048 | 2048 | 4096 |
| Texture memory (GPU) | ≤ 192 MB | ≤ 320 MB | ≤ 512 MB | ≤ 768 MB |

- Instancing for all repeated props (barriers, lamps, trees, buildings) via `InstancedMesh`; one material per prop kind.
- Frustum culling is on by default; instanced chunks are split into 100 m tiles so culling works per tile. No occlusion culling (open tracks); for the city, building blocks are tiles too.
- **Auto-detect:** benchmark the first 90 frames of the race start (with the timer running). If the median frame time is > 22 ms, drop one preset and re-test once. Initial guess comes from the renderer backend (WebGPU → High, WebGL2 → Medium) and `hardwareConcurrency`/`deviceMemory` hints, mobile/touch → Low.

Sources:
- three.js WebGPURenderer manual **(read)** — https://threejs.org/manual/en/webgpurenderer.html
- three.js WebGPU post-processing manual — https://threejs.org/manual/en/webgpu-postprocessing.html
- GTAO example **(read)** — https://threejs.org/examples/webgpu_postprocessing_ao.html
- Motion blur example **(read)** — https://threejs.org/examples/webgpu_postprocessing_motion_blur.html
- SSR example **(read)** — https://threejs.org/examples/webgpu_postprocessing_ssr.html

---

## 5. Assets

### 5.1 Poly Haven API **(read)**
- Base `https://api.polyhaven.com`; no key. **ToS 2.4 requires a unique User-Agent or Referer naming the app**, so we send `modulo-drives-build/1.0`.
- `GET /assets?t=hdris|textures|models&c=<category>` → a map `id → {name, categories, authors, download_count, …}`.
- `GET /files/{id}` → for HDRIs `hdri[res][hdr|exr] = {url, size, md5}`; for textures `{Diffuse, nor_gl, Rough, AO, arm, Displacement, …}[res][jpg|png|exr]`. **`arm` is already AO/Rough/Metal packed (ORM)**, so no manual packing is needed. Downloads live on `dl.polyhaven.org`. We verify the `md5`.
- Licence: all assets are CC0. ToS 2.5: attribution is required only when *live-API* content is surfaced in an app. We download at build time and self-host, so attribution is not required, but we credit "Powered by Poly Haven" anyway, as the brief asks.
- The website ToS forbids scraping, so we use the API only.

### 5.2 ambientCG API v3 **(read)**
- `GET https://ambientcg.com/api/v3/assets?q=<query>&include=downloads&limit=N` → `assets[].downloads[] = {attributes: "2K-JPG", url: "https://ambientcg.com/get?file=X_2K-JPG.zip", size}`. Files are ZIPs containing `_Color`, `_NormalGL`, `_Roughness`, `_AmbientOcclusion` and `_Displacement` maps.
- Licence: CC0 1.0 for all assets. Credit is optional; the suggested text is "Created using <asset> from ambientCG.com, licensed under CC0 1.0".

### 5.3 glTF pipeline
- `@gltf-transform/functions`: `dedup()`, `weld()`, `simplify({simplifier: MeshoptSimplifier, ratio, error})` for LODs, `resample()`, `prune()`, `textureCompress()` / `toktx` for KTX2, and `meshopt()` with `EXTMeshoptCompression`.
- **KTX2/Basis:** UASTC for normal maps (quality), ETC1S for albedo/ORM (size). The local `ktx` v5 CLI (built from KhronosGroup source) is invoked by `ktx create --encode uastc|basis-lz --genmipmap`. Runtime decoding uses `KTX2Loader` with the Basis transcoder, which we self-host from `three/examples/jsm/libs/basis/`.
- **LODs:** LOD0 at 100 %, LOD1 at 35 %, LOD2 at 10 % via meshopt simplify, with switch distances 30 m / 90 m.
- Blender headless (`blender -b -P convert.py`) for FBX/OBJ/.blend → glTF. **Blender is not installed** (download.blender.org is not allowlisted). All chosen sources ship glTF/GLB directly, so it is not needed for the slice.

### 5.4 Car models: an honest assessment
- **CC0 options:** Kenney "Car Kit" and Quaternius "Cars" packs are CC0 and well made, but low-poly and stylised (about 1–3k tris), not AAA. Poly Haven has **no vehicles** (`/categories/models` lists 522 models; there is no vehicle category).
- **CC-BY options:** Sketchfab hosts good CC-BY cars, but many are recognisable real brands (trademark/trade-dress risk), and the download API needs an account token. We avoid real-brand lookalikes.
- **Decision:** a **procedural hero car** built in code: a fictional unbadged GT coupé generated from a lofted body section along a profile spline (about 30–60k tris), with separate meshes for glass, lights, wheels (procedural rims and tyre tread), brake discs and calipers, all on PBR materials (clearcoat paint, chrome, rubber, emissive lights, tinted glass). This is fully original, needs no licence, and the livery/material swaps produce the AI variants. Kenney/Quaternius CC0 props supplement the trackside.

### 5.5 Fonts
Google Fonts self-hosted (fonts.googleapis.com CSS → fonts.gstatic.com files) at build time, under the SIL Open Font License: **Saira** (display, numbers, with a wide "motorsport" feel) and **Inter** (UI body).

Sources:
- Poly Haven llms.txt / API guide **(read)** — https://polyhaven.com/llms.txt
- Poly Haven API ToS **(read)** — https://github.com/Poly-Haven/Public-API/blob/master/ToS.md
- Poly Haven licence **(read)** — https://polyhaven.com/license
- ambientCG licence **(read)** — https://docs.ambientcg.com/license/
- ambientCG API v3 **(read)** — https://docs.ambientcg.com/api/v3/
- glTF-Transform — https://gltf-transform.dev/
- KTX-Software — https://github.com/KhronosGroup/KTX-Software

---

## 6. Audio

- Google's *Racer* case study used **sample-based** engine audio because pure synthesis was too CPU-heavy on phones. They crossfaded and cross-pitched layers and warned that wide pitch shifts sound synthetic.
- Engine firing frequency is `f0 = rpm/60 · cylinders/2` for a four-stroke (Doerfler & Wyse 2026 use an RPM-driven harmonic-plus-noise model).
- **Decision:** we found no CC0 engine-loop set of sufficient quality on allowlisted domains (Freesound is not allowlisted). So we **synthesise RPM-layered loops offline at load time**: an `OfflineAudioContext` renders 4 loops (idle 900, low 2500, mid 4500, high 7000 rpm) using a harmonic-plus-noise firing model for a V8 (crank-order harmonics 0.5/1/2/4, per-cylinder jitter, exhaust resonator band-passes, intake noise). At runtime the two nearest layers are crossfaded with an equal-power curve and pitch-shifted by ≤ ±15 % (Racer's lesson). Separate on-load (throttle) and off-load layers get gain from throttle. This gives zero download cost and no licensing.
- **Tyre squeal:** band-passed noise plus a resonant 1.1–1.6 kHz sweep; gain from combined slip beyond peak, pitch from speed.
- **Wind:** pink noise through a low-pass whose cutoff and gain scale ∝ v².
- **Impacts:** procedural noise bursts + low thump, gain from impulse magnitude.
- **UI:** short synthesised ticks/confirms.
- **Spatial audio:** `PannerNode` (HRTF at High+, equalpower at Low) for AI cars, with distance model "inverse" and a ref distance of 6 m.
- **Music:** procedural generative synthwave-ish loop driven by a step sequencer (kick/bass/pad/arp), with intensity layers (pads only in menu → full in race → filter sweep on final lap).

Sources:
- Case study: The Sounds of Racer — https://web.dev/case-studies/racer-sound
- Doerfler & Wyse 2026, procedural engine synthesis — https://arxiv.org/html/2603.07584
- W3C public-audio thread on car sound / granular — https://lists.w3.org/Archives/Public/public-audio/2012AprJun/0118.html

---

## 7. Deployment **(read: Vercel limits docs)**

- **Hobby:** 100 MB CLI source upload per deployment (1 GB on Pro), 15,000 files per CLI deployment, 100 deployments/day, 45 min build. Git-integrated builds run on Vercel from the repo, so the *output* is what gets served.
- Cache headers: hashed assets get `Cache-Control: public, max-age=31536000, immutable` (Vercel's own guidance for content-hashed assets).
- **Storage decision:** **processed assets are committed to the repo** (`public/assets/**`, content-hashed filenames by the pipeline), and raw downloads are git-ignored. The total processed budget is ≤ 40 MB (initial ≤ 25 MB, plus lazy track packs), well inside Hobby limits and GitHub's 100 MB/file limit. Git LFS is unnecessary at this size and complicates Vercel builds (LFS must be enabled per project). External object storage adds a CORS/credential surface for no benefit at this size.
- COOP/COEP are **not needed**: rapier-compat runs single-threaded and we do not use `SharedArrayBuffer`.

Sources:
- Vercel limits **(read)** — https://vercel.com/docs/limits
- Vercel cache-control headers **(read)** — https://vercel.com/docs/headers/cache-control-headers

---

## Decisions

| Topic | Choice | Why | Source |
|---|---|---|---|
| Renderer | Three.js r187 `WebGPURenderer` (auto WebGL2 fallback) | One code path, TSL compiles to WGSL + GLSL, built-in GTAO/TRAA/SSR/bloom/motion-blur nodes | threejs.org manual + examples |
| Framework | Vanilla Three.js, HTML/CSS UI | Game loop owns update order; no React overhead; pmndrs/postprocessing incompatible with WebGPU | three.js WebGPU post manual |
| Post | TSL `RenderPipeline`: GTAO + TRAA + bloom + motion blur + SSR (High+) + LUT + AgX | Matches official example patterns; preset-gated | threejs.org examples |
| Tonemapping | AgX | Better saturated emissives than ACES | three.js `AgXToneMapping` |
| Physics engine | Rapier (`rapier3d-compat` 0.21) | WASM, deterministic, inlined WASM (no COEP) | rapier.rs |
| Vehicle model | Custom raycast suspension + simplified Pacejka on a Rapier rigid body | Built-in controller has no slip curve → poor drift control | Rapier API typings; Marco Monster; Pacejka |
| Timestep | Fixed 120 Hz, accumulator, interpolation, max 8 substeps | Stability, frame-rate independence | Gaffer On Games |
| Assists | Steer, counter-steer, TC, stability: on by default | Keyboard players need them within 30 s | §2.2 |
| Camera | Critically damped spring, velocity-blended yaw, FOV +14°/+10° boost, noise shake | Sense of speed without distortion | iRacing docs; Forza community; MIT/Disney study |
| Motion blur | Conservative, radial-masked, user slider, off at Low | Evidence that heavy blur doesn't help | MIT/Disney 2013 |
| AI | Min-curvature line, curvature speed profile, pure pursuit + PD, lane-offset overtakes | Proven, cheap, tunable difficulty | Forza Drivatar line/controller split |
| Rubber-banding | Mild grip-scale catch-up only, never top speed | Visible rubber-banding feels like cheating | Game AI Pro / Gamedeveloper |
| Hero car | Procedural, fictional GT coupé built in code | No CC0 car meets the bar; CC-BY cars risk brand lookalikes | Poly Haven categories; Kenney/Quaternius |
| HDRI/textures | Poly Haven + ambientCG via APIs at build time, self-hosted | CC0, API-sanctioned | Poly Haven ToS; ambientCG docs |
| Textures format | KTX2 (UASTC normals, ETC1S color/ORM), ≤ 2K except road | GPU memory + size | KTX-Software |
| Meshes | glTF + meshopt + LODs via glTF-Transform | Size + runtime perf | gltf-transform.dev |
| Engine audio | Offline-synthesised RPM layers, crossfaded, ±15 % pitch | No licensed loops available; Racer lessons | web.dev Racer case study |
| Music | Procedural step-sequenced, intensity layers | Zero download, no licence | — |
| Fonts | Saira + Inter, self-hosted, OFL | Open licence, motorsport feel | fonts.google.com |
| Asset storage | Processed assets committed in repo; raw ignored | Small total size; no LFS friction on Vercel | Vercel limits |
| Cache | `max-age=31536000, immutable` on hashed assets; no COOP/COEP | Vercel guidance; no SharedArrayBuffer | Vercel docs |
