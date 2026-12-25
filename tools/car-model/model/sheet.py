"""A drawing sheet: curves drawn over one chart become trimmed surface panels and their lines.

Authoring works like a blueprint. On a sheet you draw
  cut      a panel boundary (door gap, window edge, wheel arch) — it separates regions;
  seam     a boundary that was drawn on another sheet, imported as 3D points — also separates,
           and its points keep their 3D position, so two sheets meet without a gap;
  feature  a line that is only drawn (crease, moulding, handle);
and you drop a `region` seed inside every area that is to become a panel. Curves may cross or end
on each other: the triangulation sorts that out. Areas without a seed are thrown away.

Needs Blender (mathutils' constrained Delaunay triangulation).
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

import numpy as np

import curves as K
from charts import Chart, ChartError


@dataclass
class Mesh:
    verts: np.ndarray                      # (N, 3)
    normals: np.ndarray                    # (N, 3)
    tris: np.ndarray                       # (M, 3) int

    def mirrored(self) -> "Mesh":
        flip = np.array([-1.0, 1.0, 1.0])
        return Mesh(self.verts * flip, self.normals * flip, self.tris[:, ::-1].copy())

    @staticmethod
    def merge(meshes: list["Mesh"], weld: float = 2e-5, crease_deg: float = 25.0) -> "Mesh":
        """Concatenate, welding vertices closer than `weld` whose normals agree within `crease_deg`.

        Welded normals are averaged, which hides the join between two panels of one smooth surface;
        vertices that meet at a sharper angle (the wall of a relief, a folded edge) stay apart, so the
        crease stays crisp.
        """
        meshes = [m for m in meshes if len(m.tris)]
        if not meshes:
            return Mesh(np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64))
        v = np.concatenate([m.verts for m in meshes])
        n = np.concatenate([m.normals for m in meshes])
        off = np.cumsum([0] + [len(m.verts) for m in meshes[:-1]])
        t = np.concatenate([m.tris + o for m, o in zip(meshes, off)])
        key = np.round(v / weld).astype(np.int64)
        _, inv, counts = np.unique(key, axis=0, return_inverse=True, return_counts=True)
        inv = inv.ravel()
        # split every group of coincident vertices into clusters of like normals
        cluster = np.zeros(len(v), dtype=np.int64)
        limit = np.cos(np.radians(crease_deg))
        order = np.argsort(inv, kind="stable")
        starts = np.concatenate([[0], np.cumsum(counts)])
        for g in np.flatnonzero(counts > 1):
            idx = order[starts[g]:starts[g + 1]]
            seeds = [n[idx[0]]]
            for i in idx[1:]:
                dots = [float(n[i] @ sd) for sd in seeds]
                best = int(np.argmax(dots))
                if dots[best] >= limit:
                    cluster[i] = best
                else:
                    cluster[i] = len(seeds)
                    seeds.append(n[i])
        _, first, inv2 = np.unique(np.stack([inv, cluster], axis=1), axis=0, return_index=True, return_inverse=True)
        inv2 = inv2.ravel()
        nn = np.zeros((len(first), 3))
        np.add.at(nn, inv2, n)
        nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
        t = inv2[t]
        t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
        return Mesh(v[first], nn, t)

    def area(self) -> float:
        a, b, c = (self.verts[self.tris[:, k]] for k in range(3))
        return float(np.linalg.norm(np.cross(b - a, c - a), axis=1).sum() / 2)


@dataclass
class Panel:
    name: str
    part: str
    material: str
    mesh: Mesh


@dataclass
class Line:
    name: str                              # the curve it came from
    role: str                              # edges | detail | ...
    parts: frozenset                       # the parts it borders (one for a feature or an outer edge)
    segs: np.ndarray                       # (N, 2, 3)


@dataclass
class Result:
    panels: list[Panel]
    lines: list[Line]
    curves3d: dict                         # curve name -> (points (N,3), normals (N,3)) as drawn, lifted


@dataclass
class _Curve:
    name: str
    kind: str                              # cut | seam | feature
    uv: np.ndarray
    role: str = "edges"
    pins: np.ndarray | None = None         # (N, 3) for seams
    pin_normals: np.ndarray | None = None


def _smooth_normals(verts: np.ndarray, tris: np.ndarray, like: np.ndarray) -> np.ndarray:
    """Vertex normals from the faces, pointing the way `like` does; flat across the car's centre plane."""
    a, b, c = (verts[tris[:, k]] for k in range(3))
    fn = np.cross(b - a, c - a)
    acc = np.zeros_like(verts)
    for k in range(3):
        np.add.at(acc, tris[:, k], fn)
    acc[np.einsum("ij,ij->i", acc, like) < 0] *= -1
    acc[np.abs(verts[:, 0]) < 1e-6, 0] = 0.0
    n = acc / np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
    bad = ~np.isfinite(n).all(axis=1) | (np.linalg.norm(acc, axis=1) < 1e-12)
    n[bad] = like[bad]
    return n


