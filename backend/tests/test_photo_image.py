"""photo_image: memory-bounded decoding (SEC-01), orientation, metadata stripping, MPO, odd PNG modes.

Peak memory is measured as the growth of ru_maxrss in a fresh subprocess: Pillow allocates pixels with C
malloc, which tracemalloc does not see.
"""

from __future__ import annotations

import io
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from PIL import Image, ImageOps

from app import photo_image
from app.photo_image import (
    DECODE_SLOTS,
    MAX_PIXELS,
    MAX_PIXELS_FULL_DECODE,
    MAX_SIDE_PX,
    UnsupportedImage,
    validate_and_sanitize,
)

BACKEND = Path(__file__).resolve().parents[1]
ORIENT_6 = 6  # "rotate 90 CW to display": the case where a full-size transpose copy used to be made


def _exif(orientation: int) -> Image.Exif:
    exif = Image.Exif()
    exif[0x0112] = orientation
    return exif


def _encode(img: Image.Image, fmt: str, orientation: int | None = None, **kwargs) -> bytes:
    buf = io.BytesIO()
    if orientation is not None:
        kwargs["exif"] = _exif(orientation)
    img.save(buf, format=fmt, **kwargs)
    return buf.getvalue()


_MEASURE = """
import resource, sys
sys.path.insert(0, sys.argv[1])
from app.photo_image import UnsupportedImage, validate_and_sanitize
data = open(sys.argv[2], "rb").read()
before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
try:
    out = validate_and_sanitize(data)
    result = f"ok {out.width}x{out.height}"
except UnsupportedImage as exc:
    result = f"rejected {exc}"
after = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
print(result, (after - before) // 1024)
"""


def _peak_growth_mib(path: Path) -> tuple[str, int]:
    """validate_and_sanitize(file) in a fresh interpreter: (result, growth of peak RSS in MiB) (Linux KiB)."""
    proc = subprocess.run([sys.executable, "-c", _MEASURE, str(BACKEND), str(path)],
                          capture_output=True, text=True, timeout=120, check=True)
    result, growth = proc.stdout.strip().rsplit(" ", 1)
    return result, int(growth)


@pytest.fixture(scope="module")
def big_images(tmp_path_factory) -> dict[str, Path]:
    """Images that are small on the wire and huge decoded, all with EXIF orientation 6."""
    root = tmp_path_factory.mktemp("bombs")
    specs = {
        # SEC-01 repro: 1.6 KB on the wire, 40 MP RGBA (~1 GB RSS before the fix).
        "webp_40mp": (Image.new("RGBA", (6400, 6250), (0, 0, 0, 128)), "WEBP", {"lossless": True}),
        # The largest WebP still accepted.
        "webp_16mp": (Image.new("RGBA", (4000, 4000), (0, 0, 0, 128)), "WEBP", {"quality": 50}),
        "png_24mp": (Image.new("RGBA", (4896, 4900), (0, 0, 0, 128)), "PNG", {}),
        "jpeg_40mp": (Image.new("RGB", (6400, 6250), (0, 0, 0)), "JPEG", {"quality": 10}),
    }
    paths = {}
    for name, (img, fmt, kwargs) in specs.items():
        paths[name] = root / f"{name}.bin"
        paths[name].write_bytes(_encode(img, fmt, ORIENT_6, **kwargs))
        img.close()
    assert paths["webp_40mp"].stat().st_size < 4096
    return paths


# ------------------------------------------------------------------ SEC-01: memory


@pytest.mark.skipif(sys.platform != "linux", reason="ru_maxrss is in KiB on Linux only")
def test_webp_40mp_is_refused_from_the_header_without_decoding(big_images):
    result, growth = _peak_growth_mib(big_images["webp_40mp"])
    assert result == "rejected too many pixels"
    assert growth < 30


@pytest.mark.skipif(sys.platform != "linux", reason="ru_maxrss is in KiB on Linux only")
@pytest.mark.parametrize(("name", "size", "limit_mib"), [
    # Measured on Pillow 13: ~270, ~210 and ~55 MiB. Before the fix a 40 MP JPEG took ~450 MiB.
    ("webp_16mp", "1568x1568", 360),
    ("png_24mp", "1568x1567", 300),
    ("jpeg_40mp", "1531x1568", 120),
])
def test_peak_memory_of_the_largest_accepted_images(big_images, name, size, limit_mib):
    result, growth = _peak_growth_mib(big_images[name])
    assert result == f"ok {size}"  # orientation 6 applied: width and height swapped
    assert growth < limit_mib, f"{name}: peak RSS grew by {growth} MiB"


def test_pixel_caps_per_format():
    assert MAX_PIXELS == 40_000_000
    assert MAX_PIXELS_FULL_DECODE == {"PNG": 24_000_000, "WEBP": 16_000_000}
    for fmt, cap in MAX_PIXELS_FULL_DECODE.items():
        side = int(cap**0.5) + 2  # just over the cap
        mode = "1" if fmt == "PNG" else "L"
        data = _encode(Image.new(mode, (side, side)), fmt, lossless=True) if fmt == "WEBP" else \
            _encode(Image.new(mode, (side, side)), fmt)
        with pytest.raises(UnsupportedImage, match="too many pixels"):
            validate_and_sanitize(data)


