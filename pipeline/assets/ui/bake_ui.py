"""Draws the built-in sample screen of RingHer (live preview and Blender final render).
python3 pipeline/assets/ui/bake_ui.py
The screen is drawn by code from plain shapes (no font, no outside image): a clock with
seven-segment digits "10:42", a progress arc and a dot in the top left corner, on true black.
The dot and the uneven time make a mirror or a turn easy to see in a render.
The canvas covers the screen top glass of the ring model in ring-local mm (screen bounds from
pipeline/assets/ring_frame.json, made by make_ring_local.py). The live glass shader and
pipeline/scripts/screen_ui.py both do the same plain 0..1 lookup into this canvas:
  image column = (x - x0) / (x1 - x0), image row from the top = (y1 - y) / (y1 - y0)   (ring-local mm)
So image right = ring +X and image top = ring +Y (the side away from the side marker).
Writes the PNG and manifest.json here and copies them to public/ring/ui/."""
import json
import math
import os
import shutil

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
PUBLIC = os.path.join(REPO, "public", "ring", "ui")
FRAME = json.load(open(os.path.join(REPO, "pipeline", "assets", "ring_frame.json")))
(x0, y0), (x1, y1) = FRAME["screen"]["bounds_mm"]
CANVAS_MM = {"x": [x0, x1], "y": [y0, y1]}
PX_PER_MM = 50
WHITE_LINEAR = 0.8                                        # linear emission of UI white at brightness 1
SCREENS = [dict(id="sample-clock", label="Sample clock", file="sample-clock.png",
                source="drawn by pipeline/assets/ui/bake_ui.py (plain shapes, no outside asset)")]

# seven segments: a top, b top right, c bottom right, d bottom, e bottom left, f top left, g middle
DIGITS = {"0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc",
          "5": "afgcd", "6": "afgedc", "7": "abc", "8": "abcdefg", "9": "abcdfg"}


def digit(d, ox, oy, w, h, t, col):
    segs = {
        "a": (ox + t, oy, ox + w - t, oy + t),
        "b": (ox + w - t, oy + t, ox + w, oy + h / 2),
        "c": (ox + w - t, oy + h / 2, ox + w, oy + h - t),
        "d": (ox + t, oy + h - t, ox + w - t, oy + h),
        "e": (ox, oy + h / 2, ox + t, oy + h - t),
        "f": (ox, oy + t, ox + t, oy + h / 2),
        "g": (ox + t, oy + h / 2 - t / 2, ox + w - t, oy + h / 2 + t / 2),
    }
    for s in DIGITS[d]:
        d_.rounded_rectangle(segs[s], radius=t / 2.5, fill=col)


cw = round((x1 - x0) * PX_PER_MM); ch = round((y1 - y0) * PX_PER_MM)
img = Image.new("RGB", (cw, ch), (0, 0, 0))
d_ = ImageDraw.Draw(img)
white, accent, dim = (245, 245, 240), (90, 200, 255), (70, 70, 72)
# time, two rows: "10" over "42" (the screen is taller than wide)
dw, dh, th = cw * 0.24, ch * 0.22, max(4, round(cw * 0.045))
gap = cw * 0.06
left = (cw - (2 * dw + gap)) / 2
for row, text in enumerate(("10", "42")):
    oy = ch * 0.17 + row * (dh + ch * 0.06)
    for k, ch_ in enumerate(text):
        digit(ch_, left + k * (dw + gap), oy, dw, dh, th, white)
# progress arc under the time (270 degrees, open at the bottom right)
r = cw * 0.16; cx, cy = cw * 0.5, ch * 0.83
d_.arc((cx - r, cy - r, cx + r, cy + r), 0, 360, fill=dim, width=max(3, round(th * 0.6)))
d_.arc((cx - r, cy - r, cx + r, cy + r), 135, 135 + 200, fill=accent, width=max(3, round(th * 0.6)))
# corner dot top left: shows mirror and turn
d_.ellipse((cw * 0.08, ch * 0.05, cw * 0.08 + th * 1.6, ch * 0.05 + th * 1.6), fill=accent)

os.makedirs(PUBLIC, exist_ok=True)
manifest = dict(
    version=1, canvas_mm=CANVAS_MM, white_linear=WHITE_LINEAR,
    lookup="column = (x - x0)/(x1 - x0), row from top = (y1 - y)/(y1 - y0), ring-local mm; image right = +X, image top = +Y (away from the side marker)",
    screens=[],
)
for sc in SCREENS:
    out = os.path.join(HERE, sc["file"])
    img.save(out, optimize=True)
    manifest["screens"].append(dict(id=sc["id"], label=sc["label"], file=sc["file"], source=sc["source"], size=[cw, ch]))
    shutil.copyfile(out, os.path.join(PUBLIC, sc["file"]))
    print(sc["id"], cw, ch)
json.dump(manifest, open(os.path.join(HERE, "manifest.json"), "w"), indent=1)
shutil.copyfile(os.path.join(HERE, "manifest.json"), os.path.join(PUBLIC, "manifest.json"))
print("canvas_mm", CANVAS_MM)
