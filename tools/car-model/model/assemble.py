"""Build the whole car from the authored outlines: surfaces and lines per part, both halves."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

import numpy as np

import charts as C
import engine_bay as EB
import fittings as F
import mirrors as M
import outlines as O
import parts as PT
import spec as S
import wheels as W
from sheet import Line, Mesh, Panel

MIRROR = PT.MIRROR                      # left part id -> right part id; anything else is centred or symmetric


@dataclass
class Car:
    panels: list[Panel] = field(default_factory=list)      # both halves, car coordinates
    lines: list[Line] = field(default_factory=list)
    origins: dict = field(default_factory=dict)            # part id -> pivot found while building (else the table's)
    info: dict = field(default_factory=dict)               # part id -> extras found while building

    def surfaces(self):
        """(part, material, mesh) — panels of one part and material welded into one mesh."""
        groups = defaultdict(list)
        for p in self.panels:
            groups[(p.part, p.material)].append(p.mesh)
        for (part, material), meshes in sorted(groups.items()):
            yield part, material, Mesh.merge(meshes)

    def summary(self) -> str:
        tris = sum(len(m.tris) for _, _, m in self.surfaces())
        segs = sum(len(l.segs) for l in self.lines)
        return f"{len(self.panels)} panels, {tris} triangles, {segs} raw line segments"

    def add(self, panels, lines, mirror: bool = True) -> None:
        """Add left-half (or centred) pieces, and their mirror images."""
        for p in panels:
            self.panels.append(p)
            if mirror:
                self.panels.append(Panel(p.name + "~", MIRROR.get(p.part, p.part), p.material, p.mesh.mirrored()))
        for l in lines:
            self.lines.append(l)
            if mirror:
                self.lines.append(Line(l.name, l.role, frozenset(MIRROR.get(q, q) for q in l.parts),
                                       l.segs * np.array([-1.0, 1.0, 1.0])))


def build(charts=None) -> Car:
    car = Car()
    sheets = O.build_sheets(charts or C.load(S.SHAPE))
    for sheet in sheets.values():
        res = sheet.build()
        car.add(res.panels, res.lines)
    for wid in ("wheel_fl", "wheel_rl"):
        car.add(*W.wheel(wid))
    side = sheets["side"]
    for arch in ("arch_front", "arch_rear"):
        car.add([Panel(arch + "_liner", "body", "dark", W.liner(side.lifted(arch)[0]))], [])
    car.add([Panel("floor", "body", "dark", W.floor())], [], mirror=False)
    car.add(*M.mirror("mirror_l"))
    F.place_sensors(car)
    car.add(*F.sensor_bands(car), mirror=False)
    car.add(*F.badge(car, "body", ("body", "bonnet"), 0.74, -1.0), mirror=False)
    car.add(*F.badge(car, "tailgate", ("tailgate",), 1.03, 1.0), mirror=False)
    car.add(*F.third_brake_lamp(car), mirror=False)
    car.add([], F.defroster(car), mirror=False)
    car.add(*F.rear_wiper(car), mirror=False)
    car.add(*F.aerial(car), mirror=False)
    car.add([], F.fuel_flap(car), mirror=False)
    car.add(*EB.build(car), mirror=False)
    return car
