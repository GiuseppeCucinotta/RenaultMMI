"""Stage 08 — the real-time wireframe asset.

blender -b --factory-startup --python scripts/s08_wire.py

From work/06_interior.blend (cleaned geometry) build, per part, line sets and a black occluder:
  edges    sharp creases of the outer skin + skin/jamb/window borders (panel gaps, glass outlines)
  grid_a/b plane sections of the outer skin (y, z, x), alternate planes split into two sets
  opening  what an open door shows: jamb rims, door inner panels, sills, B-pillars, arch liners
  cabin    sections of the seats, dashboard, steering wheel, boot floor
  occluder decimated solid copy (glass excluded); the roof's is `body__occluder_roof`
Every set goes through wire_lines.clean. Exported as work/export/grand_modus_wire.glb (glTF Y-up;
extras: wire_role, grid_set, hinge_axis in the glTF frame, open_angle). Contract: README.md.
"""

import math
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Matrix  # noqa: E402

import common as C  # noqa: E402
import shell  # noqa: E402
import wire_lines as W  # noqa: E402

OUT = C.WORK / "export" / "grand_modus_wire.glb"
FRONTEND = C.ROOT.parent.parent / "frontend" / "public" / "models" / "grand_modus_wire.glb"
OUTER = {"paint", "black_trim", "chrome", "lens_red", "lens_amber", "plate", "light_head", "light_tail",
         "black_gloss", "reflector", "rim_alloy", "cap_alloy", "logo_chrome", "tyre_rubber",
         "light_indicator"}
GRID_STEP = {1: 0.08, 2: 0.065, 0: 0.13}            # y, z, x spacing on the outer skin
OCC_BUDGET = {"body": 50000, "door": 5000, "tailgate": 5000, "wheel": 2000, "cabin": 7000}


def roof_zone(c):
    return (c[:, 2] > 1.50) & (np.abs(c[:, 0]) < 0.56) & (c[:, 1] > -0.45) & (c[:, 1] < 1.70)


# ---------------------------------------------------------------- mesh access
def mesh_data(o):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = o.evaluated_get(dg)
    me = ev.to_mesh()
    me.calc_loop_triangles()
    mw = np.array(ev.matrix_world)
    nv, npoly = len(me.vertices), len(me.polygons)
    co = np.empty(nv * 3)
    me.vertices.foreach_get("co", co)
    co = (np.c_[co.reshape(-1, 3), np.ones(nv)] @ mw.T)[:, :3]
    nt = len(me.loop_triangles)
    tv = np.empty(nt * 3, dtype=np.int64)
    me.loop_triangles.foreach_get("vertices", tv)
    tp = np.empty(nt, dtype=np.int64)
    me.loop_triangles.foreach_get("polygon_index", tp)
    mi = np.empty(npoly, dtype=np.int64)
    me.polygons.foreach_get("material_index", mi)
    names = [m.name if m else "" for m in me.materials] or [""]
    pmat = np.array([names[min(i, len(names) - 1)] for i in mi])
    pn = np.empty(npoly * 3)
    me.polygons.foreach_get("normal", pn)
    pn = pn.reshape(-1, 3) @ np.array(ev.matrix_world.to_3x3()).T
    pn /= np.linalg.norm(pn, axis=1, keepdims=True) + 1e-12
    pc = np.empty(npoly * 3)
    me.polygons.foreach_get("center", pc)
    pc = (np.c_[pc.reshape(-1, 3), np.ones(npoly)] @ mw.T)[:, :3]
    ne = len(me.edges)
    ev_ = np.empty(ne * 2, dtype=np.int64)
    me.edges.foreach_get("vertices", ev_)
    le = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get("edge_index", le)
    lt = np.empty(npoly, dtype=np.int64)
    me.polygons.foreach_get("loop_total", lt)
    ev.to_mesh_clear()
    return dict(co=co, tv=tv.reshape(-1, 3), tp=tp, pmat=pmat, outer=np.isin(pmat, list(OUTER)), pn=pn, pc=pc,
                ev=ev_.reshape(-1, 2), le=le, lf=np.repeat(np.arange(npoly), lt))


