"""Ring screen UI for the final render.
python3 scripts/screen_ui.py params.json <base.png> <out.png>
The UI is added as light inside the screen top glass only, through the Blender UV pass
(renders/<tag>_uv.exr at the supersample resolution), so the black glass and its reflections stay.
params["screen"] = {file, brightness, white_linear, canvas_mm, label}; the image is a label on the
screen canvas (ring-local mm), placed with the formulas of src/ring/screen-label.ts (label_half_size,
label_uv below = labelHalfSizeMm, labelUvAt), the same as the live glass shader. Image right = ring
+X, image top = ring +Y (away from the side marker). Built-in screens are baked on the canvas
(pipeline/assets/ui/bake_ui.py); library screens come with the job (screen_custom.<ext>).
Order as the live preview: UI light x comp gain (no edge blur: the screen is inside the ring outline), then over the lifted black level.
Writes <out.png> and prints the spill check (lit UI pixels outside the glass, must be 0)."""
import sys, os, json
import numpy as np
os.environ["OPENCV_IO_ENABLE_OPENEXR"] = "1"
import cv2
from PIL import Image
from scipy import ndimage as ndi
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from exr import read_rgba, down, srgb, lin


def label_half_size(L, cmm, aspect):
    """src/ring/screen-label.ts labelHalfSizeMm: "fill" covers the canvas, "fit" fits inside it."""
    cw = cmm["x"][1] - cmm["x"][0]; ch = cmm["y"][1] - cmm["y"][0]
    canvas_aspect = cw / ch
    if not (aspect > 0 and np.isfinite(aspect)):
        aspect = canvas_aspect
    wider = aspect > canvas_aspect
    use_width = (not wider) if L.get("fit", "fill") == "fill" else wider
    w = cw if use_width else ch * aspect
    h = cw / aspect if use_width else ch
    sc = float(L.get("scale", 1.0))
    return w / 2 * sc, h / 2 * sc


def label_uv(x, y, L, cmm, aspect):
    """src/ring/screen-label.ts labelUvAt for arrays of ring-local mm: image column and row from the
    top (0..1), values outside 0..1 are outside the label."""
    hw, hh = label_half_size(L, cmm, aspect)
    cw = cmm["x"][1] - cmm["x"][0]; ch = cmm["y"][1] - cmm["y"][0]
    cx = (cmm["x"][0] + cmm["x"][1]) / 2 + float(L.get("offset_x", 0.0)) * cw
    cy = (cmm["y"][0] + cmm["y"][1]) / 2 + float(L.get("offset_y", 0.0)) * ch
    a = -np.radians(float(L.get("rotation_deg", 0.0)))
    dx = x - cx; dy = y - cy
    u = dx * np.cos(a) - dy * np.sin(a)
    v = dx * np.sin(a) + dy * np.cos(a)
    return (u + hw) / (2 * hw), (hh - v) / (2 * hh)


