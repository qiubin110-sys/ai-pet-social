"""Generate Android launcher icons and splash screens from the PWA icon."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
ICON = ROOT / "src" / "web" / "icons" / "icon-512.png"
RES = Path(__file__).resolve().parents[1] / "android" / "app" / "src" / "main" / "res"

BG = "#F7EFE8"

DENSITIES = {
    "mdpi": 1.0,
    "hdpi": 1.5,
    "xhdpi": 2.0,
    "xxhdpi": 3.0,
    "xxxhdpi": 4.0,
}

SPLASH_PORT = {"mdpi": (320, 480), "hdpi": (480, 800), "xhdpi": (720, 1280), "xxhdpi": (960, 1600), "xxxhdpi": (1280, 1920)}
SPLASH_LAND = {"mdpi": (480, 320), "hdpi": (800, 480), "xhdpi": (1280, 720), "xxhdpi": (1600, 960), "xxxhdpi": (1920, 1280)}


def rounded(im: Image.Image, radius_ratio: float = 0.22) -> Image.Image:
    size = im.size[0]
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=int(size * radius_ratio), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im.convert("RGBA"), (0, 0), mask)
    return out


def circle(im: Image.Image) -> Image.Image:
    size = im.size[0]
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im.convert("RGBA"), (0, 0), mask)
    return out


def main() -> None:
    src = Image.open(ICON).convert("RGB")
    for name, scale in DENSITIES.items():
        d = RES / f"mipmap-{name}"
        d.mkdir(parents=True, exist_ok=True)
        # Legacy square / round launcher icons (48dp).
        px = round(48 * scale)
        icon = src.resize((px, px), Image.LANCZOS)
        rounded(icon).save(d / "ic_launcher.png")
        circle(icon).save(d / "ic_launcher_round.png")
        # Adaptive icon foreground: 108dp canvas, safe-zone content centered.
        fg_px = round(108 * scale)
        fg = Image.new("RGBA", (fg_px, fg_px), (0, 0, 0, 0))
        content_px = round(68 * scale)
        content = rounded(src.resize((content_px, content_px), Image.LANCZOS), 0.25)
        fg.paste(content, ((fg_px - content_px) // 2, (fg_px - content_px) // 2), content)
        fg.save(d / "ic_launcher_foreground.png")

    # Splash screens.
    for name, scale in DENSITIES.items():
        for kind, sizes in (("port", SPLASH_PORT), ("land", SPLASH_LAND)):
            w, h = sizes[name]
            canvas = Image.new("RGB", (w, h), BG)
            icon_px = round(min(w, h) * 0.36)
            icon = rounded(src.resize((icon_px, icon_px), Image.LANCZOS), 0.22)
            canvas.paste(icon, ((w - icon_px) // 2, (h - icon_px) // 2), icon)
            (RES / f"drawable-{kind}-{name}").mkdir(parents=True, exist_ok=True)
            canvas.save(RES / f"drawable-{kind}-{name}" / "splash.png")

    # Default drawable/splash.png.
    canvas = Image.new("RGB", (480, 320), BG)
    icon_px = 120
    icon = rounded(src.resize((icon_px, icon_px), Image.LANCZOS), 0.22)
    canvas.paste(icon, ((480 - icon_px) // 2, (320 - icon_px) // 2), icon)
    (RES / "drawable").mkdir(parents=True, exist_ok=True)
    canvas.save(RES / "drawable" / "splash.png")

    # Adaptive icon background color.
    (RES / "values" / "ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#F7EFE8</color>\n</resources>\n',
        encoding="utf-8",
    )
    print("Android icons and splash screens generated.")


if __name__ == "__main__":
    main()
