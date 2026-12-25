"""Tracing aid: a chart as shaded relief with a coordinate grid, optionally with the drawn curves on top.

python3 tools/trace.py <chart> <u0> <u1> <v0> <v1> <out.png> [px_per_m] [--curves] [--grooves]
"""
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "model"))
import charts as C
import spec as S

args = [a for a in sys.argv[1:] if not a.startswith("--")]
flags = {a for a in sys.argv[1:] if a.startswith("--")}
name, u0, u1, v0, v1, out = args[0], *map(float, args[1:5]), args[5]
ppm = float(args[6]) if len(args) > 6 else 400
c = C.load(S.SHAPE)[name]
gu, gv = np.gradient(c.height, c.step)
n = np.stack([-gu, -gv, np.ones_like(gu)], -1)
n /= np.linalg.norm(n, axis=-1, keepdims=True)
light = np.array([-0.5, 0.5, 0.7]); light /= np.linalg.norm(light)
img = np.clip(n @ light, 0, 1) ** 1.3
if "--grooves" in flags:
    sm = C.mls(c.height, 3.0)
    img = np.clip(0.5 + (c.height - sm) * 150, 0, 1)      # dark = groove, bright = ridge
e = c.extent
w, h = (u1 - u0) * ppm / 100, (v1 - v0) * ppm / 100
fig = plt.figure(figsize=(w, h), dpi=100)
ax = fig.add_axes([0, 0, 1, 1])
ax.imshow(img.T, origin="lower", cmap="gray", extent=[e[0], e[1], e[2], e[3]], vmin=0, vmax=1, interpolation="bilinear")
ax.set_xlim(u0, u1); ax.set_ylim(v0, v1); ax.set_facecolor("black")
span = max(u1 - u0, v1 - v0)
major = 0.1 if span <= 2.5 else 0.2
minor = major / 2 if span > 1.2 else major / 5
for x in np.arange(np.ceil(u0 / minor) * minor, u1, minor):
    is_major = abs(x / major - round(x / major)) < 1e-6
    ax.axvline(x, color="cyan" if is_major else "#2a6", lw=0.6 if is_major else 0.3, alpha=0.7 if is_major else 0.45)
    if is_major:
        ax.text(x, v0 + 0.004 * span, f"{x:.1f}", color="yellow", fontsize=8, ha="center", va="bottom")
        ax.text(x, v1 - 0.004 * span, f"{x:.1f}", color="yellow", fontsize=8, ha="center", va="top")
for y in np.arange(np.ceil(v0 / minor) * minor, v1, minor):
    is_major = abs(y / major - round(y / major)) < 1e-6
    ax.axhline(y, color="cyan" if is_major else "#2a6", lw=0.6 if is_major else 0.3, alpha=0.7 if is_major else 0.45)
    if is_major:
        ax.text(u0 + 0.004 * span, y, f"{y:.1f}", color="yellow", fontsize=8, ha="left", va="center")
        ax.text(u1 - 0.004 * span, y, f"{y:.1f}", color="yellow", fontsize=8, ha="right", va="center")
if "--curves" in flags:
    import outlines as O
    cols = {"cut": "#ff3030", "feature": "#ffa000", "seam": "#30a0ff"}
    for kind, cname, uv in O.drawn(name):
        ax.plot(uv[:, 0], uv[:, 1], color=cols[kind], lw=1.1)
    for rname, seed in O.seeds(name):
        ax.plot(*seed, "o", color="#40ff40", ms=4)
        ax.text(seed[0], seed[1], " " + rname, color="#40ff40", fontsize=7, va="center")
ax.axis("off")
fig.savefig(out, dpi=100, facecolor="black")
print("wrote", out, f"{int(w * 100)}x{int(h * 100)}")
