"""One-off: sample the AI base mesh into reference/shape.npz (needs work/00_base.blend).

blender -b --factory-startup --python model/sample_reference.py

Every chart is ray-cast from both sides of the car and averaged, so the stored shape is exactly
symmetric. Things that are rebuilt as separate parts (mirrors, wheels, antenna) are cut out and the
surface behind them is filled in from its surroundings. Heights are stored raw (only de-noised over
one sample); the build smooths them panel by panel.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402

import charts as C  # noqa: E402
import spec as S  # noqa: E402

STEP = 0.005
FAR = 4.0
MIN_FACING = 0.17          # cos 80 deg: beyond that the chart sees the surface edge-on
R2, R3, R6 = np.sqrt(1 / 2), np.sqrt(1 / 3), np.sqrt(1 / 6)

# Heights below `floor` are another part of the car seen past this one's edge: dropped.
#        name            direction          u axis           v axis          u range        v range       floor
CHARTS = [
    ("side",         (1, 0, 0),         (0, 1, 0),       (0, 0, 1),      (-2.10, 2.10), (0.00, 1.70), 0.55),
    ("top",          (0, 0, 1),         (1, 0, 0),       (0, 1, 0),      (-0.95, 0.95), (-2.10, 2.10), 0.35),
    ("front",        (0, -1, 0),        (1, 0, 0),       (0, 0, 1),      (-0.95, 0.95), (0.00, 1.70), 0.90),
    ("rear",         (0, 1, 0),         (1, 0, 0),       (0, 0, 1),      (-0.95, 0.95), (0.00, 1.70), 0.90),
    # the two ends, each seen from its upper outer corner: bonnet/roof, face and flank all within 55 degrees
    ("oct_front",    (R3, -R3, R3),     (R2, R2, 0),     (-R6, R6, 2 * R6), (-1.55, 0.30), (-1.00, 1.00), 1.20),
    ("oct_rear",     (R3, R3, R3),      (-R2, R2, 0),    (-R6, -R6, 2 * R6), (-0.30, 1.55), (-1.00, 1.00), 1.20),
    ("shoulder",     (R2, 0, R2),       (0, 1, 0),       (-R2, 0, R2),   (-2.10, 2.10), (-0.30, 1.20), 0.90),
    ("nose",         (0, -R2, R2),      (1, 0, 0),       (0, R2, R2),    (-0.95, 0.95), (-1.50, 0.40), 1.10),
    ("tail",         (0, R2, R2),       (1, 0, 0),       (0, -R2, R2),   (-0.95, 0.95), (-1.50, 0.50), 1.30),
]


def cut_out(p: np.ndarray) -> np.ndarray:
    """Hit points that belong to something rebuilt separately."""
    x, y, z = p
    if abs(x) > 0.76 and -0.80 < y < -0.42 and 0.92 < z < 1.22:      # door mirror
        return True
    if abs(x) > 0.76 and -0.73 < y < -0.55 and 0.84 < z <= 0.92:      # ... and its foot
        return True
    if z > S.HEIGHT + 0.012:                                          # antenna
        return True
    if abs(x) > 0.50:                                                 # wheel and its well
        for yc in (S.AXLE_FRONT_Y, S.AXLE_REAR_Y):
            if (y - yc) ** 2 + (z - 0.30) ** 2 < 0.36 ** 2:
                return True
    return False


def cast(bvh, origin, ua, va, d, us, vs, floor):
    """Height of the first surface that is not cut out; `passed` marks rays that went through one."""
    nu, nv = len(us), len(vs)
    h = np.full((nu, nv), np.nan)
    passed = np.zeros((nu, nv), dtype=bool)
    nd = Vector(-d)
    dv = Vector(d)
    eps = nd * 1e-4
    for i, u in enumerate(us):
        base = origin + u * ua + FAR * d
        for j, v in enumerate(vs):
            start = Vector(base + v * va)
            p = start
            for _ in range(8):
                loc, nrm, _, _ = bvh.ray_cast(p, nd, 2 * FAR)
                if loc is None:
                    break
                if cut_out(loc):
                    passed[i, j] = True
                    p = loc + eps
                    continue
                height = FAR - (loc - start).length
                if nrm.dot(dv) > MIN_FACING and height > floor:
                    h[i, j] = height
                break
    return h, passed


bpy.ops.wm.open_mainfile(filepath=str(S.WORK / "00_base.blend"))
obj = bpy.data.objects["base"]
me = obj.data
co = np.empty(len(me.vertices) * 3)
me.vertices.foreach_get("co", co)
co = co.reshape(-1, 3)
co[:, 1] = S.base_to_car_y(co[:, 1])
me.calc_loop_triangles()
tris = np.empty(len(me.loop_triangles) * 3, dtype=np.int64)
me.loop_triangles.foreach_get("vertices", tris)
bvh = BVHTree.FromPolygons([tuple(v) for v in co], [tuple(t) for t in tris.reshape(-1, 3)])
print(f"SAMPLE base {len(co)} verts, bbox {co.min(0).round(3)} .. {co.max(0).round(3)}", flush=True)

MIRROR = np.array([-1.0, 1.0, 1.0])
out = {}
for name, d, ua, va, (ua0, ua1), (va0, va1), floor in CHARTS:
    d, ua, va = (np.array(a, dtype=float) for a in (d, ua, va))
    us = np.arange(ua0, ua1 + 1e-9, STEP)
    vs = np.arange(va0, va1 + 1e-9, STEP)
    o = np.zeros(3)
    h1, c1 = cast(bvh, o, ua, va, d, us, vs, floor)
    h2, c2 = cast(bvh, o, ua * MIRROR, va * MIRROR, d * MIRROR, us, vs, floor)
    both = np.isfinite(h1) & np.isfinite(h2)
    h = np.where(both, (h1 + h2) / 2, np.where(np.isfinite(h1), h1, h2))
    asym = np.abs(h1 - h2)[both]
    hole = (c1 | c2) & ~np.isfinite(h)
    # only small gaps are filled (where a mirror or the antenna met the body); wheel wells stay empty
    filled = C.inpaint(h, hole, sigmas=(3, 6, 12)) if hole.any() else h
    h = np.where(np.isfinite(h), h, filled)
    h = np.where(np.isfinite(h), C.mls(h, 1.0, min_weight=0.3), np.nan)
    out[name] = C.Chart(name, o, ua, va, d, float(us[0]), float(vs[0]), STEP, h)
    print(f"SAMPLE {name:13s} {h.shape}  valid {np.isfinite(h).mean():.2f}  filled {int(hole.sum())}"
          f"  left/right median {np.median(asym) * 1000:.1f} mm  p95 {np.percentile(asym, 95) * 1000:.1f} mm", flush=True)

S.REFERENCE.mkdir(exist_ok=True)
C.save(S.SHAPE, out)
print(f"SAMPLE wrote {S.SHAPE} ({S.SHAPE.stat().st_size / 1e6:.2f} MB)")
back = C.load(S.SHAPE)
print("SAMPLE extents: half width", round(float(np.nanmax(back["side"].height)), 4), "(spec", S.W2, ")",
      "height", round(float(np.nanmax(back["top"].height)), 4), "(spec", S.HEIGHT, ")",
      "front", round(float(np.nanmax(back["front"].height)), 4), "rear", round(float(np.nanmax(back["rear"].height)), 4), "(spec", S.L2, ")")
