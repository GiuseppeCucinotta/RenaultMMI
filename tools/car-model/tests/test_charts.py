"""python3 -m unittest tests/test_charts.py -v   (pure numpy, no Blender)"""

import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "model"))
import charts as C  # noqa: E402


def sphere_chart(step=0.005, r=0.5):
    us = np.arange(-0.4, 0.4001, step)
    U, V = np.meshgrid(us, us, indexing="ij")
    h = np.sqrt(np.maximum(r * r - U * U - V * V, 0))
    return C.Chart("ball", np.zeros(3), np.array([1.0, 0, 0]), np.array([0, 1.0, 0]), np.array([0, 0, 1.0]),
                   us[0], us[0], step, h)


class Lift(unittest.TestCase):
    def test_sphere_lifts_within_half_a_millimetre(self):
        c = sphere_chart()
        rng = np.random.default_rng(1)
        uv = rng.uniform(-0.3, 0.3, (500, 2))
        p = c.lift(uv)
        self.assertLess(np.abs(np.linalg.norm(p, axis=1) - 0.5).max(), 5e-4)

    def test_normals_point_out_of_the_sphere(self):
        c = sphere_chart()
        uv = np.array([[0.1, 0.2], [-0.25, 0.05]])
        p, n = c.lift(uv), c.normal(uv)
        self.assertLess(np.abs(n - p / 0.5).max(), 0.01)

    def test_lift_outside_chart_raises(self):
        c = sphere_chart()
        with self.assertRaises(C.ChartError) as e:
            c.lift(np.array([[0.0, 0.0], [0.9, 0.0]]), what="door_fl")
        self.assertIn("door_fl", str(e.exception))
        self.assertIn("ball", str(e.exception))

    def test_lift_on_missing_data_raises(self):
        c = sphere_chart()
        h = c.height.copy()
        h[70:90, 70:90] = np.nan
        c = C.Chart(c.name, c.origin, c.u_axis, c.v_axis, c.direction, c.u0, c.v0, c.step, h)
        self.assertFalse(c.valid(np.array([[0.0, 0.0]]))[0])
        with self.assertRaises(C.ChartError):
            c.lift(np.array([[0.0, 0.0]]))


class Smoothing(unittest.TestCase):
    def test_a_tilted_plane_is_left_alone_right_up_to_its_edge(self):
        U, V = np.meshgrid(np.arange(60.0), np.arange(40.0), indexing="ij")
        h = 0.3 * U - 0.1 * V + 2
        out = C.mls(h, 4)
        self.assertLess(np.abs(out - h).max(), 1e-6)

    def test_noise_is_removed(self):
        rng = np.random.default_rng(2)
        U, V = np.meshgrid(np.arange(80.0), np.arange(80.0), indexing="ij")
        h = 0.02 * U
        out = C.mls(h + rng.normal(0, 0.01, h.shape), 5)
        self.assertLess(np.abs(out - h)[10:-10, 10:-10].max(), 0.004)

    def test_missing_and_masked_samples_are_ignored(self):
        U, V = np.meshgrid(np.arange(50.0), np.arange(50.0), indexing="ij")
        h = 0.1 * U + 1
        bumped = h.copy()
        bumped[20:25, 20:25] += 5          # a handle sticking out
        mask = np.ones(h.shape, dtype=bool)
        mask[20:25, 20:25] = False
        out = C.mls(bumped, 4, mask)
        self.assertLess(np.abs(out - h).max(), 1e-6)
        holed = h.copy()
        holed[10:14, 30:34] = np.nan
        self.assertLess(np.nanmax(np.abs(C.mls(holed, 4) - h)), 1e-6)

    def test_far_from_any_sample_the_result_is_missing(self):
        h = np.full((60, 60), np.nan)
        h[:10] = 1.0
        out = C.mls(h, 3)
        self.assertTrue(np.isnan(out[40, 30]))
        self.assertAlmostEqual(out[5, 30], 1.0, places=6)

    def test_inpaint_fills_a_hole_in_a_plane_exactly(self):
        U, V = np.meshgrid(np.arange(120.0), np.arange(120.0), indexing="ij")
        h = 0.05 * U + 0.02 * V
        hole = (U - 60) ** 2 + (V - 60) ** 2 < 30 ** 2
        out = C.inpaint(np.where(hole, 99.0, h), hole)
        self.assertLess(np.abs(out - h).max(), 1e-5)


