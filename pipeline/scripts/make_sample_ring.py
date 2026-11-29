# SPDX-License-Identifier: GPL-2.0-or-later
"""Builds the generic sample ring of RingHer and exports it as a GLB.

Run (headless only, never with --factory-startup):
  /Applications/Blender.app/Contents/MacOS/Blender -b -P pipeline/scripts/make_sample_ring.py -- public/ring/sample_ring.glb

The ring follows the ring-part convention in pipeline/RING_PARTS.md:
  - one empty node "ring" defines the ring frame. Its local units are millimetres
    (the node has scale 0.001, so the GLB is real size in metres).
  - hole axis = ring-local X, hole centre = (0, 0, 0), screen faces +Z, side marker on -Y.
  - parts are named by node and material: ring_band, ring_bezel, ring_liner, ring_glass.
The sample is a plain band of US size 8 (inner diameter 18.13 mm) with a small flat
screen module on top. Everything is made by code, no outside asset is used."""
import math
import os
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "public/ring/sample_ring.glb")

INNER_R = (11.63 + 0.8128 * 8) / 2      # US 8, liner inner radius, 9.065 mm
LINER_T = 0.18                          # liner thickness, mm
BAND_IN = INNER_R + LINER_T             # steel band inner radius
BAND_OUT = 10.9                         # steel band outer radius
BAND_HALF = 3.2                         # half width of the band along X
CHAMFER = 0.35
SEG = 160                               # segments around the hole axis

# screen module (bezel + glass), ring-local mm
MOD_X, MOD_Y, MOD_R = 4.2, 5.2, 1.4     # half sizes and corner radius of the bezel outline
BEZEL_TOP = 12.4
OPEN_X, OPEN_Y, OPEN_R = 3.6, 4.6, 0.8
FLOOR = 12.0
GLASS_X, GLASS_Y, GLASS_R = 3.5, 4.5, 0.75
GLASS_TOP = 12.5

# ---------------------------------------------------------------- clear the startup scene by hand
for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras):
    for blk in list(coll):
        coll.remove(blk)
sc = bpy.context.scene


def revolve(profile, seg=SEG):
    """Profile = list of (x, r) segments as separate strips (hard edges between strips).
    Revolved about the X axis. Angle 0 is +Z, the angle turns toward +Y."""
    vs, fs = [], []
    for (x0, r0), (x1, r1) in profile:
        base = len(vs)
        for k in range(seg):
            a = 2 * math.pi * k / seg
            for (x, r) in ((x0, r0), (x1, r1)):
                vs.append((x, r * math.sin(a), r * math.cos(a)))
        for k in range(seg):
            i0 = base + 2 * k
            i1 = base + 2 * ((k + 1) % seg)
            fs.append((i0, i1, i1 + 1, i0 + 1))
    return vs, fs


def rrect(hx, hy, r, n=10):
    """Rounded rectangle outline, counter clockwise seen from +Z."""
    pts = []
    for cx, cy, a0 in ((hx - r, hy - r, 0), (-hx + r, hy - r, 90), (-hx + r, -hy + r, 180), (hx - r, -hy + r, 270)):
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def wall(outline, z_lo, z_hi, vs, fs, outward=True):
    base = len(vs)
    n = len(outline)
    for (x, y) in outline:
        zl = z_lo(x, y) if callable(z_lo) else z_lo
        zh = z_hi(x, y) if callable(z_hi) else z_hi
        vs.append((x, y, zl)); vs.append((x, y, zh))
    for i in range(n):
        a, b = base + 2 * i, base + 2 * ((i + 1) % n)
        fs.append((a, b, b + 1, a + 1) if outward else (a, a + 1, b + 1, b))


def cap(outline, z, vs, fs, up=True):
    base = len(vs)
    vs.append((0.0, 0.0, z(0, 0) if callable(z) else z))
    for (x, y) in outline:
        vs.append((x, y, z(x, y) if callable(z) else z))
    n = len(outline)
    for i in range(n):
        a, b = base + 1 + i, base + 1 + (i + 1) % n
        fs.append((base, a, b) if up else (base, b, a))


