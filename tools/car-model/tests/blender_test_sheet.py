"""Sheet triangulation (needs mathutils): run through tests/run_in_blender.py"""

import unittest

import numpy as np

import charts as C
import curves as K
from sheet import Mesh, Sheet


def dome(step=0.01, nan_corner=False):
    us = np.arange(-1.0, 1.0001, step)
    U, V = np.meshgrid(us, us, indexing="ij")
    h = 0.3 - 0.2 * (U * U + V * V)
    if nan_corner:
        h[U + V > 1.2] = np.nan
    return C.Chart("dome", np.zeros(3), np.array([1.0, 0, 0]), np.array([0, 1.0, 0]), np.array([0, 0, 1.0]),
                   us[0], us[0], step, h)


SQUARE = [(-0.5, -0.5, 0), (0.5, -0.5, 0), (0.5, 0.5, 0), (-0.5, 0.5, 0)]


class Build(unittest.TestCase):
    def test_square_with_a_round_hole(self):
        s = Sheet(dome(), "t", lattice=0.06)
        s.cut("outline", K.path(SQUARE, closed=True), closed=True)
        hole = K.arc((0, 0), 0.2, 0, 360)
        s.cut("hole", hole, closed=True)
        s.region("plate", (0.4, 0.4), "body")
        r = s.build()
        m = r.panels[0].mesh
        self.assertAlmostEqual(m.area(), (1 - np.pi * 0.04) * 1.02, delta=0.03)     # dome is slightly larger than flat
        cen = m.verts[m.tris].mean(axis=1)
        self.assertGreater(np.hypot(cen[:, 0], cen[:, 1]).min(), 0.19)              # nothing inside the hole
        self.assertLess(np.abs(m.verts[:, :2]).max(), 0.5 + 1e-9)                    # nothing outside the outline
        self.assertLess(np.abs(m.verts[:, 2] - (0.3 - 0.2 * (m.verts[:, :2] ** 2).sum(1))).max(), 1e-3)
        n = np.cross(m.verts[m.tris[:, 1]] - m.verts[m.tris[:, 0]], m.verts[m.tris[:, 2]] - m.verts[m.tris[:, 0]])
        self.assertTrue((n[:, 2] > 0).all())                                         # all facing out of the chart
        self.assertTrue((m.normals[:, 2] > 0.8).all())
        names = {(l.name, tuple(sorted(l.parts))) for l in r.lines}
        self.assertEqual(names, {("outline", ("body",)), ("hole", ("body",))})

    def test_relief_stands_off_the_skin_except_at_its_foot(self):
        s = Sheet(dome(), "t", lattice=0.06)
        s.cut("outline", K.path(SQUARE, closed=True), closed=True)
        foot = K.arc((0, 0), 0.20, 0, 360)
        s.cut("boss", foot, closed=True)
        s.feature("boss_face", K.arc((0, 0), 0.17, 0, 360), closed=True, role="none")
        s.region("plate", (0.4, 0.4), "body")
        s.region("boss", (0.0, 0.0), "body", lift=0.02, foot=("boss",))
        r = s.build()
        boss = next(p for p in r.panels if p.name == "boss").mesh
        rad = np.hypot(boss.verts[:, 0], boss.verts[:, 1])
        skin = 0.3 - 0.2 * rad ** 2
        off = boss.verts[:, 2] - skin
        self.assertLess(np.abs(off[rad > 0.199]).max(), 2e-3)                        # the foot is on the skin
        self.assertTrue((off[rad < 0.172] > 0.017).all())                            # the face is 20 mm proud
        self.assertTrue((boss.normals[rad < 0.10, 2] > 0.95).all())                  # the face looks up
        wall = (rad > 0.172) & (rad < 0.199)
        self.assertTrue((np.hypot(boss.normals[rad > 0.199, 0], boss.normals[rad > 0.199, 1]) > 0.3).all() or wall.sum() == 0)
        self.assertNotIn("boss_face", {l.name for l in r.lines})                     # the face outline is not drawn
        with self.assertRaises(ValueError):
            t = Sheet(dome(), "t", lattice=0.06)
            t.cut("outline", K.path(SQUARE, closed=True), closed=True)
            t.region("plate", (0.4, 0.4), "body", lift=0.01, foot=("nowhere",))
            t.build()

    def test_two_regions_share_their_cut_exactly(self):
        s = Sheet(dome(), "t", lattice=0.06)
        s.cut("outline", K.path(SQUARE, closed=True), closed=True)
        s.cut("split", np.array([[0.1, -0.5], [-0.1, 0.5]]))
        s.region("left", (-0.4, 0.0), "door")
        s.region("right", (0.4, 0.0), "body")
        r = s.build()
        a, b = (p.mesh for p in r.panels)
        self.assertAlmostEqual(a.area() + b.area(), 1.02, delta=0.02)
        key = lambda m: {tuple(np.round(v, 6)) for v in m.verts}
        shared = key(a) & key(b)
        self.assertGreaterEqual(len(shared), 20)
        for v in shared:                                                             # shared points lie on the cut
            self.assertLess(abs(v[0] + 0.2 * v[1]), 1e-4)
        split = [l for l in r.lines if l.name == "split"]
        self.assertEqual(len(split), 1)
        self.assertEqual(split[0].parts, frozenset({"door", "body"}))
        self.assertAlmostEqual(np.linalg.norm(split[0].segs[:, 0] - split[0].segs[:, 1], axis=1).sum(), 1.03, delta=0.03)

    def test_feature_does_not_separate_and_is_drawn(self):
        s = Sheet(dome(), "t", lattice=0.06)
        s.cut("outline", K.path(SQUARE, closed=True), closed=True)
        s.feature("flap", K.arc((0, 0), 0.15, 0, 360), closed=True, role="detail")
        s.region("plate", (0.4, 0.4), "body")
        r = s.build()
        self.assertAlmostEqual(r.panels[0].mesh.area(), 1.02, delta=0.02)            # the disc inside the feature is kept
        flap = [l for l in r.lines if l.name == "flap"][0]
        self.assertEqual(flap.role, "detail")
        self.assertAlmostEqual(np.linalg.norm(flap.segs[:, 0] - flap.segs[:, 1], axis=1).sum(), 2 * np.pi * 0.15, delta=0.03)

    def test_seam_points_keep_their_3d_position(self):
        s = Sheet(dome(), "t", lattice=0.06)
        top = np.stack([np.linspace(0.5, -0.5, 21), np.full(21, 0.5), np.full(21, 0.9)], axis=1)   # not on the dome
        s.seam("roof_rail", top)
        s.cut("rest", np.array([[-0.5, 0.5], [-0.5, -0.5], [0.5, -0.5], [0.5, 0.5]]))
        s.region("plate", (0.0, 0.0), "body")
        m = s.build().panels[0].mesh
        edge = m.verts[np.abs(m.verts[:, 1] - 0.5) < 1e-9]
        self.assertGreaterEqual(len(edge), 21)
        self.assertLess(np.abs(edge[:, 2] - 0.9).max(), 1e-9)

    def test_lift_outside_chart_raises(self):
        s = Sheet(dome(nan_corner=True), "t", lattice=0.06)
        s.cut("outline", K.path([(0, 0, 0), (0.9, 0, 0), (0.9, 0.9, 0), (0, 0.9, 0)], closed=True), closed=True)
        s.region("wing", (0.3, 0.3), "body")
        with self.assertRaises(C.ChartError) as e:
            s.build()
        self.assertIn("wing", str(e.exception))

    def test_open_outline_is_reported(self):
        s = Sheet(dome(), "t", lattice=0.06)
        s.cut("outline", K.path(SQUARE[:3] + [(-0.5, 0.5, 0)]))                      # not closed
        s.cut("far", np.array([[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9], [-0.9, -0.9]]), role="none")
        s.region("plate", (0.0, 0.0), "body")
        s.region("outside", (0.8, 0.0), "body")
        with self.assertRaises(ValueError) as e:
            s.build()
        self.assertIn("not separated", str(e.exception))

    def test_region_reaching_the_rim_is_reported(self):
        s = Sheet(dome(), "t", lattice=0.06)
        s.cut("outline", K.path(SQUARE[:3] + [(-0.5, 0.5, 0)]))
        s.region("plate", (0.0, 0.0), "body")
        with self.assertRaises(ValueError) as e:
            s.build()
        self.assertIn("leaked", str(e.exception))


