"""Stage 06 — simplified cabin and boot, and the lights as separate, switchable parts.

blender -b --factory-startup --python scripts/s06_interior.py

Cabin (seen through the glass and the open doors; LHD): carpet floor, firewall, dashboard with the
Modus' centre instrument binnacle, steering wheel, centre console, two front seats, rear bench,
boot floor. Soft shapes are bevelled boxes under a Subdivision modifier.

Lights: taillight and headlight faces are split out of the body into light_* objects whose lens
materials carry an emission input (strength 0) that the UI can drive from the CAN light signals.
Output: work/06_interior.blend
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bmesh  # noqa: E402
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Euler, Matrix, Vector  # noqa: E402

import common as C  # noqa: E402
import geom2d as G  # noqa: E402
import materials as MAT  # noqa: E402

C.open_blend(C.WORK / "05_materials.blend")
M = MAT.all_materials()
M["light_tail"] = MAT.define("light_tail", (0.55, 0.02, 0.02), rough=0.08, transmission=0.5,
                             emission=((1.0, 0.03, 0.02), 0.0))
M["light_head"] = MAT.define("light_head", (0.85, 0.85, 0.86), metallic=1.0, rough=0.1,
                             emission=((1.0, 0.97, 0.9), 0.0))
M["light_indicator"] = MAT.define("light_indicator", (0.9, 0.4, 0.02), rough=0.1, transmission=0.4,
                                  emission=((1.0, 0.45, 0.0), 0.0))

cabin = bpy.data.collections.new("cabin")
bpy.context.scene.collection.children.link(cabin)


def soft_box(name, size, loc, rot=(0, 0, 0), mat="seat_fabric", bevel=0.03, subdiv=2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=3, affect="EDGES", profile=0.5)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(M[mat])
    for p in me.polygons:
        p.use_smooth = True
    o = bpy.data.objects.new(name, me)
    cabin.objects.link(o)
    o.location = loc
    o.rotation_euler = Euler([math.radians(a) for a in rot])
    if subdiv:
        s = o.modifiers.new("soft", "SUBSURF")
        s.levels = s.render_levels = subdiv
    return o


def plane(name, pts, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata(pts, [], [tuple(range(len(pts)))])
    me.materials.append(M[mat])
    o = bpy.data.objects.new(name, me)
    cabin.objects.link(o)
    return o


# floor, firewall, boot floor
plane("cabin_floor", [(-0.74, -0.98, 0.36), (0.74, -0.98, 0.36), (0.74, 1.18, 0.36), (-0.74, 1.18, 0.36)], "carpet")
plane("firewall", [(-0.74, -0.98, 0.36), (-0.74, -0.98, 1.02), (0.74, -0.98, 1.02), (0.74, -0.98, 0.36)], "dash_plastic")
plane("boot_floor", [(-0.62, 1.18, 0.64), (0.62, 1.18, 0.64), (0.62, 1.95, 0.64), (-0.62, 1.95, 0.64)], "carpet")

# dashboard: a long soft block under the windscreen, plus the centre binnacle and the glovebox face
soft_box("dash_top", (1.46, 0.42, 0.20), (0, -0.82, 0.97), rot=(-12, 0, 0), mat="dash_plastic", bevel=0.05)
soft_box("dash_lower", (1.40, 0.22, 0.30), (0, -0.70, 0.74), rot=(8, 0, 0), mat="dash_plastic", bevel=0.05)
soft_box("binnacle", (0.34, 0.16, 0.07), (0, -0.86, 1.10), rot=(-20, 0, 0), mat="dash_plastic", bevel=0.03)
soft_box("console", (0.24, 0.62, 0.30), (0, -0.30, 0.52), mat="dash_plastic", bevel=0.04)
soft_box("gear_knob", (0.05, 0.05, 0.10), (0, -0.40, 0.72), mat="black_gloss", bevel=0.02)

# steering wheel (driver on the left, +X): rim torus + hub + column
sw = bpy.data.objects.new("steering_wheel", None)
cabin.objects.link(sw)
sw.location = (0.37, -0.50, 0.98)
sw.rotation_euler = (math.radians(62), 0, 0)
bm = bmesh.new()
bmesh.ops.create_circle(bm, cap_ends=False, radius=0.185, segments=48)
ring = bpy.data.meshes.new("sw_rim_path")
bm.to_mesh(ring)
bm.free()
rim = bpy.data.objects.new("sw_rim", ring)
cabin.objects.link(rim)
rim.parent = sw
sk = rim.modifiers.new("tube", "SKIN")
for v in ring.skin_vertices[0].data:
    v.radius = (0.016, 0.016)
rim.modifiers.new("smooth", "SUBSURF").levels = 1
ring.materials.append(M["dash_plastic"])
hub = soft_box("sw_hub", (0.14, 0.12, 0.06), (0, 0, 0), mat="dash_plastic", bevel=0.03)
hub.parent = sw
for a in (90, 210, 330):
    sp = soft_box(f"sw_spoke_{a}", (0.16, 0.035, 0.02), (0.08 * math.cos(math.radians(a)), 0.08 * math.sin(math.radians(a)), 0),
                  rot=(0, 0, a), mat="dash_plastic", bevel=0.008, subdiv=1)
    sp.parent = sw
col = soft_box("sw_column", (0.07, 0.07, 0.30), (0.37, -0.63, 0.90), rot=(62, 0, 0), mat="dash_plastic", bevel=0.02, subdiv=1)

# seats: cushion, backrest, headrest
for tag, x in (("seat_fl", 0.37), ("seat_fr", -0.37)):
    soft_box(f"{tag}_cushion", (0.50, 0.52, 0.14), (x, 0.0, 0.62), rot=(4, 0, 0))
    soft_box(f"{tag}_back", (0.50, 0.12, 0.62), (x, 0.30, 0.97), rot=(-14, 0, 0))
    soft_box(f"{tag}_headrest", (0.26, 0.09, 0.17), (x, 0.39, 1.38), rot=(-10, 0, 0), bevel=0.04)
    soft_box(f"{tag}_base", (0.40, 0.44, 0.20), (x, 0.0, 0.46), mat="dash_plastic", bevel=0.02, subdiv=1)
soft_box("rear_bench_cushion", (1.28, 0.48, 0.14), (0, 0.82, 0.66), rot=(4, 0, 0))
soft_box("rear_bench_back", (1.28, 0.12, 0.58), (0, 1.10, 0.98), rot=(-10, 0, 0))
for x in (-0.40, 0.0, 0.40):
    soft_box(f"rear_headrest_{x:+.1f}", (0.24, 0.08, 0.14), (x, 1.15, 1.34), rot=(-8, 0, 0), bevel=0.035)
soft_box("rear_bench_base", (1.24, 0.42, 0.24), (0, 0.82, 0.48), mat="dash_plastic", bevel=0.02, subdiv=1)
for o in cabin.objects:
    if o.type == "MESH" and o.parent is None and o.name not in ("cabin_floor", "firewall", "boot_floor"):
        pass

# ---------------------------------------------------------------- lights split out of the body
body = bpy.data.objects["body"]

# taillights: D-shaped vertical lamps at the rear corners, wrapping onto the flanks
TAIL_REAR = [(0.598, 0.872), (0.785, 0.872), (0.795, 0.95), (0.775, 1.01), (0.72, 1.035), (0.65, 1.03), (0.605, 1.0)]
TAIL_SIDE = [(1.66, 0.79), (1.84, 0.79), (1.86, 0.90), (1.83, 1.01), (1.76, 1.03), (1.69, 0.98), (1.66, 0.90)]
# headlights: front corners
HEAD_FRONT = [(0.37, 0.745), (0.79, 0.805), (0.80, 0.875), (0.73, 0.900), (0.52, 0.875), (0.39, 0.830)]


def split_light(name, mask, mat_bright, mat_dark=None):
    me = body.data
    # select by index on the untouched mesh, then separate (indices must not be reordered first)
    C.activate(body)
    bpy.ops.object.mode_set(mode="EDIT")
    bm = bmesh.from_edit_mesh(me)
    bm.faces.ensure_lookup_table()
    for f in bm.faces:
        f.select = False
    for i in np.where(mask)[0]:
        bm.faces[i].select = True
    bmesh.update_edit_mesh(me)
    bpy.ops.mesh.separate(type="SELECTED")
    bpy.ops.object.mode_set(mode="OBJECT")
    new = next(o for o in bpy.context.selected_objects if o != body)
    new.name = new.data.name = name
    lme = new.data
    mi = np.empty(len(lme.polygons), dtype=np.int32)
    lme.polygons.foreach_get("material_index", mi)
    dark_slot = lme.materials.find("black_trim")
    lme.materials.clear()
    lme.materials.append(mat_bright)
    lme.materials.append(mat_dark or M["black_gloss"])
    lme.polygons.foreach_set("material_index", (mi == dark_slot).astype(np.int32) if mat_dark else np.zeros_like(mi))
    lme.update()
    return new


def outer_centres():
    me = body.data
    nf = len(me.polygons)
    cen = np.empty(nf * 3)
    me.polygons.foreach_get("center", cen)
    mi = np.empty(nf, dtype=np.int32)
    me.polygons.foreach_get("material_index", mi)
    return cen.reshape(-1, 3), mi


for side, s in (("l", 1), ("r", -1)):
    cen, mi = outer_centres()
    outer = mi != 1   # not the cabin lining
    tr = G.smooth_densify([(s * x, z) for x, z in TAIL_REAR], 0.006)
    ts = G.smooth_densify(TAIL_SIDE, 0.006)
    m = outer & (s * cen[:, 0] > 0.45) & (
        ((cen[:, 1] > 1.80) & G.inside(cen[:, [0, 2]], tr)) |
        ((s * cen[:, 0] > 0.62) & (cen[:, 1] > 1.6) & G.inside(cen[:, [1, 2]], ts)))
    if m.sum():
        split_light(f"light_tail_{side}", m, M["light_tail"])
        print(f"S06 light_tail_{side}: {int(m.sum())} faces")
    cen, mi = outer_centres()
    outer = mi != 1
    hf = G.smooth_densify([(s * x, z) for x, z in HEAD_FRONT], 0.006)
    m = outer & (cen[:, 1] < -1.62) & (s * cen[:, 0] > 0.30) & G.inside(cen[:, [0, 2]], hf)
    if m.sum():
        split_light(f"light_head_{side}", m, M["light_head"])   # chrome reflector under clear glass
        print(f"S06 light_head_{side}: {int(m.sum())} faces")

C.save_blend(C.WORK / "06_interior.blend")
print("S06 saved")
