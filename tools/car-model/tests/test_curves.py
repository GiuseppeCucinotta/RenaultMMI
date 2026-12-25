"""python3 -m unittest tests/test_curves.py -v   (pure numpy)"""

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "model"))
import curves as K  # noqa: E402


def max_turn_deg(p):
    d = np.diff(p, axis=0)
    d = d[np.linalg.norm(d, axis=1) > 1e-9]
    a = np.unwrap(np.arctan2(d[:, 1], d[:, 0]))
    return np.degrees(np.abs(np.diff(a)).max())


class Path_(unittest.TestCase):
    def test_smooth_run_passes_through_its_points(self):
        pts = [(0, 0, 0), (1, 0.4), (2, 0.5), (3, 0.1, 0)]
        p = K.path(pts, step=0.01)
        for q in pts:
            self.assertLess(np.linalg.norm(p - np.array(q[:2]), axis=1).min(), 1e-9)
        self.assertLess(max_turn_deg(p), 3)

    def test_sharp_corner_is_kept(self):
        p = K.path([(0, 0, 0), (1, 0, 0), (1, 1, 0)], step=0.05)
        self.assertLess(np.linalg.norm(p - np.array([1.0, 0.0]), axis=1).min(), 1e-12)
        self.assertGreater(max_turn_deg(p), 89)

    def test_rounded_rectangle_is_closed_and_has_no_sharp_turn(self):
        p = K.path([(0, 0, 0.1), (2, 0, 0.1), (2, 1, 0.1), (0, 1, 0.1)], closed=True, step=0.01)
        self.assertTrue(np.allclose(p[0], p[-1]))
        self.assertLess(max_turn_deg(p), 20)
        self.assertGreater(np.linalg.norm(p - np.array([2.0, 0.0]), axis=1).min(), 0.02)   # the corner is cut
        self.assertTrue((p[:, 0] > -1e-9).all() and (p[:, 0] < 2 + 1e-9).all())
        self.assertAlmostEqual(K.length(p), 6 - 8 * 0.1 + 4 * 0.166, delta=0.06)

    def test_all_smooth_closed_path_is_a_loop_through_its_points(self):
        pts = [(1, 0), (0, 1), (-1, 0), (0, -1)]
        p = K.path(pts, closed=True, step=0.02)
        self.assertTrue(np.allclose(p[0], p[-1]))
        r = np.linalg.norm(p, axis=1)
        self.assertGreater(r.min(), 0.85)      # a 4-point spline flattens a little between points
        self.assertLess(r.max(), 1.1)
        for q in pts:
            self.assertLess(np.linalg.norm(p - np.array(q), axis=1).min(), 1e-6)
        self.assertAlmostEqual(K.length(p), 2 * np.pi, delta=0.4)        # one loop, not 3/4 or 5/4 of one


class Tools(unittest.TestCase):
    def test_resample_and_simplify(self):
        line = np.array([[0.0, 0], [1, 0]])
        self.assertEqual(len(K.resample(line, 0.1)), 11)
        dense = K.arc((0, 0), 0.3, 0, 90, step=0.002)
        slim = K.simplify(dense, 0.003)
        self.assertLessEqual(len(slim), 12)
        self.assertEqual(len(K.simplify(K.resample(line, 0.01), 1e-6)), 2)

    def test_inside(self):
        sq = np.array([[0.0, 0], [1, 0], [1, 1], [0, 1], [0, 0]])
        got = K.inside(sq, np.array([[0.5, 0.5], [1.5, 0.5], [0.5, -0.1], [0.01, 0.99]]))
        self.assertEqual(got.tolist(), [True, False, False, True])

    def test_arc(self):
        a = K.arc((1, 2), 0.5, 0, 180, step=0.01)
        self.assertTrue(np.allclose(a[0], [1.5, 2]) and np.allclose(a[-1], [0.5, 2]))
        self.assertLess(np.abs(np.linalg.norm(a - np.array([1, 2]), axis=1) - 0.5).max(), 1e-12)


class InsetTest(unittest.TestCase):
    def test_inwards_whichever_way_round_and_closed(self):
        square = np.array([(0, 0), (2, 0), (2, 2), (0, 2), (0, 0)], dtype=float)
        dense = K.resample(square, 0.05)
        for poly in (dense, dense[::-1]):
            q = K.inset(poly, 0.1)
            self.assertTrue(np.allclose(q[0], q[-1]))
            self.assertGreater(q[:, 0].min(), 0.02)
            self.assertLess(q[:, 0].max(), 1.98)
            mid = q[(np.abs(q[:, 1] - 1.0) < 0.3) & (q[:, 0] < 1.0)]
            self.assertLess(np.abs(mid[:, 0] - 0.1).max(), 1e-6)


if __name__ == "__main__":
    unittest.main()
