"""2D curves for authoring outlines (pure numpy).

`path` is the one authoring primitive: a list of points joined by a smooth curve, where a point may
be marked as a corner with a fillet radius. A window is four corners with radii; a door cut is a
mix of smooth runs and corners.
"""

from __future__ import annotations

import numpy as np


def length(p: np.ndarray) -> float:
    return float(np.linalg.norm(np.diff(p, axis=0), axis=1).sum())


def resample(p: np.ndarray, step: float) -> np.ndarray:
    """Points every ~`step` along the polyline, end points kept."""
    p = np.asarray(p, dtype=np.float64)
    seg = np.linalg.norm(np.diff(p, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    if s[-1] < 1e-12:
        return p[:1].copy()
    n = max(1, int(np.ceil(s[-1] / step)))
    t = np.linspace(0, s[-1], n + 1)
    return np.stack([np.interp(t, s, p[:, k]) for k in range(p.shape[1])], axis=1)


def simplify(p: np.ndarray, tol: float) -> np.ndarray:
    """Ramer-Douglas-Peucker: drop points closer than `tol` to the simplified line."""
    p = np.asarray(p, dtype=np.float64)
    keep = np.zeros(len(p), dtype=bool)
    keep[[0, -1]] = True
    stack = [(0, len(p) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        d = p[b] - p[a]
        q = p[a + 1:b] - p[a]
        n = np.linalg.norm(d)
        if n < 1e-12:
            dist = np.linalg.norm(q, axis=1)
        else:
            t = np.clip(q @ d / (n * n), 0, 1)
            dist = np.linalg.norm(q - t[:, None] * d, axis=1)
        i = int(np.argmax(dist))
        if dist[i] > tol:
            keep[a + 1 + i] = True
            stack += [(a, a + 1 + i), (a + 1 + i, b)]
    return p[keep]


def _catmull_rom(pts: np.ndarray, step: float) -> np.ndarray:
    """Centripetal Catmull-Rom through `pts` (open), sampled every ~`step`."""
    pts = np.asarray(pts, dtype=np.float64)
    if len(pts) < 3:
        return resample(pts, step)
    ext = np.vstack([2 * pts[0] - pts[1], pts, 2 * pts[-1] - pts[-2]])
    out = [pts[:1]]
    for i in range(len(pts) - 1):
        p0, p1, p2, p3 = ext[i], ext[i + 1], ext[i + 2], ext[i + 3]
        t0 = 0.0
        t1 = t0 + max(np.linalg.norm(p1 - p0), 1e-9) ** 0.5
        t2 = t1 + max(np.linalg.norm(p2 - p1), 1e-9) ** 0.5
        t3 = t2 + max(np.linalg.norm(p3 - p2), 1e-9) ** 0.5
        n = max(2, int(np.ceil(np.linalg.norm(p2 - p1) / step)) + 1)
        t = np.linspace(t1, t2, n)[1:, None]
        a1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1
        a2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2
        a3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3
        b1 = (t2 - t) / (t2 - t0) * a1 + (t - t0) / (t2 - t0) * a2
        b2 = (t3 - t) / (t3 - t1) * a2 + (t - t1) / (t3 - t1) * a3
        out.append((t2 - t) / (t2 - t1) * b1 + (t - t1) / (t2 - t1) * b2)
    return np.vstack(out)


def _trim(p: np.ndarray, d: float, from_end: bool) -> tuple[np.ndarray, np.ndarray]:
    """Cut `d` off one end of a polyline; returns (rest, cut point)."""
    q = p[::-1] if from_end else p
    seg = np.linalg.norm(np.diff(q, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    d = min(d, 0.45 * s[-1])
    i = int(np.searchsorted(s, d, side="right")) - 1
    i = min(i, len(q) - 2)
    t = (d - s[i]) / max(seg[i], 1e-12)
    cut = q[i] + t * (q[i + 1] - q[i])
    rest = np.vstack([cut, q[i + 1:]])
    return (rest[::-1] if from_end else rest), cut


def path(points, closed: bool = False, step: float = 0.01) -> np.ndarray:
    """Smooth curve through `points`.

    A point is `(u, v)` (the curve passes through it smoothly) or `(u, v, r)`: a corner, rounded
    with a fillet of radius `r` (0 = sharp). A closed path returns its first point again at the end.
    """
    pts = [tuple(float(c) for c in p) for p in points]
    xy = np.array([p[:2] for p in pts])
    corner = [len(p) == 3 for p in pts]
    radius = [p[2] if len(p) == 3 else 0.0 for p in pts]
    n = len(pts)
    if closed:
        if not any(corner):                       # all smooth: wrap the spline around
            ext = np.vstack([xy[-2:], xy, xy[:3]])
            full = _catmull_rom(ext, step)
            d0 = np.argmin(np.linalg.norm(full - xy[0], axis=1))
            rest = full[d0 + 1:]
            d1 = d0 + 1 + np.argmin(np.linalg.norm(rest[len(rest) // 3:] - xy[0], axis=1)) + len(rest) // 3
            out = full[d0:d1 + 1]
            out[-1] = out[0]
            return out
        k = corner.index(True)                    # start the loop on a corner
        order = [(k + i) % n for i in range(n)] + [k]
    else:
        order = list(range(n))
        corner[0] = corner[-1] = True             # ends are ends
    runs, cur = [], [order[0]]
    for i in order[1:]:
        cur.append(i)
        if corner[i]:
            runs.append(cur)
            cur = [i]
    polys = [_catmull_rom(xy[r], step) for r in runs]
    joints = range(len(polys)) if closed else range(1, len(polys))
    for j in joints:                              # fillet the corner between run j-1 and run j
        a, b = (j - 1) % len(polys), j
        r = radius[runs[b][0]]
        if r <= 0:
            continue
        corner_pt = polys[b][0].copy()
        polys[a], pa = _trim(polys[a], r, from_end=True)
        polys[b], pb = _trim(polys[b], r, from_end=False)
        t = np.linspace(0, 1, max(4, int(np.ceil(1.6 * r / step)) + 2))[1:-1, None]
        blend = (1 - t) ** 2 * pa + 2 * t * (1 - t) * corner_pt + t ** 2 * pb
        polys[a] = np.vstack([polys[a], blend])
    out = [polys[0]]
    for p in polys[1:]:
        out.append(p if np.linalg.norm(p[0] - out[-1][-1]) > 1e-9 else p[1:])
    out = np.vstack(out)
    if closed:
        if np.linalg.norm(out[0] - out[-1]) > 1e-9:
            out = np.vstack([out, out[:1]])
        else:
            out[-1] = out[0]
    return out


def arc(center, r: float, a0: float, a1: float, step: float = 0.01) -> np.ndarray:
    """Circle arc from angle a0 to a1 (degrees, counter-clockwise from +u)."""
    n = max(2, int(np.ceil(abs(np.radians(a1 - a0)) * r / step)) + 1)
    a = np.radians(np.linspace(a0, a1, n))
    return np.stack([center[0] + r * np.cos(a), center[1] + r * np.sin(a)], axis=1)


def inside(poly: np.ndarray, pts: np.ndarray) -> np.ndarray:
    """Even-odd point-in-polygon test for a closed polyline."""
    poly = np.asarray(poly, dtype=np.float64)
    pts = np.asarray(pts, dtype=np.float64)
    a, b = poly[:-1], poly[1:]
    x, y = pts[:, 0][:, None], pts[:, 1][:, None]
    cond = (a[:, 1] > y) != (b[:, 1] > y)
    with np.errstate(divide="ignore", invalid="ignore"):
        xi = a[:, 0] + (y - a[:, 1]) * (b[:, 0] - a[:, 0]) / (b[:, 1] - a[:, 1])
    return (np.sum(cond & (x < xi), axis=1) % 2) == 1


def offset(poly: np.ndarray, d: float) -> np.ndarray:
    """Shift a polyline sideways by `d` (to the left of its direction); crude, for small offsets."""
    p = np.asarray(poly, dtype=np.float64)
    t = np.gradient(p, axis=0)
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)
    nrm = np.stack([-t[:, 1], t[:, 0]], axis=1)
    return p + d * nrm


def inset(poly: np.ndarray, d: float) -> np.ndarray:
    """A closed outline moved inwards by `d` (outwards if negative), whichever way round it is drawn. For small `d`."""
    p = np.asarray(poly, dtype=np.float64)
    if np.allclose(p[0], p[-1]):
        p = p[:-1]
    t = np.roll(p, -1, axis=0) - np.roll(p, 1, axis=0)
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)
    area2 = float(np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]))
    left = np.stack([-t[:, 1], t[:, 0]], axis=1)            # inwards for a counter-clockwise outline
    q = p + (d if area2 > 0 else -d) * left
    return np.vstack([q, q[:1]])
