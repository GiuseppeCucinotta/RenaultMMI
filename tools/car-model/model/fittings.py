"""Things placed on the finished car: parking-sensor bands on the ground, badges, the third brake lamp, the defroster.

Each is laid on the surfaces already built (a local fit of the skin), so none needs its own cut in a sheet.
"""

from __future__ import annotations

import numpy as np

import lines as L
import parts as PT
from sheet import Line, Mesh, Panel

BANDS = {"near": (0.22, 0.38), "mid": (0.60, 0.80), "far": (1.08, 1.32)}     # metres off the bumper: inner, outer edge
SPREAD, GAP, GROUND = 68.0, 1.5, 0.02     # half angle covered by the four sensors, gap between neighbours (deg), height
ENDS = tuple((end, {"front": -1.0, "rear": 1.0}[end]) for end in PT.SENSOR_ENDS)


def _oriented(verts, normals, tris) -> Mesh:
    tris = np.asarray(tris, dtype=np.int64)
    a, b, c = (verts[tris[:, k]] for k in range(3))
    flip = np.einsum("ij,ij->i", np.cross(b - a, c - a), normals[tris[:, 0]]) < 0
    return Mesh(verts, normals, np.where(flip[:, None], tris[:, ::-1], tris))


def _loop(pts) -> np.ndarray:
    return np.stack([pts, np.roll(pts, -1, axis=0)], axis=1)


def _strip(a, b) -> list:
    """Triangles between two rows of n points stacked as [a; b]."""
    n = len(a)
    return [t for k in range(n - 1) for t in ((k, k + 1, n + k), (k + 1, n + k + 1, n + k))]


def _verts(car, parts, materials) -> np.ndarray:
    return np.vstack([p.mesh.verts for p in car.panels if p.part in parts and p.material in materials])


def _skin(car, parts, x, z, sign, reach=0.16, materials=("paint",)):
    """The skin around (x, z) at the front (sign -1) or the rear (+1), as y = f(x, z): returns at(xs, zs, lift)."""
    v = _verts(car, parts, materials)
    v = v[(sign * v[:, 1] > 0.8) & (np.hypot(v[:, 0] - x, v[:, 2] - z) < reach)]
    basis = lambda dx, dz: np.stack([np.ones_like(dx), dx, dz, dx * dx, dx * dz, dz * dz], axis=1)
    k = np.linalg.lstsq(basis(v[:, 0] - x, v[:, 2] - z), v[:, 1], rcond=None)[0]

    def at(xs, zs, lift=0.0):
        xs, zs = np.asarray(xs, dtype=np.float64), np.asarray(zs, dtype=np.float64)
        dx, dz = xs - x, zs - z
        n = np.stack([-(k[1] + 2 * k[3] * dx + k[4] * dz), np.ones_like(dx), -(k[2] + k[4] * dx + 2 * k[5] * dz)], axis=1)
        n *= sign / np.linalg.norm(n, axis=1, keepdims=True)
        return np.stack([xs, basis(dx, dz) @ k, zs], axis=1) + lift * n, n
    return at


def sensor_bands(car) -> tuple[list[Panel], list[Line]]:
    """Three bands on the ground in front of every sensor, following the bumper's outline seen from above."""
    body = _verts(car, ("body", "tailgate"), ("paint",))
    body = body[(body[:, 2] > 0.30) & (body[:, 2] < 0.80)]
    panels, lines = [], []
    for end, sign in ENDS:
        c = np.array([0.0, sign * ((sign * body[:, 1]).max() - 0.75)])
        d = body[:, :2] - c
        ang, dist = np.degrees(np.arctan2(d[:, 0], sign * d[:, 1])), np.hypot(d[:, 0], d[:, 1])   # 0 = straight out, + = left
        th = np.arange(-SPREAD, SPREAD + 0.1, 2.0)
        r = np.array([dist[np.abs(ang - t) < 1.5].max() for t in th])
        r = np.convolve(np.pad(r, 2, mode="edge"), np.ones(5) / 5, mode="valid")
        for i in (1, 2, 3, 4):                                   # sensor 1 is the leftmost
            hi = SPREAD - (i - 1) * SPREAD / 2
            t = np.linspace(hi - SPREAD / 2 + GAP, hi - GAP, 12)
            rr = np.interp(t, th, r)
            u = np.stack([np.sin(np.radians(t)), sign * np.cos(np.radians(t))], axis=1)
            for band, (d0, d1) in BANDS.items():
                rows = [np.hstack([c + (rr + dd)[:, None] * u, np.full((12, 1), GROUND)]) for dd in (d0, d1)]
                v = np.vstack(rows)
                pid = f"zone_{end}_{i}_{band}"
                panels.append(Panel(pid, pid, "zone", _oriented(v, np.tile([0.0, 0.0, 1.0], (24, 1)), _strip(*rows))))
                lines.append(Line("zone", "zone", frozenset([pid]), _loop(np.vstack([rows[0], rows[1][::-1]]))))
    return panels, lines


