"""Thickness for noisy scanned-style skins: offset along *smoothed* normals, smooth the inner face,
stitch a rim along every open boundary. Replaces Solidify, whose per-vertex offsets inherit the
generator's surface noise (furry edges).
"""

from __future__ import annotations

import bmesh
import numpy as np


def _adjacency(edges: np.ndarray, n: int):
    deg = np.bincount(edges.ravel(), minlength=n).astype(float)
    return edges, np.maximum(deg, 1.0)


def _smooth(field: np.ndarray, edges: np.ndarray, deg: np.ndarray, iters: int, pin=None, lam=0.5):
    f = field.copy()
    for _ in range(iters):
        acc = np.zeros_like(f)
        np.add.at(acc, edges[:, 0], f[edges[:, 1]])
        np.add.at(acc, edges[:, 1], f[edges[:, 0]])
        avg = acc / deg[:, None]
        new = f + lam * (avg - f)
        if pin is not None:
            new[pin] = f[pin]
        f = new
    return f


def build(me, thickness: float, normal_iters: int = 40, inner_iters: int = 25,
          outer_mat: int = 0, inner_mat: int = 1, rim_mat: int = 2) -> dict:
    """Turn the open skin in mesh `me` into a closed shell (in place)."""
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bm.normal_update()
    n = len(bm.verts)
    co = np.array([v.co[:] for v in bm.verts])
    nrm = np.array([v.normal[:] for v in bm.verts])
    edges = np.array([(e.verts[0].index, e.verts[1].index) for e in bm.edges], dtype=np.int64)
    edges, deg = _adjacency(edges, n)

    sn = _smooth(nrm, edges, deg, normal_iters)
    sn /= np.linalg.norm(sn, axis=1, keepdims=True) + 1e-12
    inner = co - sn * thickness
    boundary = np.array([v.is_boundary for v in bm.verts])
    inner = _smooth(inner, edges, deg, inner_iters, pin=boundary)

    for f in bm.faces:
        f.material_index = outer_mat
    new = [bm.verts.new(p) for p in inner]
    bm.verts.ensure_lookup_table()
    old_faces = list(bm.faces)
    for f in old_faces:
        vs = [new[v.index] for v in reversed(f.verts)]
        try:
            g = bm.faces.new(vs)
            g.material_index = inner_mat
            g.smooth = f.smooth
        except ValueError:
            pass
    rim = 0
    for e in [e for e in bm.edges if e.is_boundary and e.verts[0].index < n and e.verts[1].index < n]:
        f = e.link_faces[0]
        # keep the rim winding consistent with the outer face that owns the edge
        a, b = e.verts
        loop = next(lp for lp in f.loops if lp.edge == e)
        if loop.vert != a:
            a, b = b, a
        try:
            g = bm.faces.new((b, a, new[a.index], new[b.index]))
            g.material_index = rim_mat
            g.smooth = False
            rim += 1
        except ValueError:
            pass
    bm.to_mesh(me)
    bm.free()
    me.update()
    return {"verts": n, "rim_faces": rim}
