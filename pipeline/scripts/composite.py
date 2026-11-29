"""Composite the ring passes over the plate.
python3 scripts/composite.py params.json [outdir]
Inputs: renders/<tag>_beauty.exr (premultiplied linear RGBA), <tag>_shadowA/B.exr (receiver with / without ring), <tag>_uv.exr.
Outputs (outdir): composite.png, ring_rgba.png (straight alpha), shadow_multiply.png, ring_alpha.npy, screen_uv.exr + screen_uv_16bit.png."""
import sys, json, os, numpy as np
os.environ["OPENCV_IO_ENABLE_OPENEXR"] = "1"
import cv2
from PIL import Image
from scipy import ndimage as ndi
sys.path.insert(0, os.path.dirname(__file__)); from exr import read_rgba, down, srgb, lin

P = json.load(open(sys.argv[1])); tag = P['tag']; k = P['supersample']
OUT = sys.argv[2] if len(sys.argv) > 2 else 'final'; os.makedirs(OUT, exist_ok=True)
C = P.get('comp', {})
x0, y0, x1, y1 = P['border_px']
plate_s = np.asarray(Image.open('plate.png').convert('RGB')).astype(np.float32) / 255
H, W = plate_s.shape[:2]
plate = lin(plate_s)

def shoulder(x, start, white):
    """Film-like highlight roll-off, scene linear: unchanged below `start`, then an exponential
    approach to `white`. Values far above 1 keep an order, they do not clip to one flat white."""
    return np.where(x > start, start + (white - start) * (1 - np.exp(-(x - start) / (white - start))), x)
def shoulder_max(x, start, white):
    """The same roll-off on the brightest channel, with RGB scaled together: a warm highlight stays warm
    (a roll-off on each channel pushes all three channels toward `white` and turns warm lines grey)."""
    m = x.max(-1, keepdims=True)
    return x * np.where(m > start, shoulder(m, start, white) / np.maximum(m, 1e-6), 1.0)
SCREEN_WHITE = 0.95   # the screen glass and its UI keep the pass 1 roll-off, so the UI white does not change
bf = read_rgba(f"renders/{tag}_beauty.exr")
SH = C.get('shoulder')
if SH:
    # Roll off at the render resolution, before the downsample: a highlight of one subpixel stays a thin
    # line. An average of linear values far above 1 turns the complete photo pixel white.
    a_ = np.maximum(bf[..., 3:4], 1e-4)
    st_ = np.clip(bf[..., :3], 0, None) / a_ * np.array(C.get('tint', [1.0, 1.0, 1.0]), np.float32) * C.get('gain', 1.0)
    rolled = shoulder(st_, SH[0], max(SH[1], SCREEN_WHITE))
    if C.get('shoulder_mode') == 'max' and os.path.exists(f"renders/{tag}_uv.exr"):
        uvf = read_rgba(f"renders/{tag}_uv.exr")
        if uvf.shape[:2] == st_.shape[:2]:
            steel_ = (np.clip(uvf[..., 2:3], 0, 1) < 0.5)   # outside the screen top face
            rolled = np.where(steel_, shoulder_max(st_, SH[0], SH[1]), rolled)
    elif C.get('shoulder_mode') != 'max':
        rolled = shoulder(st_, SH[0], SH[1])
    bf[..., :3] = rolled * a_
b = down(bf, k)
A = np.zeros((H, W), np.float32); RGBp = np.zeros((H, W, 3), np.float32)
A[y0:y1, x0:x1] = np.clip(b[..., 3], 0, 1); RGBp[y0:y1, x0:x1] = np.clip(b[..., :3], 0, None)
# optional plate-space occluder (a neighbour digit nearer the camera): 1 = keep ring, 0 = hide
occ = None
if os.path.exists('occluder.png'):
    occ = np.asarray(Image.open('occluder.png').convert('L')).astype(np.float32) / 255
    A *= occ; RGBp *= occ[..., None]
sig = C.get('edge_blur', 0.45)
if sig > 0:
    # Edge softness softens the ring outline only (as the live preview, src/ring/ring-sharp.ts):
    # soft layer = blurred colour and alpha, then the sharp ring times the blurred alpha over it.
    # Inside the ring the sharp pixels cover the soft ones, so bezel lines and the screen stay sharp.
    Ab = ndi.gaussian_filter(A, sig); RGBb = ndi.gaussian_filter(RGBp, (sig, sig, 0))
    Ba = A * Ab
    RGBp = RGBp * Ab[..., None] + RGBb * (1 - Ba)[..., None]
    A = Ba + Ab * (1 - Ba)
