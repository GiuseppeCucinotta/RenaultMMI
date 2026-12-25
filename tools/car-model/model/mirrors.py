"""Door mirrors. Procedural — the sampled shape has them removed.

A body-coloured shell (a rounded box, taller at its outer end, swept back a little), a black frame and
the glass on its rear face, and under its inboard end the black block that carries it on the door.
The side indicator repeater is in the front face of that block: on this car the repeaters are on the
mirrors, not on the wings.
"""

from __future__ import annotations

import numpy as np

import solids as SO
from sheet import Line, Mesh, Panel

CENTER = np.array([0.938, -0.612, 1.066])        # middle of the rear face
HALF = np.array([0.108, 0.082, 0.066])           # half width (x), depth forwards (y), half height (z)
YAW = np.radians(10.0)                           # the outer end is swept back
N_AROUND, N_DEEP = 24, 6


def _spow(v, e):
    return np.sign(v) * np.abs(v) ** e


def _place(local: np.ndarray) -> np.ndarray:
    c, s = np.cos(YAW), np.sin(YAW)
    x, y, z = local[..., 0], local[..., 1], local[..., 2]
    return CENTER + np.stack([x * c - y * s, x * s + y * c, z], axis=-1)


def _outline(scale: float, y: float, theta: np.ndarray) -> np.ndarray:
    """The rounded-box outline of the rear face, shrunk by `scale`, at depth y (local coordinates)."""
    x = HALF[0] * _spow(np.cos(theta), 0.7)
    z = HALF[2] * _spow(np.sin(theta), 0.7) * (0.84 + 0.16 * (x / HALF[0] + 1) / 2)     # taller at the outer end
    return np.stack([scale * x, np.full_like(theta, y), scale * z], axis=1)


def _oriented(verts: np.ndarray, tris: np.ndarray, away_from: np.ndarray) -> Mesh:
    used, tris = np.unique(tris, return_inverse=True)         # only the vertices this piece uses
    verts, tris = verts[used], tris.reshape(-1, 3)
    a, b, c = (verts[tris[:, k]] for k in range(3))
    flip = np.einsum("ij,ij->i", np.cross(b - a, c - a), (a + b + c) / 3 - away_from) < 0
    tris = np.where(flip[:, None], tris[:, ::-1], tris)
    return SO.with_normals(Mesh(verts, np.zeros_like(verts), tris))


def _loop(pts: np.ndarray) -> np.ndarray:
    return np.stack([pts, np.roll(pts, -1, axis=0)], axis=1)


# the base, from the door outwards: (x, centre y, centre z, half depth, half height) of each rounded section;
# the last ones are inside the shell, so the base runs up into it without a step
BASE = ((0.795, -0.646, 1.004, 0.064, 0.050), (0.825, -0.644, 1.004, 0.058, 0.046), (0.860, -0.641, 1.007, 0.051, 0.040),
        (0.895, -0.638, 1.012, 0.045, 0.035), (0.930, -0.635, 1.020, 0.039, 0.030), (0.960, -0.632, 1.030, 0.030, 0.022))
BASE_AROUND = 16
BASE_LENS = (range(1, 4), range(7, 10))           # sections x cells around: the front of the base (it faces -y)


