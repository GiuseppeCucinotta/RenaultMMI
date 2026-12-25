# Grand Modus Model v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the owner's Grand Modus as one clean, semantic glb (lines + surfaces + fills + anchors) that the existing three.js module renders as a wireframe or as a solid, with a typed manifest.

**Architecture:** The AI base mesh is sampled once into smoothed, symmetrised *chart heightfields* (side, top, front, rear, diagonal) stored in the repo. Every visible panel is a 2D outline authored in one chart's plane, triangulated there (constrained Delaunay) and lifted onto that chart; panels share seam polylines, and only the car's left half is built, then mirrored. Lines are the authored curves plus plane sections of the finished surfaces. The frontend module loads the v2 contract, draws on demand and exposes one state API for both styles.

**Tech Stack:** Blender 5.2 Python (numpy only) for sampling, triangulation (`mathutils.geometry.delaunay_2d_cdt`), glTF export; three.js 0.187, TypeScript strict, `node:test` via tsx.

**Spec:** `docs/superpowers/specs/2026-12-08-grand-modus-model-v2-design.md`

**Execution:** native (one session). The geometry is tuned by looking at renders, which does not survive a hand-off between agents; one fresh reviewer checks the whole result at the end.

## Global Constraints

- Blender world frame: metres, Z up, front −Y, left (driver) +X, ground z = 0. glTF frame: Y up, front +Z, left +X (`(x, y, z) → (x, z, −y)`).
- Real dimensions: 4034 × 1709 × 1586 mm, wheelbase 2575, overhangs 802 / 657, tracks 1472 / 1450, tyres 185/60 R15.
- Owner's car: silver, **no glass roof**, front fog lamps, chrome mirror caps with the indicator repeaters, two rear fog lamps, two reverse lamps, 6-spoke 15" alloys, LHD.
- Hard budgets: ≤ 20 000 line segments total, ≤ 12 000 visible by default; ≤ 40 000 surface triangles; ≤ 3 000 fill triangles; glb ≤ 1.8 MB; no Draco.
- Part ids exactly as in the spec §1. Root extra `contract_version: 2`.
- Build Python: numpy only. Frontend: `three` only; pointer input only, **no `wheel` / `auxclick`**; pnpm only.
- `frontend/public/models/grand_modus_wire.glb` and `frontend/src/lib/wireframe/manifest.ts` are generated — never hand-edited.
- Old `s00`–`s08` scripts and helpers move to `tools/car-model/legacy/`; nothing is deleted. No commit unless the owner asks.
- Frontend done = `pnpm --filter modus-infotainment test` + `pnpm lint` + `pnpm --filter modus-infotainment typecheck`.

## Review Focus

- A panel outline that leaves its chart's valid area (no base sample under it) must fail the build with the panel's name, not produce a hole or a spike (Task 2 test `test_lift_outside_chart_raises`).
- Left/right must be identical: the checker mirrors every `_l` / `_fl` / `_rl` node and compares it with its twin (Task 6).
- Toggling a door mid-animation, or changing a lamp while nothing else moves, must draw exactly the frames needed and then stop (Task 7 test `render loop goes idle`).
- A glb whose contract version or node set does not match the manifest must show a readable error in the preview, not a blank canvas (Task 7 test `rejects a contract mismatch`).
- Switching style while a part is highlighted or a lamp is on must keep that state (Task 7 test `state survives a style switch`).

---

## Status — 2026-12-08

- Tasks 1–3 done; owner checkpoint 1 passed ("it is the Modus"), with the request to raise the visual quality.
- Quality pass done on top of the plan: harmonic hole bridging, fairing, roof rails from the diagonal chart,
  reliefs (mouldings, handles, plates, grille, lamp bowls), window frames, the owner's alloy, new mirrors, badges.
- Task 5 done except the cabin (lights by function, sensors + bands, anchors, third brake lamp, defroster).
- Task 6 done (`check_glb.py`, generated `manifest.ts`, `wireframe-asset.test.ts`).
- Task 7 done (`state.ts`, `quality.ts` — the level of detail lives there instead of a separate `detail.ts`).
- Open: Task 4 (door thickness, inner panels, jambs) and the cabin; see-through glass; Task 8's Pi benchmark
  and the fresh-reviewer pass.

### Task 1: Reference shape data

