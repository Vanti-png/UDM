"""
Universal Download Manager — application icon generator.

The mark is an aperture with its top blade removed. On a disc of radius R, the
seams are R/10 wide and centred on lines tangent to a circle of R/3, at the
hexagon's six directions; a blade is the disc beyond one seam and short of the
next. The top blade and its two seams give way to the channel |x| < 23R/60.

Keep in sync with src/components/layout/Logo.tsx, extension/welcome.html and
extension/make-icons.mjs.

There is a second output, and it is the same mark with more air around it.
Android composes a launcher icon from a foreground drawn on a 108dp canvas of
which only the middle 72dp is guaranteed to survive the launcher's mask, so a
foreground that reaches the edge loses its rim to whatever shape the phone
crops to. The Tauri CLI has an `android_fg_scale` for exactly this and it does
nothing in the version this repository uses, measured rather than assumed, so
the inset is drawn in instead.

There is a third, for the Android status bar. Android draws a notification's
small icon from its alpha alone and tints it itself, so anything with colour or
a missing asset comes out as a white blob or the system's stand-in glyph. It is
the mark in pure white, rasterised per density rather than as a vector drawable
because a vector drawable has no masks and the seams are subtractions.

Run:  python scripts/generate_icon.py
Out:  src-tauri/icons/icon-source-flat.png  1024x1024 bare mark, transparent
      src-tauri/icons/icon-source-fg.png    the same, inset for Android
      src-tauri/gen/android/.../drawable-*dpi/ic_stat_mark.png  status bar
"""
from __future__ import annotations

import math
import os

from PIL import Image, ImageDraw

SIZE = 1024
SS = 4  # supersample factor; downsampled with LANCZOS for clean edges
S = SIZE * SS

COLOR = (0xFF, 0x40, 0x00)

# Seam band edges, as fractions of the disc's radius.
SEAM_IN = 1 / 3 - 1 / 20
SEAM_OUT = 1 / 3 + 1 / 20

# The disc's share of the square it is drawn into. The margin is what keeps the
# rim off the edge of a title-bar icon, which otherwise looks wedged in.
MARK_FILL = 0.92

_COS30 = math.sqrt(3) / 2
# Seam normals by angle; y grows downwards.
_N = {
    0: (1.0, 0.0),
    60: (0.5, _COS30),
    120: (-0.5, _COS30),
    180: (-1.0, 0.0),
    300: (0.5, -_COS30),
}

# The same share for the Android adaptive foreground, chosen to sit inside the
# 72dp of a 108dp canvas that a launcher mask cannot crop.
ANDROID_FILL = 0.60

# The status-bar icon is a 24dp square with a 1dp keyline around its live area.
STATUS_FILL = 22 / 24
STATUS_DENSITIES = {"mdpi": 24, "hdpi": 36, "xhdpi": 48, "xxhdpi": 72, "xxxhdpi": 96}


# Two half-planes per blade, (normal, side, offset): side +1 keeps n.p >= offset*R,
# -1 keeps n.p <= offset*R.
BLADES = (
    ((60, 1, SEAM_OUT), (0, -1, SEAM_IN)),
    ((0, 1, SEAM_OUT), (300, -1, SEAM_IN)),
    ((300, 1, SEAM_OUT), (0, 1, SEAM_OUT)),  # its other side is the channel
    ((180, 1, SEAM_OUT), (120, -1, SEAM_IN)),
    ((120, 1, SEAM_OUT), (60, -1, SEAM_IN)),
)


