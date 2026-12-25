"""Build the Grand Modus model: outlines -> surfaces and lines -> out/grand_modus.glb (and the frontend's copy).

blender -b --factory-startup --python build.py            (Blender is only used for its triangulator)
"""
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "model"))
import assemble as A        # noqa: E402
import export_glb as X      # noqa: E402
import lines as L           # noqa: E402
import manifest as MF       # noqa: E402

t0 = time.time()
car = A.build()
lines = L.collect(car)
out = ROOT / "out" / "grand_modus.glb"
summary = X.write(out, car, lines)
by_role = {}
for stat in summary["parts"].values():
    for role, n in stat["segments"].items():
        by_role[role] = by_role.get(role, 0) + n
print(f"BUILD {len(summary['parts'])} parts, {summary['triangles']} triangles, {summary['segments']} line segments "
      f"({', '.join(f'{k} {v}' for k, v in sorted(by_role.items()))}), {summary['bytes'] / 1e6:.2f} MB, {time.time() - t0:.1f}s")
dest = ROOT.parent.parent / "frontend" / "public" / "models" / "grand_modus.glb"
shutil.copyfile(out, dest)
MF.write(ROOT.parent.parent / "frontend" / "src" / "lib" / "wireframe" / "manifest.ts")
print("BUILD wrote", out, "and", dest)

