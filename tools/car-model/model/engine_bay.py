"""What is under the bonnet: a dark tub hanging from the bonnet's outline, and a stylised engine in it.

Not a copy of the real bay — the pieces a driver looks for, about where they are and about their size:
the engine under its cover (oil filler, dipstick), the gearbox beside it, battery, fuse box, air box,
coolant tank and the washer filler. Everything stays under the closed bonnet (`CLEAR`), so none of it
shows until the bonnet is up. One part, `engine_bay`; the `engine` and `battery` anchors are moved onto
what is built here.
"""

from __future__ import annotations

import numpy as np

import wire_lines as WL
from sheet import Line, Mesh, Panel

PART = "engine_bay"
FLOOR = 0.56            # the tub's bottom (z)
CLEAR = 0.035           # the least gap between a piece and the closed bonnet


# ---------------------------------------------------------------- shapes

def _face(points, normal) -> Mesh:
    """A flat polygon as a fan, facing `normal`."""
    p = np.asarray(points, dtype=np.float64)
    n = np.asarray(normal, dtype=np.float64)
    n = n / np.linalg.norm(n)
    tris = np.array([(0, k, k + 1) for k in range(1, len(p) - 1)], dtype=np.int64)
    if np.cross(p[1] - p[0], p[2] - p[0]) @ n < 0:
        tris = tris[:, ::-1]
    return Mesh(p, np.tile(n, (len(p), 1)), tris)


def _loop(points) -> np.ndarray:
    p = np.asarray(points, dtype=np.float64)
    return np.stack([p, np.roll(p, -1, axis=0)], axis=1)


def box(x0, x1, y0, y1, z0, top) -> tuple[list[Mesh], np.ndarray]:
    """An upright box without a bottom. `top` is a height, or a function z(x, y) giving a flat, tilted lid."""
    z = top if callable(top) else (lambda x, y: top)
    low = np.array([(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)])
    high = np.array([(x, y, z(x, y)) for x, y, _ in low])
    lid_n = np.cross(high[1] - high[0], high[3] - high[0])
    faces = [_face(high, lid_n * np.sign(lid_n[2]))]
    for k, n in enumerate(((0, -1, 0), (1, 0, 0), (0, 1, 0), (-1, 0, 0))):
        j = (k + 1) % 4
        faces.append(_face([low[k], low[j], high[j], high[k]], n))
    segs = np.vstack([_loop(high), _loop(low), np.stack([low, high], axis=1)])
    return faces, segs


def cylinder(x, y, r, z0, z1, n: int = 12) -> tuple[list[Mesh], np.ndarray]:
    """An upright cylinder with a lid; drawn as its two rims."""
    phi = np.linspace(0.0, 2 * np.pi, n, endpoint=False)
    ring = np.stack([np.cos(phi), np.sin(phi), np.zeros(n)], axis=1)
    low, high = np.array([x, y, z0]) + r * ring, np.array([x, y, z1]) + r * ring
    close = lambda a: np.vstack([a, a[:1]])
    verts = np.vstack([close(low), close(high)])
    tris = [t for k in range(n) for t in ((k, k + 1, n + 1 + k), (k + 1, n + 2 + k, n + 1 + k))]
    side = Mesh(verts, np.vstack([close(ring), close(ring)]), np.array(tris, dtype=np.int64))
    return [side, _face(high, (0, 0, 1))], np.vstack([_loop(high), _loop(low)])


# ---------------------------------------------------------------- the bonnet above

def _ring(strokes: list, reach: float = 0.004) -> np.ndarray:
    """One closed outline from strokes that meet end to end (two sheets draw a seam a millimetre apart)."""
    left = [np.asarray(q) for q in strokes]
    ring = left.pop(0)
    while left:
        ends = [min((np.linalg.norm(ring[-1] - q[0]), k, False), (np.linalg.norm(ring[-1] - q[-1]), k, True)) for k, q in enumerate(left)]
        gap, k, flip = min(ends)
        if gap > reach:
            raise ValueError(f"the bonnet's outline has a gap of {gap * 1000:.1f} mm")
        nxt = left.pop(k)
        ring = np.vstack([ring, (nxt[::-1] if flip else nxt)[1:]])
    if np.linalg.norm(ring[0] - ring[-1]) > reach:
        raise ValueError("the bonnet's outline does not close")
    return ring[:-1]


