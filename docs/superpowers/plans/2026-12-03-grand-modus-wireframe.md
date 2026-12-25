# Grand Modus Real-Time Wireframe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A clean, recognisable "hybrid" wireframe of the owner's Grand Modus as a glTF asset, plus a dev-only web page that renders it in real time with opening doors, camera presets, style sliders, fallbacks and an FPS benchmark.

**Architecture:** A new Blender stage (`s08_wire.py`) turns the cleaned model (`work/06_interior.blend`) into line sets per part (edges, grid, cabin, opening) and black occluders, exported as `grand_modus_wire.glb`. In the frontend, pure logic (`src/lib/wireframe/`) is unit-tested; a three.js renderer module (`src/wireframe/`) draws fat lines, rim-lit depth occluders and a transparency-preserving bloom; `wireframe-preview.html` wires the controls.

**Tech Stack:** Blender 5.2 Python + numpy; three.js 0.187 (`three`, `@types/three`), Vite 7, TypeScript strict, `node:test` via tsx.

**Spec:** `docs/superpowers/specs/2026-12-03-grand-modus-wireframe-design.md`

## Global Constraints

- Style: hybrid (edges + faint grid + dim cabin/opening lines), **softer than the spike** (spike edge emission 7.0 / rim 0.9 are the ceiling, not the target). Amber scale from `DESIGN.md` (HSL 38°): edges amber-400 `hsl(38 96% 56%)`, grid/cabin/opening amber-500/600 at low opacity.
- No glass roof anywhere (no sunroof lines, no kink in the grid).
- Budget: ≤ 150 000 line segments total; occluders ≤ 100 000 triangles.
- glTF frame: Y up, car front +Z, car left (driver) +X. All extras are written in this frame.
- Opening ids, exactly: `door_fl`, `door_fr`, `door_rl`, `door_rr`, `tailgate`.
- `pnpm` only; the only new dependencies are `three` and `@types/three` (no install scripts → no `allowBuilds` change).
- Input: pointer events only; **no `wheel` / `auxclick` handlers**, so no three `OrbitControls`.
- The preview page is dev-only: not added to the production build inputs.
- Frontend done = `pnpm --filter modus-infotainment test` + `pnpm lint` + `pnpm --filter modus-infotainment typecheck`.
- No commits unless the owner asks; we are on `feat/phone-app`, so propose a separate branch when they do.

## Review Focus

- A grid plane grazing a surface tangentially (roof, hood) produces thousands of micro-segments → `drop_fragments` + `chain` must absorb it (Task 1 test `test_tangent_plane_noise_is_dropped`).
- Rapid re-toggling of a door mid-animation must reverse smoothly from the current angle, not jump (Task 2 test `reverses mid-animation without a jump`).
- Camera orbit past the poles flips the view → pitch is clamped (Task 2 test `orbit clamps pitch`).
- Window resize / panel framing must not stretch the lines (LineMaterial resolution updated on resize — Task 3 manual check).
- A missing or 404 `.glb` must show a readable error on the page, not a blank canvas (Task 4 manual check).

---

### Task 1: Blender stage `s08_wire.py` → `grand_modus_wire.glb`

**Files:**
- Create: `tools/car-model/scripts/wire_lines.py` (pure numpy line cleanup, no `bpy`)
- Create: `tools/car-model/scripts/s08_wire.py`
- Create: `tools/car-model/scripts/check_wire_glb.py` (pure Python, parses the GLB JSON chunk)
- Create: `tools/car-model/tests/test_wire_lines.py` (`python3 -m unittest`)
- Create: `frontend/public/models/grand_modus_wire.glb` (copied output)
- Modify: `tools/car-model/README.md` (stage table + glTF contract)

**Interfaces:**
- Consumes: `work/06_interior.blend`; line extraction approach from `work/spike_wire.py` (`feature_segments`, `plane_segments`).
- Produces (the glb contract Tasks 3–4 rely on):
  - nodes `GrandModus` → `body`, `door_fl`, `door_fr`, `door_rl`, `door_rr`, `tailgate`, `wheel_fl|fr|rl|rr`, `cabin`;
  - every part has children `<part>__edges`, `<part>__grid_a`, `<part>__grid_b`, `<part>__opening`, `<part>__occluder` (cabin: `cabin__lines`, `cabin__occluder`; body also `body__occluder_roof`), only those that are non-empty;
  - LINES primitives (loose edges) for line nodes, triangles with normals for occluders; extras `wire_role ∈ {"edges","grid","opening","cabin","occluder"}`, grid nodes also `grid_set ∈ {"a","b"}`;
  - openings carry extras `hinge_axis: [x,y,z]` (glTF frame: doors `[0,1,0]`, tailgate `[1,0,0]`) and `open_angle` (radians, sign so positive progress opens outward), node origin on the hinge.

