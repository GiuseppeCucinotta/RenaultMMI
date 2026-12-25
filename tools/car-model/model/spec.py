"""Renault Grand Modus phase II (2008+): manufacturer data and the frame used everywhere (pure numpy).

Blender world: metres, Z up, the car's front faces -Y, its left (driver, LHD) side is +X, ground z = 0,
the car centred on y = 0.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "work"                      # gitignored: base-derived .blend files, renders, photos
RENDERS = WORK / "renders"
REFERENCE = ROOT / "reference"            # committed: the sampled shape the build reads
SHAPE = REFERENCE / "shape.npz"

LENGTH = 4.034
WIDTH = 1.709                             # body, without mirrors
WIDTH_MIRRORS = 1.960
HEIGHT = 1.586
WHEELBASE = 2.575
FRONT_OVERHANG = 0.802
REAR_OVERHANG = 0.657
TRACK_FRONT = 1.472
TRACK_REAR = 1.450
RIM_DIAMETER = 15 * 0.0254                # 185/60 R15
TYRE_WIDTH = 0.185
TYRE_DIAMETER = RIM_DIAMETER + 2 * TYRE_WIDTH * 0.60

L2 = LENGTH / 2
W2 = WIDTH / 2
AXLE_FRONT_Y = -L2 + FRONT_OVERHANG       # -1.215
AXLE_REAR_Y = L2 - REAR_OVERHANG          # +1.360
WHEEL_RADIUS = TYRE_DIAMETER / 2          # 0.3015
AXLE_Z = WHEEL_RADIUS

# The AI base mesh has its axles in the wrong place (contact patches measured on work/00_base.blend).
_BASE_AXLE_FRONT_Y, _BASE_AXLE_REAR_Y = -1.1880, 1.2947
_BLEND = 0.22                             # slope transitions smoothed over +-22 cm


def _warp_table() -> tuple[np.ndarray, np.ndarray]:
    kx = np.array([-L2, _BASE_AXLE_FRONT_Y, _BASE_AXLE_REAR_Y, L2])
    ky = np.array([-L2, AXLE_FRONT_Y, AXLE_REAR_Y, L2])
    grid = np.linspace(-L2 - 0.3, L2 + 0.3, 6001)

    def table(ky):
        slopes = np.diff(ky) / np.diff(kx)
        s = slopes[np.clip(np.searchsorted(kx, grid) - 1, 0, 2)]
        k = int(_BLEND / (grid[1] - grid[0]))
        kern = np.ones(2 * k + 1) / (2 * k + 1)
        s = np.convolve(np.pad(s, k, mode="edge"), kern, mode="valid")
        f = np.concatenate([[0], np.cumsum((s[1:] + s[:-1]) / 2 * np.diff(grid))])
        f = f - np.interp(-L2, grid, f) - L2
        return (f + L2) * (2 * L2) / (np.interp(L2, grid, f) + L2) - L2

    for _ in range(8):                    # land the *smoothed* map exactly on the axle positions
        f = table(ky)
        ky[1] += AXLE_FRONT_Y - np.interp(_BASE_AXLE_FRONT_Y, grid, f)
        ky[2] += AXLE_REAR_Y - np.interp(_BASE_AXLE_REAR_Y, grid, f)
    return grid, table(ky)


_WARP = _warp_table()


def base_to_car_y(y: np.ndarray) -> np.ndarray:
    """Fore-aft correction of the base mesh: moves its axles to the real wheelbase, length unchanged."""
    return np.interp(y, *_WARP)
