"""Chart heightfields — the car's shape as height maps seen from a few directions (pure numpy).

A chart looks at the car along `-direction`: a point of its plane is `origin + u*u_axis + v*v_axis`
and the surface under it sits `height(u, v)` further along `direction`. Charts are sampled once from
the AI base mesh (model/sample_reference.py), symmetrised left/right, and stored in
reference/shape.npz; the build only ever reads that file.

Frame (Blender world): metres, Z up, the car's front faces -Y, its left (driver) side is +X.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

INVALID = 65535         # heights are stored as uint16 over each chart's own range


class ChartError(ValueError):
    """A point was requested where the chart has no surface under it."""


# ---------------------------------------------------------------- smoothing
def _corr(f: np.ndarray, k: np.ndarray, axis: int) -> np.ndarray:
    """out[p] = sum_t f[p + t] * k[t], t in [-r, r], zero outside the array."""
    r = len(k) // 2
    pad = [(0, 0)] * f.ndim
    pad[axis] = (r, r)
    g = np.pad(f, pad)
    out = np.zeros_like(f, dtype=np.float64)
    n = f.shape[axis]
    for i, w in enumerate(k):
        sl = [slice(None)] * f.ndim
        sl[axis] = slice(i, i + n)
        out += w * g[tuple(sl)]
    return out


def _moments(f: np.ndarray, sigma: float) -> dict:
    r = max(1, int(np.ceil(3 * sigma)))
    t = np.arange(-r, r + 1, dtype=np.float64)
    g = np.exp(-0.5 * (t / sigma) ** 2)
    g /= g.sum()
    k = [g, g * t, g * t * t]
    rows = [_corr(f, k[i], 0) for i in range(3)]
    return {(i, j): _corr(rows[i], k[j], 1) for i in range(3) for j in range(3) if i + j <= 2}


def mls(h: np.ndarray, sigma: float, mask: np.ndarray | None = None, min_weight: float = 0.08) -> np.ndarray:
    """Moving least squares (local plane fit, Gaussian weights of `sigma` pixels).

    Unlike a plain blur it has no bias on a slope or next to missing data, so a smoothed panel
    keeps its place right up to its edge. Samples that are NaN or outside `mask` are ignored; the
    estimate is NaN where the weight of the samples in reach is below `min_weight`.
    """
    m = np.isfinite(h)
    if mask is not None:
        m &= mask
    w = m.astype(np.float64)
    hw = np.where(m, h, 0.0).astype(np.float64)
    S = _moments(w, sigma)
    T = _moments(hw, sigma)
    A = np.empty(h.shape + (3, 3))
    A[..., 0, 0] = S[0, 0]
    A[..., 0, 1] = A[..., 1, 0] = S[1, 0]
    A[..., 0, 2] = A[..., 2, 0] = S[0, 1]
    A[..., 1, 1] = S[2, 0]
    A[..., 1, 2] = A[..., 2, 1] = S[1, 1]
    A[..., 2, 2] = S[0, 2]
    b = np.stack([T[0, 0], T[1, 0], T[0, 1]], axis=-1)
    ok = S[0, 0] > min_weight
    # samples in reach all on one line (or one sample): a plane is undetermined, use their mean
    spread = np.linalg.det(A) / np.maximum(S[0, 0], 1e-12) ** 3
    flat = ok & (spread < 1e-4 * sigma ** 4)
    A[~ok | flat] = np.eye(3)
    out = np.linalg.solve(A, b[..., None])[..., 0, 0]
    out[flat] = (T[0, 0] / np.maximum(S[0, 0], 1e-12))[flat]
    out[~ok] = np.nan
    return out


_QUAD = ((0, 0), (1, 0), (0, 1), (2, 0), (1, 1), (0, 2))


def fair(h: np.ndarray, sigma_u: float, sigma_v: float, min_weight: float = 0.08, ridge: float = 0.02) -> np.ndarray:
    """Fairing: a local *quadratic* fit with Gaussian weights of (sigma_u, sigma_v) pixels.

    A plane fit (`mls`) flattens whatever is curved once its reach nears the radius of the curve; a
    quadratic fit keeps curved panels in place, so its reach can be several times larger and it
    removes the lumps of a sampled shape instead of only its grain. The two sigmas let it reach far
    along the direction a panel sweeps in and stay tight across it. NaN samples are ignored; the
    result is NaN where the weight in reach is below `min_weight`. `ridge` holds the curvature terms
    down where the samples in reach cannot pin them (next to an edge).
    """
    m = np.isfinite(h)
    w = m.astype(np.float64)
    hw = np.where(m, h, 0.0).astype(np.float64)

    def kernels(sigma):
        r = max(1, int(np.ceil(3 * sigma)))
        t = np.arange(-r, r + 1, dtype=np.float64) / sigma
        g = np.exp(-0.5 * t * t)
        g /= g.sum()
        return [g * t ** i for i in range(5)]

    ku, kv = kernels(sigma_u), kernels(sigma_v)

    def moments(f, order):
        rows = [_corr(f, ku[i], 0) for i in range(order + 1)]
        return {(i, j): _corr(rows[i], kv[j], 1) for i in range(order + 1) for j in range(order + 1 - i)}

    S, T = moments(w, 4), moments(hw, 2)
    A = np.empty(h.shape + (6, 6))
    for a, (ia, ja) in enumerate(_QUAD):
        for b, (ib, jb) in enumerate(_QUAD):
            A[..., a, b] = S[ia + ib, ja + jb]
    rhs = np.stack([T[e] for e in _QUAD], axis=-1)
    ok = S[0, 0] > min_weight
    s00 = np.maximum(S[0, 0], 1e-12)
    for a in range(1, 6):
        A[..., a, a] += (ridge if a >= 3 else 1e-6) * s00
    A[~ok] = np.eye(6)
    out = np.linalg.solve(A, rhs[..., None])[..., 0, 0]
    out[~ok] = np.nan
    return out


def inpaint(h: np.ndarray, hole: np.ndarray, sigmas=(3, 6, 12, 24, 48, 96)) -> np.ndarray:
    """Fill `hole` from its surroundings, nearest scale first (small holes get a local fit)."""
    out = np.where(hole, np.nan, h).astype(np.float64)
    todo = hole.copy()
    for s in sigmas:
        if not todo.any():
            break
        est = mls(out, s, min_weight=0.2)
        got = todo & np.isfinite(est)
        out[got] = est[got]
        todo &= ~got
    return out


def bridge(h: np.ndarray, hole: np.ndarray, tol: float = 1e-7, max_iter: int = 4000) -> np.ndarray:
    """Fill `hole` with the smoothest membrane that meets its surroundings (a harmonic fill).

    Unlike `inpaint` it has no seams where fills from opposite sides meet, so it suits large holes:
    the result inside depends only on the rim. A plane is reproduced exactly. Solved with
    conjugate gradients on the grid; hole pixels with no path to a known sample stay NaN.
    """
    known = np.isfinite(h) & ~hole
    if not hole.any():
        return h.astype(np.float64)
    iu, iv = np.nonzero(hole)
    sl = (slice(max(iu.min() - 1, 0), iu.max() + 2), slice(max(iv.min() - 1, 0), iv.max() + 2))
    H, K, hv = hole[sl], known[sl], np.where(known[sl], h[sl], 0.0)

    def nb(a, d):                                   # value of the neighbour in direction d (0 outside the grid)
        out = np.zeros_like(a)
        if d == 0:
            out[1:] = a[:-1]
        elif d == 1:
            out[:-1] = a[1:]
        elif d == 2:
            out[:, 1:] = a[:, :-1]
        else:
            out[:, :-1] = a[:, 1:]
        return out

    Hf, Kf = H.astype(np.float64), K.astype(np.float64)
    deg = sum(nb(Hf, d) + nb(Kf, d) for d in range(4)) * Hf
    rhs = sum(nb(hv * Kf, d) for d in range(4)) * Hf
    live = deg > 0
    inv = np.where(live, 1.0 / np.maximum(deg, 1.0), 0.0)

    def A(x):
        return (deg * x - sum(nb(x, d) for d in range(4))) * live

    x = rhs * inv
    r = (rhs - A(x)) * live
    z = r * inv
    q = z.copy()
    rz = float((r * z).sum())
    scale = max(float(np.abs(rhs).max()), 1e-12)
    for _ in range(max_iter):
        if np.abs(r).max() <= tol * scale:
            break
        Aq = A(q)
        alpha = rz / max(float((q * Aq).sum()), 1e-300)
        x += alpha * q
        r -= alpha * Aq
        z = r * inv
        rz_new = float((r * z).sum())
        q = z + (rz_new / max(rz, 1e-300)) * q
        rz = rz_new
    # a hole component that never touches a known sample has nothing to hang from
    reach = K.copy()
    for _ in range(4 * max(H.shape)):
        grown = reach | (H & (nb(reach, 0) | nb(reach, 1) | nb(reach, 2) | nb(reach, 3)).astype(bool))
        if (grown == reach).all():
            break
        reach = grown
    out = h.astype(np.float64).copy()
    sub = out[sl]
    sub[H] = np.where(reach[H], x[H], np.nan)
    return out


# ---------------------------------------------------------------- charts
@dataclass(frozen=True)
class Chart:
    name: str
    origin: np.ndarray
    u_axis: np.ndarray
    v_axis: np.ndarray
    direction: np.ndarray
    u0: float
    v0: float
    step: float
    height: np.ndarray          # (nu, nv), NaN where the chart has no surface

    @property
    def extent(self) -> tuple[float, float, float, float]:
        nu, nv = self.height.shape
        return self.u0, self.u0 + (nu - 1) * self.step, self.v0, self.v0 + (nv - 1) * self.step

    def grid(self) -> tuple[np.ndarray, np.ndarray]:
        nu, nv = self.height.shape
        return self.u0 + np.arange(nu) * self.step, self.v0 + np.arange(nv) * self.step

    def uv_of(self, p: np.ndarray) -> np.ndarray:
        q = np.asarray(p, dtype=np.float64) - self.origin
        return np.stack([q @ self.u_axis, q @ self.v_axis], axis=-1)

    def _sample(self, field: np.ndarray, uv: np.ndarray) -> np.ndarray:
        uv = np.asarray(uv, dtype=np.float64)
        nu, nv = field.shape
        fu = (uv[..., 0] - self.u0) / self.step
        fv = (uv[..., 1] - self.v0) / self.step
        inside = (fu >= 0) & (fu <= nu - 1) & (fv >= 0) & (fv <= nv - 1)
        iu = np.clip(np.floor(fu).astype(np.int64), 0, nu - 2)
        iv = np.clip(np.floor(fv).astype(np.int64), 0, nv - 2)
        a, b = np.clip(fu - iu, 0, 1), np.clip(fv - iv, 0, 1)
        out = (field[iu, iv] * (1 - a) * (1 - b) + field[iu + 1, iv] * a * (1 - b)
               + field[iu, iv + 1] * (1 - a) * b + field[iu + 1, iv + 1] * a * b)
        return np.where(inside, out, np.nan)

    def height_at(self, uv: np.ndarray) -> np.ndarray:
        return self._sample(self.height, uv)

    def valid(self, uv: np.ndarray) -> np.ndarray:
        return np.isfinite(self.height_at(uv))

    def point(self, uv: np.ndarray, h: np.ndarray) -> np.ndarray:
        uv = np.asarray(uv, dtype=np.float64)
        return (self.origin + uv[..., :1] * self.u_axis + uv[..., 1:2] * self.v_axis
                + np.asarray(h)[..., None] * self.direction)

    def lift(self, uv: np.ndarray, what: str = "points") -> np.ndarray:
        """3D points of the surface under `uv`; ChartError if any of them has no surface."""
        h = self.height_at(uv)
        bad = ~np.isfinite(h)
        if bad.any():
            first = np.asarray(uv, dtype=np.float64).reshape(-1, 2)[np.flatnonzero(bad.ravel())[0]]
            raise ChartError(f"{what}: {int(bad.sum())} of {bad.size} points have no surface on chart "
                             f"'{self.name}' (first at u={first[0]:.3f}, v={first[1]:.3f})")
        return self.point(uv, h)

    def normal(self, uv: np.ndarray) -> np.ndarray:
        gu, gv = np.gradient(self.height, self.step)
        du, dv = self._sample(gu, uv), self._sample(gv, uv)
        n = self.direction - du[..., None] * self.u_axis - dv[..., None] * self.v_axis
        return n / np.linalg.norm(n, axis=-1, keepdims=True)

    def level(self, f, value: float, along: str = "u", pick: str = "first") -> np.ndarray:
        """The curve where f(surface point) == value, as one (u, v) per grid line.

        `along="u"` walks the u grid lines and finds the crossing in v on each (so the curve must be a
        graph over u); `along="v"` the other way round. `pick` chooses the first or the last crossing.
        """
        us, vs = self.grid()
        uu, vv = np.meshgrid(us, vs, indexing="ij")
        uv = np.stack([uu.ravel(), vv.ravel()], axis=1)
        F = (f(self.point(uv, self.height.ravel())) - value).reshape(self.height.shape)
        if along == "v":
            F, us, vs = F.T, vs, us
        out = []
        for i, row in enumerate(F):
            ok = np.isfinite(row[:-1]) & np.isfinite(row[1:]) & (row[:-1] * row[1:] <= 0) & (row[:-1] != row[1:])
            js = np.flatnonzero(ok)
            if len(js) == 0:
                continue
            j = js[0] if pick == "first" else js[-1]
            t = row[j] / (row[j] - row[j + 1])
            out.append((us[i], vs[j] + t * self.step))
        out = np.array(out).reshape(-1, 2)
        return out[:, ::-1] if along == "v" else out

    def poly_mask(self, poly: np.ndarray, grow: float = 0.0) -> np.ndarray:
        """Grid cells inside a closed (u, v) polygon, grown by `grow` metres (shrunk if negative)."""
        poly = np.asarray(poly, dtype=np.float64)
        us, vs = self.grid()
        pad = abs(grow) + 2 * self.step
        iu = np.flatnonzero((us >= poly[:, 0].min() - pad) & (us <= poly[:, 0].max() + pad))
        iv = np.flatnonzero((vs >= poly[:, 1].min() - pad) & (vs <= poly[:, 1].max() + pad))
        m = np.zeros(self.height.shape, dtype=bool)
        if len(iu) == 0 or len(iv) == 0:
            return m
        uu, vv = np.meshgrid(us[iu], vs[iv], indexing="ij")
        a, b = poly, np.roll(poly, -1, axis=0)
        x, y = uu.ravel()[:, None], vv.ravel()[:, None]
        cond = (a[:, 1] > y) != (b[:, 1] > y)
        with np.errstate(divide="ignore", invalid="ignore"):
            xi = a[:, 0] + (y - a[:, 1]) * (b[:, 0] - a[:, 0]) / (b[:, 1] - a[:, 1])
        sub = ((np.sum(cond & (x < xi), axis=1) % 2) == 1).reshape(uu.shape)
        for _ in range(int(round(abs(grow) / self.step))):
            q = sub if grow > 0 else ~sub
            q = q | np.roll(q, 1, 0) | np.roll(q, -1, 0) | np.roll(q, 1, 1) | np.roll(q, -1, 1)
            sub = q if grow > 0 else ~q
        m[np.ix_(iu, iv)] = sub
        return m

    def line_mask(self, uv: np.ndarray, half_width: float) -> np.ndarray:
        """Grid cells within `half_width` metres of a (u, v) polyline."""
        uv = np.asarray(uv, dtype=np.float64)
        seg = np.linalg.norm(np.diff(uv, axis=0), axis=1)
        t = np.concatenate([[0.0], np.cumsum(seg)])
        if t[-1] > 0:
            q = np.arange(0.0, t[-1], self.step * 0.5)
            uv = np.stack([np.interp(q, t, uv[:, 0]), np.interp(q, t, uv[:, 1])], axis=1)
        m = np.zeros(self.height.shape, dtype=bool)
        i = np.round((uv[:, 0] - self.u0) / self.step).astype(int)
        j = np.round((uv[:, 1] - self.v0) / self.step).astype(int)
        ok = (i >= 0) & (i < m.shape[0]) & (j >= 0) & (j < m.shape[1])
        m[i[ok], j[ok]] = True
        for _ in range(int(round(half_width / self.step))):
            m = m | np.roll(m, 1, 0) | np.roll(m, -1, 0) | np.roll(m, 1, 1) | np.roll(m, -1, 1)
        return m

    def with_holes(self, hole: np.ndarray, fill: bool = True) -> "Chart":
        """Forget the samples in `hole`; with `fill`, bridge them smoothly from their surroundings."""
        h = bridge(self.height, hole) if fill else np.where(hole, np.nan, self.height)
        return replace(self, height=h)

    def fitted(self, mask: np.ndarray, degree: int = 3, even_u: bool = False) -> "Chart":
        """One polynomial surface through the samples in `mask`, valid everywhere.

        For panes that are simple shapes (glass, lenses, the roof). The fit is robust: what sticks
        out of the pane (a wiper, an aerial, a groove) is treated as an outlier and ignored.
        `even_u`: only even powers of u about u = 0 — a surface symmetric across the car's centre
        plane, for charts whose u is the car's x.
        """
        m = mask & np.isfinite(self.height)
        if m.sum() < 4 * (degree + 1) * (degree + 2):
            raise ChartError(f"chart '{self.name}': too few samples to fit a surface ({int(m.sum())})")
        us, vs = self.grid()
        iu, iv = np.nonzero(m)
        cu, su = (0.0 if even_u else us[iu].mean()), max(np.ptp(us[iu]) / 2, 1e-6)
        cv, sv = vs[iv].mean(), max(np.ptp(vs[iv]) / 2, 1e-6)
        terms = [(i, j) for i in range(degree + 1) for j in range(degree + 1 - i) if not (even_u and i % 2)]

        def basis(u, v):
            return np.stack([((u - cu) / su) ** i * ((v - cv) / sv) ** j for i, j in terms], axis=-1)

        B, z = basis(us[iu], vs[iv]), self.height[iu, iv]
        w = np.ones(len(z))
        for _ in range(5):
            coef, *_ = np.linalg.lstsq(B * w[:, None], z * w, rcond=None)
            r = z - B @ coef
            scale = max(1.4826 * np.median(np.abs(r)), 3e-4)
            w = np.clip(1 - (r / (4.0 * scale)) ** 2, 0, None)          # Tukey biweight (as sqrt weights)
        uu, vv = np.meshgrid(us, vs, indexing="ij")
        return replace(self, height=basis(uu, vv) @ coef)

    def smoothed(self, sigma_m: float, mask: np.ndarray | None = None) -> "Chart":
        return replace(self, height=mls(self.height, sigma_m / self.step, mask))

    def faired(self, sigma_u_m: float, sigma_v_m: float) -> "Chart":
        """See `fair`: reach in metres along u and along v."""
        return replace(self, height=fair(self.height, sigma_u_m / self.step, sigma_v_m / self.step))

    def region_mask(self, inside) -> np.ndarray:
        """Boolean grid from a predicate over uv (N,2) -> (N,) bool."""
        us, vs = self.grid()
        uv = np.stack(np.meshgrid(us, vs, indexing="ij"), axis=-1)
        return inside(uv.reshape(-1, 2)).reshape(self.height.shape)


def save(path: Path, charts: dict[str, Chart]) -> None:
    arrays, meta = {}, {}
    for name, c in charts.items():
        ok = np.isfinite(c.height)
        lo, hi = float(np.nanmin(c.height)), float(np.nanmax(c.height))
        quantum = max(hi - lo, 1e-9) / (INVALID - 1)
        q = np.full(c.height.shape, INVALID, dtype=np.uint16)
        q[ok] = np.round((c.height[ok] - lo) / quantum).astype(np.uint16)
        arrays[name] = q
        meta[name] = dict(origin=c.origin.tolist(), u_axis=c.u_axis.tolist(), v_axis=c.v_axis.tolist(),
                          direction=c.direction.tolist(), u0=c.u0, v0=c.v0, step=c.step, low=lo, quantum=quantum)
    np.savez_compressed(path, __meta__=np.array(json.dumps(meta)), **arrays)


def load(path: Path) -> dict[str, Chart]:
    with np.load(path) as z:
        meta = json.loads(str(z["__meta__"]))
        out = {}
        for name, m in meta.items():
            q = z[name]
            h = np.where(q == INVALID, np.nan, q.astype(np.float64) * m["quantum"] + m["low"])
            out[name] = Chart(name, np.array(m["origin"]), np.array(m["u_axis"]), np.array(m["v_axis"]),
                              np.array(m["direction"]), m["u0"], m["v0"], m["step"], h)
    return out
