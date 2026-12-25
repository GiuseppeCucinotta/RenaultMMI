"""Build the shell and render it from a few sides (clay colours per material) — a quick look, not the product.

blender -b --factory-startup --python tools/preview.py -- <out.png> [view ...]
"""
import sys
import time
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "model"))
import assemble as A

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
out = Path(argv[0])
views = argv[1:] or ["front34", "side", "rear34", "top"]
t0 = time.time()
car = A.build()
print(f"PREVIEW built in {time.time() - t0:.1f}s: {car.summary()}")

COL = {"paint": (0.62, 0.64, 0.66), "glass": (0.06, 0.08, 0.10), "trim": (0.05, 0.05, 0.055), "dark": (0.02, 0.02, 0.02),
       "lens": (0.85, 0.80, 0.70), "tyre": (0.03, 0.03, 0.03), "rim": (0.5, 0.5, 0.52)}
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
for part, material, mesh in car.surfaces():
    me = bpy.data.meshes.new(f"{part}_{material}")
    me.from_pydata(mesh.verts.tolist(), [], mesh.tris.tolist())
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.normals_split_custom_set_from_vertices(mesh.normals.tolist())
    ob = bpy.data.objects.new(me.name, me)
    mat = bpy.data.materials.get(material) or bpy.data.materials.new(material)
    mat.diffuse_color = (*COL.get(material, (1, 0, 1)), 1)
    mat.roughness = 0.45
    me.materials.append(mat)
    sc.collection.objects.link(ob)

sc.render.engine = "BLENDER_WORKBENCH"
sh = sc.display.shading
sh.light, sh.color_type, sh.show_cavity, sh.show_shadows = "STUDIO", "MATERIAL", True, False
sh.cavity_type, sh.show_specular_highlight = "BOTH", True
sc.render.resolution_x, sc.render.resolution_y = 1100, 620
sc.render.film_transparent = False
sc.world = bpy.data.worlds.new("w")
sc.world.color = (0.12, 0.12, 0.13)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
sc.collection.objects.link(cam)
sc.camera = cam
cam.data.lens = float(__import__("os").environ.get("LENS", 70))
VIEW = {"arch": (120, 8), "front34": (40, 18), "side": (90, 4), "rear34": (140, 18), "top": (90, 89), "front": (0, 6), "rear": (180, 8),
        "front34low": (35, 6), "rear34high": (145, 35)}
target = Vector((0, 0.03, 0.72))
tiles = []
for v in views:
    az, el = np.radians(VIEW[v])
    d = Vector((np.sin(az) * np.cos(el), -np.cos(az) * np.cos(el), np.sin(el)))
    cam.location = target + d * 9.5
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    sc.render.filepath = str(out.with_name(f"{out.stem}_{v}.png"))
    bpy.ops.render.render(write_still=True)
    tiles.append(sc.render.filepath)
print("PREVIEW wrote", " ".join(tiles))