class Bonnet:
    """The closed bonnet as a height over the ground plan, and its outline."""

    def __init__(self, car):
        self.verts = np.vstack([p.mesh.verts for p in car.panels if p.part == "bonnet" and p.material == "paint"])
        strokes = [q for l in car.lines if {"bonnet", "body"} <= set(l.parts) for q in WL.chain(l.segs)]
        self.outline = WL.simplify(_ring(strokes), 0.001)          # (N, 3), each corner once

    def height(self, x: float, y: float) -> float:
        """The bonnet's underside over (x, y); beyond its edge, the height of the nearest part of it."""
        d = np.hypot(self.verts[:, 0] - x, self.verts[:, 1] - y)
        near = np.argsort(d)[:4]
        w = 1.0 / np.maximum(d[near], 1e-4) ** 2
        return float((self.verts[near, 2] * w).sum() / w.sum())

    def lid(self, x0, x1, y0, y1, clear: float):
        """A flat, tilted lid z(x, y) for a box under the bonnet: as high as it goes with `clear` to spare."""
        corners = np.array([(x, y) for x in (x0, x1) for y in (y0, y1)])
        z = np.array([self.height(x, y) for x, y in corners])
        k = np.linalg.lstsq(np.column_stack([np.ones(4), corners]), z, rcond=None)[0]
        sample = np.array([(x, y) for x in np.linspace(x0, x1, 7) for y in np.linspace(y0, y1, 7)])
        room = np.array([self.height(x, y) for x, y in sample]) - np.column_stack([np.ones(len(sample)), sample]) @ k
        k[0] += room.min() - clear
        return lambda x, y: float(k[0] + k[1] * x + k[2] * y)

    def flat(self, x0, x1, y0, y1, clear: float) -> float:
        """The height of a level lid for a box under the bonnet."""
        return min(self.height(x, y) for x in np.linspace(x0, x1, 7) for y in np.linspace(y0, y1, 7)) - clear


# ---------------------------------------------------------------- the tub

