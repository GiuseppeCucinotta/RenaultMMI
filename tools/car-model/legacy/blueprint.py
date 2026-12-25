"""Blueprint drawings from the base's feature lines (plain Python: numpy + Pillow).

python3 scripts/blueprint.py [side_r|side_l|front|rear|top] [outline.json]

Draws grooves (concave sharp edges) dark and ridges light on a metric grid, at the same pixel
mapping as scripts/grid.py, optionally overlaying the outlines from scripts/outlines.py.
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parent))
import grid  # noqa: E402

WORK = Path(__file__).resolve().parent.parent / "work"

# view -> (horizontal world axis index, vertical axis index, filter on facing normal)
AXES = {
    "side_r": (1, 2, lambda n, p: (n[:, 0] < -0.25) & (p[:, 0] < -0.2)),
    "side_l": (1, 2, lambda n, p: (n[:, 0] > 0.25) & (p[:, 0] > 0.2)),
    "front": (0, 2, lambda n, p: (n[:, 1] < -0.2) & (p[:, 1] < -0.6)),
    "rear": (0, 2, lambda n, p: (n[:, 1] > 0.2) & (p[:, 1] > 0.6)),
    "top": (0, 1, lambda n, p: (n[:, 2] > 0.25) & (p[:, 2] > 0.9)),
}


def draw(view: str, outlines=None, scale: float = 1.0, crop=None) -> Path:
    d = np.load(WORK / "features.npz")
    segs, angs, nrm = d["segs"], d["angs"], d["nrm"]
    a, b = segs[:, :3], segs[:, 3:]
    mid = (a + b) / 2
    hi, vi, keep = AXES[view]
    m = keep(nrm, mid) & (np.abs(angs) > np.radians(28))
    (w, h) = grid.VIEWS[view][0]
    img = Image.new("RGB", (w, h), (255, 255, 255))
    dr = ImageDraw.Draw(img)
    for s, ang in zip(segs[m], angs[m]):
        u0, v0 = grid.to_px(view, s[hi], s[vi])
        u1, v1 = grid.to_px(view, s[3 + hi], s[3 + vi])
        dr.line([(u0, v0), (u1, v1)], fill=(0, 0, 0) if ang > 0 else (150, 150, 150), width=1)
    font = ImageFont.load_default(size=13)
    (_, _), ha, sign, cu, va, wc, cv = grid.VIEWS[view]
    for k in range(-25, 26):
        u, _ = grid.to_px(view, k / 10, 0)
        if 0 <= u < w:
            dr.line([(u, 0), (u, h)], fill=(255, 0, 0) if k % 5 == 0 else (190, 210, 255), width=1)
            if k % 5 == 0:
                dr.text((u + 2, 2), f"{ha}{k / 10:+.1f}", fill=(200, 0, 0), font=font)
        _, v = grid.to_px(view, 0, k / 10)
        if 0 <= v < h:
            dr.line([(0, v), (w, v)], fill=(255, 0, 0) if k % 5 == 0 else (190, 210, 255), width=1)
            if k % 5 == 0:
                dr.text((2, v - 15), f"{va}{k / 10:+.1f}", fill=(200, 0, 0), font=font)
    if outlines:
        for name, pts, color in outlines:
            px = [grid.to_px(view, p[0], p[1]) for p in pts]
            dr.line(px + [px[0]], fill=color, width=2)
            dr.text(px[0], name, fill=color, font=font)
    if crop:
        img = img.crop(crop)
    if scale != 1.0:
        img = img.resize((int(img.width * scale), int(img.height * scale)), Image.LANCZOS)
    out = WORK / "renders" / f"blueprint_{view}.png"
    img.save(out)
    return out


if __name__ == "__main__":
    print(draw(sys.argv[1] if len(sys.argv) > 1 else "side_r"))


def zoom(view: str, h0: float, h1: float, v0: float, v1: float, ppm: float = 1000.0,
         outlines=None, name: str | None = None, min_angle: float = 28.0) -> Path:
    """Feature lines inside a world rectangle at `ppm` pixels per metre; fine grid every 2 cm,
    labels every 10 cm. The horizontal axis always increases to the right in world units, so for
    side_r (front on the right in the photos) h0 > h1 is allowed to flip it."""
    d = np.load(WORK / "features.npz")
    segs, angs, nrm = d["segs"], d["angs"], d["nrm"]
    mid = (segs[:, :3] + segs[:, 3:]) / 2
    hi, vi, keep = AXES[view]
    m = keep(nrm, mid) & (np.abs(angs) > np.radians(min_angle))
    w = int(abs(h1 - h0) * ppm)
    hgt = int((v1 - v0) * ppm)
    sx = (1 if h1 > h0 else -1)

    def px(h, v):
        return (h - h0) * sx * ppm, (v1 - v) * ppm

    img = Image.new("RGB", (w, hgt), (255, 255, 255))
    dr = ImageDraw.Draw(img)
    font = ImageFont.load_default(size=13)
    for k in range(int(min(h0, h1) * 50) - 1, int(max(h0, h1) * 50) + 2):
        u, _ = px(k / 50, 0)
        major = k % 5 == 0
        dr.line([(u, 0), (u, hgt)], fill=(255, 120, 120) if major else (215, 225, 255), width=1)
        if major:
            dr.text((u + 2, 2), f"{k / 50:+.1f}", fill=(200, 0, 0), font=font)
    for k in range(int(v0 * 50) - 1, int(v1 * 50) + 2):
        _, v = px(0, k / 50)
        major = k % 5 == 0
        dr.line([(0, v), (w, v)], fill=(255, 120, 120) if major else (215, 225, 255), width=1)
        if major:
            dr.text((2, v - 15), f"{k / 50:+.1f}", fill=(200, 0, 0), font=font)
    for s, ang in zip(segs[m], angs[m]):
        dr.line([px(s[hi], s[vi]), px(s[3 + hi], s[3 + vi])], fill=(0, 0, 0) if ang > 0 else (140, 140, 140), width=1)
    if outlines:
        for label, pts, color in outlines:
            p = [px(a, b) for a, b in pts]
            dr.line(p + [p[0]], fill=color, width=2)
            for q in p:
                dr.ellipse([q[0] - 3, q[1] - 3, q[0] + 3, q[1] + 3], outline=color)
            dr.text(p[0], label, fill=color, font=font)
    out = WORK / "renders" / f"zoom_{name or view}.png"
    img.save(out)
    return out
