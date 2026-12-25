"""Stage 07 — export a real-time glTF for the Raspberry Pi 5 (and keep the master .blend).

blender -b --factory-startup --python scripts/s07_export.py

* all modifiers applied; inner shells split off and decimated hard, paint decimated gently,
  everything triangulated (~300k triangles)
* hierarchy: GrandModus (root) -> body, door_fl/fr/rl/rr and tailgate (origins on the hinges, their
  glass as children), wheel_* hubs, cabin, light_*
* each opening carries glTF extras `hinge_axis` (local axis) and `open_angle` (radians), and a
  named animation `<name>_open` (0 -> open over 1 s) so the UI can either play it or drive the node
* light materials (`light_head`, `light_tail`, `light_indicator`) have emission 0: raise
  `emissiveIntensity` at runtime from the CAN light signals
Output: work/export/grand_modus.glb and work/07_final.blend
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import common as C  # noqa: E402


C.open_blend(C.WORK / "06_interior.blend")
for name in ("ground", "cam", "ortho", "sun"):
    if name in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[name])

# ---------------------------------------------------------------- apply modifiers
dg = bpy.context.evaluated_depsgraph_get()
for o in [o for o in bpy.context.scene.objects if o.type == "MESH" and o.modifiers]:
    C.activate(o)
    for m in list(o.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)


def tris(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
total = sum(tris(o) for o in meshes)
print(f"S07 triangles before: {total}")

# ---------------------------------------------------------------- split inner shells, then decimate
# The inner faces (cabin lining, door trim) are seen dimly through glass: they can lose far more
# than the paint. Split them into <name>_inner children first.
INNER = {"interior_lining", "door_trim"}
for name in ("body", "door_fl", "door_fr", "door_rl", "door_rr", "tailgate"):
    o = bpy.data.objects[name]
    C.activate(o)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="DESELECT")
    bpy.ops.object.mode_set(mode="OBJECT")
    for p in o.data.polygons:
        p.select = o.data.materials[p.material_index].name in INNER
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.separate(type="SELECTED")
    bpy.ops.object.mode_set(mode="OBJECT")
    inner = next(x for x in bpy.context.selected_objects if x != o)
    inner.name = inner.data.name = f"{name}_inner"
    for k in ("hinge_axis", "open_angle"):      # it rides on its parent: never animate it twice
        if k in inner.keys():
            del inner[k]
    mw = inner.matrix_world.copy()
    inner.parent = o
    inner.matrix_world = mw

RATIO = {"body": 0.45, "body_inner": 0.07, "door": 0.6, "tailgate": 0.6, "inner": 0.15,
         "light": 0.6, "rim": 0.7}


def ratio_for(o):
    n = o.name
    if n == "body":
        return RATIO["body"]
    if n == "body_inner":
        return RATIO["body_inner"]
    if n.endswith("_inner"):
        return RATIO["inner"]
    for k in ("door", "tailgate", "light", "rim"):
        if n.startswith(k) or n.endswith(f"_{k}"):
            return RATIO[k]
    return 1.0


meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
for o in meshes:
    r = ratio_for(o)
    if r < 1.0 and tris(o) > 2000:
        d = o.modifiers.new("lod", "DECIMATE")
        d.ratio = r
        d.use_collapse_triangulate = True
        C.activate(o)
        bpy.ops.object.modifier_apply(modifier="lod")
        print(f"S07 decimate {o.name}: ratio {r:.2f} -> {tris(o)}")
for o in meshes:
    C.activate(o)
    t = o.modifiers.new("tri", "TRIANGULATE")
    bpy.ops.object.modifier_apply(modifier=t.name)
total = sum(tris(o) for o in meshes)
print(f"S07 triangles after: {total}")

# ---------------------------------------------------------------- hierarchy, extras, animations
root = bpy.data.objects.new("GrandModus", None)
bpy.context.scene.collection.objects.link(root)
for o in bpy.context.scene.objects:
    if o is not root and o.parent is None:
        mw = o.matrix_world.copy()
        o.parent = root
        o.matrix_world = mw

scene = bpy.context.scene
scene.render.fps = 30
for o in bpy.context.scene.objects:
    if "open_angle" not in o.keys():
        continue
    axis = Vector(o["hinge_axis"])
    o.rotation_mode = "XYZ"
    o.animation_data_create()
    act = bpy.data.actions.new(f"{o.name}_open")
    o.animation_data.action = act
    o.rotation_euler = (0, 0, 0)
    o.keyframe_insert("rotation_euler", frame=1)
    o.rotation_euler = tuple(axis * o["open_angle"])
    o.keyframe_insert("rotation_euler", frame=31)
    o.rotation_euler = (0, 0, 0)
    # push to its own NLA track so every opening exports as an independent animation
    track = o.animation_data.nla_tracks.new()
    track.name = act.name
    track.strips.new(act.name, 1, act)
    o.animation_data.action = None

out = C.WORK / "export" / "grand_modus.glb"
out.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(out),
    export_format="GLB",
    export_apply=True,
    export_extras=True,
    export_animations=True,
    export_animation_mode="NLA_TRACKS",
    export_yup=True,
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=6,
)
C.save_blend(C.WORK / "07_final.blend")
print(f"S07 exported {out} ({out.stat().st_size / 1e6:.1f} MB)")