class Meshes(unittest.TestCase):
    def test_weld_keeps_a_crease(self):
        tri = np.array([[0, 1, 2]])
        flat = Mesh(np.array([(0, 0, 0), (1, 0, 0), (0, 1, 0)], float), np.tile([0, 0, 1.0], (3, 1)), tri)
        tilted = np.array([0, np.sin(0.2), np.cos(0.2)])                               # 11 degrees off: one surface
        soft = Mesh(np.array([(0, 0, 0), (1, 0, 0), (0, -1, 0)], float), np.tile(tilted, (3, 1)), tri[:, ::-1])
        wall = Mesh(np.array([(0, 0, 0), (1, 0, 0), (0, 0, -1)], float), np.tile([0, -1.0, 0], (3, 1)), tri)
        self.assertEqual(len(Mesh.merge([flat, soft]).verts), 4)                       # the shared edge is welded
        m = Mesh.merge([flat, wall])
        self.assertEqual(len(m.verts), 6)                                              # 90 degrees: kept apart
        self.assertEqual(sorted(np.round(m.normals[:, 2]).tolist()), [0, 0, 0, 1, 1, 1])

    def test_mirror_and_weld(self):
        s = Sheet(dome(), "t", lattice=0.06)
        s.cut("half", K.path([(0, -0.5, 0), (0.5, -0.5, 0), (0.5, 0.5, 0), (0, 0.5, 0)], closed=True), closed=True)
        s.region("half", (0.25, 0), "roof")
        m = s.build().panels[0].mesh
        full = Mesh.merge([m, m.mirrored()])
        self.assertAlmostEqual(full.area(), 2 * m.area(), places=9)
        self.assertLess(len(full.verts), 2 * len(m.verts))                           # the centre line was welded
        n = np.cross(full.verts[full.tris[:, 1]] - full.verts[full.tris[:, 0]],
                     full.verts[full.tris[:, 2]] - full.verts[full.tris[:, 0]])
        self.assertTrue((n[:, 2] > 0).all())