def edge_faces(d):
    order = np.argsort(d["le"], kind="stable")
    le_s, lf_s = d["le"][order], d["lf"][order]
    first = np.r_[True, le_s[1:] != le_s[:-1]]
    idx = np.where(first)[0]
    cnt = np.diff(np.r_[idx, len(le_s)])
    two = cnt == 2
    one = cnt == 1
    return (le_s[idx[two]], lf_s[idx[two]], lf_s[idx[two] + 1]), (le_s[idx[one]], lf_s[idx[one]])


def features(d, angle, which):
    """which='outer': skin creases + skin/other borders; 'inner': creases, material borders and open
    boundaries among non-skin faces (jambs, trims, pillars, liners)."""
    (e2, f1, f2), (e1, g1) = edge_faces(d)
    ang = np.degrees(np.arccos(np.clip(np.sum(d["pn"][f1] * d["pn"][f2], axis=1), -1, 1)))
    o1, o2 = d["outer"][f1], d["outer"][f2]
    if which == "outer":
        keep2 = (o1 & o2 & (ang > angle)) | (o1 ^ o2)
        keep1 = d["outer"][g1]
    else:
        keep2 = ~o1 & ~o2 & ((ang > angle) | (d["pmat"][f1] != d["pmat"][f2]))
        keep1 = ~d["outer"][g1]
    e = np.r_[e2[keep2], e1[keep1]]
    return d["co"][d["ev"][e]]


def planes(d, face_mask, axis, step, lo=-2.2, hi=2.2):
    """Plane sections; returns {'a': segs, 'b': segs} alternating planes."""
    T = d["co"][d["tv"][face_mask[d["tp"]]]]
    out = {"a": [], "b": []}
    if len(T) == 0:
        return {k: np.zeros((0, 2, 3)) for k in out}
    for k in range(int(np.floor(lo / step)), int(np.ceil(hi / step)) + 1):
        c = k * step
        dd = T[:, :, axis] - c
        s = np.sign(dd)
        cross = (s.max(axis=1) > 0) & (s.min(axis=1) < 0)
        if not cross.any():
            continue
        Tc, dc = T[cross], dd[cross]
        pts = []
        for i, j in ((0, 1), (1, 2), (2, 0)):
            m = dc[:, i] * dc[:, j] < 0
            t = dc[:, i] / (dc[:, i] - dc[:, j] + 1e-15)
            p = Tc[:, i] + (Tc[:, j] - Tc[:, i]) * t[:, None]
            pts.append(np.where(m[:, None], p, np.nan))
        P = np.stack(pts, axis=1)
        ok = ~np.isnan(P[:, :, 0])
        good = ok.sum(axis=1) == 2
        P, ok = P[good], ok[good]
        ia = np.argmax(ok, axis=1)
        ib = 2 - np.argmax(ok[:, ::-1], axis=1)
        out["a" if k % 2 == 0 else "b"].append(np.stack([P[np.arange(len(P)), ia], P[np.arange(len(P)), ib]], axis=1))
    return {key: (np.concatenate(v) if v else np.zeros((0, 2, 3))) for key, v in out.items()}


def cat(arrs):
    arrs = [a for a in arrs if len(a)]
    return np.concatenate(arrs) if arrs else np.zeros((0, 2, 3))


# ---------------------------------------------------------------- 1. flatten the sunroof recess
C.open_blend(C.WORK / "06_interior.blend")
sc = bpy.context.scene
body = bpy.data.objects["body"]
me = body.data
co = C.verts(body)
npoly = len(me.polygons)
mi = np.empty(npoly, dtype=np.int64)
me.polygons.foreach_get("material_index", mi)
pmat = np.array([me.materials[i].name for i in mi])
lt = np.empty(npoly, dtype=np.int64)
me.polygons.foreach_get("loop_total", lt)
lv = np.empty(len(me.loops), dtype=np.int64)
me.loops.foreach_get("vertex_index", lv)
outer_v = np.zeros(len(co), dtype=bool)
outer_v[lv[np.repeat(np.isin(pmat, list(OUTER)), lt)]] = True
zone = outer_v & roof_zone(co)
ev_ = np.empty(len(me.edges) * 2, dtype=np.int64)
me.edges.foreach_get("vertices", ev_)
ev_ = ev_.reshape(-1, 2)
inside = zone[ev_[:, 0]] & zone[ev_[:, 1]]
edges = ev_[inside]
border = np.zeros(len(co), dtype=bool)
crossing = zone[ev_[:, 0]] ^ zone[ev_[:, 1]]
border[ev_[crossing].ravel()] = True
pin = ~zone | border
deg = np.maximum(np.bincount(edges.ravel(), minlength=len(co)).astype(float), 1.0)
co = shell._smooth(co, edges, deg, 30, pin=pin)
C.set_verts(body, co)
print(f"S08 roof flattened: {int(zone.sum())} verts")

