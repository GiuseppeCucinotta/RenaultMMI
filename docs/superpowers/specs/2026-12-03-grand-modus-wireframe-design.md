# Grand Modus real-time wireframe — design

Status: draft for the owner's approval · 2026-12-03

## Intent

The Home car card shows `frontend/src/assets/modus_wireframe.png`: the raw triangles of an AI-generated
mesh, all layers seen through each other. The owner finds it confusing and "it doesn't even look like the
Grand Modus". They want a **clean, recognisable, more striking wireframe** of their own car, rendered **in
real time** so it can be seen from any side and move (e.g. the view swings above a door when it opens).

This project delivers the wireframe asset and a **web preview page** to judge the real-time look (on the
dev machine and on the Pi 5). Wiring it into the app comes next, as a separate project.

## Goals

- Recognisable at a glance as the owner's car: phase II Grand Modus front, correct proportions
  (4034 × 1709 × 1586 mm, wheelbase 2575, overhangs 802 / 657), the owner's 6-spoke 15" alloys,
  **no glass roof**.
- The chosen look, **style 3 "hybrid"** (`tools/car-model/work/renders/wire_styles.png`, bottom right),
  **with softer edges and glow than that test**:
  - *edge lines*: silhouette-defining creases, panel gaps, window outlines, lights, grille, wheel spokes;
  - *grid lines*: a faint regular mesh following the surfaces (sections, waterlines, buttock lines);
  - *cabin lines*: dim seats / dashboard / steering wheel, readable through the windows and from above;
  - hidden lines removed by invisible black occluders; a soft bloom; amber palette from `DESIGN.md`.
- The four doors and the tailgate open (animated), each carrying its own lines.
- Smooth on the Raspberry Pi 5 at the panel's 1920×480.

## Non-goals

- Wiring into the app (Home card, camera choreography driven by CAN door signals): next project.
- The textured/PBR model (abandoned by the owner) and pre-rendered videos (approach B, rejected).
- Opening bonnet, engine bay.

## Anti-goals (failure even if it "works")

- Noise again: double strokes, hatching, fragments, a grid so dense it fogs the shape.
- Edges as bright as the spike test (the owner asked for them softer).
- Stutter on the Pi.

## Approaches considered

- **A — real-time 3D (chosen by the owner).** Blender exports a `.glb` with line geometry (per part,
  so door lines move with the doors) plus black occluder meshes; three.js draws constant-width lines and
  a light bloom. Any angle, free camera, any combination of open doors. Risk: Pi GPU cost (bloom).
- **B — pre-rendered video from Blender.** Perfect glow, no 3D on the Pi, but only predetermined camera
  paths and 32 door combinations of heavy files. Contradicts "seen from every side".

## Design

### 1. Asset — new pipeline stage `tools/car-model/scripts/s08_wire.py`

Input `work/06_interior.blend` (the cleaned geometry already built: real dimensions, separated doors and
tailgate with hinge origins and `hinge_axis` / `open_angle`, glass, cabin, new wheels). Output
`work/export/grand_modus_wire.glb`, copied to `frontend/public/models/grand_modus_wire.glb` (committed:
the base mesh is not in the repo, so the app needs the derived asset).

- **Roof:** flatten the generator's sunroof recess (smooth the roof zone) so no line or grid kink shows it.
- **Edge lines** per part: edges sharper than ~32° between outer-skin faces, plus every border between
  outer skin and jamb/window rim (that is the panel gaps and glass outlines); wheels at ~38°. Cleanup is
  mandatory: merge near-duplicate/parallel strokes (double window-frame lines), drop fragments shorter
  than ~2 cm, chain segments into polylines and simplify them (≤ 3 mm deviation).
- **Grid lines** per skin part: plane sections at constant y (~8 cm), z (~6.5 cm) and x (~13 cm) on
  outer-skin faces only; tune spacing so it reads as a soft mesh at panel size.