def test_at_most_two_decodes_at_once(monkeypatch):
    assert DECODE_SLOTS == 2
    active, peak = 0, 0
    lock = threading.Lock()
    real = photo_image._decode_small

    def slow_decode(img):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.15)
        with lock:
            active -= 1
        return real(img)

    monkeypatch.setattr(photo_image, "_decode_small", slow_decode)
    data = _encode(Image.new("RGB", (64, 48)), "JPEG")
    threads = [threading.Thread(target=validate_and_sanitize, args=(data,)) for _ in range(5)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert peak == DECODE_SLOTS
    # the semaphore is released after errors as well
    with pytest.raises(UnsupportedImage):
        validate_and_sanitize(b"\xff\xd8\xff" + b"\0" * 64)
    assert photo_image._decode_slots.acquire(blocking=False) and photo_image._decode_slots.acquire(blocking=False)
    photo_image._decode_slots.release()
    photo_image._decode_slots.release()


# ------------------------------------------------------------------ orientation and metadata


def _quadrants(size: tuple[int, int]) -> Image.Image:
    """Four flat colours, one per quadrant: any flip or rotation moves them to other corners."""
    w, h = size
    img = Image.new("RGB", size)
    for (x, y), colour in {(0, 0): (255, 0, 0), (1, 0): (0, 255, 0), (0, 1): (0, 0, 255),
                           (1, 1): (255, 255, 0)}.items():
        img.paste(colour, (x * w // 2, y * h // 2, (x + 1) * w // 2, (y + 1) * h // 2))
    return img


def _corners(img: Image.Image) -> list[tuple[int, ...]]:
    w, h = img.size
    return [img.getpixel((x, y)) for x, y in ((w // 8, h // 8), (w - w // 8, h // 8),
                                              (w // 8, h - h // 8), (w - w // 8, h - h // 8))]


@pytest.mark.parametrize("fmt", ["PNG", "WEBP", "JPEG"])
@pytest.mark.parametrize("orientation", range(1, 9))
def test_orientation_matches_pillow_exif_transpose(fmt, orientation):
    # 2000 x 1000: large enough to be downscaled, so the rotation happens on the small copy.
    src = _encode(_quadrants((2000, 1000)), fmt, orientation, **({"lossless": True} if fmt == "WEBP" else {}))
    with Image.open(io.BytesIO(src)) as original:
        expected = ImageOps.exif_transpose(original).convert("RGB")
    out = validate_and_sanitize(src)
    with Image.open(io.BytesIO(out.jpeg)) as got:
        expected.thumbnail((MAX_SIDE_PX, MAX_SIDE_PX))
        assert got.size == expected.size
        for a, b in zip(_corners(got), _corners(expected), strict=True):
            assert max(abs(x - y) for x, y in zip(a, b, strict=True)) < 40  # JPEG noise only


def _gps_exif() -> Image.Exif:
    exif = _exif(ORIENT_6)
    exif[0x010F] = "SECRET-MAKER"
    gps = exif.get_ifd(0x8825)
    gps.update({1: "N", 2: (43.0, 14.0, 44.0), 3: "E", 4: (76.0, 56.0, 53.0)})
    return exif


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_exif_gps_icc_xmp_are_dropped(fmt):
    icc = b"\x00" * 128 + b"acsp" + b"\x00" * 200
    xmp = b'<x:xmpmeta xmlns:x="adobe:ns:meta/">SECRET-XMP</x:xmpmeta>'
    buf = io.BytesIO()
    Image.new("RGB", (400, 300), (10, 120, 200)).save(buf, format=fmt, exif=_gps_exif(), icc_profile=icc, xmp=xmp)
    out = validate_and_sanitize(buf.getvalue())
    for marker in (b"Exif\x00\x00", b"SECRET", b"ICC_PROFILE", b"ns.adobe.com", b"GPS"):
        assert marker not in out.jpeg
    with Image.open(io.BytesIO(out.jpeg)) as img:
        assert len(img.getexif()) == 0
        assert img.size == (300, 400)


@pytest.mark.filterwarnings("ignore:Corrupt EXIF data:UserWarning")  # Pillow, while opening the JPEG
def test_broken_exif_does_not_refuse_the_photo():
    buf = io.BytesIO()
    Image.new("RGB", (40, 30)).save(buf, format="JPEG", exif=b"Exif\x00\x00II*\x00\xff\xff\xff\x7f")
    out = validate_and_sanitize(buf.getvalue())
    assert (out.width, out.height) == (40, 30)


# ------------------------------------------------------------------ formats


def test_mpo_is_accepted_as_jpeg_and_frame_0_is_used():
    first, second = Image.new("RGB", (400, 300), (200, 30, 30)), Image.new("RGB", (400, 300), (30, 30, 200))
    buf = io.BytesIO()
    first.save(buf, format="MPO", save_all=True, append_images=[second])
    data = buf.getvalue()
    with Image.open(io.BytesIO(data)) as check:
        assert check.format == "MPO" and check.n_frames == 2  # the fixture really is a two-frame MPO
    out = validate_and_sanitize(data)
    assert out.source_format == "JPEG"
    assert b"MPF\x00" not in out.jpeg
    with Image.open(io.BytesIO(out.jpeg)) as img:
        r, _g, b = img.getpixel((200, 150))
        assert r > 150 and b < 80  # frame 0 (red), not the blue second frame


@pytest.mark.parametrize("mode", ["1", "L", "LA", "P", "RGB", "RGBA", "I;16"])
def test_png_modes_are_downscaled(mode):
    img = Image.new(mode, (2000, 1000))
    if mode == "P":
        img.info["transparency"] = 0
    out = validate_and_sanitize(_encode(img, "PNG"))
    assert (out.width, out.height) == (MAX_SIDE_PX, 784)