# ---------------------------------------------------------------- 2. parts
cabin_col = bpy.data.collections.get("cabin")
cabin_objs = [o for o in (cabin_col.all_objects if cabin_col else []) if o.type == "MESH"]
static_extra = [o for o in sc.objects if o.type == "MESH" and o.name.startswith(("light_", "b_pillar", "sill_", "arch_liner"))]
PARTS = {"body": [body] + static_extra}
for n in ("door_fl", "door_fr", "door_rl", "door_rr", "tailgate"):
    PARTS[n] = [bpy.data.objects[n]]
for n in ("wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"):
    PARTS[n] = [c for c in bpy.data.objects[n].children if c.type == "MESH"]
PARTS["cabin"] = cabin_objs

lines = {}          # (part, role, set) -> segments
occl = {}           # part -> list of (co, tris) world space
counts = {}
for part, objs in PARTS.items():
    edges_l, opening_l, grid_a, grid_b, cabin_l, occ = [], [], [], [], [], []
    for o in objs:
        d = mesh_data(o)
        occ.append((d["co"], d["tv"][~np.char.startswith(d["pmat"][d["tp"]], "glass")], d["pc"][d["tp"]]))
        if part == "cabin":
            for axis, step in ((1, 0.10), (2, 0.08)):
                g = planes(d, np.ones(len(d["pmat"]), dtype=bool), axis, step)
                cabin_l += [g["a"], g["b"]]
            continue
        if part.startswith("wheel"):
            edges_l.append(features(d, 38, "outer"))
            continue
        small = o.name.startswith(("b_pillar", "sill_", "arch_liner"))
        if not small:
            f = features(d, 32, "outer")
            mid = f.mean(axis=1) if len(f) else np.zeros((0, 3))
            if part == "body" and len(f):
                f = f[~roof_zone(mid)]
            edges_l.append(f)
        opening_l.append(features(d, 25 if small else 32, "inner"))
        if not small:
            skin = d["outer"]
            for axis, step in GRID_STEP.items():
                g = planes(d, skin, axis, step)
                grid_a.append(g["a"])
                grid_b.append(g["b"])
            trim = d["pmat"] == "door_trim"
            if trim.any():
                for axis, step in ((1, 0.16), (2, 0.13)):
                    g = planes(d, trim, axis, step)
                    opening_l += [g["a"]]
    sets = {"edges": cat(edges_l), "grid_a": cat(grid_a), "grid_b": cat(grid_b),
            "opening": cat(opening_l), "lines": cat(cabin_l)}
    for role, segs in sets.items():
        if len(segs) == 0:
            continue
        clean = W.clean(segs)
        if len(clean):
            lines[(part, role)] = clean
            counts[(part, role)] = (len(segs), len(clean))
    occl[part] = occ
    print(f"S08 {part}: " + ", ".join(f"{r} {counts[(part, r)][0]}->{counts[(part, r)][1]}" for r in sets if (part, r) in counts), flush=True)

# ---------------------------------------------------------------- 3. new hierarchy
# free the part names for the exported nodes (Blender would suffix duplicates with .001)
hinge = {n: (list(bpy.data.objects[n]["hinge_axis"]), float(bpy.data.objects[n]["open_angle"]))
         for n in ("door_fl", "door_fr", "door_rl", "door_rr", "tailgate")}
part_loc = {p: tuple(bpy.data.objects[p].matrix_world.translation) for p in PARTS if p in bpy.data.objects and p != "body"}
for o in list(sc.objects):
    o.hide_render = True
    o.name = f"src__{o.name}"
new_objs = []


def empty(name, parent=None, loc=(0, 0, 0)):
    e = bpy.data.objects.new(name, None)
    sc.collection.objects.link(e)
    e.location = loc
    if parent:
        e.parent = parent
    new_objs.append(e)
    return e


