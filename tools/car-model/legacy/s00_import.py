"""Stage 00 — import the AI-generated base mesh and bring it to the real car's dimensions.

blender -b --factory-startup --python scripts/s00_import.py

Output: work/00_base.blend with one object "base" (Z up, front -Y, metres, ground z=0)
and the original diffuse texture attached as material "base_tex" (used later to segment parts).
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy  # noqa: E402
import numpy as np  # noqa: E402

import common as C  # noqa: E402

C.reset()
bpy.ops.wm.obj_import(filepath=str(C.BASE_OBJ))
obj = next(o for o in bpy.context.scene.objects if o.type == "MESH")
obj.name = obj.data.name = "base"
C.activate(obj)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

co = C.verts(obj)

# 1. Uniform scale: overall length -> spec.
s = C.SPEC["length"] / np.ptp(co[:, 1])
co *= s

# 2. Height without the antenna (a thin spike on the roof): 99.95th percentile of z.
co[:, 2] -= co[:, 2].min()
roof = np.percentile(co[:, 2], 99.95)
sz = C.SPEC["height"] / roof

# 3. Body width without mirrors: the mirrors sit above 55 % of the height, so measure below it.
xs = co[co[:, 2] < 0.55 * roof, 0]
sx = C.SPEC["width"] / np.ptp(xs)
cx = (xs.max() + xs.min()) / 2

co[:, 0] = (co[:, 0] - cx) * sx
co[:, 2] *= sz
co[:, 1] -= (co[:, 1].max() + co[:, 1].min()) / 2
C.set_verts(obj, co)

print(f"S00 uniform {s:.4f}  z {sz:.4f}  x {sx:.4f}")
print(f"S00 size {np.ptp(co, axis=0).round(3)}  roof {np.percentile(co[:, 2], 99.95):.3f}"
      f"  width(all, with mirrors) {np.ptp(co[:, 0]):.3f}")

# Keep the generator's texture: its colours tell glass / paint / lights / rubber apart.
mat = bpy.data.materials.new("base_tex")
mat.use_nodes = True
nt = mat.node_tree
tex = nt.nodes.new("ShaderNodeTexImage")
tex.image = bpy.data.images.load(str(C.BASE_OBJ.parent / "texture_diffuse.png"))
tex.image.pack()
nt.links.new(tex.outputs[0], nt.nodes["Principled BSDF"].inputs["Base Color"])
obj.data.materials.clear()
obj.data.materials.append(mat)

C.save_blend(C.WORK / "00_base.blend")
print("S00 saved", C.WORK / "00_base.blend")
