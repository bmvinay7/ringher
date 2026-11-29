"""Turns a ring GLB that follows the RingHer ring-part convention into the ring files of the app.

Run:  python3 pipeline/scripts/make_ring_local.py public/ring/sample_ring.glb
Needs numpy only (no Blender). The GLB is read directly, so the ring-local coordinates are exactly
the coordinates that the live preview (three.js GLTFLoader) sees.

Convention (see pipeline/RING_PARTS.md):
  - A node named "ring" defines the ring frame. Its local units are millimetres. Without such a node,
    the scene root is the frame and the GLB is taken as metres (x 1000).
  - Ring frame: hole axis = X, hole centre = (0, 0, 0) unless --hole-centre is given,
    screen faces +Z, the side marker (the thumb side of the wearer) is on -Y.
  - Each mesh is a part. Its role comes from the node name, the mesh name or the material name,
    the first one that starts with a known prefix (case does not matter):
        ring_band   polished metal band            (required)
        ring_bezel  metal frame of a screen module (optional)
        ring_liner  dark inner sleeve or dark trim (optional)
        ring_glass  screen glass; its flat top face (normal +Z) is the screen (optional)
    Meshes without a known prefix are skipped.

Writes:
  pipeline/assets/ring_local.npz    P<i> (vertices, mm), F<i> (triangles), N<i> (normals) per part
  pipeline/assets/ring_local.json   [{i, name, mat, part, has_n, pbr}]
  pipeline/assets/ring_frame.json   frame facts (hole centre, inner diameter, screen canvas, ...)
  src/ring/ring-model.generated.ts  the same frame facts for the app"""
import argparse
import json
import os
import struct
import sys

import numpy as np

ROLES = ("ring_band", "ring_bezel", "ring_liner", "ring_glass")
COMPONENT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def norm_name(s):
    return "".join(ch for ch in str(s or "").lower() if ch.isalnum() or ch == "_")


def role_of(*names):
    for n in names:
        k = norm_name(n)
        for r in ROLES:
            if k.startswith(r):
                return r
    return None


def read_glb(path):
    data = open(path, "rb").read()
    magic, version, _ = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        sys.exit(f"{path}: not a binary glTF 2.0 file")
    off, js, binc = 12, None, b""
    while off < len(data):
        ln, kind = struct.unpack_from("<I4s", data, off)
        chunk = data[off + 8: off + 8 + ln]
        if kind == b"JSON":
            js = json.loads(chunk.decode("utf8"))
        elif kind == b"BIN\x00":
            binc = chunk
        off += 8 + ln
    return js, binc


def accessor(js, binc, idx):
    a = js["accessors"][idx]
    if "sparse" in a:
        sys.exit("sparse accessors are not supported")
    bv = js["bufferViews"][a["bufferView"]]
    dt = np.dtype(COMPONENT[a["componentType"]])
    w = WIDTH[a["type"]]
    start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = bv.get("byteStride", 0) or dt.itemsize * w
    n = a["count"]
    raw = np.frombuffer(binc, np.uint8, count=stride * (n - 1) + dt.itemsize * w, offset=start)
    rows = np.lib.stride_tricks.as_strided(raw, shape=(n, dt.itemsize * w), strides=(stride, 1))
    return np.ascontiguousarray(rows).view(dt).reshape(n, w).astype(np.float64 if dt == np.float32 else np.int64)


