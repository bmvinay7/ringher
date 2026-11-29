"""Paste the AI crop back, align (ECC on background), colour-match, shape-lock to the CAD alpha, IoU, QC.
Used by the optional AI metal pass: all paths local to this photo's out folder, kernels scaled to the ring size,
shadow band limited to the finger capsule (measured centreline and width) instead of an HSV skin mask.
python3 scripts/lock.py ai/raw_crop.png tag"""
import sys, json, os
import numpy as np, cv2
from PIL import Image

ai_path, tag = sys.argv[1], sys.argv[2]
CB = json.load(open('ai/crop_box.json')); F = CB['final_dir']
x0, y0, x1, y1 = CB['box']; S = x1 - x0
ext = CB['ring_extent_px']; sc = ext / 104.0                 # kernel scale (tuned on a 104 px ring)
def odd(v): v = int(round(v)); return v + 1 - v % 2
comp = np.array(Image.open(f'{F}/composite.png').convert('RGB')).astype(np.float32)
alpha = np.array(Image.open(f'{F}/ring_rgba.png'))[..., 3].astype(np.float32) / 255
plate = np.array(Image.open('plate.png').convert('RGB')).astype(np.float32)
ai = np.array(Image.open(ai_path).convert('RGB').resize((S, S), Image.LANCZOS)).astype(np.float32)
orig = comp[y0:y1, x0:x1]; a_crop = alpha[y0:y1, x0:x1]; pl = plate[y0:y1, x0:x1]

ring_d = cv2.dilate((a_crop > 0.02).astype(np.uint8), np.ones((odd(25 * sc),) * 2, np.uint8))
bgmask = (1 - ring_d).astype(np.uint8)
g_o = cv2.cvtColor(orig, cv2.COLOR_RGB2GRAY) / 255; g_a = cv2.cvtColor(ai, cv2.COLOR_RGB2GRAY) / 255
warp = np.eye(2, 3, dtype=np.float32)
try:
    _, warp = cv2.findTransformECC(g_o.astype(np.float32), g_a.astype(np.float32), warp, cv2.MOTION_AFFINE,
                                   (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 300, 1e-6), bgmask, 5)
except cv2.error as e:
    print('ECC failed', e)
ai = cv2.warpAffine(ai, warp, (S, S), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REFLECT)
print('warp', np.round(warp, 4).tolist())

far = cv2.dilate((a_crop > 0.02).astype(np.uint8), np.ones((odd(70 * sc),) * 2, np.uint8)).astype(bool)
near = cv2.dilate((a_crop > 0.02).astype(np.uint8), np.ones((odd(22 * sc),) * 2, np.uint8)).astype(bool)
sel = far & ~near
for c in range(3):
    A_ = np.stack([ai[..., c][sel], np.ones(sel.sum())], 1)
    g, o = np.linalg.lstsq(A_, orig[..., c][sel], rcond=None)[0]
    ai[..., c] = ai[..., c] * g + o
ai = np.clip(ai, 0, 255)
bg_err = float(np.abs(ai - orig)[sel].mean()); print('bg mean abs diff after match', round(bg_err, 2))

# IoU: ring in the AI crop = difference from the clean plate (shadow-like darkening excluded)
d = np.abs(ai - pl).max(2)
ratio = (ai.sum(2) + 1) / (pl.sum(2) + 1)
hue_same = np.abs(ai / (ai.sum(2, keepdims=True) + 1) - pl / (pl.sum(2, keepdims=True) + 1)).max(2) < 0.035
seg = (d > 28) & ~(hue_same & (ratio < 1.0) & (ratio > 0.35))
seg = cv2.morphologyEx(seg.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
n, lab, st, _ = cv2.connectedComponentsWithStats(seg)
cad = a_crop > 0.5; keep = np.zeros_like(seg)
cadd = cv2.dilate(cad.astype(np.uint8), np.ones((odd(7 * sc),) * 2)).astype(bool)
for i in range(1, n):
    m = lab == i
    if (m & cadd).sum() > 10: keep |= m.astype(np.uint8)
keep = cv2.morphologyEx(keep, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
ff = keep.copy(); h, w = ff.shape; m2 = np.zeros((h + 2, w + 2), np.uint8); cv2.floodFill(ff, m2, (0, 0), 1); keep = keep | (1 - ff)
seg = keep.astype(bool)
d0 = np.abs(orig - pl).max(2) > 28
iou = (seg & cad).sum() / max((seg | cad).sum(), 1); iou0 = (d0 & cad).sum() / max((d0 | cad).sum(), 1)
area_ratio = seg.sum() / cad.sum()
print(f'IoU {iou:.3f}  (orig composite self-check {iou0:.3f})  area AI/CAD {area_ratio:.2f}')
Image.fromarray((np.stack([seg, cad, np.zeros_like(cad)], 2) * 255).astype(np.uint8)).save(f'ai/{tag}_iou_overlay.png')

# shape lock: AI pixels only inside the CAD alpha (dilate 2 px, feather 1.5 px)
ring_m = cv2.dilate((a_crop > 0.02).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))).astype(np.float32)
ring_m = np.maximum(cv2.GaussianBlur(ring_m, (0, 0), 1.5), a_crop)
# contact shadow band: darken only, low pass, inside the finger capsule, within ~12 px of the ring
band = cv2.dilate((a_crop > 0.02).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (odd(25 * sc),) * 2)).astype(np.float32)
band = cv2.GaussianBlur(band, (0, 0), 3 * sc)
M = json.load(open('finger_measure.json')); dd = np.array(M['dir']); mm = np.array(M['mean']); nn = np.array([-dd[1], dd[0]])
yy, xx = np.mgrid[y0:y1, x0:x1]; rel = np.stack([xx - mm[0], yy - mm[1]], -1)
half = float(np.mean(M['widths'])) / 2
cap = np.abs(rel @ nn) < half + 2
if os.path.exists('finger_capsule_extra.png'):
    cap |= np.array(Image.open('finger_capsule_extra.png').convert('L'))[y0:y1, x0:x1] > 127
