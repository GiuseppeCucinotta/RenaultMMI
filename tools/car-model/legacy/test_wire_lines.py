"""Tests for the wireframe line cleanup (pure numpy): python3 -m unittest tests/test_wire_lines.py -v"""

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wire_lines as W  # noqa: E402


def polyline_segments(points):
    p = np.asarray(points, dtype=float)
    return np.stack([p[:-1], p[1:]], axis=1)


def total_length(segs):
    return float(np.linalg.norm(segs[:, 1] - segs[:, 0], axis=1).sum())


class DropFragments(unittest.TestCase):
    def test_drop_fragments(self):
        short = polyline_segments([(0, 0, 0), (0.01, 0, 0)])                       # 1 cm alone
        chain = polyline_segments([(1, 0, 0), (1.02, 0, 0), (1.04, 0.0, 0), (1.06, 0, 0)])  # 6 cm in 3 pieces
        out = W.clean(np.concatenate([short, chain]))
        self.assertAlmostEqual(total_length(out), 0.06, places=4)
        self.assertTrue(np.all(out[:, :, 0] >= 0.999))


class MergeDuplicates(unittest.TestCase):
    def test_merge_duplicates(self):
        a = polyline_segments([(0, 0, 0), (0.2, 0, 0)])
        near = polyline_segments([(0, 0.0015, 0), (0.2, 0.0015, 0)])   # double stroke, 1.5 mm apart
        far = polyline_segments([(0, 0.008, 0), (0.2, 0.008, 0)])      # a real neighbour, 8 mm apart
        out = W.clean(np.concatenate([a, near, far]))
        self.assertAlmostEqual(total_length(out), 0.4, places=3)


class ChainAndSimplify(unittest.TestCase):
    def test_collinear_collapses(self):
        pts = [(i * 0.01, 0, 0) for i in range(101)]
        out = W.clean(polyline_segments(pts))
        self.assertEqual(len(out), 1)
        self.assertAlmostEqual(total_length(out), 1.0, places=6)

    def test_arc_simplifies_within_tolerance(self):
        a = np.linspace(0, np.pi / 2, 201)
        pts = np.stack([0.3 * np.cos(a), 0.3 * np.sin(a), np.zeros_like(a)], axis=1)
        out = W.clean(polyline_segments(pts))
        self.assertLessEqual(len(out), 20)
        # every output vertex lies on the arc; every arc point is within 3 mm of the output
        verts = out.reshape(-1, 3)
        self.assertTrue(np.allclose(np.linalg.norm(verts[:, :2], axis=1), 0.3, atol=1e-6))
        a0, b0 = out[:, 0][None], out[:, 1][None]
        p = pts[:, None]
        ab = b0 - a0
        t = np.clip(np.sum((p - a0) * ab, axis=2) / np.sum(ab * ab, axis=2), 0, 1)
        d = np.linalg.norm(p - (a0 + t[..., None] * ab), axis=2).min(axis=1)
        self.assertLessEqual(d.max(), 0.003 + 1e-9)


class TangentNoise(unittest.TestCase):
    def test_tangent_plane_noise_is_dropped(self):
        rng = np.random.default_rng(7)
        starts = rng.uniform(-0.5, 0.5, size=(500, 3)) * [1, 1, 0]
        d = rng.normal(size=(500, 3)) * [1, 1, 0]
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        lens = rng.uniform(0.001, 0.004, size=(500, 1))
        noise = np.stack([starts, starts + d * lens], axis=1)
        line = polyline_segments([(0, 1, 0), (0.3, 1, 0)])
        out = W.clean(np.concatenate([noise, line]))
        self.assertAlmostEqual(total_length(out), 0.3, places=4)


if __name__ == "__main__":
    unittest.main()
