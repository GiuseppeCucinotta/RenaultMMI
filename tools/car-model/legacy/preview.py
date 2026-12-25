"""Preview renders of any stage file, optionally with the openings swung open.

blender -b --factory-startup --python scripts/preview.py -- <stage.blend> <prefix> [open 0..1] [views] [clay|keep] [CYCLES|EEVEE]
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import common as C  # noqa: E402

a = C.args()
blend, prefix = Path(a[0]), a[1]
frac = float(a[2]) if len(a) > 2 else 0.0
views = a[3].split(",") if len(a) > 3 else ["front34", "rear34_l", "side_r"]
shading = a[4] if len(a) > 4 else "clay"
eng = a[5] if len(a) > 5 else "EEVEE"

C.open_blend(blend if blend.is_absolute() else C.WORK / blend)
PART_COLORS = {
    "door_fl": (0.75, 0.35, 0.3), "door_fr": (0.75, 0.35, 0.3),
    "door_rl": (0.35, 0.6, 0.35), "door_rr": (0.35, 0.6, 0.35),
    "tailgate": (0.35, 0.45, 0.8),
}
for o in bpy.context.scene.objects:
    if o.type != "MESH":
        continue
    if shading == "clay":
        key = o.name.split(".")[0]
        o.data.materials.clear()
        if key.startswith("glass"):
            o.data.materials.append(C.clay("clay_glass", (0.02, 0.03, 0.05), 0.05))
        else:
            col = PART_COLORS.get(key, (0.62, 0.62, 0.64))
            o.data.materials.append(C.clay(f"clay_{o.name}", col, 0.45))
    for p in o.data.polygons:
        p.use_smooth = True
    if frac and "open_angle" in o.keys():
        axis = Vector(o["hinge_axis"])
        o.matrix_world = Matrix.Translation(o.location) @ Matrix.Rotation(o["open_angle"] * frac, 4, axis)

C.engine(eng, 64 if eng == "CYCLES" else 32, (1400, 800))
C.studio("studio.exr", 1.0, 0.12)
if "ground" not in bpy.data.objects:
    C.ground(color=(0.18, 0.18, 0.19))
for p in C.render_views(prefix, views, distance=9.5, lens=70):
    print("PREVIEW", p)
