"""Stage 01 — cut the four doors and the tailgate out of the shell, with real panel gaps.

blender -b --factory-startup --python scripts/s01_cut.py

Each opening is knife-cut twice along its outline (2 mm inside and 2 mm outside): the strip between
the two cuts is the 4 mm panel gap and is deleted, which leaves the panel as its own island.
Output: work/01_cut.blend with objects body, door_fl, door_fr, door_rl, door_rr, tailgate, each
with its origin on its hinge (custom props `hinge_axis`, `open_angle`).
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bmesh  # noqa: E402
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402

import common as C  # noqa: E402
import geom2d as G  # noqa: E402
import outlines as O  # noqa: E402

GAP = 0.004

# name -> (outline, projection axis, side filter on the face centre, cutter extent along the axis)
#   side doors: outline in (y, z), tube along x; left flank (+x) mirrors the traced right flank.
#   tailgate:   outline in (x, z), tube along y.
OPENINGS = {
    "door_fr": (O.FRONT_DOOR, "x", lambda c: c[:, 0] < -0.45, (-1.3, -0.45)),
    "door_rr": (O.REAR_DOOR, "x", lambda c: c[:, 0] < -0.45, (-1.3, -0.45)),
    "door_fl": (O.FRONT_DOOR, "x", lambda c: c[:, 0] > 0.45, (0.45, 1.3)),
    "door_rl": (O.REAR_DOOR, "x", lambda c: c[:, 0] > 0.45, (0.45, 1.3)),
    "tailgate": (O.TAILGATE, "y", lambda c: c[:, 1] > 1.45, (1.45, 2.4)),
}


def project(c: np.ndarray, axis: str) -> np.ndarray:
    return c[:, [1, 2]] if axis == "x" else c[:, [0, 2]]


def tube(poly: np.ndarray, axis: str, a0: float, a1: float):
    """Open tube (no caps) around a closed 2D outline, extruded along `axis` from a0 to a1."""
    n = len(poly)
    vs = []
    for a in (a0, a1):
        for u, v in poly:
            vs.append((a, u, v) if axis == "x" else (u, a, v))
    faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return vs, faces


C.open_blend(C.WORK / "00_base.blend")
body = bpy.data.objects["base"]
body.name = body.data.name = "body"
n_base_faces = len(body.data.polygons)

# ---------------------------------------------------------------- 1. knife-cut all outlines
curves = {}
cut_verts, cut_faces = [], []
for name, (outline, axis, _, (a0, a1)) in OPENINGS.items():
    dense = G.smooth_densify(outline, 0.008)
    inner, outer = G.offset(dense, -GAP / 2), G.offset(dense, GAP / 2)
    curves[name] = (inner, outer)
    for poly in (inner, outer):
        vs, fs = tube(poly, axis, a0, a1)
        base = len(cut_verts)
        cut_verts += vs
        cut_faces += [tuple(base + i for i in f) for f in fs]

cut_me = bpy.data.meshes.new("cutters")
cut_me.from_pydata(cut_verts, [], cut_faces)
cutters = bpy.data.objects.new("cutters", cut_me)
bpy.context.scene.collection.objects.link(cutters)
# a second material slot marks the cutter faces so they can be removed after the intersect
marker = bpy.data.materials.new("cutter_marker")
body.data.materials.append(marker)
cut_me.materials.append(body.data.materials[0])
cut_me.materials.append(marker)
for p in cut_me.polygons:
    p.material_index = 1

C.activate(body)
cutters.select_set(True)
bpy.ops.object.join()
bpy.ops.object.mode_set(mode="EDIT")
bm = bmesh.from_edit_mesh(body.data)
for f in bm.faces:
    f.select = f.material_index == 1
bmesh.update_edit_mesh(body.data)
print("S01 intersecting...", flush=True)
bpy.ops.mesh.intersect(mode="SELECT_UNSELECT", separate_mode="CUT", solver="FLOAT")
bm = bmesh.from_edit_mesh(body.data)
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index == 1], context="FACES")
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
bmesh.update_edit_mesh(body.data)
bpy.ops.object.mode_set(mode="OBJECT")
body.data.materials.pop(index=1)
print("S01 faces", n_base_faces, "->", len(body.data.polygons))

# ---------------------------------------------------------------- 2. classify faces
me = body.data
nf = len(me.polygons)
cen = np.empty(nf * 3)
me.polygons.foreach_get("center", cen)
cen = cen.reshape(-1, 3)
part = np.zeros(nf, dtype=np.int32)          # 0 = body
gap = np.zeros(nf, dtype=bool)
names = list(OPENINGS)
for k, name in enumerate(names, start=1):
    outline, axis, side, _ = OPENINGS[name]
    inner, outer = curves[name]
    s = side(cen)
    p2 = project(cen, axis)
    in_outer = s & G.inside(p2, outer)
    in_inner = s & G.inside(p2, inner)
    gap |= in_outer & ~in_inner
    part[in_inner] = k
    print(f"S01 {name}: {in_inner.sum()} faces, gap {int((in_outer & ~in_inner).sum())}")

part[gap] = -1
bm = bmesh.new()
bm.from_mesh(me)
bm.faces.ensure_lookup_table()
bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.where(part < 0)[0]], context="FACES")
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
bm.to_mesh(me)
bm.free()
part = part[part >= 0]

# ---------------------------------------------------------------- 3. separate parts
slots = [me.materials[0]]
for name in names:
    m = bpy.data.materials.new(f"part_{name}")
    me.materials.append(m)
me.polygons.foreach_set("material_index", part)
me.update()
C.activate(body)
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.separate(type="MATERIAL")
bpy.ops.object.mode_set(mode="OBJECT")

objs = {}
for o in list(bpy.context.scene.objects):
    if o.type != "MESH":
        continue
    # separate() may compact the slots, so identify each piece by its material's name
    used = {p.material_index for p in o.data.polygons}
    mat_name = o.data.materials[used.pop()].name if len(used) == 1 else ""
    key = mat_name[len("part_"):] if mat_name.startswith("part_") else "body"
    o.name = o.data.name = key
    for p in o.data.polygons:
        p.material_index = 0
    while len(o.data.materials) > 1:
        o.data.materials.pop(index=1)
    o.data.materials[0] = slots[0]
    objs[key] = o
for name in names:
    bpy.data.materials.remove(bpy.data.materials[f"part_{name}"])

# ---------------------------------------------------------------- 4. islands: drop cut debris
MIN_ISLAND = 60
for key, o in objs.items():
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.faces.ensure_lookup_table()
    seen, sizes = set(), []
    for f in bm.faces:
        if f.index in seen:
            continue
        stack, cnt = [f], 0
        while stack:
            g = stack.pop()
            if g.index in seen:
                continue
            seen.add(g.index)
            cnt += 1
            for e in g.edges:
                for h in e.link_faces:
                    if h.index not in seen:
                        stack.append(h)
        sizes.append((cnt, f))
    small = [f for cnt, f in sizes if cnt < MIN_ISLAND]
    if small:
        # re-walk each small island from its seed face and delete it
        doomed = set()
        for seed in small:
            stack = [seed]
            while stack:
                g = stack.pop()
                if g in doomed:
                    continue
                doomed.add(g)
                stack += [h for e in g.edges for h in e.link_faces if h not in doomed]
        bmesh.ops.delete(bm, geom=list(doomed), context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        bm.to_mesh(o.data)
    bm.free()
    kept = sorted((c for c, _ in sizes if c >= MIN_ISLAND), reverse=True)
    print(f"S01 islands {key}: kept {kept[:4]}, dropped {len(small)}")

# ---------------------------------------------------------------- 5. hinges


def set_origin(o, point):
    co = C.verts(o)
    co -= np.asarray(point)
    C.set_verts(o, co)
    o.location = Vector(point)


for key in ("door_fr", "door_fl", "door_rr", "door_rl"):
    o = objs[key]
    co = C.verts(o)
    left = key.endswith("l")
    front_edge = co[:, 1].min()
    band = co[(co[:, 1] < front_edge + 0.06) & (co[:, 2] > 0.5) & (co[:, 2] < 0.9)]
    skin_x = band[:, 0].max() if left else band[:, 0].min()
    hinge = (skin_x - (0.035 if left else -0.035), front_edge + 0.03, 0.75)
    set_origin(o, hinge)
    o["hinge_axis"] = (0.0, 0.0, 1.0)
    o["open_angle"] = math.radians(-68 if left else 68) if key.startswith("door_f") else math.radians(-70 if left else 70)

tg = objs["tailgate"]
co = C.verts(tg)
top = co[co[:, 2] > co[:, 2].max() - 0.03]
set_origin(tg, (0.0, top[:, 1].min() + 0.01, co[:, 2].max() - 0.01))
tg["hinge_axis"] = (1.0, 0.0, 0.0)
tg["open_angle"] = math.radians(85)   # +X rotation swings the lower edge up and back

C.save_blend(C.WORK / "01_cut.blend")
print("S01 saved")
