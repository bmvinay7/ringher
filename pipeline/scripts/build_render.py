# SPDX-License-Identifier: GPL-2.0-or-later
"""Build the ring-on-finger scene in camera space and render one pass.
Run: Blender -b -P scripts/build_render.py -- params.json PASS
PASS: beauty | shadowA (ring casts) | shadowB (no ring) | uv (screen UV emission) | id (flat ID colours) | save
Camera at the origin, identity rotation (looks down -Z, +Y up). Ring object world matrix = pose matrix (mm).
All outputs go under P["outdir"] (this photo's out folder). The ring files (ring_local.npz/json and
ring_frame.json, made by make_ring_local.py) are read only. Parts are picked by the ring-part convention."""
import bpy, sys, json, math, os
import numpy as np
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:]
P = json.load(open(argv[0])); PASS = argv[1]
HERE = P["outdir"]; CAD = P["cad_dir"]
FRAME = json.load(open(os.path.join(CAD, "ring_frame.json")))   # ring frame facts (make_ring_local.py)
pose = json.load(open(os.path.join(HERE, "pose_hand.json")))
Mrow = np.array(pose["ring_cad_to_camera_matrix_colmajor"]).reshape(4, 4).T
MW = Matrix([list(r) for r in Mrow])

# NOTE: no read_factory_settings here. Factory prefs disable every extension and Blender then deletes the
# extension wheels in ~/Library/Application Support/Blender/<v>/extensions/.local (breaks the user's MCP add-on
# until the next normal start). Clear the startup scene by hand instead.
for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras,
             bpy.data.worlds, bpy.data.images, bpy.data.curves, bpy.data.node_groups):
    for blk in list(coll):
        coll.remove(blk)
for c in list(bpy.data.collections): bpy.data.collections.remove(c)
sc = bpy.context.scene
W, H = pose["res"]
sc.render.resolution_x, sc.render.resolution_y = W, H
sc.render.resolution_percentage = P.get("supersample", 4) * 100
sc.render.engine = "CYCLES"
cy = sc.cycles
prefs = bpy.context.preferences.addons["cycles"].preferences
try:
    prefs.compute_device_type = "METAL"; prefs.get_devices()
    for d in prefs.devices: d.use = True
    cy.device = "GPU"
except Exception as e:
    print("GPU setup failed", e)
cy.samples = P.get("samples", 512) if PASS not in ("uv", "id") else 16
cy.use_denoising = PASS not in ("uv", "id")
cy.use_adaptive_sampling = True; cy.adaptive_threshold = 0.005
cy.max_bounces = 16; cy.glossy_bounces = 8; cy.diffuse_bounces = 4; cy.transmission_bounces = 8; cy.transparent_max_bounces = 8
cy.sample_clamp_indirect = P.get("clamp_indirect", 8.0)
cy.filter_width = 1.5 if PASS != "uv" else 0.01
sc.render.film_transparent = True
sc.view_settings.view_transform = "Standard"; sc.view_settings.look = "None"
sc.view_settings.exposure = 0; sc.view_settings.gamma = 1

x0, y0, x1, y1 = P["border_px"]
sc.render.use_border = True; sc.render.use_crop_to_border = True
sc.render.border_min_x = x0 / W; sc.render.border_max_x = x1 / W
sc.render.border_min_y = 1 - y1 / H; sc.render.border_max_y = 1 - y0 / H

camd = bpy.data.cameras.new("cam"); camd.sensor_fit = "VERTICAL"; camd.sensor_height = 24.0
camd.angle_y = math.radians(pose["cam_fov_deg_vertical"])
camd.clip_start, camd.clip_end = P.get("clip", [10, 20000])
cam = bpy.data.objects.new("CAM", camd); sc.collection.objects.link(cam); sc.camera = cam
cam.matrix_world = Matrix.Identity(4)

def principled(name, base, metal, rough, spec=0.5, coat=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*base, 1)
    b.inputs["Metallic"].default_value = metal; b.inputs["Roughness"].default_value = rough
    b.inputs["Specular IOR Level"].default_value = spec
    b.inputs["Coat Weight"].default_value = coat
    return m
def emit(name, col, strength=1.0):
    m = bpy.data.materials.new(name); m.use_nodes = True; nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != "OUTPUT_MATERIAL": nt.nodes.remove(n)
    e = nt.nodes.new("ShaderNodeEmission"); e.inputs["Color"].default_value = (*col, 1); e.inputs["Strength"].default_value = strength
    nt.links.new(e.outputs[0], nt.nodes["Material Output"].inputs["Surface"]); return m