- **Cabin lines:** sparse sections/outlines of seats, dashboard, steering wheel, boot floor.
- **Opening lines** (so an open door is not a black hole — the owner's "view above the door" example):
  edge lines on the door inner panels' outlines, the door jambs on the body, the sills and the boot
  aperture; a sparse grid on the door inner panels. Role `opening`, dimmer than the outer edges.
- **Occluders:** decimated solid copies of every part (glass excluded, so the cabin shows), exported
  **with normals**, decimated gently enough for a smooth rim. The roof's occluder is its own child
  (`body__occluder_roof`) so the preview can switch it off for a see-through top view; the owner decides
  in the preview whether the top view uses it.
- **glTF layout:** same hierarchy and extras as `s07_export.py` (`GrandModus` root; `door_fl/fr/rl/rr`,
  `tailgate` with hinge origins, extras `hinge_axis`, `open_angle`). Every part has children named
  `<part>__edges`, `<part>__grid`, `<part>__cabin` (LINES primitives, loose edges) and
  `<part>__occluder` (triangles), each with extras `wire_role`.
- **Budget:** ≤ 150k line segments in total after cleanup; occluders ≤ 100k triangles.
- `tools/car-model/README.md` gains the stage.

### 2. Preview page (frontend, dev only)

- `frontend/wireframe-preview.html`, served by the existing Vite dev server; not added to the production
  build. Reachable from the Pi's Chromium with `vite --host` on the dev machine.
- Dependency: **`three`** added to `modus-infotainment` (no install script; it is needed again for the app
  integration). No other new dependency.
- Reusable module `frontend/src/wireframe/` (the app integration will reuse it): loads the `.glb`,
  turns LINES into fat lines (`LineSegments2`, constant pixel width), a `setOpen(part, 0..1)` API with
  eased animation, camera presets with smooth transitions.
- **Body fill and rim (the style-3 look, softer):** the occluders write depth (polygon offset, so lines on
  the skin win) and add only a soft amber **rim** where the surface turns away from the camera (a
  facing/fresnel term, well below the spike's strength 0.9); everywhere else they add nothing, so the car
  is see-through to whatever is behind the canvas. The "softer edges" the owner asked for means both this
  rim and the edge-line brightness.
- **Bloom:** soft, at reduced resolution; the composite must keep the canvas transparency (a custom
  additive composite rather than `UnrealBloomPass`'s default output, if that one drops alpha).
- Pure logic (easing/door state, camera interpolation, line-role styling) in `frontend/src/lib/wireframe/`,
  covered by `node:test` suites in `frontend/test/`.
- Page controls: toggle each door and the tailgate; camera presets (front ¾, side, rear ¾, top, "above
  the door being opened" — the owner's example); auto-rotate; sliders for edge / grid / cabin brightness,
  line widths and bloom; a 1920×480 framing mode matching the panel; an FPS readout.
- Input follows the repo rules even on a dev page: drag to orbit with pointer events, **no `wheel`**
  handlers (so not three's `OrbitControls`).
- Colours: amber scale from `DESIGN.md` (edges ~amber-400, grid/cabin dimmer), transparent canvas so it
  can later sit over the app background.

### 3. Done when

- The owner approves the look in the preview (iterating on spacing, widths, brightness).
- On the Pi 5 the preview holds a steady frame rate at 1920×480 (target 60, floor 30) with bloom on.
  The page ships with the fallbacks as switches from the start — bloom resolution (full / half /
  quarter / off), rim on/off, grid density (full / half / off) — plus an on-page benchmark (a fixed
  10 s camera orbit with all doors cycling, reporting average and 1 % low FPS) so the owner can run it
  on the Pi and read back one number per setting. The test runs in Chromium on the Pi; Electron 40 uses
  the same Chromium engine, so the numbers carry over closely.
- Frontend definition of done: `pnpm --filter modus-infotainment test`, `pnpm lint`,
  `pnpm --filter modus-infotainment typecheck`. `AGENTS.md` updated (new dependency, preview entry,
  model asset).

## Calls made without the owner (check these)

- The car body is see-through (only rim + lines), not a black fill.
- Door inner panels, jambs, sills and boot aperture get dim `opening` lines.
- The roof occluder is switchable; whether the top view looks through the roof is decided in the preview.
- Fallbacks are built as switches up front, with an on-page benchmark the owner runs on the Pi.

## Left to the builder

Exact spacings, widths, colours within the amber scale and bloom parameters (tuned with the owner in the
preview); the line cleanup algorithm; the camera preset coordinates; decimation ratios within budget.
