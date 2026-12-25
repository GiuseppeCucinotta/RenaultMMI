"""Write the car as one binary glTF, by hand (no exporter in between, so the file is exactly what is described here).

Node tree:  GrandModus (extras: contract_version, ...)
              <part>                      translation = the part's pivot; extras: kind, side, hinge
                <part>__<role>            LINES, POSITION            extras.wire_role = role
                <part>__surface_<mat>     TRIANGLES, POSITION+NORMAL  extras.wire_role = "surface", extras.material = mat
glTF frame: Y up, front +Z, left +X — (x, y, z) here becomes (x, z, -y). Vertices are relative to the part's pivot.
"""

from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np

import parts as PT

CONTRACT_VERSION = 2
COLOURS = {"paint": (0.62, 0.64, 0.66), "glass": (0.06, 0.08, 0.10), "trim": (0.05, 0.05, 0.055), "dark": (0.02, 0.02, 0.02),
           "lens": (0.85, 0.80, 0.70), "tyre": (0.03, 0.03, 0.03), "rim": (0.5, 0.5, 0.52), "plate": (0.85, 0.85, 0.83), "reflector": (0.8, 0.8, 0.8), "lamp": (0.3, 0.3, 0.32),
           "lens_amber": (0.85, 0.5, 0.1), "lens_red": (0.6, 0.05, 0.05), "sensor": (0.2, 0.2, 0.21), "disc": (0.4, 0.4, 0.42), "chrome": (0.9, 0.9, 0.9), "lens_indicator": (0.8, 0.8, 0.78), "zone": (1.0, 0.6, 0.1)}


def to_gltf(p: np.ndarray) -> np.ndarray:
    p = np.asarray(p, dtype=np.float64)
    return np.stack([p[..., 0], p[..., 2], -p[..., 1]], axis=-1)


class _Bin:
    def __init__(self):
        self.blob = bytearray()
        self.views, self.accessors = [], []

    def add(self, arr: np.ndarray, kind: str, target: int | None, minmax: bool = False) -> int:
        comp = {np.dtype("float32"): 5126, np.dtype("uint16"): 5123, np.dtype("uint32"): 5125}[arr.dtype]
        while len(self.blob) % 4:
            self.blob.append(0)
        view = {"buffer": 0, "byteOffset": len(self.blob), "byteLength": arr.nbytes}
        if target:
            view["target"] = target
        self.blob += arr.tobytes()
        self.views.append(view)
        acc = {"bufferView": len(self.views) - 1, "componentType": comp, "count": int(len(arr)), "type": kind}
        if minmax:
            acc["min"], acc["max"] = arr.min(axis=0).tolist(), arr.max(axis=0).tolist()
        self.accessors.append(acc)
        return len(self.accessors) - 1


def write(path: Path, car, lines: dict) -> dict:
    """Write the glb; returns a summary (counts per part, sizes)."""
    b = _Bin()
    nodes, meshes, materials = [], [], []
    mat_index = {}
    root = {"name": "GrandModus", "children": [],
            "extras": {"contract_version": CONTRACT_VERSION, "units": "metre", "frame": "Y up, front +Z, left +X"}}
    nodes.append(root)
    surfaces = {}
    for part, material, mesh in car.surfaces():
        surfaces.setdefault(part, []).append((material, mesh))
    summary = {"parts": {}, "segments": 0, "triangles": 0}
    pivot = lambda p: np.array(car.origins.get(p.id, p.origin), dtype=np.float64)
    index = {}                                                  # part id -> its node
    for part in PT.PARTS:
        origin = pivot(part)
        extras = {"kind": part.kind}
        for key, value in {**dict(part.info), **car.info.get(part.id, {})}.items():
            extras[key] = to_gltf(np.array(value, dtype=np.float64)).tolist() if key == "direction" else value
        if part.side:
            extras["side"] = part.side
        if part.axis is not None:
            extras["hinge"] = {"axis": to_gltf(np.array(part.axis, dtype=np.float64)).tolist(), "open_deg": part.open_deg}
        # a part fixed to another is a child of its node (so it moves with it), placed relative to its pivot
        base = pivot(PT.BY_ID[part.parent]) if part.parent else np.zeros(3)
        node = {"name": part.id, "translation": to_gltf(origin - base).tolist(), "children": [], "extras": extras}
        stat = {"segments": {}, "triangles": {}}
        for (pid, role), segs in sorted(lines.items()):
            if pid != part.id:
                continue
            pos = to_gltf(segs.reshape(-1, 3) - origin).astype(np.float32)
            meshes.append({"name": f"{pid}__{role}", "primitives": [{"attributes": {"POSITION": b.add(pos, "VEC3", 34962, True)}, "mode": 1}]})
            nodes.append({"name": f"{pid}__{role}", "mesh": len(meshes) - 1, "extras": {"wire_role": role}})
            node["children"].append(len(nodes) - 1)
            stat["segments"][role] = len(segs)
            summary["segments"] += len(segs)
        for material, mesh in surfaces.get(part.id, []):
            if material not in mat_index:
                mat_index[material] = len(materials)
                materials.append({"name": material, "pbrMetallicRoughness": {
                    "baseColorFactor": [*COLOURS.get(material, (1, 0, 1)), 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.6}})
            pos = to_gltf(mesh.verts - origin).astype(np.float32)
            nrm = to_gltf(mesh.normals).astype(np.float32)
            idx = mesh.tris.astype(np.uint16 if len(pos) < 65536 else np.uint32).reshape(-1)
            prim = {"attributes": {"POSITION": b.add(pos, "VEC3", 34962, True), "NORMAL": b.add(nrm, "VEC3", 34962)},
                    "indices": b.add(idx, "SCALAR", 34963), "material": mat_index[material], "mode": 4}
            name = f"{part.id}__surface_{material}"
            meshes.append({"name": name, "primitives": [prim]})
            nodes.append({"name": name, "mesh": len(meshes) - 1, "extras": {"wire_role": "surface", "material": material}})
            node["children"].append(len(nodes) - 1)
            stat["triangles"][material] = len(mesh.tris)
            summary["triangles"] += len(mesh.tris)
        if not node["children"] and part.kind != "anchor":
            raise ValueError(f"part '{part.id}' has no geometry")
        nodes.append(node)
        index[part.id] = len(nodes) - 1
        summary["parts"][part.id] = stat
    for part in PT.PARTS:
        if part.parent and part.parent not in index:
            raise ValueError(f"part '{part.id}' is fixed to '{part.parent}', which is not a part")
        (nodes[index[part.parent]] if part.parent else root)["children"].append(index[part.id])
    known = {p.id for p in PT.PARTS}
    stray = sorted({pid for pid, _ in lines} | set(surfaces)) if False else sorted(({pid for pid, _ in lines} | set(surfaces)) - known)
    if stray:
        raise ValueError(f"geometry for parts that are not in the parts table: {', '.join(stray)}")
    gltf = {"asset": {"version": "2.0", "generator": "tools/car-model build.py"}, "scene": 0, "scenes": [{"nodes": [0]}],
            "nodes": nodes, "meshes": meshes, "materials": materials, "accessors": b.accessors, "bufferViews": b.views,
            "buffers": [{"byteLength": len(b.blob)}]}
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    blob = bytes(b.blob) + b"\x00" * (-len(b.blob) % 4)
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob))
    out += struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(blob), b"BIN\x00") + blob
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(out)
    summary["bytes"] = len(out)
    return summary
