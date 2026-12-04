"""Builds every Nexus logo asset from one geometry, so web, Windows and iOS match.

Mark: a folded-ribbon N. Three glossy bands (left stem, diagonal, right stem) in
blue to violet; the diagonal passes over the left stem and under the right one,
so the N reads as one folded ribbon. Wordmark: bold "Nexus" with a blue full stop.
Run: python build_logo.py  (needs Pillow)
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).parent

# geometry on a 64-unit grid: (x0, y0, x1, y1) stems with radius 6, diagonal from A to B
LEFT = (11, 13, 24, 51)
RIGHT = (40, 13, 53, 51)
DIAG = ((17.5, 19.5), (46.5, 44.5))
BAND = 13
# top -> bottom colours of each band
LEFT_COLORS = ("#8FA6FF", "#4F5FF0")
DIAG_COLORS = ("#5A6BFF", "#9B6DFF")
RIGHT_COLORS = ("#D2C2FF", "#7C3AED")
DOT = "#6E7DFF"


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


# ---------------- SVG ----------------

def svg_defs(prefix):
    (ax, ay), (bx, by) = DIAG
    return (
        f'<defs>'
        f'<linearGradient id="{prefix}l" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{LEFT_COLORS[0]}"/><stop offset="1" stop-color="{LEFT_COLORS[1]}"/></linearGradient>'
        f'<linearGradient id="{prefix}d" gradientUnits="userSpaceOnUse" x1="{ax}" y1="{ay}" x2="{bx}" y2="{by}"><stop offset="0" stop-color="{DIAG_COLORS[0]}"/><stop offset="1" stop-color="{DIAG_COLORS[1]}"/></linearGradient>'
        f'<linearGradient id="{prefix}r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{RIGHT_COLORS[0]}"/><stop offset="1" stop-color="{RIGHT_COLORS[1]}"/></linearGradient>'
        f'<filter id="{prefix}s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1.5" stdDeviation="1.6" flood-color="#05060A" flood-opacity="0.55"/></filter>'
        f'</defs>'
    )


def svg_bands(prefix):
    (ax, ay), (bx, by) = DIAG
    lx0, ly0, lx1, ly1 = LEFT
    rx0, ry0, rx1, ry1 = RIGHT
    return (
        f'<rect class="nx-l" x="{lx0}" y="{ly0}" width="{lx1 - lx0}" height="{ly1 - ly0}" rx="6.5" fill="url(#{prefix}l)"/>'
        f'<rect x="{lx0 + 2.5}" y="{ly0 + 3}" width="2.2" height="{ly1 - ly0 - 14}" rx="1.1" fill="#FFFFFF" fill-opacity="0.28"/>'
        f'<line class="nx-d" x1="{ax}" y1="{ay}" x2="{bx}" y2="{by}" stroke="url(#{prefix}d)" stroke-width="{BAND}" stroke-linecap="round" filter="url(#{prefix}s)"/>'
        f'<rect class="nx-r" x="{rx0}" y="{ry0}" width="{rx1 - rx0}" height="{ry1 - ry0}" rx="6.5" fill="url(#{prefix}r)" filter="url(#{prefix}s)"/>'
        f'<rect x="{rx0 + 2.5}" y="{ry0 + 3}" width="2.2" height="{ry1 - ry0 - 14}" rx="1.1" fill="#FFFFFF" fill-opacity="0.32"/>'
    )


def svg_mark(prefix="nx"):
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" role="img" aria-label="Nexus">'
        + svg_defs(prefix) + svg_bands(prefix) + "</svg>\n"
    )


def svg_logo(prefix="nxw"):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="64" viewBox="0 0 250 64" role="img" aria-label="Nexus">'
        + svg_defs(prefix) + svg_bands(prefix)
        + '<text x="76" y="45" fill="#F5F7FA" font-family="Inter, Segoe UI, system-ui, sans-serif" font-size="38" font-weight="800" letter-spacing="-1">Nexus</text>'
        + f'<circle cx="207" cy="41" r="4.6" fill="{DOT}"/>'
        + "</svg>\n"
    )


# ---------------- raster ----------------

def gradient(size, top, bottom, direction=(0, 1)):
    """Linear gradient image of `size`, along (dx, dy) in unit space."""
    w, h = size
    t, b = hex_rgb(top), hex_rgb(bottom)
    img = Image.new("RGBA", size)
    px = img.load()
    dx, dy = direction
    norm = (dx * dx + dy * dy) ** 0.5
    dx, dy = dx / norm, dy / norm
    for y in range(h):
        for x in range(w):
            f = max(0.0, min(1.0, (x / max(w - 1, 1)) * dx + (y / max(h - 1, 1)) * dy))
            px[x, y] = tuple(round(t[i] + (b[i] - t[i]) * f) for i in range(3)) + (255,)
    return img


def band_mask(big, shape):
    u = big / 64
    m = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(m)
    if shape == "diag":
        (ax, ay), (bx, by) = DIAG
        d.line((ax * u, ay * u, bx * u, by * u), fill=255, width=round(BAND * u))
        r = BAND * u / 2
        for x, y in DIAG:
            d.ellipse((x * u - r, y * u - r, x * u + r, y * u + r), fill=255)
    else:
        x0, y0, x1, y1 = LEFT if shape == "left" else RIGHT
        d.rounded_rectangle((x0 * u, y0 * u, x1 * u, y1 * u), radius=6.5 * u, fill=255)
    return m


def shine(big, rect, alpha):
    u = big / 64
    x0, y0, x1, y1 = rect
    m = Image.new("L", (big, big), 0)
    ImageDraw.Draw(m).rounded_rectangle(((x0 + 2.5) * u, (y0 + 3) * u, (x0 + 4.7) * u, (y1 - 11) * u), radius=1.1 * u, fill=round(255 * alpha))
    return m


def raster_mark(size, background=None, scale=1.0):
    big = size * 4
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0) if background is None else background)
    work = Image.new("RGBA", (big, big), (0, 0, 0, 0))

    def layer(shape, colors, direction=(0, 1), shadow=False):
        mask = band_mask(big, shape)
        if shadow:
            sh = Image.new("RGBA", (big, big), (5, 6, 10, 0))
            sh.putalpha(mask.point(lambda v: v * 0.55).filter(ImageFilter.GaussianBlur(big / 64 * 1.6)))
            work.alpha_composite(sh, (0, round(big / 64 * 1.5)))
        work.paste(gradient((big, big), *colors, direction), (0, 0), mask)

    def highlight(rect, a):
        white = Image.new("RGBA", (big, big), (255, 255, 255, 255))
        white.putalpha(shine(big, rect, a))
        work.alpha_composite(white)

    layer("left", LEFT_COLORS)
    highlight(LEFT, 0.28)
    layer("diag", DIAG_COLORS, (1, 1), shadow=True)
    layer("right", RIGHT_COLORS, shadow=True)
    highlight(RIGHT, 0.32)

    if scale != 1.0:
        s = round(big * scale)
        work = work.resize((s, s), Image.LANCZOS)
        off = (big - s) // 2
        canvas = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        canvas.alpha_composite(work, (off, off))
        work = canvas
    img.alpha_composite(work)
    return img.resize((size, size), Image.LANCZOS)


def app_icon(size=1024):
    # full-bleed night background with a soft navy glow behind the ribbon; iOS masks the corners
    bg = Image.new("RGBA", (size, size), (5, 6, 10, 255))
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((size * 0.2, size * 0.2, size * 0.8, size * 0.8), fill=(70, 80, 220, 90))
    bg.alpha_composite(glow.filter(ImageFilter.GaussianBlur(size * 0.12)))
    bg.alpha_composite(raster_mark(size, scale=1.18))
    return bg.convert("RGB")


def main():
    (HERE / "nexus-mark.svg").write_text(svg_mark(), encoding="utf-8")
    (HERE / "nexus-logo.svg").write_text(svg_logo(), encoding="utf-8")
    raster_mark(512).save(HERE / "nexus-mark-512.png")
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    raster_mark(256).save(HERE / "nexus.ico", sizes=[(s, s) for s in sizes])
    app_icon().save(HERE / "nexus-appicon-1024.png")
    print("built", sorted(p.name for p in HERE.iterdir() if p.suffix in {".svg", ".png", ".ico"}))


if __name__ == "__main__":
    main()
