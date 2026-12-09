#!/usr/bin/env python3
"""Generate Android launcher mipmap PNGs from the uploaded logo image."""
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent
LOGO_DIR = ROOT / "logo"
# Accept both common spellings so an already-uploaded logo is not ignored.
CANDIDATES = [LOGO_DIR / "ic_launcher.png", LOGO_DIR / "ic-launcher.png"]
SOURCE = next((path for path in CANDIDATES if path.is_file()), None)
RES = ROOT / "app" / "src" / "main" / "res"
SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

if SOURCE is None:
    print("No custom logo found; keeping the built-in DarkSoul AI placeholder icon.")
    raise SystemExit(0)

with Image.open(SOURCE) as original:
    image = ImageOps.fit(
        original.convert("RGBA"),
        (512, 512),
        method=Image.Resampling.LANCZOS,
        centering=(0.5, 0.5),
    )
    for folder, size in SIZES.items():
        output_dir = RES / folder
        output_dir.mkdir(parents=True, exist_ok=True)
        output = image.resize((size, size), Image.Resampling.LANCZOS)
        output.save(output_dir / "ic_launcher.png", format="PNG", optimize=True)
        print(f"Created {folder}/ic_launcher.png ({size}x{size})")
print(f"Launcher icons generated from {SOURCE.name}")
