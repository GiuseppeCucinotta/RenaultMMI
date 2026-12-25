"""Shared helpers for the Grand Modus model pipeline (run inside Blender).

Every stage script does `sys.path.insert(0, <scripts dir>)` and imports this module.
Conventions (Blender world): metres, Z up, the car's front faces -Y, ground at z = 0,
the car's left (driver, LHD) side is +X.
"""

from __future__ import annotations

import math
import os
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "work"
RENDERS = WORK / "renders"
REFERENCE = WORK / "reference"

BASE_OBJ = Path(
    os.environ.get(
        "CAR_BASE_OBJ",
        "/run/media/giuseppecucinotta/My Book/Linux backup/Grand Modus 2/base.obj",
    )
)

# Renault Grand Modus phase II (2008+), manufacturer data.
SPEC = {
    "length": 4.034,
    "width": 1.709,          # body, without mirrors
    "width_mirrors": 1.960,
    "height": 1.586,
    "wheelbase": 2.575,
    "track_front": 1.472,
    "track_rear": 1.450,
    # 185/60 R15: 15" rim, 185 mm section, 60 % sidewall
    "rim_diameter": 15 * 0.0254,
    "tyre_width": 0.185,
    "tyre_diameter": 15 * 0.0254 + 2 * 0.185 * 0.60,
    # Overhang split estimated from the side photo (wheel plane); sums to L - wheelbase.
    "front_overhang": 0.806,
    "rear_overhang": 0.653,
}

STUDIO_HDRI = Path(f"/usr/share/blender/{bpy.app.version[0]}.{bpy.app.version[1]}/datafiles/studiolights/world")


def args() -> list[str]:
    return sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []


def reset() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def open_blend(path: Path) -> None:
    bpy.ops.wm.open_mainfile(filepath=str(path))


def save_blend(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)


def verts(obj) -> np.ndarray:
    me = obj.data
    buf = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", buf)
    return buf.reshape(-1, 3)


def set_verts(obj, co: np.ndarray) -> None:
    obj.data.vertices.foreach_set("co", np.ascontiguousarray(co, dtype=np.float64).ravel())
    obj.data.update()


def activate(obj) -> None:
    for o in bpy.context.selected_objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)


# ---------------------------------------------------------------- materials

def clay(name: str = "clay", color=(0.62, 0.62, 0.64), rough: float = 0.4):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    return mat


# ---------------------------------------------------------------- rendering

def studio(hdri: str = "studio.exr", strength: float = 1.0, background: float | None = 0.08) -> None:
    """World lit by one of Blender's bundled studio HDRIs, with a flat dark backdrop."""
    sc = bpy.context.scene
    world = bpy.data.worlds.get("studio") or bpy.data.worlds.new("studio")
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(str(STUDIO_HDRI / hdri), check_existing=True)
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs[1].default_value = strength
    nt.links.new(env.outputs[0], bg.inputs[0])
    if background is None:
        nt.links.new(bg.outputs[0], out.inputs[0])
        return
    # Camera rays see a flat grey; everything else sees the HDRI.
    flat = nt.nodes.new("ShaderNodeBackground")
    flat.inputs[0].default_value = (background, background, background, 1)
    lp = nt.nodes.new("ShaderNodeLightPath")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs[0])
    nt.links.new(bg.outputs[0], mix.inputs[1])
    nt.links.new(flat.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs[0])


def engine(kind: str = "EEVEE", samples: int = 64, res=(1600, 900)) -> None:
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    if kind == "CYCLES":
        sc.render.engine = "CYCLES"
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "HIP"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type == "HIP"
        sc.cycles.device = "GPU"
        sc.cycles.samples = samples
        sc.cycles.use_denoising = True
    else:
        sc.render.engine = "BLENDER_EEVEE"
        sc.eevee.taa_render_samples = samples
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.look = "AgX - Medium High Contrast"


def ground(size: float = 30.0, color=(0.05, 0.05, 0.05), rough: float = 0.6):
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, 0))
    g = bpy.context.active_object
    g.name = "ground"
    g.data.materials.append(clay("ground", color, rough))
    return g


def camera(name: str = "cam", lens: float = 70.0):
    cam = bpy.data.objects.get(name)
    if cam is None:
        cam = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        bpy.context.scene.collection.objects.link(cam)
    cam.data.lens = lens
    cam.data.type = "PERSP"
    bpy.context.scene.camera = cam
    return cam


def look(cam, eye, target) -> None:
    cam.location = Vector(eye)
    cam.rotation_euler = (Vector(target) - cam.location).to_track_quat("-Z", "Y").to_euler()


# Named viewpoints around a car centred at the origin (front = -Y).
VIEWS = {
    # Suffix _l = seen from the car's left (+X, driver side); no suffix = right side (-X).
    "front34": (-1.0, -1.0, 0.42),
    "front34_l": (1.0, -1.0, 0.42),
    "rear34": (-1.0, 1.0, 0.42),
    "rear34_l": (1.0, 1.0, 0.42),
    "side_r": (-1.0, 0.0, 0.08),
    "side_l": (1.0, 0.0, 0.08),
    "front": (0.0, -1.0, 0.12),
    "rear": (0.0, 1.0, 0.12),
    "top": (0.0001, 0.0, 1.0),
}


def render_views(prefix: str, views=("front34", "side_r", "rear34_l"), distance: float = 8.5,
                 target=(0.0, 0.0, 0.65), lens: float = 70.0) -> list[Path]:
    cam = camera(lens=lens)
    out = []
    for v in views:
        d = Vector(VIEWS[v]).normalized()
        look(cam, Vector(target) + d * distance, target)
        path = RENDERS / f"{prefix}_{v}.png"
        bpy.context.scene.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        out.append(path)
    return out


def ortho_side(path: Path, side: str = "r", scale: float = 4.4, res=(2000, 1000)) -> None:
    """Orthographic side view: 'r' looks at the car's right flank (-X), front on the right."""
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = res
    cam = camera("ortho")
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = scale
    x = -10 if side == "r" else 10
    look(cam, (x, 0, 1.0), (0, 0, 1.0))
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
