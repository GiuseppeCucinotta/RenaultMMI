"""Debug sheet of the chart heightfields, shaded: python3 tools/chart_sheet.py [out.png] [sigma_m]"""
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "model"))
import charts as C
import spec as S

out = sys.argv[1] if len(sys.argv) > 1 else str(S.RENDERS / "v2_charts.png")
sigma = float(sys.argv[2]) if len(sys.argv) > 2 else 0.0
ch = C.load(S.SHAPE)
fig, axes = plt.subplots(3, 3, figsize=(27, 20), facecolor="black")
for ax, (name, c) in zip(axes.ravel(), ch.items()):
    if sigma:
        c = c.smoothed(sigma)
    gu, gv = np.gradient(c.height, c.step)
    n = np.stack([-gu, -gv, np.ones_like(gu)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    light = np.array([-0.45, 0.55, 0.7]); light /= np.linalg.norm(light)
    shade = np.clip(n @ light, 0, 1) ** 1.5
    e = c.extent
    ax.imshow(shade.T, origin="lower", cmap="gray", extent=[e[0], e[1], e[2], e[3]], vmin=0, vmax=1)
    ax.set_title(f"{name}  h in [{np.nanmin(c.height):.3f}, {np.nanmax(c.height):.3f}]", color="w")
    ax.set_facecolor("black"); ax.tick_params(colors="w"); ax.set_aspect("equal")
plt.tight_layout(); plt.savefig(out, dpi=55, facecolor="black")
print("wrote", out)
