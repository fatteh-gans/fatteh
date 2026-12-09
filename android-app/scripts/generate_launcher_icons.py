#!/usr/bin/env python3
"""Generate Android launcher mipmap PNGs from the uploaded logo image."""
from pathlib import Path
from PIL import Image, ImageOps

# This script lives in android-app/scripts/, while logo/ and app/ are
# siblings of scripts/ inside android-app/.
ANDROID_APP = Path(__file__).resolve().parent.parent
LOGO_DIR = ANDROID_APP / "logo"
CANDIDATES = [LOGO_DIR / "ic-launcher.png", LOGO_DIR / "ic_launcher.png"]
SOURCE = next((path for path in CANDIDATES if path.is_file()), None)
RES = ANDROID_APP / "app" / "src" / "main" / "res"
SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

if SOURCE is None:
    raise SystemExit(
        f"No launcher logo found. Checked: {', '.join(str(p) for p in CANDIDATES)}"
    )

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
print(f"Launcher icons generated from {SOURCE}")