def place_sensors(car) -> None:
    """Each sensor's node sits on its disc and knows which way it looks (level, outwards)."""
    for end, _ in ENDS:
        for i in (1, 2, 3, 4):
            pid = f"sensor_{end}_{i}"
            meshes = [p.mesh for p in car.panels if p.part == pid]
            n = np.vstack([m.normals for m in meshes]).mean(axis=0) * np.array([1.0, 1.0, 0.0])
            car.origins[pid] = tuple(np.vstack([m.verts for m in meshes]).mean(axis=0))
            car.info[pid] = {"direction": tuple(n / np.linalg.norm(n))}


def badge(car, part: str, around, z: float, sign: float) -> tuple[list[Panel], list[Line]]:
    """The diamond on the nose or the tailgate: a chrome ring, a few millimetres proud."""
    at = _skin(car, around, 0.0, z, sign)
    shape = np.array([(0.0, 1.0), (1.0, 0.0), (0.0, -1.0), (-1.0, 0.0)])
    rows, normals = [], []
    for half_w, half_h, lift in ((0.055, 0.072, 0.002), (0.048, 0.063, 0.006), (0.034, 0.045, 0.006), (0.027, 0.036, 0.002)):
        p, n = at(shape[:, 0] * half_w, z + shape[:, 1] * half_h, lift)
        rows.append(np.vstack([p, p[:1]]))
        normals.append(np.vstack([n, n[:1]]))
    panels = []
    for k in range(3):                                           # outer bevel, face, inner bevel: flat facets
        v = np.vstack([rows[k], rows[k + 1]])
        m = _oriented(v, np.vstack([normals[k], normals[k + 1]]), _strip(rows[k], rows[k + 1]))
        panels.append(Panel(f"badge_{part}_{k}", part, "chrome", m))
    lines = [Line("badge", "detail", frozenset([part]), _loop(rows[k][:-1])) for k in (0, 3)]
    return panels, lines


def third_brake_lamp(car) -> tuple[list[Panel], list[Line]]:
    """The high stop lamp: a strip along the top of the rear glass."""
    g = _verts(car, ("tailgate",), ("glass",))
    top = g[np.abs(g[:, 0]) < 0.1][:, 2].max()
    at = _skin(car, ("tailgate",), 0.0, top - 0.06, 1.0, reach=0.22, materials=("glass",))
    xs = np.linspace(-0.13, 0.13, 9)
    rows, normals = zip(*[at(xs, np.full_like(xs, top - dz), 0.004) for dz in (0.028, 0.050)])
    m = _oriented(np.vstack(rows), np.vstack(normals), _strip(*rows))
    return [Panel("brake_high", "brake", "lens_red", m)], [Line("brake_high", "detail", frozenset(["brake"]), _loop(np.vstack([rows[0], rows[1][::-1]])))]


def defroster(car, pitch: float = 0.045) -> list[Line]:
    """The heating wires of the rear glass, as level lines."""
    segs = []
    for p in car.panels:
        if p.part == "tailgate" and p.material == "glass":
            v = p.mesh.verts
            for z in np.arange(v[:, 2].min() + 0.07, v[:, 2].max() - 0.09, pitch):
                segs.append(L.slice_mesh(v, p.mesh.tris, 2, float(z)))
    return [Line("defroster", "detail", frozenset(["tailgate"]), np.vstack([s for s in segs if len(s)]))]


