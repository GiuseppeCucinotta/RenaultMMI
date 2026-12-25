"""Stage 02 — real glass: knife-cut every window opening, remove the generator's painted glass and
replace it with clean, smoothly curved panels.

blender -b --factory-startup --python scripts/s02_glass.py

Each panel is a constrained-Delaunay fill of the outline (grown 6 mm so it tucks under the frame),
lifted onto a quadratic surface fitted to the removed faces and sunk 4 mm behind them, then given
4 mm of thickness. Door/tailgate glass is parented to its panel so it moves with it.
Output: work/02_glass.blend
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bmesh  # noqa: E402
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402
from mathutils.geometry import delaunay_2d_cdt  # noqa: E402

import common as C  # noqa: E402
import geom2d as G  # noqa: E402
import outlines as O  # noqa: E402

RIGHT = lambda c: c[:, 0] < -0.45   # noqa: E731
LEFT = lambda c: c[:, 0] > 0.45     # noqa: E731

# name -> (outline, axis, side filter, owner object, tube extent along axis)
GLASS = {}
for side, filt, ext, suffix in (("r", RIGHT, (-1.3, -0.45), "r"), ("l", LEFT, (0.45, 1.3), "l")):
    GLASS[f"glass_front_door_{suffix}"] = (O.FRONT_DOOR_GLASS, "x", filt, f"door_f{suffix}", ext)
    GLASS[f"glass_front_quarter_{suffix}"] = (O.FRONT_QUARTER_GLASS, "x", filt, f"door_f{suffix}", ext)
    GLASS[f"glass_rear_door_{suffix}"] = (O.REAR_DOOR_GLASS, "x", filt, f"door_r{suffix}", ext)
    GLASS[f"glass_rear_fixed_{suffix}"] = (O.REAR_DOOR_FIXED_GLASS, "x", filt, f"door_r{suffix}", ext)
    GLASS[f"glass_rear_quarter_{suffix}"] = (O.REAR_QUARTER_GLASS, "x", filt, "body", ext)
GLASS["glass_rear"] = (O.REAR_GLASS, "y", lambda c: c[:, 1] > 1.45, "tailgate", (1.45, 2.4))
GLASS["glass_windshield"] = (O.WINDSHIELD, "y", lambda c: (c[:, 1] < -0.15) & (c[:, 2] > 1.05), "body", (-1.4, -0.15))

TUCK = 0.006     # glass grows under the frame
SINK = 0.004     # glass sits behind the outer surface
THICK = 0.004


def proj(c, axis):
    return c[:, [1, 2]] if axis == "x" else c[:, [0, 2]]


def depth_idx(axis):
    return 0 if axis == "x" else 1


def knife(obj, poly, axis, a0, a1):
    n = len(poly)
    vs = [((a, u, v) if axis == "x" else (u, a, v)) for a in (a0, a1) for u, v in poly]
    fs = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    me = bpy.data.meshes.new("knife")
    me.from_pydata(vs, [], fs)
    cut = bpy.data.objects.new("knife", me)
    bpy.context.scene.collection.objects.link(cut)
    marker = bpy.data.materials.get("cutter_marker") or bpy.data.materials.new("cutter_marker")
    while len(me.materials) < len(obj.data.materials):
        me.materials.append(obj.data.materials[0])
    me.materials.append(marker)
    mark = len(me.materials) - 1
    for p in me.polygons:
        p.material_index = mark
    C.activate(obj)
    cut.select_set(True)
    bpy.ops.object.join()
    bpy.ops.object.mode_set(mode="EDIT")
    bm = bmesh.from_edit_mesh(obj.data)
    for f in bm.faces:
        f.select = f.material_index == mark
    bmesh.update_edit_mesh(obj.data)
    bpy.ops.mesh.intersect(mode="SELECT_UNSELECT", separate_mode="CUT", solver="FLOAT")
    bm = bmesh.from_edit_mesh(obj.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index == mark], context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bmesh.update_edit_mesh(obj.data)
    bpy.ops.object.mode_set(mode="OBJECT")
    obj.data.materials.pop(index=mark)


def fit_quadratic(p2, d):
    """Least squares d = q(u, v), 2nd order, with two rounds of outlier trimming (wipers, handles)."""
    u, v = p2[:, 0], p2[:, 1]
    A = np.stack([np.ones_like(u), u, v, u * u, u * v, v * v], axis=1)
    keep = np.ones(len(d), dtype=bool)
    for _ in range(3):
        coef, *_ = np.linalg.lstsq(A[keep], d[keep], rcond=None)
        res = d - A @ coef
        keep = np.abs(res) < max(2.5 * np.std(res[keep]), 0.002)
    return coef


def evalq(coef, p2):
    u, v = p2[:, 0], p2[:, 1]
    return coef[0] + coef[1] * u + coef[2] * v + coef[3] * u * u + coef[4] * u * v + coef[5] * v * v


C.open_blend(C.WORK / "01_cut.blend")
glass_mat = bpy.data.materials.new("glass")

for name, (outline, axis, side, owner_name, (a0, a1)) in GLASS.items():
    owner = bpy.data.objects[owner_name]
    mw = owner.matrix_world.copy()
    dense = G.smooth_densify(outline, 0.008)
    # the owner may have its origin on a hinge: work in its local space
    off = np.array(mw.translation)
    if axis == "x":
        local_poly = dense - off[[1, 2]]
        la0, la1 = a0 - off[0], a1 - off[0]
    else:
        local_poly = dense - off[[0, 2]]
        la0, la1 = a0 - off[1], a1 - off[1]
    knife(owner, local_poly, axis, la0, la1)

    me = owner.data
    nf = len(me.polygons)
    cen = np.empty(nf * 3)
    me.polygons.foreach_get("center", cen)
    cen = cen.reshape(-1, 3) + off
    sel = side(cen) & G.inside(proj(cen, axis), dense)
    if sel.sum() < 20:
        print(f"S02 WARNING {name}: only {sel.sum()} faces selected")
        continue
    # vertices of the removed faces drive the glass surface fit
    loops = np.empty(nf, dtype=np.int64)
    me.polygons.foreach_get("loop_start", loops)
    vidx = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get("vertex_index", vidx)
    co = C.verts(owner) + off
    sel_v = np.unique(np.concatenate([vidx[loops[i]:loops[i] + 3] for i in np.where(sel)[0]]))
    pts = co[sel_v]
    coef = fit_quadratic(proj(pts, axis), pts[:, depth_idx(axis)])

    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.where(sel)[0]], context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.to_mesh(me)
    bm.free()

    # glass panel: CDT fill of the grown outline plus an interior grid, lifted onto the fit
    grown = G.offset(dense, TUCK)
    lo, hi = grown.min(axis=0), grown.max(axis=0)
    gu, gv = np.meshgrid(np.arange(lo[0], hi[0], 0.03), np.arange(lo[1], hi[1], 0.03))
    grid = np.stack([gu.ravel(), gv.ravel()], axis=1)
    grid = grid[G.inside(grid, G.offset(grown, -0.012))]
    pts2 = np.concatenate([grown, grid])
    nb = len(grown)
    edges = [(i, (i + 1) % nb) for i in range(nb)]
    vco, _, fco, *_ = delaunay_2d_cdt([Vector(p) for p in pts2], edges, [], 2, 1e-6)
    p2 = np.array([[v.x, v.y] for v in vco])
    dep = evalq(coef, p2)
    outward = np.sign(np.mean(pts[:, depth_idx(axis)]))  # +1 if the surface faces +axis
    dep = dep - outward * SINK
    if axis == "x":
        v3 = np.stack([dep, p2[:, 0], p2[:, 1]], axis=1)
    else:
        v3 = np.stack([p2[:, 0], dep, p2[:, 1]], axis=1)
    gme = bpy.data.meshes.new(name)
    gme.from_pydata((v3 - off).tolist(), [], [tuple(f) for f in fco])
    gme.materials.append(glass_mat)
    for p in gme.polygons:
        p.use_smooth = True
    g = bpy.data.objects.new(name, gme)
    bpy.context.scene.collection.objects.link(g)
    # normals must face outward
    gme.update()
    n_mean = np.mean([p.normal[depth_idx(axis)] for p in gme.polygons])
    if np.sign(n_mean) != outward:
        gme.flip_normals()
    sol = g.modifiers.new("thickness", "SOLIDIFY")
    sol.thickness = THICK
    sol.offset = -1.0
    g.parent = owner
    g.matrix_parent_inverse = mw.inverted() @ mw   # identity: verts are already local
    g.location = (0, 0, 0)
    print(f"S02 {name}: removed {int(sel.sum())} faces, glass {len(gme.vertices)} verts, owner {owner_name}")

C.save_blend(C.WORK / "02_glass.blend")
print("S02 saved")