def _ears(points: np.ndarray) -> np.ndarray:
    """Triangles of a simple polygon given counter-clockwise in the plane (N, 2): ear clipping."""
    cross = lambda o, a, b: (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    left = list(range(len(points)))
    tris = []
    while len(left) > 3:
        for i in range(len(left)):
            a, b, c = left[i - 1], left[i], left[(i + 1) % len(left)]
            pa, pb, pc = points[a], points[b], points[c]
            if cross(pa, pb, pc) <= 1e-12:
                continue                                         # a reflex corner is no ear
            inside = any(cross(pa, pb, points[q]) >= 0 and cross(pb, pc, points[q]) >= 0 and cross(pc, pa, points[q]) >= 0
                         for q in left if q not in (a, b, c))
            if not inside:
                tris.append((a, b, c))
                del left[i]
                break
        else:
            raise ValueError("the bonnet's outline crosses itself")
    tris.append(tuple(left))
    return np.array(tris, dtype=np.int64)


def tub(bonnet: Bonnet) -> list[Mesh]:
    """Walls straight down from the bonnet's outline, and a level floor."""
    top = bonnet.outline
    area = 0.5 * np.sum(top[:, 0] * np.roll(top[:, 1], -1) - np.roll(top[:, 0], -1) * top[:, 1])
    if area < 0:
        top = top[::-1]                                          # counter-clockwise seen from above
    low = np.column_stack([top[:, :2], np.full(len(top), FLOOR)])
    n = len(top)
    nxt = np.roll(np.arange(n), -1)
    edge = top[nxt, :2] - top[:, :2]
    inward = np.column_stack([-edge[:, 1], edge[:, 0], np.zeros(n)])
    inward /= np.maximum(np.linalg.norm(inward, axis=1, keepdims=True), 1e-12)
    walls = [_face([top[k], top[nxt[k]], low[nxt[k]], low[k]], inward[k]) for k in range(n)]
    floor = Mesh(low, np.tile([0.0, 0.0, 1.0], (n, 1)), _ears(low[:, :2]))
    return [*walls, floor]


# ---------------------------------------------------------------- what is in it

def build(car) -> tuple[list[Panel], list[Line]]:
    bonnet = Bonnet(car)
    panels: list[Panel] = [Panel("bay_tub", PART, "dark", Mesh.merge(tub(bonnet), crease_deg=1.0))]
    lines: list[Line] = []
    count = iter(range(1000))

    def add(material: str, shape, role: str = "edges") -> None:
        faces, segs = shape
        name = f"bay_{next(count)}"
        panels.append(Panel(name, PART, material, Mesh.merge(faces, crease_deg=40.0)))
        lines.append(Line(name, role, frozenset([PART]), segs))

    # the engine across the car, on the passenger's side of the centre: block, then the cover lying along the bonnet
    ex0, ex1, ey0, ey1 = -0.34, 0.14, -1.70, -1.40
    block_top = bonnet.flat(ex0, ex1, ey0, ey1, 0.13)
    add("disc", box(ex0, ex1, ey0, ey1, FLOOR, block_top))
    cx0, cx1, cy0, cy1 = ex0 + 0.035, ex1 - 0.035, ey0 + 0.03, ey1 - 0.02
    cover = bonnet.lid(cx0, cx1, cy0, cy1, 0.065)
    add("trim", box(cx0, cx1, cy0, cy1, block_top, cover))
    ribs = [np.array([[(x, cy0 + 0.035, cover(x, cy0 + 0.035)), (x, cy1 - 0.035, cover(x, cy1 - 0.035))]])
            for x in np.linspace(cx0 + 0.13, cx1 - 0.05, 4)]
    lines.append(Line("bay_ribs", "detail", frozenset([PART]), np.vstack(ribs)))
    ox, oy = cx0 + 0.065, cy0 + 0.075                                         # the oil filler, on the cover
    add("lens_amber", cylinder(ox, oy, 0.032, cover(ox, oy) - 0.004, cover(ox, oy) + 0.022), "detail")
    add("lens_amber", cylinder(ex1 - 0.05, ey0 - 0.022, 0.013, FLOOR, block_top + 0.03, n=8), "detail")     # the dipstick

    # the gearbox, on the driver's side of the engine and lower
    add("disc", box(ex1, 0.37, -1.63, -1.42, FLOOR, block_top - 0.05))

    # the battery, behind the driver's-side headlight, with its two posts
    bx0, bx1, by0, by1 = 0.38, 0.61, -1.42, -1.25
    battery_top = bonnet.flat(bx0, bx1, by0, by1, 0.085)
    add("trim", box(bx0, bx1, by0, by1, FLOOR, battery_top))
    for x in (bx0 + 0.045, bx1 - 0.045):
        add("chrome", cylinder(x, by0 + 0.04, 0.014, battery_top, battery_top + 0.022, n=8), "detail")

    # the fuse and relay box in front of it, and the washer filler by the wing
    fx0, fx1, fy0, fy1 = 0.44, 0.60, -1.57, -1.455
    add("trim", box(fx0, fx1, fy0, fy1, FLOOR, bonnet.lid(fx0, fx1, fy0, fy1, 0.07)))
    wx, wy = 0.455, -1.63
    washer_top = bonnet.flat(wx - 0.03, wx + 0.03, wy - 0.03, wy + 0.03, 0.05)
    add("lens_indicator", cylinder(wx, wy, 0.028, FLOOR, washer_top), "detail")

    # the passenger's side: the air box at the back with its duct to the engine, the coolant tank in front
    ax0, ax1, ay0, ay1 = -0.61, -0.39, -1.44, -1.26
    add("trim", box(ax0, ax1, ay0, ay1, FLOOR, bonnet.lid(ax0, ax1, ay0, ay1, 0.07)))
    add("trim", box(ax1, cx0 + 0.02, -1.43, -1.37, block_top - 0.02, block_top + 0.035))
    tx0, tx1, ty0, ty1 = -0.57, -0.42, -1.585, -1.475
    tank_top = bonnet.flat(tx0, tx1, ty0, ty1, 0.09)
    add("plate", box(tx0, tx1, ty0, ty1, FLOOR, tank_top))
    add("trim", cylinder(tx0 + 0.05, (ty0 + ty1) / 2, 0.026, tank_top, tank_top + 0.025), "detail")

    for p in panels[1:]:                                         # nothing may reach the closed bonnet
        room = min(bonnet.height(x, y) - z for x, y, z in p.mesh.verts)
        if room < CLEAR - 1e-6:
            raise ValueError(f"{p.name} ({p.material}) comes within {room * 1000:.0f} mm of the bonnet (needs {CLEAR * 1000:.0f})")
    engine_at = ((cx0 + cx1) / 2, (cy0 + cy1) / 2)
    car.origins["engine"] = (*engine_at, cover(*engine_at))
    car.origins["battery"] = ((bx0 + bx1) / 2, (by0 + by1) / 2, battery_top)
    return panels, lines
