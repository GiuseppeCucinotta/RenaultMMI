"""Stage 03 — give the shell and the opening panels real thickness, and build what the doors hide.

blender -b --factory-startup --python scripts/s03_shells.py

* body: 3 cm inwards -> inner face = cabin lining, rim = door jambs / window frames
* doors: 5 cm, tailgate: 6 cm -> inner face = door trim, rim = painted edge returns
  (scripts/shell.py: smoothed-normal offset; slot 0 outer, 1 inner, 2 rim)
* B-pillars (hidden behind the door frames on the original, so missing) and sill scuff plates
Output: work/03_shells.blend
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bmesh  # noqa: E402
import bpy  # noqa: E402
import numpy as np  # noqa: E402

import common as C  # noqa: E402
import shell  # noqa: E402

C.open_blend(C.WORK / "02_glass.blend")

outer = bpy.data.materials["base_tex"]
lining = bpy.data.materials.new("interior_lining")
door_trim = bpy.data.materials.new("door_trim")
jamb = bpy.data.materials.new("jamb_paint")
scuff = bpy.data.materials.new("scuff_plastic")


def clean(o):
    """Knife cuts leave slivers and zero-area faces; they wreck Solidify's offsets."""
    bm = bmesh.new()
    bm.from_mesh(o.data)
    n0 = len(bm.faces)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-5)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=2e-5)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.calc_area() < 1e-10], context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.to_mesh(o.data)
    print(f"S03 clean {o.name}: {n0} -> {len(bm.faces)} faces")
    bm.free()


def solidify(o, thickness, inner_mat, normal_iters=40):
    clean(o)
    me = o.data
    me.materials.clear()
    for m in (outer, inner_mat, jamb):
        me.materials.append(m)
    info = shell.build(me, thickness, normal_iters=normal_iters)
    print(f"S03 shell {o.name}: {info}")


solidify(bpy.data.objects["body"], 0.03, lining, normal_iters=25)
for name in ("door_fl", "door_fr", "door_rl", "door_rr"):
    solidify(bpy.data.objects[name], 0.05, door_trim)
solidify(bpy.data.objects["tailgate"], 0.06, door_trim)


# ---------------------------------------------------------------- B-pillars
def skin_x_at_seam(z_levels, left):
    """Outer skin |x| along the door seam, from both doors' world-space vertices."""
    pts = []
    for name in (("door_fl", "door_rl") if left else ("door_fr", "door_rr")):
        o = bpy.data.objects[name]
        co = C.verts(o) + np.array(o.location)
        pts.append(co[np.abs(co[:, 1] - 0.196) < 0.03])
    pts = np.concatenate(pts)
    out = []
    for z in z_levels:
        band = pts[np.abs(pts[:, 2] - z) < 0.03]
        out.append(np.abs(band[:, 0]).max() if len(band) else np.nan)
    out = np.array(out)
    good = ~np.isnan(out)
    return np.interp(z_levels, np.array(z_levels)[good], out[good])


def rounded_rect(w, d, r, n=3):
    """Profile in (y, depth) centred on 0, counter-clockwise, corner radius r."""
    pts = []
    for cx, cy, a0 in ((w / 2 - r, d / 2 - r, 0), (-w / 2 + r, d / 2 - r, 90),
                       (-w / 2 + r, -d / 2 + r, 180), (w / 2 - r, -d / 2 + r, 270)):
        for k in range(n + 1):
            a = np.radians(a0 + 90 * k / n)
            pts.append((cx + r * np.cos(a), cy + r * np.sin(a)))
    return pts


DOOR_DEPTH = 0.05
for left in (False, True):
    zs = np.linspace(0.32, 1.47, 12)
    sx = skin_x_at_seam(zs, left)
    prof = rounded_rect(0.085, 0.07, 0.012)
    sign = 1 if left else -1
    vs, fs = [], []
    for z, x_skin in zip(zs, sx):
        y_c = 0.196 + 0.021 * (z - 0.32) / (1.47 - 0.32)       # follows the leaning seam
        x_c = sign * (x_skin - DOOR_DEPTH - 0.006 - 0.035)      # just inboard of the closed doors
        for py, pd in prof:
            vs.append((x_c - sign * pd, y_c + py, z))
    n = len(prof)
    for i in range(len(zs) - 1):
        for j in range(n):
            a, b = i * n + j, i * n + (j + 1) % n
            fs.append((a, b, b + n, a + n) if left else (a, a + n, b + n, b))
    fs.append(tuple(range(n))[::-1] if left else tuple(range(n)))
    top = len(zs) - 1
    fs.append(tuple(top * n + j for j in range(n)) if left else tuple(top * n + j for j in range(n))[::-1])
    me = bpy.data.meshes.new(f"b_pillar_{'l' if left else 'r'}")
    me.from_pydata(vs, [], fs)
    me.materials.append(jamb)
    for p in me.polygons:
        p.use_smooth = True
    o = bpy.data.objects.new(me.name, me)
    bpy.context.scene.collection.objects.link(o)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    print(f"S03 {me.name}: skin |x| {sx.min():.3f}..{sx.max():.3f}")


# ---------------------------------------------------------------- sill scuff plates
def box(name, x0, x1, y0, y1, z0, z1, mat):
    me = bpy.data.meshes.new(name)
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    me.from_pydata(v, [], f)
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bevel = bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.006, segments=2, affect="EDGES")
    del bevel
    bm.to_mesh(me)
    bm.free()
    return o


body = bpy.data.objects["body"]
bco = C.verts(body)
for left in (False, True):
    s = 1 if left else -1
    sill = bco[(np.abs(bco[:, 2] - 0.31) < 0.02) & (bco[:, 1] > -0.7) & (bco[:, 1] < 0.6) & (s * bco[:, 0] > 0.6)]
    x_skin = np.abs(sill[:, 0]).max()
    xa, xb = s * (x_skin - 0.035), s * (x_skin - 0.20)
    for tag, (y0, y1) in (("front", (-0.72, 0.18)), ("rear", (0.21, 0.66))):
        box(f"sill_{tag}_{'l' if left else 'r'}", min(xa, xb), max(xa, xb), y0, y1, 0.27, 0.315, scuff)

C.save_blend(C.WORK / "03_shells.blend")
print("S03 saved")