def ui_light(P, H, W):
    """Linear UI light (H, W, 3) and the screen coverage (H, W), plate pixels. None if no screen."""
    S = P.get("screen")
    if not S or not S.get("file"):
        return None
    tag, k = P["tag"], P["supersample"]
    uvp = read_rgba(f"renders/{tag}_uv.exr")                 # premultiplied (u, v, 1) * coverage
    cov4 = np.clip(uvp[..., 2], 0, 1)
    ok = cov4 > 1e-4
    u = np.where(ok, uvp[..., 0] / np.maximum(cov4, 1e-4), 0)
    v = np.where(ok, uvp[..., 1] / np.maximum(cov4, 1e-4), 0)
    # u, v span the bounds of the top face that the UV pass wrote (screen_uv_convention.json).
    conv = json.load(open("screen_uv_convention.json")) if os.path.exists("screen_uv_convention.json") else {}
    cmm = S["canvas_mm"]
    lo, hi = conv.get("bounds_mm", [[cmm["x"][0], cmm["y"][0], 0], [cmm["x"][1], cmm["y"][1], 0]])
    x = lo[0] + u * (hi[0] - lo[0]); y = lo[1] + v * (hi[1] - lo[1])
    xs = np.nonzero(cov4 > 0.5)[1]
    if xs.size == 0:
        return None
    # The screen image as a label (premultiplied on black: transparent parts stay black glass).
    src = Image.open(S["file"]).convert("RGBA")
    col, row = label_uv(x, y, S.get("label", {}), cmm, src.width / src.height)
    # Pre-filter: the label resampled near its size in render pixels, then a bilinear lookup.
    scr_w4 = max(np.ptp(np.nonzero(cov4 > 0.5)[0]), np.ptp(xs)) + 1
    hw, hh = label_half_size(S.get("label", {}), cmm, src.width / src.height)
    canvas_w = cmm["x"][1] - cmm["x"][0]
    lw = int(np.clip(scr_w4 * 1.25 * (2 * hw) / canvas_w, 16, max(16, src.width)))
    lh = max(8, round(lw * src.height / src.width))
    rgba = np.asarray(src.resize((lw, lh), Image.LANCZOS)).astype(np.float32) / 255
    can = rgba[..., :3] * rgba[..., 3:4]
    samp = cv2.remap(can, (col * lw - 0.5).astype(np.float32), (row * lh - 0.5).astype(np.float32),
                     cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    inside = (col >= 0) & (col <= 1) & (row >= 0) & (row <= 1) & ok
    ui4 = lin(samp) * (cov4 * inside)[..., None]
    gain = float(S.get("white_linear", 0.8)) * max(0.0, float(S.get("brightness", 1.0)))
    ui = down(ui4, k) * gain; cov = down(cov4[..., None], k)[..., 0]
    x0, y0, x1, y1 = P["border_px"]
    UIL = np.zeros((H, W, 3), np.float32); UIL[y0:y1, x0:x1] = ui
    COV = np.zeros((H, W), np.float32); COV[y0:y1, x0:x1] = cov
    if os.path.exists("occluder.png"):
        occ = np.asarray(Image.open("occluder.png").convert("L")).astype(np.float32) / 255
        UIL *= occ[..., None]; COV *= occ
    return UIL, COV


def apply(P, base_png, out_png):
    base_s = np.asarray(Image.open(base_png).convert("RGB")).astype(np.float32) / 255
    H, W = base_s.shape[:2]
    r = ui_light(P, H, W)
    if r is None:
        Image.fromarray((base_s * 255 + 0.5).astype(np.uint8)).save(out_png)
        print("screen ui: off")
        return
    UIL, COV = r
    spill = int(((UIL.max(2) > 0.002) & (COV < 0.02)).sum())   # before the edge blur, as the glass mask
    C = P.get("comp", {})
    UIL = UIL * float(C.get("gain", 1.0))                       # the live 2D gain applies to the UI too
    # No edge blur on the UI: the edge softness softens the ring outline only (composite.py), and the
    # screen lies inside the ring, so the text stays as sharp as the plate pixels allow.
    UIL *= (COV > 0.02)[..., None]                              # no UI light off the glass
    black = np.array(C.get("black_level", [0.02, 0.02, 0.02]), np.float32)
    # Additive OLED light in linear: black adds nothing, the glass reflections and the grain stay.
    out = srgb(lin(base_s) + UIL * (1 - black))
    Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8)).save(out_png)
    ys, xs = np.nonzero(COV > 0.5)
    width = int(max(np.ptp(xs), np.ptp(ys)) + 1) if xs.size else 0
    print(f"screen ui: {os.path.basename(P['screen']['file'])} spill_px {spill} screen_px {width} max_light {float(UIL.max()):.3f}")
    json.dump(dict(file=P["screen"]["file"], spill_px=spill, screen_long_edge_px=width), open(out_png + ".json", "w"), indent=1)


if __name__ == "__main__":
    apply(json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3])