class Storage(unittest.TestCase):
    def test_round_trip_keeps_shape_and_missing_data(self):
        c = sphere_chart()
        h = c.height.copy()
        h[:5] = np.nan
        c = C.Chart(c.name, c.origin, c.u_axis, c.v_axis, c.direction, c.u0, c.v0, c.step, h)
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "shape.npz"
            C.save(path, {"ball": c})
            back = C.load(path)["ball"]
        self.assertTrue(np.isnan(back.height[:5]).all())
        self.assertLess(np.nanmax(np.abs(back.height - c.height)), 2e-5)
        self.assertEqual(back.step, c.step)


class FairTest(unittest.TestCase):
    def setUp(self):
        self.u, self.v = np.meshgrid(np.arange(120.0), np.arange(90.0), indexing="ij")
        self.panel = 0.4 + 0.002 * self.u - 0.001 * self.v + 3e-5 * (self.u - 60) ** 2 - 2e-5 * (self.u - 60) * (self.v - 40) + 4e-5 * (self.v - 45) ** 2

    def test_a_curved_panel_stays_where_it_is_even_next_to_missing_data(self):
        h = self.panel.copy()
        h[40:60, 30:50] = np.nan
        out = C.fair(h, 14.0, 5.0)
        inner = np.s_[20:100, 15:75]
        self.assertLess(np.nanmax(np.abs(out - self.panel)[inner]), 2e-4)
        # a plane fit with the same reach flattens it
        self.assertGreater(np.nanmax(np.abs(C.mls(self.panel, 14.0) - self.panel)[inner]), 3e-3)

    def test_lumps_go_and_the_reach_can_differ_by_direction(self):
        lumps = 0.004 * np.sin(2 * np.pi * self.u / 30.0)                 # a ripple along u, 30 px long
        out = C.fair(self.panel + lumps, 14.0, 4.0)
        inner = np.s_[30:90, 15:75]
        self.assertLess(np.abs(out - self.panel)[inner].max(), 0.0006)
        kept = C.fair(self.panel + 0.004 * np.sin(2 * np.pi * self.v / 30.0), 14.0, 4.0)
        self.assertGreater(np.abs(kept - self.panel)[inner].max(), 0.003)   # across the sweep the reach is short: it stays

    def test_too_little_data_in_reach_gives_nan(self):
        h = np.full((60, 60), np.nan)
        h[:10] = 1.0
        out = C.fair(h, 4.0, 4.0)
        self.assertTrue(np.isnan(out[40:]).all())
        self.assertLess(np.abs(out[:8] - 1.0).max(), 1e-6)


class BridgeTest(unittest.TestCase):
    def test_a_plane_is_bridged_exactly_and_a_cut_off_hole_stays_empty(self):
        u, v = np.meshgrid(np.arange(60.0), np.arange(40.0), indexing="ij")
        h = 0.3 + 0.01 * u - 0.02 * v
        hole = np.zeros(h.shape, dtype=bool)
        hole[20:45, 10:30] = True
        out = C.bridge(h, hole)
        self.assertLess(np.abs(out - h).max(), 1e-5)
        # an island of hole inside missing data has nothing to hang from
        h2 = h.copy()
        h2[5:12, 5:12] = np.nan
        hole2 = np.zeros(h.shape, dtype=bool)
        hole2[7:10, 7:10] = True
        self.assertTrue(np.isnan(C.bridge(h2, hole2)[7:10, 7:10]).all())

    def test_a_bump_inside_the_hole_leaves_no_trace(self):
        u, v = np.meshgrid(np.arange(60.0), np.arange(40.0), indexing="ij")
        h = 0.5 + 0.004 * u
        bumped = h + 0.05 * np.exp(-((u - 30) ** 2 + (v - 20) ** 2) / 18.0)
        hole = (u - 30) ** 2 + (v - 20) ** 2 < 15 ** 2
        self.assertLess(np.abs(C.bridge(bumped, hole) - h).max(), 2e-4)


if __name__ == "__main__":
    unittest.main()
