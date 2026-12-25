"""Stage 04 — correct wheelbase and overhangs, replace the generated wheels with the owner's.

blender -b --factory-startup --python scripts/s04_wheels.py

1. A smooth fore-aft warp moves the axles to the manufacturer positions (front overhang 802 mm,
   rear 657 mm, wheelbase 2575 mm) while the overall length stays 4034 mm. Every object is warped
   in world space, hinges included, so doors, glass and arches stay consistent.
2. The generated wheels are deleted from the body; black arch liners close the wheel wells.
3. New wheels: 185/60 R15 tyres (revolved profile with tread grooves) on 6-spoke 15" alloys
   modelled after work/reference/5_wheel.png, centre caps with the diamond, discs and calipers.
Output: work/04_wheels.blend
"""

import math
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

S = C.SPEC
L2 = S["length"] / 2
OLD_F, OLD_R = -1.1880, 1.2947                       # contact patches measured on 00_base
NEW_F = -L2 + S["front_overhang"]                    # -1.215
NEW_R = L2 - S["rear_overhang"]                      # +1.360
KX = np.array([-L2, OLD_F, OLD_R, L2])
KY = np.array([-L2, NEW_F, NEW_R, L2])
BLEND = 0.22                                         # slope transitions smoothed over +-22 cm


def warp_y(y: np.ndarray) -> np.ndarray:
    """C1 version of the piecewise-linear map KX -> KY (integrated, smoothed slope)."""
    slopes = np.diff(KY) / np.diff(KX)
    grid = np.linspace(-L2 - 0.3, L2 + 0.3, 6001)
    seg = np.clip(np.searchsorted(KX, grid) - 1, 0, 2)
    s = slopes[seg]
    k = int(BLEND / (grid[1] - grid[0]))
    kern = np.ones(2 * k + 1) / (2 * k + 1)
    s_s = np.convolve(np.pad(s, k, mode="edge"), kern, mode="valid")
    f = np.concatenate([[0], np.cumsum((s_s[1:] + s_s[:-1]) / 2 * np.diff(grid))])
    f = f - np.interp(-L2, grid, f) - L2                 # pin the front end
    scale = (2 * L2) / (np.interp(L2, grid, f) + L2)     # pin the rear end too
    f = (f + L2) * scale - L2
    return np.interp(y, grid, f)


# Solve the knot targets so the *smoothed* map lands the axles exactly on the spec positions.
for _ in range(8):
    got = warp_y(np.array([OLD_F, OLD_R]))
    KY[1] += NEW_F - got[0]
    KY[2] += NEW_R - got[1]

C.open_blend(C.WORK / "03_shells.blend")

# ---------------------------------------------------------------- 1. warp everything
print("S04 axles", round(float(warp_y(np.array([OLD_F]))[0]), 4), round(float(warp_y(np.array([OLD_R]))[0]), 4),
      "ends", np.round(warp_y(np.array([-L2, L2])), 4))
# parents first: a child's local coordinates must be computed against its parent's new position
for o in sorted((o for o in bpy.context.scene.objects if o.type == "MESH"), key=lambda o: o.parent is not None):
    mw = o.matrix_world.copy()
    co = C.verts(o)
    w = np.c_[co, np.ones(len(co))] @ np.array(mw).T
    w[:, 1] = warp_y(w[:, 1])
    if o.parent is None:
        loc = np.array(o.location)
        loc[1] = warp_y(np.array([loc[1]]))[0]
        o.location = Vector(loc)
        bpy.context.view_layer.update()
    local = w @ np.array(o.matrix_world.inverted()).T
    C.set_verts(o, local[:, :3])

# ---------------------------------------------------------------- 2. delete old wheels
body = bpy.data.objects["body"]
me = body.data
nf = len(me.polygons)
cen = np.empty(nf * 3)
me.polygons.foreach_get("center", cen)
cen = cen.reshape(-1, 3)
kill = np.zeros(nf, dtype=bool)
for yc in (NEW_F, NEW_R):
    r = np.hypot(cen[:, 1] - yc, cen[:, 2] - 0.30)
    kill |= (np.abs(cen[:, 0]) > 0.50) & (r < 0.335)
bm = bmesh.new()
bm.from_mesh(me)
bm.faces.ensure_lookup_table()
bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.where(kill)[0]], context="FACES")
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
bm.to_mesh(me)
bm.free()
print("S04 removed old wheel faces:", int(kill.sum()))

# ---------------------------------------------------------------- materials (placeholders, final in s07)
M = {k: bpy.data.materials.get(k) or bpy.data.materials.new(k)
     for k in ("tyre_rubber", "rim_alloy", "cap_alloy", "logo_chrome", "brake_disc", "caliper", "arch_liner")}