def link_mesh(name, verts_w, edges=None, faces=None, parent=None, role=None, grid_set=None, smooth=False):
    inv = np.array(parent.matrix_world.inverted())
    v = (np.c_[verts_w, np.ones(len(verts_w))] @ inv.T)[:, :3]
    me = bpy.data.meshes.new(name)
    me.from_pydata(v.tolist(), edges or [], faces or [])
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    o = bpy.data.objects.new(name, me)
    sc.collection.objects.link(o)
    o.parent = parent
    o["wire_role"] = role
    if grid_set:
        o["grid_set"] = grid_set
    new_objs.append(o)
    return o


root = empty("GrandModus")
nodes = {}
for part in PARTS:
    nodes[part] = empty(part, root, part_loc.get(part, (0, 0, 0)))
    if part in hinge:
        ax, ang = hinge[part]
        nodes[part]["hinge_axis"] = [ax[0], ax[2], -ax[1]]       # Blender Z-up -> glTF Y-up
        nodes[part]["open_angle"] = ang
bpy.context.view_layer.update()

total_segs = 0
for (part, role), segs in lines.items():
    pts = segs.reshape(-1, 3)
    q = np.round(pts / 1e-5).astype(np.int64)
    _, first, inv = np.unique(q, axis=0, return_index=True, return_inverse=True)
    idx = inv.reshape(-1, 2)
    name = f"{part}__{role}" if part != "cabin" else "cabin__lines"
    link_mesh(name, pts[first], edges=[tuple(map(int, e)) for e in idx], parent=nodes[part],
              role="cabin" if part == "cabin" else ("grid" if role.startswith("grid") else role),
              grid_set=role[-1] if role.startswith("grid") else None)
    total_segs += len(segs)

total_tris = 0
for part, chunks in occl.items():
    key = "door" if part.startswith("door") else ("wheel" if part.startswith("wheel") else part)
    budget = OCC_BUDGET[key]
    vs, fs, cs = [], [], []
    base = 0
    for co_w, tris, cen in chunks:
        used = np.unique(tris)
        remap = -np.ones(len(co_w), dtype=np.int64)
        remap[used] = np.arange(len(used)) + base
        vs.append(co_w[used])
        fs.append(remap[tris])
        cs.append(cen[: len(tris)] if len(cen) >= len(tris) else np.zeros((len(tris), 3)))
        base += len(used)
    if not vs:
        continue
    V, F = np.concatenate(vs), np.concatenate(fs)
    groups = {f"{part}__occluder": np.ones(len(F), dtype=bool)}
    if part == "body":
        roof = roof_zone(V[F].mean(axis=1))
        groups = {"body__occluder": ~roof, "body__occluder_roof": roof}
    for name, m in groups.items():
        if not m.any():
            continue
        o = link_mesh(name, V, faces=[tuple(map(int, f)) for f in F[m]], parent=nodes[part], role="occluder", smooth=True)
        C.activate(o)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.mesh.delete_loose()
        bpy.ops.mesh.remove_doubles(threshold=1e-5)
        bpy.ops.object.mode_set(mode="OBJECT")
        share = budget * (0.15 if name.endswith("_roof") else 1.0)
        n = len(o.data.polygons)
        if n > share:
            dec = o.modifiers.new("lod", "DECIMATE")
            dec.ratio = max(0.02, share / n)
            dec.use_collapse_triangulate = True
            bpy.ops.object.modifier_apply(modifier="lod")
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.mesh.delete_loose()             # decimation can leave loose edges (exported as LINES)
            bpy.ops.object.mode_set(mode="OBJECT")
        total_tris += sum(len(p.vertices) - 2 for p in o.data.polygons)

print(f"S08 total line segments {total_segs}, occluder triangles {total_tris}")

# ---------------------------------------------------------------- 4. export
for o in sc.objects:
    o.select_set(False)
for o in new_objs:
    o.hide_render = False
    o.select_set(True)
OUT.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(filepath=str(OUT), export_format="GLB", use_selection=True, export_extras=True,
                          export_yup=True, use_mesh_edges=True, export_animations=False,
                          export_materials="NONE", export_draco_mesh_compression_enable=False)
FRONTEND.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile(OUT, FRONTEND)
print(f"S08 exported {OUT} ({OUT.stat().st_size / 1e6:.1f} MB) -> {FRONTEND}")
