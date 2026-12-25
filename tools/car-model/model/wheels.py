"""Wheels, the liners behind them and the floor: everything around the arches that is not sampled."""

from __future__ import annotations

import numpy as np

import charts as C
import curves as K
import parts as PT
import solids as SO
import spec as S
from sheet import Line, Mesh, Panel, Sheet

R, W, RIM = S.WHEEL_RADIUS, S.TYRE_WIDTH, S.RIM_DIAMETER / 2
# (a, r): a along the axle, outward positive
TYRE = [(-W / 2, RIM + 0.006), (-W / 2, R - 0.046), (-W / 2 + 0.006, R - 0.026), (-W / 2 + 0.018, R - 0.010),
        (-W / 2 + 0.036, R - 0.002), (-W / 2 + 0.050, R), (W / 2 - 0.050, R), (W / 2 - 0.036, R - 0.002),
        (W / 2 - 0.018, R - 0.010), (W / 2 - 0.006, R - 0.026), (W / 2, R - 0.046), (W / 2, RIM + 0.006)]
FACE_A = W / 2 - 0.012                # how far out the rim's lip stands, along the axle
# the alloy's front surface, as (r, a - FACE_A): domed cap, step, spokes falling away to the rim, flange, lip, bead
FACE = [(0.0, -0.016), (0.030, -0.017), (0.055, -0.020), (0.060, -0.025), (0.160, -0.031), (0.172, -0.026),
        (0.184, -0.002), (0.188, 0.0), (RIM + 0.006, -0.006)]
SPOKES = 6
WINDOW_DEPTH = 0.030                  # the openings between the spokes: how deep their floor lies
R_CAP, R_IN, R_OUT = 0.059, 0.080, 0.158


def _polar(r, deg) -> tuple:
    return (r * np.cos(np.radians(deg)), r * np.sin(np.radians(deg)))


def _window(k: int) -> np.ndarray:
    """The opening between two spokes: a rounded triangle, narrow at the hub and wide at the rim."""
    t = 30.0 + 360.0 * k / SPOKES
    pts = [(*_polar(R_IN, t - 9), 0.010), (*_polar(R_IN, t + 9), 0.010), (*_polar(R_OUT, t + 19.5), 0.012)]
    pts += [_polar(R_OUT, t + d) for d in (13, 6.5, 0, -6.5, -13)]
    pts += [(*_polar(R_OUT, t - 19.5), 0.012)]
    return K.path(pts, closed=True)


def _alloy(part_id: str, centre: np.ndarray) -> tuple[list[Panel], list[Line]]:
    """The owner's six-spoke alloy: a sheet drawn over the face of the wheel, the openings sunk into it."""
    us = np.arange(-0.21, 0.2101, 0.002)
    U, V = np.meshgrid(us, us, indexing="ij")
    prof = np.array(FACE)
    h = C.mls(np.interp(np.hypot(U, V), prof[:, 0], prof[:, 1]), 1.0) + FACE_A - WINDOW_DEPTH
    chart = C.Chart("wheel", centre, np.array([0.0, 1.0, 0.0]), np.array([0.0, 0.0, 1.0]), np.array([1.0, 0.0, 0.0]),
                    us[0], us[0], 0.002, h)
    s = Sheet(chart, "wheel", lattice=0.03)
    s.cut("rim", K.arc((0, 0), RIM + 0.006, 0, 360), closed=True)
    s.feature("cap", K.arc((0, 0), R_CAP, 0, 360), closed=True)
    for k, (half_w, half_h) in enumerate(((0.020, 0.028), (0.010, 0.014))):          # the Renault diamond on the cap
        s.feature(f"logo_{k}", [(0, half_h), (half_w, 0), (0, -half_h), (-half_w, 0)], closed=True, role="detail")
    names = []
    for k in range(SPOKES):
        w = _window(k)
        names.append(f"window_{k}")
        s.cut(names[-1], w, closed=True, role="none")          # the floor of the opening; its rim on the face is drawn
        s.feature(names[-1] + "_edge", K.inset(w, -0.005), closed=True)
        s.region(names[-1], w[:-1].mean(axis=0), part_id, "dark")
        t = 360.0 * k / SPOKES                                     # a shallow groove down the middle of each spoke
        s.feature(f"groove_{k}", [_polar(0.070, t), _polar(0.150, t)], role="detail")
    s.region("alloy", _polar(0.12, 0.0), part_id, "rim", lift=WINDOW_DEPTH, foot=tuple(names))
    r = s.build()
    return r.panels, r.lines