def rear_wiper(car) -> tuple[list[Panel], list[Line]]:
    """The rear wiper, parked level along the bottom of the glass."""
    g = _verts(car, ("tailgate",), ("glass",))
    low = g[np.abs(g[:, 0]) < 0.3][:, 2].min()
    at = _skin(car, ("tailgate",), 0.19, low + 0.05, 1.0, reach=0.32, materials=("glass",))
    xs = np.linspace(0.0, 0.38, 9)
    rows, normals = zip(*[at(xs, np.full_like(xs, low + dz), 0.008) for dz in (0.040, 0.058)])
    m = _oriented(np.vstack(rows), np.vstack(normals), _strip(*rows))
    return [Panel("wiper_r", "tailgate", "trim", m)], [Line("wiper_r", "detail", frozenset(["tailgate"]), _loop(np.vstack([rows[0], rows[1][::-1]])))]


def aerial(car) -> tuple[list[Panel], list[Line]]:
    """The aerial at the back of the roof, raked rearwards: a thin three-sided rod."""
    roof = _verts(car, ("roof",), ("paint",))
    foot = np.array([0.0, 1.50, roof[(np.abs(roof[:, 0]) < 0.1) & (np.abs(roof[:, 1] - 1.50) < 0.08)][:, 2].max() - 0.004])
    tip = foot + np.array([0.0, 0.26, 0.27])
    ring = np.array([[0.006, 0.0, 0.0], [-0.003, 0.0052, 0.0], [-0.003, -0.0052, 0.0]])
    v = np.vstack([foot + ring, tip + ring * 0.5])
    tris = np.array([t for k in range(3) for t in ((k, (k + 1) % 3, 3 + k), ((k + 1) % 3, 3 + (k + 1) % 3, 3 + k))])
    n = np.vstack([ring, ring]) / 0.006
    return [Panel("aerial", "roof", "trim", _oriented(v, n, tris))], [Line("aerial", "detail", frozenset(["roof"]), np.stack([v[:3], v[3:]], axis=1))]


def fuel_flap(car, y: float = 1.40, z: float = 0.90) -> list[Line]:
    """The fuel filler flap, on the right rear wing only: its outline, laid on the skin."""
    t = np.linspace(0, 2 * np.pi, 28, endpoint=False)
    yy = y + 0.068 * np.sign(np.cos(t)) * np.abs(np.cos(t)) ** 0.4
    zz = z + 0.064 * np.sign(np.sin(t)) * np.abs(np.sin(t)) ** 0.4
    xx = np.full(len(t), np.nan)
    for p in car.panels:                                         # drop every point onto the triangle under it
        if p.part != "body" or p.material != "paint":
            continue
        tri = p.mesh.verts[p.mesh.tris]
        tri = tri[(tri[:, :, 0] < -0.5).all(axis=1) & (np.abs(tri[:, 0, 1] - y) < 0.2)]
        a, ab, ac = tri[:, 0], tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
        den = ab[:, 1] * ac[:, 2] - ac[:, 1] * ab[:, 2]
        for i in range(len(t)):
            dy, dz = yy[i] - a[:, 1], zz[i] - a[:, 2]
            with np.errstate(divide="ignore", invalid="ignore"):
                w1, w2 = (dy * ac[:, 2] - ac[:, 1] * dz) / den, (ab[:, 1] * dz - dy * ab[:, 2]) / den
            hit = np.flatnonzero((w1 >= -1e-9) & (w2 >= -1e-9) & (w1 + w2 <= 1 + 1e-9))
            if len(hit):
                xx[i] = a[hit[0], 0] + w1[hit[0]] * ab[hit[0], 0] + w2[hit[0]] * ac[hit[0], 0]
    if np.isnan(xx).any():
        raise ValueError("the fuel flap's outline is off the rear wing")
    return [Line("fuel_flap", "detail", frozenset(["body"]), _loop(np.stack([xx, yy, zz], axis=1)))]