- [ ] **Step 1: Write the failing tests** in `tests/test_wire_lines.py`:
  - `test_drop_fragments`: segments shorter than 0.02 m after chaining are removed; a 3-segment 6 cm chain survives.
  - `test_merge_duplicates`: two parallel strokes 1.5 mm apart over 20 cm collapse to one; strokes 8 mm apart both stay.
  - `test_chain_and_simplify`: 100 collinear 1 cm segments → 1 segment; a quarter circle r=0.3 m of 200 segments → ≤ 20 segments, max deviation ≤ 0.003 m.
  - `test_tangent_plane_noise_is_dropped`: 500 random 1–4 mm segments scattered on a plane, plus one 30 cm line → only the line remains.
- [ ] **Step 2: Run** `cd tools/car-model && python3 -m unittest tests/test_wire_lines.py -v` → FAIL (module missing).
- [ ] **Step 3: Implement in `wire_lines.py`:** `merge_duplicates(segs: np.ndarray, tol: float = 0.002) -> np.ndarray`, `chain(segs: np.ndarray, weld: float = 1e-4) -> list[np.ndarray]` (polylines), `simplify(polyline: np.ndarray, tol: float = 0.003) -> np.ndarray` (RDP), `drop_fragments(polylines, min_len: float = 0.02) -> list`, `clean(segs, *, dup_tol=0.002, min_len=0.02, simplify_tol=0.003) -> np.ndarray` (segments `(N,2,3)` back). Duplicate merge: quantise midpoints + directions on a 2 mm grid (KD-tree-free hashing), keep the longest of each bucket.
- [ ] **Step 4: Run the tests** → PASS.
- [ ] **Step 5: Implement `s08_wire.py`:** open `06_interior.blend`; flatten the roof (Laplacian-smooth outer-skin verts with z > 1.50, |x| < 0.56, −0.45 < y < 1.70, 30 iterations, boundary pinned); extract per part — edges (outer/outer > 32°, outer/non-outer borders; wheels > 38°), grid (sections y step 0.08, z step 0.065, x step 0.13 on outer-skin faces; alternate planes into sets a/b), opening (borders and > 32° creases on jamb rims `jamb_paint`, door inner `door_trim`, sills, boot floor, plus the door-trim grid at double spacing), cabin (sections of cabin objects at y step 0.10 and z step 0.08); run `wire_lines.clean` on every set; build occluders (decimate to fit 100k total, glass excluded, roof zone faces of the body split into `body__occluder_roof`); line objects = edge-only meshes; parent to the parts keeping world transforms; write extras; convert hinge axes Blender→glTF `(x, y, z) → (x, z, −y)`; export GLB with `export_loose_edges=True`, `export_extras=True`, `export_yup=True`, no Draco, no animations; print per-role segment counts and the total.
- [ ] **Step 6: Implement `check_wire_glb.py`:** read the GLB JSON chunk; assert every node name in the contract exists, every line node's primitives have `mode == 1`, extras present, total line segments ≤ 150 000 and occluder triangles ≤ 100 000; print a per-role table.
- [ ] **Step 7: Run** `blender -b --factory-startup --python scripts/s08_wire.py && python3 scripts/check_wire_glb.py` → table printed, `OK`. Render a sanity image with the spike's camera (reuse `work/spike_wire.py`'s look) and confirm visually: no sunroof outline, no double window-frame strokes, no hatching at the windscreen base.
- [ ] **Step 8:** copy to `frontend/public/models/grand_modus_wire.glb`; add the stage and the glb contract to `tools/car-model/README.md`. Checkpoint (no commit unless asked).

### Task 2: Pure wireframe logic `frontend/src/lib/wireframe/`

**Files:**
- Create: `frontend/src/lib/wireframe/types.ts`, `openings.ts`, `camera.ts`, `style.ts`, `benchmark.ts`
- Test: `frontend/test/wireframe.test.ts`