def _base(part_id: str, indicator: str) -> tuple[list[Panel], list[Line]]:
    """The black body that carries the mirror on the door, with the indicator repeater in its front."""
    theta = np.linspace(0, 2 * np.pi, BASE_AROUND, endpoint=False)
    rings = [np.stack([np.full_like(theta, x), cy + ry * _spow(np.cos(theta), 0.75), cz + rz * _spow(np.sin(theta), 0.75)], axis=1)
             for x, cy, cz, ry, rz in BASE]
    tip = np.array([[BASE[-1][0] + 0.012, BASE[-1][1], BASE[-1][2]]])
    verts = np.vstack(rings + [tip])
    n = BASE_AROUND
    idx = lambda i, j: i * n + (j % n)
    body, lens = [], []
    for i in range(len(rings) - 1):
        for j in range(n):
            quad = [(idx(i, j), idx(i, j + 1), idx(i + 1, j)), (idx(i, j + 1), idx(i + 1, j + 1), idx(i + 1, j))]
            (lens if i in BASE_LENS[0] and j in BASE_LENS[1] else body).extend(quad)
    body += [(idx(len(rings) - 1, j), idx(len(rings) - 1, j + 1), len(verts) - 1) for j in range(n)]
    inside = np.array([np.mean([b[0] for b in BASE]), BASE[2][1], BASE[2][2]])
    panels = [Panel("base", part_id, "trim", _oriented(verts, np.array(body), inside)),
              Panel("repeater", indicator, "lens_indicator", _oriented(verts, np.array(lens), inside))]
    i0, i1 = BASE_LENS[0][0], BASE_LENS[0][-1] + 1
    j0, j1 = BASE_LENS[1][0], BASE_LENS[1][-1] + 1
    outline = [idx(i0, j) for j in range(j0, j1 + 1)] + [idx(i, j1) for i in range(i0 + 1, i1 + 1)] \
        + [idx(i1, j) for j in range(j1 - 1, j0 - 1, -1)] + [idx(i, j0) for i in range(i1 - 1, i0, -1)]
    under = np.stack([np.stack([rings[i][j], rings[i + 1][j]]) for i in range(3) for j in (4, 12)])      # top and bottom profile
    lines = [Line("mirror_base", "edges", frozenset([part_id]), np.vstack([_loop(rings[0]), under])),
             Line("repeater", "detail", frozenset([indicator]), _loop(verts[outline]))]
    return panels, lines


def mirror(part_id: str = "mirror_l", indicator: str = "repeater_l") -> tuple[list[Panel], list[Line]]:
    theta = np.linspace(0, 2 * np.pi, N_AROUND, endpoint=False)
    phi = np.linspace(0, np.pi / 2, N_DEEP + 1)[:-1]
    rings = [_outline(np.cos(f) ** 0.8, -HALF[1] * np.sin(f) ** 0.9, theta) for f in phi]   # rear rim forwards to the nose
    verts = _place(np.vstack(rings + [np.array([[0.0, -HALF[1], 0.0]])]))
    idx = lambda i, j: i * N_AROUND + (j % N_AROUND)
    shell = [t for i in range(N_DEEP - 1) for j in range(N_AROUND)
             for t in ((idx(i, j), idx(i, j + 1), idx(i + 1, j)), (idx(i, j + 1), idx(i + 1, j + 1), idx(i + 1, j)))]
    shell += [(idx(N_DEEP - 1, j), idx(N_DEEP - 1, j + 1), len(verts) - 1) for j in range(N_AROUND)]
    inside = _place(np.array([0.0, -HALF[1] * 0.4, 0.0]))
    panels = [Panel("shell", part_id, "paint", _oriented(verts, np.array(shell), inside))]

    # rear face: a black frame sloping in to the glass
    rim, edge = _outline(1.0, 0.0, theta), _outline(0.90, -0.005, theta)
    back = _place(np.vstack([rim, edge, [[0.0, -0.005, 0.0]]]))
    n = N_AROUND
    frame = [t for j in range(n) for t in ((j, (j + 1) % n, n + j), ((j + 1) % n, n + (j + 1) % n, n + j))]
    glass = [(n + j, n + (j + 1) % n, 2 * n) for j in range(n)]
    behind = _place(np.array([0.0, -HALF[1], 0.0]))
    panels += [Panel("frame", part_id, "trim", _oriented(back, np.array(frame), behind)),
               Panel("glass", part_id, "glass", _oriented(back, np.array(glass), behind))]
    lines = [Line("mirror", "edges", frozenset([part_id]), _loop(_place(rim))),
             Line("mirror_glass", "detail", frozenset([part_id]), _loop(_place(edge)))]
    base_panels, base_lines = _base(part_id, indicator)
    return panels + base_panels, lines + base_lines