straight = np.where(A[..., None] > 1e-4, RGBp / np.maximum(A[..., None], 1e-4), 0)
if SH:
    disp = srgb(straight)            # tint, gain and the roll-off are in the full resolution data
else:
    straight = straight * np.array(C.get('tint', [1.0, 1.0, 1.0]), np.float32) * C.get('gain', 1.0)
    disp = srgb(straight)
    knee = C.get('knee', 0.9)
    disp = np.where(disp > knee, knee + (1 - knee) * np.tanh((disp - knee) / (1 - knee)), disp)
black = np.array(C.get('black_level', [0.02, 0.02, 0.02]), np.float32)
disp = black + disp * (1 - black)
gx0, gy0, gx1, gy1 = C.get('grain_patch', [40, 40, 200, 140])
patch = plate_s[gy0:gy1, gx0:gx1].mean(2)
gsig = float((patch - ndi.gaussian_filter(patch, 2.0)).std()) * C.get('grain', 1.0)
rng = np.random.default_rng(7)
g = ndi.gaussian_filter(rng.standard_normal((H, W)).astype(np.float32), C.get('grain_blur', 0.6))
disp = np.clip(disp + (g / (g.std() + 1e-6) * gsig)[..., None], 0, 1)

# contact shadow (differential), capped near the ring, on the finger receiver only
sa = down(read_rgba(f"renders/{tag}_shadowA.exr"), k); sb = down(read_rgba(f"renders/{tag}_shadowB.exr"), k)
la = sa[..., :3].mean(2); lb = sb[..., :3].mean(2)
valid = (sb[..., 3] > 0.5) & (lb > 1e-4)
ratio = np.where(valid, np.clip(la / np.maximum(lb, 1e-4), 0, 1), 1.0)
S = np.zeros((H, W), np.float32); S[y0:y1, x0:x1] = 1 - ratio
S = ndi.gaussian_filter(S, C.get('shadow_soft', 1.2))
dist = ndi.distance_transform_edt(A < 0.5)
fall = np.clip(1 - dist / C.get('shadow_reach_px', 14), 0, 1) ** C.get('shadow_fall_pow', 1.5)
S = np.clip(S * fall * C.get('shadow_strength', 0.7), 0, 1)
if occ is not None: S *= occ
shadow_mul = 1 - S

base = srgb(plate * shadow_mul[..., None])
out = disp * A[..., None] + base * (1 - A[..., None])
Image.fromarray((out * 255 + 0.5).astype(np.uint8)).save(f"{OUT}/composite.png")
Image.fromarray(np.dstack([(disp * 255 + 0.5).astype(np.uint8), (A * 255 + 0.5).astype(np.uint8)])).save(f"{OUT}/ring_rgba.png")
Image.fromarray((srgb(shadow_mul) * 255 + 0.5).astype(np.uint8)).save(f"{OUT}/shadow_multiply.png")
np.save(f"{OUT}/ring_alpha.npy", A)

# screen UV pass: full frame, premultiplied by coverage; alpha = coverage of the screen top face
if os.path.exists(f"renders/{tag}_uv.exr"):
    u = down(read_rgba(f"renders/{tag}_uv.exr"), k)
    UV = np.zeros((H, W, 4), np.float32); UV[y0:y1, x0:x1] = u
    cov = np.clip(UV[..., 2], 0, 1)                       # B = 1 inside the screen (premultiplied)
    UV[..., 3] = cov
    if occ is not None: UV *= occ[..., None]
    cv2.imwrite(f"{OUT}/screen_uv.exr", UV[..., [2, 1, 0, 3]].astype(np.float32))
    straight_uv = np.where(cov[..., None] > 1e-3, UV[..., :3] / np.maximum(cov[..., None], 1e-3), 0)
    png = np.dstack([np.clip(straight_uv, 0, 1), cov[..., None]])
    cv2.imwrite(f"{OUT}/screen_uv_16bit.png", (png[..., [2, 1, 0, 3]] * 65535 + 0.5).astype(np.uint16))
    print('screen px', int((cov > 0.5).sum()))
print('grain sigma', round(gsig, 4), 'shadow max', round(float(S.max()), 3), 'ring px', int((A > 0.5).sum()))