def brush_steel(m, aniso, amount, centre):
    """Brushed grain of the band. Two independent parts: anisotropy and a fine bump of long streaks.
    Tangent (the direction in which the highlight is stretched), P["steel_tangent"]:
      "around": the tangent turns around the ring axis (ring-local X is the hole axis),
                 tangent = axis x normal, so the highlights run along the band.
      "axis" (default, old params files): the constant tangent along ring X.
    The ring meshes are in ring-local mm."""
    nt = m.node_tree; b = nt.nodes["Principled BSDF"]
    if aniso > 0:
        ax = nt.nodes.new("ShaderNodeCombineXYZ"); ax.inputs[0].default_value = 1.0
        tw = nt.nodes.new("ShaderNodeVectorTransform"); tw.vector_type = "VECTOR"
        tw.convert_from = "OBJECT"; tw.convert_to = "WORLD"
        nt.links.new(ax.outputs[0], tw.inputs[0])
        if P.get("steel_tangent", "axis") == "around":
            geo = nt.nodes.new("ShaderNodeNewGeometry")
            cr = nt.nodes.new("ShaderNodeVectorMath"); cr.operation = "CROSS_PRODUCT"
            nt.links.new(tw.outputs[0], cr.inputs[0]); nt.links.new(geo.outputs["Normal"], cr.inputs[1])
            # where the normal is along the axis (side walls of the band) the cross product is zero:
            # add a little of the axis so the tangent stays valid
            ad = nt.nodes.new("ShaderNodeVectorMath"); ad.operation = "MULTIPLY_ADD"
            ad.inputs[1].default_value = (0.02, 0.02, 0.02)
            nt.links.new(tw.outputs[0], ad.inputs[0]); nt.links.new(cr.outputs[0], ad.inputs[2])
            nm = nt.nodes.new("ShaderNodeVectorMath"); nm.operation = "NORMALIZE"
            nt.links.new(ad.outputs[0], nm.inputs[0]); nt.links.new(nm.outputs[0], b.inputs["Tangent"])
        else:
            nt.links.new(tw.outputs[0], b.inputs["Tangent"])
        b.inputs["Anisotropic"].default_value = min(0.98, aniso)
        b.inputs["Anisotropic Rotation"].default_value = 0.0
    if amount > 0:
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        to = nt.nodes.new("ShaderNodeVectorTransform"); to.vector_type = "POINT"
        to.convert_from = "WORLD"; to.convert_to = "OBJECT"
        nt.links.new(geo.outputs["Position"], to.inputs[0])
        sep = nt.nodes.new("ShaderNodeSeparateXYZ"); nt.links.new(to.outputs[0], sep.inputs[0])
        dy = nt.nodes.new("ShaderNodeMath"); dy.operation = "SUBTRACT"; dy.inputs[1].default_value = centre[1]
        dz = nt.nodes.new("ShaderNodeMath"); dz.operation = "SUBTRACT"; dz.inputs[1].default_value = centre[2]
        nt.links.new(sep.outputs["Y"], dy.inputs[0]); nt.links.new(sep.outputs["Z"], dz.inputs[0])
        th = nt.nodes.new("ShaderNodeMath"); th.operation = "ARCTAN2"
        nt.links.new(dz.outputs[0], th.inputs[0]); nt.links.new(dy.outputs[0], th.inputs[1])
        # streak coordinates: fast along X (line width), slow around the band (line length)
        cx = nt.nodes.new("ShaderNodeCombineXYZ")
        mx = nt.nodes.new("ShaderNodeMath"); mx.operation = "MULTIPLY"; mx.inputs[1].default_value = P.get("steel_brush_lines_per_mm", 7.0)
        mt = nt.nodes.new("ShaderNodeMath"); mt.operation = "MULTIPLY"; mt.inputs[1].default_value = P.get("steel_brush_around", 1.2)
        nt.links.new(sep.outputs["X"], mx.inputs[0]); nt.links.new(th.outputs[0], mt.inputs[0])
        nt.links.new(mx.outputs[0], cx.inputs[0]); nt.links.new(mt.outputs[0], cx.inputs[1])
        nz = nt.nodes.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = 1.0
        nz.inputs["Detail"].default_value = 3.0; nz.inputs["Roughness"].default_value = 0.6
        nt.links.new(cx.outputs[0], nz.inputs["Vector"])
        bp = nt.nodes.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = min(1.0, amount)
        bp.inputs["Distance"].default_value = P.get("steel_brush_depth_mm", 0.1)
        nt.links.new(nz.outputs[0], bp.inputs["Height"]); nt.links.new(bp.outputs["Normal"], b.inputs["Normal"])

