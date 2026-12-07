"""Photo validation and sanitising, in memory only (docs/SECURITY.md, "Фото").

validate_and_sanitize() accepts JPEG, PNG or WebP by signature *and* by a successful Pillow decode, never
by file name or Content-Type. It returns a fresh JPEG: orientation applied, EXIF/GPS/ICC and all other
metadata dropped, longest side at most MAX_SIDE_PX. Only that copy is ever sent to Claude.
"""

from __future__ import annotations

import io
import logging
import warnings
from dataclasses import dataclass

from PIL import Image, ImageOps

MAX_PHOTO_BYTES = 8 * 1024 * 1024
# ~40 MP covers any phone camera; Pillow raises DecompressionBombError above 2x this, and we turn its
# warning between 1x and 2x into an error too (see _open).
MAX_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
# Pillow's TIFF/EXIF reader logs tag values (GPS included) at DEBUG; keep them out of any debug log.
logging.getLogger("PIL").setLevel(logging.INFO)
# Claude's vision guidance: images up to ~1568 px on the long side are used without server-side downscaling.
MAX_SIDE_PX = 1568
JPEG_QUALITY = 85

_FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}


class UnsupportedImage(Exception):
    """Not a JPEG/PNG/WebP image Pillow can decode (-> 415)."""


@dataclass(frozen=True)
class SanitizedPhoto:
    jpeg: bytes
    width: int
    height: int
    source_format: str


def sniff_format(data: bytes) -> str | None:
    """Format by magic bytes: 'JPEG', 'PNG', 'WEBP' or None."""
    if data.startswith(b"\xff\xd8\xff"):
        return "JPEG"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PNG"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "WEBP"
    return None


def _open(data: bytes) -> Image.Image:
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        return Image.open(io.BytesIO(data), formats=list(_FORMATS))


def validate_and_sanitize(data: bytes) -> SanitizedPhoto:
    if len(data) > MAX_PHOTO_BYTES:  # the endpoint already enforces this while reading
        raise UnsupportedImage("too large")
    fmt = sniff_format(data)
    if fmt is None:
        raise UnsupportedImage("unknown signature")
    try:
        with _open(data) as probe:
            if probe.format != fmt:
                raise UnsupportedImage("signature does not match content")
            if probe.width * probe.height > MAX_PIXELS:
                raise UnsupportedImage("too many pixels")
            probe.verify()
        # verify() leaves the image unusable; decode a fresh copy (first frame of animated PNG/WebP).
        with _open(data) as img:
            img.seek(0)
            img.load()
            img = ImageOps.exif_transpose(img)  # keep the photo upright once EXIF is gone
            rgb = _to_rgb(img)
    except UnsupportedImage:
        raise
    except (OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError,
            Image.DecompressionBombWarning) as exc:
        raise UnsupportedImage("cannot decode") from exc

    rgb.thumbnail((MAX_SIDE_PX, MAX_SIDE_PX), Image.Resampling.LANCZOS)
    rgb.info = {}  # drop EXIF, ICC, XMP, comments carried over from the source
    out = io.BytesIO()
    # No exif=, icc_profile= or comment: the new file carries pixels only.
    rgb.save(out, format="JPEG", quality=JPEG_QUALITY, optimize=True)
    return SanitizedPhoto(jpeg=out.getvalue(), width=rgb.width, height=rgb.height, source_format=fmt)


def _to_rgb(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.getchannel("A"))
        return background
    return img.convert("RGB")