def obj_from(name, verts, faces, mat, smooth=True, parent=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = smooth
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    if parent:
        o.parent = parent
    return o


def revolve(profile, segs=96):
    """Profile [(r, x)] (open polyline) revolved about the local X axis; returns verts, quads."""
    vs, fs = [], []
    n = len(profile)
    for k in range(segs):
        a = 2 * math.pi * k / segs
        for r, x in profile:
            vs.append((x, r * math.cos(a), r * math.sin(a)))
    for k in range(segs):
        k2 = (k + 1) % segs
        for i in range(n - 1):
            fs.append((k * n + i, k * n + i + 1, k2 * n + i + 1, k2 * n + i))
    return vs, fs


R_TYRE = S["tyre_diameter"] / 2          # 0.3015
R_RIM = S["rim_diameter"] / 2            # 0.1905
W_TYRE = S["tyre_width"]                 # 0.185


def tyre_profile():
    """Half-section (x >= 0 is the outer face) of a 185/60 R15, inner bead to outer bead."""
    half = W_TYRE / 2
    side = [(R_RIM + 0.004, -half + 0.012), (R_RIM + 0.025, -half - 0.002), (R_RIM + 0.060, -half - 0.006),
            (0.272, -half - 0.003), (0.288, -half + 0.008), (0.297, -half + 0.022)]
    tread = []
    xs = np.linspace(-half + 0.026, half - 0.026, 25)
    grooves = [-0.050, -0.017, 0.017, 0.050]
    for x in xs:
        r = R_TYRE
        if any(abs(x - g) < 0.0040 for g in grooves):
            r -= 0.007
        tread.append((r, x))
    other = [(r, -x) for r, x in reversed(side)]
    return side + tread + other


def rim_face_shape():
    """2D face of the 6-spoke alloy: outer circle, centre-cap hole, six rounded-triangle windows."""
    def circle(r, n):
        return np.array([(r * math.cos(2 * math.pi * i / n), r * math.sin(2 * math.pi * i / n)) for i in range(n)])

    win = []
    for k in range(6):
        a0 = math.radians(30 + 60 * k)
        tri = []
        for r, da in ((0.101, 0.0), (0.163, -17.0), (0.167, 0.0), (0.163, 17.0)):
            a = a0 + math.radians(da)
            tri.append((r * math.cos(a), r * math.sin(a)))
        win.append(G.smooth_densify(tri, 0.004, corner_deg=80))
    return circle(0.184, 160), circle(0.072, 64), win


def rim_object(name, parent):
    outer, cap, wins = rim_face_shape()
    loops = [outer, cap] + wins
    pts, edges = [], []
    for lp in loops:
        b = len(pts)
        pts += [tuple(p) for p in lp]
        edges += [(b + i, b + (i + 1) % len(lp)) for i in range(len(lp))]
    # interior points so the dish curvature is smooth
    gx, gy = np.meshgrid(np.linspace(-0.18, 0.18, 46), np.linspace(-0.18, 0.18, 46))
    g = np.stack([gx.ravel(), gy.ravel()], axis=1)
    keep = (np.hypot(g[:, 0], g[:, 1]) < 0.178) & (np.hypot(g[:, 0], g[:, 1]) > 0.078)
    for w in wins:
        keep &= ~G.inside(g, G.offset(w, 0.006))
    pts += [tuple(p) for p in g[keep]]
    vco, _, fco, *_ = delaunay_2d_cdt([Vector(p) for p in pts], edges, [], 0, 1e-7)
    p2 = np.array([[v.x, v.y] for v in vco])
    faces = []
    for f in fco:
        c = p2[list(f)].mean(axis=0)
        rc = math.hypot(*c)
        if rc > 0.184 or rc < 0.072 or any(G.inside(c[None], w)[0] for w in wins):
            continue
        faces.append(f)
    r = np.hypot(p2[:, 0], p2[:, 1])
    ang = np.arctan2(p2[:, 1], p2[:, 0])
    # dish: spokes fall from the rim lip towards the hub, with a ridge down each spoke's centre
    depth = -0.030 * np.clip((0.184 - r) / 0.11, 0, 1) ** 0.8
    spoke_phase = np.cos(6 * ang)                      # +1 on spoke centrelines (0, 60, ... deg)
    depth += 0.009 * np.clip(spoke_phase, 0, 1) ** 2 * np.clip((r - 0.080) / 0.07, 0, 1)
    v3 = np.stack([depth + 0.060, p2[:, 0], p2[:, 1]], axis=1)    # x is the axle direction
    o = obj_from(name, v3, faces, M["rim_alloy"], parent=parent)
    sol = o.modifiers.new("thick", "SOLIDIFY")
    sol.thickness = 0.014
    sol.offset = -1
    # barrel + lip
    prof = [(0.184, 0.060), (0.197, 0.064), (0.199, 0.058), (0.191, 0.050), (0.188, 0.000),
            (0.186, -0.060), (0.192, -0.068), (0.186, -0.072)]
    bv, bf = revolve(prof, 96)
    obj_from(name + "_barrel", bv, bf, M["rim_alloy"], parent=parent)
    # centre cap: domed disc, diamond logo
    cprof = [(0.0, 0.050), (0.030, 0.049), (0.055, 0.045), (0.070, 0.039), (0.074, 0.032)]
    cv, cf = revolve(cprof, 64)
    obj_from(name + "_cap", cv, cf, M["cap_alloy"], parent=parent)
    d = 0.016
    diamond = [(0.0, d * 1.25), (-d * 0.75, 0.0), (0.0, -d * 1.25), (d * 0.75, 0.0)]
    lv = [(0.051, y, z) for y, z in diamond] + [(0.054, y * 0.8, z * 0.8) for y, z in diamond]
    lf = [(0, 1, 2, 3), (4, 7, 6, 5)] + [(i, (i + 1) % 4, 4 + (i + 1) % 4, 4 + i) for i in range(4)]
    obj_from(name + "_logo", lv, lf, M["logo_chrome"], smooth=False, parent=parent)


def wheel(name, y, x_side, track):
    """Empty at the hub, its local +X pointing outwards; parts are its children."""
    hub = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(hub)
    hub.location = (x_side * track / 2, y, R_TYRE - 0.008)       # slightly loaded tyre
    hub.rotation_euler = (0, 0, 0 if x_side > 0 else math.pi)
    tv, tf = revolve(tyre_profile(), 80)
    obj_from(name + "_tyre", tv, tf, M["tyre_rubber"], parent=hub)
    rim_object(name + "_rim", hub)
    dv, df = revolve([(0.06, -0.035), (0.135, -0.035), (0.135, -0.013), (0.06, -0.013)], 64)
    obj_from(name + "_disc", dv, df, M["brake_disc"], parent=hub)
    # caliper: a block hugging the disc, trailing side
    cal = []
    for a in np.linspace(math.radians(120), math.radians(165), 6):
        for rr in (0.105, 0.150):
            for xx in (-0.045, -0.002):
                cal.append((xx, rr * math.cos(a), rr * math.sin(a)))
    cbm = bmesh.new()
    for p in cal:
        cbm.verts.new(p)
    bmesh.ops.convex_hull(cbm, input=cbm.verts)
    cme = bpy.data.meshes.new(name + "_caliper")
    cbm.to_mesh(cme)
    cbm.free()
    cme.materials.append(M["caliper"])
    co = bpy.data.objects.new(cme.name, cme)
    bpy.context.scene.collection.objects.link(co)
    co.parent = hub
    return hub


for tag, y, xs, tr in (("wheel_fl", NEW_F, 1, S["track_front"]), ("wheel_fr", NEW_F, -1, S["track_front"]),
                       ("wheel_rl", NEW_R, 1, S["track_rear"]), ("wheel_rr", NEW_R, -1, S["track_rear"])):
    wheel(tag, y, xs, tr)

# ---------------------------------------------------------------- arch liners (wheel tubs)
for y in (NEW_F, NEW_R):
    for xs in (1, -1):
        r_l, segs = 0.372, 48
        a0, a1 = math.radians(-6), math.radians(186)
        vs, fs = [], []
        for k in range(segs + 1):
            a = a0 + (a1 - a0) * k / segs
            for xx in (0.60, 0.845):
                vs.append((xs * xx, y + r_l * math.cos(a), 0.30 + r_l * math.sin(a)))
        for k in range(segs):
            fs.append((2 * k, 2 * k + 1, 2 * k + 3, 2 * k + 2))
        # inner wall closing the tub towards the cabin
        base = len(vs)
        vs.append((xs * 0.60, y, 0.30))
        for k in range(segs + 1):
            fs.append((base, 2 * k, 2 * min(k + 1, segs))) if k < segs else None
        fs = [f for f in fs if f]
        obj_from(f"arch_liner_{'f' if y < 0 else 'r'}{'l' if xs > 0 else 'r'}", vs, fs, M["arch_liner"])

C.save_blend(C.WORK / "04_wheels.blend")
print("S04 saved")
