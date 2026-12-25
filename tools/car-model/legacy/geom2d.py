"""2D outline helpers: smoothing, densifying, offsetting and point-in-polygon (numpy only)."""

from __future__ import annotations

import numpy as np


def signed_area(p: np.ndarray) -> float:
    x, y = p[:, 0], p[:, 1]
    return 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))


def smooth_densify(poly, step: float = 0.01, corner_deg: float = 35.0) -> np.ndarray:
    """Closed polyline -> densified closed curve.

    Vertices where the outline turns by more than `corner_deg` stay sharp corners; the stretches
    between corners are Catmull-Rom splines through the traced points, so curves come out smooth.
    """
    p = np.asarray(poly, dtype=float)
    n = len(p)
    d_in = p - np.roll(p, 1, axis=0)
    d_out = np.roll(p, -1, axis=0) - p
    cosang = np.sum(d_in * d_out, axis=1) / (np.linalg.norm(d_in, axis=1) * np.linalg.norm(d_out, axis=1) + 1e-12)
    corner = np.degrees(np.arccos(np.clip(cosang, -1, 1))) > corner_deg
    out = []
    for i in range(n):
        p1, p2 = p[i], p[(i + 1) % n]
        # tangents: zero-curvature at corners (straight lead-in), Catmull-Rom elsewhere
        p0 = p[(i - 1) % n] if not corner[i] else 2 * p1 - p2
        p3 = p[(i + 2) % n] if not corner[(i + 1) % n] else 2 * p2 - p1
        seg = np.linalg.norm(p2 - p1)
        k = max(1, int(np.ceil(seg / step)))
        for t in np.arange(k) / k:
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    return np.array(out)


def offset(p: np.ndarray, d: float) -> np.ndarray:
    """Offset a closed curve by d (d > 0 grows it), with miter joins (fine for small d)."""
    ccw = signed_area(p) > 0
    e = np.roll(p, -1, axis=0) - p
    e /= np.linalg.norm(e, axis=1, keepdims=True) + 1e-12
    # outward normal of each edge
    nrm = np.stack([e[:, 1], -e[:, 0]], axis=1) if ccw else np.stack([-e[:, 1], e[:, 0]], axis=1)
    n_prev = np.roll(nrm, 1, axis=0)
    m = n_prev + nrm
    m /= np.linalg.norm(m, axis=1, keepdims=True) + 1e-12
    scale = 1.0 / np.clip(np.sum(m * nrm, axis=1), 0.3, None)
    return p + m * (d * scale)[:, None]


def inside(pts: np.ndarray, poly: np.ndarray) -> np.ndarray:
    """Even-odd point-in-polygon for many points (pts: (N, 2))."""
    res = np.zeros(len(pts), dtype=bool)
    lo, hi = poly.min(axis=0), poly.max(axis=0)
    cand = np.all((pts >= lo) & (pts <= hi), axis=1)
    q = pts[cand]
    x, y = q[:, 0][:, None], q[:, 1][:, None]
    a = poly[None, :, :]
    b = np.roll(poly, -1, axis=0)[None, :, :]
    inside_c = np.zeros(len(q), dtype=bool)
    chunk = 20000
    for s in range(0, len(q), chunk):
        xs, ys = x[s:s + chunk], y[s:s + chunk]
        ay, by = a[..., 1], b[..., 1]
        ax, bx = a[..., 0], b[..., 0]
        cond = (ay > ys) != (by > ys)
        xint = ax + (ys - ay) * (bx - ax) / np.where(by - ay == 0, 1e-12, by - ay)
        inside_c[s:s + chunk] = np.sum(cond & (xs < xint), axis=1) % 2 == 1
    res[cand] = inside_c
    return res
