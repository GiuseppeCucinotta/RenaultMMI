"""Final PBR materials (glTF-friendly: plain Principled BSDF, no procedural textures required)."""

from __future__ import annotations

import bpy

# owner's car: grey metallic
PAINT_RGB = (0.30, 0.31, 0.32)


def _bsdf(m):
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes.get("Principled BSDF")
    if b is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        b = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(b.outputs[0], out.inputs[0])
    for link in list(nt.links):
        if link.to_node == b:
            nt.links.remove(link)
    return b


def define(name, color, metallic=0.0, rough=0.5, coat=0.0, coat_rough=0.03, transmission=0.0,
           alpha=1.0, emission=None, ior=1.45):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    b = _bsdf(m)
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Metallic"].default_value = metallic
    b.inputs["Roughness"].default_value = rough
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = coat_rough
    b.inputs["Transmission Weight"].default_value = transmission
    b.inputs["IOR"].default_value = ior
    b.inputs["Alpha"].default_value = alpha
    if emission:
        b.inputs["Emission Color"].default_value = (*emission[0], 1)
        b.inputs["Emission Strength"].default_value = emission[1]
    m.diffuse_color = (*color, alpha)
    return m


def all_materials():
    return {
        "paint": define("paint", PAINT_RGB, metallic=0.85, rough=0.32, coat=1.0, coat_rough=0.03),
        # jambs and edge returns sit in shadow on the real car: darker so gaps read as gaps
        "jamb_paint": define("jamb_paint", (0.10, 0.10, 0.105), metallic=0.6, rough=0.5),
        "black_trim": define("black_trim", (0.018, 0.018, 0.019), rough=0.55),
        "black_gloss": define("black_gloss", (0.01, 0.01, 0.012), rough=0.12, coat=0.5),
        "chrome": define("chrome", (0.92, 0.92, 0.93), metallic=1.0, rough=0.06),
        "glass": define("glass", (0.20, 0.23, 0.25), rough=0.02, transmission=1.0, ior=1.5),
        "lens_clear": define("lens_clear", (0.9, 0.9, 0.9), rough=0.02, transmission=1.0, ior=1.5),
        "lens_red": define("lens_red", (0.55, 0.02, 0.02), rough=0.08, transmission=0.6, ior=1.5),
        "lens_amber": define("lens_amber", (0.9, 0.38, 0.02), rough=0.08, transmission=0.6, ior=1.5),
        "reflector": define("reflector", (0.85, 0.85, 0.86), metallic=1.0, rough=0.12),
        "plate": define("plate", (0.85, 0.85, 0.82), rough=0.35),
        "interior_lining": define("interior_lining", (0.075, 0.072, 0.07), rough=0.85),
        "door_trim": define("door_trim", (0.06, 0.058, 0.056), rough=0.75),
        "seat_fabric": define("seat_fabric", (0.045, 0.045, 0.05), rough=0.95),
        "dash_plastic": define("dash_plastic", (0.035, 0.035, 0.037), rough=0.6),
        "carpet": define("carpet", (0.03, 0.03, 0.03), rough=1.0),
        "scuff_plastic": define("scuff_plastic", (0.02, 0.02, 0.02), rough=0.5),
        "tyre_rubber": define("tyre_rubber", (0.028, 0.028, 0.028), rough=0.82),
        "rim_alloy": define("rim_alloy", (0.72, 0.73, 0.75), metallic=0.9, rough=0.30),
        "cap_alloy": define("cap_alloy", (0.72, 0.73, 0.75), metallic=0.9, rough=0.28),
        "logo_chrome": define("logo_chrome", (0.92, 0.92, 0.93), metallic=1.0, rough=0.05),
        "brake_disc": define("brake_disc", (0.38, 0.38, 0.38), metallic=1.0, rough=0.45),
        "caliper": define("caliper", (0.06, 0.06, 0.06), metallic=0.3, rough=0.5),
        "arch_liner": define("arch_liner", (0.02, 0.02, 0.02), rough=0.85),
    }
