"""Builds every Nexus logo asset from one geometry, so web, Windows and iOS match.

Mark: a solid violet tile (#7C3AED) holding a white N drawn as one continuous stroke
with round caps and joins. Run: python build_logo.py  (needs Pillow)
"""
from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).parent
VIOLET = (124, 58, 237, 255)
WHITE = (255, 255, 255, 255)

# geometry on a 64-unit grid
TILE_RADIUS = 16
N_POINTS = [(21, 43), (21, 21), (43, 43), (43, 21)]
STROKE = 6.5


def svg_mark(size=64):
    pts = " ".join(f"{x},{y}" for x, y in N_POINTS)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 64 64" role="img" aria-label="Nexus">'
        f'<rect width="64" height="64" rx="{TILE_RADIUS}" fill="#7C3AED"/>'
        f'<polyline points="{pts}" fill="none" stroke="#FFFFFF" stroke-width="{STROKE}" stroke-linecap="round" stroke-linejoin="round"/>'
        "</svg>\n"
    )


def svg_logo():
    pts = " ".join(f"{x},{y}" for x, y in N_POINTS)
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="236" height="64" viewBox="0 0 236 64" role="img" aria-label="Nexus">'
        f'<rect width="64" height="64" rx="{TILE_RADIUS}" fill="#7C3AED"/>'
        f'<polyline points="{pts}" fill="none" stroke="#FFFFFF" stroke-width="{STROKE}" stroke-linecap="round" stroke-linejoin="round"/>'
        '<text x="84" y="44" fill="#F5F7FA" font-family="Inter, Segoe UI, system-ui, sans-serif" font-size="36" font-weight="700" letter-spacing="-0.4">Nexus</text>'
        "</svg>\n"
    )


def stroke_polyline(draw, points, width, fill):
    draw.line(points, fill=fill, width=round(width), joint="curve")
    r = width / 2
    for x, y in (points[0], points[-1]):  # round caps
        draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)


def raster(size, rounded=True, scale_n=1.0):
    big = size * 8  # supersample, then downscale for clean edges
    unit = big / 64
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle((0, 0, big - 1, big - 1), radius=TILE_RADIUS * unit, fill=VIOLET)
    else:
        d.rectangle((0, 0, big, big), fill=VIOLET)  # iOS masks the corners itself
    cx = cy = 32
    pts = [((cx + (x - cx) * scale_n) * unit, (cy + (y - cy) * scale_n) * unit) for x, y in N_POINTS]
    stroke_polyline(d, pts, STROKE * scale_n * unit, WHITE)
    return img.resize((size, size), Image.LANCZOS)


def main():
    (HERE / "nexus-mark.svg").write_text(svg_mark(), encoding="utf-8")
    (HERE / "nexus-logo.svg").write_text(svg_logo(), encoding="utf-8")
    raster(512).save(HERE / "nexus-mark-512.png")
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    raster(256).save(HERE / "nexus.ico", sizes=[(s, s) for s in sizes])
    raster(1024, rounded=False, scale_n=1.25).convert("RGB").save(HERE / "nexus-appicon-1024.png")
    print("built", sorted(p.name for p in HERE.iterdir() if p.suffix in {".svg", ".png", ".ico"}))


if __name__ == "__main__":
    main()
