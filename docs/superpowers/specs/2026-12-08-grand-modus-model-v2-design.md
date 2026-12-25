# Grand Modus model v2 — a clean, semantic model (wireframe + solid) for the whole infotainment

Status: approved by the owner with amendments (2026-12-08): two rear fog lamps and two reverse lamps,
side repeaters on the mirrors, no glass roof, plus a non-wireframe (solid) version.
Supersedes the asset part of `2026-12-03-grand-modus-wireframe-design.md` (the look chosen there stays).

## Intent

The owner's Renault Grand Modus (phase II) must become **the one representation of the car used all
over the infotainment**: open doors, lights, tyre pressure, parking sensors, seatbelts, fuel, audio,
climate, and whatever comes next. It runs on a Raspberry Pi 5 class machine on the 1920×480 panel.

The current asset (`grand_modus_wire.glb`, built by `s08_wire.py`) is not good enough for that:

- **Dirty lines.** They are detected creases and plane sections of an AI-generated, knife-cut mesh:
  jagged, broken strokes and a fragmented grid. More cleanup cannot fix a lumpy source surface.
- **Heavy for what it shows.** ~30 000 line segments, ~97 000 occluder triangles, and a render loop
  that draws every frame even when nothing moves.
- **Describes almost nothing.** 10 parts (body, 4 doors, tailgate, 4 wheels, cabin). No lights, glass,
  seats or reference points, while the CAN decoder already reports beams, fog lights, indicators,
  reverse, rear defroster, climate, parking brake and seatbelt.

So the model is **rebuilt**, not patched: new clean surfaces and authored curves, split into named
parts for everything the system may want to point at.

## Goals

1. **Recognisable and clean.** Smooth, symmetric surfaces; panel gaps, window outlines, lights and
   grille as smooth authored curves; a regular grid that follows the surfaces. Phase II front, real
   dimensions (4034 × 1709 × 1586 mm, wheelbase 2575, overhangs 802 / 657, tracks 1472 / 1450,
   185/60 R15), the owner's 6-spoke 15" alloys, **no glass roof**, LHD cabin.
2. **Semantic.** Every thing the system may describe is a named node or anchor (list below), with a
   generated, typed manifest so app code never hard-codes a node name or a coordinate.