**Interfaces:**
- Produces:
  - `type Vec3 = [number, number, number]`; `type OpeningId = "door_fl" | "door_fr" | "door_rl" | "door_rr" | "tailgate"`; `const OPENING_IDS: readonly OpeningId[]`.
  - `easeInOutCubic(t: number): number`; `interface OpeningState { progress: number; target: 0 | 1 }`; `stepOpening(s: OpeningState, dtMs: number, durationMs = 900): OpeningState`; `openingAngle(openAngle: number, progress: number): number`.
  - `interface CameraPose { position: Vec3; target: Vec3 }`; `type PresetId = "front34" | "side" | "rear34" | "top"`; `PRESETS: Record<PresetId, CameraPose>`; `aboveOpening(center: Vec3, outward: Vec3): CameraPose` (target = center, position = center + outward·2.2 + up·2.6); `lerpPose(a: CameraPose, b: CameraPose, t: number): CameraPose` (target lerped; position = target + slerped direction × lerped radius, so the path arcs around the car); `orbitPose(p: CameraPose, dYaw: number, dPitch: number): CameraPose` (pitch clamped to [−10°, 85°]).
  - `type WireRole = "edges" | "grid" | "opening" | "cabin"`; `type BloomRes = "full" | "half" | "quarter" | "off"`; `type GridDensity = "full" | "half" | "off"`; `interface WireStyle { edgeOpacity; gridOpacity; openingOpacity; cabinOpacity; edgeWidthPx; gridWidthPx; rimStrength; bloomStrength; bloomRes: BloomRes; gridDensity: GridDensity }`; `DEFAULT_STYLE: WireStyle`; `roleStyle(role: WireRole, s: WireStyle): { color: string; opacity: number; widthPx: number }`; `gridSetVisible(set: "a" | "b", d: GridDensity): boolean`; `bloomScale(r: BloomRes): number` (1, 0.5, 0.25, 0).
  - `summarizeFrames(frameMs: number[]): { avgFps: number; low1Fps: number }` (low 1 % = FPS at the 99th percentile frame time).

- [ ] **Step 1: Write the failing tests** (`describe("wireframe …")`, `node:test` + `assert/strict`):
  - `easeInOutCubic` endpoints 0→0, 1→1, 0.5→0.5, monotonic on 11 samples.
  - `stepOpening` reaches progress 1 after 900 ms of 16 ms steps towards target 1; **`reverses mid-animation without a jump`**: at progress 0.4 switching target to 0, the next 16 ms step changes progress by < 0.02.
  - `openingAngle(1.2, 1) === 1.2`, `openingAngle(1.2, 0) === 0`.
  - `lerpPose(a, b, 0)` equals a, `(…, 1)` equals b; at t = 0.5 between front34 and rear34 the camera's distance to the target stays within 10 % of the endpoints' (no pass through the car).
  - **`orbit clamps pitch`**: 50 calls of `orbitPose(p, 0, +0.2)` keep elevation ≤ 85°.
  - `gridSetVisible("b", "half") === false`, `gridSetVisible("a", "half") === true`, both false for `"off"`.
  - `roleStyle("edges", DEFAULT_STYLE).opacity` > `roleStyle("grid", DEFAULT_STYLE).opacity`; `DEFAULT_STYLE.rimStrength < 0.9`.
  - `summarizeFrames([16.7×99, 50])` → avgFps ≈ 58.9 (±0.5), low1Fps ≈ 20 (±0.5).
- [ ] **Step 2: Run** `pnpm --filter modus-infotainment exec node --import tsx --test test/wireframe.test.ts` → FAIL.
- [ ] **Step 3: Implement** the five modules per the Interfaces block (preset poses: front34 `[3.6,1.6,4.4]`, side `[5.6,1.0,0]`, rear34 `[-3.6,1.7,-4.4]`, top `[0,7.5,0.01]`, all targeting `[0,0.65,0]`).
- [ ] **Step 4: Run the test** → PASS; then the full frontend test/lint/typecheck. Checkpoint.

### Task 3: Renderer module `frontend/src/wireframe/`

**Files:**
- Modify: `frontend/package.json` (+ `three@^0.187.0`, + dev `@types/three@^0.187.0`), `pnpm-lock.yaml`
- Create: `frontend/src/wireframe/WireframeCar.ts`, `materials.ts` (line + occluder + composite shaders), `bloom.ts`