def blade_polygon(cx, cy, radius, blade, arc_steps=256):
    (n1, _, o1), (n2, _, o2) = blade
    u, v = _N[n1], _N[n2]
    o1, o2 = o1 * radius, o2 * radius
    det = u[0] * v[1] - u[1] * v[0]
    px = (o1 * v[1] - u[1] * o2) / det
    py = (u[0] * o2 - o1 * v[0]) / det

    def inside(x, y):
        return x * x + y * y <= radius * radius * (1 + 1e-9) and all(
            side * (_N[n][0] * x + _N[n][1] * y - off * radius) >= -1e-6
            for n, side, off in blade
        )

    def rim_angle(n):
        tx, ty = -_N[n][1], _N[n][0]
        if not inside(px + tx * 1e-3 * radius, py + ty * 1e-3 * radius):
            tx, ty = -tx, -ty
        b = px * tx + py * ty
        k = -b + math.sqrt(b * b - (px * px + py * py - radius * radius))
        return math.atan2(py + k * ty, px + k * tx)

    a1, a2 = rim_angle(n1), rim_angle(n2)
    span = (a2 - a1) % (2 * math.pi)
    mid = a1 + span / 2
    if not inside(0.999 * radius * math.cos(mid), 0.999 * radius * math.sin(mid)):
        span -= 2 * math.pi
    rim = [
        (cx + radius * math.cos(a1 + span * i / arc_steps), cy + radius * math.sin(a1 + span * i / arc_steps))
        for i in range(arc_steps + 1)
    ]
    return [(cx + px, cy + py)] + rim


def aperture_mask(size: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    for blade in BLADES:
        d.polygon(blade_polygon(size / 2, size / 2, size / 2, blade), fill=255)
    return mask


def build_mark(size: int) -> Image.Image:
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    layer.paste(Image.new("RGBA", (size, size), COLOR + (255,)), (0, 0), aperture_mask(size))
    return layer


def build_icon(fill: float = MARK_FILL) -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    mark = build_mark(int(S * fill))
    off = (S - mark.width) // 2
    img.alpha_composite(mark, (off, off))
    return img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def build_status_icon(px: int) -> Image.Image:
    """White mark on transparency at `px` square, for a notification."""
    big = px * 16
    mark = int(big * STATUS_FILL)
    alpha = Image.new("L", (big, big), 0)
    off = (big - mark) // 2
    alpha.paste(aperture_mask(mark), (off, off))
    img = Image.new("RGBA", (big, big), (255, 255, 255, 0))
    img.putalpha(alpha)
    return img.resize((px, px), Image.Resampling.LANCZOS)


def write_preview(src: Image.Image, path: str):
    """A strip at the sizes that actually decide the shape, on both grounds.

    Over one ground only it is easy to believe the mark still reads when what
    the eye is really following is the contrast, so the same row is laid over
    the dark title bar and a light one.
    """
    sizes = (16, 20, 24, 32, 48)
    zoom, pad = 6, 8
    row = 48 * zoom + pad * 2
    width = pad + sum(s * zoom + pad for s in sizes)

    strip = Image.new("RGB", (width, row * 2))
    for index, ground in enumerate(((0x20, 0x20, 0x20), (0xF3, 0xF3, 0xF3))):
        band = Image.new("RGB", (width, row), ground)
        x = pad
        for s in sizes:
            tile = src.resize((s, s), Image.Resampling.LANCZOS)
            big = tile.resize((s * zoom, s * zoom), Image.Resampling.NEAREST)
            under = Image.new("RGBA", big.size, ground + (255,))
            under.alpha_composite(big)
            band.paste(under.convert("RGB"), (x, (row - s * zoom) // 2))
            x += s * zoom + pad
        strip.paste(band, (0, row * index))
    strip.save(path)


def main():
    here = os.path.dirname(__file__)
    out_dir = os.path.join(here, "..", "src-tauri", "icons")
    os.makedirs(out_dir, exist_ok=True)

    icon = build_icon()
    icon.save(os.path.join(out_dir, "icon-source-flat.png"))
    build_icon(ANDROID_FILL).save(os.path.join(out_dir, "icon-source-fg.png"))
    write_preview(icon, os.path.join(here, "icon-preview.png"))

    res = os.path.join(here, "..", "src-tauri", "gen", "android", "app", "src", "main", "res")
    for density, px in STATUS_DENSITIES.items():
        folder = os.path.join(res, f"drawable-{density}")
        os.makedirs(folder, exist_ok=True)
        build_status_icon(px).save(os.path.join(folder, "ic_stat_mark.png"))

    print("wrote icon-source-flat.png, icon-source-fg.png, scripts/icon-preview.png, ic_stat_mark.png")


if __name__ == "__main__":
    main()
