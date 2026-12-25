"""Panel and glass outlines, traced from the base's feature lines (scripts/blueprint.py).

Side outlines are (y, z) in metres on the car's RIGHT flank; the left flank mirrors them (x -> -x).
Rear outlines are (x, z) seen from behind. The base is close to symmetric, which the blueprint of
the left flank confirms.
"""

# ---------------------------------------------------------------- doors (side, right flank)

# Seam shared by the two doors: vertical below the beltline, leaning back along the B-pillar.
_SEAM = [(0.194, 0.296), (0.194, 1.000), (0.215, 1.505)]

FRONT_DOOR = [
    (0.215, 1.505),
    (0.000, 1.492), (-0.190, 1.468), (-0.310, 1.432), (-0.440, 1.382), (-0.540, 1.333),
    (-0.790, 1.185),            # frame runs down the A-pillar, ahead of the quarter glass
    (-0.826, 1.144),            # meets the door's leading edge (fender triangle starts here)
    (-0.829, 0.900), (-0.830, 0.575),
    (-0.781, 0.450), (-0.756, 0.350), (-0.738, 0.305), (-0.705, 0.290),
    (0.194, 0.296), (0.194, 1.000),
]

REAR_DOOR = [
    (0.215, 1.505), (0.194, 1.000), (0.194, 0.296),
    (0.400, 0.299), (0.663, 0.306), (0.725, 0.325), (0.775, 0.387), (0.850, 0.487),
    (0.925, 0.600), (1.000, 0.712), (1.075, 0.825), (1.112, 0.900), (1.125, 0.950),
    (1.119, 1.031), (1.083, 1.050),
    (1.083, 1.447), (0.900, 1.456), (0.700, 1.468), (0.450, 1.488),
]

# ---------------------------------------------------------------- side glass (right flank)

FRONT_DOOR_GLASS = [
    (0.215, 1.490), (0.000, 1.479), (-0.190, 1.455), (-0.310, 1.420), (-0.440, 1.370),
    (-0.525, 1.319), (-0.5625, 1.0025), (0.106, 1.019),
]
FRONT_QUARTER_GLASS = [(-0.550, 1.3025), (-0.7625, 1.175), (-0.7375, 1.000), (-0.575, 1.000)]
REAR_DOOR_GLASS = [(0.356, 1.490), (0.875, 1.444), (0.8375, 1.0525), (0.306, 1.025)]
REAR_DOOR_FIXED_GLASS = [(0.8775, 1.444), (1.0125, 1.4375), (1.0125, 1.056), (0.845, 1.056)]

OUTLINES_SIDE = {
    "front_door": FRONT_DOOR,
    "rear_door": REAR_DOOR,
    "front_door_glass": FRONT_DOOR_GLASS,
    "front_quarter_glass": FRONT_QUARTER_GLASS,
    "rear_door_glass": REAR_DOOR_GLASS,
    "rear_door_fixed_glass": REAR_DOOR_FIXED_GLASS,
}

REAR_QUARTER_GLASS = [  # fixed, in the body, behind the rear door
    (1.421, 1.364), (1.400, 1.371), (1.143, 1.421), (1.147, 1.057), (1.207, 1.064),
    (1.321, 1.107), (1.379, 1.186), (1.414, 1.286),
]
OUTLINES_SIDE["rear_quarter_glass"] = REAR_QUARTER_GLASS

# ---------------------------------------------------------------- rear (x, z), seen from behind


def _mirror_x(half):
    """Close a left-half outline (x >= 0, listed bottom-centre -> top-centre) across x = 0."""
    right = [(-x, z) for x, z in reversed(half) if x != 0]
    return half + right


TAILGATE = _mirror_x([
    (0.000, 0.620), (0.500, 0.620), (0.557, 0.691), (0.583, 0.763), (0.593, 0.841),
    (0.600, 0.860), (0.605, 0.900), (0.622, 1.000), (0.645, 1.080), (0.650, 1.150),
    (0.640, 1.250), (0.600, 1.450), (0.520, 1.490), (0.300, 1.515), (0.000, 1.530),
])

REAR_GLASS = _mirror_x([
    (0.000, 1.074), (0.471, 1.080), (0.593, 1.099), (0.629, 1.163), (0.564, 1.449),
    (0.514, 1.470), (0.300, 1.500), (0.000, 1.513),
])

# ---------------------------------------------------------------- front (x, z), seen from ahead

WINDSHIELD = _mirror_x([
    (0.000, 1.075), (0.640, 1.075), (0.645, 1.200), (0.636, 1.350), (0.620, 1.500),
    (0.000, 1.520),
])

COLORS = {
    "front_door": (230, 0, 0), "rear_door": (0, 160, 0),
    "front_door_glass": (0, 90, 255), "front_quarter_glass": (0, 200, 255),
    "rear_door_glass": (0, 90, 255), "rear_door_fixed_glass": (0, 200, 255),
}


def side(names=None):
    names = names or list(OUTLINES_SIDE)
    return [(n, OUTLINES_SIDE[n], COLORS.get(n, (255, 0, 255))) for n in names]