**Interfaces:**
- Consumes: Task 1 glb contract; Task 2 modules.
- Produces: `class WireframeCar { constructor(canvas: HTMLCanvasElement); load(url: string): Promise<void>; setOpen(id: OpeningId, open: boolean): void; isOpen(id: OpeningId): boolean; setStyle(p: Partial<WireStyle>): void; flyTo(pose: CameraPose, ms?: number): void; flyToPreset(id: PresetId): void; flyAboveOpening(id: OpeningId): void; orbit(dxPx: number, dyPx: number): void; setAutoRotate(on: boolean): void; setRoofOccluder(on: boolean): void; resize(w: number, h: number): void; onFrame(cb: (dtMs: number) => void): () => void; benchmark(seconds?: number): Promise<{ avgFps: number; low1Fps: number }>; dispose(): void }`.

- [ ] **Step 1:** `pnpm --filter modus-infotainment add three@^0.187.0 && pnpm --filter modus-infotainment add -D @types/three@^0.187.0`; confirm no new ignored build script in the install output.
- [ ] **Step 2: Implement `WireframeCar`:** `WebGLRenderer({ canvas, antialias: true, alpha: true })`, pixel ratio ≤ 1.5; `GLTFLoader`; each LINES node → `LineSegments2` + `LineSegmentsGeometry.fromLineSegments` + `LineMaterial` (`worldUnits: false`, width/opacity/colour from `roleStyle`, `transparent: true`, `depthWrite: false`, resolution kept in sync on `resize`); occluders → `ShaderMaterial` writing depth with `polygonOffset` (factor 1, units 1), additive output = amber × `rimStrength` × facing term `pow(1 − |n·v|, 3)`, zero elsewhere (car stays see-through); `body__occluder_roof` toggled by `setRoofOccluder`; grid nodes shown per `gridSetVisible`; openings rotated about `hinge_axis` by `openingAngle(open_angle, ease(progress))` each frame from `stepOpening`; camera from `lerpPose`/`orbitPose`; auto-rotate = slow yaw 6°/s.
- [ ] **Step 3: Implement `bloom.ts`:** scene → RGBA render target; `UnrealBloomPass` on it at `bloomScale(bloomRes)` (skipped when 0); final full-screen pass outputs `rgb = scene.rgb + bloom.rgb`, `a = max(scene.a, luma(bloom))`, so the canvas stays transparent outside the glow.
- [ ] **Step 4: Implement `benchmark(10)`:** fixed orbit path (one full yaw turn at 30° elevation) while cycling the five openings every 2 s; collect frame times; return `summarizeFrames`.
- [ ] **Step 5: Run** typecheck + lint → clean. Checkpoint.

### Task 4: Preview page + docs

**Files:**
- Create: `frontend/wireframe-preview.html`, `frontend/src/wireframe/preview.ts`
- Modify: `AGENTS.md` (§2 repo map, §5.2 note that the preview is dev-only, §6/§7 if relevant, §8 "Change the car wireframe"), `tools/car-model/README.md` (how to preview)

**Interfaces:**
- Consumes: `WireframeCar` (Task 3), Task 2 types.

- [ ] **Step 1: Implement the page** (plain DOM + `preview.ts`, Chakra Petch, dark amber-950 page background so the transparent canvas is judged against the app's colours): canvas; buttons for the five openings (toggle + `flyAboveOpening`), preset buttons, auto-rotate, roof-occluder toggle; sliders for edge/grid/opening/cabin opacity, edge/grid width, rim and bloom strength; selects for bloom resolution and grid density; a "1920×480" button that fixes the canvas to the panel size; FPS readout (1 s moving average via `onFrame`); "Benchmark 10 s" button printing `avg / 1% low` with the current settings; pointer-drag orbit (`pointerdown/move/up`, `setPointerCapture`), no wheel handler; on load error show the message in the page.
- [ ] **Step 2: Run** `pnpm --filter modus-infotainment dev`, open `http://localhost:5173/wireframe-preview.html`; check: car appears in the hybrid style, every opening animates and reverses mid-way smoothly, presets fly without passing through the car, sliders and fallbacks change the image live, the 1920×480 mode keeps line widths, a renamed glb shows the error, FPS and benchmark report numbers.
- [ ] **Step 3: Update `AGENTS.md`** and the README; run `pnpm --filter modus-infotainment test`, `pnpm lint`, `pnpm --filter modus-infotainment typecheck` → all pass. Checkpoint; hand the page to the owner for the look review.
