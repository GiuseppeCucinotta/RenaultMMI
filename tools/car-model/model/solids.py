"""Small procedural solids (wheels, mirrors, liners) as `Mesh`es. Pure numpy."""

from __future__ import annotations

import numpy as np

from sheet import Mesh


def revolve(profile, segments: int = 24) -> Mesh:
    """Revolve a profile of (a, r) points about the +x axis; one flat-shaded band per profile segment.

    A point is (a, r cos phi, r sin phi). Walk the profile so that (-dr, da) points out of the solid.
    """
    profile = np.asarray(profile, dtype=np.float64)
    phi = np.linspace(0.0, 2 * np.pi, segments + 1)
    c, s = np.cos(phi), np.sin(phi)
    verts, normals, tris = [], [], []
    for (a0, r0), (a1, r1) in zip(profile[:-1], profile[1:]):
        da, dr = a1 - a0, r1 - r0
        ln = np.hypot(da, dr)
        if ln < 1e-9:
            continue
        base = sum(len(v) for v in verts)
        for a, r in ((a0, r0), (a1, r1)):
            verts.append(np.stack([np.full_like(c, a), r * c, r * s], axis=1))
            normals.append(np.stack([np.full_like(c, -dr / ln), da / ln * c, da / ln * s], axis=1))
        n = segments + 1
        for j in range(segments):
            v00, v01, v10, v11 = base + j, base + j + 1, base + n + j, base + n + j + 1
            if r0 > 1e-9:
                tris.append((v00, v01, v10))
            if r1 > 1e-9:
                tris.append((v01, v11, v10))
    return Mesh(np.vstack(verts), np.vstack(normals), np.array(tris, dtype=np.int64))


def circle(a: float, r: float, segments: int = 32) -> np.ndarray:
    """A circle about the +x axis as line segments (N, 2, 3)."""
    phi = np.linspace(0.0, 2 * np.pi, segments + 1)
    p = np.stack([np.full_like(phi, a), r * np.cos(phi), r * np.sin(phi)], axis=1)
    return np.stack([p[:-1], p[1:]], axis=1)


def ellipsoid(center, radii, nu: int = 12, nv: int = 7, squash=None) -> Mesh:
    """A UV ellipsoid; `squash(points)` may reshape the unit-sphere points before scaling."""
    u = np.linspace(0.0, 2 * np.pi, nu + 1)
    v = np.linspace(0.0, np.pi, nv + 1)
    uu, vv = np.meshgrid(u, v, indexing="ij")
    p = np.stack([np.sin(vv) * np.cos(uu), np.sin(vv) * np.sin(uu), np.cos(vv)], axis=-1).reshape(-1, 3)
    if squash is not None:
        p = squash(p)
    verts = np.asarray(center) + p * np.asarray(radii)
    tris = []
    for i in range(nu):
        for j in range(nv):
            a, b, c, d = i * (nv + 1) + j, (i + 1) * (nv + 1) + j, (i + 1) * (nv + 1) + j + 1, i * (nv + 1) + j + 1
            if j > 0:
                tris.append((a, d, b))
            if j < nv - 1:
                tris.append((b, d, c))
    m = Mesh(verts, np.zeros_like(verts), np.array(tris, dtype=np.int64))
    return with_normals(m)


def with_normals(m: Mesh, weld: float = 1e-6) -> Mesh:
    """Smooth vertex normals from the faces (vertices at the same place share one)."""
    a, b, c = (m.verts[m.tris[:, k]] for k in range(3))
    fn = np.cross(b - a, c - a)
    _, inv = np.unique(np.round(m.verts / weld).astype(np.int64), axis=0, return_inverse=True)
    inv = inv.ravel()
    acc = np.zeros((inv.max() + 1, 3))
    for k in range(3):
        np.add.at(acc, inv[m.tris[:, k]], fn)
    n = acc[inv]
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    return Mesh(m.verts, n, m.tris)
