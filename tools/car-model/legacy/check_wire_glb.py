"""Validate grand_modus_wire.glb against the contract the frontend relies on (pure Python).

python3 scripts/check_wire_glb.py [path]   -> per-role table, then OK or the failures
"""

import json
import struct
import sys
from collections import Counter
from pathlib import Path

PATH = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "work" / "export" / "grand_modus_wire.glb"
OPENINGS = ("door_fl", "door_fr", "door_rl", "door_rr", "tailgate")
WHEELS = ("wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr")
MAX_SEGMENTS, MAX_TRIANGLES = 150_000, 100_000

REQUIRED = {"GrandModus", "body", "cabin", *OPENINGS, *WHEELS,
            "body__edges", "body__grid_a", "body__grid_b", "body__opening", "body__occluder", "body__occluder_roof",
            "cabin__lines", "cabin__occluder"}
for p in OPENINGS:
    REQUIRED |= {f"{p}__edges", f"{p}__grid_a", f"{p}__grid_b", f"{p}__opening", f"{p}__occluder"}
for p in WHEELS:
    REQUIRED |= {f"{p}__edges", f"{p}__occluder"}
ROLES = {"edges", "grid", "opening", "cabin", "occluder"}


def load(path):
    data = path.read_bytes()
    magic, _version, _length = struct.unpack_from("<4sII", data, 0)
    assert magic == b"glTF", "not a GLB file"
    clen, ctype = struct.unpack_from("<II", data, 12)
    assert ctype == 0x4E4F534A, "first chunk is not JSON"
    return json.loads(data[20:20 + clen])


def main():
    g = load(PATH)
    nodes = g["nodes"]
    by_name = {n.get("name"): n for n in nodes}
    errors = [f"missing node {n}" for n in sorted(REQUIRED - set(by_name))]
    seg = Counter()
    tri = 0
    for n in nodes:
        name, extras = n.get("name", ""), n.get("extras", {})
        if "__" in name:
            role = extras.get("wire_role")
            if role not in ROLES:
                errors.append(f"{name}: wire_role {role!r}")
            if role == "grid" and extras.get("grid_set") not in ("a", "b"):
                errors.append(f"{name}: grid_set {extras.get('grid_set')!r}")
            if "mesh" not in n:
                errors.append(f"{name}: no mesh")
                continue
            for prim in g["meshes"][n["mesh"]]["primitives"]:
                mode = prim.get("mode", 4)
                count = g["accessors"][prim["indices"]]["count"] if "indices" in prim else g["accessors"][prim["attributes"]["POSITION"]]["count"]
                if role == "occluder":
                    if mode != 4:
                        errors.append(f"{name}: occluder mode {mode}")
                    if "NORMAL" not in prim["attributes"]:
                        errors.append(f"{name}: occluder without normals")
                    tri += count // 3
                else:
                    if mode != 1:
                        errors.append(f"{name}: line mode {mode} (expected 1 = LINES)")
                    seg[role] += count // 2
    for p in OPENINGS:
        ex = by_name.get(p, {}).get("extras", {})
        if len(ex.get("hinge_axis", [])) != 3 or not isinstance(ex.get("open_angle"), (int, float)):
            errors.append(f"{p}: hinge_axis/open_angle extras missing")
    total = sum(seg.values())
    for role, c in sorted(seg.items()):
        print(f"  {role:<9}{c:>8} segments")
    print(f"  {'total':<9}{total:>8} segments, occluders {tri} triangles")
    if total > MAX_SEGMENTS:
        errors.append(f"{total} line segments > {MAX_SEGMENTS}")
    if tri > MAX_TRIANGLES:
        errors.append(f"{tri} occluder triangles > {MAX_TRIANGLES}")
    if errors:
        print("FAIL\n  " + "\n  ".join(errors))
        sys.exit(1)
    print("OK")


if __name__ == "__main__":
    main()