def glass_sheen(m, G):
    """Clean black glass. The screen glass is a dome across its width, so real reflections of a sharp
    environment turn into lines along the finger. With P["glass_sheen"] the glass traces no reflection
    rays. It gets one analytic soft card on the reflection vector (the key side), times the Fresnel
    term of glass, plus a small flat ambient. No noise, no streaks."""
    nt = m.node_tree; b = nt.nodes["Principled BSDF"]
    b.inputs["Specular IOR Level"].default_value = 0.0
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    dt = nt.nodes.new("ShaderNodeVectorMath"); dt.operation = "DOT_PRODUCT"
    nt.links.new(geo.outputs["Normal"], dt.inputs[0]); nt.links.new(geo.outputs["Incoming"], dt.inputs[1])
    d2 = nt.nodes.new("ShaderNodeMath"); d2.operation = "MULTIPLY"; d2.inputs[1].default_value = 2.0
    nt.links.new(dt.outputs["Value"], d2.inputs[0])
    sc_ = nt.nodes.new("ShaderNodeVectorMath"); sc_.operation = "SCALE"
    nt.links.new(geo.outputs["Normal"], sc_.inputs[0]); nt.links.new(d2.outputs[0], sc_.inputs["Scale"])
    rf = nt.nodes.new("ShaderNodeVectorMath"); rf.operation = "SUBTRACT"           # R = 2 (N.I) N - I
    nt.links.new(sc_.outputs[0], rf.inputs[0]); nt.links.new(geo.outputs["Incoming"], rf.inputs[1])
    ld = nt.nodes.new("ShaderNodeVectorMath"); ld.operation = "DOT_PRODUCT"
    ld.inputs[1].default_value = tuple(Vector(G["dir"]).normalized())
    nt.links.new(rf.outputs[0], ld.inputs[0])
    lobe = nt.nodes.new("ShaderNodeMapRange"); lobe.interpolation_type = "SMOOTHSTEP"
    lobe.inputs["From Min"].default_value = math.cos(math.radians(G.get("outer_deg", 70.0)))
    lobe.inputs["From Max"].default_value = math.cos(math.radians(G.get("inner_deg", 12.0)))
    nt.links.new(ld.outputs["Value"], lobe.inputs["Value"])
    fr = nt.nodes.new("ShaderNodeFresnel"); fr.inputs["IOR"].default_value = 1.5
    lv = nt.nodes.new("ShaderNodeMath"); lv.operation = "MULTIPLY"                 # Fresnel / 0.04 times the card
    lv.inputs[1].default_value = 25.0
    nt.links.new(fr.outputs[0], lv.inputs[0])
    lobe.inputs["To Max"].default_value = G.get("lobe", 1.0)
    amount = lobe.outputs["Result"]
    if G.get("edge", 0) > 0:
        # Soft gradient from the edge of the glass that is nearest to the card (ring-local XY plane):
        # the look of a large soft box that ends on the glass.
        ll = Matrix([list(r) for r in Mrow[:3, :3]]).transposed() @ Vector(G["dir"]).normalized()
        lxy = Vector((ll.x, ll.y)); plane = min(1.0, lxy.length / 0.5)
        if lxy.length > 1e-4:
            lxy.normalize(); b0, b1 = G.get("bounds_mm", FRAME["screen"]["bounds_mm"])
            cx_, cy_ = (b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2
            ext = abs(lxy.x) * (b1[0] - b0[0]) / 2 + abs(lxy.y) * (b1[1] - b0[1]) / 2
            tcn = nt.nodes.new("ShaderNodeTexCoord")
            pd = nt.nodes.new("ShaderNodeVectorMath"); pd.operation = "DOT_PRODUCT"
            pd.inputs[1].default_value = (lxy.x / ext, lxy.y / ext, 0.0)
            nt.links.new(tcn.outputs["Object"], pd.inputs[0])
            eg = nt.nodes.new("ShaderNodeMapRange"); eg.interpolation_type = "SMOOTHSTEP"
            off = (cx_ * lxy.x + cy_ * lxy.y) / ext
            eg.inputs["From Min"].default_value = off + G.get("edge_start", 0.25)
            eg.inputs["From Max"].default_value = off + 1.1
            eg.inputs["To Max"].default_value = G["edge"] * plane
            nt.links.new(pd.outputs["Value"], eg.inputs["Value"])
            mxn = nt.nodes.new("ShaderNodeMath"); mxn.operation = "MAXIMUM"
            nt.links.new(lobe.outputs["Result"], mxn.inputs[0]); nt.links.new(eg.outputs["Result"], mxn.inputs[1])
            amount = mxn.outputs[0]
    cardc = nt.nodes.new("ShaderNodeVectorMath"); cardc.operation = "SCALE"
    cardc.inputs[0].default_value = tuple(c * G.get("strength", 0.0) for c in G.get("color", [1, 1, 1]))
    nt.links.new(amount, cardc.inputs["Scale"])
    amb = nt.nodes.new("ShaderNodeVectorMath"); amb.operation = "ADD"
    amb.inputs[1].default_value = tuple(G.get("ambient", [0, 0, 0]))
    nt.links.new(cardc.outputs[0], amb.inputs[0])
    tot = nt.nodes.new("ShaderNodeVectorMath"); tot.operation = "SCALE"
    nt.links.new(amb.outputs[0], tot.inputs[0]); nt.links.new(lv.outputs[0], tot.inputs["Scale"])
    nt.links.new(tot.outputs[0], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = 1.0

steel = principled("polished_steel", P["steel_base"], 1.0, P["steel_rough"])
# optional brushed grain (defaults 0: old params files give the same polished steel)
_hc = pose["ring_frame_facts_mm"]["hole_centre"]
if P.get("steel_aniso", 0.0) > 0 or P.get("steel_brush", 0.0) > 0:
    brush_steel(steel, float(P.get("steel_aniso", 0.0)), float(P.get("steel_brush", 0.0)), _hc)
darkm = principled("sensor_dark", [0.03, 0.03, 0.028], 0.0, P.get("dark_rough", 0.3), 0.5)
glass = principled("black_glass", [P["glass_base"]] * 3, 0.0, P["glass_rough"], P["glass_spec"])
if P.get("glass_sheen") and PASS in ("beauty", "save"):
    glass_sheen(glass, P["glass_sheen"])
# ring-part convention (pipeline/RING_PARTS.md): part role -> material
MATMAP = {"ring_band": steel, "ring_bezel": steel, "ring_liner": darkm, "ring_glass": glass}
if PASS == "id":
    ids = {"ring_band": emit("id_band", (0.6, 0.6, 0.6)), "ring_bezel": emit("id_bezel", (0.9, 0.9, 0.9)),
           "ring_liner": emit("id_liner", (0.1, 0.1, 0.1)), "ring_glass": emit("id_glass", (0, 0.3, 1))}
    MATMAP = ids
if PASS == "uv":
    blk = emit("uv_black", (0, 0, 0), 0.0)
    MATMAP = {k: blk for k in MATMAP}

D = dict(np.load(os.path.join(CAD, "ring_local.npz"))); meta = json.load(open(os.path.join(CAD, "ring_local.json")))

def deform_ring(Pv, shift):
    """Ring size (same rule as src/ring/ring-size.ts): the head moves along +Z,
    the band moves along its radius, with a smooth blend between 40 and 65 degrees."""
    if not shift: return Pv
    C = np.array(FRAME["hole_centre_mm"]); q = Pv - C
    y, z = q[:, 1], q[:, 2]; r = np.maximum(np.hypot(y, z), 1e-9)
    ang = np.degrees(np.arctan2(np.abs(y), z))
    h0, h1 = FRAME.get("head_end_deg", 40.0), FRAME.get("band_start_deg", 65.0)
    t = np.clip((ang - h0) / (h1 - h0), 0.0, 1.0); band = t * t * (3 - 2 * t)
    out = Pv.copy()
    out[:, 1] = Pv[:, 1] + (y / r) * shift * band
    out[:, 2] = Pv[:, 2] + (z / r) * shift * band + shift * (1 - band)
    return out

RING_SHIFT = float(P.get("ring_shift_mm", 0.0) or 0.0)
for _m in meta:
    D[f"P{_m['i']}"] = deform_ring(D[f"P{_m['i']}"], RING_SHIFT)
ring = bpy.data.objects.new("RING", None); sc.collection.objects.link(ring); ring.matrix_world = MW
ring_objs = []
for m in meta:
    key = [m["part"]] if m.get("part") in MATMAP else []
    if not key: print("skip part", m["name"], m["mat"]); continue
    Pv = D[f"P{m['i']}"]; F = D[f"F{m['i']}"]
    me = bpy.data.meshes.new(f"part{m['i']}")
    me.from_pydata(Pv.tolist(), [], F.tolist()); me.update(); me.shade_smooth()
    if m["has_n"]:
        me.normals_split_custom_set_from_vertices([tuple(n) for n in D[f"N{m['i']}"]])
    me.materials.append(MATMAP[key[0]])
    o = bpy.data.objects.new(f"{key[0]}_{m['i']}", me); sc.collection.objects.link(o)
    o.parent = ring; o.matrix_parent_inverse = Matrix.Identity(4)
    ring_objs.append(o)

UVB = None
GLASS_PARTS = [m["i"] for m in meta if m.get("part") == "ring_glass"]
if PASS == "uv" and GLASS_PARTS:
    # screen top glass face (ring_glass parts, normal +Z, upper half of the glass): emission = (u, v, 1)
    Pl, Fl, base = [], [], 0
    for gi in GLASS_PARTS:
        Pl.append(D[f"P{gi}"]); Fl.append(D[f"F{gi}"] + base); base += len(D[f"P{gi}"])
    Pv = np.concatenate(Pl); F = np.concatenate(Fl)
    v = Pv[F]; nn = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]); nn /= np.maximum(np.linalg.norm(nn, axis=1)[:, None], 1e-12)
    zmin = FRAME["screen"]["top_min_z_mm"] + RING_SHIFT                # the head moves along +Z with the ring size
    sel = (nn[:, 2] > 0.3) & (v.mean(1)[:, 2] > zmin)
    Fs = F[sel]; used = np.unique(Fs); remap = -np.ones(len(Pv), int); remap[used] = np.arange(len(used))
    Pt = Pv[used] + np.array([0, 0, 0.005]); Ft = remap[Fs]
    lo, hi = Pt.min(0), Pt.max(0); UVB = [lo.tolist(), hi.tolist()]
    me = bpy.data.meshes.new("screen_top"); me.from_pydata(Pt.tolist(), [], Ft.tolist()); me.update()
    att = me.attributes.new("uvcol", "FLOAT_COLOR", "POINT")
    for i, q in enumerate(Pt):
        att.data[i].color = ((q[0] - lo[0]) / (hi[0] - lo[0]), (q[1] - lo[1]) / (hi[1] - lo[1]), 1.0, 1.0)
    mt = bpy.data.materials.new("uv_emit"); mt.use_nodes = True; nt = mt.node_tree
    for n in list(nt.nodes):
        if n.type != "OUTPUT_MATERIAL": nt.nodes.remove(n)
    at = nt.nodes.new("ShaderNodeAttribute"); at.attribute_name = "uvcol"
    e = nt.nodes.new("ShaderNodeEmission"); e.inputs["Strength"].default_value = 1.0
    nt.links.new(at.outputs["Color"], e.inputs["Color"]); nt.links.new(e.outputs[0], nt.nodes["Material Output"].inputs["Surface"])
    me.materials.append(mt)
    o = bpy.data.objects.new("SCREEN_UV", me); sc.collection.objects.link(o); o.parent = ring; o.matrix_parent_inverse = Matrix.Identity(4)
    json.dump(dict(u="ring-local X from %.2f (u=0) to %.2f (u=1), along the finger" % (lo[0], hi[0]),
                   v="ring-local Y from %.2f (v=0, side marker -Y, toward the thumb) to %.2f (v=1)" % (lo[1], hi[1]),
                   B="1 inside the screen top face; RGB premultiplied by coverage (alpha)", bounds_mm=UVB),
              open(os.path.join(HERE, "screen_uv_convention.json"), "w"), indent=1)

