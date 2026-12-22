"""Generate the Shiguang RSS icon set (no external assets required)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

S = 1024
CREAM = (255, 248, 234, 255)
SUN = (245, 170, 108, 255)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def make_icon():
    # Background gradient: deep forest -> leaf green, diagonal.
    bg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    top = (23, 58, 46)
    bottom = (43, 110, 84)
    px = bg.load()
    for y in range(S):
        for x in range(S):
            t = (x * 0.35 + y * 0.65) / S
            px[x, y] = (*lerp(top, bottom, t), 255)

    # Rounded-square mask (superellipse-like).
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    pad = 46
    md.rounded_rectangle([pad, pad, S - pad, S - pad], radius=232, fill=255)

    icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    icon.paste(bg, (0, 0), mask)

    draw = ImageDraw.Draw(icon)

    # Soft inner glow top-left.
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([90, 20, 700, 630], fill=(255, 255, 255, 18))
    glow = glow.filter(ImageFilter.GaussianBlur(110))
    icon.alpha_composite(Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

    draw = ImageDraw.Draw(icon)

    # Warm sun in the upper-right.
    sun_cx, sun_cy, sun_r = 716, 300, 82
    draw.ellipse(
        [sun_cx - sun_r, sun_cy - sun_r, sun_cx + sun_r, sun_cy + sun_r],
        fill=SUN,
    )
    # tiny sparkle ring around sun
    ring_r = 132
    draw.arc(
        [sun_cx - ring_r, sun_cy - ring_r, sun_cx + ring_r, sun_cy + ring_r],
        start=-150,
        end=-35,
        fill=(255, 248, 234, 105),
        width=10,
    )

    # RSS signal: origin at lower-left, arcs sweeping up-right.
    ox, oy = 292, 760
    dot_r = 58
    draw.ellipse([ox - dot_r, oy - dot_r, ox + dot_r, oy + dot_r], fill=CREAM)

    def arc(radius, width):
        bbox = [ox - radius, oy - radius, ox + radius, oy + radius]
        draw.arc(bbox, start=-90, end=0, fill=CREAM, width=width)
        # rounded caps
        for ang in (-90, 0):
            import math

            rad = math.radians(ang)
            cx = ox + radius * math.cos(rad)
            cy = oy + radius * math.sin(rad)
            r = width / 2
            draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=CREAM)

    arc(176, 72)
    arc(306, 72)

    # Add subtle bottom shading for depth.
    shade = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shade)
    sd.rectangle([0, S * 0.72, S, S], fill=(0, 20, 12, 26))
    shade = shade.filter(ImageFilter.GaussianBlur(40))
    icon.alpha_composite(Image.composite(shade, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

    return icon


icon = make_icon()
icon.save(OUT / "icon-1024.png")
for size in (16, 32, 48, 128):
    resized = icon.resize((size, size), Image.LANCZOS)
    resized.save(OUT / f"icon{size}.png")
print("Icons written to", OUT)
