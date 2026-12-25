"""The parts of the car: ids, pivots and hinges. The glb's node tree and the manifest come from here.

Frame: metres, Z up, front -Y, left (driver) +X. `origin` is the part's pivot; a hinge turns the part
about `axis` through `origin`, by up to `open_deg` (signed, right-hand rule).
"""

from __future__ import annotations

from dataclasses import dataclass

import spec as S


@dataclass(frozen=True)
class Part:
    id: str
    kind: str                               # shell | opening | glass | wheel | mirror | ...
    origin: tuple = (0.0, 0.0, 0.0)
    axis: tuple | None = None
    open_deg: float = 0.0
    side: str = ""                          # "l" | "r" | ""
    info: tuple = ()                        # more (key, value) pairs for the node's extras
    parent: str = ""                        # the part this one is fixed to and moves with ("" = the car)


def _sides(base: str, kind: str, origin, axis=None, open_deg=0.0, parent: str = "", info=None) -> list[Part]:
    """A left part and its mirror image (pivot and turn direction mirrored). `*` in a name stands for the side."""
    x, y, z = origin
    on = lambda text, side: text.replace("*", side)
    more = lambda side: tuple((k, on(v, side)) for k, v in (info or {}).items())
    return [Part(on(base, "l"), kind, (x, y, z), axis, open_deg, "l", more("l"), on(parent, "l")),
            Part(on(base, "r"), kind, (-x, y, z), axis, -open_deg, "r", more("r"), on(parent, "r"))]


WHEEL_X_FRONT = S.TRACK_FRONT / 2
WHEEL_X_REAR = S.TRACK_REAR / 2

SENSOR_ENDS = ("rear",)                 # which bumpers carry parking sensors

PARTS: list[Part] = [
    Part("body", "shell"),
    # the bonnet turns on its two hinges at the rear corners, so its whole rear edge lifts off the scuttle
    Part("bonnet", "opening", (0.0, -1.165, 1.015), (1, 0, 0), -52.0),
    Part("engine_bay", "shell"),            # what is under it (engine_bay.py)
    Part("roof", "shell"),
    Part("glass_windscreen", "glass"),
    *_sides("door_f*", "opening", (0.800, -0.845, 0.70), (0, 0, 1), -68.0),
    *_sides("door_r*", "opening", (0.815, 0.215, 0.70), (0, 0, 1), -70.0),
    Part("tailgate", "opening", (0.0, 1.690, 1.505), (1, 0, 0), 85.0),
    # the mirrors are on the front doors and swing with them; so does the indicator repeater in each mirror's base
    *_sides("mirror_*", "mirror", (0.845, -0.640, 0.985), parent="door_f*"),
    *_sides("repeater_*", "lamp", (0.845, -0.640, 0.985), parent="mirror_*", info={"light": "indicator_*"}),
    *_sides("wheel_f*", "wheel", (WHEEL_X_FRONT, S.AXLE_FRONT_Y, S.AXLE_Z)),
    *_sides("wheel_r*", "wheel", (WHEEL_X_REAR, S.AXLE_REAR_Y, S.AXLE_Z)),
    # lights, by what they do: one part holds every lamp that lights up together (a `lamp` part is one that had
    # to be a node of its own, because it moves with something: it lights with the light it names)
    Part("position", "light"), Part("low_beam", "light"), Part("high_beam", "light"), Part("fog_front", "light"),
    Part("brake", "light"), Part("reverse", "light"), Part("fog_rear", "light"),
    *_sides("indicator_*", "light", (0.0, 0.0, 0.0)),
    # parking sensors (rear only: the owner's car has none at the front), numbered from the car's left to its
    # right; each has three bands on the ground behind it
    *[Part(f"sensor_{end}_{i}", "sensor", side="l" if i <= 2 else "r") for end in SENSOR_ENDS for i in (1, 2, 3, 4)],
    *[Part(f"zone_{end}_{i}_{band}", "zone", info=(("sensor", f"sensor_{end}_{i}"), ("band", band)))
      for end in SENSOR_ENDS for i in (1, 2, 3, 4) for band in ("near", "mid", "far")],
]


def _anchor(id: str, origin, direction) -> Part:
    """A point of the car something can be said about: where a label goes, and which way it faces."""
    return Part(id, "anchor", origin, info=(("direction", direction),))


_TYRE_X = S.TYRE_WIDTH / 2
PARTS += [
    _anchor("fuel_filler", (-0.79, 1.40, 0.90), (-1, 0, 0)), _anchor("tank", (0.0, 0.85, 0.36), (0, 0, -1)),
    _anchor("engine", (0.0, -1.45, 0.74), (0, 0, 1)), _anchor("battery", (0.42, -1.25, 0.78), (0, 0, 1)),
    _anchor("antenna", (0.0, 1.50, 1.56), (0, 0, 1)),
    _anchor("speaker_fl", (0.80, -0.55, 0.62), (1, 0, 0)), _anchor("speaker_fr", (-0.80, -0.55, 0.62), (-1, 0, 0)),
    _anchor("speaker_rl", (0.80, 0.50, 0.62), (1, 0, 0)), _anchor("speaker_rr", (-0.80, 0.50, 0.62), (-1, 0, 0)),
    _anchor("vent_l", (0.62, -0.62, 1.02), (0, 1, 0)), _anchor("vent_cl", (0.15, -0.66, 1.02), (0, 1, 0)),
    _anchor("vent_cr", (-0.15, -0.66, 1.02), (0, 1, 0)), _anchor("vent_r", (-0.62, -0.62, 1.02), (0, 1, 0)),
    _anchor("handbrake", (0.0, 0.0, 0.55), (0, 0, 1)), _anchor("microphone", (0.25, -0.45, 1.45), (0, 0, -1)),
    _anchor("screen", (0.0, -0.68, 1.08), (0, 1, 0)),
    _anchor("tyre_fl", (WHEEL_X_FRONT + _TYRE_X, S.AXLE_FRONT_Y, S.AXLE_Z), (1, 0, 0)),
    _anchor("tyre_fr", (-WHEEL_X_FRONT - _TYRE_X, S.AXLE_FRONT_Y, S.AXLE_Z), (-1, 0, 0)),
    _anchor("tyre_rl", (WHEEL_X_REAR + _TYRE_X, S.AXLE_REAR_Y, S.AXLE_Z), (1, 0, 0)),
    _anchor("tyre_rr", (-WHEEL_X_REAR - _TYRE_X, S.AXLE_REAR_Y, S.AXLE_Z), (-1, 0, 0)),
]
BY_ID = {p.id: p for p in PARTS}
MIRROR = {p.id: p.id[:-1] + "r" for p in PARTS if p.side == "l" and p.kind != "sensor"}     # left id -> right id
MIRROR.update({f"sensor_{end}_{i}": f"sensor_{end}_{5 - i}" for end in SENSOR_ENDS for i in (1, 2)})