HC = np.array(pose["ring_frame_facts_mm"]["hole_centre"])
def finger_mesh(name, prof, seg=96):
    vs, fs = [], []
    for (dx, r) in prof:
        for k in range(seg):
            a = 2 * math.pi * k / seg
            vs.append((HC[0] + dx, HC[1] + r * math.cos(a), HC[2] + r * math.sin(a)))
    for i in range(len(prof) - 1):
        for k in range(seg):
            a, b = i * seg + k, i * seg + (k + 1) % seg
            fs.append((a, b, b + seg, a + seg))
    c0 = len(vs); vs.append((HC[0] + prof[0][0], HC[1], HC[2])); c1 = len(vs); vs.append((HC[0] + prof[-1][0], HC[1], HC[2]))
    for k in range(seg):
        fs.append((c0, (k + 1) % seg, k)); fs.append((c1, (len(prof) - 1) * seg + k, (len(prof) - 1) * seg + (k + 1) % seg))
    me = bpy.data.meshes.new(name); me.from_pydata(vs, [], fs); me.update(); me.shade_smooth()
    o = bpy.data.objects.new(name, me); sc.collection.objects.link(o); o.parent = ring; o.matrix_parent_inverse = Matrix.Identity(4)
    return o
hold = finger_mesh("FINGER_HOLDOUT", P["holdout_profile"])
refl = finger_mesh("FINGER_REFLECT", P["reflect_profile"])
recv = finger_mesh("FINGER_RECEIVER", P["receiver_profile"])

