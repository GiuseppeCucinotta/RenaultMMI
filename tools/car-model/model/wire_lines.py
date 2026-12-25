"""Line cleanup for the wireframe (pure numpy, no bpy).

Segments are arrays of shape (N, 2, 3). `clean` removes double strokes, chains what touches into
polylines, drops fragments (the noise a plane grazing a surface produces) and simplifies the rest.
"""

from __future__ import annotations

from collections import defaultdict

import numpy as np


def merge_duplicates(segs: np.ndarray, tol: float = 0.002, cell: float = 0.01) -> np.ndarray:
    """Drop segments lying within `tol` of a longer, parallel segment (double strokes)."""
    if len(segs) == 0:
        return segs
    a, b = segs[:, 0], segs[:, 1]
    d = b - a
    length = np.linalg.norm(d, axis=1)
    u = d / np.maximum(length, 1e-12)[:, None]
    mid = (a + b) / 2
    keys = np.floor(mid / cell).astype(np.int64)
    grid = defaultdict(list)
    for i, k in enumerate(map(tuple, keys)):
        grid[k].append(i)
    removed = np.zeros(len(segs), dtype=bool)
    offsets = [(i, j, k) for i in (-1, 0, 1) for j in (-1, 0, 1) for k in (-1, 0, 1)]
    for i in np.argsort(-length, kind="stable"):
        if removed[i]:
            continue
        kx, ky, kz = keys[i]
        cand = [j for o in offsets for j in grid.get((kx + o[0], ky + o[1], kz + o[2]), ()) if j != i and not removed[j]]
        if not cand:
            continue
        cand = np.array(cand)
        parallel = np.abs(u[cand] @ u[i]) > 0.985
        rel = mid[cand] - a[i]
        along = rel @ u[i]
        perp = np.linalg.norm(rel - along[:, None] * u[i], axis=1)
        # strictly inside i's extent: the next piece of the same stroke starts at along = length[i]
        dup = parallel & (perp < tol) & (along > 0) & (along < length[i])
        removed[cand[dup]] = True
    return segs[~removed]


def chain(segs: np.ndarray, weld: float = 1e-4) -> list[np.ndarray]:
    """Join segments sharing endpoints (welded to `weld`) into polylines."""
    if len(segs) == 0:
        return []
    pts = segs.reshape(-1, 3)
    q = np.round(pts / weld).astype(np.int64)
    _, node, = np.unique(q, axis=0, return_inverse=True)[:2]
    node = node.reshape(-1, 2)
    first_pos = {}
    for idx, n in enumerate(node.ravel()):
        first_pos.setdefault(int(n), pts[idx])
    adj = defaultdict(list)
    for e, (n0, n1) in enumerate(node):
        if n0 == n1:
            continue
        adj[int(n0)].append((int(n1), e))
        adj[int(n1)].append((int(n0), e))
    used = np.zeros(len(node), dtype=bool)
    lines = []

    def walk(start):
        path = [start]
        cur = start
        while True:
            nxt = next(((n, e) for n, e in adj[cur] if not used[e]), None)
            if nxt is None:
                return path
            n, e = nxt
            used[e] = True
            path.append(n)
            cur = n
            if len(adj[cur]) != 2:
                return path

    for n in [n for n in adj if len(adj[n]) != 2]:
        while any(not used[e] for _, e in adj[n]):
            lines.append(walk(n))
    for n in list(adj):                       # closed loops: every node has degree 2
        while any(not used[e] for _, e in adj[n]):
            lines.append(walk(n))
    return [np.array([first_pos[i] for i in path]) for path in lines if len(path) > 1]


def simplify(polyline: np.ndarray, tol: float = 0.003) -> np.ndarray:
    """Ramer-Douglas-Peucker: every dropped point stays within `tol` of the result."""
    n = len(polyline)
    if n < 3:
        return polyline
    keep = np.zeros(n, dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        s, e = stack.pop()
        if e - s < 2:
            continue
        a, b = polyline[s], polyline[e]
        ab = b - a
        p = polyline[s + 1:e]
        denom = float(ab @ ab)
        if denom < 1e-18:
            dist = np.linalg.norm(p - a, axis=1)
        else:
            t = np.clip((p - a) @ ab / denom, 0, 1)
            dist = np.linalg.norm(p - (a + t[:, None] * ab), axis=1)
        k = int(np.argmax(dist))
        if dist[k] > tol:
            m = s + 1 + k
            keep[m] = True
            stack += [(s, m), (m, e)]
    return polyline[keep]


def drop_fragments(polylines: list[np.ndarray], min_len: float = 0.02) -> list[np.ndarray]:
    return [p for p in polylines if np.linalg.norm(np.diff(p, axis=0), axis=1).sum() >= min_len]


def clean(segs: np.ndarray, *, dup_tol: float = 0.002, min_len: float = 0.02,
          simplify_tol: float = 0.003) -> np.ndarray:
    segs = np.asarray(segs, dtype=float)
    lines = drop_fragments(chain(merge_duplicates(segs, dup_tol)), min_len)
    out = [np.stack([p[:-1], p[1:]], axis=1) for p in (simplify(p, simplify_tol) for p in lines)]
    return np.concatenate(out) if out else np.zeros((0, 2, 3))
