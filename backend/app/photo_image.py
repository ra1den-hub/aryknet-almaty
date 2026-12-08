"""Photo validation and sanitising, in memory only (docs/SECURITY.md, "Фото").

validate_and_sanitize() accepts JPEG (MPO included: frame 0), PNG or WebP by signature *and* by a successful
Pillow decode, never by file name or Content-Type. It returns a fresh JPEG: orientation applied, EXIF/GPS/ICC
and all other metadata dropped, longest side at most MAX_SIDE_PX, faces and licence plates blurred
(privacy.blur_sensitive). Only that copy is ever sent to Claude.

Memory (SEC-01): the image is shrunk before anything works on the full resolution. JPEG is decoded at 1/2..1/8
scale (draft), PNG/WebP cannot be, so they get a lower pixel cap; RGB conversion and the EXIF rotation run on
the small copy; at most DECODE_SLOTS decodes run at once.
"""

from __future__ import annotations

import io
import logging
import threading
import warnings
from dataclasses import dataclass

from PIL import Image

from . import privacy

MAX_PHOTO_BYTES = 8 * 1024 * 1024
# ~40 MP covers any phone camera; Pillow raises DecompressionBombError above 2x this, and we turn its
# warning between 1x and 2x into an error too (see _open). JPEG is decoded at reduced scale (draft), so a
# 40 MP JPEG costs ~10 MP of memory.
MAX_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
# PNG and WebP are always decoded at full size, so they get lower caps, sized by measured peak RSS of one
# decode with EXIF rotation (SEC-01; Pillow 13): PNG ~9 bytes/pixel (24 MP -> ~245 MB), WebP ~16 bytes/pixel
# because libwebp's animation decoder keeps two canvases besides Pillow's copy (16 MP -> ~270-300 MB).
# Pillow stores at most 4 bytes per pixel in any mode, so these hold for 16-bit and palette PNGs too.
# Phone photos in these formats (messenger exports, screenshots) stay far below them.
MAX_PIXELS_FULL_DECODE = {"PNG": 24_000_000, "WEBP": 16_000_000}
# Concurrent decodes (each runs in a worker thread): the process-wide decode peak stays ~2 x 300 MB.
DECODE_SLOTS = 2
_decode_slots = threading.BoundedSemaphore(DECODE_SLOTS)
# Pillow's TIFF/EXIF reader logs tag values (GPS included) at DEBUG; keep them out of any debug log.
logging.getLogger("PIL").setLevel(logging.INFO)
# Claude's vision guidance: images up to ~1568 px on the long side are used without server-side downscaling.
MAX_SIDE_PX = 1568
JPEG_QUALITY = 85

_FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
# Pillow reports a JPEG with a Multi-Picture extension (some phones: depth or a preview frame) as MPO.
_SAME_FORMAT = {"MPO": "JPEG"}
# EXIF Orientation -> the transpose that makes the image upright (as in ImageOps.exif_transpose).
_ORIENTATION = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}
# Modes that resize() handles badly (palette and bilevel fall back to NEAREST) or not at all: converted first.
_CONVERT_BEFORE_RESIZE = {"1", "P", "PA", "I;16", "I;16L", "I;16B", "I;16N"}


class UnsupportedImage(Exception):
    """Not a JPEG/PNG/WebP image Pillow can decode (-> 415)."""


@dataclass(frozen=True)
class SanitizedPhoto:
    jpeg: bytes
    width: int
    height: int
    source_format: str
    faces_blurred: int = 0
    plates_blurred: int = 0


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
            if _SAME_FORMAT.get(probe.format or "", probe.format) != fmt:
                raise UnsupportedImage("signature does not match content")
            pixels = probe.width * probe.height
            if pixels > MAX_PIXELS_FULL_DECODE.get(fmt, MAX_PIXELS):
                raise UnsupportedImage("too many pixels")
            probe.verify()
        # verify() leaves the image unusable; decode a fresh copy (first frame of animated PNG/WebP, MPO).
        with _decode_slots, _open(data) as img:
            rgb = _decode_small(img)
    except UnsupportedImage:
        raise
    except (OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError,
            Image.DecompressionBombWarning) as exc:
        raise UnsupportedImage("cannot decode") from exc

    # Before the first encode: no unblurred copy of a face or a plate is ever written out. Raises
    # privacy.PrivacyUnavailable (-> 503) rather than letting the photo through unblurred.
    rgb, report = privacy.blur_sensitive(rgb)
    rgb.info = {}  # drop EXIF, ICC, XMP, comments carried over from the source
    out = io.BytesIO()
    # No exif=, icc_profile= or comment: the new file carries pixels only.
    rgb.save(out, format="JPEG", quality=JPEG_QUALITY, optimize=True)
    return SanitizedPhoto(jpeg=out.getvalue(), width=rgb.width, height=rgb.height, source_format=fmt,
                          faces_blurred=report.faces, plates_blurred=report.plates)


def _orientation(img: Image.Image) -> int:
    """EXIF Orientation (1 when absent or unreadable: a broken EXIF block is no reason to refuse a photo)."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)  # Pillow's "Corrupt EXIF data"
            value = img.getexif().get(0x0112, 1)
    except (OSError, ValueError, SyntaxError, EOFError, KeyError, TypeError):
        return 1
    return value if isinstance(value, int) else 1


def _decode_small(img: Image.Image) -> Image.Image:
    """Frame 0 as an upright RGB image, longest side <= MAX_SIDE_PX, without a full-size RGB/rotated copy."""
    img.seek(0)
    # Read before decoding: JPEG and WebP carry EXIF in the header (PNG may have it after the pixels; its
    # getexif() decodes the image, which the resize below needs anyway).
    orientation = _orientation(img)
    # JPEG only (a no-op elsewhere): decode at the largest 1/2, 1/4 or 1/8 scale still >= the target size.
    img.draft(None, (MAX_SIDE_PX, MAX_SIDE_PX))
    small: Image.Image = img
    if img.mode in _CONVERT_BEFORE_RESIZE:  # PNG only, so within its MAX_PIXELS_FULL_DECODE cap
        small = _to_rgb(img)
    small.thumbnail((MAX_SIDE_PX, MAX_SIDE_PX), Image.Resampling.LANCZOS)  # decodes, then shrinks in place
    rgb = _to_rgb(small)
    method = _ORIENTATION.get(orientation)
    return rgb.transpose(method) if method is not None else rgb


def _to_rgb(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.getchannel("A"))
        return background
    return img.convert("RGB")