WASH = P.get("refl_wash") if PASS in ("beauty", "save") else None
def wash_color(nt, vec_socket, sign=1.0):
    """Key wash: one wide soft light at infinity, seen in reflections only. It makes the side of the
    ring that faces the key bright. Returns a colour socket: radiance * colour * smooth lobe of the
    angle between the ray direction and WASH["dir"]. `vec_socket` is the ray direction times `sign`."""
    wd_ = Vector(WASH["dir"]).normalized() * sign
    dt = nt.nodes.new("ShaderNodeVectorMath"); dt.operation = "DOT_PRODUCT"; dt.inputs[1].default_value = tuple(wd_)
    nt.links.new(vec_socket, dt.inputs[0])
    lb = nt.nodes.new("ShaderNodeMapRange"); lb.interpolation_type = "SMOOTHSTEP"
    lb.inputs["From Min"].default_value = math.cos(math.radians(WASH.get("outer_deg", 60.0)))
    lb.inputs["From Max"].default_value = math.cos(math.radians(WASH.get("inner_deg", 20.0)))
    nt.links.new(dt.outputs["Value"], lb.inputs["Value"])
    sc_ = nt.nodes.new("ShaderNodeVectorMath"); sc_.operation = "SCALE"
    sc_.inputs[0].default_value = tuple(c * WASH.get("radiance", 0.0) for c in WASH.get("color", [1, 1, 1]))
    nt.links.new(lb.outputs["Result"], sc_.inputs["Scale"])
    out_ = sc_.outputs[0]
    if WASH.get("core_radiance", 0) > 0:
        # Hot core of the wash: a narrow bright strip inside the wide soft lobe. A curved band face sweeps
        # across it and shows one crisp bright line next to dark metal, not a flat pale grey.
        lc = nt.nodes.new("ShaderNodeMapRange"); lc.interpolation_type = "SMOOTHSTEP"
        lc.inputs["From Min"].default_value = math.cos(math.radians(WASH.get("core_outer_deg", 22.0)))
        lc.inputs["From Max"].default_value = math.cos(math.radians(WASH.get("core_inner_deg", 4.0)))
        nt.links.new(dt.outputs["Value"], lc.inputs["Value"])
        cc = nt.nodes.new("ShaderNodeVectorMath"); cc.operation = "SCALE"
        cc.inputs[0].default_value = tuple(c * WASH["core_radiance"] for c in WASH.get("color", [1, 1, 1]))
        nt.links.new(lc.outputs["Result"], cc.inputs["Scale"])
        ad = nt.nodes.new("ShaderNodeVectorMath"); ad.operation = "ADD"
        nt.links.new(out_, ad.inputs[0]); nt.links.new(cc.outputs[0], ad.inputs[1]); out_ = ad.outputs[0]
    return out_
RING = P.get("refl_ring") if PASS in ("beauty", "save") else None
def ring_color(nt, vec_socket, sign=1.0):
    """Edge ring: a thin band of light all around the ring in the image plane, a little toward the
    camera, seen in reflections only. A 45 degree chamfer reflects the image plane, so the chamfer of
    the bezel shows one thin bright line all around. The line is brightest on the key side:
    level = radiance * (base + (1 - base) * max(0, ray . key_in_plane)) * band(ray . camera_axis)."""
    dz = nt.nodes.new("ShaderNodeVectorMath"); dz.operation = "DOT_PRODUCT"; dz.inputs[1].default_value = (0.0, 0.0, sign)
    nt.links.new(vec_socket, dz.inputs[0])
    e0, e1, wd_ = (math.radians(a) for a in (RING.get("low_deg", -4.0), RING.get("high_deg", 12.0), RING.get("soft_deg", 4.0)))
    up = nt.nodes.new("ShaderNodeMapRange"); up.interpolation_type = "SMOOTHSTEP"
    up.inputs["From Min"].default_value = math.sin(e0 - wd_); up.inputs["From Max"].default_value = math.sin(e0)
    dn = nt.nodes.new("ShaderNodeMapRange"); dn.interpolation_type = "SMOOTHSTEP"
    dn.inputs["From Min"].default_value = math.sin(e1 + wd_); dn.inputs["From Max"].default_value = math.sin(e1)
    nt.links.new(dz.outputs["Value"], up.inputs["Value"]); nt.links.new(dz.outputs["Value"], dn.inputs["Value"])
    bd = nt.nodes.new("ShaderNodeMath"); bd.operation = "MULTIPLY"
    nt.links.new(up.outputs["Result"], bd.inputs[0]); nt.links.new(dn.outputs["Result"], bd.inputs[1])
    k = Vector((RING.get("key_dir", [0, 1, 0])[0], RING.get("key_dir", [0, 1, 0])[1], 0.0))
    k = k.normalized() * sign if k.length > 1e-4 else Vector((0, 0, 0))
    dk = nt.nodes.new("ShaderNodeVectorMath"); dk.operation = "DOT_PRODUCT"; dk.inputs[1].default_value = tuple(k)
    nt.links.new(vec_socket, dk.inputs[0])
    mx = nt.nodes.new("ShaderNodeMath"); mx.operation = "MAXIMUM"; mx.inputs[1].default_value = 0.0
    nt.links.new(dk.outputs["Value"], mx.inputs[0])
    pw = nt.nodes.new("ShaderNodeMath"); pw.operation = "POWER"; pw.inputs[1].default_value = RING.get("key_power", 2.0)
    nt.links.new(mx.outputs[0], pw.inputs[0])
    base = RING.get("base", 0.3) if k.length > 0 else 1.0
    lv = nt.nodes.new("ShaderNodeMath"); lv.operation = "MULTIPLY_ADD"
    lv.inputs[1].default_value = 1.0 - base; lv.inputs[2].default_value = base
    nt.links.new(pw.outputs[0], lv.inputs[0])
    tt = nt.nodes.new("ShaderNodeMath"); tt.operation = "MULTIPLY"
    nt.links.new(lv.outputs[0], tt.inputs[0]); nt.links.new(bd.outputs[0], tt.inputs[1])
    sc_ = nt.nodes.new("ShaderNodeVectorMath"); sc_.operation = "SCALE"
    sc_.inputs[0].default_value = tuple(c * RING.get("radiance", 0.0) for c in RING.get("color", [1, 1, 1]))
    nt.links.new(tt.outputs[0], sc_.inputs["Scale"])
    return sc_.outputs[0]
