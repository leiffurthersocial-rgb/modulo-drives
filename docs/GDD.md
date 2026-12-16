# Modulo Drives — Game Design Document

## 1. Concept: what "Modulo" means

| # | Interpretation | Pitch | Cost | Risk |
|---|---|---|---|---|
| A | **Snap-together modular tracks + editor** | Tracks are built from a kit of segments (straight, curve-R30/R60/R120, S-bend, crest, split/join). A player-facing editor lets you build and share. | High: editor UX, validation, sharing, AI line on arbitrary tracks | Editor eats the polish budget |
| B | **Modulo circuits: the lap mutates** | Each circuit has *modulo gates*. On lap *n*, gate *g* opens its branch when `n mod k_g == 0`. Lap 1 is the "base" layout; later laps open shortcuts, close corners, or reroute through a new section. The HUD shows the next lap's layout as you cross the line. | Medium: branches are authored segments; AI line per layout variant | Low: branches are authored, not free-form |
| C | **Modular car tuning** | The car is assembled from modules (aero, engine, tyres, diff) with trade-offs. | Medium: tuning UI, balance | Shallow without a career/economy |

**Recommendation: B, built on the segment kit from A.** Internally every track is a sequence of
modular segments (so A's kit is the authoring tool, and a player editor becomes a later milestone).
The player-facing hook is B: *laps that change*. It is a clear and novel hook, it suits a
3-lap race, it gives replay value for time trial (learn every layout), and its cost is bounded:
two layout variants per track, both authored. C is kept in reduced form: three livery/handling
presets in the garage.

## 2. Vertical slice scope

- **1 hero car:** the "Modulo GT-R1", a fictional unbadged front-engine RWD GT coupé, procedurally modelled. There are 4 liveries (*Sunset Orange*, *Midnight Blue*, *Racing White*, *Graphite*), and the AI uses the others.
- **2 tracks:**
  - **Costa Dorada:** a golden-hour coastal circuit with cliffs, a sea horizon, warm low sun and long shadows. About 3.2 km. Modulo gate: on even laps a cliff-top chicane is replaced by a fast seaside sweeper.
  - **Neon Grid:** a night city circuit with wet asphalt, sodium and neon light, and reflections. About 2.6 km. Modulo gate: on lap 2 an underpass shortcut opens; on lap 3 a hairpin is rerouted through a plaza.
- **Modes:** Time Trial (unlimited laps, ghost of best lap, sector splits) and Race (3 laps, 5 AI, rolling-grid start with a countdown).
- **Screens:** Boot → Title/Menu → Garage (car turntable, livery, assists) → Track select → Loading (real progress) → Race → Results (position, best lap, ghost saved) → back to the menu. Settings is reachable from the menu and pause.
- **Input:** keyboard (WASD/arrows, Space handbrake, Shift boost, C camera, R reset, Esc pause), gamepad (standard mapping, triggers analogue, rumble where supported), touch (left half: steering slider, right half: throttle/brake/boost buttons).
- **Settings:** graphics preset (Auto/Low/Medium/High/Ultra) + resolution scale + motion blur + camera shake; audio (master/music/SFX); controls (assists toggles, steering sensitivity, units km/h vs mph).

## 3. Core loop and mechanics

- **Drive:** grip racing with a forgiving limit; the assists make it accessible.
- **Drift → Boost:** a sustained drift (angle > 12°, speed > 15 m/s) fills the boost meter, and so do slipstreaming (within 12 m behind a car for 1 s) and near-misses. Boost: +35 % force, FOV kick, flame.
- **Modulo gates:** at the line, the banner shows the next lap's layout ("LAP 2 — SEASIDE SWEEPER OPEN"), and holographic barriers animate open/closed.
- **Scoring:** Race = position; Time Trial = lap time, with medals (Gold/Silver/Bronze targets per track).
- **Fail-safes:** auto-reset if upside down or off-track for > 3 s (R for manual); wrong-way warning.

## 4. Art direction

**Mood reference (described):** late-90s Japanese arcade racers meet a modern automotive commercial. Clean, glossy cars under hard, low sun. Long cinematic shadows. A coastline that glows at golden hour. At night, a rain-slick downtown where every surface mirrors neon. Graphic, confident UI in the spirit of motorsport broadcast graphics: tight type, angled cuts, one accent colour.

**Palette**

| Role | Costa Dorada | Neon Grid | UI |
|---|---|---|---|
| Key | Sun #FFB45A | Sodium #FF9A3C | Accent #FF4D1F (Modulo Orange) |
| Fill | Sky #6FA8D8 | Neon cyan #29E0FF / magenta #FF2BD6 | Ink #0B0D12 |
| Shadow | Teal-blue #1C3448 | Deep blue #070B1A | Panel rgba(11,13,18,0.72) |
| Ground | Sand #D8B88A, asphalt #3A3A3C | Wet asphalt #121318 | Text #F3F5F8, muted #8A93A6 |

**Lighting**
- Costa Dorada: sun elevation 9°, colour temperature about 3600 K, intensity 3.2, HDRI *kloofendal/venice_sunset*-class sky, exp fog density 0.0012 with a warm tint, LUT pushing warm highlights and teal shadows.
- Neon Grid: moon/sky fill 0.15, HDRI urban night, emissive signage (bloom), street lamps as instanced emissive heads + a few real point lights near the player (budget 8), wet road SSR at High+, fog 0.006 blue.

**UI style:** dark translucent panels with 12° skewed edges, a single orange accent bar, large tabular numerals. Speed sits bottom-right in a circular tach. Position and lap are top-left; the minimap is bottom-left. Transitions are a 250 ms skew-wipe plus fade. The motion language is fast in and eased out (cubic-bezier(.2,.8,.2,1)).

**Typography:** **Saira** (500/700/800 for headings and numerals, Saira Condensed feel through `font-stretch`) and **Inter** (400/600, body). Both SIL OFL, self-hosted.

**Car design language:** long hood, cab-rear proportions, wide rear haunches, a light bar across the tail, quad round tail lamps, a split front splitter and a ducktail. No badges, no grille logo; a "MD" decal is allowed only as an abstract livery number.
