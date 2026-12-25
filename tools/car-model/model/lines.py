"""The drawn lines of every part: the authored outlines, plus section lines cut from the surfaces.

Roles (the renderer styles and toggles them by role):
  edges     panel outlines and gaps — the drawing itself
  opening   the edge an opening part leaves behind on its neighbour (shown while something is open)
  detail    handles, plates, spokes: dropped when the car is drawn small
  grid_a    the section grid, every other line: cross sections (constant y), lengthwise lines (constant x) on what
            faces up or along the car, waterlines (constant z) on what faces sideways
  grid_b    the lines in between — a and b together are the full grid, a alone is still a grid at half density
"""

from __future__ import annotations

from collections import defaultdict

import numpy as np

import parts as PT
import wire_lines as WL

GRID_MATERIALS = {"paint", "glass"}
STATIONS_Y = np.arange(-1.95, 1.96, 0.15)
STATIONS_X = np.arange(0.0, 0.76, 0.125)
STATIONS_Z = np.arange(0.33, 1.51, 0.13)
RANK = {"light": 4, "lamp": 4, "sensor": 4, "glass": 3, "opening": 2, "mirror": 2, "wheel": 2, "shell": 1}      # who owns a line two parts share


def _owner_roles(parts: frozenset, role: str) -> list[tuple[str, str]]:
    """Which (part, role) pairs a line bordering `parts` is drawn as."""
    ps = sorted(parts)
    if len(ps) == 1:
        return [(ps[0], role)]
    movers = [p for p in ps if PT.BY_ID[p].kind == "opening"]
    if movers:
        out = [(movers[0], role)]
        out += [(p, "opening") for p in ps if p != movers[0]]
        return out
    best = max(ps, key=lambda p: (RANK.get(PT.BY_ID[p].kind, 0), p != "body"))
    return [(best, role)]


def slice_mesh(verts: np.ndarray, tris: np.ndarray, axis: int, value: float, keep: np.ndarray | None = None) -> np.ndarray:
    """Segments (N, 2, 3) where a mesh meets the plane coordinate[axis] == value. `keep`: per-triangle filter."""
    d = verts[:, axis] - value
    dt = d[tris]
    cross = (dt.min(axis=1) < 0) & (dt.max(axis=1) > 0)
    if keep is not None:
        cross &= keep
    t = tris[cross]
    if len(t) == 0:
        return np.zeros((0, 2, 3))
    pts = []
    for a, b in ((0, 1), (1, 2), (2, 0)):
        da, db = d[t[:, a]], d[t[:, b]]
        hit = (da < 0) != (db < 0)
        w = np.where(hit, da / np.where(hit, da - db, 1.0), np.nan)
        pts.append(verts[t[:, a]] + w[:, None] * (verts[t[:, b]] - verts[t[:, a]]))
    pts = np.stack(pts, axis=1)                                   # (M, 3 edges, 3); exactly two are finite
    order = np.argsort(np.isnan(pts[:, :, 0]), axis=1, kind="stable")[:, :2]
    seg = np.take_along_axis(pts, order[:, :, None], axis=1)
    return seg[np.isfinite(seg).all(axis=(1, 2))]


def sections(mesh) -> dict[str, np.ndarray]:
    """Grid lines of one surface: {"grid_a": segs, "grid_b": segs}."""
    v, t = mesh.verts, mesh.tris
    a, b, c = (v[t[:, k]] for k in range(3))
    n = np.cross(b - a, c - a)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    up, along = n[:, 2] > 0.45, np.abs(n[:, 1]) > 0.75
    sideways = (np.abs(n[:, 2]) <= 0.45)
    sets = {"grid_a": [np.zeros((0, 2, 3))], "grid_b": [np.zeros((0, 2, 3))]}
    for k, y in enumerate(STATIONS_Y):
        sets["grid_" + "ab"[k % 2]].append(slice_mesh(v, t, 1, y, ~along))
    for k, x in enumerate(STATIONS_X):
        for sx in ((1,) if x == 0 else (1, -1)):
            sets["grid_" + "ab"[k % 2]].append(slice_mesh(v, t, 0, sx * x, up | along))
    for k, z in enumerate(STATIONS_Z):
        sets["grid_" + "ab"[k % 2]].append(slice_mesh(v, t, 2, z, sideways))
    return {role: np.vstack(chunks) for role, chunks in sets.items()}


def collect(car) -> dict[tuple[str, str], np.ndarray]:
    """(part, role) -> cleaned segments (N, 2, 3), car coordinates."""
    raw = defaultdict(list)
    for l in car.lines:
        for key in _owner_roles(l.parts, l.role):
            raw[key].append(l.segs)
    for part, material, mesh in car.surfaces():
        if material in GRID_MATERIALS and PT.BY_ID[part].kind in ("shell", "opening", "glass"):
            for role, segs in sections(mesh).items():
                if len(segs):
                    raw[(part, role)].append(segs)
    out = {}
    for key, chunks in raw.items():
        # barely simplified: a line must stay on the edges of the surface under it, or the surface hides parts of it
        segs = WL.clean(np.vstack(chunks), dup_tol=0.002, min_len=0.02, simplify_tol=0.0003)
        if len(segs):
            out[key] = segs
    return out