plate_img = bpy.data.images.load(os.path.join(HERE, "plate.png"))
def plate_tint(amount):
    """Colour of the neutral reflection sources (fill card, studio): white mixed toward the mean
    colour of the photo, so a warm photo gives warm metal. Returns linear RGB with a maximum of 1."""
    if amount <= 0: return (1.0, 1.0, 1.0)
    px = np.empty(plate_img.size[0] * plate_img.size[1] * 4, np.float32); plate_img.pixels.foreach_get(px)
    c = px.reshape(-1, 4)[::7, :3]                       # 8 bit sRGB values
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).mean(0)
    c = c / max(float(c.max()), 1e-6)
    return tuple(float(1 - amount + amount * v) for v in c)
TINT = plate_tint(P.get("refl_plate_tint", 0.0)) if PASS in ("beauty", "save") else (1.0, 1.0, 1.0)
def proj_emit(strength, gamma=1.0, wash=False):
    m = bpy.data.materials.new("proj_plate"); m.use_nodes = True; nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != "OUTPUT_MATERIAL": nt.nodes.remove(n)
    tc = nt.nodes.new("ShaderNodeTexCoord"); tex = nt.nodes.new("ShaderNodeTexImage"); tex.image = plate_img; tex.extension = "EXTEND"
    em = nt.nodes.new("ShaderNodeEmission"); em.inputs["Strength"].default_value = strength
    nt.links.new(tc.outputs["Window"], tex.inputs["Vector"])
    if gamma != 1.0:                                  # darker shadows in the reflection, same highlights
        gm = nt.nodes.new("ShaderNodeGamma"); gm.inputs["Gamma"].default_value = gamma
        nt.links.new(tex.outputs["Color"], gm.inputs["Color"]); nt.links.new(gm.outputs["Color"], em.inputs["Color"])
    else:
        nt.links.new(tex.outputs["Color"], em.inputs["Color"])
    surf = em.outputs["Emission"]
    if wash and WASH and WASH.get("radiance", 0) > 0:
        # the card hides the world behind the ring, so it carries the key wash for those directions
        geo = nt.nodes.new("ShaderNodeNewGeometry"); e2 = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(wash_color(nt, geo.outputs["Incoming"], -1.0), e2.inputs["Color"])
        ad = nt.nodes.new("ShaderNodeAddShader"); nt.links.new(surf, ad.inputs[0]); nt.links.new(e2.outputs[0], ad.inputs[1])
        surf = ad.outputs[0]
    if wash and RING and RING.get("radiance", 0) > 0:
        geo = nt.nodes.new("ShaderNodeNewGeometry"); e3 = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(ring_color(nt, geo.outputs["Incoming"], -1.0), e3.inputs["Color"])
        ad = nt.nodes.new("ShaderNodeAddShader"); nt.links.new(surf, ad.inputs[0]); nt.links.new(e3.outputs[0], ad.inputs[1])
        surf = ad.outputs[0]
    nt.links.new(surf, nt.nodes["Material Output"].inputs["Surface"]); return m
REFL_GAMMA = P.get("refl_gamma", 1.0) if PASS in ("beauty", "save") else 1.0
refl.data.materials.append(proj_emit(P.get("proj_strength", 0.5), REFL_GAMMA))
card = None
if P.get("card_behind", 0) > 0:
    zc = float((Mrow @ np.array([*HC, 1.0]))[2]) - P["card_behind"]; s_ = -zc * 0.6
    me = bpy.data.meshes.new("card"); me.from_pydata([(-s_, -s_, zc), (s_, -s_, zc), (s_, s_, zc), (-s_, s_, zc)], [], [(0, 1, 2, 3)]); me.update()
    card = bpy.data.objects.new("PLATE_CARD", me); sc.collection.objects.link(card)
    card.data.materials.append(proj_emit(P.get("card_strength", 1.0), REFL_GAMMA, wash=True))
white = principled("receiver_white", [0.8, 0.8, 0.8], 0.0, 0.6, 0.3)
recv.data.materials.append(white); hold.data.materials.append(white)

def vis(o, cam=True, glossy=True, diffuse=True, shadow=True, trans=True, scatter=True):
    o.visible_camera = cam; o.visible_glossy = glossy; o.visible_diffuse = diffuse
    o.visible_shadow = shadow; o.visible_transmission = trans; o.visible_volume_scatter = scatter

# ---------- world: plate-coloured gradient (up = +Y) + plate as environment + low HDRI ----------
wd = bpy.data.worlds.new("W"); sc.world = wd; wd.use_nodes = True; wt = wd.node_tree
for n in list(wt.nodes):
    if n.type != "OUTPUT_WORLD": wt.nodes.remove(n)