**Files:**
- Create: `tools/car-model/model/charts.py` (pure numpy), `tools/car-model/model/sample_reference.py` (Blender, one-off), `tools/car-model/reference/shape.npz`, `tools/car-model/tests/test_charts.py`
- Move: `tools/car-model/scripts/*` → `tools/car-model/legacy/` (and `tests/test_wire_lines.py` → `legacy/tests/`); `model/wire_lines.py` is a copy kept in use.

**Interfaces:**
- Produces: `charts.Chart(name, origin, u_axis, v_axis, direction, step, height)` with `lift(uv: (N,2)) -> (N,3)` (bilinear; raises `ChartError` outside valid data), `normal(uv) -> (N,3)`, `valid(uv) -> (N,) bool`; `charts.load(path) -> dict[str, Chart]`; `charts.smooth_masked(h, mask, sigma_px) -> h` (normalised Gaussian, NaN-aware); `charts.inpaint(h, hole_mask) -> h`.
- Chart names: `side`, `top`, `front`, `rear`, `corner_front`, `corner_rear`, `shoulder` — all for the +X half, already symmetrised (left/right averaged) and wheelbase-corrected with `warp_y` from the old stage 04.

- [ ] Tests first (`python3 -m unittest tests/test_charts.py`): a synthetic sphere heightfield lifts within 0.5 mm; `smooth_masked` ignores NaN and masked bumps; `inpaint` fills a hole on a plane exactly; `lift` outside valid data raises `ChartError`.
- [ ] Implement `charts.py`; run tests → PASS.
- [ ] `sample_reference.py`: open `work/00_base.blend`, warp, ray-cast each chart on a 6 mm grid from both sides, mask mirrors / handles / wheels / antenna / wipers, inpaint, smooth (σ 20 mm), pin the bounding box to the spec, store as uint16 in `reference/shape.npz` (≤ 2 MB). Print the residual vs the raw base (expect median < 4 mm).
- [ ] Debug sheet `work/renders/v2_charts.png` (shaded heightfields); look at it: no handles, no mirror stub, no sunroof recess, no lumps.

### Task 2: Panels (curves → trimmed surfaces)

**Files:**
- Create: `tools/car-model/model/curves.py` (smooth closed/open curves from control points, offset, densify, simplify), `model/panels.py` (outline + chart → mesh), `model/outlines.py` (all authored coordinates, one table per chart), `tests/test_curves.py`, `tests/test_panels.py` (run inside Blender: `blender -b --factory-startup --python tests/run_in_blender.py`)

**Interfaces:**
- Produces: `curves.smooth_closed(points, corner_radius=None, step=0.01) -> (N,2)`; `curves.arc(center, r, a0, a1, step)`; `panels.Panel(name, part, material, chart, outline, holes=[], lattice=0.06)`; `panels.build(panel, charts) -> Mesh(verts (N,3), tris (M,3), boundary loops)`; seam vertices are shared by passing the same lifted 3D polyline to both neighbours.
- `outlines.py` exports `PANELS: list[Panel]` and `FEATURES: list[Feature(name, part, role, chart, curve)]` (lines that do not bound a panel: creases, mouldings, grille slats, handles, defroster).

- [ ] Tests: a square outline with a round hole triangulates with every boundary vertex on the outline and no triangle inside the hole; two panels sharing a seam have identical seam vertices; `test_lift_outside_chart_raises`.
- [ ] Implement; run tests → PASS.
- [ ] Author the shell outlines (roof, bonnet, windscreen, rear glass, tailgate, 4 doors + glasses, quarter glasses, front fascia, wings, rear quarters, bumpers, sills, wheel arches as arcs on the axles) by overlaying them on the base's orthographic renders and on the owner's photo; iterate until the overlay sheet `work/renders/v2_outlines_*.png` matches.

### Task 3: First assembled car + minimal viewer → **owner checkpoint 1**

**Files:**
- Create: `tools/car-model/model/wheels.py` (tyre + 6-spoke rim, procedural), `model/lines.py` (plane sections, crease/outline lines, cleanup through `wire_lines.clean`), `model/export_glb.py`, `tools/car-model/build.py` (entry: `blender -b --factory-startup --python build.py`)
- Modify: `frontend/src/wireframe/WireframeCar.ts`, `materials.ts`, `src/lib/wireframe/style.ts`, `frontend/test/wireframe.test.ts` (v2 roles, `setRenderStyle`)