@dataclass
class Sheet:
    chart: Chart
    name: str = ""
    lattice: float = 0.05                  # interior vertex spacing, metres
    edge_step: float = 0.025               # longest boundary segment
    curves: list[_Curve] = field(default_factory=list)
    regions: list[tuple] = field(default_factory=list)

    # ---- authoring
    def cut(self, name: str, uv, closed: bool = False, role: str = "edges") -> None:
        self._add(name, "cut", uv, closed, role)

    def feature(self, name: str, uv, closed: bool = False, role: str = "edges") -> None:
        self._add(name, "feature", uv, closed, role)

    def seam(self, name: str, pts3d: np.ndarray, normals: np.ndarray | None = None, role: str = "edges") -> None:
        pts3d = np.asarray(pts3d, dtype=np.float64)
        self.curves.append(_Curve(name, "seam", self.chart.uv_of(pts3d), role, pts3d, normals))

    def region(self, name: str, seed, part: str, material: str = "paint", chart: Chart | None = None,
               lift: float = 0.0, foot: tuple = ()) -> None:
        """`chart`: a surface of its own for the inside of this region (a smooth pane); its rim stays on the sheet's.

        `lift`: relief. The region stands this far off the skin (negative: sunk into it), measured
        along the skin's normal, except where it touches the curves named in `foot`, which stay on
        the skin. Draw a second curve just inside the foot to say how wide the wall between them is.
        """
        self.regions.append((name, np.asarray(seed, dtype=np.float64), part, material, chart, float(lift), tuple(foot)))

    def lifted(self, name: str) -> tuple[np.ndarray, np.ndarray]:
        """3D points and normals of a curve drawn here — what another sheet imports as a seam."""
        c = next(c for c in self.curves if c.name == name)
        if c.pins is not None:
            return c.pins, c.pin_normals
        return self.chart.lift(c.uv, what=f"curve '{name}' of sheet '{self.name}'"), self.chart.normal(c.uv)

    def transfer(self, name: str, other: "Sheet", kind: str = "cut", role: str = "edges", new_name: str | None = None) -> None:
        """Redraw a curve of another sheet on this one (through 3D); it is lifted again by this chart."""
        pts, _ = other.lifted(name)
        self.curves.append(_Curve(new_name or name, kind, self.chart.uv_of(pts), role))

    def _add(self, name, kind, uv, closed, role):
        uv = np.asarray(uv, dtype=np.float64)
        if closed and np.linalg.norm(uv[0] - uv[-1]) > 1e-9:
            uv = np.vstack([uv, uv[:1]])
        dense = K.simplify(K.resample(uv, 0.004), 4e-4)
        out = [dense[:1]]
        for a, b in zip(dense[:-1], dense[1:]):      # no boundary segment longer than edge_step
            n = max(1, int(np.ceil(np.linalg.norm(b - a) / self.edge_step)))
            out.append(a + (b - a) * (np.arange(1, n + 1) / n)[:, None])
        uv = np.vstack(out)
        if closed:
            uv[-1] = uv[0]
        self.curves.append(_Curve(name, kind, uv, role))

    # ---- building
    def build(self) -> Result:
        from mathutils import Vector
        from mathutils.geometry import delaunay_2d_cdt

        chart = self.chart
        pts, edges, edge_curve, pin, pin_n = [], [], [], {}, {}
        for ci, c in enumerate(self.curves):
            base = len(pts)
            pts.extend(c.uv)
            for i in range(len(c.uv) - 1):
                edges.append((base + i, base + i + 1))
                edge_curve.append(ci)
            if c.pins is not None:
                for i in range(len(c.uv)):
                    pin[base + i] = c.pins[i]
                    if c.pin_normals is not None:
                        pin_n[base + i] = c.pin_normals[i]
        n_curve_pts = len(pts)
        cp = np.array(pts)
        pts.extend(self._lattice(cp))
        co, out_edges, faces, orig_verts, orig_edges, _ = delaunay_2d_cdt(
            [Vector(p) for p in pts], edges, [], 0, 1e-7, True)
        V = np.array([tuple(v) for v in co])
        T = np.array([f for f in faces if len(f) == 3], dtype=np.int64)
        if len(T) == 0:
            raise ValueError(f"sheet '{self.name}': nothing to triangulate")

        # edge -> triangles, and which curves each output edge lies on
        tri_of = defaultdict(list)
        for ti, t in enumerate(T):
            for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                tri_of[(min(a, b), max(a, b))].append(ti)
        edge_curves = {}
        for (a, b), src in zip(out_edges, orig_edges):
            if src:
                edge_curves[(min(a, b), max(a, b))] = sorted({edge_curve[s] for s in src})
        blocking = {e for e, cs in edge_curves.items() if any(self.curves[c].kind != "feature" for c in cs)}

        # flood-fill each region from its seed
        label = np.full(len(T), -1, dtype=np.int64)
        A, B, Cc = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
        d = (B[:, 0] - A[:, 0]) * (Cc[:, 1] - A[:, 1]) - (Cc[:, 0] - A[:, 0]) * (B[:, 1] - A[:, 1])
        for ri, (rname, seeds, *_) in enumerate(self.regions):
          for seed in np.atleast_2d(seeds):                     # a region cut into pieces takes one seed per piece
            w0 = ((B[:, 0] - seed[0]) * (Cc[:, 1] - seed[1]) - (Cc[:, 0] - seed[0]) * (B[:, 1] - seed[1])) / d
            w1 = ((Cc[:, 0] - seed[0]) * (A[:, 1] - seed[1]) - (A[:, 0] - seed[0]) * (Cc[:, 1] - seed[1])) / d
            hit = np.flatnonzero((w0 >= -1e-9) & (w1 >= -1e-9) & (w0 + w1 <= 1 + 1e-9))
            if len(hit) == 0:
                raise ValueError(f"sheet '{self.name}': the seed of region '{rname}' is outside the drawing")
            stack = [int(hit[0])]
            while stack:
                ti = stack.pop()
                if label[ti] == ri:
                    continue
                if label[ti] != -1:
                    other = self.regions[label[ti]][0]
                    raise ValueError(f"sheet '{self.name}': regions '{rname}' and '{other}' are not separated by a cut")
                label[ti] = ri
                t = T[ti]
                for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                    e = (min(a, b), max(a, b))
                    if e in blocking:
                        continue
                    stack.extend(tj for tj in tri_of[e] if label[tj] == -1)
        for e, ts in tri_of.items():                            # an open outline lets a region reach the rim
            if len(ts) == 1 and label[ts[0]] >= 0 and e not in blocking:
                rname = self.regions[label[ts[0]]][0]
                at = V[list(e)].mean(axis=0)
                raise ValueError(f"sheet '{self.name}': region '{rname}' leaked out of its outline "
                                 f"(reached the rim near u={at[0]:.3f}, v={at[1]:.3f})")

        # 3D positions and normals
        used = np.zeros(len(V), dtype=bool)
        used[T[label >= 0].ravel()] = True
        P = np.full((len(V), 3), np.nan)
        N = np.full((len(V), 3), np.nan)
        for k, src in enumerate(orig_verts):
            for s in src:
                if s in pin:
                    P[k] = pin[s]
                    if s in pin_n:
                        N[k] = pin_n[s]
                    break
        for (a, b), src in zip(out_edges, orig_edges):          # vertices born on a seam where curves cross
            for s in src:
                i, j = edges[s]
                if i in pin and j in pin:
                    d = cp[j] - cp[i]
                    for k in (a, b):
                        if np.isnan(P[k, 0]):
                            t = float(np.clip((V[k] - cp[i]) @ d / max(d @ d, 1e-18), 0, 1))
                            P[k] = pin[i] + t * (pin[j] - pin[i])
                            if i in pin_n and j in pin_n:
                                N[k] = pin_n[i] + t * (pin_n[j] - pin_n[i])
        free = used & np.isnan(P[:, 0])
        if free.any():
            h = chart.height_at(V[free])
            bad = ~np.isfinite(h)
            if bad.any():
                idx = np.flatnonzero(free)[bad]
                owners = sorted({self.regions[label[ti]][0] for ti in np.flatnonzero(label >= 0)
                                 if np.isin(T[ti], idx).any()})
                first = V[idx[0]]
                raise ChartError(f"sheet '{self.name}': {len(idx)} points of {', '.join(owners) or 'a panel'} have no "
                                 f"surface on chart '{chart.name}' (first at u={first[0]:.3f}, v={first[1]:.3f})")
            P[free] = chart.point(V[free], h)
        need_n = used & np.isnan(N[:, 0])
        if need_n.any():
            nn = chart.normal(V[need_n])
            N[need_n] = np.where(np.isfinite(nn), nn, chart.direction)
        N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)

        # panels
        flip = float(np.cross(chart.u_axis, chart.v_axis) @ chart.direction) < 0
        panels = []
        curve_verts = defaultdict(set)
        on_seam = np.zeros(len(V), dtype=bool)
        for e, cs in edge_curves.items():
            for c in cs:
                curve_verts[self.curves[c].name].update(e)
                if self.curves[c].kind == "seam":
                    on_seam[list(e)] = True
        # a vertex follows a pane only if every panel around it is on that same pane (and it is not shared with another sheet)
        own_of_tri = np.array([id(self.regions[r][4]) if r >= 0 and self.regions[r][4] is not None else 0 for r in label])
        off_pane = {}
        for key in set(own_of_tri.tolist()) - {0}:
            mixed = np.zeros(len(V), dtype=bool)
            mixed[T[own_of_tri != key].ravel()] = True
            off_pane[key] = mixed | on_seam
        Pline = P.copy()                                         # where the drawn lines go: on panes and reliefs too
        for ri, (rname, _, part, material, own, lift, foot) in enumerate(self.regions):
            t = T[label == ri]
            if len(t) == 0:
                raise ValueError(f"sheet '{self.name}': region '{rname}' is empty")
            area2 = ((V[t[:, 1], 0] - V[t[:, 0], 0]) * (V[t[:, 2], 1] - V[t[:, 0], 1])
                     - (V[t[:, 2], 0] - V[t[:, 0], 0]) * (V[t[:, 1], 1] - V[t[:, 0], 1]))
            t = np.where((area2 < 0)[:, None] ^ flip, t[:, ::-1], t)
            ids, inv = np.unique(t, return_inverse=True)
            pp, nn = P[ids].copy(), N[ids].copy()
            if own is not None:
                h = own.height_at(V[ids])
                inner = ~off_pane[id(own)][ids] & np.isfinite(h)
                pp[inner] = own.point(V[ids][inner], h[inner])
                Pline[ids[inner]] = pp[inner]
                on = own.normal(V[ids])
                good = np.isfinite(on).all(axis=1)
                nn[good] = on[good]
            if lift:
                missing = [f for f in foot if f not in curve_verts]
                if missing:
                    raise ValueError(f"sheet '{self.name}': region '{rname}' stands on unknown curve(s) {', '.join(missing)}")
                grounded = np.isin(ids, np.array(sorted(set().union(*(curve_verts[f] for f in foot))), dtype=np.int64))
                pp[~grounded] += lift * nn[~grounded]
                Pline[ids[~grounded]] = pp[~grounded]
                # the face keeps the skin's normals; the wall (every triangle that touches the foot) gets its own
                # vertices and normals, so the edge between the two is crisp whatever the triangles look like
                tri = inv.reshape(-1, 3)
                wall = grounded[tri].any(axis=1)
                if wall.any():                                  # (none: a region moved as a whole, inside another relief)
                    wids, winv = np.unique(tri[wall], return_inverse=True)
                    fids, finv = np.unique(tri[~wall], return_inverse=True)
                    wn = _smooth_normals(pp[wids], winv.reshape(-1, 3), nn[wids])
                    inv = np.concatenate([finv.reshape(-1), winv.reshape(-1) + len(fids)])
                    pp, nn = np.vstack([pp[fids], pp[wids]]), np.vstack([nn[fids], wn])
            panels.append(Panel(rname, part, material, Mesh(pp, nn, inv.reshape(-1, 3))))

        # lines: every drawn curve, where it touches a kept region
        bucket = defaultdict(list)
        for e, cs in edge_curves.items():
            sides = [label[ti] for ti in tri_of[e]]
            parts = frozenset(self.regions[r][2] for r in sides if r >= 0)
            if not parts:
                continue
            spur = len(sides) == 2 and sides[0] == sides[1]      # a cut that separates nothing here
            for c in cs:
                cur = self.curves[c]
                if cur.role == "none" or (spur and cur.kind != "feature"):
                    continue
                bucket[(c, parts)].append(e)
        lines = [Line(self.curves[c].name, self.curves[c].role, parts, np.stack([Pline[[a, b]] for a, b in es]))
                 for (c, parts), es in bucket.items()]

        curves3d = {}
        for c in self.curves:
            if c.kind == "seam":
                continue
            h = chart.height_at(c.uv)
            if np.isfinite(h).all():
                curves3d[c.name] = (chart.point(c.uv, h), chart.normal(c.uv))
        return Result(panels, lines, curves3d)

    def _lattice(self, cp: np.ndarray) -> list:
        """Interior points, evenly spaced ON THE SURFACE (not on the chart) and kept clear of the curves.

        Candidates come from a fine hexagonal grid on the chart; one is kept if it is at least 0.9
        lattice from the points already kept and half a lattice from every curve, measured in 3D.
        So a face the chart sees at a slant gets as many vertices per square metre as one seen head-on.
        """
        s = self.lattice
        fine = s * 0.5
        lo, hi = cp.min(axis=0), cp.max(axis=0)
        rows = np.arange(lo[1], hi[1], fine * 0.866)
        out = []
        for k, v in enumerate(rows):
            u = np.arange(lo[0] + (fine / 2 if k % 2 else 0), hi[0], fine)
            out.append(np.stack([u, np.full_like(u, v)], axis=1))
        g = np.vstack(out) if out else np.zeros((0, 2))
        if len(g) == 0:
            return []
        h = self.chart.height_at(g)
        g, h = g[np.isfinite(h)], h[np.isfinite(h)]
        p3 = self.chart.point(g, h)
        dense = np.vstack([K.resample(c.uv, s * 0.3) for c in self.curves])
        dh = self.chart.height_at(dense)
        block = self.chart.point(dense[np.isfinite(dh)], dh[np.isfinite(dh)])

        cells: dict = defaultdict(list)                        # spatial hash, cell = one lattice

        def key(q):
            return (int(np.floor(q[0] / s)), int(np.floor(q[1] / s)), int(np.floor(q[2] / s)))

        for q in block:
            cells[key(q)].append((q[0], q[1], q[2], (0.5 * s) ** 2))
        keep = []
        r_keep = (0.9 * s) ** 2
        for i, q in enumerate(p3):
            kx, ky, kz = key(q)
            ok = True
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for dz in (-1, 0, 1):
                        for (x, y, z, r2) in cells.get((kx + dx, ky + dy, kz + dz), ()):
                            if (x - q[0]) ** 2 + (y - q[1]) ** 2 + (z - q[2]) ** 2 < r2:
                                ok = False
                                break
                        if not ok:
                            break
                    if not ok:
                        break
                if not ok:
                    break
            if ok:
                cells[(kx, ky, kz)].append((q[0], q[1], q[2], r_keep))
                keep.append(i)
        return [tuple(q) for q in g[keep]]
