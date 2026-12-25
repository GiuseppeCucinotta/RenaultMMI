"""Metric-grid overlays for the orthographic renders (plain Python + Pillow, no Blender).

Each view maps pixel (u, v) to two world axes; see VIEWS. S = metres per pixel.
Usage: python3 scripts/grid.py   (reads/writes work/renders/ortho_*)
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

S = 2.2e-3
R = Path(__file__).resolve().parent.parent / "work" / "renders"

# name: (res, horizontal axis name, sign, centre px, vertical axis name, world at centre, centre px)
VIEWS = {
    "side_r": ((2000, 900), "y", -1, 1000, "z", 0.8, 450),
    "side_l": ((2000, 900), "y", +1, 1000, "z", 0.8, 450),
    "front": ((1000, 900), "x", +1, 500, "z", 0.8, 450),
    "rear": ((1000, 900), "x", -1, 500, "z", 0.8, 450),
    "top": ((1000, 2000), "x", +1, 500, "y", 0.0, 1000),
}


def to_px(view, h, vv):
    (_, _), _, sign, cu, _, wc, cv = VIEWS[view]
    return cu + sign * h / S, cv - (vv - wc) / S


def to_world(view, u, v):
    (_, _), _, sign, cu, _, wc, cv = VIEWS[view]
    return sign * (u - cu) * S, wc - (v - cv) * S


def overlay(view: str, kind: str, extra=None) -> Path:
    (w, h), ha, sign, cu, va, wc, cv = VIEWS[view]
    src = Image.open(R / f"ortho_{view}_{kind}.png").convert("RGBA")
    bg = Image.new("RGBA", src.size, (255, 255, 255, 255))
    bg.alpha_composite(src)
    d = ImageDraw.Draw(bg)
    font = ImageFont.load_default(size=14)
    hmin, hmax = sorted((to_world(view, 0, 0)[0], to_world(view, w, 0)[0]))
    vmin, vmax = sorted((to_world(view, 0, h)[1], to_world(view, 0, 0)[1]))
    k = int(hmin * 10) - 1
    while k / 10 <= hmax + 0.1:
        u, _ = to_px(view, k / 10, 0)
        major = k % 5 == 0
        d.line([(u, 0), (u, h)], fill=(255, 0, 0, 150) if major else (0, 120, 255, 70), width=1)
        if major:
            d.text((u + 2, 2), f"{ha}{k / 10:+.1f}", fill=(200, 0, 0, 255), font=font)
        k += 1
    k = int(vmin * 10) - 1
    while k / 10 <= vmax + 0.1:
        _, v = to_px(view, 0, k / 10)
        major = k % 5 == 0
        d.line([(0, v), (w, v)], fill=(255, 0, 0, 150) if major else (0, 120, 255, 70), width=1)
        if major:
            d.text((2, v - 16), f"{va}{k / 10:+.1f}", fill=(200, 0, 0, 255), font=font)
        k += 1
    if extra:
        extra(d)
    out = R / f"grid_{view}_{kind}.png"
    bg.convert("RGB").save(out)
    return out


if __name__ == "__main__":
    for view in VIEWS:
        for kind in ("tex", "clay"):
            if (R / f"ortho_{view}_{kind}.png").exists():
                print(overlay(view, kind))
