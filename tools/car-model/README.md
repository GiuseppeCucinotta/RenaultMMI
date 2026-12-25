# Grand Modus 3D model

The owner's **Renault Grand Modus (phase II, 2008+)** — silver, no glass roof, 6-spoke 15" alloys — as
one light model for the infotainment UI (1920×480 panel, Raspberry Pi 5). The same file is drawn in two
styles by the renderer: an amber **wireframe** and a **solid** silver car.

`build.py` writes `out/grand_modus.glb`, copies it to `frontend/public/models/grand_modus.glb` and
generates `frontend/src/lib/wireframe/manifest.ts`. **Both are generated: never edit them by hand.**
The model is not wired into the app yet; `frontend/wireframe-preview.html` is where it is looked at.

## What the model must do (agreed with the owner)

- Run on a Raspberry Pi 5: budgets of **20 000 line segments, 40 000 triangles, 1.8 MB** (checked).
- Describe the car across the whole system, so every thing the UI may talk about is a **named part**:
  doors and tailgate that open, lights by function, the four wheels (tyre pressure), the four rear
  parking sensors with three distance bands each, and anchors for labels (fuel filler, battery, speakers, …).
- This car (the owner's own description and photos): rear fog lamps and reversing lamps are **two each,
  inside the tail-lamp clusters** (red above: tail light with the stop lamp in it; a clear band: indicator
  over reversing lamp; red below: fog — nothing in the bumper); a headlight is split by a bar into the **side light above** and, below, the
  main beam inboard and the dipped beam outboard, with the indicator in the inner tip; the two grille
  slots taper **towards the badge**; each mirror sits on a **rounded black base** that runs up into the shell and holds the side
  indicator repeater; the front indicators and the repeaters have **clear lenses** (material
  `lens_indicator`: amber only while lit); **no front parking sensors**; the fuel filler is at the rear on the car's right.
- The headlight runs back over the wing, so it is drawn on **two sheets**: the lower part on `oct_front`
  (an open outline ending on the seam) and its lobe on `top` (`HEADLIGHT_LOBE`); the tailgate comes down
  to the bumper's ledge and carries the plate and the chrome strip; the fog lamps sit inside the lower intake;
  the rear parking sensors sit in a **raised band** across the bumper that wraps its corners (`BUMPER_BAND`).
- The mirrors are **on the front doors** and swing with them, repeater included (see nested parts below).
- **The wireframe is the style that matters** (owner, 2026-12-08): the solid car is a secondary view.
  The section grid is part of the look: sets `grid_a` and `grid_b` are each a full grid at half density.

## Dimensions (manufacturer data)

Length 4.034 m · width 1.709 m (1.960 m with mirrors) · height 1.586 m · wheelbase 2.575 m ·
track 1.472 m front / 1.450 m rear · tyres 185/60 R15. See `model/spec.py`.

## How it is built

Frame: metres, Z up, front −Y, left (driver) +X. glTF is Y up, front +Z: `(x, y, z) → (x, z, −y)`.

1. **Reference shape** (`reference/shape.npz`, made once by `model/sample_reference.py` from the base
   mesh at `CAR_BASE_OBJ`): the body sampled as height fields ("charts") at 5 mm from several
   directions — side, top, front, rear, two corner views and three diagonal ones.
2. **Outlines** (`model/outlines.py`): every panel gap, glass, lamp and trim line is a curve drawn on
   one of four charts (`side`, `top`, `oct_front`, `oct_rear`), which together make the left half of the
   car; shared seams join them. Before use each chart is cleaned (`prepare`): holes and the bands
   along drawn lines are bridged with a harmonic membrane, then the surface is faired.
3. **Sheets** (`model/sheet.py`): a chart plus its curves is triangulated (Blender is used only for
   its constrained triangulator) with the curves as mesh edges. Each closed area is a **region** with a
   part and a material; a region may lie on a fitted **pane** (glass, lenses) or be a **relief**
   (mouldings, handles, plates, grille, lamp bowls: raised or sunk with crisp walls).
4. **Procedural pieces**: `wheels.py` (the alloy, tyre, disc, arch liners, floor), `mirrors.py`
   (shell, glass, foot, repeater), `fittings.py` (sensor bands, badges, third brake lamp, defroster, rear wiper, aerial, fuel flap),
   `engine_bay.py` (what lifting the bonnet shows: a dark tub hung from the bonnet's own outline and, in
   it, the engine with its cover and oil cap, gearbox, battery, fuse box, air box, coolant and washer
   tanks — a readable sketch of this car's layout, not its real parts; every piece is checked to sit
   at least 35 mm under the closed bonnet, and the `engine` and `battery` anchors are moved onto them).
5. **Assembly** (`model/assemble.py`): the left half and its mirror image; `model/lines.py` collects the
   drawn lines per part and adds the section grid; `model/export_glb.py` writes the glb.

## The glb contract (version 2)

```
GrandModus                       extras: contract_version, units, frame
  <part>                         translation = pivot; extras: kind, side?, hinge?, direction?, sensor?, band?, light?
    <part>__<role>               LINES; extras.wire_role = edges | grid_a | grid_b | opening | detail | zone
    <part>__surface_<material>   TRIANGLES + normals; extras.wire_role = "surface", extras.material
    <part>                       a part fixed to this one (`parent` in the parts table): it moves with it;
                                 its translation is relative to this part's pivot
```

A part node is any node with `extras.kind`, at whatever depth: `door_fl` → `mirror_l` → `repeater_l`.

| kind | parts | extras |
| --- | --- | --- |
| `shell`, `glass`, `mirror` | `body`, `roof`, `engine_bay`, `glass_windscreen`, `mirror_l/r` (children of `door_fl/fr`) | |
| `opening` | `door_fl/fr/rl/rr`, `tailgate`, `bonnet` (hinged at its rear edge, 52°) | `hinge: { axis, open_deg }` about the pivot |
| `wheel` | `wheel_fl/fr/rl/rr` | pivot = wheel centre (steering turns the front ones about Y) |
| `light` | `position`, `low_beam`, `high_beam`, `fog_front`, `brake`, `reverse`, `fog_rear`, `indicator_l/r` | one id = every lamp of that function, both sides (`brake` includes the high lamp) |
| `lamp` | `repeater_l/r` (children of `mirror_l/r`) | `light`: the light it belongs to (`indicator_l/r`). A lamp that had to be a node of its own because it moves; the renderer lights it with that light, the app never names it |
| `sensor` | `sensor_rear_1..4` (1 = the car's left; the car has none at the front — `SENSOR_ENDS` in `parts.py`) | pivot on the disc, `direction` |
| `zone` | `zone_<end>_<n>_<near\|mid\|far>` | `sensor`, `band`; bands at 0.3 / 0.7 / 1.2 m on the ground, hidden until shown |
| `anchor` | `fuel_filler`, `tank`, `engine`, `battery`, `antenna`, `speaker_*`, `vent_*`, `handbrake`, `microphone`, `screen`, `tyre_*` | no geometry; pivot = the point, `direction` |

The parts table is `model/parts.py`; the manifest (`model/manifest.py`) turns it into typed id lists
and the camera **subjects** for the frontend, so a renamed part is a type error there.
A change that renames a role, a kind or an extra is a new contract version (bump it in
`export_glb.py`; the renderer refuses a version it does not know).

## Running

Blender ≥ 5.2 and Python with numpy. From this folder:

```bash
blender -b --factory-startup --python build.py          # ~8 s: glb + frontend copy + manifest.ts
python3 check_glb.py                                     # contract, budgets, symmetry, lines on surfaces
python3 -m unittest discover -s tests -p "test_*.py"     # charts, curves
blender -b --factory-startup --python tests/run_in_blender.py    # sheets (needs the triangulator)
```

Then, in `frontend/`: `pnpm --filter modus-infotainment test` (includes `wireframe-asset.test.ts`,
which checks the shipped glb against the manifest).

## Changing things

| Change | Where |
| --- | --- |
| A panel gap, glass, lamp or trim outline | the curve in `model/outlines.py` (coordinates are on that sheet's chart) |
| A new raised or sunk detail | `relief(...)` in `outlines.py`; a new material also needs `COLOURS` in `export_glb.py` and `SOLID_LOOKS` in `frontend/src/lib/wireframe/style.ts` |
| A new part, light, sensor or anchor | `model/parts.py` (the manifest follows), then give it geometry |
| A new camera subject | `SUBJECTS` in `model/manifest.py` |
| Wheels, mirrors, badges, sensor bands | `wheels.py`, `mirrors.py`, `fittings.py` |
| What is under the bonnet | `engine_bay.py` (boxes and cylinders in the car's frame; the build refuses a piece that would poke through the closed bonnet) |

`legacy/` is the first pipeline (cutting up the base mesh, `s00`–`s08`); it is kept for reference and
is not used by `build.py`. `work/` is gitignored (renders, reference photos, old `.blend` files).

## Not modelled yet

Door thickness, inner panels and jambs; the cabin (seats, dashboard, steering wheel); see-through
glass; the front wipers; the "MODUS" lettering. Opening a door shows a dark interior. The bonnet has
no inner skin, stay or latch, and the engine bay is a sketch (no hoses, belts or wiring).
