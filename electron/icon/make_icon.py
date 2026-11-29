"""Draws the RingHer app icon: dark rounded square, silver ring outline.

Run: python3 make_icon.py   (needs Pillow and numpy)
Output: icon_1024.png next to this file. make_icns.sh turns it into icon.icns.
"""
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SS = 4  # supersample factor
SIZE = 1024 * SS
HERE = os.path.dirname(os.path.abspath(__file__))


def vertical_gradient(top, bottom):
    t = np.linspace(0.0, 1.0, SIZE)[:, None, None]
    column = np.array(top, float) * (1 - t) + np.array(bottom, float) * t
    return Image.fromarray(np.broadcast_to(column, (SIZE, SIZE, 3)).astype(np.uint8), "RGB")


def main():
    # macOS icon grid: 824 px body inside a 1024 px canvas.
    margin = 100 * SS
    radius = 186 * SS
    body = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(body).rounded_rectangle(
        (margin, margin, SIZE - margin, SIZE - margin), radius=radius, fill=255
    )

    icon = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

    # Soft drop shadow under the body.
    shadow = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(shadow).rounded_rectangle(
        (margin, margin + 12 * SS, SIZE - margin, SIZE - margin + 12 * SS), radius=radius, fill=110
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(14 * SS))
    icon.paste(Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 255)), (0, 0), shadow)

    icon.paste(vertical_gradient((38, 38, 41), (13, 13, 14)), (0, 0), body)

    # Thin light edge at the top of the body.
    edge = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(edge).rounded_rectangle(
        (margin, margin, SIZE - margin, SIZE - margin), radius=radius, outline=255, width=3 * SS
    )
    fade = np.linspace(70, 0, SIZE)[:, None].repeat(SIZE, 1)
    edge = Image.fromarray((np.asarray(edge, float) / 255 * fade).astype(np.uint8), "L")
    icon.paste(Image.new("RGBA", (SIZE, SIZE), (255, 255, 255, 255)), (0, 0), edge)

    # Silver ring: a tilted band, drawn as an ellipse outline with a metal gradient.
    cx, cy = SIZE / 2, SIZE / 2 + 6 * SS
    rx, ry = 248 * SS, 262 * SS
    stroke = 58 * SS
    ring = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(ring).ellipse((cx - rx, cy - ry, cx + rx, cy + ry), outline=255, width=stroke)

    ys, xs = np.mgrid[0:SIZE, 0:SIZE]
    angle = np.arctan2(ys - cy, xs - cx)
    # Bright at the upper left, a second soft light at the lower right.
    light = 0.5 + 0.5 * np.cos(angle + 2.2)
    second = np.clip(np.cos(angle - 0.75), 0, 1) ** 6
    value = 96 + 150 * light ** 1.6 + 46 * second
    metal = np.clip(np.stack([value * 0.985, value * 0.995, value * 1.02], -1), 0, 255).astype(np.uint8)
    icon.paste(Image.fromarray(metal, "RGB"), (0, 0), ring)

    # Fine inner highlight line gives the band a polished edge.
    line = Image.new("L", (SIZE, SIZE), 0)
    inset = 9 * SS
    ImageDraw.Draw(line).ellipse(
        (cx - rx + inset, cy - ry + inset, cx + rx - inset, cy + ry - inset), outline=255, width=3 * SS
    )
    line = Image.fromarray((np.asarray(line, float) * (0.15 + 0.6 * light ** 3)).astype(np.uint8), "L")
    icon.paste(Image.new("RGBA", (SIZE, SIZE), (255, 255, 255, 255)), (0, 0), line)

    icon = icon.resize((1024, 1024), Image.LANCZOS)
    out = os.path.join(HERE, "icon_1024.png")
    icon.save(out)
    print(out)


if __name__ == "__main__":
    main()