3. **Light.** One `.glb`, no Draco. Hard budgets: **≤ 20 000 line segments in total, of which
   ≤ 12 000 visible in the default state** (sensor bands, defroster and close-up detail are hidden
   by default), **≤ 40 000 surface triangles** (the same surfaces are the wireframe's occluders and
   the solid style's skin), **≤ 3 000 fill triangles, ≤ 1.8 MB**. The renderer draws
   **only when something changes**. If a denser grid and the Pi frame rate ever conflict, the frame
   rate wins.
4. **Two styles from one asset.**
   - `wireframe` — the look the owner chose on 2026-12-03: hybrid (edges + faint grid + dim cabin),
     amber scale from `DESIGN.md`, hidden lines removed, soft rim and bloom, softer than the spike.
   - `solid` — requested on 2026-12-08: the same clean surfaces shaded as the owner's silver car.
     A stylised studio look, not photorealism: metallic silver paint from a procedural reflection
     gradient (no lights, no shadow maps, no textures), dark tinted see-through glass, black trim,
     chrome mirror caps and grille slats, a soft contact shadow, and the authored curves drawn as
     thin dark panel lines. Every state (openings, lamps, highlights, sensor bands) works in both.
5. **Rebuildable without the backup drive.** The small shape data the build needs is stored in the
   repo; only re-deriving that data needs the AI base mesh.

## Non-goals

- Wiring into the app (Home car card, Settings artwork slot, CAN → UI). The owner asked to be consulted
  first; that is the next project. This one ends at the asset, the renderer module and the preview page.
- Photorealism: image textures, PBR environment lighting, ray-traced renders, pre-rendered videos.
  (The December PBR attempt was rejected as ugly; `solid` is a clean stylised render instead, and the
  owner judges it at checkpoint 1.)
- Opening bonnet and engine bay (the bonnet is a named part that can be highlighted, but stays shut).
- Decoding new CAN signals. Tyre pressure and parking sensors have no data source today: the model
  only provides the parts to show them.

## Anti-goals (failure even if it "works")

- Noise again: jagged or doubled strokes, fragments, a grid that fogs the shape.
- A model that looks like a generic hatchback instead of the Grand Modus.
- Stutter or a permanently busy GPU on the Pi.
- App code reaching into the glb by string or by magic coordinates.

## Constraints

- Blender ≥ 5.2 headless, Python + numpy only (no new Python dependency).
- Frontend: `three` is the only 3D dependency; pointer input only — **no `wheel` / `auxclick`**
  handlers, no `OrbitControls`; pnpm only; strict TS; definition of done = test + lint + typecheck.
- glTF frame unchanged: Y up, car front +Z, car left (driver) +X, ground at y = 0, metres.
- `frontend/public/models/grand_modus_wire.glb` stays the asset path and stays generated (never
  hand-edited).

## Approaches considered

- **A — keep the pipeline, clean harder** (fit splines to the detected strokes, smooth more). Cheapest,
  but the lines still come from a lumpy, knife-cut mesh; lights, glass and seats would still be face
  selections on it. Rejected: it cannot reach "clean", and it adds nothing semantic.
- **B — free-hand a new model from blueprints only.** Cleanest topology, but no blueprint of this car
  is in the project and the proportions would be guessed. Rejected for accuracy.
- **C — resurface (chosen).** Use the AI mesh only as a *measuring reference*: sample its shape, smooth
  and symmetrise it, constrain it to the manufacturer dimensions, and build new structured surfaces from
  that. Every feature (door cuts, glass, lights, grille, handles, mouldings) is an authored smooth curve
  placed on those surfaces, checked against the reference photos. Parts are separate by construction.

The owner confirmed the rebuild in conversation (2026-12-08) and added tyre pressure and parking sensors.

## Design

### 1. The parts (what the model can describe)

Ids are final and are the contract with the app. `l` / `r` = the car's left / right.

| Group | Ids | Notes |
| --- | --- | --- |
| Shell | `body`, `bonnet`, `roof` | static; `roof` separable so a top view can look into the cabin |
| Openings | `door_fl`, `door_fr`, `door_rl`, `door_rr`, `tailgate` | origin on the hinge, `hinge_axis`, `open_angle`; each carries its skin, glass, handle, inner panel |
| Glass | `glass_windscreen`, `glass_rear` (+ `defroster` lines), door and quarter glasses | outlines only, see-through |
| Mirrors | `mirror_l`, `mirror_r` | |
| Lights, by function | `position`, `low_beam`, `high_beam`, `fog_front`, `fog_rear`, `indicator_l`, `indicator_r`, `brake`, `reverse` | one light id drives several lamps: `indicator_l` = front + **mirror repeater** + rear; `brake` includes the third brake light; **`fog_rear` and `reverse` are two lamps each** (left and right), as on the owner's car; `fog_front` = the two round lamps in the lower bumper |
| Wheels | `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr` | spin about their axle; the two front ones sit under a steering pivot. Also the subject for **tyre pressure** |
| Parking sensors | `sensor_front_1..4`, `sensor_rear_1..4` | each with 3 distance bands (near / mid / far arcs) that can be lit separately |
| Cabin | `seat_fl`, `seat_fr`, `seat_rl`, `seat_rc`, `seat_rr`, `steering_wheel`, `dashboard` | `seat_fl` is the driver (LHD); seats are the subject for seatbelts |
| Anchors (points, no geometry) | `fuel_filler`, `fuel_tank`, `engine`, `battery`, `antenna`, `speaker_fl/fr/rl/rr`, `vent_l/cl/cr/r`, `handbrake`, `microphone`, `screen` | position + outward direction, for labels and callouts |

Jambs, sills, inner door panels and the boot aperture keep dim `opening` lines, so an open door is not
a black hole (unchanged from the December design).

### 2. Geometry (Blender pipeline, `tools/car-model/`)

- **Shape data.** A one-off script samples the normalised base mesh (after the existing dimension and
  wheelbase corrections) into a compact file committed under `tools/car-model/reference/`. The build
  reads only that file.
- **Surfaces.** Structured, mirrored left/right, smoothed, pinned to the manufacturer dimensions; wheel
  arches are true arcs centred on the axles; the roof has no recess.
- **Curves.** Door, glass, light, grille, bumper, moulding and handle outlines are authored as smooth
  curves (the traced outlines in `scripts/outlines.py` are the starting point) and projected onto the
  surfaces. Panels are trimmed along them, so gaps are exact and identical on both sides.
- **Lines.** `edges` = the authored curves and true creases; `grid` = regular sections of the smooth
  surfaces, in two interleaved sets (density switch); `cabin`, `opening` as today; new `zone` (sensor
  arcs) and `detail` (defroster, light internals, wheel and handle detail).
- **Fills.** A state must read at a glance even when a lamp is ~35 px wide, so outlines alone are not
  enough. New triangle role `fill`: every lamp lens and every sensor band has a small flat mesh that
  the renderer makes glow when it is on (invisible otherwise). Highlighting a whole part (a door, a
  wheel, a seat) needs no extra geometry: the renderer tints that part's occluder.
- **Surfaces.** The same clean surfaces, tessellated once, with smooth normals and one material name
  per mesh (`paint`, `glass`, `trim`, `chrome`, `lamp`, `tyre`, `rim`, `cabin`). In `wireframe` they
  are the invisible occluders (glass skipped, so the cabin shows); in `solid` they are the visible
  skin. Children are named `<part>__surface_<material>`, role `surface`.
- **Wheels.** Rebuilt procedurally: tyre profile, 6-spoke rim from `work/reference/5_wheel.png`.
- **Checks.** `check_wire_glb.py` enforces the contract (every id above, roles, extras, budgets,
  left/right symmetry). Pure helpers are unit-tested with `python3 -m unittest`. Each build writes
  comparison renders at the reference photos' angles, and one at panel size (car ≈ 600 px wide).

The old stages (`s00`–`s08` and their helpers) are **not deleted**: they move to
`tools/car-model/legacy/` (nothing here is committed yet, so a delete could not be undone).

### 3. Contract and manifest

- glb hierarchy: root `GrandModus` → the part ids above; line children `<part>__<role>`, surfaces
  `<part>__surface_<material>`; extras carry `wire_role`, `grid_set`, hinge data, wheel axle, light id, sensor
  band, anchor direction, plus `contract_version: 2` on the root.
- The build also generates `frontend/src/lib/wireframe/manifest.ts` (marked generated): id unions
  (`OpeningId`, `LightId`, `WheelId`, `SensorId`, `SeatId`, `AnchorId`, `PartId`) and a table of
  **subjects** — for each thing the UI may present (a door, front lights, tyres, rear parking, fuel,
  audio, …) the parts involved and a recommended camera pose. A frontend test reads the glb and fails
  if it and the manifest disagree.

### 4. Renderer module (`frontend/src/wireframe/`, `src/lib/wireframe/`)

Extends the existing `WireframeCar`; pure logic stays in `src/lib/wireframe/` with `node:test` suites.

- `setRenderStyle("wireframe" | "solid")`, `setOpen(id, open)` (exists), `setLight(id, level)`, `setHighlight(partIds, tone)` where tone is
  `normal | accent | warning`, `setSensorBand(id, band | null)`, `setSteer(angle)`,
  `focus(subject)`, `project(anchorId)` → screen position for an HTML label.
- **Draw on demand:** frames are rendered only while something animates or after a state change.
- **Quality tiers** `high | medium | low` (bloom resolution or off, grid density, rim) replacing the
  loose switches, so the Pi setting is one value.
- **Sizes.** The look must hold from a small card (car ≈ 300 px wide) through the tuning size
  (≈ 600 px) to a close-up of one lamp or wheel. Lines keep a constant pixel width; the renderer
  picks the line set from the car's size on screen: small → `edges` only plus the sparse grid set;
  normal → both grid sets; close-up → `detail` lines as well.
- **Colours** are tokens in `src/lib/wireframe/style.ts`, tunable from the preview. In `wireframe`
  the car and lit lamps stay in the amber scale (a lit lamp is the brightest amber); in `solid` lamps
  glow in their real colours (white, amber, red). In both, `accent` = amber-300 and `warning` = the
  red the app already uses, with a slow pulse.
- `solid` needs no bloom pass, so it is the cheaper style on the Pi.
- One WebGL canvas at a time is the supported use (several contexts are costly on the Pi); the parsed
  asset is cached so switching screens does not reload it.
- The preview page gains controls for every new capability and keeps the 10 s benchmark.

### 5. Done when

- The owner approves the look in the preview page (iterating on curves, spacing, brightness).
- `check_wire_glb.py` passes with the budgets above; Python unit tests pass.
- `pnpm --filter modus-infotainment test`, `pnpm lint`, `pnpm --filter modus-infotainment typecheck` pass.
- The benchmark on the dev machine is recorded; **the Pi 5 measurement is run by the owner** with the
  same benchmark (target 60 fps, floor 30 at 1920×480 on the `medium` tier) — it cannot be measured here.
- `tools/car-model/README.md` and `AGENTS.md` describe the new pipeline, contract and manifest.

## Calls made without the owner (check these)

- The bonnet is a separate, highlightable part but does not open.
- Front parking sensors are modelled too (the car may only have rear ones).
- Five seats, each separately addressable; a middle rear seat is included.
- The anchor list (fuel, engine, battery, antenna, four speakers, four vents, handbrake, microphone,
  screen) is a guess at future needs; adding one later is a one-line change plus a rebuild.
- States use filled glowing shapes (lamp lenses, sensor bands, tinted parts), not just brighter lines.
- In `wireframe`, lit lamps stay amber (monochrome design) and only `warning` leaves the amber scale,
  using the app's existing red; in `solid`, lamps use real colours. All are tokens the owner can change.
- What "non-wireframe" means: a stylised solid render of the same surfaces in the car's silver, with
  no textures and no scene lights — chosen because it is cheap on the Pi and cannot drift from the
  wireframe. One asset serves both, so the surface budget rose from 16 000 to 40 000 triangles.
- The budgets are hard caps; frame rate on the Pi wins over grid density.
- Three line-detail levels chosen automatically from the car's size on screen.
- **From the owner (2026-12-08, photo `work/reference/6_owner_front34.png`):** silver paint, no glass
  roof, front fog lamps, chrome mirror caps with the side repeaters in them, two rear fog lamps and two
  reverse lamps, chrome grille slats either side of the badge.
- **Still general-knowledge guesses** (no photo shows them; corrected at checkpoint 1 or 2): the exact
  position of the rear fog and reverse lamps, antenna at the rear of the roof, side mouldings on the
  doors, the 6-spoke alloys from `5_wheel.png`, and the whole cabin layout.
- Old pipeline scripts are moved to `legacy/`, not deleted.
- No commit is made unless the owner asks.

## Checkpoints with the owner

1. **Shape** — the new surfaces and main curves, closed car, three views, in both styles, before any
   detail work. This is where "that is / is not my car" and the solid look are settled.
2. **Parts** — openings, lights, sensors, cabin in the preview page.
3. **Look and speed** — final tuning in the preview, then the benchmark on the Pi.

## Left to the builder

The surface-fitting method, curve coordinates, grid spacing, tessellation density within the budgets,
exact anchor coordinates, camera poses per subject, bloom/rim parameters per tier, file layout of the
new pipeline scripts.