tc = wt.nodes.new("ShaderNodeTexCoord")
sep = wt.nodes.new("ShaderNodeSeparateXYZ"); wt.links.new(tc.outputs["Generated"], sep.inputs[0])
mr = wt.nodes.new("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = -1; mr.inputs["From Max"].default_value = 1
wt.links.new(sep.outputs["Y"], mr.inputs["Value"])
ramp = wt.nodes.new("ShaderNodeValToRGB"); wt.links.new(mr.outputs["Result"], ramp.inputs["Fac"])
stops = P["env_stops"]; els = ramp.color_ramp.elements
while len(els) < len(stops): els.new(0.5)
for e, (pos, col) in zip(els, stops): e.position = pos; e.color = (*col, 1)
bgs = wt.nodes.new("ShaderNodeBackground"); bgs.inputs["Strength"].default_value = P.get("sky_strength", 1.0)
wt.links.new(ramp.outputs["Color"], bgs.inputs["Color"]); out = bgs.outputs["Background"]
def add_shader(a, b):
    ad = wt.nodes.new("ShaderNodeAddShader"); wt.links.new(a, ad.inputs[0]); wt.links.new(b, ad.inputs[1]); return ad.outputs["Shader"]
if P.get("plate_env", 0) > 0:
    mp = wt.nodes.new("ShaderNodeMapping"); mp.vector_type = "VECTOR"
    mp.inputs["Rotation"].default_value = [math.radians(a) for a in P.get("plate_env_rot", [90, 0, 0])]
    envp = wt.nodes.new("ShaderNodeTexEnvironment"); envp.image = plate_img
    bgp = wt.nodes.new("ShaderNodeBackground"); bgp.inputs["Strength"].default_value = P["plate_env"]
    wt.links.new(tc.outputs["Generated"], mp.inputs["Vector"]); wt.links.new(mp.outputs["Vector"], envp.inputs["Vector"])
    wt.links.new(envp.outputs["Color"], bgp.inputs["Color"]); out = add_shader(out, bgp.outputs["Background"])
if P.get("hdri") and P.get("hdri_mix", 0) > 0:
    mp = wt.nodes.new("ShaderNodeMapping"); mp.vector_type = "VECTOR"
    mp.inputs["Rotation"].default_value = [math.radians(a) for a in P.get("hdri_rot", [90, 0, 0])]
    envh = wt.nodes.new("ShaderNodeTexEnvironment"); envh.image = bpy.data.images.load(P["hdri"])
    bgh = wt.nodes.new("ShaderNodeBackground"); bgh.inputs["Strength"].default_value = P["hdri_mix"]
    wt.links.new(tc.outputs["Generated"], mp.inputs["Vector"]); wt.links.new(mp.outputs["Vector"], envh.inputs["Vector"])
    wt.links.new(envh.outputs["Color"], bgh.inputs["Color"]); out = add_shader(out, bgh.outputs["Background"])
if P.get("plate_env_glossy") is not None and PASS in ("beauty", "save"):
    # Reflection environment of the metal: the same parts, with their own levels and more contrast.
    # Diffuse rays keep the full environment above.
    bg2 = wt.nodes.new("ShaderNodeBackground"); bg2.inputs["Strength"].default_value = P.get("sky_glossy", P.get("sky_strength", 1.0))
    wt.links.new(ramp.outputs["Color"], bg2.inputs["Color"]); out2 = bg2.outputs["Background"]
    if P["plate_env_glossy"] > 0:
        mp = wt.nodes.new("ShaderNodeMapping"); mp.vector_type = "VECTOR"
        mp.inputs["Rotation"].default_value = [math.radians(a) for a in P.get("plate_env_rot", [90, 0, 0])]
        envp = wt.nodes.new("ShaderNodeTexEnvironment"); envp.image = plate_img
        gm = wt.nodes.new("ShaderNodeGamma"); gm.inputs["Gamma"].default_value = P.get("refl_gamma", 1.0)
        bgp = wt.nodes.new("ShaderNodeBackground"); bgp.inputs["Strength"].default_value = P["plate_env_glossy"]
        wt.links.new(tc.outputs["Generated"], mp.inputs["Vector"]); wt.links.new(mp.outputs["Vector"], envp.inputs["Vector"])
        wt.links.new(envp.outputs["Color"], gm.inputs["Color"]); wt.links.new(gm.outputs["Color"], bgp.inputs["Color"])
        out2 = add_shader(out2, bgp.outputs["Background"])
    hg = P.get("hdri_glossy", P.get("hdri_mix", 0))
    if P.get("hdri") and hg > 0:
        mp = wt.nodes.new("ShaderNodeMapping"); mp.vector_type = "VECTOR"
        mp.inputs["Rotation"].default_value = [math.radians(a) for a in P.get("hdri_rot", [90, 0, 0])]
        envh2 = wt.nodes.new("ShaderNodeTexEnvironment"); envh2.image = bpy.data.images.load(P["hdri"], check_existing=True)
        bgh2 = wt.nodes.new("ShaderNodeBackground"); bgh2.inputs["Strength"].default_value = hg
        wt.links.new(tc.outputs["Generated"], mp.inputs["Vector"]); wt.links.new(mp.outputs["Vector"], envh2.inputs["Vector"])
        tn = wt.nodes.new("ShaderNodeVectorMath"); tn.operation = "MULTIPLY"; tn.inputs[1].default_value = TINT
        wt.links.new(envh2.outputs["Color"], tn.inputs[0])
        wt.links.new(tn.outputs[0], bgh2.inputs["Color"]); out2 = add_shader(out2, bgh2.outputs["Background"])
    if WASH and WASH.get("radiance", 0) > 0:
        bgw = wt.nodes.new("ShaderNodeBackground"); wt.links.new(wash_color(wt, tc.outputs["Generated"]), bgw.inputs["Color"])
        out2 = add_shader(out2, bgw.outputs["Background"])
    if RING and RING.get("radiance", 0) > 0:
        bgr = wt.nodes.new("ShaderNodeBackground"); wt.links.new(ring_color(wt, tc.outputs["Generated"]), bgr.inputs["Color"])
        out2 = add_shader(out2, bgr.outputs["Background"])
    lp = wt.nodes.new("ShaderNodeLightPath"); mixw = wt.nodes.new("ShaderNodeMixShader")
    wt.links.new(lp.outputs["Is Glossy Ray"], mixw.inputs["Fac"])
    wt.links.new(out, mixw.inputs[1]); wt.links.new(out2, mixw.inputs[2]); out = mixw.outputs["Shader"]
wt.links.new(out, wt.nodes["World Output"].inputs["Surface"])

hcw = Mrow @ np.array([*HC, 1.0])
def area(name, ka):
    dvec = Vector(ka["dir"]).normalized()
    ld = bpy.data.lights.new(name, "AREA"); ld.shape = "DISK"; ld.size = ka["size"]
    ld.energy = ka["radiance"] * ka["size"] ** 2 * math.pi; ld.color = ka.get("color", [1, 1, 1])
    ar = bpy.data.objects.new(name, ld); sc.collection.objects.link(ar)
    ar.location = Vector(hcw[:3]) + dvec * ka["dist"]
    ar.rotation_euler = dvec.to_track_quat("Z", "Y").to_euler()
    ar.visible_camera = False; ar.visible_diffuse = ka.get("diffuse", True); ar.visible_glossy = ka.get("glossy", True)
    return ar
def sun(name, to_light, strength, color, angle_deg):
    ld = bpy.data.lights.new(name, "SUN"); ld.energy = strength; ld.color = color; ld.angle = math.radians(angle_deg)
    o = bpy.data.objects.new(name, ld); sc.collection.objects.link(o)
    o.rotation_euler = Vector(to_light).normalized().to_track_quat("Z", "Y").to_euler(); return o
def refl_card(name, kc):
    """Soft edged emission disc that only the reflections see: one crisp highlight source.
    The emission is kc["radiance"] in the middle and falls to zero at the edge (smooth, from kc["soft"] of the radius)."""
    dvec = Vector(kc["dir"]).normalized(); rad = kc["size"] / 2.0; seg = 48
    vs = [(0.0, 0.0, 0.0)] + [(rad * math.cos(2 * math.pi * k / seg), rad * math.sin(2 * math.pi * k / seg), 0.0) for k in range(seg)]
    me = bpy.data.meshes.new(name); me.from_pydata(vs, [], [(0, 1 + k, 1 + (k + 1) % seg) for k in range(seg)]); me.update()
    m = bpy.data.materials.new(name); m.use_nodes = True; nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != "OUTPUT_MATERIAL": nt.nodes.remove(n)
    tc_ = nt.nodes.new("ShaderNodeTexCoord"); ln = nt.nodes.new("ShaderNodeVectorMath"); ln.operation = "LENGTH"
    nt.links.new(tc_.outputs["Object"], ln.inputs[0])
    fo = nt.nodes.new("ShaderNodeMapRange"); fo.interpolation_type = "SMOOTHSTEP"
    fo.inputs["From Min"].default_value = rad * min(0.98, max(0.0, kc.get("soft", 0.5))); fo.inputs["From Max"].default_value = rad
    fo.inputs["To Min"].default_value = kc["radiance"]; fo.inputs["To Max"].default_value = 0.0
    nt.links.new(ln.outputs["Value"], fo.inputs["Value"])
    col = kc.get("color", [1, 1, 1])
    if kc.get("plate_tint"): col = [a * b for a, b in zip(col, TINT)]
    em = nt.nodes.new("ShaderNodeEmission"); em.inputs["Color"].default_value = (*col, 1)
    nt.links.new(fo.outputs["Result"], em.inputs["Strength"])
    nt.links.new(em.outputs[0], nt.nodes["Material Output"].inputs["Surface"])
    me.materials.append(m)
    o = bpy.data.objects.new(name, me); sc.collection.objects.link(o)
    o.location = Vector(hcw[:3]) + dvec * kc["dist"]
    o.rotation_euler = dvec.to_track_quat("Z", "Y").to_euler()
    vis(o, cam=False, glossy=True, diffuse=False, shadow=False, trans=False, scatter=False)
    return o
CARDS = P.get("refl_cards") if PASS in ("beauty", "save") else None
if PASS not in ("uv", "id"):
    for i, ka in enumerate(P.get("areas", [])):
        ar_ = area(f"AREA_{i}", ka)
        # with reflection cards the area lights give the diffuse light only (the cards are the highlights)
        if CARDS is not None: ar_.visible_glossy = False
    for i, kc in enumerate(CARDS or []):
        if kc.get("radiance", 0) > 0: refl_card(f"REFL_CARD_{i}", kc)
    if P.get("key_sun"):
        ks = P["key_sun"]; sun("KEY_SUN", ks["dir"], ks["strength"], ks["color"], ks.get("angle", 3.0))

if PASS in ("beauty", "save", "uv", "id"):
    hold.is_holdout = True; vis(hold, cam=True, glossy=False, diffuse=False, shadow=True)
    vis(refl, cam=False, glossy=True, diffuse=True, shadow=False)
    recv.hide_render = True
    if card: vis(card, cam=False, glossy=True, diffuse=True, shadow=False)
    if PASS in ("uv", "id"):
        refl.hide_render = True
        if card: card.hide_render = True
        bgs.inputs["Strength"].default_value = 0.0
        wt.links.new(bgs.outputs["Background"], wt.nodes["World Output"].inputs["Surface"])
elif PASS in ("shadowA", "shadowB"):
    hold.hide_render = True; refl.hide_render = True
    if card: card.hide_render = True
    vis(recv, cam=True)
    for o in ring_objs:
        vis(o, cam=False, glossy=False, diffuse=(PASS == "shadowA"), shadow=(PASS == "shadowA"))
        if PASS == "shadowB": o.hide_render = True

if PASS == "save":
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, "ring_on_finger.blend")); sys.exit(0)

sc.render.image_settings.file_format = "OPEN_EXR"; sc.render.image_settings.color_depth = "32"
sc.render.image_settings.color_mode = "RGBA"
outp = os.path.join(HERE, "renders", f"{P.get('tag', 'r')}_{PASS}.exr")
os.makedirs(os.path.dirname(outp), exist_ok=True)
sc.render.filepath = outp
bpy.ops.render.render(write_still=True)
print("WROTE", outp)