cap = cv2.GaussianBlur(cap.astype(np.float32), (0, 0), 1.5)
lum_o = cv2.GaussianBlur(orig.mean(2), (0, 0), 2.0); lum_a = cv2.GaussianBlur(ai.mean(2), (0, 0), 2.0)
dark = np.clip(lum_a / np.maximum(lum_o, 1), 0.5, 1.0)
dark = 1 - (1 - dark) * band * cap * (1 - ring_m)
lock = orig * dark[..., None]
# restore the rendered black glass where the AI marked the screen (keeps the panel blank)
uvp = f'{F}/screen_uv_16bit.png'
if os.path.exists(uvp) and CB.get('restore_glass', False):
    cov = cv2.imread(uvp, cv2.IMREAD_UNCHANGED)[..., 3].astype(np.float32)[y0:y1, x0:x1] / 65535
    cov = cv2.erode(cov, np.ones((3, 3)))
    ai = ai * (1 - cov[..., None]) + orig * cov[..., None]
if os.path.exists(uvp) and CB.get('neutral_glass', False):
    # neutral black glass: inside the screen, keep the AI reflections as luminance only (no colour cast from the match)
    cov = cv2.imread(uvp, cv2.IMREAD_UNCHANGED)[..., 3].astype(np.float32)[y0:y1, x0:x1] / 65535
    cov = cv2.GaussianBlur(cv2.erode(cov, np.ones((3, 3))), (0, 0), 0.7)[..., None]
    lum = ai.mean(2, keepdims=True) * CB.get('glass_gain', 0.85)
    ai = ai * (1 - cov) + lum * cov
lock = ai * ring_m[..., None] + lock * (1 - ring_m[..., None])
locked = comp.copy(); locked[y0:y1, x0:x1] = lock
inside_skin = float((cad & ~seg).sum() / cad.sum()); print(f'CAD pixels not covered by AI ring: {inside_skin:.3f}')
raw = comp.copy(); fe = np.ones((S, S), np.float32); fe = cv2.GaussianBlur(cv2.erode(fe, np.ones((25, 25)), borderType=cv2.BORDER_CONSTANT, borderValue=0), (0, 0), 6)
raw[y0:y1, x0:x1] = ai * fe[..., None] + orig * (1 - fe[..., None])
Image.fromarray(np.clip(locked, 0, 255).astype(np.uint8)).save(f'ai/{tag}_locked.png')
Image.fromarray(np.clip(raw, 0, 255).astype(np.uint8)).save(f'ai/{tag}_raw_full.png')
# locked ring layer (straight alpha) and shadow layer for the handoff
Image.fromarray(np.dstack([np.clip(locked, 0, 255).astype(np.uint8), (np.clip(np.pad(ring_m, ((y0, comp.shape[0] - y1), (x0, comp.shape[1] - x1))), 0, 1) * 255).astype(np.uint8)])).save(f'ai/{tag}_ring_rgba_locked.png')
sh = np.ones(comp.shape[:2], np.float32); sh[y0:y1, x0:x1] = dark
np.save(f'ai/{tag}_ai_shadow_mul.npy', sh)
ys, xs = np.where(alpha > 0.02); cx, cy = int(xs.mean()), int(ys.mean()); r = int(max(np.ptp(xs), np.ptp(ys)) * 0.85)
bb = (cx - r, cy - r, cx + r, cy + r)
tiles = [Image.fromarray(np.clip(im, 0, 255).astype(np.uint8)).crop(bb).resize((6 * r, 6 * r), Image.LANCZOS) for im in (comp, raw, locked)]
sheet = Image.new('RGB', (18 * r + 20, 6 * r), 'white')
for i, t in enumerate(tiles): sheet.paste(t, (i * (6 * r + 10), 0))
sheet.save(f'ai/{tag}_before_raw_locked_3x.png')
json.dump(dict(iou=float(iou), iou_orig_selfcheck=float(iou0), area_ratio=float(area_ratio), cad_uncovered=inside_skin, bg_err=bg_err,
               warp=np.asarray(warp).tolist()), open(f'ai/{tag}_metrics.json', 'w'), indent=1)