def wheel(part_id: str) -> tuple[list[Panel], list[Line]]:
    """One wheel in car coordinates (the left ones are built, the right ones mirrored by the caller)."""
    c = np.array(PT.BY_ID[part_id].origin)
    tyre = SO.with_normals(SO.revolve(TYRE, 32))
    # behind the spokes: the brake disc, and the dark inside of the rim
    disc = SO.revolve([(FACE_A - WINDOW_DEPTH - 0.012, 0.135), (FACE_A - WINDOW_DEPTH - 0.012, 0.0)], 24)
    well = SO.revolve([(FACE_A - WINDOW_DEPTH, RIM - 0.004), (-W / 2, RIM - 0.004)], 24)
    back = SO.revolve([(FACE_A - WINDOW_DEPTH - 0.020, RIM - 0.004), (FACE_A - WINDOW_DEPTH - 0.020, 0.0)], 24)
    panels = [Panel("tyre", part_id, "tyre", Mesh(tyre.verts + c, tyre.normals, tyre.tris)),
              Panel("disc", part_id, "disc", Mesh(disc.verts + c, disc.normals, disc.tris))]
    panels += [Panel(n, part_id, "dark", Mesh(m.verts + c, m.normals, m.tris)) for n, m in (("well", well), ("back", back))]
    alloy_panels, alloy_lines = _alloy(part_id, c)
    edges = [SO.circle(W / 2 - 0.050, R), SO.circle(-W / 2 + 0.050, R), SO.circle(W / 2, R - 0.046)]
    lines = [Line("tyre", "edges", frozenset([part_id]), np.vstack(edges) + c)] + alloy_lines
    return panels + alloy_panels, lines


def liner(rim3: np.ndarray, depth_x: float = 0.42, every: int = 2) -> Mesh:
    """The dark well behind an arch: from the arch line (3D points on the skin) straight in to x = depth_x, plus a back wall."""
    rim3 = np.vstack([rim3[:-1:every], rim3[-1:]])
    n = len(rim3)
    inner = rim3.copy()
    inner[:, 0] = depth_x
    mid = rim3[:, 1:].mean(axis=0)
    radial = np.zeros_like(rim3)
    radial[:, 1:] = mid - rim3[:, 1:]                           # the well faces the axle
    radial /= np.maximum(np.linalg.norm(radial, axis=1, keepdims=True), 1e-12)
    verts = np.vstack([rim3, inner, inner, [[depth_x, mid[0], mid[1]]]])
    normals = np.vstack([radial, radial, np.tile([1.0, 0.0, 0.0], (n + 1, 1))])
    tris = []
    for i in range(n - 1):
        tris += [(i, n + i, i + 1), (i + 1, n + i, n + i + 1)]
        tris.append((2 * n + i, 3 * n, 2 * n + i + 1))
    m = Mesh(verts, normals, np.array(tris, dtype=np.int64))
    # orient every face the way its normals point
    a, b, c = (m.verts[m.tris[:, k]] for k in range(3))
    flip = np.einsum("ij,ij->i", np.cross(b - a, c - a), m.normals[m.tris[:, 0]]) < 0
    m.tris[flip] = m.tris[flip][:, ::-1]
    return m


def floor(z: float = 0.25) -> Mesh:
    """A dark plate under the car so that nothing shows through from low angles."""
    x, y0, y1 = 0.60, -1.78, 1.76
    v = np.array([(-x, y0, z), (x, y0, z), (x, y1, z), (-x, y1, z)], dtype=np.float64)
    return Mesh(v, np.tile([0.0, 0.0, -1.0], (4, 1)), np.array([(0, 2, 1), (0, 3, 2)], dtype=np.int64))
