"""Every authored coordinate of the car: the curves drawn on each sheet, and the region seeds.

Coordinates were read off the base's charts (tools/trace.py) and the reference photos. Only the
car's LEFT half is drawn (+X); the build mirrors it.

The shell is four sheets, split by the planes y = YF and y = YR and by the `flank_top` line:

  side       (y, z)             flank between the planes: wing, doors, side glass, sill
  top        (x, y)             between the planes, above flank_top: bonnet, cowl, windscreen, roof
  oct_front  seen from the upper front corner    everything ahead of YF
  oct_rear   seen from the upper rear corner     everything behind YR

The boundaries between sheets are 3D polylines that both neighbours import as a `seam`, so they
share those vertices exactly. A curve may be drawn on whichever chart shows it best (`front`, `rear`,
`nose`, ...) and is then carried onto the sheet that builds it (`carry`).

A point `(u, v)` is smooth; `(u, v, r)` is a corner with fillet radius r (see curves.path).
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np

import curves as K
import spec as S
from sheet import Sheet

SMOOTH = 0.020                      # first-pass skin smoothing, metres (about half the vertex spacing)
# Fairing reach per sheet, metres along (u, v) of its chart: long along the way the panels sweep
# (the length of the car on the flank and on top, around the corner on the bumpers), short across it.
FAIR = {"side": (0.10, 0.03), "top": (0.03, 0.08), "oct_front": (0.08, 0.05), "oct_rear": (0.08, 0.05)}
LATTICE = 0.04                      # vertex spacing on the surface, metres
ARCH_R = 0.384
FY, RY = S.AXLE_FRONT_Y, S.AXLE_REAR_Y
YF, YR = -1.52, 1.50                # the planes that split the sheets
Z_FRONT, Z_REAR, Z_SILL = 0.275, 0.42, 0.245

P = K.path
# bonnet: leading edge from the centre, round the headlight, back along the wing to the cowl (nose chart)
BONNET_EDGE = P([(-0.02, -0.615, 0), (0.30, -0.607), (0.44, -0.594), (0.50, -0.565, 0.03), (0.555, -0.42),
                 (0.60, -0.30), (0.635, -0.17), (0.655, -0.11), (0.668, -0.055, 0)])
SHEETS = ("side", "top", "oct_front", "oct_rear")
AUTHORED: dict[str, list] = {}      # chart name -> [(kind, name, uv)] for curves drawn on a non-sheet chart


def _meet(s, d, uv) -> np.ndarray:
    """Where the sight lines of chart `s` through `uv` meet the surface of chart `d`: 3D points, NaN where they miss.

    Only the drawing plane of `s` is used, not its depth: a curve drawn over a grille or a recess
    lands on the (smooth) skin of `d` all the same.
    """
    uv = np.asarray(uv, dtype=np.float64)
    h = s.height_at(uv)
    h = np.where(np.isfinite(h), h, np.nanmedian(h) if np.isfinite(h).any() else 0.0)
    x = s.point(uv, h)
    alive = np.ones(len(x), dtype=bool)
    for _ in range(12):
        at = d.uv_of(x[alive])
        gap = d.height_at(at) - (x[alive] - d.origin) @ d.direction
        n = d.normal(at)                                           # step to the tangent plane under the point
        along = n @ s.direction
        along = np.where(np.abs(along) < 0.15, np.sign(along + 1e-9) * 0.15, along)
        step = gap * (n @ d.direction) / along
        ok = np.isfinite(step)
        idx = np.flatnonzero(alive)
        x[idx[ok]] += step[ok][:, None] * s.direction
        alive[idx[~ok]] = False
        if not alive.any():
            break
    x[~alive] = np.nan
    return x


def _carry(s, d, uv, name: str = "", strict: bool = True) -> np.ndarray:
    """A curve drawn on chart `s`, as (u, v) on chart `d` (see `_meet`). Not `strict`: only the points that land."""
    uv = np.asarray(uv, dtype=np.float64)
    uv = K.resample(uv, 0.01) if len(uv) > 1 else uv
    x = _meet(s, d, uv)
    bad = ~np.isfinite(x[:, 0])
    if bad.any() and strict:
        at = uv[np.flatnonzero(bad)[0]]
        raise ValueError(f"curve '{name}' drawn on '{s.name}' leaves the surface of '{d.name}' "
                         f"(at u={at[0]:.3f}, v={at[1]:.3f})")
    return d.uv_of(x[~bad])


def carry(charts, src: str, dst: str, uv, name: str = "") -> np.ndarray:
    """A curve drawn on chart `src`, as (u, v) on chart `dst`."""
    uv = np.asarray(uv, dtype=np.float64)
    AUTHORED.setdefault(src, []).append(("cut", name, uv))
    return _carry(charts[src], charts[dst], uv, name)


def _insert_y(sheet: Sheet, name: str, y: float) -> int:
    """Give a side-sheet curve a vertex exactly at u == y; returns its index."""
    c = next(c for c in sheet.curves if c.name == name)
    for i, (a, b) in enumerate(zip(c.uv[:-1], c.uv[1:])):
        if (a[0] - y) * (b[0] - y) <= 0 and a[0] != b[0]:
            if abs(a[0] - y) < 1e-9:
                return i
            if abs(b[0] - y) < 1e-9:
                return i + 1
            t = (y - a[0]) / (b[0] - a[0])
            c.uv = np.vstack([c.uv[:i + 1], [[y, a[1] + t * (b[1] - a[1])]], c.uv[i + 1:]])
            return i + 1
    raise ValueError(f"curve '{name}' does not reach y = {y}")


def _line(a, b, step=0.02) -> np.ndarray:
    a, b = np.asarray(a, float), np.asarray(b, float)
    n = max(1, int(np.ceil(np.linalg.norm(b - a) / step)))
    return a + (b - a) * (np.arange(n + 1) / n)[:, None]


def _both(half) -> np.ndarray:
    """A polygon drawn as its +x half on an (x, .) chart, completed with its mirror image."""
    half = np.asarray(half, dtype=np.float64)
    half = half[half[:, 0] >= 0]
    return np.vstack([half, half[::-1] * np.array([-1.0, 1.0])])


def _inset_half(half, d: float) -> np.ndarray:
    """The inset of an outline drawn as its +x half (see `_both`), again as a half that starts and ends just past the centre."""
    half = np.asarray(half, dtype=np.float64)
    n = int((half[:, 0] >= 0).sum())
    q = K.inset(_both(half), d)[:n]
    return np.vstack([(-0.02, q[0, 1]), q, (-0.02, q[-1, 1])])


def relief(s, name: str, outline, face, part: str, material: str, lift: float, role: str = "detail", closed: bool = True,
           chart=None) -> None:
    """Something that stands off the skin (lift > 0) or is sunk into it (lift < 0).

    `outline` is its foot, drawn on the skin; `face` is the outline of the part that is fully
    raised, a little inside the foot: the wall slopes between the two. Both are (u, v) on the sheet.
    """
    outline, face = np.asarray(outline, dtype=np.float64), np.asarray(face, dtype=np.float64)
    s.cut(name, outline, closed=closed, role=role)
    s.feature(name + "_face", face, closed=closed, role="none")
    core = face[:-1] if closed else face
    s.region(name, core.mean(axis=0), part, material, chart, lift=lift, foot=(name,))


def sensor(s, name: str, centre_uv, part: str, on: float = 0.0) -> None:
    """A parking sensor: a 22 mm disc, a hair proud of what it is set in (`on`: how far that stands off the skin)."""
    c = np.asarray(centre_uv, dtype=np.float64)
    if not on:
        relief(s, name, K.arc(c, 0.011, 0, 360), K.arc(c, 0.008, 0, 360), part, "sensor", 0.0015)
        return
    s.cut(name, K.arc(c, 0.011, 0, 360), closed=True, role="detail")          # inside a relief: it moves as a whole
    s.region(name, c, part, "sensor", lift=on + 0.0015)


def _rect(u0, u1, v0, v1) -> np.ndarray:
    return np.array([(u0, v0), (u1, v0), (u1, v1), (u0, v1), (u0, v0)], dtype=np.float64)


SIDE_GLASS = {
    "f_quarter": [(-0.775, 1.176, 0.015), (-0.565, 1.298, 0.015), (-0.585, 1.006, 0.010), (-0.748, 1.004, 0.010)],
    "f_door": [(-0.535, 1.302, 0.02), (-0.40, 1.370), (-0.20, 1.440), (0.00, 1.478), (0.12, 1.491), (0.238, 1.495, 0.02),
               (0.128, 1.016, 0.02), (-0.555, 1.004, 0.012)],
    "r_door": [(0.390, 1.490, 0.02), (0.60, 1.470), (0.905, 1.446, 0.012), (0.895, 1.052, 0.012), (0.345, 1.030, 0.02)],
    "r_fixed": [(0.940, 1.441, 0.012), (1.135, 1.425, 0.012), (1.140, 1.060, 0.012), (0.930, 1.055, 0.012)],
    "r_quarter": [(1.212, 1.420, 0.015), (1.40, 1.385), (1.455, 1.362), (1.487, 1.31), (1.488, 1.25), (1.468, 1.18),
                  (1.42, 1.12), (1.35, 1.082), (1.28, 1.064), (1.212, 1.058, 0.012)],
}
MOULDING_F = P([(-0.790, 0.518, 0.026), (0.203, 0.522, 0.006), (0.203, 0.582, 0.006), (-0.790, 0.578, 0.026)], closed=True)
MOULDING_R = P([(0.217, 0.522, 0.006), (0.760, 0.545, 0.028), (0.760, 0.602, 0.028), (0.217, 0.582, 0.006)], closed=True)
HANDLE_F = P([(-0.108, 0.862, 0.02), (0.135, 0.862, 0.02), (0.135, 0.905, 0.02), (-0.108, 0.905, 0.02)], closed=True)
HANDLE_R = P([(0.855, 0.875, 0.02), (1.100, 0.875, 0.02), (1.100, 0.918, 0.02), (0.855, 0.918, 0.02)], closed=True)
# the two slots beside the badge: tall at the headlight's tip, tapering towards the badge
GRILLE_UPPER = P([(0.115, 0.686, 0.008), (0.415, 0.668, 0.012), (0.415, 0.748, 0.012), (0.115, 0.708, 0.008)], closed=True)
GRILLE_SLATS = ([(0.150, 0.6955), (0.400, 0.6970)], [(0.150, 0.7011), (0.400, 0.7180)])
# the lower intake: across the bumper, taller at its ends where the fog lamps sit inside it
INTAKE = P([(-0.02, 0.448, 0), (0.42, 0.446, 0.03), (0.50, 0.474, 0.03), (0.655, 0.478, 0.03), (0.672, 0.36, 0.03),
            (0.50, 0.335), (-0.02, 0.327, 0)])
INTAKE_DEPTH = 0.035
BUMPER_BAND = (0.545, 0.655, 0.006)            # the rear bumper's sensor band: from z, to z, how proud it stands
# the headlight runs back over the wing: this part of it is drawn from above (top chart), beside the bonnet's edge
HEADLIGHT_LOBE = [(0.585, -1.52), (0.605, -1.465), (0.635, -1.428, 0.03), (0.685, -1.442, 0.03), (0.710, -1.49), (0.716, -1.52)]
COWL = [(0, -1.118), (0.3, -1.103), (0.5, -1.068), (0.645, -1.0), (0.668, -1.15), (0.55, -1.27), (0.40, -1.37),
        (0.20, -1.445), (0, -1.462)]
ROOF = [(0, -0.36), (0.3, -0.34), (0.5, -0.305), (0.55, -0.25), (0.52, 0.0), (0.50, 0.5), (0.50, 1.0), (0.515, 1.4),
        (0.53, 1.50), (0, 1.50)]

# What stands proud of the skin (or is sunk into it) and must not shape it: sheet chart -> [(drawn on, polygon, grow)].
# The skin is bridged smoothly across each of these; the item itself is drawn as a line or built as its own piece.
HOLES = {
    "side": [("side", MOULDING_F, 0.02), ("side", MOULDING_R, 0.02),
             ("side", _rect(-0.14, 0.165, 0.835, 0.945), 0.0), ("side", _rect(0.83, 1.125, 0.845, 0.955), 0.0),  # handle cups
             ("side", K.arc((-0.65, 0.93), 0.06, 0, 360), 0.0),                                   # door-mirror foot
             ("side", P([(1.305, 0.97), (1.43, 0.97), (1.42, 0.85), (1.375, 0.81), (1.335, 0.82), (1.31, 0.88)],
                        closed=True), 0.0)],                                                      # fuel flap
    "top": [("top", _both(COWL), 0.0), ("top", K.arc((0.0, 1.40), 0.06, 0, 360), 0.0)],           # wipers + vents, aerial
    "oct_front": [("front", K.arc((0.0, 0.74), 0.07, 0, 360), 0.0), ("front", GRILLE_UPPER, 0.012),
                  ("front", GRILLE_UPPER * np.array([-1.0, 1.0]), 0.012),
                  ("front", _rect(-0.52, 0.52, 0.315, 0.628), 0.0),           # plate plinth, lower intake, the groove above
                  ("front", K.arc((0.57, 0.41), 0.068, 0, 360), 0.0), ("front", K.arc((-0.57, 0.41), 0.068, 0, 360), 0.0)],  # fog lamp cups
    "oct_rear": [("rear", _rect(-0.66, 0.66, 0.575, 0.905), 0.0),             # plate recess and the sculpting beside it
                 ("rear", _rect(-0.17, 0.17, 0.895, 1.00), 0.0), ("rear", K.arc((0.0, 1.03), 0.065, 0, 360), 0.0)],  # handle, badge
}


def _arch_zone(chart) -> np.ndarray:
    """Samples at the wheel-arch lips: dropped, so the skin runs clean up to the arch line."""
    us, vs = chart.grid()
    uv = np.stack(np.meshgrid(us, vs, indexing="ij"), axis=-1).reshape(-1, 2)
    p = chart.point(uv, chart.height.ravel())
    with np.errstate(invalid="ignore"):
        near = (np.hypot(p[:, 1] - FY, p[:, 2] - 0.30) < ARCH_R + 0.012) | (np.hypot(p[:, 1] - RY, p[:, 2] - 0.30) < ARCH_R + 0.012)
        return near.reshape(chart.height.shape)       # whatever shows through the opening goes too


FRAME = 0.010                       # width of the black frame around a side window
GAP = 0.008                         # half width of the band bridged along every shut line and outline


def prepare(raw: dict, base: dict, gaps: dict | None = None) -> dict:
    """The skin each sheet builds on: the sampled shape without its add-ons, smoothed.

    `gaps`: sheet chart -> the polylines drawn on it. The skin is bridged across each (a shut line is a
    groove in the sampled shape), so panels meet on one clean surface and the gap is only a drawn line.
    """
    out = {}
    shoulder = raw["shoulder"].faired(0.10, 0.03)
    for dst in SHEETS:
        c = raw[dst]
        rough = c.smoothed(0.03)                                   # good enough to place the hole outlines
        if dst in ("top", "side"):
            c = _seen_better(c, rough, shoulder)
            rough = c.smoothed(0.03)
        own = np.zeros(c.height.shape, dtype=bool)
        foreign: dict = {}
        for src, poly, grow in HOLES[dst]:
            if src == dst:
                own |= c.poly_mask(poly, grow)
            else:
                foreign.setdefault(src, []).append((poly, grow))
        height = c.height.copy()
        us, vs = c.grid()
        for src, items in foreign.items():
            # bridge the patch where it is seen head-on (and symmetric), then look at the result from this chart
            sc = raw[src]
            patch = sc.with_holes(sum(sc.poly_mask(poly, grow) for poly, grow in items) > 0)
            seen = np.zeros(c.height.shape, dtype=bool)
            for poly, grow in items:
                uv = _carry(base[src], rough, poly, "a hole outline", strict=False)
                if len(uv) >= 3:
                    seen |= c.poly_mask(uv, grow)
            iu, iv = np.nonzero(seen)
            x = _meet(rough, patch, np.stack([us[iu], vs[iv]], axis=1))
            hit = np.isfinite(x[:, 0])
            height[iu[hit], iv[hit]] = (x[hit] - c.origin) @ c.direction
        c = replace(c, height=height)
        gap = np.zeros(c.height.shape, dtype=bool)
        for uv in (gaps or {}).get(dst, []):
            gap |= c.line_mask(uv, GAP)
        c = c.with_holes(own | gap)
        out[dst] = c.with_holes(_arch_zone(c), fill=False).faired(*FAIR[dst])
    return out


def _seen_better(c, rough, other, z_min: float = 1.02, y_span=(-1.05, 1.62)):
    """Chart `c` with the part of the cabin it sees edge-on (the roof rails, the pillars) taken from chart `other`.

    A height field is poor where the surface runs nearly along its sight lines: one grid step covers
    centimetres of surface. There, if `other` (already faired) looks at the surface more squarely, its
    surface is used instead, blended in as the view gets steeper.
    """
    us, vs = c.grid()
    uu, vv = np.meshgrid(us, vs, indexing="ij")
    uv = np.stack([uu.ravel(), vv.ravel()], axis=1)
    h = rough.height_at(uv)
    ok = np.isfinite(h)
    n = rough.normal(uv[ok])
    own, oth = n @ c.direction, n @ other.direction
    p = rough.point(uv[ok], h[ok])
    w = np.clip((0.82 - own) / 0.20, 0.0, 1.0)
    w = w * w * (3 - 2 * w)
    w[(oth <= own) | (p[:, 2] < z_min) | (p[:, 1] < y_span[0]) | (p[:, 1] > y_span[1]) | ~np.isfinite(own)] = 0.0
    idx = np.flatnonzero(ok)[w > 0]
    x = _meet(rough, other, uv[idx])
    hit = np.isfinite(x[:, 0])
    flat = c.height.copy().ravel()
    wk = w[w > 0][hit]
    flat[idx[hit]] = wk * ((x[hit] - c.origin) @ c.direction) + (1 - wk) * flat[idx[hit]]
    return replace(c, height=flat.reshape(c.height.shape))


def pane(raw_chart, poly, degree: int = 3, shrink: float = 0.012):
    """A smooth surface of its own for a glass or a lens, fitted to the samples inside its outline."""
    return raw_chart.fitted(raw_chart.poly_mask(poly, -shrink), degree)


def pane_via(head, c, raw_c, poly, degree: int = 3, shrink: float = 0.015, minus=None):
    """A pane for a region of a corner sheet that straddles the centre line.

    Fitted where it is seen head-on (chart `head`, whose u is the car's x) so that it is symmetric,
    then looked at from the sheet's chart `c`. `poly` (and `minus`, a polygon to leave out) are (u, v) on `c`.
    """
    def on_head(q):
        return _carry(c, head, q, "a pane outline", strict=False)

    mask = head.poly_mask(on_head(poly), -shrink)
    if minus is not None:
        mask &= ~head.poly_mask(on_head(minus), shrink)
    fit = head.fitted(mask, degree, even_u=True)
    us, vs = raw_c.grid()
    iu, iv = np.nonzero(raw_c.poly_mask(poly, 0.03))
    x = _meet(c, fit, np.stack([us[iu], vs[iv]], axis=1))
    h = np.full(raw_c.height.shape, np.nan)
    h[iu, iv] = (x - raw_c.origin) @ raw_c.direction
    return replace(raw_c, height=h)


def _mirrored_outline(chart, half_uv) -> np.ndarray:
    """A half outline drawn on a corner chart, closed with its mirror image (through 3D)."""
    half_uv = K.resample(np.asarray(half_uv, dtype=np.float64), 0.01)
    p = chart.point(half_uv, chart.height_at(half_uv))
    p = p[np.isfinite(p[:, 0]) & (p[:, 0] >= 0)]
    return chart.uv_of(np.vstack([p, p[::-1] * np.array([-1.0, 1.0, 1.0])]))


# ------------------------------------------------------------------------------------------ side
def side_sheet(charts, raw) -> Sheet:
    s = Sheet(charts["side"], "side", lattice=LATTICE)

    s.cut("arch_front", K.arc((FY, 0.30), ARCH_R, -12, 186.5))
    s.cut("arch_rear", K.arc((RY, 0.30), ARCH_R, 14, 190))
    s.cut("sill_bottom", [(-0.95, Z_SILL), (1.10, Z_SILL)])
    # upper limit: bonnet edge on the wing, A-pillar joint, then the door-frame top gap
    s.cut("flank_top", P([(-1.63, 0.832, 0), (-1.50, 0.858), (-1.30, 0.905), (-1.15, 0.94), (-1.06, 0.957, 0.01),
                          (-0.95, 1.045), (-0.842, 1.137, 0.02), (-0.76, 1.215), (-0.68, 1.275), (-0.56, 1.335),
                          (-0.40, 1.405), (-0.20, 1.474), (0.00, 1.512), (0.15, 1.526), (0.33, 1.530), (0.60, 1.508),
                          (0.92, 1.482), (1.18, 1.460), (1.30, 1.445), (1.45, 1.412), (1.57, 1.375, 0)]))

    # ---- doors
    s.cut("door_f_front", P([(-0.838, 1.17, 0), (-0.850, 1.00), (-0.850, 0.85), (-0.838, 0.62), (-0.800, 0.42),
                             (-0.762, 0.318, 0.04), (-0.60, 0.295, 0)]))
    s.cut("door_bottom", P([(-0.62, 0.295, 0), (0.20, 0.297), (0.60, 0.302), (0.68, 0.312), (0.75, 0.355), (0.82, 0.44),
                            (0.90, 0.56), (1.00, 0.715), (1.08, 0.845), (1.15, 0.945), (1.186, 1.01), (1.190, 1.06),
                            (1.185, 1.20), (1.180, 1.50, 0)]))
    s.cut("door_seam", P([(0.21, 0.26, 0), (0.21, 0.80), (0.212, 0.92), (0.236, 1.02), (0.30, 1.35), (0.338, 1.56, 0)]))

    # ---- glass: every pane and pillar cover of the side lies on one smooth surface
    band = raw["side"].fitted(sum(raw["side"].poly_mask(P(g, closed=True), -0.015) for g in SIDE_GLASS.values()) > 0, 4)

    def glass(name, part, seed, pts):
        outline = P(pts, closed=True)
        s.cut(name, outline, closed=True)
        s.cut(name + "_pane", K.inset(outline, FRAME), closed=True, role="detail")     # the black frame around the pane
        ring = K.inset(outline, FRAME / 2)[:-1]
        s.region(name + "_frame", ring[::max(1, len(ring) // 24)], part, "trim", band)
        s.region(name, seed, part, "glass", band)

    glass("glass_f_quarter", "door_fl", (-0.68, 1.10), SIDE_GLASS["f_quarter"])
    glass("glass_f_door", "door_fl", (-0.20, 1.20), SIDE_GLASS["f_door"])
    glass("glass_r_door", "door_rl", (0.60, 1.25), SIDE_GLASS["r_door"])
    glass("glass_r_fixed", "door_rl", (1.04, 1.25), SIDE_GLASS["r_fixed"])
    glass("glass_r_quarter", "body", (1.33, 1.25), SIDE_GLASS["r_quarter"])
    # black pillar covers on the doors, between the glasses
    # (each starts and ends inside a glass, so it is sure to cross the rounded corners)
    s.cut("pillar_f_low", [(0.09, 1.030), (0.25, 1.012)], role="none")
    s.cut("pillar_f_top", [(0.19, 1.470), (0.345, 1.492)], role="none")
    s.cut("pillar_r_low", [(0.22, 1.022), (0.38, 1.045)], role="none")
    s.cut("pillar_r_top", [(0.31, 1.492), (0.42, 1.470)], role="none")
    s.cut("divider_r_low", [(0.87, 1.070), (0.955, 1.075)], role="none")
    s.cut("divider_r_top", [(0.88, 1.425), (0.965, 1.420)], role="none")

    # ---- drawn only
    relief(s, "moulding_f", MOULDING_F, K.inset(MOULDING_F, 0.009), "door_fl", "paint", 0.010, role="edges")
    relief(s, "moulding_r", MOULDING_R, K.inset(MOULDING_R, 0.009), "door_rl", "paint", 0.010, role="edges")
    relief(s, "handle_f", HANDLE_F, K.inset(HANDLE_F, 0.010), "door_fl", "paint", 0.016)
    relief(s, "handle_r", HANDLE_R, K.inset(HANDLE_R, 0.010), "door_rl", "paint", 0.016)

    # ---- regions
    s.region("flank_l", (-1.30, 0.80), "body", "paint")      # wing, sill and rear quarter are one pressing here
    s.region("door_fl", (-0.30, 0.70), "door_fl", "paint")
    s.region("door_rl", (0.60, 0.70), "door_rl", "paint")
    s.region("pillar_f", (0.22, 1.25), "door_fl", "trim", band)
    s.region("pillar_r", (0.33, 1.25), "door_rl", "trim", band)
    s.region("divider_r", (0.918, 1.25), "door_rl", "trim", band)
    return s


# --------------------------------------------------------------------------------------- the lot
def build_sheets(raw) -> dict:
    """All sheets (by chart name), with the seams they share. `raw`: the charts as sampled."""
    base = {k: c.smoothed(0.006) for k, c in raw.items()}          # for carrying curves between charts
    rough = {k: raw[k].with_holes(_arch_zone(raw[k]), fill=False).smoothed(SMOOTH) for k in SHEETS}
    first = _sheets_on({**base, **rough}, raw)                     # a first pass, to learn where the lines run
    gaps = {k: [c.uv for c in sh.curves if c.kind != "seam" and c.role != "none"] for k, sh in first.items()}
    return _sheets_on({**base, **prepare(raw, base, gaps)}, raw)


def _sheets_on(charts, raw) -> dict:
    AUTHORED.clear()
    side = side_sheet(charts, raw)
    sc, tc = charts["side"], charts["top"]

    # corners on the two planes: flank_top (C) and the arches (A)
    seam3 = {}
    ends = {}
    for tag, y, arch in (("f", YF, "arch_front"), ("r", YR, "arch_rear")):
        ic, ia = _insert_y(side, "flank_top", y), _insert_y(side, arch, y)
        ends[tag] = (ic, ia)
    (icf, iaf), (icr, iar) = ends["f"], ends["r"]
    icr = _insert_y(side, "flank_top", YR)                       # indices shift after the first insert
    icf = _insert_y(side, "flank_top", YF)
    ft, ft_n = side.lifted("flank_top")
    af, af_n = side.lifted("arch_front")
    ar, ar_n = side.lifted("arch_rear")
    cuv = {c.name: c.uv for c in side.curves}
    for tag, y, ic, arch, ia in (("f", YF, icf, "arch_front", iaf), ("r", YR, icr, "arch_rear", iar)):
        uv = _line(cuv[arch][ia], cuv["flank_top"][ic])
        seam3["flank_" + tag] = (sc.lift(uv, what=f"flank seam {tag}"), sc.normal(uv))
        corner = seam3["flank_" + tag][0][-1]
        uv = _line((0.0, y), (corner[0], y))
        pts, nrm = tc.lift(uv, what=f"top seam {tag}"), tc.normal(uv)
        pts[0, 0] = 0.0
        pts[-1], nrm[-1] = corner, seam3["flank_" + tag][1][-1]
        seam3["top_" + tag] = (pts, nrm)
    side.seam("flank_f", *seam3["flank_f"], role="none")
    side.seam("flank_r", *seam3["flank_r"], role="none")

    lo, hi = sorted((icf, icr))
    top = top_sheet(charts, raw, seam3, (ft[lo:hi + 1], ft_n[lo:hi + 1]))
    front = front_sheet(charts, raw, seam3, (af[iaf:], af_n[iaf:]))
    rear = rear_sheet(charts, raw, seam3, (ft[hi:], ft_n[hi:]), (ar[:iar + 1], ar_n[:iar + 1]))
    return {"side": side, "top": top, "oct_front": front, "oct_rear": rear}


# ------------------------------------------------------------------------------------------- top
def top_sheet(charts, raw, seam3, flank_top) -> Sheet:
    s = Sheet(charts["top"], "top", lattice=LATTICE)
    s.cut("centre", [(0.0, YF), (0.0, YR)], role="none")
    s.seam("flank_top", *flank_top)
    s.seam("top_f", *seam3["top_f"], role="none")
    s.seam("top_r", *seam3["top_r"], role="none")

    screen = P([(-0.02, -0.372, 0), (0.30, -0.352), (0.50, -0.318), (0.585, -0.292, 0.035), (0.625, -0.60),
                (0.662, -0.985, 0.05), (0.50, -1.075), (0.30, -1.11), (-0.02, -1.125, 0)])
    s.cut("windscreen", screen)
    s.cut("bonnet_rear", P([(-0.02, -1.462, 0), (0.20, -1.445), (0.40, -1.37), (0.55, -1.27), (0.66, -1.15),
                            (0.69, -1.12, 0)]))
    s.cut("bonnet_edge", carry(charts, "nose", "top", BONNET_EDGE, "bonnet_edge"))
    s.cut("cowl_side", [(0.630, -0.94), (0.650, -0.99), (0.668, -1.16)])
    rail = P([(0.560, -0.34, 0), (0.525, 0.0), (0.503, 0.5), (0.503, 1.0), (0.520, 1.4), (0.535, 1.53, 0)])
    s.cut("roof_rail", rail)
    # the roof turns down into the door frame within a few centimetres: rows of vertices along the bend,
    # closer together than the lattice, so that it is not cut off in scallops
    for k, dx in enumerate((-0.022, 0.022, 0.044, 0.066, 0.088)):
        s.feature(f"roof_bend_{k}", rail[2:-2] + np.array([dx, 0.0]), role="none")

    s.region("roof", (0.20, 0.50), "roof", "paint")
    s.region("windscreen", (0.20, -0.70), "glass_windscreen", "glass", raw["top"].fitted(raw["top"].poly_mask(_both(screen), -0.02), 4, even_u=True))
    s.region("cowl", (0.20, -1.25), "body", "trim")
    s.region("bonnet", (0.45, -1.42), "bonnet", "paint")
    s.region("rail_l", (0.56, 0.60), "body", "paint")
    (x0, y0), (x1, y1) = HEADLIGHT_LOBE[0], HEADLIGHT_LOBE[-1]
    s.cut("headlight", P([(x0 - 0.008, y0 - 0.04, 0), *HEADLIGHT_LOBE, (x1 - 0.002, y1 - 0.04, 0)]))
    s.region("position_t", (0.65, -1.485), "position", "lens")
    return s


# ----------------------------------------------------------------------------------------- front
def _centre(chart, keep) -> tuple[np.ndarray, np.ndarray]:
    """The x = 0 profile on an oct chart, ordered bottom to top, where `keep(points)` holds."""
    uv = chart.level(lambda p: p[:, 0], 0.0, along="v")
    uv = K.simplify(uv, 5e-4)
    pts = chart.point(uv, chart.height_at(uv))
    ok = keep(pts)
    uv, pts = uv[ok], pts[ok]
    pts[:, 0] = 0.0
    return pts, chart.normal(uv) * np.array([0.0, 1.0, 1.0])


def front_sheet(charts, raw, seam3, arch) -> Sheet:
    c = charts["oct_front"]
    s = Sheet(c, "oct_front", lattice=LATTICE)
    f0, f0n = seam3["top_f"][0][0], seam3["top_f"][1][0]
    pts, nrm = _centre(c, lambda p: p[:, 1] < YF - 0.012)
    s.seam("centre", np.vstack([pts, f0]), np.vstack([nrm, f0n]), role="none")
    s.seam("top_f", *seam3["top_f"], role="none")
    s.seam("flank_f", *seam3["flank_f"], role="none")
    s.seam("arch_front", *arch)
    bottom = c.level(lambda p: p[:, 2], Z_FRONT, along="u")
    s.cut("bottom", K.simplify(bottom, 1e-3))

    def fr(name, uv):
        return carry(charts, "front", "oct_front", uv, name)

    def no(name, uv):
        return carry(charts, "nose", "oct_front", uv, name)

    s.cut("bonnet_edge", no("bonnet_edge", BONNET_EDGE))
    # its upper edge runs along the bonnet's, a few centimetres below it
    def over_seam(top_uv):
        """Points drawn from above, here; the last is on the seam to the top sheet, and the line runs on a little past it."""
        q = carry(charts, "top", "oct_front", [p[:2] for p in top_uv], "headlight")
        return np.vstack([q, q[-1] + 0.05 * (q[-1] - q[-2]) / np.linalg.norm(q[-1] - q[-2])])

    # it does not end on this sheet: its upper lobe is on the top sheet (HEADLIGHT_LOBE), so the outline is open here
    lamp = np.vstack([over_seam([(0.708, -1.60), (0.712, -1.56), HEADLIGHT_LOBE[-1]])[::-1],
                      P([(-0.592, -0.30), (-0.61, -0.39), (-0.655, -0.452), (-0.75, -0.468), (-0.87, -0.455), (-0.96, -0.41),
                         (-1.0, -0.375), (-0.995, -0.345), (-0.93, -0.30), (-0.85, -0.225), (-0.78, -0.172)]),
                      over_seam([(0.566, -1.60), (0.578, -1.56), HEADLIGHT_LOBE[0]])])
    s.cut("headlight", lamp)
    relief(s, "grille_upper", fr("grille_upper", GRILLE_UPPER), fr("grille_upper", K.inset(GRILLE_UPPER, 0.006)),
           "body", "dark", -0.022, role="edges")
    for k, slat in enumerate(GRILLE_SLATS):
        s.feature(f"grille_slat_{k}", fr("grille_slat", slat))
    relief(s, "intake", fr("intake", INTAKE), fr("intake", _inset_half(INTAKE, 0.010)), "body", "dark", -INTAKE_DEPTH,
           role="edges", closed=False)
    fog = fr("fog_front", K.arc((0.575, 0.41), 0.040, 0, 360))
    s.cut("fog_front", fog, closed=True)
    plate = P([(-0.02, 0.565, 0), (0.262, 0.565, 0.01), (0.262, 0.468, 0.01), (-0.02, 0.468, 0)])
    relief(s, "plate_f", fr("plate_f", plate), fr("plate_f", _inset_half(plate, 0.005)), "body", "plate", 0.006, closed=False)
    s.feature("bumper_f_top", fr("bumper_f_top", [(0.19, 0.660), (0.45, 0.662), (0.70, 0.655)]))

    s.region("nose", fr("seed", [(0.10, 0.62)])[0], "body", "paint")
    s.region("bonnet_f", no("seed", [(0.20, -0.50)])[0], "bonnet", "paint")
    # inside the headlight (the owner's description): a bar splits it in two. Above it the side light;
    # below it the main beam (inboard) and the dipped beam (outboard) bowls, and the indicator in the inner tip
    lens = None                                                # on the skin, like its lobe on the top sheet
    s.cut("headlight_bar", [(-1.02, -0.362), (-0.90, -0.325), (-0.75, -0.285), (-0.57, -0.262)], role="detail")
    s.cut("headlight_split", [(-0.905, -0.50), (-0.905, -0.320)], role="detail")
    for name, centre, radius in (("low_beam", (-0.695, -0.372), 0.066), ("high_beam", (-0.835, -0.392), 0.048)):
        relief(s, name, K.arc(centre, radius, 0, 360), K.arc(centre, radius - 0.016, 0, 360), name, "reflector", -0.016, chart=lens)
    s.region("indicator_f", (-0.95, -0.385), "indicator_l", "lens_indicator", lens)   # clear plastic, amber light
    s.region("position_f", (-0.70, -0.21), "position", "lens", lens)
    s.region("headlight_l", (-0.765, -0.43), "body", "lamp", lens)
    # the fog lamp sits on the floor of the intake: sunk with it, as a whole
    s.region("fog_front_l", fr("seed", [(0.575, 0.41)])[0], "fog_front", "lens", lift=-INTAKE_DEPTH)
    return s


# ------------------------------------------------------------------------------------------ rear
def rear_sheet(charts, raw, seam3, rail, arch) -> Sheet:
    c = charts["oct_rear"]
    s = Sheet(c, "oct_rear", lattice=LATTICE)
    r0, r0n = seam3["top_r"][0][0], seam3["top_r"][1][0]
    pts, nrm = _centre(c, lambda p: p[:, 1] > YR + 0.012)
    s.seam("centre", np.vstack([pts, r0]), np.vstack([nrm, r0n]), role="none")
    s.seam("top_r", *seam3["top_r"], role="none")
    s.seam("flank_r", *seam3["flank_r"], role="none")
    s.seam("arch_rear", *arch)
    s.seam("rail_r", *rail, role="none")
    bottom = c.level(lambda p: p[:, 2], Z_REAR, along="u")
    s.cut("bottom", K.simplify(bottom, 1e-3))

    def re(name, uv):
        return carry(charts, "rear", "oct_rear", uv, name)

    def tp(name, uv):
        return carry(charts, "top", "oct_rear", uv, name)

    gate = re("tailgate", P([(-0.02, 0.778, 0), (0.45, 0.778), (0.585, 0.800, 0.03), (0.607, 0.860), (0.607, 1.00),
                             (0.632, 1.10), (0.612, 1.25), (0.588, 1.38), (0.566, 1.46, 0)]))
    roof_rear = tp("roof_rear", P([(0.548, 1.628, 0), (0.47, 1.672), (0.30, 1.700), (-0.02, 1.717, 0)]))
    gate = np.vstack([gate, roof_rear])
    s.cut("tailgate", gate)
    # rear glass: bottom from the rear view, the corner drawn here, the top a little under the roof edge
    low = re("glass_rear", [(-0.05, 1.090), (0.45, 1.095)])
    under_roof = np.vstack([roof_rear[roof_rear[:, 0] > 0.86][:-4:8], roof_rear[-1:],
                            roof_rear[-1:] + 4 * (roof_rear[-1:] - roof_rear[-2:-1])]) + np.array([0.0, -0.045])
    glass = P([tuple(low[0]) + (0,), tuple(low[-1]), (0.80, -0.012, 0.035), (0.757, 0.10), (0.754, 0.20),
               (0.762, 0.268, 0.02)] + [tuple(q) for q in under_roof[:-1]] + [tuple(under_roof[-1]) + (0,)])
    s.cut("glass_rear", glass)
    rail = tp("roof_rail", [(0.533, 1.47), (0.540, 1.56), (0.546, 1.60)])
    s.cut("roof_rail", np.vstack([rail, rail[-1] + 0.05 * (rail[-1] - rail[-8]) / np.linalg.norm(rail[-1] - rail[-8])]))
    lamp = P([(0.862, -0.350, 0.012), (0.838, -0.135, 0.02), (0.79, -0.115), (0.73, -0.118), (0.69, -0.145),
              (0.668, -0.20), (0.664, -0.29), (0.68, -0.365), (0.74, -0.385), (0.82, -0.38)], closed=True)
    s.cut("tail_lamp", lamp, closed=True)
    plate = P([(-0.02, 0.890, 0), (0.26, 0.890, 0.012), (0.26, 0.795, 0.012), (-0.02, 0.795, 0)])
    relief(s, "plate_r", re("plate_r", plate), re("plate_r", _inset_half(plate, 0.005)), "tailgate", "plate", 0.006, closed=False)
    strip = P([(-0.02, 0.930, 0), (0.50, 0.930, 0.01), (0.50, 0.906, 0.01), (-0.02, 0.906, 0)])     # the chrome handle strip
    relief(s, "strip_r", re("strip_r", strip), re("strip_r", _inset_half(strip, 0.005)), "tailgate", "chrome", 0.008, closed=False)

    def band(inset):
        """The band across the bumper that carries the parking sensors: round the corner, to just short of the wheel arch."""
        z0, z1, y_end = BUMPER_BAND[0] + inset, BUMPER_BAND[1] - inset, 1.70 + inset
        rows = [np.vstack([re("bumper_band", P([(-0.02, z, 0), (0.66, z, 0)])),
                           carry(charts, "side", "oct_rear", P([(1.87, z, 0), (y_end, z, 0)]), "bumper_band")]) for z in (z1, z0)]
        return np.vstack([rows[0], rows[1][::-1]])

    relief(s, "bumper_band", band(0.0), band(0.006), "body", "paint", BUMPER_BAND[2], role="edges", closed=False)

    s.region("roof_r", tp("seed", [(0.20, 1.60)])[0], "roof", "paint")
    glass_all = _mirrored_outline(c, glass)
    s.region("tailgate", re("seed", [(0.30, 0.95)])[0], "tailgate", "paint")
    s.region("glass_rear", re("seed", [(0.30, 1.30)])[0], "tailgate", "glass",
             pane_via(raw["rear"], c, raw["oct_rear"], glass_all, 3, 0.015))
    s.region("rear_l", re("seed", [(0.30, 0.72)])[0], "body", "paint")
    # the tail lamp from the top (the owner's car): tail light with the stop lamp in it, rear fog, indicator, reverse.
    # Both clusters carry a fog and a reversing lamp; there is nothing in the bumper
    lens = pane(raw["oct_rear"], lamp, 3, 0.008)
    # (as on the car: red above — tail light with the stop lamp in it —, a clear band in the middle — indicator over
    # reversing lamp —, red below — rear fog)
    for k, v in enumerate((-0.215, -0.262, -0.305)):
        s.cut(f"tail_lamp_split_{k}", [(0.63, v), (0.89, v)], role="detail")
    stop = P([(0.715, -0.188, 0.012), (0.820, -0.188, 0.012), (0.820, -0.142, 0.012), (0.715, -0.142, 0.012)], closed=True)
    s.cut("brake_lamp", stop, closed=True, role="detail")
    s.region("brake_l", (0.767, -0.165), "brake", "lens_red", lens)
    s.region("tail_l", (0.694, -0.185), "position", "lens_red", lens)
    s.region("indicator_r", (0.76, -0.238), "indicator_l", "lens_indicator", lens)
    s.region("reverse_l", (0.76, -0.283), "reverse", "lens", lens)
    s.region("fog_rear_l", (0.76, -0.345), "fog_rear", "lens_red", lens)
    sensor(s, "sensor_rear_1", re("sensor", [(0.64, 0.60)])[0], "sensor_rear_1", on=BUMPER_BAND[2])
    sensor(s, "sensor_rear_2", re("sensor", [(0.24, 0.60)])[0], "sensor_rear_2", on=BUMPER_BAND[2])
    return s


# ---- for tools/trace.py
_cache: dict = {}


def _sheets():
    if not _cache:
        import charts as C
        _cache["sheets"] = build_sheets(C.load(S.SHAPE))
    return _cache["sheets"]


def drawn(chart_name: str):
    sheets = _sheets()
    if chart_name in sheets:
        return [(c.kind, c.name, c.uv) for c in sheets[chart_name].curves]
    return AUTHORED.get(chart_name, [])


def seeds(chart_name: str):
    sheets = _sheets()
    return [(r[0], r[1]) for r in sheets[chart_name].regions] if chart_name in sheets else []
