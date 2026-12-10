#!/usr/bin/env python3
"""Shrinks the PNGs in docs/design/screens (palette of 256 colors, optimized). Needs Pillow.

Prefer `pngquant --force --ext .png docs/design/screens/*.png` when pngquant is installed;
this script is the fallback. Safe to run twice.
"""
import pathlib
import sys

from PIL import Image

folder = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "docs/design/screens")
before = after = 0
for path in sorted(folder.glob("*.png")):
    before += path.stat().st_size
    image = Image.open(path).convert("RGB")
    image.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(path, optimize=True)
    after += path.stat().st_size
print(f"{before / 1e6:.2f} MB -> {after / 1e6:.2f} MB")
