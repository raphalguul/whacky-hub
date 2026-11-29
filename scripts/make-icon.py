"""Generate the app icon and web favicon from WhackyHub.png.

Builds a multi-resolution Windows icon for the Electron/NSIS app and a
browser favicon for the web hub from the same source artwork. Re-run after
replacing the source image:

    python scripts/make-icon.py
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "build" / "WhackyHub.png"
APP_ICON = ROOT / "build" / "icon.ico"
FAVICON = ROOT / "favicon.ico"
APP_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
FAVICON_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64)]


def main() -> None:
    if not SOURCE.exists():
        raise SystemExit(f"Missing source icon: {SOURCE}")

    image = Image.open(SOURCE)
    if image.mode != "RGBA":
        image = image.convert("RGBA")

    size = max(image.size)
    if size < 256:
        image = image.resize((256, 256), Image.Resampling.LANCZOS)

    APP_ICON.parent.mkdir(parents=True, exist_ok=True)
    image.save(APP_ICON, format="ICO", sizes=APP_SIZES)
    image.save(FAVICON, format="ICO", sizes=FAVICON_SIZES)

    print(f"Wrote {APP_ICON} ({APP_ICON.stat().st_size} bytes, sizes: {APP_SIZES})")
    print(f"Wrote {FAVICON} ({FAVICON.stat().st_size} bytes, sizes: {FAVICON_SIZES})")


if __name__ == "__main__":
    main()
