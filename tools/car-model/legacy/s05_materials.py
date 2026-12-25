"""Stage 05 — final materials on every object.

blender -b --factory-startup --python scripts/s05_materials.py

The outer faces of body/doors/tailgate are labelled from the generator's texture colour, restricted
by geometric zones (red only at the rear, plates and badges only where they are), then cleaned with
a neighbourhood majority vote so the generator's speckle does not survive.
Output: work/05_materials.blend
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy  # noqa: E402
from mathutils.kdtree import KDTree  # noqa: E402
import numpy as np  # noqa: E402

import common as C  # noqa: E402
import geom2d as G  # noqa: E402
import materials as MAT  # noqa: E402
import outlines as O  # noqa: E402

C.open_blend(C.WORK / "04_wheels.blend")
M = MAT.all_materials()
tex = next(n for n in bpy.data.materials["base_tex"].node_tree.nodes if n.type == "TEX_IMAGE").image
tw, th = tex.size
px = np.empty(tw * th * 4, dtype=np.float32)
tex.pixels.foreach_get(px)
px = px.reshape(th, tw, 4)[:, :, :3]

LABELS = ["paint", "black_trim", "chrome", "lens_red", "lens_amber", "plate"]
L = {k: i for i, k in enumerate(LABELS)}


def zones(c):
    x, y, z = c[:, 0], c[:, 1], c[:, 2]
    ax = np.abs(x)
    return {
        "plate_front": (y < -1.85) & (ax < 0.255) & (z > 0.475) & (z < 0.585),
        "plate_rear": (y > 1.80) & (ax < 0.245) & (z > 0.748) & (z < 0.840),
        "logo_front": (y < -1.85) & (ax < 0.075) & (z > 0.73) & (z < 0.87),
        "logo_rear": (y > 1.85) & (ax < 0.055) & (z > 0.95) & (z < 1.04),
        "strip_rear": (y > 1.85) & (ax < 0.56) & (z > 0.842) & (z < 0.866),
        "roof": (z > 1.50) & (ax < 0.56) & (y > -0.45) & (y < 1.70),
        "rear": y > 1.50,
        "front": y < -1.55,
    }


def label_faces(o):
    me = o.data
    nf = len(me.polygons)
    mi = np.empty(nf, dtype=np.int32)
    me.polygons.foreach_get("material_index", mi)
    outer = mi == 0
    ls = np.empty(nf, dtype=np.int64)
    me.polygons.foreach_get("loop_start", ls)
    lt = np.empty(nf, dtype=np.int64)
    me.polygons.foreach_get("loop_total", lt)
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    # mean UV of each face (all faces here are triangles or quads)
    fuv = np.zeros((nf, 2))
    for k in range(4):
        idx = np.minimum(ls + np.minimum(k, lt - 1), len(uv) - 1)
        fuv += uv[idx]
    fuv /= 4
    col = px[np.clip((fuv[:, 1] * th).astype(int), 0, th - 1), np.clip((fuv[:, 0] * tw).astype(int), 0, tw - 1)]
    cen = np.empty(nf * 3)
    me.polygons.foreach_get("center", cen)
    cen = (np.c_[cen.reshape(-1, 3), np.ones(nf)] @ np.array(o.matrix_world).T)[:, :3]
    r, g, b = col.T
    v = col.max(axis=1)
    s = (v - col.min(axis=1)) / np.maximum(v, 1e-6)
    Z = zones(cen)
    lab = np.full(nf, L["paint"])
    lab[v < 0.13] = L["black_trim"]
    lab[Z["rear"] & (r > 0.35) & (r > 1.6 * g) & (r > 1.6 * b)] = L["lens_red"]
    lab[Z["front"] & (r > 0.55) & (g > 0.25) & (g < 0.6 * r) & (b < 0.3 * r)] = L["lens_amber"]
    lab[Z["roof"]] = L["paint"]       # the generator painted a glass roof the owner's car may not have
    fixed = Z["roof"].copy()
    for zk, lk in (("plate_front", "plate"), ("plate_rear", "plate"), ("logo_front", "chrome"),
                   ("logo_rear", "chrome"), ("strip_rear", "chrome")):
        lab[Z[zk]] = L[lk]
        fixed |= Z[zk]

    # majority vote over edge neighbours (outer faces only), 3 rounds
    ev = np.empty(len(me.edges) * 2, dtype=np.int64)
    me.edges.foreach_get("vertices", ev)
    # face adjacency through shared vertices of loops: build vertex->faces then pairs
    lv = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get("vertex_index", lv)
    face_of_loop = np.repeat(np.arange(nf), lt)
    order = np.argsort(lv, kind="stable")
    lv_s, f_s = lv[order], face_of_loop[order]
    starts = np.r_[0, np.where(np.diff(lv_s))[0] + 1]
    pairs = []
    for a, bnd in zip(starts, np.r_[starts[1:], len(lv_s)]):
        fs = f_s[a:bnd]
        if 1 < len(fs) <= 8:
            pairs.append(np.stack(np.meshgrid(fs, fs), -1).reshape(-1, 2))
    pairs = np.concatenate(pairs)
    pairs = pairs[(pairs[:, 0] != pairs[:, 1]) & outer[pairs[:, 0]] & outer[pairs[:, 1]]]
    for _ in range(6):
        votes = np.zeros((nf, len(LABELS)))
        np.add.at(votes, (pairs[:, 0], lab[pairs[:, 1]]), 1)
        votes[np.arange(nf), lab] += 1.5
        new = votes.argmax(axis=1)
        lab = np.where(fixed | ~outer, lab, new)
    return outer, lab


def seam_tree():
    """Points along every panel cut (doors both flanks, tailgate), for the 8 mm dark seam band."""
    pts = []
    for outline in (O.FRONT_DOOR, O.REAR_DOOR):
        d = G.smooth_densify(outline, 0.004)
        for s in (-1, 1):
            pts += [(s * 0.8, y, z) for y, z in d]          # x only selects the flank below
    td = G.smooth_densify(O.TAILGATE, 0.004)
    pts_t = [(x, 1.9, z) for x, z in td]
    side_tree = KDTree(len(pts))
    for i, p in enumerate(pts):
        side_tree.insert((0.0, p[1], p[2]), i)
    side_tree.balance()
    rear_tree = KDTree(len(pts_t))
    for i, p in enumerate(pts_t):
        rear_tree.insert((p[0], 0.0, p[2]), i)
    rear_tree.balance()
    return side_tree, rear_tree


SEAM_SIDE, SEAM_REAR = seam_tree()
SEAM = 0.008


WINDOW_SIDE = [O.FRONT_DOOR_GLASS, O.FRONT_QUARTER_GLASS, O.REAR_DOOR_GLASS, O.REAR_DOOR_FIXED_GLASS,
               O.REAR_QUARTER_GLASS]
WINDOW_ENDS = [(O.REAR_GLASS, lambda y: y > 1.45), (O.WINDSHIELD, lambda y: y < -0.15)]


def apply(o, inner_mat, rim_mat):
    outer, lab = label_faces(o)
    me = o.data
    mi = np.empty(len(me.polygons), dtype=np.int32)
    me.polygons.foreach_get("material_index", mi)
    me.materials.clear()
    slots = [M["paint"], inner_mat, rim_mat] + [M[k] for k in LABELS[1:]]
    for m in slots:
        me.materials.append(m)
    new = mi.copy()
    sel = outer & (lab > 0)
    new[sel] = 2 + lab[sel]            # LABELS[1:] start at slot 3
    # rims around window openings are the black window surrounds, not body-colour jambs
    rim = mi == 2
    if rim.any():
        cen = np.empty(len(me.polygons) * 3)
        me.polygons.foreach_get("center", cen)
        cen = (np.c_[cen.reshape(-1, 3), np.ones(len(mi))] @ np.array(o.matrix_world).T)[:, :3]
        win = np.zeros(len(mi), dtype=bool)
        for outline in WINDOW_SIDE:
            poly = G.offset(G.smooth_densify(outline, 0.01), 0.03)
            win |= (np.abs(cen[:, 0]) > 0.45) & G.inside(cen[:, [1, 2]], poly)
        for outline, sel_y in WINDOW_ENDS:
            poly = G.offset(G.smooth_densify(outline, 0.01), 0.03)
            win |= sel_y(cen[:, 1]) & G.inside(cen[:, [0, 2]], poly)
        new[rim & win] = 2 + L["black_trim"]
    # dark seam band along the panel cuts hides the generator's old groove walls
    cen = np.empty(len(me.polygons) * 3)
    me.polygons.foreach_get("center", cen)
    cen = (np.c_[cen.reshape(-1, 3), np.ones(len(mi))] @ np.array(o.matrix_world).T)[:, :3]
    paint_outer = outer & (new == 0)
    for i in np.where(paint_outer)[0]:
        c = cen[i]
        if abs(c[0]) > 0.45 and SEAM_SIDE.find((0.0, c[1], c[2]))[2] < SEAM:
            new[i] = 2
        elif c[1] > 1.45 and SEAM_REAR.find((c[0], 0.0, c[2]))[2] < SEAM:
            new[i] = 2
    me.polygons.foreach_set("material_index", new)
    me.update()
    counts = {k: int((outer & (lab == i)).sum()) for i, k in enumerate(LABELS)}
    print(f"S05 {o.name}: {counts}")


apply(bpy.data.objects["body"], M["interior_lining"], M["jamb_paint"])
for n in ("door_fl", "door_fr", "door_rl", "door_rr", "tailgate"):
    apply(bpy.data.objects[n], M["door_trim"], M["jamb_paint"])

for o in bpy.context.scene.objects:
    if o.type != "MESH":
        continue
    n = o.name
    if n.startswith("glass"):
        o.data.materials.clear()
        o.data.materials.append(M["glass"])
    elif n.startswith("b_pillar"):
        o.data.materials.clear()
        o.data.materials.append(M["jamb_paint"])
    elif n.startswith("sill"):
        o.data.materials.clear()
        o.data.materials.append(M["scuff_plastic"])
    for p in o.data.polygons:
        p.use_smooth = True

# drop the generator texture material from the file (it is still in 00_base.blend)
if "base_tex" in bpy.data.materials and bpy.data.materials["base_tex"].users == 0:
    bpy.data.materials.remove(bpy.data.materials["base_tex"])

C.save_blend(C.WORK / "05_materials.blend")
print("S05 saved")