def local_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], float).reshape(4, 4).T
    t = np.array(node.get("translation", [0, 0, 0]), float)
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    s = np.array(node.get("scale", [1, 1, 1]), float)
    R = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    M = np.eye(4); M[:3, :3] = R * s; M[:3, 3] = t
    return M


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("glb")
    ap.add_argument("--hole-centre", default="0,0,0", help="ring-local mm, default 0,0,0")
    ap.add_argument("--head-end-deg", type=float, default=40.0,
                    help="ring size change: points within this angle from +Z move with the head")
    ap.add_argument("--band-start-deg", type=float, default=65.0,
                    help="ring size change: points beyond this angle move with the band radius")
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    ap.add_argument("--assets", default=os.path.join(root, "pipeline", "assets"))
    ap.add_argument("--ts-out", default=os.path.join(root, "src", "ring", "ring-model.generated.ts"))
    args = ap.parse_args()

    js, binc = read_glb(args.glb)
    nodes = js.get("nodes", [])
    scene = js.get("scenes", [{}])[js.get("scene", 0)]
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            parent[c] = i
    world = {}

    def world_of(i):
        if i not in world:
            M = local_matrix(nodes[i])
            world[i] = world_of(parent[i]) @ M if i in parent else M
        return world[i]

    frame = next((i for i, n in enumerate(nodes) if norm_name(n.get("name")) == "ring"), None)
    if frame is None:
        print("no node named 'ring': the scene root is the frame, GLB units taken as metres")
        to_ring = np.diag([1000.0, 1000.0, 1000.0, 1.0])
        under = set(range(len(nodes)))
    else:
        to_ring = np.linalg.inv(world_of(frame))
        under = set()
        stack = [frame]
        while stack:
            k = stack.pop(); under.add(k); stack.extend(nodes[k].get("children", []))
    del scene

    mats = js.get("materials", [])
    meshes = js.get("meshes", [])
    parts, arrays = [], {}
    for ni in sorted(under):
        n = nodes[ni]
        if "mesh" not in n:
            continue
        mesh = meshes[n["mesh"]]
        M = to_ring @ world_of(ni)
        L = M[:3, :3]; Ln = np.linalg.inv(L).T
        for prim in mesh["primitives"]:
            if prim.get("mode", 4) != 4:
                print("skip non-triangle primitive in", n.get("name")); continue
            if "KHR_draco_mesh_compression" in prim.get("extensions", {}):
                sys.exit("Draco compressed GLB files are not supported. Export without compression.")
            mat = mats[prim["material"]] if "material" in prim else {}
            role = role_of(n.get("name"), mesh.get("name"), mat.get("name"))
            if role is None:
                print("skip part", n.get("name"), mat.get("name")); continue
            P = accessor(js, binc, prim["attributes"]["POSITION"])
            P = P @ L.T + M[:3, 3]
            F = (accessor(js, binc, prim["indices"]).reshape(-1, 3) if "indices" in prim
                 else np.arange(len(P)).reshape(-1, 3))
            if np.linalg.det(L) < 0:
                F = F[:, ::-1]
            has_n = "NORMAL" in prim["attributes"]
            if has_n:
                N = accessor(js, binc, prim["attributes"]["NORMAL"]) @ Ln.T
            else:
                N = np.zeros_like(P)
                tri = P[F]; fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
                for k in range(3):
                    np.add.at(N, F[:, k], fn)
            N /= np.maximum(np.linalg.norm(N, axis=1)[:, None], 1e-12)
            i = len(parts)
            arrays[f"P{i}"], arrays[f"F{i}"], arrays[f"N{i}"] = P, F.astype(np.int64), N
            pbr = mat.get("pbrMetallicRoughness", {})
            parts.append(dict(i=i, name=n.get("name", f"node{ni}"), mat=mat.get("name", ""), part=role,
                              has_n=True, pbr={k: v for k, v in pbr.items() if not isinstance(v, dict)},
                              bbox_mm=[np.round(P.min(0), 4).tolist(), np.round(P.max(0), 4).tolist()]))
    if not any(p["part"] == "ring_band" for p in parts):
        sys.exit("No ring_band part found. Name the band node or material ring_band.")

    hc = np.array([float(v) for v in args.hole_centre.split(",")])
    allP = np.concatenate([arrays[f"P{p['i']}"] for p in parts])
    bandP = np.concatenate([arrays[f"P{p['i']}"] for p in parts if p["part"] in ("ring_band", "ring_liner")])
    rad = np.hypot(bandP[:, 1] - hc[1], bandP[:, 2] - hc[2])
    inner_d = float(2 * rad.min())
    outer_r = float(rad.max())
    band_half = float(np.abs(bandP[:, 0] - hc[0]).max())
    reach = float(np.linalg.norm(allP - hc, axis=1).max())

    glass = [p for p in parts if p["part"] == "ring_glass"]
    screen = None
    if glass:
        G = [(arrays[f"P{p['i']}"], arrays[f"F{p['i']}"]) for p in glass]
        z_all = np.concatenate([g[0][:, 2] for g in G])
        z_mid = float((z_all.min() + z_all.max()) / 2)
        pts = []
        for Pv, F in G:
            v = Pv[F]; nn = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
            nn /= np.maximum(np.linalg.norm(nn, axis=1)[:, None], 1e-12)
            sel = (nn[:, 2] > 0.3) & (v.mean(1)[:, 2] > z_mid)
            pts.append(v[sel].reshape(-1, 3))
        top = np.concatenate(pts)
        if len(top):
            lo, hi = top.min(0), top.max(0)
            screen = dict(bounds_mm=[[round(float(lo[0]), 4), round(float(lo[1]), 4)],
                                     [round(float(hi[0]), 4), round(float(hi[1]), 4)]],
                          top_min_z_mm=round(z_mid, 4),
                          centre_mm=[round(float((lo[0] + hi[0]) / 2), 4), round(float((lo[1] + hi[1]) / 2), 4),
                                     round(float(hi[2]), 4)])
    top_z = float(allP[:, 2].max())
    facts = dict(
        version=1,
        source=os.path.basename(args.glb),
        frame="hole axis X, screen faces +Z, side marker on -Y, millimetres",
        hole_centre_mm=[float(v) for v in hc],
        inner_diameter_mm=round(inner_d, 4),
        outer_radius_mm=round(outer_r, 4),
        band_half_width_mm=round(band_half, 4),
        reach_mm=round(reach, 4),
        side_marker_mm=[float(hc[0]), round(float(hc[1] - outer_r), 4), float(hc[2])],
        probe_mm=[float(hc[0]), float(hc[1]), round(top_z + 3.0, 4)],
        head_end_deg=args.head_end_deg,
        band_start_deg=args.band_start_deg,
        has_screen=screen is not None,
        # without glass, a placeholder canvas above the band keeps the screen code paths valid
        screen=screen or dict(bounds_mm=[[float(hc[0] - 4), float(hc[1] - 3)], [float(hc[0] + 4), float(hc[1] + 3)]],
                              top_min_z_mm=round(top_z, 4), centre_mm=[float(hc[0]), float(hc[1]), round(top_z, 4)]),
        parts={p["part"]: sum(1 for q in parts if q["part"] == p["part"]) for p in parts},
    )
    if reach > 25:
        print(f"warning: the ring reaches {reach:.1f} mm from the hole centre; the render border assumes 25 mm")

    os.makedirs(args.assets, exist_ok=True)
    np.savez_compressed(os.path.join(args.assets, "ring_local.npz"), **arrays)
    json.dump(parts, open(os.path.join(args.assets, "ring_local.json"), "w"), indent=1)
    json.dump(facts, open(os.path.join(args.assets, "ring_frame.json"), "w"), indent=1)

    s = facts["screen"]
    ts = f"""// Generated by pipeline/scripts/make_ring_local.py from {facts['source']}. Do not edit by hand:
// run the converter again after you change the ring GLB.
type Vec3 = readonly [number, number, number];

/** Ring frame facts in ring-local millimetres (hole axis X, screen +Z, side marker -Y). */
export const RING_FRAME = {{
  bandHalfWidthMm: {facts['band_half_width_mm']},
  bandStartDeg: {facts['band_start_deg']},
  hasScreen: {str(facts['has_screen']).lower()},
  headEndDeg: {facts['head_end_deg']},
  holeCentreMm: [{', '.join(repr(v) for v in facts['hole_centre_mm'])}] as Vec3,
  innerDiameterMm: {facts['inner_diameter_mm']},
  outerRadiusMm: {facts['outer_radius_mm']},
  probeMm: [{', '.join(repr(v) for v in facts['probe_mm'])}] as Vec3,
  reachMm: {facts['reach_mm']},
  screenBoundsMm: [[{s['bounds_mm'][0][0]}, {s['bounds_mm'][0][1]}], [{s['bounds_mm'][1][0]}, {s['bounds_mm'][1][1]}]] as const,
  screenCentreMm: [{', '.join(repr(v) for v in s['centre_mm'])}] as Vec3,
  sideMarkerMm: [{', '.join(repr(v) for v in facts['side_marker_mm'])}] as Vec3,
}} as const;
"""
    open(args.ts_out, "w").write(ts)
    print(json.dumps({k: v for k, v in facts.items() if k != "frame"}, indent=1))
    for p in parts:
        print(f"part {p['i']} {p['part']:<11} {p['name']:<16} verts {len(arrays['P%d' % p['i']])} "
              f"bbox {np.round(arrays['P%d' % p['i']].min(0), 3).tolist()} .. {np.round(arrays['P%d' % p['i']].max(0), 3).tolist()}")


if __name__ == "__main__":
    main()
