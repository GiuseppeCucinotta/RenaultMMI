"""Check a built glb against the contract (README.md): python3 check_glb.py [path]. Exits non-zero naming what is wrong.

Parts and their extras, line roles and materials, the size budgets, left/right symmetry (1 mm) and
that the drawn lines lie on the surfaces (2 mm, sampled) — a line off its surface is hidden or floats.
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "model"))
import export_glb as X      # noqa: E402
import parts as PT          # noqa: E402

ROLES = {"edges", "grid_a", "grid_b", "opening", "detail", "zone"}
BUDGET = {"segments": 20_000, "triangles": 40_000, "bytes": 1_800_000}
COMPONENT = {5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC3": 3}


def load(path: Path):
    blob = path.read_bytes()
    n = struct.unpack_from("<I", blob, 12)[0]
    gltf = json.loads(blob[20:20 + n])
    data = blob[20 + n + 8:]

    def accessor(i):
        a = gltf["accessors"][i]
        v = gltf["bufferViews"][a["bufferView"]]
        arr = np.frombuffer(data, COMPONENT[a["componentType"]], a["count"] * WIDTH[a["type"]], v.get("byteOffset", 0))
        return arr.reshape(-1, WIDTH[a["type"]]) if a["type"] != "SCALAR" else arr
    return gltf, accessor, len(blob)


def _closest(p, a, b, c):
    """Distance from points p (N, 3) to triangles (a, b, c) (M, 3): the smallest over the triangles, per point."""
    out = np.full(len(p), np.inf)
    ab, ac = b - a, c - a
    n = np.cross(ab, ac)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    mid = (a + b + c) / 3
    reach = 0.12 + np.linalg.norm(a - mid, axis=1)            # a long thin triangle is near along all its length
    for i, q in enumerate(p):
        near = np.linalg.norm(mid - q, axis=1) < reach
        if not near.any():
            continue
        A, AB, AC, N = a[near], ab[near], ac[near], n[near]
        w = q - A
        d = np.einsum("ij,ij->i", w, N)
        foot = w - d[:, None] * N                             # in the triangle's plane, from a
        d00, d01, d11 = (np.einsum("ij,ij->i", x, y) for x, y in ((AB, AB), (AB, AC), (AC, AC)))
        d20, d21 = np.einsum("ij,ij->i", foot, AB), np.einsum("ij,ij->i", foot, AC)
        den = np.maximum(d00 * d11 - d01 * d01, 1e-18)
        v, u = (d11 * d20 - d01 * d21) / den, (d00 * d21 - d01 * d20) / den
        inside = (v >= -1e-6) & (u >= -1e-6) & (u + v <= 1 + 1e-6)
        best = np.abs(d[inside]).min() if inside.any() else np.inf
        for s0, s1 in ((A, A + AB), (A, A + AC), (A + AB, A + AC)):      # else the nearest edge
            e = s1 - s0
            t = np.clip(np.einsum("ij,ij->i", q - s0, e) / np.maximum(np.einsum("ij,ij->i", e, e), 1e-18), 0, 1)
            best = min(best, np.linalg.norm(q - (s0 + t[:, None] * e), axis=1).min())
        out[i] = best
    return out


def check(path: Path) -> list[str]:
    gltf, accessor, size = load(path)
    nodes = gltf["nodes"]
    root = next(n for n in nodes if n["name"] == "GrandModus")
    errors = []
    if root.get("extras", {}).get("contract_version") != X.CONTRACT_VERSION:
        errors.append(f"contract version {root.get('extras', {}).get('contract_version')} != {X.CONTRACT_VERSION}")
    found, world, parent = {}, {}, {}                 # every part node (a part can be a child of another), its pivot

    def walk(node, at, above):
        for child in (nodes[i] for i in node.get("children", [])):
            if "kind" in child.get("extras", {}):
                found[child["name"]] = child
                world[child["name"]] = at + np.array(child.get("translation", (0, 0, 0)))
                parent[child["name"]] = above
                walk(child, world[child["name"]], child["name"])

    walk(root, np.zeros(3), "")
    if set(found) != set(PT.BY_ID):
        errors.append(f"parts differ from the table: missing {sorted(set(PT.BY_ID) - set(found))}, extra {sorted(set(found) - set(PT.BY_ID))}")
    tris_all, lines_all, points, segments, triangles = [], [], {}, 0, 0
    for name, node in found.items():
        part, extras = PT.BY_ID.get(name), node.get("extras", {})
        if part is None:
            continue
        need = {"opening": ["hinge"], "lamp": ["light"], "sensor": ["direction"], "anchor": ["direction"], "zone": ["sensor", "band"]}.get(part.kind, [])
        errors += [f"{name}: extras.{k} is missing" for k in ["kind", *need] if k not in extras]
        if parent[name] != part.parent:
            errors.append(f"{name}: is fixed to '{parent[name]}', the table says '{part.parent}'")
        if part.kind == "lamp" and getattr(PT.BY_ID.get(extras.get("light")), "kind", "") != "light":
            errors.append(f"{name}: extras.light does not name a light")
        origin = world[name]
        cloud = []
        for child in (nodes[i] for i in node.get("children", []) if "mesh" in nodes[i]):
            prim = gltf["meshes"][child["mesh"]]["primitives"][0]
            pos = accessor(prim["attributes"]["POSITION"]).astype(np.float64) + origin
            role = child.get("extras", {}).get("wire_role")
            if role == "surface":
                if child["extras"].get("material") not in X.COLOURS:
                    errors.append(f"{child['name']}: unknown material {child['extras'].get('material')}")
                tri = pos[accessor(prim["indices"]).astype(np.int64).reshape(-1, 3)]
                tris_all.append(tri)
                triangles += len(tri)
                cloud.append(pos)
                nrm = accessor(prim["attributes"]["NORMAL"])
                if not np.allclose(np.linalg.norm(nrm, axis=1), 1.0, atol=1e-3):
                    errors.append(f"{child['name']}: normals are not unit length")
            elif role in ROLES:
                lines_all.append((child["name"], pos))
                segments += len(pos) // 2
            else:
                errors.append(f"{child['name']}: unknown wire_role {role}")
        if cloud:
            points[name] = np.vstack(cloud)
        elif part.kind != "anchor":
            errors.append(f"{name}: no surface")
    for key, used in (("segments", segments), ("triangles", triangles), ("bytes", size)):
        if used > BUDGET[key]:
            errors.append(f"over budget: {used} {key} > {BUDGET[key]}")
    for left, right in PT.MIRROR.items():                      # glTF x = the car's x: mirror it
        if left in points and right in points:
            a = points[left] * np.array([-1.0, 1.0, 1.0])
            b = points[right]
            if len(a) != len(b) or np.abs(np.sort(a, axis=0) - np.sort(b, axis=0)).max() > 0.001:
                errors.append(f"{left} / {right}: not mirror images within 1 mm")
    a, b, c = (np.vstack(tris_all)[:, k] for k in range(3))
    rng = np.random.default_rng(0)
    for name, pos in lines_all:
        sample = pos[rng.choice(len(pos), min(24, len(pos)), replace=False)]
        worst = _closest(sample, a, b, c).max()
        if worst > 0.002:
            errors.append(f"{name}: a line is {worst * 1000:.1f} mm off the surface")
    print(f"CHECK {path.name}: {len(found)} parts, {triangles} triangles, {segments} line segments, {size / 1e6:.2f} MB")
    return errors


if __name__ == "__main__":
    problems = check(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "out" / "grand_modus.glb")
    for p in problems:
        print("CHECK FAILED", p)
    print("CHECK OK" if not problems else f"CHECK: {len(problems)} problem(s)")
    sys.exit(1 if problems else 0)