**Interfaces:**
- Produces the glb contract of spec §3: nodes `<part>`, children `<part>__edges|grid_a|grid_b|opening|detail|zone` (LINES), `<part>__surface_<material>` (triangles + normals, extra `wire_role: "surface"`, `material`), `<part>__fill_<id>` (triangles, `wire_role: "fill"`), root extra `contract_version: 2`.
- `WireframeCar.setRenderStyle(style: "wireframe" | "solid"): void`.

- [ ] Build shell + glass + wheels + mirrors (simple) → glb; `solid` materials: silver reflection-gradient paint, dark glass, black trim, chrome, tyre; panel lines dark.
- [ ] Capture front ¾, side, rear ¾, top in both styles at panel size and enlarged; compare with the reference photos; fix what is off.
- [ ] **Stop: show the owner the captures (checkpoint 1).**

### Task 4: Openings

- [ ] Door and tailgate thickness, inner panels, jambs, sills, boot aperture, B-pillars; hinge origins, `hinge_axis`, `open_angle` (doors 68° / 70°, tailgate 85°, as in the old model); `opening` lines; arch liners; floor. Capture every opening in both styles.

### Task 5: Lights, sensors, cabin, anchors

- [ ] Lamps as `fill` meshes with extra `light` (ids of spec §1; `fog_rear` ×2, `reverse` ×2, repeaters in the mirrors, third brake light), lamp outlines + `detail` internals.
- [ ] `sensor_front_1..4`, `sensor_rear_1..4`: node at the bumper, extra `direction`; three bands each as `fill` + `zone` arcs (`band: "near" | "mid" | "far"` at 0.3 / 0.7 / 1.2 m).
- [ ] Cabin: 5 seats, steering wheel (left), dashboard, parcel shelf; `cabin` lines.
- [ ] Anchors as empty nodes with extras `anchor: true`, `direction`.
- [ ] Defroster lines on `glass_rear`.

### Task 6: Contract checker + manifest

**Files:**
- Create: `tools/car-model/check_glb.py`, `tools/car-model/model/manifest.py` → writes `frontend/src/lib/wireframe/manifest.ts`; `frontend/test/wireframe-asset.test.ts`

**Interfaces:**
- `manifest.ts` exports `OPENING_IDS`, `LIGHT_IDS`, `WHEEL_IDS`, `SENSOR_IDS`, `SEAT_IDS`, `ANCHOR_IDS`, `PART_IDS` (as const arrays + union types), `SUBJECTS: Record<SubjectId, { parts: PartId[]; view: CameraPose }>`, `CONTRACT_VERSION = 2`.

- [ ] `check_glb.py`: every id present, roles valid, extras present, budgets, mirror symmetry (≤ 1 mm), lines lie on surfaces (sampled, ≤ 2 mm). Exit non-zero with the offending node.
- [ ] `wireframe-asset.test.ts`: parse the glb's JSON chunk; every manifest id is a node and vice versa; contract version matches.

### Task 7: Renderer API + preview → **owner checkpoint 2**

**Files:**
- Create: `frontend/src/lib/wireframe/state.ts` (pure: lamp / highlight / sensor / steer state, dirty tracking), `detail.ts` (line set from on-screen size), `quality.ts` (tiers)
- Modify: `WireframeCar.ts`, `materials.ts`, `bloom.ts`, `preview.ts`, `wireframe-preview.html`, `style.ts`, `types.ts`, `frontend/test/wireframe.test.ts`

**Interfaces:**
- `setLight(id: LightId, level: number)`, `setHighlight(parts: PartId[], tone: "normal" | "accent" | "warning")`, `setSensorBand(id: SensorId, band: "near" | "mid" | "far" | null)`, `setSteer(radians: number)`, `focus(subject: SubjectId)`, `project(anchor: AnchorId): { x: number; y: number; visible: boolean }`, `setQuality(tier: "high" | "medium" | "low")`.

- [ ] Tests first for the pure modules, including `render loop goes idle`, `state survives a style switch`, `rejects a contract mismatch`, detail level thresholds (300 / 600 / close-up).
- [ ] Implement; preview controls for every capability; keep the 10 s benchmark.
- [ ] **Stop: show the owner (checkpoint 2).**

### Task 8: Docs, verification → **owner checkpoint 3**

- [ ] `tools/car-model/README.md` rewritten for v2; `AGENTS.md` §2 / §8 updated (pipeline, contract, manifest, two styles).
- [ ] Run: Python tests, `check_glb.py`, frontend test + lint + typecheck; record the benchmark on the dev machine; fresh-reviewer pass on the whole change.
- [ ] Hand the Pi benchmark steps to the owner.
