"""Re-import the exported glTF into an empty scene, list what the app will see, render it.

blender -b --factory-startup --python scripts/check_glb.py -- [open 0..1]
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import common as C  # noqa: E402

frac = float(C.args()[0]) if C.args() else 0.0
C.reset()
bpy.ops.import_scene.gltf(filepath=str(C.WORK / "export" / "grand_modus.glb"))
openings = [o for o in bpy.context.scene.objects if "open_angle" in o.keys()]
print("CHECK animations:", sorted(a.name for a in bpy.data.actions))
for o in openings:
    print(f"CHECK {o.name}: hinge_axis {tuple(round(v, 3) for v in o['hinge_axis'])} open_angle {o['open_angle']:.3f}"
          f" children {[c.name for c in o.children][:4]}")
print("CHECK lights:", sorted(o.name for o in bpy.context.scene.objects if o.name.startswith("light_")))
print("CHECK triangles:", sum(len(p.vertices) - 2 for o in bpy.context.scene.objects if o.type == "MESH" for p in o.data.polygons))
if frac:
    for o in openings:
        o.animation_data_clear()
        # glTF stores the Blender hinge axis; after Y-up conversion the importer restores Z-up nodes
        o.rotation_mode = "QUATERNION"
        o.rotation_quaternion = o.rotation_quaternion @ Matrix.Rotation(o["open_angle"] * frac, 4, Vector(o["hinge_axis"])).to_quaternion()
C.engine("EEVEE", 64, (1400, 800))
C.studio("studio.exr", 1.1, 0.12)
C.ground(color=(0.16, 0.16, 0.17))
for p in C.render_views(f"glb{'open' if frac else ''}", ("front34_l", "rear34") if not frac else ("front34",), distance=9.5):
    print("CHECK render", p)