def annulus(outer, inner, z, vs, fs):
    """Flat ring between two outlines with the same point count, facing +Z."""
    base = len(vs)
    n = len(outer)
    for (x, y) in outer: vs.append((x, y, z))
    for (x, y) in inner: vs.append((x, y, z))
    for i in range(n):
        a, b = base + i, base + (i + 1) % n
        c, d = base + n + (i + 1) % n, base + n + i
        fs.append((a, b, c, d))


def material(name, color, metal, rough):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Metallic"].default_value = metal
    b.inputs["Roughness"].default_value = rough
    return m


root = bpy.data.objects.new("ring", None)
sc.collection.objects.link(root)
root.scale = (0.001, 0.001, 0.001)      # ring-local mm, GLB in metres


def part(name, vs, fs, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata(vs, [], fs); me.validate(); me.update()
    me.shade_smooth()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me); sc.collection.objects.link(o)
    o.parent = root
    return o


# band: chamfered rectangle profile, outer face, chamfers, side walls, inner face
c = CHAMFER
band_profile = [
    ((-BAND_HALF + c, BAND_OUT), (BAND_HALF - c, BAND_OUT)),              # outer face
    ((BAND_HALF - c, BAND_OUT), (BAND_HALF, BAND_OUT - c)),               # chamfer +X
    ((BAND_HALF, BAND_OUT - c), (BAND_HALF, BAND_IN)),                    # side +X
    ((BAND_HALF, BAND_IN), (-BAND_HALF, BAND_IN)),                        # inner face
    ((-BAND_HALF, BAND_IN), (-BAND_HALF, BAND_OUT - c)),                  # side -X
    ((-BAND_HALF, BAND_OUT - c), (-BAND_HALF + c, BAND_OUT)),             # chamfer -X
]
part("ring_band", *revolve(band_profile), material("ring_band", (0.9, 0.9, 0.9), 1.0, 0.12))

# liner: thin dark sleeve inside the band
lh = BAND_HALF - 0.25
liner_profile = [
    ((lh, BAND_IN), (lh, INNER_R)),
    ((lh, INNER_R), (-lh, INNER_R)),
    ((-lh, INNER_R), (-lh, BAND_IN)),
]
part("ring_liner", *revolve(liner_profile), material("ring_liner", (0.03, 0.03, 0.028), 0.0, 0.3))

# bezel: rounded box on the band; its bottom follows the band surface
outer = rrect(MOD_X, MOD_Y, MOD_R)
inset = rrect(MOD_X - 0.25, MOD_Y - 0.25, MOD_R - 0.25)
opening = rrect(OPEN_X, OPEN_Y, OPEN_R)
bottom = lambda x, y: math.sqrt(max(BAND_OUT ** 2 - y * y, 0.0)) - 0.35
vs, fs = [], []
wall(outer, bottom, BEZEL_TOP - 0.25, vs, fs)
# chamfer from the outer wall to the top face
base = len(vs)
for (x, y), (xi, yi) in zip(outer, inset):
    vs.append((x, y, BEZEL_TOP - 0.25)); vs.append((xi, yi, BEZEL_TOP))
n = len(outer)
for i in range(n):
    a, b = base + 2 * i, base + 2 * ((i + 1) % n)
    fs.append((a, b, b + 1, a + 1))
annulus(inset, opening, BEZEL_TOP, vs, fs)
wall(opening, FLOOR, BEZEL_TOP, vs, fs, outward=False)
cap(opening, FLOOR, vs, fs, up=True)
cap(outer, bottom, vs, fs, up=False)
part("ring_bezel", vs, fs, material("ring_bezel", (0.9, 0.9, 0.9), 1.0, 0.12))

# glass: flat slab with a flat top face (normal +Z) at GLASS_TOP
g = rrect(GLASS_X, GLASS_Y, GLASS_R)
vs, fs = [], []
cap(g, GLASS_TOP, vs, fs, up=True)
wall(g, FLOOR + 0.02, GLASS_TOP, vs, fs)
cap(g, FLOOR + 0.02, vs, fs, up=False)
part("ring_glass", vs, fs, material("ring_glass", (0.004, 0.004, 0.004), 0.0, 0.03))

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_yup=False, export_apply=True,
                          export_materials="EXPORT", export_normals=True, export_texcoords=False)
print("WROTE", OUT)
