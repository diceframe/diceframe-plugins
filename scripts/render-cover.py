"""Render a bounded JPEG from the declared, still-image format on stdin."""
from __future__ import annotations

import io
import sys

from PIL import Image, ImageOps

MAX_SOURCE_BYTES = 8 * 1024 * 1024
MAX_SOURCE_EDGE = 8192
MAX_SOURCE_PIXELS = 24_000_000
MAX_THUMBNAIL_BYTES = 256 * 1024
THUMBNAIL_SIZE = (640, 360)


def thumbnail(data: bytes, declared_format: str) -> bytes:
    if not data or len(data) > MAX_SOURCE_BYTES:
        return b""
    try:
        with Image.open(io.BytesIO(data), formats=[declared_format]) as source:
            width, height = source.size
            if (not 0 < width <= MAX_SOURCE_EDGE or not 0 < height <= MAX_SOURCE_EDGE
                    or width * height > MAX_SOURCE_PIXELS or getattr(source, "n_frames", 1) != 1):
                return b""
            source.load()
            oriented = ImageOps.exif_transpose(source)
            oriented.thumbnail(THUMBNAIL_SIZE, Image.Resampling.LANCZOS)
            rgba = oriented.convert("RGBA")
            clean = Image.new("RGB", rgba.size, "white")
            clean.paste(rgba, mask=rgba.getchannel("A"))
            buffer = io.BytesIO()
            clean.save(buffer, "JPEG", quality=82, optimize=True)
            payload = buffer.getvalue()
    except (OSError, SyntaxError, ValueError, OverflowError, Image.DecompressionBombError):
        return b""
    return payload if len(payload) <= MAX_THUMBNAIL_BYTES else b""


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("JPEG", "PNG", "WEBP"):
        raise SystemExit(2)
    payload = sys.stdin.buffer.read(MAX_SOURCE_BYTES + 1)
    sys.stdout.buffer.write(thumbnail(payload, sys.argv[1]))
